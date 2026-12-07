// Users → each person's own permissions: role defaults, own list (admins only), new permissions follow the role,
// collect-only payments, hidden stock numbers, own jobs only, and a dashboard without money.
import assert from 'node:assert/strict';
import {createRuntime} from '../../supabase/functions/karvio-api/runtime.mjs';
import schema from '../../supabase/functions/karvio-api/schema.json' with {type:'json'};
let state={revision:0,metadata:{properties:{},cache:{},privateSheets:{}},tables:Object.fromEntries(Object.keys(schema).map(n=>[n,[]])),requiresSetup:true};
function apply(r){if(r.response.ok){Object.assign(state.tables,structuredClone(r.changes));state.requiresSetup=false;}state.metadata=structuredClone(r.metadata);state.revision++;return r.response;}
apply(createRuntime(state).initialize({name:'Perm owner',password:'perm-owner-password-1'}));
function call(action,payload={},t=''){return apply(createRuntime(structuredClone(state)).execute({action,payload,token:t,request_id:crypto.randomUUID()}));}
const token=call('login',{username:'admin',password:'perm-owner-password-1'}).data.token;
function q(a,p={},t=token){const r=call(a,p,t);assert.equal(r.ok,true,a+': '+r.error);return r.data;}
const bad=(a,p,re,t)=>{const r=call(a,p,t);assert.equal(r.ok,false,a+' should fail');assert.match(r.error,re);};
let checks=0;const ok=(c,m)=>{assert.ok(c,m);checks++;};
const login=(u)=>{const r=call('login',{username:u,password:u+'-password-1'});assert.equal(r.ok,true,r.error);return r.data;};
const cash=q('bootstrap').accounts[0].id;
const pr=q('product.save',{name:'Perm router',sale_price:2000});
q('purchase.create',{items:[{product_id:pr.id,qty:7,cost:1500}],payments:[{account_id:cash,amount:10500}]});
const cu=q('customer.save',{name:'Due customer',phones:'01711000001'});
q('sale.create',{customer_id:cu.id,items:[{product_id:pr.id,qty:1,price:2000}],payments:[]}); // 2000 due

// a technician on role defaults
const tech=q('user.save',{name:'Tech one',username:'tech1',password:'tech1-password-1',role:'technician',phone:'01712000001',active:true});
let s=login('tech1');
ok(s.perms.includes('products.view')&&s.perms.includes('stock.qty')&&s.perms.includes('repairs')&&!s.perms.includes('barcodes')&&!s.perms.includes('customers.view')&&!s.perms.includes('collect')&&!s.perms.includes('dash.money'),'technician defaults: products with quantity, no barcodes, no customers, no money');
let row=q('users.list').find(u=>u.id===tech.id);ok(row.perms_custom===false&&row.perms.includes('repairs'),'users.list shows the role perms');
let d=q('dashboard',{},s.token);ok(d.show&&d.show.money===false&&!d.periods&&d.today.sales===undefined&&!d.top_products&&!d.low_stock,'dashboard: no money, no top sellers, no low stock');
ok(d.work&&typeof d.work.repairs_open==='number'&&Array.isArray(d.work.my_jobs),'dashboard: work card');
let p=q('products.list',{},s.token).find(x=>x.id===pr.id);ok(p.stock===6&&!p.stock_hidden,'technician sees the quantity');

