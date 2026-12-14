// Staff & Salary: attendance, rules, the salary sheet, advances, salary and commission payments, payslips,
// the Monthly expenses limit and "My attendance".
import assert from 'node:assert/strict';
import {createRuntime} from '../../supabase/functions/karvio-api/runtime.mjs';
import schema from '../../supabase/functions/karvio-api/schema.json' with {type:'json'};
let state={revision:0,metadata:{properties:{},cache:{},privateSheets:{}},tables:Object.fromEntries(Object.keys(schema).map(n=>[n,[]])),requiresSetup:true};
function apply(r){if(r.response.ok){Object.assign(state.tables,structuredClone(r.changes));state.requiresSetup=false;}state.metadata=structuredClone(r.metadata);state.revision++;return r.response;}
apply(createRuntime(state).initialize({name:'Salary owner',password:'salary-owner-password-1'}));
function call(action,payload={},t=''){return apply(createRuntime(structuredClone(state)).execute({action,payload,token:t,request_id:crypto.randomUUID()}));}
const token=call('login',{username:'admin',password:'salary-owner-password-1'}).data.token;
function q(a,p={},t=token){const r=call(a,p,t);assert.equal(r.ok,true,a+': '+r.error);return r.data;}
const bad=(a,p,re,t=token)=>{const r=call(a,p,t);assert.equal(r.ok,false,a+' should fail');assert.match(r.error,re);};
let checks=0;const ok=(c,m)=>{assert.ok(c,m);checks++;};
const login=(u)=>{const r=call('login',{username:u,password:u+'-password-1'});assert.equal(r.ok,true,r.error);return r.data;};
const cash=q('bootstrap').accounts[0].id;
const today=new Date(Date.now()+6*3600e3).toISOString().slice(0,10), cur=today.slice(0,7);
const prev=(()=>{let [y,m]=cur.split('-').map(Number);m--;if(!m){m=12;y--;}return y+'-'+String(m).padStart(2,'0');})();
const rafi=q('user.save',{name:'Rafi',username:'rafi',password:'rafi-password-1',role:'sales',phone:'01712000011',active:true});
const sumon=q('user.save',{name:'Sumon',username:'sumon',password:'sumon-password-1',role:'manager',phone:'01712000012',active:true});
q('expense.recurring.save',{templates:[{name:'Rafi salary',category:'Salary',amount:15600,account_id:cash,day:1,staff_id:rafi.id}]});

