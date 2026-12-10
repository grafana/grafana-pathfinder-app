/**
 * Tests for openfeature-tracking
 *
 * Verifies that enrollment reports exposure events exactly once per
 * (hostname, flag, variant) tuple across page loads, with the in-memory Set
 * acting as a same-session fast path.
 */

const mockReportAppInteraction = jest.fn();
jest.mock('../lib/analytics', () => ({
  reportAppInteraction: (...args: unknown[]) => mockReportAppInteraction(...args),
  UserInteraction: {
    FeatureFlagEvaluated: 'feature_flag_evaluated',
  },
}));

jest.mock('../lib/storage-keys', () => ({
  StorageKeys: {
    EXPERIMENT_EXPOSURE_REPORTED_PREFIX: 'grafana-pathfinder-experiment-exposure-reported-',
  },
}));

jest.mock('./openfeature', () => ({
  pathfinderFeatureFlags: {
    'pathfinder.enabled': {
      valueType: 'boolean',
      defaultValue: true,
      trackingKey: 'pathfinder_enabled',
    },
    'pathfinder.interactive-learning-banner-experiment': {
      valueType: 'object',
      defaultValue: { variant: 'excluded' },
      trackingKey: 'interactive_learning_banner_experiment',
    },
    'pathfinder.no-tracking-key': {
      valueType: 'object',
      defaultValue: { variant: 'excluded' },
    },
  },
}));

import type { JsonValue } from '@openfeature/web-sdk';

// Hostname comes from `window.location.hostname` (jsdom's default in this env).
// We don't try to mutate it per-test — the marker key construction is verified by
// inspection (string format includes hostname), and the cross-hostname isolation
// follows from that.

function freshReportFn() {
  jest.resetModules();
  const { reportFeatureFlagExposure } = require('./openfeature-tracking');
  return reportFeatureFlagExposure as (flagKey: string, value: JsonValue) => void;
}

describe('enrollment exposure deduplication', () => {
  beforeEach(() => {
    localStorage.clear();
    mockReportAppInteraction.mockClear();
  });

  it('fires exposure for a treatment variant on first evaluation', () => {
    const report = freshReportFn();
    report('pathfinder.interactive-learning-banner-experiment', { variant: 'treatment', pages: [], guideId: '' });
    expect(mockReportAppInteraction).toHaveBeenCalledTimes(1);
    expect(mockReportAppInteraction).toHaveBeenCalledWith('feature_flag_evaluated', {
      flag_key: 'pathfinder.interactive-learning-banner-experiment',
      flag_value: JSON.stringify({ variant: 'treatment', pages: [], guideId: '' }),
      tracking_key: 'interactive_learning_banner_experiment',
      variant: 'treatment',
    });
  });

  it('writes a localStorage marker after firing so a fresh module instance does not re-fire', () => {
    let report = freshReportFn();
    report('pathfinder.interactive-learning-banner-experiment', { variant: 'treatment' });
    expect(mockReportAppInteraction).toHaveBeenCalledTimes(1);

    // Simulate a page reload (fresh module → fresh in-memory Set, persistent marker stays).
    report = freshReportFn();
    report('pathfinder.interactive-learning-banner-experiment', { variant: 'treatment' });
    expect(mockReportAppInteraction).toHaveBeenCalledTimes(1);
  });

  it('does not fire twice within a single page load even for repeated evaluations', () => {
    const report = freshReportFn();
    report('pathfinder.interactive-learning-banner-experiment', { variant: 'treatment' });
    report('pathfinder.interactive-learning-banner-experiment', { variant: 'treatment' });
    report('pathfinder.interactive-learning-banner-experiment', { variant: 'treatment' });
    expect(mockReportAppInteraction).toHaveBeenCalledTimes(1);
  });

  it('re-fires when the user is reassigned to a different variant for the same flag', () => {
    let report = freshReportFn();
    report('pathfinder.interactive-learning-banner-experiment', { variant: 'control' });
    expect(mockReportAppInteraction).toHaveBeenCalledTimes(1);

    // Next page load, MTFF rerolls and assigns this user to treatment.
    report = freshReportFn();
    report('pathfinder.interactive-learning-banner-experiment', { variant: 'treatment' });
    expect(mockReportAppInteraction).toHaveBeenCalledTimes(2);
    expect(mockReportAppInteraction.mock.calls[1]?.[1].variant).toBe('treatment');
  });

  it('writes the marker under a key that includes the hostname (cross-stack isolation)', () => {
    const report = freshReportFn();
    report('pathfinder.interactive-learning-banner-experiment', { variant: 'treatment' });
    const writtenKey = Object.keys(localStorage).find((k) =>
      k.startsWith('grafana-pathfinder-experiment-exposure-reported-')
    );
    // Marker has shape `{prefix}{hostname}:{flag}:{variant}` — confirm the hostname segment is present
    // so two stacks on the same browser get independent dedup markers.
    expect(writtenKey).toMatch(
      /grafana-pathfinder-experiment-exposure-reported-.+:pathfinder\.interactive-learning-banner-experiment:treatment$/
    );
  });

  it('skips excluded variants entirely', () => {
    const report = freshReportFn();
    report('pathfinder.interactive-learning-banner-experiment', { variant: 'excluded' });
    expect(mockReportAppInteraction).not.toHaveBeenCalled();
    // No marker written either — re-evaluation on a future arm reassignment should fire.
    expect(localStorage.length).toBe(0);
  });

  it('skips boolean flags', () => {
    const report = freshReportFn();
    report('pathfinder.enabled', true);
    expect(mockReportAppInteraction).not.toHaveBeenCalled();
  });

  it('skips object flags that have no trackingKey', () => {
    const report = freshReportFn();
    report('pathfinder.no-tracking-key', { variant: 'treatment' });
    expect(mockReportAppInteraction).not.toHaveBeenCalled();
  });

  it('skips flags from other plugins (non-pathfinder prefix)', () => {
    const report = freshReportFn();
    report('grafana.some-flag', { variant: 'treatment' });
    expect(mockReportAppInteraction).not.toHaveBeenCalled();
  });
});

