/**
 * Grafana Learn completion identity against real storage (#2513,
 * docs/design/GRAFANA_LEARN.md section 7). Learn step slugs repeat across
 * journeys (`01-course-overview` appears in twelve), so a Learn step must key
 * on its path below the Learn root and never on its bare slug.
 */
jest.mock('@grafana/runtime', () => ({
  config: { namespace: 'stacks-123' },
  usePluginUserStorage: jest.fn(),
  getAppEvents: jest.fn(() => ({ publish: jest.fn() })),
  reportInteraction: jest.fn(),
}));

const getPathsDataMock = jest.fn();
const markGuideCompletedSpy = jest.fn();
const awardBadgeSpy = jest.fn();

jest.mock('../lib/guide-completion-bridge', () => {
  const { matchesPathUrl }: typeof import('../learning-paths/paths-data') =
    jest.requireActual('../learning-paths/paths-data');
  const coordinator: typeof import('../learning-paths/badge-coordinator') = jest.requireActual(
    '../learning-paths/badge-coordinator'
  );
  return {
    __esModule: true,
    markGuideCompleted: (guideId: string) => {
      markGuideCompletedSpy(guideId);
      return coordinator.markGuideCompleted(guideId);
    },
    awardBadge: (badgeId: string) => {
      awardBadgeSpy(badgeId);
      return coordinator.awardBadge(badgeId);
    },
    findPathByUrl: (url: string) =>
      (getPathsDataMock().paths as Array<{ url?: string; badgeId?: string; id?: string }>).find((path) =>
        matchesPathUrl(path, url)
      ),
  };
});

jest.mock('../global-state/completion-store', () => ({
  __esModule: true,
  evictContentCache: jest.fn(),
}));

import {
  guideCompletionMarkStorage,
  interactiveCompletionStorage,
  interactiveStepStorage,
  journeyCompletionStorage,
  learnJourneyRecordStorage,
  learningProgressStorage,
  milestoneCompletionStorage,
} from '../lib/user-storage';
import { sanitizeContentKey } from '../global-state/content-key';
import { subscribeGuideProgressRevision, subscribeProgressEvent } from '../global-state/progress-events';
import {
  journeyMilestonePercentages,
  markMilestoneDone,
  recordGuideCompletionForSurface,
  resetMilestoneBackfillGuardForTests,
  resolveSurfaceCompletionIdentity,
} from './learning-journey-helpers';
import { resetGuideProgress } from '../components/docs-panel/hooks/resetGuideProgress';
import { listCompletedLearnJourneys, restartLearnJourney } from './learn-journey-progress';
import { recordLearnJourneyIfComplete } from './learn-journey-record';
import { config } from '@grafana/runtime';
import { onCompletionRecorded, __resetRecorderForTests, type CompletionFact } from '../completion-records';
import type { ContentMetadata, Milestone } from '../types/content.types';

const HUB = 'https://grafana.com/docs/learning-hub';
const OVERVIEW = '01-course-overview';

interface Journey {
  slug: string;
  baseUrl: string;
  stepPaths: string[];
}

function journey(slug: string, stepPaths: string[]): Journey {
  return { slug, baseUrl: `${HUB}/${slug}`, stepPaths: stepPaths.map((path) => `${slug}/${path}`) };
}

const CLOUD = journey('get-started-grafana-cloud', [`01-intro/${OVERVIEW}`, '01-intro/02-sign-up']);
const ASSISTANT = journey('intro-to-grafana-assistant', [`01-modules/${OVERVIEW}`, '01-modules/02-ask']);

function stepUrl(path: string): string {
  return `${HUB}/${path}/`;
}

function milestones(j: Journey): Milestone[] {
  return j.stepPaths.map((path, index) => ({
    number: index + 1,
    title: path,
    url: stepUrl(path),
    isActive: false,
  }));
}

function metadata(j: Journey, extra: { hasUnavailableMilestones?: boolean } = {}): ContentMetadata {
  const ms = milestones(j);
  return {
    title: j.slug,
    learningJourney: {
      currentMilestone: 1,
      totalMilestones: ms.length,
      milestones: ms,
      baseUrl: j.baseUrl,
      ...extra,
    },
  };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 10; i++) {
    await Promise.resolve();
  }
  await new Promise((resolve) => setTimeout(resolve, 0));
}

async function completeStep(
  j: Journey,
  index: number,
  options: { currentUrl?: string; hasUnavailableMilestones?: boolean } = {}
): Promise<void> {
  const url = options.currentUrl ?? stepUrl(j.stepPaths[index]!);
  recordGuideCompletionForSurface({
    baseUrl: j.baseUrl,
    contentUrl: url,
    currentUrl: url,
    contentType: 'learning-journey',
    metadata: metadata(j, { hasUnavailableMilestones: options.hasUnavailableMilestones }),
    guideTitle: `Title of ${j.stepPaths[index]}`,
  });
  await flush();
}

