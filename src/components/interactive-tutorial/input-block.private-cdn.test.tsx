import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { GuideResponseProvider } from '../../docs-retrieval/GuideResponseContext';
import { getGuideResponseId } from '../../lib/guide-response-id';
import { StorageKeys } from '../../lib/storage-keys';
import {
  createHybridStorage,
  createLocalStorage,
  guideResponseStorage,
  setGlobalStorage,
} from '../../lib/user-storage';
import { guideVariableCheck } from '../../requirements-manager/checks/vars';
import { InputBlock } from './input-block';

jest.mock('../../docs-retrieval', () => ({
  useGuideResponsesOptional: jest.requireActual('../../docs-retrieval/GuideResponseContext').useGuideResponsesOptional,
}));
jest.mock('../../lib/analytics', () => require('../../test-utils/data-check-stubs').analyticsStub);

const privateUrl = 'private-cdn:builders-observability-foundations';
const privateId = getGuideResponseId(privateUrl, 'https://example.com');
const variable = 'privateVariable';
const option = 'private-option';
const remote = { getItem: jest.fn(async () => null), setItem: jest.fn(async () => {}) };

beforeEach(async () => {
  localStorage.clear();
  remote.getItem.mockClear();
  remote.setItem.mockClear();
  setGlobalStorage(createHybridStorage(remote));
  await guideResponseStorage.clearForGuide(privateId);
});

afterEach(async () => {
  await guideResponseStorage.clearForGuide(privateId);
  setGlobalStorage(createLocalStorage());
});

it('keeps private checkbox responses available to requirements without persistent writes', async () => {
  expect(privateId).toBe(privateUrl);
  const view = render(
    <GuideResponseProvider guideId={privateId}>
      <InputBlock
        inputType="checkbox-group"
        variableName={variable}
        prompt="Private question"
        required
        choices={[{ id: option, text: 'Private answer' }]}
      />
    </GuideResponseProvider>
  );
  const checkbox = screen.getByRole('checkbox', { name: 'Private answer' });
  await waitFor(() => expect(checkbox).toBeEnabled());
  fireEvent.click(checkbox);
  await waitFor(async () => {
    expect(await guideResponseStorage.getResponse(privateId, variable)).toBe(option);
  });
  expect(await guideVariableCheck(`var-${variable}:includes:${option}`, privateId)).toMatchObject({ pass: true });
  expect(await guideResponseStorage.getAll()).toEqual({});

  await act(async () => {
    await guideResponseStorage.setResponse('public-guide', 'region', 'west');
  });
  await waitFor(() => expect(remote.setItem).toHaveBeenCalled());
  expect(JSON.stringify(localStorage)).not.toContain(variable);
  expect(JSON.stringify(localStorage)).not.toContain(option);
  expect(JSON.stringify(remote.setItem.mock.calls)).not.toContain(variable);
  expect(JSON.stringify(remote.setItem.mock.calls)).not.toContain(option);
  expect(localStorage.getItem(StorageKeys.GUIDE_RESPONSES)).toContain('public-guide');

  fireEvent.click(checkbox);
  await waitFor(async () => {
    expect(await guideResponseStorage.getResponse(privateId, variable)).toBeUndefined();
  });
  expect(await guideVariableCheck(`var-${variable}:includes:${option}`, privateId)).toMatchObject({ pass: false });
  view.unmount();
  expect(JSON.stringify(localStorage)).not.toContain(variable);
});

it('does not restore private responses after a module reload', async () => {
  await guideResponseStorage.setResponse(privateId, variable, option);
  await guideResponseStorage.setResponse('public-guide', 'region', 'west');
  await jest.isolateModulesAsync(async () => {
    const reloaded = await import('../../lib/user-storage');
    expect(await reloaded.guideResponseStorage.getForGuide(privateId)).toEqual({});
    expect(await reloaded.guideResponseStorage.getForGuide('public-guide')).toEqual({ region: 'west' });
  });
});

it('isolates private responses from public guides with the same bare ID and supports reset', async () => {
  const publicId = getGuideResponseId('https://example.com/builders-observability-foundations', 'https://example.com');
  expect(publicId).not.toBe(privateId);
  await guideResponseStorage.setResponse(publicId, 'region', 'public');
  await guideResponseStorage.mergeResponses(privateId, { [variable]: option });
  expect(await guideResponseStorage.getForGuide(privateId)).toEqual({ [variable]: option });
  expect(await guideResponseStorage.getForGuide(publicId)).toEqual({ region: 'public' });
  await guideResponseStorage.clearForGuide(privateId);
  expect(await guideResponseStorage.getForGuide(privateId)).toEqual({});
  expect(await guideResponseStorage.getForGuide(publicId)).toEqual({ region: 'public' });
});
