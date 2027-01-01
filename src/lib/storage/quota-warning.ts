import { AppEvents } from '@grafana/data';
import { getAppEvents } from '@grafana/runtime';

/**
 * Module-level guard so the user only sees one quota-exceeded toast per
 * page lifecycle. The previous behavior swallowed every QuotaExceededError
 * into a `console.warn`, so the user never learned that their progress
 * had silently stopped persisting. See PR #909.
 */
let hasWarnedAboutQuota = false;

/**
 * Publish a single user-visible warning toast the first time any storage
 * write hits a `QuotaExceededError`. Subsequent calls are no-ops to avoid
 * spamming the user as repeated writes pile up against the same full quota.
 *
 * Wrapped in try/catch because `getAppEvents()` can throw in environments
 * where `@grafana/runtime` isn't fully initialized (notably some tests).
 */
export function warnQuotaExceededOnce(): void {
  if (hasWarnedAboutQuota) {
    return;
  }
  try {
    getAppEvents().publish({
      type: AppEvents.alertWarning.name,
      payload: [
        'Browser storage full',
        'Your progress may not be saved. Try resetting old guide progress via My Learning to free up space.',
      ],
    });
    // Only flip the flag after a successful publish so a runtime that
    // isn't initialized yet doesn't permanently suppress the toast.
    hasWarnedAboutQuota = true;
  } catch {
    // getAppEvents() can throw in test envs without a grafana/runtime
    // mock. Leave the flag false so a later write can retry.
  }
}

/**
 * Test-only reset of the module-level `hasWarnedAboutQuota` flag so
 * suites can exercise the once-per-lifecycle contract deterministically.
 */
export function __resetQuotaWarningForTests(): void {
  hasWarnedAboutQuota = false;
}
