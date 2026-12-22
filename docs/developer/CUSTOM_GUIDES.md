# Custom guides

Custom guides are guides created and managed directly inside Grafana using the Pathfinder block editor. They live in the Pathfinder backend and appear in the **Custom guides** section of the docs panel once published.

> **Scope:** Custom guides are private to your Grafana stack. They are stored in the Pathfinder backend that runs alongside your Grafana instance and are not shared with other organisations, tenants, or Grafana Cloud stacks. A guide published on one stack is not visible on any other.

{{< admonition type="note" >}}
This document is the **developer reference** for the custom-guide lifecycle. The end-user authoring guide with screenshots lives at [`docs/sources/block-editor/_index.md`](../sources/block-editor/_index.md) and is published to the Grafana documentation site.
{{< /admonition >}}

---

## Overview

A custom guide moves through three states:

| State         | Meaning                                                                                                        |
| ------------- | -------------------------------------------------------------------------------------------------------------- |
| **Not saved** | Exists only in the browser (localStorage). Not visible to anyone else.                                         |
| **Draft**     | Saved to the Pathfinder backend. Only visible to authors in the library. Not shown to users in the docs panel. |
| **Published** | Live in the docs panel. Visible to all users of the Grafana instance.                                          |

---

## Creating a guide

1. Open the Pathfinder sidebar and click the **Editor** tab in the tab bar (visible to users with editor or admin role; **no dev mode required**).
2. Click the title field at the top and type a name for your guide. Press **Enter** or click away to confirm.
3. On first commit the editor auto-generates a unique ID from the title (e.g. `my-guide-a3f9`). This ID is used as the backend resource name and does not change if you rename the guide later.
4. Add blocks using the **+** button at the bottom of the editor. Available block types include markdown, interactive steps (including the `popout` action), sections, conditionals, quizzes, terminals, code blocks, grot guides, and more — see [json-guide-format.md](interactive-examples/json-guide-format.md) for the full list.

> **Tip:** Guide content, block identities, and the current **Edit**, **Preview**, or **JSON** view are auto-saved to localStorage as you work, so a panel remount or browser refresh won't lose your progress. Unapplied JSON text is also preserved while you remain in JSON view. This local save is separate from the backend — the status badge in the header reflects both.

### JSON editing and recovery

The **JSON** view edits the complete guide document. Invalid JSON or an invalid guide cannot be applied, and the editor remains in JSON view with inline validation errors. A valid change is applied when you switch to **Edit** or **Preview**; leaving JSON view clears the saved JSON draft. Loading, importing, or starting another guide also replaces the current local draft.

### Customizing a public guide

Organization admins and Grafana server admins can open a standalone public JSON guide and select **More options** → **Edit as private guide**. This opens an independent copy in the visual block editor with a new ID and “(copy)” appended to its title. If an editor draft already exists, confirm **Replace draft** or cancel to keep it.

Edit the copy, select **Save**, and then **Publish** to make it available on your stack. The public original remains unchanged and can still appear in recommendations. Shared snippets become editable blocks in the copy; later source updates do not change those blocks. External media remains hosted at its original location.

Learning journeys and paths, including their cover pages and milestones, cannot be copied through this action. Existing private guides are edited through the guide library.

When Grafana Assistant is available, admins can also select **Customize with Assistant**. Describe the audience, what readers should learn or do, and any environment details to include. Assistant receives the full guide, with shared snippets expanded, and these answers. Select **Customize and open editor** to generate the copy, then review and edit it before saving or publishing. An existing editor draft is only replaced after confirmation; cancelling or a generation error leaves it intact. Declining replacement returns to the customization dialog with your answers and generated copy, so you can review it again without regenerating.

Customization also sends the available data-source inventory (names, types and UIDs) and Grafana context to Assistant. Every request includes the current page path, which can contain a dashboard UID or slug. Its tools can also return live Prometheus, Loki, Tempo and Pyroscope metadata, including label values. UI inspection returns match counts for structural selectors and Grafana registry tokens; it rejects raw attribute selectors, pseudo-selectors, escapes and registry arguments other than the fixed Code radio option. Consider these data transfers when deciding what to include in a customization request. Usage telemetry records the attempt, success or failure with the fixed source `private_guide`; it does not include your answers, guide content, data-source metadata or generated output.

The modal shows generation progress and elapsed time. If the response fails guide validation, Assistant makes one repair attempt using the validation errors. If it still fails, the modal shows the validation details and keeps your answers for another attempt.

### Undo, preview, and progress

