import { cancelStepHeadingFocus, focusRequestedStepHeading, requestStepHeadingFocus } from './step-focus';

function stepWithHeading(): HTMLElement {
  const root = document.createElement('div');
  root.innerHTML = '<p>intro</p><h1>Journey overview</h1><h2>Later</h2>';
  document.body.appendChild(root);
  return root;
}

afterEach(() => {
  cancelStepHeadingFocus();
  document.body.innerHTML = '';
  jest.useRealTimers();
});

describe('step heading focus', () => {
  it('moves focus to the first heading once a navigation asked for it', () => {
    const root = stepWithHeading();

    requestStepHeadingFocus();
    focusRequestedStepHeading({ current: root });

    expect(document.activeElement).toBe(root.querySelector('h1'));
    expect(root.querySelector('h1')).toHaveAttribute('tabindex', '-1');
  });

  it('leaves focus alone when nothing asked for it', () => {
    const root = stepWithHeading();

    focusRequestedStepHeading({ current: root });

    expect(document.activeElement).toBe(document.body);
  });

  it('settles after one use, so a later load does not take focus', () => {
    const root = stepWithHeading();
    requestStepHeadingFocus();
    focusRequestedStepHeading({ current: root });
    (document.activeElement as HTMLElement).blur();

    focusRequestedStepHeading({ current: root });

    expect(document.activeElement).toBe(document.body);
  });

  it('forgets a request that was cancelled', () => {
    const root = stepWithHeading();

    requestStepHeadingFocus();
    cancelStepHeadingFocus();
    focusRequestedStepHeading({ current: root });

    expect(document.activeElement).toBe(document.body);
  });

  it('ignores a request that went unanswered for fifteen seconds', () => {
    jest.useFakeTimers({ now: new Date('2026-12-04T10:00:00Z') });
    const root = stepWithHeading();

    requestStepHeadingFocus();
    jest.setSystemTime(Date.now() + 15_001);
    focusRequestedStepHeading({ current: root });

    expect(document.activeElement).toBe(document.body);
  });

  it('falls back to a level-two heading, and does nothing for a step with none', () => {
    const withH2 = document.createElement('div');
    withH2.innerHTML = '<h2>Only this</h2>';
    document.body.appendChild(withH2);
    requestStepHeadingFocus();
    focusRequestedStepHeading({ current: withH2 });
    expect(document.activeElement).toBe(withH2.querySelector('h2'));

    const bare = document.createElement('div');
    bare.innerHTML = '<p>No heading</p>';
    document.body.appendChild(bare);
    (document.activeElement as HTMLElement).blur();
    requestStepHeadingFocus();
    focusRequestedStepHeading({ current: bare });
    expect(document.activeElement).toBe(document.body);
    expect(() => focusRequestedStepHeading({ current: null })).not.toThrow();
  });
});
