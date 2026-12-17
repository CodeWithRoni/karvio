import { test, expect } from '@playwright/test';

// Purchase edit (yellow Edit beside Cancel purchase), supplier warranty link only when not set,
// and the product form's required name parts.
const endpoint = 'http://localhost:8787';
let token, cash;
async function call(request, action, payload = {}) {
  const r = await (await request.post(endpoint, { data: { action, payload, token } })).json();
  expect(r.ok, r.error).toBe(true);
  return r.data;
}
test.beforeAll(async ({ request }) => {
  token = (await call(request, 'login', { username: 'admin', password: 'admin-pass-123' })).token;
  cash = (await call(request, 'bootstrap')).accounts.find((a) => a.type === 'cash').id;
});
test.beforeEach(async ({ page }) => {
  await page.addInitScript(({ endpoint, token }) => { try { localStorage.setItem('erp_api_config', JSON.stringify({ scriptUrl: endpoint })); localStorage.setItem('erp_token', token); } catch { /* about:blank */ } }, { endpoint, token });
});

test('edit a purchase: same number, new quantity and cost', async ({ page, request }) => {
  const stamp = Date.now();
  const p = await call(request, 'product.save', { name: `Edit cable ${stamp}`, sale_price: 100 });
  const sup = await call(request, 'supplier.save', { name: `Edit supplier ${stamp}` });
  const pur = await call(request, 'purchase.create', { supplier_id: sup.id, items: [{ product_id: p.id, qty: 5, cost: 50, supplier_warranty_expiry: '2027-11-16' }], payments: [] });
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto('/#/purchases');
  await page.getByRole('cell', { name: pur.purchase.invoice_no, exact: true }).click();
  const dlg = page.getByRole('dialog', { name: `Purchase ${pur.purchase.invoice_no}` });
  await expect(dlg.getByRole('button', { name: 'Set supplier warranty' })).toHaveCount(0);
  const btns = await dlg.locator('.modal-foot button').allInnerTexts();
  expect(btns.indexOf('✎ Edit')).toBe(btns.indexOf('Cancel purchase') + 1);
  await dlg.getByRole('button', { name: '✎ Edit' }).click();
  const ed = page.getByRole('dialog', { name: `Edit purchase ${pur.purchase.invoice_no}` });
  await ed.getByLabel(`Quantity of ${p.name}`).fill('7');
  await ed.getByLabel(`Unit cost of ${p.name}`).fill('55');
  await ed.getByLabel('Retail price for ' + p.name).fill('125');
  await ed.getByLabel('Wholesale price for ' + p.name).fill('105');
  await ed.getByLabel('Admin password').fill('admin-pass-123');
  await page.screenshot({ path: test.info().outputPath('purchase-edit.png') });
  await ed.getByRole('button', { name: 'Save changes' }).click();
  await expect(ed).toHaveCount(0);
  const d = await call(request, 'purchase.detail', { id: pur.purchase.invoice_no });
  expect(d.purchase.total).toBe(385);
  expect((await call(request, 'products.list')).find((row) => row.id === p.id)).toMatchObject({ sale_price: 125, wholesale_price: 105 });
  expect(d.items[0].supplier_warranty_expiry).toBe('2027-11-16');
});

test('edit a purchase: added products on top and numbered; the list scrolls in its own box', async ({ page, request }) => {
  const stamp = Date.now();
  const items = [];
  for (let i = 1; i <= 9; i++) { const p = await call(request, 'product.save', { name: `Toner ${stamp} ${i}`, sale_price: 600, cost_price: 500 }); items.push({ product_id: p.id, qty: i, cost: 500 }); }
  const extra = await call(request, 'product.save', { name: `Toner ${stamp} NEW`, sale_price: 900, cost_price: 700 });
  const sup = await call(request, 'supplier.save', { name: `Scroll supplier ${stamp}` });
  const pur = await call(request, 'purchase.create', { supplier_id: sup.id, items, payments: [] });
  await page.setViewportSize({ width: 1500, height: 900 });
  await page.goto('/#/purchases');
  await page.getByRole('cell', { name: pur.purchase.invoice_no, exact: true }).click();
  await page.getByRole('dialog', { name: `Purchase ${pur.purchase.invoice_no}` }).getByRole('button', { name: '✎ Edit' }).click();
  const ed = page.getByRole('dialog', { name: `Edit purchase ${pur.purchase.invoice_no}` });
  const box = ed.locator('.purchase-edit-scroll');
  expect(await box.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true); // scrolls inside, not the page
  const rows = ed.locator('tr.purchase-edit-line');
  await expect(rows.first().locator('.pe-no')).toHaveText('1');
  await expect(rows.first()).toContainText(`Toner ${stamp} 1`);
  const search = ed.getByPlaceholder('Add a product: search or scan');
  await search.fill(`Toner ${stamp} NEW`); await search.press('Enter');
  await expect(rows.first()).toContainText(`Toner ${stamp} NEW`);
  await expect(rows.first().locator('.pe-new')).toHaveText('New');
  await expect(rows.nth(1).locator('.pe-no')).toHaveText('2');
  await expect(rows).toHaveCount(10);
  await ed.getByLabel(`Unit cost of Toner ${stamp} NEW`).fill('700');
  await ed.getByLabel('Admin password').fill('admin-pass-123');
  await ed.getByRole('button', { name: 'Save changes' }).click();
  await expect(ed).toHaveCount(0);
  const d = await call(request, 'purchase.detail', { id: pur.purchase.invoice_no });
  expect(d.items.map((i) => i.name)).toEqual([...items.map((_, i) => `Toner ${stamp} ${i + 1}`), `Toner ${stamp} NEW`]); // saved order unchanged
  expect(extra.id).toBeTruthy();
});

