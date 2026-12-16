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

test('Edit a supplier payment: note freely; supplier / amount / account / date need the admin password and move balances', async ({ page, request }) => {
  token = (await call(request, 'login', { username: 'admin', password: 'admin-pass-123' }, null)).token;
  const cash = (await call(request, 'bootstrap')).accounts[0];
  const bank = await call(request, 'account.save', { name: `SPE Bank ${T}`, type: 'bank' });
  const a = await call(request, 'supplier.save', { name: `SPE A ${T}`, opening_balance: 1000 });
  const b = await call(request, 'supplier.save', { name: `SPE B ${T}`, opening_balance: 1000 });
  const bal = async (id) => (await call(request, 'suppliers.list')).find((x) => x.id === id).balance;
  const accBal = async (id) => (await call(request, 'accounts.list')).find((x) => x.id === id).balance;
  const cash0 = await accBal(cash.id), bank0 = await accBal(bank.id);
  const p = await call(request, 'supplier.payment', { supplier_id: a.id, amount: 400, account_id: cash.id, note: 'first' });
  expect(await bal(a.id)).toBe(600);

  await call(request, 'supplier.payment_edit', { id: p.entry.id, note: 'fixed note' });
  let row = (await call(request, 'supplier.payments')).find((r) => r.id === p.entry.id);
  expect([row.note, row.amount, row.ref_no]).toEqual(['fixed note', 400, p.receipt_no]);

  const noPw = await (await request.post(endpoint, { data: { action: 'supplier.payment_edit', payload: { id: p.entry.id, amount: 300 }, token } })).json();
  expect(noPw.ok).toBe(false);

  await call(request, 'supplier.payment_edit', { id: p.entry.id, supplier_id: b.id, amount: 300, account_id: bank.id, note: 'fixed note', password: 'admin-pass-123' });
  row = (await call(request, 'supplier.payments')).find((r) => r.id === p.entry.id);
  expect([row.supplier_id, row.amount, row.account_id, row.ref_no]).toEqual([b.id, 300, bank.id, p.receipt_no]);
  expect(await bal(a.id)).toBe(1000);
  expect(await bal(b.id)).toBe(700);
  expect(await accBal(cash.id)).toBe(cash0);
  expect(await accBal(bank.id)).toBe(Math.round((bank0 - 300) * 100) / 100);

  await call(request, 'reverse', { type: 'spay', id: p.entry.id, password: 'admin-pass-123', reason: 'test' });
  const after = await (await request.post(endpoint, { data: { action: 'supplier.payment_edit', payload: { id: p.entry.id, note: 'x' }, token } })).json();
  expect(after.error).toContain('cancelled payment cannot be edited');
  expect(await bal(b.id)).toBe(1000);
  expect(await accBal(bank.id)).toBe(bank0);

  // UI: Edit opens the dialog; a note-only change needs no password
  const q = await call(request, 'supplier.payment', { supplier_id: a.id, amount: 50, account_id: cash.id });
  await page.addInitScript(({ endpoint, token }) => { localStorage.setItem('erp_api_config', JSON.stringify({ scriptUrl: endpoint })); localStorage.setItem('erp_token', token); }, { endpoint, token });
  await page.goto('/payment');
  await page.getByRole('tab', { name: 'Payments', exact: true }).click();
  await page.getByPlaceholder('Search this table').fill(q.receipt_no);
  await page.locator('tbody tr', { hasText: q.receipt_no }).getByRole('button', { name: 'Edit' }).click();
  const dlg = page.getByRole('dialog', { name: `Edit payment ${q.receipt_no}` });
  await dlg.getByLabel('Note').fill(`ui note ${T}`);
  await expect(dlg.locator('input[type=password]')).toHaveCount(0);
  await dlg.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.locator('tbody tr', { hasText: q.receipt_no })).toContainText(`ui note ${T}`);
});
