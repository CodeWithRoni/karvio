// Reports hub → Online orders / Courier report: report.orders flattens every order and booking with step dates,
// courier, COD money and charges; branch and permission rules apply.
import assert from 'node:assert/strict';
import {createRuntime} from '../../supabase/functions/karvio-api/runtime.mjs';
import schema from '../../supabase/functions/karvio-api/schema.json' with {type:'json'};
let state={revision:0,metadata:{properties:{},cache:{},privateSheets:{}},tables:Object.fromEntries(Object.keys(schema).map(n=>[n,[]])),requiresSetup:true};
function apply(r){if(r.response.ok){Object.assign(state.tables,structuredClone(r.changes));state.requiresSetup=false;}state.metadata=structuredClone(r.metadata);state.revision++;return r.response;}
apply(createRuntime(state).initialize({name:'Orders owner',password:'orders-owner-password-1'}));
function call(action,payload={},t=''){return apply(createRuntime(structuredClone(state)).execute({action,payload,token:t,request_id:crypto.randomUUID()}));}
const token=call('login',{username:'admin',password:'orders-owner-password-1'}).data.token;
function q(a,p={},t=token){const r=call(a,p,t);assert.equal(r.ok,true,a+': '+r.error);return r.data;}
let checks=0;const ok=(c,m)=>{assert.ok(c,m);checks++;};
const cash=q('bootstrap').accounts[0].id;
const g=q('master.save',{kind:'group',name:'Mouse'});
const mouse=q('product.save',{name:'Report mouse',sale_price:500,category_id:g.id});
q('purchase.create',{items:[{product_id:mouse.id,qty:20,cost:300}],payments:[{account_id:cash,amount:6000}]});
const form=(name,phone,extra={})=>({source:'Facebook',customer:{name,phone,address:'House 1, Mirpur, Dhaka',area:'Mirpur'},items:[{product_id:mouse.id,qty:2,price:500}],delivery_charge:60,...extra});
// 1: settled through Steadfast (other label "Steadfast" maps to its key)
const a=q('order.save',form('Rina','01712345678'));q('order.confirm',{id:a.id});
q('order.ship',{id:a.id,courier:'steadfast',tracking:'SF-1',charge:60});q('order.deliver',{id:a.id});
q('order.settle',{id:a.id,account_id:cash,charge:60});
// 2: shipped by Pathao, still on the way
const b=q('order.save',form('Mina','01712345679',{source:'Website',advance:200,advance_account_id:cash}));q('order.confirm',{id:b.id});
q('order.ship',{id:b.id,courier:'pathao',tracking:'PT-2',charge:80});
// 3: returned with a return charge
const c=q('order.save',form('Joy','01712345670',{source:'WhatsApp'}));q('order.confirm',{id:c.id});
q('order.ship',{id:c.id,courier:'redx',tracking:'RX-3',charge:100});q('order.return',{id:c.id,charge:50,account_id:cash,note:'Refused'});
// 4: new, 5: manual booking with a due charge
const d=q('order.save',form('New one','01712345671',{source:'Phone'}));
const m=q('courier.manual.save',{customer:{name:'Shop B',phone:'01712345672',address:'Bogura town'},courier:{label:'Sundarban'},items:[{name:'Parts',qty:3}],amount:150});
const r=q('report.orders');
const row=(id)=>r.rows.find(x=>x.id===id);
ok(r.rows.length===5&&r.couriers.length===4&&r.sources.includes('Facebook')&&/^\d{4}-\d{2}-\d{2}$/.test(r.today),'five rows with couriers, sources and today');
let x=row(a.id);
ok(x.status==='settled'&&x.courier_key==='steadfast'&&x.tracking==='SF-1'&&x.total===1060&&x.cod===1060,'settled order: courier, totals');
ok(x.collected===1060&&x.charge===60&&x.received===1000&&x.cod_remaining===0,'settled money');
ok(x.confirmed_at&&x.booked_at&&x.delivered_at&&x.settled_at&&x.last_payment_at,'every step has a date');
ok(x.items[0].group_id===g.id&&x.items[0].qty===2&&x.customer.area==='Mirpur'&&x.source==='Facebook'&&x.created_by,'items with group, area, source, staff');
x=row(b.id);ok(x.status==='shipped'&&x.courier_key==='pathao'&&x.advance===200&&x.cod===860&&x.cod_remaining===860&&x.charge===80&&!x.delivered_at,'on the way: advance, COD left, booked charge');
x=row(c.id);ok(x.status==='returned'&&x.return_charge===50&&x.returned_at&&x.courier_key==='redx','returned with its return charge');
x=row(d.id);ok(x.status==='new'&&!x.tracking&&!x.booked_at,'new order has no courier yet');
x=row(m.id);ok(x.manual&&x.source==='Manual booking'&&x.courier_key==='other'&&x.courier_label==='Sundarban'&&x.charge===150&&x.booking==='due','manual booking');
// permission: a sales user (no reports) cannot read it
q('user.save',{name:'Seller',username:'seller',password:'seller-password-1',role:'sales',active:true});
const st=call('login',{username:'seller',password:'seller-password-1'}).data.token;
const denied=call('report.orders',{},st);ok(!denied.ok&&/ermission/.test(denied.error),'needs the Reports permission');
console.log('order-reports: '+checks+' checks ok');
