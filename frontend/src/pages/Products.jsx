import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useStore } from '../lib/store';
import { api } from '../lib/api';
import { money, qty as fqty, isDecimalUnit, isLifetime, warrantyText, parseWarrantyDays, fdate, today, pickedName } from '../lib/format';
import DataTable from '../components/DataTable';
import { stockQuantityTotal, stockMoneyTotal } from '../lib/stockTotals';
import { imeiOn, isImei } from '../lib/imei';
import ProductImport, { exportProducts } from '../components/ProductImport';
import PriceList from '../components/PriceList';
import ProductBulkEdit from '../components/ProductBulkEdit';
import PurchaseOrderForm, { suggestQty } from '../components/PurchaseOrderForm';
import { useNavigate } from 'react-router-dom';
import { Link } from 'react-router-dom';
import { PageHead, Modal, Btn, ClearFiltersButton, Field, Badge, Select, Empty, useAction, useConfirm, noWheel, Info } from '../components/ui';

/** A–Z by name, so the pickers in the product form are easy to scan. */
const az = (list) => [...list].sort((a, b) => String(a.name ?? '').localeCompare(String(b.name ?? ''), undefined, { sensitivity: 'base', numeric: true }));

const blank = { name: '', sku: '', barcode: '', category_id: '', subcategory_id: '', brand_id: '', unit: 'pcs', roll_length: '', cost_price: '', sale_price: '', wholesale_price: '', low_stock: '', has_warranty: false, warranty_type: 'serial', warranty_days: 0, active: true, service: false, description: '' };
// Auto name = Brand + Product group + Category + Model + optional # description.
export const nameKey = (s) => String(s || '').trim().replace(/\s+/g, ' ').toLowerCase();

