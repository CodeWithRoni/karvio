// IMEI for mobile phone shops: Settings tick, "IMEI (mobile)" products, purchase checks (15 digits + Luhn, no repeats,
// not already in the shop), IMEI 2 kept beside IMEI 1, either IMEI finds the phone (POS scan, lookup, history, claims),
// edit / cancel of the purchase, and turning the tick off keeps the IMEIs.
import assert from 'node:assert/strict';
import {createRuntime} from '../../supabase/functions/karvio-api/runtime.mjs';
import schema from '../../supabase/functions/karvio-api/schema.json' with {type:'json'};
let state={revision:0,metadata:{properties:{},cache:{},privateSheets:{}},tables:Object.fromEntries(Object.keys(schema).map(n=>[n,[]])),requiresSetup:true};
function apply(r){if(r.response.ok){Object.assign(state.tables,structuredClone(r.changes));state.requiresSetup=false;}state.metadata=structuredClone(r.metadata);state.revision++;return r.response;}
apply(createRuntime(state).initialize({name:'Phone owner',password:'phone-owner-password-1'}));
function call(action,payload={},t=''){return apply(createRuntime(structuredClone(state)).execute({action,payload,token:t,request_id:crypto.randomUUID()}));}
const token=call('login',{username:'admin',password:'phone-owner-password-1'}).data.token;
function q(a,p={},t=token){const r=call(a,p,t);assert.equal(r.ok,true,a+': '+r.error);return r.data;}
let checks=0;const ok=(c,m)=>{assert.ok(c,m);checks++;};
const bad=(a,pl,re,t=token)=>{const r=call(a,pl,t);assert.equal(r.ok,false,a+' should fail: '+JSON.stringify(pl).slice(0,120));assert.match(r.error,re);checks++;};
const luhn=(s14)=>{let t=0;for(let i=0;i<14;i++){let d=+s14[i];if(i%2){d*=2;if(d>9)d-=9;}t+=d;}return s14+((10-t%10)%10);};
const I=['35467812345670','35467812345688','35467812345696','35467812345704','86123405678910','86123405678928','86123405678936','86123405678944'].map(luhn);
const wrong=I[0].slice(0,14)+((+I[0][14]+1)%10);
const boot=q('bootstrap'),cash=boot.accounts[0].id;

// Off by default: no product can be IMEI.
ok(boot.settings.imei_on!=='true','IMEI is off by default');
bad('product.save',{name:'Phone A',has_warranty:true,warranty_type:'serial',warranty_days:365,imei:true},/Mobile phone shop/);
q('settings.save',{values:{imei_on:true}});
ok(q('settings.get').imei_on==='true','Settings: Mobile phone shop — use IMEI is on');
const phone=q('product.save',{name:'Galaxy A15',has_warranty:true,warranty_type:'serial',warranty_days:365,imei:true});
const plain=q('product.save',{name:'Router X',has_warranty:true,warranty_type:'serial',warranty_days:365});
ok(q('products.list').find(p=>p.id===phone.id).imei===true,'product list marks the IMEI product');
ok(!q('products.list').find(p=>p.id===plain.id).imei,'a normal serial product is not IMEI');
bad('product.save',{name:'Cable',has_warranty:false,imei:true},/IMEI \(mobile\) needs serial tracking/);

// Purchase checks.
const sup=q('supplier.save',{name:'Phone supplier'});
const buy=(items)=>({supplier_id:sup.id,items,payments:[{account_id:cash,amount:0}]});
const line=(sers,imei2,extra={})=>({product_id:phone.id,qty:sers.length,cost:15000,sale_price:18000,serials:sers,imei2,...extra});
bad('purchase.create',buy([line([wrong],{})]),/not a valid IMEI/);
bad('purchase.create',buy([line(['12345'],{})]),/not a valid IMEI/);
bad('purchase.create',buy([line([I[0]],{[I[0]]:wrong})]),/IMEI 2 .* not a valid IMEI/);
bad('purchase.create',buy([line([I[0]],{[I[0]]:I[0]})]),/cannot be the same/);
bad('purchase.create',buy([line([I[0],I[2]],{[I[0]]:I[1],[I[2]]:I[1]})]),/entered twice/);
bad('purchase.create',buy([line([I[0],I[2]],{[I[0]]:I[2]})]),/entered twice/);
const pu=q('purchase.create',buy([line([I[0],I[2],I[4]],{[I[0]]:I[1],[I[2]]:I[3],[I[4]]:''})]));
ok(pu.items[0].qty===3,'three phones bought');
const pd=q('purchase.detail',{id:pu.purchase.id});
ok(pd.imei2[I[0]]===I[1]&&pd.imei2[I[2]]===I[3]&&!pd.imei2[I[4]],'purchase detail: IMEI 2 of each phone (single SIM has none)');
// already in the shop, as IMEI 1 or IMEI 2
bad('purchase.create',buy([line([I[1]],{})]),/IMEI 2 of another phone/);
bad('purchase.create',buy([line([I[6]],{[I[6]]:I[2]})]),/IMEI 1 of another phone/);
bad('purchase.create',buy([line([I[6]],{[I[6]]:I[3]})]),/IMEI 2 of another phone/);
bad('purchase.create',buy([line([I[0]],{})]),/already exists|already/);
const chk=q('imei.check',{imeis:[I[0],I[3],I[7]]});
ok(chk.used[I[0]]&&chk.used[I[3]]&&!chk.used[I[7]],'imei.check: which IMEIs are already phones in the shop');
// Settings never show the IMEI 2 store; the list of IMEI products is a normal setting.
ok(!Object.keys(q('settings.get')).some(k=>k.startsWith('imei2_')),'IMEI 2 store is hidden from settings');

