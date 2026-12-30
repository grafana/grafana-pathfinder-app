/**
 * E2E Test Command
 *
 * Run E2E tests on JSON guide files. Spawns Playwright to inject guides
 * into localStorage and verify they load correctly in the docs panel.
 */

import { existsSync } from 'fs';
import { join } from 'path';

import { z } from 'zod';

import { validateGuideFromString, toLegacyResult } from '../../validation';
import { defineCommand } from '../contracts';
import { compilePackageLocale } from './build-repository';
import { loadGuideFiles, loadBundledGuides, type LoadedGuide } from '../utils/file-loader';
import type { CommandOutcome } from '../utils/output';
import { deriveGuideId, planGuideExecution, type ExecutionPlan } from '../e2e/guide-chains';
import { type E2EErrorCode, type E2EExecutionOutcome, type ExecutionSelection } from '../e2e/schemas/e2e-report.schema';
import {
  contentDigest,
  createMinimalResultsData,
  generateMultiGuideReport,
  generateReport,
  writeMultiGuideReport,
  writeReport,
  type TestResultsData,
} from '../e2e/e2e-reporter';
import { checkTier, loadManifestFromDir, runManifestPreflight } from '../e2e/manifest-preflight';
import {
  assertLocalCloudCheckoutSources,
  assertLocalCloudSelectedPackageSources,
  loadLocalRepositorySource,
  LocalMetapackageResolutionError,
  LocalCloudNonExecutionError,
  assertExecutableLocalCloudSources,
  hasInteractiveBlocks,
  resolveLocalCloudGuide,
  resolveLocalMetapackage,
  withLocalizedContent,
  type LocalRepositorySource,
} from '../e2e/e2e-local-package';
import {
  resolveRemotePackage,
  resolveRemoteRepository,
  type RemoteResolveOptions,
  type ResolvedRemoteGuide,
} from '../e2e/e2e-package';
import { checkGrafanaHealth } from '../e2e/grafana-health';
import { resolveGuideLocale } from '../e2e/guide-locale';
import { preflightLocalCloudGuides } from '../e2e/local-cloud-preflight';
import { CleanEnvironment, CLEAN_COMPOSE_PROJECT, CLEAN_GRAFANA_URL } from '../e2e/clean-environment';
import { ExitCode } from '../e2e/exit-codes';
import {
  runPlaywrightChain,
  runPlaywrightTests,
  type RunChainGuide,
  type RunGuideOptions,
} from '../e2e/playwright-runner';
import {
  applyPackageMeta,
  buildPackageMetaMap,
  exitCodeFromResults,
  guideStatusFromResultsData,
  provisioningErrorCode,
  provisioningFailureResults,
  resolveRunMode,
  runnerFailureResult,
  skipToResult,
  type GuideRunResult,
  type GuideStatus,
  type PackageMeta,
  type RunMode,
} from '../e2e/e2e-results';
import {
  printPreflightOutcome,
  printRemoteResolution,
  printRunConfiguration,
  printSummary,
  writeJsonReport,
} from '../e2e/e2e-console-reporter';
import type { ManifestJson, RepositoryEntry } from '../../types/package.types';

import { randomUUID } from 'crypto';
import { createCloudAuthPolicy, type CloudAuthPolicy } from '../e2e/cloud-auth';
import { CloudChainCleanupRegistry } from '../e2e/cloud-chain-cleanup-registry';
import { cloudTargetsInChain, provisionCloudTargetsForChain, sweepCloudTargets } from '../e2e/cloud-provisioning';
import { unsafeCloudGuidesInChain, unsafeSharedStackMessage, unsafeSharedStackSkipResults } from '../e2e/cloud-routing';
import {
  CloudStackPoolManager,
  createCloudStackPoolManagerConfig,
  DEFAULT_CLOUD_STACK_POOL_ID,
  type CloudStackPoolManagerConfig,
} from '../e2e/cloud-stack-pool-manager';
import { assertTierHomogeneousChains, preflightTargetUrlsForPlan } from '../e2e/preflight-targets';
import { createStartingLocationTracker } from '../e2e/starting-location';
import {
  applyLocalManifestStartingLocation,
  applyLocalRepositoryStartingLocations,
} from '../e2e/local-starting-location';

const DEFAULT_GRAFANA_URL = 'http://localhost:3000';
const DEFAULT_RESOLVER_URL = 'https://recommender.grafana.com';
const DEFAULT_CLOUD_URL = 'https://learn.grafana.net/';

// Unique per process so concurrent runs cannot overwrite each other's artifacts.
const defaultArtifactsDir = `/tmp/pathfinder-e2e-${randomUUID().slice(0, 8)}`;

const io = { role: 'io' } as const;
const control = { role: 'control' } as const;

/**
 * The e2e command's input. Declaration order is help order.
 */
export const E2eCommand = z.object({
  files: z.array(z.string()).default([]).describe('Guide files to test').meta(io),
  grafanaUrl: z
    .string()
    .default(DEFAULT_GRAFANA_URL)
    .describe(
      `Grafana instance URL (default ${DEFAULT_GRAFANA_URL}; ${CLEAN_GRAFANA_URL} when --clean is set and this flag is not passed)`
    )
    .meta(io),
  output: z.string().optional().describe('Path for JSON report output').meta(io),
  artifacts: z.string().default(defaultArtifactsDir).describe('Directory for artifacts').meta(io),
  verbose: z.boolean().default(false).describe('Enable verbose logging').meta(control),
  bundled: z.boolean().default(false).describe('Test all bundled guides').meta(io),
  package: z
    .string()
    .optional()
    .describe(
      'Test a guide, path, or journey package: a local directory, or a bare package ID resolved via the recommender'
    )
    .meta(io),
  locale: z
    .string()
    .optional()
    .describe('Test the guide of a local --package directory in this language, compiled from its translations')
    .meta(io),
  tier: z.enum(['local', 'cloud']).default('local').describe('Current test environment tier').meta(control),
  trace: z.boolean().default(false).describe('Generate Playwright trace file').meta(control),
  headed: z.boolean().default(false).describe('Run browser in headed mode (visible)').meta(control),
  alwaysScreenshot: z.boolean().default(false).describe('Capture screenshots on success and failure').meta(control),
  clean: z
    .boolean()
    .default(false)
    .describe(
      `Run tests against an isolated docker-compose stack (project "${CLEAN_COMPOSE_PROJECT}", Grafana on ${CLEAN_GRAFANA_URL}). Resets between dependency chains (not between guides in the same chain) and tears down at the end.`
    )
    .meta(control),
  cleanReadyTimeoutMs: z
    .number()
    .default(120000)
    .describe('How long to wait for the isolated Grafana to become healthy after a --clean reset')
    .meta(control),
  repository: z
    .string()
    .optional()
    .describe(
      'Path to repository.json, or a checkout directory for a local cloud package (default: bundled index for local guides)'
    )
    .meta(io),
  remote: z
    .boolean()
    .default(false)
    .describe('Resolve and test every package from the CDN repository index')
    .meta(control),
  repoUrl: z
    .string()
    .optional()
    .describe('CDN base URL for --remote (default: the public Pathfinder package repository)')
    .meta(io),
  resolverUrl: z
    .string()
    .default(DEFAULT_RESOLVER_URL)
    .describe('Recommender base URL for --package <id> resolution')
    .meta(io),
  cloudInstanceAdminToken: z
    .array(z.string())
    .default([])
    .describe('Admin service-account token env var for a cloud target; repeat for multiple cloud instances')
    .meta(io),
  allowCloudInstanceMutations: z
    .array(z.string())
    .default([])
    .describe('Allow non-readonly cloud guides on this hostname with matching admin auth; repeat for multiple hosts')
    .meta(control),
  cloudUrl: z
    .string()
    .default(DEFAULT_CLOUD_URL)
    .describe(`Default cloud instance URL for cloud-tier guides without an instance (default ${DEFAULT_CLOUD_URL})`)
    .meta(io),
  cloudStackPoolManagerUrl: z
    .string()
    .optional()
    .describe('Pool manager base URL for isolated Grafana Cloud stack leasing')
    .meta(io),
  cloudStackPoolManagerToken: z
    .string()
    .optional()
    .describe('Pool manager bearer token env var for isolated Grafana Cloud stack leasing')
    .meta(io),
  cloudStackPoolId: z
    .string()
    .default(DEFAULT_CLOUD_STACK_POOL_ID)
    .describe('Pool manager pool id for isolated Grafana Cloud stack leasing')
    .meta(io),
  cloudStackMaxWaitSeconds: z
    .number()
    .optional()
    .describe('Maximum wait budget for pool-manager lease requests')
    .meta(control),
});

