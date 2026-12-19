import SerialChips from '../components/SerialChips';
import { hasImei2, serialsText } from '../lib/imei';
import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useStore } from '../lib/store';
import { vatSettings } from '../lib/vat';
import { api } from '../lib/api';
import { unitPrice, money, qty as fqty, fdate, fdatetime, monthStart, today, splitList, round2, isDecimalUnit, cap1, isLifetime, periodOf, pickedName, sellerName } from '../lib/format';
import { printReceipt, printInvoice } from '../lib/receipt';
import DataTable from '../components/DataTable';
import { excelSales, pdfSales, printSales } from '../lib/salesDocs';
import DocViewer from '../components/DocViewer';
// Full invoices for ticked rows (fetched in one call).
const saleDocs = { excel: async (rows) => excelSales(await salesDetails(rows), `invoices-${rows.length}.xlsx`), pdf: async (rows) => pdfSales(await salesDetails(rows), `invoices-${rows.length}.pdf`), print: async (rows) => printSales(await salesDetails(rows)) };
import { useApi, PageHead, Tabs, DateRange, Badge, statusTone, Modal, Btn, ClearFiltersButton, Field, Loading, ErrorBox, useAction, Select, noWheel } from '../components/ui';
import { ReverseDialog, ProductSearch, SerialChooser, PaymentSplit, defaultPay, cleanPays, CustomerPicker } from '../components/widgets';
import { salesDetails } from '../lib/salesDetails';
import { returnValue } from '../lib/returnValue';
/** Status shown in the Sales list: an active invoice with an active return / exchange says so. */
const SALE_STATE = { returned: ['returned', 'bad'], part_returned: ['part returned', 'bad'], exchange: ['exchange', 'warn'] };
export const saleStatusLabel = (r) => (r.status === 'active' && SALE_STATE[r.return_state] ? SALE_STATE[r.return_state][0] : r.status);
const saleStatusTone = (r) => (r.status === 'active' && SALE_STATE[r.return_state] ? SALE_STATE[r.return_state][1] : statusTone(r.status));
import DateInput from '../components/DateInput';
import WhatsAppBtn from '../components/WhatsAppBtn';

