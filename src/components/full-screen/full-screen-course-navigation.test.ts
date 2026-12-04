import { locationService } from '@grafana/runtime';
import { PLUGIN_BASE_URL } from '../../constants';
import { panelModeManager } from '../../global-state/panel-mode';
import { sidebarState } from '../../global-state/sidebar';
import { reportAppInteraction, UserInteraction } from '../../lib/analytics';
import { StorageKeys } from '../../lib/storage-keys';
import { isExtensionSidebarOwnedByOther } from '../../lib/storage/extension-sidebar';
import { dockOnLeavingFullScreen, type HistoryAction } from './full-screen-autodock';
import type { LearningJourneyTab } from '../../types/content-panel.types';
import {
  getCourseLessonPosition,
  listenForCourseOverviewNavigation,
  navigateToCourseOverview,
  syncFullScreenCourseLocation,
} from './full-screen-course-navigation';

const mockPublish = jest.fn();

jest.mock('@grafana/runtime', () => ({
  ...jest.requireActual('@grafana/runtime'),
  getAppEvents: () => ({ publish: mockPublish }),
}));

jest.mock('../../lib/analytics', () => ({
  ...jest.requireActual('../../lib/analytics'),
  reportAppInteraction: jest.fn(),
}));

jest.mock('../../lib/storage/extension-sidebar', () => ({
  ...jest.requireActual('../../lib/storage/extension-sidebar'),
  isExtensionSidebarOwnedByOther: jest.fn(),
}));

const overviewUrl = 'backend-guide:foundations';
const moduleUrl = 'backend-guide:first-dashboard';
const entry = `${PLUGIN_BASE_URL}/fullscreen?doc=${encodeURIComponent(moduleUrl)}&type=docs&orgId=7`;
const overviewEntry = `${PLUGIN_BASE_URL}/fullscreen?doc=${encodeURIComponent(overviewUrl)}&type=learning-journey&orgId=7`;
const catalog = `${PLUGIN_BASE_URL}/browse?topic=metrics&view=all`;
const dashboard = '/d/course-dashboard/course-dashboard?orgId=7&var-region=west#panel-1';
const moduleTab: LearningJourneyTab = {
  id: 'tab',
  title: 'Build a dashboard',
  baseUrl: moduleUrl,
  currentUrl: moduleUrl,
  type: 'docs',
  error: null,
  isLoading: false,
  content: {
    type: 'interactive',
    url: moduleUrl,
    content: '{}',
    lastFetched: '',
    metadata: { title: 'Build a dashboard', trackMemberBaseUrl: overviewUrl },
  },
};
const coverTab: LearningJourneyTab = {
  ...moduleTab,
  title: 'Grafana Foundations',
  currentUrl: overviewUrl,
  baseUrl: overviewUrl,
  type: 'learning-journey',
  content: {
    type: 'learning-journey',
    url: overviewUrl,
    content: '{}',
    lastFetched: '',
    metadata: {
      title: 'Grafana Foundations',
      learningJourney: { baseUrl: overviewUrl, currentMilestone: 0, totalMilestones: 1, milestones: [] },
    },
  },
};
const saveTabsToStorage = jest.fn().mockResolvedValue(undefined);

beforeEach(() => {
  jest.mocked(reportAppInteraction).mockClear();
  jest.mocked(isExtensionSidebarOwnedByOther).mockReturnValue(false);
  saveTabsToStorage.mockClear();
  mockPublish.mockClear();
  locationService.replace(entry);
  panelModeManager.consumePriorPath();
});

afterEach(() => {
  panelModeManager.consumePriorPath();
  panelModeManager.endTransientSession();
  localStorage.removeItem(StorageKeys.PANEL_MODE);
  sidebarState.setIsSidebarMounted(false);
});

