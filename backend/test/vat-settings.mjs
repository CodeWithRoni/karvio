// Settings → Invoice → VAT: saved and checked; the public invoice gets the VAT keys; totals never change.
import assert from 'node:assert/strict';
import {createRuntime} from '../../supabase/functions/karvio-api/runtime.mjs';
import schema from '../../supabase/functions/karvio-api/schema.json' with {type:'json'};
let state={revision:0,metadata:{properties:{},cache:{},privateSheets:{}},tables:Object.fromEntries(Object.keys(schema).map(n=>[n,[]])),requiresSetup:true};
function apply(r){if(r.response.ok){Object.assign(state.tables,structuredClone(r.changes));state.requiresSetup=false;}state.metadata=structuredClone(r.metadata);state.revision++;return r.response;}
apply(createRuntime(state).initialize({name:'Vat owner',password:'vat-owner-password-123'}));
function call(action,payload={},t=''){return apply(createRuntime(structuredClone(state)).execute({action,payload,token:t,request_id:crypto.randomUUID()}));}
const token=call('login',{username:'admin',password:'vat-owner-password-123'}).data.token;
function q(a,p={},t=token){const r=call(a,p,t);assert.equal(r.ok,true,a+': '+r.error);return r.data;}
const bad=(a,p,re)=>{const r=call(a,p,token);assert.equal(r.ok,false,a+' should fail');assert.match(r.error,re);};
let checks=0;const ok=(c,m)=>{assert.ok(c,m);checks++;};

bad('settings.save',{values:{vat_enabled:'true'}},/Enter the VAT rate/);
bad('settings.save',{values:{vat_enabled:'true',vat_rate:'150'}},/between 0 and 100/);
bad('settings.save',{values:{vat_label:'x'.repeat(21)}},/too long/);
checks+=3;
let s=q('settings.save',{values:{vat_enabled:'true',vat_rate:'7.5',vat_label:'VAT',vat_bin:' 001234567-0101 ',vat_mode:'weird'}});
ok(s.vat_enabled==='true'&&s.vat_rate==='7.5'&&s.vat_bin==='001234567-0101'&&s.vat_mode==='always','saved and cleaned');
s=q('settings.save',{values:{vat_mode:'choose'}});ok(s.vat_mode==='choose'&&s.vat_rate==='7.5','mode alone keeps the rate');
s=q('settings.save',{values:{vat_enabled:'false',vat_rate:''}});ok(s.vat_enabled==='false'&&s.vat_rate==='','turn off and clear the rate');
q('settings.save',{values:{vat_enabled:'true',vat_rate:'5',vat_mode:'always'}});
// a sale keeps its total: VAT is inside the price
const cash=q('bootstrap').accounts[0].id;
const p=q('product.save',{name:'Vat item',service:true,sale_price:1050});
const cu=q('customer.save',{name:'Vat buyer',phones:'01700000001'});
const sale=q('sale.create',{customer_id:cu.id,items:[{product_id:p.id,qty:1,price:1050}],payments:[{account_id:cash,amount:1050}]});
ok(Number(sale.sale.total)===1050,'total unchanged by VAT');
const link=q('sale.link',{id:sale.sale.id});
const tok=String(link.url||'').split(/[#?\/=]/).filter(Boolean).pop();
const pub=call('invoice.public',{token:tok});
assert.equal(pub.ok,true,'public invoice: '+pub.error);{ok(pub.data.shop.vat_enabled==='true'&&pub.data.shop.vat_rate==='5','public invoice carries the VAT settings');}
console.log('vat-settings: '+checks+' checks ok');
