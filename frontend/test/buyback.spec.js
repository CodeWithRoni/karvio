import { test, expect } from '@playwright/test';

// Small amounts keep this test out of the dashboard's best sellers.
// Buy back: scan a phone sold by the shop (IMEI 2 works), cut %, keep as advance; then an exchange opens the POS
// with the customer and their advance ticked; an outside phone needs the product, IMEI 2 and a new seller.
const endpoint = 'http://localhost:8787';
let token, phone, cust, cash;
async function call(request, action, payload = {}, t = token) {
  const r = await (await request.post(endpoint, { data: { action, payload, token: t } })).json();
  expect(r.ok, r.error).toBe(true);
  return r.data;
}
const luhn = (s14) => { let t = 0; for (let i = 0; i < 14; i++) { let d = +s14[i]; if (i % 2) { d *= 2; if (d > 9) d -= 9; } t += d; } return s14 + ((10 - t % 10) % 10); };
const R = String(Date.now()).slice(-7);
const I = ['0011', '0029', '0037', '0045', '0052', '0060'].map((x) => luhn('357' + R + x));
const TAG = 'BB' + Date.now().toString(36).toUpperCase();
test.beforeAll(async ({ request }) => {
  token = (await call(request, 'login', { username: 'admin', password: 'admin-pass-123' })).token;
  await call(request, 'settings.save', { values: { imei_on: true } });
  cash = (await call(request, 'bootstrap')).accounts.find((a) => a.type === 'cash').id;
  phone = await call(request, 'product.save', { name: `${TAG} Phone 8/128`, unit: 'pcs', has_warranty: true, warranty_type: 'serial', warranty_days: 365, imei: true });
  const sup = await call(request, 'supplier.save', { name: `${TAG} Supplier` });
  await call(request, 'purchase.create', { supplier_id: sup.id, items: [{ product_id: phone.id, qty: 2, cost: 150, sale_price: 200, serials: [I[0], I[2]], imei2: { [I[0]]: I[1], [I[2]]: I[3] } }], payments: [{ account_id: cash, amount: 300 }] });
  cust = await call(request, 'customer.save', { name: `${TAG} Karim`, phones: '017' + R + '1' });
  await call(request, 'sale.create', { customer_id: cust.id, items: [{ product_id: phone.id, qty: 1, price: 200, serials: [I[0]] }, { product_id: phone.id, qty: 1, price: 200, serials: [I[2]] }], payments: [{ account_id: cash, amount: 400 }] });
});
test.afterAll(async ({ request }) => { await call(request, 'settings.save', { values: { imei_on: false } }); });
const as = (page, t) => page.addInitScript(({ endpoint, t }) => { localStorage.setItem('erp_api_config', JSON.stringify({ scriptUrl: endpoint })); localStorage.setItem('erp_token', t); }, { endpoint, t });

test('buy back a phone sold by the shop, then an exchange opens the POS with the advance', async ({ page, request }) => {
  await as(page, token);
  await page.goto('/#/buy-back');
  const scan = page.getByLabel('IMEI or serial number');
  await scan.fill(I[1]);
  await scan.press('Enter');
  await expect(page.getByText('Sold by this shop')).toBeVisible();
  await expect(page.getByText(`${TAG} Karim`).first()).toBeVisible();
  await page.getByLabel('Cut percent').fill('20');
  await expect(page.getByLabel('Pay the customer')).toHaveValue('160');
  await expect(page.getByLabel('Used product')).toHaveValue(`${TAG} Phone 8/128 (Used)`);
  await page.getByLabel('Retail price (Used)').fill('195');
  await page.getByText('Keep as credit (advance)').click();
  await page.getByText('Print the Buy back slip').click();
  await page.getByRole('button', { name: 'Save buy back' }).click();
  await expect(page.getByText(/Buy back BB-\d+ saved/)).toBeVisible();
  const list = await call(request, 'buyback.list', { q: I[0] });
  expect(list[0].price).toBe(160);
  expect(list[0].cut_pct).toBe(20);
  // the list tab
  await page.getByRole('tab', { name: 'Buy back list' }).click();
  await expect(page.getByRole('cell', { name: list[0].no })).toBeVisible();

  // Exchange: the second phone; the POS opens with Karim and his advance ticked.
  await page.getByRole('tab', { name: 'New buy back' }).click();
  await page.getByLabel('IMEI or serial number').fill(I[2]);
  await page.getByLabel('IMEI or serial number').press('Enter');
  await expect(page.getByText('Sold by this shop')).toBeVisible();
  await page.getByLabel('Pay the customer').fill('150');
  await page.getByLabel('Retail price (Used)').fill('190');
  await page.getByText('Exchange for another item').click();
  await page.getByText('Print the Buy back slip').click();
  await page.getByRole('button', { name: 'Save and open the POS' }).click();
  await expect(page).toHaveURL(/\/pos(\?|$)/);
  await expect(page.getByText(/Exchange — Buy back BB-\d+/)).toBeVisible();
  await expect(page.getByLabel(/Use customer advance/)).toBeChecked();
});

test('outside phone: product, IMEI 2 and a new seller with NID', async ({ page, request }) => {
  await as(page, token);
  await page.goto('/#/buy-back');
  await page.getByLabel('IMEI or serial number').fill(I[4]);
  await page.getByLabel('IMEI or serial number').press('Enter');
  await expect(page.getByText('Not sold by this shop')).toBeVisible();
  const ps = page.getByPlaceholder('Search the phone / item');
  await ps.fill(`${TAG} Phone`);
  await page.waitForTimeout(300);
  await ps.press('Enter');
  await page.getByLabel('IMEI 2').fill('12345');
  await expect(page.getByText(/An IMEI has 15 digits/).first()).toBeVisible();
  await page.getByLabel('IMEI 2').fill(I[5]);
  await page.getByLabel('Buy price').fill('110');
  await page.getByLabel('Retail price (Used)').fill('135');
  // Add new customer → the new seller form; "Choose an existing customer" goes back to the search.
  await page.getByTitle('Add new customer').click();
  await expect(page.getByLabel('Seller name')).toBeVisible();
  await page.getByRole('button', { name: 'Choose an existing customer' }).click();
  await expect(page.getByLabel('Seller name')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '+ New seller' })).toHaveCount(0);
  await page.getByTitle('Add new customer').click();
  await page.getByLabel('Seller name').fill(`${TAG} Sohel`);
  await page.getByLabel('Seller mobile').fill('019' + R + '9');
  await page.getByLabel('Seller address').fill('Uttara, Dhaka');
  await page.getByLabel('Seller NID').fill('1987440233');
  await page.getByText('Print the Buy back slip').click();
  await page.getByRole('button', { name: 'Save buy back' }).click();
  await expect(page.getByText(/Buy back BB-\d+ saved/)).toBeVisible();
  const found = await call(request, 'serials.find', { serial: I[5] });
  expect(found.serial).toBe(I[4]);
  const b = (await call(request, 'buyback.list', { q: '1987440233' }))[0];
  expect(b.customer_name).toBe(`${TAG} Sohel`);
  expect(b.address).toBe('Uttara, Dhaka');
});
