/**
 * Storage Keys Constants
 *
 * This module contains the localStorage/sessionStorage key constants used by the plugin.
 * It's separated from user-storage.ts to allow importing keys without browser dependencies
 * (e.g., in Playwright E2E tests that need to inject localStorage values).
 *
 * The main user-storage.ts re-exports these keys for backward compatibility.
 */

export const StorageKeys = {
  SETTINGS_ABSENT_PREFIX: 'grafana-pathfinder-settings-absent-v1:',
  SETTINGS_GENERATION_PREFIX: 'grafana-pathfinder-settings-generation-v1:',
  HELP_BUTTON_ATTENTION_DISMISSED_PREFIX: 'pathfinder-help-button-nudge-v1:dismissed:',
  HELP_BUTTON_COHORT_STATE_PREFIX: 'pathfinder-cohort-help-button-nudge-v1:state:',
  JOURNEY_COMPLETION: 'grafana-pathfinder-app-journey-completion',
  // Grafana Learn journeys whose durable journey record was written; a progress percentage cannot stand in for it.
  LEARN_JOURNEY_RECORDED: 'grafana-pathfinder-app-learn-journey-recorded',
  LEARN_JOURNEY_RESETS: 'grafana-pathfinder-app-learn-journey-resets', // Reset tokens for the record above
  INTERACTIVE_COMPLETION: 'grafana-pathfinder-app-interactive-completion', // Stores completion percentage by contentKey
  INTERACTIVE_COMPLETION_RESETS: 'grafana-pathfinder-app-interactive-completion-resets', // Reset tokens for the percentages above
  TABS: 'grafana-pathfinder-app-tabs',
  ACTIVE_TAB: 'grafana-pathfinder-app-active-tab',
  GUIDE_ACTION_USED_PREFIX: 'grafana-pathfinder-app-guide-action-used:',
  CUSTOM_GUIDES_COLLAPSED: 'pathfinder-custom-guides-collapsed',
  INTERACTIVE_SKIPPED_STEPS_PREFIX: 'grafana-pathfinder-app-interactive-skipped-steps-',
  INTERACTIVE_STEPS_PREFIX: 'grafana-pathfinder-app-interactive-steps-', // Dynamic: see buildVersionedSectionStorageKey
  // Superseded per-content marker. Nothing reads it; kept so the discard sweep can recognise and remove it.
  CONTENT_PROGRESS_V2_PREFIX: 'grafana-pathfinder-app-content-progress-v2:',
  WYSIWYG_PREVIEW: 'grafana-pathfinder-app-wysiwyg-preview', // HTML content for editor persistence
  WYSIWYG_PREVIEW_JSON: 'grafana-pathfinder-app-wysiwyg-preview-json', // JSON content for test preview
  E2E_TEST_GUIDE: 'grafana-pathfinder-app-e2e-test-guide', // JSON content for E2E test runner
  SECTION_COLLAPSE_PREFIX: 'grafana-pathfinder-app-section-collapse-', // Dynamic: see buildVersionedSectionStorageKey
  SECTION_ACKNOWLEDGED_PREFIX: 'grafana-pathfinder-app-section-acknowledged-', // Dynamic: see buildVersionedSectionStorageKey (issue #842 gate)
  SECTION_DONE_PREFIX: 'grafana-pathfinder-app-section-done-', // Dynamic: see buildVersionedSectionStorageKey (mount-free `section-completed:` check)
  GUIDE_COMPLETION_MARK_PREFIX: 'grafana-pathfinder-app-guide-complete-mark-', // Dynamic: see buildVersionedContentStorageKey (`mark-guide-complete` evidence; keyed by content key alone)
  // Dynamic: see buildVersionedContentStorageKey, keyed by the recorder's own
  // `kind:guideSource:guideId` dedupe string (not a content key). Durable
  // half of completion-recorder.ts's exactly-once guard; survives a reload.
  COMPLETION_EMITTED_PREFIX: 'grafana-pathfinder-app-completion-emitted-',
  // Dynamic: see buildVersionedContentStorageKey, keyed by `guideSource:guideId`.
  // Device-local guide attempt (completion-records/guide-attempts.ts); never synced.
  GUIDE_ATTEMPT_PREFIX: 'grafana-pathfinder-app-guide-attempt-',
  COMPLETION_REPORTED_PREFIX: 'grafana-pathfinder-app-completion-reported-',
  // Full screen mode persistence (for page refreshes during recording)
  FULLSCREEN_MODE_STATE: 'grafana-pathfinder-app-fullscreen-mode-state',
  FULLSCREEN_BUNDLED_STEPS: 'grafana-pathfinder-app-fullscreen-bundled-steps',
  FULLSCREEN_BUNDLING_ACTION: 'grafana-pathfinder-app-fullscreen-bundling-action',
  FULLSCREEN_SECTION_INFO: 'grafana-pathfinder-app-fullscreen-section-info',
  // Learning journey milestone completion (per-milestone tracking for URL-based paths)
  MILESTONE_COMPLETION: 'grafana-pathfinder-app-milestone-completion',
  // Learning paths and badges progress
  LEARNING_PROGRESS: 'grafana-pathfinder-app-learning-progress',
  COMPLETION_WRITE_QUEUE_PREFIX: 'grafana-pathfinder-app-completion-write-queue-v2:',
  ACHIEVEMENT_EVENT_QUEUE_PREFIX: 'grafana-pathfinder-app-achievement-event-queue-v1:',
  // Dynamic: `{owner}:{achievementId}:{tierId}`, or `{owner}:{achievementId}:progress:{units}`. Marks an announcement already displayed in some tab.
  ACHIEVEMENT_ANNOUNCED_PREFIX: 'grafana-pathfinder-app-achievement-announced-v1:',
  // Dynamic: `{owner}`. Echo sources from the last `/definitions` answer, subscribed at the next load.
  ACHIEVEMENT_SOURCES_PREFIX: 'grafana-pathfinder-app-achievement-sources-v1:',
  // Guide responses from input blocks (user-entered values for variables)
  GUIDE_RESPONSES: 'grafana-pathfinder-app-guide-responses',
  // Persistent dedup for experiment exposure events. Used with `{hostname}:{flagKey}:{variant}`
  // suffix so the analytics event fires at most once per arm assignment per browser. Variant
  // reassignment (e.g. control → treatment) yields a new key and re-fires, which is what
  // downstream A/B tools expect.
  EXPERIMENT_EXPOSURE_REPORTED_PREFIX: 'grafana-pathfinder-experiment-exposure-reported-',
  // Auto-open guide experiment markers (used with `{hostname}:{guide}` suffix). LocalStorage,
  // not session — each guide is offered once per browser, in every arm.
  AUTO_OPEN_GUIDE_SHOWN_PREFIX: 'grafana-pathfinder-auto-open-guide-shown-',
  // The auto-open guide visit already offered in this tab (sessionStorage, hostname suffix), so a
  // reload on the same matched pages does not offer an overlapping experience.
  AUTO_OPEN_GUIDE_VISIT_PREFIX: 'grafana-pathfinder-auto-open-guide-visit-',
  // Spotlight pop-out markers (localStorage, `{hostname}:{spotlight id}` suffix). Holds the last
  // popOutVersion this browser popped out for, so a higher published version re-opens the sidebar.
  SPOTLIGHT_POP_OUT_SEEN_PREFIX: 'grafana-pathfinder-spotlight-pop-out-seen-',
  // Interactive-learning banner dismissal (used with a hostname suffix). Hostname-scoped
  // to match the other experiment markers, so one reset sweep clears them together.
  INTERACTIVE_LEARNING_BANNER_DISMISSED_PREFIX: 'grafana-pathfinder-interactive-learning-banner-dismissed-',
  // This user's opt-in to developer surfaces (localStorage). Per-user, so it
  // replaces the old org-wide `devModeUserIds` array in plugin jsonData. Still
  // gated by the tenant-level `devMode`: both must be true.
  DEV_MODE_OPT_IN: 'grafana-pathfinder-app-dev-mode-opt-in',
  // External app suggestions for the featured zone (sessionStorage)
  SUGGESTIONS: 'grafana-pathfinder-app-suggestions',
  // Recommended list scroll position, restored on return from a guide (sessionStorage)
  RECOMMENDATIONS_SCROLL_POSITION: 'grafana-pathfinder-app-recommendations-scroll-position',
  // Recent What's New feed entries fetched this tab session (sessionStorage)
  WHATS_NEW_FEED_CACHE: 'grafana-pathfinder-app-whats-new-feed-v1',
  // Seen and dismissed What's New entries by guid (localStorage, `getUserScope()` suffix)
  WHATS_NEW_STATE_PREFIX: 'grafana-pathfinder-app-whats-new-state-v1:',
  // Floating panel mode preference (sidebar vs floating)
  PANEL_MODE: 'grafana-pathfinder-app-panel-mode',
  // Per-user guide language: `follow-grafana` or a BCP 47 tag. Grafana user storage only, never localStorage.
  GUIDE_LANGUAGE: 'grafana-pathfinder-app-guide-language',
  // Floating panel position and size
  FLOATING_PANEL_GEOMETRY: 'grafana-pathfinder-app-floating-panel-geometry',

  // ==========================================================================
  // Block editor (centralized here from block-editor/constants.ts and the
  // block-editor UI components, which re-export / reference these values).
  // ==========================================================================
  BLOCK_EDITOR_STATE: 'pathfinder-block-editor-state',
  BLOCK_EDITOR_RECORDING_STATE: 'pathfinder-block-editor-recording-state',
  BLOCK_EDITOR_RECORDING_REVIEW: 'pathfinder-block-editor-recording-review',
  BLOCK_EDITOR_BACKEND_TRACKING: 'pathfinder-block-editor-backend-tracking',
  BLOCK_EDITOR_HEALTH_PANEL_OPEN: 'pathfinder.blockEditor.healthPanel.open',
  BLOCK_EDITOR_CONDITION_RAW_MODE: 'pathfinder.blockEditor.conditionField.rawMode',

  // ==========================================================================
  // Coda terminal (centralized from integrations/coda/terminal-storage.ts).
  // is-open / height are localStorage; the rest are sessionStorage.
  // ==========================================================================
  CODA_TERMINAL_IS_OPEN: 'pathfinder-coda-terminal-is-open',
  CODA_TERMINAL_HEIGHT: 'pathfinder-coda-terminal-height',
  CODA_TERMINAL_WAS_CONNECTED: 'pathfinder-coda-terminal-was-connected',
  CODA_TERMINAL_SCROLLBACK: 'pathfinder-coda-terminal-scrollback',
  CODA_TERMINAL_LAST_VM_OPTS: 'pathfinder-coda-terminal-last-vm-opts',

  // ==========================================================================
  // Assistant customization. Dynamic key: `{PREFIX}{contentKey}-{assistantId}`.
  // Use `buildAssistantStorageKey()` rather than concatenating inline.
  // ==========================================================================
  ASSISTANT_CUSTOMIZATION_PREFIX: 'pathfinder-assistant-',

  // ==========================================================================
  // Devtools (dev-only panels: PR tester, URL tester, debug panel expansion).
  // ==========================================================================
  DEVTOOLS_PR_TESTER_URL: 'pathfinder-pr-tester-url',
  DEVTOOLS_PR_TESTER_SELECTED_FILE: 'pathfinder-pr-tester-selected',
  DEVTOOLS_PR_TESTER_SELECTED_PATH: 'pathfinder-pr-tester-selected-path',
  DEVTOOLS_PR_TESTER_MODE: 'pathfinder-pr-tester-mode',
  DEVTOOLS_PR_TESTER_FETCHED_FILES: 'pathfinder-pr-tester-files',
  DEVTOOLS_PR_TESTER_FETCHED_URL: 'pathfinder-pr-tester-fetched-url',
  DEVTOOLS_PR_TESTER_FETCH_ID: 'pathfinder-pr-tester-fetch-id',
  DEVTOOLS_URL_TESTER_URL: 'pathfinder-url-tester-url',
  DEVTOOLS_PR_TESTER_EXPANDED: 'pathfinder-devtools-pr-tester-expanded',
  DEVTOOLS_URL_TESTER_EXPANDED: 'pathfinder-devtools-url-tester-expanded',
} as const;

