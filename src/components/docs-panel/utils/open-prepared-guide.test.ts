import { locationService } from '@grafana/runtime';
import { reportAppInteraction, UserInteraction } from '../../../lib/analytics';
import { openPreparedGuide } from './open-prepared-guide';
import { panelModeManager } from '../../../global-state/panel-mode';
import { sidebarState } from '../../../global-state/sidebar';
import { guideLaunchStore } from '../../../global-state/guide-launch';
import { linkInterceptionState } from '../../../global-state/link-interception';
import { isExtensionSidebarOwnedByOther } from '../../../lib/storage/extension-sidebar';
import { AUTO_OPEN_DOCS_EVENT } from '../../../lib/event-names';
import type { PreparedGuideLaunch } from './prepare-guide-launch';

jest.mock('../../../global-state/panel-mode', () => ({
  panelModeManager: {
    getMode: jest.fn(),
    setModeTransient: jest.fn(),
    setPendingGuide: jest.fn(),
    capturePriorPath: jest.fn(),
    consumePriorPath: jest.fn(),
  },
}));
jest.mock('../../../global-state/sidebar', () => ({
  sidebarState: {
    getIsSidebarMounted: jest.fn(() => true),
    setIsSidebarMounted: jest.fn(),
    setPendingOpenSource: jest.fn(),
    openSidebar: jest.fn(),
  },
}));
jest.mock('../../../global-state/guide-launch', () => ({ guideLaunchStore: { stage: jest.fn(() => 'opaque-key') } }));
jest.mock('../../../global-state/link-interception', () => ({ linkInterceptionState: { addToQueue: jest.fn() } }));
jest.mock('../../../lib/storage/extension-sidebar', () => ({ isExtensionSidebarOwnedByOther: jest.fn() }));
jest.mock('../../../lib/analytics', () => ({
  reportAppInteraction: jest.fn(),
  UserInteraction: { GuideLaunchSurfaceChosen: 'surface-chosen' },
}));
jest.mock('@grafana/runtime', () => ({
  locationService: {
    push: jest.fn(),
    getLocation: jest.fn(),
  },
}));

const launch = {
  url: 'bundled:welcome-to-grafana',
  title: 'Welcome',
  source: 'package_browser',
  requiresGrafanaUi: false,
  preparedContent: { content: '{}' },
  type: 'docs',
} as PreparedGuideLaunch;
const grafanaGuide = { ...launch, requiresGrafanaUi: true };

function atPage(pathname: string, search = '') {
  jest
    .mocked(locationService.getLocation)
    .mockReturnValue({ pathname, search, hash: '' } as ReturnType<typeof locationService.getLocation>);
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(isExtensionSidebarOwnedByOther).mockReturnValue(false);
  jest.mocked(sidebarState.getIsSidebarMounted).mockReturnValue(true);
  atPage('/a/grafana-pathfinder-app');
});

it('hands a guide that drives Grafana to the mounted sidebar', () => {
  jest.mocked(panelModeManager.getMode).mockReturnValue('sidebar');
  const listener = jest.fn((event: Event) => event.preventDefault());
  document.addEventListener(AUTO_OPEN_DOCS_EVENT, listener);
  try {
    openPreparedGuide(grafanaGuide);
    expect(listener).toHaveBeenCalledTimes(1);
    expect((listener.mock.calls[0]![0] as CustomEvent).detail).toEqual({
      url: launch.url,
      title: launch.title,
      source: launch.source,
      launchKey: 'opaque-key',
    });
    expect(guideLaunchStore.stage).toHaveBeenCalledWith(
      expect.objectContaining({ preparedContent: launch.preparedContent })
    );
    expect(sidebarState.openSidebar).not.toHaveBeenCalled();
    expect(linkInterceptionState.addToQueue).not.toHaveBeenCalled();
  } finally {
    document.removeEventListener(AUTO_OPEN_DOCS_EVENT, listener);
  }
});

it('opens the sidebar when only the full-screen reader is mounted', () => {
  jest.mocked(panelModeManager.getMode).mockReturnValue('fullscreen');

  openPreparedGuide(grafanaGuide);

  expect(panelModeManager.setModeTransient).toHaveBeenCalledWith('sidebar');
  expect(sidebarState.openSidebar).toHaveBeenCalledTimes(1);
  expect(linkInterceptionState.addToQueue).toHaveBeenCalledWith(
    expect.objectContaining({ launchKey: 'opaque-key', url: launch.url })
  );
});

it('floats a guide that drives Grafana when another app owns the sidebar', () => {
  jest.mocked(panelModeManager.getMode).mockReturnValue('sidebar');
  jest.mocked(isExtensionSidebarOwnedByOther).mockReturnValue(true);

  openPreparedGuide(grafanaGuide);

  expect(panelModeManager.setModeTransient).toHaveBeenCalledWith('floating');
  expect(sidebarState.openSidebar).not.toHaveBeenCalled();
});

