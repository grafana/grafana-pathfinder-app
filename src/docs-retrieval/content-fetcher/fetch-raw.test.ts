import { fetchRawHtml, enforceHttps, generateUserFriendlyError } from './fetch-raw';
import { logger } from '../../lib/logging';
import { recordGuideRequest } from '../../lib/telemetry/facade';

jest.mock('../../lib/telemetry/facade', () => ({
  ...jest.requireActual('../../lib/telemetry/facade'),
  recordGuideRequest: jest.fn(),
}));

// Mock AbortSignal.timeout for Node environments that don't support it
if (!AbortSignal.timeout) {
  (AbortSignal as any).timeout = jest.fn((ms: number) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), ms);
    return controller.signal;
  });
}

const ORIGIN = 'https://grafana.com';
const DOC_URL = 'https://grafana.com/docs/grafana/latest/panels/';

const htmlResponse = (body: string, url: string) => {
  const headers = new Headers();
  headers.set('Content-Type', 'text/html; charset=utf-8');
  return { ok: true, status: 200, text: async () => body, url, headers };
};

const redirectResponse = (status: number, location: string | null) => {
  const headers = new Headers();
  if (location !== null) {
    headers.set('Location', location);
  }
  return { ok: false, status, statusText: 'Redirect', text: async () => '', url: '', headers };
};

beforeEach(() => {
  global.fetch = jest.fn();
});

