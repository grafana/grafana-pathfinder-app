#!/usr/bin/env node
// Fails when the committed outputs of `npm run generate:kinds` differ from what kinds/ generates.
// Regenerates in place, so on failure the working tree already holds the fix to commit.

import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUTPUTS = ['pkg/generated', 'src/app-sdk-manifest.json'];

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', ...options });
  if (result.error) {
    console.error(`Could not run ${command}: ${result.error.message}`);
    process.exit(1);
  }
  return result;
}

const generate = run(process.execPath, ['./.config/app-sdk/generate-kinds.mjs'], { stdio: 'inherit' });
if (generate.status !== 0) {
  console.error('Generation failed, so drift could not be checked.');
  process.exit(generate.status ?? 1);
}

const status = run('git', ['status', '--porcelain', '--untracked-files=all', '--', ...OUTPUTS]);
if (status.status !== 0) {
  console.error(status.stderr);
  process.exit(status.status ?? 1);
}

if (status.stdout.trim() === '') {
  console.log('Generated kind outputs match kinds/.');
  process.exit(0);
}

console.error('Generated kind outputs differ from what kinds/ generates:');
console.error();
console.error(status.stdout.trimEnd());
console.error();
run('git', ['--no-pager', 'diff', '--stat', '--', ...OUTPUTS], { stdio: 'inherit' });
console.error();
console.error('Run `npm run generate:kinds` and commit the result. Never edit these files by hand.');
process.exit(1);
