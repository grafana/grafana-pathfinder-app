import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

import { normalizePage, runAgent } from './agent.mjs';
import { buildCorpus, resolveLink, sourcePathToPage } from './corpus.mjs';
import { costUsd, grade, summarize } from './grade.mjs';
import { createMockClient } from './mock-client.mjs';

const CASES = JSON.parse(fs.readFileSync(new URL('./cases.json', import.meta.url), 'utf8'));

const files = [
  {
    source: 'docs/sources/_index.md',
    markdown: `---
title: Home
menuTitle: Home
weight: 1
cards:
  items:
    - title: Get started
      description: Start here.
      href: getting-started/
      height: 24
---

{{< card-grid key="cards" type="simple" >}}

Read [setup](getting-started/#install) or [the repo](https://github.com/grafana/x).
`,
  },
  {
    source: 'docs/sources/getting-started/_index.md',
    markdown: `---
title: Get started with it
menuTitle: Get started
weight: 10
---

# Get started

{{< admonition type="caution" >}}
Experimental.
{{< /admonition >}}

Back to [home](../).
`,
  },
];

test('source paths map to site paths', () => {
  assert.equal(sourcePathToPage('docs/sources/_index.md'), '/');
  assert.equal(sourcePathToPage('docs/sources/automate/_index.md'), '/automate/');
});

test('relative links resolve against the page, external links stay', () => {
  assert.equal(resolveLink('/', 'getting-started/#install'), '/getting-started/#install');
  assert.equal(
    resolveLink('/automate/', '../administrators-reference/#kiosk-mode'),
    '/administrators-reference/#kiosk-mode'
  );
  assert.equal(resolveLink('/automate/', '#link-to-a-guide'), '/automate/#link-to-a-guide');
  assert.equal(resolveLink('/', 'https://github.com/grafana/x'), 'https://github.com/grafana/x');
});

