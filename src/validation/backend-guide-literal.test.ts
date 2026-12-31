/**
 * Backend-guide literal ratchet
 *
 * `backend-guide:` marks a guide stored in the organization's own Grafana. Tabs,
 * launches and saved progress all key on that exact text, so a use that spells it
 * differently opens a guide with no history. It is written once, in
 * `src/constants/backend-guide.ts`, and this guard flags every other string or
 * template literal containing it and every regular expression naming the scheme.
 *
 * Tests keep the literal, so that they still check the real value.
 */

import * as fs from 'fs';
import * as path from 'path';
import * as ts from 'typescript';

import {
  ARCHITECTURE_BY_DESIGN,
  SRC_DIR,
  assertRatchet,
  collectSourceFiles,
  isTestFile,
  toPosixPath,
  validateAllowedArchitectureEntries,
  type AllowedArchitectureEntry,
} from './import-graph';

const HELPER = 'constants/backend-guide.ts';

const ALLOWED_BACKEND_GUIDE_LITERALS: readonly AllowedArchitectureEntry[] = [
  {
    violation: `${HELPER} — 'backend-guide:'`,
    reason: 'The one definition of the scheme.',
    tracking: ARCHITECTURE_BY_DESIGN,
  },
  {
    violation: "security/url-validator.ts — 'backend-guide:'",
    reason:
      'The security allowlist spells out the schemes it accepts, so a change to a shared constant cannot widen it.',
    tracking: ARCHITECTURE_BY_DESIGN,
  },
];

const ADVICE =
  `Fix: use the helpers in src/${HELPER} — isBackendGuideUrl, toBackendGuideUrl, backendGuideId — ` +
  'or build a regular expression from BACKEND_GUIDE_SCHEME.';

/** The scheme literals in one module, as `<relPath> — <literal source text>`. */
function literalsIn(relPath: string, text: string): string[] {
  const source = ts.createSourceFile(relPath, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    const isTemplatePart = ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node);
    if (
      (ts.isStringLiteralLike(node) || isTemplatePart || ts.isJsxText(node)) &&
      node.text.includes('backend-guide:')
    ) {
      found.push(`${relPath} — ${node.getText(source)}`);
    } else if (ts.isRegularExpressionLiteral(node) && /backend-guide/.test(node.text)) {
      found.push(`${relPath} — ${node.text}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

function backendGuideLiterals(): Set<string> {
  return new Set(
    collectSourceFiles()
      .filter((file) => !isTestFile(file))
      .flatMap((file) => literalsIn(toPosixPath(path.relative(SRC_DIR, file)), fs.readFileSync(file, 'utf-8')))
  );
}

describe('backend-guide literal ratchet', () => {
  it('spells the scheme only in src/constants/backend-guide.ts', () => {
    assertRatchet(
      backendGuideLiterals(),
      new Set(ALLOWED_BACKEND_GUIDE_LITERALS.map((entry) => entry.violation)),
      'backend-guide literal',
      'ALLOWED_BACKEND_GUIDE_LITERALS',
      ADVICE
    );
  });

  it('gives every allowlist entry a reason and an owner', () => {
    expect(validateAllowedArchitectureEntries(ALLOWED_BACKEND_GUIDE_LITERALS, { allowByDesign: true })).toEqual([]);
  });

  it('recognizes string, template and regular expression literals, and ignores comments and module paths', () => {
    const sample = [
      "import { load } from './content-fetcher/backend-guide';",
      "const a = url.startsWith('backend-guide:');",
      'const b = `backend-guide:${id}`;',
      'const c = `${marker}backend-guide:x`;',
      "const d = key.replace(/^(bundled|backend-guide):/, '');",
      '// a comment naming backend-guide: is not code',
      'const e = toBackendGuideUrl(id);',
    ].join('\n');

    expect(literalsIn('sample.ts', sample)).toEqual([
      "sample.ts — 'backend-guide:'",
      'sample.ts — `backend-guide:${',
      'sample.ts — }backend-guide:x`',
      'sample.ts — /^(bundled|backend-guide):/',
    ]);
  });
});
