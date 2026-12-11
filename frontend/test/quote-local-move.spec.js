import {test,expect} from '@playwright/test';
const endpoint='http://localhost:8787';let token,userId;
async function call(request,action,payload={}){const r=await request.post(endpoint,{data:{action,payload,token}});const b=await r.json();expect(b.ok,b.error).toBe(true);return b.data;}
test.beforeAll(async({request})=>{const r=await call(request,'login',{username:'admin',password:'admin-pass-123'});token=r.token;userId=r.user.id;});

test('old quotations kept on this device move to the server; one that could not be sent stays for next time',async({page,request})=>{
 const key=`erp_quotes:${encodeURIComponent(endpoint)}:${encodeURIComponent(userId)}`;
 const old=[{kind:'pc',meta:{customer:'Local Move A',title:'Old A'},lines:[{group:'Processor',name:'CPU A',qty:1,price:1000}],date:'2026-11-01'},
  {kind:'pc',meta:{customer:'Local Move B',title:'Old B'},lines:[{group:'Processor',name:'CPU B',qty:1,price:2000}],date:'2026-11-02'}];
 await page.addInitScript(({endpoint,token,key,old})=>{if(sessionStorage.getItem('seeded'))return;sessionStorage.setItem('seeded','1');localStorage.setItem('erp_api_config',JSON.stringify({scriptUrl:endpoint}));localStorage.setItem('erp_token',token);localStorage.setItem(key,JSON.stringify(old));},{endpoint,token,key,old});
 // The network drops for quotation B only.
 let blocked=0;
 await page.route(endpoint+'/**',async(route)=>{const b=route.request().postData()||'';if(b.includes('"quote.save"')&&b.includes('Local Move B')){blocked++;return route.abort('internetdisconnected');}return route.continue();});
 await page.route(endpoint,async(route)=>{const b=route.request().postData()||'';if(b.includes('"quote.save"')&&b.includes('Local Move B')){blocked++;return route.abort('internetdisconnected');}return route.continue();});
 await page.goto('/#/quotation');
 await expect(page.getByText(/1 quotation saved on this device is now on the server/)).toBeVisible();
 expect(blocked).toBeGreaterThan(0);
 const left=await page.evaluate((key)=>JSON.parse(localStorage.getItem(key)||'[]'),key);
 expect(left.map(q=>q.meta.customer)).toEqual(['Local Move B']);
 expect(left[0]._tries).toBe(1);
 // Next visit with the network back: B moves too and nothing is left on the device.
 await page.unrouteAll({behavior:'ignoreErrors'});
 await page.reload();
 await expect(page.getByText(/1 quotation saved on this device is now on the server/)).toBeVisible();
 expect(await page.evaluate((key)=>localStorage.getItem(key),key)).toBeNull();
 const list=await call(request,'quotes.list');
 for(const n of ['Local Move A','Local Move B'])expect(list.filter(q=>JSON.stringify(q).includes(n)).length,n).toBe(1);
});
