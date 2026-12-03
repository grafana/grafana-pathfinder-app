import type { MermaidConfig } from 'mermaid';

export async function drawInMermaidFrame(source: string, config: MermaidConfig, signal: AbortSignal): Promise<string> {
  const { default: frameDocument } = await import(
    /* webpackChunkName: "mermaid" */ '../../../../scripts/mermaid/frame.html?mermaid-frame'
  );
  signal.throwIfAborted();
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  frame.referrerPolicy = 'no-referrer';
  // Mermaid measures text and shapes during layout.
  frame.style.cssText = 'position:fixed;left:-10000px;top:0;width:1024px;height:768px;visibility:hidden';
  const channel = new MessageChannel();
  let timeout: number | undefined;
  let onAbort: (() => void) | undefined;
  try {
    return await new Promise<string>((resolve, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
      timeout = window.setTimeout(() => reject(new Error('Mermaid render timed out')), 30_000);
      frame.onerror = () => reject(new Error('Mermaid frame failed to load'));
      frame.onload = () => {
        // A sandbox without allow-same-origin requires an opaque target origin.
        frame.onload = null;
        frame.contentWindow?.postMessage({ type: 'render-mermaid', source, config }, '*', [channel.port2]);
      };
      channel.port1.onmessage = ({ data }) => {
        if (typeof data === 'string') {
          resolve(data);
        } else {
          reject(new Error('Mermaid could not render the diagram'));
        }
      };
      // Only the build-generated document goes into srcdoc. Diagram text travels on the message channel.
      frame.srcdoc = frameDocument;
      document.body.appendChild(frame);
    });
  } finally {
    window.clearTimeout(timeout);
    if (onAbort) {
      signal.removeEventListener('abort', onAbort);
    }
    channel.port1.close();
    channel.port2.close();
    frame.remove();
  }
}
