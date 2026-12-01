/** @jest-environment node */

import { spawnSync } from 'child_process';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { runInNewContext } from 'vm';
import { load } from 'js-yaml';

type Inputs = {
  environment: string;
  branch: string;
  'docs-only': boolean;
  'sdk-only-version': string;
  'deploy-sdk-to-dev': boolean;
};

type Workflow = {
  jobs: {
    cd: { with: Record<string, unknown> };
    'update-plugin-version': {
      if: string;
      strategy: { 'fail-fast': boolean; matrix: { environment: string } };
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
  branch: 'main',
  'docs-only': false,
  'sdk-only-version': '',
  'deploy-sdk-to-dev': false,
};

// Evaluate the workflow's boolean/string expressions; actionlint checks GitHub expression syntax.
function evaluate(expression: string, inputs: Inputs, result: string, cancelled = false, environment = '') {
  const code = expression
    .trim()
    .replace(/^\$\{\{\s*|\s*\}\}$/g, '')
    .replace(/inputs\.([a-z][a-z0-9-]*)/g, (_, name: string) => `inputs[${JSON.stringify(name)}]`);
  return runInNewContext(code, {
    inputs,
    needs: { cd: { result } },
    matrix: { environment },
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
  const dispatches: Array<[string, Partial<Inputs>, string, boolean, string[]]> = [
    ['dev main', {}, 'success', false, ['dev']],
    ['ops', { environment: 'ops' }, 'success', false, ['ops']],
    ['production', { environment: 'prod' }, 'success', false, ['dev', 'ops', 'prod']],
    ['dev branch without opt-in', { branch: 'feature' }, 'success', false, []],
    ['dev branch with opt-in', { branch: 'feature', 'deploy-sdk-to-dev': true }, 'success', false, ['dev']],
    ['docs only', { 'docs-only': true }, 'success', false, []],
    ['production docs only', { environment: 'prod', 'docs-only': true }, 'success', false, []],
    ['failed publish', {}, 'failure', false, []],
    ['failed production publish', { environment: 'prod' }, 'failure', false, []],
    ['cancelled publish', { environment: 'prod' }, 'cancelled', true, []],
    ['cancellation after publish', { environment: 'prod' }, 'success', true, []],
    ['SDK-only reuse', { 'sdk-only-version': '3.0.0+test' }, 'skipped', false, ['dev']],
    ['unexpected skipped publish', {}, 'skipped', false, []],
  ];

  it.each(dispatches)('%s selects only the intended backend targets', (_, overrides, result, cancelled, expected) => {
    const inputs = { ...defaults, ...overrides };
    const targets = evaluate(backend.if, inputs, result, cancelled)
      ? evaluate(backend.strategy.matrix.environment, inputs, result)
      : [];
    expect(targets).toEqual(expected);
  });

  it.each(['dev', 'ops', 'prod'])('routes %s to its own template with the published version', (environment) => {
    const trigger = backend.steps.find((step) => step.with?.workflow_template)?.with;
    expect(trigger).toBeDefined();
    expect(evaluate(trigger!.workflow_template, defaults, 'success', false, environment)).toBe(
      `grafana-pathfinder-app${environment === 'dev' ? '' : `-${environment}`}`
    );
    expect(trigger!.parameters).toContain(
      'dockertag=${{ inputs.sdk-only-version || fromJSON(needs.cd.outputs.plugin).version }}'
    );
    expect(trigger!.namespace).toBe('appplugins-cd');
    expect(trigger!.instance).toBe('ops');
  });

  const validationCases: Array<[string, string, boolean, string, boolean]> = [
    ['dev', '3.0.0', false, '', true],
    ['ops', '3.0.0', false, '', true],
    ['prod', '3.0.0', false, '', true],
    ['dev', '3.0.0+test', false, '3.0.0+test', true],
    ['ops', '3.0.0', false, '3.0.0', false],
    ['prod', '3.0.0', false, '3.0.0', false],
    ['dev', '3.0.0', true, '3.0.0', false],
    ['prod', '3.0.0\nother=bad', false, '', false],
    ['dev', '', false, '', false],
  ];

  it.each(validationCases)(
    'validates environment=%s version=%s docs-only=%s reuse=%s',
    (environment, version, docsOnly, reuse, expected) => {
      const script = backend.steps.find((step) => step.run)?.run;
      expect(script).toBeDefined();
      const result = spawnSync('bash', ['-e', '-c', script!], {
        env: {
          ...process.env,
          ENVIRONMENT: environment,
          DOCS_ONLY: String(docsOnly),
          SDK_ONLY_VERSION: reuse,
          PLUGIN_VERSION: version,
        },
      });
      expect(result.error).toBeUndefined();
      expect(result.status === 0).toBe(expected);
    }
  );

  it('keeps frontend auto-merge and independent backend submissions', () => {
    expect(workflow.jobs.cd.with['auto-merge-environments']).toBe('dev,ops');
    expect(backend.strategy['fail-fast']).toBe(false);
  });
});
