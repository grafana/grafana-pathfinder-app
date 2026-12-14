import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';

import { StepEditor } from './StepEditor';
import type { JsonStep } from '../types';
import { pressEnter, sortableRow, stubRowScrollIntoView } from '../../../test-utils/sortable-row-keyboard';

// `Combobox` from @grafana/ui measures option text on a <canvas> and renders a
// virtualized listbox, neither of which jsdom drives. A plain text input keeps
// the value round-trip these tests care about, including the custom
// "<attribute>:<value>" target states the real control accepts.
jest.mock('@grafana/ui', () => {
  const actual = jest.requireActual('@grafana/ui');
  return {
    ...actual,
    Combobox: ({
      value,
      onChange,
      placeholder,
    }: {
      value?: string;
      onChange: (option: { value: string } | null) => void;
      placeholder?: string;
    }) => (
      <input
        aria-label={placeholder ?? 'combobox'}
        value={value ?? ''}
        onChange={(e) => onChange({ value: e.target.value })}
      />
    ),
  };
});

function renderEditor(steps: JsonStep[], onChange: (steps: JsonStep[]) => void = jest.fn()) {
  render(<StepEditor steps={steps} onChange={onChange} showRecordMode={false} />);
}

function openFirstStepForEditing() {
  fireEvent.click(screen.getByRole('button', { name: 'Edit step' }));
}

function save() {
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
}

const targetStateField = () => screen.getByLabelText('Click unconditionally');

describe('StepEditor', () => {
  it('round-trips targetstate through an open-then-save with no other edit', () => {
    const onChange = jest.fn();
    renderEditor([{ action: 'highlight', reftarget: '#drawer', targetstate: 'true' }], onChange);

    openFirstStepForEditing();
    expect(targetStateField()).toHaveValue('true');
    save();

    expect(onChange).toHaveBeenCalledWith([
      expect.objectContaining({ action: 'highlight', reftarget: '#drawer', targetstate: 'true' }),
    ]);
  });

  it('reads the camelCase alias and writes back the canonical field', () => {
    const onChange = jest.fn();
    renderEditor([{ action: 'button', reftarget: 'Add', targetState: 'aria-expanded:true' }], onChange);

    openFirstStepForEditing();
    save();

    expect(onChange).toHaveBeenCalledWith([expect.objectContaining({ targetstate: 'aria-expanded:true' })]);
  });

  // The save used to rebuild the step from an enumerated field list, so any
  // field the form does not render was deleted on the author's behalf.
  it('preserves fields the form does not render', () => {
    const onChange = jest.fn();
    renderEditor([{ id: 'step-7', action: 'highlight', reftarget: '#drawer' }], onChange);

    openFirstStepForEditing();
    save();

    expect(onChange).toHaveBeenCalledWith([expect.objectContaining({ id: 'step-7' })]);
  });

  it('drops targetstate when the author clears it', () => {
    const onChange = jest.fn();
    renderEditor([{ action: 'highlight', reftarget: '#drawer', targetstate: 'true' }], onChange);

    openFirstStepForEditing();
    fireEvent.change(targetStateField(), { target: { value: '' } });
    save();

    expect(onChange).toHaveBeenCalledWith([expect.not.objectContaining({ targetstate: expect.anything() })]);
  });

  it('sets targetstate on a step that did not have one', () => {
    const onChange = jest.fn();
    renderEditor([{ action: 'button', reftarget: 'Add' }], onChange);

    openFirstStepForEditing();
    fireEvent.change(targetStateField(), { target: { value: 'false' } });
    save();

    expect(onChange).toHaveBeenCalledWith([expect.objectContaining({ targetstate: 'false' })]);
  });

  it('does not persist targetstate for actions that cannot toggle', () => {
    const onChange = jest.fn();
    renderEditor([{ action: 'formfill', reftarget: '#name', targetstate: 'true' }], onChange);

    openFirstStepForEditing();
    save();

    expect(onChange).toHaveBeenCalledWith([expect.not.objectContaining({ targetstate: expect.anything() })]);
  });

  it('duplicates a step in place with one change callback', () => {
    const onChange = jest.fn();
    const first: JsonStep = { action: 'button', reftarget: 'Add' };
    const second: JsonStep = { action: 'highlight', reftarget: '#drawer' };
    renderEditor([first, second], onChange);

    fireEvent.click(screen.getAllByRole('button', { name: 'Duplicate step' })[0]!);

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith([first, first, second]);
    expect(onChange.mock.calls[0][0][1]).not.toBe(first);
  });
});

describe('StepEditor step action keyboard activation', () => {
  stubRowScrollIntoView();

  it('opens a step for editing when Enter lands on its edit button', () => {
    renderEditor([{ action: 'highlight', reftarget: '#drawer' }]);

    expect(pressEnter(screen.getByRole('button', { name: 'Edit step' }))).toBe(true);

    expect(screen.getByRole('button', { name: 'Save changes' })).toBeInTheDocument();
  });

  it('duplicates a step when Enter lands on its duplicate button', () => {
    const onChange = jest.fn();
    const step: JsonStep = { action: 'button', reftarget: 'Add' };
    renderEditor([step], onChange);

    expect(pressEnter(screen.getByRole('button', { name: 'Duplicate step' }))).toBe(true);

    expect(onChange).toHaveBeenCalledWith([step, step]);
  });

  it('removes a step when Enter lands on its remove button', () => {
    const onChange = jest.fn();
    renderEditor([{ action: 'button', reftarget: 'Add' }], onChange);

    expect(pressEnter(screen.getByRole('button', { name: 'Remove step' }))).toBe(true);

    expect(onChange).toHaveBeenCalledWith([]);
  });

  it.each([
    ['Enter', 'Enter'],
    ['Space', ' '],
  ])('still arms a keyboard drag when %s lands on the row itself', (code, key) => {
    renderEditor([{ action: 'button', reftarget: 'Add' }]);
    const row = sortableRow(screen.getByRole('button', { name: 'Edit step' }));

    expect(fireEvent.keyDown(row, { key, code })).toBe(false);
  });
});
