// Sales list status says when an invoice was returned (red) or exchanged (yellow); a sales return opens as an A4
// slip with Excel / PDF / Print A4; cancelling the return makes the invoice plain "active" again and the return
// leaves the (Active) Sales return list.
import { test, expect } from '@playwright/test';
const endpoint = 'http://localhost:8787';
let token, sale, part, exch, ret;
const T = Date.now().toString(36).slice(-5).toUpperCase();
async function call(request, action, payload = {}, tk = token) { const b = await (await request.post(endpoint, { data: { action, payload, token: tk } })).json(); expect(b.ok, `${action}: ${b.error}`).toBe(true); return b.data; }
const signIn = (page) => page.addInitScript(({ endpoint, token }) => { localStorage.setItem('erp_api_config', JSON.stringify({ scriptUrl: endpoint })); localStorage.setItem('erp_token', token); }, { endpoint, token });

test.beforeAll(async ({ request }) => {
  token = (await call(request, 'login', { username: 'admin', password: 'admin-pass-123' }, null)).token;
  const cash = (await call(request, 'bootstrap')).accounts[0];
  const a = await call(request, 'product.save', { name: `RS CABLE A ${T}`, sku: `RSA${T}` });
  const b = await call(request, 'product.save', { name: `RS CABLE B ${T}`, sku: `RSB${T}` });
  const sup = await call(request, 'supplier.save', { name: `RS Supplier ${T}` });
  await call(request, 'purchase.create', { supplier_id: sup.id, items: [{ product_id: a.id, qty: 6, cost: 1, sale_price: 3 }, { product_id: b.id, qty: 6, cost: 1, sale_price: 3 }], payments: [{ account_id: cash.id, amount: 12 }] });
  const cust = await call(request, 'customer.save', { name: `RS Rahul ${T}`, phones: ['01811000777'] });
  const sell = (items) => call(request, 'sale.create', { customer_id: cust.id, items, payments: [{ account_id: cash.id, amount: items.reduce((t, i) => t + i.qty * i.price, 0) }] });
  sale = await sell([{ product_id: a.id, qty: 1, price: 3 }]);
  part = await sell([{ product_id: a.id, qty: 1, price: 3 }, { product_id: b.id, qty: 1, price: 3 }]);
  exch = await sell([{ product_id: a.id, qty: 1, price: 3 }]);
  ret = (await call(request, 'sreturn.create', { sale_id: sale.sale.id, items: [{ sale_item_id: sale.items[0].id, qty: 1 }], refund: { mode: 'cash', account_id: cash.id, amount: 3 } })).return;
  await call(request, 'sreturn.create', { sale_id: part.sale.id, items: [{ sale_item_id: part.items[0].id, qty: 1 }], refund: { mode: 'cash', account_id: cash.id, amount: 3 } });
  await call(request, 'sale.exchange', { sale_id: exch.sale.id, items: [{ sale_item_id: exch.items[0].id, qty: 1 }], replacement: [{ product_id: b.id, qty: 1, price: 3 }], payments: [] });
});

test('returned / exchange status, return slip, cancel brings the invoice back', async ({ page, request }) => {
  await signIn(page);
  const row = (no) => page.locator('tr', { hasText: no });
  await page.goto('/sales');
  await page.getByPlaceholder('Search this table').fill(T);
  await expect(row(sale.sale.invoice_no).locator('.badge')).toHaveText('returned');
  await expect(row(part.sale.invoice_no).locator('.badge')).toHaveText('part returned');
  await expect(row(exch.sale.invoice_no).locator('.badge')).toHaveText('exchange');
  await expect(row(sale.sale.invoice_no).locator('.badge')).toHaveClass(/badge-bad/);
  await expect(row(exch.sale.invoice_no).locator('.badge')).toHaveClass(/badge-warn/);

  await page.goto('/sales-returns');
  await page.getByPlaceholder('Search this table').fill(T);
  await row(ret.return_no).locator('td').nth(2).click();
  const frame = page.frameLocator('iframe.doc-frame');
  await expect(frame.locator('body')).toContainText(ret.return_no);
  await expect(frame.locator('body')).toContainText(sale.sale.invoice_no);
  const [xls] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Excel', exact: true }).last().click()]);
  expect(xls.suggestedFilename()).toBe(`${ret.return_no}.xlsx`);
  const [pdf] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'PDF', exact: true }).last().click()]);
  expect(pdf.suggestedFilename()).toBe(`${ret.return_no}.pdf`);
  await expect(page.getByRole('button', { name: 'Print A4' })).toBeEnabled();
  await page.getByRole('button', { name: 'Close', exact: true }).last().click();

  await row(ret.return_no).getByRole('button', { name: 'Cancel' }).click();
  await page.getByPlaceholder('e.g. wrong item entered').fill('entered by mistake');
  await page.locator('input[type=password]').fill('admin-pass-123');
  await page.getByRole('button', { name: `Cancel return ${ret.return_no}` }).click();
  await expect(row(ret.return_no)).toHaveCount(0); // Active list: the cancelled return is gone
  await page.getByLabel('Return status').selectOption({ label: 'Cancelled' });
  await expect(row(ret.return_no)).toHaveCount(1);

  await page.goto('/sales');
  await page.getByPlaceholder('Search this table').fill(T);
  await expect(row(sale.sale.invoice_no).locator('.badge')).toHaveText('active');
  const list = await call(request, 'sales.list', { q: T });
  expect(list.find((s) => s.id === sale.sale.id).return_state).toBeUndefined();
});
