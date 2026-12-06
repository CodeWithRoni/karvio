// Make Purchase / Edit purchase: the IMEI box under a phone ("IMEI (mobile)" product). One row per phone,
// IMEI 1 + IMEI 2 (empty for a single-SIM phone). Scan IMEI 1, Enter, scan IMEI 2, Enter: the next row is ready.
import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { imeiProblem, parseImeiLines } from '../lib/imei';

/** Every IMEI typed in the purchase: where it is first entered (line, phone, IMEI 1 or 2). A phone's IMEI 1 and IMEI 2 both count. */
export function imeiCounts(lineList) {
  const m = new Map();
  lineList.forEach((phones, li) => (phones || []).forEach(({ a, b }, ri) => [a, b].forEach((x, ci) => { const k = String(x || '').trim(); if (k && !m.has(k)) m.set(k, { at: `${li}:${ri}:${ci}`, row: ri + 1, li }); })));
  return m;
}
/** The problem of one IMEI box cell ('' when it is fine). at = "line:phone:column" of this cell; only a later repeat is marked. */
export function cellProblem(v, counts, used, ignore, at) {
  const k = String(v || '').trim();
  if (!k) return '';
  const bad = imeiProblem(k);
  if (bad) return bad;
  const first = counts.get(k);
  if (first && at && first.at !== at) return `Already entered${first.li === Number(at.split(':')[0]) ? ` in phone ${first.row}` : ' for another phone above'}`;
  if (used && used[k] && !(ignore && ignore.has(k))) return `Already in the shop: ${used[k]}`;
  return '';
}
/** How many IMEI problems a list of phones has (an empty IMEI 1 with an IMEI 2 counts too). */
export function phoneProblems(phones, counts, used, ignore, li = 0) {
  return (phones || []).reduce((n, { a, b }, ri) => n + (!String(a || '').trim() ? 1 : cellProblem(a, counts, used, ignore, `${li}:${ri}:0`) ? 1 : 0) + (cellProblem(b, counts, used, ignore, `${li}:${ri}:1`) ? 1 : 0), 0);
}
/** Which of these IMEIs are already phones in the shop (asked from the server a moment after typing stops). */
export function useImeiUsed(list) {
  const key = [...new Set(list.filter((x) => /^\d{15}$/.test(x)))].sort().join(',');
  const [used, setUsed] = useState({});
  useEffect(() => {
    if (!key) return undefined;
    const t = setTimeout(() => { api('imei.check', { imeis: key.split(',') }).then((r) => setUsed((m) => ({ ...m, ...(r?.used || {}) }))).catch(() => {}); }, 350);
    return () => clearTimeout(t);
  }, [key]);
  return used;
}

