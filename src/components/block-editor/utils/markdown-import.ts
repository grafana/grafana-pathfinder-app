import { MarkdownManager } from '@tiptap/markdown';
import type { JsonMarkdownBlock } from '../../../types/json-guide.types';

export type MarkdownImportIssueKind =
  'frontmatter' | 'html' | 'table' | 'task-list' | 'image' | 'shortcode' | 'footnote' | 'reference-links';

export interface MarkdownImportIssue {
  kind: MarkdownImportIssueKind;
  message: string;
}

export interface MarkdownImportResult {
  blocks: JsonMarkdownBlock[];
  issues: MarkdownImportIssue[];
}

interface LexToken {
  type: string;
  raw: string;
  task?: boolean;
  tokens?: LexToken[];
  items?: LexToken[];
  header?: Array<{ tokens?: LexToken[] }>;
  rows?: Array<Array<{ tokens?: LexToken[] }>>;
}

const ISSUE_MESSAGES: Record<MarkdownImportIssueKind, string> = {
  frontmatter: 'Front matter at the top of the file is not imported.',
  html: 'Raw HTML is kept as written, but it can be removed when the guide is displayed or when the block is edited.',
  table: 'Tables are not part of CommonMark. The markdown editor drops them when the block is edited.',
  'task-list':
    'Task list checkboxes are not part of CommonMark and import as plain list items when the block is edited.',
  image:
    'Images are kept as written, but the markdown editor drops them when the block is edited. Use an image block instead.',
  shortcode: 'Hugo shortcodes such as {{< ... >}} are not supported and show as plain text.',
  footnote: 'Footnotes are not part of CommonMark and show as plain text.',
  'reference-links':
    'Reference-style link definitions stay in the block where they appear, so links to them from other blocks break.',
};

const ISSUE_ORDER = Object.keys(ISSUE_MESSAGES) as MarkdownImportIssueKind[];

const FRONTMATTER_FENCE = /^(---|\+\+\+)[ \t]*\n([\s\S]*?\n)?\1[ \t]*(?:\n|$)/;
const FRONTMATTER_KEY = /^[ \t]*(?:"[^"\n]*"[ \t]*|'[^'\n]*'[ \t]*|[^\s#:="'][^:=\n]*)(?::(?:[ \t]|$)|=)/;
const FRONTMATTER_OTHER = /^(?:[ \t]*(?:#.*)?|[ \t]+\S.*|-(?:[ \t].*)?|\[\[?[^\]\n]+\]\]?[ \t]*)$/;

// `---` is also a thematic break, so a fenced block only counts as front matter
// when every line is YAML or TOML shaped and at least one is a key.
function frontMatterLength(source: string): number {
  const fence = FRONTMATTER_FENCE.exec(source);
  if (!fence) {
    return 0;
  }
  const lines = (fence[2] ?? '').split('\n').slice(0, -1);
  const isFrontMatter =
    lines.some((line) => FRONTMATTER_KEY.test(line)) &&
    lines.every((line) => FRONTMATTER_KEY.test(line) || FRONTMATTER_OTHER.test(line));
  return isFrontMatter ? fence[0].length : 0;
}
const SHORTCODE = /\{\{[<%][\s\S]*?[%>]\}\}/;
const FOOTNOTE = /\[\^[^\]\s]+\]/;

const lexer = new MarkdownManager({ extensions: [] }).instance;

function collectTokenIssues(tokens: LexToken[] | undefined, found: Set<MarkdownImportIssueKind>): void {
  for (const token of tokens ?? []) {
    if (token.type === 'html') {
      found.add('html');
    } else if (token.type === 'table') {
      found.add('table');
      for (const cell of [...(token.header ?? []), ...(token.rows ?? []).flat()]) {
        collectTokenIssues(cell.tokens, found);
      }
    } else if (token.type === 'image') {
      found.add('image');
    } else if (token.type === 'list_item' && token.task) {
      found.add('task-list');
    }
    collectTokenIssues(token.tokens, found);
    collectTokenIssues(token.items, found);
  }
}

function splitAtHeadings(tokens: LexToken[]): string[] {
  const chunks: LexToken[][] = [[]];
  for (const token of tokens) {
    const current = chunks[chunks.length - 1]!;
    if (token.type === 'heading' && current.some((t) => t.type !== 'space')) {
      chunks.push([token]);
    } else {
      current.push(token);
    }
  }
  // Keep leading spaces: they can be an indented code block.
  return chunks
    .map((chunk) =>
      chunk
        .map((t) => t.raw)
        .join('')
        .replace(/^(?:[ \t]*\n)+/, '')
        .trimEnd()
    )
    .filter((content) => content.length > 0);
}

/**
 * Converts CommonMark text into markdown blocks, one per heading-led section,
 * and lists anything the import cannot carry over faithfully.
 */
export function convertMarkdownToBlocks(markdown: string): MarkdownImportResult {
  const found = new Set<MarkdownImportIssueKind>();
  let source = markdown.replace(/\r\n?/g, '\n');

  const frontMatter = frontMatterLength(source);
  if (frontMatter > 0) {
    found.add('frontmatter');
    source = source.slice(frontMatter);
  }

  const tokens = lexer.lexer(source) as unknown as LexToken[];
  collectTokenIssues(tokens, found);
  if (SHORTCODE.test(source)) {
    found.add('shortcode');
  }
  if (FOOTNOTE.test(source)) {
    found.add('footnote');
  }

  const contents = splitAtHeadings(tokens);
  if (contents.length > 1 && tokens.some((t) => t.type === 'def')) {
    found.add('reference-links');
  }

  return {
    blocks: contents.map((content) => ({ type: 'markdown', content })),
    issues: ISSUE_ORDER.filter((kind) => found.has(kind)).map((kind) => ({ kind, message: ISSUE_MESSAGES[kind] })),
  };
}
