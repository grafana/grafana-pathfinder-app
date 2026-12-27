/**
 * A guide-wide reset clears storage and fires `interactive-progress-cleared` with no remount.
 * Each mounted section must drop its own in-memory state.
 */

import React from 'react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';

import { testIds } from '../../constants/testIds';

// ─── Mocks ──────────────────────────────────────────────────────────────────

jest.mock('@grafana/ui', () => {
  return require('../../test-utils/interactive-section-harness').createGrafanaUiMock();
});

jest.mock('@grafana/data', () => {
  return require('../../test-utils/interactive-section-harness').createGrafanaDataMock();
});

jest.mock('../../lib/analytics', () => {
  return require('../../test-utils/interactive-section-harness').createAnalyticsMock();
});

jest.mock('../../constants', () => {
  return require('../../test-utils/interactive-section-harness').createConstantsMock();
});

jest.mock('../../constants/interactive-config', () => {
  return require('../../test-utils/interactive-section-harness').createInteractiveConfigMock();
});

jest.mock('../../lib/logging', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), exception: jest.fn() },
}));
jest.mock('../../lib/faro', () => ({
  withFaroUserAction: jest.fn((_name: string, _attributes: unknown, work: () => unknown) => work()),
  setFaroUserActionAttributes: jest.fn(),
  USER_ACTION_TIMEOUT_LONG_MS: 600000,
}));

jest.mock('../../lib/user-storage', () => {
  return require('../../test-utils/interactive-section-harness').createUserStorageMock();
});

jest.mock('../../global-state/alignment-pending-context', () => {
  return require('../../test-utils/interactive-section-harness').createAlignmentContextMock();
});

jest.mock('../../interactive-engine', () => {
  return require('../../test-utils/interactive-section-harness').createInteractiveEngineMock();
});

jest.mock('../../requirements-manager', () => {
  return require('../../test-utils/interactive-section-harness').createRequirementsManagerMock();
});

jest.mock('../../docs-retrieval', () => {
  return require('../../test-utils/interactive-section-harness').createDocsRetrievalMock();
});

jest.mock('./interactive-step', () => {
  return require('../../test-utils/interactive-section-harness').createInteractiveStepMock();
});

jest.mock('./interactive-multi-step', () => {
  return require('../../test-utils/interactive-section-harness').createInteractiveMultiStepMock();
});

jest.mock('./interactive-guided', () => {
  return require('../../test-utils/interactive-section-harness').createInteractiveGuidedMock();
});

jest.mock('./interactive-quiz', () => {
  return require('../../test-utils/interactive-section-harness').createInteractiveQuizMock();
});

jest.mock('./terminal-step', () => {
  return require('../../test-utils/interactive-section-harness').createTerminalStepMock();
});

jest.mock('./terminal-connect-step', () => {
  return require('../../test-utils/interactive-section-harness').createTerminalConnectStepMock();
});

jest.mock('./code-block-step', () => {
  return require('../../test-utils/interactive-section-harness').createCodeBlockStepMock();
});

jest.mock('./interactive-conditional', () => {
  return require('../../test-utils/interactive-section-harness').createInteractiveConditionalMock();
});

// ─── Imports after mocks ────────────────────────────────────────────────────

import { InteractiveStep } from './interactive-step';
import { InteractiveSection, resetInteractiveCounters } from './interactive-section';
import { memoryStore, resetSectionHarness, silenceSectionWarnings } from '../../test-utils/interactive-section-harness';
import { evictAllContentCaches, evictContentCache } from '../../global-state/completion-store';
import { interactiveStepStorage } from '../../lib/user-storage';
import { StorageEvents } from '../../lib/event-names';

// ─── Setup ──────────────────────────────────────────────────────────────────

let warnSpy: jest.SpyInstance;
beforeAll(() => {
  warnSpy = silenceSectionWarnings();
});
afterAll(() => {
  warnSpy.mockRestore();
});

beforeEach(() => {
  resetSectionHarness();
  evictAllContentCaches();
  resetInteractiveCounters();
  (window as any).__DocsPluginActiveTabUrl = undefined;
  (window as any).__DocsPluginContentKey = undefined;
});

afterEach(() => {
  cleanup();
});

const CONTENT_KEY = '/';
const SECTION = 'section-gated';
const STEP = `${SECTION}-step-1`;

function renderGatedSection() {
  return render(
    <InteractiveSection id="gated" title="Gated section" autoCollapse>
      <InteractiveStep targetAction="highlight" refTarget=".a">
        The interactive bit
      </InteractiveStep>
      <p>Trailing passive markdown.</p>
    </InteractiveSection>
  );
}

async function click(testId: string) {
  await waitFor(() => expect(screen.getByTestId(testId)).toBeInTheDocument());
  act(() => {
    screen.getByTestId(testId).click();
  });
}

// Mirrors resetGuideProgress: sweep storage, evict the store, announce the clear.
async function resetWholeGuide(contentKey: string = CONTENT_KEY) {
  await act(async () => {
    await interactiveStepStorage.clearAllForContent(contentKey);
    evictContentCache(contentKey);
    window.dispatchEvent(new CustomEvent(StorageEvents.InteractiveProgressCleared, { detail: { contentKey } }));
  });
}

async function completeAndAcknowledge() {
  renderGatedSection();
  await click(`harness-complete-${STEP}`);
  await click(testIds.interactive.markSectionCompleteButton(SECTION));
  await waitFor(() => expect(screen.getByTestId(testIds.interactive.section(SECTION))).toHaveClass('completed'));
  await waitFor(() => expect(screen.getByTestId(testIds.interactive.section(SECTION))).toHaveClass('collapsed'));
}

describe('InteractiveSection after a guide-wide reset', () => {
  it('expands a section that auto-collapsed when it completed', async () => {
    await completeAndAcknowledge();

    await resetWholeGuide();

    await waitFor(() => expect(screen.getByTestId(testIds.interactive.section(SECTION))).not.toHaveClass('collapsed'));
    expect(screen.getByTestId(testIds.interactive.section(SECTION))).not.toHaveClass('completed');
  });

  it('asks for the acknowledgement again when the reader redoes the section', async () => {
    await completeAndAcknowledge();

    await resetWholeGuide();
    await click(`harness-complete-${STEP}`);

    await waitFor(() =>
      expect(screen.getByTestId(testIds.interactive.markSectionCompleteButton(SECTION))).toBeInTheDocument()
    );
    expect(screen.getByTestId(testIds.interactive.section(SECTION))).not.toHaveClass('completed');
    expect(memoryStore.get(`section-ack::${CONTENT_KEY}::${SECTION}`)).toBeUndefined();
  });

  it('leaves a section of another guide alone', async () => {
    await completeAndAcknowledge();

    await resetWholeGuide('bundled:another-guide');

    expect(screen.getByTestId(testIds.interactive.section(SECTION))).toHaveClass('completed');
    expect(screen.getByTestId(testIds.interactive.section(SECTION))).toHaveClass('collapsed');
  });
});
