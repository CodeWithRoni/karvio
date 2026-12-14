// Monthly expenses that are paid for another month: a line pays for "this month" or "last month" (November's rent
// and salary are paid 1–10 December), several open months can be paid at once (two months of internet), every expense
// counts in Profit and the monthly limits in the month it is for while the account moves on the day paid, salary
// lines pay through the salary sheet, and an advance never goes above what is left of that month's salary.
import assert from 'node:assert/strict';
import {createRuntime} from '../../supabase/functions/karvio-api/runtime.mjs';
import schema from '../../supabase/functions/karvio-api/schema.json' with {type:'json'};
let state={revision:0,metadata:{properties:{},cache:{},privateSheets:{}},tables:Object.fromEntries(Object.keys(schema).map(n=>[n,[]])),requiresSetup:true};
function apply(r){if(r.response.ok){Object.assign(state.tables,structuredClone(r.changes));state.requiresSetup=false;}state.metadata=structuredClone(r.metadata);state.revision++;return r.response;}
apply(createRuntime(state).initialize({name:'Owner',password:'owner-password-12'}));
function call(action,payload={},t=''){return apply(createRuntime(structuredClone(state)).execute({action,payload,token:t,request_id:crypto.randomUUID()}));}
const admin=call('login',{username:'admin',password:'owner-password-12'}).data.token;
function q(a,p={},t=admin){const r=call(a,p,t);assert.equal(r.ok,true,a+': '+r.error);return r.data;}
let checks=0;const ok=(c,m)=>{assert.ok(c,m);checks++;};const eq=(a,b,m)=>{assert.deepEqual(a,b,m);checks++;};
const bad=(a,pl,re)=>{const r=call(a,pl,admin);assert.equal(r.ok,false,a+' should fail');assert.match(r.error,re);checks++;return r.error;};
const boot=q('bootstrap'), cash=boot.accounts[0].id;
const today=new Date(Date.now()+6*3600e3).toISOString().slice(0,10), cur=today.slice(0,7);
const addM=(ym,n)=>{const d=new Date(Date.UTC(+ym.slice(0,4),+ym.slice(5,7)-1+n,1));return d.toISOString().slice(0,7);};
const prev=addM(cur,-1), lastDay=(ym)=>ym+'-'+String(new Date(Date.UTC(+ym.slice(0,4),+ym.slice(5,7),0)).getUTCDate()).padStart(2,'0');
q('settings.save',{values:{expense_categories:JSON.stringify(['Salary','Rent','Internet','Other'])}});
const sam=q('user.save',{name:'Samiul',username:'samiul',password:'samiul-password-1',role:'manager',active:true});

let list=q('expense.recurring.save',{templates:[
  {name:'Staff Salary',category:'Salary',staff_id:sam.id,amount:8000,account_id:cash,day:10,pays_for:'last'},
  {name:'Shop Rent',category:'Rent',amount:3000,account_id:cash,day:10,pays_for:'last'},
  {name:'Internet',category:'Internet',amount:1000,account_id:cash,day:10}]});
const T=(n)=>list.templates.find((t)=>t.name===n);
eq([T('Staff Salary').pays_for,T('Internet').pays_for],['last','this'],'pays for last month / this month');
eq(T('Shop Rent').open.map((o)=>[o.month,o.pay_by]),[[prev,cur+'-10']],'a new "last month" line: last month is paid by the 10th of this month');
eq(T('Shop Rent').next,{month:cur,pay_by:addM(cur,1)+'-10',first:false},'this month comes next month');
eq(T('Staff Salary').open.map((o)=>[o.month,o.amount]),[[prev,8000]],'salary: what the salary sheet says is left');
// Internet started a month earlier: two months open
const rows=state.tables.Settings, srow=rows.find((r)=>r.key==='recurring_expenses'), tpl=JSON.parse(srow.value);
tpl.find((t)=>t.name==='Internet').since=prev; srow.value=JSON.stringify(tpl);
list=q('expense.recurring');
eq(T('Internet').open.map((o)=>o.month),[prev,cur],'internet: last month and this month open');
eq([list.due,q('dashboard').recurring_due],[4,4],'four months to pay, also on the dashboard');

// Pay two months of internet together
bad('expense.recurring.record',{id:T('Internet').id,months:[{month:prev},{month:prev}]},/chosen twice/);
bad('expense.recurring.record',{id:T('Internet').id,months:[{month:prev},{month:cur}],date:prev+'-20'},/date in .* or later/);
bad('expense.recurring.record',{id:T('Internet').id,months:[{month:addM(cur,-5)}]},/not waiting/);
bad('expense.recurring.record',{id:T('Internet').id,months:[{month:cur,amount:0}]},/more than 0/);
let r=q('expense.recurring.record',{id:T('Internet').id,months:[{month:prev,amount:1000},{month:cur,amount:1200}],date:today,note:'bkash'});
eq(r.expenses.map((e)=>[e.amount,e.date]),[[1000,today],[1200,today]],'one expense per month, both paid today');
ok(/\(.*\).*bkash/.test(r.expenses[0].note),'note names the month');
list=r.list; eq([T('Internet').open,T('Internet').last_paid.month],[[],cur],'both months paid');
bad('expense.recurring.record',{id:T('Internet').id,months:[{month:cur}]},/already recorded/);
// Rent for last month, paid now; salary through the salary sheet
r=q('expense.recurring.record',{id:T('Shop Rent').id,months:[{month:prev}],date:today});
bad('expense.recurring.record',{id:T('Staff Salary').id,months:[{month:prev,amount:9000}]},/owed 8000/);
r=q('expense.recurring.record',{id:T('Staff Salary').id,months:[{month:prev}],date:today});
ok(/^Salary — Samiul — /.test(r.expense.note)&&r.expense.amount===8000,'salary line paid as a salary with a slip');
list=r.list; eq([list.due,T('Staff Salary').open,T('Staff Salary').last_paid.month],[0,[],prev],'nothing left to pay');
ok(q('hr.month',{month:prev}).rows.find((x)=>x.id===sam.id).due===0,'salary sheet: last month paid');

