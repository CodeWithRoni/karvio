// Staff & Salary: attendance, the monthly salary sheet, advances and the rules.
// The monthly salary of each person is their Salary line in Expenses → Monthly expenses.
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { money, fdate, today } from '../lib/format';
import { useApi, useAction, useConfirm, PageHead, Tabs, Btn, Modal, Field, ErrorBox, Loading, Badge, Empty, Select, Info } from '../components/ui';
import DateInput from '../components/DateInput';
import Payslip from '../components/Payslip';
import { KIND_LABEL } from '../lib/payslip';
import { esc, printHtml } from '../lib/export';
import { useStore } from '../lib/store';
import { docOpen, docHead, docWrap } from '../lib/salesDocs';

export const WD = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
const WEEK = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const ROLE = { admin: 'Admin', manager: 'Manager', sales: 'Sales staff', technician: 'Technician' };
const NEXT = { '': 'A', A: 'L', L: 'H', H: '' }; // a click: present → absent → leave → half day → present
export const MARK_TITLE = { '': 'Present', P: 'Present', A: 'Absent', L: 'Paid leave', H: 'Half day' };
const tk = (v) => money(v);
export const addMonth = (m, n) => { let [y, mo] = m.split('-').map(Number); mo += n; while (mo > 12) { mo -= 12; y++; } while (mo < 1) { mo += 12; y--; } return `${y}-${String(mo).padStart(2, '0')}`; };

export function MonthNav({ month, name, onChange }) {
  return (
    <div className="hr-month">
      <button type="button" aria-label="Previous month" onClick={() => onChange(addMonth(month, -1))}>‹</button>
      <b>{name}</b>
      <button type="button" aria-label="Next month" onClick={() => onChange(addMonth(month, 1))}>›</button>
    </div>
  );
}
export function MarkLegend() {
  return (
    <div className="hr-legend">
      {['P', 'A', 'L', 'H'].map((m) => <span key={m}><i className={`hr-c hr-c-${m}`}>{m}</i>{MARK_TITLE[m]}</span>)}
      <span><i className="hr-sw hr-sw-off" />Weekly holiday</span><span><i className="hr-sw hr-sw-hol" />Holiday</span><span><i className="hr-sw hr-sw-out" />Not joined / left</span>
    </div>
  );
}

export default function StaffSalary() {
  const [tab, setTab] = useState('att');
  const [month, setMonth] = useState(() => today().slice(0, 7));
  const q = useApi('hr.month', { month }, [month]);
  const d = q.data;
  const [slip, setSlip] = useState(null);
  return (
    <div className="page">
      <PageHead title="Staff & Salary" sub="Attendance, advances and the monthly salary sheet" />
      <div className="hr-bar">
        <Tabs value={tab} onChange={setTab} tabs={[['att', 'Attendance'], ['sheet', 'Salary sheet'], ['adv', 'Advances'], ['setup', 'Salary setup']]} />
        {tab !== 'setup' && d && <MonthNav month={month} name={d.month_name} onChange={setMonth} />}
      </div>
      <ErrorBox error={q.error} onRetry={q.reload} />
      {!d && q.loading && <Loading />}
      {d && tab === 'att' && <Attendance d={d} setData={q.setData} />}
      {d && tab === 'sheet' && <Sheet d={d} setData={q.setData} onSlip={setSlip} />}
      {d && tab === 'adv' && <Advances d={d} setData={q.setData} onSlip={setSlip} />}
      {d && tab === 'setup' && <Setup d={d} setData={q.setData} />}
      {slip && <Payslip slip={slip} onClose={() => setSlip(null)} />}
    </div>
  );
}

