import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { DndContext, KeyboardSensor, useSensor, useSensors } from '@dnd-kit/core';
import { SortableContext, sortableKeyboardCoordinates } from '@dnd-kit/sortable';

import { BlockItem } from './BlockItem';
import { NestedBlockItem } from './NestedBlockItem';
import { SortableBlock } from './dnd-helpers';
import type { EditorBlock, JsonBlock } from './types';
import { pressEnter, sortableRow, stubRowScrollIntoView } from '../../test-utils/sortable-row-keyboard';

const nestedBlock: JsonBlock = { type: 'markdown', content: 'Hello' };
const block: EditorBlock = { id: 'block-1', block: nestedBlock };

function SortableHost({ children }: { children: React.ReactNode }) {
  const sensors = useSensors(useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));
  return (
    <DndContext sensors={sensors}>
      <SortableContext items={[block.id]}>
        <SortableBlock id={block.id} data={{ type: 'root', blockType: 'markdown', index: 0 }} disabled={false}>
          {children}
        </SortableBlock>
      </SortableContext>
    </DndContext>
  );
}

describe('BlockItem block action keyboard activation', () => {
  stubRowScrollIntoView();

  function renderBlock(handlers: { onEdit?: () => void; onDuplicate?: () => void } = {}) {
    render(
      <SortableHost>
        <BlockItem
          block={block}
          index={0}
          totalBlocks={1}
          onEdit={handlers.onEdit ?? jest.fn()}
          onDelete={jest.fn()}
          onDuplicate={handlers.onDuplicate ?? jest.fn()}
        />
      </SortableHost>
    );
  }

  it('edits a block when Enter lands on its edit button', () => {
    const onEdit = jest.fn();
    renderBlock({ onEdit });

    expect(pressEnter(screen.getByRole('button', { name: 'Edit block' }))).toBe(true);

    expect(onEdit).toHaveBeenCalledTimes(1);
  });

  it('duplicates a block when Enter lands on its duplicate button', () => {
    const onDuplicate = jest.fn();
    renderBlock({ onDuplicate });

    expect(pressEnter(screen.getByRole('button', { name: 'Duplicate block' }))).toBe(true);

    expect(onDuplicate).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['Enter', 'Enter'],
    ['Space', ' '],
  ])('still arms a keyboard drag when %s lands on the row itself', (code, key) => {
    renderBlock();
    const row = sortableRow(screen.getByRole('button', { name: 'Edit block' }));

    expect(fireEvent.keyDown(row, { key, code })).toBe(false);
  });
});

describe('NestedBlockItem block action keyboard activation', () => {
  stubRowScrollIntoView();

  function renderNested(handlers: { onEdit?: () => void; onDuplicate?: () => void } = {}) {
    render(
      <SortableHost>
        <NestedBlockItem
          block={nestedBlock}
          index={0}
          onEdit={handlers.onEdit ?? jest.fn()}
          onDelete={jest.fn()}
          onDuplicate={handlers.onDuplicate ?? jest.fn()}
        />
      </SortableHost>
    );
  }

  it('edits a nested block when Enter lands on its edit button', () => {
    const onEdit = jest.fn();
    renderNested({ onEdit });

    expect(pressEnter(screen.getByRole('button', { name: 'Edit block' }))).toBe(true);

    expect(onEdit).toHaveBeenCalledTimes(1);
  });

  it('duplicates a nested block when Enter lands on its duplicate button', () => {
    const onDuplicate = jest.fn();
    renderNested({ onDuplicate });

    expect(pressEnter(screen.getByRole('button', { name: 'Duplicate block' }))).toBe(true);

    expect(onDuplicate).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['Enter', 'Enter'],
    ['Space', ' '],
  ])('still arms a keyboard drag when %s lands on the row itself', (code, key) => {
    renderNested();
    const row = sortableRow(screen.getByRole('button', { name: 'Edit block' }));

    expect(fireEvent.keyDown(row, { key, code })).toBe(false);
  });
});
