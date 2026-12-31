# Context Engine

The Context Engine (`src/context-engine/`) analyzes the user's current Grafana state and provides context-aware documentation recommendations. It combines URL path analysis, EchoSrv event monitoring, and Grafana API data to generate personalized recommendations. Learning paths were previously called "learning journeys" — the internal type value `'learning-journey'` is preserved for backward compatibility, but user-facing references use "learning path".

## Design intent

<!-- intent -->

**Purpose**: The Context Engine exists to fulfill the project's core goal of personalized, in-product documentation — "Grafana should sense what you need and give you that, not everything" (from `projectbrief.mdc`). It bridges user activity signals (URL navigation, EchoSrv analytics events, API data) to a recommendation system that surfaces relevant learning content without requiring users to search externally.

**Constraints**:

- Debouncing is handled at the hook level (`useContextPanel`), not the service level, to provide a single unified control point for all refresh triggers
- State that must persist across React component lifecycles (event buffer, EchoSrv initialization flag, inferred datasource/visualization types, change listeners) lives as module-scoped state in `context-event-bus.ts` — `ContextService` itself is intentionally stateless for these concerns, owning only the external-recommender error cache
- External recommender communication requires HTTPS and domain allowlist validation; dev mode is the only exception (from Security Measures section below)
- User identifiers are always hashed (SHA-256 for Cloud, generic placeholders for OSS) — no PII leaves the plugin (from Privacy Protection section below)

**Non-goals**:

- Not a replacement for reference documentation — targets beginners and intermediate users, not deep experts (from `projectbrief.mdc`)
- Does not create, modify, or cache content — only discovers and routes to existing content
- Does not implement its own debounce/timer primitives — delegates to the shared `TimeoutManager` utility

**Key tradeoffs**:

- Three-tier fallback (external → bundled → static): Availability over precision — bundled content uses fixed accuracy scores (0.8 / 0.7) rather than ML-based semantic matching, ensuring the plugin works in air-gapped and offline environments (from Recommendation Flow section below)
- Event buffer size (10 events, 5-minute TTL): Memory efficiency over completeness — only recent context signals are preserved across plugin close/reopen cycles (from Event Buffering section below)
- Confidence threshold (0.5): Relevance over recall — low-confidence recommendations are filtered out to avoid noise, at the cost of potentially missing edge-case matches (from Recommendation Scoring section below)

**Stability**: stable

## Overview

The Context Engine monitors user activity in Grafana by tracking location changes, listening to analytics events, and fetching datasource and dashboard information. It generates context tags from this data and sends them to an external recommendation service to retrieve relevant documentation, learning paths, and interactive guides. When the external service is unavailable or disabled, it falls back to bundled interactives and static link recommendations.

## Architecture

### Core Components

- **`context.service.ts`** - Orchestrator for context data collection, tag generation, and recommendation fetching
- **`context-event-bus.ts`** - Module-singleton owning the EchoSrv subscription, inferred datasource/visualization state, and change-listener set
- **`context.hook.ts`** - React hook providing context state management and debouncing
- **`context.init.ts`** - Plugin lifecycle initialization for the event bus
- **`index.ts`** - Public API exports for the context engine
- **`context-event-bus.test.ts`** - Unit tests for the event bus (idempotent backend registration, event routing, listener wiring, buffer replay)
- **`context-security.test.ts`** - Security test suite (URL validation, sanitization, fallback behavior)
- **`context.service.completion.test.ts`** - Completion percentage storage selection tests (verifies learning paths use journeyCompletionStorage, interactives use interactiveCompletionStorage)

## Main Service

### `ContextService`

**Location**: `src/context-engine/context.service.ts`

**Purpose**: Centralized service for collecting Grafana context, generating semantic tags, and fetching personalized recommendations

**Key Features**:

- Collects context from multiple sources: URL paths, EchoSrv events, and Grafana APIs
- Generates semantic tags for recommendation matching
- Fetches recommendations from external recommendation service with security validation
- Provides three-tier fallback system: external service, bundled interactives, and static links
- Uses type-specific completion storage: `journeyCompletionStorage` for learning paths, `interactiveCompletionStorage` for interactive guides
- Handles error states with user-friendly messages and automatic fallback
- Manages event buffering to preserve context when plugin is closed and reopened
- Implements security measures including HTTPS validation, domain allowlisting, and XSS protection

