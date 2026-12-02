// Customers / Suppliers directory tools, the same icons as Product setup: Export (Excel / PDF / Print),
// Import from Excel or CSV, and a demo file to copy the layout from.
import { useEffect, useRef, useState } from 'react';
import { useStore } from '../lib/store';
import { api } from '../lib/api';
import { Btn, Modal } from './ui';
import { exportExcel, exportPdf, printTable } from '../lib/export';
import { splitList } from '../lib/format';

const Icon = {
  export: <><path d="M14 3H5v18h14v-8M14 3v5h5" /><path d="M12 12 21 3m-6 0h6v6" /></>,
  import: <><path d="M14 3H5v18h14v-8M14 3v5h5" /><path d="m21 3-9 9m0-6v6h6" /></>,
  info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 7.5v.5" /></>
};
const Svg = ({ name, size = 16 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">{Icon[name]}</svg>
);

const COLS = [
  { key: 'name', label: 'Name' },
  { key: 'phones', label: 'Phone' },
  { key: 'address', label: 'Address' },
  { key: 'opening_balance', label: 'Opening balance', type: 'num' },
  { key: 'note', label: 'Note' }
];
const DEMO = {
  customer: [['Rahim Uddin', '01711000000', 'Mirpur 10, Dhaka', 0, ''], ['Karim Traders', '01811000000, 01911000000', 'Agrabad, Chattogram', 2500, 'Old due from the paper book'], ['Walk-in Nasima', '', '', 0, '']],
  supplier: [['Star Tech Distribution', '01711000001', 'IDB Bhaban, Dhaka', 0, ''], ['Smart Technologies', '01811000001', 'Agargaon, Dhaka', 15000, 'Opening payable'], ['Global Brand', '', 'Banani, Dhaka', 0, '']]
};
// Accepted column titles (case, spaces and symbols are ignored).
const ALIASES = {
  name: ['name', 'customer', 'customername', 'supplier', 'suppliername', 'party', 'partyname'],
  phones: ['phone', 'phones', 'mobile', 'mobileno', 'mobilenumber', 'phonenumber', 'contact', 'number'],
  address: ['address', 'addresses', 'location'],
  opening_balance: ['openingbalance', 'opening', 'balance', 'due', 'openingdue', 'payable', 'openingpayable'],
  note: ['note', 'notes', 'remark', 'remarks', 'comment']
};
export function mapPartyRows(raw) {
  return raw.map((r) => {
    const cells = Object.fromEntries(Object.entries(r).map(([k, v]) => [String(k).toLowerCase().replace(/[^a-z]/g, ''), String(v ?? '').trim()]));
    const out = {};
    for (const [field, names] of Object.entries(ALIASES)) { const k = names.find((n) => n in cells); out[field] = k ? cells[k] : ''; }
    return out;
  }).filter((r) => Object.values(r).some((v) => v !== ''));
}

export default function PartyIO({ kind, rows, onImported }) {
  const title = kind === 'customer' ? 'Customers' : 'Suppliers';
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const box = useRef(), file = useRef();
  useEffect(() => {
    if (!open) return;
    const close = (e) => { if (!box.current?.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  const flat = () => rows.map((r) => ({ name: r.name, phones: splitList(r.phones || '').join(', '), address: String(r.addresses || r.address || '').split('|').filter(Boolean).join('; '), opening_balance: Number(r.opening_balance) || 0, note: r.note || '' }));
  const run = (fn) => { setOpen(false); fn(title, COLS, flat()); };
  const demo = async () => {
    const XLSX = await import('xlsx');
    const ws = XLSX.utils.aoa_to_sheet([COLS.map((c) => c.label), ...DEMO[kind]]);
    ws['!cols'] = [{ wch: 26 }, { wch: 28 }, { wch: 28 }, { wch: 16 }, { wch: 30 }];
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Import');
    XLSX.writeFile(wb, `demo-import-${kind}s.xlsx`);
  };
  const pickFile = async (e) => {
    const f = e.target.files?.[0]; e.target.value = '';
    if (!f) return;
    const toast = useStore.getState().toast;
    setBusy(true);
    try {
      const XLSX = await import('xlsx');
      const wb = XLSX.read(await f.arrayBuffer());
      const list = mapPartyRows(XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: '', raw: false }));
      if (!list.length) { toast(`No usable rows found in ${f.name}. Download the demo file to see the column titles.`, 'err'); return; }
      const r = await api(`${kind}s.import`, { rows: list });
      await onImported?.();
      toast(`${r.added} added${r.skipped.length ? `, ${r.skipped.length} skipped` : ''}`, r.added ? 'ok' : 'err');
      if (r.skipped.length) setResult({ fileName: f.name, ...r });
    } catch (err) { toast(err.message, 'err'); } finally { setBusy(false); }
  };
  return (
    <div className="md-tools party-io" ref={box}>
      <button type="button" className="md-tool" title={`Export ${title}`} onClick={() => setOpen(!open)} aria-haspopup="menu" aria-expanded={open} aria-label={`Export ${title}`}><Svg name="export" /></button>
      {open && (
        <div className="md-menu" role="menu">
          <button type="button" role="menuitem" onClick={() => run(exportExcel)}>Excel (.xlsx)</button>
          <button type="button" role="menuitem" onClick={() => run(exportPdf)}>PDF</button>
          <button type="button" role="menuitem" onClick={() => run(printTable)}>Print</button>
        </div>
      )}
      <button type="button" className="md-tool" title={busy ? 'Importing…' : `Import ${title}`} disabled={busy} onClick={() => file.current?.click()} aria-label={`Import ${title}`}><Svg name="import" /></button>
      <input ref={file} type="file" hidden accept=".xlsx,.xls,.csv,.ods" onChange={pickFile} />
      <button type="button" className="md-info" title="Download demo import" data-tip="Download demo import" aria-label={`Download demo import file for ${title}`} onClick={demo}><Svg name="info" size={15} /></button>
      <Modal open={!!result} onClose={() => setResult(null)} size="sm" title="Import finished"
        footer={<Btn kind="primary" onClick={() => setResult(null)}>OK</Btn>}>
        {result && <>
          <p style={{ marginTop: 0 }}><b>{result.added}</b> added from {result.fileName}. These rows were skipped:</p>
          <ul className="md-skipped">{result.skipped.map((x) => <li key={x.row}><b>Row {x.row}</b>{x.value ? ` (${x.value})` : ''}: {x.reason}</li>)}</ul>
        </>}
      </Modal>
    </div>
  );
}
