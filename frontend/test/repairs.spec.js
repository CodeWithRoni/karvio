import { test, expect } from '@playwright/test';
import { openMenuGroup, allMenuLinks } from './menu.mjs';

// Repairs page: new job with a new customer, a part from stock and an advance; mark ready; deliver with an invoice; cancel.
const endpoint = 'http://localhost:8787';
let token, paste, cash, tech;
async function call(request, action, payload = {}) {
  const r = await request.post(endpoint, { data: { action, payload, token } });
  const body = await r.json();
  expect(body.ok, body.error).toBe(true);
  return body.data;
}
test.beforeAll(async ({ request }) => {
  token = (await call(request, 'login', { username: 'admin', password: 'admin-pass-123' })).token;
  const boot = await call(request, 'bootstrap');
  cash = boot.accounts[0];
  tech = (await call(request, 'users.list')).find((u) => u.username === 'e2etech')
    || await call(request, 'user.save', { name: 'E2E Tech', username: 'e2etech', password: 'e2etech1-test-2026', role: 'technician', phone: '01700000555' });
  paste = boot.products.find((p) => p.barcode === 'RPR-PASTE-1');
  if (!paste) {
    paste = await call(request, 'product.save', { name: 'RPR Thermal paste', barcode: 'RPR-PASTE-1', sale_price: 150 });
    await call(request, 'purchase.create', { items: [{ product_id: paste.id, qty: 10, cost: 80 }], payments: [{ account_id: cash.id, amount: 800 }] });
  }
});
test.beforeEach(async ({ page }) => {
  await page.addInitScript(({ endpoint, token }) => {
    localStorage.setItem('erp_api_config', JSON.stringify({ scriptUrl: endpoint }));
    localStorage.setItem('erp_token', token);
  }, { endpoint, token });
});