// Either IMEI finds the phone.
const f1=q('serials.find',{serial:I[3]});
ok(f1.serial===I[2]&&f1.product_id===phone.id&&f1.imei2===I[3],'POS scan of IMEI 2 finds the phone (IMEI 1 is its serial)');
const sl=q('serials.list',{product_id:phone.id,status:'in_stock'});
ok(sl.find(x=>x.serial===I[0]).imei2===I[1]&&!sl.find(x=>x.serial===I[4]).imei2,'serial picker gets IMEI 2');
const cu=q('customer.save',{name:'Phone buyer',phones:'01711000088'});
const s=q('sale.create',{customer_id:cu.id,items:[{product_id:phone.id,qty:1,price:18000,serials:[f1.serial]}],payments:[{account_id:cash,amount:18000}]});
const sd=q('sale.detail',{id:s.sale.id});
ok(sd.imei2&&sd.imei2[I[2]]===I[3],'invoice: IMEI 1 + IMEI 2');
const link=q('sale.link',{id:s.sale.id});
const tok=String(link.url).split(/[/#=?]/).pop();
const pub=call('invoice.public',{token:tok});assert.equal(pub.ok,true,pub.error);ok(pub.data.imei2&&pub.data.imei2[I[2]]===I[3],'customer link shows IMEI 2');
const lk=q('warranty.lookup',{q:I[3]});const row=(lk.rows||lk)[0];
ok(row&&row.serial===I[2]&&row.imei2===I[3],'warranty lookup by IMEI 2');
const hs=q('history',{q:I[3]});
ok(hs.kind==='serial'&&hs.summary.serial===I[2]&&hs.summary.imei2===I[3],'advanced search by IMEI 2');
const cl=q('claim.create',{sale_id:s.sale.id,sale_item_id:s.items[0].id,serial:I[2],issue:'No signal'});
ok((cl.claim||cl).imei2===I[3],'claim slip gets IMEI 2');
ok(q('claims.list',{q:I[3]}).some(c=>c.serial===I[2]&&c.imei2===I[3]),'claims list: search and show IMEI 2');

// Edit the purchase: phones without imei2 sent keep theirs; a corrected IMEI 2 replaces it.
const p2=q('purchase.create',buy([line([I[6]],{[I[6]]:''})]));
q('purchase.edit',{id:p2.purchase.id,password:'phone-owner-password-1',items:[line([I[6]],{[I[6]]:I[7]})],payments:[{account_id:cash,amount:0}]});
ok(q('serials.find',{serial:I[7]}).serial===I[6],'edit adds the IMEI 2');
const p2d=q('purchases.list',{}).find?.(x=>x.invoice_no===p2.purchase.invoice_no);
const p2id=(p2d&&p2d.id)||q('purchase.detail',{id:p2.purchase.invoice_no}).purchase.id;
q('purchase.edit',{id:p2id,password:'phone-owner-password-1',items:[{product_id:phone.id,qty:1,cost:15500,sale_price:18000,serials:[I[6]]}],payments:[{account_id:cash,amount:0}]});
ok(q('serials.find',{serial:I[7]}).serial===I[6],'edit without IMEI 2 keeps the saved one');
// Cancel: the IMEIs are free again for a correct entry.
const p2now=q('purchase.detail',{id:p2.purchase.invoice_no}).purchase.id;
q('reverse',{type:'purchase',id:p2now,reason:'wrong supplier',password:'phone-owner-password-1'});
const p3=q('purchase.create',buy([line([I[6]],{[I[6]]:I[7]})]));
ok(p3.items[0].qty===1,'cancelled phone can be bought again with the same IMEIs');

// Turning the tick off keeps every IMEI; the product stays as it was.
q('settings.save',{values:{imei_on:false}});
ok(q('settings.get').imei_on!=='true','IMEI turned off');
ok(q('serials.find',{serial:I[1]}).serial===I[0],'IMEIs already saved still work');
ok(q('sale.detail',{id:s.sale.id}).imei2[I[2]]===I[3],'old invoice still shows IMEI 2');
bad('product.save',{name:'Phone B',has_warranty:true,warranty_type:'serial',warranty_days:365,imei:true},/Mobile phone shop/);
// Only an admin changes the shop type.
q('user.save',{name:'Seller',username:'seller1',password:'seller-pass-1234',role:'manager',active:true});
const st=call('login',{username:'seller1',password:'seller-pass-1234'}).data.token;
const r=call('settings.save',{values:{imei_on:true}},st);ok(r.ok===false,'staff cannot change the shop type');
console.log('imei:',checks,'checks passed');
