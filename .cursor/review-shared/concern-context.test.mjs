import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { extractConcernContext, validateConcernRegistry } from './concern-context.mjs';
import { routeCandidates } from '../skills/review/scripts/review.mjs';

const concernsPath = fileURLToPath(new URL('../../docs/design/CONCERNS.md', import.meta.url));
const concernDetailsPath = fileURLToPath(new URL('../../docs/design/CONCERN_DETAILS.md', import.meta.url));
const skillPath = fileURLToPath(new URL('../skills/review/SKILL.md', import.meta.url));
const scriptPath = fileURLToPath(new URL('./concern-context.mjs', import.meta.url));
const concerns = readFileSync(concernsPath, 'utf8');
const concernDetails = readFileSync(concernDetailsPath, 'utf8');
const skill = readFileSync(skillPath, 'utf8');

test('joins routing and review guidance into one concern packet', () => {
  const context = extractConcernContext({
    routingMarkdown: concerns,
    detailMarkdown: concernDetails,
    concern: 'security',
  });

  assert.equal(context.id, 'security');
  assert.equal(context.category, 'always-on');
  assert.equal(context.activation.mode, 'always');
  assert.equal(context.activation.max_context_files, 8);
  assert.ok(context.trigger_paths.includes('src/security/**'));
  assert.match(context.purpose, /Protect the plugin from XSS/);
  assert.ok(context.related.includes('docs-retrieval-and-rendering'));
});

test('the CLI prints one concern packet and rejects any other argument shape', () => {
  const printed = JSON.parse(execFileSync('node', [scriptPath, 'security'], { encoding: 'utf8' }));
  assert.deepEqual(
    printed,
    extractConcernContext({ routingMarkdown: concerns, detailMarkdown: concernDetails, concern: 'security' })
  );
  for (const args of [[], ['--worker', 'security'], ['security', 'testing-and-verification']]) {
    assert.throws(
      () => execFileSync('node', [scriptPath, ...args], { encoding: 'utf8', stdio: 'pipe' }),
      /status 2|Expected one concern id/
    );
  }
});

test('includes the concern anchor and named invariants', () => {
  const context = extractConcernContext({
    routingMarkdown: concerns,
    detailMarkdown: concernDetails,
    concern: 'completion-records',
  });

  assert.equal(context.contract_anchor.evidence, '#1411 → #1700 → #2090 → #2218 → #2404 → #2405');
  assert.equal(context.named_invariants.length, 16);
  assert.equal(context.named_invariants[0].name, 'payload-boundary-normalization');
});

