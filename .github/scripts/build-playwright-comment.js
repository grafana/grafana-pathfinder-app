const fs = require('fs');
const path = require('path');

const reportsDir = 'all-reports';

function readSummary(file) {
  const content = fs.readFileSync(file, 'utf8');
  const value = (key) => (content.match(new RegExp(`^${key}=(.*)$`, 'm')) || [])[1]?.trim() || '';
  return {
    image: value('GRAFANA_IMAGE'),
    version: value('GRAFANA_VERSION'),
    outcome: value('OUTPUT'),
  };
}

function findSummaries(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return findSummaries(full);
    }
    return entry.name === 'summary.txt' ? [full] : [];
  });
}

function main() {
  if (!fs.existsSync(reportsDir) || !fs.statSync(reportsDir).isDirectory()) {
    console.error(`No reports directory found at "${reportsDir}"`);
    process.exit(1);
  }

  // A cancelled or timed-out shard uploads no summary, so an image passes only when
  // every expected shard reported success.
  const shardTotal = Number(process.env.E2E_SHARD_TOTAL || 1);
  const byImage = new Map();
  for (const summary of findSummaries(reportsDir).map(readSummary)) {
    const key = `${summary.image}@${summary.version}`;
    const seen = byImage.get(key) ?? { ...summary, successes: 0, failed: false };
    byImage.set(key, {
      ...seen,
      successes: seen.successes + (summary.outcome === 'success' ? 1 : 0),
      failed: seen.failed || summary.outcome !== 'success',
    });
  }

  const rows = [...byImage.values()]
    .sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }))
    .map(({ image, version, successes, failed }) => {
      const passed = !failed && successes >= shardTotal;
      return `| ${image} | ${version} | ${passed ? '✅' : '❌'} |`;
    });

  const table = [
    '### Playwright test results',
    '| Image name | Version | Result |',
    '|:---------- |:------- |:------: |',
    ...rows,
  ].join('\n');

  console.log(table);
}

main();
