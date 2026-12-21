/**
 * useRecordingActions Hook
 *
 * Actions for controlling recording sessions.
 * Receives state from useRecordingState and clear callback from persistence.
 *
 * Part of the three-layer recording architecture:
 * 1. useRecordingState - pure state
 * 2. useRecordingPersistence - reads state, provides clear callback
 * 3. useRecordingActions - receives state and clear callback (this hook)
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { JsonBlock } from '../types';
import { RECORDING_REVIEW_STORAGE_KEY } from '../constants';
import { logger } from '../../../lib/logging';
import type { RecordedStep } from '../../../utils/devtools';
import type { RecordingState } from './useRecordingState';
import { reportRecording } from '../block-editor-analytics';
import {
  groupRecordedStepsByGroupId,
  convertStepToInteractiveBlock,
  convertStepsToMultistepBlock,
  findPoorSteps,
} from '../utils/recorded-steps-processor';

/** Where the recorded steps go once recording stops. */
type RecordingTarget = { sectionId: string } | { conditionalId: string; branch: 'whenTrue' | 'whenFalse' };

/** Steps waiting for the author to keep or drop each one that has a poor selector. */
interface PoorStepReview {
  target: RecordingTarget;
  steps: RecordedStep[];
  poor: number[];
  position: number;
  dropped: number[];
}

function isNumberList(value: unknown): value is number[] {
  return Array.isArray(value) && value.every((item) => Number.isInteger(item));
}

// The held steps are kept in storage until the last decision, so a reload does not lose them.
function readStoredReview(): PoorStepReview | null {
  try {
    const stored = localStorage.getItem(RECORDING_REVIEW_STORAGE_KEY);
    if (!stored) {
      return null;
    }
    const review = JSON.parse(stored) as Partial<PoorStepReview>;
    if (
      review.target &&
      Array.isArray(review.steps) &&
      isNumberList(review.poor) &&
      isNumberList(review.dropped) &&
      Number.isInteger(review.position) &&
      review.poor[review.position!] !== undefined
    ) {
      return review as PoorStepReview;
    }
  } catch (error) {
    logger.error('Failed to read the held recording steps from localStorage', { error });
  }
  return null;
}

/**
 * Minimal interface for action recorder functionality needed by this hook.
 */
export interface ActionRecorderInterface {
  recordedSteps: RecordedStep[];
  startRecording: () => void;
  stopRecording: () => void;
  clearRecording: () => void;
  setRecordedSteps: (steps: RecordedStep[]) => void;
}

/**
 * Minimal interface for editor functionality needed by this hook.
 */
export interface EditorBlockInterface {
  addBlock: (block: JsonBlock, index?: number) => string;
  addBlockToSection: (block: JsonBlock, sectionId: string, index?: number) => void;
  addBlockToConditionalBranch: (
    conditionalId: string,
    branch: 'whenTrue' | 'whenFalse',
    block: JsonBlock,
    index?: number
  ) => void;
}

/**
 * Dependencies required by useRecordingActions.
 */
export interface RecordingActionsDependencies {
  /** Recording state from useRecordingState */
  state: RecordingState;
  /** Action recorder from useActionRecorder */
  actionRecorder: ActionRecorderInterface;
  /** Editor for adding blocks */
  editor: EditorBlockInterface;
  /** Callback to clear persistence (passed from recordingPersistence.clear) */
  onClear: () => void;
}

/**
 * Return type for useRecordingActions hook.
 */
export interface UseRecordingActionsReturn {
  /** Toggle recording into a section (start if not recording, stop if recording) */
  toggleSectionRecording: (sectionId: string) => void;
  /** Toggle recording into a conditional branch */
  toggleConditionalRecording: (conditionalId: string, branch: 'whenTrue' | 'whenFalse') => void;
  /** Stop any active recording */
  stopRecording: () => void;
  /** Reports the active recording, if any, as discarded. Call before clearing it from outside this hook. */
  reportDiscardedRecording: () => void;
  /** Submit a section block and immediately start recording into it */
  submitAndStartRecording: (block: JsonBlock, insertAtIndex?: number) => void;
  /** Ref for pending section ID (exposed for special cases) */
  pendingSectionIdRef: React.RefObject<string | null>;
  /** The flagged step the author is deciding on, or null when nothing is waiting */
  poorStepReview: { step: RecordedStep; position: number; total: number } | null;
  /** Keep the flagged step in the guide */
  keepPoorStep: () => void;
  /** Leave the flagged step out of the guide */
  dropPoorStep: () => void;
}

