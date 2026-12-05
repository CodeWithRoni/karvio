// Purchase orders: no stock / money until received; receiving through purchase.create marks the order Received.
import assert from 'node:assert/strict';
import {createRuntime} from '../../supabase/functions/karvio-api/runtime.mjs';
import schema from '../../supabase/functions/karvio-api/schema.json' with {type:'json'};
let state={revision:0,metadata:{properties:{},cache:{},privateSheets:{}},tables:Object.fromEntries(Object.keys(schema).map(n=>[n,[]])),requiresSetup:true};
function apply(r){if(r.response.ok){Object.assign(state.tables,structuredClone(r.changes));state.requiresSetup=false;}state.metadata=structuredClone(r.metadata);state.revision++;return r.response;}
apply(createRuntime(state).initialize({name:'PO owner',password:'po-owner-password-123'}));
function call(action,payload={},t=''){return apply(createRuntime(structuredClone(state)).execute({action,payload,token:t,request_id:crypto.randomUUID()}));}
const token=call('login',{username:'admin',password:'po-owner-password-123'}).data.token;
function q(a,p={},t=token){const r=call(a,p,t);assert.equal(r.ok,true,a+': '+r.error);return r.data;}
const bad=(a,p,re)=>{const r=call(a,p,token);assert.equal(r.ok,false,a+' should fail');assert.match(r.error,re);};
let checks=0;const ok=(c,m)=>{assert.ok(c,m);checks++;};
const cash=q('bootstrap').accounts[0].id;
const sup=q('supplier.save',{name:'Smart Tech',phones:'01711000001'}),sup2=q('supplier.save',{name:'Global',phones:'01711000002'});
q('master.save',{kind:'unit',name:'meter',label:'Meter',decimal:true});
const mouse=q('product.save',{name:'PO Mouse',sale_price:300}),cable=q('product.save',{name:'PO Cable',unit:'meter',sale_price:20});
const svc=q('product.save',{name:'PO Fitting',service:true,sale_price:100});
const ledger=()=>q('bootstrap').suppliers.find(s=>s.id===sup.id).balance;

// make an order: nothing in stock, money or ledger changes
const balBefore=ledger();
let po=q('po.save',{supplier_id:sup.id,note:'Send Saturday',items:[{product_id:mouse.id,qty:10,cost:250},{product_id:cable.id,qty:30.5}]});
ok(/^PO-0+1$/.test(po.po_no)&&po.status==='open'&&po.total===2500&&po.items.length===2,'order made');
ok(Number(q('bootstrap').products.find(p=>p.id===mouse.id).stock)===0&&ledger()===balBefore,'no stock or ledger change');
ok(!Object.keys(q('settings.get',{})).some(k=>k.startsWith('po_')),'orders are not sent with the settings');
// edit while open
po=q('po.save',{id:po.id,supplier_id:sup2.id,items:[{product_id:mouse.id,qty:12,cost:240},{product_id:cable.id,qty:30.5,cost:''}]});
ok(po.supplier_name==='Global'&&po.items[0].qty===12&&po.po_no==='PO-000001','edited, same number');
ok(q('po.list',{status:'open'}).length===1&&q('po.list',{status:'received'}).length===0,'listed as open');
// checks
bad('po.save',{supplier_id:'',items:[{product_id:mouse.id,qty:1}]},/Select the supplier/);
bad('po.save',{supplier_id:sup.id,items:[]},/at least one product/);
bad('po.save',{supplier_id:sup.id,items:[{product_id:svc.id,qty:1}]},/is a service/);
bad('po.save',{supplier_id:sup.id,items:[{product_id:mouse.id,qty:1.5}]},/whole/);
bad('po.save',{supplier_id:sup.id,items:[{product_id:mouse.id,qty:1},{product_id:mouse.id,qty:2}]},/twice/);
checks+=5;
// receive: purchase.create with po_id marks it Received in the same save
const pur=q('purchase.create',{supplier_id:sup2.id,po_id:po.id,items:[{product_id:mouse.id,qty:12,cost:240,sale_price:300},{product_id:cable.id,qty:30,cost:5,sale_price:20}],payments:[]});
po=q('po.detail',{id:po.id});
ok(po.status==='received'&&po.purchase_id===pur.purchase.id&&po.purchase_no===pur.purchase.invoice_no,'received by the purchase');
ok(Number(q('bootstrap').products.find(p=>p.id===mouse.id).stock)===12,'stock comes from the purchase');
bad('purchase.create',{supplier_id:sup2.id,po_id:po.id,items:[{product_id:mouse.id,qty:1,cost:240,sale_price:300}],payments:[]},/already received/);
bad('po.save',{id:po.id,supplier_id:sup.id,items:[{product_id:mouse.id,qty:1}]},/Only an open order/);
checks+=2;
// cancel
let po2=q('po.save',{supplier_id:sup.id,items:[{product_id:mouse.id,qty:2}]});
ok(po2.po_no==='PO-000002','next number');
po2=q('po.cancel',{id:po2.id,reason:'No stock at supplier'});
ok(po2.status==='cancelled'&&po2.cancel_reason==='No stock at supplier','cancelled');
bad('po.cancel',{id:po2.id},/Only an open order/);
bad('purchase.create',{supplier_id:sup.id,po_id:po2.id,items:[{product_id:mouse.id,qty:1,cost:240,sale_price:300}],payments:[]},/already cancelled/);
checks+=2;
ok(q('po.list',{}).length===2&&q('po.list',{q:'global'}).length===1,'all orders and search');
{const a=q('audit.list',{});const rows=Array.isArray(a)?a:(a.rows||[]);ok(['po_create','po_update','po_received','po_cancel'].every(k=>rows.some(x=>x.action===k)),'activity logged');}
console.log(`✓ purchase orders: ${checks} checks passed`);
