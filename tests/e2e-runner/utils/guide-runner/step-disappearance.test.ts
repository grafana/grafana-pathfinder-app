jest.mock('@playwright/test', () => ({
  expect: (locator: { getAttribute(name: string): Promise<string | null> }) => ({
    toBeEnabled: async () => undefined,
    toHaveAttribute: async (name: string, value: string) => {
      if ((await locator.getAttribute(name)) !== value) {
        throw new Error(`Expected ${name}="${value}"`);
      }
    },
  }),
}));
jest.mock('./requirements', () => ({
  handleRequirementsWithFix: jest.fn().mockResolvedValue({ requirements: { requirementsMet: true, status: 'met' } }),
  validateSession: jest.fn().mockResolvedValue({ valid: true }),
}));
jest.mock('./badge-celebrations', () => ({ dismissBadgeCelebrations: jest.fn().mockResolvedValue(undefined) }));

import type { Page } from '@playwright/test';

import { testIds } from '../../../../src/constants/testIds';
import { discoverStepsFromDOM } from './discovery';
import { waitForStepToReturn } from './drivers/shared';
import { executeAllSteps, executeStep } from './execution';
import { handleRequirementsWithFix } from './requirements';
import type { StepTestResult } from './types';

type Kind = 'plain' | 'multistep' | 'guided';
type Query = () => Element[];

const KINDS: Kind[] = ['plain', 'multistep', 'guided'];
const TIMEOUT_MS = 5000;
// A real read or click takes browser round trips, so Playwright rejects one whose timeout is too short for them.
const ROUND_TRIP_MS = 50;

function createLocator(query: Query, onClick: (element: Element) => void) {
  const one = () => {
    const element = query()[0];
    if (!element) {
      throw new Error('Element is not attached');
    }
    return element;
  };
  const nested = (select: (element: Element) => Element[]) =>
    createLocator(() => query().flatMap((element) => select(element)), onClick);
  return {
    all: async () => query().map((element) => createLocator(() => [element], onClick)),
    count: async () => query().length,
    elementHandles: async () =>
      query().map((element) => ({
        evaluate: async (read: (element: Element) => unknown) => read(element),
        dispose: async () => undefined,
      })),
    first: () => createLocator(() => query().slice(0, 1), onClick),
    isVisible: async () => query().length > 0,
    getAttribute: async (name: string, { timeout }: { timeout?: number } = {}) => {
      const element = one();
      if (timeout !== undefined && timeout < ROUND_TRIP_MS) {
        throw new Error(`locator.getAttribute: Timeout ${timeout}ms exceeded.`);
      }
      return element.getAttribute(name);
    },
    textContent: async () => one().textContent,
    scrollIntoViewIfNeeded: async () => void one(),
    click: async ({ timeout }: { timeout?: number } = {}) => {
      const element = one();
      if (timeout !== undefined && timeout < ROUND_TRIP_MS) {
        throw new Error(`locator.click: Timeout ${timeout}ms exceeded.`);
      }
      onClick(element);
    },
    evaluate: async (read: (element: Element) => unknown) => read(one()),
    evaluateAll: async (read: (elements: Element[], argument: unknown) => unknown, argument: unknown) =>
      read(query(), argument),
    locator: (selector: string) => nested((element) => [...element.querySelectorAll(selector)]),
    getByTestId: (id: string) => nested((element) => [...element.querySelectorAll(`[data-testid="${id}"]`)]),
    getByRole: (_role: string, { name }: { name: RegExp }) =>
      nested((element) =>
        [...element.querySelectorAll('button')].filter((button) => name.test(button.textContent ?? ''))
      ),
  };
}

