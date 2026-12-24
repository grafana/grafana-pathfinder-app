/**
 * Tests for the shared `auto-launch-tutorial` listener hook used by the
 * sidebar, floating panel, and fullscreen panel.
 *
 * The hook owns the routing decision (`shouldOpenAsLearningJourney`) and
 * the source-coercion boundary (`coerceLaunchSource`) so all surfaces
 * agree on what the event means. These tests pin the routing matrix down
 * and verify the optional callbacks fire at the right time.
 */

import { renderHook } from '@testing-library/react';
import { reportAuthoringGuideOpened } from '../lib/authoring-guide-analytics';

jest.mock('../lib/authoring-guide-analytics', () => ({ reportAuthoringGuideOpened: jest.fn() }));
beforeEach(() => jest.mocked(reportAuthoringGuideOpened).mockClear());
import { useAutoLaunchTutorial, type AutoLaunchPanel } from './useAutoLaunchTutorial';
import { autoLaunchChannel, readerReturnChannel, type AutoLaunchTutorialDetail } from '../global-state/auto-launch';

function makePanel() {
  return {
    openLearningJourney: jest.fn(),
    openDocsPage: jest.fn(),
  };
}

function asPanel(panel: ReturnType<typeof makePanel>): AutoLaunchPanel {
  return panel as unknown as AutoLaunchPanel;
}

function dispatchAutoLaunch(detail: Partial<AutoLaunchTutorialDetail> = {}) {
  autoLaunchChannel.emit(detail as AutoLaunchTutorialDetail);
}

