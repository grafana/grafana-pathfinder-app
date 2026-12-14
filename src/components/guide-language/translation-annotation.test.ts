import type { RawContent } from '../../types/content.types';
import { readTranslationAnnotation } from './translation-annotation';

function raw(content: string): RawContent {
  return { content, metadata: { title: 'Guide' }, type: 'interactive', url: 'https://example.com/g', lastFetched: '' };
}

const annotation = {
  language: 'ja',
  canonicalLanguage: 'en',
  canonicalTitle: 'First dashboard',
  staleBlockIds: ['a'],
  fallbackBlockIds: [],
};

describe('readTranslationAnnotation', () => {
  it('reads the root annotation of a compiled guide', () => {
    const content = raw(JSON.stringify({ id: 'g', title: 'T', blocks: [], translation: annotation }));
    expect(readTranslationAnnotation(content)).toEqual(annotation);
  });

  it('returns undefined for a canonical guide', () => {
    expect(readTranslationAnnotation(raw(JSON.stringify({ id: 'g', title: 'T', blocks: [] })))).toBeUndefined();
  });

  it('ignores a "translation" key that is not at the root', () => {
    const content = raw(
      JSON.stringify({ id: 'g', title: 'T', blocks: [{ type: 'markdown', translation: annotation }] })
    );
    expect(readTranslationAnnotation(content)).toBeUndefined();
  });

  it('returns undefined for an invalid annotation or invalid JSON', () => {
    expect(readTranslationAnnotation(raw(JSON.stringify({ translation: { language: 'ja' } })))).toBeUndefined();
    expect(readTranslationAnnotation(raw('{"translation": '))).toBeUndefined();
    expect(readTranslationAnnotation(raw('[{"translation":1}]'))).toBeUndefined();
  });

  it('returns undefined without content', () => {
    expect(readTranslationAnnotation(null)).toBeUndefined();
    expect(readTranslationAnnotation(undefined)).toBeUndefined();
  });
});