export type E2eInput = z.output<typeof E2eCommand>;

// The run pipeline reads the parsed input under its historical name. `tier` narrows
// to `CurrentTier` by construction — the enum members are that union.
type E2ECommandOptions = E2eInput;

/**
 * Everything the run pipeline needs, resolved from CLI inputs regardless of
 * source (local files/bundled, a remote package, or the remote repository).
 * Hiding the local-vs-remote decision behind this one shape keeps the command
 * action a straight pipeline.
 */
interface RunInputs {
  mode: RunMode;
  /** Guides to validate, plan, and run. */
  guides: LoadedGuide[];
  /** Hydrated package plan for an explicitly selected path or journey. */
  executionPlan?: ExecutionPlan;
  /** Explicit metapackage root represented by the multi-guide report. */
  selection?: ExecutionSelection;
  /** Dependency-planning source; undefined falls back to the local/bundled index. */
  repoSource?: LocalRepositorySource;
  /** Packages skipped before execution (remote modes). */
  preRunSkipped: GuideRunResult[];
  /** Per-guide package metadata for report enrichment (remote modes). */
  packageMetaById: Map<string, PackageMeta>;
  /** Cloud credential policy for target resolution and runner auth (remote modes). */
  cloudAuth?: CloudAuthPolicy;
  /** Manager-backed isolated-stack config for unsafe cloud chains. */
  cloudStackPoolManagerConfig?: CloudStackPoolManagerConfig;
  /** Local package directory for manifest pre-flight, when applicable. */
  localPackageDir?: string;
  /** Local package plus explicit repository source whose cloud checks run after provisioning. */
  localCloudSource?: boolean;
  /** Set only with `--locale`: the language of the selected guide. Auto-included prerequisites keep their own. */
  contentLocale?: string;
}

type GuideValidationError = { file: string; errors: string[] };

class E2ECommandError extends Error {
  constructor(
    message: string,
    readonly exitCode: number,
    readonly errorCode: E2EErrorCode = 'CONFIGURATION_ERROR',
    readonly selection?: ExecutionSelection,
    readonly reportGuide?: LoadedGuide,
    readonly cleanupWarnings: string[] = []
  ) {
    super(message);
    this.name = 'E2ECommandError';
  }
}

function failCommand(
  message: string,
  exitCode: number = ExitCode.CONFIGURATION_ERROR,
  errorCode: E2EErrorCode = 'CONFIGURATION_ERROR',
  selection?: ExecutionSelection
): never {
  throw new E2ECommandError(message, exitCode, errorCode, selection);
}

function writeCommandFailureReport(
  options: E2ECommandOptions,
  error: unknown,
  guide: LoadedGuide | undefined,
  selection: ExecutionSelection | undefined,
  targetUrl: string | undefined,
  cleanupWarnings: string[] = [],
  contentLocale?: string
): number {
  const message = error instanceof Error ? error.message : 'Unknown error';
  const commandError = error instanceof E2ECommandError ? error : undefined;
  const exitCode = commandError?.exitCode ?? ExitCode.CONFIGURATION_ERROR;
  const errorCode = commandError?.errorCode ?? 'CONFIGURATION_ERROR';
  const outputPath = options.output ?? join(options.artifacts, 'report.json');
  const outcomeByCode: Partial<Record<E2EErrorCode, E2EExecutionOutcome>> = {
    GRAFANA_UNREACHABLE: 'infrastructure_error',
    PLAYWRIGHT_SPAWN_FAILED: 'infrastructure_error',
    NO_CAPACITY: 'infrastructure_error',
    REPORT_MISSING: 'infrastructure_error',
    SKIPPED_PREREQ: 'skipped',
    TIER_MISMATCH: 'skipped',
  };
  let guideId =
    selection?.id ??
    guide?.path
      .split('/')
      .pop()
      ?.replace(/\.json$/, '') ??
    'pathfinder-cli';
  let guideTitle = guideId;
  if (guide) {
    try {
      const parsed = JSON.parse(guide.content) as { id?: unknown; title?: unknown };
      if (typeof parsed.id === 'string' && parsed.id) {
        guideId = parsed.id;
      }
      if (typeof parsed.title === 'string' && parsed.title) {
        guideTitle = parsed.title;
      }
    } catch {
      // The generic metadata remains valid when the selected guide is malformed.
    }
  }
  const data = createMinimalResultsData({
    guide: {
      id: guideId,
      title: guideTitle,
      path: guide?.path ?? selection?.id ?? 'unknown',
      ...(targetUrl ? { targetUrl } : {}),
      ...(guide ? { contentDigest: contentDigest(guide.content) } : {}),
      ...(guide && contentLocale ? { contentLocale } : {}),
    },
    outcome: outcomeByCode[errorCode] ?? 'configuration_error',
    errorCode,
    errorMessage: message,
  });
  const warnings = cleanupWarnings.length > 0 ? { cleanupWarnings } : {};
  const reportSchemaValid = selection
    ? writeMultiGuideReport({ ...generateMultiGuideReport([data], undefined, selection), ...warnings }, outputPath)
    : writeReport({ ...generateReport(data), ...warnings }, outputPath);
  for (const warning of cleanupWarnings) {
    console.warn(`   ⚠ ${warning}`);
  }
  if (!options.output) {
    console.error(`📄 JSON report written to: ${outputPath}`);
  }
  return reportSchemaValid ? exitCode : ExitCode.CONFIGURATION_ERROR;
}

/** Format guide validation errors as an indented, file-grouped report. */
function formatGuideValidationErrors(errors: GuideValidationError[]): string {
  return errors
    .map(({ file, errors: fileErrors }) =>
      [`  ${file}:`, ...fileErrors.map((error) => `    - ${error}`), ''].join('\n')
    )
    .join('\n');
}

/**
 * Validate all loaded guides, partitioning them into valid guides and per-file errors.
 */
function validateAllGuides(
  guides: LoadedGuide[],
  options: E2ECommandOptions
): { valid: LoadedGuide[]; errors: GuideValidationError[]; hasErrors: boolean } {
  const results = guides.map((guide) => ({ guide, result: validateGuideFromString(guide.content) }));

  if (options.verbose) {
    results
      .filter(({ result }) => result.isValid && result.warnings.length > 0)
      .forEach(({ guide, result }) => console.log(`⚠️  ${guide.path}: ${result.warnings.length} warning(s)`));
  }

  const valid = results.filter(({ result }) => result.isValid).map(({ guide }) => guide);
  const errors = results
    .filter(({ result }) => !result.isValid)
    .map(({ guide, result }) => ({ file: guide.path, errors: toLegacyResult(result).errors }));

  return { valid, errors, hasErrors: errors.length > 0 };
}

/**
 * Load a specific bundled guide by name (e.g., "bundled:welcome-to-grafana")
 * Matches against the filename without extension.
 */
function loadBundledGuide(name: string): LoadedGuide | null {
  const guideName = name.replace(/^bundled:/, '');
  const allBundled = loadBundledGuides();

  const exactMatch = allBundled.find((g) => {
    const filename = g.path.split('/').pop()?.replace('.json', '') ?? '';
    return filename === guideName;
  });

  if (exactMatch) {
    return exactMatch;
  }

  return allBundled.find((g) => g.path.includes(guideName)) ?? null;
}

