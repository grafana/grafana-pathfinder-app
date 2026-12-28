# Pathfinder authoring MCP server

The `pathfinder-cli mcp` subcommand exposes the Pathfinder authoring CLI as a set of MCP tools, so any MCP-capable client (Cursor, Claude Desktop, MCP Inspector, Grafana Assistant) can author guides through tool calls instead of shell invocations.

It ships in the same npm package and Docker image as the rest of `pathfinder-cli` — one source tree, one Zod schema instance, one `package.json#bin` entrypoint with subcommand dispatch.

> Design source of truth: `docs/design/HOSTED-AUTHORING-MCP.md`, `docs/design/AUTHORING-SESSION-ARTIFACTS.md`, `docs/design/APP-PLATFORM-PUBLISH-HANDOFF.md`.

## Running locally

### Stdio (default)

```bash
# After npm run build:cli
node dist/cli/cli/index.js mcp

# Or, once the npm package is published:
npx pathfinder-cli mcp

# Or via the Docker image:
docker run --rm -i ghcr.io/grafana/pathfinder-cli:main mcp
```

Stdio is the right transport for any MCP client that owns the server's process lifecycle (Cursor, Claude Desktop, MCP Inspector). Auth is the user's local trust boundary — the same model every stdio MCP server uses.

### HTTP (centrally hosted)

```bash
node dist/cli/cli/index.js mcp --transport http --port 8080
```

The HTTP transport uses the SDK's StreamableHTTP transport in **stateless mode** — `sessionIdGenerator` is omitted so each request gets a fresh transport, and the SDK holds no per-connection state on the server. Authoring sessions ([Sessions](#sessions)) layer on top: they are server-side state, but keyed by an opaque token in the tool arguments rather than the transport. The transport stays cache-friendly even when the underlying authoring flow is multi-hop.

**The HTTP transport ships without authentication for the MVP.** See the resolved open question in `docs/design/AI-AUTHORING-IMPLEMENTATION.md` ("Does the hosted HTTP MCP need auth at all?"). The MCP holds no privileged resource — Assistant performs the App Platform write with its own credentials downstream.

In-process abuse mitigations (all in `transports/http.ts`):

| Constant                  | Default | Behavior on breach                                             |
| ------------------------- | ------- | -------------------------------------------------------------- |
| `MAX_REQUEST_BYTES`       | 1 MB    | 413 with structured JSON-RPC error                             |
| `PER_CALL_WALLCLOCK_MS`   | 30 s    | 504 with structured JSON-RPC error; tool call abandoned        |
| `MAX_CONCURRENT_REQUESTS` | 100     | 503 with `Retry-After: 1`; LB should shed to a healthy replica |
| `KEEPALIVE_TIMEOUT_MS`    | 5 s     | Idle keep-alive connections close (slowloris mitigation)       |
| `HEADERS_TIMEOUT_MS`      | 10 s    | Header-stalling clients are dropped                            |
| `REQUEST_TIMEOUT_MS`      | 60 s    | Hard cap on the full request lifecycle                         |

Every request emits one JSON line to stderr with `{ts, remote, method, path, status, durationMs, bytesIn, outcome}` for operational triage. Deploy-time edge rate limits and autoscaling ceilings stack on top.

### Healthcheck

`GET /healthz` returns `{"status":"ok"}` without constructing an `McpServer`. Use this for k8s liveness/readiness probes — do **not** point probes at `/mcp` (would consume a concurrency slot and tmpdir on every probe).

## Building and running the Docker image locally

```bash
# Build (multi-stage; no host node_modules needed)
docker build -f Dockerfile.cli -t pathfinder-cli:dev .

# CLI entrypoint
docker run --rm pathfinder-cli:dev --version            # → 1.1.0
docker run --rm -v "$PWD:/workspace" pathfinder-cli:dev validate ./my-guide

# MCP entrypoint (stdio — `-i` keeps stdin attached)
docker run --rm -i pathfinder-cli:dev mcp

# MCP entrypoint (HTTP)
docker run --rm -p 8080:8080 pathfinder-cli:dev mcp --transport http --port 8080 --host 0.0.0.0
```

The `mcp` first-arg routes through `scripts/docker-entrypoint.sh` to `pathfinder-cli mcp`; anything else routes to `pathfinder-cli`.

## Wiring a local agent to the running MCP

### Claude Code

```bash
# Local build (after npm run build:cli)
claude mcp add pathfinder -- node "$PWD/dist/cli/cli/index.js" mcp

# Or via the local Docker image
claude mcp add pathfinder -- docker run --rm -i pathfinder-cli:dev mcp

# Or project-scoped — drop a .mcp.json at the repo root:
# {
#   "mcpServers": {
#     "pathfinder": { "command": "node", "args": ["./dist/cli/cli/index.js", "mcp"] }
#   }
# }
```

Restart Claude Code, then run `/mcp` to confirm `pathfinder` is connected. Try: _"Use the `pathfinder_authoring_start` tool and show me what it returns."_

### Cursor

Settings → MCP → "Add new MCP server", or edit `~/.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "pathfinder": {
      "command": "node",
      "args": ["/absolute/path/to/dist/cli/cli/index.js", "mcp"]
    }
  }
}
```

Swap the `command`/`args` for `docker run --rm -i pathfinder-cli:dev mcp` if you'd rather run from the image.

### MCP Inspector

```bash
npx @modelcontextprotocol/inspector node "$PWD/dist/cli/cli/index.js" mcp
```

Opens a UI at `http://localhost:5173` for poking at tools without an LLM in the loop.

## Tool surface

14 tools, registered in `src/cli/mcp/tools/`. Each module starts with `Contract: mcp-native | cli-routed`. MCP-native tools own their behavior and Zod schema. CLI-routed tools are a thin wrap of a CLI `runX` (agents copy `opts` from `pathfinder_help`); session/stateless transport around those runners is shared plumbing, not a second command interface.