function createGuidePage() {
  let now = 0;
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  const clicks: string[] = [];
  const clickHandlers = new Map<string, () => void>();
  const scheduled: Array<{ at: number; run: () => void }> = [];
  const onClick = (element: Element) => {
    const id = element.getAttribute('data-testid') ?? '';
    clicks.push(id);
    clickHandlers.get(id)?.();
  };
  const select = (selector: string) => createLocator(() => [...document.querySelectorAll(selector)], onClick);
  const page = {
    getByTestId: (id: string) => select(`[data-testid="${id}"]`),
    locator: select,
    waitForTimeout: async (ms: number) => {
      now += ms;
      for (const event of scheduled.filter(({ at }) => at <= now)) {
        scheduled.splice(scheduled.indexOf(event), 1);
        event.run();
      }
    },
    waitForLoadState: async () => undefined,
    on: jest.fn(),
    off: jest.fn(),
    url: () => 'http://localhost:3000/',
    isClosed: () => false,
  } as unknown as Page;
  return {
    page,
    clicks,
    onClick: (id: string, run: () => void) => clickHandlers.set(id, run),
    after: (ms: number, run: () => void) => scheduled.push({ at: now + ms, run }),
    now: () => now,
  };
}

function stepHtml(kind: Kind, state = 'idle', id = 'step') {
  const substeps =
    kind === 'guided' && state !== 'completed' ? 'data-test-substep-total="1" data-test-substep-index="0"' : '';
  return `<div data-testid="${testIds.interactive.step(id)}" data-test-step-kind="${kind}" data-test-step-id="${id}"
    data-test-step-state="${state}" ${substeps}><button data-testid="${testIds.interactive.doItButton(id)}">Do it</button></div>`;
}

const conditionalHtml = (passed: boolean, content: string) =>
  `<div data-test-conditional-id="block" data-passed="${passed}">${content}</div>`;
const COMMENT_BOX = '<div class="interactive-comment-box" data-test-action="noop"><button>Continue</button></div>';
const doIt = (id = 'step') => testIds.interactive.doItButton(id);
const stepElement = (id = 'step') => document.querySelector(`[data-testid="${testIds.interactive.step(id)}"]`)!;
const setState = (state: string, id = 'step') => {
  stepElement(id).setAttribute('data-test-step-state', state);
  if (state === 'completed') {
    stepElement(id).removeAttribute('data-test-substep-index');
  }
};

async function setup(html: string) {
  document.body.innerHTML = `<main>${html}</main><aside>${COMMENT_BOX}</aside>`;
  const guide = createGuidePage();
  const { steps } = await discoverStepsFromDOM(guide.page);
  const root = document.querySelector('main')!;
  return {
    ...guide,
    steps,
    replaceWith: (next: string) => {
      root.innerHTML = next;
    },
    run: (): Promise<StepTestResult> => executeStep(guide.page, steps[0]!, { timeout: TIMEOUT_MS }),
  };
}

type Guide = Awaited<ReturnType<typeof setup>>;

function removeStep(guide: Guide, when: 'before' | 'during', replacement: string) {
  if (when === 'before') {
    guide.replaceWith(replacement);
    return;
  }
  guide.onClick(doIt(), () => {
    setState('executing');
    guide.after(500, () => guide.replaceWith(replacement));
  });
}

const CASES = KINDS.flatMap((kind) => (['before', 'during'] as const).map((when) => ({ kind, when })));

afterEach(() => {
  jest.restoreAllMocks();
  document.body.innerHTML = '';
});

