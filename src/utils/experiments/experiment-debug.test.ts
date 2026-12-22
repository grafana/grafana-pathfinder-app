jest.mock('../../lib/storage-keys', () => ({
  StorageKeys: {
    AUTO_OPEN_GUIDE_SHOWN_PREFIX: 'grafana-pathfinder-auto-open-guide-shown-',
    AUTO_OPEN_GUIDE_VISIT_PREFIX: 'grafana-pathfinder-auto-open-guide-visit-',
  },
}));

jest.mock('../openfeature', () => ({
  pathfinderFeatureFlags: {
    'pathfinder.enabled': { valueType: 'boolean', defaultValue: true },
    'pathfinder.auto-open-sidebar': { valueType: 'boolean', defaultValue: false },
    'pathfinder.onboarding-exploring-auto-open-experiment': { valueType: 'object', defaultValue: {} },
  },
}));

import { getOnboardingIntentContextKey } from '../../global-state/onboarding-exploring-intent';
import { ONBOARDING_EXPLORING_EXPERIMENT_ID } from '../../constants/auto-open-guide-experiment';
import { createExperimentDebugger } from './experiment-debug';
import { setAutoOpenGuideEnrollment } from './auto-open-guide/state';

describe('experiment-debug', () => {
  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
    jest.clearAllMocks();
    delete (window as any).__pathfinderExperiment;
    setAutoOpenGuideEnrollment(null);
  });

  describe('createExperimentDebugger', () => {
    it('should expose debug object on window', () => {
      createExperimentDebugger();

      expect((window as any).__pathfinderExperiment).toBeDefined();
    });

    it('reads the auto-open guide arm lazily, so a later activation shows up', () => {
      createExperimentDebugger();
      const debugger_ = (window as any).__pathfinderExperiment;

      expect(debugger_.autoOpenGuide()).toEqual({ variant: 'not-enrolled', shown: [] });

      setAutoOpenGuideEnrollment({ variant: 'control', experiences: [] });
      expect(debugger_.autoOpenGuide().variant).toBe('control');
    });

    it('lists and clears auto-open guide markers for the current hostname only', () => {
      const prefix = 'grafana-pathfinder-auto-open-guide-shown-';
      localStorage.setItem(`${prefix}${window.location.hostname}:bundled:first-dashboard`, 'true');
      localStorage.setItem(`${prefix}other.host.net:bundled:first-dashboard`, 'true');
      jest.spyOn(console, 'log').mockImplementation();
      createExperimentDebugger();
      const debugger_ = (window as any).__pathfinderExperiment;

      expect(debugger_.autoOpenGuide().shown).toEqual(['bundled:first-dashboard']);
      sessionStorage.setItem(
        `grafana-pathfinder-auto-open-guide-visit-${window.location.hostname}`,
        'bundled:first-dashboard'
      );
      expect(debugger_.clearAutoOpenGuideMarkers()).toEqual({ cleared: 1 });
      expect(sessionStorage.getItem(`grafana-pathfinder-auto-open-guide-visit-${window.location.hostname}`)).toBeNull();
      expect(debugger_.autoOpenGuide().shown).toEqual([]);
      expect(localStorage.getItem(`${prefix}other.host.net:bundled:first-dashboard`)).toBe('true');
    });

    it.each([ONBOARDING_EXPLORING_EXPERIMENT_ID])(
      'lists clean scoped guide names for %s only for the current identity',
      (experimentId) => {
        const prefix = `grafana-pathfinder-auto-open-guide-shown-${window.location.hostname}:`;
        const scopedPrefix = `${prefix}${experimentId}:`;
        localStorage.setItem(`${prefix}bundled:first-dashboard`, 'true');
        localStorage.setItem(`${scopedPrefix}${getOnboardingIntentContextKey()}:bundled:first-dashboard`, 'true');
        localStorage.setItem(`${scopedPrefix}${getOnboardingIntentContextKey()}:https://example.com/guide`, 'true');
        localStorage.setItem(`${scopedPrefix}other-context:bundled:other-guide`, 'true');
        createExperimentDebugger();
        expect(window.__pathfinderExperiment!.autoOpenGuide().shown.sort()).toEqual([
          'bundled:first-dashboard',
          'https://example.com/guide',
        ]);
      }
    );

    it('should expose known flag names', () => {
      createExperimentDebugger();

      const debugger_ = (window as any).__pathfinderExperiment;
      expect(debugger_.flags).toContain('pathfinder.auto-open-sidebar');
      expect(debugger_.flags).toContain('pathfinder.onboarding-exploring-auto-open-experiment');
    });
  });
});
