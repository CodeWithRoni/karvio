import { useMemo, useState } from 'react';
import { useStore } from '../lib/store';
import { api } from '../lib/api';
import { money, today, monthStart, round2, fdate, periodOf } from '../lib/format';
import DataTable from '../components/DataTable';
import { useApi, PageHead, Btn, Field, useAction, Select, DateRange, ErrorBox, Badge, statusTone, Tabs, useConfirm, Modal } from '../components/ui';
import { ReverseDialog } from '../components/widgets';
import { useSearchParams } from 'react-router-dom';
import MonthlyExpenses from '../components/MonthlyExpenses';
import DateInput from '../components/DateInput';

const FULL_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** "2026-11" → "November 2026": the month an expense counts in for Profit (it can be paid later). */
const forMonthName = (ym) => (/^\d{4}-\d{2}$/.test(String(ym || '')) ? `${FULL_MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}` : '');
const catKey = (c) => String(c || '').trim().replace(/\s+/g, ' ').toLowerCase();
/** Salary-type categories get a staff member (same rule as the server). */
export const isSalaryCat = (c) => /salary|salaries|wage|বেতন/i.test(String(c || ''));

export function expenseCategories(settings) {
  try { return JSON.parse(settings.expense_categories); } catch { return ['Other']; }
}