/** Sales (invoices), Sales Return and Sales Exchange — three pages in the menu; mode says which one this is. */
const SALES_PAGES = {
  sales: ['Sales', 'Every invoice, with cancellations. Open one to return or exchange items.'],
  returns: ['Sales return', 'Items customers brought back for a refund or credit.'],
  exchanges: ['Sales exchange', 'Items customers swapped for other products.']
};
export default function Sales({ mode = 'sales' }) {
  const { id } = useParams();
  const nav = useNavigate();
  const can = useStore((s) => s.can);
  const { categories, brands, customers } = useStore();
  const tab = mode === 'sales' ? 'sales' : 'returns';
  const [range, setRange] = useState({ from: monthStart(), to: today() });
  const [status, setStatus] = useState('');
  const [filters, setFilters] = useState({ group_id: '', category_id: '', brand_id: '', customer_id: '', vat_only: '' });
  const vatList = vatSettings(useStore((st) => st.settings)), vatPick = vatList.on && vatList.rate > 0 && vatList.mode === 'choose';
  const sales = useApi('sales.list', { ...range, status, ...filters, vat_only: filters.vat_only === '1' }, [], { skip: tab !== 'sales' });
  const productCategories = categories.filter((c) => c.parent_id && (!filters.group_id || c.parent_id === filters.group_id));
  const rets = useApi('sreturns.list', { ...range }, [], { skip: tab !== 'returns' || !can('sales.return') });
  const [rev, setRev] = useState(null);
  const [retStatus, setRetStatus] = useState('active'); // a cancelled return no longer counts, so it is hidden unless asked for
  const [retDoc, setRetDoc] = useState(null);

  return (
    <>
      <PageHead title={SALES_PAGES[mode][0]} sub={SALES_PAGES[mode][1]} />
      <div className="filters">
        <DateRange {...range} onChange={setRange} />
        {tab === 'sales' && <>
          <Select aria-label="Status" value={status} onChange={setStatus} options={[{ id: 'active', name: 'Active' }, { id: 'cancelled', name: 'Cancelled' }]} placeholder="All statuses" />
          <Select aria-label="Product group" value={filters.group_id} onChange={(group_id) => setFilters({ ...filters, group_id, category_id: '' })}
            options={categories.filter((c) => !c.parent_id)} placeholder="All groups" />
          <Select aria-label="Category" value={filters.category_id} onChange={(category_id) => setFilters({ ...filters, category_id })}
            options={productCategories} placeholder="All categories" />
          <Select aria-label="Brand" value={filters.brand_id} onChange={(brand_id) => setFilters({ ...filters, brand_id })}
            options={brands} placeholder="All brands" />
          <Select aria-label="Customer" value={filters.customer_id} onChange={(customer_id) => setFilters({ ...filters, customer_id })}
            options={customers} placeholder="All customers" />
          {vatPick && <Select aria-label={`${vatList.label} invoices`} value={filters.vat_only} onChange={(vat_only) => setFilters({ ...filters, vat_only })}
            options={[{ id: '1', name: `${vatList.label} invoices only` }]} placeholder="All invoices" />}
          <ClearFiltersButton onClick={() => {
            setRange({ from: monthStart(), to: today() });
            setStatus('');
            setFilters({ group_id: '', category_id: '', brand_id: '', customer_id: '', vat_only: '' });
          }} />
        </>}
        {tab === 'returns' && <Select aria-label="Return status" value={retStatus} onChange={setRetStatus}
          options={[{ id: 'active', name: 'Active' }, { id: 'cancelled', name: 'Cancelled' }]} placeholder="All statuses" />}
      </div>

      {tab === 'sales' ? (
        <>
          <ErrorBox error={sales.error} onRetry={sales.reload} />
          <DataTable title="Sales" exportMeta={{ period: periodOf(range.from, range.to), filters: [status ? `Status: ${status}` : '', pickedName('Group', filters.group_id, categories), pickedName('Category', filters.category_id, productCategories), pickedName('Brand', filters.brand_id, brands), pickedName('Customer', filters.customer_id, customers), filters.vat_only === '1' ? `${vatList.label} invoices only` : ''] }} loading={sales.loading} rows={sales.data || []} docExport={saleDocs} sumFilter={(r) => r.status === 'active'} onRowClick={(r) => nav(`/sales/${r.id}`)}
            rowClass={(r) => (r.status === 'cancelled' ? 'dim' : '')}
            columns={[
              { key: 'date', label: 'Date', type: 'date' },
              { key: 'invoice_no', label: 'Invoice', render: (r) => <>{r.invoice_no}{r.vat && <> <Badge tone="violet">{vatList.label}</Badge></>}</> },
              { key: 'customer_name', label: 'Customer' },
              { key: 'items_text', label: 'Items', className: 'clip' },
              { key: 'total', label: 'Total', type: 'money', sum: true },
              { key: 'paid', label: 'Paid at sale', type: 'money', sum: true },
              { key: 'due', label: 'Due at sale', type: 'money', sum: true },
              { key: 'due_now', label: 'Due now', type: 'money', sum: true, value: (r) => r.due_now ?? r.due },
              ...(can('cost') ? [{ key: 'profit', label: 'Profit', type: 'money', sum: true }] : []),
              { key: 'user_name', label: 'Staff', value: (r) => cap1(r.user_name) },
              { key: 'status', label: 'Status', value: saleStatusLabel, render: (r) => <Badge tone={saleStatusTone(r)}>{saleStatusLabel(r)}</Badge> }
            ]} />
        </>
      ) : (
        <>
          <ErrorBox error={rets.error} onRetry={rets.reload} />
          <DataTable title={mode === 'exchanges' ? 'Sales exchanges' : 'Sales returns'} exportMeta={{ period: periodOf(range.from, range.to), filters: [retStatus ? `Status: ${retStatus}` : 'All statuses'] }} sumFilter={(r) => r.status === 'active'} loading={rets.loading}
            onRowClick={(r) => setRetDoc({ type: 'sreturn', id: r.id, no: r.return_no, title: r.type === 'exchange' ? 'Sales exchange' : 'Sales return' })}
            rows={(rets.data || []).filter((r) => (mode === 'exchanges' ? r.type === 'exchange' : r.type !== 'exchange') && (!retStatus || r.status === retStatus))} rowClass={(r) => (r.status === 'cancelled' ? 'dim' : '')}
            columns={[
              { key: 'date', label: 'Date', type: 'date' },
              { key: 'return_no', label: mode === 'exchanges' ? 'Exchange #' : 'Return #' },
              { key: 'invoice_no', label: 'Invoice' },
              { key: 'customer_name', label: 'Customer' },
              { key: 'items_text', label: 'Items', className: 'clip' },
              { key: 'total', label: 'Value', type: 'money', sum: true },
              { key: 'refund', label: mode === 'exchanges' ? 'Cash back' : 'Cash refund', type: 'money', sum: true },
              { key: 'status', label: 'Status', render: (r) => <Badge tone={statusTone(r.status)}>{r.status}</Badge> },
              ...(can('cancel') ? [{ key: 'act', label: '', noSort: true, noExport: true, render: (r) => r.status === 'active' && <Btn size="sm" kind="danger" onClick={(e) => { e.stopPropagation(); setRev({ type: 'sreturn', id: r.id, label: `return ${r.return_no}` }); }}>Cancel</Btn> }] : [])
            ]} />
        </>
      )}

      {id && <SaleDetail id={id} onClose={() => nav('/sales')} onChanged={() => { sales.reload(); rets.reload(); }} />}
      <ReverseDialog open={!!rev} {...(rev || {})} onClose={() => setRev(null)} onDone={() => rets.reload()} />
      {retDoc && <DocViewer doc={retDoc} onClose={() => setRetDoc(null)} />}
    </>
  );
}

