import {
  CloudStackPoolManager,
  createCloudStackPoolManagerConfig,
  DEFAULT_CLOUD_STACK_POOL_ID,
  type CloudStackPoolManagerConfig,
} from './cloud-stack-pool-manager';
import type { PackageMeta } from './e2e-results';
import { classifyGuideSideEffectsFromString } from './side-effects';

const CONFIG: CloudStackPoolManagerConfig = {
  managerUrl: 'https://pool.example/',
  tokenEnvVar: 'POOL_MANAGER_TOKEN',
  token: 'manager-secret',
  poolId: 'nightly',
  maxWaitSeconds: 5,
};

function jsonResponse(body: unknown, status = 200, statusText = 'OK'): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText,
    text: jest.fn(async () => JSON.stringify(body)),
  } as unknown as Response;
}

function leaseResponse(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    leaseId: 'lease-1',
    grafanaUrl: 'https://leased.grafana.net/',
    runnerToken: 'runner-secret',
    poolId: 'nightly',
    stackSlug: 'leased',
    source: 'hot',
    expiresAt: '2026-07-07T22:00:00Z',
    waitMs: 10,
    provisioningMs: 0,
    ...overrides,
  };
}

describe('createCloudStackPoolManagerConfig', () => {
  it('returns undefined when manager leasing is not configured', () => {
    expect(createCloudStackPoolManagerConfig({ poolId: DEFAULT_CLOUD_STACK_POOL_ID, env: {} })).toBeUndefined();
  });

  it('retries structured no_capacity responses with bounded jitter before succeeding', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ error: { code: 'no_capacity', message: 'capacity is temporarily exhausted' } }, 503)
      )
      .mockResolvedValueOnce(
        jsonResponse({ error: { code: 'no_capacity', message: 'capacity is temporarily exhausted' } }, 503)
      )
      .mockResolvedValueOnce(jsonResponse(leaseResponse(), 201, 'Created'));
    const waits: number[] = [];
    const manager = new CloudStackPoolManager(
      { ...CONFIG, maxWaitSeconds: 2 },
      false,
      fetchImpl as unknown as typeof fetch,
      async (ms) => {
        waits.push(ms);
      },
      () => 0
    );

    await expect(manager.leaseForChain({ chain: [{ id: 'a' }], packageMetaById: new Map() })).resolves.toBeDefined();
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(waits).toEqual([125, 250]);
  });

  it('exhausts retry budget correctly when the injected clock advances with each wait', async () => {
    let now = 0;
    const waits: number[] = [];
    const fetchImpl = jest
      .fn()
      .mockResolvedValue(
        jsonResponse({ error: { code: 'no_capacity', message: 'capacity is temporarily exhausted' } }, 503)
      );
    const manager = new CloudStackPoolManager(
      { ...CONFIG, maxWaitSeconds: 1 },
      false,
      fetchImpl as unknown as typeof fetch,
      async (ms) => {
        waits.push(ms);
        now += ms;
      },
      () => 0,
      () => now
    );

    await expect(manager.leaseForChain({ chain: [{ id: 'a' }], packageMetaById: new Map() })).rejects.toMatchObject({
      code: 'no_capacity',
    });
    expect(waits).toEqual([125, 250, 500, 125]);
    expect(now).toBe(1_000);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  it('bounds a hanging retry request by the remaining retry budget', async () => {
    let now = 0;
    const retryController = new AbortController();
    const timeoutSpy = jest
      .spyOn(AbortSignal, 'timeout')
      .mockReturnValueOnce(new AbortController().signal)
      .mockImplementationOnce(() => {
        queueMicrotask(() => retryController.abort());
        return retryController.signal;
      });
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ error: { code: 'no_capacity', message: 'capacity is temporarily exhausted' } }, 503)
      )
      .mockImplementationOnce((_url, init: RequestInit | undefined) => {
        return new Promise<Response>((_resolve, reject) => {
          if (!init?.signal) {
            reject(new Error('Missing retry timeout signal'));
            return;
          }
          init.signal.addEventListener(
            'abort',
            () => reject(Object.assign(new Error('The operation timed out'), { name: 'TimeoutError' })),
            { once: true }
          );
        });
      });
    const manager = new CloudStackPoolManager(
      { ...CONFIG, maxWaitSeconds: 1 },
      false,
      fetchImpl as unknown as typeof fetch,
      async (ms) => {
        now += ms;
      },
      () => 0,
      () => now
    );

    try {
      await expect(manager.leaseForChain({ chain: [{ id: 'a' }], packageMetaById: new Map() })).rejects.toThrow(
        'Pool manager request failed: The operation timed out'
      );
      expect(timeoutSpy).toHaveBeenNthCalledWith(1, 90_000);
      expect(timeoutSpy).toHaveBeenNthCalledWith(2, 875);
      expect((fetchImpl.mock.calls[1]![1] as RequestInit).signal).toBe(retryController.signal);
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    } finally {
      timeoutSpy.mockRestore();
    }
  });

  it('does not retry non-capacity errors', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValue(
        jsonResponse({ error: { code: 'invalid_request', message: 'bad request' } }, 400, 'Bad Request')
      );
    const manager = new CloudStackPoolManager(
      { ...CONFIG, maxWaitSeconds: 0 },
      false,
      fetchImpl as unknown as typeof fetch
    );

    await expect(manager.leaseForChain({ chain: [{ id: 'a' }], packageMetaById: new Map() })).rejects.toMatchObject({
      code: 'invalid_request',
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('loads the manager token and defaults the pool id', () => {
    expect(
      createCloudStackPoolManagerConfig({
        managerUrl: 'https://pool.example',
        tokenEnvVar: 'POOL_TOKEN',
        maxWaitSeconds: 10,
        env: { POOL_TOKEN: 'secret' },
      })
    ).toEqual({
      managerUrl: 'https://pool.example/',
      tokenEnvVar: 'POOL_TOKEN',
      token: 'secret',
      poolId: 'nightly',
      maxWaitSeconds: 10,
    });
  });

  it('rejects invalid or partial manager config', () => {
    expect(() => createCloudStackPoolManagerConfig({ managerUrl: 'https://pool.example', env: {} })).toThrow(
      /pool-manager-token/
    );
    expect(() =>
      createCloudStackPoolManagerConfig({ tokenEnvVar: 'POOL_TOKEN', env: { POOL_TOKEN: 'secret' } })
    ).toThrow(/pool-manager-url/);
    expect(() =>
      createCloudStackPoolManagerConfig({
        managerUrl: 'ftp://pool.example',
        tokenEnvVar: 'POOL_TOKEN',
        env: { POOL_TOKEN: 'secret' },
      })
    ).toThrow(/http or https/);
    expect(() =>
      createCloudStackPoolManagerConfig({
        managerUrl: 'https://pool.example',
        tokenEnvVar: '1_BAD',
        env: { '1_BAD': 'secret' },
      })
    ).toThrow(/Invalid/);
    expect(() =>
      createCloudStackPoolManagerConfig({
        managerUrl: 'https://pool.example',
        tokenEnvVar: 'POOL_TOKEN',
        maxWaitSeconds: -1,
        env: { POOL_TOKEN: 'secret' },
      })
    ).toThrow(/non-negative/);
  });
});

describe('CloudStackPoolManager', () => {
  it('uses a 90-second acquisition timeout and a 15-second retirement timeout', async () => {
    const acquisitionSignal = new AbortController().signal;
    const retirementSignal = new AbortController().signal;
    const timeoutSpy = jest
      .spyOn(AbortSignal, 'timeout')
      .mockReturnValueOnce(acquisitionSignal)
      .mockReturnValueOnce(retirementSignal);
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(jsonResponse(leaseResponse(), 201, 'Created'))
      .mockResolvedValueOnce(jsonResponse({ leaseId: 'lease-1', status: 'retired' }));
    const manager = new CloudStackPoolManager(CONFIG, false, fetchImpl as unknown as typeof fetch);

    try {
      const lease = await manager.leaseForChain({ chain: [{ id: 'a' }], packageMetaById: new Map() });
      await lease.teardownChain();

      expect(timeoutSpy).toHaveBeenNthCalledWith(1, 90_000);
      expect(timeoutSpy).toHaveBeenNthCalledWith(2, 15_000);
      expect((fetchImpl.mock.calls[0]![1] as RequestInit).signal).toBe(acquisitionSignal);
      expect((fetchImpl.mock.calls[1]![1] as RequestInit).signal).toBe(retirementSignal);
    } finally {
      timeoutSpy.mockRestore();
    }
  });

  it('does not retry ambiguous lease acquisition timeouts', async () => {
    const fetchImpl = jest
      .fn()
      .mockRejectedValue(Object.assign(new Error('The operation timed out'), { name: 'TimeoutError' }));
    const waitImpl = jest.fn(async () => undefined);
    const manager = new CloudStackPoolManager(
      { ...CONFIG, maxWaitSeconds: 5 },
      false,
      fetchImpl as unknown as typeof fetch,
      waitImpl
    );

    await expect(manager.leaseForChain({ chain: [{ id: 'a' }], packageMetaById: new Map() })).rejects.toThrow(
      'Pool manager request failed: The operation timed out'
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(waitImpl).not.toHaveBeenCalled();
  });

  it('creates and retires a lease with chain metadata', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(jsonResponse(leaseResponse(), 201, 'Created'))
      .mockResolvedValueOnce(jsonResponse({ leaseId: 'lease-1', status: 'retired', cleanupWarnings: ['warning'] }));
    const manager = new CloudStackPoolManager(CONFIG, false, fetchImpl as unknown as typeof fetch);
    const packageMetaById = new Map<string, PackageMeta>([
      ['a', { packageId: 'a', sourceUrl: 'https://cdn.example/a/content.json' }],
      ['b', { packageId: 'b', sourceUrl: 'https://cdn.example/b/content.json' }],
    ]);

    const lease = await manager.leaseForChain({ chain: [{ id: 'a' }, { id: 'b' }], packageMetaById });
    await expect(lease.provisionChain()).resolves.toEqual({
      kind: 'pool',
      targetUrl: 'https://leased.grafana.net/',
      token: 'runner-secret',
      stackSlug: 'leased',
    });
    await expect(
      lease.teardownChain({ outcome: 'failed', used: true, summary: 'One or more guides failed' })
    ).resolves.toEqual(['warning']);

    expect(fetchImpl).toHaveBeenNthCalledWith(
      1,
      'https://pool.example/v1/leases',
      expect.objectContaining({ method: 'POST' })
    );
    const createBody = JSON.parse((fetchImpl.mock.calls[0]![1] as RequestInit).body as string);
    expect(createBody).not.toHaveProperty('sideEffectLevel');
    expect(createBody).toMatchObject({
      poolId: 'nightly',
      chainId: 'a>b',
      packageIds: ['a', 'b'],
      fallbackPolicy: 'hot_only',
      requiredPlugins: [],
      maxWaitSeconds: 5,
      metadata: {
        client: 'pathfinder-cli',
        sourceUrls: 'https://cdn.example/a/content.json,https://cdn.example/b/content.json',
      },
    });

    expect(fetchImpl).toHaveBeenNthCalledWith(
      2,
      'https://pool.example/v1/leases/lease-1/retire',
      expect.objectContaining({ method: 'POST' })
    );
    const retireBody = JSON.parse((fetchImpl.mock.calls[1]![1] as RequestInit).body as string);
    expect(retireBody).toMatchObject({
      outcome: 'failed',
      sideEffectLevel: 'unknown',
      used: true,
      chainId: 'a>b',
      summary: 'One or more guides failed',
    });
    expect(retireBody).not.toHaveProperty('reportUrl');
  });

  it.each([
    ['guided', 'mutating'],
    ['multistep', 'readonly'],
  ])('includes the classification of a %s highlight in the retire request', async (type, expected) => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(jsonResponse(leaseResponse(), 201, 'Created'))
      .mockResolvedValueOnce(jsonResponse({ leaseId: 'lease-1', status: 'retired' }));
    const manager = new CloudStackPoolManager(CONFIG, false, fetchImpl as unknown as typeof fetch);
    const sideEffects = classifyGuideSideEffectsFromString(
      JSON.stringify({ blocks: [{ type, steps: [{ action: 'highlight', reftarget: 'button:has-text("Save")' }] }] })
    );
    const lease = await manager.leaseForChain({
      chain: [{ id: 'prerequisite' }, { id: 'root' }],
      packageMetaById: new Map([
        ['prerequisite', { packageId: 'prerequisite', sideEffects }],
        ['root', { packageId: 'root', sideEffects: { level: 'readonly', reasons: [] } }],
      ]),
    });
    await expect(lease.teardownChain({ outcome: 'passed', used: true })).resolves.toEqual([]);
    const request = fetchImpl.mock.calls[1]![1] as RequestInit;
    expect(JSON.parse(request.body as string)).toMatchObject({ sideEffectLevel: expected });
  });

  it.each(['failed', 'cancelled', undefined] as const)(
    'reports unknown for a readonly chain with teardown outcome %s',
    async (outcome) => {
      const fetchImpl = jest
        .fn()
        .mockResolvedValueOnce(jsonResponse(leaseResponse(), 201, 'Created'))
        .mockResolvedValueOnce(jsonResponse({ leaseId: 'lease-1', status: 'retired' }));
      const manager = new CloudStackPoolManager(CONFIG, false, fetchImpl as unknown as typeof fetch);
      const lease = await manager.leaseForChain({
        chain: [{ id: 'root' }],
        packageMetaById: new Map([['root', { packageId: 'root', sideEffects: { level: 'readonly', reasons: [] } }]]),
      });
      await lease.teardownChain(outcome === undefined ? undefined : { outcome });
      const request = fetchImpl.mock.calls[1]![1] as RequestInit;
      expect(JSON.parse(request.body as string)).toMatchObject({
        outcome: outcome ?? 'runner_error',
        sideEffectLevel: 'unknown',
      });
    }
  );

  it('collects requiredPlugins from packageMetaById, deduplicating across chain entries', async () => {
    const fetchImpl = jest.fn().mockResolvedValueOnce(jsonResponse(leaseResponse(), 201, 'Created'));
    const manager = new CloudStackPoolManager(CONFIG, false, fetchImpl as unknown as typeof fetch);
    const packageMetaById = new Map<string, PackageMeta>([
      ['a', { packageId: 'a', plugins: ['grafana-asserts-app', 'grafana-oncall-app'] }],
      ['b', { packageId: 'b', plugins: ['grafana-asserts-app'] }],
      ['c', { packageId: 'c' }],
    ]);

    await manager.leaseForChain({ chain: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], packageMetaById });

    const createBody = JSON.parse((fetchImpl.mock.calls[0]![1] as RequestInit).body as string);
    expect(createBody.requiredPlugins).toEqual([{ slug: 'grafana-asserts-app' }, { slug: 'grafana-oncall-app' }]);
  });

  it('sends empty requiredPlugins when no guide in the chain declares plugins', async () => {
    const fetchImpl = jest.fn().mockResolvedValueOnce(jsonResponse(leaseResponse(), 201, 'Created'));
    const manager = new CloudStackPoolManager(CONFIG, false, fetchImpl as unknown as typeof fetch);

    await manager.leaseForChain({
      chain: [{ id: 'a' }],
      packageMetaById: new Map([['a', { packageId: 'a' }]]),
    });

    const createBody = JSON.parse((fetchImpl.mock.calls[0]![1] as RequestInit).body as string);
    expect(createBody.requiredPlugins).toEqual([]);
  });

  it('surfaces no capacity errors without leaking the manager token', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValue(
        jsonResponse(
          { error: { code: 'no_capacity', message: 'no hot stack is available manager-secret' } },
          503,
          'Service Unavailable'
        )
      );
    const manager = new CloudStackPoolManager(
      { ...CONFIG, maxWaitSeconds: 0 },
      false,
      fetchImpl as unknown as typeof fetch
    );

    await expect(manager.leaseForChain({ chain: [{ id: 'a' }], packageMetaById: new Map() })).rejects.toThrow(
      'no_capacity: no hot stack is available [redacted]'
    );
  });

  it('rejects malformed lease responses', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValue(jsonResponse(leaseResponse({ runnerToken: undefined }), 201, 'Created'));
    const manager = new CloudStackPoolManager(CONFIG, false, fetchImpl as unknown as typeof fetch);

    await expect(manager.leaseForChain({ chain: [{ id: 'a' }], packageMetaById: new Map() })).rejects.toThrow(
      'runnerToken'
    );
  });

  it('returns a redacted cleanup warning when retire fails', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(jsonResponse(leaseResponse(), 201, 'Created'))
      .mockResolvedValueOnce(
        jsonResponse(
          { error: { code: 'cleanup_failed', message: 'bad manager-secret and runner-secret' } },
          500,
          'Internal Server Error'
        )
      );
    const manager = new CloudStackPoolManager(CONFIG, false, fetchImpl as unknown as typeof fetch);

    const lease = await manager.leaseForChain({ chain: [{ id: 'a' }], packageMetaById: new Map() });

    await expect(lease.teardownChain({ outcome: 'cancelled', summary: 'Interrupted' })).resolves.toEqual([
      'Failed to retire Cloud stack lease lease-1: cleanup_failed: bad [redacted] and [redacted]',
    ]);
  });
});
