# Package authoring guide

This guide covers the two-file package model used by Grafana Pathfinder. It is intended for content authors in the `interactive-tutorials` repository and enablement teams creating packages in any repository.

For the block-level guide format (actions, requirements, sequences, quizzes), see the [JSON guide format](./interactive-examples/json-guide-format.md). For CLI commands that validate, build, and graph packages, see [CLI tools](./CLI_TOOLS.md). For the runtime resolver architecture, see [system patterns](../../.cursor/rules/systemPatterns.mdc). For the prescriptive type/schema synchronization checklist, see [schema-type coupling rules](../../.cursor/rules/schema-coupling.mdc).

---

## Package directory structure

A package is a directory containing at minimum `content.json`. An optional `manifest.json` carries metadata, dependencies, and targeting. An optional `assets/` directory holds images and other non-JSON resources.

```
prometheus-grafana-101/
├── content.json          ← content blocks (what the user sees)
├── manifest.json         ← metadata, dependencies, targeting
└── assets/               ← optional images and diagrams
    └── architecture.png
```

The directory name should match the package `id`.

### File ownership

| File            | Required | Who edits it                           | Contains                                                    |
| --------------- | -------- | -------------------------------------- | ----------------------------------------------------------- |
| `content.json`  | Yes      | Content authors (block editor)         | `schemaVersion`, `id`, `title`, `blocks`                    |
| `manifest.json` | No       | Product, enablement, recommender teams | Flat metadata, dependencies, `targeting`, `testEnvironment` |
| `assets/`       | No       | Content authors                        | Images, diagrams, supplementary non-JSON resources          |

Content and metadata are separate files because they serve different consumers, are authored by different roles, and change for different reasons. Git diffs stay scoped to the concern being changed. The block editor authors `content.json`; the manifest fields it can compute from the content — `type`, `repository`, the `stats` stamp, and `startingLocation` — it derives, and everything else in an existing manifest it leaves untouched. A `startingLocation` it did not author counts as untouchable too (see [Custom guides](./CUSTOM_GUIDES.md)).

### Cross-file consistency rule

The `id` field must match between `content.json` and `manifest.json`. The CLI enforces this — a mismatch produces an error.

### Extension metadata

Package directories may contain arbitrary additional files and subdirectories beyond the reserved names (`content.json`, `manifest.json`, `assets/`). These are invisible to Pathfinder — the CLI does not parse, validate, or warn about them. Use tool-specific subdirectories (e.g., `testdata/`, `grafana-docs/`) to avoid collisions.

---

## content.json reference

The content file is what the block editor produces. It contains only the fields needed to render the guide.

| Field           | Type          | Required | Description                                                                                    |
| --------------- | ------------- | -------- | ---------------------------------------------------------------------------------------------- |
| `schemaVersion` | `string`      | No       | Schema version                                                                                 |
| `id`            | `string`      | Yes      | Bare package identifier — must match `manifest.json`                                           |
| `title`         | `string`      | Yes      | Display title for the guide                                                                    |
| `blocks`        | `JsonBlock[]` | Yes      | Array of content blocks (see [JSON guide format](./interactive-examples/json-guide-format.md)) |

---

## manifest.json field reference

The manifest carries metadata, dependencies, and targeting as flat top-level fields. All fields except `id` and `type` are optional.