/* ---------------- Attendance ---------------- */
function Attendance({ d, setData }) {
  const [draft, setDraft] = useState({}); // { uid: { day: mark } } — changes not saved yet
  const [hol, setHol] = useState(null); // the day whose holiday is being set
  const [busy, run] = useAction();
  const [confirmBox, confirm] = useConfirm();
  const toast = useStore((s) => s.toast);
  useEffect(() => { setDraft({}); }, [d.month]);
  const changes = Object.values(draft).reduce((n, x) => n + Object.keys(x).length, 0);
  const staff = d.rows.filter((r) => r.active || Object.keys(d.marks[r.id] || {}).length);
  const markOf = (uid, day) => (draft[uid] && draft[uid][day] !== undefined ? draft[uid][day] : (d.marks[uid] || {})[day] || '');
  const click = (uid, day) => setDraft((x) => {
    const cur = markOf(uid, day), next = NEXT[cur], saved = (d.marks[uid] || {})[day] || '';
    const row = { ...(x[uid] || {}) };
    if (next === saved) delete row[day]; else row[day] = next;
    return { ...x, [uid]: row };
  });
  const save = async () => {
    const marks = {}; Object.keys(draft).forEach((uid) => { if (Object.keys(draft[uid]).length) marks[uid] = Object.fromEntries(Object.entries(draft[uid]).map(([k, v]) => [k, v || 'P'])); });
    const r = await run(() => api('hr.attendance', { month: d.month, marks }), 'Attendance saved');
    if (r) { setData(r); setDraft({}); }
  };
  const fill = async () => {
    if (changes) return;
    const ok = await confirm({ title: 'Mark from sign-ins', message: 'For every past working day of this month that has no mark yet: a person who signed in to Karvio or worked in it that day stays Present; a person who did not is marked Absent. Days you already marked are not changed. You can change any box afterwards.', confirmLabel: 'Mark days' });
    if (!ok) return;
    const r = await run(() => api('hr.attendance.fill', { month: d.month }));
    if (r) { setData(r); toast(`Marked ${r.filled.absent} absent day${r.filled.absent === 1 ? '' : 's'}; days with a sign-in stay present`); }
  };
  const saveHol = async (day, name) => {
    const r = await run(() => api('hr.attendance', { month: d.month, holidays: { [day]: name } }), name ? 'Holiday saved' : 'Holiday removed');
    if (r) { setData(r); setHol(null); }
  };
  const isOut = (r, x) => (r.joined && x.date < r.joined) || (r.left && x.date > r.left);
  const counts = (r) => {
    const c = { P: 0, A: 0, L: 0, H: 0 };
    d.days.forEach((x) => { if (x.off || x.hol || isOut(r, x)) return; const m = markOf(r.id, x.d); if (m) c[m]++; else if (x.date <= d.today) c.P++; });
    return c;
  };
  return (
    <>
      <div className="hr-tools">
        <MarkLegend />
        <span className="spacer" />
        <Btn onClick={fill} disabled={busy || changes > 0} title={changes ? 'Save your changes first' : 'Absent for past days with no sign-in'}>Mark from sign-ins</Btn>
        {changes > 0 && <Btn onClick={() => setDraft({})}>Undo changes</Btn>}
        <Btn kind="primary" busy={busy} disabled={!changes} onClick={save}>{changes ? `Save (${changes})` : 'Save'}</Btn>
      </div>
      <p className="muted hr-help">Click a box to change it: Present → Absent → Leave → Half day. Click a date at the top to make that day a holiday for everyone.</p>
      {!staff.length ? <Empty title="No staff yet" icon="users">Add staff under Users & Roles.</Empty> : (
        <div className="card hr-grid-card">
          <table className="hr-att">
            <thead><tr><th className="hr-name">Staff</th>
              {d.days.map((x) => <th key={x.d} className={x.hol ? 'hol' : x.off ? 'off' : ''} title={x.hol || (x.off ? 'Weekly holiday' : 'Click to make this day a holiday')}>
                <button type="button" onClick={() => setHol(x)}>{x.d}<small>{WD[x.wd]}</small></button></th>)}
              <th title="Present">P</th><th title="Absent">A</th><th title="Paid leave">L</th><th title="Half day">½</th></tr></thead>
            <tbody>{staff.map((r) => { const c = counts(r); return (
              <tr key={r.id}><td className="hr-name"><b>{r.name}</b><small>{ROLE[r.role] || r.role}{r.joined ? ` · joined ${fdate(r.joined)}` : ''}{r.left ? ` · left ${fdate(r.left)}` : ''}</small></td>
                {d.days.map((x) => {
                  if (isOut(r, x)) return <td key={x.d} className="out" title="Not working here on this day" />;
                  if (x.hol) return <td key={x.d} className="hol" title={x.hol} />;
                  if (x.off) return <td key={x.d} className="off" />;
                  const m = markOf(r.id, x.d), future = x.date > d.today, changed = draft[r.id] && draft[r.id][x.d] !== undefined;
                  return <td key={x.d}><button type="button" className={`hr-c hr-c-${m || 'P'} ${!m ? 'auto' : ''} ${future && !m ? 'future' : ''} ${changed ? 'chg' : ''}`} title={`${fdate(x.date)}: ${MARK_TITLE[m]}`} aria-label={`${r.name} ${fdate(x.date)} ${MARK_TITLE[m]}`} onClick={() => click(r.id, x.d)}>{future && !m ? '' : m || 'P'}</button></td>;
                })}
                <td className="tot ok">{c.P}</td><td className="tot bad">{c.A}</td><td className="tot info">{c.L}</td><td className="tot warn">{c.H}</td></tr>); })}</tbody>
          </table>
        </div>
      )}
      {confirmBox}
      {hol && <HolidayBox day={hol} busy={busy} onSave={saveHol} onClose={() => setHol(null)} />}
    </>
  );
}

