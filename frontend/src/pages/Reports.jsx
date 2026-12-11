import ReportSelect from '../components/ReportSelect';
import { ReportDirectory, SalesOverview, StockOverview, useReportPreferences } from '../components/ReportHub';
import { quantityTotal } from '../lib/quantityTotals';
// Stock summary: quantity columns get a Total by unit ("189 pcs · 12.5 kg"); different units are never added together.
const STOCK_QTY = ['stock', 'reserved', 'available', 'age3', 'age6', 'age12', 'expiring', 'expired', 'warranty_unknown', 'age_unknown'];
import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useStore } from '../lib/store';
import { vatSettings } from '../lib/vat';
import { monthStart, today, addDays, money, qty, fdate } from '../lib/format';
import { api } from '../lib/api';
import { PurchaseDetail } from './Purchases';
import { SaleDetail } from './Sales';
import { MoneyReport, AgingReport, IndividualReport } from './PartyReports';
import { StaffReport } from './StaffReport';
import { CommissionReport } from '../components/CommissionReport';
import { OnlineOrdersReport, CourierReport } from '../components/OrderReports';
import DataTable from '../components/DataTable';
import DocViewer, { DOC_PERM } from '../components/DocViewer';
import { ExpenseEdit, expenseCategories } from './Expenses';
import Statement from '../components/Statement';
import { useApi, PageHead, Field, DateRange, ErrorBox, Tabs, Badge, Modal, Btn, Info } from '../components/ui';

const REPORTS = [
  ['sales', 'Sales'], ['service_sales', 'Service'], ['purchases', 'Purchases'], ['sales_returns', 'Sales returns'], ['purchase_returns', 'Purchase returns'], ['sales_exchanges', 'Sales exchanges'],
  ['daily_summary', 'Daily counts'], ['payment_methods', 'Payment methods'], ['product_sales', 'Product-wise sales'],
  ['expenses', 'Expenses'], ['warranty', 'Warranty status'], ['stock_summary', 'Stock summary']
];
// Financial statements (need "See cost price & profit margins"): their own server actions and layout.
const STATEMENTS = { profit_loss: ['report.pnl', 'Profit & loss'], balance_sheet: ['report.balance', 'Balance sheet'] };
const GROUPS = { sales: ['invoice', 'daily', 'monthly', 'yearly'], purchases: ['invoice', 'daily', 'monthly', 'yearly'], payment_methods: ['daily', 'monthly', 'yearly'], expenses: ['list', 'category'] };
const GLABEL = { invoice: 'Invoice-wise', daily: 'Daily', monthly: 'Monthly', yearly: 'Yearly', list: 'Every entry', category: 'By category' };

const PRESETS = [
  ['today', 'Today', () => ({ from: today(), to: today() })],
  ['7', 'Last 7 days', () => ({ from: addDays(today(), -6), to: today() })],
  ['month', 'This month', () => ({ from: monthStart(), to: today() })],
  ['year', 'This year', () => ({ from: today().slice(0, 4) + '-01-01', to: today() })],
  ['all', 'All time', () => ({ from: '', to: '' })]
];

