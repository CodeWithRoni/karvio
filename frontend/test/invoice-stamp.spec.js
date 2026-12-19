// Settings → Invoice: company stamp / seal. Saved as a picture with a print size (20–45 mm, 30 by default); it prints
// above "Authorised Signature And Company Stamp" on Business (and Modern) invoices.
import { test, expect } from '@playwright/test';
const endpoint = 'http://localhost:8787';
let token, before;
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
async function raw(request, action, payload = {}, tk = token) { return (await request.post(endpoint, { data: { action, payload, token: tk } })).json(); }
async function call(request, action, payload = {}, tk = token) { const b = await raw(request, action, payload, tk); expect(b.ok, `${action}: ${b.error}`).toBe(true); return b.data; }

test.beforeAll(async ({ request }) => {
  token = (await call(request, 'login', { username: 'admin', password: 'admin-pass-123' }, null)).token;
  const s = await call(request, 'settings.get');
  before = { invoice_stamp: s.invoice_stamp || '', invoice_stamp_mm: s.invoice_stamp_mm || '', invoice_template: s.invoice_template || '' };
});
test.afterAll(async ({ request }) => { await call(request, 'settings.save', { values: before }); });

test('stamp is checked, saved and printed above the signature', async ({ page, request }) => {
  expect((await raw(request, 'settings.save', { values: { invoice_stamp: 'data:text/html;base64,PGI+' } })).error).toContain('PNG, JPEG or WebP');
  expect((await raw(request, 'settings.save', { values: { invoice_stamp_mm: '80' } })).error).toContain('between 20 and 45 mm');
  await call(request, 'settings.save', { values: { invoice_stamp: PNG, invoice_stamp_mm: '35', invoice_template: 'business' } });

  await page.addInitScript(({ endpoint, token }) => { localStorage.setItem('erp_api_config', JSON.stringify({ scriptUrl: endpoint })); localStorage.setItem('erp_token', token); }, { endpoint, token });
  await page.goto('/settings?tab=invoice');
  const pick = page.locator('.stamp-pick');
  await expect(pick.getByAltText('Company stamp')).toBeVisible();
  await expect(pick.getByLabel('Stamp size')).toHaveValue('35');
  await expect(pick).toContainText('Prints 35 × 35 mm');

  const cash = (await call(request, 'bootstrap')).accounts[0];
  const svc = await call(request, 'product.save', { name: `Stamp test service ${Date.now()}`, service: true, sale_price: 3 });
  const sale = (await call(request, 'sale.create', { items: [{ product_id: svc.id, qty: 1, price: 3 }], payments: [{ account_id: cash.id, amount: 3 }] })).sale;
  const html = await page.evaluate(async (id) => {
    const { api } = await import('/src/lib/api.js'); const m = await import('/src/lib/salesDocs.js');
    return m.saleDocHtml(await api('sale.detail', { id }), 'a4');
  }, sale.id);
  expect(html).toMatch(/<div class="bsignw"><img class="bstamp" src="data:image\/png;base64,[^"]+" alt="" style="width:35mm;height:35mm"><div class="bsign">Authorised Signature And Company Stamp<\/div>/);

  await call(request, 'settings.save', { values: { invoice_stamp: '' } });
  const plain = await page.evaluate(async (id) => {
    const { api } = await import('/src/lib/api.js'); const { useStore } = await import('/src/lib/store.js'); const m = await import('/src/lib/salesDocs.js');
    useStore.setState({ settings: { ...useStore.getState().settings, invoice_stamp: '' } });
    return m.saleDocHtml(await api('sale.detail', { id }), 'a4');
  }, sale.id);
  expect(plain).not.toContain('class="bstamp"');
});
