import { test, expect } from '@playwright/test';

// Staff & Salary: attendance clicks are saved, the salary is paid with a payslip, and the person sees it in My Attendance.
const endpoint = 'http://localhost:8787';
let token, staffToken;
async function call(request, action, payload = {}, t = token) {
  const r = await (await request.post(endpoint, { data: { action, payload, token: t } })).json();
  expect(r.ok, r.error).toBe(true);
  return r.data;
}
const TAG = 'HR' + Date.now().toString(36).toUpperCase();
const user = `hr${Date.now().toString(36)}`;
test.beforeAll(async ({ request }) => {
  token = (await call(request, 'login', { username: 'admin', password: 'admin-pass-123' })).token;
  const cash = (await call(request, 'bootstrap')).accounts[0].id;
  const u = await call(request, 'user.save', { name: `${TAG} Staff`, username: user, password: `${user}-password-1`, role: 'sales', phone: '01712000555', active: true });
  const rec = await call(request, 'expense.recurring');
  await call(request, 'expense.recurring.save', { templates: [...rec.templates, { name: `${TAG} salary`, category: 'Salary', amount: 26000, account_id: cash, day: 1, staff_id: u.id }] });
  staffToken = (await call(request, 'login', { username: user, password: `${user}-password-1` }, '')).token;
});
const as = (page, t) => page.addInitScript(({ endpoint, t }) => { localStorage.setItem('erp_api_config', JSON.stringify({ scriptUrl: endpoint })); localStorage.setItem('erp_token', t); }, { endpoint, t });

test('attendance, salary sheet and payslip; the staff member sees their own month', async ({ page, browser }) => {
  await as(page, token);
  await page.goto('/#/staff-salary');
  const row = page.locator('.hr-att tbody tr', { hasText: `${TAG} Staff` });
  await expect(row).toBeVisible();
  // the first working day: present → absent, then save
  const box = row.locator('button.hr-c').first();
  await box.click();
  await expect(box).toHaveText('A');
  await page.getByRole('button', { name: 'Save (1)' }).click();
  await expect(page.getByText('Attendance saved')).toBeVisible();
  await page.reload();
  await expect(page.locator('.hr-att tbody tr', { hasText: `${TAG} Staff` }).locator('button.hr-c').first()).toHaveText('A');
  // salary sheet: the absent day is cut; pay the rest
  await page.getByRole('tab', { name: 'Salary sheet' }).click();
  const srow = page.locator('.hr-sheet tbody tr', { hasText: `${TAG} Staff` });
  await expect(srow).toContainText('Tk 26,000');
  await expect(srow).toContainText('1 A');
  await srow.getByRole('button', { name: 'Pay salary' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Pay salary' }).click();
  await expect(page.getByRole('dialog')).toContainText('SAL-');
  await expect(page.locator('iframe.doc-frame')).toBeVisible();
  await page.getByRole('dialog').locator('.btn', { hasText: 'Close' }).click();
  await expect(srow).toContainText('Paid');
  // the staff member: menu link, own month, own payslip
  const ctx = await browser.newContext(); const p2 = await ctx.newPage();
  await as(p2, staffToken);
  await p2.goto('/#/');
  await p2.getByRole('link', { name: 'My Attendance' }).click();
  await expect(p2.getByRole('heading', { name: 'My Attendance' })).toBeVisible();
  await expect(p2.locator('.kpi', { hasText: 'Absent' })).toContainText('1');
  await expect(p2.locator('.hr-list')).toContainText('SAL-');
  await expect(p2.getByRole('link', { name: 'Staff & Salary' })).toHaveCount(0);
  await ctx.close();
});
