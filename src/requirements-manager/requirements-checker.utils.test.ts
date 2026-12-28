import {
  checkRequirements,
  checkPostconditions,
  CHECK_HANDLERS,
  RequirementsCheckOptions,
  validateInteractiveRequirements,
} from './requirements-checker.utils';
import { locationService, config, hasPermission, getBackendSrv } from '@grafana/runtime';
import { mockDatasourceList, mockDatasourceListFailure } from '../test-utils/datasource-list';
import { hasDataSourceCheck } from './checks/grafana-api';
import * as grafanaApi from '../lib/grafana-api';
import { getContentKey } from '../global-state/content-key';

// Mock dom-utils functions with default return values
// Note: formValidCheck is NOT mocked — it uses actual DOM.
// sectionCompletedCheck lives in `./checks/section-completed-check` and
// is not part of this lib/dom mock anymore (it's used through the route
// map by `checkRequirements`).
jest.mock('../lib/dom', () => {
  const actual = jest.requireActual('../lib/dom');
  return {
    ...actual,
    // Only mock these two functions that don't work well in test environment without DOM setup
    reftargetExistsCheck: jest.fn().mockResolvedValue({ requirement: 'exists-reftarget', pass: true }),
    navmenuOpenCheck: jest.fn().mockResolvedValue({ requirement: 'navmenu-open', pass: true }),
    // formValidCheck uses actual implementation for DOM-based tests
  };
});

// Mock Grafana runtime dependencies
jest.mock('@grafana/runtime', () => ({
  locationService: {
    getLocation: jest.fn(),
  },
  config: {
    bootData: {
      user: null,
    },
    buildInfo: {
      version: '10.0.0',
      env: 'production',
    },
    featureToggles: {},
  },
  hasPermission: jest.fn(),
  getBackendSrv: jest.fn(),
}));
jest.mock(
  '@grafana/plugin-compat/datasources',
  () => require('../test-utils/datasource-list').pluginCompatDatasourcesStub
);

jest.mock('../lib/grafana-api', () => ({
  fetchPlugins: jest.fn(),
  fetchDashboardsByName: jest.fn(),
  fetchDataSources: jest.fn(),
}));

