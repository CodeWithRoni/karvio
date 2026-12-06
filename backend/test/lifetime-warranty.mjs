// Lifetime warranty: product, POS sale, lookup, claims, Ending soon, import, warranty periods and supplier warranty.
import assert from 'node:assert/strict';
import {createRuntime} from '../../supabase/functions/karvio-api/runtime.mjs';
import schema from '../../supabase/functions/karvio-api/schema.json' with {type:'json'};
let state={revision:0,metadata:{properties:{},cache:{},privateSheets:{}},tables:Object.fromEntries(Object.keys(schema).map(n=>[n,[]])),requiresSetup:true};
function apply(r){if(r.response.ok){Object.assign(state.tables,structuredClone(r.changes));state.requiresSetup=false;}state.metadata=structuredClone(r.metadata);state.revision++;return r.response;}
apply(createRuntime(state).initialize({name:'Life owner',password:'life-owner-password-1'}));
function call(action,payload={},t=''){return apply(createRuntime(structuredClone(state)).execute({action,payload,token:t,request_id:crypto.randomUUID()}));}
const token=call('login',{username:'admin',password:'life-owner-password-1'}).data.token;
function q(a,p={},t=token){const r=call(a,p,t);assert.equal(r.ok,true,a+': '+r.error);return r.data;}
let checks=0;const ok=(c,m)=>{assert.ok(c,m);checks++;};
const boot=q('bootstrap'), cash=boot.accounts[0].id;
const ram=q('product.save',{name:'Life RAM',sale_price:3000,has_warranty:true,warranty_type:'serial',warranty_days:36500});
ok(ram.warranty_days===36500,'product saved as lifetime');
const pu=q('purchase.create',{items:[{product_id:ram.id,qty:2,cost:2000,serials:['LR-1','LR-2'],supplier_warranty_expiry:'9999-12-31'}],payments:[{account_id:cash,amount:4000}]});
const pd=q('purchase.detail',{id:pu.purchase.id});ok(pd.items[0].supplier_warranty_expiry==='9999-12-31','supplier warranty: lifetime');
const cu=q('customer.save',{name:'Life buyer',phones:'01711000077'});
const s=q('sale.create',{customer_id:cu.id,items:[{product_id:ram.id,qty:1,price:3000,serials:['LR-1']}],payments:[{account_id:cash,amount:3000}]});
ok(s.items[0].warranty_days===36500&&s.items[0].warranty_expiry>'2100','the sale keeps it with no real end');
const lk=q('warranty.lookup',{q:'LR-1'});const row=(lk.rows||lk)[0];
ok(row.lifetime===true&&row.in_warranty===true,'lookup: lifetime, in warranty');
ok(!q('warranty.ending',{days:90}).rows.some(r=>r.product==='Life RAM'),'never in Ending soon');
const cl=q('claim.create',{sale_id:s.sale.id,sale_item_id:s.items[0].id,serial:'LR-1',issue:'Not working'});ok((cl.claim||cl).in_warranty===true,'claim: in warranty');
const sh=q('history',{q:'LR-1'});ok(JSON.stringify(sh).includes('"lifetime":true'),'serial history: lifetime');
// warranty periods: "Lifetime" typed as days, and nothing above lifetime
const wp=q('master.save',{kind:'warranty_period',days:'lifetime',label:''});ok(q('bootstrap').warrantyPeriods.some(w=>w.days===36500&&w.label==='Lifetime'),'a Lifetime warranty period');
// a label starting with "Lifetime" makes it lifetime too, whatever the days; only one Lifetime period
const bad=(a,pl,re)=>{const r=call(a,pl,token);assert.equal(r.ok,false,a+' should fail');assert.match(r.error,re);};
bad('master.save',{kind:'warranty_period',days:1500,label:'Lifetime Warranty'},/A Lifetime warranty period already exists/);
const lifeRow=q('bootstrap').warrantyPeriods.find(w=>w.days===36500);
q('master.delete',{kind:'warranty_period',id:lifeRow.id});
q('master.save',{kind:'warranty_period',days:1500,label:'Lifetime Warranty'});
ok(q('bootstrap').warrantyPeriods.some(w=>w.days===36500&&w.label==='Lifetime Warranty')&&!q('bootstrap').warrantyPeriods.some(w=>w.days===1500),'1500 days + label "Lifetime Warranty" = lifetime');
const y3=q('master.save',{kind:'warranty_period',days:900,label:'3 Year Warranty'});
ok(q('bootstrap').warrantyPeriods.some(w=>w.days===900),'a normal period stays as days');
// import: "Lifetime" in the warranty days column
const plan=q('products.import.check',{rows:[{name:'Life SSD',sale_price:5000,warranty_days:'Lifetime',warranty_type:'invoice'}]});
ok(JSON.stringify(plan).includes('36500'),'import reads "Lifetime" as lifetime');
console.log('lifetime-warranty:',checks,'checks passed');
