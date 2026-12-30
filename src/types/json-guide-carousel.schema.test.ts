import { JsonCarouselBlockSchema, JsonGuideSchema } from './json-guide.schema';
import type { JsonCarouselBlock } from './json-guide.types';
import { JsonSnippetSchema } from './json-snippet.schema';

const carousel: JsonCarouselBlock = {
  type: 'carousel',
  id: 'alert-rule-examples',
  items: [
    { src: 'https://example.com/threshold.png', alt: 'Fixed threshold rule', caption: '**Threshold rule**' },
    { src: './assets/rate-of-change.png', alt: 'Rate-of-change rule' },
  ],
};

describe('carousel schema', () => {
  it('preserves authored item order, plain text, and the optional block id', () => {
    expect(JsonGuideSchema.parse({ id: 'guide', title: 'Guide', blocks: [carousel] }).blocks).toEqual([carousel]);
  });

  it.each(['http://example.com/screenshot.png', 'assets/screenshot.png', './assets/screenshot.png'])(
    'allows a single item with source %s and no optional fields',
    (src) => {
      const block = { type: 'carousel', items: [{ src, alt: 'Usage dashboard' }] };
      expect(JsonCarouselBlockSchema.parse(block)).toEqual(block);
    }
  );

  it.each(
    [
      [],
      [{ src: 'assets/screenshot.png' }],
      [{ src: 'assets/screenshot.png', alt: '' }],
      [{ src: 'assets/screenshot.png', alt: '  \n\u00a0' }],
      [{ src: 'assets/screenshot.png', alt: 'Usage dashboard', caption: ['Dashboard'] }],
      [{ alt: 'Usage dashboard' }],
      [{ src: '', alt: 'Usage dashboard' }],
      [{ src: 'https://[invalid', alt: 'Usage dashboard' }],
      [{ src: 'java\tscript:alert(1)', alt: 'Usage dashboard' }],
      [{ src: 'data:image/png;base64,example', alt: 'Usage dashboard' }],
      [{ src: 'ftp://example.com/screenshot.png', alt: 'Usage dashboard' }],
    ].map((items) => ({ items }))
  )('rejects invalid items: $items', ({ items }) => {
    expect(JsonCarouselBlockSchema.safeParse({ type: 'carousel', items }).success).toBe(false);
  });

  it('allows a carousel inside a collapsible in a reusable snippet', () => {
    const blocks = [{ type: 'collapsible', blocks: [carousel] }];
    const snippet = JsonSnippetSchema.parse({
      id: 'alerting-examples',
      title: 'Alerting examples',
      description: 'Compare two alert rules.',
      blocks,
    });
    expect(snippet.blocks).toEqual(blocks);
  });
});
