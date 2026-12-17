import { test, expect } from '@playwright/test';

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


test('Quick add scrolls independently with 60 best sellers, 60 recent and more favourites', async ({page,request})=>{
  test.setTimeout(120000);
  const products=[];
  for(const brand of ['ADATA','Transcend','Kingston','PNY','Apacer','SanDisk','Team','Lexar','HP','Samsung','Gigabyte','TwinMOS','Toshiba']){
    for(const model of ['USB 3.2 Flash Drive 64GB','Portable SSD 512GB','MicroSD Card 128GB','USB Flash Drive 32GB','DDR4 Memory 8GB']){
      const sale_price=[750,4250,1520,490,2200][products.length%5]+products.length*5;
      products.push(await call(request,'product.save',{name:brand+' '+model,sale_price}));
    }
  }
  const ids=products.map(p=>p.id);
  const sup=await call(request,'supplier.save',{name:'Quick picks '+Date.now()});
  await call(request,'purchase.create',{supplier_id:sup.id,items:products.map((p,i)=>({product_id:p.id,qty:5+i%23,cost:300,sale_price:p.sale_price})),payments:[]});
  await call(request,'sale.create',{items:products.map(p=>({product_id:p.id,qty:1,price:p.sale_price})),payments:[{account_id:cash,amount:products.reduce((n,p)=>n+p.sale_price,0)}]});
  expect(await call(request,'pos.picks')).toHaveLength(60);
  await page.addInitScript(ids=>{
    localStorage.setItem('karvio_pos_recent',JSON.stringify(ids.slice(0,60)));
    localStorage.setItem('karvio_pos_favourites',JSON.stringify(ids.slice(1)));
  },ids);
  await page.goto('/#/pos');
  const grid=page.locator('.qp-grid'), tiles=grid.locator('.qp-tile');
  await expect(tiles).toHaveCount(60);
  for(const [width,height] of [[1920,960],[1366,720],[1024,768],[390,844]]){
    await page.setViewportSize({width,height});
    await page.evaluate(()=>document.fonts.ready);
    const box=await page.locator('.qp-head').boundingBox();
    await grid.evaluate(el=>el.scrollTop=el.scrollHeight);
    await expect.poll(()=>grid.evaluate(el=>el.scrollTop)).toBeGreaterThan(0);
    expect((await page.locator('.qp-head').boundingBox()).y).toBeCloseTo(box.y);
    await grid.evaluate(el=>el.scrollTop=0);
    if(process.env.KARVIO_SHOTS) await page.screenshot({path:process.env.KARVIO_SHOTS+'/'+width+'.png',animations:'disabled'});
  }
  await page.setViewportSize({width:1366,height:768});
  await page.getByText('Recent',{exact:true}).click();
  await expect(tiles).toHaveCount(60);
  if(process.env.KARVIO_SHOTS) await page.screenshot({path:process.env.KARVIO_SHOTS+'/recent.png',animations:'disabled'});
  await grid.locator('.qp-star').first().click();
  await page.getByText('Favourites',{exact:true}).click();
  await expect(tiles).toHaveCount(65);
  await grid.evaluate(el=>el.scrollTop=el.scrollHeight);
  if(process.env.KARVIO_SHOTS) await page.screenshot({path:process.env.KARVIO_SHOTS+'/favourites.png',animations:'disabled'});
  await grid.locator('.qp-add').last().click();
  const recent=await page.evaluate(()=>JSON.parse(localStorage.getItem('karvio_pos_recent')));
  expect(recent).toEqual([ids[64],...ids.slice(0,59)]);
});
