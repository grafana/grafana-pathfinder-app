/**
 * Spawns an isolated guide runner or a shared milestone runner. It converts
 * temporary runner files into command-side results.
 */

import { spawn } from 'child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { basename, dirname, join, resolve } from 'path';
import { tmpdir } from 'os';

import { ExitCode } from './exit-codes';
import {
  E2E_ENV,
  UNKNOWN_UI_LOCALE,
  encodeEnvFlag,
  parseE2EChainInput,
  type E2EChainPackageMetadata,
} from './e2e-runner-contract';
import { parseBcp47Tag } from '../../lib/guide-language';
import type { LoadedGuide } from '../utils/file-loader';
import type { E2EErrorCode, E2ETransitionKind } from './schemas/e2e-report.schema';
import { contentDigest, createMinimalResultsData, type TestResultsData } from './e2e-reporter';
import { resolveStartingPath } from './starting-location';

export { resolveStartingUrl } from './starting-location';

const PLAYWRIGHT_CONFIG_PATH = join('tests', 'e2e-runner', 'playwright.config.ts');
const GUIDE_RUNNER_SPEC_PATH = join('tests', 'e2e-runner', 'guide-runner.spec.ts');
const SHARED_GUIDE_RUNNER_SPEC_PATH = join('tests', 'e2e-runner', 'shared-guide-runner.spec.ts');

function tryFindRunnerRoot(startDir: string): string | undefined {
  let candidate = resolve(startDir);

  while (true) {
    if (
      existsSync(join(candidate, PLAYWRIGHT_CONFIG_PATH)) &&
      existsSync(join(candidate, GUIDE_RUNNER_SPEC_PATH)) &&
      existsSync(join(candidate, SHARED_GUIDE_RUNNER_SPEC_PATH)) &&
      existsSync(join(candidate, 'package.json'))
    ) {
      return candidate;
    }

    const parent = dirname(candidate);
    if (parent === candidate) {
      return undefined;
    }
    candidate = parent;
  }
}

export function findRunnerRoot(startDir: string): string {
  const fromStart = tryFindRunnerRoot(startDir);
  if (fromStart !== undefined) {
    return fromStart;
  }

  const cwd = process.cwd();
  const fromCwd = tryFindRunnerRoot(cwd);
  if (fromCwd !== undefined) {
    return fromCwd;
  }

  throw new Error(
    `Could not locate the E2E runner root. Searched from '${startDir}' and cwd '${cwd}'. ` +
      `Ensure the directory containing '${PLAYWRIGHT_CONFIG_PATH}' and both runner specs is reachable.`
  );
}

/**
 * Abort reason from test execution.
 * Written to abort file by test, read by CLI to determine exit code.
 */
export type AbortReason = 'AUTH_EXPIRED' | 'MANDATORY_FAILURE';

/**
 * Abort file content structure.
 */
interface AbortFileContent {
  abortReason: AbortReason;
  message: string;
}
function isAbortFileContent(value: unknown): value is AbortFileContent {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const candidate = value as Record<string, unknown>;
  return (
    (candidate.abortReason === 'AUTH_EXPIRED' || candidate.abortReason === 'MANDATORY_FAILURE') &&
    typeof candidate.message === 'string'
  );
}

/**
 * Result of running Playwright tests on a guide
 */
export interface PlaywrightResult {
  success: boolean;
  exitCode: number;
  traceFile?: string;
  /** Abort reason if test was aborted */
  abortReason?: AbortReason;
  /** Abort message if test was aborted */
  abortMessage?: string;
  errorCode?: E2EErrorCode;
  /** Test results data for JSON report generation */
  resultsData?: TestResultsData;
}

/**
 * Options the guide runner needs from the CLI. A narrow subset of the e2e
 * command options so the runner does not depend on the whole command surface.
 */
