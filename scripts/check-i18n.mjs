import { appendFileSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { flattenCatalog, inspectCatalogs } from './lib/i18n-parity.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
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

function run() {
  if (process.argv.length > 2) {
    throw new Error('Usage: node scripts/check-i18n.mjs');
  }
  const { violations, empty } = inspectCatalogs(readCatalogs());
  let violationCount = 0;
  const summary = [
    '## Translation parity',
    '',
    '| Locale | Structural violations | Empty values |',
    '| --- | ---: | ---: |',
  ];
  for (const [locale, entries] of violations) {
    const emptyCount = empty.get(locale).length;
    summary.push(`| ${locale} | ${entries.size} | ${emptyCount} |`);
    if (emptyCount) {
      report('warning', `${locale}: empty translations: ${emptyCount}.`);
    }
    violationCount += entries.size;
    for (const entry of [...entries].sort()) {
      report('error', `${locale}: ${entry}`);
    }
  }
  const result = `Structural violations: ${violationCount}.`;
  summary.push('', result);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary.join('\n')}\n`);
  }
  console.log(`Translation parity: ${result}`);
  process.exitCode = violationCount ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    run();
  } catch (error) {
    report('error', error.message);
    process.exitCode = 1;
  }
}
