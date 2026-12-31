import { canonicalLocaleTag } from '../../lib/guide-content-file';
import { loadManifestFromDir } from './manifest-preflight';
import { resolveRunMode } from './e2e-results';

interface LocaleRunOptions {
  locale?: string;
  files: string[];
  bundled: boolean;
  remote: boolean;
  package?: string;
}

const SINGLE_PACKAGE_HINT = 'Use --package <dir> with a local directory that holds one guide.';

/**
 * The canonical `--locale` tag, or undefined when the option is not set. Throws
 * for a tag that is not BCP 47 and for every input that is not one local guide package.
 */
export function resolveGuideLocale(options: LocaleRunOptions): string | undefined {
  if (options.locale === undefined) {
    return undefined;
  }
  const locale = canonicalLocaleTag(options.locale.trim());
  if (!locale) {
    throw new Error(`--locale "${options.locale}" is not a language tag. Use a tag such as ja or pt-BR.`);
  }
  if (options.remote) {
    throw new Error(`--locale does not work with --remote. ${SINGLE_PACKAGE_HINT}`);
  }
  if (options.bundled) {
    throw new Error(`--locale does not work with --bundled. ${SINGLE_PACKAGE_HINT}`);
  }
  if (options.files.length > 0) {
    throw new Error(`--locale does not work with guide files. ${SINGLE_PACKAGE_HINT}`);
  }
  if (!options.package) {
    throw new Error(`--locale needs a guide package. ${SINGLE_PACKAGE_HINT}`);
  }
  if (resolveRunMode(options) !== 'local') {
    throw new Error(
      `--locale does not work with a package ID, and "${options.package}" is not a local directory. ${SINGLE_PACKAGE_HINT}`
    );
  }
  const type = loadManifestFromDir(options.package)?.type;
  if (type === 'path' || type === 'journey') {
    throw new Error(`--locale does not work with a ${type}. Run each of its guides one at a time.`);
  }
  return locale;
}
