import * as fs from 'fs';
import * as path from 'path';

import { contextOf, sidecarOf } from '../../../test-utils/sidecar-check-context';
import { createTmpDir, sidecarJson, writePackage } from '../../../test-utils/sidecar-package-fixture';
import type { ContentJson } from '../../../types/package.types';
import { validatePackage } from '../../validate-package';
import { textDependentSelectorCheck } from './text-dependent-selector';

type Loose = Record<string, any>;

const guide = (blocks: Loose[]) => ({ id: 'guide', title: 'Guide', blocks }) as unknown as ContentJson;
const run = (blocks: Loose[]) =>
  textDependentSelectorCheck.run(contextOf([sidecarOf('ja')], { content: guide(blocks) }));
const paths = (blocks: Loose[]) => run(blocks).map((finding) => finding.path);
const button = (reftarget: string): Loose => ({ type: 'interactive', action: 'button', reftarget, content: 'Click.' });
const multistep = (steps: Loose[]): Loose => ({ type: 'multistep', content: 'Do it.', steps });

// Pilot steps from grafana/interactive-tutorials at e620fa7c.
const ADD_METRIC_DASHBOARD = multistep([
  { action: 'highlight', reftarget: "div[data-testid='data-testid Explore'] button:nth-match(4)" },
  { action: 'highlight', reftarget: "[role='menuitem']:contains('Add to dashboard')" }, // content.json:24
  { action: 'button', reftarget: 'Open dashboard' }, // content.json:28
]);
const ADD_DATA_SOURCE = button('Prometheus'); // prometheus-lj/add-data-source/content.json:63
const SELECT_PRIVATE_CONNECTION = button('Save & test'); // prometheus-lj/select-private-connection/content.json:59

describe('text-dependent-selector check', () => {
  it('reports a :contains( selector with code text_dependent_selector and the path of the step', () => {
    expect(run([ADD_METRIC_DASHBOARD])).toEqual([
      {
        severity: 'error',
        code: 'text_dependent_selector',
        message: expect.stringContaining('blocks[0].steps[1].reftarget uses :contains()'),
        path: ['content.json', 'blocks', '0', 'steps', '1', 'reftarget'],
      },
      {
        severity: 'error',
        code: 'text_dependent_selector',
        message: expect.stringContaining('blocks[0].steps[2].reftarget clicks a button by its text "Open dashboard"'),
        path: ['content.json', 'blocks', '0', 'steps', '2', 'reftarget'],
      },
    ]);
  });

  it('reports a :text( selector', () => {
    expect(run([{ type: 'interactive', action: 'highlight', reftarget: "button:text('Save dashboard')" }])).toEqual([
      expect.objectContaining({
        code: 'text_dependent_selector',
        message: expect.stringContaining('uses :text()'),
        path: ['content.json', 'blocks', '0', 'reftarget'],
      }),
    ]);
  });

  it('reports the button-text pilot steps from the Prometheus guides', () => {
    expect(paths([ADD_DATA_SOURCE, SELECT_PRIVATE_CONNECTION])).toEqual([
      ['content.json', 'blocks', '0', 'reftarget'],
      ['content.json', 'blocks', '1', 'reftarget'],
    ]);
  });

  it('checks guided steps and blocks nested in sections and both conditional branches', () => {
    const guided = { type: 'guided', content: 'Follow along.', steps: [{ action: 'button', reftarget: 'Run query' }] };
    expect(
      paths([
        { type: 'section', title: 'S', blocks: [guided] },
        { type: 'conditional', conditions: ['x'], whenTrue: [ADD_DATA_SOURCE], whenFalse: [ADD_METRIC_DASHBOARD] },
      ])
    ).toEqual([
      ['content.json', 'blocks', '0', 'blocks', '0', 'steps', '0', 'reftarget'],
      ['content.json', 'blocks', '1', 'whenTrue', '0', 'reftarget'],
      ['content.json', 'blocks', '1', 'whenFalse', '0', 'steps', '1', 'reftarget'],
      ['content.json', 'blocks', '1', 'whenFalse', '0', 'steps', '2', 'reftarget'],
    ]);
  });

  it('applies the :contains( rule to code-block and conditional targets, and the button rule only where there is an action', () => {
    expect(
      paths([
        { type: 'code-block', reftarget: "div:contains('Query')", code: 'up' },
        { type: 'conditional', conditions: ['x'], reftarget: "a:text('Home')", whenTrue: [], whenFalse: [] },
        { type: 'conditional', conditions: ['x'], reftarget: 'Open dashboard', whenTrue: [], whenFalse: [] },
        { type: 'interactive', action: 'highlight', reftarget: 'Open dashboard' },
      ])
    ).toEqual([
      ['content.json', 'blocks', '0', 'reftarget'],
      ['content.json', 'blocks', '1', 'reftarget'],
    ]);
  });

  it.each([
    '[data-testid="data-testid Save dashboard button"]',
    'button[aria-label="Save dashboard"]',
    'grafana:components.NavToolbar.saveDashboard',
    '{grafana:pages.Dashboard.Sidebar.addButton}',
    'body:has({grafana:pages.AddDataSource.searchInput}) button',
    "div[data-testid='data-testid Explore'] button:nth-match(4)",
    'div:has(> [data-testid="panel"]) button',
  ])('does not report the CSS or registry selector %s, even on a button', (reftarget) => {
    expect(run([button(reftarget), multistep([{ action: 'button', reftarget }])])).toEqual([]);
  });

  it('skips blocks and steps that are not objects', () => {
    expect(run([null as unknown as Loose, multistep([null as unknown as Loose, { action: 'button' }])])).toEqual([]);
  });
});

describe('text-dependent-selector check through validatePackage', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = createTmpDir();
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const pilotPackage = (name: string, sidecars: Record<string, string>) => {
    const dir = writePackage(tmpDir, name, sidecars);
    const blocks = [
      { ...ADD_METRIC_DASHBOARD, id: 'add-metric' },
      { ...ADD_DATA_SOURCE, id: 'add-data-source' },
      { ...SELECT_PRIVATE_CONNECTION, id: 'save-and-test' },
    ];
    fs.writeFileSync(path.join(dir, 'content.json'), JSON.stringify({ id: name, title: 'Guide', blocks }));
    return dir;
  };

  it('fails a package that ships a sidecar, once per text-dependent target', () => {
    const result = validatePackage(pilotPackage('translated', { ja: sidecarJson('ja') }));
    expect(result.isValid).toBe(false);
    expect(result.errors.filter((error) => error.code === 'text_dependent_selector')).toHaveLength(4);
  });

  it('reports nothing new for the same guide with no sidecar', () => {
    const result = validatePackage(pilotPackage('english-only', {}));
    expect(result.isValid).toBe(true);
    expect(result.errors).toEqual([]);
  });
});
