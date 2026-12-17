import {test,expect} from '@playwright/test';
const endpoint='http://localhost:8787';let token,supplier,product;
async function q(request,action,payload={}){const b=await(await request.post(endpoint,{data:{action,payload,token}})).json();expect(b.ok,b.error).toBe(true);return b.data;}
test.beforeAll(async({request})=>{token=(await q(request,'login',{username:'admin',password:'admin-pass-123'})).token;const b=await q(request,'bootstrap');supplier=b.suppliers.find(x=>x.name==='Purchase layout supplier')||await q(request,'supplier.save',{name:'Purchase layout supplier'});product=b.products.find(x=>x.sku==='LAYOUT-C54')||await q(request,'product.save',{name:'TP LINK ROUTER DUAL BAND C54 — Full product name with extended model description',sku:'LAYOUT-C54',sale_price:2350});});
for(const width of [320,390,768,1024,1440])test(`purchase product names and editable amounts fit ${width}px`,async({page,request})=>{await page.setViewportSize({width,height:950});await page.addInitScript(({token})=>{localStorage.setItem('erp_api_config',JSON.stringify({scriptUrl:'http://localhost:8787'}));localStorage.setItem('erp_token',token);},{token});await page.goto('/#/purchases');await page.evaluate(() => { location.hash = '#/purchase-new'; });await page.getByRole('combobox',{name:'Supplier',exact:true}).selectOption(supplier.id);await page.getByRole('combobox',{name:'Search product'}).fill('LAYOUT-C54');await page.keyboard.press('Enter');const table=page.locator('.pur-table'),row=table.locator('tbody.pur-line > tr').first(),name=table.locator('.pur-product-name');await expect(name).toHaveText(product.name);const geometry=await row.evaluate(el=>{const r=el.getBoundingClientRect(),n=el.querySelector('.pur-product').getBoundingClientRect();return{row:r.width,name:n.width,overflow:el.closest('.dt-scroll').scrollWidth-el.closest('.dt-scroll').clientWidth,display:getComputedStyle(el.closest('table')).display};});if(width<=1024){expect(geometry.display).toBe('block');expect(geometry.name).toBeGreaterThan(geometry.row*.8);expect(geometry.overflow).toBeLessThanOrEqual(1);}else{expect(geometry.display).toBe('table');await expect(table.locator('thead')).toBeVisible();}await page.getByRole('spinbutton',{name:'Quantity of '+product.name}).fill('2');await page.getByRole('spinbutton',{name:'Unit cost for '+product.name}).fill('1880');await expect(row.locator('[data-label="Amount"]')).toHaveText('3,760');await expect(page.getByRole('spinbutton',{name:'Retail price for '+product.name})).toBeVisible();
  for (const label of ['Unit cost', 'Retail price', 'Wholesale price']) {
    const value = '1050000';
    const input = page.getByRole('spinbutton', { name: label + ' for ' + product.name, exact: true });
    await input.fill(value);
    await expect(input).toHaveValue(value);
    await expect(input).toHaveCSS('appearance', 'textfield');
    const [available, needed] = await input.evaluate((el) => {
      const style = getComputedStyle(el);
      const ctx = document.createElement('canvas').getContext('2d');
      ctx.font = style.fontSize + ' ' + style.fontFamily;
      return [el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight), ctx.measureText(el.value).width];
    });
    expect(available, label).toBeGreaterThanOrEqual(needed);
  }
});

