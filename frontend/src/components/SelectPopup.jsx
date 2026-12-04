import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

/** Rows visible in an open dropdown before it scrolls. */
export const VISIBLE_ROWS = 10;
const ROW_H = 30;

const usable = (el) => el instanceof HTMLSelectElement && !el.multiple && !el.disabled && !(el.size > 1);
const optionsOf = (sel) => {
  const out = [];
  for (const node of sel.children) {
    if (node.tagName === 'OPTGROUP') {
      out.push({ group: node.label });
      for (const o of node.children) if (o.tagName === 'OPTION' && !o.hidden) out.push({ value: o.value, label: o.label || o.text, disabled: o.disabled || node.disabled, index: o.index });
    } else if (node.tagName === 'OPTION' && !node.hidden) out.push({ value: node.value, label: node.label || node.text, disabled: node.disabled, index: node.index });
  }
  return out;
};
const JUMP_PAUSE = 800; // ms: a longer gap between keys starts a new search
const searchable = (sel) => sel.dataset.search !== undefined;
const norm = (v) => String(v || '').toLowerCase();
const filterItems = (all, q) => { // names that start with the search come first, then names that contain it
  const w = norm(q).trim(); if (!w) return all;
  const hit = all.filter((x) => !x.group && x.value !== '' && norm(x.label).includes(w));
  return [...hit.filter((x) => norm(x.label).startsWith(w)), ...hit.filter((x) => !norm(x.label).startsWith(w))];
};
const firstPick = (items) => Math.max(0, items.findIndex((x) => !x.group && !x.disabled));
const setValue = (sel, index) => {
  if (sel.selectedIndex === index) return;
  sel.selectedIndex = index;
  sel.dispatchEvent(new Event('input', { bubbles: true }));
  sel.dispatchEvent(new Event('change', { bubbles: true }));
};

/**
 * Opens every ordinary <select> (mouse or Space / Alt+↓ / F4) as a list that shows 10 options and scrolls
 * for the rest. The <select> itself stays the source of truth, so React onChange and form code are unchanged.
 * Touch screens keep the phone's own picker.
 * A <select data-search> opens with a search box on top, and while it is focused (closed) a letter key jumps to
 * the next option starting with that letter, round and round (M, M, M … through every name starting with M).
 */