export interface RunGuideOptions {
  /** Resolved Grafana base URL this guide is tested against. */
  targetUrl: string;
  startingLocation: string;
  verbose: boolean;
  trace: boolean;
  headed: boolean;
  artifacts: string;
  alwaysScreenshot: boolean;
  /** Opaque Bearer credential scoped to the Grafana target origin. Absent for form-login runs. */
  token?: string;
}

/**
 * Read a file's text if it exists and is readable; undefined otherwise.
 */
function readFileIfExists(filePath: string): string | undefined {
  try {
    if (!existsSync(filePath)) {
      return undefined;
    }
    return readFileSync(filePath, 'utf-8');
  } catch {
    return undefined;
  }
}

function readUiLocaleFile(filePath: string): string | undefined {
  const value = readFileIfExists(filePath);
  return value === UNKNOWN_UI_LOCALE ? value : (parseBcp47Tag(value) ?? undefined);
}

/**
 * Parse a JSON file's contents if it exists and is valid JSON; undefined otherwise.
 */
function readJsonIfExists<T>(filePath: string): T | undefined {
  const content = readFileIfExists(filePath);
  if (content === undefined) {
    return undefined;
  }
  try {
    return JSON.parse(content) as T;
  } catch {
    return undefined;
  }
}

export interface PlaywrightChainResult {
  success: boolean;
  exitCode: number;
  traceFile?: string;
  abortReason?: AbortReason;
  abortMessage?: string;
  resultsData: TestResultsData[];
}

export interface RunChainGuide {
  id: string;
  guide: LoadedGuide;
  dependencies: string[];
  authoredStartingLocation?: string;
  packageMetadata?: E2EChainPackageMetadata;
}

export type RunChainOptions = Omit<RunGuideOptions, 'startingLocation'>;

/**
 * Process Playwright test results from temp files.
 * Reads abort file and results file to determine final outcome.
 */
export function processPlaywrightResults(
  exitCode: number,
  options: { trace: boolean },
  filePaths: { abortFilePath: string; resultsFilePath: string; traceOutputFilePath: string }
): PlaywrightResult {
  const playwrightExitCode = exitCode;
  const success = playwrightExitCode === 0;

  // Trace location is reported by the runner (see e2e-runner-contract) so the
  // CLI never hardcodes Playwright's per-test output-dir naming.
  const traceFile = options.trace ? readFileIfExists(filePaths.traceOutputFilePath)?.trim() || undefined : undefined;

  const resultsData = readJsonIfExists<TestResultsData>(filePaths.resultsFilePath);

  // An abort file means the runner stopped early (e.g. session expiry).
  const abortValue = readJsonIfExists<unknown>(filePaths.abortFilePath);
  const abortContent = isAbortFileContent(abortValue) ? abortValue : undefined;
  if (abortContent) {
    const abortExitCode = abortContent.abortReason === 'AUTH_EXPIRED' ? ExitCode.AUTH_FAILURE : ExitCode.TEST_FAILURE;

    return {
      success: false,
      exitCode: abortExitCode,
      traceFile,
      abortReason: abortContent.abortReason,
      abortMessage: abortContent.message,
      errorCode: abortContent.abortReason,
      resultsData,
    };
  }

  if (!resultsData) {
    return {
      success: false,
      exitCode: ExitCode.TEST_FAILURE,
      traceFile,
      errorCode: 'REPORT_MISSING' as const,
    };
  }

  return {
    success,
    exitCode: success ? ExitCode.SUCCESS : ExitCode.TEST_FAILURE,
    traceFile,
    resultsData,
  };
}

function isTestResultsData(value: unknown): value is TestResultsData {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as Partial<TestResultsData>;
  return (
    typeof candidate.guide === 'object' &&
    candidate.guide !== null &&
    typeof candidate.guide.id === 'string' &&
    typeof candidate.timestamp === 'string' &&
    Array.isArray(candidate.results) &&
    typeof candidate.aborted === 'boolean'
  );
}

