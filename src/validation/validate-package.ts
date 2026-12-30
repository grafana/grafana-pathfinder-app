/**
 * Package Validation Module
 *
 * Validates a package directory containing content.json and
 * optional manifest.json. Performs cross-file consistency checks,
 * asset reference validation, and testEnvironment validation.
 */

import * as fs from 'fs';
import * as path from 'path';

import { readPackageSidecars } from '../cli/utils/package-io/sidecars';
import { walkBlocks } from '../cli/utils/package-io/tree';
import type { TranslationCoverage } from '../lib/guide-translation/coverage';
import { GuideStatsSummarySchema } from '../types/guide-stats.schema';
import { ContentJsonSchema, ManifestJsonSchema } from '../types/package.schema';
import { CURRENT_SCHEMA_VERSION } from '../types/json-guide.schema';
import type { ContentJson, DependencyList, ManifestJson } from '../types/package.types';
import { SEMVER_PATTERN } from './condition-validator';
import type { ValidationError, ValidationWarning } from './errors';
import { readJsonFile } from './package-io';
import { schemaVersionMismatchMessage } from './schema-version-match';
import type { SidecarFindingCode } from './sidecar/codes';
import { validateSidecars } from './sidecar';
import { validateGuide, type ValidationResult } from './validate-guide';

export type MessageSeverity = 'error' | 'warn' | 'info';

export interface PackageValidationMessage {
  severity: MessageSeverity;
  message: string;
  path?: string[];
  /**
   * Optional copy-paste-runnable command that addresses this message. Set on
   * warnings/infos that have a clear CLI remediation (e.g., a missing
   * `author` field that `set-manifest --author-name X` would fix). The CLI
   * renderer prints this as a `Fix:` line under the message.
   */
  remediation?: string;
  /**
   * Optional stable code identifying the class of message. Consumers (e.g.
   * the `validate` CLI command's INFO-collapse pass) match on this rather
   * than on `message` text to avoid coupling to wording. See
   * `PackageValidationMessageCode` for the registered codes.
   */
  code?: PackageValidationMessageCode;
}

/**
 * Stable codes for `PackageValidationMessage.code`. Added as we identify
 * messages that downstream consumers need to match on programmatically.
 * Codes are stable strings — rename here means a wire break.
 */
export type PackageValidationMessageCode =
  /** A dependency-list field (depends/recommends/etc) on the manifest is unset and defaulted to []. */
  | 'manifest_dep_field_defaulted'
  /** The manifest carries a `stats` stamp that does not match the stamp shape. */
  | 'manifest_stats_malformed'
  /** A step looks like it targets a toggle but has no `targetstate`. */
  | 'toggle_without_targetstate'
  /** A translation sidecar finding; the codes are declared in `sidecar/codes.ts`. */
  | SidecarFindingCode;

export interface PackageValidationResult {
  isValid: boolean;
  packageId: string | null;
  errors: ValidationError[];
  warnings: ValidationWarning[];
  messages: PackageValidationMessage[];
  contentResult: ValidationResult | null;
  /**
   * Per-locale translation coverage, set by `validate` after this module
   * returns and only for a package with a readable sidecar. It never
   * affects `isValid`.
   */
  translationCoverage?: TranslationCoverage[];
}

export interface PackageValidationOptions {
  strict?: boolean;
  snippetCatalogIds?: ReadonlySet<string>;
  /** Report stale translations as warnings in `messages` instead of errors. */
  allowStaleTranslations?: boolean;
}

/**
 * Validate a package directory.
 * Expects at minimum content.json; manifest.json is optional.
 */
