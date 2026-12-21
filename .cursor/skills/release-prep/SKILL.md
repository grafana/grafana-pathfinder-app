---
name: release-prep
description: Orchestrate the pre-release flow for grafana-pathfinder-app — bump the version in package.json, draft a CHANGELOG entry (via the `changelog` skill), run `npm run check` and `npm run build`, then print the exact `git tag` command for the user to execute. Never creates or pushes the tag itself; tagging is a one-way door the user owns.
---

# Release prep

Pre-release orchestrator. Handles the safe, reversible parts of cutting a release (version bump, changelog, validation) and stops short of the irreversible step (tag push) so the user reviews everything before the tag fixes which commit the version is built from.

This skill pairs with `.cursor/skills/changelog/SKILL.md`, which drafts the actual CHANGELOG entry. `release-prep` is the wrapper that runs `changelog` plus the surrounding validation.

## Hard constraints

These constraints are absolute and override any other instructions:

1. **Never create or push the git tag.** Print the exact command for the user to run. The user controls the moment of release.
2. **Never push commits.** Stay on the local branch.
3. **`npm run check` must pass before claiming "ready".** If it fails, abort with the failure log and stop. Do not "fix-up and retry" — a failing check is real signal.
4. **Only edit `package.json` (version bump), `package-lock.json` (synced version fields), and `CHANGELOG.md`** (via the `changelog` skill). No other files. `src/plugin.json` carries `"%VERSION%"` and is substituted at build time — never edit it.
5. **If the proposed tag already exists**, abort.
6. **If the working tree is dirty**, abort with `git status` output. Don't try to be clever about which dirt is safe.
7. **One commit.** Title: `chore: prep v<version> release`. Contains the version bump (manifest + lockfile) + CHANGELOG draft.

## Workflow

### Phase 0 — Preconditions

Verify the environment is safe to proceed:

1. **Clean working tree**:

   ```
   git status --short
   ```

   Must be empty. Abort otherwise.

2. **Identify the starting branch.** Run `git branch --show-current`. Abort on empty output (detached HEAD). Start on `main` or an intentional release or hotfix branch. Do not switch branches yet.
3. **Fetch before choosing a base.** Run `git fetch --tags origin`. Abort on failure. Explicit tag fetching includes releases whose branches were deleted before their commits reached `main`.
4. **Record the scope.** For a routine release starting on `main`, capture `git rev-parse origin/main` as the candidate base. Stop if local `main` has unpublished commits and clarify scope. On an existing release branch, use `HEAD` and report `git log HEAD..origin/main --oneline`. Preserve deliberate exclusions. Never pull, rebase or merge to catch up.
5. **Identify the previous release.** Use the highest published stable version from `git ls-remote --tags --refs --sort=-v:refname origin 'refs/tags/v*'` matching `vX.Y.Z`. Check the release record if a tag is pending or failed. Keep any consumed version reserved. Abort if no previous release exists.

   For a hotfix, use the affected release tag as the changelog base. Start on a named branch created with `git switch -c release/v<patch-version> refs/tags/v<released-version>` after fetching and choosing the patch version. Verify the tag is an ancestor with `git merge-base --is-ancestor refs/tags/v<released-version> HEAD` and inspect the full range for only the intended fix. The operator must push the fix and open the hotfix PR before drafting its changelog. Stop if the fix or PR is missing. Never cut a hotfix from current `main`.

### Phase 1 — Resolve target version

If the user passed `/release-prep <version>`, use it. Otherwise suggest one.

**Version arg validation:**

- Must be valid semver: `\d+\.\d+\.\d+` (no pre-release suffixes — the repo uses none).
- Must be strictly greater than the last tag (no regressions).
- Require successful, empty results from both `git tag --list v<version>` and `git ls-remote --tags origin refs/tags/v<version>`. Abort on any match or lookup failure.

**Auto-suggestion** (when no arg given):

Invoke the `changelog` skill's Phase 1 + Phase 2 logic against the recorded base (use `v<last-version>..<candidate-base-sha>` before branching) to count categories, then suggest:

- Any breaking change → major bump (`X.0.0`)
- Any feat → minor bump (`X.Y.0`, reset patch to 0)
- Else → patch bump (`X.Y.Z+1`)

Print the suggestion and **wait for user confirmation** in the same turn before proceeding. Example:

```
Last release: v2.10.0
Since then: 3 feat, 7 fix, 5 chore, 0 breaking
Suggested: v2.11.0 (minor bump)

Reply with the version to proceed, or override with a different one.
```

**Select the branch only after version confirmation.** Validate the chosen version above. For a new routine release starting on `main`, run `git switch -c release/v<version> <candidate-base-sha>` using the fetched `origin/main` SHA from Phase 0. On an existing release or hotfix branch keep its name and scope. Reject a bare version branch such as `v3.4.1` because it collides with the tag in shared CD. Verify the expected branch and SHA before editing. Abort on a mismatch.

### Phase 2 — Bump version

The version lives in **two** files that must stay in lock-step: `package.json` (the manifest) and `package-lock.json` (two occurrences — root `version` + the root project entry under `packages[""].version`). `src/plugin.json` uses the literal `"%VERSION%"` placeholder substituted at build time and must not be edited by this skill.

1. **Edit `package.json`**: replace the `"version"` field's value with the target version (no `v` prefix — just `"2.11.0"`).

2. **Edit `package-lock.json`** — both `version` fields:

   ```
   line 3:  "version": "2.10.0",          → "2.11.0"
   line 9:  "version": "2.10.0",          → "2.11.0"   (under packages[""])
   ```

   **Why a targeted edit and not `npm version` / `npm install --package-lock-only`:** those commands tend to pull in unrelated lockfile churn (peer-flag annotations, resolved-URL or integrity-hash drift, transitive range updates) on top of the version bump. The release-prep commit must contain only the bump and changelog, so we edit the two specific lines directly. `npm version <ver> --no-git-tag-version` would also create a commit + ignore the lockfile-only path; `npm install --package-lock-only` updates the lockfile but with the noted churn risk. Targeted edit is the single deterministic option.

   If you ever observe more than the two version lines drifting in the lockfile from a previous developer's `npm install`, that drift is **separate** from the release and belongs in its own `chore(deps)` PR — do not bundle it.

3. **Verify nothing else needs the bump**:

   ```
   rg '"version"\s*:\s*"<previous-version>"' --glob '!node_modules' --glob '!.claude' --glob '!**/dist/**'
   ```

   The previous version should now be absent from those three fields. Anything else (e.g., a new manifest a feature PR added) is a signal — surface it to the user before continuing.

4. **Run `npx prettier --write package.json package-lock.json`** to keep formatting canonical.

**Do not stage or commit yet** — combine with the CHANGELOG draft into one commit in Phase 5 after validation.

### Phase 3 — Draft CHANGELOG

Invoke the `changelog` skill (or replicate its Phase 1-3 inline if the skill is unavailable). Pass the target version and previous release tag explicitly. For a hotfix, include the open fix PR from the current branch.

When the `changelog` skill is invoked from `release-prep`, override its Phase 3 commit step:

- The `changelog` skill normally commits with `chore: changelog for v<version>`.
- When called as a sub-step of `release-prep`, **skip the commit** so we can combine `package.json` + `CHANGELOG.md` into one atomic release-prep commit.
- Surface this expectation to the user in the run output: "CHANGELOG drafted in-tree but not yet committed; combining with version bump."

### Phase 4 — Validate

1. **Run `npm run check`** — the canonical pre-merge gate:

   ```
   npm run check
   ```

   The gate announces each step as it starts and stops at the first failure; `npm run check -- --list` prints its composition without running it. If any step fails, **abort**. Print the failure log verbatim. Do not commit. Do not retry.

2. **Run `npm run build`** — confirm the production bundle still builds:

   ```
   npm run build
   ```

   Failure here is rare but blocking. Abort if it fails.

3. **Leave plugin signing to shared CD.** The local build validates the candidate.