function HolidayBox({ day, busy, onSave, onClose }) {
  const [name, setName] = useState(day.hol || '');
  return (
    <Modal open title={`${fdate(day.date)} (${WEEK[day.wd]})`} onClose={onClose} size="sm"
      footer={<>{day.hol && <Btn busy={busy} onClick={() => onSave(day.d, '')}>Not a holiday</Btn>}<span className="spacer" /><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" busy={busy} onClick={() => onSave(day.d, name.trim() || 'Holiday')}>Holiday for everyone</Btn></>}>
      <Field label="Holiday name" hint="For example Victory Day. The day is not counted as a working day for anyone.">
        <input value={name} maxLength={40} autoFocus onChange={(e) => setName(e.target.value)} placeholder="Holiday" />
      </Field>
    </Modal>
  );
}

/* ---------------- Salary sheet ---------------- */
function Sheet({ d, setData, onSlip }) {
  const [pay, setPay] = useState(null); // { row, kind }
  const [adj, setAdj] = useState(null);
  const [all, setAll] = useState(false);
  const [list, setList] = useState(null);
  const t = d.totals, rows = d.rows.filter((r) => r.line || r.paid || r.advance || r.commission || r.active);
  const openSlip = async (id) => { const s = await api('hr.slip', { id }); onSlip(s); };
  const printSheet = () => {
    const head = ['Staff', 'Salary', 'Days worked', 'Absent cut', 'Advance', 'Other cut', 'Bonus', 'Net salary', 'Paid', 'Due', 'Commission'];
    const body = rows.map((r) => [r.name, r.line ? money(r.salary, false) : 'Not set', `${r.worked} / ${r.my_days}`, money(r.cut, false), money(r.advance, false), money(r.other, false), money(r.bonus, false), money(r.net, false), money(r.paid, false), money(Math.max(r.due, 0), false), money(r.commission, false)]);
    const tr = (c, tag = 'td') => `<tr>${c.map((x, i) => `<${tag}${i ? ' class="r"' : ''}>${esc(x)}</${tag}>`).join('')}</tr>`;
    const html = `${docOpen()}${docHead('SALARY SHEET', `<b>${esc(d.month_name)}</b><br>${d.working_days} working days`)}<table><thead>${tr(head, 'th')}</thead><tbody>${body.map((c) => tr(c)).join('')}${tr(['Total', money(t.salary, false), '', money(t.cut, false), money(t.advance, false), money(t.other, false), money(t.bonus, false), money(t.net, false), money(t.paid, false), money(t.due, false), money(t.commission, false)])}</tbody></table><div class="foot" style="margin-top:40px"><span>Prepared by: ____________________</span><span>Approved by: ____________________</span></div></div>`;
    printHtml(docWrap([html]));
  };
  return (
    <>
      <div className="hr-tools">
        <span className="muted">{d.working_days} working days{d.cfg.off.length ? ` · ${d.cfg.off.map((n) => WEEK[n]).join(', ')} off` : ''}{Object.keys(d.holidays).length ? ` · ${Object.keys(d.holidays).length} holiday${Object.keys(d.holidays).length === 1 ? '' : 's'}` : ''}</span>
        <span className="spacer" />
        <Btn onClick={() => setPay({ row: null, kind: 'advance' })}>Give advance</Btn>
        <Btn onClick={printSheet}>Print sheet</Btn>
        <Btn kind="primary" disabled={!(t.due > 0)} onClick={() => setAll(true)}>Pay all due</Btn>
      </div>
      <div className="kpis hr-kpis">
        <div className="kpi"><span>Total salary</span><b>{tk(t.salary)}</b><small>from Expenses → Monthly expenses</small></div>
        <div className="kpi"><span>Cuts & advances</span><b className="down">{tk(t.cut + t.advance + t.other)}</b><small>absent {money(t.cut, false)} · advance {money(t.advance, false)} · other {money(t.other, false)}</small></div>
        <div className="kpi"><span>Salary still to pay</span><b className={t.due > 0 ? 'warn' : ''}>{tk(t.due)}</b><small>{((n) => `${n} ${n === 1 ? 'person' : 'people'}`)(rows.filter((r) => r.line && r.due > 0.005).length)}</small></div>
        <div className="kpi"><span>Commission to pay</span><b>{tk(t.commission_due)}</b><small>paid separately · outside the salary limit</small></div>
      </div>
      {!rows.length ? <Empty title="No staff yet" icon="users" /> : (
        <div className="card hr-sheet-card">
          <table className="hr-sheet">
            <thead><tr><th>Staff</th><th className="r">Salary</th><th className="r">Days worked</th><th className="r">Absent cut</th><th className="r">Advance</th><th className="r">Other cut</th><th className="r">Bonus</th><th className="r">Net salary</th><th className="r">Paid</th><th>Status</th><th /><th className="r hr-sep">Commission</th><th /></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.id}>
                <td><b>{r.name}</b><small className="muted">{ROLE[r.role] || r.role}</small></td>
                <td className="r">{r.line ? tk(r.salary) : <span className="hr-notset"><Badge tone="warn">Not set</Badge><Link to="/expenses" className="link">Add in Monthly expenses</Link></span>}{r.line && r.salary_for_days !== r.salary && <small className="muted">for {r.my_days} of {r.working_days} days: {money(r.salary_for_days, false)}</small>}</td>
                <td className="r">{r.worked} / {r.my_days}<small className="muted">{[r.absent && `${r.absent} A`, r.half && `${r.half} ½`, r.leave && `${r.leave} L`].filter(Boolean).join(' · ')}</small></td>
                <td className="r hr-neg">{r.cut ? `− ${money(r.cut, false)}` : '—'}{r.cut_changed && <small className="muted">changed</small>}</td>
                <td className="r hr-neg">{r.advance ? `− ${money(r.advance, false)}` : '—'}</td>
                <td className="r hr-neg" title={r.other_note}>{r.other ? `− ${money(r.other, false)}` : '—'}</td>
                <td className="r hr-pos">{r.bonus ? `+ ${money(r.bonus, false)}` : '—'}</td>
                <td className="r"><b>{r.line ? tk(r.net) : '—'}</b></td>
                <td className="r">{r.paid ? money(r.paid, false) : '—'}</td>
                <td>{!r.line ? '' : r.due > 0.005 ? <Badge tone="warn">{money(r.due, false)} due</Badge> : r.due < -0.005 ? <Badge tone="bad">Overpaid {money(-r.due, false)}</Badge> : <Badge tone="ok">Paid</Badge>}</td>
                <td><div className="hr-acts">
                  <Btn size="sm" onClick={() => setAdj(r)} title="Bonus, other cut, absent cut">Adjust</Btn>
                  {r.payments.length > 0 && <Btn size="sm" onClick={() => setList(r)}>Payslips ({r.payments.length})</Btn>}
                  {r.line && r.due > 0.005 && <Btn size="sm" kind="primary" onClick={() => setPay({ row: r, kind: 'salary' })}>Pay salary</Btn>}
                </div></td>
                <td className="r hr-sep">{r.commission ? money(r.commission, false) : '—'}{r.commission_paid > 0 && <small className="muted">paid {money(r.commission_paid, false)}</small>}</td>
                <td>{r.commission_due > 0.005 ? <Btn size="sm" onClick={() => setPay({ row: r, kind: 'commission' })}>Pay commission</Btn> : r.commission > 0 ? <Badge tone="ok">Paid</Badge> : ''}</td>
              </tr>))}</tbody>
          </table>
        </div>
      )}
      <p className="muted hr-help">Net salary = salary − absent cut − advance − other cut + bonus.<Info wide>Paying books a Salary expense for that person, so Expenses and profit include it. Salary and advances stay within the person's Monthly expenses line for the month; bonus and commission are outside it.</Info></p>
      {pay && <PayForm d={d} pay={pay} onClose={() => setPay(null)} onDone={(r) => { setPay(null); if (r.pending_approval) return; setData(r); if (r.slip) onSlip(r.slip); }} />}
      {all && <PayAll d={d} onClose={() => setAll(false)} onDone={(r) => { setAll(false); if (!r.pending_approval) setData(r); }} />}
      {adj && <AdjustForm d={d} row={adj} onClose={() => setAdj(null)} onDone={(r) => { setData(r); setAdj(null); }} />}
      {list && (
        <Modal open size="md" title={`${list.name} — ${d.month_name}`} onClose={() => setList(null)} footer={<Btn onClick={() => setList(null)}>Close</Btn>}>
          <table className="hr-list"><thead><tr><th>Date</th><th>What</th><th>Slip</th><th className="r">Amount</th><th /></tr></thead>
            <tbody>{list.payments.map((p) => <tr key={p.id}><td>{fdate(p.date)}</td><td>{KIND_LABEL[p.kind]}</td><td>{p.slip || <span className="muted">Monthly expenses</span>}</td><td className="r">{money(p.amount, false)}</td>
              <td className="r">{p.slip && <Btn size="sm" onClick={() => openSlip(p.id).then(() => setList(null))}>View / print</Btn>}</td></tr>)}</tbody></table>
          <p className="field-hint">To cancel a payment, cancel its expense on the Expenses page; the sheet follows.</p>
        </Modal>
      )}
    </>
  );
}

