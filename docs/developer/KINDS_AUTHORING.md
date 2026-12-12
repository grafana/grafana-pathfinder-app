# Authoring App Platform Kinds

This repository owns the `pathfinderbackend.ext.grafana.app` Kinds. The CUE source is in `kinds/`, and everything else is generated from it:

| Path                        | Contents                                               |
| --------------------------- | ------------------------------------------------------ |
| `src/app-sdk-manifest.json` | The app manifest Grafana reads, with every Kind schema |
| `pkg/generated/`            | Go types, clients, and the embedded manifest           |

Load this before you change a file in `kinds/`. For routes in `kinds/manifest.cue`, also load [`BACKEND_PROXY_PATTERN.md`](../design/BACKEND_PROXY_PATTERN.md).

Some comments in `kinds/*.cue` say "see AGENTS.md". They were written when these notes lived in the `AGENTS.md` of the old backend repository, and they mean this document.

## Generate and verify

```bash
npm run generate:kinds   # regenerate from kinds/
npm run check:kinds      # regenerate, then fail if the committed outputs differ
go test ./pkg/crdvalidation/
```

- Always generate with `npm run generate:kinds`. It runs the `grafana-app-sdk` CLI at the version pinned in `.config/app-sdk/generate-kinds.mjs` and ignores any copy on your `PATH`, because generated code must match the library version it compiles against. Generation needs the Go toolchain to format its Go output.
- Never edit a generated file by hand. Don't read generated files line by line either: the `Generated kinds drift` job in `.github/workflows/ci.yml` runs `npm run check:kinds`, so a green job means the outputs are what `kinds/` produces.
- The drift check proves the outputs are reproducible. It does not prove they are valid or that they keep their contracts. `pkg/crdvalidation` does that: it renders each Kind the way the SDK hands it to the API server and asserts the result. When you change a contract on purpose, change the matching test in the same pull request.

## What the API server does with an undeclared field

At the top level of `spec`, an undeclared field is rejected with a `422`.

Inside array items it is not. `InteractiveGuide.spec.blocks[]`, `steps[]` and `choices[]` are structural schemas, so an undeclared field on an item is **pruned, not rejected**. The write returns `200`, the field is gone on the next `GET`, and nothing warns the author.

This makes block schema parity the failure mode to watch:

- `src/types/json-guide.schema.ts` (`KNOWN_FIELDS`, `VALID_BLOCK_TYPES`) defines what authors can write. `_blockFields` in `kinds/interactiveguide.cue` defines what survives a write. A field the first accepts and the second omits is authored content that is thrown away.
- When a block gains a field, add it to `_blockFields`, regenerate, and extend `TestBlockSchemaCoversAppFields`.
- `#Block` and `#NestedBlock` are both composed from `_blockFields`. Don't split them into two field lists. `#NestedBlock` exists only to break the OpenAPI recursion, and if the two disagree, whether a field survives depends only on how deeply the block is nested. `TestBlockAndNestedBlockAgree` guards this.
- `src/validation/upsert-script-crd-fields.test.ts` lists the fields the frontend accepts that the schema does not declare yet.

## Numeric bounds and timestamps

- CUE can collapse `int64 & >=1 & <=65535` to a built-in unsigned type and drop its OpenAPI bounds when the field has no default. Write `int64 & >=1 & <65536` for a port range, and assert the emitted limits in `pkg/crdvalidation` (see `pathfinder_settings_test.go`).
- The same collapse drops a `>=0` minimum, because the generator emits `uint64`. Write `int64 & >-1` to keep the minimum.
- For a timestamp, write `string & time.Time` with the CUE `time` package. It emits `format: date-time`, which the API server enforces, and a Go `time.Time`. Add `& =~"Z$"` to require UTC (see `kinds/achievementaward.cue`).

## Never use a CUE disjunction across two JSON types

`foo?: string | bool` renders as `"type": ["string", "boolean"]` with `"oneOf": [{}, {}]`. The Kubernetes `JSONSchemaProps.Type` field is a single string, so the schema fails to deserialize and the Kind cannot be served at all. That is far worse than the pruning the disjunction was meant to fix. `#DependencyClause` in `kinds/interactiveguide.cue` carries the same warning, and `TestGeneratedCRDsAreValidKubernetesSchemas` catches it.

Declaring the field as only one of its two types is also worse than omitting it. A declared field with a mismatched value is a hard `422`, so one bad value fails the whole guide write instead of losing one field. A field like this stays unmodelled until the frontend narrows it to a single JSON type. `input.defaultValue` (`string | boolean` in the frontend) is unmodelled for this reason.

`targetstate` is the worked example of the fix. It was `boolean | string` in the frontend. The frontend now coerces an authored boolean to `"true"` or `"false"` before it serializes, so the schema declares `targetstate` as `string`. When you meet a union field, narrow it in the frontend. Don't try to express the union in CUE.

For an object-typed escape hatch, use `[string]: _` on the field's own type, as `#Manifest.additionalFields` does. This does not help for scalars.

## `#Track` naming and scope

`#Manifest.tracks` holds named, independently ordered guide sequences alongside `milestones` ([Path Tracks RFC](https://github.com/grafana/pathfinder-rfcs/blob/main/rfc/PATH_TRACKS.md)). A track is never a subset or a reordering of `milestones`. It is a fully independent list.

- The field is `trackId`, not `id`, to match the `guideId` and `pathId` naming in this schema family (RFC §5.1).
- The schema does not enforce that `trackId` is unique within one manifest's `tracks` list, and it does not check references between `milestones` and `tracks`. Those checks belong in this repository's tooling and handlers.
- The schema does not restrict `tracks` by `#Manifest.type`. RFC §6.1 scopes `tracks` to `type: "path"`, but the SDK's Go type generator cannot express that gate.

Two ways to express the gate were tried, and both break Go type generation with `unexpected node with kind '_|_'` or `field not allowed`:

- `if type == "path" { tracks?: [...#Track] }` inside `#Manifest`, which is a conditional field gated on a disjunction member.
- Splitting `#Manifest` into `#ManifestBase & {type: "path", tracks?: [...#Track]} | #ManifestBase & {type: "guide" | "journey"}`, which is an object-level disjunction.

Both need the generator to build a Go type from a conditional or disjunctive Kind schema, and it cannot. Every Kind schema has to stay one flat struct. So the `type` scoping of `tracks`, like the `"path"` and `"journey"` scoping of `milestones`, is documentation and not schema. Enforce it in tooling or in a handler.

## There is no working non-empty-list constraint

Neither CUE idiom for "a list with at least one element" survives generation:

- `list.MinItems(1)` unified with `[...string]` breaks Go type generation (`error converting schema path ... to go type: ... unexpected node with kind '_|_'`).
- The tuple literal `[string, ...string]` generates a schema where the field carries `"default": [null]`.

The second is a trap on a required field. Structural-schema defaulting runs before the `required` check. A producer that omits the field gets a list of one null element written for it, and the write is accepted instead of rejected. The comment on `#GuideStats` in `kinds/interactiveguide.cue` describes the same trap for defaulted required members.

`#Track.guides` is the worked example. It stays `[...string]` and the schema does not enforce that it is non-empty. If a field needs that rule, enforce it in tooling or in a handler, not in the schema.