export function validatePackage(packageDir: string, options: PackageValidationOptions = {}): PackageValidationResult {
  const errors: ValidationError[] = [];
  const warnings: ValidationWarning[] = [];
  const messages: PackageValidationMessage[] = [];
  let packageId: string | null = null;
  let contentResult: ValidationResult | null = null;

  const contentPath = path.join(packageDir, 'content.json');
  const manifestPath = path.join(packageDir, 'manifest.json');
  const assetsDir = path.join(packageDir, 'assets');

  // --- Validate content.json ---

  const contentRead = readJsonFile(contentPath, ContentJsonSchema);
  if (!contentRead.ok) {
    if (contentRead.code === 'schema_validation' && contentRead.issues) {
      for (const issue of contentRead.issues) {
        errors.push({
          message: `content.json: ${issue.message}`,
          path: ['content.json', ...issue.path.map(String)],
          code: 'schema_validation',
        });
      }
    } else {
      const messageMap: Record<string, string> = {
        not_found: 'content.json not found in package directory',
        read_error: 'Cannot read content.json',
        invalid_json: 'content.json is not valid JSON',
      };
      errors.push({
        message: messageMap[contentRead.code] ?? contentRead.message,
        path: ['content.json'],
        code: contentRead.code === 'not_found' ? 'missing_content' : contentRead.code,
      });
    }
    return { isValid: false, packageId, errors, warnings, messages, contentResult };
  }

  const content = contentRead.data;
  const contentRaw = contentRead.raw;
  packageId = content.id;

  contentResult = validateGuide(contentRead.parsed, {
    strict: options.strict,
    skipUnknownFieldCheck: false,
    snippetCatalogIds: options.snippetCatalogIds,
    adviseToggleState: true,
  });

  if (!contentResult.isValid) {
    for (const err of contentResult.errors) {
      errors.push({ ...err, message: `content.json: ${err.message}` });
    }
  }
  for (const warn of contentResult.warnings) {
    const message = `content.json: ${warn.message}`;
    if (warn.type === 'toggle-state') {
      // Goes in `messages` because strict mode turns every entry in `warnings` into an error.
      messages.push({
        severity: 'warn',
        message,
        path: ['content.json', ...warn.path.map(String)],
        code: 'toggle_without_targetstate',
      });
    } else {
      warnings.push({ ...warn, message });
    }
  }

  // --- Validate manifest.json (optional) ---

  let validManifest: ManifestJson | undefined;

  if (fs.existsSync(manifestPath)) {
    const manifestRead = readJsonFile(manifestPath, ManifestJsonSchema);
    if (!manifestRead.ok) {
      if (manifestRead.code === 'schema_validation' && manifestRead.issues) {
        for (const issue of manifestRead.issues) {
          errors.push({
            message: `manifest.json: ${issue.message}`,
            path: ['manifest.json', ...issue.path.map(String)],
            code: 'schema_validation',
          });
        }
      } else {
        const messageMap: Record<string, string> = {
          read_error: 'Cannot read manifest.json',
          invalid_json: 'manifest.json is not valid JSON',
        };
        errors.push({
          message: messageMap[manifestRead.code] ?? manifestRead.message,
          path: ['manifest.json'],
          code: manifestRead.code,
        });
        return { isValid: false, packageId, errors, warnings, messages, contentResult };
      }
    } else {
      const manifest = manifestRead.data;
      validManifest = manifest;

      if (manifest.id !== content.id) {
        errors.push({
          message: `ID mismatch: content.json has "${content.id}", manifest.json has "${manifest.id}"`,
          path: ['id'],
          code: 'id_mismatch',
        });
      }

      // The raw manifest value, so a schemaVersion filled in by the schema default is not compared.
      const schemaVersionMismatch = schemaVersionMismatchMessage(
        content.schemaVersion,
        (manifestRead.parsed as Record<string, unknown>).schemaVersion
      );
      if (schemaVersionMismatch !== undefined) {
        errors.push({ message: schemaVersionMismatch, path: ['schemaVersion'], code: 'SCHEMA_VERSION_MISMATCH' });
      }

      emitManifestMessages(manifestRead.parsed as Record<string, unknown>, manifest, messages);
      validateManifestSemantics(manifest, errors);
      validateManifestCategory(manifestRead.parsed as Record<string, unknown>, errors);

      if (manifest.testEnvironment) {
        validateTestEnvironment(manifest.testEnvironment, messages);
      }
    }
  } else {
    messages.push({
      severity: 'info',
      message: 'No manifest.json found — package has content only (standalone guide)',
    });
  }

  // --- Translation sidecars (i18n/*.json) ---

  const sidecarResult = validateSidecars({
    // ContentJsonSchema parsed the blocks, but its inferred type widens them to unknown.
    content: content as ContentJson,
    manifest: validManifest,
    sidecars: readPackageSidecars(packageDir),
    allowStaleTranslations: options.allowStaleTranslations,
  });
  errors.push(...sidecarResult.errors);
  messages.push(...sidecarResult.messages);

  // --- Asset reference validation ---

  validateAssetReferences(contentRaw, assetsDir, warnings);
  validateBareCarouselAssetReferences(content as ContentJson, assetsDir, warnings);

  const isKnownGuide = !fs.existsSync(manifestPath) || validManifest?.type === 'guide';
  if (isKnownGuide && content.blocks.length === 0) {
    errors.push({
      message: `Package "${packageId}" of type "guide" needs at least one block`,
      path: ['content.json', 'blocks'],
      code: 'empty_guide_blocks',
    });
  }

  const isValid = errors.length === 0 && (contentResult?.isValid ?? true);

  if (options.strict && warnings.length > 0) {
    return {
      isValid: false,
      packageId,
      errors: [
        ...errors,
        ...warnings.map((w) => ({
          message: w.message,
          path: w.path,
          code: 'strict' as const,
        })),
      ],
      warnings: [],
      messages,
      contentResult,
    };
  }

  return { isValid, packageId, errors, warnings, messages, contentResult };
}

