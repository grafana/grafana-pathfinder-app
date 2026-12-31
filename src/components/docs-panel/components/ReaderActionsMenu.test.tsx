import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { ReaderActionsMenu } from './ReaderActionsMenu';
import { panelModeManager, type PanelMode } from '../../../global-state/panel-mode';
import { testIds } from '../../../constants/testIds';

const { innerWidth } = window;

beforeEach(() => {
  window.innerWidth = 479;
});
afterEach(() => {
  window.innerWidth = innerWidth;
  jest.restoreAllMocks();
});

it.each<[PanelMode, number]>([
  ['sidebar', 0],
  ['floating', 1],
  ['fullscreen', 1],
])('on a small viewport in %s mode, offers %i pop out or dock items', (mode, count) => {
  jest.spyOn(panelModeManager, 'getMode').mockReturnValue(mode);
  render(<ReaderActionsMenu />);

  fireEvent.click(screen.getByTestId(testIds.docsPanel.milestoneMoreActionsButton));

  expect(screen.queryAllByTestId(testIds.docsPanel.popOutButton)).toHaveLength(count);
});
