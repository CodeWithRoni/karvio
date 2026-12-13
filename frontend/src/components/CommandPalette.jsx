import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { useStore } from '../lib/store';
import { NAV } from './Layout';
import NavIcon from './NavIcon';

const norm = (v) => String(v || '').toLowerCase();
const LIMIT = 5;

/**
 * Ctrl+K (⌘K on a Mac) from any page: find a page, product, customer or supplier and jump there, or search an
 * invoice / serial number in Advanced Search. ↑ ↓ to move, Enter to open, Esc to close.
 */
export default function CommandPalette() {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [hi, setHi] = useState(0);
  const nav = useNavigate();
  const { products, customers, suppliers, can } = useStore();
  const inputRef = useRef(null), listRef = useRef(null);

  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'k') { e.preventDefault(); setOpen((o) => !o); }
    };
    const onOpen = () => setOpen(true);
    window.addEventListener('keydown', onKey); window.addEventListener('karvio:search', onOpen);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('karvio:search', onOpen); };
  }, []);
  useEffect(() => { if (open) { setQ(''); setHi(0); setTimeout(() => inputRef.current?.focus(), 0); } }, [open]);
  // Escape closes it even before the search box has the focus (it gets it a moment after opening).
  useEffect(() => {
    if (!open) return undefined;
    const esc = (e) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); setOpen(false); } };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [open]);

  const items = useMemo(() => {
    const words = norm(q).trim().split(/\s+/).filter(Boolean);
    const hit = (text) => words.every((w) => text.includes(w));
    const out = [];
    const pages = NAV.filter((n) => n.to && (!n.perm || can(n.perm)) && (!n.staffOnly || useStore.getState().user?.role !== 'admin') && (!n.phoneShop || useStore.getState().settings?.imei_on === 'true') && (!words.length || hit(norm(n.label))));
    pages.slice(0, words.length ? LIMIT : 8).forEach((n) => out.push({ section: 'Pages', key: 'p' + n.to, title: n.label, sub: n.key ? `Alt+${n.key}` : '', icon: n.to, go: () => nav(n.to) }));
    if (words.length) {
      products.filter((p) => p.active && hit(norm(`${p.name} ${p.sku} ${p.barcode}`))).slice(0, LIMIT).forEach((p) => out.push({
        section: 'Products', key: 'r' + p.id, title: p.name, sub: p.service ? 'Service' : `${[p.sku, p.barcode].filter(Boolean).join(' · ')}${p.sku || p.barcode ? ' · ' : ''}${p.stock_hidden ? (Number(p.stock) > 0 ? 'In stock' : 'Out of stock') : `${Number(p.available ?? p.stock) || 0} in stock`}`,
        icon: '/products', go: () => nav(`/advanced-search?product=${encodeURIComponent(p.id)}&name=${encodeURIComponent(p.name)}`) }));
      if (can('customers')) customers.filter((c) => hit(norm(`${c.name} ${c.phones} ${c.address}`))).slice(0, LIMIT).forEach((c) => out.push({
        section: 'Customers', key: 'c' + c.id, title: c.name, sub: [c.phones, c.address].filter(Boolean).join(' · '), icon: '/customers', go: () => nav(`/customers/${c.id}`) }));
      if (can('suppliers')) suppliers.filter((s) => hit(norm(`${s.name} ${s.phones} ${s.address}`))).slice(0, LIMIT).forEach((s) => out.push({
        section: 'Suppliers', key: 's' + s.id, title: s.name, sub: [s.phones, s.address].filter(Boolean).join(' · '), icon: '/suppliers', go: () => nav(`/suppliers/${s.id}`) }));
      out.push({ section: 'Invoice or serial', key: 'q', title: `Search “${q.trim()}”`, sub: 'Invoice, purchase, job number or serial / IMEI in Advanced Search', icon: '/advanced-search',
        go: () => nav(`/advanced-search?q=${encodeURIComponent(q.trim())}`) });
    }
    return out;
  }, [q, products, customers, suppliers, can, nav]);

  useEffect(() => { setHi(0); }, [q]);
  useEffect(() => { listRef.current?.querySelector('.cmdk-item.on')?.scrollIntoView({ block: 'nearest' }); }, [hi]);
  if (!open) return null;

  const pick = (it) => { if (!it) return; setOpen(false); it.go(); };
  const onKey = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); setOpen(false); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setHi((h) => Math.min(h + 1, items.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => Math.max(h - 1, 0)); }
    else if (e.key === 'Enter') { e.preventDefault(); pick(items[hi]); }
  };
  let last = '';
  return createPortal(
    <div className="cmdk-back" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
      <div className="cmdk" role="dialog" aria-modal="true" aria-label="Search everything">
        <div className="cmdk-input">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
          <input ref={inputRef} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onKey} placeholder="Search pages, products, customers, suppliers, invoices, serials…"
            aria-label="Search everything" role="combobox" aria-expanded="true" aria-controls="cmdk-list" aria-activedescendant={items[hi] ? `cmdk-${hi}` : undefined} autoComplete="off" spellCheck={false} />
          <kbd>Esc</kbd>
        </div>
        <ul className="cmdk-list" id="cmdk-list" role="listbox" ref={listRef}>
          {items.map((it, i) => {
            const head = it.section !== last ? it.section : ''; last = it.section;
            return [head && <li key={'h' + it.section} className="cmdk-sec" role="presentation">{head}</li>,
              <li key={it.key} id={`cmdk-${i}`} role="option" aria-selected={i === hi} className={`cmdk-item ${i === hi ? 'on' : ''}`}
                onMouseMove={() => i !== hi && setHi(i)} onMouseDown={(e) => { e.preventDefault(); pick(it); }}>
                <span className="cmdk-ico"><NavIcon name={it.icon} /></span>
                <span className="cmdk-text"><b>{it.title}</b>{it.sub && <small>{it.sub}</small>}</span>
                {i === hi && <kbd>Enter</kbd>}
              </li>];
          })}
          {!items.length && <li className="cmdk-empty">Nothing found.</li>}
        </ul>
        <div className="cmdk-foot"><span><kbd>↑</kbd><kbd>↓</kbd> move</span><span><kbd>Enter</kbd> open</span><span><kbd>Ctrl</kbd>+<kbd>K</kbd> anywhere</span></div>
      </div>
    </div>, document.body);
}