describe('requirements-checker.utils', () => {
  let mockReftargetExistsCheck: jest.MockedFunction<any>;
  let mockNavmenuOpenCheck: jest.MockedFunction<any>;

  beforeEach(() => {
    jest.clearAllMocks();

    // Get the mocked functions
    const domUtils = require('../lib/dom');
    mockReftargetExistsCheck = domUtils.reftargetExistsCheck;
    mockNavmenuOpenCheck = domUtils.navmenuOpenCheck;

    // Setup default mock DOM check functions
    mockReftargetExistsCheck.mockResolvedValue({ requirement: 'exists-reftarget', pass: true });
    mockNavmenuOpenCheck.mockResolvedValue({ requirement: 'navmenu-open', pass: true });

    // Reset Grafana config mock
    (config as any).bootData = { user: null };
    (config as any).featureToggles = {};
  });

  describe('checkRequirements', () => {
    it('should pass when no requirements are specified', async () => {
      const options: RequirementsCheckOptions = {
        requirements: '',
      };

      const result = await checkRequirements(options);
      expect(result.pass).toBe(true);
      expect(result.error).toEqual([]);
    });

    it('should handle multiple requirements', async () => {
      const options: RequirementsCheckOptions = {
        requirements: 'exists-reftarget,navmenu-open',
      };

      const result = await checkRequirements(options);
      expect(result.pass).toBe(true);
      expect(mockReftargetExistsCheck).toHaveBeenCalled();
      expect(mockNavmenuOpenCheck).toHaveBeenCalled();
    });

    it('should handle DOM-dependent requirements', async () => {
      const options: RequirementsCheckOptions = {
        requirements: 'exists-reftarget',
        refTarget: 'button[data-testid="test-button"]',
        targetAction: 'button',
      };

      const result = await checkRequirements(options);
      expect(result.pass).toBe(true);
      expect(mockReftargetExistsCheck).toHaveBeenCalledWith('button[data-testid="test-button"]', 'button', {
        lazyRender: undefined,
        scrollContainer: undefined,
      });
    });
  });

  describe('hasPermissionCHECK', () => {
    it('should check for specific permissions', async () => {
      (hasPermission as jest.Mock).mockReturnValue(true);
      const options: RequirementsCheckOptions = {
        requirements: 'has-permission:datasources.read',
      };

      const result = await checkRequirements(options);
      expect(result.pass).toBe(true);
      expect(hasPermission).toHaveBeenCalledWith('datasources.read');
    });

    it('should fail when permission is missing', async () => {
      (hasPermission as jest.Mock).mockReturnValue(false);
      const options: RequirementsCheckOptions = {
        requirements: 'has-permission:datasources.write',
      };

      const result = await checkRequirements(options);
      expect(result.pass).toBe(false);
      expect(result.error[0]!.error).toContain('Missing permission');
    });
  });

  describe('hasRoleCHECK', () => {
    it('should check admin role', async () => {
      (config as any).bootData = {
        user: { isGrafanaAdmin: true, orgRole: 'Admin' },
      };

      const options: RequirementsCheckOptions = {
        requirements: 'has-role:admin',
      };

      const result = await checkRequirements(options);
      expect(result.pass).toBe(true);
    });

    it('should check editor role with inheritance', async () => {
      (config as any).bootData = {
        user: { isGrafanaAdmin: false, orgRole: 'Editor' },
      };

      const options: RequirementsCheckOptions = {
        requirements: 'has-role:editor',
      };

      const result = await checkRequirements(options);
      expect(result.pass).toBe(true);
    });
  });

  describe('hasDataSourceCHECK', () => {
    it('should check for specific data source', async () => {
      const mockDataSources = [{ name: 'Prometheus', uid: 'prom1', type: 'prometheus' }];
      (grafanaApi.fetchDataSources as jest.Mock).mockResolvedValue(mockDataSources);

      const options: RequirementsCheckOptions = {
        requirements: 'has-datasource:prometheus',
      };

      const result = await checkRequirements(options);
      expect(result.pass).toBe(true);
    });

    it('should match by normalized type (strip grafana- prefix and -datasource suffix)', async () => {
      const mockDataSources = [{ name: 'My Custom DS', uid: 'td1', type: 'grafana-testdata-datasource' }];
      (grafanaApi.fetchDataSources as jest.Mock).mockResolvedValue(mockDataSources);

      const options: RequirementsCheckOptions = {
        requirements: 'has-datasource:testdata',
      };

      const result = await checkRequirements(options);
      expect(result.pass).toBe(true);
    });

    it('should fail when no matching data source exists', async () => {
      const mockDataSources = [{ name: 'Prometheus', uid: 'prom1', type: 'prometheus' }];
      (grafanaApi.fetchDataSources as jest.Mock).mockResolvedValue(mockDataSources);

      const options: RequirementsCheckOptions = {
        requirements: 'has-datasource:testdata',
      };

      const result = await checkRequirements(options);
      expect(result.pass).toBe(false);
    });
  });

  describe('datasourceConfiguredCHECK', () => {
    beforeEach(() => {
      (getBackendSrv as jest.Mock).mockReturnValue({
        get: jest.fn(),
      });
    });

    it('should test specific data source configuration', async () => {
      (grafanaApi.fetchDataSources as jest.Mock).mockResolvedValue([
        { id: 1, name: 'Prometheus', type: 'prometheus', uid: 'prom-uid' },
        { id: 2, name: 'Loki', type: 'loki', uid: 'loki-uid' },
      ]);

      const mockBackend = getBackendSrv();
      (mockBackend.get as jest.Mock).mockResolvedValue({ status: 'OK', message: 'Data source is working' });

      const options: RequirementsCheckOptions = {
        requirements: 'datasource-configured:prometheus',
      };

      const result = await checkRequirements(options);
      expect(result.pass).toBe(true);
      expect(result.error[0]!.pass).toBe(true);
      expect(mockBackend.get).toHaveBeenCalledWith('/api/datasources/uid/prom-uid/health');
    });

    it('should fail when the health check reports a non-OK status', async () => {
      (grafanaApi.fetchDataSources as jest.Mock).mockResolvedValue([
        { id: 1, name: 'Prometheus', type: 'prometheus', uid: 'prom-uid' },
      ]);

      const mockBackend = getBackendSrv();
      (mockBackend.get as jest.Mock).mockResolvedValue({ status: 'ERROR', message: 'Connection failed' });

      const options: RequirementsCheckOptions = {
        requirements: 'datasource-configured:prometheus',
      };

      const result = await checkRequirements(options);
      expect(result.pass).toBe(false);
      expect(result.error[0]!.pass).toBe(false);
      expect(result.error[0]!.error).toContain('health check failed');
    });

    it('should fail when the health endpoint rejects (Grafana returns 400 on failed checks)', async () => {
      (grafanaApi.fetchDataSources as jest.Mock).mockResolvedValue([
        { id: 1, name: 'Prometheus', type: 'prometheus', uid: 'prom-uid' },
      ]);

      const mockBackend = getBackendSrv();
      (mockBackend.get as jest.Mock).mockRejectedValue(new Error('Bad request'));

      const options: RequirementsCheckOptions = {
        requirements: 'datasource-configured:prometheus',
      };

      const result = await checkRequirements(options);
      expect(result.pass).toBe(false);
      expect(result.error[0]!.pass).toBe(false);
      expect(result.error[0]!.error).toContain('configuration test failed');
    });

    it('should fail when data source not found', async () => {
      (grafanaApi.fetchDataSources as jest.Mock).mockResolvedValue([
        { id: 1, name: 'Prometheus', type: 'prometheus', uid: 'prom-uid' },
      ]);

      const options: RequirementsCheckOptions = {
        requirements: 'datasource-configured:non-existent-ds',
      };

      const result = await checkRequirements(options);
      expect(result.pass).toBe(false);
      expect(result.error[0]!.pass).toBe(false);
      expect(result.error[0]!.error).toContain('not found');
    });
  });

  describe('hasPluginCHECK', () => {
    it('should check for installed plugins', async () => {
      (grafanaApi.fetchPlugins as jest.Mock).mockResolvedValue([{ id: 'grafana-plugin' }]);

      const options: RequirementsCheckOptions = {
        requirements: 'has-plugin:grafana-plugin',
      };

      const result = await checkRequirements(options);
      expect(result.pass).toBe(true);
    });
  });

  describe('pluginEnabledCHECK', () => {
    it('should check if specific plugin is enabled', async () => {
      (grafanaApi.fetchPlugins as jest.Mock).mockResolvedValue([
        { id: 'grafana-clock-panel', name: 'Clock Panel', enabled: true },
        { id: 'grafana-piechart-panel', name: 'Pie Chart Panel', enabled: false },
      ]);

      const options: RequirementsCheckOptions = {
        requirements: 'plugin-enabled:grafana-clock-panel',
      };

      const result = await checkRequirements(options);
      expect(result.pass).toBe(true);
      expect(result.error[0]!.pass).toBe(true);
    });

    it('should fail when plugin exists but is not enabled', async () => {
      (grafanaApi.fetchPlugins as jest.Mock).mockResolvedValue([
        { id: 'grafana-clock-panel', name: 'Clock Panel', enabled: true },
        { id: 'grafana-piechart-panel', name: 'Pie Chart Panel', enabled: false },
      ]);

      const options: RequirementsCheckOptions = {
        requirements: 'plugin-enabled:grafana-piechart-panel',
      };

      const result = await checkRequirements(options);
      expect(result.pass).toBe(false);
      expect(result.error[0]!.pass).toBe(false);
      expect(result.error[0]!.error).toContain('is installed but not enabled');
    });

    it('should fail when plugin does not exist', async () => {
      (grafanaApi.fetchPlugins as jest.Mock).mockResolvedValue([
        { id: 'grafana-clock-panel', name: 'Clock Panel', enabled: true },
      ]);

      const options: RequirementsCheckOptions = {
        requirements: 'plugin-enabled:non-existent-plugin',
      };

      const result = await checkRequirements(options);
      expect(result.pass).toBe(false);
      expect(result.error[0]!.pass).toBe(false);
      expect(result.error[0]!.error).toContain('not found');
    });
  });

  describe('hasDashboardNamedCHECK', () => {
    it('should check for dashboard by name', async () => {
      (grafanaApi.fetchDashboardsByName as jest.Mock).mockResolvedValue([{ title: 'Test Dashboard' }]);

      const options: RequirementsCheckOptions = {
        requirements: 'has-dashboard-named:Test Dashboard',
      };

      const result = await checkRequirements(options);
      expect(result.pass).toBe(true);
    });
  });

  describe('onPageCHECK', () => {
    it('should check current page path', async () => {
      (locationService.getLocation as jest.Mock).mockReturnValue({
        pathname: '/dashboards',
      });

      const options: RequirementsCheckOptions = {
        requirements: 'on-page:/dashboards',
      };

      const result = await checkRequirements(options);
      expect(result.pass).toBe(true);
    });
  });

  describe('hasFeatureCHECK', () => {
    it('should check feature toggles', async () => {
      (config as any).featureToggles = {
        newFeature: true,
      };

      const options: RequirementsCheckOptions = {
        requirements: 'has-feature:newFeature',
      };

      const result = await checkRequirements(options);
      expect(result.pass).toBe(true);
    });
  });

  describe('inEnvironmentCHECK', () => {
    it('should check environment', async () => {
      const options: RequirementsCheckOptions = {
        requirements: 'in-environment:production',
      };

      const result = await checkRequirements(options);
      expect(result.pass).toBe(true);
    });
  });

  describe('minVersionCHECK', () => {
    it('should check version requirements', async () => {
      const options: RequirementsCheckOptions = {
        requirements: 'min-version:9.0.0',
      };

      const result = await checkRequirements(options);
      expect(result.pass).toBe(true);
    });

    it('should fail for higher version requirements', async () => {
      const options: RequirementsCheckOptions = {
        requirements: 'min-version:11.0.0',
      };

      const result = await checkRequirements(options);
      expect(result.pass).toBe(false);
      expect(result.error[0]!.error).toContain('does not meet minimum requirement');
    });
  });

  describe('isAdminCHECK', () => {
    it('should check admin status', async () => {
      (config as any).bootData = {
        user: { isGrafanaAdmin: true },
      };

      const options: RequirementsCheckOptions = {
        requirements: 'is-admin',
      };

      const result = await checkRequirements(options);
      expect(result.pass).toBe(true);
    });
  });

  describe('isLoggedInCHECK', () => {
    it('should pass when user is logged in', async () => {
      (config as any).bootData = {
        user: { isSignedIn: true, id: 1 },
      };

      const options: RequirementsCheckOptions = {
        requirements: 'is-logged-in',
      };

      const result = await checkRequirements(options);
      expect(result.pass).toBe(true);
    });

    it('should fail when user is not logged in', async () => {
      (config as any).bootData = {
        user: { isSignedIn: false },
      };

      const options: RequirementsCheckOptions = {
        requirements: 'is-logged-in',
      };

      const result = await checkRequirements(options);
      expect(result.pass).toBe(false);
      expect(result.error[0]!.error).toContain('not logged in');
    });

    it('should fail when no user data available', async () => {
      (config as any).bootData = { user: null };

      const options: RequirementsCheckOptions = {
        requirements: 'is-logged-in',
      };

      const result = await checkRequirements(options);
      expect(result.pass).toBe(false);
    });
  });

  describe('isEditorCHECK', () => {
    it('should pass for editor role', async () => {
      (config as any).bootData = {
        user: { orgRole: 'Editor', id: 1 },
      };

      const options: RequirementsCheckOptions = {
        requirements: 'is-editor',
      };

      const result = await checkRequirements(options);
      expect(result.pass).toBe(true);
    });

    it('should pass for admin role (higher than editor)', async () => {
      (config as any).bootData = {
        user: { orgRole: 'Admin', id: 1 },
      };

      const options: RequirementsCheckOptions = {
        requirements: 'is-editor',
      };

      const result = await checkRequirements(options);
      expect(result.pass).toBe(true);
    });

    it('should pass for grafana admin', async () => {
      (config as any).bootData = {
        user: { isGrafanaAdmin: true, orgRole: 'Viewer', id: 1 },
      };

      const options: RequirementsCheckOptions = {
        requirements: 'is-editor',
      };

      const result = await checkRequirements(options);
      expect(result.pass).toBe(true);
    });

    it('should fail for viewer role', async () => {
      (config as any).bootData = {
        user: { orgRole: 'Viewer', id: 1 },
      };

      const options: RequirementsCheckOptions = {
        requirements: 'is-editor',
      };

      const result = await checkRequirements(options);
      expect(result.pass).toBe(false);
      expect(result.error[0]!.error).toContain('does not have editor permissions');
    });
  });

  describe('dashboardExistsCHECK', () => {
    beforeEach(() => {
      (getBackendSrv as jest.Mock).mockReturnValue({
        get: jest.fn(),
      });
    });

    it('should pass when dashboards exist', async () => {
      const mockBackend = getBackendSrv();
      (mockBackend.get as jest.Mock).mockResolvedValue([
        { id: 1, title: 'Dashboard 1' },
        { id: 2, title: 'Dashboard 2' },
      ]);

      const options: RequirementsCheckOptions = {
        requirements: 'dashboard-exists',
      };

      const result = await checkRequirements(options);
      expect(result.pass).toBe(true);
      expect(mockBackend.get).toHaveBeenCalledWith('/api/search', {
        type: 'dash-db',
        limit: 1,
        deleted: false,
      });
    });

    it('should fail when no dashboards exist', async () => {
      const mockBackend = getBackendSrv();
      (mockBackend.get as jest.Mock).mockResolvedValue([]);

      const options: RequirementsCheckOptions = {
        requirements: 'dashboard-exists',
      };

      const result = await checkRequirements(options);
      expect(result.pass).toBe(false);
      expect(result.error[0]!.error).toContain('No dashboards found');
    });
  });

  describe('formValidCHECK', () => {
    beforeEach(() => {
      // Clear DOM before each test
      document.body.innerHTML = '';
    });

    it('should pass when forms are valid', async () => {
      // Create a valid form
      document.body.innerHTML = `
        <form>
          <input type="text" required value="test" />
          <input type="email" required value="test@example.com" />
        </form>
      `;

      const options: RequirementsCheckOptions = {
        requirements: 'form-valid',
      };

      const result = await checkRequirements(options);
      expect(result.pass).toBe(true);
    });

    it('should fail when no forms exist', async () => {
      const options: RequirementsCheckOptions = {
        requirements: 'form-valid',
      };

      const result = await checkRequirements(options);
      expect(result.pass).toBe(false);
      expect(result.error[0]!.error).toContain('No forms found');
    });

    it('should fail when forms have validation errors', async () => {
      // Create a form with validation errors
      document.body.innerHTML = `
        <form>
          <input type="text" required class="error" />
          <div class="field-error">This field is required</div>
        </form>
      `;

      const options: RequirementsCheckOptions = {
        requirements: 'form-valid',
      };

      const result = await checkRequirements(options);
      expect(result.pass).toBe(false);
      expect(result.error[0]!.error).toContain('Form validation failed');
    });
  });

  describe('hasDatasourcesCHECK', () => {
    it('should check for any data sources', async () => {
      (grafanaApi.fetchDataSources as jest.Mock).mockResolvedValue([{ name: 'Test DS' }]);

      const options: RequirementsCheckOptions = {
        requirements: 'has-datasources',
      };

      const result = await checkRequirements(options);
      expect(result.pass).toBe(true);
    });

    it('should fail when no data sources exist', async () => {
      (grafanaApi.fetchDataSources as jest.Mock).mockResolvedValue([]);

      const options: RequirementsCheckOptions = {
        requirements: 'has-datasources',
      };

      const result = await checkRequirements(options);
      expect(result.pass).toBe(false);
      expect(result.error[0]!.error).toBe('No data sources found');
    });
  });

  describe('sectionCompletedCHECK', () => {
    beforeEach(() => {
      // Clear DOM before each test
      document.body.innerHTML = '';
    });

    it('should pass when section is completed', async () => {
      // Create a completed section (DOM ids are prefixed with section- by InteractiveSection)
      document.body.innerHTML = `
        <div id="section-setup-datasource" class="completed">
          <h2>Setup Data Source</h2>
        </div>
      `;

      const options: RequirementsCheckOptions = {
        requirements: 'section-completed:setup-datasource',
      };

      const result = await checkRequirements(options);
      expect(result.pass).toBe(true);
    });

    it('should fail when section exists but is not completed', async () => {
      // Create a section without completed class (DOM ids are prefixed with section- by InteractiveSection)
      document.body.innerHTML = `
        <div id="section-setup-datasource">
          <h2>Setup Data Source</h2>
        </div>
      `;

      const options: RequirementsCheckOptions = {
        requirements: 'section-completed:setup-datasource',
      };

      const result = await checkRequirements(options);
      expect(result.pass).toBe(false);
      expect(result.error[0]!.error).toContain('must be completed first');
    });

    it('should fail when section does not exist', async () => {
      const options: RequirementsCheckOptions = {
        requirements: 'section-completed:non-existent-section',
      };

      const result = await checkRequirements(options);
      expect(result.pass).toBe(false);
      expect(result.error[0]!.error).toContain('must be completed first');
    });

    describe('storage-backed (mount-free) path', () => {
      // Pulls `sectionDoneStorage` directly through the user-storage barrel
      // — same singleton the section component writes to in production.
      const { sectionDoneStorage, StorageKeys } = require('../lib/user-storage');

      beforeEach(() => {
        // Clear localStorage so cross-test pollution can't make a later
        // "section unmounted" case spuriously pass on a stale entry.
        Object.keys(localStorage)
          .filter((k) => k.startsWith(StorageKeys.SECTION_DONE_PREFIX))
          .forEach((k) => localStorage.removeItem(k));
      });

      it('passes when sectionDoneStorage has a true entry — section NOT in DOM', async () => {
        // No DOM element exists for this section. Pre-storage behaviour
        // would have failed; storage-first behaviour passes.
        document.body.innerHTML = '';
        await sectionDoneStorage.set(getContentKey(), 'section-cross-milestone', true);

        const result = await checkRequirements({
          requirements: 'section-completed:cross-milestone',
        });

        expect(result.pass).toBe(true);
      });

      it('clearing the done bit re-blocks the requirement even though the DOM is empty', async () => {
        await sectionDoneStorage.set(getContentKey(), 'section-redo-test', true);
        await sectionDoneStorage.clear(getContentKey(), 'section-redo-test');
        document.body.innerHTML = '';

        const result = await checkRequirements({
          requirements: 'section-completed:redo-test',
        });

        expect(result.pass).toBe(false);
      });

      it('falls back to DOM when storage is empty (transitional window after isCompleted flip)', async () => {
        // No storage entry but DOM shows complete — the storage write
        // hasn't resolved yet. The DOM fallback covers this transition.
        document.body.innerHTML = `<div id="section-just-finished" class="completed"></div>`;

        const result = await checkRequirements({
          requirements: 'section-completed:just-finished',
        });

        expect(result.pass).toBe(true);
      });
    });
  });

  describe('renderer requirement', () => {
    it('should pass for renderer:pathfinder (always true in app)', async () => {
      const options: RequirementsCheckOptions = {
        requirements: 'renderer:pathfinder',
      };

      const result = await checkRequirements(options);
      expect(result.pass).toBe(true);
      expect(result.error[0]!.pass).toBe(true);
      expect(result.error[0]!.context?.renderer).toBe('pathfinder');
      expect(result.error[0]!.context?.context).toBe('app');
    });

    it('should fail for renderer:website (always false in app)', async () => {
      const options: RequirementsCheckOptions = {
        requirements: 'renderer:website',
      };

      const result = await checkRequirements(options);
      expect(result.pass).toBe(false);
      expect(result.error[0]!.pass).toBe(false);
      expect(result.error[0]!.error).toContain('website context is not available in app');
      expect(result.error[0]!.context?.renderer).toBe('website');
      expect(result.error[0]!.context?.context).toBe('app');
    });

    it('should fail for unknown renderer values', async () => {
      const options: RequirementsCheckOptions = {
        requirements: 'renderer:unknown',
      };

      const result = await checkRequirements(options);
      expect(result.pass).toBe(false);
      expect(result.error[0]!.pass).toBe(false);
      expect(result.error[0]!.error).toContain("Unknown renderer value: 'unknown'");
      expect(result.error[0]!.context?.renderer).toBe('unknown');
      expect(result.error[0]!.context?.supported).toEqual(['pathfinder', 'website']);
    });

    it('should handle case-insensitive renderer values', async () => {
      const options: RequirementsCheckOptions = {
        requirements: 'renderer:PATHFINDER',
      };

      const result = await checkRequirements(options);
      expect(result.pass).toBe(true);
      expect(result.error[0]!.pass).toBe(true);
    });
  });

  describe('unknown requirements', () => {
    it('should pass unknown requirements with warning (fail open approach)', async () => {
      const consoleSpy = jest.spyOn(console, 'warn').mockImplementation();

      const options: RequirementsCheckOptions = {
        requirements: 'unknown-requirement-type',
      };

      const result = await checkRequirements(options);

      expect(result.pass).toBe(true);
      expect(result.error).toHaveLength(1);
      expect(result.error[0]!.requirement).toBe('unknown-requirement-type');
      expect(result.error[0]!.pass).toBe(true);
      expect(result.error[0]!.error).toContain('Warning: Unknown requirement type');

      expect(consoleSpy).toHaveBeenCalledWith(
        expect.stringContaining("Unknown requirement type: 'unknown-requirement-type'"),
        ''
      );

      consoleSpy.mockRestore();
    });

    it('should pass multiple requirements where some are unknown', async () => {
      const consoleSpy = jest.spyOn(console, 'warn').mockImplementation();

      // Set up user to pass other requirements
      (config as any).bootData = {
        user: {
          isSignedIn: true,
          isGrafanaAdmin: true,
          orgRole: 'Admin',
          id: 1,
        },
      };

      const options: RequirementsCheckOptions = {
        requirements: 'is-admin,unknown-requirement,is-logged-in',
      };

      const result = await checkRequirements(options);

      // Should pass overall because all requirements pass (including unknown with warning)
      expect(result.pass).toBe(true);
      expect(result.error).toHaveLength(3);

      // Check that the unknown requirement passed with warning
      const unknownResult = result.error.find((e) => e.requirement === 'unknown-requirement');
      expect(unknownResult?.pass).toBe(true);
      expect(unknownResult?.error).toContain('Warning: Unknown requirement type');

      expect(consoleSpy).toHaveBeenCalledWith(
        expect.stringContaining("Unknown requirement type: 'unknown-requirement'"),
        ''
      );

      consoleSpy.mockRestore();
    });
  });

  describe('checkPostconditions', () => {
    it('should pass when no postconditions are specified', async () => {
      const options: RequirementsCheckOptions = {
        requirements: '',
      };

      const result = await checkPostconditions(options);
      expect(result.pass).toBe(true);
      expect(result.error).toEqual([]);
    });

    it('should check postconditions using the same logic as requirements', async () => {
      // Configure mock for this test
      (config as any).bootData = {
        user: { isGrafanaAdmin: true, orgRole: 'Admin', isSignedIn: true, id: 1 },
      };

      const options: RequirementsCheckOptions = {
        requirements: 'is-admin,is-logged-in',
      };

      const result = await checkPostconditions(options);
      expect(result.pass).toBe(true);
      expect(result.error).toHaveLength(2);
    });

    it('should fail postconditions when requirements not met', async () => {
      (config as any).bootData = {
        user: { isGrafanaAdmin: false, orgRole: 'Viewer', isSignedIn: true, id: 1 },
      };

      const options: RequirementsCheckOptions = {
        requirements: 'is-admin',
      };

      const result = await checkPostconditions(options);
      expect(result.pass).toBe(false);
      expect(result.error[0]!.pass).toBe(false);
    });

    it('should handle multiple postconditions with one failing', async () => {
      (config as any).bootData = {
        user: { isGrafanaAdmin: false, orgRole: 'Editor', isSignedIn: true, id: 1 },
      };

      const options: RequirementsCheckOptions = {
        requirements: 'is-editor,is-admin', // is-editor passes, is-admin fails
      };

      const result = await checkPostconditions(options);
      expect(result.pass).toBe(false); // Overall should fail

      const editorCheck = result.error.find((e) => e.requirement === 'is-editor');
      const adminCheck = result.error.find((e) => e.requirement === 'is-admin');

      expect(editorCheck?.pass).toBe(true);
      expect(adminCheck?.pass).toBe(false);
    });

    it('should support plugin checks as postconditions', async () => {
      (grafanaApi.fetchPlugins as jest.Mock).mockResolvedValue([
        { id: 'grafana-clock-panel', name: 'Clock Panel', enabled: true },
      ]);

      const options: RequirementsCheckOptions = {
        requirements: 'has-plugin:grafana-clock-panel',
      };

      const result = await checkPostconditions(options);
      expect(result.pass).toBe(true);
    });

    it('should support dashboard checks as postconditions', async () => {
      (grafanaApi.fetchDashboardsByName as jest.Mock).mockResolvedValue([{ title: 'New Dashboard' }]);

      const options: RequirementsCheckOptions = {
        requirements: 'has-dashboard-named:New Dashboard',
      };

      const result = await checkPostconditions(options);
      expect(result.pass).toBe(true);
    });

    it('should support page location checks as postconditions', async () => {
      (locationService.getLocation as jest.Mock).mockReturnValue({
        pathname: '/d/abc123/my-dashboard',
      });

      const options: RequirementsCheckOptions = {
        requirements: 'on-page:/d/',
      };

      const result = await checkPostconditions(options);
      expect(result.pass).toBe(true);
    });
  });

  describe('validateInteractiveRequirements', () => {
    let consoleErrorSpy: jest.SpyInstance;

    beforeEach(() => {
      consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation();
    });

    afterEach(() => {
      consoleErrorSpy.mockRestore();
    });

    it('should return true when no requirements are provided', () => {
      const result = validateInteractiveRequirements(
        {
          requirements: undefined,
        },
        'InteractiveStep'
      );

      expect(result).toBe(true);
      expect(consoleErrorSpy).not.toHaveBeenCalled();
    });

    it('should return true when requirements string is empty', () => {
      const result = validateInteractiveRequirements(
        {
          requirements: '',
        },
        'InteractiveStep'
      );

      expect(result).toBe(true);
      expect(consoleErrorSpy).not.toHaveBeenCalled();
    });

    it('should return true when requirements do not include exists-reftarget', () => {
      const result = validateInteractiveRequirements(
        {
          requirements: 'is-admin,has-datasources',
        },
        'InteractiveStep'
      );

      expect(result).toBe(true);
      expect(consoleErrorSpy).not.toHaveBeenCalled();
    });

    it('should return true when exists-reftarget is among multiple requirements and refTarget is provided', () => {
      const result = validateInteractiveRequirements(
        {
          requirements: 'is-admin,exists-reftarget,has-datasources',
          refTarget: 'button[data-testid="submit"]',
        },
        'InteractiveStep'
      );

      expect(result).toBe(true);
      expect(consoleErrorSpy).not.toHaveBeenCalled();
    });

    it('should return false when exists-reftarget is among multiple requirements but no refTarget is provided', () => {
      const result = validateInteractiveRequirements(
        {
          requirements: 'is-admin,exists-reftarget,has-datasources',
        },
        'InteractiveStep'
      );

      expect(result).toBe(false);
      expect(consoleErrorSpy).toHaveBeenCalledTimes(1);
    });

    it('should log error message with element type when validation fails', () => {
      validateInteractiveRequirements(
        {
          requirements: 'exists-reftarget',
        },
        'InteractiveMultiStep'
      );

      expect(consoleErrorSpy).toHaveBeenCalledWith(expect.stringContaining('[InteractiveMultiStep]'), '');
    });
  });
});

