// Users & roles: the plan's user limit (set by Karvio in the server admin panel) is shown; when it is reached,
// Add user is off. The limit itself is enforced by the server (backend/test/user-limit.mjs, admin-panel.mjs).
import { test, expect } from './fixtures/print.js';
const endpoint = 'http://localhost:8787'; let admin;
async function call(request, action, payload = {}, token = admin) { const r = await request.post(endpoint, { data: { action, payload, token } }), b = await r.json(); expect(b.ok, b.error).toBe(true); return b.data; }
test.beforeAll(async ({ request }) => { admin = (await call(request, 'login', { username: 'admin', password: 'admin-pass-123' }, '')).token; });

test('user limit banner; Add user off when full', async ({ page }) => {
  let reply = { limit: 3, active: 2 };
  await page.addInitScript(({ endpoint, token }) => { localStorage.setItem('erp_api_config', JSON.stringify({ scriptUrl: endpoint })); localStorage.setItem('erp_token', token); }, { endpoint, token: admin });
  await page.route(endpoint, async (route) => {
    if ((route.request().postData() || '').includes('"users.limit"')) return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, data: reply }) });
    return route.continue();
  });
  await page.goto('/users');
  const bar = page.locator('.user-limit');
  await expect(bar).toContainText('2 of 3 users');
  await expect(bar).toContainText('1 more can be added');
  await expect(page.getByRole('button', { name: 'Add user' })).toBeEnabled();
  reply = { limit: 3, active: 3 };
  await page.reload();
  await expect(bar).toContainText('3 of 3 users');
  await expect(bar).toHaveClass(/full/);
  await expect(page.getByRole('button', { name: 'Add user' })).toBeDisabled();
  reply = { limit: null, active: 3 };
  await page.reload();
  await expect(page.getByRole('button', { name: 'Add user' })).toBeEnabled();
  await expect(bar).toHaveCount(0);
});