test('edit a purchase: scanned serials (Enter after each) stay separate', async ({ page, request }) => {
  const stamp = Date.now();
  const p = await call(request, 'product.save', { name: `Headphone ${stamp}`, unit: 'pcs', sale_price: 1650, has_warranty: true, warranty_type: 'serial', warranty_days: 365 });
  const sup = await call(request, 'supplier.save', { name: `Serial supplier ${stamp}` });
  const pur = await call(request, 'purchase.create', { supplier_id: sup.id, items: [{ product_id: p.id, qty: 1, cost: 1325, serials: `HS${stamp}A` }], payments: [] });
  await page.setViewportSize({ width: 1500, height: 900 });
  await page.goto('/#/purchases');
  await page.getByRole('cell', { name: pur.purchase.invoice_no, exact: true }).click();
  await page.getByRole('dialog', { name: `Purchase ${pur.purchase.invoice_no}` }).getByRole('button', { name: '✎ Edit' }).click();
  const ed = page.getByRole('dialog', { name: `Edit purchase ${pur.purchase.invoice_no}` });
  const box = ed.getByLabel(`Serials of ${p.name}`);
  const chips = ed.locator('.ser-chip');
  await expect(chips).toHaveCount(1);
  await box.click();
  await box.pressSequentially(`HS${stamp}B`); await box.press('Enter'); // a scanner: serial, then Enter
  await box.pressSequentially(`HS${stamp}C`); await box.press('Enter');
  await box.pressSequentially(`HS${stamp}B`); await box.press('Enter'); // scanned twice: kept once
  await expect(ed.locator('.ser-chips-note')).toContainText('already in the list');
  await expect(chips).toHaveText([new RegExp(`HS${stamp}A`), new RegExp(`HS${stamp}B`), new RegExp(`HS${stamp}C`)]);
  await expect(box).toHaveValue('');
  await expect(ed.locator('.ser-chips-head b')).toHaveText('3');
  await expect(ed.locator('tr.purchase-edit-line').first()).toContainText('3'); // quantity follows the serials
  await ed.getByLabel('Admin password').fill('admin-pass-123');
  await ed.getByRole('button', { name: 'Save changes' }).click();
  await expect(ed).toHaveCount(0);
  const d = await call(request, 'purchase.detail', { id: pur.purchase.invoice_no });
  expect(String(d.items[0].serials).split(/[,\n]/).map((x) => x.trim()).filter(Boolean).sort()).toEqual([`HS${stamp}A`, `HS${stamp}B`, `HS${stamp}C`]);
});

test('a new stock product needs group, category, brand, model and unit', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto('/#/products');
  await page.getByRole('button', { name: 'Add product', exact: true }).click();
  const dlg = page.getByRole('dialog', { name: 'Add product' });
  for (const l of ['Product group', 'Category', 'Brand', 'SKU / model', 'Selling unit']) await expect(dlg.locator('.field-label', { hasText: l }).locator('.req')).toHaveText('*');
  await dlg.getByLabel('Product name').fill('ACCESSORIES ONLY');
  await dlg.getByRole('button', { name: 'Add product', exact: true }).click();
  await expect(dlg.locator('.field-error').first()).toHaveText('Required');
  await page.screenshot({ path: test.info().outputPath('product-required.png') });
  await expect(dlg).toBeVisible();
});

