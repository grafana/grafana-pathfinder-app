# Release process

Cloud plugin promotion and rollback are governed by the [deployment_tools release guide](https://github.com/grafana/deployment_tools/blob/master/docs/grafana-pathfinder/RELEASE.md) and [incident runbook](https://github.com/grafana/deployment_tools/blob/master/docs/grafana-pathfinder/RUNBOOK.md). This document describes source preparation, artifacts and workflow contracts. CLI/MCP publishing is independent of plugin rollout.

## Release workflows

| Workflow                                                  | Trigger and responsibility                                                                 |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| [Plugins - CD](../../.github/workflows/publish.yml)       | Manual dispatch; build/catalog publication and provisioned Cloud deployment via shared CD  |
| [CLI publishing](../../.github/workflows/cli-publish.yml) | Relevant PRs build/test; relevant main pushes publish the CLI container as described below |

## One version, one commit, one build

Stacks verify the plugin files they load against the hashes recorded when that version was built. Building the same version a second time, from any commit, replaces those files and every stack already on that version stops loading the plugin. That is what took dev and ops down on 2 December 2026: `3.0.0` was dispatched from `main` to dev and ops, another PR merged, and the production dispatch from `main` built `3.0.0` again from the newer commit.

The workflow now makes that impossible to do by accident:

- **Only a version tag builds a bare version.** `v3.2.0` builds `3.2.0`. Every other ref, `main` included, builds `3.2.0+<commit>`, which is unique per commit and can't collide with a release.
- **Only a version tag reaches production.** Dispatching `main` or a branch with **environment=prod** fails before anything is built.
- **A tag is built once.** The `release-guard` job fails if the tag doesn't match `package.json`, if the tag is dispatched to anything other than prod, or if an earlier run already built it. The rules live in `scripts/release-guard.mjs`.

The tag pins the exact release-branch commit tested in dev. Changes on `main` are excluded unless they were already in that commit, even if they merged before the tag was created. Merging the release PR later does not change the release.

`package.json` owns the plugin semantic version; keep lockfile version entries and changelog aligned using the repository's release-prep workflow. `src/plugin.json` contains `%VERSION%`, replaced during the build. To fix a release, release a new version. Never rebuild, re-tag or re-dispatch a published one.

## Release process steps

The release owner approves the canary and production gates for routine plugin releases, including releases that ship the SDK backend. The [App SDK promotion checklist](./SDK_CLOUD_ROLLOUT.md) requires separate sign-off only for SDK migration and promotion decisions.

1. **Prepare the candidate.** Start on clean `main`. Run `/release-prep` to fetch tags, confirm the version, branch from the fetched `origin/main` and validate the local version and changelog commit. For an existing release branch, preserve its scope. The skill stops locally. Record the full candidate SHA with `git rev-parse HEAD`, push with `git push -u origin <release-branch>` and open or update the PR against `main`. Review compatibility with backend routes, persisted settings, APIs and external content. Keep the PR open. Put this warning at the top of the release PR description so reviewers see it before merging.

   > **Release PR — wait for production acceptance, then use `npm run release:merge -- <PR-number> --dry-run` and verify the head before running the printed merge command.** Do not squash or rebase. The next release needs the tagged commit in the history of `main`.

2. **Test the candidate in dev.** Dispatch **Plugins - CD** from the release branch with **environment=dev** and **docs-only** unchecked. Shared CD resolves the branch by name. Read the full SHA from the resulting `<version>+<sha>` build suffix. Wait for frontend and backend rollout, disable local overrides, verify the served versions and exercise the affected journey. Post a comment on the release PR with the run URL, full SHA, served versions, checks and acceptance results.
3. **Tag the accepted SHA.** Require review and green PR checks. PR CI tests GitHub’s proposed merge (`refs/pull/N/merge`), which can include newer changes on `main`. For the candidate itself, verify that `npm run check` and `npm run build` passed on the exact tree served and accepted in dev. Compare the recorded candidate, reviewed PR head and dev suffix. If they differ, stop and validate the intended commit again. A rebase or update from `main` creates a new candidate.

   On the release branch, set `version` to the bare version and `tested_sha` to the full SHA from the accepted dev build. Inspect the version and changelog at that commit with `git show "$tested_sha:package.json"` and `git show "$tested_sha:CHANGELOG.md"`. Run the following in Bash. An existing tag or a failed lookup stops the release.

   ```bash
   (
     set -euo pipefail
     tag="v${version:?set the release version}"
     git fetch --tags origin
     test "$(git rev-parse --verify "${tested_sha:?set the accepted SHA}^{commit}")" = "$tested_sha"
     test "$(gh pr view --json headRefOid --jq .headRefOid)" = "$tested_sha"
     test "$(git show "$tested_sha:package.json" | node -p 'JSON.parse(require("fs").readFileSync(0, "utf8")).version')" = "$version"
     local_tag=$(git tag --list "$tag")
     test -z "$local_tag"
     remote_tag=$(git ls-remote --tags origin "refs/tags/$tag")
     test -z "$remote_tag"
     git tag -a "$tag" "$tested_sha" -m "Release $tag"
     git push origin "refs/tags/$tag"
   )
   ```

4. **Release once.** Dispatch **Plugins - CD** with the **tag** in **Use workflow from**, **environment=prod** and **docs-only** unchecked. This builds the bare version from the tested source, publishes to the dev, ops and production catalogs and starts one Argo rollout. The dev candidate and signed release are separate builds. Verify the release at each wave.
5. **Accept production.** Follow the rollout below, verify artifact provenance and publish the draft GitHub release that shared CD creates. Waiting keeps the release metadata on `main` aligned with accepted releases. Dispatch consumes the version even if rollout fails. Re-run failed jobs in the same run or recover a stalled Argo rollout with the platform owner. Never move the tag or dispatch it again.
6. **Merge the source release PR after production acceptance.** Use a full checkout containing the command, with Git and an authenticated GitHub CLI. Replace `2753` with the source PR number. Avoid the green GitHub button, which may offer **Squash and merge**. Squashing or rebasing can leave the tag outside the history of `main` and distort the next changelog.

   ```bash
   npm run release:merge -- 2753 --dry-run
   ```

   Check the printed tag and PR head against the accepted release and reviewed commit. The command requires an open, non-draft `release/vX.Y.Z` PR from this repository into `main`, approval, passing checks and a published GitHub release. It checks the package version at the tag and verifies the tagged commit is in the PR history. The release owner still confirms production acceptance. Once verified, copy the command printed by the dry run. It uses the full **PR head SHA**, which can differ from the tagged commit after conflict resolution.

   ```bash
   npm run release:merge -- 2753 --sha 0123456789abcdef0123456789abcdef01234567
   ```

   The command repeats the checks, requests **Create a merge commit** pinned to the reviewed head and verifies both the tag and head on freshly fetched `main`. If the head changes, even after fresh approval, the merge stops. Review the new commit and repeat the dry run before retrying. For conflicts, preserve the tagged commit as an ancestor, retain newer versions and changelog entries, and review the resolution. Never move the tag.

   If verification fails after the merge request, inspect the PR state before retrying. Run `git fetch --tags origin` and `git merge-base --is-ancestor "refs/tags/v$version^{commit}" origin/main` with the bare release version. Exit status zero confirms the tag is reachable. Investigate failures before relying on the next changelog range.

### Emergency hotfixes

Fetch with `git fetch --tags origin` and create a named branch directly from the affected release, for example `git switch -c release/v3.4.1 refs/tags/v3.4.0`. Commit only the fix, push the branch and open a PR against `main` so `/changelog` can cite the fix before merge. Run `/release-prep 3.4.1` on that branch, push its preparation commit to the same PR and follow steps 2–6. Keep the separate dev test even in an emergency. The first wave of a production dispatch comes after the version has been consumed.

### Tag and GitHub release responsibilities

The release owner pushes the tag; nothing runs when it is pushed. Shared CD finds the tag already present, leaves it alone, and attaches the signed artifacts to a **draft GitHub release** for it after catalog publication. It does not wait for Argo deployment health.

Tags aren't protected by a repository ruleset today, so the guard can't stop someone deleting and recreating one. Don't move a release tag. Ask a repository admin to add a tag ruleset for `v*` that blocks updates and deletions.

## Deployment environments

The SDK backend has no rollout of its own. In `deployment_tools`, each backend runs the version its cluster's stacks are provisioned with, so the pull request that moves a wave's frontend moves the backends in the same clusters, in the same merge.

| Dispatch                     | Version built        | Rollout                        | Backends that move with it         |
| ---------------------------- | -------------------- | ------------------------------ | ---------------------------------- |
| Branch or `main`, **dev**    | `<version>+<commit>` | dev                            | every dev cluster                  |
| Branch or `main`, **ops**    | `<version>+<commit>` | ops                            | ops                                |
| Version tag, **prod**        | `<version>`          | dev → ops → prod-canary → prod | each step's own clusters, as below |
| `main` or tag, **docs-only** | none                 | none                           | none                               |

### Production release ordering

| Step | Pull request     | What moves, frontend and backend together             | Release owner                                      |
| ---- | ---------------- | ----------------------------------------------------- | -------------------------------------------------- |
| 1    | dev, auto-merges | every dev cluster                                     | Verify served versions and the user journey        |
| 2    | ops, auto-merges | ops                                                   | Verify again                                       |
| 3    | prod-canary      | the two canary clusters, `prod-us-central-3` and `-4` | **Approve in Argo, review and merge**, then verify |
| 4    | prod             | every other production cluster                        | **Approve in Argo, review and merge**, then verify |

A release creates four pull requests and the release owner acts on two.

### Every release must tolerate the previous version on the other side

Frontend and backend move in the same merge but not at the same instant. A stack picks up its frontend pin as soon as it reads it, and backend pods take minutes to roll, so in every step the new frontend calls the previous backend for a while. Which side updates first can't be guaranteed.

So ship a backend change in one release and the frontend that depends on it in the next, or put the new code behind a feature flag and enable it once both sides are out. Rolling a pin back takes its backends with it. The [deployment_tools release guide](https://github.com/grafana/deployment_tools/blob/master/docs/grafana-pathfinder/RELEASE.md#what-this-asks-of-every-release) covers pinning a backend by hand when a release can't do this.

If the backend needs access to another API group, add it to `api_access_cap` in `deployment_tools` before the release: nothing reads it from the plugin's manifest.

Export is not a health check: a merged PR means configuration shipped, not that pods are serving. Record previous pins before each change. The manual PR wait allows 24 hours. If it expires, recover the existing run rather than dispatching again.

## Build process

Webpack enters `src/module.tsx`, builds the frontend bundle and replaces version/date placeholders. The plugin distribution also includes its SDK backend artifacts through the release build. Local commands:

```bash
npm run build  # production frontend build
npm run dev    # development watch mode
npm run sign   # signing operation; requires appropriate credentials
```

Use the release workflow's artifacts as the distribution evidence; a local frontend build alone does not prove the complete release was published or deployed.

## Monitoring and notifications

Use `#pathfinder-app-release` for release progress and `#grafana-pathfinder-alerts` / Pathfinder On Call for incidents. The operational guide links current dashboards, read-only gcx queries and recovery checks. Missing telemetry or idle traffic is not a healthy-release result.

For a demonstrated release regression, stop the rollout and restore a compatible known-good wave pin using the operational runbook. Build a new corrective version after dev validation; do not simply resume the faulty release. External guides/package indexes and persisted API data are not reverted by plugin rollback.

## CLI and MCP continuous publish

The `pathfinder-cli` Docker image at `ghcr.io/grafana/pathfinder-cli` is rebuilt and pushed when a merge to `main` changes a CLI-relevant path listed in `.github/workflows/cli-publish.yml`. There is no tag-driven release flow, no npm publish, and no Docker Hub push — the GHCR image is the single consumable artifact and the only registry. Authentication uses the always-present `GITHUB_TOKEN`; no repo secrets are required to operate the pipeline.

### Tags published on each relevant main merge

| Tag                                               | Stability                                                  |
| ------------------------------------------------- | ---------------------------------------------------------- |
| `ghcr.io/grafana/pathfinder-cli:latest`           | Tip of relevant changes on `main`. Use for "follow trunk." |
| `ghcr.io/grafana/pathfinder-cli:main-<short-sha>` | Per-commit tag. Record/pin its digest for reproducibility. |

### Versioning

The CLI's `--version` output is sourced from `CURRENT_SCHEMA_VERSION` in `src/types/json-guide.schema.ts`. The repo's `package.json#version` (the plugin version) is unrelated to the CLI version — they evolve independently.

To bump what `pathfinder-cli --version` returns, bump `CURRENT_SCHEMA_VERSION` in source and merge — the next `:latest` will reflect it.

### Dry-run locally

```bash
npm run build:cli                                             # compile dist/cli/
docker build -f Dockerfile.cli -t pathfinder-cli:local .      # produce the image
docker run --rm pathfinder-cli:local --version                # CLI smoke
docker run --rm pathfinder-cli:local mcp --version            # MCP subcommand smoke
```

### Consuming the image

```bash
# Latest from main
docker run --rm ghcr.io/grafana/pathfinder-cli:latest --version

# Pinned to a specific main commit (recommended for CI / Cloud Run)
docker run --rm ghcr.io/grafana/pathfinder-cli:main-abc1234 --version

# Validate a Pathfinder package directory from another repo's CI
docker run --rm -v "$PWD:/workspace" \
  ghcr.io/grafana/pathfinder-cli:latest validate /workspace/path/to/package
```

### Package visibility

The first push creates the GHCR package as **private**. To consume it without authentication (e.g., from another org's GitHub Actions, or from Google Cloud Run via an Artifact Registry remote repository), an org admin must flip the package to public via GitHub Settings → Packages → `pathfinder-cli` → Change visibility → Public. One-time action.

### Supply-chain attestation

Every push attaches a sigstore-backed signature to the image digest via `cosign sign`. Verify with:

```bash
cosign verify ghcr.io/grafana/pathfinder-cli:latest \
  --certificate-identity-regexp 'https://github.com/grafana/grafana-pathfinder-app/.+' \
  --certificate-oidc-issuer 'https://token.actions.githubusercontent.com'
```

This relies on the `id-token: write` permission granted to the `publish-ghcr-main` job.

### Refreshing the Docker base-image digest

`Dockerfile.cli` pins `node:24-alpine` by digest (same digest in both stages) so two builds of the same git commit produce identical images. Keep the image at Node 24.14.1 or newer so its bundled npm supports the repository's supply-chain settings. Refresh the digest periodically by running:

```bash
docker pull node:24-alpine
docker inspect --format='{{index .RepoDigests 0}}' node:24-alpine
```

Replace both `FROM` lines in `Dockerfile.cli` with the new digest. The two stages must use the same digest.

### Plugin tarball is unaffected

The CLI is not bundled into the plugin tarball. Webpack only enters from `src/module.tsx` and never traverses `src/cli/`, so changes confined to `src/cli/` do not add the CLI to the plugin's `dist/` output. Verify by running `npm run build` on this branch and on `main` and diffing the file lists; they should match exactly.

## Troubleshooting

### Common Issues

- **Build Failures**: Check GitHub Actions logs for specific error messages
- **Deployment Issues**: Verify environment permissions and Argo Workflow status
- **Version Conflicts**: Ensure `package.json` version matches expected format

### Useful Commands

```bash
# Check current version
npm version

# Build locally
npm run build

# Run tests
npm run test:ci

# Type checking
npm run typecheck

# Linting
npm run lint
```

## Related Documentation

- [Architecture Overview (GraphViz DOT format)](../architecture.dot)
- [Local Development](LOCAL_DEV.md)
- [Component Documentation](components/README.md)
