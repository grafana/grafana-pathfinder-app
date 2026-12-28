import { PROGRESS_EVENT, type ProgressEventDetail } from '../src/global-state/progress-events';
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { testIds } from '../src/constants/testIds';
import { openReaderActionsMenu } from './helpers/reader-menu.helpers';
import { discoverStepsFromDOM } from './e2e-runner/utils/guide-runner/discovery';
import { executeStep } from './e2e-runner/utils/guide-runner/execution';

async function openGuide(page: Page, id: string, blocks: unknown[]) {
  const url = `https://interactive-learning.grafana.net/packages/${id}/content.json`;
  await page.route(url.replace('content.json', 'manifest.json'), (route) =>
    route.fulfill({ json: { id, type: 'guide', repository: 'interactive-tutorials' } })
  );
  await page.route(url, (route) => route.fulfill({ json: { id, title: 'Check setup', blocks } }));
  await page.goto(`/dashboards?doc=${encodeURIComponent(url)}`);
  await expect(page.getByTestId(testIds.docsPanel.container)).toBeVisible({ timeout: 30000 });
}

const message = (content: string) => ({ type: 'markdown', content });
const step = (id: string) => ({
  type: 'interactive',
  id,
  action: 'button',
  reftarget: '#' + id,
  content: id,
  doIt: true,
});

test('the Checks empty state withdraws actions and the entire dependent section', async ({ page }) => {
  const empty = {
    type: 'conditional',
    conditions: ['exists-reftarget'],
    reftarget: "[data-testid='checks empty-state']",
  };
  await openGuide(page, 'conditional-check-list', [
    { ...empty, id: 'notice', whenTrue: [message('Create a check first.')], whenFalse: [message('Select a check.')] },
    {
      type: 'section',
      id: 'details',
      title: 'Edit check labels',
      autoCollapse: false,
      blocks: [{ ...empty, id: 'edit', whenTrue: [], whenFalse: [step('open-check')] }],
    },
  ]);
  const section = page.getByTestId(testIds.interactive.section('section-details'));
  const button = section.getByRole('button', { name: 'Do it', exact: true });
  const notice = page.getByText('Create a check first.', { exact: true });
  for (const isEmpty of [true, false, true, false]) {
    await page.evaluate((empty) => {
      document.getElementById('checks-fixture')?.remove();
      const fixture = document.createElement('div');
      fixture.id = 'checks-fixture';
      if (empty) {
        fixture.dataset.testid = 'checks empty-state';
      } else {
        const check = document.createElement('button');
        check.id = 'open-check';
        check.textContent = 'Check details';
        fixture.append(check);
      }
      document.body.append(fixture);
    }, isEmpty);
    if (isEmpty) {
      await expect(notice).toBeVisible();
      await expect(section).toBeHidden();
      await expect(button).toHaveCount(0);
    } else {
      await expect(notice).toBeHidden();
      await expect(section).toBeVisible();
      await expect(button).toBeVisible();
      await expect(button).toBeEnabled();
    }
  }
});

test('a page-only conditional follows Grafana links and browser history without remounting', async ({ page }) => {
  await openGuide(page, 'conditional-navigation', [
    {
      type: 'conditional',
      id: 'page',
      conditions: ['on-page:/dashboards'],
      whenTrue: [message('Viewing dashboards')],
      whenFalse: [message('Away from dashboards')],
    },
  ]);
  const here = page.getByText('Viewing dashboards', { exact: true });
  const away = page.getByText('Away from dashboards', { exact: true });
  await expect(here).toBeVisible();
  const start = await page.evaluate(() => performance.timeOrigin);
  await page.locator('a[href="/explore"]:visible').first().click({ timeout: 5000 });
  await expect(away).toBeVisible();
  await page.goBack();
  await expect(here).toBeVisible();
  await page.goForward();
  await expect(away).toBeVisible();
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(start);
});

test('all conditions must pass and either independent selector can qualify', async ({ page }) => {
  await openGuide(page, 'conditional-expressions', [
    {
      type: 'conditional',
      id: 'available',
      conditions: ['!exists:#empty-list', 'exists:#check-card || exists:#check-row'],
      whenTrue: [message('Check available')],
      whenFalse: [message('No matching check')],
    },
  ]);
  const available = page.getByText('Check available', { exact: true });
  const absent = page.getByText('No matching check', { exact: true });
  await expect(absent).toBeVisible();
  for (const id of ['check-row', 'empty-list', 'check-card']) {
    await page.evaluate((id) => {
      if (id === 'check-card') {
        document.getElementById('check-row')?.remove();
        document.getElementById('empty-list')?.remove();
      }
      const element = document.createElement('div');
      element.id = id;
      document.body.append(element);
    }, id);
    await expect(id === 'empty-list' ? absent : available).toBeVisible();
  }
  await page.locator('#check-card').evaluate((el) => el.remove());
  await expect(absent).toBeVisible();
});

