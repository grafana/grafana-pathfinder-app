const fs = require('fs');

const JOB_NAME = /^e2e test (.+)@(.+) \(shard (\d+)\)$/;

function parseJobs(content) {
  return content
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line));
}

function buildRows(jobs, shardTotal) {
  const byImage = new Map();
  for (const job of jobs) {
    const match = JOB_NAME.exec(job.name || '');
    if (!match) {
      continue;
    }
    const [, image, version, shard] = match;
    const key = `${image}@${version}`;
    const seen = byImage.get(key) ?? { image, version, passedShards: new Set() };
    if (job.conclusion === 'success') {
      seen.passedShards.add(Number(shard));
    }
    byImage.set(key, seen);
  }

  // A cancelled, skipped, or missing shard is a failure: an image passes only when every shard succeeded.
  return [...byImage.values()]
    .sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }))
    .map(({ image, version, passedShards }) => {
      const passed = passedShards.size >= shardTotal;
      return `| ${image} | ${version} | ${passed ? '✅' : '❌'} |`;
    });
}

function buildTable(jobs, shardTotal) {
  const rows = buildRows(jobs, shardTotal);
  if (rows.length === 0) {
    return '';
  }
  return [
    '### Playwright test results',
    '| Image name | Version | Result |',
    '|:---------- |:------- |:------: |',
    ...rows,
  ].join('\n');
}

function main() {
  const jobsFile = process.env.E2E_JOBS_FILE;
  if (!jobsFile || !fs.existsSync(jobsFile)) {
    console.error(`No jobs file found at "${jobsFile}"`);
    process.exit(1);
  }
  const shardTotal = Number(process.env.E2E_SHARD_TOTAL || 1);
  const table = buildTable(parseJobs(fs.readFileSync(jobsFile, 'utf8')), shardTotal);
  if (table) {
    console.log(table);
  }
}

if (require.main === module) {
  main();
}

module.exports = { buildTable, parseJobs };
