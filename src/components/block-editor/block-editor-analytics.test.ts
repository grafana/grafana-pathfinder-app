import { reportAppInteraction, UserInteraction } from '../../lib/analytics';
import { setFaroUserActionAttributes, withFaroUserAction } from '../../lib/faro';
import {
  branchBlockType,
  reportBlockAction,
  reportGuideAction,
  reportRecording,
  rootBlockType,
  saveSpanOutcome,
  sectionBlockType,
  trackBlockEditorSave,
} from './block-editor-analytics';
import type { EditorBlock } from './types';

jest.mock('../../lib/analytics', () => ({
  ...jest.requireActual('../../lib/analytics'),
  reportAppInteraction: jest.fn(),
}));
jest.mock('../../lib/faro', () => ({
  setFaroUserActionAttributes: jest.fn(),
  withFaroUserAction: jest.fn((_name, _attributes, work) => work()),
}));

const report = jest.mocked(reportAppInteraction);
const faroAction = jest.mocked(withFaroUserAction);

beforeEach(() => {
  report.mockClear();
  faroAction.mockClear();
});

describe('block action events', () => {
  it('reports block types in snake_case and leaves out what was not given', () => {
    reportBlockAction('switch_type', { container: 'section', blockType: 'code-block', targetType: 'terminal-connect' });

    expect(report).toHaveBeenCalledWith(UserInteraction.BlockEditorBlockAction, {
      action: 'switch_type',
      container: 'section',
      block_type: 'code_block',
      target_type: 'terminal_connect',
    });
  });

  it('carries counts for bulk actions', () => {
    reportBlockAction('bulk_delete', { blockCount: 3 });

    expect(report).toHaveBeenCalledWith(UserInteraction.BlockEditorBlockAction, {
      action: 'bulk_delete',
      block_count: 3,
    });
  });
});

it('reports guide actions with only the properties given', () => {
  reportGuideAction('set_view_mode', { viewMode: 'json' });
  reportGuideAction('new_guide', { confirmed: false });

  expect(report).toHaveBeenNthCalledWith(1, UserInteraction.BlockEditorGuideAction, {
    action: 'set_view_mode',
    view_mode: 'json',
  });
  expect(report).toHaveBeenNthCalledWith(2, UserInteraction.BlockEditorGuideAction, {
    action: 'new_guide',
    confirmed: false,
  });
});

it('reports a zero step count when a recording stops empty', () => {
  reportRecording('stopped', 'conditional', 0);

  expect(report).toHaveBeenCalledWith(UserInteraction.BlockEditorRecording, {
    action: 'stopped',
    target: 'conditional',
    step_count: 0,
  });
});

describe('trackBlockEditorSave', () => {
  const context = { previousStatus: 'not-saved' as const, blockCount: 2 };

  it('runs backend work as a critical Faro span under its own name and reports one event after it', async () => {
    const result = await trackBlockEditorSave('publish', context, (tracker) =>
      tracker.request('save', async () => ({ outcome: 'ok' as const }), saveSpanOutcome)
    );

    expect(result).toEqual({ outcome: 'ok' });
    expect(faroAction).toHaveBeenCalledWith(
      'pathfinder_block_editor_save_request',
      { action: 'publish', phase: 'save' },
      expect.any(Function),
      undefined,
      { critical: true, outcomeFrom: saveSpanOutcome }
    );
    expect(report).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith(UserInteraction.BlockEditorSave, {
      action: 'publish',
      outcome: 'ok',
      previous_status: 'not_saved',
      block_count: 2,
      overwrite_prompt: false,
      duration_ms: expect.any(Number),
    });
  });

  it('counts only time inside spans, so a wait on the author is left out of the duration', async () => {
    const now = jest.spyOn(performance, 'now');
    // save span 0→40, prompt wait, overwrite span 5000→5060
    now.mockReturnValueOnce(0).mockReturnValueOnce(40).mockReturnValueOnce(5000).mockReturnValueOnce(5060);

    await trackBlockEditorSave('save_draft', context, async (tracker) => {
      await tracker.request(
        'save',
        async () => tracker.overwritePromptShown(),
        () => 'ok'
      );
      return tracker.request('overwrite', async () => ({ outcome: 'ok' as const }), saveSpanOutcome);
    });

    expect(setFaroUserActionAttributes).toHaveBeenCalledWith({ phase: 'check' });
    expect(faroAction.mock.calls.map(([, attributes]) => attributes.phase)).toEqual(['save', 'overwrite']);
    expect(report).toHaveBeenCalledWith(
      UserInteraction.BlockEditorSave,
      expect.objectContaining({ overwrite_prompt: true, duration_ms: 100 })
    );
    now.mockRestore();
  });

  it('adds the HTTP status of a failed save', async () => {
    await trackBlockEditorSave('save_draft', context, async () => ({ outcome: 'error', httpStatus: 403 }));

    expect(report).toHaveBeenCalledWith(
      UserInteraction.BlockEditorSave,
      expect.objectContaining({ outcome: 'error', http_status: 403 })
    );
  });

  it('reports an error when the save throws, and rethrows', async () => {
    await expect(
      trackBlockEditorSave('unpublish', context, async () => {
        throw new Error('boom');
      })
    ).rejects.toThrow('boom');

    expect(report).toHaveBeenCalledWith(
      UserInteraction.BlockEditorSave,
      expect.objectContaining({ action: 'unpublish', outcome: 'error' })
    );
  });

  it.each([
    ['ok', 'ok'],
    ['cancelled', 'cancelled'],
    ['rejected', 'error'],
    ['guide_deleted', 'error'],
    ['name_conflict', 'error'],
  ] as const)('stamps a %s result as %s on its span', (outcome, expected) => {
    expect(saveSpanOutcome({ outcome })).toBe(expected);
  });
});

describe('block type lookups', () => {
  const blocks = [
    { id: 'a', block: { type: 'markdown', content: '' } },
    { id: 's', block: { type: 'section', blocks: [{ type: 'quiz' }] } },
    { id: 'c', block: { type: 'conditional', conditions: [], whenTrue: [{ type: 'video' }], whenFalse: [] } },
  ] as unknown as EditorBlock[];

  it('finds root, section and branch block types', () => {
    expect(rootBlockType(blocks, 'a')).toBe('markdown');
    expect(sectionBlockType(blocks, 's', 0)).toBe('quiz');
    expect(branchBlockType(blocks, 'c', 'whenTrue', 0)).toBe('video');
  });

  it('returns undefined for a missing block or the wrong container', () => {
    expect(rootBlockType(blocks, 'missing')).toBeUndefined();
    expect(sectionBlockType(blocks, 'a', 0)).toBeUndefined();
    expect(branchBlockType(blocks, 'c', 'whenFalse', 0)).toBeUndefined();
  });
});
