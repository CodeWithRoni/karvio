// Users & roles: an unused user can be deleted with the admin password; a user with records cannot.
import { test, expect } from './fixtures/print.js';
const endpoint = 'http://localhost:8787'; let admin;
async function call(request, action, payload = {}, token = admin) { const r = await request.post(endpoint, { data: { action, payload, token } }), b = await r.json(); expect(b.ok, b.error).toBe(true); return b.data; }
test.beforeAll(async ({ request }) => { admin = (await call(request, 'login', { username: 'admin', password: 'admin-pass-123' }, '')).token; });

test('delete an unused user; a user with records is kept', async ({ page, request }) => {
  const stamp = Date.now();
  const idle = await call(request, 'user.save', { name: `Idle ${stamp}`, username: `idle${stamp}`, password: 'idle-password-123', role: 'sales', active: true });
  const busy = await call(request, 'user.save', { name: `Busy ${stamp}`, username: `busy${stamp}`, password: 'busy-password-123', role: 'sales', active: true });
  const tok = (await call(request, 'login', { username: `busy${stamp}`, password: 'busy-password-123' }, '')).token;
  const cash = (await call(request, 'bootstrap')).accounts[0].id;
  const svc = await call(request, 'product.save', { name: `Svc ${stamp}`, service: true, sale_price: 100 });
  await call(request, 'sale.create', { items: [{ product_id: svc.id, qty: 1, price: 100 }], payments: [{ account_id: cash, amount: 100 }] }, tok);
  await page.addInitScript(({ endpoint, token }) => { localStorage.setItem('erp_api_config', JSON.stringify({ scriptUrl: endpoint })); localStorage.setItem('erp_token', token); }, { endpoint, token: admin });
  await page.goto('/users');
  await page.getByPlaceholder('Search this table').fill(String(stamp)); // many users from other tests: find ours
  await page.getByRole('button', { name: `Delete Busy ${stamp}` }).click();
  const blocked = page.getByRole('dialog', { name: `Busy ${stamp} cannot be deleted` });
  await expect(blocked).toContainText('sale');
  await blocked.getByText('Close', { exact: true }).click();
  await page.getByRole('button', { name: `Delete Idle ${stamp}` }).click();
  const dlg = page.getByRole('dialog', { name: `Delete Idle ${stamp}?` });
  await expect(dlg).toContainText('no activity');
  await dlg.getByLabel('Your password').fill('admin-pass-123');
  await dlg.getByRole('button', { name: 'Delete user' }).click();
  await expect(dlg).toHaveCount(0);
  await page.getByPlaceholder('Search this table').fill(String(stamp));
  await expect(page.locator('.dt tbody')).not.toContainText(`Idle ${stamp}`);
  await expect(page.locator('.dt tbody')).toContainText(`Busy ${stamp}`);
  expect(idle.id).toBeTruthy();
});
