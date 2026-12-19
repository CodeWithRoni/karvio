import { byName } from '../lib/byName';
import { imeiText } from '../lib/imei';
import { useState } from 'react';
import { api } from '../lib/api';
import { fdate, fdatetime, isLifetimeDate, today } from '../lib/format';
import { printHtml, esc, shopContacts } from '../lib/export';
import { useStore } from '../lib/store';
import DataTable from '../components/DataTable';
import { excelClaims, pdfClaims, printClaims } from '../lib/salesDocs';
const claimDocs = { excel: (rows) => excelClaims(rows, `warranty-claims-${rows.length}.xlsx`), pdf: (rows) => pdfClaims(rows, `warranty-claims-${rows.length}.pdf`), print: (rows) => printClaims(rows) };
import { useApi, PageHead, Tabs, Modal, Btn, Field, Badge, statusTone, useAction, ErrorBox, Empty } from '../components/ui';

const STATUSES = ['Pending', 'Sent to Vendor', 'Repaired', 'Replaced', 'Delivered', 'Rejected'];

export default function Warranty() {
  const [status, setStatus] = useState('open');
  const ending = status === 'ending';
  const list = useApi('claims.list', { status: status === 'all' ? '' : status }, [], { skip: ending });
  const [newOpen, setNewOpen] = useState(false);
  const [sel, setSel] = useState(null);

  return (
    <>
      <PageHead title="Warranty claims" sub="Receive faulty items, send them to the vendor, and track every step until delivery.">
        <Btn kind="primary" onClick={() => setNewOpen(true)}>Receive warranty item</Btn>
      </PageHead>
      <div className="filters">
        <Tabs tabs={[['open', 'Open'], ...STATUSES.map((s) => [s, s]), ['all', 'All'], ['ending', 'Ending soon']]} value={status} onChange={setStatus} />
      </div>
      {ending ? <EndingSoon /> : <>
      <ErrorBox error={list.error} onRetry={list.reload} />
      {(status === 'open' || status === 'Sent to Vendor') && <AtVendor rows={list.data || []} onOpen={setSel} />}
      <DataTable title="Warranty claims" exportMeta={{ period: `As of ${fdate(today())}`, filters: [`Status: ${status}`] }} loading={list.loading} rows={list.data || []} docExport={claimDocs} onRowClick={setSel}
        columns={[
          { key: 'claim_no', label: 'Claim #' }, { key: 'date', label: 'Received', type: 'date' },
          { key: 'product_name', label: 'Product' }, { key: 'serial', label: 'Serial / IMEI', value: (r) => imeiText(r.serial, r.imei2 ? { [r.serial]: r.imei2 } : null), render: (r) => (r.imei2 ? <span className="imei-lines">{r.serial}<br />{r.imei2}</span> : r.serial) }, { key: 'invoice_no', label: 'Invoice' },
          { key: 'customer_name', label: 'Customer' }, { key: 'phone', label: 'Phone' }, { key: 'issue', label: 'Problem', className: 'clip' },
          { key: 'in_warranty', label: 'Coverage', value: (r) => (r.in_warranty ? 'In warranty' : 'Expired'), render: (r) => <Badge tone={r.in_warranty ? 'ok' : 'bad'}>{r.in_warranty ? 'In warranty' : 'Expired'}</Badge> },
          { key: 'supplier_name', label: 'Bought from' },
          { key: 'vendor', label: 'Vendor' },
          { key: 'status', label: 'Status', render: (r) => <Badge tone={statusTone(r.status)}>{r.status}</Badge> },
          { key: 'days_at_vendor', label: 'Days at vendor', type: 'num', render: (r) => (r.days_at_vendor === '' || r.days_at_vendor == null ? '' : <b className={r.days_at_vendor > 30 ? 'bad' : r.days_at_vendor > 14 ? 'warn' : ''}>{r.days_at_vendor}</b>) }
        ]} />
      </>}
      {newOpen && <NewClaim onClose={() => setNewOpen(false)} onDone={list.reload} />}
      {sel && <ClaimDetail claim={sel} onClose={() => setSel(null)} onDone={() => { list.reload(); setSel(null); }} />}
    </>
  );
}

