import { type ExperimentConfig } from '@grafana-experiments/sdk';
import { config, reportExperimentView } from '@grafana/runtime';
import { loadTranslatedModule } from '../../../lib/plugin-translations';

import {
  HELP_BUTTON_EXPERIMENT_ID,
  HELP_BUTTON_EXPERIMENT_FLAG,
  HELP_BUTTON_CLICK_EVENT,
  HELP_BUTTON_DISMISS_EVENT,
} from '../../../constants/help-button-experiment';
import { getOnboardingIntentContextKey } from '../../../global-state/onboarding-exploring-intent';
import { isExperimentTargeting } from '../cohort-targeting';
import type { ExperimentTargeting } from '../../../types/openfeature.types';
import { sidebarState } from '../../../global-state/sidebar';
import { reportAppInteraction, UserInteraction } from '../../../lib/analytics';
import { StorageKeys } from '../../../lib/storage-keys';
import { createPathfinderExperiments } from '../create-experiments';
import { isPathfinderOpen, onPathfinderSurfaceChange } from '../../../lib/telemetry/surface';
import { getFeatureFlagClient } from '../../openfeature';
import { findHelpButton, observeHelpButton, type HelpToolbarTarget } from './controller';
import { showLearnButton } from './learn-button';
import { showHelpButtonTooltip } from './tooltip';
import { getHelpPreviewVariant, showHelpPreviewControls } from './preview';

export const HELP_BUTTON_VARIANTS = ['control', 'treatment'] as const;

interface HelpButtonExperimentConfig extends ExperimentConfig, ExperimentTargeting {}

export function isHelpButtonExperimentConfig(value: unknown): value is HelpButtonExperimentConfig {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    'variant' in value &&
    typeof value.variant === 'string' &&
    ['excluded', ...HELP_BUTTON_VARIANTS].includes(value.variant) &&
    isExperimentTargeting(value)
  );
}

function createPersistentFlag(key: string, persist: boolean) {
  let value = false;
  return {
    get: () => {
      if (value || !persist) {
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
      if (!persist) {
        return;
      }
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
  const isEligible = () =>
    identityKey === getOnboardingIntentContextKey() && email === config.bootData.user.email && experiment.isEligible();
  const persist = true;
  const minWidth = config.theme2.breakpoints.values.sm;
  const attentionDismissed = createPersistentFlag(dismissalKey, persist);
  const tooltipDismissed = createPersistentFlag(`${stateKey}:tooltip`, persist);
  const enrolled = createPersistentFlag(`${stateKey}:enrolled`, persist);
  const smallScreenReported = createPersistentFlag(`${stateKey}:small-screen`, persist);
  if (!previewVariant && attentionDismissed.get() && !enrolled.get()) {
    return () => {};
  }
  let enrollmentEligible = () => false;
  const sdk = createPathfinderExperiments({
    scope: 'grafana-pathfinder-app',
    development: Boolean(previewVariant),
    client: getFeatureFlagClient(),
    recordFlagValue: false,
    contextKey,
    isEnabled: () =>
      enrollmentEligible() &&
      config.analytics?.enabled !== false &&
      config.bootData.user.isSignedIn &&
      document.visibilityState === 'visible' &&
      (enrolled.get() || (!isPathfinderOpen() && Boolean(findHelpButton(undefined, true, minWidth)))) &&
      contextKey === `${config.namespace}:${config.bootData.user.id}`,
    reportExposure: ({ experiment_id, experiment_group, variant }) =>
      reportExperimentView(experiment_id, experiment_group, variant),
    reportAnalytics: (name, properties) => {
      const assignment = sdk?.getActiveAssignments().find((entry) => entry.experiment_id === HELP_BUTTON_EXPERIMENT_ID);
      if (!assignment) {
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
      [HELP_BUTTON_CLICK_EVENT]: { version: 2, properties: { target: { type: 'string', required: true } } },
      [HELP_BUTTON_DISMISS_EVENT]: { version: 1, properties: {} },
    },
  });
  if (!sdk) {
    return () => {};
  }
  const experiment = sdk.defineExperiment({
    id: HELP_BUTTON_EXPERIMENT_ID,
    flagKey: HELP_BUTTON_EXPERIMENT_FLAG,
    group: 'closed-help-toolbar',
    flag: { type: 'object', variants: [...HELP_BUTTON_VARIANTS], validate: isHelpButtonExperimentConfig },
  });
  await sdk.ready;
  enrollmentEligible = isEligible;
  const observe = () =>
    observeHelpButton({
      experiment,
      isEligible,
      subscribeToEligibility: experiment.subscribeToEligibility,
      minWidth,
      prepareLearnUI: async () => {
        ({ t } = await loadTranslatedModule(() => import('@grafana/i18n')));
      },
      isOpen: isPathfinderOpen,
      subscribeToOpen: (listener) => onPathfinderSurfaceChange(listener),
      isEnrolled: enrolled.get,
      markEnrolled: () => enrolled.set(true),
      isAttentionDismissed: attentionDismissed.get,
      dismissAttention: () => attentionDismissed.set(true),
      reportClick: (target: HelpToolbarTarget) => sdk.reportAnalytics(HELP_BUTTON_CLICK_EVENT, { target }),
      reportSmallScreen: () => {
        if (!isEligible() || previewVariant || smallScreenReported.get()) {
          return;
        }
        // Read without activating: a skipped tab must not emit an exposure.
        const value = experiment.getConfig();
        if (!isHelpButtonExperimentConfig(value) || value.variant === 'excluded') {
          return;
        }
        smallScreenReported.set(true);
        reportAppInteraction(
          UserInteraction.HelpButtonSkippedSmallScreen,
          { experiment_help_button_nudge: value.variant },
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
      expireTooltip: () => tooltipDismissed.set(true),
    });
  if (previewVariant) {
    sdk.development!.setOverride(HELP_BUTTON_EXPERIMENT_ID, {
      variant: previewVariant,
    } as HelpButtonExperimentConfig);
  }
  let stop = observe();
  experiment.refreshEligibility();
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
            attentionDismissed.set(false);
            tooltipDismissed.set(false);
            enrolled.set(false);
            sdk.development!.setOverride(HELP_BUTTON_EXPERIMENT_ID, {
              variant,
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
          if (!enrolled.get() && isPathfinderOpen()) {
            return 'Close interactive learning, then reset the preview.';
          }
          if (!enrolled.get() && attentionDismissed.get()) {
            return 'Dismissed. Reset the preview to show it again.';
          }
          if (document.visibilityState !== 'visible') {
            return 'Waiting for this tab to become visible.';
          }
          if (window.innerWidth < minWidth) {
            return 'Screen too small: the experiment skips this viewport.';
          }
          if (!findHelpButton(undefined, !enrolled.get(), minWidth)) {
            return 'Waiting for the closed desktop Help button.';
          }
          const state = sdk.inspect()[0];
          const attention = enrolled.get() && attentionDismissed.get() ? ' (attention dismissed)' : '';
          return `${state?.status ?? 'inactive'}${state?.reason ? `: ${state.reason}` : ''}${state?.variant ? `: ${state.variant}` : ''}${attention}`;
        }
      )
    : undefined;
  return () => {
    cancelPreviewReset();
    removePreview?.();
    stop();
    sdk.dispose();
  };
}