/**
 * Validate a tree of package directories.
 *
 * Returns a Map keyed by **filesystem directory name** (not package ID).
 * The directory name may differ from the `packageId` in content.json —
 * use `result.packageId` when you need the canonical ID.
 */
export function validatePackageTree(
  rootDir: string,
  options: PackageValidationOptions = {}
): Map<string, PackageValidationResult> {
  const results = new Map<string, PackageValidationResult>();

  if (!fs.existsSync(rootDir)) {
    return results;
  }

  const entries = fs.readdirSync(rootDir, { withFileTypes: true });

  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }

    const packageDir = path.join(rootDir, entry.name);
    const contentPath = path.join(packageDir, 'content.json');

    if (fs.existsSync(contentPath)) {
      results.set(entry.name, validatePackage(packageDir, options));
    }
  }

  return results;
}

// --- Internal helpers ---

function validateManifestSemantics(manifest: ManifestJson, errors: ValidationError[]): void {
  if (manifest.minGrafanaVersion !== undefined && !SEMVER_PATTERN.test(manifest.minGrafanaVersion)) {
    errors.push({
      message: `manifest.json: minGrafanaVersion "${manifest.minGrafanaVersion}" is not valid semver (major.minor.patch)`,
      path: ['manifest.json', 'minGrafanaVersion'],
      code: 'schema_validation',
    });
  }

  if (!manifest.milestones || manifest.milestones.length === 0) {
    return;
  }

  const milestoneSet = new Set(manifest.milestones);
  const flattenIds = (depList: DependencyList): string[] =>
    depList.flatMap((clause) => (Array.isArray(clause) ? clause : [clause]));

  const depFields: Array<[string, DependencyList]> = [
    ['recommends', manifest.recommends ?? []],
    ['suggests', manifest.suggests ?? []],
    ['depends', manifest.depends ?? []],
  ];

  for (const [fieldName, depList] of depFields) {
    for (const id of flattenIds(depList)) {
      if (milestoneSet.has(id)) {
        errors.push({
          message:
            `manifest.json: package ID "${id}" appears in both "milestones" and "${fieldName}" — ` +
            `milestones define the path's ordered steps; "${fieldName}" on the path manifest is for ` +
            `packages related to the path as a whole (e.g. prerequisites or follow-ons). ` +
            `Remove "${id}" from "${fieldName}".`,
          path: ['manifest.json', fieldName],
          code: 'milestone_dependency_overlap',
        });
      }
    }
  }
}

