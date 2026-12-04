import { appendFileSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  compareBaseline,
  flattenCatalog,
  inspectCatalogs,
  pruneBaseline,
  stubMissingTranslations,
} from './lib/i18n-ratchet.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const baselinePath = path.join(root, 'src/locales/parity-baseline.json');
const catalogName = 'grafana-pathfinder-app.json';
const require = createRequire(import.meta.url);

function readCatalogs() {
  const configured = require('../src/locales/i18next-parser.config.js').locales;
  const directories = readdirSync(path.join(root, 'src/locales'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
  return Object.fromEntries(
    [...new Set([...configured, ...directories])]
      .sort()
      .map((locale) => [
        locale,
        flattenCatalog(JSON.parse(readFileSync(path.join(root, 'src/locales', locale, catalogName), 'utf8'))),
      ])
  );
}

export function escapeAnnotation(value) {
  return value.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
}

function report(level, message) {
  if (process.env.GITHUB_ACTIONS === 'true') {
    console.log(`::${level}::${escapeAnnotation(message)}`);
  } else {
    console.log(`${level}: ${message}`);
  }
}

function fillMissing() {
  const fileFor = (locale) => path.join(root, 'src/locales', locale, catalogName);
  const english = JSON.parse(readFileSync(fileFor('en-US'), 'utf8'));
  const locales = require('../src/locales/i18next-parser.config.js').locales;
  const changes = locales
    .filter((locale) => locale !== 'en-US')
    .map((locale) => {
      const file = fileFor(locale);
      let original;
      try {
        original = readFileSync(file, 'utf8');
      } catch (error) {
        if (error.code !== 'ENOENT') {
          throw error;
        }
      }
      const result = stubMissingTranslations(english, original === undefined ? {} : JSON.parse(original), locale);
      return { file, locale, original, ...result };
    });
  for (const { file, locale, original, catalog, filled, empty, missing, stale } of changes) {
    if (missing.length) {
      mkdirSync(path.dirname(file), { recursive: true });
      const next = JSON.stringify(catalog, null, 2) + '\n';
      if (original === undefined) {
        writeFileSync(file, next, { flag: 'wx' });
      } else {
        if (readFileSync(file, 'utf8') !== original) {
          throw new Error(`Catalog changed during sync: ${locale}`);
        }
        const temporary = file + '.' + randomUUID();
        writeFileSync(temporary, next, { flag: 'wx' });
        renameSync(temporary, file);
      }
    }
    console.log(JSON.stringify({ locale, filled, empty, stubbed: missing, stale }));
  }
}

function run() {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--stub-missing') {
    fillMissing();
    return;
  }
  const prune = args[0] === '--prune' && args.length === 1;
  if (args.length && !prune) {
    throw new Error('Usage: node scripts/check-i18n.mjs [--prune | --stub-missing]');
  }
  const catalogs = readCatalogs();
  const baseline = JSON.parse(readFileSync(baselinePath, 'utf8'));
  const { violations, empty } = inspectCatalogs(catalogs);
  const activeBaseline = prune ? pruneBaseline(baseline, violations) : baseline;
  if (prune) {
    writeFileSync(baselinePath, `${JSON.stringify(activeBaseline, null, 2)}\n`);
    console.log('Removed resolved exceptions. No new exceptions were added.');
  }
  const { added, stale } = compareBaseline(violations, activeBaseline);
  const summary = [
    '## Translation parity',
    '',
    '| Locale | Structural violations | Empty values |',
    '| --- | ---: | ---: |',
  ];
  for (const [locale, entries] of violations) {
    summary.push(`| ${locale} | ${entries.size} | ${empty.get(locale).length} |`);
    if (entries.size || empty.get(locale).length) {
      report(
        'warning',
        `${locale}: ${entries.size} structural violations, ${empty.get(locale).length} empty translations. Only baseline exceptions are permitted.`
      );
    }
  }
  if (activeBaseline.groups.some((group) => group.tracking === 'pending')) {
    report(
      'warning',
      'Translation debt tracking is pending. Replace pending baseline references with the approved follow-up issue before merge.'
    );
    summary.push('', 'Debt tracking is pending. The operator has deferred issue creation.');
  }
  for (const entry of added) {
    report('error', `New translation violation: ${entry}. Fix the catalog instead of expanding the baseline.`);
  }
  for (const entry of stale) {
    report('error', `Resolved baseline entry: ${entry}. Run npm run i18n:baseline:prune.`);
  }
  summary.push('', `New violations: ${added.length}. Resolved baseline entries: ${stale.length}.`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary.join('\n')}\n`);
  }
  console.log(`Translation parity: ${added.length} new violations, ${stale.length} resolved baseline entries.`);
  process.exitCode = added.length || stale.length ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    run();
  } catch (error) {
    report('error', error.message);
    process.exitCode = 1;
  }
}
