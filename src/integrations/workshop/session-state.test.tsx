import React from 'react';
import { render } from '@testing-library/react';

import { isLiveSessionActive } from '../../global-state/live-session';
import { SessionManager } from './session-manager';
import { SessionProvider } from './session-state';

jest.mock('../../hooks', () => ({ usePathfinderPluginConfig: () => ({ config: {} }) }));

it('reports a live session only while its provider is mounted', () => {
  const isActive = jest.spyOn(SessionManager.prototype, 'isActive').mockReturnValue(false);
  const { unmount } = render(<SessionProvider>content</SessionProvider>);
  expect(isLiveSessionActive()).toBe(false);

  isActive.mockReturnValue(true);
  expect(isLiveSessionActive()).toBe(true);

  unmount();
  expect(isLiveSessionActive()).toBe(false);
});
