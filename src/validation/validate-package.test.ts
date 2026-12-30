/**
 * Package Validation Tests (Layer 1)
 *
 * Integration tests for validatePackage and validatePackageTree
 * with sample package trees (valid and invalid, with and without manifest.json).
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { ManifestJsonSchema } from '../types/package.schema';
import { validatePackage, validatePackageTree } from './validate-package';

function createTmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'pathfinder-validate-pkg-'));
}

function writeJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf-8');
}

describe('validatePackage', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = createTmpDir();
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('should validate a content-only package', () => {
    const pkgDir = path.join(tmpDir, 'my-guide');
    writeJson(path.join(pkgDir, 'content.json'), {
      id: 'my-guide',
      title: 'My guide',
      blocks: [{ type: 'markdown', content: '# Hello' }],
    });

    const result = validatePackage(pkgDir);
    expect(result.isValid).toBe(true);
    expect(result.packageId).toBe('my-guide');
    expect(result.errors).toHaveLength(0);
    expect(result.messages.some((m) => m.message.includes('standalone guide'))).toBe(true);
  });

  it('should validate a package with matching manifest', () => {
    const pkgDir = path.join(tmpDir, 'test-guide');
    writeJson(path.join(pkgDir, 'content.json'), {
      id: 'test-guide',
      title: 'Test guide',
      blocks: [{ type: 'markdown', content: '# Hello' }],
    });
    writeJson(path.join(pkgDir, 'manifest.json'), {
      id: 'test-guide',
      type: 'guide',
      description: 'A test guide',
      category: 'testing',
      startingLocation: '/test',
    });

    const result = validatePackage(pkgDir);
    expect(result.isValid).toBe(true);
    expect(result.packageId).toBe('test-guide');
    expect(result.errors).toHaveLength(0);
  });

  it('rejects a guide package with no blocks', () => {
    const pkgDir = path.join(tmpDir, 'empty-guide');
    writeJson(path.join(pkgDir, 'content.json'), {
      id: 'empty-guide',
      title: 'Empty guide',
      blocks: [],
    });
    writeJson(path.join(pkgDir, 'manifest.json'), {
      id: 'empty-guide',
      type: 'guide',
      category: 'testing',
    });

    const result = validatePackage(pkgDir);
    expect(result.isValid).toBe(false);
    expect(
      result.errors.some((e) => e.message.includes('empty-guide') && e.message.includes('needs at least one block'))
    ).toBe(true);
  });

  it('rejects a standalone guide with no blocks', () => {
    const pkgDir = path.join(tmpDir, 'empty-standalone');
    writeJson(path.join(pkgDir, 'content.json'), {
      id: 'empty-standalone',
      title: 'Empty standalone',
      blocks: [],
    });

    const result = validatePackage(pkgDir);
    expect(result.isValid).toBe(false);
    expect(
      result.errors.some(
        (e) => e.message.includes('empty-standalone') && e.message.includes('needs at least one block')
      )
    ).toBe(true);
  });

  it('accepts a container type package (path) with no blocks', () => {
    const pkgDir = path.join(tmpDir, 'valid-empty-path');
    writeJson(path.join(pkgDir, 'content.json'), {
      id: 'valid-empty-path',
      title: 'Valid empty path',
      blocks: [],
    });
    writeJson(path.join(pkgDir, 'manifest.json'), {
      id: 'valid-empty-path',
      type: 'path',
      category: 'testing',
      milestones: ['step-1'],
    });

    const result = validatePackage(pkgDir);
    expect(result.isValid).toBe(true);
  });

  it('accepts a container type package (journey) with no blocks', () => {
    const pkgDir = path.join(tmpDir, 'valid-empty-journey');
    writeJson(path.join(pkgDir, 'content.json'), {
      id: 'valid-empty-journey',
      title: 'Valid empty journey',
      blocks: [],
    });
    writeJson(path.join(pkgDir, 'manifest.json'), {
      id: 'valid-empty-journey',
      type: 'journey',
      category: 'testing',
      milestones: ['step-1'],
    });

    const result = validatePackage(pkgDir);
    expect(result.isValid).toBe(true);
  });

  it('does not emit empty-guide error for a path package with an invalid manifest', () => {
    const pkgDir = path.join(tmpDir, 'invalid-path-manifest');
    writeJson(path.join(pkgDir, 'content.json'), {
      id: 'invalid-path',
      title: 'Invalid path manifest',
      blocks: [],
    });
    writeJson(path.join(pkgDir, 'manifest.json'), {
      id: 'invalid-path',
      type: 'path',
    });

    const result = validatePackage(pkgDir);
    expect(result.isValid).toBe(false);
    expect(result.errors.some((e) => e.code === 'schema_validation')).toBe(true);
    expect(result.errors.some((e) => e.code === 'empty_guide_blocks')).toBe(false);
  });

  it('should error when content.json is missing', () => {
    const pkgDir = path.join(tmpDir, 'no-content');
    fs.mkdirSync(pkgDir, { recursive: true });

    const result = validatePackage(pkgDir);
    expect(result.isValid).toBe(false);
    expect(result.errors.some((e) => e.message.includes('content.json not found'))).toBe(true);
  });

  it('should error on invalid JSON in content.json', () => {
    const pkgDir = path.join(tmpDir, 'bad-json');
    fs.mkdirSync(pkgDir, { recursive: true });
    fs.writeFileSync(path.join(pkgDir, 'content.json'), '{bad json}', 'utf-8');

    const result = validatePackage(pkgDir);
    expect(result.isValid).toBe(false);
    expect(result.errors.some((e) => e.message.includes('not valid JSON'))).toBe(true);
  });

  it('should error on ID mismatch between content and manifest', () => {
    const pkgDir = path.join(tmpDir, 'mismatch');
    writeJson(path.join(pkgDir, 'content.json'), {
      id: 'content-id',
      title: 'Test',
      blocks: [],
    });
    writeJson(path.join(pkgDir, 'manifest.json'), {
      id: 'manifest-id',
      type: 'guide',
    });

    const result = validatePackage(pkgDir);
    expect(result.isValid).toBe(false);
    expect(result.errors.some((e) => e.code === 'id_mismatch')).toBe(true);
  });

  it('should error on invalid manifest schema', () => {
    const pkgDir = path.join(tmpDir, 'bad-manifest');
    writeJson(path.join(pkgDir, 'content.json'), {
      id: 'test',
      title: 'Test',
      blocks: [],
    });
    writeJson(path.join(pkgDir, 'manifest.json'), {
      type: 'invalid-type',
    });

    const result = validatePackage(pkgDir);
    expect(result.isValid).toBe(false);
  });

  it('should emit severity-based messages for missing manifest fields', () => {
    const pkgDir = path.join(tmpDir, 'minimal-manifest');
    writeJson(path.join(pkgDir, 'content.json'), {
      id: 'test',
      title: 'Test',
      blocks: [],
    });
    writeJson(path.join(pkgDir, 'manifest.json'), {
      id: 'test',
      type: 'guide',
    });

    const result = validatePackage(pkgDir);

    const infoMessages = result.messages.filter((m) => m.severity === 'info');
    const warnMessages = result.messages.filter((m) => m.severity === 'warn');

    expect(infoMessages.some((m) => m.message.includes('repository'))).toBe(true);
    expect(infoMessages.some((m) => m.message.includes('language'))).toBe(true);
    expect(warnMessages.some((m) => m.message.includes('description'))).toBe(true);
    expect(warnMessages.some((m) => m.message.includes('category'))).toBe(false);
  });

  describe('manifest category', () => {
    function validateWithCategory(name: string, category: unknown, type = 'guide') {
      const pkgDir = path.join(tmpDir, name);
      writeJson(path.join(pkgDir, 'content.json'), {
        id: 'test',
        title: 'Test',
        blocks: [{ type: 'markdown', content: '# Hello' }],
      });
      const manifest: Record<string, unknown> = { id: 'test', type };
      if (category !== undefined) {
        manifest.category = category;
      }
      if (type === 'path') {
        manifest.milestones = ['step-one'];
      }
      writeJson(path.join(pkgDir, 'manifest.json'), manifest);
      return validatePackage(pkgDir);
    }

    const categoryErrors = (result: ReturnType<typeof validatePackage>) =>
      result.errors.filter((e) => e.path?.[1] === 'category');

    it.each([
      ['missing', undefined],
      ['empty', ''],
      ['whitespace-only', '   '],
      ['null', null],
    ])('fails when category is %s', (name, category) => {
      const result = validateWithCategory(`category-${name}`, category);
      expect(result.isValid).toBe(false);
      expect(categoryErrors(result)).toHaveLength(1);
    });

    it('names the fix when category is missing', () => {
      const result = validateWithCategory('category-fix', undefined);
      expect(categoryErrors(result)[0]?.message).toContain('set-manifest <dir> --category');
    });

    it.each(['onboarding', 'general', 'anything-goes'])('accepts any non-blank value (%s)', (category) => {
      const result = validateWithCategory(`category-ok-${category}`, category);
      expect(result.isValid).toBe(true);
      expect(categoryErrors(result)).toHaveLength(0);
    });

    it('applies to paths as well as guides', () => {
      const result = validateWithCategory('category-path', undefined, 'path');
      expect(result.isValid).toBe(false);
      expect(categoryErrors(result)).toHaveLength(1);
    });

    it('does not make the runtime manifest schema reject a missing category', () => {
      expect(ManifestJsonSchema.safeParse({ id: 'test', type: 'guide' }).success).toBe(true);
    });

    it('does not fail a package with no manifest', () => {
      const pkgDir = path.join(tmpDir, 'category-no-manifest');
      writeJson(path.join(pkgDir, 'content.json'), {
        id: 'test',
        title: 'Test',
        blocks: [{ type: 'markdown', content: '# Hello' }],
      });
      expect(validatePackage(pkgDir).isValid).toBe(true);
    });
  });

  it('should warn on asset references to missing files', () => {
    const pkgDir = path.join(tmpDir, 'missing-asset');
    writeJson(path.join(pkgDir, 'content.json'), {
      id: 'test',
      title: 'Test',
      blocks: [{ type: 'markdown', content: 'See image: ![diagram](./assets/diagram.png)' }],
    });

    const result = validatePackage(pkgDir);
    expect(result.isValid).toBe(true);
    expect(result.warnings.some((w) => w.type === 'missing-asset')).toBe(true);
  });

  it('should not warn on asset references when files exist', () => {
    const pkgDir = path.join(tmpDir, 'has-assets');
    writeJson(path.join(pkgDir, 'content.json'), {
      id: 'test',
      title: 'Test',
      blocks: [{ type: 'markdown', content: 'See: ![](./assets/diagram.png)' }],
    });
    fs.mkdirSync(path.join(pkgDir, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(pkgDir, 'assets', 'diagram.png'), 'fake-image', 'utf-8');

    const result = validatePackage(pkgDir);
    expect(result.warnings.filter((w) => w.type === 'missing-asset')).toHaveLength(0);
  });

  it('checks both forms of package-relative image sources on nested carousel items', () => {
    const pkgDir = path.join(tmpDir, 'carousel-assets');
    writeJson(path.join(pkgDir, 'content.json'), {
      id: 'test',
      title: 'Test',
      blocks: [
        {
          type: 'collapsible',
          blocks: [
            {
              type: 'carousel',
              items: [
                { src: 'assets/present.png', alt: 'Existing image' },
                { src: './assets/missing.png', alt: 'Missing image' },
                { src: 'assets/absent.png#details', alt: 'Another missing image' },
                { src: 'https://example.com/assets/remote.png', alt: 'Remote image' },
              ],
            },
          ],
        },
      ],
    });
    fs.mkdirSync(path.join(pkgDir, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(pkgDir, 'assets', 'present.png'), 'fake-image');

    const result = validatePackage(pkgDir);
    expect(result.isValid).toBe(true);
    expect(result.warnings.filter((w) => w.type === 'missing-asset').map((w) => w.path)).toEqual([
      ['content.json', 'assets', 'missing.png'],
      ['content.json', 'assets', 'absent.png'],
    ]);
  });

  it('resolves encoded carousel asset names in both package-relative source forms', () => {
    const pkgDir = path.join(tmpDir, 'encoded-carousel-assets');
    writeJson(path.join(pkgDir, 'content.json'), {
      id: 'test',
      title: 'Test',
      blocks: [
        {
          type: 'carousel',
          items: [
            { src: 'assets/my%20image.png', alt: 'First image' },
            { src: './assets/my%20image.png', alt: 'Second image' },
            { src: 'assets/my%20image.png#preview', alt: 'Third image' },
            { src: './assets/my%20image.png#preview', alt: 'Fourth image' },
            { src: 'assets/my%20image.png?width=400', alt: 'Fifth image' },
            { src: './assets/my%20image.png?width=400', alt: 'Sixth image' },
          ],
        },
      ],
    });
    fs.mkdirSync(path.join(pkgDir, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(pkgDir, 'assets', 'my image.png'), 'fake-image');

    const result = validatePackage(pkgDir);
    expect(result.isValid).toBe(true);
    expect(result.warnings.filter((w) => w.type === 'missing-asset')).toHaveLength(0);
  });

  it('does not resolve encoded carousel escapes outside the assets directory', () => {
    const pkgDir = path.join(tmpDir, 'escaping-carousel-assets');
    writeJson(path.join(pkgDir, 'content.json'), {
      id: 'test',
      title: 'Test',
      blocks: [
        {
          type: 'carousel',
          items: [
            { src: 'assets/..%2Foutside.png', alt: 'First image' },
            { src: './assets/%2e%2e%2foutside.png', alt: 'Second image' },
            { src: 'assets/%2e%2e/outside.png', alt: 'Third image' },
            { src: 'assets/../outside.png', alt: 'Fourth image' },
            { src: './assets/%2e%2e/outside.png#preview', alt: 'Fifth image' },
            { src: './assets/../outside.png?width=400', alt: 'Sixth image' },
          ],
        },
      ],
    });
    fs.writeFileSync(path.join(pkgDir, 'outside.png'), 'outside-assets');

    const result = validatePackage(pkgDir);
    expect(result.warnings.filter((w) => w.type === 'missing-asset').map((w) => w.path)).toEqual([
      ['content.json', 'assets', '%2e%2e%2foutside.png'],
      ['content.json', 'assets', '%2e%2e/outside.png'],
      ['content.json', 'assets', '../outside.png'],
      ['content.json', 'assets', '..%2Foutside.png'],
      ['content.json', 'assets', '%2e%2e/outside.png'],
      ['content.json', 'assets', '../outside.png'],
    ]);
  });

  it('should validate testEnvironment with recognized tiers', () => {
    const pkgDir = path.join(tmpDir, 'test-env');
    writeJson(path.join(pkgDir, 'content.json'), {
      id: 'test',
      title: 'Test',
      blocks: [{ type: 'markdown', content: '# Hello' }],
    });
    writeJson(path.join(pkgDir, 'manifest.json'), {
      id: 'test',
      type: 'guide',
      category: 'testing',
      testEnvironment: { tier: 'managed', minVersion: '11.0.0' },
    });

    const result = validatePackage(pkgDir);
    expect(result.isValid).toBe(true);
    expect(result.messages.filter((m) => m.message.includes('not a recognized tier'))).toHaveLength(0);
  });

  it('should warn on unrecognized testEnvironment tier', () => {
    const pkgDir = path.join(tmpDir, 'bad-tier');
    writeJson(path.join(pkgDir, 'content.json'), {
      id: 'test',
      title: 'Test',
      blocks: [],
    });
    writeJson(path.join(pkgDir, 'manifest.json'), {
      id: 'test',
      type: 'guide',
      testEnvironment: { tier: 'unknown-tier' },
    });

    const result = validatePackage(pkgDir);
    expect(result.messages.some((m) => m.message.includes('not a recognized tier'))).toBe(true);
  });

  it('should warn on invalid semver in minVersion', () => {
    const pkgDir = path.join(tmpDir, 'bad-version');
    writeJson(path.join(pkgDir, 'content.json'), {
      id: 'test',
      title: 'Test',
      blocks: [],
    });
    writeJson(path.join(pkgDir, 'manifest.json'), {
      id: 'test',
      type: 'guide',
      testEnvironment: { minVersion: 'not-semver' },
    });

    const result = validatePackage(pkgDir);
    expect(result.messages.some((m) => m.message.includes('not valid semver'))).toBe(true);
  });

  it.each(['13.2', 'not-semver', '', '13.2.0-beta'])('rejects an invalid runtime floor %s', (minGrafanaVersion) => {
    writeJson(path.join(tmpDir, 'content.json'), { id: 'test', title: 'Test', blocks: [] });
    writeJson(path.join(tmpDir, 'manifest.json'), {
      id: 'test',
      type: 'guide',
      category: 'testing',
      minGrafanaVersion,
    });

    const result = validatePackage(tmpDir);
    expect(result.isValid).toBe(false);
    expect(result.errors).toContainEqual(
      expect.objectContaining({
        path: ['manifest.json', 'minGrafanaVersion'],
        message: expect.stringContaining('not valid semver'),
      })
    );
  });

  it.each([undefined, '13.2.0'])('accepts an optional valid runtime floor %s', (minGrafanaVersion) => {
    writeJson(path.join(tmpDir, 'content.json'), {
      id: 'test',
      title: 'Test',
      blocks: [{ type: 'markdown', content: '# Hello' }],
    });
    writeJson(path.join(tmpDir, 'manifest.json'), {
      id: 'test',
      type: 'guide',
      category: 'testing',
      minGrafanaVersion,
    });

    expect(validatePackage(tmpDir).isValid).toBe(true);
  });

  it('should accept a valid testEnvironment instance hostname', () => {
    const pkgDir = path.join(tmpDir, 'valid-instance');
    writeJson(path.join(pkgDir, 'content.json'), {
      id: 'test',
      title: 'Test',
      blocks: [{ type: 'markdown', content: '# Hello' }],
    });
    writeJson(path.join(pkgDir, 'manifest.json'), {
      id: 'test',
      type: 'guide',
      category: 'testing',
      testEnvironment: { instance: 'play.grafana.org' },
    });

    const result = validatePackage(pkgDir);
    expect(result.isValid).toBe(true);
    expect(result.messages.filter((m) => m.message.includes('hostname only'))).toHaveLength(0);
  });

  it('should warn when testEnvironment instance includes a protocol', () => {
    const pkgDir = path.join(tmpDir, 'protocol-instance');
    writeJson(path.join(pkgDir, 'content.json'), {
      id: 'test',
      title: 'Test',
      blocks: [],
    });
    writeJson(path.join(pkgDir, 'manifest.json'), {
      id: 'test',
      type: 'guide',
      testEnvironment: { instance: 'https://play.grafana.org' },
    });

    const result = validatePackage(pkgDir);
    expect(result.messages.some((m) => m.message.includes('hostname only (no protocol)'))).toBe(true);
  });

  it('should warn when testEnvironment instance includes a path', () => {
    const pkgDir = path.join(tmpDir, 'path-instance');
    writeJson(path.join(pkgDir, 'content.json'), {
      id: 'test',
      title: 'Test',
      blocks: [],
    });
    writeJson(path.join(pkgDir, 'manifest.json'), {
      id: 'test',
      type: 'guide',
      testEnvironment: { instance: 'play.grafana.org/dashboards' },
    });

    const result = validatePackage(pkgDir);
    expect(result.messages.some((m) => m.message.includes('hostname only (no path)'))).toBe(true);
  });

  it('should handle strict mode (warnings become errors)', () => {
    const pkgDir = path.join(tmpDir, 'strict-test');
    writeJson(path.join(pkgDir, 'content.json'), {
      id: 'test',
      title: 'Test',
      blocks: [{ type: 'markdown', content: '# Hello', unknownField: true }],
    });

    const normalResult = validatePackage(pkgDir);
    expect(normalResult.isValid).toBe(true);

    const strictResult = validatePackage(pkgDir, { strict: true });
    if (normalResult.warnings.length > 0) {
      expect(strictResult.isValid).toBe(false);
    }
  });

  describe('a toggle step without targetstate', () => {
    const toggleStep = {
      type: 'interactive',
      action: 'button',
      reftarget: 'button[aria-expanded="false"]',
      content: 'Open the row',
    };
    const advice = {
      severity: 'warn',
      code: 'toggle_without_targetstate',
      path: ['content.json', 'blocks', '0', 'targetstate'],
      message: expect.stringContaining('content.json: blocks[0].targetstate'),
    };

    it.each([false, true])('is reported and keeps the package valid with strict %s', (strict) => {
      const pkgDir = path.join(tmpDir, 'toggle-guide');
      writeJson(path.join(pkgDir, 'content.json'), { id: 'toggle-guide', title: 'Toggle guide', blocks: [toggleStep] });

      const expected = { isValid: true, errors: [], warnings: [], messages: expect.arrayContaining([advice]) };
      expect(validatePackage(pkgDir, { strict })).toMatchObject(expected);
      expect(validatePackageTree(tmpDir, { strict }).get('toggle-guide')).toMatchObject(expected);
    });

    it('does not hide a real warning from strict mode', () => {
      const pkgDir = path.join(tmpDir, 'toggle-guide');
      writeJson(path.join(pkgDir, 'content.json'), {
        id: 'toggle-guide',
        title: 'Toggle guide',
        blocks: [toggleStep, { type: 'markdown', content: 'Hello', unknownField: true }],
      });

      const result = validatePackage(pkgDir, { strict: true });
      expect(result.isValid).toBe(false);
      expect(result.errors.every((e) => !e.message.includes('targetstate'))).toBe(true);
      expect(result.messages).toEqual(expect.arrayContaining([advice]));
    });
  });
});

describe('validatePackage — milestone/dependency overlap (Rule 3)', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = createTmpDir();
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('should error when a milestone ID appears in recommends', () => {
    const pkgDir = path.join(tmpDir, 'overlap-recommends');
    writeJson(path.join(pkgDir, 'content.json'), { id: 'my-path', title: 'My path', blocks: [] });
    writeJson(path.join(pkgDir, 'manifest.json'), {
      id: 'my-path',
      type: 'path',
      milestones: ['step-1', 'step-2'],
      recommends: ['step-1'],
    });

    const result = validatePackage(pkgDir);
    expect(result.isValid).toBe(false);
    expect(result.errors.some((e) => e.code === 'milestone_dependency_overlap')).toBe(true);
    expect(result.errors.some((e) => e.message.includes('"step-1"') && e.message.includes('"recommends"'))).toBe(true);
  });

  it('should error when a milestone ID appears in suggests', () => {
    const pkgDir = path.join(tmpDir, 'overlap-suggests');
    writeJson(path.join(pkgDir, 'content.json'), { id: 'my-path', title: 'My path', blocks: [] });
    writeJson(path.join(pkgDir, 'manifest.json'), {
      id: 'my-path',
      type: 'path',
      milestones: ['step-1', 'step-2'],
      suggests: ['step-2'],
    });

    const result = validatePackage(pkgDir);
    expect(result.isValid).toBe(false);
    expect(result.errors.some((e) => e.code === 'milestone_dependency_overlap')).toBe(true);
    expect(result.errors.some((e) => e.message.includes('"step-2"') && e.message.includes('"suggests"'))).toBe(true);
  });

  it('should error when a milestone ID appears in depends', () => {
    const pkgDir = path.join(tmpDir, 'overlap-depends');
    writeJson(path.join(pkgDir, 'content.json'), { id: 'my-path', title: 'My path', blocks: [] });
    writeJson(path.join(pkgDir, 'manifest.json'), {
      id: 'my-path',
      type: 'path',
      milestones: ['step-1', 'step-2'],
      depends: ['step-1'],
    });

    const result = validatePackage(pkgDir);
    expect(result.isValid).toBe(false);
    expect(result.errors.some((e) => e.code === 'milestone_dependency_overlap')).toBe(true);
    expect(result.errors.some((e) => e.message.includes('"step-1"') && e.message.includes('"depends"'))).toBe(true);
  });

  it('should emit one error per conflicting ID across multiple fields', () => {
    const pkgDir = path.join(tmpDir, 'overlap-multi');
    writeJson(path.join(pkgDir, 'content.json'), { id: 'my-path', title: 'My path', blocks: [] });
    writeJson(path.join(pkgDir, 'manifest.json'), {
      id: 'my-path',
      type: 'path',
      milestones: ['step-1', 'step-2', 'step-3'],
      recommends: ['step-1'],
      suggests: ['step-2'],
    });

    const result = validatePackage(pkgDir);
    expect(result.isValid).toBe(false);
    const overlapErrors = result.errors.filter((e) => e.code === 'milestone_dependency_overlap');
    expect(overlapErrors).toHaveLength(2);
  });

  it('should detect overlap when milestone ID appears in an OR-group within depends', () => {
    const pkgDir = path.join(tmpDir, 'overlap-or-group');
    writeJson(path.join(pkgDir, 'content.json'), { id: 'my-path', title: 'My path', blocks: [] });
    writeJson(path.join(pkgDir, 'manifest.json'), {
      id: 'my-path',
      type: 'path',
      milestones: ['step-1'],
      depends: [['step-1', 'alternative-step']],
    });

    const result = validatePackage(pkgDir);
    expect(result.isValid).toBe(false);
    expect(result.errors.some((e) => e.code === 'milestone_dependency_overlap')).toBe(true);
  });

  it('should not error when milestone IDs appear only in provides or conflicts', () => {
    const pkgDir = path.join(tmpDir, 'no-overlap-provides');
    writeJson(path.join(pkgDir, 'content.json'), { id: 'my-path', title: 'My path', blocks: [] });
    writeJson(path.join(pkgDir, 'manifest.json'), {
      id: 'my-path',
      type: 'path',
      milestones: ['step-1', 'step-2'],
      provides: ['step-1'],
      conflicts: ['step-2'],
    });

    const result = validatePackage(pkgDir);
    expect(result.errors.filter((e) => e.code === 'milestone_dependency_overlap')).toHaveLength(0);
  });

  it('should not error when no milestones are set', () => {
    const pkgDir = path.join(tmpDir, 'no-milestones');
    writeJson(path.join(pkgDir, 'content.json'), { id: 'my-guide', title: 'My guide', blocks: [] });
    writeJson(path.join(pkgDir, 'manifest.json'), {
      id: 'my-guide',
      type: 'guide',
      recommends: ['some-other-guide'],
    });

    const result = validatePackage(pkgDir);
    expect(result.errors.filter((e) => e.code === 'milestone_dependency_overlap')).toHaveLength(0);
  });
});

describe('validatePackageTree', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = createTmpDir();
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('should validate multiple packages in a tree', () => {
    writeJson(path.join(tmpDir, 'guide-a', 'content.json'), {
      id: 'guide-a',
      title: 'Guide A',
      blocks: [{ type: 'markdown', content: '# Hello' }],
    });
    writeJson(path.join(tmpDir, 'guide-b', 'content.json'), {
      id: 'guide-b',
      title: 'Guide B',
      blocks: [{ type: 'markdown', content: '# Hello' }],
    });
    writeJson(path.join(tmpDir, 'guide-b', 'manifest.json'), {
      id: 'guide-b',
      type: 'guide',
      category: 'testing',
      depends: ['guide-a'],
    });

    const results = validatePackageTree(tmpDir);
    expect(results.size).toBe(2);

    const guideA = results.get('guide-a');
    expect(guideA?.isValid).toBe(true);

    const guideB = results.get('guide-b');
    expect(guideB?.isValid).toBe(true);
  });

  it('should return empty map for empty directory', () => {
    const results = validatePackageTree(tmpDir);
    expect(results.size).toBe(0);
  });

  it('should return empty map for non-existent directory', () => {
    const results = validatePackageTree('/nonexistent/path');
    expect(results.size).toBe(0);
  });

  it('should skip directories without content.json', () => {
    fs.mkdirSync(path.join(tmpDir, 'empty-dir'));
    writeJson(path.join(tmpDir, 'valid-guide', 'content.json'), {
      id: 'valid-guide',
      title: 'Valid',
      blocks: [],
    });

    const results = validatePackageTree(tmpDir);
    expect(results.size).toBe(1);
    expect(results.has('valid-guide')).toBe(true);
  });

  it('should include invalid packages in results', () => {
    writeJson(path.join(tmpDir, 'bad-guide', 'content.json'), {
      title: 'Missing ID',
      blocks: [],
    });

    const results = validatePackageTree(tmpDir);
    expect(results.size).toBe(1);

    const bad = results.get('bad-guide');
    expect(bad?.isValid).toBe(false);
  });
});

// Stable-code contract: the `validate` CLI command's INFO collapse pass
// matches on `msg.code === 'manifest_dep_field_defaulted'`. If that code
// ever changes here, this test breaks and the consumer needs updating in
// the same change. Keeps producer and consumer pinned to the same string.
describe('validatePackage — stable message codes', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = createTmpDir();
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('tags every defaulted dependency-list field with manifest_dep_field_defaulted', () => {
    const pkgDir = path.join(tmpDir, 'bare-package');
    writeJson(path.join(pkgDir, 'content.json'), {
      id: 'bare-package',
      title: 'Bare',
      blocks: [{ type: 'markdown', content: '# Hello' }],
    });
    // Manifest with no dep-list fields set — all six should be tagged.
    writeJson(path.join(pkgDir, 'manifest.json'), {
      id: 'bare-package',
      type: 'guide',
      description: 'Bare manifest to trigger every defaulted-dep INFO',
      category: 'test',
      targeting: { match: { urlPrefix: '/' } },
    });

    const result = validatePackage(pkgDir);
    const tagged = result.messages.filter((m) => m.code === 'manifest_dep_field_defaulted');
    const taggedFields = tagged.map((m) => m.path?.[m.path.length - 1]).sort();
    expect(taggedFields).toEqual(['conflicts', 'depends', 'provides', 'recommends', 'replaces', 'suggests']);
  });
});

describe('validatePackage — malformed stats stamp', () => {
  let tmpDir: string;

  const wellFormedStats = {
    version: 1,
    blockCount: 3,
    sectionCount: 1,
    completableBlockCount: 1,
    finalCompletablePosition: 3,
  };

  beforeEach(() => {
    tmpDir = createTmpDir();
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function writePackageWithStats(stats: unknown): string {
    const pkgDir = path.join(tmpDir, 'stamped-guide');
    writeJson(path.join(pkgDir, 'content.json'), {
      id: 'stamped-guide',
      title: 'Stamped guide',
      blocks: [{ type: 'markdown', content: '# Hello' }],
    });
    const manifest: Record<string, unknown> = {
      id: 'stamped-guide',
      type: 'guide',
      description: 'A stamped guide',
      category: 'testing',
      startingLocation: '/test',
      targeting: { match: { urlPrefix: '/' } },
    };
    if (stats !== undefined) {
      manifest['stats'] = stats;
    }
    writeJson(path.join(pkgDir, 'manifest.json'), manifest);
    return pkgDir;
  }

  function statsMessages(pkgDir: string) {
    return validatePackage(pkgDir).messages.filter((m) => m.code === 'manifest_stats_malformed');
  }

  // The lenient half. `stats` is `.catch(undefined)`, so a partial stamp must
  // not fail the package — `build-stats` has to be able to read a broken stamp
  // to repair it.
  it('keeps the package valid when the stamp is malformed', () => {
    const result = validatePackage(writePackageWithStats({ version: 1, blockCount: 99 }));

    expect(result.isValid).toBe(true);
    expect(result.errors).toHaveLength(0);
  });

  // The loud half. Without this the author sees exactly what an unstamped
  // package shows: nothing.
  it('warns that a partial stamp is present but ignored', () => {
    const [message, ...rest] = statsMessages(writePackageWithStats({ version: 1, blockCount: 99 }));

    expect(rest).toHaveLength(0);
    expect(message?.severity).toBe('warn');
    expect(message?.path).toEqual(['manifest.json', 'stats']);
    expect(message?.remediation).toContain('build-stats');
    expect(message?.message).toContain('present but malformed');
  });

  it('names the fields that make the stamp malformed', () => {
    const [message] = statsMessages(writePackageWithStats({ ...wellFormedStats, blockCount: -1 }));

    expect(message?.message).toContain('blockCount');
  });

  it('warns when the stamp is not an object at all', () => {
    const [message] = statsMessages(writePackageWithStats('nonsense'));

    expect(message?.severity).toBe('warn');
  });

  it('stays silent for a well-formed stamp', () => {
    expect(statsMessages(writePackageWithStats(wellFormedStats))).toHaveLength(0);
  });

  it('stays silent when the manifest carries no stamp', () => {
    expect(statsMessages(writePackageWithStats(undefined))).toHaveLength(0);
  });
});
