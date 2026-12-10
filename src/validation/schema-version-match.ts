/** The schemaVersion rule both package gates share. A value either file leaves out is never a mismatch. */
export function schemaVersionMismatchMessage(contentVersion: unknown, manifestVersion: unknown): string | undefined {
  if (typeof contentVersion !== 'string' || typeof manifestVersion !== 'string' || contentVersion === manifestVersion) {
    return undefined;
  }
  // Not set-manifest: authoring commands read through readPackage, which mints ids by an older rule than stamp-ids.
  return (
    `schemaVersion mismatch: content.json has "${contentVersion}", manifest.json has "${manifestVersion}". ` +
    `Set "schemaVersion" in content.json to "${manifestVersion}" to match manifest.json.`
  );
}
