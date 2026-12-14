// Sanitization boundary for diagram SVG generated from remote content (docs/design/GRAFANA_LEARN.md, section 9).

import DOMPurify, { type Config as DOMPurifyConfig, type DOMPurify as DOMPurifyInstance } from 'dompurify';

export const MAX_DIAGRAM_SVG_LENGTH = 1_000_000;

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';

const FORBIDDEN_TAGS = [
  'a',
  'animate',
  'animateMotion',
  'animateTransform',
  'discard',
  'embed',
  'feImage',
  'foreignObject',
  'iframe',
  'image',
  'mpath',
  'object',
  'script',
  'set',
];

const CONFIG = {
  USE_PROFILES: { svg: true, svgFilters: true },
  ADD_ATTR: ['role'],
  FORBID_TAGS: FORBIDDEN_TAGS,
  KEEP_CONTENT: true,
  RETURN_DOM_FRAGMENT: true,
} satisfies DOMPurifyConfig & { RETURN_DOM_FRAGMENT: true };

// SVG presentation attributes are parsed as CSS, so they can carry url() and escapes just like a style.
const CSS_ATTRIBUTES = new Set([
  'style',
  'fill',
  'stroke',
  'filter',
  'clip-path',
  'mask',
  'marker-start',
  'marker-mid',
  'marker-end',
  'cursor',
]);
const FRAGMENT_REFERENCE = /^#[\w.:-]+$/;
// CSS whitespace only (CSS Syntax 3, section 4.2), never \s: CSS reads url(\u00A0#a) as a relative resource URL.
const FRAGMENT_URL = /url\([\t\n\f\r ]*(['"]?)#[\w.:-]+\1[\t\n\f\r ]*\)/gi;
const RESOURCE_CSS =
  /\\|@import|@font-face|javascript:|(?:url|image|image-set|cross-fade|element|expression|src)\s*\(/i;

let instance: DOMPurifyInstance | undefined;

// A private instance, so hooks that other code registers on the shared DOMPurify never run on diagram output.
function purifier(): DOMPurifyInstance {
  instance ??= DOMPurify(window);
  return instance;
}

/** True when CSS can only reference fragments of the same diagram, so it can load nothing from the network. */
export function isSelfContainedCss(css: string): boolean {
  return !RESOURCE_CSS.test(css.replace(FRAGMENT_URL, ''));
}

function scrubElement(element: Element): void {
  if (element.localName === 'style' && !isSelfContainedCss(element.textContent ?? '')) {
    element.remove();
    return;
  }
  for (const { name, value } of Array.from(element.attributes)) {
    const unsafeReference = (name === 'href' || name === 'xlink:href') && !FRAGMENT_REFERENCE.test(value);
    if (unsafeReference || (CSS_ATTRIBUTES.has(name) && !isSelfContainedCss(value))) {
      element.removeAttribute(name);
    }
  }
}

/**
 * Returns a detached `svg` element that holds no script, event handler, link, embedded HTML, or external
 * resource reference, or null when the input is not a single SVG document within the size limit.
 */
export function sanitizeDiagramSvg(svg: string): SVGSVGElement | null {
  if (typeof svg !== 'string' || !svg.trim() || svg.length > MAX_DIAGRAM_SVG_LENGTH) {
    return null;
  }
  const fragment = purifier().sanitize(svg, CONFIG);
  const root = fragment.firstElementChild;
  if (fragment.childElementCount !== 1 || root?.localName !== 'svg' || root.namespaceURI !== SVG_NAMESPACE) {
    return null;
  }
  [root, ...Array.from(root.querySelectorAll('*'))].forEach(scrubElement);
  return root as SVGSVGElement;
}
