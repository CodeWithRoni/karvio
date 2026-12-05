// Products → bulk edit: the same change on many products in one atomic save.
import assert from 'node:assert/strict';
import {createRuntime} from '../../supabase/functions/karvio-api/runtime.mjs';
import schema from '../../supabase/functions/karvio-api/schema.json' with {type:'json'};
let state={revision:0,metadata:{properties:{},cache:{},privateSheets:{}},tables:Object.fromEntries(Object.keys(schema).map(n=>[n,[]])),requiresSetup:true};
function apply(r){if(r.response.ok){Object.assign(state.tables,structuredClone(r.changes));state.requiresSetup=false;}state.metadata=structuredClone(r.metadata);state.revision++;return r.response;}
apply(createRuntime(state).initialize({name:'Bulk owner',password:'bulk-owner-password-123'}));
function call(action,payload={},t=''){return apply(createRuntime(structuredClone(state)).execute({action,payload,token:t,request_id:crypto.randomUUID()}));}
const token=call('login',{username:'admin',password:'bulk-owner-password-123'}).data.token;
function q(a,p={},t=token){const r=call(a,p,t);assert.equal(r.ok,true,a+': '+r.error);return r.data;}
const bad=(a,p,re)=>{const r=call(a,p,token);assert.equal(r.ok,false,a+' should fail');assert.match(r.error,re);};
const cash=q('bootstrap').accounts[0].id;
const grp=q('master.save',{kind:'group',name:'Router'}),cat=q('master.save',{kind:'category',name:'Dual band',parent_id:grp.id}),other=q('master.save',{kind:'group',name:'Cable'});
const brand=q('master.save',{kind:'brand',name:'Tenda'});
const p1=q('product.save',{name:'Bulk A',sale_price:100}),p2=q('product.save',{name:'Bulk B',sale_price:100,category_id:other.id}),svc=q('product.save',{name:'Bulk fitting',service:true,sale_price:50});
const get=(id)=>q('bootstrap').products.find(p=>p.id===id);
let checks=0;const ok=(c,m)=>{assert.ok(c,m);checks++;};

// group + category + brand + low stock + warranty on two products; the service keeps no low-stock alert
let r=q('products.bulk',{ids:[p1.id,p2.id,svc.id],set:{category_id:grp.id,subcategory_id:cat.id,brand_id:brand.id,low_stock:3,warranty:{has_warranty:true,warranty_type:'invoice',warranty_days:365}}});
ok(r.changed===3,'three changed');
for(const id of [p1.id,p2.id]){const p=get(id);ok(p.category_id===grp.id&&p.subcategory_id===cat.id&&p.brand_id===brand.id&&Number(p.low_stock)===3&&p.has_warranty&&p.warranty_type==='invoice'&&Number(p.warranty_days)===365,'fields set on '+p.name);}
{const s=get(svc.id);ok(s.service&&Number(s.low_stock)===0&&s.warranty_type==='invoice'&&s.category_id===grp.id,'service: group set, no low-stock alert, warranty by invoice');}
ok(get(p1.id).name==='Bulk A'&&Number(get(p1.id).sale_price)===100,'names and prices unchanged');
// a new group without a category clears the old category
q('products.bulk',{ids:[p1.id],set:{category_id:other.id}});ok(get(p1.id).category_id===other.id&&get(p1.id).subcategory_id==='','new group clears the category');
// warranty off, inactive
q('products.bulk',{ids:[p2.id],set:{warranty:{has_warranty:false},active:false}});ok(!get(p2.id).has_warranty&&Number(get(p2.id).warranty_days)===0&&!get(p2.id).active,'warranty off and inactive');
// checks
bad('products.bulk',{ids:[],set:{brand_id:brand.id}},/Tick the products/);
bad('products.bulk',{ids:[p1.id],set:{}},/Choose what to change/);
bad('products.bulk',{ids:[p1.id],set:{category_id:''}},/Choose a product group/);
bad('products.bulk',{ids:[p1.id],set:{category_id:grp.id,subcategory_id:'nope'}},/Bulk A: Category must belong/);
bad('products.bulk',{ids:[p1.id],set:{warranty:{has_warranty:true,warranty_days:0}}},/Warranty days/);
checks+=5;
// atomic: one product that cannot switch to serial tracking blocks the batch, the other keeps its old warranty
q('purchase.create',{items:[{product_id:p1.id,qty:2,cost:10,sale_price:20}],payments:[{account_id:cash,amount:20}]});
const before=get(p2.id).warranty_type;
bad('products.bulk',{ids:[p2.id,p1.id],set:{warranty:{has_warranty:true,warranty_type:'serial',warranty_days:30}}},/Bulk A: Cannot enable serial tracking/);
ok(get(p2.id).warranty_type===before&&!get(p2.id).has_warranty,'nothing saved when one product is blocked');
{const a=q('audit.list',{});const rows=Array.isArray(a)?a:(a.rows||[]);ok(rows.some(x=>x.action==='products_bulk'),'activity logged');}
// Dashboard → Customize: each user's own hidden cards reach only that user.
q('user.save',{name:'Cashier One',username:'cashier1',role:'sales',password:'cashier-password-123'});
const ct=call('login',{username:'cashier1',password:'cashier-password-123'}).data.token;
ok(q('dashboard.mine',{hidden:['chart','low_stock','chart','BAD key']},ct).hidden.join()==='chart,low_stock','cleaned list saved');
ok(q('settings.get',{},ct).dashboard_mine==='["chart","low_stock"]','the cashier gets their own choice');
ok(q('settings.get',{}).dashboard_mine===undefined&&!Object.keys(q('settings.get',{})).some(k=>k.startsWith('dash_mine_')),'other users never see it');
console.log(`✓ products bulk edit + own dashboard cards: ${checks} checks passed`);
