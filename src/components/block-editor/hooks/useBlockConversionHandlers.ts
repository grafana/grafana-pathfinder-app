/**
 * useBlockConversionHandlers Hook
 *
 * Handles block type conversions including:
 * - Splitting multistep/guided blocks into individual interactive blocks
 * - Converting between multistep and guided types
 * - Switching any block to a different type
 *
 * Extracted from BlockEditor to reduce component complexity.
 */

import { useCallback } from 'react';
import { getAppEvents } from '@grafana/runtime';
import type { BlockType, JsonBlock, EditorBlock } from '../types';
import type { JsonInteractiveBlock, JsonMultistepBlock, JsonGuidedBlock } from '../../../types/json-guide.types';
import { convertBlockType } from '../utils/block-conversion';
import { stepGuidedToMultistep, stepMultistepToGuided } from '../utils/stepFieldMapping';
import type { NestedBlockEditingState, ConditionalBranchEditingState } from './useBlockFormState';
import { logger } from '../../../lib/logging';
import { reportBlockAction } from '../block-editor-analytics';

function notifyConversionFailure(error: unknown): void {
  logger.error('Failed to convert block type', { error });
  getAppEvents().publish({
    type: 'alert-error',
    payload: ['Conversion failed', 'Could not convert to the selected block type.'],
  });
}

/**
 * Minimal interface for editor functionality needed by this hook.
 */
export interface ConversionEditorInterface {
  /** Current editor state */
  state: {
    blocks: EditorBlock[];
  };
  /** Remove a root-level block */
  removeBlock: (id: string) => void;
  /** Add a block at an index */
  addBlock: (block: JsonBlock, index?: number) => string;
  /** Add a block to a section */
  addBlockToSection: (block: JsonBlock, sectionId: string, index?: number) => void;
  /** Delete a nested block from a section */
  deleteNestedBlock: (sectionId: string, index: number) => void;
  /** Update a root-level block */
  updateBlock: (id: string, block: JsonBlock) => void;
  /** Update a nested block in a section */
  updateNestedBlock: (sectionId: string, index: number, block: JsonBlock) => void;
  /** Update a block in a conditional branch */
  updateConditionalBranchBlock: (
    conditionalId: string,
    branch: 'whenTrue' | 'whenFalse',
    index: number,
    block: JsonBlock
  ) => void;
}

/**
 * Form state interface needed by this hook.
 */
export interface ConversionFormStateInterface {
  /** Currently editing root-level block */
  editingBlock: EditorBlock | null;
  /** Currently editing nested block in section */
  editingNestedBlock: NestedBlockEditingState | null;
  /** Currently editing block in conditional branch */
  editingConditionalBranchBlock: ConditionalBranchEditingState | null;
  /** Close the form */
  closeBlockForm: () => void;
  /** Update the editing block type */
  setEditingBlockType: (type: BlockType | null) => void;
  /** Update the editing block state */
  setEditingBlock: (block: EditorBlock | null) => void;
  /** Update the nested block editing state */
  setEditingNestedBlock: (state: NestedBlockEditingState | null) => void;
  /** Update the conditional branch block editing state */
  setEditingConditionalBranchBlock: (state: ConditionalBranchEditingState | null) => void;
}

/**
 * Options for useBlockConversionHandlers hook.
 */
export interface UseBlockConversionHandlersOptions {
  /** Editor instance for block operations */
  editor: ConversionEditorInterface;
  /** Form state for managing editing context */
  formState: ConversionFormStateInterface;
}

/**
 * Return type for useBlockConversionHandlers hook.
 */
export interface UseBlockConversionHandlersReturn {
  /** Split a multistep/guided block into individual interactive blocks */
  handleSplitToBlocks: () => void;
  /** Convert between multistep and guided types */
  handleConvertType: (newType: 'multistep' | 'guided') => void;
  /** Switch any block to a different type */
  handleSwitchBlockType: (newType: BlockType) => void;
}

/**
 * Handles block type conversions.
 * Encapsulates all conversion logic extracted from BlockEditor.
 */
