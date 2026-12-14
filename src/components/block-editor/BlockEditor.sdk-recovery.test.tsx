jest.mock('@openfeature/react-sdk', () => require('../../test-utils/openfeature-mock').createReactSdkMock());
jest.mock('@grafana/runtime', () => ({
  ...jest.requireActual('@grafana/runtime'),
  getBackendSrv: jest.fn(),
}));

import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { config, getBackendSrv } from '@grafana/runtime';
import { of, throwError } from 'rxjs';
import { testIds } from '../../constants/testIds';
import { SDK_BACKEND_RETRY_DELAY_MS } from '../../lib/backend-routes';
import { BlockEditor } from './BlockEditor';

it('shows Save automatically when SDK health recovers, preserving the open draft', async () => {
  jest.useFakeTimers();
  localStorage.clear();
  const namespace = config.namespace;
  const toggles = config.featureToggles;
  config.namespace = 'default';
  config.featureToggles = {
    'appplugins.loadAppManifest': true,
    'appplugins.registerAPIServer': true,
  } as typeof config.featureToggles;
  let healthy = false;
  const fetch = jest.fn(({ url }: { url: string }) => {
    if (url.endsWith('/health')) {
      return healthy ? of({ data: { status: 'ok' } }) : throwError(() => ({ status: 503 }));
    }
    return of({ data: { capability: { available: true }, guides: [] } });
  });
  jest
    .mocked(getBackendSrv)
    .mockReturnValue({ fetch, get: jest.fn().mockResolvedValue({}) } as unknown as ReturnType<typeof getBackendSrv>);
  try {
    render(
      <BlockEditor
        initialGuide={{
          id: 'unsaved-draft',
          title: 'Keep my draft',
          blocks: [{ type: 'markdown', content: 'Draft content' }],
        }}
      />
    );
    await act(async () => {});
    expect(screen.queryByTestId(testIds.blockEditor.saveDraftButton)).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Guide title'), { target: { value: 'Edited while offline' } });
    healthy = true;
    await act(() => jest.advanceTimersByTimeAsync(SDK_BACKEND_RETRY_DELAY_MS));
    expect(screen.getByTestId(testIds.blockEditor.saveDraftButton)).toBeVisible();
    expect(screen.getByLabelText('Guide title')).toHaveValue('Edited while offline');
    expect(screen.getByText('Draft content')).toBeInTheDocument();
  } finally {
    cleanup();
    config.namespace = namespace;
    config.featureToggles = toggles;
    jest.useRealTimers();
  }
});
