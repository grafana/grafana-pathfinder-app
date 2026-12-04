/**
 * The `?guideLang=` link hint (docs/design/I18N.md §6.4, "Link hint"): a deep
 * link opens one guide in the hinted language without touching the saved
 * guide-language preference.
 */

import { renderHook, waitFor } from '@testing-library/react';
import { config } from '@grafana/runtime';

import { autoLaunchChannel, type AutoLaunchTutorialDetail } from '../global-state/auto-launch';
import { getGuideLanguageState, resetGuideLanguageStateForTests } from '../global-state/guide-language';
import { useGuideLanguage } from '../hooks/useGuideLanguage';
import { StorageKeys } from '../lib/storage-keys';
import { resetGuideTranslationsFlagCache } from './guide-translations-enablement';
import { __resetDeepLinkHandlerStateForTests, handlePathfinderDeepLink } from './pathfinder-deep-link-handler';

jest.mock('../plugin.json', () => ({ id: 'grafana-pathfinder-app' }));

const mockFlag = jest.fn();
jest.mock('./openfeature', () => ({
  getFeatureFlagValue: (flag: string, fallback: boolean) => mockFlag(flag, fallback),
}));

const store = new Map<string, unknown>();
const mockSetItem = jest.fn(async (key: string, value: unknown) => {
  store.set(key, value);
});
const mockAccountStorage = {
  getItem: jest.fn(async (key: string) => (store.has(key) ? store.get(key) : null)),
  setItem: mockSetItem,
};
jest.mock('@grafana/runtime', () => ({
  ...jest.requireActual('@grafana/runtime'),
  usePluginUserStorage: () => mockAccountStorage,
  locationService: {
    replace: (target: string | { search: string; hash: string }) => {
      if (typeof target === 'string') {
        return;
      }
      const url = new URL(window.location.href);
      url.search = target.search;
      url.hash = target.hash;
      window.history.replaceState(window.history.state, '', url);
    },
    getLocation: () => ({ pathname: '/' }),
  },
}));

jest.mock('../global-state/panel-mode', () => ({
  panelModeManager: { setModePersisted: jest.fn(), getMode: () => 'sidebar' },
}));

const mockIsSidebarMounted = jest.fn();
jest.mock('../global-state/sidebar', () => ({
  sidebarState: { setPendingOpenSource: jest.fn(), getIsSidebarMounted: () => mockIsSidebarMounted() },
}));

jest.mock('./find-doc-page', () => ({
  findDocPage: (doc: string) => ({ url: doc, title: 'Guide B', type: 'docs-page' }),
}));

const flushPromises = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) {
    await Promise.resolve();
  }
};

function setGate(enabled: boolean): void {
  mockFlag.mockImplementation((_flag: string, fallback: boolean) => (enabled ? true : fallback));
  resetGuideTranslationsFlagCache();
}

const launches: AutoLaunchTutorialDetail[] = [];
let unsubscribe: () => void;

/** Follow a link and let the handler run through to the auto-launch. */
async function followLink(search: string): Promise<boolean> {
  const url = new URL(window.location.href);
  url.search = search;
  window.history.replaceState({}, '', url);
  const handled = handlePathfinderDeepLink({ attemptAutoOpen: jest.fn() });
  await flushPromises();
  jest.advanceTimersByTime(500);
  return handled;
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  store.clear();
  resetGuideLanguageStateForTests();
  __resetDeepLinkHandlerStateForTests();
  (config.bootData as { user?: unknown }).user = { language: 'en-US' };
  mockIsSidebarMounted.mockReturnValue(true);
  setGate(true);
  unsubscribe = autoLaunchChannel.subscribe((detail) => launches.push(detail));
  launches.length = 0;
});

afterEach(() => {
  unsubscribe();
  jest.useRealTimers();
});

describe('guideLang link hint', () => {
  it('opens the linked guide in the hinted language and marks the override as coming from a link', async () => {
    const guideA = renderHook(() => useGuideLanguage({ guideKey: 'guide-a' }));

    await followLink('?doc=bundled%3Aguide-b&guideLang=ja-jp');
    expect(launches).toEqual([expect.objectContaining({ url: 'bundled:guide-b' })]);

    const guideB = renderHook(() => useGuideLanguage({ guideKey: 'guide-b' }));
    expect(guideB.result.current).toMatchObject({ override: 'ja-JP', effective: 'ja-JP', overrideFromLink: true });

    // The hint binds to the guide the link opened, not to the guide that was open before.
    guideA.rerender();
    expect(guideA.result.current).toMatchObject({ override: null, overrideFromLink: false });
  });

  it('never saves the hint, and the next guide opened follows the saved preference', async () => {
    store.set(StorageKeys.GUIDE_LANGUAGE, 'fr');

    await followLink('?doc=bundled%3Aguide-b&guideLang=ja');
    const guideB = renderHook(() => useGuideLanguage({ guideKey: 'guide-b' }));
    await waitFor(() => expect(guideB.result.current.preferred).toBe('fr'));
    expect(guideB.result.current.effective).toBe('ja');

    const guideC = renderHook(() => useGuideLanguage({ guideKey: 'guide-c' }));
    expect(guideC.result.current).toMatchObject({ override: null, effective: 'fr', overrideFromLink: false });
    expect(mockSetItem).not.toHaveBeenCalled();
    expect(store.get(StorageKeys.GUIDE_LANGUAGE)).toBe('fr');
  });

  it('strips guideLang from the URL so a reload does not replay it', async () => {
    await followLink('?doc=bundled%3Aguide-b&guideLang=ja&keep=1');
    expect(window.location.search).toBe('?keep=1');
  });

  it('applies no override with the gate off, opens the guide as before and still strips the parameter', async () => {
    setGate(false);

    await followLink('?doc=bundled%3Aguide-b&guideLang=ja&keep=1');

    expect(getGuideLanguageState().override).toBeNull();
    expect(launches).toEqual([{ url: 'bundled:guide-b', title: 'Guide B', type: 'docs-page', source: 'url_param' }]);
    expect(window.location.search).toBe('?keep=1');
  });

  it('ignores an invalid hint and opens the guide as before', async () => {
    await followLink('?doc=bundled%3Aguide-b&guideLang=ja_JP');

    expect(getGuideLanguageState().override).toBeNull();
    expect(launches).toHaveLength(1);
  });

  it('leaves no override behind when the linked guide never opens', async () => {
    const url = new URL(window.location.href);
    url.search = '?doc=bundled%3Aguide-b&guideLang=ja';
    window.history.replaceState({}, '', url);
    handlePathfinderDeepLink({ attemptAutoOpen: jest.fn() });
    await flushPromises();
    mockIsSidebarMounted.mockReturnValue(false);
    jest.advanceTimersByTime(500);

    expect(launches).toHaveLength(0);
    expect(getGuideLanguageState().override).toBeNull();
  });

  it('drops the hint on a fullscreen link, whose launch FullScreenPanel skips', async () => {
    await followLink('?doc=bundled%3Aguide-b&panelMode=fullscreen&guideLang=ja');

    expect(launches).toHaveLength(1);
    expect(getGuideLanguageState().override).toBeNull();
    const guideC = renderHook(() => useGuideLanguage({ guideKey: 'guide-c' }));
    expect(guideC.result.current).toMatchObject({ override: null, overrideFromLink: false });
  });

  it('does nothing for a hint without a guide link', async () => {
    expect(await followLink('?guideLang=ja')).toBe(false);
    expect(getGuideLanguageState().override).toBeNull();
  });
});
