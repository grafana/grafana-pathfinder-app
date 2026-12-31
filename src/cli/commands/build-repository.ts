/**
 * Build Repository Command
 *
 * Scans a package tree for manifest.json files, reads content.json and
 * manifest.json for each discovered package directory, and emits a
 * denormalized repository.json with bare IDs.
 */

import { z } from 'zod';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

import type { ContentJson, RepositoryEntry, RepositoryJson } from '../../types/package.types';
// ManifestJsonObjectSchema (pre-refinement) is intentional: build-repository
// applies graceful degradation — a path/journey manifest missing `milestones` produces
// a repository entry rather than failing. The `validate` command enforces the
// refinement (ManifestJsonSchema) for strict correctness checking.
import {
  ContentJsonSchema,
  ManifestJsonObjectSchema,
  RepositoryEntrySchema,
  RepositoryJsonSchema,
} from '../../types/package.schema';
import { TRANSLATION_SIDECAR_DIR } from '../../types/translation-sidecar.schema';
import { canonicalLocaleTag, contentFileName, parseContentFileUrl } from '../../lib/guide-content-file';
import { compileLocale, countLocaleUnits, type SidecarSet } from '../../lib/guide-translation/compile-locale';
import { readJsonFile } from '../../validation/package-io';
import { validateGuide } from '../../validation/validate-guide';
import { defineCommand } from '../contracts';
import { preserveAuthoredStartingLocation } from '../e2e/starting-location';
import { resolveCliPath } from '../utils/file-loader';
import { serializeJson } from '../utils/package-io/disk';
import { readPackageSidecars } from '../utils/package-io/sidecars';
import { formatJsonWithPrettier, type CommandOutcome } from '../utils/output';

/**
 * Manifest keys the builder maps onto a repository entry by hand. Everything
 * else in a manifest is extension metadata and is forwarded verbatim.
 */
const NAMED_MANIFEST_FIELDS: ReadonlySet<string> = new Set(Object.keys(ManifestJsonObjectSchema.shape));

/**
 * Repository-entry fields the builder computes itself (`path` from the package
 * directory, `title` from content.json). A manifest key of the same name is
 * refused rather than allowed to overwrite the computed value. `__proto__` is
 * belt-and-braces on an assignment sink fed by file content — zod's loose parse
 * already drops a JSON `__proto__` own-key before the copy runs.
 */
const RESERVED_ENTRY_FIELDS: ReadonlySet<string> = new Set([
  ...Object.keys(RepositoryEntrySchema.shape).filter((key) => !NAMED_MANIFEST_FIELDS.has(key)),
  '__proto__',
]);

/**
 * Copy every manifest key the builder does not name explicitly onto the entry.
 * Reports a warning for each key refused as reserved, and the names of the keys
 * it forwarded — an open namespace means a misspelled known field is forwarded
 * as a plausible-looking extension field, and the build log is where that is
 * findable.
 */
function forwardExtensionFields(
  manifest: Record<string, unknown>,
  entry: RepositoryEntry
): { warnings: string[]; forwarded: string[] } {
  const warnings: string[] = [];
  const forwarded: string[] = [];

  for (const key of Object.keys(manifest)) {
    if (NAMED_MANIFEST_FIELDS.has(key)) {
      continue;
    }
    if (RESERVED_ENTRY_FIELDS.has(key)) {
      warnings.push(`Ignoring manifest field "${key}": reserved for a repository entry field the build computes`);
      continue;
    }
    entry[key] = manifest[key];
    forwarded.push(key);
  }

  return { warnings, forwarded };
}

/**
 * Returns true if dir is equal to or under any of the excluded absolute paths.
 */
function isExcluded(dir: string, excludePaths: string[]): boolean {
  const normalizedDir = path.normalize(dir);
  return excludePaths.some((excluded) => {
    const normalizedExcluded = path.normalize(excluded);
    return normalizedDir === normalizedExcluded || normalizedDir.startsWith(normalizedExcluded + path.sep);
  });
}

function resolveExcludes(root: string, options?: { exclude?: string[] }): string[] {
  return options?.exclude?.map((p) => (path.isAbsolute(p) ? path.normalize(p) : path.join(root, p))) ?? [];
}

