import { config } from '@grafana/runtime';

let mockMember = false;
let mockPanelOpen = true;
let mockMembershipChanged = () => {};
const mockMembershipRefresh = jest.fn();
jest.mock('./cohort-membership', () => ({
  createCohortMembershipReader: (changed: () => void) => {
    mockMembershipChanged = changed;
    return { has: () => mockMember, refresh: mockMembershipRefresh, dispose: jest.fn() };
  },
}));
jest.mock('../../lib/telemetry/surface', () => ({
  isPathfinderOpen: () => mockPanelOpen,
  onPathfinderSurfaceChange: () => () => {},
}));

/**
 * Tests for the interactive-learning banner experiment.
 *
 * Uses jest.isolateModules throughout: the module memoises the enrolled arm, and
 * the whole point of these tests is when that memo is populated.
 */

jest.mock('@grafana/runtime', () => ({
  config: { namespace: 'stacks-12345', bootData: { user: { id: 42, isSignedIn: true } } },
}));

jest.mock('@openfeature/ofrep-web-provider', () => ({
  OFREPWebProvider: jest.fn().mockImplementation((config) => ({ name: 'ofrep', config })),
}));

const mockReportFeatureFlagExposure = jest.fn();
jest.mock('../openfeature-tracking', () => ({
  TrackingHook: jest.fn().mockImplementation(() => ({ after: jest.fn() })),
  reportFeatureFlagExposure: (...args: unknown[]) => mockReportFeatureFlagExposure(...args),
}));

jest.mock('../../lib/analytics', () => ({
  reportAppInteraction: jest.fn(),
  UserInteraction: { FeatureFlagEvaluated: 'feature_flag_evaluated' },
}));

import { createIsolatedReactSdkMock, createIsolatedWebSdkMock } from '../../test-utils/openfeature-mock';

const FLAG = 'pathfinder.interactive-learning-banner-experiment';

const setup = (remoteValue: unknown) => {
  const mockOF = createIsolatedWebSdkMock();
  mockOF.mockClient.getObjectValue.mockImplementation((flagName: string, defaultValue: unknown) =>
    flagName === FLAG ? remoteValue : defaultValue
  );
  jest.doMock('@openfeature/web-sdk', () => mockOF);
  jest.doMock('@openfeature/react-sdk', () => createIsolatedReactSdkMock());
  return mockOF;
};

