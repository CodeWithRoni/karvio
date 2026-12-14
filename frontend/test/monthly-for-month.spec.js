// Monthly expenses paid for last month: the line says so, Pay lists the open months with checkboxes, the expense list
// shows the month each expense is for, Profit counts it in that month and says so, and an advance cannot go above
// what is left of the month's salary.
import { test, expect } from './fixtures/print.js';
const endpoint = 'http://localhost:8787'; let admin;
async function call(request, action, payload = {}, token = admin) { const r = await request.post(endpoint, { data: { action, payload, token } }), b = await r.json(); expect(b.ok, b.error).toBe(true); return b.data; }
test.beforeAll(async ({ request }) => { admin = (await call(request, 'login', { username: 'admin', password: 'admin-pass-123' }, '')).token; });
test.beforeEach(({ page }) => page.addInitScript(({ endpoint, token }) => { localStorage.setItem('erp_api_config', JSON.stringify({ scriptUrl: endpoint })); localStorage.setItem('erp_token', token); }, { endpoint, token: admin }));

const addM = (ym, n) => { const d = new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7) - 1 + n, 1)); return d.toISOString().slice(0, 7); };
const FULL = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const nameOf = (ym) => `${FULL[+ym.slice(5, 7) - 1]} ${ym.slice(0, 4)}`;

test('a "last month" line: pay last month now, counted in last month\'s profit', async ({ page }) => {
  const name = `Godown rent ${Date.now()}`;
  await page.goto('/#/expenses?tab=monthly');
  await page.getByRole('button', { name: /Set up|Edit list/ }).click();
  const dlg = page.getByRole('dialog', { name: 'Monthly expenses' });
  if (await dlg.locator('.mx-edit-row').last().getByLabel('Name').inputValue()) await dlg.getByRole('button', { name: 'Add another' }).click();
  const last = dlg.locator('.mx-edit-row').last();
  await last.getByLabel('Name').fill(name);
  await last.getByLabel('Category').selectOption('Rent');
  await last.getByLabel('Amount').fill('3000');
  await last.getByLabel('Pays for').selectOption('last');
  await last.getByLabel('Pay by day').fill('10');
  await dlg.getByRole('button', { name: 'Save list' }).click();
  await expect(dlg).toHaveCount(0);
  const row = page.locator(`.mx-row[data-line="${name}"]`);
  await expect(row).toContainText('pays for last month');
  const today = await page.evaluate(() => new Date(Date.now() + 6 * 3600e3).toISOString().slice(0, 10));
  const cur = today.slice(0, 7), prev = addM(cur, -1);
  await expect(row.locator('.mx-missed').first()).toContainText(nameOf(prev));
  await expect(row).toContainText(nameOf(cur)); // comes next month
  await row.getByRole('button', { name: 'Pay' }).click();
  const pay = page.getByRole('dialog', { name: `Pay ${name}` });
  await expect(pay.getByLabel(`Pay ${nameOf(prev)}`)).toBeChecked();
  await pay.getByLabel(`Amount for ${nameOf(prev)}`).fill('3200');
  await expect(pay.locator('.mx-pay-total')).toContainText('3,200');
  await pay.getByRole('button', { name: 'Record payment' }).click();
  await expect(pay).toHaveCount(0);
  await expect(row.locator('.mx-missed').first()).toContainText('paid');

  // The expense list: paid today, for last month
  await page.goto('/#/expenses');
  const ex = page.locator('.dt tbody tr', { hasText: name });
  await expect(ex).toContainText(nameOf(prev));
  // Profit, last month: counted there and explained
  await page.goto('/#/profit');
  await page.getByRole('tab', { name: 'Last month' }).click();
  await expect(page.locator('.profit-note[data-note="later"]')).toContainText(nameOf(prev));
  await expect(page.locator('.profit-note[data-note="later"]')).toContainText('3,200');
  // Profit, this month: paid here for last month, counted there; this month's rent is still to come
  await page.getByRole('tab', { name: 'This month' }).click();
  await expect(page.locator('.profit-note[data-note="elsewhere"]')).toContainText(nameOf(prev));
  await expect(page.locator('.profit-note[data-note="pending"]')).toContainText(name);
});

test('"Starts from": a month picker; nothing is due before that month', async ({ page }) => {
  const name = `Branch rent ${Date.now()}`;
  const today = await page.evaluate(() => new Date(Date.now() + 6 * 3600e3).toISOString().slice(0, 10));
  const next = addM(today.slice(0, 7), 1), nextYear = +next.slice(0, 4);
  await page.goto('/#/expenses?tab=monthly');
  await page.getByRole('button', { name: /Set up|Edit list/ }).click();
  const dlg = page.getByRole('dialog', { name: 'Monthly expenses' });
  if (await dlg.locator('.mx-edit-row').last().getByLabel('Name').inputValue()) await dlg.getByRole('button', { name: 'Add another' }).click();
  const last = dlg.locator('.mx-edit-row').last();
  await last.getByLabel('Name').fill(name);
  await last.getByLabel('Category').selectOption('Rent');
  await last.getByLabel('Amount').fill('2000');
  await last.getByLabel('Pays for').selectOption('last');
  await last.getByRole('button', { name: /^Starts from/ }).click();
  const pop = last.getByRole('dialog', { name: 'Starts from' });
  await expect(pop).toBeVisible();
  await page.keyboard.press('Escape'); // closes the picker only
  await expect(pop).toHaveCount(0);
  await expect(dlg).toBeVisible();
  await last.getByRole('button', { name: /^Starts from/ }).click();
  const yearNow = +(await pop.locator('.mpick-head b').textContent());
  if (yearNow < nextYear) await pop.getByRole('button', { name: 'Next year' }).click();
  await pop.getByRole('button', { name: `${FULL[+next.slice(5, 7) - 1]} ${nextYear}` }).click();
  await expect(last.getByRole('button', { name: /^Starts from/ })).toContainText(nameOf(next));
  await dlg.getByRole('button', { name: 'Save list' }).click();
  await expect(dlg).toHaveCount(0);
  const row = page.locator(`.mx-row[data-line="${name}"]`);
  await expect(row).toContainText(`starts ${nameOf(next)}`);
  await expect(row).not.toHaveClass(/due/);
  await expect(row).toContainText('first month');
});