/**
 * Actions for controlling recording sessions.
 * Receives state from useRecordingState and clear callback from persistence.
 */
export function useRecordingActions(deps: RecordingActionsDependencies): UseRecordingActionsReturn {
  const { state, actionRecorder, editor, onClear } = deps;
  const {
    recordingIntoSection,
    recordingIntoConditionalBranch,
    setRecordingIntoSection,
    setRecordingIntoConditionalBranch,
    setRecordingStartUrl,
  } = state;

  // Ref for pending section ID (for submit-and-record flow)
  const pendingSectionIdRef = useRef<string | null>(null);
  // Ref for submit timeout (for cleanup on unmount)
  const submitTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  // REACT: cleanup timeout on unmount (R1)
  useEffect(() => {
    return () => {
      if (submitTimeoutRef.current) {
        clearTimeout(submitTimeoutRef.current);
      }
    };
  }, []);

  const [poorStepReview, setPoorStepReview] = useState<PoorStepReview | null>(readStoredReview);

  useEffect(() => {
    try {
      if (poorStepReview) {
        localStorage.setItem(RECORDING_REVIEW_STORAGE_KEY, JSON.stringify(poorStepReview));
      } else {
        localStorage.removeItem(RECORDING_REVIEW_STORAGE_KEY);
      }
    } catch (error) {
      logger.error('Failed to save the held recording steps to localStorage', { error });
    }
  }, [poorStepReview]);

  const addRecordedSteps = useCallback(
    (target: RecordingTarget, steps: RecordedStep[]) => {
      groupRecordedStepsByGroupId(steps).forEach((item) => {
        const block =
          item.type === 'single'
            ? convertStepToInteractiveBlock(item.steps[0]!)
            : convertStepsToMultistepBlock(item.steps);
        if ('sectionId' in target) {
          editor.addBlockToSection(block, target.sectionId);
        } else {
          editor.addBlockToConditionalBranch(target.conditionalId, target.branch, block);
        }
      });
    },
    [editor]
  );

  // Every step is recorded. Poor selectors are held back for the author to keep or drop.
  const finishRecording = useCallback(
    (target: RecordingTarget) => {
      actionRecorder.stopRecording();
      const steps = actionRecorder.recordedSteps;
      reportRecording('stopped', 'sectionId' in target ? 'section' : 'conditional', steps.length);
      const poor = findPoorSteps(steps);
      if (poor.length > 0) {
        setPoorStepReview({ target, steps, poor, position: 0, dropped: [] });
      } else {
        addRecordedSteps(target, steps);
      }
      actionRecorder.clearRecording();
    },
    [actionRecorder, addRecordedSteps]
  );

  const decidePoorStep = useCallback(
    (drop: boolean) => {
      if (!poorStepReview) {
        return;
      }
      const { target, steps, poor, position } = poorStepReview;
      const dropped = drop ? [...poorStepReview.dropped, poor[position]!] : poorStepReview.dropped;
      if (position + 1 < poor.length) {
        setPoorStepReview({ ...poorStepReview, position: position + 1, dropped });
        return;
      }
      addRecordedSteps(
        target,
        steps.filter((_, index) => !dropped.includes(index))
      );
      setPoorStepReview(null);
    },
    [poorStepReview, addRecordedSteps]
  );
  const keepPoorStep = useCallback(() => decidePoorStep(false), [decidePoorStep]);
  const dropPoorStep = useCallback(() => decidePoorStep(true), [decidePoorStep]);

  // Starting a recording throws away one already in progress, steps included.
  const reportDiscardedRecording = useCallback(() => {
    const active = recordingIntoSection ? 'section' : recordingIntoConditionalBranch ? 'conditional' : null;
    if (active) {
      reportRecording('discarded', active, actionRecorder.recordedSteps.length);
    }
  }, [recordingIntoSection, recordingIntoConditionalBranch, actionRecorder.recordedSteps]);
  // The submit-and-record timer fires after later renders, so it reads the current reporter from a ref.
  const reportDiscardedRecordingRef = useRef(reportDiscardedRecording);
  useEffect(() => {
    reportDiscardedRecordingRef.current = reportDiscardedRecording;
  }, [reportDiscardedRecording]);

  // Start recording into a section
  const startSectionRecording = useCallback(
    (sectionId: string) => {
      reportDiscardedRecording();
      setRecordingIntoConditionalBranch(null);
      actionRecorder.clearRecording();
      actionRecorder.startRecording();
      setRecordingIntoSection(sectionId);
      setRecordingStartUrl(window.location.href);
      reportRecording('started', 'section');
    },
    [
      actionRecorder,
      reportDiscardedRecording,
      setRecordingIntoSection,
      setRecordingIntoConditionalBranch,
      setRecordingStartUrl,
    ]
  );

  // Stop recording into a section
  const stopSectionRecording = useCallback(
    (sectionId: string) => {
      finishRecording({ sectionId });
      setRecordingIntoSection(null);
      setRecordingStartUrl(null);
      onClear();
    },
    [finishRecording, setRecordingIntoSection, setRecordingStartUrl, onClear]
  );

  // Toggle section recording (start or stop)
  const toggleSectionRecording = useCallback(
    (sectionId: string) => {
      if (recordingIntoSection === sectionId) {
        stopSectionRecording(sectionId);
      } else {
        startSectionRecording(sectionId);
      }
    },
    [recordingIntoSection, startSectionRecording, stopSectionRecording]
  );

  // Start recording into a conditional branch
  const startConditionalRecording = useCallback(
    (conditionalId: string, branch: 'whenTrue' | 'whenFalse') => {
      reportDiscardedRecording();
      setRecordingIntoSection(null);
      actionRecorder.clearRecording();
      actionRecorder.startRecording();
      setRecordingIntoConditionalBranch({ conditionalId, branch });
      setRecordingStartUrl(window.location.href);
      reportRecording('started', 'conditional');
    },
    [
      actionRecorder,
      reportDiscardedRecording,
      setRecordingIntoSection,
      setRecordingIntoConditionalBranch,
      setRecordingStartUrl,
    ]
  );

  // Stop recording into a conditional branch
  const stopConditionalRecording = useCallback(
    (conditionalId: string, branch: 'whenTrue' | 'whenFalse') => {
      finishRecording({ conditionalId, branch });
      setRecordingIntoConditionalBranch(null);
      setRecordingStartUrl(null);
      onClear();
    },
    [finishRecording, setRecordingIntoConditionalBranch, setRecordingStartUrl, onClear]
  );

  // Toggle conditional recording (start or stop)
  const toggleConditionalRecording = useCallback(
    (conditionalId: string, branch: 'whenTrue' | 'whenFalse') => {
      const isRecordingThis =
        recordingIntoConditionalBranch?.conditionalId === conditionalId &&
        recordingIntoConditionalBranch?.branch === branch;

      if (isRecordingThis) {
        stopConditionalRecording(conditionalId, branch);
      } else {
        startConditionalRecording(conditionalId, branch);
      }
    },
    [recordingIntoConditionalBranch, startConditionalRecording, stopConditionalRecording]
  );

  // Stop any active recording
  const stopRecording = useCallback(() => {
    if (recordingIntoSection) {
      stopSectionRecording(recordingIntoSection);
    } else if (recordingIntoConditionalBranch) {
      stopConditionalRecording(recordingIntoConditionalBranch.conditionalId, recordingIntoConditionalBranch.branch);
    }
  }, [recordingIntoSection, recordingIntoConditionalBranch, stopSectionRecording, stopConditionalRecording]);

  // Submit block and immediately start recording
  const submitAndStartRecording = useCallback(
    (block: JsonBlock, insertAtIndex?: number) => {
      const editorBlockId = editor.addBlock(block, insertAtIndex);
      pendingSectionIdRef.current = editorBlockId;
      const capturedUrl = window.location.href;

      // REACT: store timeout ID for cleanup (R1)
      submitTimeoutRef.current = setTimeout(() => {
        if (pendingSectionIdRef.current) {
          reportDiscardedRecordingRef.current();
          setRecordingIntoConditionalBranch(null);
          actionRecorder.clearRecording();
          actionRecorder.startRecording();
          setRecordingIntoSection(pendingSectionIdRef.current);
          setRecordingStartUrl(capturedUrl);
          reportRecording('started', 'section');
          pendingSectionIdRef.current = null;
        }
        submitTimeoutRef.current = null;
      }, 100);
    },
    [editor, actionRecorder, setRecordingIntoSection, setRecordingIntoConditionalBranch, setRecordingStartUrl]
  );

  return {
    toggleSectionRecording,
    toggleConditionalRecording,
    stopRecording,
    reportDiscardedRecording,
    submitAndStartRecording,
    pendingSectionIdRef,
    poorStepReview: poorStepReview
      ? {
          step: poorStepReview.steps[poorStepReview.poor[poorStepReview.position]!]!,
          position: poorStepReview.position + 1,
          total: poorStepReview.poor.length,
        }
      : null,
    keepPoorStep,
    dropPoorStep,
  };
}
