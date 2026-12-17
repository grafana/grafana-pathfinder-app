import { version as playwright } from '@playwright/test/package.json';
import { version as pathfinder } from '../package.json';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from './fixtures';
import { audit, compare, intercept, taskData, type Task } from './helpers/recommendation-audit/audit';
import { baseline } from './helpers/recommendation-audit/samples';
import { explainPair, preparePair } from './helpers/recommendation-audit/pair';
import { suppressWhatsNewSplashForContext } from './helpers/grafana.helpers';
import type { V1RecommenderResponse } from '../src/types/v1-recommender.types';

test('projects only public task fields and rejects private contexts', () => {
  const task = {
    path: '/dashboards',
    platform: 'oss',
    source: 'oss-source',
    datasources: [],
    tags: ['dashboard:view'],
  };
  expect(
    taskData(
      { ...task, user_id: 'secret', user_email: 'secret', completions: ['secret'], user_role: 'Admin' },
      '/dashboards'
    )
  ).toEqual(task);
  for (const change of [
    { path: '/d/private' },
    { source: 'private' },
    { platform: 'cloud' },
    { datasources: ['custom'] },
    { tags: ['dashboard-tag:private'] },
  ]) {
    expect(taskData({ ...task, ...change }, '/dashboards')).toBeUndefined();
  }
});

test('compare local v1 rule effects on Dashboards and Playlists', async ({ browser, baseURL, context }, info) => {
  test.skip(process.env.AUDIT_LOCAL !== '1', 'Requires the local recommender checkout and saved catalog');
  expect(process.env.AUDIT_RECOMMENDER).toBeTruthy();
  expect(process.env.AUDIT_CATALOG).toBeTruthy();
  test.setTimeout(300000);
  const { cookies } = await context.storageState();
  const viewport = { width: 1440, height: 900 };
  const comparisons = [];
  for (const path of ['/dashboards', '/playlists'] as const) {
    async function capture(data: V1RecommenderResponse, expected?: Task, screenshot?: string) {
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
        const verify = await intercept(page, baseURL!, data, path, expected);
        const snapshot = await audit(page, data, verify, screenshot, path);
        return { task: verify(), snapshot };
      } finally {
        await fresh.close();
      }
    }
    const { task } = await capture(baseline);
    const orders = [];
    for (const order of ['sorted', 'reverse', 'rotate']) {
      const output = info.outputPath(path.slice(1), order);
      await mkdir(output, { recursive: true });
      const pair = await preparePair(task, order, output);
      const before = (await capture(pair.before, task, join(output, 'before.png'))).snapshot;
      const after = (await capture(pair.after, task, join(output, 'after.png'))).snapshot;
      expect(before.sidebarWidth).toBe(after.sidebarWidth);
      const result = compare(before.visible, after.visible);
      const evidence = await explainPair(output, before.visible, after.visible);
      const target = evidence.find((item) => item.title === 'Manage playlists');
      expect(target?.after.position).toBeTruthy();
      if (path === '/playlists') {
        expect(before.visible).toContain('dashboard-playlists-guide');
        expect(after.visible).toEqual(before.visible);
      } else {
        expect(target?.before.position).toBeNull();
        expect(result.entered).toContain(target?.id);
      }
      orders.push({ order, before, after, result, evidence });
    }
    const changes = new Set(orders.map(({ result }) => JSON.stringify(result)));
    comparisons.push({ task, orders, orderSensitive: changes.size > 1 });
  }
  await writeFile(
    info.outputPath('comparisons.json'),
    JSON.stringify(
      {
        change: 'Extend Manage playlists from /playlists to include /dashboards in memory',
        rule: 'dashboards-oss.json#/rules/3',
        viewport,
        locale: 'en-US',
        pathfinder,
        playwright,
        chromium: browser.version(),
        comparisons,
      },
      null,
      2
    )
  );
});
