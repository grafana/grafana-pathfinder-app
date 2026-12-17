import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, expect } from './fixtures';
import { audit, intercept } from './helpers/recommendation-audit/audit';
import { suppressWhatsNewSplashForContext } from './helpers/grafana.helpers';
import type { V1RecommenderResponse } from '../src/types/v1-recommender.types';

const target = process.env.AUDIT_TARGET;
test.describe('Recommendation placement on simulated Cloud', () => {
  test.skip(!process.env.PLACEMENT_RESPONSES, 'Requires local Go fixtures and temporary plugin');
  test.describe.configure({ mode: 'default', timeout: 90000 });
  for (const [index, path] of (process.env.AUDIT_PATHS ?? '').split(',').entries()) {
    for (const order of ['reverse', 'sorted', 'rotate']) {
      const name = 'case-' + index + '-' + order;
      test(name, async ({ context, browser, baseURL }, info) => {
        const { cookies } = await context.storageState();
        const data: V1RecommenderResponse = JSON.parse(
          await readFile(join(process.env.PLACEMENT_RESPONSES!, name + '.json'), 'utf8')
        );
        expect(target).toBeTruthy();
        const matches = data.recommendations.filter((r) => r.manifest?.id === target);
        expect(matches).toHaveLength(1);
        const first = matches[0]!;
        const candidate = {
          ...data,
          recommendations: [first, ...data.recommendations.filter((r) => r !== first)],
        };
        async function snapshot(side: string, sample: V1RecommenderResponse) {
          const fresh = await browser.newContext({
            baseURL,
            storageState: { cookies, origins: [] },
            viewport: { width: 1440, height: 900 },
            locale: 'en-US',
            serviceWorkers: 'block',
          });
          try {
            await suppressWhatsNewSplashForContext(fresh);
            const page = await fresh.newPage();
            await page.routeWebSocket('**/*', (socket) => socket.close());
            await page.addInitScript(
              ({ simulatedPath, sourceTypes }) =>
                Object.defineProperty(window, '__audit', {
                  value: {
                    version: 'Grafana Cloud audit',
                    host: 'audit.invalid',
                    simulatedPath,
                    sourceTypes,
                  },
                }),
              { simulatedPath: path, sourceTypes: process.env.AUDIT_SOURCES!.split(',') }
            );
            const verify = await intercept(page, baseURL!, sample, path, undefined, {
              edition: { platform: 'cloud', source: 'audit.invalid' },
              chart: 'none',
              sourceTypes: process.env.AUDIT_SOURCES!.split(','),
            });
            const result = await audit(page, sample, verify, info.outputPath(side + '.png'), '/dashboards', {
              label: 'Simulated Cloud on OSS · ' + side,
            });
            return { request: verify(), ...result };
          } finally {
            await fresh.close();
          }
        }
        const control = await snapshot('control', data);
        const treatment = await snapshot('move first', candidate);
        expect(control.request).toEqual(treatment.request);
        expect(control.sidebarWidth).toBe(treatment.sidebarWidth);
        const rank = data.recommendations.indexOf(first) + 1;
        const summary = { path, order, rank, control, treatment };
        console.log(name, rank, control.visible, treatment.visible);
        await writeFile(info.outputPath(name + '.json'), JSON.stringify(summary, null, 2));
      });
    }
  }
});