// own permissions (admins only): collect due payments, only In stock, own repairs
const mine=['repairs','service','products.view','collect','dash.money'];
q('user.save',{id:tech.id,name:'Tech one',username:'tech1',role:'technician',phone:'01712000001',active:true,perms:mine});
row=q('users.list').find(u=>u.id===tech.id);ok(row.perms_custom===true&&row.perms.includes('collect')&&!row.perms.includes('stock.qty'),'own permissions saved');
ok(q('settings.get').uperm_undefined===undefined&&Object.keys(q('settings.get',{},s.token)).every(k=>!k.startsWith('uperm_')),'own permissions are not in settings');
s=login('tech1');ok(s.perms.includes('collect')&&!s.perms.includes('repairs.all'),'sign-in gets the own permissions');
p=q('products.list',{},s.token).find(x=>x.id===pr.id);ok(p.stock===1&&p.stock_hidden===true&&p.in_stock===true&&p.stock_total===undefined,'only "in stock", no number');
ok(q('bootstrap',{},s.token).accounts.length>0,'a collector gets the accounts to take money into');
// collect: receive only, the reply hides the balance
let pay=q('customer.payment',{customer_id:cu.id,amount:500,account_id:cash},s.token);ok(pay.amount===500&&pay.balance===undefined,'collected, no balance shown');
bad('customer.payment',{customer_id:cu.id,amount:100,account_id:cash,direction:'pay'},/Only a payment from the customer/,s.token);
bad('customer.statement',{customer_id:cu.id},/Permission denied/,s.token);checks++;
// with approval: held for the admin
q('user.save',{id:tech.id,name:'Tech one',username:'tech1',role:'technician',phone:'01712000001',active:true,approvals:['collection']});
const held=q('customer.payment',{customer_id:cu.id,amount:300,account_id:cash},s.token);ok(held.pending_approval===true,'collection waits for the admin');
const mineList=q('approvals.list',{kind:'collection'},s.token);ok(mineList.rows.length===1&&mineList.rows[0].status==='pending','the collector sees it waiting');
// take the collect permission away: refused
q('user.save',{id:tech.id,name:'Tech one',username:'tech1',role:'technician',phone:'01712000001',active:true,perms:['repairs']});
bad('customer.payment',{customer_id:cu.id,amount:100,account_id:cash},/Collect due payments/,s.token);checks++;
// own repairs only
const other=q('user.save',{name:'Tech two',username:'tech2',password:'tech2-password-1',role:'technician',phone:'01712000002',active:true});
const job=q('repair.save',{customer_name:'Walk in',phone:'01799000000',device:'Phone',problem:'Screen',technician_id:other.id});
ok(q('repairs.list',{},s.token).length===0,'own repairs only: another technician\'s job is hidden');
bad('repair.get',{id:job.id},/not yours/,s.token);checks++;
ok(q('repairs.list',{},login('tech2').token).length===1,'the other technician (role default, every job) sees it');
// back to the role
q('user.save',{id:tech.id,name:'Tech one',username:'tech1',role:'technician',phone:'01712000001',active:true,perms:null});
row=q('users.list').find(u=>u.id===tech.id);ok(row.perms_custom===false&&row.perms.includes('repairs.all'),'back to the role defaults');
// a manager cannot set permissions; a sales user keeps the old experience
q('user.save',{name:'Mgr',username:'mgr',password:'mgr-password-1',role:'manager',active:true});
const m=login('mgr');ok(['customers.view','collect','products.view','stock.qty','barcodes','dash.money','dash.top','dash.lowstock'].every(k=>m.perms.includes(k)),'manager defaults include the new permissions');
q('user.save',{id:m.user.id,name:'Mgr',username:'mgr',role:'manager',active:true,perms:[...m.perms,'users']}); const m2=login('mgr'); q('user.save',{id:tech.id,name:'Tech one',username:'tech1',role:'technician',phone:'01712000001',active:true,perms:['collect']},m2.token);
ok(q('users.list').find(u=>u.id===tech.id).perms_custom===false,'only an admin changes permissions');
q('user.save',{name:'Sell',username:'sell',password:'sell-password-1',role:'sales',active:true});
const sl=login('sell');ok(['pos','customers.view','products.view','stock.qty','barcodes','dash.money'].every(k=>sl.perms.includes(k))&&!sl.perms.includes('collect'),'sales defaults unchanged + the new view permissions');
d=q('dashboard',{},sl.token);ok(d.show.money&&d.today.sales!==undefined,'sales still sees its money');
// a shop that saved role permissions before: the new permissions follow the role defaults
q('rolePerms.save',{manager:['pos'],sales:['pos'],technician:['repairs']});
{const old=['pos','sales.all','sales.return','purchase','products','cost','customers','suppliers','accounts','expenses','warranty','repairs','service','reports','cancel','users','settings'];
 const r=state.tables.Settings.find(x=>(x.key||x[0])==='role_perms');const v=JSON.parse(r.value);v.known=old;r.value=JSON.stringify(v);}
