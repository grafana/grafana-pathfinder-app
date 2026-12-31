# Pathfinder CLI tools

The `pathfinder-cli` is a command-line interface for working with interactive JSON guides and packages in the Grafana Pathfinder application. It provides these commands:

- **validate** — Validates guide definitions and package directories against schemas and best practices
- **build-repository** — Generates `repository.json` from a package tree
- **build-stats** — Writes the computed completion block stats into every package's `manifest.json`
- **build-graph** — Generates a D3-compatible dependency graph from repository indexes
- **build-snippets** — Generates a snippet catalog (`index.json`) from a directory of snippet bodies
- **stamp-ids** — Gives every translatable block and step without an `id` a stable, deterministic one
- **sync-translations** — Stamps a package's translation sidecars with the tooling-owned fields (`_sourceHash`, `_reviewHash`, `_available`, `baseRef`)
- **schema** — Exports Zod validation schemas as JSON Schema for cross-language consumers
- **e2e** — Runs end-to-end tests on guides in a live Grafana instance (see [E2E testing](./E2E_TESTING.md))

This document covers the `validate`, `build-repository`, `build-stats`, `build-graph`, `build-snippets`, `stamp-ids`, `sync-translations`, and `schema` commands. For e2e testing, see the dedicated [E2E testing guide](./E2E_TESTING.md). For the package format itself, see the [package authoring guide](./package-authoring.md).

---

## Validate command

The validate command ensures that guide definitions and package directories adhere to the required schemas and best practices. It supports three modes: single-file guide validation, single package directory validation, and recursive package tree validation.

## Setup

The CLI is built from the source code within this repository. To set it up:

1.  **Install dependencies**:

    ```bash
    npm install
    ```

2.  **Build the CLI**:
    ```bash
    npm run build:cli
    ```

This compiles the TypeScript source in `src/cli` to `dist/cli`.

### Distribution: GHCR Docker image

The CLI ships as a Docker image at `ghcr.io/grafana/pathfinder-cli`, rebuilt and pushed on every merge to `main`. The CLI's `--version` is pinned to `CURRENT_SCHEMA_VERSION` from `src/types/json-guide.schema.ts`, so the CLI version and the guide schema version cannot drift.

Run from GHCR:

```bash
docker run --rm ghcr.io/grafana/pathfinder-cli:latest --version
docker run --rm -v "$PWD:/workspace" ghcr.io/grafana/pathfinder-cli:latest create my-guide --title "My guide"

# Pin to a specific main commit for reproducible CI / deploys
docker run --rm ghcr.io/grafana/pathfinder-cli:main-abc1234 --version
```

The image's first positional argument selects the entrypoint: the default is `pathfinder-cli`; `mcp` routes to `pathfinder-cli mcp` (the authoring MCP server — see [`docs/developer/MCP_SERVER.md`](./MCP_SERVER.md) and [`docs/design/AI-AUTHORING-IMPLEMENTATION.md`](../design/AI-AUTHORING-IMPLEMENTATION.md)).

Build and run locally without going to the registry:

```bash
npm run build:cli                                             # compile dist/cli/
docker build -f Dockerfile.cli -t pathfinder-cli:local .      # produce the image
docker run --rm pathfinder-cli:local --version
```

