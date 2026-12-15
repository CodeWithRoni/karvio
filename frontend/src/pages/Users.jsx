import { useEffect, useState } from 'react';
import { useStore } from '../lib/store';
import { api } from '../lib/api';
import { cap1 } from '../lib/format';
import DataTable from '../components/DataTable';
import { useApi, PageHead, Modal, Btn, Field, useAction, Badge, ErrorBox, Tabs } from '../components/ui';
import Sessions from '../components/Sessions';

const ROLE = { admin: 'Admin', manager: 'Manager', sales: 'Sales staff', technician: 'Technician' };

export default function Users() {
  const list = useApi('users.list', {});
  const lim = useApi('users.limit', {}); // the most active users the plan allows (set by Karvio); null = no limit
  const full = !!lim.data?.limit && lim.data.active >= lim.data.limit;
  const reloadAll = () => { list.reload(); lim.reload(); };
  const [tab, setTab] = useState('users');
  const [edit, setEdit] = useState(null);
  const [del, setDel] = useState(null); // { user, info } while deleting
  const [checking, check] = useAction();
  const [checkingId, setCheckingId] = useState('');
  const me = useStore((s) => s.user);
  const isAdmin = me?.role === 'admin';
  const askDelete = async (u) => { setCheckingId(u.id); const info = await check(() => api('user.activity', { id: u.id })); setCheckingId(''); if (info) setDel({ user: u, info }); };
  const branches = useStore((s) => s.branches);
  const bName = (id) => (branches?.list || []).find((b) => b.id === id)?.name || '';
  return (
    <>
      <PageHead title="Users & roles" sub="Admins can do everything. Choose exactly what managers, sales staff and technicians can see and do.">
        <Tabs tabs={[['users', 'Users'], ...(isAdmin ? [['roles', 'Role permissions']] : []), ['devices', 'Devices & logins']]} value={tab} onChange={setTab} />
        {tab === 'users' && <Btn kind="primary" disabled={full} title={full ? 'User limit reached' : undefined} onClick={() => setEdit({ name: '', username: '', password: '', role: 'sales', active: true, branch_id: '' })}>Add user</Btn>}
      </PageHead>
      {tab === 'devices' ? <Sessions /> : tab === 'users' ? (
        <>
          <ErrorBox error={list.error} onRetry={list.reload} />
          {!!lim.data?.limit && <div className={`user-limit ${full ? 'full' : ''}`} role="status">
            <div><b>{lim.data.active} of {lim.data.limit} users</b> — your plan allows {lim.data.limit} active user{lim.data.limit === 1 ? '' : 's'}, the Administrator included.
              <div className="muted">{full ? 'To add someone, disable a user who no longer works here, or contact Karvio to allow more users.' : `${lim.data.limit - lim.data.active} more can be added. Disabled users do not count.`}</div></div>
            <div className="user-limit-bar" aria-hidden="true"><i style={{ width: `${Math.min(100, Math.round((lim.data.active / lim.data.limit) * 100))}%` }} /></div>
          </div>}
          <DataTable title="Users" loading={list.loading} rows={list.data || []} onRowClick={(u) => setEdit({ ...u, password: '' })} exportable={false}
            columns={[
              { key: 'name', label: 'Name', value: (r) => cap1(r.name) }, { key: 'username', label: 'Username', value: (r) => cap1(r.username) },
              { key: 'role', label: 'Role', value: (r) => ROLE[r.role] || r.role },
              { key: 'phone', label: 'Phone' },
              ...(branches?.on ? [{ key: 'branch_id', label: 'Branch', value: (r) => bName(r.branch_id) || 'Any branch' }] : []),
              { key: 'approvals', label: 'Needs approval', value: (r) => (r.role === 'admin' || !(r.approvals || []).length ? '—' : APPROVAL_KINDS.filter(([k]) => r.approvals.includes(k)).map(([, l]) => l.replace(/ \(.*\)/, '')).join(', ')) },
              { key: 'perms', label: 'Permissions', value: (r) => (r.role === 'admin' ? 'Everything' : r.perms_custom ? `Own (${(r.perms || []).length})` : `${ROLE[r.role] || r.role} role`), render: (r) => r.role === 'admin' ? <span className="muted">Everything</span> : r.perms_custom ? <Badge tone="violet">Own · {(r.perms || []).length}</Badge> : <span className="muted">{ROLE[r.role]} role</span> },
              { key: 'access', label: 'Working hours', value: (r) => (r.role !== 'admin' && r.access_limit ? hoursText(r) : 'Any time') },
              { key: 'active', label: 'Status', render: (r) => <Badge tone={r.active ? 'ok' : 'muted'}>{r.active ? 'Active' : 'Disabled'}</Badge> },
              ...(isAdmin ? [{ key: 'x', label: '', noSort: true, noExport: true, render: (r) => (String(r.username).toLowerCase() === 'admin'
                ? <span className="muted user-del-note">Owner — never deleted</span>
                : r.id === me?.id ? null
                : <span onClick={(e) => e.stopPropagation()}><Btn size="sm" kind="danger" busy={checking && checkingId === r.id} onClick={() => askDelete(r)} aria-label={`Delete ${r.name}`}>Delete</Btn></span>) }] : [])
            ]} />
          {isAdmin && <p className="muted" style={{ fontSize: 12.5, margin: '8px 4px 0' }}>A user can be deleted only if they never did anything in Karvio (no sale, purchase, payment, expense, attendance or any other record). Signing in does not count. Anyone else stays, so the records keep the person they belong to: turn off “Can sign in” instead.</p>}
        </>
      ) : <RolePerms />}
      {edit && <UserForm initial={edit} onClose={() => setEdit(null)} onDone={reloadAll} />}
      {del && <DeleteUser {...del} onClose={() => setDel(null)} onEdit={() => { setEdit({ ...del.user, password: '' }); setDel(null); }} onDone={(rows) => { list.setData(rows); lim.reload(); setDel(null); }} />}
    </>
  );
}

