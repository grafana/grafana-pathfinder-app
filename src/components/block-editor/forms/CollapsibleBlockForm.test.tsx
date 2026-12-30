import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';

import { CollapsibleBlockForm } from './CollapsibleBlockForm';

jest.mock('@grafana/ui', () => {
  const actual = jest.requireActual('@grafana/ui');
  const React = jest.requireActual('react');
  type Option = { value: string; label: string };

  return {
    ...actual,
    Combobox: ({
      options,
      value,
      onChange,
    }: {
      options: Option[];
      value: string;
      onChange: (option: Option) => void;
    }) =>
      React.createElement(
        'select',
        {
          'aria-label': 'Block type',
          value,
          onChange: (event: import('react').ChangeEvent<HTMLSelectElement>) => {
            const option = options.find((candidate) => candidate.value === event.currentTarget.value);
            if (option) {
              onChange(option);
            }
          },
        },
        options.map((option) => React.createElement('option', { key: option.value, value: option.value }, option.label))
      ),
  };
});

describe('CollapsibleBlockForm', () => {
  it('adds a divider to the collapsible content', () => {
    const onSubmit = jest.fn();
    render(<CollapsibleBlockForm onSubmit={onSubmit} onCancel={jest.fn()} />);

    fireEvent.click(screen.getAllByRole('button', { name: 'Add block' })[0]!);
    fireEvent.change(screen.getByRole('combobox', { name: 'Block type' }), { target: { value: 'divider' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Add block' })[0]!);
    fireEvent.click(screen.getByTestId('block-editor-submit-button'));

    expect(onSubmit).toHaveBeenCalledWith({
      type: 'collapsible',
      blocks: [{ type: 'divider' }],
    });
  });

  it('adds an image carousel without submitting the collapsible prematurely', () => {
    const onSubmit = jest.fn();
    render(<CollapsibleBlockForm onSubmit={onSubmit} onCancel={jest.fn()} />);
    fireEvent.click(screen.getAllByRole('button', { name: 'Add block' })[0]!);
    fireEvent.change(screen.getByRole('combobox', { name: 'Block type' }), { target: { value: 'carousel' } });

    const item = { src: 'assets/example.png', alt: 'Example dashboard' };
    const imageFields = within(screen.getByRole('group', { name: 'Image 1' }));
    fireEvent.change(imageFields.getByRole('textbox', { name: /^Image URL/ }), { target: { value: item.src } });
    const altInput = imageFields.getByRole('textbox', { name: /^Alt text/ });
    fireEvent.change(altInput, { target: { value: item.alt } });
    expect(fireEvent.keyDown(altInput, { key: 'Enter' })).toBe(false);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText('1 image')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('block-editor-submit-button'));
    expect(onSubmit).toHaveBeenCalledWith({
      type: 'collapsible',
      blocks: [{ type: 'carousel', items: [item] }],
    });
  });
});
