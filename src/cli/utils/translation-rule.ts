const inSameChange = (action: string): string => `in a package with i18n/*.json, ${action} in the same change`;

export const CONTENT_EDIT_TRANSLATION_NOTE = `Edits content.json only: ${inSameChange("update every language's entry")}.`;

export const BLOCK_REMOVAL_TRANSLATION_NOTE = `Edits content.json only by default: ${inSameChange('remove its entries from every language')}.`;

export const BLOCK_RENAME_TRANSLATION_NOTE = `Edits content.json only: ${inSameChange("first move the block's entry to the new id in every language")}.`;

export const MANIFEST_EDIT_TRANSLATION_NOTE = `Edits manifest.json, not the sidecars: ${inSameChange("when you change description or category, update every language's manifest entry")}.`;

export const STALE_TRANSLATION_NOTE =
  'A reviewed i18n/*.json translation whose English changed fails validate: update it in the same change, which lapses its review until a reviewer checks it.';

export const TRANSLATION_ACCEPT_NOTE =
  'A human act, by a translator confirming the text or a reviewer following the reviewer steps. An agent does not run it, set reviewed, or edit _sourceHash, _reviewHash, _available or baseRef to clear a finding: it updates i18n/*.json in the same change. --allow-stale-translations is for content CI.';

export const MCP_TOOL_TRANSLATION_LIMIT =
  'This tool cannot read or write i18n/*.json translation sidecars, so for a guide that ships them edit with the pathfinder-cli commands in the package directory if you have a shell, and otherwise tell the user which translations still need updating in the same change.';

export const AUTHORING_START_TRANSLATION_RULE = [
  'Translations: an authoring session or artifact holds content.json and manifest.json only and cannot read or write i18n/*.json sidecars.',
  'For a guide that ships them, an English edit is not finished until every sidecar is updated in the same change.',
  'If you also have a shell in the package directory, edit with the pathfinder-cli commands there instead of these tools, then run `pathfinder-cli sync-translations <dir>` and `pathfinder-cli validate --package <dir>`; otherwise tell the user which translations still need updating.',
  '`sync-translations --accept`, `reviewed` and underscore fields belong to humans: never use them to clear a finding.',
].join(' ');