export function useBlockConversionHandlers(
  options: UseBlockConversionHandlersOptions
): UseBlockConversionHandlersReturn {
  const { editor, formState } = options;
  const {
    editingBlock,
    editingNestedBlock,
    editingConditionalBranchBlock,
    closeBlockForm,
    setEditingBlockType,
    setEditingBlock,
    setEditingNestedBlock,
    setEditingConditionalBranchBlock,
  } = formState;

  // Split multistep/guided block into individual interactive blocks
  const handleSplitToBlocks = useCallback(() => {
    // Check if we're editing a root-level or nested block
    const blockData = editingNestedBlock?.block ?? editingBlock?.block;
    if (!blockData || (blockData.type !== 'multistep' && blockData.type !== 'guided')) {
      return;
    }

    const steps = (blockData as JsonMultistepBlock | JsonGuidedBlock).steps;
    if (!steps || steps.length === 0) {
      return;
    }

    // Convert steps to interactive blocks
    const interactiveBlocks: JsonInteractiveBlock[] = steps.map((step) => ({
      type: 'interactive',
      action: step.action,
      reftarget: step.reftarget,
      content: step.tooltip || step.description || `${step.action} on element`,
      ...(step.targetvalue && { targetvalue: step.targetvalue }),
    }));

    if (editingNestedBlock) {
      // Nested block - replace within section
      const { sectionId, nestedIndex } = editingNestedBlock;
      // Delete the original block, then add the new ones at the same position
      editor.deleteNestedBlock(sectionId, nestedIndex);
      // Add in reverse order so they end up in correct sequence
      interactiveBlocks.reverse().forEach((block) => {
        editor.addBlockToSection(block, sectionId, nestedIndex);
      });
    } else if (editingBlock) {
      // Root-level block - replace at same position
      const blockIndex = editor.state.blocks.findIndex((b) => b.id === editingBlock.id);
      if (blockIndex !== -1) {
        // Remove the original
        editor.removeBlock(editingBlock.id);
        // Add the new blocks at the same position
        interactiveBlocks.forEach((block, i) => {
          editor.addBlock(block, blockIndex + i);
        });
      }
    }

    reportBlockAction('split', {
      container: editingNestedBlock ? 'section' : 'root',
      blockType: blockData.type,
      blockCount: interactiveBlocks.length,
    });
    closeBlockForm();
  }, [editingBlock, editingNestedBlock, editor, closeBlockForm]);

  const handleConvertType = useCallback(
    (newType: 'multistep' | 'guided') => {
      const blockData = editingConditionalBranchBlock?.block ?? editingNestedBlock?.block ?? editingBlock?.block;
      if (!blockData || (blockData.type !== 'multistep' && blockData.type !== 'guided')) {
        return;
      }

      try {
        const currentBlock = blockData as JsonMultistepBlock | JsonGuidedBlock;
        const convertedBlock = {
          ...convertBlockType(currentBlock, newType),
          steps:
            newType === 'guided'
              ? currentBlock.steps.map(stepMultistepToGuided)
              : currentBlock.steps.map(stepGuidedToMultistep),
        } as JsonMultistepBlock | JsonGuidedBlock;

        if (editingConditionalBranchBlock) {
          editor.updateConditionalBranchBlock(
            editingConditionalBranchBlock.conditionalId,
            editingConditionalBranchBlock.branch,
            editingConditionalBranchBlock.nestedIndex,
            convertedBlock
          );
        } else if (editingNestedBlock) {
          editor.updateNestedBlock(editingNestedBlock.sectionId, editingNestedBlock.nestedIndex, convertedBlock);
        } else if (editingBlock) {
          editor.updateBlock(editingBlock.id, convertedBlock);
        }

        reportBlockAction('switch_type', {
          container: editingConditionalBranchBlock ? 'conditional' : editingNestedBlock ? 'section' : 'root',
          blockType: blockData.type,
          targetType: newType,
        });
        closeBlockForm();
      } catch (error) {
        notifyConversionFailure(error);
      }
    },
    [editingBlock, editingNestedBlock, editingConditionalBranchBlock, editor, closeBlockForm]
  );

  // Switch any block to a different type
  const handleSwitchBlockType = useCallback(
    (newType: BlockType) => {
      const sourceBlock = editingConditionalBranchBlock?.block ?? editingNestedBlock?.block ?? editingBlock?.block;
      if (!sourceBlock) {
        logger.warn('handleSwitchBlockType called with no active block');
        return;
      }

      try {
        const convertedBlock = convertBlockType(sourceBlock, newType);

        // Update in-place based on context
        if (editingConditionalBranchBlock) {
          editor.updateConditionalBranchBlock(
            editingConditionalBranchBlock.conditionalId,
            editingConditionalBranchBlock.branch,
            editingConditionalBranchBlock.nestedIndex,
            convertedBlock
          );
          setEditingConditionalBranchBlock({
            ...editingConditionalBranchBlock,
            block: convertedBlock,
          });
        } else if (editingNestedBlock) {
          editor.updateNestedBlock(editingNestedBlock.sectionId, editingNestedBlock.nestedIndex, convertedBlock);
          setEditingNestedBlock({
            ...editingNestedBlock,
            block: convertedBlock,
          });
        } else if (editingBlock) {
          editor.updateBlock(editingBlock.id, convertedBlock);
          setEditingBlock({
            ...editingBlock,
            block: convertedBlock,
          });
        }

        reportBlockAction('switch_type', {
          container: editingConditionalBranchBlock ? 'conditional' : editingNestedBlock ? 'section' : 'root',
          blockType: sourceBlock.type,
          targetType: newType,
        });
        // Update block type - triggers form remount via key prop change
        setEditingBlockType(newType);
      } catch (error) {
        notifyConversionFailure(error);
      }
    },
    [
      editingBlock,
      editingNestedBlock,
      editingConditionalBranchBlock,
      editor,
      setEditingBlock,
      setEditingBlockType,
      setEditingConditionalBranchBlock,
      setEditingNestedBlock,
    ]
  );

  return {
    handleSplitToBlocks,
    handleConvertType,
    handleSwitchBlockType,
  };
}