it('keeps the open lesson on hash-only Back and Forward and honors the course breadcrumb', () => {
  locationService.replace(overviewEntry);
  const panel = { getActiveTab: () => moduleTab, loadTab: jest.fn().mockResolvedValue(undefined), saveTabsToStorage };
  const history = locationService.getHistory();
  const stopListening = listenForCourseOverviewNavigation(panel, moduleTab, overviewUrl);

  try {
    locationService.push(`${overviewEntry}#section`);
    history.goBack();
    history.goForward();
    history.goBack();
    expect(panel.loadTab).not.toHaveBeenCalled();

    locationService.push(overviewEntry);
    expect(panel.loadTab).toHaveBeenCalledTimes(1);
    expect(panel.loadTab).toHaveBeenCalledWith(moduleTab.id, overviewUrl, { rejectOnError: true });
  } finally {
    stopListening();
  }
});

it('opens the course overview when browser Back changes the document URL', () => {
  locationService.replace(overviewEntry);
  locationService.push(entry);
  const panel = { getActiveTab: () => moduleTab, loadTab: jest.fn().mockResolvedValue(undefined), saveTabsToStorage };
  const stopListening = listenForCourseOverviewNavigation(panel, moduleTab, overviewUrl);

  try {
    locationService.getHistory().goBack();
    expect(panel.loadTab).toHaveBeenCalledWith(moduleTab.id, overviewUrl, { rejectOnError: true });
  } finally {
    stopListening();
  }
});

it('restores a different track lesson on browser Back and ignores fragment history within that lesson', () => {
  const lessonEntry = `${overviewEntry}&readerLesson=${encodeURIComponent(moduleUrl)}&readerTrack=builder`;
  const history = locationService.getHistory();
  locationService.replace(lessonEntry);
  locationService.push(`${lessonEntry}#example`);
  locationService.push(overviewEntry);
  const panel = { getActiveTab: () => coverTab, loadTab: jest.fn(), saveTabsToStorage };
  const restoreLesson = jest.fn();
  const stopListening = listenForCourseOverviewNavigation(panel, coverTab, overviewUrl, undefined, restoreLesson);
  try {
    history.goBack();
    expect(restoreLesson).toHaveBeenCalledWith({ doc: overviewUrl, milestoneUrl: moduleUrl, trackId: 'builder' });
    history.goBack();
    expect(restoreLesson).toHaveBeenCalledTimes(1);
    expect(panel.loadTab).not.toHaveBeenCalled();
  } finally {
    stopListening();
  }
});

it('keeps the overview URL in the same history entry after successfully loading it', async () => {
  const params = new URLSearchParams({
    doc: overviewUrl,
    type: 'learning-journey',
    readerLesson: moduleUrl,
    readerTrack: 'builder',
    orgId: '7',
  });
  locationService.replace(`${PLUGIN_BASE_URL}/fullscreen?${params.toString()}`);
  const panel = {
    getActiveTab: jest.fn().mockReturnValue(moduleTab),
    loadTab: jest.fn(async () => {
      panel.getActiveTab.mockReturnValue(coverTab);
    }),
    saveTabsToStorage,
  };
  const history = locationService.getHistory();
  const initialLength = history.length;

  await navigateToCourseOverview(panel, moduleTab.id, overviewUrl);

  expect(panel.loadTab).toHaveBeenCalledWith(moduleTab.id, overviewUrl, { rejectOnError: true });
  expect(history.action).toBe('REPLACE');
  expect(history.length).toBe(initialLength);
  expect(locationService.getSearch().get('doc')).toBe(overviewUrl);
  expect(locationService.getSearch().get('type')).toBe('learning-journey');
  expect(locationService.getSearch().has('readerLesson')).toBe(false);
  expect(locationService.getSearch().has('readerTrack')).toBe(false);
  expect(locationService.getSearch().get('orgId')).toBe('7');
  expect(reportAppInteraction).not.toHaveBeenCalled();
});