// Bangladesh week order, Saturday first
const DAYS = [['sat', 'Sat'], ['sun', 'Sun'], ['mon', 'Mon'], ['tue', 'Tue'], ['wed', 'Wed'], ['thu', 'Thu'], ['fri', 'Fri']];
const t12 = (hm) => {
  const m = /^(\d{1,2}):(\d{2})/.exec(hm || ''); if (!m) return hm || '';
  const h = Number(m[1]); return `${h % 12 || 12}:${m[2]} ${h < 12 ? 'AM' : 'PM'}`;
};
const dayList = (d) => String(d || '').split(',').filter(Boolean);
export function hoursText(u) {
  const days = dayList(u.access_days);
  const names = DAYS.filter(([k]) => days.includes(k)).map(([, l]) => l);
  return `${t12(u.access_from)} – ${t12(u.access_to)}${names.length === 7 || !names.length ? ', every day' : `, ${names.join(', ')}`}`;
}

function WorkingHours({ f, setF }) {
  const days = dayList(f.access_days);
  const toggleDay = (k) => setF({ ...f, access_days: (days.includes(k) ? days.filter((x) => x !== k) : [...days, k]).join(',') });
  const overnight = f.access_from && f.access_to && f.access_from > f.access_to;
  return (
    <div className="wide wh-box">
      <label className="check"><input type="checkbox" checked={!!f.access_limit}
        onChange={(e) => setF({ ...f, access_limit: e.target.checked, access_from: f.access_from || '10:00', access_to: f.access_to || '20:00', access_days: f.access_days || DAYS.map(([k]) => k).join(',') })} />
        <b>Limit working hours</b></label>
      <p className="muted" style={{ margin: '2px 0 0', fontSize: 12.5 }}>Outside these hours this person cannot sign in — even with the right password — and is signed out if already in.</p>
      {f.access_limit && (
        <>
          <div className="wh-times">
            <Field label="From"><input type="time" value={f.access_from} onChange={(e) => setF({ ...f, access_from: e.target.value })} /></Field>
            <Field label="To"><input type="time" value={f.access_to} onChange={(e) => setF({ ...f, access_to: e.target.value })} /></Field>
          </div>
          <div className="wh-days" role="group" aria-label="Working days">
            {DAYS.map(([k, l]) => <button type="button" key={k} className={`wh-day ${days.includes(k) ? 'on' : ''}`} aria-pressed={days.includes(k)} onClick={() => toggleDay(k)}>{l}</button>)}
          </div>
          <div className="wh-sum">{days.length ? <>Can use Karvio: <b>{hoursText(f)}</b>{overnight ? ' (ends after midnight)' : ''}</> : <span style={{ color: 'var(--bad)' }}>Choose at least one working day</span>}</div>
          {f.access_from && f.access_from === f.access_to && <div className="wh-sum" style={{ color: 'var(--bad)' }}>Start and end time cannot be the same</div>}
        </>
      )}
    </div>
  );
}

