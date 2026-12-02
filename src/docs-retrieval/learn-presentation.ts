// Presentation adaptations for published Grafana Learn markup (docs/design/GRAFANA_LEARN.md, section 9).
// Every function here degrades to "leave the markup alone": a shape that is not recognized renders as plain content.

import type { ParsedElement } from '../types/content.types';
import { classifyDocsUrl, type LearnLocation } from '../lib/docs-url-family';

export type LearnCalloutType = 'note' | 'tip' | 'warning' | 'caution';

export interface LearnCallout {
  /** The label as published, which the website localizes. Shown as the callout title. */
  label: string;
  /** Only set for a label this app recognizes; it picks the color and nothing else. */
  type?: LearnCalloutType;
  /** The blockquote's children after the label paragraph. Never empty. */
  body: Element[];
}

const CALLOUT_TYPES: Readonly<Record<string, LearnCalloutType>> = {
  note: 'note',
  tip: 'tip',
  warning: 'warning',
  caution: 'caution',
};

const LABEL_MAX_LENGTH = 40;
const LABEL_MAX_WORDS = 4;
const SENTENCE_END = /[.!?]$/;
const TRAILING_COLON = /\s*[:：]$/;

export function learnLocationOf(baseUrl: string | undefined): LearnLocation | undefined {
  return baseUrl ? classifyDocsUrl(baseUrl).learn : undefined;
}

function readBoldLabel(paragraph: Element): string | null {
  const nodes = Array.from(paragraph.childNodes).filter(
    (node) => !(node.nodeType === Node.TEXT_NODE && !(node.textContent ?? '').trim())
  );
  const only = nodes.length === 1 ? nodes[0] : undefined;
  if (!only || only.nodeType !== Node.ELEMENT_NODE) {
    return null;
  }
  const bold = only as Element;
  const tag = bold.tagName.toLowerCase();
  if ((tag !== 'strong' && tag !== 'b') || bold.children.length > 0) {
    return null;
  }
  const label = (bold.textContent ?? '').replace(/\s+/g, ' ').trim().replace(TRAILING_COLON, '');
  if (!label || label.length > LABEL_MAX_LENGTH || label.split(' ').length > LABEL_MAX_WORDS) {
    return null;
  }
  return SENTENCE_END.test(label) ? null : label;
}

/**
 * A callout is a blockquote whose first child is a paragraph holding nothing but a short bold label,
 * followed by at least one more element. The label text only chooses the color, so an unrecognized or
 * localized label still renders as a neutral callout titled with that label. A bold lead-in that shares
 * its paragraph with prose, a label with no body, and a plain quotation are all left as blockquotes.
 */
export function detectLearnCallout(blockquote: Element): LearnCallout | null {
  const hasStrayText = Array.from(blockquote.childNodes).some(
    (node) => node.nodeType === Node.TEXT_NODE && (node.textContent ?? '').trim() !== ''
  );
  const [labelParagraph, ...body] = Array.from(blockquote.children);
  if (hasStrayText || !labelParagraph || labelParagraph.tagName.toLowerCase() !== 'p' || body.length === 0) {
    return null;
  }
  const label = readBoldLabel(labelParagraph);
  if (!label) {
    return null;
  }
  return { label, type: CALLOUT_TYPES[label.toLowerCase()], body };
}

export function learnCalloutClassName(type: LearnCalloutType | undefined): string {
  return type ? `admonition admonition-${type}` : 'admonition';
}

export const LEARN_COVER_META_CLASS = 'learn-cover-meta';

function removeFirstTitle(elements: Array<ParsedElement | string>): {
  elements: Array<ParsedElement | string>;
  removed: boolean;
} {
  for (let index = 0; index < elements.length; index++) {
    const element = elements[index]!;
    if (typeof element === 'string') {
      continue;
    }
    if (element.type === 'h1') {
      return { elements: [...elements.slice(0, index), ...elements.slice(index + 1)], removed: true };
    }
    const inner = removeFirstTitle(element.children);
    if (inner.removed) {
      const replaced: ParsedElement = { ...element, children: inner.elements };
      return { elements: [...elements.slice(0, index), replaced, ...elements.slice(index + 1)], removed: true };
    }
  }
  return { elements, removed: false };
}

/**
 * Drops the cover's own `h1` when the table-of-contents hero already shows the title. Only a Learn
 * journey cover is touched; every other page keeps its heading.
 */
export function omitLearnCoverTitle(elements: ParsedElement[], baseUrl: string | undefined): ParsedElement[] {
  if (learnLocationOf(baseUrl)?.kind !== 'journey') {
    return elements;
  }
  return removeFirstTitle(elements).elements as ParsedElement[];
}