describe.each(CASES)('a $kind step that disappears $when its run', ({ kind, when }) => {
  it('fails when the step stays gone until its timeout ends', async () => {
    const guide = await setup(stepHtml(kind));
    removeStep(guide, when, '');

    expect(await guide.run()).toMatchObject({
      status: 'failed',
      error: expect.stringMatching(/disappeared before completion$/),
    });
    expect(guide.now()).toBeGreaterThanOrEqual(TIMEOUT_MS);
    expect(guide.now()).toBeLessThan(TIMEOUT_MS * 2);
  });

  it('passes when the step comes back completed', async () => {
    const guide = await setup(stepHtml(kind));
    removeStep(guide, when, '');
    guide.after(2500, () => guide.replaceWith(stepHtml(kind, 'completed')));

    expect(await guide.run()).toMatchObject({ status: 'passed' });
  });

  it('passes after it expands the completed section once', async () => {
    const section = (classes: string, content: string) =>
      `<div class="${classes}" data-testid="${testIds.interactive.section('setup')}"><button data-testid="${testIds.interactive.sectionToggle('setup')}"></button>${content}</div>`;
    const guide = await setup(section('', stepHtml(kind)));
    removeStep(guide, when, section('completed collapsed', ''));
    guide.onClick(testIds.interactive.sectionToggle('setup'), () =>
      guide.after(300, () => guide.replaceWith(section('completed', stepHtml(kind, 'completed'))))
    );

    expect(await guide.run()).toMatchObject({ status: 'passed' });
    expect(guide.clicks.filter((id) => id === testIds.interactive.sectionToggle('setup'))).toHaveLength(1);
  });

  it.each([
    ['with steps', conditionalHtml(false, stepHtml('plain', 'idle', 'other'))],
    ['that is empty', '<span hidden data-test-conditional-id="block" data-passed="false"></span>'],
  ])('skips a mandatory step when its conditional block switches to a branch %s', async (_, otherBranch) => {
    const next = stepHtml('plain', 'idle', 'next');
    const guide = await setup(conditionalHtml(true, stepHtml(kind)) + next);
    removeStep(guide, when, otherBranch + next);
    guide.onClick(doIt('next'), () => setState('completed', 'next'));

    const { results, aborted } = await executeAllSteps(guide.page, guide.steps, { timeout: TIMEOUT_MS });

    expect(aborted).toBe(false);
    expect(results).toMatchObject([
      { stepId: 'step', status: 'skipped', skipReason: 'conditional_branch_changed', skippable: false },
      { stepId: 'next', status: 'passed' },
    ]);
  });

  it.each([
    ['shows the same branch', conditionalHtml(true, '')],
    ['checks its conditions', '<div class="interactive-conditional loading"></div>'],
    ['is another block', '<div data-test-conditional-id="other-block" data-passed="false"></div>'],
  ])('fails when the only conditional block on the page %s', async (_, block) => {
    const guide = await setup(conditionalHtml(true, stepHtml(kind)));
    removeStep(guide, when, block);

    expect(await guide.run()).toMatchObject({
      status: 'failed',
      error: expect.stringContaining('disappeared before completion'),
    });
  });
});

describe.each(KINDS)('a %s step that comes back', (kind) => {
  it('runs as usual when it was missing before its run', async () => {
    const guide = await setup(stepHtml(kind));
    guide.replaceWith('');
    guide.after(1000, () => guide.replaceWith(stepHtml(kind)));
    guide.onClick(doIt(), () => setState('completed'));

    expect(await guide.run()).toMatchObject({ status: 'passed' });
    expect(guide.clicks.filter((id) => id === doIt())).toHaveLength(1);
  });

  it('fails when it stays in another state after it disappeared during its run', async () => {
    const guide = await setup(stepHtml(kind));
    removeStep(guide, 'during', stepHtml(kind));
    guide.onClick(doIt(), () => {
      setState('executing');
      guide.after(500, () => guide.replaceWith(''));
      guide.after(1500, () => guide.replaceWith(stepHtml(kind)));
    });

    expect(await guide.run()).toMatchObject({
      status: 'failed',
      error: 'Step step disappeared before completion and came back in the "idle" state',
    });
    expect(guide.clicks.filter((id) => id === doIt())).toHaveLength(1);
  });
});

it('gives the read at the deadline enough time to succeed', async () => {
  const guide = await setup(stepHtml('plain', 'completed'));

  await expect(waitForStepToReturn(guide.page, { stepId: 'step' }, guide.now())).resolves.toBe('completed');
});

it('continues a guided step that comes back while it still runs', async () => {
  const guide = await setup(stepHtml('guided'));
  guide.onClick(doIt(), () => {
    setState('executing');
    guide.after(500, () => guide.replaceWith(''));
    guide.after(1500, () => guide.replaceWith(stepHtml('guided', 'executing')));
    guide.after(3000, () => setState('completed'));
  });

  expect(await guide.run()).toMatchObject({ status: 'passed' });
});