test('purchase search shows six results and clearing resets the unsaved entry', async ({ page, request }, info) => {
  const stamp = Date.now();
  const searchName = 'Preview cable ' + stamp;
  const sup = await call(request, 'supplier.save', { name: 'Preview supplier ' + stamp });
  for (let i = 1; i <= 8; i++) {
    await call(request, 'product.save', { name: searchName + ' - ' + i, sku: 'MODEL-' + i, sale_price: 120 });
  }
  await page.setViewportSize({ width: 1600, height: 970 });
  await page.goto('/#/purchase-new');
  const supplier = page.getByRole('combobox', { name: 'Supplier', exact: true });
  await supplier.selectOption(sup.id);
  const search = page.getByRole('combobox', { name: 'Search product', exact: true });
  await search.fill(searchName);
  const list = page.getByRole('listbox');
  await expect(list.getByRole('option')).toHaveCount(8);
  expect(await list.evaluate((el) => {
    const bottom = el.getBoundingClientRect().bottom;
    return Array.from(el.children).filter((row) => row.getBoundingClientRect().bottom <= bottom).length;
  })).toBe(6);
  await page.screenshot({ path: info.outputPath('purchase-search.png') });
  for (let i = 0; i < 7; i++) await search.press('ArrowDown');
  await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await search.press('Enter');
  await expect(page.getByRole('spinbutton', { name: 'Quantity of ' + searchName + ' - 8' })).toHaveValue('1');
  await page.getByRole('textbox', { name: 'Note', exact: true }).fill('Unsaved');
  await page.getByRole('button', { name: 'Clear purchase', exact: true }).click();
  await page.screenshot({ path: info.outputPath('purchase-clear.png') });
  await page.getByRole('dialog').getByRole('button', { name: 'Clear purchase', exact: true }).click();
  await expect(supplier).toHaveValue('');
  await expect(page.getByText('No items yet')).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Note', exact: true })).toHaveValue('');
});

test('Shop sets the initial POS SMS switch and cashiers can override it', async ({ page, request }, info) => {
  const { settings } = await call(request, 'bootstrap');
  const values = Object.fromEntries(['pos_sms_default', 'sms_enabled', 'sms_on_sale'].map((key) => [key, settings[key] ?? (key === 'sms_on_sale' ? 'true' : 'false')]));
  const stamp = Date.now();
  const customer = await call(request, 'customer.save', { name: 'SMS preview ' + stamp, phones: '017' + String(stamp).slice(-8) });
  try {
    await call(request, 'settings.save', { values: { sms_enabled: 'true', sms_on_sale: 'true', pos_sms_default: 'false' } });
    await page.setViewportSize({ width: 1600, height: 970 });
    const pickCustomer = async () => {
      await page.getByRole('textbox', { name: 'Customer', exact: true }).fill(customer.name);
      await page.getByRole('textbox', { name: 'Customer', exact: true }).press('Enter');
    };
    await page.goto('/#/pos');
    await pickCustomer();
    const sms = page.getByRole('switch', { name: 'Send SMS to customer' });
    await expect(sms).toBeEnabled();
    await expect(sms).toHaveAttribute('aria-checked', 'false');
    await sms.click();
    await expect(sms).toHaveAttribute('aria-checked', 'true');
    await sms.click();
    await page.getByRole('button', { name: 'Remove customer' }).click();
    await page.goto('/#/settings');
    const setting = page.getByRole('switch', { name: /Send POS sale SMS by default/ });
    await setting.check();
    await page.getByRole('button', { name: 'Save settings', exact: true }).click();
    await expect.poll(async () => (await call(request, 'bootstrap')).settings.pos_sms_default).toBe('true');
    await page.screenshot({ path: info.outputPath('shop-sms-default.png') });
    // Clear the previous override after POS unmounts and finishes saving its draft.
    await page.evaluate(() => { for (const key of Object.keys(sessionStorage)) if (key.startsWith('erp_pos_draft:')) sessionStorage.removeItem(key); });
    await page.goto('/#/pos');
    await pickCustomer();
    await expect(sms).toHaveAttribute('aria-checked', 'true');
    await page.screenshot({ path: info.outputPath('pos-sms-default.png') });
    await sms.click();
    await expect(sms).toHaveAttribute('aria-checked', 'false');
  } finally {
    await call(request, 'settings.save', { values });
  }
});