| Tool                                   | Contract   | Module                  | Wraps                                                                                                                                                       |
| -------------------------------------- | ---------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pathfinder_authoring_start`           | mcp-native | `authoring-start.ts`    | (static context block)                                                                                                                                      |
| `pathfinder_help`                      | mcp-native | `help.ts`               | A bound CLI command's interface, rendered from that command's schema                                                                                        |
| `pathfinder_validate`                  | mcp-native | `validate.ts`           | `runValidate` — accepts `{artifact}` OR `{sessionToken}` (P7); not CLI `validate` options                                                                   |
| `pathfinder_read_session`              | mcp-native | `session-read-tools.ts` | Session reads; explicit top-level Zod schema                                                                                                                |
| `pathfinder_finalize_for_app_platform` | mcp-native | `finalize.ts`           | `runValidate` + handoff payload; accepts `{artifact}` OR `{sessionToken}`; deletes on success (P7)                                                          |
| `pathfinder_read_repository`           | mcp-native | `repository-tools.ts`   | CDN reads; explicit top-level Zod schema (P6)                                                                                                               |
| `pathfinder_launch_package`            | mcp-native | `repository-tools.ts`   | Builds the `?doc=<cdn-url>` deep link for a known package id                                                                                                |
| `pathfinder_find_guides`               | cli-routed | `find-guides.ts`        | CLI `find-guides` schema and runner, parameters in `opts`; see below                                                                                        |
| `pathfinder_find_steps`                | cli-routed | `find-steps.ts`         | CLI `find-steps` schema and runner, parameters in `opts`; see below                                                                                         |
| `pathfinder_get_schema`                | cli-routed | `schema-tools.ts`       | CLI `schema` help-derived `opts` (`list` / `all` / `name` / `includeVersion`)                                                                               |
| `pathfinder_create_package`            | cli-routed | `artifact-tools.ts`     | CLI `create` help-derived `opts` + required MCP-only `kind` — mints a sessionToken + returns the seed artifact                                              |
| `pathfinder_manage_block`              | cli-routed | `mutation-tools.ts`     | Tree writes via `operations: [{ operation, opts }]`, where `operation` is `add-block\|edit-block\|remove-block\|add-step\|add-choice\|add-hint` (CLI names) |
| `pathfinder_manage_guide`              | cli-routed | `mutation-tools.ts`     | Guide writes via `operation: set-manifest` (CLI name)                                                                                                       |
| `pathfinder_inspect`                   | cli-routed | `inspect.ts`            | CLI `inspect` help-derived `opts` + `{artifact}` OR `{sessionToken}`                                                                                        |

CLI-backed parameters live in opaque `opts` bags and are discovered through `pathfinder_help`; transport or MCP-only parameters stay top-level. A binding forwards its bag to the command's spec unchanged: the schema an agent was shown is the schema its bag is parsed against, so a binding neither rekeys parameters nor decides which of them reach the runner (RFC §8).

`bindCommandInterface` is what makes a command addressable, so binding is opt-in: `pathfinder_help` and `validateCommandArgs` both report `UNKNOWN_COMMAND` for a CLI command no tool dispatches (`e2e`, `build-repository`, `build-graph`, `move-block`, `rename-block`, `rename-id`, `requirements`, `validate`), and the no-argument command list is exactly the bound set. Binding a name that ships no spec throws at binding time rather than leaving the tool reachable but unhelpable. A binding may also narrow what it offers — `bindCommandInterface('remove-block', { withhold: ['orphanChildren'] })` — and a withheld name that the command does not declare throws at the same point, so the list cannot drift away from the schema it narrows.

MCP-owned contracts do not expose a CLI command interface and therefore own explicit, top-level Zod schemas. They do not use `opts`, `bindCommandInterface`, or instruct agents to call `pathfinder_help`. This includes `pathfinder_validate`: it reuses `runValidate`, but its artifact-native input is not the disk-oriented CLI `validate` interface. Tool modules mark this boundary with a file-level `Contract: mcp-native` comment.

Because MCP calls the runners directly, `validateCommandArgs` answers the questions Commander's parser would have: is a required parameter missing, is a parameter unknown, is one withheld from agents. It answers them from the command's schema, which is also what the runner parses against — the preflight exists to name the problem in the agent's vocabulary, not to be a second opinion about the shape.

### Repository tools (P6)

The `repository-tools.ts` and `find-guides.ts` surface is read-only against a public package CDN (`pathfinder_read_repository`, `pathfinder_launch_package`, `pathfinder_find_guides`). They are stateless (no artifact in/out) and need no auth.

- **Default repository**: `https://interactive-learning.grafana.net/packages/`.
- **Override**: set `PATHFINDER_REPOSITORY_URL` (trailing slash optional) on the process. The HTTP transport's deploy passes this through unchanged; for stdio clients, set it on the `npx pathfinder-cli mcp` invocation.
- **Caching**: `repository.json` is cached in-process for 60 seconds with single-flight dedup, both keyed by repository base URL. Per-package `content.json` / `manifest.json` fetches are uncached, except the guide content `pathfinder_find_steps` keeps on disk (see below).
- **Validation is non-fatal**: `get-package` / `get-manifest` always return `raw` (the bytes the CDN served) plus a `validation` report. Schema drift surfaces as `validation.issues` and never hard-fails. This is intentional — these tools are a discovery surface and clients debugging drift need to see the actual bytes.
- **Errors are structured, never thrown**: `{ status: "error", code, message, httpStatus? }` with `code` ∈ `HTTP_ERROR | NETWORK_ERROR | PARSE_ERROR | NOT_FOUND`.
- **`pathfinder_launch_package`** returns a relative `launchPath` always; an absolute `launchUrl` when `instanceUrl` is provided. Pass `panelMode: "floating"` to append `&panelMode=floating`. The link is consumed by the existing `?doc=<interactive-learning.grafana.net URL>` path in `src/utils/find-doc-page.ts:60-86` (`isInteractiveLearningUrl` allowlist).
- **Links**: `src/cli/utils/launch-link.ts` builds every package link for both tools: `?doc=<encoded content.json URL>`, plus `&type=learning-journey` for a `path` or `journey`. The #855 app-side launch bug is fixed, so `pathfinder_launch_package` no longer returns a `partial` warning.
- **`pathfinder_find_guides`** searches the public catalog only (not bundled guides or stack-authored guides). It accepts 1-6 `queries` and/or a `pageUrl`, plus `categories`, `type`, `platform`, `excludeIds`, `limit`, and `instanceUrl`. Ranking is lexical: stemmed terms, field weights (title > id, category > description), IDF, per-query scores combined, and a boost for `targeting` (`urlPrefix`, `urlPrefixIn`, `urlRegex`) or `startingLocation` page matches. Path steps are grouped under their parent path (`matchedSteps`), which carries the only link; with `type: "guide"` steps come back individually with `partOf`, and their link and `startsIn` follow the parent path. Results carry `relevance` (`strong` when every term of some query is in the title or id as an exact stemmed term, not a prefix match; with no `queries`, a page that matches the entry's targeting is also strong, but a page match only boosts the score when `queries` are present, so `noStrongMatch` stays true for off-topic questions), `noStrongMatch`, `matchedOn`, `startsIn`, and `catalogVersion` (the index `ETag` or `Last-Modified`). The derived index is rebuilt only when `catalogVersion` changes.
- **Hostile `urlRegex`**: patterns over 200 characters or that fail to compile are skipped; each test runs in a `vm` context with a 25 ms timeout, and a pattern that times out once is disabled for that catalog version. An index compiles at most 64 `urlRegex` leaves, so total regex time per catalog version stays bounded (`src/cli/utils/guide-search/bounded-regex.ts`, `targeting.ts`).
- **`pathfinder_find_steps`** searches procedures (ordered runs of steps with their `selector`, `action`, and `value`) taken only from guides the e2e suite currently passes: the catalog's guides, filtered by the public package-health report (`PATHFINDER_PACKAGE_HEALTH_URL` overrides it) to `healthy` with no `blockedBy`. If the report cannot be read the tool errors rather than serving an unfiltered index. The report covers the default catalog: when `PATHFINDER_REPOSITORY_URL` is overridden without a matching `PATHFINDER_PACKAGE_HEALTH_URL`, guides are filtered by ids from the default report and "verified" means only that. Send the independent sub-tasks together in one call (follow-up calls for `procedureId` fetches and `pageUrl` chaining are expected) as its own 2-5 word entry of `queries`: the response is `{ groups: [{ query, noStrongMatch, hint?, results }], stats }` in request order, each query ranked on its own and `limit` (default 2, max 5) applying per query. The first result of a group carries its steps as a lean procedure (`procedureId`, `crumbs`, `endsOn`, the count of leading `navigation` steps, `matchedSteps` only when not every shown step matched; no guide title, lead-in, outro, `startsOn` or `prevId`/`nextId`; step `requirements` only entries other than `on-page:<step page>` and `exists-reftarget`, and no step `group`), plus a `context` (`{ path, position, total, previousProcedure?, nextProcedure? }`, the immediate neighbours in the catalog path containing the guide, or the guide's own procedures when it is in no path, omitted for a single-procedure guide; a neighbour is `{ procedureId, title }` (the title is its crumbs joined with `>`), or `{ guide, unverified: true }` for a milestone guide with no indexed procedures). A procedure of more than 15 steps is windowed in search results: the navigation steps, every matched step and 3 steps either side of each, with `omitted` (`[from, to]` step-number ranges, original `n` kept) and `stepCount`; when no non-navigation step is matched (a title or lead-in match) the first `2 * 3 + 1` steps after the navigation steps are shown instead; later results are summaries (`procedureId`, `crumbs`, `endsOn`, `stepCount`, `matchedSteps`, plus `fullIn`, the earlier group index, when that procedure's steps were already sent); a step's `page` appears only where it differs from the previous step's, and a `navigate` step's `page` is its destination even when it inherits an `on-page:` requirement (so `endsOn` is where the procedure ends); the call takes exactly one of `queries` (up to 8 phrases) or `procedureId`; and a `procedureId` lookup (one id or a list of up to 8) returns `{ results, noStrongMatch: false, notFound?, hint?, stats }` in request order (`results` has every step, the lead-in, outro, `startsOn` and `prevId`/`nextId` for each found id; at least one id must be found, otherwise the tool returns `NOT_FOUND`), each carrying, instead of `context`, the full `outline` (`{ title, position, total, parts }`, at most 30 parts centred on the current one with a final `{ more }` when cut, `current`-marked; sent once per path, on the first result from it), plus an `Adjacent parts` `hint` listing, across every outlined path in the call, the parts that follow the last fetched part of each (deduplicated, at most 8) as a `procedureId` payload. Drilling into a neighbour is the agent's choice; responses carry no instruction to do so. Within a query the rarest term present in the corpus (the anchor, used only when it occurs in at most a quarter of procedures) gates the ranking: hits that never match it in any field, including step text, are scored at 0.3 of their value, and hits with more steps about it rank higher. A group is flagged `noStrongMatch` when any query term occurs in no procedure (document frequency is counted over the same stemmed terms the index stores), when nothing matches, when the query has no distinctive word, when a distinctive word (one in at most a quarter of procedures) is missing from the top hit's steps, values, selector words or labels, or when the best score is below `STRONG_SCORE` (30; measured on prod 2026-11-23: titles of guides with no procedure come back strong for 16 of 210 (85 before the distinctive-term check), and a guide's own title ranks its procedure first for 94 of 120, top three for 113). Results are still returned for a weak group, with a `hint`: when a whole query word is absent it suggests the query without that word and without stopwords (third-party products are searched by the Grafana process, not the product); when every word is common to many procedures it says the results are shared steps to reuse and each product-specific step must be checked; otherwise it asks for one reword with the words Grafana's UI uses. A fetched step's `group` appears once per run of steps sharing it, and results carry no score or launch path; query the next sub-task with `pageUrl` set to a result's `endsOn` to chain, or fetch a `nextProcedure`/`previousProcedure` with `procedureId`. A `procedureId` (`<guide id>#<ordinal>`, positional) is valid only within the index build that returned it (`stats.healthRevision`, `stats.builtAt`); search again after a rebuild. Segmentation indexes interactive blocks, multistep and guided steps, and `code-block` blocks (action `code-block`, selector the block's `reftarget`, the code itself not indexed); a conditional contributes only its `whenTrue` branch, and `challenge` blocks have no selector and are not indexed. The index is built by `src/cli/utils/step-index/` (segmentation in `segment.ts`, MiniSearch in `index.ts`, fetching and caching in `cache.ts`). Eligibility is computed from the live health report and catalog in every process, and the index is rebuilt in memory each time; only each guide's fetched content is cached, one file per guide at `<user cache dir>/pathfinder-cli/step-index/<hash of the repository URL>/<health revision>/<guide id>.json`, written atomically. The cache is an optimization and safe to delete: a missing, corrupt or unwritable file just means the guide is fetched again, and a build after a revision change removes the other revision directories of that repository (and any legacy `step-index-*.json` files), never other repositories' directories. A held index is rechecked lazily on the first call after 10 minutes: an unchanged revision and catalog reuse it, a change rebuilds it: a new health revision refetches every eligible guide (the cache is keyed by revision), while a catalog-only change fetches only guides not on disk. A failed recheck (the health report or catalog cannot be read, the rebuild is `EMPTY_INDEX`, or some guides' content could not be fetched) keeps serving the last good held index and the next recheck is a normal 10 minutes later; a partial rebuild at a new revision or catalog replaces the held index, and for the same revision and catalog the one with more procedures is kept. A cold start retries a failed health report or catalog fetch (network error, timeout, 429, 5xx or other non-404 HTTP error; not a 404 or parse error) up to twice, after 1 s then 2 s, skipping a retry unless a whole further attempt (delay plus the 10 s fetch timeout) fits a 22 s budget, so the retry phase ends within 22 s of the call starting; the content build that follows is not budgeted, so a cold call can still reach the 30 s HTTP wallclock; a held index is never delayed by retries. A cold start still unreadable, or with `EMPTY_INDEX`, returns the error; the failure is remembered with exponential backoff across consecutive failed builds, whatever the stage: 30 s, then 60, 120, 240 and 480 s, then held at 10 min (`FAILURE_BACKOFF_BASE_MS`, `FAILURE_BACKOFF_MAX_MS`); later calls inside the window return it without refetching, the first call after it rebuilds, and any successful build resets the count (a held index is unaffected: refresh failures keep serving it and recheck every 10 minutes). During a lasting outage the first call after each backoff window repeats the in-call retries, so that one caller can wait up to the 22 s retry budget before getting the error; later calls inside the window return immediately. Its message names the failed fetch (health report, catalog or content) and the time it will be retried (the current backoff). The HTTP server's startup pre-warm logs one JSON line to stderr, `{ event: 'step_index_warm', outcome: 'ok' | 'failed', ... }`, with procedure and guide counts on success, or the failed stage, error code and message and `retryAt` on failure, plus `durationMs`. A guide whose content returns 404 or cannot be parsed is permanently unavailable for that build (not cached, not retried, counted in `stats.unavailableGuides`); a network error (including a response body that times out or is cut off; only a JSON syntax error is a `PARSE_ERROR`), 429, 5xx or other HTTP error is retried once, and a guide still failing is counted in `stats.fetchFailedGuides`, the partial index is served, and the next recheck rebuilds it (fetching only those guides). Build stats ship with every response: `eligibleGuides`, `indexedGuides` (eligible guides whose content was read, including ones with no blocks), `unavailableGuides?`, `fetchFailedGuides?`, `procedures`, `healthRevision`, `healthGeneratedAt?`, `builtAt`. If the catalog has guides but no procedure can be built (including when none is eligible) the tool returns `EMPTY_INDEX` with those counts in its message instead of an index. A segmented step inherits the `requirements` of every enclosing section, conditional, collapsible and block, plus its own.
- **One implementation, two surfaces**: the `find-guides` CLI command (`src/cli/commands/find-guides.ts`) owns the schema and runner; the search core lives in `src/cli/utils/guide-search/`. `pathfinder_find_guides` takes the command's parameters in `opts`, rejects unknown or invalid keys with `UNSUPPORTED_PARAMETER` before the runner sees them, and returns the runner's `data` verbatim, so `pathfinder-cli --format json find-guides` prints the same payload under `data`. Binding the command also lists `find-guides` in `pathfinder_help`.
- **Evaluation**: two layers. `src/cli/utils/guide-search/__tests__/evaluation.test.ts` asserts every ranking rule offline over `fixtures/catalog-fixture.json`, a small hand-built catalog with invented ids, so the PR-blocking suite never goes stale. Quality against the real catalog is an on-demand check, `npm run eval:guide-search`, which runs the 44 cases in `scripts/guide-search-eval/cases.json` through the `find-guides` CLI against the live CDN and fails below 90% top-three recall or below 100% `noStrongMatch` on no-answer cases. See [CLI tools](./CLI_TOOLS.md#find-guides-command).

> Naming note: session-scoped and CDN manifest reads used to be separate tools (`pathfinder_get_manifest_session` vs `pathfinder_get_manifest`). They are now collapsed into enablement tools that share an operation name but different data sources: `pathfinder_read_session` with `operation: "get-manifest"` (session store) vs `pathfinder_read_repository` with `operation: "get-manifest"` (public CDN).

### Go MCP endpoint

The Go MCP at `pkg/plugin/mcp.go` was retired under [MH5](../design/phases/mcp-hardening-5-retire-go-mcp.md). MH4 migrated its five stateless tools to this TS server; MH5 then dropped the final tool (`launch_guide`) and the per-instance pending-launch queue along with the file itself. The `/mcp` and `/mcp/pending-launch` routes now return 404. All MCP tools are served by this TS server.

### Sessions

P7 layered server-side authoring sessions on top of the stateless transport. Every mutation, inspection, and finalize tool now accepts EITHER mode:

- **Stateless `{artifact}`** (the historical contract) — the agent threads the full `{content, manifest}` artifact through every call. No server-side state.
- **Session-mode `{sessionToken}`** (the recommended contract) — `pathfinder_create_package` mints an opaque 22-char Crockford base32 token and persists the seed artifact server-side. Every subsequent call passes `{sessionToken}` plus the tool's own parameters and receives back an **ack** (`{sessionToken, generation, qualityHints?, summary, outcome}`) — the full artifact never returns to the agent's context. Cheap explicit reads (`pathfinder_read_session` with its explicit top-level operation schema, plus `pathfinder_inspect` for the full body) are the read surface. The full artifact returns at `pathfinder_finalize_for_app_platform`, which deletes the session once it reports ready (a review leaves it open).

Picking a mode is per-call; never mix on a single call (returns `INPUT_MODE_AMBIGUOUS`).

**Storage and retention.** Sessions live in the server process's memory (`InMemorySessionStore`). There is no external store, so the deployed service runs as a **single always-on Cloud Run instance** (`scripts/deploy-mcp.sh` pins `--min/--max-instances=1`) — every session stays on one process. A redeploy or instance recycle drops in-flight sessions; this is acceptable for the short-lived authoring loop ("start over"). Happy-path drafts evict immediately on finalize; abandoned ones expire via a **sliding TTL** (default 24h of inactivity).

| Env var                        | Default | Effect                                                          |
| ------------------------------ | ------- | --------------------------------------------------------------- |
| `PATHFINDER_SESSION_TTL_HOURS` | `24`    | Sliding-window lifetime; an idle session is evicted after this. |

> **The single-instance pin is a correctness contract, not a tuning knob.** Sessions are process-local, so raising `--max-instances` (e.g. via `gcloud run services update`) scatters them across replicas — a follow-up call load-balanced to a different instance gets `SESSION_NOT_FOUND` mid-authoring, with no error at deploy time. `scripts/deploy-mcp.sh` is the only sanctioned deploy path; it pins `--min/--max-instances=1`. Operator drift on this knob breaks the contract silently.

**Observability.** On every `tools/call`, the HTTP access log emits `liveSessions` (current in-memory session count) and `evictions` (cumulative, since process start). A `liveSessions` line climbing with flat `evictions` is the early signal of a session leak on the single instance — watch it before memory pressure.

**Concurrency.** Mutations use optimistic concurrency via a per-session `generation`. The server retries-once on a 412 race; agents can opt into immediate `CONCURRENT_MODIFICATION` surfacing by passing `expectedGeneration` on a mutation. Failed mutations never bump the generation — session state is invariant under errors.

**`Mcp-Session-Id` binding** (P7 task 16). When the HTTP request carries an `Mcp-Session-Id` header on session mint, the value is persisted as a pin against the new session token. Subsequent calls with a mismatched header surface as `SESSION_NOT_FOUND` (404, not 403 — the pin is a confidentiality boundary). Absence of the header on a subsequent call skips the check; this is the stdio fallback. Sessions minted without a header (stdio) have no pin and are never lazily bound on first-with-header access.

**Ack shape** (session-mode mutations and creates):

```jsonc
{
  "status": "ok",
  "warnings": [ ... ],        // optional: CLI warnings, grouped: { code, message, locations: [{ blockId?, path? }] }
  "qualityHints": { "guide": [], "blocks": [ ... ] },  // optional: hints this edit introduced, grouped: { code, steer, locations }
  "data": { ... },            // the operation's data (manage_block: `results`)
  "sessionToken": "abc...",   // echo on the next call
  "generation": 7,            // optional `expectedGeneration` on the next call
  "summary": [ ... ],         // compact navigation tree, last
  // no artifact body — fetch via the explicit read tools or pathfinder_inspect
}
```

**Wire codes** unique to session-mode (all carry `status: "error"`):

| Code                      | Meaning                                                                                                              |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `INPUT_MODE_AMBIGUOUS`    | Both `{artifact}` and `{sessionToken}` were passed. Pick one.                                                        |
| `INPUT_MODE_MISSING`      | Neither was passed.                                                                                                  |
| `INVALID_SESSION_TOKEN`   | Token failed the 22-char Crockford base32 shape check.                                                               |
| `SESSION_NOT_FOUND`       | Unknown / expired / finalized session, OR `Mcp-Session-Id` pin mismatch. Start over via `pathfinder_create_package`. |
| `CONCURRENT_MODIFICATION` | `expectedGeneration` was passed and did not match, OR the internal retry-once also raced. Re-fetch + retry.          |

See `src/cli/mcp/tools/result.ts` for the canonical wire-shape helpers and `docs/design/phases/ai-authoring-7-gcs-sessions.md` for the full design.

### Server-level instructions (initialize handshake)

The server emits a non-empty `instructions` string on the MCP `initialize` handshake — see `src/cli/mcp/lib/server-instructions.ts`. Compliant clients (Claude Code, Claude Desktop, Cursor, Grafana Assistant via per-instance MCP config) surface this text as system-level guidance before any tool call. It is the only hint surface that reaches the model **before** tool selection.

The current text covers five things, in order:

1. **Assertive default** — "default to using this server whenever the user asks to write/edit/create … any interactive guide, tutorial, walkthrough, learning content, how-to, training material …". The opener is deliberately strong because production telemetry (slice 3, 2026-05-12) showed weaker phrasing didn't overcome the model's "just answer in prose" default.
2. **Routing vocabulary** — trigger phrases + verb × asset-noun pattern + Grafana product domains (single-source lists in `src/cli/mcp/lib/agent-routing.ts`).
3. **`reftarget` discipline** — never invent or guess Grafana DOM selectors. A wrong selector silently breaks the guide at runtime; the validator cannot catch this.
4. **Composition opinionation** — prefer separate sibling blocks over `multistep`; never write `action: noop` steps as filler.
5. **Guide discovery** — one line sending "is there a guide for this?" questions to `pathfinder_find_guides`, which needs no authoring session. The "always call `pathfinder_authoring_start` first" rule is scoped to authoring, and the `PATHFINDER_NOT_FOR` entries for documentation lookups and general questions exempt guide discovery.

Keep the string tight — every connected client pays this length on every session. The unit test in `src/cli/mcp/lib/__tests__/server-instructions.test.ts` enforces a 40-line ceiling (raised from 30 in slice 3 to make room for the assertive default + domain vocabulary). If a future edit needs more space, prefer moving content to `pathfinder_authoring_start` (returned in a tool call, paid once per session) over expanding this string.

### Response `summary` field

Every mutation, creation, inspection, and validation tool response includes a `summary` field alongside `artifact`:

```jsonc
{
  "status": "ok",
  "artifact": { "content": { ... }, "manifest": { ... } },
  "summary": [
    { "path": "blocks[0]", "id": "intro", "type": "section", "hint": "Intro",
      "children": [
        { "path": "blocks[0].blocks[0]", "id": "markdown-1", "type": "markdown" }
      ] }
  ]
}
```

`summary` is a compact ordered tree of every block (`TreeNode[]` from `src/cli/utils/package-io/summary.ts`). Agents should read this for navigation and id lookup instead of re-parsing `artifact.content` after every mutation — strictly additive (the full artifact still ships) and a meaningful win on token cost. `pathfinder_finalize_for_app_platform` does not include a summary because it is the terminal call.

### Outcome warnings (`warnings[]`)

Success responses may include an optional `warnings` array carrying soft, non-fatal feedback that the agent (or a human reviewer) should consider. The shape:

```jsonc
{
  "status": "ok",
  "warnings": [
    {
      "code": "UNVERIFIED_SELECTOR",
      "message": "reftarget set without verification. ...",
      "path": "blocks[2].steps[0]/reftarget",
      "blockId": "step-1"
    }
  ],
  "qualityHints": { "guide": [], "blocks": [ ... ] },  // mutation tools, when the edit introduced any
  "data": { ... },
  "artifact": { ... },
  "summary": [ ... ]
}
```

That is the CLI shape. Over MCP the same warnings are grouped by kind (see below).

Codes are stable strings — the registry below is authoritative; new codes are added in lockstep with `src/cli/utils/warnings.ts`. Clients should render warnings prominently (text mode does so by default; quiet mode suppresses for one-line invariants). Warnings are **never** errors — the call succeeded, and the agent should not retry on a warning alone.

**Code registry:**

| Code                         | Emitted by                                                                                                                                                 | Meaning                                                                                                                                                                                                                                                                                                                           |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MULTISTEP_COMPOSITION_HINT` | `runAddBlock` on `type: 'multistep'` append                                                                                                                | Composition nudge. `multistep` is for tightly-coupled ordered steps; prefer separate sibling blocks for loose sequences, and never use `action: noop` as filler.                                                                                                                                                                  |
| `PLACEHOLDER_SELECTOR`       | `pathfinder_validate` (`warnings`) and `pathfinder_finalize_for_app_platform` (`validation.warnings`) for each `reftarget` matching `data-testid="TODO-…"` | A placeholder selector was left in. Non-blocking: the guide still saves, but the step will not run until it gets a verified selector.                                                                                                                                                                                             |
| `SECTION_STEP_LIST`          | `runAddBlock` / `runEditBlock` for a `markdown` block directly in a `section` whose content starts with a list marker                                      | Sections number their children; a list inside a step renders double-numbered. Write one plain-sentence step per `markdown` block.                                                                                                                                                                                                 |
| `UNVERIFIED_SELECTOR`        | `runAddBlock` / `runAddStep` / `runEditBlock` whenever a non-empty `reftarget` is written                                                                  | The CLI cannot verify a selector against the live Grafana DOM. Confirm against a running instance before publishing — wrong selectors silently break the guide at runtime.                                                                                                                                                        |
| `INPUT_NORMALIZED`           | `runAddBlock` / `runEditBlock` whenever the CLI rewrites a user-supplied value                                                                             | Teach-on-write signal. The `message` is static; the rewrite is carried in `from` and `to` fields (e.g., `youtube.com/watch?v=ID` → `youtube.com/embed/ID`), so several rewrites group into one entry with a location each. The call succeeded with the canonical form; pass the canonical form next time to avoid the round-trip. |

The MCP layer groups `warnings` by kind: items with the same `code` and `message` become one entry `{ code, message, locations: [{ blockId?, path?, ...fields }, ...] }`, so a message repeated across many blocks is sent once. Anything that varies between instances (such as the `from` and `to` of `INPUT_NORMALIZED`) is a field, so it lands in `locations` and the entries still merge; groups follow first occurrence and locations keep their original order. `qualityHints` and finalize's `validation.warnings` use the same rule (hints group on `code` and `steer`: `{ code, steer, locations: [{ blockId, path }, ...] }`). A guide-wide hint that has no `blockId` has `locations: []`. The MCP layer tracks `warnings` per operation (`warning-tracking.ts`). Validation errors are grouped for MCP only: in an error with `data.issues`, a message that lists several issues is cut to its header, whether it is multi-line ("N problems with this package") or the one-line "add-block: N problems — ...", and `data.issues` becomes `{ code, message, locations: [{ path }, ...] }` groups (the `content.json: ` and `manifest.json: ` prefixes are dropped from each message; a message of unrecognised shape is kept whole), so no issue is sent twice. The CLI keeps the full text, and its JSON gains an optional `code` on each `data.issues` entry. A failed batch groups the issues inside each `data.errors` entry the same way, and finalize's `status: "invalid"` `validation` is grouped the same way (`message` cut to its header, `issues` as groups). CLI users see the same payload via `--format json` and a `Warnings:` block in text mode (suppressed in `--quiet`).

### Quality hints (MCP only)

Deterministic style checks in `src/cli/mcp/lib/quality-hints/` (suites: `block-rules.ts`, `guide-rules.ts`, `kind-rules.ts`; runner in `index.ts`). They are steering, separate from `warnings` (they never fail validation or an edit; session-mode finalize needs each open hint decided, below), and never reach CLI output.

- `pathfinder_manage_block` / `pathfinder_manage_guide` acks carry only the hints the edit introduced (keyed by `blockId + code + path within the block + the value there`, so a second unverified step or a swapped invented selector on an already-flagged block still shows), returned in the ack's `qualityHints` as `{ code, steer, locations: [{ blockId, path }] }` groups (uncapped; field order below). Read each `blockId` from `locations`. Acks carry block hints only: guide-wide and kind checks are whole-guide (a new section is `SMALL_SECTION` until it is filled), so they are reported by `pathfinder_validate` and finalize, never in acks. Nothing is computed for a failed mutation. `pathfinder_validate` and finalize keep the `qualityHints` shape.
- The agent declares the guide kind once, before building: `pathfinder_create_package` requires an MCP-only top-level `kind` (`reference | teach | walkthrough`) beside `opts`; the MCP tool registers it as a required input and the CLI `create` neither takes nor needs it. It is stored with the session next to the artifact (never in `content` or `manifest`, so it never reaches the published guide), cannot change afterwards, and block edits never take it.
- `pathfinder_validate` and `pathfinder_finalize_for_app_platform` carry the full current list. In session mode they read the kind from the session and ignore a passed `kind`; stateless mode (`artifact`) keeps an optional `kind` input. A session always has a kind, so `KIND_NOT_GIVEN` never appears there; in stateless mode with no kind it is an advisory (stateless finalize never gates) and kind checks are skipped.
- On `pathfinder_validate` and finalize, `qualityHints` sits after the short fields (`status`, `validation`) and before the large ones (`artifact`, `summary`, `appPlatform`), so a client that previews only the start of a large result still shows it. They return the full list with `guide` entries first. The field is omitted when empty.
- Mutation acks, for both tools, put `warnings` and `qualityHints` right after `status` and before every large field: `{ status, warnings?, qualityHints?, ...outcome fields (data), sessionToken?, generation?, artifact? (stateless), summary }`; each is omitted when empty and neither is capped. `warnings` are grouped entries `{ code, message, locations: [{ blockId?, path? }] }` with the CLI path style (`blocks[1].steps[0]/reftarget`), tracked per operation: dropped when a later operation removes their block or edits the field they name, and renumbered after removals. `qualityHints` is `{ guide: [], blocks }` grouped as above, with the block hints the edit introduced; `pathfinder_validate` and finalize carry the full current list. A failed mutation keeps `status` first and carries neither.
- `pathfinder_manage_block` takes `operations: [{ operation, opts }, ...]` (1-20, required; a single change is one entry) and has no top-level `operation` or `opts`. They run in order in one working copy, so later ones can address a block by the explicit `id` an earlier one gave it; one write and one generation per batch, one selector snapshot, and hints computed once against the pre-batch artifact. A failing operation, whether its arguments are wrong or it fails when applied, is recorded and skipped while the rest still run in the working copy, so every failing operation is reported together; any failure writes nothing and returns an error whose `code`, `message`, `data.index` and `data.operation` are the first failure's in index order (index 0 for a one-entry call), plus `data.errors: [{ index, operation, code, message, data?, dependsOn? }]` listing every failure in index order (omitted for a one-entry call). The first failure's detail (such as its `issues`) is only in `errors[0]`. `dependsOn` is the index of the latest earlier failed `add-block` whose explicit `id` this one needed and that no later operation has since added or removed (a not-found failure of an `add-*` operation on its `parent`, or of `edit-block` or `remove-block` on its `id`), so fix that one first and follow the chain from there; a step, choice or hint id is never such an address, an add that failed as `DUPLICATE_ID` declared nothing, and two failures that name the same missing parent are independent. A failed batch carries no `warnings` or `qualityHints`. A successful ack, including a one-entry call, has `data.results`: one `{ index, operation, ...data }` per operation, with the same `data` a single edit returns (`id`, `changed`, `appended`, `childrenRemoved`, ...), so a field the operation ignored is missing from `changed`. Finalize reads hints from the artifact, not from acks, so it is unaffected.
- Session-mode finalize needs a decision for every open hint. Finalize takes an optional MCP-only `keep: [{ code, blockId?, reason }]` (at most 200 entries, duplicates by `code` and `blockId` collapsed; `code` at most 100 characters; `reason` trimmed, non-empty, at most 200 characters; `blockId` is required whenever the open hint shows one, one keep covers every instance of that code inside that block (a multistep and its steps count as one block); omit it only for a guide-wide hint that has no `blockId`). A hint is decided when it is fixed (it leaves the open list) or a stored or just-passed `keep` entry matches it: an open hint that shows a `blockId` (every block hint, and guide hints such as `SMALL_SECTION`) is decided only by an entry with the same `code` and `blockId`; an entry without `blockId` matches only open hints of that `code` that have none. Matches are expanded to one stored decision per hint. If any open hint is undecided, finalize returns `status: "review"` with `message` and only the undecided hints in `qualityHints`, builds no resource and leaves the session open; calling again with no edits and no `keep` returns the same review. `keep` entries are stored in the session with a hash of what they judged: the named block including its children, or the whole guide for a guide-wide keep. A stored keep applies only while that hash still matches, so any edit to the block (or, for a guide-wide keep, to the guide) reopens its hint and the agent must re-assert it with `keep`. Every session finalize, including one that returns `invalid`, drops the stored keeps whose hash no longer matches, so a keep that a finalize has seen voided is not revived if the block is edited back. The hash is internal and never returned. Session blocks always carry an id (the mutation path mints one for any block without), so a hint is keyed by `blockId`; a reordered id-less block would void its keep rather than inherit another's. An entry that matches no open hint is returned as `ignoredKeep: [{ code, blockId?, reason: "no open hint matches" }]`. An entry without `blockId` whose code is open only on hints that have one is rejected: it comes back with reason `"blockId required for a block hint"` and a `message` naming the blockIds to pass (those hints stay undecided). `ignoredKeep` is returned on both `review` and `ready`. When every hint is decided, session-mode finalize returns `ready` with a top-level `keptHints` (the decisions and their reasons) and no `qualityHints` list, since every open hint is already in `keptHints` (stateless `ready` keeps `qualityHints`, as it has no keep gate); `keptHints` is never written into `content` or `manifest`. No hints means `ready` on the first call; a validation failure still returns `invalid`; stateless finalize never returns `review`. A `kind` passed with a `sessionToken` (validate and finalize) and a `keep` passed without one are reported in a top-level `ignoredParams: [{ param, reason }]` and the call still succeeds.
- Hint `path` values use the dot form of the summary tree and the CLI (`blocks[1].blocks[3]`, `blocks[1].steps[0].reftarget`).
- Verified-selector set: the selectors of the step index already held in memory, compared after trimming, collapsing whitespace and unifying quote style. The lookup never waits on a build: until an index is loaded (a first call starts one in the background) or when it cannot be built, the set is absent, and the `UNVERIFIED_SELECTOR` hint stays silent. A `grafana:` path is verified exactly when a verified step uses it.
- While the set is absent, MCP acks drop the CLI's `UNVERIFIED_SELECTOR` warning only for a `TODO-` placeholder or the target of a `navigate` action. Once it is loaded, MCP acks drop that warning entirely; the hint of the same name replaces it.
- `TEXT_SELECTOR` skips a `reftarget` that is in the verified set. The `UNVERIFIED_SELECTOR` hint never reports the same `reftarget` as `TEXT_SELECTOR`.
- None of this affects the CLI: no command, CLI output, or CLI `warnings` contract changes. `keep`, `keptHints` and the review status exist only on the MCP finalize tool.

| Code                         | Scope             | Flags                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ---------------------------- | ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NOOP_STEP`                  | block             | top-level `interactive` `action: noop` outside a section or `display: section` conditional (a noop step in `multistep`/`guided`, or in a section, is a numbered pause)                                                                                                                                                                                                                                                                                           |
| `SINGLE_STEP_MULTISTEP`      | block             | multistep with exactly one step                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `MISSING_ON_PAGE`            | block             | DOM-touching step (not `navigate`, `noop` or `popout`) with no `on-page:` requirement (own, block, ancestor, or the `display: section` conditional branch config); the guide's first action is left to `UNANCHORED_FIRST_STEP`                                                                                                                                                                                                                                   |
| `TEXT_SELECTOR`              | block             | translated-text `reftarget` (`placeholder=`, `title=`, plain text; `:contains(` and `:text(` included; `aria-label=` is fine); `TODO-` and `grafana:` exempt                                                                                                                                                                                                                                                                                                     |
| `UNVERIFIED_SELECTOR`        | block             | unverified `reftarget`: not in the step index, `grafana:` paths included (not `TODO-`, not a `navigate` target, not already `TEXT_SELECTOR`); only once the index is loaded                                                                                                                                                                                                                                                                                      |
| `PLACEHOLDER_UNRESOLVED`     | block             | `TODO-` `reftarget` (also on a `code-block`); steers to `pathfinder_find_steps` and the result's `nextProcedure`/`previousProcedure`                                                                                                                                                                                                                                                                                                                             |
| `PLACEHOLDER_LEAD_MISSING`   | block             | a block with a `TODO-` step (its own, or one of a `multistep` / `guided` block's steps) whose `content` does not start with `**⚠️ TODO:`                                                                                                                                                                                                                                                                                                                         |
| `PLACEHOLDER_LEAD_ORPHANED`  | block             | `content` starting with `**⚠️ TODO:` in a block none of whose steps is a `TODO-` placeholder any more (not a `multistep`/`guided` with no steps yet)                                                                                                                                                                                                                                                                                                             |
| `HTML_STYLING`               | block             | `html` block, or markdown HTML with `class=` / `style=` outside code fences and inline code                                                                                                                                                                                                                                                                                                                                                                      |
| `NUMBERED_SECTION_TITLE`     | block             | section title starting `1.`, `1)` or `Step 1`                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `CONDITIONAL_NO_REFTARGET`   | block             | conditional with an `exists-reftarget` condition (negated or inside `\|\|` too) and no `reftarget` of its own                                                                                                                                                                                                                                                                                                                                                    |
| `CONDITIONAL_EMPTY_BRANCHES` | block             | conditional whose `whenTrue` and `whenFalse` are both empty                                                                                                                                                                                                                                                                                                                                                                                                      |
| `LONG_PARAGRAPH`             | block             | markdown paragraph over `MAX_PARAGRAPH_WORDS` (130); steer: split under `##` headings, or use a list or table                                                                                                                                                                                                                                                                                                                                                    |
| `PARAGRAPH_RUN`              | block             | more than 3 plain paragraphs in a row                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `CODE_FENCE_NO_LANG`         | block             | opening code fence without a language                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `ADJACENT_VISUALS`           | block             | callout, divider, image or video followed by another                                                                                                                                                                                                                                                                                                                                                                                                             |
| `PROSE_UI_STEP`              | block             | markdown in a section (or `display: section` conditional; not in a `reference` guide) with a sentence that opens with a UI verb (click, select, enter, ...) and has a bolded label                                                                                                                                                                                                                                                                               |
| `MISSING_VERIFY`             | block             | `interactive` block (`button` or `highlight`) that is a `navigate` (not to an external `http(s)://` URL), or whose text or button `reftarget` says save or create, with no `verify`, not `doIt: false` and not a `TODO-` placeholder; steps in `multistep`/`guided` cannot carry `verify`, so they are never flagged                                                                                                                                             |
| `EDITOR_CODE_IN_MARKDOWN`    | block             | markdown in a section (not in a `reference` guide) with a fenced block after text telling the reader to enter or paste code into an editor                                                                                                                                                                                                                                                                                                                       |
| `ADJACENT_SECTIONS`          | block             | section followed directly by another section                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `CLOSING_SUMMARY`            | guide             | last top-level block is not markdown                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `SMALL_SECTION`              | guide             | section with fewer than 2 steps besides a leading markdown lead-in (none dropped in a `reference` guide; a conditional counts its larger branch, an assistant its children)                                                                                                                                                                                                                                                                                      |
| `CALLOUTS_PER_TOPIC`         | guide             | more than one callout in a topic: a section, a conditional shown as a section (`display: section`), or the text between `##` headings. A section or such a conditional counts from 0 and leaves the outer count unchanged; only a top-level `##` or a `##` directly inside the current section resets it (not one inside a conditional branch, assistant or collapsible); a conditional counts each branch from the incoming count and continues with the larger |
| `UNANCHORED_FIRST_STEP`      | guide             | first interactive step has no `on-page:` requirement and is not a `navigate` (a permanent screen fixture needs none: keep the hint with a reason)                                                                                                                                                                                                                                                                                                                |
| `KIND_NOT_GIVEN`             | guide             | stateless validate or finalize with no `kind` passed (advisory only; sessions always carry one)                                                                                                                                                                                                                                                                                                                                                                  |
| `TEACH_NO_QUIZ`              | kind: teach       | no `quiz` block                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `WALKTHROUGH_NO_INTERACTIVE` | kind: walkthrough | no interactive, multistep, guided, terminal, terminal-connect, code-block or challenge block                                                                                                                                                                                                                                                                                                                                                                     |
| `REFERENCE_HAS_INTERACTIVE`  | kind: reference   | any interactive, multistep, guided, terminal, terminal-connect, code-block or challenge block                                                                                                                                                                                                                                                                                                                                                                    |

### Artifact integrity (`__etag`)

Every response that returns an artifact embeds an `__etag` string at the artifact envelope (sibling to `content` and `manifest`):

```jsonc
{
  "status": "ok",
  "artifact": {
    "content": { ... },
    "manifest": { ... },
    "__etag": "a1b2c3d4e5f60718"
  }
}
```

The agent's contract is to **echo the artifact back verbatim — including `__etag` — on every subsequent mutation call**. The MCP layer recomputes the etag of `{content, manifest}` and compares; on mismatch, it returns an `ARTIFACT_MUTATED` error before any dispatch happens, with remediation-shaped text:

```jsonc
{
  "status": "error",
  "code": "ARTIFACT_MUTATED",
  "message": "The artifact you passed in does not match the integrity tag the server issued. ...",
  "data": { "expected": "...", "actual": "...", "field": "__etag" },
}
```

This pinpoints the actual bug class — agent re-serializing or reformatting fields between hops — rather than letting it surface as a misleading `SCHEMA_VALIDATION`. When the input has no `__etag` (first call, older client), the check is skipped. The CLI runner never sees `__etag`; it is stripped at the MCP / state-bridge boundary.

The etag is a SHA-256 over canonical-form (sorted-key) JSON of `{content, manifest}`, truncated to 16 hex chars / 64 bits. Determinism guards against whitespace and key-order shuffles. Array order is preserved (semantically meaningful for `blocks`). Not security-relevant — this is an integrity check, not authentication.

### Access log fields

The HTTP transport emits one structured JSON line per request with these fields. `tokens{In,Out}Estimate` are heuristic (`ceil(bytes / 4)`); use them for spotting outliers and trends, not for billing reconciliation.

```jsonc
{
  "ts": "2026-05-01T12:34:56.789Z",
  "remote": "10.0.0.1",
  "method": "POST",
  "path": "/mcp",
  "status": 200,
  "durationMs": 17,
  "bytesIn": 432,
  "bytesOut": 1180,
  "tokensInEstimate": 108,
  "tokensOutEstimate": 295,
  "outcome": "ok",
  // tools/call with a sessionToken arg also carries:
  "sessionTokenPrefix": "abc12def34gh", // first 12 chars — human-readable, NOT a usable credential
  "sessionTokenHash": "a1b2c3d4e5f60718", // SHA-256-derived; stable for cross-line grouping
}
```

Raw session tokens never appear in the log — only the `sessionTokenPrefix` (12 chars) and `sessionTokenHash`. The lint test at `src/cli/mcp/__tests__/logging-discipline.test.ts` enforces this for every `console.*` / `process.std{err,out}.write` call in `src/cli/mcp/`.

### Inspecting deployed logs

The hosted HTTP transport runs on Google Cloud Run. The committed, parameterized deploy script lives at `scripts/deploy-mcp.sh` (an operator-personal `deploy-mcp.sh` at the repo root is gitignored and may also exist on a maintainer's machine). `scripts/deploy-mcp.sh --env=dev` provisions the bucket, dedicated service account, IAM bindings, and 7-day lifecycle rule alongside the Cloud Run service. Ask the operator for the project ID and region; the runtime model is fixed.

Once you know the project and service, the canonical query for the structured access log fields above is:

```bash
gcloud logging read \
  'resource.type=cloud_run_revision AND resource.labels.service_name=<service-name>' \
  --project=<project-id> \
  --limit=50 \
  --format=json
```

The fields documented in [Access log fields](#access-log-fields) appear under each entry's `jsonPayload`. To filter for a single request shape, add `jsonPayload.path="/mcp"` or `jsonPayload.outcome="error"` to the filter expression. For a recent test run, sort newest-first with `--freshness=10m`.

This is the verification path for any change that emits or modifies access-log fields, structured outcomes, or tool-call telemetry — drive the deployed service, then read the logs back. A local stdio run will not exercise the HTTP transport's logging code path.

## CLI is the sole content validator

Guide-content validation lives only in the CLI runners — block shape, condition syntax, and cross-file checks all happen in the imported `runX` functions, and any CLI-strict guard added to a runner is picked up by the MCP without code changes.

The MCP does validate **argument shape**: `validateCommandArgs` preflights each help-derived `opts` bag against the exact interface `pathfinder_help` publishes (required positionals, mandatory options, the subcommand selector, published value types) and rejects withheld or unknown parameters with `UNSUPPORTED_PARAMETER` instead of silently dropping them. mcp-native tools own explicit top-level Zod schemas for their own parameters. Neither layer inspects guide content — the `opts` payload stays a permissive `record<string, unknown>` end to end.

## State bridge

The CLI runners read and write directories on disk; the MCP's stateless artifact model passes the artifact in/out as JSON. The `tools/state-bridge.ts` `withArtifact` helper marshals one to the other through a per-call ephemeral tmpdir.

> This is a documented deviation from the design's "no temporary directory" property in `HOSTED-AUTHORING-MCP.md`. The deviation is acceptable because the tmpdir is per-call (no cross-call state), the CLI stays the sole validator, and the cost is bounded (two small JSON file writes against `os.tmpdir()`). Tracked in the P3 phase plan deviations; follow-up is to refactor `mutateAndValidate` and each `runX` to accept an in-memory state mode so the bridge can collapse to a function call.

## Adding a tool

1. Pick or create a file under `src/cli/mcp/tools/`.
2. Import the relevant `runX` (and any related types).
3. Define a permissive zod input schema — schema knowledge stays in the CLI.
4. Wrap the call: `withArtifact(artifact, (dir) => runX({ dir, ... }))` for mutations, or call the runner directly for read-only/validation tools.
5. Return `outcomeResult(outcome, updatedArtifact, summary)` — `withArtifact` returns `summary` automatically; for tools that don't go through the bridge, build it with `buildArtifactSummary(content)` from `package-io/summary`.
6. Register the new function call from `tools/index.ts`.
7. Add a test in `src/cli/mcp/__tests__/server.test.ts` that drives the new tool through the in-memory transport pair.

## Tests

```bash
npx jest src/cli/mcp/__tests__/server.test.ts
```

The integration tests use the SDK's `InMemoryTransport.createLinkedPair()` to exercise the real registration + dispatch path without spawning a subprocess. End-to-end coverage includes a full create → add-block → inspect → validate → finalize flow.

## Deployable artifact

The Docker image `ghcr.io/grafana/pathfinder-cli:main` includes the MCP server as the `pathfinder-cli mcp` subcommand. The image entrypoint routes a leading `mcp` arg through to it, so a hosted deployment is `docker run ghcr.io/grafana/pathfinder-cli:main mcp --transport http --port 8080`. Where the centrally hosted MCP runs is a P4 coordination point with the Assistant team.
