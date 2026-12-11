import { test, expect } from '@playwright/test';

// Mobile phone shop: the IMEI box on Make Purchase (IMEI 1 + IMEI 2, a wrong IMEI is stopped), and a POS scan of IMEI 2.
const endpoint = 'http://localhost:8787';
let token, phone, supplier;
async function call(request, action, payload = {}, t = token) {
  const r = await (await request.post(endpoint, { data: { action, payload, token: t } })).json();
  expect(r.ok, r.error).toBe(true);
  return r.data;
}
const luhn = (s14) => { let t = 0; for (let i = 0; i < 14; i++) { let d = +s14[i]; if (i % 2) { d *= 2; if (d > 9) d -= 9; } t += d; } return s14 + ((10 - t % 10) % 10); };
const R = String(Date.now()).slice(-7);
const A = luhn('358' + R + '0011'), B = luhn('358' + R + '0029');
const TAG = 'PH' + Date.now().toString(36).toUpperCase();
test.beforeAll(async ({ request }) => {
  token = (await call(request, 'login', { username: 'admin', password: 'admin-pass-123' })).token;
  await call(request, 'settings.save', { values: { imei_on: true } });
  phone = await call(request, 'product.save', { name: `${TAG} Phone 8/128`, unit: 'pcs', has_warranty: true, warranty_type: 'serial', warranty_days: 365, imei: true });
  supplier = await call(request, 'supplier.save', { name: `${TAG} Supplier` });
});
test.afterAll(async ({ request }) => { await call(request, 'settings.save', { values: { imei_on: false } }); });
const as = (page, t) => page.addInitScript(({ endpoint, t }) => { localStorage.setItem('erp_api_config', JSON.stringify({ scriptUrl: endpoint })); localStorage.setItem('erp_token', t); }, { endpoint, t });

test('Make Purchase: IMEI 1 + IMEI 2 per phone, a wrong IMEI is stopped; POS finds the phone by IMEI 2', async ({ page, request }) => {
  await as(page, token);
  await page.goto('/#/purchase-new');
  await page.selectOption('select[aria-label=Supplier]', supplier.id);
  const search = page.locator('.psearch input').first();
  await search.fill(`${TAG} Phone`);
  await page.waitForTimeout(400);
  await search.press('Enter');
  const box = page.locator('.imei-box');
  await expect(box).toBeVisible();
  // a typing mistake in the last digit
  const wrong = A.slice(0, 14) + ((+A[14] + 1) % 10);
  await box.locator('input[aria-label^="IMEI 1 of the next"]').fill(wrong);
  await expect(box.getByText(/Not a valid IMEI/)).toBeVisible();
  await box.locator('input[aria-label^="IMEI 1 of the next"]').fill(A);
  await box.locator('input[aria-label^="IMEI 1 of the next"]').press('Enter');
  await page.keyboard.type(B);
  await page.keyboard.press('Enter');
  await expect(box.locator('input[aria-label="IMEI 1 of phone 1"]')).toHaveValue(A);
  await expect(box.locator('input[aria-label="IMEI 2 of phone 1"]')).toHaveValue(B);
  await expect(box.getByText('1 phone')).toBeVisible();
  // the same IMEI again is marked
  await box.locator('input[aria-label^="IMEI 1 of the next"]').fill(B);
  await expect(box.getByText('Already entered in this purchase')).toBeVisible();
  await box.locator('input[aria-label^="IMEI 1 of the next"]').fill('');
  const row = page.locator('tbody.pur-line', { hasText: `${TAG} Phone` }).locator('tr').first();
  await row.locator('input[aria-label^="Unit cost"]').fill('15000');
  await row.locator('input[aria-label^="Retail"]').fill('18000');
  await page.getByRole('button', { name: 'Save purchase', exact: true }).click();
  await expect(page.getByText(/Purchase saved/)).toBeVisible();
  const found = await call(request, 'serials.find', { serial: B });
  expect(found.serial).toBe(A);
  expect(found.imei2).toBe(B);
  // POS: scanning IMEI 2 puts the phone in the cart
  await page.goto('/#/pos');
  const ps = page.locator('.pos-product-search input').first();
  await ps.fill(B);
  await ps.press('Enter');
  await expect(page.getByText(`IMEI: ${A}`)).toBeVisible();
});