/** Approvals (admins only): which of this person's work waits for an admin before it is saved. */
const APPROVAL_KINDS = [['purchase', 'Purchase'], ['payment', 'Supplier payment'], ['collection', 'Collection'], ['expense', 'Expenses'], ['transfer', 'Branch transfer']];
function ApprovalPicker({ value, onChange }) {
  const has = (k) => value.includes(k);
  return (
    <fieldset className="wide apr-pick">
      <legend>Needs admin approval</legend>
      <p className="muted">Ticked work is checked and sent to Approval; nothing is saved until an admin approves it. Leave all unticked to save straight away.</p>
      <div className="apr-pick-grid">
        {APPROVAL_KINDS.map(([k, l]) => <label key={k} className="check"><input type="checkbox" checked={has(k)} onChange={(e) => onChange(e.target.checked ? [...value, k] : value.filter((x) => x !== k))} /> {l}</label>)}
      </div>
    </fieldset>
  );
}

/* ---------- Add / Edit user: who they are, and exactly what they may see and do ---------- */
// Switches grouped like the menu (Admin sits after Stock so the two columns end level). A role fills them; then any switch can change for this person only.
const PERM_GROUPS = [
  { title: 'Sales', icon: '🧾', items: [
    ['pos', 'Point of Sale', 'Make sales and invoices; online orders, quotation, courier'],
    ['pos.cost', 'POS — Show product cost', 'Show purchase cost on the POS screen'],
    ['pos.invoice_search', 'POS — Search invoices', 'Find and view invoices from the POS screen'],
    ['sales.all', 'See other staff’s sales'],
    ['sales.return', 'Sales return & exchange'],
    ['buy_back', 'Buy back', 'Buy used phones and serial items from customers'],
    ['customers.view', 'Customers — see the list', 'Name, phone, address'],
    ['collect', 'Collect due payments', 'Take money from a customer', 'collect'],
    ['customers', 'Customer dues, ledger & refunds', 'The Collection page'],
    ['cancel', 'Cancel / reverse', 'Always asks the admin password']] },
  { title: 'Stock & products', icon: '📦', items: [
    ['products.view', 'See products', 'Name, price, warranty', 'stock'],
    ['products', 'Create / edit products', 'Product setup, price manager, stock count'],
    ['barcodes', 'Barcode labels'],
    ['cost', 'See cost price & profit']] },
  { title: 'Admin', icon: '⚙️', items: [
    ['users', 'Users & roles', 'Staff accounts (only an admin sets permissions)'],
    ['staff_salary', 'Staff & salary', 'Attendance, advances and the salary sheet'],
    ['settings', 'Settings']] },
  { title: 'Service & warranty', icon: '🛠', items: [
    ['repairs', 'Repairs', 'Job cards, parts, delivery', 'repairs.all'],
    ['service', 'Service (CC Camera)', 'Field jobs', 'service.all'],
    ['warranty', 'Warranty claims', 'Receive & track']] },
  { title: 'Purchase & suppliers', icon: '🚚', items: [
    ['purchase', 'Purchases, returns & orders'],
    ['suppliers', 'Suppliers & payments']] },
  { title: 'Money & reports', icon: '💰', items: [
    ['accounts', 'Cash, bank & MFS', 'Day book, account balances'],
    ['expenses', 'Expenses'],
    ['reports', 'Reports hub & profit']] },
  { title: 'Dashboard', icon: '📊', items: [
    ['dash.money', 'Sales amounts (Tk)', 'Sales cards, chart, history, reminders'],
    ['dash.top', 'Top selling products'],
    ['dash.lowstock', 'Low stock list']] }
];
// Options inside a switch; they are permissions too, shown only while their switch is on.
const SUB = { stock: 'stock.qty', 'repairs.all': 'repairs.all', 'service.all': 'service.all' };
const SUB_KEYS = Object.values(SUB);
const same = (a, b) => a.length === b.length && a.every((x) => b.includes(x));