/**
 * Load a guide from a package directory.
 * Reads content.json from the directory; the manifest (if present) is handled separately.
 */
function loadGuideFromPackageDir(packageDir: string): LoadedGuide | null {
  const contentPath = join(packageDir, 'content.json');
  if (!existsSync(contentPath)) {
    console.error(`❌ No content.json found in package directory: ${packageDir}`);
    return null;
  }
  const loaded = loadGuideFiles([contentPath]);
  return loaded[0] ?? null;
}

/**
 * Resolve guide inputs to LoadedGuide array.
 * Supports: file paths, --bundled flag, bundled:name syntax, and --package <dir>.
 */
function resolveGuides(files: string[], options: E2ECommandOptions, localizedContent?: string): LoadedGuide[] {
  const guides: LoadedGuide[] = [];

  if (options.package) {
    const guide = loadGuideFromPackageDir(options.package);
    if (guide) {
      guides.push(withLocalizedContent(guide, localizedContent));
    }
    return guides;
  }

  if (options.bundled) {
    return loadBundledGuides();
  }

  for (const file of files) {
    if (file.startsWith('bundled:')) {
      const guide = loadBundledGuide(file);
      if (guide) {
        guides.push(guide);
      } else {
        console.warn(`Bundled guide not found: ${file}`);
      }
    } else {
      const loaded = loadGuideFiles([file]);
      guides.push(...loaded);
    }
  }

  return guides;
}

/** Outcome of running every planned chain: per-guide results plus exit signals. */
interface ChainRunOutcome {
  results: GuideRunResult[];
  allPassed: boolean;
  hasAuthExpiry: boolean;
  cleanupWarnings: string[];
}

const REPEATED_SIGNAL_FORCE_EXIT_GRACE_MS = 30_000;

/**
 * Install exit/signal handlers that tear down owned isolated environments.
 * On SIGINT/SIGTERM, re-raise with the conventional 128+signal code.
 */
function installTeardownHandlers(cleanEnv: CleanEnvironment, cloudChainCleanup: CloudChainCleanupRegistry): void {
  let cleanupStartedAtMs: number | undefined;
  const exitHandler = () => cleanEnv.teardownIfOwned();
  const exitCodeForSignal = (signal: NodeJS.Signals) => (signal === 'SIGINT' ? 130 : signal === 'SIGTERM' ? 143 : 1);
  const signalHandler = async (signal: NodeJS.Signals) => {
    const code = exitCodeForSignal(signal);
    if (cleanupStartedAtMs !== undefined) {
      const elapsedMs = Date.now() - cleanupStartedAtMs;
      if (elapsedMs >= REPEATED_SIGNAL_FORCE_EXIT_GRACE_MS) {
        console.warn('\n⚠ Force exiting before cleanup completed; Cloud stacks may require manual teardown.');
        process.exit(code);
        return;
      }
      const remainingSeconds = Math.ceil((REPEATED_SIGNAL_FORCE_EXIT_GRACE_MS - elapsedMs) / 1000);
      console.warn(
        `\n⚠ Cleanup is still running; ignoring repeated ${signal}. Press again in ${remainingSeconds}s to force exit, which may leave Cloud stacks running.`
      );
      return;
    }
    cleanupStartedAtMs = Date.now();
    try {
      const warnings = await cloudChainCleanup.teardownAll({
        outcome: 'cancelled',
        summary: `Interrupted by ${signal}`,
      });
      for (const warning of warnings) {
        console.warn(`   ⚠ ${warning}`);
      }
    } catch (err) {
      console.warn(
        `   ⚠ Failed to tear down active Cloud stacks: ${err instanceof Error ? err.message : 'Unknown error'}`
      );
    } finally {
      cleanEnv.teardownIfOwned();
      process.exit(code);
    }
  };
  process.on('exit', exitHandler);
  process.on('SIGINT', signalHandler);
  process.on('SIGTERM', signalHandler);
}

/**
 * Resolve guide inputs, fail fast on an empty set, and return the guides that
 * pass schema validation. Exits with a configuration-error code on any failure.
 */
function resolveValidGuides(files: string[], options: E2ECommandOptions, localizedContent?: string): LoadedGuide[] {
  const guides = resolveGuides(files, options, localizedContent);

  if (guides.length === 0) {
    if (options.package) {
      // Error already printed by loadGuideFromPackageDir
    } else if (options.bundled) {
      console.error('❌ No bundled guides found in src/bundled-interactives/');
    } else if (files.length === 0) {
      console.error('❌ Please specify guide files or use --bundled flag');
      console.error('   Usage: pathfinder-cli e2e ./guide.json');
      console.error('          pathfinder-cli e2e --bundled');
      console.error('          pathfinder-cli e2e bundled:welcome-to-grafana');
      console.error('          pathfinder-cli e2e --package ./my-package/');
    } else {
      console.error('❌ No valid guide files found in the specified paths');
    }
    failCommand('No guide files were selected.');
  }

  if (options.verbose) {
    console.log(`\n📂 Loaded ${guides.length} guide(s):`);
    for (const guide of guides) {
      console.log(`   - ${guide.path}`);
    }
    console.log();
  }

  const { valid, errors, hasErrors } = validateAllGuides(guides, options);
  if (hasErrors) {
    console.error('\n❌ Guide validation failed:\n');
    console.error(formatGuideValidationErrors(errors));
    failCommand('Guide validation failed.');
  }

  return valid;
}

function finalizeExecutionPlan(
  plan: ExecutionPlan,
  options: E2ECommandOptions,
  validateAllGuidesInPlan = false,
  selection?: ExecutionSelection
): ExecutionPlan {
  if (plan.errors.length > 0) {
    console.error('\n❌ Failed to plan guide execution:');
    for (const planError of plan.errors) {
      console.error(`   • ${planError}`);
    }
    failCommand('Failed to plan guide execution.', ExitCode.CONFIGURATION_ERROR, 'CONFIGURATION_ERROR', selection);
  }

  const plannedGuides = plan.chains
    .flat()
    .filter((planned) => validateAllGuidesInPlan || planned.autoIncluded)
    .map((planned) => planned.guide);
  const validation = validateAllGuides(plannedGuides, options);
  if (validation.hasErrors) {
    const label = validateAllGuidesInPlan ? 'Planned guide' : 'Auto-included prerequisite';
    console.error(`\n❌ ${label} validation failed:\n`);
    console.error(formatGuideValidationErrors(validation.errors));
    failCommand(`${label} validation failed.`, ExitCode.CONFIGURATION_ERROR, 'CONFIGURATION_ERROR', selection);
  }
  if (plan.autoIncludedIds.length > 0) {
    console.log(
      `\n➕ Auto-included ${plan.autoIncludedIds.length} prerequisite guide(s): ${plan.autoIncludedIds.join(', ')}`
    );
  }

  if (options.verbose) {
    console.log(`\n🔗 Execution plan: ${plan.chains.length} chain(s)`);
    plan.chains.forEach((chain, idx) => {
      const names = chain.map((planned) => `${planned.id}${planned.autoIncluded ? ' (auto)' : ''}`).join(' → ');
      console.log(`   Chain ${idx + 1}: ${names}`);
    });
  }
  return plan;
}

/**
 * Build a dependency-aware execution plan. Guides linked by `depends` run in
 * dependency order; under --clean each chain gets a fresh environment. Resolves
 * the repository index, validates any auto-included prerequisites, and prints
 * the plan in verbose mode. Exits on configuration errors.
 */
