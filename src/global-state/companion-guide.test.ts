import { panelModeManager } from './panel-mode';
import { JsonGuideSchema } from '../types/json-guide.schema';
import { getFeatureFlagValue } from '../utils/openfeature';
import { reportAppInteraction, UserInteraction } from '../lib/analytics';

jest.mock('../lib/analytics', () => ({
  reportAppInteraction: jest.fn(),
  UserInteraction: { AuthoringGuideOpened: 'authoring_guide_opened' },
}));

jest.mock('../utils/openfeature', () => ({ getFeatureFlagValue: jest.fn() }));
import { closeCompanionGuide, getCompanionGuide, openAuthoringGuide, subscribeCompanionGuide } from './companion-guide';

beforeEach(() => {
  jest.mocked(getFeatureFlagValue).mockReturnValue(true);
  closeCompanionGuide();
  jest.mocked(reportAppInteraction).mockClear();
  localStorage.clear();
});

afterEach(closeCompanionGuide);

it('opens only the built-in authoring lesson without changing the saved workspace or surface', () => {
  localStorage.setItem('existing-draft', 'keep this draft');
  const before = { ...localStorage };
  openAuthoringGuide();
  const tab = getCompanionGuide()!;
  expect(tab.currentUrl).toBe('bundled:create-your-first-guide/content.json');
  expect(tab.content?.metadata.packageManifest?.repository).toBe('bundled');
  expect(tab.content?.metadata.title).toBe('Create your first interactive guide');
  expect(JsonGuideSchema.safeParse(JSON.parse(tab.content!.content)).success).toBe(true);
  expect({ ...localStorage }).toEqual(before);
});

it('does not launch the lesson or change a draft when the flag is off', () => {
  jest.mocked(getFeatureFlagValue).mockReturnValue(false);
  localStorage.setItem('existing-draft', 'keep this draft');
  const listener = jest.fn();
  const unsubscribe = subscribeCompanionGuide(listener);
  openAuthoringGuide();
  expect(getCompanionGuide()).toBeNull();
  expect(listener).not.toHaveBeenCalled();
  expect(reportAppInteraction).not.toHaveBeenCalled();
  expect(localStorage.getItem('existing-draft')).toBe('keep this draft');
  unsubscribe();
});

it.each(['floating', 'fullscreen'] as const)('rejects a companion launch in %s mode', (mode) => {
  const modeSpy = jest.spyOn(panelModeManager, 'getMode').mockReturnValue(mode);
  const listener = jest.fn();
  const unsubscribe = subscribeCompanionGuide(listener);
  try {
    openAuthoringGuide('recommender');
    expect(getCompanionGuide()).toBeNull();
    expect(listener).not.toHaveBeenCalled();
    expect(reportAppInteraction).not.toHaveBeenCalled();
    modeSpy.mockReturnValue('sidebar');
    expect(getCompanionGuide()).toBeNull();
  } finally {
    unsubscribe();
    modeSpy.mockRestore();
  }
});

it('notifies subscribers when the authoring lesson opens or closes', () => {
  const listener = jest.fn();
  const unsubscribe = subscribeCompanionGuide(listener);
  openAuthoringGuide();
  expect(listener).toHaveBeenCalledTimes(1);
  closeCompanionGuide();
  expect(getCompanionGuide()).toBeNull();
  expect(listener).toHaveBeenCalledTimes(2);
  closeCompanionGuide();
  expect(listener).toHaveBeenCalledTimes(2);
  unsubscribe();
  openAuthoringGuide();
  expect(listener).toHaveBeenCalledTimes(2);
});

it.each(['empty_editor', 'recommender'] as const)(
  'reports one %s open per companion session, not per repeated click',
  (source) => {
    openAuthoringGuide(source);
    openAuthoringGuide(source);
    expect(reportAppInteraction).toHaveBeenCalledTimes(1);
    expect(reportAppInteraction).toHaveBeenCalledWith(UserInteraction.AuthoringGuideOpened, {
      guide_id: 'create-your-first-guide',
      guide_source: 'bundled',
      source,
    });
    closeCompanionGuide();
    openAuthoringGuide(source);
    expect(reportAppInteraction).toHaveBeenCalledTimes(2);
  }
);

it('preserves the active companion session when reopened', () => {
  openAuthoringGuide();
  const activeTab = getCompanionGuide();
  const listener = jest.fn();
  const unsubscribe = subscribeCompanionGuide(listener);
  openAuthoringGuide();
  expect(getCompanionGuide()).toBe(activeTab);
  expect(listener).not.toHaveBeenCalled();
  unsubscribe();
});

it('keeps publishing out of executable lesson actions', () => {
  openAuthoringGuide();
  const guide = JSON.parse(getCompanionGuide()!.content!.content);
  const blocks = guide.blocks.flatMap((block: { blocks?: unknown[] }) => block.blocks ?? [block]);
  const actions = blocks.flatMap((block: { steps?: unknown[] }) => block.steps ?? [block]);
  for (const action of actions) {
    expect(action.reftarget ?? '').not.toMatch(/publish|delete|new-guide/);
  }
});