describe('interactive-learning banner experiment', () => {
  beforeEach(() => {
    localStorage.clear();
    mockReportFeatureFlagExposure.mockClear();
  });

  it('does not evaluate the flag until enrollment is requested', () => {
    jest.isolateModules(() => {
      const mockOF = setup({ variant: 'treatment' });

      const { getEnrolledInteractiveLearningBannerConfig } = require('./interactive-learning-banner');

      // The timing contract: evaluating emits the exposure, so nothing may read
      // this flag before a Pathfinder panel opens.
      expect(getEnrolledInteractiveLearningBannerConfig()).toBeNull();
      expect(mockOF.mockClient.getObjectValue).not.toHaveBeenCalled();
    });
  });

  it('enrolls on first call and reuses the memoised arm afterwards', () => {
    jest.isolateModules(() => {
      const mockOF = setup({ variant: 'treatment' });

      const {
        enrollInteractiveLearningBannerExperiment,
        getEnrolledInteractiveLearningBannerConfig,
      } = require('./interactive-learning-banner');

      expect(enrollInteractiveLearningBannerExperiment()).toEqual({ variant: 'treatment' });
      expect(enrollInteractiveLearningBannerExperiment()).toEqual({ variant: 'treatment' });
      expect(getEnrolledInteractiveLearningBannerConfig()).toEqual({ variant: 'treatment' });

      const bannerEvaluations = mockOF.mockClient.getObjectValue.mock.calls.filter(
        (call: unknown[]) => call[0] === FLAG
      );
      expect(bannerEvaluations).toHaveLength(1);
    });
  });

  it('returns the control arm unchanged', () => {
    jest.isolateModules(() => {
      setup({ variant: 'control' });

      const { enrollInteractiveLearningBannerExperiment } = require('./interactive-learning-banner');
      expect(enrollInteractiveLearningBannerExperiment()).toEqual({ variant: 'control' });
    });
  });

  it.each([
    ['an unknown variant', { variant: 'rollout' }],
    ['a missing variant', { pages: [] }],
    ['a non-object payload', 'treatment'],
    ['an array payload', [{ variant: 'treatment' }]],
    ['null', null],
  ])('falls back to excluded for %s', (_label, remoteValue) => {
    jest.isolateModules(() => {
      setup(remoteValue);
      const consoleSpy = jest.spyOn(console, 'warn').mockImplementation();

      const { enrollInteractiveLearningBannerExperiment } = require('./interactive-learning-banner');
      expect(enrollInteractiveLearningBannerExperiment()).toEqual({ variant: 'excluded' });

      consoleSpy.mockRestore();
    });
  });

  it('falls back to excluded when evaluation throws', () => {
    jest.isolateModules(() => {
      const mockOF = setup({ variant: 'treatment' });
      mockOF.mockClient.getObjectValue.mockImplementation(() => {
        throw new Error('provider exploded');
      });
      const consoleSpy = jest.spyOn(console, 'error').mockImplementation();

      const { enrollInteractiveLearningBannerExperiment } = require('./interactive-learning-banner');
      expect(enrollInteractiveLearningBannerExperiment()).toEqual({ variant: 'excluded' });

      consoleSpy.mockRestore();
    });
  });

  it('enrolls nobody when no provider answers for the flag', () => {
    jest.isolateModules(() => {
      const mockOF = createIsolatedWebSdkMock();
      // What OpenFeature's no-op provider does: hand back the default it was given.
      // This is OSS, a failed MTFF init, and an MTFF stack with no value configured.
      mockOF.mockClient.getObjectValue.mockImplementation((_flagName: string, defaultValue: unknown) => defaultValue);
      jest.doMock('@openfeature/web-sdk', () => mockOF);
      jest.doMock('@openfeature/react-sdk', () => createIsolatedReactSdkMock());

      const {
        enrollInteractiveLearningBannerExperiment,
        DEFAULT_INTERACTIVE_LEARNING_BANNER_CONFIG,
      } = require('./interactive-learning-banner');

      expect(DEFAULT_INTERACTIVE_LEARNING_BANNER_CONFIG).toEqual({ variant: 'excluded' });
      expect(enrollInteractiveLearningBannerExperiment()).toEqual({ variant: 'excluded' });
    });
  });

  it('declares the same default in the flag registry as it falls back to', () => {
    jest.isolateModules(() => {
      setup({ variant: 'treatment' });

      const { pathfinderFeatureFlags } = require('../openfeature');
      const { DEFAULT_INTERACTIVE_LEARNING_BANNER_CONFIG } = require('./interactive-learning-banner');

      // Two declarations of one default: readConfig() hands its own constant to
      // getObjectValue, while getFeatureFlagValue/evaluateFeatureFlag read the
      // registry's. If they drift, one code path enrolls people the other excludes.
      expect(pathfinderFeatureFlags[FLAG].defaultValue).toEqual(DEFAULT_INTERACTIVE_LEARNING_BANNER_CONFIG);
    });
  });

  it('notifies subscribers once, after the arm is memoised', () => {
    jest.isolateModules(() => {
      setup({ variant: 'treatment' });

      const { subscribeToEnrollment } = require('./enrollment-notifier');
      const {
        enrollInteractiveLearningBannerExperiment,
        getEnrolledInteractiveLearningBannerConfig,
      } = require('./interactive-learning-banner');

      // initFaro stamps before any arm is known, so enrollment owns the re-stamp.
      // Reading the memo from inside the listener is what pins the ordering: a stamp
      // that ran first would see null and re-publish the pre-enrollment cohorts.
      let armAtStampTime: unknown = 'listener-never-ran';
      const listener = jest.fn(() => {
        armAtStampTime = getEnrolledInteractiveLearningBannerConfig();
      });
      subscribeToEnrollment(listener);

      enrollInteractiveLearningBannerExperiment();
      enrollInteractiveLearningBannerExperiment();

      expect(listener).toHaveBeenCalledTimes(1);
      expect(armAtStampTime).toEqual({ variant: 'treatment' });
    });
  });

  it('wakes subscribers when the arm resolves, and stops after unsubscribe', () => {
    jest.isolateModules(() => {
      setup({ variant: 'treatment' });

      const { subscribeToEnrollment } = require('./enrollment-notifier');
      const {
        enrollInteractiveLearningBannerExperiment,
        getEnrolledInteractiveLearningBannerConfig,
      } = require('./interactive-learning-banner');

      // This is what lets the banner read rather than enroll: it re-renders off the
      // notification instead of evaluating the flag itself.
      let armAtNotify: unknown = 'never-notified';
      const unsubscribe = subscribeToEnrollment(() => {
        armAtNotify = getEnrolledInteractiveLearningBannerConfig();
      });

      enrollInteractiveLearningBannerExperiment();
      expect(armAtNotify).toEqual({ variant: 'treatment' });

      armAtNotify = 'never-notified';
      unsubscribe();
      enrollInteractiveLearningBannerExperiment();
      expect(armAtNotify).toBe('never-notified');
    });
  });

  it('enrolls with nothing subscribed, so telemetry being off cannot block the arm', () => {
    jest.isolateModules(() => {
      setup({ variant: 'treatment' });

      const { enrollInteractiveLearningBannerExperiment } = require('./interactive-learning-banner');

      expect(enrollInteractiveLearningBannerExperiment()).toEqual({ variant: 'treatment' });
    });
  });
});

