/**
 * @jest-environment node
 */

import * as fs from 'fs';
import * as path from 'path';

import { ContentJsonSchema, ManifestJsonSchema } from '../../types/package.schema';
import type { ContentJson } from '../../types/package.types';
import { TranslationSidecarSchema } from '../../types/translation-sidecar.schema';
import { availableLocales, type SidecarSet } from './compile-locale';
import { summarizeTranslationCoverage, type TranslationCoverage } from './coverage';

const PACKAGE_DIR = path.join(__dirname, 'fixtures', 'packages', 'translation-golden');

function readJson(...segments: string[]): unknown {
  return JSON.parse(fs.readFileSync(path.join(PACKAGE_DIR, ...segments), 'utf-8'));
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

const content = ContentJsonSchema.parse(readJson('content.json')) as ContentJson;
const manifest = ManifestJsonSchema.parse(readJson('manifest.json'));
const ja = TranslationSidecarSchema.parse(readJson('i18n', 'ja.json'));
const jaJP = TranslationSidecarSchema.parse(readJson('i18n', 'ja-JP.json'));
const sidecars: SidecarSet = { ja, 'ja-JP': jaJP };

type Mutable = Record<string, any>;

function withSidecars(edit: (copy: Record<'ja' | 'ja-JP', Mutable>) => void): SidecarSet {
  const copy = { ja: clone(ja) as Mutable, 'ja-JP': clone(jaJP) as Mutable };
  edit(copy);
  return copy as unknown as SidecarSet;
}

// guide + manifest + the 11 table blocks; the callout is outside the projection table.
const UNITS = 13;

function full(locale: string): TranslationCoverage {
  return { locale, units: UNITS, translated: UNITS, reviewed: UNITS, stale: 0, missingFields: 0, available: 'yes' };
}

async function byLocale(guide: ContentJson, set: SidecarSet): Promise<Record<string, TranslationCoverage>> {
  const report = await summarizeTranslationCoverage(guide, manifest, set);
  return Object.fromEntries(report.map((entry) => [entry.locale, entry]));
}

describe('summarizeTranslationCoverage', () => {
  it('reports the golden fixture as fully translated and reviewed in both locales', async () => {
    expect(await summarizeTranslationCoverage(content, manifest, sidecars)).toEqual([full('ja'), full('ja-JP')]);
  });

  it('counts an unreviewed entry as translated but not reviewed', async () => {
    const edited = withSidecars((copy) => {
      copy.ja.blocks['intro'].reviewed = false;
      delete copy.ja['_available'];
    });
    const report = await byLocale(content, edited);

    expect(report['ja']).toEqual({ ...full('ja'), reviewed: UNITS - 1, available: 'no' });
    // ja-JP layers over ja, so it loses the reviewed intro too, but its latch keeps it offered.
    expect(report['ja-JP']).toEqual({ ...full('ja-JP'), reviewed: UNITS - 1, available: 'latched' });
  });

  it('counts a block whose English changed under a reviewed translation as stale', async () => {
    const edited = clone(content);
    (edited.blocks[0] as Mutable).content = '# Welcome\n\nThis guide now says something else.';
    const report = await byLocale(edited, sidecars);

    expect(report['ja']).toEqual({ ...full('ja'), stale: 1 });
    expect(report['ja-JP']).toEqual({ ...full('ja-JP'), stale: 1 });
  });

  it('counts a field no sidecar in the chain translates as missing', async () => {
    const edited = withSidecars((copy) => {
      // The edit also lapses the entry's review, so none of its text counts as reviewed.
      delete copy.ja.blocks['name-dashboard'].hint;
      delete copy.ja['_available'];
    });
    const report = await byLocale(content, edited);

    expect(report['ja']).toEqual({
      ...full('ja'),
      translated: UNITS - 1,
      reviewed: UNITS - 1,
      missingFields: 1,
      available: 'no',
    });
    expect(report['ja-JP']).toEqual({
      ...full('ja-JP'),
      translated: UNITS - 1,
      reviewed: UNITS - 1,
      missingFields: 1,
      available: 'latched',
    });
  });

  it('fills a field from the more specific sidecar when layering', async () => {
    const edited = withSidecars((copy) => {
      delete copy.ja.blocks['open-dashboards'].tooltip;
      delete copy.ja['_available'];
    });
    const report = await byLocale(content, edited);

    expect(report['ja']).toEqual({
      ...full('ja'),
      translated: UNITS - 1,
      reviewed: UNITS - 1,
      missingFields: 1,
      available: 'no',
    });
    // ja-JP translates the tooltip itself; the content still comes from ja's lapsed entry.
    expect(report['ja-JP']).toEqual({ ...full('ja-JP'), reviewed: UNITS - 1, available: 'latched' });
  });

  it('counts the guide title and the manifest entry as units', async () => {
    const edited = withSidecars((copy) => {
      delete copy.ja['guide'];
      delete copy.ja['manifest'];
      delete copy.ja['_available'];
    });
    const report = await byLocale(content, edited);

    // The manifest entry carries two fields: description and category.
    expect(report['ja']).toEqual({
      ...full('ja'),
      translated: UNITS - 2,
      reviewed: UNITS - 2,
      missingFields: 3,
      available: 'no',
    });
  });

  it('counts every field of a block without an id as missing', async () => {
    const grown = clone(content);
    grown.blocks.push({ type: 'markdown', content: 'A block nobody can address yet.' });
    const report = await byLocale(grown, sidecars);

    expect(report['ja']).toEqual({
      ...full('ja'),
      units: UNITS + 1,
      missingFields: 1,
      available: 'latched',
    });
  });

  it('agrees with availableLocales on which locales are offered', async () => {
    const edited = withSidecars((copy) => {
      copy.ja.blocks['intro'].reviewed = false;
      delete copy.ja['_available'];
    });
    const offered = await availableLocales(content, manifest, edited);
    const report = await summarizeTranslationCoverage(content, manifest, edited);

    expect(report.filter((entry) => entry.available !== 'no').map((entry) => entry.locale)).toEqual(offered);
  });

  it('reports nothing for a package with no sidecars', async () => {
    expect(await summarizeTranslationCoverage(content, manifest, {})).toEqual([]);
  });
});