function guideFacts(): CompletionFact[] {
  return emitted.filter((fact) => fact.kind === 'guide');
}

function journeyFacts(): CompletionFact[] {
  return emitted.filter((fact) => fact.kind === 'journey');
}

let emitted: CompletionFact[];
let unsubscribe: () => void;

beforeEach(() => {
  localStorage.clear();
  jest.clearAllMocks();
  __resetRecorderForTests();
  resetMilestoneBackfillGuardForTests();
  getPathsDataMock.mockReturnValue({ paths: [] });
  emitted = [];
  unsubscribe = onCompletionRecorded((fact) => {
    emitted.push(fact);
    return true;
  });
});

afterEach(() => {
  unsubscribe();
});

describe('Grafana Learn step completion', () => {
  it('records the step under its Learn path and journey slug', async () => {
    await completeStep(CLOUD, 0);

    expect(guideFacts()).toEqual([
      expect.objectContaining({
        guideSource: 'grafana-learn',
        guideId: `get-started-grafana-cloud/01-intro/${OVERVIEW}`,
        guideCategory: 'learning-journey',
        pathId: 'get-started-grafana-cloud',
        guideTitle: `Title of get-started-grafana-cloud/01-intro/${OVERVIEW}`,
        completionPercent: 100,
      }),
    ]);
    expect(journeyFacts()).toEqual([]);
  });

  it('does not credit a step with the same slug in another journey', async () => {
    await completeStep(CLOUD, 0);

    expect(guideFacts().map((fact) => fact.guideId)).toEqual([`get-started-grafana-cloud/01-intro/${OVERVIEW}`]);
    expect(emitted.some((fact) => fact.pathId === ASSISTANT.slug || fact.guideId === OVERVIEW)).toBe(false);

    const stored = await interactiveCompletionStorage.getAll();
    expect(stored[sanitizeContentKey(stepUrl(CLOUD.stepPaths[0]!))]).toBe(100);
    expect(stored[sanitizeContentKey(stepUrl(ASSISTANT.stepPaths[0]!))]).toBeUndefined();
    const assistantPercentages = journeyMilestonePercentages(ASSISTANT.baseUrl, milestones(ASSISTANT));
    expect(assistantPercentages.map(({ percent }) => percent)).toEqual([0, 0]);

    await completeStep(ASSISTANT, 0);
    expect(guideFacts().map((fact) => [fact.guideId, fact.pathId])).toEqual([
      [`get-started-grafana-cloud/01-intro/${OVERVIEW}`, CLOUD.slug],
      [`intro-to-grafana-assistant/01-modules/${OVERVIEW}`, ASSISTANT.slug],
    ]);
  });

  it('leaves shared learning progress, curated paths and badges alone', async () => {
    getPathsDataMock.mockReturnValue({
      paths: [{ id: 'curated', url: CLOUD.baseUrl, badgeId: 'curated-badge' }],
    });

    await completeStep(CLOUD, 0);
    await completeStep(CLOUD, 1);

    expect(markGuideCompletedSpy).not.toHaveBeenCalled();
    expect(awardBadgeSpy).not.toHaveBeenCalled();
    const progress = await learningProgressStorage.get();
    expect(progress.completedGuides).toEqual([]);
    expect(progress.earnedBadges).toEqual([]);
    expect(journeyFacts()).toEqual([expect.objectContaining({ guideId: CLOUD.slug, pathId: CLOUD.slug })]);
  });

  it('records the same identity for every spelling of the step URL', async () => {
    await completeStep(CLOUD, 0, { currentUrl: `${HUB}/${CLOUD.stepPaths[0]}/unstyled.html` });

    expect(guideFacts().map((fact) => fact.guideId)).toEqual([`get-started-grafana-cloud/01-intro/${OVERVIEW}`]);
    const stored = await interactiveCompletionStorage.getAll();
    expect(stored[sanitizeContentKey(stepUrl(CLOUD.stepPaths[0]!))]).toBe(100);
  });

  it('records nothing durable for a Learn page above step depth', async () => {
    await markMilestoneDone(CLOUD.baseUrl, '01-intro', `${CLOUD.baseUrl}/01-intro/`, undefined, {});
    await flush();

    expect(emitted).toEqual([]);
    expect(markGuideCompletedSpy).not.toHaveBeenCalled();
  });
});

