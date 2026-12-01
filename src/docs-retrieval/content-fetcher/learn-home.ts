// The Grafana Learn home as a journey directory (docs/design/GRAFANA_LEARN.md, sections 5 and 9).
// The home page publishes only a heading and a tagline; its `index.json` lists the journeys. The directory is
// appended to the present document, so any failure here leaves the page exactly as published.

import type { ContentFetchOptions } from '../../types/content.types';
import { DEFAULT_CONTENT_FETCH_TIMEOUT } from '../../constants';
import { classifyDocsUrl } from '../../lib/docs-url-family';
import { logger } from '../../lib/logging';
import { fetchGuideResource } from '../../lib/telemetry/guide-load';
import { escapeHtml, isGrafanaDocsUrl, isTrustedFinalUrl, parseUrlSafely } from '../../security';
import { enforceHttps } from './fetch-raw';
import { parseIndexWeight } from './learn-index-weight';

const LEARN_ORIGIN = 'https://grafana.com';
// The directory is optional, so a stalled index must not hold the page for the full content timeout.
const INDEX_FETCH_TIMEOUT = 3000;

export interface LearnHomeEntry {
  title: string;
  url: string;
  description?: string;
  duration?: string;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/** The home's `index.json` sits beside the page, whatever file or trailing slash the page URL carries. */
function homeIndexUrl(pageUrl: string): string | undefined {
  const url = parseUrlSafely(pageUrl);
  const directory = url?.pathname.replace(/\/(?:unstyled\.html|content(?:\.[\w-]+)?\.json)$/, '').replace(/\/+$/, '');
  return url && directory !== undefined ? `${url.origin}${directory}/index.json` : undefined;
}

function resolveAgainstLearnOrigin(permalink: string): URL | null {
  try {
    return new URL(permalink, LEARN_ORIGIN);
  } catch {
    return null;
  }
}

function toEntry(raw: unknown): { entry: LearnHomeEntry; weight: number } | undefined {
  const record = asRecord(raw);
  const params = asRecord(record?.params);
  const permalink = nonEmptyString(record?.permalink);
  const title = nonEmptyString(params?.title) ?? nonEmptyString(params?.menutitle);
  if (!record || !params || !permalink || !title) {
    return undefined;
  }
  const layout = nonEmptyString(params.layout);
  if ((layout && layout !== 'journey') || asRecord(params.grafana)?.skip === true) {
    return undefined;
  }

  const resolved = resolveAgainstLearnOrigin(permalink);
  if (!resolved) {
    return undefined;
  }
  const url = `${resolved.origin}${resolved.pathname}`;
  if (!isGrafanaDocsUrl(url) || classifyDocsUrl(url).learn?.kind !== 'journey') {
    return undefined;
  }

  return {
    entry: {
      title,
      url,
      description: nonEmptyString(params.description),
      duration: nonEmptyString(asRecord(params.journey)?.duration),
    },
    weight: parseIndexWeight(params.weight) ?? Number.POSITIVE_INFINITY,
  };
}

/**
 * The journeys of a Learn home `index.json`, in the order the website navigation shows them: ascending numeric
 * `params.weight`, a missing weight last, array order for ties. The `search` entry is a page rather than a
 * journey, so it never appears; an entry that is not a Learn journey on a Grafana docs host is dropped too.
 */
export function selectLearnHomeEntries(index: unknown): LearnHomeEntry[] {
  if (!Array.isArray(index)) {
    return [];
  }
  const ordered = index
    .map(toEntry)
    .flatMap((candidate, position) => (candidate ? [{ ...candidate, position }] : []))
    .sort((a, b) => (a.weight === b.weight ? a.position - b.position : a.weight < b.weight ? -1 : 1));
  const seen = new Set<string>();
  return ordered.flatMap(({ entry }) => (seen.has(entry.url) ? [] : (seen.add(entry.url), [entry])));
}

export function renderLearnHomeDirectoryHtml(entries: LearnHomeEntry[]): string {
  if (entries.length === 0) {
    return '';
  }
  const items = entries.map(({ title, url, description, duration }) => {
    const parts = [`<a href="${escapeHtml(url)}">${escapeHtml(title)}</a>`];
    if (description) {
      parts.push(`<p class="learn-directory-description">${escapeHtml(description)}</p>`);
    }
    if (duration) {
      parts.push(`<p class="learn-directory-duration">${escapeHtml(duration)}</p>`);
    }
    return `<li>${parts.join('')}</li>`;
  });
  return `<ol class="learn-directory">${items.join('')}</ol>`;
}

function insertIntoArticle(html: string, directory: string): string {
  const close = html.toLowerCase().lastIndexOf('</article>');
  return close === -1 ? `${html}${directory}` : `${html.slice(0, close)}${directory}${html.slice(close)}`;
}

/**
 * Adds the journey directory to the Learn home document. Returns the document untouched for any other URL, and
 * when the index cannot be fetched, is not trusted, or lists no journey.
 */
export async function appendLearnHomeDirectory(
  html: string,
  pageUrl: string,
  options: ContentFetchOptions
): Promise<string> {
  if (classifyDocsUrl(pageUrl).learn?.kind !== 'home') {
    return html;
  }
  const indexUrl = homeIndexUrl(pageUrl);
  if (!indexUrl || !isTrustedFinalUrl(indexUrl) || !enforceHttps(indexUrl)) {
    return html;
  }

  try {
    const response = await fetchGuideResource(
      indexUrl,
      {
        method: 'GET',
        headers: { Accept: 'application/json', ...options.headers },
        redirect: 'follow',
        signal: AbortSignal.timeout(Math.min(options.timeout ?? DEFAULT_CONTENT_FETCH_TIMEOUT, INDEX_FETCH_TIMEOUT)),
      },
      options.loadContext,
      'index'
    );
    const finalUrl = response.url || indexUrl;
    if (!response.ok || !isTrustedFinalUrl(finalUrl) || !enforceHttps(finalUrl)) {
      return html;
    }
    const directory = renderLearnHomeDirectoryHtml(selectLearnHomeEntries(await response.json()));
    return directory ? insertIntoArticle(html, directory) : html;
  } catch (error) {
    logger.warn('Learn home index unavailable; showing the home page without a directory', {
      reason: error instanceof Error ? error.name : 'unknown',
    });
    return html;
  }
}
