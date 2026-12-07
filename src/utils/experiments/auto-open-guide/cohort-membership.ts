import { config } from '@grafana/runtime';

import { ALLOWED_RECOMMENDER_DOMAINS, getConfigWithDefaults } from '../../../constants';
import { getOnboardingIntentContextKey } from '../../../global-state/onboarding-exploring-intent';
import { isExperimentTelemetryAvailable } from '../../../lib/telemetry/experiments';
import { isGrafanaCloud } from '../../../lib/telemetry/filtering';
import pluginJson from '../../../plugin.json';
import { lookupCohorts } from '../../cohort-lookup';
import { resolveDevModeOptIn } from '../../dev-mode';
import { resolveTenantSettings } from '../../resolve-tenant-settings';

const LOOKUP_TIMEOUT_MS = 5000;
const RETRY_DELAY_MS = 30000;

export function createCohortMembershipReader(onChange: () => void) {
  const contextKey = getOnboardingIntentContextKey();
  const email = config.bootData.user.email;
  let memberships: ReadonlySet<string> | undefined;
  let pending: AbortController | undefined;
  let retryAfter = 0;
  let disposed = false;

  const isCurrent = () =>
    !disposed &&
    isGrafanaCloud() &&
    isExperimentTelemetryAvailable() &&
    !!config.namespace &&
    config.bootData.user.isSignedIn &&
    config.analytics?.enabled !== false &&
    contextKey === getOnboardingIntentContextKey() &&
    email === config.bootData.user.email;

  const refresh = () => {
    if (!isCurrent() || !email || memberships || pending || Date.now() < retryAfter) {
      return;
    }
    const controller = new AbortController();
    pending = controller;
    const { signal } = controller;
    const timer = setTimeout(() => controller.abort(), LOOKUP_TIMEOUT_MS);

    const lookup = async (): Promise<ReadonlySet<string> | undefined> => {
      const { config: tenant } = await resolveTenantSettings(pluginJson.id);
      const settings = getConfigWithDefaults(tenant);
      if (!settings.pathfinderEnabled || !settings.acceptedTermsAndConditions || !isCurrent() || signal.aborted) {
        return;
      }
      const base = new URL(settings.recommenderServiceUrl);
      if (
        base.username ||
        base.password ||
        !['https:', 'http:'].includes(base.protocol) ||
        (!(tenant.devMode && resolveDevModeOptIn() === true) &&
          (base.protocol !== 'https:' || !ALLOWED_RECOMMENDER_DOMAINS.includes(base.hostname)))
      ) {
        return;
      }
      return lookupCohorts(base, email, signal, isCurrent);
    };

    const aborted = new Promise<undefined>((resolve) =>
      signal.addEventListener('abort', () => resolve(undefined), { once: true })
    );
    void Promise.race([lookup(), aborted])
      .catch(() => undefined)
      .then((result) => {
        clearTimeout(timer);
        if (pending !== controller) {
          return;
        }
        pending = undefined;
        if (!isCurrent()) {
          return;
        }
        memberships = signal.aborted ? undefined : result;
        retryAfter = Date.now() + RETRY_DELAY_MS;
        onChange();
      });
  };

  return {
    isCurrent,
    has: (cohort: string) => isCurrent() && memberships?.has(cohort) === true,
    refresh,
    dispose: () => {
      disposed = true;
      memberships = undefined;
      pending?.abort();
      pending = undefined;
    },
  };
}
