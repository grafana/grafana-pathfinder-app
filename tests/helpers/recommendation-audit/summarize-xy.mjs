import { deepStrictEqual, equal, ok } from 'node:assert/strict';
import { globSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';

const root = process.argv[2] ?? 'test-results';
const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
const summaries = [];
const totals = [];
for (const edition of ['oss', 'cloud']) {
  const counts = {
    edition,
    completed: 0,
    failed: 0,
    pending: 0,
    unstable: 0,
    pendingReviews: 0,
    consistentReplacements: 0,
    betterReplacements: 0,
  };
  for (const chart of ['none', 'xychart', 'stat']) {
    const name = edition + '-' + chart;
    const files = globSync(join(root, '*', name + '.json'));
    if (!files.length) {
      if (globSync(join(root, '*' + name + '-*', 'error-context.md')).length) {
        counts.failed++;
      } else {
        counts.pending++;
      }
      continue;
    }
    equal(files.length, 1);
    const file = files[0];
    const c = read(file);
    equal(c.name, name);
    deepStrictEqual(
      c.orders.map((o) => o.order),
      ['sorted', 'reverse', 'rotate']
    );
    const variants = new Map();
    const orders = c.orders.map((o) => {
      const dir = join(dirname(file), o.order);
      const [a, b] = ['before', 'after'].map((side) => read(join(dir, side + '-reasons.json')));
      equal(a.limit, b.limit);
      equal(a.time, b.time);
      deepStrictEqual(a.healthExclusions, b.healthExclusions);
      deepStrictEqual(
        a.inputOrder.map((r) => r.origin),
        b.inputOrder.map((r) => r.origin)
      );
      const changed = b.inputOrder.filter(
        (r, i) => JSON.stringify(r.conditions) !== JSON.stringify(a.inputOrder[i].conditions)
      );
      equal(changed.length, 1);
      ok(changed[0].origin.includes('dashboards-cloud.json#/rules/') && changed[0].id.endsWith('/xy-chart/'));
      const title = (id) => o.evidence.find((e) => e.id === id).title;
      const { left, entered } = o.result;
      if (left.length === 1 && entered.length === 1) {
        const key = JSON.stringify([left, entered]);
        if (!variants.has(key)) {
          variants.set(key, {
            left: title(left[0]),
            entered: title(entered[0]),
            orders: [],
            preference: null,
            reason: null,
          });
        }
        variants.get(key).orders.push(o.order);
      }
      return {
        order: o.order,
        before: o.before.visible.map(title),
        after: o.after.visible.map(title),
        result: o.result,
        intendedXY: o.evidence
          .filter(
            (e) =>
              e.id.endsWith('/xy-chart/') && e.id.includes(edition === 'oss' ? '/grafana/latest/' : '/grafana-cloud/')
          )
          .map((e) => [e.before.position, e.after.position])[0],
      };
    });
    counts.completed++;
    if (c.unstable) {
      counts.unstable++;
    }
    counts.pendingReviews += variants.size;
    if (!c.unstable && variants.size === 1) {
      counts.consistentReplacements++;
    }
    summaries.push({
      name,
      label: c.label,
      task: c.control.task,
      simulatedChart: c.simulatedChart,
      unstable: c.unstable,
      orders,
      reviews: [...variants.values()],
    });
  }
  totals.push(counts);
}
writeFileSync(join(root, 'summary.json'), JSON.stringify({ totals, cases: summaries }, null, 2));
console.log(totals);
