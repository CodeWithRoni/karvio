// A read that gets no reply does not leave "Loading…" for ever: it is tried again, then the POS serial picker says
// it could not load and offers Retry, which loads the serials once the connection is back.
import { test, expect } from './fixtures/print.js';
const endpoint = 'http://localhost:8787'; let admin;
async function call(request, action, payload = {}, token = admin) { const r = await request.post(endpoint, { data: { action, payload, token } }), b = await r.json(); expect(b.ok, b.error).toBe(true); return b.data; }
test.beforeAll(async ({ request }) => { admin = (await call(request, 'login', { username: 'admin', password: 'admin-pass-123' }, '')).token; });

test('serial picker: no reply → Retry, then the serials load', async ({ page, request }) => {
  const name = `Timeout Router ${Date.now()}`;
  const p = await call(request, 'product.save', { name, unit: 'pcs', sale_price: 2000, has_warranty: true, warranty_type: 'serial', warranty_days: 300 });
  const sup = await call(request, 'supplier.save', { name: `Timeout Supplier ${Date.now()}` });
  await call(request, 'purchase.create', { supplier_id: sup.id, items: [{ product_id: p.id, qty: 2, cost: 1500, serials: `TO-${p.id.slice(0, 5)}-1,TO-${p.id.slice(0, 5)}-2` }], payments: [] });
  await page.addInitScript(({ endpoint, token }) => {
    localStorage.setItem('erp_api_config', JSON.stringify({ scriptUrl: endpoint })); localStorage.setItem('erp_token', token);
    window.__karvioReadMs = 1200; // short, so the test does not wait 25 seconds
  }, { endpoint, token: admin });
  let hang = true, asked = 0;
  await page.route(endpoint, async (route) => {
    const body = route.request().postData() || '';
    if (hang && body.includes('"serials.list"')) { asked++; return; } // never answered: a lost reply
    return route.continue();
  });
  await page.goto('/pos');
  const search = page.getByRole('combobox', { name: 'Search product' });
  await search.fill(name); await search.press('Enter');
  const modal = page.locator('.modal');
  await expect(modal.locator('.serial-failed')).toContainText('did not answer in time', { timeout: 10000 });
  expect(asked).toBeGreaterThanOrEqual(2); // tried again before giving up
  hang = false;
  await modal.getByRole('button', { name: 'Retry' }).click();
  await expect(modal).toContainText(`TO-${p.id.slice(0, 5)}-1`);
});
