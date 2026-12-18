import React from 'react';
import { fireEvent, screen, waitFor } from '@testing-library/react';

import { testIds } from '../../constants/testIds';
import { resetCompletionStoreForTests, useStepCompletion } from '../../global-state/completion-store';
import { resetContentKeyForTests, setActiveTabUrl } from '../../global-state/content-key';
import { interactiveStepStorage } from '../../lib/user-storage';
import { renderWithCoordinator } from '../../test-utils/completion-coordinator';
import { InteractiveMultiStep } from './interactive-multi-step';

jest.mock('../../integrations/assistant-integration/use-ai-fix-enabled', () => ({ useAiFixEnabled: () => false }));

const stepId = 'optional-multistep';

function NextStep() {
  const { completed, reason } = useStepCompletion(stepId);
  return <button disabled={!completed}>{reason === 'skipped' ? 'Continue after skip' : 'Continue'}</button>;
}

function renderFallback({ refTarget = '#absent-target', collapsedOptions = false } = {}) {
  renderWithCoordinator(
    <>
      {collapsedOptions && (
        <button data-testid="data-testid Options group Panel options toggle" aria-expanded={false}>
          Panel options
        </button>
      )}
      <InteractiveMultiStep
        stepId={stepId}
        skippable
        internalActions={[{ targetAction: 'highlight', refTarget, requirements: ['exists-reftarget'] }]}
      />
      <NextStep />
    </>
  );
}

beforeEach(() => {
  resetCompletionStoreForTests();
  resetContentKeyForTests();
  localStorage.clear();
  setActiveTabUrl('https://example.com/optional-multistep/content.json');
});

afterEach(() => {
  interactiveStepStorage.clearAll();
});

test.each(['idle', 'unmet first action'])('the real Skip control records skipped completion from %s', async (state) => {
  renderFallback();
  expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled();

  if (state === 'unmet first action') {
    fireEvent.click(await screen.findByTestId(testIds.interactive.doItButton(stepId)));
    const error = await screen.findByTestId(testIds.interactive.errorMessage(stepId), {}, { timeout: 5000 });
    expect(error).toHaveAttribute('data-test-error-reason', 'entry-requirements-unmet');
    fireEvent.click(screen.getByTestId(testIds.interactive.requirementSkipButton(stepId)));
  } else {
    fireEvent.click(await screen.findByTestId(testIds.interactive.skipButton(stepId)));
  }

  await waitFor(() => expect(screen.getByRole('button', { name: 'Continue after skip' })).toBeEnabled());
  expect(screen.getByTestId(testIds.interactive.step(stepId))).toHaveAttribute('data-test-step-state', 'completed');
});

test('a recoverable first target miss does not signal an automatic skip', async () => {
  renderFallback({ collapsedOptions: true });
  fireEvent.click(await screen.findByTestId(testIds.interactive.doItButton(stepId)));

  const error = await screen.findByTestId(testIds.interactive.errorMessage(stepId), {}, { timeout: 5000 });
  expect(error).toHaveTextContent('Element not found - may be inside a collapsed options panel');
  expect(error).not.toHaveAttribute('data-test-error-reason');
  expect(screen.getByTestId(testIds.interactive.requirementSkipButton(stepId))).toBeEnabled();
});

test('a malformed first selector is an error, not a confirmed unmet requirement', async () => {
  renderFallback({ refTarget: '#save[' });
  fireEvent.click(await screen.findByTestId(testIds.interactive.doItButton(stepId)));

  const error = await screen.findByTestId(testIds.interactive.errorMessage(stepId), {}, { timeout: 5000 });
  expect(error).toHaveTextContent('Invalid target selector: #save[');
  expect(error).not.toHaveAttribute('data-test-error-reason');
  expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled();
});
