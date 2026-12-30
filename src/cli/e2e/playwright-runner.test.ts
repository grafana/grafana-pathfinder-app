/** @jest-environment node */

import { spawn } from 'child_process';
import { EventEmitter } from 'events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';

import { ExitCode } from './exit-codes';
import {
  findRunnerRoot,
  processPlaywrightChainResults,
  processPlaywrightResults,
  resolveStartingUrl,
  runPlaywrightChain,
  runPlaywrightTests,
  type RunChainGuide,
} from './playwright-runner';
import { createMinimalResultsData, type TestResultsData } from './e2e-reporter';

jest.mock('child_process', () => ({
  spawn: jest.fn(),
}));

const spawnMock = spawn as jest.MockedFunction<typeof spawn>;

describe('findRunnerRoot', () => {
  let tempRoot: string;

  beforeEach(() => {
    tempRoot = mkdtempSync(join(tmpdir(), 'pathfinder-runner-root-'));
  });

  it('preserves a nonzero process exit after every milestone reports a pass', () => {
    const tempRoot = mkdtempSync(join(tmpdir(), 'pathfinder-chain-process-failure-'));
    const processGuides: RunChainGuide[] = [
      { id: 'first', guide: { path: '/first.json', content: '{"title":"First"}' }, dependencies: [] },
      { id: 'second', guide: { path: '/second.json', content: '{"title":"Second"}' }, dependencies: [] },
    ];
    try {
      const paths = {
        abortFilePath: join(tempRoot, 'abort.json'),
        resultsFilePath: join(tempRoot, 'results.json'),
        traceOutputFilePath: join(tempRoot, 'trace.txt'),
      };
      const passingResults = processGuides.map((guide) =>
        createMinimalResultsData({
          guide: { id: guide.id, title: guide.id, path: guide.guide.path },
          outcome: 'passed',
          errorCode: 'UNKNOWN',
          errorMessage: '',
        })
      );
      writeFileSync(paths.resultsFilePath, JSON.stringify(passingResults));

      const result = processPlaywrightChainResults(
        7,
        { trace: false, targetUrl: 'http://localhost:3000' },
        paths,
        processGuides
      );

      expect(result).toMatchObject({ success: false, exitCode: ExitCode.TEST_FAILURE });
      expect(result.resultsData[0]).toMatchObject({ outcome: 'passed' });
      expect(result.resultsData[1]).toMatchObject({
        outcome: 'infrastructure_error',
        errorCode: 'UNKNOWN',
        aborted: true,
        errorMessage: expect.stringContaining('exited with code 7'),
      });
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true });
  });

  it('finds the runner root from the compiled CLI layout', () => {
    const compiledModuleDir = join(tempRoot, 'dist', 'cli', 'cli', 'e2e');
    const runnerTestDir = join(tempRoot, 'tests', 'e2e-runner');
    mkdirSync(compiledModuleDir, { recursive: true });
    mkdirSync(runnerTestDir, { recursive: true });
    writeFileSync(join(tempRoot, 'package.json'), '{}');
    writeFileSync(join(runnerTestDir, 'playwright.config.ts'), '');
    writeFileSync(join(runnerTestDir, 'guide-runner.spec.ts'), '');
    writeFileSync(join(runnerTestDir, 'shared-guide-runner.spec.ts'), '');

    expect(findRunnerRoot(compiledModuleDir)).toBe(tempRoot);
  });
});