function NewClaim({ onClose, onDone }) {
  const [q, setQ] = useState('');
  const [res, setRes] = useState(null);
  const [pick, setPick] = useState(null);
  const [issue, setIssue] = useState('');
  const [phone, setPhone] = useState('');
  const [finding, lookup] = useAction();
  const [saving, run] = useAction();
  const search = async (e) => {
    e.preventDefault();
    if (finding || saving || !q.trim()) return;
    setPick(null);
    setRes(null);
    try { setRes(await lookup(() => api('warranty.lookup', { q }))); } catch { /* useAction shows the error. */ }
  };
  const save = async () => {
    const c = await run(() => api('claim.create', { sale_id: pick.sale_id, sale_item_id: pick.sale_item_id, serial: pick.serial, issue, phone }), 'Warranty claim created');
    printClaimSlip(c);
    onDone(); onClose();
  };
  return (
    <Modal open onClose={onClose} size="lg" title="Receive warranty item"
      footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" busy={saving} disabled={!pick || finding} onClick={save}>Create claim & print slip</Btn></>}>
      <form className="row" onSubmit={search}>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Scan serial number or type invoice number" style={{ flex: 1 }} autoFocus />
        <Btn kind="primary" busy={finding} disabled={saving || !q.trim()} type="submit">Find</Btn>
      </form>
      {res && !res.length && <Empty icon="search" title="No sold item found">Check the serial or invoice number. Items that were never sold from this shop cannot be claimed.</Empty>}
      {res && res.length > 0 && (
        <div className="dt" style={{ marginTop: 12 }}><div className="dt-scroll"><table>
          <thead><tr><th /><th>Product</th><th>Serial</th><th>Invoice</th><th>Customer</th><th>Warranty</th><th>Claims</th></tr></thead>
          <tbody>{res.map((r, i) => (
            <tr key={i} className="click" onClick={() => { setPick(r); }}>
              <td><input type="radio" checked={pick === r} onChange={() => setPick(r)} aria-label="Select item" /></td>
              <td>{r.product_name}</td><td>{r.serial ? (r.imei2 ? <span className="imei-lines">IMEI 1: {r.serial}<br />IMEI 2: {r.imei2}</span> : r.serial) : '—'}</td><td>{r.invoice_no}<div className="muted">{fdate(r.sale_date)}</div></td><td>{r.customer_name}</td>
              <td>{r.expiry ? <Badge tone={r.in_warranty ? 'ok' : 'bad'}>{r.lifetime || isLifetimeDate(r.expiry) ? 'Lifetime warranty' : r.in_warranty ? `${r.days_left} days left` : `Expired ${fdate(r.expiry)}`}</Badge> : <Badge>No warranty</Badge>}</td>
              <td>{r.claims.map((c) => <div key={c.id}>{c.claim_no} <Badge tone={statusTone(c.status)}>{c.status}</Badge></div>)}</td>
            </tr>
          ))}</tbody>
        </table></div></div>
      )}
      {pick && (
        <div className="form" style={{ marginTop: 14 }}>
          {!pick.in_warranty && <div className="errbox wide">This item is out of warranty. You can still log it as a paid service job.</div>}
          <Field label="Problem reported" wide><textarea value={issue} onChange={(e) => setIssue(e.target.value)} placeholder="e.g. Not detected in BIOS, no display" /></Field>
          <Field label="Contact phone" hint="Leave blank to use the customer's saved number."><input value={phone} onChange={(e) => setPhone(e.target.value)} /></Field>
        </div>
      )}
    </Modal>
  );
}