export default function Stock() {
  const { products, categories, brands, can } = useStore();
  const [params] = useSearchParams();
  const [f, setF] = useState({ cat: '', sub: '', brand: '', qty: params.get('qty') ?? '', low: params.get('low') === '1', inactive: false });
  const [edit, setEdit] = useState(null);
  const [adj, setAdj] = useState(null);
  const [dialog, setDialog] = useState('');
  const [bulk, setBulk] = useState(null); // { rows, clear } — ticked products to edit together
  const [order, setOrder] = useState(null); // ticked products to put on a purchase order
  const nav = useNavigate();
  const lowDef = Number(useStore.getState().settings.low_stock_default || 5);

  const catMap = useMemo(() => Object.fromEntries(categories.map((c) => [c.id, c.name])), [categories]);
  const brandMap = useMemo(() => Object.fromEntries(brands.map((b) => [b.id, b.name])), [brands]);
  const tops = categories.filter((c) => !c.parent_id);
  const subs = categories.filter((c) => c.parent_id && (!f.cat || c.parent_id === f.cat));

  const rows = useMemo(() => products.filter((p) => {
    if (!f.inactive && !p.active) return false;
    if (f.cat && p.category_id !== f.cat) return false;
    if (f.sub && p.subcategory_id !== f.sub) return false;
    if (f.brand && p.brand_id !== f.brand) return false;
    if (f.qty !== '' && (p.service || Number(p.stock) !== Number(f.qty))) return false;
    if (f.low && (p.service || p.stock > (p.low_stock > 0 ? p.low_stock : lowDef))) return false;
    return true;
  }).map((p) => ({ ...p, group: catMap[p.category_id] || '', category: catMap[p.subcategory_id] || '', brand: brandMap[p.brand_id] || '', value: Number.isFinite(p.inventory_cost) ? p.inventory_cost : p.stock * (p.cost_price || 0) })), [products, f, catMap, brandMap, lowDef]);

  // Without "See stock quantities" the server sends only in stock / out of stock: no numbers, totals or quantity filters here.
  const qtyOn = can({ any: ['stock.qty', 'products', 'purchase', 'reports'] });
  const cols0 = [
    { key: 'name', label: 'Product', render: (r) => <div className="catalog-product"><b>{r.name}</b>{!r.active && <> <Badge>inactive</Badge></>}{(r.sku || r.barcode) && <div className="catalog-code muted">{[r.sku, r.barcode].filter(Boolean).join(' / ')}</div>}</div> , value: (r) => r.name },
    { key: 'group', label: 'Product group' },
    { key: 'category', label: 'Category' },
    { key: 'brand', label: 'Brand' },
    { key: 'stock', label: 'Stock', type: 'num', sum: true, total: (rows) => stockQuantityTotal(rows, 'stock'), render: (r) => r.service ? <Badge tone="info">Service</Badge> : <b style={{ color: r.stock <= 0 ? 'var(--bad)' : r.stock <= (r.low_stock > 0 ? r.low_stock : lowDef) ? 'var(--warn)' : undefined }}>{fqty(r.stock, r.unit)}</b> },
    { key: 'unit', label: 'Unit' },
    { key: 'reserved', label: 'Reserved for repairs', type: 'num', sum: true, total: (rows) => stockQuantityTotal(rows, 'reserved') },
    { key: 'available', label: 'Available to sell', type: 'num', sum: true, total: (rows) => stockQuantityTotal(rows, 'available') },
    // Unit prices have no total; the two values below are the money in stock (at cost and at the selling price).
    ...(can('cost') ? [{ key: 'cost_price', label: 'Unit cost', type: 'money' }] : []),
    { key: 'sale_price', label: 'Unit price', type: 'money' },
    ...(can('cost') ? [{ key: 'value', label: 'Stock value (cost)', type: 'money', sum: true, total: (rows) => stockMoneyTotal(rows, 'cost_price') }] : []),
    { key: 'sale_value', label: 'Stock value (price)', type: 'money', sum: true, value: (r) => (r.service ? 0 : (Number(r.stock) || 0) * (Number(r.sale_price) || 0)), total: (rows) => stockMoneyTotal(rows, 'sale_price') },
    { key: 'warranty', label: 'Warranty', value: (r) => (r.has_warranty ? `${isLifetime(r.warranty_days) ? 'Lifetime' : `${r.warranty_days}d`} ${isImei(r) ? 'IMEI' : r.warranty_type === 'serial' ? 'serial' : 'invoice'}` : ''), render: (r) => r.has_warranty ? <Badge tone="violet">{isLifetime(r.warranty_days) ? 'Lifetime' : `${r.warranty_days}d`} · {isImei(r) ? 'IMEI' : r.warranty_type === 'serial' ? 'serial' : 'invoice'}</Badge> : '' },
    ...(can('products') ? [{ key: 'act', label: '', noSort: true, noExport: true, render: (r) => !r.service && !(r.has_warranty && r.warranty_type === 'serial') && <Btn size="sm" onClick={(e) => { e.stopPropagation(); setAdj(r); }}>Adjust</Btn> }] : [])
  ];
  const cols = qtyOn ? cols0 : [
    cols0.find((c) => c.key === 'name'), { key: 'group', label: 'Product group' }, { key: 'category', label: 'Category' }, { key: 'brand', label: 'Brand' },
    { key: 'stock', label: 'Stock', value: (r) => (r.service ? 'Service' : r.stock > 0 ? 'In stock' : 'Out of stock'), render: (r) => r.service ? <Badge tone="info">Service</Badge> : r.stock > 0 ? <Badge tone="ok">In stock</Badge> : <Badge tone="bad">Out of stock</Badge> },
    { key: 'sale_price', label: 'Price', type: 'money' },
    cols0.find((c) => c.key === 'warranty')
  ];

  return (
    <>
      <PageHead title="Product" sub={qtyOn ? 'Filter by product group, category, brand or an exact stock quantity — 0 shows everything out of stock.' : 'Filter by product group, category or brand.'}>
        <Btn onClick={() => setDialog('prices')}>Price list</Btn>
        {can('products') && <Btn onClick={() => exportProducts(products, categories, brands)} title="All products in the import layout">Export</Btn>}
        {can('products') && <Btn onClick={() => setDialog('import')}>Import</Btn>}
        {can('products') && <Btn kind="primary" onClick={() => setEdit({ ...blank, low_stock: '' })}>Add product</Btn>}
      </PageHead>
      {dialog === 'import' && <ProductImport onClose={() => setDialog('')} />}
      {dialog === 'prices' && <PriceList onClose={() => setDialog('')} />}

      <>
          <div className="filters catalog-filters">
            <Field label="Product group"><Select value={f.cat} onChange={(v) => setF({ ...f, cat: v, sub: '' })} options={az(tops)} placeholder="All groups" data-search /></Field>
            <Field label="Category"><Select value={f.sub} onChange={(v) => setF({ ...f, sub: v })} options={az(subs.map((c) => ({ ...c, name: f.cat ? c.name : `${catMap[c.parent_id]} / ${c.name}` })))} placeholder="All categories" data-search /></Field>
            <Field label="Brand"><Select value={f.brand} onChange={(v) => setF({ ...f, brand: v })} options={az(brands)} placeholder="All brands" data-search /></Field>
            {qtyOn && <><Field label="Exact stock qty"><input type="number" step="any" value={f.qty} onChange={(e) => setF({ ...f, qty: e.target.value })} onWheel={noWheel} placeholder="e.g. 0" style={{ width: 120, minWidth: 0 }} /></Field>
            <label className="check"><input type="checkbox" checked={f.low} onChange={(e) => setF({ ...f, low: e.target.checked })} /> Low stock only</label></>}
            <label className="check"><input type="checkbox" checked={f.inactive} onChange={(e) => setF({ ...f, inactive: e.target.checked })} /> Show inactive</label>
            <ClearFiltersButton onClick={() => setF({ cat: '', sub: '', brand: '', qty: '', low: false, inactive: false })} />
          </div>
          <DataTable title="Stock report" exportMeta={{ period: `Stock on ${fdate(today())}`, filters: [pickedName('Group', f.cat, tops), pickedName('Category', f.sub, subs), pickedName('Brand', f.brand, brands), f.qty !== '' && f.qty !== undefined ? `Stock qty: ${f.qty}` : '', f.low ? 'Low stock only' : '', f.inactive ? 'Inactive included' : ''] }} rows={rows} columns={cols} sumFilter={(r) => !r.service} onRowClick={can('products') ? (r) => setEdit(r) : undefined}
            selectionActions={can('products') || can('purchase') ? (picked, clear) => {
              const stock = picked.filter((r) => !r.service);
              return <>
                {can('purchase') && stock.length > 0 && <Btn size="sm" onClick={() => setOrder({ items: stock.map((r) => ({ product_id: r.id, qty: suggestQty(r, lowDef) })), clear })} title="Make a purchase order for the ticked products">Order {stock.length}</Btn>}
                {can('products') && <Btn size="sm" kind="primary" onClick={() => setBulk({ rows: picked, clear })}>Edit {picked.length} product{picked.length === 1 ? '' : 's'}</Btn>}
              </>;
            } : undefined}
            empty={products.length ? <Empty icon="search" title="No products match these filters">Clear a filter above, or tick "Show inactive" to include hidden products.</Empty>
              : <Empty icon="box" title="No products yet" action={<>{can('products') && <Btn onClick={() => setDialog('import')}>Import from Excel</Btn>}{can('purchase') && <Link to="/purchase-new" className="btn">Record a purchase</Link>}{can('products') && <Btn kind="primary" onClick={() => setEdit({ ...blank, low_stock: '' })}>Add product</Btn>}</>}>Add your first product. Its cost comes from purchases; the selling price from a purchase or the Price manager.</Empty>} />
          {qtyOn && <p className="muted" style={{ fontSize: 12, marginTop: 8 }}>Totals cover every matching product, on all pages.<Info wide>Quantities are grouped by unit; services are excluded. Cost and Stock value totals = stock × unit cost; Price total = stock × selling price, including reserved stock.</Info></p>}
      </>

      {edit && <ProductForm initial={edit} onClose={() => setEdit(null)} />}
      {adj && <AdjustForm product={adj} onClose={() => setAdj(null)} />}
      {bulk && <ProductBulkEdit rows={bulk.rows} onClose={() => setBulk(null)} onDone={bulk.clear} />}
      {order && <PurchaseOrderForm initial={{ items: order.items }} onClose={() => setOrder(null)} onSaved={() => { order.clear(); nav('/purchase-orders'); }} />}
    </>
  );
}