/**
 * Discover package directories under a root.
 * A package directory is any directory containing manifest.json.
 * Recurses arbitrarily deep, excluding assets/ subtrees and any paths in excludePaths (absolute).
 *
 * Exported so `build-stats` walks the tree with identical semantics — the two
 * commands run over the same root in the same pipeline and must agree on what
 * a package is.
 */
export function discoverPackages(root: string, excludePaths: string[] = []): string[] {
  if (!fs.existsSync(root)) {
    return [];
  }

  const packages: string[] = [];
  const stack = [root];

  while (stack.length > 0) {
    const currentDir = stack.pop();
    if (!currentDir) {
      continue;
    }

    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    const hasManifest = entries.some((entry) => entry.isFile() && entry.name === 'manifest.json');

    if (hasManifest) {
      packages.push(currentDir);
    }

    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name === 'assets') {
        continue;
      }
      const childDir = path.join(currentDir, entry.name);
      if (isExcluded(childDir, excludePaths)) {
        continue;
      }
      stack.push(childDir);
    }
  }

  return packages.sort();
}

type ParsedManifest = z.output<typeof ManifestJsonObjectSchema>;

interface PackageReadResult {
  id: string | null;
  dirName: string;
  entry: RepositoryEntry;
  warnings: string[];
  errors: string[];
  info: string[];
  content?: ContentJson;
  manifest?: ParsedManifest;
}

function readPackage(root: string, packageDir: string): PackageReadResult {
  const relativeDir = path.relative(root, packageDir).split(path.sep).join('/');
  const dirName = relativeDir || path.basename(packageDir);
  const warnings: string[] = [];
  const errors: string[] = [];
  const info: string[] = [];
  const fallbackEntry: RepositoryEntry = { path: `${dirName}/`, type: 'guide' };

  const contentPath = path.join(packageDir, 'content.json');
  const manifestPath = path.join(packageDir, 'manifest.json');

  const contentRead = readJsonFile(contentPath, ContentJsonSchema);
  if (!contentRead.ok) {
    const msg =
      contentRead.code === 'schema_validation'
        ? `content.json validation failed: ${contentRead.issues?.map((i) => i.message).join('; ')}`
        : contentRead.message;
    errors.push(msg);
    return { id: null, dirName, entry: fallbackEntry, warnings, errors, info };
  }

  const content = contentRead.data;
  const authoredContent = contentRead.parsed as ContentJson;
  const id = content.id;

  const entry: RepositoryEntry = {
    path: `${dirName}/`,
    title: content.title,
    type: 'guide',
  };

  if (fs.existsSync(manifestPath)) {
    const manifestRead = readJsonFile(manifestPath, ManifestJsonObjectSchema);
    if (!manifestRead.ok) {
      const msg =
        manifestRead.code === 'schema_validation'
          ? `manifest.json validation failed: ${manifestRead.issues?.map((i) => i.message).join('; ')}`
          : `${manifestRead.message}, using content.json only`;
      warnings.push(msg);
      return { id, dirName, entry, warnings, errors, info, content: authoredContent };
    }

    const manifest = preserveAuthoredStartingLocation(manifestRead.parsed, manifestRead.data);

    if (manifest.id !== id) {
      errors.push(`ID mismatch: content.json has "${id}", manifest.json has "${manifest.id}"`);
    }

    entry.type = manifest.type;
    entry.description = manifest.description;
    entry.category = manifest.category;
    entry.author = manifest.author;
    entry.estimatedMinutes = manifest.estimatedMinutes;
    if (manifest.startingLocation !== undefined) {
      entry.startingLocation = manifest.startingLocation;
    }
    entry.milestones = manifest.milestones;
    entry.tracks = manifest.tracks;
    entry.depends = manifest.depends?.length ? manifest.depends : undefined;
    entry.recommends = manifest.recommends?.length ? manifest.recommends : undefined;
    entry.suggests = manifest.suggests?.length ? manifest.suggests : undefined;
    entry.provides = manifest.provides?.length ? manifest.provides : undefined;
    entry.conflicts = manifest.conflicts?.length ? manifest.conflicts : undefined;
    entry.replaces = manifest.replaces?.length ? manifest.replaces : undefined;
    entry.prerequisites = manifest.prerequisites?.length ? manifest.prerequisites : undefined;
    entry.targeting = manifest.targeting;
    entry.testEnvironment = manifest.testEnvironment;
    // Named, so extension forwarding skips it — same trap the stats line below
    // records. Without this the runtime floor never reaches repository.json.
    if (manifest.minGrafanaVersion !== undefined) {
      entry.minGrafanaVersion = manifest.minGrafanaVersion;
    }
    // Named since #1682 declared it on the manifest schema, so the extension
    // forwarding below now skips it. Without this line the stamp silently stopped
    // reaching repository.json — the generated denominator, dropped between a
    // schema change and a copy loop that never mentioned it.
    if (manifest.stats !== undefined) {
      entry.stats = manifest.stats;
    }
    // Named so extension forwarding skips it; `buildRepository` computes the entry's list from the compiler.
    const forwarding = forwardExtensionFields(manifest, entry);
    warnings.push(...forwarding.warnings);
    if (forwarding.forwarded.length > 0) {
      info.push(`forwarding ${forwarding.forwarded.length} extension field(s): ${forwarding.forwarded.join(', ')}`);
    }
    return { id, dirName, entry, warnings, errors, info, content: authoredContent, manifest };
  }

  return { id, dirName, entry, warnings, errors, info, content: authoredContent };
}