export function SaleDetail({ id, onClose, onChanged, readOnly = false }) {
  const can = useStore((s) => s.can);
  const { data, loading, error, reload, setData } = useApi('sale.detail', { id });
  const isAdmin = useStore((st) => st.user?.role === 'admin');
  const [vatBusy, runVat] = useAction();
  const [ret, setRet] = useState(false);
  const [rev, setRev] = useState(false);
  const [editing, setEditing] = useState(false);
  const [link, setLink] = useState(null); // { url, expires_at } — a customer link made for this invoice
  const vatCfg = vatSettings(useStore((st) => st.settings));
  const vatChoose = vatCfg.on && vatCfg.rate > 0 && vatCfg.mode === 'choose';
  const [vatOn, setVatOn] = useState(false); // VAT mode "choose": print this copy as a VAT invoice
  const pd = data && vatChoose && (vatOn || data.vat) ? { ...data, vat: true } : data; // a VAT invoice (saved with the sale) always prints with VAT
  const toggleVat = async () => {
    const r = await runVat(() => api('sale.vat', { id: data.sale.id, vat: !data.vat }), data.vat ? `No longer a ${vatCfg.label} invoice` : `Saved as a ${vatCfg.label} invoice`);
    if (r) { setData(r); onChanged?.(); }
  };
  const [linkBusy, setLinkBusy] = useState(false);
  const toast = useStore((st) => st.toast);
  const s = data?.sale;
  const makeLink = async () => {
    setLinkBusy(true);
    try {
      const l = await api('sale.link', { id: s.id });
      setLink(l);
      try { await navigator.clipboard.writeText(l.url); toast(`Customer link copied — ${l.days ? `valid for ${l.days} day${l.days === 1 ? '' : 's'}` : 'it never expires'}`, 'ok'); } catch { toast('Customer link ready — copy it below', 'ok'); }
    } catch (e) { toast(e.message, 'err'); } finally { setLinkBusy(false); }
  };
  const pays = s ? (Array.isArray(s.payments) ? s.payments : (() => { try { return JSON.parse(s.payments); } catch { return []; } })()) : [];

  return (
    <Modal open onClose={onClose} size="lg" title={s ? `Invoice ${s.invoice_no}` : 'Invoice'}
      footer={s && <>
        {!readOnly && can('cancel') && s.status === 'active' && <Btn kind="danger" onClick={() => setRev(true)}>Cancel invoice</Btn>}
        {!readOnly && can('cancel') && s.status === 'active' && <Btn kind="primary" onClick={() => setEditing(true)} title="Change items, prices, payments or the customer — the invoice keeps its number">✎ Edit</Btn>}
        {!readOnly && can('sales.return') && s.status === 'active' && <Btn onClick={() => setRet(true)}>Return / exchange</Btn>}
        {!readOnly && can('pos') && s.customer_id && <Btn busy={linkBusy} onClick={makeLink} title="A private link to this invoice for the customer (WhatsApp, Messenger…). How long it works: Settings → Invoice → Link validity.">Customer link</Btn>}
        {!readOnly && can('pos') && <WhatsAppBtn data={data} link={link} onLink={setLink} />}
        <span className="spacer" />
        <div className="seg">
          <button onClick={() => excelSales([data], `invoice-${s.invoice_no}.xlsx`)}>Excel</button>
          <button onClick={() => pdfSales([pd], `invoice-${s.invoice_no}.pdf`)}>PDF</button>
          <button onClick={() => printSales([pd])}>Print A4</button>
        </div>
        {vatChoose && !data?.vat && <label className="check vat-tick" title={`Print this copy with ${vatCfg.label} ${vatCfg.rate}% shown`}><input type="checkbox" checked={vatOn} onChange={(e) => setVatOn(e.target.checked)} /> With {vatCfg.label}</label>}
        <Btn onClick={() => printInvoice(pd)}>Print (default)</Btn>
        <Btn onClick={() => printReceipt(pd, 58)}>Print 58mm</Btn>
        <Btn kind="primary" onClick={() => printReceipt(pd, 80)}>Print 80mm</Btn>
      </>}>
      {loading && <Loading />}
      <ErrorBox error={error} onRetry={reload} />
      {s && (
        <>
          {s.status === 'cancelled' && <div className="errbox">Cancelled — {s.cancel_reason}</div>}
          {link && (
            <div className="cust-link" role="status">
              <span>Customer link ({String(link.expires_at || '').startsWith('9999') ? 'never expires' : `works until ${fdate(link.expires_at)}`}):</span>
              <input readOnly value={link.url} onFocus={(e) => e.target.select()} aria-label="Customer invoice link" />
            </div>
          )}
          <div className="kv">
            <div><span>Date</span><b>{fdatetime(s.created_at)}</b></div>
            <div><span>Customer</span><b>{s.customer_name}</b></div>
            <div><span>Served by</span><b>{sellerName(s)}</b></div>
            <div><span>Total</span><b>{money(s.total)}</b></div>
            <div><span>Paid</span><b>{money(s.paid)}{pays.length ? ` (${pays.map((p) => p.account_name).join(', ')})` : ''}</b></div>
            <div><span>Due at sale</span><b>{money(s.due)}</b></div>
            {s.due_now !== undefined && <div><span>Due now</span><b style={{ color: s.due_now > 0 ? 'var(--warn)' : undefined }}>{money(s.due_now)}</b></div>}
            {s.profit !== undefined && <div><span>Profit</span><b>{money(s.profit)}</b></div>}
            {vatChoose && <div><span>{vatCfg.label} invoice</span><b>{data.vat ? <Badge tone="violet">Yes — prints with {vatCfg.label}</Badge> : 'No'}
              {!readOnly && isAdmin && s.status === 'active' && <> <Btn size="sm" busy={vatBusy} onClick={toggleVat} title="Written in the Activity log">{data.vat ? 'Turn off' : 'Turn on'}</Btn></>}</b></div>}
          </div>
          <div className="dt" style={{ marginTop: 14 }}><div className="dt-scroll"><table>
            <thead><tr><th>Item</th><th>{data.items.some((i) => hasImei2(splitList(i.serials), data.imei2)) ? 'IMEI' : 'Serials'}</th><th>Warranty</th><th className="r">Qty</th><th className="r">Price</th><th className="r">Amount</th><th className="r">Returned</th></tr></thead>
            <tbody>{data.items.map((i) => (
              <tr key={i.id}><td>{i.name}</td><td>{hasImei2(splitList(i.serials), data.imei2) ? <span className="imei-lines">{splitList(i.serials).map((x) => <div key={x}>{data.imei2[x] ? <>IMEI 1: {x}<br />IMEI 2: {data.imei2[x]}</> : x}</div>)}</span> : i.serials}</td><td>{i.warranty_expiry ? <Badge tone="violet">{isLifetime(i.warranty_days) ? 'Lifetime' : `${i.warranty_days}d · till ${fdate(i.warranty_expiry)}`}</Badge> : '—'}</td>
                <td className="r num">{fqty(i.qty, i.unit)}</td><td className="r num">{unitPrice(i.price)}</td><td className="r num">{money(i.total, false)}</td><td className="r num">{i.returned_qty ? fqty(i.returned_qty, i.unit) : ''}</td></tr>
            ))}</tbody>
          </table></div></div>
          {data.returns.length > 0 && <p className="muted" style={{ marginTop: 10 }}>Returns: {data.returns.map((r) => `${r.return_no} (${money(r.total, false)}, ${r.status})`).join(', ')}</p>}
        </>
      )}
      {editing && <EditInvoice detail={data} onClose={() => setEditing(false)} onDone={() => { setEditing(false); onClose(); onChanged(); }} />}
      {ret && <ReturnForm detail={data} onClose={() => setRet(false)} onDone={() => { setRet(false); reload(); onChanged(); }} />}
      <ReverseDialog open={rev} type="sale" id={s?.id} label={`invoice ${s?.invoice_no}`} onClose={() => setRev(false)} onDone={() => { reload(); onChanged(); }} />
    </Modal>
  );
}

