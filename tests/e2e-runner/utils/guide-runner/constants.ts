/**
 * Guide Test Runner Constants
 *
 * Configuration constants for the guide test runner utilities.
 * Includes timing constants, selector patterns, and error classification patterns.
 *
 * @see docs/developer/E2E_TESTING.md#timing-and-timeouts
 */

// ============================================
// DOM Selectors
// ============================================

export const CURRENT_STEP_SELECTOR = '[data-test-step-kind][data-test-step-id]';

/**
 * Older deployed plugins do not expose the tracked-root contract.
 * The completed badge shares the step test ID prefix, so this fallback excludes it.
 */
export const LEGACY_STEP_SELECTOR =
  '[data-testid^="interactive-step-"]:not([data-testid^="interactive-step-completed-"])';
export const STEP_ROOT_SELECTOR = `${CURRENT_STEP_SELECTOR}, ${LEGACY_STEP_SELECTOR}`;

/**
 * Prefix to strip from data-testid to get the step ID.
 */
export const STEP_TESTID_PREFIX = 'interactive-step-';

/**
 * Selector pattern for interactive sections (parent containers of steps).
 */
export const SECTION_SELECTOR = '[data-testid^="interactive-section-"]';

// ============================================
// Timing Constants (L3-3C)
// ============================================

/**
 * Default timeout for waiting for step completion.
 * Per design doc: 30 seconds as a generous default.
 */
export const DEFAULT_STEP_TIMEOUT_MS = 30000;
export const GUIDE_SETUP_TIMEOUT_MS = 60000;
export const GUIDE_INITIAL_TIMEOUT_MS = 140000;
export const STEP_OVERHEAD_TIMEOUT_MS = 20000;
export const STEP_DEADLINE_CLEANUP_GRACE_MS = 5000;

/**
 * Additional timeout per internal action for multisteps.
 * Per design doc: 30s base + 5s per action.
 */
export const TIMEOUT_PER_MULTISTEP_ACTION_MS = 5000;

/**
 * Additional timeout per guided substep (Phase 3).
 * Guided steps run a substep loop; the driver scales this by its action count.
 */
export const TIMEOUT_PER_GUIDED_SUBSTEP_MS = 30000;

/**
 * Timeout for comment box to become visible during guided execution.
 */
export const GUIDED_COMMENT_BOX_VISIBLE_TIMEOUT_MS = 5000;

/**
 * Timeout for resolving the target element from data-test-reftarget during a substep.
 */
export const GUIDED_TARGET_RESOLUTION_TIMEOUT_MS = 10000;

/**
 * Polling interval when waiting for substep index to advance or step to complete.
 */
export const GUIDED_SUBSTEP_ADVANCE_POLL_MS = 400;

/**
 * Short delay between substeps to allow UI to settle.
 */
export const GUIDED_BETWEEN_SUBSTEP_DELAY_MS = 300;

/**
 * Delay after formfill to allow debounce/validation to run (Phase 4.1).
 */
export const GUIDED_FORMFILL_DEBOUNCE_MS = 500;

/**
 * Timeout when waiting for step's data-test-form-state="valid" after formfill (Phase 4.1).
 */
export const GUIDED_FORMFILL_VALID_TIMEOUT_MS = 5000;

/**
 * Timeout to consider form invalid before retry or fail (Phase 4.1).
 */
export const GUIDED_FORMFILL_INVALID_PERSIST_MS = 3000;

/**
 * Minimal dwell after hover before waiting for substep advance (Phase 4.2).
 */
export const GUIDED_HOVER_DWELL_MS = 500;

/**
 * Fraction of per-substep timeout after which we try Skip button if present (Phase 4.3). 0.8 = 80%.
 */
export const GUIDED_SKIP_AFTER_TIMEOUT_FRACTION = 0.8;

/**
 * Timeout for a guided action's page-load wait after a detected reload/navigation
 * (URL change or a `framenavigated` event). Bounded so a stuck reload fails fast
 * instead of hanging the whole step.
 */
export const GUIDED_RELOAD_LOAD_TIMEOUT_MS = 15000;

/**
 * Timeout for waiting for "Do it" button to become enabled.
 * Sequential dependencies (isEligibleForChecking) may disable buttons.
 */
export const BUTTON_ENABLE_TIMEOUT_MS = 10000;

/**
 * Timeout for waiting for "Do it" button to appear.
 * Longer than enable timeout since it needs to wait for
 * previous step completion in sequential sections.
 */
export const BUTTON_APPEAR_TIMEOUT_MS = 15000;

/**
 * Delay after scrolling to allow animations to settle.
 * Per design doc: 300ms for scroll animation.
 */