test('rendered pages show cards and admonitions, drop shortcodes, and end with the navigation', () => {
  const corpus = buildCorpus(files);
  const home = corpus.get('/');
  const start = corpus.get('/getting-started/');
  assert.match(home, /- \[Get started\]\(\/getting-started\/\): Start here\./);
  assert.match(home, /\]\(\/getting-started\/#install\)/);
  assert.match(start, /> \*\*Caution:\*\* Experimental\./);
  assert.doesNotMatch(home + start, /\{\{</);
  assert.match(start, /Site navigation:\n- \[Home\]\(\/\)\n- \[Get started\]\(\/getting-started\/\)/);
});

test('page paths normalize from the forms agents write', () => {
  assert.equal(normalizePage('automate'), '/automate/');
  assert.equal(normalizePage('/automate/#link-to-a-guide'), '/automate/');
  assert.equal(normalizePage('https://grafana.com/docs/plugins/grafana-pathfinder-app/latest/automate/'), '/automate/');
  assert.equal(normalizePage('/'), '/');
});

test('grading needs the right short answer, every fact group, and no forbidden claim', () => {
  const testCase = {
    expect: {
      verdict: 'yes',
      pages: ['/automate/'],
      facts: [['interactiveguides'], ['service account']],
      forbidden: ['only on grafana cloud'],
    },
  };
  const answer = (text, extra = {}) => ({
    answer: { answer: text, verdict: 'yes', entry_point: '/automate/', pages_cited: [], ...extra },
  });
  assert.equal(
    grade(testCase, answer('Use a Service Account token with the interactiveguides API.'), { usesDocs: true }).pass,
    true
  );
  assert.equal(grade(testCase, answer('Use the interactiveguides API.'), { usesDocs: true }).factCoverage, 0.5);
  assert.equal(
    grade(testCase, answer('interactiveguides, service account, only on Grafana Cloud'), { usesDocs: true }).pass,
    false
  );
  assert.equal(
    grade(testCase, answer('interactiveguides service account', { verdict: 'not_covered' }), { usesDocs: true }).pass,
    false
  );
  assert.equal(
    grade(testCase, answer('x', { entry_point: '/automate/#publish' }), { usesDocs: true }).entryCorrect,
    true
  );
  assert.equal(grade(testCase, answer('x'), { usesDocs: false }).entryCorrect, null);
  assert.equal(grade(testCase, { answer: null }, { usesDocs: true }).pass, false);
});

test('every case is well formed and its patterns compile', () => {
  const ids = new Set();
  for (const c of CASES) {
    assert.ok(!ids.has(c.id), `duplicate id ${c.id}`);
    ids.add(c.id);
    assert.ok(
      ['documented-on-both', 'unchanged-pages', 'only-on-spike', 'limits', 'not-covered'].includes(c.group),
      `${c.id}: unknown group`
    );
    assert.ok(['author', 'blind'].includes(c.source), `${c.id}: source`);
    const verdicts = [c.expect.verdict].flat();
    assert.ok(verdicts.length > 0, `${c.id}: verdict`);
    for (const v of verdicts) {
      assert.ok(['yes', 'no', 'not_covered'].includes(v), `${c.id}: verdict ${v}`);
    }
    assert.equal(
      c.group === 'not-covered',
      verdicts.includes('not_covered'),
      `${c.id}: only not-covered cases accept not_covered`
    );
    assert.ok(c.expect.pages.length > 0, `${c.id}: pages`);
    for (const p of c.expect.pages) {
      assert.equal(normalizePage(p), p, `${c.id}: page ${p} must be a normalized site path`);
    }
    for (const pattern of [...c.expect.facts.flat(), ...(c.expect.forbidden ?? [])]) {
      assert.doesNotThrow(() => new RegExp(pattern, 'i'), `${c.id}: ${pattern}`);
    }
  }
});

test('the agent loop reads pages, records usage, and stops at submit_answer', async () => {
  const corpus = buildCorpus([...files, { source: 'docs/sources/automate/_index.md', markdown: '# Automate\n' }]);
  const testCase = CASES.find((c) => c.id === 'terraform');
  const run = await runAgent({
    client: createMockClient([testCase]),
    model: 'claude-haiku-5-5',
    effort: 'medium',
    corpus,
    prompt: testCase.prompt,
  });
  assert.equal(run.outcome, 'answered');
  assert.deepEqual(run.pagesRead, ['/', '/automate/']);
  assert.equal(run.usage.input, 3000);
  assert.equal(grade(testCase, run, { usesDocs: true }).pass, true);
});

test('a missing page shows up as a failed answer, not an error', async () => {
  const testCase = CASES.find((c) => c.id === 'terraform');
  const run = await runAgent({
    client: createMockClient([testCase]),
    model: 'claude-haiku-5-5',
    effort: 'medium',
    corpus: buildCorpus(files),
    prompt: testCase.prompt,
  });
  assert.equal(run.outcome, 'answered');
  assert.equal(grade(testCase, run, { usesDocs: true }).pass, false);
});

test('cost uses each model price and excludes unknown models', () => {
  const usage = { input: 1_000_000, output: 1_000_000, cacheWrite: 0, cacheRead: 0 };
  assert.equal(costUsd('claude-opus-5-5', usage), 24);
  assert.equal(costUsd('claude-unknown', usage), null);
});

test('runs a fallback model served are left out of the summary', () => {
  const row = (fallbackRan, pass) => ({
    variant: 'spike',
    model: 'claude-opus-5-5',
    group: 'limits',
    run: { fallbackRan, pagesRead: [], turns: 1 },
    grade: { pass, verdictCorrect: pass, notCovered: false, entryCorrect: pass, factCoverage: pass ? 1 : 0 },
    costUsd: 0,
  });
  const summary = summarize([row(false, true), row(true, false)]);
  assert.equal(summary.excludedFallbackRuns, 1);
  assert.equal(summary.overall[0].runs, 1);
  assert.equal(summary.overall[0].passRate, 1);
});
