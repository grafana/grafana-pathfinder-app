/** @jest-environment node */

import { spawnSync } from 'child_process';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { runInNewContext } from 'vm';
import { load } from 'js-yaml';

type Inputs = {
  environment: string;
  'docs-only': boolean;
  'frontend-only': boolean;
};

type Workflow = {
  'run-name': string;
  on: { workflow_dispatch: { inputs: Record<string, { default?: unknown }> } };
  jobs: {
    'release-guard': { name: string; steps: Array<{ run?: string; if?: string }> };
    cd: {
      if?: string;
      needs: string;
      with: Record<string, unknown> & { branch: string; 'release-reference-regex': string };
    };
    'update-plugin-version': {
      if: string;
      strategy?: unknown;
      steps: Array<{
        run?: string;
        with?: { workflow_template: string; parameters: string; namespace: string; instance: string };
      }>;
    };
  };
};

const workflow = load(readFileSync(resolve(__dirname, '../../.github/workflows/publish.yml'), 'utf8')) as Workflow;
const backend = workflow.jobs['update-plugin-version'];
const defaults: Inputs = {
  environment: 'dev',
  'docs-only': false,
  'frontend-only': false,
};

// Evaluate the workflow's boolean/string expressions; actionlint checks GitHub expression syntax.
function evaluate(expression: string, inputs: Inputs, result: string, cancelled = false, ref = 'main') {
  const code = expression
    .trim()
    .replace(/^\$\{\{\s*|\s*\}\}$/g, '')
    // GitHub expression strings have no escapes, so keep each backslash literal.
    .replace(/\\/g, '\\\\')
    .replace(/inputs\.([a-z][a-z0-9-]*)/g, (_, name: string) => `inputs[${JSON.stringify(name)}]`);
  return runInNewContext(code, {
    inputs,
    github: { ref_name: ref, ref_type: /^v\d/.test(ref) ? 'tag' : 'branch', actor: 'octocat' },
    needs: { cd: { result } },
    cancelled: () => cancelled,
    fromJSON: JSON.parse,
    format: (value: string, ...args: string[]) =>
      value.replace(/\{(\d+)\}/g, (_, index: string) => {
        const argument = args[Number(index)];
        if (argument === undefined) {
          throw new Error(`Missing format argument ${index}`);
        }
        return argument;
      }),
  });
}

