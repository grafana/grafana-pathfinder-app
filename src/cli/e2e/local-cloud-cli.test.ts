import fs, {
  cpSync,
  existsSync,
  linkSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { assertLocalCloudCheckoutSources } from './e2e-local-package';
import { compilePackageLocale } from '../commands/build-repository';
import { E2eCommand, runE2e } from '../commands/e2e';
import { CleanEnvironment } from './clean-environment';
import { ExitCode } from './exit-codes';
import { contentDigest, type TestResultsData } from './e2e-reporter';
import { runPlaywrightChain, runPlaywrightTests } from './playwright-runner';

jest.mock('./playwright-runner', () => ({
  runPlaywrightChain: jest.fn(),
  runPlaywrightTests: jest.fn(),
}));

const callerToken = 'synthetic-pool-caller-token';
const runnerToken = 'synthetic-lease-runner-token';
const targetOrigin = 'https://leased-stack.example';
const managerOrigin = 'https://pool-manager.example';
const tokenVariable = 'PATHFINDER_TEST_POOL_CALLER_TOKEN';

type Report = {
  outcome: string;
  errorMessage: string;
  target: { url: string };
  guide: { id: string; path: string; targetUrl?: string; contentDigest?: string };
  cleanupWarnings?: string[];
  steps: unknown[];
};

type SkipReport = {
  outcome: string;
  selection?: { id: string; type: string };
  summary: { totalGuides: number; passedGuides: number; failedGuides: number; skippedGuides: number };
  preRunSkipped: Array<{
    id: string;
    reason: string;
    message: string;
    failed: boolean;
    tier?: string;
    contentLocale?: string;
  }>;
};

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: 'OK',
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as Response;
}

function fakeGuideData(id: string, executed: boolean): TestResultsData {
  return {
    guide: { id, title: id, path: `${id}/content.json`, targetUrl: `${targetOrigin}/` },
    timestamp: '2026-01-01T00:00:00.000Z',
    outcome: 'passed',
    results: executed
      ? [
          {
            stepId: 'browser-step',
            status: 'passed',
            durationMs: 1,
            currentUrl: `${targetOrigin}/`,
            consoleErrors: [],
            skippable: false,
          },
        ]
      : [],
    coverage: {
      contractSource: 'current',
      rendered: 1,
      supported: 1,
      executed: executed ? 1 : 0,
      unsupported: 0,
      unsupportedSteps: [],
    },
    aborted: false,
  };
}