### Phase 5 — Commit and hand off

1. Verify only the expected files changed:

   ```
   git diff HEAD --name-only
   ```

   Must be exactly:

   ```
   CHANGELOG.md
   package-lock.json
   package.json
   ```

   Also check `git status --short` for untracked files. Abort on any additional path.

2. **Commit** (do not push):

   ```
   git add CHANGELOG.md package.json package-lock.json
   git commit -m "chore: prep v<version> release"
   ```

3. **Print the handoff for the operator.** Fill in the actual branch from `git branch --show-current` and full candidate SHA from `git rev-parse HEAD`. Print the following steps without executing them.

   ```
   Prepared v<version> for dev testing.
   Previous: v<last-version>
   Included: <N> PRs (<X> added, <Y> fixed, <Z> chore)
   Candidate SHA: <full-sha>

   git push -u origin <release-branch>
   Open a PR against main or update the existing hotfix PR. Get review and passing checks.
   Start the PR description with "Release PR — wait for production acceptance,
   then verify the release:merge dry run and use its printed command. Do not squash or rebase."
   Dispatch Plugins - CD from <release-branch> with environment=dev and docs-only=false.
   Comment on the release PR with the run URL, full SHA from <version>+<sha>,
   served versions, check results and dev acceptance results.
   Follow RELEASE_PROCESS.md step 3 to verify the SHA and check both tag namespaces.
   Only after acceptance, tag the tested SHA:

     git tag -a v<version> <tested-release-commit-sha> -m "Release v<version>"
     git push origin refs/tags/v<version>

   Dispatch Plugins - CD once from the tag with environment=prod and docs-only=false.
   The release owner handles routine canary and production approvals.
   After production acceptance and GitHub release publication, have the owner run:
     npm run release:merge -- <PR-number> --dry-run
   Verify the tag and full PR head SHA, then copy the printed command:
     npm run release:merge -- <PR-number> --sha <verified-head-sha>
   If the head changes, review it and repeat the dry run.
   Confirm tag ancestry verification succeeds. See RELEASE_PROCESS.md step 6 for recovery.
   ```

   PR CI normally runs on `refs/pull/N/merge`. It tests integration with `main`. Record the local `npm run check` and build results for the candidate separately. The branch can move during dispatch. Confirm the reviewed head, validated candidate and SHA in the served dev build suffix agree. Stop on mismatch and repeat validation and dev testing for any new SHA. Never use a later branch tip or merge SHA as a substitute.

   Pushing a tag starts no deployment. Production builds a separate signed artifact from the tested source. Verify dev, ops, canary and prod before merging. Use a merge commit to preserve the tag in history and verify its ancestry as described in the release guide. Never move the tag.

## Reuses

- `.cursor/skills/changelog/SKILL.md` — drafts the changelog entry. Run as a sub-skill.
- `npm run check` — single command for the pre-merge gate. Its steps are declared in `scripts/check.js`.
- `npm run build` — production build verification.
- `docs/developer/RELEASE_PROCESS.md` — canonical release reference. If this skill diverges from that doc, update the doc.

## Integration

- Invoked manually by the maintainer before each release.
- Pairs with the `publish.yml` workflow, which only builds a bare version from its `v*` tag and refuses to build a tag twice — the skill ends where that dispatch begins.
- Pairs with `/changelog` — release-prep calls it as a sub-step.

## Abort conditions

The skill must abort cleanly (no partial state, no commits) if any of these are true:

| Condition                                          | Reason                                                                |
| -------------------------------------------------- | --------------------------------------------------------------------- |
| Detached HEAD or unexpected branch                 | Need a named branch with an explicit release scope                    |
| Fetch or remote tag lookup fails                   | Cannot establish the release base or tag availability                 |
| Working tree dirty                                 | Cannot reason about what state is being released                      |
| Tag `v<version>` already exists                    | Cannot reuse a tag; double-tagging breaks GitHub releases             |
| Version is not strictly > last tag                 | Regression — semver violation                                         |
| `npm run check` fails                              | Test suite or lint catches a real problem                             |
| `npm run build` fails                              | Production bundle is broken                                           |
| `git diff HEAD --name-only` shows unexpected paths | Skill must only touch package.json + package-lock.json + CHANGELOG.md |

