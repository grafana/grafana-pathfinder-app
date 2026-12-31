import { BACKEND_GUIDE_SCHEME, backendGuideId, isBackendGuideUrl, toBackendGuideUrl } from './backend-guide';

describe('backend guide URLs', () => {
  it('keeps the scheme that stored tabs and progress keys use', () => {
    expect(BACKEND_GUIDE_SCHEME).toBe('backend-guide:');
  });

  it.each([
    ['backend-guide:my-guide', 'my-guide'],
    ['backend-guide:', ''],
    ['backend-guide: spaced ', ' spaced '],
    ['backend-guide:a%2Fb', 'a%2Fb'],
    ['backend-guide:a/b?c#d', 'a/b?c#d'],
    ['backend-guide:backend-guide:x', 'backend-guide:x'],
  ])('reads %j as the ID %j and builds it back unchanged', (url, id) => {
    expect(isBackendGuideUrl(url)).toBe(true);
    expect(backendGuideId(url)).toBe(id);
    expect(toBackendGuideUrl(id)).toBe(url);
  });

  it.each([
    '',
    'my-guide',
    'backend-guide',
    'Backend-guide:my-guide',
    ' backend-guide:my-guide',
    'api:my-guide',
    'bundled:my-guide',
    'https://grafana.com/docs/?doc=backend-guide:my-guide',
  ])('does not take %j for a backend guide', (url) => {
    expect(isBackendGuideUrl(url)).toBe(false);
    expect(backendGuideId(url)).toBeUndefined();
  });
});