// CLI-only: ManifestJsonSchema stays lenient because the runtime also parses it,
// and a guide without a category must still load there.
function validateManifestCategory(raw: Record<string, unknown>, errors: ValidationError[]): void {
  const category = raw['category'];
  if (typeof category === 'string' && category.trim() !== '') {
    return;
  }

  errors.push({
    message: `manifest.json: "category" is required and must not be blank — ${remediationFor('category')}`,
    path: ['manifest.json', 'category'],
    code: 'schema_validation',
  });
}

function emitManifestMessages(
  raw: Record<string, unknown>,
  parsed: { id: string; type: string; [key: string]: unknown },
  messages: PackageValidationMessage[]
): void {
  // Defaults with INFO
  const infoDefaults: Array<[string, string]> = [
    ['repository', 'interactive-tutorials'],
    ['language', 'en'],
    ['schemaVersion', CURRENT_SCHEMA_VERSION],
  ];

  for (const [field, defaultValue] of infoDefaults) {
    if (raw[field] === undefined) {
      messages.push({
        severity: 'info',
        message: `manifest.json: "${field}" not specified, defaulting to "${defaultValue}"`,
        path: ['manifest.json', field],
        remediation: `pathfinder-cli set-manifest <dir> --${kebab(field)} "${defaultValue}"`,
      });
    }
  }

  const depFields = ['depends', 'recommends', 'suggests', 'provides', 'conflicts', 'replaces'];
  for (const field of depFields) {
    if (raw[field] === undefined) {
      messages.push({
        severity: 'info',
        message: `manifest.json: "${field}" not specified, defaulting to []`,
        path: ['manifest.json', field],
        remediation: `pathfinder-cli set-manifest <dir> --${field} <package-id> [--${field} <package-id> ...]`,
        code: 'manifest_dep_field_defaulted',
      });
    }
  }

  // Defaults with WARN
  const warnFields = ['description', 'targeting', 'startingLocation'];
  for (const field of warnFields) {
    if (raw[field] === undefined) {
      messages.push({
        severity: 'warn',
        message: `manifest.json: "${field}" not specified`,
        path: ['manifest.json', field],
        remediation: remediationFor(field),
      });
    }
  }

  // INFO for optional fields
  if (raw['author'] === undefined) {
    messages.push({
      severity: 'info',
      message: 'manifest.json: "author" not specified',
      path: ['manifest.json', 'author'],
      remediation: 'pathfinder-cli set-manifest <dir> --author-name "<name>" --author-team "<team>"',
    });
  }

  if (raw['testEnvironment'] === undefined) {
    messages.push({
      severity: 'info',
      message: 'manifest.json: "testEnvironment" not specified, using default cloud environment',
      path: ['manifest.json', 'testEnvironment'],
      remediation: 'pathfinder-cli set-manifest <dir> --test-tier <local|cloud> --test-min-version <semver>',
    });
  }

  emitStatsStampMessage(raw, messages);
}

/**
 * `stats` is declared `.catch(undefined)` on the manifest schema, so a
 * malformed stamp reads as absent instead of failing the parse — readers have
 * to stay lenient because `build-stats` is the tool that repairs one. The cost
 * of that catch is silence: a broken stamp and no stamp are indistinguishable
 * downstream. Re-checking the raw value is what gives the author the one signal
 * the lenient read throws away.
 */
function emitStatsStampMessage(raw: Record<string, unknown>, messages: PackageValidationMessage[]): void {
  if (raw['stats'] === undefined) {
    return;
  }

  const result = GuideStatsSummarySchema.safeParse(raw['stats']);
  if (result.success) {
    return;
  }

  const detail = result.error.issues
    .map((issue) => (issue.path.length > 0 ? `${issue.path.map(String).join('.')}: ${issue.message}` : issue.message))
    .join('; ');

  messages.push({
    severity: 'warn',
    message: `manifest.json: "stats" is present but malformed, so every reader treats it as absent — ${detail}`,
    path: ['manifest.json', 'stats'],
    remediation: 'pathfinder-cli build-stats <packages-root>',
    code: 'manifest_stats_malformed',
  });
}

function kebab(field: string): string {
  return field.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
}

