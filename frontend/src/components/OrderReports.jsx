import ReportSelect from './ReportSelect';
// Reports hub → Online orders and Courier report. One request (report.orders) brings every order and courier booking
// with the date of each step; the advanced filters, cards, charts and tabs all work on it in the browser.
import { useMemo, useState } from 'react';
import { useStore } from '../lib/store';
import { money, fdate, qty as fqty } from '../lib/format';
import DataTable from './DataTable';
import { useApi, Field, ErrorBox, Tabs, Badge, Btn, DateRange, Empty, Info } from './ui';
import { PERIODS } from '../pages/PartyReports';

const STATUS = { new: ['New', 'info'], confirmed: ['Confirmed', 'info'], shipped: ['Shipped', 'warn'], delivered: ['Delivered', 'ok'], settled: ['Settled', 'ok'], returned: ['Returned', 'bad'], cancelled: ['Cancelled', 'muted'] };
const PSTATUS = { booked: ['Booked', 'info'], transit: ['In transit', 'warn'], delivered: ['Delivered · not paid', 'ok'], partly: ['Partly paid', 'warn'], settled: ['Settled', 'ok'], returned: ['Returned', 'bad'], cancelled: ['Cancelled', 'muted'] };
const day = (d) => (d ? fdate(d) : '—');
const days = (a, b) => (a && b ? Math.max(0, Math.round((new Date(b + 'T12:00:00') - new Date(a + 'T12:00:00')) / 86400000)) : null);
const r2 = (n) => Math.round(n * 100) / 100;
const sum = (list, f) => r2(list.reduce((t, x) => t + (Number(f(x)) || 0), 0));
const pct = (a, b) => (b > 0 ? `${Math.round((a / b) * 100)}%` : '—');
const areaOf = (r) => {
  const a = String(r.customer?.area || '').trim();
  if (a) return a;
  const parts = String(r.customer?.address || '').split(',').map((x) => x.trim()).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : 'Unknown';
};
const itemsText = (r) => (r.items || []).map((i) => `${i.name}${Number(i.qty) !== 1 ? ` × ${fqty(i.qty)}` : ''}`).join(', ');
const avg = (list) => (list.length ? Math.round((list.reduce((a, b) => a + b, 0) / list.length) * 10) / 10 : null);

/* ---------- shared bits ---------- */
function load(key, def) { try { return { ...def, ...JSON.parse(localStorage.getItem(key) || '{}') }; } catch { return { ...def }; } }
function save(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* private mode */ } }
function useSaved(key, def) {
  const [v, setV] = useState(() => load(key, def));
  return [v, (x) => { setV(x); save(key, x); }];
}
function Period({ value, onChange }) {
  return (
    <>
      <Field label="Period"><Tabs tabs={PERIODS.map(([v, l]) => [v, l])} value={value.preset} onChange={(v) => onChange({ preset: v, ...PERIODS.find((p) => p[0] === v)[2]() })} /></Field>
      <Field label="Custom range"><DateRange from={value.from} to={value.to} onChange={(x) => onChange({ preset: '', ...x })} /></Field>
    </>
  );
}
function usePeriod(key) {
  const [p, setP] = useSaved(key, { preset: 'month' });
  // A quick period is worked out again each day; a custom range stays as chosen.
  const live = p.preset ? { preset: p.preset, ...(PERIODS.find((x) => x[0] === p.preset) || PERIODS[2])[2]() } : p;
  return [live, setP];
}
function Chips({ options, value, onChange, label }) {
  const on = new Set(value || []);
  return (
    <div className="or-chips" role="group" aria-label={label}>
      {options.map(([k, l]) => <button type="button" key={k} className={`or-chip ${on.has(k) ? 'on' : ''}`} aria-pressed={on.has(k)}
        onClick={() => { const n = new Set(on); n.has(k) ? n.delete(k) : n.add(k); onChange([...n]); }}>{l}</button>)}
    </div>
  );
}
function Kpis({ items }) {
  return <div className="om-kpis pr-kpis or-kpis">{items.map(([label, value, small, tone]) => <div className="card" key={label}><span>{label}</span><b className={tone || ''}>{value}</b>{small && <small>{small}</small>}</div>)}</div>;
}
function Bars({ title, list, money: isMoney }) {
  const max = Math.max(1, ...list.map((x) => x.n));
  return (
    <div className="card or-bars"><b className="or-bars-title">{title}</b>
      {list.length ? list.map((x) => (
        <div className="or-bar" key={x.label}><span title={x.label}>{x.label}</span><i style={{ width: `${Math.max(4, (x.n / max) * 100)}%`, background: x.color || undefined }} /><em>{x.n}</em>{isMoney && <b>{money(x.v)}</b>}</div>
      )) : <span className="muted">Nothing in this period.</span>}
    </div>
  );
}
function AdvPanel({ count, onClear, children }) {
  const [open, setOpen] = useSaved('karvio_rep_adv_open', { v: true });
  return (
    <section className={`card or-adv ${open.v ? 'open' : ''}`} aria-label="Advanced filters">
      <div className="or-adv-head">
        <button type="button" className="or-adv-toggle" aria-expanded={open.v} onClick={() => setOpen({ v: !open.v })}>{open.v ? '▾' : '▸'} Advanced filters</button>
        <span className="muted">{count ? `${count} filter${count === 1 ? '' : 's'} on` : 'No filters'}{count > 0 && <> · <button type="button" className="link" onClick={onClear}>Clear all</button></>}</span>
      </div>
      {open.v && <div className="or-grid">{children}</div>}
    </section>
  );
}
const groupBy = (list, keyOf) => { const m = new Map(); list.forEach((r) => { const k = keyOf(r); if (!m.has(k)) m.set(k, []); m.get(k).push(r); }); return m; };
const inRange = (d, p) => !!d && (!p.from || d >= p.from) && (!p.to || d <= p.to);
// No period = everything; with a period, a step that has not happened yet (no date) is left out.
const dateHit = (d, p) => (!p.from && !p.to) || inRange(d || '', p);
const countOn = (f, def) => Object.keys(def).filter((k) => JSON.stringify(f[k]) !== JSON.stringify(def[k])).length;