function Switch({ on, onChange, label, disabled }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} className={`perm-sw ${on ? 'on' : ''}`} onClick={() => onChange(!on)}><span /></button>;
}

function PermBuilder({ role, perms, setPerms, roleDefault, approvals, setApprovals, q }) {
  const labels = useStore((s) => s.permLabels) || {};
  const has = (k) => perms.includes(k);
  const add = (k) => setPerms([...new Set([...perms, k])]);
  const known = new Set(PERM_GROUPS.flatMap((g) => g.items.map((i) => i[0])).concat(SUB_KEYS));
  const others = Object.keys(labels).filter((k) => !known.has(k));
  const groups = others.length ? [...PERM_GROUPS, { title: 'Other', icon: '•', items: others.map((k) => [k, labels[k]]) }] : PERM_GROUPS;
  const words = q.trim().toLowerCase();
  const hit = (i) => !words || `${i[1]} ${i[2] || ''} ${i[0]}`.toLowerCase().includes(words);
  if (role === 'admin') return <div className="perm-admin"><b>Admins can see and do everything.</b><span className="muted">Choose Manager, Sales or Technician to pick permissions for this person.</span></div>;
  return (
    <div className="perm-grid">
      {groups.map((g) => {
        const items = g.items.filter(hit);
        if (!items.length) return null;
        const n = g.items.filter((i) => has(i[0])).length;
        return (
          <section key={g.title} className="perm-grp">
            <header><span aria-hidden="true">{g.icon}</span><b>{g.title}</b><em>{n} of {g.items.length} on</em>
              <button type="button" className="link" onClick={() => setPerms([...new Set([...perms, ...g.items.map((i) => i[0])])])}>All</button>
              <button type="button" className="link" onClick={() => setPerms(perms.filter((x) => !g.items.some((i) => i[0] === x || SUB[i[3]] === x)))}>None</button></header>
            {items.map(([k, label, hint, sub]) => {
              const on = has(k), def = roleDefault.includes(k);
              return (
                <div key={k} className={`perm-row ${on ? '' : 'off'}`}>
                  <div>
                    <b>{label}{on !== def && <i className="perm-chg" title={`Changed from the ${ROLE[role]} role`}>changed</i>}</b>
                    {hint && <small>{hint}</small>}
                    {on && sub === 'stock' && <div className="perm-seg" role="radiogroup" aria-label="Stock">
                      <button type="button" className={has('stock.qty') ? 'on' : ''} onClick={() => add('stock.qty')}>Show quantity</button>
                      <button type="button" className={!has('stock.qty') ? 'on' : ''} onClick={() => setPerms(perms.filter((x) => x !== 'stock.qty'))}>Only “In stock”</button></div>}
                    {on && (sub === 'repairs.all' || sub === 'service.all') && <div className="perm-seg" role="radiogroup" aria-label={`${label} jobs`}>
                      <button type="button" className={!has(sub) ? 'on' : ''} onClick={() => setPerms(perms.filter((x) => x !== sub))}>Own jobs only</button>
                      <button type="button" className={has(sub) ? 'on' : ''} onClick={() => add(sub)}>Every job</button></div>}
                    {on && sub === 'collect' && <label className="perm-sub"><input type="checkbox" checked={approvals.includes('collection')} onChange={(e) => setApprovals(e.target.checked ? [...approvals, 'collection'] : approvals.filter((x) => x !== 'collection'))} /> Needs admin approval first</label>}
                  </div>
                  <Switch on={on} label={label} onChange={(v) => setPerms(v ? [...new Set([...perms, k])] : perms.filter((x) => x !== k && x !== SUB[sub]))} />
                </div>
              );
            })}
          </section>
        );
      })}
    </div>
  );
}