/**
 * Give packages without `author.name` the name from the nearest enclosing
 * path or journey directory that has one. Steps are nested inside their path
 * directory but are not always listed in its `milestones`, so the directory
 * tree is the link. A package's own `team` is kept; it inherits the path's team
 * only when it has none. Returns the number of entries updated.
 */
function inheritPathAuthors(repository: RepositoryJson): number {
  const containers = new Map<string, RepositoryEntry>();
  for (const entry of Object.values(repository)) {
    if ((entry.type === 'path' || entry.type === 'journey') && entry.author?.name) {
      containers.set(entry.path, entry);
    }
  }

  let inherited = 0;
  for (const entry of Object.values(repository)) {
    if (entry.author?.name) {
      continue;
    }
    const segments = entry.path.split('/').filter(Boolean);
    for (let depth = segments.length - 1; depth > 0; depth--) {
      const container = containers.get(`${segments.slice(0, depth).join('/')}/`);
      if (container?.author?.name) {
        const team = entry.author?.team ?? container.author.team;
        entry.author = { name: container.author.name, ...(team === undefined ? {} : { team }) };
        inherited++;
        break;
      }
    }
  }
  return inherited;
}

export interface IndexedPackage {
  dir: string;
  content: ContentJson;
  manifest?: ParsedManifest;
}

export interface RepositoryIndex {
  repository: RepositoryJson;
  warnings: string[];
  errors: string[];
  info: string[];
  duplicateIds: readonly string[];
  errorsByReference: ReadonlyMap<string, readonly string[]>;
  /** The errors of packages that give no usable ID, so no key in `errorsByReference` can name them. */
  unidentifiedErrors: readonly string[];
  /** The packages that made it into `repository`, by package ID. */
  packages: ReadonlyMap<string, IndexedPackage>;
}

/**
 * The synchronous, read-only index: no compiled locale files, no `translations`
 * on entries. For loaders that must not write; `buildRepository` is the build.
 */
