import { expect, test, type Page } from '@playwright/test';

import { testIds } from '../../src/constants/testIds';
import { discoverStepsFromDOM } from './utils/guide-runner/discovery';
import { executeAllSteps, executeStep, summarizeResults } from './utils/guide-runner/execution';

test.use({ storageState: { cookies: [], origins: [] } });

const fallback = 'fallback';
const next = 'run-judge';
const ids = {
  fallback: testIds.interactive.step(fallback),
  run: testIds.interactive.doItButton(fallback),
  error: testIds.interactive.errorMessage(fallback),
  requirement: testIds.interactive.requirementCheck(fallback),
  skip: testIds.interactive.requirementSkipButton(fallback),
  next: testIds.interactive.step(next),
  nextRun: testIds.interactive.doItButton(next),
};

type FixtureOptions = {
  outcome: 'unmet-block' | 'unmet-entry' | 'passed' | 'later-failure';
  skippable?: boolean;
  renderSkip?: boolean;
};

async function loadFixture(page: Page, { outcome, skippable = true, renderSkip = true }: FixtureOptions) {
  await page.setContent(`
    <div data-test-step-kind="multistep" data-test-step-id="${fallback}" data-test-step-state="idle"
         data-targetaction="multistep" data-test-skippable="${skippable}" data-testid="${ids.fallback}">
      <button data-testid="${ids.run}">Run steps</button>
    </div>
    <div data-test-step-kind="plain" data-test-step-id="${next}" data-test-step-state="idle"
         data-targetaction="button" data-testid="${ids.next}">
      <button disabled data-testid="${ids.nextRun}">Do it</button>
    </div>
  `);
  await page.evaluate(
    ({ ids, outcome, skippable, renderSkip }) => {
      const get = <T extends HTMLElement>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`)!;
      const root = get(ids.fallback);
      const run = get(ids.run);
      if (outcome === 'unmet-block') {
        run.remove();
        root.dataset.testStepState = 'requirements-unmet';
        const explanation = document.createElement('div');
        explanation.dataset.testid = ids.requirement;
        explanation.textContent = 'Open the dashboard first';
        root.append(explanation);
        return;
      }
      const nextRun = get<HTMLButtonElement>(ids.nextRun);
      const complete = () => {
        root.dataset.testStepState = 'completed';
        nextRun.disabled = false;
      };
      run.onclick = () => {
        run.remove();
        if (outcome === 'passed') {
          complete();
          return;
        }
        root.dataset.testStepState = 'error';
        const error = document.createElement('div');
        error.dataset.testid = ids.error;
        if (outcome === 'unmet-entry') {
          error.dataset.testErrorReason = 'entry-requirements-unmet';
          error.textContent = 'Step 1 requirements not met: Cancel target absent';
        } else {
          error.textContent = 'Step 2 requirements not met: Add target absent';
        }
        root.append(error);
        if (skippable && renderSkip) {
          const skip = document.createElement('button');
          skip.dataset.testid = ids.skip;
          skip.textContent = 'Skip this step';
          skip.onclick = () => {
            error.remove();
            skip.remove();
            complete();
          };
          root.append(skip);
        }
      };
      nextRun.onclick = () => {
        get(ids.next).dataset.testStepState = 'completed';
      };
    },
    { ids, outcome, skippable, renderSkip }
  );
  return (await discoverStepsFromDOM(page)).steps;
}

const sessionValidator = async () => ({ valid: true });

for (const [outcome, status, label] of [
  ['unmet-entry', 'skipped', 'skips an unavailable fallback'],
  ['passed', 'passed', 'runs an available fallback'],
] as const) {
  test(`${label} and reaches the next step`, async ({ page }) => {
    const steps = await loadFixture(page, { outcome });
    expect(steps[0]).toMatchObject({ skippable: true });

    const { results } = await executeAllSteps(page, steps, { sessionValidator });

    expect(results).toMatchObject([
      { stepId: fallback, status, ...(status === 'skipped' ? { skipReason: 'requirements_unmet' } : {}) },
      { stepId: next, status: 'passed' },
    ]);
    expect(summarizeResults(results).success).toBe(true);
  });
}

test('fails a mandatory multistep with an unmet entry requirement', async ({ page }) => {
  const steps = await loadFixture(page, { outcome: 'unmet-entry', skippable: false });
  const { results } = await executeAllSteps(page, steps, { sessionValidator });

  expect(results).toMatchObject([
    { stepId: fallback, status: 'failed', skippable: false, error: expect.stringContaining('Cancel target absent') },
    { stepId: next, status: 'not_reached' },
  ]);
});

test('does not skip a skippable multistep with unmet requirements after the first action', async ({ page }) => {
  const [step] = await loadFixture(page, { outcome: 'later-failure' });
  const result = await executeStep(page, step!, {});

  expect(result).toMatchObject({
    status: 'failed',
    skippable: true,
    error: expect.stringContaining('Add target absent'),
  });
  await expect(page.getByTestId(ids.skip)).toBeVisible();
});

test('reports unmet block requirements when the multistep has no Skip control', async ({ page }) => {
  const [step] = await loadFixture(page, { outcome: 'unmet-block' });
  const result = await executeStep(page, step!, {});

  expect(result).toMatchObject({
    status: 'failed',
    skippable: true,
    error: 'Requirements not met: Open the dashboard first',
  });
});

test('does not report a skip when an optional multistep has no Run control', async ({ page }) => {
  const [step] = await loadFixture(page, { outcome: 'unmet-entry' });
  await page.getByTestId(ids.run).evaluate((button) => button.remove());

  const result = await executeStep(page, step!, {});

  expect(result).toMatchObject({
    status: 'failed',
    skippable: true,
    error: expect.stringContaining('No executable Do it or Show me control'),
  });
});

test('does not report a skip when the runner cannot sync it', async ({ page }) => {
  const [step] = await loadFixture(page, { outcome: 'unmet-entry', renderSkip: false });
  const result = await executeStep(page, step!, {});

  expect(result).toMatchObject({
    status: 'failed',
    skippable: true,
    error: expect.stringContaining('Skip sync failed'),
  });
});
