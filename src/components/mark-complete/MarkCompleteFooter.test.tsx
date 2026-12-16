import React from 'react';
import { render, screen, waitFor, act } from '@testing-library/react';

import { testIds } from '../../constants/testIds';
import { StorageEvents } from '../../lib/event-names';
import { MarkCompleteFooter } from './MarkCompleteFooter';

jest.mock('@grafana/i18n', () => ({
  t: (_key: string, fallback: string, vars?: Record<string, unknown>) =>
    vars ? fallback.replace(/\{\{(\w+)\}\}/g, (_m, name) => String(vars[name])) : fallback,
}));

const markStorage = { get: jest.fn() };
jest.mock('../../lib/user-storage', () => ({
  guideCompletionMarkStorage: { get: (...a: unknown[]) => markStorage.get(...a) },
}));

let ambientKey = 'guide-key';
jest.mock('../../global-state/content-key', () => ({
  getContentKey: () => ambientKey,
  sanitizeContentKey: (value: string) => value,
}));

let percentage = 25;
const progressListeners = new Set<() => void>();
function notifyProgress() {
  for (const listener of progressListeners) {
    listener();
  }
}
/** Every content key the footer has asked the store about, in order. */
const progressKeys: string[] = [];
const subscribedKeys: string[] = [];
jest.mock('../../global-state/completion-store', () => ({
  ...jest.requireActual('../../global-state/completion-store'),
  peekGuidePercentage: (contentKey: string) => {
    progressKeys.push(contentKey);
    return percentage;
  },
  subscribeProgress: (contentKey: string, listener: () => void) => {
    subscribedKeys.push(contentKey);
    progressListeners.add(listener);
    return () => progressListeners.delete(listener);
  },
}));

/**
 * Publishes the content key from a layout effect, as both production producers
 * do — so the key is ambient only *after* the footer beneath it has rendered.
 */
function Milestone({ url }: { url: string }) {
  React.useLayoutEffect(() => {
    ambientKey = url;
  }, [url]);
  return <MarkCompleteFooter contentUrl={url} />;
}

beforeEach(() => {
  jest.clearAllMocks();
  percentage = 25;
  progressListeners.clear();
  ambientKey = 'guide-key';
  progressKeys.length = 0;
  subscribedKeys.length = 0;
  markStorage.get.mockResolvedValue(null);
});

describe('MarkCompleteFooter', () => {
  it('renders no completion control for an incomplete guide', async () => {
    render(<MarkCompleteFooter />);
    await waitFor(() =>
      expect(screen.getByTestId(testIds.markComplete.footer)).toHaveAttribute('data-test-progress-state', 'ready')
    );
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByTestId(testIds.markComplete.completed)).not.toBeInTheDocument();
  });

  it('shows a mark written while the first storage read is pending', async () => {
    let finishInitialRead!: (mark: null) => void;
    markStorage.get.mockReturnValueOnce(
      new Promise((resolve) => {
        finishInitialRead = resolve;
      })
    );
    render(<MarkCompleteFooter />);
    markStorage.get.mockResolvedValue(true);
    await act(async () => notifyProgress());
    await act(async () => finishInitialRead(null));
    expect(screen.getByTestId(testIds.markComplete.completed)).toBeInTheDocument();
  });

  it('still shows Completed for a mark stored before the button was removed', async () => {
    markStorage.get.mockResolvedValue(true);
    render(<MarkCompleteFooter />);
    expect(await screen.findByRole('status')).toHaveTextContent('Completed');
  });

  it.each(['mark', 'percentage'] as const)(
    'reports hydrated %s completion, reset and unmount visibility',
    async (source) => {
      markStorage.get.mockResolvedValue(source === 'mark' ? true : null);
      percentage = source === 'percentage' ? 100 : 25;
      const onVisibility = jest.fn();
      const { unmount } = render(
        <MarkCompleteFooter
          renderCompleted={() => <div>Next steps</div>}
          onCompletionPanelVisibilityChange={onVisibility}
        />
      );
      await waitFor(() => expect(onVisibility).toHaveBeenLastCalledWith(true));
      expect(screen.getByText('Next steps')).toBeInTheDocument();

      markStorage.get.mockResolvedValue(null);
      percentage = 0;
      await act(async () => {
        window.dispatchEvent(
          new CustomEvent(StorageEvents.InteractiveProgressCleared, { detail: { contentKey: '*' } })
        );
      });
      expect(onVisibility).toHaveBeenLastCalledWith(false);
      expect(screen.queryByText('Next steps')).not.toBeInTheDocument();

      percentage = 100;
      await act(async () => notifyProgress());
      expect(onVisibility).toHaveBeenLastCalledWith(true);
      unmount();
      expect(onVisibility).toHaveBeenLastCalledWith(false);
    }
  );

  it('does not report a completion panel when only the plain completed state is rendered', async () => {
    markStorage.get.mockResolvedValue(true);
    const onVisibility = jest.fn();
    render(<MarkCompleteFooter onCompletionPanelVisibilityChange={onVisibility} />);
    await screen.findByRole('status');
    expect(onVisibility).toHaveBeenLastCalledWith(false);
    expect(onVisibility).not.toHaveBeenCalledWith(true);
  });

  it('removes the panel when completed progress is reset', async () => {
    percentage = 100;
    render(<MarkCompleteFooter renderCompleted={() => <div>Guide complete panel</div>} />);
    expect(await screen.findByText('Guide complete panel')).toBeInTheDocument();
    act(() => {
      percentage = 0;
      notifyProgress();
    });
    await waitFor(() => expect(screen.queryByText('Guide complete panel')).not.toBeInTheDocument());
  });

  it('ignores a reset that clears some other guide', async () => {
    markStorage.get.mockResolvedValue(true);
    render(<MarkCompleteFooter />);
    await screen.findByTestId(testIds.markComplete.completed);

    await act(async () => {
      window.dispatchEvent(
        new CustomEvent(StorageEvents.InteractiveProgressCleared, { detail: { contentKey: 'other-guide-key' } })
      );
    });

    expect(screen.getByTestId(testIds.markComplete.completed)).toBeInTheDocument();
  });

  it("never asks about the previous milestone's key when the guide changes", async () => {
    const { rerender } = render(<Milestone url="milestone-1" />);
    await waitFor(() =>
      expect(screen.getByTestId(testIds.markComplete.footer)).toHaveAttribute('data-test-progress-state', 'ready')
    );
    progressKeys.length = 0;
    subscribedKeys.length = 0;

    await act(async () => {
      rerender(<Milestone url="milestone-2" />);
    });

    // Resolving the key during render would latch `milestone-1` and paint its 100% on the fresh milestone.
    expect(progressKeys).not.toContain('milestone-1');
    expect(subscribedKeys).not.toContain('milestone-1');
    expect(progressKeys).toContain('milestone-2');
  });
});