- **Undo** and **Redo** are available in Edit view for changes made during the current editor session. History is not persisted across a browser refresh and is cleared when a guide is loaded or reset.
- **Preview** renders the full guide through the same content renderer used by the docs panel. Interactive completion is tracked against the preview guide ID. After progress is recorded, **Reset guide** appears in the header and clears the preview's interactive progress.
- Supported blocks also have an eye button for pinned inline previews while editing. Multiple block previews can remain open at the same time.

---

## Saving and publishing

The primary action button in the header follows the guide's lifecycle:

| Current state           | Primary button | What it does                                                                 |
| ----------------------- | -------------- | ---------------------------------------------------------------------------- |
| Not saved               | **Save**       | Saves to the backend as a draft. Assigns a resource name if not already set. |
| Draft — no changes      | **Publish**    | Makes the guide live in the docs panel.                                      |
| Draft — unsaved changes | **Save**       | Saves the latest changes to the draft without publishing.                    |
| Published               | **Update**     | Pushes the latest changes to the live published guide.                       |

The **•••** menu provides the alternative action:

- When the guide is not saved or is a modified draft → the menu offers **Publish** (save and go live directly).
- When published → the menu offers **Unpublish** (revert to draft, removing it from the docs panel).

Every save stamps a derived `spec.manifest`, so a guide authored here is a complete package rather than bare content. One consequence is worth knowing while authoring: when the first block that declares an `on-page:` requirement names an absolute path, and nothing navigates before it, that path is saved as the guide's starting location, and a reader who opens the guide somewhere else is prompted to navigate there first. Remove the requirement and the prompt goes with it. The prompt does not reach a guide opened from inside a learning path; [`EXTERNAL_API.md`](EXTERNAL_API.md#manifest) lists the launch routes it does reach. Which manifest fields the derivation owns, and which it inherits untouched, is under [external import](#external-import-ci--terraform--scripts).

### Author attribution

The editor fills `spec.manifest.author` so a saved guide says who to ask about it. Saving is never blocked on it.