**Public Methods**:

- `getContextData()` - Collects full Grafana context (path, datasources, dashboard info, tags, platform)
- `fetchRecommendations(contextData, pluginConfig)` - Fetches recommendations with three-tier fallback
- `getLastRecommenderError()` - Returns last external recommender error state (type, timestamp, message) for debugging

Grafana API reads are not methods on this service. `fetchDataSources()`, `fetchPlugins()`, and `fetchDashboardsByName()` live in `src/lib/grafana-api.ts`:

- `fetchDataSources()` is cached for 2 s (`DATA_SOURCES_FRESH_MS`); the cache shares a request that is still in flight and reuses a failed result for those 2 s. `getContextData()` calls it with `throwOnError` off, so it gets the helper's fallback: a warning in the log and an empty list.
- `src/requirements-manager/checks/grafana-api.ts` imports all three and passes `{ throwOnError: true }`, so the helper rethrows and the check turns the error into an `unavailable` result. The exception is `has-datasource:`: if its fallback read fails with 401 or 403, it reports a plain failure against the local list instead.
- `fetchPlugins()` backs `has-plugin:` and `plugin-enabled:`.
- `fetchDashboardsByName()` backs `has-dashboard-named:`.
- `fetchDataSources()` backs `has-datasource:`, `has-datasources` and `datasource-configured:`; `has-datasource:` checks the local instance list first and falls back to the helper only when nothing matches.
- `dashboard-exists` is the exception: it queries `/api/search` through `getBackendSrv()` itself rather than through a helper.

The `/api/plugins` and `/api/search` title-search reads belong to these helpers now, not to this service.

The EchoSrv subscription, inferred datasource/visualization values, and change-listener subscription API used to live as static methods on `ContextService`. They were extracted into `context-event-bus.ts` (see below) and are now imported directly by consumers.

### `context-event-bus`

**Location**: `src/lib/context-event-bus.ts`

**Purpose**: Owns the EchoSrv subscription that watches Grafana's user-interaction stream for "what's the user currently working with?" signals (datasource selection, panel/visualization picker, query execution) and exposes the inferred values plus a change-listener API. Module-scoped state ensures the EchoSrv backend is registered exactly once per page load and every caller (UI hook, requirements checker, assistant tool) observes the same values.

**Exported Functions**:

- `onContextChange(listener)` - Subscribes to context changes; returns unsubscribe function (used by `SequentialRequirementsManager` for reactive rechecking and `useContextPanel` for refresh on datasource/viz changes)
- `initializeFromRecentEvents()` - Restores datasource/visualization state from the event buffer on plugin startup
- `initializeEchoLogging()` - Registers EchoSrv backend for analytics event capture; idempotent so it can be called from both `onPluginStart` and the lazy fallback in `ContextService.getContextData()`
- `getDetectedDatasourceType()` - Returns the current EchoSrv-detected datasource type
- `getDetectedVisualizationType()` - Returns the current EchoSrv-detected visualization type

**Test-only helpers** (exported with `__` prefix; not re-exported through `index.ts`): `__resetContextEventBusForTests`, `__clearCurrentValuesForTests`, `__notifyContextChangeForTests`.

**Context Data Collected**:

- Current page path, URL, and path segments
- Search parameters from URL query strings
- Active datasources from Grafana API
- Dashboard information including UID, title, tags, and folder
- Datasource type from EchoSrv events (new datasource, datasource picker, query execution)
- Visualization type from EchoSrv panel picker events
- User role and hashed user identifiers for Cloud users
- Grafana version, platform (Cloud vs OSS), theme, and language/locale

## Main Hook

### `useContextPanel()`

**Location**: `src/context-engine/context.hook.ts`

**Purpose**: React hook providing context state management, debouncing, and action handlers for UI components

**Key Features**:

- Monitors URL location changes via browser events and Grafana LocationService
- Subscribes to EchoSrv-triggered context changes, refreshing only when the detected datasource or visualization type changes
- Centralizes debouncing using TimeoutManager to prevent competing refresh mechanisms
- Separates context data loading from recommendation fetching for better performance
- Manages recommendation expansion state and error handling
- Provides action handlers for opening learning paths and docs pages
- Refreshes recommendations when interactive progress is cleared
- Skips the recommendations fetch when a refreshed context leaves `RECOMMENDATION_CONTEXT_FIELDS` (`recommendation-inputs.ts`) and the plugin config unchanged; progress clears, auto-open enrollment, `refreshContext()` and error results still refetch
- Ignores context and recommendation responses superseded by a newer request, and keeps the current list on screen until its replacement arrives

