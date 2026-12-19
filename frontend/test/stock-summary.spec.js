import {test,expect} from '@playwright/test';
import fs from 'node:fs/promises';
import * as XLSX from 'xlsx';
import { xlsxTable } from './xlsxTable.js';
const endpoint='http://localhost:8787';let token,cash,router,old,group,category;
async function q(request,action,payload={}){const b=await(await request.post(endpoint,{data:{action,payload,token}})).json();expect(b.ok,b.error).toBe(true);return b.data;}
test.beforeAll(async({request})=>{
 token=(await q(request,'login',{username:'admin',password:'admin-pass-123'})).token;const boot=await q(request,'bootstrap');cash=boot.accounts[0].id;
 const day=boot.serverToday,date=n=>{const d=new Date(day+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10);};
 group=await q(request,'master.save',{kind:'group',name:'Networking preview'});category=await q(request,'master.save',{kind:'category',name:'Dual band',parent_id:group.id});const brand=await q(request,'master.save',{kind:'brand',name:'TP-Link preview'});
 await q(request,'account.entry',{kind:'deposit',account_id:cash,amount:100000,note:'Local screenshot fixture'});
 const supplier=await q(request,'supplier.save',{name:'Stock report supplier'});
 for(const [name,days,quantity,expiry] of [['TP-Link Archer C54 Router',400,8,15],['TP-Link Archer C64 Router',220,5,-4],['TP-Link Archer C6 Router',110,12,90],['TP-Link Archer C80 Router',30,20,null]]){
 const p=await q(request,'product.save',{name,category_id:group.id,subcategory_id:category.id,brand_id:brand.id,sale_price:1500,has_warranty:true,warranty_type:"invoice",warranty_days:365});const pur=await q(request,'purchase.create',{supplier_id:supplier.id,date:date(-days),items:[{product_id:p.id,qty:quantity,cost:1000,sale_price:1500,supplier_warranty_expiry:expiry===null?'':date(expiry)}],payments:[{account_id:cash,amount:quantity*1000}]});if(days===400){router=p;old=pur;}if(days===30)await q(request,'sale.create',{items:[{product_id:p.id,qty:2,price:1500}],payments:[{account_id:cash,amount:3000}],send_sms:false});
 }
});
test.beforeEach(async({page})=>{await page.addInitScript(({token,endpoint})=>{localStorage.setItem('erp_api_config',JSON.stringify({scriptUrl:endpoint}));localStorage.setItem('erp_token',token);},{token,endpoint});});
test('Product Summary links to filtered stock reports and offers calendar best-seller ranges',async({page,request})=>{
 await page.setViewportSize({width:1600,height:1000});await page.goto('/#/');const summary=page.getByRole('region',{name:'Product Summary'});await expect(summary).toBeVisible();await expect(summary.getByRole('link',{name:/In stock over 1 year/})).toContainText('8 pcs');const { product_summary_cost: costs } = await q(request, 'dashboard');
 for (const [key, title] of [['age3', /^In stock over 3 months/], ['age6', /^In stock over 6 months/], ['age12', /^In stock over 1 year/], ['expiring', /^Supplier warranty ending/], ['expired', /^Supplier warranty expired/]]) {
   const cost = costs[key].toLocaleString('en-IN', { minimumFractionDigits: costs[key] % 1 ? 2 : 0, maximumFractionDigits: 2 });
   await expect(summary.getByRole('link', { name: title })).toContainText('Purchase cost · Tk ' + cost);
 }
 await summary.scrollIntoViewIfNeeded();await page.screenshot({path:'../verification/stock-summary/dashboard-product-summary.png'});
 await summary.getByRole('link',{name:/Supplier warranty ending/}).click();await expect(page.getByRole('combobox',{name:'Report',exact:true})).toHaveValue('stock_summary');await expect(page.getByRole('combobox',{name:'Stock filter',exact:true})).toHaveValue('expiring');await expect(page.getByRole('cell',{name:router.name,exact:true})).toBeVisible();await page.getByRole('combobox',{name:'Product group',exact:true}).selectOption(group.id);await page.getByRole('combobox',{name:'Stock filter',exact:true}).selectOption('all');await expect(page.getByRole('cell',{name:'TP-Link Archer C80 Router',exact:true})).toBeVisible();await page.screenshot({path:'../verification/stock-summary/reports-stock-summary.png'});
 await page.getByRole('combobox',{name:'View',exact:true}).selectOption('lots');await expect(page.getByRole('columnheader',{name:'Supplier warranty expiry',exact:true})).toBeVisible();await page.screenshot({path:'../verification/stock-summary/reports-purchase-lots.png'});
 await page.goto('/#/');const top=page.locator('.top-products');await top.getByRole('tab',{name:'3 months',exact:true}).click();await expect(top).toContainText('preceding 2 calendar months');await top.getByRole('tab',{name:'6 months',exact:true}).click();await expect(top).toContainText('preceding 5 calendar months');await top.screenshot({path:'../verification/stock-summary/top-selling-periods.png'});
});
test('supplier expiry edits preserve purchase amounts and update the stock report',async({page,request})=>{
 await page.goto('/#/purchases');await page.getByRole('cell',{name:old.purchase.invoice_no,exact:true}).click();await expect(page.getByRole('dialog').getByText('Supplier warranty:').first()).toBeVisible();await expect(page.getByRole('button',{name:'Set supplier warranty',exact:true})).toHaveCount(0);const line=(await q(request,'purchase.detail',{id:old.purchase.id})).items[0];await q(request,'purchase.warranty',{item_id:line.id,expiry:'2099-01-01'});const after=await q(request,'purchase.detail',{id:old.purchase.id});expect(after.purchase.total).toBe(old.purchase.total);expect(after.items[0].supplier_warranty_expiry).toBe('2099-01-01');await page.goto('/#/reports?type=stock_summary&filter=expiring');await expect(page.getByRole('cell',{name:router.name,exact:true})).toHaveCount(0);
});
test('new purchases save an explicit supplier expiry',async({page})=>{
 await page.goto('/#/purchases');await page.evaluate(() => { location.hash = '#/purchase-new'; });await page.getByRole('combobox',{name:'Supplier',exact:true}).selectOption({label:'Stock report supplier'});const search=page.getByRole('combobox',{name:'Search product',exact:true});await search.fill(router.name);await search.press('Enter');await page.getByRole('spinbutton',{name:'Quantity of '+router.name,exact:true}).fill('1');await page.getByRole('spinbutton',{name:'Unit cost for '+router.name,exact:true}).fill('1000');await page.locator('.supplier-warranty-input summary').click();const lifetime=page.getByRole('checkbox',{name:/lifetime/i});await lifetime.click();await expect(lifetime).toBeChecked();await expect(lifetime).toHaveCSS('box-shadow','none');await expect(lifetime).toHaveCSS('width','13px');await page.screenshot({path:test.info().outputPath('purchase-lifetime.png')});await lifetime.click();await page.getByLabel('Supplier warranty expiry for '+router.name,{exact:true}).fill('2099-01-01');const saved=page.waitForResponse(r=>r.url().startsWith(endpoint) && r.request().postDataJSON()?.action==='purchase.create');await page.getByRole('button',{name:'Save purchase',exact:true}).click();const b=await(await saved).json();expect(b.ok,b.error).toBe(true);expect(b.data.items[0].supplier_warranty_expiry).toBe('2099-01-01');
});
test('stock summary fits a phone and keeps quantity units distinct',async({page})=>{
 await page.setViewportSize({width:390,height:844});await page.goto('/#/');const s=page.getByRole('region',{name:'Product Summary'});await expect(s).toBeVisible();await s.scrollIntoViewIfNeeded();expect(await s.evaluate(e=>e.scrollWidth<=e.clientWidth)).toBe(true);await s.screenshot({path:'../verification/stock-summary/product-summary-mobile.png'});await page.goto('/#/reports?type=stock_summary');await expect(page.getByRole('combobox',{name:'Stock filter',exact:true})).toBeVisible();await page.getByRole('combobox',{name:'View',exact:true}).selectOption('group');// phones show each row as a card: the column name is the label inside the card
 await expect(page.locator('.dt td[data-label="Product group"]').first()).toBeVisible();
});

