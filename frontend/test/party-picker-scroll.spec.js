// Customer and supplier ledgers: the picker lists every match in a scrolling list (not just the first 8).
import { test, expect } from './fixtures/print.js';
const endpoint = 'http://localhost:8787'; let admin;
async function call(request, action, payload = {}, token = admin) { const r = await request.post(endpoint, { data: { action, payload, token } }), b = await r.json(); expect(b.ok, b.error).toBe(true); return b.data; }
test.beforeAll(async ({ request }) => { admin = (await call(request, 'login', { username: 'admin', password: 'admin-pass-123' }, '')).token; });

test('ledger party picker scrolls through every customer', async ({ page, request }) => {
  const tag = `Scroll${Date.now()}`;
  for (let i = 1; i <= 14; i++) await call(request, 'customer.save', { name: `${tag} customer ${String(i).padStart(2, '0')}` });
  await page.addInitScript(({ endpoint, token }) => { localStorage.setItem('erp_api_config', JSON.stringify({ scriptUrl: endpoint })); localStorage.setItem('erp_token', token); }, { endpoint, token: admin });
  await page.goto('/customer-ledger-report');
  await page.locator('.party-chip button', { hasText: 'Choose' }).click();
  await page.locator('.party-pick input').fill(tag);
  const list = page.locator('.party-list');
  await expect(list.getByRole('option', { name: new RegExp(tag) })).toHaveCount(14);
  expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  for (let i = 0; i < 13; i++) await page.keyboard.press('ArrowDown');
  const last = list.getByRole('option', { name: new RegExp(`${tag} customer 14`) });
  await expect(last).toHaveAttribute('aria-selected', 'true');
  await expect(last).toBeInViewport();
  await last.click();
  await expect(page.locator('.party-chip')).toContainText(`${tag} customer 14`);
});