let v=q('hr.month',{month:prev}), r=v.rows.find(x=>x.id===rafi.id), W=v.working_days;
ok(v.rows.length===2&&!v.rows.some(x=>x.name==='Salary owner'),'sheet: active staff, not the owner');
ok(r.salary===15600&&r.net===15600&&r.due===15600&&W===v.days.filter(d=>d.wd!==5).length,'salary from Monthly expenses, Fridays off, unmarked = present');
ok(v.rows.find(x=>x.id===sumon.id).line===null,'no salary line → not set');
const work=v.days.filter(d=>d.wd!==5).map(d=>d.d);
v=q('hr.attendance',{month:prev,marks:{[rafi.id]:{[work[0]]:'A',[work[1]]:'H',[work[2]]:'L'}}});
r=v.rows.find(x=>x.id===rafi.id);const per=15600/W;
ok(r.absent===1&&r.half===1&&r.leave===1&&r.cut===Math.round(per*1.5)&&r.worked===W-1.5,'absent + half day cut, paid leave not cut');
v=q('hr.attendance',{month:prev,holidays:{[work[3]]:'Victory Day'}});ok(v.working_days===W-1&&v.holidays[work[3]]==='Victory Day','a holiday for everyone');
W=v.working_days;
q('hr.setup',{month:prev,cut_absent:false});r=q('hr.month',{month:prev}).rows.find(x=>x.id===rafi.id);ok(r.cut===0,'cut switched off');
q('hr.setup',{month:prev,cut_absent:true,cut_half:false});r=q('hr.month',{month:prev}).rows.find(x=>x.id===rafi.id);ok(r.cut===Math.round(15600/W),'half day not cut');
q('hr.setup',{month:prev,cut_half:true});
q('hr.adjust',{month:prev,staff_id:rafi.id,bonus:500,other:200,other_note:'Late',cut:0});
r=q('hr.month',{month:prev}).rows.find(x=>x.id===rafi.id);ok(r.cut===0&&r.cut_changed&&r.bonus===500&&r.other===200&&r.net===15900,'bonus, other cut and a waived absent cut');
q('hr.adjust',{month:prev,staff_id:rafi.id,bonus:500,other:200,other_note:'Late'});
r=q('hr.month',{month:prev}).rows.find(x=>x.id===rafi.id);const cut=r.cut;ok(cut>0&&!r.cut_changed,'cut worked out again');
// joined mid-month: days before are left out
q('hr.setup',{month:prev,staff:{[sumon.id]:{joined:prev+'-15'}}});
r=q('hr.month',{month:prev}).rows.find(x=>x.id===sumon.id);ok(r.my_days<r.working_days&&r.absent===0&&r.joined===prev+'-15','joined on the 15th');
bad('hr.setup',{staff:{[sumon.id]:{joined:prev+'-15',left:prev+'-01'}}},/before the joining/);
// advance, then salary
v=q('hr.pay',{month:prev,staff_id:rafi.id,kind:'advance',amount:3000,account_id:cash,date:today});
r=v.rows.find(x=>x.id===rafi.id);ok(r.advance===3000&&v.slip.slip.startsWith('ADV-')&&v.slip.kind==='advance','advance with its slip');
const due=r.due;ok(due===15600-cut-3000-200+500,'net = salary − cut − advance − other + bonus');
bad('hr.pay',{month:prev,staff_id:rafi.id,kind:'salary',amount:due+1,account_id:cash},/is owed/);
bad('hr.pay',{month:prev,staff_id:sumon.id,kind:'salary',amount:100,account_id:cash},/no salary yet/);
v=q('hr.pay',{month:prev,staff_id:rafi.id,kind:'salary',amount:due,account_id:cash,date:today});
r=v.rows.find(x=>x.id===rafi.id);ok(r.due===0&&r.paid===due&&v.slip.slip.startsWith('SAL-')&&v.slip.detail.bonus===500,'salary paid, payslip has the details');
const salSlip=v.slip.id;
const tpl=q('expense.recurring').templates.find(t=>t.staff_id===rafi.id);ok(!tpl.missed.some(m=>m.month===prev),'Monthly expenses: that month is done');
const ex=q('expenses.list',{from:today,to:today});ok((ex.rows||ex).filter(e=>/Rafi/.test(e.note)).length===2,'two Salary expenses');
// the limit: salary paid for last month counts in last month, the bonus is outside it
const lim=q('expense.limit',{category:'Salary',staff_id:rafi.id,date:prev+'-10'});ok(lim.spent===3000+due-500,'limit: advance + salary − bonus, in the month it is for');
ok(q('expense.limit',{category:'Salary',staff_id:rafi.id,date:today}).spent===0,'this month untouched');
// commission (this month)
q('commission.save',{rules:{basis:'sales',rate:1}});
const pr=q('product.save',{name:'Salary test item',sale_price:10000});
q('purchase.create',{items:[{product_id:pr.id,qty:2,cost:8000}],payments:[{account_id:cash,amount:16000}]});
const rs=login('rafi');
q('sale.create',{items:[{product_id:pr.id,qty:1,price:10000}],payments:[{account_id:cash,amount:10000}]},rs.token);
r=q('hr.month',{month:cur}).rows.find(x=>x.id===rafi.id);ok(r.commission===100&&r.commission_due===100,'commission from Staff commission');
bad('hr.pay',{month:cur,staff_id:rafi.id,kind:'commission',amount:101,account_id:cash},/commission to pay/);
v=q('hr.pay',{month:cur,staff_id:rafi.id,kind:'commission',amount:100,account_id:cash});
r=v.rows.find(x=>x.id===rafi.id);ok(r.commission_due===0&&r.paid===0&&q('expense.limit',{category:'Salary',staff_id:rafi.id,date:today}).spent===0,'commission paid separately, outside the limit');
// Pay all due
q('expense.recurring.save',{templates:[{...tpl,amount:15600},{name:'Sumon salary',category:'Salary',amount:20000,account_id:cash,day:1,staff_id:sumon.id}]});
v=q('hr.pay.all',{month:cur,account_id:cash});ok(v.paid_all.length===2&&v.rows.every(x=>!x.line||x.due===0),'pay all due');
bad('hr.pay.all',{month:cur,account_id:cash},/Nobody has salary due/);
// staff: own page only
ok(!Object.keys(q('settings.get',{},rs.token)).some(k=>k.startsWith('hr_'))&&!Object.keys(q('settings.get')).some(k=>k.startsWith('hr_')),'salary data is not in settings');
bad('hr.month',{month:prev},/Permission denied/,rs.token);
bad('hr.attendance',{month:prev,marks:{[rafi.id]:{1:'P'}}},/Permission denied/,rs.token);
const mine=q('hr.mine',{month:prev},rs.token);
ok(mine.counts.A===1&&mine.counts.H===1&&mine.counts.L===1&&mine.slips.length>=3&&mine.slips.every(s=>s.slip),'My attendance: own marks and own payslips');
ok(q('hr.slip',{id:salSlip},rs.token).amount===due,'own payslip opens');
const ss=login('sumon');bad('hr.slip',{id:salSlip},/another person/,ss.token);
ok(q('hr.mine',{month:prev},ss.token).slips.length===1,'others see only their own payslips');
// a manager given the permission can run it
q('user.save',{id:sumon.id,name:'Sumon',username:'sumon',role:'manager',phone:'01712000012',active:true,perms:['staff_salary','expenses']});
ok(q('hr.month',{month:prev},login('sumon').token).rows.length===2,'staff & salary permission');
// fill from sign-ins marks past unmarked working days
const f=q('hr.attendance.fill',{month:cur});ok(f.filled.present+f.filled.absent>=0&&typeof f.filled.absent==='number','fill from sign-ins');
const rm=f.marks[rafi.id]||{};ok(rm[Number(today.slice(8))]!=='A','today, with a sale, is not marked absent');
bad('hr.attendance',{month:prev,marks:{[rafi.id]:{40:'A'}}},/not in/);
bad('hr.attendance',{month:prev,marks:{[rafi.id]:{2:'X'}}},/Use P, A, L or H/);
// a manager whose expenses need approval: salary payments wait for the admin too
q('user.save',{id:sumon.id,name:'Sumon',username:'sumon',role:'manager',phone:'01712000012',active:true,perms:['staff_salary','expenses'],approvals:['expense']});
const st2=login('sumon').token;
// (next month: this month and last month are fully paid, and an advance only comes from what is left of a month's salary)
const nxt=(()=>{let [y,m]=cur.split('-').map(Number);m++;if(m>12){m=1;y++;}return y+'-'+String(m).padStart(2,'0');})();
const before=q('hr.month',{month:nxt}).rows.find(x=>x.id===rafi.id);
const held=q('hr.pay',{month:nxt,staff_id:rafi.id,kind:'advance',amount:500,account_id:cash},st2);
ok(held.pending_approval&&held.approval.summary.party==='Advance — Rafi ('+['January','February','March','April','May','June','July','August','September','October','November','December'][Number(nxt.slice(5))-1]+' '+nxt.slice(0,4)+')'&&held.approval.summary.amount===500,'held for approval: '+JSON.stringify(held.approval.summary));
ok(q('hr.month',{month:nxt}).rows.find(x=>x.id===rafi.id).advance===before.advance,'nothing paid yet');
const dec=q('approval.decide',{id:held.approval.id,decision:'approve'});
ok(dec.status==='approved'&&/^ADV-/.test(dec.result_no)&&q('hr.month',{month:nxt}).rows.find(x=>x.id===rafi.id).advance===before.advance+500,'approved: the advance is paid with its slip');
// branches: a manager fixed to one branch sees commission earned in every branch
let br=q('branch.save',{name:'Main Branch'});br=q('branch.save',{name:'Uttara'});
const mainB=br.list.find(b=>b.main).id, uttara=br.list.find(b=>b.name==='Uttara').id;
q('branch.assign',{users:{[sumon.id]:mainB}});
const comBefore=q('hr.month',{month:cur}).rows.find(x=>x.id===rafi.id).commission;
const inB=(a,pl,t)=>apply(createRuntime(structuredClone(state)).execute({action:a,payload:pl,token:t,request_id:crypto.randomUUID(),branch:uttara}));
const pu=inB('purchase.create',{items:[{product_id:pr.id,qty:1,cost:8000}],payments:[{account_id:cash,amount:8000}]},token);assert.equal(pu.ok,true,pu.error);
const rt=login('rafi').token;const rsale=inB('sale.create',{items:[{product_id:pr.id,qty:1,price:10000}],payments:[{account_id:cash,amount:10000}]},rt);
assert.equal(rsale.ok,true,rsale.error);{
  const all=q('hr.month',{month:cur}).rows.find(x=>x.id===rafi.id).commission;
  const fromMain=q('hr.month',{month:cur},login('sumon').token).rows.find(x=>x.id===rafi.id).commission;
  ok(all===comBefore+100&&fromMain===all,'commission counts every branch, also for a branch manager: '+all+' / '+fromMain);
}
console.log('staff-salary:',checks,'checks passed');
