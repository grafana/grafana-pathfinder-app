import type { JsonCarouselBlock } from '../types/json-guide.types';
import { parseJsonGuide } from './json-parser';

const carousel: JsonCarouselBlock = {
  type: 'carousel',
  id: 'alerting-examples',
  items: [
    { src: 'images/threshold.png', alt: 'Rule with a fixed threshold', caption: 'Threshold rule' },
    { src: 'https://example.com/rate.png', alt: 'Rule based on rate of change' },
  ],
};

const baseUrl = 'https://example.com/guide/content.json';

describe('json-parser carousel routing', () => {
  it('preserves ordered image metadata and the guide base URL without adding interactive content', () => {
    const result = parseJsonGuide({ id: 'alerting', title: 'Alerting', blocks: [carousel] }, baseUrl);

    expect(result.isValid).toBe(true);
    expect(result.data).toMatchObject({
      hasImages: true,
      hasInteractiveElements: false,
      elements: [{ type: 'image-carousel', props: { id: carousel.id, items: carousel.items, baseUrl }, children: [] }],
    });
  });

  it('converts the carousel inside a collapsible using the same guide base URL', () => {
    const result = parseJsonGuide(
      { id: 'alerting', title: 'Alerting', blocks: [{ type: 'collapsible', blocks: [carousel] }] },
      baseUrl
    );

    expect(result.isValid).toBe(true);
    expect(result.data?.elements[0]?.children).toEqual([
      { type: 'image-carousel', props: { id: carousel.id, items: carousel.items, baseUrl }, children: [] },
    ]);
  });
});
