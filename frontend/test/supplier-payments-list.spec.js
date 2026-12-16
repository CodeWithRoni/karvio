// Payment → Payments: a list of payments made to suppliers (not the supplier list). Cancelled payments show in red
// and are left out of the total; Cancel on a row cancels the payment; a row opens that supplier's ledger.
import { test, expect } from '@playwright/test';
const endpoint = 'http://localhost:8787';
let token;
const T = Date.now().toString(36).slice(-5).toUpperCase();
async function call(request, action, payload = {}, tk = token) { const b = await (await request.post(endpoint, { data: { action, payload, token: tk } })).json(); expect(b.ok, `${action}: ${b.error}`).toBe(true); return b.data; }

test('Payments tab lists supplier payments with status', async ({ page, request }) => {
  token = (await call(request, 'login', { username: 'admin', password: 'admin-pass-123' }, null)).token;
  const cash = (await call(request, 'bootstrap')).accounts[0];
  const a = await call(request, 'supplier.save', { name: `SPL Alpha ${T}`, phones: ['01700000111'] });
  const b = await call(request, 'supplier.save', { name: `SPL Beta ${T}` });
  const idle = await call(request, 'supplier.save', { name: `SPL Idle ${T}` });
  const p1 = await call(request, 'supplier.payment', { supplier_id: a.id, amount: 700, account_id: cash.id, note: `rent ${T}` });
  const p2 = await call(request, 'supplier.payment', { supplier_id: b.id, amount: 300, account_id: cash.id });
  await call(request, 'reverse', { type: 'spay', id: p2.entry.id, password: 'admin-pass-123', reason: 'twice' });

  const list = await call(request, 'supplier.payments');
  const mine = list.filter((r) => r.supplier.endsWith(T));
  expect(mine.map((r) => [r.ref_no, r.amount, r.status])).toEqual([[p2.receipt_no, 300, 'cancelled'], [p1.receipt_no, 700, 'active']]);
  expect(mine.some((r) => r.supplier_id === idle.id)).toBe(false);

  await page.addInitScript(({ endpoint, token }) => { localStorage.setItem('erp_api_config', JSON.stringify({ scriptUrl: endpoint })); localStorage.setItem('erp_token', token); }, { endpoint, token });
  await page.goto('/payment');
  await page.getByRole('tab', { name: 'Payments', exact: true }).click();
  await page.getByPlaceholder('Search this table').fill(T);
  const row = (no) => page.locator('tbody tr', { hasText: no });
  await expect(row(p1.receipt_no).locator('.badge')).toHaveText('active');
  await expect(row(p2.receipt_no).locator('.badge')).toHaveText('cancelled');
  await expect(row(p2.receipt_no).locator('.badge')).toHaveClass(/badge-bad/);
  await expect(page.locator('tfoot')).toContainText('700');
  await expect(page.getByText(`SPL Idle ${T}`)).toHaveCount(0);

  await page.getByLabel('Payment status').selectOption('cancelled');
  await expect(row(p1.receipt_no)).toHaveCount(0);
  await page.getByLabel('Payment status').selectOption('');

  await row(p1.receipt_no).getByRole('button', { name: 'Cancel' }).click();
  await page.getByPlaceholder('e.g. wrong item entered').fill('wrong supplier');
  await page.locator('input[type=password]').fill('admin-pass-123');
  await page.getByRole('button', { name: `Cancel payment ${p1.receipt_no}` }).click();
  await expect(row(p1.receipt_no).locator('.badge')).toHaveText('cancelled');

  await row(p1.receipt_no).locator('td').nth(3).click();
  await expect(page).toHaveURL(new RegExp(`/payment/${a.id}`));
});
