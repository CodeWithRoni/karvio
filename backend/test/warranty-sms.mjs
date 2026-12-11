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
let checks=0;const ok=(c,m)=>{assert.ok(c,m);checks++;};
const cash=q('bootstrap').accounts[0].id;
const mk=(name,days,price)=>{const p=q('product.save',{name,sale_price:price,has_warranty:true,warranty_type:'days',warranty_days:days});const sn=[1,2,3].map(n=>name.replace(/\W/g,'')+'-'+n);q('purchase.create',{items:[{product_id:p.id,qty:3,cost:price/2,serials:sn}],payments:[{account_id:cash,amount:price*1.5}]});p.sn=sn;return p;};
const laptop=mk('Test Laptop',20,50000), dvr=mk('Test DVR',10,8000), cable=mk('Test Cable',15,300), monitor=mk('Test Monitor',200,15000);
const karim=q('customer.save',{name:'Karim',phones:'01711000001'}), noPhone=q('customer.save',{name:'No phone'});
const s1=q('sale.create',{customer_id:karim.id,items:[{product_id:laptop.id,qty:1,price:50000,serials:[laptop.sn[0]]},{product_id:dvr.id,qty:1,price:8000,serials:[dvr.sn[0]]},{product_id:cable.id,qty:1,price:300,serials:[cable.sn[0]]},{product_id:monitor.id,qty:1,price:15000,serials:[monitor.sn[0]]}],payments:[{account_id:cash,amount:73300}]});
q('sale.create',{customer_id:noPhone.id,items:[{product_id:dvr.id,qty:1,price:8000,serials:[dvr.sn[1]]}],payments:[{account_id:cash,amount:8000}]});
let l=q('warranty.ending',{days:30});
ok(l.rows.length===4&&l.rows.every(r=>r.days_left<=20)&&!l.rows.some(r=>r.product==='Test Monitor')&&l.auto===false,'items ending within 30 days, auto SMS off by default');
ok(l.rows[0].product==='Test DVR'&&l.rows[0].days_left===10,'nearest first');
ok(l.rows.find(r=>r.customer_name==='No phone').phone==='','no phone shown');
q('settings.save',{values:{sms_warranty_min:1000}});
l=q('warranty.ending',{days:30});ok(!l.rows.some(r=>r.product==='Test Cable'),'cheap items skipped');
bad('warranty.remind',{ids:[l.rows[0].id]},/SMS gateway/);
q('settings.save',{values:{sms_enabled:'true',sms_url:'https://sms.example.com/send?to={number}&text={message}',sms_method:'GET'}});
// the daily check: off → nothing
let t=q('settings.get');ok(t.sms_on_warranty===undefined||t.sms_on_warranty==='false','off until turned on');
bad('settings.save',{values:{sms_warranty_days:90}},/1 to 60/);
q('settings.save',{values:{sms_on_warranty:true,sms_warranty_days:15,sms_warranty_template:'Hi {name}: {product} ({serial}) warranty ends {date}, {days} days. {shop}'}});
let tick=call('summary.tick',{}).data;
ok(tick.warranty&&tick.warranty.sent===1,'daily check: one SMS (Karim\'s DVR, within 15 days): '+JSON.stringify(tick));
ok(/Hi Karim: Test DVR \(TestDVR-1\) warranty ends .* 10 days/.test(q('sms.log')[0].message),'template filled: '+q('sms.log')[0].message);
ok(call('summary.tick',{}).data.warranty.skipped==='already done','once a day');
ok(q('warranty.ending',{days:30}).rows.find(r=>r.product==='Test DVR'&&r.customer_name==='Karim').sent_on,'auto-sent item marked');
// The gateway refuses that SMS after the save (the SMS log turns "failed"): the item is not sent, and the next daily check sends it again.
const dvrKarim=()=>q('warranty.ending',{days:30}).rows.find(r=>r.product==='Test DVR'&&r.customer_name==='Karim');
const firstLog=state.tables.SmsLog.find(r=>/Test DVR/.test(r.message));firstLog.status='failed';
ok(!dvrKarim().sent_on,'a refused SMS does not count as sent');
state.tables.SmsLog.forEach(r=>{r.ts='2000-01-01T00:00:00';});
state.tables.Settings.find(r=>r.key==='wsms_last').value='';
const firstMark=state.tables.Settings.find(r=>/^wsms_\d/.test(r.key));firstMark.value=firstMark.value.replace(/"at":"[^"]+"/,'"at":"2000-01-01T00:00:00"');
tick=call('summary.tick',{}).data;
ok(tick.warranty&&tick.warranty.sent===1,'sent again the next day: '+JSON.stringify(tick));
ok(dvrKarim().sent_on,'the new SMS (not refused) marks it sent');
state.tables.SmsLog.filter(r=>/Test DVR/.test(r.message)&&r!==firstLog).forEach(r=>{r.status='sent';});
ok(dvrKarim().sent_on,'still sent once the gateway confirms');
const unknownLog=state.tables.SmsLog.filter(r=>/Test DVR/.test(r.message)&&r!==firstLog);unknownLog.forEach(r=>{r.status='unknown';});
ok(dvrKarim().sent_on,'an unconfirmed SMS (timeout) counts as sent, so it is never sent twice');
unknownLog.forEach(r=>{r.status='sent';});
ok(!Object.keys(q('settings.get')).some(k=>k.startsWith('wsms_')),'sent records are not in settings');
// manual send for the one without phone is refused
const np=l.rows.find(r=>r.customer_name==='No phone');bad('warranty.remind',{ids:[np.id]},/phone number/);
// manual: Karim's laptop + DVR → one SMS
const kids=l.rows.filter(r=>r.customer_name==='Karim').map(r=>r.id);
let m=q('warranty.remind',{ids:kids});ok(m.results.length===1&&m.results[0].items===2&&m.no_phone===0,'one SMS for one customer with two items');
const log=q('sms.log');ok(/Test Laptop/.test(log[0].message)&&/Test DVR/.test(log[0].message)&&/ and /.test(log[0].message),'both items in one message: '+log[0].message);
l=q('warranty.ending',{days:30});ok(l.rows.filter(r=>r.customer_name==='Karim').every(r=>r.sent_on),'marked as sent');
// a return takes the item off the list
const lap=s1.items.find(i=>i.product_id===laptop.id);
q('sreturn.create',{sale_id:s1.sale.id,items:[{sale_item_id:lap.id,qty:1,serials:[laptop.sn[0]]}],refund:{account_id:cash}});
ok(!q('warranty.ending',{days:30}).rows.some(r=>r.product==='Test Laptop'),'returned item left out');
console.log('warranty-sms:',checks,'checks passed');
