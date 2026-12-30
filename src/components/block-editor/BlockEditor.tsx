/**
 * Block Editor
 *
 * Main component for the block-based JSON guide editor.
 * Provides a visual interface for composing guides from different block types.
 * State persists to localStorage automatically and survives page refreshes.
 */

import React, { useState, useCallback, useEffect, useRef, useMemo } from 'react';
import { Alert, Button, useStyles2 } from '@grafana/ui';
import { createInstanceId } from '../../lib/create-instance-id';
import { useBlockEditor } from './hooks/useBlockEditor';
import { useBlockPersistence } from './hooks/useBlockPersistence';
import { useRecordingPersistence, type PersistedRecordingState } from './hooks/useRecordingPersistence';
import { useModalManager } from './hooks/useModalManager';
import { useBlockSelection } from './hooks/useBlockSelection';
import { useBlockFormState } from './hooks/useBlockFormState';
import { useRecordingState } from './hooks/useRecordingState';
import { useRecordingActions } from './hooks/useRecordingActions';
import { useJsonModeHandlers } from './hooks/useJsonModeHandlers';
import { useBlockConversionHandlers } from './hooks/useBlockConversionHandlers';
import { useGuideOperations } from './hooks/useGuideOperations';
import { canMergeSelection } from './hooks/useBlockEditor.bulk-delete';
import { useBackendGuides, hasManageableBackendGuides } from './hooks/useBackendGuides';
import { useBackendSaveFlow } from './hooks/useBackendSaveFlow';
import { useGuideDetails } from './hooks/useGuideDetails';
import { authorNameToWrite, type DefaultedAuthor } from './utils/derive-manifest';
import { useGuidePreviewProgress } from './hooks/useGuidePreviewProgress';
import { discoverSdkBackend, usesSdkBackend } from '../../lib/backend-routes';
import { currentUserAuthorName } from '../../utils/current-user-name';
import { EDITOR_FALLBACK_AUTHOR } from '../../types/author-defaults';
import { getBlockEditorStyles } from './block-editor.styles';
import { publishEditorChromeStatus, readStoredEditorGuide, resetEditorChromeStatus } from './editor-chrome-status';
import { BlockFormModal } from './BlockFormModal';
import { RecordModeOverlay } from './RecordModeOverlay';
import { PoorSelectorReviewModal } from './PoorSelectorReviewModal';
import { findPoorSteps } from './utils/recorded-steps-processor';
import { GuideLibraryModal, type StoredGuide } from './GuideLibraryModal';
import { useActionRecorder } from '../../utils/devtools';
import type { JsonGuide, JsonBlock, BlockOperations, BlockType, EditorBlock, PreviewTarget, ViewMode } from './types';
import { isSectionBlock, isConditionalBlock, type JsonSectionBlock } from '../../types/json-guide.types';
import { BlockEditorFooter } from './BlockEditorFooter';
import { BlockEditorHeader } from './BlockEditorHeader';
import { BlockEditorContent } from './BlockEditorContent';
import { BlockEditorModals } from './BlockEditorModals';
import { ChoiceInputsProvider } from './forms/ChoiceInputsContext';
import { BlockEditorContextProvider, useBlockEditorContext } from './BlockEditorContext';
import { useGuideLint } from './lint';
import { HealthStatusBar } from './HealthStatusBar';
import { ConfirmModal } from './NotificationModals';
import { DEFAULT_GUIDE_METADATA } from './constants';
import { testIds } from '../../constants/testIds';
import { notify } from './notify';
import {
  branchBlockType,
  reportBlockAction,
  reportBlockEditorOpened,
  reportGuideAction,
  rootBlockType,
  sectionBlockType,
} from './block-editor-analytics';
import {
  assignNestedInstanceId,
  findSectionNestedBlockByInstanceId,
  readNestedInstanceId,
} from './nestedBlockInstanceId';

/** Converts a guide title to a URL-safe kebab-case slug */
function slugifyTitle(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40) || 'guide'
  );
}

/** Generates a unique guide ID from a title, avoiding collisions with existing resource names */
function generateUniqueId(title: string, existingNames: string[]): string {
  const base = slugifyTitle(title);
  for (let i = 0; i < 20; i++) {
    const suffix = Math.random().toString(36).slice(2, 6);
    const candidate = `${base}-${suffix}`;
    if (!existingNames.includes(candidate)) {
      return candidate;
    }
  }
  return `${base}-${Date.now().toString(36).slice(-6)}`;
}

/**
 * Apply an author note to a block. When `note` is empty/undefined the
 * `authorNote` field is removed entirely rather than left as an empty string,
 * so blocks round-trip through JSON without a dangling key.
 */
function applyAuthorNote(block: JsonBlock, note: string): JsonBlock {
  if (note) {
    return { ...block, authorNote: note } as JsonBlock;
  }
  const copy = { ...(block as unknown as Record<string, unknown>) };
  delete copy.authorNote;
  return copy as unknown as JsonBlock;
}

export interface BlockEditorProps {
  embedded?: boolean;
  /** Initial guide to load */
  initialGuide?: JsonGuide;
  /** Called when guide changes */
  onChange?: (guide: JsonGuide) => void;
  /** Called when copy to clipboard is requested */
  onCopy?: (json: string) => void;
  /** Called when download is requested */
  onDownload?: (guide: JsonGuide) => void;
  /** Called when the working guide title changes (tab chrome). */
  onGuideTitleChange?: (title: string) => void;
}

/**
 * Block-based JSON guide editor
 */
/**
 * Inner component that uses the context.
 * Separated from the provider wrapper for clean hook usage.
 */