function parsePartialChainResults(filePath: string, guides: RunChainGuide[]): TestResultsData[] {
  const value = readJsonIfExists<unknown>(filePath);
  if (!Array.isArray(value)) {
    return [];
  }
  const results: TestResultsData[] = [];
  for (const [index, item] of value.entries()) {
    if (!isTestResultsData(item) || guides[index]?.id !== item.guide.id) {
      break;
    }
    results.push(item);
  }
  return results;
}

function missingChainResult(
  guide: RunChainGuide,
  targetUrl: string,
  errorCode: E2EErrorCode,
  message: string,
  abortReason?: AbortReason,
  transitionKind?: E2ETransitionKind
): TestResultsData {
  const parsed = JSON.parse(guide.guide.content) as { title?: unknown };
  return createMinimalResultsData({
    guide: {
      id: guide.id,
      title: typeof parsed.title === 'string' && parsed.title ? parsed.title : guide.id,
      path: guide.guide.path,
      targetUrl,
      contentDigest: contentDigest(guide.guide.content),
    },
    outcome: abortReason === 'AUTH_EXPIRED' ? 'aborted' : 'infrastructure_error',
    errorCode,
    ...(transitionKind ? { transitionKind } : {}),
    errorMessage: message,
    ...(abortReason ? { abortReason } : {}),
  });
}

/**
 * A milestone saw the UI if the runner started it, the only case in which its
 * report has `guide.startingLocation`, or if it was in progress when Playwright
 * ended. A run that stopped before any milestone gives the locale to the first.
 */
function addUiLocale(resultsData: TestResultsData[], uiLocale: string, inProgress: number | undefined): void {
  const reached = resultsData.filter(
    (data, index) => data.guide.startingLocation !== undefined || index === inProgress
  );
  for (const data of reached.length > 0 ? reached : resultsData.slice(0, 1)) {
    data.uiLocale = uiLocale;
  }
}

export function processPlaywrightChainResults(
  playwrightExitCode: number,
  options: { trace: boolean; targetUrl: string },
  filePaths: {
    abortFilePath: string;
    resultsFilePath: string;
    traceOutputFilePath: string;
    uiLocaleFilePath?: string;
  },
  guides: RunChainGuide[]
): PlaywrightChainResult {
  const traceFile = options.trace ? readFileIfExists(filePaths.traceOutputFilePath)?.trim() || undefined : undefined;
  const resultsData = parsePartialChainResults(filePaths.resultsFilePath, guides);
  const abortValue = readJsonIfExists<unknown>(filePaths.abortFilePath);
  const abortContent = isAbortFileContent(abortValue) ? abortValue : undefined;
  const lastPartialResult = resultsData[resultsData.length - 1];
  const fatalTransition = lastPartialResult?.errorCode === 'TRANSITION_FAILED';
  const errorCode: E2EErrorCode =
    abortContent?.abortReason === 'AUTH_EXPIRED'
      ? 'AUTH_EXPIRED'
      : fatalTransition
        ? 'TRANSITION_FAILED'
        : 'REPORT_MISSING';
  const transitionKind = errorCode === 'TRANSITION_FAILED' ? lastPartialResult?.transitionKind : undefined;
  const errorMessage =
    abortContent?.message ??
    (fatalTransition
      ? 'A fatal shared-browser transition error stopped this milestone before it started.'
      : 'The shared Playwright process ended before this milestone produced a result report.');

  const publishedCount = resultsData.length;
  for (const guide of guides.slice(publishedCount)) {
    resultsData.push(
      missingChainResult(guide, options.targetUrl, errorCode, errorMessage, abortContent?.abortReason, transitionKind)
    );
  }

  const allResultsPassed =
    resultsData.length === guides.length &&
    resultsData.every((result) => result.outcome === 'passed' || result.outcome === 'skipped');
  if (playwrightExitCode !== 0 && !abortContent && allResultsPassed) {
    const finalResult = resultsData[resultsData.length - 1]!;
    finalResult.outcome = 'infrastructure_error';
    finalResult.errorCode = 'UNKNOWN';
    finalResult.errorMessage = `Playwright exited with code ${playwrightExitCode} after all milestone results were written.`;
    finalResult.aborted = true;
    finalResult.abortMessage = finalResult.errorMessage;
  }

  const uiLocale = filePaths.uiLocaleFilePath ? readUiLocaleFile(filePaths.uiLocaleFilePath) : undefined;
  if (uiLocale) {
    addUiLocale(resultsData, uiLocale, fatalTransition ? undefined : publishedCount);
  }

  const authExpired =
    abortContent?.abortReason === 'AUTH_EXPIRED' ||
    resultsData.some((result) => result.abortReason === 'AUTH_EXPIRED' || result.errorCode === 'AUTH_EXPIRED');
  const success =
    playwrightExitCode === 0 &&
    resultsData.every((result) => result.outcome === 'passed' || result.outcome === 'skipped');
  return {
    success,
    exitCode: authExpired ? ExitCode.AUTH_FAILURE : success ? ExitCode.SUCCESS : ExitCode.TEST_FAILURE,
    traceFile,
    abortReason: abortContent?.abortReason,
    abortMessage: abortContent?.message,
    resultsData,
  };
}

