/**
 * Reporter tests for dependency-aware execution outcomes.
 *
 * A guide skipped because its prerequisite failed produces no step data, so it
 * must still be represented in the multi-guide JSON report or the report would
 * undercount and lose the skip reason relative to the console summary.
 */

import { mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import {
  E2E_REPORT_SCHEMA_VERSION,
  E2ETestReportSchema,
  MultiGuideReportSchema,
  type E2ETestReport,
} from './schemas/e2e-report.schema';
import {
  contentDigest,
  generateMultiGuideReport,
  generateReport,
  isReportSuccess,
  writeReport,
  type TestResultsData,
} from './e2e-reporter';

function ranGuide(id: string, opts: { failed?: boolean } = {}): TestResultsData {
  return {
    guide: { id, title: id, path: `${id}/content.json`, targetUrl: 'http://localhost:3000' },
    timestamp: '2026-01-01T00:00:00.000Z',
    results: [
      {
        stepId: 'step-1',
        status: opts.failed ? 'failed' : 'passed',
        durationMs: 10,
        currentUrl: '/',
        consoleErrors: [],
        skippable: false,
      },
    ],
    aborted: false,
  };
}

function skippedGuide(id: string, failedPrerequisite: string): TestResultsData {
  return {
    guide: { id, title: id, path: `${id}/content.json`, targetUrl: 'http://localhost:3000' },
    timestamp: '2026-01-01T00:00:00.000Z',
    results: [],
    aborted: true,
    abortReason: 'SKIPPED_PREREQ',
    abortMessage: `Prerequisite "${failedPrerequisite}" did not pass`,
  };
}

function unsupportedOnlyGuide(id: string): TestResultsData {
  return {
    guide: { id, title: id, path: `${id}/content.json`, targetUrl: 'http://localhost:3000' },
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
}

function provisioningFailedGuide(id: string): TestResultsData {
  return {
    guide: { id, title: id, path: `${id}/content.json`, targetUrl: 'https://learn.grafana.net/' },
    timestamp: '2026-01-01T00:00:00.000Z',
    results: [],
    aborted: true,
    abortReason: 'PROVISIONING_FAILED',
    abortMessage: 'Cloud target provisioning failed: terraform apply failed',
  };
}

describe('generateMultiGuideReport — dependency-skipped guides', () => {
  it('counts a skipped dependent without treating it as passed', () => {
    const report = generateMultiGuideReport([
      ranGuide('prometheus-grafana-101', { failed: true }),
      skippedGuide('loki-grafana-101', 'prometheus-grafana-101'),
    ]);

    // Both the failed prerequisite and the skipped dependent are represented.
    expect(report.summary.totalGuides).toBe(2);
    expect(report.summary.skippedGuides).toBe(1);
    expect(report.summary.passedGuides).toBe(0);

    const skippedResult = report.guides.find((g) => g.id === 'loki-grafana-101');
    expect(skippedResult).toMatchObject({ abortReason: 'SKIPPED_PREREQ', success: false });
  });

  it('reports zero skipped guides when none are skipped', () => {
    const report = generateMultiGuideReport([ranGuide('a'), ranGuide('b')]);

    expect(report.summary.totalGuides).toBe(2);
    expect(report.summary.skippedGuides).toBe(0);
    expect(report.guides.every((g) => g.abortReason === undefined)).toBe(true);
  });

  it('includes a schema-valid explicit metapackage selection', () => {
    const report = generateMultiGuideReport([ranGuide('only-milestone')], undefined, {
      id: 'single-milestone-path',
      type: 'path',
    });

    expect(report.selection).toEqual({ id: 'single-milestone-path', type: 'path' });
    expect(() => MultiGuideReportSchema.parse(report)).not.toThrow();
  });

  it('counts provisioning failures as failed guides', () => {
    const report = generateMultiGuideReport([ranGuide('a'), provisioningFailedGuide('cloud-guide')]);

    expect(report.summary.totalGuides).toBe(2);
    expect(report.summary.passedGuides).toBe(1);
    expect(report.summary.failedGuides).toBe(1);

    const failedResult = report.guides.find((g) => g.id === 'cloud-guide');
    expect(failedResult).toMatchObject({ abortReason: 'PROVISIONING_FAILED', success: false });
  });
});

describe('versioned report contract', () => {
  it('includes additive step-kind and non-gating unsupported coverage', () => {
    const data = ranGuide('mixed-guide');
    data.results[0]!.stepKind = 'plain';
    data.coverage = {
      contractSource: 'current',
      rendered: 2,
      supported: 1,
      executed: 1,
      unsupported: 1,
      unsupportedSteps: [{ stepKind: 'quiz', stepId: 'quiz-1' }],
    };

    const report = generateReport(data);

    expect(report.outcome).toBe('passed');
    expect(report.steps[0]!.stepKind).toBe('plain');
    expect(report.coverage).toEqual(data.coverage);
    expect(() => E2ETestReportSchema.parse(report)).not.toThrow();
  });

  it('keeps per-guide coverage in multi-guide reports without changing guide outcomes', () => {
    const covered = ranGuide('covered');
    covered.coverage = {
      contractSource: 'legacy',
      rendered: 1,
      supported: 1,
      executed: 1,
      unsupported: 0,
      unsupportedSteps: [],
    };

    const report = generateMultiGuideReport([covered, ranGuide('other')]);

    expect(report.summary.passedGuides).toBe(2);
    expect(report.reports[0]!.coverage).toEqual(covered.coverage);
    expect(() => MultiGuideReportSchema.parse(report)).not.toThrow();
  });

  it('preserves coverage and the reason for an unsupported-only skipped guide', () => {
    const data = unsupportedOnlyGuide('unsupported-only');

    const report = generateReport(data);

    expect(report).toMatchObject({
      outcome: 'skipped',
      errorMessage: data.errorMessage,
      coverage: data.coverage,
    });
    expect(report.errorCode).toBeUndefined();
    expect(() => E2ETestReportSchema.parse(report)).not.toThrow();
  });

  it('counts an unsupported-only guide as skipped in a multi-guide report', () => {
    const data = unsupportedOnlyGuide('unsupported-only');

    const report = generateMultiGuideReport([data]);

    expect(report.outcome).toBe('skipped');
    expect(report.summary).toMatchObject({
      totalGuides: 1,
      passedGuides: 0,
      failedGuides: 0,
      skippedGuides: 1,
    });
    expect(report.reports[0]).toMatchObject({
      outcome: 'skipped',
      coverage: data.coverage,
    });
    expect(() => MultiGuideReportSchema.parse(report)).not.toThrow();
  });

  it('includes normalized outcome, provenance, target, timestamps, and content digest', () => {
    const report = generateReport({
      ...ranGuide('always-passes'),
      guide: {
        ...ranGuide('always-passes').guide,
        contentDigest: contentDigest('fixture'),
        sourceUrl: 'https://cdn.example/always-passes/content.json',
      },
      startedAt: '2026-01-01T00:00:00.000Z',
      endedAt: '2026-01-01T00:00:01.000Z',
    });

    expect(report).toMatchObject({
      schemaVersion: E2E_REPORT_SCHEMA_VERSION,
      outcome: 'passed',
      startedAt: '2026-01-01T00:00:00.000Z',
      endedAt: '2026-01-01T00:00:01.000Z',
      target: { url: 'http://localhost:3000' },
      runner: { name: 'pathfinder-e2e-runner' },
      guide: {
        sourceUrl: 'https://cdn.example/always-passes/content.json',
        contentDigest: 'sha256:f16d05ec6b29248d2c61adb1e9263f78e4f7bace1b955014a2d17872cfe4064d',
      },
    });
  });

  it('keeps the UI locale and the content locale through schema validation', () => {
    const data = ranGuide('translated');
    const report = generateReport({ ...data, uiLocale: 'unknown', guide: { ...data.guide, contentLocale: 'ja' } });
    const plain = generateReport(data);

    expect(E2ETestReportSchema.parse(report)).toMatchObject({
      target: { uiLocale: 'unknown' },
      guide: { contentLocale: 'ja' },
    });
    expect(plain.target).not.toHaveProperty('uiLocale');
    expect(plain.guide).not.toHaveProperty('contentLocale');
  });

  it('generated reports validate against the Zod schema', () => {
    const pass = generateReport(ranGuide('always-passes'));
    const fail = generateReport(ranGuide('always-fails', { failed: true }));

    expect(() => E2ETestReportSchema.parse(pass)).not.toThrow();
    expect(() => E2ETestReportSchema.parse(fail)).not.toThrow();
    expect(pass.outcome).toBe('passed');
    expect(fail.outcome).toBe('failed');
    expect(fail.errorCode).toBe('MANDATORY_FAILURE');
  });

  it('includes typed fatal transition metadata', () => {
    const report = generateReport({
      ...ranGuide('transition-failed'),
      outcome: 'infrastructure_error',
      errorCode: 'TRANSITION_FAILED',
      transitionKind: 'tab-close-failed',
      errorMessage: 'The prior guide tab did not close',
      results: [],
      aborted: true,
    });

    expect(report).toMatchObject({
      schemaVersion: E2E_REPORT_SCHEMA_VERSION,
      outcome: 'infrastructure_error',
      errorCode: 'TRANSITION_FAILED',
      transitionKind: 'tab-close-failed',
    });
    expect(() => E2ETestReportSchema.parse(report)).not.toThrow();
    expect(E2ETestReportSchema.safeParse({ ...report, transitionKind: 'unknown-transition' }).success).toBe(false);
  });

  it('accepts a current report without transitionKind', () => {
    const report = generateReport({
      ...ranGuide('missing-report'),
      outcome: 'infrastructure_error',
      errorCode: 'REPORT_MISSING',
      errorMessage: 'The runner did not write a report',
      results: [],
      aborted: true,
    });

    expect(report.transitionKind).toBeUndefined();
    expect(() => E2ETestReportSchema.parse(report)).not.toThrow();
  });
});

describe('report outcome classification', () => {
  it('does not treat an explicit infrastructure outcome as successful', () => {
    const report = generateReport({
      guide: { id: 'capacity', title: 'capacity', path: 'capacity/content.json' },
      timestamp: '2026-01-01T00:00:00.000Z',
      outcome: 'infrastructure_error',
      errorCode: 'NO_CAPACITY',
      errorMessage: 'No hot stack is available',
      results: [],
      aborted: true,
      abortReason: 'PROVISIONING_FAILED',
    });

    expect(report).toMatchObject({
      outcome: 'infrastructure_error',
      errorCode: 'NO_CAPACITY',
      abortReason: 'PROVISIONING_FAILED',
    });
    expect(isReportSuccess(report)).toBe(false);
  });

  it('assigns UNKNOWN when an infrastructure report has no specific code', () => {
    const report = generateReport({
      guide: { id: 'browser-closed', title: 'browser-closed', path: 'browser-closed/content.json' },
      timestamp: '2026-01-01T00:00:00.000Z',
      outcome: 'infrastructure_error',
      errorMessage: 'The browser disconnected during step execution.',
      results: [],
      aborted: true,
    });

    expect(report.errorCode).toBe('UNKNOWN');
  });

  it('keeps auth-expired reports out of the passed multi-guide count', () => {
    const report = generateMultiGuideReport([
      {
        guide: { id: 'auth-guide', title: 'auth-guide', path: 'auth-guide/content.json' },
        timestamp: '2026-01-01T00:00:00.000Z',
        outcome: 'aborted',
        errorCode: 'AUTH_EXPIRED',
        errorMessage: 'Session expired',
        results: [],
        aborted: true,
        abortReason: 'AUTH_EXPIRED',
      },
    ]);

    expect(report.summary).toMatchObject({
      passedGuides: 0,
      failedGuides: 0,
      authExpiredGuides: 1,
    });
  });
});

describe('writeReport self-validation', () => {
  let dir: string;
  let errorSpy: jest.SpyInstance;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'e2e-report-'));
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    errorSpy.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  });

  it('writes a normalized report and strips unknown keys', () => {
    const report = { ...generateReport(ranGuide('always-passes')), bogusField: 'nope' } as unknown as E2ETestReport;
    const out = join(dir, 'report.json');

    const schemaValid = writeReport(report, out);

    const written = JSON.parse(readFileSync(out, 'utf-8'));
    expect(written.bogusField).toBeUndefined();
    expect(written.outcome).toBe('passed');
    expect(schemaValid).toBe(true);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('still writes a diagnostic report when validation fails', () => {
    const invalid = {
      schemaVersion: E2E_REPORT_SCHEMA_VERSION,
      outcome: 'not-a-real-outcome',
    } as unknown as E2ETestReport;
    const out = join(dir, 'report.json');

    const schemaValid = writeReport(invalid, out);

    const written = JSON.parse(readFileSync(out, 'utf-8'));
    expect(written.outcome).toBe('not-a-real-outcome');
    expect(schemaValid).toBe(false);
    expect(errorSpy).toHaveBeenCalled();
  });
});

