import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '../..');
const activeDocs = [
  'AGENTS.md',
  'CLAUDE.md',
  'README.md',
  'CONTRIBUTING.md',
  'docs/developer',
  'docs/sources',
  '.cursor',
  '.claude/skills',
];

function invalidPackages(line: string): string[] {
  const commands = line.matchAll(/\bnpx\s+(?:(?:--yes|-y)\s+)?(pathfinder-[\w-]+(?:@[^\s`"'\\]+)?)/g);
  return [...commands].map((match) => match[1]!).filter((name) => !/^pathfinder-cli@.+/.test(name));
}

it('uses the published, version-qualified CLI package in current instructions and command examples', () => {
  const files = execFileSync('git', ['ls-files', '-z', '--', ...activeDocs], { cwd: root, encoding: 'utf8' });
  const invalid: string[] = [];
  for (const file of files.split('\0').filter((name) => /\.mdc?$/.test(name))) {
    const absolute = path.join(root, file);
    if (existsSync(absolute)) {
      readFileSync(absolute, 'utf8')
        .split('\n')
        .forEach((line, index) => {
          for (const name of invalidPackages(line)) {
            invalid.push(`${file}:${index + 1}: use npx pathfinder-cli@<version> in place of npx ${name}`);
          }
        });
    }
  }
  expect(invalid).toEqual([]);
});

it('distinguishes the package name and version from subcommands and unrelated packages', () => {
  expect(invalidPackages('npx -y pathfinder-example; npx pathfinder-cli e2e')).toEqual([
    'pathfinder-example',
    'pathfinder-cli',
  ]);
  expect(invalidPackages('npx --yes pathfinder-cli@latest e2e; npx jest; npx pathfinder-cli@<version> mcp')).toEqual(
    []
  );
});
