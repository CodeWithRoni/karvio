import { PartyHover } from './PartyCard';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../lib/store';
import { api } from '../lib/api';
import { money, qty as fqty, round2, stockQty } from '../lib/format';
import { Modal, Btn, Field, useAction } from './ui';
import CameraScanButton from './CameraScanButton';


/** Suggestion lists show the requested number of rows; the rest scroll. Keeps the highlighted row in view while using the arrow keys. */
const LIST_ROWS = 10, LIST_MAX = 50;
function useSuggestionRows(ref, list, hi, visibleRows = LIST_ROWS) {
  useLayoutEffect(() => {
    const ul = ref.current; if (!ul) return;
    const li = ul.children;
    ul.style.maxHeight = '';
    if (li.length > visibleRows) {
      const last = li[visibleRows - 1], pad = parseFloat(getComputedStyle(ul).paddingBottom) || 0;
      ul.style.maxHeight = Math.min(last.offsetTop + last.offsetHeight + pad + 2, window.innerHeight * 0.75) + 'px';
    }
  }, [ref, list, visibleRows]);
  useLayoutEffect(() => {
    const ul = ref.current, li = ul?.children[hi]; if (!li) return;
    if (li.offsetTop < ul.scrollTop) ul.scrollTop = li.offsetTop - 4;
    else if (li.offsetTop + li.offsetHeight > ul.scrollTop + ul.clientHeight) ul.scrollTop = li.offsetTop + li.offsetHeight - ul.clientHeight + 4;
  }, [ref, hi, list]);
}

/* ------------------------------------------------------------------
 * Product search box with barcode support.
 * Typing a barcode / SKU and pressing Enter adds it straight away.
 * ---------------------------------------------------------------- */