function UserForm({ initial, onClose, onDone }) {
  const [f, setF] = useState(initial);
  const [busy, run] = useAction();
  const meOwner = useStore((s) => s.user?.owner === true);
  const meAdmin = useStore((s) => s.user?.role === 'admin');
  const meId = useStore((s) => s.user?.id);
  const branches = useStore((s) => s.branches);
  const rolePerms = useStore((s) => s.rolePerms) || {};
  const users = useApi('users.list', {}, [], { skip: !meAdmin });
  const openBranches = (branches?.list || []).filter((b) => b.active || b.id === initial.branch_id);
  // only the Administrator account can change itself; staff with the users permission cannot touch admins
  const locked = (!!initial.owner && !meOwner) || (!meAdmin && initial.role === 'admin');
  const roleDefault = (r) => (Array.isArray(rolePerms[r]) ? rolePerms[r] : []);
  const [perms, setPerms] = useState(() => (Array.isArray(initial.perms) && initial.role !== 'admin' ? initial.perms : roleDefault(initial.role || 'sales')));
  const [tab, setTab] = useState('perms');
  const [q, setQ] = useState('');
  const def = roleDefault(f.role);
  const custom = f.role !== 'admin' && !same(perms, def);
  const pickRole = (role) => { setF({ ...f, role }); setPerms(roleDefault(role)); };
  const total = Object.keys(useStore.getState().permLabels || {}).length;
  const save = async () => {
    let body = meAdmin && branches?.on ? f : (({ branch_id, ...rest }) => rest)(f);
    body = { ...body }; delete body.perms_custom;
    if (meAdmin) body.perms = f.role === 'admin' || !custom ? null : perms; else delete body.perms;
    const r = await run(() => api('user.save', body), 'User saved');
    if (!r) return;
    if (meAdmin && branches?.on && (f.branch_id || '') !== (initial.branch_id || '') && f.id === meId) useStore.getState().boot();
    onDone(); onClose();
  };
  const copyFrom = (id) => { const u = (users.data || []).find((x) => x.id === id); if (u && u.role !== 'admin') { setF({ ...f, role: u.role, approvals: u.approvals || [] }); setPerms(u.perms || roleDefault(u.role)); } };
  if (locked) return (
    <Modal open onClose={onClose} size="sm" title={`Edit ${f.name}`} footer={<Btn onClick={onClose}>Close</Btn>}>
      <p className="muted" style={{ margin: 0 }}>{initial.owner ? <>This is the <b>Administrator</b> account (username admin). Only the Administrator can change its name or password.</> : 'Only an admin can change an admin account.'}</p>
    </Modal>
  );
  return (
    <Modal open onClose={onClose} size="xl" title={f.id ? `Edit ${f.name}` : 'Add user'}
      footer={<><span className="muted perm-foot">{f.role === 'admin' ? 'Admins can do everything.' : meAdmin ? 'Only switched-on pages show in this person’s menu. Changes apply at their next page load.' : 'Only an admin can change what this person may do.'}</span>
        <Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" busy={busy} onClick={save}>Save user</Btn></>}>
      <div className="uf">
        <div className="uf-left form">
          <Field label="Full name" wide><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus /></Field>
          <Field label="Username" wide hint={initial.owner ? 'The Administrator account always keeps the username admin.' : undefined}><input value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} readOnly={!!initial.owner} autoComplete="off" /></Field>
          <Field label={f.id ? 'New password' : 'Password'} wide hint={f.id ? 'At least 12 characters. Leave blank to keep the current password.' : 'At least 12 characters.'}><input type="password" minLength={12} value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} autoComplete="new-password" /></Field>
          {(f.role === 'technician' || f.phone) && <Field label="Mobile number" wide hint="Repair and service jobs given to this person are sent here by SMS."><input value={f.phone || ''} inputMode="tel" onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>}
          <div className="field wide"><span className="field-label">Role</span>
            <div className="uf-roles" role="radiogroup" aria-label="Role">
              {Object.entries(ROLE).filter(([v]) => meAdmin || v !== 'admin').map(([v, l]) => (
                <button type="button" key={v} role="radio" aria-checked={f.role === v} disabled={!meAdmin && f.id === meId} className={`uf-role ${f.role === v ? 'on' : ''}`} onClick={() => pickRole(v)}>
                  <b>{l}</b><small>{{ admin: 'Everything', manager: 'Runs the shop', sales: 'Counter & POS', technician: 'Repairs & service' }[v]}</small></button>
              ))}
            </div>
            <span className="field-hint">{f.role === 'admin' ? 'Admins can see and do everything.' : custom ? <>Own permissions for this person. <button type="button" className="link" onClick={() => setPerms(def)}>Reset to {ROLE[f.role]}</button></> : `Same as every ${ROLE[f.role]} (Users → Role permissions).`}</span>
          </div>
          {meAdmin && branches?.on && <Field label="Branch" wide hint="A user fixed to a branch sells its stock, uses its accounts and sees only its invoices.">
            <select value={f.branch_id || ''} onChange={(e) => setF({ ...f, branch_id: e.target.value })} aria-label="Branch">
              <option value="">Any branch</option>{openBranches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select></Field>}
          {f.id && <label className="check"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> Can sign in</label>}
          {f.role !== 'admin' && <div className="uf-sum"><b>{perms.length}</b><span className="muted">of {total} permissions on</span><span className="uf-bar"><i style={{ width: `${Math.round((perms.length / Math.max(total, 1)) * 100)}%` }} /></span></div>}
        </div>
        <div className="uf-right">
          <Tabs tabs={[['perms', 'What they can see & do'], ...(meAdmin && f.role !== 'admin' ? [['approval', 'Approval']] : []), ...(f.role !== 'admin' ? [['hours', 'Working hours']] : [])]} value={tab} onChange={setTab} />
          {tab === 'perms' && <>
            {meAdmin && f.role !== 'admin' && <div className="uf-tools">
              <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search a permission… e.g. collect, barcode, cost" aria-label="Search permissions" />
              <Btn disabled={!custom} onClick={() => setPerms(def)}>Reset to {ROLE[f.role]}</Btn>
              <select value="" onChange={(e) => copyFrom(e.target.value)} aria-label="Copy from another user">
                <option value="">Copy from another user…</option>
                {(users.data || []).filter((u) => u.role !== 'admin' && u.id !== f.id).map((u) => <option key={u.id} value={u.id}>{u.name} · {ROLE[u.role]}</option>)}
              </select>
            </div>}
            {meAdmin ? <PermBuilder role={f.role} perms={perms} setPerms={setPerms} roleDefault={def} approvals={f.approvals || []} setApprovals={(approvals) => setF({ ...f, approvals })} q={q} />
              : <p className="muted">Only an admin can change what this person may see and do.</p>}
          </>}
          {tab === 'approval' && <div className="form"><ApprovalPicker value={f.approvals || []} onChange={(approvals) => setF({ ...f, approvals })} /></div>}
          {tab === 'hours' && <div className="form"><WorkingHours f={f} setF={setF} /></div>}
        </div>
      </div>
    </Modal>
  );
}

