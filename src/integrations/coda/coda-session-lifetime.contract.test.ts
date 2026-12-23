import { CodaSession } from '@grafana/coda-client';

jest.mock('@grafana/runtime', () => ({ config: { namespace: 'stacks-1', appSubUrl: '' } }));

it('keeps keyboard input and guide checks on one workspace socket after extension', async () => {
  const original = { fetch: global.fetch, socket: global.WebSocket };
  const send = jest.fn();
  let socket!: WebSocket;
  class TestSocket {
    static OPEN = 1;
    readyState = 1;
    send = send;
    close = jest.fn();
    constructor() {
      socket = this as unknown as WebSocket;
    }
  }
  global.WebSocket = TestSocket as unknown as typeof WebSocket;
  global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ grant: 'g'.repeat(43) }) });
  const session = new CodaSession(
    { sessionId: 's_extension', channel: '', state: 'pending', template: 'vm-microvm' },
    {
      proxyWorkspace: { workspace: 'vm-extension', session: 's_extension' },
      timings: { heartbeatIntervalMs: 3000, estimatedProvisionMs: 55000, maxProvisionMs: 180000 },
      destroy: jest.fn().mockResolvedValue(undefined),
    }
  );
  const onStatus = jest.fn();
  const onConnected = jest.fn();
  const frame = (event: object) => socket.onmessage?.(new MessageEvent('message', { data: JSON.stringify(event) }));
  try {
    session.subscribe({ onStatus, onConnected });
    await new Promise((resolve) => setTimeout(resolve, 0));
    frame({ type: 'connected', vmId: 'vm-extension', exec: 'v1' });
    session.write('before\n');
    const expiresAt = '2099-01-01T01:00:00Z';
    frame({ type: 'status', state: 'lifetime_updated', vmId: 'vm-extension', expiresAt });
    const check = session.exec('true', { readyFile: '/tmp/pathfinder-ready' });
    const request = JSON.parse(send.mock.calls[1][0]);
    expect(request).toMatchObject({ type: 'exec', check: { command: 'true', readyFile: '/tmp/pathfinder-ready' } });
    session.write('after\n');
    frame({
      type: 'exec',
      requestId: request.requestId,
      result: { exitCode: 0, stdout: '', stderr: '', durationMs: 5 },
    });
    await expect(check).resolves.toMatchObject({ exitCode: 0 });
    expect(send.mock.calls.map(([data]) => JSON.parse(data))).toEqual([
      { type: 'input', data: 'before\n' },
      request,
      { type: 'input', data: 'after\n' },
    ]);
    expect(session.status).toBe('connected');
    expect(onStatus).toHaveBeenCalledWith(expect.objectContaining({ state: 'lifetime_updated', expiresAt }));
    expect(onConnected).toHaveBeenCalledTimes(1);
  } finally {
    await session.close();
    global.fetch = original.fetch;
    global.WebSocket = original.socket;
  }
});
