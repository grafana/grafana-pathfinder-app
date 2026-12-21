import { config, locationService, reportExperimentView } from '@grafana/runtime';

import {
  ONBOARDING_EXPLORING_EXPERIMENT_ID as id,
  ONBOARDING_EXPLORING_EXPERIMENT_FLAG as flagKey,
  ONBOARDING_EXPLORING_EXPERIMENT_GROUP as group,
  ONBOARDING_EXPLORING_ELIGIBLE_EVENT as eligibleEvent,
  ONBOARDING_EXPLORING_DELIVERED_EVENT as deliveredEvent,
} from '../../../constants/auto-open-guide-experiment';
import {
  getOnboardingIntentContextKey,
  hasSavedExploringIntent,
  hasSavedNonExploringIntent,
  subscribeToOnboardingExploringIntent,
} from '../../../global-state/onboarding-exploring-intent';
import { sidebarState } from '../../../global-state/sidebar';
import { reportAppInteraction, UserInteraction } from '../../../lib/analytics';
import { isExtensionSidebarInUse, isExtensionSidebarOwnedByPathfinder } from '../../../lib/storage/extension-sidebar';
import pluginJson from '../../../plugin.json';
import { StorageKeys } from '../../../lib/storage-keys';
import { logger } from '../../../lib/logging';
import {
  createPathfinderExperiments,
  experimentSessionId,
  watchExperimentSession,
} from '../../../lib/telemetry/experiments';
import { allowsAutoLaunch, canPopOutSidebar as canPopOut } from '../../can-pop-out';
import { findDocPage } from '../../find-doc-page';
import { readExperimentTarget } from '../runtime/targeting';
import { getFeatureFlagClient } from '../../openfeature';
import { getCurrentPath, tryAutoOpenNow } from '../../sidebar-auto-open';
import { matchesAudience } from '../audience';
import { createCohortMembershipReader } from '../runtime/cohort-membership';
import { notifyEnrollment } from '../enrollment-notifier';
import { createExposureGuard, reservePresentation, type Presentation } from '../presentation';
import { installAutoLaunchOnMount } from './auto-launch';
import {
  isAutoOpenGuideConfig,
  matchesExperience,
  type AutoOpenGuideConfig,
  type AutoOpenGuideExperience,
} from './config';
import {
  guideMarker,
  markControlOffer,
  historicalScope,
  hasAutoOpenGuideShown,
  readConsumedVisit,
  writeConsumedVisit,
} from './markers';
import { startSavedIntentBridge } from './saved-intent-bridge';
import { setAutoOpenGuideEnrollment } from './state';

