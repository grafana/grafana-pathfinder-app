/** @jest-environment node */

import {
  createMinimalResultsData,
  generateMultiGuideReport,
  type TestResultsData,
} from '../../../src/cli/e2e/e2e-reporter';
import type { E2EChainInput } from '../../../src/cli/e2e/e2e-runner-contract';
import { MultiGuideReportSchema } from '../../../src/cli/e2e/schemas/e2e-report.schema';
import { FatalTransitionError } from './guide-runner/transition-error';
import { resolveMilestoneTransition, runSharedGuideChain } from './shared-chain';

function input(): E2EChainInput {
  return {
    targetUrl: 'http://localhost:3000/',
    options: {
      artifactsDir: '/tmp/artifacts',
      alwaysScreenshot: false,
      verbose: false,
    },
    guides: [
      { id: 'first', path: '/first.json', content: '{"title":"First"}', dependencies: [] },
      { id: 'second', path: '/second.json', content: '{"title":"Second"}', dependencies: [] },
      { id: 'dependent', path: '/dependent.json', content: '{"title":"Dependent"}', dependencies: ['first'] },
    ],
  };
}

function result(id: string, outcome: TestResultsData['outcome'] = 'passed'): TestResultsData {
  return createMinimalResultsData({
    guide: { id, title: id, path: `/${id}.json`, targetUrl: 'http://localhost:3000/' },
    outcome: outcome ?? 'passed',
    errorCode: outcome === 'passed' ? 'UNKNOWN' : 'MANDATORY_FAILURE',
    errorMessage: outcome === 'passed' ? '' : 'failed',
  });
}

