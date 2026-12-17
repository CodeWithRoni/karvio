// Warranty ending soon: the list, the manual SMS, the daily automatic SMS (once per item), returns and settings.
import assert from 'node:assert/strict';
import {createRuntime} from '../../supabase/functions/karvio-api/runtime.mjs';
import schema from '../../supabase/functions/karvio-api/schema.json' with {type:'json'};
let state={revision:0,metadata:{properties:{},cache:{},privateSheets:{}},tables:Object.fromEntries(Object.keys(schema).map(n=>[n,[]])),requiresSetup:true};
function apply(r){if(r.response.ok){Object.assign(state.tables,structuredClone(r.changes));state.requiresSetup=false;}state.metadata=structuredClone(r.metadata);state.revision++;return r.response;}
apply(createRuntime(state).initialize({name:'Warranty owner',password:'warranty-owner-password-1'}));
function call(action,payload={},t=''){return apply(createRuntime(structuredClone(state)).execute({action,payload,token:t,request_id:crypto.randomUUID()}));}
const token=call('login',{username:'admin',password:'warranty-owner-password-1'}).data.token;
function q(a,p={},t=token){const r=call(a,p,t);assert.equal(r.ok,true,a+': '+r.error);return r.data;}
const bad=(a,p,re,t=token)=>{const r=call(a,p,t);assert.equal(r.ok,false,a+' should fail');assert.match(r.error,re);};

const save = payload => q('campaign.save',payload);
const list = () => q('campaign.list');
const c=q('customer.save',{name:'Jamil',phones:'01712345678'});
const send={op:'send',ids:[c.id,c.id],phones:['01712345678'],body:'Happy New Year!'};
bad('campaign.save',send,/gateway/);
q('settings.save',{values:{sms_enabled:'true',sms_url:'https://sms.example.com/send?to={number}&text={message}',sms_method:'GET'}});
save({op:'template',name:'Holiday',body:send.body});
assert.equal(list().templates.length,1);
save(send);
let job=list().jobs[0];
assert.equal(job.rows.length,1);
assert.equal(job.rows[0].status,'queued');
const log=state.tables.SmsLog[0];
assert.equal(log.message,'Dear Jamil,\nHappy New Year!\n'+list().shop);
bad('campaign.save',{op:'retry',id:job.id},/confirmed/);
log.status='failed';
save({op:'retry',id:job.id});
assert.equal(state.tables.SmsLog.length,2);
save({...send,when:'2099-01-01T08:00'});
assert.equal(list().jobs.find(j=>j.when.startsWith('2099')).rows[0].status,'pending');
save({op:'block',phone:'+8801712345678'});
bad('campaign.save',send,/recipients/);
const row=state.tables.Settings.find(r=>r.key.startsWith('campaign_job_') && r.value.includes('2099-01-01'));
row.value=row.value.replace('2099-01-01','2000-01-01');
q('campaign.tick');
assert.equal(state.tables.SmsLog.length,2);
assert.ok(list().jobs.some(j=>j.rows[0].status==='skipped'));
assert.ok(!Object.keys(q('bootstrap').settings).some(k=>k.startsWith('campaign_')));
save({op:'allow',phone:c.phones});
save({op:'test',phone:'01912345678',body:'Test'});
const ids=[], phones=[];
for(let i=0;i<12;i++){
  const phone='018123456'+String(i).padStart(2,'0');
  ids.push(q('customer.save',{name:'Contact '+i,phones:phone}).id);
  phones.push(phone);
}
save({op:'send',ids,phones,body:'Holiday'});
assert.equal(state.tables.SmsLog.length,13);
q('campaign.tick');
q('campaign.tick');
assert.equal(state.tables.SmsLog.length,15);
console.log('SMS campaign checks passed');
