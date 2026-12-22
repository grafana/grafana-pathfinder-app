import { test, expect } from './fixtures';
import { testIds } from '../src/constants/testIds';
import { openBlockEditor, createMarkdownBlock } from './helpers/block-editor.helpers';
import { completeGuide } from './helpers/completion.helpers';

test.describe.configure({ mode: 'serial' });

test('OSS SDK guide authoring persists across reload and publishes', async ({ page, request }) => {
  test.setTimeout(120000);
  test.skip(process.env.PATHFINDER_SDK_E2E !== '1', 'Requires the locally registered SDK provider');
  page.setDefaultTimeout(15000);
  const prefix = '/apis/pathfinderbackend.ext.grafana.app/v1alpha1/namespaces/default/backend/';
  const title = `SDK authoring ${Date.now()}`;
  await page.addInitScript(() => localStorage.setItem('grafana.openfeature.pathfinder.learning-insights', 'true'));
  const legacyRequests: string[] = [];
  const completionWrites: Array<{ guideId: string; ok: boolean }> = [];
  page.on('response', (response) => {
    if (response.url().endsWith(`${prefix}completion-records`) && response.request().method() === 'POST') {
      completionWrites.push({ guideId: response.request().postDataJSON().guideId, ok: response.ok() });
    }
  });
  page.on('request', (req) => {
    if (req.url().includes('/api/plugins/grafana-pathfinder-app/resources/')) {
      legacyRequests.push(req.url());
    }
  });
  await page.goto('/');
  await openBlockEditor(page);
  await page.getByLabel('Guide title', { exact: true }).fill(title);
  await page.getByLabel('Guide title', { exact: true }).blur();
  await createMarkdownBlock(page, 'Saved through the SDK on OSS.');
  const created = page.waitForResponse(
    (res) => res.url().includes(`${prefix}custom-guide`) && res.request().method() === 'POST'
  );
  await page.getByTestId(testIds.blockEditor.saveDraftButton).click();
  const createResponse = await created;
  expect(createResponse.status()).toBe(201);
  const original = await createResponse.json();
  const name = original.metadata.name;
  const assignmentsUrl = prefix.replace('/backend/', '/assignments');
  const assignmentName = `e2e-${name}`;
  const repeatAssignmentName = `${assignmentName}-repeat`;
  const user = await (await request.get('/api/user')).json();
  try {
    await page.reload();
    await expect(page.getByTestId(testIds.blockEditor.container)).toBeVisible();
    await page.getByTestId(testIds.blockEditor.moreActionsButton).click();
    await page.getByTestId(testIds.blockEditor.libraryButton).click();
    const row = page
      .getByRole('dialog')
      .locator('div')
      .filter({ has: page.getByText(name, { exact: true }) })
      .filter({ has: page.getByRole('button', { name: 'Load', exact: true }) })
      .last();
    await row.getByRole('button', { name: 'Load', exact: true }).click();
    await expect(page.getByLabel('Guide title', { exact: true })).toHaveValue(title);
    await createMarkdownBlock(page, 'Edited after reloading the saved resource.');
    const updated = page.waitForResponse(
      (res) => res.url().includes(`${prefix}custom-guide`) && res.request().method() === 'PUT'
    );
    await page.getByTestId(testIds.blockEditor.saveDraftButton).click();
    expect((await updated).status()).toBe(200);
    const published = page.waitForResponse(
      (res) => res.url().includes(`${prefix}custom-guide`) && res.request().method() === 'PUT'
    );
    await page.getByTestId(testIds.blockEditor.publishButton).click();
    expect((await published).status()).toBe(200);
    const stored = await request.get(`${prefix}custom-guide?name=${encodeURIComponent(name)}`);
    expect(stored.ok()).toBe(true);
    const guide = await stored.json();
    expect(guide.spec.status).toBe('published');
    expect(guide.spec.blocks).toHaveLength(2);
    expect(guide.metadata.resourceVersion).not.toBe(original.metadata.resourceVersion);
    const assignmentBody = {
      data: {
        apiVersion: 'pathfinderbackend.ext.grafana.app/v1alpha1',
        kind: 'Assignment',
        metadata: { name: assignmentName, namespace: 'default' },
        spec: {
          schemaVersion: 1,
          userId: `user:${user.id}`,
          targetType: 'guide',
          targetId: name,
          targetSource: 'app-platform',
          ruleId: 'sdk-e2e',
          assignedAt: new Date().toISOString(),
          lifecycle: 'active',
        },
      },
    };
    await expect(async () => {
      const assigned = await request.post(assignmentsUrl, assignmentBody);
      if (assigned.status() === 409) {
        const existing = await (await request.get(`${assignmentsUrl}/${assignmentName}`)).json();
        expect(existing.spec).toMatchObject(assignmentBody.data.spec);
      } else {
        expect(assigned.ok(), await assigned.text()).toBe(true);
      }
    }).toPass({ intervals: [500, 1000, 2000], timeout: 15000 });
    await page.goto('/a/grafana-pathfinder-app/');
    const assignedSection = page.getByRole('region', { name: 'Your assignments' });
    const assignedGuide = assignedSection.getByRole('button', { name: title, exact: true });
    await expect(assignedGuide).toBeVisible();
    await assignedGuide.click();
    await expect(page.getByText(title, { exact: true }).last()).toBeVisible();
    await completeGuide(page);
    await expect.poll(() => completionWrites.some((write) => write.guideId === name && write.ok)).toBe(true);
    const personal = await request.get(`${prefix}completion-records/my?refresh=1`);
    expect((await personal.json()).completions).toEqual(
      expect.arrayContaining([expect.objectContaining({ guideId: name, guideSource: 'app-platform' })])
    );
    await page.getByRole('button', { name: 'My learning', exact: true }).click();
    const assignments = await request.get(`${prefix}assignments/my`);
    expect((await assignments.json()).assignments).toEqual(
      expect.arrayContaining([expect.objectContaining({ targetId: name, satisfied: true })])
    );
    const persistedAssignment = await (await request.get(`${assignmentsUrl}/${assignmentName}`)).json();
    expect(persistedAssignment.status.satisfied).toBe(true);
    const repeatAssignment = await request.post(assignmentsUrl, {
      data: {
        ...assignmentBody.data,
        metadata: { name: repeatAssignmentName, namespace: 'default' },
        spec: {
          ...assignmentBody.data.spec,
          ruleId: 'sdk-e2e-repeat',
          acceptCompletionsFrom: new Date().toISOString(),
        },
      },
    });
    expect(repeatAssignment.ok(), await repeatAssignment.text()).toBe(true);
    await page.goto('/a/grafana-pathfinder-app/');
    await assignedGuide.click();
    const resetDialog = page.getByRole('dialog');
    await expect(resetDialog).toContainText(title);
    const previousWrites = completionWrites.filter((write) => write.guideId === name && write.ok).length;
    await resetDialog.getByRole('button', { name: 'Reset and continue' }).click();
    await expect(resetDialog).toBeHidden();
    await page.goto('/a/grafana-pathfinder-app/');
    await assignedGuide.click();
    await expect(page.getByText(title, { exact: true }).last()).toBeVisible();
    await completeGuide(page);
    await expect
      .poll(() => completionWrites.filter((write) => write.guideId === name && write.ok).length)
      .toBeGreaterThan(previousWrites);
    await expect(async () => {
      const result = await (await request.get(`${prefix}assignments/my`)).json();
      expect(result.assignments).toEqual(
        expect.arrayContaining([expect.objectContaining({ ruleId: 'sdk-e2e-repeat', satisfied: true })])
      );
    }).toPass({ intervals: [500, 1000], timeout: 15000 });
    const insights = page.waitForResponse((res) => res.url().includes(`${prefix}learning-insights`));
    await page.goto('/a/grafana-pathfinder-app/learning-insights');
    expect((await insights).ok()).toBe(true);
    expect(legacyRequests).toEqual([]);
  } finally {
    // Learning admin cannot delete assignments, so cleanup withdraws them.
    for (const name of [repeatAssignmentName, assignmentName]) {
      const response = await request.get(`${assignmentsUrl}/${name}`);
      if (response.ok()) {
        const record = await response.json();
        await request.put(`${assignmentsUrl}/${name}`, {
          data: { ...record, spec: { ...record.spec, lifecycle: 'withdrawn', withdrawnAt: new Date().toISOString() } },
        });
      }
    }
    const removed = await request.delete(`${prefix}custom-guide?name=${encodeURIComponent(name)}`);
    expect(removed.ok()).toBe(true);
  }
});