function ClaimDetail({ claim, onClose, onDone }) {
  const [status, setStatus] = useState(claim.status);
  const [vendor, setVendor] = useState(claim.vendor || '');
  const suppliers = useStore((s) => s.suppliers);
  const [note, setNote] = useState('');
  const [busy, run] = useAction();
  const [newSerial, setNewSerial] = useState('');
  const [vendorSerial, setVendorSerial] = useState('');
  const rep = (() => { try { return typeof claim.replacement === 'string' ? JSON.parse(claim.replacement || 'null') : claim.replacement || null; } catch { return null; } })();
  const closed = claim.status === 'Delivered' || claim.status === 'Rejected';
  const replacing = status === 'Replaced' && claim.status !== 'Replaced';
  // A serial item is replaced by a unit from stock: pick which serial the customer gets.
  const inStock = useApi('serials.list', { product_id: claim.product_id, status: 'in_stock' }, [], { skip: !replacing || !claim.serial });
  const allowed = closed ? [claim.status] : claim.status === 'Replaced' ? ['Replaced', 'Delivered'] : STATUSES;
  const save = async () => { await run(() => api('claim.update', { id: claim.id, status, vendor, note, replacement_serial: newSerial }), `Claim marked ${status}`); onDone(); };
  const restock = async () => { await run(() => api('claim.restock', { id: claim.id, serial: vendorSerial }), 'Vendor unit put back in stock'); onDone(); };
  return (
    <Modal open onClose={onClose} size="md" title={`Claim ${claim.claim_no}`}
      footer={<><Btn onClick={() => printClaimSlip(claim)}>Print slip</Btn>
        <div className="seg"><button onClick={() => excelClaims([claim], `claim-${claim.claim_no}.xlsx`)}>Excel</button><button onClick={() => pdfClaims([claim], `claim-${claim.claim_no}.pdf`)}>PDF</button><button onClick={() => printClaims([claim])}>Print A4</button></div>
        <span className="spacer" /><Btn onClick={onClose}>Close</Btn><Btn kind="primary" busy={busy} onClick={save} disabled={(status === claim.status && !note && vendor === claim.vendor) || (replacing && claim.serial && !newSerial)}>Update claim</Btn></>}>
      <div className="kv">
        <div><span>Product</span><b>{claim.product_name}</b></div><div><span>{claim.imei2 ? 'IMEI 1 / IMEI 2' : 'Serial'}</span><b>{claim.serial ? imeiText(claim.serial, claim.imei2 ? { [claim.serial]: claim.imei2 } : null) : '—'}</b></div>
        <div><span>Invoice</span><b>{claim.invoice_no}</b></div><div><span>Customer</span><b>{claim.customer_name} {claim.phone}</b></div>
        <div><span>Warranty until</span><b>{isLifetimeDate(claim.expiry) ? 'Lifetime' : fdate(claim.expiry) || '—'}</b></div><div><span>Problem</span><b>{claim.issue}</b></div>
      </div>
      <h3 style={{ margin: '18px 0 10px' }}>Progress</h3>
      <ul className="timeline">
        {claim.log.map((l, i) => <li key={i} data-k="warranty"><div className="t-head"><b>{l.status}</b><span className="t-meta">{fdatetime(l.ts)} · {l.user}</span></div>{l.note && <div>{l.note}</div>}</li>)}
      </ul>
      <div className="form" style={{ marginTop: 6 }}>
        <Field label="New status"><select value={status} onChange={(e) => { setStatus(e.target.value); if (e.target.value === 'Sent to Vendor' && !vendor.trim() && claim.supplier_name) setVendor(claim.supplier_name); }} disabled={closed}>{allowed.map((s) => <option key={s}>{s}</option>)}</select></Field>
        {replacing && claim.serial && (
          <Field label="Replacement serial (from stock)" hint="This unit is sold to the customer on the same invoice; the faulty one is kept for the vendor.">
            <select value={newSerial} onChange={(e) => setNewSerial(e.target.value)}>
              <option value="">{inStock.loading ? 'Loading…' : (inStock.data || []).length ? 'Choose a serial' : 'No unit in stock'}</option>
              {(inStock.data || []).map((s) => <option key={s.serial} value={s.serial}>{s.imei2 ? `${s.serial} / ${s.imei2}` : s.serial}</option>)}
            </select>
          </Field>
        )}
        {replacing && !claim.serial && <p className="muted" style={{ gridColumn: '1 / -1', margin: 0 }}>One unit of {claim.product_name} leaves stock as the replacement.</p>}
        <Field label="Vendor / service centre" hint={claim.supplier_name ? `Bought from ${claim.supplier_name}${claim.supplier_from === 'serial' ? ' (this serial)' : ' (last purchase)'}` : 'Pick a supplier or type a service centre'}>
          <input value={vendor} onChange={(e) => setVendor(e.target.value)} placeholder="e.g. Smart Technologies" list="claim-vendors" />
          <datalist id="claim-vendors">{[...(suppliers || [])].sort(byName).map((x) => <option key={x.id} value={x.name} />)}</datalist>
        </Field>
        <Field label="Note" wide><input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Vendor reference" /></Field>
      </div>
      {rep && (rep.kind === 'serial' || rep.kind === 'unit') && (
        <div className="form" style={{ marginTop: 10 }}>
          {rep.restocked
            ? <p className="muted" style={{ gridColumn: '1 / -1', margin: 0 }}>Vendor unit is back in stock{rep.restock_serial ? ` (${rep.restock_serial})` : ''}.</p>
            : <>
              {rep.kind === 'serial' && <Field label="Serial of the unit the vendor sent" hint={`Use ${rep.faulty} if the vendor repaired and returned the same unit.`}><input value={vendorSerial} onChange={(e) => setVendorSerial(e.target.value)} /></Field>}
              <Field label="Vendor sent a working unit?"><Btn busy={busy} onClick={restock} disabled={rep.kind === 'serial' && !vendorSerial.trim()}>Put it back in stock</Btn></Field>
            </>}
        </div>
      )}
    </Modal>
  );
}

