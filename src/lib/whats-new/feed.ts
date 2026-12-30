import { z } from 'zod';

import { isGrafanaDocsUrl } from '../../security';
import { logger } from '../logging';
import { currentPlatform, type GrafanaPlatform } from '../platform';
import { StorageKeys } from '../storage-keys';

export const WHATS_NEW_FEED_URL = 'https://grafana.com/whats-new/index.json';
export const WHATS_NEW_WINDOW_DAYS = 45;

const DAY_MS = 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 15_000;
const MAX_DESCRIPTION_LENGTH = 280;
const CLOUD_DOCS_PATH = '/docs/grafana-cloud/';

export interface WhatsNewEntry {
  guid: string;
  title: string;
  description: string;
  publishedAt: number;
  tags: string[];
  /** The entry's documentation URL for this stack's edition, present only when Pathfinder already trusts it as a docs page. */
  docsUrl?: string;
}

/** Keeps the valid elements of an optional list, so one malformed element does not drop its entry. */
function lenientList<T extends z.ZodType>(element: T) {
  return z
    .unknown()
    .optional()
    .transform((value): Array<z.output<T>> =>
      Array.isArray(value)
        ? value.flatMap((item) => {
            const parsed = element.safeParse(item);
            return parsed.success ? [parsed.data] : [];
          })
        : []
    );
}

const RawEntrySchema = z.object({
  guid: z.string().min(1),
  title: z.string().min(1),
  description: z.string().nullish(),
  release_date: z.string(),
  tags: lenientList(z.string()),
  documentation_urls: lenientList(z.object({ url: z.string() })),
  internal_only: z.boolean().nullish(),
});

const EntrySchema = z.object({
  guid: z.string(),
  title: z.string(),
  description: z.string(),
  publishedAt: z.number(),
  tags: z.array(z.string()),
  docsUrl: z.string().optional(),
});

const SessionCacheSchema = z.object({ entries: z.array(EntrySchema) });

export function windowStart(now: number, windowDays = WHATS_NEW_WINDOW_DAYS): number {
  return now - windowDays * DAY_MS;
}

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function truncate(text: string): string {
  if (text.length <= MAX_DESCRIPTION_LENGTH) {
    return text;
  }
  const cut = text.slice(0, MAX_DESCRIPTION_LENGTH);
  const lastSpace = cut.lastIndexOf(' ');
  return `${(lastSpace > 0 ? cut.slice(0, lastSpace) : cut).trimEnd()}\u2026`;
}

/** Feed descriptions are HTML; the card renders them as plain text only. */
export function htmlToPlainText(html: string): string {
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  parsed.body.querySelectorAll('script, style, noscript, template').forEach((node) => node.remove());
  return truncate(collapseWhitespace(parsed.body.textContent ?? ''));
}

function docsEdition(url: string): GrafanaPlatform {
  return new URL(url).pathname.startsWith(CLOUD_DOCS_PATH) ? 'cloud' : 'oss';
}

/** The first trusted link for this edition, else the entry's first link when trusted. */
export function pickDocsUrl(urls: readonly string[], platform: GrafanaPlatform): string | undefined {
  const match = urls.find((url) => isGrafanaDocsUrl(url) && docsEdition(url) === platform);
  if (match) {
    return match;
  }
  const first = urls[0];
  return first && isGrafanaDocsUrl(first) ? first : undefined;
}

function toEntry(raw: unknown, platform: GrafanaPlatform): WhatsNewEntry | undefined {
  const parsed = RawEntrySchema.safeParse(raw);
  if (!parsed.success || parsed.data.internal_only === true) {
    return undefined;
  }
  const { guid, title, description, release_date, tags, documentation_urls } = parsed.data;
  const publishedAt = Date.parse(release_date);
  if (Number.isNaN(publishedAt)) {
    return undefined;
  }
  const docsUrl = pickDocsUrl(
    documentation_urls.map((link) => link.url),
    platform
  );
  return {
    guid,
    title: collapseWhitespace(title),
    description: description ? htmlToPlainText(description) : '',
    publishedAt,
    tags,
    ...(docsUrl && { docsUrl }),
  };
}

export function parseWhatsNewFeed(raw: unknown, platform: GrafanaPlatform): WhatsNewEntry[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.flatMap((item) => toEntry(item, platform) ?? []);
}

function readSessionCache(): WhatsNewEntry[] | undefined {
  try {
    const stored = sessionStorage.getItem(StorageKeys.WHATS_NEW_FEED_CACHE);
    if (!stored) {
      return undefined;
    }
    const parsed = SessionCacheSchema.safeParse(JSON.parse(stored));
    return parsed.success ? parsed.data.entries : undefined;
  } catch {
    return undefined;
  }
}

function writeSessionCache(entries: WhatsNewEntry[]): void {
  try {
    sessionStorage.setItem(StorageKeys.WHATS_NEW_FEED_CACHE, JSON.stringify({ entries }));
  } catch {
    // The in-memory copy still serves this page load.
  }
}

async function fetchRecentEntries(now: number): Promise<WhatsNewEntry[]> {
  const cached = readSessionCache();
  if (cached) {
    return cached;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(WHATS_NEW_FEED_URL, { signal: controller.signal, credentials: 'omit' });
    if (!response.ok) {
      logger.warn('[whats-new] Feed unavailable', { reason: 'http_status', status: response.status });
      return [];
    }
    const raw: unknown = await response.json();
    const parsed = parseWhatsNewFeed(raw, currentPlatform());
    if (parsed.length === 0) {
      logger.warn('[whats-new] Feed had no readable entries', { reason: 'schema_mismatch' });
      return [];
    }
    const cutoff = windowStart(now);
    const entries = parsed.filter((entry) => entry.publishedAt >= cutoff);
    writeSessionCache(entries);
    return entries;
  } catch (error) {
    const reason = error instanceof DOMException && error.name === 'AbortError' ? 'timeout' : 'fetch_error';
    logger.warn('[whats-new] Feed fetch failed', { reason, error });
    return [];
  } finally {
    clearTimeout(timer);
  }
}

let feedRequest: Promise<WhatsNewEntry[]> | undefined;

/** Fetches the feed at most once per page load and once per tab session; resolves to [] on any failure. */
export function loadWhatsNewEntries(now: number = Date.now()): Promise<WhatsNewEntry[]> {
  feedRequest ??= fetchRecentEntries(now);
  return feedRequest;
}

export function resetWhatsNewFeedForTests(): void {
  feedRequest = undefined;
}
