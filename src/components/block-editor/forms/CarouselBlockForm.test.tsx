import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import type { JsonBlock, JsonCarouselBlock } from '../../../types/json-guide.types';
import { formatGuideJson, parseAndValidateGuide } from '../utils';
import { CarouselBlockForm } from './CarouselBlockForm';

const initial: JsonCarouselBlock = {
  type: 'carousel',
  id: 'dashboard-states',
  authorNote: 'Compare the two states',
  items: [
    { src: 'https://example.com/empty.png', alt: 'Empty dashboard', caption: 'Before' },
    { src: 'assets/populated.png', alt: 'Dashboard with a panel', caption: 'After' },
  ],
};

function imageFields(index: number) {
  return within(screen.getByRole('group', { name: `Image ${index}` }));
}

function fillImage(index: number, src: string, alt: string) {
  const fields = imageFields(index);
  fireEvent.change(fields.getByRole('textbox', { name: /^Image URL/ }), { target: { value: src } });
  fireEvent.change(fields.getByRole('textbox', { name: /^Alt text/ }), { target: { value: alt } });
}

it('keeps at least one image and requires a supported source and nonblank alt text', () => {
  const onSubmit = jest.fn();
  render(<CarouselBlockForm onSubmit={onSubmit} onCancel={jest.fn()} />);
  const submit = screen.getByRole('button', { name: 'Add block' });

  expect(imageFields(1).getByRole('button', { name: 'Remove image 1' })).toBeDisabled();
  expect(submit).toBeDisabled();

  fillImage(1, 'javascript:alert(1)', 'Description');
  expect(submit).toBeDisabled();
  expect(screen.getByText('Enter an HTTP or HTTPS URL, or a relative path')).toBeInTheDocument();

  fillImage(1, 'assets/screenshot.png', '  ');
  expect(submit).toBeDisabled();
  expect(screen.getByText('Alt text must not be blank')).toBeInTheDocument();
  expect(onSubmit).not.toHaveBeenCalled();

  fillImage(1, ' assets/screenshot.png ', 'Dashboard screenshot');
  fireEvent.click(submit);
  expect(onSubmit).toHaveBeenCalledWith({
    type: 'carousel',
    items: [{ src: 'assets/screenshot.png', alt: 'Dashboard screenshot' }],
  });
});

it('adds, removes, and reorders distinct images and reopens the saved order and text', () => {
  const onSubmit = jest.fn<void, [JsonBlock]>();
  const onCancel = jest.fn();
  const { unmount } = render(
    <CarouselBlockForm initialData={initial} onSubmit={onSubmit} onCancel={onCancel} isEditing />
  );
  fireEvent.click(screen.getByRole('button', { name: 'Add image' }));
  expect(screen.getByRole('button', { name: 'Update block' })).toBeDisabled();
  const third = { src: 'https://example.com/editing.png', alt: 'Dashboard in edit mode' };
  fillImage(3, third.src, third.alt);
  fireEvent.click(imageFields(3).getByRole('button', { name: 'Move image 3 up' }));
  fireEvent.click(imageFields(1).getByRole('button', { name: 'Remove image 1' }));
  fireEvent.click(screen.getByRole('button', { name: 'Update block' }));
  expect(onSubmit).toHaveBeenCalledWith({ ...initial, items: [third, initial.items[1]] });
  unmount();

  const saved = onSubmit.mock.calls[0]![0];
  const reopened = parseAndValidateGuide(formatGuideJson({ id: 'guide', title: 'Guide', blocks: [saved] }));
  expect(reopened.isValid).toBe(true);
  render(
    <CarouselBlockForm initialData={reopened.guide?.blocks[0]} onSubmit={onSubmit} onCancel={onCancel} isEditing />
  );
  expect(imageFields(1).getByRole('textbox', { name: /^Alt text/ })).toHaveValue(third.alt);
  expect(imageFields(1).getByRole('textbox', { name: /^Caption/ })).toHaveValue('');
  expect(imageFields(2).getByRole('textbox', { name: /^Caption/ })).toHaveValue('After');
});