The publish flow is documented in [`RELEASE_PROCESS.md`](./RELEASE_PROCESS.md#cli-and-mcp-continuous-publish).

## Usage

You can run the CLI directly using Node.js after building it.

### Basic Syntax

```bash
node dist/cli/cli/index.js validate [options] [files...]
```

### Options

- `--bundled`: Validate all bundled guides located in `src/bundled-interactives/`. Discovery works in two modes: subdirectories containing `content.json` are validated as package guides (e.g. `first-dashboard/content.json`); flat JSON files at the root level are also loaded as legacy guides (excluding `index.json` and `repository.json`). The `static-links/` subdirectory is always skipped. The path is resolved relative to the current working directory, so when run in another repository it will look for `src/bundled-interactives/` in that repository's directory structure.
- `--stdin`: Read a single JSON guide from stdin instead of files. Mutually exclusive with `--bundled`, `--package`, `--packages`, and file arguments.
- `--strict`: Treat warnings as errors. The command will exit with a non-zero status code if any warnings are found. Some advice is printed but does not fail the command, for example the advice to add `targetstate` to a step that clicks a toggle.
- `--allow-stale-translations`: Report stale translations in package sidecars (`sidecar_stale_translation`) as non-blocking warnings instead of errors. It changes no other finding, and `--strict` does not turn these warnings back into errors. Only `--package` and `--packages` read sidecars, so the option has no effect in other modes.
- `--format <format>`: Output format. Options are `text` (default) or `json`.
- `--package <dir>`: Validate a single package directory (expects `content.json` and optionally `manifest.json`).
- `--packages <dir>`: Validate a tree of package directories recursively.
- `--snippets-catalog <file>`: Optional generated snippet `index.json` to check every `snippet-ref` ID against. The catalog must satisfy the snippet catalog schema; a missing or invalid catalog fails validation. This option applies to file, stdin, bundled, package, and package-tree validation. Omit it when no local catalog is available.
- File arguments accept explicit paths to JSON guide files.

### Examples

**Validate all bundled guides (default script):**

This project includes a helper script for this common task:

```bash
npm run validate
# Equivalent to: node dist/cli/cli/index.js validate --bundled
```

**Validate specific guide files:**

```bash
node dist/cli/cli/index.js validate my-new-guide.json another-guide.json
```

**Note:** You can use shell glob expansion if needed:

```bash
# Shell expands *.json before passing to CLI
node dist/cli/cli/index.js validate guides/*.json

# Or use find for recursive matching
node dist/cli/cli/index.js validate $(find guides -name "*.json")
```

**Validate with strict mode (fail on warnings):**

```bash
npm run validate:strict
# Equivalent to: node dist/cli/cli/index.js validate --bundled --strict
```

**Validate guide references against a generated snippets catalog:**

```bash
node dist/cli/cli/index.js build-snippets shared/snippets -o /tmp/snippets-index.json
node dist/cli/cli/index.js validate --strict --snippets-catalog /tmp/snippets-index.json guides/my-guide/content.json
```

**Get JSON output for CI integration:**

```bash
node dist/cli/cli/index.js validate --bundled --format json
```

**Validate from stdin (for programmatic use):**

```bash
echo '{"id":"my-guide","title":"My guide","blocks":[{"type":"markdown","content":"# Hello"}]}' \
  | node dist/cli/cli/index.js validate --stdin
```

**Validate from stdin with JSON output (machine-readable):**

```bash
cat my-guide.json | node dist/cli/cli/index.js validate --stdin --format json
```

This is useful for cross-language consumers (e.g. Go) that generate guide JSON and want to validate it against the full Zod pipeline including refinement rules.

### Validation checks

The validator performs these checks in order:

1. **JSON structure** - Valid JSON with required fields
2. **Schema compliance** - Types, nesting depth, field names
3. **Unknown fields** - Warns on unrecognized fields (forward compatibility)
4. **Condition syntax** - Validates requirements/objectives mini-grammar
5. **Duplicate title heading** - `blocks[0]` must not start with a heading that duplicates the guide title (bundled guides render the title above the content; App Platform guides do not, so their opening heading must be worded differently). This is an error, so the command fails; remove or reword the heading.
6. **Guided step actions** - A `guided` block's steps must not use `navigate` or `popout`; the block waits for the reader to act and neither verb produces an interaction to wait on. This is an error, so the command fails. See [actions a guided step accepts](./interactive-examples/json-guide-format.md#actions-a-guided-step-accepts)
7. **Snippet references** - When `--snippets-catalog` is supplied, every `snippet-ref` ID must be a key in that catalog

Example output with condition warnings:

```
✓ my-guide.json
  Warning: blocks[2].requirements[0]: Unknown condition type 'typo-requirement'
  Warning: blocks[5].objectives[0]: 'has-datasource:' requires an argument
```

Warnings are reported for a file even when that file also has errors.

In strict mode (`--strict`), warnings become errors and cause the command to fail. Some advice, such as the advice to add `targetstate` to a toggle step, is printed but does not fail the command.

### Package validation

**Validate a single package directory:**

```bash
node dist/cli/cli/index.js validate --package prometheus-grafana-101
```

This validates the `content.json` and `manifest.json` within the directory, including:

- JSON structure and schema compliance for both files
- Cross-file ID consistency (`content.json` `id` must match `manifest.json` `id`)
- Cross-file `schemaVersion` consistency: when both files set `schemaVersion`, the values must match, or validation fails with `SCHEMA_VERSION_MISMATCH`. A manifest that leaves it out gets the default with an INFO message and is not compared. The authoring commands apply the same rule. To fix a mismatch, set `schemaVersion` in `content.json` to the manifest's value.
- Asset reference validation (warns if `content.json` references `./assets/*` files that don't exist)
- Severity-based messages: ERROR for required fields, WARN for recommended fields, INFO for defaulted fields
- `testEnvironment` validation (warns on unrecognized tier values, invalid semver in `minVersion`)
- `minGrafanaVersion` validation — the top-level runtime floor must be valid semver. Distinct from `testEnvironment.minVersion`: the e2e preflight inherits this value only when no test floor is declared (see [package authoring](./package-authoring.md#mingrafanaversion))

**Validate a tree of package directories:**

```bash
node dist/cli/cli/index.js validate --packages src/bundled-interactives
```

This recursively discovers all package directories (any directory containing `manifest.json`) under the given root and validates each one. There is a convenience npm script for this:

```bash
npm run validate:packages
```

### Translation sidecar checks

A package that ships `i18n/*.json` translation sidecars ([`docs/design/I18N.md`](../design/I18N.md) §7.1, §9) gets its sidecars checked as part of package validation. A package with no sidecar gets no sidecar check, and its output does not change.

`validatePackage` reads the sidecars with `readPackageSidecars()` and passes them, with the parsed `content.json` and `manifest.json`, to `validateSidecars()` (`src/validation/sidecar/index.ts`). The checks are listed in `src/validation/sidecar/registry.ts`, and every code they emit is declared in `src/validation/sidecar/codes.ts`. A sidecar that cannot be read is an error (`sidecar_unreadable`, with the file path); the other sidecars are still checked.

Findings are routed by severity:

- **Error** findings go to `errors`, with their `remediation` line when the check sets one, and fail validation.
- **Warning** findings go to `messages` with `severity: 'warn'` and a `remediation` line, never to `warnings`. `--strict` promotes `warnings` to errors, and orphaned translations must never fail a build. A stale translation is an error by default and becomes a warning here with `--allow-stale-translations`.

| Check                     | Codes                                                                                                                                                             | Severity          | Status  |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- | ------- |
| `language-tag`            | `sidecar_filename_invalid`, `sidecar_language_invalid`, `sidecar_language_filename_mismatch`, `sidecar_language_is_canonical`, `sidecar_unicode_format_character` | error and warning | shipped |
| `manifest-block-fields`   | `sidecar_manifest_block_field`                                                                                                                                    | error             | shipped |
| `projection-conformance`  | `sidecar_structural_field`, `sidecar_field_not_translatable`, `sidecar_block_type_not_translatable`, `sidecar_steps_not_allowed`, `sidecar_reserved_field`        | error             | shipped |
| `orphan-key`              | `sidecar_orphan_key`, `sidecar_orphan_step`                                                                                                                       | warning           | shipped |
| `source-hash`             | `sidecar_missing_source_hash`, `sidecar_stale_translation`                                                                                                        | error and warning | shipped |
| `translatable-ids`        | `translatable_block_missing_id`, `translatable_step_missing_id`, `duplicate_block_id`, `duplicate_step_id`                                                        | error             | shipped |
| `text-dependent-selector` | `text_dependent_selector`                                                                                                                                         | error             | shipped |

A pending check is registered and returns no findings until its issue lands. Its codes are already in the union, so filling it means editing its file under `src/validation/sidecar/checks/` and its test, and flipping its status row in this table.

`manifest-block-fields` rejects any key in a sidecar's `manifest` block other than `description`, `category`, `reviewed`, `_sourceHash` and the tooling fields declared on `TranslationManifestEntrySchema`. Structural manifest fields such as `milestones`, `targeting` or `author` are named as such in the message.

### Translation coverage report

For a package with a readable sidecar, `--package` and `--packages` print one line per locale under the package's line:

```
✅ first-dashboard (first-dashboard)
  ja: 42/51 translated, 40 reviewed, 3 stale, available: no
```

The counts are translatable units, the ones availability counts: the `guide` entry, the `manifest` block and each translatable block with its steps. `translated` and `reviewed` count units whose every field has a translation, or a reviewed one, after per-field layering. `stale` counts the compiled `staleBlockIds`. `available` is `yes`, `no`, or `yes (kept by _available)` when only the latch keeps the guide offered. With `--format json` the result carries the same data as `translationCoverage`, with `available` as `yes`, `no` or `latched` and the count of untranslated fields as `missingFields`. The report is computed by `summarizeTranslationCoverage` (`src/lib/guide-translation/coverage.ts`). It never changes the result or the exit code, and a package with no sidecar prints as before.

## GitHub Actions integration

You can use the CLI in a GitHub Actions workflow to automatically validate guides on every push or pull request. Since this CLI is internal to the repo, the workflow builds it from source.

Here is a succinct example workflow:

```yaml
name: Validate Guides

on: [push, pull_request]

jobs:
  validate:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4

      - name: Setup Node.js
        uses: actions/setup-node@v4
        with:
          node-version: '24'
          cache: 'npm'

      - name: Install Dependencies
        run: npm ci

      - name: Build CLI
        run: npm run build:cli

      - name: Validate Guides
        run: npm run validate:strict
```

For package validation with repository freshness checks, see the [CI workflow example](#ci-workflow-example-with-package-validation) below.

---

## Build-repository command

Scans a package tree for `manifest.json` files, reads each package's `content.json` and `manifest.json`, and emits a denormalized `repository.json` mapping bare IDs to entry metadata.

### Basic syntax

```bash
node dist/cli/cli/index.js build-repository <root> [options]
```

### Arguments

- `<root>` (required): Root directory containing package directories.

### Options

- `-o, --output <file>`: Output file path. If omitted, writes to stdout.
- `-e, --exclude <paths...>`: Path(s) to exclude from the scan, relative to `<root>`. Excluded trees are not descended into. Use this when the root contains another repo (e.g. pathfinder-app) and you want to index only your packages.

### Translated guides

For each package with `i18n/<locale>.json` sidecars, the build compiles every locale and writes `content.<locale>.json` next to `content.json` for each **available** locale (docs/design/I18N.md §6.7, §7.2). Each compiled file is validated like a canonical `content.json`; one that fails is not written, its locale is not listed, and the build errors with the package and locale. An unreadable sidecar is also a build error, and so is a sidecar whose file name is not a canonical locale tag (`i18n/ja-jp.json` must be renamed `i18n/ja-JP.json`).

- The package's `repository.json` entry gets `translations`: the sorted locales that were written. The key is absent when nothing compiled, and the manifest's advisory `translations` is never copied. A manifest locale that is not available is reported as info, including for packages with no sidecars.
- The build prints one line per locale: available or not, with stale and fallback block counts. Stale guide titles and manifest entries are reported by `validate`.
- Files are written only after the error gate. Re-running overwrites with identical bytes and removes `content.<locale>.json` for locales that are no longer available, for packages that have sidecars.
- Packages without sidecars produce the same `repository.json` entry as before, and no files are written.
- Compiled files are build artifacts. Never commit them.

### Examples

**Build and write to file:**

```bash
node dist/cli/cli/index.js build-repository src/bundled-interactives -o src/bundled-interactives/repository.json
```

**Build and pipe to stdout:**

```bash
node dist/cli/cli/index.js build-repository src/bundled-interactives
```

**Exclude a subtree (e.g. when running from a repo that has pathfinder-app checked out):**

```bash
node pathfinder-app/dist/cli/cli/index.js build-repository . -e pathfinder-app -o repository.json
```

There are convenience npm scripts:

```bash
npm run repository:build   # Build and write to the bundled repository.json
npm run repository:check   # Rebuild to temp file and diff — fails if committed file is stale
```

### How discovery works

The command walks the directory tree starting at `<root>`. Any subdirectory at any depth containing `manifest.json` is treated as a package. The `assets/` subtree is skipped during traversal. Directories without `manifest.json` are not packages. If `--exclude` is used, any path equal to or under an excluded path is not descended into, so packages inside excluded trees are not discovered.

### Output format

The output is a JSON object mapping bare package IDs to `RepositoryEntry` objects. Each entry contains the package path and denormalized metadata from `manifest.json` (type, description, category, author, dependencies, targeting, testEnvironment, etc.), plus any unknown top-level manifest key forwarded verbatim as extension metadata — see [extension fields](./package-authoring.md#extension-fields) for the forwarding rules and the names the build refuses. Every `build-*` command writes JSON through the same formatter, so the same Prettier-where-available caveat applies — see [determinism](#determinism).

Diagnostics are printed to stderr — the per-package `forwarding N extension field(s): …` line, warnings, and errors — so the JSON on stdout stays parseable when piped.

---

## Build-stats command

Computes the block stats that completion tracking uses as its denominator and writes them into each package's `manifest.json` under a `stats` key. Authors never assert these numbers, so they cannot be wrong.

The arithmetic is not implemented here. It lives in `src/lib/guide-stats` (Tier 1, pure, dependency-free) so the CLI, an upload script, the plugin frontend, and a Go port all inherit one rule. This command is argument parsing, file IO, and ordering.

### Basic syntax

```bash
node dist/cli/cli/index.js build-stats <root> [options]
```

### Arguments

- `<root>` (required): Root directory containing package directories. Discovery is identical to `build-repository`.

### Options

- `-e, --exclude <paths...>`: Path(s) to exclude from the scan, relative to `<root>`. Excluded trees are not descended into.
- `--check`: Report packages whose committed stats have drifted from their content and exit non-zero. Writes nothing. A `<root>` holding no packages at all is an error under `--check` — a gate pointed at a moved root would otherwise report success having verified nothing.

### Examples

**Stamp every manifest under a package tree, then index it:**

```bash
node dist/cli/cli/index.js build-stats packages/
node dist/cli/cli/index.js build-repository packages/ -o dist/repository.json
```

Run `build-stats` first. The ordering is load-bearing: `build-repository` carries `stats` from each manifest onto its `repository.json` entry, so an index built before the manifests are stamped omits stats for every package. (`stats` is a declared field on both schemas, so it is copied by name rather than by the unknown-key forwarding that carries extension keys.)

**Fail CI when a committed manifest is stale:**

```bash
node dist/cli/cli/index.js build-stats packages/ --check
```

There are convenience npm scripts for the bundled tree:

```bash
npm run stats:build   # Stamp every manifest under src/bundled-interactives
npm run stats:check   # Fail if a committed manifest's stats have drifted
```

### What gets written

The `stats` key holds a fixed set of numbers in a fixed key order, so unchanged content re-stamps byte-identically:

- `version` — the stamp's rule version, bumped when the counting rule or these fields change. It is what lets a reader tell an old-rule stamp from a new-rule one; it says nothing about whether the guide changed.
- `blockCount` — the completion denominator.
- `sectionCount` — section containers, reported for authoring insight and not part of the denominator.
- `completableBlockCount` — counted blocks that can emit completion evidence.
- `finalCompletablePosition` — position of the last completable block, `0` when there is none.

### What gets counted

- Every block counts once, except containers (`section`, `assistant`, `collapsible`), which contribute their contents and nothing of their own. A section holding five blocks contributes five, not six.
- `multistep` and `guided` count as exactly one block each. Their inner steps are deliberately outside the denominator.
- `conditional` counts as one block, and neither branch is descended into. Descending into both would put blocks in the denominator the reader can never see.
- `snippet-ref` counts as one block, and its resolved contents inherit that single position. `src/snippet-engine/inline-refs.ts` splices the resolved blocks in before the parser sees the guide, so the stamped denominator is the **pre-inlining** count and a consumer must index the pre-inlining tree. Mapping an inlined block back to its ref is not an option today: the splice carries no provenance, so there is nothing to map back from.
- Progress is `position / total`, capped at 99 until the guide is complete. A guide reads 100% when the furthest evidenced position reaches `finalCompletablePosition`, so trailing prose after the last completable block does not hold it below 100%. A guide with `completableBlockCount === 0` completes when the end of its content is visible. There is no Mark complete button. See [Completion semantics](./interactive-examples/completion.md) for author-facing behavior and [`docs/design/COMPLETION-MODEL.md`](../design/COMPLETION-MODEL.md) for the rationale.
- A `path` or `journey` rolls up as its own body followed by its milestones in declared order. Milestones are measured before their parents.

### Strictness

A milestone missing from the tree, and a manifest that fails schema validation, both abort the run with a non-zero exit and nothing written. That is knowingly stricter than the sibling tooling — `build-graph` warns on an unresolvable milestone, `build-repository` degrades a manifest schema failure to a warning, and `docs-retrieval`'s package content keeps an unresolvable milestone as a locked placeholder. Those tolerate a partial tree at read time; this command's whole purpose is to produce a denominator that is never wrong, and a rollup silently missing a milestone would publish one that is. No manifest is written until every package in the tree has resolved, so a failed run leaves the tree completely unstamped rather than half-stamped.

One consequence worth knowing before putting `build-stats` ahead of `build-repository` in a pipeline that uses `--exclude`, and it is independent of the passthrough: if an excluded subtree holds a package that a path lists as a milestone, that milestone is missing from the tree, so `build-stats` aborts and leaves _unrelated_ packages unstamped too. `build-repository` with the same `--exclude` omits the entry and succeeds. The strictness is deliberate, but it converts a tree shape the sibling tolerates into a hard stop.

A duplicated milestone, and a milestone reachable through two parents, are both errors as well. Summing a package twice inflates the denominator, and because positions are first-occurrence-wins the second copy's blocks can never be evidenced — so the reader would be permanently stuck below 100%.

### `stats.blockCount` is not `inspect`'s `blockCount`

`pathfinder-cli inspect --format json` also emits a `blockCount`, counted over the whole tree — containers included, conditional branches descended. `manifest.stats.blockCount` is the completion denominator and counts neither. The two therefore disagree by design on the same guide: `inspect` answers "how many blocks are in this file", `stats` answers "what is the reader measured against".

### Determinism

Re-running on unchanged content is a byte-for-byte no-op: the command compares the computed stats against what is on disk and skips the write when they match. Stats keys are emitted in a fixed order and carry no timestamps. An existing `stats` key is replaced in place, so a manifest's authored key order survives a rewrite.

Output is formatted with Prettier using the project's configuration wherever Prettier resolves — a repo checkout, or any environment that has it installed. The published CLI image does not: Prettier is a devDependency and is absent from `RUNTIME_DEPS`, so every `build-*` command degrades to two-space `JSON.stringify` output with a trailing newline rather than failing. Both forms are valid JSON and `--check` compares stats field by field, so neither reads as drift against the other; a tree stamped from the image and then re-stamped locally will show a formatting-only diff, though.

The run that first stamps a manifest can re-expand nested objects an author had collapsed onto one line — both forms are Prettier-clean, and the file is stable from that run onward.

---

## Build-graph command

Reads one or more `repository.json` files, constructs an in-memory dependency graph, performs lint checks, and outputs D3-compatible JSON.

### Basic syntax

```bash
node dist/cli/cli/index.js build-graph <repositories...> [options]
```

### Arguments

- `<repositories...>` (required): One or more repository entries in `name:path` format.

The `name` is a label for the repository (used in graph node metadata). The `path` is the filesystem path to a `repository.json` file.

### Options

- `-o, --output <file>`: Output file path. If omitted, writes to stdout.
- `--lint` / `--no-lint`: Enable or suppress lint output. Lint is enabled by default.

### Examples

**Build graph from the bundled repository:**

```bash
node dist/cli/cli/index.js build-graph bundled:src/bundled-interactives/repository.json
```

**Build graph from multiple repositories:**

```bash
node dist/cli/cli/index.js build-graph \
  bundled:src/bundled-interactives/repository.json \
  tutorials:../interactive-tutorials/repository.json \
  -o graph.json
```

### Lint checks

When lint is enabled (the default), the command checks for:

- **Broken references**: dependency targets that don't exist as real packages or virtual capabilities
- **Broken milestones/tracks**: `milestones` and `tracks` entries that don't resolve to existing packages
- **Cycles**: detected via DFS in `depends` (error), `recommends` (warning), `milestones` (error), and `tracks` (error) edge types
- **Orphaned packages**: packages with no incoming or outgoing edges
- **Missing metadata**: packages without `description` or `category`

Lint messages are printed to stderr. The graph JSON is written to stdout or the output file.

### Output format

The output is a D3-compatible JSON object with `nodes`, `edges`, and `metadata`:

- **Nodes** contain full manifest metadata plus `id`, `repository`, and an optional `virtual: true` flag for capability nodes
- **Edges** have `source`, `target`, and `type` (`depends`, `recommends`, `suggests`, `provides`, `conflicts`, `replaces`, `milestones`, `tracks`)
- **Metadata** includes `generatedAt` timestamp, repository names, and node/edge counts

---

## Build-snippets command

Generates a snippet catalog (`index.json`) from a directory of snippet bodies. Snippet bodies (`<id>.json`) are the source of truth; the catalog is always regenerated, never hand-edited. The catalog is consumed by the snippet engine, which resolves `snippet-ref` blocks by fetching `<id>.json` at parse time.

### Basic syntax

```bash
node dist/cli/cli/index.js build-snippets <dir> [options]
```

### Arguments

- `<dir>` (required): Directory containing snippet bodies, one JSON file per snippet named `<id>.json`.

### Options

- `-o, --output <file>`: Output file path. Defaults to `<dir>/index.json`.

### How it works

The command reads every `*.json` file in `<dir>` except `index.json`, validates each against the snippet schema, and builds a catalog mapping each snippet `id` to its `id`, `title`, `description`, and optional `category`, `tags`, and `schemaVersion`. It enforces three rules: each file name must equal the `id` inside it (the resolver fetches `<id>.json`), ids must be unique, and a `guided` block in a snippet body must not use the `navigate` or `popout` actions (the same rule `validate` applies to a guide). If any body fails validation, a file name does not match its id, an id is duplicated, or a guided step uses an unsupported action, no output is written and the command exits non-zero.

Snippet bodies live in the content repository alongside package content, not in this plugin repo. A convenience npm script wraps the command — append the snippet directory:

```bash
npm run snippets:build -- <dir>
```

---

## Snippet checks in authoring commands

`add-block`, `add-step`, `add-choice`, `add-hint`, `edit-block`, `move-block`, `remove-block`, `rename-block`, `rename-id`, `set-manifest` and `stamp-ids` accept `--snippets-catalog <file>`, the same generated snippet `index.json` that `validate` takes:

```bash
node dist/cli/cli/index.js rename-id guides/my-guide new-id --snippets-catalog /tmp/snippets-index.json
```

- A write fails, and changes nothing, when a `snippet-ref` in the result is not a key in the catalog.
- A missing or invalid catalog fails the command with `INVALID_OPTIONS` before any change.
- The check covers the whole guide, not only what the command changes. A dangling reference that was already there blocks every write until it is removed.
- Leaving the flag off skips the check. Nothing looks for a catalog by convention.
- The check also runs while a block is unfinished, such as a `multistep` with no steps or a `conditional` with no conditions.
- `stamp-ids --check` writes nothing, so it loads the catalog but does not check the guide.

The MCP authoring tools do not take a catalog.

---

## Stamp-ids command

Gives an `id` to every translatable block, and to every step of a `multistep` or `guided` block, that has none ([`docs/design/I18N.md`](../design/I18N.md) §6.5, §12.2). A translation sidecar addresses a block or step by `id`, so this is how an English-only guide becomes translatable. It never changes an existing `id`. The rule is the pure function `stampIds` in `src/cli/utils/package-io/stamp-ids.ts`; the command reads the package, applies it, checks the result with the same validation as the authoring commands, and writes `content.json` only.

### Basic syntax

```bash
node dist/cli/cli/index.js stamp-ids <dir> [options]
```

### Arguments

- `<dir>` (required): The package directory, holding `content.json` and an optional `manifest.json`.

### Options

- `--check`: Print the ids that would be stamped and exit non-zero if there are any. Writes nothing.

### The rule

Blocks are visited depth-first in document order, including the children of `section`, `collapsible` and `assistant` blocks and both branches of a `conditional`.

- A block whose type is in the projection table (`src/lib/guide-translation/projection-table.ts`) and has no `id` gets `<type>-<n>`, where `n` is the smallest positive integer that makes the id unused in the guide.
- A step of a `multistep` or `guided` block without an `id` gets `<block-id>-step-<k>`, where `k` is the smallest positive integer that makes the id unused.
- Block types outside the table (`quiz`, `callout`, and the rest) are not touched.

In a package that ships a sidecar, `add-block` and `add-step` apply the same rule to the whole guide after their edit, so a new translatable block or step never lands without an id. Blocks of other types keep their read-time ids. An id-less translatable block can't anchor their `--after`, `--before` or `--parent` there until it is stamped, though `inspect` shows it an id. Run `stamp-ids` first. The MCP `add_block` and `add_step` tools don't see the sidecar and keep the read-time rule.

Ids are not random and not time-based, so the same input always gives the same output, and a second run on the output stamps nothing and does not write. Unlike the ids `readPackage` mints for the other commands (highest number plus one, blocks of every type), these fill the smallest free number. Stamped ids replace the step keys the runtime derives today, so stamping a guide that readers already started resets their saved step progress once.

### Examples

```bash
# Stamp the ids a translation needs
node dist/cli/cli/index.js stamp-ids guides/first-dashboard

# See what would be stamped, without writing (exit 1 if anything would be)
node dist/cli/cli/index.js stamp-ids guides/first-dashboard --check
```

---

## Sync-translations command

Writes the tooling-owned fields of a package's translation sidecars (`i18n/<tag>.json`, [`docs/design/I18N.md`](../design/I18N.md) §6.8, §7.1, §9). It is the only writer of those fields: `validate` stays read-only, and nothing runs this command in CI. The rules live in `src/lib/guide-translation/sync-translations.ts`; the command reads the package, asks git for `baseRef`, and writes through `writePackageSidecar`.

### Basic syntax

```bash
node dist/cli/cli/index.js sync-translations <dir> [options]
```

### Arguments

- `<dir>` (required): The package directory, holding `content.json`, an optional `manifest.json` and `i18n/`.

### Options

- `--locale <tag>`: Sync only this sidecar. The other sidecars still layer into the availability rule, but are not written.
- `--accept <entry...>`: Re-stamp `_sourceHash` on the named entries of `--locale`, which is required with it. This is the translator asserting that the translation now matches the current English. It never re-stamps `_reviewHash`, so it never restores a lapsed review. Name the `guide` entry as `guide`, the `manifest` entry as `manifest`, and a block by its id; write `block:<id>` for a block whose id is itself `guide` or `manifest`. Put the package directory before this option, because it takes a list.
- `--check`: Print what would be written and exit non-zero if anything would be. Writes nothing.

### What a plain run stamps

For each sidecar, in this order:

| Field         | Where                                 | Rule                                                                                                                                                             |
| ------------- | ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `_sourceHash` | Each block entry, `guide`, `manifest` | Stamped when the entry has translated text and no hash. Hashes the current English with the functions in `source-hash.ts`.                                       |
| `_reviewHash` | Each entry with `reviewed: true`      | Stamped when the entry has translated text and no review hash. Hashes the translated text, so a later edit to it ends the review.                                |
| `_available`  | Sidecar root                          | Stamped as `true` the first time every translatable unit resolves to a reviewed translation (the derived rule in `availableLocales`). Never removed by the tool. |
| `baseRef`     | Sidecar root                          | Set to the commit that last changed `content.json`, with its repository-relative path, only when every entry's `_sourceHash` matches the current English.        |

A hash that is present but no longer matches is **never** re-stamped by a plain run, because that would hide a stale or changed translation. It is reported instead: entries whose English changed are listed as stale, and entries whose translated text changed since they were reviewed are listed as lapsed. A stale entry stays stale until a translator runs `--accept` for it. A lapsed entry stops counting as reviewed (so it no longer counts toward availability or coverage) until a reviewer checks the new text, deletes its `_reviewHash`, and runs `sync-translations` again, which stamps a new review hash.

`baseRef` is left absent or unchanged, with a note and no error, outside a git repository, in a shallow clone, when `content.json` has uncommitted changes, or while any entry is stale or has no English source. A second run with no input change writes nothing. Writes keep the file's key order and two-space JSON formatting with a trailing newline.

### Examples

```bash
# After editing i18n/ja.json: stamp what is missing
node dist/cli/cli/index.js sync-translations guides/first-dashboard

# See what a run would change, without writing (exit 1 if anything would change)
node dist/cli/cli/index.js sync-translations guides/first-dashboard --check

# The Japanese translation of two entries was brought up to date by hand
node dist/cli/cli/index.js sync-translations guides/first-dashboard --locale ja --accept intro guide
```

---

## Schema command

Exports Zod validation schemas as JSON Schema, enabling cross-language consumers (e.g. Go) to couple to the CLI binary rather than maintaining duplicate schemas.

### Basic syntax

```bash
node dist/cli/cli/index.js schema <name> [options]
```

### Arguments

- `<name>` (optional): Name of the schema to export. Required unless `--list` or `--all` is used.

### Options

- `--list`: List available schema names with descriptions.
- `--all`: Export all schemas as a single JSON object keyed by name.
- `--include-version`: Include `CURRENT_SCHEMA_VERSION` in output metadata as `x-schema-version`.

### Available schemas

These mirror the `description` strings in `SCHEMA_REGISTRY` (`src/cli/commands/schema.ts`), which is authoritative — `pathfinder-cli schema --list` prints them verbatim.

| Name               | Description                                                                 |
| ------------------ | --------------------------------------------------------------------------- |
| `guide`            | Root JSON guide schema (strict, no extra fields)                            |
| `block`            | Union of all block types with depth-limited nesting                         |
| `content`          | Content JSON schema (`content.json` in two-file packages)                   |
| `manifest`         | Manifest JSON schema (`manifest.json`, without cross-field refinement)      |
| `repository`       | Repository index schema (`repository.json`)                                 |
| `graph`            | Dependency graph schema (D3-compatible output)                              |
| `e2e-report`       | E2E single-guide test report (open-world: no `additionalProperties: false`) |
| `e2e-multi-report` | E2E multi-guide aggregate test report (open-world)                          |

The `manifest` and `repository` exports are open at the top level only (`additionalProperties: {}` on the manifest root and on each repository entry); see [extension fields](./package-authoring.md#extension-fields).

### Examples

**Export a single schema:**

```bash
node dist/cli/cli/index.js schema guide > guide-schema.json
```

**List all available schemas:**

```bash
node dist/cli/cli/index.js schema --list
```

**Export all schemas to a single file:**

```bash
node dist/cli/cli/index.js schema --all > all-schemas.json
```

**Export with version metadata:**

```bash
node dist/cli/cli/index.js schema guide --include-version
```

There is a convenience npm script for exporting all schemas:

```bash
npm run schema:export
```

### Refinement annotations

Since Zod `.refine()` calls cannot be expressed in JSON Schema, the output includes an `x-refinements` extension property that documents cross-field rules as human-readable strings. For example:

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "x-refinements": [
    "Non-noop actions require 'reftarget' (step and interactive blocks)",
    "formfill with validateInput requires 'targetvalue' (step and interactive blocks)"
  ]
}
```

Consumers in other languages should reimplement these rules in their own validation logic.

---

## Find-steps command

Searches step-by-step procedures from guides the live e2e suite currently passes, so the selectors it returns are known to work. It is the same implementation the `pathfinder_find_steps` MCP tool serves; see [MCP server](./MCP_SERVER.md#repository-tools-p6). Guides are filtered by the public package-health report to `healthy` with no `blockedBy` (`PATHFINDER_PACKAGE_HEALTH_URL` overrides its URL); if the report cannot be read the command fails rather than search an unfiltered index. The first call in a process builds the index in memory from the catalog, the report, and each passing guide (a few seconds when guides must be fetched); each query is searched and returned as its own group (`--limit` is per query, default 2, max 5) whose first result has the steps and later ones are summaries, so fetch one with `--procedure-id` when it fits better; search results are lean (no guide title, lead-in, outro or `startsOn`; step `requirements` only beyond `on-page:<step page>` and `exists-reftarget`; `matchedSteps` only when not every shown step), and a weak group whose query has a word found in no procedure hints a reworded query without it and without stopwords (name third-party platforms by the Grafana process, not the product); a procedure already shown in full by an earlier group comes back as a summary with `fullIn`; a full result also prints one `part K of N in "<path or guide>"` line naming its `previous` and `next` neighbours (`nextProcedure`/`previousProcedure` in the JSON; `?` unverified), a procedure of more than 15 steps shows only the navigation steps and a window of 3 steps around each matched step (the first 7 steps after the navigation when none is matched) with each gap marked `... steps X-Y omitted`, and `--procedure-id` (exactly one of `--queries` or `--procedure-id`; repeat it, up to 8 ids, to fetch several parts in one call: results in request order, the outline once per path, unknown ids in `notFound`) returns every step plus the full outline (`>` current, `?` unverified), and steps print their `page` only where it changes, and a group is marked `(no strong match)` when a query word appears in no procedure, nothing matches, the query has no distinctive word, the top hit lacks a distinctive word, or the best score is low; a query of only common words gets a hint to check each product-specific step (the exact rule is in [MCP server](./MCP_SERVER.md#repository-tools-p6)). Each guide's fetched content is cached under `$XDG_CACHE_HOME/pathfinder-cli/step-index` (macOS: `~/Library/Caches/pathfinder-cli/step-index`), one file per guide and health revision; the index itself is rebuilt in memory every process, so the directory is safe to delete. A `procedureId` is valid only within the index build that returned it (`stats.healthRevision`/`stats.builtAt`). A guide whose content returns 404 or cannot be parsed is counted in `stats.unavailableGuides` and skipped; other fetch failures (including a response body that times out) are retried once and any still failing are counted in `stats.fetchFailedGuides` (the partial index is served and rebuilt on the next recheck, fetching only those guides). When the catalog has guides but none yields a procedure, including when none is eligible, the command fails with `EMPTY_INDEX`. A long-running process rechecks its held index at most every 10 minutes and keeps serving the last good one if a recheck fails (health or catalog unreadable, an empty rebuild, or guides whose content could not be fetched); a partial rebuild at a new revision or catalog replaces it. `code-block` blocks are indexed as `code-block` steps on their `reftarget`; a conditional contributes only its `whenTrue` branch.

```bash
node dist/cli/cli/index.js find-steps --queries "dependent service filter"
node dist/cli/cli/index.js find-steps --queries "create dashboard" --queries "configure loki data source" --page-url /dashboard/new --limit 3
node dist/cli/cli/index.js find-steps --procedure-id grafana-quickpizza-working-filters#2
node dist/cli/cli/index.js find-steps --procedure-id grafana-quickpizza-working-filters#2 --procedure-id grafana-quickpizza-working-filters#3
```

## Find-guides command

Searches the public package catalog (`repository.json`) for interactive guides and learning paths, ranked by relevance. It is the same implementation the `pathfinder_find_guides` MCP tool serves; see [MCP server](./MCP_SERVER.md#repository-tools-p6) for the ranking rules and result fields. Bundled guides and guides authored on a stack are not searched.

### Basic syntax

```bash
node dist/cli/cli/index.js find-guides --queries <text> [--queries <text> ...] [options]
node dist/cli/cli/index.js find-guides --page-url <path> [options]
```

Pass at least one `--queries` or a `--page-url`. Repeat `--queries`, `--categories`, and `--exclude-ids` once per value.

### Options

- `--queries <text>`: A short search, up to six. Mix the user's words with the Grafana product names they imply.
- `--page-url <path>`: The Grafana page path the user is on, for example `/a/grafana-adaptivelogs-app/overview`. Boosts guides targeted at that page; on its own it lists what applies to that page.
- `--categories <category>`: Only these categories. An unknown category fails and lists the valid ones.
- `--type <guide|path>`: `path` returns learning paths only; `guide` returns single guides and path steps.
- `--platform <cloud|oss>`: Hide guides that do not apply to this platform.
- `--exclude-ids <id>`: Leave out guides already shown.
- `--limit <n>`: Maximum results, 1 to 15 (default 5).
- `--instance-url <url>`: A Grafana origin; adds an absolute `launchUrl` to each result.

The repository comes from `PATHFINDER_REPOSITORY_URL` when set, and the public CDN otherwise.

### Output

Text output lists each result with its type, relevance (`strong` or `partial`), matched fields, starting page, matched path steps, and the link that opens it. `--format json` prints the structured outcome; its `data` is exactly the `pathfinder_find_guides` response.

### Examples

```bash
node dist/cli/cli/index.js find-guides --queries "my log bill is too high" --queries "adaptive logs" --queries "log volume"
node dist/cli/cli/index.js find-guides --page-url /a/grafana-synthetic-monitoring-app --platform cloud
node dist/cli/cli/index.js --format json find-guides --queries postgresql --type path
```

### Live quality check

The ranking unit tests run offline over a small synthetic catalog. To measure search quality against the real published catalog, run:

```bash
npm run eval:guide-search
```

It builds the CLI, runs each case in `scripts/guide-search-eval/cases.json` through `find-guides` against the live catalog (or `PATHFINDER_REPOSITORY_URL` when set), and prints top-three recall, `noStrongMatch` correctness on the cases with no right answer, and every miss. It exits non-zero when top-three recall is below 90% or any no-answer case reports a strong match. Pass `--json` to `node scripts/guide-search-eval/evaluate.js` for a machine-readable report.

The check needs the network and the catalog changes underneath it, so it does not run in `npm test` or on pull requests. When a case fails because the catalog changed, update the case's expected ids rather than the thresholds.

---

## CI workflow example with package validation

This GitHub Actions snippet validates packages and checks `repository.json` and manifest-stats freshness — the pattern used in this repository's `.github/workflows/ci.yml`:

```yaml
validate-packages:
  name: Validate packages
  runs-on: ubuntu-latest
  timeout-minutes: 5
  steps:
    - uses: actions/checkout@v4

    - name: Setup Node.js
      uses: actions/setup-node@v4
      with:
        node-version: '24'
        cache: 'npm'

    - name: Install dependencies
      run: npm ci

    - name: Build CLI
      run: npm run build:cli

    - name: Validate bundled packages
      run: npm run validate:packages

    - name: Check repository.json freshness
      run: npm run repository:check

    - name: Check manifest stats freshness
      run: npm run stats:check
```

The `repository:check` script rebuilds `repository.json` to a temp file and diffs it against the committed version. If the committed file is stale (a manifest was changed without rebuilding), the diff fails and CI reports an error. `stats:check` does the same job for the `stats` key stamped into each `manifest.json`, without writing anything.
