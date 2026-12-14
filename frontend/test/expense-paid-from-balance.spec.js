// Daily expenses: the live balance follows the account chosen in "Paid from" and says what is left after the expense.
import { test, expect } from './fixtures/print.js';
const endpoint = 'http://localhost:8787'; let admin;
async function call(request, action, payload = {}, token = admin) { const r = await request.post(endpoint, { data: { action, payload, token } }), b = await r.json(); expect(b.ok, b.error).toBe(true); return b.data; }
test.beforeAll(async ({ request }) => { admin = (await call(request, 'login', { username: 'admin', password: 'admin-pass-123' }, '')).token; });

test('live balance follows the "Paid from" account', async ({ page, request }) => {
  const name = `Bank ${Date.now()}`;
  const acc = await call(request, 'account.save', { name, type: 'bank', opening_balance: 5000 });
  await page.addInitScript(({ endpoint, token }) => { localStorage.setItem('erp_api_config', JSON.stringify({ scriptUrl: endpoint })); localStorage.setItem('erp_token', token); }, { endpoint, token: admin });
  await page.goto('/#/expenses');
  const box = page.locator('.exp-paid-from');
  await expect(box).toContainText('live balance');
  await page.getByLabel('Paid from').selectOption(acc.id || { label: name });
  await expect(box).toContainText(`${name} — live balance`);
  await expect(box).toContainText('5,000');
  await page.getByLabel('Amount').fill('1200');
  await expect(box).toContainText(/After this expense: \D*3,800/);
  await page.getByLabel('Amount').fill('6000');
  await expect(box.locator('.exp-after-neg')).toContainText('1,000 short');
});
