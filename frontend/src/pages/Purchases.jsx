import SerialChips from '../components/SerialChips';
import { PartyHover } from '../components/PartyCard';
import { purchasePricing } from '../lib/purchasePricing';
import PosProductTree, { ProductTreeIcon } from '../components/PosProductTree';
import CameraScanButton from '../components/CameraScanButton';
import { purchaseDetails } from '../lib/purchaseDetails';
import { Pager, DEFAULT_PAGE_SIZE } from '../components/Pager';
import { returnValue } from '../lib/returnValue';
import { useEffect, useRef, useState, Fragment } from 'react';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import { useStore, shopDay } from '../lib/store';
import { api } from '../lib/api';
import { money, qty as fqty, fdate, monthStart, today, splitList, round2, isDecimalUnit, isLifetime, isLifetimeDate, LIFETIME_DATE, periodOf } from '../lib/format';
import DataTable from '../components/DataTable';
import { useApi, PageHead, DateRange, Badge, statusTone, Modal, Btn, ClearFiltersButton, Field, Loading, ErrorBox, useAction, useConfirm, Select, noWheel } from '../components/ui';
import { ProductSearch, PaymentSplit, cleanPays, defaultPay, ReverseDialog } from '../components/widgets';
import { excelPurchases, pdfPurchases, printPurchases } from '../lib/purchaseDocs';
import { exportExcel, exportPdf, printTable } from '../lib/export';
import DateInput from '../components/DateInput';
import ImeiBox, { imeiCounts, phoneProblems, useImeiUsed } from '../components/ImeiBox';
import { isImei, serialsText } from '../lib/imei';

/** Purchase, Purchase Return and Make Purchase — three pages in the menu; mode says which one this is. */
const PURCHASE_PAGES = {
  list: ['Purchase', 'Stock coming in from suppliers. Open a purchase to return items to the supplier.'],
  returns: ['Purchase return', 'Items sent back to suppliers.'],
  new: ['Make purchase', 'Record stock bought from a supplier.']
};
export default function Purchases({ mode = 'list' }) {
  const can = useStore((s) => s.can);
  const nav = useNavigate();
  const tab = mode;
  const [range, setRange] = useState({ from: monthStart(), to: today() });
  // Purchase invoices: newest first, 20 per page by default (20 / 50 / 100 / custom); narrow by supplier and / or dates.
  const [lf, setLf] = useState({ supplier_id: '', from: '', to: '', q: '', page: 1, per: DEFAULT_PAGE_SIZE });
  const list = useApi('purchases.list', lf, [lf.supplier_id, lf.from, lf.to, lf.q, lf.page, lf.per], { skip: tab !== 'list' });
  const rets = useApi('preturns.list', range, [], { skip: tab !== 'returns' });
  const [open, setOpen] = useState(null);
  const [rev, setRev] = useState(null);

  return (
    <>
      <PageHead title={PURCHASE_PAGES[mode][0]} sub={PURCHASE_PAGES[mode][1]}>
        {tab === 'list' && can('purchase') && <Btn kind="primary" onClick={() => nav('/purchase-new')}>+ New purchase</Btn>}
      </PageHead>
      {tab === 'new' ? <NewPurchase onDone={() => nav('/purchases')} /> : (
        <>
          {tab === 'list' ? <PurchaseList list={list} f={lf} setF={setLf} onOpen={setOpen} /> : <div className="filters"><DateRange {...range} onChange={setRange} /></div>}
          {tab === 'list' ? null : (
            <DataTable title="Purchase returns" exportMeta={{ period: periodOf(range.from, range.to) }} sumFilter={(r) => r.status === 'active'} loading={rets.loading} rows={rets.data || []} rowClass={(r) => (r.status === 'cancelled' ? 'dim' : '')}
              columns={[
                { key: 'date', label: 'Date', type: 'date' }, { key: 'return_no', label: 'Return #' }, { key: 'invoice_no', label: 'Purchase' },
                { key: 'supplier_name', label: 'Supplier' }, { key: 'items_text', label: 'Items', className: 'clip' },
                { key: 'total', label: 'Value', type: 'money', sum: true }, { key: 'received', label: 'Money received', type: 'money', sum: true },
                { key: 'status', label: 'Status', render: (r) => <Badge tone={statusTone(r.status)}>{r.status}</Badge> },
                ...(can('cancel') ? [{ key: 'act', label: '', noSort: true, noExport: true, render: (r) => r.status === 'active' && <Btn size="sm" kind="danger" onClick={() => setRev({ type: 'preturn', id: r.id, label: `return ${r.return_no}` })}>Cancel</Btn> }] : [])
              ]} />
          )}
        </>
      )}
      {open && <PurchaseDetail id={open} onClose={() => setOpen(null)} onChanged={() => { list.reload(); rets.reload(); }} />}
      <ReverseDialog open={!!rev} {...(rev || {})} onClose={() => setRev(null)} onDone={() => rets.reload()} />
    </>
  );
}

