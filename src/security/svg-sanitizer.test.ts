import { readFileSync } from 'fs';
import { join } from 'path';
import DOMPurify from 'dompurify';

import { MAX_DIAGRAM_SVG_LENGTH, isSelfContainedCss, sanitizeDiagramSvg } from './svg-sanitizer';

// Real Mermaid output lives in __fixtures__/mermaid-svg; SOURCES.json there names the diagram behind each file.
const readSvg = (name: string) => readFileSync(join(__dirname, '__fixtures__', 'mermaid-svg', name), 'utf8');

const SVG_OPEN = '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">';
const wrap = (body: string) => `${SVG_OPEN}${body}</svg>`;

function sanitized(svg: string): SVGSVGElement {
  const result = sanitizeDiagramSvg(svg);
  expect(result).not.toBeNull();
  return result!;
}

function everyElement(root: Element): Element[] {
  return [root, ...Array.from(root.querySelectorAll('*'))];
}

function expectInert(root: Element): void {
  const tags = everyElement(root).map((element) => element.localName.toLowerCase());
  for (const forbidden of ['script', 'foreignobject', 'a', 'image', 'img', 'iframe', 'set', 'animate', 'feimage']) {
    expect(tags).not.toContain(forbidden);
  }
  for (const element of everyElement(root)) {
    for (const { name, value } of Array.from(element.attributes)) {
      expect(name).not.toMatch(/^on/i);
      expect(value).not.toMatch(/javascript:|evil\.example/i);
    }
  }
  expect(root.outerHTML).not.toMatch(/javascript:|evil\.example|onerror/i);
}

const countByTag = (root: Element) =>
  everyElement(root).reduce<Record<string, number>>((counts, element) => {
    const tag = element.localName.toLowerCase();
    counts[tag] = (counts[tag] ?? 0) + 1;
    return counts;
  }, {});

describe('sanitizeDiagramSvg with real Mermaid output', () => {
  it.each(['execution-identity.default.svg', 'execution-identity.dark.svg'])(
    'keeps every element of the published diagram in %s',
    (fixture) => {
      const raw = readSvg(fixture);
      const unsanitized = new DOMParser().parseFromString(raw, 'image/svg+xml').documentElement;
      const svg = sanitized(raw);

      expect(countByTag(svg)).toEqual(countByTag(unsanitized));
      expect(svg.querySelector('title')?.textContent).toBe(
        'Execution identity for automations configured to run as User'
      );
      expect(svg.getAttribute('aria-labelledby')).toBe(unsanitized.getAttribute('aria-labelledby'));
      expect(svg.getAttribute('role')).toBe('graphics-document document');
      expect(svg.querySelector('style')?.textContent).toBe(unsanitized.querySelector('style')?.textContent);
      const markerEnds = Array.from(svg.querySelectorAll('path')).map((path) => path.getAttribute('marker-end'));
      expect(markerEnds.filter((value) => value?.startsWith('url(#')).length).toBeGreaterThan(0);
      expect(svg.textContent).toBe(unsanitized.textContent);
      expect(svg.textContent).toContain('Run as: UserManual runPerson whostarts it');
      expectInert(svg);
    }
  );

  it('drops the links Mermaid strict mode still emits for click directives, keeping the nodes', () => {
    const raw = readSvg('click-javascript.svg');
    expect(raw).toContain('xlink:href="https://evil.example/"');

    const svg = sanitized(raw);

    expectInert(svg);
    expect(svg.querySelectorAll('g.node')).toHaveLength(2);
  });

  it.each(['directive-override.svg', 'frontmatter-override.svg'])(
    'renders %s without embedded HTML, script or external CSS',
    (fixture) => {
      const svg = sanitized(readSvg(fixture));

      expectInert(svg);
      expect(svg.querySelector('style')).not.toBeNull();
    }
  );
});