test('edit an invoice: scanned serials become separate chips', async ({ page, request }) => {
  const stamp = Date.now();
  const p = await call(request, 'product.save', { name: `Router ${stamp}`, unit: 'pcs', sale_price: 3, has_warranty: true, warranty_type: 'serial', warranty_days: 365 });
  const sup = await call(request, 'supplier.save', { name: `Router supplier ${stamp}` });
  const ser = [`RS${stamp}A`, `RS${stamp}B`, `RS${stamp}C`];
  await call(request, 'purchase.create', { supplier_id: sup.id, items: [{ product_id: p.id, qty: 3, cost: 2, serials: ser.join(',') }], payments: [] });
  const cash = (await call(request, 'bootstrap')).accounts[0].id;
  const cust = await call(request, 'customer.save', { name: `Router buyer ${stamp}` });
  const sale = await call(request, 'sale.create', { customer_id: cust.id, items: [{ product_id: p.id, qty: 1, price: 3, serials: [ser[0]] }], payments: [{ account_id: cash, amount: 3 }] }); // tiny amounts: stays out of the best-seller lists other tests check
  await page.setViewportSize({ width: 1500, height: 900 });
  await page.goto('/#/sales');
  await page.getByRole('cell', { name: sale.sale.invoice_no, exact: true }).click();
  await page.getByRole('button', { name: '✎ Edit' }).click();
  const ed = page.getByRole('dialog', { name: `Edit invoice ${sale.sale.invoice_no}` });
  const box = ed.getByLabel(`Serials of ${p.name}`);
  await box.click(); await box.pressSequentially(ser[1]); await box.press('Enter'); await box.pressSequentially(ser[2]); await box.press('Enter');
  await expect(ed.locator('.ser-chip')).toHaveCount(3);
  await ed.locator('.ser-chip').filter({ hasText: ser[2] }).getByRole('button', { name: `Remove serial ${ser[2]}` }).click();
  await expect(ed.locator('.ser-chip')).toHaveCount(2);
  await ed.getByLabel(/password/i).fill('admin-pass-123');
  await ed.getByRole('button', { name: 'Save changes' }).click();
  await expect(ed).toHaveCount(0);
  const d = await call(request, 'sale.detail', { id: sale.sale.invoice_no });
  expect(String(d.items[0].serials).split(/[,\n]/).map((x) => x.trim()).filter(Boolean).sort()).toEqual([ser[0], ser[1]]);
});

test('supplier warranty starts only on selection and supports date and day overrides', async ({page, request}) => {
  const stamp = Date.now();
  const supplier = await call(request, 'supplier.save', {name:'Green View Computer '+stamp});
  const product = await call(request, 'product.save', {name:'GADMEI TV CARD EXTERNAL TV3890E', sku:'TV'+stamp, sale_price:1750, has_warranty:true, warranty_type:'invoice', warranty_days:365});
  await page.setViewportSize({width:1920,height:960});
  await page.goto('/#/purchase-new');
  await page.getByRole('combobox',{name:'Supplier',exact:true}).selectOption(supplier.id);
  const search = page.getByRole('combobox',{name:'Search product'});
  await search.fill(product.sku);
  await search.press('Enter');
  await page.getByLabel('Unit cost for '+product.name).fill('1550');
  const box = page.locator('.supplier-warranty-input');
  const start = box.getByLabel('Supplier warranty start');
  const days = box.getByLabel('Supplier warranty days');
  const end = box.getByLabel('Supplier warranty expiry for '+product.name,{exact:true});
  await box.locator('summary').click();
  await expect(start).toHaveValue('');
  await expect(end).toHaveValue('');
  await start.click();
  await page.locator('.dcal').getByText('Today',{exact:true}).click();
  await expect(days).toHaveValue('365');
  await expect(end).not.toHaveValue('');
  await start.fill('2026-12-17');
  await start.press('Tab');
  await expect(end).toHaveValue('17 Dec 2027');
  const shots = process.env.KARVIO_SHOTS;
  if (shots) {
    await page.screenshot({path:shots+'/purchase.png',animations:'disabled'});
    await page.setViewportSize({width:390,height:844});
    await box.scrollIntoViewIfNeeded();
    await page.screenshot({path:shots+'/mobile.png',animations:'disabled'});
    await page.setViewportSize({width:1920,height:960});
  }
  await days.fill('180');
  await expect(end).toHaveValue('15 Jun 2027');
  await end.fill('2027-12-18');
  await end.press('Tab');
  await expect(days).toHaveValue('366');
  const response = page.waitForResponse(r=>r.request().method()==='POST' && r.request().postDataJSON()?.action==='purchase.create',{timeout:5000});
  await page.getByRole('button',{name:'Save purchase',exact:true}).click();
  const result = await (await response).json();
  expect(result.ok,result.error).toBe(true);
  const pur = result.data.purchase;
  const item = (await call(request,'purchase.detail',{id:pur.id})).items[0];
  expect(item.supplier_warranty_start).toBe('2026-12-17');
  expect(item.supplier_warranty_expiry).toBe('2027-12-18');
  await page.goto('/#/purchases');
  await page.getByRole('cell',{name:pur.invoice_no,exact:true}).click();
  await page.getByRole('button',{name:'✎ Edit'}).click();
  await box.locator('summary').click();
  await expect(days).toHaveValue('366');
  await box.getByText('Clear warranty').click();
  await expect(end).toHaveValue('');
  await start.fill('2026-12-17');
  await start.press('Tab');
  await expect(days).toHaveValue('365');
  if (shots) await page.screenshot({path:shots+'/edit.png',animations:'disabled'});
});
