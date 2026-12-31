import { z } from 'zod';

import { SnippetCatalogSchema } from '../../types/json-snippet.schema';
import { readJsonFile } from '../../validation/package-io';
import { resolveCliPath } from './file-loader';
import { renderError } from './output';
import { PackageIOError } from './package-io/errors';

export const snippetsCatalogParam = z
  .string()
  .optional()
  .describe('Before writing, check every snippet-ref ID against this generated snippets catalog')
  .meta({ role: 'io' });

export function loadSnippetCatalogIds(catalogPath: string): ReadonlySet<string> {
  const absolutePath = resolveCliPath(catalogPath);
  const read = readJsonFile(absolutePath, SnippetCatalogSchema);

  if (!read.ok) {
    const detail =
      read.code === 'schema_validation'
        ? read.issues?.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ')
        : read.message;

    throw new Error(`Cannot use snippets catalog "${absolutePath}": ${detail ?? 'unknown error'}`);
  }

  return new Set(Object.keys(read.data));
}

export function loadAuthoringSnippetCatalog(catalogPath: string | undefined): ReadonlySet<string> | undefined {
  if (catalogPath === undefined) {
    return undefined;
  }
  try {
    return loadSnippetCatalogIds(catalogPath);
  } catch (err) {
    throw new PackageIOError({ code: 'INVALID_OPTIONS', message: renderError(err) });
  }
}