describe('sanitizeDiagramSvg with hostile input', () => {
  it.each([
    ['a script element', wrap('<script>alert(1)</script><g/>')],
    ['an onload handler on the root', `<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><g/></svg>`],
    ['event handlers on shapes', wrap('<g onclick="alert(1)"><rect onmouseover="alert(2)" width="1"/></g>')],
    [
      'a foreignObject with HTML',
      wrap(
        '<foreignObject><div xmlns="http://www.w3.org/1999/xhtml"><img src="x" onerror="alert(1)"/></div></foreignObject>'
      ),
    ],
    ['a javascript: link', wrap('<a href="javascript:alert(1)"><text>go</text></a>')],
    ['a javascript: xlink', wrap('<a xlink:href="javascript:alert(1)"><text>go</text></a>')],
    ['an external link', wrap('<a href="https://evil.example/"><text>go</text></a>')],
    ['an external image', wrap('<image href="https://evil.example/pixel.png"/>')],
    ['a set that rewrites href', wrap('<a><set attributeName="href" to="javascript:alert(1)"/><text>go</text></a>')],
    ['an animate that rewrites href', wrap('<animate attributeName="href" values="javascript:alert(1)"/>')],
    ['a filter image', wrap('<filter id="f"><feImage href="https://evil.example/x.svg"/></filter>')],
    ['an HTML breakout inside a style', wrap('<style></style><img src="x" onerror="alert(1)"></style>')],
    ['an HTML breakout inside a title', wrap('<title></title><img src="x" onerror="alert(1)"></title>')],
  ])('removes %s', (_name, svg) => {
    expectInert(sanitized(svg));
  });

  it.each([
    ['an external url', '.node { fill: url(https://evil.example/a) }'],
    ['an import', '@import "https://evil.example/a.css";'],
    ['a web font', '@font-face { font-family: x; src: local(x) }'],
    ['an escaped url', '.node { background: \\75 rl(https://evil.example/a) }'],
    ['an image-set', '.node { background: image-set("https://evil.example/a.png" 1x) }'],
  ])('drops a style element that holds %s', (_name, css) => {
    const svg = sanitized(wrap(`<style>${css}</style><rect width="1"/>`));

    expect(svg.querySelector('style')).toBeNull();
    expect(svg.querySelector('rect')).not.toBeNull();
  });

  it('keeps a style element and presentation attributes that only reference the diagram itself', () => {
    const svg = sanitized(
      wrap(
        '<style>#d .node { fill: url(#grad); stroke: url("#grad") }</style><path marker-end="url(#arrow)" fill="url(#grad)"/>'
      )
    );

    expect(svg.querySelector('style')?.textContent).toContain('url(#grad)');
    expect(svg.querySelector('path')?.getAttribute('marker-end')).toBe('url(#arrow)');
    expect(svg.querySelector('path')?.getAttribute('fill')).toBe('url(#grad)');
  });

  it('removes CSS attributes that reference external resources and leaves text attributes alone', () => {
    const svg = sanitized(
      wrap(
        '<rect style="fill: url(https://evil.example/a)" fill="url(https://evil.example/b)" aria-label="Read src (file)" width="1"/>'
      )
    );
    const rect = svg.querySelector('rect')!;

    expect(rect.hasAttribute('style')).toBe(false);
    expect(rect.hasAttribute('fill')).toBe(false);
    expect(rect.getAttribute('aria-label')).toBe('Read src (file)');
  });

  it('keeps fragment references and drops external ones', () => {
    const svg = sanitized(
      wrap(
        '<path id="p" d="M0 0"/><text><textPath href="#p">a</textPath><textPath xlink:href="https://evil.example/s.svg#p">b</textPath></text>'
      )
    );
    const [local, external] = Array.from(svg.querySelectorAll('textPath'));

    expect(local!.getAttribute('href')).toBe('#p');
    expect(external!.hasAttribute('xlink:href')).toBe(false);
  });

  it('removes use elements, which can pull in external documents', () => {
    expect(sanitized(wrap('<defs><g id="shape"/></defs><use href="#shape"/>')).querySelector('use')).toBeNull();
  });

  it.each([
    ['an empty string', ''],
    ['whitespace', '   '],
    ['an HTML root', '<div>not a diagram</div>'],
    ['a MathML root', '<math><mi>x</mi></math>'],
    ['two roots', `${wrap('<g/>')}${wrap('<g/>')}`],
    ['an oversized diagram', wrap(`<text>${'x'.repeat(MAX_DIAGRAM_SVG_LENGTH)}</text>`)],
  ])('rejects %s', (_name, svg) => {
    expect(sanitizeDiagramSvg(svg)).toBeNull();
  });

  it('does not run hooks registered on the shared DOMPurify instance', () => {
    const hook = (node: Element) => node.setAttribute?.('onclick', 'alert(1)');
    DOMPurify.addHook('afterSanitizeAttributes', hook);
    try {
      expectInert(sanitized(wrap('<g><rect width="1"/></g>')));
    } finally {
      DOMPurify.removeHook('afterSanitizeAttributes', hook);
    }
  });
});

describe('isSelfContainedCss', () => {
  it.each([
    'fill: #fff',
    'marker-end: url(#a)',
    "fill: url('#grad-1')",
    '@keyframes dash { to { stroke-dashoffset: 0 } }',
  ])('accepts %s', (css) => expect(isSelfContainedCss(css)).toBe(true));

  it.each([
    'fill: url(https://x)',
    'fill: url(#a) url(//x)',
    'background: URL( "x.png" )',
    '@import url(#a)',
    'x: \\75rl(#a)',
    'x: expression(alert(1))',
    'x: cross-fade(url(#a), "y.png")',
    'x: src("y.png")',
  ])('rejects %s', (css) => expect(isSelfContainedCss(css)).toBe(false));
});