describe('useAutoLaunchTutorial', () => {
  it('asks the panel to reuse a tab for a learning journey launch too', () => {
    const panel = makePanel();
    renderHook(() => useAutoLaunchTutorial(asPanel(panel)));
    const detail = { url: 'https://interactive-learning.grafana.net/tutorial/x', title: 'Journey', type: 'learning-journey' };
    dispatchAutoLaunch(detail);
    expect(panel.openLearningJourney).toHaveBeenCalledWith(
      detail.url,
      detail.title,
      expect.objectContaining({ reuseExisting: true })
    );
  });

  it('asks the panel to reuse a tab that already shows the guide', () => {
    const panel = makePanel();
    renderHook(() => useAutoLaunchTutorial(asPanel(panel)));
    const detail = { url: 'bundled:first-dashboard', title: 'Your first dashboard' };
    dispatchAutoLaunch(detail);
    expect(panel.openDocsPage).toHaveBeenCalledWith(detail.url, detail.title, expect.objectContaining({ reuseExisting: true }));
  });

  afterEach(() => {
    // Drain any value latched by a test that emitted while unsubscribed so it
    // cannot leak into the next test's mount.
    autoLaunchChannel.subscribe(() => {})();
  });

  it('reports a direct lesson launch once without counting rerenders or handoff skips', () => {
    const panel = makePanel();
    const options = { skipLaunch: () => false };
    const { rerender } = renderHook(() => useAutoLaunchTutorial(asPanel(panel), options));
    const detail = {
      url: 'bundled:create-your-first-guide/content.json',
      title: 'Lesson',
      type: 'interactive',
      source: 'private-query-value',
    };
    dispatchAutoLaunch(detail);
    expect(reportAuthoringGuideOpened).toHaveBeenCalledTimes(1);
    expect(reportAuthoringGuideOpened).toHaveBeenCalledWith(detail.url, 'direct_link');
    rerender();
    expect(reportAuthoringGuideOpened).toHaveBeenCalledTimes(1);
    options.skipLaunch = () => true;
    rerender();
    dispatchAutoLaunch(detail);
    expect(reportAuthoringGuideOpened).toHaveBeenCalledTimes(1);
    expect(panel.openDocsPage).toHaveBeenCalledTimes(1);
  });

  it('restores a reader position queued before the sidebar mounts', () => {
    const position = { doc: 'backend-guide:path', milestoneUrl: 'backend-guide:three', trackId: 'builder' };
    readerReturnChannel.emit(position);
    const panel = { ...makePanel(), restoreReaderPosition: jest.fn() };
    renderHook(() => useAutoLaunchTutorial(panel));
    expect(panel.restoreReaderPosition).toHaveBeenCalledWith(position);
    expect(panel.openDocsPage).not.toHaveBeenCalled();
  });

  it('delivers a launch emitted before the hook mounts (latched replay, race fix)', () => {
    // Producers can emit before the lazy panel's listener attaches; the latch
    // must replay the request to the hook when it subscribes on mount.
    autoLaunchChannel.emit({ url: 'bundled:late', title: 'Late', type: 'docs', source: 'url_param' });

    const panel = makePanel();
    renderHook(() => useAutoLaunchTutorial(asPanel(panel)));

    expect(panel.openDocsPage).toHaveBeenCalledWith(
      'bundled:late',
      'Late',
      expect.objectContaining({ source: 'url_param' })
    );
  });

  it('routes type=learning-journey through openLearningJourney', () => {
    const panel = makePanel();
    renderHook(() => useAutoLaunchTutorial(asPanel(panel)));

    dispatchAutoLaunch({
      url: 'https://grafana.com/docs/learning-journeys/foo',
      title: 'Foo',
      type: 'learning-journey',
      source: 'url_param',
    });

    expect(panel.openLearningJourney).toHaveBeenCalledWith(
      'https://grafana.com/docs/learning-journeys/foo',
      'Foo',
      // url_param is a recognised LaunchSource and should pass through.
      expect.objectContaining({ source: 'url_param' })
    );
    expect(panel.openDocsPage).not.toHaveBeenCalled();
  });

  it('routes source=learning-hub through openLearningJourney even when type is omitted', () => {
    const panel = makePanel();
    renderHook(() => useAutoLaunchTutorial(asPanel(panel)));

    dispatchAutoLaunch({ url: 'bundled:foo', title: 'Foo', source: 'learning-hub' });

    expect(panel.openLearningJourney).toHaveBeenCalled();
    expect(panel.openDocsPage).not.toHaveBeenCalled();
  });

  it('routes everything else through openDocsPage', () => {
    const panel = makePanel();
    renderHook(() => useAutoLaunchTutorial(asPanel(panel)));

    dispatchAutoLaunch({ url: 'bundled:foo', title: 'Foo', type: 'docs' });

    expect(panel.openDocsPage).toHaveBeenCalledWith(
      'bundled:foo',
      'Foo',
      expect.objectContaining({ source: undefined })
    );
    expect(panel.openLearningJourney).not.toHaveBeenCalled();
  });

  it('passes the auto_open_guide_experiment source through as a typed LaunchSource', () => {
    // An unknown literal would be coerced to undefined and lose the experiment's attribution.
    const panel = makePanel();
    renderHook(() => useAutoLaunchTutorial(asPanel(panel)));

    dispatchAutoLaunch({
      url: 'bundled:onboarding',
      title: 'Onboarding',
      type: 'docs-page',
      source: 'auto_open_guide_experiment',
    });

    expect(panel.openDocsPage).toHaveBeenCalledWith(
      'bundled:onboarding',
      'Onboarding',
      expect.objectContaining({ source: 'auto_open_guide_experiment' })
    );
  });

  it('coerces unknown source strings to undefined at the boundary (no typo poisoning)', () => {
    const panel = makePanel();
    renderHook(() => useAutoLaunchTutorial(asPanel(panel)));

    dispatchAutoLaunch({ url: 'bundled:foo', title: 'Foo', type: 'docs', source: 'totally-unknown-source' });

    // The hook calls `coerceLaunchSource` which returns null for unknown
    // literals; the hook then converts that to undefined before passing on.
    expect(panel.openDocsPage).toHaveBeenCalledWith('bundled:foo', 'Foo', {
      source: undefined,
      reuseExisting: true,
    });
  });

  it('skips the panel call when url/title are missing but still fires onIncoming', () => {
    const panel = makePanel();
    const onIncoming = jest.fn();
    renderHook(() => useAutoLaunchTutorial(asPanel(panel), { onIncoming }));

    dispatchAutoLaunch({ url: '', title: 'Foo' });

    expect(onIncoming).toHaveBeenCalledTimes(1);
    expect(panel.openDocsPage).not.toHaveBeenCalled();
    expect(panel.openLearningJourney).not.toHaveBeenCalled();
    expect(reportAuthoringGuideOpened).not.toHaveBeenCalled();
  });

  it('fires onIncoming synchronously before the panel is mutated (in-flight gate use case)', () => {
    const panel = makePanel();
    const order: string[] = [];
    const onIncoming = jest.fn(() => {
      order.push('onIncoming');
    });
    panel.openDocsPage.mockImplementation(() => {
      order.push('open');
    });

    renderHook(() => useAutoLaunchTutorial(asPanel(panel), { onIncoming }));
    dispatchAutoLaunch({ url: 'bundled:foo', title: 'Foo', type: 'docs' });

    expect(order).toEqual(['onIncoming', 'open']);
  });

  it('fires onLaunched after the panel call with the openedAsLearningJourney flag', () => {
    const panel = makePanel();
    const onLaunched = jest.fn();
    renderHook(() => useAutoLaunchTutorial(asPanel(panel), { onLaunched }));

    dispatchAutoLaunch({ url: 'bundled:foo', title: 'Foo', type: 'learning-journey' });
    expect(onLaunched).toHaveBeenCalledWith(expect.objectContaining({ url: 'bundled:foo' }), true);

    dispatchAutoLaunch({ url: 'bundled:bar', title: 'Bar', type: 'docs' });
    expect(onLaunched).toHaveBeenLastCalledWith(expect.objectContaining({ url: 'bundled:bar' }), false);
  });

  it('does NOT fire onLaunched when url/title are missing (it represents a routed event)', () => {
    const panel = makePanel();
    const onLaunched = jest.fn();
    renderHook(() => useAutoLaunchTutorial(asPanel(panel), { onLaunched }));

    dispatchAutoLaunch({ url: '', title: 'Foo' });

    expect(onLaunched).not.toHaveBeenCalled();
  });

  it('skips the panel call when skipLaunch returns true but still fires onIncoming', () => {
    const panel = makePanel();
    const onIncoming = jest.fn();
    renderHook(() =>
      useAutoLaunchTutorial(asPanel(panel), {
        onIncoming,
        skipLaunch: () => true,
      })
    );

    dispatchAutoLaunch({ url: 'bundled:foo', title: 'Foo', type: 'learning-journey' });

    expect(onIncoming).toHaveBeenCalledTimes(1);
    expect(panel.openLearningJourney).not.toHaveBeenCalled();
    expect(panel.openDocsPage).not.toHaveBeenCalled();
  });

  it('unsubscribes on unmount so re-mounts do not double-route', () => {
    const panel = makePanel();
    const { unmount } = renderHook(() => useAutoLaunchTutorial(asPanel(panel)));

    unmount();
    dispatchAutoLaunch({ url: 'bundled:foo', title: 'Foo', type: 'docs' });

    expect(panel.openDocsPage).not.toHaveBeenCalled();
  });
});