export function buildPreviewGuideForTarget(
  guide: Pick<JsonGuide, 'id' | 'title'>,
  blocks: EditorBlock[],
  target: PreviewTarget
): JsonGuide | null {
  if (target.type === 'section') {
    if (target.source === 'nested') {
      let nestedIndex: number;
      let section: JsonSectionBlock;
      let sectionEditorId: string;

      if (target.nestedBlockInstanceId) {
        const located = findSectionNestedBlockByInstanceId(blocks, target.nestedBlockInstanceId);
        if (!located) {
          return null;
        }
        const sectionBlock = blocks.find((block) => block.id === located.sectionId);
        if (!sectionBlock || sectionBlock.block.type !== 'section') {
          return null;
        }
        section = sectionBlock.block as JsonSectionBlock;
        nestedIndex = located.nestedIndex;
        sectionEditorId = located.sectionId;
      } else if (typeof target.nestedIndex === 'number') {
        const sectionBlock = blocks.find((block) => block.id === target.sectionId);
        if (!sectionBlock || sectionBlock.block.type !== 'section') {
          return null;
        }
        section = sectionBlock.block as JsonSectionBlock;
        nestedIndex = target.nestedIndex;
        sectionEditorId = target.sectionId;
        if (!section.blocks[nestedIndex]) {
          return null;
        }
      } else {
        return null;
      }

      const nestedBlock = section.blocks[nestedIndex];
      if (!nestedBlock) {
        return null;
      }
      return {
        id: `${guide.id}-section-${sectionEditorId}-nested-${nestedIndex}`,
        title: section.title || guide.title,
        blocks: [nestedBlock],
      };
    }

    const sectionBlock = blocks.find((block) => block.id === target.sectionId);
    if (!sectionBlock || sectionBlock.block.type !== 'section') {
      return null;
    }

    const section = sectionBlock.block as JsonSectionBlock;
    return {
      id: `${guide.id}-section-${target.sectionId}`,
      title: section.title || guide.title,
      blocks: [section],
    };
  }

  const editorBlock = blocks.find((block) => block.id === target.blockId);
  if (!editorBlock) {
    return null;
  }

  return {
    id: `${guide.id}-block-${editorBlock.id}`,
    title: guide.title,
    blocks: [editorBlock.block],
  };
}

function resolvePreviewTarget(blocks: EditorBlock[], target: PreviewTarget): PreviewTarget | null {
  if (target.type === 'root') {
    return blocks.some((b) => b.id === target.blockId) ? target : null;
  }
  if (target.source === 'nested' && target.nestedBlockInstanceId) {
    const located = findSectionNestedBlockByInstanceId(blocks, target.nestedBlockInstanceId);
    if (!located) {
      return null;
    }
    return {
      type: 'section',
      sectionId: located.sectionId,
      source: 'nested',
      nestedBlockInstanceId: target.nestedBlockInstanceId,
      nestedIndex: located.nestedIndex,
    };
  }

  const sectionBlock = blocks.find((b) => b.id === target.sectionId);
  if (!sectionBlock || sectionBlock.block.type !== 'section') {
    return null;
  }
  if (target.source === 'root') {
    return target;
  }
  if (typeof target.nestedIndex === 'number') {
    const section = sectionBlock.block as JsonSectionBlock;
    if (target.nestedIndex < 0 || target.nestedIndex >= section.blocks.length) {
      return null;
    }
    return target;
  }
  return null;
}

function isSamePreviewTarget(a: PreviewTarget, b: PreviewTarget): boolean {
  if (a.type !== b.type) {
    return false;
  }
  if (a.type === 'root' && b.type === 'root') {
    return a.blockId === b.blockId;
  }
  if (a.type === 'section' && b.type === 'section') {
    if (a.source !== b.source) {
      return false;
    }
    if (a.source === 'nested' && b.source === 'nested') {
      if (a.nestedBlockInstanceId && b.nestedBlockInstanceId) {
        return a.nestedBlockInstanceId === b.nestedBlockInstanceId;
      }
      return a.sectionId === b.sectionId && a.nestedIndex === b.nestedIndex;
    }
    return a.sectionId === b.sectionId;
  }
  return false;
}

export function authorNoticeText({ name, replacedName }: DefaultedAuthor): string {
  if (name === EDITOR_FALLBACK_AUTHOR) {
    return 'This guide had no author and your account has no name, so it was given a placeholder author.';
  }
  if (replacedName) {
    return `This guide was attributed to the placeholder ${replacedName}, so it was attributed to you instead.`;
  }
  return 'This guide had no author, so it was attributed to you.';
}

