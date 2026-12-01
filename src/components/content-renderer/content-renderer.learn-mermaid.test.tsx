import React from 'react';
import { readFileSync } from 'fs';
import { join } from 'path';
import { render, screen, waitFor } from '@testing-library/react';

import type { RawContent } from '../../types/content.types';
import { ContentRenderer } from './content-renderer';
import { logger } from '../../lib/logging';
import { UNTRACKED_COMPLETION } from '../../test-utils/content-renderer-completion';
import {
  LEARN_MERMAID_FIXTURE,
  LEARN_MERMAID_STEP_URL,
  readLearnFixture,
} from '../../test-utils/learn-presentation-fixtures';

// The page is the published Learn step with a Mermaid block. Mermaid itself needs a layout engine jsdom lacks,
// so render() returns SVG that the real library produced for the same source (security/__fixtures__/mermaid-svg).

const mockMermaidModuleLoaded = jest.fn();
const mockInitialize = jest.fn();
const mockRender = jest.fn();

jest.mock('mermaid', () => {
  mockMermaidModuleLoaded();
  return { __esModule: true, default: { initialize: mockInitialize, render: mockRender } };
});

jest.mock('@grafana/i18n', () => ({
  t: (_key: string, fallback: string) => fallback,
}));

const readSvg = (name: string) =>
  readFileSync(join(__dirname, '..', '..', 'security', '__fixtures__', 'mermaid-svg', name), 'utf8');

const html = readLearnFixture(LEARN_MERMAID_FIXTURE);
const publishedSource = new DOMParser()
  .parseFromString(html, 'text/html')
  .querySelector('pre.language-mermaid')!
  .textContent!.trim();

const learnPage = (content = html): RawContent => ({
  content,
  type: 'single-doc',
  url: LEARN_MERMAID_STEP_URL,
  lastFetched: '2026-12-01T00:00:00.000Z',
  metadata: { title: 'Understand whose permissions a run uses' },
});

const renderPage = (content = learnPage()) =>
  render(<ContentRenderer completion={UNTRACKED_COMPLETION} content={content} />);

async function shadowSvgs(container: HTMLElement): Promise<SVGSVGElement[]> {
  await waitFor(() => expect(container.querySelector('figure.mermaid-diagram')).not.toBeNull());
  return Array.from(container.querySelectorAll<HTMLElement>('.mermaid-diagram-canvas')).map((canvas) =>
    canvas.shadowRoot!.querySelector('svg')!
  );
}

function expectInert(svg: SVGSVGElement): void {
  const elements = [svg, ...Array.from(svg.querySelectorAll('*'))];
  expect(elements.map((element) => element.localName.toLowerCase())).not.toEqual(
    expect.arrayContaining(['script', 'foreignobject', 'a', 'img', 'image'])
  );
  for (const element of elements) {
    for (const { name, value } of Array.from(element.attributes)) {
      expect(name).not.toMatch(/^on/i);
      expect(value).not.toMatch(/javascript:|evil\.example/i);
    }
  }
}

beforeEach(() => {
  mockInitialize.mockClear();
  mockRender.mockReset();
  mockRender.mockResolvedValue({ svg: readSvg('execution-identity.default.svg') });
});

describe('Mermaid diagrams on a Grafana Learn page', () => {
  it('shows the source as a code block until the diagram is ready', async () => {
    const { container } = renderPage();

    expect(container.querySelector('.code-block code.language-mermaid')?.textContent).toBe(publishedSource);
    await shadowSvgs(container);
  });

  it('renders the published diagram in a shadow root with its source collapsed below it', async () => {
    const { container } = renderPage();
    const [svg] = await shadowSvgs(container);

    expect(svg!.querySelector('title')?.textContent).toBe(
      'Execution identity for automations configured to run as User'
    );
    expect(svg!.textContent).toContain('Run as: User');
    expect(mockRender).toHaveBeenCalledWith(expect.stringMatching(/^pathfinder-mermaid-\d+$/), publishedSource);
    expect(mockInitialize).toHaveBeenCalledWith(
      expect.objectContaining({ securityLevel: 'strict', htmlLabels: false })
    );

    const details = container.querySelector(
      'figure.mermaid-diagram details.mermaid-diagram-source'
    ) as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(details.querySelector('summary')?.textContent).toBe('Diagram source');
    expect(details.querySelector('code.language-mermaid')?.textContent).toBe(publishedSource);
    expect(screen.getByRole('button', { name: 'Copy code' })).toBeInTheDocument();
  });

  it('loads the library once for a page with several diagrams', async () => {
    const block = '<pre class="language-mermaid">flowchart LR\n  A--&gt;B</pre>';
    const { container } = renderPage(learnPage(`${html}${block}`));

    await waitFor(() => expect(container.querySelectorAll('figure.mermaid-diagram')).toHaveLength(2));
    expect(mockMermaidModuleLoaded).toHaveBeenCalledTimes(1);
    expect(mockRender).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['links from click directives', readSvg('click-javascript.svg')],
    ['labels from overridden directives', readSvg('directive-override.svg')],
    [
      'script, handlers and embedded HTML',
      '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script><g onclick="alert(3)"/>' +
        '<foreignObject><div xmlns="http://www.w3.org/1999/xhtml"><img src="x" onerror="alert(4)"/></div></foreignObject>' +
        '<a href="javascript:alert(5)"><text>go</text></a><image href="https://evil.example/p.png"/></svg>',
    ],
  ])('mounts only sanitized output when Mermaid returns %s', async (_name, svg) => {
    mockRender.mockResolvedValue({ svg });
    const { container } = renderPage();
    const [mounted] = await shadowSvgs(container);

    expectInert(mounted!);
  });

  it.each([
    ['Mermaid cannot parse the source', () => mockRender.mockRejectedValue(new Error('Parse error on line 2'))],
    ['the sanitizer rejects the output', () => mockRender.mockResolvedValue({ svg: '<div>not a diagram</div>' })],
  ])('keeps the source readable as a code block when %s', async (_name, arrange) => {
    arrange();
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const { container } = renderPage();

    await waitFor(() =>
      expect(warn).toHaveBeenCalledWith('Mermaid diagram fell back to its source', expect.anything())
    );
    warn.mockRestore();
    expect(container.querySelector('figure.mermaid-diagram')).toBeNull();
    expect(container.querySelector('.code-block code.language-mermaid')?.textContent).toBe(publishedSource);
  });
});
