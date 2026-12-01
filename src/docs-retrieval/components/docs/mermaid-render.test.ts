import { readFileSync } from 'fs';
import { join } from 'path';

const mockModuleLoaded = jest.fn();
const mockInitialize = jest.fn();
const mockRender = jest.fn();
let mockFailImport = false;

jest.mock('mermaid', () => {
  mockModuleLoaded();
  if (mockFailImport) {
    throw new Error('ChunkLoadError');
  }
  return { __esModule: true, default: { initialize: mockInitialize, render: mockRender } };
});

const PUBLISHED_SVG = readFileSync(
  join(__dirname, '..', '..', '..', 'security', '__fixtures__', 'mermaid-svg', 'execution-identity.default.svg'),
  'utf8'
);

type RenderModule = typeof import('./mermaid-render');

function freshModule(): RenderModule {
  jest.resetModules();
  return require('./mermaid-render') as RenderModule;
}

beforeEach(() => {
  mockFailImport = false;
  mockModuleLoaded.mockClear();
  mockInitialize.mockClear();
  mockRender.mockReset();
  mockRender.mockResolvedValue({ svg: PUBLISHED_SVG });
});

describe('mermaidConfig', () => {
  const { mermaidConfig } = jest.requireActual<RenderModule>('./mermaid-render');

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
  it('loads the library once, initializes it before every render, and returns sanitized SVG', async () => {
    const { renderMermaidSvg, mermaidConfig } = freshModule();

    const first = await renderMermaidSvg('flowchart LR\n  A-->B', false);
    await renderMermaidSvg('flowchart LR\n  B-->C', true);

    expect(first.localName).toBe('svg');
    expect(mockModuleLoaded).toHaveBeenCalledTimes(1);
    expect(mockInitialize.mock.calls).toEqual([[mermaidConfig(false)], [mermaidConfig(true)]]);
    const [firstId, secondId] = mockRender.mock.calls.map(([id]) => id);
    expect(firstId).not.toBe(secondId);
  });

  it.each([
    ['an empty source', '   '],
    ['an oversized source', `flowchart LR\n${'  A-->B\n'.repeat(3_000)}`],
  ])('rejects %s without loading the library', async (_name, source) => {
    const { renderMermaidSvg } = freshModule();

    await expect(renderMermaidSvg(source, false)).rejects.toThrow('at most');
    expect(mockModuleLoaded).not.toHaveBeenCalled();
  });

  it('rejects when Mermaid cannot parse the source', async () => {
    const { renderMermaidSvg } = freshModule();
    mockRender.mockRejectedValue(new Error('Parse error on line 1'));

    await expect(renderMermaidSvg('flowchart LR\n  A-->', false)).rejects.toThrow('Parse error');
  });

  it('rejects output the sanitizer refuses', async () => {
    const { renderMermaidSvg } = freshModule();
    mockRender.mockResolvedValue({ svg: '<div>not a diagram</div>' });

    await expect(renderMermaidSvg('flowchart LR\n  A-->B', false)).rejects.toThrow('sanitizer');
  });

  it('rejects when the library fails to load, and tries again on the next diagram', async () => {
    const { renderMermaidSvg } = freshModule();
    mockFailImport = true;

    await expect(renderMermaidSvg('flowchart LR\n  A-->B', false)).rejects.toThrow('ChunkLoadError');

    mockFailImport = false;
    await expect(renderMermaidSvg('flowchart LR\n  A-->B', false)).resolves.toBeTruthy();
    expect(mockModuleLoaded).toHaveBeenCalledTimes(2);
  });
});
