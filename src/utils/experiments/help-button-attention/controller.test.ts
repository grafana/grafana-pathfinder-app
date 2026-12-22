import type { Experiment, ExperimentState } from '@grafana-experiments/sdk';
import { findHelpButton, observeHelpButton, type LearnButton } from './controller';

type Variant = 'control' | 'treatment';

const active = (variant: Variant): ExperimentState => ({
  status: 'active',
  variant,
  assignment: {
    experiment_id: 'test',
    experiment_group: 'test',
    flag_key: 'test',
    variant,
    session_id: 'session',
    exposure_id: 'exposure',
  },
});

function addButton(expanded: string | null = 'false', label = 'Help') {
  const button = document.createElement('button');
  button.setAttribute('aria-label', label);
  if (expanded !== null) {
    button.setAttribute('aria-expanded', expanded);
  }
  const icon = document.createElement('span');
  icon.dataset.testid = 'icon-question-circle';
  button.append(icon);
  const toolbar = document.querySelector('[data-testid="data-testid Nav toolbar"]') ?? document.createElement('div');
  toolbar.setAttribute('data-testid', 'data-testid Nav toolbar');
  toolbar.append(button);
  document.body.append(toolbar);
  jest.spyOn(button, 'getBoundingClientRect').mockReturnValue({
    width: 32,
    height: 32,
    top: 10,
    left: 10,
    right: 42,
    bottom: 42,
    x: 10,
    y: 10,
    toJSON: () => ({}),
  });
  return button;
}

async function frame() {
  await Promise.resolve();
  jest.advanceTimersByTime(20);
  await Promise.resolve();
  await Promise.resolve();
}

const learnButton = () => document.querySelector<HTMLButtonElement>('[data-testid="learn"]');

let stop: () => void;
function setup(
  variant: Variant = 'treatment',
  {
    enrolled = false,
    attentionDismissed = false,
    eligible = true,
    entrance = undefined as Promise<void> | undefined,
  } = {}
) {
  let state: ExperimentState = { status: 'inactive' };
  let open = false;
  let eligibilityChanged = () => {};
  let openListener = () => {};
  const flags = { enrolled, attentionDismissed, attentionExpired: false, tooltipDismissed: false };
  const activate = jest.fn(async (_options?: { signal?: AbortSignal }) => {
    state = active(variant);
    return state;
  });
  const experiment: Experiment = { id: 'test', activate, getSnapshot: () => state, subscribe: () => () => {} };
  const reportClick = jest.fn();
  const openLearning = jest.fn();
  const removeTooltip = jest.fn();
  const showTooltip = jest.fn((_anchor: HTMLButtonElement, _dismiss: () => void, _expire: () => void) => removeTooltip);
  const expireTooltip = jest.fn(() => {
    flags.attentionExpired = true;
    flags.tooltipDismissed = true;
  });
  const dismissTooltip = jest.fn(() => {
    flags.tooltipDismissed = true;
  });
  const showLearnButton = jest.fn((help: HTMLButtonElement, onClick: () => void, _animate: boolean): LearnButton => {
    const element = document.createElement('button');
    element.dataset.testid = 'learn';
    element.addEventListener('click', onClick);
    help.before(element);
    return {
      element,
      ready: entrance,
      setAttention: (attention) => {
        element.dataset.attention = String(attention);
      },
      setActive: (active) => {
        element.setAttribute('aria-expanded', String(active));
      },
      remove: () => element.remove(),
    };
  });
  localStorage.removeItem('test-attention');
  stop = observeHelpButton({
    experiment,
    attentionKey: 'test-attention',
    reportPresentation: jest.fn(),
    isEligible: () => eligible,
    isMembershipExpired: () => false,
    subscribeToEligibility: (listener) => {
      eligibilityChanged = listener;
      return () => {};
    },
    helpLabel: 'Help',
    isOpen: () => open,
    subscribeToOpen: (fn) => {
      openListener = fn;
      return () => {};
    },
    isEnrolled: () => flags.enrolled,
    markEnrolled: () => {
      flags.enrolled = true;
    },
    isAttentionExpired: () => flags.attentionExpired,
    isAttentionDismissed: () => flags.attentionDismissed,
    dismissAttention: () => {
      flags.attentionDismissed = true;
    },
    reportClick,
    openLearning,
    showLearnButton,
    showTooltip,
    isTooltipDismissed: () => flags.tooltipDismissed,
    dismissTooltip,
    expireTooltip,
  });
  return {
    flags,
    setEligible: (next: boolean) => {
      eligible = next;
      eligibilityChanged();
    },
    activate,
    reportClick,
    openLearning,
    showLearnButton,
    showTooltip,
    removeTooltip,
    dismissTooltip,
    expireTooltip,
    setOpen: (next: boolean) => {
      open = next;
      openListener();
    },
  };
}

