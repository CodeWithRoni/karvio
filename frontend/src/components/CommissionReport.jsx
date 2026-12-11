import ReportSelect from './ReportSelect';
// Reports hub → Staff commission: one month, every seller's commission, target and bonus.
// Admin sets the rules here (Commission settings): % on sales or on profit, % per product group, monthly targets, bonus.
import { useEffect, useState } from 'react';
import { useStore } from '../lib/store';
import { api } from '../lib/api';
import { money } from '../lib/format';
import DataTable from './DataTable';
import { useApi, Field, ErrorBox, Empty, Btn, Modal, useAction, Info } from './ui';

const thisMonth = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
const shift = (m, n) => { const [y, mo] = m.split('-').map(Number); const d = new Date(y, mo - 1 + n, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };

export function CommissionReport({ picker }) {
  const admin = useStore((s) => s.user?.role === 'admin');
  const [month, setMonth] = useState(thisMonth);
  const [edit, setEdit] = useState(false);
  const rep = useApi('reports', { type: 'commission', month });
  const r = rep.data, c = r?.commission;
  const tot = r?.totals || {};
  return (
    <>
      <div className="filters pr-filters cm-filters">
        {picker}
        <Field label="Month">
          <div className="row cm-month">
            <Btn onClick={() => setMonth(shift(month, -1))} aria-label="Previous month">‹</Btn>
            <input type="month" value={month} max={thisMonth()} onChange={(e) => e.target.value && setMonth(e.target.value)} aria-label="Month" />
            <Btn onClick={() => setMonth(shift(month, 1))} disabled={month >= thisMonth()} aria-label="Next month">›</Btn>
          </div>
        </Field>
        {admin && <Field label="Rules"><Btn onClick={() => setEdit(true)}>Commission settings</Btn></Field>}
      </div>
      <ErrorBox error={rep.error} onRetry={rep.reload} />
      {c && !c.set && <div className="note">No commission rate is set yet.{admin ? ' Open Commission settings to set a % for your staff.' : ' Ask the admin to set it.'}</div>}
      {r && <div className="om-kpis pr-kpis">
        <div className="card"><span>Commission</span><b>{money(tot.commission || 0)}</b><small>{c?.basis === 'profit' ? 'on profit' : 'on sales'} · default {c?.rate || 0}%{c?.groups ? ` · ${c.groups} group rate${c.groups === 1 ? '' : 's'}` : ''}</small></div>
        <div className="card"><span>Target bonus</span><b>{money(tot.bonus || 0)}</b><small>{c?.bonus ? `${money(c.bonus)} each when the target is met` : 'no bonus set'}</small></div>
        <div className="card"><span>Total payable</span><b className="ok">{money(tot.payable || 0)}</b><small>net sales {money(tot.net || 0)}</small></div>
      </div>}
      {r && <h2 className="pr-title">{r.title}</h2>}
      <DataTable title={r?.title || 'Staff commission'} loading={rep.loading} rows={r?.rows || []} totals={r?.totals}
        columns={(r?.columns || []).map((col) => col.key === 'achieved' ? { ...col, render: (row) => row.target > 0
          ? <span className={`cm-bar ${row.achieved >= 100 ? 'done' : ''}`} title={`${row.achieved}% of ${money(row.target)}`}><span className="cm-track"><i style={{ width: `${Math.min(row.achieved, 100)}%` }} /></span><b>{row.achieved}%</b></span>
          : <span className="muted">no target</span> } : col.key === 'staff' ? { ...col, render: (row) => <b>{row.staff}</b> } : col)}
        empty={<Empty title="No sales in this month">Choose another month.</Empty>} />
      <p className="muted">Commission on each line, after the invoice discount.<Info>A return takes the commission back from the seller of the invoice, in the month of the return. Delivery charges earn no commission.</Info></p>
      {edit && <CommissionSettings onClose={() => setEdit(false)} onSaved={() => { setEdit(false); rep.reload(); }} />}
    </>
  );
}

function CommissionSettings({ onClose, onSaved }) {
  const categories = useStore((s) => s.categories);
  const groups = categories.filter((x) => !x.parent_id).sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const [f, setF] = useState(null);
  const [users, setUsers] = useState([]);
  const [err, setErr] = useState('');
  const [busy, run] = useAction();
  useEffect(() => {
    let live = true;
    api('commission.get').then((d) => {
      if (!live) return;
      const r = d.rules || {};
      setUsers(d.users || []);
      setF({ basis: r.basis || 'sales', rate: r.rate ? String(r.rate) : '', bonus: r.bonus ? String(r.bonus) : '',
        groups: Object.fromEntries(Object.entries(r.groups || {}).map(([k, v]) => [k, String(v)])),
        targets: Object.fromEntries(Object.entries(r.targets || {}).map(([k, v]) => [k, String(v)])) });
    }).catch((e) => live && setErr(e.message || String(e)));
    return () => { live = false; };
  }, []);
  const save = async () => {
    const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => String(v).trim() !== ''));
    const res = await run(() => api('commission.save', { rules: { ...f, groups: clean(f.groups), targets: clean(f.targets) } }), 'Commission settings saved');
    if (res) onSaved();
  };
  return (
    <Modal open title="Commission settings" onClose={onClose} size="lg"
      footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" busy={busy} disabled={!f} onClick={save}>Save</Btn></>}>
      {err && <div className="note" style={{ borderColor: 'var(--bad)' }}>{err}</div>}
      {!f && !err && <p className="muted">Loading…</p>}
      {f && <div className="cm-set">
        <div className="form">
          <Field label="Commission on">
            <ReportSelect value={f.basis} onChange={(e) => setF({ ...f, basis: e.target.value })}>
              <option value="sales">Sales value (after discount)</option>
              <option value="profit">Profit (sales − cost)</option>
            </ReportSelect>
          </Field>
          <Field label="Default commission (%)" hint="For every product group without its own %"><input type="number" min="0" max="100" step="0.01" value={f.rate} onChange={(e) => setF({ ...f, rate: e.target.value })} placeholder="e.g. 1" /></Field>
          <Field label="Bonus when the monthly target is met" hint="An amount, added once"><input type="number" min="0" value={f.bonus} onChange={(e) => setF({ ...f, bonus: e.target.value })} placeholder="e.g. 500" /></Field>
        </div>
        <div className="cm-cols">
          <section>
            <b>% by product group</b>
            <small className="muted">Leave empty to use the default %.</small>
            <div className="cm-list">
              {groups.length === 0 && <span className="muted">No product groups yet.</span>}
              {groups.map((g) => <label key={g.id}><span>{g.name}</span><input type="number" min="0" max="100" step="0.01" value={f.groups[g.id] ?? ''} placeholder={f.rate || '0'} aria-label={`${g.name} commission %`} onChange={(e) => setF({ ...f, groups: { ...f.groups, [g.id]: e.target.value } })} /><em>%</em></label>)}
            </div>
          </section>
          <section>
            <b>Monthly sales target</b>
            <small className="muted">Net sales for the month (after returns). Empty = no target.</small>
            <div className="cm-list">
              {users.map((u) => <label key={u.id}><span>{u.name} <small className="muted">{u.role}</small></span><input type="number" min="0" value={f.targets[u.id] ?? ''} placeholder="—" aria-label={`${u.name} monthly target`} onChange={(e) => setF({ ...f, targets: { ...f.targets, [u.id]: e.target.value } })} /></label>)}
            </div>
          </section>
        </div>
      </div>}
    </Modal>
  );
}
