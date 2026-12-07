import React from 'react';
import { act, fireEvent, render, waitFor, within } from '@testing-library/react';
import { ContentRenderer } from './content-renderer';
import { trackedCompletion } from '../../test-utils/content-renderer-completion';
import type { RawContent } from '../../types/content.types';
import { AUTHORING_GUIDE_URI } from '../../constants/authoring-guide';
import { CANONICAL_CONTENT_FILE } from '../../lib/guide-content-file';
import { getContentKey, resetContentKeyForTests } from '../../global-state/content-key';
import { evictAllContentCaches, STANDALONE_SECTION_ID } from '../../global-state/completion-store';
import { interactiveStepStorage } from '../../lib/user-storage';
import { usePublishSurfaceContentKey } from '../../hooks/usePublishSurfaceContentKey';
import {
  __resetPathfinderPluginConfigForTests,
  publishPathfinderPluginConfig,
} from '../../hooks/usePathfinderPluginConfig';

jest.mock('@grafana/i18n', () => ({ t: (_key: string, fallback: string) => fallback }));
jest.mock('../../utils/resolve-tenant-settings', () => ({
  ...jest.requireActual('../../utils/resolve-tenant-settings'),
  resolveTenantSettings: jest.fn(async () => ({
    config: { acceptedTermsAndConditions: false },
    pluginSettings: { jsonData: { acceptedTermsAndConditions: false } },
    tenant: null,
  })),
}));
jest.mock('@openfeature/react-sdk', () => require('../../test-utils/openfeature-mock').createReactSdkMock());
jest.mock('@openfeature/web-sdk', () => require('../../test-utils/openfeature-mock').createWebSdkMock());
import { clearMockFeatureFlags, setMockFeatureFlag } from '../../test-utils/openfeature-mock';

const A = 'bundled:ordinary-guide';
const B = `${AUTHORING_GUIDE_URI}/${CANONICAL_CONTENT_FILE}`;
const STEP = 'shared-quiz';
function content(url: string): RawContent {
  return {
    url,
    type: 'interactive',
    lastFetched: '',
    metadata: { title: url },
    content: JSON.stringify({
      id: 'concurrent-reader',
      title: url,
      blocks: [
        {
          type: 'quiz',
          id: STEP,
          question: 'Choose the correct answer',
          choices: [
            { id: 'yes', text: 'Correct choice', correct: true },
            { id: 'no', text: 'Incorrect choice', correct: false },
          ],
        },
      ],
    }),
  };
}
function Reader({ url, publish = false }: { url: string; publish?: boolean }) {
  usePublishSurfaceContentKey(publish ? url : undefined);
  const guide = content(url);
  return <ContentRenderer content={guide} completion={trackedCompletion(guide)} />;
}

beforeEach(() => {
  __resetPathfinderPluginConfigForTests();
  publishPathfinderPluginConfig({ acceptedTermsAndConditions: false });
  clearMockFeatureFlags();
  setMockFeatureFlag('pathfinder.authoring-guide', true);
  localStorage.clear();
  evictAllContentCaches();
  resetContentKeyForTests();
  delete window.__DocsPluginActiveTabUrl;
  delete window.__DocsPluginContentKey;
});

afterEach(() => {
  evictAllContentCaches();
  resetContentKeyForTests();
  __resetPathfinderPluginConfigForTests();
});

it.each([false, true])(
  'keeps two mounted readers isolated when the companion mounts first: %s',
  async (companionFirst) => {
    window.__DocsPluginActiveTabUrl = A;
    let ordinary: ReturnType<typeof render>;
    let companion: ReturnType<typeof render>;
    if (companionFirst) {
      companion = render(<Reader url={B} publish />);
      ordinary = render(<Reader url={A} />);
    } else {
      ordinary = render(<Reader url={A} />);
      companion = render(<Reader url={B} publish />);
    }
    expect(getContentKey()).toBe(B);
    const answer = async (view: ReturnType<typeof render>) => {
      const ui = within(view.container);
      fireEvent.click(await ui.findByRole('radio', { name: 'Correct choice' }));
      const check = ui.getByRole('button', { name: /Check Answer/i });
      await waitFor(() => expect(check).toBeEnabled());
      fireEvent.click(check);
      await ui.findByText(/^Correct$/);
    };
    await answer(ordinary);
    await waitFor(async () =>
      expect(await interactiveStepStorage.getCompleted(A, STANDALONE_SECTION_ID)).toContain(STEP)
    );
    expect(await interactiveStepStorage.getCompleted(B, STANDALONE_SECTION_ID)).not.toContain(STEP);
    expect(within(companion.container).queryByText(/^Correct$/)).not.toBeInTheDocument();
    await answer(companion);
    await waitFor(async () =>
      expect(await interactiveStepStorage.getCompleted(B, STANDALONE_SECTION_ID)).toContain(STEP)
    );
    ordinary.unmount();
    companion.unmount();
    act(() => evictAllContentCaches());
    const restored = render(<Reader url={A} />);
    await waitFor(() => expect(within(restored.container).getByText(/^Correct$/)).toBeInTheDocument());
    expect(await interactiveStepStorage.getCompleted(B, STANDALONE_SECTION_ID)).toContain(STEP);
  },
  15_000
);
