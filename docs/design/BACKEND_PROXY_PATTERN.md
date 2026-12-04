# SDK backend and resource access

Pathfinder uses the Grafana App SDK provider in `pkg/provider`. The Go executable
starts `sdkplugin.Run(provider, ...)`, following the
[SDK test app](https://github.com/grafana/app-examples/tree/main/example-appsdktest-app).
Tenant routes use the SDK provider. The public recommendations compatibility feed uses a separate plugin instance registered with `WithAppFunc`.
Grafana launches this executable to run the SDK application. Removing the executable
would require a separately hosted application server.

## Runtime and registration

The verified local runtime is Grafana OSS 13.3.0 with these flags:

- `appplugins.loadAppManifest`
- `appplugins.registerAPIServer`
- `grafana.useRouterMiddleware`

The frontend plugin manifest and generated SDK app manifest ship together. The SDK
provider registers the existing `pathfinderbackend.ext.grafana.app/v1alpha1` kinds
and custom routes. Resource names, versions, and schemas remain unchanged. Existing
resources remain in Grafana's resource store across plugin restarts.

Cloud stacks already support the SDK prerequisites. Cloud execution and coexistence
with the existing manifest-only registration have not been exercised in this local
test run; that validation remains deferred. Do not change Cloud registration as part
of local testing. The SDK-only implementation replaces the legacy transport; the
parent migration PR is the code rollback point.

OSS installations without SDK registration retain plugin `jsonData` settings reads
and writes. They did not previously support App Platform backend features. Keep the
existing frontend Grafana minimum; the verified runtime for the new backend features
is OSS 13.3.0 with the flags above. On self-hosted Grafana before 13.3, the host can advertise both registration flags even when SDK health returns 404. That combination keeps plugin JSON settings available until discovery succeeds. An outage, an unknown host version, or a Cloud namespace keeps SDK storage authoritative. Registered SDK failures never fall back to JSON
writes. A settings resource already read remains authoritative.

`grafana.useRouterMiddleware` is a server-only feature toggle (`Generate{Go: true}`
in Grafana's registry), so the frontend cannot include it in `usesSdkBackend()`.
It is a local runtime prerequisite, not an observable frontend capability flag.

The public-feed plugin instance answers the standard Grafana plugin health check. SDK `backend/health`
also returns the application health response.

## How to add or change a route

Follow `POST backend/completion-records` from a reader's click to the durable record. The SDK steps register and dispatch the request. The identity, storage, caching, and retry policies below are Pathfinder's contract for tenant features.

1. **Register the method and path.** In `kinds/manifest.cue`, find `createBackendCompletion`. Declare the new route alongside it under the namespaced API version and run `npm run generate:kinds`. In `pkg/provider/provider.go`, register the same method and path in `VersionedCustomRoutes` and supply its handler. Decide how an unprovisioned client answers the route. When the SDK supplies no caller-exchange transport (an empty host, a deprecated shared bearer credential, or no `WrapTransport`), `appConfig` in `pkg/provider/provider.go` replaces every route in `VersionedCustomRoutes` with `unavailableTenantRoute`, so a new route is unavailable by default. Only the public routes in the `switch route.Path` there (`/backend/package-recommendations` and `/backend/api/v1/achievements/definitions`) are exempt. Never add a personal or tenant route to that exemption list. `TestPublicRouteAllowlistsMatchTheUnprovisionedExemption` fails when the switch and its reviewed mirror, `unprovisionedClientExemptions` in `pkg/provider/route_identity_ratchet_test.go`, disagree. If the unavailable answer must be more specific than the default 503 `obo-unavailable`, add a case to `unavailableTenantRoute`, as the completion routes do. Add a dispatch case for the new endpoint (see `TestProviderDispatchesSettingsRoute` and `TestUnprovisionedAndSharedCredentialsCannotAccessTenantStores`). A manifest entry alone cannot exercise the handler. `TestProviderRegistersExactlyTheManifestRoutes` fails when `VersionedCustomRoutes` and the generated manifest disagree, and `src/validation/backend-route-registration.test.ts` fails when the browser allowlist in step 2 and `src/app-sdk-manifest.json` disagree. Both messages point back here.
2. **Call it from the browser.** Add the relative path to the allowlist in `src/lib/backend-routes.ts`. Follow `src/completion-records/completion-write-client.ts`, which sends its POST to `backendRoute('completion-records')`. The helper supplies the host namespace. When the backend is unavailable, report the route's failure or capability response and stop: add no fallback transport, such as a plugin resource, plugin `jsonData`, or a direct `/apis/` resource call, and do not retry through a second route. The one sanctioned exception is plugin `jsonData` settings on a host without SDK registration (see [Runtime and registration](#runtime-and-registration)). The browser transport guard lives in `src/validation/app-platform-transport.test.ts`.
3. **Establish who can act before touching storage.** In `completionWriteHandler`, `completionCaller(ctx, req.ResourceIdentifier.Namespace)` derives the subject from verified ingress identity and checks the namespace for exact equality. Apply the route's authorization using that caller. Use the caller's context and namespace with the generated resource client. Every tenant handler must derive its caller with `callerNamespace` or `completionCaller` before touching storage. `TestEveryTenantRouteRefusesAnUnverifiedCaller` calls every manifest route with no identity and with an identity bound to another namespace, and fails if either call reaches upstream storage or is answered as accepted. Each route gets a request that passes input validation, listed in `routeRequests`, and the same request from a verified caller must reach upstream, so a refusal comes from the identity check. Add a request there for a new route that validates its input. Its reviewed allowlist, `publicRoutesWithoutCallerIdentity` in `pkg/provider/route_identity_ratchet_test.go`, holds only the genuinely public `GET /backend/package-recommendations` and `GET /backend/health`, keyed by method and path so a second method on a public path is not exempted. Adding a route to it is a visible change that needs the same review as the unprovisioned-client exemption switch, and a personal or tenant route never belongs there. Reject missing delegation, including a shared bearer credential. Exercise a wrong namespace, a forged body identity, and an unauthorized caller with zero upstream writes. See `TestCompletionCallerUsesAuthenticatedNamespace`, `TestSDKCompletionWritesPreserveIdentityProgressAndRepair`, and `TestUnprovisionedAndSharedCredentialsCannotAccessTenantStores`.
   For a Cloud route, check the upstream operations against the [deployment_tools permission rules](#when-a-cloud-route-needs-a-deployment_tools-permissions-pr).
4. **Bound requests and expose failures.** The completion handler limits the incoming body before decoding. Reuse the bounded client in `pkg/resourceaccess` for upstream calls and propagate the route's error or capability response. A denied or failed read must never authorize a write, imply an empty store, or trigger another credential or transport. Use `TestSettingsStoreDelegatesCallerThroughBoundedTransport`, `TestSettingsTransportRefusesRedirect`, and `TestSettingsRouteDoesNotMistakeUpstreamFailureForAbsence` as examples.
   Rate-limit each route per caller. `completionWriteHandler` creates one `services.NewUserRateLimiter(burst, refillPerSec, time.Now)` per route and, right after the caller check and before reading the body or calling upstream, calls `limiter.Allow(caller.Namespace + "\x00" + caller.Subject)`. Key by namespace and subject together. A denial is a 429 `{"error":"rate-limited"}` with `Retry-After` in whole seconds, at least 1. See `TestSDKCompletionRateLimitAndInputBounds` and `TestInsightsRateLimitPrecedesResourceReads`. Set `Cache-Control: no-store` before the first response write in every handler that returns personal or tenant data. `TestPersonalReadHandlersForbidHTTPCaching` covers the completion and catalogue readers, and the guide, settings, assignments, insights, achievements, and write handlers set it too. Only a genuinely public response (`package-recommendations`, `health`) leaves it unset, because it carries no per-caller data.
5. **Define retry behavior for writes.** Follow the attempt-ID branch: `CompletionAttemptRecordName` derives a stable name from the subject and attempt ID, and `UpsertCompletionAttempt` handles concurrent updates. Replaying a completed attempt must repair side effects without duplicating the record or advancing completion again. For updates to an existing resource, preserve its identity and use its resource version. Exercise a duplicate and a lost acknowledgement as in `TestCompletionRetryAfterConnectionLossRepairsAssignmentAndCache`.
6. **Scope any cache to the data it contains.** Start an uncached read with the caller-delegated client. If you add a personal cache, follow the sibling `GET backend/completion-records/my` handler: partition by verified namespace and subject, including failure cooldowns, and invalidate the same caller's entry after a write with `services.InvalidateCallerCompletionIndex(namespace, subject)`. Never invalidate every entry in the namespace on a write. Reserve process-wide caches for anonymous public content. See `TestCompletionSDKCacheFiltersUsersAndInvalidates` and `TestRecommendationsSDKFetchAndSharedCache`.

For review, trace the browser call through both registrations to the upstream client. Run the affected route tests and exercise the route over HTTP on a registered SDK host using the [local acceptance procedure](#local-acceptance).

### Route invariants

A route that changes or adds any row below must keep it. The SDK requires the registration and the delegated transport; the rest are Pathfinder's choices.

<!-- prettier-ignore -->
| Invariant | Origin | Guarded by |
| --- | --- | --- |
| Verified caller identity and exact namespace binding (recipe step 3) | The SDK supplies the authlib context. Exact namespace equality and subject-only identity are Pathfinder's. | `TestCompletionCallerUsesAuthenticatedNamespace`, `TestSDKCompletionWritesPreserveIdentityProgressAndRepair`, `TestEveryTenantRouteRefusesAnUnverifiedCaller` (every route outside the reviewed public allowlist refuses a missing or cross-namespace caller with zero upstream requests), `TestPublicRouteAllowlistsMatchTheUnprovisionedExemption` |
| Caller-delegated reads; a shared or absent credential fails closed (steps 1 and 3) | The SDK supplies the delegated transport. Failing closed is Pathfinder's. | `TestUnprovisionedAndSharedCredentialsCannotAccessTenantStores`, `TestSettingsStoreDelegatesCallerThroughBoundedTransport` |
| Bounded clients, bounded bodies, per-caller rate limit, `no-store` on personal responses, fail-closed failures (step 4) | Pathfinder | `TestSettingsTransportRefusesRedirect`, `TestSettingsRouteDoesNotMistakeUpstreamFailureForAbsence`, `TestSDKCompletionRateLimitAndInputBounds`, `TestInsightsRateLimitPrecedesResourceReads`, `TestPersonalReadHandlersForbidHTTPCaching` |
| Deterministic names and retry dedup for writes (step 5) | Pathfinder | `TestCompletionRetryAfterConnectionLossRepairsAssignmentAndCache` |
| Caller-partitioned cache keys; nothing personal in a public cache (step 6) | Pathfinder | `TestCompletionSDKCacheFiltersUsersAndInvalidates`, `TestRecommendationsSDKFetchAndSharedCache` |
| Registered in the manifest and the provider, allowed in the browser (steps 1 and 2) | The SDK requires manifest and provider registration. The browser allowlist and the unprovisioned answer are Pathfinder's. | `TestProviderDispatchesSettingsRoute`, `TestProviderRegistersExactlyTheManifestRoutes` (`VersionedCustomRoutes` matches the generated manifest), `src/validation/backend-route-registration.test.ts` (`backendPaths` matches `src/app-sdk-manifest.json`), `src/validation/app-platform-transport.test.ts` (no direct resource reads) |

### When a Cloud route needs a deployment_tools permissions PR

Trace each upstream call the handler makes, including reads before a write. The grant is keyed by API group, resource, and action. A single browser POST can require several grants.

- **Acting as the signed-in caller:** Check each operation in Pathfinder's `api_access_cap.delegatedPermissions`. If all are already listed, the route can reuse them. If any are missing, add the exact entries in a deployment_tools PR, or include them in the rollout PR for that release. For example, the list covers `pathfinderbackend.ext.grafana.app/assignments:get` and `assignments:list`; creating an assignment on behalf of a user would also need `assignments:create`, which is not listed. The user still needs the corresponding permission. Adding a plugin role or registering an SDK route does not populate this list. [Pathfinder delegation configuration](https://github.com/grafana/deployment_tools/blob/4bc035f015b8cfac93c73f1474059060aef8d35b/ksonnet/environments/appplugins/grafana-pathfinder-app/main.jsonnet)
- **Acting as the operator itself:** For an operation designed to use the app identity, declare any additional access in `extraPermissions.accessKinds` in `kinds/manifest.cue`. It is empty today. Once `make appplugins-sync` records the release manifest for a wave that pins a plugin version, deployment_tools adds the `permissions` and `allowedAudiences` that `manifestAccess` derives from those entries to that wave's `api_access_cap`, merged with the entries in `config`. A recorded manifest of a different version than the pinned one is used as it is, with a warning. Caller delegation remains separately configured. [Manifest-to-permission mapping](https://github.com/grafana/deployment_tools/blob/4bc035f015b8cfac93c73f1474059060aef8d35b/ksonnet/lib/grafana-router-plugins/plugins.libsonnet)

- **Before promotion:** Render the target wave against the intended release and check the resulting grants. Once reconciled, exercise the changed operation as an authorized caller and check that a caller without permission is denied. For a write, reload and verify the stored result.

The delegation and mapping claims above were checked against that deployment_tools commit on 2026-11-24. Re-check them against current `master` when a route needs a new grant.

## Route inventory

Tenant requests and the preferred public-feed request use:

`/apis/pathfinderbackend.ext.grafana.app/v1alpha1/namespaces/{namespace}/backend/{route}`

| Route                             | Methods                | Responsibility                                         |
| --------------------------------- | ---------------------- | ------------------------------------------------------ |
| `pathfinder-settings`             | GET, POST, PUT         | Read, create, and update the default settings resource |
| `custom-guide`                    | GET, POST, PUT, DELETE | Guide item access and authoring                        |
| `custom-guide-repository`         | GET                    | Catalogue metadata                                     |
| `completion-records`              | POST                   | Completion creation and attempt progress               |
| `completion-records/my`           | GET                    | Current caller's collated progress                     |
| `completion-records/capability`   | GET                    | Completion availability and progress support           |
| `assignments/my`                  | GET                    | Current caller's assignments and satisfaction          |
| `learning-insights`               | GET                    | Admin-only learning aggregation                        |
| `package-recommendations`         | GET                    | Anonymous public recommendation catalogue              |
| `api/v1/achievements/events`      | POST                   | Record an achievement event                            |
| `api/v1/achievements/my`          | GET                    | Read personal achievements                             |
| `api/v1/achievements/definitions` | GET                    | Read the public definitions catalogue                  |
| `health`                          | GET                    | SDK application health                                 |

The frontend `backendRoute()` helper allows only this bounded route inventory,
derives namespace from Grafana runtime configuration, and rejects missing or
wildcard namespaces. Guide/settings URL helpers reject a namespace that differs
from that runtime configuration. They have no legacy-route or raw-resource CRUD
fallback. SDK availability requires the SDK registration flags and a concrete
namespace; the old Cloud aggregation toggle alone is insufficient.

## Identity and namespace boundaries

SDK ingress supplies the authenticated authlib identity. Handlers use that verified
context; browser headers and JSON identity fields are never an identity source.
The context namespace must exactly equal the route namespace. Missing or wildcard
namespaces fail closed. Admin authorization uses authenticated claims bound to the
same subject and namespace. The URL namespace is a routing input, not authority.

`pkg/resourceaccess` uses SDK-generated kind clients and the runtime's client
generator, preserving request context and caller delegation. Resource clients
refuse redirects, bound response bodies, and retain the authenticated namespace.
Do not recreate a bespoke JWT verifier, OBO exchanger, service-account fallback,
or cookie/header forwarding in a handler.

Completion records derive user ID, profile, organization, and stack namespace from
trusted identity. Client-supplied user, organization, and namespace fields cannot
override these values. Read responses filter personal records by trusted subject.
Unauthorized requests must not reach resource clients or reuse another user's cache.

Assignment status synchronization is a narrow app-identity exception: Grafana
reserves status mutations for service identities. Delegated reads first establish
caller ownership and completion satisfaction. `MarkSatisfied` checks the verified
namespace and subject against the assignment, requires its resource version, and
uses a bounded app-identity context to update status. Guide, settings, and completion
writes remain caller-delegated. Do not extend this exception to arbitrary CRUD.

## Services and resource contracts

`pkg/services` owns transport-independent behavior. `pkg/provider` owns SDK handlers
and identity gates. `pkg/resourceaccess` owns generated-client access.
`pkg/publiccontent` owns public recommendation caching and online assignment lookup.

Preserve the existing contracts when editing these packages:

- Drain continuation tokens, not just the first page. Retain per-page body bounds,
  aggregate item/byte budgets, and aggregate deadlines. Report budget exhaustion;
  do not silently treat an incomplete drain as complete evidence.
- Keep existing page sizes, timeouts, retry delays, rate limits, capability envelopes,
  diagnostics, and terminal-versus-transient error classification.
- Confirm missing settings from the exact Kubernetes resource status; an arbitrary
  404 does not prove the singleton is absent. Keep unknown JSON fields on read/update.
- Preserve full guide resources in authoring and published visibility in consumers.
  Catalogue metadata and optional manifest fields must survive round trips.
- Assignment satisfaction requires matching guide identity/source, terminal progress,
  and a valid completion timestamp at or after `acceptCompletionsFrom`. Missing
  members and failed lookups must not become satisfied assignments.
- Learning insights requires admin identity, preserves aggregation and partial-data
  warnings, and keeps historical assignment evidence distinct from period totals.

The Go contract fixtures in `pkg/provider/testdata/contract` capture SDK handler
responses. Reflection inventories JSON fields, types, and omission rules; the
frontend checks them against `src/types/backend-api.schema.ts`. Normalize only the
validated dynamic `asOf` timestamp in fixture capture. Regenerate intentional
changes with `go test ./pkg/provider -run TestContract -update` and review the wire
diff. Identity denial for insights is an HTTP 403, covered by authorization tests.

## Cache isolation

SDK providers can serve more than one caller. Completion cache keys include both
namespace and authenticated subject. Availability and error entries must not leak
across either boundary. A write calls `InvalidateCallerCompletionIndex(namespace, subject)`:
it marks the writing caller's entry stale, clears that caller's failure cooldown, and
bumps its generation so an in-flight load cannot repopulate it. It also stales the
legacy namespace-level key, which SDK reads do not use. Other callers' entries are
untouched and refresh by TTL or forced read. The namespace-wide
`InvalidateCompletionIndex` has no production caller, so do not use it for writes.
Detached refreshes and assignment repairs retain identity context and have bounded
resource operations.

Recommendations are deliberately different: they fetch public CDN content
anonymously and retain a shared process-wide cache. Per-user or tenant-private
content must never enter this cache. Keep public fetch host validation, redirect
restrictions, response-size limits, enrichment bounds, stale fallback, and existing
failure responses. Online assignment lookup shares public content only.

## Completion writes

Stable names bind an idempotency key or attempt ID to the authenticated subject.
Retries reuse the same record; both interrupted responses and duplicate requests
must remain safe. Attempt updates use optimistic resource versions and bounded
conflict retries. Progress is monotonic: equal/lower updates return stored progress,
and retries never replace the original completion timestamp.

Partial records omit `completedAt`; they are not completed-guide evidence. On
reaching 100%, the completion fields are populated. Preserve unknown fields,
metadata, and the original attempt-start annotation during updates. A schema that
requires `completedAt` for a partial is a retryable `schema-not-ready` response;
other validation errors retain their existing failure semantics.

Committed completions synchronize assignments and invalidate caches. An unchanged
completed retry still repairs assignments/cache state; an unchanged partial does
not invent completion evidence. Never dual-write through two transports.

Partial records persist without expiry. The browser queue's 30-day expiry does
not delete stored partials. A rollback to a reader that does not understand partial
records requires stopping writers and safely removing unfinished records first;
otherwise retain the partial-aware reader. The parent SDK migration already reads
partials. Retention policies, new admission rules, and background reconcilers remain
separate work unless needed to preserve an existing guarantee.

## Frontend transport enforcement

`src/validation/app-platform-transport.test.ts` rejects direct App Platform resource
reads through `getBackendSrv()` and recognizes the exact bounded SDK helper. A
similarly named helper or arbitrary `/apis/` URL does not bypass the rule. All
Pathfinder guide/settings mutations use SDK handlers as well.

The signed-in survey compatibility read in `src/lib/onboarding-survey-intent.ts`
remains a narrow exception: Grafana's own-user `userstorage.grafana.app/v0alpha1`
API authorizes the record against the authenticated UID. Namespace and UID come
from signed-in runtime context. Anonymous callers do not read or enroll; failures
leave the experiment ineligible. This is unrelated to Pathfinder resource CRUD.

## Dev private CDN proxy

The `backend/private-cdn/identity`, `backend/private-cdn/catalogue`, and `backend/private-cdn/sign` routes provide access to private dev guides.
They do not use the public recommendation cache.
`PATHFINDER_PRIVATE_CDN_NAMESPACE` enables the routes for one concrete stack namespace.
The routes reject all other namespaces.
With no configured namespace, the catalogue route returns HTTP 200 with an empty `entries` array for a verified caller.
The identity and sign routes return HTTP 503.
Invalid private CDN configuration leaves the SDK running but returns HTTP 503 from all three private routes, including the catalogue.
The provider logs only `private-cdn-configuration-invalid`.
Caller authentication and namespace checks still precede these responses.
Verify SDK readiness and the existing Pathfinder routes after enablement or disablement.

The routes require an SDK-verified user identity and a signed caller token.
The identity route returns the caller's subject and namespace for grant configuration.
It does not return a token or confer a guide grant.
The catalogue response has an `entries` array.
The browser shows the private source option only when private entries exist.
The public and organization catalogues do not wait for the private CDN catalogue.
The browser presents an empty catalogue for denial or dependency failure.
Use SDK status codes and a signed asset check to distinguish those conditions.
The sign route accepts only `builders-observability-foundations` and `content.json` or `manifest.json`.

The catalogue and sign routes use the SDK token-exchange transport with the dedicated `pathfinder-private-cdn-signer` audience.
Resource clients use separate audiences.
The transport reads `GF_API_ACCESS_CAP_TOKEN` and `GF_API_ACCESS_TOKEN_EXCHANGE_URL`.
It also accepts the corresponding names without the `GF_` prefix.
It rejects shared-bearer credentials.

The destination is the same-cluster `pathfinder-private-cdn-signer` Service in the `grafana-pathfinder-app` namespace.
Each route has a token bucket per verified namespace and subject, per SDK process.
The bucket permits a burst of 20 requests and refills at one request per second.
An exhausted bucket returns 429 and `Retry-After` before the route reads the body or calls an upstream service.

Requests have a 10-second deadline.
The transport refuses redirects and limits responses to 64 KiB.
Only the delegated credential reaches the signer.
The transport does not forward browser cookies or identity headers.
Errors do not expose upstream bodies.
The SDK maps signer HTTP 401 and 403 to HTTP 403 without changing its own unauthenticated HTTP 401 response.
Diagnostics distinguish `exchange-failed`, `signer-refused`, and `signer-unreachable` without tokens, URLs, or raw upstream errors.
The sign route serializes the validated guide and asset fields instead of forwarding the original request bytes.

All responses use `Cache-Control: no-store`.
A denial or outage does not select another guide source.

The browser validates the signed URL but does not compare its expiry with the browser clock.
The CDN edge enforces expiry.

Assistant customization is disabled for private CDN guides.
The renderer shows the original content without an Assistant component or its persistent storage.
Private CDN input responses stay in page memory and do not enter localStorage or Grafana user storage.
The response ID retains the `private-cdn:` prefix to isolate private responses from other guide sources.
A page reload discards those responses.

Completion and partial-progress writes retain guide identifiers, display titles, path identifiers, progress, and timestamps for stack reports.
Content-owner approval must cover the title and identifiers as report metadata.
These records contain no guide body or input answers.
Stack administrators can view completion metadata for users in their stack without a private-guide grant.
Access to that metadata does not grant access to the guide body.
The [service contract](https://github.com/grafana/deployment_tools/blob/master/docs/grafana-pathfinder/private-cdn/production-plan.md#content-and-completion-data) defines this boundary.

Other guide sources retain their response and completion persistence.

For deployment and key rotation, use the [private CDN operations procedure](https://github.com/grafana/deployment_tools/blob/master/docs/grafana-pathfinder/private-cdn/operations.md).
For grant changes, use the [grant operations procedure](https://github.com/grafana/deployment_tools/blob/master/docs/grafana-pathfinder/private-cdn/grant-operations.md).
The grant ConfigMap contains reviewed user subjects and stack namespaces.
Vault contains the CDN signing key, not grant data.
The ExternalSecret combines that key with the reviewed issuer and caller configuration.

Use the identity route from the selected user's authenticated browser session to obtain the grant subject.
Obtain approval for that subject through the grant review procedure.
Do catalogue and signing checks through the same session.
The signing request body is `{"guide":"builders-observability-foundations","asset":"content.json"}`.
Do not store the returned URL in application state, logs, or review artifacts.
The signer verifies user grants independently of the SDK identity checks.

## Local acceptance

The dedicated instance is http://localhost:3302 (admin/admin). Do not repurpose
another local Grafana instance. Run:

```sh
PATHFINDER_SDK_E2E=1 GRAFANA_URL=http://localhost:3302 npx playwright test tests/sdk-guide-authoring.spec.ts --project=chromium
```

Acceptance covers block-editor creation/save/reload/edit/publish/delete, settings,
completion persistence, assignment satisfaction/status synchronization, and admin
learning insights. Also verify denied writes and cross-namespace reads, SDK health,
and HTTP 404 on retired tenant resource paths. The GET-only public recommendations route remains available through plugin resources.
Leave the built SDK-only instance running with persistent test data. Cloud testing
and production rollout remain deferred.

### Achievement routes

The SDK also serves `backend/api/v1/achievements/events` (POST),
`backend/api/v1/achievements/my` (GET), and
`backend/api/v1/achievements/definitions` (GET). The SDK owns these routes and their persistence; the legacy adapter is removed.

Only authenticated user principals can submit or read achievements. SDK writes
stamp the caller and namespace from verified authentication and use delegated
clients. Award names remain deterministic and awards are create-only. An award
records the unit and the id of the event that earned it in the
`pathfinderbackend.ext.grafana.app/unit` and `pathfinderbackend.ext.grafana.app/event-id`
annotations, outside the spec the backend fixes, so a progress save that fails
after the award is completed by the next event instead of stranding the tier.
Progress records the ids of the events counted (`eventIds`), so a re-sent event
counts nothing more even where the next tier counts its pair by another unit. Progress
uses resource-version concurrency; a successful save with an unreadable response
remains durable and forces the next update to reload. The events limit is 30
requests with a refill of 0.5 per second, isolated by namespace and user.

Personal reads drain both resource kinds with 100-item pages, a 50,000-record
aggregate cap, 15-second page deadlines, and a 30-second overall deadline. They
filter the caller before shaping the result, expose truncation, and do not cache
personal state. Public CDN definitions retain their existing shared cache and
failure backoff; caller credentials never reach the CDN.

Achievement schemas are copied from the backend revision used by the merged
store tests (`84c582fdae1916910e5197a44bd0078018315135`, backend PR #146), plus
the required `points` and optional `eventIds` fields on AchievementProgress. The in-repo kind
(`kinds/achievementprogress.cue`) declares the same spec, and
`TestAchievementFixturesMatchTheRegisteredKinds` keeps the two equal; the backend
repository adds `points` in
[grafana-pathfinder-backend#179](https://github.com/grafana/grafana-pathfinder-backend/pull/179),
and its kind must declare `eventIds` as well.
Their resource names, versions, schemas, and award create-only role are preserved.
The local SDK provider registers these kinds; this is not evidence of Cloud
registration or deployment. A host that rejects an undeclared field answers a
progress write with 422; the store logs a warning naming the apiserver's cause. A
host that prunes `eventIds` keeps the write, and the store logs a warning that re-sent
events are then found by their unit alone. There is no new achievement frontend in this change.

### Local achievement acceptance

The public definitions URL returned 404 during the 2026-11-16 test. The normal
build reports `503 definitions-unavailable` with `Retry-After` until that catalogue
is published. This is an upstream dependency, not a resource-store failure.

Run the normal local journeys with:

```sh
PATHFINDER_SDK_E2E=1 GRAFANA_URL=http://localhost:3302 npx playwright test tests/sdk-guide-authoring.spec.ts tests/sdk-achievements.spec.ts --project=chromium
```

For successful achievement-write acceptance before publication, build a temporary
catalogue fixture. This replaces only the public definitions constructor via a Go
build overlay; routes, authentication, delegated clients, and Grafana storage are
real. It does not modify repository sources:

```sh
python3 scripts/build-sdk-achievement-fixture.py --output /tmp/pathfinder-sdk-achievement-fixture --goarch arm64
```

Use `--goarch amd64` for an x86 Grafana container. With the existing dedicated
local instance and plugin mount at `/tmp/pathfinder-sdk-local`, back up the normal
binary, install the fixture atomically, restart, and test. Restore the normal
binary even if the test fails; do not publish the fixture build:

```sh
binary=/tmp/pathfinder-sdk-local/gpx_grafana-pathfinder-app_linux_arm64
cp "$binary" /tmp/pathfinder-sdk-normal-backup
restore_sdk() { cp /tmp/pathfinder-sdk-normal-backup "$binary.next" && mv "$binary.next" "$binary" && docker restart pathfinder-sdk-migration; }
trap restore_sdk EXIT
cp /tmp/pathfinder-sdk-achievement-fixture "$binary.next"
mv "$binary.next" "$binary"
docker restart pathfinder-sdk-migration
curl --fail --retry 20 --retry-delay 1 --retry-connrefused http://localhost:3302/api/health
PATHFINDER_SDK_E2E=1 PATHFINDER_ACHIEVEMENTS_FIXTURE=1 GRAFANA_URL=http://localhost:3302 npx playwright test tests/sdk-achievements.spec.ts --project=chromium
```

The fixture test checks persistence, retry deduplication, ignored body-supplied
identity, personal reads, and cross-namespace refusal. Achievement rows cannot be
deleted and awards are create-only, so before writing it resets the test user's
`guides-finished` progress to the tiers it has awards for. Every run then makes a
real write; a test user holding every tier fails the test instead of passing
without one. The normal build and all existing data remain in place
after restoration. Cloud testing remains deferred.

The public package feed is the one plugin resource retained for hosts without SDK routes or anonymous SDK access. Both GET paths call the same anonymous CDN reader and process cache. It has no tenant store or write operation. Grafana 13.3 is the minimum supported version.