function ProductForm({ initial, onClose }) {
  const { categories, brands, warrantyPeriods, units, products, refresh, can } = useStore();
  const catName = (id) => categories.find((c) => c.id === id)?.name || '';
  const shortText = value => String(value || '').trim().replace(/\s+/g, ' ');
  const descriptionSuffix = value => String(value || '').trim() ? ' #' + String(value) : '';
  const autoName = x => {
    const base = [brands.find(b=>b.id===x.brand_id)?.name, catName(x.category_id), catName(x.subcategory_id), shortText(x.sku)].filter(Boolean).join(' ');
    return base + descriptionSuffix(x.description);
  };
  const changeDescription = value => setF(cur=>{
    const next={...cur,description:value};
    if(auto)return {...next,name:autoName(next)};
    const suffix=descriptionSuffix(cur.description);
    const base=suffix&&cur.name.endsWith(suffix)?cur.name.slice(0,-suffix.length):cur.name;
    return {...next,name:base+descriptionSuffix(value)};
  });
  // "IMEI (mobile)" is shown as its own tracking choice; it is saved as serial tracking plus imei: true.
  const [f, setF] = useState({ ...initial, service: initial.service === true || initial.service === 'true', ...(isImei(initial) ? { warranty_type: 'imei' } : {}) });
  const phoneShop = imeiOn() || isImei(initial);
  // "Or custom days": a number, or the word Lifetime. null = the box shows the chosen period.
  const [wTxt, setWTxt] = useState(null);
  const wBad = wTxt !== null && parseWarrantyDays(wTxt) === null;
  // The name follows brand → group → category → model → description until the user types their own name.
  const [auto, setAuto] = useState(() => !initial.id || !initial.name || initial.name === autoName(initial));
  const setPart = (patch) => setF((cur) => { const next = { ...cur, ...patch }; return auto ? { ...next, name: autoName(next) } : next; });
  const dup = nameKey(f.name) && products.find((p) => p.id !== f.id && nameKey(p.name) === nameKey(f.name));
  const [busy, run] = useAction();
  const [confirmUI, ask] = useConfirm();
  const s = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const tops = categories.filter((c) => !c.parent_id);
  const subs = categories.filter((c) => c.parent_id && c.parent_id === f.category_id);
  const isNew = !f.id;
  // A new stock product needs every part of its full name: group, category, brand, model and unit.
  const need = isNew && !f.service;
  const [tried, setTried] = useState(false);
  const missing = need ? [['category_id', 'Product group'], ['subcategory_id', 'Category'], ['brand_id', 'Brand'], ['sku', 'SKU / model'], ['unit', 'Selling unit']].filter(([k]) => !String(f[k] || '').trim()) : [];
  const miss = (k) => tried && missing.some(([x]) => x === k) ? 'Required' : undefined;
  const req = (label) => need ? <>{label} <span className="req" aria-hidden="true">*</span></> : label;
  const save = async () => {
    if (dup) return useStore.getState().toast(`"${dup.name}" already exists`, 'err');
    if (missing.length) { setTried(true); return useStore.getState().toast(`Fill in ${missing.map(([, l]) => l).join(', ')} before adding the product`, 'err'); }
    if (f.has_warranty && wBad) return useStore.getState().toast('Warranty days: write a number of days, or Lifetime', 'err');
    // Prices are not part of the product form: cost comes from purchases, retail / wholesale from the Price manager.
    const { cost_price, sale_price, wholesale_price, ...rest } = f;
    const imeiPick = rest.warranty_type === 'imei';
    const data = { ...rest, warranty_type: imeiPick ? 'serial' : rest.warranty_type, ...(phoneShop ? { imei: imeiPick && rest.has_warranty && !rest.service } : {}) };
    await run(() => api('product.save', need ? { ...data, full_name_check: true } : data), isNew ? 'Product added — set its price when you purchase it, or in Price manager' : 'Product updated');
    await refresh('products'); onClose();
  };
  const remove = async () => {
    if (!(await ask({ title: 'Delete product?', message: 'Delete this unused product? Products with history cannot be deleted.' }))) return;
    // The server refuses a product with stock or history (the reason is shown as a message) and changes nothing.
    try { await run(() => api('product.delete', { id: f.id }), 'Product deleted'); } catch { return; }
    await refresh('products'); onClose();
  };
  return (
    <Modal open onClose={onClose} size="lg" title={isNew ? 'Add product' : `Edit — ${initial.name}`}
      footer={<>{!isNew && <Btn kind="danger" disabled={!!initial.has_history || Number(initial.stock) !== 0} title={initial.has_history ? 'This product has history. Turn Active off instead.' : Number(initial.stock) !== 0 ? 'This product still has stock' : 'Delete unused product'} onClick={remove}>Delete</Btn>}<span className="spacer" /><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" busy={busy} onClick={save}>{isNew ? 'Add product' : 'Save changes'}</Btn></>}>
      <div className="form">
        {initial.has_history && <p className="muted wide">This product has transaction or stock/job history and cannot be deleted. Turn Active off to stop selling it.</p>}
        <Field label="Product name" wide error={dup ? `"${dup.name}" already exists` : undefined}
          hint={dup ? undefined : auto ? 'Fills in automatically: brand, group, category, model, then # short description. Type here to write your own name.' : <>Custom name. <button type="button" className="link" onClick={() => { setAuto(true); setF({ ...f, name: autoName(f) }); }}>Use automatic name</button></>}>
          <input value={f.name} onChange={(e) => { setAuto(false); setF({ ...f, name: e.target.value }); }} placeholder="Select group, category, brand and model — or type a name" aria-label="Product name" aria-invalid={!!dup} autoFocus />
        </Field>
        <Field label={req('Product group')} error={miss('category_id')}><Select value={f.category_id} onChange={(v) => setPart({ category_id: v, subcategory_id: '' })} options={az(tops)} placeholder="Select a group" data-search /></Field>
        <Field label={req('Category')} error={miss('subcategory_id')}><Select value={f.subcategory_id} onChange={(v) => setPart({ subcategory_id: v })} options={az(subs)} placeholder={f.category_id ? 'Select a category' : 'Select a group first'} data-search /></Field>
        <Field label={req('Brand')} error={miss('brand_id')}><Select value={f.brand_id} onChange={(v) => setPart({ brand_id: v })} options={az(brands)} data-search /></Field>
        <Field label={req('SKU / model')} error={miss('sku')}><input value={f.sku} onChange={(e) => setPart({ sku: e.target.value })} placeholder="e.g. Archer C6" /></Field>
        {!f.service && <Field label={req('Selling unit')} error={miss('unit')} hint={isDecimalUnit(f.unit) ? 'Sold in fractions too, e.g. 1.5 — good for cable from bulk rolls.' : 'Add more units under Categories, brands & warranty → Selling units.'}>
          <select value={f.unit} onChange={(e) => setF({ ...f, unit: e.target.value, warranty_type: isDecimalUnit(e.target.value) ? 'invoice' : f.warranty_type })}>
            {(units.some((u) => u.name === f.unit) || !f.unit ? units : [...units, { name: f.unit, label: f.unit }]).map((u) => <option key={u.name} value={u.name}>{u.label}{u.label.toLowerCase() !== u.name ? ` (${u.name})` : ''}</option>)}
          </select>
        </Field>}
        {!f.service && isDecimalUnit(f.unit) && <Field label={`Roll length (${f.unit})`} hint="For reference when buying rolls, e.g. 305 m Cat6 box."><input type="number" value={f.roll_length} onChange={s('roll_length')} /></Field>}
        {!f.service && <Field label="Low-stock alert at" hint="Blank uses the default from Settings."><input type="number" step="any" value={f.low_stock} onChange={s('low_stock')} /></Field>}
        <p className="muted price-note wide">Prices: cost and retail are entered when you <b>purchase</b> this product{f.service ? ' (services: set the charge in Price manager)' : ''}, and can be changed any time in <b>Price manager</b>.</p>

        <div className="wide card product-desc" style={{ background: 'var(--panel-2)' }}>
          <Field label="Short description" wide hint={`${String(f.description || '').length}/500 — e.g. Dual-band AC1200, 4 antennas, 1 year warranty.`}>
            <textarea value={f.description || ''} maxLength={500} rows={3} onChange={e=>changeDescription(e.target.value)} placeholder="A few words about this product (optional)" aria-label="Short description" />
          </Field>
        </div>

        <div className="wide card" style={{ background: 'var(--panel-2)' }}>
          <div className="row" style={{ gap: 28, flexWrap: 'wrap' }}>
            <label className="check"><input type="checkbox" checked={f.has_warranty} onChange={s('has_warranty')} /> Warranty</label>
            <label className="check"><input type="checkbox" checked={!f.service} onChange={(e) => setF({ ...f, service: !e.target.checked, ...(e.target.checked ? {} : { unit: 'pcs', warranty_type: 'invoice', cost_price: 0, low_stock: '' }) })} /> Inventory</label>
          </div>
          {f.service && <p className="muted" style={{ margin: '10px 0 0' }}>Service item (e.g. Windows installation, software setup). No stock and no purchase needed — it is always available at the POS, and the full charge goes to cash and profit.</p>}
          {f.has_warranty && (
            <div className="form" style={{ marginTop: 12 }}>
              {!f.service && <Field label="Warranty tracking">
                <select value={f.warranty_type} onChange={s('warranty_type')}>
                  <option value="serial" disabled={isDecimalUnit(f.unit)}>Serial-based (serial / IMEI)</option>
                  {phoneShop && <option value="imei" disabled={isDecimalUnit(f.unit)}>IMEI (mobile)</option>}
                  <option value="invoice">Invoice-based (no serials)</option>
                </select>
              </Field>}
              <Field label="Default warranty period">
                <select data-keep-order value={f.warranty_days} onChange={(e) => { setWTxt(null); setF({ ...f, warranty_days: e.target.value }); }}>
                  {[...new Set([Number(f.warranty_days) || 0, ...warrantyPeriods.map((w) => Number(w.days))])].filter(Boolean).sort((a, b) => a - b).map((d) => <option key={d} value={d}>{warrantyText(d, warrantyPeriods)}</option>)}
                  {!f.warranty_days && <option value={0}>Choose…</option>}
                </select>
              </Field>
              <Field label="Or custom days" error={wBad ? 'Write a number of days, or Lifetime' : undefined}>
                <input value={wTxt ?? (isLifetime(f.warranty_days) ? 'Lifetime' : String(f.warranty_days || ''))} placeholder="e.g. 45 or Lifetime" aria-invalid={wBad}
                  onChange={(e) => { const t = e.target.value; setWTxt(t); const d = parseWarrantyDays(t); if (d !== null) setF({ ...f, warranty_days: d }); }} />
              </Field>
              <p className="muted wide" style={{ margin: 0 }}>{f.service ? 'Service warranty is proved by the invoice.' : f.warranty_type === 'imei' ? 'IMEI 1 and IMEI 2 are asked when buying and selling this phone (15 digits each, checked for mistakes). Single-SIM phones: leave IMEI 2 empty. Either IMEI finds the phone.' : f.warranty_type === 'serial' ? 'Serial numbers are required when buying and selling this item, and every serial gets its own history.' : 'Warranty is proved by the invoice — good for cables and small accessories.'}</p>
            </div>
          )}
        </div>
        {!isNew && <label className="check"><input type="checkbox" checked={f.active} onChange={s('active')} /> Active (available for sale)</label>}
      </div>
      {confirmUI}
    </Modal>
  );
}

function AdjustForm({ product, onClose }) {
  const refresh = useStore((s) => s.refresh);
  const [n, setN] = useState(product.stock);
  const [note, setNote] = useState('');
  const [busy, run] = useAction();
  const valid = String(n).trim() !== '' && Number.isFinite(Number(n)) && Number(n) >= 0;
  const save = async () => { if (!valid) return; const result = await run(() => api('stock.adjust', { product_id: product.id, new_stock: Number(n), note }), 'Stock updated'); if (result === undefined || result === null) return; await refresh('products'); onClose(); };
  return (
    <Modal open onClose={onClose} size="sm" title={`Adjust stock — ${product.name}`} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" disabled={!valid} busy={busy} onClick={save}>Save count</Btn></>}>
      <div className="form">
        <Field label="Current" wide><input value={fqty(product.stock, product.unit)} readOnly /></Field>
        <Field label={`Counted quantity (${product.unit})`} wide><input type="number" step="any" min="0" value={n} onChange={(e) => setN(e.target.value)} onWheel={noWheel} /></Field>
        <Field label="Reason" wide><input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. physical count, damaged" /></Field>
        {product.cost_price !== undefined && Number(n) !== Number(product.stock) && n !== '' && (
          <p className="muted wide" style={{ margin: 0 }}>{Number(n) < product.stock ? 'Loss' : 'Gain'} at cost: <b>{money(Math.abs((Number(n) - product.stock) * product.cost_price))}</b> — counted in net profit.</p>
        )}
      </div>
    </Modal>
  );
}