describe('Grafana Learn journey completion', () => {
  it('records the journey once, after every available step is complete', async () => {
    await completeStep(CLOUD, 0);
    expect(journeyFacts()).toEqual([]);

    await completeStep(CLOUD, 1);
    await completeStep(CLOUD, 1);

    expect(journeyFacts()).toEqual([
      expect.objectContaining({
        kind: 'journey',
        guideSource: 'grafana-learn',
        guideId: CLOUD.slug,
        guideCategory: 'learning-journey',
        pathId: CLOUD.slug,
      }),
    ]);
  });

  it('does not record a journey from a tree with unavailable milestones', async () => {
    await completeStep(CLOUD, 0, { hasUnavailableMilestones: true });
    await completeStep(CLOUD, 1, { hasUnavailableMilestones: true });

    expect(guideFacts()).toHaveLength(2);
    expect(journeyFacts()).toEqual([]);
  });

  it('does not let one journey complete another that shares a step slug', async () => {
    await completeStep(ASSISTANT, 1);
    await completeStep(CLOUD, 0);
    await completeStep(CLOUD, 1);

    expect(journeyFacts().map((fact) => fact.guideId)).toEqual([CLOUD.slug]);
  });

  it('keeps steps that share a slug within one journey apart', async () => {
    const twoOverviews = journey('two-overviews', [`01-intro/${OVERVIEW}`, `02-next/${OVERVIEW}`]);

    await completeStep(twoOverviews, 0);
    expect(journeyFacts()).toEqual([]);
    const stored = await interactiveCompletionStorage.getAll();
    expect(stored[sanitizeContentKey(stepUrl(twoOverviews.stepPaths[1]!))]).toBeUndefined();

    await completeStep(twoOverviews, 1);
    expect(guideFacts().map((fact) => fact.guideId)).toEqual([
      `two-overviews/01-intro/${OVERVIEW}`,
      `two-overviews/02-next/${OVERVIEW}`,
    ]);
    expect(journeyFacts().map((fact) => fact.guideId)).toEqual(['two-overviews']);
  });
});

describe('Grafana Learn identity on the other completion surfaces', () => {
  it('hands the footer the same identity the writer records', () => {
    const url = stepUrl(CLOUD.stepPaths[0]!);
    expect(
      resolveSurfaceCompletionIdentity({ baseUrl: CLOUD.baseUrl, currentUrl: url, metadata: metadata(CLOUD) })
    ).toEqual({
      guideSource: 'grafana-learn',
      guideId: `get-started-grafana-cloud/01-intro/${OVERVIEW}`,
      sourceConfirmed: true,
      pathIdentity: { guideSource: 'grafana-learn', guideId: CLOUD.slug, sourceConfirmed: true },
    });
    expect(
      resolveSurfaceCompletionIdentity({
        baseUrl: CLOUD.baseUrl,
        currentUrl: `${CLOUD.baseUrl}/01-intro/`,
        metadata: metadata(CLOUD),
      })
    ).toBeUndefined();
  });

  it('lets a reset lift the guard on the Learn identity so the step records again', async () => {
    const url = stepUrl(CLOUD.stepPaths[0]!);
    await completeStep(CLOUD, 0);

    await resetGuideProgress(sanitizeContentKey(url), {
      milestoneSlug: OVERVIEW,
      journeyBaseUrl: CLOUD.baseUrl,
      milestoneUrl: url,
    });
    await completeStep(CLOUD, 0);

    expect(guideFacts().map((fact) => fact.guideId)).toEqual([
      `get-started-grafana-cloud/01-intro/${OVERVIEW}`,
      `get-started-grafana-cloud/01-intro/${OVERVIEW}`,
    ]);
  });
});

