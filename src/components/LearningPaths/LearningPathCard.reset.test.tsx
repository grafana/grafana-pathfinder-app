import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { LearningPathCard } from './LearningPathCard';
import { testIds } from '../../constants/testIds';

const PATH = { id: 'done-path', title: 'Done path', description: 'A finished path', guides: ['one'], badgeId: '' };

function renderCompleted(tile: boolean) {
  const onReset = jest.fn();
  const onContinue = jest.fn();
  const onViewPath = jest.fn();
  const parentClick = jest.fn();
  render(
    <div onClick={parentClick}>
      <LearningPathCard
        tile={tile}
        path={PATH}
        guides={[{ id: 'one', title: 'First', completed: true, isCurrent: false }]}
        progress={100}
        completion={{ completed: 1, total: 1 }}
        isCompleted
        onContinue={onContinue}
        onReset={onReset}
        onViewPath={onViewPath}
      />
    </div>
  );
  return { onReset, onContinue, onViewPath, parentClick };
}

const restart = () => screen.getByTestId(testIds.learningPaths.resetButton(PATH.id));
const confirm = () => screen.getByTestId(testIds.learningPaths.confirmResetButton(PATH.id));
const cancel = () => screen.getByTestId(testIds.learningPaths.cancelResetButton(PATH.id));
const expandState = () =>
  screen.queryByTestId(testIds.learningPaths.expandButton(PATH.id))?.getAttribute('aria-expanded') ?? null;

describe.each([true, false])('LearningPathCard reset controls (tile=%s)', (tile) => {
  it('resets the path once after Restart then Confirm, and returns to Restart', () => {
    const handlers = renderCompleted(tile);
    const expandedBefore = expandState();

    fireEvent.click(restart());
    expect(handlers.onReset).not.toHaveBeenCalled();
    expect(screen.queryByTestId(testIds.learningPaths.resetButton(PATH.id))).not.toBeInTheDocument();

    fireEvent.click(confirm());
    expect(handlers.onReset).toHaveBeenCalledTimes(1);
    expect(handlers.onReset).toHaveBeenCalledWith(PATH.id);
    expect(restart()).toBeInTheDocument();
    expect(screen.queryByTestId(testIds.learningPaths.confirmResetButton(PATH.id))).not.toBeInTheDocument();

    expect(handlers.parentClick).not.toHaveBeenCalled();
    expect(handlers.onViewPath).not.toHaveBeenCalled();
    expect(handlers.onContinue).not.toHaveBeenCalled();
    expect(expandState()).toBe(expandedBefore);
  });

  it('does not reset after Restart then Cancel, and returns to Restart', () => {
    const handlers = renderCompleted(tile);
    const expandedBefore = expandState();

    fireEvent.click(restart());
    fireEvent.click(cancel());

    expect(handlers.onReset).not.toHaveBeenCalled();
    expect(restart()).toBeInTheDocument();
    expect(screen.queryByTestId(testIds.learningPaths.cancelResetButton(PATH.id))).not.toBeInTheDocument();

    expect(handlers.parentClick).not.toHaveBeenCalled();
    expect(handlers.onViewPath).not.toHaveBeenCalled();
    expect(handlers.onContinue).not.toHaveBeenCalled();
    expect(expandState()).toBe(expandedBefore);
  });

  it('renders the three controls as plain buttons that do not submit a form', () => {
    renderCompleted(tile);
    expect(restart()).toHaveAttribute('type', 'button');
    fireEvent.click(restart());
    expect(confirm()).toHaveAttribute('type', 'button');
    expect(cancel()).toHaveAttribute('type', 'button');
  });
});