test('repair job: receive, mark completed, deliver with an invoice', async ({ page, request }) => {
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/#/customers');
  // the menu item opens the Service & Warranty card (wait for the menu first)
  await openMenuGroup(page, 'Service & Warranty');
  await expect(page.locator('nav a', { hasText: 'Repairs' })).toBeVisible();
  const links = await page.locator('nav a').allTextContents();
  const i = links.findIndex((t) => t.trim().startsWith('Repairs'));
  expect(links[i + 1]).toContain('Service');
  await page.locator('nav a', { hasText: 'Repairs' }).click();
  await expect(page.locator('.page-head h1')).toHaveText('Repairs');

  const stock0 = (await call(request, 'products.list')).find((p) => p.id === paste.id).stock;
  const cash0 = (await call(request, 'accounts.list')).find((a) => a.id === cash.id).balance;

  await page.getByRole('button', { name: 'New repair job' }).click();
  const dlg = page.getByRole('dialog', { name: 'New repair job' });
  await dlg.getByLabel('Customer name').fill('Repair Test Customer');
  await dlg.getByLabel('Phone').fill('01555000111');
  await dlg.getByLabel('Device').fill('Dell Inspiron laptop');
  await dlg.getByLabel('Problem').fill('Overheating and shutdown');
  await dlg.getByLabel('Received with').fill('Charger');
  const technicianNames = (await call(request, 'users.list')).filter((u) => u.active && u.role === 'technician').map((u) => u.name);
  await expect(dlg.getByLabel('Technician').locator('option')).toHaveText(['Not assigned', ...technicianNames]); // all and only active Technician-role users
  await expect(dlg.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  await dlg.getByLabel('Technician').selectOption({ label: 'E2E Tech' });
  await expect(dlg.getByText('Mobile: 01700000555')).toBeVisible();
  await dlg.getByLabel('Repair charge').fill('700');
  await dlg.getByRole('combobox', { name: 'Search product' }).fill('RPR Thermal');
  await dlg.getByRole('option', { name: /RPR Thermal paste/ }).click();
  await expect(dlg.getByLabel('Price of RPR Thermal paste')).toHaveValue('150');
  await expect(dlg.locator('.totals .grand')).toContainText('850');
  await dlg.getByLabel('Advance received').fill('300');
  await dlg.getByRole('button', { name: 'Save', exact: true }).click();

  // the new job opens in its detail
  const det = page.getByRole('dialog', { name: /^Repair job JOB-/ });
  await expect(det).toContainText('Repair Test Customer');
  await expect(det).toContainText('Received');
  await expect(det.locator('.kv')).toContainText('Technician');
  await expect(det.locator('.kv')).toContainText('E2E Tech');
  await expect(det.locator('.kv')).toContainText('550'); // due = 850 − 300
  const jobNo = (await det.getAttribute('aria-label')).replace('Repair job ', '');
  expect((await call(request, 'accounts.list')).find((a) => a.id === cash.id).balance).toBeCloseTo(cash0 + 300, 2);
  expect((await call(request, 'products.list')).find((p) => p.id === paste.id).stock).toBe(stock0); // not yet taken

  await expect(det.getByRole('button', { name: 'Mark failed' })).toBeDisabled(); // needs the report
  await det.getByLabel('Technician report').fill('Cleaned fan, new paste, tested 1 hour');
  await det.getByRole('button', { name: 'Mark completed' }).click();
  await expect(det.locator('.kv')).toContainText('Completed');
  await expect(det.locator('.kv')).toContainText('Cleaned fan, new paste, tested 1 hour');

  await det.getByRole('button', { name: 'Deliver', exact: true }).click();
  const dv = page.getByRole('dialog', { name: `Deliver ${jobNo}` });
  await expect(dv.getByLabel(/Amount received/)).toHaveValue('550');
  await dv.getByRole('button', { name: 'Deliver', exact: true }).click();
  const after = page.getByRole('dialog', { name: `Repair job ${jobNo}` });
  await expect(after.locator('.kv')).toContainText('Delivered');
  await expect(after.locator('.kv')).toContainText('Invoice');

  const job = (await call(request, 'repairs.list', { q: jobNo }))[0];
  const inv = await call(request, 'sale.detail', { id: job.sale_id });
  expect(inv.items.map((x) => [x.name, x.qty, x.price])).toEqual([['RPR Thermal paste', 1, 150], ['Repair service', 1, 700]]);
  expect([inv.sale.total, inv.sale.credit_used, inv.sale.due]).toEqual([850, 300, 0]);
  expect((await call(request, 'products.list')).find((p) => p.id === paste.id).stock).toBe(stock0 - 1);
  expect((await call(request, 'accounts.list')).find((a) => a.id === cash.id).balance).toBeCloseTo(cash0 + 850, 2);
  await after.getByRole('button', { name: 'Close' }).click();

  // Delivered tab lists it; Open does not
  await page.locator('.filters').getByRole('tab', { name: 'Delivered' }).click();
  await expect(page.locator('table')).toContainText(jobNo);
  await page.locator('.filters').getByRole('tab', { name: 'Open' }).click();
  await expect(page.locator('table')).not.toContainText(jobNo);
  expect(errors).toEqual([]);
});

test('repair job: cancel and give the advance back', async ({ page, request }) => {
  const made = await call(request, 'repair.save', { technician_id: tech.id, send_tech_sms: false, customer_name: 'Cancel Test', phone: '01555000222', device: 'Printer', problem: 'Jam', advance: 200, account_id: cash.id });
  const cash0 = (await call(request, 'accounts.list')).find((a) => a.id === cash.id).balance;
  await page.goto('/#/repairs');
  await page.getByRole('button',{name:'All repair jobs',exact:true}).click();
  await page.locator('table').getByText(made.job_no).click();
  const det = page.getByRole('dialog', { name: `Repair job ${made.job_no}` });
  await det.getByRole('button', { name: 'Cancel job' }).click();
  const c = page.getByRole('dialog', { name: `Cancel ${made.job_no}` });
  await expect(c.getByRole('button', { name: 'Cancel job' })).toBeDisabled();
  await c.getByLabel('Why is it cancelled?').fill('Customer took it back');
  await expect(c.getByLabel("Keep it on the customer's account (credit for later)")).toBeChecked();
  await c.getByLabel('Give it back to the customer now').check();
  await c.getByRole('button', { name: 'Cancel job' }).click();
  await expect(page.getByRole('dialog', { name: `Repair job ${made.job_no}` }).locator('.kv')).toContainText('Cancelled');
  expect((await call(request, 'accounts.list')).find((a) => a.id === cash.id).balance).toBeCloseTo(cash0 - 200, 2);
});

test('technician role with a mobile number in Users & roles', async ({ page, request }) => {
  await page.goto('/#/users');
  await page.getByRole('button', { name: 'Add user' }).click();
  const dlg = page.getByRole('dialog', { name: 'Add user' });
  await expect(dlg.getByLabel('Mobile number')).toHaveCount(0);
  await dlg.getByRole('radio', { name: /Technician/ }).click();
  await dlg.getByLabel('Full name').fill('Tech From UI');
  await dlg.getByLabel('Username').fill('techui');
  await dlg.getByLabel('Password').fill('techui1');
  await dlg.getByRole('button', { name: 'Save user' }).click();
  await expect(page.locator('.toast').last()).toContainText('mobile number');
  await dlg.getByLabel('Mobile number').fill('01700000666');
  await dlg.getByRole('button', { name: 'Save user' }).click();
  await expect(page.locator('.toast').last()).toContainText('12 characters');
  await dlg.getByLabel('Password').fill('techui-password-2026');
  await dlg.getByRole('button', { name: 'Save user' }).click();
  await expect(page.locator('table')).toContainText('01700000666');
  const u = (await call(request, 'users.list')).find((x) => x.username === 'techui');
  expect([u.role, u.phone]).toEqual(['technician', '01700000666']);
  await page.getByRole('tab', { name: 'Role permissions' }).click();
  await expect(page.getByRole('columnheader', { name: 'Technician' })).toBeVisible();
  await expect(page.getByLabel(/Repair jobs.*for technician/)).toBeChecked();
});

test('failed repair: the admin dashboard shows the result until Seen', async ({ page, request }) => {
  const job = await call(request, 'repair.save', { customer_name: 'Alert Test', phone: '01555000333', device: 'Gaming PC', problem: 'No POST', technician_id: tech.id });
  await page.goto(`/#/repairs/${job.id}`);
  const det = page.getByRole('dialog', { name: `Repair job ${job.job_no}` });
  await det.getByLabel('Technician report').fill('Motherboard dead, no spare');
  await det.getByRole('button', { name: 'Mark failed' }).click();
  await expect(det.locator('.kv')).toContainText('Failed');
  await page.goto('/#/');
  const card = page.getByRole('region', { name: 'Repair alerts' });
  const row = card.locator('.rem-row', { hasText: job.job_no });
  await expect(row).toContainText('Repair failed');
  await expect(row).toContainText('Motherboard dead, no spare');
  await expect(row).toContainText('E2E Tech');
  await row.getByRole('link', { name: 'Open job' }).click();
  await expect(page.getByRole('dialog', { name: `Repair job ${job.job_no}` })).toBeVisible();
  await page.goto('/#/');
  await card.locator('.rem-row', { hasText: job.job_no }).getByRole('button', { name: 'Seen' }).click();
  await expect(page.locator('.rem-row', { hasText: job.job_no })).toHaveCount(0);
  expect((await call(request, 'dashboard')).repair_alerts.some((a) => a.id === job.id)).toBe(false);
});

test('spent repair advance is refreshed before delivery and collected correctly', async ({page,request}) => {
  const customer = await call(request,'customer.save',{name:'Spent advance UI',phones:'01711110007'});
  const job = await call(request,'repair.save',{technician_id: tech.id, send_tech_sms: false, customer_id:customer.id,device:'Advance laptop',problem:'Fault',charge:500,advance:500,account_id:cash.id,parts:[]});
  await page.goto(`/#/repairs/${job.id}`);
  const detail = page.getByRole('dialog',{name:`Repair job ${job.job_no}`});
  await expect(detail).toBeVisible();
  // Spend the credit after the job detail has already loaded.
  const service=await call(request,'product.save',{name:'Spent advance UI service',service:true,sale_price:500});
  await call(request,'sale.create',{customer_id:customer.id,items:[{product_id:service.id,qty:1,price:500}],credit_used:500,payments:[],send_sms:false});
  await detail.getByRole('button',{name:'Deliver',exact:true}).click();
  const deliver=page.getByRole('dialog',{name:`Deliver ${job.job_no}`});
  await expect(deliver.getByText('Advance available now')).toBeVisible();
  await expect(deliver.getByLabel(/Amount received/)).toHaveValue('500');
  await deliver.getByRole('button',{name:'Deliver',exact:true}).click();
  await expect(page.getByRole('dialog',{name:`Repair job ${job.job_no}`})).toContainText('Delivered');
  const done=await call(request,'repair.get',{id:job.id});
  const invoice=await call(request,'sale.detail',{id:done.sale_id});
  expect([invoice.sale.credit_used,invoice.sale.paid,invoice.sale.due]).toEqual([0,500,0]);
});

test('repairs-only technician cannot select cash refund', async ({page,request}) => {
  const job=await call(request,'repair.save',{technician_id: tech.id, send_tech_sms: false, customer_name:'Tech refund UI',phone:'01555000777',device:'Printer',problem:'Fault',advance:200,account_id:cash.id});
  const response=await request.post(endpoint,{data:{action:'login',payload:{username:'e2etech',password:'e2etech1-test-2026'}}});
  const login=await response.json();expect(login.ok).toBe(true);
  await page.addInitScript((t)=>localStorage.setItem('erp_token',t),login.data.token);
  await page.goto(`/#/repairs/${job.id}`);
  await page.getByRole('dialog',{name:`Repair job ${job.job_no}`}).getByRole('button',{name:'Cancel job'}).click();
  const cancel=page.getByRole('dialog',{name:`Cancel ${job.job_no}`});
  await expect(cancel.getByLabel('Give it back to the customer now')).toBeDisabled();
  await expect(cancel.getByLabel("Keep it on the customer's account (credit for later)")).toBeChecked();
});

