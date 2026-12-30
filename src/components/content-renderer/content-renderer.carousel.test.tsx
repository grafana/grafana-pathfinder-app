import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import type { RawContent } from '../../types/content.types';
import type { JsonCarouselItem, JsonGuide } from '../../types/json-guide.types';
import { UNTRACKED_COMPLETION } from '../../test-utils/content-renderer-completion';
import { ContentRenderer } from './content-renderer';

const items: JsonCarouselItem[] = [
  { src: 'images/threshold.png', alt: 'Rule with a fixed threshold & delay', caption: 'Threshold rule' },
  { src: 'https://example.com/rate.png', alt: 'Rule based on rate of change', caption: '<b>Rate-of-change rule</b>' },
];

function renderGuide(carouselItems = items) {
  const guide: JsonGuide = {
    id: 'alerting-examples',
    title: 'Alerting examples',
    blocks: [{ type: 'carousel', items: carouselItems }],
  };
  const content: RawContent = {
    content: JSON.stringify(guide),
    type: 'interactive',
    url: 'https://example.com/guide/content.json',
    lastFetched: '2026-12-01T00:00:00.000Z',
    metadata: { title: guide.title },
    isNativeJson: true,
  };
  const onOuterKeyDown = jest.fn();
  render(
    <div onKeyDown={onOuterKeyDown}>
      <button type="button">Outside guide</button>
      <ContentRenderer content={content} completion={UNTRACKED_COMPLETION} />
    </div>
  );
  return { onOuterKeyDown };
}

function getCarousel() {
  return screen.getByRole('group', { name: 'Image carousel' });
}

describe('ContentRenderer carousel', () => {
  it('shows only the active image, resolves its source, and stops at both boundaries', () => {
    renderGuide();
    const carousel = within(getCarousel());
    const previous = carousel.getByRole('button', { name: 'Previous image' });
    const next = carousel.getByRole('button', { name: 'Next image' });
    const status = carousel.getByRole('status');

    expect(status).toHaveAttribute('aria-live', 'polite');
    expect(status).toHaveAttribute('aria-atomic', 'true');
    expect(status).toHaveTextContent('Image 1 of 2: Rule with a fixed threshold & delay');
    expect(carousel.getByText('1 of 2')).toBeVisible();
    expect(carousel.getByText('Threshold rule')).toBeVisible();
    expect(carousel.queryByText('<b>Rate-of-change rule</b>')).not.toBeInTheDocument();
    expect(carousel.getAllByRole('img')).toHaveLength(1);
    expect(previous).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(previous);
    expect(carousel.getByRole('img', { name: 'Rule with a fixed threshold & delay' })).toHaveAttribute(
      'src',
      'https://example.com/guide/images/threshold.png'
    );

    next.focus();
    fireEvent.click(next);
    expect(next).toHaveFocus();
    expect(next).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(next);
    expect(previous).not.toHaveAttribute('aria-disabled');
    expect(status).toHaveTextContent('Image 2 of 2: Rule based on rate of change');
    expect(carousel.getByText('2 of 2')).toBeVisible();
    expect(carousel.getByText('<b>Rate-of-change rule</b>')).toBeVisible();
    expect(carousel.queryByText('Threshold rule')).not.toBeInTheDocument();
    expect(carousel.getAllByRole('img')).toHaveLength(1);
    expect(carousel.getByRole('img', { name: 'Rule based on rate of change' })).toHaveAttribute(
      'src',
      'https://example.com/rate.png'
    );

    fireEvent.click(previous);
    expect(carousel.getByText('1 of 2')).toBeVisible();
  });

  it('handles unmodified arrows only from within the focused carousel and does not bubble those keys', () => {
    const { onOuterKeyDown } = renderGuide();
    const carousel = getCarousel();
    const outside = screen.getByRole('button', { name: 'Outside guide' });
    outside.focus();
    fireEvent.keyDown(outside, { key: 'ArrowRight' });
    expect(within(carousel).getByText('1 of 2')).toBeVisible();
    expect(onOuterKeyDown).toHaveBeenCalledTimes(1);
    onOuterKeyDown.mockClear();

    carousel.focus();
    expect(carousel).toHaveFocus();
    expect(fireEvent.keyDown(carousel, { key: 'ArrowRight' })).toBe(false);
    expect(within(carousel).getByText('2 of 2')).toBeVisible();
    fireEvent.keyDown(carousel, { key: 'ArrowRight' });
    expect(within(carousel).getByText('2 of 2')).toBeVisible();

    const trigger = within(carousel).getByRole('button', { name: /Enlarge image/ });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'ArrowLeft' });
    expect(trigger).toHaveFocus();
    expect(within(carousel).getByText('1 of 2')).toBeVisible();
    expect(onOuterKeyDown).not.toHaveBeenCalled();

    fireEvent.keyDown(trigger, { key: 'ArrowRight', altKey: true });
    expect(within(carousel).getByText('1 of 2')).toBeVisible();
    expect(onOuterKeyDown).toHaveBeenCalledTimes(1);
  });

  it('navigates in the lightbox and restores focus to the current image trigger', () => {
    // JSDOM does not implement the native dialog methods.
    Object.defineProperties(HTMLDialogElement.prototype, {
      showModal: {
        configurable: true,
        value(this: HTMLDialogElement) {
          this.open = true;
        },
      },
      close: {
        configurable: true,
        value(this: HTMLDialogElement) {
          this.open = false;
        },
      },
    });

    renderGuide();
    const carousel = within(getCarousel());
    fireEvent.click(carousel.getByRole('button', { name: 'Next image' }));
    const trigger = carousel.getByRole('button', { name: 'Enlarge image: Rule based on rate of change' });
    trigger.focus();
    fireEvent.click(trigger);

    const dialog = screen.getByRole('dialog', { name: 'Image preview' });
    const close = within(dialog).getByRole('button', { name: 'Close image' });
    expect(close).toHaveFocus();
    expect(within(dialog).getByRole('img', { name: 'Rule based on rate of change' })).toHaveAttribute(
      'src',
      'https://example.com/rate.png'
    );
    const preview = within(dialog);
    const next = preview.getByRole('button', { name: 'Next image' });
    expect(next).toHaveAttribute('aria-disabled', 'true');
    fireEvent.keyDown(close, { key: 'ArrowLeft' });
    expect(preview.getByRole('status')).toHaveTextContent('Image 1 of 2');
    expect(preview.getByText('Threshold rule')).toBeVisible();
    fireEvent.click(next);
    expect(preview.getByRole('status')).toHaveTextContent('Image 2 of 2');
    fireEvent.click(preview.getByRole('button', { name: 'Previous image' }));
    fireEvent.keyDown(close, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(carousel.getByText('1 of 2')).toBeVisible();
    expect(carousel.getByRole('button', { name: /Enlarge image: Rule with a fixed threshold/ })).toHaveFocus();
  });

  it('shows a single captioned image with only its lightbox trigger', () => {
    renderGuide(items.slice(0, 1));

    expect(screen.getByRole('img', { name: 'Rule with a fixed threshold & delay' })).toBeVisible();
    expect(screen.getByText('Threshold rule')).toBeVisible();
    expect(screen.getByRole('button', { name: /Enlarge image/ })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Previous image' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Next image' })).not.toBeInTheDocument();
    expect(screen.queryByText('1 of 1')).not.toBeInTheDocument();
  });
});
