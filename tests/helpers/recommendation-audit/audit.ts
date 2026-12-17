import type { Page } from '@playwright/test';
import { expect } from '../../fixtures';
import { waitForGrafanaReady } from '../grafana.helpers';
import { testIds } from '../../../src/constants/testIds';
import { measure } from './measure';
import type { V1RecommenderResponse } from '../../../src/types/v1-recommender.types';

export type AuditPath = string;
export type Edition = { platform: 'oss'; source: 'oss-source' } | { platform: 'cloud'; source: 'audit.invalid' };
export type Task = Edition & {
  path: AuditPath;
  datasources: string[];
  tags: string[];
};
export type Chart = 'xychart' | 'stat' | 'none';
export type Scenario = { edition: Edition; chart: Chart; sourceTypes?: string[] };

export function taskData(body: Record<string, unknown>, path: AuditPath, scenario?: Scenario): Task | undefined {
  const { platform, source, datasources, tags } = body;
  const edition = scenario?.edition ?? ({ platform: 'oss', source: 'oss-source' } as const);
  const chart = scenario?.chart ?? 'none';
  if (scenario?.sourceTypes) {
    const expectedTags = path.startsWith('/a/') ? ['app:view'] : path === '/dashboards' ? ['dashboard:view'] : [];
    if (
      body.path !== path ||
      platform !== 'cloud' ||
      source !== 'audit.invalid' ||
      !Array.isArray(datasources) ||
      JSON.stringify([...datasources].sort()) !== JSON.stringify([...scenario.sourceTypes].sort()) ||
      JSON.stringify(tags) !== JSON.stringify(expectedTags)
    ) {
      return undefined;
    }
    return {
      path,
      platform,
      source,
      datasources: [...datasources].sort(),
      tags: expectedTags,
    };
  }
  if (
    body.path !== path ||
    platform !== edition.platform ||
    source !== edition.source ||
    !Array.isArray(datasources) ||
    !datasources.every((ds) => ['prometheus', 'loki', 'grafana', 'grafana-testdata-datasource'].includes(ds)) ||
    !Array.isArray(tags) ||
    !tags.every(
      (tag) =>
        path === '/dashboards' && (tag === 'dashboard:view' || (chart !== 'none' && tag === 'panel-type:' + chart))
    ) ||
    (scenario && (!tags.includes('dashboard:view') || (chart !== 'none' && !tags.includes('panel-type:' + chart))))
  ) {
    return undefined;
  }
  return {
    path,
    ...edition,
    datasources: [...datasources].sort(),
    tags: [...tags].sort(),
  };
}

export function compare(before: string[], after: string[]) {
  const left = before.filter((id) => !after.includes(id));
  const entered = after.filter((id) => !before.includes(id));
  const emptyPositions = Math.max(0, before.length - after.length);
  const orderOnly = !left.length && !entered.length && before.some((id, i) => after[i] !== id);
  return { left, entered, emptyPositions, orderOnly };
}

export function identify(cards: Awaited<ReturnType<typeof measure>>, sample: V1RecommenderResponse) {
  const guides = [...(sample.featured ?? []), ...sample.recommendations];
  return cards.map(({ title, section, status, destination }) => {
    const matches = guides.filter(
      (g) => g.title === title && (!destination || (g.contentUrl ?? g.url) === destination)
    );
    if (!matches.length) {
      throw new Error('Unexpected guide or fallback');
    }
    if (matches.length !== 1) {
      throw new Error('Uncertain destination for duplicate title');
    }
    const guide = matches[0]!;
    const id =
      guide.manifest?.id ?? (guide.type === 'interactive' ? new URL(guide.url!).pathname.split('/').pop() : guide.url);
    if (!id) {
      throw new Error('Uncertain destination for guide');
    }
    return { id, section, status };
  });
}

