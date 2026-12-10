/**
 * @jest-environment node
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import type { ContentJson, ManifestJson } from '../../types/package.types';
import { validatePackage } from '../../validation/validate-package';
import { runValidateCli, ValidateCliCommand } from '../commands/validate';
import { readPackage, validatePackageState } from '../utils/package-io';

const MISMATCH =
  'schemaVersion mismatch: content.json has "1.0.0", manifest.json has "1.1.0". ' +
  'Set "schemaVersion" in content.json to "1.1.0" to match manifest.json.';

let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'schema-version-'));
});

afterEach(() => {
  jest.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

/** A valid guide package; `undefined` leaves the field out of that file. */
function writePackage(contentVersion: string | undefined, manifestVersion: string | undefined): string {
  const dir = path.join(root, 'versioned');
  fs.mkdirSync(dir, { recursive: true });
  const content = {
    ...(contentVersion === undefined ? {} : { schemaVersion: contentVersion }),
    id: 'versioned',
    title: 'Versioned guide',
    blocks: [{ type: 'markdown', id: 'intro', content: 'Hello' }],
  };
  const manifest = {
    ...(manifestVersion === undefined ? {} : { schemaVersion: manifestVersion }),
    id: 'versioned',
    type: 'guide',
    repository: 'interactive-tutorials',
    category: 'testing',
  };
  fs.writeFileSync(path.join(dir, 'content.json'), JSON.stringify(content, null, 2));
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  return dir;
}

describe('validate --package', () => {
  it('rejects a schemaVersion mismatch between content.json and manifest.json', () => {
    const result = validatePackage(writePackage('1.0.0', '1.1.0'));

    expect(result.isValid).toBe(false);
    expect(result.errors).toContainEqual({
      message: MISMATCH,
      path: ['schemaVersion'],
      code: 'SCHEMA_VERSION_MISMATCH',
    });
  });

  it('fails the command with the message', async () => {
    const lines: string[] = [];
    jest.spyOn(console, 'log').mockImplementation((line: unknown) => {
      lines.push(String(line));
    });

    const outcome = await runValidateCli(ValidateCliCommand.parse({ package: writePackage('1.0.0', '1.1.0') }));

    expect(outcome.status).toBe('error');
    expect(lines).toContain(`  ❌ ERROR: ${MISMATCH}`);
  });

  it('passes a package whose files agree', () => {
    const result = validatePackage(writePackage('1.1.0', '1.1.0'));

    expect(result.isValid).toBe(true);
    expect(result.errors).toEqual([]);
  });

  it('keeps the default and its info message when the manifest leaves schemaVersion out', () => {
    const result = validatePackage(writePackage('1.0.0', undefined));

    expect(result.isValid).toBe(true);
    expect(result.messages).toContainEqual(
      expect.objectContaining({
        severity: 'info',
        message: 'manifest.json: "schemaVersion" not specified, defaulting to "1.1.0"',
      })
    );
  });

  it('does not compare when content.json leaves schemaVersion out', () => {
    expect(validatePackage(writePackage(undefined, '1.0.0')).isValid).toBe(true);
  });
});

describe('the authoring gate', () => {
  it('reports the same mismatch with the same message', () => {
    const state = readPackage(writePackage('1.0.0', '1.1.0'), { mintIds: false });
    const outcome = validatePackageState(state.content, state.manifest, {
      manifestSchemaVersionAuthored: state.manifestSchemaVersionAuthored,
    });

    expect(outcome.ok).toBe(false);
    expect(outcome.issues).toContainEqual({
      code: 'SCHEMA_VERSION_MISMATCH',
      message: MISMATCH,
      path: ['schemaVersion'],
    });
  });

  it('never points at set-manifest', () => {
    const content = { schemaVersion: '1.0.0', id: 'x', title: 'X', blocks: [] } as unknown as ContentJson;
    const manifest = {
      schemaVersion: '1.1.0',
      id: 'x',
      type: 'guide',
      repository: 'interactive-tutorials',
    } as unknown as ManifestJson;
    const messages = validatePackageState(content, manifest).issues.map((issue) => issue.message);

    expect(messages).toContain(MISMATCH);
    expect(messages.join('\n')).not.toContain('set-manifest');
  });

  it('still skips a manifest schemaVersion that was defaulted, not authored', () => {
    const state = readPackage(writePackage('1.0.0', undefined), { mintIds: false });
    const outcome = validatePackageState(state.content, state.manifest, {
      manifestSchemaVersionAuthored: state.manifestSchemaVersionAuthored,
    });

    expect(outcome.issues.map((issue) => issue.code)).not.toContain('SCHEMA_VERSION_MISMATCH');
  });
});