export async function startAutoOpenGuideExperiment(): Promise<() => void> {
  if (!config.namespace || !config.bootData.user.isSignedIn || config.analytics?.enabled === false) {
    return () => {};
  }
  const client = getFeatureFlagClient();
  const targeting = readExperimentTarget(client, flagKey, isAutoOpenGuideConfig);
  if (!targeting) {
    return () => {};
  }
  const { experiences, audience, variant } = targeting.value;
  const contextKey = getOnboardingIntentContextKey();
  const email = config.bootData.user.email;
  const hostname = window.location.hostname;
  const scope = [hostname, id, contextKey].join(':');
  const scopes = [scope, hostname, historicalScope(hostname, contextKey)];
  const offered = (guide: string) => scopes.some((key) => hasAutoOpenGuideShown(key, guide));
  const needsMembership = !!audience || experiences.some((item) => item.audience);
  let membership: ReturnType<typeof createCohortMembershipReader> | undefined;
  let stopped = false;
  let enrolled = false;
  let consumed = readConsumedVisit(scope);
  let pending: AutoOpenGuideExperience | undefined;
  let queued: AutoOpenGuideExperience | undefined;
  let cancelOffer = () => {};

  const current = () =>
    !stopped &&
    contextKey === getOnboardingIntentContextKey() &&
    email === config.bootData.user.email &&
    config.analytics?.enabled !== false;
  const allowed = (item: AutoOpenGuideExperience) =>
    matchesAudience(audience, membership) && matchesAudience(item.audience, membership);
  const eligible = () => current() && hasSavedExploringIntent() && experiences.some(allowed);
  const onPage = (item: AutoOpenGuideExperience) => allowed(item) && matchesExperience(item, getCurrentPath());
  const visitKey = (matching: AutoOpenGuideExperience[]) => matching.map((item) => item.guide).join('\n');
  const consumeCurrentVisit = () => {
    consumed = visitKey(experiences.filter(onPage));
    writeConsumedVisit(scope, consumed);
  };
  const canActivate = () =>
    eligible() && document.visibilityState === 'visible' && (!pending || (onPage(pending) && canPopOut()));

  const instance = createPathfinderExperiments({
    scope: 'grafana-pathfinder-app',
    client,
    recordFlagValue: false,
    contextKey,
    isEnabled: canActivate,
    reportExposure: ({ experiment_id, experiment_group, variant }) =>
      reportExperimentView(experiment_id, experiment_group, variant),
    reportAnalytics: (name, properties) => {
      const assignment = instance?.getActiveAssignments().find((entry) => entry.experiment_id === id);
      if (name !== eligibleEvent || !assignment) {
        return;
      }
      reportAppInteraction(
        UserInteraction.OnboardingExploringEligible,
        {
          experiment_onboarding_exploring_auto_open: assignment.variant,
          exposure_id: assignment.exposure_id,
          event_id: String(properties.event_id),
          experience_index: Number(properties.experience_index),
          opened: properties.opened === true,
        },
        { mirrorToFaro: false }
      );
    },
    eventDefinitions: {
      [eligibleEvent]: {
        version: 1,
        properties: {
          experience_index: { type: 'number', required: true },
          opened: { type: 'boolean', required: true },
        },
      },
      [deliveredEvent]: { version: 1, properties: { experience_index: { type: 'number', required: true } } },
    },
  });
  if (!instance) {
    return () => {};
  }
  const sdk = instance;
  const experiment = sdk.defineExperiment<AutoOpenGuideConfig>({
    id,
    flagKey,
    group,
    flag: {
      type: 'object',
      validate: targeting.validateAssignment,
    },
  });
  await sdk.ready;
  const warned = new Set<string>();

  function enroll(item?: AutoOpenGuideExperience) {
    if (variant !== 'control' && variant !== 'treatment') {
      return;
    }
    const selected = experiences.filter(allowed);
    enrolled = true;
    setAutoOpenGuideEnrollment({
      variant,
      flag: flagKey,
      experiences: selected,
      offeredGuide: item?.guide,
      isCurrent: () => current() && !hasSavedNonExploringIntent() && selected.every(allowed),
    });
    notifyEnrollment();
  }

  function clearEnrollment() {
    if (enrolled) {
      enrolled = false;
      setAutoOpenGuideEnrollment(null);
      notifyEnrollment();
    }
  }

  const firstOpportunity = createExposureGuard();

  function apply(item: AutoOpenGuideExperience, claim: Presentation, signal: AbortSignal, exposureId: string) {
    pending = undefined;
    const experience_index = experiences.indexOf(item);
    const docPage = findDocPage(item.guide);
    const opened = variant === 'treatment' && !!docPage && canPopOut();
    enroll(item);
    if (
      firstOpportunity(`${StorageKeys.AUTO_OPEN_GUIDE_VISIT_PREFIX}${scope}:eligible:${experience_index}`, exposureId)
    ) {
      sdk.reportAnalytics(eligibleEvent, { experience_index, opened });
    }
    if (!opened || !docPage) {
      if (variant === 'control' && claim.commit()) {
        markControlOffer(scope, item.guide);
        consumeCurrentVisit();
      } else {
        claim.cancel();
      }
      return;
    }

    queued = item;
    const session = experimentSessionId();
    let requested = false;
    const ownsDock = () => isExtensionSidebarOwnedByPathfinder(pluginJson.id, 'Interactive learning');
    const isEligible = () =>
      !signal.aborted &&
      claim.isCurrent() &&
      session === experimentSessionId() &&
      eligible() &&
      allowsAutoLaunch() &&
      onPage(item) &&
      (!isExtensionSidebarInUse() || ownsDock());
    const cancel = installAutoLaunchOnMount(docPage, {
      isEligible,
      requestOpen: () => {
        if (!isEligible()) {
          return false;
        }
        // Grafana persists the dock before the lazy sidebar component mounts.
        if (ownsDock()) {
          return requested;
        }
        if (!canPopOut()) {
          return false;
        }
        requested = tryAutoOpenNow(() => {
          if (!isEligible() || !canPopOut()) {
            return false;
          }
          sidebarState.setPendingOpenSource('auto_open_guide_experiment', 'auto_open');
          return true;
        });
        return requested;
      },
      delivered: () => {
        queued = undefined;
        claim.commit();
        consumeCurrentVisit();
        sdk.reportAnalytics(deliveredEvent, { experience_index });
      },
      cancelled: () => {
        queued = undefined;
        sidebarState.clearPendingOpenSource('auto_open_guide_experiment');
        claim.cancel();
      },
    });
    signal.addEventListener('abort', cancel, { once: true });
  }

  function activate(item: AutoOpenGuideExperience) {
    cancelOffer();
    pending = item;
    const controller = new AbortController();
    const { signal } = controller;
    let release = () => {};
    const timer = setTimeout(() => {
      if (!canActivate()) {
        cancelOffer();
        return;
      }
      release = reservePresentation(guideMarker(scope, item.guide), (claim) => {
        if (signal.aborted) {
          claim?.cancel();
          return;
        }
        if (!claim?.isCurrent() || !canActivate()) {
          claim?.cancel();
          pending = undefined;
          return;
        }
        consumed = visitKey(experiences.filter(onPage));
        sdk.refreshSession();
        void experiment
          .activate({ signal })
          .then((state) => {
            if (signal.aborted) {
              return;
            }
            if (state.status === 'active' && state.variant === variant && claim.isCurrent() && canActivate()) {
              apply(item, claim, signal, state.assignment.exposure_id);
              return;
            }
            if (state.status === 'unavailable' && state.reason !== 'disabled') {
              if (!warned.has(state.reason)) {
                warned.add(state.reason);
                logger.warn('[Pathfinder] Auto-open guide experiment unavailable', { reason: state.reason });
              }
            } else {
              consumed = undefined;
            }
            pending = undefined;
            claim.cancel();
          })
          .catch(() => {
            if (!signal.aborted) {
              pending = undefined;
              claim.cancel();
            }
          });
      });
    }, 200);
    cancelOffer = () => {
      clearTimeout(timer);
      if (pending) {
        consumed = undefined;
      }
      pending = undefined;
      controller.abort();
      release();
    };
  }

  function check() {
    if (stopped) {
      return;
    }
    const path = getCurrentPath();
    if (
      current() &&
      hasSavedExploringIntent() &&
      document.visibilityState === 'visible' &&
      experiences.some(
        (item) =>
          matchesExperience(item, path) &&
          ((canPopOut() && !offered(item.guide)) || hasAutoOpenGuideShown(scope, item.guide))
      )
    ) {
      membership?.refresh();
    }
    if ((pending && !canActivate()) || (queued && (!eligible() || !onPage(queued) || !allowsAutoLaunch()))) {
      cancelOffer();
    }
    if (!current() || hasSavedNonExploringIntent() || (membership && !membership.isResolved())) {
      clearEnrollment();
    }
    if (!eligible() || pending || queued) {
      return;
    }
    if (!enrolled && experiences.some((item) => allowed(item) && hasAutoOpenGuideShown(scope, item.guide))) {
      enroll();
    }
    const matching = experiences.filter(onPage);
    const visit = visitKey(matching);
    if (consumed !== undefined && visit !== consumed) {
      consumed = undefined;
      writeConsumedVisit(scope, undefined);
    }
    if (visit && consumed === undefined && canPopOut()) {
      const offer = matching.find((item) => !offered(item.guide));
      if (offer) {
        activate(offer);
      }
    }
  }

  function refresh() {
    sdk.refreshSession();
    check();
  }
  membership = needsMembership ? createCohortMembershipReader(refresh) : undefined;
  const shouldReadIntent = (path: string) => experiences.some((item) => matchesExperience(item, path));
  const unsubscribeIntent = subscribeToOnboardingExploringIntent(refresh);
  let stopBridge = startSavedIntentBridge(shouldReadIntent);
  const unsubscribeSession = watchExperimentSession(() => {
    cancelOffer();
    clearEnrollment();
    stopBridge();
    stopBridge = startSavedIntentBridge(shouldReadIntent);
    refresh();
  });
  let unlisten: () => void;
  try {
    unlisten = locationService.getHistory().listen(check);
  } catch {
    window.addEventListener('popstate', check);
    unlisten = () => window.removeEventListener('popstate', check);
  }
  document.addEventListener('visibilitychange', refresh);
  check();

  const unwatch = targeting.watch(dispose);
  function dispose() {
    if (stopped) {
      return;
    }
    stopped = true;
    unwatch();
    cancelOffer();
    unsubscribeIntent();
    unsubscribeSession();
    stopBridge();
    membership?.dispose();
    clearEnrollment();
    unlisten();
    document.removeEventListener('visibilitychange', refresh);
    sdk.dispose();
  }
  return dispose;
}