export function ProductSearch({ onPick, onCode, camera = false, inStockOnly = false, noServices = false, autoFocus, placeholder = 'Search product by name, model or brand (F2)', inputRef, hover, visibleRows }) {
  const products = useStore((s) => s.products);
  const brands = useStore((s) => s.brands);
  const brandMap = useMemo(() => Object.fromEntries((brands || []).map((b) => [b.id, b.name])), [brands]);
  const [q, setQ] = useState('');
  const [hi, setHi] = useState(0);
  const localRef = useRef(), moved = useRef(false); // moved: the user chose a row with ↑ ↓ or the mouse
  const ref = inputRef || localRef;

  const list = useMemo(() => {
    if (!q.trim()) return [];
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return products
      .filter((p) => p.active && (!noServices || !p.service) && (!inStockOnly || p.service || (p.available ?? p.stock) > 0))
      .filter((p) => { const hay = `${p.name} ${p.sku || ''} ${p.barcode || ''} ${brandMap[p.brand_id] || ''}`.toLowerCase(); return words.every((w) => hay.includes(w)); })
      .slice(0, LIST_MAX);
  }, [q, products, inStockOnly, noServices, brandMap]);

  const listRef = useRef();
  useSuggestionRows(listRef, list, hi, visibleRows);
  const pick = (p, focus = true) => { onPick(p); setQ(''); setHi(0); if (focus) ref.current?.focus(); };
  // A barcode finds one product. A SKU (model) may be shared: one match is added, several stay in the list to choose from.
  const byCode = (code) => {
    const ok = (p) => p.active && (!noServices || !p.service);
    const bc = products.find((p) => ok(p) && p.barcode && p.barcode.toLowerCase() === code);
    if (bc) return { one: bc };
    const sk = products.filter((p) => ok(p) && p.sku && p.sku.toLowerCase() === code);
    return sk.length === 1 ? { one: sk[0] } : { many: sk.length };
  };
  const scanCamera = async (raw) => {
    const code = raw.trim().toLowerCase(), found = byCode(code);
    if (found.one) return pick(found.one, false);
    if (found.many) { setQ(raw.trim()); setHi(0); useStore.getState().toast(`${found.many} products have this model (SKU). Choose one from the list.`); return; }
    try { if (onCode && await onCode(raw)) { setQ(''); setHi(0); return; } } catch { useStore.getState().toast('Could not check this code. Try again or type it.', 'err'); return; }
    setQ(raw); setHi(0); useStore.getState().toast('No exact product found for this code. Check the code or choose the product manually.', 'err');
  };
  const onKey = (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') moved.current = true;
    if (e.key === 'ArrowDown') { e.preventDefault(); setHi((h) => Math.min(h + 1, list.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => Math.max(h - 1, 0)); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      const code = q.trim().toLowerCase(), found = byCode(code);
      if (found.one) pick(found.one);
      else if (found.many) { if (moved.current && list[hi]) pick(list[hi]); else useStore.getState().toast(`${found.many} products have this model (SKU). Choose one with ↑ ↓ and Enter.`); }
      else if (onCode && code && !code.includes(' ')) {
        // Maybe a scanned serial number: ask the parent; fall back to the highlighted match.
        const raw = q.trim(), fallback = list[hi];
        Promise.resolve(onCode(raw)).then((done) => { if (done) { setQ(''); setHi(0); ref.current?.focus(); } else if (fallback) pick(fallback); });
      } else if (list[hi]) pick(list[hi]);
    } else if (e.key === 'Escape') setQ('');
  };

  return (
    <div className={`psearch ${camera ? 'camera-field' : ''}`}>
      <input ref={ref} value={q} autoFocus={autoFocus} onChange={(e) => { setQ(e.target.value); setHi(0); moved.current = false; }} onKeyDown={onKey}
        placeholder={placeholder} aria-label="Search product" role="combobox" aria-expanded={list.length > 0} />
      {camera && <CameraScanButton onScan={scanCamera} label="Scan product barcode or serial with camera" title="Scan product or serial"/>}
      {list.length > 0 && (
        <ul ref={listRef} className="psearch-list" role="listbox">
          {list.map((p, i) => (
            <li key={p.id} role="option" aria-selected={i === hi} className={i === hi ? 'hi' : ''} onMouseDown={(e) => { e.preventDefault(); pick(p); }} onMouseEnter={() => { setHi(i); moved.current = true; }}>
              {(() => { const pn = <span className="pn">{p.name}<small>{[p.sku, p.barcode].filter(Boolean).join(' / ')}</small></span>; return hover ? hover(p, pn, { className: 'pn-wrap' }) : pn; })()}
              {p.service ? <span className="ps svc">Service</span> : <span className={`ps ${(p.available ?? p.stock) <= 0 ? 'out' : ''}`}>{stockQty(p, p.available ?? p.stock)}</span>}
              <span className="pp">{money(p.sale_price, false)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------
 * Split payment input: several accounts (Cash + bKash + Bank…)
 * value = [{account_id, amount}]
 * ---------------------------------------------------------------- */
export function PaymentSplit({ value, onChange, total, label = 'Payment', allowZero = true }) {
  const accounts = useStore((s) => s.accounts).filter((a) => a.active !== false);
  const set = (i, patch) => onChange(value.map((p, j) => (j === i ? { ...p, ...patch } : p)));
  const paid = value.reduce((a, p) => a + round2(Number(p.amount) || 0), 0);
  const rest = round2((total || 0) - paid);
  return (
    <div className="paysplit">
      <div className="paysplit-head"><span>{label}</span>
        {total !== undefined && rest > 0.004 && <button type="button" className="link" onClick={() => {
          const i = value.length - 1;
          if (i >= 0) set(i, { amount: round2((Number(value[i].amount) || 0) + rest) });
        }}>Fill remaining {money(rest, false)}</button>}
      </div>
      {value.map((p, i) => (
        <div className="paysplit-row" key={i}>
          <select value={p.account_id} onChange={(e) => set(i, { account_id: e.target.value })} aria-label="Account">
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          <input type="number" inputMode="decimal" min="0" step="any" value={p.amount} onChange={(e) => set(i, { amount: e.target.value })} aria-label="Amount" />
          {value.length > (allowZero ? 0 : 1) && <button type="button" className="x" onClick={() => onChange(value.filter((_, j) => j !== i))} aria-label="Remove payment line">×</button>}
        </div>
      ))}
      {accounts.length > 0 && <button type="button" className="link" onClick={() => onChange([...value, { account_id: accounts.find((a) => !value.some((v) => v.account_id === a.id))?.id || accounts[0].id, amount: '' }])}>+ Add another method</button>}
    </div>
  );
}
export const defaultPay = (amount = '') => {
  const acc = useStore.getState().accounts.filter((a) => a.active !== false);
  const cash = acc.find((a) => a.type === 'cash') || acc[0];
  return cash ? [{ account_id: cash.id, amount }] : [];
};
// Each amount is rounded to paisa exactly as the server does, so the totals shown always match what is saved.
export const cleanPays = (arr) => arr.map((p) => ({ account_id: p.account_id, amount: round2(Number(p.amount) || 0) })).filter((p) => p.amount > 0);

/* ------------------------------------------------------------------
 * Admin-authorised reversal dialog
 * ---------------------------------------------------------------- */
export function ReverseDialog({ open, onClose, type, id, label, onDone, description, action }) {
  const [reason, setReason] = useState('');
  const [password, setPassword] = useState('');
  const [busy, run] = useAction();
  const refresh = useStore((s) => s.refresh);
  const user = useStore((s) => s.user);
  useEffect(() => { if (open) { setReason(''); setPassword(''); } }, [open]);
  const submit = async (e) => {
    e?.preventDefault();
    await run(() => (action ? api(action, { id, reason, password }) : api('reverse', { type, id, reason, password })), description ? `${label} cancelled` : `${label} cancelled — stock, balances and ledgers restored`);
    await refresh('all');
    onDone?.(); onClose();
  };
  return (
    <Modal open={open} onClose={onClose} title={`Cancel ${label}`} size="sm"
      footer={<><Btn onClick={onClose}>Keep it</Btn><Btn kind="danger" busy={busy} onClick={submit} disabled={!reason.trim() || !password}>Cancel {label}</Btn></>}>
      <form onSubmit={submit} className="form">
        <p className="muted">{description || 'This reverses the transaction completely: stock levels, account balances and customer / supplier ledgers go back to how they were. The record stays in history, marked cancelled.'}</p>
        <Field label="Reason" wide><input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. wrong item entered" required /></Field>
        <Field label={user?.role === 'admin' ? 'Your password' : 'Admin password'} wide hint="Required to authorise the cancellation."><input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" /></Field>
      </form>
    </Modal>
  );
}

/* ------------------------------------------------------------------
 * Quick add customer (used at POS)
 * ---------------------------------------------------------------- */
export function QuickCustomer({ open, onClose, onCreated, initial = '' }) {
  const [f, setF] = useState({ name: '', phone: '', address: '' });
  const [busy, run] = useAction();
  const setStore = useStore.setState;
  useEffect(() => {
    if (open) setF({ name: /\d{5,}/.test(initial) ? '' : initial, phone: /\d{5,}/.test(initial) ? initial : '', address: '' });
  }, [open, initial]);
  const submit = async (e) => {
    e?.preventDefault();
    const c = await run(() => api('customer.quickAdd', f), 'Customer added');
    setStore((s) => ({ customers: [...s.customers, c] }));
    onCreated(c); onClose();
  };
  return (
    <Modal open={open} onClose={onClose} title="Add customer" size="sm"
      footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" busy={busy} onClick={submit}>Add customer</Btn></>}>
      <form className="form" onSubmit={submit}>
        <Field label="Name" wide><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required /></Field>
        <Field label="Phone" wide><input value={f.phone} inputMode="tel" onChange={(e) => setF({ ...f, phone: e.target.value })} placeholder="01XXXXXXXXX" required /></Field>
        <Field label="Address" wide><input value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} /></Field>
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}

/* ------------------------------------------------------------------
 * Customer picker (search by name / phone)
 * ---------------------------------------------------------------- */
const byName = (a, b) => String(a.name || '').trim().localeCompare(String(b.name || '').trim(), 'en', { sensitivity: 'base', numeric: true });
export function CustomerPicker({ value, onChange, onAddNew }) {
  const customers = useStore((s) => s.customers);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const sel = customers.find((c) => c.id === value);

  // Live search across name, every phone number and every address. Phone search ignores spaces/dashes.
  const list = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const digits = q.replace(/\D/g, '');
    return customers.filter((c) => {
      if (!words.length) return true;
      const hay = `${c.name} ${c.phones} ${String(c.addresses || '').replace(/\|/g, ' ')}`.toLowerCase();
      if (words.every((w) => hay.includes(w))) return true;
      return digits.length >= 3 && String(c.phones || '').replace(/\D/g, '').includes(digits);
    }).sort(byName).slice(0, LIST_MAX); // A–Z by name
  }, [q, customers]);

  const listRef = useRef();
  useSuggestionRows(listRef, open ? list : null, hi);
  const pick = (c) => { onChange(c.id); setQ(''); setOpen(false); setHi(0); };
  const onKey = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setHi((h) => Math.min(h + 1, list.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => Math.max(h - 1, 0)); }
    else if (e.key === 'Enter') { e.preventDefault(); if (list[hi]) pick(list[hi]); else onAddNew(q); }
    else if (e.key === 'Escape') { setOpen(false); }
  };
  const mark = (text) => {
    // highlight the matching part of the text
    const w = q.trim(); if (!w || !text) return text;
    const i = String(text).toLowerCase().indexOf(w.toLowerCase());
    return i < 0 ? text : <>{String(text).slice(0, i)}<mark>{String(text).slice(i, i + w.length)}</mark>{String(text).slice(i + w.length)}</>;
  };

  if (sel) {
    return (
      <div className="cust-sel">
        <div><PartyHover kind="customer" id={sel.id}><b tabIndex={0}>{sel.name}</b></PartyHover><small>{sel.phones}{sel.addresses ? ` · ${String(sel.addresses).split('|')[0]}` : ''}</small></div>
        <button className="x" onClick={() => onChange('')} aria-label="Remove customer">×</button>
      </div>
    );
  }
  return (
    <div className="psearch cust-pick">
      <input value={q} onChange={(e) => { setQ(e.target.value); setOpen(true); setHi(0); }} onFocus={() => setOpen(true)} onClick={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)} onKeyDown={onKey}
        placeholder="Cash sale, or search customer by name, phone or address (F4)" aria-label="Customer" id="pos-customer" autoComplete="off" />
      {/* Add a new customer: a small icon; when the typed name or phone matches nobody it opens up to "Add “…”". */}
      <button type="button" className={`cust-add ${q.trim() && !list.length ? 'wide' : ''}`} title="Add new customer"
        aria-label={q.trim() ? `Add new customer “${q.trim()}”` : 'Add new customer'}
        onMouseDown={(e) => e.preventDefault()} onClick={() => { onAddNew(q.trim()); setOpen(false); }}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="4" /><path d="M2 21c0-4 3-7 7-7s7 3 7 7" /><path d="M19 8v6M16 11h6" /></svg>
        {q.trim() && !list.length && <span>Add “{q.trim()}”</span>}
      </button>
      {open && (
        <ul ref={listRef} className="psearch-list cust-list" role="listbox">
          {list.map((c, i) => (
            <li key={c.id} role="option" aria-selected={i === hi} className={i === hi ? 'hi' : ''} onMouseEnter={() => setHi(i)} onMouseDown={(e) => { e.preventDefault(); pick(c); }}>
              <span className="pn">{mark(c.name)}
                <small>{mark(c.phones)}{c.addresses ? <> · {mark(String(c.addresses).split('|').join(', '))}</> : null}</small>
              </span>
              {c.balance > 0.004 && <span className="badge badge-warn">Due {money(c.balance, false)}</span>}
              {c.balance < -0.004 && <span className="badge badge-ok">Adv {money(-c.balance, false)}</span>}
            </li>
          ))}
          {q && !list.length && <li className="none">No customer matches “{q}”</li>}
        </ul>
      )}
    </div>
  );
}

/* Serial chooser: the serials in stock for a product. Click to pick / unpick (any number),
 * or scan a barcode — the scanner types the serial and presses Enter, which picks it. */
export function SerialChooser({ productId, value, onChange, max, extra, action = 'serials.list' }) {
  const [list, setList] = useState(null);
  const [q, setQ] = useState('');
  const [note, setNote] = useState(null); // { ok, text } — result of the last scan
  const [two, setTwo] = useState({}); // phones: { IMEI 1: IMEI 2 } — either IMEI picks the phone
  const inputRef = useRef();
  const [failed, setFailed] = useState(''); // the serials could not be loaded (no reply): say so, offer Retry
  const [tries, setTries] = useState(0);
  useEffect(() => {
    let live = true;
    setList(null); setFailed('');
    api(action, { product_id: productId, status: 'in_stock' })
      .then((r) => { if (!live) return; setTwo(Object.fromEntries(r.filter((x) => x.imei2).map((x) => [x.serial, x.imei2]))); setList([...new Set([...(extra || []), ...r.map((x) => x.serial)])]); }) // extra: serials of the invoice being edited
      .catch((e) => { if (live) setFailed(e?.message || 'Could not load the serial numbers.'); });
    return () => { live = false; };
  }, [productId, action, tries]);
  useEffect(() => { if (list) inputRef.current?.focus(); }, [list]); // ready for the scanner straight away
  if (failed) return <div className="serial-failed" role="alert"><span>Could not load the serial numbers. {failed}</span><button type="button" className="btn btn-sm" onClick={() => setTries(tries + 1)}>Retry</button></div>;
  if (!list) return <span className="muted">Loading serials…</span>;
  const full = !!max && value.length >= max;
  const shown = list.filter((s) => !q || `${s} ${two[s] || ''}`.toLowerCase().includes(q.trim().toLowerCase()));
  const toggle = (s) => {
    setNote(null);
    if (value.includes(s)) onChange(value.filter((x) => x !== s));
    else if (!full) onChange([...value, s]);
  };
  const scan = () => {
    const code = q.trim(); setQ('');
    if (!code) return;
    const hit = list.find((s) => s.toLowerCase() === code.toLowerCase() || two[s] === code);
    if (!hit) return setNote({ ok: false, text: `${code} — not in stock for this product` });
    if (value.includes(hit)) return setNote({ ok: false, text: `${hit} is already picked` });
    if (full) return setNote({ ok: false, text: `Only ${max} can be picked` });
    onChange([...value, hit]);
    setNote({ ok: true, text: `${hit} added` });
  };
  return (
    <div className="serials">
      <input ref={inputRef} placeholder="Scan / type serial and press Enter" value={q} onChange={(e) => { setQ(e.target.value); setNote(null); }}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); scan(); } }} aria-label="Scan or type a serial number" autoComplete="off" />
      <div className="serial-status" role="status" aria-live="polite">
        <span><b>{value.length}</b> picked{list.length ? ` of ${list.length} in stock` : ''}</span>
        {note && <span className={note.ok ? 'serial-note ok' : 'serial-note bad'}>{note.text}</span>}
        {value.length > 0 && <button type="button" className="link" onClick={() => { onChange([]); setNote(null); inputRef.current?.focus(); }}>Clear</button>}
      </div>
      <div className="serial-grid">
        {shown.map((s) => <button type="button" key={s} className={value.includes(s) ? 'on' : ''} aria-pressed={value.includes(s)} onClick={() => toggle(s)}>{two[s] ? <span className="imei-lines">{s}<br />{two[s]}</span> : s}</button>)}
        {!list.length && <span className="muted">No serials in stock for this product.</span>}
        {list.length > 0 && !shown.length && <span className="muted">No serial matches “{q.trim()}”</span>}
      </div>
    </div>
  );
}