- **No author yet** → the signed-in user's `name`, falling back to `login`, then to the fixed placeholder `pathfinder-block-editor` when the environment offers neither. After the save the editor shows a notice with the name it used, a **Change author** button, and a dismiss control. Dismissing it changes nothing about the save.
- **A real author is already stored** → left alone, so whoever edits a guide next never overwrites who wrote it.
- **A placeholder author is stored** (`pathfinder-block-editor` or the MCP's `pathfinder-mcp`) → replaced by the signed-in user's name or login. One placeholder never replaces the other, so a guide saved with no usable identity keeps the placeholder it has.
- **Set in Guide details** (**More actions** > **Guide details**) → always wins. The modal edits author name and team. Values are held in editor memory and written at the next backend save; nothing about them is kept in the local draft. A choice that differs from the stored author or team counts as an unsynced change, so **Save** appears. Clearing the name drops the choice, and the rules above apply again.

Publish and unpublish from the library layer the same default onto the stored spec without re-deriving anything else. A guide with no manifest at all gets a minimal one (`type: guide`, `repository: app-platform`) to hold the author. A guide that already has a real author replays byte-identically, as before; a guide saved before this existed gets a one-time manifest diff on its next save.

Only `name` and `team` are ever written. `email` and `gravatarUrl` never reach the manifest, and the author name is never sent to analytics or the logger. `category`, `description`, `minGrafanaVersion`, `testEnvironment` and `targeting` are not guessed, and neither are `estimatedMinutes` or `language`. Copy JSON, Download JSON and the GitHub PR handoff emit content only and carry no author.

### Collision detection

When saving a new guide for the first time, if a guide with the same resource name already exists in the library, you are prompted to confirm an overwrite. The editor avoids known library names when it generates an ID, but a collision can still occur if the library changed after it was loaded. To keep both guides, cancel, start a new guide, and commit a distinct title so the editor generates a new ID before saving.

Confirming an overwrite replaces the stored resource with your guide alone: it inherits neither the previous resource's `spec.manifest` nor its provenance annotations, so overwriting a learning path's cover page flattens that path and detaches it from the upload script. Nothing warns you at the prompt — cancel if the colliding name might belong to a path.

---

## Editing a published guide

1. Open **•••** → **Library** and click **Load** on the guide's card.
2. Make your changes in the editor.
3. The status badge changes to **Published (modified)** to indicate the live version is out of date.
4. Click **Update** to push changes to the live guide.

Changes are not visible to users until you click **Update**.

---

## Unpublishing a guide

Click **•••** → **Unpublish**. The guide is removed from the docs panel immediately but remains in the library as a draft. It can be re-published at any time.

---

## Choice-driven sections

A checkbox group lets readers select any combination of author-defined options. The question can cover integrations, environments, signals, or another topic.

1. Add an **Input** block.
2. Select **Checkbox group**.
3. Enter a question and a distinct variable name.
4. Add option labels.
5. If readers must select an option, enable **Required**.
6. Add a **Section** after the input.
7. Under **Requirements**, click **Add condition**.
8. Select **Checkbox option selected** as the condition type.
9. Select the question and an **Includes option** value.
10. Click **Add**.
11. Select **Hide entire section** under **When requirements are not met**.
12. Add the section's content.

All section requirements must pass. **Show heading only** hides the content but keeps the heading. The default, **Show section, disable execution**, keeps existing guides unchanged.

Readers' selections save immediately. Option IDs stay unchanged after label edits. Removal of an option does not update its conditions automatically. Guide validation reports these references.

Choice-driven progress excludes hidden content. Completion evidence remains after deselection, so a completed section remains complete after reselection. A newly selected, unfinished section lowers progress. Required groups with no selection prevent guide completion. Optional groups permit an empty selection.

Completion records the current selected path, not future selections. A choice-driven guide completes when no required choice is unanswered and the final completable block on the active path is completed. Existing guides without checkbox groups or visibility controls retain position-based progress. Conditional blocks retain their existing one-block counting model.

Import [the signals example](interactive-examples/choice-driven-guide.json) to try three independent sections in preview. Use the same pattern for other topics.

App Platform saves use compatibility markers and conditional wrappers because the current CRD does not preserve the visibility field. Raw JSON uploads must use the compatibility encoding to preserve these settings.

## Where a guide completes

Completion is a bookmark, not a competence claim. It records how far a reader got through the material. It drives resume, what's next, path progress and badges. It does not say the reader understood anything.

- A guide completes at its **last interactive block**. Content after that block does not hold the guide below 100%, and a reader who never scrolls it still completes the guide.
- Put anything the reader must still do before the last interactive block, or in an interactive block of its own. Trailing instructions that are plain prose are not tracked.
- The most accurate completion signal is a useful interactive step last: an action in product-led content, a knowledge check (quiz or input) in enablement content.
- A guide with no interactive blocks completes when the reader scrolls to its end. A guide that fits on screen completes when it opens.
- Keep the final interactive block outside conditionals and `snippet-ref` blocks. A conditional counts as one non-completable block, so an interactive block inside a branch never sets the completion target; a guide whose only interactive blocks are in conditionals completes by being viewed. A final interactive block that follows an id-less `snippet-ref` cannot be tracked, so that guide cannot reach 100%. This is a known limit; give the block a keyed position to avoid it.
- A blocked final block that is not `skippable` also keeps the guide below 100%. Mark such a block `skippable`.
- There is no guide-level **Mark complete** button. Section **Mark section as complete** buttons still check off and collapse a section.

## Viewing guides in the docs panel

Published guides appear under **Custom guides** in the Pathfinder sidebar docs panel. They are available to all users on the Grafana instance where the guide was published.

Draft guides are not shown in the docs panel. They can only be accessed through the block editor library.

---

## The guide library

The library (**•••** → **Library**) lists all guides stored in the Pathfinder backend — both drafts and published. It lists from the slim catalogue (`/custom-guide-repository`), so it stays fast on instances with many guides, and reads a guide in full only when you load it. If the backend cannot serve the catalogue, the library shows an error instead of an empty list. The menu item stays available while the guide list loads or if a refresh fails, and is hidden only after a successful fetch confirms there are no saved guides. From here you can:

- **Search** by title, description, category, or resource name, and filter by status (draft or published), format (guide or learning path), and topic. Filters reset each time you open the library.
- **Load** a guide into the editor for editing.
- **Delete** a guide permanently (requires confirmation).
- **Refresh** the list to pick up changes made by other authors.

---

## External import (CI / Terraform / scripts)

Guides can also be pushed into a stack from outside the editor — useful for CI pipelines, Terraform, or one-off scripts. The Pathfinder backend's Kubernetes-style API at `/apis/pathfinderbackend.ext.grafana.app/v1alpha1/namespaces/{namespace}/interactiveguides` accepts the same `spec` shape the editor reads and writes, and exposes the full lifecycle (`list`/`get`/`create`/`update`/`delete`).

Authentication is a Grafana service-account Bearer token; writes need the **Editor** or **Admin** role. The repo ships a small helper at [`scripts/upsert-guide.sh`](../../scripts/upsert-guide.sh) that handles the GET-then-create-or-update dance:

```bash
export PATHFINDER_SA_TOKEN="$GRAFANA_SA_TOKEN"

scripts/upsert-guide.sh \
  --stack learn.grafana.net \
  --spec ./my-guide.json
```

To upload a whole learning path or journey — a `manifest.json` plus the milestone guides it sequences — use [`scripts/upsert-learning-path.sh`](../../scripts/upsert-learning-path.sh) instead. It walks a package directory, uploads each milestone, then the path's cover page, and attaches the package metadata as `spec.manifest`:

```bash
scripts/upsert-learning-path.sh \
  --stack learn.grafana.net \
  --package ./drilldown-logs-lj
```

Guides uploaded this way can be loaded and edited in the editor like any other, including a path's **cover page**. Save, publish, and unpublish each layer the editor-owned fields over the spec last read and carry `metadata.annotations` and `metadata.labels` through, so `spec.manifest` survives the write and a later `upsert-learning-path.sh` run still recognises the package as its own. The editor additionally _derives_ the manifest fields the content determines — `type` (only when there was none), `repository` (only when minting a fresh manifest), and `additionalFields.stats` / `additionalFields.startingLocation` — and leaves every other manifest field exactly as it read it. `startingLocation` is the one field the editor both writes and clears, so it only touches it when it can tell the value is its own: either nothing was inherited, or the inherited value is exactly what the blocks read alongside it derive. Removing the `on-page:` requirement therefore removes the prompt, while a `startingLocation` that arrived with an uploaded package survives a title-only edit rather than being erased by it. A cover page's `type`, `milestones`, and `tracks` (Path Tracks RFC) are never rewritten, and a path keeps its rolled-up stats rather than gaining the cover page's own counts. The exception is the overwrite-confirm prompt described under [collision detection](#collision-detection): confirming an overwrite writes a guide that did not come from the stored resource, so it deliberately inherits neither the manifest nor the provenance annotations.

For a declarative workflow rather than a script, the same API is reachable from Terraform through `grafana_apps_generic_resource` — which also deletes guides that leave your configuration and detects out-of-band edits, neither of which the scripts do. See [`TERRAFORM.md`](TERRAFORM.md) for a worked example and the one caveat that matters (block fields the CRD prunes become a plan that never converges).

See [`EXTERNAL_API.md`](EXTERNAL_API.md) for the full reference, including the K8s envelope shape, the `spec.manifest` field table, error codes, and curl recipes for each operation.

---

## Status badges

The badge in the top-right of the header reflects the backend sync state:

| Badge                             | Meaning                                                                      |
| --------------------------------- | ---------------------------------------------------------------------------- |
| **Draft** (blue, not yet saved)   | Exists only in localStorage. Use **Save as draft** to add it to the library. |
| **Draft** (blue)                  | Saved to backend, in sync, not published.                                    |
| **Draft (modified)** (orange)     | Local changes not yet saved to the draft.                                    |
| **Published** (green)             | Live and in sync with the backend.                                           |
| **Published (modified)** (orange) | Local changes not yet pushed to the live guide.                              |

When the backend is unavailable the badge area instead shows a **Saved** / **Saving…** indicator reflecting the localStorage auto-save state.

---

## Technical notes

- Guide IDs are auto-generated as `<title-slug>-<4-char-random>` when a new title is first committed. Later title edits do not change the ID or backend resource name.
- The backend stores guides as `InteractiveGuide` custom resources in the `pathfinderbackend.ext.grafana.app/v1alpha1` API group.
- Divider blocks are persisted as reserved markdown (`<!-- pathfinder:block=divider;v=1 -->` followed by `---`) and decoded when Pathfinder loads them. This is the rollback contract: releases from before native divider support still accept the closed block union and render the same horizontal rule. App Platform writers must use this representation rather than persisting `{"type":"divider"}` directly.
- No resource migration is required for this compatibility fix. The repository audit found no checked-in App Platform resource sample containing a native divider; the only checked-in JSON/YAML native-divider sample is kiosk content, which is not persisted through the InteractiveGuide API. This conclusion covers tracked repository samples and fixtures, not resources on live stacks or external authoring repositories.
- `resourceVersion` is used for optimistic concurrency control — the editor always fetches the latest version after a save before allowing a subsequent write.
- Backend tracking state (`resourceName` and the last backend-synced guide JSON) is persisted to localStorage. Draft or published status is derived from the refreshed backend guide list, so the correct button state survives a page refresh.

## Floating panel and popout step

Authors can drive the docs panel between docked (sidebar) and floating modes from inside a guide using the `popout` action. This is useful when a guide step needs the right sidebar for something else (for example, Grafana Assistant), or when bringing the guide back after the user finishes a side task.

```json
{
  "type": "interactive",
  "action": "popout",
  "targetvalue": "floating",
  "content": "Move this guide to a floating window so you can use the assistant on the right."
}
```

The `targetvalue` must be either `"floating"` (undock) or `"sidebar"` (dock). The button label flips to **Undock** or **Dock** accordingly. There is no Show me preview for `popout`.

For the full action reference, see [`interactive-types.md#popout`](interactive-examples/interactive-types.md#popout).