**Return Shape**:

- `contextData` - Current context data (path, tags, datasources, dashboard info, etc.)
- `isLoadingRecommendations` - Whether recommendations are being fetched, or have not been fetched yet
- `refreshContext()` - Manually trigger a context refresh
- `refreshRecommendations()` - Manually trigger a recommendations refresh
- `openLearningJourney(url, title)` - Open a learning path in the panel
- `openDocsPage(url, title)` - Open a docs page in the panel
- `toggleSummaryExpansion(url)` - Toggle recommendation summary expansion
- `navigateToPath(path)` - Navigate to a Grafana path

**Backward-compatible Hooks**:

The module also exports two backward-compatible hooks for consumers that only need a subset of the context panel state:

- `useContextData()` - Returns `contextData` only
- `useRecommendations()` - Returns recommendations, loading state, and error state

## Context Detection

The engine detects context through multiple sources:

1. **Location Service** - Monitors URL changes via browser popstate events and Grafana's LocationService history listener. Tracks a location key of the pathname plus the `editPanel`, `editview`, `firstPanel` and `id` query parameters (`contextLocationKey` in `src/lib/context-location.ts`), so entering panel edit on the same dashboard counts as navigation.

2. **EchoSrv Events** - Listens to Grafana analytics events for real-time user interactions:
   - `grafana_ds_add_datasource_clicked` - New datasource configuration
   - `grafana_ds_test_datasource_clicked` - Datasource testing (workaround for edit detection)
   - `dashboards_dspicker_clicked` - Dashboard datasource selection
   - `dashboards_panel_plugin_picker_clicked` - Visualization type selection
   - `data-request` (meta-analytics) - Active query execution in Explore or dashboards. Requests from Grafana's built-in `datasource` type (annotations, `-- Grafana --`, mixed) still notify listeners but don't change the detected datasource.

3. **Backend APIs** - Fetches structured data from Grafana REST APIs:
   - `/api/datasources` - All configured datasources with types and metadata (through `fetchDataSources()`)
   - `/api/dashboards/uid/{uid}` - Dashboard metadata including title, tags, and folder

## Tag Generation

Context tags are semantic identifiers generated from user context to match relevant documentation:

- **Entity-Action tags** - Extracted from URL paths (e.g., `dashboard:edit`, `datasource:create`, `explore:view`). The dashboards listing at `/dashboards` maps to the `dashboard` entity and sends `dashboard:view`
- **Selected datasource tags** - From EchoSrv events (e.g., `selected-datasource:prometheus`, `selected-datasource:loki`)
- **Panel type tags** - Only when creating/editing visualizations (e.g., `panel-type:timeseries`, `panel-type:gauge`)
- **Connection type tags** - From add-new-connection URLs (e.g., `connection-type:clickhouse`)
- **Datasource type tags** - From connections and datasources pages (e.g., `datasource-type:prometheus`)
- **Dashboard tags** - From dashboard metadata (e.g., `dashboard-tag:monitoring`)
- **UI state tags** - From query parameters (e.g., `ui:tabbed`, `ui:fullscreen`, `ui:kiosk`)

Tags are sent to the external recommendation service as part of the context payload for semantic matching.

## Recommendation Flow

The recommendation system follows a three-tier approach with automatic fallback:

### Tier 1: External Recommendation Service

