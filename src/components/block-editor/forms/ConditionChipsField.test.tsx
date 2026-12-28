/**
 * Tests for the chip-list editor for requirements / objectives.
 *
 * Focus: the picker's contract with its parent — render existing chips,
 * add new ones via the inline panel, remove via the chip's × button,
 * round-trip through raw mode without data loss, and persist the user's
 * raw-vs-chip preference in localStorage.
 */

import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { ChoiceInputsProvider } from './ChoiceInputsContext';
import { ConditionChipsField } from './ConditionChipsField';
import { StorageKeys } from '../../../lib/storage-keys';

// `Combobox` from @grafana/ui uses a virtualized listbox that's awkward to
// drive from RTL fireEvent. Replace it with a plain <select> for the
// purposes of these tests — we only need to assert the parent's behaviour
// when an option is picked.
jest.mock('@grafana/ui', () => {
  const actual = jest.requireActual('@grafana/ui');
  return {
    ...actual,
    Combobox: ({
      options,
      value,
      onChange,
      placeholder,
      'data-testid': dataTestId,
    }: {
      options: Array<{ value: string; label?: string }>;
      value?: string;
      onChange: (option: { value: string } | null) => void;
      placeholder?: string;
      'data-testid'?: string;
    }) => (
      <select
        data-testid={dataTestId}
        aria-label={placeholder ?? 'Select an option'}
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value ? { value: e.target.value } : null)}
      >
        <option value="" disabled>
          {placeholder ?? 'Select…'}
        </option>
        {options.map((opt) => (
          <option key={opt.value} value={opt.value}>
            {opt.label ?? opt.value}
          </option>
        ))}
      </select>
    ),
  };
});

jest.mock(
  '@grafana/plugin-compat/datasources',
  () => require('../../../test-utils/datasource-list').pluginCompatDatasourcesStub
);

beforeEach(() => {
  window.localStorage.clear();
});

describe('ConditionChipsField — chip rendering', () => {
  it('renders one chip per token in the comma-separated value', () => {
    render(
      <ConditionChipsField
        value="exists-reftarget, on-page:/explore"
        onChange={jest.fn()}
        mode="requirements"
        testId="rf"
      />
    );
    expect(screen.getByText('exists-reftarget')).toBeInTheDocument();
    expect(screen.getByText('on-page:/explore')).toBeInTheDocument();
  });

  it('removing a chip emits the new comma-separated value without that token', () => {
    const onChange = jest.fn();
    render(
      <ConditionChipsField
        value="exists-reftarget, on-page:/explore, is-admin"
        onChange={onChange}
        mode="requirements"
      />
    );
    fireEvent.click(screen.getByLabelText('Remove on-page:/explore'));
    expect(onChange).toHaveBeenCalledWith('exists-reftarget, is-admin');
  });

  it('shows a placeholder hint when there are no tokens', () => {
    render(<ConditionChipsField value="" onChange={jest.fn()} mode="requirements" />);
    expect(screen.getByText(/exists-reftarget/i)).toBeInTheDocument();
  });
});