describe('reportFeatureFlagExposure', () => {
  // Exercises the standalone helper that both `TrackingHook.after` and the
  // local-override short-circuit in openfeature.ts call. Covers the same
  // filtering + dedup semantics as the hook tests above, but invoked directly.

  beforeEach(() => {
    localStorage.clear();
    mockReportAppInteraction.mockClear();
  });

  it('fires exposure for a treatment variant on first call', () => {
    const report = freshReportFn();
    report('pathfinder.interactive-learning-banner-experiment', {
      variant: 'treatment',
      pages: [],
      guideId: '',
    });
    expect(mockReportAppInteraction).toHaveBeenCalledTimes(1);
    expect(mockReportAppInteraction).toHaveBeenCalledWith('feature_flag_evaluated', {
      flag_key: 'pathfinder.interactive-learning-banner-experiment',
      flag_value: JSON.stringify({ variant: 'treatment', pages: [], guideId: '' }),
      tracking_key: 'interactive_learning_banner_experiment',
      variant: 'treatment',
    });
  });

  it('persists a marker so a fresh module instance does not re-fire', () => {
    let report = freshReportFn();
    report('pathfinder.interactive-learning-banner-experiment', { variant: 'treatment', pages: [] });
    expect(mockReportAppInteraction).toHaveBeenCalledTimes(1);

    report = freshReportFn();
    report('pathfinder.interactive-learning-banner-experiment', { variant: 'treatment', pages: [] });
    expect(mockReportAppInteraction).toHaveBeenCalledTimes(1);
  });

  it('dedups within a single page load even across repeated calls', () => {
    const report = freshReportFn();
    report('pathfinder.interactive-learning-banner-experiment', { variant: 'treatment', pages: [] });
    report('pathfinder.interactive-learning-banner-experiment', { variant: 'treatment', pages: [] });
    report('pathfinder.interactive-learning-banner-experiment', { variant: 'treatment', pages: [] });
    expect(mockReportAppInteraction).toHaveBeenCalledTimes(1);
  });

  it('re-fires when the variant for the same flag changes', () => {
    let report = freshReportFn();
    report('pathfinder.interactive-learning-banner-experiment', { variant: 'control' });
    expect(mockReportAppInteraction).toHaveBeenCalledTimes(1);

    report = freshReportFn();
    report('pathfinder.interactive-learning-banner-experiment', { variant: 'treatment' });
    expect(mockReportAppInteraction).toHaveBeenCalledTimes(2);
    expect(mockReportAppInteraction.mock.calls[1]?.[1].variant).toBe('treatment');
  });

  it('skips excluded variants', () => {
    const report = freshReportFn();
    report('pathfinder.interactive-learning-banner-experiment', { variant: 'excluded', pages: [] });
    expect(mockReportAppInteraction).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
  });

  it('skips prototype property names masquerading as variants', () => {
    const report = freshReportFn();
    report('pathfinder.interactive-learning-banner-experiment', { variant: 'toString', pages: [] });
    expect(mockReportAppInteraction).not.toHaveBeenCalled();
  });

  it('skips boolean flags (config, not experiment arms)', () => {
    const report = freshReportFn();
    report('pathfinder.enabled', true);
    expect(mockReportAppInteraction).not.toHaveBeenCalled();
  });

  it('skips object flags without a trackingKey', () => {
    const report = freshReportFn();
    report('pathfinder.no-tracking-key', { variant: 'treatment' });
    expect(mockReportAppInteraction).not.toHaveBeenCalled();
  });

  it('skips unknown / non-pathfinder flag keys', () => {
    const report = freshReportFn();
    report('grafana.some-flag', { variant: 'treatment' });
    report('pathfinder.does-not-exist', { variant: 'treatment' });
    expect(mockReportAppInteraction).not.toHaveBeenCalled();
  });
});

it('omits cohort names from enrollment exposure payloads', () => {
  localStorage.clear();
  mockReportAppInteraction.mockClear();
  const value = { variant: 'treatment', cohorts: ['private-cohort-name'] };
  freshReportFn()('pathfinder.interactive-learning-banner-experiment', value);
  expect(mockReportAppInteraction).toHaveBeenCalledTimes(1);
  expect(mockReportAppInteraction.mock.calls[0][1].flag_value).toBe('{"variant":"treatment"}');
});
