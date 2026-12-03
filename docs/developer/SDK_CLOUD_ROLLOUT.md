# Promoting the Pathfinder App SDK backend

Jay Clifford owns Cloud rollout sign-off for dev, ops and prod. Record the following evidence in the deployment PR as each environment is validated.

1. Validate the exact published release artifact in this environment, following the [release order](./RELEASE_PROCESS.md#production-release-ordering). Record the deployed frontend version, backend image digest, registration revision, observation window and traffic on each route. Keep all three revisions available for rollback.
2. Check a real authenticated read and write through the registered routes. Verify namespace, stable caller subject and delegated identity on the upstream API, including the innermost actor role for an admin operation. Test an ordinary Viewer and an admin. A healthy discovery endpoint alone cannot verify delegation. Use caller token exchange for writes.
3. Confirm the signing-key source and rotation procedure with the host team. Verify issuer, audience, namespace, expiry, bounded same-origin key fetches and removal of a revoked key across every replica. Remote signing keys are refreshed at least once per five minutes of use. Fetches have a five-second timeout and reject off-origin redirects. Inline keys remain tied to the process environment and require restarting every replica during rotation. Verify these controls on the deployed artifact.
4. Agree with the backend team which manifest owns each shared kind, role and route. Compare effective Viewer grants on the live tenant, including named achievement reads and completion or assignment writes. Verify cross-user access restrictions. Confirm the public achievements definitions URL serves the intended catalogue and exercise an award write against it. Record a tested way to stop achievement writes before enabling them broadly.
5. Exercise frontend pin, backend image and registration rollback separately. Verify existing records remain readable after each rollback, and capture route mix and failed writes. Approve production gates only after Jay records sign-off; dev/ops may reconcile asynchronously.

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

Select the source in GitHub's **Use workflow from** selector. The selected ref supplies both the
workflow and the code to build. A release is dispatched once, from its `v<version>` tag, with
**environment=prod**. A branch or `main` builds `<version>+<commit>` and can go to dev or ops only.
See [one version, one commit, one build](./RELEASE_PROCESS.md#one-version-one-commit-one-build).

| Input           | Use                                                                                                    |
| --------------- | ------------------------------------------------------------------------------------------------------ |
| `environment`   | Defaults to `dev`. Dev and ops take a branch build. Prod needs a version tag and includes dev and ops. |
| `frontend-only` | Defaults to false. Skip the SDK backend rollout.                                                       |
| `docs-only`     | Publish documentation only, from `main` or a tag, without deploying the plugin or its SDK backend.     |

A release starts one frontend rollout and one backend rollout. The backend run updates dev, then ops,
then each production wave, and never starts a wave before the previous one has merged and exported.
Dev and ops merge themselves. Review the prod0 backend PR after verifying dev and ops; prod1 to prod4
then merge one after another without review. Approve the frontend canary only after prod4 is healthy. See the
[release guide](./RELEASE_PROCESS.md#production-release-ordering).

Grafana 13.3 is the plugin minimum. Bundled guides and the public recommendations feed remain available without registration. Features that persist data through SDK resources require a capable host and healthy registered routes.