export type StorageKeyName = keyof typeof StorageKeys;
export type StorageKeyValue = (typeof StorageKeys)[StorageKeyName];

/**
 * Builds the dynamic localStorage key used to persist a user's assistant-block
 * customization. Centralized so the key shape lives in exactly one place.
 */
export function buildAssistantStorageKey(contentKey: string, assistantId: string): string {
  return `${StorageKeys.ASSISTANT_CUSTOMIZATION_PREFIX}${contentKey}-${assistantId}`;
}

/**
 * The four per-section progress namespaces, in the order every sweep and
 * adoption pass walks them. Grouped here so a caller cannot handle three
 * of them and silently miss the fourth.
 */
export const PROGRESS_SECTION_PREFIXES = [
  StorageKeys.INTERACTIVE_SKIPPED_STEPS_PREFIX,
  StorageKeys.INTERACTIVE_STEPS_PREFIX,
  StorageKeys.SECTION_COLLAPSE_PREFIX,
  StorageKeys.SECTION_ACKNOWLEDGED_PREFIX,
  StorageKeys.SECTION_DONE_PREFIX,
] as const;

/**
 * Companion-key suffix written by the hybrid storage backend to carry a
 * write/delete timestamp. Exported so key scans can skip these without
 * re-declaring the literal.
 */
