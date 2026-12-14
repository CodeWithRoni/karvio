import { test, expect } from './fixtures/print.js';
const endpoint = 'http://localhost:8787'; let admin;
async function call(request, action, payload = {}, token = admin) { const r = await request.post(endpoint, { data: { action, payload, token } }), b = await r.json(); expect(b.ok, b.error).toBe(true); return b.data; }
const as = (page, token) => page.addInitScript(({ endpoint, token }) => { localStorage.setItem('erp_api_config', JSON.stringify({ scriptUrl: endpoint })); localStorage.setItem('erp_token', token); }, { endpoint, token });
test.beforeAll(async ({ request }) => { admin = (await call(request, 'login', { username: 'admin', password: 'admin-pass-123' }, '')).token; });

test('the Administrator sets, lowers and removes a credit limit in the customer popup', async ({ page, request }) => {
  const c = await call(request, 'customer.save', { name: 'Credit popup ' + Date.now(), opening_balance: 1000 });
  await as(page, admin);
  await page.goto('/#/customers/' + c.id);
  const box = page.locator('.credit-box');
  await expect(box).toContainText('No limit · due now Tk 1,000');
  await box.getByLabel('Credit limit').fill('3000');
  await box.getByRole('button', { name: 'Save limit' }).click();
  await expect(box).toContainText('Due now Tk 1,000 of Tk 3,000 · Tk 2,000 left');
  await expect(box).toContainText('Set by');
  await box.getByLabel('Credit limit').fill('500');
  await box.getByRole('button', { name: 'Save limit' }).click();
  await expect(page.locator('.toast-warn')).toContainText('above the new limit');
  await expect(box).toContainText('Tk 500 over');
  await box.getByRole('checkbox', { name: 'No limit' }).check();
  await box.getByRole('button', { name: 'Save limit' }).click();
  await expect(box).toContainText('No limit · due now Tk 1,000');
});

async function posSale(page, c, p) {
  await page.goto('/#/pos');
  await page.getByRole('textbox', { name: 'Customer', exact: true }).fill(c.name); await page.keyboard.press('Enter');
  await page.getByRole('combobox', { name: 'Search product' }).fill(p.name); await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Complete', exact: true }).click();
}

test('a manager cannot sell above the limit; the Administrator may go on after the warning', async ({ page, request, browser }) => {
  const stamp = Date.now();
  const c = await call(request, 'customer.save', { name: 'Credit POS ' + stamp, opening_balance: 900 });
  const p = await call(request, 'product.save', { name: 'Credit service ' + stamp, service: true, sale_price: 300 });
  await call(request, 'customer.credit_limit', { id: c.id, limit: 1000 });
  await call(request, 'user.save', { name: 'Credit manager', username: 'credit-mgr-' + stamp, role: 'manager', password: 'credit-manager-123' });
  const mgr = (await call(request, 'login', { username: 'credit-mgr-' + stamp, password: 'credit-manager-123' }, '')).token;
  await as(page, mgr);
  await posSale(page, c, p);
  const dlg = page.getByRole('dialog', { name: 'Credit limit reached' });
  await expect(dlg).toContainText('would owe Tk 1,200, above the credit limit of Tk 1,000 (Tk 200 over)');
  await expect(dlg).toContainText('ask the Administrator to raise the limit');
  await expect(dlg.getByRole('button', { name: 'Sell on credit anyway' })).toHaveCount(0);
  await dlg.getByRole('button', { name: 'Change payment' }).click();
  await expect(dlg).toHaveCount(0);
  expect((await call(request, 'customers.list')).find((x) => x.id === c.id).balance).toBe(900);

  const ctx = await browser.newContext(); const ap = await ctx.newPage(); await as(ap, admin);
  await posSale(ap, c, p);
  const adlg = ap.getByRole('dialog', { name: 'Credit limit reached' });
  await expect(adlg).toContainText('You are an Administrator');
  await adlg.getByRole('button', { name: 'Sell on credit anyway' }).click();
  await expect(adlg).toHaveCount(0);
  await expect.poll(async () => (await call(request, 'customers.list')).find((x) => x.id === c.id).balance).toBe(1200);
  await ctx.close();
});
