import assert from 'node:assert/strict';
import {freshDatabase, apiClient, rpcFor} from './pg-harness.mjs';
import {createHandler} from '../../supabase/functions/karvio-api/handler.mjs';

let checks = 0;
const ok = (v, m) => { assert.ok(v, m); checks++; };
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
const db = await freshDatabase();
const {q, raw} = await apiClient(db);
const h = createHandler({rpc: rpcFor(db)});
const post = async (body) => { const r = await h(new Request('http://k', {method: 'POST', body: JSON.stringify(body)})); return {status: r.status, ...(await r.json())}; };
const as = async (username, password) => {
  const call = async (action, payload = {}, token) => (await h(new Request('http://k', {method: 'POST', body: JSON.stringify({action, payload, token, request_id: crypto.randomUUID()})}))).json();
  const token = (await call('login', {username, password})).data.token;
  return {raw: (a, p) => call(a, p, token), q: async (a, p) => { const r = await call(a, p, token); if (!r.ok) throw Error(a + ': ' + r.error); return r.data; }};
};

import {dispatchSms} from '../../supabase/functions/karvio-api/sms.mjs';
await q('user.save', {name: 'Mgr', username: 'mgr', role: 'manager', password: 'mgr-password-1234'});
const mgr=await as('mgr','mgr-password-1234');
eq((await mgr.raw('campaign.list')).ok,false,'permission required');
await q('rolePerms.save',{manager:['campaign']});
await mgr.q('campaign.list');
await q('settings.save',{values:{sms_enabled:'true',sms_url:'https://example.invalid/?to={number}&text={message}',sms_method:'GET'}});
const c=await q('customer.save',{name:'Jamil',phones:'01712345678'});
await mgr.q('campaign.save',{op:'send',body:'Happy New Year',ids:[c.id],phones:['01712345678'],when:'2099-01-01T08:00'});
await db.query(`select public.karvio_register_endpoint('https://abc.supabase.co/functions/v1/karvio-api')`);
await db.query('select karvio_private.campaign_tick()');
eq((await db.query('select * from net.calls')).rows.length,0,'no early send');
await db.query(`update public."Settings" set value=replace(value,'2099-01-01','2000-01-01') where key like 'campaign%'`);
await db.query('select karvio_private.campaign_tick()');
const call=(await db.query('select body from net.calls order by id desc limit 1')).rows[0];
const result=await post(call.body);
eq(result.data?.queued,1,JSON.stringify(result));
eq((await post(call.body)).status,403,'reject replay');
let delivered=0;
await dispatchSms(rpcFor(db),async url=>{
  ok(url.searchParams.get('text').includes('Dear Jamil,'),'personalized');
  delivered++;
  return new Response('success');
});
eq(delivered,1,'mock gateway');
eq((await q('campaign.list')).jobs[0].rows[0].status,'sent','history');
// Simulate a lost reply and a replay of the same immediate send.
const request = {request_id:crypto.randomUUID()};
const payload = {op:'send',body:'Holiday',ids:[c.id],phones:['01712345678']};
await q('campaign.save',payload,request);
await q('campaign.save',payload,request);
eq((await q('campaign.list')).jobs.filter(j=>j.body==='Holiday').length,1,'one campaign after replay');
await dispatchSms(rpcFor(db),async ()=>{ delivered++; return new Response('success'); });
eq(delivered,2,'one scheduled and one immediate SMS after replay');
await db.close();
console.log(checks+' campaign scheduler checks passed');
