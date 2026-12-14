import React, { useCallback } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { GuideContentKeyContext } from './guide-content-key-context';
import { useScopedCompletionStore } from './use-scoped-completion-store';
import { useObservedCompletion } from './observation/use-observed-completion';
import { evictAllContentCaches, readStepCompletion, useStepCompletion } from './completion-store';
import { resetContentKeyForTests, setActiveTabUrl } from './content-key';
import { interactiveStepStorage } from '../lib/user-storage';

const SECTION = 'shared-section';
const STEP = 'shared-step';
const A = 'bundled:ordinary-reader';
const B = 'bundled:lesson-reader';
function Controls({ name }: { name: string }) {
  const actions = useScopedCompletionStore();
  const { completed } = useStepCompletion(STEP, SECTION);
  const observation = useObservedCompletion({
    stepId: STEP,
    sectionId: SECTION,
    actions: [],
    eligible: true,
    executing: false,
    analytics: { location: 'test', targetAction: 'button', stepMeta: {} },
  });
  return (
    <>
      <output data-testid={`${name}-state`}>{String(completed)}</output>
      <button onClick={() => observation.complete('manual')}>{name} complete</button>
      <button onClick={() => actions.resetSteps([STEP], SECTION)}>{name} reset</button>
      <button onClick={() => actions.markStepsCompleted([STEP], SECTION)}>{name} bulk</button>
      <button onClick={() => actions.reconcileSection(SECTION, [])}>{name} reconcile</button>
    </>
  );
}
function Reader({ url, name }: { url: string; name: string }) {
  const resolveKey = useCallback(() => url, [url]);
  return (
    <GuideContentKeyContext.Provider value={resolveKey}>
      <Controls name={name} />
    </GuideContentKeyContext.Provider>
  );
}

beforeEach(() => {
  localStorage.clear();
  evictAllContentCaches();
  resetContentKeyForTests();
  setActiveTabUrl(B);
});
afterEach(() => {
  evictAllContentCaches();
  resetContentKeyForTests();
});

it('isolates observed completion, bulk writes, resets, reconciliation, and hydration between mounted readers', async () => {
  const view = render(
    <>
      <Reader url={A} name="ordinary" />
      <Reader url={B} name="lesson" />
    </>
  );
  fireEvent.click(screen.getByRole('button', { name: 'ordinary complete' }));
  await waitFor(() => expect(screen.getByTestId('ordinary-state')).toHaveTextContent('true'));
  expect(screen.getByTestId('lesson-state')).toHaveTextContent('false');
  expect(await interactiveStepStorage.getCompleted(A, SECTION)).toContain(STEP);
  expect(await interactiveStepStorage.getCompleted(B, SECTION)).not.toContain(STEP);
  fireEvent.click(screen.getByRole('button', { name: 'lesson bulk' }));
  await waitFor(() => expect(screen.getByTestId('lesson-state')).toHaveTextContent('true'));
  fireEvent.click(screen.getByRole('button', { name: 'ordinary reset' }));
  await waitFor(() => expect(screen.getByTestId('ordinary-state')).toHaveTextContent('false'));
  expect(screen.getByTestId('lesson-state')).toHaveTextContent('true');
  expect(await interactiveStepStorage.getCompleted(B, SECTION)).toContain(STEP);
  view.unmount();
  act(() => evictAllContentCaches());
  render(
    <>
      <Reader url={A} name="ordinary" />
      <Reader url={B} name="lesson" />
    </>
  );
  await waitFor(() => expect(screen.getByTestId('lesson-state')).toHaveTextContent('true'));
  expect(screen.getByTestId('ordinary-state')).toHaveTextContent('false');
  fireEvent.click(screen.getByRole('button', { name: 'lesson reconcile' }));
  await waitFor(() => expect(screen.getByTestId('lesson-state')).toHaveTextContent('false'));
  expect(await interactiveStepStorage.getCompleted(B, SECTION)).not.toContain(STEP);
});

it('keeps preview evidence in memory without writing it into the lesson', async () => {
  const preview = 'block-editor://preview/concurrent';
  render(
    <>
      <Reader url={preview} name="preview" />
      <Reader url={B} name="lesson" />
    </>
  );
  fireEvent.click(screen.getByRole('button', { name: 'preview complete' }));
  await waitFor(() => expect(screen.getByTestId('preview-state')).toHaveTextContent('true'));
  expect(await readStepCompletion(STEP, SECTION, preview)).toBe(true);
  expect(screen.getByTestId('lesson-state')).toHaveTextContent('false');
  expect(await interactiveStepStorage.getCompleted(B, SECTION)).not.toContain(STEP);
  expect(await interactiveStepStorage.getCompleted(preview, SECTION)).not.toContain(STEP);
});