function buildExecutionPlan(
  valid: LoadedGuide[],
  options: E2ECommandOptions,
  repoSource?: LocalRepositorySource
): ExecutionPlan {
  let repository: LocalRepositorySource['repository'];
  let loadGuideById: (id: string, entry: RepositoryEntry) => LoadedGuide | null;

  if (repoSource) {
    // Remote modes drive chaining from the CDN index and load prerequisites
    // from already-fetched guides rather than the local filesystem.
    repository = repoSource.repository;
    loadGuideById = repoSource.loadGuideById;
  } else {
    let localSource: LocalRepositorySource;
    try {
      localSource = loadLocalRepositorySource(options.repository);
    } catch (error) {
      failCommand(error instanceof Error ? error.message : 'Failed to load repository index.');
    }
    repository = localSource.repository;
    loadGuideById = localSource.loadGuideById;
  }

  const plan = planGuideExecution({ guides: valid, repository, loadGuideById });
  return finalizeExecutionPlan(plan, options);
}

/**
 * Under --clean, reset the isolated docker stack before any tests run.
 * Exits on failure. No-op otherwise.
 */
async function maybeCleanStart(cleanEnv: CleanEnvironment, options: E2ECommandOptions): Promise<void> {
  if (!options.clean) {
    return;
  }
  console.log('\n🧹 Clean start — resetting docker compose before tests...');
  try {
    await cleanEnv.reset(options.grafanaUrl, options.cleanReadyTimeoutMs);
  } catch (err) {
    console.error(`\n❌ Failed to reset docker compose: ${err instanceof Error ? err.message : 'Unknown error'}`);
    failCommand(`Failed to reset docker compose: ${err instanceof Error ? err.message : 'Unknown error'}`);
  }
}

/**
 * Run CLI-level pre-flight checks: load the package manifest (when --package),
 * apply the tier check, verify each target's Grafana health, then run manifest
 * version/plugin checks. Exits with the appropriate code on any failure or tier
 * skip.
 */
async function runPreflightChecks(
  options: E2ECommandOptions,
  targetUrls: string[],
  packageDir?: string,
  deferCloudRequirements = false
): Promise<ManifestJson | null> {
  console.log('\n🔍 Running pre-flight checks...');

  // Manifest pre-flight applies to a local package directory only. Remote modes
  // resolve tier/target during package resolution, so there is no local manifest
  // to read here.
  // Load manifest early so the tier check can run before any network I/O.
  // A tier mismatch (e.g. cloud guide on a local env) means the guide should be
  // skipped — we want that message even when Grafana is not reachable.
  let packageManifest: ManifestJson | null = null;
  if (packageDir) {
    try {
      packageManifest = loadManifestFromDir(packageDir);
    } catch (err) {
      console.error(`\n❌ Failed to load manifest.json: ${err instanceof Error ? err.message : 'Unknown error'}`);
      failCommand(`Failed to load manifest.json: ${err instanceof Error ? err.message : 'Unknown error'}`);
    }

    if (packageManifest) {
      const tierResult = checkTier(packageManifest.testEnvironment ?? {}, options.tier);
      if (tierResult.status === 'skip' && tierResult.code === 'tier-mismatch') {
        const tierMsg = packageManifest.testEnvironment?.tier ?? 'unknown';
        console.log(`\n⊘ Guide skipped: requires tier "${tierMsg}" but current environment is "${options.tier}".`);
        console.log(`   Use --tier ${tierMsg} to run this guide against a matching environment.`);
        failCommand(
          `Guide skipped: requires tier "${tierMsg}" but current environment is "${options.tier}".`,
          ExitCode.SUCCESS,
          'TIER_MISMATCH'
        );
      }
    }
  }

  // 1. Check each distinct target's Grafana health (public endpoint, no auth).
  const healthByUrl = new Map<string, Awaited<ReturnType<typeof checkGrafanaHealth>>>();
  for (const targetUrl of targetUrls) {
    const healthCheck = await checkGrafanaHealth(targetUrl);
    healthByUrl.set(targetUrl, healthCheck);

    if (options.verbose) {
      const status = healthCheck.passed ? '✓' : '✗';
      console.log(`   ${status} grafana-reachable (${targetUrl}) [${healthCheck.durationMs}ms]`);
      if (!healthCheck.passed && healthCheck.error) {
        console.log(`     Error: ${healthCheck.error}`);
      }
    }

    if (!healthCheck.passed) {
      console.error(`\n❌ Pre-flight check failed for ${targetUrl}: ${healthCheck.error}`);
      console.error('   Ensure Grafana is running and accessible at the target URL.');
      failCommand(
        `Pre-flight check failed for ${targetUrl}: ${healthCheck.error}`,
        ExitCode.GRAFANA_UNREACHABLE,
        'GRAFANA_UNREACHABLE'
      );
    }
  }

  if (targetUrls.length > 0) {
    console.log(`   ✓ Grafana is reachable (${targetUrls.length} target(s))`);
  } else if (options.verbose) {
    console.log('   ⊘ No runnable targets require Grafana reachability checks');
  }

  // 2. Manifest pre-flight — version and plugin checks (local package dir only).
  //    A local package dir is always a single local target (options.grafanaUrl).
  if (packageDir) {
    if (packageManifest && deferCloudRequirements && options.tier === 'cloud') {
      const tierResult = checkTier(packageManifest.testEnvironment ?? {}, options.tier);
      if (tierResult.status === 'skip' && tierResult.code === 'tier-mismatch') {
        failCommand(tierResult.reason, ExitCode.SUCCESS, 'TIER_MISMATCH');
      }
      console.log('   → Deferring cloud version and plugin checks until the target is provisioned');
      return packageManifest;
    }

    if (packageManifest) {
      console.log('   → Running manifest pre-flight checks...');
      const outcome = await runManifestPreflight(packageManifest, {
        grafanaUrl: options.grafanaUrl,
        currentTier: options.tier,
        grafanaVersion: healthByUrl.get(options.grafanaUrl)?.version,
      });

      printPreflightOutcome(outcome, options.verbose);

      if (outcome.skipped) {
        // Defensive: tier skip was already handled above; shouldn't reach here
        const tierMsg = packageManifest.testEnvironment?.tier ?? 'unknown';
        console.log(`\n⊘ Guide skipped: requires tier "${tierMsg}" but current environment is "${options.tier}".`);
        console.log(`   Use --tier ${tierMsg} to run this guide against a matching environment.`);
        failCommand(
          `Guide skipped: requires tier "${tierMsg}" but current environment is "${options.tier}".`,
          ExitCode.SUCCESS,
          'TIER_MISMATCH'
        );
      }

      if (!outcome.canRun) {
        console.error('\n❌ Manifest pre-flight failed — guide cannot run in this environment:');
        for (const result of outcome.results) {
          if (result.status === 'fail') {
            console.error(`   • ${result.check}: ${result.message}`);
          }
        }
        failCommand('Manifest pre-flight failed — guide cannot run in this environment.');
      }

      console.log('   ✓ Manifest pre-flight passed');
    } else {
      if (options.verbose) {
        console.log('   ⊘ No manifest.json found — skipping manifest pre-flight');
      }
      console.log('   → Auth and plugin checks will run in Playwright context');
    }
  } else {
    console.log('   → Auth and plugin checks will run in Playwright context');
  }
  return packageManifest;
}

/**
 * Execute the planned chains guide-by-guide. Under --clean the environment is
 * reset between chains (not between guides in a chain). Guides whose prerequisite
 * failed within a chain are skipped. Returns per-guide results plus whether
 * everything passed and whether a session expired.
 */
function withoutUnexecutedLocalCloudPass(data: TestResultsData, content: string): TestResultsData {
  if (
    guideStatusFromResultsData(data) !== 'passed' ||
    !hasInteractiveBlocks(JSON.parse(content).blocks) ||
    (data.coverage?.executed !== 0 && data.results.some((step) => step.status === 'passed'))
  ) {
    return data;
  }
  return {
    ...data,
    outcome: 'skipped',
    errorMessage: 'No guide steps executed on the cloud target; this local source was not tested.',
  };
}