describe('shared guide chain', () => {
  it('keeps the page for a later milestone without an authored location', () => {
    expect(
      resolveMilestoneTransition('http://localhost:3000', 'http://localhost:3000/wizard?step=2', undefined, false)
    ).toEqual({
      startingLocation: '/wizard?step=2',
      navigateToStartingLocation: false,
    });
  });

  it('navigates to a different authored location but not to a matching one', () => {
    expect(
      resolveMilestoneTransition('http://localhost:3000', 'http://localhost:3000/wizard?step=2', '/dashboards', false)
    ).toEqual({ startingLocation: '/dashboards', navigateToStartingLocation: true });
    expect(
      resolveMilestoneTransition('http://localhost:3000', 'http://localhost:3000/dashboards', '/dashboards', false)
    ).toEqual({ startingLocation: '/dashboards', navigateToStartingLocation: false });
  });

  it('always navigates the first runnable milestone', () => {
    expect(
      resolveMilestoneTransition('http://localhost:3000', 'http://localhost:3000/dashboards', undefined, true)
    ).toEqual({
      startingLocation: '/',
      navigateToStartingLocation: true,
    });
  });

  it('accepts a blank page before the first milestone navigation', () => {
    expect(resolveMilestoneTransition('http://localhost:3000', 'about:blank', undefined, true)).toEqual({
      startingLocation: '/',
      navigateToStartingLocation: true,
    });
  });

  it('continues a soft-ordered milestone and skips only the blocked dependency', async () => {
    const runGuide = jest
      .fn()
      .mockResolvedValueOnce(result('first', 'failed'))
      .mockResolvedValueOnce(result('second', 'passed'));
    const publish = jest.fn();

    const outcome = await runSharedGuideChain(input(), {
      currentUrl: () => 'http://localhost:3000/current',
      browserSessionEnded: () => false,
      runGuide,
      publish,
    });

    expect(runGuide.mock.calls.map(([guide]) => guide.id)).toEqual(['first', 'second']);
    expect(outcome.results.map((item) => [item.guide.id, item.outcome, item.abortReason])).toEqual([
      ['first', 'failed', undefined],
      ['second', 'passed', undefined],
      ['dependent', 'skipped', 'SKIPPED_PREREQ'],
    ]);
    expect(publish).toHaveBeenCalledTimes(3);
  });

  it('puts the UI locale in each report of a guide that ran, also when the guide fails', async () => {
    let uiLocale: string | undefined;

    const outcome = await runSharedGuideChain(input(), {
      currentUrl: () => 'http://localhost:3000/current',
      uiLocale: () => uiLocale,
      browserSessionEnded: () => false,
      runGuide: async (guide) => {
        uiLocale = 'ja-JP';
        if (guide.id === 'first') {
          throw new Error('The guide panel did not open');
        }
        return result(guide.id);
      },
      publish: jest.fn(),
    });
    const report = generateMultiGuideReport(outcome.results, undefined, { id: 'test-path', type: 'path' });

    expect(report.reports.map((item) => [item.guide.id, item.target.uiLocale])).toEqual([
      ['first', 'ja-JP'],
      ['second', 'ja-JP'],
      ['dependent', undefined],
    ]);
  });

  it('preserves an unsupported-only report and skips its dependent', async () => {
    const unsupportedOnly: TestResultsData = {
      guide: { id: 'first', title: 'First', path: '/first.json', targetUrl: 'http://localhost:3000/' },
      timestamp: '2026-01-01T00:00:00.000Z',
      outcome: 'skipped',
      errorMessage: 'No executable steps found. Unsupported kinds: quiz',
      results: [],
      coverage: {
        contractSource: 'current',
        rendered: 1,
        supported: 0,
        executed: 0,
        unsupported: 1,
        unsupportedSteps: [{ stepKind: 'quiz', stepId: 'quiz-1' }],
      },
      aborted: false,
    };
    const runGuide = jest.fn().mockResolvedValueOnce(unsupportedOnly).mockResolvedValueOnce(result('second', 'passed'));

    const outcome = await runSharedGuideChain(input(), {
      currentUrl: () => 'http://localhost:3000/current',
      browserSessionEnded: () => false,
      runGuide,
      publish: jest.fn(),
    });

    expect(runGuide.mock.calls.map(([guide]) => guide.id)).toEqual(['first', 'second']);
    expect(outcome.results.map((item) => [item.guide.id, item.outcome, item.abortReason])).toEqual([
      ['first', 'skipped', undefined],
      ['second', 'passed', undefined],
      ['dependent', 'skipped', 'SKIPPED_PREREQ'],
    ]);
    expect(outcome.results[0]!.coverage).toEqual(unsupportedOnly.coverage);

    const report = generateMultiGuideReport(outcome.results);
    expect(report.summary).toMatchObject({ passedGuides: 1, failedGuides: 0, skippedGuides: 2 });
    expect(report.reports[0]!.coverage).toEqual(unsupportedOnly.coverage);
    expect(MultiGuideReportSchema.safeParse(report).success).toBe(true);
  });

  it('continues after a pre-tab guide-load error while the browser session remains available', async () => {
    const runGuide = jest
      .fn()
      .mockRejectedValueOnce(new Error('Guide steps did not render'))
      .mockResolvedValueOnce(result('second', 'passed'));

    const outcome = await runSharedGuideChain(input(), {
      currentUrl: () => 'http://localhost:3000/current',
      browserSessionEnded: () => false,
      runGuide,
      publish: jest.fn(),
    });

    expect(runGuide.mock.calls.map(([guide]) => guide.id)).toEqual(['first', 'second']);
    expect(outcome.results.map((item) => [item.guide.id, item.outcome, item.errorCode])).toEqual([
      ['first', 'infrastructure_error', 'REPORT_MISSING'],
      ['second', 'passed', 'UNKNOWN'],
      ['dependent', 'skipped', 'SKIPPED_PREREQ'],
    ]);
  });

  it('stops after a fatal transition while the browser session remains available', async () => {
    const runGuide = jest
      .fn()
      .mockRejectedValueOnce(new FatalTransitionError('reset-ambiguous', 'The previous tab reset is ambiguous'));

    const outcome = await runSharedGuideChain(input(), {
      currentUrl: () => 'http://localhost:3000/current',
      browserSessionEnded: () => false,
      runGuide,
      publish: jest.fn(),
    });

    expect(runGuide).toHaveBeenCalledTimes(1);
    expect(outcome.results.map((item) => [item.guide.id, item.outcome, item.errorCode, item.transitionKind])).toEqual([
      ['first', 'infrastructure_error', 'TRANSITION_FAILED', 'reset-ambiguous'],
      ['second', 'infrastructure_error', 'TRANSITION_FAILED', 'reset-ambiguous'],
      ['dependent', 'infrastructure_error', 'TRANSITION_FAILED', 'reset-ambiguous'],
    ]);
    expect(outcome.results.slice(1).every((item) => item.errorMessage?.includes('fatal shared-browser'))).toBe(true);
  });

  it('stops after a guide error when the browser session ended', async () => {
    const runGuide = jest.fn().mockRejectedValueOnce(new Error('The browser context closed'));

    const outcome = await runSharedGuideChain(input(), {
      currentUrl: () => 'http://localhost:3000/current',
      browserSessionEnded: () => true,
      runGuide,
      publish: jest.fn(),
    });

    expect(runGuide).toHaveBeenCalledTimes(1);
    expect(outcome.results).toHaveLength(3);
    expect(outcome.results.every((item) => item.outcome === 'infrastructure_error')).toBe(true);
  });

  it('aborts remaining milestones after authentication expiry', async () => {
    const authResult = createMinimalResultsData({
      guide: { id: 'first', title: 'First', path: '/first.json' },
      outcome: 'aborted',
      errorCode: 'AUTH_EXPIRED',
      errorMessage: 'Session expired',
      abortReason: 'AUTH_EXPIRED',
    });

    const outcome = await runSharedGuideChain(input(), {
      currentUrl: () => 'http://localhost:3000/current',
      browserSessionEnded: () => false,
      runGuide: jest.fn().mockResolvedValue(authResult),
      publish: jest.fn(),
    });

    expect(outcome.authExpired).toBe(true);
    expect(outcome.results).toHaveLength(3);
    expect(outcome.results.slice(1).every((item) => item.results.length === 0)).toBe(true);
    expect(outcome.results.slice(1).every((item) => item.errorCode === 'AUTH_EXPIRED')).toBe(true);
  });

  it('writes zero-step infrastructure results after browser-session loss', async () => {
    const infrastructureResult = createMinimalResultsData({
      guide: { id: 'first', title: 'First', path: '/first.json' },
      outcome: 'infrastructure_error',
      errorCode: 'REPORT_MISSING',
      errorMessage: 'The browser context closed.',
    });

    const outcome = await runSharedGuideChain(input(), {
      currentUrl: () => 'http://localhost:3000/current',
      browserSessionEnded: () => true,
      runGuide: jest.fn().mockResolvedValue(infrastructureResult),
      publish: jest.fn(),
    });

    expect(outcome.results).toHaveLength(3);
    expect(outcome.results.slice(1).every((item) => item.outcome === 'infrastructure_error')).toBe(true);
    expect(outcome.results.slice(1).every((item) => item.results.length === 0)).toBe(true);
  });

  it('keeps one existing report per milestone in plan order', async () => {
    const outcome = await runSharedGuideChain(input(), {
      currentUrl: () => 'http://localhost:3000/current',
      browserSessionEnded: () => false,
      runGuide: (guide) => Promise.resolve(result(guide.id)),
      publish: jest.fn(),
    });

    const report = generateMultiGuideReport(outcome.results, undefined, { id: 'test-path', type: 'path' });

    expect(report.schemaVersion).toBe('1.3.0');
    expect(report.reports.map((item) => item.guide.id)).toEqual(['first', 'second', 'dependent']);
    expect(MultiGuideReportSchema.safeParse(report).success).toBe(true);
  });
});