test('OSS settings save uses the SDK and survives reload', async ({ page, request }) => {
  test.skip(process.env.PATHFINDER_SDK_E2E !== '1', 'Requires the locally registered SDK provider');
  page.setDefaultTimeout(10000);
  const url = '/apis/pathfinderbackend.ext.grafana.app/v1alpha1/namespaces/default/backend/pathfinder-settings';
  const before = await request.get(`${url}?absence=explicit`);
  expect(before.ok()).toBe(true);
  const original = await before.json();
  const creating = original.state === 'not-configured';
  try {
    await page.goto('/plugins/grafana-pathfinder-app');
    const enabled = page.locator('#pathfinder-enabled');
    await expect(enabled).toBeVisible();
    const wasEnabled = await enabled.isChecked();
    await enabled.setChecked(!wasEnabled, { force: true });
    const saved = page.waitForResponse(
      (res) => res.url().endsWith(url) && res.request().method() === (creating ? 'POST' : 'PUT')
    );
    await page.getByTestId(testIds.appConfig.submit).click();
    expect((await saved).ok()).toBe(true);
    await page.reload();
    await expect(enabled).toBeChecked({ checked: !wasEnabled });
  } finally {
    if (creating) {
      const removed = await request.delete(url.replace('/backend/pathfinder-settings', '/pathfindersettings/default'));
      expect([200, 202, 404]).toContain(removed.status());
    } else {
      const current = await (await request.get(url)).json();
      const restored = await request.put(url, { data: { ...current, spec: original.spec } });
      expect(restored.ok(), await restored.text()).toBe(true);
    }
  }
});

