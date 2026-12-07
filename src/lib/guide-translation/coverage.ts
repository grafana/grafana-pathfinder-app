/**
 * The coverage and review report `validate` prints for each sidecar locale
 * (docs/design/I18N.md §9). It counts with the compiler's own layering and
 * availability rule (§6.4, §6.7), so `available: yes` agrees with the counts.
 * Informational only: nothing here is a validation finding.
 */

import type { ContentJson } from '../../types/package.types';
import { compileLocale, countLocaleUnits, type CompileManifest, type SidecarSet } from './compile-locale';

/** `latched`: offered only because the sidecar's `_available` latch keeps it so. */
export type CoverageAvailability = 'yes' | 'no' | 'latched';

export interface TranslationCoverage {
  readonly locale: string;
  /** The `guide` entry, the `manifest` entry and each table block, its steps folded in. */
  readonly units: number;
  /** Units with translated text for every field after layering, reviewed or not. */
  readonly translated: number;
  /** Units with reviewed text for every field (`isEntryReviewed`), as availability counts them. */
  readonly reviewed: number;
  /** Blocks in the compiled `staleBlockIds`. The source-hash check reports stale title and manifest entries. */
  readonly stale: number;
  /** Fields that no entry in the locale's chain translates. */
  readonly missingFields: number;
  readonly available: CoverageAvailability;
}

/** One entry per sidecar locale, sorted by tag. */
export async function summarizeTranslationCoverage(
  content: ContentJson,
  manifest: CompileManifest,
  sidecars: SidecarSet
): Promise<TranslationCoverage[]> {
  return Promise.all(
    Object.keys(sidecars)
      .sort()
      .map(async (locale): Promise<TranslationCoverage> => {
        const [translated, reviewed, compiled] = await Promise.all([
          countLocaleUnits(content, manifest, sidecars, locale, 'all'),
          countLocaleUnits(content, manifest, sidecars, locale, 'reviewed'),
          compileLocale(content, manifest, sidecars, locale),
        ]);
        const derived = reviewed.complete === reviewed.units;
        return {
          locale,
          units: reviewed.units,
          translated: translated.complete,
          reviewed: reviewed.complete,
          stale: compiled.content.translation?.staleBlockIds.length ?? 0,
          missingFields: translated.missingFields,
          available: !compiled.available ? 'no' : derived ? 'yes' : 'latched',
        };
      })
  );
}
