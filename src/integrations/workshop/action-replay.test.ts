import { NavigationManager } from '../../interactive-engine';
import type { InteractiveStepEvent } from '../../types/collaboration.types';
import { ActionReplaySystem } from './action-replay';

jest.mock('@grafana/runtime', () => ({
  ...jest.requireActual('@grafana/runtime'),
  getAppEvents: () => ({ publish: jest.fn() }),
}));

const count = () =>
  document.querySelectorAll('.interactive-highlight-outline, .interactive-highlight-dot, .interactive-comment-box')
    .length;

beforeAll(() => {
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView = jest.fn();
});
afterEach(() => jest.useRealTimers());

it('lets an attendee dismiss a replayed highlight by clicking somewhere else', async () => {
  jest.useFakeTimers();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  document.body.innerHTML = '<button id="save">Save</button>';
  document.querySelector('button')!.getBoundingClientRect = () => new DOMRect(100, 100, 50, 50);
  const replay = new ActionReplaySystem('guided', new NavigationManager());

  const handled = replay.handleEvent({
    type: 'show_me',
    stepId: 'step-1',
    sessionId: 'session',
    senderId: 'presenter',
    timestamp: 1,
    action: { targetAction: 'highlight', refTarget: '#save', targetComment: 'Save it' },
  } as InteractiveStepEvent);
  await jest.advanceTimersByTimeAsync(3000);
  await handled;
  expect(count()).toBe(2);

  document.body.click();

  expect(count()).toBe(0);
});