export default function ImeiBox({ name, phones, onChange, counts, used, ignore, autoFocus, li = 0 }) {
  const [a, setA] = useState('');
  const [b, setB] = useState('');
  const [paste, setPaste] = useState(null); // text of the "Paste many" box, or null when closed
  const aRef = useRef(), bRef = useRef();
  const add = (list) => {
    const fresh = list.map(({ a: x, b: y }) => ({ a: String(x || '').trim(), b: String(y || '').trim() })).filter((x) => x.a);
    if (fresh.length) onChange([...phones, ...fresh]);
  };
  const commit = () => { if (!a.trim()) return; add([{ a, b }]); setA(''); setB(''); setTimeout(() => aRef.current?.focus(), 0); };
  const set = (i, patch) => onChange(phones.map((p, j) => (j === i ? { ...p, ...patch } : p)));
  const err = (v, at) => cellProblem(v, counts, used, ignore, at);
  // The row being typed is not in counts yet: one more of the same IMEI is already a repeat.
  const draftErr = (v) => imeiProblem(v) || (counts.get(String(v).trim()) ? 'Already entered in this purchase' : err(v, 'new'));
  const cell = (v, onEdit, label, ph, at) => {
    const e = err(v, at);
    return <div className="imei-cell"><input className={`imei-in ${e ? 'invalid' : v ? 'ok' : ''}`} value={v} onChange={(ev) => onEdit(ev.target.value.replace(/\s+/g, ''))} inputMode="numeric" maxLength={20} placeholder={ph} aria-label={label} aria-invalid={!!e} />{e && <div className="imei-err">{e}</div>}</div>;
  };
  return (
    <div className="imei-box" onClick={(e) => e.stopPropagation()}>
      <div className="imei-head">
        <span><b>IMEI</b> — {name} <span className="imei-pill">{phones.length} phone{phones.length === 1 ? '' : 's'}</span></span>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setPaste(paste === null ? '' : null)}>{paste === null ? 'Paste many' : 'Close'}</button>
      </div>
      {paste !== null && (
        <div className="imei-paste">
          <textarea rows={4} value={paste} onChange={(e) => setPaste(e.target.value)} placeholder={'One phone per line: IMEI 1, then IMEI 2\n354678123456704 354678123456886\n861234056789103'} aria-label={`Paste IMEIs of ${name}`} autoFocus />
          <div className="imei-paste-foot"><span className="muted">{parseImeiLines(paste).length} phone(s)</span><button type="button" className="btn btn-primary btn-sm" disabled={!parseImeiLines(paste).length} onClick={() => { add(parseImeiLines(paste)); setPaste(null); }}>Add these phones</button></div>
        </div>
      )}
      <div className="imei-grid">
        <div className="h">#</div><div className="h">IMEI 1 <span className="req">*</span></div><div className="h">IMEI 2 <span className="muted">(empty for single SIM)</span></div><div />
        {phones.map((p, i) => (
          <div className="imei-row" key={i} style={{ display: 'contents' }}>
            <div className="n">{i + 1}</div>
            {cell(p.a, (v) => set(i, { a: v }), `IMEI 1 of phone ${i + 1}`, 'IMEI 1', `${li}:${i}:0`)}
            {cell(p.b, (v) => set(i, { b: v }), `IMEI 2 of phone ${i + 1}`, '— single SIM —', `${li}:${i}:1`)}
            <button type="button" className="x" onClick={() => onChange(phones.filter((_, j) => j !== i))} aria-label={`Remove phone ${i + 1}`}>×</button>
          </div>
        ))}
        <div className="n">+</div>
        <div className="imei-cell"><input ref={aRef} className={`imei-in new ${a && draftErr(a) ? 'invalid' : ''}`} value={a} autoFocus={autoFocus} inputMode="numeric" maxLength={20}
          placeholder="Scan or type IMEI 1 of the next phone…" aria-label={`IMEI 1 of the next ${name}`}
          onChange={(e) => setA(e.target.value.replace(/\s+/g, ''))}
          onPaste={(e) => { const t = e.clipboardData.getData('text'); if (/\n/.test(t.trim())) { e.preventDefault(); add(parseImeiLines(t)); } }}
          onKeyDown={(e) => { if ((e.key === 'Enter' || e.key === 'Tab') && a.trim()) { e.preventDefault(); bRef.current?.focus(); } }} />{a && draftErr(a) && <div className="imei-err">{draftErr(a)}</div>}</div>
        <div className="imei-cell"><input ref={bRef} className={`imei-in new ${b && draftErr(b) ? 'invalid' : ''}`} value={b} inputMode="numeric" maxLength={20} placeholder="IMEI 2 (Enter to add)" aria-label={`IMEI 2 of the next ${name}`}
          onChange={(e) => setB(e.target.value.replace(/\s+/g, ''))}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commit(); } }} />{b && draftErr(b) && <div className="imei-err">{draftErr(b)}</div>}</div>
        <button type="button" className="btn btn-ghost btn-sm" disabled={!a.trim()} onClick={commit} aria-label="Add this phone">Add</button>
      </div>
    </div>
  );
}
