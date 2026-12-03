import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const VERSION_TAG = /^v\d+\.\d+\.\d+$/;
const RELEASE_TITLE_PREFIX = 'Release ';
const GUARD_JOB_NAME = 'Check release ref';
// A run this guard stopped never reached the build, so it must not block the real release.
const STOPPED_BEFORE_BUILD = ['failure', 'cancelled', 'skipped'];

/**
 * A version without a commit suffix must only ever be built once, from one commit. Shared CD drops
 * the suffix for release references, so this decides which dispatches may be one.
 */
export function checkRelease({ refType, refName, environment, docsOnly, packageVersion, priorRuns }) {
  if (docsOnly) {
    return [];
  }
  if (refType !== 'tag') {
    if (VERSION_TAG.test(refName)) {
      return [`Branch ${refName} is named like a release tag, so its build would carry no commit suffix. Rename it.`];
    }
    return environment === 'prod'
      ? [
          `Production releases are cut from a version tag, not from ${refName}. ` +
            `Tag the release commit as v${packageVersion}, push the tag, and select it in "Use workflow from".`,
        ]
      : [];
  }

  const errors = [];
  if (!VERSION_TAG.test(refName)) {
    errors.push(`${refName} is not a release tag. Release tags look like v${packageVersion}.`);
  } else if (refName !== `v${packageVersion}`) {
    errors.push(
      `Tag ${refName} points at a commit whose package.json version is ${packageVersion}. ` +
        `Tag the commit that carries the version bump.`
    );
  }
  if (environment !== 'prod') {
    errors.push(
      `A version tag is released once, with environment=prod, which rolls through dev, ops, canary and prod. ` +
        `To try a build in ${environment} first, dispatch its branch: branch builds get a unique +<commit> version.`
    );
  }
  const previous = priorRuns.filter(
    (run) => run.display_title?.startsWith(RELEASE_TITLE_PREFIX) && !STOPPED_BEFORE_BUILD.includes(run.guard_conclusion)
  );
  if (previous.length > 0) {
    errors.push(
      `${refName} was already built by ${previous.map((run) => run.html_url).join(', ')}. ` +
        `A second build of the same version replaces the files that running stacks verify against. ` +
        `Re-run the failed jobs in that run, or recover its Argo rollout. To ship a change, release a new version.`
    );
  }
  return errors;
}

async function listRunsForRef({ apiUrl, repository, workflowFile, refName, runId, token }) {
  const url = new URL(`${apiUrl}/repos/${repository}/actions/workflows/${workflowFile}/runs`);
  url.searchParams.set('branch', refName);
  url.searchParams.set('event', 'workflow_dispatch');
  url.searchParams.set('per_page', '100');
  const response = await fetch(url, {
    headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    throw new Error(`Could not list earlier runs for ${refName}: HTTP ${response.status}`);
  }
  const { workflow_runs: runs } = await response.json();
  const others = runs.filter((run) => String(run.id) !== String(runId));
  return Promise.all(
    others.map(async (run) => ({
      ...run,
      guard_conclusion: await guardConclusion({ apiUrl, repository, runId: run.id, token }),
    }))
  );
}

async function guardConclusion({ apiUrl, repository, runId, token }) {
  const response = await fetch(`${apiUrl}/repos/${repository}/actions/runs/${runId}/jobs?per_page=100`, {
    headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    throw new Error(`Could not read the jobs of run ${runId}: HTTP ${response.status}`);
  }
  const { jobs } = await response.json();
  return jobs.find((job) => job.name === GUARD_JOB_NAME)?.conclusion ?? null;
}

async function main(env) {
  const refType = env.GITHUB_REF_TYPE;
  const refName = env.GITHUB_REF_NAME;
  const docsOnly = env.RELEASE_DOCS_ONLY === 'true';
  const packageVersion = JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).version;
  const priorRuns =
    refType !== 'tag' || docsOnly
      ? []
      : env.RELEASE_GUARD_PRIOR_RUNS
        ? JSON.parse(env.RELEASE_GUARD_PRIOR_RUNS)
        : await listRunsForRef({
            apiUrl: env.GITHUB_API_URL,
            repository: env.GITHUB_REPOSITORY,
            workflowFile: 'publish.yml',
            refName,
            runId: env.GITHUB_RUN_ID,
            token: env.GITHUB_TOKEN,
          });

  const errors = checkRelease({
    refType,
    refName,
    environment: env.RELEASE_ENVIRONMENT,
    docsOnly,
    packageVersion,
    priorRuns,
  });
  for (const error of errors) {
    console.error(`::error::${error}`);
  }
  if (errors.length > 0) {
    process.exitCode = 1;
  } else {
    console.log(`${refName} may publish ${packageVersion} to ${env.RELEASE_ENVIRONMENT}.`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main(process.env);
}
