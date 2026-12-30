import { validateGuide } from './validate-guide';

describe('carousel unknown fields', () => {
  it('recognizes carousel item fields and warns on a misspelled caption inside a conditional branch', () => {
    const result = validateGuide({
      id: 'guide',
      title: 'Guide',
      blocks: [
        {
          type: 'conditional',
          conditions: ['on-page:/'],
          whenTrue: [
            {
              type: 'carousel',
              id: 'example-images',
              items: [
                { src: 'assets/first.png', alt: 'First example', caption: 'First' },
                { src: 'assets/second.png', alt: 'Second example', captoin: 'Second' },
              ],
            },
          ],
          whenFalse: [],
        },
      ],
    });

    expect(result.isValid).toBe(true);
    expect(result.warnings).toEqual([
      expect.objectContaining({ type: 'unknown-field', path: ['blocks', 0, 'whenTrue', 0, 'items', 1, 'captoin'] }),
    ]);
  });
});
