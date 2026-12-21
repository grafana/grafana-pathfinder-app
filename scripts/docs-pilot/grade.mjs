import { normalizePage } from './agent.mjs';

// USD per million tokens. Cache writes use the 5-minute rate (1.25x input).
// Haiku's cache-read rate isn't in the pricing table this was written from, so
// it uses the usual 0.1x input; treat Haiku costs as an estimate.
export const PRICES = {
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01 },
};

export function costUsd(model, usage) {
  const price = PRICES[model];
  if (!price) {
    return null;
  }
  const perToken = (rate) => rate / 1_000_000;
  return (
    usage.input * perToken(price.input) +
    usage.cacheWrite * perToken(price.input * 1.25) +
    usage.cacheRead * perToken(price.cacheRead) +
    usage.output * perToken(price.output)
  );
}

function matches(text, pattern) {
  return new RegExp(pattern, 'i').test(text);
}

export function grade(testCase, run, { usesDocs }) {
  const { expect } = testCase;
  const answer = run.answer;
  if (!answer) {
    return {
      answered: false,
      verdictCorrect: false,
      notCovered: false,
      entryCorrect: false,
      factCoverage: 0,
      forbiddenHit: false,
      pass: false,
    };
  }
  const text = `${answer.answer ?? ''}\n${answer.entry_point ?? ''}`;
  const verdictCorrect = [expect.verdict].flat().includes(answer.verdict);
  const notCovered = answer.verdict === 'not_covered';
  const factsFound = expect.facts.filter((alternatives) => alternatives.some((p) => matches(text, p))).length;
  const factCoverage = expect.facts.length ? factsFound / expect.facts.length : 1;
  const forbiddenHit = (expect.forbidden ?? []).some((p) => matches(text, p));
  const expectedPages = new Set(expect.pages.map(normalizePage));
  const entryCorrect = usesDocs ? expectedPages.has(normalizePage(answer.entry_point)) : null;
  const pass = verdictCorrect && factCoverage === 1 && !forbiddenHit;
  return { answered: true, verdictCorrect, notCovered, entryCorrect, factCoverage, forbiddenHit, pass };
}

const mean = (values) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);
const rate = (values) => mean(values.map((v) => (v ? 1 : 0)));

export function summarize(records) {
  const scored = records.filter((r) => !r.error && !r.run.fallbackRan);
  const buckets = (field) => {
    const map = new Map();
    for (const r of scored) {
      const key = [r.variant, r.model, ...(field ? [r[field] ?? 'author'] : [])].join('|');
      if (!map.has(key)) {
        map.set(key, []);
      }
      map.get(key).push(r);
    }
    return [...map.entries()].map(([key, rows]) => {
      const [variant, model, value] = key.split('|');
      const entries = rows.map((r) => r.grade.entryCorrect).filter((v) => v !== null);
      return {
        variant,
        model,
        ...(field ? { [field]: value } : {}),
        runs: rows.length,
        passRate: rate(rows.map((r) => r.grade.pass)),
        verdictAccuracy: rate(rows.map((r) => r.grade.verdictCorrect)),
        notCoveredRate: rate(rows.map((r) => r.grade.notCovered)),
        entryAccuracy: entries.length ? rate(entries) : null,
        factCoverage: mean(rows.map((r) => r.grade.factCoverage)),
        pagesRead: mean(rows.map((r) => r.run.pagesRead.length)),
        turns: mean(rows.map((r) => r.run.turns)),
        costUsd: mean(rows.map((r) => r.costUsd ?? 0)),
      };
    });
  };
  return {
    runs: records.length,
    errors: records.filter((r) => r.error).length,
    excludedFallbackRuns: records.filter((r) => !r.error && r.run.fallbackRan).length,
    overall: buckets(null),
    byGroup: buckets('group'),
    bySource: buckets('source'),
  };
}

const pct = (v) => (v === null || v === undefined ? 'n/a' : `${Math.round(v * 100)}%`);
const num = (v, digits = 1) => (v === null || v === undefined ? 'n/a' : v.toFixed(digits));

export function summaryMarkdown(summary, meta) {
  const lines = [
    '# Docs pilot results',
    '',
    `Live docs: \`${meta.liveRef}\`. Spike docs: working tree at \`${meta.spikeRef}\`. Effort: ${meta.effort}. Trials per case: ${meta.trials}.`,
    '',
    `Runs: ${summary.runs}. Errors: ${summary.errors}. Runs served by a fallback model (excluded): ${summary.excludedFallbackRuns}.`,
    '',
    '## Overall',
    '',
    '| Docs | Model | Runs | Pass | Short answer right | Said not covered | Right start page | Facts found | Pages read | Turns | Cost per run |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...summary.overall
      .sort((a, b) => a.model.localeCompare(b.model) || a.variant.localeCompare(b.variant))
      .map(
        (r) =>
          `| ${r.variant} | ${r.model} | ${r.runs} | ${pct(r.passRate)} | ${pct(r.verdictAccuracy)} | ${pct(r.notCoveredRate)} | ${pct(r.entryAccuracy)} | ${pct(r.factCoverage)} | ${num(r.pagesRead)} | ${num(r.turns)} | $${num(r.costUsd, 4)} |`
      ),
    '',
    '## Pass rate by case group',
    '',
    '| Group | Model | ' + meta.variants.join(' | ') + ' |',
    '| --- | --- | ' + meta.variants.map(() => '---').join(' | ') + ' |',
  ];
  const table = (rows, field) => {
    const values = [...new Set(rows.map((r) => r[field]))].sort();
    const models = [...new Set(rows.map((r) => r.model))].sort();
    for (const value of values) {
      for (const model of models) {
        const cells = meta.variants.map((variant) => {
          const row = rows.find((r) => r[field] === value && r.model === model && r.variant === variant);
          return row ? `${pct(row.passRate)} (${row.runs})` : 'n/a';
        });
        lines.push(`| ${value} | ${model} | ${cells.join(' | ')} |`);
      }
    }
  };
  table(summary.byGroup, 'group');
  lines.push(
    '',
    '## Pass rate by who wrote the case',
    '',
    'Author cases were written by someone who had read the spike. Blind cases were written from the product code without reading either version of the docs.',
    '',
    '| Source | Model | ' + meta.variants.join(' | ') + ' |',
    '| --- | --- | ' + meta.variants.map(() => '---').join(' | ') + ' |'
  );
  table(summary.bySource ?? [], 'source');
  lines.push('');
  return lines.join('\n');
}
