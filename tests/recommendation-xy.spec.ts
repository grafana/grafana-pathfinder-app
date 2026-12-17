import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, expect } from './fixtures';
import {
  audit,
  compare,
  intercept,
  taskData,
  type Edition,
  type Scenario,
  type Task,
} from './helpers/recommendation-audit/audit';
import { preparePair, explainPair } from './helpers/recommendation-audit/pair';
import { suppressWhatsNewSplashForContext } from './helpers/grafana.helpers';
import { baseline } from './helpers/recommendation-audit/samples';
import type { V1RecommenderResponse } from '../src/types/v1-recommender.types';

const oss: Edition = { platform: 'oss', source: 'oss-source' };
const cloud: Edition = { platform: 'cloud', source: 'audit.invalid' };
const xy = {
  oss: 'https://grafana.com/docs/grafana/latest/visualizations/panels-visualizations/visualizations/xy-chart/',
  cloud: 'https://grafana.com/docs/grafana-cloud/visualizations/panels-visualizations/visualizations/xy-chart/',
};
const probe = { featured: baseline.featured, recommendations: [] };
const localGuides = [
  { type: 'interactive', title: 'Welcome to Grafana', url: 'bundled:welcome-to-grafana' },
  { type: 'interactive', title: 'Welcome to Grafana Cloud', url: 'bundled:welcome-to-grafana-cloud' },
];
const chartLabels = { none: 'No chart', xychart: 'XY chart', stat: 'Stat' };
const viewport = { width: 1440, height: 900 };

test('requires the exact chart, source and edition before replay', () => {
  const body = { ...cloud, path: '/dashboards', datasources: [], tags: ['dashboard:view', 'panel-type:xychart'] };
  const scenario: Scenario = { edition: cloud, chart: 'xychart' };
  expect(taskData(body, '/dashboards', scenario)).toEqual(body);
  for (const change of [
    { source: 'oss-source' },
    { platform: 'oss' },
    { tags: ['dashboard:view'] },
    { tags: ['dashboard:view', 'panel-type:stat'] },
  ]) {
    expect(taskData({ ...body, ...change }, '/dashboards', scenario)).toBeUndefined();
  }
  expect(taskData(body, '/dashboards', { edition: cloud, chart: 'none' })).toBeUndefined();
});

test.describe('local XY audit', () => {
  test.skip(process.env.AUDIT_XY !== '1', 'Requires the instrumented local OSS plugin copy');
  test.describe.configure({ mode: 'default', timeout: 180000, retries: 0 });
  for (const edition of [oss, cloud]) {
    for (const chart of ['none', 'xychart', 'stat'] as const) {
      const name = edition.platform + '-' + chart;
      test(name, async ({ browser, baseURL, context }, info) => {
        const { cookies } = await context.storageState();
        const label = edition.platform === 'oss' ? 'OSS' : 'Simulated Cloud on OSS';
        const scenario = { edition, chart };
        async function capture(
          inputs: Scenario,
          data: V1RecommenderResponse,
          expected?: Task,
          screenshot?: string,
          side?: string
        ) {
          const session = await browser.newContext({
            baseURL,
            storageState: { cookies, origins: [] },
            viewport,
            locale: 'en-US',
            serviceWorkers: 'block',
          });
          try {
            await suppressWhatsNewSplashForContext(session);
            const page = await session.newPage();
            await page.routeWebSocket('**/*', (socket) => socket.close());
            const control = data === probe;
            const settings = {
              ...(inputs.edition.platform === 'cloud' ? { version: 'Grafana Cloud audit', host: 'audit.invalid' } : {}),
              ...(inputs.chart === 'none' ? {} : { chart: inputs.chart }),
              control,
            };
            await page.addInitScript(
              (settings) => Object.defineProperty(window, '__audit', { value: settings }),
              settings
            );
            const verify = await intercept(page, baseURL!, data, '/dashboards', expected, inputs);
            const snapshot = await audit(page, data, verify, screenshot, '/dashboards', {
              chart: inputs.chart,
              localGuides: control ? localGuides : undefined,
              label: screenshot ? [label, chartLabels[chart], side].join(' · ') : undefined,
            });
            if (control) {
              expect(snapshot.visible).toEqual([
                'overview',
                inputs.edition.platform === 'oss' ? 'welcome-to-grafana' : 'welcome-to-grafana-cloud',
              ]);
            }
            return { task: verify(), snapshot };
          } finally {
            await session.close();
          }
        }
        const control = await capture(scenario, probe);
        const orders = [];
        for (const order of ['sorted', 'reverse', 'rotate']) {
          const output = info.outputPath(order);
          await mkdir(output, { recursive: true });
          const pair = await preparePair(control.task, order, output, 'cloud-xy');
          const before = (await capture(scenario, pair.before, control.task, join(output, 'before.png'), 'before'))
            .snapshot;
          const after = (await capture(scenario, pair.after, control.task, join(output, 'after.png'), 'after'))
            .snapshot;
          expect(before.sidebarWidth).toBe(after.sidebarWidth);
          const evidence = await explainPair(output, before.visible, after.visible, Object.values(xy));
          const target = evidence.find((e) => e.id === xy[edition.platform])!;
          const cloudXY = evidence.find((e) => e.id === xy.cloud)!;
          expect(cloudXY.after.rules[0]?.score).toBe(edition.platform === 'cloud' && chart === 'xychart' ? 1 : 0);
          const ossXY = evidence.find((e) => e.id === xy.oss)!;
          expect(ossXY.after.rules[0]?.score).toBe(ossXY.before.rules[0]?.score);
          expect(ossXY.after.rules[0]?.conditions).toEqual(ossXY.before.rules[0]?.conditions);
          if (chart === 'xychart' && target.before.position !== null) {
            expect(target.after.position).not.toBeNull();
          }
          const result = compare(before.visible, after.visible);
          expect(before.cards.every((c) => c.status === 'visible')).toBe(true);
          expect(after.cards.every((c) => c.status === 'visible')).toBe(true);
          orders.push({ order, before, after, result, evidence });
        }
        const restored =
          edition.platform === 'cloud' ? await capture({ edition: oss, chart: 'none' }, probe) : undefined;
        const unstable = new Set(orders.map((o) => JSON.stringify(o.result))).size > 1;
        await writeFile(
          info.outputPath(name + '.json'),
          JSON.stringify(
            {
              name,
              label,
              viewport,
              chromium: browser.version(),
              actualPage: '/dashboards',
              simulatedChart: chart === 'none' ? null : chart,
              control,
              restored,
              unstable,
              orders,
            },
            null,
            2
          )
        );
      });
    }
  }
});
