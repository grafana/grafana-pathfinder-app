import { act, renderHook, waitFor } from '@testing-library/react';

import { listCompletedLearnJourneys } from '../../docs-retrieval';
import { StorageKeys } from '../../lib/storage-keys';
import { useCompletedLearnJourneys } from './useCompletedLearnJourneys';

jest.mock('../../docs-retrieval', () => ({
  listCompletedLearnJourneys: jest.fn(),
  resolveLearnJourneyTitle: jest.fn(async () => undefined),
}));

const list = listCompletedLearnJourneys as jest.MockedFunction<typeof listCompletedLearnJourneys>;
const CLOUD = {
  id: 'get-started-grafana-cloud',
  url: 'https://grafana.com/docs/learning-hub/get-started-grafana-cloud',
};

function writeFromAnotherTab(key: string | null): void {
  act(() => {
    window.dispatchEvent(new StorageEvent('storage', { key }));
  });
}

beforeEach(() => {
  list.mockReset();
  list.mockResolvedValue([]);
});

describe('useCompletedLearnJourneys across tabs', () => {
  it('lists a journey that another tab finished, once that tab writes the marker', async () => {
    const { result } = renderHook(() => useCompletedLearnJourneys());
    await waitFor(() => expect(list).toHaveBeenCalledTimes(1));
    expect(result.current).toEqual([]);

    list.mockResolvedValue([CLOUD]);
    writeFromAnotherTab(StorageKeys.LEARN_JOURNEY_RECORDED);

    await waitFor(() => expect(result.current.map(({ url }) => url)).toEqual([CLOUD.url]));
  });

  it('drops a journey that another tab restarted', async () => {
    list.mockResolvedValue([CLOUD]);
    const { result } = renderHook(() => useCompletedLearnJourneys());
    await waitFor(() => expect(result.current).toHaveLength(1));

    list.mockResolvedValue([]);
    writeFromAnotherTab(StorageKeys.LEARN_JOURNEY_RECORDED);

    await waitFor(() => expect(result.current).toEqual([]));
  });

  it('reads again when another tab clears all storage, and ignores an unrelated key', async () => {
    const { result } = renderHook(() => useCompletedLearnJourneys());
    await waitFor(() => expect(list).toHaveBeenCalledTimes(1));

    writeFromAnotherTab('some-other-key');
    expect(list).toHaveBeenCalledTimes(1);

    writeFromAnotherTab(null);
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    expect(result.current).toEqual([]);
  });

  it('listens to nothing while disabled', async () => {
    renderHook(() => useCompletedLearnJourneys(false));

    writeFromAnotherTab(StorageKeys.LEARN_JOURNEY_RECORDED);

    expect(list).not.toHaveBeenCalled();
  });
});
