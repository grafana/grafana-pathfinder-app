import { canonicalLocaleTag } from '../../../lib/guide-content-file';
import { normalizeCanonicalLanguage, parseBcp47Tag } from '../../../lib/guide-language';
import { findUnicodeFormatCharacters } from '../../unicode-format-characters';
import { LANGUAGE_TAG_CODES } from '../codes';
import { sidecarFileLabel, type SidecarCheck, type SidecarFinding } from '../types';

const codePoint = (value: number) => `U+${value.toString(16).toUpperCase().padStart(4, '0')}`;

/** Every string value under `value`, with its key path. */
function stringsOf(value: unknown, path: string[]): Array<[string[], string]> {
  if (typeof value === 'string') {
    return [[path, value]];
  }
  if (typeof value !== 'object' || value === null) {
    return [];
  }
  return Object.entries(value).flatMap(([key, child]) => stringsOf(child, [...path, key]));
}

/** Checks the sidecar file name and `language` tags, and rejects hidden Unicode in translated text. */
export const languageTagCheck: SidecarCheck = {
  id: 'language-tag',
  codes: LANGUAGE_TAG_CODES,
  run: ({ manifest, sidecars }) => {
    const canonicalLanguage = normalizeCanonicalLanguage(manifest?.language);
    return sidecars.flatMap(({ tag, sidecar }): SidecarFinding[] => {
      const file = sidecarFileLabel(tag);
      const findings: SidecarFinding[] = [];

      // Sidecars are looked up by the canonical spelling, so `ja-jp.json` is never selected either.
      const fileTag = parseBcp47Tag(tag) === tag ? tag : null;
      if (fileTag === null) {
        const canonical = canonicalLocaleTag(tag);
        findings.push({
          severity: 'error',
          code: 'sidecar_filename_invalid',
          message: canonical
            ? `${file}: "${tag}" is not the canonical spelling a reader's language is matched against; rename it to i18n/${canonical}.json`
            : `${file}: "${tag}" is not a language tag a reader's language can select; name the file after a tag such as ja or pt-BR`,
          path: [file],
        });
      }

      const language = parseBcp47Tag(sidecar.language);
      if (language === null) {
        findings.push({
          severity: 'error',
          code: 'sidecar_language_invalid',
          message: `${file}: language "${sidecar.language}" is not a well-formed language tag`,
          path: [file, 'language'],
        });
      } else {
        if (fileTag !== null && language !== fileTag) {
          findings.push({
            severity: 'warn',
            code: 'sidecar_language_filename_mismatch',
            message: `${file}: language "${sidecar.language}" does not match the file name "${tag}", which decides the locale readers are offered`,
            path: [file, 'language'],
            remediation: `set language to "${tag}", or rename the file to i18n/${language}.json`,
          });
        }
        if (language === canonicalLanguage) {
          findings.push({
            severity: 'warn',
            code: 'sidecar_language_is_canonical',
            message: `${file}: language "${sidecar.language}" is the guide's own language, which content.json already carries`,
            path: [file, 'language'],
            remediation: `delete ${file}, or set manifest.json language if the guide is written in another language`,
          });
        }
      }

      for (const [keys, value] of stringsOf(sidecar, [])) {
        const found = [...new Set(findUnicodeFormatCharacters(value, file).map((hit) => hit.codePoint))];
        if (found.length > 0) {
          findings.push({
            severity: 'error',
            code: 'sidecar_unicode_format_character',
            message: `${file}: ${keys.join('.')} contains invisible formatting or bidirectional control characters (${found.map(codePoint).join(', ')}); remove them`,
            path: [file, ...keys],
          });
        }
      }
      return findings;
    });
  },
};
