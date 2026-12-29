import React from 'react';
import { MarkdownManager } from '@tiptap/markdown';
import StarterKit from '@tiptap/starter-kit';
import Link from '@tiptap/extension-link';

interface MarkdownNode {
  type: string;
  text?: string;
  content?: MarkdownNode[];
  marks?: MarkdownMark[];
}

interface MarkdownMark {
  type: string;
  attrs?: { href?: unknown };
}

const markdownParser = new MarkdownManager({
  extensions: [StarterKit.configure({ link: false }), Link.configure({ openOnClick: false })],
});

function allowedHttpsUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }

  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : undefined;
  } catch {
    return undefined;
  }
}

function supportsInlineMarkdown(node: MarkdownNode): boolean {
  return (
    node.type === 'paragraph' &&
    Array.isArray(node.content) &&
    node.content.some((textNode) => textNode.type === 'text' && Boolean(textNode.text)) &&
    node.content.every(
      (textNode) =>
        textNode.type === 'text' &&
        typeof textNode.text === 'string' &&
        textNode.marks?.every((mark) => ['bold', 'italic', 'code', 'link'].includes(mark.type)) !== false
    )
  );
}

function renderMarkdownText(node: MarkdownNode, key: string): React.ReactNode {
  if (!node.marks) {
    return node.text;
  }

  return node.marks.reduceRight<React.ReactNode>((child, mark, index) => {
    const markKey = `${key}-${index}`;
    switch (mark.type) {
      case 'bold':
        return <strong key={markKey}>{child}</strong>;
      case 'italic':
        return <em key={markKey}>{child}</em>;
      case 'code':
        return <code key={markKey}>{child}</code>;
      case 'link': {
        const href = allowedHttpsUrl(mark.attrs?.href);
        return href ? (
          <a href={href} key={markKey} target="_blank" rel="noopener noreferrer">
            {child}
          </a>
        ) : (
          child
        );
      }
      default:
        return child;
    }
  }, node.text);
}

export default function PrerequisiteMarkdown({ label }: { label: string }) {
  const parsed = markdownParser.parse(label) as MarkdownNode;
  const paragraph = parsed.content?.length === 1 ? parsed.content[0] : undefined;

  if (!paragraph || !supportsInlineMarkdown(paragraph)) {
    return label;
  }

  return paragraph.content!.map((node, index) => renderMarkdownText(node, String(index)));
}