const settleMembership = async () => {
  for (let i = 0; i < 20; i++) {
    await Promise.resolve();
  }
};

it('keeps the banner unexposed until membership resolves while a panel is open', async () => {
  await jest.isolateModulesAsync(async () => {
    mockMember = false;
    mockPanelOpen = true;
    setup({ variant: 'treatment', cohorts: ['billing'] });
    mockReportFeatureFlagExposure.mockClear();
    const banner = require('./interactive-learning-banner');
    expect(banner.enrollInteractiveLearningBannerExperiment()).toEqual({ variant: 'excluded' });
    await settleMembership();
    expect(banner.getEnrolledInteractiveLearningBannerConfig()).toBeNull();
    expect(mockReportFeatureFlagExposure).not.toHaveBeenCalled();
    mockPanelOpen = false;
    mockMember = true;
    mockMembershipChanged();
    expect(mockReportFeatureFlagExposure).not.toHaveBeenCalled();
    mockPanelOpen = true;
    banner.enrollInteractiveLearningBannerExperiment();
    expect(banner.getEnrolledInteractiveLearningBannerConfig()?.variant).toBe('treatment');
    expect(mockReportFeatureFlagExposure).toHaveBeenCalledTimes(1);
  });
});

it('rejects malformed targeting before reporting an exposure', () => {
  jest.isolateModules(() => {
    setup({ variant: 'treatment', cohorts: 'billing' });
    mockReportFeatureFlagExposure.mockClear();
    const banner = require('./interactive-learning-banner');
    expect(banner.enrollInteractiveLearningBannerExperiment()).toEqual({ variant: 'excluded' });
    expect(mockReportFeatureFlagExposure).not.toHaveBeenCalled();
  });
});

it('does not attribute a cached banner assignment after the identity changes', () => {
  jest.isolateModules(() => {
    setup({ variant: 'treatment' });
    const banner = require('./interactive-learning-banner');
    banner.enrollInteractiveLearningBannerExperiment();
    config.bootData.user.id = 99;
    expect(banner.getEnrolledInteractiveLearningBannerConfig()).toBeNull();
    config.bootData.user.id = 42;
  });
});
