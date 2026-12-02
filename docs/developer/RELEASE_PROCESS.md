# Release process

Cloud plugin promotion and rollback are governed by the [deployment_tools release guide](https://github.com/grafana/deployment_tools/blob/master/docs/grafana-pathfinder/RELEASE.md) and [incident runbook](https://github.com/grafana/deployment_tools/blob/master/docs/grafana-pathfinder/RUNBOOK.md). This document describes source preparation, artifacts and workflow contracts. CLI/MCP publishing is independent of plugin rollout.

## Release workflows

| Workflow                                                  | Trigger and responsibility                                                                        |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| [Plugins - CD](../../.github/workflows/publish.yml)       | Manual dispatch; build/catalog publication and provisioned Cloud deployment via shared CD v12.1.1 |
| [Tag-based release](../../.github/workflows/release.yml)  | A pushed `v*` tag builds GitHub plugin artifacts; it is not the Cloud deployment procedure        |
| [CLI publishing](../../.github/workflows/cli-publish.yml) | Relevant PRs build/test; relevant main pushes publish the CLI container as described below        |

## Version management

`package.json` owns the plugin semantic version; keep lockfile version entries and changelog aligned using the repository's release-prep workflow. `src/plugin.json` contains `%VERSION%`, replaced during the build. Prepare a reviewed new version for a fix rather than replacing a published artifact.

Shared CD normally leaves the main-branch version unsuffixed, uses a commit suffix for other branches, and applies special prod-canary suffix behavior. Do not assume all dev builds have a suffix: inspect the resolved commit and published version in the run. **Use workflow from** selects both the workflow and the source to build; select `main` for production and verify the resulting tag SHA.

## Release process steps

1. Prepare the version/changelog PR from current main and run required source CI. Review compatibility with the SDK backend routes, persisted settings, APIs and external content.
2. Dispatch **Plugins - CD** with the release branch selected in **Use workflow from**, **environment=dev**, and **frontend-only** and **docs-only** unchecked. This starts both frontend and SDK backend rollouts. Record the exact build SHA/version and validate the affected user journey in dev under the operational guide.
3. Merge the reviewed source PR. Check the resulting main commit and repeat relevant checks if it differs from what was tested.
4. Dispatch main to **prod** once to publish the release and start its Argo rollout. Follow the SDK rollout order below before approving production frontend deployment. The current workflow disables Playwright in CD; its success does not replace browser validation.
5. Verify tag/artifact provenance and complete GitHub release notes/publication after operational verification. Record release and deployment evidence separately.

### Tag and GitHub release responsibilities

Shared CD can create `v<version>` and a **draft GitHub release** after successful catalog publication when production is targeted. It does not wait for Argo deployment health. Do not push a separate tag as a routine prerequisite to Cloud publishing.

The shared workflow's tag creation uses the workflow context SHA; verify it matches the intended tested commit. An existing tag can be retained by the workflow, so a green run does not prove a pre-existing tag is correct. Stop and resolve mismatched provenance with the release owner; do not overwrite released tags/artifacts to hide a mismatch.

A deliberate tag push invokes `release.yml` for artifact publication. Use that route only when artifact publication is the intended operation, not to bypass Cloud promotion gates. Its signing configuration is commented out; this does not describe the separate shared CD signing path. Inspect the actual artifact/signing result rather than assuming all plugin releases are unsigned.

## Deployment environments

Use **Plugins - CD** for publication and the complete Cloud rollout. By default, a production dispatch publishes to all three catalogs and starts the frontend Argo run through **dev → ops → prod-canary → prod**, plus a separate Dev → Ops → Prod backend sequence. Dev and ops frontend PRs keep their existing auto-merge behavior. Their frontend and backend updates may reconcile asynchronously. Production canary and production retain their existing Argo approvals and manual frontend PR merges.

Every successful plugin publication starts both frontend and SDK backend rollouts by default, including dev branch builds. A dev publish updates only dev; an ops publish updates only ops; prod includes all three environments. Selecting **frontend-only** skips every backend target while keeping publication and frontend rollout unchanged. Use it for a frontend quick fix or while backend automation is pending, with a compatible backend already running. Docs-only runs deploy neither the plugin nor its SDK backend. The backend Argo workflow pauses before Ops and production. Open the Argo link in the backend submission job summary. Ops PRs auto-merge after required checks; production PRs require review.

### Production release ordering

The sequence below uses backend automation. If **frontend-only** is selected for the first production activation, deploy and verify the backends through manual per-wave PRs before approving the frontend gates.

1. Merge and reconcile [generic ops promotion support](https://github.com/grafana/deployment_tools/pull/837546), [generic production promotion support](https://github.com/grafana/deployment_tools/pull/837575) and [Pathfinder setup and trigger permissions](https://github.com/grafana/deployment_tools/pull/837240), then merge the release PR containing the source, version and workflow updates. Dispatch **Plugins - CD** with `main` selected in **Use workflow from**, **environment=prod**, and **frontend-only** and **docs-only** unchecked. Record the published version, resolved source/tag SHA and artifact provenance. Argo advances dev/ops through their auto-merging frontend PRs, then pauses for production canary approval.
2. The Dev SDK updater opens its version-and-manifest PRs first. Wait for all Dev waves to reconcile, confirm the published version is serving, and exercise the affected SDK route. In the backend Argo run, select **Resume** at **verify-dev** to start Ops. After the same checks pass on Ops, select **Resume** at **verify-ops** in that same run to start production. A standalone Ops dispatch also requires Dev verification for its published version. If verification fails, leave the workflow paused while investigating.
3. While frontend Argo waits at its **prod-canary approval**, review the automatically generated backend PRs in **prod0 → prod1 → prod2 → prod3 → prod4** order. The updater reads the production catalog and waits for each PR to merge and export before opening the next. Verify dev/ops before merging prod0 and each production wave before merging the next; export alone does not prove health. Backend activation also exposes its routes. All five backend waves must be ready before frontend canary: frontend cohorts and backend cluster waves are different groupings.
4. Approve the existing prod-canary Argo step, review/merge its frontend PR, and verify browser journeys and telemetry. After canary acceptance, approve the prod step, merge its frontend PR and verify again. Continue the same Argo run; there is no second publication or promotion workflow.

For **3.0.0**, creating the production backends is the one-time bootstrap: run `make ksonnet/lib/meta/raw/environments.json` on each activation PR branch and commit any generated changes. Subsequent version bumps need no manual wave edits. Backend-first deployment remains the production release rule afterwards; the workflow does not need to be changed back. The manual PR merge is the readiness gate, not an automated backend health check: the release owner must verify the backend is actually running before merging the production frontend PR.

The detailed checks and rollback sequence live in the [deployment_tools release guide](https://github.com/grafana/deployment_tools/blob/master/docs/grafana-pathfinder/RELEASE.md). Record previous frontend/backend pins before each change. Actions completion means the Argo run was submitted; PR merge and live reconciliation are separate milestones. The frontend manual PR wait allows 24 hours; backend PR waits allow seven days; if it expires, recover the existing run with the release/platform owner rather than republishing the same version.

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