export async function intercept(
  page: Page,
  baseURL: string,
  sample: V1RecommenderResponse,
  path: AuditPath = '/dashboards',
  expected?: Task,
  scenario?: Scenario
) {
  let task = expected;
  const origin = new URL(baseURL);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)) {
    throw new Error('Local Grafana required');
  }
  let responses = 0;
  let unexpected = false;
  await page.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === '/api/v1/recommend') {
      const body = request.method() === 'POST' && request.postDataJSON();
      const projected = body && taskData(body, path, scenario);
      if (
        url.href !== 'https://recommender.grafana.com/api/v1/recommend' ||
        !projected ||
        (task && JSON.stringify(projected) !== JSON.stringify(task))
      ) {
        unexpected = true;
        return route.abort();
      }
      task = projected;
      await route.fulfill({ json: sample });
      responses++;
      return;
    }
    if (
      url.origin !== origin.origin ||
      url.pathname.startsWith('/api/frontend-metrics') ||
      url.pathname.startsWith('/api/live/push/')
    ) {
      return route.abort();
    }
    if (url.pathname === '/api/plugins/grafana-pathfinder-app/settings') {
      const response = await route.fetch({ maxRedirects: 0 });
      const data = await response.json();
      return route.fulfill({
        response,
        json: {
          ...data,
          jsonData: { ...data.jsonData, acceptedTermsAndConditions: true },
        },
      });
    }
    return route.fallback();
  });
  return () => {
    if (unexpected) {
      throw new Error('Unexpected recommendation request');
    }
    if (!responses || !task) {
      throw new Error('Missing OSS sample response');
    }
    return task;
  };
}

export async function audit(
  page: Page,
  sample: V1RecommenderResponse,
  verifyResponse: () => Task,
  screenshot?: string,
  path: AuditPath = '/dashboards',
  options?: {
    label?: string;
    chart?: Chart;
    localGuides?: V1RecommenderResponse['recommendations'];
  }
) {
  await page.goto(options?.chart && options.chart !== 'none' ? path + '?firstPanel=true' : path);
  await waitForGrafanaReady(page);
  expect(new URL(page.url()).pathname).toBe(path);
  const build = await page.evaluate(() => window.grafanaBootData.settings.buildInfo);
  expect(build.edition).toBe('Open Source');
  expect(await page.evaluate(() => navigator.language)).toBe('en-US');
  await page.locator('button[aria-label="Help"]').click();
  const hub = page.getByTestId(testIds.sidebarHub.container);
  await expect(hub).toBeVisible();
  await expect(page.getByTestId(testIds.sidebarHub.loading)).toHaveCount(0);
  if (await page.getByTestId(testIds.contextPanel.errorAlert).isVisible()) {
    throw new Error('Recommendation error or fallback');
  }
  await page.mouse.move(0, 0);
  await expect(page.getByTestId(testIds.sidebarHub.moreList)).toBeVisible();
  verifyResponse();
  if (sample.featured?.length) {
    await expect(hub.getByText(sample.featured[0]!.title, { exact: true })).toBeVisible();
  } else {
    await expect(page.getByTestId(testIds.sidebarHub.featured)).toBeVisible();
  }
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  let previous = await measure(page);
  await expect
    .poll(async () => {
      await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
      const next = await measure(page);
      const stable = JSON.stringify(previous) === JSON.stringify(next);
      previous = next;
      return stable;
    })
    .toBe(true);
  const cards = identify(
    previous,
    options?.localGuides
      ? {
          ...sample,
          recommendations: [...sample.recommendations, ...options.localGuides],
        }
      : sample
  );
  const panel = await page.getByTestId(testIds.docsPanel.container).boundingBox();
  if (!panel) {
    throw new Error('Missing sidebar');
  }
  if (screenshot) {
    const greeting = hub.getByRole('banner').getByRole('heading');
    if (options?.label) {
      await greeting.evaluate((el, label) => {
        const box = el.getBoundingClientRect();
        const badge = document.createElement('div');
        badge.textContent = label;
        Object.assign(badge.style, {
          position: 'fixed',
          top: box.top + 'px',
          left: box.left + 'px',
          width: box.width + 'px',
          height: box.height + 'px',
          background: '#24334a',
          color: 'white',
          font: 'bold 13px/24px sans-serif',
          textAlign: 'center',
          zIndex: '2147483647',
        });
        document.body.append(badge);
      }, options.label);
    }
    await page.screenshot({
      path: screenshot,
      clip: panel,
      mask: options?.label ? [] : [greeting],
      maskColor: '#333333',
    });
    expect(await measure(page)).toEqual(previous);
  }
  await expect(page.getByTestId(testIds.sidebarHub.loading)).toHaveCount(0);
  await expect(page.getByTestId(testIds.contextPanel.errorAlert)).toHaveCount(0);
  verifyResponse();
  return {
    grafana: build.version,
    sidebarWidth: panel.width,
    cards,
    visible: cards.filter((c) => c.status === 'visible').map((c) => c.id),
  };
}