// The expense list shows the month each is for
const ex=q('expenses.list',{from:today,to:today});
eq(ex.map((e)=>[e.category,e.for_month]).sort(),[['Internet',cur],['Internet',prev],['Rent',prev],['Salary',prev]].sort(),'For month on each expense');

// Advance: only from this month's own salary
q('hr.pay',{month:cur,kind:'advance',staff_id:sam.id,amount:2000,account_id:cash,date:today});
bad('hr.pay',{month:cur,kind:'advance',staff_id:sam.id,amount:7000,account_id:cash,date:today},/only come from .*'s own salary\. Samiul can get at most 6000 more this month/);
list=q('expense.recurring');

// Profit: last month carries what was paid this month for it; this month does not
const pPrev=q('profit.report',{from:prev+'-01',to:lastDay(prev)});
eq([pPrev.summary.expenses,pPrev.summary.expense_count],[12000,3],'last month: salary 8000 + rent 3000 + internet 1000');
eq([pPrev.expense_months.later_total,pPrev.expense_months.later.length],[12000,3],'paid after the month, shown as such');
eq(pPrev.timeline.reduce((s,x)=>s+x.expenses,0),12000,'the timeline too');
const pCur=q('profit.report',{from:cur+'-01',to:today});
eq(pCur.summary.expenses,3200,'this month: internet 1200 + advance 2000');
eq(pCur.expense_months.elsewhere_total,12000,'paid this month for last month: counted there');
const pend=pCur.expense_months.pending.map((x)=>[x.name,x.month,x.amount,!!x.later]).sort();
eq(pend,[['Shop Rent',cur,3000,true],['Staff Salary',cur,6000,true]],'still to come for this month: rent, salary after the advance');
const pnl=q('report.pnl',{from:prev+'-01',to:lastDay(prev),compare:false});
eq(pnl.lines.find((l)=>l.label==='Total expenses').values.current,-12000,'profit and loss: same months');
// Cash moved on the day paid
const book=q('daybook',{from:today,to:today}).entries.filter((e)=>e.type==='expense');
eq(book.reduce((s,e)=>s+e.amount,0),15200,'the account paid 15,200 today');

// Limits count by the month an expense is for
eq(q('expense.limit',{category:'Internet',date:prev+'-15'}).spent,1000,'internet limit, last month: 1000');
eq(q('expense.limit',{category:'Internet',date:today}).spent,1200,'internet limit, this month: 1200');
eq(q('expense.limit',{category:'Rent',date:today}).spent,0,'rent paid today was for last month');

// Changing which month a line pays for starts it again from this month
list=q('expense.recurring.save',{templates:list.templates.map((t)=>t.name==='Shop Rent'?{...t,pays_for:'this'}:t)});
eq([T('Shop Rent').pays_for,T('Shop Rent').since,T('Shop Rent').open.map((o)=>o.month)],['this',cur,[cur]],'rent now pays for this month');
console.log(`Monthly expenses for another month: ${checks} checks passed`);

// "Starts from": the first month a line is for, whatever month it is saved in
{
  const nxt=addM(cur,1), old=addM(cur,-3);
  let l=q('expense.recurring.save',{templates:[...q('expense.recurring').templates,
    {name:'New staff',category:'Rent',amount:500,account_id:cash,day:10,pays_for:'last',start:nxt},
    {name:'Old internet',category:'Internet',amount:700,account_id:cash,day:5,start:old},
    {name:'Since opening',category:'Other',amount:100,account_id:cash,day:10,pays_for:'last',start:old}]});
  const S=(n)=>l.templates.find((t)=>t.name===n);
  eq([S('New staff').start,S('New staff').open,S('New staff').due,S('New staff').next],[nxt,[],false,{month:nxt,pay_by:addM(nxt,1)+'-10',first:true}],'starts next month: nothing due, first month shown');
  eq(S('Old internet').open.map((o)=>o.month),[old,addM(old,1),addM(old,2),cur],'this-month line from 3 months ago: every month since');
  eq(S('Since opening').open.map((o)=>o.month),[old,addM(old,1),addM(old,2)],'last-month line: up to last month');
  bad('expense.recurring.save',{templates:[{name:'Bad',category:'Rent',amount:1,account_id:cash,day:1,start:'2026-13'}]},/month it starts from/);
  // changing "Pays for" keeps the start month
  l=q('expense.recurring.save',{templates:l.templates.map((t)=>t.name==='Since opening'?{...t,pays_for:'this'}:t)});
  eq(S('Since opening').open.map((o)=>o.month),[old,addM(old,1),addM(old,2),cur],'"Pays for" changed: still from its start month');
  console.log(`Starts from: ${checks} checks so far`);
}