describe('leaving the full-screen page for a guide that drives Grafana', () => {
  beforeEach(() => {
    jest.mocked(panelModeManager.getMode).mockReturnValue('fullscreen');
    atPage('/a/grafana-pathfinder-app/fullscreen', '?doc=bundled%3Aother');
  });

  it.each([
    ['the page the reader came from', '/d/abc?from=now-1h', '/d/abc?from=now-1h'],
    ['Learn when there is none', null, '/a/grafana-pathfinder-app'],
  ])('goes to %s, after full screen has given up the reader', (_name, priorPath, destination) => {
    jest.mocked(panelModeManager.consumePriorPath).mockReturnValueOnce(priorPath);

    openPreparedGuide(grafanaGuide);

    expect(locationService.push).toHaveBeenCalledTimes(1);
    expect(locationService.push).toHaveBeenCalledWith(destination);
    const modeOrder = jest.mocked(panelModeManager.setModeTransient).mock.invocationCallOrder[0]!;
    expect(modeOrder).toBeLessThan(jest.mocked(locationService.push).mock.invocationCallOrder[0]!);
  });

  it('also leaves when the guide has to float', () => {
    jest.mocked(isExtensionSidebarOwnedByOther).mockReturnValue(true);
    jest.mocked(panelModeManager.consumePriorPath).mockReturnValueOnce('/d/abc');

    openPreparedGuide(grafanaGuide);

    expect(panelModeManager.setModeTransient).toHaveBeenCalledWith('floating');
    expect(locationService.push).toHaveBeenCalledWith('/d/abc');
  });

  it('stays on any other page', () => {
    atPage('/d/abc');

    openPreparedGuide(grafanaGuide);

    expect(locationService.push).not.toHaveBeenCalled();
  });
});

describe('the page a full-screen launch returns to', () => {
  it.each([
    ['sidebar', true, 'sidebar'],
    ['sidebar', false, undefined],
    ['floating', true, 'floating'],
  ] as const)('records the %s reader when it is open (mounted: %s)', (mode, mounted, surface) => {
    jest.mocked(panelModeManager.getMode).mockReturnValue(mode);
    jest.mocked(sidebarState.getIsSidebarMounted).mockReturnValue(mounted);
    atPage('/d/abc', '?from=now-1h');

    openPreparedGuide(launch);

    expect(panelModeManager.capturePriorPath).toHaveBeenCalledWith('/d/abc?from=now-1h', surface);
  });

  it('keeps the first page when the launch starts in full screen', () => {
    jest.mocked(panelModeManager.getMode).mockReturnValue('fullscreen');
    atPage('/a/grafana-pathfinder-app/fullscreen', '?doc=bundled%3Aother');

    openPreparedGuide(launch);

    expect(panelModeManager.capturePriorPath).not.toHaveBeenCalled();
    expect(locationService.push).toHaveBeenCalledTimes(1);
  });
});

it.each(['home_page', 'package_browser'] as const)('attributes a new sidebar open to %s', (source) => {
  jest.mocked(panelModeManager.getMode).mockReturnValue('sidebar');

  openPreparedGuide({ ...launch, source, requiresGrafanaUi: true });

  expect(sidebarState.setPendingOpenSource).toHaveBeenCalledWith(source);
  expect(sidebarState.openSidebar).toHaveBeenCalledWith(
    'Interactive learning',
    expect.objectContaining({ url: launch.url })
  );
});

it('puts only the opaque guide reference in fullscreen browser history', () => {
  openPreparedGuide({ ...launch, url: 'private-cdn:guide-a' });
  const route = jest.mocked(locationService.push).mock.calls[0]?.[0];
  expect(new URL(route!, 'http://localhost').searchParams.get('doc')).toBe('private-cdn:guide-a');
  expect(route).not.toContain('/internal/packages/');
});

describe.each(['sidebar', 'floating', 'fullscreen'] as const)('automatic %s launch analytics', (surface) => {
  const open = (overrides: Partial<PreparedGuideLaunch> = {}) => {
    jest.mocked(panelModeManager.getMode).mockReturnValue(surface);
    openPreparedGuide({ ...launch, requiresGrafanaUi: surface !== 'fullscreen', ...overrides });
  };

  it('retains public catalog attribution and the selected surface', () => {
    open();
    expect(reportAppInteraction).toHaveBeenCalledWith(UserInteraction.GuideLaunchSurfaceChosen, {
      surface,
      source: 'package_browser',
      requires_grafana_ui: surface !== 'fullscreen',
      content_url: launch.url,
    });
    expect(panelModeManager.setModeTransient).toHaveBeenCalledWith(surface);
  });

  it.each(['backend-guide:secret', 'private-cdn:guide-a', 'https://custom.example/private-name?secret=token'])(
    'omits private attribution for %s',
    (url) => {
      open({ url, title: 'Private title', source: 'home_page' });
      expect(reportAppInteraction).toHaveBeenCalledWith(UserInteraction.GuideLaunchSurfaceChosen, {
        surface,
        source: 'home_page',
        requires_grafana_ui: surface !== 'fullscreen',
      });
    }
  );

  it('omits App Platform identity even with an official-looking URL', () => {
    open({ packageInfo: { repository: 'app-platform' } });
    expect(reportAppInteraction).toHaveBeenCalledWith(UserInteraction.GuideLaunchSurfaceChosen, {
      surface,
      source: 'package_browser',
      requires_grafana_ui: surface !== 'fullscreen',
    });
  });

  it('removes credentials, query and fragment from official URLs', () => {
    open({ url: 'https://user:secret@interactive-learning.grafana.net/path/content.json?token=secret#private' });
    expect(reportAppInteraction).toHaveBeenCalledWith(UserInteraction.GuideLaunchSurfaceChosen, {
      surface,
      source: 'package_browser',
      requires_grafana_ui: surface !== 'fullscreen',
      content_url: 'https://interactive-learning.grafana.net/path/content.json',
    });
  });
});