export default function Expenses() {
  const { accounts, settings, can } = useStore();
  const cats = expenseCategories(settings);
  const cash = accounts.find((a) => a.type === 'cash') || accounts[0];
  const [f, setF] = useState({ date: today(), category: cats[0] || '', amount: '', account_id: cash?.id || '', note: '', staff_id: '' });
  const salary = isSalaryCat(f.category);
  // The monthly limit for this category (or this person's salary), from Monthly expenses.
  const lim = useApi('expense.limit', { category: f.category, staff_id: salary ? f.staff_id : '', date: f.date }, [], { skip: !f.category });
  const L = lim.data, over = L && L.limit !== null && Number(f.amount) > L.left + 0.004;
  const [range, setRange] = useState({ from: monthStart(), to: today() });
  const [catFilter, setCatFilter] = useState('');
  const list = useApi('expenses.list', range);
  const day = today();
  const todayList = useApi('expenses.list', { from: day, to: day });
  const balances = useApi('accounts.list', {}, [], { skip: !can('accounts') });
  const [busy, run] = useAction();
  const [rev, setRev] = useState(null);
  const [edit, setEdit] = useState(null);
  const [params] = useSearchParams();
  const [tab, setTab] = useState(params.get('tab') === 'monthly' ? 'monthly' : 'list');

  const save = async (e) => {
    e.preventDefault();
    if (over) return useStore.getState().toast(`Only ${money(L.left)} can be paid this month — the Monthly expenses limit is ${money(L.limit)}`, 'err');
    const ok = await run(() => api('expense.create', { ...f, staff_id: salary ? f.staff_id : '', amount: Number(f.amount) }), 'Expense recorded');
    if (!ok) return;
    setF({ ...f, amount: '', note: '' });
    changed(); lim.reload();
  };
  const all = list.data || [];
  const todayTotal = round2((todayList.data || []).filter((x) => x.date === day && x.status === 'active').reduce((a, x) => a + x.amount, 0));
  // The live balance of the account chosen in "Paid from" (Cash, a bank, bKash…), and what is left after this expense.
  const paidFrom = (balances.data || []).find((a) => a.id === f.account_id);
  const after = paidFrom && Number(f.amount) > 0 ? round2(paidFrom.balance - Number(f.amount)) : null;
  // Category totals for the chosen dates (active expenses only); old categories stay listed with their history.
  const byCategory = useMemo(() => {
    const m = {};
    all.filter((x) => x.status === 'active').forEach((x) => {
      const k = catKey(x.category), r = m[k] || (m[k] = { category: x.category, count: 0, amount: 0 });
      r.count++; r.amount = round2(r.amount + x.amount);
    });
    return Object.values(m).sort((a, b) => b.amount - a.amount || a.category.localeCompare(b.category));
  }, [all]);
  const rangeTotal = round2(byCategory.reduce((a, r) => a + r.amount, 0));
  const filterCats = [...cats, ...byCategory.map((r) => r.category).filter((c) => !cats.some((x) => catKey(x) === catKey(c)))];
  const rows = catFilter ? all.filter((x) => catKey(x.category) === catKey(catFilter)) : all;
  const open = (r) => {
    if (r.status !== 'active') return useStore.getState().toast('A cancelled expense cannot be edited', 'err');
    setEdit(r);
  };
  const changed = () => { list.reload(); todayList.reload(); balances.reload(); };

  return (
    <>
      <PageHead title="Expenses" sub="Shop running costs are paid from an account, so the cash balance stays accurate.">
        <Tabs tabs={[['list', 'Daily expenses'], ['monthly', 'Monthly expenses'], ['cats', 'Expense categories']]} value={tab} onChange={setTab} />
      </PageHead>
      {tab === 'cats' ? <ExpenseCategories cats={cats} /> : tab === 'monthly' ? <MonthlyExpenses cats={cats} onRecorded={changed} /> : <>
      <div className="split" style={{ marginBottom: 16 }}>
        <form className="card form" onSubmit={save}>
          <Field label="Date"><DateInput value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
          <Field label="Category"><select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>{cats.map((c) => <option key={c}>{c}</option>)}</select></Field>
          {salary && <Field label="Staff"><select value={f.staff_id} onChange={(e) => setF({ ...f, staff_id: e.target.value })} aria-label="Staff">
            <option value="">Not for one person</option>
            {(L?.staff || []).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select></Field>}
          <Field label="Amount"><input type="number" step="any" min="0" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} required className={over ? 'invalid' : ''} aria-invalid={over || undefined} /></Field>
          <Field label="Paid from"><Select value={f.account_id} onChange={(v) => setF({ ...f, account_id: v })} options={accounts} allowEmpty={false} /></Field>
          {L && L.limit !== null && (
            <div className={`wide exp-limit ${over ? 'over' : L.left <= 0.004 ? 'full' : ''}`} role={over ? 'alert' : 'status'}>
              {over
                ? <><b>⚠ More than the monthly limit</b><span>{salary && f.staff_id ? `${(L.staff || []).find((u) => u.id === f.staff_id)?.name || 'This staff member'}'s salary` : f.category} for this month is {money(L.limit)} in Monthly expenses. {money(L.spent)} is already paid, so only <b>{money(L.left)}</b> can be paid now.</span></>
                : <><b>{salary && f.staff_id ? `Salary of ${(L.staff || []).find((u) => u.id === f.staff_id)?.name || ''}` : f.category} — monthly limit {money(L.limit)}</b><span>Paid this month {money(L.spent)} · left {money(L.left)}{salary ? ' · can be paid in parts' : ''}</span>
                  <span className="exp-limit-bar"><i style={{ width: `${Math.min(100, L.limit > 0 ? (L.spent / L.limit) * 100 : 100)}%` }} /></span></>}
            </div>
          )}
          {salary && f.staff_id && L && L.limit === null && <div className="wide muted" style={{ fontSize: 12.5 }}>No monthly salary is set for this person in Monthly expenses, so there is no limit.</div>}
          <Field label="Note" wide><input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="e.g. Lunch for staff, DESCO bill" /></Field>
          <div className="wide row end"><Btn kind="primary" busy={busy} type="submit" disabled={over}>Add expense</Btn></div>
        </form>
        <div className="stats" style={{ gridTemplateColumns: '1fr' }}>
          <div className="stat"><span>Spent today</span><b>{todayList.loading || todayList.error ? '—' : money(todayTotal)}</b><ErrorBox error={todayList.error} onRetry={todayList.reload} /></div>
          {paidFrom && <div className="stat exp-paid-from"><span>{paidFrom.name} — live balance</span><b>{money(paidFrom.balance)}</b>
            {after !== null && <small className={after < 0 ? 'exp-after-neg' : ''}>{after < 0 ? `Not enough: ${money(-after)} short` : `After this expense: ${money(after)}`}</small>}</div>}
        </div>
      </div>
      <div className="filters">
        <DateRange {...range} onChange={setRange} />
        <select value={catFilter} onChange={(e) => setCatFilter(e.target.value)} aria-label="Filter by category">
          <option value="">All categories</option>
          {filterCats.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        {catFilter && <Btn size="sm" onClick={() => setCatFilter('')}>Show all</Btn>}
      </div>
      <ErrorBox error={list.error} onRetry={list.reload} />
      {!list.loading && byCategory.length > 0 && (
        <div className="card exp-summary">
          <div className="card-head"><h2>Spending by category</h2><span className="muted">{range.from ? fdate(range.from) : 'Start'} to {range.to ? fdate(range.to) : 'today'} · Total {money(rangeTotal)}</span></div>
          <ul className="exp-sum-list">
            {byCategory.map((r) => {
              const share = rangeTotal > 0 ? (r.amount / rangeTotal) * 100 : 0, on = catKey(catFilter) === catKey(r.category);
              return (
                <li key={r.category}>
                  <button type="button" className={`exp-sum-row${on ? ' on' : ''}`} onClick={() => setCatFilter(on ? '' : r.category)} title={on ? 'Show all categories' : `Show only ${r.category}`}>
                    <span className="exp-sum-name">{r.category}</span>
                    <span className="exp-sum-bar"><i style={{ width: `${Math.max(share, 1)}%` }} /></span>
                    <span className="exp-sum-share">{share.toFixed(1)}%</span>
                    <span className="exp-sum-count muted">{r.count} {r.count === 1 ? 'entry' : 'entries'}</span>
                    <b className="exp-sum-amt">{money(r.amount)}</b>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
      <DataTable title={catFilter ? `Expenses — ${catFilter}` : 'Expenses'} exportMeta={{ period: periodOf(range.from, range.to), filters: [catFilter ? `Category: ${catFilter}` : ''] }} loading={list.loading} rows={rows} rowClass={(r) => (r.status === 'cancelled' ? 'dim' : '')}
        onRowClick={open}
        totals={{ amount: rows.filter((x) => x.status === 'active').reduce((a, x) => a + x.amount, 0) }}
        columns={[
          { key: 'date', label: 'Date', type: 'date' }, { key: 'category', label: 'Category', value: (r) => (r.staff_name ? `${r.category} · ${r.staff_name}` : r.category) },
          { key: 'for_month', label: 'For month', value: (r) => forMonthName(r.for_month), render: (r) => r.for_month && <Badge tone={r.for_month < String(r.date).slice(0, 7) ? 'warn' : 'muted'}>{forMonthName(r.for_month)}</Badge> },
          { key: 'note', label: 'Note' },
          { key: 'account_name', label: 'Paid from' }, { key: 'amount', label: 'Amount', type: 'money' }, { key: 'user', label: 'By' },
          { key: 'status', label: 'Status', render: (r) => <Badge tone={statusTone(r.status)}>{r.status}</Badge> },
          ...(can('cancel') ? [{ key: 'x', label: '', noSort: true, noExport: true, render: (r) => r.status === 'active' && <span onClick={(e) => e.stopPropagation()}><Btn size="sm" kind="danger" onClick={() => setRev({ type: 'expense', id: r.id, label: 'expense' })}>Cancel</Btn></span> }] : [])
        ]} />
      {rows.some((r) => r.for_month && r.for_month !== String(r.date).slice(0, 7)) && <p className="muted" style={{ fontSize: 12.5, margin: '8px 4px 0' }}><b>Date</b> is the day the money left the account. <b>For month</b> is the month the cost belongs to: Profit counts it there. Orange = paid in a later month.</p>}
      </>}
      {edit && <ExpenseEdit expense={edit} cats={cats} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); changed(); }} />}
      <ReverseDialog open={!!rev} {...(rev || {})} onClose={() => setRev(null)} onDone={changed} />
    </>
  );
}

/** Edit popup: category and note change freely; amount, account or date move money, so they need an admin password. */
export function ExpenseEdit({ expense: e, cats, onClose, onSaved }) {
  const { accounts, user } = useStore();
  const [f, setF] = useState({ date: e.date, category: e.category, amount: String(e.amount), account_id: e.account_id, note: e.note || '' });
  const [password, setPassword] = useState('');
  const [busy, run] = useAction();
  const catOptions = cats.some((c) => catKey(c) === catKey(e.category)) ? cats : [e.category, ...cats];
  const accOptions = accounts.some((a) => a.id === e.account_id) ? accounts : [{ id: e.account_id, name: `${e.account_name || 'Account'} (inactive)` }, ...accounts];
  const amount = Number(f.amount);
  const moneyChanged = Math.abs(round2(amount) - e.amount) > 0.004 || f.account_id !== e.account_id || f.date !== e.date;
  const anyChange = moneyChanged || f.category !== e.category || f.note.trim() !== (e.note || '');
  const save = async () => {
    if (!(amount > 0)) return useStore.getState().toast('Amount must be greater than 0', 'err');
    if (moneyChanged && !password) return useStore.getState().toast('Enter the admin password to change the amount, account or date', 'err');
    try {
      await run(() => api('expense.update', { id: e.id, ...f, amount: round2(amount), note: f.note.trim(), ...(moneyChanged ? { password } : {}) }), 'Expense updated');
      onSaved();
    } catch { /* toast shown */ }
  };
  return (
    <Modal open onClose={onClose} title={`Edit expense — ${e.category}`}
      footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" busy={busy} disabled={!anyChange} onClick={save}>Save changes</Btn></>}>
      <div className="form">
        <Field label="Date"><DateInput value={f.date} max={today()} onChange={(ev) => setF({ ...f, date: ev.target.value })} /></Field>
        <Field label="Category"><select value={f.category} onChange={(ev) => setF({ ...f, category: ev.target.value })}>{catOptions.map((c) => <option key={c}>{c}</option>)}</select></Field>
        <Field label="Amount"><input type="number" step="any" min="0" value={f.amount} onChange={(ev) => setF({ ...f, amount: ev.target.value })} /></Field>
        <Field label="Paid from"><Select value={f.account_id} onChange={(v) => setF({ ...f, account_id: v })} options={accOptions} allowEmpty={false} /></Field>
        <Field label="Note" wide><input value={f.note} onChange={(ev) => setF({ ...f, note: ev.target.value })} placeholder="e.g. Lunch for staff, DESCO bill" /></Field>
        {moneyChanged && <Field label={user?.role === 'admin' ? 'Your password' : 'Admin password'} wide hint="Changing the amount, account or date changes the account balance, so it needs admin authorisation.">
          <input type="password" value={password} onChange={(ev) => setPassword(ev.target.value)} autoComplete="current-password" />
        </Field>}
        <p className="muted wide">Recorded by {e.user || '—'}. Every change is kept in the audit log.</p>
      </div>
    </Modal>
  );
}

function ExpenseCategories({ cats }) {
  const usage = useApi('expense.categories.usage', {});
  const used = c => !!usage.data?.[c.trim().replace(/\s+/g, ' ').toLowerCase()];
  const [name, setName] = useState('');
  const [edit, setEdit] = useState(null); // { from, value }
  const [busy, run] = useAction();
  const [confirmUI, ask] = useConfirm();
  const save = (list, msg) => run(async () => {
    const saved = await api('expense.categories', { categories: list });
    useStore.setState((st) => ({ settings: { ...st.settings, expense_categories: JSON.stringify(saved) } }));
  }, msg);
  const add = async (e) => {
    e.preventDefault();
    const v = name.trim(); if (!v) return;
    if (cats.some((c) => c.toLowerCase() === v.toLowerCase())) return useStore.getState().toast(`${v} already exists`, 'err');
    await save([...cats, v], 'Category added'); setName('');
  };
  const rename = async (e) => {
    e?.preventDefault();
    const v = edit.value.trim();
    if (!v || v === edit.from) return setEdit(null);
    if (cats.some((c) => c !== edit.from && c.toLowerCase() === v.toLowerCase())) return useStore.getState().toast(`${v} already exists`, 'err');
    await save(cats.map((c) => (c === edit.from ? v : c)), 'Category renamed'); setEdit(null);
  };
  const remove = async (c) => {
    if (cats.length <= 1) return useStore.getState().toast('Keep at least one category', 'err');
    if (!(await ask({ title: 'Delete category?', message: <>Delete <b>“{c}”</b>? Only unused categories can be deleted. Used categories stay with their expense history.</> }))) return;
    await save(cats.filter((x) => x !== c), `${c} deleted`);
  };
  return (
    <div className="card exp-cats">
      <ErrorBox error={usage.error} onRetry={usage.reload} />
      <form className="row" onSubmit={add} style={{ gap: 8 }}>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="New category, e.g. Shop rent" aria-label="New expense category" style={{ flex: 1 }} />
        <Btn kind="primary" type="submit" busy={busy} disabled={!name.trim()}>Add</Btn>
      </form>
      <ul className="exp-cat-list">
        {cats.map((c) => (
          <li key={c}>
            {edit?.from === c
              ? <form className="row" onSubmit={rename} style={{ gap: 6, flex: 1 }}><input value={edit.value} onChange={(e) => setEdit({ ...edit, value: e.target.value })} autoFocus aria-label={`New name for ${c}`} style={{ flex: 1 }} /><Btn size="sm" kind="primary" type="submit" busy={busy}>Save</Btn><Btn size="sm" onClick={() => setEdit(null)}>Cancel</Btn></form>
              : <><span>{c}{used(c) && <small className="muted"> · Used — retained for history</small>}</span><span className="spacer" /><Btn size="sm" disabled={usage.loading || !!usage.error || used(c)} onClick={() => setEdit({ from: c, value: c })}>Rename</Btn><Btn size="sm" kind="danger" disabled={usage.loading || !!usage.error || used(c)} title={used(c) ? 'This category has expense history and cannot be deleted' : 'Delete unused category'} onClick={() => remove(c)}>Delete</Btn></>}
          </li>
        ))}
      </ul>
      {confirmUI}
    </div>
  );
}