| Field               | Type                                 | Required                      | Default                   | Description                                                                                                                                                                                                               |
| ------------------- | ------------------------------------ | ----------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `schemaVersion`     | `string`                             | No                            | `"1.1.0"`                 | Schema version                                                                                                                                                                                                            |
| `id`                | `string`                             | **Yes**                       | —                         | Bare package identifier — must match `content.json`                                                                                                                                                                       |
| `type`              | `"guide"` \| `"path"` \| `"journey"` | **Yes**                       | —                         | Package type                                                                                                                                                                                                              |
| `repository`        | `string`                             | No                            | `"interactive-tutorials"` | Provenance — which repository this package belongs to                                                                                                                                                                     |
| `milestones`        | `string[]`                           | Required for `path`/`journey` | —                         | Ordered bare IDs of child packages — the always-present default sequence ("Fundamentals")                                                                                                                                 |
| `tracks`            | `Track[]`                            | No — `path` only              | —                         | Named, independently-ordered guide sequences alongside `milestones` (see [tracks](#tracks))                                                                                                                               |
| `description`       | `string`                             | Recommended                   | —                         | Full description for display and search                                                                                                                                                                                   |
| `language`          | `string`                             | No                            | `"en"`                    | Content language (BCP 47 tag)                                                                                                                                                                                             |
| `translations`      | `string[]`                           | No                            | —                         | Advisory list of translated locales; `build-repository` computes the entry's list from sidecars instead (see [CLI tools](./CLI_TOOLS.md#translated-guides))                                                               |
| `category`          | `string`                             | **Yes** (CLI validation)      | —                         | Content category for taxonomy; any non-blank value passes `validate`, which fails on a missing or blank one. Runtime loading does not require it                                                                          |
| `author`            | `{ name?, team? }`                   | Recommended                   | —                         | Content author or owning team; the CLI and MCP fill it (see [Author defaults](#author-defaults))                                                                                                                          |
| `startingLocation`  | `string`                             | Recommended                   | `"/"`                     | URL path where the guide expects to begin execution                                                                                                                                                                       |
| `depends`           | `DependencyList`                     | No                            | —                         | Hard prerequisites — must be completed first                                                                                                                                                                              |
| `recommends`        | `DependencyList`                     | No                            | —                         | Soft prerequisites — recommended but not required                                                                                                                                                                         |
| `prerequisites`     | `{ id, label, format? }[]`           | No                            | —                         | Ordered learner notices shown before guide content or path navigation. Each `id` is stable, nonblank, and unique by its exact string value within the manifest. Labels remain unchanged and display literally by default. |
| `suggests`          | `DependencyList`                     | No                            | —                         | Related content for enrichment                                                                                                                                                                                            |
| `provides`          | `string[]`                           | No                            | —                         | Virtual capabilities this guide provides on completion                                                                                                                                                                    |
| `conflicts`         | `string[]`                           | No                            | —                         | Packages this one conflicts with (mutually exclusive)                                                                                                                                                                     |
| `replaces`          | `string[]`                           | No                            | —                         | Packages this one supersedes entirely                                                                                                                                                                                     |
| `targeting`         | `{ match? }`                         | No                            | —                         | Advisory recommendation targeting (see [targeting](#targeting))                                                                                                                                                           |
| `testEnvironment`   | `TestEnvironment`                    | Recommended                   | `{ tier: "cloud" }`       | Test infrastructure requirements (see [testEnvironment](#testenvironment))                                                                                                                                                |
| `minGrafanaVersion` | `string` (semver)                    | No                            | —                         | Lowest Grafana this guide is written for — the docs panel warns readers below it (see [minGrafanaVersion](#mingrafanaversion))                                                                                            |

### Prerequisites

Prerequisites are display-only metadata. They do not check completion, control access, filter content, affect progress, or change test execution. They apply only to the manifest that declares them; a path's notices do not pass to its members.

Each prerequisite has `id: string`, `label: string`, and an optional `format: "markdown"`. Both values must be nonblank; validation preserves the retained strings exactly. IDs must be stable and unique by their exact string value within one manifest. Without the format field, labels display as literal text. With `format: "markdown"`, labels support inline links, bold, italics, and inline code. Links support only absolute HTTPS URLs without credentials. They open in a new browser tab. Unsupported destinations display as text. HTML, headings, lists, images, embeds, interactive content, and other Markdown syntax are not supported.

Authoring and CLI validation reject malformed prerequisite declarations. Runtime readers omit an invalid prerequisite field without rejecting an otherwise valid guide or path. With unknown format values, otherwise valid labels display as literal text.

### Author defaults

`author` is never required and a missing one never fails validation. The authoring CLI and MCP fill it so a guide is never anonymous:

- `pathfinder-cli create` and `pathfinder_create_package` take `authorName` and `authorTeam` (`--author-name`, `--author-team` on the command line). The MCP session carries the author to later calls, and `pathfinder_finalize_for_app_platform` fills it for a manifest that never went through create.
- With no author supplied, the CLI and the stdio MCP use git's `user.name`; the hosted HTTP MCP never reads the server's identity. Either falls back to `pathfinder-mcp`. The OS username is not used.
- An author already present is never overwritten, except a fallback placeholder (`pathfinder-mcp`, or the block editor's `pathfinder-block-editor`), which a real identity may replace. One fallback never replaces the other, so the value shows which surface produced the guide.
- Only `author` is defaulted. `description`, `estimatedMinutes`, `category`, `startingLocation`, and `targeting` stay author-declared.

The fallback names live in `src/types/author-defaults.ts`.

### Extension fields

Any top-level key not listed above is extension metadata. It survives validation unchanged and `pathfinder-cli build-repository` forwards it verbatim into that package's entry in `repository.json`, so adding one costs no CLI change. Two names are refused with a warning because the build computes them itself: `path` (from the package directory) and `title` (from `content.json`). `__proto__` is refused as well, though a JSON `__proto__` key is already dropped during parsing. Named manifest fields are never forwarded generically, so `id`, `schemaVersion`, `repository`, and `language` still do not appear in a repository entry.

Because forwarding is silent and unvalidated, an extension key's **shape is never checked** — a consumer reading `entry.stats.blockCount` gets whatever the author typed, including a string, a nested object, or nothing at all. The consumer owns that validation. The same openness means a misspelled known field (`startingLocaton`) is not rejected: it is forwarded as an extension field while the real field quietly takes its default. `build-repository` lists the keys it forwards for each package so a typo is visible in the build log — check that line when a manifest field appears not to take effect.

If a key becomes load-bearing, promote it to a named field in the schema — that is the intended migration path and it needs no rename.

A stamped manifest carries a top-level `stats` key, which reaches `repository.json` by exactly this route. It is generated, never hand-authored — see [build-stats](./CLI_TOOLS.md#what-gets-written).

### Package IDs must not collide across repositories

Outside the seven synchronized fallback tutorials, a bare package `id` must be unique across **every** repository a stack can see — bundled, CDN, and private App Platform (custom) guides. The default lookup order is bundled → recommender or CDN → App Platform. Only the seven migrated tutorials prefer an enabled recommender before bundled. The first match wins, so if a private guide reuses a bundled/CDN id, any resolver-mediated lookup for that id (a milestone reference, a `recommends`/`suggests` entry) serves the **public** package, while a Custom Guides card opens the **private** one directly — a split-brain with no warning. Only published App Platform guides participate in bare-ID resolution; direct `backend-guide:` loading also serves drafts so authors can use preview links and restore an open tab. This is convention-only today; the safeguard is to give private guide IDs a distinguishing prefix (e.g. an `fe-` team prefix) so collisions with public content stay vanishingly unlikely.

---

## Tracks

`tracks` (Path Tracks RFC) declares named, independently-ordered guide sequences for one path, one per audience or role — additive alongside the always-present `milestones` default ("Fundamentals"). Each entry is:

```jsonc
{ "trackId": "builder", "label": "Builder", "guides": ["welcome-to-grafana", "builder-advanced-panels"] }
```

- `trackId` (`string`, required) — a stable identifier, unique within one manifest's `tracks` list. Cannot be `"foundations"` — that id is reserved for the default sequence's cover-page tab.
- `label` (`string`, required) — the human-facing name shown on the cover page's tab for this track.
- `guides` (`string[]`, required, non-empty) — the track's own complete ordered sequence of bare package IDs. **Not** a subset or reordering of `milestones`: a track may include guides `milestones` never had, omit guides `milestones` has, and interleave role-specific content anywhere in the sequence.

`milestones` is never itself represented as a `tracks` entry, and `tracks` is valid only when `type` is `path` — narrower than the `path`-or-`journey` gate `milestones` uses, since a journey is a fixed reading order and tracks presenting the same content in a different order don't apply to it. On the cover page, each declared track gets its own tab alongside Foundations; when a manifest declares no `tracks`, the cover page renders exactly as it did before — a single flat list, no tabs.

---

## Dependency quick reference

Dependency fields use **conjunctive normal form** (CNF): the outer array is AND, inner arrays are OR. This maps to Debian's established syntax where commas separate AND-clauses and pipes separate OR-alternatives.

### AND/OR syntax

| JSON                     | Meaning                          | Debian equivalent |
| ------------------------ | -------------------------------- | ----------------- |
| `["A", "B"]`             | A **and** B                      | `A, B`            |
| `[["A", "B"]]`           | A **or** B                       | `A \| B`          |
| `[["A", "B"], "C"]`      | (A **or** B) **and** C           | `A \| B, C`       |
| `["A", ["B", "C"], "D"]` | A **and** (B **or** C) **and** D | `A, B \| C, D`    |

### Dependency field semantics

| Field        | Meaning                                                                       | Effect                                    |
| ------------ | ----------------------------------------------------------------------------- | ----------------------------------------- |
| `depends`    | Hard prerequisite — must be completed before this guide is accessible         | Blocks access                             |
| `recommends` | Soft prerequisite — most users benefit from completing first                  | Prompts but does not block                |
| `suggests`   | Related content that enhances understanding                                   | Informational only                        |
| `provides`   | Completing this guide satisfies any dependency on the named capability        | Enables virtual capabilities              |
| `conflicts`  | Cannot be meaningfully used together (deprecated content, mutually exclusive) | Schema-only — not enforced at runtime yet |
| `replaces`   | This guide supersedes another entirely                                        | Schema-only — not enforced at runtime yet |

### Virtual capabilities

Multiple guides can `provides` the same abstract capability. Any guide depending on that capability is satisfied when any provider is completed:

```json
// prometheus-grafana-101/manifest.json
{ "provides": ["datasource-configured"] }

// loki-grafana-101/manifest.json
{ "provides": ["datasource-configured"] }

// advanced-queries/manifest.json — either provider satisfies this
{ "depends": ["datasource-configured"] }
```

### Example: guide with hard and soft dependencies

```json
{
  "depends": ["welcome-to-grafana", ["prometheus-grafana-101", "loki-grafana-101"]],
  "recommends": ["first-dashboard"],
  "provides": ["advanced-queries-complete"]
}
```

This means: the user must complete `welcome-to-grafana` AND either `prometheus-grafana-101` or `loki-grafana-101`. Completing `first-dashboard` first is recommended but not required. On completion, the capability `advanced-queries-complete` is satisfied.

---

## Targeting

The `targeting.match` field follows the recommender's match expression grammar. It controls when the context engine recommends this guide. Expressions use combinators (`and`, `or`) over match predicates.

### Examples from bundled guides

**Single URL prefix:**

```json
{
  "targeting": {
    "match": { "urlPrefix": "/" }
  }
}
```

**Combined URL and platform:**

```json
{
  "targeting": {
    "match": {
      "and": [{ "urlPrefix": "/connections" }, { "targetPlatform": "oss" }]
    }
  }
}
```

The `match` field is loosely typed — the recommender owns match semantics. The schema accepts `Record<string, unknown>` to allow the grammar to evolve without schema changes.

---

## testEnvironment

The `testEnvironment` field declares what infrastructure a guide needs for Layer 4 E2E testing.

| Field         | Type       | Description                                                               |
| ------------- | ---------- | ------------------------------------------------------------------------- |
| `tier`        | `string`   | Environment tier: `"local"` (OSS/Docker), `"cloud"` (Grafana Cloud), etc. |
| `minVersion`  | `string`   | Minimum Grafana version (semver, e.g., `"12.2.0"`)                        |
| `datasets`    | `string[]` | Named datasets the environment must provision                             |
| `datasources` | `string[]` | Data source types the environment must have                               |
| `plugins`     | `string[]` | Plugin IDs the environment must have installed                            |
| `instance`    | `string`   | Specific Grafana instance hostname (e.g., `play.grafana.org`)             |

When `testEnvironment` is omitted, the default is `{ tier: "cloud" }`.

### Example

```json
{
  "testEnvironment": {
    "tier": "local",
    "minVersion": "12.2.0"
  }
}
```

---

## Repository index

Each repository publishes a compiled `repository.json` that maps bare package IDs to filesystem paths and denormalized manifest metadata. It is generated by `pathfinder-cli build-repository` — never hand-edited.

### What repository.json contains

Each entry maps a bare package ID to a `RepositoryEntry` with the package's path, type, all denormalized manifest metadata, and any [extension fields](#extension-fields) the manifest carried:

```json
{
  "prometheus-grafana-101": {
    "path": "prometheus-grafana-101/",
    "type": "guide",
    "title": "Prometheus and Grafana",
    "description": "Learn to use Prometheus and Grafana...",
    "category": "data-sources",
    "author": { "name": "Interactive Learning", "team": "Grafana Developer Advocacy" },
    "startingLocation": "/connections",
    "recommends": ["welcome-to-grafana"],
    "provides": ["prometheus-configured"],
    "targeting": { "match": { "and": [{ "urlPrefix": "/connections" }, { "targetPlatform": "oss" }] } },
    "testEnvironment": { "tier": "local", "minVersion": "12.2.0" }
  }
}
```

### Publication strategies

There are two strategies, chosen based on how frequently the repository's content changes:

| Strategy               | When to use                                                  | How it works                                                                              |
| ---------------------- | ------------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| **Committed lockfile** | Low-velocity repos (e.g., bundled guides in the plugin repo) | `repository.json` is committed to git; CI verifies freshness by rebuilding and diffing    |
| **CI-generated**       | High-velocity repos (e.g., `interactive-tutorials`)          | `repository.json` is generated as a CI build artifact and published to CDN, not committed |

### Setting up the freshness check (committed lockfile)

For repositories that commit `repository.json`, add a CI step that rebuilds and diffs:

```bash
# Rebuild and compare — fails if committed file is stale
node dist/cli/cli/index.js build-repository src/bundled-interactives -o /tmp/repository-check.json
diff -q src/bundled-interactives/repository.json /tmp/repository-check.json
```

This pattern is already in use in this repository's CI (the `validate-packages` job in `.github/workflows/ci.yml`).

### Setting up CI-generated publication

For repositories that don't commit `repository.json`:

```bash
# Build and publish as part of CI
node dist/cli/cli/index.js build-repository packages/ -o dist/repository.json
# Upload dist/repository.json to CDN alongside guide content
```

---

## Copy-paste templates

### Minimal guide

The simplest possible package — just content, no manifest:

**`my-guide/content.json`**

```json
{
  "schemaVersion": "1.1.0",
  "id": "my-guide",
  "title": "My guide",
  "blocks": [
    {
      "type": "markdown",
      "content": "Welcome to this guide."
    }
  ]
}
```

### Guide with dependencies

A guide with metadata, dependencies, and targeting:

**`my-guide/content.json`**

```json
{
  "schemaVersion": "1.1.0",
  "id": "my-guide",
  "title": "Advanced alerting",
  "blocks": []
}
```

**`my-guide/manifest.json`**

```json
{
  "id": "my-guide",
  "type": "guide",
  "description": "Set up advanced alerting rules for your Grafana instance.",
  "category": "alerting",
  "author": { "name": "Your Name", "team": "Your Team" },
  "startingLocation": "/alerting",
  "depends": ["welcome-to-grafana"],
  "recommends": ["first-dashboard"],
  "provides": ["alerting-configured"],
  "targeting": {
    "match": { "urlPrefix": "/alerting" }
  },
  "testEnvironment": {
    "tier": "local",
    "minVersion": "12.2.0"
  }
}
```

### Path metapackage

A path composes multiple guides into an ordered sequence:

**`getting-started-path/content.json`**

```json
{
  "schemaVersion": "1.1.0",
  "id": "getting-started-path",
  "title": "Getting started with Grafana",
  "blocks": [
    {
      "type": "markdown",
      "content": "This learning path walks you through the basics of Grafana, from your first dashboard to monitoring with Prometheus."
    }
  ]
}
```

**`getting-started-path/manifest.json`**

```json
{
  "id": "getting-started-path",
  "type": "path",
  "description": "A guided learning path through the fundamentals of Grafana.",
  "category": "getting-started",
  "milestones": ["welcome-to-grafana", "first-dashboard", "prometheus-grafana-101"]
}
```

---

## Worked example: converting a bare guide to a package

Suppose you have a single-file guide `prometheus-grafana-101.json`:

```json
{
  "schemaVersion": "1.0.0",
  "id": "prometheus-grafana-101",
  "title": "Prometheus and Grafana",
  "blocks": [{ "type": "markdown", "content": "..." }]
}
```

**Step 1: Create the directory**

```
prometheus-grafana-101/
```

**Step 2: Move the guide content**

Rename the file to `content.json` inside the directory. Remove any metadata fields that belong in the manifest (the content file should only have `schemaVersion`, `id`, `title`, `blocks`):

**`prometheus-grafana-101/content.json`**

```json
{
  "schemaVersion": "1.1.0",
  "id": "prometheus-grafana-101",
  "title": "Prometheus and Grafana",
  "blocks": [{ "type": "markdown", "content": "..." }]
}
```

**Step 3: Create the manifest**

Create `manifest.json` with the package's metadata, dependencies, and targeting. The `id` must match `content.json`:

**`prometheus-grafana-101/manifest.json`**

```json
{
  "id": "prometheus-grafana-101",
  "type": "guide",
  "repository": "bundled",
  "description": "Learn to use Prometheus and Grafana to monitor your infrastructure.",
  "category": "data-sources",
  "author": {
    "name": "Interactive Learning",
    "team": "Grafana Developer Advocacy"
  },
  "startingLocation": "/connections",
  "recommends": ["welcome-to-grafana"],
  "provides": ["prometheus-configured"],
  "targeting": {
    "match": {
      "and": [{ "urlPrefix": "/connections" }, { "targetPlatform": "oss" }]
    }
  },
  "testEnvironment": {
    "tier": "local",
    "minVersion": "12.2.0"
  }
}
```

**Step 4: Validate**

```bash
npm run build:cli
node dist/cli/cli/index.js validate --package prometheus-grafana-101
```

**Step 5: Stamp the manifest stats, then rebuild the repository index**

```bash
node dist/cli/cli/index.js build-stats src/bundled-interactives
node dist/cli/cli/index.js build-repository src/bundled-interactives -o src/bundled-interactives/repository.json
```

`build-stats` runs first — see [build-stats command](./CLI_TOOLS.md#build-stats-command). CI fails if either the stamped stats or `repository.json` is stale.

---

## Translate a guide

A guide is translated by adding one sidecar per language beside `content.json`. The English guide is not touched. The design is in [I18N.md](../design/I18N.md); this section is the working procedure.

```
first-dashboard/
├── content.json
├── manifest.json
└── i18n/
    ├── ja.json          ← every Japanese string
    └── ja-JP.json       ← optional: only the fields that differ for Japan
```

Name the file after its language tag, and set `language` to the same tag. A regional file such as `ja-JP.json` holds only the fields that differ from `ja.json`; every other field falls back to it.

### What a translator edits

A sidecar maps a block `id` to the translated text of that block. Translate only text fields: `content`, `tooltip`, `hint`, `formHint`, `title`, `alt`, `description`, and so on, as the projection table in [I18N.md §7.1](../design/I18N.md) lists for each block type. A multistep or guided block translates each step under its `steps` key, by step id. The `guide` entry holds the guide title, and the `manifest` entry holds the manifest `description` and `category`.

Never copy a selector, a requirement, an action, or any other structural field into a sidecar. `validate` rejects them, and they are not read.

Fields whose name starts with an underscore are owned by tooling. Do not write or edit `_sourceHash`, `_reviewHash` or `_available`, or the root `baseRef`. `sync-translations` writes them.

### Write UI labels with a gloss

The reader's guide language and Grafana's interface language are independent choices, so a label in a translated sentence must work for both readers. Write the label as the English Grafana UI shows it, then Grafana's own string for it in the guide's language, in parentheses. For Japanese: `**Add**（追加）メニューを開いてください。` Take the gloss from Grafana's own catalog for that language, not from a fresh translation. Leave operational values untouched in every language: query text, label matchers such as `walker=jack`, and values to type. The reasoning is in [I18N.md §6.4](../design/I18N.md).

### Review, and stamp

1. Translate the entry.
2. A second person checks it and sets `"reviewed": true` on that entry. An entry that is not reviewed is treated as untranslated: readers see the English for it.
3. Run `pathfinder-cli sync-translations <dir>`. It stamps `_sourceHash` (the English the entry was translated from), `_reviewHash` (the text that was reviewed), `_available` (once the whole guide is translated and reviewed), and `baseRef`. Commit the sidecar with those changes in it.

A reviewed entry with no `_reviewHash` does not count as reviewed, so step 3 is part of the review.

After that, two things can change under a translation, and the command never hides either:

- **The English changes.** The entry's `_sourceHash` no longer matches. A reviewed translation is then stale: `validate` fails and `sync-translations` lists it. Update the translation in the same change. The new text lapses the review, so readers see the English until a reviewer follows the [reviewer steps](#reviewer-steps). `--accept` is part of those steps, or a translator's confirmation that the existing text is still right. It is not the author's way to clear the finding.
- **The translation is edited.** The entry's `_reviewHash` no longer matches, so it stops counting as reviewed and readers see the English for it. `--accept` never changes `_reviewHash`. A reviewer who checks the new text deletes the entry's `_reviewHash` and runs `pathfinder-cli sync-translations <dir>`, which stamps a new one.

`--accept` and a deleted `_reviewHash` are deliberate acts and show up in the diff as changed hashes. A plain run never re-stamps a hash that no longer matches. See the [command reference](./CLI_TOOLS.md#sync-translations-command) for every option, including `--check`.

### Keep translations in step with English edits

This rule is for everyone who edits the English of a guide, people and agents alike.

1. **Detect.** A guide has translation sidecars when its package directory holds `i18n/*.json`.
2. **Same change.** An English edit that adds, changes or removes translated text is not finished until every sidecar is updated in the same change. An edit to structure only, such as a `reftarget`, needs no sidecar change. No command writes translated text, so edit `i18n/*.json` yourself:
   - Changed text: change the translated text for that block or step id in every sidecar.
   - Removed text, such as a `tooltip`: delete that field from the entry in every sidecar.
   - New block or step: `add-block` and `add-step` give it an id when the guide has a sidecar. After an edit by hand, run `pathfinder-cli stamp-ids <dir>`. Then translate its text in every sidecar, if it has any: see [What a translator edits](#what-a-translator-edits). A new block of a type in the projection table gets an entry under its id. A type that is not in the table, such as `quiz` or `callout`, gets none, and `validate` rejects one. A new step goes under `steps`, by step id, in the entry of its parent block.
   - Removed block, when the block is gone for good: `remove-block --prune-translations` deletes its entries from every sidecar. After a removal by hand, delete them.
   - Rebuilt block, for example to change one step: do not prune. Keep the entries and rebuild with the same block ids and the same step ids (`add-step --id`), or the step translations match nothing. Then update the entries whose English changed, and delete the entries of removed steps.
   - Changed guide title, or manifest `description` or `category`: change the `guide` or `manifest` entry in every sidecar.
   - Renamed block: `rename-block` refuses a block that a sidecar entry is keyed by. Move the key to the new id by hand in every sidecar, then rename the block.
3. **Check.** Run `pathfinder-cli sync-translations <dir>`, then `pathfinder-cli validate --package <dir>`. Until a reviewer acts, `sync-translations` still lists an updated entry as stale and, if it was reviewed, its review as lapsed. That is expected: `validate` passes. A reviewed entry with nothing to update stays stale, and `validate` fails: for example, a `ja-JP` entry that overrides only fields the edit did not touch, or a translation that is still correct. The error suggests `--accept`, which an agent does not run: leave the entry and name it in the hand-off (step 6).
4. **Why it matters.** A reviewed translation whose English changed is stale, and stale fails validation by default with `sidecar_stale_translation`:

   ```text
   i18n/<tag>.json: blocks.<id> is stale: its _sourceHash does not match the current English. Update the translation in the same change, which also lapses its review, or, if the translation is still correct, run pathfinder-cli sync-translations <dir> --locale <tag> --accept <id>
   ```

   The fix is to update the translation in the same change. Changing the translated text lapses its review, so the entry is no longer stale and readers see English until a reviewer checks the new text. `validate --allow-stale-translations` is a repository-level switch for content CI, not an agent's fix.

5. **Human acts.** `sync-translations --accept` is a human act: a translator who confirms that the existing translation is still right, or a reviewer following the [reviewer steps](#reviewer-steps). An agent does not run it, and never, for any reason, sets `reviewed` or edits a field that starts with an underscore (`_sourceHash`, `_reviewHash`, `_available`) or `baseRef`.
6. **Gaps.** If a language cannot be updated in the change, or an entry has nothing to update (step 3), the hand-off names the language and entry. Never hide it with `--accept`.

#### Reviewer steps

After an English edit and an updated translation, the reviewer:

1. checks the new text;
2. deletes the entry's `_reviewHash`;
3. runs `pathfinder-cli sync-translations <dir> --locale <tag> --accept <entry>`;
4. runs `pathfinder-cli validate --package <dir>`.

Without `--accept` in step 3, `validate` fails and calls the entry stale. A plain `sync-translations` is enough only when the translation changed and the English did not. An entry that was never reviewed has no `_reviewHash` to delete: set `"reviewed": true` in step 2 instead. Step 3 still needs `--accept` if the entry has a `_sourceHash` and its English changed after that. For a new entry, which has no `_sourceHash`, a plain run is enough, as in [Review, and stamp](#review-and-stamp).

---

## Further reading

- [JSON guide format](./interactive-examples/json-guide-format.md) — block-level schema reference
- [CLI tools](./CLI_TOOLS.md) — `validate`, `build-repository`, `build-stats`, `build-graph`, `sync-translations` command reference
- [Authoring interactive guides](./interactive-examples/authoring-interactive-journeys.md) — starting point for all guide authoring
- [Pathfinder package design](../design/PATHFINDER-PACKAGE-DESIGN.md) — the full design spec (for design review, not day-to-day authoring)
- [Dependencies design](../design/package/dependencies.md) — deep dive on the dependency model

## Bundled fallback tutorials

The seven guides in `src/constants/bundled-tutorials.json` are maintained in
[grafana/interactive-tutorials](https://github.com/grafana/interactive-tutorials).
Edit the upstream guide, then use the sync workflow to update the offline copies.
Editor, demo, and test packages remain maintained in this repository, and so do
guides opened only from a What's New card (`src/lib/whats-new/guides.ts`), which
have no `index.json` entry and are listed in `EXCLUDED_BUNDLED_IDS`
(`src/lib/package-catalog.ts`) to stay out of Browse.

To reproduce a sync locally, check out an upstream commit without tracked edits,
run `npm run build:cli`, then run:

```bash
node scripts/sync-bundled-tutorials.mjs /path/to/interactive-tutorials FULL_COMMIT_SHA
```

The sync validates all selected packages before replacing any copies, regenerates
the indexes, and records the source commit only when generated content changes.
Run `npm run test:sync-bundled-tutorials` to test the sync without network access.

Recommender resolution validates trusted content and manifest URLs and matching content IDs
for every package, with a 5-second aggregate deadline. The seven fallback tutorials also
require a matching manifest ID and use a shorter 1.5-second deadline. Their recommendation
clicks fall back locally if the CDN fails or exceeds 1.5 seconds; explicit bundled links
stay local. Online fallback results are retried on the next open. Path-member fallback
uses only already-resolved or cached path metadata, so parent and track lookups do not
extend that deadline. Tabs retain the validated owning-path URL for restoration. If an
older saved tab has neither that URL nor a cached path entry, its guide remains readable,
but path completion waits until ownership can be resolved. Unavailable required members
remain in the sequence and cannot accidentally shorten the path needed for a badge.

Before releasing this migration, merge and publish interactive-tutorials #714 and verify
all seven package manifests plus `first-dashboard-rss` on the CDN with
`npm run check:bundled-tutorial-publication` (also enforced by the release workflow). Confirm that
`first-dashboard/content.json` is the Explore/dashboard tutorial, not the RSS tutorial.
Audit existing public `first-dashboard` assignments before release: historical online
completion evidence belongs to RSS and cannot satisfy the migrated dashboard target.

### Enable the daily sync

The workflow uses the repository's built-in `GITHUB_TOKEN` in a separate PR job
with Contents and Pull requests write permissions. Package installation and generation
retain read-only permissions. No GitHub App installation, token broker configuration,
or repository secret is required. Repository Actions settings must allow GitHub Actions
to create pull requests.
After the upstream migration is merged and its seven packages are published,
set repository variable `BUNDLED_TUTORIAL_SYNC_ENABLED` to `true` and manually run
**Sync bundled tutorials**. Confirm it opens or updates the signed
`codex/sync-bundled-tutorials` PR. A repository writer must select **Approve workflows to run**
when GitHub requests approval for the generated PR checks, then confirm they pass.
See [GitHub’s workflow triggering rules](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow). Subsequent checks
run daily at 06:17 UTC. Merge sync PRs normally; there is no automatic merge.
Unset the enable variable to pause synchronization without affecting bundled content.

### Identity compatibility

Recommender packages win over bundled recommendations when enabled. Explicit
`bundled:` links stay local, and consent-disabled resolution stays bundled-first.
The seven mapped guides retain their bundled progress identity across delivery
sources; loading telemetry still identifies the actual delivery source. The Go
assignment evaluator embeds the same allowlist and accepts their shared public/bundled
identity for both direct targets and path members, while preserving private-source isolation.

The former upstream RSS tutorial is now `first-dashboard-rss`. Its historical
online `first-dashboard` completion records remain stored and are projected to
that RSS identity for recommendations. They must never grant completion to the
migrated bundled dashboard tutorial. Deploy the upstream rename before releasing
this client mapping.