export const SCROLL_SETTLE_DELAY_MS = 300;

/**
 * Delay after clicking "Do it" before checking completion.
 * Allows the reactive system to settle (debounced rechecks: 500ms context, 1200ms DOM).
 */
export const POST_CLICK_SETTLE_DELAY_MS = 500;

/**
 * Timeout for scrolling a step into view.
 * Kept short: a step that is completing or detaching around this point in
 * execution should not block the whole run on an unbounded scroll wait.
 */
export const SCROLL_INTO_VIEW_TIMEOUT_MS = 5000;

/**
 * Timeout for the late-completion/detachment attribute read performed
 * immediately before scrolling a step into view. Kept short so a step that
 * detaches mid-read can't stall on an otherwise-unbounded locator read.
 */
export const LATE_COMPLETION_CHECK_TIMEOUT_MS = 2000;

/**
 * Polling interval for checking completion during wait.
 * Used for detecting objective-based auto-completion.
 */
export const COMPLETION_POLL_INTERVAL_MS = 250;

// ============================================
// Session Validation Constants (L3-3D)
// ============================================

/**
 * Default number of steps between session validation checks.
 * Per design doc: validate session every 5 steps to detect expiry before cryptic failures.
 */
export const DEFAULT_SESSION_CHECK_INTERVAL = 5;

/**
 * Timeout for session validation API call.
 * Should be short since this is a lightweight check.
 */
export const SESSION_VALIDATION_TIMEOUT_MS = 5000;

// ============================================
// Requirements Detection Constants (L3-4A)
// ============================================

/**
 * Timeout for waiting for requirements checking to complete.
 * Requirements checking involves async operations (API calls, DOM checks).
 */
export const REQUIREMENTS_CHECK_TIMEOUT_MS = 10000;

/**
 * Polling interval for checking if requirements are still being checked.
 */
export const REQUIREMENTS_POLL_INTERVAL_MS = 200;

/**
 * Maximum time to poll for a settled requirements state before treating
 * an unmet read (with or without a Fix button) as genuinely terminal,
 * rather than a transient DOM state.
 *
 * The plugin's requirement check can be mid-transition right after the
 * initial check or right after a Fix button click: a step can read as
 * unmet even though it settles to met (or to showing a Fix button)
 * moments later.
 */
export const REQUIREMENTS_SETTLE_TIMEOUT_MS = 1000;

// ============================================
// Fix Button Execution Constants (L3-4B)
// ============================================

/**
 * Timeout for individual fix button operation.
 * Per design doc: 10s per fix operation.
 */
export const FIX_BUTTON_TIMEOUT_MS = 10000;

/**
 * Maximum number of fix attempts before giving up.
 * Per design doc: 3 attempts (reduced from original 10 for faster failure).
 */
export const MAX_FIX_ATTEMPTS = 3;

/**
 * Timeout for a skippable step's Skip control to take effect after a click:
 * bounds the wait for the step to leave the `requirements-unmet` state.
 */
export const SKIP_SYNC_TIMEOUT_MS = 5000;

/**
 * Delay after fix button click to allow the fix action to complete.
 * Navigation fixes may involve page loads and menu animations.
 */
export const POST_FIX_SETTLE_DELAY_MS = 1000;

/**
 * Delay after navigation fix to wait for page load completion.
 * Location fixes trigger navigation which needs time to settle.
 */
export const NAVIGATION_FIX_SETTLE_DELAY_MS = 2000;

// ============================================
// Error Classification Patterns (L3-5C)
// ============================================

/**
 * Patterns for identifying infrastructure errors (L3-5C).
 *
 * These patterns indicate environmental/infrastructure issues that
 * are unlikely to be caused by guide content or product code changes.
 */
export const INFRASTRUCTURE_ERROR_PATTERNS = [
  // Network patterns - connectivity issues
  /network/i,
  /net::/i, // Chrome network errors like net::ERR_*
  /fetch failed/i,
  /econnrefused/i,
  /enotfound/i,
  /connection refused/i,
  /connection reset/i,
  /dns/i,

  // Auth patterns - session/authentication issues
  /auth.*expir/i,
  /session.*expir/i,
  /unauthorized/i,
  /401/,
  /403.*forbidden/i,

  // Browser/Playwright infrastructure
  /browser.*closed/i,
  /target.*closed/i,
  /page.*crashed/i,
  /context.*destroyed/i,
] as const;

/** Bounds one read of `data-test-step-state` while the runner polls a step. */
export const STEP_STATE_READ_TIMEOUT_MS = 2000;

/** Bounds the click that expands a completed section while the runner waits for a missing step. */
export const SECTION_EXPAND_TIMEOUT_MS = 2000;
