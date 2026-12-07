jest.mock('@openfeature/react-sdk', () => require('../../test-utils/openfeature-mock').createReactSdkMock());
jest.mock('../../lib/analytics', () => ({
  ...jest.requireActual('../../lib/analytics'),
  reportAppInteraction: jest.fn(),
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
});