const isSerialProduct = (p) => !p.service && p.has_warranty && p.warranty_type === 'serial';

/** Edit an invoice: same number, date and seller; stock, payments and the customer's due are corrected. */
function EditInvoice({ detail, onClose, onDone }) {
  const { products, accounts, user } = useStore();
  const s = detail.sale;
  const pays0 = (Array.isArray(s.payments) ? s.payments : (() => { try { return JSON.parse(s.payments); } catch { return []; } })()).map((p) => ({ account_id: p.account_id, amount: String(p.amount) }));
  const [customer, setCustomer] = useState(s.customer_id || '');
  const [lines, setLines] = useState(() => detail.items.map((i) => ({ product_id: i.product_id, name: i.name, unit: i.unit, qty: String(i.qty), price: String(i.price), serials: i.serials || '', serial: !!i.serials })));
  const [discount, setDiscount] = useState(String(s.discount || 0));
  const [pays, setPays] = useState(pays0.length ? pays0 : []);
  const [note, setNote] = useState(s.note || '');
  const [reason, setReason] = useState('');
  const [password, setPassword] = useState('');
  const [busy, run] = useAction();
  const add = (p) => {
    if (lines.some((l) => l.product_id === p.id)) return setLines(lines.map((l) => (l.product_id === p.id && !l.serial ? { ...l, qty: String(round2((Number(l.qty) || 0) + 1)) } : l)));
    setLines([...lines, { product_id: p.id, name: p.name, unit: p.unit, qty: '1', price: String(p.sale_price || 0), serials: '', serial: isSerialProduct(p) }]);
  };
  const set = (i, patch) => setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const count = (l) => (l.serial ? splitList(l.serials).length : Number(l.qty) || 0);
  const subtotal = round2(lines.reduce((t, l) => t + round2(count(l) * (Number(l.price) || 0)), 0)); // each line rounded, as the server does
  const total = round2(subtotal - (Number(discount) || 0));
  const payments = cleanPays(pays);
  const received = round2(payments.reduce((t, p) => t + p.amount, 0));
  const originalCredit = customer && customer === s.customer_id ? Number(s.credit_used) || 0 : 0;
  const credit = Math.min(originalCredit, Math.max(0, round2(total - received)));
  const paid = round2(received + credit);
  const due = round2(total - paid);
  const save = async () => {
    const r = await run(() => api('sale.edit', { id: s.id, password, reason, customer_id: customer, discount: Number(discount) || 0, note, credit_used: credit,
      payments, items: lines.map((l) => ({ product_id: l.product_id, qty: l.serial ? splitList(l.serials).length : l.qty, price: l.price, ...(l.serial ? { serials: l.serials } : {}) })) }), `Invoice ${s.invoice_no} updated`);
    if (r) onDone(r);
  };
  return (
    <Modal open size="lg" title={`Edit invoice ${s.invoice_no}`} onClose={onClose}
      footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" busy={busy} onClick={save} disabled={!lines.length || !password || (!customer && due > 0.004) || due < -0.004 || total < 0}>Save changes</Btn></>}>
      <div className="form inv-edit">
        <p className="muted wide" style={{ margin: 0 }}>The invoice keeps its number ({s.invoice_no}), date ({fdate(s.date)}) and seller ({s.user_name}). Stock, serials, payments and the customer's due are corrected; the old version stays in the activity log.</p>
        <Field label="Customer" wide><CustomerPicker value={customer} onChange={setCustomer} /></Field>
        <div className="wide"><ProductSearch onPick={add} placeholder="Add a product: search or scan" /></div>
        <table className="dc-hist wide"><thead><tr><th>Product</th><th className="r">Qty</th><th className="r">Price</th><th className="r">Amount</th><th /></tr></thead>
          <tbody>{lines.map((l, i) => (
            <tr key={l.product_id + i}><td>{l.name}{l.serial && <SerialChips value={l.serials} onChange={(v) => set(i, { serials: v })} label={`Serials of ${l.name}`} />}</td>
              <td className="r">{l.serial ? count(l) : <input className="sc-in" type="number" min="0" step="any" value={l.qty} onChange={(e) => set(i, { qty: e.target.value })} onWheel={noWheel} aria-label={`Quantity of ${l.name}`} />}</td>
              <td className="r"><input className="sc-in" type="number" min="0" step="any" value={l.price} onChange={(e) => set(i, { price: e.target.value })} onWheel={noWheel} aria-label={`Price of ${l.name}`} /></td>
              <td className="r num">{money(count(l) * (Number(l.price) || 0), false)}</td>
              <td className="r"><Btn size="sm" kind="danger" onClick={() => setLines(lines.filter((_, j) => j !== i))} aria-label={`Remove ${l.name}`}>×</Btn></td></tr>))}</tbody></table>
        <Field label="Discount"><input type="number" min="0" step="any" value={discount} onChange={(e) => setDiscount(e.target.value)} onWheel={noWheel} aria-label="Discount" /></Field>
        <Field label="Note"><input value={note} onChange={(e) => setNote(e.target.value)} aria-label="Invoice note" /></Field>
        <div className="wide"><PaymentSplit value={pays} onChange={setPays} total={round2(total - credit)} label="Paid on this invoice" /></div>
        <div className="wide oo-totals"><span>Subtotal {money(subtotal, false)}</span><span>− Discount {money(Number(discount) || 0, false)}</span><b>Total {money(total)}</b><span>Paid {money(paid, false)}{credit ? ` (incl. advance ${money(credit, false)})` : ''}</span><b className="cod">{due > 0.004 ? `Due ${money(due)}` : due < -0.004 ? `Overpaid ${money(-due)}` : 'Fully paid'}</b></div>
        {!customer && due > 0.004 && <p className="wide sms-warn">A walk-in (cash) sale must be paid in full — choose the customer or add the payment.</p>}
        <Field label="Why (optional)"><input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. wrong price entered" aria-label="Reason for the edit" /></Field>
        <Field label={user?.role === 'admin' ? 'Your password' : 'Admin password'}><input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" aria-label="Admin password" /></Field>
      </div>
    </Modal>
  );
}

