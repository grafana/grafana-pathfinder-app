/**
 * Mermaid lazy-load ratchet
 *
 * Mermaid is large and turns network text into SVG, so it may only reach the browser as its own chunk, fetched
 * the first time a Grafana Learn page shows a diagram (docs/design/GRAFANA_LEARN.md, section 9). A single static
 * value import anywhere in src/ would pull it into the chunk of every page that renders docs.
 *
 * This guard parses every runtime file under src/ and allows exactly one runtime reference to the package: the
 * dynamic import in the loader. Type-only imports are erased at build time and stay allowed.
 */

import * as fs from 'fs';
import * as path from 'path';

import { SRC_DIR, collectSourceFiles, extractImportRecords, isTestFile, toPosixPath } from './import-graph';

const LOADER = 'docs-retrieval/components/docs/mermaid-render.ts';

interface MermaidReference {
  file: string;
  dynamic: boolean;
}

function runtimeReferences(file: string): MermaidReference[] {
  return extractImportRecords(fs.readFileSync(file, 'utf8'))
    .filter(({ specifier, typeOnly }) => !typeOnly && (specifier === 'mermaid' || specifier.startsWith('mermaid/')))
    .map(({ dynamic }) => ({ file: toPosixPath(path.relative(SRC_DIR, file)), dynamic }));
}

describe('Mermaid lazy loading', () => {
  const references = collectSourceFiles()
    .filter((file) => /\.(ts|tsx)$/.test(file) && !isTestFile(file))
    .flatMap(runtimeReferences);

  it('reaches the package only through the one dynamic import in the loader', () => {
    expect(references).toEqual([{ file: LOADER, dynamic: true }]);
  });

  it('names the chunk so the build output shows it', () => {
    const loader = fs.readFileSync(path.join(SRC_DIR, LOADER), 'utf8');

    expect(loader).toMatch(/import\(\s*\/\* webpackChunkName: "mermaid" \*\/\s*'mermaid'\s*\)/);
  });
});
