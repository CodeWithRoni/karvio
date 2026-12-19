// Collection → Collections: the collections taken from customers (not the customer list). Cancelled ones in red and
// out of the total; Edit fixes one in place (customer / amount / account / date need the admin password).
import { test, expect } from '@playwright/test';
const endpoint = 'http://localhost:8787';
let token;
const T = Date.now().toString(36).slice(-5).toUpperCase();
async function call(request, action, payload = {}, tk = token) { const b = await (await request.post(endpoint, { data: { action, payload, token: tk } })).json(); expect(b.ok, `${action}: ${b.error}`).toBe(true); return b.data; }
async function raw(request, action, payload = {}) { return (await request.post(endpoint, { data: { action, payload, token } })).json(); }

test('Collections tab: list, status, edit and cancel', async ({ page, request }) => {
  token = (await call(request, 'login', { username: 'admin', password: 'admin-pass-123' }, null)).token;
  const cash = (await call(request, 'bootstrap')).accounts[0];
  const bank = await call(request, 'account.save', { name: `CCL Bank ${T}`, type: 'bank' });
  const a = await call(request, 'customer.save', { name: `CCL Alpha ${T}`, phones: ['01700000222'], opening_balance: 1000 });
  const b = await call(request, 'customer.save', { name: `CCL Beta ${T}`, opening_balance: 1000 });
  const idle = await call(request, 'customer.save', { name: `CCL Idle ${T}` });
  const due = async (id) => (await call(request, 'customers.list')).find((x) => x.id === id).balance;
  const accBal = async (id) => (await call(request, 'accounts.list')).find((x) => x.id === id).balance;
  const bank0 = await accBal(bank.id), cash0 = await accBal(cash.id);

  const p1 = await call(request, 'customer.payment', { customer_id: a.id, amount: 400, account_id: cash.id, note: 'part' });
  const p2 = await call(request, 'customer.payment', { customer_id: b.id, amount: 200, account_id: cash.id });
  await call(request, 'reverse', { type: 'cpay', id: p2.entry.id, password: 'admin-pass-123', reason: 'twice' });
  const mine = (await call(request, 'customer.payments')).filter((r) => r.customer.endsWith(T));
  expect(mine.map((r) => [r.ref_no, r.amount, r.status])).toEqual([[p2.receipt_no, 200, 'cancelled'], [p1.receipt_no, 400, 'active']]);
  expect(mine.some((r) => r.customer_id === idle.id)).toBe(false);
  expect(await due(a.id)).toBe(600);

  // Edit: note alone needs no password; moving money does
  await call(request, 'customer.payment_edit', { id: p1.entry.id, note: 'fixed' });
  expect((await raw(request, 'customer.payment_edit', { id: p1.entry.id, amount: 300 })).ok).toBe(false);
  await call(request, 'customer.payment_edit', { id: p1.entry.id, customer_id: b.id, amount: 300, account_id: bank.id, note: 'fixed', password: 'admin-pass-123' });
  const row = (await call(request, 'customer.payments')).find((r) => r.id === p1.entry.id);
  expect([row.customer_id, row.amount, row.account_id, row.ref_no, row.note]).toEqual([b.id, 300, bank.id, p1.receipt_no, 'fixed']);
  expect(await due(a.id)).toBe(1000);
  expect(await due(b.id)).toBe(700);
  expect(await accBal(cash.id)).toBe(cash0);
  expect(await accBal(bank.id)).toBe(Math.round((bank0 + 300) * 100) / 100);
  expect((await raw(request, 'customer.payment_edit', { id: p2.entry.id, note: 'x' })).error).toContain('cancelled payment cannot be edited');

  // UI
  await page.addInitScript(({ endpoint, token }) => { localStorage.setItem('erp_api_config', JSON.stringify({ scriptUrl: endpoint })); localStorage.setItem('erp_token', token); }, { endpoint, token });
  await page.goto('/collection');
  await page.getByRole('tab', { name: 'Collections', exact: true }).click();
  await page.getByPlaceholder('Search this table').fill(T);
  const r = (no) => page.locator('tbody tr', { hasText: no });
  await expect(r(p1.receipt_no).locator('.badge')).toHaveText('active');
  await expect(r(p2.receipt_no).locator('.badge')).toHaveClass(/badge-bad/);
  await expect(page.locator('tfoot')).toContainText('300');
  await expect(page.getByText(`CCL Idle ${T}`)).toHaveCount(0);
  await r(p1.receipt_no).getByRole('button', { name: 'Edit' }).click();
  const dlg = page.getByRole('dialog', { name: `Edit collection ${p1.receipt_no}` });
  await dlg.getByLabel('Note').fill(`ui ${T}`);
  await expect(dlg.locator('input[type=password]')).toHaveCount(0);
  await dlg.getByRole('button', { name: 'Save changes' }).click();
  await expect(r(p1.receipt_no)).toContainText(`ui ${T}`);
  await r(p1.receipt_no).getByRole('button', { name: 'Cancel' }).click();
  await page.getByPlaceholder('e.g. wrong item entered').fill('wrong');
  await page.locator('input[type=password]').fill('admin-pass-123');
  await page.getByRole('button', { name: `Cancel collection ${p1.receipt_no}` }).click();
  await expect(r(p1.receipt_no).locator('.badge')).toHaveText('cancelled');
  expect(await due(b.id)).toBe(1000);
});
