import type { JsonGuide, JsonBlock, PresentationalBlock } from '../types/json-guide.types';
import { JsonGuideSchema, PresentationalBlockSchema, type InferredJsonGuide } from '../types/json-guide.schema';
import type { z } from 'zod';

type InferredPresentational = z.infer<typeof PresentationalBlockSchema>;

// Each direction catches an addition the other side did not get.
export const _schemaMatchesType: PresentationalBlock = {} as InferredPresentational;
export const _typeMatchesSchema: InferredPresentational = {} as PresentationalBlock;

describe('Type Coupling: TypeScript <-> Zod', () => {
  it('JsonGuide types should be assignable', () => {
    // This tests that TypeScript types and Zod inferred types are compatible.
    // Due to recursive schema limitations, the inferred blocks type is unknown[].
    // We verify compatibility by explicitly typing the blocks array.
    const zodGuide: InferredJsonGuide = {
      id: 'test',
      title: 'Test',
      blocks: [] as JsonBlock[],
      schemaVersion: '1.0.0',
    };
    // Cast is needed because InferredJsonGuide.blocks is unknown[] due to recursive z.lazy()
    const fromZod: JsonGuide = zodGuide as JsonGuide;

    const tsGuide: JsonGuide = {
      id: 'test',
      title: 'Test',
      blocks: [],
      schemaVersion: '1.0.0',
    };
    const fromTs: InferredJsonGuide = {
      ...tsGuide,
      schemaVersion: '1.0.0' as const,
    };

    expect(fromZod).toBeDefined();
    expect(fromTs).toBeDefined();
  });

  it('should parse valid TypeScript-typed guide', () => {
    const tsGuide: JsonGuide = {
      id: 'test',
      title: 'Test',
      blocks: [{ type: 'markdown', content: 'Hello' }],
    };
    const result = JsonGuideSchema.safeParse(tsGuide);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toEqual(tsGuide);
    }
  });

  it('should round-trip guide through JSON', () => {
    const original: JsonGuide = {
      id: 'test-guide',
      title: 'Test Guide',
      blocks: [
        { type: 'markdown', content: 'Content' },
        {
          type: 'interactive',
          action: 'button',
          reftarget: '.btn',
          content: 'Click me',
        },
      ],
    };

    const jsonString = JSON.stringify(original);
    const parsedJson = JSON.parse(jsonString);
    const result = JsonGuideSchema.parse(parsedJson);

    expect(result).toEqual(original);
  });
});

describe('PresentationalBlockSchema membership', () => {
  it('accepts the content block types', () => {
    const accepted: unknown[] = [
      { type: 'markdown', content: 'x' },
      { type: 'html', content: '<p>x</p>' },
      { type: 'image', src: 'https://example.com/x.png' },
      { type: 'video', src: 'https://example.com/x.mp4', provider: 'native' },
      { type: 'callout', title: 'Objective', content: 'x' },
      { type: 'divider' },
    ];
    for (const block of accepted) {
      expect(PresentationalBlockSchema.safeParse(block).success).toBe(true);
    }
  });

  it('rejects interactive, step, and container types', () => {
    const rejected: unknown[] = [
      { type: 'interactive', action: 'highlight', reftarget: 'x', content: 'y' },
      { type: 'code-block', reftarget: 'x', code: 'y' },
      { type: 'quiz', question: 'q', choices: [{ id: 'a', text: 'a', correct: true }] },
      { type: 'section', blocks: [] },
      { type: 'collapsible', blocks: [] },
      { type: 'conditional', conditions: ['is-admin'], whenTrue: [], whenFalse: [] },
    ];
    for (const block of rejected) {
      expect(PresentationalBlockSchema.safeParse(block).success).toBe(false);
    }
  });
});
