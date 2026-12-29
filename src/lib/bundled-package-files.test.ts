/**
 * Bundled package file reader tests
 *
 * Tests content loading from bundled sources. Uses the actual bundled
 * content for happy-path tests and verifies error handling for missing
 * or invalid content.
 */

import { loadBundledContent, loadBundledManifest } from './bundled-package-files';

const mockRuntimeManifest: Record<string, unknown> = {};
jest.mock('../bundled-interactives/runtime-manifest-test/manifest.json', () => mockRuntimeManifest, { virtual: true });

// ============ loadBundledContent ============

describe('loadBundledContent', () => {
  it('should load content.json from a real bundled package', async () => {
    const result = await loadBundledContent('welcome-to-grafana/');

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.data.id).toBe('welcome-to-grafana');
    expect(result.data.title).toBeDefined();
    expect(result.data.blocks).toBeDefined();
    expect(Array.isArray(result.data.blocks)).toBe(true);
  });

  it('should handle path without trailing slash', async () => {
    const result = await loadBundledContent('welcome-to-grafana');

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.data.id).toBe('welcome-to-grafana');
  });

  it('should return not-found for nonexistent path', async () => {
    const result = await loadBundledContent('nonexistent-package/');

    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.error.code).toBe('not-found');
    expect(result.error.message).toContain('nonexistent-package');
  });

  it('should load content from multiple known bundled packages', async () => {
    const packages = ['first-dashboard', 'prometheus-grafana-101', 'welcome-to-grafana-cloud'];

    for (const pkg of packages) {
      const result = await loadBundledContent(pkg);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.data.id).toBe(pkg);
        expect(result.data.blocks.length).toBeGreaterThan(0);
      }
    }
  });
});

// ============ loadBundledManifest ============

describe('loadBundledManifest', () => {
  it('should load manifest.json from a real bundled package', () => {
    const result = loadBundledManifest('welcome-to-grafana/');

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.data.id).toBe('welcome-to-grafana');
    expect(result.data.type).toBe('guide');
  });

  it.each(['future', 42, { future: true }, 'markdown'])('retains bundled runtime metadata for format %p', (format) => {
    const label = '  Literal <b> & **syntax**  ';
    Object.assign(mockRuntimeManifest, {
      id: 'runtime-manifest-test',
      type: 'path',
      milestones: ['member'],
      prerequisites: [{ id: 'notice', label, format }],
    });

    const result = loadBundledManifest('runtime-manifest-test');

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.data).toMatchObject({
      type: 'path',
      milestones: ['member'],
      prerequisites: [{ id: 'notice', label, ...(format === 'markdown' ? { format } : {}) }],
    });
    expect(result.data.prerequisites?.[0]?.format).toBe(format === 'markdown' ? 'markdown' : undefined);
  });

  it('should handle path without trailing slash', () => {
    const result = loadBundledManifest('welcome-to-grafana');

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.data.id).toBe('welcome-to-grafana');
  });

  it('should return not-found for nonexistent path', () => {
    const result = loadBundledManifest('nonexistent-package/');

    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.error.code).toBe('not-found');
  });

  it('should parse manifest with dependency fields', () => {
    const result = loadBundledManifest('loki-grafana-101/');

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.data.depends).toBeDefined();
    expect(result.data.provides).toBeDefined();
  });

  it('should parse manifest with targeting metadata', () => {
    const result = loadBundledManifest('welcome-to-grafana-cloud/');

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.data.targeting).toBeDefined();
    expect(result.data.targeting?.match).toBeDefined();
  });

  it('should tolerate extension metadata (passthrough)', () => {
    const result = loadBundledManifest('welcome-to-grafana/');

    expect(result.ok).toBe(true);
  });
});

// ============ Content/manifest consistency ============

describe('content-manifest consistency', () => {
  const BUNDLED_PACKAGES = [
    'welcome-to-grafana',
    'welcome-to-grafana-cloud',
    'first-dashboard',
    'first-dashboard-cloud',
    'prometheus-grafana-101',
    'loki-grafana-101',
    'prometheus-advanced-queries',
    'block-editor-tutorial',
    'json-guide-demo',
    'e2e-framework-test',
  ];

  it.each(BUNDLED_PACKAGES)('content and manifest should both load for %s', async (pkg) => {
    const content = await loadBundledContent(pkg);
    const manifest = loadBundledManifest(pkg);

    expect(content.ok).toBe(true);
    expect(manifest.ok).toBe(true);

    if (content.ok && manifest.ok) {
      expect(content.data.id).toBe(manifest.data.id);
    }
  });
});
