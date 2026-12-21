import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { DndContext, KeyboardSensor, useSensor, useSensors } from '@dnd-kit/core';
import { SortableContext, sortableKeyboardCoordinates } from '@dnd-kit/sortable';

import { BlockItem } from './BlockItem';
import { NestedBlockItem } from './NestedBlockItem';
import { SortableBlock } from './dnd-helpers';
import type { EditorBlock, JsonBlock } from './types';
import { pressEnter, pressSpace, sortableRow, stubRowScrollIntoView } from '../../test-utils/sortable-row-keyboard';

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

describe('BlockItem block action keyboard activation', () => {
  stubRowScrollIntoView();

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

describe('BlockItem collapse toggle keyboard activation', () => {
  stubRowScrollIntoView();

  function renderCollapsible(handlers: { onToggleCollapse?: () => void; isCollapsed?: boolean } = {}) {
    render(
      <SortableHost>
        <BlockItem
          block={block}
          index={0}
          totalBlocks={1}
          onEdit={jest.fn()}
          onDelete={jest.fn()}
          onDuplicate={jest.fn()}
          isCollapsible
          isCollapsed={handlers.isCollapsed ?? false}
          onToggleCollapse={handlers.onToggleCollapse ?? jest.fn()}
          childCount={2}
        />
      </SortableHost>
    );
  }

  it.each([
    ['Enter', pressEnter],
    ['Space', pressSpace],
  ])('collapses a block when %s lands on its collapse toggle', (_name, press) => {
    const onToggleCollapse = jest.fn();
    renderCollapsible({ onToggleCollapse });

    expect(press(screen.getByRole('button', { name: 'Collapse' }))).toBe(true);

    expect(onToggleCollapse).toHaveBeenCalledTimes(1);
  });

  it('expands a collapsed block when Enter lands on its toggle', () => {
    const onToggleCollapse = jest.fn();
    renderCollapsible({ onToggleCollapse, isCollapsed: true });

    expect(pressEnter(screen.getByRole('button', { name: /^Expand/ }))).toBe(true);

    expect(onToggleCollapse).toHaveBeenCalledTimes(1);
  });

  it('keeps the drag keys on the toggle away from document listeners', () => {
    renderCollapsible();

    const seen: string[] = [];
    const listener = (event: KeyboardEvent) => seen.push(event.key);
    document.addEventListener('keydown', listener);
    try {
      const toggle = screen.getByRole('button', { name: 'Collapse' });
      fireEvent.keyDown(toggle, { key: 'Enter', code: 'Enter' });
      fireEvent.keyDown(toggle, { key: ' ', code: 'Space' });
    } finally {
      document.removeEventListener('keydown', listener);
    }

    expect(seen).toEqual([]);
  });

  it('still arms a keyboard drag when Enter lands on the row itself', () => {
    renderCollapsible();
    const row = sortableRow(screen.getByRole('button', { name: 'Collapse' }));

    expect(fireEvent.keyDown(row, { key: 'Enter', code: 'Enter' })).toBe(false);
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

describe('row action keydown narrowing', () => {
  stubRowScrollIntoView();

  function keysReachingDocument(fire: (button: HTMLElement) => void): string[] {
    const seen: string[] = [];
    const listener = (event: KeyboardEvent) => seen.push(event.key);
    document.addEventListener('keydown', listener);
    try {
      fire(screen.getByRole('button', { name: 'Edit block' }));
    } finally {
      document.removeEventListener('keydown', listener);
    }
    return seen;
  }

  it('lets shortcut keys through to document listeners', () => {
    renderBlock();

    const seen = keysReachingDocument((button) => {
      fireEvent.keyDown(button, { key: 'w', code: 'KeyW', ctrlKey: true });
      fireEvent.keyDown(button, { key: 'ArrowRight', code: 'ArrowRight', altKey: true });
    });

    expect(seen).toEqual(['w', 'ArrowRight']);
  });

  it('keeps the drag keys away from document listeners', () => {
    renderBlock();

    const seen = keysReachingDocument((button) => {
      fireEvent.keyDown(button, { key: 'Enter', code: 'Enter' });
      fireEvent.keyDown(button, { key: ' ', code: 'Space' });
    });

    expect(seen).toEqual([]);
  });

  it('duplicates a block when Space lands on its duplicate button', () => {
    const onDuplicate = jest.fn();
    renderBlock({ onDuplicate });

    expect(pressSpace(screen.getByRole('button', { name: 'Duplicate block' }))).toBe(true);

    expect(onDuplicate).toHaveBeenCalledTimes(1);
  });
});