function RolePerms() {
  const { permLabels, settings, rolePerms } = useStore();
  const [cfg, setCfg] = useState(null);
  const [busy, run] = useAction();
  useEffect(() => {
    // The server sends what each role may do right now (its defaults, a role added later, a permission added later).
    if (rolePerms && typeof rolePerms === 'object') {
      setCfg(Object.fromEntries(['manager', 'sales', 'technician'].map((r) => [r, Array.isArray(rolePerms[r]) ? rolePerms[r] : []])));
      return;
    }
    // An older server without that list: the same defaults and rules as the server.
    let c = null;
    try { c = JSON.parse(settings.role_perms || 'null'); } catch {}
    const def = {
      manager: ['pos', 'sales.all', 'sales.return', 'purchase', 'products', 'cost', 'customers', 'suppliers', 'accounts', 'expenses', 'warranty', 'repairs', 'service', 'reports'],
      sales: ['pos', 'warranty'],
      technician: ['repairs', 'service']
    };
    if (!c) { setCfg(def); return; }
    const added = ['service'];
    const known = Array.isArray(c.known) ? c.known : Object.keys(permLabels).filter((k) => !added.includes(k));
    setCfg(Object.fromEntries(Object.keys(def).map((r) => {
      const list = Array.isArray(c[r]) ? c[r] : def[r];
      return [r, [...list, ...def[r].filter((k) => !known.includes(k) && !list.includes(k))]];
    })));
  }, [rolePerms, settings.role_perms, permLabels]);
  if (!cfg) return null;
  const toggle = (role, p) => setCfg({ ...cfg, [role]: cfg[role].includes(p) ? cfg[role].filter((x) => x !== p) : [...cfg[role], p] });
  const save = async () => {
    const saved = await run(() => api('rolePerms.save', cfg), 'Permissions saved — they apply on the next request');
    if (saved) useStore.setState((s) => ({ rolePerms: saved, settings: { ...s.settings, role_perms: JSON.stringify(saved) } }));
  };
  return (
    <div className="card">
      <div className="dt-scroll"><table className="perm">
        <thead><tr><th style={{ textAlign: 'left' }}>Permission</th><th>Manager</th><th>Sales staff</th><th>Technician</th></tr></thead>
        <tbody>{Object.entries(permLabels).map(([k, label]) => (
          <tr key={k}><td>{label}{(k === 'cancel' || k === 'cost' || k === 'pos.cost') && <Badge tone="warn">sensitive</Badge>}</td>
            {['manager', 'sales', 'technician'].map((r) => <td key={r} style={{ textAlign: 'center' }}><input type="checkbox" checked={cfg[r].includes(k)} onChange={() => toggle(r, k)} aria-label={`${label} for ${r}`} /></td>)}
          </tr>
        ))}</tbody>
      </table></div>
      <p className="muted">Cancelling a transaction always needs an admin password, even when a manager has the permission.</p>
      <div className="row end"><Btn kind="primary" busy={busy} onClick={save}>Save permissions</Btn></div>
    </div>
  );
}

