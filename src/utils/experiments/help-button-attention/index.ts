import { isAudience, matchesAudience, type Audience } from '../audience';
import { type ExperimentConfig } from '@grafana-experiments/sdk';
import { config, locationService, reportExperimentView } from '@grafana/runtime';
import { loadTranslatedModule } from '../../../lib/plugin-translations';

import {
  HELP_BUTTON_EXPERIMENT_ID,
  HELP_BUTTON_EXPERIMENT_FLAG,
  HELP_BUTTON_CLICK_EVENT,
  HELP_BUTTON_PRESENTED_EVENT,
  HELP_BUTTON_DISMISS_EVENT,
} from '../../../constants/help-button-experiment';
import { getOnboardingIntentContextKey } from '../../../global-state/onboarding-exploring-intent';
import { createCohortMembershipReader } from '../runtime/cohort-membership';
import { sidebarState } from '../../../global-state/sidebar';
import { reportAppInteraction, UserInteraction } from '../../../lib/analytics';
import { StorageKeys } from '../../../lib/storage-keys';
import { createPathfinderExperiments } from '../../../lib/telemetry/experiments';
import { isPathfinderOpen, onPathfinderSurfaceChange } from '../../../lib/telemetry/surface';
import { readExperimentTarget } from '../runtime/targeting';
import { getFeatureFlagClient } from '../../openfeature';
import { findHelpButton, observeHelpButton, type HelpToolbarTarget } from './controller';
import { showLearnButton } from './learn-button';
import { showHelpButtonTooltip } from './tooltip';
import { getHelpPreviewVariant, showHelpPreviewControls } from './preview';

export const HELP_BUTTON_VARIANTS = ['control', 'treatment'] as const;

interface HelpButtonExperimentConfig extends ExperimentConfig {
  cohorts?: string[];
}

export function isHelpButtonExperimentConfig(value: unknown): value is HelpButtonExperimentConfig {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    'variant' in value &&
    typeof value.variant === 'string' &&
    ['excluded', ...HELP_BUTTON_VARIANTS].includes(value.variant) &&
    (value.variant === 'excluded' ||
      (Object.keys(value).every((key) => key === 'variant' || key === 'cohorts') &&
        'cohorts' in value &&
        isAudience({ mode: 'exclude-any', cohorts: value.cohorts })))
  );
}

function createPersistentFlag(key: string) {
  let value = false;
  return {
    get: () => {
      if (value) {
        return value;
      }
      try {
        value = localStorage.getItem(key) === 'true';
      } catch {
        // Blocked storage keeps the flag for this page load only.
      }
      return value;
    },
    set: (next: boolean) => {
      value = next;
      try {
        if (next) {
          localStorage.setItem(key, 'true');
        } else {
          localStorage.removeItem(key);
        }
      } catch {
        // Blocked storage keeps the flag for this page load only.
      }
    },
  };
}

