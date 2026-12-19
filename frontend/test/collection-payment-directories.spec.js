import { test, expect } from '@playwright/test';
import { openMenuGroup, allMenuLinks } from './menu.mjs';

// Customers / Suppliers are plain directories; dues, ledgers and payments live under Collection / Payment.
const endpoint = 'http://localhost:8787';
let token, today;
async function call(request, action, payload = {}) {
  const r = await (await request.post(endpoint, { data: { action, payload, token } })).json();
  expect(r.ok, r.error).toBe(true);
  return r.data;
}
test.beforeAll(async ({ request }) => {
  token = (await call(request, 'login', { username: 'admin', password: 'admin-pass-123', device: 'Test runner' })).token;
  today = (await call(request, 'bootstrap')).serverToday;
});
test.beforeEach(async ({ page }) => {
  await page.addInitScript(({ endpoint, token }) => { localStorage.setItem('erp_api_config', JSON.stringify({ scriptUrl: endpoint })); localStorage.setItem('erp_token', token); }, { endpoint, token });
});

test('Customers is a directory; Collection shows the dues and takes the payment', async ({ page, request }) => {
  const stamp = Date.now();
  const svc = await call(request, 'product.save', { name: `Coll svc ${stamp}`, service: true, sale_price: 100 });
  const owes = await call(request, 'customer.save', { name: `Coll owes ${stamp}`, phones: '017' + String(stamp).slice(-8) });
  const clear = await call(request, 'customer.save', { name: `Coll clear ${stamp}`, phones: '018' + String(stamp).slice(-8) });
  await call(request, 'sale.create', { customer_id: owes.id, items: [{ product_id: svc.id, qty: 1, price: 2500 }], payments: [] });

  await page.goto('/#/customers');
  await expect(page.locator('.page-head h1')).toHaveText('Customers');
  const menu = await allMenuLinks(page);
  for (const name of ['Customers', 'Collection', 'Payment', 'Suppliers']) expect(menu).toContain(name);
  expect(menu).not.toContain('Customers & dues');
  await expect(page.getByRole('tab', { name: 'With dues' })).toHaveCount(0);
  await page.getByLabel('Search customers').fill(`Coll ${stamp}`);
  await expect(page.locator('.pl-table thead')).not.toContainText(/Due|Balance/);
  await expect(page.locator('.pl-table tbody tr')).toHaveCount(2);
  await expect(page.locator('.pl-table tbody')).not.toContainText('2,500');
  await page.getByText(owes.name, { exact: true }).click();
  const profile = page.getByRole('dialog', { name: owes.name });
  await expect(profile.getByRole('button', { name: 'Edit details' })).toBeVisible();
  await expect(profile.getByRole('button', { name: 'Collect payment' })).toHaveCount(0);
  await expect(profile.locator('.pp-kv')).not.toContainText('2,500'); // money lives under Collection; only the credit limit box shows the due beside its limit
  await profile.getByRole('button', { name: 'Open in Collection' }).click();

  await expect(page).toHaveURL(new RegExp(`/collection/${owes.id}$`));
  await expect(page.locator('.page-head h1')).toHaveText('Collection');
  const ledger = page.getByRole('dialog', { name: owes.name, exact: true });
  await expect(ledger).toContainText('Tk 2,500 (customer owes)');
  await expect(ledger.getByRole('button', { name: 'Edit details' })).toHaveCount(0);
  await ledger.getByRole('button', { name: 'Collect payment' }).click();
  const pay = page.getByRole('dialog', { name: /^Collect payment/ });
  await pay.getByLabel('Amount').fill('1000');
  await pay.getByRole('button', { name: /Save/ }).click();
  await expect(ledger).toContainText('Tk 1,500 (customer owes)');
  await ledger.getByRole('button', { name: 'Close' }).click().catch(() => page.keyboard.press('Escape'));

  // Collection opens on the people who owe; the third tab lists the collections taken
  await page.goto('/#/collection');
  await page.getByLabel('Search customers').fill(`Coll ${stamp}`);
  await expect(page.locator('.pl-table tbody tr')).toHaveCount(1);
  await expect(page.locator('.pl-table tbody tr')).toContainText('1,500');
  await page.getByRole('tab', { name: 'Collections', exact: true }).click();
  await page.getByPlaceholder('Search this table').fill(String(stamp));
  await expect(page.locator('tbody tr')).toHaveCount(1);
  await expect(page.locator('tbody tr')).toContainText(owes.name);
  await expect(page.locator('tbody tr')).toContainText('1,000');
  expect(clear.id).toBeTruthy();
});

