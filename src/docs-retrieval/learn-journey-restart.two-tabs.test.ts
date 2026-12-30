/**
 * Restarting a Learn journey while a second tab of the same browser profile is open (#2760).
 *
 * Each tab is its own copy of the modules over one shared localStorage. jsdom sends no `storage`
 * event to the window that wrote, so tab B only learns of a restart if it checks for one itself:
 * the late-event case these tests are about.
 */
import type { UserStorage } from '../types/storage.types';
import { StorageKeys } from '../lib/storage-keys';

jest.mock('@grafana/runtime', () => ({
  config: { namespace: 'stacks-123' },
  usePluginUserStorage: jest.fn(),
  getAppEvents: jest.fn(() => ({ publish: jest.fn() })),
  reportInteraction: jest.fn(),
}));

const JOURNEY = 'https://grafana.com/docs/learning-hub/get-started-grafana-cloud';
const STEP_URLS = [`${JOURNEY}/01-intro/01-course-overview/`, `${JOURNEY}/01-intro/02-sign-up/`];

interface Tab {
  store: typeof import('../global-state/completion-store');
  index: typeof import('../global-state/active-guide-index');
  stats: typeof import('../lib/guide-stats');
  storage: typeof import('../lib/user-storage');
  progress: typeof import('./learn-journey-progress');
  helpers: typeof import('./learning-journey-helpers');
  recorder: typeof import('../completion-records');
  keys: string[];
}

function loadTab(): Tab {
  let tab!: Tab;
  jest.isolateModules(() => {
    const { sanitizeContentKey } =
      require('../global-state/content-key') as typeof import('../global-state/content-key');
    tab = {
      store: require('../global-state/completion-store'),
      index: require('../global-state/active-guide-index'),
      stats: require('../lib/guide-stats'),
      storage: require('../lib/user-storage'),
      progress: require('./learn-journey-progress'),
      helpers: require('./learning-journey-helpers'),
      recorder: require('../completion-records'),
      keys: STEP_URLS.map((url) => sanitizeContentKey(url)),
    };
  });
  return tab;
}

/** Opens each step the way the renderer does: publish its index, then recompute from what is stored. */
function openSteps(tab: Tab): void {
  for (const contentKey of tab.keys) {
    tab.index.publishGuideIndex({
      contentKey,
      index: tab.stats.computeGuideBlockIndex([{ type: 'quiz', id: 'check' } as never]),
      denominatorSource: 'live-pre-inlining',
    });
    tab.store.refreshGuidePercentageOnLoad(contentKey);
  }
}

function finishStep(tab: Tab, step: number): void {
  tab.store.markStepCompleted('check', undefined, 'manual', tab.keys[step]);
}

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

async function percentages(tab: Tab): Promise<number[]> {
  return Promise.all(tab.keys.map((key) => tab.storage.interactiveCompletionStorage.get(key)));
}

/** Holds a tab after it has read a record whose key starts with `heldPrefix`, until released. */
function holdAfterRead(tab: Tab, heldPrefix: string): () => void {
  const local = tab.storage.createLocalStorage();
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const held: UserStorage = {
    ...local,
    async getItem<T>(key: string) {
      const value = await local.getItem<T>(key);
      if (key.startsWith(heldPrefix)) {
        await released;
      }
      return value;
    },
  };
  tab.storage.setGlobalStorage(held);
  return release;
}

/** Every completed step in shared storage, read without any tab's cache. */
function storedSteps(): string[] {
  const fresh = loadTab();
  return fresh.keys.flatMap((key) => [...fresh.storage.interactiveStepStorage.listAllCompleted(key)]);
}

let tabA: Tab;
let tabB: Tab;

// The first load compiles every module, which can outlast the default hook timeout.
beforeAll(() => {
  loadTab();
}, 60_000);

beforeEach(async () => {
  localStorage.clear();
  tabA = loadTab();
  tabB = loadTab();
  openSteps(tabA);
  finishStep(tabA, 0);
  finishStep(tabA, 1);
  await settle();
  openSteps(tabB);
  await settle();
  expect(await percentages(tabB)).toEqual([100, 100]);
});

async function expectStepsAtZeroEverywhere(): Promise<void> {
  expect(await percentages(tabA)).toEqual([0, 0]);
  expect(await percentages(tabB)).toEqual([0, 0]);

  const reloaded = [loadTab(), loadTab()];
  reloaded.forEach(openSteps);
  await settle();
  for (const tab of reloaded) {
    expect(await percentages(tab)).toEqual([0, 0]);
    expect(await tab.progress.listCompletedLearnJourneys()).toEqual([]);
  }
}