describe('shared Playwright chain', () => {
  const guides: RunChainGuide[] = [
    {
      id: 'first',
      guide: { path: '/tmp/first/content.json', content: '{"id":"first","title":"First","blocks":[]}' },
      dependencies: [],
      authoredStartingLocation: '/dashboards',
    },
    {
      id: 'second',
      guide: { path: '/tmp/second/content.json', content: '{"id":"second","title":"Second","blocks":[]}' },
      dependencies: ['first'],
    },
  ];

  afterEach(() => {
    jest.resetAllMocks();
  });

  it('uses one Playwright spawn for all milestones', async () => {
    const child = new EventEmitter();
    spawnMock.mockImplementation((_command, _args, spawnOptions) => {
      const env = (spawnOptions as { env?: NodeJS.ProcessEnv }).env;
      const input = JSON.parse(readFileSync(env?.E2E_CHAIN_INPUT_PATH as string, 'utf-8')) as {
        guides: unknown[];
        bearerToken?: unknown;
      };
      expect(input.guides).toHaveLength(2);
      expect(input.bearerToken).toBeUndefined();
      queueMicrotask(() => child.emit('close', 1));
      return child as never;
    });

    const result = await runPlaywrightChain(guides, {
      targetUrl: 'http://localhost:3000',
      verbose: false,
      trace: false,
      headed: false,
      artifacts: 'artifacts',
      alwaysScreenshot: false,
    });

    expect(spawnMock).toHaveBeenCalledTimes(1);
    expect(spawnMock.mock.calls[0]?.[1]).toEqual(
      expect.arrayContaining([expect.stringContaining('shared-guide-runner.spec.ts')])
    );
    expect(result.resultsData.map((item) => item.guide.id)).toEqual(['first', 'second']);
  });

  it('keeps bearer tokens out of the chain input and disables tracing', async () => {
    const child = new EventEmitter();
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    spawnMock.mockImplementation((_command, _args, spawnOptions) => {
      const env = (spawnOptions as { env?: NodeJS.ProcessEnv }).env;
      expect(readFileSync(env?.E2E_CHAIN_INPUT_PATH as string, 'utf-8')).not.toContain('test-token');
      expect(env?.GRAFANA_TOKEN).toBe('test-token');
      queueMicrotask(() => child.emit('close', 1));
      return child as never;
    });

    try {
      await runPlaywrightChain(guides, {
        targetUrl: 'https://play.grafana.org',
        verbose: false,
        trace: true,
        headed: false,
        artifacts: 'artifacts',
        alwaysScreenshot: false,
        token: 'test-token',
      });

      expect(spawnMock.mock.calls[0]?.[1]).not.toContain('--trace');
      expect(warnSpy).toHaveBeenCalledWith(
        '   ⚠ Trace disabled for bearer-token authentication because traces can contain credentials'
      );
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('retains an incremental result and fills only missing milestones', () => {
    const tempRoot = mkdtempSync(join(tmpdir(), 'pathfinder-chain-results-'));
    try {
      const first = createMinimalResultsData({
        guide: { id: 'first', title: 'First', path: '/tmp/first/content.json' },
        outcome: 'passed',
        errorCode: 'UNKNOWN',
        errorMessage: '',
      });
      const paths = {
        abortFilePath: join(tempRoot, 'abort.json'),
        resultsFilePath: join(tempRoot, 'results.json'),
        traceOutputFilePath: join(tempRoot, 'trace.txt'),
      };
      writeFileSync(paths.resultsFilePath, JSON.stringify([first]));

      const result = processPlaywrightChainResults(
        1,
        { trace: false, targetUrl: 'http://localhost:3000' },
        paths,
        guides
      );

      expect(result.resultsData[0]).toEqual(first);
      expect(result.resultsData[1]).toMatchObject({
        outcome: 'infrastructure_error',
        errorCode: 'REPORT_MISSING',
        results: [],
      });
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('fills missing milestones with authentication results after an auth abort', () => {
    const tempRoot = mkdtempSync(join(tmpdir(), 'pathfinder-chain-auth-'));
    try {
      const paths = {
        abortFilePath: join(tempRoot, 'abort.json'),
        resultsFilePath: join(tempRoot, 'results.json'),
        traceOutputFilePath: join(tempRoot, 'trace.txt'),
      };
      writeFileSync(paths.abortFilePath, JSON.stringify({ abortReason: 'AUTH_EXPIRED', message: 'Expired' }));

      const result = processPlaywrightChainResults(
        1,
        { trace: false, targetUrl: 'http://localhost:3000' },
        paths,
        guides
      );

      expect(result.exitCode).toBe(ExitCode.AUTH_FAILURE);
      expect(result.resultsData.every((item) => item.errorCode === 'AUTH_EXPIRED')).toBe(true);
      expect(result.resultsData.every((item) => item.results.length === 0)).toBe(true);
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('copies transition metadata to missing milestones during partial-result recovery', () => {
    const tempRoot = mkdtempSync(join(tmpdir(), 'pathfinder-chain-transition-'));
    try {
      const transitionFailure = createMinimalResultsData({
        guide: { id: 'first', title: 'First', path: '/first.json' },
        outcome: 'infrastructure_error',
        errorCode: 'TRANSITION_FAILED',
        transitionKind: 'reset-ambiguous',
        errorMessage: 'The reset failed',
      });
      const paths = {
        abortFilePath: join(tempRoot, 'abort.json'),
        resultsFilePath: join(tempRoot, 'results.json'),
        traceOutputFilePath: join(tempRoot, 'trace.txt'),
      };
      writeFileSync(paths.resultsFilePath, JSON.stringify([transitionFailure]));

      const result = processPlaywrightChainResults(
        1,
        { trace: false, targetUrl: 'http://localhost:3000' },
        paths,
        guides
      );

      expect(result.resultsData[1]).toMatchObject({
        outcome: 'infrastructure_error',
        errorCode: 'TRANSITION_FAILED',
        transitionKind: 'reset-ambiguous',
        errorMessage: 'A fatal shared-browser transition error stopped this milestone before it started.',
        results: [],
      });
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('gives authentication expiry precedence over a prior transition failure', () => {
    const tempRoot = mkdtempSync(join(tmpdir(), 'pathfinder-chain-auth-transition-'));
    try {
      const transitionFailure = createMinimalResultsData({
        guide: { id: 'first', title: 'First', path: '/first.json' },
        outcome: 'infrastructure_error',
        errorCode: 'TRANSITION_FAILED',
        transitionKind: 'reset-ambiguous',
        errorMessage: 'The reset failed',
      });
      const paths = {
        abortFilePath: join(tempRoot, 'abort.json'),
        resultsFilePath: join(tempRoot, 'results.json'),
        traceOutputFilePath: join(tempRoot, 'trace.txt'),
      };
      writeFileSync(paths.resultsFilePath, JSON.stringify([transitionFailure]));
      writeFileSync(paths.abortFilePath, JSON.stringify({ abortReason: 'AUTH_EXPIRED', message: 'Expired' }));

      const result = processPlaywrightChainResults(
        1,
        { trace: false, targetUrl: 'http://localhost:3000' },
        paths,
        guides
      );

      expect(result.exitCode).toBe(ExitCode.AUTH_FAILURE);
      expect(result.resultsData[0]).toEqual(transitionFailure);
      expect(result.resultsData[1]).toMatchObject({
        outcome: 'aborted',
        errorCode: 'AUTH_EXPIRED',
        errorMessage: 'Expired',
        abortReason: 'AUTH_EXPIRED',
        results: [],
      });
      expect(result.resultsData[1]?.transitionKind).toBeUndefined();
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});

describe('resolveStartingUrl', () => {
  it('resolves a relative manifest location against the selected target', () => {
    expect(resolveStartingUrl('https://play.grafana.org/', '/d/example/example?orgId=1')).toBe(
      'https://play.grafana.org/d/example/example?orgId=1'
    );
  });

  it('rejects a starting location on another origin', () => {
    expect(() => resolveStartingUrl('https://play.grafana.org/', 'https://example.com/')).toThrow(/same origin/i);
  });

  it('rejects non-HTTP protocols', () => {
    expect(() => resolveStartingUrl('https://play.grafana.org/', 'javascript:alert(1)')).toThrow(/protocol/i);
  });

  it('defaults an empty starting location to the target root', () => {
    expect(resolveStartingUrl('http://localhost:3000', '')).toBe('http://localhost:3000/');
  });

  it('preserves query parameters and fragments', () => {
    expect(resolveStartingUrl('http://localhost:3000', '/explore?orgId=1#panel-2')).toBe(
      'http://localhost:3000/explore?orgId=1#panel-2'
    );
  });

  it('rejects malformed absolute URLs', () => {
    expect(() => resolveStartingUrl('http://localhost:3000', 'http://[invalid')).toThrow();
  });
});

describe('processPlaywrightResults', () => {
  let tempRoot: string;

  beforeEach(() => {
    tempRoot = mkdtempSync(join(tmpdir(), 'pathfinder-results-'));
  });

  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true });
  });

  function filePaths() {
    return {
      abortFilePath: join(tempRoot, 'abort.json'),
      resultsFilePath: join(tempRoot, 'results.json'),
      traceOutputFilePath: join(tempRoot, 'trace-path.txt'),
    };
  }

  it('maps an AUTH_EXPIRED abort to the authentication failure exit code', () => {
    const paths = filePaths();
    writeFileSync(paths.abortFilePath, JSON.stringify({ abortReason: 'AUTH_EXPIRED', message: 'Session expired' }));

    expect(processPlaywrightResults(1, { trace: false }, paths)).toMatchObject({
      success: false,
      exitCode: ExitCode.AUTH_FAILURE,
      abortReason: 'AUTH_EXPIRED',
      abortMessage: 'Session expired',
      errorCode: 'AUTH_EXPIRED',
    });
  });

  it('maps other valid abort reasons to the test failure exit code', () => {
    const paths = filePaths();
    writeFileSync(paths.abortFilePath, JSON.stringify({ abortReason: 'MANDATORY_FAILURE', message: 'Step failed' }));

    expect(processPlaywrightResults(1, { trace: false }, paths)).toMatchObject({
      success: false,
      exitCode: ExitCode.TEST_FAILURE,
      abortReason: 'MANDATORY_FAILURE',
      abortMessage: 'Step failed',
      errorCode: 'MANDATORY_FAILURE',
    });
  });

  it('reports a missing results file without throwing', () => {
    const paths = filePaths();

    expect(processPlaywrightResults(1, { trace: false }, paths)).toMatchObject({
      success: false,
      exitCode: ExitCode.TEST_FAILURE,
      errorCode: 'REPORT_MISSING',
    });
  });

  it('preserves an unsupported-only skipped result as a successful process result', () => {
    const paths = filePaths();
    const resultsData = {
      guide: { id: 'unsupported', title: 'Unsupported', path: '/unsupported.json' },
      timestamp: '2026-01-01T00:00:00.000Z',
      outcome: 'skipped' as const,
      errorMessage: 'No executable steps found. Unsupported kinds: quiz',
      results: [],
      coverage: {
        contractSource: 'current' as const,
        rendered: 1,
        supported: 0,
        executed: 0,
        unsupported: 1,
        unsupportedSteps: [{ stepKind: 'quiz', stepId: 'quiz-1' }],
      },
      aborted: false,
    };
    writeFileSync(paths.resultsFilePath, JSON.stringify(resultsData));

    expect(processPlaywrightResults(0, { trace: false }, paths)).toEqual({
      success: true,
      exitCode: ExitCode.SUCCESS,
      traceFile: undefined,
      resultsData,
    });
  });

  it('ignores structurally invalid abort metadata', () => {
    const paths = filePaths();
    writeFileSync(paths.abortFilePath, JSON.stringify({ abortReason: 'NOT_A_REAL_REASON' }));

    expect(processPlaywrightResults(1, { trace: false }, paths)).toMatchObject({
      success: false,
      exitCode: ExitCode.TEST_FAILURE,
      errorCode: 'REPORT_MISSING',
    });
  });

  it('ignores malformed abort metadata and falls back to the process result', () => {
    const paths = filePaths();
    writeFileSync(paths.abortFilePath, '{not-json');

    expect(processPlaywrightResults(1, { trace: false }, paths)).toMatchObject({
      success: false,
      exitCode: ExitCode.TEST_FAILURE,
      errorCode: 'REPORT_MISSING',
    });
  });

  it('returns the trace path only when trace collection is enabled', () => {
    const paths = filePaths();
    writeFileSync(paths.traceOutputFilePath, 'artifacts/trace.zip\n');

    expect(processPlaywrightResults(0, { trace: true }, paths).traceFile).toBe('artifacts/trace.zip');
    expect(processPlaywrightResults(0, { trace: false }, paths).traceFile).toBeUndefined();
  });
});

describe('runPlaywrightTests', () => {
  afterEach(() => {
    jest.resetAllMocks();
  });

  it('runs Playwright from the installed runner root', async () => {
    const child = new EventEmitter();
    const runnerRoot = resolve(__dirname, '../../..');
    spawnMock.mockImplementation(() => child as never);

    const resultPromise = runPlaywrightTests(
      { path: 'fixture.json', content: '{}' },
      {
        targetUrl: 'http://localhost:3000',
        verbose: false,
        trace: false,
        headed: false,
        artifacts: 'artifacts',
        alwaysScreenshot: false,
        startingLocation: '/d/example/example',
      }
    );
    child.emit('close', 1);
    await resultPromise;

    expect(spawnMock).toHaveBeenCalledWith(
      'npx',
      [
        'playwright',
        'test',
        join(runnerRoot, 'tests/e2e-runner/guide-runner.spec.ts'),
        `--config=${join(runnerRoot, 'tests/e2e-runner/playwright.config.ts')}`,
        '--project=chromium',
        expect.stringMatching(/^--output=/),
      ],
      expect.objectContaining({
        cwd: runnerRoot,
      })
    );
  });

  it('resolves a relative artifacts path from the caller working directory', async () => {
    const child = new EventEmitter();
    spawnMock.mockImplementation(() => child as never);

    const resultPromise = runPlaywrightTests(
      { path: 'fixture.json', content: '{}' },
      {
        targetUrl: 'http://localhost:3000',
        verbose: false,
        trace: false,
        headed: false,
        artifacts: join('output', 'artifacts'),
        alwaysScreenshot: false,
        startingLocation: '/d/example/example',
      }
    );
    const spawnOptions = spawnMock.mock.calls[0]?.[2] as { env?: NodeJS.ProcessEnv };
    child.emit('close', 1);
    await resultPromise;

    expect(spawnOptions.env?.ARTIFACTS_DIR).toBe(resolve(process.cwd(), 'output', 'artifacts'));
    expect(spawnOptions.env?.STARTING_LOCATION).toBe('/d/example/example');
  });

  it('reports the UI locale the runner wrote, also without a results file', async () => {
    const child = new EventEmitter();
    spawnMock.mockImplementation(() => child as never);

    const resultPromise = runPlaywrightTests(
      { path: 'fixture.json', content: '{}' },
      {
        targetUrl: 'http://localhost:3000',
        verbose: false,
        trace: false,
        headed: false,
        artifacts: 'artifacts',
        alwaysScreenshot: false,
        startingLocation: '/',
      }
    );
    const spawnOptions = spawnMock.mock.calls[0]?.[2] as { env: NodeJS.ProcessEnv };
    writeFileSync(spawnOptions.env.E2E_UI_LOCALE_FILE!, 'ja-JP');
    child.emit('close', 1);

    await expect(resultPromise).resolves.toMatchObject({ success: false, resultsData: { uiLocale: 'ja-JP' } });
  });

  const singleRunOptions = {
    targetUrl: 'http://localhost:3000',
    verbose: false,
    trace: false,
    headed: false,
    artifacts: 'artifacts',
    alwaysScreenshot: false,
    startingLocation: '/',
  };

  it.each([
    ['unknown', 'unknown'],
    ['ja-JP', 'ja-JP'],
    ['<html>not a tag</html>', undefined],
  ])('keeps the UI locale file text %s only as a tag or unknown', async (written, expected) => {
    const child = new EventEmitter();
    spawnMock.mockImplementation(() => child as never);
    const single = runPlaywrightTests({ path: '/guide.json', content: '{}' }, singleRunOptions);
    writeFileSync((spawnMock.mock.calls[0]![2] as { env: NodeJS.ProcessEnv }).env.E2E_UI_LOCALE_FILE!, written);
    child.emit('close', 1);
    const chain = runPlaywrightChain([chainGuide('first')], singleRunOptions);
    writeFileSync((spawnMock.mock.calls[1]![2] as { env: NodeJS.ProcessEnv }).env.E2E_UI_LOCALE_FILE!, written);
    child.emit('close', 1);

    expect((await single).resultsData?.uiLocale).toBe(expected);
    expect((await chain).resultsData[0]?.uiLocale).toBe(expected);
  });

  function chainGuide(id: string): RunChainGuide {
    return { id, guide: { path: `/${id}.json`, content: `{"title":"${id}"}` }, dependencies: [] };
  }

  function published(id: string, started: boolean): TestResultsData {
    return {
      guide: { id, title: id, path: `/${id}.json`, ...(started ? { startingLocation: '/' } : {}) },
      timestamp: '2026-01-01T00:00:00.000Z',
      outcome: 'passed',
      results: [],
      aborted: false,
    };
  }

  it.each<[string, TestResultsData[], Array<string | undefined>]>([
    ['the milestone in progress when Playwright ended', [], ['ja-JP', undefined, undefined]],
    ['the started milestone and the one in progress', [published('first', true)], ['ja-JP', 'ja-JP', undefined]],
    [
      'no milestone that was skipped or never started',
      [published('first', true), published('second', false), published('third', false)],
      ['ja-JP', undefined, undefined],
    ],
    [
      'the first milestone when the run stopped before any started',
      [published('first', false), published('second', false), published('third', false)],
      ['ja-JP', undefined, undefined],
    ],
  ])('gives the UI locale of a shared run to %s', async (_name, results, expected) => {
    const child = new EventEmitter();
    spawnMock.mockImplementation(() => child as never);
    const resultPromise = runPlaywrightChain(['first', 'second', 'third'].map(chainGuide), singleRunOptions);
    const { env } = spawnMock.mock.calls[0]![2] as { env: NodeJS.ProcessEnv };
    writeFileSync(env.E2E_UI_LOCALE_FILE!, 'ja-JP');
    writeFileSync(env.E2E_CHAIN_RESULTS_FILE_PATH!, JSON.stringify(results));
    child.emit('close', 1);

    const { resultsData } = await resultPromise;
    expect(resultsData.map((result) => result.uiLocale)).toEqual(expected);
  });

  it('gives no UI locale to a milestone that a fatal transition stopped before its start', async () => {
    const child = new EventEmitter();
    spawnMock.mockImplementation(() => child as never);
    const resultPromise = runPlaywrightChain(['first', 'second'].map(chainGuide), singleRunOptions);
    const { env } = spawnMock.mock.calls[0]![2] as { env: NodeJS.ProcessEnv };
    writeFileSync(env.E2E_UI_LOCALE_FILE!, 'ja-JP');
    const failed = { ...published('first', true), errorCode: 'TRANSITION_FAILED' as const };
    writeFileSync(env.E2E_CHAIN_RESULTS_FILE_PATH!, JSON.stringify([failed]));
    child.emit('close', 1);

    const { resultsData } = await resultPromise;
    expect(resultsData.map((result) => result.uiLocale)).toEqual(['ja-JP', undefined]);
  });

  it('cleans the per-invocation Playwright output when tracing is disabled', async () => {
    const child = new EventEmitter();
    const fsModule = jest.requireActual<typeof import('fs')>('fs');
    const rmSpy = jest.spyOn(fsModule, 'rmSync');
    spawnMock.mockImplementation(() => child as never);
    try {
      const resultPromise = runPlaywrightTests(
        { path: 'fixture.json', content: '{}' },
        {
          targetUrl: 'http://localhost:3000',
          verbose: false,
          trace: false,
          headed: false,
          artifacts: 'artifacts',
          alwaysScreenshot: false,
          startingLocation: '/',
        }
      );
      const args = spawnMock.mock.calls[0]?.[1] as string[];
      const outputDir = args.find((arg) => arg.startsWith('--output='))?.slice('--output='.length);
      child.emit('close', 1);
      await resultPromise;

      expect(rmSpy).toHaveBeenCalledWith(outputDir, expect.objectContaining({ recursive: true, force: true }));
    } finally {
      rmSpy.mockRestore();
    }
  });

  it('cleans up the temp directory when starting-location validation rejects', async () => {
    const fsModule = jest.requireActual<typeof import('fs')>('fs');
    const rmSpy = jest.spyOn(fsModule, 'rmSync');

    try {
      await expect(
        runPlaywrightTests(
          { path: 'fixture.json', content: '{}' },
          {
            targetUrl: 'https://play.grafana.org',
            startingLocation: 'https://example.com',
            verbose: false,
            trace: false,
            headed: false,
            artifacts: 'artifacts',
            alwaysScreenshot: false,
          }
        )
      ).rejects.toThrow(/same origin/i);

      expect(spawnMock).not.toHaveBeenCalled();
      expect(rmSpy).toHaveBeenCalledWith(
        expect.stringContaining('pathfinder-e2e-'),
        expect.objectContaining({ recursive: true, force: true })
      );
    } finally {
      rmSpy.mockRestore();
    }
  });

  it('enables Playwright tracing when bearer-token authentication is absent', async () => {
    const child = new EventEmitter();
    const fsModule = jest.requireActual<typeof import('fs')>('fs');
    const rmSpy = jest.spyOn(fsModule, 'rmSync');
    spawnMock.mockImplementation(() => child as never);
    try {
      const resultPromise = runPlaywrightTests(
        { path: 'fixture.json', content: '{}' },
        {
          targetUrl: 'http://localhost:3000',
          verbose: false,
          trace: true,
          headed: false,
          artifacts: 'artifacts',
          alwaysScreenshot: false,
          startingLocation: '/',
        }
      );
      const args = spawnMock.mock.calls[0]?.[1] as string[];
      const spawnOptions = spawnMock.mock.calls[0]?.[2] as { env?: NodeJS.ProcessEnv };
      const outputDir = args.find((arg) => arg.startsWith('--output='))?.slice('--output='.length);
      child.emit('close', 1);
      await resultPromise;

      expect(args).toEqual(expect.arrayContaining(['--trace', 'on']));
      expect(spawnOptions.env?.E2E_TRACE).toBe('true');
      expect(rmSpy).not.toHaveBeenCalledWith(outputDir, expect.objectContaining({ recursive: true, force: true }));
    } finally {
      rmSpy.mockRestore();
    }
  });

  it('disables Playwright tracing when bearer-token authentication is active', async () => {
    const child = new EventEmitter();
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    spawnMock.mockImplementation(() => child as never);
    try {
      const resultPromise = runPlaywrightTests(
        { path: 'fixture.json', content: '{}' },
        {
          targetUrl: 'https://play.grafana.org',
          verbose: false,
          trace: true,
          headed: false,
          artifacts: 'artifacts',
          alwaysScreenshot: false,
          startingLocation: '/',
          token: 'test-token',
        }
      );
      const args = spawnMock.mock.calls[0]?.[1] as string[];
      const spawnOptions = spawnMock.mock.calls[0]?.[2] as { env?: NodeJS.ProcessEnv };
      child.emit('close', 1);
      await resultPromise;

      expect(args).not.toContain('--trace');
      expect(spawnOptions.env?.E2E_TRACE).toBe('false');
      expect(warnSpy).toHaveBeenCalledWith(
        '   ⚠ Trace disabled for bearer-token authentication because traces can contain credentials'
      );
    } finally {
      warnSpy.mockRestore();
    }
  });

  it.each([
    ['AUTH_EXPIRED', 'aborted'],
    ['MANDATORY_FAILURE', 'failed'],
  ] as const)('preserves %s when only an abort file is produced', async (abortReason, outcome) => {
    const child = new EventEmitter();
    spawnMock.mockImplementation((_command, _args, spawnOptions) => {
      const env = (spawnOptions as { env?: NodeJS.ProcessEnv }).env;
      writeFileSync(env?.ABORT_FILE_PATH as string, JSON.stringify({ abortReason, message: `${abortReason} message` }));
      queueMicrotask(() => child.emit('close', 1));
      return child as never;
    });

    const result = await runPlaywrightTests(
      { path: 'fixture.json', content: '{}' },
      {
        targetUrl: 'http://localhost:3000',
        verbose: false,
        trace: false,
        headed: false,
        artifacts: 'artifacts',
        alwaysScreenshot: false,
        startingLocation: '/',
      }
    );

    expect(result.resultsData).toMatchObject({
      outcome,
      errorCode: abortReason,
      abortReason,
      abortMessage: `${abortReason} message`,
    });
  });
});
