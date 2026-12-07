import assert from 'node:assert/strict';
import {createRuntime} from '../../supabase/functions/karvio-api/runtime.mjs';
import schema from '../../supabase/functions/karvio-api/schema.json' with {type:'json'};
let state={revision:0,metadata:{properties:{},cache:{},privateSheets:{}},tables:Object.fromEntries(Object.keys(schema).map(n=>[n,[]])),requiresSetup:true};
function apply(r){if(r.response.ok){Object.assign(state.tables,structuredClone(r.changes));state.requiresSetup=false;}state.metadata=structuredClone(r.metadata);state.revision++;return r.response;}
apply(createRuntime(state).initialize({name:'Audit owner',password:'audit-owner-password-123'}));
function call(action,payload={},t=''){return apply(createRuntime(structuredClone(state)).execute({action,payload,token:t,request_id:crypto.randomUUID()}));}
const token=call('login',{username:'admin',password:'audit-owner-password-123'}).data.token;
function q(a,p={},t=token){const r=call(a,p,t);assert.equal(r.ok,true,a+': '+r.error);return r.data;}
const cash=q('bootstrap').accounts[0].id,base=structuredClone(state);
const reset=()=>state=structuredClone(base);
const product=(name,extra={})=>q('product.save',{name,sale_price:100,unit:'pcs',...extra});