it('drops a percentage write that the other tab started before the restart', async () => {
  const release = holdAfterRead(tabB, StorageKeys.INTERACTIVE_COMPLETION);
  tabB.store.refreshAndNotifyGuideProgress(tabB.keys[0]!);
  await settle();

  await tabA.progress.restartLearnJourney(JOURNEY, STEP_URLS);
  release();
  await settle();

  await expectStepsAtZeroEverywhere();
});

it('does not write back a percentage computed from steps the other tab had cached', async () => {
  await tabA.progress.restartLearnJourney(JOURNEY, STEP_URLS);

  tabB.store.refreshAndNotifyGuideProgress(tabB.keys[0]!);
  tabB.store.refreshAndNotifyGuideProgress(tabB.keys[1]!);
  await settle();

  await expectStepsAtZeroEverywhere();
});

it('does not restore cleared steps when the other tab writes an unrelated guide', async () => {
  const release = holdAfterRead(tabB, StorageKeys.INTERACTIVE_COMPLETION);
  const write = tabB.storage.interactiveCompletionStorage.set('https://grafana.com/docs/other/', 40);
  await settle();

  await tabA.progress.restartLearnJourney(JOURNEY, STEP_URLS);
  release();
  await write;

  expect(await percentages(tabA)).toEqual([0, 0]);
  expect(await tabA.storage.interactiveCompletionStorage.get('https://grafana.com/docs/other/')).toBe(40);
});

it.each([
  ['the tab that restarted', () => tabA],
  ['the other tab', () => tabB],
])('keeps a step completed after the restart in %s', async (_name, pick) => {
  await tabA.progress.restartLearnJourney(JOURNEY, STEP_URLS);
  openSteps(tabA);

  finishStep(pick(), 1);
  await settle();

  expect(await percentages(tabA)).toEqual([0, 100]);
  expect(await percentages(tabB)).toEqual([0, 100]);
});

it('does not write the completed marker for a journey restarted while its record was being saved', async () => {
  tabB.recorder.onCompletionRecorded(() => true);
  const release = holdAfterRead(tabB, StorageKeys.LEARN_JOURNEY_RECORDED);
  const completed = tabB.helpers.markMilestoneDone(JOURNEY, '02-sign-up', STEP_URLS[1]!, STEP_URLS);
  await settle();

  await tabA.progress.restartLearnJourney(JOURNEY, STEP_URLS);
  release();
  await completed;
  await settle();

  expect(await tabA.progress.listCompletedLearnJourneys()).toEqual([]);
  expect(await tabB.progress.listCompletedLearnJourneys()).toEqual([]);
});

it('does not restore cleared steps when the other tab reads the record halfway through the clear', async () => {
  const releaseA = holdAfterRead(tabA, StorageKeys.INTERACTIVE_COMPLETION);
  const restart = tabA.progress.restartLearnJourney(JOURNEY, STEP_URLS);
  await settle();
  const releaseB = holdAfterRead(tabB, StorageKeys.INTERACTIVE_COMPLETION);
  const write = tabB.storage.interactiveCompletionStorage.set('https://grafana.com/docs/other/', 40);
  await settle();

  releaseA();
  await restart;
  releaseB();
  await write;

  expect(await tabB.storage.interactiveCompletionStorage.get('https://grafana.com/docs/other/')).toBe(40);
  await expectStepsAtZeroEverywhere();
});

it('does not restore steps that the other tab was still loading during the restart', async () => {
  const release = holdAfterRead(tabB, StorageKeys.INTERACTIVE_STEPS_PREFIX);
  const completed = tabB.store.readStepCompletion('check', undefined, tabB.keys[0]!);
  await settle();

  await tabA.progress.restartLearnJourney(JOURNEY, STEP_URLS);
  release();

  expect(await completed).toBe(false);
  await settle();
  expect(storedSteps()).toEqual([]);
  await expectStepsAtZeroEverywhere();
});

describe('a completion that the other tab worked out before the restart', () => {
  const input = {
    currentUrl: STEP_URLS[1]!,
    metadata: { learningJourney: { baseUrl: JOURNEY, milestones: STEP_URLS.map((url) => ({ url })) } },
  } as never;

  it.each<[string, (isCurrent: () => boolean) => unknown]>([
    [
      'recordGuideCompletionForSurface',
      (isCurrent) => tabB.helpers.recordGuideCompletionForSurface({ ...(input as object), isCurrent }),
    ],
    [
      'markMilestoneDone',
      (isCurrent) =>
        tabB.helpers.markMilestoneDone(JOURNEY, '02-sign-up', STEP_URLS[1]!, STEP_URLS, undefined, isCurrent),
    ],
  ])('is not saved by %s', async (_name, complete) => {
    const recorded = jest.fn(() => true);
    tabB.recorder.onCompletionRecorded(recorded);
    const isCurrent = tabB.helpers.trackSurfaceResets(tabB.keys[1]!, input);

    await tabA.progress.restartLearnJourney(JOURNEY, STEP_URLS);
    await complete(isCurrent);
    await settle();

    expect(recorded).not.toHaveBeenCalled();
    await expectStepsAtZeroEverywhere();
  });
});

