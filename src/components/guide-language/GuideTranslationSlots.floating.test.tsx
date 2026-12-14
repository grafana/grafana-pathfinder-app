import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { testIds } from '../../constants/testIds';
import { getGuideLanguageState, resetGuideLanguageStateForTests } from '../../global-state/guide-language';
import { resetGuideTranslationsFlagCache } from '../../utils/guide-translations-enablement';
import { TranslationNoticeSlot, type GuideTranslationAnnotation } from './GuideTranslationSlots';

jest.mock('../../utils/openfeature', () => ({
  getFeatureFlagValue: () => true,
}));

// The floating panel mounts in its own React root, where plugin context and user storage do not exist.
jest.mock('@grafana/runtime', () => ({
  ...jest.requireActual('@grafana/runtime'),
  usePluginUserStorage: () => {
    throw new Error('Plugin context is not available in this React root');
  },
}));

const GUIDE_URL = 'https://example.com/guide';
const STALE: GuideTranslationAnnotation = {
  language: 'ja',
  canonicalLanguage: 'en',
  canonicalTitle: 'First dashboard',
  staleBlockIds: ['a'],
  fallbackBlockIds: [],
};

beforeEach(() => {
  resetGuideLanguageStateForTests();
  resetGuideTranslationsFlagCache();
});

describe('TranslationNoticeSlot without plugin context', () => {
  it('renders the notice', () => {
    render(<TranslationNoticeSlot guideUrl={GUIDE_URL} translation={STALE} />);
    expect(screen.getByTestId(testIds.translationNotice.container)).toBeInTheDocument();
  });

  it('switches this guide to the canonical language from View in English', () => {
    render(<TranslationNoticeSlot guideUrl={GUIDE_URL} translation={STALE} />);

    fireEvent.click(screen.getByRole('button', { name: 'View in English' }));

    expect(getGuideLanguageState().override).toEqual({ language: 'en', guideKey: GUIDE_URL, fromLink: false });
  });
});
