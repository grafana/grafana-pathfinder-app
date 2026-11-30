# Promoting the Pathfinder App SDK backend

Jay Clifford owns Cloud rollout sign-off for dev, ops and prod. Record the following evidence in the deployment PR for each environment before promoting a release.

1. Publish the adaptive build (#2404) and soak it in this environment. Record the deployed frontend version, backend image digest, registration revision, observation window and traffic on each route. Keep all three revisions available for rollback.
2. Check a real authenticated read and write through the registered routes. Verify namespace, stable caller subject and delegated identity on the upstream API, including the innermost actor role for an admin operation. Test an ordinary Viewer and an admin. A healthy discovery endpoint alone cannot verify delegation. Use caller token exchange for writes.
3. Confirm the signing-key source and rotation procedure with the host team. Verify issuer, audience, namespace, expiry, bounded same-origin key fetches and removal of a revoked key across every replica. Remote signing keys are refreshed at least once per five minutes of use. Fetches have a five-second timeout and reject off-origin redirects. Inline keys remain tied to the process environment and require restarting every replica during rotation. Verify these controls on the deployed artifact.
4. Agree with the backend team which manifest owns each shared kind, role and route. Compare effective Viewer grants on the live tenant, including named achievement reads and completion or assignment writes. Verify cross-user access restrictions. Confirm the public achievements definitions URL serves the intended catalogue and exercise an award write against it. Record a tested way to stop achievement writes before enabling them broadly.
5. Exercise rollback using the pin that owns the environment. Verify existing records remain readable, and capture route mix and failed writes. Promote to the next environment only after Jay records sign-off.

## Check assignment reads after each dev wave

Use a signed-in learner's GCX context and the namespace of the stack being tested. For example, this checks Pathfinder dev without printing learner data:

```sh
set -o pipefail
gcx api --context pathfinder-dev \
  '/apis/pathfinderbackend.ext.grafana.app/v1alpha1/namespaces/stacks-9239/backend/assignments/my' -o json |
  jq -e '.capability.available == true and (.assignments | type == "array")'
```

An empty assignments array is valid. Record the stack, rollout version, and result. If the request returns 503, follow its trace through Grafana Router and check the service token's delegated permission for `pathfinderbackend.ext.grafana.app/assignments:get`. The November dev rollout served health successfully while this permission was missing. On the [dev rollout dashboard](https://ops.grafana-ops.net/d/pathfinder-sdk-dev-rollout), use the gateway HTTP status for the request outcome. A provider log saying that a handler succeeded can also accompany an HTTP error.

## Publish workflow inputs

Dispatch **Plugins - CD** from `main` with `branch=main`, `environment=prod` and the default `components=both`. CI verifies the published catalog archive and submits the existing `grafana-plugins-deploy` workflow. Follow its link in the Actions summary.

1. Approve **prod-canary**. On the first v3 rollout, merging the canary pin starts the SDK backend at that version in all five production cluster waves. Wait for reconciliation, then verify a signed-in read and write from a canary stack. On subsequent v3 releases, canary uses the current production backend.
2. Approve **prod**. The production provisioning PR changes the version used by the frontend and all five backend cluster waves (`prod0` through `prod4`). Verify reconciliation and the expected SDK version across the waves.
3. To roll back a v3 release, restore the previous production pin. To undo the initial v3 rollout completely, restore both prod and prod-canary to v2. While prod is on v2, a v3 canary keeps the SDK backend active.

Merge the Pathfinder registration before the first release dispatch. While both pins are on v2, the production environments are empty. The production archive must contain the SDK backend and its namespaced routes. If a release introduces additional SDK service permissions, update Pathfinder's deployment configuration and matching archive check before promoting it.

Ops uses its staging provisioning pin for both components. Dev retains separate SDK and provisioned rollout jobs.

| Input              | Behavior                                                                                                                         |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| `components`       | `both` deploys the published version. `catalog-only` publishes without promoting it. Dev also supports `frontend` and `backend`. |
| `existing-release` | Resume production promotion using a published release tag and its verified archive, without rebuilding.                          |
| `sdk-only-version` | Retry the dev SDK rollout from an existing dev catalog version.                                                                  |
| `docs-only`        | Publish website docs from prod with the default component selection and no version overrides.                                    |

Grafana 13.1 remains the plugin minimum. Bundled guides and the public recommendations feed remain available without registration. Features that persist data through SDK resources require a capable host and healthy registered routes.
