const inSameChange = (action: string): string => `in a package with i18n/*.json, ${action} in the same change`;

export const CONTENT_EDIT_TRANSLATION_NOTE = `Edits content.json only: ${inSameChange("when you add, change or remove translated text (not just a selector or other structure), update every language's entry")}.`;

export const BLOCK_REMOVAL_TRANSLATION_NOTE = `Edits content.json only by default: ${inSameChange('if the block is gone for good, remove its entries from every language')}. To rebuild a block, keep its entries, reuse the block id and the same step ids (add-step --id), update the entries whose English changed and delete those of removed steps.`;

export const BLOCK_RENAME_TRANSLATION_NOTE = `Edits content.json only: ${inSameChange("first move the block's entry to the new id in every language")}.`;

export const MANIFEST_EDIT_TRANSLATION_NOTE = `Edits manifest.json, not the sidecars: ${inSameChange("when you change description or category, update every language's manifest entry")}.`;

export const STALE_TRANSLATION_NOTE =
  'A reviewed i18n/*.json translation whose English changed fails validate: update it in the same change, which lapses its review until a reviewer checks it.';

export const TRANSLATION_ACCEPT_NOTE =
  'A human act, by a translator confirming the text or a reviewer following the reviewer steps. An agent does not run it, and never, for any reason, sets reviewed or edits _sourceHash, _reviewHash, _available or baseRef: it updates i18n/*.json in the same change. --allow-stale-translations is for content CI.';

export const MCP_TOOL_TRANSLATION_LIMIT =
  'This tool cannot read or write i18n/*.json translation sidecars, and no command writes translated text. For a guide that ships them, if you have a shell in the package directory, edit content.json with pathfinder-cli, edit i18n/*.json yourself, then run sync-translations and validate --package; otherwise tell the user which translations still need updating in the same change.';

export const AUTHORING_START_TRANSLATION_RULE = [
  'Translations: an authoring session or artifact holds content.json and manifest.json only and cannot read or write i18n/*.json sidecars.',
  'For a guide that ships them, an English edit that adds, changes or removes translated text is not finished until every sidecar is updated in the same change.',
  'If you also have a shell in the package directory, edit content.json with the pathfinder-cli commands there instead of these tools, and edit i18n/*.json yourself, as no command writes translated text. Then run `pathfinder-cli sync-translations <dir>` and `pathfinder-cli validate --package <dir>`. Without a shell, tell the user which translations still need updating.',
  'Never run `sync-translations --accept`, set `reviewed`, or edit `baseRef` or an underscore field, for any reason.',
].join(' ');