test('Make Purchase uses the POS product tree and hides warranty fields where inapplicable', async ({ page, request }) => {
  await page.setViewportSize({ width: 1500, height: 800 });
  const product = await q(request, 'product.save', { name: 'Purchase tree accessory', category_id: group.id, subcategory_id: category.id, sale_price: 100 });
  await page.goto('/#/purchase-new');
  await page.getByRole('button', { name: 'Tree view', exact: true }).click();
  const tree = page.getByRole('complementary', { name: 'Product tree' });
  const bounds = await tree.boundingBox();
  expect(bounds.y + bounds.height).toBeCloseTo(800, 0);
  await page.getByRole('combobox', { name: 'Supplier', exact: true }).selectOption({ label: 'Stock report supplier' });
  const search = tree.getByRole('searchbox');
  await search.fill(product.name);
  await tree.getByRole('button', { name: 'Add ' + product.name, exact: true }).click();
  await expect(page.getByRole('spinbutton', { name: 'Quantity of ' + product.name, exact: true })).toHaveValue('1');
  await expect(page.locator('.supplier-warranty-input')).toHaveCount(0);
  await search.fill(router.name);
  await tree.getByRole('button', { name: 'Add ' + router.name, exact: true }).click();
  await expect(page.locator('.supplier-warranty-input')).toHaveCount(1);
  await page.setViewportSize({ width: 1500, height: 280 });
  await search.fill('Router');
  const list = tree.locator('.pos-tree-list');
  await expect.poll(() => list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  await list.evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await expect(search).toBeInViewport();
});

test('Stock Summary toggles current serial numbers on screen and in Excel', async ({ page, request }) => {
  const product = await q(request, 'product.save', {
    name: 'Stock report serial monitor', sale_price: 1200, has_warranty: true,
    warranty_type: 'serial', warranty_days: 365, category_id: group.id, subcategory_id: category.id
  });
  await q(request, 'purchase.create', {
    items: [{ product_id: product.id, qty: 3, cost: 800, serials: ['STOCK-SOLD', 'STOCK-0002', 'STOCK-0003'] }],
    payments: [{ account_id: cash, amount: 2400 }]
  });
  await q(request, 'sale.create', {
    items: [{ product_id: product.id, qty: 1, price: 1200, serials: ['STOCK-SOLD'] }],
    payments: [{ account_id: cash, amount: 1200 }], send_sms: false
  });

  await page.setViewportSize({ width: 1650, height: 900 });
  await page.goto('/#/reports?type=stock_summary&filter=in');
  await page.getByRole('combobox', { name: 'Product', exact: true }).selectOption(product.id);
  const view = page.getByRole('combobox', { name: 'Serial numbers', exact: true });
  const serialColumn = page.getByRole('columnheader', { name: 'Serial numbers', exact: true });
  const row = page.locator('tbody tr').filter({ hasText: product.name });
  await expect(view).toHaveValue('without');
  await expect(row).toBeVisible();
  await expect(serialColumn).toHaveCount(0);

  await view.selectOption('with');
  await expect(serialColumn).toBeVisible();
  await expect(row.locator('td[data-label="Serial numbers"]')).toHaveText('STOCK-0002, STOCK-0003');
  await expect(row.locator('td[data-label="Stock"]')).toHaveText('2');

  async function downloadRows() {
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Excel', exact: true }).click();
    const workbook = XLSX.read(await fs.readFile(await (await download).path()));
    return xlsxTable(XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]], { header: 1 }));
  }
  const withSerials = await downloadRows();
  const serialIndex = withSerials[0].indexOf('Serial numbers');
  expect(serialIndex).toBeGreaterThanOrEqual(0);
  expect(withSerials[1][serialIndex]).toBe('STOCK-0002, STOCK-0003');

  await view.selectOption('without');
  await expect(serialColumn).toHaveCount(0);
  expect((await downloadRows())[0]).not.toContain('Serial numbers');

  await page.getByRole('combobox', { name: 'View', exact: true }).selectOption('lots');
  const lotSerial = page.getByRole('columnheader', { name: 'Serial', exact: true });
  // No lot has a supplier warranty yet, so that empty column starts hidden; the Columns button lists it.
  await expect(page.getByRole('columnheader', { name: 'Supplier warranty expiry', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: /^Columns/ }).click();
  await page.getByRole('checkbox', { name: 'Supplier warranty expiry', exact: true }).check();
  await expect(page.getByRole('columnheader', { name: 'Supplier warranty expiry', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Reset to default' }).click();
  await page.keyboard.press('Escape');
  await expect(lotSerial).toHaveCount(0);
  await view.selectOption('with');
  await expect(lotSerial).toBeVisible();
  await expect(page.getByRole('cell', { name: 'STOCK-0002', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'STOCK-SOLD', exact: true })).toHaveCount(0);
});
test('Stock Summary: the Total row adds stock per unit',async({page})=>{
 await page.setViewportSize({width:1600,height:1000});
 await page.goto('/#/reports?type=stock_summary');
 await page.getByPlaceholder('Search this table').fill('TP-Link Archer C');
 const cells=page.locator('.dt tbody td[data-label="Stock"]');
 await expect(cells).toHaveCount(4);
 const sum=(await cells.allTextContents()).reduce((a,t)=>a+Number(t.replace(/[^\d.]/g,'')),0);
 expect(sum).toBeGreaterThan(0);
 const total=page.locator('.dt tfoot');
 await expect(total.locator('td[data-label="Stock"]')).toHaveText(`${sum} pcs`);
 await expect(total.locator('td[data-label="Available"]')).toHaveText(/\d+ pcs/);
});
