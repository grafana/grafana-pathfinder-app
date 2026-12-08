import { renderHook, act } from '@testing-library/react';
import { RECORDING_REVIEW_STORAGE_KEY } from '../constants';
import { useRecordingState } from './useRecordingState';
import { useRecordingActions, type RecordingActionsDependencies } from './useRecordingActions';
import { reportRecording } from '../block-editor-analytics';

jest.mock('../block-editor-analytics', () => ({ reportRecording: jest.fn() }));

// Create mock dependencies
const createMockDeps = (
  stateOverride?: Partial<ReturnType<typeof useRecordingState>>
): RecordingActionsDependencies => {
  // Create a real recording state and let it be overridden
  const baseState = {
    recordingIntoSection: null as string | null,
    recordingIntoConditionalBranch: null as { conditionalId: string; branch: 'whenTrue' | 'whenFalse' } | null,
    recordingStartUrl: null as string | null,
    isRecording: false,
    setRecordingIntoSection: jest.fn(),
    setRecordingIntoConditionalBranch: jest.fn(),
    setRecordingStartUrl: jest.fn(),
    reset: jest.fn(),
    restore: jest.fn(),
    ...stateOverride,
  };

  return {
    state: baseState,
    actionRecorder: {
      recordedSteps: [],
      startRecording: jest.fn(),
      stopRecording: jest.fn(),
      clearRecording: jest.fn(),
      setRecordedSteps: jest.fn(),
    },
    editor: {
      addBlock: jest.fn().mockReturnValue('new-block-id'),
      addBlockToSection: jest.fn(),
      addBlockToConditionalBranch: jest.fn(),
    },
    onClear: jest.fn(),
  };
};