test('a quoted selector keeps its literal pipes and still supports an alternative', async ({ page }) => {
  await openGuide(page, 'conditional-selector-pipes', [
    {
      type: 'conditional',
      id: 'quoted',
      conditions: ["exists:[data-testid='a || b'] || exists:button:contains(Don't save) || exists:#backup"],
      whenTrue: [message('Found a matching check')],
      whenFalse: [message('Waiting for a matching check')],
    },
  ]);
  const match = page.getByText('Found a matching check', { exact: true });
  const waiting = page.getByText('Waiting for a matching check', { exact: true });
  await expect(waiting).toBeVisible();
  await page.evaluate(() => {
    const target = document.createElement('div');
    target.dataset.testid = 'a || b';
    document.body.append(target);
  });
  await expect(match).toBeVisible();
  await page.getByTestId('a || b').evaluate((element) => element.remove());
  await expect(waiting).toBeVisible();
  await page.evaluate(() => {
    const target = document.createElement('div');
    target.id = 'backup';
    document.body.append(target);
  });
  await expect(match).toBeVisible();
});

test('an omitted conditional target keeps the legacy fallback without satisfying negation', async ({ page }) => {
  const block = {
    type: 'conditional',
    whenTrue: [message('Unexpected match')],
    whenFalse: [message('Choose a target first')],
  };
  await openGuide(page, 'conditional-omitted-target', [
    { ...block, id: 'positive', conditions: ['exists-reftarget'] },
    { ...block, id: 'negative', conditions: ['!exists-reftarget'] },
  ]);
  await expect(page.getByText('Choose a target first', { exact: true })).toBeVisible();
  await expect(page.getByText('Unable to check which instructions apply.')).toBeVisible();
  await expect(page.getByText('Unexpected match', { exact: true })).toHaveCount(0);
});

