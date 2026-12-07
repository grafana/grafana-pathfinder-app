import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { PoorSelectorReviewModal } from './PoorSelectorReviewModal';
import { testIds } from '../../constants/testIds';

const step = { action: 'button', selector: 'button:nth-of-type(3)', description: 'Click the third button' };

function renderModal() {
  const onKeep = jest.fn();
  const onDrop = jest.fn();
  render(<PoorSelectorReviewModal step={step} position={1} total={2} onKeep={onKeep} onDrop={onDrop} />);
  return { onKeep, onDrop };
}

describe('PoorSelectorReviewModal', () => {
  it('shows the step, its selector and where it sits among the flagged steps', () => {
    renderModal();

    expect(screen.getByText('Weak selector (1 of 2)')).toBeInTheDocument();
    expect(screen.getByText('Click the third button')).toBeInTheDocument();
    expect(screen.getByText('button:nth-of-type(3)')).toBeInTheDocument();
  });

  it('keeps the step on Keep step', () => {
    const { onKeep, onDrop } = renderModal();

    fireEvent.click(screen.getByTestId(testIds.blockEditor.poorSelectorKeep));

    expect(onKeep).toHaveBeenCalledTimes(1);
    expect(onDrop).not.toHaveBeenCalled();
  });

  it('drops the step on Drop step', () => {
    const { onKeep, onDrop } = renderModal();

    fireEvent.click(screen.getByTestId(testIds.blockEditor.poorSelectorDrop));

    expect(onDrop).toHaveBeenCalledTimes(1);
    expect(onKeep).not.toHaveBeenCalled();
  });
});