function AccountPick({ d, value, onChange }) {
  return <Select value={value} onChange={onChange} allowEmpty={false} options={d.accounts.map((a) => ({ id: a.id, name: a.name }))} />;
}
function PayForm({ d, pay, onClose, onDone }) {
  const staff = d.rows.filter((r) => r.active || r.id === pay.row?.id);
  const [f, setF] = useState(() => ({ staff_id: pay.row?.id || '', amount: pay.row ? (pay.kind === 'commission' ? pay.row.commission_due : pay.kind === 'salary' ? pay.row.due : '') : '', account_id: d.accounts[0]?.id || '', date: today(), note: '' }));
  const [busy, run] = useAction();
  const row = d.rows.find((r) => r.id === f.staff_id);
  const label = { salary: 'Pay salary', advance: 'Give advance', commission: 'Pay commission' }[pay.kind];
  // an advance only comes out of what is left of this month's salary
  const advLeft = pay.kind === 'advance' && row?.line ? Math.max(row.due, 0) : null, overAdv = advLeft !== null && Number(f.amount) > advLeft + 0.005;
  const save = async () => {
    const r = await run(() => api('hr.pay', { month: d.month, kind: pay.kind, staff_id: f.staff_id, amount: Number(f.amount), account_id: f.account_id, date: f.date, note: f.note }), `${label}: done`);
    if (r) onDone(r);
  };
  return (
    <Modal open size="sm" title={`${label} — ${d.month_name}`} onClose={onClose}
      footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" busy={busy} disabled={!f.staff_id || !(Number(f.amount) > 0) || !f.account_id || overAdv} onClick={save}>{label}</Btn></>}>
      <div className="form-grid">
        <Field label="Staff" wide>{pay.row ? <b>{pay.row.name}</b> : <Select value={f.staff_id} onChange={(v) => setF({ ...f, staff_id: v })} placeholder="Choose a person" options={staff.map((r) => ({ id: r.id, name: r.name }))} />}</Field>
        <Field label="Amount" hint={row ? (pay.kind === 'salary' ? `Due: ${money(row.due)}` : pay.kind === 'commission' ? `Commission to pay: ${money(row.commission_due)}` : row.line ? `Salary ${money(row.salary)} · already ${money(row.advance)} advance, ${money(row.paid)} paid · ${money(advLeft)} can still be given for ${d.month_name}` : 'No salary line yet') : ''}>
          <input type="number" min="0" step="any" value={f.amount} className={overAdv ? 'invalid' : ''} aria-invalid={overAdv || undefined} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
        {overAdv && <div className="form-error" role="alert" style={{ gridColumn: '1 / -1' }}>An advance can only come from {d.month_name}'s own salary. {row.name} can get at most {money(advLeft)} more this month.</div>}
        <Field label="Paid from"><AccountPick d={d} value={f.account_id} onChange={(v) => setF({ ...f, account_id: v })} /></Field>
        <Field label="Date paid"><DateInput value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
        <Field label="Note" wide><input value={f.note} maxLength={150} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="Optional" /></Field>
      </div>
      {pay.kind === 'advance' && <p className="field-hint">The advance is taken off the salary of {d.month_name}.</p>}
    </Modal>
  );
}
function PayAll({ d, onClose, onDone }) {
  const [f, setF] = useState({ account_id: d.accounts[0]?.id || '', date: today() });
  const [busy, run] = useAction();
  const due = d.rows.filter((r) => r.line && r.due > 0.005);
  const save = async () => { const r = await run(() => api('hr.pay.all', { month: d.month, ...f }), `Salary paid to ${due.length} people`); if (r) onDone(r); };
  return (
    <Modal open size="sm" title={`Pay all due — ${d.month_name}`} onClose={onClose}
      footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" busy={busy} disabled={!f.account_id} onClick={save}>Pay {money(d.totals.due)}</Btn></>}>
      <table className="hr-list"><tbody>{due.map((r) => <tr key={r.id}><td>{r.name}</td><td className="r"><b>{money(r.due)}</b></td></tr>)}</tbody></table>
      <div className="form-grid" style={{ marginTop: 12 }}>
        <Field label="Paid from"><AccountPick d={d} value={f.account_id} onChange={(v) => setF({ ...f, account_id: v })} /></Field>
        <Field label="Date paid"><DateInput value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
      </div>
      <p className="field-hint">Each person gets their own Salary expense and payslip. Commission is not included.</p>
    </Modal>
  );
}
function AdjustForm({ d, row, onClose, onDone }) {
  const [f, setF] = useState({ bonus: row.bonus || '', other: row.other || '', other_note: row.other_note || '', cut: row.cut_changed ? row.cut : '', changeCut: row.cut_changed });
  const [busy, run] = useAction();
  const save = async () => {
    const r = await run(() => api('hr.adjust', { month: d.month, staff_id: row.id, bonus: Number(f.bonus) || 0, other: Number(f.other) || 0, other_note: f.other_note, cut: f.changeCut ? Number(f.cut) || 0 : null }), 'Saved');
    if (r) onDone(r);
  };
  return (
    <Modal open size="sm" title={`${row.name} — ${d.month_name}`} onClose={onClose}
      footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" busy={busy} onClick={save}>Save</Btn></>}>
      <div className="form-grid">
        <Field label="Bonus" hint="Added to the salary; outside the Monthly expenses limit"><input type="number" min="0" step="any" value={f.bonus} onChange={(e) => setF({ ...f, bonus: e.target.value })} /></Field>
        <Field label="Other cut"><input type="number" min="0" step="any" value={f.other} onChange={(e) => setF({ ...f, other: e.target.value })} /></Field>
        <Field label="Reason for the other cut" wide><input value={f.other_note} maxLength={120} onChange={(e) => setF({ ...f, other_note: e.target.value })} placeholder="e.g. late, damage" /></Field>
        <Field label="Absent cut" wide hint={`Worked out from attendance: ${money(row.cut_auto)}`}>
          <label className="check"><input type="checkbox" checked={f.changeCut} onChange={(e) => setF({ ...f, changeCut: e.target.checked, cut: e.target.checked ? row.cut_auto : '' })} /> Change it for this month (e.g. 0 to waive it)</label>
          {f.changeCut && <input type="number" min="0" step="any" value={f.cut} onChange={(e) => setF({ ...f, cut: e.target.value })} style={{ marginTop: 6 }} />}
        </Field>
      </div>
    </Modal>
  );
}

/* ---------------- Advances ---------------- */
function Advances({ d, setData, onSlip }) {
  const [pay, setPay] = useState(false);
  const list = useMemo(() => d.rows.flatMap((r) => r.payments.filter((p) => p.kind === 'advance').map((p) => ({ ...p, name: r.name }))).sort((a, b) => String(b.date).localeCompare(String(a.date))), [d]);
  return (
    <>
      <div className="hr-tools"><span className="muted">Advances given against the salary of {d.month_name}. Each is taken off that month's salary.</span><span className="spacer" /><Btn kind="primary" onClick={() => setPay(true)}>Give advance</Btn></div>
      {!list.length ? <Empty title={`No advances for ${d.month_name}`} icon="inbox" /> : (
        <div className="card"><table className="hr-list"><thead><tr><th>Date</th><th>Staff</th><th>Slip</th><th>Note</th><th className="r">Amount</th><th /></tr></thead>
          <tbody>{list.map((p) => <tr key={p.id}><td>{fdate(p.date)}</td><td>{p.name}</td><td>{p.slip}</td><td className="muted">{p.note}</td><td className="r"><b>{money(p.amount, false)}</b></td>
            <td className="r"><Btn size="sm" onClick={async () => onSlip(await api('hr.slip', { id: p.id }))}>View / print</Btn></td></tr>)}</tbody>
          <tfoot><tr><td colSpan={4}>Total</td><td className="r"><b>{money(list.reduce((s, p) => s + p.amount, 0), false)}</b></td><td /></tr></tfoot></table></div>
      )}
      {pay && <PayForm d={d} pay={{ row: null, kind: 'advance' }} onClose={() => setPay(false)} onDone={(r) => { setPay(false); if (r.pending_approval) return; setData(r); if (r.slip) onSlip(r.slip); }} />}
    </>
  );
}

/* ---------------- Rules ---------------- */
function Setup({ d, setData }) {
  const [f, setF] = useState(() => ({ off: d.cfg.off, cut_absent: d.cfg.cut_absent, cut_half: d.cfg.cut_half, leave_paid: d.cfg.leave_paid,
    staff: Object.fromEntries(d.rows.map((r) => [r.id, { joined: r.joined || '', left: r.left || '' }])) }));
  const [busy, run] = useAction();
  const sw = (k, title, hint, disabled) => (
    <div className={`hr-setrow ${disabled ? 'dim' : ''}`}><div><b>{title}</b><small>{hint}</small></div>
      <button type="button" role="switch" aria-checked={f[k]} aria-label={title} disabled={disabled} className={`perm-sw ${f[k] ? 'on' : ''}`} onClick={() => setF({ ...f, [k]: !f[k] })}><span /></button></div>
  );
  const save = async () => { const r = await run(() => api('hr.setup', { month: d.month, ...f }), 'Salary setup saved'); if (r) setData(r); };
  return (
    <div className="hr-setup">
      <div className="card">
        <div className="card-head"><h2>Rules</h2></div>
        <div className="hr-setrow hr-weekly"><div><b>Weekly holiday</b><small>Not counted as a working day</small></div>
          <div className="hr-days">{WD.map((w, i) => <button type="button" key={w} className={f.off.includes(i) ? 'on' : ''} aria-pressed={f.off.includes(i)} title={WEEK[i]} onClick={() => setF({ ...f, off: f.off.includes(i) ? f.off.filter((x) => x !== i) : [...f.off, i].sort() })}>{w}</button>)}</div></div>
        {sw('cut_absent', 'Cut salary for absent days', 'Salary ÷ working days × absent days. Off: attendance is only a record.')}
        {sw('cut_half', 'Cut half a day for a half day', 'Works while the switch above is on.', !f.cut_absent)}
        {sw('leave_paid', 'Paid leave (L) is not cut', 'Off: leave is cut like an absent day.', !f.cut_absent)}
      </div>
      <div className="card">
        <div className="card-head"><h2>Staff</h2><span className="muted">The salary comes from <Link to="/expenses" className="link">Expenses → Monthly expenses</Link></span></div>
        <div className="hr-staff-scroll"><table className="hr-list"><thead><tr><th>Name</th><th className="r">Monthly salary</th><th>Joined</th><th>Left</th></tr></thead>
          <tbody>{d.rows.map((r) => (
            <tr key={r.id}><td><b>{r.name}</b><small className="muted">{ROLE[r.role] || r.role}</small></td>
              <td className="r">{r.line ? money(r.salary) : <Badge tone="warn">Not set</Badge>}</td>
              <td><DateInput value={f.staff[r.id]?.joined || ''} onChange={(e) => setF({ ...f, staff: { ...f.staff, [r.id]: { ...f.staff[r.id], joined: e.target.value } } })} /></td>
              <td><DateInput value={f.staff[r.id]?.left || ''} onChange={(e) => setF({ ...f, staff: { ...f.staff, [r.id]: { ...f.staff[r.id], left: e.target.value } } })} /></td></tr>))}</tbody></table></div>
        <p className="field-hint">Days before joining or after leaving are left out of the salary, not counted as absent. Leave empty when not needed.</p>
      </div>
      <div className="hr-setup-foot"><Btn kind="primary" busy={busy} onClick={save}>Save</Btn></div>
    </div>
  );
}