export async function runPlaywrightChain(
  guides: RunChainGuide[],
  options: RunChainOptions
): Promise<PlaywrightChainResult> {
  const runnerRoot = findRunnerRoot(__dirname);
  const artifactsDir = resolve(process.cwd(), options.artifacts);
  const tempDir = mkdtempSync(join(tmpdir(), 'pathfinder-e2e-chain-'));
  const inputFilePath = join(tempDir, 'chain-input.json');
  const abortFilePath = join(tempDir, 'abort.json');
  const resultsFilePath = join(tempDir, 'chain-results.json');
  const authStateFile = join(tempDir, 'auth.json');
  const traceOutputFilePath = join(tempDir, 'trace-path.txt');
  const uiLocaleFilePath = join(tempDir, 'ui-locale.txt');
  const playwrightOutputDir = join(artifactsDir, `playwright-${basename(tempDir)}`);
  const traceEnabled = options.trace && !options.token;

  try {
    const input = parseE2EChainInput({
      targetUrl: new URL(options.targetUrl).toString(),
      options: {
        artifactsDir,
        alwaysScreenshot: options.alwaysScreenshot,
        verbose: options.verbose,
      },
      guides: guides.map((guide) => ({
        id: guide.id,
        path: guide.guide.path,
        content: guide.guide.content,
        dependencies: guide.dependencies,
        ...(guide.authoredStartingLocation !== undefined
          ? { authoredStartingLocation: resolveStartingPath(options.targetUrl, guide.authoredStartingLocation) }
          : {}),
        ...(guide.packageMetadata ? { packageMetadata: guide.packageMetadata } : {}),
      })),
    });
    writeFileSync(inputFilePath, JSON.stringify(input), 'utf-8');

    const playwrightArgs = [
      'playwright',
      'test',
      join(runnerRoot, SHARED_GUIDE_RUNNER_SPEC_PATH),
      `--config=${join(runnerRoot, PLAYWRIGHT_CONFIG_PATH)}`,
      '--project=chromium',
      `--output=${playwrightOutputDir}`,
    ];
    if (options.trace && options.token) {
      console.warn('   ⚠ Trace disabled for bearer-token authentication because traces can contain credentials');
    }
    if (traceEnabled) {
      playwrightArgs.push('--trace', 'on');
    }
    if (options.headed) {
      playwrightArgs.push('--headed');
    }

    const result = await new Promise<PlaywrightChainResult>((resolveResult) => {
      const proc = spawn('npx', playwrightArgs, {
        cwd: runnerRoot,
        env: {
          ...process.env,
          [E2E_ENV.CHAIN_INPUT_PATH]: inputFilePath,
          [E2E_ENV.CHAIN_RESULTS_FILE_PATH]: resultsFilePath,
          [E2E_ENV.GRAFANA_URL]: options.targetUrl,
          [E2E_ENV.AUTH_STATE_FILE]: authStateFile,
          ...(options.token ? { [E2E_ENV.GRAFANA_TOKEN]: options.token } : {}),
          [E2E_ENV.TRACE]: encodeEnvFlag(traceEnabled),
          [E2E_ENV.VERBOSE]: encodeEnvFlag(options.verbose),
          [E2E_ENV.ABORT_FILE_PATH]: abortFilePath,
          [E2E_ENV.ARTIFACTS_DIR]: artifactsDir,
          [E2E_ENV.ALWAYS_SCREENSHOT]: encodeEnvFlag(options.alwaysScreenshot),
          [E2E_ENV.TRACE_OUTPUT_FILE]: traceOutputFilePath,
          [E2E_ENV.UI_LOCALE_FILE]: uiLocaleFilePath,
          PLAYWRIGHT_HTML_OPEN: 'never',
        },
        stdio: 'inherit',
      });

      proc.on('close', (code) => {
        resolveResult(
          processPlaywrightChainResults(
            code ?? 1,
            { trace: traceEnabled, targetUrl: options.targetUrl },
            { abortFilePath, resultsFilePath, traceOutputFilePath, uiLocaleFilePath },
            guides
          )
        );
      });
      proc.on('error', (error) => {
        const message = `Failed to spawn Playwright: ${error.message}`;
        console.error(message);
        resolveResult({
          success: false,
          exitCode: ExitCode.CONFIGURATION_ERROR,
          abortMessage: message,
          resultsData: guides.map((guide) =>
            missingChainResult(guide, options.targetUrl, 'PLAYWRIGHT_SPAWN_FAILED', message)
          ),
        });
      });
    });
    return result;
  } finally {
    if (!traceEnabled) {
      try {
        rmSync(playwrightOutputDir, { recursive: true, force: true });
      } catch {
        console.warn(`Warning: Failed to clean up Playwright output directory: ${playwrightOutputDir}`);
      }
    }
    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
      console.warn(`Warning: Failed to clean up temp directory: ${tempDir}`);
    }
  }
}

