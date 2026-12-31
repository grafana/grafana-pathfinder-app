import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import { CodaBackendStatus } from './CodaBackendStatus';
import { getCapabilities, type CodaCapabilities } from '../../integrations/coda/coda-api';
import { isCodaPluginAvailable, isCodaProbeSupported } from '../../integrations/coda/useCodaAvailability.hook';

jest.mock('../../integrations/coda/coda-api', () => ({
  ...jest.requireActual('../../integrations/coda/coda-api'),
  getCapabilities: jest.fn(),
}));

jest.mock('../../integrations/coda/useCodaAvailability.hook', () => ({
  isCodaPluginAvailable: jest.fn(),
  isCodaProbeSupported: jest.fn(),
}));

const mockedGetCapabilities = getCapabilities as jest.MockedFunction<typeof getCapabilities>;
const mockedIsCodaPluginAvailable = isCodaPluginAvailable as jest.MockedFunction<typeof isCodaPluginAvailable>;
const mockedIsCodaProbeSupported = isCodaProbeSupported as jest.MockedFunction<typeof isCodaProbeSupported>;

function capabilities(overrides: Partial<CodaCapabilities> = {}): CodaCapabilities {
  return {
    workspaceStatus: 'available',
    templates: [{ id: 'vm-aws', name: 'Generic sandbox', description: '' }],
    sampleApps: [],
    alloyScenarios: [],
    limits: { maxVMsPerUser: 3, maxExecTimeoutMs: 120_000, maxOutputBytes: 32_768 },
    ...overrides,
  };
}

/** `TextLink` renders a router `Link` for an internal href. */
function renderStatus() {
  return render(
    <MemoryRouter>
      <CodaBackendStatus enabled />
    </MemoryRouter>
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  mockedIsCodaPluginAvailable.mockResolvedValue(true);
  mockedIsCodaProbeSupported.mockReturnValue(true);
});

describe('CodaBackendStatus', () => {
  it('blames the Grafana version, not the plugin, when the probe cannot run', async () => {
    mockedIsCodaProbeSupported.mockReturnValue(false);
    mockedIsCodaPluginAvailable.mockResolvedValue(false);

    renderStatus();

    await waitFor(() => expect(screen.getByText(/too old for the terminal/i)).toBeInTheDocument());
    expect(screen.queryByText(/plugin not found/i)).not.toBeInTheDocument();
    expect(mockedIsCodaPluginAvailable).not.toHaveBeenCalled();
  });

  it.each([
    ['available', 'Coda is ready'],
    ['unavailable', 'Workspaces are unavailable on this stack'],
    ['unknown', 'Could not verify workspace access'],
    ['restricted', 'Workspace access is restricted'],
  ] as const)('shows %s workspace status', async (workspaceStatus, title) => {
    mockedGetCapabilities.mockResolvedValue(capabilities({ workspaceStatus }));
    renderStatus();
    expect(await screen.findByText(title)).toBeInTheDocument();
  });
});
