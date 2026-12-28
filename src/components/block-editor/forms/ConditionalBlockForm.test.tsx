import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { ConditionalBlockForm } from './ConditionalBlockForm';

jest.mock('./BranchBlocksEditor', () => ({ BranchBlocksEditor: () => null }));

it.each(['exists:.first, .second', 'coda-exit-zero:test -f /a ||\ntest -f /b'])(
  'saves %s as one condition',
  (expression) => {
    const onSubmit = jest.fn();
    const conditions = [expression, '!is-admin || on-page:/explore'];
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
  }
);

it('edits a neighboring condition without splitting a multiline command', () => {
  const command = 'coda-exit-zero:test -f /a ||\ntest -f /b';
  const onSubmit = jest.fn();
  render(
    <ConditionalBlockForm
      initialData={{ type: 'conditional', conditions: [command, 'is-admin'], whenTrue: [], whenFalse: [] }}
      isEditing
      onSubmit={onSubmit}
      onCancel={jest.fn()}
    />
  );
  fireEvent.click(screen.getByRole('button', { name: 'View raw' }));
  fireEvent.change(screen.getByLabelText('Condition 2'), { target: { value: 'exists:.one, .two' } });
  fireEvent.click(screen.getByRole('button', { name: 'Update block' }));
  expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ conditions: [command, 'exists:.one, .two'] }));
});
