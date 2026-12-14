import { useState } from 'react';
import { useStore } from '../lib/store';
import { api } from '../lib/api';
import { money, fdate, today } from '../lib/format';
import { useApi, Btn, Field, Badge, Modal, Select, Empty, ErrorBox, useAction, Info } from './ui';
import { TableSkeleton } from './Skeleton';
import DateInput from './DateInput';
import MonthPicker from './MonthPicker';
const isSalaryCat = (c) => /salary|salaries|wage|বেতন/i.test(String(c || ''));

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthName = (ym) => `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;
const blank = (cats, accounts) => ({ name: '', category: cats[0] || '', amount: '', account_id: (accounts.find((a) => a.type === 'cash') || accounts[0])?.id || '', day: 10, pays_for: 'this', active: true });
const firstOf = (ymd) => `${ymd.slice(0, 7)}-01`;

/** Expenses → Monthly expenses: rent, salary, internet… set once. Each line pays for this month or for last month
 *  (November's rent paid 1–10 December); every unpaid month is listed and one Pay can cover several of them. */
export default function MonthlyExpenses({ cats, onRecorded }) {
  const accounts = useStore((s) => s.accounts);
  const q = useApi('expense.recurring', {});
  const [edit, setEdit] = useState(null); // list being edited
  const [pay, setPay] = useState(null);   // line being paid
  const d = q.data;
  if (!d && q.loading) return <div className="card"><TableSkeleton rows={4} cols={5} label="Loading monthly expenses" /></div>;
  if (!d) return <ErrorBox error={q.error} onRetry={q.reload} />;
  const acc = Object.fromEntries(accounts.map((a) => [a.id, a.name]));
  return (
    <div className="card">
      <div className="card-head"><h2>Monthly expenses {d.due > 0 && <Badge tone={d.late ? 'bad' : 'warn'}>{d.due} to pay</Badge>}</h2><Btn onClick={() => setEdit(d.templates.map((t) => ({ ...t })))}>{d.templates.length ? 'Edit list' : 'Set up'}</Btn></div>
      {d.templates.length ? (
        <div className="mx-list">
          {d.templates.map((t) => {
            const open = t.open || [], off = t.active === false, last = t.pays_for === 'last';
            return (
              <div className={`mx-row ${open.length ? 'due' : ''} ${off ? 'off' : ''}`} key={t.id} data-line={t.name}>
                <div><b>{t.name}</b><small>{t.category}{t.staff_name ? ` · ${t.staff_name}` : ''} · from {acc[t.account_id] || '—'} · <b>pays for {last ? 'last month' : 'this month'}</b> · by day {t.day} · {money(t.amount, false)} a month{t.start ? <> · <b>starts {monthName(t.start)}</b></> : ''}</small></div>
                <b className="num">{money(t.amount)}</b>
                <div className="mx-state">
                  {off && <Badge tone="muted">Paused</Badge>}
                  {!off && !!open.length && <Btn size="sm" kind="primary" onClick={() => setPay(t)}>{open.length > 1 ? `Pay ${open.length} months` : 'Pay'}</Btn>}
                </div>
                {!off && open.map((o) => (
                  <div className="mx-missed" key={o.month}>
                    <Badge tone={o.late ? 'bad' : 'warn'}>{monthName(o.month)}</Badge>
                    <span className="muted">{o.late ? `late — was to be paid by ${fdate(o.pay_by)}` : `not paid yet — pay by ${fdate(o.pay_by)}`}{o.advance ? ` · ${money(o.advance, false)} advance already given, ${money(o.amount, false)} left` : ''}</span>
                  </div>
                ))}
                {!off && t.last_paid && !open.some((o) => o.month > t.last_paid.month) && (
                  <div className="mx-missed"><Badge tone="ok">{monthName(t.last_paid.month)}</Badge><span className="muted">paid {fdate(t.last_paid.date)} · {money(t.last_paid.amount, false)}</span></div>
                )}
                {!off && t.next && (
                  <div className="mx-missed"><Badge tone="muted">{monthName(t.next.month)}</Badge><span className="muted">{t.next.first ? 'first month — ' : ''}pay between {fdate(firstOf(t.next.pay_by))} and {fdate(t.next.pay_by)}</span></div>
                )}
              </div>
            );
          })}
        </div>
      ) : <Empty compact icon="receipt" title="No monthly expenses yet">Add rent, salaries, internet or any bill you pay every month. Choose whether you pay it for this month or for last month, and pay one or several months at once.</Empty>}
      {!!d.templates.length && <p className="muted" style={{ fontSize: 12.5, margin: '10px 0 0' }}>Each month is paid once and counts in Profit in the month it is for. Pay can cover several unpaid months together.</p>}
      {edit && <EditList list={edit} cats={cats} accounts={accounts} staff={d.staff || []} onClose={() => setEdit(null)} onSaved={(r) => { q.setData(r); setEdit(null); }} />}
      {pay && <PayMonths t={pay} accounts={accounts} onClose={() => setPay(null)} onSaved={(r) => { q.setData(r.list); setPay(null); onRecorded?.(); }} />}
    </div>
  );
}

function EditList({ list, cats, accounts, staff, onClose, onSaved }) {
  const [rows, setRows] = useState(list.length ? list : [blank(cats, accounts)]);
  const [busy, run] = useAction();
  const set = (i, k, v) => setRows(rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  const save = async () => onSaved(await run(() => api('expense.recurring.save', { templates: rows.map((r) => ({ ...r, amount: Number(r.amount), day: Number(r.day) })) }), 'Monthly expenses saved'));
  return (
    <Modal open size="xl" title="Monthly expenses" onClose={onClose}
      footer={<><Btn onClick={() => setRows([...rows, blank(cats, accounts)])}>Add another</Btn><span className="spacer" /><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" busy={busy} onClick={save}>Save list</Btn></>}>
      <div className="mxg" role="table" aria-label="Monthly expenses">
        <div className="mxg-head" role="row">
          {['Name', 'Category', 'Staff', 'Amount', 'Paid from', 'Starts from', 'Pays for', 'Pay by day', 'Active', ''].map((h, i) => <div key={i} role="columnheader" className={i === 3 || i === 7 ? 'r' : i === 8 ? 'c' : ''}>{h}</div>)}
        </div>
        {rows.map((r, i) => {
          const sal = isSalaryCat(r.category);
          return (
            <div className="mxg-row mx-edit-row" role="row" key={r.id || i}>
              <label className="mxg-cell" data-label="Name"><input value={r.name} maxLength={60} onChange={(e) => set(i, 'name', e.target.value)} placeholder="e.g. Shop rent" aria-label="Name" /></label>
              <label className="mxg-cell" data-label="Category"><select value={r.category} onChange={(e) => set(i, 'category', e.target.value)} aria-label="Category">{cats.map((c) => <option key={c}>{c}</option>)}</select></label>
              <div className="mxg-cell" data-label="Staff">{sal ? <select value={r.staff_id || ''} onChange={(e) => set(i, 'staff_id', e.target.value)} aria-label="Staff">
                <option value="">Not for one person</option>{staff.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
              </select> : <span className="mxg-none" title="Only for a salary line">—</span>}</div>
              <label className="mxg-cell" data-label="Amount"><input className="num" type="number" min="0" step="any" value={r.amount} onChange={(e) => set(i, 'amount', e.target.value)} aria-label="Amount" /></label>
              <div className="mxg-cell" data-label="Paid from"><Select value={r.account_id} onChange={(v) => set(i, 'account_id', v)} options={accounts} allowEmpty={false} aria-label="Paid from" /></div>
              <div className="mxg-cell" data-label="Starts from"><MonthPicker value={r.start || ''} onChange={(v) => set(i, 'start', v)} placeholder="When turned on" label="Starts from" clearLabel="Clear (when turned on)" /></div>
              <label className="mxg-cell" data-label="Pays for"><select value={r.pays_for === 'last' ? 'last' : 'this'} onChange={(e) => set(i, 'pays_for', e.target.value)} aria-label="Pays for">
                <option value="this">This month</option><option value="last">Last month</option>
              </select></label>
              <label className="mxg-cell" data-label="Pay by day"><input className="num" type="number" min="1" max="28" value={r.day} onChange={(e) => set(i, 'day', e.target.value)} aria-label="Pay by day" /></label>
              <label className="mxg-cell mxg-active" data-label="Active"><input type="checkbox" checked={r.active !== false} onChange={(e) => set(i, 'active', e.target.checked)} aria-label="Active" /></label>
              <div className="mxg-cell mxg-del-cell"><button type="button" className="mxg-del" onClick={() => setRows(rows.filter((_, j) => j !== i))} aria-label={`Remove ${r.name || 'row'}`} title="Remove">×</button></div>
            </div>
          );
        })}
      </div>
      <div className="mxg-help">
        <div><b>Starts from</b>The first month this cost is for, e.g. the month the shop opened. Nothing before it is ever due. Empty = from the month the line is turned on.</div>
        <div><b>Pays for</b>Last month: salary or rent for November paid 1–10 December. This month: a bill paid in the month it is for. Pay by day 1–28.</div>
        <div><b>Amount</b>Also the most that can be spent in a month. A salary line limits that person's salary and advances; any other line limits its category.<Info>Pausing (Active off) keeps the line but stops it coming due.</Info></div>
      </div>
    </Modal>
  );
}

function PayMonths({ t, accounts, onClose, onSaved }) {
  const [rows, setRows] = useState(() => t.open.map((o) => ({ month: o.month, on: true, amount: String(o.amount), advance: o.advance || 0 })));
  const [f, setF] = useState({ date: today(), account_id: t.account_id, note: '' });
  const [busy, run] = useAction();
  const picked = rows.filter((r) => r.on), total = picked.reduce((s, r) => s + (Number(r.amount) || 0), 0);
  const newest = picked.length ? picked[picked.length - 1].month : '';
  const salary = !!t.staff_id && isSalaryCat(t.category);
  const set = (i, k, v) => setRows(rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  const save = async () => onSaved(await run(() => api('expense.recurring.record', { id: t.id, months: picked.map((r) => ({ month: r.month, amount: Number(r.amount) })), date: f.date, account_id: f.account_id, note: f.note }),
    `${t.name} paid for ${picked.map((r) => monthName(r.month)).join(' and ')}`));
  return (
    <Modal open size="sm" title={`Pay ${t.name}`} onClose={onClose}
      footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" busy={busy} disabled={!picked.length || picked.some((r) => !(Number(r.amount) > 0))} onClick={save}>{picked.length > 1 ? `Record ${picked.length} months` : 'Record payment'}</Btn></>}>
      <div className="form">
        <div className="mx-pay-months" style={{ gridColumn: '1 / -1' }}>
          <div className="mx-pay-label">Months paid now</div>
          {rows.map((r, i) => (
            <label className={`mx-pay-month ${r.on ? '' : 'off'}`} key={r.month}>
              <input type="checkbox" checked={r.on} onChange={(e) => set(i, 'on', e.target.checked)} aria-label={`Pay ${monthName(r.month)}`} />
              <span><b>{monthName(r.month)}</b>{!!r.advance && <small className="muted">{money(r.advance, false)} advance already given</small>}</span>
              <input type="number" min="0" step="any" value={r.amount} disabled={!r.on} onChange={(e) => set(i, 'amount', e.target.value)} aria-label={`Amount for ${monthName(r.month)}`} />
            </label>
          ))}
          <div className="muted" style={{ fontSize: 12.5 }}>{rows.length > 1 ? 'Untick a month to leave it for later. ' : ''}{salary ? 'Paid as salary through Staff & Salary, after advances and cuts of that month.' : "Change an amount if that month's bill was different."}</div>
        </div>
        <Field label="Date paid" hint={newest ? `${monthName(newest)} or later: the day the money was paid.` : undefined}><DateInput value={f.date} min={newest ? `${newest}-01` : undefined} max={today()} required onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
        <Field label="Paid from"><Select value={f.account_id} onChange={(v) => setF({ ...f, account_id: v })} options={accounts} allowEmpty={false} /></Field>
        <Field label="Note" wide><input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="Optional" /></Field>
        <div className="mx-pay-total" style={{ gridColumn: '1 / -1' }}><span className="muted">Total</span><b>{money(total)}</b></div>
      </div>
    </Modal>
  );
}