const ONE = { sales: 'sale', purchases: 'purchase', 'sales returns': 'sales return', 'purchase returns': 'purchase return', expenses: 'expense', 'account entries': 'account entry',
  'customer ledger entries': 'customer ledger entry', 'supplier ledger entries': 'supplier ledger entry', 'stock changes': 'stock change', 'warranty claims': 'warranty claim',
  'service jobs': 'service job', 'stock items': 'stock item', 'other actions in the Activity log': 'other action in the Activity log', 'attendance or salary records': 'attendance or salary record',
  'salary payments': 'salary payment', 'approval requests': 'approval request', 'other records': 'other record' };
/** Delete a user who never did anything; otherwise say what they did and offer to turn off their sign-in. */
function DeleteUser({ user, info, onClose, onEdit, onDone }) {
  const [password, setPassword] = useState('');
  const [busy, run] = useAction();
  if (!info.can_delete) {
    return (
      <Modal open size="sm" title={`${user.name} cannot be deleted`} onClose={onClose}
        footer={<><Btn onClick={onClose}>Close</Btn>{info.total > 0 && <Btn kind="primary" onClick={onEdit}>Edit user</Btn>}</>}>
        {info.total > 0 ? <>
          <p style={{ marginTop: 0 }}>This user has records in Karvio, so deleting would break the history and the accounts:</p>
          <ul className="user-del-list">{info.parts.map((x) => <li key={x.label}>{x.count} {x.count === 1 ? ONE[x.label] || x.label : x.label}</li>)}</ul>
          <p className="muted" style={{ fontSize: 13, marginBottom: 0 }}>To stop them using Karvio, edit the user and untick <b>Can sign in</b>. Their records stay as they are.</p>
        </> : <p style={{ margin: 0 }}>{info.reason}.</p>}
      </Modal>
    );
  }
  const go = async (e) => { e.preventDefault(); const rows = await run(() => api('user.delete', { id: user.id, password }), `${user.name} deleted`); if (rows) onDone(rows); };
  return (
    <Modal open size="sm" title={`Delete ${user.name}?`} onClose={onClose}
      footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="danger" busy={busy} disabled={!password} onClick={go}>Delete user</Btn></>}>
      <form onSubmit={go}>
        <p style={{ marginTop: 0 }}>{user.name} ({user.username}) has <b>no activity</b> in Karvio: no sale, purchase, payment, expense, stock change or any other record. Deleting removes the user for good.</p>
        <p className="muted" style={{ fontSize: 13 }}>They are signed out. The username can be used again later.</p>
        <Field label="Your password" wide><input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Administrator password" autoFocus /></Field>
      </form>
    </Modal>
  );
}
