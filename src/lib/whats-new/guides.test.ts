import bundledRepository from '../../bundled-interactives/repository.json';
import type { RepositoryJson } from '../../types/package.types';
import { CANONICAL_CONTENT_FILE } from '../guide-content-file';
import { bundledCatalog } from '../package-catalog';
import { WHATS_NEW_GUIDES, guideForWhatsNewEntry } from './guides';

const repository = bundledRepository as RepositoryJson;
const guides = Object.entries(WHATS_NEW_GUIDES);

function packageId(url: string): string | undefined {
  return url.match(new RegExp(`^bundled:([a-z0-9-]+)/${CANONICAL_CONTENT_FILE.replace('.', '\\.')}$`))?.[1];
}

describe("What's New guides", () => {
  it.each(guides)('maps %s to a bundled package that exists', (_guid, guide) => {
    const id = packageId(guide.url);
    expect(id).toBeDefined();
    expect(repository[id!]).toEqual(expect.objectContaining({ type: 'guide', path: `${id}/` }));
  });

  it.each(guides)('keeps the guide for %s out of Browse', (_guid, guide) => {
    const catalogIds = bundledCatalog(repository, {}).map(({ id }) => id);
    expect(catalogIds).not.toContain(packageId(guide.url));
  });

  it('returns no guide for unmapped or inherited keys', () => {
    expect(guideForWhatsNewEntry('https://grafana.com/whats-new/unmapped')).toBeUndefined();
    expect(guideForWhatsNewEntry('constructor')).toBeUndefined();
  });
});