describe('SDK release workflow', () => {
  const trigger = backend.steps.find((step) => step.with?.workflow_template)?.with;
  const dispatches: Array<[string, Partial<Inputs>, string, boolean, string | null, string]> = [
    ['dev main', {}, 'success', false, 'grafana-pathfinder-app', 'main'],
    ['dev branch', {}, 'success', false, 'grafana-pathfinder-app', 'codex/release-v3-sdk'],
    ['ops branch', { environment: 'ops' }, 'success', false, 'grafana-pathfinder-app-ops', 'codex/release-v3-sdk'],
    ['production tag', { environment: 'prod' }, 'success', false, 'grafana-pathfinder-app-release', 'v3.2.0'],
    ['docs only', { 'docs-only': true }, 'success', false, null, 'main'],
    ['production docs only', { environment: 'prod', 'docs-only': true }, 'success', false, null, 'main'],
    ['dev frontend only', { 'frontend-only': true }, 'success', false, null, 'main'],
    ['production frontend only', { environment: 'prod', 'frontend-only': true }, 'success', false, null, 'v3.2.0'],
    ['failed publish', {}, 'failure', false, null, 'main'],
    ['failed production publish', { environment: 'prod' }, 'failure', false, null, 'v3.2.0'],
    ['cancelled publish', { environment: 'prod' }, 'cancelled', true, null, 'v3.2.0'],
    ['cancellation after publish', { environment: 'prod' }, 'success', true, null, 'v3.2.0'],
    ['unexpected skipped publish', {}, 'skipped', false, null, 'main'],
  ];

  it.each(dispatches)('%s starts one backend rollout at most', (_, overrides, result, cancelled, expected, ref) => {
    const inputs = { ...defaults, ...overrides };
    const template = evaluate(backend.if, inputs, result, cancelled, ref)
      ? evaluate(trigger!.workflow_template, inputs, result, cancelled, ref)
      : null;
    expect(template).toBe(expected);
  });

  it('submits a single backend run so waves cannot start out of order', () => {
    expect(backend.strategy).toBeUndefined();
    expect(backend.steps.filter((step) => step.with?.workflow_template)).toHaveLength(1);
  });

  it.each(['main', 'codex/release-v3-sdk', 'v3.0.0'])('builds the selected workflow ref %s', (ref) => {
    expect(evaluate(workflow.jobs.cd.with.branch, defaults, 'success', false, ref)).toBe(ref);
  });

  it('defaults to deploying both frontend and backend', () => {
    expect(workflow.on.workflow_dispatch.inputs['frontend-only']?.default).toBe(false);
    expect(evaluate(backend.if, defaults, 'success')).toBe(true);
  });

  it.each(['dev', 'ops', 'prod'])('frontend-only still publishes to %s', (environment) => {
    const inputs = { ...defaults, environment, 'frontend-only': true };
    const publish = workflow.jobs.cd.if ? evaluate(workflow.jobs.cd.if, inputs, 'success') : true;
    expect(publish).toBe(true);
  });

  it('passes the published version to the appplugins-cd namespace on ops Argo', () => {
    expect(trigger!.parameters).toContain('dockertag=${{ fromJSON(needs.cd.outputs.plugin).version }}');
    expect(trigger!.namespace).toBe('appplugins-cd');
    expect(trigger!.instance).toBe('ops');
  });

  const validationCases: Array<[string, boolean]> = [
    ['3.0.0', true],
    ['3.0.0+test', true],
    ['3.0.0-rc.1', true],
    ['3.0.0\nother=bad', false],
    ['', false],
    ['latest', false],
  ];

  it.each(validationCases)('validates published version %s', (version, expected) => {
    const script = backend.steps.find((step) => step.run)?.run;
    expect(script).toBeDefined();
    const result = spawnSync('bash', ['-e', '-c', script!], {
      env: {
        ...process.env,
        PLUGIN_VERSION: version,
      },
    });
    expect(result.error).toBeUndefined();
    expect(result.status === 0).toBe(expected);
  });

  it('keeps frontend auto-merge for dev and ops', () => {
    expect(workflow.jobs.cd.with['auto-merge-environments']).toBe('dev,ops');
  });

  describe('release reference', () => {
    const releaseRegex = (inputs: Inputs) =>
      new RegExp(evaluate(workflow.jobs.cd.with['release-reference-regex'], inputs, 'success'));

    it.each([
      ['v3.2.0', true],
      ['main', false],
      ['codex/release-v3-sdk', false],
      ['v3.2.0-hotfix', false],
      ['release/v3.2.0', false],
    ])('a build from %s is unsuffixed: %s', (ref, expected) => {
      expect(releaseRegex(defaults).test(ref)).toBe(expected);
    });

    it('still publishes docs from main', () => {
      expect(releaseRegex({ ...defaults, 'docs-only': true }).test('main')).toBe(true);
    });

    it('publishes only after the guard passes', () => {
      expect(workflow.jobs.cd.needs).toBe('release-guard');
      expect(workflow.jobs['release-guard'].steps.some((step) => step.run === 'node scripts/release-guard.mjs')).toBe(
        true
      );
    });

    // release-guard.mjs counts earlier runs of a tag by this prefix.
    it.each([
      [false, 'Release v3.2.0 to prod by @octocat'],
      [true, 'Publish docs from main to prod by @octocat'],
    ])('names a docs-only=%s run so the guard can tell them apart', (docsOnly, expected) => {
      const inputs = { ...defaults, environment: 'prod', 'docs-only': docsOnly };
      const name = workflow['run-name'].replace(/\$\{\{.*?\}\}/g, (expression) =>
        String(evaluate(expression, inputs, 'success', false, docsOnly ? 'main' : 'v3.2.0'))
      );
      expect(name).toBe(expected);
    });
  });

  describe('release guard', () => {
    const { version } = JSON.parse(readFileSync(resolve(__dirname, '../../package.json'), 'utf8')) as {
      version: string;
    };
    const tag = `v${version}`;
    const earlier = (title: string, guardConclusion: string | null = 'success') => [
      { display_title: title, html_url: 'https://example.test/runs/1', guard_conclusion: guardConclusion },
    ];

    function guard(refType: string, refName: string, environment: string, docsOnly = false, priorRuns: unknown = []) {
      const result = spawnSync('node', [resolve(__dirname, '../../scripts/release-guard.mjs')], {
        encoding: 'utf8',
        env: {
          PATH: process.env.PATH,
          GITHUB_REF_TYPE: refType,
          GITHUB_REF_NAME: refName,
          RELEASE_ENVIRONMENT: environment,
          RELEASE_DOCS_ONLY: String(docsOnly),
          RELEASE_GUARD_PRIOR_RUNS: JSON.stringify(priorRuns),
        },
      });
      expect(result.error).toBeUndefined();
      return { passed: result.status === 0, output: result.stderr };
    }

    it.each([
      ['a branch to dev', 'branch', 'main', 'dev'],
      ['a branch to ops', 'branch', 'codex/release-v3-sdk', 'ops'],
      ['the version tag to prod', 'tag', tag, 'prod'],
    ])('allows %s', (_, refType, refName, environment) => {
      expect(guard(refType, refName, environment)).toEqual({ passed: true, output: '' });
    });

    it.each([
      ['main to prod', 'branch', 'main', 'prod', 'cut from a version tag'],
      ['a tag for another version', 'tag', 'v0.0.1', 'prod', `package.json version is ${version}`],
      ['a tag that is not a version', 'tag', 'nightly', 'prod', 'is not a release tag'],
      ['the version tag to dev only', 'tag', tag, 'dev', 'released once, with environment=prod'],
      ['a branch named like a tag', 'branch', tag, 'dev', 'named like a release tag'],
    ])('rejects %s', (_, refType, refName, environment, message) => {
      const result = guard(refType, refName, environment);
      expect(result.passed).toBe(false);
      expect(result.output).toContain(message);
    });

    it('rejects a second build of a released tag, whatever the first run concluded', () => {
      const result = guard('tag', tag, 'prod', false, earlier(`Release ${tag} to prod by @octocat`));
      expect(result.passed).toBe(false);
      expect(result.output).toContain('https://example.test/runs/1');
    });

    it.each(['success', null])('counts an earlier run whose guard concluded %s, as it may have built', (conclusion) => {
      expect(guard('tag', tag, 'prod', false, earlier(`Release ${tag} to prod by @octocat`, conclusion)).passed).toBe(
        false
      );
    });

    it.each([
      ['a dev dispatch of the tag that the guard rejected', `Release ${tag} to dev by @octocat`, 'failure'],
      ['a prod dispatch cancelled in the guard', `Release ${tag} to prod by @octocat`, 'cancelled'],
    ])('does not let %s block the release', (_, title, conclusion) => {
      expect(guard('tag', tag, 'prod', false, earlier(title, conclusion)).passed).toBe(true);
    });

    // release-guard.mjs finds its own job in earlier runs by this name.
    it('keeps the job name the guard looks up', () => {
      expect(workflow.jobs['release-guard'].name).toBe('Check release ref');
    });

    it('ignores earlier docs-only runs of the tag', () => {
      expect(guard('tag', tag, 'prod', false, earlier(`Publish docs from ${tag} to prod by @octocat`)).passed).toBe(
        true
      );
    });

    it('lets docs publish from a tag that was already released', () => {
      expect(guard('tag', tag, 'prod', true, earlier(`Release ${tag} to prod by @octocat`)).passed).toBe(true);
    });
  });
});