test('SDK-only runtime rejects legacy routes and unauthorized resource access', async ({ request, playwright }) => {
  test.skip(process.env.PATHFINDER_SDK_E2E !== '1', 'Requires the locally registered SDK provider');
  const prefix = '/apis/pathfinderbackend.ext.grafana.app/v1alpha1/namespaces/default/backend/';
  expect((await request.get(`${prefix}health`)).ok()).toBe(true);
  expect((await request.get(`${prefix}custom-guides`)).status()).toBe(404);
  expect((await request.get('/api/plugins/grafana-pathfinder-app/health')).ok()).toBe(true);
  for (const route of [
    'health',
    'pathfinder-settings',
    'custom-guide-repository',
    'custom-guides',
    'completion-records/my',
    'completion-records/capability',
    'assignments/my',
    'learning-insights',
  ]) {
    const response = await request.get(`/api/plugins/grafana-pathfinder-app/resources/${route}`);
    expect(response.status()).toBe(404);
  }
  const legacyWrite = await request.post('/api/plugins/grafana-pathfinder-app/resources/completion-records', {
    data: {},
  });
  expect(legacyWrite.status()).toBe(404);
  const crossNamespace = await request.get(prefix.replace('/default/', '/org-99/') + 'pathfinder-settings');
  expect(crossNamespace.status()).toBe(403);
  const baseURL = process.env.GRAFANA_URL ?? 'http://localhost:3302';
  const anonymous = await playwright.request.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
  try {
    expect((await anonymous.get(`${prefix}pathfinder-settings`)).status()).toBe(401);
  } finally {
    await anonymous.dispose();
  }
  const login = `sdk-viewer-${Date.now()}`;
  const password = `local-${Date.now()}-Sdk!`;
  const created = await request.post('/api/admin/users', {
    data: { name: 'SDK E2E viewer', email: `${login}@localhost`, login, password },
  });
  expect(created.ok()).toBe(true);
  const { id } = await created.json();
  const viewer = await playwright.request.newContext({
    baseURL,
    storageState: { cookies: [], origins: [] },
    httpCredentials: { username: login, password, send: 'always' },
  });
  try {
    expect((await request.patch(`/api/org/users/${id}`, { data: { role: 'Viewer' } })).ok()).toBe(true);
    expect((await (await viewer.get('/api/user')).json()).login).toBe(login);
    const settingsUrl = `${prefix}pathfinder-settings`;
    const before = await request.get(`${settingsUrl}?absence=explicit`);
    expect(before.ok()).toBe(true);
    const settings = await before.json();
    const write =
      settings.state === 'not-configured'
        ? await viewer.post(settingsUrl, {
            data: {
              apiVersion: 'pathfinderbackend.ext.grafana.app/v1alpha1',
              kind: 'PathfinderSettings',
              metadata: { name: 'default' },
              spec: { schemaVersion: 1 },
            },
          })
        : await viewer.put(settingsUrl, { data: settings });
    expect(write.status()).toBe(403);
    const name = `denied-${login}`;
    expect(
      (
        await viewer.post(`${prefix}custom-guide`, {
          data: {
            apiVersion: 'pathfinderbackend.ext.grafana.app/v1alpha1',
            kind: 'InteractiveGuide',
            metadata: { name },
            spec: { id: name, title: 'Denied guide', status: 'draft', schemaVersion: '1.0', blocks: [] },
          },
        })
      ).status()
    ).toBe(403);
    expect((await viewer.get(`${prefix}learning-insights`)).status()).toBe(403);
    const after = await (await request.get(`${settingsUrl}?absence=explicit`)).json();
    expect(after).toEqual(settings);
    expect((await request.get(`${prefix}custom-guide?name=${name}`)).status()).toBe(404);
  } finally {
    await viewer.dispose();
    expect((await request.delete(`/api/admin/users/${id}`)).ok()).toBe(true);
  }
});

