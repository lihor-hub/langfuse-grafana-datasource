import { expect, test } from '@grafana/plugin-e2e';

test('normal login authorizes administration while a fresh anonymous session is denied', async ({
  page,
  browser,
  baseURL,
}) => {
  // The plugin-e2e auth project performs the native Grafana login. Reuse its
  // session without recording login forms, passwords, cookies or response data.
  const user = await page.request.get('/api/user');
  await expect(user).toBeOK();
  expect((await user.json()).isGrafanaAdmin === true).toBe(true);

  const anonymous = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
  try {
    for (const path of ['/api/user', '/api/datasources']) {
      const response = await anonymous.request.get(path, { headers: { Accept: 'application/json' } });
      expect(response.status()).toBe(401);
    }
  } finally {
    await anonymous.close();
  }
});
