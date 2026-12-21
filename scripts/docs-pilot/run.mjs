#!/usr/bin/env node
/**
 * Docs pilot: do outcome-first public docs help AI agents more than the live docs?
 *
 * Each case is a goal a user might bring. An agent answers it by reading one
 * version of the published docs (docs/sources) through a read_page tool,
 * starting at the root page, and submits a structured answer. Answers are
 * graded without a model: was "is this possible?" right, did it name the right
 * start page, and does it contain the facts the case requires.
 *
 * Doc versions:
 *   live   docs/sources at --live-ref (default: where this branch left main),
 *          which matches what grafana.com serves until the spike merges
 *   spike  docs/sources in this working tree
 *   none   no docs: measures what the model already knows
 *
 * Every non-mock run calls the Claude API and costs money. Use --estimate to
 * see the run count first.
 *
 *   npm install                                   # once, in this folder
 *   node run.mjs --estimate
 *   node run.mjs --mock                           # whole pipeline, no API calls
 *   node run.mjs --models haiku --trials 1        # cheap smoke run
 *   node run.mjs                                  # full pilot
 *   node run.mjs --variants live,spike,none --models opus,sonnet,haiku --trials 3
 *
 * Credentials: the SDK reads ANTHROPIC_API_KEY, or a profile from `ant auth login`.
 * Results go to results/<timestamp>/ (git-ignored): runs.jsonl, summary.json,
 * summary.md.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { runAgent } from './agent.mjs';
import { loadCorpus } from './corpus.mjs';
import { costUsd, grade, summarize, summaryMarkdown } from './grade.mjs';
import { createMockClient } from './mock-client.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MODEL_ALIASES = { opus: 'claude-opus-5-5', sonnet: 'claude-sonnet-5-5', haiku: 'claude-haiku-5-5' };
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

const { values: args } = parseArgs({
  options: {
    models: { type: 'string', default: 'opus,sonnet,haiku' },
    variants: { type: 'string', default: 'live,spike' },
    cases: { type: 'string' },
    groups: { type: 'string' },
    trials: { type: 'string', default: '3' },
    concurrency: { type: 'string', default: '4' },
    effort: { type: 'string', default: 'medium' },
    'live-ref': { type: 'string' },
    out: { type: 'string' },
    mock: { type: 'boolean', default: false },
    estimate: { type: 'boolean', default: false },
  },
});

const git = (...a) => execFileSync('git', a, { cwd: HERE, encoding: 'utf8' }).trim();
const repoRoot = git('rev-parse', '--show-toplevel');
const liveRef = args['live-ref'] ?? git('merge-base', 'HEAD', 'origin/main');
const spikeRef = `${git('rev-parse', '--short', 'HEAD')}${git('status', '--porcelain', '--', path.join(repoRoot, 'docs/sources')) ? ' (with uncommitted changes)' : ''}`;

const models = args.models.split(',').map((m) => MODEL_ALIASES[m.trim()] ?? m.trim());
const variants = args.variants.split(',').map((v) => v.trim());
const trials = Number(args.trials);
const concurrency = Number(args.concurrency);
if (!EFFORTS.includes(args.effort)) {
  throw new Error(`--effort must be one of ${EFFORTS.join(', ')}`);
}
for (const variant of variants) {
  if (!['live', 'spike', 'none'].includes(variant)) {
    throw new Error(`Unknown variant "${variant}". Use live, spike or none.`);
  }
}

let cases = JSON.parse(fs.readFileSync(path.join(HERE, 'cases.json'), 'utf8'));
if (args.cases) {
  const wanted = new Set(args.cases.split(','));
  cases = cases.filter((c) => wanted.has(c.id));
}
if (args.groups) {
  const wanted = new Set(args.groups.split(','));
  cases = cases.filter((c) => wanted.has(c.group));
}

const corpora = {
  live: loadCorpus(repoRoot, { kind: 'git', ref: liveRef }),
  spike: loadCorpus(repoRoot, { kind: 'disk' }),
  none: new Map(),
};

const jobs = [];
for (const model of models) {
  for (const variant of variants) {
    for (const testCase of cases) {
      for (let trial = 1; trial <= trials; trial++) {
        jobs.push({ model, variant, testCase, trial });
      }
    }
  }
}

console.log(
  `${jobs.length} runs: ${models.length} models x ${variants.length} doc versions x ${cases.length} cases x ${trials} trials. Live docs at ${liveRef.slice(0, 9)}.`
);
if (args.estimate) {
  process.exit(0);
}

const client = args.mock ? createMockClient(cases) : new (await import('@anthropic-ai/sdk')).default();

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const outDir = path.resolve(args.out ?? path.join(HERE, 'results', `${stamp}${args.mock ? '-mock' : ''}`));
fs.mkdirSync(outDir, { recursive: true });
const runsFile = path.join(outDir, 'runs.jsonl');

const records = [];
let done = 0;
async function work(job) {
  const { model, variant, testCase, trial } = job;
  const base = { caseId: testCase.id, group: testCase.group, source: testCase.source, model, variant, trial };
  let record;
  try {
    const run = await runAgent({
      client,
      model,
      effort: args.effort,
      corpus: corpora[variant],
      prompt: testCase.prompt,
    });
    record = {
      ...base,
      run,
      grade: grade(testCase, run, { usesDocs: variant !== 'none' }),
      costUsd: costUsd(model, run.usage),
    };
  } catch (error) {
    record = { ...base, error: `${error.name}: ${error.message}` };
  }
  records.push(record);
  fs.appendFileSync(runsFile, `${JSON.stringify(record)}\n`);
  done += 1;
  const status = record.error ? `error (${record.error})` : record.grade.pass ? 'pass' : 'fail';
  console.log(`[${done}/${jobs.length}] ${model} ${variant} ${testCase.id} #${trial}: ${status}`);
}

const queue = [...jobs];
await Promise.all(
  Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
    while (queue.length) {
      await work(queue.shift());
    }
  })
);

const meta = { liveRef, spikeRef, effort: args.effort, trials, variants, models, mock: args.mock };
const summary = summarize(records);
fs.writeFileSync(path.join(outDir, 'summary.json'), `${JSON.stringify({ meta, ...summary }, null, 2)}\n`);
const markdown = summaryMarkdown(summary, meta);
fs.writeFileSync(path.join(outDir, 'summary.md'), markdown);
console.log(`\n${markdown}\nWrote ${path.relative(process.cwd(), outDir)}/`);
