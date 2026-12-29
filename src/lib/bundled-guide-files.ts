import type { BundledInteractivesIndex } from '../types/context.types';
import { isAuthoringGuideAvailable } from '../utils/authoring-guide-enablement';

type BundledRef =
  | { kind: 'wysiwyg-preview' }
  | { kind: 'e2e-test' }
  | { kind: 'package'; relativePath: string }
  | { kind: 'indexed'; id: string }
  | { kind: 'invalid'; reason: string };

const SAFE_BUNDLED_PACKAGE_PATH = /^[a-z0-9][a-z0-9-]*\/[a-z0-9][a-z0-9._-]*\.json$/;

export function parseBundledUrl(url: string): BundledRef {
  const contentId = url.replace('bundled:', '');
  if (contentId === 'wysiwyg-preview') {
    return { kind: 'wysiwyg-preview' };
  }
  if (contentId === 'e2e-test') {
    return { kind: 'e2e-test' };
  }
  if (contentId.includes('/') && contentId.endsWith('.json')) {
    return SAFE_BUNDLED_PACKAGE_PATH.test(contentId)
      ? { kind: 'package', relativePath: contentId }
      : { kind: 'invalid', reason: `Invalid bundled package path: ${contentId}` };
  }
  if (contentId.length === 0) {
    return { kind: 'invalid', reason: 'Empty bundled URL' };
  }
  return { kind: 'indexed', id: contentId };
}

export async function readBundledJson(relativePath: string): Promise<unknown> {
  const { default: json } = await import(/* webpackInclude: /\.json$/ */ `../bundled-interactives/${relativePath}`);
  return json;
}

export function findBundledInteractive(id: string) {
  const indexData = require('../bundled-interactives/index.json') as BundledInteractivesIndex;
  return indexData.interactives.find((item) => item.id === id);
}

export async function preloadBundledInteractive(url: string): Promise<void> {
  if (!isAuthoringGuideAvailable(url)) {
    return;
  }
  const ref = parseBundledUrl(url);
  if (ref.kind === 'package') {
    await readBundledJson(ref.relativePath);
  } else if (ref.kind === 'indexed') {
    const interactive = findBundledInteractive(ref.id);
    if (interactive) {
      await readBundledJson(interactive.filename || `${ref.id}.json`);
    }
  }
}
