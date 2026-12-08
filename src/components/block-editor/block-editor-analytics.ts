import { reportAppInteraction, UserInteraction } from '../../lib/analytics';
import { toAnalyticsValue } from '../../lib/analytics-values';
import { setFaroUserActionAttributes, withFaroUserAction } from '../../lib/faro';
import { TELEMETRY_ACTIONS, type UserActionOutcome } from '../../lib/telemetry/types';
import { isConditionalBlock, isSectionBlock } from '../../types/json-guide.types';
import type { EditorBlock, ViewMode } from './types';

export type BlockContainer = 'root' | 'section' | 'conditional';

export type BlockAction =
  | 'add'
  | 'edit'
  | 'cancel_form'
  | 'delete'
  | 'bulk_delete'
  | 'duplicate'
  | 'move'
  | 'nest'
  | 'unnest'
  | 'merge'
  | 'split'
  | 'switch_type'
  | 'preview'
  | 'set_author_note';

export type GuideAction =
  | 'new_guide'
  | 'import'
  | 'load_template'
  | 'copy_json'
  | 'download_json'
  | 'open_library'
  | 'load_from_library'
  | 'delete_from_library'
  | 'open_github_pr'
  | 'open_tour'
  | 'open_details'
  | 'save_details'
  | 'undo'
  | 'redo'
  | 'toggle_selection_mode'
  | 'reset_preview_progress'
  | 'set_view_mode';

export type SaveAction = 'save_draft' | 'publish' | 'unpublish';

/** `rejected` is a client-side validation refusal; `guide_deleted` and `name_conflict` are the handled 404 and 409. */
export type SaveOutcome = 'ok' | 'error' | 'cancelled' | 'rejected' | 'guide_deleted' | 'name_conflict';

export interface SaveResult {
  outcome: SaveOutcome;
  httpStatus?: number;
}

export interface SaveContext {
  previousStatus: 'not-saved' | 'draft' | 'published';
  blockCount: number;
}

type Properties = Record<string, string | number | boolean>;

function defined(properties: Record<string, string | number | boolean | undefined>): Properties {
  return Object.fromEntries(Object.entries(properties).filter(([, value]) => value !== undefined)) as Properties;
}

export function reportBlockEditorOpened(properties: { embedded: boolean; restoredDraft: boolean }): void {
  reportAppInteraction(UserInteraction.BlockEditorOpened, {
    embedded: properties.embedded,
    restored_draft: properties.restoredDraft,
  });
}

export function reportBlockAction(
  action: BlockAction,
  properties: {
    container?: BlockContainer;
    blockType?: string;
    targetType?: string;
    blockCount?: number;
    isEditing?: boolean;
  } = {}
): void {
  reportAppInteraction(
    UserInteraction.BlockEditorBlockAction,
    defined({
      action,
      container: properties.container,
      block_type: properties.blockType && toAnalyticsValue(properties.blockType),
      target_type: properties.targetType && toAnalyticsValue(properties.targetType),
      block_count: properties.blockCount,
      is_editing: properties.isEditing,
    })
  );
}

export function reportGuideAction(
  action: GuideAction,
  properties: { viewMode?: ViewMode; blockCount?: number; confirmed?: boolean } = {}
): void {
  reportAppInteraction(
    UserInteraction.BlockEditorGuideAction,
    defined({
      action,
      view_mode: properties.viewMode,
      block_count: properties.blockCount,
      confirmed: properties.confirmed,
    })
  );
}

export function reportRecording(
  action: 'started' | 'stopped' | 'discarded',
  target: Exclude<BlockContainer, 'root'>,
  stepCount?: number
): void {
  reportAppInteraction(UserInteraction.BlockEditorRecording, defined({ action, target, step_count: stepCount }));
}

function toUserActionOutcome({ outcome }: SaveResult): UserActionOutcome {
  return outcome === 'ok' || outcome === 'cancelled' ? outcome : 'error';
}

export interface SaveTracker {
  /**
   * Runs one stretch of backend work as a critical Faro span. Only time spent
   * here counts towards the save's `duration_ms`, so a wait on the author must
   * stay outside it.
   */
  request: <T>(
    phase: 'save' | 'overwrite',
    work: () => Promise<T>,
    outcomeOf: (result: T) => UserActionOutcome
  ) => Promise<T>;
  /** Call inside the `save` span when it stops to ask the author about an overwrite. */
  overwritePromptShown: () => void;
}

export const saveSpanOutcome = toUserActionOutcome;

/**
 * Reports one analytics event per save, after its Faro spans have ended, so the
 * mirror is never attached to a span that already timed out.
 */
export async function trackBlockEditorSave(
  action: SaveAction,
  context: SaveContext,
  work: (tracker: SaveTracker) => Promise<SaveResult>
): Promise<SaveResult> {
  let backendMs = 0;
  let overwritePrompt = false;
  const tracker: SaveTracker = {
    request: (phase, run, outcomeOf) =>
      withFaroUserAction(
        TELEMETRY_ACTIONS.blockEditorSaveRequest,
        { action, phase },
        async () => {
          const started = performance.now();
          try {
            return await run();
          } finally {
            backendMs += performance.now() - started;
          }
        },
        undefined,
        { critical: true, outcomeFrom: outcomeOf }
      ),
    overwritePromptShown: () => {
      overwritePrompt = true;
      setFaroUserActionAttributes({ phase: 'check' });
    },
  };

  let result: SaveResult = { outcome: 'error' };
  try {
    result = await work(tracker);
    return result;
  } finally {
    reportAppInteraction(
      UserInteraction.BlockEditorSave,
      defined({
        action,
        outcome: result.outcome,
        previous_status: toAnalyticsValue(context.previousStatus),
        block_count: context.blockCount,
        overwrite_prompt: overwritePrompt,
        duration_ms: Math.round(backendMs),
        http_status: result.httpStatus,
      })
    );
  }
}

export function rootBlockType(blocks: EditorBlock[], blockId: string): string | undefined {
  return blocks.find((entry) => entry.id === blockId)?.block.type;
}

export function sectionBlockType(blocks: EditorBlock[], sectionId: string, nestedIndex: number): string | undefined {
  const section = blocks.find((entry) => entry.id === sectionId)?.block;
  return section && isSectionBlock(section) ? section.blocks[nestedIndex]?.type : undefined;
}

export function branchBlockType(
  blocks: EditorBlock[],
  conditionalId: string,
  branch: 'whenTrue' | 'whenFalse',
  nestedIndex: number
): string | undefined {
  const conditional = blocks.find((entry) => entry.id === conditionalId)?.block;
  return conditional && isConditionalBlock(conditional) ? conditional[branch][nestedIndex]?.type : undefined;
}
