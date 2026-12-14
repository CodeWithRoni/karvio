// Deleting a user: only an Administrator, only someone who never did anything in Karvio (signing in does not
// count); a user with any record (a sale, an expense, attendance, a salary line…) is refused, and the owner and
// yourself are never deleted. The admin password is asked, and the deletion is logged.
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
const cash=q('bootstrap').accounts[0].id, pw='owner-password-12';
const mk=(n,role='sales')=>q('user.save',{name:n,username:n.toLowerCase(),password:n.toLowerCase()+'-password-1',role,active:true});
const idle=mk('Idle'), seller=mk('Seller'), mgr=mk('Boss','manager');
const login=(n)=>call('login',{username:n.toLowerCase(),password:n.toLowerCase()+'-password-1'}).data.token;
const idleTok=login('Idle'); // signing in is not activity
const sellerTok=login('Seller');
const prod=q('product.save',{name:'Mouse',sale_price:500,cost_price:300,service:true});
q('sale.create',{items:[{product_id:prod.id,qty:1,price:500}],payments:[{account_id:cash,amount:500}]},sellerTok);

let a=q('user.activity',{id:idle.id}); ok(a.can_delete&&a.total===0,'signed in only: can be deleted');
a=q('user.activity',{id:seller.id}); ok(!a.can_delete&&a.total>0&&a.parts.some(x=>x.label==='sales'),'made a sale: '+JSON.stringify(a.parts));
bad('user.delete',{id:seller.id,password:pw},/cannot be deleted: there are records .*sales.*Turn off "Can sign in"/);
bad('user.delete',{id:idle.id,password:pw},/Permission denied|Only an Administrator/,login('Boss'));
bad('user.delete',{id:idle.id,password:'wrong-password-123'},/password/i);
bad('user.delete',{id:q('users.list').find(u=>u.username==='admin').id,password:pw},/never deleted/);
// an expense paid as salary to someone makes them "used" too; so does a salary line
q('settings.save',{values:{expense_categories:JSON.stringify(['Salary','Other'])}});
const paid=mk('Paidone');
q('expense.create',{category:'Salary',staff_id:paid.id,amount:100,account_id:cash});
ok(!q('user.activity',{id:paid.id}).can_delete,'salary paid to them: kept');
const lined=mk('Lined');
q('expense.recurring.save',{templates:[{name:'Lined salary',category:'Salary',staff_id:lined.id,amount:1000,account_id:cash,day:1}]});
a=q('user.activity',{id:lined.id}); ok(!a.can_delete&&/salary line/.test(a.reason),'salary line: remove it first');
// attendance
const att=mk('Present');
const month=new Date(Date.now()+6*3600e3).toISOString().slice(0,7);
q('hr.attendance',{month,marks:{[att.id]:{1:'A'}}});
ok(!q('user.activity',{id:att.id}).can_delete,'attendance marked: kept');
// delete the idle one
const list=q('user.delete',{id:idle.id,password:pw});
ok(!list.some(u=>u.id===idle.id),'deleted');
ok(!call('users.list',{},idleTok).ok,'their sign-in no longer works');
ok(state.tables.AuditLog.some(r=>JSON.stringify(r).includes('user_delete')),'logged');
ok(call('login',{username:'idle',password:'idle-password-1'}).ok===false,'cannot sign in');
ok(mk('Idle').id!==idle.id,'the username can be used again');
console.log(`User delete: ${checks} checks passed`);
