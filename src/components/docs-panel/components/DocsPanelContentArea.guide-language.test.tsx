import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';

import { testIds } from '../../../constants/testIds';
import {
  getGuideLanguageState,
  resetGuideLanguageStateForTests,
  setGuideLanguageOverride,
} from '../../../global-state/guide-language';
import { resetGuideTranslationsFlagCache } from '../../../utils/guide-translations-enablement';
import { DocsPanelContentArea, type DocsPanelContentAreaProps } from './DocsPanelContentArea';

let mockTranslationsEnabled = true;
jest.mock('../../../utils/openfeature', () => ({
  useBooleanFlag: () => true,
  getFeatureFlagValue: () => mockTranslationsEnabled,
}));
jest.mock('../../../hooks/usePathfinderPluginConfig', () => ({
  usePathfinderPluginConfig: () => ({ config: {} }),
}));
jest.mock('../../content-renderer/content-renderer', () => ({ ContentRenderer: () => null }));
jest.mock('../../InteractiveLearningBanner', () => ({ InteractiveLearningBanner: () => null }));
jest.mock('./LearningJourneyMilestoneToolbar', () => ({ LearningJourneyMilestoneToolbar: () => null }));
jest.mock('./PanelModeActionButtons', () => ({ PanelModeActionButtons: () => null }));

const JOURNEY = 'https://example.com/journey';
const OTHER_GUIDE = 'https://example.com/other';
const IN_ENGLISH = { language: 'en', guideKey: JOURNEY, fromLink: false };

const styles = new Proxy({}, { get: (_target, prop) => String(prop) }) as DocsPanelContentAreaProps['styles'];

function guideContent(url: string, staleBlockIds: string[]): any {
  return {
    url,
    type: 'docs',
    metadata: {},
    lastFetched: '',
    content: JSON.stringify({
      id: 'guide',
      title: 'Guide',
      blocks: [],
      translation: {
        language: 'ja',
        canonicalLanguage: 'en',
        canonicalTitle: 'Guide',
        staleBlockIds,
        fallbackBlockIds: [],
      },
    }),
  };
}

function Sidebar({
  baseUrl = JOURNEY,
  currentUrl = baseUrl,
  isLoading = false,
  isFullScreenActive = false,
}: {
  baseUrl?: string;
  currentUrl?: string;
  isLoading?: boolean;
  isFullScreenActive?: boolean;
}) {
  const content = guideContent(currentUrl, ['a']);
  return (
    <DocsPanelContentArea
      styles={styles}
      journeyStyles=""
      docsStyles=""
      interactiveStyles=""
      prismStyles=""
      model={{ canNavigateNext: () => false } as any}
      contextPanel={{ Component: () => null } as any}
      isFullScreenActive={isFullScreenActive}
      isRecommendationsTab={false}
      isEditorUser={false}
      isDevMode={false}
      isWysiwygPreview={false}
      activeTab={
        { id: 'tab-1', title: 'Guide', type: 'docs', baseUrl, currentUrl, content, isLoading, error: null } as any
      }
      stableContent={content}
      hasInteractiveProgress={false}
      progressKey={null}
      alignmentPendingValue={{ isPending: false, startingLocation: null }}
      contentRef={React.createRef<HTMLDivElement>()}
      handleResetGuide={jest.fn()}
      reloadActiveTab={jest.fn()}
      restoreScrollPosition={jest.fn()}
    />
  );
}

async function renderInEnglish() {
  const view = render(<Sidebar />);
  await act(async () => {});
  fireEvent.click(screen.getByTestId(testIds.translationNotice.viewInEnglishButton));
  expect(getGuideLanguageState().override).toEqual(IN_ENGLISH);
  const show = async (ui: React.ReactElement) => {
    view.rerender(ui);
    await act(async () => {});
  };
  return { ...view, show };
}

const originalResizeObserver = global.ResizeObserver;
beforeAll(() => {
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});
afterAll(() => {
  global.ResizeObserver = originalResizeObserver;
});

beforeEach(() => {
  mockTranslationsEnabled = true;
  resetGuideTranslationsFlagCache();
  resetGuideLanguageStateForTests();
});

describe('"View in English" in the sidebar', () => {
  it('survives a reload of the same guide', async () => {
    const { show } = await renderInEnglish();

    await show(<Sidebar isLoading />);
    expect(screen.queryByTestId(testIds.translationNotice.container)).not.toBeInTheDocument();
    expect(getGuideLanguageState().override).toEqual(IN_ENGLISH);

    await show(<Sidebar />);
    expect(getGuideLanguageState().override).toEqual(IN_ENGLISH);
  });

  it('lasts across the milestones of one journey', async () => {
    const { show } = await renderInEnglish();

    await show(<Sidebar currentUrl={`${JOURNEY}/milestone-2`} isLoading />);
    await show(<Sidebar currentUrl={`${JOURNEY}/milestone-2`} />);

    expect(getGuideLanguageState().override).toEqual(IN_ENGLISH);
  });

  it('is dropped when another guide opens', async () => {
    const { show } = await renderInEnglish();

    await show(<Sidebar baseUrl={OTHER_GUIDE} isLoading />);

    expect(getGuideLanguageState().override).toBeNull();
  });

  it('is dropped when the guide closes, even during a reload', async () => {
    const { show, unmount } = await renderInEnglish();
    await show(<Sidebar isLoading />);

    unmount();
    await act(async () => {});

    expect(getGuideLanguageState().override).toBeNull();
  });

  it('does not hold the guide open while full screen shows it', async () => {
    const { show } = await renderInEnglish();

    await show(<Sidebar isFullScreenActive />);

    expect(getGuideLanguageState().openGuideKey).toBeNull();
  });
});

it('applies a language link to a guide the sidebar already shows once it reloads', async () => {
  const { rerender } = render(<Sidebar />);
  await act(async () => {});

  act(() => setGuideLanguageOverride('ko', null, { fromLink: true }));
  rerender(<Sidebar isLoading />);
  await act(async () => {});
  rerender(<Sidebar />);
  await act(async () => {});

  expect(getGuideLanguageState().override).toEqual({ language: 'ko', guideKey: JOURNEY, fromLink: true });
});

it('tracks nothing while guide translations are off', async () => {
  mockTranslationsEnabled = false;
  resetGuideTranslationsFlagCache();
  render(<Sidebar />);
  await act(async () => {});

  expect(getGuideLanguageState().openGuideKey).toBeNull();
});
