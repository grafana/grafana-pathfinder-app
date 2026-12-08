jest.mock('@openfeature/react-sdk', () => require('../../test-utils/openfeature-mock').createReactSdkMock());
jest.mock('../../lib/analytics', () => ({
  ...jest.requireActual('../../lib/analytics'),
  reportAppInteraction: jest.fn(),
}));

jest.mock('./BlockJsonEditor', () => ({
  BlockJsonEditor: ({ jsonText, onJsonChange }: { jsonText: string; onJsonChange: (json: string) => void }) => (
    <textarea aria-label="Guide JSON" value={jsonText} onChange={(event) => onJsonChange(event.target.value)} />
  ),
}));

import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';

import { reportAppInteraction, UserInteraction } from '../../lib/analytics';
import { StorageKeys } from '../../lib/storage-keys';
import { testIds } from '../../constants/testIds';
import { BlockEditor } from './BlockEditor';
import { resetEditorChromeStatus } from './editor-chrome-status';

const report = jest.mocked(reportAppInteraction);

describe('BlockEditor analytics', () => {
  beforeEach(() => {
    localStorage.clear();
    resetEditorChromeStatus();
    report.mockClear();
  });

  it('reports the editor opening once, without a restored draft', () => {
    const { rerender } = render(<BlockEditor />);
    rerender(<BlockEditor />);

    const opened = report.mock.calls.filter(([type]) => type === UserInteraction.BlockEditorOpened);
    expect(opened).toEqual([[UserInteraction.BlockEditorOpened, { embedded: false, restored_draft: false }]]);
  });

  it('reports a restored draft and the embedded surface', () => {
    localStorage.setItem(
      StorageKeys.BLOCK_EDITOR_STATE,
      JSON.stringify({
        guide: { id: 'restored-guide', title: 'Restored guide', blocks: [] },
        blockIds: [],
        savedAt: new Date().toISOString(),
        version: 2,
      })
    );

    render(<BlockEditor embedded />);

    expect(report).toHaveBeenCalledWith(UserInteraction.BlockEditorOpened, { embedded: true, restored_draft: true });
  });

  it('reports loading the template and one view mode change per press', () => {
    render(<BlockEditor />);

    fireEvent.click(screen.getByTestId(testIds.blockEditor.loadTemplateButton));
    fireEvent.click(screen.getAllByRole('radio', { name: 'JSON' })[0]!);

    expect(report).toHaveBeenCalledWith(UserInteraction.BlockEditorGuideAction, { action: 'load_template' });
    const viewModeReports = report.mock.calls.filter(([, properties]) => properties?.action === 'set_view_mode');
    expect(viewModeReports).toEqual([
      [UserInteraction.BlockEditorGuideAction, { action: 'set_view_mode', view_mode: 'json' }],
    ]);
  });

  it('does not report a view mode switch that invalid JSON refused, and reports it once the JSON is fixed', () => {
    render(<BlockEditor />);
    fireEvent.click(screen.getByTestId(testIds.blockEditor.loadTemplateButton));
    const press = (name: string) => fireEvent.click(screen.getAllByRole('radio', { name })[0]!);
    const reportedModes = () =>
      report.mock.calls
        .filter(([, properties]) => properties?.action === 'set_view_mode')
        .map(([, properties]) => properties?.view_mode);

    press('JSON');
    const textarea = () => screen.getByLabelText('Guide JSON') as HTMLTextAreaElement;
    const validJson = textarea().value;
    fireEvent.change(textarea(), { target: { value: '{ not json' } });
    press('Edit');
    press('Edit');

    expect(reportedModes()).toEqual(['json']);

    fireEvent.change(textarea(), { target: { value: validJson } });
    press('Edit');

    expect(reportedModes()).toEqual(['json', 'edit']);
  });

  it('does not count a stored draft that failed to restore', () => {
    localStorage.setItem(
      StorageKeys.BLOCK_EDITOR_STATE,
      JSON.stringify({ guide: { id: 'broken-guide', title: 'Broken guide' }, version: 2 })
    );
    const errSpy = jest.spyOn(console, 'error').mockImplementation();

    render(<BlockEditor />);

    const opened = report.mock.calls.filter(([type]) => type === UserInteraction.BlockEditorOpened);
    expect(opened).toEqual([[UserInteraction.BlockEditorOpened, { embedded: false, restored_draft: false }]]);
    errSpy.mockRestore();
  });

  it('reports the active recording as discarded when a new guide clears it', async () => {
    localStorage.setItem(
      StorageKeys.BLOCK_EDITOR_RECORDING_STATE,
      JSON.stringify({
        recordingIntoSection: 'section-1',
        recordingIntoConditionalBranch: null,
        recordingStartUrl: 'http://localhost/',
        recordedSteps: [
          { action: 'button', selector: '[data-testid="a"]', description: 'A' },
          { action: 'button', selector: '[data-testid="b"]', description: 'B' },
        ],
        savedAt: new Date().toISOString(),
      })
    );
    render(<BlockEditor />);
    report.mockClear();

    fireEvent.click(screen.getByTestId(testIds.blockEditor.moreActionsButton));
    fireEvent.click(await screen.findByTestId(testIds.blockEditor.newGuideButton));

    expect(report.mock.calls).toEqual([
      [UserInteraction.BlockEditorGuideAction, { action: 'new_guide', confirmed: false }],
      [UserInteraction.BlockEditorRecording, { action: 'discarded', target: 'section', step_count: 2 }],
    ]);
    expect(localStorage.getItem(StorageKeys.BLOCK_EDITOR_RECORDING_STATE)).toBeNull();
  });
});