const day=q('bootstrap').serverToday;
const date=(n)=>{let d=new Date(day+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10);};
const buy=(p,qty,when,expiry='',serials=[],cost=10,discount=0)=>q('purchase.create',{date:when,discount,items:[{product_id:p.id,qty,cost,sale_price:20,serials,supplier_warranty_expiry:expiry}],payments:[{account_id:cash,amount:qty*cost-discount}]});
const report=(extra={},t=token)=>q('reports',{type:'stock_summary',...extra},t);
const a=product('FIFO router',{sale_price:20});let old=buy(a,10,date(-400),date(15)),recent=buy(a,5,date(-20),date(60),[],17);
q('sale.create',{items:[{product_id:a.id,qty:8,price:20}],payments:[{account_id:cash,amount:160}]});
let r=report().rows.find(x=>x.product_id===a.id);assert.equal(r.stock,7);assert.equal(r.age12,2);assert.equal(r.age6,2);assert.equal(r.expiring,2);assert.equal(r.warranty_unknown,0);
q('preturn.create',{purchase_id:old.purchase.id,items:[{purchase_item_id:old.items[0].id,qty:1}],refund:{account_id:cash,amount:10}});r=report().rows.find(x=>x.product_id===a.id);assert.equal(r.stock,6);assert.equal(r.age12,1);assert.equal(r.expiring,1);assert.equal(report({stock_filter:'idle3'}).rows.some(x=>x.product_id===a.id),false);
const meta=JSON.parse(q('purchase.detail',{id:old.purchase.id}).items[0].valuation);const amounts=JSON.stringify({p:state.tables.Products,tx:state.tables.AccountTxns,sl:state.tables.SupplierLedger,pi:state.tables.PurchaseItems.map(i=>[i.id,i.cost,i.qty,i.total])});q('purchase.warranty',{item_id:old.items[0].id,expiry:date(-1)});assert.equal(report().rows.find(x=>x.product_id===a.id).expired,1);const updated=JSON.parse(q('purchase.detail',{id:old.purchase.id}).items[0].valuation);delete meta.supplier_warranty_expiry;delete updated.supplier_warranty_expiry;assert.deepEqual(meta,updated);assert.equal(JSON.stringify({p:state.tables.Products,tx:state.tables.AccountTxns,sl:state.tables.SupplierLedger,pi:state.tables.PurchaseItems.map(i=>[i.id,i.cost,i.qty,i.total])}),amounts);
let bad=call('purchase.warranty',{item_id:old.items[0].id,expiry:'2026-02-30'},token);assert.equal(bad.ok,false);assert.match(bad.error,/valid supplier/);
const serial=product('Exact serial',{has_warranty:true,warranty_type:'serial',warranty_days:365,sale_price:20});buy(serial,2,date(-400),date(30),['OLD-A','OLD-B'],10,2);buy(serial,1,day,date(31),['NEW-C']);q('sale.create',{items:[{product_id:serial.id,qty:1,price:20,serials:['OLD-A']}],payments:[{account_id:cash,amount:20}]});r=report().rows.find(x=>x.product_id===serial.id);assert.equal(r.stock,2);assert.equal(r.age12,1);assert.equal(r.expiring,1);assert.equal(report({group:'lots',product_id:serial.id}).rows.length,2);assert.equal(report({group:'lots',product_id:serial.id,stock_filter:'expiring'}).rows[0].serial,'OLD-B');
const serialReport = report({ show_serials: true });
assert.equal(serialReport.columns.some(c => c.key === 'serial_numbers'), true);
assert.equal(serialReport.rows.find(row => row.product_id === serial.id).serial_numbers, 'OLD-B, NEW-C');
assert.equal(serialReport.rows.find(row => row.product_id === a.id).serial_numbers, '');
assert.deepEqual(serialReport.quantities, report().quantities);
assert.equal(report({ show_serials: false }).rows.some(row => 'serial_numbers' in row), false);
const lotsWithoutSerials = report({ group: 'lots', product_id: serial.id, show_serials: false });
assert.equal(lotsWithoutSerials.columns.some(c => c.key === 'serial'), false);
assert.equal(lotsWithoutSerials.rows.some(row => 'serial' in row), false);
assert.equal(report({ group: 'group', show_serials: true }).columns.some(c => c.key === 'serial_numbers'), false);
const unknown=product('Untracked');q('stock.adjust',{product_id:unknown.id,new_stock:3,note:'Untracked test'});r=report().rows.find(x=>x.product_id===unknown.id);assert.equal(r.age_unknown,3);assert.equal(r.warranty_unknown,0);assert.equal(report({stock_filter:"warranty_unknown"}).rows.some(x=>x.product_id===unknown.id),false);assert.equal(r.age3,0);
{ // POS: supplier warranty of what is being sold — the chosen serials, or the oldest stock; soon = 30 days or fewer.
  const sw=(items)=>q('pos.supplier_warranty',{items});
  let [x,y,z,w,v]=sw([{product_id:serial.id,serials:['OLD-B']},{product_id:serial.id,serials:['NEW-C']},{product_id:serial.id,serials:['new-c','OLD-B']},{product_id:serial.id,serials:[]},{product_id:unknown.id}]);
  assert.deepEqual([x.state,x.days,x.expiry],['soon',30,date(30)]);assert.deepEqual([y.state,y.days],['ok',31]);assert.equal(z.expiry,date(30),'several serials: the earliest date');assert.equal(w.state,'','no serial chosen yet: nothing');assert.equal(v.state,'unset','stock with no purchase date: not set');
  const gone=product('Expired lot',{has_warranty:true,warranty_type:'invoice',warranty_days:30,sale_price:20});buy(gone,2,date(-200),date(-5));buy(gone,2,date(-10),date(300));
  [x]=sw([{product_id:gone.id}]);assert.deepEqual([x.state,x.days],['expired',-5],'other products: the oldest stock first');
  q('sale.create',{items:[{product_id:gone.id,qty:2,price:20}],payments:[{account_id:cash,amount:40}]});[x]=sw([{product_id:gone.id}]);assert.deepEqual([x.state,x.days],['ok',300],'once the old stock is sold, the next lot');
}
q('master.save',{kind:'unit',name:'meter',label:'Meter',decimal:true});const meter=product('Cable',{unit:'meter',sale_price:20});buy(meter,1.125,date(-400));const service=product('Excluded service',{service:true});assert.equal(report().rows.some(x=>x.product_id===service.id),false);assert.equal(report().quantities.length,2);assert.equal(report({group:'group'}).rows.length,2);
q('rolePerms.save',{sales:['reports']});q('user.save',{name:'No costs',username:'stockviewer',password:'stock-viewer-password',role:'sales'});const staff=q('login',{username:'stockviewer',password:'stock-viewer-password'}).token;assert.equal(report({},staff).columns.some(x=>x.key==='cost'),false);assert.equal(report({},staff).rows.some(x=>'cost' in x),false);assert.equal(call('purchase.warranty',{item_id:old.items[0].id,expiry:date(10)},staff).ok,false);
assert.equal(q('dashboard').product_summary.find(x=>x.unit==='meter').age12,1.125);assert.ok(Array.isArray(q('dashboard').top_products.three_months));assert.ok(Array.isArray(q('dashboard').top_products.six_months));
assert.deepEqual(q('dashboard').product_summary_cost, { age3: 30.25, age6: 30.25, age12: 30.25, expiring: 9, expired: 10 });
assert.equal(q('dashboard', {}, staff).product_summary_cost, undefined);
const edge=product('Calendar month boundary',{sale_price:20});const edgeDate=new Date(day+'T12:00:00Z');const edgeDay=edgeDate.getUTCDate();edgeDate.setUTCDate(1);edgeDate.setUTCMonth(edgeDate.getUTCMonth()-3);const last=new Date(Date.UTC(edgeDate.getUTCFullYear(),edgeDate.getUTCMonth()+1,0)).getUTCDate();edgeDate.setUTCDate(Math.min(edgeDay,last));const cutoff=edgeDate.toISOString().slice(0,10);const beforeEdge=new Date(edgeDate);beforeEdge.setUTCDate(beforeEdge.getUTCDate()-1);buy(edge,2,cutoff);buy(edge,1,beforeEdge.toISOString().slice(0,10));assert.equal(report({product_id:edge.id}).rows[0].age3,1);
q('product.save',{id:meter.id,name:meter.name,unit:'meter',sale_price:20,active:false});assert.equal(report().rows.some(x=>x.product_id===meter.id),false);assert.equal(report({include_inactive:true}).rows.some(x=>x.product_id===meter.id),true);
const cancelProd=product('Cancelled receipt excluded',{sale_price:20});const cancelled=buy(cancelProd,2,date(-400),date(20));q('reverse',{type:'purchase',id:cancelled.purchase.id,password:'audit-owner-password-123',reason:'Do not count cancelled stock'});assert.equal(report({product_id:cancelProd.id}).rows[0].stock,0);assert.equal(report({stock_filter:'expiring',product_id:cancelProd.id}).rows.length,0);
reset();const sp=product('Range service',{service:true,sale_price:20});let sales=[];for(const ago of [0,40,120,220]){let sale=q('sale.create',{items:[{product_id:sp.id,qty:1,price:20}],payments:[{account_id:cash,amount:20}]});state.tables.Sales.find(x=>x.id===sale.sale.id).date=date(-ago);sales.push(sale);}
let top=q('dashboard').top_products;assert.equal(top.month[0].qty,1);assert.equal(top.three_months[0].qty,2);assert.equal(top.six_months[0].qty,3);assert.equal(top.total[0].qty,4);q('sreturn.create',{sale_id:sales[0].sale.id,items:[{sale_item_id:sales[0].items[0].id,qty:1}],refund:{account_id:cash}});assert.equal(q('dashboard').top_products.three_months[0].qty,1);q('reverse',{type:'sale',id:sales[3].sale.id,password:'audit-owner-password-123',reason:'Cancelled period sale'});assert.equal(q('dashboard').top_products.total[0].qty,2);
console.log('Stock summary passed: exact serial lots, FIFO remaining lots, supplier returns, real supplier expiry boundaries, safe metadata edits, invalid dates, untracked stock, mixed units, services exclusion and permissions.');

