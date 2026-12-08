import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { flattenCatalog, inspectCatalogs } from '../lib/i18n-parity.mjs';
import { escapeAnnotation } from '../check-i18n.mjs';

const inspect = (english, translated, locale = 'pt-BR') =>
  inspectCatalogs({ 'en-US': english, [locale]: translated }).violations.get(locale);

test('catalogs flatten nested keys and reject non-string leaves', () => {
  assert.deepEqual(flattenCatalog({ panel: { title: 'Title' } }), { 'panel.title': 'Title' });
  for (const value of [null, [], 1, true]) {
    assert.throws(() => flattenCatalog({ key: value }), /Invalid catalog/);
  }
  assert.throws(() => flattenCatalog({ 'panel.title': 'First', panel: { title: 'Second' } }), /Duplicate flattened/);
});

test('additions and removals produce exact structural violations', () => {
  assert.deepEqual([...inspect({ added: 'New' }, { removed: 'Old' })], ['missing-key:added', 'obsolete-key:removed']);
});

test('empty placeholders preserve parity but remain advisory', () => {
  const result = inspectCatalogs({ 'en-US': { key: '{{name}}' }, 'pt-BR': { key: '  ' } });
  assert.equal(result.violations.get('pt-BR').size, 0);
  assert.deepEqual(result.empty.get('pt-BR'), ['key']);
});

test('plural requirements use locale categories and accept source forms and explicit zero overrides', () => {
  const english = { items_one: '{{count}} item', items_other: '{{count}} items' };
  assert.equal(inspect(english, { items_other: '{{count}} 件' }, 'ja-JP').size, 0);
  assert.deepEqual([...inspect(english, english)], ['missing-key:items_many']);
  assert.equal(inspect(english, { ...english, items_many: '{{count}} itens', items_zero: '{{count}} itens' }).size, 0);
  assert.ok(inspect(english, { ...english, items_few: '{{count}} 件' }, 'ja-JP').has('obsolete-key:items_few'));
  assert.ok(inspect(english, {}, 'ru-RU').has('missing-key:items_few'));
});

test('removed plural families become obsolete in all forms', () => {
  assert.deepEqual([...inspect({}, { items_many: '{{count}} itens' })], ['obsolete-key:items_many']);
});

test('placeholder names, escaping, and formatters match, regardless of order or repetition', () => {
  assert.equal(inspect({ key: '{{count}} {{- name}}' }, { key: '{{- name}} {{count}} {{count}}' }).size, 0);
  assert.equal(inspect({ key: '{{ value }}' }, { key: '{{value}}' }).size, 0);
  for (const translated of ['{{name}}', '{{- other}}', '{{- name, number}}']) {
    assert.match([...inspect({ key: '{{- name}}' }, { key: translated })][0], /^placeholder-mismatch:key:/);
  }
});

test('GitHub annotation escaping prevents injected workflow commands', () => {
  assert.equal(escapeAnnotation('100%\r\n::error::fake'), '100%25%0D%0A::error::fake');
});

function fixture(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'i18n-parity-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ['scripts/lib', 'src/locales/en-US', 'src/locales/pt-BR']) {
    mkdirSync(path.join(root, dir), { recursive: true });
  }
  for (const file of ['check-i18n.mjs', 'lib/i18n-parity.mjs']) {
    copyFileSync(new URL(`../${file}`, import.meta.url), path.join(root, 'scripts', file));
  }
  writeFileSync(
    path.join(root, 'src/locales/i18next-parser.config.js'),
    "module.exports = { locales: ['en-US', 'pt-BR'] };\n"
  );
  const write = (file, value) => writeFileSync(path.join(root, file), `${JSON.stringify(value, null, 2)}\n`);
  const catalog = (locale, value) => write(`src/locales/${locale}/grafana-pathfinder-app.json`, value);
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const run = (...args) =>
    spawnSync(process.execPath, ['scripts/check-i18n.mjs', ...args], {
      cwd: root,
      encoding: 'utf8',
      env: {
        ...process.env,
        GITHUB_ACTIONS: 'true',
        GITHUB_STEP_SUMMARY: path.join(root, 'summary.md'),
      },
    });
  catalog('en-US', { key: 'Old' });
  catalog('pt-BR', { key: 'Velho' });
  git('init', '-q');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  git('config', 'commit.gpgsign', 'false');
  const commit = () => {
    git('add', '.');
    git('commit', '-qm', 'fixture');
    return git('rev-parse', 'HEAD');
  };
  return { root, write, catalog, git, run, commit };
}