function ProductPick({ value, onChange }) {
  const { products, categories } = useStore();
  const groups = categories.filter((c) => !c.parent_id).sort((a, b) => String(a.name).localeCompare(String(b.name)));
  return (
    <ReportSelect value={value} onChange={(e) => onChange(e.target.value)} aria-label="Product or group">
      <option value="">All products</option>
      <optgroup label="Product group">{groups.map((g) => <option key={g.id} value={`g:${g.id}`}>{g.name}</option>)}</optgroup>
      <optgroup label="Product">{products.filter((p) => !p.service).sort((a, b) => String(a.name).localeCompare(String(b.name))).map((p) => <option key={p.id} value={`p:${p.id}`}>{p.name}</option>)}</optgroup>
    </ReportSelect>
  );
}
const hasProduct = (r, v) => !v || (r.items || []).some((i) => (v.startsWith('g:') ? i.group_id === v.slice(2) : i.product_id === v.slice(2)));
const textHit = (q, ...vals) => { const s = String(q || '').trim().toLowerCase(); return !s || vals.some((v) => String(v || '').toLowerCase().includes(s)); };
const between = (n, min, max) => (min === '' || n >= Number(min)) && (max === '' || n <= Number(max));

/* ========== Online orders ========== */
const ORDER_DEF = { by: 'date', source: '', courier: '', staff: '', statuses: [], payment: '', area: '', customer: '', product: '', min: '', max: '', no: '' };
const ORDER_DATES = [['date', 'Order date'], ['confirmed_at', 'Confirmed date'], ['booked_at', 'Shipped date'], ['delivered_at', 'Delivered date'], ['settled_at', 'Settled date']];