describe('local cloud package CLI preflight', () => {
  let root: string;
  let originalFetch: typeof fetch | undefined;
  let originalToken: string | undefined;
  let fetchSpy: jest.Mock;
  let exitSpy: jest.SpyInstance;
  let logSpy: jest.SpyInstance;
  let errorSpy: jest.SpyInstance;
  let warnSpy: jest.SpyInstance;
  let existingHandlers: Map<NodeJS.Signals | 'exit', Function[]>;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'pathfinder-local-cloud-cli-'));
    const packageDir = join(root, 'cloud-guide');
    mkdirSync(packageDir);
    writeFileSync(
      join(packageDir, 'manifest.json'),
      JSON.stringify({
        id: 'cloud-guide',
        type: 'guide',
        testEnvironment: { tier: 'cloud', plugins: ['required-plugin'] },
      })
    );
    writeFileSync(
      join(packageDir, 'content.json'),
      JSON.stringify({
        id: 'cloud-guide',
        title: 'Cloud guide',
        blocks: [
          { type: 'interactive', action: 'highlight', reftarget: '[data-testid="step"]', content: 'Inspect a step' },
        ],
      })
    );
    writeFileSync(
      join(root, 'repository.json'),
      JSON.stringify({
        'cloud-guide': {
          path: 'cloud-guide/',
          type: 'guide',
          testEnvironment: { tier: 'cloud', plugins: ['required-plugin'] },
        },
      })
    );
    originalToken = process.env[tokenVariable];
    process.env[tokenVariable] = callerToken;
    originalFetch = global.fetch;
    fetchSpy = jest.fn(async (input: RequestInfo | URL) => {
      const url = new URL(input.toString());
      if (url.origin === managerOrigin && url.pathname === '/v1/leases') {
        return jsonResponse(
          {
            leaseId: 'lease-for-cloud-guide',
            grafanaUrl: `${targetOrigin}/`,
            runnerToken,
            stackSlug: 'stack-for-cloud-guide',
            poolId: 'ci',
          },
          201
        );
      }
      if (url.origin === managerOrigin && url.pathname === '/v1/leases/lease-for-cloud-guide/retire') {
        return jsonResponse({ leaseId: 'lease-for-cloud-guide', status: 'retired' });
      }
      if (url.origin === targetOrigin && url.pathname === '/api/health') {
        return jsonResponse({ database: 'ok', version: '12.0.0' });
      }
      if (url.origin === targetOrigin && url.pathname === '/api/plugins') {
        return jsonResponse([]);
      }
      throw new Error(`Unexpected request to ${url.origin}${url.pathname}`);
    });
    Object.defineProperty(global, 'fetch', { configurable: true, value: fetchSpy });
    exitSpy = jest.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`CLI exited with ${code}`);
    });
    logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    existingHandlers = new Map(
      (['exit', 'SIGINT', 'SIGTERM'] as const).map((signal) => [
        signal,
        signal === 'exit' ? process.listeners('exit') : process.listeners(signal),
      ])
    );
  });

  afterEach(() => {
    for (const [signal, handlers] of existingHandlers) {
      const currentHandlers = signal === 'exit' ? process.listeners('exit') : process.listeners(signal);
      for (const handler of currentHandlers) {
        if (!handlers.includes(handler)) {
          process.removeListener(signal, handler);
        }
      }
    }
    exitSpy.mockRestore();
    logSpy.mockRestore();
    errorSpy.mockRestore();
    warnSpy.mockRestore();
    jest.mocked(runPlaywrightTests).mockReset();
    jest.mocked(runPlaywrightChain).mockReset();
    if (originalFetch) {
      Object.defineProperty(global, 'fetch', { configurable: true, value: originalFetch });
    } else {
      delete (global as Partial<typeof global>).fetch;
    }
    if (originalToken === undefined) {
      delete process.env[tokenVariable];
    } else {
      process.env[tokenVariable] = originalToken;
    }
    rmSync(root, { recursive: true, force: true });
  });

  function allowRequiredPlugin(): void {
    const defaultFetch = fetchSpy.getMockImplementation()!;
    fetchSpy.mockImplementation((input: RequestInfo | URL, init?: RequestInit) =>
      new URL(input.toString()).pathname === '/api/plugins'
        ? Promise.resolve(jsonResponse([{ id: 'required-plugin' }]))
        : defaultFetch(input, init)
    );
  }

  function cloudOptions(packageDir: string, reportPath: string) {
    return E2eCommand.parse({
      package: packageDir,
      repository: root,
      tier: 'cloud',
      cloudStackPoolManagerUrl: `${managerOrigin}/`,
      cloudStackPoolManagerToken: tokenVariable,
      cloudStackPoolId: 'ci',
      output: reportPath,
      artifacts: join(root, 'artifacts'),
    });
  }

  it.each([
    { run: 'a passed run', pluginInstalled: true },
    { run: 'a failure after the lease', pluginInstalled: false },
  ])('compiles the --locale guide before planning and reports it for $run', async ({ pluginInstalled }) => {
    const id = 'translation-golden';
    const packageDir = join(root, id);
    cpSync(join(__dirname, '../../lib/guide-translation/fixtures/packages', id), packageDir, { recursive: true });
    const manifestPath = join(packageDir, 'manifest.json');
    const testEnvironment = { tier: 'cloud', plugins: ['required-plugin'] };
    writeFileSync(manifestPath, JSON.stringify({ ...JSON.parse(readFileSync(manifestPath, 'utf8')), testEnvironment }));
    writeFileSync(
      join(root, 'repository.json'),
      JSON.stringify({ [id]: { path: `${id}/`, type: 'guide', testEnvironment } })
    );
    const compiled = await compilePackageLocale(packageDir, 'ja');
    if (pluginInstalled) {
      allowRequiredPlugin();
    }
    jest.mocked(runPlaywrightTests).mockResolvedValue({
      success: true,
      exitCode: ExitCode.SUCCESS,
      resultsData: fakeGuideData(id, true),
    });
    const reportPath = join(root, 'locale-report.json');

    const run = runE2e({ ...cloudOptions(packageDir, reportPath), locale: 'ja' });
    await (pluginInstalled ? expect(run).resolves.toBeDefined() : expect(run).rejects.toThrow('CLI exited with'));

    expect(jest.mocked(runPlaywrightTests).mock.calls.map(([guide]) => guide.content)).toEqual(
      pluginInstalled ? [compiled] : []
    );
    expect(JSON.parse(readFileSync(reportPath, 'utf8'))).toMatchObject({ guide: { id, contentLocale: 'ja' } });
  });

  function writeTranslatedCloudPackage(manifestChanges: Record<string, unknown> = {}): string {
    const id = 'translation-golden';
    const packageDir = join(root, id);
    cpSync(join(__dirname, '../../lib/guide-translation/fixtures/packages', id), packageDir, { recursive: true });
    const manifestPath = join(packageDir, 'manifest.json');
    const testEnvironment = { tier: 'cloud' };
    const manifest = { ...JSON.parse(readFileSync(manifestPath, 'utf8')), testEnvironment, ...manifestChanges };
    writeFileSync(manifestPath, JSON.stringify(manifest));
    writeFileSync(
      join(root, 'repository.json'),
      JSON.stringify({
        [id]: { path: `${id}/`, type: 'guide', testEnvironment: manifest.testEnvironment, depends: manifest.depends },
      })
    );
    return packageDir;
  }

  function addPrerequisite(blocks: unknown[]): void {
    const directory = join(root, 'prerequisite');
    const testEnvironment = { tier: 'cloud' };
    mkdirSync(directory);
    writeFileSync(
      join(directory, 'manifest.json'),
      JSON.stringify({ id: 'prerequisite', type: 'guide', testEnvironment })
    );
    writeFileSync(
      join(directory, 'content.json'),
      JSON.stringify({ id: 'prerequisite', title: 'Prerequisite', blocks })
    );
    const repositoryPath = join(root, 'repository.json');
    const repository = JSON.parse(readFileSync(repositoryPath, 'utf8'));
    repository.prerequisite = { path: 'prerequisite/', type: 'guide', testEnvironment };
    writeFileSync(repositoryPath, JSON.stringify(repository));
  }

  it('rejects a bad --locale also for a package that the cloud tier skips', async () => {
    const packageDir = writeTranslatedCloudPackage({ testEnvironment: { tier: 'local' } });
    const reportPath = join(root, 'skip-report.json');

    await expect(runE2e({ ...cloudOptions(packageDir, reportPath), locale: 'de' })).rejects.toThrow(
      `CLI exited with ${ExitCode.CONFIGURATION_ERROR}`
    );

    expect(JSON.parse(readFileSync(reportPath, 'utf8')).errorMessage).toContain('the package has no i18n/de.json');
  });

  it('keeps the content locale of a package that the cloud tier skips for its tier', async () => {
    const packageDir = writeTranslatedCloudPackage({ testEnvironment: { tier: 'local' } });
    const reportPath = join(root, 'skip-report.json');

    await runE2e({ ...cloudOptions(packageDir, reportPath), locale: 'ja' });

    const report = JSON.parse(readFileSync(reportPath, 'utf8')) as SkipReport;
    expect(report.preRunSkipped).toEqual([
      expect.objectContaining({ id: 'translation-golden', reason: 'skipped_tier_mismatch', contentLocale: 'ja' }),
    ]);
  });

  it('gives the content locale to the selected guide of a skipped run, not to a prerequisite', async () => {
    const packageDir = writeTranslatedCloudPackage({ depends: ['prerequisite'] });
    addPrerequisite([{ type: 'snippet-ref', snippetId: 'shared-step' }]);
    const reportPath = join(root, 'skip-report.json');

    await runE2e({ ...cloudOptions(packageDir, reportPath), locale: 'ja' });

    const report = JSON.parse(readFileSync(reportPath, 'utf8')) as SkipReport;
    const locales = Object.fromEntries(report.preRunSkipped.map((skip) => [skip.id, skip.contentLocale]));
    expect(locales).toEqual({ prerequisite: undefined, 'translation-golden': 'ja' });
  });

  it('reports the selected guide and its locale when a run with a prerequisite fails to start', async () => {
    const packageDir = writeTranslatedCloudPackage({ depends: ['prerequisite'] });
    addPrerequisite([{ type: 'interactive', action: 'highlight', reftarget: '[data-testid="a"]', content: 'Look' }]);
    jest.spyOn(CleanEnvironment.prototype, 'reset').mockRejectedValue(new Error('compose is down'));
    const compiled = await compilePackageLocale(packageDir, 'ja');
    const reportPath = join(root, 'failure-report.json');

    await expect(runE2e({ ...cloudOptions(packageDir, reportPath), locale: 'ja', clean: true })).rejects.toThrow(
      'CLI exited with'
    );

    expect(JSON.parse(readFileSync(reportPath, 'utf8')).guide).toMatchObject({
      id: 'translation-golden',
      contentLocale: 'ja',
      contentDigest: contentDigest(compiled),
    });
  });

  it.each(['selected root', 'required dependency'] as const)(
    'refuses a duplicated %s before network or browser execution',
    async (duplicated) => {
      const id = duplicated === 'selected root' ? 'cloud-guide' : 'required-guide';
      if (duplicated === 'required dependency') {
        const packageDir = join(root, 'cloud-guide');
        writeFileSync(
          join(packageDir, 'manifest.json'),
          JSON.stringify({
            id: 'cloud-guide',
            type: 'guide',
            depends: ['required-guide'],
            testEnvironment: { tier: 'cloud' },
          })
        );
      }
      for (const suffix of ['one', 'two']) {
        const duplicateDir = join(root, `renamed-${suffix}`);
        mkdirSync(duplicateDir);
        writeFileSync(
          join(duplicateDir, 'manifest.json'),
          JSON.stringify({ id, type: 'guide', testEnvironment: { tier: 'cloud' } })
        );
        writeFileSync(join(duplicateDir, 'content.json'), JSON.stringify({ id, title: 'Duplicate guide', blocks: [] }));
      }
      const reportPath = join(root, 'duplicate-package-report.json');
      const options = E2eCommand.parse({
        package: join(root, 'cloud-guide'),
        repository: root,
        tier: 'cloud',
        cloudStackPoolManagerUrl: `${managerOrigin}/`,
        cloudStackPoolManagerToken: tokenVariable,
        cloudStackPoolId: 'ci',
        output: reportPath,
        artifacts: join(root, 'artifacts'),
      });

      await expect(runE2e(options)).rejects.toThrow(`CLI exited with ${ExitCode.CONFIGURATION_ERROR}`);
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(runPlaywrightTests).not.toHaveBeenCalled();
      expect(runPlaywrightChain).not.toHaveBeenCalled();
      const report = JSON.parse(readFileSync(reportPath, 'utf8')) as Report;
      expect(report.outcome).not.toBe('passed');
      expect(report.errorMessage).toContain(`Selected local cloud graph contains duplicate package ID "${id}"`);
    }
  );

  it.each(['root', 'dependency', 'alternative provider'] as const)(
    'reports a dropped %s build error before network or browser execution',
    async (invalidPackage) => {
      const packageDir = join(root, 'cloud-guide');
      let invalidDir = packageDir;
      let invalidId = 'cloud-guide';
      if (invalidPackage !== 'root') {
        invalidId = 'prerequisite';
        invalidDir = join(root, invalidId);
        mkdirSync(invalidDir);
        writeFileSync(
          join(invalidDir, 'manifest.json'),
          JSON.stringify({
            id: invalidId,
            type: 'guide',
            provides: ['dashboard-ready'],
            testEnvironment: { tier: 'cloud' },
          })
        );
        writeFileSync(
          join(packageDir, 'manifest.json'),
          JSON.stringify({
            id: 'cloud-guide',
            type: 'guide',
            depends: [invalidPackage === 'dependency' ? invalidId : 'dashboard-ready'],
            testEnvironment: { tier: 'cloud' },
          })
        );
        if (invalidPackage === 'alternative provider') {
          const alternativeDir = join(root, 'alternative');
          mkdirSync(alternativeDir);
          writeFileSync(
            join(alternativeDir, 'manifest.json'),
            JSON.stringify({
              id: 'alternative',
              type: 'guide',
              provides: ['dashboard-ready'],
              testEnvironment: { tier: 'cloud' },
            })
          );
          writeFileSync(
            join(alternativeDir, 'content.json'),
            JSON.stringify({ id: 'alternative', title: 'Alternative', blocks: [] })
          );
        }
      }
      writeFileSync(
        join(invalidDir, 'content.json'),
        JSON.stringify({ id: 'wrong-id', title: 'Mismatched guide', blocks: [] })
      );
      const reportPath = join(root, 'invalid-catalog-report.json');

      await expect(runE2e(cloudOptions(packageDir, reportPath))).rejects.toThrow(
        `CLI exited with ${ExitCode.CONFIGURATION_ERROR}`
      );

      expect(fetchSpy).not.toHaveBeenCalled();
      expect(runPlaywrightTests).not.toHaveBeenCalled();
      expect(runPlaywrightChain).not.toHaveBeenCalled();
      const report = JSON.parse(readFileSync(reportPath, 'utf8')) as Report;
      expect(report.outcome).toBe('configuration_error');
      expect(report.errorMessage).toContain(
        `ID mismatch: content.json has "wrong-id", manifest.json has "${invalidId}"`
      );
    }
  );

  it.each(['content.json', 'manifest.json'] as const)(
    'rejects externally linked selected %s before reading any linked bytes',
    async (name) => {
      const outside = mkdtempSync(join(tmpdir(), 'pathfinder-outside-guide-'));
      const linkedPath = join(root, 'cloud-guide', name);
      const marker = 'External linked content marker';
      try {
        const externalPath = join(outside, name);
        writeFileSync(externalPath, JSON.stringify({ id: 'cloud-guide', type: 'guide', title: marker }));
        rmSync(linkedPath);
        symlinkSync(externalPath, linkedPath);
        const readSpy = jest.spyOn(fs, 'readFileSync');
        try {
          const reportPath = join(root, `linked-${name}-report.json`);
          await expect(runE2e(cloudOptions(join(root, 'cloud-guide'), reportPath))).rejects.toThrow(
            `CLI exited with ${ExitCode.CONFIGURATION_ERROR}`
          );
          expect(readSpy.mock.calls.some(([path]) => path === linkedPath || path === externalPath)).toBe(false);
          expect(fetchSpy).not.toHaveBeenCalled();
          expect(runPlaywrightTests).not.toHaveBeenCalled();
          expect(runPlaywrightChain).not.toHaveBeenCalled();
          const report = JSON.parse(readFileSync(reportPath, 'utf8')) as Report;
          expect(report.outcome).not.toBe('passed');
          expect(report.errorMessage).toContain('symbolic link');
          expect(
            [readFileSync(reportPath, 'utf8'), ...logSpy.mock.calls.flat(), ...errorSpy.mock.calls.flat()].join(' ')
          ).not.toContain(marker);
        } finally {
          readSpy.mockRestore();
        }
      } finally {
        rmSync(outside, { recursive: true, force: true });
      }
    }
  );

  it('rejects a missing explicit repository before reading a linked selected manifest', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'pathfinder-outside-manifest-'));
    const manifestPath = join(root, 'cloud-guide', 'manifest.json');
    const externalPath = join(outside, 'manifest.json');
    const marker = 'External linked manifest marker';
    try {
      writeFileSync(externalPath, JSON.stringify({ id: 'cloud-guide', type: 'guide', description: marker }));
      rmSync(manifestPath);
      symlinkSync(externalPath, manifestPath);
      const reportPath = join(root, 'missing-repository-report.json');
      const options = {
        ...cloudOptions(join(root, 'cloud-guide'), reportPath),
        repository: join(root, 'missing-repository.json'),
      };
      const readSpy = jest.spyOn(fs, 'readFileSync');
      try {
        await expect(runE2e(options)).rejects.toThrow(`CLI exited with ${ExitCode.CONFIGURATION_ERROR}`);
        expect(readSpy.mock.calls.some(([path]) => path === manifestPath || path === externalPath)).toBe(false);
        expect(fetchSpy).not.toHaveBeenCalled();
        expect(runPlaywrightTests).not.toHaveBeenCalled();
        expect(runPlaywrightChain).not.toHaveBeenCalled();
        const report = JSON.parse(readFileSync(reportPath, 'utf8')) as Report;
        expect(report.outcome).toBe('configuration_error');
        expect(report.errorMessage).toContain('Local repository not found');
        expect(
          [readFileSync(reportPath, 'utf8'), ...logSpy.mock.calls.flat(), ...errorSpy.mock.calls.flat()].join(' ')
        ).not.toContain(marker);
      } finally {
        readSpy.mockRestore();
      }
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it.each(
    (['local', 'cloud'] as const).flatMap((tier) =>
      [true, false].flatMap((withRepository) =>
        (['external symbolic', 'in-root symbolic', 'dangling symbolic', 'hard', 'directory'] as const).map(
          (sourceKind) => ({ tier, withRepository, sourceKind })
        )
      )
    )
  )(
    'rejects a $sourceKind $tier-tier selected manifest without reading it (repository: $withRepository)',
    async ({ tier, withRepository, sourceKind }) => {
      const packageDir = join(root, 'cloud-guide');
      const manifestPath = join(packageDir, 'manifest.json');
      const outside = mkdtempSync(join(tmpdir(), 'pathfinder-unsafe-manifest-'));
      const targetPath = join(sourceKind === 'in-root symbolic' ? root : outside, 'manifest.json');
      try {
        writeFileSync(targetPath, JSON.stringify({ id: 'cloud-guide', type: 'guide', testEnvironment: { tier } }));
        rmSync(manifestPath);
        if (sourceKind === 'directory') {
          mkdirSync(manifestPath);
        } else if (sourceKind === 'hard') {
          linkSync(targetPath, manifestPath);
        } else {
          symlinkSync(sourceKind === 'dangling symbolic' ? join(outside, 'missing.json') : targetPath, manifestPath);
        }
        const reportPath = join(root, 'unsafe-manifest-report.json');
        const options = E2eCommand.parse({
          package: packageDir,
          ...(withRepository ? { repository: root } : {}),
          tier: 'cloud',
          output: reportPath,
          artifacts: join(root, 'artifacts'),
        });
        const readSpy = jest.spyOn(fs, 'readFileSync');
        try {
          await expect(runE2e(options)).rejects.toThrow(`CLI exited with ${ExitCode.CONFIGURATION_ERROR}`);
          expect(readSpy.mock.calls.some(([path]) => path === manifestPath || path === targetPath)).toBe(false);
          expect(fetchSpy).not.toHaveBeenCalled();
          expect(runPlaywrightTests).not.toHaveBeenCalled();
          expect(runPlaywrightChain).not.toHaveBeenCalled();
          const report = JSON.parse(readFileSync(reportPath, 'utf8')) as Report;
          expect(report.outcome).toBe('configuration_error');
          expect(report.errorMessage).toContain(
            sourceKind === 'directory' ? 'special file' : sourceKind === 'hard' ? 'hard link' : 'symbolic link'
          );
        } finally {
          readSpy.mockRestore();
        }
      } finally {
        rmSync(outside, { recursive: true, force: true });
      }
    }
  );

  it.each(['outside', 'excluded', 'linked directory', 'linked ancestor'] as const)(
    'rejects an unsafe %s local-tier selection before reading its manifest',
    async (location) => {
      const outside = mkdtempSync(join(tmpdir(), 'pathfinder-unsafe-selection-'));
      let packageDir = join(root, 'cloud-guide');
      try {
        if (location === 'outside') {
          packageDir = outside;
        } else if (location === 'excluded') {
          packageDir = join(root, 'scripts', 'local-guide');
          mkdirSync(packageDir, { recursive: true });
        }
        const manifestPath = join(packageDir, 'manifest.json');
        writeFileSync(
          manifestPath,
          JSON.stringify({ id: 'local-only', type: 'guide', testEnvironment: { tier: 'local' } })
        );
        if (location === 'linked directory' || location === 'linked ancestor') {
          const linked = join(root, 'linked');
          symlinkSync(location === 'linked directory' ? packageDir : root, linked);
          packageDir = location === 'linked directory' ? linked : join(linked, 'cloud-guide');
        }
        const reportPath = join(root, 'unsafe-selection-report.json');
        const readSpy = jest.spyOn(fs, 'readFileSync');
        try {
          await expect(runE2e(cloudOptions(packageDir, reportPath))).rejects.toThrow(
            `CLI exited with ${ExitCode.CONFIGURATION_ERROR}`
          );
          expect(
            readSpy.mock.calls.some(([path]) => path === manifestPath || path === join(packageDir, 'manifest.json'))
          ).toBe(false);
          expect(fetchSpy).not.toHaveBeenCalled();
          expect(runPlaywrightTests).not.toHaveBeenCalled();
          expect(runPlaywrightChain).not.toHaveBeenCalled();
          const report = JSON.parse(readFileSync(reportPath, 'utf8')) as Report;
          expect(report.outcome).toBe('configuration_error');
          expect(report.errorMessage).toContain(
            location === 'outside'
              ? 'outside the local repository'
              : location === 'excluded'
                ? 'outside the package catalog'
                : 'symbolic link'
          );
        } finally {
          readSpy.mockRestore();
        }
      } finally {
        rmSync(outside, { recursive: true, force: true });
      }
    }
  );

  it.each(['directory', 'content.json'] as const)(
    'rejects a linked discovered package %s before reading its manifests or content',
    async (linkedPart) => {
      const outside = mkdtempSync(join(tmpdir(), 'pathfinder-linked-package-'));
      try {
        writeFileSync(join(outside, 'manifest.json'), JSON.stringify({ id: 'outside', type: 'guide' }));
        writeFileSync(join(outside, 'content.json'), JSON.stringify({ id: 'outside', title: 'Outside', blocks: [] }));
        if (linkedPart === 'directory') {
          symlinkSync(outside, join(root, 'linked-package'));
        } else {
          const discovered = join(root, 'discovered-package');
          mkdirSync(discovered);
          writeFileSync(join(discovered, 'manifest.json'), JSON.stringify({ id: 'outside', type: 'guide' }));
          symlinkSync(join(outside, 'content.json'), join(discovered, 'content.json'));
        }
        const readSpy = jest.spyOn(fs, 'readFileSync');
        try {
          const reportPath = join(root, 'linked-package-report.json');
          await expect(runE2e(cloudOptions(join(root, 'cloud-guide'), reportPath))).rejects.toThrow(
            `CLI exited with ${ExitCode.CONFIGURATION_ERROR}`
          );
          expect(readSpy.mock.calls.some(([path]) => typeof path === 'string' && path.startsWith(outside))).toBe(false);
          expect(readSpy.mock.calls.some(([path]) => path === join(root, 'cloud-guide', 'content.json'))).toBe(false);
          expect(readSpy.mock.calls.some(([path]) => path === join(root, 'discovered-package', 'manifest.json'))).toBe(
            false
          );
          expect(readSpy.mock.calls.some(([path]) => path === join(root, 'discovered-package', 'content.json'))).toBe(
            false
          );
          expect(fetchSpy).not.toHaveBeenCalled();
          expect(runPlaywrightTests).not.toHaveBeenCalled();
          expect(runPlaywrightChain).not.toHaveBeenCalled();
          expect((JSON.parse(readFileSync(reportPath, 'utf8')) as Report).errorMessage).toContain('symbolic link');
        } finally {
          readSpy.mockRestore();
        }
      } finally {
        rmSync(outside, { recursive: true, force: true });
      }
    }
  );

  it.each(['selected content', 'selected asset', 'discovered asset'] as const)(
    'rejects a hard-linked %s before loading catalog content or leasing',
    async (location) => {
      const outside = mkdtempSync(join(tmpdir(), 'pathfinder-hard-linked-source-'));
      const externalFile = join(outside, 'data.json');
      try {
        writeFileSync(externalFile, readFileSync(join(root, 'cloud-guide', 'content.json'), 'utf8'));
        let destination: string;
        if (location === 'selected content') {
          destination = join(root, 'cloud-guide', 'content.json');
          rmSync(destination);
        } else {
          const assetDir = join(root, location === 'selected asset' ? 'cloud-guide' : 'discovered-package', 'assets');
          mkdirSync(assetDir, { recursive: true });
          destination = join(assetDir, 'data.json');
        }
        linkSync(externalFile, destination);
        const readSpy = jest.spyOn(fs, 'readFileSync');
        try {
          const reportPath = join(root, 'hard-linked-report.json');
          await expect(runE2e(cloudOptions(join(root, 'cloud-guide'), reportPath))).rejects.toThrow(
            `CLI exited with ${ExitCode.CONFIGURATION_ERROR}`
          );
          expect(readSpy.mock.calls.some(([path]) => path === externalFile || path === destination)).toBe(false);
          expect(readSpy.mock.calls.some(([path]) => path === join(root, 'cloud-guide', 'content.json'))).toBe(false);
          expect(readSpy.mock.calls.some(([path]) => path === join(root, 'discovered-package', 'manifest.json'))).toBe(
            false
          );
          expect(fetchSpy).not.toHaveBeenCalled();
          expect(runPlaywrightTests).not.toHaveBeenCalled();
          expect(runPlaywrightChain).not.toHaveBeenCalled();
          expect((JSON.parse(readFileSync(reportPath, 'utf8')) as Report).errorMessage).toContain('hard link');
        } finally {
          readSpy.mockRestore();
        }
      } finally {
        rmSync(outside, { recursive: true, force: true });
      }
    }
  );

  it('rejects a link inside assets before loading catalog content or leasing', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'pathfinder-linked-asset-'));
    try {
      const assetDir = join(root, 'cloud-guide', 'assets');
      mkdirSync(assetDir);
      const externalFile = join(outside, 'data.json');
      writeFileSync(externalFile, '{}');
      symlinkSync(externalFile, join(assetDir, 'data.json'));
      const readSpy = jest.spyOn(fs, 'readFileSync');
      try {
        const reportPath = join(root, 'linked-asset-report.json');
        await expect(runE2e(cloudOptions(join(root, 'cloud-guide'), reportPath))).rejects.toThrow(
          `CLI exited with ${ExitCode.CONFIGURATION_ERROR}`
        );
        expect(readSpy.mock.calls.some(([path]) => path === externalFile)).toBe(false);
        expect(readSpy.mock.calls.some(([path]) => path === join(root, 'cloud-guide', 'content.json'))).toBe(false);
        expect(fetchSpy).not.toHaveBeenCalled();
        expect(runPlaywrightTests).not.toHaveBeenCalled();
        expect(runPlaywrightChain).not.toHaveBeenCalled();
        expect((JSON.parse(readFileSync(reportPath, 'utf8')) as Report).errorMessage).toContain('symbolic link');
      } finally {
        readSpy.mockRestore();
      }
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('rejects an in-root content link and ignores excluded dependency trees', () => {
    writeFileSync(join(root, 'other-content.json'), readFileSync(join(root, 'cloud-guide', 'content.json')));
    rmSync(join(root, 'cloud-guide', 'content.json'));
    symlinkSync(join(root, 'other-content.json'), join(root, 'cloud-guide', 'content.json'));
    expect(() => assertLocalCloudCheckoutSources(root, join(root, 'cloud-guide'))).toThrow('symbolic link');
    rmSync(join(root, 'cloud-guide', 'content.json'));
    mkdirSync(join(root, 'node_modules'));
    symlinkSync(join(root, 'other-content.json'), join(root, 'node_modules', 'linked-content.json'));
    expect(() => assertLocalCloudCheckoutSources(root, join(root, 'cloud-guide'))).not.toThrow();
  });

  it.each(['index file', 'checkout directory'] as const)(
    'retires the exact fake lease with an %s after target preflight fails',
    async (repositoryInput) => {
      const reportPath = join(root, 'report.json');
      if (repositoryInput === 'checkout directory') {
        rmSync(join(root, 'repository.json'));
      }
      const options = E2eCommand.parse({
        package: join(root, 'cloud-guide'),
        repository: repositoryInput === 'checkout directory' ? root : join(root, 'repository.json'),
        tier: 'cloud',
        cloudStackPoolManagerUrl: `${managerOrigin}/`,
        cloudStackPoolManagerToken: tokenVariable,
        cloudStackPoolId: 'ci',
        output: reportPath,
        artifacts: join(root, 'artifacts'),
      });

      await expect(runE2e(options)).rejects.toThrow(`CLI exited with ${ExitCode.CONFIGURATION_ERROR}`);

      const requests = fetchSpy.mock.calls.map(([input, init]) => ({
        url: new URL(input.toString()),
        init: init as RequestInit,
      }));
      expect(requests.map(({ url }) => `${url.origin}${url.pathname}`)).toEqual([
        `${managerOrigin}/v1/leases`,
        `${targetOrigin}/api/health`,
        `${targetOrigin}/api/plugins`,
        `${managerOrigin}/v1/leases/lease-for-cloud-guide/retire`,
      ]);
      expect(requests[0]!.init.headers).toMatchObject({ Authorization: `Bearer ${callerToken}` });
      expect(requests[3]!.init.headers).toMatchObject({ Authorization: `Bearer ${callerToken}` });
      expect(requests[1]!.init.headers).not.toHaveProperty('Authorization');
      expect(requests[2]!.init.headers).toMatchObject({ Authorization: `Bearer ${runnerToken}` });
      expect(requests[2]!.init.redirect).toBe('error');
      expect(JSON.parse(requests[3]!.init.body as string)).toMatchObject({ outcome: 'failed', used: true });
      expect(runPlaywrightTests).not.toHaveBeenCalled();
      expect(runPlaywrightChain).not.toHaveBeenCalled();
      expect(exitSpy).toHaveBeenCalledWith(ExitCode.CONFIGURATION_ERROR);
      const report = JSON.parse(readFileSync(reportPath, 'utf8')) as Report;
      expect(report.outcome).not.toBe('passed');
      expect(report.errorMessage).toContain('Required plugin "required-plugin" is not installed');
      expect(report.target.url).toBe(`${targetOrigin}/`);
      expect(report.guide).toMatchObject({
        id: 'cloud-guide',
        path: join(root, 'cloud-guide', 'content.json'),
        targetUrl: `${targetOrigin}/`,
        contentDigest: contentDigest(readFileSync(join(root, 'cloud-guide', 'content.json'), 'utf8')),
      });
      expect(report.steps).toEqual([]);
      const reportAndLogs = [
        readFileSync(reportPath, 'utf8'),
        ...logSpy.mock.calls.flat(),
        ...errorSpy.mock.calls.flat(),
      ].join(' ');
      expect(reportAndLogs).not.toContain(callerToken);
      expect(reportAndLogs).not.toContain(runnerToken);
      if (repositoryInput === 'checkout directory') {
        expect(existsSync(join(root, 'repository.json'))).toBe(false);
      }
    }
  );

  it.each([
    { type: 'path', milestoneCount: 1, requirement: { plugins: ['required-plugin'] }, error: 'Required plugin' },
    { type: 'path', milestoneCount: 2, requirement: { minVersion: '99.0.0' }, error: 'minVersion' },
    { type: 'journey', milestoneCount: 1, requirement: { minVersion: '99.0.0' }, error: 'minVersion' },
    { type: 'journey', milestoneCount: 2, requirement: { plugins: ['required-plugin'] }, error: 'Required plugin' },
  ])(
    'keeps the $type root identity after $error preflight failure with $milestoneCount milestones',
    async ({ type, milestoneCount, requirement, error }) => {
      const packageDir = join(root, 'selected-package');
      mkdirSync(packageDir);
      const milestones = ['cloud-guide'];
      writeFileSync(
        join(root, 'cloud-guide', 'manifest.json'),
        JSON.stringify({ id: 'cloud-guide', type: 'guide', testEnvironment: { tier: 'cloud', ...requirement } })
      );
      if (milestoneCount === 2) {
        const secondDir = join(root, 'second-guide');
        mkdirSync(secondDir);
        writeFileSync(
          join(secondDir, 'manifest.json'),
          JSON.stringify({ id: 'second-guide', type: 'guide', testEnvironment: { tier: 'cloud' } })
        );
        writeFileSync(
          join(secondDir, 'content.json'),
          JSON.stringify({ id: 'second-guide', title: 'Second guide', blocks: [] })
        );
        milestones.push('second-guide');
      }
      writeFileSync(
        join(packageDir, 'manifest.json'),
        JSON.stringify({ id: 'selected-package', type, milestones, testEnvironment: { tier: 'cloud' } })
      );
      writeFileSync(
        join(packageDir, 'content.json'),
        JSON.stringify({ id: 'selected-package', title: 'Selected package', blocks: [] })
      );
      const reportPath = join(root, 'selection-preflight-report.json');

      await expect(runE2e(cloudOptions(packageDir, reportPath))).rejects.toThrow(
        `CLI exited with ${ExitCode.CONFIGURATION_ERROR}`
      );

      const report = JSON.parse(readFileSync(reportPath, 'utf8')) as {
        selection: { id: string; type: string };
        reports: Report[];
      };
      expect(report.selection).toEqual({ id: 'selected-package', type });
      expect(report.reports).toHaveLength(1);
      expect(report.reports[0]).toMatchObject({
        outcome: 'configuration_error',
        errorMessage: expect.stringContaining(error),
        guide: {
          id: 'selected-package',
          title: 'selected-package',
          path: 'selected-package',
          targetUrl: `${targetOrigin}/`,
        },
        steps: [],
      });
      expect(report.reports[0]!.guide.contentDigest).toBeUndefined();
      expect(runPlaywrightTests).not.toHaveBeenCalled();
      expect(runPlaywrightChain).not.toHaveBeenCalled();
      const retireRequests = fetchSpy.mock.calls.filter(([input]) =>
        new URL(input.toString()).pathname.endsWith('/retire')
      );
      expect(retireRequests).toHaveLength(1);
      expect(JSON.parse((retireRequests[0]![1] as RequestInit).body as string)).toMatchObject({
        outcome: 'failed',
        used: true,
      });
    }
  );

  it('reports the unexecuted selected root and retirement warning when a prerequisite fails post-lease preflight', async () => {
    const packageDir = join(root, 'cloud-guide');
    writeFileSync(
      join(packageDir, 'manifest.json'),
      JSON.stringify({
        id: 'cloud-guide',
        type: 'guide',
        depends: ['required-guide'],
        testEnvironment: { tier: 'cloud' },
      })
    );
    const prerequisiteDir = join(root, 'required-guide');
    mkdirSync(prerequisiteDir);
    writeFileSync(
      join(prerequisiteDir, 'manifest.json'),
      JSON.stringify({
        id: 'required-guide',
        type: 'guide',
        testEnvironment: { tier: 'cloud', minVersion: '12.2.0' },
      })
    );
    writeFileSync(
      join(prerequisiteDir, 'content.json'),
      JSON.stringify({
        id: 'required-guide',
        title: 'Required guide',
        blocks: [{ type: 'interactive', action: 'highlight', reftarget: 'body', content: 'Inspect' }],
      })
    );
    const originalFetch = fetchSpy.getMockImplementation()!;
    fetchSpy.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const pathname = new URL(input.toString()).pathname;
      if (pathname === '/api/health') {
        return Promise.resolve(jsonResponse({ database: 'ok' }));
      }
      if (pathname === '/api/frontend/settings') {
        return Promise.resolve(jsonResponse({ buildInfo: {} }));
      }
      if (pathname === '/v1/leases/lease-for-cloud-guide/retire') {
        return Promise.resolve(
          jsonResponse({ error: { code: 'unavailable', message: 'Retirement unavailable' } }, 503)
        );
      }
      return originalFetch(input, init);
    });
    const reportPath = join(root, 'prerequisite-preflight-report.json');

    await expect(runE2e(cloudOptions(packageDir, reportPath))).rejects.toThrow(
      `CLI exited with ${ExitCode.CONFIGURATION_ERROR}`
    );

    expect(fetchSpy.mock.calls.map(([input]) => new URL(input.toString()).pathname)).toEqual([
      '/v1/leases',
      '/api/health',
      '/api/frontend/settings',
      '/v1/leases/lease-for-cloud-guide/retire',
    ]);
    expect(runPlaywrightTests).not.toHaveBeenCalled();
    expect(runPlaywrightChain).not.toHaveBeenCalled();
    const report = JSON.parse(readFileSync(reportPath, 'utf8')) as Report;
    expect(report.outcome).toBe('configuration_error');
    expect(report.errorMessage).toContain('Manifest pre-flight failed for required-guide: minVersion');
    expect(report.target.url).toBe(`${targetOrigin}/`);
    expect(report.guide).toMatchObject({
      id: 'cloud-guide',
      path: join(packageDir, 'content.json'),
      targetUrl: `${targetOrigin}/`,
      contentDigest: contentDigest(readFileSync(join(packageDir, 'content.json'), 'utf8')),
    });
    expect(report.steps).toEqual([]);
    expect(report.cleanupWarnings).toEqual([expect.stringContaining('Failed to retire Cloud stack lease')]);
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('Failed to retire Cloud stack lease'));
    const reportAndLogs = [
      readFileSync(reportPath, 'utf8'),
      ...logSpy.mock.calls.flat(),
      ...errorSpy.mock.calls.flat(),
      ...warnSpy.mock.calls.flat(),
    ].join(' ');
    expect(reportAndLogs).not.toContain(callerToken);
    expect(reportAndLogs).not.toContain(runnerToken);
  });

  it.each([
    { name: 'health without version', health: { database: 'ok' } },
    { name: 'conflicting health version', health: { database: 'ok', version: '10.0.0' } },
  ])('executes a local cloud guide after $name when frontend settings meet minVersion', async ({ health }) => {
    const packageDir = join(root, 'cloud-guide');
    writeFileSync(
      join(packageDir, 'manifest.json'),
      JSON.stringify({
        id: 'cloud-guide',
        type: 'guide',
        testEnvironment: { tier: 'cloud', minVersion: '12.2.0', plugins: ['required-plugin'] },
      })
    );
    allowRequiredPlugin();
    const originalFetch = fetchSpy.getMockImplementation()!;
    fetchSpy.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const pathname = new URL(input.toString()).pathname;
      if (pathname === '/api/health') {
        return Promise.resolve(jsonResponse(health));
      }
      if (pathname === '/api/frontend/settings') {
        return Promise.resolve(jsonResponse({ buildInfo: { version: '13.3.0-35886682902' } }));
      }
      return originalFetch(input, init);
    });
    jest.mocked(runPlaywrightTests).mockResolvedValue({
      success: true,
      exitCode: ExitCode.SUCCESS,
      resultsData: fakeGuideData('cloud-guide', true),
    });
    const reportPath = join(root, 'version-pass-report.json');
    await expect(runE2e(cloudOptions(packageDir, reportPath))).resolves.toMatchObject({ status: 'ok' });
    expect(runPlaywrightTests).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls.map(([input]) => new URL(input.toString()).pathname)).toEqual([
      '/v1/leases',
      '/api/health',
      '/api/frontend/settings',
      '/api/plugins',
      '/v1/leases/lease-for-cloud-guide/retire',
    ]);
    const settingsRequest = fetchSpy.mock.calls[2]![1] as RequestInit;
    expect(settingsRequest.headers).toMatchObject({ Authorization: `Bearer ${runnerToken}` });
    expect(settingsRequest.redirect).toBe('error');
    expect((fetchSpy.mock.calls[1]![1] as RequestInit).headers).not.toHaveProperty('Authorization');
    expect(JSON.parse(readFileSync(reportPath, 'utf8'))).toMatchObject({ outcome: 'passed' });
  });

  it('fails on an explicitly empty minVersion and retires the fake lease before browser execution', async () => {
    const packageDir = join(root, 'cloud-guide');
    writeFileSync(
      join(packageDir, 'manifest.json'),
      JSON.stringify({ id: 'cloud-guide', type: 'guide', testEnvironment: { tier: 'cloud', minVersion: '' } })
    );
    const reportPath = join(root, 'empty-min-version-report.json');
    await expect(runE2e(cloudOptions(packageDir, reportPath))).rejects.toThrow(
      `CLI exited with ${ExitCode.CONFIGURATION_ERROR}`
    );
    expect(fetchSpy.mock.calls.map(([input]) => new URL(input.toString()).pathname)).toEqual([
      '/v1/leases',
      '/api/health',
      '/v1/leases/lease-for-cloud-guide/retire',
    ]);
    expect(runPlaywrightTests).not.toHaveBeenCalled();
    expect(runPlaywrightChain).not.toHaveBeenCalled();
    const report = JSON.parse(readFileSync(reportPath, 'utf8')) as Report;
    expect(report.outcome).not.toBe('passed');
    expect(report.errorMessage).toContain('minVersion must not be empty');
    expect(report.guide.id).toBe('cloud-guide');
  });

  it.each([
    {
      name: 'no permission',
      permissions: [],
      credentials: [`docs.example=${tokenVariable}`],
      expectedExit: ExitCode.SUCCESS,
    },
    {
      name: 'wrong-host permission',
      permissions: ['play.grafana.org'],
      credentials: [`docs.example=${tokenVariable}`, `play.grafana.org=${tokenVariable}`],
      expectedExit: ExitCode.SUCCESS,
    },
    {
      name: 'missing credentials',
      permissions: ['docs.example'],
      credentials: [],
      expectedExit: ExitCode.CONFIGURATION_ERROR,
    },
  ])('does not execute named mutation with $name', async ({ permissions, credentials, expectedExit }) => {
    const packageDir = join(root, 'cloud-guide');
    writeFileSync(
      join(packageDir, 'manifest.json'),
      JSON.stringify({
        id: 'cloud-guide',
        type: 'guide',
        testEnvironment: { tier: 'cloud', instance: 'docs.example' },
      })
    );
    writeFileSync(
      join(packageDir, 'content.json'),
      JSON.stringify({
        id: 'cloud-guide',
        title: 'Cloud guide',
        blocks: [{ type: 'interactive', action: 'button', reftarget: 'Save', content: 'Test' }],
      })
    );
    fetchSpy.mockImplementation(async (input: RequestInfo | URL) => {
      const url = new URL(input.toString());
      if (url.pathname === '/api/health') {
        return jsonResponse({ database: 'ok', version: '12.0.0' });
      }
      if (url.pathname === '/api/serviceaccounts/search') {
        return jsonResponse({ serviceAccounts: [] });
      }
      throw new Error(`Unexpected request: ${url.pathname}`);
    });
    const reportPath = join(root, 'unauthorized-report.json');
    const execution = runE2e(
      E2eCommand.parse({
        package: packageDir,
        repository: root,
        tier: 'cloud',
        cloudInstanceAdminToken: credentials,
        allowCloudInstanceMutations: permissions,
        output: reportPath,
        artifacts: join(root, 'artifacts'),
      })
    );
    if (expectedExit === ExitCode.SUCCESS) {
      await expect(execution).resolves.toMatchObject({ status: 'ok' });
    } else {
      await expect(execution).rejects.toThrow(`CLI exited with ${expectedExit}`);
    }
    expect(runPlaywrightTests).not.toHaveBeenCalled();
    expect(runPlaywrightChain).not.toHaveBeenCalled();
    const report = JSON.parse(readFileSync(reportPath, 'utf8'));
    expect(JSON.stringify(report)).not.toContain('mutationAuthorization');
    if (expectedExit === ExitCode.SUCCESS) {
      expect(report.preRunSkipped).toEqual([expect.objectContaining({ reason: 'skipped_unsafe_shared_stack' })]);
    }
  });

  it.each([
    { action: 'button', reftarget: 'Save', level: 'mutating' },
    { action: 'formfill', reftarget: '#input', level: 'possibly_mutating' },
    { action: undefined, reftarget: '#unknown', level: 'unknown' },
  ])(
    'executes explicitly authorized $level named guides and reports evidence',
    async ({ action, reftarget, level }) => {
      const host = 'docs.example';
      const packageDir = join(root, 'cloud-guide');
      writeFileSync(
        join(packageDir, 'manifest.json'),
        JSON.stringify({
          id: 'cloud-guide',
          type: 'guide',
          testEnvironment: { tier: 'cloud', instance: host },
        })
      );
      writeFileSync(
        join(packageDir, 'content.json'),
        JSON.stringify({
          id: 'cloud-guide',
          title: 'Cloud guide',
          blocks: [
            level === 'unknown'
              ? { type: 'terminal', command: 'echo test', content: 'Test' }
              : { type: 'interactive', action, reftarget, content: 'Test' },
          ],
        })
      );
      fetchSpy.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(input.toString());
        if (url.hostname !== host) {
          throw new Error(`Unexpected target: ${url.origin}`);
        }
        if (url.pathname === '/api/health') {
          return jsonResponse({ database: 'ok', version: '12.0.0' });
        }
        if (url.pathname === '/api/serviceaccounts/search') {
          return jsonResponse({ serviceAccounts: [] });
        }
        if (url.pathname === '/api/serviceaccounts') {
          return jsonResponse({ id: 42 });
        }
        if (url.pathname === '/api/serviceaccounts/42/tokens') {
          return jsonResponse({ key: runnerToken });
        }
        if (url.pathname === '/api/serviceaccounts/42' && init?.method === 'DELETE') {
          return jsonResponse({});
        }
        throw new Error(`Unexpected request: ${url.pathname}`);
      });
      const data = fakeGuideData('cloud-guide', true);
      data.guide.targetUrl = `https://${host}/`;
      jest
        .mocked(runPlaywrightTests)
        .mockResolvedValue({ success: true, exitCode: ExitCode.SUCCESS, resultsData: data });
      const reportPath = join(root, 'authorized-report.json');
      await expect(
        runE2e(
          E2eCommand.parse({
            package: packageDir,
            repository: root,
            tier: 'cloud',
            cloudInstanceAdminToken: [`${host}=${tokenVariable}`],
            allowCloudInstanceMutations: [host],
            output: reportPath,
            artifacts: join(root, 'artifacts'),
          })
        )
      ).resolves.toMatchObject({ status: 'ok' });
      expect(runPlaywrightTests).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          targetUrl: `https://${host}/`,
          token: runnerToken,
        })
      );
      expect(JSON.parse(readFileSync(reportPath, 'utf8'))).toMatchObject({
        schemaVersion: '1.3.0',
        outcome: 'passed',
        target: { url: `https://${host}/`, mutationAuthorization: { hostname: host, source: 'cli-explicit-host' } },
        guide: { sideEffects: { level } },
      });
      expect(
        fetchSpy.mock.calls.some(
          ([input, init]) =>
            new URL(input.toString()).pathname === '/api/serviceaccounts/42' && init?.method === 'DELETE'
        )
      ).toBe(true);
    }
  );

  it.each([
    { name: 'with', tokenResponse: { key: runnerToken }, reportedTarget: 'https://docs.example/' },
    // A token response without a key is the supported way to reach a target with no credential.
    // Pool leases reject a missing runnerToken before this point.
    { name: 'without', tokenResponse: {}, reportedTarget: undefined },
  ])(
    'reports the shared target on pre-flight failure only when it has a runner credential ($name)',
    async ({ tokenResponse, reportedTarget }) => {
      const host = 'docs.example';
      const packageDir = join(root, 'cloud-guide');
      writeFileSync(
        join(packageDir, 'manifest.json'),
        JSON.stringify({ id: 'cloud-guide', type: 'guide', testEnvironment: { tier: 'cloud', instance: host } })
      );
      fetchSpy.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(input.toString());
        if (url.hostname !== host) {
          throw new Error(`Unexpected target: ${url.origin}`);
        }
        if (url.pathname === '/api/serviceaccounts/search') {
          return jsonResponse({ serviceAccounts: [] });
        }
        if (url.pathname === '/api/serviceaccounts') {
          return jsonResponse({ id: 42 });
        }
        if (url.pathname === '/api/serviceaccounts/42/tokens') {
          return jsonResponse(tokenResponse);
        }
        if (url.pathname === '/api/serviceaccounts/42' && init?.method === 'DELETE') {
          return jsonResponse({});
        }
        if (url.pathname === '/api/health') {
          return jsonResponse({ message: 'unavailable' }, 503);
        }
        throw new Error(`Unexpected request: ${url.pathname}`);
      });
      const reportPath = join(root, 'shared-target-report.json');

      await expect(
        runE2e(
          E2eCommand.parse({
            package: packageDir,
            repository: root,
            tier: 'cloud',
            cloudInstanceAdminToken: [`${host}=${tokenVariable}`],
            output: reportPath,
            artifacts: join(root, 'artifacts'),
          })
        )
      ).rejects.toThrow(`CLI exited with ${ExitCode.CONFIGURATION_ERROR}`);

      expect(runPlaywrightTests).not.toHaveBeenCalled();
      expect(runPlaywrightChain).not.toHaveBeenCalled();
      const report = JSON.parse(readFileSync(reportPath, 'utf8')) as Report;
      expect(report.outcome).not.toBe('passed');
      if (reportedTarget) {
        expect(report.errorMessage).toContain(`Pre-flight check failed for cloud-guide at ${reportedTarget}`);
        expect(report.guide.targetUrl).toBe(reportedTarget);
        expect(report.target.url).toBe(reportedTarget);
      } else {
        expect(report.errorMessage).toContain('Cloud target credential is unavailable for cloud-guide');
        expect(report.guide).not.toHaveProperty('targetUrl');
        expect(report.target.url).toBe('unknown://target');
      }
      expect(
        fetchSpy.mock.calls.some(
          ([input, init]) =>
            new URL(input.toString()).pathname === '/api/serviceaccounts/42' && init?.method === 'DELETE'
        )
      ).toBe(true);
    }
  );

  it('runs without minVersion and retires the fake lease once', async () => {
    allowRequiredPlugin();
    jest.mocked(runPlaywrightTests).mockResolvedValue({
      success: true,
      exitCode: ExitCode.SUCCESS,
      resultsData: fakeGuideData('cloud-guide', true),
    });
    const reportPath = join(root, 'no-min-version-report.json');
    await expect(runE2e(cloudOptions(join(root, 'cloud-guide'), reportPath))).resolves.toMatchObject({ status: 'ok' });
    expect(fetchSpy.mock.calls.map(([input]) => new URL(input.toString()).pathname)).toEqual([
      '/v1/leases',
      '/api/health',
      '/api/plugins',
      '/v1/leases/lease-for-cloud-guide/retire',
    ]);
    expect(runPlaywrightTests).toHaveBeenCalledTimes(1);
    expect(JSON.parse(readFileSync(reportPath, 'utf8'))).toMatchObject({ outcome: 'passed' });
    const retireRequest = fetchSpy.mock.calls.at(-1)![1] as RequestInit;
    expect(JSON.parse(retireRequest.body as string)).toMatchObject({ outcome: 'passed', sideEffectLevel: 'readonly' });
  });

  it.each([
    { name: 'missing version', settings: { buildInfo: {} }, status: 200, expected: 'valid buildInfo.version' },
    {
      name: 'invalid version',
      settings: { buildInfo: { version: 'invalid' } },
      status: 200,
      expected: 'valid buildInfo.version',
    },
    { name: 'unauthorized settings', settings: { error: 'unauthorized' }, status: 401, expected: 'HTTP 401' },
    { name: 'redirected settings', settings: {}, status: 302, expected: 'HTTP 302' },
  ])('fails closed on $name and retires the fake lease once', async ({ settings, status, expected }) => {
    const packageDir = join(root, 'cloud-guide');
    writeFileSync(
      join(packageDir, 'manifest.json'),
      JSON.stringify({ id: 'cloud-guide', type: 'guide', testEnvironment: { tier: 'cloud', minVersion: '12.2.0' } })
    );
    const originalFetch = fetchSpy.getMockImplementation()!;
    fetchSpy.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const pathname = new URL(input.toString()).pathname;
      if (pathname === '/api/health') {
        return Promise.resolve(jsonResponse({ database: 'ok', version: '14.0.0' }));
      }
      if (pathname === '/api/frontend/settings') {
        return Promise.resolve(jsonResponse(settings, status));
      }
      return originalFetch(input, init);
    });
    const reportPath = join(root, 'version-failure-report.json');
    await expect(runE2e(cloudOptions(packageDir, reportPath))).rejects.toThrow(
      `CLI exited with ${ExitCode.CONFIGURATION_ERROR}`
    );
    expect(fetchSpy.mock.calls.map(([input]) => new URL(input.toString()).pathname)).toEqual([
      '/v1/leases',
      '/api/health',
      '/api/frontend/settings',
      '/v1/leases/lease-for-cloud-guide/retire',
    ]);
    expect((fetchSpy.mock.calls[2]![1] as RequestInit).redirect).toBe('error');
    expect(runPlaywrightTests).not.toHaveBeenCalled();
    expect(runPlaywrightChain).not.toHaveBeenCalled();
    const report = JSON.parse(readFileSync(reportPath, 'utf8')) as Report;
    expect(report.outcome).not.toBe('passed');
    expect(report.errorMessage).toContain(expected);
    expect(report.target.url).toBe(`${targetOrigin}/`);
    expect(report.guide.id).toBe('cloud-guide');
    const retireRequests = fetchSpy.mock.calls.filter(
      ([input]) => new URL(input.toString()).pathname === '/v1/leases/lease-for-cloud-guide/retire'
    );
    expect(retireRequests).toHaveLength(1);
    const reportAndLogs = [readFileSync(reportPath, 'utf8'), ...errorSpy.mock.calls.flat()].join(' ');
    expect(reportAndLogs).not.toContain(callerToken);
    expect(reportAndLogs).not.toContain(runnerToken);
  });

  it.each([
    { name: 'empty guide', blocks: [] },
    {
      name: 'nested read-only blocks',
      blocks: [{ type: 'section', title: 'Overview', blocks: [{ type: 'markdown', content: 'Read this first' }] }],
    },
  ])('does not lease or pass a $name with no interactive blocks', async ({ blocks }) => {
    const packageDir = join(root, 'cloud-guide');
    writeFileSync(
      join(packageDir, 'content.json'),
      JSON.stringify({ id: 'cloud-guide', title: 'Cloud guide', blocks })
    );
    const reportPath = join(root, 'zero-step-report.json');
    const options = E2eCommand.parse({
      package: packageDir,
      repository: root,
      tier: 'cloud',
      cloudStackPoolManagerUrl: `${managerOrigin}/`,
      cloudStackPoolManagerToken: tokenVariable,
      cloudStackPoolId: 'ci',
      output: reportPath,
      artifacts: join(root, 'artifacts'),
    });

    await expect(runE2e(options)).resolves.toMatchObject({ status: 'ok', summary: 'Nothing to run' });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(runPlaywrightTests).not.toHaveBeenCalled();
    expect(runPlaywrightChain).not.toHaveBeenCalled();
    const report = JSON.parse(readFileSync(reportPath, 'utf8')) as SkipReport;
    expect(report.outcome).toBe('skipped');
    expect(report.summary).toMatchObject({ totalGuides: 1, passedGuides: 0, failedGuides: 0, skippedGuides: 1 });
    expect(report.preRunSkipped).toEqual([
      expect.objectContaining({ id: 'cloud-guide', reason: 'resolution_failed', failed: false }),
    ]);
    expect(report.preRunSkipped[0]!.message).toContain('no interactive blocks to test');
  });

  it('keeps a guide with an interactive block nested in a section eligible for cloud routing', async () => {
    const packageDir = join(root, 'cloud-guide');
    writeFileSync(
      join(packageDir, 'content.json'),
      JSON.stringify({
        id: 'cloud-guide',
        title: 'Cloud guide',
        blocks: [
          {
            type: 'section',
            title: 'Setup',
            blocks: [
              {
                type: 'interactive',
                action: 'highlight',
                reftarget: '[data-testid="step"]',
                content: 'Inspect a step',
              },
            ],
          },
        ],
      })
    );
    const options = E2eCommand.parse({
      package: packageDir,
      repository: root,
      tier: 'cloud',
      cloudStackPoolManagerUrl: `${managerOrigin}/`,
      cloudStackPoolManagerToken: tokenVariable,
      cloudStackPoolId: 'ci',
      output: join(root, 'nested-interactive-report.json'),
      artifacts: join(root, 'artifacts'),
    });

    await expect(runE2e(options)).rejects.toThrow(`CLI exited with ${ExitCode.CONFIGURATION_ERROR}`);
    expect(fetchSpy.mock.calls.map(([input]) => new URL(input.toString()).pathname)).toEqual([
      '/v1/leases',
      '/api/health',
      '/api/plugins',
      '/v1/leases/lease-for-cloud-guide/retire',
    ]);
  });

  it.each([
    {
      name: 'nested snippet reference',
      block: {
        type: 'section',
        title: 'Setup',
        blocks: [{ type: 'snippet-ref', snippetId: 'published-snippet' }],
      },
      expected: 'snippet-ref',
    },
    {
      name: 'navigate openGuide',
      block: {
        type: 'interactive',
        action: 'navigate',
        content: 'Open the next guide',
        reftarget: '/explore',
        openGuide: 'bundled:published-guide',
      },
      expected: 'navigate openGuide',
    },
    {
      name: 'targetAction navigate alias',
      block: {
        type: 'interactive',
        action: 'highlight',
        targetAction: 'navigate',
        content: 'Open guide',
        reftarget: '/explore',
        openGuide: 'published:guide',
      },
      expected: 'navigate openGuide',
    },
    {
      name: 'refTarget legacy doc alias',
      block: {
        type: 'interactive',
        action: 'navigate',
        content: 'Open guide',
        reftarget: '/explore',
        refTarget: '/explore?doc=published:guide',
      },
      expected: 'navigate ?doc= link',
    },
    {
      name: 'nested step legacy doc link',
      block: {
        type: 'multistep',
        content: 'Follow the setup',
        steps: [
          {
            action: 'navigate',
            content: 'Open the next guide',
            reftarget: '/explore?doc=published:guide',
          },
        ],
      },
      expected: 'navigate ?doc= link',
    },
  ])('does not lease or execute for $name', async ({ block, expected }) => {
    const packageDir = join(root, 'cloud-guide');
    const contentPath = join(packageDir, 'content.json');
    const original = JSON.parse(readFileSync(contentPath, 'utf8')) as Record<string, unknown>;
    writeFileSync(contentPath, JSON.stringify({ ...original, blocks: [block] }));
    const reportPath = join(root, 'unsupported-reference-report.json');
    const options = E2eCommand.parse({
      package: packageDir,
      repository: join(root, 'repository.json'),
      tier: 'cloud',
      cloudStackPoolManagerUrl: `${managerOrigin}/`,
      cloudStackPoolManagerToken: tokenVariable,
      cloudStackPoolId: 'ci',
      output: reportPath,
      artifacts: join(root, 'artifacts'),
    });

    await expect(runE2e(options)).resolves.toMatchObject({ status: 'ok', summary: 'Nothing to run' });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(runPlaywrightTests).not.toHaveBeenCalled();
    expect(runPlaywrightChain).not.toHaveBeenCalled();
    expect(exitSpy).not.toHaveBeenCalled();
    const report = JSON.parse(readFileSync(reportPath, 'utf8')) as SkipReport;
    expect(report.outcome).toBe('skipped');
    expect(report.summary).toMatchObject({ totalGuides: 1, passedGuides: 0, failedGuides: 0, skippedGuides: 1 });
    expect(report.preRunSkipped).toEqual([
      expect.objectContaining({ id: 'cloud-guide', reason: 'resolution_failed', failed: false, tier: 'cloud' }),
    ]);
    expect(report.preRunSkipped[0]!.message).toContain('Local cloud guide "cloud-guide"');
    expect(report.preRunSkipped[0]!.message).toContain(expected);
  });

  it.each(['guide', 'path', 'journey'] as const)(
    'rejects a selected cloud %s without credentials before network or browser execution',
    async (type) => {
      const packageDir = join(root, 'selected-package');
      mkdirSync(packageDir);
      writeFileSync(
        join(packageDir, 'manifest.json'),
        JSON.stringify({
          id: 'selected-package',
          type,
          ...(type === 'guide' ? {} : { milestones: ['cloud-guide'] }),
          testEnvironment: { tier: 'cloud' },
        })
      );
      writeFileSync(
        join(packageDir, 'content.json'),
        JSON.stringify({
          id: 'selected-package',
          title: 'Selected package',
          blocks: [{ type: 'interactive', action: 'highlight', reftarget: 'body', content: 'Inspect' }],
        })
      );
      const reportPath = join(root, 'missing-credentials.json');
      await expect(
        runE2e(
          E2eCommand.parse({
            package: packageDir,
            repository: root,
            tier: 'cloud',
            output: reportPath,
            artifacts: join(root, 'artifacts'),
          })
        )
      ).rejects.toThrow(`CLI exited with ${ExitCode.CONFIGURATION_ERROR}`);
      const report = JSON.parse(readFileSync(reportPath, 'utf8')) as Report & {
        reports?: Report[];
        selection?: { id: string; type: string };
      };
      const failure = type === 'guide' ? report : report.reports![0]!;
      expect(failure.outcome).toBe('configuration_error');
      expect(failure.errorMessage).toContain('requires --cloud-instance-admin-token');
      if (type !== 'guide') {
        expect(report.selection).toEqual({ id: 'selected-package', type });
        expect(failure.guide.id).toBe('selected-package');
      }
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(runPlaywrightTests).not.toHaveBeenCalled();
      expect(runPlaywrightChain).not.toHaveBeenCalled();
    }
  );

  it.each(['path', 'journey'] as const)(
    'rejects a local cloud %s whose required milestone lacks named-target credentials',
    async (type) => {
      const packageDir = join(root, 'selected-package');
      mkdirSync(packageDir);
      writeFileSync(
        join(packageDir, 'manifest.json'),
        JSON.stringify({
          id: 'selected-package',
          type,
          milestones: ['cloud-guide'],
          testEnvironment: { tier: 'cloud' },
        })
      );
      writeFileSync(
        join(packageDir, 'content.json'),
        JSON.stringify({ id: 'selected-package', title: 'Selected package', blocks: [] })
      );
      writeFileSync(
        join(root, 'cloud-guide', 'manifest.json'),
        JSON.stringify({
          id: 'cloud-guide',
          type: 'guide',
          testEnvironment: { tier: 'cloud', instance: 'named.example' },
        })
      );
      const reportPath = join(root, 'milestone-missing-credentials.json');
      await expect(runE2e(cloudOptions(packageDir, reportPath))).rejects.toThrow(
        `CLI exited with ${ExitCode.CONFIGURATION_ERROR}`
      );
      const report = JSON.parse(readFileSync(reportPath, 'utf8')) as { reports: Report[] };
      expect(report.reports[0]).toMatchObject({
        outcome: 'configuration_error',
        errorMessage: expect.stringContaining('requires --cloud-instance-admin-token'),
      });
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(runPlaywrightTests).not.toHaveBeenCalled();
      expect(runPlaywrightChain).not.toHaveBeenCalled();
    }
  );

  it.each(['guide', 'path', 'journey'] as const)(
    'skips a local-tier %s without a repository or cloud credentials',
    async (type) => {
      const packageDir = join(root, 'cloud-guide');
      writeFileSync(
        join(packageDir, 'manifest.json'),
        JSON.stringify({
          id: 'local-only',
          type,
          ...(type !== 'guide' ? { milestones: ['cloud-guide'] } : {}),
          testEnvironment: { tier: 'local' },
        })
      );
      const reportPath = join(root, 'tier-skip.json');
      const options = E2eCommand.parse({
        package: packageDir,
        tier: 'cloud',
        output: reportPath,
        artifacts: join(root, 'artifacts'),
      });

      await expect(runE2e(options)).resolves.toMatchObject({ status: 'ok', summary: 'Nothing to run' });
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(runPlaywrightTests).not.toHaveBeenCalled();
      expect(runPlaywrightChain).not.toHaveBeenCalled();
      expect(exitSpy).not.toHaveBeenCalled();
      const report = JSON.parse(readFileSync(reportPath, 'utf8')) as SkipReport;
      expect(report.outcome).toBe('skipped');
      expect(report.selection).toEqual(type !== 'guide' ? { id: 'local-only', type } : undefined);
      expect(report.summary).toMatchObject({ totalGuides: 1, passedGuides: 0, failedGuides: 0, skippedGuides: 1 });
      expect(report.preRunSkipped).toEqual([
        expect.objectContaining({ id: 'local-only', reason: 'skipped_tier_mismatch', failed: false, tier: 'local' }),
      ]);
      expect(report.preRunSkipped[0]!.message).toContain('requires tier "local" rather than cloud');
    }
  );

  it.each(
    (['guide', 'path', 'journey'] as const).flatMap((type) =>
      (['directory', 'index file'] as const).flatMap((repositoryInput) =>
        (['symbolic', 'hard'] as const).map((linkKind) => ({ type, repositoryInput, linkKind }))
      )
    )
  )(
    'skips a local-tier $type with $repositoryInput repository input and an unrelated $linkKind link',
    async ({ type, repositoryInput, linkKind }) => {
      const packageDir = join(root, 'cloud-guide');
      writeFileSync(
        join(packageDir, 'manifest.json'),
        JSON.stringify({
          id: 'local-only',
          type,
          ...(type !== 'guide' ? { milestones: ['cloud-guide'] } : {}),
          testEnvironment: { tier: 'local' },
        })
      );
      const targetPath = join(root, 'unrelated-target.txt');
      writeFileSync(targetPath, 'Unrelated checkout file');
      const linkPath = join(root, 'unrelated-link.txt');
      if (linkKind === 'symbolic') {
        symlinkSync(targetPath, linkPath);
      } else {
        linkSync(targetPath, linkPath);
      }
      const reportPath = join(root, 'linked-checkout-skip.json');
      const options = E2eCommand.parse({
        package: packageDir,
        repository: repositoryInput === 'directory' ? root : join(root, 'repository.json'),
        tier: 'cloud',
        output: reportPath,
        artifacts: join(root, 'artifacts'),
      });
      const readSpy = jest.spyOn(fs, 'readFileSync');
      const scanSpy = jest.spyOn(fs, 'readdirSync');
      try {
        await expect(runE2e(options)).resolves.toMatchObject({ status: 'ok', summary: 'Nothing to run' });
        expect(scanSpy).not.toHaveBeenCalled();
        expect(readSpy.mock.calls.map(([path]) => path)).toEqual([join(packageDir, 'manifest.json')]);
        expect(fetchSpy).not.toHaveBeenCalled();
        expect(runPlaywrightTests).not.toHaveBeenCalled();
        expect(runPlaywrightChain).not.toHaveBeenCalled();
        expect(exitSpy).not.toHaveBeenCalled();
        const report = JSON.parse(readFileSync(reportPath, 'utf8')) as SkipReport;
        expect(report.outcome).toBe('skipped');
        expect(report.selection).toEqual(type !== 'guide' ? { id: 'local-only', type } : undefined);
        expect(report.summary).toMatchObject({ totalGuides: 1, passedGuides: 0, failedGuides: 0, skippedGuides: 1 });
        expect(report.preRunSkipped).toEqual([
          expect.objectContaining({ id: 'local-only', reason: 'skipped_tier_mismatch', failed: false, tier: 'local' }),
        ]);
      } finally {
        readSpy.mockRestore();
        scanSpy.mockRestore();
      }
    }
  );

  it.each(['guide', 'path'] as const)(
    'records an unsupported required leaf and selected %s root without leasing',
    async (type) => {
      const packageDir = join(root, 'cloud-guide');
      const leafDir = join(root, 'required-leaf');
      mkdirSync(leafDir);
      writeFileSync(
        join(leafDir, 'manifest.json'),
        JSON.stringify({ id: 'required-leaf', type: 'guide', testEnvironment: { tier: 'cloud' } })
      );
      writeFileSync(
        join(leafDir, 'content.json'),
        JSON.stringify({
          id: 'required-leaf',
          title: 'Required leaf',
          blocks: [{ type: 'snippet-ref', snippetId: 'published-ref' }],
        })
      );
      const manifest =
        type === 'path'
          ? { id: 'cloud-path', type: 'path', milestones: ['required-leaf'], testEnvironment: { tier: 'cloud' } }
          : { id: 'cloud-guide', type: 'guide', depends: ['required-leaf'], testEnvironment: { tier: 'cloud' } };
      writeFileSync(join(packageDir, 'manifest.json'), JSON.stringify(manifest));
      if (type === 'path') {
        writeFileSync(
          join(packageDir, 'content.json'),
          JSON.stringify({ id: manifest.id, title: 'Cloud path', blocks: [] })
        );
      }
      writeFileSync(
        join(root, 'repository.json'),
        JSON.stringify({
          [manifest.id]: { path: 'cloud-guide/', ...manifest },
          'required-leaf': { path: 'required-leaf/', type: 'guide', testEnvironment: { tier: 'cloud' } },
        })
      );
      const reportPath = join(root, 'leaf-skip.json');
      const options = E2eCommand.parse({
        package: packageDir,
        repository: join(root, 'repository.json'),
        tier: 'cloud',
        cloudStackPoolManagerUrl: `${managerOrigin}/`,
        cloudStackPoolManagerToken: tokenVariable,
        cloudStackPoolId: 'ci',
        output: reportPath,
        artifacts: join(root, 'artifacts'),
      });

      await expect(runE2e(options)).resolves.toMatchObject({ status: 'ok', summary: 'Nothing to run' });
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(runPlaywrightTests).not.toHaveBeenCalled();
      expect(runPlaywrightChain).not.toHaveBeenCalled();
      expect(exitSpy).not.toHaveBeenCalled();
      const report = JSON.parse(readFileSync(reportPath, 'utf8')) as SkipReport;
      expect(report.outcome).toBe('skipped');
      expect(report.selection).toEqual(type === 'path' ? { id: 'cloud-path', type: 'path' } : undefined);
      expect(report.summary).toMatchObject({ totalGuides: 2, passedGuides: 0, failedGuides: 0, skippedGuides: 2 });
      expect(report.preRunSkipped).toEqual([
        expect.objectContaining({ id: 'required-leaf', reason: 'resolution_failed', failed: false }),
        expect.objectContaining({ id: manifest.id, reason: 'prerequisite_failed', failed: false }),
      ]);
      expect(report.preRunSkipped[0]!.message).toContain('snippet-ref');
      expect(report.preRunSkipped[1]!.message).toContain('required-leaf');
    }
  );

  it('reports a selected prose-only cloud guide as unexecuted before leasing', async () => {
    const packageDir = join(root, 'cloud-guide');
    const selectedId = 'cloud-guide';
    writeFileSync(
      join(packageDir, 'manifest.json'),
      JSON.stringify({ id: selectedId, type: 'guide', testEnvironment: { tier: 'cloud' } })
    );
    writeFileSync(
      join(packageDir, 'content.json'),
      JSON.stringify({ id: selectedId, title: 'No steps', blocks: [{ type: 'markdown', content: 'Read this' }] })
    );
    const reportPath = join(root, 'zero-leaf-report.json');
    const options = E2eCommand.parse({
      package: packageDir,
      repository: root,
      tier: 'cloud',
      cloudStackPoolManagerUrl: `${managerOrigin}/`,
      cloudStackPoolManagerToken: tokenVariable,
      cloudStackPoolId: 'ci',
      output: reportPath,
      artifacts: join(root, 'artifacts'),
    });

    await expect(runE2e(options)).resolves.toMatchObject({ status: 'ok', summary: 'Nothing to run' });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(runPlaywrightTests).not.toHaveBeenCalled();
    expect(runPlaywrightChain).not.toHaveBeenCalled();
    const report = JSON.parse(readFileSync(reportPath, 'utf8')) as SkipReport;
    expect(report.outcome).toBe('skipped');
    expect(report.summary).toMatchObject({ totalGuides: 1, passedGuides: 0, failedGuides: 0, skippedGuides: 1 });
    expect(report.preRunSkipped).toEqual([
      expect.objectContaining({ id: selectedId, reason: 'resolution_failed', failed: false }),
    ]);
    expect(report.preRunSkipped[0]?.message).toContain('no interactive blocks to test');
  });

  it('passes a prose-only root with zero steps after its interactive prerequisite passes', async () => {
    const packageDir = join(root, 'cloud-guide');
    const prerequisiteDir = join(root, 'prerequisite');
    mkdirSync(prerequisiteDir);
    writeFileSync(
      join(prerequisiteDir, 'manifest.json'),
      JSON.stringify({ id: 'prerequisite', type: 'guide', testEnvironment: { tier: 'cloud' } })
    );
    writeFileSync(
      join(prerequisiteDir, 'content.json'),
      JSON.stringify({
        id: 'prerequisite',
        title: 'Prerequisite',
        blocks: [{ type: 'interactive', action: 'highlight', reftarget: 'body', content: 'Inspect' }],
      })
    );
    writeFileSync(
      join(packageDir, 'manifest.json'),
      JSON.stringify({
        id: 'cloud-guide',
        type: 'guide',
        depends: ['prerequisite'],
        testEnvironment: { tier: 'cloud' },
      })
    );
    writeFileSync(
      join(packageDir, 'content.json'),
      JSON.stringify({
        id: 'cloud-guide',
        title: 'Read the results',
        blocks: [{ type: 'markdown', content: 'Read this' }],
      })
    );
    jest.mocked(runPlaywrightTests).mockImplementation(async (guide) => {
      const id = (JSON.parse(guide.content) as { id: string }).id;
      const data = fakeGuideData(id, id === 'prerequisite');
      return {
        success: true,
        exitCode: ExitCode.SUCCESS,
        resultsData: {
          ...data,
          ...(id === 'cloud-guide' ? { coverage: { ...data.coverage!, rendered: 0, supported: 0 } } : {}),
        },
      };
    });
    const reportPath = join(root, 'prose-root-report.json');

    await expect(runE2e(cloudOptions(packageDir, reportPath))).resolves.toMatchObject({ status: 'ok' });

    const report = JSON.parse(readFileSync(reportPath, 'utf8')) as { outcome: string; reports: Report[] };
    expect(report.outcome).toBe('passed');
    expect(report.reports.map((item) => item.guide.id)).toEqual(['prerequisite', 'cloud-guide']);
    expect(report.reports[0]).toMatchObject({ outcome: 'passed', summary: { passed: 1 } });
    expect(report.reports[1]).toMatchObject({
      outcome: 'passed',
      steps: [],
      coverage: { rendered: 0, supported: 0, executed: 0 },
    });
    expect(jest.mocked(runPlaywrightTests).mock.calls.map(([guide]) => JSON.parse(guide.content).id)).toEqual([
      'prerequisite',
      'cloud-guide',
    ]);
    expect(runPlaywrightChain).not.toHaveBeenCalled();
    expect(fetchSpy.mock.calls.filter(([input]) => new URL(input.toString()).pathname === '/v1/leases')).toHaveLength(
      1
    );
    expect(
      fetchSpy.mock.calls.filter(([input]) => new URL(input.toString()).pathname.endsWith('/retire'))
    ).toHaveLength(1);
  });

  it('skips an entirely prose-only path before leasing', async () => {
    const packageDir = join(root, 'cloud-guide');
    const proseDir = join(root, 'prose-guide');
    mkdirSync(proseDir);
    writeFileSync(
      join(proseDir, 'manifest.json'),
      JSON.stringify({ id: 'prose-guide', type: 'guide', testEnvironment: { tier: 'cloud' } })
    );
    writeFileSync(
      join(proseDir, 'content.json'),
      JSON.stringify({ id: 'prose-guide', title: 'Read', blocks: [{ type: 'markdown', content: 'Read this' }] })
    );
    writeFileSync(
      join(packageDir, 'manifest.json'),
      JSON.stringify({
        id: 'cloud-path',
        type: 'path',
        milestones: ['prose-guide'],
        testEnvironment: { tier: 'cloud' },
      })
    );
    writeFileSync(
      join(packageDir, 'content.json'),
      JSON.stringify({ id: 'cloud-path', title: 'Cloud path', blocks: [] })
    );
    const reportPath = join(root, 'all-prose-report.json');

    await expect(runE2e(cloudOptions(packageDir, reportPath))).resolves.toMatchObject({ status: 'ok' });

    const report = JSON.parse(readFileSync(reportPath, 'utf8')) as SkipReport;
    expect(report.outcome).toBe('skipped');
    expect(report.selection).toEqual({ id: 'cloud-path', type: 'path' });
    expect(report.preRunSkipped.map((guide) => guide.id)).toEqual(['prose-guide', 'cloud-path']);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(runPlaywrightChain).not.toHaveBeenCalled();
  });

  it('runs a prose-only path milestone between interactive milestones on one lease', async () => {
    allowRequiredPlugin();
    const packageDir = join(root, 'cloud-guide');
    const milestones = ['first-guide', 'prose-guide', 'last-guide'];
    for (const id of milestones) {
      const dir = join(root, id);
      mkdirSync(dir);
      writeFileSync(
        join(dir, 'manifest.json'),
        JSON.stringify({
          id,
          type: 'guide',
          testEnvironment: { tier: 'cloud' },
          ...(id === 'last-guide' ? { depends: ['prose-guide'] } : {}),
        })
      );
      writeFileSync(
        join(dir, 'content.json'),
        JSON.stringify({
          id,
          title: id,
          blocks:
            id === 'prose-guide'
              ? [{ type: 'markdown', content: 'Review the results' }]
              : [{ type: 'interactive', action: 'highlight', reftarget: '[data-testid="step"]', content: 'Inspect' }],
        })
      );
    }
    writeFileSync(
      join(packageDir, 'manifest.json'),
      JSON.stringify({ id: 'cloud-path', type: 'path', milestones, testEnvironment: { tier: 'cloud' } })
    );
    writeFileSync(
      join(packageDir, 'content.json'),
      JSON.stringify({ id: 'cloud-path', title: 'Cloud path', blocks: [] })
    );
    jest.mocked(runPlaywrightChain).mockImplementation(async (guides) => ({
      success: true,
      exitCode: ExitCode.SUCCESS,
      resultsData: guides.map((guide) => fakeGuideData(guide.id, guide.id !== 'prose-guide')),
    }));
    const reportPath = join(root, 'prose-path-report.json');

    await expect(runE2e(cloudOptions(packageDir, reportPath))).resolves.toMatchObject({ status: 'ok' });

    const report = JSON.parse(readFileSync(reportPath, 'utf8')) as {
      outcome: string;
      selection: { id: string; type: string };
      summary: { passedGuides: number; skippedGuides: number };
      reports: Array<{ outcome: string; guide: { id: string }; steps: unknown[] }>;
    };
    expect(report.selection).toEqual({ id: 'cloud-path', type: 'path' });
    expect(report.outcome).toBe('passed');
    expect(report.summary).toMatchObject({ passedGuides: 3, skippedGuides: 0 });
    expect(report.reports.map((guide) => guide.guide.id)).toEqual(milestones);
    expect(report.reports.find((guide) => guide.guide.id === 'prose-guide')).toMatchObject({
      outcome: 'passed',
      steps: [],
    });
    expect(runPlaywrightChain).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls.filter(([input]) => new URL(input.toString()).pathname === '/v1/leases')).toHaveLength(
      1
    );
    expect(
      fetchSpy.mock.calls.filter(([input]) => new URL(input.toString()).pathname.endsWith('/retire'))
    ).toHaveLength(1);
  });

  it('accepts a checkout directory with no repository.json and skips before leasing when a source is unsupported', async () => {
    const packageDir = join(root, 'cloud-guide');
    const contentPath = join(packageDir, 'content.json');
    writeFileSync(
      contentPath,
      JSON.stringify({
        id: 'cloud-guide',
        title: 'Cloud guide',
        blocks: [{ type: 'snippet-ref', snippetId: 'unpublished-snippet' }],
      })
    );
    rmSync(join(root, 'repository.json'));
    const reportPath = join(root, 'directory-source-skip.json');
    const options = E2eCommand.parse({
      package: packageDir,
      repository: root,
      tier: 'cloud',
      cloudStackPoolManagerUrl: `${managerOrigin}/`,
      cloudStackPoolManagerToken: tokenVariable,
      cloudStackPoolId: 'ci',
      output: reportPath,
      artifacts: join(root, 'artifacts'),
    });

    await expect(runE2e(options)).resolves.toMatchObject({ status: 'ok', summary: 'Nothing to run' });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(runPlaywrightTests).not.toHaveBeenCalled();
    expect(runPlaywrightChain).not.toHaveBeenCalled();
    const report = JSON.parse(readFileSync(reportPath, 'utf8')) as SkipReport;
    expect(report.outcome).toBe('skipped');
    expect(report.preRunSkipped[0]?.message).toContain('snippet-ref');
    expect(existsSync(join(root, 'repository.json'))).toBe(false);
  });

  it('does not lease or start browser steps when the checkout dependency graph is incomplete', async () => {
    const packageDir = join(root, 'cloud-guide');
    const manifest = JSON.parse(readFileSync(join(packageDir, 'manifest.json'), 'utf8')) as Record<string, unknown>;
    writeFileSync(
      join(packageDir, 'manifest.json'),
      JSON.stringify({ ...manifest, depends: ['uncommitted-missing-prerequisite'] })
    );
    const reportPath = join(root, 'missing-prerequisite.json');
    const options = E2eCommand.parse({
      package: packageDir,
      repository: join(root, 'repository.json'),
      tier: 'cloud',
      cloudStackPoolManagerUrl: `${managerOrigin}/`,
      cloudStackPoolManagerToken: tokenVariable,
      cloudStackPoolId: 'ci',
      output: reportPath,
      artifacts: join(root, 'artifacts'),
    });

    await expect(runE2e(options)).rejects.toThrow(`CLI exited with ${ExitCode.CONFIGURATION_ERROR}`);

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(runPlaywrightTests).not.toHaveBeenCalled();
    expect(runPlaywrightChain).not.toHaveBeenCalled();
    const report = JSON.parse(readFileSync(reportPath, 'utf8')) as Report;
    expect(report.errorMessage).toContain('uncommitted-missing-prerequisite');
  });

  it.each([
    { name: 'empty results', data: fakeGuideData('cloud-guide', false) },
    {
      name: 'only skipped results counted by coverage as executed',
      data: {
        ...fakeGuideData('cloud-guide', true),
        results: [
          {
            stepId: 'browser-step',
            status: 'skipped' as const,
            durationMs: 0,
            currentUrl: `${targetOrigin}/`,
            consoleErrors: [],
            skippable: true,
          },
        ],
      },
    },
    {
      name: 'only not-reached results',
      data: {
        ...fakeGuideData('cloud-guide', false),
        results: [
          {
            stepId: 'browser-step',
            status: 'not_reached' as const,
            durationMs: 0,
            currentUrl: `${targetOrigin}/`,
            consoleErrors: [],
            skippable: false,
          },
        ],
      },
    },
    {
      name: 'inconsistent zero coverage',
      data: {
        ...fakeGuideData('cloud-guide', true),
        coverage: fakeGuideData('cloud-guide', false).coverage,
      },
    },
  ])('does not pass a browser result with $name and retires its lease once', async ({ data }) => {
    allowRequiredPlugin();
    jest.mocked(runPlaywrightTests).mockResolvedValue({
      success: true,
      exitCode: ExitCode.SUCCESS,
      resultsData: data,
    });
    const reportPath = join(root, 'browser-zero-steps.json');

    await expect(runE2e(cloudOptions(join(root, 'cloud-guide'), reportPath))).resolves.toMatchObject({ status: 'ok' });

    const report = JSON.parse(readFileSync(reportPath, 'utf8')) as {
      outcome: string;
      guide: { id: string; targetUrl: string };
      errorMessage: string;
      steps: Array<{ status: string }>;
    };
    expect(report.outcome).toBe('skipped');
    expect(report.guide).toMatchObject({ id: 'cloud-guide', targetUrl: `${targetOrigin}/` });
    expect(report.errorMessage).toContain('No guide steps executed');
    expect(report.steps).toHaveLength(data.results.length);
    expect(runPlaywrightTests).toHaveBeenCalledTimes(1);
    expect(runPlaywrightChain).not.toHaveBeenCalled();
    const retireRequests = fetchSpy.mock.calls.filter(
      ([input]) => new URL(input.toString()).pathname === '/v1/leases/lease-for-cloud-guide/retire'
    );
    expect(retireRequests).toHaveLength(1);
    expect(JSON.parse((retireRequests[0]![1] as RequestInit).body as string)).toMatchObject({
      outcome: 'runner_error',
      sideEffectLevel: 'unknown',
    });
    expect(exitSpy).not.toHaveBeenCalled();
  });

  it('does not report a pass when result processing throws after browser execution', async () => {
    allowRequiredPlugin();
    jest.mocked(runPlaywrightTests).mockResolvedValueOnce({
      success: true,
      exitCode: ExitCode.SUCCESS,
      get resultsData(): never {
        throw new Error('Synthetic result processing error');
      },
    });

    await expect(runE2e(cloudOptions(join(root, 'cloud-guide'), join(root, 'processing-error.json')))).rejects.toThrow(
      `CLI exited with ${ExitCode.CONFIGURATION_ERROR}`
    );

    expect(runPlaywrightTests).toHaveBeenCalledTimes(1);
    const retireRequests = fetchSpy.mock.calls.filter(([input]) =>
      new URL(input.toString()).pathname.endsWith('/retire')
    );
    expect(retireRequests).toHaveLength(1);
    expect(JSON.parse((retireRequests[0]![1] as RequestInit).body as string)).toMatchObject({
      outcome: 'runner_error',
      sideEffectLevel: 'unknown',
    });
  });

  it('retires a provisioned fake lease once when SIGTERM interrupts pending browser execution', async () => {
    allowRequiredPlugin();
    let completeBrowser!: (value: Awaited<ReturnType<typeof runPlaywrightTests>>) => void;
    jest.mocked(runPlaywrightTests).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          completeBrowser = resolve;
        })
    );
    const reportPath = join(root, 'interrupted-browser-report.json');
    exitSpy.mockImplementation(() => undefined as never);
    const running = runE2e(cloudOptions(join(root, 'cloud-guide'), reportPath));

    for (let attempt = 0; attempt < 30 && !jest.mocked(runPlaywrightTests).mock.calls.length; attempt++) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
    expect(runPlaywrightTests).toHaveBeenCalledTimes(1);
    const signalHandlers = process
      .listeners('SIGTERM')
      .filter((handler) => !existingHandlers.get('SIGTERM')?.includes(handler));
    expect(signalHandlers).toHaveLength(1);
    await (signalHandlers[0] as (signal: NodeJS.Signals) => Promise<void>)('SIGTERM');

    const retireRequests = fetchSpy.mock.calls.filter(
      ([input]) => new URL(input.toString()).pathname === '/v1/leases/lease-for-cloud-guide/retire'
    );
    expect(retireRequests).toHaveLength(1);
    expect(JSON.parse((retireRequests[0]![1] as RequestInit).body as string)).toMatchObject({
      outcome: 'cancelled',
      sideEffectLevel: 'unknown',
      used: true,
      summary: 'Interrupted by SIGTERM',
    });
    expect(exitSpy).toHaveBeenCalledWith(143);

    completeBrowser({
      success: false,
      exitCode: ExitCode.TEST_FAILURE,
      resultsData: { ...fakeGuideData('cloud-guide', true), outcome: 'failed', errorMessage: 'Synthetic failure' },
    });
    await running;
    expect(
      fetchSpy.mock.calls.filter(
        ([input]) => new URL(input.toString()).pathname === '/v1/leases/lease-for-cloud-guide/retire'
      )
    ).toHaveLength(1);
    expect(JSON.parse(readFileSync(reportPath, 'utf8')).outcome).not.toBe('passed');
  });

  it('runs staged guide and prerequisite bytes after the original checkout changes', async () => {
    const packageDir = join(root, 'cloud-guide');
    const prerequisiteDir = join(root, 'prerequisite');
    mkdirSync(prerequisiteDir);
    writeFileSync(
      join(prerequisiteDir, 'manifest.json'),
      JSON.stringify({ id: 'prerequisite', type: 'guide', testEnvironment: { tier: 'cloud' } })
    );
    writeFileSync(
      join(prerequisiteDir, 'content.json'),
      JSON.stringify({
        id: 'prerequisite',
        title: 'Pinned prerequisite',
        blocks: [{ type: 'interactive', action: 'highlight', reftarget: '[data-testid="pinned"]', content: 'Inspect' }],
      })
    );
    writeFileSync(
      join(packageDir, 'manifest.json'),
      JSON.stringify({
        id: 'cloud-guide',
        type: 'guide',
        depends: ['prerequisite'],
        testEnvironment: { tier: 'cloud', plugins: ['required-plugin'] },
      })
    );
    const stagedParent = mkdtempSync(join(tmpdir(), 'pathfinder-pinned-source-'));
    const stagedRoot = join(stagedParent, 'source');
    try {
      cpSync(root, stagedRoot, { recursive: true });
      const pinnedGuide = readFileSync(join(stagedRoot, 'cloud-guide', 'content.json'), 'utf8');
      const pinnedPrerequisite = readFileSync(join(stagedRoot, 'prerequisite', 'content.json'), 'utf8');
      const pinnedDigests = [contentDigest(pinnedPrerequisite), contentDigest(pinnedGuide)];

      writeFileSync(join(packageDir, 'content.json'), '{"invalid":');
      rmSync(prerequisiteDir, { recursive: true });
      allowRequiredPlugin();
      jest.mocked(runPlaywrightTests).mockImplementation(async (guide) => {
        const id = (JSON.parse(guide.content) as { id: string }).id;
        const data = fakeGuideData(id, true);
        return {
          success: true,
          exitCode: ExitCode.SUCCESS,
          resultsData: { ...data, guide: { ...data.guide, contentDigest: contentDigest(guide.content) } },
        };
      });
      const reportPath = join(root, 'pinned-source-report.json');
      const options = E2eCommand.parse({
        package: join(stagedRoot, 'cloud-guide'),
        repository: stagedRoot,
        tier: 'cloud',
        cloudStackPoolManagerUrl: `${managerOrigin}/`,
        cloudStackPoolManagerToken: tokenVariable,
        cloudStackPoolId: 'ci',
        output: reportPath,
        artifacts: join(root, 'artifacts'),
      });

      await expect(runE2e(options)).resolves.toMatchObject({ status: 'ok' });
      const submittedGuides = jest.mocked(runPlaywrightTests).mock.calls.map(([guide]) => guide);
      expect(submittedGuides.map((guide) => guide.content)).toEqual([pinnedPrerequisite, pinnedGuide]);
      const report = JSON.parse(readFileSync(reportPath, 'utf8')) as {
        reports: Array<{ guide: { id: string; contentDigest: string } }>;
      };
      expect(report.reports.map((item) => item.guide.contentDigest)).toEqual(pinnedDigests);
      expect(runPlaywrightChain).not.toHaveBeenCalled();
      expect(
        fetchSpy.mock.calls.filter(([input]) => new URL(input.toString()).pathname.endsWith('/retire'))
      ).toHaveLength(1);
    } finally {
      rmSync(stagedParent, { recursive: true, force: true });
    }
  });

  it('keeps a local cloud guide passed after a step actually executed', async () => {
    allowRequiredPlugin();
    jest.mocked(runPlaywrightTests).mockResolvedValue({
      success: true,
      exitCode: ExitCode.SUCCESS,
      resultsData: fakeGuideData('cloud-guide', true),
    });
    const reportPath = join(root, 'browser-step-passed.json');

    await expect(runE2e(cloudOptions(join(root, 'cloud-guide'), reportPath))).resolves.toMatchObject({ status: 'ok' });

    const report = JSON.parse(readFileSync(reportPath, 'utf8')) as {
      outcome: string;
      guide: { id: string };
      summary: { passed: number };
    };
    expect(report.outcome).toBe('passed');
    expect(report.guide.id).toBe('cloud-guide');
    expect(report.summary.passed).toBe(1);
    expect(runPlaywrightTests).toHaveBeenCalledTimes(1);
    expect(
      fetchSpy.mock.calls.filter(([input]) => new URL(input.toString()).pathname.endsWith('/retire'))
    ).toHaveLength(1);
  });

  it('retains passed sibling evidence when a path milestone has only skipped browser steps', async () => {
    allowRequiredPlugin();
    const secondDir = join(root, 'second-guide');
    mkdirSync(secondDir);
    writeFileSync(
      join(secondDir, 'manifest.json'),
      JSON.stringify({ id: 'second-guide', type: 'guide', testEnvironment: { tier: 'cloud' } })
    );
    writeFileSync(
      join(secondDir, 'content.json'),
      JSON.stringify({
        id: 'second-guide',
        title: 'Second guide',
        blocks: [{ type: 'interactive', action: 'highlight', reftarget: '[data-testid="second"]', content: 'Inspect' }],
      })
    );
    writeFileSync(
      join(root, 'cloud-guide', 'manifest.json'),
      JSON.stringify({
        id: 'cloud-path',
        type: 'path',
        milestones: ['cloud-guide', 'second-guide'],
        testEnvironment: { tier: 'cloud', plugins: ['required-plugin'] },
      })
    );
    writeFileSync(
      join(root, 'cloud-guide', 'content.json'),
      JSON.stringify({ id: 'cloud-path', title: 'Cloud path', blocks: [] })
    );
    const leafDir = join(root, 'first-guide');
    mkdirSync(leafDir);
    writeFileSync(
      join(leafDir, 'manifest.json'),
      JSON.stringify({ id: 'cloud-guide', type: 'guide', testEnvironment: { tier: 'cloud' } })
    );
    writeFileSync(
      join(leafDir, 'content.json'),
      JSON.stringify({
        id: 'cloud-guide',
        title: 'First guide',
        blocks: [{ type: 'interactive', action: 'highlight', reftarget: '[data-testid="first"]', content: 'Inspect' }],
      })
    );
    jest.mocked(runPlaywrightChain).mockImplementation(async (guides) => ({
      success: true,
      exitCode: ExitCode.SUCCESS,
      resultsData: guides.map((guide) =>
        guide.id === 'second-guide'
          ? fakeGuideData(guide.id, true)
          : {
              ...fakeGuideData(guide.id, true),
              results: [
                {
                  stepId: 'browser-step',
                  status: 'skipped' as const,
                  durationMs: 0,
                  currentUrl: `${targetOrigin}/`,
                  consoleErrors: [],
                  skippable: true,
                },
              ],
            }
      ),
    }));
    const reportPath = join(root, 'browser-path-zero-steps.json');

    await expect(runE2e(cloudOptions(join(root, 'cloud-guide'), reportPath))).resolves.toMatchObject({ status: 'ok' });

    const report = JSON.parse(readFileSync(reportPath, 'utf8')) as {
      outcome: string;
      selection: { id: string; type: string };
      summary: { passedGuides: number; skippedGuides: number };
      reports: Array<{ outcome: string; guide: { id: string }; errorMessage?: string }>;
    };
    expect(report.selection).toEqual({ id: 'cloud-path', type: 'path' });
    expect(report.outcome).toBe('skipped');
    expect(report.summary).toMatchObject({ passedGuides: 1, skippedGuides: 1 });
    expect(report.reports.find((item) => item.guide.id === 'second-guide')?.outcome).toBe('passed');
    expect(report.reports.find((item) => item.guide.id === 'cloud-guide')).toMatchObject({
      outcome: 'skipped',
      errorMessage: expect.stringContaining('No guide steps executed'),
    });
    expect(runPlaywrightChain).toHaveBeenCalledTimes(1);
    expect(runPlaywrightTests).not.toHaveBeenCalled();
    expect(
      fetchSpy.mock.calls.filter(([input]) => new URL(input.toString()).pathname.endsWith('/retire'))
    ).toHaveLength(1);
  });

  it('does not claim a leased target when source resolution fails before a lease', async () => {
    const reportPath = join(root, 'report.json');
    const options = E2eCommand.parse({
      package: join(root, 'cloud-guide'),
      repository: join(root, 'missing-repository.json'),
      tier: 'cloud',
      cloudStackPoolManagerUrl: `${managerOrigin}/`,
      cloudStackPoolManagerToken: tokenVariable,
      cloudStackPoolId: 'ci',
      output: reportPath,
      artifacts: join(root, 'artifacts'),
    });

    await expect(runE2e(options)).rejects.toThrow(`CLI exited with ${ExitCode.CONFIGURATION_ERROR}`);

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(runPlaywrightTests).not.toHaveBeenCalled();
    expect(runPlaywrightChain).not.toHaveBeenCalled();
    const report = JSON.parse(readFileSync(reportPath, 'utf8')) as Report;
    expect(report.outcome).not.toBe('passed');
    expect(report.guide).not.toHaveProperty('targetUrl');
    expect(report.target.url).toBe('unknown://target');
    const reportAndLogs = [
      readFileSync(reportPath, 'utf8'),
      ...logSpy.mock.calls.flat(),
      ...errorSpy.mock.calls.flat(),
    ].join(' ');
    expect(reportAndLogs).not.toContain(targetOrigin);
    expect(reportAndLogs).not.toContain(callerToken);
    expect(reportAndLogs).not.toContain(runnerToken);
  });
});