test('Viewers cannot write assignments, and completions still satisfy them', async ({ request, playwright }) => {
  test.skip(process.env.PATHFINDER_SDK_E2E !== '1', 'Requires the locally registered SDK provider');
  const prefix = '/apis/pathfinderbackend.ext.grafana.app/v1alpha1/namespaces/default/backend/';
  const assignmentsUrl = prefix.replace('/backend/', '/assignments');
  const baseURL = process.env.GRAFANA_URL ?? 'http://localhost:3302';
  const login = `sdk-assignee-${Date.now()}`;
  const password = `local-${Date.now()}-Sdk!`;
  const created = await request.post('/api/admin/users', {
    data: { name: 'SDK E2E assignee', email: `${login}@localhost`, login, password },
  });
  expect(created.ok()).toBe(true);
  const { id } = await created.json();
  const viewer = await playwright.request.newContext({
    baseURL,
    storageState: { cookies: [], origins: [] },
    httpCredentials: { username: login, password, send: 'always' },
  });
  const guideId = `e2e-perm-${Date.now()}`;
  const assignment = (name: string, userId: string) => ({
    apiVersion: 'pathfinderbackend.ext.grafana.app/v1alpha1',
    kind: 'Assignment',
    metadata: { name, namespace: 'default' },
    spec: {
      schemaVersion: 1,
      userId,
      targetType: 'guide',
      targetId: guideId,
      targetSource: 'app-platform',
      ruleId: 'sdk-e2e-permissions',
      assignedAt: new Date().toISOString(),
      lifecycle: 'active',
    },
  });
  const adminName = `${guideId}-admin`;
  const viewerName = `${guideId}-viewer`;
  const deniedName = `${guideId}-denied`;
  try {
    expect((await request.patch(`/api/org/users/${id}`, { data: { role: 'Viewer' } })).ok()).toBe(true);
    expect((await (await viewer.get('/api/user')).json()).login).toBe(login);
    const admin = await (await request.get('/api/user')).json();

    const adminCreated = await request.post(assignmentsUrl, { data: assignment(adminName, `user:${admin.id}`) });
    expect(adminCreated.ok(), await adminCreated.text()).toBe(true);
    const adminRecord = await adminCreated.json();
    const withdrawn = await request.put(`${assignmentsUrl}/${adminName}`, {
      data: {
        ...adminRecord,
        spec: { ...adminRecord.spec, lifecycle: 'withdrawn', withdrawnAt: new Date().toISOString() },
      },
    });
    expect(withdrawn.ok(), await withdrawn.text()).toBe(true);
    expect((await request.delete(`${assignmentsUrl}/${adminName}`)).status()).toBe(403);

    expect((await viewer.post(assignmentsUrl, { data: assignment(deniedName, `user:${id}`) })).status()).toBe(403);
    expect((await request.get(`${assignmentsUrl}/${deniedName}`)).status()).toBe(404);
    const denied = await viewer.put(`${assignmentsUrl}/${adminName}/status`, {
      data: {
        apiVersion: 'pathfinderbackend.ext.grafana.app/v1alpha1',
        kind: 'Assignment',
        metadata: { name: adminName, namespace: 'default' },
        status: { satisfied: true },
      },
    });
    expect(denied.status()).toBe(403);

    const viewerCreated = await request.post(assignmentsUrl, { data: assignment(viewerName, `user:${id}`) });
    expect(viewerCreated.ok(), await viewerCreated.text()).toBe(true);
    const completion = await viewer.post(`${prefix}completion-records`, {
      data: {
        guideSource: 'app-platform',
        guideId,
        guideTitle: 'SDK permissions guide',
        guideCategory: 'interactive',
        completionPercent: 100,
        source: 'objectives',
        completedAt: new Date().toISOString(),
        platform: 'oss',
        idempotencyKey: `${guideId}-completion`,
      },
    });
    expect(completion.ok(), await completion.text()).toBe(true);
    await expect
      .poll(async () => (await (await viewer.get(`${prefix}assignments/my`)).json()).assignments, {
        intervals: [500, 1000, 2000],
        timeout: 20000,
      })
      .toEqual(expect.arrayContaining([expect.objectContaining({ targetId: guideId, satisfied: true })]));
    await expect
      .poll(async () => (await (await request.get(`${assignmentsUrl}/${viewerName}`)).json()).status?.satisfied, {
        intervals: [500, 1000, 2000],
        timeout: 20000,
      })
      .toBe(true);
  } finally {
    // Learning admin cannot delete, so cleanup withdraws what the test created.
    for (const name of [adminName, viewerName]) {
      const response = await request.get(`${assignmentsUrl}/${name}`);
      if (!response.ok()) {
        continue;
      }
      const record = await response.json();
      if (record.spec.lifecycle !== 'withdrawn') {
        await request.put(`${assignmentsUrl}/${name}`, {
          data: { ...record, spec: { ...record.spec, lifecycle: 'withdrawn', withdrawnAt: new Date().toISOString() } },
        });
      }
    }
    await viewer.dispose();
    expect((await request.delete(`/api/admin/users/${id}`)).ok()).toBe(true);
  }
});

