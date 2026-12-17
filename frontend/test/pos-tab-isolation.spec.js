import { test, expect } from '@playwright/test';
const endpoint = 'http://localhost:8787';
let token;
async function call(request, action, payload = {}) {
  const b = await (await request.post(endpoint, { data: { action, payload, token } })).json();
  expect(b.ok, b.error).toBe(true); return b.data;
}
test.beforeAll(async ({ request }) => { token = (await call(request, 'login', { username: 'admin', password: 'admin-pass-123' })).token; });
const load = (page) => page.evaluate(async () => (await import('/src/lib/posDraft.js')).loadPosDraft());
const save = (page, draft) => page.evaluate(async d => (await import('/src/lib/posDraft.js')).savePosDraft(d), draft);
const settings = async page => { await page.goto('/#/settings'); await expect(page.getByRole('heading', {name:'Settings',exact:true})).toBeVisible(); };
const seed = async (context) => context.addInitScript(({endpoint,token})=>{localStorage.setItem('erp_api_config',JSON.stringify({scriptUrl:endpoint}));localStorage.setItem('erp_token',token);},{endpoint,token});
test('new and opener-cloned tabs are blank; refresh retains each draft; shared holds and reset stay scoped', async ({page,context}) => {
  await seed(context);
  await settings(page);
  const a={cart:[{product_id:'A'}],customerId:'a',discount:'5',paysRaw:[{account_id:'cash',amount:'15'}],payTouched:true};
  const b={cart:[{product_id:'B'}],customerId:'b',discount:'9',paysRaw:[{account_id:'cash',amount:'25'}],payTouched:true};
  await save(page,a);
  const second=await context.newPage(); await settings(second); expect(await load(second)).toBeNull();
  await save(second,b);
  // window.open copies sessionStorage on same-origin opener navigation (the duplicate-tab hazard).
  const opened=page.waitForEvent('popup'); await page.evaluate(()=>window.open(location.href,'_blank')); const clone=await opened;
  await expect(clone.getByRole('heading',{name:'Settings',exact:true})).toBeVisible(); expect(await load(clone)).toBeNull();
  expect(await load(page)).toEqual(a); expect(await load(second)).toEqual(b);
  await page.reload(); await expect(page.getByRole('heading',{name:'Settings',exact:true})).toBeVisible(); expect(await load(page)).toEqual(a);
  await save(second,{cart:[]}); expect(await load(page)).toEqual(a);
  await page.evaluate(async()=>{const d=await import('/src/lib/posDraft.js');await d.updateHolds(list=>[{id:'tab-hold'},...list]);});
  expect(await second.evaluate(async()=> (await import('/src/lib/posDraft.js')).loadHolds())).toContainEqual({id:'tab-hold'});
  await second.evaluate(async()=>{const d=await import('/src/lib/posDraft.js');await d.updateHolds(list=>list.filter(h=>h.id!=='tab-hold'));});
  expect(await page.evaluate(async()=> (await import('/src/lib/posDraft.js')).loadHolds())).not.toContainEqual({id:'tab-hold'});
  await second.evaluate(async()=> (await import('/src/lib/shopStorage.js')).clearShopDrafts()); expect(await load(page)).toBeNull();
  await clone.close(); await second.close();
});
test('actual POS starts blank in another tab and clear cart stays in that tab', async ({page,context,request})=>{
  await seed(context);
  const stamp=Date.now();
  const p=await call(request,'product.save',{name:'Tab sale '+stamp,service:true,sale_price:100});
  const q=await call(request,'product.save',{name:'Other tab sale '+stamp,service:true,sale_price:200});
  await page.goto('/#/pos'); await page.getByRole('combobox',{name:'Search product'}).fill(p.name); await page.keyboard.press('Enter');
  await expect(page.locator('.cart tbody tr',{hasText:p.name})).toBeVisible();
  const second=await context.newPage(); await second.goto('/#/pos'); await expect(second.getByRole('combobox',{name:'Search product'})).toBeVisible();
  await expect(second.locator('.cart tbody tr')).toHaveCount(0);
  await second.getByRole('combobox',{name:'Search product'}).fill(q.name); await second.keyboard.press('Enter');
  await expect(second.locator('.cart tbody tr',{hasText:q.name})).toBeVisible();
  await second.getByRole('button',{name:/Clear cart/i}).click(); await second.getByRole('dialog',{name:'Clear the cart?'}).getByRole('button',{name:'Delete',exact:true}).click();
  await expect(second.locator('.cart tbody tr')).toHaveCount(0); await expect(page.locator('.cart tbody tr',{hasText:p.name})).toBeVisible();
  await page.reload(); await expect(page.locator('.cart tbody tr',{hasText:p.name})).toBeVisible(); await second.close();
});

test('another tab resumes the exact cash received, including change', async ({page,context,request}) => {
  await seed(context);
  const product = await call(request, 'product.save', {name: 'Cash hold '+Date.now(), service: true, sale_price: 100});
  const second = await context.newPage();
  await Promise.all([page.goto('/#/pos'), second.goto('/#/pos')]);
  const search = page.getByRole('combobox', {name: 'Search product'});
  await search.fill(product.name);
  await search.press('Enter');
  const amount = tab => tab.locator('.paysplit-row input[aria-label="Amount"]').first();
  await expect(amount(page)).toHaveValue('100');
  await amount(page).fill('150');
  await page.getByRole('button', {name:'Hold', exact:true}).click();
  await second.getByRole('button', {name:/^Held · 1/}).click();
  await second.getByRole('button', {name:'Resume', exact:true}).click();
  await expect(amount(second)).toHaveValue('150');
  await expect(page.getByRole('button', {name:/^Held/})).toBeDisabled();
});