export default function Reports() {
  const { customers, suppliers, accounts, categories, brands, products, can, settings } = useStore();
  const [params] = useSearchParams();
  const canStatements = can('cost');
  // Party reports (own filters, see PartyReports.jsx): what the user may see of customers and suppliers.
  const partyList = [['staff', 'Staff leaderboard'], ['commission', 'Staff commission'], ...(can('pos') ? [['online_orders', 'Online orders'], ['courier', 'Courier report']] : []), ...(can('customers') ? [['due_collections', 'Due collection']] : []), ...(can('suppliers') ? [['supplier_payments', 'Supplier payments']] : []),
    ...(can('customers') || can('suppliers') ? [['aging', 'Aging report (dues by age)'], ['individual', 'Individual report (one customer / supplier)']] : [])];
  const PARTY = Object.fromEntries(partyList);
  const list = canStatements ? [...REPORTS, ...partyList, ['slow_stock', 'Slow-moving stock'], ['supplier_prices', 'Supplier prices'], ['supplier_rebates', 'Supplier rebates'], ['below_cost', 'Sales below cost'], ...Object.entries(STATEMENTS).map(([k, v]) => [k, v[1]])] : [...REPORTS, ...partyList];
  const start = params.get('type');
  const [directory, setDirectory] = useState(!start);
  const [preferences, setPreferences] = useReportPreferences();
  const favorites = preferences.favorites || [];
  const [dueOnly, setDueOnly] = useState(false);
  const [type, setType] = useState(list.some(([key]) => key === start) ? start : 'sales');
  const [lots, setLots] = useState(null);
  const [purchase, setPurchase] = useState(null);
  const [saleId, setSaleId] = useState(null);
  const [returnDoc, setReturnDoc] = useState(null);
  const [expense, setExpense] = useState(null);
  const toast = useStore((x) => x.toast);
  const canSetWarranty = useStore((x) => x.can)('purchase');
  const [slowDays, setSlowDays] = useState(60);
  const slow = type === 'slow_stock';
  const [sf, setSf] = useState({ stock_filter:params.get('filter') || 'all', group_id:'', category_id:'', brand_id:'', product_id:'', include_inactive:false });
  const [group, setGroup] = useState('invoice');
  const [serialView, setSerialView] = useState('');
  const linked = /^\d{4}-\d{2}-\d{2}$/.test(params.get('from') || '') && /^\d{4}-\d{2}-\d{2}$/.test(params.get('to') || '');
  const [range, setRange] = useState(linked ? { from: params.get('from'), to: params.get('to') } : PRESETS[2][2]());
  const [preset, setPreset] = useState(linked ? '' : 'month');
  const [status, setStatus] = useState('active');
  const [party, setParty] = useState('');
  const [wst, setWst] = useState('all');
  const [vatOnly, setVatOnly] = useState(false);
  const vatPick = (() => { const v = vatSettings(settings); return v.on && v.rate > 0 && v.mode === 'choose' ? v : null; })();
  const stock = type === 'stock_summary';
  const statement = STATEMENTS[type];
  const sheet = type === 'balance_sheet';
  const groups = stock ? ['product','group','category','lots'] : GROUPS[type];
  const g = groups ? (groups.includes(group) ? group : groups[0]) : '';
  const serialViewAvailable = stock && (g === 'product' || g === 'lots');
  const showSerials = serialViewAvailable && (serialView ? serialView === 'with' : g === 'lots');
  const salesReturns = type === 'sales_returns' || type === 'sales_exchanges';
  const payload = stock ? { type, group:g, ...sf, show_serials: showSerials } : { type: salesReturns ? 'sales_returns' : type, ...range, group: g, status: type === 'warranty' ? wst : status, customer_id: type === 'sales' ? party : '', ...(type === 'sales' && vatPick && vatOnly ? { vat_only: true } : {}), supplier_id: type === 'purchases' ? party : '', account_id: type === 'payment_methods' ? party : '', ...(type === 'supplier_prices' ? { group_id: sf.group_id, brand_id: sf.brand_id, product_id: sf.product_id } : {}) };
  const partyType = !!PARTY[type];
  const rep = useApi(statement ? statement[0] : 'reports', statement ? (sheet ? {} : { from: range.from, to: range.to }) : slow ? { type, days: slowDays } : payload, [], { skip: partyType });
  const r = rep.data;
  const title = type === 'sales_exchanges' ? r?.title.replace(/^Sales Returns/, 'Sales Exchanges') : r?.title;
  const rows = salesReturns
    ? (r?.rows || []).filter((row) => (row.type === 'exchange') === (type === 'sales_exchanges'))
    : r?.rows || [];
  const returnType = salesReturns ? 'sreturn' : type === 'purchase_returns' ? 'preturn' : '';
  const openInvoice = type === 'sales' && g === 'invoice' && can('pos') && !rep.loading && !rep.error;
  let openReportRow;
  if (openInvoice) {
    openReportRow = (row) => { if (row.id) setSaleId(row.id); };
  } else if (!rep.loading && !rep.error && type === 'purchases' && g === 'invoice' && can('purchase')) {
    openReportRow = (row) => { if (row.id) setPurchase(row.id); };
  } else if (!rep.loading && !rep.error && returnType && can(DOC_PERM[returnType])) {
    openReportRow = (row) => {
      if (row.id) setReturnDoc({ type: returnType, id: row.id, no: row.return_no, title: row.type === 'exchange' ? 'Sales exchange' : undefined });
    };
  } else if (!rep.loading && !rep.error && type === 'expenses' && g === 'list') {
    openReportRow = (row) => { if (row.id) setExpense(row); };
  } else if (stock && canSetWarranty) {
    openReportRow = (row) => {
      if (row.unset_lots?.length === 1) setPurchase(row.unset_lots[0].purchase_id);
      else if (row.unset_lots?.length) setLots(row);
      else toast(row.warranty_unknown > 0 ? 'This stock has no purchase record, so there is no purchase to put the date on.' : 'Supplier warranty is already set for this stock.', 'ok');
    };
  }
  const openReport = (next) => {
    setType(next); setParty(''); setDueOnly(false); setDirectory(false);
  };
  const toggleFavorite = (id) => setPreferences({ ...preferences, favorites: favorites.includes(id) ? favorites.filter((x) => x !== id) : [...favorites, id] });
  const canSaveView = ['sales', 'service_sales', 'stock_summary'].includes(type);
  const saved = preferences.views?.[type];
  const saveView = () => {
    setPreferences({ ...preferences, views: { ...preferences.views, [type]: { group, range, preset, status, party, sf, serialView, vatOnly } } });
    toast('View saved on this device', 'ok');
  };
  const restoreView = () => {
    setGroup(saved.group); setRange(saved.range); setPreset(saved.preset); setStatus(saved.status);
    setParty(saved.party); setSf(saved.sf); setSerialView(saved.serialView); setVatOnly(saved.vatOnly); setDueOnly(false);
  };
  const header = <>
    <PageHead title="Reports hub" sub="Search reports, pin favorites and export the results.">
      <Btn aria-expanded={directory} onClick={() => setDirectory((open) => !open)}>{directory ? 'Hide reports list' : 'Browse reports'}</Btn>
      {canSaveView && <Btn onClick={saveView}>Save view</Btn>}
      {canSaveView && saved && <Btn onClick={restoreView}>Restore saved view</Btn>}
    </PageHead>
    {directory && <ReportDirectory reports={list} favorites={favorites} onFavorite={toggleFavorite} onOpen={openReport} />}
  </>;
  const picker = <Field label="Report"><ReportSelect value={type} onChange={(e) => openReport(e.target.value)}>{list.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</ReportSelect></Field>;
  if (partyType) {
    return (
      <>
        {header}
        {type === 'due_collections' && <MoneyReport key="c" kind="customer" picker={picker} />}
        {type === 'supplier_payments' && <MoneyReport key="s" kind="supplier" picker={picker} />}
        {type === 'aging' && <AgingReport picker={picker} />}
        {type === 'individual' && <IndividualReport picker={picker} />}
        {type === 'staff' && <StaffReport picker={picker} />}
        {type === 'commission' && <CommissionReport picker={picker} />}
        {type === 'online_orders' && <OnlineOrdersReport picker={picker} />}
        {type === 'courier' && <CourierReport picker={picker} />}
      </>
    );
  }

  return (
    <>
      {header}
      <div className="filters">
        {picker}
        {groups && !statement && <Field label="View"><ReportSelect value={g} onChange={(e) => { setGroup(e.target.value); setDueOnly(false); }}>{groups.map((x) => <option key={x} value={x}>{GLABEL[x] || ({product:'By product',group:'By product group',category:'By category',lots:'Purchase lots & warranty'})[x]}</option>)}</ReportSelect></Field>}
        {slow && <div className="field"><span className="field-label">Not sold in the last</span><Tabs tabs={[30, 60, 90, 180, 365].map((n) => [n, `${n} days`])} value={slowDays} onChange={setSlowDays} /></div>}
        {!stock && !sheet && !slow && <Field label="Period"><Tabs tabs={PRESETS.map(([v, l]) => [v, l])} value={preset} onChange={(v) => { setPreset(v); setRange(PRESETS.find((p) => p[0] === v)[2]()); }} /></Field>}
        {!stock && !sheet && !slow && <Field label="Custom range"><DateRange {...range} onChange={(x) => { setPreset(''); setRange(x); }} /></Field>}
        {stock && <>
          {serialViewAvailable && <Field label="Serial numbers"><ReportSelect value={showSerials ? 'with' : 'without'} onChange={(e) => setSerialView(e.target.value)}>
            <option value="without">Without serials</option>
            <option value="with">With serials</option>
          </ReportSelect></Field>}
          <Field label="Stock filter"><ReportSelect value={sf.stock_filter} onChange={e=>setSf({...sf,stock_filter:e.target.value})}>{[['all','All stock products'],['in','In stock'],['out','Out of stock'],['age3','Stock over 3 months'],['age6','Stock over 6 months'],['age12','Stock over 1 year'],['idle3','No net sales for 3 months'],['idle6','No net sales for 6 months'],['idle12','No net sales for 1 year'],['expiring','Supplier warranty: next 30 days'],['expired','Supplier warranty expired'],['warranty_unknown','Supplier warranty not set'],['age_unknown','Stock age unknown'],['reserved','Reserved for repair']].map(([v,l])=><option key={v} value={v}>{l}</option>)}</ReportSelect></Field>
          <Field label="Product group"><ReportSelect value={sf.group_id} options={categories.filter(x=>!x.parent_id)} placeholder="All product groups" onChange={v=>setSf({...sf,group_id:v,category_id:'',product_id:''})}/></Field>
          <Field label="Category"><ReportSelect value={sf.category_id} options={categories.filter(x=>x.parent_id && (!sf.group_id || x.parent_id===sf.group_id))} placeholder="All categories" onChange={v=>setSf({...sf,category_id:v,product_id:''})}/></Field>
          <Field label="Brand"><ReportSelect value={sf.brand_id} options={brands} placeholder="All brands" onChange={v=>setSf({...sf,brand_id:v,product_id:''})}/></Field>
          <Field label="Product"><ReportSelect value={sf.product_id} options={products.filter(x=>!x.service && (!sf.group_id || x.category_id===sf.group_id) && (!sf.category_id || x.subcategory_id===sf.category_id) && (!sf.brand_id || x.brand_id===sf.brand_id))} placeholder="All products" onChange={v=>setSf({...sf,product_id:v})}/></Field>
          <label className="check"><input type="checkbox" checked={sf.include_inactive} onChange={e=>setSf({...sf,include_inactive:e.target.checked})}/> Include inactive</label>
        </>}
        {type === 'supplier_prices' && <>
          <Field label="Product group"><ReportSelect value={sf.group_id} options={categories.filter((x) => !x.parent_id)} placeholder="All product groups" onChange={(v) => setSf({ ...sf, group_id: v, product_id: '' })} /></Field>
          <Field label="Brand"><ReportSelect value={sf.brand_id} options={brands} placeholder="All brands" onChange={(v) => setSf({ ...sf, brand_id: v, product_id: '' })} /></Field>
          <Field label="Product"><ReportSelect value={sf.product_id} options={products.filter((x) => !x.service && (!sf.group_id || x.category_id === sf.group_id) && (!sf.brand_id || x.brand_id === sf.brand_id))} placeholder="All products" onChange={(v) => setSf({ ...sf, product_id: v })} /></Field>
        </>}
        {type === 'sales' && <Field label="Customer"><ReportSelect value={party} onChange={setParty} options={customers} placeholder="All customers" /></Field>}
        {type === 'sales' && vatPick && <label className="check"><input type="checkbox" checked={vatOnly} onChange={(e) => setVatOnly(e.target.checked)} /> {vatPick.label} invoices only</label>}
        {type === 'purchases' && <Field label="Supplier"><ReportSelect value={party} onChange={setParty} options={suppliers} placeholder="All suppliers" /></Field>}
        {type === 'payment_methods' && <Field label="Account"><ReportSelect value={party} onChange={setParty} options={accounts} placeholder="All accounts" /></Field>}
        {['sales', 'purchases', 'sales_returns', 'sales_exchanges', 'purchase_returns', 'expenses'].includes(type) && (
          <Field label="Status"><ReportSelect value={status} onChange={(e) => setStatus(e.target.value)}><option value="active">Active only</option><option value="cancelled">Cancelled only</option><option value="all">All</option></ReportSelect></Field>
        )}
        {type === 'warranty' && <Field label="Claim status"><ReportSelect value={wst} onChange={(e) => setWst(e.target.value)}>
          <option value="all">All</option><option value="open">Open (not delivered)</option>{['Pending', 'Sent to Vendor', 'Repaired', 'Replaced', 'Delivered', 'Rejected'].map((s) => <option key={s}>{s}</option>)}
        </ReportSelect></Field>}
      </div>
      <ErrorBox error={rep.error} onRetry={rep.reload} />
      {type === 'sales' && r?.totals && <div hidden={rep.loading || !!rep.error}>
        <SalesOverview report={r} payload={payload} canCost={canStatements} invoiceView={g === 'invoice'} dueOnly={dueOnly}
          onDue={() => setDueOnly((x) => !x)} onService={() => openReport('service_sales')} refresh={rep.reload} />
      </div>}
      {stock && r?.quantities && !rep.loading && !rep.error && <StockOverview report={r} canCost={canStatements}
        onStockFilter={() => { setGroup('product'); setSf({ ...sf, stock_filter: 'idle3' }); }}
        onWarranty={() => { setGroup('lots'); setSerialView('with'); setSf({ ...sf, stock_filter: 'expiring' }); }} />}
      {stock && r?.quantities && <div className="stock-report-summary">{r.quantities.map(x=><div className="card" key={x.unit}><b>{x.unit}</b><span>{r.quantity_scope==='lots'?'Filtered lot quantity':'Stock'} {qty(x.stock)}{r.quantity_scope!=='lots' && <> · Available {qty(x.available)} · Reserved {qty(x.reserved)}</>}</span><span>Over 3 / 6 / 12 months: {qty(x.age3)} / {qty(x.age6)} / {qty(x.age12)}</span><span>Warranty ending {qty(x.expiring)} · Expired {qty(x.expired)} · Not set {qty(x.warranty_unknown)}</span></div>)}</div>}
      {stock && <p className="muted summary-note">Stock in hand today. Age and warranty come from purchases.<Info wide>{r?.note ? <>{r.note} </> : null}Quantities are kept separate by unit; age groups overlap (an item over 1 year is also over 3 and 6 months). Use the Columns button to show or hide columns.</Info></p>}
      {slow && r?.slow && (
        <div className="om-kpis">
          <div className="card"><span>Money tied up</span><b className="warn">{money(r.slow.tied)}</b><small>at purchase cost</small></div>
          <div className="card"><span>Products</span><b>{r.slow.products}</b><small>not sold in the last {r.slow.days} days</small></div>
          <div className="card"><span>Share of stock value</span><b>{r.slow.share}%</b><small>of {money(r.slow.stock_value)} total stock</small></div>
        </div>
      )}
      {r?.below_cost && (
        <div className="om-kpis">
          <div className="card"><span>Lines sold below cost</span><b className="bad">{r.below_cost.lines}</b><small>on {r.below_cost.invoices} invoice{r.below_cost.invoices === 1 ? '' : 's'}</small></div>
          <div className="card"><span>Money lost against cost</span><b className="bad">{money(r.below_cost.loss)}</b><small>cost − what the customer paid</small></div>
        </div>
      )}
      {r?.rebates && (
        <>
          <div className="om-kpis">
            <div className="card"><span>Rebates received</span><b className="ok">{money(r.rebates.received)}</b><small>{r.rebates.count} in this period</small></div>
            <div className="card"><span>Promised, not received</span><b className="warn">{money(r.rebates.promised)}</b><small>{r.rebates.promised_count} waiting (all dates)</small></div>
            <div className="card"><span>Best supplier</span><b>{r.rebates.by_supplier[0]?.supplier || '—'}</b><small>{r.rebates.by_supplier[0] ? money(r.rebates.by_supplier[0].amount) : 'no rebates in this period'}</small></div>
          </div>
          {(r.rebates.by_supplier.length > 1 || r.rebates.by_kind.length > 1) && (
            <div className="rb-split">
              <div className="card"><b>By supplier</b>{r.rebates.by_supplier.map((x) => <div key={x.supplier}><span>{x.supplier} <small className="muted">({x.count})</small></span><b>{money(x.amount)}</b></div>)}</div>
              <div className="card"><b>By kind</b>{r.rebates.by_kind.map((x) => <div key={x.kind}><span>{x.kind}</span><b>{money(x.amount)}</b></div>)}</div>
            </div>
          )}
        </>
      )}
      {type === 'sales' && r?.totals?.total > 0 && (() => {
        const v = vatSettings(settings);
        if (!v.on || !(v.rate > 0) || (v.mode !== 'always' && !(vatPick && vatOnly)) || status === 'cancelled') return null;
        const vat = Math.round(r.totals.total * v.rate / (100 + v.rate) * 100) / 100;
        return <div className="om-kpis pr-kpis">
          <div className="card"><span>{v.label} included in these sales</span><b>{money(vat)}</b><small>{v.rate}% inside {money(r.totals.total)}</small></div>
          <div className="card"><span>Sales without {v.label}</span><b>{money(Math.round((r.totals.total - vat) * 100) / 100)}</b><small>before returns</small></div>
        </div>;
      })()}
      {r?.summary && (
        <div className="row" style={{ marginBottom: 12 }}>{Object.entries(r.summary).map(([k, v]) => <Badge key={k} tone={k === 'Delivered' ? 'muted' : k === 'Pending' ? 'warn' : 'info'}>{k}: {v}</Badge>)}</div>
      )}
      {type === 'service_sales' && r?.title.startsWith('Service Sales') && !rep.loading && !rep.error && (
        <div className="om-kpis">
          <div className="card"><span>Service sales</span><b>{money(r.totals.revenue)}</b></div>
          <div className="card"><span>Service returns</span><b>{money(r.totals.refunds)}</b></div>
          <div className="card"><span>Net service revenue</span><b>{money(r.totals.net)}</b></div>
          {canStatements && <div className="card"><span>Total service profit</span><b>{money(r.totals.profit)}</b></div>}
        </div>
      )}
      {statement ? (r?.lines ? <Statement s={r} shopName={settings.shop_name || 'Karvio'} /> : rep.loading ? <div className="card"><span className="sr-only">Loading…</span><div className="loading-lines"><span className="bone" style={{ height: 14, width: '40%' }} /><span className="bone" style={{ height: 12 }} /><span className="bone" style={{ height: 12, width: '80%' }} /></div></div> : null) : <>
      {r && <h2 style={{ marginBottom: 10 }}>{title}</h2>}
      <div className={stock ? 'stock-summary-report' : ''}><DataTable columnPicker title={title || 'Report'} loading={rep.loading} rows={type === 'sales' && g === 'invoice' && dueOnly ? rows.filter((row) => row.due_now > 0) : rows} onRowClick={openReportRow} totals={stock || salesReturns || (type === 'sales' && g === 'invoice' && dueOnly) ? undefined : r?.totals} sumFilter={(row) => status === 'cancelled' || row.status === undefined || row.status === 'active'}
        rowClass={(row) => (row.status === 'cancelled' ? 'dim' : row.cheapest ? 'best' : '')}
        columns={(r?.columns || []).filter((c) => !stock || showSerials || !['serial', 'serial_numbers'].includes(c.key)).map((c) => ({ ...c, ...(stock && STOCK_QTY.includes(c.key) ? { sum: true, total: (rows) => quantityTotal(rows, c.key) } : {}), ...((type === 'product_sales' && c.key === 'qty') || (type === 'service_sales' && ['qty', 'returned_qty'].includes(c.key)) ? { total: rows => quantityTotal(rows, c.key) } : type==='daily_summary' && c.key==='items' ? {total:rows=>quantityTotal(rows,'item_quantities')} : {}), ...(stock && c.type==='money' && c.sum ? {total:rows=>Math.round(rows.reduce((n,row)=>n+(Number(row[c.key]) || 0),0)*100)/100} : {}), className: c.key === 'serial_numbers' ? 'stock-serial-numbers' : c.key === 'items' || c.key === 'items_text' || c.key === 'issue' ? 'clip' : '' }))} /></div>
      {stock && canSetWarranty && sf.stock_filter === 'warranty_unknown' && <p className="muted">Click a product to open its purchase and set the supplier warranty date.</p>}
      {lots && !purchase && <WarrantyLots row={lots} onClose={() => setLots(null)} onOpen={setPurchase} />}
      {returnDoc && <DocViewer doc={returnDoc} onClose={() => setReturnDoc(null)} />}
      {expense && (expense.status === 'active' && can('expenses')
        ? <ExpenseEdit expense={expense} cats={expenseCategories(settings)} onClose={() => setExpense(null)} onSaved={() => { setExpense(null); rep.reload(); }} />
        : <Modal open title={`Expense — ${expense.category}`} onClose={() => setExpense(null)} footer={<Btn onClick={() => setExpense(null)}>Close</Btn>}>
            <dl className="form">
              <div><dt>Date</dt><dd>{fdate(expense.date)}</dd></div>
              <div><dt>Amount</dt><dd>{money(expense.amount)}</dd></div>
              <div><dt>Paid from</dt><dd>{expense.account_name || '—'}</dd></div>
              <div><dt>Recorded by</dt><dd>{expense.user || '—'}</dd></div>
              <div><dt>Status</dt><dd>{expense.status}</dd></div>
              <div><dt>Note</dt><dd>{expense.note || '—'}</dd></div>
            </dl>
          </Modal>)}
      {saleId && <SaleDetail id={saleId} onClose={() => setSaleId(null)} onChanged={rep.reload} />}
      {purchase && <PurchaseDetail id={purchase} onClose={() => { setPurchase(null); setLots(null); }} onChanged={rep.reload} />}
      {r?.totals && type === 'sales' && g === 'invoice' && status === 'all' && <p className="muted">Totals count active invoices only; cancelled ones are shown struck through.</p>}
      </>}
    </>
  );
}

/** Stock report → a product with several purchases still in stock without a supplier warranty date: choose which one to open. */
function WarrantyLots({ row, onClose, onOpen }) {
  return (
    <Modal open size="md" title={`Supplier warranty not set — ${row.name}`} onClose={onClose} footer={<Btn onClick={onClose}>Close</Btn>}>
      <p className="muted" style={{ marginTop: 0 }}>Stock from these purchases is still in the shop without a supplier warranty date. Open a purchase to set it.</p>
      {row.unset_lots.map((l) => (
        <div className="sw-lot" key={l.item_id}>
          <div><b>{l.invoice_no}</b> · {l.supplier || 'No supplier'}<small>{l.date ? `Bought ${fdate(l.date)} · ` : ''}{l.qty} {row.unit} still in stock</small></div>
          <span />
          <Btn size="sm" kind="primary" onClick={() => onOpen(l.purchase_id)} aria-label={`Open purchase ${l.invoice_no}`}>Open purchase</Btn>
        </div>
      ))}
    </Modal>
  );
}