describe('Grafana Learn journey local record and restart', () => {
  const stepUrls = (j: Journey) => milestones(j).map(({ url }) => url);
  const percentages = (j: Journey) =>
    journeyMilestonePercentages(j.baseUrl, milestones(j)).map(({ percent }) => percent);

  async function completeJourney(j: Journey, options: { hasUnavailableMilestones?: boolean } = {}): Promise<void> {
    for (let index = 0; index < j.stepPaths.length; index++) {
      await completeStep(j, index, options);
    }
  }

  it('lists a journey once every step is complete and not before', async () => {
    await completeStep(CLOUD, 0);
    await expect(listCompletedLearnJourneys()).resolves.toEqual([]);

    await completeStep(CLOUD, 1);
    await expect(listCompletedLearnJourneys()).resolves.toEqual([{ id: CLOUD.slug, url: CLOUD.baseUrl }]);
  });

  it('does not list a journey whose finished steps have no journey record, such as a partial tree', async () => {
    await completeJourney(CLOUD, { hasUnavailableMilestones: true });

    expect(percentages(CLOUD)).toEqual([100, 100]);
    expect(journeyFacts()).toEqual([]);
    await expect(listCompletedLearnJourneys()).resolves.toEqual([]);
  });

  it('lists only the journey that was finished', async () => {
    await completeStep(ASSISTANT, 0);
    await completeJourney(CLOUD);

    await expect(listCompletedLearnJourneys()).resolves.toEqual([{ id: CLOUD.slug, url: CLOUD.baseUrl }]);
  });

  it('clears every step and the journey, so the cover reads 0 and the journey is no longer listed', async () => {
    await completeJourney(CLOUD);
    expect(percentages(CLOUD)).toEqual([100, 100]);

    await restartLearnJourney(CLOUD.baseUrl, stepUrls(CLOUD));

    expect(percentages(CLOUD)).toEqual([0, 0]);
    await expect(listCompletedLearnJourneys()).resolves.toEqual([]);
  });

  it('leaves another journey that shares step slugs untouched', async () => {
    await completeJourney(ASSISTANT);
    await completeJourney(CLOUD);

    await restartLearnJourney(CLOUD.baseUrl, stepUrls(CLOUD));

    expect(percentages(ASSISTANT)).toEqual([100, 100]);
    await expect(listCompletedLearnJourneys()).resolves.toEqual([{ id: ASSISTANT.slug, url: ASSISTANT.baseUrl }]);
  });

  it('keeps the records already sent and writes a new journey record when the journey is finished again', async () => {
    await completeJourney(CLOUD);
    const sent = emitted.length;
    expect(journeyFacts()).toHaveLength(1);

    await restartLearnJourney(CLOUD.baseUrl, stepUrls(CLOUD));
    expect(emitted).toHaveLength(sent);

    await completeJourney(CLOUD);

    expect(journeyFacts().map((fact) => fact.guideId)).toEqual([CLOUD.slug, CLOUD.slug]);
    expect(guideFacts()).toHaveLength(4);
    await expect(listCompletedLearnJourneys()).resolves.toEqual([{ id: CLOUD.slug, url: CLOUD.baseUrl }]);
  });

  it('does not write a second journey record without a restart', async () => {
    await completeJourney(CLOUD);
    await completeJourney(CLOUD);

    expect(journeyFacts()).toHaveLength(1);
  });

  it('announces the journey record so a My learning view reading on each change lists it', async () => {
    await completeStep(CLOUD, 0);
    const reads: Array<ReturnType<typeof listCompletedLearnJourneys>> = [];
    const stop = subscribeGuideProgressRevision(() => reads.push(listCompletedLearnJourneys()));

    await completeStep(CLOUD, 1);

    stop();
    expect(reads.length).toBeGreaterThan(0);
    await expect(reads[reads.length - 1]).resolves.toEqual([{ id: CLOUD.slug, url: CLOUD.baseUrl }]);
  });

  describe('what counts as a journey record', () => {
    it('does not count a 100% progress value that no journey record backs', async () => {
      await journeyCompletionStorage.set(CLOUD.baseUrl, 100);

      expect(journeyFacts()).toEqual([]);
      await expect(listCompletedLearnJourneys()).resolves.toEqual([]);
    });

    it('does not count a partial tree whose steps are all done once the full tree loads and writes 100% progress', async () => {
      await completeJourney(CLOUD, { hasUnavailableMilestones: true });
      expect(journeyFacts()).toEqual([]);

      // docs-panel writes the mean of the milestone percentages on every complete-tree load.
      await journeyCompletionStorage.set(CLOUD.baseUrl, 100);

      await expect(listCompletedLearnJourneys()).resolves.toEqual([]);
    });

    it('still counts a journey whose record was written, even after progress writes touch the same URL', async () => {
      await completeJourney(CLOUD);
      await journeyCompletionStorage.set(CLOUD.baseUrl, 100);
      await journeyCompletionStorage.clear(CLOUD.baseUrl);

      await expect(listCompletedLearnJourneys()).resolves.toEqual([{ id: CLOUD.slug, url: CLOUD.baseUrl }]);
    });
  });

  describe('when the journey record is confirmed', () => {
    it('writes no marker when no listener accepts the journey record', async () => {
      unsubscribe();
      unsubscribe = onCompletionRecorded(() => false);

      await completeJourney(CLOUD);

      await expect(listCompletedLearnJourneys()).resolves.toEqual([]);
    });

    it('writes no marker while the recorder has nobody to hand the record to', async () => {
      unsubscribe();

      await completeJourney(CLOUD);

      await expect(listCompletedLearnJourneys()).resolves.toEqual([]);
    });

    it('writes the marker once a buffered journey record is accepted on replay', async () => {
      const runtimeConfig = config as { bootData?: unknown };
      runtimeConfig.bootData = { user: { id: 7, orgId: 1 } };
      try {
        unsubscribe();
        await completeJourney(CLOUD);
        await expect(listCompletedLearnJourneys()).resolves.toEqual([]);

        unsubscribe = onCompletionRecorded((fact) => {
          emitted.push(fact);
          return true;
        });
        await flush();

        expect(journeyFacts()).toHaveLength(1);
        await expect(listCompletedLearnJourneys()).resolves.toEqual([{ id: CLOUD.slug, url: CLOUD.baseUrl }]);
      } finally {
        delete runtimeConfig.bootData;
      }
    });

    describe('when the browser serializes records behind an asynchronous Web Lock', () => {
      beforeEach(() => {
        Object.defineProperty(navigator, 'locks', {
          configurable: true,
          value: {
            request: (_name: string, work: () => void) =>
              new Promise<void>((resolve) => setTimeout(() => resolve(work()), 0)),
          },
        });
      });

      afterEach(() => {
        delete (navigator as { locks?: unknown }).locks;
      });

      it('writes the marker after the locked write accepts the first journey record', async () => {
        await completeJourney(CLOUD);
        await flush();

        expect(journeyFacts()).toHaveLength(1);
        await expect(listCompletedLearnJourneys()).resolves.toEqual([{ id: CLOUD.slug, url: CLOUD.baseUrl }]);
      });
    });

    it('writes the marker when the journey record was already accepted earlier', async () => {
      await completeJourney(CLOUD);
      await learnJourneyRecordStorage.clear(CLOUD.baseUrl);

      await completeStep(CLOUD, 1);

      expect(journeyFacts()).toHaveLength(1);
      await expect(listCompletedLearnJourneys()).resolves.toEqual([{ id: CLOUD.slug, url: CLOUD.baseUrl }]);
    });
  });

  describe('restarting while a journey record is still buffered', () => {
    it('does not replay the record or write the marker once a listener arms during the restart', async () => {
      const runtimeConfig = config as { bootData?: unknown };
      runtimeConfig.bootData = { user: { id: 7, orgId: 1 } };
      try {
        unsubscribe();
        await completeJourney(CLOUD);

        const restarting = restartLearnJourney(CLOUD.baseUrl, stepUrls(CLOUD));
        unsubscribe = onCompletionRecorded((fact) => {
          emitted.push(fact);
          return true;
        });
        await restarting;
        await flush();

        expect(journeyFacts()).toEqual([]);
        await expect(listCompletedLearnJourneys()).resolves.toEqual([]);
      } finally {
        delete runtimeConfig.bootData;
      }
    });
  });

  describe('the marker key', () => {
    it('is cleared by a restart whichever spelling it was stored under', async () => {
      await completeJourney(CLOUD);
      await learnJourneyRecordStorage.set(`${CLOUD.baseUrl}/`, 100);

      await restartLearnJourney(CLOUD.baseUrl, stepUrls(CLOUD));

      await expect(learnJourneyRecordStorage.getAll()).resolves.toEqual({});
    });

    it('lists a journey once when two spellings of its marker exist', async () => {
      await learnJourneyRecordStorage.set(CLOUD.baseUrl, 100);
      await learnJourneyRecordStorage.set(`${CLOUD.baseUrl}/`, 100);

      await expect(listCompletedLearnJourneys()).resolves.toEqual([{ id: CLOUD.slug, url: CLOUD.baseUrl }]);
    });
  });

  describe('a restart that fails part way', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    function listenForClears(): { keys: Array<string | undefined>; stop: () => void } {
      const keys: Array<string | undefined> = [];
      const listener = (event: Event) => keys.push((event as CustomEvent).detail?.contentKey);
      window.addEventListener('interactive-progress-cleared', listener);
      return { keys, stop: () => window.removeEventListener('interactive-progress-cleared', listener) };
    }

    it('has already unlisted the journey, announces nothing that is still stored, and can run again', async () => {
      await completeJourney(CLOUD);
      const failing = jest.spyOn(interactiveStepStorage, 'clearAllForContent').mockRejectedValueOnce(new Error('disk'));
      const clears = listenForClears();

      await expect(restartLearnJourney(CLOUD.baseUrl, stepUrls(CLOUD))).rejects.toThrow('disk');

      clears.stop();
      failing.mockRestore();
      await expect(listCompletedLearnJourneys()).resolves.toEqual([]);
      expect(clears.keys).toEqual([CLOUD.baseUrl]);

      await restartLearnJourney(CLOUD.baseUrl, stepUrls(CLOUD));
      expect(percentages(CLOUD)).toEqual([0, 0]);
    });

    it('fails when a store swallows its write error and the progress is still there', async () => {
      await completeJourney(CLOUD);
      const silent = jest.spyOn(interactiveCompletionStorage, 'clearMany').mockResolvedValue(undefined);
      const clears = listenForClears();

      await expect(restartLearnJourney(CLOUD.baseUrl, stepUrls(CLOUD))).rejects.toThrow('could not be cleared');

      clears.stop();
      silent.mockRestore();
      expect(percentages(CLOUD)).toEqual([100, 100]);
      expect(clears.keys).not.toContain(sanitizeContentKey(stepUrls(CLOUD)[0]!));
    });

    it('waits for a slower sibling clear before reporting that one step clear failed', async () => {
      await completeJourney(CLOUD);
      const [first, second] = stepUrls(CLOUD).map((url) => sanitizeContentKey(url));
      const real = interactiveStepStorage.clearAllForContent.bind(interactiveStepStorage);
      let siblingFinished = false;
      jest.spyOn(interactiveStepStorage, 'clearAllForContent').mockImplementation(async (key: string) => {
        if (key === first) {
          throw new Error('disk');
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
        await real(key);
        siblingFinished = true;
      });
      const clears = listenForClears();

      await expect(restartLearnJourney(CLOUD.baseUrl, stepUrls(CLOUD))).rejects.toThrow('disk');

      clears.stop();
      expect(siblingFinished).toBe(true);
      expect(clears.keys).not.toContain(first);
      expect(clears.keys).not.toContain(second);
    });

    it('clears a legacy record stored under a step URL, which the restart also reads back', async () => {
      await completeJourney(CLOUD);
      const url = stepUrls(CLOUD)[0]!;
      localStorage.setItem('grafana-pathfinder-app-milestone-completion', JSON.stringify({ [url]: ['02-sign-up'] }));
      expect(milestoneCompletionStorage.getCompletedSync(CLOUD.baseUrl, stepUrls(CLOUD)).size).toBe(1);

      await restartLearnJourney(CLOUD.baseUrl, stepUrls(CLOUD));

      expect(milestoneCompletionStorage.getCompletedSync(CLOUD.baseUrl, stepUrls(CLOUD)).size).toBe(0);
    });

    it('fails a step reset when the legacy milestone record survives', async () => {
      await completeJourney(CLOUD);
      const url = stepUrl(CLOUD.stepPaths[1]!);
      localStorage.setItem('grafana-pathfinder-app-milestone-completion', JSON.stringify({ [url]: ['02-sign-up'] }));
      jest.spyOn(milestoneCompletionStorage, 'removeCompleted').mockResolvedValue(undefined);

      await expect(
        resetGuideProgress(sanitizeContentKey(url), {
          milestoneSlug: '02-sign-up',
          journeyBaseUrl: CLOUD.baseUrl,
          milestoneUrl: url,
        })
      ).rejects.toThrow('could not be cleared');
    });

    it('announces nothing when the marker clear fails before any other clear ran', async () => {
      await completeJourney(CLOUD);
      jest.spyOn(learnJourneyRecordStorage, 'clearMany').mockResolvedValue(undefined);
      const clears = listenForClears();

      await expect(restartLearnJourney(CLOUD.baseUrl, stepUrls(CLOUD))).rejects.toThrow('marker could not be cleared');

      clears.stop();
      expect(clears.keys).toEqual([]);
      expect(percentages(CLOUD)).toEqual([100, 100]);
    });

    it('announces no step and keeps the steps, so Restart can run again, while the journey aggregate survives', async () => {
      await completeJourney(CLOUD);
      const url = stepUrls(CLOUD)[0]!;
      localStorage.setItem('grafana-pathfinder-app-milestone-completion', JSON.stringify({ [url]: ['02-sign-up'] }));
      const silent = jest.spyOn(milestoneCompletionStorage, 'clear').mockResolvedValue(undefined);
      const clears = listenForClears();

      await expect(restartLearnJourney(CLOUD.baseUrl, stepUrls(CLOUD))).rejects.toThrow('could not be cleared');

      clears.stop();
      expect(clears.keys).toEqual([]);
      expect(percentages(CLOUD)).toEqual([100, 100]);

      silent.mockRestore();
      await restartLearnJourney(CLOUD.baseUrl, stepUrls(CLOUD));
      expect(percentages(CLOUD)).toEqual([0, 0]);
    });

    it('keeps step progress, which is what offers Restart, when the final journey percentage clear fails', async () => {
      await completeJourney(CLOUD);
      const silent = jest.spyOn(journeyCompletionStorage, 'clear').mockResolvedValue(undefined);

      await expect(restartLearnJourney(CLOUD.baseUrl, stepUrls(CLOUD))).rejects.toThrow('could not be cleared');

      expect(percentages(CLOUD)).toEqual([100, 100]);
      silent.mockRestore();
      await restartLearnJourney(CLOUD.baseUrl, stepUrls(CLOUD));
      expect(percentages(CLOUD)).toEqual([0, 0]);
    });

    it('keeps step percentages, so Restart is still offered, when a step mark survives its clear', async () => {
      await completeJourney(CLOUD);
      const silent = jest.spyOn(guideCompletionMarkStorage, 'clearMany').mockResolvedValue(undefined);
      jest.spyOn(guideCompletionMarkStorage, 'isMarked').mockReturnValue(true);

      await expect(restartLearnJourney(CLOUD.baseUrl, stepUrls(CLOUD))).rejects.toThrow('could not be cleared');

      expect(percentages(CLOUD)).toEqual([100, 100]);
      silent.mockRestore();
      jest.restoreAllMocks();
      await restartLearnJourney(CLOUD.baseUrl, stepUrls(CLOUD));
      expect(percentages(CLOUD)).toEqual([0, 0]);
    });

    it('fails a step reset that leaves the journey marker behind', async () => {
      await completeJourney(CLOUD);
      const silent = jest.spyOn(learnJourneyRecordStorage, 'clearMany').mockResolvedValue(undefined);
      const url = stepUrl(CLOUD.stepPaths[0]!);

      await expect(
        resetGuideProgress(sanitizeContentKey(url), {
          milestoneSlug: OVERVIEW,
          journeyBaseUrl: CLOUD.baseUrl,
          milestoneUrl: url,
        })
      ).rejects.toThrow('marker could not be cleared');

      silent.mockRestore();
    });
  });

  describe('a reset against completion work that began before it', () => {
    const input = (j: Journey) => ({ journeyBaseUrl: j.baseUrl, stepUrls: stepUrls(j), source: 'objectives' as const });

    // Resolves `reached` once the held read is in flight, so a reset starts only after the stale read began.
    function holdNextCompletionRead(): { release: () => void; reached: Promise<void> } {
      const real = interactiveCompletionStorage.getAll.bind(interactiveCompletionStorage);
      let release: () => void = () => {};
      let markReached: () => void = () => {};
      const gate = new Promise<void>((resolve) => (release = resolve));
      const reached = new Promise<void>((resolve) => (markReached = resolve));
      jest.spyOn(interactiveCompletionStorage, 'getAll').mockImplementationOnce(async () => {
        const stale = await real();
        markReached();
        await gate;
        return stale;
      });
      return { release, reached };
    }

    afterEach(() => {
      jest.restoreAllMocks();
    });

    async function finishWithoutMarker(j: Journey): Promise<void> {
      for (const url of stepUrls(j)) {
        await interactiveCompletionStorage.set(sanitizeContentKey(url), 100);
      }
    }

    it('keeps a restart cleared when a completion read the finished steps first', async () => {
      await finishWithoutMarker(CLOUD);
      const { release, reached } = holdNextCompletionRead();
      const pendingRecord = recordLearnJourneyIfComplete(input(CLOUD));
      await reached;

      await restartLearnJourney(CLOUD.baseUrl, stepUrls(CLOUD));
      release();
      await pendingRecord;
      await flush();

      expect(journeyFacts()).toEqual([]);
      await expect(listCompletedLearnJourneys()).resolves.toEqual([]);
    });

    it('keeps a step reset cleared when a completion read the finished steps first', async () => {
      await finishWithoutMarker(CLOUD);
      const { release, reached } = holdNextCompletionRead();
      const pendingRecord = recordLearnJourneyIfComplete(input(CLOUD));
      await reached;
      const url = stepUrl(CLOUD.stepPaths[1]!);

      await resetGuideProgress(sanitizeContentKey(url), {
        milestoneSlug: '02-sign-up',
        journeyBaseUrl: CLOUD.baseUrl,
        milestoneUrl: url,
      });
      release();
      await pendingRecord;
      await flush();

      expect(journeyFacts()).toEqual([]);
      await expect(listCompletedLearnJourneys()).resolves.toEqual([]);
    });

    it('sends no journey record and writes no marker when the recorder lock grants only after a restart', async () => {
      const waiting: Array<() => void> = [];
      Object.defineProperty(navigator, 'locks', {
        configurable: true,
        value: { request: (_name: string, work: () => void) => new Promise<void>(() => waiting.push(work)) },
      });
      try {
        await completeJourney(CLOUD);
        expect(waiting.length).toBeGreaterThan(0);
        await restartLearnJourney(CLOUD.baseUrl, stepUrls(CLOUD));
        waiting.forEach((work) => work());
        await flush();

        expect(journeyFacts()).toEqual([]);
        await expect(listCompletedLearnJourneys()).resolves.toEqual([]);
      } finally {
        delete (navigator as { locks?: unknown }).locks;
      }
    });

    it('still records a journey finished again after the restart', async () => {
      await completeJourney(CLOUD);
      await restartLearnJourney(CLOUD.baseUrl, stepUrls(CLOUD));

      await completeJourney(CLOUD);

      await expect(listCompletedLearnJourneys()).resolves.toEqual([{ id: CLOUD.slug, url: CLOUD.baseUrl }]);
      expect(journeyFacts()).toHaveLength(2);
    });
  });

  it('clears the progress a step wrote when it was read from its fetched page URL', async () => {
    for (let index = 0; index < CLOUD.stepPaths.length; index++) {
      await completeStep(CLOUD, index, { currentUrl: `${stepUrl(CLOUD.stepPaths[index]!)}unstyled.html` });
    }
    expect(percentages(CLOUD)).toEqual([100, 100]);

    await restartLearnJourney(CLOUD.baseUrl, stepUrls(CLOUD));

    expect(percentages(CLOUD)).toEqual([0, 0]);
  });

  describe('what finishing announces', () => {
    it('announces no guide progress for the cover URL, which no guide listener may read as the cover guide', async () => {
      const guideEvents: string[] = [];
      const stop = subscribeProgressEvent((detail) => {
        if (detail.kind === 'guide') {
          guideEvents.push(detail.contentKey);
        }
      });

      await completeJourney(CLOUD);

      stop();
      expect(guideEvents).not.toContain(CLOUD.baseUrl);
      expect(guideEvents).toEqual(stepUrls(CLOUD).map((url) => sanitizeContentKey(url)));
    });
  });

  describe('stepping back from a finished journey', () => {
    const resetStep = (j: Journey, index: number) => {
      const url = stepUrl(j.stepPaths[index]!);
      return resetGuideProgress(sanitizeContentKey(url), {
        milestoneSlug: j.stepPaths[index]!.split('/').pop(),
        journeyBaseUrl: j.baseUrl,
        milestoneUrl: url,
      });
    };

    it('stops listing the journey once every step was reset one by one', async () => {
      await completeJourney(CLOUD);
      await expect(listCompletedLearnJourneys()).resolves.toHaveLength(1);

      await resetStep(CLOUD, 0);
      await resetStep(CLOUD, 1);

      expect(percentages(CLOUD)).toEqual([0, 0]);
      await expect(listCompletedLearnJourneys()).resolves.toEqual([]);
    });

    it('stops listing the journey as soon as one step is reset', async () => {
      await completeJourney(CLOUD);

      await resetStep(CLOUD, 1);

      await expect(listCompletedLearnJourneys()).resolves.toEqual([]);
    });

    it('lists the journey again, with no second journey record, once the reset step is finished again', async () => {
      await completeJourney(CLOUD);
      await resetStep(CLOUD, 1);

      await completeStep(CLOUD, 1);

      expect(journeyFacts()).toHaveLength(1);
      await expect(listCompletedLearnJourneys()).resolves.toEqual([{ id: CLOUD.slug, url: CLOUD.baseUrl }]);
    });

    it('leaves another journey that is finished listed', async () => {
      await completeJourney(CLOUD);
      await completeJourney(ASSISTANT);

      await resetStep(CLOUD, 0);

      await expect(listCompletedLearnJourneys()).resolves.toEqual([{ id: ASSISTANT.slug, url: ASSISTANT.baseUrl }]);
    });
  });

  describe('restarting a tree that cannot be cleared safely', () => {
    it('refuses to restart a partial tree and leaves every step, guard and record as it was', async () => {
      await completeJourney(CLOUD, { hasUnavailableMilestones: true });

      await expect(
        restartLearnJourney(CLOUD.baseUrl, stepUrls(CLOUD), { hasUnavailableMilestones: true })
      ).rejects.toThrow();

      expect(percentages(CLOUD)).toEqual([100, 100]);
    });

    it('restarts once the missing section recovers, clearing the steps that were unavailable too', async () => {
      await completeJourney(CLOUD, { hasUnavailableMilestones: true });
      await expect(
        restartLearnJourney(CLOUD.baseUrl, stepUrls(CLOUD).slice(0, 1), { hasUnavailableMilestones: true })
      ).rejects.toThrow();

      await restartLearnJourney(CLOUD.baseUrl, stepUrls(CLOUD), { hasUnavailableMilestones: false });

      expect(percentages(CLOUD)).toEqual([0, 0]);
      await completeJourney(CLOUD);
      expect(journeyFacts()).toHaveLength(1);
    });

    it('refuses a journey whose step URL the progress key would truncate, so another URL sharing its prefix keeps its progress', async () => {
      const prefix = `${HUB}/long-journey/${'a'.repeat(200)}`;
      const first = `${prefix}/01-first/`;
      const sibling = `${prefix}/02-sibling/`;
      await interactiveCompletionStorage.set(sanitizeContentKey(sibling), 100);
      expect(sanitizeContentKey(first)).toBe(sanitizeContentKey(sibling));

      await expect(restartLearnJourney(`${HUB}/long-journey`, [first])).rejects.toThrow();

      await expect(interactiveCompletionStorage.get(sanitizeContentKey(sibling))).resolves.toBe(100);
    });
  });

  describe('what a restart announces', () => {
    function listenForClears(): { details: Array<{ contentKey?: string }>; stop: () => void } {
      const details: Array<{ contentKey?: string }> = [];
      const listener = (event: Event) => details.push((event as CustomEvent).detail ?? {});
      window.addEventListener('interactive-progress-cleared', listener);
      return { details, stop: () => window.removeEventListener('interactive-progress-cleared', listener) };
    }

    it('names the keys it cleared and never asks every reader to reset', async () => {
      await completeJourney(CLOUD);
      const clears = listenForClears();

      await restartLearnJourney(CLOUD.baseUrl, stepUrls(CLOUD));

      clears.stop();
      const keys = clears.details.map(({ contentKey }) => contentKey);
      expect(keys).not.toContain('*');
      expect(keys).not.toContain(undefined);
      expect(keys).toEqual(expect.arrayContaining(stepUrls(CLOUD).map((url) => sanitizeContentKey(url))));
    });
  });

  it('announces the clear so open readers repaint', async () => {
    await completeJourney(CLOUD);
    const cleared = jest.fn();
    window.addEventListener('interactive-progress-cleared', cleared);

    await restartLearnJourney(CLOUD.baseUrl, stepUrls(CLOUD));

    window.removeEventListener('interactive-progress-cleared', cleared);
    // One per cleared step key, and one for the journey URL, which the cover reads.
    expect(cleared).toHaveBeenCalledTimes(stepUrls(CLOUD).length + 1);
  });
});
