// Buy back: the shop buys a used phone / serial item from a customer. A unit sold by this shop shows who bought it,
// when and for how much (the cut % works on that price); an outside unit needs the product, IMEI / serial and the
// price. The unit goes into "<product> (Used)" at the price paid. The customer gets the money in cash, their due is
// taken first, it stays as their advance, or it pays an exchange at the POS.
import { useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../lib/api';
import { money, fdate, round2, isLifetimeDate, today } from '../lib/format';
import { useApi, useAction, PageHead, Tabs, Btn, Field, ErrorBox, Loading, Badge, Empty, Info } from '../components/ui';
import { CustomerPicker, ProductSearch, ReverseDialog } from '../components/widgets';
import { useStore } from '../lib/store';
import { esc, printHtml, shopContacts } from '../lib/export';
import { imeiProblem, isImei } from '../lib/imei';
import { POS_BUYBACK_KEY } from '../lib/buyback';

const MODE = { cash: 'Cash / account', due: 'Due taken first, rest paid', credit: 'Kept as advance', exchange: 'Exchange at the POS' };
const tk = (v) => money(v);

export default function BuyBack() {
  const [tab, setTab] = useState('new');
  const [saved, setSaved] = useState(0);
  return (
    <section className="page bb-page">
      <PageHead title="Buy back" sub={<>Buy a used phone back from a customer.<Info>It goes into stock as “(Used)” at the price you pay. The old sale stays as it was.</Info></>} />
      <Tabs value={tab} onChange={setTab} tabs={[['new', 'New buy back'], ['list', 'Buy back list']]} />
      {tab === 'new' ? <><BuyBackSteps /><NewBuyBack onSaved={() => setSaved((n) => n + 1)} /><TodayBuyBacks key={saved} onAll={() => setTab('list')} /></> : <BuyBackList />}
    </section>
  );
}

function NewBuyBack({ onSaved }) {
  const navigate = useNavigate();
  const accounts = useStore((s) => s.accounts).filter((a) => a.active !== false);
  const customers = useStore((s) => s.customers);
  const products = useStore((s) => s.products);
  const refresh = useStore((s) => s.refresh);
  const [code, setCode] = useState('');
  const [found, setFound] = useState(null);
  const [looking, setLooking] = useState(false);
  const [err, setErr] = useState('');
  const blank = { pct: '', pay: '', retail: '', product_id: '', imei2: '', note: '', customer_id: '', newSeller: false, name: '', phone: '', address: '', nid: '', mode: 'cash', account_id: '', print: true };
  const [f, setF] = useState(blank);
  const [busy, run] = useAction();
  const codeRef = useRef();
  const set = (patch) => setF((x) => ({ ...x, ...patch }));
  const cashAcc = accounts.find((a) => a.type === 'cash') || accounts[0];

  const find = async () => {
    const c = code.trim(); if (!c) return;
    setLooking(true); setErr('');
    try {
      const r = await api('buyback.find', { code: c });
      setFound(r);
      setF({ ...blank, account_id: cashAcc?.id || '', customer_id: r.customer?.id || '', retail: r.state === 'sold' && r.retail ? String(r.retail) : '' });
    } catch (e) { setErr(e.message); setFound(null); } finally { setLooking(false); }
  };
  const reset = () => { setCode(''); setFound(null); setF(blank); setTimeout(() => codeRef.current?.focus(), 0); };

  const sold = found?.state === 'sold', outside = found?.state === 'outside';
  const product = outside ? products.find((p) => p.id === f.product_id) : null;
  const phone = sold ? !!found.product?.imei : isImei(product);
  const base = sold ? Number(found.price) || 0 : 0;
  const pay = round2(Number(f.pay) || 0);
  const cut = sold && base > 0 ? round2(base - pay) : 0;
  const seller = f.newSeller ? null : customers.find((c) => c.id === f.customer_id);
  const balance = seller ? Number(seller.balance) || 0 : 0;
  const offDue = f.mode === 'due' || f.mode === 'credit' || f.mode === 'exchange' ? Math.min(Math.max(balance, 0), pay) : 0;
  const cashNow = f.mode === 'cash' ? pay : f.mode === 'due' ? round2(Math.max(pay - Math.max(balance, 0), 0)) : 0;
  const advance = round2(pay - cashNow - offDue);
  const imei1Bad = outside && phone ? imeiProblem(found.serial) : '';
  const imei2Bad = outside && phone && f.imei2 ? imeiProblem(f.imei2) || (f.imei2.trim() === found.serial ? 'IMEI 2 cannot be the same as IMEI 1' : '') : '';
  const usedName = sold ? found.used_name : product ? (/\(used\)\s*$/i.test(product.name) ? product.name : `${product.name} (Used)`) : '';

  // The % gives a whole-taka amount; type the amount to set it exactly.
  const onPct = (v) => { const pct = Number(v); set({ pct: v, pay: v === '' || !base ? f.pay : String(Math.round(base * (1 - Math.min(Math.max(pct, 0), 100) / 100))) }); };
  const onPay = (v) => { const n = Number(v); set({ pay: v, pct: base > 0 && v !== '' ? String(round2(((base - n) / base) * 100)) : '' }); };

  const missing = !found || found.state === 'in_stock' || found.state === 'busy' ? 'Scan the IMEI / serial first'
    : outside && !product ? 'Select the product' : outside && product && !(product.has_warranty && product.warranty_type === 'serial') ? `${product.name} has no serial / IMEI tracking`
    : imei1Bad ? `IMEI 1: ${imei1Bad}` : imei2Bad ? `IMEI 2: ${imei2Bad}`
    : !(pay > 0) ? 'Enter the amount you pay the customer' : !(Number(f.retail) > 0) ? 'Enter the retail price of the used item'
    : f.newSeller ? (!f.name.trim() ? "Enter the seller's name" : f.phone.replace(/\D/g, '').length < 10 ? "Enter the seller's mobile number" : '')
    : !f.customer_id ? 'Choose the seller (customer)' : (f.mode === 'cash' || (f.mode === 'due' && cashNow > 0)) && !f.account_id ? 'Choose the account' : '';

  const save = async () => {
    if (missing) return useStore.getState().toast(missing, 'err');
    const payload = { serial: found.serial, price: pay, retail: Number(f.retail), mode: f.mode, account_id: f.account_id, note: f.note, address: f.address, nid: f.nid,
      ...(outside ? { product_id: f.product_id, imei2: phone ? f.imei2.trim() : '' } : {}),
      ...(f.newSeller ? { name: f.name.trim(), phone: f.phone.trim() } : { customer_id: f.customer_id }) };
    const r = await run(() => api('buyback.create', payload), null);
    if (!r || r.pending_approval) return;
    const b = r.buyback;
    useStore.getState().toast(`Buy back ${b.no} saved — ${b.used_name} is in stock`, 'ok');
    onSaved?.();
    await refresh('products', 'customers', 'accounts');
    if (f.print) printBuybackSlip(b);
    if (f.mode === 'exchange') {
      try { sessionStorage.setItem(POS_BUYBACK_KEY, JSON.stringify({ customer_id: b.customer_id, no: b.no, amount: b.credit, label: `${b.used_name} · ${b.serial}`, customer_name: b.customer_name })); } catch { /* private mode */ }
      navigate('/pos');
      return;
    }
    reset();
  };

  const opts = [['cash', 'Pay cash / account', 'Cash, bKash, bank — from Cash & Bank'],
    ...(balance > 0 ? [['due', 'Take the due first, pay the rest', `${tk(Math.min(balance, pay || balance))} off the due${pay > balance ? ` · ${tk(round2(pay - balance))} paid` : ''}`]] : []),
    ['credit', 'Keep as credit (advance)', 'Nothing paid now; used on a later sale'],
    ['exchange', 'Exchange for another item', `Opens the POS with ${pay > 0 ? tk(pay) : 'this amount'} already taken off`]];

  return (
    <div className="split bb-split">
      <div className="grid">
        <form className="psearch bb-scan" onSubmit={(e) => { e.preventDefault(); find(); }}>
          <input ref={codeRef} value={code} onChange={(e) => setCode(e.target.value.trim())} placeholder="Scan or type the IMEI / serial number, then Enter" aria-label="IMEI or serial number" autoFocus inputMode="text" />
          <Btn kind="primary" busy={looking} type="submit">Find</Btn>
        </form>
        {err && <ErrorBox error={err} />}
        {found?.state === 'in_stock' && <div className="bb-card bb-warn"><b>{found.serial} is in stock now</b><div className="muted">{found.product.name} — only an item that a customer has can be bought back.</div></div>}
        {found?.state === 'busy' && <div className="bb-card bb-warn"><b>{found.serial} is {String(found.status).replace('_', ' ')}</b><div className="muted">{found.product.name} — finish that first.</div></div>}
        {sold && (
          <div className="bb-card bb-found">
            <div className="bb-title"><b>{found.product.name}</b><Badge tone="green">Sold by this shop</Badge></div>
            <div className="bb-kv">
              <div><span>{found.imei2 ? 'IMEI 1' : 'Serial'}</span><b className="mono">{found.serial}</b></div>
              {found.imei2 ? <div><span>IMEI 2</span><b className="mono">{found.imei2}</b></div> : <div />}
              <div><span>Last sold</span><b>{found.sale ? `${found.sale.invoice_no} · ${fdate(found.sale.date)}` : '—'}</b></div>
              <div><span>Sold to</span><b>{found.sale?.customer_name || 'Cash sale'}</b></div>
              <div><span>Sold for (invoice price)</span><b>{tk(found.price)}</b></div>
              <div><span>Warranty</span><b>{found.lifetime || isLifetimeDate(found.warranty_expiry) ? 'Lifetime' : found.warranty_expiry ? `till ${fdate(found.warranty_expiry)}` : '—'}</b></div>
            </div>
          </div>
        )}
        {outside && (
          <div className="bb-card bb-warn"><b>Not sold by this shop</b><div className="muted">No sale found for {found.serial}. Fill in the item below to buy it as a used item.</div></div>
        )}
        {(sold || outside) && (
          <div className="card form">
            {sold ? (
              <div className="bb-g3 wide">
                <Field label={`Cut (% of ${tk(base)})`}><input inputMode="decimal" value={f.pct} onChange={(e) => onPct(e.target.value)} placeholder="e.g. 20" aria-label="Cut percent" /></Field>
                <Field label="Cut amount"><input value={pay > 0 ? String(cut) : ''} readOnly tabIndex={-1} aria-label="Cut amount" /></Field>
                <Field label="Pay the customer *" hint="Fills from the %; type another amount if you like."><input inputMode="decimal" value={f.pay} onChange={(e) => onPay(e.target.value)} aria-label="Pay the customer" className="bb-strong" /></Field>
              </div>
            ) : (
              <>
                <Field label="Product *" hint={product ? `Goes into stock as "${usedName}".` : 'The new product; its "(Used)" product is made the first time.'}>
                  {product ? <div className="bb-picked"><b>{product.name}</b><button type="button" className="link" onClick={() => set({ product_id: '' })}>Change</button></div>
                    : <ProductSearch noServices onPick={(p) => set({ product_id: p.id })} placeholder="Search the phone / item" />}
                </Field>
                <Field label="Buy price (what you pay) *"><input inputMode="decimal" value={f.pay} onChange={(e) => set({ pay: e.target.value })} aria-label="Buy price" className="bb-strong" /></Field>
                <Field label={phone ? 'IMEI 1' : 'Serial number'} error={imei1Bad || undefined}><input value={found.serial} readOnly className="mono" aria-label="IMEI 1" /></Field>
                {phone ? <Field label="IMEI 2 (empty for single SIM)" error={imei2Bad || undefined}><input value={f.imei2} onChange={(e) => set({ imei2: e.target.value.replace(/\s+/g, '') })} inputMode="numeric" className="mono" aria-label="IMEI 2" /></Field> : <div />}
              </>
            )}
            <Field label="Goes into stock as" hint={pay > 0 ? `Made automatically the first time. Cost of this unit = ${tk(pay)}.` : 'Made automatically the first time.'}><input value={usedName} readOnly tabIndex={-1} aria-label="Used product" /></Field>
            <Field label="Retail price (Used) *" hint="Change it later in Price Manager."><input inputMode="decimal" value={f.retail} onChange={(e) => set({ retail: e.target.value })} aria-label="Retail price (Used)" /></Field>
            <Field label="Note" wide><input value={f.note} onChange={(e) => set({ note: e.target.value })} placeholder="Condition, box, charger… (optional)" maxLength={300} /></Field>
          </div>
        )}
      </div>
      <div className="card bb-side">
        <div className="bb-lab-row">
          <div className="bb-lab">{f.newSeller ? 'New seller' : 'Seller (customer)'}</div>
          {f.newSeller && (
            <button type="button" className="bb-back-btn" onClick={() => set({ newSeller: false, name: '', phone: '' })}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6" /></svg>
              Choose an existing customer
            </button>
          )}
        </div>
        {!f.newSeller ? (
          <CustomerPicker value={f.customer_id} onChange={(id) => set({ customer_id: id })} onAddNew={(q = '') => { const t = String(q || '').trim(), num = /^[+\d\s-]{6,}$/.test(t); set({ newSeller: true, customer_id: '', name: num ? '' : t, phone: num ? t : '' }); }} />
        ) : (
          <div className="bb-g2">
            <Field label="Name *"><input value={f.name} onChange={(e) => set({ name: e.target.value })} aria-label="Seller name" /></Field>
            <Field label="Mobile *"><input value={f.phone} onChange={(e) => set({ phone: e.target.value })} inputMode="tel" placeholder="01XXXXXXXXX" aria-label="Seller mobile" /></Field>
          </div>
        )}
        <div className="bb-g2">
          <Field label="Address"><input value={f.address} onChange={(e) => set({ address: e.target.value })} placeholder={seller?.addresses ? 'On the customer card' : 'Optional'} aria-label="Seller address" /></Field>
          <Field label="NID number"><input value={f.nid} onChange={(e) => set({ nid: e.target.value })} placeholder="Optional" aria-label="Seller NID" /></Field>
        </div>
        <div className="bb-tot"><span>Buy price (what the shop pays)</span><b>{pay > 0 ? tk(pay) : '—'}</b><span>Customer's due before this</span><b>{balance > 0 ? tk(balance) : balance < 0 ? `Advance ${tk(-balance)}` : '—'}</b></div>
        <div className="bb-lab">How the customer gets the money</div>
        {opts.map(([v, t, s]) => (
          <label key={v} className={`bb-opt ${f.mode === v ? 'on' : ''}`}>
            <input type="radio" name="bb-mode" checked={f.mode === v} onChange={() => set({ mode: v })} />
            <span><b>{t}</b><small>{s}</small></span>
          </label>
        ))}
        {(f.mode === 'cash' || (f.mode === 'due' && cashNow > 0)) && (
          <Field label="Paid from"><select value={f.account_id} onChange={(e) => set({ account_id: e.target.value })} aria-label="Paid from account">{accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></Field>
        )}
        <div className="bb-tot"><span>Paid now</span><b>{cashNow > 0 ? tk(cashNow) : '—'}</b><span>Taken off the due</span><b>{offDue > 0 ? tk(offDue) : '—'}</b>{advance > 0 && <><span>{f.mode === 'exchange' ? 'For the exchange' : 'Kept as advance'}</span><b>{tk(advance)}</b></>}</div>
        <label className="check bb-small"><input type="checkbox" checked={f.print} onChange={(e) => set({ print: e.target.checked })} /> Print the Buy back slip (customer signs it)</label>
        {missing && found && <p className="bb-miss">{missing}</p>}
        <Btn kind="primary" size="lg" style={{ width: '100%', marginTop: 10 }} busy={busy} disabled={!!missing} onClick={save}>{f.mode === 'exchange' ? 'Save and open the POS' : 'Save buy back'}</Btn>
      </div>
    </div>
  );
}

/** How a buy back works, in three steps. */
function BuyBackSteps() {
  return (
    <ol className="bb-steps" aria-label="How buy back works">
      <li><b>1</b><span><strong>Find the phone</strong><small>Scan or type the IMEI / serial.</small></span></li>
      <li><b>2</b><span><strong>Set the price</strong><small>Cut % from the sold price, or type the amount.</small></span></li>
      <li><b>3</b><span><strong>Pay the customer</strong><small>Cash, take off their due, keep as advance, or exchange.</small></span></li>
    </ol>
  );
}

/** Buy backs made today, under the form. */
function TodayBuyBacks({ onAll }) {
  const { data } = useApi('buyback.list', {}, []);
  const day = today();
  const rows = (data || []).filter((o) => String(o.date || '').slice(0, 10) === day && o.status === 'active');
  const sum = rows.reduce((a, o) => a + (Number(o.price) || 0), 0);
  return (
    <div className="card bb-today">
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: rows.length ? 8 : 0 }}>
        <h2 style={{ margin: 0, fontSize: 15 }}>Today's buy backs</h2>
        <span className="muted">{rows.length ? <>{rows.length} · <b>{tk(sum)}</b> paid</> : 'None yet today'}</span>
      </div>
      {rows.slice(0, 5).map((o) => (
        <div key={o.id} className="bb-today-row"><span><b>{o.used_name}</b><small className="muted"> · {o.customer_name}</small></span><b>{tk(o.price)}</b></div>
      ))}
      {rows.length > 0 && <button type="button" className="link" onClick={onAll}>See the full list</button>}
    </div>
  );
}