test('Suppliers is a directory; Payment shows what we owe and pays it', async ({ page, request }) => {
  const stamp = Date.now();
  const sup = await call(request, 'supplier.save', { name: `Pay sup ${stamp}` });
  const prod = await call(request, 'product.save', { name: `Pay item ${stamp}`, sale_price: 150 });
  await call(request, 'purchase.create', { supplier_id: sup.id, date: today, items: [{ product_id: prod.id, qty: 10, cost: 100, sale_price: 150 }], payments: [] });
  await page.goto('/#/suppliers');
  await expect(page.locator('.page-head h1')).toHaveText('Suppliers');
  await page.getByLabel('Search suppliers').fill(sup.name);
  await expect(page.locator('.pl-table thead')).not.toContainText(/We owe|Balance/);
  await page.getByText(sup.name, { exact: true }).click();
  await expect(page.getByRole('dialog', { name: sup.name }).getByRole('button', { name: 'Pay supplier' })).toHaveCount(0);
  await page.getByRole('dialog', { name: sup.name }).getByRole('button', { name: 'Open in Payment' }).click();
  await expect(page.locator('.page-head h1')).toHaveText('Payment');
  const ledger = page.getByRole('dialog', { name: sup.name, exact: true });
  await expect(ledger).toContainText('Tk 1,000 (we owe)');
  await ledger.getByRole('button', { name: 'Pay supplier' }).click();
  const pay = page.getByRole('dialog', { name: /^Pay supplier/ });
  await pay.getByLabel('Amount').fill('400');
  await pay.getByRole('button', { name: /Save/ }).click();
  await expect(ledger).toContainText('Tk 600 (we owe)');
  await page.goto('/#/payment');
  await page.getByLabel('Search suppliers').fill(sup.name);
  await expect(page.locator('.pl-table tbody tr')).toContainText('600');
});

test('a part payment asks for the next payment date and reminds on the dashboard that day', async ({ page, request }) => {
  const stamp = Date.now();
  const svc = await call(request, 'product.save', { name: `Next svc ${stamp}`, service: true, sale_price: 100 });
  const c = await call(request, 'customer.save', { name: `Next pay ${stamp}`, phones: '016' + String(stamp).slice(-8) });
  await call(request, 'sale.create', { customer_id: c.id, items: [{ product_id: svc.id, qty: 1, price: 5000 }], payments: [] });
  await page.goto(`/#/collection/${c.id}`);
  const ledger = page.getByRole('dialog', { name: c.name, exact: true });
  await ledger.getByRole('button', { name: 'Collect payment' }).click();
  const pay = page.getByRole('dialog', { name: /^Collect payment/ });
  await expect(pay.getByLabel('Next payment date')).toHaveCount(0); // full amount is filled in first
  await pay.getByLabel('Amount').fill('2000');
  await expect(pay.locator('.next-due')).toContainText('Tk 3,000 will still be due');
  await pay.getByLabel('Next payment date').click();
  await page.getByRole('dialog', { name: 'Choose a date' }).getByRole('button', { name: 'Today', exact: true }).click();
  await pay.getByLabel('Print money receipt').uncheck();
  await pay.getByRole('button', { name: 'Save payment' }).click();
  await expect(page.getByText(/Payment recorded · reminder set for/)).toBeVisible();
  await expect(ledger.getByRole('region', { name: 'Promised payment' })).toContainText('due now');
  await page.goto('/#/');
  const row = page.locator('#reminders .rem-row').filter({ hasText: c.name });
  await expect(row).toContainText('Payment due today');
  await expect(row).toContainText('Tk 3,000');
  await expect(row).toContainText('rest of the due');
  await row.getByRole('button', { name: 'Dismiss' }).click();
  await expect(page.locator('#reminders .rem-row').filter({ hasText: c.name })).toHaveCount(0);
});

