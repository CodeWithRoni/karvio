import { useRef, useState } from 'react';

/** Serial numbers as bordered chips, for the invoice and purchase edit forms. value: "A, B, C" (kept as text so the
 *  forms save as before). A scanner types a serial and presses Enter (or Tab): that serial becomes a chip, so two
 *  scans never run together. Commas and a pasted list (one per line) work too; Backspace in the empty box removes
 *  the last chip; a serial entered twice is shown once and the box says so. */
export default function SerialChips({ value, onChange, label }) {
  const list = String(value || '').split(/[,\n]/).map((x) => x.trim()).filter(Boolean);
  const [draft, setDraft] = useState('');
  const [note, setNote] = useState('');
  const box = useRef(null);
  const add = (text) => {
    const fresh = String(text).split(/[\r\n\t,]+/).map((x) => x.trim()).filter(Boolean);
    if (!fresh.length) return false;
    const seen = new Set(list.map((x) => x.toLowerCase())), out = [...list], dup = [];
    fresh.forEach((s) => { if (seen.has(s.toLowerCase())) dup.push(s); else { seen.add(s.toLowerCase()); out.push(s); } });
    setNote(dup.length ? `${dup.join(', ')} ${dup.length === 1 ? 'is' : 'are'} already in the list` : '');
    onChange(out.join(', '));
    return true;
  };
  const remove = (i) => { onChange(list.filter((_, j) => j !== i).join(', ')); setNote(''); box.current?.focus(); };
  const key = (e) => {
    if (e.key === 'Enter' || e.key === ',' || (e.key === 'Tab' && draft.trim())) { e.preventDefault(); if (add(draft)) setDraft(''); }
    else if (e.key === 'Backspace' && !draft && list.length) { e.preventDefault(); remove(list.length - 1); }
  };
  const paste = (e) => { const t = e.clipboardData?.getData('text') || ''; if (/[\r\n\t,]/.test(t)) { e.preventDefault(); add(draft + t); setDraft(''); } };
  return (
    <div className="ser-chips" onClick={() => box.current?.focus()}>
      <div className="ser-chips-head"><span>Serial numbers</span><b>{list.length}</b></div>
      <div className="ser-chips-box">
        {list.map((s, i) => (
          <span className="ser-chip" key={s + i} title={`Serial ${i + 1}`}>{s}
            <button type="button" onClick={(e) => { e.stopPropagation(); remove(i); }} aria-label={`Remove serial ${s}`}>×</button></span>
        ))}
        <input ref={box} value={draft} onChange={(e) => { setDraft(e.target.value); setNote(''); }} onKeyDown={key} onPaste={paste} onBlur={() => { if (add(draft)) setDraft(''); }}
          placeholder={list.length ? 'Scan the next serial…' : 'Scan or type a serial, then Enter'} aria-label={label} />
      </div>
      {note && <div className="ser-chips-note" role="status">{note}</div>}
    </div>
  );
}
