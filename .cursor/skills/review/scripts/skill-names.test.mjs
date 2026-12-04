import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
// Built from parts so this file does not name the retired skill itself.
const RETIRED_NAME = ['review', 'lite'].join('-');
const EXEMPT = new Set(['CHANGELOG.md']);

function trackedFiles(root) {
  return execFileSync('git', ['-C', root, 'ls-files', '-z'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\0')
    .filter(Boolean);
}

function filesNamingRetiredSkill(root) {
  return trackedFiles(root).filter((path) => {
    if (EXEMPT.has(path)) {
      return false;
    }
    if (path.toLowerCase().includes(RETIRED_NAME)) {
      return true;
    }
    const absolute = join(root, path);
    let stats;
    try {
      stats = lstatSync(absolute);
    } catch {
      return false;
    }
    return stats.isFile() && readFileSync(absolute).toString('latin1').toLowerCase().includes(RETIRED_NAME);
  });
}

function failureMessage(offenders) {
  return [
    `${offenders.length} tracked file(s) name the retired review skill "${RETIRED_NAME}":`,
    ...offenders.map((path) => `  - ${path}`),
    '',
    'The skill is /review at .cursor/skills/review/ and its helper is scripts/review.mjs.',
    'Rename the reference to the current skill or path. Only CHANGELOG.md history may keep the old name.',
  ].join('\n');
}

test('no tracked file names the retired review skill outside CHANGELOG.md', () => {
  const offenders = filesNamingRetiredSkill(REPO_ROOT);
  assert.deepEqual(offenders, [], failureMessage(offenders));
});

test('the retired-name ratchet catches paths and contents and exempts only CHANGELOG.md', (t) => {
  const repo = mkdtempSync(join(tmpdir(), 'review-skill-names-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const files = {
    'CHANGELOG.md': `- Retired ${RETIRED_NAME}.\n`,
    'docs/CHANGELOG.md': `Mentions ${RETIRED_NAME.toUpperCase()}.\n`,
    [`.cursor/skills/${RETIRED_NAME}/notes.txt`]: 'no mention\n',
    'src/clean.ts': 'export const skill = "review";\n',
  };
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), content);
  }
  execFileSync('git', ['-C', repo, 'init', '-q']);
  execFileSync('git', ['-C', repo, 'add', '-A']);

  const offenders = filesNamingRetiredSkill(repo).sort();
  assert.deepEqual(offenders, [`.cursor/skills/${RETIRED_NAME}/notes.txt`, 'docs/CHANGELOG.md']);
  assert.match(failureMessage(offenders), /docs\/CHANGELOG\.md/);
});