1. **Context Collection** - Fetch current Grafana state via `getContextData()`
2. **Tag Generation** - Create semantic tags from URL, events, and API data
3. **Security Validation** - Validate recommender service URL against domain allowlist
4. **User Privacy** - Hash user identifiers and email for Cloud users (OSS users use generic identifiers)
5. **API Request** - POST context payload to external recommender service with 5-second timeout
6. **XSS Protection** - Sanitize recommendations using explicit allowlist to prevent prototype pollution
7. **Completion Processing** - Fetch metadata and completion percentages for learning paths and interactive guides. Uses type-specific storage: learning paths read from `journeyCompletionStorage` (via `getJourneyCompletionPercentageAsync`), interactives read from `interactiveCompletionStorage`. Bundled interactives (URLs starting with `bundled:`) are skipped here and handled by `buildBundledInteractiveRecommendations` instead.
8. **Filtering** - Remove low-confidence recommendations (below 0.5 threshold)
9. **Ranking** - Order with `rankRecommendations`; see [Contextual ordering](#contextual-ordering)

### Tier 2: Bundled Interactives (on external service failure)

1. **Load Index** - Read `bundled-interactives/index.json` for available guides
2. **URL Matching** - Filter interactives by current URL path and platform (Cloud/OSS)
3. **Completion Tracking** - Include user progress from local storage

### Tier 3: Static Links (fallback when recommender is disabled)

1. **Load Rules** - Dynamically require all JSON files from `bundled-interactives/static-links/`
2. **URL Prefix Matching** - Match current path against rule URL prefixes
3. **Platform Filtering** - Filter by target platform (Cloud/OSS)
4. **Top-Level Only** - Exclude tag-based rules (only navigation-level recommendations)

## Spotlight pop-out

A page spotlight is a team-curated group of guides pinned to exact Grafana pages. Teams author it in `spotlight/<team>.json` in `interactive-tutorials`, the recommender returns it in the `featured` list of `/api/v1/recommend` with a `groupTitle`, and the sidebar hub renders it through `FeaturedGuides`.

A spotlight with `popOut: true` also opens the sidebar by itself. The closed sidebar never calls `/api/v1/recommend`, so `startSpotlightPopOut` (`src/utils/spotlight-pop-out.ts`, started from `module.tsx` with the config-driven auto-open) reads the anonymous `GET /api/v1/spotlights/pop-outs` index instead. The request carries no context or identity, uses the same URL allowlist and terms gate as recommendations, and is refreshed at most every 15 minutes on navigation.

On a matching page it opens the sidebar on the recommendations hub when all of these hold: the user is signed in, no Pathfinder surface or other extension sidebar is open, the tab is visible, and no kiosk or deep link is active (`canPopOutSidebar`, shared with the auto-open guide experiment). Analytics are described in [TELEMETRY.md](../TELEMETRY.md#spotlight-pop-outs).

**Cohort spotlights.** A spotlight with `cohorts` is shown only to members of at least one listed cohort, and the recommender makes that decision in both places. Cohort names and a user's memberships never reach the browser.

- **Guides:** `/api/v1/recommend` already carries the hashed email, and returns the spotlight's featured guides only for a member. The plugin needs no change for this; a non-member simply gets the page's ordinary recommendations.
- **Pop-out:** the index lists the spotlight under `cohortPopOuts`, apart from `popOuts`, so a plugin version without cohort support ignores it instead of opening for everyone. On such a page that this browser has not seen and where the sidebar could open, the plugin sends `POST /api/v1/spotlights/pop-outs/check` with the same email hash and the spotlight id, and opens only on `{"open": true}`. The decision is kept per spotlight version for the page load. It fails closed: a disabled check (404), an error or a malformed answer mean no pop-out. Only a failed check backs off, for 30 seconds and only for that spotlight version, then retries on a later navigation; a yes or no for one spotlight never delays the check for another.

On OSS the hashed identity is a shared placeholder, as it is for `/api/v1/recommend`, so cohort spotlights do not show there unless that placeholder is in a cohort.

**Storage and reset.** Each browser stores the last version it popped out under `StorageKeys.SPOTLIGHT_POP_OUT_SEEN_PREFIX` + `{hostname}:{spotlight primary path}` in localStorage. This is separate from the auto-open guide experiment markers, so neither reset touches the other. The sidebar pops out again only when the published `popOutVersion` is higher than the stored one:

- **Everyone:** increase `popOutVersion` in the team file. It takes effect after CDN publication and the next recommender reload (every 20 minutes in the deployed service). A browser that already read the index then waits out its own caches: the response is HTTP-cacheable for five minutes, and a page that stays open re-reads it at most every 15 minutes.
- **One browser (QA):** run `__pathfinderExperiment.clearSpotlightPopOutMarkers()` and reload.

The marker is written only once the sidebar reports that it mounted (the `pathfinder-sidebar-mounted` event, within 10 seconds, still on the spotlight's page). A visit where it could not pop out (already open, kiosk, hidden tab) or where the open failed does not use it up, and the next navigation tries again. If an auto-open guide experiment opens the sidebar on the same visit, the pop-out waits for a later visit.

## Completion history in recommend requests

Each `POST {recommenderServiceUrl}/api/v1/recommend` may carry an optional `completions` object built from the plugin backend's `GET /completion-records/my`.

- **Absent means unknown.** The key is omitted when the flag is off, the feature is unavailable, the load fails or times out, or the projection fails validation. The request is then byte-identical to one without this feature.
- **Present with `items: []` means a known user with no history.**
- **Flag.** `pathfinder.recommend-completions` (default off) gates the feature and is evaluated on every request. Off makes no `/my` request. It stays off until consent and notice coverage is settled. See [Feature flags](../FEATURE_FLAGS.md#pathfinderrecommend-completions).
- **Budget.** The `/my` load starts right after the recommender URL is validated, so it overlaps the identity hashing and `getHashedSource`, and the request waits at most 500 ms for it. The load is not aborted at the budget: it finishes in the background and fills a per-tab cache for the next request. A cold `/my` triggers a full-namespace listing on the backend and often takes longer than 500 ms.
- **Cache.** 60 seconds per tab, successful results only (`available: false` is remembered separately, see below), single-flight, cleared when a completion is published. Partial-attempt writes do not publish, so in-progress percentages can lag by up to 60 seconds.
- **Availability** comes from the `capability.available` field embedded in the `/my` response, not from a separate capability call. An `available: false` answer is structural, so it is remembered for the session (a reload or a published completion re-probes) and reported as outcome `unavailable`. Failed, timed-out and invalid loads are not remembered and retry on the next request.
- **Telemetry.** The wait is reported as `recommend_completions_wait_ms`, and `recommender_ms` excludes it. The outcome event and the wait measurement are emitted only when the recommend payload is built, so a request that fails earlier (for example identity hashing throwing) emits neither. See [Telemetry](../TELEMETRY.md).

Implementation: `src/context-engine/recommend-completions-attachment.ts`, `src/completion-records/completion-read-client.ts`, `src/completion-records/recommend-completions.ts`.

### What is sent and what is not

| Sent                                                                                               | Why                                                                                                                                                                        |
| -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Guide identity: `guide_source`, `guide_id`                                                         | What the user did                                                                                                                                                          |
| Progress: `percent`, `method`, `count`, `duration_seconds`                                         | Distinguishes done, restarted and abandoned                                                                                                                                |
| Timing: `completed_at`, `started_at`, `recorded_at`, and `as_of` (backend snapshot, not the clock) | Recency; compared with `Date.parse`, never rewritten. `recorded_at` is the latest write for the guide, so superseded attempts hidden from the in-progress list still count |

| Not sent                                                                 | Why                                                                                                                                                                            |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `userId`, `userLogin`, `userDisplayName`, `metadata.name`                | Identity. The request already carries the hashed `user_id`.                                                                                                                    |
| `orgId`, `stackNamespace`                                                | Customer identifiers                                                                                                                                                           |
| `platform`, `schemaVersion`                                              | Redundant                                                                                                                                                                      |
| `guide_title`, `guide_category`, `path_id`                               | The recommender resolves public ids against its own catalogue, and the stored values can name a private guide or path. Adding them later is additive; removing them bumps `v`. |
| Any guide whose stored `guideSource` is not public, local bundled guides | Private content. Only `bundled`, `interactive-tutorials` and `online-cdn` pass; `online-cdn` is sent as `interactive-tutorials`. `wysiwyg-preview` and `e2e-test` are dropped. |

Items are built field by field with no object spread from backend rows, so a new backend field cannot leak. At most 250 items are sent, newest `recorded_at` first; `truncated` says whether any were dropped.

**Known residual risk.** The filter uses the stored `guideSource` only. `sourceConfirmed` is analytics-only and never stored, and the write path stores an unresolved source as `interactive-tutorials`, so a private guide whose source was unresolved at write time is sent. A milestone recorded with no repository is stored as `bundled` (`resolveMilestoneCompletionIdentity`) and passes the filter too, as does a tenant custom guide whose id collides with a bundled guide. Such a row is identified only by its `guide_source` and `guide_id`; no title or path is sent. The fix is to stamp `guideSource` at write time, which is out of scope here. Dropping ids found in the tenant's custom-guide catalogue would mitigate the collision case.

### Wire contract and versioning

The golden `src/completion-records/testdata/recommend-completions.v1.golden.json` is the producer-owned contract with grafana-recommender, generated from `my-completions.input.json` by the projection. Regenerate with `UPDATE_GOLDENS=1 npx jest src/completion-records/recommend-completions.golden.test.ts --coverage=false`. Additive optional fields keep `v: 1`. A rename, removal or change of meaning bumps `v` and needs a grafana-recommender follow-up. The schema is `src/types/recommender-completions.schema.ts`.

## Timeout Management

The engine uses a centralized `TimeoutManager` (`src/utils/timeout-manager.ts`) to prevent competing debounce mechanisms:

**Location**: Hook-level debouncing in `useContextPanel()`

**Purpose**: Single source of truth for all timeout operations

**Key Features**:

- Debounces context refreshes to prevent rapid-fire API calls
- Cancels previous timeouts when new events arrive (true debouncing behavior)
- Uses configurable delays from `INTERACTIVE_CONFIG` constants
- Provides `setDebounced()` for operations requiring cancellation
- Provides `setTimeout()` for simple delays without interference
- Provides `setInterval()` / `clearInterval()` for managed intervals (prevents interval stacking; used by global-interaction-blocker for modal polling)
- Provides `isActive()` / `isIntervalActive()` / `getActiveKeys()` for debugging and state checks
- Manages cleanup on component unmount via `clearAll()`
- Accessible in React via the `useTimeoutManager()` hook

## Event Buffering

The service maintains an in-memory event buffer to preserve context across plugin lifecycle:

**Buffer Specifications**:

- Maximum 10 events stored
- 5-minute TTL for events
- Stores datasource type, visualization type, timestamp, and event source
- Event source strings: `'add'`, `'test'`, `'dashboard-picker'`, `'panel-picker'`, `'{source}-query'` (e.g., `'explore-query'`, `'dashboard-query'`)
- Automatically cleaned on buffer overflow

**Use Cases**:

- Plugin close/reopen scenarios - preserves last known datasource and visualization context
- Missed events during plugin downtime - recovers from recent events
- Initialization on plugin startup - calls `initializeFromRecentEvents()` to restore state

**Implementation**: Module-scoped state in `context-event-bus.ts` persists across React component lifecycles. The bus is a module-singleton — there is no per-instance state.

## Integration Points

The Context Engine integrates with multiple systems:

**Internal Dependencies**:

- **Learning-journey content bridge** (`lib/learning-journey-content-bridge.ts`) - Tier 1 injection seam for the `docs-retrieval` content functions this engine uses: `fetchContent` for content metadata, `getJourneyCompletionPercentageAsync` for learning path completion, `resolvePackageMilestones` / `resolvePackageNavLinks` / `derivePathSlug` for package content. The `docs-retrieval` barrel registers the implementation on load, so this engine never imports the sibling Tier 2 engine
- **Context Panel** (`components/docs-panel/context-panel.tsx`) - Primary UI consumer using `useContextPanel()` hook
- **Timeout Manager** (`utils/timeout-manager.ts`) - Centralized debouncing and timeout management
- **User Storage** (`lib/user-storage.ts`) - Stores interactive and learning path completion percentages
- **Hash Utility** (`lib/hash.util.ts`) - Hashes user identifiers for privacy
- **Security Utilities** (`security/`) - Text sanitization and URL parsing

**External Dependencies**:

- **Grafana Runtime** - LocationService for navigation, BackendSrv for API calls, EchoSrv for events, config for system info
- **Grafana Data** - Plugin context for configuration
- **External Recommendation Service** - Remote API at `recommender.grafana.com` for ML-powered recommendations

**Initialization**:

- `onPluginStart()` in `App.tsx` calls `initializeContextServices()` during plugin mount
- `initializeContextServices()` invokes the event bus's `initializeEchoLogging()` (registers the EchoSrv backend) and `initializeFromRecentEvents()` (replays buffered context)
- Registering the EchoSrv backend immediately ensures events are captured even when the plugin UI is closed

## Security Measures

The Context Engine implements multiple security layers:

**URL Validation**:

- HTTPS-only requirement for external recommender service (dev mode allows HTTP)
- Domain allowlist with exact hostname matching (no wildcards)
- URL parsing with safe fallbacks to prevent injection attacks

**XSS Protection**:

- Explicit allowlist for recommendation properties (blocks `__proto__`, `constructor`, dangerous properties)
- Text sanitization for display to prevent script injection
- No spread operators on external API responses to prevent prototype pollution

**Privacy Protection**:

- User identifiers and emails hashed with SHA-256 for Cloud users
- OSS users use generic identifiers (`oss-user`, `oss-user@example.com`)
- Source hostname hashing for Cloud instances (except public `play.grafana.org`)
- No sensitive data sent to external services

**Error Boundaries**:

- Graceful degradation when external service fails
- User-friendly error messages without exposing internal details
- Automatic fallback to bundled content maintains functionality

## Error Handling

The service implements a comprehensive error handling strategy:

**Error Types**:

- `unavailable` - Service timeout, CORS, or network failure
- `rate-limit` - HTTP 429 response when service is under strain
- `other` - Validation failures, parsing errors, or unexpected issues

**Error Response**:

- User-friendly messages displayed in UI
- Error state tracked in `lastExternalRecommenderError` with timestamp
- Automatic fallback to bundled interactives and static links
- Service continues retrying on next context change (no permanent failure state)

**Fallback Behavior**:

- External service failure → bundled interactives + static links
- Recommender disabled → bundled interactives + static links only
- Content fetch failure → empty recommendations with graceful error display

## Bundled Content System

The Context Engine includes offline-capable bundled content located in `src/bundled-interactives/`:

**Bundled Interactives** (`index.json`):

- JSON guide files containing interactive tutorials and walkthroughs
- Indexed by ID, title, summary, URL patterns, and target platform
- Support multiple URL patterns per interactive (array format)
- Platform filtering for Cloud-specific or OSS-specific content
- Matched by exact URL path comparison
- Accuracy score: 0.8 (high confidence for bundled content)

**Static Links** (`static-links/*.json`):

- Platform-specific documentation link collections organized by topic
- Rule-based matching using URL prefix patterns and platform targeting
- Support for logical operators (AND/OR) in match conditions
- Files organized by category: alerting, explore, administration, AI/ML, etc.
- Only top-level navigation rules used (tag-based rules filtered out)
- Accuracy score: 0.7 (good confidence for static fallbacks)

**Content Discovery**:

- Uses webpack `require.context` for dynamic file loading
- Deduplicates file paths to handle webpack finding same files with different paths
- Graceful error handling if files fail to load
- No external network requests required for bundled content

## Recommendation Scoring

Recommendations are filtered by accuracy and ordered by context:

**Accuracy Scores**:

- External API recommendations: Variable (0.0 to 1.0) based on semantic matching
- Bundled interactives: 0.8 (high confidence)
- Static links: 0.7 (good confidence)
- Confidence threshold: 0.5 (recommendations below this are filtered out)

**Ordering**: see [Contextual ordering](#contextual-ordering). Relevance evidence, completion and match accuracy decide order; content format (interactive, then learning path, then docs page) only breaks ties between otherwise equal candidates. Featured recommendations retain server order ahead of contextual matches in the sidebar hub.

**Filtering Rules**:

- Remove generic learning path index pages (both `/docs/learning-journeys` and `/docs/learning-paths` URL variants)
- Drop recommendations with accuracy ≤ 0.5
- Featured recommendations skip confidence filtering (trusted server curation)

## Configuration

Configuration is managed through plugin settings (`PathfinderPluginConfig`):

**Recommendation Service**:

- `recommenderServiceUrl` - External API endpoint (default: `https://recommender.grafana.com`)
- `acceptedTermsAndConditions` - Enable/disable external recommendations (default: enabled for Cloud, disabled for OSS)
- Security validation requires HTTPS and domain allowlist matching

**Network Timeouts**:

- `DEFAULT_RECOMMENDER_TIMEOUT` - 5 seconds for API requests (prevents hanging in air-gapped environments)
- Automatic fallback to bundled content on timeout or network errors

**Platform Detection**:

- Automatically detects Cloud vs OSS from Grafana build info
- Cloud users: real user identifiers hashed for privacy
- OSS users: generic identifiers (`oss-user`) to preserve privacy

## Key Files and Locations

**Core Implementation**:

- `src/context-engine/context.service.ts` - Orchestrator class with recommendation, tag generation, and context-data collection logic
- `src/lib/context-event-bus.ts` - Module-singleton owning EchoSrv subscription and inferred datasource/visualization state
- `src/lib/grafana-api.ts` - Datasource, plugin and dashboard reads shared by the Context Engine and the requirement checks
- `src/context-engine/context.hook.ts` - React hook for UI integration
- `src/context-engine/context.init.ts` - Plugin lifecycle initialization
- `src/lib/context-event-bus.test.ts` - Event bus unit tests
- `src/context-engine/context-security.test.ts` - Security test suite
- `src/context-engine/context.service.completion.test.ts` - Completion storage selection tests
- `src/context-engine/context.service.completions.test.ts` - Completion history on recommend requests tests
- `src/context-engine/context.service.completions-warm-cache.test.ts` - A `/my` load that outlives the budget warms the cache, with the real read client
- `src/completion-records/recommend-completions.test.ts`, `recommend-completions.golden.test.ts`, `completion-read-client.test.ts` - Projection, wire golden and read-client tests
- `src/types/context.types.ts` - TypeScript type definitions

**Bundled Content**:

- `src/bundled-interactives/index.json` - Interactive guides index
- `src/bundled-interactives/static-links/*.json` - Static documentation links
- `src/bundled-interactives/*.json` - Interactive guide content files

**Related Systems**:

- `src/utils/timeout-manager.ts` - Centralized debouncing and timeout management
- `src/lib/learning-journey-content-bridge.ts` - Tier 1 seam this engine calls for `docs-retrieval` content fetching
- `src/components/docs-panel/context-panel.tsx` - Primary UI consumer
- `src/constants.ts` - Configuration constants and security allowlists

## See Also

- `docs/developer/components/docs-panel/` - Context panel component documentation
- `docs/architecture.dot` - Overall system architecture
- `docs/developer/utils/README.md` - TimeoutManager and utility documentation
- `docs/developer/ASSISTANT_INTEGRATION.md` - Assistant integration using context data

## Contextual ordering

`src/lib/recommendation-ranking.ts` ranks current task, current area, environment,
then general recommendations. The optional v1 `relevance` response object carries
server-evaluated evidence from the strongest satisfied rule branch. The server
ranks before its result cap; client completion reordering applies only to returned
candidates. Older responses receive conservative literal-route evidence from
`matchedCriteria`, or general relevance if evidence is absent or partial.

Within a tier, known completed content follows unfinished or unknown content;
then task-signal count, matched literal URL-prefix length, environment-signal
count and match accuracy break ties. Among equally relevant peers, meaning the
same evidence tier, completion group, signal counts and match accuracy, `depends`
and `recommends` pull a prerequisite forward to sit immediately before the guide
that references it; edges inside a cycle are ignored. A follow-on guide with
higher match accuracy stays ahead of a less accurate prerequisite. This is ordering only: missing prerequisites, cycles and `suggests` do not
remove candidates. Stronger context and completion take precedence. Content
format, a starting location on the current page, editorial status and canonical
identity order otherwise-ready peers. Explicit suggestions and auto-open experiment placements
retain priority. Server-featured editorial picks (`editorialFeatured`) render in
the sidebar hub ahead of the contextual list, as do suggestions and experiment
placements. The first visible guide reports `hub_featured_card`; subsequent rows use
`hub_more_recommended` or `hub_other_docs` according to their visible section. Local matching retains its existing vocabulary
and rejects unsupported predicates; its route evidence does not expand eligibility.

Observed data-source and visualization selections expire after five minutes and
are scoped to pathname plus `editPanel`, `editview`, `firstPanel` and `id` query
parameters. An added data source also stays current on the edit page Grafana opens
for it. Repeated identical observations refresh freshness without refetching.
Panel edit-mode changes refresh context; unrelated time-range changes do not. An
inferred default visualization does not emit an observed `panel-type` signal.
Context and recommendation requests ignore stale results after navigation or
unmount, and every completed context refresh refetches recommendations so a
superseded request cannot leave the loading state behind. No additional analytics or query content is collected.

`src/lib/testdata/relevance.v1.json` is shared with the recommender's
`internal/recommender/testdata/relevance.v1.json`; update both copies together.
