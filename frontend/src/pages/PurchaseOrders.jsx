import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useStore } from '../lib/store';
import { api } from '../lib/api';
import { money, qty as fqty, fdate } from '../lib/format';
import { printPurchaseOrder } from '../lib/purchaseDocs';
import DataTable from '../components/DataTable';
import PurchaseOrderForm, { isLow, suggestQty } from '../components/PurchaseOrderForm';
import { useApi, PageHead, Btn, Badge, Tabs, Modal, Field, ErrorBox, Empty, useAction } from '../components/ui';

const TABS = [['open', 'Open'], ['received', 'Received'], ['cancelled', 'Cancelled'], ['', 'All']];
const TONE = { open: 'warn', received: 'ok', cancelled: 'bad' };
const LABEL = { open: 'Open', received: 'Received', cancelled: 'Cancelled' };

/**
 * Purchase → Purchase Order: what the shop asks a supplier to send. Make one by hand or from the low-stock list,
 * print it for the supplier, then "Receive goods" opens Make Purchase with the order filled in — saving that
 * purchase marks the order Received. Orders never change stock, money or the supplier ledger.
 */
export default function PurchaseOrders() {
  const { products, suppliers, settings } = useStore();
  const [tab, setTab] = useState('open');
  const list = useApi('po.list', { status: tab }, [tab]);
  const [form, setForm] = useState(null); // initial values for the new / edit form
  const [open, setOpen] = useState(null); // order shown in detail
  const lowDef = Number(settings.low_stock_default || 5);
  const low = useMemo(() => products.filter((p) => isLow(p, lowDef)), [products, lowDef]);

  return (
    <>
      <PageHead title="Purchase Order" sub="Ask a supplier for goods, print the order, then receive it as a purchase when the goods arrive. An order changes no stock or money.">
        <Btn disabled={!low.length} title={low.length ? `${low.length} product${low.length === 1 ? '' : 's'} at or below the low-stock alert` : 'No product is low on stock'}
          onClick={() => setForm({ items: low.map((p) => ({ product_id: p.id, qty: suggestQty(p, lowDef) })) })}>From low stock ({low.length})</Btn>
        <Btn kind="primary" onClick={() => setForm({})}>New order</Btn>
      </PageHead>
      <div style={{ marginBottom: 12 }}><Tabs tabs={TABS} value={tab} onChange={setTab} /></div>
      <ErrorBox error={list.error} onRetry={list.reload} />
      <DataTable title="Purchase orders" loading={list.loading && !list.data} rows={list.data || []} onRowClick={setOpen} selectable={false}
        rowClass={(r) => (r.status === 'cancelled' ? 'dim' : '')}
        empty={<Empty icon="box" title={tab === 'open' ? 'No open orders' : 'No orders here'} action={<Btn kind="primary" onClick={() => setForm({})}>New order</Btn>}>Make an order for a supplier, or start from the low-stock list.</Empty>}
        columns={[
          { key: 'po_no', label: 'Order #', render: (r) => <b>{r.po_no}</b> },
          { key: 'date', label: 'Date', type: 'date' },
          { key: 'supplier_name', label: 'Supplier' },
          { key: 'items_text', label: 'Products', className: 'clip' },
          { key: 'total', label: 'Expected total', type: 'money', render: (r) => (r.total > 0 ? money(r.total, false) : '—') },
          { key: 'status', label: 'Status', render: (r) => <Badge tone={TONE[r.status]}>{LABEL[r.status]}{r.status === 'received' && r.purchase_no ? ` · ${r.purchase_no}` : ''}</Badge>, value: (r) => LABEL[r.status] }
        ]} />
      {form && <PurchaseOrderForm initial={form} onClose={() => setForm(null)} onSaved={(o) => { list.reload(); setOpen(o); }} />}
      {open && <OrderDetail id={open.id} suppliers={suppliers} onClose={() => setOpen(null)} onEdit={(o) => { setOpen(null); setForm(o); }} onChanged={list.reload} />}
    </>
  );
}

