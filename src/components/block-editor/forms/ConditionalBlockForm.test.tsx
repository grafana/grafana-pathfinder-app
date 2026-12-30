import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';

import type { JsonCarouselBlock, JsonConditionalBlock } from '../../../types/json-guide.types';
import { ConditionalBlockForm } from './ConditionalBlockForm';

const baseSectionBlock: JsonConditionalBlock = {
  type: 'conditional',
  conditions: ['has-prometheus'],
  display: 'section',
  whenTrue: [],
  whenFalse: [],
  whenTrueSectionConfig: {
    title: 'Configure Prometheus',
    requirements: ['has-prometheus'],
    objectives: ['prometheus-configured'],
  },
  whenFalseSectionConfig: {
    title: 'Install Prometheus',
    requirements: ['can-install'],
    objectives: ['prometheus-installed'],
  },
};

function renderForm(overrides: Partial<React.ComponentProps<typeof ConditionalBlockForm>> = {}) {
  const onSubmit = overrides.onSubmit ?? jest.fn();
  const onCancel = overrides.onCancel ?? jest.fn();
  render(
    <ConditionalBlockForm
      initialData={baseSectionBlock}
      onSubmit={onSubmit}
      onCancel={onCancel}
      isEditing
      {...overrides}
    />
  );
  return { onSubmit, onCancel };
}

it('edits a carousel in a conditional branch without submitting the parent form', () => {
  const carousel: JsonCarouselBlock = {
    type: 'carousel',
    id: 'example',
    items: [{ src: 'assets/example.png', alt: 'Example dashboard', caption: 'Old caption' }],
  };
  const initialData = { ...baseSectionBlock, whenFalse: [carousel] };
  const { onSubmit } = renderForm({ initialData });

  fireEvent.click(screen.getByRole('button', { name: 'Edit block' }));
  const imageFields = within(screen.getByRole('group', { name: 'Image 1' }));
  fireEvent.change(imageFields.getByRole('textbox', { name: /^Caption/ }), { target: { value: 'New caption' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(onSubmit).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: 'Update block' }));
  expect(onSubmit).toHaveBeenCalledWith({
    ...initialData,
    whenFalse: [{ ...carousel, items: [{ ...carousel.items[0], caption: 'New caption' }] }],
  });
});

describe('ConditionalBlockForm branch disclosures', () => {
  it('renders both branch configuration disclosures expanded by default with distinct ARIA associations', () => {
    renderForm();

    const passToggle = screen.getByRole('button', { name: '✓ When conditions pass' });
    const failToggle = screen.getByRole('button', { name: '✗ When conditions fail' });

    expect(passToggle).toHaveAttribute('aria-expanded', 'true');
    expect(failToggle).toHaveAttribute('aria-expanded', 'true');

    const passControls = passToggle.getAttribute('aria-controls');
    const failControls = failToggle.getAttribute('aria-controls');
    expect(passControls).toBeTruthy();
    expect(failControls).toBeTruthy();
    expect(passControls).not.toBe(failControls);

    const passLabel = passToggle.getAttribute('aria-labelledby');
    const failLabel = failToggle.getAttribute('aria-labelledby');
    expect(passLabel).toBeTruthy();
    expect(failLabel).toBeTruthy();
    expect(passLabel).not.toBe(failLabel);

    expect(document.getElementById(passControls!)).toBeInTheDocument();
    expect(document.getElementById(failControls!)).toBeInTheDocument();

    expect(screen.getByDisplayValue('Configure Prometheus')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Install Prometheus')).toBeInTheDocument();
  });

  it('toggles branches independently on pointer click and unmounts collapsed fields', () => {
    const { onSubmit } = renderForm();

    const passToggle = screen.getByRole('button', { name: '✓ When conditions pass' });
    const failToggle = screen.getByRole('button', { name: '✗ When conditions fail' });

    fireEvent.click(passToggle);

    expect(passToggle).toHaveAttribute('aria-expanded', 'false');
    expect(failToggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.queryByDisplayValue('Configure Prometheus')).not.toBeInTheDocument();
    expect(screen.getByDisplayValue('Install Prometheus')).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.click(passToggle);

    expect(passToggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByDisplayValue('Configure Prometheus')).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('uses native type="button" disclosures with no duplicate key handler or accidental submit', () => {
    const { onSubmit } = renderForm();

    const passToggle = screen.getByRole('button', { name: '✓ When conditions pass' });
    const failToggle = screen.getByRole('button', { name: '✗ When conditions fail' });

    expect(passToggle.tagName).toBe('BUTTON');
    expect(passToggle).toHaveAttribute('type', 'button');
    expect(failToggle.tagName).toBe('BUTTON');
    expect(failToggle).toHaveAttribute('type', 'button');

    // No custom onKeyDown handler should intercept Enter or Space before native button activation.
    const enterNotCanceled = fireEvent.keyDown(failToggle, { key: 'Enter' });
    const spaceNotCanceled = fireEvent.keyDown(failToggle, { key: ' ' });
    expect(enterNotCanceled).toBe(true);
    expect(spaceNotCanceled).toBe(true);
    expect(failToggle).toHaveAttribute('aria-expanded', 'true');
    expect(onSubmit).not.toHaveBeenCalled();

    // Clicking the label text inside the Collapse header also toggles once.
    fireEvent.click(screen.getByText('✗ When conditions fail'));
    expect(failToggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByDisplayValue('Install Prometheus')).not.toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('preserves edited values across collapse/reopen and submits unchanged block data', () => {
    const { onSubmit } = renderForm();

    const passTitleInput = screen.getByPlaceholderText('e.g., Configure Prometheus');
    fireEvent.change(passTitleInput, { target: { value: 'Updated Prometheus setup' } });

    const passToggle = screen.getByRole('button', { name: '✓ When conditions pass' });
    fireEvent.click(passToggle);
    expect(screen.queryByDisplayValue('Updated Prometheus setup')).not.toBeInTheDocument();

    fireEvent.click(passToggle);
    expect(screen.getByDisplayValue('Updated Prometheus setup')).toBeInTheDocument();

    // Collapse again before submit to verify unmounted fields are still submitted
    fireEvent.click(passToggle);
    fireEvent.click(screen.getByRole('button', { name: 'Update block' }));

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith({
      ...baseSectionBlock,
      whenTrueSectionConfig: {
        ...baseSectionBlock.whenTrueSectionConfig,
        title: 'Updated Prometheus setup',
      },
    });
  });

  it('hides disclosures in inline mode and preserves expansion state and values when switching back', () => {
    renderForm();

    const passToggle = screen.getByRole('button', { name: '✓ When conditions pass' });
    fireEvent.click(passToggle);
    expect(passToggle).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(screen.getByLabelText('Inline'));
    expect(screen.queryByRole('button', { name: '✓ When conditions pass' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '✗ When conditions fail' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByLabelText('Section'));
    expect(screen.getByRole('button', { name: '✓ When conditions pass' })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByRole('button', { name: '✗ When conditions fail' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByDisplayValue('Install Prometheus')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '✓ When conditions pass' }));
    expect(screen.getByDisplayValue('Configure Prometheus')).toBeInTheDocument();
  });
});