describe('mutation authorization report evidence', () => {
  it('preserves authorization and side-effect evidence in single and nested reports', () => {
    const data = ranGuide('mutating-guide');
    data.guide.targetUrl = 'https://docs.example/';
    data.guide.sideEffects = { level: 'mutating', reasons: [] };
    data.mutationAuthorization = { hostname: 'docs.example', source: 'cli-explicit-host' };
    const single = generateReport(data);
    expect(E2ETestReportSchema.safeParse(single).success).toBe(true);
    expect(single.target.mutationAuthorization).toEqual(data.mutationAuthorization);
    expect(single.guide.sideEffects?.level).toBe('mutating');
    const multi = generateMultiGuideReport([data]);
    expect(MultiGuideReportSchema.safeParse(multi).success).toBe(true);
    expect(multi.reports[0]?.target.mutationAuthorization).toEqual(data.mutationAuthorization);
    expect(generateReport(ranGuide('readonly-guide')).target).not.toHaveProperty('mutationAuthorization');
  });

  it.each([
    { hostname: 'https://docs.example', source: 'cli-explicit-host' },
    { hostname: 'DOCS.EXAMPLE', source: 'cli-explicit-host' },
    { hostname: 'docs.example', source: 'metadata' },
    { hostname: 'docs.example' },
    true,
  ])('rejects malformed authorization evidence %j', (evidence) => {
    const report = generateReport(ranGuide('guide'));
    expect(
      E2ETestReportSchema.safeParse({ ...report, target: { ...report.target, mutationAuthorization: evidence } })
        .success
    ).toBe(false);
  });
});
