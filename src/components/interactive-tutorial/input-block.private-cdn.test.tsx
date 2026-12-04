import React from 'react';
import privateFields from '../../test-utils/private-cdn-retention.json';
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
import { recordGuideCompletion, __resetRecorderForTests } from '../../completion-records/completion-recorder';
import {
  armCompletionWriteHook,
  __resetCompletionWriteHookForTests,
} from '../../completion-records/completion-write-hook';
import { createCompletionWriteStorage } from '../../completion-records/completion-write-storage';

jest.mock('@grafana/runtime', () => ({
  getBackendSrv: () => ({ fetch: jest.fn() }),
  config: { bootData: { user: { id: 7, orgId: 3 }, settings: { buildInfo: { versionString: 'Grafana Cloud' } } } },
}));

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
  __resetCompletionWriteHookForTests();
  __resetRecorderForTests();
  localStorage.clear();
  remote.getItem.mockClear();
  remote.setItem.mockClear();
  setGlobalStorage(createHybridStorage(remote));
  await guideResponseStorage.clearForGuide(privateId);
});

afterEach(async () => {
  __resetCompletionWriteHookForTests();
  __resetRecorderForTests();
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

it('keeps interaction data private through completion queue retry', async () => {
  let drain: (() => void) | undefined;
  let clock = 0;
  const send = jest.fn().mockResolvedValueOnce({ kind: 'transient' }).mockResolvedValue({ kind: 'created' });
  armCompletionWriteHook({
    platform: () => 'cloud',
    send,
    now: () => clock,
    random: () => 0.5,
    setTimer: (fn) => {
      drain = fn;
      return 1 as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimer: () => {
      drain = undefined;
    },
  });
  render(
    <GuideResponseProvider guideId={privateId}>
      <InputBlock
        inputType="checkbox-group"
        variableName={variable}
        prompt="Private question"
        required
        choices={[{ id: option, text: 'Private answer' }]}
      />
      <button
        onClick={() =>
          recordGuideCompletion({
            kind: 'guide',
            guideSource: 'private-cdn',
            guideId: 'builders-observability-foundations',
            guideTitle: 'Approved reporting title',
            guideCategory: 'interactive',
            completionPercent: 100,
            source: 'manual',
            completedAt: '2026-12-02T00:00:00.000Z',
          })
        }
      >
        Complete
      </button>
    </GuideResponseProvider>
  );
  const checkbox = screen.getByRole('checkbox', { name: 'Private answer' });
  await waitFor(() => expect(checkbox).toBeEnabled());
  fireEvent.click(checkbox);
  await waitFor(async () => expect(await guideResponseStorage.getResponse(privateId, variable)).toBe(option));
  await guideResponseStorage.mergeResponses(privateId, privateFields);
  expect(await guideResponseStorage.getForGuide(privateId)).toMatchObject(privateFields);
  fireEvent.click(screen.getByRole('button', { name: 'Complete' }));
  const queue = createCompletionWriteStorage('user-7:org-3');
  expect(queue.list()).toHaveLength(1);
  await act(async () => {
    drain?.();
  });
  expect(send).toHaveBeenCalledTimes(1);
  expect(queue.list()).toHaveLength(1);
  clock = 60_000;
  await act(async () => {
    drain?.();
  });
  expect(send).toHaveBeenCalledTimes(2);
  expect(queue.list()).toHaveLength(0);
  expect(send.mock.calls[1][0]).toMatchObject({ guideTitle: 'Approved reporting title', guideSource: 'private-cdn' });
  const persisted = JSON.stringify([localStorage, remote.setItem.mock.calls, send.mock.calls]);
  for (const text of [variable, option, 'Private question', 'Private answer', ...Object.values(privateFields)]) {
    expect(persisted).not.toContain(text);
  }
});

it('does not restore private responses after a module reload', async () => {
  await guideResponseStorage.setResponse(privateId, variable, option);
  await guideResponseStorage.mergeResponses(privateId, privateFields);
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
