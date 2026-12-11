import { test, expect } from '@playwright/test';

// Product form: "Or custom days" takes a number or the word Lifetime (no separate tick), and the period list shows
// the names from Product setup → Warranty periods (a Lifetime period keeps its own name).
const endpoint = 'http://localhost:8787';
let token;
async function call(request, action, payload = {}, t = token) {
  const r = await (await request.post(endpoint, { data: { action, payload, token: t } })).json();
  expect(r.ok, r.error).toBe(true);
  return r.data;
}
const TAG = 'LT' + Date.now().toString(36).toUpperCase();
test.beforeAll(async ({ request }) => { token = (await call(request, 'login', { username: 'admin', password: 'admin-pass-123' })).token; });
const as = (page, t) => page.addInitScript(({ endpoint, t }) => { localStorage.setItem('erp_api_config', JSON.stringify({ scriptUrl: endpoint })); localStorage.setItem('erp_token', t); }, { endpoint, t });

test('custom warranty days: type Lifetime; the list shows the period names', async ({ page, request }) => {
  const made = await call(request, 'product.save', { name: `${TAG} Router`, unit: 'pcs', has_warranty: true, warranty_type: 'invoice', warranty_days: 30 });
  const periods = (await call(request, 'bootstrap')).warrantyPeriods;
  await as(page, token);
  await page.goto('/#/products');
  await page.locator('main input[placeholder*="earch"]').first().fill(TAG);
  await page.locator('.dt tbody tr', { hasText: `${TAG} Router` }).first().click();
  const dlg = page.getByRole('dialog');
  await expect(dlg.getByText('Lifetime', { exact: true }).locator('xpath=ancestor::label[contains(@class,"check")]')).toHaveCount(0);
  const life = periods.find((w) => Number(w.days) >= 36500);
  if (life) await expect(dlg.locator('select option', { hasText: life.label })).toHaveCount(1);
  const box = dlg.getByLabel('Or custom days');
  await box.fill('abc');
  await expect(dlg.getByText('Write a number of days, or Lifetime')).toBeVisible();
  await box.fill('lifetime');
  await expect(dlg.getByText('Write a number of days, or Lifetime')).toHaveCount(0);
  await dlg.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText('Product updated')).toBeVisible();
  const saved = (await call(request, 'products.list')).find((p) => p.id === made.id);
  expect(Number(saved.warranty_days)).toBe(36500);
});