function BlockEditorInner({
  embedded,
  initialGuide,
  onChange,
  onCopy,
  onDownload,
  onGuideTitleChange,
}: BlockEditorProps) {
  const styles = useStyles2(getBlockEditorStyles);
  const editor = useBlockEditor({ initialGuide, onChange });
  const { state } = editor;
  const hasLoadedFromStorage = useRef(false);
  // Working content must not publish (tab chrome) or auto-save until any stored
  // draft has been restored — otherwise the default guide can overwrite it.
  // Flipped by the restore below, or already open when there is nothing to restore.
  const [isContentReady, setIsContentReady] = useState(() => Boolean(initialGuide) || !readStoredEditorGuide());
  // Reported once the mount-time restore has settled, so a draft that failed to load is not counted as restored.
  const restoredDraftRef = useRef(false);
  const reportedOpenRef = useRef(false);
  useEffect(() => {
    if (isContentReady && !reportedOpenRef.current) {
      reportedOpenRef.current = true;
      reportBlockEditorOpened({ embedded: Boolean(embedded), restoredDraft: restoredDraftRef.current });
    }
  }, [isContentReady, embedded]);

  // Block editor context - replaces window globals for section/conditional editing
  const { sectionContext, conditionalContext, setGuideLintResult } = useBlockEditorContext();

  // Compute guide-level lint and publish it to context so per-block badges
  // and the Health panel read from a single cached source. `useGuideLint`
  // caches by structural hash, so this is cheap on re-renders that don't
  // change the guide.
  const currentGuide = editor.getGuide();
  const guideLint = useGuideLint(currentGuide);
  useEffect(() => {
    setGuideLintResult(guideLint);
  }, [guideLint, setGuideLintResult]);

  // Keep the owning editor tab's title in sync with the working guide.
  useEffect(() => {
    if (!isContentReady) {
      return;
    }
    onGuideTitleChange?.(state.guide.title);
  }, [state.guide.title, onGuideTitleChange, isContentReady]);

  const modals = useModalManager();

  // Block form state - manages form modal and editing context
  const formState = useBlockFormState();
  const {
    isBlockFormOpen,
    editingBlockType,
    editingBlock,
    insertAtIndex,
    editingNestedBlock,
    editingConditionalBranchBlock,
  } = formState;

  // Recording state - pure state layer (no persistence dependencies)
  const recordingState = useRecordingState();
  const { recordingIntoSection, recordingIntoConditionalBranch, recordingStartUrl } = recordingState;
  // Multi-step grouping toggle for section recording
  const [isSectionMultiStepGroupingEnabled, setIsSectionMultiStepGroupingEnabled] = useState(true);

  // All block previews are pinned independently — opening a new preview never closes another.
  // Click the eye on the same target again to toggle it off.
  const [pinnedPreviewTargets, setPinnedPreviewTargets] = useState<PreviewTarget[]>([]);

  // Block selection mode state (for merging and bulk deletion)
  const selection = useBlockSelection();

  const [backendAvailable, setBackendAvailable] = useState(usesSdkBackend);
  useEffect(() => {
    let active = true;
    const refresh = async () => {
      await discoverSdkBackend();
      if (active) {
        setBackendAvailable(usesSdkBackend());
      }
    };
    void refresh();
    window.addEventListener('focus', refresh);
    return () => {
      active = false;
      window.removeEventListener('focus', refresh);
    };
  }, []);

  // Backend guides management
  const backendGuides = useBackendGuides();
  const guideDetails = useGuideDetails();
  const backendSaveFlow = useBackendSaveFlow({
    editor,
    backendGuides,
    guideDetails: guideDetails.details,
    announceAuthor: guideDetails.announceAuthor,
  });
  const { resetDetails } = guideDetails;
  const { handleClearBackendTracking } = backendSaveFlow;
  const handleStartNewGuide = useCallback(() => {
    handleClearBackendTracking();
    resetDetails();
  }, [handleClearBackendTracking, resetDetails]);
  const [isGuideLibraryOpen, setIsGuideLibraryOpen] = useState(false);

  // REACT: memoize excludeSelectors to prevent effect re-runs on every render (R3)
  const excludeSelectors = useMemo(
    () => [
      '[class*="debug"]',
      '.context-container',
      '[data-devtools-panel]',
      '[data-block-editor]',
      `[data-testid="${testIds.blockEditor.container}"]`,
      '[data-record-overlay]', // Stop recording button and overlay elements
      '[data-pathfinder-content]', // Instructional companions are not part of the recorded procedure.
    ],
    []
  );

  // Action recorder for section recording
  const actionRecorder = useActionRecorder({
    excludeSelectors,
    enableModalDetection: isSectionMultiStepGroupingEnabled,
  });

  // Callback to restore recording state after page refresh
  const handleRestoreRecordingState = useCallback(
    (state: PersistedRecordingState) => {
      // Restore the recording context using the state hook's restore method
      recordingState.restore({
        recordingIntoSection: state.recordingIntoSection,
        recordingIntoConditionalBranch: state.recordingIntoConditionalBranch,
        recordingStartUrl: state.recordingStartUrl,
      });

      // Restore recorded steps and resume recording
      if (state.recordedSteps.length > 0) {
        actionRecorder.setRecordedSteps(state.recordedSteps);
      }

      // Resume recording if there was an active recording session
      if (state.recordingIntoSection || state.recordingIntoConditionalBranch) {
        actionRecorder.startRecording();
      }
    },
    [recordingState, actionRecorder]
  );

  const poorStepCount = useMemo(
    () => findPoorSteps(actionRecorder.recordedSteps).length,
    [actionRecorder.recordedSteps]
  );

  // Recording state persistence - survives page refreshes
  const recordingPersistence = useRecordingPersistence({
    recordingIntoSection,
    recordingIntoConditionalBranch,
    recordingStartUrl,
    recordedSteps: actionRecorder.recordedSteps,
    onRestore: handleRestoreRecordingState,
  });

  // Recording actions - third layer that uses state and persistence
  const recordingActions = useRecordingActions({
    state: recordingState,
    actionRecorder,
    editor: {
      addBlock: editor.addBlock,
      addBlockToSection: editor.addBlockToSection,
      addBlockToConditionalBranch: editor.addBlockToConditionalBranch,
    },
    onClear: recordingPersistence.clear,
  });

  // JSON mode handlers - extracted hook for JSON editing
  const jsonMode = useJsonModeHandlers({
    editor,
    recordingIntoSection,
    recordingIntoConditionalBranch,
    onStopRecording: recordingActions.stopRecording,
    onClearSelection: selection.clearSelection,
    isSelectionMode: selection.isSelectionMode,
  });

  // Block conversion handlers - extracted hook for type conversions
  const conversionHandlers = useBlockConversionHandlers({
    editor,
    formState,
  });

  // TODO: Expand standalone preview support for additional parser-supported block types
  // (e.g. conditional, multistep, guided, terminal-connect, grot-guide) in a next iteration.
  const previewableBlockTypes: ReadonlySet<BlockType> = useMemo(
    () =>
      new Set<BlockType>([
        'markdown',
        'html',
        'image',
        'carousel',
        'video',
        'section',
        'quiz',
        'input',
        'terminal',
        'code-block',
        'interactive',
      ]),
    []
  );
  const canPreviewBlockType = useCallback(
    (type: BlockType) => previewableBlockTypes.has(type),
    [previewableBlockTypes]
  );

  const latestBlocksRef = useRef(state.blocks);
  useEffect(() => {
    latestBlocksRef.current = state.blocks;
  }, [state.blocks]);

  const togglePinnedPreview = useCallback((target: PreviewTarget) => {
    setPinnedPreviewTargets((prev) => {
      const currentBlocks = latestBlocksRef.current;
      const pruned = prev
        .map((t) => resolvePreviewTarget(currentBlocks, t))
        .filter((t): t is PreviewTarget => t !== null);
      const resolvedToggle = resolvePreviewTarget(currentBlocks, target);
      const canonical = resolvedToggle ?? target;
      const exists = pruned.some((existing) => isSamePreviewTarget(existing, canonical));
      return exists ? pruned.filter((existing) => !isSamePreviewTarget(existing, canonical)) : [...pruned, canonical];
    });
  }, []);

  const handleRootBlockPreview = useCallback(
    (block: EditorBlock) => {
      const blockType = block.block.type as BlockType;
      if (!canPreviewBlockType(blockType)) {
        notify('info', 'Block preview not available', 'This block can only be previewed as part of the full guide.');
        return;
      }

      const target: PreviewTarget =
        blockType === 'section'
          ? { type: 'section', sectionId: block.id, source: 'root' }
          : { type: 'root', blockId: block.id };
      reportBlockAction('preview', { container: 'root', blockType });
      togglePinnedPreview(target);
    },
    [canPreviewBlockType, togglePinnedPreview]
  );

  const handleNestedSectionBlockPreview = useCallback(
    (sectionId: string, nestedIndex: number) => {
      const sectionBlock = state.blocks.find((b) => b.id === sectionId);
      if (!sectionBlock || sectionBlock.block.type !== 'section') {
        return;
      }
      const section = sectionBlock.block as JsonSectionBlock;
      const nested = section.blocks[nestedIndex];
      if (!nested) {
        return;
      }
      if (!canPreviewBlockType(nested.type as BlockType)) {
        notify('info', 'Block preview not available', 'This block can only be previewed as part of the full guide.');
        return;
      }

      let instanceId = readNestedInstanceId(nested);
      if (!instanceId) {
        instanceId = createInstanceId();
        editor.updateNestedBlock(sectionId, nestedIndex, assignNestedInstanceId(nested, instanceId), {
          markDirty: false,
          notifyChange: false,
        });
      }

      reportBlockAction('preview', { container: 'section', blockType: nested.type });
      togglePinnedPreview({
        type: 'section',
        sectionId,
        source: 'nested',
        nestedBlockInstanceId: instanceId,
        nestedIndex,
      });
    },
    [canPreviewBlockType, editor, state.blocks, togglePinnedPreview]
  );

  // Create BlockOperations for child components
  // REACT: memoize object dependencies (R3)
  const blockOperations: BlockOperations = useMemo(() => {
    const blocks = state.blocks;
    return {
      // Root block CRUD
      onBlockEdit: formState.openEditBlockForm,
      onBlockDelete: (id) => {
        reportBlockAction('delete', { container: 'root', blockType: rootBlockType(blocks, id) });
        editor.removeBlock(id);
      },
      onBlockMove: (fromIndex, toIndex) => {
        reportBlockAction('move', { container: 'root', blockType: blocks[fromIndex]?.block.type });
        editor.moveBlock(fromIndex, toIndex);
      },
      onBlockDuplicate: (id) => {
        reportBlockAction('duplicate', { container: 'root', blockType: rootBlockType(blocks, id) });
        return editor.duplicateBlock(id);
      },
      onInsertBlock: formState.openNewBlockForm,

      // Section nesting
      onNestBlock: (blockId, sectionId, insertIndex) => {
        reportBlockAction('nest', { container: 'section', blockType: rootBlockType(blocks, blockId) });
        editor.nestBlockInSection(blockId, sectionId, insertIndex);
      },
      onUnnestBlock: (blockId, sectionId, insertAtRootIndex) => {
        reportBlockAction('unnest', { container: 'section' });
        editor.unnestBlockFromSection(blockId, sectionId, insertAtRootIndex);
      },
      onInsertBlockInSection: formState.openNestedBlockForm,
      onNestedBlockEdit: formState.openEditNestedBlockForm,
      onNestedBlockDelete: (sectionId, nestedIndex) => {
        reportBlockAction('delete', {
          container: 'section',
          blockType: sectionBlockType(blocks, sectionId, nestedIndex),
        });
        editor.deleteNestedBlock(sectionId, nestedIndex);
      },
      onNestedBlockDuplicate: (sectionId, nestedIndex) => {
        reportBlockAction('duplicate', {
          container: 'section',
          blockType: sectionBlockType(blocks, sectionId, nestedIndex),
        });
        editor.duplicateNestedBlock(sectionId, nestedIndex);
      },
      onNestedBlockMove: (sectionId, fromIndex, toIndex) => {
        reportBlockAction('move', { container: 'section', blockType: sectionBlockType(blocks, sectionId, fromIndex) });
        editor.moveNestedBlock(sectionId, fromIndex, toIndex);
      },

      // Conditional branch operations
      onInsertBlockInConditional: formState.openConditionalBlockForm,
      onConditionalBranchBlockEdit: formState.openEditConditionalBlockForm,
      onConditionalBranchBlockDelete: (conditionalId, branch, nestedIndex) => {
        reportBlockAction('delete', {
          container: 'conditional',
          blockType: branchBlockType(blocks, conditionalId, branch, nestedIndex),
        });
        editor.deleteConditionalBranchBlock(conditionalId, branch, nestedIndex);
      },
      onConditionalBranchBlockDuplicate: (conditionalId, branch, nestedIndex) => {
        reportBlockAction('duplicate', {
          container: 'conditional',
          blockType: branchBlockType(blocks, conditionalId, branch, nestedIndex),
        });
        editor.duplicateConditionalBranchBlock(conditionalId, branch, nestedIndex);
      },
      onConditionalBranchBlockMove: (conditionalId, branch, fromIndex, toIndex) => {
        reportBlockAction('move', {
          container: 'conditional',
          blockType: branchBlockType(blocks, conditionalId, branch, fromIndex),
        });
        editor.moveConditionalBranchBlock(conditionalId, branch, fromIndex, toIndex);
      },
      onNestBlockInConditional: (blockId, conditionalId, branch, insertIndex) => {
        reportBlockAction('nest', { container: 'conditional', blockType: rootBlockType(blocks, blockId) });
        editor.nestBlockInConditional(blockId, conditionalId, branch, insertIndex);
      },
      onUnnestBlockFromConditional: (conditionalId, branch, nestedIndex, insertAtRootIndex) => {
        reportBlockAction('unnest', {
          container: 'conditional',
          blockType: branchBlockType(blocks, conditionalId, branch, nestedIndex),
        });
        editor.unnestBlockFromConditional(conditionalId, branch, nestedIndex, insertAtRootIndex);
      },
      onMoveBlockBetweenConditionalBranches: (conditionalId, fromBranch, fromIndex, toBranch, toIndex) => {
        reportBlockAction('move', {
          container: 'conditional',
          blockType: branchBlockType(blocks, conditionalId, fromBranch, fromIndex),
        });
        editor.moveBlockBetweenConditionalBranches(conditionalId, fromBranch, fromIndex, toBranch, toIndex);
      },

      // Cross-container moves
      onMoveBlockBetweenSections: (fromSectionId, fromIndex, toSectionId, toIndex) => {
        reportBlockAction('move', {
          container: 'section',
          blockType: sectionBlockType(blocks, fromSectionId, fromIndex),
        });
        editor.moveBlockBetweenSections(fromSectionId, fromIndex, toSectionId, toIndex);
      },

      // Selection state
      isSelectionMode: selection.isSelectionMode,
      selectedBlockIds: selection.selectedBlockIds,
      onToggleBlockSelection: selection.toggleBlockSelection,

      // Recording state
      recordingIntoSection,
      recordingIntoConditionalBranch,
      onSectionRecord: recordingActions.toggleSectionRecording,
      onConditionalBranchRecord: recordingActions.toggleConditionalRecording,
      // Preview
      onBlockPreview: handleRootBlockPreview,
      onNestedSectionBlockPreview: handleNestedSectionBlockPreview,

      // Author-only note save handlers. Each looks up the target block in its
      // container and delegates to `applyAuthorNote` for the merge/remove logic.
      onBlockAuthorNoteChange: (blockId, note) => {
        const entry = state.blocks.find((b) => b.id === blockId);
        if (!entry) {
          return;
        }
        reportBlockAction('set_author_note', { container: 'root', blockType: entry.block.type });
        editor.updateBlock(blockId, applyAuthorNote(entry.block, note));
      },
      onNestedBlockAuthorNoteChange: (sectionId, nestedIndex, note) => {
        const section = state.blocks.find((b) => b.id === sectionId);
        if (!section || !isSectionBlock(section.block)) {
          return;
        }
        const child = section.block.blocks[nestedIndex];
        if (!child) {
          return;
        }
        reportBlockAction('set_author_note', { container: 'section', blockType: child.type });
        editor.updateNestedBlock(sectionId, nestedIndex, applyAuthorNote(child, note));
      },
      onConditionalBranchBlockAuthorNoteChange: (conditionalId, branch, nestedIndex, note) => {
        const conditional = state.blocks.find((b) => b.id === conditionalId);
        if (!conditional || !isConditionalBlock(conditional.block)) {
          return;
        }
        const child = conditional.block[branch][nestedIndex];
        if (!child) {
          return;
        }
        reportBlockAction('set_author_note', { container: 'conditional', blockType: child.type });
        editor.updateConditionalBranchBlock(conditionalId, branch, nestedIndex, applyAuthorNote(child, note));
      },
    };
  }, [
    formState,
    editor,
    selection,
    recordingIntoSection,
    recordingIntoConditionalBranch,
    recordingActions,
    handleRootBlockPreview,
    handleNestedSectionBlockPreview,
    state.blocks,
  ]);

  // Memoized callback for persistence save - prevents unnecessary effect triggers
  const handlePersistenceSave = useCallback(() => {
    editor.markSaved();
  }, [editor]);

  const persistence = useBlockPersistence({
    guide: editor.getGuide(),
    blockIds: editor.state.blocks.map((b) => b.id),
    viewMode: state.viewMode,
    jsonModeState: jsonMode.jsonModeState,
    autoSave: true,
    // Pause until restore as to not auto-save blank or default guide
    autoSavePaused: isBlockFormOpen || !isContentReady,
    onLoad: (savedGuide, savedBlockIds, savedViewMode, savedJsonModeState) => {
      try {
        if (!hasLoadedFromStorage.current && !initialGuide) {
          hasLoadedFromStorage.current = true;
          editor.loadGuide(savedGuide, savedBlockIds, savedViewMode);
          if (savedViewMode === 'json') {
            jsonMode.restoreJsonMode(savedGuide, savedBlockIds, savedJsonModeState);
          }
          editor.markSaved();
          restoredDraftRef.current = true;
        }
      } finally {
        // A stored guide missing its `blocks` array throws in `loadGuide`, and
        // persistence swallows that. Unlock content regardless, or the tab title
        // and badge stay frozen for the rest of the session.
        setIsContentReady(true);
      }
    },
    onSave: handlePersistenceSave,
  });

  // The strip outlives this component, so hand it back to the persisted
  // fallback on unmount — otherwise it keeps a frozen badge until a remount.
  // Flush the draft first
  useEffect(() => {
    return () => {
      persistence.flush();
      resetEditorChromeStatus();
    };
  }, [persistence]);

  // Guide operations - extracted hook for copy/download/new/import/template
  const guideOps = useGuideOperations({
    editor,
    persistence,
    recordingPersistence,
    actionRecorder,
    recordingState,
    modals,
    onCopy,
    onDownload,
    onNewGuide: handleStartNewGuide,
  });

  // Handle block type selection from palette
  const handleBlockTypeSelect = formState.openNewBlockForm;

  const { closeBlockForm } = formState;
  const isEditingExistingBlock = !!editingBlock || !!editingNestedBlock || !!editingConditionalBranchBlock;
  const formContainer =
    editingConditionalBranchBlock || conditionalContext
      ? 'conditional'
      : editingNestedBlock || sectionContext
        ? 'section'
        : 'root';
  const handleBlockFormCancel = useCallback(() => {
    reportBlockAction('cancel_form', {
      container: formContainer,
      blockType: editingBlockType ?? undefined,
      isEditing: isEditingExistingBlock,
    });
    closeBlockForm();
  }, [closeBlockForm, formContainer, editingBlockType, isEditingExistingBlock]);

  // Recording handlers - delegate to recordingActions hook
  const handleStopRecording = recordingActions.stopRecording;

  // Handle "Add and Start Recording" for new sections
  // This combines form closing with recording start
  const handleSubmitAndStartRecording = useCallback(
    (block: JsonBlock) => {
      reportBlockAction('add', { container: 'root', blockType: block.type });
      recordingActions.submitAndStartRecording(block, insertAtIndex);
      formState.closeBlockForm();
    },
    [recordingActions, insertAtIndex, formState]
  );

  // Merge handlers - use selection hook but need access to editor
  const handleMergeToMultistep = useCallback(() => {
    if (!canMergeSelection(state.blocks, selection.selectedBlockIds)) {
      return;
    }
    reportBlockAction('merge', { targetType: 'multistep', blockCount: selection.selectedBlockIds.size });
    editor.mergeBlocksToMultistep(Array.from(selection.selectedBlockIds));
    selection.clearSelection();
  }, [selection, editor, state.blocks]);

  const handleMergeToGuided = useCallback(() => {
    if (!canMergeSelection(state.blocks, selection.selectedBlockIds)) {
      return;
    }
    reportBlockAction('merge', { targetType: 'guided', blockCount: selection.selectedBlockIds.size });
    editor.mergeBlocksToGuided(Array.from(selection.selectedBlockIds));
    selection.clearSelection();
  }, [selection, editor, state.blocks]);

  const canMergeSelectedBlocks = useMemo(
    () => canMergeSelection(state.blocks, selection.selectedBlockIds),
    [state.blocks, selection.selectedBlockIds]
  );

  const handleDeleteSelected = useCallback(() => {
    reportBlockAction('bulk_delete', { blockCount: selection.selectedBlockIds.size });
    editor.deleteSelectedBlocks(Array.from(selection.selectedBlockIds));
    selection.clearSelection();
  }, [editor, selection]);

  // useBackendSaveFlow returns a fresh object literal every render, so depending
  // on `backendSaveFlow` directly defeats the memoization below. Destructure the
  // stable pieces (trackLoadedGuide is a []-stable useCallback; the others are
  // primitives) and depend on those instead.
  const { trackLoadedGuide, publishedStatus, hasUnsyncedChanges } = backendSaveFlow;

  // Publish status to the tab strip, which renders outside this component and
  // has no other view of the save/publish lifecycle.
  useEffect(() => {
    if (!isContentReady) {
      return;
    }
    publishEditorChromeStatus({ publishedStatus, hasUnsyncedChanges });
  }, [publishedStatus, hasUnsyncedChanges, isContentReady]);

  const handleLoadGuideFromBackend = useCallback(
    (guide: JsonGuide, resourceName: string, stored: StoredGuide) => {
      reportGuideAction('load_from_library', { blockCount: guide.blocks?.length ?? 0 });
      editor.loadGuide(guide);
      trackLoadedGuide(guide, resourceName, stored);
      resetDetails();
      editor.markSaved();
    },
    [editor, trackLoadedGuide, resetDetails]
  );

  const defaultAuthorName = authorNameToWrite(backendSaveFlow.storedAuthor, { signedInName: currentUserAuthorName() });
  const storedTeam = (backendSaveFlow.storedAuthor as { team?: unknown } | undefined)?.team;

  // Open guide library
  const handleOpenGuideLibrary = useCallback(() => {
    reportGuideAction('open_library');
    setIsGuideLibraryOpen(true);
    backendGuides.refreshGuides();
  }, [backendGuides]);

  const { reportDiscardedRecording } = recordingActions;
  const { handleNewGuide } = guideOps;
  const startNewGuide = useCallback(
    (confirmed: boolean) => {
      reportGuideAction('new_guide', { confirmed });
      reportDiscardedRecording();
      handleNewGuide();
    },
    [reportDiscardedRecording, handleNewGuide]
  );

  // Handle new guide with smart warning logic
  const handleNewGuideClick = useCallback(() => {
    const currentGuide = editor.getGuide();
    const hasBlocksNow = currentGuide.blocks && currentGuide.blocks.length > 0;
    // Has content, and either never saved to backend or diverged from the last backend save
    const hasChanges = hasBlocksNow && (publishedStatus === 'not-saved' || hasUnsyncedChanges);

    if (hasChanges) {
      modals.open('newGuideConfirm');
    } else {
      startNewGuide(false);
    }
  }, [editor, publishedStatus, hasUnsyncedChanges, modals, startNewGuide]);

  // Modified form submit to handle section insertions, nested block edits, and conditional branch blocks
  const handleBlockFormSubmitWithSection = useCallback(
    (block: JsonBlock) => {
      reportBlockAction(isEditingExistingBlock ? 'edit' : 'add', { container: formContainer, blockType: block.type });
      if (editingConditionalBranchBlock) {
        // Editing a block within a conditional branch
        editor.updateConditionalBranchBlock(
          editingConditionalBranchBlock.conditionalId,
          editingConditionalBranchBlock.branch,
          editingConditionalBranchBlock.nestedIndex,
          block
        );
      } else if (editingNestedBlock) {
        // Editing a nested block in a section
        editor.updateNestedBlock(editingNestedBlock.sectionId, editingNestedBlock.nestedIndex, block);
      } else if (editingBlock) {
        editor.updateBlock(editingBlock.id, block);
      } else if (conditionalContext) {
        // Adding block to a conditional branch
        editor.addBlockToConditionalBranch(
          conditionalContext.conditionalId,
          conditionalContext.branch,
          block,
          conditionalContext.index
        );
      } else if (sectionContext) {
        editor.addBlockToSection(block, sectionContext.sectionId, sectionContext.index);
      } else {
        editor.addBlock(block, insertAtIndex);
      }
      // Close form and clear all editing state
      formState.closeBlockForm();
    },
    [
      editor,
      editingBlock,
      editingNestedBlock,
      editingConditionalBranchBlock,
      insertAtIndex,
      sectionContext,
      conditionalContext,
      formState,
      isEditingExistingBlock,
      formContainer,
    ]
  );

  const hasBlocks = state.blocks.length > 0;

  // ID is locked once it has been set (i.e. diverged from the default placeholder)
  const isIdLocked = state.guide.id !== DEFAULT_GUIDE_METADATA.id;

  const pinnedPreviews = useMemo(
    () =>
      pinnedPreviewTargets
        .map((t) => resolvePreviewTarget(state.blocks, t))
        .filter((t): t is PreviewTarget => t !== null)
        .map((target) => ({
          target,
          guide: buildPreviewGuideForTarget(state.guide, state.blocks, target),
        }))
        .filter((preview): preview is { target: PreviewTarget; guide: JsonGuide } => Boolean(preview.guide)),
    [pinnedPreviewTargets, state.guide, state.blocks]
  );

  // Invalid preview targets (deleted block, etc.) are dropped above. Nested pins use a stable
  // instance id so reordering does not swap preview content. Legacy index-only pins may still
  // mis-associate until the user toggles preview again. Orphan entries are pruned on the next toggle.

  // Track interactive progress for the full-guide preview so the header can render
  // the "Reset guide" button instead of BlockPreview rendering it inside the
  // content area (which would inject editor chrome into the rendered guide).
  const previewProgressKey = `block-editor://preview/${state.guide.id}`;
  const previewProgress = useGuidePreviewProgress(previewProgressKey);

  // The rocker fires both onChange and onClick for one press, so the ref dedupes the report.
  // It advances only on an accepted switch: leaving JSON mode with invalid JSON is refused.
  const reportedViewModeRef = useRef(state.viewMode);
  useEffect(() => {
    reportedViewModeRef.current = state.viewMode;
  }, [state.viewMode]);
  const { handleViewModeChange } = jsonMode;
  const handleSetViewMode = useCallback(
    (mode: ViewMode) => {
      if (handleViewModeChange(mode) && mode !== reportedViewModeRef.current) {
        reportedViewModeRef.current = mode;
        reportGuideAction('set_view_mode', { viewMode: mode });
      }
    },
    [handleViewModeChange]
  );

  const openModal = modals.open;
  const handleOpenTour = useCallback(() => {
    reportGuideAction('open_tour');
    openModal('tour');
  }, [openModal]);
  const handleOpenGuideDetails = useCallback(() => {
    reportGuideAction('open_details');
    openModal('guideDetails');
  }, [openModal]);

  const handleTitleCommit = useCallback(
    (title: string) => {
      editor.updateGuideMetadata({ title });
      if (!isIdLocked) {
        const existingNames = backendGuides.guides.map((g) => g.name);
        const newId = generateUniqueId(title, existingNames);
        editor.updateGuideMetadata({ id: newId });
      }
    },
    [editor, isIdLocked, backendGuides.guides]
  );

  return (
    <div
      className={styles.container}
      data-testid={testIds.blockEditor.container}
      data-embedded-guide-editor={embedded || undefined}
    >
      {/* Header */}
      <BlockEditorHeader
        guideTitle={state.guide.title}
        isDirty={state.isDirty}
        canSaveAsNew={backendSaveFlow.canSaveAsNew}
        publishedStatus={backendSaveFlow.publishedStatus}
        hasUnsyncedChanges={backendSaveFlow.hasUnsyncedChanges}
        viewMode={state.viewMode}
        onSetViewMode={handleSetViewMode}
        onTitleCommit={handleTitleCommit}
        onOpenTour={handleOpenTour}
        onOpenGuideLibrary={handleOpenGuideLibrary}
        onOpenGuideDetails={handleOpenGuideDetails}
        onOpenImport={() => modals.open('import')}
        onOpenImportMarkdown={() => modals.open('importMarkdown')}
        onCopy={() => {
          reportGuideAction('copy_json', { blockCount: state.blocks.length });
          guideOps.handleCopy();
        }}
        onDownload={() => {
          reportGuideAction('download_json', { blockCount: state.blocks.length });
          guideOps.handleDownload();
        }}
        onOpenGitHubPR={() => {
          reportGuideAction('open_github_pr', { blockCount: state.blocks.length });
          modals.open('githubPr');
        }}
        onSaveDraft={backendSaveFlow.performSaveDraft}
        onPostToBackend={backendSaveFlow.handlePostToBackend}
        onUnpublish={backendSaveFlow.performUnpublish}
        isPostingToBackend={backendGuides.isSaving || backendSaveFlow.isBusy}
        onNewGuide={handleNewGuideClick}
        isBackendAvailable={backendAvailable}
        hasBackendGuides={hasManageableBackendGuides(backendGuides)}
        hasBlocks={hasBlocks}
        isSelectionMode={selection.isSelectionMode}
        onToggleSelectionMode={() => {
          reportGuideAction('toggle_selection_mode');
          selection.toggleSelectionMode();
        }}
        hasPreviewProgress={previewProgress.hasProgress}
        onResetPreviewProgress={() => {
          reportGuideAction('reset_preview_progress');
          void previewProgress.reset();
        }}
        onUndo={() => {
          reportGuideAction('undo');
          editor.undo();
        }}
        onRedo={() => {
          reportGuideAction('redo');
          editor.redo();
        }}
        canUndo={editor.canUndo}
        canRedo={editor.canRedo}
        undoLabel={editor.undoLabel}
        redoLabel={editor.redoLabel}
      />

      {guideDetails.authorNotice && (
        <Alert
          severity="info"
          title={`Author set to ${guideDetails.authorNotice.name}`}
          onRemove={guideDetails.dismissAuthorNotice}
          data-testid={testIds.blockEditor.authorNotice}
        >
          {authorNoticeText(guideDetails.authorNotice)} Readers see this name.{' '}
          <Button
            size="sm"
            variant="secondary"
            onClick={handleOpenGuideDetails}
            data-testid={testIds.blockEditor.authorNoticeEdit}
          >
            Change author
          </Button>
        </Alert>
      )}

      <BlockEditorContent
        viewMode={state.viewMode}
        blocks={state.blocks}
        guide={editor.getGuide()}
        operations={blockOperations}
        hasBlocks={hasBlocks}
        styles={{
          content: styles.content,
          selectionControls: styles.selectionControls,
          selectionCount: styles.selectionCount,
          emptyState: styles.emptyState,
          emptyStateIcon: styles.emptyStateIcon,
          emptyStateText: styles.emptyStateText,
          blockPreviewContainer: styles.blockPreviewContainer,
        }}
        onMergeToMultistep={handleMergeToMultistep}
        onMergeToGuided={handleMergeToGuided}
        canMergeSelection={canMergeSelectedBlocks}
        onDeleteSelected={handleDeleteSelected}
        onClearSelection={selection.clearSelection}
        onLoadTemplate={() => {
          reportGuideAction('load_template');
          guideOps.handleLoadTemplate();
        }}
        onOpenTour={handleOpenTour}
        // JSON mode props (Phase 4)
        jsonModeState={jsonMode.jsonModeState}
        onJsonChange={jsonMode.handleJsonChange}
        jsonValidationErrors={jsonMode.jsonValidationErrors}
        isJsonValid={jsonMode.isJsonValid}
        canJsonUndo={jsonMode.canUndo}
        onJsonUndo={jsonMode.handleJsonUndo}
        pinnedPreviews={pinnedPreviews}
        canPreviewBlockType={canPreviewBlockType}
      />

      {/* Footer with add block button (only in edit mode) */}
      <BlockEditorFooter viewMode={state.viewMode} onBlockTypeSelect={handleBlockTypeSelect} />

      {state.viewMode === 'edit' && <HealthStatusBar blocks={state.blocks} />}

      {/* Modals */}
      <BlockEditorModals
        isModalOpen={modals.isOpen}
        closeModal={modals.close}
        guide={editor.getGuide()}
        isDirty={state.isDirty}
        hasBlocks={hasBlocks}
        onNewGuideConfirm={() => startNewGuide(true)}
        onImportGuide={(guide) => {
          reportGuideAction('import', { blockCount: guide.blocks?.length ?? 0 });
          guideOps.handleImportGuide(guide);
        }}
        onImportMarkdown={(blocks) => {
          reportGuideAction('import_markdown', { blockCount: blocks.length });
          editor.appendBlocks(blocks);
        }}
        authorName={guideDetails.details.authorName ?? defaultAuthorName}
        team={guideDetails.details.team ?? (typeof storedTeam === 'string' ? storedTeam : '')}
        authorPlaceholder={defaultAuthorName}
        onSaveGuideDetails={(changes) => {
          reportGuideAction('save_details');
          guideDetails.applyDetails(changes);
        }}
      />

      {/* Guide Library Modal */}
      <GuideLibraryModal
        isOpen={isGuideLibraryOpen}
        onClose={() => setIsGuideLibraryOpen(false)}
        guides={backendGuides.guides}
        isLoading={backendGuides.isLoading}
        error={backendGuides.error}
        readGuide={backendGuides.readGuide}
        onLoadGuide={handleLoadGuideFromBackend}
        onDeleteGuide={async (name) => {
          await backendGuides.deleteGuide(name);
          reportGuideAction('delete_from_library');
          backendSaveFlow.forgetDeletedGuide(name);
        }}
        onRefresh={backendGuides.refreshGuides}
      />

      {/* Block form modal - kept separate due to complex editing state dependencies */}
      {isBlockFormOpen && editingBlockType && (
        <ChoiceInputsProvider blocks={state.blocks.map((item) => item.block)}>
          <BlockFormModal
            blockType={editingBlockType}
            initialData={editingConditionalBranchBlock?.block ?? editingNestedBlock?.block ?? editingBlock?.block}
            onSubmit={handleBlockFormSubmitWithSection}
            onSubmitAndRecord={editingBlockType === 'section' ? handleSubmitAndStartRecording : undefined}
            onCancel={handleBlockFormCancel}
            isEditing={isEditingExistingBlock}
            onSplitToBlocks={
              (editingBlockType === 'multistep' || editingBlockType === 'guided') &&
              (editingBlock || editingNestedBlock || editingConditionalBranchBlock)
                ? conversionHandlers.handleSplitToBlocks
                : undefined
            }
            onConvertType={
              (editingBlockType === 'multistep' || editingBlockType === 'guided') &&
              (editingBlock || editingNestedBlock || editingConditionalBranchBlock)
                ? conversionHandlers.handleConvertType
                : undefined
            }
            onSwitchBlockType={
              editingBlock || editingNestedBlock || editingConditionalBranchBlock
                ? conversionHandlers.handleSwitchBlockType
                : undefined
            }
          />
        </ChoiceInputsProvider>
      )}

      {/* Record mode overlay for section/conditional recording */}
      {(recordingIntoSection || recordingIntoConditionalBranch) && (
        <RecordModeOverlay
          isRecording={actionRecorder.isRecording}
          stepCount={actionRecorder.recordedSteps.length}
          onStop={handleStopRecording}
          sectionName={
            recordingIntoSection
              ? state.blocks.find((b) => b.id === recordingIntoSection)?.block.type === 'section'
                ? ((state.blocks.find((b) => b.id === recordingIntoSection)?.block as { title?: string }).title ??
                  'Section')
                : 'Section'
              : `Conditional branch (${recordingIntoConditionalBranch?.branch === 'whenTrue' ? 'pass' : 'fail'})`
          }
          startingUrl={recordingStartUrl ?? undefined}
          pendingMultiStepCount={actionRecorder.pendingGroupSteps.length}
          isGroupingMultiStep={actionRecorder.activeModal !== null}
          isMultiStepGroupingEnabled={isSectionMultiStepGroupingEnabled}
          onToggleMultiStepGrouping={() => setIsSectionMultiStepGroupingEnabled((prev) => !prev)}
          formCaptureElement={actionRecorder.formCaptureElement}
          poorStepCount={poorStepCount}
        />
      )}

      {recordingActions.poorStepReview && (
        <PoorSelectorReviewModal
          {...recordingActions.poorStepReview}
          onKeep={recordingActions.keepPoorStep}
          onDrop={recordingActions.dropPoorStep}
        />
      )}

      {/* Notification Modals */}
      <ConfirmModal
        isOpen={backendSaveFlow.confirmModal.isOpen}
        title="Overwrite existing guide?"
        message={
          <>
            <p>
              A guide named <strong>&quot;{backendSaveFlow.confirmModal.existingTitle}&quot;</strong> (
              {backendSaveFlow.confirmModal.resourceName}) already exists.
            </p>
            <p>Do you want to overwrite it?</p>
            <p style={{ marginTop: '16px', fontSize: '0.9em', color: '#888' }}>
              Click Cancel to change your guide&apos;s title or ID to create a new guide instead.
            </p>
          </>
        }
        variant="destructive"
        onConfirm={backendSaveFlow.confirmModal.onConfirm}
        onCancel={backendSaveFlow.closeConfirmModal}
      />
    </div>
  );
}

/**
 * Block-based JSON guide editor with context provider.
 */
export function BlockEditor(props: BlockEditorProps) {
  return (
    <BlockEditorContextProvider>
      <BlockEditorInner {...props} />
    </BlockEditorContextProvider>
  );
}

// Add display name for debugging
BlockEditor.displayName = 'BlockEditor';
BlockEditorInner.displayName = 'BlockEditorInner';