it('skips a step when an outer conditional block removes the inner one', async () => {
  const inner = `<div data-test-conditional-id="inner" data-passed="true">${stepHtml('plain')}</div>`;
  const guide = await setup(conditionalHtml(true, inner));
  guide.replaceWith(conditionalHtml(false, ''));

  expect(guide.steps[0]!.conditionals).toEqual([
    { id: 'inner', passed: 'true' },
    { id: 'block', passed: 'true' },
  ]);
  expect(await guide.run()).toMatchObject({ status: 'skipped', skipReason: 'conditional_branch_changed' });
});

describe.each(KINDS)('a %s step that disappears under the runner click', (kind) => {
  const clickRemovesStep = (guide: Guide, replacement: string) =>
    guide.onClick(doIt(), () => {
      guide.replaceWith(replacement);
      throw new Error('click timed out');
    });

  it('keeps the click error when the step does not come back', async () => {
    const guide = await setup(stepHtml(kind));
    clickRemovesStep(guide, '');

    expect(await guide.run()).toMatchObject({
      status: 'failed',
      error: 'Step step disappeared before completion: click timed out',
    });
    expect(guide.now()).toBeGreaterThanOrEqual(TIMEOUT_MS);
  });

  it('passes when the step comes back completed', async () => {
    const guide = await setup(stepHtml(kind));
    clickRemovesStep(guide, '');
    guide.after(2500, () => guide.replaceWith(stepHtml(kind, 'completed')));

    expect(await guide.run()).toMatchObject({ status: 'passed' });
  });

  it('is skipped when its conditional block switched to the other branch', async () => {
    const guide = await setup(conditionalHtml(true, stepHtml(kind)));
    clickRemovesStep(guide, conditionalHtml(false, ''));

    expect(await guide.run()).toMatchObject({ status: 'skipped', skipReason: 'conditional_branch_changed' });
  });

  it('fails with the click error when the step is still on the page', async () => {
    const guide = await setup(stepHtml(kind));
    clickRemovesStep(guide, stepHtml(kind));

    expect(await guide.run()).toMatchObject({ status: 'failed', error: 'click timed out' });
  });
});

describe.each(KINDS)('a %s step that disappears while the runner checks its requirements', (kind) => {
  const checkRemovesStep = (guide: Guide, replacement: string, requirementsMet: boolean) =>
    jest.mocked(handleRequirementsWithFix).mockImplementationOnce(async () => {
      guide.replaceWith(replacement);
      return {
        requirements: { requirementsMet, status: requirementsMet ? 'met' : 'unmet' },
      } as Awaited<ReturnType<typeof handleRequirementsWithFix>>;
    });

  it.each([true, false])('runs as usual when it comes back; requirements met before=%s', async (requirementsMet) => {
    const guide = await setup(stepHtml(kind));
    checkRemovesStep(guide, '', requirementsMet);
    guide.after(1000, () => guide.replaceWith(stepHtml(kind)));
    guide.onClick(doIt(), () => setState('completed'));

    expect(await guide.run()).toMatchObject({ status: 'passed' });
    expect(guide.clicks.filter((id) => id === doIt())).toHaveLength(1);
  });

  it.each(['unmet', 'error'])('is checked again when it is already back; first check: %s', async (first) => {
    const guide = await setup(stepHtml(kind));
    jest.mocked(handleRequirementsWithFix).mockClear();
    jest.mocked(handleRequirementsWithFix).mockImplementationOnce(async () => {
      guide.replaceWith(stepHtml(kind));
      if (first === 'error') {
        throw new Error('element was detached');
      }
      return { requirements: { requirementsMet: false, status: 'unmet' } } as Awaited<
        ReturnType<typeof handleRequirementsWithFix>
      >;
    });
    guide.onClick(doIt(), () => setState('completed'));

    expect(await guide.run()).toMatchObject({ status: 'passed' });
    expect(handleRequirementsWithFix).toHaveBeenCalledTimes(2);
  });

  it('is checked only twice when every check replaces it', async () => {
    const guide = await setup(stepHtml(kind));
    jest.mocked(handleRequirementsWithFix).mockClear();
    const replaceAndFail = async () => {
      guide.replaceWith(stepHtml(kind));
      return { requirements: { requirementsMet: false, status: 'unmet' } } as Awaited<
        ReturnType<typeof handleRequirementsWithFix>
      >;
    };
    jest
      .mocked(handleRequirementsWithFix)
      .mockImplementationOnce(replaceAndFail)
      .mockImplementationOnce(replaceAndFail);

    expect(await guide.run()).toMatchObject({ status: 'failed' });
    expect(handleRequirementsWithFix).toHaveBeenCalledTimes(2);
  });

  it('is skipped when its conditional block switched, also with unmet requirements', async () => {
    const guide = await setup(conditionalHtml(true, stepHtml(kind)));
    checkRemovesStep(guide, conditionalHtml(false, ''), false);

    expect(await guide.run()).toMatchObject({ status: 'skipped', skipReason: 'conditional_branch_changed' });
  });

  it('fails when it does not come back', async () => {
    const guide = await setup(stepHtml(kind));
    checkRemovesStep(guide, '', false);

    expect(await guide.run()).toMatchObject({ status: 'failed', error: 'Step step disappeared before completion' });
  });
});