When aborting, print the failure reason clearly and (where applicable) the exact log line that triggered the abort. Do not leave partial commits behind.

## Context window management

- Phase 0: a handful of `git` invocations; minimal context.
- Phase 1: optional sub-invocation of `changelog` Phase 1-2 logic (PR list summary).
- Phase 2: small edits to `package.json` (1 line) + `package-lock.json` (2 lines) via `Edit`.
- Phase 3: delegate to `changelog` skill — its own context budget.
- Phase 4: stream `npm run check` and `npm run build` output; on success, summarize; on failure, surface the relevant log lines.
- Phase 5: one commit + report.

Total context per run: under 30k tokens for a typical release. Pull `npm run check` into the conversation lazily — only surface failing lines, not the whole pass log.

## Expected invocation patterns

- **Routine release**: maintainer runs `/release-prep <version>` (or `/release-prep` for an auto-suggested version) before each release window.
- **Sprint review**: maintainer runs `/release-prep` without confirming, captures the category counts + suggested version, and uses that to communicate scope. No branch or file changes occur before confirmation. The maintainer reruns once the release window is open.
- **Post-incident hotfix**: maintainer runs `/release-prep <patch-version>` for an urgent fix. The skill enforces the same gates (`npm run check` must pass) without bypass.

## What this skill does NOT do

- Push commits or tags
- Sign the plugin
- Run E2E tests (`npm run e2e` is not part of `npm run check`; if needed, the user runs it separately)
- Coordinate cross-repo releases (e.g., `grafana-recommender`) — out of scope
- Edit `docs/sources/` user-facing docs — those follow a different update cadence
- Bump dependencies — `chore(deps)` PRs are independent of release prep

## Worked example

```
> /release-prep

Last release: v2.10.0 (2026-04-15)
Since then: 3 feat, 7 fix, 5 chore, 0 breaking, 0 security
Suggested: v2.11.0 (minor bump)

Reply with the version to proceed.

> 2.11.0

✓ Working tree clean
✓ On release branch, intended scope recorded
✓ No existing v2.11.0 tag
✓ package.json bumped to 2.11.0
✓ package-lock.json synced (2 version fields)
✓ No other files reference the previous version
✓ CHANGELOG drafted (3 added, 7 fixed, 5 chore)
✓ npm run check (132 suites, 2511 tests, all passing)
✓ npm run build (bundle produced)
✓ Committed: chore: prep v2.11.0 release

Prepared v2.11.0 for dev testing.

Candidate SHA: 0123456789abcdef0123456789abcdef01234567

git push -u origin release/v2.11.0
Open a PR against main and obtain review and passing checks.
Start the PR description with "Release PR — wait for production acceptance,
then verify the release:merge dry run and use its printed command. Do not squash or rebase."
Dispatch Plugins - CD from release/v2.11.0 with environment=dev and docs-only=false.
Comment on the PR with the run URL, full SHA from 2.11.0+<sha>, served versions,
check results and dev acceptance results. Verify the SHA and tag availability
using RELEASE_PROCESS.md step 3 before running:

  git tag -a v2.11.0 <tested-release-commit-sha> -m "Release v2.11.0"
  git push origin refs/tags/v2.11.0

Dispatch Plugins - CD once from v2.11.0 with environment=prod and docs-only=false.
The release owner handles routine canary and production approvals.
After production acceptance and GitHub release publication, use the source PR
number (2753 in this example). Verify the tag and full PR head SHA before copying the printed command.
  npm run release:merge -- 2753 --dry-run
  npm run release:merge -- 2753 --sha 0123456789abcdef0123456789abcdef01234567
If the head changes, review it and repeat the dry run.
Confirm tag ancestry verification succeeds. See RELEASE_PROCESS.md step 6 for recovery.
```