async function runChains(
  plan: ExecutionPlan,
  options: E2ECommandOptions,
  cleanEnv: CleanEnvironment,
  packageMetaById: Map<string, PackageMeta> = new Map(),
  cloudAuth?: CloudAuthPolicy,
  cloudStackPoolManagerConfig?: CloudStackPoolManagerConfig,
  cloudChainCleanup?: CloudChainCleanupRegistry,
  selection?: ExecutionSelection,
  localCloudSource = false,
  onLocalCloudTargetResolved?: (targetUrl: string | undefined) => void
): Promise<ChainRunOutcome> {
  console.log('\n🎭 Running Playwright tests...\n');

  let allPassed = true;
  let hasAuthExpiry = false;
  const cleanupWarnings: string[] = [];
  const results: GuideRunResult[] = [];
  const cloudStackPoolManager = cloudStackPoolManagerConfig
    ? new CloudStackPoolManager(cloudStackPoolManagerConfig, options.verbose)
    : undefined;
  if (selection && plan.chains.length !== 1) {
    throw new Error(`Invalid ${selection.type} execution plan: expected one milestone chain.`);
  }
  for (const [chainIndex, chain] of plan.chains.entries()) {
    if (localCloudSource) {
      onLocalCloudTargetResolved?.(undefined);
    }
    if (options.clean && chainIndex > 0) {
      console.log(`\n🧹 Resetting docker compose between chains...`);
      try {
        await cleanEnv.reset(options.grafanaUrl, options.cleanReadyTimeoutMs);
      } catch (err) {
        console.error(
          `\n❌ Failed to reset docker compose between chains: ${err instanceof Error ? err.message : 'Unknown error'}`
        );
        allPassed = false;
        break;
      }
    }

    const unsafeCloudGuides = unsafeCloudGuidesInChain(chain, packageMetaById, cloudAuth);
    if (unsafeCloudGuides.length > 0 && !cloudStackPoolManager) {
      const message = unsafeSharedStackMessage(unsafeCloudGuides.map((planned) => planned.id));
      console.log(`\n⊘ Skipping cloud chain: ${message}`);
      results.push(...unsafeSharedStackSkipResults(chain, packageMetaById, message));
      continue;
    }
    let provisionedTargets: Awaited<ReturnType<typeof provisionCloudTargetsForChain>>;
    const firstChainResult = results.length;
    let chainHadFailure = false;
    let chainCompleted = false;
    let localCloudPreflightError: E2ECommandError | undefined;
    const startingLocations = createStartingLocationTracker();
    try {
      provisionedTargets = await provisionCloudTargetsForChain({
        targetUrls: cloudTargetsInChain(chain, packageMetaById, cloudAuth),
        cloudAuth,
        chain,
        packageMetaById,
        cloudStackPoolManager,
        cloudChainCleanup,
        verbose: options.verbose,
      });
    } catch (err) {
      const message = `Cloud target provisioning failed: ${err instanceof Error ? err.message : 'Unknown error'}`;
      console.error(`\n❌ ${message}`);
      results.push(
        ...provisioningFailureResults(chain, packageMetaById, options.grafanaUrl, message, provisioningErrorCode(err))
      );
      allPassed = false;
      continue;
    }
    try {
      if (localCloudSource) {
        try {
          const guides = chain.map((planned) => {
            const meta = packageMetaById.get(planned.id);
            const requestedTarget = meta?.targetUrl ?? options.grafanaUrl;
            const targetUrl = provisionedTargets.targetUrlForGuide(planned.id, requestedTarget);
            return {
              id: planned.id,
              sourcePath: planned.guide.path,
              targetUrl,
              token: provisionedTargets.tokenForGuide(planned.id, requestedTarget),
            };
          });
          if (selection && options.package) {
            const firstGuide = chain[0];
            const meta = firstGuide ? packageMetaById.get(firstGuide.id) : undefined;
            const requestedTarget = meta?.targetUrl ?? options.grafanaUrl;
            guides.unshift({
              id: selection.id,
              sourcePath: join(options.package, 'content.json'),
              targetUrl: firstGuide
                ? provisionedTargets.targetUrlForGuide(firstGuide.id, requestedTarget)
                : requestedTarget,
              token: firstGuide ? provisionedTargets.tokenForGuide(firstGuide.id, requestedTarget) : undefined,
            });
          }
          const firstTarget = guides[0];
          if (firstTarget?.token) {
            onLocalCloudTargetResolved?.(firstTarget.targetUrl);
          }
          await preflightLocalCloudGuides(guides);
        } catch (error) {
          chainHadFailure = true;
          localCloudPreflightError = new E2ECommandError(
            error instanceof Error ? error.message : 'Local cloud pre-flight failed',
            ExitCode.CONFIGURATION_ERROR,
            'CONFIGURATION_ERROR',
            selection,
            selection ? undefined : (chain.find((planned) => !planned.autoIncluded)?.guide ?? chain[0]?.guide)
          );
          throw localCloudPreflightError;
        }
      }
      if (selection) {
        const resolvedTargets = chain.map((planned) => {
          const meta = packageMetaById.get(planned.id);
          return provisionedTargets.targetUrlForGuide(planned.id, meta?.targetUrl ?? options.grafanaUrl);
        });
        const targetOrigins = new Set(resolvedTargets.map((targetUrl) => new URL(targetUrl).origin));
        if (targetOrigins.size !== 1) {
          throw new Error(`Invalid ${selection.type} execution plan: milestones resolve to different targets.`);
        }
        const targetUrl = resolvedTargets[0] ?? options.grafanaUrl;
        const firstMeta = packageMetaById.get(chain[0]!.id);
        const token =
          firstMeta?.tier === 'cloud' ? provisionedTargets.tokenForGuide(chain[0]!.id, firstMeta.targetUrl) : undefined;
        const chainGuides: RunChainGuide[] = chain.map((planned) => {
          const meta = packageMetaById.get(planned.id);
          return {
            id: planned.id,
            guide: planned.guide,
            dependencies: planned.dependencies,
            ...(meta?.startingLocation !== undefined ? { authoredStartingLocation: meta.startingLocation } : {}),
            ...(meta
              ? {
                  packageMetadata: {
                    packageId: meta.packageId,
                    ...(meta.tier ? { tier: meta.tier } : {}),
                    ...(meta.instance ? { instance: meta.instance } : {}),
                    ...(meta.targetUrl ? { targetUrl: meta.targetUrl } : {}),
                    ...(meta.sourceUrl ? { sourceUrl: meta.sourceUrl } : {}),
                    ...(meta.startingLocation ? { startingLocation: meta.startingLocation } : {}),
                    ...(meta.sideEffects ? { sideEffects: meta.sideEffects } : {}),
                  },
                }
              : {}),
          };
        });
        let sharedResult: Awaited<ReturnType<typeof runPlaywrightChain>>;
        try {
          sharedResult = await runPlaywrightChain(chainGuides, {
            targetUrl,
            verbose: options.verbose,
            trace: options.trace,
            headed: options.headed,
            artifacts: options.artifacts,
            alwaysScreenshot: options.alwaysScreenshot,
            token,
          });
        } catch (error) {
          for (const planned of chain) {
            const meta = packageMetaById.get(planned.id);
            const failure = runnerFailureResult(planned, meta, targetUrl, error);
            results.push(failure);
            console.error(`   ❌ ${failure.abortMessage}`);
          }
          allPassed = false;
          chainHadFailure = true;
          continue;
        }
        const blocked = new Set<string>();
        for (const [index, planned] of chain.entries()) {
          const data = sharedResult.resultsData[index]!;
          const meta = packageMetaById.get(planned.id);
          applyPackageMeta(data, meta);
          const failedPrerequisite = planned.dependencies.find((dependency) => blocked.has(dependency));
          const normalizedData = localCloudSource ? withoutUnexecutedLocalCloudPass(data, planned.guide.content) : data;
          const status = guideStatusFromResultsData(normalizedData);
          const exitCode =
            status === 'passed' || status === 'skipped_prereq' || status === 'skipped_unsupported_steps'
              ? ExitCode.SUCCESS
              : status === 'auth_expired'
                ? ExitCode.AUTH_FAILURE
                : data.errorCode === 'PLAYWRIGHT_SPAWN_FAILED'
                  ? ExitCode.CONFIGURATION_ERROR
                  : ExitCode.TEST_FAILURE;
          results.push({
            guide: planned.guide.path,
            id: planned.id,
            status,
            exitCode,
            ...(index === 0 && sharedResult.traceFile ? { traceFile: sharedResult.traceFile } : {}),
            ...(data.abortReason === 'AUTH_EXPIRED' || data.abortReason === 'MANDATORY_FAILURE'
              ? { abortReason: data.abortReason }
              : {}),
            abortMessage: normalizedData.abortMessage ?? normalizedData.errorMessage,
            resultsData: normalizedData,
            autoIncluded: planned.autoIncluded,
            ...(failedPrerequisite ? { failedPrerequisite } : {}),
          });
          if (status !== 'passed') {
            blocked.add(planned.id);
          }
          if (status === 'failed') {
            allPassed = false;
            chainHadFailure = true;
          }
          if (status === 'auth_expired') {
            allPassed = false;
            chainHadFailure = true;
            hasAuthExpiry = true;
          }
          const suffix = planned.autoIncluded ? ' (auto-included prerequisite)' : '';
          console.log(`\n📚 ${planned.guide.path}${suffix}`);
          if (status === 'passed') {
            console.log('   ✅ Test passed');
          } else if (status === 'skipped_prereq') {
            console.log(`   ⊘ Skipped: prerequisite "${failedPrerequisite}" did not pass`);
          } else if (status === 'skipped_unsupported_steps') {
            console.log(`   ⊘ Skipped: ${normalizedData.errorMessage}`);
          } else if (status === 'auth_expired') {
            console.log(`   ❌ Session expired: ${data.errorMessage ?? data.abortMessage}`);
          } else {
            console.log(`   ❌ Test failed (exit code: ${exitCode})`);
          }
        }
        if (sharedResult.traceFile && options.trace) {
          console.log(`   📊 Trace file: ${sharedResult.traceFile}`);
        }
        chainCompleted = true;
        continue;
      }
      const blocked = new Set<string>();

      for (const planned of chain) {
        const blockingDep = planned.dependencies.find((dep) => blocked.has(dep));
        if (blockingDep) {
          blocked.add(planned.id);
          console.log(`
📚 ${planned.guide.path}`);
          console.log(`   ⊘ Skipped: prerequisite "${blockingDep}" did not pass`);
          const skippedMeta = packageMetaById.get(planned.id);
          const skippedTargetUrl = provisionedTargets.targetUrlForGuide(
            planned.id,
            skippedMeta?.targetUrl ?? options.grafanaUrl
          );
          const prereqResultsData: TestResultsData = {
            guide: {
              id: planned.id,
              title: planned.id,
              path: planned.guide.path,
              targetUrl: skippedTargetUrl,
              contentDigest: contentDigest(planned.guide.content),
            },
            timestamp: new Date().toISOString(),
            results: [],
            aborted: true,
            abortReason: 'SKIPPED_PREREQ',
            abortMessage: `Prerequisite "${blockingDep}" did not pass`,
          };
          applyPackageMeta(prereqResultsData, skippedMeta);
          results.push({
            guide: planned.guide.path,
            id: planned.id,
            status: 'skipped_prereq',
            exitCode: ExitCode.SUCCESS,
            autoIncluded: planned.autoIncluded,
            failedPrerequisite: blockingDep,
            resultsData: prereqResultsData,
          });
          continue;
        }

        const suffix = planned.autoIncluded ? ' (auto-included prerequisite)' : '';
        console.log(`
📚 Testing: ${planned.guide.path}${suffix}`);

        const meta = packageMetaById.get(planned.id);
        const isCloudTarget = meta?.tier === 'cloud';
        const targetUrl = provisionedTargets.targetUrlForGuide(planned.id, meta?.targetUrl ?? options.grafanaUrl);
        const runGuideOptions: RunGuideOptions = {
          targetUrl,
          startingLocation: startingLocations.select(meta?.startingLocation),
          verbose: options.verbose,
          trace: options.trace,
          headed: options.headed,
          artifacts: options.artifacts,
          alwaysScreenshot: options.alwaysScreenshot,
          token: isCloudTarget ? provisionedTargets.tokenForGuide(planned.id, meta?.targetUrl) : undefined,
        };

        let result: Awaited<ReturnType<typeof runPlaywrightTests>>;
        try {
          result = await runPlaywrightTests(planned.guide, runGuideOptions);
        } catch (error) {
          const failure = runnerFailureResult(planned, meta, targetUrl, error);
          results.push(failure);
          allPassed = false;
          chainHadFailure = true;
          blocked.add(planned.id);
          console.error(`   ❌ ${failure.abortMessage}`);
          continue;
        }
        applyPackageMeta(result.resultsData, meta);
        const resultsData =
          localCloudSource && result.resultsData
            ? withoutUnexecutedLocalCloudPass(result.resultsData, planned.guide.content)
            : result.resultsData;
        const status: GuideStatus =
          result.success && resultsData
            ? guideStatusFromResultsData(resultsData)
            : result.abortReason === 'AUTH_EXPIRED'
              ? 'auth_expired'
              : 'failed';

        results.push({
          guide: planned.guide.path,
          id: planned.id,
          status,
          exitCode: result.exitCode,
          traceFile: result.traceFile,
          abortReason: result.abortReason,
          abortMessage: result.abortMessage ?? resultsData?.errorMessage,
          resultsData,
          autoIncluded: planned.autoIncluded,
        });

        if (status === 'skipped_unsupported_steps') {
          blocked.add(planned.id);
          console.log(`   ⊘ Skipped: ${resultsData?.errorMessage}`);
        } else if (!result.success) {
          allPassed = false;
          chainHadFailure = true;
          blocked.add(planned.id);

          if (result.abortReason === 'AUTH_EXPIRED') {
            hasAuthExpiry = true;
            console.log(`   ❌ Session expired: ${result.abortMessage}`);
          } else {
            console.log(`   ❌ Test failed (exit code: ${result.exitCode})`);
          }
        } else if (status === 'passed') {
          console.log(`   ✅ Test passed`);
        }
        startingLocations.record(status === 'passed', resultsData, targetUrl);

        if (result.traceFile && options.trace) {
          console.log(`   📊 Trace file: ${result.traceFile}`);
        }
      }
      chainCompleted = true;
    } finally {
      const chainResults = results.slice(firstChainResult);
      const outcome = chainHadFailure
        ? 'failed'
        : !chainCompleted || chainResults.length !== chain.length || chainResults.length === 0
          ? 'runner_error'
          : chainResults.every(({ status }) => status === 'passed')
            ? 'passed'
            : 'runner_error';
      const warnings = await provisionedTargets.teardownAll({
        outcome,
        used: true,
        summary: outcome === 'passed' ? 'Chain completed' : 'Chain did not pass',
      });
      cleanupWarnings.push(...warnings);
      localCloudPreflightError?.cleanupWarnings.push(...warnings);
    }
  }

  return { results, allPassed, hasAuthExpiry, cleanupWarnings };
}

