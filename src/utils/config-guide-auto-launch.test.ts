jest.mock('./find-doc-page', () => ({ findDocPage: jest.fn() }));
jest.mock('../security/url-validator', () => ({ validateTutorialUrl: jest.fn() }));
jest.mock('./experiments/auto-open-guide/auto-launch', () => ({ installAutoLaunchOnMount: jest.fn(() => jest.fn()) }));
jest.mock('../global-state/kiosk', () => ({ kioskState: { getSnapshot: jest.fn(() => null) } }));
jest.mock('../lib/telemetry', () => ({ normalizeTelemetryUrl: (url: string) => url }));

import { kioskState } from '../global-state/kiosk';
import { StorageKeys } from '../lib/storage-keys';
import { validateTutorialUrl } from '../security/url-validator';
import { installAutoLaunchOnMount } from './experiments/auto-open-guide/auto-launch';
import { findDocPage } from './find-doc-page';
import {
  markConfigGuideSessionUsed,
  resolveConfiguredGuide,
  setupConfigGuideAutoLaunch,
} from './config-guide-auto-launch';

const GUIDE = { url: 'bundled:first-dashboard', title: 'Your first dashboard', type: 'docs-page' as const };
const SESSION_USED = () => sessionStorage.getItem(StorageKeys.CONFIG_GUIDE_AUTO_LAUNCHED) === 'true';

beforeEach(() => {
  sessionStorage.clear();
  jest.clearAllMocks();
  jest.mocked(kioskState.getSnapshot).mockReturnValue(null);
  jest.mocked(validateTutorialUrl).mockReturnValue({ isValid: true });
  jest.mocked(findDocPage).mockReturnValue(GUIDE);
  jest.mocked(installAutoLaunchOnMount).mockReturnValue(jest.fn());
});

describe('resolveConfiguredGuide', () => {
  it.each([undefined, '', '   '])('resolves nothing for the empty value %p', (url) => {
    expect(resolveConfiguredGuide(url)).toBeNull();
    expect(findDocPage).not.toHaveBeenCalled();
  });

  it('resolves a saved guide reference', () => {
    expect(resolveConfiguredGuide(' bundled:first-dashboard ')).toEqual(GUIDE);
    expect(validateTutorialUrl).toHaveBeenCalledWith('bundled:first-dashboard');
    expect(findDocPage).toHaveBeenCalledWith('bundled:first-dashboard');
  });

  it('never resolves a disallowed URL', () => {
    jest.mocked(validateTutorialUrl).mockReturnValue({ isValid: false, errorMessage: 'not allowed' });
    expect(resolveConfiguredGuide('https://evil.example/guide')).toBeNull();
    expect(findDocPage).not.toHaveBeenCalled();
  });
});

describe('setupConfigGuideAutoLaunch', () => {
  const setup = (overrides = {}) =>
    setupConfigGuideAutoLaunch({ tutorialUrl: 'bundled:first-dashboard', search: '', ...overrides });

  const eligibilityOfLastInstall = () =>
    jest.mocked(installAutoLaunchOnMount).mock.calls[0][1] as unknown as () => boolean;

  const launchOfLastInstall = () =>
    (jest.mocked(installAutoLaunchOnMount).mock.calls[0][2] as { onLaunch: () => void }).onLaunch;

  it('installs the launch for the configured guide', () => {
    setup();
    expect(installAutoLaunchOnMount).toHaveBeenCalledWith(GUIDE, expect.any(Function), {
      onLaunch: expect.any(Function),
      source: 'config_auto_launch',
    });
  });

  it('spends the session when the guide is delivered', () => {
    setup();
    launchOfLastInstall()();
    expect(SESSION_USED()).toBe(true);
  });

  it('opens once per session and again in a new session', () => {
    setup();
    launchOfLastInstall()();
    setup();
    expect(installAutoLaunchOnMount).toHaveBeenCalledTimes(1);

    sessionStorage.clear();
    setup();
    expect(installAutoLaunchOnMount).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['a ?doc= link', '?doc=bundled:first-dashboard', null],
    ['kiosk mode in the URL', '?pathfinderKiosk=1', null],
    ['a controller request', '?doc=bundled:first-dashboard&controller=1', null],
    ['a kiosk session', '', { rules: [] }],
  ])('leaves the opening to %s', (_, search, kiosk) => {
    jest.mocked(kioskState.getSnapshot).mockReturnValue(kiosk as never);
    setup({ search });
    expect(installAutoLaunchOnMount).not.toHaveBeenCalled();
    expect(SESSION_USED()).toBe(true);
  });

  it('spends the session when a takeover arrives after setup', () => {
    setup();
    const eligible = eligibilityOfLastInstall();
    expect(eligible()).toBe(true);
    expect(SESSION_USED()).toBe(false);

    jest.mocked(kioskState.getSnapshot).mockReturnValue({ rules: [] } as never);
    expect(eligible()).toBe(false);
    expect(SESSION_USED()).toBe(true);

    sessionStorage.clear();
    jest.mocked(kioskState.getSnapshot).mockReturnValue(null);
    window.history.replaceState({}, '', '/?doc=bundled:first-dashboard');
    expect(eligible()).toBe(false);
    expect(SESSION_USED()).toBe(true);

    sessionStorage.clear();
    window.history.replaceState({}, '', '/');
    expect(eligible()).toBe(true);
  });

  it('does not spend the session when nothing can be launched', () => {
    jest.mocked(findDocPage).mockReturnValue(null);
    setup();
    expect(installAutoLaunchOnMount).not.toHaveBeenCalled();
    expect(SESSION_USED()).toBe(false);
  });

  it('marks the session used on request, for a deep link handled elsewhere', () => {
    markConfigGuideSessionUsed();
    setup();
    expect(installAutoLaunchOnMount).not.toHaveBeenCalled();
  });
});