afterEach(() => {
  jest.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// gap #1 — the manual 3xx redirect branch (most complex, untested before)
// ---------------------------------------------------------------------------
describe('fetchRawHtml — manual 3xx redirect handling', () => {
  it('follows a relative same-origin redirect to a trusted target and returns its content', async () => {
    const location = '/docs/grafana/latest/moved/';
    const redirectedUrl = `${ORIGIN}${location}`;
    (global.fetch as jest.Mock).mockImplementation((u: string) => {
      if (u === DOC_URL) {
        return Promise.resolve(redirectResponse(301, location));
      }
      // The followed redirect target serves the real content. Use a non-docs
      // path so the content.json ladder is not involved (the manual-redirect
      // branch returns the body directly).
      return Promise.resolve(htmlResponse('<html>moved content</html>', redirectedUrl));
    });

    const result = await fetchRawHtml(DOC_URL, {});

    expect(result.html).toBe('<html>moved content</html>');
    expect(result.finalUrl).toBe(redirectedUrl);
    expect(result.error).toBeUndefined();
  });

  it('does not follow an absolute (non-slash) redirect Location and surfaces the redirect error', async () => {
    (global.fetch as jest.Mock).mockResolvedValueOnce(redirectResponse(301, 'https://evil.com/phishing'));

    const result = await fetchRawHtml(DOC_URL, {});

    expect(result.html).toBeNull();
    expect(result.error?.message).toContain('Redirect to https://evil.com/phishing (status 301)');
    expect(result.error?.statusCode).toBe(301);
    // The redirect target was never fetched.
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it('reports a 3xx response that carries no Location header', async () => {
    (global.fetch as jest.Mock).mockResolvedValueOnce(redirectResponse(302, null));

    const result = await fetchRawHtml(DOC_URL, {});

    expect(result.html).toBeNull();
    expect(result.error?.message).toBe('Redirect response (status 302) but no Location header');
    expect(result.error?.statusCode).toBe(302);
  });

  it('surfaces an error when following the redirect target throws', async () => {
    const location = '/docs/grafana/latest/moved/';
    (global.fetch as jest.Mock).mockImplementation((u: string) => {
      if (u === DOC_URL) {
        return Promise.resolve(redirectResponse(307, location));
      }
      return Promise.reject(new Error('boom while following redirect'));
    });

    const result = await fetchRawHtml(DOC_URL, {});

    expect(result.html).toBeNull();
    expect(result.error?.message).toBe('boom while following redirect');
  });

  it('retains the redirect error when the redirect target returns empty content', async () => {
    const location = '/docs/grafana/latest/moved/';
    (global.fetch as jest.Mock).mockImplementation((u: string) => {
      if (u === DOC_URL) {
        return Promise.resolve(redirectResponse(308, location));
      }
      return Promise.resolve(htmlResponse('   ', `${ORIGIN}${location}`));
    });

    const result = await fetchRawHtml(DOC_URL, {});

    expect(result.html).toBeNull();
    // Falls through with the original "Redirect to ..." error preserved.
    expect(result.error?.message).toContain('Redirect to /docs/grafana/latest/moved/ (status 308)');
  });
});

// ---------------------------------------------------------------------------
// trust + error mapping on the primary fetch
// ---------------------------------------------------------------------------
describe('fetchRawHtml — trust re-validation and error classification', () => {
  it('rejects when the ok response redirected to an untrusted final URL', async () => {
    (global.fetch as jest.Mock).mockResolvedValueOnce(htmlResponse('<html>x</html>', 'https://evil.com/x'));

    const result = await fetchRawHtml(DOC_URL, {});

    expect(result.html).toBeNull();
    expect(result.error?.message).toBe('Redirect target is not in trusted domain list');
  });

  it('classifies a 404 as not-found', async () => {
    (global.fetch as jest.Mock).mockResolvedValueOnce({
      ok: false,
      status: 404,
      statusText: 'Not Found',
      headers: new Headers(),
      text: async () => '',
    });

    const result = await fetchRawHtml(DOC_URL, {});
    expect(result.error?.errorType).toBe('not-found');
    expect(result.error?.statusCode).toBe(404);
  });

  it('classifies a 500 as server-error', async () => {
    (global.fetch as jest.Mock).mockResolvedValueOnce({
      ok: false,
      status: 500,
      statusText: 'Server Error',
      headers: new Headers(),
      text: async () => '',
    });

    const result = await fetchRawHtml(DOC_URL, {});
    expect(result.error?.errorType).toBe('server-error');
  });

  it('classifies an aborted/timeout fetch as timeout', async () => {
    (global.fetch as jest.Mock).mockRejectedValueOnce(
      new DOMException('The operation was aborted due to timeout', 'TimeoutError')
    );

    const result = await fetchRawHtml(DOC_URL, {});
    expect(result.error?.errorType).toBe('timeout');
  });

  it('classifies a network failure as network', async () => {
    (global.fetch as jest.Mock).mockRejectedValueOnce(new TypeError('Failed to fetch'));

    const result = await fetchRawHtml(DOC_URL, {});
    expect(result.error?.errorType).toBe('network');
  });
});

// ---------------------------------------------------------------------------
// telemetry log hygiene — URL redaction has one owner (normalizeTelemetryUrl)
// ---------------------------------------------------------------------------
describe('fetchRawHtml — telemetry log hygiene', () => {
  const SECRET_URL = 'https://grafana.com/docs/grafana/latest/panels/?token=secret123#fragment';

  let warnSpy: jest.SpyInstance;
  let errorSpy: jest.SpyInstance;

  beforeEach(() => {
    warnSpy = jest.spyOn(logger, 'warn').mockImplementation(() => {});
    errorSpy = jest.spyOn(logger, 'error').mockImplementation(() => {});
  });

  const loggedMessages = () => [...warnSpy.mock.calls, ...errorSpy.mock.calls].map((call) => String(call[0]));

  it('keeps query and fragment out of log messages on HTTP errors and normalizes the context URL', async () => {
    (global.fetch as jest.Mock).mockResolvedValueOnce({
      ok: false,
      status: 500,
      statusText: 'Server Error',
      headers: new Headers(),
      text: async () => '',
    });

    await fetchRawHtml(SECRET_URL, {});

    expect(loggedMessages().length).toBeGreaterThan(0);
    for (const message of loggedMessages()) {
      expect(message).not.toContain('token=secret123');
      expect(message).not.toContain('#fragment');
    }
    expect(warnSpy).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ content_url: 'grafana.com/docs/grafana/latest/panels/' })
    );
  });

  it('keeps query and fragment out of log messages when the fetch throws', async () => {
    (global.fetch as jest.Mock).mockRejectedValueOnce(new TypeError('Failed to fetch'));

    await fetchRawHtml(SECRET_URL, {});

    expect(loggedMessages().length).toBeGreaterThan(0);
    for (const message of loggedMessages()) {
      expect(message).not.toContain('token=secret123');
      expect(message).not.toContain('#fragment');
    }
  });

  it('normalizes both URLs in context when an ok response redirects to an untrusted URL', async () => {
    (global.fetch as jest.Mock).mockResolvedValueOnce(htmlResponse('<html>x</html>', 'https://evil.com/x?leak=zzz'));

    await fetchRawHtml(SECRET_URL, {});

    for (const message of loggedMessages()) {
      expect(message).not.toContain('token=secret123');
      expect(message).not.toContain('leak=zzz');
    }
    expect(warnSpy).toHaveBeenCalledWith(
      'Redirect target not in trusted domain list',
      expect.objectContaining({
        content_url: 'grafana.com/docs/grafana/latest/panels/',
        final_url: 'evil.com/x',
      })
    );
  });

  it('keeps the original URL out of the manual-redirect log message', async () => {
    (global.fetch as jest.Mock).mockResolvedValueOnce(redirectResponse(301, 'https://evil.com/phishing'));

    await fetchRawHtml(SECRET_URL, {});

    for (const message of loggedMessages()) {
      expect(message).not.toContain('token=secret123');
    }
    expect(warnSpy).toHaveBeenCalledWith(
      'Manual redirect detected',
      expect.objectContaining({ content_url: 'grafana.com/docs/grafana/latest/panels/' })
    );
  });
});

// ---------------------------------------------------------------------------
// enforceHttps — security gate
// ---------------------------------------------------------------------------
describe('enforceHttps', () => {
  it('accepts https URLs', () => {
    expect(enforceHttps('https://grafana.com/docs/')).toBe(true);
  });

  it('rejects http URLs (production)', () => {
    expect(enforceHttps('http://grafana.com/docs/')).toBe(false);
  });

  it('rejects malformed URLs', () => {
    expect(enforceHttps('not a url')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// generateUserFriendlyError — error mapping
// ---------------------------------------------------------------------------
describe('generateUserFriendlyError', () => {
  it('returns a generic message when no error is provided', () => {
    expect(generateUserFriendlyError(undefined, DOC_URL)).toContain('Failed to load content');
  });

  it.each([
    ['not-found', 'Document not found. It may have been moved or removed.'],
    ['timeout', 'Request timed out. Please check your internet connection and try again.'],
    ['network', 'Unable to connect. Please check your internet connection or try again later.'],
    ['server-error', 'Server error occurred. Please try again later.'],
  ] as const)('maps %s to its user-facing message', (errorType, expected) => {
    expect(generateUserFriendlyError({ message: 'raw', errorType }, DOC_URL)).toBe(expected);
  });

  it('falls back to the raw message for the default case', () => {
    expect(generateUserFriendlyError({ message: 'something specific', errorType: 'other' }, DOC_URL)).toBe(
      'something specific'
    );
  });
});

describe('CDN fallback failure attribution', () => {
  it.each(['server-error', 'timeout'])('preserves %s when the HTML fallback is absent', async (kind) => {
    const fetchMock = global.fetch as jest.Mock;
    if (kind === 'timeout') {
      fetchMock.mockRejectedValueOnce(new DOMException('timed out', 'TimeoutError'));
    } else {
      fetchMock.mockResolvedValueOnce({ ok: false, status: 503, statusText: 'Unavailable' });
    }
    fetchMock.mockResolvedValue({ ok: false, status: 404, statusText: 'Not found' });
    const result = await fetchRawHtml('https://interactive-learning.grafana.net/packages/test', {});
    expect(result.error?.errorType).toBe(kind);
    if (kind === 'server-error') {
      expect(result.error?.statusCode).toBe(503);
    } else {
      expect(result.error?.diagnostic?.reason).toBe('timeout');
    }
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('Grafana docs fallback failure attribution', () => {
  const url = 'https://grafana.com/docs/learning-journeys/test/';

  it.each(['server-error', 'timeout', 'not-found'] as const)('preserves %s across an HTML 404', async (kind) => {
    const fetchMock = global.fetch as jest.Mock;
    fetchMock.mockResolvedValueOnce(htmlResponse('<html>landing page</html>', url));
    if (kind === 'timeout') {
      fetchMock.mockRejectedValueOnce(new DOMException('timed out', 'TimeoutError'));
    } else {
      fetchMock.mockResolvedValueOnce({ ok: false, status: kind === 'server-error' ? 503 : 404 });
    }
    fetchMock.mockResolvedValueOnce({ ok: false, status: 404 });
    const result = await fetchRawHtml(url, {});
    expect(result.error?.errorType).toBe(kind);
    expect(result.error?.diagnostic).toEqual(
      expect.objectContaining(
        kind === 'timeout'
          ? { reason: 'timeout' }
          : { reason: 'http-error', statusCode: kind === 'server-error' ? 503 : 404 }
      )
    );
    expect(generateUserFriendlyError(result.error, url)).toBe(
      generateUserFriendlyError({ message: '', errorType: kind }, url)
    );
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});

it('keeps an explicitly requested JSON guide instead of fetching an HTML fallback', async () => {
  const url = 'https://grafana.com/docs/demo/content.json';
  const body = JSON.stringify({ id: 'demo', title: 'Demo', blocks: [] });
  (global.fetch as jest.Mock).mockResolvedValue(htmlResponse(body, url));
  const result = await fetchRawHtml(url, {});
  expect(result).toMatchObject({ html: body, finalUrl: url, isNativeJson: true });
  expect(global.fetch).toHaveBeenCalledTimes(1);
});

describe('Grafana Learn direct unstyled fetch', () => {
  const page = 'https://grafana.com/docs/learning-hub/example/section/step/';
  const unstyled = `${page}unstyled.html`;
  const missing = { ok: false, status: 404, statusText: 'Not Found', url: '' };

  it('loads the sibling directly with the standard transport options', async () => {
    (global.fetch as jest.Mock).mockResolvedValueOnce(htmlResponse('<p>Learn</p>', unstyled));
    const result = await fetchRawHtml(page, { timeout: 1234 });
    expect(result).toMatchObject({ html: '<p>Learn</p>', finalUrl: unstyled, isNativeJson: false });
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(global.fetch).toHaveBeenCalledWith(
      unstyled,
      expect.objectContaining({ redirect: 'follow', signal: expect.any(AbortSignal) })
    );
  });

  it('falls back through the canonical redirect and its unstyled sibling after a 404', async () => {
    const moved = 'https://grafana.com/docs/learning-hub/moved/section/step/';
    (global.fetch as jest.Mock)
      .mockResolvedValueOnce(missing)
      .mockResolvedValueOnce(htmlResponse('canonical', moved))
      .mockResolvedValueOnce(htmlResponse('moved content', `${moved}unstyled.html`));
    const result = await fetchRawHtml(page, {});
    expect(result).toMatchObject({ html: 'moved content', finalUrl: `${moved}unstyled.html` });
    expect((global.fetch as jest.Mock).mock.calls.map(([url]) => url)).toEqual([
      unstyled,
      page,
      `${moved}unstyled.html`,
    ]);
  });

  it('recovers a moved page when the browser hides the direct 404 as a network error', async () => {
    const moved = 'https://grafana.com/docs/learning-hub/moved/section/step/';
    const record = jest.mocked(recordGuideRequest);
    record.mockClear();
    const context = { loadId: 'load-1', source: 'docs' as const, guideRef: 'guide' };
    (global.fetch as jest.Mock)
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(htmlResponse('canonical', moved))
      .mockResolvedValueOnce(htmlResponse('moved content', `${moved}unstyled.html`));
    const result = await fetchRawHtml(page, { loadContext: context });
    expect(result).toMatchObject({ html: 'moved content', finalUrl: `${moved}unstyled.html` });
    expect((global.fetch as jest.Mock).mock.calls.map(([url]) => url)).toEqual([
      unstyled,
      page,
      `${moved}unstyled.html`,
    ]);
    expect(
      record.mock.calls.map(([event]) => ({
        role: event.role,
        reason: event.diagnostic?.reason,
        loadId: event.context?.loadId,
      }))
    ).toEqual([
      { role: 'unstyled-html', reason: 'network-error', loadId: 'load-1' },
      { role: 'page', reason: undefined, loadId: 'load-1' },
      { role: 'unstyled-html', reason: undefined, loadId: 'load-1' },
    ]);
  });

  it('stops on a direct non-404 HTTP error', async () => {
    (global.fetch as jest.Mock).mockResolvedValueOnce({
      ok: false,
      status: 503,
      statusText: 'Unavailable',
      url: unstyled,
    });
    const result = await fetchRawHtml(page, {});
    expect(result.error).toMatchObject({ errorType: 'server-error', statusCode: 503 });
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it('stops on empty direct content', async () => {
    (global.fetch as jest.Mock).mockResolvedValueOnce(htmlResponse('  ', unstyled));
    const result = await fetchRawHtml(page, {});
    expect(result.error?.diagnostic?.reason).toBe('empty-content');
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    [new Error('unexpected'), 'unexpected-error'],
    [new DOMException('timed out', 'TimeoutError'), 'timeout'],
  ])('stops on a direct %s error', async (error, reason) => {
    (global.fetch as jest.Mock).mockRejectedValueOnce(error);
    const result = await fetchRawHtml(page, {});
    expect(result.error?.diagnostic?.reason).toBe(reason);
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it('keeps the canonical body when the redirect already targets unstyled HTML', async () => {
    const moved = 'https://grafana.com/docs/learning-hub/moved/unstyled.html';
    (global.fetch as jest.Mock).mockResolvedValueOnce(missing).mockResolvedValueOnce(htmlResponse('canonical', moved));
    const result = await fetchRawHtml(page, {});
    expect(result).toMatchObject({ html: 'canonical', finalUrl: moved });
  });

  it('preserves the final ladder failure after the direct 404', async () => {
    (global.fetch as jest.Mock)
      .mockResolvedValueOnce(missing)
      .mockResolvedValueOnce(htmlResponse('canonical', page))
      .mockResolvedValueOnce(missing);
    const result = await fetchRawHtml(page, {});
    expect(result.error).toMatchObject({
      errorType: 'not-found',
      statusCode: 404,
      diagnostic: { reason: 'http-error', statusCode: 404 },
    });
    expect((global.fetch as jest.Mock).mock.calls.map(([url]) => url)).toEqual([unstyled, page, unstyled]);
  });

  it.each(['https://evil.example/unstyled.html', 'http://grafana.com/docs/learning-hub/example/unstyled.html'])(
    'rejects an untrusted direct redirect to %s',
    async (finalUrl) => {
      (global.fetch as jest.Mock).mockResolvedValueOnce(htmlResponse('unsafe', finalUrl));
      const result = await fetchRawHtml(page, {});
      expect(result.error?.diagnostic?.reason).toBe('blocked-url');
      expect(global.fetch).toHaveBeenCalledTimes(1);
    }
  );

  it.each(['success', 'fallback', 'failure'] as const)('records request outcomes for %s', async (outcome) => {
    const record = jest.mocked(recordGuideRequest);
    record.mockClear();
    const context = { loadId: 'load-1', source: 'docs' as const, guideRef: 'guide' };
    const fetchMock = global.fetch as jest.Mock;
    if (outcome === 'success') {
      fetchMock.mockResolvedValueOnce(htmlResponse('direct', unstyled));
    } else {
      fetchMock.mockResolvedValueOnce(missing).mockResolvedValueOnce(htmlResponse('canonical', page));
      fetchMock.mockResolvedValueOnce(outcome === 'fallback' ? htmlResponse('fallback', unstyled) : missing);
    }
    await fetchRawHtml(page, { loadContext: context });
    const events = record.mock.calls.map(([event]) => ({
      role: event.role,
      status: event.statusCode,
      reason: event.diagnostic?.reason,
      loadId: event.context?.loadId,
    }));
    expect(events).toEqual(
      outcome === 'success'
        ? [{ role: 'unstyled-html', status: 200, reason: undefined, loadId: 'load-1' }]
        : [
            { role: 'unstyled-html', status: 404, reason: 'http-error', loadId: 'load-1' },
            { role: 'page', status: 200, reason: undefined, loadId: 'load-1' },
            {
              role: 'unstyled-html',
              status: outcome === 'fallback' ? 200 : 404,
              reason: outcome === 'fallback' ? undefined : 'http-error',
              loadId: 'load-1',
            },
          ]
    );
  });

  it('keeps canonical-first order for other docs', async () => {
    (global.fetch as jest.Mock)
      .mockResolvedValueOnce(htmlResponse('canonical', DOC_URL))
      .mockResolvedValueOnce(htmlResponse('docs', `${DOC_URL}unstyled.html`));
    expect((await fetchRawHtml(DOC_URL, {})).html).toBe('docs');
    expect((global.fetch as jest.Mock).mock.calls.map(([url]) => url)).toEqual([DOC_URL, `${DOC_URL}unstyled.html`]);
  });
});
