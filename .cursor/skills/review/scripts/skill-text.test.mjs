import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const skill = readFileSync(new URL('../SKILL.md', import.meta.url), 'utf8');
const standards = readFileSync(new URL('../../../../docs/design/PR_REVIEW.md', import.meta.url), 'utf8');

function sectionBody(markdown, heading) {
  const lines = markdown.split('\n');
  const start = lines.indexOf(heading);
  assert.notEqual(start, -1, `SKILL.md must keep the "${heading}" section`);
  const level = heading.match(/^#+/)[0].length;
  const end = lines.findIndex(
    (line, index) => index > start && /^#+\s/.test(line) && line.match(/^#+/)[0].length <= level
  );
  return lines.slice(start + 1, end === -1 ? undefined : end).join('\n');
}

function backticked(text) {
  return [...text.matchAll(/`([^`]+)`/g)].map((match) => match[1]);
}

const catalogs = [
  {
    section: 'React reliability, security, and quality checks',
    triggers: ['*.ts', '*.tsx', '*.js', '*.jsx'],
    commands: [],
  },
  {
    section: 'Go backend checks',
    triggers: ['pkg/**/*.go', 'kinds/manifest.cue', 'src/lib/backend-routes.ts'],
    commands: ['npm run lint:go', 'npm run test:go', 'go build ./...'],
  },
];

test('the skill loads each PR_REVIEW.md catalog section that matches the changed file types', () => {
  const inspect = sectionBody(skill, '## 2. Inspect');
  const catalogBlock = sectionBody(inspect, '### Pattern catalogs');
  assert.ok(
    backticked(catalogBlock).includes('docs/design/PR_REVIEW.md'),
    'The Inspect step must direct the reviewer to docs/design/PR_REVIEW.md'
  );
  const bullets = catalogBlock.split('\n').filter((line) => line.startsWith('- '));
  for (const { section, triggers, commands } of catalogs) {
    assert.ok(
      standards.split('\n').includes(`## ${section}`),
      `PR_REVIEW.md must keep the "## ${section}" heading that SKILL.md loads`
    );
    const bullet = bullets.find((line) => backticked(line)[0] === section);
    assert.ok(bullet, `SKILL.md Inspect must direct loading "${section}" from PR_REVIEW.md`);
    const tokens = backticked(bullet);
    for (const expected of [...triggers, ...commands]) {
      assert.ok(tokens.includes(expected), `The "${section}" catalog load must name \`${expected}\``);
    }
  }
});

test("the skill requires the user's authorization before publication", () => {
  const opening = skill.slice(skill.indexOf('# PR review'), skill.indexOf('\n## '));
  const rule = opening.split(/(?<=\.)\s+/).find((sentence) => /^Publishing\b/.test(sentence));
  assert.ok(rule, 'The SKILL.md opening must state the publication rule');
  assert.match(rule, /\bPublishing\b.*\bcommenting\b.*\bfiling issues\b/);
  assert.match(rule, /need the user's authorization/);
});
