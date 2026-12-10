import { OpenFeature, TypedInMemoryProvider } from '@openfeature/web-sdk';
import { config } from '@grafana/runtime';
import { randomUUID } from 'crypto';
import { deserialize, serialize } from 'v8';
import { createPathfinderExperiments } from './create-experiments';

const mockExposure = jest.fn();
const mockPush = jest.fn();
const mockFaro = {
  api: { getSession: () => ({ id: 'session' }), pushEvent: mockPush, getActiveUserAction: () => undefined },
  metas: { addListener: jest.fn(), removeListener: jest.fn() },
};
jest.mock('../../lib/telemetry/faro-adapter', () => ({ getPathfinderFaro: () => mockFaro }));
jest.mock('@grafana/runtime', () => ({
  config: {
    namespace: 'stacks-123',
    analytics: { enabled: true },
    bootData: { user: { id: 42, isSignedIn: true, email: 'member@example.com' } },
  },
}));
let mockCohorts = new Set(['billing']);
const mockRefresh = jest.fn();
jest.mock('./cohort-membership', () => ({
  createCohortMembershipReader: () => ({
    has: (name: string) => mockCohorts.has(name),
    refresh: mockRefresh,
    dispose: jest.fn(),
  }),
}));
const validate = (value: unknown): value is { variant: string; cohorts?: string[] } =>
  !!value && typeof value === 'object' && 'variant' in value && typeof value.variant === 'string';
const definition = (id = 'one') => ({ id, flagKey: id, flag: { type: 'object' as const, validate } });
let sdk: NonNullable<ReturnType<typeof createPathfinderExperiments>>;
const settle = async () => {
  for (let i = 0; i < 20; i++) {
    await Promise.resolve();
  }
};
async function setup(values: Record<string, unknown>) {
  await OpenFeature.setProviderAndWait(
    'cohorts',
    new TypedInMemoryProvider(
      Object.fromEntries(
        Object.entries(values).map(([name, value]) => [
          name,
          { defaultVariant: 'configured' as const, variants: { configured: value as never }, disabled: false },
        ])
      )
    )
  );
  const client = OpenFeature.getClient('cohorts');
  sdk = createPathfinderExperiments({
    scope: 'cohort-test',
    client,
    reportExposure: mockExposure,
  })!;
  await sdk.ready;
  return client;
}
beforeEach(() => {
  jest.clearAllMocks();
  sessionStorage.clear();
  localStorage.clear();
  Object.defineProperty(crypto, 'randomUUID', { configurable: true, value: randomUUID });
  globalThis.structuredClone = (value) => deserialize(serialize(value));
  config.bootData.user.id = 42;
  config.analytics.enabled = true;
  mockCohorts = new Set(['billing']);
});
afterEach(async () => {
  sdk?.dispose();
  await OpenFeature.clearProviders();
});

it.each([{}, { cohorts: [] }])(
  'automatically permits unrestricted experiments %j without a lookup',
  async (targeting) => {
    await setup({ one: { variant: 'treatment', ...targeting } });
    const experiment = sdk.defineExperiment(definition());
    expect((await experiment.activate()).status).toBe('active');
    expect(mockExposure).toHaveBeenCalledTimes(1);
    expect(mockRefresh).not.toHaveBeenCalled();
  }
);

it('enforces different cohort arrays for experiments sharing an SDK instance', async () => {
  await setup({
    one: { variant: 'treatment', cohorts: ['other', 'billing'] },
    two: { variant: 'control', cohorts: ['absent'] },
  });
  const one = sdk.defineExperiment(definition());
  const two = sdk.defineExperiment(definition('two'));
  await one.activate();
  await two.activate();
  await settle();
  expect((await one.activate()).status).toBe('active');
  expect((await two.activate()).status).toBe('unavailable');
  expect(mockExposure).toHaveBeenCalledTimes(1);
  expect(sdk.getActiveAssignments().map((entry) => entry.experiment_id)).toEqual(['one']);
});

it.each([null, 'billing', [''], [1]])(
  'does not expose malformed cohorts %j even if a custom validator accepts them',
  async (cohorts) => {
    await setup({ one: { variant: 'treatment', cohorts } });
    expect((await sdk.defineExperiment(definition()).activate()).status).toBe('unavailable');
    expect(mockExposure).not.toHaveBeenCalled();
    expect(mockPush).not.toHaveBeenCalled();
    expect(sdk.getActiveAssignments()).toEqual([]);
  }
);

it('does not restore a saved assignment when the current config restricts the user', async () => {
  await setup({ one: { variant: 'treatment' } });
  await sdk.defineExperiment(definition()).activate();
  sdk.dispose();
  mockExposure.mockClear();
  mockPush.mockClear();
  await setup({ one: { variant: 'treatment', cohorts: ['absent'] } });
  const experiment = sdk.defineExperiment(definition());
  await experiment.activate();
  await settle();
  expect((await experiment.activate()).status).toBe('unavailable');
  expect(sdk.getActiveAssignments()).toEqual([]);
  expect(mockExposure).not.toHaveBeenCalled();
  expect(mockPush).not.toHaveBeenCalled();
});

it('uses the same config snapshot when the provider changes after eligibility was checked', async () => {
  await setup({ one: { variant: 'control' } });
  const experiment = sdk.defineExperiment(definition());
  expect(experiment.getConfig()?.variant).toBe('control');
  await OpenFeature.setProviderAndWait(
    'cohorts',
    new TypedInMemoryProvider({
      one: {
        defaultVariant: 'changed',
        variants: { changed: { variant: 'treatment', cohorts: ['absent'] } },
        disabled: false,
      },
    })
  );
  expect((await experiment.activate()).status).toBe('active');
  expect(experiment.getSnapshot()).toMatchObject({ status: 'active', variant: 'control' });
});

it.each(['identity', 'consent', 'abort', 'dispose'])('blocks late activation after %s changes', async (change) => {
  await setup({ one: { variant: 'treatment', cohorts: ['billing'] } });
  const experiment = sdk.defineExperiment(definition());
  experiment.refreshEligibility();
  await settle();
  const controller = new AbortController();
  if (change === 'identity') {
    config.bootData.user.id = 99;
  }
  if (change === 'consent') {
    config.analytics.enabled = false;
  }
  if (change === 'abort') {
    controller.abort();
  }
  if (change === 'dispose') {
    sdk.dispose();
  }
  expect((await experiment.activate({ signal: controller.signal })).status).not.toBe('active');
  expect(mockExposure).not.toHaveBeenCalled();
  expect(sdk.getActiveAssignments()).toEqual([]);
});

it('does not read a flag or membership from cached inspection before enrollment', async () => {
  const client = await setup({ one: { variant: 'treatment', cohorts: ['billing'] } });
  const read = jest.spyOn(client, 'getObjectDetails');
  const experiment = sdk.defineExperiment(definition());
  expect(experiment.getSnapshot()).toEqual({ status: 'inactive' });
  expect(experiment.getSnapshot()).toBe(experiment.getSnapshot());
  expect(sdk.getActiveAssignments()).toEqual([]);
  expect(sdk.inspect()[0]?.status).toBe('inactive');
  expect(read).not.toHaveBeenCalled();
  expect(mockRefresh).not.toHaveBeenCalled();
  expect(mockExposure).not.toHaveBeenCalled();
});
