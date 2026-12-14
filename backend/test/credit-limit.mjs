// Customer credit limits: only an Administrator sets, raises, lowers or removes them; a sale that takes the customer's due
// above the limit is refused for managers and staff (POS, edit, service bill), an Administrator may go on with
// credit_override; payments and lowering edits are never refused; the list shows the limit; every change is logged.
import assert from 'node:assert/strict';
import {createRuntime} from '../../supabase/functions/karvio-api/runtime.mjs';
import schema from '../../supabase/functions/karvio-api/schema.json' with {type:'json'};
let state={revision:0,metadata:{properties:{},cache:{},privateSheets:{}},tables:Object.fromEntries(Object.keys(schema).map(n=>[n,[]])),requiresSetup:true};
function apply(r){if(r.response.ok){Object.assign(state.tables,structuredClone(r.changes));state.requiresSetup=false;}state.metadata=structuredClone(r.metadata);state.revision++;return r.response;}
apply(createRuntime(state).initialize({name:'Owner',password:'owner-password-12'}));
function call(action,payload={},t=''){return apply(createRuntime(structuredClone(state)).execute({action,payload,token:t,request_id:crypto.randomUUID()}));}
const admin=call('login',{username:'admin',password:'owner-password-12'}).data.token;
function q(a,p={},t=admin){const r=call(a,p,t);assert.equal(r.ok,true,a+': '+r.error);return r.data;}
let checks=0;const ok=(c,m)=>{assert.ok(c,m);checks++;};
const bad=(a,pl,re,t=admin)=>{const r=call(a,pl,t);assert.equal(r.ok,false,a+' should fail');assert.match(r.error,re);checks++;return r.error;};
const cash=q('bootstrap').accounts[0].id;
q('user.save',{name:'Manager Mim',username:'mim',role:'manager',password:'mim-password-123'});
const mgr=call('login',{username:'mim',password:'mim-password-123'}).data.token;
const tea=q('product.save',{name:'Mouse',sale_price:1000,cost_price:600});
q('purchase.create',{supplier_id:q('supplier.save',{name:'Sup'}).id,items:[{product_id:tea.id,qty:100,cost:600,sale_price:1000}],payments:[]});
const cust=q('customer.save',{name:'Rahim Traders',phones:'01711000001'});
const sale=(qty,paid,t=admin,extra={})=>call('sale.create',{customer_id:cust.id,items:[{product_id:tea.id,qty,price:1000}],payments:paid?[{account_id:cash,amount:paid}]:[],...extra},t);
const due=()=>q('customers.list').find(c=>c.id===cust.id).balance;

// No limit: credit sales as before.
ok(sale(5,0,mgr).ok,'no limit: a credit sale works'); ok(due()===5000,'due 5000');
// Only an Administrator sets limits.
bad('customer.credit_limit',{id:cust.id,limit:8000},/Only an Administrator/,mgr);
bad('customer.credit_limit',{id:cust.id,limit:-5},/0 or more/);
const set=q('customer.credit_limit',{id:cust.id,limit:8000});
ok(set.credit_limit===8000&&set.balance===5000&&set.above===false&&set.credit_limit_by==='Owner','limit saved with who set it');
const row=q('customers.list').find(c=>c.id===cust.id); ok(row.credit_limit===8000&&row.credit_limit_by==='Owner'&&row.credit_limit_at,'the list shows the limit');
ok(q('customers.list',{},mgr).find(c=>c.id===cust.id).credit_limit===8000,'a manager sees the limit too');
// Within the limit is fine; above is refused for the manager with the amounts.
ok(sale(3,0,mgr).ok,'up to the limit (8000) works'); ok(due()===8000,'due 8000');
const msg=bad('sale.create',{customer_id:cust.id,items:[{product_id:tea.id,qty:2,price:1000}],payments:[{account_id:cash,amount:500}]},/^Credit limit reached: Rahim Traders would owe Tk 9,500, above the credit limit of Tk 8,000 \(Tk 1,500 over\)\. Take at least Tk 1,500 more now, or ask the Administrator/,mgr);
ok(due()===8000,'nothing saved');
ok(sale(2,2000,mgr).ok,'fully paid sale at the limit works');
// The override flag does nothing for a manager; an Administrator is warned first, then may go on.
bad('sale.create',{customer_id:cust.id,items:[{product_id:tea.id,qty:1,price:1000}],payments:[],credit_override:true},/Credit limit reached/,mgr);
bad('sale.create',{customer_id:cust.id,items:[{product_id:tea.id,qty:1,price:1000}],payments:[]},/confirm to sell on credit anyway/);
ok(sale(1,0,admin,{credit_override:true}).ok,'Administrator goes on after the warning'); ok(due()===9000,'due 9000 (above the limit)');
// Above the limit: payments still work; a cash sale fully paid works; any new credit is refused.
q('customer.payment',{customer_id:cust.id,account_id:cash,amount:500}); ok(due()===8500,'payment taken while above the limit');
bad('sale.create',{customer_id:cust.id,items:[{product_id:tea.id,qty:1,price:1000}],payments:[{account_id:cash,amount:900}]},/Take at least Tk 100 more/,mgr);
// Lowering and raising.
const low=q('customer.credit_limit',{id:cust.id,limit:5000}); ok(low.above===true,'lowering below the due is allowed and reported');
const raise=q('customer.credit_limit',{id:cust.id,limit:20000}); ok(raise.above===false&&raise.credit_limit===20000,'raised');
ok(sale(3,0,mgr).ok,'raised limit lets the manager sell on credit again');
// An edit that lowers the due is not refused even above the limit; an edit that raises it is.
const s1=sale(2,0,admin,{credit_override:true}); ok(s1.ok,'sale to edit'); // due now 13500
q('customer.credit_limit',{id:cust.id,limit:10000});
bad('sale.edit',{id:s1.data.sale.id,password:'owner-password-12',customer_id:cust.id,items:[{product_id:tea.id,qty:4,price:1000}],payments:[]},/Credit limit reached/);
ok(q('sale.edit',{id:s1.data.sale.id,password:'owner-password-12',customer_id:cust.id,items:[{product_id:tea.id,qty:1,price:1000}],payments:[]}).sale,'an edit that lowers the due is fine');
// Remove the limit.
const off=q('customer.credit_limit',{id:cust.id,limit:null}); ok(off.credit_limit===null,'removed');
ok(!('credit_limit' in q('customers.list').find(c=>c.id===cust.id)),'no limit in the list');
ok(sale(10,0,mgr).ok,'no limit again: credit sale works');
// Logged.
const log=q('audit.list',{});
ok(JSON.stringify(log).includes('credit_limit'),'changes are in the Activity Log');
console.log('Credit limit checks passed: '+checks);
