import type { JsonInteractiveBlock } from '../../../types/json-guide.types';

import { getBlockPreview } from './block-preview';

describe('getBlockPreview', () => {
  const baseInteractiveBlock: JsonInteractiveBlock = {
    type: 'interactive',
    action: 'highlight',
    reftarget: "div[data-testid='data-panel']",
    content: '',
  };

  it('shows description content for interactive blocks', () => {
    const block: JsonInteractiveBlock = {
      ...baseInteractiveBlock,
      content: 'Look at the Google Sheets panel.',
    };

    expect(getBlockPreview(block)).toBe('Look at the Google Sheets panel.');
  });

  it('truncates long interactive block descriptions to maxLength', () => {
    const content = 'A'.repeat(75);
    const block: JsonInteractiveBlock = {
      ...baseInteractiveBlock,
      content,
    };

    expect(getBlockPreview(block)).toBe(`${'A'.repeat(60)}...`);
  });

  it('uses only the first line for multiline interactive block descriptions', () => {
    const block: JsonInteractiveBlock = {
      ...baseInteractiveBlock,
      content: 'First line of description\nSecond line of description',
    };

    expect(getBlockPreview(block)).toBe('First line of description');
  });

  it('falls back to action and target when interactive block content is empty', () => {
    expect(getBlockPreview(baseInteractiveBlock)).toBe("highlight: div[data-testid='data-panel']");
  });

  it('falls back to action and noTargetText when both content and target are missing', () => {
    const block: JsonInteractiveBlock = {
      type: 'interactive',
      action: 'button',
      content: '   ',
    };

    expect(getBlockPreview(block)).toBe('button: (no target)');
  });
});
