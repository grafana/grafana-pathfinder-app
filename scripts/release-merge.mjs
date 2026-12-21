import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';

const repo = 'grafana/grafana-pathfinder-app';

function git(...args) {
  return execFileSync('git', ['--no-replace-objects', ...args], { encoding: 'utf8' }).trim();
}

function gh(...args) {
  return execFileSync('gh', [...args, '--repo', repo], {
    encoding: 'utf8',
    env: { ...process.env, GH_HOST: 'github.com', GH_PROMPT_DISABLED: '1' },
  });
}

function fetchCommit(ref) {
  // Background fetches can overwrite FETCH_HEAD between the fetch and the ancestry check.
  const snapshot = `refs/release-merge/${randomUUID()}`;
  git(
    'fetch',
    '--no-write-fetch-head',
    '--no-tags',
    '--no-recurse-submodules',
    `https://github.com/${repo}.git`,
    `${ref}:${snapshot}`
  );
  try {
    return git('rev-parse', '--verify', `${snapshot}^{commit}`);
  } finally {
    git('update-ref', '-d', snapshot);
  }
}

function checkAncestor(commit, target, message) {
  try {
    git('merge-base', '--is-ancestor', commit, target);
  } catch {
    throw new Error(`${message} (commit ${commit}, target ${target})`);
  }
}

function checkResult(check) {
  if (check.__typename === 'StatusContext') {
    return check.state;
  }
  return check.status === 'COMPLETED' ? check.conclusion : 'PENDING';
}

function main([number, option, expectedHead, ...extra]) {
  const dryRun = option === '--dry-run' && expectedHead === undefined;
  const pinned = option === '--sha' && /^[0-9a-f]{40}$/.test(expectedHead);
  if (!/^[1-9]\d*$/.test(number) || (!dryRun && !pinned) || extra.length) {
    throw new Error('Usage: npm run release:merge -- <PR number> (--dry-run | --sha <full PR head SHA from dry run>)');
  }
  const fields = 'state,isDraft,isCrossRepository,baseRefName,headRefName,headRefOid,reviewDecision,statusCheckRollup';
  const pr = JSON.parse(gh('pr', 'view', number, '--json', fields));
  const tag = /^release\/(v\d+\.\d+\.\d+)$/.exec(pr.headRefName)?.[1];
  if (
    !tag ||
    pr.isCrossRepository !== false ||
    pr.baseRefName !== 'main' ||
    pr.state !== 'OPEN' ||
    pr.isDraft !== false
  ) {
    throw new Error('Expected an open, non-draft release/vX.Y.Z PR from this repository into main.');
  }
  if (pr.reviewDecision !== 'APPROVED' || !/^[0-9a-f]{40}$/.test(pr.headRefOid)) {
    throw new Error('Expected an approved PR with a valid head SHA.');
  }
  if (pinned && expectedHead !== pr.headRefOid) {
    throw new Error('PR head changed since confirmation. Review the new commit and repeat --dry-run.');
  }
  const results = pr.statusCheckRollup.map(checkResult);
  if (!results.includes('SUCCESS') || results.some((result) => !['SUCCESS', 'SKIPPED', 'NEUTRAL'].includes(result))) {
    throw new Error('PR checks must pass. Inspect gh pr checks ' + number);
  }

  const release = JSON.parse(gh('release', 'view', tag, '--json', 'tagName,isDraft,publishedAt'));
  if (release.tagName !== tag || release.isDraft !== false || !release.publishedAt) {
    throw new Error(`Expected a published GitHub release for ${tag}.`);
  }
  const tagged = fetchCommit(`refs/tags/${tag}`);
  const head = fetchCommit(`refs/pull/${number}/head`);
  if (head !== pr.headRefOid) {
    throw new Error('PR head changed. Review the new commit before retrying.');
  }
  if (JSON.parse(git('show', `${tagged}:package.json`)).version !== tag.slice(1)) {
    throw new Error(`Package version at ${tag} does not match the release.`);
  }
  checkAncestor(tagged, head, `${tag} is missing from the reviewed head`);
  console.log(`PR #${number} at ${head} includes ${tag} at ${tagged}.`);
  if (dryRun || process.env.npm_config_dry_run === 'true') {
    console.log('Dry run. No merge requested. Confirm production acceptance before merging.');
    console.log(`npm run release:merge -- ${number} --sha ${head}`);
    return;
  }

  gh('pr', 'merge', number, '--merge', '--match-head-commit', expectedHead);
  try {
    const merged = fetchCommit('refs/heads/main');
    checkAncestor(tagged, merged, `${tag} is missing from main`);
    checkAncestor(head, merged, 'Reviewed head is missing from main');
    console.log(`Verified ${tag} and reviewed head on main at ${merged}.`);
  } catch (error) {
    throw new Error(
      `Merge requested but verification failed. Inspect PR #${number} and main before retrying. Never move ${tag}. ${error.message}`
    );
  }
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