it('records a journey that is finished again after a restart exactly once more', async () => {
  const journeys: unknown[] = [];
  tabA.recorder.onCompletionRecorded((fact) => {
    if (fact.kind === 'journey') {
      journeys.push(fact);
    }
    return true;
  });
  const finishJourney = async () => {
    await tabA.helpers.markMilestoneDone(JOURNEY, '01-course-overview', STEP_URLS[0]!, STEP_URLS);
    await tabA.helpers.markMilestoneDone(JOURNEY, '02-sign-up', STEP_URLS[1]!, STEP_URLS);
    await settle();
  };
  await finishJourney();
  expect(journeys).toHaveLength(1);

  await tabA.progress.restartLearnJourney(JOURNEY, STEP_URLS);
  await finishJourney();
  await finishJourney();

  expect(journeys).toHaveLength(2);
  expect(await tabB.progress.listCompletedLearnJourneys()).toHaveLength(1);
});

describe('a section saved by the other tab during the restart', () => {
  const SECTION = 'setup';
  const finishThree = () => tabB.store.markStepsCompleted(['three'], SECTION, 'manual', 'change', tabB.keys[0]);

  beforeEach(async () => {
    tabB.store.markStepsCompleted(['one', 'two'], SECTION, 'manual', 'change', tabB.keys[0]);
    await settle();
  });

  it('keeps only the new step when the old ones are already cleared', async () => {
    const release = holdAfterRead(tabA, StorageKeys.INTERACTIVE_COMPLETION);
    const restart = tabA.progress.restartLearnJourney(JOURNEY, STEP_URLS);
    await settle();
    expect(storedSteps()).toEqual([]);

    finishThree();
    await settle();
    release();
    await restart;
    await settle();

    expect(storedSteps()).toEqual(['three']);
    await expectStepsAtZeroEverywhere();
  });

  it('is dropped when the restart lands between the check and the save', async () => {
    const getItem = Storage.prototype.getItem;
    let restart: Promise<void> | undefined;
    const spy = jest.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, key: string) {
      const value = getItem.call(this, key);
      if (key === StorageKeys.INTERACTIVE_COMPLETION_RESETS && !restart) {
        restart = Promise.resolve();
        restart = tabA.progress.restartLearnJourney(JOURNEY, STEP_URLS);
      }
      return value;
    });

    finishThree();
    spy.mockRestore();
    await restart;
    await settle();

    expect(storedSteps()).toEqual([]);
    await expectStepsAtZeroEverywhere();
  });
});

describe('a reset in a tab that still has steps from before the restart', () => {
  const SECTION = 'setup';

  beforeEach(async () => {
    tabB.store.markStepsCompleted(['one', 'two', 'three'], SECTION, 'manual', 'change', tabB.keys[0]);
    await settle();
  });

  const resets: Array<[string, (contentKey: string) => void]> = [
    ['resetStep', (key) => tabB.store.resetStep('three', SECTION, key)],
    ['resetSteps', (key) => tabB.store.resetSteps(['two', 'three'], SECTION, key)],
    ['resetSection', (key) => tabB.store.resetSection(SECTION, key)],
    ['reconcileSection', (key) => tabB.store.reconcileSection(SECTION, ['one', 'two'], key)],
  ];

  it.each(resets)('%s does not write the remaining steps back', async (_name, reset) => {
    await tabA.progress.restartLearnJourney(JOURNEY, STEP_URLS);

    reset(tabB.keys[0]!);
    await settle();

    expect(storedSteps()).toEqual([]);
    await expectStepsAtZeroEverywhere();
  });

  it('reconcileSection still drops a removed step that was saved after the restart', async () => {
    await tabA.progress.restartLearnJourney(JOURNEY, STEP_URLS);
    tabA.store.markStepsCompleted(['one', 'removed'], SECTION, 'manual', 'change', tabA.keys[0]);
    await settle();

    tabB.store.reconcileSection(SECTION, ['one', 'two'], tabB.keys[0]!);
    await settle();

    expect(storedSteps()).toEqual(['one']);
  });

  it.each(resets.slice(0, 3))('%s still clears a step completed again after the restart', async (_name, reset) => {
    await tabA.progress.restartLearnJourney(JOURNEY, STEP_URLS);
    tabA.store.markStepCompleted('three', SECTION, 'manual', tabA.keys[0]);
    await settle();
    expect(storedSteps()).toEqual(['three']);

    reset(tabB.keys[0]!);
    await settle();

    expect(storedSteps()).toEqual([]);
  });
});