describe('a guided step that disappears under a guided action', () => {
  const CONTINUE = 'guided-continue';
  const setupGuided = async (stateAfterReturn: string | null) => {
    const guide = await setup(stepHtml('guided'));
    document.querySelector('aside button')!.setAttribute('data-testid', CONTINUE);
    let attempts = 0;
    guide.onClick(doIt(), () => setState('executing'));
    guide.onClick(CONTINUE, () => {
      attempts += 1;
      if (attempts > 1) {
        setState('completed');
        return;
      }
      guide.replaceWith('');
      if (stateAfterReturn) {
        guide.after(1000, () => guide.replaceWith(stepHtml('guided', stateAfterReturn)));
      }
      throw new Error('action timed out');
    });
    return guide;
  };

  it('continues when the step comes back and still runs', async () => {
    const guide = await setupGuided('executing');

    expect(await guide.run()).toMatchObject({ status: 'passed' });
    expect(guide.clicks.filter((id) => id === CONTINUE)).toHaveLength(2);
  });

  it('waits for the objectives when the step comes back waiting', async () => {
    const guide = await setupGuided('waiting');
    guide.after(2500, () => setState('completed'));

    expect(await guide.run()).toMatchObject({ status: 'passed' });
    expect(guide.clicks.filter((id) => id === CONTINUE)).toHaveLength(1);
  });

  it('does not report an old action error when the step disappears again', async () => {
    const guide = await setupGuided('executing');
    let attempts = 0;
    guide.onClick(CONTINUE, () => {
      attempts += 1;
      guide.replaceWith('');
      if (attempts === 1) {
        guide.after(1000, () => guide.replaceWith(stepHtml('guided', 'executing')));
        throw new Error('action timed out');
      }
    });

    expect(await guide.run()).toMatchObject({
      status: 'failed',
      error: 'Step step disappeared before completion',
    });
    expect(attempts).toBe(2);
  });

  it('keeps the action error when the step does not come back', async () => {
    const guide = await setupGuided(null);

    expect(await guide.run()).toMatchObject({
      status: 'failed',
      error: 'Step step disappeared before completion: action timed out',
    });
  });
});

it('gives the section toggle time for its click when the section collapses just before the deadline', async () => {
  const section = (classes: string, content: string) =>
    `<div class="${classes}" data-testid="${testIds.interactive.section('setup')}"><button data-testid="${testIds.interactive.sectionToggle('setup')}"></button>${content}</div>`;
  const guide = createGuidePage();
  document.body.innerHTML = section('completed collapsed', '');
  guide.onClick(testIds.interactive.sectionToggle('setup'), () => {
    document.body.innerHTML = section('completed', stepHtml('plain', 'completed'));
  });

  await expect(waitForStepToReturn(guide.page, { stepId: 'step', sectionId: 'setup' }, guide.now() + 10)).resolves.toBe(
    'completed'
  );
});