function ReturnForm({ detail, onClose, onDone }) {
  const { accounts, refresh, can, toast } = useStore();
  const { sale, items } = detail;
  const [lines, setLines] = useState(() => items.map((i) => ({ id: i.id, qty: '', serials: [] })));
  const [type, setType] = useState('return');
  const [mode, setMode] = useState('cash');
  const [acc, setAcc] = useState(accounts[0]?.id || '');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [busy, run] = useAction();
  const value = returnValue(sale, items, lines);
  // The return first clears what is still unpaid on this invoice; only the rest can be paid back in cash.
  const owed = sale.customer_id ? Number(sale.due_now ?? sale.due) || 0 : 0;
  const maxCash = round2(Math.max(value - owed, 0));
  useEffect(() => { setAmount(maxCash || (value ? 0 : '')); if (sale.customer_id && value > 0 && maxCash <= 0) setMode('adjust'); }, [value, maxCash]);
  const set = (i, patch) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  // Exchange: the replacement products are sold on a new invoice in the same step.
  const [repl, setRepl] = useState([]);
  const exchanging = type === 'exchange' && repl.length > 0;
  const walkIn = !sale.customer_id;
  const cashAcc = (accounts.find((a) => a.type === 'cash') || accounts[0])?.id || '';
  const [settleAcc, setSettleAcc] = useState(cashAcc);
  const [pays, setPays] = useState(() => defaultPay(''));
  const [payTouched, setPayTouched] = useState(false);
  const [surplusMode, setSurplusMode] = useState('credit');
  const [refundAcc, setRefundAcc] = useState(cashAcc);
  const [refundAmt, setRefundAmt] = useState('');
  const [nextPay, setNextPay] = useState('');
  const replTotal = round2(repl.reduce((a, l) => a + round2((Number(l.qty) || 0) * (Number(l.price) || 0)), 0));
  const diff = round2(replTotal - value);
  // A return clears existing debt before it becomes spendable credit, matching saleExchange_.
  const custBal = Number(detail.customer?.balance) || 0;
  const creditUsed = walkIn ? Math.min(value, replTotal) : round2(Math.min(value, replTotal, Math.max(value - custBal, 0)));
  const paymentNeeded = round2(Math.max(replTotal - creditUsed, 0));
  const paidNow = paymentNeeded > 0 ? round2(cleanPays(pays).reduce((a, p) => a + p.amount, 0)) : 0;
  const unpaid = round2(Math.max(paymentNeeded - paidNow, 0));
  // Only the surplus left after other customer debt can be refunded.
  const holding = round2(Math.max(-(custBal - value + replTotal), 0));
  const refundMax = diff < 0 ? round2(Math.min(-diff, holding)) : 0;
  useEffect(() => { if (!payTouched) setPays(defaultPay(paymentNeeded > 0 ? paymentNeeded : '')); }, [paymentNeeded, payTouched]);
  useEffect(() => { setRefundAmt(refundMax > 0 ? refundMax : ''); }, [refundMax]);

  const addRepl = (p) => {
    if (isSerialProduct(p)) {
      if (repl.some((l) => l.product_id === p.id)) return toast(`${p.name} is already added — pick more serials on its line`, 'err');
      return setRepl((r) => [...r, { product_id: p.id, name: p.name, unit: p.unit, serial: true, qty: 0, price: p.sale_price, serials: [] }]);
    }
    setRepl((r) => (r.some((l) => l.product_id === p.id) ? r.map((l) => (l.product_id === p.id ? { ...l, qty: (Number(l.qty) || 0) + 1 } : l)) : [...r, { product_id: p.id, name: p.name, unit: p.unit, serial: false, qty: 1, price: p.sale_price, serials: [] }]));
  };
  const setRepLine = (i, patch) => setRepl((r) => r.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  const problems = [];
  // a serial line must name exactly as many serials as it returns
  items.forEach((it, i) => { const q = Number(lines[i].qty) || 0; if (it.serials && q > 0 && lines[i].serials.length !== q) problems.push(`Tick ${q} serial number(s) coming back for ${it.name}`); });
  if (exchanging) {
    if (!value) problems.push('Select the item(s) the customer is returning');
    repl.forEach((l) => {
      if (!(Number(l.qty) > 0)) problems.push(l.serial ? `Pick the serial number(s) for ${l.name}` : `Enter a quantity for ${l.name}`);
      if (!(Number(l.price) >= 0) || l.price === '') problems.push(`Enter a price for ${l.name}`);
    });
    if (paidNow > paymentNeeded + 0.004) problems.push(`Payment is more than the amount payable (${money(paymentNeeded)})`);
    if (paymentNeeded > 0 && walkIn && Math.abs(unpaid) > 0.004) problems.push(`A cash sale must pay the full difference of ${money(paymentNeeded)}`);
    if (diff < 0 && !walkIn && surplusMode === 'refund' && (Number(refundAmt) > refundMax + 0.004 || !(Number(refundAmt) > 0))) problems.push(`Refund must be between 0 and ${money(refundMax)}`);
  }

  const submit = async (print) => {
    if (exchanging) {
      if (problems.length) return toast(problems[0], 'err');
      let res;
      try {
        res = await run(() => api('sale.exchange', {
          sale_id: sale.id, note, expected_return_value: value, expected_total: replTotal,
          items: lines.map((l) => ({ sale_item_id: l.id, qty: Number(l.qty) || 0, serials: l.serials })).filter((l) => l.qty > 0),
          replacement: repl.map((l) => ({ product_id: l.product_id, qty: Number(l.qty), price: Number(l.price), serials: l.serials })),
          payments: paymentNeeded > 0 ? cleanPays(pays) : [],
          ...(walkIn ? { account_id: settleAcc } : { expected_credit: creditUsed }),
          ...(!walkIn && diff < 0 && surplusMode === 'refund' ? { refund: { account_id: refundAcc, amount: round2(Number(refundAmt)) } } : {}),
          next_payment_date: unpaid > 0.004 ? nextPay : ''
        }));
      } catch { return; }
      const d = res.summary;
      toast(`Exchanged: ${res.return.return_no} → ${res.sale.sale.invoice_no}` + (d.paid_now > 0 ? ` · received ${money(d.paid_now)}` : '') + (d.due > 0 ? ` · ${money(d.due)} due` : '') + (d.refund > 0 || (walkIn && d.difference < 0) ? ` · gave back ${money(walkIn ? -d.difference : d.refund)}` : ''), 'ok');
      if (print) printSales([res.sale], 'a4'); // the new invoice of an exchange: A4, in the invoice template
      refresh('products', 'customers');
      return onDone();
    }
    if (problems.length) return toast(problems[0], 'err');
    await run(() => api('sreturn.create', {
      sale_id: sale.id, type, note,
      items: lines.map((l) => ({ sale_item_id: l.id, qty: Number(l.qty) || 0, serials: l.serials })).filter((l) => l.qty > 0),
      refund: mode === 'adjust' ? { mode: 'adjust' } : { mode: 'cash', account_id: acc, ...(sale.customer_id ? { amount: Number(amount) } : {}) }
    }), type === 'exchange' ? 'Exchange recorded — sell the replacement from POS' : 'Return recorded and items restocked');
    refresh('products', 'customers');
    onDone();
  };

  return (
    <Modal open onClose={onClose} title={`Return items — ${sale.invoice_no}`} size="lg"
      footer={<><Btn onClick={onClose}>Cancel</Btn>
        {exchanging && <Btn busy={busy} disabled={!lines.some(l => Number(l.qty) > 0) || problems.length > 0} onClick={() => submit(true)}>Exchange &amp; print invoice</Btn>}
        <Btn kind="primary" busy={busy} disabled={!lines.some(l => Number(l.qty) > 0) || problems.length > 0} onClick={() => submit(false)}>Record {type}</Btn></>}>
      <div className="row" style={{ marginBottom: 12 }}>
        <Tabs tabs={[['return', 'Return'], ['exchange', 'Exchange']]} value={type} onChange={setType} />
        {type === 'exchange' && <span className="muted">{can('pos') ? 'Pick what comes back, then add the product the customer takes instead. Stock, cash and profit follow both products.' : 'The returned value becomes customer credit; then sell the replacement in POS and tick “Use customer advance”.'}</span>}
      </div>
      <h3 className="xch-title">{type === 'exchange' ? '1. Item(s) coming back' : 'Items'}</h3>
      <div className="dt"><div className="dt-scroll"><table>
        <thead><tr><th>Item</th><th className="r">Sold</th><th className="r">Returnable</th><th style={{ width: 110 }} className="r">Return qty</th><th>Serials returned</th></tr></thead>
        <tbody>{items.map((it, i) => {
          const left = Math.max(0, Math.round((it.qty - (it.returned_qty || 0)) * 10000) / 10000);
          const sers = it.serials_left || splitList(it.serials);
          // typing a quantity picks that many serials (the ones already ticked first); the chips can still be changed
          const pickFor = (q) => { const n = Math.max(0, Math.floor(Number(q) || 0)); const cur = lines[i].serials.filter((x) => sers.includes(x)); return [...cur, ...sers.filter((x) => !cur.includes(x))].slice(0, n); };
          return (
            <tr key={it.id}>
              <td>{it.name}</td><td className="r num">{fqty(it.qty, it.unit)}</td><td className="r num">{fqty(left, it.unit)}</td>
              <td className="r"><input type="number" min="0" max={left} step={isDecimalUnit(it.unit) ? 'any' : 1} value={lines[i].qty} disabled={left <= 0}
                onChange={(e) => set(i, { qty: e.target.value, serials: sers.length ? pickFor(e.target.value) : lines[i].serials })} onWheel={noWheel} aria-label={`Return quantity for ${it.name}`} /></td>
              <td>{sers.length > 0 && <div className="serial-grid">{sers.length > 1 && <button type="button" className="sg-all" onClick={() => { const all = lines[i].serials.length === sers.length; set(i, { serials: all ? [] : [...sers], qty: all ? '' : sers.length }); }}>{lines[i].serials.length === sers.length ? 'Clear' : 'All'}</button>}{sers.map((sn) => (
                <button type="button" key={sn} className={lines[i].serials.includes(sn) ? 'on' : ''}
                  onClick={() => { const cur = lines[i].serials; const next = cur.includes(sn) ? cur.filter((x) => x !== sn) : [...cur, sn]; set(i, { serials: next, qty: next.length || '' }); }}>{serialsText([sn], detail.imei2)}</button>
              ))}</div>}</td>
            </tr>
          );
        })}</tbody>
      </table></div></div>
      {!exchanging && problems.length > 0 && <p style={{ color: 'var(--warn)', margin: '8px 0 0' }} role="alert">{problems[0]}</p>}

      {type === 'exchange' && can('pos') && <>
        <h3 className="xch-title">2. Product the customer takes instead</h3>
        <ProductSearch inStockOnly onPick={addRepl} placeholder="Search the replacement product (name, model, brand, barcode)" />
        {repl.length > 0 && <div className="dt" style={{ marginTop: 10 }}><div className="dt-scroll"><table>
          <thead><tr><th>Replacement</th><th style={{ width: 110 }} className="r">Qty</th><th style={{ width: 130 }} className="r">Price</th><th className="r">Amount</th><th /></tr></thead>
          <tbody>{repl.map((l, i) => (
            <tr key={l.product_id}>
              <td>{l.name}{l.serial && <SerialChooser productId={l.product_id} value={l.serials} onChange={(sers) => setRepLine(i, { serials: sers, qty: sers.length })} />}</td>
              <td className="r">{l.serial ? <span className="num">{l.qty}</span> : <input type="number" min="0" step={isDecimalUnit(l.unit) ? 'any' : 1} value={l.qty} onChange={(e) => setRepLine(i, { qty: e.target.value })} onWheel={noWheel} aria-label={`Quantity of ${l.name}`} />}</td>
              <td className="r"><input type="number" min="0" step="any" value={l.price} onChange={(e) => setRepLine(i, { price: e.target.value })} onWheel={noWheel} aria-label={`Price of ${l.name}`} /></td>
              <td className="r num">{money(round2((Number(l.qty) || 0) * (Number(l.price) || 0)), false)}</td>
              <td><button type="button" className="x" aria-label={`Remove ${l.name}`} onClick={() => setRepl((r) => r.filter((_, j) => j !== i))}>×</button></td>
            </tr>
          ))}</tbody>
        </table></div></div>}
        {!repl.length && <p className="muted" style={{ marginTop: 6 }}>No replacement yet. Leave it empty only if the customer will choose later — the returned value then stays as customer credit (or is refunded).</p>}
      </>}

      {exchanging ? <>
        <h3 className="xch-title">3. Settle the difference</h3>
        <div className="xch-sum">
          <div><span>Returned value</span><b>{money(value)}</b></div>
          <div><span>Replacement total</span><b>{money(replTotal)}</b></div>
          <div className={paymentNeeded > 0 ? 'due' : refundMax > 0 || (walkIn && diff < 0) ? 'back' : ''}><span>{paymentNeeded > 0 ? 'Customer pays' : walkIn && diff < 0 ? 'Shop gives back' : refundMax > 0 ? 'Available surplus' : 'Amount payable'}</span><b>{money(paymentNeeded > 0 ? paymentNeeded : walkIn && diff < 0 ? -diff : refundMax)}</b></div>
        </div>
        {!walkIn && <p className="muted" style={{ marginTop: 8 }}>Credit applied to replacement: {money(creditUsed)}. Returned value clears existing customer dues first.</p>}
        <div className="form" style={{ marginTop: 12 }}>
          {walkIn && <Field label="Counter account" hint="The returned value and the replacement pass through this account, so only the difference actually changes hands."><Select value={settleAcc} onChange={setSettleAcc} options={accounts} allowEmpty={false} /></Field>}
          {paymentNeeded > 0 && <div className="wide"><PaymentSplit value={pays} onChange={(v) => { setPayTouched(true); setPays(v); }} total={paymentNeeded} label="Customer payment for replacement" /></div>}
          {paymentNeeded > 0 && !walkIn && unpaid > 0.004 && <Field label="Next payment date" hint={`${money(unpaid)} stays due on the new invoice.`}><DateInput min={today()} value={nextPay} onChange={(e) => setNextPay(e.target.value)} /></Field>}
          {diff < 0 && walkIn && <p className="wide muted">Give {money(-diff)} back to the customer from the counter account.</p>}
          {diff < 0 && !walkIn && <>
            <Field label="The extra value">
              <select value={surplusMode} onChange={(e) => setSurplusMode(e.target.value)} aria-label="What to do with the extra value">
                <option value="credit">Keep as customer credit</option>
                <option value="refund" disabled={refundMax <= 0}>Refund money now</option>
              </select>
            </Field>
            {surplusMode === 'refund' && <>
              <Field label="Refund from"><Select value={refundAcc} onChange={setRefundAcc} options={accounts} allowEmpty={false} /></Field>
              <Field label="Refund amount" hint={refundMax < -diff ? `At most ${money(refundMax)}: the rest clears what the customer still owes.` : ''}><input type="number" min="0" max={refundMax} step="any" value={refundAmt} onChange={(e) => setRefundAmt(e.target.value)} /></Field>
            </>}
            {refundMax < -diff && surplusMode === 'credit' && <p className="wide muted">The customer still owes money, so the extra value first reduces that due.</p>}
          </>}
          <Field label="Note" wide><input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Reason for exchange" /></Field>
        </div>
        {problems.length > 0 && value > 0 && <p className="wide" style={{ color: 'var(--warn)', marginTop: 8 }}>{problems[0]}</p>}
      </> : (
      <div className="form" style={{ marginTop: 14 }}>
        <Field label="Return value (after invoice discount)"><input value={money(value)} readOnly /></Field>
        {sale.customer_id ? (
          <Field label="Settle as">
            <select value={mode} onChange={(e) => setMode(e.target.value)}>
              <option value="cash">Refund money now</option>
              <option value="adjust">Adjust customer balance (reduce due / add credit)</option>
            </select>
          </Field>
        ) : <Field label="Settle as"><input value="Refund money (cash sale)" readOnly /></Field>}
        {mode === 'cash' && <>
          <Field label="Refund from"><Select value={acc} onChange={setAcc} options={accounts} allowEmpty={false} /></Field>
          <Field label="Refund amount" hint={sale.customer_id ? (owed > 0 ? `${money(Math.min(owed, value))} of this return clears the unpaid due on this invoice, so at most ${money(maxCash)} can be refunded. Anything not refunded is credited to the customer.` : 'Any amount not refunded is credited to the customer.') : ''}><input type="number" min="0" max={maxCash} step="any" value={amount} onChange={(e) => setAmount(e.target.value)} disabled={!sale.customer_id} /></Field>
        </>}
        <Field label="Note" wide><input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Reason for return" /></Field>
      </div>)}
    </Modal>
  );
}
