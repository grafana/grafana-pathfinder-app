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
  on: { workflow_dispatch: { inputs: Record<string, { default?: unknown }> } };
  jobs: {
    cd: { if?: string; with: Record<string, unknown> & { branch: string } };
  } & Record<
    `backend-${string}`,
    {
      if: string;
      needs: string | string[];
      environment?: string;
      env: { TARGET: string };
      steps: Array<{
        run?: string;
        with?: { workflow_template: string; parameters: string; namespace: string; instance: string };
      }>;
    }
  >;
};

const workflow = load(readFileSync(resolve(__dirname, '../../.github/workflows/publish.yml'), 'utf8')) as Workflow;
const backend = workflow.jobs['backend-dev'];
const defaults: Inputs = {
  environment: 'dev',
  'docs-only': false,
  'frontend-only': false,
};

// Evaluate the workflow's boolean/string expressions; actionlint checks GitHub expression syntax.
function evaluate(
  expression: string,
  inputs: Inputs,
  result: string,
  cancelled = false,
  environment = '',
  ref = 'main',
  devResult = 'success'
) {
  const code = expression
    .trim()
    .replaceAll('needs.backend-dev', "needs['backend-dev']")
    .replace(/^\$\{\{\s*|\s*\}\}$/g, '')
    .replace(/inputs\.([a-z][a-z0-9-]*)/g, (_, name: string) => `inputs[${JSON.stringify(name)}]`);
  return runInNewContext(code, {
    inputs,
    github: { ref_name: ref },
    needs: { cd: { result }, 'backend-dev': { result: devResult } },
    env: { TARGET: environment },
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
  const dispatches: Array<[string, Partial<Inputs>, string, boolean, string[], string]> = [
    ['dev main', {}, 'success', false, ['dev'], 'main'],
    ['ops', { environment: 'ops' }, 'success', false, ['ops'], 'main'],
    ['production', { environment: 'prod' }, 'success', false, ['dev', 'ops', 'prod'], 'main'],
    ['dev branch', {}, 'success', false, ['dev'], 'codex/release-v3-sdk'],
    ['ops branch', { environment: 'ops' }, 'success', false, ['ops'], 'codex/release-v3-sdk'],
    ['docs only', { 'docs-only': true }, 'success', false, [], 'main'],
    ['ops docs only', { environment: 'ops', 'docs-only': true }, 'success', false, [], 'main'],
    ['production docs only', { environment: 'prod', 'docs-only': true }, 'success', false, [], 'main'],
    ['dev frontend only', { 'frontend-only': true }, 'success', false, [], 'main'],
    ['ops frontend only', { environment: 'ops', 'frontend-only': true }, 'success', false, [], 'main'],
    ['production frontend only', { environment: 'prod', 'frontend-only': true }, 'success', false, [], 'main'],
    ['failed publish', {}, 'failure', false, [], 'main'],
    ['failed production publish', { environment: 'prod' }, 'failure', false, [], 'main'],
    ['cancelled publish', { environment: 'prod' }, 'cancelled', true, [], 'main'],
    ['cancellation after publish', { environment: 'prod' }, 'success', true, [], 'main'],
    ['unexpected skipped publish', {}, 'skipped', false, [], 'main'],
  ];

  it.each(dispatches)(
    '%s selects only the intended backend targets',
    (_, overrides, result, cancelled, expected, ref) => {
      const inputs = { ...defaults, ...overrides };
      const published = result === 'success' && !cancelled;
      const dev = published && evaluate(backend.if, inputs, result);
      const ops = evaluate(
        workflow.jobs['backend-ops'].if,
        inputs,
        result,
        cancelled,
        '',
        ref,
        dev ? 'success' : 'skipped'
      );
      const prod = ops && evaluate(workflow.jobs['backend-prod'].if, inputs, result);
      const targets = [dev && 'dev', ops && 'ops', prod && 'prod'].filter(Boolean);
      expect(targets).toEqual(expected);
    }
  );

  it.each(['main', 'codex/release-v3-sdk', 'v3.0.0'])('builds the selected workflow ref %s', (ref) => {
    expect(evaluate(workflow.jobs.cd.with.branch, defaults, 'success', false, '', ref)).toBe(ref);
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

  it.each(['dev', 'ops', 'prod'])('routes %s to its own template with the published version', (environment) => {
    const job = workflow.jobs[`backend-${environment}`];
    expect(job.env.TARGET).toBe(environment);
    const trigger = job.steps.find((step) => step.with?.workflow_template)?.with;
    expect(trigger).toBeDefined();
    expect(evaluate(trigger!.workflow_template, defaults, 'success', false, environment)).toBe(
      `grafana-pathfinder-app${environment === 'dev' ? '' : `-${environment}`}`
    );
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

  it('requires verification before each promotion', () => {
    const ops = workflow.jobs['backend-ops'];
    const prod = workflow.jobs['backend-prod'];
    expect(backend.needs).toBe('cd');
    expect(ops.needs).toEqual(['cd', 'backend-dev']);
    expect(ops.environment).toBe('verify-dev-backend');
    expect(prod.needs).toEqual(['cd', 'backend-ops']);
    expect(prod.environment).toBe('verify-ops-backend');
    for (const result of ['failure', 'cancelled', 'skipped']) {
      expect(evaluate(ops.if, { ...defaults, environment: 'prod' }, 'success', false, '', 'main', result)).toBe(false);
    }
    expect(workflow.jobs.cd.with['auto-merge-environments']).toBe('dev,ops');
  });
});
