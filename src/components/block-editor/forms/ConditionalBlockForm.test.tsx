import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { ConditionalBlockForm } from './ConditionalBlockForm';

jest.mock('./BranchBlocksEditor', () => ({ BranchBlocksEditor: () => null }));

it('saves comma-containing selectors and operators as authored', () => {
  const onSubmit = jest.fn();
  const conditions = ['exists:.first, .second', '!is-admin || on-page:/explore'];
  render(
    <ConditionalBlockForm
      initialData={{ type: 'conditional', conditions, whenTrue: [], whenFalse: [] }}
      isEditing
      onSubmit={onSubmit}
      onCancel={jest.fn()}
    />
  );
  fireEvent.click(screen.getByRole('button', { name: 'Update block' }));
  expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ conditions }));
});
