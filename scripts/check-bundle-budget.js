const fs = require('node:fs');

const ENTRY_BUDGET_BYTES = 100_000;

function initialJavaScriptBytes(stats) {
  if (stats.errors?.length) {
    throw new Error('Cannot check the bundle budget: webpack reported build errors');
  }
  const entries = Object.values(stats.entrypoints ?? {});
  if (!entries.length) {
    throw new Error('Cannot check the bundle budget: no entrypoints found');
  }
  const assets = new Map();
  for (const entry of entries) {
    for (const asset of entry.assets ?? []) {
      if (!/\.js(?:\?|$)/.test(asset.name)) {
        continue;
      }
      if (!Number.isFinite(asset.size) || asset.size < 0) {
        throw new Error(`Missing or invalid size for ${asset.name}`);
      }
      assets.set(asset.name, asset.size);
    }
  }
  if (!assets.size) {
    throw new Error('Cannot check the bundle budget: no initial JavaScript assets found');
  }
  return [...assets.values()].reduce((total, size) => total + size, 0);
}

function enforceBundleBudget(bytes) {
  if (bytes >= ENTRY_BUDGET_BYTES) {
    throw new Error(`Initial JavaScript is ${bytes} bytes; must be below ${ENTRY_BUDGET_BYTES} bytes`);
  }
  return bytes;
}

function checkBundleBudget(stats) {
  return enforceBundleBudget(initialJavaScriptBytes(stats));
}

function readBaselineBytes(filename) {
  if (!filename) {
    return null;
  }

  try {
    return initialJavaScriptBytes(JSON.parse(fs.readFileSync(filename, 'utf8')));
  } catch {
    console.warn('Main bundle stats are invalid or unreadable. Enforcing the absolute budget without a baseline.');
    return null;
  }
}

if (require.main === module) {
  try {
    const [, , statsFile, baselineFile] = process.argv;
    const initialJsBytes = initialJavaScriptBytes(JSON.parse(fs.readFileSync(statsFile, 'utf8')));
    const mainInitialJsBytes = readBaselineBytes(baselineFile);

    console.log(
      JSON.stringify({
        event: 'bundle_stats',
        initialJsBytes,
        mainInitialJsBytes,
        deltaBytes: mainInitialJsBytes === null ? null : initialJsBytes - mainInitialJsBytes,
        budgetBytes: ENTRY_BUDGET_BYTES,
        withinBudget: initialJsBytes < ENTRY_BUDGET_BYTES,
      })
    );
    if (process.env.GITHUB_OUTPUT) {
      fs.appendFileSync(process.env.GITHUB_OUTPUT, `baseline-available=${mainInitialJsBytes !== null}\n`);
    }
    enforceBundleBudget(initialJsBytes);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { checkBundleBudget };
