/**
 * @jest-environment node
 */

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { commandSummary } from '../commands/manifest';
import { SyncTranslationsCommand } from '../commands/sync-translations';
import { buildServer } from '../mcp/server';

const FULL_FORM = ['same change', 'sync-translations', '--accept'];
const SHORT_FORM = ['same change', 'i18n/'];
const NO_WRITER = 'no command writes translated text';
const TOOL_FORM = [...SHORT_FORM, 'cannot read or write', NO_WRITER];
const ANY_TEXT_EDIT = 'adds, changes or removes';
const TEXT_EDIT_FORM = [...SHORT_FORM, 'add, change or remove translated text'];

async function withClient<T>(read: (client: Client) => Promise<T>): Promise<T> {
  const server = buildServer();
  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'translation-rule-test', version: '0' }, { capabilities: {} });
  await client.connect(clientTransport);
  try {
    return await read(client);
  } finally {
    await client.close();
    await server.close();
  }
}

const startRules = () =>
  withClient(async (client) => {
    const result = await client.callTool({ name: 'pathfinder_authoring_start', arguments: {} });
    const [block] = result.content as Array<{ text: string }>;
    return (JSON.parse(block!.text) as { rules: string[] }).rules;
  });

const toolDescription = (name: string) =>
  withClient(async (client) => {
    const { tools } = await client.listTools();
    return tools.find((tool) => tool.name === name)?.description ?? '';
  });

const docPart = (file: string, start: string, end: string) => {
  const text = fs.readFileSync(path.resolve(__dirname, '../../../docs/developer', file), 'utf8');
  const from = text.indexOf(start);
  const to = from < 0 ? -1 : text.indexOf(end, from + start.length);
  return to < 0 ? '' : text.slice(from, to);
};

const summaryOf = (name: string) => async () => commandSummary(name) ?? '';

const SURFACES: Array<[string, string[], () => Promise<string>]> = [
  [
    'pathfinder_authoring_start rules',
    [...FULL_FORM, ANY_TEXT_EDIT, 'for any reason', 'cannot read or write', NO_WRITER],
    async () => (await startRules()).find((rule) => rule.startsWith('Translations:')) ?? '',
  ],
  ['pathfinder_manage_block description', TOOL_FORM, () => toolDescription('pathfinder_manage_block')],
  ['pathfinder_manage_guide description', TOOL_FORM, () => toolDescription('pathfinder_manage_guide')],
  ['add-block summary', TEXT_EDIT_FORM, summaryOf('add-block')],
  ['add-step summary', TEXT_EDIT_FORM, summaryOf('add-step')],
  ['edit-block summary', TEXT_EDIT_FORM, summaryOf('edit-block')],
  ['remove-block summary', [...SHORT_FORM, 'same step ids'], summaryOf('remove-block')],
  ['rename-block summary', SHORT_FORM, summaryOf('rename-block')],
  ['set-manifest summary', SHORT_FORM, summaryOf('set-manifest')],
  ['sync-translations summary', SHORT_FORM, summaryOf('sync-translations')],
  [
    'sync-translations --accept description',
    [...SHORT_FORM, 'human act', 'for any reason'],
    async () => SyncTranslationsCommand.shape.accept.description ?? '',
  ],
  [
    'package-authoring.md',
    [...FULL_FORM, ANY_TEXT_EDIT, 'Removed text', 'for any reason', 'same step ids', 'stays stale'],
    async () => docPart('package-authoring.md', '### Keep translations in step with English edits', '\n## '),
  ],
  [
    'MCP_SERVER.md',
    [...FULL_FORM, ANY_TEXT_EDIT, NO_WRITER],
    async () => docPart('MCP_SERVER.md', '**Translations.**', '\n\n'),
  ],
  [
    'json-guide-format.md',
    [...FULL_FORM, ANY_TEXT_EDIT],
    async () => docPart('interactive-examples/json-guide-format.md', '**Translated guides:**', '\n\n'),
  ],
];

describe('translation rule on every authoring surface', () => {
  it.each(SURFACES)('%s carries the rule', async (_surface, markers, read) => {
    const text = await read();
    expect(markers.filter((marker) => !text.includes(marker))).toEqual([]);
  });
});
