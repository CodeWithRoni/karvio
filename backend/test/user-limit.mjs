// The server owner's limit on a shop's active users: a new active user or switching one back on needs room;
// disabled users do not count; a lower limit removes nobody; no limit means anything goes.
import assert from 'node:assert/strict';
import {createRuntime} from '../../supabase/functions/karvio-api/runtime.mjs';
import schema from '../../supabase/functions/karvio-api/schema.json' with {type:'json'};
let state={revision:0,metadata:{properties:{},cache:{},privateSheets:{}},tables:Object.fromEntries(Object.keys(schema).map(n=>[n,[]])),requiresSetup:true};
function apply(r){if(r.response.ok){Object.assign(state.tables,structuredClone(r.changes));state.requiresSetup=false;}state.metadata=structuredClone(r.metadata);state.revision++;return r.response;}
apply(createRuntime(state).initialize({name:'Owner',password:'owner-password-12'}));
let limit=null;
function call(action,payload={},t=''){return apply(createRuntime(structuredClone(state),{userLimit:limit}).execute({action,payload,token:t,request_id:crypto.randomUUID()}));}
const admin=call('login',{username:'admin',password:'owner-password-12'}).data.token;
function q(a,p={},t=admin){const r=call(a,p,t);assert.equal(r.ok,true,a+': '+r.error);return r.data;}
let checks=0;const eq=(a,b,m)=>{assert.deepEqual(a,b,m);checks++;};
const bad=(a,pl,re)=>{const r=call(a,pl,admin);assert.equal(r.ok,false,a+' should fail');assert.match(r.error,re);checks++;};
const mk=(n,active=true)=>({name:n,username:n.toLowerCase(),password:n.toLowerCase()+'-password-1',role:'sales',active});
eq(q('users.limit'),{limit:null,active:1},'no limit');
limit=3;
const a=q('user.save',mk('Anis')), b=q('user.save',mk('Bina'));
eq(q('users.limit'),{limit:3,active:3},'3 of 3');
bad('user.save',mk('Chan'),/User limit reached: your plan allows 3 active users and the shop already has 3/);
const off=q('user.save',mk('Dipu',false)); eq(off.active,false,'a disabled user can still be added');
bad('user.save',{...mk('Dipu'),id:off.id,password:''},/User limit reached/);
q('user.save',{...mk('Bina',false),id:b.id,password:''}); // disable Bina: room again
q('user.save',{...mk('Dipu'),id:off.id,password:''}); eq(q('users.limit').active,3,'Dipu switched on in Bina\'s place');
q('user.save',{...mk('Anis'),id:a.id,password:'',role:'manager'}); checks++; // editing an active user is fine when full
limit=2; eq(q('users.limit'),{limit:2,active:3},'a lower limit removes nobody');
bad('user.save',{...mk('Bina'),id:b.id,password:''},/allows 2 active users and the shop already has 3/);
limit=null; q('user.save',mk('Emon')); eq(q('users.limit').active,4,'no limit again');
console.log(`User limit: ${checks} checks passed`);