export function indexRepository(root: string, options?: { exclude?: string[] }): RepositoryIndex {
  const packages = new Map<string, IndexedPackage>();
  const warnings: string[] = [];
  const errors: string[] = [];
  const info: string[] = [];
  const duplicateIds = new Set<string>();
  const errorsByReference = new Map<string, string[]>();
  const unidentifiedErrors: string[] = [];
  const repository: RepositoryJson = {};

  const absoluteExcludes = resolveExcludes(root, options);
  const discovered = discoverPackages(root, absoluteExcludes);

  if (discovered.length === 0) {
    warnings.push(`No package directories with manifest.json found under ${root}`);
    return { repository, warnings, errors, info, duplicateIds: [], errorsByReference, unidentifiedErrors, packages };
  }

  for (const packageDir of discovered) {
    const result = readPackage(root, packageDir);

    for (const w of result.warnings) {
      warnings.push(`${result.dirName}: ${w}`);
    }
    for (const e of result.errors) {
      errors.push(`${result.dirName}: ${e}`);
    }
    for (const i of result.info) {
      info.push(`${result.dirName}: ${i}`);
    }

    if (result.errors.length > 0) {
      const manifest = readJsonFile(path.join(packageDir, 'manifest.json'), ManifestJsonObjectSchema);
      // Retain rejected IDs and capabilities so local resolution cannot silently replace them.
      const references = new Set([
        ...(result.id === null ? [] : [result.id]),
        ...(manifest.ok ? [manifest.data.id, ...(manifest.data.provides ?? [])] : []),
      ]);
      const packageErrors = result.errors.map((error) => `${result.dirName}: ${error}`);
      if (references.size === 0) {
        unidentifiedErrors.push(...packageErrors);
      }
      for (const reference of references) {
        errorsByReference.set(reference, [...(errorsByReference.get(reference) ?? []), ...packageErrors]);
      }
    } else if (result.id !== null) {
      if (repository[result.id] !== undefined) {
        errors.push(`Duplicate package ID "${result.id}" in ${result.dirName}`);
        duplicateIds.add(result.id);
      } else {
        repository[result.id] = result.entry;
        if (result.content) {
          packages.set(result.id, { dir: packageDir, content: result.content, manifest: result.manifest });
        }
      }
    }
  }

  const inherited = inheritPathAuthors(repository);
  if (inherited > 0) {
    info.push(`${inherited} package(s) inherited author.name from their learning path`);
  }

  const repoValidation = RepositoryJsonSchema.safeParse(repository);
  if (!repoValidation.success) {
    const messages = repoValidation.error.issues.map((i) => i.message).join('; ');
    errors.push(`Generated repository.json is invalid: ${messages}`);
  }

  return {
    repository,
    warnings,
    errors,
    info,
    duplicateIds: [...duplicateIds].sort(),
    errorsByReference,
    unidentifiedErrors,
    packages,
  };
}

/** The compiled locale files of one package, written by the command after the error gate. */
export interface CompiledPackageOutput {
  packageDir: string;
  /** Available locales only, keyed by file name. */
  files: ReadonlyMap<string, string>;
  /** False when the package has no `i18n/` sidecars, so only files this build marked as generated are removed. */
  hasSidecars: boolean;
}

export interface BuildRepositoryResult extends RepositoryIndex {
  compiled: readonly CompiledPackageOutput[];
}

interface CompiledPackage {
  files: Map<string, string>;
  info: string[];
  errors: string[];
  locales: string[];
  sidecars: SidecarSet;
}

async function compilePackage(
  pkg: IndexedPackage,
  label: string,
  excludePaths: string[]
): Promise<CompiledPackage | undefined> {
  const sidecarDir = path.join(pkg.dir, TRANSLATION_SIDECAR_DIR);
  const reads = isExcluded(sidecarDir, excludePaths) ? [] : readPackageSidecars(pkg.dir);
  if (reads.length === 0) {
    return undefined;
  }
  const sidecars: Record<string, SidecarSet[string]> = {};
  const out: CompiledPackage = { files: new Map(), info: [], errors: [], locales: [], sidecars };
  const manifest = pkg.manifest ?? {};

  for (const read of reads) {
    if (!read.ok) {
      out.errors.push(`${label}: locale ${read.tag ?? '(unknown)'}: cannot compile, ${read.message}`);
      continue;
    }
    const canonical = canonicalLocaleTag(read.tag);
    if (canonical !== read.tag) {
      out.errors.push(
        canonical === undefined
          ? `${label}: locale ${read.tag}: cannot compile, i18n/${read.tag}.json is not named for a BCP 47 locale tag`
          : `${label}: locale ${read.tag}: cannot compile, rename i18n/${read.tag}.json to i18n/${canonical}.json`
      );
      continue;
    }
    sidecars[read.tag] = read.sidecar;
  }

  for (const locale of Object.keys(sidecars).sort()) {
    const fileName = contentFileName(locale);
    const compiled = await compileLocale(pkg.content, manifest, sidecars, locale);
    const annotation = compiled.content.translation;
    const counts = `${annotation?.staleBlockIds?.length ?? 0} stale, ${annotation?.fallbackBlockIds?.length ?? 0} fallback`;
    if (!compiled.available) {
      out.info.push(`${label}: locale ${locale}: not available (${counts})`);
      continue;
    }
    const validation = validateGuide(compiled.content);
    if (!validation.isValid) {
      for (const err of validation.errors) {
        out.errors.push(`${label}: locale ${locale}: ${fileName} failed validation: ${err.message}`);
      }
      continue;
    }
    out.files.set(fileName, serializeJson(compiled.content));
    out.locales.push(locale);
    out.info.push(`${label}: locale ${locale}: available (${counts})`);
  }
  return out;
}