test('editing a customer from the directory closes the profile window first', async ({ page, request }) => {
  const c = await call(request, 'customer.save', { name: `Edit me ${Date.now()}`, phones: '015' + String(Date.now()).slice(-8) });
  await page.goto(`/#/customers/${c.id}`);
  await page.getByRole('dialog', { name: c.name, exact: true }).getByRole('button', { name: 'Edit details' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(1);
  const form = page.getByRole('dialog', { name: `Edit ${c.name}` });
  await form.getByLabel('Note').fill('VIP');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('dialog', { name: c.name, exact: true })).toContainText('VIP');
  await expect(page.getByRole('dialog')).toHaveCount(1);
});

test('stock report: click a product without supplier warranty to open its purchase and set the date', async ({ page, request }) => {
  const stamp = Date.now();
  const sup = await call(request, 'supplier.save', { name: `Warr sup ${stamp}` });
  const p = await call(request, 'product.save', { name: `Warr item ${stamp}`, sale_price: 150, has_warranty: true, warranty_type: "invoice", warranty_days: 365 });
  const other = await call(request, 'product.save', { name: `Warr other ${stamp}`, sale_price: 90 });
  const multi = await call(request, 'product.save', { name: `Warr multi ${stamp}`, sale_price: 90, has_warranty: true, warranty_type: 'invoice', warranty_days: 365 });
  const pur = (await call(request, 'purchase.create', { supplier_id: sup.id, date: today, items: [{ product_id: p.id, qty: 5, cost: 100, sale_price: 150 }, { product_id: other.id, qty: 2, cost: 50, sale_price: 90 }, { product_id: multi.id, qty: 2, cost: 50, sale_price: 90 }], payments: [] })).purchase;
  await page.goto('/#/reports?type=stock_summary&filter=warranty_unknown');
  await page.getByPlaceholder(/Search/).first().fill(p.name);
  await page.locator('tbody tr').filter({ hasText: p.name }).first().click();
  // one purchase behind this stock: the full purchase window opens, with every item of that invoice
  const dlg = page.getByRole('dialog', { name: `Purchase ${pur.invoice_no}` });
  await expect(dlg).toContainText(other.name);
  await expect(dlg.locator("tr").filter({ hasText: other.name }).getByText(/Supplier warranty/)).toHaveCount(0);
  await dlg.locator('tr').filter({ hasText: p.name }).getByRole('button', { name: 'Set supplier warranty' }).click();
  const w = page.getByRole('dialog', { name: 'Supplier warranty expiry' });
  const expiry = w.getByLabel('Supplier warranty expiry', { exact: true });
  await expiry.fill('15/11/2030');
  await expiry.blur();
  await w.getByRole('button', { name: 'Save warranty date' }).click();
  await expect(dlg).toContainText('Supplier warranty: 15 Nov 2030');
  expect((await call(request, 'purchase.detail', { id: pur.id })).items[0].supplier_warranty_expiry).toBe('2030-11-15');
  await dlg.getByRole('button', { name: 'Close' }).click();
  await expect(page.locator('tbody tr').filter({ hasText: p.name })).toHaveCount(0);
  // two purchases behind one product: choose which purchase to open
  const pur2 = (await call(request, 'purchase.create', { supplier_id: sup.id, date: today, items: [{ product_id: multi.id, qty: 3, cost: 50, sale_price: 90 }], payments: [] })).purchase;
  await page.reload();
  await page.getByPlaceholder(/Search/).first().fill(multi.name);
  await page.locator('tbody tr').filter({ hasText: multi.name }).first().click();
  const pick = page.getByRole('dialog', { name: `Supplier warranty not set — ${multi.name}` });
  await expect(pick).toContainText(pur.invoice_no);
  await pick.getByRole('button', { name: `Open purchase ${pur2.invoice_no}` }).click();
  await expect(page.getByRole('dialog', { name: `Purchase ${pur2.invoice_no}` })).toBeVisible();
});

test('Collection and Payment find parties by address and formatted phone number', async ({ page, request }) => {
  const fixtures = [
    { kind: 'customer', route: 'collection', name: 'Phone Search Customer', phones: '01712345678', query: '+৮৮০ ১৭১২-৩৪৫৬৭৮', address: 'Bera College Road' },
    { kind: 'supplier', route: 'payment', name: 'Phone Search Supplier', phones: '01898765432', query: '+880 (1898) 765432', address: 'Shahzadpur Station Road' }
  ];
  for (const fixture of fixtures) {
    const { kind, route, name, phones, query, address } = fixture;
    // The third tab lists payments, so the party owes something and is found on the first tab
    await call(request, kind + '.save', { name, phones, address, opening_balance: 100, ...(kind === 'customer' ? { addresses: ['Pabna Main Road', address] } : {}) });
    await page.goto('/#/' + route);
    const search = page.getByRole('textbox', { name: 'Search ' + kind + 's' });
    for (const term of [query, address.toLowerCase(), phones.slice(-5)]) {
      await search.fill(term);
      await expect(page.getByRole('cell', { name, exact: true })).toBeVisible();
    }
    await search.fill('no matching party 4567');
    await expect(page.getByRole('cell', { name, exact: true })).toHaveCount(0);
  }
});
