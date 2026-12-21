import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../release-merge.mjs', import.meta.url));
const success = { __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'SUCCESS' };
const release = { tagName: 'v1.0.0', isDraft: false, publishedAt: '2026-01-01' };

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'release-merge-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const env = {
    ...process.env,
    PATH: cwd + ':' + process.env.PATH,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_ALLOW_PROTOCOL: 'file',
    npm_config_dry_run: '',
  };
  const git = (...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.org');
  git('config', 'url.file://' + cwd + '/.git.insteadOf', 'https://github.com/grafana/grafana-pathfinder-app.git');
  git('commit', '-qm', 'base', '--allow-empty');
  git('switch', '-qc', 'candidate');
  writeFileSync(join(cwd, 'package.json'), '{"version":"1.0.0"}');
  git('add', 'package.json');
  git('commit', '-qm', 'release');
  git('tag', '-a', 'v1.0.0', '-m', 'published');
  git('commit', '-qm', 'reviewed resolution', '--allow-empty');
  const head = git('rev-parse', 'HEAD');
  git('update-ref', 'refs/pull/42/head', head);
  git('switch', '-q', 'main');
  git('commit', '-qm', 'unrelated', '--allow-empty');
  const pr = {
    state: 'OPEN',
    isDraft: false,
    isCrossRepository: false,
    baseRefName: 'main',
    headRefName: 'release/v1.0.0',
    headRefOid: head,
    reviewDecision: 'APPROVED',
    statusCheckRollup: [
      success,
      { ...success, conclusion: 'SKIPPED' },
      { __typename: 'StatusContext', state: 'SUCCESS' },
    ],
  };
  writeFileSync(
    join(cwd, 'gh'),
    `#!/bin/sh
set -eu
case "$1 $2" in
  "pr view") echo "$PR" ;;
  "release view") test "$MODE" != missing && test "$3" = v1.0.0 && echo "$RELEASE" || exit 1 ;;
  "pr merge")
    echo "$*" > request
    if test "$MODE" = push; then git update-ref refs/pull/42/head main; fi
    test "$6" = "$(git rev-parse refs/pull/42/head)" || { echo 'head changed' >&2; exit 1; }
    if test "$MODE" = squash; then
      git merge -q --squash candidate
      git commit -qm squashed
    else
      git merge -q --no-ff -m merged candidate
    fi ;;
  *) exit 1 ;;
esac
`,
    { mode: 0o755 }
  );
  function run({ changes = {}, published = release, mode = '', args = ['42', '--sha', head] } = {}) {
    const result = spawnSync(process.execPath, [script, ...args], {
      cwd,
      encoding: 'utf8',
      env: { ...env, PR: JSON.stringify({ ...pr, ...changes }), RELEASE: JSON.stringify(published), MODE: mode },
    });
    const path = join(cwd, 'request');
    return { ...result, request: existsSync(path) ? readFileSync(path, 'utf8').trim() : null };
  }
  return { run, git, head, cwd };
}

test('dry run checks the candidate without merging, then merges the approved SHA and verifies main', (t) => {
  const { run, git, head, cwd } = fixture(t);
  const dry = run({ args: ['42', '--dry-run'] });
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /Dry run/);
  assert.equal(dry.request, null);
  assert.equal(git('for-each-ref', 'refs/release-merge'), '');
  assert.equal(existsSync(join(cwd, '.git', 'FETCH_HEAD')), false);
  const command = dry.stdout.trim().split('\n').at(-1);
  assert.equal(command, `npm run release:merge -- 42 --sha ${head}`);
  const result = run({ args: command.split(' ').slice(4) });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(
    result.request,
    'pr merge 42 --merge --match-head-commit ' + head + ' --repo grafana/grafana-pathfinder-app'
  );
  assert.equal(git('rev-parse', 'main^2'), head);
  git('merge-base', '--is-ancestor', 'v1.0.0', 'main');
  assert.match(result.stdout, /Verified v1.0.0/);
});

test('rejects unsafe inputs before requesting a merge', (t) => {
  const { run, git } = fixture(t);
  function rejected(options, pattern) {
    const result = run(options);
    assert.equal(result.status, 1);
    assert.match(result.stderr, pattern);
    assert.equal(result.request, null);
  }
  for (const args of [
    [],
    ['42'],
    ['42', '--sha'],
    ['42', '--sha', 'abc123'],
    ['42', '--sha', 'x'.repeat(40)],
    ['--help'],
    ['42', '--dryrun'],
    ['42', '--dry-run', 'extra'],
  ]) {
    rejected({ args }, /Usage/);
  }
  for (const changes of [
    { isDraft: true },
    { isCrossRepository: true },
    { state: 'CLOSED' },
    { baseRefName: 'other' },
    { headRefName: 'feature' },
  ]) {
    rejected({ changes }, /Expected an open/);
  }
  rejected({ changes: { reviewDecision: 'REVIEW_REQUIRED' } }, /approved/);
  for (const statusCheckRollup of [
    [],
    [{ ...success, conclusion: 'SKIPPED' }],
    [success, { ...success, conclusion: 'FAILURE' }],
    [success, { ...success, status: 'IN_PROGRESS' }],
    [success, { __typename: 'StatusContext', state: 'ERROR' }],
  ]) {
    rejected({ changes: { statusCheckRollup } }, /checks must pass/);
  }
  for (const published of [
    { ...release, isDraft: true },
    { ...release, publishedAt: null },
    { ...release, tagName: 'v2.0.0' },
  ]) {
    rejected({ published }, /published GitHub release/);
  }
  rejected({ mode: 'missing' }, /gh release view/);
  rejected({ changes: { headRefOid: git('rev-parse', 'main') } }, /PR head changed/);
  git('update-ref', 'refs/pull/42/head', 'main');
  const unrelated = git('rev-parse', 'main');
  rejected({ args: ['42', '--sha', unrelated], changes: { headRefOid: unrelated } }, /missing from the reviewed head/);
});

test('a newly approved head between dry run and merge requires fresh confirmation', (t) => {
  const { run, git, head } = fixture(t);
  const before = git('rev-parse', 'main');
  const dry = run({ args: ['42', '--dry-run'] });
  assert.equal(dry.status, 0, dry.stderr);
  assert.equal(dry.request, null);

  git('switch', '-q', 'candidate');
  git('commit', '-qm', 'approved follow-up', '--allow-empty');
  const next = git('rev-parse', 'HEAD');
  git('update-ref', 'refs/pull/42/head', next);
  git('switch', '-q', 'main');
  const changes = { headRefOid: next };
  const stale = run({ changes, args: ['42', '--sha', head] });
  assert.equal(stale.status, 1);
  assert.match(stale.stderr, /PR head changed.*--dry-run/);
  assert.equal(stale.request, null);
  assert.equal(git('rev-parse', 'main'), before);

  const fresh = run({ changes, args: ['42', '--dry-run'] });
  assert.equal(fresh.status, 0, fresh.stderr);
  assert.ok(fresh.stdout.includes(`--sha ${next}`));
  assert.equal(fresh.request, null);
});

test('a concurrent push prevents the merge', (t) => {
  const { run, git } = fixture(t);
  const before = git('rev-parse', 'main');
  const result = run({ mode: 'push' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /head changed/);
  assert.equal(git('rev-parse', 'main'), before);
});

test('a simulated squash reports a failed post-merge verification', (t) => {
  const { run } = fixture(t);
  const result = run({ mode: 'squash' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Merge requested but verification failed.*v1.0.0 is missing from main/);
});
