import { useEffect, useRef, useState } from 'react';

const SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const FULL = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const thisMonth = () => new Date(Date.now() + 6 * 3600e3).toISOString().slice(0, 7);

/** A month picker: a button showing the month; it opens a small year view (‹ year ›, 12 months).
 *  value "YYYY-MM" or ''. Arrow keys move, Enter picks, Esc or a click outside closes. "Clear" sets ''. */
export default function MonthPicker({ value, onChange, placeholder = 'Choose a month', label, clearLabel = 'Clear' }) {
  const [open, setOpen] = useState(false);
  const [year, setYear] = useState(() => Number((value || thisMonth()).slice(0, 4)));
  const [focus, setFocus] = useState(() => Number((value || thisMonth()).slice(5, 7)) - 1);
  const box = useRef(null), grid = useRef(null), btn = useRef(null);
  const now = thisMonth();
  useEffect(() => {
    if (!open) return undefined;
    const away = (e) => { if (box.current && !box.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', away);
    grid.current?.querySelectorAll('button')[focus]?.focus();
    return () => document.removeEventListener('mousedown', away);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (open) grid.current?.querySelectorAll('button')[focus]?.focus(); }, [focus, year, open]);
  const show = () => { const v = value || now; setYear(Number(v.slice(0, 4))); setFocus(Number(v.slice(5, 7)) - 1); setOpen(true); };
  const pick = (m) => { onChange(`${year}-${String(m + 1).padStart(2, '0')}`); setOpen(false); btn.current?.focus(); };
  const move = (d) => { let m = focus + d, y = year; while (m < 0) { m += 12; y--; } while (m > 11) { m -= 12; y++; } setYear(y); setFocus(m); };
  const key = (e) => {
    const k = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -4, ArrowDown: 4 }[e.key];
    if (k) { e.preventDefault(); move(k); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setOpen(false); btn.current?.focus(); }
  };
  return (
    <div className="mpick" ref={box}>
      <button type="button" ref={btn} className={`mpick-btn ${open ? 'on' : ''} ${value ? '' : 'empty'}`} aria-haspopup="dialog" aria-expanded={open} aria-label={label ? `${label}: ${value ? `${FULL[Number(value.slice(5, 7)) - 1]} ${value.slice(0, 4)}` : placeholder}` : undefined}
        onClick={() => (open ? setOpen(false) : show())}>
        <span>{value ? `${FULL[Number(value.slice(5, 7)) - 1]} ${value.slice(0, 4)}` : placeholder}</span>
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M3 10h18M8 3v4M16 3v4" /></svg>
      </button>
      {open && (
        <div className="mpick-pop" role="dialog" aria-label={label || 'Choose a month'} onKeyDown={key}>
          <div className="mpick-head">
            <button type="button" onClick={() => setYear(year - 1)} aria-label="Previous year">‹</button>
            <b>{year}</b>
            <button type="button" onClick={() => setYear(year + 1)} aria-label="Next year">›</button>
          </div>
          <div className="mpick-months" ref={grid}>
            {SHORT.map((m, i) => {
              const ym = `${year}-${String(i + 1).padStart(2, '0')}`;
              return <button type="button" key={m} tabIndex={i === focus ? 0 : -1} className={`${ym === value ? 'on' : ''} ${ym === now ? 'now' : ''}`} aria-pressed={ym === value} aria-label={`${FULL[i]} ${year}`} onClick={() => pick(i)} onFocus={() => setFocus(i)}>{m}</button>;
            })}
          </div>
          <div className="mpick-foot"><span className="muted">Blue = this month</span>{value && <button type="button" className="mpick-clear" onClick={() => { onChange(''); setOpen(false); btn.current?.focus(); }}>{clearLabel}</button>}</div>
        </div>
      )}
    </div>
  );
}