export async function runPlaywrightTests(guide: LoadedGuide, options: RunGuideOptions): Promise<PlaywrightResult> {
  const runnerRoot = findRunnerRoot(__dirname);
  const artifactsDir = resolve(process.cwd(), options.artifacts);
  const tempDir = mkdtempSync(join(tmpdir(), 'pathfinder-e2e-'));
  const guidePath = join(tempDir, 'guide.json');
  const abortFilePath = join(tempDir, 'abort.json');
  const resultsFilePath = join(tempDir, 'results.json');
  const authStateFile = join(tempDir, 'auth.json');
  const traceOutputFilePath = join(tempDir, 'trace-path.txt');
  const uiLocaleFilePath = join(tempDir, 'ui-locale.txt');
  const playwrightOutputDir = join(artifactsDir, `playwright-${basename(tempDir)}`);
  const traceEnabled = options.trace && !options.token;

  try {
    const startingPath = resolveStartingPath(options.targetUrl, options.startingLocation);
    writeFileSync(guidePath, guide.content);

    if (options.verbose) {
      console.log(`   📄 Temp guide file: ${guidePath}`);
    }

    const playwrightArgs = [
      'playwright',
      'test',
      join(runnerRoot, GUIDE_RUNNER_SPEC_PATH),
      `--config=${join(runnerRoot, PLAYWRIGHT_CONFIG_PATH)}`,
      '--project=chromium',
      `--output=${playwrightOutputDir}`,
    ];

    if (options.trace && options.token) {
      console.warn('   ⚠ Trace disabled for bearer-token authentication because traces can contain credentials');
    }
    if (traceEnabled) {
      playwrightArgs.push('--trace', 'on');
    }

    if (options.headed) {
      playwrightArgs.push('--headed');
    }

    const result = await new Promise<PlaywrightResult>((resolve) => {
      const proc = spawn('npx', playwrightArgs, {
        cwd: runnerRoot,
        env: {
          ...process.env,
          [E2E_ENV.GUIDE_JSON_PATH]: guidePath,
          [E2E_ENV.GRAFANA_URL]: options.targetUrl,
          [E2E_ENV.STARTING_LOCATION]: startingPath,
          [E2E_ENV.AUTH_STATE_FILE]: authStateFile,
          ...(options.token ? { [E2E_ENV.GRAFANA_TOKEN]: options.token } : {}),
          [E2E_ENV.TRACE]: encodeEnvFlag(traceEnabled),
          [E2E_ENV.VERBOSE]: encodeEnvFlag(options.verbose),
          [E2E_ENV.ABORT_FILE_PATH]: abortFilePath,
          [E2E_ENV.RESULTS_FILE_PATH]: resultsFilePath,
          [E2E_ENV.ARTIFACTS_DIR]: artifactsDir,
          [E2E_ENV.ALWAYS_SCREENSHOT]: encodeEnvFlag(options.alwaysScreenshot),
          [E2E_ENV.TRACE_OUTPUT_FILE]: traceOutputFilePath,
          [E2E_ENV.UI_LOCALE_FILE]: uiLocaleFilePath,
          PLAYWRIGHT_HTML_OPEN: 'never',
        },
        stdio: 'inherit',
      });

      proc.on('close', (code) => {
        const result = processPlaywrightResults(
          code ?? 1,
          { trace: traceEnabled },
          {
            abortFilePath,
            resultsFilePath,
            traceOutputFilePath,
          }
        );
        resolve(result);
      });

      proc.on('error', (err) => {
        console.error(`Failed to spawn Playwright: ${err.message}`);
        resolve({
          success: false,
          exitCode: ExitCode.CONFIGURATION_ERROR,
          errorCode: 'PLAYWRIGHT_SPAWN_FAILED',
          abortMessage: `Failed to spawn Playwright: ${err.message}`,
        });
      });
    });

    if (!result.resultsData) {
      let guideId =
        guide.path
          .split('/')
          .pop()
          ?.replace(/\.json$/, '') ?? 'unknown';
      let guideTitle = guideId;
      try {
        const parsed = JSON.parse(guide.content) as { id?: unknown; title?: unknown };
        if (typeof parsed.id === 'string' && parsed.id) {
          guideId = parsed.id;
        }
        if (typeof parsed.title === 'string' && parsed.title) {
          guideTitle = parsed.title;
        }
      } catch {
        // Malformed guide content; path-derived id remains valid.
      }
      const outcome =
        result.abortReason === 'AUTH_EXPIRED'
          ? 'aborted'
          : result.abortReason === 'MANDATORY_FAILURE'
            ? 'failed'
            : 'infrastructure_error';
      result.resultsData = createMinimalResultsData({
        guide: {
          id: guideId,
          title: guideTitle,
          path: guide.path,
          targetUrl: options.targetUrl,
          contentDigest: contentDigest(guide.content),
        },
        outcome,
        errorCode: result.errorCode ?? 'REPORT_MISSING',
        errorMessage: result.abortMessage ?? 'Playwright did not produce a result report.',
        abortReason: result.abortReason,
      });
    }
    const uiLocale = readUiLocaleFile(uiLocaleFilePath);
    if (uiLocale) {
      result.resultsData.uiLocale = uiLocale;
    }
    return result;
  } finally {
    if (!traceEnabled) {
      try {
        rmSync(playwrightOutputDir, { recursive: true, force: true });
      } catch {
        console.warn(`Warning: Failed to clean up Playwright output directory: ${playwrightOutputDir}`);
      }
    }
    try {
      rmSync(tempDir, { recursive: true, force: true });
      if (options.verbose) {
        console.log(`   🗑️  Cleaned up temp directory: ${tempDir}`);
      }
    } catch {
      console.warn(`Warning: Failed to clean up temp directory: ${tempDir}`);
    }
  }
}