/**
 * Exit with the code implied by the final results. A fully passing run returns
 * to the caller without exiting; any other outcome exits the process.
 */
function exitFromResults(results: GuideRunResult[], reportSchemaValid: boolean): void {
  const code = exitCodeFromResults(results, reportSchemaValid);
  if (code !== ExitCode.SUCCESS) {
    process.exit(code);
  }
}

/**
 * Finalize a run: print the summary, write the JSON report (when requested), and
 * exit per the results' statuses. Shared by the normal path and the
 * nothing-to-run path so both report identically.
 */
function reportResults(
  results: GuideRunResult[],
  options: E2ECommandOptions,
  cleanupWarnings: string[] = [],
  selection?: ExecutionSelection,
  localCloudSource = false
): void {
  printSummary(results, cleanupWarnings);
  const hasNonPassOutcome = results.length === 0 || results.some((result) => result.status !== 'passed');
  const outputPath = options.output ?? (hasNonPassOutcome ? join(options.artifacts, 'report.json') : undefined);
  const reportSchemaValid = writeJsonReport(results, outputPath, cleanupWarnings, selection, localCloudSource);
  exitFromResults(results, reportSchemaValid);
}

/**
 * Build a synchronous `loadGuideById` backed by already-fetched remote guides.
 * Used for dependency chaining; prerequisites outside the fetched set (e.g. a
 * different tier) resolve to null.
 */
