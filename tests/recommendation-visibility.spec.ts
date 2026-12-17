import { writeFile } from 'node:fs/promises';
import { test, expect } from './fixtures';
import { audit, compare, intercept, identify } from './helpers/recommendation-audit/audit';
import {
  ambiguous,
  baseline,
  replacement,
  hiddenChange,
  reordered,
  vacancy,
} from './helpers/recommendation-audit/samples';
import { suppressWhatsNewSplashForContext } from './helpers/grafana.helpers';
import { measure } from './helpers/recommendation-audit/measure';
import { testIds } from '../src/constants/testIds';
import { version as pathfinder } from '../package.json';
import { version as playwright } from '@playwright/test/package.json';

test.skip(process.env.AUDIT_LOCAL !== '1', 'Only run on local Grafana OSS');
const viewport = { width: 1440, height: 900 };
const unchanged = { left: [], entered: [], emptyPositions: 0, orderOnly: false };
const cases = [
  { name: 'replacement', sample: replacement, expected: { ...unchanged, left: ['filters'], entered: ['labels'] } },
  ...[1, 2, 3].map((n) => ({ name: 'identical ' + n, sample: baseline, expected: unchanged })),
  { name: 'hidden changes', sample: hiddenChange, expected: unchanged },
  { name: 'order only', sample: reordered, expected: { ...unchanged, orderOnly: true } },
  { name: 'empty position', sample: vacancy, expected: { ...unchanged, left: ['filters'], emptyPositions: 1 } },
];
test.use({ viewport, locale: 'en-US', serviceWorkers: 'block' });
test.describe.configure({ mode: 'default' });
for (const { name, sample, expected } of cases) {
  test(name, async ({ browser, baseURL, context }, info) => {
    const { cookies } = await context.storageState();
    async function capture(data: typeof baseline, side: string) {
      const fresh = await browser.newContext({
        baseURL,
        storageState: { cookies, origins: [] },
        viewport,
        locale: 'en-US',
        serviceWorkers: 'block',
      });
      try {
        await suppressWhatsNewSplashForContext(fresh);
        const page = await fresh.newPage();
        const verify = await intercept(page, baseURL!, data);
        return await audit(page, data, verify, name === 'replacement' ? info.outputPath(side + '.png') : undefined);
      } finally {
        await fresh.close();
      }
    }
    const before = await capture(baseline, 'before');
    expect(before.visible, JSON.stringify(before)).toEqual(['overview', 'create', 'panels', 'filters']);
    const after = await capture(sample, 'after');
    expect(after.sidebarWidth).toBe(before.sidebarWidth);
    if (name === 'replacement') {
      expect(after.visible).toEqual(['overview', 'create', 'panels', 'labels']);
    }
    if (name === 'order only') {
      expect(after.visible).toEqual(['overview', 'panels', 'create', 'filters']);
    }
    const result = compare(before.visible, after.visible);
    expect(result, JSON.stringify(after)).toEqual(expected);
    await writeFile(
      info.outputPath('audit.json'),
      JSON.stringify(
        {
          name,
          sampleData: true,
          edition: 'OSS',
          page: '/dashboards',
          viewport,
          locale: 'en-US',
          pathfinder,
          playwright,
          chromium: browser.version(),
          before,
          after,
          result,
        },
        null,
        2
      )
    );
  });
}

test('rejects a failed service response even when fallback guides render', async ({ page, baseURL }) => {
  const verify = await intercept(page, baseURL!, baseline);
  await page.route('**/api/v1/recommend', (route) => route.fulfill({ status: 503, json: {} }));
  await expect(audit(page, baseline, verify)).rejects.toThrow(
    /Recommendation error or fallback|Missing OSS sample response/
  );
  await expect(page.getByTestId(testIds.sidebarHub.featured)).toBeVisible();
  expect(verify).toThrow('Missing OSS sample response');
});

test('rejects ambiguous titles, clipping, disabled actions and overlays', async ({ page, baseURL }) => {
  const verify = await intercept(page, baseURL!, baseline);
  await audit(page, baseline, verify);
  const cards = await measure(page);
  expect(() =>
    identify(
      cards.map((card) => ({ ...card, destination: undefined })),
      ambiguous
    )
  ).toThrow('Uncertain destination');
  expect(() => identify(cards, vacancy)).toThrow('Unexpected guide');
  const ids = testIds.sidebarHub;
  await page.getByTestId(ids.featuredAction).evaluate((el) => el.setAttribute('disabled', ''));
  await page.getByTestId(ids.row(0)).evaluate((el) => {
    const title = el.querySelector('button[aria-label], [role="button"][aria-label]')!;
    const box = title.getBoundingClientRect();
    el.style.overflow = 'hidden';
    el.style.maxHeight = box.top + box.height / 2 - el.getBoundingClientRect().top + 'px';
  });
  await page.getByTestId(ids.row(1)).evaluate((el) => {
    const box = el.getBoundingClientRect();
    const cover = document.createElement('div');
    Object.assign(cover.style, {
      position: 'fixed',
      inset: 'auto',
      left: box.left + 'px',
      top: box.top + 'px',
      width: box.width + 'px',
      height: box.height + 'px',
      zIndex: '999999',
      background: 'black',
    });
    document.body.append(cover);
  });
  expect((await measure(page)).map((c) => c.status)).toEqual(['disabled', 'partial', 'hidden', 'visible']);
});

test('rejects an unexpected request even after a valid response', async ({ page, baseURL }) => {
  const verify = await intercept(page, baseURL!, baseline);
  await audit(page, baseline, verify);
  await page.evaluate(async () => {
    await fetch('/api/v1/recommend', {
      method: 'POST',
      body: JSON.stringify({ path: '/wrong', platform: 'oss', source: 'wrong' }),
    }).catch(() => undefined);
  });
  expect(verify).toThrow('Unexpected recommendation request');
});