test('records the docs retrieval and rendering ownership chain', () => {
  const context = extractConcernContext({
    routingMarkdown: concerns,
    detailMarkdown: concernDetails,
    concern: 'docs-retrieval-and-rendering',
  });

  assert.equal(context.contract_anchor.evidence, '#894 → #1716');
  assert.match(context.contract_anchor.contract, /fetchContent/);
  assert.match(context.contract_anchor.contract, /ContentRenderer/);
  assert.match(context.contract_anchor.contract, /shouldUseDocsLoader/);
  assert.match(
    context.contract_anchor.contract,
    /package-content URLs are pre-routed by `openLearningJourney` to `openDocsPage`/
  );
  assert.match(
    context.contract_anchor.contract,
    /`loadTab` takes `loadDocsTabContent` when an explicit `packageInfo` option is supplied/
  );
  assert.match(context.contract_anchor.contract, /the tab type is `docs` or `interactive`/);
  assert.match(context.contract_anchor.contract, /loadDocsTabContentResult/);
  assert.match(context.contract_anchor.contract, /loadTabContent/);
  assert.match(context.contract_anchor.contract, /resolveDocsLoadAlignment/);
  assert.match(context.contract_anchor.contract, /#1692 established manifest precedence/);
  assert.match(context.contract_anchor.contract, /#1712 made `package-info-from-url\.ts`/);
  assert.match(
    context.contract_anchor.contract,
    /plain guides prefer `spec\.id`, while `path` and `journey` keep the immutable resource name \(`packageId`\)/
  );
  assert.match(context.contract_anchor.contract, /`packageId` remains the fallback when no `spec\.id` exists/);
  assert.match(context.contract_anchor.contract, /legacy `loadTabContent` arm is a known accepted residual/);
});

test('records the App Platform compatibility facade invariant', () => {
  const context = extractConcernContext({
    routingMarkdown: concerns,
    detailMarkdown: concernDetails,
    concern: 'package-engine',
  });

  assert.equal(context.contract_anchor.evidence, '#1714 → #1720');
  assert.match(context.contract_anchor.contract, /app-platform-guide-compat\.ts/);
  assert.match(
    context.contract_anchor.contract,
    /Every repository-owned full-content reader validates unknown resource blocks/
  );
  assert.match(
    context.contract_anchor.contract,
    /the editor, MCP finalize tool, and shell publishing scripts recursively encode canonical dividers/
  );
  assert.match(context.contract_anchor.contract, /Terraform applies raw specs/);
});

test('records the review orchestration contract under ai-subsystem', () => {
  const context = extractConcernContext({
    routingMarkdown: concerns,
    detailMarkdown: concernDetails,
    concern: 'ai-subsystem',
  });

  assert.equal(context.contract_anchor.evidence, '#1711 → #1721');
  assert.match(context.contract_anchor.contract, /\.cursor\/skills\/review\/SKILL\.md/);
  assert.match(context.contract_anchor.contract, /references\/result-format\.md/);
  assert.match(context.contract_anchor.contract, /`review\.mjs`/);
  assert.match(context.contract_anchor.contract, /concern-context\.mjs/);
  assert.match(context.contract_anchor.contract, /references\/invariants\.md/);
  assert.match(context.contract_anchor.contract, /never COMMENT/);
});

test('routes shared CLI and MCP command-contract changes to both owners', () => {
  const cli = extractConcernContext({
    routingMarkdown: concerns,
    detailMarkdown: concernDetails,
    concern: 'cli-and-e2e-runner',
  });
  const mcp = extractConcernContext({
    routingMarkdown: concerns,
    detailMarkdown: concernDetails,
    concern: 'mcp-authoring-server',
  });

  assert.ok(cli.trigger_keywords.includes('defineCommand'));
  assert.ok(cli.trigger_keywords.includes('CommandSpec'));
  assert.ok(cli.trigger_keywords.includes('COMMAND_MANIFEST'));
  assert.ok(mcp.trigger_keywords.includes('bindCommandInterface'));
  assert.ok(mcp.trigger_keywords.includes('defineCommand'));
  assert.ok(mcp.trigger_keywords.includes('CommandSpec'));
});

test('preserves grammatical commas in reviewer code scopes', () => {
  const ai = extractConcernContext({
    routingMarkdown: concerns,
    detailMarkdown: concernDetails,
    concern: 'ai-subsystem',
  });
  const performance = extractConcernContext({
    routingMarkdown: concerns,
    detailMarkdown: concernDetails,
    concern: 'performance-and-bundle',
  });

  assert.deepEqual(ai.load_code, [
    'changed agent-facing docs and rules only',
    'directly related skill, rule, or prompt files',
  ]);
  assert.deepEqual(performance.load_code, ['changed files adding monitoring, async fetches, or heavy imports']);
});

test('validates cross-table IDs and references', () => {
  assert.deepEqual(validateConcernRegistry({ routingMarkdown: concerns, detailMarkdown: concernDetails }), []);
});

test('rejects routing values outside the registry schema', () => {
  const invalid = concerns.replace(
    '| `security` | AO | Y | always | 1 | 8 |',
    '| `security` | invalid | Y | always | 0 | 99 |'
  );

  assert.deepEqual(validateConcernRegistry({ routingMarkdown: invalid, detailMarkdown: concernDetails }), [
    'Unknown category invalid for security',
    'min_signals must be between 1 and 8 for security',
    'max_context_files must be between 1 and 8 for security',
  ]);
});

test('rejects blank trigger keywords for conditional concerns', () => {
  for (const id of ['context-engine', 'analytics-and-telemetry']) {
    const row = concerns.split('\n').find((line) => line.startsWith(`| \`${id}\` |`));
    assert.ok(row);
    const keywordsStart = row.lastIndexOf(' | ');
    const invalid = concerns.replace(row, `${row.slice(0, keywordsStart)} | |`);

    assert.deepEqual(validateConcernRegistry({ routingMarkdown: invalid, detailMarkdown: concernDetails }), [
      `trigger_keywords must not be empty for ${id}`,
    ]);
  }
});

test('rejects duplicate contract owners and invariant names', () => {
  const lines = concernDetails.split('\n');
  const anchor = lines.find((line) => line.startsWith('| `completion-records` | #1411'));
  const candidate = lines.find((line) => line.startsWith('| `analytics-and-telemetry` | Accreting'));
  const invariant = lines.find((line) => line.startsWith('| `payload-boundary-normalization` |'));
  assert.ok(anchor && candidate && invariant);

  const invalid = concernDetails
    .replace(anchor, `${anchor}\n${anchor}`)
    .replace(candidate, `${candidate}\n${candidate}`)
    .replace(invariant, `${invariant}\n${invariant}`);

  assert.deepEqual(validateConcernRegistry({ routingMarkdown: concerns, detailMarkdown: invalid }), [
    'Duplicate contract anchor: completion-records',
    'Duplicate pre-contract candidate: analytics-and-telemetry',
    'Duplicate named invariant: payload-boundary-normalization',
  ]);
});

test('rejects blank required concern guidance', () => {
  const invalid = concernDetails.replace(
    'Protect the plugin from XSS, unsafe URL handling, insecure DOM APIs, unsafe HTML rendering, and other trust-boundary mistakes.',
    ''
  );

  assert.deepEqual(validateConcernRegistry({ routingMarkdown: concerns, detailMarkdown: invalid }), [
    'Missing purpose for security',
  ]);
});

test('keeps the always-loaded routing registry within its context budget', () => {
  assert.ok(Buffer.byteLength(concerns) < 25_000);
  assert.ok(Buffer.byteLength(concerns) + Buffer.byteLength(skill) < 40_000);
});

test('emits every completion-records doc as one loadable path', () => {
  const context = extractConcernContext({
    routingMarkdown: concerns,
    detailMarkdown: concernDetails,
    concern: 'completion-records',
  });

  assert.deepEqual(context.load_docs, [
    'docs/developer/COMPLETION_RECORDING.md',
    'docs/design/BACKEND_PROXY_PATTERN.md',
    '.cursor/rules/systemPatterns.mdc',
    'docs/developer/STEP_MODEL.md',
    'docs/design/COMPLETION-MODEL.md',
  ]);
  for (const doc of context.load_docs) {
    assert.doesNotMatch(doc, /`/);
    assert.ok(existsSync(fileURLToPath(new URL(`../../${doc.split(' ')[0]}`, import.meta.url))), doc);
  }
});

const sdkRoutePatternDoc = 'docs/design/BACKEND_PROXY_PATTERN.md';

const goBackendCandidate = (path, line) =>
  routeCandidates(
    { routingMarkdown: concerns, detailMarkdown: concernDetails },
    [{ path }],
    new Map([[path, [line]]])
  ).candidates.find(({ id }) => id === 'go-backend');

test('a diff touching only one SDK route recipe step routes to go-backend and loads the pattern', () => {
  for (const [path, line, evidence] of [
    ['kinds/manifest.cue', '\t\t"/backend/new-route": "GET": {name: "getNewRoute"}', 'path'],
    ['src/lib/backend-routes.ts', "  'new-route',", 'path'],
    ['pkg/provider/provider.go', '\t\t\t\tnewRouteHandler(store),', 'path'],
    ['src/lib/assignments-client.ts', "  const url = backendRoute('assignments/my');", 'keyword'],
  ]) {
    assert.equal(
      goBackendCandidate(path, line)?.lexical_evidence,
      evidence,
      `${path} must route to go-backend by ${evidence}`
    );
  }
  assert.equal(
    goBackendCandidate('src/lib/assignments-client.ts', "  const url = '/api/other';"),
    undefined,
    'an unrelated frontend change must not route to go-backend'
  );
  const context = extractConcernContext({
    routingMarkdown: concerns,
    detailMarkdown: concernDetails,
    concern: 'go-backend',
  });
  assert.ok(context.load_docs.includes(sdkRoutePatternDoc), `go-backend must load ${sdkRoutePatternDoc}`);
});

test('route concerns that share handlers send reviewers to the pattern invariants', () => {
  for (const concern of ['go-backend', 'completion-records', 'tenant-settings']) {
    const context = extractConcernContext({ routingMarkdown: concerns, detailMarkdown: concernDetails, concern });
    assert.ok(context.load_docs.includes(sdkRoutePatternDoc), `${concern} must load the pattern doc`);
    assert.match(
      context.review_questions.join(' '),
      /BACKEND_PROXY_PATTERN\.md#route-invariants/,
      `${concern} review questions must name the route invariants`
    );
  }
});

test('every concern extracts within a budget that leaves headroom under the worker cap', () => {
  const ids = [...concerns.matchAll(/^\| `([a-z0-9-]+)` \| (AO|sub|xcut) \|/gm)].map((match) => match[1]);
  assert.ok(ids.length > 0);
  for (const concern of ids) {
    const context = extractConcernContext({ routingMarkdown: concerns, detailMarkdown: concernDetails, concern });
    const size = JSON.stringify(context).length;
    assert.ok(size < 20_000, `${concern} extracts to ${size} characters; trim CONCERN_DETAILS.md to stay under 20,000`);
  }
});