it('records a track lesson in the current history entry and preserves unrelated URL state', () => {
  locationService.replace({ ...locationService.getLocation(), hash: '#example', state: { example: true } });
  const history = locationService.getHistory();
  const initialLength = history.length;
  const tab = {
    ...moduleTab,
    activeTrackId: 'builder',
    activeTrackMilestones: [{ title: moduleTab.title, number: 1, url: moduleUrl, isActive: true }],
  };

  expect(getCourseLessonPosition(tab, overviewUrl)).toEqual({
    doc: overviewUrl,
    milestoneUrl: moduleUrl,
    trackId: 'builder',
  });
  syncFullScreenCourseLocation(tab);

  expect(history.action).toBe('REPLACE');
  expect(history.length).toBe(initialLength);
  expect(locationService.getSearch().get('doc')).toBe(overviewUrl);
  expect(locationService.getSearch().get('readerLesson')).toBe(moduleUrl);
  expect(locationService.getSearch().get('readerTrack')).toBe('builder');
  expect(locationService.getSearch().get('orgId')).toBe('7');
  expect(locationService.getLocation()).toMatchObject({ hash: '#example', state: { example: true } });
});

it('returns to Explore with its filters if the overview request fails', async () => {
  panelModeManager.capturePriorPath(catalog);
  const panel = {
    getActiveTab: () => moduleTab,
    loadTab: jest.fn().mockRejectedValue(new Error('Overview unavailable')),
    saveTabsToStorage,
  };

  await navigateToCourseOverview(panel, moduleTab.id, overviewUrl);

  const { pathname, search } = locationService.getLocation();
  expect(pathname + search).toBe(catalog);
  expect(reportAppInteraction).toHaveBeenCalledTimes(1);
  expect(reportAppInteraction).toHaveBeenCalledWith(UserInteraction.FullScreenExit, {
    destination: 'none',
    reason: 'return_to_learning',
    return_page: 'explore',
  });
});

it('returns a direct visitor to My Learning when no distinct overview is available', async () => {
  const panel = { getActiveTab: () => moduleTab, loadTab: jest.fn(), saveTabsToStorage };

  await navigateToCourseOverview(panel, moduleTab.id);

  expect(panel.loadTab).not.toHaveBeenCalled();
  expect(locationService.getLocation().pathname).toBe(PLUGIN_BASE_URL);
  expect(sidebarState.getIsSidebarMounted()).toBe(false);
  expect(saveTabsToStorage).not.toHaveBeenCalled();
});

it('keeps the new location when an earlier overview request fails after leaving the reader', async () => {
  const panel = {
    getActiveTab: () => moduleTab,
    loadTab: jest.fn(async () => {
      locationService.push('/dashboards');
      throw new Error('Overview unavailable');
    }),
    saveTabsToStorage,
  };

  await navigateToCourseOverview(panel, moduleTab.id, overviewUrl);

  expect(locationService.getLocation().pathname).toBe('/dashboards');
  expect(reportAppInteraction).not.toHaveBeenCalled();
});

it.each([
  { surface: 'sidebar', occupied: false, destination: 'sidebar' },
  { surface: 'floating', occupied: false, destination: 'floating' },
  { surface: 'sidebar', occupied: true, destination: 'floating' },
] as const)(
  'returns to the same Grafana page in $destination from $surface (sidebar occupied: $occupied)',
  async ({ surface, occupied, destination }) => {
    locationService.replace(overviewEntry);
    panelModeManager.setModePersisted('fullscreen');
    panelModeManager.capturePriorPath(dashboard, surface);
    jest.mocked(isExtensionSidebarOwnedByOther).mockReturnValue(occupied);
    mockPublish.mockClear();
    const panel = { getActiveTab: () => coverTab, loadTab: jest.fn(), saveTabsToStorage };

    const exit = navigateToCourseOverview(panel, coverTab.id);
    expect(saveTabsToStorage).toHaveBeenCalledTimes(1);
    expect(panelModeManager.getMode()).toBe('fullscreen');
    await exit;

    const { pathname, search, hash } = locationService.getLocation();
    expect(pathname + search + hash).toBe(dashboard);
    expect(panelModeManager.getMode()).toBe(destination);
    expect(panelModeManager.getFullScreenOrigin()).toBeNull();
    expect(sidebarState.getIsSidebarMounted()).toBe(destination === 'sidebar');
    if (destination === 'sidebar') {
      expect(mockPublish).toHaveBeenCalledWith(expect.objectContaining({ type: 'open-extension-sidebar' }));
    } else if (occupied) {
      expect(mockPublish).not.toHaveBeenCalled();
    } else {
      expect(mockPublish).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'open-extension-sidebar' }));
    }
    expect(reportAppInteraction).toHaveBeenCalledTimes(1);
    expect(reportAppInteraction).toHaveBeenCalledWith(UserInteraction.FullScreenExit, {
      destination,
      reason: 'manual_exit',
      return_page: 'grafana',
    });
  }
);