ok(login('tech1').perms.includes('products.view')&&login('tech1').perms.includes('stock.qty'),'old saved roles still get the new view permissions');
// POS product costs follow their own permission, including for existing sessions.
const historyArgs = { product_id: pr.id };
const noCosts = (h) => h.avg_cost === undefined && h.last_purchase === undefined && h.cost_stats === undefined;
ok(noCosts(q('pos.product_history', historyArgs, sl.token)), 'POS hides cost by default');
ok(q('pos.product_history', historyArgs).last_purchase.cost === 1500, 'admin can see POS cost');
q('rolePerms.save', { manager: ['pos', 'cost', 'purchase'], sales: ['pos', 'pos.cost'], technician: ['repairs', 'pos.cost'] });
ok(noCosts(q('pos.product_history', historyArgs, m.token)), 'general cost and purchase access do not expose POS costs');
const posHistory = q('pos.product_history', historyArgs, sl.token);
ok(posHistory.avg_cost === 1500 && posHistory.last_purchase.cost === 1500 && posHistory.cost_stats.min === 1500, 'role grant exposes last and average POS cost');
ok(posHistory.last_purchase.invoice_no === undefined && posHistory.last_purchase.supplier === undefined, 'POS-only grant hides purchase document and supplier');
ok(noCosts(q('product.history', historyArgs, sl.token)), 'POS-only grant does not expose general cost data');
bad('pos.product_history', historyArgs, /Permission denied/, s.token);
checks++;
q('rolePerms.save', { manager: ['pos'], sales: ['pos'], technician: ['repairs'] });
ok(noCosts(q('pos.product_history', historyArgs, sl.token)), 'revocation applies to the existing staff session');
q('user.save', { id: sl.user.id, name: 'Sell', username: 'sell', role: 'sales', active: true, perms: ['pos', 'pos.cost'] });
ok(q('pos.product_history', historyArgs, sl.token).last_purchase.cost === 1500, 'one user can be granted POS cost independently of their role');

// POS invoice search permission is separate from edit and other staff's invoices.
const staffSale = q('sale.create', { items: [{ product_id: pr.id, qty: 1, price: 2000 }], payments: [{ account_id: cash, amount: 2000 }] }, sl.token).sale;
const invoiceSearch = { invoice_search: true, status: 'active' };
bad('sales.list', invoiceSearch, /POS .*Search invoices/, sl.token); checks++;
ok(q('sales.list', {}, sl.token).some(row => row.id === staffSale.id), 'regular Sales list keeps existing access');
q('user.save', { id: sl.user.id, name: 'Sell', username: 'sell', role: 'sales', active: true, perms: null });
q('rolePerms.save', { manager: ['pos'], sales: ['pos', 'pos.invoice_search'], technician: ['repairs'] });
ok(q('sales.list', invoiceSearch, sl.token).map(row => row.id).join() === staffSale.id, 'role grant allows search of own invoices only');
bad('sale.edit', { id: staffSale.id }, /Permission denied/, sl.token); checks++;
q('user.save', { id: sl.user.id, name: 'Sell', username: 'sell', role: 'sales', active: true, perms: ['pos', 'pos.invoice_search', 'sales.all'] });
ok(q('sales.list', invoiceSearch, sl.token).length === 2, 'existing sales.all permission allows seeing other staff invoices');
q('user.save', { id: sl.user.id, name: 'Sell', username: 'sell', role: 'sales', active: true, perms: ['pos'] });
bad('sales.list', invoiceSearch, /POS .*Search invoices/, sl.token); checks++;
console.log('user-perms: '+checks+' checks ok');