function BuyBackList() {
  const [q, setQ] = useState('');
  const { data, loading, error, reload } = useApi('buyback.list', {}, []);
  const [cancel, setCancel] = useState(null);
  const can = useStore((s) => s.can);
  const list = useMemo(() => {
    const w = q.trim().toLowerCase();
    return (data || []).filter((o) => !w || [o.no, o.serial, o.imei2, o.customer_name, o.phone, o.nid, o.used_name, o.invoice_no].join(' ').toLowerCase().includes(w));
  }, [data, q]);
  if (loading && !data) return <Loading />;
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  return (
    <div className="card">
      <div className="row" style={{ marginBottom: 10 }}><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search number, IMEI, customer, mobile or NID" aria-label="Search buy backs" style={{ flex: 1 }} /></div>
      {!list.length ? <Empty title="No buy backs yet" compact /> : (
        <div className="dt-wrap"><table className="dt"><thead><tr><th>No</th><th>Date</th><th>Item</th><th>IMEI / serial</th><th>From</th><th className="r">Paid</th><th className="r">Cut</th><th>How</th><th>Status</th><th /></tr></thead>
          <tbody>{list.map((o) => (
            <tr key={o.id}>
              <td style={{ whiteSpace: 'nowrap' }}><b>{o.no}</b></td><td>{fdate(o.date)}</td><td>{o.used_name}{o.shop_sold ? <div className="muted bb-small">{o.invoice_no} · sold for {tk(o.sold_price)}</div> : <div className="muted bb-small">Outside item</div>}</td>
              <td className="mono bb-small">{o.serial}{o.imei2 ? <><br />{o.imei2}</> : null}</td>
              <td>{o.customer_name}<div className="muted bb-small">{o.phone}{o.nid ? ` · NID ${o.nid}` : ''}</div></td>
              <td className="r" style={{ whiteSpace: 'nowrap' }}><b>{tk(o.price)}</b></td><td className="r">{o.cut_pct !== null && o.cut_pct !== undefined ? <>{o.cut_pct}%<div className="muted bb-small">{tk(o.cut)}</div></> : '—'}</td>
              <td className="bb-small">{MODE[o.mode] || o.mode}</td>
              <td>{o.status === 'active' ? <Badge tone="green">Active</Badge> : <Badge tone="red">Cancelled</Badge>}</td>
              <td className="r" style={{ whiteSpace: 'nowrap' }}><Btn size="sm" onClick={() => printBuybackSlip(o)}>Print slip</Btn>{o.status === 'active' && can('cancel') && <> <Btn size="sm" kind="danger" onClick={() => setCancel(o)}>Cancel</Btn></>}</td>
            </tr>))}</tbody></table></div>
      )}
      <ReverseDialog open={!!cancel} onClose={() => setCancel(null)} action="buyback.cancel" id={cancel?.id} label={cancel ? `buy back ${cancel.no}` : ''} onDone={reload}
        description="The item leaves stock again (it must still be in stock), the money paid and the customer's credit are voided, and a unit sold by this shop belongs to its old invoice again." />
    </div>
  );
}

