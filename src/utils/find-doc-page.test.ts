jest.mock('../security', () => ({
  isGrafanaDocsUrl: jest.fn(() => false),
  isInteractiveLearningUrl: jest.fn(() => false),
}));

import { findDocPage } from './find-doc-page';
import { getFeatureFlagValue } from './openfeature';

jest.mock('./openfeature', () => ({ getFeatureFlagValue: jest.fn(() => true) }));

describe('findDocPage', () => {
  it.each(['bundled:create-your-first-guide', 'bundled:create-your-first-guide/content.json'])(
    'rejects an authoring direct link when the flag is off (%s)',
    (url) => {
      jest.mocked(getFeatureFlagValue).mockReturnValueOnce(false);
      expect(findDocPage(url)).toBeNull();
    }
  );

  it('opens a bundled authoring package without adding it to recommendation fallbacks', () => {
    expect(findDocPage('bundled:create-your-first-guide/content.json')).toEqual({
      type: 'docs-page',
      url: 'bundled:create-your-first-guide/content.json',
      title: 'Create your first interactive guide',
    });
    expect(findDocPage('bundled:../create-your-first-guide/content.json')).toBeNull();
  });

  describe('bundled: prefix (indexed guides)', () => {
    it.each(['bundled:welcome-to-grafana', 'bundled:welcome-to-grafana/content.json'])('opens %s', (url) => {
      expect(findDocPage(url)).toEqual({
        type: 'docs-page',
        url,
        title: 'Welcome to Grafana',
        targetPage: '/',
      });
    });

    it('opens the canonical package form of a localized link and reports the locale', () => {
      expect(findDocPage('bundled:welcome-to-grafana/content.ja.json')).toMatchObject({
        url: 'bundled:welcome-to-grafana/content.json',
        locale: 'ja',
      });
    });

    it.each([
      'bundled:missing-guide',
      'bundled:missing-guide/content.json',
      'bundled:content.json',
      'bundled:/content.json',
      'bundled:welcome-to-grafana/',
      'bundled:welcome-to-grafana/manifest.json',
      'bundled:welcome-to-grafana/extra/content.json',
      'bundled:welcome-to-grafana/content.json/content.json',
      'bundled:../welcome-to-grafana/content.json',
    ])('rejects %s', (url) => {
      expect(findDocPage(url)).toBeNull();
    });
  });

  describe('api: prefix (custom backend guides)', () => {
    it('returns a backend-guide DocPage for a valid resource name', () => {
      expect(findDocPage('api:my-guide-a3f9')).toEqual({
        type: 'docs-page',
        url: 'backend-guide:my-guide-a3f9',
        title: 'my-guide-a3f9',
      });
    });

    it('trims whitespace from the resource name', () => {
      expect(findDocPage('api:  spaced-name  ')).toEqual({
        type: 'docs-page',
        url: 'backend-guide:spaced-name',
        title: 'spaced-name',
      });
    });

    it('returns null for api: with no resource name', () => {
      expect(findDocPage('api:')).toBeNull();
    });

    it('returns null for api: with only whitespace', () => {
      expect(findDocPage('api:   ')).toBeNull();
    });

    it('passes through resource names with special characters (encoding handled downstream)', () => {
      const result = findDocPage('api:name-with/slash');
      expect(result).toEqual({
        type: 'docs-page',
        url: 'backend-guide:name-with/slash',
        title: 'name-with/slash',
      });
    });
  });

  describe('backend-guide: prefix (raw form, e.g. ?doc= from auto-dock or copy-link)', () => {
    it('returns a backend-guide DocPage for a valid resource name', () => {
      // The fullscreen "Copy workshop link" copies the tab's baseUrl verbatim,
      // which for custom guides is `backend-guide:...` — make sure that round
      // trip works without requiring the api: shorthand.
      expect(findDocPage('backend-guide:my-guide-a3f9')).toEqual({
        type: 'docs-page',
        url: 'backend-guide:my-guide-a3f9',
        title: 'my-guide-a3f9',
      });
    });

    it('trims whitespace from the resource name', () => {
      expect(findDocPage('backend-guide:  spaced-name  ')).toEqual({
        type: 'docs-page',
        url: 'backend-guide:spaced-name',
        title: 'spaced-name',
      });
    });

    it('returns null for backend-guide: with no resource name', () => {
      expect(findDocPage('backend-guide:')).toBeNull();
    });

    it('returns null for backend-guide: with only whitespace', () => {
      expect(findDocPage('backend-guide:   ')).toBeNull();
    });
  });

  describe('null/empty input', () => {
    it('returns null for empty string', () => {
      expect(findDocPage('')).toBeNull();
    });

    it('returns null for whitespace-only string', () => {
      expect(findDocPage('   ')).toBeNull();
    });
  });

  describe('localized content-file links', () => {
    it('opens the canonical content.json URL and reports the requested locale', () => {
      expect(findDocPage('https://interactive-learning.grafana.net/packages/first-dashboard/content.ja.json')).toEqual({
        type: 'interactive',
        url: 'https://interactive-learning.grafana.net/packages/first-dashboard/content.json',
        title: 'First Dashboard',
        locale: 'ja',
      });
    });

    it('reports no locale for the canonical URL', () => {
      expect(
        findDocPage('https://interactive-learning.grafana.net/packages/first-dashboard/content.json')
      ).not.toHaveProperty('locale');
    });
  });

  describe('unrecognised input', () => {
    it('returns null for an unknown prefix', () => {
      expect(findDocPage('unknown:something')).toBeNull();
    });
  });
});