function countOf(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

async function unavailableReason(pkg: IndexedPackage, compiled: CompiledPackage, locale: string): Promise<string> {
  if (!Object.prototype.hasOwnProperty.call(compiled.sidecars, locale)) {
    const offered = compiled.locales.length > 0 ? compiled.locales.join(', ') : 'none';
    return `${locale}: the package has no ${TRANSLATION_SIDECAR_DIR}/${locale}.json (available locales: ${offered})`;
  }
  const manifest = pkg.manifest ?? {};
  const [translated, reviewed] = await Promise.all([
    countLocaleUnits(pkg.content, manifest, compiled.sidecars, locale, 'all'),
    countLocaleUnits(pkg.content, manifest, compiled.sidecars, locale, 'reviewed'),
  ]);
  const untranslated = translated.units - translated.complete;
  const unreviewed = translated.complete - reviewed.complete;
  const reasons = [
    ...(untranslated > 0 ? [`${countOf(untranslated, 'entry', 'entries')} not fully translated`] : []),
    ...(unreviewed > 0 ? [`${countOf(unreviewed, 'entry', 'entries')} not reviewed`] : []),
  ];
  return `${locale}: ${reasons.join(', ')}`;
}

/**
 * The text the build would write to one package's `content.<locale>.json`.
 * Throws when the locale is not available, and when the build would stop at an
 * error in this package, because it then writes no file at all.
 */
export async function compilePackageLocale(packageDir: string, locale: string): Promise<string> {
  const dir = path.resolve(packageDir);
  const { content, manifest, errors } = readPackage(path.dirname(dir), dir);
  if (errors.length > 0 || !content) {
    throw new Error(`Cannot compile ${packageDir}: ${errors.join('; ')}`);
  }
  // The build finds packages by manifest.json, and compiles one it cannot read with an empty manifest.
  if (!fs.existsSync(path.join(dir, 'manifest.json'))) {
    throw new Error(`Cannot compile ${packageDir}: the package has no manifest.json`);
  }
  const pkg: IndexedPackage = { dir, content, manifest };
  const compiled = await compilePackage(pkg, path.basename(dir), []);
  if (!compiled) {
    throw new Error(`${locale}: the package has no translations in ${TRANSLATION_SIDECAR_DIR}/`);
  }
  if (compiled.errors.length > 0) {
    throw new Error(`Cannot compile ${packageDir}: ${compiled.errors.join('; ')}`);
  }
  const text = compiled.files.get(contentFileName(locale));
  if (text === undefined) {
    throw new Error(`Locale is not available. ${await unavailableReason(pkg, compiled, locale)}`);
  }
  return text;
}

/**
 * The build: the read-only index plus each package's compiled locale files
 * (docs/design/I18N.md §7.2). Files are returned, not written, so callers
 * decide whether to write after the error gate.
 */
export async function buildRepository(root: string, options?: { exclude?: string[] }): Promise<BuildRepositoryResult> {
  const index = indexRepository(root, options);
  const compiled: CompiledPackageOutput[] = [];
  const excludePaths = resolveExcludes(root, options);

  for (const [id, pkg] of index.packages) {
    const entry = index.repository[id];
    if (!entry) {
      continue;
    }
    const label = entry.path.replace(/\/$/, '');
    const result = await compilePackage(pkg, label, excludePaths);
    const written = result?.locales ?? [];
    if (result) {
      index.errors.push(...result.errors);
      index.info.push(...result.info);
      if (written.length > 0) {
        entry.translations = [...written].sort();
      }
    }
    compiled.push({ packageDir: pkg.dir, files: result?.files ?? new Map(), hasSidecars: result !== undefined });
    for (const locale of pkg.manifest?.translations ?? []) {
      if (!written.includes(locale)) {
        index.info.push(
          `${label}: manifest translations lists "${locale}", which is not available; the build is authoritative`
        );
      }
    }
  }
  return { ...index, compiled };
}

function generatedLocaleOf(fileName: string): string | undefined {
  const locale = parseContentFileUrl(fileName)?.locale;
  return locale !== undefined && contentFileName(locale) === fileName ? locale : undefined;
}

function isCompiledLocaleFile(filePath: string, locale: string): boolean {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    const translation = (parsed as { translation?: { language?: unknown } } | null)?.translation;
    return translation?.language === locale;
  } catch {
    return false;
  }
}

