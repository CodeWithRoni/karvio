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


test('campaign review, scheduling and opt-out',async ({page,request})=>{
  const {settings}=await call(request,'bootstrap');
  const name='Jamil Ahmed';
  await call(request,'customer.save',{name,phones:'017'+String(Date.now()).slice(-8)});
  try {
    await call(request,'settings.save',{values:{sms_enabled:'true',sms_url:'https://example.invalid/?to={number}&text={message}'}});
    for(const [i,n] of ['Nusrat Jahan','Tanvir Hasan','Farhana Islam','Mithila Rahman','Shahadat Hossain'].entries()){
      await call(request,'customer.save',{name:n,phones:'018'+String(Date.now()+i).slice(-8)});
    }
    await page.goto('/#/sms-campaign');
    await page.getByPlaceholder('Search name, phone or address').fill(name);
    await page.locator('.cmp-scroll label').first().click();
    await page.locator('.campaign textarea').fill('Happy New Year!');
    await expect(page.locator('.cmp-preview')).toContainText(name);
    await page.getByPlaceholder('Search name, phone or address').fill('');
    await page.getByPlaceholder('Enter rate').fill('0.35');
    await page.locator('.campaign textarea').fill('Happy New Year! Wishing you and your family good health and happiness.');
    await page.getByText('SMS preview',{exact:true}).click();
    await page.getByText('SMS Campaign',{exact:true}).first().scrollIntoViewIfNeeded();
    await expect(page.getByText('Review & send',{exact:true})).toBeEnabled();
    for (const width of [1366,390]) {
      await page.setViewportSize({width,height:900});
      await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      if(process.env.KARVIO_SHOTS) {
        await page.setViewportSize({width,height:width===390?1700:1030});
        await page.waitForTimeout(650);
        await page.screenshot({animations:'disabled',path:process.env.KARVIO_SHOTS+'/'+width+'.png'});
      }
    }
    await page.locator('.campaign input[type=datetime-local]').fill('2099-01-01T08:00');
    await page.getByText('Review & schedule',{exact:true}).click();
    await page.getByRole('button',{name:'Schedule SMS',exact:true}).click();
    await page.locator('.campaign summary').filter({hasText:'Happy New Year!'}).first().click();
    await expect(page.locator('.campaign')).toContainText('pending');
    await page.getByText('Cancel pending',{exact:true}).click();
    await page.getByRole('button',{name:'Cancel pending messages'}).click();
    await expect(page.locator('.campaign')).toContainText('cancelled');
  } finally {
    await call(request,'settings.save',{values:{sms_enabled:settings.sms_enabled||'false',sms_url:settings.sms_url||''}});
  }
});