beforeEach(() => {
  jest.useFakeTimers();
});
afterEach(() => {
  stop?.();
  document.body.replaceChildren();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('tracks one Help click in control without adding a Learn button or changing the native action', async () => {
  const help = addButton();
  const native = jest.fn();
  help.addEventListener('click', native);
  const runtime = setup('control');
  await frame();
  await frame();
  expect(runtime.activate).toHaveBeenCalledTimes(1);
  expect(learnButton()).toBeNull();
  help.click();
  help.click();
  expect(runtime.reportClick).toHaveBeenCalledTimes(1);
  expect(runtime.reportClick).toHaveBeenCalledWith('help');
  expect(native).toHaveBeenCalledTimes(2);
  expect(runtime.flags.attentionDismissed).toBe(true);
});

it.each(['treatment'] as const)(
  'adds a highlighted Learn button before Help in %s that stays after it is used',
  async (variant) => {
    const help = addButton();
    const runtime = setup(variant);
    await frame();
    await frame();
    const learn = learnButton()!;
    expect(learn.nextElementSibling).toBe(help);
    expect(learn.dataset.attention).toBe('true');
    learn.click();
    expect(runtime.reportClick).toHaveBeenCalledWith('learn');
    expect(runtime.openLearning).toHaveBeenCalledTimes(1);
    expect(learn.dataset.attention).toBe('false');
    runtime.setOpen(true);
    help.setAttribute('aria-expanded', 'true');
    await frame();
    expect(learnButton()).toBe(learn);
    runtime.setOpen(false);
    help.setAttribute('aria-expanded', 'false');
    await frame();
    learn.click();
    help.click();
    expect(learnButton()).toBe(learn);
    expect(runtime.openLearning).toHaveBeenCalledTimes(2);
    expect(runtime.reportClick).toHaveBeenCalledTimes(1);
  }
);

it('attributes a first Help click in a treatment arm and keeps the Learn button', async () => {
  const help = addButton();
  const runtime = setup('treatment');
  await frame();
  await frame();
  help.click();
  expect(runtime.reportClick).toHaveBeenCalledWith('help');
  expect(runtime.openLearning).not.toHaveBeenCalled();
  expect(learnButton()?.dataset.attention).toBe('false');
});

it.each([null])('does not enroll unsupported toolbar buttons (%s)', async (expanded) => {
  addButton(expanded);
  const runtime = setup();
  await frame();
  expect(runtime.activate).not.toHaveBeenCalled();
});

it('does not enroll hidden, offscreen or ambiguous buttons', async () => {
  const button = addButton();
  button.style.visibility = 'hidden';
  const runtime = setup();
  await frame();
  expect(runtime.activate).not.toHaveBeenCalled();
  button.style.visibility = 'visible';
  const other = addButton();
  await frame();
  expect(runtime.activate).not.toHaveBeenCalled();
  other.remove();
  jest.mocked(button.getBoundingClientRect).mockReturnValue({ ...button.getBoundingClientRect(), top: 10000 });
  await frame();
  expect(runtime.activate).not.toHaveBeenCalled();
});

it('shows a neutral button after learning opened before the Help button was found', async () => {
  const runtime = setup();
  runtime.setOpen(true);
  await frame();
  runtime.setOpen(false);
  addButton();
  await frame();
  await frame();
  expect(runtime.activate).toHaveBeenCalledTimes(1);
  expect(learnButton()?.dataset.attention).toBe('false');
  expect(runtime.showTooltip).not.toHaveBeenCalled();
});

it('ends attention when another route opens Pathfinder and never reports a toolbar click', async () => {
  const help = addButton();
  const runtime = setup();
  await frame();
  await frame();
  runtime.setOpen(true);
  expect(learnButton()?.dataset.attention).toBe('false');
  runtime.setOpen(false);
  await frame();
  help.click();
  learnButton()!.click();
  expect(runtime.reportClick).not.toHaveBeenCalled();
  expect(runtime.openLearning).toHaveBeenCalledTimes(1);
});

it('restores the Learn button without attention for a tab that already used it', async () => {
  const help = addButton('true');
  const runtime = setup('treatment', { enrolled: true, attentionDismissed: true });
  await frame();
  await frame();
  expect(runtime.activate).toHaveBeenCalledTimes(1);
  expect(learnButton()?.nextElementSibling).toBe(help);
  expect(learnButton()?.dataset.attention).toBe('false');
});

it('handles delayed toolbar mounting and replacement without reactivating', async () => {
  const runtime = setup();
  await frame();
  expect(runtime.activate).not.toHaveBeenCalled();
  const first = addButton();
  await frame();
  await frame();
  expect(learnButton()?.nextElementSibling).toBe(first);
  first.remove();
  const second = addButton();
  await frame();
  expect(document.querySelectorAll('[data-testid="learn"]')).toHaveLength(1);
  expect(learnButton()?.nextElementSibling).toBe(second);
  expect(runtime.activate).toHaveBeenCalledTimes(1);
  learnButton()!.remove();
  await frame();
  expect(learnButton()?.nextElementSibling).toBe(second);
});

it('does not abort reactivation for an enrolled user with learning open', async () => {
  addButton();
  const runtime = setup('treatment', { enrolled: true, attentionDismissed: true });
  runtime.activate.mockImplementation(() => new Promise(() => {}));
  runtime.setOpen(true);
  await frame();
  runtime.setOpen(true);
  const options = (runtime.activate.mock.calls as unknown as Array<[{ signal: AbortSignal }]>)[0]![0];
  expect(options.signal.aborted).toBe(false);
});

it('aborts activation when the target disappears', async () => {
  const button = addButton();
  const runtime = setup();
  runtime.activate.mockImplementation(() => new Promise(() => {}));
  await frame();
  const options = (runtime.activate.mock.calls as unknown as Array<[{ signal: AbortSignal }]>)[0]![0];
  button.remove();
  await frame();
  expect(options.signal.aborted).toBe(true);
  expect(runtime.reportClick).not.toHaveBeenCalled();
});

it('dismisses the hint and highlight without consuming the first toolbar click', async () => {
  addButton();
  const runtime = setup('treatment');
  await frame();
  await frame();
  expect(runtime.showTooltip).toHaveBeenCalledTimes(1);
  expect(runtime.showTooltip.mock.calls[0]![0]).toBe(learnButton());
  runtime.showTooltip.mock.calls[0]![1]();
  await frame();
  expect(runtime.removeTooltip).toHaveBeenCalledTimes(1);
  expect(runtime.dismissTooltip).toHaveBeenCalledTimes(1);
  expect(learnButton()?.dataset.attention).toBe('false');
  expect(runtime.showTooltip).toHaveBeenCalledTimes(1);
  learnButton()!.click();
  expect(runtime.reportClick).toHaveBeenCalledWith('learn');
});

it('ends the attention highlight with the hint when it expires, without reporting a click', async () => {
  addButton();
  const runtime = setup('treatment');
  await frame();
  await frame();
  runtime.showTooltip.mock.calls[0]![2]();
  await frame();
  expect(runtime.removeTooltip).toHaveBeenCalledTimes(1);
  expect(runtime.expireTooltip).toHaveBeenCalledTimes(1);
  expect(runtime.dismissTooltip).not.toHaveBeenCalled();
  expect(runtime.reportClick).not.toHaveBeenCalled();
  expect(runtime.showTooltip).toHaveBeenCalledTimes(1);
  expect(runtime.flags.attentionDismissed).toBe(false);
  expect(runtime.flags.attentionExpired).toBe(true);
  expect(learnButton()?.dataset.attention).toBe('false');
});

it('removes the hint immediately when another route opens Pathfinder', async () => {
  addButton();
  const runtime = setup('treatment');
  await frame();
  await frame();
  runtime.setOpen(true);
  expect(runtime.removeTooltip).toHaveBeenCalledTimes(1);
  expect(runtime.reportClick).not.toHaveBeenCalled();
});

it('marks Learn as toggled while Help reports the panel open', async () => {
  const help = addButton();
  setup('treatment');
  await frame();
  await frame();
  expect(learnButton()?.getAttribute('aria-expanded')).toBe('false');
  help.setAttribute('aria-expanded', 'true');
  await frame();
  await frame();
  expect(learnButton()?.getAttribute('aria-expanded')).toBe('true');
  help.setAttribute('aria-expanded', 'false');
  await frame();
  await frame();
  expect(learnButton()?.getAttribute('aria-expanded')).toBe('false');
});

it('removes the Learn button on stop', async () => {
  addButton();
  setup();
  await frame();
  await frame();
  expect(learnButton()).not.toBeNull();
  stop();
  expect(learnButton()).toBeNull();
});

it('ignores a page help icon when no toolbar Help control exists', () => {
  const pageHelp = addButton();
  document.body.append(pageHelp);
  expect(findHelpButton()).toBeUndefined();
});

it('finds localized toolbar Help despite matching page and form icons', () => {
  const help = addButton('false', 'Hilfe');
  const pageHelp = addButton('false', 'Help');
  const formHelp = addButton('false', 'Hilfe');
  document.body.append(pageHelp, formHelp);
  expect(findHelpButton()).toBe(help);
});

it('ignores the small-screen Help dropdown, whose trigger also carries aria-expanded', () => {
  const help = addButton();
  expect(findHelpButton('Help', true, 544)).toBe(help);
  const width = window.innerWidth;
  try {
    window.innerWidth = 375;
    expect(findHelpButton('Help', true, 544)).toBeUndefined();
    expect(findHelpButton('Help', false, 544)).toBeUndefined();
  } finally {
    window.innerWidth = width;
  }
});

it('stays idle while ineligible and enrolls once eligibility is confirmed', async () => {
  addButton();
  const runtime = setup('treatment', { eligible: false });
  await frame();
  await frame();
  expect(runtime.activate).not.toHaveBeenCalled();
  expect(learnButton()).toBeNull();
  runtime.setEligible(true);
  await frame();
  await frame();
  expect(runtime.activate).toHaveBeenCalledTimes(1);
  expect(learnButton()).not.toBeNull();
});

it('ignores toolbar clicks and removes Learn once eligibility is lost', async () => {
  const help = addButton();
  const runtime = setup();
  await frame();
  await frame();
  const learn = learnButton()!;
  runtime.setEligible(false);
  learn.click();
  help.click();
  expect(runtime.openLearning).not.toHaveBeenCalled();
  expect(runtime.reportClick).not.toHaveBeenCalled();
  expect(runtime.flags.attentionDismissed).toBe(false);
  await frame();
  expect(learnButton()).toBeNull();
  expect(runtime.removeTooltip).toHaveBeenCalledTimes(1);
  help.click();
  expect(runtime.reportClick).not.toHaveBeenCalled();
});

it('aborts a pending activation when eligibility is lost', async () => {
  addButton();
  const runtime = setup();
  let signal: AbortSignal | undefined;
  runtime.activate.mockImplementationOnce((options) => {
    signal = options?.signal;
    return new Promise(() => {});
  });
  await frame();
  expect(signal?.aborted).toBe(false);
  runtime.setEligible(false);
  expect(signal?.aborted).toBe(true);
  await frame();
  expect(learnButton()).toBeNull();
});

it('holds the hint until the Learn entrance finishes', async () => {
  addButton();
  let finishEntrance = () => {};
  const runtime = setup('treatment', { entrance: new Promise<void>((resolve) => (finishEntrance = resolve)) });
  await frame();
  await frame();
  expect(learnButton()).not.toBeNull();
  expect(runtime.showTooltip).not.toHaveBeenCalled();
  finishEntrance();
  await frame();
  await frame();
  expect(runtime.showTooltip).toHaveBeenCalledTimes(1);
});

it('animates only the first appearance of Learn', async () => {
  addButton();
  const runtime = setup();
  await frame();
  await frame();
  learnButton()!.remove();
  await frame();
  await frame();
  expect(learnButton()).not.toBeNull();
  expect(learnButton()?.dataset.attention).toBe('true');
  runtime.showTooltip.mock.calls.at(-1)![2]();
  expect(runtime.expireTooltip).toHaveBeenCalledTimes(1);
  expect(learnButton()?.dataset.attention).toBe('false');
  expect(runtime.showLearnButton.mock.calls.map((call) => call[2])).toEqual([true, false]);
});