/** 80 mm slip: the item, IMEI, price, the cut, how the money was paid, and the customer's signature. */
export function printBuybackSlip(b) {
  const s = useStore.getState().settings;
  const row = (k, v) => (v === '' || v === null || v === undefined ? '' : `<div class="kv"><span>${esc(k)}</span><b>${esc(String(v))}</b></div>`);
  printHtml(`<style>@page{size:80mm auto;margin:0}body{margin:0;width:72mm;padding:3mm 4mm;font:11px/1.45 'Courier New',monospace;color:#000}.c{text-align:center}hr{border:0;border-top:1px dashed #000}.kv{display:flex;justify-content:space-between;gap:6px}.kv b{text-align:right}</style>
  <div class="c"><b style="font-size:15px">${esc(s.shop_name || 'Karvio')}</b><div>${shopContacts(s, '<br>')}</div></div><hr>
  <div class="c"><b>BUY BACK SLIP</b>${b.status === 'cancelled' ? '<div><b>** CANCELLED **</b></div>' : ''}</div>
  ${row('No', b.no)}${row('Date', fdate(b.date))}<hr>
  ${row('Item', b.used_name)}${row(b.imei2 ? 'IMEI 1' : 'Serial', b.serial)}${row('IMEI 2', b.imei2)}
  ${b.shop_sold ? row('Bought on', `${b.invoice_no} (${tk(b.sold_price)})`) : row('Source', 'Outside item')}
  ${b.shop_sold && b.cut_pct !== null ? row('Cut', `${b.cut_pct}% · ${tk(b.cut)}`) : ''}<hr>
  ${row('Seller', b.customer_name)}${row('Mobile', b.phone)}${row('Address', b.address)}${row('NID', b.nid)}<hr>
  ${row('Price paid by shop', tk(b.price))}${row('Paid now', b.cash > 0 ? `${tk(b.cash)}${b.account ? ` (${b.account})` : ''}` : '')}${row('Taken off the due', b.off_due > 0 ? tk(b.off_due) : '')}${row(b.mode === 'exchange' ? 'For the exchange' : 'Kept as advance', b.credit > 0 ? tk(b.credit) : '')}
  ${b.note ? `<div>Note: ${esc(b.note)}</div>` : ''}<hr>
  <div>I sell this item to the shop of my own will; it is my own property.</div><br><br>
  <div>Seller signature ____________</div><br><div>For the shop ____________</div>`);
}
