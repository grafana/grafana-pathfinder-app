import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';

import { BranchBlocksEditor } from './BranchBlocksEditor';
import type { JsonBlock } from '../types';
import { pressEnter, sortableRow, stubRowScrollIntoView } from '../../../test-utils/sortable-row-keyboard';

describe('BranchBlocksEditor inline callout editing', () => {
  it('preserves id and authorNote when an existing callout is edited and saved unchanged', () => {
    const onChange = jest.fn();
    const existing: JsonBlock = {
      type: 'callout',
      id: 'callout-1',
      title: 'Objective',
      content: 'Learn the thing.',
      authorNote: 'TODO: revisit wording',
    };

    render(
      <BranchBlocksEditor label="When conditions pass" variant="success" blocks={[existing]} onChange={onChange} />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Edit block' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(onChange).toHaveBeenCalledWith([
      {
        type: 'callout',
        id: 'callout-1',
        title: 'Objective',
        content: 'Learn the thing.',
        authorNote: 'TODO: revisit wording',
      },
    ]);
  });
});

describe('BranchBlocksEditor block action keyboard activation', () => {
  stubRowScrollIntoView();

  const callout: JsonBlock = { type: 'callout', id: 'callout-1', title: 'Objective', content: 'Learn the thing.' };

  function renderBranch(onChange: (blocks: JsonBlock[]) => void = jest.fn()) {
    render(
      <BranchBlocksEditor label="When conditions pass" variant="success" blocks={[callout]} onChange={onChange} />
    );
  }

  it('opens a block for editing when Enter lands on its edit button', () => {
    renderBranch();

    expect(pressEnter(screen.getByRole('button', { name: 'Edit block' }))).toBe(true);

    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
  });

  it('deletes a block when Enter lands on its delete button', () => {
    const onChange = jest.fn();
    renderBranch(onChange);

    expect(pressEnter(screen.getByRole('button', { name: 'Delete block' }))).toBe(true);

    expect(onChange).toHaveBeenCalledWith([]);
  });

  it.each([
    ['Enter', 'Enter'],
    ['Space', ' '],
  ])('still arms a keyboard drag when %s lands on the row itself', (code, key) => {
    renderBranch();
    const row = sortableRow(screen.getByRole('button', { name: 'Edit block' }));

    expect(fireEvent.keyDown(row, { key, code })).toBe(false);
  });
});
