/**
 * There is no Mark complete button (COMPLETION-MODEL.md, decision 2): the footer
 * renders only the completed state, and a guide completes through its own
 * evidence. These cases pin the absence across guide shapes and that marks
 * stored by earlier versions still read as completed.
 */
import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';

import type { RawContent } from '../../types/content.types';
import { testIds } from '../../constants/testIds';
import { resetContentKeyForTests } from '../../global-state/content-key';
import { guideCompletionMarkStorage, guideResponseStorage, interactiveCompletionStorage } from '../../lib/user-storage';
import { evictAllContentCaches, peekGuidePercentage } from '../../global-state/completion-store';
import { recordGuideCompletionForSurface } from '../../docs-retrieval';
import { UNTRACKED_COMPLETION, trackedCompletion } from '../../test-utils/content-renderer-completion';
import { ContentRenderer } from './content-renderer';

jest.mock('@grafana/i18n', () => ({
  t: (_key: string, fallback: string) => fallback,
}));

jest.mock('../../docs-retrieval', () => ({
  ...jest.requireActual('../../docs-retrieval'),
  recordGuideCompletionForSurface: jest.fn(),
}));

const recordCompletion = jest.mocked(recordGuideCompletionForSurface);

jest.mock('../completion-panel/ReaderCompletionPanel', () => ({
  __esModule: true,
  default: ({ onContinue }: { onContinue?: () => void }) => (
    <div data-testid="completion-panel">
      Guide complete
      {onContinue && <button onClick={onContinue}>Continue to next module</button>}
    </div>
  ),
}));

describe('completion panel integration', () => {
  it('forwards completed-panel visibility for a returning reader and clears it on unmount', async () => {
    const content = makeContent();
    await guideCompletionMarkStorage.set(content.url, true);
    const onVisibility = jest.fn();
    const { unmount } = render(
      <ContentRenderer
        content={content}
        completion={trackedCompletion(content)}
        completionPanelEnabled
        onCompletionPanelVisibilityChange={onVisibility}
      />
    );
    expect(await screen.findByTestId('completion-panel')).toBeInTheDocument();
    expect(onVisibility).toHaveBeenLastCalledWith(true);
    unmount();
    expect(onVisibility).toHaveBeenLastCalledWith(false);
  });

  it.each(['preview', 'cover', 'opt-out'] as const)('does not announce a completed panel for %s', async (kind) => {
    const content = kind === 'preview' ? makePreview() : kind === 'cover' ? makeMilestone(0) : makeContent();
    const onVisibility = jest.fn();
    await guideCompletionMarkStorage.set(content.url, true);
    render(
      <ContentRenderer
        content={content}
        completion={trackedCompletion(content)}
        completionPanelEnabled={kind !== 'opt-out'}
        onCompletionPanelVisibilityChange={onVisibility}
      />
    );
    await act(async () => {});
    expect(screen.queryByTestId('completion-panel')).not.toBeInTheDocument();
    expect(onVisibility).not.toHaveBeenCalledWith(true);
  });
});

const baseUrl = 'https://grafana.com/docs/learning-paths/demo';
const milestones = [{ number: 1, title: 'Set up', duration: '', url: `${baseUrl}/set-up/`, isActive: false }];
const PREVIEW_URL = 'block-editor://preview/demo';

const PROSE_ONLY = '<p>Nothing to click here, only words.</p>';
const WITH_INTERACTIVE_STEP =
  '<li class="interactive" data-targetaction="highlight" data-reftarget="a[href=\'/dashboards\']">Open dashboards</li>';

function makeContent(overrides: Partial<RawContent> = {}): RawContent {
  return {
    content: PROSE_ONLY,
    type: 'single-doc',
    url: `${baseUrl}/set-up/`,
    lastFetched: '2026-07-31T00:00:00.000Z',
    metadata: { title: 'Demo' },
    ...overrides,
  };
}

/** The shape `BlockPreview` builds: a journey with no milestone metadata. */
function makePreview(): RawContent {
  return makeContent({ type: 'learning-journey', url: PREVIEW_URL });
}

function makeMilestone(currentMilestone = 1): RawContent {
  return makeContent({
    type: 'learning-journey',
    metadata: {
      title: 'Demo',
      learningJourney: { currentMilestone, totalMilestones: milestones.length, milestones, baseUrl },
    },
  });
}

function makeChoiceContent(url = 'bundled:optional-choice-reload'): RawContent {
  return makeContent({
    url,
    type: 'interactive',
    content: JSON.stringify({
      id: 'optional-choice-reload',
      title: 'Optional choices',
      blocks: [
        {
          type: 'input',
          inputType: 'checkbox-group',
          prompt: 'Signals?',
          variableName: 'signals',
          choices: [{ id: 'logs', text: 'Logs' }],
        },
        { type: 'markdown', id: 'common', content: 'Common content' },
        {
          type: 'section',
          id: 'logs',
          requirements: ['var-signals:includes:logs'],
          whenRequirementsUnmet: 'hide',
          blocks: [{ type: 'markdown', id: 'logs-step', content: 'Logs' }],
        },
      ],
    }),
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  localStorage.clear();
  resetContentKeyForTests();
  delete window.__DocsPluginActiveTabUrl;
  delete window.__DocsPluginContentKey;
});

afterEach(() => {
  jest.restoreAllMocks();
  evictAllContentCaches();
  jest.useRealTimers();
  localStorage.clear();
  delete window.__DocsPluginActiveTabUrl;
  delete window.__DocsPluginContentKey;
});

describe('ContentRenderer — no Mark complete button', () => {
  it('does not record completion while an optional choice guide reloads saved selections', async () => {
    const content = makeChoiceContent();
    let hydrate!: (responses: Record<string, string>) => void;
    jest.spyOn(guideResponseStorage, 'getForGuide').mockReturnValue(
      new Promise((resolve) => {
        hydrate = resolve;
      })
    );
    await guideCompletionMarkStorage.set(content.url, true, ['common']);
    const savePercentage = jest.spyOn(interactiveCompletionStorage, 'set');
    render(<ContentRenderer content={content} completion={trackedCompletion(content)} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(savePercentage).not.toHaveBeenCalled();
    expect(recordCompletion).not.toHaveBeenCalled();
    await act(async () => {
      hydrate({ signals: 'logs' });
    });
    await waitFor(() => expect(peekGuidePercentage(content.url)).toBe(66));
    expect(recordCompletion).not.toHaveBeenCalled();
    expect(savePercentage.mock.calls.some(([, percent]) => percent === 100)).toBe(false);
  });

  it.each([
    ['a prose-only guide', makeContent()],
    ['a guide with interactive steps', makeContent({ content: WITH_INTERACTIVE_STEP })],
    ['a milestone', makeMilestone()],
    ['a block-editor preview', makePreview()],
    ['a path cover page', makeMilestone(0)],
  ])('renders no completion button on %s', async (_label, content) => {
    render(<ContentRenderer content={content} completion={UNTRACKED_COMPLETION} />);
    await act(async () => {});

    expect(screen.queryByTestId(testIds.markComplete.button)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /mark complete/i })).not.toBeInTheDocument();
  });

  it('records no completion for a guide that is only displayed', async () => {
    const content = makeContent();
    render(<ContentRenderer content={content} completion={trackedCompletion(content)} />);
    await act(async () => {});

    expect(recordCompletion).not.toHaveBeenCalled();
  });
});
