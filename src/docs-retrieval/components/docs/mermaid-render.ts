import type { MermaidConfig } from 'mermaid';
import { parseUrlSafely, sanitizeDiagramSvg } from '../../../security';
import { learnLocationOf } from '../../learn-presentation';
import { drawInMermaidFrame } from './mermaid-frame';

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

export async function renderMermaidSvg(
  source: string,
  dark: boolean,
  sourceUrl: string,
  signal: AbortSignal
): Promise<SVGSVGElement> {
  const url = parseUrlSafely(sourceUrl);
  if (
    !url ||
    url.protocol !== 'https:' ||
    !(url.hostname === 'grafana.com' || url.hostname.endsWith('.grafana.com')) ||
    !learnLocationOf(sourceUrl)
  ) {
    throw new Error('Mermaid requires a trusted Grafana Learn page');
  }
  if (!source.trim() || source.length > MAX_MERMAID_SOURCE_LENGTH) {
    throw new Error(`Mermaid source must be non-empty and at most ${MAX_MERMAID_SOURCE_LENGTH} characters`);
  }
  const svg = await drawInMermaidFrame(source, mermaidConfig(dark), signal);
  const element = sanitizeDiagramSvg(svg);
  if (!element) {
    throw new Error('Mermaid output was rejected by the diagram SVG sanitizer');
  }
  return element;
}
