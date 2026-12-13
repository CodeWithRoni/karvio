import { test, expect } from '@playwright/test';
const endpoint = 'http://localhost:8787'; let token;
async function q(request, action, payload = {}) { const r = await (await request.post(endpoint, { data: { action, payload, token } })).json(); expect(r.ok, r.error).toBe(true); return r.data; }
test.beforeAll(async ({ request }) => { token = (await q(request, 'login', { username: 'admin', password: 'admin-pass-123' })).token; });
test.beforeEach(async ({ page }) => { await page.addInitScript(({ token, endpoint }) => { localStorage.setItem('erp_api_config', JSON.stringify({ scriptUrl: endpoint })); localStorage.setItem('erp_token', token); }, { token, endpoint }); });

const fake = (page, status) => page.route(endpoint, async (route) => {
  const req = route.request().postDataJSON();
  if (req?.action === 'backup.drive.status') return route.fulfill({ json: { ok: true, data: status } });
  return route.continue();
});

test('dashboard warns the Administrator when the Google Drive backup has stopped, and links to Database settings', async ({ page }) => {
  await fake(page, { connected: true, needs_reconnect: true, email: 'owner@example.com', last: { at: '2026-12-09T00:05:00', status: 'ok' } });
  await page.goto('/#/');
  const alert = page.locator('.drive-alert');
  await expect(alert).toContainText('Google Drive backup stopped');
  await expect(alert).toContainText('Google access expired');
  await expect(alert).toContainText('Last backup: 9 Dec 2026, 00:05');
  await page.unrouteAll({ behavior: 'ignoreErrors' }); // the Database page then reads the real (not connected) state
  await alert.getByRole('link', { name: 'Connect Google Drive' }).click();
  await expect(page).toHaveURL(/\/settings\?tab=database$/);
  await expect(page.locator('.set-nav').getByRole('tab', { name: 'Database', exact: true })).toHaveAttribute('aria-selected', 'true');
});

test('no Drive warning when the backup is fresh, or Drive was never connected', async ({ page }) => {
  const now = new Date(Date.now() + 6 * 3600e3).toISOString().slice(0, 19); // Dhaka time stamp
  await fake(page, { connected: true, needs_reconnect: false, last: { at: now, status: 'ok' } });
  await page.goto('/#/');
  await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
  await page.waitForTimeout(500);
  await expect(page.locator('.drive-alert')).toHaveCount(0);
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await fake(page, { connected: false });
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
  await page.waitForTimeout(500);
  await expect(page.locator('.drive-alert')).toHaveCount(0);
});

test('a backup older than 2 days, or a failed one, is warned about too', async ({ page }) => {
  await fake(page, { connected: true, needs_reconnect: false, last: { at: '2026-01-01T00:05:00', status: 'ok' } });
  await page.goto('/#/');
  await expect(page.locator('.drive-alert')).toContainText('more than 2 days');
  await expect(page.locator('.drive-alert').getByRole('link', { name: 'Open Database settings' })).toBeVisible();
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await fake(page, { connected: true, needs_reconnect: false, last: { at: '2026-12-13T00:05:00', status: 'failed', error: 'Drive is full' } });
  await page.reload();
  await expect(page.locator('.drive-alert')).toContainText('failed: Drive is full');
});