function PurchaseList({ list, f, setF, onOpen }) {
  const suppliers = useStore((st) => st.suppliers);
  const [sel, setSel] = useState({}); // id -> invoice_no, kept across pages
  const [busy, setBusy] = useState('');
  const d = list.data && !Array.isArray(list.data) ? list.data : { rows: [], total: 0, page: 1, per: f.per || DEFAULT_PAGE_SIZE, sums: {} };
  const ids = Object.keys(sel);
  const allOnPage = d.rows.length > 0 && d.rows.every((r) => sel[r.id]);
  const toggle = (r) => setSel((x) => { const n = { ...x }; if (n[r.id]) delete n[r.id]; else n[r.id] = r.invoice_no; return n; });
  const togglePage = () => setSel((x) => { const n = { ...x }; d.rows.forEach((r) => { if (allOnPage) delete n[r.id]; else n[r.id] = r.invoice_no; }); return n; });
  const set = (patch) => setF({ ...f, ...patch, page: patch.page || 1 });
  // search box: waits until typing stops
  const [q, setQ] = useState(f.q || '');
  useEffect(() => { const t = setTimeout(() => { if (q.trim() !== (f.q || '')) set({ q: q.trim() }); }, 350); return () => clearTimeout(t); }, [q]); // eslint-disable-line react-hooks/exhaustive-deps
  // Nothing ticked: the purchase list itself (every page that matches the filters) as a report.
  const LIST_COLS = [{ key: 'date', label: 'Date', type: 'date' }, { key: 'invoice_no', label: 'Purchase #' }, { key: 'supplier_invoice', label: 'Supplier invoice' }, { key: 'supplier_name', label: 'Supplier' }, { key: 'items_text', label: 'Items' },
    { key: 'total', label: 'Total', type: 'money' }, { key: 'paid', label: 'Paid', type: 'money' }, { key: 'due', label: 'Due at purchase', type: 'money' }, { key: 'due_now', label: 'Due now', type: 'money', value: (r) => r.due_now ?? r.due },
    { key: 'status', label: 'Status', value: (r) => (r.status === 'cancelled' ? 'cancelled' : Number(r.due_now ?? r.due) > 0.004 ? 'due' : 'paid') }];
  const outList = async (kind) => {
    const all = [];
    for (let page = 1; page < 200; page++) {
      const res = await api('purchases.list', { ...f, page, per: 1000 });
      all.push(...res.rows); if (all.length >= res.total || !res.rows.length) break;
    }
    const live = all.filter((r) => r.status !== 'cancelled'), sum = (k) => round2(live.reduce((a, r) => a + (Number(k === 'due_now' ? r.due_now ?? r.due : r[k]) || 0), 0));
    const totals = { total: sum('total'), paid: sum('paid'), due: sum('due'), due_now: sum('due_now') };
    const meta = { period: periodOf(f.from, f.to), filters: [f.supplier_id ? `Supplier: ${(suppliers.find((x) => x.id === f.supplier_id) || {}).name || ''}` : '', f.q ? `Search: "${f.q}"` : ''], isOut: (r) => r.status === 'cancelled' };
    if (kind === 'excel') return exportExcel('Purchases', LIST_COLS, all, totals, meta);
    if (kind === 'pdf') return exportPdf('Purchases', LIST_COLS, all, totals, meta);
    return printTable('Purchases', LIST_COLS, all, totals, meta);
  };
  const out = async (kind) => {
    setBusy(kind);
    try {
      if (!ids.length) { await outList(kind); return; }
      const docs = await purchaseDetails(ids);
      const name = ids.length === 1 ? `purchase-${docs[0].purchase.invoice_no}` : `purchases-${ids.length}-invoices`;
      if (kind === 'excel') await excelPurchases(docs, `${name}.xlsx`);
      else if (kind === 'pdf') await pdfPurchases(docs, `${name}.pdf`);
      else await printPurchases(docs);
    } catch (e) { useStore.getState().toast(e.message, 'err'); } finally { setBusy(''); }
  };

  return (
    <>
      <div className="filters">
        <Field label="Search"><input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Purchase # / supplier invoice / product" aria-label="Search purchases" style={{ minWidth: 240 }} /></Field>
        <Field label="Supplier"><select value={f.supplier_id} onChange={(e) => set({ supplier_id: e.target.value })} aria-label="Filter by supplier" style={{ minWidth: 220 }}>
          <option value="">All suppliers</option>{suppliers.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
        </select></Field>
        <Field label="From"><DateInput value={f.from} onChange={(e) => set({ from: e.target.value })} aria-label="From date" /></Field>
        <Field label="To"><DateInput value={f.to} onChange={(e) => set({ to: e.target.value })} aria-label="To date" /></Field>
        <span className="spacer" />
        <div className="pl-export">
          <span className="muted">{ids.length ? `${ids.length} selected — full invoices` : 'The list, or tick invoices for full invoices'}</span>
          {ids.length > 0 && <button className="link" onClick={() => setSel({})}>Clear</button>}
          <div className="seg">
            <button disabled={!!busy} onClick={() => out('excel')}>{busy === 'excel' ? '…' : 'Excel'}</button>
            <button disabled={!!busy} onClick={() => out('pdf')}>{busy === 'pdf' ? '…' : 'PDF'}</button>
            <button disabled={!!busy} onClick={() => out('print')}>{busy === 'print' ? '…' : 'Print'}</button>
          </div>
        </div>
        <ClearFiltersButton onClick={() => { setQ(''); setF({ supplier_id: '', from: '', to: '', q: '', page: 1, per: f.per }); }} />
      </div>
      <ErrorBox error={list.error} onRetry={list.reload} />
      <div className="dt"><div className="dt-scroll"><table className="pl-table">
        <thead><tr>
          <th style={{ width: 36 }}><input type="checkbox" checked={allOnPage} onChange={togglePage} aria-label="Select all on this page" /></th>
          <th>Date</th><th>Purchase #</th><th>Supplier invoice</th><th>Supplier</th><th>Items</th><th className="r">Total</th><th className="r">Paid</th><th className="r">Due at purchase</th><th className="r">Due now</th><th>Status</th>
        </tr></thead>
        <tbody>{d.rows.map((r) => (
          <tr key={r.id} className={`${r.status === 'cancelled' ? 'dim' : ''} ${sel[r.id] ? 'picked' : ''}`} onClick={() => onOpen(r.id)}>
            <td onClick={(e) => e.stopPropagation()}><input type="checkbox" checked={!!sel[r.id]} onChange={() => toggle(r)} aria-label={`Select ${r.invoice_no}`} /></td>
            <td className="nowrap">{fdate(r.date)}</td><td>{r.invoice_no}</td><td>{r.supplier_invoice || <span className="muted">—</span>}</td><td>{r.supplier_name || '—'}</td><td className="clip">{r.items_text}</td>
            <td className="r num">{money(r.total, false)}</td><td className="r num">{money(r.paid, false)}</td><td className="r num">{money(r.due, false)}</td><td className="r num">{money(r.due_now ?? r.due, false)}</td>
            <td>{r.status === 'cancelled' ? <Badge tone="bad">Cancelled</Badge> : Number(r.due_now ?? r.due) > 0.004 ? <Badge tone="warn">Due</Badge> : <Badge tone="ok">Paid</Badge>}</td>
          </tr>
        ))}</tbody>
        {d.total > 0 && <tfoot><tr><td /><td colSpan={5}><b>Total of {d.total} purchase{d.total === 1 ? '' : 's'}</b> <span className="muted">(cancelled not counted)</span></td>
          <td className="r num"><b>{money(d.sums.total, false)}</b></td><td className="r num"><b>{money(d.sums.paid, false)}</b></td><td className="r num"><b>{money(d.sums.due, false)}</b></td><td className="r num"><b>{money(d.sums.due_now ?? d.sums.due, false)}</b></td><td /></tr></tfoot>}
      </table>
      {list.loading && !d.rows.length && <Loading />}
      {!list.loading && !d.rows.length && <div className="empty"><b>No purchases found</b><div>{f.supplier_id || f.from || f.to ? 'Change the supplier or dates.' : 'Record your first purchase with + New purchase.'}</div></div>}
      </div>
      <Pager page={d.page - 1} pageSize={d.per} total={d.total} label="purchases" onPage={(n) => set({ page: n + 1 })} onPageSize={(n) => set({ per: n })} />
      </div>
    </>
  );
}

function NewPurchase({ onDone }) {
  const location = useLocation();
  const [clearedLocation, setClearedLocation] = useState(null);
  const [formVersion, setFormVersion] = useState(0);
  const po = clearedLocation === location.key ? null : location.state?.po || null;
  return <PurchaseEntry key={location.key + ":" + formVersion} po={po} onDone={onDone} onClear={() => {
    setClearedLocation(location.key);
    setFormVersion((current) => current + 1);
  }} />;
}

function PurchaseEntry({ onDone, onClear, po }) {
  const { suppliers, products, categories, brands, refresh, toast } = useStore();
  const [supplier, setSupplier] = useState(po?.supplier_id || '');
  const [date, setDate] = useState(() => shopDay(0)); // the shop's date (server), not this computer's clock
  const [lines, setLines] = useState(() => (po ? po.items.filter((i) => products.some((p) => p.id === i.product_id)).map((i) => {
    const p = products.find((x) => x.id === i.product_id);
    const serial = !p.service && p.has_warranty && p.warranty_type === 'serial';
    return { product_id: p.id, qty: serial ? 0 : i.qty, cost: Number(i.cost) > 0 ? i.cost : (p.cost_price || ''), costTyped: Number(i.cost) > 0, sale: p.sale_price || '', whole: p.wholesale_price || '', serials: [], fromOrder: true, ...(isImei(p) ? { phones: [] } : {}) };
  }) : []));
  const [treeOpen, setTreeOpen] = useState(false);
  const [openId, setOpenId] = useState(''); // the line whose serial box is expanded
  const [discount, setDiscount] = useState('');
  const [pays, setPays] = useState(() => defaultPay(''));
  const [payPrevious, setPayPrevious] = useState(false);
  const [previousPays, setPreviousPays] = useState(() => defaultPay(''));
  const canPayPrevious = useStore((st) => st.can('suppliers') && st.apiCapabilities?.purchaseDuePayment === true);
  const [note, setNote] = useState('');
  const [supInv, setSupInv] = useState(''); // the supplier's own invoice / bill number
  const [confirmDlg, ask] = useConfirm();
  const [tried, setTried] = useState(false);
  const [needSupplier, setNeedSupplier] = useState(false);
  const [busy, run] = useAction();
  const saving = useRef(false);
  const supplierRef = useRef();
  const itemsScrollRef = useRef();
  const pendingSerials = useRef(new Set());
  const pmap = Object.fromEntries(products.map((p) => [p.id, p]));
  const isSerial = (p) => !!p && !p.service && p.has_warranty && p.warranty_type === 'serial';
  const sup = suppliers.find((x) => x.id === supplier);
  const canCost = useStore((st) => st.can('cost'));
  const [lastBuy, setLastBuy] = useState({}); // product_id -> last purchase { cost, date, supplier, invoice_no } | null
  const [supPrices, setSupPrices] = useState({}); // product_id -> [{supplier_id, supplier, last_cost, last_date}] (cheapest first)
  const loadLastBuy = (id) => {
    if (lastBuy[id] !== undefined) return;
    api('supplier.prices', { product_id: id }).then((rows) => setSupPrices((m) => ({ ...m, [id]: rows.slice().sort((a, b) => a.last_cost - b.last_cost) }))).catch(() => {});
    api('product.history', { product_id: id }).then((h) => {
      const lp = h.last_purchase || null;
      setLastBuy((m) => ({ ...m, [id]: lp }));
      // start from the price paid last time, unless the cost was already typed
      if (lp && lp.cost > 0) setLines((ls) => ls.map((l) => (l.product_id === id && !l.costTyped ? { ...l, cost: lp.cost } : l)));
    }).catch(() => setLastBuy((m) => ({ ...m, [id]: null })));
  };

  // Lines filled in from a purchase order: load the last purchase prices and supplier prices once.
  useEffect(() => { if (po) lines.forEach((l) => loadLastBuy(l.product_id)); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Cash is pre-selected once accounts are loaded; the amount stays empty (= buy on credit) until typed.
  const accCount = useStore((st) => st.accounts.length);
  useEffect(() => { if (!pays.length) setPays(defaultPay('')); }, [accCount]); // eslint-disable-line react-hooks/exhaustive-deps

  // Clicking anywhere outside the open line collapses it once its serials are entered.
  useEffect(() => {
    const close = (e) => {
      if (!openId) return;
      const inside = e.target.closest?.(`[data-line="${openId}"]`);
      const line = lines.find((l) => l.product_id === openId);
      if (!inside && (!line || !isSerial(pmap[openId]) || line.serials.length)) setOpenId('');
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  });

  const add = (p) => {
    if (lines.some((l) => l.product_id === p.id)) { setOpenId(p.id); return; }
    setLines([...lines, { product_id: p.id, qty: isSerial(p) ? 0 : 1, cost: p.cost_price || '', sale: p.sale_price || '', whole: p.wholesale_price || '', serials: [], ...(isImei(p) ? { phones: [] } : {}) }]);
    if (itemsScrollRef.current) itemsScrollRef.current.scrollTop = 0;
    loadLastBuy(p.id);
    setOpenId(isSerial(p) && !isImei(p) ? p.id : ''); // a phone's IMEI box is always open
  };
  const upd = (id, patch) => setLines((ls) => ls.map((l) => (l.product_id === id ? { ...l, ...patch } : l)));
  const remove = (id) => { setLines((ls) => ls.filter((l) => l.product_id !== id)); if (openId === id) setOpenId(''); };

  // Serials: one per Enter (barcode scanners send Enter after each code). Pasting a list adds them all.
  const allSerials = new Set(lines.flatMap((l) => l.serials.map((x) => x.toLowerCase())));
  const addSerials = async (id, text) => {
    const list = String(text).split(/[\n,;\t]+/).map((x) => x.trim()).filter(Boolean);
    if (!list.length) return true;
    const fresh = [], seen = new Set([...allSerials, ...pendingSerials.current]);
    for (const x of list) {
      if (seen.has(x.toLowerCase())) { toast(`Serial ${x} is already in this purchase`, 'err'); continue; }
      seen.add(x.toLowerCase()); fresh.push(x);
    }
    if (!fresh.length) return;
    fresh.forEach((serial) => pendingSerials.current.add(serial.toLowerCase()));
    try {
      const checked = await api('purchase.check_serials', { product_id: id, serials: fresh });
      const accepted = checked.filter((row) => !row.error).map((row) => row.serial);
      const conflicts = checked.filter((row) => row.error);
      if (conflicts.length) toast(conflicts.map((row) => row.error).join(' '), 'err');
      if (accepted.length) setLines((ls) => ls.map((l) => {
        if (l.product_id !== id) return l;
        const serials = [...l.serials, ...accepted];
        return { ...l, serials, qty: serials.length };
      }));
    } catch (error) {
      toast('Could not check serial numbers. Please scan again. ' + error.message, 'err');
    } finally {
      fresh.forEach((serial) => pendingSerials.current.delete(serial.toLowerCase()));
    }
  };
  // Phones ("IMEI (mobile)"): the IMEI box keeps { a: IMEI 1, b: IMEI 2 } per phone; IMEI 1 is the serial number.
  const setPhones = (id, phones) => upd(id, { phones, serials: phones.map((x) => x.a.trim()).filter(Boolean), qty: phones.length });
  const phoneLines = lines.filter((l) => l.phones);
  const imeiCount = imeiCounts(phoneLines.map((l) => l.phones));
  const imeiUsed = useImeiUsed([...imeiCount.keys()]);
  const imeiBad = phoneLines.reduce((n, l, li) => n + phoneProblems(l.phones, imeiCount, imeiUsed, undefined, li), 0);
  const dropSerial = (id, sn) => setLines((ls) => ls.map((l) => (l.product_id === id ? { ...l, serials: l.serials.filter((x) => x !== sn), qty: l.serials.length - 1 } : l)));

  // Display new entries first while keeping the discount allocation and saved order stable.
  const indexedLines = lines.map((line, index) => ({ line, index }));
  const displayLines = indexedLines.filter(({ line }) => !line.fromOrder).reverse()
    .concat(indexedLines.filter(({ line }) => line.fromOrder));
  const pricing = purchasePricing(lines, discount);
  const sub = pricing.subtotal, total = pricing.total;
  const paid = round2(cleanPays(pays).reduce((a, p) => a + p.amount, 0));
  const due = round2(Math.max(total - paid, 0));
  const prev = Number(sup?.balance) || 0; // > 0: you owe the supplier, < 0: supplier owes you (advance)
  useEffect(() => {
    if (!sup || prev <= 0.004 || !canPayPrevious) { setPayPrevious(false); setPreviousPays(defaultPay('')); }
  }, [supplier, prev, canPayPrevious]);
  const previousPayments = cleanPays(previousPays).map((p) => ({...p, amount: round2(p.amount)})).filter((p) => p.amount > 0);
  const previousPaid = payPrevious && canPayPrevious && prev > 0.004 ? round2(previousPayments.reduce((a, p) => a + p.amount, 0)) : 0;
  const after = round2(prev + total - paid - previousPaid);

  const bad = (l) => ({
    cost: !Number.isFinite(Number(l.cost)) || !(Number(l.cost) > 0) || Math.abs(Number(l.cost)-Math.round(Number(l.cost)*10000)/10000)>Number.EPSILON*Math.max(1,Math.abs(Number(l.cost)))*4 || Math.round(Number(l.cost)*10000)<=0,
    sale: !(Number(l.sale) > 0) && !(Number(pmap[l.product_id]?.sale_price) > 0),
    qty: !(Number(l.qty) > 0)
  });
  const firstBad = lines.find((l) => Object.values(bad(l)).some(Boolean));

  const save = async () => {
    if (saving.current) return;
    if (pendingSerials.current.size) return toast('Wait for the serial numbers to finish checking.', 'err');
    setTried(true);
    if (!supplier) { setNeedSupplier(true); supplierRef.current?.focus(); return toast('Select a supplier first', 'err'); }
    if (firstBad) {
      const p = pmap[firstBad.product_id], b = bad(firstBad);
      if (b.cost) return toast(`Enter a positive unit cost for ${p.name}, with at most 4 decimal places (minimum 0.0001).`, 'err');
      if (isSerial(p) && !isImei(p) && b.qty) setOpenId(p.id);
      return toast(b.qty ? (isImei(p) ? `Add the IMEIs of every ${p.name}` : isSerial(p) ? `Scan the serial numbers for ${p.name}` : `Enter the quantity for ${p.name}`) : `Enter the unit cost and retail price for ${p.name}`, 'err');
    }
    if (imeiBad) return toast(`Fix ${imeiBad} IMEI problem${imeiBad === 1 ? '' : 's'} first (shown in red)`, 'err');
    if (!pricing.valid) return toast(pricing.error, 'err');
    if (paid > total + 0.004) return toast(`Paid (${money(paid, false)}) is more than the purchase total (${money(total, false)})`, 'err');
    if (payPrevious && canPayPrevious && prev > 0.004) {
      if (previousPays.some((p) => !Number.isFinite(Number(p.amount)) || Number(p.amount) < 0)) return toast('Enter a valid previous due payment amount', 'err');
      if (previousPaid > Math.max(prev, 0) + 0.004) return toast('Previous due payment cannot exceed the previous due. Refresh the supplier balance if needed.', 'err');
    }
    const payload = {
      ...(previousPaid > 0 ? {previous_due_payments: previousPayments, expected_previous_due: prev} : {}),
      supplier_id: supplier, date, discount: Number(discount) || 0, note, supplier_invoice: supInv.trim(), payments: cleanPays(pays), ...(po ? { po_id: po.id } : {}),
      items: lines.map((l) => ({ product_id: l.product_id, qty: Number(l.qty), cost: Number(l.cost), sale_price: l.sale === '' ? '' : Number(l.sale), wholesale_price: l.whole === '' ? '' : Number(l.whole), serials: l.serials.join('\n'), ...(l.phones ? { imei2: Object.fromEntries(l.phones.map((x) => [x.a.trim(), x.b.trim()])) } : {}), supplier_warranty_expiry:l.supplier_warranty_expiry || '', supplier_warranty_start: l.start || '' }))
    };
    saving.current = true;
    try {
      await run(async () => {
        try { return await api('purchase.create', payload); }
        catch (e) {
          // the same supplier invoice was entered before: probably a double entry — ask first
          if (!/^DUPLICATE_SUPPLIER_INVOICE:/.test(e.message)) throw e;
          const yes = await ask({ title: 'Supplier invoice already entered', message: `${e.message.replace(/^DUPLICATE_SUPPLIER_INVOICE:\s*/, '')} Save this purchase anyway?`, confirmLabel: 'Save anyway', cancelLabel: 'Go back' });
          if (!yes) { const stop = new Error('Not saved'); stop.quiet = true; throw stop; }
          return api('purchase.create', { ...payload, allow_duplicate_invoice: true });
        }
      }, due > 0 ? `Purchase saved — ${money(due)} added to ${sup.name}'s payable` : 'Purchase saved — stock updated');
      // Once committed, leave the form even if the following list refresh fails.
      // Keeping it editable would invite a second purchase after a successful save.
      onDone();
      await refresh('products', 'suppliers').catch(() => toast('Purchase saved. Reload the page to refresh stock and supplier balances.', 'err'));
    } finally { saving.current = false; }
  };
  const blockSearch = () => { setNeedSupplier(true); supplierRef.current?.focus(); };

  return (
    <>
      {po && (
        <div className="po-receive-bar purchase-receive-banner" role="status">
          <span>Receiving purchase order <b>{po.po_no}</b> from <b>{po.supplier_name}</b> — change quantities and costs to what actually arrived{lines.some((l) => !l.qty) ? ', scan the serial numbers' : ''}. Saving this purchase marks the order Received.</span>
        </div>
      )}
      <div className={treeOpen ? "purchase-workspace tree-open" : "purchase-workspace"}>
        <div className="card purchase-items-toolbar">
          <div className="purchase-item-count field-label" role="status">{lines.length} {lines.length === 1 ? 'item' : 'items'}</div>
          <div className="purchase-search-row">
            <Btn id="purchase-tree-toggle" type="button" className="pos-tree-toggle" aria-expanded={treeOpen}
              aria-controls="purchase-product-tree" onClick={() => setTreeOpen((open) => !open)}>
              <ProductTreeIcon /> Tree view
            </Btn>
            {supplier
              ? <ProductSearch camera onPick={add} noServices visibleRows={6} placeholder="Scan or search the product you received" />
              : <div className="psearch camera-field">
                  <input readOnly value="" placeholder="Select a supplier first, then search products" onFocus={blockSearch} onMouseDown={blockSearch} aria-label="Search product (select a supplier first)" className={needSupplier ? 'invalid' : ''} />
                  <CameraScanButton disabled onScan={()=>{}} label="Select a supplier before scanning a product"/>
                  {needSupplier && <div className="pur-warn" role="alert">Please select the supplier on the right before adding products.</div>}
                </div>}
          </div>
        </div>
        <div className="pos-tree-panel purchase-tree-panel" inert={treeOpen ? undefined : ''} aria-hidden={!treeOpen}>
          <PosProductTree id="purchase-product-tree" products={products.filter((p) => !p.service)} categories={categories} brands={brands}
            onPick={(product) => supplier ? add(product) : blockSearch()} onClose={() => {
              setTreeOpen(false);
              document.getElementById('purchase-tree-toggle')?.focus();
            }} />
        </div>
        <div className="dt purchase-items-panel"><div className="dt-scroll purchase-items-scroll" ref={itemsScrollRef}><table className="pur-table">
          <thead><tr><th scope="col" className="pur-line-number" aria-label="Item number">#</th><th>Product</th><th style={{ width: 66 }} className="r">Qty</th><th style={{ width: 92 }} className="r">Unit cost <span className="req">*</span></th><th style={{ width: 92 }} className="r">Retail price <span className="req">*</span></th><th style={{ width: 92 }} className="r">Wholesale</th><th className="r" style={{ width: 78 }}>Amount</th><th style={{ width: 34 }} /></tr></thead>
          {displayLines.map(({ line: l, index: pricingIndex }, rowIndex) => {
            const p = pmap[l.product_id], b = bad(l), serial = isSerial(p), phone = !!l.phones, open = serial && !phone && openId === l.product_id;
            return (
              <tbody key={l.product_id} data-line={l.product_id} className={`pur-line ${open ? 'open' : ''}`}>
                <tr onClick={() => serial && !phone && setOpenId(l.product_id)} className={serial && !phone ? 'clickable' : ''}>
                  <td className="pur-line-number">{rowIndex + 1}</td>
                  <td className="pur-product"><b className="pur-product-name">{p?.name}</b>
                    {(() => {
                      const lp = lastBuy[l.product_id];
                      if (lp === undefined) return <div className="last-buy muted">Last purchase: …</div>;
                      if (!lp) return <div className="last-buy muted">First purchase of this product</div>;
                      return <div className="last-buy" title={lp.invoice_no}>
                        <div>Last purchase <b>{money(lp.cost)}</b>
                          {Number(l.cost) > 0 && Math.abs(Number(l.cost) - lp.cost) > 0.004 && <span className={Number(l.cost) > lp.cost ? 'chg up' : 'chg down'} title={Number(l.cost) > lp.cost ? 'Costlier than last time' : 'Cheaper than last time'}>{Number(l.cost) > lp.cost ? '▲' : '▼'}&nbsp;{money(Math.abs(Number(l.cost) - lp.cost), false)}</span>}
                        </div>
                        <small>{fdate(lp.date)}{lp.supplier ? ` · ${lp.supplier}` : ''} · {fqty(lp.qty, p?.unit)}</small>
                        {(() => {
                          const sp = supPrices[l.product_id] || [];
                          if (sp.length < 2) return null;
                          const best = sp[0], mine = sp.find((r) => r.supplier_id === supplier);
                          return <small className="sup-compare" title={sp.map((r) => `${r.supplier}: ${money(r.last_cost, false)} (${fdate(r.last_date)})`).join('\n')}>
                            <span className="best">★ Cheapest: {best.supplier} {money(best.last_cost, false)}</span>
                            {mine && mine !== best && <span>This supplier last: {money(mine.last_cost, false)}</span>}
                            <span>{sp.length} suppliers</span>
                          </small>;
                        })()}
                      </div>;
                    })()}
                    <div className="muted" style={{ fontSize: 12 }}>in stock {fqty(p?.stock, p?.unit)} · per {p?.unit}
                      {phone && <> · <span className="imei-tag">IMEI (mobile)</span></>}
                      {serial && !phone && !open && <> · <span className={l.serials.length ? 'sn-count' : 'sn-count bad'}>{l.serials.length ? `${l.serials.length} serial${l.serials.length === 1 ? '' : 's'} — click to edit` : 'serials missing'}</span></>}
                    </div>
                    {p?.has_warranty && <SupplierWarranty product={p} start={l.start} value={l.supplier_warranty_expiry}
                      onChange={(start, expiry) => upd(l.product_id, { start, supplier_warranty_expiry: expiry })} />}
                  </td>
                  <td data-label="Qty"><input type="number" min="0" step={isDecimalUnit(p?.unit) ? 'any' : 1} value={l.qty} readOnly={serial} title={phone ? 'Counted from the IMEI rows' : serial ? 'Counted from the serial numbers' : undefined}
                    className={`${serial ? 'readonly-qty' : ''} ${tried && b.qty ? 'invalid' : ''}`} onChange={(e) => upd(l.product_id, { qty: e.target.value })} onWheel={noWheel} aria-label={`Quantity of ${p?.name}`} /></td>
                  <td data-label="Unit cost"><input type="number" min="0" step="any" value={l.cost} onChange={(e) => upd(l.product_id, { cost: e.target.value, costTyped: true })} aria-label={`Unit cost for ${p?.name}`} className={tried && b.cost ? 'invalid' : ''} />
                    {(() => {
                      // The product cost after this purchase: weighted average of the stock on hand and this purchase.
                      const valuation = p?.purchase_valuation, q = Number(l.qty), c = Number(l.cost);
                      if (!canCost || !valuation || !pricing.valid || !(c > 0) || !(q > 0)) return null;
                      const { qty: st, value: held } = valuation;
                      const incoming = pricing.lineCosts[pricingIndex];
                      const next = Math.round((held + incoming) / (st + q) * 10000) / 10000;
                      return <small className="avg-next" title={`Shop-wide average after this purchase: (${money(held, false, 4)} held cost + ${money(incoming, false)} net received cost) ÷ ${fqty(st + q)}`}>New avg <b>{money(Math.round(next * 100) / 100, false)}</b>{st > 0 && <span className="muted">now {money(held / st, false)}</span>}</small>;
                    })()}
                  </td>
                  <td data-label="Retail price"><input type="number" min="0" step="any" value={l.sale} onChange={(e) => upd(l.product_id, { sale: e.target.value })} aria-label={`Retail price for ${p?.name}`} className={tried && b.sale ? 'invalid' : ''} placeholder="Retail" />
                    {Number(l.cost) > 0 && Number(l.sale) > 0 && <small className={Number(l.sale) < Number(l.cost) ? 'margin bad' : 'margin'}>{Math.round(((l.sale - l.cost) / l.cost) * 100)}% margin</small>}</td>
                  <td data-label="Wholesale"><input type="number" min="0" step="any" value={l.whole} onChange={(e) => upd(l.product_id, { whole: e.target.value })} aria-label={`Wholesale price for ${p?.name}`} placeholder="—" /></td>
                  <td className="r num" data-label="Amount">{money((Number(l.qty) || 0) * (Number(l.cost) || 0), false)}</td>
                  <td className="pur-remove"><button type="button" className="x" onClick={(e) => { e.stopPropagation(); remove(l.product_id); }} aria-label={`Remove ${p?.name}`}>×</button></td>
                </tr>
                {phone && (
                  <tr className="imei-tr"><td colSpan={8}>
                    <ImeiBox name={p?.name} phones={l.phones} onChange={(v) => setPhones(l.product_id, v)} counts={imeiCount} used={imeiUsed} li={phoneLines.indexOf(l)} autoFocus />
                  </td></tr>
                )}
                {open && (
                  <tr className="sn-row"><td colSpan={8}>
                    <div className="sn-box">
                      <div className="sn-head"><b>Serial numbers</b><span className="muted">Scan with the barcode scanner, or type and press Enter. Quantity is counted automatically.</span><span className="sn-total">{l.serials.length} entered</span></div>
                      <div className="sn-chips">
                        {l.serials.map((sn) => (
                          <span className="sn-chip" key={sn}>{sn}<button type="button" onClick={() => dropSerial(l.product_id, sn)} aria-label={`Remove serial ${sn}`}>×</button></span>
                        ))}
                      </div>
                      <div className="sn-scan-row">
                        <CameraScanButton label={`Scan serial for ${p?.name} with camera`} title="Scan purchase serial" onScan={code=>addSerials(l.product_id, code)}/>
                        <input className="sn-input" autoFocus placeholder={l.serials.length ? 'Next serial…' : 'Scan or type serial, then Enter'} aria-label={`Add serial for ${p?.name}`}
                          onKeyDown={(e) => {
                            // Keep scanner Alt+digit sequences out of global navigation.
                            if (e.altKey && /^[0-9]$/.test(e.key)) e.stopPropagation();
                            if (e.key === 'Enter' || e.key === 'Tab') {
                              if (!e.currentTarget.value.trim()) return;
                              e.preventDefault();
                              const serial = e.currentTarget.value;
                              e.currentTarget.value = '';
                              addSerials(l.product_id, serial);
                            } else if (e.key === 'Backspace' && !e.currentTarget.value && l.serials.length) dropSerial(l.product_id, l.serials[l.serials.length - 1]);
                          }}
                          onPaste={(e) => { const t = e.clipboardData.getData('text'); if (/[\n,;\t]/.test(t)) { e.preventDefault(); addSerials(l.product_id, t); } }} />
                      </div>
                    </div>
                  </td></tr>
                )}
              </tbody>
            );
          })}
        </table>{!lines.length && <div className="empty"><b>No items yet</b><div>{supplier ? 'Search above to add products. For serial-tracked items, scan every serial.' : 'Select the supplier first, then add products.'}</div></div>}</div></div>
        <div className="card purchase-workspace-payment">
          <div className="form">
            <Field label={<>Supplier <span className="req">*</span></>} wide error={needSupplier && !supplier ? 'Select the supplier you are buying from' : undefined}>
              <PartyHover kind="supplier" id={supplier} className="block" focus={false}>
                <select ref={supplierRef} value={supplier} onChange={(e) => { setSupplier(e.target.value); setNeedSupplier(false); setPayPrevious(false); setPreviousPays(defaultPay('')); }} aria-label="Supplier" className={needSupplier && !supplier ? 'invalid' : ''}>
                  <option value="">Select a supplier…</option>
                  {suppliers.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </select>
              </PartyHover>
            </Field>
            {sup && prev !== 0 && (
              <div className={`wide sup-bal ${prev > 0 ? 'owe' : 'adv'}`}>
                <span>{prev > 0 ? 'Previous due to this supplier' : 'Advance with this supplier (they owe you)'}</span>
                <b>{money(Math.abs(prev))}</b>
              </div>
            )}
            {sup && prev === 0 && <div className="wide sup-bal clear"><span>No previous balance with this supplier</span></div>}
            {sup && prev > 0 && canPayPrevious && <div className="wide">
              <label className="check"><input type="checkbox" checked={payPrevious} onChange={(e) => { setPayPrevious(e.target.checked); setPreviousPays(defaultPay('')); }} /> Make due payment to the supplier</label>
              {payPrevious && <div className="previous-due-payment" style={{ marginTop: 10 }}>
                <PaymentSplit value={previousPays} onChange={setPreviousPays} total={prev} label="Pay previous due (optional)" />
                <p className="muted" style={{fontSize:12,marginTop:6}}>Saved with this purchase as a separate supplier payment. Leave blank to keep the previous due unchanged.</p>
              </div>}
            </div>}
            {sup && <div className="wide"><button type="button" className="link" onClick={() => refresh('suppliers').catch(() => toast('Could not refresh supplier balance', 'err'))}>Refresh supplier balance</button></div>}
            <Field label="Purchase date"><DateInput value={date} onChange={(e) => setDate(e.target.value)} /></Field>
            <Field label="Discount"><input type="number" min="0" step="any" value={discount} onChange={(e) => setDiscount(e.target.value)} /></Field>
          </div>
          <div className="totals" style={{ margin: '14px 0' }}>
            <span>Subtotal</span><b className="num">{money(sub, false)}</b>
            <span>Total</span><span className="grand">{pricing.valid ? money(total) : '—'}</span>
          </div>
          {!pricing.valid && <p className="errbox" role="alert">{pricing.error}</p>}
          <PaymentSplit value={pays} onChange={setPays} total={total} label="Pay supplier now (leave the amount empty to buy on credit)" />
          <div className="totals" style={{ marginTop: 10 }}>
            <span>Paid now</span><b className="num">{money(paid, false)}</b>
            <span>Due on this purchase</span><span className="due num">{money(due)}</span>
            {sup && <>
              <span>Previous balance</span><span className="num">{prev < 0 ? `-${money(-prev, false)}` : money(prev, false)}</span>
              {previousPaid > 0 && <><span>Previous due payment</span><span className="num">{money(previousPaid, false)}</span><span>Previous due remaining</span><span className="num">{money(Math.max(prev - previousPaid, 0), false)}</span></>}
              <span><b>{after >= 0 ? 'Total payable to supplier' : 'Advance left with supplier'}</b></span><b className="num" style={{ color: after > 0 ? 'var(--bad)' : 'var(--ok)' }}>{money(Math.abs(after))}</b>
            </>}
          </div>
          <Field label="Supplier invoice no." wide hint="The number printed on the supplier's bill — search for it later in Purchases or Advanced search."><input value={supInv} maxLength={60} onChange={(e) => setSupInv(e.target.value)} placeholder="e.g. INV-2026-0457" /></Field>
          <Field label="Note" wide><input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Anything to remember about this purchase" /></Field>
          {confirmDlg}
          {imeiBad > 0 && <p className="imei-warn" role="alert">{imeiBad} IMEI problem{imeiBad === 1 ? '' : 's'} — fix the red boxes before saving.</p>}
          <Btn kind="primary" size="lg" style={{ width: '100%', marginTop: 14 }} busy={busy} disabled={!lines.length || imeiBad > 0} onClick={save}>{imeiBad ? `Save purchase — fix ${imeiBad} IMEI${imeiBad === 1 ? '' : 's'} first` : 'Save purchase'}</Btn>
          <Btn style={{ width: "100%", marginTop: 8 }} disabled={busy} onClick={async () => {
            if (saving.current) return;
            if (await ask({ title: "Clear this purchase?", message: "The unsaved products, supplier, payments and notes will be cleared.", confirmLabel: "Clear purchase" })) onClear();
          }}>Clear purchase</Btn>
        </div>
      </div>
    </>
  );
}

export function PurchaseDetail({ id, onClose, onChanged }) {
  const can = useStore((s) => s.can);
  const { data, loading, error, reload } = useApi('purchase.detail', { id });
  const [ret, setRet] = useState(false);
  const [rev, setRev] = useState(false);
  const [warranty, setWarranty] = useState(null);
  const [editing, setEditing] = useState(false);
  const p = data?.purchase;
  return (
    <Modal open onClose={onClose} size="lg" title={p ? `Purchase ${p.invoice_no}` : 'Purchase'}
      footer={p && <>
        <div className="seg">
          <button onClick={() => excelPurchases([data], `purchase-${p.invoice_no}.xlsx`)}>Excel</button>
          <button onClick={() => pdfPurchases([data], `purchase-${p.invoice_no}.pdf`)}>PDF</button>
          <button onClick={() => printPurchases([data])}>Print</button>
        </div>
        {p.status === 'active' && <Link className="btn btn-ghost" to={`/barcodes?purchase=${p.id}`}>Print barcode labels</Link>}
        <span className="spacer" />
        {p.status === 'active' && /^BB-/.test(p.invoice_no || '') && <span className="muted" style={{ fontSize: 12.5 }}>Bought back from a customer — open it in <b>Sales → Buy Back</b> to print or cancel.</span>}
        {p.status === 'active' && !/^BB-/.test(p.invoice_no || '') && <>{can('cancel') && <Btn kind="danger" onClick={() => setRev(true)}>Cancel purchase</Btn>}{can('cancel') && can('purchase') && <Btn kind="primary" onClick={() => setEditing(true)} title="Change items, costs, payments or the supplier — the purchase keeps its number">✎ Edit</Btn>}<Btn onClick={() => setRet(true)}>Return to supplier</Btn></>}
      </>}>
      {loading && <Loading />}<ErrorBox error={error} onRetry={reload} />
      {p && <>
        {p.status === 'cancelled' && <div className="errbox">Cancelled — {p.cancel_reason}</div>}
        <div className="kv">
          <div><span>Date</span><b>{fdate(p.date)}</b></div><div><span>Supplier</span><b>{p.supplier_name || '—'}</b></div>
          <div><span>Supplier invoice</span><b>{p.supplier_invoice || '—'}</b></div>
          {p.note && <div><span>Note</span><b>{p.note}</b></div>}
          <div><span>Total</span><b>{money(p.total)}</b></div><div><span>Paid</span><b>{money(p.paid)}</b></div><div><span>Due at purchase</span><b>{money(p.due)}</b></div><div><span>Due now</span><b>{money(p.due_now ?? p.due)}</b></div>
          <div><span>Entered by</span><b>{p.user}</b></div>
          {data.supplier && <div><span>Supplier phone</span><b>{splitList(data.supplier.phones || '').join(', ') || '—'}</b></div>}
          {data.supplier?.address && <div><span>Supplier address</span><b>{data.supplier.address}</b></div>}
        </div>
        <div className="dt" style={{ marginTop: 14 }}><div className="dt-scroll"><table className="pd-items">
          <thead><tr><th>Item</th><th>Unit</th><th className="r">Qty</th><th className="r">Purchase price</th><th className="r">Amount</th></tr></thead>
          <tbody>{data.items.map((i) => {
            const serials = splitList(String(i.serials || '').replace(/\n/g, ','));
            return (
              <Fragment key={i.id}>
                <tr className={serials.length ? 'pd-has-sn' : ''}>
                  <td className="pd-name"><b>{i.name}</b>{i.description && i.description !== i.name && <div className="muted pd-desc">{i.description}</div>}
                    {(i.has_warranty || i.supplier_warranty_expiry) && <div className="pd-warranty"><span className="muted">Supplier warranty: {i.supplier_warranty_expiry ? supDate(i.supplier_warranty_expiry) : 'Not set'}</span>{p.status === 'active' && can('purchase') && !i.supplier_warranty_expiry && <button className="link" onClick={() => setWarranty(i)}>Set supplier warranty</button>}</div>}
                  </td>
                  <td>{i.unit}</td><td className="r num">{fqty(i.qty, i.unit)}</td><td className="r num">{money(i.cost, false)}</td><td className="r num">{money(i.total, false)}</td>
                </tr>
                {serials.length > 0 && (
                  <tr className="pd-sn-row"><td colSpan={5}>
                    <div className="pd-sn-head"><b>{serials.some((x) => data.imei2?.[x]) ? 'IMEI 1 / IMEI 2' : 'Serial numbers'}</b><span className="muted">{serials.length}</span></div>
                    <div className="pd-sn" tabIndex={0} role="group" aria-label={`Serial numbers of ${i.name}`}>{serials.map((x) => <span key={x} className="sn-chip ro">{serialsText([x], data.imei2)}</span>)}</div>
                  </td></tr>
                )}
              </Fragment>
            );
          })}</tbody>
        </table></div></div>
        {data.rebates?.length > 0 && <p className="rb-line">Supplier rebate received: <b>{money(data.rebates.reduce((a, r) => a + r.amount, 0))}</b> <span className="muted">({data.rebates.map((r) => `${r.ref_no} · ${r.kind_label} · ${fdate(r.date)}`).join(', ')})</span></p>}
        {data.returns.length > 0 && <p className="muted">Returns: {data.returns.map((r) => `${r.return_no} (${money(r.total, false)}, ${r.status})`).join(', ')}</p>}
      </>}
      {ret && <PReturnForm detail={data} onClose={() => setRet(false)} onDone={() => { setRet(false); reload(); onChanged(); }} />}
      {editing && <EditPurchase detail={data} onClose={() => setEditing(false)} onDone={() => {
        setEditing(false); onClose(); onChanged();
        useStore.getState().refresh("products", "suppliers").catch(() => useStore.getState().toast("Purchase saved. Reload to refresh product prices and supplier balances.", "err"));
      }} /> }
      {warranty && <SupplierWarrantyForm item={warranty} onClose={()=>setWarranty(null)} onDone={()=>{setWarranty(null);reload();onChanged();}}/>}
      <ReverseDialog open={rev} type="purchase" id={p?.id} label={`purchase ${p?.invoice_no}`} onClose={() => setRev(false)} onDone={() => { reload(); onChanged(); }} />
    </Modal>
  );
}

/** Edit a purchase: same number, date and entry user; stock, serials, payments and the supplier's due are corrected. */
function EditPurchase({ detail, onClose, onDone }) {
  const { suppliers, products, user } = useStore();
  const p = detail.purchase;
  const pays0 = (Array.isArray(p.payments) ? p.payments : (() => { try { return JSON.parse(p.payments); } catch { return []; } })()).map((x) => ({ account_id: x.account_id, amount: String(x.amount) }));
  const isSerial = (pr) => !!pr && !pr.service && pr.has_warranty && pr.warranty_type === 'serial';
  const [supplier, setSupplier] = useState(p.supplier_id || '');
  const [supInv, setSupInv] = useState(p.supplier_invoice || '');
  const pm = Object.fromEntries(products.map((x) => [x.id, x]));
  // Phones ("IMEI (mobile)") are edited in the IMEI box: IMEI 1 + IMEI 2 per phone.
  const [lines, setLines] = useState(() => detail.items.map((i) => ({ product_id: i.product_id, name: i.name, unit: i.unit, qty: String(i.qty), cost: String(i.cost), sale: null, whole: null, serials: String(i.serials || '').replace(/\n/g, ','), serial: !!i.serials, hasWarranty: i.has_warranty ?? pm[i.product_id]?.has_warranty, expiry: i.supplier_warranty_expiry || '', start: i.supplier_warranty_start || '',
    ...(isImei(pm[i.product_id]) ? { phones: splitList(String(i.serials || '').replace(/\n/g, ',')).map((a) => ({ a, b: detail.imei2?.[a] || '' })) } : {}) })));
  const [mine] = useState(() => new Set(lines.flatMap((l) => (l.phones || []).flatMap((x) => [x.a, x.b]).filter(Boolean)))); // this purchase's own phones are not "already in the shop"
  const [discount, setDiscount] = useState(String(p.discount || 0));
  const [pays, setPays] = useState(pays0);
  const [note, setNote] = useState(p.note || '');
  const [reason, setReason] = useState('');
  const [password, setPassword] = useState('');
  const [busy, run] = useAction();
  const [confirmUI, ask] = useConfirm();
  const add = (pr) => {
    if (lines.some((l) => l.product_id === pr.id)) return setLines(lines.map((l) => (l.product_id === pr.id && !l.serial ? { ...l, qty: String(round2((Number(l.qty) || 0) + 1)) } : l)));
    setLines([...lines, { product_id: pr.id, name: pr.name, unit: pr.unit, qty: '1', cost: String(pr.cost_price || ''), sale: null, whole: null, serials: '', serial: isSerial(pr), hasWarranty: pr.has_warranty, expiry: '', added: true, ...(isImei(pr) ? { phones: [] } : {}) }]);
  };
  // As on Make Purchase: products added now show first (newest on top), numbered 1, 2, 3…; the saved order is unchanged.
  const shown = [...lines.map((l, i) => ({ l, i })).filter((x) => x.l.added).reverse(), ...lines.map((l, i) => ({ l, i })).filter((x) => !x.l.added)];
  const phoneLines = lines.filter((l) => l.phones);
  const imeiCount = imeiCounts(phoneLines.map((l) => l.phones));
  const imeiUsed = useImeiUsed([...imeiCount.keys()]);
  const imeiBad = phoneLines.reduce((n, l, li) => n + phoneProblems(l.phones, imeiCount, imeiUsed, mine, li), 0);
  const set = (i, patch) => setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const count = (l) => (l.phones ? l.phones.length : l.serial ? splitList(l.serials).length : Number(l.qty) || 0);
  const subtotal = round2(lines.reduce((t, l) => t + round2(count(l) * (Number(l.cost) || 0)), 0)); // each line rounded, as the server does
  const total = round2(subtotal - (Number(discount) || 0));
  const paid = round2(pays.reduce((t, x) => t + (Number(x.amount) || 0), 0));
  const due = round2(total - paid);
  const body = (dupOk) => ({ id: p.id, password, reason, supplier_id: supplier, supplier_invoice: supInv.trim(), discount: Number(discount) || 0, note, payments: cleanPays(pays), allow_duplicate_invoice: dupOk,
    items: lines.map((l) => ({ product_id: l.product_id, qty: count(l), cost: Number(l.cost), sale_price: l.sale ?? '', wholesale_price: l.whole ?? '', ...(l.phones ? { serials: l.phones.map((x) => x.a.trim()).join(','), imei2: Object.fromEntries(l.phones.map((x) => [x.a.trim(), x.b.trim()])) } : l.serial ? { serials: l.serials } : {}), supplier_warranty_expiry: l.expiry || '', supplier_warranty_start: l.start || '' })) });
  const save = async () => {
    const invalidPrice = lines.find(({ sale, whole }) =>
      (sale != null && sale !== "" && (!Number.isFinite(Number(sale)) || Number(sale) <= 0)) ||
      (whole != null && whole !== "" && (!Number.isFinite(Number(whole)) || Number(whole) < 0)));
    if (invalidPrice) return useStore.getState().toast("Enter a positive retail price and a non-negative wholesale price for " + invalidPrice.name, "err");
    try {
      const r = await api('purchase.edit', body(false));
      useStore.getState().toast(`Purchase ${p.invoice_no} updated`); onDone(r);
    } catch (e) {
      if (!/^DUPLICATE_SUPPLIER_INVOICE/.test(e.message || '')) return useStore.getState().toast(e.message, 'err');
      if (!(await ask({ title: 'Supplier invoice already entered', message: `${e.message.replace(/^DUPLICATE_SUPPLIER_INVOICE:\s*/, '')} Save anyway?`, confirmLabel: 'Save anyway' }))) return;
      try { const r = await api('purchase.edit', body(true)); useStore.getState().toast(`Purchase ${p.invoice_no} updated`); onDone(r); } catch (e2) { useStore.getState().toast(e2.message, 'err'); }
    }
  };
  return (
    <Modal open size="lg" title={`Edit purchase ${p.invoice_no}`} onClose={onClose}
      footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" busy={busy} onClick={() => run(save)} disabled={!lines.length || !password || imeiBad > 0 || lines.some((line) => !(Number(line.cost) > 0)) || due < -0.004 || (!supplier && due > 0.004) || total < 0}>Save changes</Btn></>}>
      <div className="form inv-edit">
        <p className="muted wide" style={{ margin: 0 }}>The purchase keeps its number ({p.invoice_no}), date ({fdate(p.date)}) and entry user ({p.user}). Stock, serials, payments and the supplier's due are corrected; the old version stays as {p.invoice_no}-E1 (cancelled) and in the activity log.</p>
        <Field label="Supplier"><select value={supplier} onChange={(e) => setSupplier(e.target.value)} aria-label="Supplier">
          <option value="">No supplier (paid in full)</option>{(p.supplier_id && !suppliers.some((x) => x.id === p.supplier_id) ? [{ id: p.supplier_id, name: p.supplier_name }, ...suppliers] : suppliers).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
        </select></Field>
        <Field label="Supplier invoice"><input value={supInv} onChange={(e) => setSupInv(e.target.value)} maxLength={60} aria-label="Supplier invoice" /></Field>
        <div className="wide"><ProductSearch onPick={add} noServices visibleRows={6} placeholder="Add a product: search or scan" /></div>
        <div className="wide purchase-edit-scroll"><table className="dc-hist purchase-edit-items"><thead><tr><th className="pe-no">#</th><th>Product</th><th className="r">Qty</th><th className="r">Unit cost</th><th className="r">Retail price</th><th className="r">Wholesale price</th><th className="r">Amount</th><th /></tr></thead>
          <tbody>{shown.map(({ l, i }, n) => (
            <Fragment key={l.product_id + i}><tr className={`purchase-edit-line ${l.added ? 'pe-added' : ''}`}><td className="pe-no" data-label="#">{n + 1}</td><td className="purchase-edit-product">{l.name}{l.added && <span className="badge badge-ok pe-new">New</span>}{l.serial && !l.phones && <SerialChips value={l.serials} onChange={(v) => set(i, { serials: v })} label={`Serials of ${l.name}`} />}
              {(l.hasWarranty || l.expiry) && <SupplierWarranty product={pm[l.product_id]} start={l.start} value={l.expiry}
                onChange={(start, expiry) => set(i, { start, expiry })} />}</td>
              <td className="r" data-label="Qty">{l.serial || l.phones ? count(l) : <input className="sc-in" type="number" min="0" step="any" value={l.qty} onChange={(e) => set(i, { qty: e.target.value })} onWheel={noWheel} aria-label={`Quantity of ${l.name}`} />}</td>
              <td className="r" data-label="Unit cost"><input className="sc-in" type="number" min="0" step="any" value={l.cost} onChange={(e) => set(i, { cost: e.target.value })} onWheel={noWheel} aria-label={`Unit cost of ${l.name}`} /></td>
              <td className="r" data-label="Retail price"><input className="sc-in" type="number" min="0.0001" step="any" value={l.sale ?? (pm[l.product_id]?.sale_price || "")} onChange={(e) => set(i, { sale: e.target.value })} onWheel={noWheel} aria-label={"Retail price for " + l.name} /></td>
              <td className="r" data-label="Wholesale price"><input className="sc-in" type="number" min="0" step="any" value={l.whole ?? (pm[l.product_id]?.wholesale_price || "")} onChange={(e) => set(i, { whole: e.target.value })} onWheel={noWheel} aria-label={"Wholesale price for " + l.name} /></td>
              <td className="r num" data-label="Amount">{money(count(l) * (Number(l.cost) || 0), false)}</td>
              <td className="r purchase-edit-remove"><Btn size="sm" kind="danger" onClick={() => setLines(lines.filter((_, j) => j !== i))} aria-label={`Remove ${l.name}`}>×</Btn></td></tr>
            {l.phones && <tr className="imei-tr"><td colSpan={8}><ImeiBox name={l.name} phones={l.phones} onChange={(v) => set(i, { phones: v })} counts={imeiCount} used={imeiUsed} ignore={mine} li={phoneLines.indexOf(l)} /></td></tr>}</Fragment>))}</tbody></table></div>
        {imeiBad > 0 && <p className="wide imei-warn" role="alert">{imeiBad} IMEI problem{imeiBad === 1 ? '' : 's'} — fix the red boxes before saving.</p>}
        <Field label="Discount"><input type="number" min="0" step="any" value={discount} onChange={(e) => setDiscount(e.target.value)} onWheel={noWheel} aria-label="Discount" /></Field>
        <Field label="Note"><input value={note} onChange={(e) => setNote(e.target.value)} aria-label="Purchase note" /></Field>
        <div className="wide"><PaymentSplit value={pays} onChange={setPays} total={total} label="Paid to the supplier on this purchase" /></div>
        <div className="wide oo-totals"><span>Subtotal {money(subtotal, false)}</span><span>− Discount {money(Number(discount) || 0, false)}</span><b>Total {money(total)}</b><span>Paid {money(paid, false)}</span><b className="cod">{due > 0.004 ? `Due ${money(due)}` : due < -0.004 ? `Overpaid ${money(-due)}` : 'Fully paid'}</b></div>
        {!supplier && due > 0.004 && <p className="wide sms-warn">Without a supplier the purchase must be paid in full — choose the supplier or add the payment.</p>}
        <Field label="Why (optional)"><input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. wrong cost entered" aria-label="Reason for the edit" /></Field>
        <Field label={user?.role === 'admin' ? 'Your password' : 'Admin password'}><input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" aria-label="Admin password" /></Field>
      </div>
      {confirmUI}
    </Modal>
  );
}

/** Supplier warranty: a date, or Lifetime (kept as 9999-12-31). */
const supDate = (d) => (isLifetimeDate(d) ? 'Lifetime' : fdate(d));
function SupplierWarranty(props) {
  return <details className="supplier-warranty-input" onClick={e => e.stopPropagation()}>
    <summary>Supplier warranty {props.value ? '· ' + supDate(props.value) : '(optional)'}</summary>
    <SupplierExpiry {...props} />
  </details>;
}

// Use calendar days regardless of the device's timezone or daylight saving changes.
function SupplierExpiry({ product, start = '', value = '', onChange, label = 'Supplier warranty expiry for ' + product?.name }) {
  const life = isLifetimeDate(value);
  const preset = Number(product?.warranty_days) || 0;
  const days = start && value && !life ? (Date.parse(value) - Date.parse(start)) / 86400000 : '';
  const [draft, setDraft] = useState(null);
  const calculate = (date, period) => {
    if (!date) return onChange('', '');
    if (isLifetime(period)) return onChange(date, LIFETIME_DATE);
    const expiry = period > 0 ? new Date(Date.parse(date) + period * 86400000).toISOString().slice(0, 10) : '';
    onChange(date, expiry);
  };
  const setStart = date => {
    setDraft(null);
    calculate(date, start && life ? Infinity : days || preset);
  };
  const editDays = e => {
    const text = e.target.value;
    setDraft(text);
    if (e.target.validity.valid && text) calculate(start, Number(text));
  };
  return <div className="sup-exp">
    <div><span>Start date</span>
      <DateInput value={start} onChange={e => setStart(e.target.value)} aria-label="Supplier warranty start" />
    </div>
    <div><span>Period (days)</span>
      <input type="number" aria-label="Supplier warranty days" min="1" max="36499" step="1" disabled={!start || life}
        placeholder={life ? 'Lifetime' : 'Days'} value={draft ?? days} onChange={editDays} onBlur={() => setDraft(null)} />
    </div>
    <div><span>Expiry date</span>
      {life ? <input value="Lifetime" disabled aria-label={label} /> :
        <DateInput value={value} min={start || undefined} onChange={e => onChange(e.target.value ? start : '', e.target.value)} aria-label={label} />}
    </div>
    <label className="check"><input type="checkbox" checked={life} onChange={e => {
      if (e.target.checked) onChange(start, LIFETIME_DATE);
      else calculate(start, isLifetime(preset) ? 0 : preset);
    }} aria-label={label + ': lifetime'} /> Lifetime</label>
    {(start || value) && <button type="button" className="link" onClick={() => onChange('', '')}>Clear warranty</button>}
  </div>;
}
function SupplierWarrantyForm({item,onClose,onDone}) {
  const product = useStore(s => s.products.find(p => p.id === item.product_id));
  const [start, setStart] = useState(item.supplier_warranty_start || '');
  const [expiry,setExpiry]=useState(item.supplier_warranty_expiry || '');
  const [busy,run]=useAction();
  const save=async()=>{await run(()=>api('purchase.warranty',{item_id:item.id,expiry,start}),'Supplier warranty updated');onDone();};
  return <Modal open title="Supplier warranty expiry" size="sm" onClose={onClose} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" busy={busy} onClick={save}>Save warranty date</Btn></>}><p>{item.name}</p><SupplierExpiry product={product} start={start} value={expiry} onChange={(date, end) => { setStart(date); setExpiry(end); }} label="Supplier warranty expiry"/></Modal>;
}

function PReturnForm({ detail, onClose, onDone }) {
  const { accounts, refresh } = useStore();
  const { purchase, items } = detail;
  const [lines, setLines] = useState(items.map((i) => ({ id: i.id, qty: '', serials: [] })));
  const [mode, setMode] = useState(purchase.supplier_id ? 'adjust' : 'cash');
  const [acc, setAcc] = useState(accounts[0]?.id || '');
  const [amount, setAmount] = useState('');
  const [busy, run] = useAction();
  const value = returnValue(purchase, items, lines);
  useEffect(() => setAmount(value || ''), [value]);
  const set = (i, patch) => setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const save = async () => {
    await run(() => api('preturn.create', {
      purchase_id: purchase.id,
      items: lines.map((l) => ({ purchase_item_id: l.id, qty: Number(l.qty) || 0, serials: l.serials })).filter((l) => l.qty > 0),
      refund: mode === 'adjust' ? { mode: 'adjust' } : { mode: 'cash', account_id: acc, amount: Number(amount) }
    }), 'Purchase return saved — stock reduced');
    // The return is saved: close first, so a failed list refresh can never invite a second return.
    onDone();
    await refresh('products', 'suppliers').catch(() => useStore.getState().toast('Return saved. Reload the page to refresh stock and supplier balances.', 'err'));
  };
  return (
    <Modal open onClose={onClose} size="lg" title={`Return to supplier — ${purchase.invoice_no}`} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" busy={busy} disabled={!lines.some(l => Number(l.qty) > 0)} onClick={save}>Record return</Btn></>}>
      <div className="dt"><div className="dt-scroll"><table>
        <thead><tr><th>Item</th><th className="r">Bought</th><th style={{ width: 110 }} className="r">Return qty</th><th>Serials</th></tr></thead>
        <tbody>{items.map((it, i) => {
          // Only serials still in stock from this purchase can go back (an older server sends none: show every serial).
          const sers = Array.isArray(it.serials_left) ? it.serials_left : splitList(it.serials);
          return (
          <tr key={it.id}><td>{it.name}</td><td className="r num">{fqty(it.qty, it.unit)}</td>
            <td className="r"><input type="number" min="0" max={Math.max(0, it.qty - (it.returned_qty || 0))} step="any" value={lines[i].qty} onChange={(e) => set(i, { qty: e.target.value })} onWheel={noWheel} /></td>
            <td>{it.serials && !sers.length && <span className="muted">No serial left in stock from this purchase</span>}{sers.length > 0 && <div className="serial-grid">{sers.map((sn) => (
              <button type="button" key={sn} className={lines[i].serials.includes(sn) ? 'on' : ''} onClick={() => { const c = lines[i].serials; const n = c.includes(sn) ? c.filter((x) => x !== sn) : [...c, sn]; set(i, { serials: n, qty: n.length || '' }); }}>{serialsText([sn], detail.imei2)}</button>
            ))}</div>}</td></tr>
          );
        })}</tbody>
      </table></div></div>
      <div className="form" style={{ marginTop: 14 }}>
        <Field label="Return value"><input readOnly value={money(value)} /></Field>
        <Field label="Settle as">
          <select value={mode} onChange={(e) => setMode(e.target.value)}>
            {purchase.supplier_id && <option value="adjust">Reduce what we owe the supplier</option>}
            <option value="cash">Supplier refunds money now</option>
          </select>
        </Field>
        {mode === 'cash' && <><Field label="Received into"><Select value={acc} onChange={setAcc} options={accounts} allowEmpty={false} /></Field>
          <Field label="Amount received"><input type="number" step="any" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field></>}
      </div>
    </Modal>
  );
}
