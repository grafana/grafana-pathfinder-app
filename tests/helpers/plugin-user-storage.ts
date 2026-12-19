import type { Page } from '@playwright/test';

export async function stubPluginUserStorage(page: Page): Promise<void> {
  const store = new Map<string, string>();
  await page.route('**/apis/userstorage.grafana.app/**/user-storage/**', async (route) => {
    const request = route.request();
    const key = new URL(request.url()).pathname;
    if (request.method() === 'GET') {
      const value = store.get(key);
      if (value === undefined) {
        await route.fulfill({
          status: 404,
          contentType: 'application/json',
          body: JSON.stringify({ status: 404, message: 'Not Found' }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: value,
      });
      return;
    }
    if (request.method() === 'DELETE') {
      store.delete(key);
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
      return;
    }
    const body = request.postData() ?? JSON.stringify({ spec: { data: {} } });
    store.set(key, body);
    await route.fulfill({ status: 200, contentType: 'application/json', body });
  });
}