test('CLI fails on each kind of structural violation', (t) => {
  const f = fixture(t);
  f.catalog('en-US', { key: 'Hello {{name}}' });
  for (const [catalog, diagnostic] of [
    [{}, /::error::pt-BR: missing-key:key/],
    [{ key: 'Olá {{name}}', old: 'Velho' }, /::error::pt-BR: obsolete-key:old/],
    [{ key: 'Olá {{other}}' }, /::error::pt-BR: placeholder-mismatch:key/],
  ]) {
    f.catalog('pt-BR', catalog);
    const result = f.run();
    assert.equal(result.status, 1);
    assert.match(result.stdout, diagnostic);
    assert.match(result.stdout, /Structural violations: 1\./);
  }
});

test('CLI warns about empty values but succeeds', (t) => {
  const f = fixture(t);
  f.catalog('en-US', { key: 'Hello {{name}}' });
  f.catalog('pt-BR', { key: '' });
  const result = f.run();
  assert.equal(result.status, 0);
  assert.match(result.stdout, /::warning::pt-BR: empty translations: 1\./);
  assert.match(result.stdout, /Structural violations: 0\./);
});

test('CLI rejects missing catalogs, invalid JSON, and unknown arguments', (t) => {
  const f = fixture(t);
  assert.equal(f.run('--unknown').status, 1);
  assert.equal(f.run('--prune').status, 1);
  assert.equal(f.run('--base', 'HEAD').status, 1);
  rmSync(path.join(f.root, 'src/locales/pt-BR/grafana-pathfinder-app.json'));
  assert.equal(f.run().status, 1);
  writeFileSync(path.join(f.root, 'src/locales/pt-BR/grafana-pathfinder-app.json'), '{');
  assert.equal(f.run().status, 1);
});

test('CI skips unrelated changes and runs for translation or checker changes', (t) => {
  const f = fixture(t);
  const base = f.commit();
  const workflow = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8');
  const block = workflow.split('      - name: Detect translation changes\n')[1].split('      - if:')[0];
  const script = block.split('        run: |\n')[1].replace(/^ {10}/gm, '');
  const output = path.join(f.root, 'changes-output');
  const detect = (ref) => {
    writeFileSync(output, '');
    const result = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', script], {
      cwd: f.root,
      encoding: 'utf8',
      env: { ...process.env, CHANGE_BASE: ref, GITHUB_OUTPUT: output },
    });
    assert.equal(result.status, 0, result.stderr);
    return readFileSync(output, 'utf8').trim();
  };
  f.write('unrelated.json', { unrelated: true });
  f.commit();
  assert.equal(detect(base), 'relevant=false');
  assert.equal(detect(''), 'relevant=true');
  assert.equal(detect('0000000000000000000000000000000000000000'), 'relevant=true');
  assert.equal(detect('unavailable-commit'), 'relevant=true');
  for (const file of [
    'src/locales/pt-BR/grafana-pathfinder-app.json',
    'scripts/check-i18n.mjs',
    'scripts/lib/i18n-parity.mjs',
    'scripts/tests/i18n-parity.test.mjs',
    '.github/workflows/ci.yml',
    'package.json',
  ]) {
    f.git('reset', '--hard', base);
    mkdirSync(path.dirname(path.join(f.root, file)), { recursive: true });
    writeFileSync(path.join(f.root, file), 'changed\n');
    f.commit();
    assert.equal(detect(base), 'relevant=true', file);
  }
});

test('CLI reports structural counts only after wording-only edits', (t) => {
  const f = fixture(t);
  const key = 'key [review](https://example.invalid) `heading`';
  f.catalog('en-US', { [key]: 'Old' });
  f.catalog('pt-BR', { [key]: 'Tradução' });
  const base = f.commit();
  f.catalog('en-US', {
    [key]: '[review](https://example.invalid) ![image](https://example.invalid/pixel) <img src="pixel"> ```\n# heading',
  });
  const summaryPath = path.join(f.root, 'summary.md');
  const result = spawnSync(process.execPath, ['scripts/check-i18n.mjs'], {
    cwd: f.root,
    encoding: 'utf8',
    env: { ...process.env, GITHUB_ACTIONS: 'true', GITHUB_STEP_SUMMARY: summaryPath, I18N_BASE_REF: base },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'Translation parity: Structural violations: 0.\n');
  assert.equal(
    readFileSync(summaryPath, 'utf8'),
    '## Translation parity\n\n' +
      '| Locale | Structural violations | Empty values |\n' +
      '| --- | ---: | ---: |\n' +
      '| pt-BR | 0 | 0 |\n\n' +
      'Structural violations: 0.\n'
  );
});
