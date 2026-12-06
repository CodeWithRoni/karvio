// VAT tick saved with the sale: POS tick, detail / list / public link show it, edit keeps it, admin toggle, filters.
import assert from 'node:assert/strict';
import {createRuntime} from '../../supabase/functions/karvio-api/runtime.mjs';
import schema from '../../supabase/functions/karvio-api/schema.json' with {type:'json'};
let state={revision:0,metadata:{properties:{},cache:{},privateSheets:{}},tables:Object.fromEntries(Object.keys(schema).map(n=>[n,[]])),requiresSetup:true};
function apply(r){if(r.response.ok){Object.assign(state.tables,structuredClone(r.changes));state.requiresSetup=false;}state.metadata=structuredClone(r.metadata);state.revision++;return r.response;}
apply(createRuntime(state).initialize({name:'Vat owner',password:'vat-owner-password-1'}));
function call(action,payload={},t=''){return apply(createRuntime(structuredClone(state)).execute({action,payload,token:t,request_id:crypto.randomUUID()}));}
const token=call('login',{username:'admin',password:'vat-owner-password-1'}).data.token;
function q(a,p={},t=token){const r=call(a,p,t);assert.equal(r.ok,true,a+': '+r.error);return r.data;}
const bad=(a,p,re,t=token)=>{const r=call(a,p,t);assert.equal(r.ok,false,a+' should fail');assert.match(r.error,re);};
let checks=0;const ok=(c,m)=>{assert.ok(c,m);checks++;};
const cash=q('bootstrap').accounts[0].id;
q('settings.save',{values:{vat_enabled:'true',vat_rate:'5',vat_mode:'choose'}});
const pr=q('product.save',{name:'Vat item',sale_price:1050});
q('purchase.create',{items:[{product_id:pr.id,qty:5,cost:500}],payments:[{account_id:cash,amount:2500}]});
const cu=q('customer.save',{name:'Vat buyer',phones:'01711000009'});
const a=q('sale.create',{customer_id:cu.id,items:[{product_id:pr.id,qty:1,price:1050}],payments:[{account_id:cash,amount:1050}],vat:true});
const b=q('sale.create',{items:[{product_id:pr.id,qty:1,price:1050}],payments:[{account_id:cash,amount:1050}]});
ok(a.vat===true&&b.vat===false,'the POS tick is saved with the sale');
ok(q('sale.detail',{id:a.sale.id}).vat===true,'detail says VAT');
let list=q('sales.list',{});ok(list.find(x=>x.id===a.sale.id).vat===true&&!list.find(x=>x.id===b.sale.id).vat,'list marks VAT invoices');
ok(q('sales.list',{vat_only:true}).length===1,'VAT invoices only');
ok(q('reports',{type:'sales',group:'invoice',vat_only:true,status:'active'}).rows.length===1,'sales report: VAT invoices only');
ok(q('sale.detail',{id:a.sale.id}).sale.total===1050&&q('sale.detail',{id:a.sale.id}).sale.paid===1050,'totals unchanged');
ok(!Object.keys(q('settings.get')).some(k=>k.startsWith('svat_')),'marks are not in settings');
// customer link
const link=q('sale.link',{id:a.sale.id});const tok=link.url.split('/').pop();
ok(q('invoice.public',{token:tok},'').vat===true,'the customer link shows VAT');
// edit keeps the mark (admin password)
const ed=q('sale.edit',{id:a.sale.id,password:'vat-owner-password-1',customer_id:cu.id,items:[{product_id:pr.id,qty:1,price:1000}],payments:[{account_id:cash,amount:1000}]});
ok(ed.vat===true&&q('sale.detail',{id:ed.sale.id}).vat===true&&q('sales.list',{vat_only:true}).length===1,'the edited invoice stays a VAT invoice');
// edit with the POS tick: off, then on again
let e2=q('sale.edit',{id:ed.sale.id,password:'vat-owner-password-1',customer_id:cu.id,items:[{product_id:pr.id,qty:1,price:1000}],payments:[{account_id:cash,amount:1000}],vat:false});
ok(e2.vat===false&&q('sales.list',{vat_only:true}).length===0,'edit with the tick off removes the mark');
e2=q('sale.edit',{id:e2.sale.id,password:'vat-owner-password-1',customer_id:cu.id,items:[{product_id:pr.id,qty:1,price:1000}],payments:[{account_id:cash,amount:1000}],vat:true});
ok(e2.vat===true&&q('sale.detail',{id:e2.sale.id}).vat===true,'edit with the tick on adds it');
// exchange of a VAT invoice: the new invoice is a VAT invoice
const pr2=q('product.save',{name:'Vat item 2',sale_price:1050});
q('purchase.create',{items:[{product_id:pr2.id,qty:2,cost:500}],payments:[{account_id:cash,amount:1000}]});
const x=q('sale.exchange',{sale_id:e2.sale.id,items:[{sale_item_id:e2.items[0].id,qty:1}],replacement:[{product_id:pr2.id,qty:1,price:1000}],account_id:cash,payments:[]});
ok(q('sales.list',{vat_only:true}).length===2,'the exchange invoice is a VAT invoice too');
// admin toggle; staff cannot
let d=q('sale.vat',{id:b.sale.id,vat:true});ok(d.vat===true,'admin turns it on later');
d=q('sale.vat',{id:b.sale.id,vat:false});ok(d.vat===false,'and off');
ok(state.tables.AuditLog.filter(r=>(r.action||r[3])==='sale_vat'||JSON.stringify(r).includes('sale_vat')).length===2,'written in the activity log');
q('user.save',{name:'Seller',username:'seller',password:'seller-password-1',role:'sales',phone:'01712000020',active:true});
const st=call('login',{username:'seller',password:'seller-password-1'}).data.token;
bad('sale.vat',{id:b.sale.id,vat:true},/Only an admin/,st);
console.log('sale-vat:',checks,'checks passed');
