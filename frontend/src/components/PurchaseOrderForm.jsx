import { useMemo, useState } from 'react';
import { useStore } from '../lib/store';
import { api } from '../lib/api';
import { money, qty as fqty, isDecimalUnit } from '../lib/format';
import { Modal, Btn, Field, Select, useAction, noWheel } from './ui';
import { ProductSearch } from './widgets';

const az = (list) => [...list].sort((a, b) => String(a.name ?? '').localeCompare(String(b.name ?? ''), undefined, { sensitivity: 'base', numeric: true }));

/** Low stock → how many to order: enough to reach twice the alert level (at least 1). */
export function suggestQty(p, lowDef) {
  const alert = Number(p.low_stock) > 0 ? Number(p.low_stock) : lowDef;
  const want = alert * 2 - (Number(p.stock) || 0);
  return isDecimalUnit(p.unit) ? Math.max(1, Math.round(want * 100) / 100) : Math.max(1, Math.ceil(want));
}
export const isLow = (p, lowDef) => !p.service && p.active && Number(p.stock) <= (Number(p.low_stock) > 0 ? Number(p.low_stock) : lowDef);

/**
 * New or edit a purchase order. initial = an order from po.detail, or { items: [{ product_id, qty }] } to start from
 * (e.g. the low-stock list). Nothing changes stock or money: the goods are received later as a normal purchase.
 */
export default function PurchaseOrderForm({ initial = {}, onClose, onSaved }) {
  const { suppliers, products } = useStore();
  const pmap = useMemo(() => Object.fromEntries(products.map((p) => [p.id, p])), [products]);
  const [supplier, setSupplier] = useState(initial.supplier_id || '');
  const [lines, setLines] = useState(() => (initial.items || []).filter((i) => pmap[i.product_id]).map((i) => ({ product_id: i.product_id, qty: String(i.qty ?? 1), cost: String(i.cost ?? (pmap[i.product_id].cost_price || '')) })));
  const [note, setNote] = useState(initial.note || '');
  const [busy, run] = useAction();
  const [tried, setTried] = useState(false);
  const add = (p) => {
    if (lines.some((l) => l.product_id === p.id)) return;
    setLines((ls) => [...ls, { product_id: p.id, qty: '1', cost: String(p.cost_price || '') }]);
  };
  const upd = (id, patch) => setLines((ls) => ls.map((l) => (l.product_id === id ? { ...l, ...patch } : l)));
  const badQty = (l) => { const p = pmap[l.product_id], n = Number(l.qty); return !(n > 0) || (!isDecimalUnit(p?.unit) && Math.round(n) !== n); };
  const total = lines.reduce((s, l) => s + (Number(l.qty) || 0) * (Number(l.cost) || 0), 0);

  const save = async () => {
    setTried(true);
    if (!supplier || !lines.length || lines.some(badQty) || lines.some((l) => Number(l.cost) < 0)) return;
    const r = await run(() => api('po.save', { id: initial.id, supplier_id: supplier, note, items: lines.map((l) => ({ product_id: l.product_id, qty: Number(l.qty), cost: l.cost === '' ? 0 : Number(l.cost) })) }),
      initial.id ? 'Order updated' : 'Purchase order saved');
    if (r) { onSaved?.(r); onClose(); }
  };
  const why = !supplier ? 'Select the supplier' : !lines.length ? 'Add at least one product' : lines.some(badQty) ? 'Check the quantities' : '';

  return (
    <Modal open onClose={onClose} size="lg" title={initial.id ? `Edit ${initial.po_no}` : 'New purchase order'} footer={<>
      <span className="muted bulk-why">{tried && why ? why : 'An order changes no stock or money — receive it later as a purchase.'}</span>
      <Btn onClick={onClose}>Cancel</Btn>
      <Btn kind="primary" busy={busy} onClick={save}>{initial.id ? 'Save order' : 'Save order'}</Btn>
    </>}>
      <div className="po-form-top">
        <Field label="Supplier" error={tried && !supplier ? 'Select the supplier' : ''}>
          <Select value={supplier} onChange={setSupplier} options={az(suppliers)} placeholder="Select a supplier" data-search />
        </Field>
        <Field label="Note (optional)"><input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder="e.g. send by Saturday" /></Field>
      </div>
      <ProductSearch onPick={add} noServices placeholder="Search a product to order" />
      <div className="dt" style={{ marginTop: 12 }}><div className="dt-scroll"><table className="po-lines">
        <thead><tr><th>Product</th><th className="r">In stock</th><th className="r">Order qty</th><th className="r">Expected cost</th><th className="r">Total</th><th /></tr></thead>
        <tbody>
          {lines.map((l) => {
            const p = pmap[l.product_id];
            return (
              <tr key={l.product_id}>
                <td><b>{p.name}</b>{p.sku && <div className="muted" style={{ fontSize: 12 }}>{p.sku}</div>}</td>
                <td className="r num">{fqty(p.stock, p.unit)}</td>
                <td className="r"><input type="number" min="0" step={isDecimalUnit(p.unit) ? 'any' : 1} value={l.qty} onWheel={noWheel} onChange={(e) => upd(l.product_id, { qty: e.target.value })}
                  className={tried && badQty(l) ? 'bad' : ''} aria-label={`Order quantity of ${p.name}`} style={{ width: 90, textAlign: 'right' }} /></td>
                <td className="r"><input type="number" min="0" step="any" value={l.cost} onWheel={noWheel} onChange={(e) => upd(l.product_id, { cost: e.target.value })} placeholder="—"
                  aria-label={`Expected cost of ${p.name}`} style={{ width: 110, textAlign: 'right' }} /></td>
                <td className="r num">{Number(l.cost) > 0 ? money((Number(l.qty) || 0) * Number(l.cost), false) : '—'}</td>
                <td className="r"><button type="button" className="x" aria-label={`Remove ${p.name}`} onClick={() => setLines((ls) => ls.filter((x) => x.product_id !== l.product_id))}>×</button></td>
              </tr>
            );
          })}
          {!lines.length && <tr><td colSpan={6} className="muted" style={{ textAlign: 'center', padding: 18 }}>Search a product above to add it to the order.</td></tr>}
        </tbody>
        {lines.length > 0 && <tfoot><tr><td colSpan={4}><b>{lines.length} product{lines.length === 1 ? '' : 's'}</b></td><td className="r num"><b>{total > 0 ? money(total, false) : '—'}</b></td><td /></tr></tfoot>}
      </table></div></div>
    </Modal>
  );
}
