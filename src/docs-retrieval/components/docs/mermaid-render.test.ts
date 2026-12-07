import { readFileSync } from 'fs';
import { join } from 'path';

import { drawInMermaidFrame } from './mermaid-frame';
import { mermaidConfig, renderMermaidSvg } from './mermaid-render';
import { LEARN_MERMAID_STEP_URL } from '../../../test-utils/learn-presentation-fixtures';

jest.mock('./mermaid-frame', () => ({ drawInMermaidFrame: jest.fn() }));

const draw = jest.mocked(drawInMermaidFrame);
const signal = new AbortController().signal;

const PUBLISHED_SVG = readFileSync(
  join(__dirname, '..', '..', '..', 'security', '__fixtures__', 'mermaid-svg', 'execution-identity.default.svg'),
  'utf8'
);

beforeEach(() => {
  draw.mockReset().mockResolvedValue(PUBLISHED_SVG);
});

describe('mermaidConfig', () => {
  it('uses the strict security level without HTML labels or automatic rendering', () => {
    expect(mermaidConfig(false)).toMatchObject({
      startOnLoad: false,
      securityLevel: 'strict',
      htmlLabels: false,
      flowchart: { htmlLabels: false },
      suppressErrorRendering: true,
      theme: 'default',
    });
    expect(mermaidConfig(true).theme).toBe('dark');
  });

  it('stops diagram directives from changing security, size, CSS or theme settings', () => {
    expect(mermaidConfig(false).secure).toEqual(
      expect.arrayContaining([
        'securityLevel',
        'startOnLoad',
        'htmlLabels',
        'maxTextSize',
        'maxEdges',
        'dompurifyConfig',
        'themeCSS',
        'fontFamily',
        'theme',
        'themeVariables',
      ])
    );
  });
});

describe('renderMermaidSvg', () => {
  it.each(['grafana.com', 'docs.grafana.com', 'play.grafana.com'])('renders a Learn page on %s', async (host) => {
    const url = new URL(LEARN_MERMAID_STEP_URL);
    url.hostname = host;
    const source = 'flowchart LR\n A-->B';
    const svg = await renderMermaidSvg(source, true, url.href, signal);
    expect(svg.localName).toBe('svg');
    expect(draw).toHaveBeenCalledWith(source, mermaidConfig(true), signal);
  });

  it.each([
    'https://grafana.com.example.org/docs/learning-hub/test/',
    'https://grafana.com@example.org/docs/learning-hub/test/',
    'https://other.grafana.com/docs/learning-hub/test/',
    'http://grafana.com/docs/learning-hub/test/',
    'https://grafana.com/docs/grafana/latest/',
    '',
  ])('rejects an ineligible source URL before drawing (%s)', async (url) => {
    await expect(renderMermaidSvg('graph LR', false, url, signal)).rejects.toThrow('trusted Grafana Learn');
    expect(draw).not.toHaveBeenCalled();
  });

  it.each([' ', 'a'.repeat(20_001)])('rejects an empty or oversized source before drawing', async (source) => {
    await expect(renderMermaidSvg(source, false, LEARN_MERMAID_STEP_URL, signal)).rejects.toThrow('at most');
    expect(draw).not.toHaveBeenCalled();
  });

  it('rejects output the sanitizer refuses', async () => {
    draw.mockResolvedValue('<div>not a diagram</div>');
    await expect(renderMermaidSvg('graph LR', false, LEARN_MERMAID_STEP_URL, signal)).rejects.toThrow('sanitizer');
  });
});
