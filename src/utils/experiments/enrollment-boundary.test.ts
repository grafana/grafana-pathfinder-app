import * as fs from 'fs';
import * as path from 'path';

const SRC_ROOT = path.resolve(__dirname, '..', '..');
function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(abs, out);
    } else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
      out.push(abs);
    }
  }
  return out;
}

const referencingFiles = (symbol: string) =>
  walk(SRC_ROOT)
    .filter((abs) => fs.readFileSync(abs, 'utf8').includes(symbol))
    .map((abs) => path.relative(SRC_ROOT, abs).split(path.sep).join('/'))
    .sort();

describe('SDK experiment enrollment boundaries', () => {
  const PINNED: Record<string, string[]> = {
    startAutoOpenGuideExperiment: ['module.tsx', 'utils/experiments/auto-open-guide/index.ts'],
    ONBOARDING_EXPLORING_EXPERIMENT_FLAG: [
      'utils/experiments/active-experiments.ts',
      'constants/auto-open-guide-experiment.ts',
      'utils/experiments/auto-open-guide/index.ts',
    ],
    startHelpButtonExperiment: ['module.tsx', 'utils/experiments/help-button-attention/index.ts'],
    HELP_BUTTON_EXPERIMENT_FLAG: [
      'constants/help-button-experiment.ts',
      'utils/experiments/help-button-attention/index.ts',
    ],
  };

  it.each(Object.entries(PINNED))('%s is referenced only from its pinned files', (symbol, allowed) => {
    expect(referencingFiles(symbol)).toEqual([...allowed].sort());
  });
});