function remoteLoadGuideById(
  runnable: ResolvedRemoteGuide[]
): (id: string, entry: RepositoryEntry) => LoadedGuide | null {
  const byId = new Map(runnable.map((g) => [g.id, g.guide]));
  return (id: string) => byId.get(id) ?? null;
}

function skippedLocalCloudPackage(
  packageDir: string,
  manifest: ManifestJson,
  reason: string,
  issue?: LocalCloudNonExecutionError,
  contentLocale?: string
): RunInputs {
  const selectedId = manifest.id;
  const affectedId = issue ? deriveGuideId(issue.guide) : selectedId;
  const skippedGuides: GuideRunResult[] = issue
    ? issue.plannedGuides.map((planned) => ({
        guide: planned.guide.path,
        id: planned.id,
        status: planned.id === selectedId && planned.id !== affectedId ? 'prerequisite_failed' : 'resolution_failed',
        exitCode: ExitCode.SUCCESS,
        autoIncluded: planned.autoIncluded,
        abortMessage:
          planned.id === affectedId
            ? reason
            : `Selected package "${selectedId}" did not execute because guide "${affectedId}" could not run: ${reason}`,
        tier: manifest.testEnvironment?.tier,
      }))
    : [
        {
          guide: packageDir,
          id: selectedId,
          status: 'skipped_tier_mismatch',
          exitCode: ExitCode.SUCCESS,
          autoIncluded: false,
          abortMessage: reason,
          tier: manifest.testEnvironment?.tier ?? 'local',
        },
      ];
  if (issue && !skippedGuides.some((guide) => guide.id === selectedId)) {
    skippedGuides.push({
      guide: packageDir,
      id: selectedId,
      status: 'prerequisite_failed',
      exitCode: ExitCode.SUCCESS,
      autoIncluded: false,
      abortMessage: `Selected package did not execute because guide "${affectedId}" could not run: ${reason}`,
      tier: manifest.testEnvironment?.tier,
    });
  }
  return {
    mode: 'local',
    guides: [],
    preRunSkipped: skippedGuides.map((guide) =>
      contentLocale && guide.id === selectedId ? { ...guide, contentLocale } : guide
    ),
    packageMetaById: new Map(),
    ...(manifest.type === 'path' || manifest.type === 'journey'
      ? { selection: { id: selectedId, type: manifest.type } }
      : {}),
  };
}

async function resolveLocalRunInputs(
  files: string[],
  options: E2ECommandOptions,
  contentLocale: string | undefined
): Promise<RunInputs> {
  let localizedContent: string | undefined;
  if (options.package) {
    try {
      const explicitLocalCloudPackage = options.tier === 'cloud';
      if (explicitLocalCloudPackage) {
        assertLocalCloudSelectedPackageSources(options.repository, options.package);
      }
      const manifest = explicitLocalCloudPackage ? loadManifestFromDir(options.package) : null;
      const tierSkip = manifest !== null && manifest.testEnvironment?.tier !== 'cloud';
      // Compiling reads the package files, so the checkout check comes first whenever it will run.
      if (explicitLocalCloudPackage && options.repository && (contentLocale || !tierSkip)) {
        assertLocalCloudCheckoutSources(options.repository, options.package);
      }
      if (contentLocale) {
        localizedContent = await compilePackageLocale(options.package, contentLocale);
      }
      if (manifest && tierSkip) {
        return skippedLocalCloudPackage(
          options.package,
          manifest,
          `Package requires tier "${manifest.testEnvironment?.tier ?? 'local'}" rather than cloud.`,
          undefined,
          contentLocale
        );
      }
      const cloudAuth = explicitLocalCloudPackage
        ? createCloudAuthPolicy({
            cloudInstanceAdminTokenSpecs: options.cloudInstanceAdminToken,
            allowCloudInstanceMutations: options.allowCloudInstanceMutations,
          })
        : undefined;
      const cloudStackPoolManagerConfig = explicitLocalCloudPackage
        ? createCloudStackPoolManagerConfig({
            managerUrl: options.cloudStackPoolManagerUrl,
            tokenEnvVar: options.cloudStackPoolManagerToken,
            poolId: options.cloudStackPoolId,
            maxWaitSeconds: options.cloudStackMaxWaitSeconds,
          })
        : undefined;
      const cloudTargetCapabilities = explicitLocalCloudPackage
        ? { ...cloudAuth!.targets, isolatedStack: Boolean(cloudStackPoolManagerConfig) }
        : undefined;
      const localPackageOptions = {
        packageDir: options.package,
        repositoryPath: options.repository,
        grafanaUrl: options.grafanaUrl,
        currentTier: options.tier,
        cloudUrl: options.cloudUrl,
        verbose: options.verbose,
        cloudTargetCapabilities,
        localizedContent,
      };
      if (explicitLocalCloudPackage) {
        try {
          const metapackage = resolveLocalMetapackage(localPackageOptions);
          if (metapackage) {
            if (metapackage.executionPlan) {
              assertExecutableLocalCloudSources(metapackage.executionPlan);
            }
            return {
              mode: 'local',
              ...metapackage,
              cloudAuth,
              cloudStackPoolManagerConfig,
              localCloudSource: true,
            };
          }
          const guide = resolveLocalCloudGuide(localPackageOptions);
          if (!guide.executionPlan) {
            throw new Error('Local cloud guide has no execution plan.');
          }
          assertExecutableLocalCloudSources(guide.executionPlan);
          return {
            mode: 'local',
            ...guide,
            cloudAuth,
            cloudStackPoolManagerConfig,
            localCloudSource: true,
            contentLocale,
          };
        } catch (error) {
          if (error instanceof LocalCloudNonExecutionError && manifest) {
            return skippedLocalCloudPackage(options.package, manifest, error.message, error, contentLocale);
          }
          throw error;
        }
      }
      const metapackage = resolveLocalMetapackage(localPackageOptions);
      if (metapackage) {
        return { mode: 'local', ...metapackage };
      }
    } catch (error) {
      if (error instanceof E2ECommandError) {
        throw error;
      }
      if (error instanceof LocalMetapackageResolutionError) {
        throw new E2ECommandError(error.message, ExitCode.CONFIGURATION_ERROR, 'CONFIGURATION_ERROR', error.selection);
      }
      throw new E2ECommandError(
        error instanceof Error ? error.message : 'Failed to resolve local package.',
        ExitCode.CONFIGURATION_ERROR
      );
    }
  }
  let repoSource: LocalRepositorySource;
  try {
    repoSource = loadLocalRepositorySource(options.repository);
  } catch (error) {
    throw new E2ECommandError(
      error instanceof Error ? error.message : 'Failed to load repository index.',
      ExitCode.CONFIGURATION_ERROR
    );
  }

  return {
    mode: 'local',
    guides: resolveValidGuides(files, options, localizedContent),
    repoSource,
    preRunSkipped: [],
    packageMetaById: new Map(),
    localPackageDir: options.package,
    contentLocale,
  };
}

/**
 * Resolve CLI inputs into a uniform, runnable set, hiding whether guides come
 * from local files/bundled content, a remote package ID, or the remote
 * repository index. Prints remote-resolution feedback and exits on fatal remote
 * resolution errors; local validation failures exit inside `resolveValidGuides`.
 */