test('purchase item list scrolls under a fixed search and shows newest numbered lines first', async ({ page, request }) => {
  const products = [];
  for (const [index, name] of [
    'HDMI to VGA Converter', 'USB Wireless Mouse', 'Mechanical Keyboard', 'Wi-Fi USB Adapter',
    'APACER Pendrive 64GB AH355', 'TWINMOS Pendrive 64GB X3', 'TRANSCEND JetFlash 700 64GB',
    'SMART Pendrive 64GB SM6', 'PNY Turbo Attaché 64GB', 'APACER Pendrive 64GB AH357',
    'PNY Hook Attaché 64GB', 'Hikvision 22 Inch Monitor'
  ].entries()) {
    products.push(await q(request, 'product.save', {
      name, sku: 'PUR-SCROLL-' + index, sale_price: 1200,
      has_warranty: index === 11, warranty_type: index === 11 ? 'serial' : ''
    }));
  }
  const priorPurchase = await q(request, 'purchase.create', {
    supplier_id: supplier.id,
    items: [{ product_id: products.at(-1).id, qty: 1, cost: 850, serials: ['HK-ALREADY-SAVED'] }]
  });
  await page.setViewportSize({ width: 1520, height: 760 });
  await page.addInitScript(({ endpoint, token }) => {
    localStorage.setItem('erp_api_config', JSON.stringify({ scriptUrl: endpoint }));
    localStorage.setItem('erp_token', token);
  }, { endpoint, token });
  await page.goto('/#/purchase-new');
  await page.getByRole('combobox', { name: 'Supplier', exact: true }).selectOption(supplier.id);
  const search = page.getByRole('combobox', { name: 'Search product' });
  const count = page.locator('.purchase-item-count');
  const list = page.locator('.purchase-items-scroll');
  const names = list.locator('.pur-product-name');
  const numbers = list.locator('tbody .pur-line-number');
  const pick = async (sku) => { await search.fill(sku); await search.press('Enter'); };
  await expect(count).toHaveText('0 items');
  for (const [index, item] of products.slice(0, -1).entries()) {
    await pick(item.sku);
    await expect(names.first()).toHaveText(item.name);
    await page.getByRole('spinbutton', { name: 'Quantity of ' + item.name }).fill(String(index + 2));
    await page.getByRole('spinbutton', { name: 'Unit cost for ' + item.name }).fill('750');
  }
  await expect(count).toHaveText('11 items');
  const searchTop = (await search.boundingBox()).y;
  const listBounds = await list.boundingBox();
  await page.mouse.move(listBounds.x + 110, listBounds.y + 160);
  await page.mouse.wheel(0, 2500);
  await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  expect((await search.boundingBox()).y).toBe(searchTop);
  await expect(list.getByRole('columnheader', { name: 'Item number' })).toBeInViewport();
  await pick(products.at(-1).sku);
  await expect(names.first()).toHaveText(products.at(-1).name);
  await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBe(0);
  const serial = page.getByRole('textbox', { name: 'Add serial for ' + products.at(-1).name });
  const purchaseUrl = page.url();
  await serial.press('Alt+9');
  await expect(page).toHaveURL(purchaseUrl);
  await expect(serial).toBeFocused();
  await serial.fill('');
  await serial.pressSequentially('918468B05492AA21PGXA118846');
  await serial.press('Enter');
  const scanned = page.getByRole('button', { name: 'Remove serial 918468B05492AA21PGXA118846' });
  await expect(scanned).toBeVisible();
  await scanned.click();
  await serial.fill('hk-already-saved');
  await serial.press('Enter');
  await expect(page.getByText(/Serial already exists in Karvio for this product/)).toBeVisible();
  await expect(page.getByRole('spinbutton', { name: 'Quantity of ' + products.at(-1).name })).toHaveValue('0');
  await q(request, 'preturn.create', {
    purchase_id: priorPurchase.purchase.id,
    items: [{ purchase_item_id: priorPurchase.items[0].id, qty: 1, serials: ['HK-ALREADY-SAVED'] }],
    refund: { mode: 'adjust' }
  });
  await serial.fill('hk-already-saved');
  await serial.press('Enter');
  const removeReturnedSerial = page.getByRole('button', { name: 'Remove serial HK-ALREADY-SAVED' });
  await expect(removeReturnedSerial).toBeVisible();
  await removeReturnedSerial.click();
  for (const code of ['HK-2026-001', 'HK-2026-002']) {
    await serial.fill(code);
    await serial.press('Enter');
  }
  await expect(count).toHaveText('12 items');
  await expect(page.getByRole('spinbutton', { name: 'Quantity of ' + products.at(-1).name })).toHaveValue('2');
  await expect(numbers).toHaveText(Array.from({ length: 12 }, (_, index) => String(index + 1)));
  await page.getByRole('spinbutton', { name: 'Unit cost for ' + products.at(-1).name }).fill('850');
  await search.click();
  await page.getByRole('button', { name: 'Remove ' + products.at(-1).name }).click();
  await expect(count).toHaveText('11 items');
  await expect(numbers).toHaveText(Array.from({ length: 11 }, (_, index) => String(index + 1)));
});

test('purchase tree starts closed and toggles like POS with aligned controls', async ({ page }) => {
  await page.setViewportSize({ width: 1700, height: 930 });
  await page.addInitScript(({ endpoint, token }) => {
    localStorage.setItem('erp_api_config', JSON.stringify({ scriptUrl: endpoint }));
    localStorage.setItem('erp_token', token);
  }, { endpoint, token });
  await page.goto('/#/purchase-new');
  const toggle = page.getByRole('button', { name: 'Tree view', exact: true });
  const tree = page.getByRole('complementary', { name: 'Product tree' });
  const panel = page.locator('.purchase-tree-panel');
  const supplierPicker = page.getByRole('combobox', { name: 'Supplier', exact: true });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(tree).toHaveCount(0);
  await expect.poll(() => panel.evaluate((el) => el.clientWidth)).toBe(0);
  await supplierPicker.selectOption(supplier.id);
  const search = page.getByRole('combobox', { name: 'Search product' });
  await search.fill(product.sku);
  await search.press('Enter');
  await expect(page.locator('.purchase-item-count')).toHaveText('1 item');
  const supplierLeft = (await supplierPicker.boundingBox()).x;
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect.poll(() => panel.evaluate((el) => el.clientWidth)).toBeGreaterThan(250);
  const treeSearch = tree.getByRole('searchbox', { name: 'Search product tree' });
  const tops = await Promise.all([treeSearch, search, toggle, supplierPicker].map(async (control) => (await control.boundingBox()).y));
  expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(1);
  expect((await supplierPicker.boundingBox()).x).toBe(supplierLeft);
  await treeSearch.fill(product.sku);
  await expect(tree.getByRole('button', { name: 'Add ' + product.name })).toBeVisible();
  await toggle.click();
  await expect.poll(() => panel.evaluate((el) => el.clientWidth)).toBe(0);
  await expect(tree).toHaveCount(0);
  await toggle.click();
  await tree.getByRole('button', { name: 'Close product tree' }).click();
  await expect(toggle).toBeFocused();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');

  await page.setViewportSize({ width: 390, height: 850 });
  await toggle.click();
  await expect.poll(() => panel.evaluate((el) => el.clientHeight)).toBe(275);
  await expect(treeSearch).toBeInViewport();
  await toggle.click();
  await expect.poll(() => panel.evaluate((el) => el.clientHeight)).toBe(0);
});
