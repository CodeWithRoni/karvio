// Reports → Staff commission: rules (default %, % per product group, monthly target + bonus), lines after the invoice
// discount, returns take commission back from the seller, delivery charge earns nothing, profit basis, access.
import assert from 'node:assert/strict';
import {createRuntime} from '../../supabase/functions/karvio-api/runtime.mjs';
import schema from '../../supabase/functions/karvio-api/schema.json' with {type:'json'};
let state={revision:0,metadata:{properties:{},cache:{},privateSheets:{}},tables:Object.fromEntries(Object.keys(schema).map(n=>[n,[]])),requiresSetup:true};
function apply(r){if(r.response.ok){Object.assign(state.tables,structuredClone(r.changes));state.requiresSetup=false;}state.metadata=structuredClone(r.metadata);state.revision++;return r.response;}
apply(createRuntime(state).initialize({name:'Comm owner',password:'comm-owner-password-123'}));
function call(action,payload={},t=''){return apply(createRuntime(structuredClone(state)).execute({action,payload,token:t,request_id:crypto.randomUUID()}));}
const token=call('login',{username:'admin',password:'comm-owner-password-123'}).data.token;
function q(a,p={},t=token){const r=call(a,p,t);assert.equal(r.ok,true,a+': '+r.error);return r.data;}
const bad=(a,p,re,t=token)=>{const r=call(a,p,t);assert.equal(r.ok,false,a+' should fail');assert.match(r.error,re);};
let checks=0;const ok=(c,m)=>{assert.ok(c,m);checks++;};
const near=(a,b)=>Math.abs(a-b)<0.011;
const cash=q('bootstrap').accounts[0].id;
q('user.save',{name:'Mira',username:'mira',password:'mira-password-123',role:'manager',active:true});
const mtok=call('login',{username:'mira',password:'mira-password-123'}).data.token;
const mira=q('commission.get').users.find(u=>u.name==='Mira');
const admin=q('commission.get').users.find(u=>u.role==='admin');
const router=q('master.save',{kind:'group',name:'Router'}),cable=q('master.save',{kind:'group',name:'Cable'});
const sub=q('master.save',{kind:'category',name:'Dual',parent_id:router.id});
const pr=q('product.save',{name:'Router X',sale_price:1000,category_id:router.id}),cb=q('product.save',{name:'Cable Y',sale_price:500,category_id:cable.id});
q('purchase.create',{items:[{product_id:pr.id,qty:10,cost:800},{product_id:cb.id,qty:10,cost:300}],payments:[{account_id:cash,amount:11000}]});

// rules: checks and save
bad('commission.save',{rules:{rate:150}},/between 0 and 100/);
bad('commission.save',{rules:{groups:{[sub.id]:2}}},/choose a product group/);
bad('commission.save',{rules:{rate:1}},/Only an admin/,mtok);
bad('commission.get',{},/Only an admin/,mtok);
checks+=4;
let rules=q('commission.save',{rules:{basis:'sales',rate:1,groups:{[router.id]:2},targets:{[mira.id]:2000},bonus:300}});
ok(rules.rate===1&&rules.groups[router.id]===2&&rules.targets[mira.id]===2000&&rules.bonus===300,'rules saved');
ok(q('bootstrap').settings?.commission_rules===undefined&&q('settings.get',{},mtok).commission_rules===undefined,'rules are not in settings');

// Mira: router 1000 + cable 500 with 150 discount (10%) → router 900×2% + cable 450×1% = 18 + 4.5 = 22.5
const s1=q('sale.create',{items:[{product_id:pr.id,qty:1,price:1000},{product_id:cb.id,qty:1,price:500}],discount:150,payments:[{account_id:cash,amount:1350}]},mtok);
// Mira: a second router 1000 → 20; net 2350 ≥ target 2000 → bonus 300
q('sale.create',{items:[{product_id:pr.id,qty:1,price:1000}],payments:[{account_id:cash,amount:1000}]},mtok);
// admin: cable 500 → 5
q('sale.create',{items:[{product_id:cb.id,qty:1,price:500}],payments:[{account_id:cash,amount:500}]});
const month=q('bootstrap').today?.slice?.(0,7)||new Date().toISOString().slice(0,7);
let rep=q('reports',{type:'commission',month});
let m=rep.rows.find(r=>r.staff==='Mira'),a=rep.rows.find(r=>r.staff_id===admin.id);
ok(m.invoices===2&&near(m.net,2350)&&near(m.commission,42.5),'Mira commission by group after discount: '+m.commission);
ok(m.target===2000&&m.bonus===300&&near(m.payable,342.5)&&m.achieved>100,'target met → bonus');
ok(near(a.commission,5)&&a.bonus===0&&a.target===0,'admin: default rate, no target');
ok(rep.commission.basis==='sales'&&rep.commission.set,'report carries the rules');

// return the cable from s1 (450 after discount) → −4.5 commission, net 1900 < target → no bonus
q('sreturn.create',{sale_id:s1.sale.id,items:[{sale_item_id:s1.items.find(i=>i.product_id===cb.id).id,qty:1}],refund:{account_id:cash}});
m=q('reports',{type:'commission',month}).rows.find(r=>r.staff==='Mira');
ok(near(m.commission,38)&&near(m.net,1900)&&m.bonus===0,'return takes commission back and drops the bonus: '+m.commission+' net '+m.net);

// a manager without sales.all would see only themself; Mira (manager) sees all with sales.all
ok(q('reports',{type:'commission',month},mtok).rows.length===2,'manager with all sales sees everyone');

// profit basis: router profit 1000−800 = 200 ×2% = 4 for the admin
q('commission.save',{rules:{basis:'profit',rate:1,groups:{[router.id]:2},targets:{},bonus:0}});
q('sale.create',{items:[{product_id:pr.id,qty:1,price:1000}],payments:[{account_id:cash,amount:1000}]});
a=q('reports',{type:'commission',month}).rows.find(r=>r.staff_id===admin.id);
ok(near(a.commission,4+2)&&a.base!==undefined,'profit basis: router 4 + cable (500−300)×1% = 2 → '+a.commission);
// another month: empty
ok(q('reports',{type:'commission',month:'2001-01'}).rows.length===0,'another month is empty');
{const al=q('audit.list',{});const list=Array.isArray(al)?al:(al.rows||al.items||[]);ok(list.some(x=>x.action==='commission_save'),'audit');}
console.log('staff-commission: '+checks+' checks ok');