/** Supplier RMA: items now at each vendor, oldest first, with a list to print and hand over / chase. */
function AtVendor({ rows, onOpen }) {
  const at = rows.filter((r) => r.status === 'Sent to Vendor');
  if (!at.length) return null;
  const by = {};
  at.forEach((r) => { const k = r.vendor || 'Vendor not set'; (by[k] = by[k] || []).push(r); });
  const groups = Object.entries(by).map(([vendor, list]) => ({ vendor, list: list.sort((a, b) => (b.days_at_vendor || 0) - (a.days_at_vendor || 0)) }))
    .sort((a, b) => (b.list[0].days_at_vendor || 0) - (a.list[0].days_at_vendor || 0));
  return (
    <section className="rma-strip" aria-label="Items at vendors">
      <b className="rma-title">At vendors — {at.length} item{at.length === 1 ? '' : 's'}</b>
      <div className="rma-cards">
        {groups.map((g) => {
          const old = g.list[0].days_at_vendor || 0;
          return (
            <div key={g.vendor} className={`card rma-card ${old > 30 ? 'late' : old > 14 ? 'slow' : ''}`}>
              <div className="rma-head"><b>{g.vendor}</b><span className="muted">{g.list.length} item{g.list.length === 1 ? '' : 's'} · oldest {old} day{old === 1 ? '' : 's'}</span></div>
              <ul>{g.list.slice(0, 4).map((r) => <li key={r.id}><button type="button" className="linklike" onClick={() => onOpen(r)}>{r.claim_no}</button> {r.product_name}{r.serial ? ` · ${r.serial}` : ''} <em>{r.days_at_vendor || 0}d</em></li>)}</ul>
              {g.list.length > 4 && <small className="muted">+{g.list.length - 4} more</small>}
              <Btn size="sm" onClick={() => printRmaList(g.vendor, g.list)}>Print RMA list</Btn>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function printRmaList(vendor, list) {
  const s = useStore.getState().settings;
  const rows = list.map((r, i) => `<tr><td>${i + 1}</td><td>${esc(r.claim_no)}</td><td>${esc(r.product_name)}</td><td>${esc(r.serial || '—')}</td><td>${esc(r.issue || '')}</td><td>${esc(fdate(r.sent_date) || '')}</td><td class="r">${esc(String(r.days_at_vendor || 0))}</td></tr>`).join('');
  printHtml(`<style>@page{size:A4;margin:14mm}body{font:12px/1.45 system-ui,'Hind Siliguri',sans-serif;color:#000}h1{font-size:18px;margin:0}h2{font-size:15px;margin:14px 0 6px}
    table{width:100%;border-collapse:collapse}th,td{border:1px solid #999;padding:5px 6px;text-align:left;vertical-align:top}th{background:#eee}.r{text-align:right}.sign{display:flex;justify-content:space-between;margin-top:46px}</style>
  <h1>${esc(s.shop_name || 'Karvio')}</h1><div>${shopContacts(s)}</div>
  <h2>RMA list — ${esc(vendor)}</h2><div>Printed ${esc(fdate(new Date().toISOString().slice(0, 10)))} · ${list.length} item${list.length === 1 ? '' : 's'}</div><br>
  <table><thead><tr><th>#</th><th>Claim</th><th>Product</th><th>Serial</th><th>Problem</th><th>Sent</th><th class="r">Days</th></tr></thead><tbody>${rows}</tbody></table>
  <div class="sign"><div>Handed over by ____________</div><div>Received by (vendor) ____________</div></div>`);
}

function printClaimSlip(c) {
  const s = useStore.getState().settings;
  printHtml(`<style>@page{size:80mm auto;margin:0}body{margin:0;width:72mm;padding:3mm 4mm;font:11px/1.4 'Courier New',monospace}.c{text-align:center}hr{border:0;border-top:1px dashed #000}</style>
  <div class="c"><b style="font-size:15px">${esc(s.shop_name)}</b><div>${shopContacts(s, '<br>')}</div></div><hr>
  <div class="c"><b>WARRANTY RECEIVING SLIP</b></div>
  <div>Claim: <b>${esc(c.claim_no)}</b></div><div>Date: ${esc(fdate(c.date))}</div><div>Customer: ${esc(c.customer_name)} ${esc(c.phone || '')}</div>
  <div>Invoice: ${esc(c.invoice_no)}</div><div>Item: ${esc(c.product_name)}</div><div>${c.imei2 ? 'IMEI' : 'Serial'}: ${esc(c.serial ? imeiText(c.serial, c.imei2 ? { [c.serial]: c.imei2 } : null) : '—')}</div>
  <div>Problem: ${esc(c.issue || '')}</div><div>Warranty till: ${esc(isLifetimeDate(c.expiry) ? 'Lifetime' : fdate(c.expiry) || 'N/A')} ${c.in_warranty ? '' : '(EXPIRED)'}</div><hr>
  <div class="sm">Please bring this slip when collecting your item. Delivery time depends on the vendor.</div><br><br><div>Customer signature ____________</div>`);
}

/** Items whose warranty ends soon, with "Send SMS to ticked" (one SMS per customer). */
function EndingSoon() {
  const [days, setDays] = useState(30);
  const q = useApi('warranty.ending', { days }, [days]);
  const [ticked, setTicked] = useState([]);
  const [busy, run] = useAction();
  const d = q.data, rows = d?.rows || [];
  const canTick = (r) => !!r.phone;
  const send = async () => {
    const r = await run(() => api('warranty.remind', { ids: ticked }));
    if (!r) return;
    useStore.getState().toast(`SMS sent to ${r.sent} customer${r.sent === 1 ? '' : 's'}${r.failed ? `, ${r.failed} failed` : ''} — see Settings → SMS log`, r.failed ? 'err' : 'ok');
    setTicked([]); q.reload();
  };
  const all = rows.filter(canTick).map((r) => r.id), allOn = all.length > 0 && all.every((id) => ticked.includes(id));
  return (
    <>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
        <span className="muted" style={{ fontSize: 13 }}>{d ? (d.auto ? `Automatic SMS is on: ${d.sms_days} days before the end, once per item.` : 'Automatic SMS is off — turn it on in Settings → SMS settings → Warranty ending soon.') : ''}</span>
        <span className="spacer" />
        <select data-keep-order value={days} style={{ width: "auto", minWidth: 150 }} onChange={(e) => { setDays(Number(e.target.value)); setTicked([]); }} aria-label="Ending within">{[7, 15, 30, 60, 90].map((n) => <option key={n} value={n}>Next {n} days</option>)}</select>
        <Btn kind="primary" busy={busy} disabled={!ticked.length || (d && !d.gateway)} title={d && !d.gateway ? 'Turn on the SMS gateway first' : ''} onClick={send}>Send SMS to ticked ({ticked.length})</Btn>
      </div>
      <ErrorBox error={q.error} onRetry={q.reload} />
      {!q.loading && !rows.length ? <Empty title={`No warranty ends in the next ${days} days`} icon="inbox" /> : (
        <div className="card" style={{ padding: 0, overflow: 'auto' }}>
          <table className="hr-list">
            <thead><tr><th><input type="checkbox" aria-label="Tick all with a phone number" checked={allOn} onChange={(e) => setTicked(e.target.checked ? all : [])} /></th><th>Customer</th><th>Product</th><th>Serial</th><th>Invoice</th><th className="r">Ends</th><th className="r">Days left</th><th>SMS</th></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.id}>
                <td><input type="checkbox" disabled={!canTick(r)} checked={ticked.includes(r.id)} aria-label={`Tick ${r.product} of ${r.customer_name}`} onChange={(e) => setTicked(e.target.checked ? [...ticked, r.id] : ticked.filter((x) => x !== r.id))} /></td>
                <td>{r.customer_name}<small className="muted">{r.phone || 'no phone'}</small></td>
                <td>{r.product}</td><td className="muted">{r.serials || '—'}</td><td>{r.invoice_no}</td>
                <td className="r">{fdate(r.expiry)}</td>
                <td className="r"><Badge tone={r.days_left <= 15 ? 'bad' : 'warn'}>{r.days_left} day{r.days_left === 1 ? '' : 's'}</Badge></td>
                <td>{r.sent_on ? <Badge tone="ok">Sent {fdate(r.sent_on)}</Badge> : r.phone ? <span className="muted">Not sent</span> : <span className="muted">No number</span>}</td>
              </tr>))}</tbody>
          </table>
        </div>
      )}
    </>
  );
}
