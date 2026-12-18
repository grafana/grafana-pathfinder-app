import {
  __resetStepHeadingFocusForTests,
  cancelStepHeadingFocus,
  cancelStepHeadingFocusExceptForTab,
  focusRequestedStepHeading,
  requestStepHeadingFocus,
} from './step-focus';

const STEP = 'https://grafana.com/docs/learning-hub/basic-alerting/01-intro/02-how-alerting-works/';
const OTHER = 'https://grafana.com/docs/learning-hub/basic-alerting/01-intro/03-prerequisites/';

function stepWithHeading(): HTMLElement {
  const root = document.createElement('div');
  root.innerHTML = '<p>intro</p><h1>Journey overview</h1><h2>Later</h2>';
  document.body.appendChild(root);
  return root;
}

afterEach(() => {
  __resetStepHeadingFocusForTests();
  document.body.innerHTML = '';
  jest.useRealTimers();
});

describe('step heading focus', () => {
  it('moves focus to the first heading once the step a navigation asked for is on screen', () => {
    const root = stepWithHeading();

    requestStepHeadingFocus({ tabId: 'tab', url: STEP });
    focusRequestedStepHeading({ current: root }, STEP, 'tab');

    expect(document.activeElement).toBe(root.querySelector('h1'));
    expect(root.querySelector('h1')).toHaveAttribute('tabindex', '-1');
  });

  it('matches the step whatever its trailing slash', () => {
    const root = stepWithHeading();

    requestStepHeadingFocus({ tabId: 'tab', url: STEP });
    focusRequestedStepHeading({ current: root }, STEP.replace(/\/$/, ''), 'tab');

    expect(document.activeElement).toBe(root.querySelector('h1'));
  });

  it('matches the step by the page the content was fetched from, which Learn serves as unstyled.html', () => {
    const root = stepWithHeading();

    requestStepHeadingFocus({ tabId: 'tab', url: STEP });
    focusRequestedStepHeading({ current: root }, `${STEP}unstyled.html`, 'tab');

    expect(document.activeElement).toBe(root.querySelector('h1'));
  });

  it('does not match a different step that merely begins with the requested path', () => {
    const root = stepWithHeading();

    requestStepHeadingFocus({ tabId: 'tab', url: STEP });
    focusRequestedStepHeading({ current: root }, `${STEP}appendix/unstyled.html`, 'tab');

    expect(document.activeElement).toBe(document.body);
  });

  it('leaves focus alone when nothing asked for it', () => {
    const root = stepWithHeading();

    focusRequestedStepHeading({ current: root }, STEP, 'tab');

    expect(document.activeElement).toBe(document.body);
  });

  it('leaves another reader’s content alone and keeps waiting for the step it was asked for', () => {
    const unrelated = stepWithHeading();
    const step = stepWithHeading();
    requestStepHeadingFocus({ tabId: 'tab', url: STEP });

    focusRequestedStepHeading({ current: unrelated }, 'https://example.com/docs/other-guide/', 'tab');
    expect(document.activeElement).toBe(document.body);

    focusRequestedStepHeading({ current: step }, STEP, 'tab');
    expect(document.activeElement).toBe(step.querySelector('h1'));
  });

  it('leaves a reader that is not the tab the navigation was made for alone, even on the same step', () => {
    const otherReader = stepWithHeading();
    const tabReader = stepWithHeading();
    requestStepHeadingFocus({ tabId: 'tab', url: STEP });

    focusRequestedStepHeading({ current: otherReader }, STEP, 'another-tab');
    expect(document.activeElement).toBe(document.body);

    focusRequestedStepHeading({ current: tabReader }, STEP, 'tab');
    expect(document.activeElement).toBe(tabReader.querySelector('h1'));
  });

  it('does not let a reader with no identity take the request', () => {
    const root = stepWithHeading();
    requestStepHeadingFocus({ tabId: 'tab', url: STEP });

    focusRequestedStepHeading({ current: root }, STEP, undefined);

    expect(document.activeElement).toBe(document.body);
  });

  it('keeps a pending request when a navigation that asked for none is cancelled', () => {
    const root = stepWithHeading();
    requestStepHeadingFocus({ tabId: 'tab', url: STEP });

    cancelStepHeadingFocus(undefined);
    focusRequestedStepHeading({ current: root }, STEP, 'tab');

    expect(document.activeElement).toBe(root.querySelector('h1'));
  });

  it('settles after one use, so a later load does not take focus', () => {
    const root = stepWithHeading();
    requestStepHeadingFocus({ tabId: 'tab', url: STEP });
    focusRequestedStepHeading({ current: root }, STEP, 'tab');
    (document.activeElement as HTMLElement).blur();

    focusRequestedStepHeading({ current: root }, STEP, 'tab');

    expect(document.activeElement).toBe(document.body);
  });

  it('forgets a request that was cancelled', () => {
    const root = stepWithHeading();

    const token = requestStepHeadingFocus({ tabId: 'tab', url: STEP });
    cancelStepHeadingFocus(token);
    focusRequestedStepHeading({ current: root }, STEP, 'tab');

    expect(document.activeElement).toBe(document.body);
  });

  it('lets a newer navigation replace the older request, and a late cancel of the older one leave it alone', () => {
    const older = stepWithHeading();
    const newer = stepWithHeading();
    const olderToken = requestStepHeadingFocus({ tabId: 'tab', url: STEP });
    requestStepHeadingFocus({ tabId: 'tab', url: OTHER });

    cancelStepHeadingFocus(olderToken);
    focusRequestedStepHeading({ current: older }, STEP, 'tab');
    expect(document.activeElement).toBe(document.body);

    focusRequestedStepHeading({ current: newer }, OTHER, 'tab');
    expect(document.activeElement).toBe(newer.querySelector('h1'));
  });

  it('drops the request when another tab becomes active, and keeps it for the same tab', () => {
    const root = stepWithHeading();
    requestStepHeadingFocus({ tabId: 'tab', url: STEP });

    cancelStepHeadingFocusExceptForTab('tab');
    cancelStepHeadingFocusExceptForTab('another-tab');
    focusRequestedStepHeading({ current: root }, STEP, 'tab');

    expect(document.activeElement).toBe(document.body);
  });

  it('keeps the request when the tab it was made for stays active', () => {
    const root = stepWithHeading();
    requestStepHeadingFocus({ tabId: 'tab', url: STEP });

    cancelStepHeadingFocusExceptForTab('tab');
    focusRequestedStepHeading({ current: root }, STEP, 'tab');

    expect(document.activeElement).toBe(root.querySelector('h1'));
  });

  it('ignores a request that went unanswered for fifteen seconds', () => {
    jest.useFakeTimers({ now: new Date('2026-12-04T10:00:00Z') });
    const root = stepWithHeading();

    requestStepHeadingFocus({ tabId: 'tab', url: STEP });
    jest.setSystemTime(Date.now() + 15_001);
    focusRequestedStepHeading({ current: root }, STEP, 'tab');

    expect(document.activeElement).toBe(document.body);
  });

  it('falls back to a level-two heading, then to the reader itself, so focus never lands on the page body', () => {
    const withH2 = document.createElement('div');
    withH2.innerHTML = '<h2>Only this</h2>';
    document.body.appendChild(withH2);
    requestStepHeadingFocus({ tabId: 'tab', url: STEP });
    focusRequestedStepHeading({ current: withH2 }, STEP, 'tab');
    expect(document.activeElement).toBe(withH2.querySelector('h2'));

    const bare = document.createElement('div');
    bare.innerHTML = '<p>No heading</p>';
    document.body.appendChild(bare);
    (document.activeElement as HTMLElement).blur();
    requestStepHeadingFocus({ tabId: 'tab', url: STEP });
    focusRequestedStepHeading({ current: bare }, STEP, 'tab');
    expect(document.activeElement).toBe(bare);
    expect(bare).toHaveAttribute('tabindex', '-1');
    expect(() => focusRequestedStepHeading({ current: null }, STEP, 'tab')).not.toThrow();
  });

  it('focuses the cover title rather than an h2 that happens to come before it', () => {
    const cover = document.createElement('div');
    cover.innerHTML = '<h2>Skip to contents</h2><h1>Learn to monitor with Grafana</h1><h2>Contents</h2>';
    document.body.appendChild(cover);

    requestStepHeadingFocus({ tabId: 'tab', url: STEP });
    focusRequestedStepHeading({ current: cover }, STEP, 'tab');

    expect(document.activeElement).toBe(cover.querySelector('h1'));
  });
});
