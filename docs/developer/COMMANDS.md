# Local development commands

Run `npm run` to list the repository scripts and `mage -l` to list Go build targets. Use `npm run check -- --list` to see the local pre-merge checks in order.

For a focused test run, use `npm run test:ci -- --runTestsByPath <test-file>`. To reproduce Go lint locally, install the version in `GOLANGCI_LINT_VERSION` in the CI workflow. To regenerate the Go/TypeScript contract fixtures, run `go test ./pkg/provider -run TestContract -update`.

## Uploading guides to a stack

`InteractiveGuide` resources are written through the Pathfinder Backend
aggregator, which Grafana Cloud serves and OSS Grafana does not. Both scripts
need `curl` and `jq`, and an Editor-role service-account token; pass it in
`$PATHFINDER_SA_TOKEN` rather than `--token` so it stays out of the process
table. Full reference: [`EXTERNAL_API.md`](EXTERNAL_API.md).

```bash
export PATHFINDER_SA_TOKEN="glsa_..."

# One guide, from a bare spec or an editor Library → Export envelope
scripts/upsert-guide.sh --stack learn.grafana.net --spec ./my-guide.json

# A whole package: milestones first, then the path's cover page
scripts/upsert-learning-path.sh --stack learn.grafana.net --package ./drilldown-logs-lj

# Preview without writing. Validates every resource and reports collisions;
# exits non-zero if anything would fail, so it works as a CI gate.
scripts/upsert-learning-path.sh --stack learn.grafana.net --package ./pkg --dry-run
```

## Translation parity

After adding an English catalog key, run `npm run i18n:sync` to create empty translations. Run `npm run i18n:check` to check keys, plurals, and interpolation. After resolving a recorded exception, run `npm run i18n:baseline:prune`. A translator reviews wording changes.

## Development server

Run `npm run server` and open http://localhost:3000. The local Docker instance uses `admin` for the initial username and password.
