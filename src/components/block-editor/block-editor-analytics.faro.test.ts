/**
 * Runs the save tracker against the real Faro adapter, with only the SDK
 * instance faked, to pin how spans and the analytics mirror interleave.
 *
 * @jest-environment-options {"url": "https://foo.grafana.net"}
 */

interface FakeAction {
  name: string;
  attributes?: Record<string, string>;
  end: () => void;
}

let mockActive: FakeAction | undefined;
const mockEnded: Array<{ name: string; attributes?: Record<string, string> }> = [];
const mockPushEvent = jest.fn();
const mockFaroInstance = {
  instrumentations: { add: jest.fn() },
  metas: { add: jest.fn() },
  api: {
    pushError: jest.fn(),
    pushLog: jest.fn(),
    pushEvent: mockPushEvent,
    pushMeasurement: jest.fn(),
    setView: jest.fn(),
    setUser: jest.fn(),
    getSession: jest.fn(() => ({ id: 'session-1', attributes: {} })),
    setSession: jest.fn(),
    getActiveUserAction: () => mockActive,
    startUserAction: (name: string, attributes?: Record<string, string>) => {
      if (mockActive) {
        return undefined;
      }
      const action: FakeAction = {
        name,
        attributes,
        end: () => {
          mockEnded.push({ name, attributes: action.attributes });
          mockActive = undefined;
        },
      };
      mockActive = action;
      return action;
    },
  },
  pause: jest.fn(),
};

jest.mock('@grafana/faro-web-sdk', () => ({
  initializeFaro: () => mockFaroInstance,
  BaseInstrumentation: jest.requireActual('@grafana/faro-web-sdk').BaseInstrumentation,
  SessionInstrumentation: class SessionInstrumentation {},
  ViewInstrumentation: class ViewInstrumentation {},
  PerformanceInstrumentation: class PerformanceInstrumentation {},
}));
jest.mock('@grafana/faro-instrumentation-replay', () => ({ ReplayInstrumentation: class ReplayInstrumentation {} }));
jest.mock('../../lib/hash.util', () => ({
  hashUserData: async () => ({ hashedUserId: 'hashed-user', hashedEmail: 'hashed-email' }),
}));

const mockedConfig = {
  buildInfo: { env: 'production', version: '13.1.0', edition: undefined },
  bootData: {
    settings: { buildInfo: { versionString: 'Grafana Cloud' } },
    user: { email: 'x@y.z', orgRole: 'Admin', orgName: 'Acme Corp', analytics: { identifier: 'abc' } },
  },
  analytics: { enabled: true },
  featureToggles: {},
};
jest.mock('@grafana/runtime', () => ({ config: mockedConfig, reportInteraction: jest.fn() }));

// Required after `mockedConfig` is assigned: a static import would run the runtime mock factory first.
const { initFaro }: typeof import('../../lib/faro') = require('../../lib/faro');
const {
  saveSpanOutcome,
  trackBlockEditorSave,
}: typeof import('./block-editor-analytics') = require('./block-editor-analytics');

const SPAN = 'pathfinder_block_editor_save_request';
const MIRROR = 'pathfinder_block_editor_save';
const context = { previousStatus: 'not-saved' as const, blockCount: 1 };

beforeAll(async () => {
  await initFaro();
});

beforeEach(() => {
  mockActive = undefined;
  mockEnded.length = 0;
  mockPushEvent.mockClear();
});

afterEach(() => {
  jest.useRealTimers();
});

it('ends the save span before the overwrite prompt, so a late confirmation yields one mirror and no timed-out span', async () => {
  jest.useFakeTimers();
  let confirm!: () => void;
  const prompt = new Promise<void>((resolve) => {
    confirm = resolve;
  });

  const save = trackBlockEditorSave('save_draft', context, async (tracker) => {
    await tracker.request(
      'save',
      async () => tracker.overwritePromptShown(),
      () => 'skipped'
    );
    await prompt;
    return tracker.request('overwrite', async () => ({ outcome: 'ok' as const }), saveSpanOutcome);
  });

  // The author leaves the prompt open for longer than any Faro action timeout.
  await jest.advanceTimersByTimeAsync(11 * 60_000);
  expect(mockActive).toBeUndefined();
  expect(mockEnded).toEqual([
    { name: SPAN, attributes: expect.objectContaining({ action: 'save_draft', phase: 'save', outcome: 'skipped' }) },
  ]);

  confirm();
  await jest.advanceTimersByTimeAsync(0);
  await expect(save).resolves.toEqual({ outcome: 'ok' });

  expect(mockEnded.map(({ name }) => name)).toEqual([SPAN, SPAN, MIRROR]);
  expect(mockEnded[1]!.attributes).toEqual(expect.objectContaining({ phase: 'overwrite', outcome: 'ok' }));
  expect(mockEnded[2]!.attributes).toEqual(expect.objectContaining({ outcome: 'ok', overwrite_prompt: 'true' }));
  expect(mockEnded.some(({ attributes }) => attributes?.outcome === 'timeout')).toBe(false);
  // Nothing was attached to another action as a stray event.
  expect(mockPushEvent).not.toHaveBeenCalled();
});

it('reports a declined overwrite as one cancelled mirror with only the skipped save span', async () => {
  const result = await trackBlockEditorSave('publish', context, async (tracker) => {
    await tracker.request(
      'save',
      async () => tracker.overwritePromptShown(),
      () => 'skipped'
    );
    return { outcome: 'cancelled' };
  });

  expect(result).toEqual({ outcome: 'cancelled' });
  expect(mockEnded.map(({ name }) => name)).toEqual([SPAN, MIRROR]);
  expect(mockEnded[1]!.attributes).toEqual(expect.objectContaining({ action: 'publish', outcome: 'cancelled' }));
});

it('leaves an unrelated active Faro action untouched when the save stops at the overwrite prompt', async () => {
  const preview: FakeAction = {
    name: 'pathfinder_do_section_button_click',
    attributes: { phase: 'run', section: 'intro' },
    end: () => {},
  };
  mockActive = preview;

  await trackBlockEditorSave('save_draft', context, async (tracker) => {
    await tracker.request(
      'save',
      async () => tracker.overwritePromptShown(),
      () => 'skipped'
    );
    return tracker.request('overwrite', async () => ({ outcome: 'ok' as const }), saveSpanOutcome);
  });

  expect(mockActive).toBe(preview);
  expect(preview.attributes).toEqual({ phase: 'run', section: 'intro' });
  // No save span could open, so the mirror rides the active action as a plain event.
  expect(mockEnded).toEqual([]);
  expect(mockPushEvent).toHaveBeenCalledTimes(1);
  expect(mockPushEvent).toHaveBeenCalledWith(
    MIRROR,
    expect.objectContaining({ outcome: 'ok', overwrite_prompt: 'true' }),
    undefined,
    { skipDedupe: true }
  );
});
