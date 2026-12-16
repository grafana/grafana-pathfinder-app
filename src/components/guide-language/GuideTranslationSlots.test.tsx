import React from 'react';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { testIds } from '../../constants/testIds';
import { getGuideLanguageState, resetGuideLanguageStateForTests } from '../../global-state/guide-language';
import { useGuideLanguage } from '../../hooks/useGuideLanguage';
import { StorageKeys } from '../../lib/storage-keys';
import { resetGuideTranslationsFlagCache } from '../../utils/guide-translations-enablement';
import { TranslationNoticeSlot, type GuideTranslationAnnotation } from './GuideTranslationSlots';

const mockFlag = jest.fn();
jest.mock('../../utils/openfeature', () => ({
  getFeatureFlagValue: (flag: string, fallback: boolean) => mockFlag(flag, fallback),
}));

const store = new Map<string, unknown>([[StorageKeys.GUIDE_LANGUAGE, 'ja']]);
const mockSetItem = jest.fn(async (key: string, value: unknown) => {
  store.set(key, value);
});
const mockAccountStorage = {
  getItem: jest.fn(async (key: string) => (store.has(key) ? store.get(key) : null)),
  setItem: mockSetItem,
};
jest.mock('@grafana/runtime', () => ({
  ...jest.requireActual('@grafana/runtime'),
  usePluginUserStorage: () => mockAccountStorage,
}));

const GUIDE_URL = 'https://example.com/guide';

function annotation(overrides: Partial<GuideTranslationAnnotation> = {}): GuideTranslationAnnotation {
  return {
    language: 'ja',
    canonicalLanguage: 'en',
    canonicalTitle: 'First dashboard',
    staleBlockIds: [],
    fallbackBlockIds: [],
    ...overrides,
  };
}

function setGate(enabled: boolean): void {
  mockFlag.mockImplementation((_flag: string, fallback: boolean) => (enabled ? true : fallback));
  resetGuideTranslationsFlagCache();
}

beforeEach(() => {
  jest.clearAllMocks();
  resetGuideLanguageStateForTests();
  setGate(true);
});

describe('TranslationNoticeSlot', () => {
  it('renders nothing without an annotation', () => {
    const { container } = render(<TranslationNoticeSlot guideUrl={GUIDE_URL} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('renders nothing when both lists are empty', () => {
    const { container } = render(<TranslationNoticeSlot guideUrl={GUIDE_URL} translation={annotation()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('warns that parts may be outdated when blocks are stale', () => {
    render(<TranslationNoticeSlot guideUrl={GUIDE_URL} translation={annotation({ staleBlockIds: ['a'] })} />);
    expect(screen.getByTestId(testIds.translationNotice.container)).toBeInTheDocument();
    expect(screen.getByText('Parts of this translation may be outdated')).toBeInTheDocument();
    expect(screen.queryByText('Some sections are shown in English.')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'View in English' })).toBeInTheDocument();
  });

  it('says sections are shown in English when blocks fall back', () => {
    render(<TranslationNoticeSlot guideUrl={GUIDE_URL} translation={annotation({ fallbackBlockIds: ['a'] })} />);
    expect(screen.getByText('Some sections are shown in English')).toBeInTheDocument();
    expect(screen.queryByText('Parts of this translation may be outdated')).not.toBeInTheDocument();
  });

  it('names both cases when blocks are stale and others fall back', () => {
    render(
      <TranslationNoticeSlot
        guideUrl={GUIDE_URL}
        translation={annotation({ staleBlockIds: ['a'], fallbackBlockIds: ['b'] })}
      />
    );
    expect(screen.getByText('Parts of this translation may be outdated')).toBeInTheDocument();
    expect(screen.getByText('Some sections are shown in English.')).toBeInTheDocument();
  });

  it('is not dismissible', () => {
    render(<TranslationNoticeSlot guideUrl={GUIDE_URL} translation={annotation({ staleBlockIds: ['a'] })} />);
    expect(screen.getAllByRole('button')).toHaveLength(1);
  });

  it('renders nothing with the release gate off, even with an annotation', () => {
    setGate(false);
    const { container } = render(
      <TranslationNoticeSlot guideUrl={GUIDE_URL} translation={annotation({ staleBlockIds: ['a'] })} />
    );
    expect(container).toBeEmptyDOMElement();
  });

  describe('View in English', () => {
    it('switches only this guide open to the canonical language and never saves it', async () => {
      render(<TranslationNoticeSlot guideUrl={GUIDE_URL} translation={annotation({ staleBlockIds: ['a'] })} />);
      await act(async () => {});

      fireEvent.click(screen.getByRole('button', { name: 'View in English' }));

      expect(getGuideLanguageState().override).toEqual({ language: 'en', guideKey: GUIDE_URL, fromLink: false });
      expect(mockSetItem).not.toHaveBeenCalled();
      expect(store.get(StorageKeys.GUIDE_LANGUAGE)).toBe('ja');
    });

    it('keeps the override after the notice goes away because the guide has no annotation', async () => {
      const { rerender } = render(
        <TranslationNoticeSlot guideUrl={GUIDE_URL} translation={annotation({ staleBlockIds: ['a'] })} />
      );
      await act(async () => {});
      fireEvent.click(screen.getByRole('button', { name: 'View in English' }));

      rerender(<TranslationNoticeSlot guideUrl={GUIDE_URL} />);
      await act(async () => {});

      expect(getGuideLanguageState().override).toEqual({ language: 'en', guideKey: GUIDE_URL, fromLink: false });
    });

    it('lets the next guide follow the saved preference again', async () => {
      render(<TranslationNoticeSlot guideUrl={GUIDE_URL} translation={annotation({ staleBlockIds: ['a'] })} />);
      await act(async () => {});
      fireEvent.click(screen.getByRole('button', { name: 'View in English' }));

      const opened = renderHook(() => useGuideLanguage({ guideKey: GUIDE_URL }));
      expect(opened.result.current.effective).toBe('en');
      const next = renderHook(() => useGuideLanguage({ guideKey: 'https://example.com/other' }));
      await act(async () => {});
      expect(next.result.current.override).toBeNull();
      expect(next.result.current.effective).toBe('ja');
    });

    it('is reachable with the keyboard', async () => {
      render(<TranslationNoticeSlot guideUrl={GUIDE_URL} translation={annotation({ staleBlockIds: ['a'] })} />);
      const button = screen.getByTestId(testIds.translationNotice.viewInEnglishButton);
      button.focus();
      expect(button).toHaveFocus();
    });
  });
});
