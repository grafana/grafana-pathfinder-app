import type { RawContent } from '../../types/content.types';
import { GuideTranslationAnnotationSchema } from '../../types/json-guide.schema';
import type { GuideTranslationAnnotation } from '../../types/json-guide.types';

const cache = new WeakMap<RawContent, GuideTranslationAnnotation | undefined>();

/** Reads the root `translation` annotation of a compiled guide, or undefined when it has none or it is invalid. */
export function readTranslationAnnotation(
  content: RawContent | null | undefined
): GuideTranslationAnnotation | undefined {
  if (!content || !content.content.includes('"translation"')) {
    return undefined;
  }
  if (cache.has(content)) {
    return cache.get(content);
  }
  let annotation: GuideTranslationAnnotation | undefined;
  try {
    const root: unknown = JSON.parse(content.content);
    const parsed = GuideTranslationAnnotationSchema.safeParse(
      typeof root === 'object' && root !== null ? (root as Record<string, unknown>).translation : undefined
    );
    annotation = parsed.success ? parsed.data : undefined;
  } catch {
    annotation = undefined;
  }
  cache.set(content, annotation);
  return annotation;
}