it('keeps the new location when the user leaves while the course is saving', async () => {
  panelModeManager.setModePersisted('fullscreen');
  panelModeManager.capturePriorPath(dashboard, 'sidebar');
  mockPublish.mockClear();
  const panel = { getActiveTab: () => coverTab, loadTab: jest.fn(), saveTabsToStorage };
  const exit = navigateToCourseOverview(panel, coverTab.id);
  locationService.push('/alerting/list');
  await exit;

  expect(locationService.getLocation().pathname).toBe('/alerting/list');
  expect(mockPublish).not.toHaveBeenCalled();
  expect(reportAppInteraction).not.toHaveBeenCalled();
});

it.each(
  [false, true].flatMap((automatic) => [PLUGIN_BASE_URL, catalog].map((returnPath) => ({ automatic, returnPath })))
)(
  'can open the sidebar after course Back to $returnPath with a fullscreen preference (automatic: $automatic)',
  async ({ automatic, returnPath }) => {
    jest.useFakeTimers();
    locationService.replace(overviewEntry);
    panelModeManager.setModePersisted('fullscreen');
    if (automatic) {
      panelModeManager.setModeTransient('fullscreen');
    }
    panelModeManager.capturePriorPath(returnPath);
    sidebarState.setIsSidebarMounted(true);
    mockPublish.mockClear();
    const stopListening = locationService
      .getHistory()
      .listen((location: { pathname: string }, action: HistoryAction) => {
        dockOnLeavingFullScreen({
          pathname: location.pathname,
          fullScreenPathname: `${PLUGIN_BASE_URL}/fullscreen`,
          myPluginId: 'grafana-pathfinder-app',
          guideUrl: overviewUrl,
          title: coverTab.title,
          action,
        });
      });
    try {
      await navigateToCourseOverview(
        { getActiveTab: () => coverTab, loadTab: jest.fn(), saveTabsToStorage },
        coverTab.id
      );
      jest.runOnlyPendingTimers();
      const location = locationService.getLocation();
      expect(location.pathname + location.search).toBe(returnPath);
      expect(panelModeManager.getMode()).toBe('sidebar');
      expect(localStorage.getItem(StorageKeys.PANEL_MODE)).toBe(automatic ? 'fullscreen' : 'sidebar');
      expect(sidebarState.getIsSidebarMounted()).toBe(false);
      expect(mockPublish).not.toHaveBeenCalled();
      expect(reportAppInteraction).toHaveBeenCalledTimes(1);
      expect(reportAppInteraction).toHaveBeenCalledWith(UserInteraction.FullScreenExit, {
        destination: 'none',
        reason: 'return_to_learning',
        return_page: returnPath === catalog ? 'explore' : 'learn',
      });

      sidebarState.openSidebar('Interactive learning');
      expect(sidebarState.getIsSidebarMounted()).toBe(true);
      expect(mockPublish).toHaveBeenCalledWith(expect.objectContaining({ type: 'open-extension-sidebar' }));
    } finally {
      stopListening();
      jest.useRealTimers();
    }
  }
);