describe('CHECK_HANDLERS routing parity', () => {
  // [token, expected handler id] — one exact token or prefix-instance per handler.
  const ROUTING: Array<[string, string]> = [
    ['exists-reftarget', 'exists-reftarget'],
    ['navmenu-open', 'navmenu-open'],
    ['has-datasources', 'has-datasources'],
    ['is-admin', 'is-admin'],
    ['is-logged-in', 'is-logged-in'],
    ['is-editor', 'is-editor'],
    ['has-permission:datasources.read', 'has-permission:'],
    ['has-role:Admin', 'has-role:'],
    ['has-datasource:prometheus', 'has-datasource:'],
    ['datasource-configured:prometheus', 'datasource-configured:'],
    ['has-plugin:my-app', 'has-plugin:'],
    ['plugin-enabled:my-app', 'plugin-enabled:'],
    ['has-dashboard-named:My Dashboard', 'has-dashboard-named:'],
    ['dashboard-exists', 'dashboard-exists'],
    ['on-page:/explore', 'on-page:'],
    ['workflow-ready:cloud-access-policy-token', 'workflow-ready:'],
    ['has-feature:my-toggle', 'has-feature:'],
    ['in-environment:cloud', 'in-environment:'],
    ['min-version:10.0.0', 'min-version:'],
    ['section-completed:setup', 'section-completed:'],
    ['form-valid', 'form-valid'],
    ['is-terminal-active', 'is-terminal-active'],
    ['coda-exit-zero:echo hi', 'coda-exit-zero:'],
    ['var-policyAccepted:true', 'var-'],
    ['renderer:pathfinder', 'renderer:'],
    ["exists:[data-testid='empty']", 'exists:'],
  ];

  it.each(ROUTING)('routes %s to handler %s', (token, expectedId) => {
    expect(CHECK_HANDLERS.find((h) => h.match(token))?.id).toBe(expectedId);
  });

  it('parity table covers every handler exactly once (stays exhaustive as handlers change)', () => {
    expect(new Set(ROUTING.map(([, id]) => id))).toEqual(new Set(CHECK_HANDLERS.map((h) => h.id)));
  });

  it('has no duplicate handler ids', () => {
    const ids = CHECK_HANDLERS.map((h) => h.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('matches no handler for an unknown token (fallback path)', () => {
    expect(CHECK_HANDLERS.find((h) => h.match('not-a-real-check'))).toBeUndefined();
  });
});

describe('condition array execution', () => {
  it('passes an entire dashboard name to the Grafana check', async () => {
    jest.mocked(grafanaApi.fetchDashboardsByName).mockResolvedValue([{ title: 'CPU, memory' }] as never);
    const result = await checkRequirements({ requirements: ['has-dashboard-named:CPU, memory'], maxRetries: 0 });
    expect(grafanaApi.fetchDashboardsByName).toHaveBeenCalledWith('CPU, memory', { throwOnError: true });
    expect(result.error).toHaveLength(1);
    expect(result.pass).toBe(true);
  });
});

describe('literal step parameters', () => {
  afterEach(() => jest.restoreAllMocks());

  it.each([
    ['requirements', checkRequirements, true],
    ['objectives', checkPostconditions, true],
    ['verify', checkPostconditions, false],
  ] as const)('keeps the full command and dashboard name in %s', async (_, check, array) => {
    const command = 'coda-exit-zero:test -f /a || test -f /b';
    const title = 'CPU || is-admin';
    const execute = jest
      .spyOn(
        CHECK_HANDLERS.find((h) => h.id === 'coda-exit-zero:')!,
        'run'
      )
      .mockResolvedValue({ requirement: command, pass: true });
    const lookup = jest.mocked(grafanaApi.fetchDashboardsByName).mockResolvedValue([{ title }] as never);
    const run = (token: string) => check({ requirements: array ? [token] : token, maxRetries: 0 });
    await run(command);
    await run('has-dashboard-named:' + title);
    expect(execute).toHaveBeenCalledWith(command, expect.objectContaining({ allowCodaExecution: false }));
    expect(lookup).toHaveBeenCalledWith(title, { throwOnError: true });
  });
});

describe('condition expressions', () => {
  afterEach(() => jest.restoreAllMocks());

  const onPage = (pathname: string) => (locationService.getLocation as jest.Mock).mockReturnValue({ pathname });
  const check = (requirements: string[]) =>
    checkRequirements({ requirements, targetAction: 'conditional', maxRetries: 0 });

  it.each([
    '!var-ready:',
    'is-admin ||',
    '!exists:',
    '!exists-reftarget',
    '!min-version:bad',
    '!bogus',
    'var-a:true || is-admin',
  ])('refuses malformed input %s', async (token) => {
    expect(await check([token])).toMatchObject({ pass: false, verdict: 'invalid' });
  });

  it.each(['on-page:explore', 'min-version:12.0', 'has-role:Admin'])(
    'keeps the ordinary verdict for %s',
    async (token) => {
      const ordinary = await checkRequirements({ requirements: [token], maxRetries: 0 });
      expect(ordinary.verdict).not.toBe('invalid');
      expect(await check([token])).toMatchObject({ pass: ordinary.pass, verdict: ordinary.verdict });
    }
  );

  it('keeps the false branch for a plain disabled command', async () => {
    expect(await check(['coda-exit-zero:test -f /a'])).toMatchObject({ pass: false, verdict: 'unsatisfied' });
  });

  it('does not invert a disabled command', async () => {
    expect(await check(['!coda-exit-zero:test -f /a'])).toMatchObject({ pass: false, verdict: 'unavailable' });
  });

  it('distinguishes invalid and missing selectors under negation', async () => {
    const { reftargetExistsCheck } = jest.requireMock('../lib/dom');
    const actual = jest.requireActual('../lib/dom').reftargetExistsCheck;
    reftargetExistsCheck.mockImplementationOnce(actual).mockImplementationOnce(actual);
    expect(await check(['!exists:['])).toMatchObject({ pass: false, verdict: 'invalid' });
    expect(await check(['!exists:#missing'])).toMatchObject({ pass: true, verdict: 'satisfied' });
  });

  it('keeps the missing target fallback without turning an omitted target into a negated match', async () => {
    expect(await check(['exists-reftarget'])).toMatchObject({ pass: false, verdict: 'unsatisfied' });
    expect(await check(['!exists-reftarget'])).toMatchObject({ pass: false, verdict: 'invalid' });
  });

  it.each([
    ['has-datasource:', 'Prod || Staging'],
    ['datasource-configured:', 'Prod || Staging'],
    ['has-plugin:', 'Logs || Metrics'],
    ['plugin-enabled:', 'Logs || Metrics'],
    ['var-', 'choice:a||b'],
    ['var-', 'choice:Prod || Staging'],
    ['exists:', "[data-testid='a||b']"],
  ])('passes the literal value %s%s through validation to its handler', async (prefix, value) => {
    const token = prefix + value;
    const run = jest
      .spyOn(
        CHECK_HANDLERS.find((h) => h.id === prefix)!,
        'run'
      )
      .mockResolvedValueOnce({
        requirement: token,
        pass: true,
      });
    expect(await check([token])).toMatchObject({ pass: true });
    expect(run).toHaveBeenCalledWith(token, expect.anything());
  });

  it('uses the literal dashboard name inside a conditional', async () => {
    const title = 'CPU || is-admin';
    jest.mocked(grafanaApi.fetchDashboardsByName).mockResolvedValueOnce([{ title }] as never);
    expect(await check(['has-dashboard-named:' + title])).toMatchObject({ pass: true });
    expect(grafanaApi.fetchDashboardsByName).toHaveBeenLastCalledWith(title, { throwOnError: true });
  });

  it('inverts a settled check with a leading !', async () => {
    onPage('/dashboards');
    expect(await check(['!on-page:/explore'])).toMatchObject({ pass: true, verdict: 'satisfied' });
    expect(await check(['!on-page:/dashboards'])).toMatchObject({ pass: false, verdict: 'unsatisfied' });
  });

  it('does not run unnecessary lookups after a match', async () => {
    onPage('/dashboards');
    jest.mocked(grafanaApi.fetchDashboardsByName).mockClear();
    expect(await check(['on-page:/dashboards || has-dashboard-named:Example'])).toMatchObject({ pass: true });
    expect(grafanaApi.fetchDashboardsByName).not.toHaveBeenCalled();
  });

  it('passes when any alternative passes', async () => {
    onPage('/dashboards');
    expect(await check(['on-page:/explore || on-page:/dashboards'])).toMatchObject({
      pass: true,
      verdict: 'satisfied',
    });
    expect(await check(['on-page:/explore || !on-page:/dashboards'])).toMatchObject({
      pass: false,
      verdict: 'unsatisfied',
    });
  });

  it('still requires every entry of the array', async () => {
    onPage('/dashboards');
    expect(await check(['on-page:/dashboards', '!on-page:/dashboards'])).toMatchObject({ pass: false });
  });

  it('does not invert a check that could not be answered', async () => {
    jest.mocked(grafanaApi.fetchDashboardsByName).mockRejectedValueOnce(new Error('Offline'));
    expect(await check(['!has-dashboard-named:Example'])).toMatchObject({ pass: false, verdict: 'unavailable' });
  });

  it('does not invert an unknown requirement into a pass or a fail', async () => {
    expect(
      await checkPostconditions({
        targetAction: 'conditional',
        requirements: ['!has-dashbord-named:Example'],
        maxRetries: 0,
      })
    ).toMatchObject({
      pass: false,
      verdict: 'invalid',
    });
  });

  it('checks exists: against its own selector and offers no fix', async () => {
    const { reftargetExistsCheck } = jest.requireMock('../lib/dom');
    reftargetExistsCheck.mockResolvedValueOnce({ requirement: 'exists-reftarget', pass: false, canFix: true });
    const result = await checkRequirements({
      requirements: ["exists:[data-testid='empty']"],
      refTarget: '#step-target',
      maxRetries: 0,
    });
    expect(reftargetExistsCheck).toHaveBeenCalledWith("[data-testid='empty']", 'highlight');
    expect(result).toMatchObject({ pass: false, verdict: 'unsatisfied' });
    expect(result.error?.[0]).not.toHaveProperty('canFix');
  });
});

describe('structured check verdicts', () => {
  it('distinguishes missing dashboards from unavailable reads', async () => {
    jest.mocked(grafanaApi.fetchDashboardsByName).mockResolvedValueOnce([]);
    const missing = await checkPostconditions({ requirements: ['has-dashboard-named:Example'], maxRetries: 0 });
    expect(missing).toMatchObject({ pass: false, verdict: 'unsatisfied' });
    jest.mocked(grafanaApi.fetchDashboardsByName).mockRejectedValueOnce(new Error('Offline'));
    const unavailable = await checkPostconditions({ requirements: ['has-dashboard-named:Example'], maxRetries: 0 });
    expect(unavailable).toMatchObject({ pass: false, verdict: 'unavailable' });
  });
  it('refuses invalid verification while retaining the legacy prerequisite fallback', async () => {
    const options = { requirements: ['has-dashbord-named:Example'], maxRetries: 0 };
    expect(await checkRequirements(options)).toMatchObject({ pass: true, verdict: 'invalid' });
    expect(await checkPostconditions(options)).toMatchObject({ pass: false, verdict: 'invalid' });
  });

  // A known prefix with an empty argument passes `isValidRequirement`, so the
  // router's own rule is the only thing that marks it invalid. `useStepChecker`
  // reads this verdict to decide completion, so it is a load-bearing contract.
  it.each(['has-dashboard-named:', 'var-'])('marks the empty-argument token %s invalid', async (token) => {
    const options = { requirements: [token], maxRetries: 0 };
    expect(await checkRequirements(options)).toMatchObject({ pass: true, verdict: 'invalid' });
    expect(await checkPostconditions(options)).toMatchObject({ pass: false, verdict: 'invalid' });
  });
});

describe('has-datasource sources and error policy', () => {
  const local = (list: Array<{ name: string; type: string; uid: string }>) => mockDatasourceList(list);

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('answers from the local list without a request when the data source is already known', async () => {
    local([{ name: 'TestData', type: 'grafana-testdata-datasource', uid: 'td' }]);
    const result = await hasDataSourceCheck('has-datasource:testdata');
    expect(result.pass).toBe(true);
    expect(grafanaApi.fetchDataSources).not.toHaveBeenCalled();
  });

  it.each(['grafana', 'mixed', 'dashboard'])('never matches the built-in %s data source', async (type) => {
    mockDatasourceList([{ name: `-- ${type} --`, type, uid: type, meta: { builtIn: true } }]);
    (grafanaApi.fetchDataSources as jest.Mock).mockResolvedValue([]);
    const result = await hasDataSourceCheck(`has-datasource:${type}`);
    expect(result.pass).toBe(false);
    expect(grafanaApi.fetchDataSources).toHaveBeenCalled();
  });

  it('asks the API for a data source created outside this page', async () => {
    local([]);
    (grafanaApi.fetchDataSources as jest.Mock).mockResolvedValue([{ name: 'Prom', type: 'prometheus', uid: 'p' }]);
    const result = await hasDataSourceCheck('has-datasource:prometheus');
    expect(result.pass).toBe(true);
  });

  it('asks the API when the local list cannot be read', async () => {
    mockDatasourceListFailure();
    (grafanaApi.fetchDataSources as jest.Mock).mockResolvedValue([{ name: 'Prom', type: 'prometheus', uid: 'p' }]);
    const result = await hasDataSourceCheck('has-datasource:prometheus');
    expect(result.pass).toBe(true);
    expect(grafanaApi.fetchDataSources).toHaveBeenCalled();
  });

  it.each([401, 403])('treats the local list as complete when the API denies the read (%s)', async (status) => {
    local([]);
    (grafanaApi.fetchDataSources as jest.Mock).mockRejectedValue(Object.assign(new Error('denied'), { status }));
    const result = await hasDataSourceCheck('has-datasource:prometheus');
    expect(result.pass).toBe(false);
    expect(result.verdict).toBeUndefined();
  });

  it('reports a transient API failure as unavailable, not as a missing data source', async () => {
    local([]);
    (grafanaApi.fetchDataSources as jest.Mock).mockRejectedValue(
      Object.assign(new Error('bad gateway'), { status: 502 })
    );
    const result = await hasDataSourceCheck('has-datasource:prometheus');
    expect(result.pass).toBe(false);
    expect(result.verdict).toBe('unavailable');
  });
});

describe('passive command checks', () => {
  it.each([checkRequirements, checkPostconditions])(
    'does not run shell checks without an explicit action',
    async (check) => {
      const result = await check({ requirements: ['coda-exit-zero:echo unexpected'], maxRetries: 0 });
      expect(result.pass).toBe(false);
      expect(result.error[0]?.error).toContain('Check completion');
    }
  );
});
