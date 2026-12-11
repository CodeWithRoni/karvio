import { useEffect, useRef, useState, useCallback } from 'react';
import { isReloading } from '../lib/chunkReload';
import { Bone } from './Skeleton';
import { useStore } from '../lib/store';
import { api } from '../lib/api';
import DateInput from './DateInput';

/* ---------- hooks ---------- */

/** Run an API call and keep {data, loading, error}. Re-runs when deps change. */
export function useApi(action, payload, deps = [], { skip = false, refreshMs = 0 } = {}) {
  const [state, set] = useState({ data: null, loading: !skip, error: '' });
  const active = useRef(false);
  const request = useRef(0);
  const key = JSON.stringify(payload);
  const run = useCallback(async () => {
    if (skip || active.current) return;
    active.current = true;
    const id = ++request.current;
    set((s) => ({ ...s, loading: true, error: '' }));
    try { const data = await api(action, payload); if (id === request.current) set({ data, loading: false, error: '' }); return data; }
    catch (e) { if (id === request.current) set((s) => ({ ...s, loading: false, error: e.message })); }
    finally { if (id === request.current) active.current = false; }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [action, key, skip, ...deps]);
  useEffect(() => {
    run();
    return () => { request.current++; active.current = false; };
  }, [run]);
  useEffect(() => {
    if (skip || !refreshMs) return;
    const refresh = () => { if (!document.hidden) run(); };
    const timer = window.setInterval(refresh, refreshMs);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('focus', refresh);
    window.addEventListener('online', refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('online', refresh);
    };
  }, [run, skip, refreshMs]);
  return { ...state, reload: run, setData: (d) => set((s) => ({ ...s, data: typeof d === 'function' ? d(s.data) : d })) };
}

/** onWheel for quantity boxes: the mouse wheel scrolls the page instead of changing the number. */
export const noWheel = (e) => { if (document.activeElement === e.currentTarget) e.currentTarget.blur(); };

/** Wrap an async action with a busy flag and toast on error / success. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const pending = useRef(null);
  const toast = useStore((s) => s.toast);
  // opts.onError(e): return true when the form shows the error itself (e.g. under the field), so no toast.
  const run = async (fn, okMsg, opts) => {
    // State updates render later; a ref closes the gap between two rapid events.
    if (pending.current) return pending.current;
    setBusy(true);
    const work = Promise.resolve().then(fn);
    pending.current = work;
    try {
      const r = await work;
      // Held for an admin (Approval): nothing was saved yet, so not the usual "saved" message.
      if (r && r.pending_approval) toast(`Sent to admin for approval (${r.approval?.no || ''}) — it is saved only after an admin approves it`, 'ok');
      else if (okMsg) toast(okMsg);
      return r;
    }
    catch (e) { if (!e.quiet && !isReloading() && !(opts?.onError && opts.onError(e))) toast(e.message, 'err'); throw e; } // quiet = the user chose to stop; reloading = a new version is loading
    finally { pending.current = null; setBusy(false); }
  };
  return [busy, run];
}

/** Promise-based confirmation dialog shared by editable master-data lists. */
export function useConfirm() {
  const [options, setOptions] = useState(null);
  const resolve = useRef(null);
  useEffect(() => () => { resolve.current?.(false); resolve.current = null; }, []);
  const finish = (answer) => {
    resolve.current?.(answer); resolve.current = null; setOptions(null);
  };
  const ask = (next) => new Promise((done) => {
    resolve.current?.(false); resolve.current = done; setOptions(next);
  });
  const dialog = options ? <Modal open title={options.title || 'Confirm'} size="sm" onClose={() => finish(false)} footer={<><Btn onClick={() => finish(false)}>{options.cancelLabel || 'Cancel'}</Btn><Btn kind="danger" onClick={() => finish(true)}>{options.confirmLabel || 'Delete'}</Btn></>}><p>{options.message}</p></Modal> : null;
  return [dialog, ask];
}

export function useHotkeys(map, deps = []) {
  const current = useRef(map);
  current.current = map;
  useEffect(() => {
    const h = (e) => {
      const k = (e.ctrlKey || e.metaKey ? 'mod+' : '') + (e.altKey ? 'alt+' : '') + e.key.toLowerCase();
      // Use the latest checkout state even when a caller omits a dependency.
      const fn = current.current[k] || current.current[e.key];
      if (fn) { e.preventDefault(); fn(e); }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

/* ---------- primitives ---------- */

// While busy a plain "Save…" button reads "Saving…" (busyText overrides it for any button).
const busyLabel = (children) => (typeof children === 'string' && /^Save\b/.test(children) ? 'Saving…' : children);
export function Btn({ kind = 'ghost', size, busy, busyText, children, className = '', ...p }) {
  return (
    <button {...p} className={`btn btn-${kind} ${size ? 'btn-' + size : ''} ${busy ? 'is-busy' : ''} ${className}`} disabled={!!(busy || p.disabled)} aria-busy={busy ? 'true' : undefined}>
      {busy && <span className="spin" aria-hidden />}
      {busy ? (busyText || busyLabel(children)) : children}
    </button>
  );
}

export function ClearFiltersButton({ onClick, children = 'Clear filters' }) {
  const toast = useStore((state) => state.toast);

  function clear(event) {
    const button = event.currentTarget;
    button.classList.remove('is-clearing');
    void button.offsetWidth;
    button.classList.add('is-clearing');
    onClick();
    toast('Filters cleared');
  }

  return (
    <Btn type="button" className="clear-filters" onClick={clear}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M3 12a9 9 0 1 1 2.6 6.4M3 4v8h8" />
      </svg>
      {children}
    </Btn>
  );
}

export function Field({ label, hint, error, children, wide, className = '' }) {
  return (
    <label className={`field ${wide ? 'wide' : ''} ${error ? 'has-error' : ''} ${className}`}>
      {label && <span className="field-label">{label}</span>}
      {children}
      {error ? <span className="field-hint field-error" role="alert">{error}</span> : hint && <span className="field-hint">{hint}</span>}
    </label>
  );
}

export function Badge({ tone = 'muted', children }) {
  return <span className={`badge badge-${tone}`}>{children}</span>;
}
export const statusTone = (s) => ({
  active: 'ok', cancelled: 'bad', Pending: 'warn', 'Sent to Vendor': 'info', Repaired: 'ok', Replaced: 'ok', Delivered: 'muted', Rejected: 'bad',
  in_stock: 'ok', sold: 'info', returned_supplier: 'warn'
}[s] || 'muted');

const EMPTY_ICONS = {
  inbox: <><path d="M3 13l3-8h12l3 8" /><path d="M3 13v6h18v-6h-5l-1.5 2.5h-5L8 13z" /></>,
  box: <><path d="M21 8l-9-5-9 5 9 5 9-5z" /><path d="M3 8v8l9 5 9-5V8" /><path d="M12 13v8" /></>,
  search: <><circle cx="11" cy="11" r="6.5" /><path d="M20 20l-4.2-4.2" /></>,
  receipt: <><path d="M6 3h12v18l-3-2-3 2-3-2-3 2z" /><path d="M9 8h6M9 12h6" /></>,
  ok: <><circle cx="12" cy="12" r="9" /><path d="M8 12.5l2.6 2.5L16 9.5" /></>
};
/** Empty state: icon, title, a line of help and optional buttons (`action`). `compact` keeps it small inside cards. */
export function Empty({ title = 'Nothing here yet', children, icon = 'inbox', action, compact = false }) {
  return (
    <div className={`empty ${compact ? 'compact' : ''}`}>
      {icon && <span className="empty-ic" aria-hidden="true"><svg width={compact ? 22 : 34} height={compact ? 22 : 34} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">{EMPTY_ICONS[icon] || EMPTY_ICONS.inbox}</svg></span>}
      <b>{title}</b>{children && <div className="empty-help">{children}</div>}
      {action && <div className="empty-actions">{action}</div>}
    </div>
  );
}
/** Loading placeholder: grey lines in the shape of content, with the label for screen readers and a quiet caption. */
export function Loading({ label = 'Loading' }) {
  return (
    <div className="loading" role="status" aria-live="polite">
      <div className="loading-lines" aria-hidden="true"><Bone w="62%" h={14} /><Bone w="88%" /><Bone w="74%" /><Bone w="40%" /></div>
      <small>{label}…</small>
    </div>
  );
}
export function ErrorBox({ error, onRetry }) {
  if (!error) return null;
  return <div className="errbox">{error} {onRetry && <Btn size="sm" onClick={onRetry}>Try again</Btn>}</div>;
}

export function PageHead({ title, sub, children, center }) {
  return (
    <header className="page-head">
      <div><h1>{title}</h1>{sub && <p>{sub}</p>}</div>
      {center}
      <div className="page-actions">{children}</div>
    </header>
  );
}

export function Tabs({ tabs, value, onChange }) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map((t) => {
        const [v, l] = Array.isArray(t) ? t : [t, t];
        return <button key={v} role="tab" aria-selected={value === v} className={value === v ? 'on' : ''} onClick={() => onChange(v)}>{l}</button>;
      })}
    </div>
  );
}

export function Modal({ open, title, onClose, children, footer, size = 'md', instant = false }) {
  const ref = useRef();
  // Pages that refresh in the background pass a new onClose on every render; keep the latest in a ref so
  // a refresh never re-runs the "focus the first field" step and pulls the cursor out of what is being typed.
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!open) return;
    const h = (e) => e.key === 'Escape' && closeRef.current?.();
    window.addEventListener('keydown', h);
    // Only when the dialog opens, and never if the user has already moved into it.
    if (!ref.current?.contains(document.activeElement)) ref.current?.querySelector('input,select,textarea,button:not(.x)')?.focus();
    return () => window.removeEventListener('keydown', h);
  }, [open]);
  if (!open) return null;
  return (
    <div className={`modal-bg ${instant ? 'instant' : ''}`} onMouseDown={(e) => e.target === e.currentTarget && onClose?.()}>
      <div className={`modal modal-${size}`} ref={ref} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head"><h2>{title}</h2><button className="x" onClick={onClose} aria-label="Close">×</button></div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

export function Toasts() {
  const toasts = useStore((s) => s.toasts);
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => <div key={t.id} className={`toast toast-${t.kind}`}>{t.msg}</div>)}
    </div>
  );
}

