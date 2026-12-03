# Release process

Cloud plugin promotion and rollback are governed by the [deployment_tools release guide](https://github.com/grafana/deployment_tools/blob/master/docs/grafana-pathfinder/RELEASE.md) and [incident runbook](https://github.com/grafana/deployment_tools/blob/master/docs/grafana-pathfinder/RUNBOOK.md). This document describes source preparation, artifacts and workflow contracts. CLI/MCP publishing is independent of plugin rollout.

## Release workflows

| Workflow                                                  | Trigger and responsibility                                                                        |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| [Plugins - CD](../../.github/workflows/publish.yml)       | Manual dispatch; build/catalog publication and provisioned Cloud deployment via shared CD v12.1.1 |
| [CLI publishing](../../.github/workflows/cli-publish.yml) | Relevant PRs build/test; relevant main pushes publish the CLI container as described below        |

## One version, one commit, one build

Stacks verify the plugin files they load against the hashes recorded when that version was built. Building the same version a second time, from any commit, replaces those files and every stack already on that version stops loading the plugin. That is what took dev and ops down on 2 December 2026: `3.0.0` was dispatched from `main` to dev and ops, another PR merged, and the production dispatch from `main` built `3.0.0` again from the newer commit.

The workflow now makes that impossible to do by accident:

- **Only a version tag builds a bare version.** `v3.2.0` builds `3.2.0`. Every other ref, `main` included, builds `3.2.0+<commit>`, which is unique per commit and can't collide with a release.
- **Only a version tag reaches production.** Dispatching `main` or a branch with **environment=prod** fails before anything is built.
- **A tag is built once.** The `release-guard` job fails if the tag doesn't match `package.json`, if the tag is dispatched to anything other than prod, or if an earlier run already built it. The rules live in `scripts/release-guard.mjs`.

Because the tag pins the commit, `main` can keep moving during a release. Nothing merged after the tag is part of it.

`package.json` owns the plugin semantic version; keep lockfile version entries and changelog aligned using the repository's release-prep workflow. `src/plugin.json` contains `%VERSION%`, replaced during the build. To fix a release, release a new version. Never rebuild, re-tag or re-dispatch a published one.

## Release process steps

1. **Prepare.** Open the version and changelog PR with `/release-prep` and run source CI. Review compatibility with the SDK backend routes, persisted settings, APIs and external content.
2. **Try the build in dev (optional).** Dispatch **Plugins - CD** with the PR branch in **Use workflow from** and **environment=dev**. This publishes `<version>+<commit>` to dev only. The dev backend moves to the same build with the frontend. Validate the affected journey there.
3. **Merge and tag.** Merge the PR, then tag its merge commit and push the tag:

   ```bash
   git fetch origin
   git tag -a v<version> <merge commit> -m "Release v<version>"
   git push origin v<version>
   ```

   Tag the merge commit itself, not whatever `main` points at by then.

4. **Release once.** Dispatch **Plugins - CD** with the **tag** selected in **Use workflow from**, **environment=prod**, and **docs-only** unchecked. This is the only build of the version. It publishes to the dev, ops and production catalogs and starts one Argo rollout.
5. **Follow the rollout** in the order below, then verify artifact provenance and publish the draft GitHub release that shared CD creates for the tag.

If a job fails, re-run the failed jobs in the same run. If the run succeeded but a rollout stalled, recover the Argo run with the release or platform owner. A second dispatch of the tag is rejected.

A hotfix follows the same steps from a branch cut at the released tag: bump the patch version there, tag that commit, and dispatch the new tag. It doesn't have to go through `main` first.

### Tag and GitHub release responsibilities

The release owner pushes the tag; nothing runs when it is pushed. Shared CD finds the tag already present, leaves it alone, and attaches the signed artifacts to a **draft GitHub release** for it after catalog publication. It does not wait for Argo deployment health.

Tags aren't protected by a repository ruleset today, so the guard can't stop someone deleting and recreating one. Don't move a release tag. Ask a repository admin to add a tag ruleset for `v*` that blocks updates and deletions.

## Deployment environments

The SDK backend has no rollout of its own. In `deployment_tools`, each backend wave runs the version its environment's stacks are provisioned with, so the pull request that moves an environment's frontend moves its backend in the same merge.

| Dispatch                     | Version built        | Rollout                        | Backends that move with it                      |
| ---------------------------- | -------------------- | ------------------------------ | ----------------------------------------------- |
| Branch or `main`, **dev**    | `<version>+<commit>` | dev                            | dev0, dev1                                      |
| Branch or `main`, **ops**    | `<version>+<commit>` | ops                            | ops                                             |
| Version tag, **prod**        | `<version>`          | dev → ops → prod-canary → prod | dev0, dev1 → ops → prod0 to prod4 (with canary) |
| `main` or tag, **docs-only** | none                 | none                           | none                                            |

### Production release ordering

| Step | Pull request     | What moves                                       | Release owner                                      |
| ---- | ---------------- | ------------------------------------------------ | -------------------------------------------------- |
| 1    | dev, auto-merges | dev frontend, dev0 and dev1 backends             | Verify served versions and the user journey        |
| 2    | ops, auto-merges | ops frontend, ops backend                        | Verify again                                       |
| 3    | prod-canary      | canary frontend and **every** production backend | **Approve in Argo, review and merge**, then verify |
| 4    | prod             | frontend on the remaining production stacks      | **Approve in Argo, review and merge**, then verify |

A release creates four pull requests and the release owner acts on two.

Production backends follow the canary pin because canary stacks sit in every production wave. Between steps 3 and 4 the remaining production stacks run the previous frontend against the new backend.

### Every release must tolerate the previous version on the other side

The frontend pin takes effect as soon as a stack reads it, and backend pods take minutes to roll. In dev, in ops and on canary stacks the new frontend calls the previous backend for that window; on the rest of production the previous frontend calls the new backend until step 4.

So a release must work with the previous version on the other side, in both directions. Add a route or field in one release and depend on it in the next. A release that can't do that needs its backend rolled first by hand, as the [deployment_tools release guide](https://github.com/grafana/deployment_tools/blob/master/docs/grafana-pathfinder/RELEASE.md#what-this-asks-of-every-release) describes. Rolling a pin back takes its backend with it.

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