export const HYBRID_TIMESTAMP_SUFFIX = '__timestamp';

/**
 * Builds the collision-safe section key: `{prefix}{len}:{contentKey}:{sectionId}`.
 *
 * The character count in front of the content key is what makes the shape
 * unambiguous — a reader counts to the end of the content key instead of
 * searching for a separator that also occurs inside it.
 */
export function buildVersionedSectionStorageKey(prefix: string, contentKey: string, sectionId: string): string {
  return `${prefix}${contentKey.length}:${contentKey}:${sectionId}`;
}

/**
 * Builds the collision-safe per-content key: `{prefix}{len}:{contentKey}`.
 * Used by the E2E runner to address a whole content key's records.
 */
export function buildVersionedContentStorageKey(prefix: string, contentKey: string): string {
  return `${prefix}${contentKey.length}:${contentKey}`;
}

/**
 * Builds the superseded, boundary-free section key:
 * `{prefix}{contentKey}-{sectionId}`.
 *
 * Nothing reads or writes this shape. It exists so the discard sweep's tests
 * can create the records being removed without restating the shape inline.
 */
export function buildDiscardedSectionStorageKey(prefix: string, contentKey: string, sectionId: string): string {
  return `${prefix}${contentKey}-${sectionId}`;
}

export interface ParsedVersionedStorageKey {
  contentKey: string;
  /** Section id for a section key; `''` for a per-content key. */
  sectionId: string;
}

/**
 * Inverse of {@link buildVersionedSectionStorageKey} and
 * {@link buildVersionedContentStorageKey}. Returns `null` for anything that
 * is not a well-formed versioned key under `prefix` — which includes keys in
 * the superseded shape and the hybrid backend's timestamp companions.
 */
export function parseVersionedStorageKey(prefix: string, key: string): ParsedVersionedStorageKey | null {
  if (!key.startsWith(prefix)) {
    return null;
  }
  const rest = key.slice(prefix.length);
  const separator = rest.indexOf(':');
  if (separator < 1) {
    return null;
  }
  const declaredLength = Number(rest.slice(0, separator));
  if (!Number.isSafeInteger(declaredLength) || declaredLength < 1) {
    return null;
  }
  const contentKeyStart = separator + 1;
  const contentKeyEnd = contentKeyStart + declaredLength;
  const contentKey = rest.slice(contentKeyStart, contentKeyEnd);
  if (contentKey.length !== declaredLength) {
    return null;
  }
  const remainder = rest.slice(contentKeyEnd);
  if (remainder === '') {
    return { contentKey, sectionId: '' };
  }
  if (!remainder.startsWith(':')) {
    return null;
  }
  return { contentKey, sectionId: remainder.slice(1) };
}