describe('useRecordingActions', () => {
  beforeEach(() => {
    jest.mocked(reportRecording).mockClear();
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe('toggleSectionRecording', () => {
    it('starts section recording when not already recording', () => {
      const deps = createMockDeps();
      const { result } = renderHook(() => useRecordingActions(deps));

      act(() => {
        result.current.toggleSectionRecording('section-1');
      });

      expect(deps.actionRecorder.clearRecording).toHaveBeenCalled();
      expect(deps.actionRecorder.startRecording).toHaveBeenCalled();
      expect(deps.state.setRecordingIntoSection).toHaveBeenCalledWith('section-1');
      expect(deps.state.setRecordingIntoConditionalBranch).toHaveBeenCalledWith(null);
    });

    it('stops section recording when already recording same section', () => {
      const deps = createMockDeps({ recordingIntoSection: 'section-1' });
      const { result } = renderHook(() => useRecordingActions(deps));

      act(() => {
        result.current.toggleSectionRecording('section-1');
      });

      expect(deps.actionRecorder.stopRecording).toHaveBeenCalled();
      expect(deps.state.setRecordingIntoSection).toHaveBeenCalledWith(null);
      expect(deps.onClear).toHaveBeenCalled();
    });

    it('switches to different section when recording another section', () => {
      const deps = createMockDeps({ recordingIntoSection: 'section-1' });
      const { result } = renderHook(() => useRecordingActions(deps));

      act(() => {
        result.current.toggleSectionRecording('section-2');
      });

      // Should start recording into new section (not stop old one via toggle)
      expect(deps.actionRecorder.startRecording).toHaveBeenCalled();
      expect(deps.state.setRecordingIntoSection).toHaveBeenCalledWith('section-2');
    });
  });

  describe('toggleConditionalRecording', () => {
    it('starts conditional recording when not already recording', () => {
      const deps = createMockDeps();
      const { result } = renderHook(() => useRecordingActions(deps));

      act(() => {
        result.current.toggleConditionalRecording('cond-1', 'whenTrue');
      });

      expect(deps.actionRecorder.clearRecording).toHaveBeenCalled();
      expect(deps.actionRecorder.startRecording).toHaveBeenCalled();
      expect(deps.state.setRecordingIntoConditionalBranch).toHaveBeenCalledWith({
        conditionalId: 'cond-1',
        branch: 'whenTrue',
      });
      expect(deps.state.setRecordingIntoSection).toHaveBeenCalledWith(null);
    });

    it('stops conditional recording when already recording same branch', () => {
      const deps = createMockDeps({
        recordingIntoConditionalBranch: { conditionalId: 'cond-1', branch: 'whenTrue' },
      });
      const { result } = renderHook(() => useRecordingActions(deps));

      act(() => {
        result.current.toggleConditionalRecording('cond-1', 'whenTrue');
      });

      expect(deps.actionRecorder.stopRecording).toHaveBeenCalled();
      expect(deps.state.setRecordingIntoConditionalBranch).toHaveBeenCalledWith(null);
      expect(deps.onClear).toHaveBeenCalled();
    });

    it('switches branches when recording different branch of same conditional', () => {
      const deps = createMockDeps({
        recordingIntoConditionalBranch: { conditionalId: 'cond-1', branch: 'whenTrue' },
      });
      const { result } = renderHook(() => useRecordingActions(deps));

      act(() => {
        result.current.toggleConditionalRecording('cond-1', 'whenFalse');
      });

      // Should start recording into new branch
      expect(deps.actionRecorder.startRecording).toHaveBeenCalled();
      expect(deps.state.setRecordingIntoConditionalBranch).toHaveBeenCalledWith({
        conditionalId: 'cond-1',
        branch: 'whenFalse',
      });
    });
  });

  describe('stopRecording', () => {
    it('stops section recording when recording into section', () => {
      const deps = createMockDeps({ recordingIntoSection: 'section-1' });
      const { result } = renderHook(() => useRecordingActions(deps));

      act(() => {
        result.current.stopRecording();
      });

      expect(deps.actionRecorder.stopRecording).toHaveBeenCalled();
      expect(deps.state.setRecordingIntoSection).toHaveBeenCalledWith(null);
      expect(deps.onClear).toHaveBeenCalled();
    });

    it('stops conditional recording when recording into conditional', () => {
      const deps = createMockDeps({
        recordingIntoConditionalBranch: { conditionalId: 'cond-1', branch: 'whenFalse' },
      });
      const { result } = renderHook(() => useRecordingActions(deps));

      act(() => {
        result.current.stopRecording();
      });

      expect(deps.actionRecorder.stopRecording).toHaveBeenCalled();
      expect(deps.state.setRecordingIntoConditionalBranch).toHaveBeenCalledWith(null);
      expect(deps.onClear).toHaveBeenCalled();
    });

    it('does nothing when not recording', () => {
      const deps = createMockDeps();
      const { result } = renderHook(() => useRecordingActions(deps));

      act(() => {
        result.current.stopRecording();
      });

      expect(deps.actionRecorder.stopRecording).not.toHaveBeenCalled();
      expect(deps.onClear).not.toHaveBeenCalled();
    });
  });

  describe('submitAndStartRecording', () => {
    it('adds block and starts recording after timeout', () => {
      const deps = createMockDeps();
      const block = { type: 'section' as const, title: 'Test Section', blocks: [] };
      const { result } = renderHook(() => useRecordingActions(deps));

      act(() => {
        result.current.submitAndStartRecording(block, 5);
      });

      // Block should be added immediately
      expect(deps.editor.addBlock).toHaveBeenCalledWith(block, 5);

      // Recording should not have started yet
      expect(deps.actionRecorder.startRecording).not.toHaveBeenCalled();

      // Advance timers
      act(() => {
        jest.advanceTimersByTime(100);
      });

      // Now recording should have started
      expect(deps.actionRecorder.clearRecording).toHaveBeenCalled();
      expect(deps.actionRecorder.startRecording).toHaveBeenCalled();
      expect(deps.state.setRecordingIntoSection).toHaveBeenCalledWith('new-block-id');
    });

    it('uses the returned block ID for recording target', () => {
      const deps = createMockDeps();
      (deps.editor.addBlock as jest.Mock).mockReturnValue('custom-block-id');
      const block = { type: 'section' as const, title: 'Test', blocks: [] };
      const { result } = renderHook(() => useRecordingActions(deps));

      act(() => {
        result.current.submitAndStartRecording(block);
      });

      act(() => {
        jest.advanceTimersByTime(100);
      });

      expect(deps.state.setRecordingIntoSection).toHaveBeenCalledWith('custom-block-id');
    });

    it('clears conditional recording before starting section recording', () => {
      const deps = createMockDeps();
      const block = { type: 'section' as const, title: 'Test', blocks: [] };
      const { result } = renderHook(() => useRecordingActions(deps));

      act(() => {
        result.current.submitAndStartRecording(block);
      });

      act(() => {
        jest.advanceTimersByTime(100);
      });

      expect(deps.state.setRecordingIntoConditionalBranch).toHaveBeenCalledWith(null);
    });

    it('clears pending timeout on unmount', () => {
      const deps = createMockDeps();
      const block = { type: 'section' as const, title: 'Test', blocks: [] };
      const { result, unmount } = renderHook(() => useRecordingActions(deps));

      act(() => {
        result.current.submitAndStartRecording(block);
      });

      // Block should be added immediately
      expect(deps.editor.addBlock).toHaveBeenCalledWith(block, undefined);

      // Unmount before timeout fires
      unmount();

      // Advance timers - callback should NOT run because it was cleaned up
      act(() => {
        jest.advanceTimersByTime(100);
      });

      // Recording should NOT have started (was cleaned up on unmount)
      expect(deps.actionRecorder.startRecording).not.toHaveBeenCalled();
    });
  });

  describe('pendingSectionIdRef', () => {
    it('exposes the pending section ID ref', () => {
      const deps = createMockDeps();
      const { result } = renderHook(() => useRecordingActions(deps));

      expect(result.current.pendingSectionIdRef).toBeDefined();
      expect(result.current.pendingSectionIdRef.current).toBeNull();
    });
  });

  describe('recorded steps processing', () => {
    it('processes steps and adds blocks to section when stopping', () => {
      const deps = createMockDeps({ recordingIntoSection: 'section-1' });
      deps.actionRecorder.recordedSteps = [
        {
          action: 'button',
          selector: '[data-testid="btn"]',
          description: 'Click button',
        },
      ];

      const { result } = renderHook(() => useRecordingActions(deps));

      act(() => {
        result.current.toggleSectionRecording('section-1');
      });

      expect(deps.editor.addBlockToSection).toHaveBeenCalled();
    });

    it('processes steps and adds blocks to conditional when stopping', () => {
      const deps = createMockDeps({
        recordingIntoConditionalBranch: { conditionalId: 'cond-1', branch: 'whenTrue' },
      });
      deps.actionRecorder.recordedSteps = [
        {
          action: 'button',
          selector: '[data-testid="submit"]',
          description: 'Submit form',
        },
      ];

      const { result } = renderHook(() => useRecordingActions(deps));

      act(() => {
        result.current.toggleConditionalRecording('cond-1', 'whenTrue');
      });

      expect(deps.editor.addBlockToConditionalBranch).toHaveBeenCalledWith('cond-1', 'whenTrue', expect.any(Object));
    });
  });

  describe('recording analytics', () => {
    it('reports a section recording starting', () => {
      const deps = createMockDeps();
      const { result } = renderHook(() => useRecordingActions(deps));

      act(() => {
        result.current.toggleSectionRecording('section-1');
      });

      expect(reportRecording).toHaveBeenCalledWith('started', 'section');
    });

    it('reports the recording a new start throws away, with its steps', () => {
      const deps = createMockDeps({ recordingIntoSection: 'section-1' });
      deps.actionRecorder.recordedSteps = [{ action: 'button', selector: '[data-testid="a"]', description: 'A' }];
      const { result } = renderHook(() => useRecordingActions(deps));

      act(() => {
        result.current.toggleConditionalRecording('cond-1', 'whenTrue');
      });

      expect(jest.mocked(reportRecording).mock.calls).toEqual([
        ['discarded', 'section', 1],
        ['started', 'conditional'],
      ]);
    });

    it('counts steps recorded during the submit-and-record delay in the discarded recording', () => {
      const step = (description: string) => ({ action: 'button', selector: '[data-testid="a"]', description });
      const deps = createMockDeps({ recordingIntoSection: 'section-1' });
      deps.actionRecorder.recordedSteps = [step('A')];
      const { result, rerender } = renderHook(() => useRecordingActions(deps));

      act(() => {
        result.current.submitAndStartRecording({ type: 'section', blocks: [] } as never);
      });
      deps.actionRecorder.recordedSteps = [step('A'), step('Submit click')];
      rerender();
      act(() => {
        jest.advanceTimersByTime(100);
      });

      expect(jest.mocked(reportRecording).mock.calls).toEqual([
        ['discarded', 'section', 2],
        ['started', 'section'],
      ]);
    });

    it('reports a conditional recording stopping with its step count', () => {
      const deps = createMockDeps({
        recordingIntoConditionalBranch: { conditionalId: 'cond-1', branch: 'whenTrue' },
      });
      const { result } = renderHook(() => useRecordingActions(deps));

      act(() => {
        result.current.stopRecording();
      });

      expect(reportRecording).toHaveBeenCalledWith('stopped', 'conditional', 0);
    });
  });

  describe('poor selector review', () => {
    const weak = (description: string) => ({ action: 'button', selector: 'button:nth-of-type(3)', description });
    const solid = (description: string) => ({ action: 'button', selector: '[data-testid="submit"]', description });

    const stopWith = (steps: Array<ReturnType<typeof weak>>) => {
      const deps = createMockDeps({ recordingIntoSection: 'section-1' });
      deps.actionRecorder.recordedSteps = steps;
      const hook = renderHook(() => useRecordingActions(deps));
      act(() => {
        hook.result.current.stopRecording();
      });
      return { deps, hook };
    };

    it('adds the blocks straight away when no selector is poor', () => {
      const { deps, hook } = stopWith([solid('Submit')]);

      expect(deps.editor.addBlockToSection).toHaveBeenCalledTimes(1);
      expect(hook.result.current.poorStepReview).toBeNull();
    });

    it('holds every step back until each flagged step has been decided', () => {
      const { deps, hook } = stopWith([solid('Open'), weak('First weak'), weak('Second weak')]);

      expect(deps.editor.addBlockToSection).not.toHaveBeenCalled();
      expect(deps.onClear).toHaveBeenCalled();
      expect(hook.result.current.poorStepReview).toEqual({
        step: expect.objectContaining({ description: 'First weak' }),
        position: 1,
        total: 2,
      });

      act(() => hook.result.current.keepPoorStep());
      expect(hook.result.current.poorStepReview).toEqual(
        expect.objectContaining({ step: expect.objectContaining({ description: 'Second weak' }), position: 2 })
      );
      expect(deps.editor.addBlockToSection).not.toHaveBeenCalled();
    });

    it('keeps a flagged step the author keeps', () => {
      const { deps, hook } = stopWith([solid('Open'), weak('Weak')]);

      act(() => hook.result.current.keepPoorStep());

      const added = (deps.editor.addBlockToSection as jest.Mock).mock.calls.map(([block]) => block.content);
      expect(added).toEqual(['Open', 'Weak']);
      expect(hook.result.current.poorStepReview).toBeNull();
    });

    it('leaves out a flagged step the author drops and keeps the rest', () => {
      const { deps, hook } = stopWith([solid('Open'), weak('Weak'), weak('Also weak')]);

      act(() => hook.result.current.dropPoorStep());
      act(() => hook.result.current.keepPoorStep());

      const added = (deps.editor.addBlockToSection as jest.Mock).mock.calls.map(([block]) => block.content);
      expect(added).toEqual(['Open', 'Also weak']);
    });

    describe('when the editor reloads during the review', () => {
      beforeEach(() => {
        localStorage.removeItem(RECORDING_REVIEW_STORAGE_KEY);
      });

      it('keeps the held steps in storage until the last flagged step is decided', () => {
        const { hook } = stopWith([solid('Open'), weak('First weak'), weak('Second weak')]);
        expect(localStorage.getItem(RECORDING_REVIEW_STORAGE_KEY)).not.toBeNull();

        act(() => hook.result.current.keepPoorStep());
        expect(localStorage.getItem(RECORDING_REVIEW_STORAGE_KEY)).not.toBeNull();

        act(() => hook.result.current.dropPoorStep());
        expect(localStorage.getItem(RECORDING_REVIEW_STORAGE_KEY)).toBeNull();
      });

      it('offers the same review again and still adds every kept step', () => {
        const { hook } = stopWith([solid('Open'), weak('First weak'), weak('Second weak')]);
        act(() => hook.result.current.dropPoorStep());
        hook.unmount();

        const reloadedDeps = createMockDeps();
        const reloaded = renderHook(() => useRecordingActions(reloadedDeps));
        expect(reloaded.result.current.poorStepReview).toEqual({
          step: expect.objectContaining({ description: 'Second weak' }),
          position: 2,
          total: 2,
        });

        act(() => reloaded.result.current.keepPoorStep());

        const added = (reloadedDeps.editor.addBlockToSection as jest.Mock).mock.calls.map(([block, id]) => [
          block.content,
          id,
        ]);
        expect(added).toEqual([
          ['Open', 'section-1'],
          ['Second weak', 'section-1'],
        ]);
        expect(localStorage.getItem(RECORDING_REVIEW_STORAGE_KEY)).toBeNull();
      });

      it('ignores stored review data it cannot read', () => {
        localStorage.setItem(RECORDING_REVIEW_STORAGE_KEY, '{"steps":"not a list"}');

        const { result } = renderHook(() => useRecordingActions(createMockDeps()));

        expect(result.current.poorStepReview).toBeNull();
      });
    });

    it('reviews steps recorded into a conditional branch the same way', () => {
      const deps = createMockDeps({ recordingIntoConditionalBranch: { conditionalId: 'cond-1', branch: 'whenFalse' } });
      deps.actionRecorder.recordedSteps = [weak('Weak')];
      const { result } = renderHook(() => useRecordingActions(deps));

      act(() => result.current.stopRecording());
      expect(deps.editor.addBlockToConditionalBranch).not.toHaveBeenCalled();
      act(() => result.current.keepPoorStep());

      expect(deps.editor.addBlockToConditionalBranch).toHaveBeenCalledWith('cond-1', 'whenFalse', expect.any(Object));
    });
  });
});
