import { test, expect } from '@playwright/test';

// Reports hub → Online orders and Courier report: cards, tabs and the advanced filters work on real orders.
const endpoint = 'http://localhost:8787';
let token;
async function call(request, action, payload = {}) {
  const r = await (await request.post(endpoint, { data: { action, payload, token } })).json();
  expect(r.ok, r.error).toBe(true);
  return r.data;
}
const TAG = 'ORPT' + Date.now().toString(36).toUpperCase();
test.beforeAll(async ({ request }) => {
  token = (await call(request, 'login', { username: 'admin', password: 'admin-pass-123' })).token;
  const cash = (await call(request, 'bootstrap')).accounts[0].id;
  const p = await call(request, 'product.save', { name: `${TAG} mouse`, sale_price: 500 });
  await call(request, 'purchase.create', { items: [{ product_id: p.id, qty: 10, cost: 300 }], payments: [{ account_id: cash, amount: 3000 }] });
  const order = (phone, extra = {}) => call(request, 'order.save', { source: 'Instagram', customer: { name: `${TAG} buyer`, phone, address: `House 2, ${TAG}town`, area: `${TAG}town` }, items: [{ product_id: p.id, qty: 1, price: 500 }], ...extra });
  const a = await order('01712000101'); await call(request, 'order.confirm', { id: a.id });
  await call(request, 'order.ship', { id: a.id, courier: 'redx', tracking: `${TAG}-RX`, charge: 70 });
  await call(request, 'order.deliver', { id: a.id });
  await call(request, 'order.settle', { id: a.id, account_id: cash, charge: 70 });
  const b = await order('01712000102'); await call(request, 'order.confirm', { id: b.id });
  await call(request, 'order.ship', { id: b.id, courier: 'pathao', tracking: `${TAG}-PT`, charge: 90 });
});
test.beforeEach(async ({ page }) => {
  await page.addInitScript(({ endpoint, token }) => { localStorage.setItem('erp_api_config', JSON.stringify({ scriptUrl: endpoint })); localStorage.setItem('erp_token', token); }, { endpoint, token });
});

test('online orders report: filters by area, cards and tabs', async ({ page }) => {
  await page.goto('/#/reports?type=online_orders');
  await page.getByPlaceholder('e.g. Mirpur, Chattogram').fill(`${TAG}town`);
  await expect(page.locator('.or-kpis .card').first()).toContainText('2');
  await expect(page.locator('.or-adv')).toContainText('1 filter on');
  const table = page.locator('.dt').last();
  await expect(table.locator('tbody tr')).toHaveCount(2);
  await expect(table).toContainText('Settled');
  await expect(table).toContainText('Shipped');
  await page.locator('.or-chip', { hasText: 'Settled' }).click();
  await expect(table.locator('tbody tr')).toHaveCount(1);
  await page.getByRole('tab', { name: 'By product' }).click();
  await expect(page.locator('.dt').last()).toContainText(`${TAG} mouse`);
  await page.getByRole('button', { name: 'Clear all' }).click();
  await expect(page.locator('.or-adv')).toContainText('No filters');
});

test('courier report: comparison, COD with the courier and the courier filter', async ({ page }) => {
  await page.goto('/#/reports?type=courier');
  await page.getByPlaceholder('Tracking, OO-, MC-, name or phone').fill(TAG);
  const table = page.locator('.dt').last();
  await expect(table.locator('tbody tr')).toHaveCount(2);
  await expect(page.locator('.or-cmp')).toContainText('RedX');
  await expect(page.locator('.or-cmp')).toContainText('Pathao');
  await expect(page.locator('.or-kpis')).toContainText('Still with courier');
  await page.locator('.or-chip', { hasText: 'Pathao' }).click();
  await expect(table.locator('tbody tr')).toHaveCount(1);
  await expect(table).toContainText('In transit');
  await page.getByRole('tab', { name: 'COD settlement' }).click();
  await expect(page.locator('.dt').last()).toContainText('No parcels here'); // Pathao has not paid yet
  await page.locator('.or-chip', { hasText: 'Pathao' }).click();
  await page.locator('.or-chip', { hasText: 'RedX' }).click();
  await expect(page.locator('.dt').last()).toContainText(`${TAG}-RX`);
  await expect(page.locator('.dt').last()).toContainText('430'); // 500 COD − 70 charge
  await page.getByRole('button', { name: 'Clear all' }).click();
});