export default function SelectPopup() {
  const [open, setOpen] = useState(null); // { sel, items, hi, rect }
  const listRef = useRef(null), ulRef = useRef(null), typed = useRef({ s: '', t: 0 });
  const jump = useRef({ s: '', t: 0, sel: null }); // keys typed on a closed searchable select
  const mouse = useRef({ x: -1, y: -1, moved: false }); // only a real mouse move changes the highlight, not the list scrolling under a still pointer
  const state = useRef(open); state.current = open;

  useEffect(() => {
    if (!window.matchMedia?.('(pointer: fine)').matches) return undefined;
    const show = (sel) => {
      const items = optionsOf(sel);
      if (!items.some((x) => !x.group)) return;
      const hi = Math.max(0, items.findIndex((x) => !x.group && x.index === sel.selectedIndex));
      setOpen({ sel, items, all: items, q: '', search: searchable(sel), hi, rect: sel.getBoundingClientRect() });
    };
    const onDown = (e) => {
      const cur = state.current;
      if (cur && listRef.current?.contains(e.target)) return;
      if (e.button === 0 && usable(e.target)) {
        e.preventDefault();
        e.target.focus();
        if (cur?.sel === e.target) setOpen(null); else show(e.target);
        return;
      }
      if (cur) setOpen(null);
    };
    const onKey = (e) => {
      const cur = state.current;
      if (!cur) {
        if (usable(e.target) && (e.key === ' ' || e.key === 'F4' || (e.altKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp')))) { e.preventDefault(); show(e.target); }
        else if (usable(e.target) && searchable(e.target) && e.key.length === 1 && /\S/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) {
          // Type to find. Keys typed quickly together (APAC) jump to the first name starting with them; after a short
          // pause typing starts over. The same key again (A, A, A…) goes to the next name starting with it, round and round.
          e.preventDefault();
          const sel = e.target, k = e.key.toLowerCase(), now = Date.now(), j = jump.current;
          if (j.sel !== sel || now - j.t > JUMP_PAUSE) j.s = '';
          j.s += k; j.t = now; j.sel = sel;
          const opts = optionsOf(sel).filter((x) => !x.group && !x.disabled && x.value !== '');
          const starts = (w) => opts.filter((x) => norm(x.label).trim().startsWith(w)).map((x) => x.index);
          const word = starts(j.s), same = [...j.s].every((c) => c === j.s[0]);
          if (same) {
            const hits = starts(k); // one letter, or the same letter again: next name with that letter
            if (hits.length) setValue(sel, hits.find((i) => i > sel.selectedIndex) ?? hits[0]);
          } else if (word.length) setValue(sel, word[0]); // a word typed quickly: the first name starting with it
        }
        return;
      }
      const { items } = cur;
      const step = (from, d) => { let i = from; for (let n = 0; n < items.length; n++) { i += d; if (i < 0 || i >= items.length) return from; if (!items[i].group && !items[i].disabled) return i; } return from; };
      const move = (hi) => { e.preventDefault(); e.stopPropagation(); setOpen({ ...cur, hi }); };
      if (e.key === 'ArrowDown') return move(step(cur.hi, 1));
      if (e.key === 'ArrowUp') return move(step(cur.hi, -1));
      if (e.key === 'PageDown') { let h = cur.hi; for (let n = 0; n < VISIBLE_ROWS - 1; n++) h = step(h, 1); return move(h); }
      if (e.key === 'PageUp') { let h = cur.hi; for (let n = 0; n < VISIBLE_ROWS - 1; n++) h = step(h, -1); return move(h); }
      if (e.key === 'Home') return move(step(-1, 1));
      if (e.key === 'End') return move(step(items.length, -1));
      if (e.key === 'Enter' || (e.key === ' ' && !cur.search)) {
        e.preventDefault(); e.stopPropagation();
        const it = items[cur.hi]; if (it && !it.group && !it.disabled) setValue(cur.sel, it.index);
        setOpen(null); cur.sel.focus(); return;
      }
      if (e.key === 'Escape' || e.key === 'Tab') { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); } setOpen(null); if (cur.search) cur.sel.focus(); return; }
      if (cur.search) return; // letters go into the search box
      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault(); e.stopPropagation();
        const now = Date.now(), t = typed.current;
        t.s = (now - t.t < 800 ? t.s : '') + e.key.toLowerCase(); t.t = now;
        const found = items.findIndex((x) => !x.group && !x.disabled && String(x.label).toLowerCase().startsWith(t.s));
        if (found >= 0) setOpen({ ...cur, hi: found });
      }
    };
    const onScroll = (e) => { if (state.current && !listRef.current?.contains(e.target)) setOpen(null); };
    const onResize = () => setOpen(null);
    const onMove = (e) => { const m = mouse.current; m.moved = m.x !== e.clientX || m.y !== e.clientY; m.x = e.clientX; m.y = e.clientY; };
    document.addEventListener('mousemove', onMove, true);
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('mousemove', onMove, true);
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
    };
  }, []);

  // Keep the highlighted row in view.
  useLayoutEffect(() => {
    const ul = ulRef.current; if (!ul || !open) return;
    const li = ul.children[open.hi]; if (!li) return;
    if (li.offsetTop < ul.scrollTop) ul.scrollTop = li.offsetTop - 4;
    else if (li.offsetTop + li.offsetHeight > ul.scrollTop + ul.clientHeight) ul.scrollTop = li.offsetTop + li.offsetHeight - ul.clientHeight + 4;
  }, [open]);

  if (!open) return null;
  const { rect, items, hi, sel, search } = open;
  const height = Math.max(1, Math.min(items.length, VISIBLE_ROWS)) * ROW_H + 8 + (search ? 44 : 0);
  const below = window.innerHeight - rect.bottom - 8, above = rect.top - 8;
  const up = below < height && above > below;
  const style = { left: Math.max(4, Math.min(rect.left, window.innerWidth - Math.max(rect.width, 160) - 4)), minWidth: Math.max(rect.width, search ? 220 : 0), maxHeight: VISIBLE_ROWS * ROW_H + 8 };
  if (up) style.bottom = window.innerHeight - rect.top + 2; else style.top = rect.bottom + 2;
  const pick = (it) => { if (it.group || it.disabled) return; setValue(sel, it.index); setOpen(null); sel.focus(); };
  const list = (
    <ul ref={search ? ulRef : (el) => { listRef.current = el; ulRef.current = el; }} className={search ? 'select-pop-list' : 'select-pop'} role="listbox" aria-label={sel.getAttribute('aria-label') || sel.labels?.[0]?.textContent || 'Options'} style={search ? { maxHeight: VISIBLE_ROWS * ROW_H + 8 } : style}>
      {items.map((it, i) => it.group
        ? <li key={'g' + i} className="grp" role="presentation">{it.group}</li>
        : <li key={i} role="option" aria-selected={it.index === sel.selectedIndex} aria-disabled={it.disabled || undefined}
            className={[i === hi && 'hi', it.index === sel.selectedIndex && 'cur', it.disabled && 'off'].filter(Boolean).join(' ')}
            onMouseMove={() => { if (mouse.current.moved && !it.disabled && i !== hi) setOpen({ ...open, hi: i }); }} onMouseDown={(e) => { e.preventDefault(); pick(it); }}>{it.label}</li>)}
      {!items.length && <li className="off" role="presentation">No match</li>}
    </ul>
  );
  if (!search) return createPortal(list, document.body);
  const { maxHeight, ...box } = style;
  return createPortal(
    <div ref={listRef} className="select-pop select-pop-search" style={box}>
      <input className="select-pop-q" autoFocus value={open.q} placeholder="Search…" aria-label={`Search ${sel.getAttribute('aria-label') || sel.labels?.[0]?.textContent || 'options'}`}
        onChange={(e) => { const q = e.target.value, items2 = filterItems(open.all, q); setOpen({ ...open, q, items: items2, hi: firstPick(items2) }); }} />
      {list}
    </div>, document.body);
}