function remediationFor(field: string): string | undefined {
  switch (field) {
    case 'description':
      return 'pathfinder-cli set-manifest <dir> --description "<short description>"';
    case 'category':
      return 'pathfinder-cli set-manifest <dir> --category "<category>"';
    case 'startingLocation':
      return 'pathfinder-cli set-manifest <dir> --starting-location "<path>"';
    case 'targeting':
      return 'pathfinder-cli set-manifest <dir> --target-url-prefix "/" --target-platform <oss|cloud|enterprise>';
    default:
      return undefined;
  }
}

function validateTestEnvironment(
  testEnv: {
    tier?: string;
    minVersion?: string;
    datasets?: string[];
    datasources?: string[];
    plugins?: string[];
    instance?: string;
  },
  messages: PackageValidationMessage[]
): void {
  if (testEnv.tier && !['local', 'cloud', 'managed'].includes(testEnv.tier)) {
    messages.push({
      severity: 'warn',
      message: `manifest.json: testEnvironment.tier "${testEnv.tier}" is not a recognized tier (local, cloud, managed)`,
      path: ['manifest.json', 'testEnvironment', 'tier'],
    });
  }

  if (testEnv.minVersion) {
    const semverPattern = /^\d+\.\d+\.\d+$/;
    if (!semverPattern.test(testEnv.minVersion)) {
      messages.push({
        severity: 'warn',
        message: `manifest.json: testEnvironment.minVersion "${testEnv.minVersion}" is not valid semver`,
        path: ['manifest.json', 'testEnvironment', 'minVersion'],
      });
    }
  }

  if (testEnv.instance) {
    if (/^[a-z]+:\/\//i.test(testEnv.instance)) {
      messages.push({
        severity: 'warn',
        message: `manifest.json: testEnvironment.instance "${testEnv.instance}" should be a hostname only (no protocol)`,
        path: ['manifest.json', 'testEnvironment', 'instance'],
      });
    } else if (testEnv.instance.includes('/')) {
      messages.push({
        severity: 'warn',
        message: `manifest.json: testEnvironment.instance "${testEnv.instance}" should be a hostname only (no path)`,
        path: ['manifest.json', 'testEnvironment', 'instance'],
      });
    }
  }
}

function validateAssetReferences(contentRaw: string, assetsDir: string, warnings: ValidationWarning[]): void {
  const assetRefPattern = /\.\/assets\/([^"'\s)]+)/g;
  let match: RegExpExecArray | null;

  while ((match = assetRefPattern.exec(contentRaw)) !== null) {
    const assetPath = match[1];
    if (!assetPath) {
      continue;
    }

    checkAssetReference(`./assets/${assetPath}`, assetPath, assetsDir, warnings);
  }
}

function validateBareCarouselAssetReferences(
  content: ContentJson,
  assetsDir: string,
  warnings: ValidationWarning[]
): void {
  for (const { block } of walkBlocks(content)) {
    if (block.type !== 'carousel') {
      continue;
    }
    for (const { src } of block.items) {
      if (src.startsWith('assets/')) {
        const { pathname } = new URL(src, 'https://example.com');
        if (pathname.startsWith('/assets/') && pathname !== '/assets/') {
          checkAssetReference(src, pathname.slice('/assets/'.length), assetsDir, warnings);
        }
      }
    }
  }
}

function checkAssetReference(
  reference: string,
  assetPath: string,
  assetsDir: string,
  warnings: ValidationWarning[]
): void {
  let decodedPath: string | undefined;
  try {
    decodedPath = decodeURIComponent(assetPath);
  } catch {
    decodedPath = undefined;
  }
  const resolvedPath = path.resolve(assetsDir, decodedPath ?? '');
  const relativePath = path.relative(assetsDir, resolvedPath);
  if (
    decodedPath === undefined ||
    relativePath === '' ||
    relativePath === '..' ||
    relativePath.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relativePath) ||
    !fs.existsSync(resolvedPath)
  ) {
    warnings.push({
      message: `Asset reference "${reference}" not found in package directory`,
      path: ['content.json', 'assets', assetPath],
      type: 'missing-asset',
    });
  }
}
