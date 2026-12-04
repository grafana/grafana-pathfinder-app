import * as fs from 'fs';
import * as path from 'path';

import { contextOf, sidecarOf } from '../../../test-utils/sidecar-check-context';
import type { ManifestJson } from '../../../types/package.types';
import type { TranslationSidecar } from '../../../types/translation-sidecar.schema';
import { languageTagCheck } from './language-tag';

type Loose = Record<string, any>;

const run = (tag: string, sidecar: Loose = {}, manifest?: Loose) =>
  languageTagCheck.run(
    contextOf([sidecarOf(tag, sidecar as Partial<TranslationSidecar>)], { manifest: manifest as ManifestJson })
  );
const codes = (tag: string, sidecar: Loose = {}, manifest?: Loose) => run(tag, sidecar, manifest).map((f) => f.code);

// Built from code points, never typed, so no raw control character sits in this file.
const ZERO_WIDTH_SPACE = String.fromCharCode(0x200b);
const RIGHT_TO_LEFT_OVERRIDE = String.fromCharCode(0x202e);
const ZERO_WIDTH_JOINER = String.fromCharCode(0x200d);

describe('language-tag check', () => {
  it('finds nothing for a canonical file name with a matching language', () => {
    expect(run('ja')).toEqual([]);
    expect(run('pt-BR')).toEqual([]);
    expect(run('zh-Hant-TW')).toEqual([]);
  });

  describe('file name', () => {
    it.each(['japanese', 'ja_JP', 'jp-', 'ja-u-ca-japanese'])('rejects %s, which no reader can select', (tag) => {
      expect(run(tag, { language: 'ja' })).toEqual([
        expect.objectContaining({ severity: 'error', code: 'sidecar_filename_invalid', path: [`i18n/${tag}.json`] }),
      ]);
    });

    it('rejects a non-canonical spelling and names the canonical one', () => {
      expect(run('ja-jp', { language: 'ja-JP' })).toEqual([
        expect.objectContaining({
          code: 'sidecar_filename_invalid',
          message: expect.stringContaining('rename it to i18n/ja-JP.json'),
        }),
      ]);
    });
  });

  describe('language field', () => {
    it('rejects a value that is not a well-formed tag', () => {
      expect(run('ja', { language: 'Japanese!' })).toEqual([
        expect.objectContaining({
          severity: 'error',
          code: 'sidecar_language_invalid',
          path: ['i18n/ja.json', 'language'],
        }),
      ]);
    });

    it('warns, with a remediation, when a valid language differs from the file name', () => {
      expect(run('ja', { language: 'ja-JP' })).toEqual([
        {
          severity: 'warn',
          code: 'sidecar_language_filename_mismatch',
          message: expect.stringContaining('does not match the file name "ja"'),
          path: ['i18n/ja.json', 'language'],
          remediation: 'set language to "ja", or rename the file to i18n/ja-JP.json',
        },
      ]);
    });

    it('compares canonical spellings, so ja-jp in the field matches a ja-JP file', () => {
      expect(run('ja-JP', { language: 'ja-jp' })).toEqual([]);
    });

    it('warns when the sidecar is in the guide language, en by default or manifest.language', () => {
      expect(codes('en', { language: 'en' })).toEqual(['sidecar_language_is_canonical']);
      expect(codes('de', { language: 'de' }, { language: 'de' })).toEqual(['sidecar_language_is_canonical']);
      expect(codes('en', { language: 'en' }, { language: 'de' })).toEqual([]);
    });
  });

  describe('hidden Unicode in translated strings', () => {
    it('reports a format or bidirectional control character with its path and code points only', () => {
      const findings = run('ja', {
        guide: { title: `Title${ZERO_WIDTH_SPACE}` },
        manifest: { description: `a${RIGHT_TO_LEFT_OVERRIDE}b${ZERO_WIDTH_SPACE}` },
        blocks: { add: { content: 'ok', steps: { open: { description: `x${RIGHT_TO_LEFT_OVERRIDE}` } } } },
      });
      expect(findings.map((finding) => [finding.code, finding.path])).toEqual([
        ['sidecar_unicode_format_character', ['i18n/ja.json', 'guide', 'title']],
        ['sidecar_unicode_format_character', ['i18n/ja.json', 'manifest', 'description']],
        ['sidecar_unicode_format_character', ['i18n/ja.json', 'blocks', 'add', 'steps', 'open', 'description']],
      ]);
      expect(findings[1]!.message).toContain('(U+202E, U+200B)');
      for (const finding of findings) {
        expect([ZERO_WIDTH_SPACE, RIGHT_TO_LEFT_OVERRIDE].some((c) => finding.message.includes(c))).toBe(false);
      }
    });

    it('allows the zero-width joiner that emoji and some scripts need', () => {
      expect(run('ja', { blocks: { add: { content: `family${ZERO_WIDTH_JOINER}emoji` } } })).toEqual([]);
    });
  });

  it('finds nothing in the golden translation fixture', () => {
    const dir = path.join(__dirname, '../../../lib/guide-translation/fixtures/packages/translation-golden');
    const read = (...segments: string[]) => JSON.parse(fs.readFileSync(path.join(dir, ...segments), 'utf-8'));
    const sidecars = ['ja', 'ja-JP'].map((tag) => sidecarOf(tag, read('i18n', `${tag}.json`)));
    expect(languageTagCheck.run(contextOf(sidecars, { manifest: read('manifest.json') }))).toEqual([]);
  });
});
