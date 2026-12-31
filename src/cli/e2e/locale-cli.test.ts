import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { compilePackageLocale } from '../commands/build-repository';
import { E2eCommand, runE2e } from '../commands/e2e';
import { contentDigest, createMinimalResultsData, type TestResultsData } from './e2e-reporter';
import { ExitCode } from './exit-codes';
import { runPlaywrightTests } from './playwright-runner';
import type { LoadedGuide } from '../utils/file-loader';

jest.mock('./playwright-runner', () => ({
  runPlaywrightChain: jest.fn(),
  runPlaywrightTests: jest.fn(),
}));

const fixture = join(__dirname, '../../lib/guide-translation/fixtures/packages/translation-golden');
const japaneseTitle = '最初のダッシュボードを作成する';

function ranData(guide: LoadedGuide): TestResultsData {
  const { id, title } = JSON.parse(guide.content) as { id: string; title: string };
  return {
    ...createMinimalResultsData({
      guide: { id, title, path: guide.path },
      outcome: 'passed',
      errorCode: 'UNKNOWN',
      errorMessage: '',
    }),
    uiLocale: 'en-US',
  };
}

describe('e2e --locale on the local tier', () => {
  let root: string;
  let packageDir: string;
  let reportPath: string;
  let originalFetch: typeof fetch;
  let healthStatus: number;
  let existingHandlers: Map<string, Function[]>;
  const signals = ['exit', 'SIGINT', 'SIGTERM'] as const;

  function listeners(signal: (typeof signals)[number]): Function[] {
    return signal === 'exit' ? process.listeners('exit') : process.listeners(signal);
  }

  function editManifest(changes: Record<string, unknown>): void {
    const manifestPath = join(packageDir, 'manifest.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    writeFileSync(manifestPath, JSON.stringify({ ...manifest, ...changes }));
  }

  function writePrerequisite(): void {
    editManifest({ depends: ['prerequisite'] });
    const prerequisiteDir = join(root, 'prerequisite');
    mkdirSync(prerequisiteDir);
    writeFileSync(
      join(prerequisiteDir, 'manifest.json'),
      JSON.stringify({ id: 'prerequisite', type: 'guide', testEnvironment: { tier: 'local' } })
    );
    writeFileSync(
      join(prerequisiteDir, 'content.json'),
      JSON.stringify({ id: 'prerequisite', title: 'Prerequisite', blocks: [] })
    );
    writeFileSync(
      join(root, 'repository.json'),
      JSON.stringify({
        'translation-golden': { path: 'translation-golden/', type: 'guide', depends: ['prerequisite'] },
        prerequisite: { path: 'prerequisite/', type: 'guide' },
      })
    );
  }

  function options(locale?: string) {
    return E2eCommand.parse({
      package: packageDir,
      repository: join(root, 'repository.json'),
      locale,
      output: reportPath,
      artifacts: join(root, 'artifacts'),
    });
  }

  function report() {
    return JSON.parse(readFileSync(reportPath, 'utf8'));
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'pathfinder-locale-cli-'));
    packageDir = join(root, 'translation-golden');
    reportPath = join(root, 'report.json');
    cpSync(fixture, packageDir, { recursive: true });
    editManifest({ testEnvironment: { tier: 'local' } });
    writeFileSync(join(root, 'repository.json'), '{}');
    healthStatus = 200;
    originalFetch = global.fetch;
    Object.defineProperty(global, 'fetch', {
      configurable: true,
      value: jest.fn(async () => ({
        ok: healthStatus === 200,
        status: healthStatus,
        statusText: 'status',
        json: async () => ({ database: 'ok', version: '12.0.0' }),
      })),
    });
    existingHandlers = new Map(signals.map((signal) => [signal, listeners(signal)]));
    jest.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`CLI exited with ${code}`);
    });
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    jest.mocked(runPlaywrightTests).mockImplementation(async (guide) => ({
      success: true,
      exitCode: ExitCode.SUCCESS,
      resultsData: ranData(guide),
    }));
  });

  afterEach(() => {
    for (const signal of signals) {
      for (const handler of listeners(signal)) {
        if (!existingHandlers.get(signal)!.includes(handler)) {
          process.removeListener(signal, handler as () => void);
        }
      }
    }
    jest.restoreAllMocks();
    jest.mocked(runPlaywrightTests).mockReset();
    Object.defineProperty(global, 'fetch', { configurable: true, value: originalFetch });
    rmSync(root, { recursive: true, force: true });
  });

  it('runs the compiled guide and reports both locales', async () => {
    const compiled = await compilePackageLocale(packageDir, 'ja');

    await runE2e(options('ja'));

    expect(jest.mocked(runPlaywrightTests).mock.calls[0]![0].content).toBe(compiled);
    expect(report()).toMatchObject({
      guide: { title: japaneseTitle, contentLocale: 'ja' },
      target: { uiLocale: 'en-US' },
    });
  });

  it('runs the authored guide and reports no content locale without --locale', async () => {
    await runE2e(options());

    expect(jest.mocked(runPlaywrightTests).mock.calls[0]![0].content).toBe(
      readFileSync(join(packageDir, 'content.json'), 'utf8')
    );
    expect(report().guide).not.toHaveProperty('contentLocale');
  });

  it('leaves an auto-included prerequisite in its own language', async () => {
    writePrerequisite();

    await runE2e(options('ja'));

    const ran = jest.mocked(runPlaywrightTests).mock.calls.map(([guide]) => JSON.parse(guide.content).title);
    expect(ran).toEqual(['Prerequisite', japaneseTitle]);
    const [prerequisite, selected] = report().reports;
    expect(prerequisite.guide).not.toHaveProperty('contentLocale');
    expect(selected.guide.contentLocale).toBe('ja');
  });

  it('keeps the content locale in a command failure report', async () => {
    healthStatus = 503;
    const compiled = await compilePackageLocale(packageDir, 'ja');

    await expect(runE2e(options('ja'))).rejects.toThrow(`CLI exited with ${ExitCode.GRAFANA_UNREACHABLE}`);

    expect(report().guide).toMatchObject({
      title: japaneseTitle,
      contentLocale: 'ja',
      contentDigest: contentDigest(compiled),
    });
  });

  it.each([
    ['an unavailable locale', 'de', 'the package has no i18n/de.json'],
    ['a value that is not a language tag', 'ja_JP', 'is not a language tag'],
  ])('stops before the browser for %s', async (_name, locale, message) => {
    await expect(runE2e(options(locale))).rejects.toThrow(`CLI exited with ${ExitCode.CONFIGURATION_ERROR}`);

    expect(runPlaywrightTests).not.toHaveBeenCalled();
    expect(report().errorMessage).toContain(message);
    expect(report().guide).not.toHaveProperty('contentLocale');
  });
});
