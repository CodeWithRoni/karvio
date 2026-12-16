// Settings → SMS gateway: with OneCodeSoft (Bulk SMS API v3) saved, a "Balance" button sits at the bottom left of the
// gateway card; clicking it shows the balance. The shop backend asks the gateway (GET {base}/v3/balance with the saved
// key); the test server's mock gateway answers it (backend/test/server.mjs). The key is never sent to the browser.
import { test, expect } from './fixtures/print.js';
const endpoint = 'http://localhost:8787'; let admin, before;
const KEYS = ['sms_enabled', 'sms_method', 'sms_url', 'sms_body', 'sms_body_type', 'sms_api_key', 'sms_sender_id', 'sms_number_format', 'sms_headers'];
async function raw(request, action, payload = {}, token = admin) { return (await request.post(endpoint, { data: { action, payload, token } })).json(); }
async function call(request, action, payload = {}, token = admin) { const b = await raw(request, action, payload, token); expect(b.ok, b.error).toBe(true); return b.data; }
const ocs = (key) => ({ sms_url: 'https://sms.ocs-api.top/api/v3/send-sms', sms_api_key: key, sms_method: 'POST', sms_body_type: 'json',
  sms_body: '{"number":"{number}","message":"{message}","senderid":"{sender_id}"}', sms_headers: 'Authorization: Bearer {api_key}\nAccept: application/json', sms_number_format: 'intl' });
test.beforeAll(async ({ request }) => {
  admin = (await call(request, 'login', { username: 'admin', password: 'admin-pass-123' }, '')).token;
  const s = await call(request, 'settings.get'); before = Object.fromEntries(KEYS.map((k) => [k, s[k] ?? '']));
});
test.afterAll(async ({ request }) => { await call(request, 'settings.save', { values: before }); });

test('OneCodeSoft balance in the SMS gateway card', async ({ page, request }) => {
  await call(request, 'settings.save', { values: { sms_url: 'https://bulksmsbd.net/api/smsapi?api_key={api_key}&number={number}&message={message}', sms_method: 'GET', sms_headers: '' } });
  const other = await raw(request, 'sms.balance');
  expect(other.ok).toBe(false);
  expect(other.error).toContain('OneCodeSoft');

  await page.addInitScript(({ endpoint, token }) => { localStorage.setItem('erp_api_config', JSON.stringify({ scriptUrl: endpoint })); localStorage.setItem('erp_token', token); }, { endpoint, token: admin });
  await page.goto('/settings?tab=sms');
  await expect(page.getByRole('button', { name: 'Save SMS settings' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Balance', exact: true })).toHaveCount(0); // other gateways: no balance

  await call(request, 'settings.save', { values: ocs('wrong-key') });
  await page.reload();
  await page.getByRole('button', { name: 'Balance', exact: true }).click();
  await expect(page.locator('.sms-balance-error')).toContainText('refused the API key');

  await call(request, 'settings.save', { values: ocs('test-ocs-key') });
  const ok = await call(request, 'sms.balance');
  expect(ok).toMatchObject({ balance: 1250.75, estimate_sms: 5003 });
  expect(JSON.stringify(ok)).not.toContain('test-ocs-key');
  await page.reload();
  await page.getByRole('button', { name: 'Balance', exact: true }).click();
  await expect(page.locator('.sms-balance-value')).toContainText('1,250.75');
  await expect(page.locator('.sms-balance-value')).toContainText('about 5,003 SMS');
  await expect(page.locator('.sms-balance-error')).toHaveCount(0);
});
