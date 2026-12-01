import type { MermaidConfig } from 'mermaid';
import { sanitizeDiagramSvg } from '../../../security';

type MermaidApi = (typeof import('mermaid'))['default'];

export const MAX_MERMAID_SOURCE_LENGTH = 20_000;
const MAX_MERMAID_EDGES = 200;

// Keys a diagram's own front matter or %%{init}%% directive cannot change.
const LOCKED_CONFIG_KEYS = [
  'securityLevel',
  'startOnLoad',
  'htmlLabels',
  'maxTextSize',
  'maxEdges',
  'suppressErrorRendering',
  'dompurifyConfig',
  'themeCSS',
  'fontFamily',
  'altFontFamily',
  'arrowMarkerAbsolute',
  'legacyMathML',
  'forceLegacyMathML',
  'theme',
  'themeVariables',
  'darkMode',
];

export function mermaidConfig(dark: boolean): MermaidConfig {
  return {
    startOnLoad: false,
    securityLevel: 'strict',
    htmlLabels: false,
    flowchart: { htmlLabels: false },
    maxTextSize: MAX_MERMAID_SOURCE_LENGTH,
    maxEdges: MAX_MERMAID_EDGES,
    suppressErrorRendering: true,
    theme: dark ? 'dark' : 'default',
    secure: LOCKED_CONFIG_KEYS,
  };
}

let loading: Promise<MermaidApi> | undefined;

// The only path to the Mermaid library: a separate chunk, fetched the first time a Learn page shows a diagram.
function loadMermaid(): Promise<MermaidApi> {
  if (!loading) {
    loading = import(/* webpackChunkName: "mermaid" */ 'mermaid').then((module) => module.default);
    loading.catch(() => {
      loading = undefined;
    });
  }
  return loading;
}

let renderCount = 0;

/** Renders untrusted Mermaid source to a sanitized, detached SVG element. Rejects on any load, parse or render failure. */
export async function renderMermaidSvg(source: string, dark: boolean): Promise<SVGSVGElement> {
  if (!source.trim() || source.length > MAX_MERMAID_SOURCE_LENGTH) {
    throw new Error(`Mermaid source must be non-empty and at most ${MAX_MERMAID_SOURCE_LENGTH} characters`);
  }
  const mermaid = await loadMermaid();
  mermaid.initialize(mermaidConfig(dark));
  renderCount += 1;
  const { svg } = await mermaid.render(`pathfinder-mermaid-${renderCount}`, source);
  const element = sanitizeDiagramSvg(svg);
  if (!element) {
    throw new Error('Mermaid output was rejected by the diagram SVG sanitizer');
  }
  return element;
}