export async function startHelpButtonExperiment(): Promise<() => void> {
  const previewVariant = getHelpPreviewVariant();
  if (!config.namespace || !config.bootData.user.isSignedIn || config.analytics?.enabled === false) {
    return () => {};
  }
  let t: typeof import('@grafana/i18n').t;
  const contextKey = `${config.namespace}:${config.bootData.user.id}`;
  const storageScope = `${previewVariant ? 'preview:' : ''}${contextKey}`;
  const dismissalKey = `${StorageKeys.HELP_BUTTON_ATTENTION_DISMISSED_PREFIX}${storageScope}`;
  // Only the dismissal is shared with the legacy experiment: its enrollment must not relax this one's preconditions.
  const stateKey = `${StorageKeys.HELP_BUTTON_COHORT_STATE_PREFIX}${storageScope}`;
  const identityKey = getOnboardingIntentContextKey();
  const email = config.bootData.user.email;
  const listeners = new Set<() => void>();
  let disposed = false;
  let membership: ReturnType<typeof createCohortMembershipReader> | undefined;
  const attentionKey = `${stateKey}:attention-shown`;
  let audience: Audience | undefined;
  const presentationKey = `${stateKey}:presented-exposure`;
  let presentedExposure: string | undefined;
  const isEligible = () =>
    identityKey === getOnboardingIntentContextKey() &&
    email === config.bootData.user.email &&
    (Boolean(previewVariant) || (!!audience && matchesAudience(audience, membership)));
  const minWidth = config.theme2.breakpoints.values.sm;
  const attentionDismissed = createPersistentFlag(dismissalKey);
  const attentionExpired = createPersistentFlag(`${stateKey}:attention-expired`);
  const tooltipDismissed = createPersistentFlag(`${stateKey}:tooltip`);
  const enrolled = createPersistentFlag(`${stateKey}:enrolled`);
  const smallScreenReported = createPersistentFlag(`${stateKey}:small-screen`);
  const client = getFeatureFlagClient();
  const instance = createPathfinderExperiments({
    scope: 'grafana-pathfinder-app',
    development: Boolean(previewVariant),
    client,
    recordFlagValue: false,
    contextKey,
    isEnabled: () =>
      isEligible() &&
      config.analytics?.enabled !== false &&
      config.bootData.user.isSignedIn &&
      document.visibilityState === 'visible' &&
      Boolean(findHelpButton(undefined, false, minWidth)) &&
      contextKey === `${config.namespace}:${config.bootData.user.id}`,
    reportExposure: ({ experiment_id, experiment_group, variant, exposure_id }) => {
      reportExperimentView(experiment_id, experiment_group, variant);
      reportAppInteraction(
        UserInteraction.HelpButtonEnrolled,
        {
          experiment_id,
          experiment_help_button_nudge: variant,
          exposure_id,
          attention_dismissed_at_enrollment: attentionDismissed.get(),
        },
        { mirrorToFaro: false }
      );
    },
    transformFaroProperties: (name, properties) =>
      name === 'experiment_viewed'
        ? { ...properties, attention_dismissed_at_enrollment: attentionDismissed.get() }
        : properties,
    reportAnalytics: (name, properties) => {
      const assignment = instance
        ?.getActiveAssignments()
        .find((entry) => entry.experiment_id === HELP_BUTTON_EXPERIMENT_ID);
      if (!assignment || name === HELP_BUTTON_PRESENTED_EVENT) {
        return;
      }
      const shared = {
        experiment_help_button_nudge: assignment.variant,
        exposure_id: assignment.exposure_id,
        event_id: String(properties.event_id),
      };
      if (name === HELP_BUTTON_DISMISS_EVENT) {
        reportAppInteraction(UserInteraction.HelpButtonDismissedHint, shared, { mirrorToFaro: false });
      } else {
        reportAppInteraction(
          UserInteraction.HelpButtonClickedToolbar,
          { ...shared, toolbar_target: String(properties.target) },
          { mirrorToFaro: false }
        );
      }
    },
    eventDefinitions: {
      [HELP_BUTTON_PRESENTED_EVENT]: { version: 1, properties: { attention: { type: 'boolean', required: true } } },
      [HELP_BUTTON_CLICK_EVENT]: { version: 2, properties: { target: { type: 'string', required: true } } },
      [HELP_BUTTON_DISMISS_EVENT]: { version: 1, properties: {} },
    },
  });
  if (!instance) {
    return () => {};
  }
  const sdk = instance;
  await sdk.ready;
  const targeting = previewVariant
    ? null
    : readExperimentTarget(client, HELP_BUTTON_EXPERIMENT_FLAG, isHelpButtonExperimentConfig);
  const experiment = sdk.defineExperiment({
    id: HELP_BUTTON_EXPERIMENT_ID,
    flagKey: HELP_BUTTON_EXPERIMENT_FLAG,
    group: 'closed-help-toolbar',
    flag: {
      type: 'object',
      variants: [...HELP_BUTTON_VARIANTS],
      validate: targeting?.validateAssignment ?? isHelpButtonExperimentConfig,
    },
  });
  if (!previewVariant) {
    if (!targeting?.value.cohorts) {
      sdk.dispose();
      return () => {};
    }
    audience = { mode: 'exclude-any', cohorts: targeting.value.cohorts };
    membership = createCohortMembershipReader(() => {
      if (disposed) {
        return;
      }
      sdk.refreshSession();
      listeners.forEach((listener) => listener());
    });
  }
  const refreshEligibility = () => {
    if (document.visibilityState === 'visible') {
      membership?.refresh();
    }
    sdk.refreshSession();
    listeners.forEach((listener) => listener());
  };
  document.addEventListener('visibilitychange', refreshEligibility);
  const retryMembership = () => {
    if (document.visibilityState === 'visible') {
      membership?.refresh();
    }
  };
  let unlistenLocation = () => {};
  if (membership) {
    try {
      unlistenLocation = locationService.getHistory().listen(retryMembership);
    } catch {
      window.addEventListener('popstate', retryMembership);
      unlistenLocation = () => window.removeEventListener('popstate', retryMembership);
    }
  }
  const observe = () =>
    observeHelpButton({
      experiment,
      isEligible,
      attentionKey,
      reportPresentation: (attention, exposureId) => {
        if (previewVariant || presentedExposure === exposureId) {
          return;
        }
        presentedExposure = exposureId;
        try {
          if (sessionStorage.getItem(presentationKey) === exposureId) {
            return;
          }
          sessionStorage.setItem(presentationKey, exposureId);
        } catch {
          // The in-memory guard still covers remounts on this page.
        }
        sdk.reportAnalytics(HELP_BUTTON_PRESENTED_EVENT, { attention });
      },
      subscribeToEligibility: (listener) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      minWidth,
      prepareLearnUI: async () => {
        ({ t } = await loadTranslatedModule(() => import('@grafana/i18n')));
      },
      isOpen: isPathfinderOpen,
      subscribeToOpen: (listener) => onPathfinderSurfaceChange(listener),
      isEnrolled: enrolled.get,
      markEnrolled: () => enrolled.set(true),
      isAttentionExpired: attentionExpired.get,
      isAttentionDismissed: attentionDismissed.get,
      dismissAttention: () => attentionDismissed.set(true),
      reportClick: (target: HelpToolbarTarget) => sdk.reportAnalytics(HELP_BUTTON_CLICK_EVENT, { target }),
      reportSmallScreen: () => {
        if (!isEligible() || !targeting || smallScreenReported.get()) {
          return;
        }
        smallScreenReported.set(true);
        reportAppInteraction(
          UserInteraction.HelpButtonSkippedSmallScreen,
          { experiment_help_button_nudge: targeting.value.variant },
          { mirrorToFaro: false }
        );
      },
      openLearning: () => {
        if (findHelpButton(undefined, false, minWidth)?.getAttribute('aria-expanded') === 'true') {
          sidebarState.requestCloseSidebar();
          return;
        }
        sidebarState.setPendingOpenSource('help_button_learn');
        sidebarState.openSidebar('Interactive learning');
      },
      showLearnButton: (help, onClick, animate) =>
        showLearnButton(help, config.theme2, t('helpButtonHint.learn', 'Learn'), onClick, animate),
      showTooltip: (anchor, onDismiss, onExpire) =>
        showHelpButtonTooltip(
          anchor,
          config.theme2,
          {
            message: t('helpButtonHint.message', 'Try interactive learning'),
            dismiss: t('helpButtonHint.dismiss', 'Dismiss learning hint'),
          },
          onDismiss,
          onExpire
        ),
      isTooltipDismissed: tooltipDismissed.get,
      dismissTooltip: () => {
        sdk.reportAnalytics(HELP_BUTTON_DISMISS_EVENT);
        tooltipDismissed.set(true);
      },
      expireTooltip: () => {
        tooltipDismissed.set(true);
        attentionExpired.set(true);
      },
    });
  if (previewVariant) {
    sdk.development!.setOverride(HELP_BUTTON_EXPERIMENT_ID, {
      variant: previewVariant,
      cohorts: ['preview'],
    } as HelpButtonExperimentConfig);
  }
  let stop = observe();
  refreshEligibility();
  let cancelPreviewReset = () => {};
  const removePreview = previewVariant
    ? showHelpPreviewControls(
        config.theme2,
        previewVariant,
        (variant) => {
          cancelPreviewReset();
          stop();
          const restart = () => {
            cancelPreviewReset();
            cancelPreviewReset = () => {};
            createPersistentFlag(attentionKey).set(false);
            attentionDismissed.set(false);
            attentionExpired.set(false);
            tooltipDismissed.set(false);
            enrolled.set(false);
            sdk.development!.setOverride(HELP_BUTTON_EXPERIMENT_ID, {
              variant,
              cohorts: ['preview'],
            } as HelpButtonExperimentConfig);
            stop = observe();
          };
          if (isPathfinderOpen()) {
            cancelPreviewReset = onPathfinderSurfaceChange(() => {
              if (!isPathfinderOpen()) {
                restart();
              }
            });
            sidebarState.requestCloseSidebar();
          } else {
            restart();
          }
        },
        () => {
          if (document.visibilityState !== 'visible') {
            return 'Waiting for this tab to become visible.';
          }
          if (window.innerWidth < minWidth) {
            return 'Screen too small: the experiment skips this viewport.';
          }
          if (!findHelpButton(undefined, false, minWidth)) {
            return 'Waiting for the desktop Help button.';
          }
          const state = sdk.inspect()[0];
          const attention = enrolled.get() && attentionDismissed.get() ? ' (attention dismissed)' : '';
          return `${state?.status ?? 'inactive'}${state?.reason ? `: ${state.reason}` : ''}${state?.variant ? `: ${state.variant}` : ''}${attention}`;
        }
      )
    : undefined;
  const unwatch = targeting?.watch(dispose);
  function dispose() {
    if (disposed) {
      return;
    }
    disposed = true;
    unwatch?.();
    cancelPreviewReset();
    removePreview?.();
    document.removeEventListener('visibilitychange', refreshEligibility);
    unlistenLocation();
    membership?.dispose();
    listeners.clear();
    stop();
    sdk.dispose();
  }
  return dispose;
}