test('negating an invalid selector does not show either branch', async ({ page }) => {
  const invalid = ['!exists:[', '!exists:body:has([)', '!exists:[:nth-match(1)', '!var-ready:'];
  await openGuide(
    page,
    'conditional-invalid',
    invalid.map((condition, i) => ({
      type: 'conditional',
      id: 'invalid-' + i,
      conditions: [condition],
      whenTrue: [message('No check found')],
      whenFalse: [message('Found a check')],
    }))
  );
  await expect(page.getByText('Unable to check which instructions apply.')).toHaveCount(invalid.length);
  await expect(page.getByText('No check found', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Found a check', { exact: true })).toHaveCount(0);
});

test('a step searches for the full dashboard title including literal pipes', async ({ page }) => {
  const title = 'CPU || is-admin';
  const queries: string[] = [];
  await page.route('**/api/search?*', (route) => {
    const query = new URL(route.request().url()).searchParams.get('query');
    if (!query?.startsWith('CPU')) {
      return route.continue();
    }
    queries.push(query);
    return route.fulfill({ json: query === title ? [{ title }] : [] });
  });
  await openGuide(page, 'conditional-literal', [
    { ...step('view-cpu'), requirements: ['has-dashboard-named:' + title] },
  ]);
  await expect.poll(() => queries.length).toBeGreaterThan(0);
  expect(queries[0]).toBe(title);
  await expect(page.getByTestId(testIds.interactive.doItButton('view-cpu'))).toBeEnabled();
});

test('a started branch survives the loss of its target and reopening until reset', async ({ page }) => {
  await openGuide(page, 'conditional-reopen', [
    {
      type: 'conditional',
      id: 'check',
      conditions: ['exists:#open-check'],
      whenTrue: [step('open-check'), step('open-labels')],
      whenFalse: [message('Choose a check first')],
    },
  ]);
  const choose = page.getByText('Choose a check first', { exact: true });
  await expect(choose).toBeVisible();
  await page.evaluate(() => {
    const target = document.createElement('button');
    target.id = 'open-check';
    target.textContent = 'Open';
    target.style.cssText = 'position:fixed;left:300px;top:300px;z-index:10000';
    target.onclick = () => target.remove();
    document.body.append(target);
  });
  await page.getByTestId(testIds.interactive.doItButton('open-check')).click();
  await expect(page.locator('#open-check')).toHaveCount(0);
  const labels = page.getByTestId(testIds.interactive.step('open-labels'));
  const completed = page.getByTestId(testIds.interactive.stepCompleted('open-check'));
  await expect(completed).toBeVisible();
  await expect(labels).toBeVisible();
  await page.locator('a[href="/explore"]:visible').first().click();
  await expect(page).toHaveURL(/\/explore/);
  await expect(completed).toBeVisible();
  await expect(labels).toBeVisible();
  await page.reload();
  await expect(completed).toBeVisible({ timeout: 15000 });
  await expect(labels).toBeVisible();
  await openReaderActionsMenu(page, page.getByTestId(testIds.docsPanel.resetGuideButton));
  await page.getByTestId(testIds.docsPanel.resetGuideButton).click();
  await expect(choose).toBeVisible();
  await expect(labels).toHaveCount(0);
});

for (const scenario of ['withdrawn', 'optional', 'required'] as const) {
  test(`guide runner reports the ${scenario} step with an unmet requirement`, async ({ page }) => {
    const blocked = {
      ...step('missing-control'),
      requirements: ['exists:#missing-control'],
      skippable: scenario === 'optional',
    };
    await openGuide(page, 'conditional-runner-' + scenario, [
      {
        type: 'conditional',
        id: 'check',
        conditions: ['!exists:#withdraw'],
        whenTrue: [blocked],
        whenFalse: [message('No check to edit')],
      },
    ]);
    const root = page.getByTestId(testIds.interactive.step('missing-control'));
    await expect(root).toBeVisible();
    const { steps } = await discoverStepsFromDOM(page);
    expect(steps).toHaveLength(1);
    expect(steps[0]!.skippable).toBe(scenario === 'optional');
    const execution = executeStep(page, steps[0]!, { timeout: 5000 });
    if (scenario === 'withdrawn') {
      await page.evaluate(() => {
        const element = document.createElement('div');
        element.id = 'withdraw';
        document.body.append(element);
      });
      await expect(root).toHaveCount(0);
    }
    const result = await execution;
    if (scenario === 'required') {
      expect(result.status).toBe('failed');
      expect(result.error).toMatch(/Requirements not met/);
    } else {
      expect(result.status, result.error).toBe(scenario === 'optional' ? 'skipped' : 'passed');
    }
  });
}

test('native selector misses and disabled commands keep the false branch', async ({ page }) => {
  const selector = 'exists:body:not(:has(#native-match))';
  const branch = (id: string, condition: string) => ({
    type: 'conditional',
    id,
    conditions: [condition],
    whenTrue: [message(id + ' matched')],
    whenFalse: [message(id + ' missed')],
  });
  await openGuide(page, 'conditional-native-miss', [
    branch('positive', selector),
    branch('negative', '!' + selector),
    branch('command', 'coda-exit-zero:echo hello'),
    branch('path', 'on-page:dashboards'),
  ]);
  await expect(page.getByText('positive matched', { exact: true })).toBeVisible();
  await expect(page.getByText('command missed', { exact: true })).toBeVisible();
  await expect(page.getByText('path matched', { exact: true })).toBeVisible();
  await page.evaluate(() => {
    const target = document.createElement('div');
    target.id = 'native-match';
    document.body.append(target);
  });
  await expect(page.getByText('positive missed', { exact: true })).toBeVisible();
  await expect(page.getByText('negative matched', { exact: true })).toBeVisible();
});

test('changing a choice after Fill keeps Save required until completion', async ({ page }) => {
  const variable = 'signals' + Date.now();
  await openGuide(page, 'conditional-started-choice', [
    {
      type: 'input',
      id: 'signals',
      inputType: 'checkbox-group',
      required: true,
      variableName: variable,
      prompt: 'Select signals',
      choices: [
        { id: 'metrics', text: 'Metrics' },
        { id: 'logs', text: 'Logs' },
      ],
    },
    {
      type: 'conditional',
      id: 'signal-work',
      conditions: [`var-${variable}:includes:metrics`],
      whenTrue: [step('signal-fill'), step('signal-save')],
      whenFalse: [],
    },
  ]);
  await page.evaluate(() => {
    for (const [index, id] of ['signal-fill', 'signal-save'].entries()) {
      const target = document.createElement('button');
      target.id = id;
      target.textContent = id;
      target.style.cssText = `position:fixed;left:300px;top:${300 + index * 60}px;z-index:10000`;
      document.body.append(target);
    }
  });
  const group = page.getByRole('group', { name: 'Select signals' });
  const metrics = group.getByText('Metrics', { exact: true });
  const progress: number[] = [];
  await page.exposeFunction('recordGuideProgress', (percentage: number) => progress.push(percentage));
  await page.evaluate((eventName) => {
    const target = window as Window & { recordGuideProgress: (percentage: number) => Promise<number> };
    window.addEventListener(eventName, (event) => {
      const detail = (event as CustomEvent<ProgressEventDetail>).detail;
      if (detail.kind === 'guide' && detail.contentKey.includes('conditional-started-choice')) {
        void target.recordGuideProgress(detail.percentage);
      }
    });
  }, PROGRESS_EVENT);
  const save = page.getByTestId(testIds.interactive.doItButton('signal-save'));
  await metrics.click();
  await page.getByTestId(testIds.interactive.doItButton('signal-fill')).click();
  await expect(page.getByTestId(testIds.interactive.stepCompleted('signal-fill'))).toBeVisible();
  await group.getByText('Logs', { exact: true }).click();
  await metrics.click();
  await expect(group.getByRole('checkbox', { name: 'Metrics' })).not.toBeChecked();
  await expect(save).toBeEnabled();
  await expect.poll(() => progress.at(-1)).toBe(99);
  expect(progress).not.toContain(100);
  await save.click();
  await expect.poll(() => progress.at(-1)).toBe(100);
  await openReaderActionsMenu(page, page.getByTestId(testIds.docsPanel.resetGuideButton));
  await page.getByTestId(testIds.docsPanel.resetGuideButton).click();
  await expect(save).toHaveCount(0);
});
