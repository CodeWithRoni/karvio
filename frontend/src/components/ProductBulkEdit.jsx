import { useMemo, useState } from 'react';
import { useStore } from '../lib/store';
import { api } from '../lib/api';
import { LIFETIME_DAYS, warrantyText } from '../lib/format';
import { Modal, Btn, Field, Select, useAction } from './ui';

const az = (list) => [...list].sort((a, b) => String(a.name ?? '').localeCompare(String(b.name ?? ''), undefined, { sensitivity: 'base', numeric: true }));

/**
 * Products → tick rows → "Edit N products": change group/category, brand, low-stock alert, warranty or active for
 * all of them at once. Only the ticked boxes change; one problem saves nothing (the server checks every product).
 */
export default function ProductBulkEdit({ rows, onClose, onDone }) {
  const { categories, brands, warrantyPeriods, refresh } = useStore();
  const [on, setOn] = useState({ group: false, brand: false, low: false, warranty: false, active: false });
  const [v, setV] = useState({ category_id: '', subcategory_id: '', brand_id: '', low_stock: '', has_warranty: true, warranty_type: 'invoice', warranty_days: '', active: true });
  const [busy, run] = useAction();
  const tops = useMemo(() => az(categories.filter((c) => !c.parent_id)), [categories]);
  const subs = useMemo(() => az(categories.filter((c) => c.parent_id && c.parent_id === v.category_id)), [categories, v.category_id]);
  const services = rows.filter((r) => r.service).length;
  const days = [...new Set([...warrantyPeriods.map((w) => Number(w.days)), LIFETIME_DAYS])].filter(Boolean).sort((a, b) => a - b);

  const problems = [];
  if (!Object.values(on).some(Boolean)) problems.push('Tick what to change');
  if (on.group && !v.category_id) problems.push('Choose a product group');
  if (on.low && !(Number(v.low_stock) >= 0 && String(v.low_stock).trim() !== '')) problems.push('Enter a low-stock alert (0 or more)');
  if (on.warranty && v.has_warranty && !(Number(v.warranty_days) > 0)) problems.push('Choose the warranty period');

  const save = async () => {
    if (problems.length) return;
    const set = {};
    if (on.group) { set.category_id = v.category_id; set.subcategory_id = v.subcategory_id; }
    if (on.brand) set.brand_id = v.brand_id;
    if (on.low) set.low_stock = Number(v.low_stock);
    if (on.warranty) set.warranty = { has_warranty: v.has_warranty, warranty_type: v.warranty_type, warranty_days: v.has_warranty ? Number(v.warranty_days) : 0 };
    if (on.active) set.active = v.active;
    const r = await run(() => api('products.bulk', { ids: rows.map((x) => x.id), set }), `${rows.length} product${rows.length === 1 ? '' : 's'} updated`);
    if (r === undefined || r === null) return;
    await refresh('products'); onDone?.(); onClose();
  };
  const tick = (k) => <input type="checkbox" checked={on[k]} onChange={(e) => setOn({ ...on, [k]: e.target.checked })} aria-label={`Change ${k}`} />;

  return (
    <Modal open onClose={onClose} title={`Edit ${rows.length} product${rows.length === 1 ? '' : 's'}`} footer={<>
      <span className="muted bulk-why">{problems[0] || 'Only the ticked boxes change.'}</span>
      <Btn onClick={onClose}>Cancel</Btn>
      <Btn kind="primary" disabled={busy || problems.length > 0} onClick={save}>{busy ? 'Saving…' : `Update ${rows.length}`}</Btn>
    </>}>
      <p className="muted" style={{ marginTop: 0 }}>Tick a box to change it on every selected product; everything else stays as it is. Names, codes, prices and stock never change here.</p>
      <div className="bulk-grid">
        <div className="bulk-row"><label className="check">{tick('group')} Product group &amp; category</label>
          <span className="bulk-fields" aria-disabled={!on.group}>
            <Field label="Product group"><Select value={v.category_id} onChange={(x) => setV({ ...v, category_id: x, subcategory_id: '' })} options={tops} placeholder="Select a group" disabled={!on.group} data-search /></Field>
            <Field label="Category"><Select value={v.subcategory_id} onChange={(x) => setV({ ...v, subcategory_id: x })} options={subs} placeholder={v.category_id ? 'No category' : 'Select a group first'} disabled={!on.group || !v.category_id} data-search /></Field>
          </span>
        </div>
        <div className="bulk-row"><label className="check">{tick('brand')} Brand</label>
          <span className="bulk-fields" aria-disabled={!on.brand}>
            <Field label="Brand"><Select value={v.brand_id} onChange={(x) => setV({ ...v, brand_id: x })} options={az(brands)} placeholder="No brand" disabled={!on.brand} data-search /></Field>
          </span>
        </div>
        <div className="bulk-row"><label className="check">{tick('low')} Low-stock alert</label>
          <span className="bulk-fields" aria-disabled={!on.low}>
            <Field label="Alert at" hint={services ? `${services} service${services === 1 ? '' : 's'} ticked — services have no stock, so they keep no alert.` : 'Blank in a product uses the default from Settings; 0 turns the alert off.'}>
              <input type="number" min="0" step="any" value={v.low_stock} onChange={(e) => setV({ ...v, low_stock: e.target.value })} disabled={!on.low} style={{ maxWidth: 140 }} />
            </Field>
          </span>
        </div>
        <div className="bulk-row"><label className="check">{tick('warranty')} Warranty</label>
          <span className="bulk-fields" aria-disabled={!on.warranty}>
            <Field label="Warranty"><select value={v.has_warranty ? 'yes' : 'no'} onChange={(e) => setV({ ...v, has_warranty: e.target.value === 'yes' })} disabled={!on.warranty}><option value="yes">Has warranty</option><option value="no">No warranty</option></select></Field>
            {v.has_warranty && <>
              <Field label="Tracking"><select value={v.warranty_type} onChange={(e) => setV({ ...v, warranty_type: e.target.value })} disabled={!on.warranty}><option value="invoice">Invoice-based</option><option value="serial">Serial-based (serial / IMEI)</option></select></Field>
              <Field label="Period"><select value={v.warranty_days} onChange={(e) => setV({ ...v, warranty_days: e.target.value })} disabled={!on.warranty}>
                <option value="">Choose…</option>
                {days.map((d) => <option key={d} value={d}>{warrantyText(d, warrantyPeriods)}</option>)}
              </select></Field>
            </>}
          </span>
        </div>
        <div className="bulk-row"><label className="check">{tick('active')} Active (available for sale)</label>
          <span className="bulk-fields" aria-disabled={!on.active}>
            <Field label="Status"><select value={v.active ? 'yes' : 'no'} onChange={(e) => setV({ ...v, active: e.target.value === 'yes' })} disabled={!on.active}><option value="yes">Active</option><option value="no">Inactive (hidden from sale)</option></select></Field>
          </span>
        </div>
      </div>
      {on.warranty && v.has_warranty && v.warranty_type === 'serial' && <p className="field-hint">Serial-based tracking can only be turned on for products without non-serial stock or history; the server checks each one and saves nothing if one cannot change.</p>}
    </Modal>
  );
}
