import type { CatalogPackage } from '../types/package-catalog.types';

export function catalogIdentity(item: Pick<CatalogPackage, 'id' | 'source'>): string {
  return `${item.source}:${item.id}`;
}