async function resolveRunInputs(files: string[], options: E2ECommandOptions): Promise<RunInputs> {
  const contentLocale = resolveGuideLocale(options);
  const mode = resolveRunMode(options);

  if (mode === 'local') {
    if (options.allowCloudInstanceMutations.length > 0) {
      createCloudAuthPolicy({
        cloudInstanceAdminTokenSpecs: options.cloudInstanceAdminToken,
        allowCloudInstanceMutations: options.allowCloudInstanceMutations,
      });
    }
    return resolveLocalRunInputs(files, options, contentLocale);
  }

  const cloudAuth = createCloudAuthPolicy({
    cloudInstanceAdminTokenSpecs: options.cloudInstanceAdminToken,
    allowCloudInstanceMutations: options.allowCloudInstanceMutations,
  });
  const cloudStackPoolManagerConfig = createCloudStackPoolManagerConfig({
    managerUrl: options.cloudStackPoolManagerUrl,
    tokenEnvVar: options.cloudStackPoolManagerToken,
    poolId: options.cloudStackPoolId,
    maxWaitSeconds: options.cloudStackMaxWaitSeconds,
  });
  const remoteOptions: RemoteResolveOptions = {
    grafanaUrl: options.grafanaUrl,
    currentTier: options.tier,
    resolverUrl: options.resolverUrl,
    repoUrl: options.repoUrl,
    cloudUrl: options.cloudUrl,
    cloudTargetCapabilities: { ...cloudAuth.targets, isolatedStack: Boolean(cloudStackPoolManagerConfig) },
  };
  const resolution =
    mode === 'remote-package'
      ? await resolveRemotePackage(options.package!, remoteOptions)
      : await resolveRemoteRepository(remoteOptions);

  if (resolution.error) {
    console.error(`\n❌ ${resolution.error}`);
    failCommand(resolution.error);
  }

  printRemoteResolution(resolution, mode, options.package, options.verbose);

  // Only `runnable` guides are selected to run; `prerequisites` are made
  // available to the planner (loader + metadata) so it auto-includes them the
  // same way a local selection pulls in its dependencies.
  const loadable = [...resolution.runnable, ...resolution.prerequisites];
  return {
    mode,
    guides: resolution.runnable.map((g) => g.guide),
    repoSource: {
      repository: resolution.repository,
      loadGuideById: remoteLoadGuideById(loadable),
    },
    preRunSkipped: resolution.skipped.map(skipToResult),
    packageMetaById: buildPackageMetaMap(loadable),
    cloudAuth,
    cloudStackPoolManagerConfig,
    executionPlan: resolution.executionPlan,
    selection: resolution.selection,
  };
}

/**
 * Run the suite. Every terminal path exits with an `ExitCode` — `reportResults` for a
 * completed run, the catch block for a failure — so the returned outcome is a
 * formality the type system asks for.
 */
export async function runE2e(options: E2eInput): Promise<CommandOutcome> {
  const files = options.files;
  const cleanEnv = new CleanEnvironment(options.verbose);
  const cloudChainCleanup = new CloudChainCleanupRegistry();
  let reportGuide: LoadedGuide | undefined;
  let reportSelection: ExecutionSelection | undefined;
  let reportContentLocale: string | undefined;

  installTeardownHandlers(cleanEnv, cloudChainCleanup);
  if (options.clean && options.grafanaUrl === DEFAULT_GRAFANA_URL) {
    options.grafanaUrl = CLEAN_GRAFANA_URL;
  }
  let failureReportTargetUrl: string | undefined =
    options.tier === 'cloud' && options.package && resolveRunMode(options) === 'local' ? undefined : options.grafanaUrl;

  try {
    const inputs = await resolveRunInputs(files, options);
    const selectedGuides =
      inputs.contentLocale && inputs.executionPlan
        ? inputs.executionPlan.chains
            .flat()
            .filter((planned) => !planned.autoIncluded)
            .map((planned) => planned.guide)
        : inputs.guides;
    reportGuide = !inputs.selection && selectedGuides.length === 1 ? selectedGuides[0] : undefined;
    reportSelection = inputs.selection;
    reportContentLocale = inputs.contentLocale;

    // Remote runs can resolve to nothing runnable (e.g. all cloud-tier guides):
    // report the skips and exit without booting Grafana or Playwright.
    if (inputs.guides.length === 0) {
      reportResults(inputs.preRunSkipped, options, [], inputs.selection);
      return { status: 'ok', summary: 'Nothing to run' };
    }

    printRunConfiguration(inputs.guides, options, inputs.mode);

    const plan = inputs.executionPlan ?? buildExecutionPlan(inputs.guides, options, inputs.repoSource);
    if (inputs.mode === 'local' && inputs.repoSource) {
      applyLocalRepositoryStartingLocations(plan, inputs.repoSource, inputs.packageMetaById);
    }
    assertTierHomogeneousChains(plan, inputs.packageMetaById);

    await maybeCleanStart(cleanEnv, options);

    await sweepCloudTargets({
      targetUrls: inputs.cloudAuth?.targets.sharedStackUrls ?? [],
      cloudAuth: inputs.cloudAuth,
      verbose: options.verbose,
    });
    const localManifest = await runPreflightChecks(
      options,
      inputs.localCloudSource
        ? []
        : preflightTargetUrlsForPlan({
            plan,
            packageMetaById: inputs.packageMetaById,
            cloudAuth: inputs.cloudAuth,
            cloudStackPoolManagerConfig: inputs.cloudStackPoolManagerConfig,
            globalUrl: options.grafanaUrl,
          }),
      inputs.localPackageDir,
      inputs.localCloudSource
    );
    if (localManifest) {
      applyLocalManifestStartingLocation(localManifest, inputs.packageMetaById);
    }

    const outcome = await runChains(
      plan,
      options,
      cleanEnv,
      inputs.packageMetaById,
      inputs.cloudAuth,
      inputs.cloudStackPoolManagerConfig,
      cloudChainCleanup,
      inputs.selection,
      inputs.localCloudSource,
      inputs.localCloudSource
        ? (targetUrl) => {
            failureReportTargetUrl = targetUrl;
          }
        : undefined
    );

    for (const result of outcome.results) {
      const data = result.resultsData;
      if (data && inputs.contentLocale && !result.autoIncluded) {
        data.guide.contentLocale = inputs.contentLocale;
      }
      if (data?.guide.tier === 'cloud' && inputs.cloudAuth?.allowsMutationsFor(data.guide.targetUrl)) {
        data.mutationAuthorization = {
          hostname: new URL(data.guide.targetUrl!).hostname,
          source: 'cli-explicit-host',
        };
      }
    }
    reportResults(
      [...inputs.preRunSkipped, ...outcome.results],
      options,
      outcome.cleanupWarnings,
      inputs.selection,
      inputs.localCloudSource
    );
    return { status: 'ok', summary: `${outcome.results.length} guide(s) run` };
  } catch (error) {
    const isSuccessExit = error instanceof E2ECommandError && error.exitCode === ExitCode.SUCCESS;
    if (!isSuccessExit) {
      console.error('❌ Error:', error instanceof Error ? error.message : 'Unknown error');
    }
    let exitCode: number;
    try {
      exitCode = writeCommandFailureReport(
        options,
        error,
        (error instanceof E2ECommandError ? error.reportGuide : undefined) ?? reportGuide,
        reportSelection ?? (error instanceof E2ECommandError ? error.selection : undefined),
        failureReportTargetUrl,
        error instanceof E2ECommandError ? error.cleanupWarnings : [],
        reportContentLocale
      );
    } catch {
      exitCode = error instanceof E2ECommandError ? error.exitCode : ExitCode.CONFIGURATION_ERROR;
    }
    process.exit(exitCode);
  }
}

export const e2eSpec = defineCommand({
  name: 'e2e',
  summary: 'Run E2E tests on JSON guide files',
  schema: E2eCommand,
  // Progress, the run summary, and the JSON report are all written by the runner,
  // which also owns the exit code — `ExitCode` distinguishes eight failure kinds.
  emits: 'stream',
  run: runE2e,
});
