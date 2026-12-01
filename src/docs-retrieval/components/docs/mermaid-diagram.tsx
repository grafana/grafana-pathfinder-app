import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTheme2 } from '@grafana/ui';
import { t } from '@grafana/i18n';
import { CodeBlock } from './code-block';
import { renderMermaidSvg } from './mermaid-render';
import { logger } from '../../../lib/logging';

export interface MermaidDiagramProps {
  code: string;
}

interface DiagramResult {
  key: string;
  svg: SVGSVGElement | null;
}

// Lives inside the shadow root, because page styles do not reach it and diagram styles must not leave it.
const SHADOW_STYLES = ':host{display:block}svg{display:block;margin:0 auto;max-width:100%;height:auto}';

function mountSvg(host: HTMLElement, svg: SVGSVGElement): void {
  const root = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = SHADOW_STYLES;
  root.replaceChildren(style, svg.cloneNode(true));
}

/**
 * A Grafana Learn Mermaid block. The source stays readable as a regular code block while the diagram loads and
 * whenever loading, parsing, rendering or sanitizing fails.
 */
export function MermaidDiagram({ code }: MermaidDiagramProps) {
  const dark = useTheme2().isDark;
  const key = `${dark ? 'dark' : 'light'}:${code}`;
  const [result, setResult] = useState<DiagramResult>();
  const canvasRef = useRef<HTMLDivElement>(null);
  const svg = result?.key === key ? result.svg : null;

  useEffect(() => {
    let current = true;
    renderMermaidSvg(code, dark).then(
      (rendered) => {
        if (current) {
          setResult({ key, svg: rendered });
        }
      },
      (error: unknown) => {
        logger.warn('Mermaid diagram fell back to its source', { error });
        if (current) {
          setResult({ key, svg: null });
        }
      }
    );
    return () => {
      current = false;
    };
  }, [code, dark, key]);

  useLayoutEffect(() => {
    if (svg && canvasRef.current) {
      mountSvg(canvasRef.current, svg);
    }
  }, [svg]);

  if (!svg) {
    return <CodeBlock code={code} language="mermaid" />;
  }

  return (
    <figure className="mermaid-diagram">
      <div ref={canvasRef} className="mermaid-diagram-canvas" data-testid="mermaid-diagram-canvas" />
      <details className="mermaid-diagram-source">
        <summary>{t('learnJourney.diagramSource', 'Diagram source')}</summary>
        <CodeBlock code={code} language="mermaid" />
      </details>
    </figure>
  );
}