export function OnlineOrdersReport({ picker }) {
  const rep = useApi('report.orders', {});
  const d = rep.data;
  const [period, setPeriod] = usePeriod('karvio_rep_orders_period');
  const [f, setF] = useSaved('karvio_rep_orders', ORDER_DEF);
  const [tab, setTab] = useState('list');
  const set = (k) => (v) => setF({ ...f, [k]: v && v.target ? v.target.value : v });
  const { categories } = useStore();
  const gname = useMemo(() => Object.fromEntries(categories.map((c) => [c.id, c.name])), [categories]);

  const rows = useMemo(() => (d?.rows || []).filter((r) => !r.manual
    && dateHit(r[f.by], period)
    && (!f.source || r.source === f.source)
    && (!f.courier || (f.courier === 'none' ? !r.tracking : r.courier_key === f.courier))
    && (!f.staff || r.created_by === f.staff)
    && (!f.statuses.length || f.statuses.includes(r.status))
    && (!f.payment || (f.payment === 'advance' ? r.advance > 0 : f.payment === 'full_cod' ? !(r.advance > 0) : f.payment === 'with_courier' ? r.cod_remaining > 0 && ['shipped', 'delivered'].includes(r.status) : r.collected > 0 && r.cod_remaining <= 0))
    && textHit(f.area, areaOf(r), r.customer.address)
    && textHit(f.customer, r.customer.name, r.customer.phone)
    && hasProduct(r, f.product) && between(r.total, f.min, f.max)
    && textHit(f.no, r.no, r.invoice_no, r.tracking)), [d, f, period]);

  const live = rows.filter((r) => r.status !== 'cancelled');
  const sent = rows.filter((r) => ['delivered', 'settled', 'returned'].includes(r.status));
  const deliveredN = rows.filter((r) => ['delivered', 'settled'].includes(r.status)).length;
  const withCourier = rows.filter((r) => ['shipped', 'delivered'].includes(r.status) && r.cod_remaining > 0);
  const cancelled = rows.filter((r) => r.status === 'cancelled');
  const cnt = (s) => rows.filter((r) => r.status === s).length;
  const delDays = rows.map((r) => days(r.booked_at, r.delivered_at)).filter((x) => x !== null);

  const bySource = [...groupBy(rows, (r) => r.source)].map(([label, l]) => ({ label, n: l.length, v: sum(l.filter((r) => r.status !== 'cancelled'), (r) => r.total) })).sort((a, b) => b.n - a.n);
  const byStatus = Object.keys(STATUS).map((s) => ({ label: STATUS[s][0], n: cnt(s), color: { info: '#38bdf8', ok: 'var(--ok)', warn: 'var(--warn)', bad: 'var(--bad)', muted: 'var(--muted)' }[STATUS[s][1]] })).filter((x) => x.n);
  const byArea = [...groupBy(rows, areaOf)].map(([label, l]) => ({ label, n: l.length })).sort((a, b) => b.n - a.n).slice(0, 6);

  const tabs = [['list', 'Order list'], ['product', 'By product'], ['customer', 'By customer'], ['area', 'By area'], ['staff', 'By staff'], ['day', 'Day by day']];
  const title = `Online orders — ${period.from || period.to ? `${period.from ? fdate(period.from) : 'Start'} to ${fdate(period.to || d?.today)}` : 'All time'}`;
  const st = (r) => <Badge tone={STATUS[r.status]?.[1] || 'muted'}>{STATUS[r.status]?.[0] || r.status}</Badge>;
  const outcome = (l) => ({ orders: l.length, value: sum(l.filter((r) => r.status !== 'cancelled'), (r) => r.total), delivered: l.filter((r) => ['delivered', 'settled'].includes(r.status)).length,
    returned: l.filter((r) => r.status === 'returned').length, cancelled: l.filter((r) => r.status === 'cancelled').length });
  const ocols = [{ key: 'orders', label: 'Orders', type: 'num', sum: true }, { key: 'value', label: 'Order value', type: 'money', sum: true }, { key: 'delivered', label: 'Delivered', type: 'num', sum: true },
    { key: 'returned', label: 'Returned', type: 'num', sum: true }, { key: 'cancelled', label: 'Cancelled', type: 'num', sum: true }];

  let table;
  if (tab === 'list') table = { rows, columns: [
    { key: 'date', label: 'Date', type: 'date' }, { key: 'no', label: 'Order' }, { key: 'source', label: 'Source' },
    { key: 'cust', label: 'Customer', value: (r) => r.customer.name }, { key: 'phone', label: 'Phone', value: (r) => r.customer.phone }, { key: 'area', label: 'Area', value: areaOf },
    { key: 'items', label: 'Products', value: itemsText, className: 'clip' }, { key: 'subtotal', label: 'Subtotal', type: 'money', sum: true }, { key: 'delivery_charge', label: 'Delivery', type: 'money', sum: true },
    { key: 'discount', label: 'Discount', type: 'money', sum: true }, { key: 'total', label: 'Total', type: 'money', sum: true }, { key: 'advance', label: 'Advance', type: 'money', sum: true },
    { key: 'cod', label: 'COD', type: 'money', sum: true }, { key: 'courier_label', label: 'Courier' }, { key: 'tracking', label: 'Tracking' },
    { key: 'status', label: 'Status', value: (r) => STATUS[r.status]?.[0] || r.status, render: st }, { key: 'invoice_no', label: 'Invoice' }, { key: 'created_by', label: 'Taken by' },
    { key: 'ddays', label: 'Days to deliver', type: 'num', value: (r) => days(r.booked_at, r.delivered_at) ?? '' }] };
  else if (tab === 'product') {
    const m = new Map();
    rows.forEach((r) => (r.items || []).forEach((i) => {
      const k = i.product_id || i.name, x = m.get(k) || { id: k, product: i.name, group: gname[i.group_id] || '', orders: 0, qty: 0, value: 0, delivered: 0, returned: 0 };
      x.orders++; if (r.status !== 'cancelled') { x.qty += Number(i.qty); x.value = r2(x.value + i.qty * i.price); }
      if (['delivered', 'settled'].includes(r.status)) x.delivered += Number(i.qty); if (r.status === 'returned') x.returned += Number(i.qty); m.set(k, x);
    }));
    table = { rows: [...m.values()].sort((a, b) => b.value - a.value), columns: [{ key: 'product', label: 'Product' }, { key: 'group', label: 'Group' }, { key: 'orders', label: 'Orders', type: 'num', sum: true },
      { key: 'qty', label: 'Qty ordered', type: 'num', sum: true }, { key: 'value', label: 'Value', type: 'money', sum: true }, { key: 'delivered', label: 'Qty delivered', type: 'num', sum: true }, { key: 'returned', label: 'Qty returned', type: 'num', sum: true }] };
  } else if (tab === 'customer') {
    table = { rows: [...groupBy(rows, (r) => r.customer.phone || r.customer.name)].map(([k, l]) => ({ id: k, customer: l[0].customer.name, phone: l[0].customer.phone, area: areaOf(l[0]), ...outcome(l), last: l.map((r) => r.date).sort().pop() })).sort((a, b) => b.value - a.value),
      columns: [{ key: 'customer', label: 'Customer' }, { key: 'phone', label: 'Phone' }, { key: 'area', label: 'Area' }, ...ocols, { key: 'last', label: 'Last order', type: 'date' }] };
  } else if (tab === 'area') {
    table = { rows: [...groupBy(rows, areaOf)].map(([k, l]) => { const o = outcome(l); return { id: k, area: k, ...o, success: pct(o.delivered, o.delivered + o.returned) }; }).sort((a, b) => b.orders - a.orders),
      columns: [{ key: 'area', label: 'Area' }, ...ocols, { key: 'success', label: 'Delivered %', noSort: true }] };
  } else if (tab === 'staff') {
    table = { rows: [...groupBy(rows, (r) => r.created_by || '—')].map(([k, l]) => ({ id: k, staff: k, ...outcome(l), advance: sum(l, (r) => r.advance) })).sort((a, b) => b.value - a.value),
      columns: [{ key: 'staff', label: 'Taken by' }, ...ocols, { key: 'advance', label: 'Advance taken', type: 'money', sum: true }] };
  } else {
    table = { rows: [...groupBy(rows, (r) => r[f.by] || r.date)].map(([k, l]) => ({ id: k, date: k, ...outcome(l), advance: sum(l, (r) => r.advance) })),
      columns: [{ key: 'date', label: 'Date', type: 'date' }, ...ocols, { key: 'advance', label: 'Advance', type: 'money', sum: true }] };
  }

  return (
    <>
      <div className="filters pr-filters">{picker}<Period value={period} onChange={setPeriod} /></div>
      <AdvPanel count={countOn(f, ORDER_DEF)} onClear={() => setF(ORDER_DEF)}>
        <Field label="Date by"><ReportSelect value={f.by} onChange={set('by')}>{ORDER_DATES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</ReportSelect></Field>
        <Field label="Source"><ReportSelect value={f.source} onChange={set('source')}><option value="">All sources</option>{(d?.sources || []).map((s) => <option key={s}>{s}</option>)}</ReportSelect></Field>
        <Field label="Courier"><ReportSelect value={f.courier} onChange={set('courier')}><option value="">All couriers</option>{(d?.couriers || []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}<option value="none">Not booked yet</option></ReportSelect></Field>
        <Field label="Taken by (staff)"><ReportSelect value={f.staff} onChange={set('staff')}><option value="">All staff</option>{(d?.staff || []).map((s) => <option key={s}>{s}</option>)}</ReportSelect></Field>
        <Field label="Status" className="or-wide"><Chips label="Status" options={Object.entries(STATUS).map(([k, [l]]) => [k, l])} value={f.statuses} onChange={set('statuses')} /></Field>
        <Field label="Payment"><ReportSelect value={f.payment} onChange={set('payment')}><option value="">Any</option><option value="advance">Advance taken</option><option value="full_cod">No advance (full COD)</option><option value="with_courier">COD still with courier</option><option value="settled">COD received</option></ReportSelect></Field>
        <Field label="Area / district"><input value={f.area} onChange={set('area')} placeholder="e.g. Mirpur, Chattogram" /></Field>
        <Field label="Customer"><input value={f.customer} onChange={set('customer')} placeholder="Name or phone" /></Field>
        <Field label="Product / group"><ProductPick value={f.product} onChange={set('product')} /></Field>
        <Field label="Order total"><div className="or-range"><input type="number" min="0" value={f.min} onChange={set('min')} placeholder="Min" aria-label="Minimum order total" /><span>–</span><input type="number" min="0" value={f.max} onChange={set('max')} placeholder="Max" aria-label="Maximum order total" /></div></Field>
        <Field label="Order / invoice / tracking no."><input value={f.no} onChange={set('no')} placeholder="OO-, INV- or tracking" /></Field>
      </AdvPanel>
      <ErrorBox error={rep.error} onRetry={rep.reload} />
      {d && <>
        <Kpis items={[
          ['Orders', rows.length, `${cnt('new')} new · ${cnt('confirmed')} confirmed · ${cnt('shipped')} shipped`],
          ['Order value', money(sum(live, (r) => r.total)), live.length ? `avg ${money(Math.round(sum(live, (r) => r.total) / live.length))} per order` : 'cancelled ones not counted'],
          ['Advance received', money(sum(live, (r) => r.advance)), `on ${live.filter((r) => r.advance > 0).length} orders`],
          ['COD with courier', money(sum(withCourier, (r) => r.cod_remaining)), `${withCourier.length} parcel${withCourier.length === 1 ? '' : 's'} not paid yet`, 'warn'],
          ['Delivered', pct(deliveredN, sent.length), `${deliveredN} of ${sent.length} sent · ${cnt('returned')} returned${delDays.length ? ` · avg ${avg(delDays)} d` : ''}`, 'ok'],
          ['Cancelled', cancelled.length, `${money(sum(cancelled, (r) => r.total))} · ${pct(cancelled.length, rows.length)}`, 'bad']]} />
        <div className="or-split">
          <Bars title="By source" list={bySource} money />
          <Bars title="By status" list={byStatus} />
          <Bars title="Top areas" list={byArea} />
        </div>
      </>}
      <div className="or-tabbar"><h2>{title}</h2><Tabs tabs={tabs} value={tab} onChange={setTab} /></div>
      <DataTable key={tab} title={`${title} — ${tabs.find((t) => t[0] === tab)[1]}`} loading={rep.loading} rows={table.rows} columns={table.columns}
        empty={<Empty title="No online orders here">Change the period or the filters.</Empty>} />
      <p className="muted">Order value and averages leave out cancelled orders. “Delivered %” counts delivered and settled orders against everything that reached the customer or came back.</p>
    </>
  );
}

/* ========== Courier report ========== */
const COURIER_DEF = { by: 'booked_at', couriers: [], booking: '', staff: '', statuses: [], cod: '', charge: '', area: '', late: '', min: '', max: '', q: '' };
const COURIER_DATES = [['booked_at', 'Booking date'], ['delivered_at', 'Delivered date'], ['last_payment_at', 'Money received date'], ['returned_at', 'Returned date']];
const pstatus = (r) => {
  if (r.manual) return r.status === 'cancelled' ? 'cancelled' : 'booked';
  if (r.status === 'cancelled' || r.status === 'returned' || r.status === 'settled') return r.status;
  if (r.collected > 0 && r.cod_remaining > 0) return 'partly';
  return r.status === 'delivered' ? 'delivered' : 'transit';
};
const lateBy = (r, today, kind) => {
  const s = pstatus(r);
  if (kind === 'd3' || kind === 'd5') return s === 'transit' && days(r.booked_at, today) > (kind === 'd3' ? 3 : 5);
  if (kind === 's7') return (s === 'delivered' || s === 'partly') && days(r.delivered_at || r.booked_at, today) > 7;
  return true;
};
const waitDays = (r, today) => { const s = pstatus(r); return s === 'transit' ? days(r.booked_at, today) : s === 'delivered' || s === 'partly' ? days(r.delivered_at || r.booked_at, today) : null; };

export function CourierReport({ picker }) {
  const rep = useApi('report.orders', {});
  const d = rep.data, today = d?.today || '';
  const [period, setPeriod] = usePeriod('karvio_rep_courier_period');
  const [f, setF] = useSaved('karvio_rep_courier', COURIER_DEF);
  const [tab, setTab] = useState('list');
  const set = (k) => (v) => setF({ ...f, [k]: v && v.target ? v.target.value : v });
  const parcels = useMemo(() => (d?.rows || []).filter((r) => r.manual || r.booked_at), [d]);
  const rows = useMemo(() => parcels.filter((r) => dateHit(r[f.by] || (r.manual && f.by === 'booked_at' ? r.date : ''), period)
    && (!f.couriers.length || f.couriers.includes(r.courier_key))
    && (!f.booking || (f.booking === 'manual' ? r.manual : !r.manual))
    && (!f.staff || r.booked_by === f.staff)
    && (!f.statuses.length || f.statuses.includes(pstatus(r)))
    && (!f.cod || (f.cod === 'with' ? r.cod_remaining > 0 && !['returned', 'cancelled'].includes(r.status) : f.cod === 'received' ? r.collected > 0 && r.cod_remaining <= 0 : f.cod === 'partly' ? pstatus(r) === 'partly' : !(r.cod > 0)))
    && (!f.charge || (f.charge === 'cod' ? !r.manual && r.collected > 0 && r.charge > 0 && r.last_payment_at : f.charge === 'shop' ? r.manual && r.booking === 'cash' : f.charge === 'unpaid' ? (r.manual ? r.booking !== 'cash' : !r.last_payment_at) : true))
    && textHit(f.area, areaOf(r), r.customer.address)
    && (!f.late || lateBy(r, today, f.late))
    && between(r.cod, f.min, f.max)
    && textHit(f.q, r.tracking, r.no, r.invoice_no, r.customer.phone, r.customer.name)), [parcels, f, period, today]);

  const online = rows.filter((r) => !r.manual && r.status !== 'cancelled');
  const finished = online.filter((r) => ['delivered', 'settled', 'returned'].includes(r.status) || pstatus(r) === 'partly');
  const okN = finished.filter((r) => r.status !== 'returned').length;
  const withC = online.filter((r) => ['transit', 'delivered', 'partly'].includes(pstatus(r)) && r.cod_remaining > 0);
  const charges = sum(rows.filter((r) => r.status !== 'cancelled'), (r) => r.charge) + sum(rows, (r) => r.return_charge);
  const dDays = online.map((r) => days(r.booked_at, r.delivered_at)).filter((x) => x !== null);

  const compare = [...groupBy(rows.filter((r) => r.status !== 'cancelled'), (r) => r.courier_key || 'other')].map(([k, l]) => {
    const on = l.filter((r) => !r.manual), fin = on.filter((r) => ['delivered', 'settled', 'returned'].includes(r.status) || pstatus(r) === 'partly');
    const good = fin.filter((r) => r.status !== 'returned').length, ch = sum(l, (r) => r.charge) + sum(l, (r) => r.return_charge);
    return { id: k, courier: (d?.couriers || []).find((c) => c.id === k)?.name || k, parcels: l.length, delivered: good, returned: on.filter((r) => r.status === 'returned').length,
      success: pct(good, fin.length), avg_days: avg(on.map((r) => days(r.booked_at, r.delivered_at)).filter((x) => x !== null)) ?? '', cod: sum(on, (r) => r.cod), collected: sum(on, (r) => r.collected),
      with_courier: sum(on.filter((r) => r.status !== 'returned'), (r) => r.cod_remaining), charges: r2(ch), per: l.length ? Math.round(ch / l.length) : 0 };
  }).sort((a, b) => b.parcels - a.parcels);

  const tabs = [['list', 'Parcel list'], ['settle', 'COD settlement'], ['returns', 'Returns'], ['late', 'Late parcels'], ['area', 'By area'], ['day', 'Day by day']];
  const title = `Courier report — ${period.from || period.to ? `${period.from ? fdate(period.from) : 'Start'} to ${fdate(period.to || today)}` : 'All time'}`;
  const ps = (r) => { const s = pstatus(r); return <Badge tone={PSTATUS[s][1]}>{PSTATUS[s][0]}</Badge>; };
  const base = [{ key: 'booked_at', label: 'Booked', type: 'date' }, { key: 'no', label: 'Order / challan' }, { key: 'cust', label: 'Customer', value: (r) => r.customer.name },
    { key: 'phone', label: 'Phone', value: (r) => r.customer.phone }, { key: 'area', label: 'Area', value: areaOf }, { key: 'courier_label', label: 'Courier' }, { key: 'tracking', label: 'Tracking' }];
  let table;
  if (tab === 'list') table = { rows, columns: [...base, { key: 'courier_status', label: 'Courier status' },
    { key: 'pst', label: 'Our status', value: (r) => PSTATUS[pstatus(r)][0], render: ps }, { key: 'cod', label: 'COD', type: 'money', sum: true }, { key: 'collected', label: 'Collected', type: 'money', sum: true },
    { key: 'charge', label: 'Charge', type: 'money', sum: true, value: (r) => (r.status === 'cancelled' ? 0 : r.charge) }, { key: 'return_charge', label: 'Return charge', type: 'money', sum: true },
    { key: 'received', label: 'Received', type: 'money', sum: true }, { key: 'delivered_at', label: 'Delivered on', type: 'date' },
    { key: 'dd', label: 'Days', type: 'num', value: (r) => days(r.booked_at, r.delivered_at) ?? '' }, { key: 'last_payment_at', label: 'Money received', type: 'date' },
    { key: 'booking', label: 'Charge paid', value: (r) => (r.manual ? (r.booking === 'cash' ? 'Paid by shop' : 'Not paid yet') : r.last_payment_at ? (r.charge > 0 ? 'From COD' : '—') : 'On settlement') }] };
  else if (tab === 'settle') table = { rows: rows.filter((r) => r.last_payment_at).sort((a, b) => String(b.last_payment_at).localeCompare(a.last_payment_at)), columns: [
    { key: 'last_payment_at', label: 'Money received', type: 'date' }, ...base.slice(1), { key: 'cod', label: 'COD', type: 'money', sum: true }, { key: 'collected', label: 'Collected', type: 'money', sum: true },
    { key: 'charge', label: 'Charge', type: 'money', sum: true }, { key: 'received', label: 'Received', type: 'money', sum: true }, { key: 'cod_remaining', label: 'Still due', type: 'money', sum: true }] };
  else if (tab === 'returns') table = { rows: rows.filter((r) => r.status === 'returned'), columns: [{ key: 'returned_at', label: 'Returned', type: 'date' }, ...base,
    { key: 'items', label: 'Products', value: itemsText, className: 'clip' }, { key: 'cod', label: 'COD', type: 'money', sum: true }, { key: 'charge', label: 'Charge', type: 'money', sum: true }, { key: 'return_charge', label: 'Return charge', type: 'money', sum: true }] };
  else if (tab === 'late') table = { rows: rows.filter((r) => lateBy(r, today, 'd3') || lateBy(r, today, 's7')).sort((a, b) => (waitDays(b, today) || 0) - (waitDays(a, today) || 0)), columns: [...base,
    { key: 'pst', label: 'Our status', value: (r) => PSTATUS[pstatus(r)][0], render: ps }, { key: 'wait', label: 'Waiting (days)', type: 'num', value: (r) => waitDays(r, today) ?? '' },
    { key: 'why', label: 'Why late', value: (r) => (pstatus(r) === 'transit' ? 'Not delivered yet' : 'Delivered, money not received') }, { key: 'cod_remaining', label: 'COD due', type: 'money', sum: true }] };
  else if (tab === 'area') table = { rows: [...groupBy(rows.filter((r) => r.status !== 'cancelled'), areaOf)].map(([k, l]) => {
    const on = l.filter((r) => !r.manual), fin = on.filter((r) => ['delivered', 'settled', 'returned'].includes(r.status) || pstatus(r) === 'partly'), good = fin.filter((r) => r.status !== 'returned').length;
    return { id: k, area: k, parcels: l.length, delivered: good, returned: on.filter((r) => r.status === 'returned').length, success: pct(good, fin.length), cod: sum(on, (r) => r.cod), charges: r2(sum(l, (r) => r.charge) + sum(l, (r) => r.return_charge)) };
  }).sort((a, b) => b.parcels - a.parcels), columns: [{ key: 'area', label: 'Area' }, { key: 'parcels', label: 'Parcels', type: 'num', sum: true }, { key: 'delivered', label: 'Delivered', type: 'num', sum: true },
    { key: 'returned', label: 'Returned', type: 'num', sum: true }, { key: 'success', label: 'Success %', noSort: true }, { key: 'cod', label: 'COD', type: 'money', sum: true }, { key: 'charges', label: 'Charges', type: 'money', sum: true }] };
  else table = { rows: [...groupBy(rows, (r) => r[f.by] || r.booked_at)].map(([k, l]) => ({ id: k, date: k, parcels: l.length, cod: sum(l.filter((r) => !r.manual), (r) => r.cod),
    collected: sum(l, (r) => r.collected), charges: r2(sum(l, (r) => r.charge) + sum(l, (r) => r.return_charge)), returned: l.filter((r) => r.status === 'returned').length })),
    columns: [{ key: 'date', label: 'Date', type: 'date' }, { key: 'parcels', label: 'Parcels', type: 'num', sum: true }, { key: 'cod', label: 'COD', type: 'money', sum: true }, { key: 'collected', label: 'Collected', type: 'money', sum: true },
      { key: 'charges', label: 'Charges', type: 'money', sum: true }, { key: 'returned', label: 'Returned', type: 'num', sum: true }] };

  return (
    <>
      <div className="filters pr-filters">{picker}<Period value={period} onChange={setPeriod} /></div>
      <AdvPanel count={countOn(f, COURIER_DEF)} onClear={() => setF(COURIER_DEF)}>
        <Field label="Date by"><ReportSelect value={f.by} onChange={set('by')}>{COURIER_DATES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</ReportSelect></Field>
        <Field label="Courier" className="or-wide"><Chips label="Courier" options={(d?.couriers || []).map((c) => [c.id, c.id === 'other' ? 'Other / manual' : c.name])} value={f.couriers} onChange={set('couriers')} /></Field>
        <Field label="Booking"><ReportSelect value={f.booking} onChange={set('booking')}><option value="">Online orders + manual</option><option value="online">Online orders only</option><option value="manual">Manual bookings only</option></ReportSelect></Field>
        <Field label="Status" className="or-wide"><Chips label="Status" options={Object.entries(PSTATUS).map(([k, [l]]) => [k, l])} value={f.statuses} onChange={set('statuses')} /></Field>
        <Field label="COD money"><ReportSelect value={f.cod} onChange={set('cod')}><option value="">Any</option><option value="with">Still with courier</option><option value="received">Received in full</option><option value="partly">Partly received</option><option value="none">No COD</option></ReportSelect></Field>
        <Field label="Booked by"><ReportSelect value={f.staff} onChange={set('staff')}><option value="">Anyone</option>{(d?.staff || []).map((s) => <option key={s}>{s}</option>)}</ReportSelect></Field>
        <Field label="Charge paid"><ReportSelect value={f.charge} onChange={set('charge')}><option value="">Any</option><option value="cod">Taken from the COD</option><option value="shop">Paid by the shop</option><option value="unpaid">Not paid yet</option></ReportSelect></Field>
        <Field label="Area / district"><input value={f.area} onChange={set('area')} placeholder="e.g. Dhaka, Sylhet" /></Field>
        <Field label="Late parcels"><ReportSelect value={f.late} onChange={set('late')}><option value="">Any</option><option value="d3">Not delivered after 3 days</option><option value="d5">Not delivered after 5 days</option><option value="s7">Delivered, money not in after 7 days</option></ReportSelect></Field>
        <Field label="COD amount"><div className="or-range"><input type="number" min="0" value={f.min} onChange={set('min')} placeholder="Min" aria-label="Minimum COD" /><span>–</span><input type="number" min="0" value={f.max} onChange={set('max')} placeholder="Max" aria-label="Maximum COD" /></div></Field>
        <Field label="Tracking / order / customer" className="or-wide"><input value={f.q} onChange={set('q')} placeholder="Tracking, OO-, MC-, name or phone" /></Field>
      </AdvPanel>
      <ErrorBox error={rep.error} onRetry={rep.reload} />
      {d && <>
        <Kpis items={[
          ['Parcels', rows.length, `${rows.filter((r) => !r.manual).length} online · ${rows.filter((r) => r.manual).length} manual`],
          ['COD booked', money(sum(online, (r) => r.cod)), `on ${online.length} parcel${online.length === 1 ? '' : 's'}`],
          ['COD received', money(sum(online, (r) => r.collected)), 'paid into your accounts', 'ok'],
          ['Still with courier', money(sum(withC, (r) => r.cod_remaining)), `${withC.length} parcel${withC.length === 1 ? '' : 's'} · ${withC.filter((r) => pstatus(r) !== 'transit').length} delivered, not paid`, 'warn'],
          ['Courier charges', money(charges), `incl. ${money(sum(rows, (r) => r.return_charge))} return charges`, 'bad'],
          ['Success rate', pct(okN, finished.length), dDays.length ? `avg ${avg(dDays)} days to deliver` : 'no delivery yet', 'ok']]} />
        <div className="card or-compare">
          <b>Courier comparison <span className="muted">— who delivers best and costs least</span></b>
          {compare.length ? <div className="dt-scroll"><table className="or-cmp">
            <thead><tr><th>Courier</th>{['Parcels', 'Delivered', 'Returned', 'Success %', 'Avg days', 'COD booked', 'COD received', 'With courier', 'Charges', 'Cost / parcel'].map((h) => <th key={h} className="r">{h}</th>)}</tr></thead>
            <tbody>{compare.map((c) => <tr key={c.id}><td><b>{c.courier}</b></td><td className="r num">{c.parcels}</td><td className="r num">{c.delivered}</td><td className="r num">{c.returned}</td><td className="r num">{c.success}</td>
              <td className="r num">{c.avg_days === '' ? '—' : c.avg_days}</td><td className="r num">{money(c.cod, false)}</td><td className="r num">{money(c.collected, false)}</td><td className="r num">{money(c.with_courier, false)}</td>
              <td className="r num">{money(c.charges, false)}</td><td className="r num">{money(c.per, false)}</td></tr>)}</tbody>
          </table></div> : <p className="muted">No parcels in this period.</p>}
        </div>
      </>}
      <div className="or-tabbar"><h2>{title}</h2><Tabs tabs={tabs} value={tab} onChange={setTab} /></div>
      <DataTable key={tab} title={`${title} — ${tabs.find((t) => t[0] === tab)[1]}`} loading={rep.loading} rows={table.rows} columns={table.columns}
        empty={<Empty title="No parcels here">Change the period or the filters.</Empty>} />
      <p className="muted">Charges = delivery charge + return charges.<Info>The delivery charge comes from the courier's settlement, or the charge written at booking. Success rate counts delivered parcels against delivered + returned.</Info></p>
    </>
  );
}