test('SDK resources remain isolated between OSS organisations', async ({ request, playwright }) => {
  test.skip(process.env.PATHFINDER_SDK_E2E !== '1', 'Requires the locally registered SDK provider');
  const name = `sdk-namespace-${Date.now()}`;
  const created = await request.post('/api/orgs', { data: { name } });
  expect(created.ok(), await created.text()).toBe(true);
  const { orgId } = await created.json();
  const other = await playwright.request.newContext({
    baseURL: process.env.GRAFANA_URL ?? 'http://localhost:3302',
    storageState: { cookies: [], origins: [] },
    httpCredentials: { username: 'admin', password: 'admin', send: 'always' },
    extraHTTPHeaders: { 'X-Grafana-Org-Id': String(orgId) },
  });
  const root = '/apis/pathfinderbackend.ext.grafana.app/v1alpha1/namespaces';
  const primaryRoute = `${root}/default/backend/custom-guide`;
  const otherRoute = `${root}/org-${orgId}/backend/custom-guide`;
  const guide = (title: string) => ({
    apiVersion: 'pathfinderbackend.ext.grafana.app/v1alpha1',
    kind: 'InteractiveGuide',
    metadata: { name },
    spec: { id: name, title, status: 'published', schemaVersion: '1.0', blocks: [] },
  });
  try {
    expect((await other.get('/api/org')).ok()).toBe(true);
    expect((await (await other.get('/api/org')).json()).id).toBe(orgId);
    const first = await request.post(primaryRoute, { data: guide('Primary organisation guide') });
    expect(first.status(), await first.text()).toBe(201);
    const second = await other.post(otherRoute, { data: guide('Other organisation guide') });
    expect(second.status(), await second.text()).toBe(201);
    expect((await (await request.get(`${primaryRoute}?name=${name}`)).json()).spec.title).toBe(
      'Primary organisation guide'
    );
    expect((await (await other.get(`${otherRoute}?name=${name}`)).json()).spec.title).toBe('Other organisation guide');
    const memberLogin = `${name}-member`;
    const memberCreated = await request.post('/api/admin/users', {
      data: { name: 'SDK namespace member', email: `${memberLogin}@localhost`, login: memberLogin, password: name },
    });
    expect(memberCreated.ok()).toBe(true);
    const { id: memberId } = await memberCreated.json();
    const member = await playwright.request.newContext({
      baseURL: process.env.GRAFANA_URL ?? 'http://localhost:3302',
      storageState: { cookies: [], origins: [] },
      httpCredentials: { username: memberLogin, password: name, send: 'always' },
    });
    try {
      expect((await request.patch(`/api/org/users/${memberId}`, { data: { role: 'Viewer' } })).ok()).toBe(true);
      expect((await member.get(`${primaryRoute}?name=${name}`)).status()).toBe(200);
      expect((await member.get(`${otherRoute}?name=${name}`)).status()).toBe(403);
    } finally {
      await member.dispose();
      expect((await request.delete(`/api/admin/users/${memberId}`)).ok()).toBe(true);
    }
  } finally {
    await request.delete(`${primaryRoute}?name=${name}`);
    await other.delete(`${otherRoute}?name=${name}`);
    await other.dispose();
    expect((await request.delete(`/api/orgs/${orgId}`)).ok()).toBe(true);
  }
});