/** Write each package's compiled locale files. */
function writeCompiledLocales(compiled: readonly CompiledPackageOutput[]): number {
  let written = 0;
  for (const output of compiled) {
    for (const [fileName, text] of output.files) {
      writeReplacingLink(path.join(output.packageDir, fileName), text);
      written++;
    }
  }
  return written;
}

/**
 * Remove compiled files for locales that are no longer available. Only a file
 * named exactly as the build names it (`content.<canonical tag>.json`) is
 * removed. A package without sidecars loses such a file only when it carries
 * the compile annotation.
 */
function removeStaleCompiledLocales(compiled: readonly CompiledPackageOutput[]): void {
  for (const output of compiled) {
    for (const entry of fs.readdirSync(output.packageDir, { withFileTypes: true })) {
      const locale = generatedLocaleOf(entry.name);
      if (
        locale !== undefined &&
        (entry.isFile() || entry.isSymbolicLink()) &&
        !output.files.has(entry.name) &&
        (output.hasSidecars || isCompiledLocaleFile(path.join(output.packageDir, entry.name), locale))
      ) {
        fs.rmSync(path.join(output.packageDir, entry.name));
      }
    }
  }
}

function writeReplacingLink(filePath: string, text: string): void {
  // Rename replaces a link at the destination instead of writing through it.
  const tempPath = path.join(path.dirname(filePath), `.${path.basename(filePath)}.${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(tempPath, text, { encoding: 'utf-8', flag: 'wx' });
    fs.renameSync(tempPath, filePath);
  } catch (err) {
    fs.rmSync(tempPath, { force: true });
    throw err;
  }
}

export const BuildRepositoryCommand = z.object({
  root: z.string().describe('Root directory containing package directories').meta({ role: 'io' }),
  output: z.string().optional().describe('Output file path (default: stdout)').meta({ role: 'io' }),
  exclude: z
    .array(z.string())
    .default([])
    .describe('Path(s) to exclude from scan (relative to root); excluded trees are not descended into')
    .meta({ role: 'control' }),
});

export type BuildRepositoryInput = z.output<typeof BuildRepositoryCommand>;

export async function runBuildRepository(args: BuildRepositoryInput): Promise<CommandOutcome> {
  const absoluteRoot = resolveCliPath(args.root);

  if (!fs.existsSync(absoluteRoot)) {
    console.error(`Directory not found: ${absoluteRoot}`);
    return { status: 'error', code: 'DIR_NOT_FOUND', message: `Directory not found: ${absoluteRoot}` };
  }

  const { repository, warnings, errors, info, compiled } = await buildRepository(absoluteRoot, {
    exclude: args.exclude,
  });

  for (const line of info) {
    console.error(`ℹ️  ${line}`);
  }

  for (const warning of warnings) {
    console.warn(`⚠️  ${warning}`);
  }

  for (const error of errors) {
    console.error(`❌ ${error}`);
  }

  if (errors.length > 0) {
    console.error(`❌ ${errors.length} error(s) prevented building repository.json; no output written.`);
    return { status: 'error', code: 'BUILD_FAILED', message: `${errors.length} error(s) building repository.json` };
  }

  const writtenLocales = writeCompiledLocales(compiled);
  if (writtenLocales > 0) {
    console.error(`ℹ️  Wrote ${writtenLocales} compiled locale file(s)`);
  }

  const json = await formatJsonWithPrettier(JSON.stringify(repository, null, 2));

  if (args.output) {
    const outputPath = resolveCliPath(args.output);
    fs.writeFileSync(outputPath, json, 'utf-8');
    console.log(`✅ Wrote repository.json to ${outputPath} (${Object.keys(repository).length} packages)`);
  } else {
    process.stdout.write(json);
  }
  removeStaleCompiledLocales(compiled);
  return { status: 'ok', summary: `Built repository.json (${Object.keys(repository).length} packages)` };
}

export const buildRepositorySpec = defineCommand({
  name: 'build-repository',
  summary: 'Build repository.json from a package tree',
  schema: BuildRepositoryCommand,
  // Without --output the generated document *is* stdout, and `repository:check`
  // diffs it; with it, the progress lines are the contract.
  emits: 'stream',
  run: runBuildRepository,
});
