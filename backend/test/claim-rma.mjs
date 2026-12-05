// Warranty claims → supplier RMA: who sold us the unit (by serial, else the last purchase) and days at the vendor.
import assert from 'node:assert/strict';
import {createRuntime} from '../../supabase/functions/karvio-api/runtime.mjs';
import schema from '../../supabase/functions/karvio-api/schema.json' with {type:'json'};
let state={revision:0,metadata:{properties:{},cache:{},privateSheets:{}},tables:Object.fromEntries(Object.keys(schema).map(n=>[n,[]])),requiresSetup:true};
function apply(r){if(r.response.ok){Object.assign(state.tables,structuredClone(r.changes));state.requiresSetup=false;}state.metadata=structuredClone(r.metadata);state.revision++;return r.response;}
apply(createRuntime(state).initialize({name:'Rma owner',password:'rma-owner-password-123'}));
function call(action,payload={},t=''){return apply(createRuntime(structuredClone(state)).execute({action,payload,token:t,request_id:crypto.randomUUID()}));}
const token=call('login',{username:'admin',password:'rma-owner-password-123'}).data.token;
function q(a,p={},t=token){const r=call(a,p,t);assert.equal(r.ok,true,a+': '+r.error);return r.data;}
let checks=0;const ok=(c,m)=>{assert.ok(c,m);checks++;};
const cash=q('bootstrap').accounts[0].id;
const a=q('supplier.save',{name:'Alpha Dist'}),b=q('supplier.save',{name:'Beta Trade'});
const sp=q('product.save',{name:'Rma router',sale_price:2000,has_warranty:true,warranty_type:'serial',warranty_days:365});
const np=q('product.save',{name:'Rma mouse',sale_price:300,has_warranty:true,warranty_type:'invoice',warranty_days:180});
q('purchase.create',{supplier_id:a.id,items:[{product_id:sp.id,qty:1,cost:1500,serials:['RMA-A1']},{product_id:np.id,qty:2,cost:200}],payments:[{account_id:cash,amount:1900}]});
q('purchase.create',{supplier_id:b.id,items:[{product_id:sp.id,qty:1,cost:1500,serials:['RMA-B1']},{product_id:np.id,qty:2,cost:200}],payments:[{account_id:cash,amount:1900}]});
const s=q('sale.create',{items:[{product_id:sp.id,qty:1,price:2000,serials:['RMA-A1']},{product_id:np.id,qty:1,price:300}],payments:[{account_id:cash,amount:2300}]});
const c1=q('claim.create',{sale_id:s.sale.id,sale_item_id:s.items.find(i=>i.product_id===sp.id).id,serial:'RMA-A1',issue:'No power'});
const c2=q('claim.create',{sale_id:s.sale.id,sale_item_id:s.items.find(i=>i.product_id===np.id).id,issue:'Click broken'});
let list=q('claims.list',{status:'open'});
let x1=list.find(c=>c.id===c1.id),x2=list.find(c=>c.id===c2.id);
ok(x1.supplier_name==='Alpha Dist'&&x1.supplier_from==='serial','serial → the supplier of that serial (not the last purchase)');
ok(x2.supplier_name==='Beta Trade'&&x2.supplier_from==='last_purchase','no serial → last purchase supplier');
ok(x1.sent_date===''&&x1.days_at_vendor==='','pending: not at a vendor');
q('claim.update',{id:c1.id,status:'Sent to Vendor',vendor:'Alpha Dist',note:''});
x1=q('claims.list',{status:'Sent to Vendor'}).find(c=>c.id===c1.id);
ok(/^\d{4}-\d{2}-\d{2}$/.test(x1.sent_date)&&x1.days_at_vendor===0&&x1.vendor==='Alpha Dist','sent today → 0 days at vendor');
q('claim.update',{id:c1.id,status:'Repaired',vendor:'Alpha Dist',note:''});
x1=q('claims.list',{status:'open'}).find(c=>c.id===c1.id);
ok(x1.sent_date===''&&x1.days_at_vendor==='','back from vendor: no longer counted');
console.log('claim-rma: '+checks+' checks ok');