function OrderDetail({ id, suppliers, onClose, onEdit, onChanged }) {
  const d = useApi('po.detail', { id }, [id]);
  const nav = useNavigate();
  const [cancel, setCancel] = useState(false);
  const o = d.data, sup = o ? suppliers.find((s) => s.id === o.supplier_id) || {} : {};
  return (
    <Modal open onClose={onClose} size="lg" title={o ? `${o.po_no} · ${o.supplier_name}` : 'Purchase order'} footer={o && <>
      <Btn onClick={() => printPurchaseOrder(o, sup)}>Print</Btn>
      {o.status === 'open' && <Btn kind="danger" onClick={() => setCancel(true)}>Cancel order</Btn>}
      <span className="spacer" />
      {o.status === 'open' && <Btn onClick={() => onEdit(o)}>Edit</Btn>}
      {o.status === 'open' && <Btn kind="primary" onClick={() => nav('/purchase-new', { state: { po: o } })}>Receive goods</Btn>}
      {o.status !== 'open' && <Btn onClick={onClose}>Close</Btn>}
    </>}>
      <ErrorBox error={d.error} onRetry={d.reload} />
      {o && <>
        <div className="kv" style={{ marginBottom: 12 }}>
          <div><span>Date</span><b>{fdate(o.date)}</b></div>
          <div><span>Supplier</span><b>{o.supplier_name}</b></div>
          <div><span>Status</span><b><Badge tone={TONE[o.status]}>{LABEL[o.status]}</Badge></b></div>
          {o.status === 'received' && <div><span>Received as</span><b>{o.purchase_no}</b></div>}
          {o.status === 'cancelled' && o.cancel_reason && <div><span>Reason</span><b>{o.cancel_reason}</b></div>}
          <div><span>Ordered by</span><b>{o.user}</b></div>
        </div>
        <div className="dt"><div className="dt-scroll"><table className="po-lines">
          <thead><tr><th>Product</th><th className="r">In stock now</th><th className="r">Ordered</th><th className="r">Expected cost</th><th className="r">Total</th></tr></thead>
          <tbody>{o.items.map((i) => (
            <tr key={i.product_id}><td><b>{i.name}</b>{!i.exists && <> <Badge tone="bad">deleted</Badge></>}</td><td className="r num">{fqty(i.stock, i.unit)}</td><td className="r num">{fqty(i.qty, i.unit)}</td>
              <td className="r num">{i.cost > 0 ? money(i.cost, false) : '—'}</td><td className="r num">{i.cost > 0 ? money(i.qty * i.cost, false) : '—'}</td></tr>
          ))}</tbody>
          <tfoot><tr><td colSpan={4}><b>{o.items.length} product{o.items.length === 1 ? '' : 's'}</b></td><td className="r num"><b>{o.total > 0 ? money(o.total, false) : '—'}</b></td></tr></tfoot>
        </table></div></div>
        {o.note && <p className="muted">Note: {o.note}</p>}
        {o.status === 'open' && <p className="field-hint">Receive goods opens Make Purchase with these products. Change quantities or costs to what actually arrived, scan serials, then save — the order becomes Received.</p>}
      </>}
      {cancel && <CancelOrder o={o} onClose={() => setCancel(false)} onDone={() => { onChanged(); d.reload(); setCancel(false); }} />}
    </Modal>
  );
}

function CancelOrder({ o, onClose, onDone }) {
  const [reason, setReason] = useState('');
  const [busy, run] = useAction();
  const go = async () => { const r = await run(() => api('po.cancel', { id: o.id, reason }), `${o.po_no} cancelled`); if (r) onDone(); };
  return (
    <Modal open onClose={onClose} title={`Cancel ${o.po_no}?`} footer={<><Btn onClick={onClose}>Keep the order</Btn><Btn kind="danger" busy={busy} onClick={go}>Cancel order</Btn></>}>
      <Field label="Reason (optional)"><input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="e.g. supplier has no stock" autoFocus /></Field>
    </Modal>
  );
}