describe('ConditionChipsField — adding a chip', () => {
  it.each(['requirements', 'objectives', 'conditions', 'verify'] as const)(
    'scopes workflow choices in %s mode',
    (mode) => {
      render(
        mode === 'conditions' ? (
          <ConditionChipsField value={[]} onChange={jest.fn()} mode={mode} />
        ) : (
          <ConditionChipsField value="" onChange={jest.fn()} mode={mode} />
        )
      );
      fireEvent.click(screen.getByRole('button', { name: 'Add condition' }));
      expect(screen.queryByRole('option', { name: 'workflow-ready:' })).not.toBeInTheDocument();
      expect(!!screen.queryByRole('option', { name: 'Cloud token created' })).toBe(mode !== 'requirements');
    }
  );

  it('adds the Cloud token objective without an argument and preserves it in raw mode', () => {
    const onChange = jest.fn();
    const { rerender } = render(
      <ConditionChipsField
        value="on-page:/a/grafana-collector-app/alloy"
        onChange={onChange}
        mode="objectives"
        testId="rf"
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Add condition' }));
    expect(screen.getByRole('option', { name: 'Cloud token created' })).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('rf-add-type'), {
      target: { value: 'workflow-ready:cloud-access-policy-token' },
    });
    expect(screen.queryByTestId('rf-add-arg')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));

    const value = 'on-page:/a/grafana-collector-app/alloy, workflow-ready:cloud-access-policy-token';
    expect(onChange).toHaveBeenCalledWith(value);
    rerender(<ConditionChipsField value={value} onChange={onChange} mode="objectives" testId="rf" />);
    fireEvent.click(screen.getByRole('button', { name: 'View raw' }));
    expect(screen.getByRole('textbox')).toHaveValue(value);
    const edited = 'workflow-ready:cloud-access-policy-token';
    fireEvent.change(screen.getByRole('textbox'), { target: { value: edited } });
    expect(onChange).toHaveBeenLastCalledWith(edited);
    rerender(<ConditionChipsField value={edited} onChange={onChange} mode="objectives" testId="rf" />);
    fireEvent.click(screen.getByRole('button', { name: 'Use chip editor' }));
    expect(screen.getByLabelText(`Remove ${edited}`)).toBeInTheDocument();
    expect(screen.queryByLabelText('Remove on-page:/a/grafana-collector-app/alloy')).not.toBeInTheDocument();
  });

  it('adds a fixed requirement directly when picked', () => {
    const onChange = jest.fn();
    render(<ConditionChipsField value="" onChange={onChange} mode="requirements" testId="rf" />);

    fireEvent.click(screen.getByRole('button', { name: /Add condition/i }));
    fireEvent.change(screen.getByTestId('rf-add-type'), { target: { value: 'exists-reftarget' } });
    fireEvent.click(screen.getByRole('button', { name: /^Add$/i }));

    expect(onChange).toHaveBeenCalledWith('exists-reftarget');
  });

  it('keeps the Add button disabled until a parameterized prefix has a value', () => {
    const onChange = jest.fn();
    render(<ConditionChipsField value="" onChange={onChange} mode="requirements" testId="rf" />);

    fireEvent.click(screen.getByRole('button', { name: /Add condition/i }));
    fireEvent.change(screen.getByTestId('rf-add-type'), { target: { value: 'has-permission:' } });

    const addButton = screen.getByRole('button', { name: /^Add$/i });
    expect(addButton).toBeDisabled();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('joins the prefix and value into a complete token on add', () => {
    const onChange = jest.fn();
    render(<ConditionChipsField value="exists-reftarget" onChange={onChange} mode="requirements" testId="rf" />);

    fireEvent.click(screen.getByRole('button', { name: /Add condition/i }));
    fireEvent.change(screen.getByTestId('rf-add-type'), { target: { value: 'has-permission:' } });
    const argInput = screen.getByTestId('rf-add-arg');
    fireEvent.change(argInput, { target: { value: 'dashboards:write' } });
    fireEvent.click(screen.getByRole('button', { name: /^Add$/i }));

    expect(onChange).toHaveBeenCalledWith('exists-reftarget, has-permission:dashboards:write');
  });

  it('cancel discards the in-progress entry without calling onChange', () => {
    const onChange = jest.fn();
    render(<ConditionChipsField value="" onChange={onChange} mode="requirements" testId="rf" />);

    fireEvent.click(screen.getByRole('button', { name: /Add condition/i }));
    fireEvent.change(screen.getByTestId('rf-add-type'), { target: { value: 'is-admin' } });
    fireEvent.click(screen.getByRole('button', { name: /Cancel/i }));

    expect(onChange).not.toHaveBeenCalled();
    expect(screen.queryByTestId('rf-add-type')).not.toBeInTheDocument();
  });

  it('does not duplicate a token that is already present', () => {
    const onChange = jest.fn();
    render(<ConditionChipsField value="is-admin" onChange={onChange} mode="requirements" testId="rf" />);

    fireEvent.click(screen.getByRole('button', { name: /Add condition/i }));
    fireEvent.change(screen.getByTestId('rf-add-type'), { target: { value: 'is-admin' } });
    fireEvent.click(screen.getByRole('button', { name: /^Add$/i }));

    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('ConditionChipsField — checkbox option conditions', () => {
  function renderChoices(onChange = jest.fn()) {
    render(
      <ChoiceInputsProvider
        blocks={[
          {
            type: 'input',
            inputType: 'checkbox-group',
            prompt: 'Which integrations?',
            variableName: 'integrations',
            choices: [
              { id: 'slack-stable', text: 'Slack' },
              { id: 'teams-stable', text: 'Teams' },
            ],
          },
          {
            type: 'input',
            inputType: 'checkbox-group',
            prompt: 'Which environments?',
            variableName: 'environments',
            choices: [{ id: 'production', text: 'Production' }],
          },
        ]}
      >
        <ConditionChipsField value="" onChange={onChange} mode="requirements" testId="rf" />
      </ChoiceInputsProvider>
    );
    return onChange;
  }

  it('offers the checkbox condition inside Add condition, not as a standalone section', () => {
    const onChange = renderChoices();
    expect(screen.queryByText('Question')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add condition' }));
    fireEvent.change(screen.getByTestId('rf-add-type'), { target: { value: 'checkbox-option-selected' } });
    const add = screen.getByRole('button', { name: 'Add' });
    expect(add).toBeDisabled();
    fireEvent.change(screen.getByTestId('rf-add-arg-question'), { target: { value: 'integrations' } });
    expect(add).toBeDisabled();
    fireEvent.change(screen.getByTestId('rf-add-arg-option'), { target: { value: 'slack-stable' } });
    expect(add).toBeEnabled();
    fireEvent.click(add);
    expect(onChange).toHaveBeenCalledWith('var-integrations:includes:slack-stable');
    expect(screen.queryByText('Question')).not.toBeInTheDocument();
  });

  it('clears the selected option when the question changes and cancels without adding a chip', () => {
    const onChange = renderChoices();
    fireEvent.click(screen.getByRole('button', { name: 'Add condition' }));
    fireEvent.change(screen.getByTestId('rf-add-type'), { target: { value: 'checkbox-option-selected' } });
    fireEvent.change(screen.getByTestId('rf-add-arg-question'), { target: { value: 'integrations' } });
    fireEvent.change(screen.getByTestId('rf-add-arg-option'), { target: { value: 'teams-stable' } });
    fireEvent.change(screen.getByTestId('rf-add-arg-question'), { target: { value: 'environments' } });
    expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled();
    expect(screen.getByTestId('rf-add-arg-option')).toHaveValue('');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('ConditionChipsField — raw mode toggle', () => {
  it('shows a raw <Input> when toggled into raw mode', () => {
    render(
      <ConditionChipsField
        value="exists-reftarget, on-page:/explore"
        onChange={jest.fn()}
        mode="requirements"
        testId="rf"
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /View raw/i }));
    const input = screen.getByDisplayValue('exists-reftarget, on-page:/explore') as HTMLInputElement;
    expect(input).toBeInTheDocument();
    expect(input.tagName).toBe('INPUT');
  });

  it('round-trips chip ↔ raw without altering the value', () => {
    const TestHarness = () => {
      const [value, setValue] = React.useState('exists-reftarget, on-page:/explore, is-admin');
      return <ConditionChipsField value={value} onChange={setValue} mode="requirements" />;
    };
    render(<TestHarness />);

    fireEvent.click(screen.getByRole('button', { name: /View raw/i }));
    expect(screen.getByDisplayValue('exists-reftarget, on-page:/explore, is-admin')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Use chip editor/i }));
    expect(screen.getByText('exists-reftarget')).toBeInTheDocument();
    expect(screen.getByText('on-page:/explore')).toBeInTheDocument();
    expect(screen.getByText('is-admin')).toBeInTheDocument();
  });

  it('persists the raw-mode preference to localStorage', () => {
    render(<ConditionChipsField value="" onChange={jest.fn()} mode="requirements" />);

    expect(window.localStorage.getItem(StorageKeys.BLOCK_EDITOR_CONDITION_RAW_MODE)).toBe(null);
    fireEvent.click(screen.getByRole('button', { name: /View raw/i }));
    expect(window.localStorage.getItem(StorageKeys.BLOCK_EDITOR_CONDITION_RAW_MODE)).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: /Use chip editor/i }));
    expect(window.localStorage.getItem(StorageKeys.BLOCK_EDITOR_CONDITION_RAW_MODE)).toBe('false');
  });

  it('initializes raw mode from a previously stored preference', () => {
    window.localStorage.setItem(StorageKeys.BLOCK_EDITOR_CONDITION_RAW_MODE, 'true');
    render(<ConditionChipsField value="exists-reftarget" onChange={jest.fn()} mode="requirements" />);
    expect(screen.getByDisplayValue('exists-reftarget')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Use chip editor/i })).toBeInTheDocument();
  });
});

describe('ConditionChipsField — auto-recoverable presentation', () => {
  it('renders chips for each token, including auto-recoverable ones', () => {
    render(
      <ConditionChipsField
        value="exists-reftarget, is-admin, on-page:/explore"
        onChange={jest.fn()}
        mode="requirements"
      />
    );
    expect(screen.getByLabelText('Remove exists-reftarget')).toBeInTheDocument();
    expect(screen.getByLabelText('Remove on-page:/explore')).toBeInTheDocument();
    expect(screen.getByLabelText('Remove is-admin')).toBeInTheDocument();
  });
});

it('keeps a selector list together across raw editing and chip removal', () => {
  const onChange = jest.fn();
  const value = ['exists:.one, .two', '!is-admin'];
  render(<ConditionChipsField value={value} mode="conditions" onChange={onChange} />);
  fireEvent.click(screen.getByRole('button', { name: 'View raw' }));
  expect(screen.getByLabelText('Condition 1')).toHaveValue(value[0]);
  fireEvent.click(screen.getByRole('button', { name: 'Use chip editor' }));
  fireEvent.click(screen.getByLabelText('Remove !is-admin'));
  expect(onChange).toHaveBeenCalledWith(['exists:.one, .two']);
});
