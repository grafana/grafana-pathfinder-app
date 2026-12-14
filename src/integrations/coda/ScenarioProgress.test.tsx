import React from 'react';
import { render, renderHook, screen, waitFor } from '@testing-library/react';
import { ScenarioProgress, useScenarioProgress } from './ScenarioProgress';
import { scenarioStatus, type LifetimeVM } from './coda-api';

jest.mock('./coda-api', () => ({ scenarioStatus: jest.fn() }));

const status = scenarioStatus as jest.Mock;
const commit = '0123456789abcdef0123456789abcdef01234567';
const prepared = {
  id: 'vm-1',
  scenario: { repo: 'grafana/alloy-scenarios', ref: commit, path: 'mysql-monitoring' },
} as unknown as LifetimeVM;
const plain = { id: 'vm-1' } as unknown as LifetimeVM;

beforeEach(() => status.mockReset());

describe('useScenarioProgress', () => {
  it('is unknown until the sandbox has been looked up', () => {
    expect(renderHook(() => useScenarioProgress(undefined, 'vm-1')).result.current).toBeUndefined();
    expect(renderHook(() => useScenarioProgress(prepared, null)).result.current).toBeUndefined();
    // A lookup of another sandbox says nothing about this one.
    expect(renderHook(() => useScenarioProgress(prepared, 'vm-2')).result.current).toBeUndefined();
  });

  it('is null for a sandbox started without a scenario, and reads nothing', () => {
    expect(renderHook(() => useScenarioProgress(plain, 'vm-1')).result.current).toBeNull();
    expect(status).not.toHaveBeenCalled();
  });

  it("follows the sandbox's scenario until it is ready", async () => {
    status.mockResolvedValue({ state: 'ready', step: 'ready', index: 4, total: 4 });
    const { result } = renderHook(() => useScenarioProgress(prepared, 'vm-1'));
    expect(result.current).toMatchObject({ state: 'preparing', step: 'fetch' });
    await waitFor(() => expect(result.current).toMatchObject({ state: 'ready' }));
    expect(status).toHaveBeenCalledWith('vm-1');
  });
});

describe('ScenarioProgress', () => {
  it('shows nothing without a scenario or once it is ready', () => {
    const { container, rerender } = render(<ScenarioProgress status={null} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<ScenarioProgress status={{ state: 'ready', step: 'ready', index: 4, total: 4 }} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('names the step in its own words', () => {
    render(<ScenarioProgress status={{ state: 'preparing', step: 'pull', index: 2, total: 4 }} />);
    expect(screen.getByRole('status')).toHaveTextContent('pulling its container images (step 2 of 4)');
  });

  it('explains a failure from its code', () => {
    render(<ScenarioProgress status={{ state: 'failed', step: 'start', index: 3, total: 4, code: 'start_failed' }} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Nothing is built in a sandbox');
  });
});