export function DateRange({ from, to, onChange }) {
  return (
    <div className="daterange">
      <DateInput value={from} onChange={(e) => onChange({ from: e.target.value, to })} aria-label="From date" />
      <span>to</span>
      <DateInput value={to} onChange={(e) => onChange({ from, to: e.target.value })} aria-label="To date" />
    </div>
  );
}

/** <select> that takes [{id,name}] */
export function Select({ value, onChange, options, placeholder = 'Select…', allowEmpty = true, ...p }) {
  return (
    <select value={value ?? ''} onChange={(e) => onChange(e.target.value)} {...p}>
      {allowEmpty && <option value="">{placeholder}</option>}
      {options.map((o) => <option key={o.id} value={o.id}>{o.name ?? o.label}</option>)}
    </select>
  );
}

export function DeleteBtn({ onClick, label = 'Delete', ...p }) {
  return <button type="button" className="del-btn" onClick={onClick} {...p}><svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6" /></svg>{label}</button>;
}

/** A small ⓘ beside a short line: the longer explanation shows on hover, focus or tap. */
export function Info({ children, label = 'More information', wide = false }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const away = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    const esc = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', away); document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', esc); };
  }, [open]);
  return (
    <span className="info-tip" ref={ref} onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>
      <button type="button" className="info-btn" aria-label={label} aria-expanded={open} onClick={() => setOpen((o) => !o)} onFocus={() => setOpen(true)} onBlur={() => setOpen(false)}>i</button>
      {open && <span role="tooltip" className={`info-pop${wide ? ' wide' : ''}`}>{children}</span>}
    </span>
  );
}
