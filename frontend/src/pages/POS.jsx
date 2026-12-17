import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import QuickPicks, { rememberRecent } from '../components/QuickPicks';
import ProductHover, { clearPriceCards } from '../components/ProductPriceCard';
import InvoiceSearch from '../components/InvoiceSearch';
import PosProductTree, { ProductTreeIcon } from '../components/PosProductTree';
import { useStore, shopDay } from '../lib/store';
import { vatSettings } from '../lib/vat';
import { isImei } from '../lib/imei';
import { POS_BUYBACK_KEY } from '../lib/buyback';
import { api } from '../lib/api';
import { money, qty as fqty, round2, isDecimalUnit, fdate, fdatetime, isLifetime, isLifetimeDate, parseWarrantyDays } from '../lib/format';
import { printReceipt, printInvoice, printPreviousDueReceipt } from '../lib/receipt';
import { Btn, Modal, Field, Tabs, useAction, useHotkeys, useConfirm, noWheel, useApi, Badge } from '../components/ui';
import { Link } from 'react-router-dom';
import { OpenShift } from './Shifts';
import { ProductSearch, PaymentSplit, defaultPay, cleanPays, QuickCustomer, CustomerPicker, SerialChooser } from '../components/widgets';
import { loadPosDraft, savePosDraft, loadHolds, watchHolds, updateHolds, posDraftKey } from '../lib/posDraft';
import { onShopDraftsCleared } from '../lib/shopStorage';
import DateInput from '../components/DateInput';
import WhatsAppBtn from '../components/WhatsAppBtn';

// Next payment date picker works in the shop's date (server time zone), not this computer's clock.
const inDays = (n) => shopDay(n);
const SaleDetail = lazy(() => import('./Sales').then(({ SaleDetail }) => ({ default: SaleDetail })));

export default function POS() {
  const { products, categories, brands, customers, warrantyPeriods, settings, refresh, toast } = useStore();
  const [draft] = useState(loadPosDraft);
  const shiftQ = useApi('shift.mine', {}, []);
  const [openingShift, setOpeningShift] = useState(false);
  const [narrow, setNarrow] = useState(() => typeof window !== 'undefined' && window.matchMedia('(max-width: 640px)').matches);
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 640px)');
    const on = () => setNarrow(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  const [cart, setCart] = useState(draft?.cart || []);
  const [customerId, setCustomerId] = useState(draft?.customerId || '');
  const [discount, setDiscount] = useState(draft?.discount || '');
  const [paysRaw, setPaysRaw] = useState(() => draft?.paysRaw ?? defaultPay());
  // Walk-in (cash) sale: payment follows the bill total. Customer sale: starts at 0 so anything not collected becomes due.
  const [payTouched, setPayTouched] = useState(draft?.payTouched ?? !!draft?.customerId);
  const setPays = (v) => { setPayTouched(true); setPaysRaw(v); };
  const [useCredit, setUseCredit] = useState(draft?.useCredit ?? false);
  // Editing a saved invoice in the POS: { id, invoice_no, date, user_name, customer_id, credit_used, qty: {product: qty}, serials: {product: [..]} }.
  // Complete then saves the changes to that invoice (same number); Clear cart stops editing.
  const [editing, setEditing] = useState(draft?.editing || null);
  const [invoicePreview, setInvoicePreview] = useState(null);
  const [editSave, setEditSave] = useState(null); // { print } while asking for the admin password
  const [payPrevious, setPayPrevious] = useState(draft?.payPrevious ?? false);
  const [previousPays, setPreviousPays] = useState(() => draft?.previousPays ?? defaultPay(''));
  const canPayPrevious = useStore((st) => st.can('customers') && st.apiCapabilities?.saleDuePayment === true);
  const [treeOpen, setTreeOpen] = useState(false);
  const [tier, setTier] = useState(draft?.tier || 'retail');
  const [note, setNote] = useState(draft?.note || '');
  const [smsOverride, setSmsOverride] = useState(draft?.smsOverride ?? null);
  const sendSms = smsOverride ?? (settings.pos_sms_default === "true");
  const [vatInv, setVatInv] = useState(draft?.vatInv ?? false); // VAT mode "choose": print this invoice as a VAT invoice
  const [serialFor, setSerialFor] = useState(null);
  const [quick, setQuick] = useState(null);
  const [done, setDone] = useState(null);
  // Exchange from Buy back: { no, label, amount, customer_name } — the customer's advance from that buy back pays this sale.
  const [bbNote, setBbNote] = useState(draft?.bbNote ?? null);
  // Cost peek: Show / Hide under "Cost" for each item. Screen only — never sent with the sale or printed.
  const canCost = useStore((st) => st.can('pos.cost'));
  const [costShown, setCostShown] = useState({});
  const [nextPay, setNextPay] = useState(draft?.nextPay || ''); // promised date for the due on this sale
  const [hist, setHist] = useState({}); // product_id -> { last_sales, last_purchase, avg_cost } (POS price history)
  const [supW, setSupW] = useState({}); // "product_id|serials" -> supplier warranty of what is being sold
  const [oos, setOos] = useState(null); // out-of-stock product being looked at
  const [holds, setHolds] = useState(loadHolds); // sales put aside on this computer
  const [showHolds, setShowHolds] = useState(false);
  const holdsBusy = useRef(false);
  const [busy, run] = useAction();
  const checkingOut = useRef(false);
  const searchRef = useRef();
  const discRef = useRef();

  const cartKey = useRef(posDraftKey()); // this tab and branch's cart
  useEffect(() => { try { savePosDraft({ cart, customerId, discount, editing, smsOverride, paysRaw, payTouched, useCredit, payPrevious, previousPays, tier, note, vatInv, bbNote, nextPay }, cartKey.current); } catch {} }, [cart, customerId, discount, editing, smsOverride, paysRaw, payTouched, useCredit, payPrevious, previousPays, tier, note, vatInv, bbNote, nextPay]);
  useEffect(() => { setHolds(loadHolds(cartKey.current)); return watchHolds(cartKey.current, setHolds); }, []);

  const pmap = useMemo(() => Object.fromEntries(products.map((p) => [p.id, p])), [products]);
  const customer = customers.find((c) => c.id === customerId);
  const isSerial = (p) => !p.service && p.has_warranty && p.warranty_type === 'serial';
  // Supplier warranty of each cart line: which stock is being sold (the chosen serials, or the oldest stock).
  const swKey = (l) => `${l.product_id}|${(l.serials || []).join(',')}`;
  const swWanted = cart.map(swKey).filter((k, i, a) => a.indexOf(k) === i && !(k in supW)).join(';');
  useEffect(() => {
    if (!swWanted) return undefined;
    const keys = swWanted.split(';'), items = keys.map((k) => { const [product_id, s] = k.split('|'); return { product_id, serials: s ? s.split(',') : [] }; });
    let live = true; // a short wait, so picking several serials quickly asks once
    const t = setTimeout(() => api('pos.supplier_warranty', { items })
      .then((r) => { if (live) setSupW((m) => ({ ...m, ...Object.fromEntries(keys.map((k, i) => [k, r[i] || {}])) })); })
      .catch(() => { if (live) setSupW((m) => ({ ...m, ...Object.fromEntries(keys.map((k) => [k, {}])) })); }), 250);
    return () => { live = false; clearTimeout(t); };
  }, [swWanted]);
  // Wholesale uses the product's wholesale price; none set → empty ("Price Not Set") so it cannot be sold at 0 by mistake.
  const tierPrice = (p, t) => (t === 'wholesale' ? (Number(p.wholesale_price) > 0 ? p.wholesale_price : '') : p.sale_price);
  const priceFor = (p) => tierPrice(p, tier);
  const changeTier = (t) => { setTier(t); setCart((c) => c.map((l) => { const p = pmap[l.product_id]; return p ? { ...l, price: tierPrice(p, t) } : l; })); };

  // Hover card with the product's selling prices (search list, quick add, cart).
  const priceHover = (p, child, o = {}) => <ProductHover product={p} customerId={customerId} as={o.as} className={o.className}>{child}</ProductHover>;
  const loadHist = (id, force) => {
    if (!force && hist[id]) return;
    setHist((h) => ({ ...h, [id]: h[id] || { loading: true } }));
    api('pos.product_history', { product_id: id })
      .then((r) => setHist((h) => ({ ...h, [id]: r })))
      .catch(() => setHist((h) => ({ ...h, [id]: { last_sales: [], failed: true } })));
  };
  // price history for lines restored from a saved draft
  useEffect(() => { cart.forEach((l) => loadHist(l.product_id)); }, [cart.map((l) => l.product_id).join()]); // eslint-disable-line react-hooks/exhaustive-deps
  // Serial products: the quantity is always the number of serials picked (click them, or scan each box).
  const add = (p, serial) => {
    if (!p.service && (p.available ?? p.stock) <= 0) { setOos(p); loadHist(p.id, true); return; } // not in stock: show its prices instead
    const i = cart.findIndex((l) => l.product_id === p.id);
    if (i >= 0) {
      const l = cart[i];
      if (serial && l.serials.includes(serial)) return toast(`${serial} is already in the cart`, 'err');
      if (isSerial(p)) {
        if (!serial) return setSerialFor(i); // searched by name / barcode again: pick more serials
        const serials = [...l.serials, serial];
        setCart(cart.map((x, j) => (j === i ? { ...x, serials, qty: serials.length } : x)));
        return;
      }
      setCart(cart.map((x, j) => (j === i ? { ...x, qty: Math.round((Number(x.qty) + 1) * 10000) / 10000 } : x)));
      return;
    }
    const serials = serial ? [serial] : [];
    rememberRecent(p.id);
    setCart([...cart, { product_id: p.id, qty: isSerial(p) ? serials.length : 1, price: priceFor(p), serials, warranty_days: p.has_warranty ? p.warranty_days : '' }]);
    loadHist(p.id);
    if (isSerial(p) && !serial) setSerialFor(cart.length);
  };
  // A saved draft (or a PC Builder quote) may hold a serial product without its serials: quantity follows the serials,
  // and the planned number is kept as a reminder in the serial picker.
  useEffect(() => {
    setCart((c) => {
      let changed = false;
      const next = c.map((l) => {
        const p = pmap[l.product_id];
        if (!p || !isSerial(p) || Number(l.qty) === l.serials.length) return l;
        changed = true;
        return { ...l, want: Math.max(Number(l.want) || 0, Number(l.qty) || 0), qty: l.serials.length };
      });
      return changed ? next : c;
    });
  }, [pmap]); // eslint-disable-line react-hooks/exhaustive-deps
  // A scanned code that is not a barcode / model: look it up as a serial number.
  const addBySerial = async (code) => {
    let hit = null;
    try { hit = await api('serials.find', { serial: code }); } catch { return false; }
    if (!hit) return false;
    if (hit.ambiguous) {
      toast(`Serial ${hit.serial} belongs to more than one product (${(hit.products || []).map((x) => x.name || 'unknown').join(', ')}). Search the product and pick the serial from it`, 'err');
      return true;
    }
    const p = products.find((x) => x.id === hit.product_id);
    if (!p) return false;
    if (hit.status !== 'in_stock') { toast(`Serial ${hit.serial} (${p.name}) is ${String(hit.status).replace(/_/g, ' ')} — not in stock`, 'err'); return true; }
    add(p, hit.serial);
    return true;
  };
  const upd = (i, patch) => setCart((c) => c.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const del = (i) => setCart((c) => c.filter((_, j) => j !== i));

  const subtotal = round2(cart.reduce((a, l) => a + round2((Number(l.qty) || 0) * (Number(l.price) || 0)), 0));
  const disc = Math.min(Math.max(Number(discount) || 0, 0), subtotal);
  const total = round2(subtotal - disc);
  const advance = customer && customer.balance < 0 ? -customer.balance : 0;
  const credit = editing ? (customerId && customerId === editing.customer_id ? Math.min(editing.credit_used, total) : 0) : useCredit ? Math.min(advance, total) : 0;
  // Compute automatic payment with the total so due and change use the same render.
  const autoAmount = round2(total - credit);
  const pays = payTouched || !paysRaw.length ? paysRaw : [{ ...paysRaw[0], amount: autoAmount > 0 ? autoAmount : '' }];
  const paid = round2(cleanPays(pays).reduce((a, p) => a + p.amount, 0) + credit);
  const due = round2(total - paid);
  const replacesCustomerInvoice = editing && customerId === editing.customer_id;
  const previousDue = Math.max(round2((Number(customer?.balance) || 0) - (replacesCustomerInvoice ? editing.due_now : 0)), 0);
  const change = paid > total ? round2(paid - total) : 0;

  useEffect(() => {
    if (!customer || customer.balance <= 0.004 || !canPayPrevious) { setPayPrevious(false); setPreviousPays(defaultPay('')); }
  }, [customerId, customer?.balance, canPayPrevious]);
  const previousPayments = cleanPays(previousPays).map((p) => ({...p,amount:round2(p.amount)})).filter((p) => p.amount > 0);
  const previousPaid = payPrevious && canPayPrevious && customer?.balance > 0.004 ? round2(previousPayments.reduce((s,p) => s+p.amount,0)) : 0;
  const problems = [];
  if (payPrevious && canPayPrevious && customer?.balance > 0.004 && previousPays.some((p) => !Number.isFinite(Number(p.amount)) || Number(p.amount) < 0)) problems.push('Enter a valid previous due payment amount');
  if (previousPaid > Math.max(Number(customer?.balance)||0,0) + 0.004) problems.push('Previous due payment exceeds the previous due. Refresh the customer balance.');
  cart.forEach((l) => {
    const p = pmap[l.product_id];
    if (!p) return problems.push('A cart item no longer exists');
    if (l.price === '' || l.price === null || l.price === undefined) return problems.push(`${tier === 'wholesale' ? 'Wholesale price' : 'Price'} not set for ${p.name} — type the price`);
    const rate = Number(l.price);
    if (!Number.isFinite(rate) || rate < 0 || Math.abs(rate-Math.round(rate*10000)/10000) > Number.EPSILON*Math.max(1,Math.abs(rate))*4) problems.push(`Selling price for ${p.name} supports at most 4 decimal places`);
    if (isSerial(p) && (!l.serials.length || l.serials.length !== Number(l.qty))) problems.push(`Pick the serial numbers for ${p.name}`);
    const back = editing ? Number(editing.qty?.[p.id]) || 0 : 0; // what the edited invoice gives back to stock
    // Without "See stock quantities" the number is not known here; the server still refuses more than there is.
    if (!p.service && !p.stock_hidden && Number(l.qty) > (p.available ?? p.stock) + back) problems.push(`Only ${fqty((p.available ?? p.stock) + back, p.unit)} of ${p.name} in stock`);
  });
  if (due > 0.004 && !customer) problems.push('Cash sales must be fully paid — select a customer to sell on due');

  const selectCustomer = (id) => {
    setBbNote(null);
    setCustomerId(id); setUseCredit(false); setPayPrevious(false); setPreviousPays(defaultPay(''));
    if (id) { setPaysRaw(defaultPay('')); setPayTouched(true); refresh('customers'); }
    else setPayTouched(false); // back to a cash sale: auto-fill the full amount again
  };
  // Opened from Buy back → "Exchange": that customer, with their advance ticked.
  useEffect(() => {
    let h;
    try { h = JSON.parse(sessionStorage.getItem(POS_BUYBACK_KEY) || 'null'); sessionStorage.removeItem(POS_BUYBACK_KEY); } catch { h = null; }
    if (!h || !h.customer_id || editing) return;
    selectCustomer(h.customer_id); setUseCredit(true); setBbNote(h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [confirmUI, ask] = useConfirm();
  const clearAsk = () => (editing ? { title: `Stop editing ${editing.invoice_no}?`, message: `Nothing changes on ${editing.invoice_no}. The screen is cleared for a new sale.`, confirmLabel: 'Stop editing' }
    : { title: 'Clear the cart?', message: 'All items, the customer and payments on this screen will be removed.' });
  const reset = () => { setBbNote(null); setPayPrevious(false); setPreviousPays(defaultPay('')); setNextPay(''); setSmsOverride(null); setVatInv(false); setCart([]); setCustomerId(''); setDiscount(''); setPaysRaw(defaultPay()); setPayTouched(false); setUseCredit(false); setNote(''); setEditing(null); searchRef.current?.focus(); };
  useEffect(() => onShopDraftsCleared(() => { reset(); setHolds([]); refresh('products').catch(() => {}); }), []);

  // Keep raw payment rows and auto-fill mode separate so an untouched bill still follows price changes.
  const cartTotal = (c, disc) => { const sub = round2(c.reduce((s, l) => s + round2((Number(l.qty) || 0) * (Number(l.price) || 0)), 0)); return round2(Math.max(0, sub - Math.min(Math.max(Number(disc) || 0, 0), sub))); }; // same as the bill total
  const currentHold = () => ({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), at: new Date().toISOString(), cart, customerId, discount, tier, note, smsOverride,
    paysRaw, payTouched, useCredit,
    label: customer?.name || 'Cash sale', items: cart.length, total: cartTotal(cart, discount) });
  const changeHolds = async (update, after) => {
    if (holdsBusy.current) return;
    holdsBusy.current = true;
    try { const list = await updateHolds(update, cartKey.current); setHolds(list); after?.(); }
    catch (e) { setHolds(loadHolds(cartKey.current)); toast(e.message, 'err'); }
    finally { holdsBusy.current = false; }
  };
  const hold = () => {
    if (editing || checkingOut.current || busy) return;
    if (!cart.length) return toast('Add items before holding a sale', 'err');
    const h = currentHold();
    return changeHolds((list) => [h, ...list], () => { reset(); toast(`Held: ${h.label} · ${money(h.total)}`); searchRef.current?.focus(); });
  };
  const resume = (h) => {
    if (editing || checkingOut.current || busy) return;
    const active = cart.length ? currentHold() : null;
    let selected;
    return changeHolds((list) => {
      selected = list.find((x) => x.id === h.id);
      if (!selected) throw new Error('This held sale was already resumed or removed in another tab');
      const rest = list.filter((x) => x.id !== h.id);
      return active ? [active, ...rest] : rest;
    }, () => {
      reset();
      setCart(selected.cart || []); setCustomerId(selected.customerId || ''); setDiscount(selected.discount || ''); setTier(selected.tier || 'retail'); setNote(selected.note || ''); setSmsOverride(selected.smsOverride ?? null);
      setPaysRaw(selected.paysRaw ?? defaultPay());
      setPayTouched(selected.payTouched ?? !!selected.customerId);
      setUseCredit(selected.useCredit ?? false);
      setShowHolds(false);
      toast(active ? `Resumed ${selected.label}; the open cart was held` : `Resumed ${selected.label}`);
    });
  };
  const dropHold = async (h) => { if (await ask({ title: 'Remove held sale?', message: `${h.label} · ${h.items} item${h.items === 1 ? '' : 's'} · ${money(h.total)} will be removed. Nothing was sold.`, confirmLabel: 'Remove' })) return changeHolds((list) => list.filter((x) => x.id !== h.id)); };

  const gatewayOn = settings.sms_enabled === 'true';
  const vatCfg = vatSettings(settings);
  const vatChoose = vatCfg.on && vatCfg.rate > 0 && vatCfg.mode === 'choose';
  const withVat = (r) => (r && vatChoose && vatInv ? { ...r, vat: true } : r);
  const phone = customer?.phones?.split(',')[0]?.trim() || '';
  const saleSmsOn = settings.sms_on_sale !== 'false';
  const smsReady = gatewayOn && saleSmsOn && !!customer && !!phone;

  const checkout = async (print) => {
    if (!cart.length || busy || checkingOut.current || holdsBusy.current) return;
    if (problems.length) return toast(problems[0], 'err');
    if (editing) { setEditSave({ print }); return; }
    // Collected more than the bill (cash change): only send what the invoice needs.
    let payList = cleanPays(pays);
    if (change > 0) {
      let excess = change;
      payList = [...payList].reverse().map((p) => { const cut = Math.min(p.amount, excess); excess = round2(excess - cut); return { ...p, amount: round2(p.amount - cut) }; }).reverse().filter((p) => p.amount > 0);
    }
    checkingOut.current = true;
    try {
      const res = await run(() => api('sale.create', {
        ...(previousPaid > 0 ? {previous_due_payments:previousPayments,expected_previous_due:customer.balance} : {}),
        customer_id: customerId, discount: disc, note, send_sms: smsReady && sendSms, credit_used: credit, vat: !!(vatChoose && vatInv),
        next_payment_date: due > 0.004 ? nextPay : '',
        items: cart.map((l) => ({ product_id: l.product_id, qty: Number(l.qty), price: Number(l.price), serials: l.serials, warranty_days: l.warranty_days === '' ? 0 : l.warranty_days })),
        payments: payList
      }));
      if (print) {
        // Complete & print: straight to the print dialog, no summary window.
        printInvoice(withVat(res));
        if (res.previous_due_payment) setDone({...withVat(res),change});
        toast(`${res.sale.invoice_no} saved${change > 0 ? ` — return change ${money(change)}` : ''}${smsState(res.sms)?.bad ? ' (SMS failed)' : ''}`, 'ok');
        searchRef.current?.focus();
      } else setDone({ ...withVat(res), change });
      reset();
      setHist({}); setSupW({}); clearPriceCards();
      refresh('products', 'customers').catch(() => toast('Sale saved. Reload the page to refresh stock and customer balances.', 'err'));
    } finally { checkingOut.current = false; }
  };

  const canEdit = useStore((st) => st.can('cancel'));
  const canSearchInvoices = useStore((st) => st.can('pos.invoice_search'));
  // Open a saved invoice in the POS for editing (from the recent invoices under the search box).
  const openInvoice = async (row) => {
    if (holdsBusy.current || editing?.id === row.id) return;
    if ((cart.length || editing) && !await ask({ title: editing ? `Stop editing ${editing.invoice_no}?` : 'Replace the cart?', message: `${row.invoice_no} will open here for editing. ${editing ? 'Changes not saved' : 'The items in the cart'} will be removed.`, confirmLabel: `Open ${row.invoice_no}` })) return;
    let d;
    try { d = await api('sale.detail', { id: row.id }); } catch (e) { return toast(e.message, 'err'); }
    const s = d.sale;
    if (s.status !== 'active') return toast(`${s.invoice_no} is cancelled`, 'err');
    if ((d.returns || []).some((r) => r.status === 'active')) return toast(`${s.invoice_no} has a return, so it cannot be edited. Cancel the return first, or make another return / exchange`, 'err');
    const qty = {}, serials = {};
    d.items.forEach((i) => { qty[i.product_id] = (qty[i.product_id] || 0) + Number(i.qty); if (i.serials) serials[i.product_id] = [...(serials[i.product_id] || []), ...String(i.serials).split(',').map((x) => x.trim()).filter(Boolean)]; });
    let pays0 = []; try { pays0 = (Array.isArray(s.payments) ? s.payments : JSON.parse(s.payments || '[]')).map((x) => ({ account_id: x.account_id, amount: String(x.amount) })); } catch { pays0 = []; }
    reset();
    setCart(d.items.map((i) => ({ product_id: i.product_id, qty: Number(i.qty), price: i.price, serials: i.serials ? String(i.serials).split(',').map((x) => x.trim()).filter(Boolean) : [], warranty_days: Number(i.warranty_days) > 0 ? Number(i.warranty_days) : '' })));
    setCustomerId(s.customer_id || ''); setDiscount(Number(s.discount) ? String(s.discount) : ''); setNote(s.note || ''); setTier('retail'); setVatInv(d.vat === true);
    setNextPay(s.next_payment_date || '');
    setPaysRaw(pays0.length ? pays0 : defaultPay('')); setPayTouched(true);
    setEditing({ id: s.id, invoice_no: s.invoice_no, date: s.date, user_name: s.user_name, customer_id: s.customer_id || '', credit_used: Number(s.credit_used) || 0, due_now: Number(s.due_now ?? s.due) || 0, qty, serials });
    d.items.forEach((i) => loadHist(i.product_id));
    toast(`${s.invoice_no} opened for editing`);
  };
  const saveEdit = async (password, reason) => {
    const print = editSave?.print;
    let payList = cleanPays(pays);
    if (change > 0) {
      let excess = change;
      payList = [...payList].reverse().map((p) => { const cut = Math.min(p.amount, excess); excess = round2(excess - cut); return { ...p, amount: round2(p.amount - cut) }; }).reverse().filter((p) => p.amount > 0);
    }
    checkingOut.current = true;
    try {
      const res = await run(() => api('sale.edit', {
        id: editing.id, password, reason, customer_id: customerId, discount: disc, note, credit_used: credit, ...(vatChoose ? { vat: !!vatInv } : {}),
        next_payment_date: due > 0.004 ? nextPay : '',
        items: cart.map((l) => ({ product_id: l.product_id, qty: Number(l.qty), price: Number(l.price), serials: l.serials, warranty_days: l.warranty_days === '' ? 0 : l.warranty_days })),
        payments: payList
      }));
      if (!res) return;
      setEditSave(null);
      if (print) printInvoice(withVat(res));
      toast(`${res.sale.invoice_no} updated${change > 0 ? ` — return change ${money(change)}` : ''}`, 'ok');
      reset(); setHist({}); clearPriceCards();
      refresh('products', 'customers').catch(() => {});
    } finally { checkingOut.current = false; }
  };

  useHotkeys({
    F2: () => searchRef.current?.focus(),
    F4: () => document.getElementById('pos-customer')?.focus(),
    F8: () => discRef.current?.focus(),
    F9: () => checkout(false),
    F10: () => checkout(true),
    F7: () => { if (!editing) hold(); },
    'mod+delete': async () => { if ((cart.length || editing) && await ask(clearAsk())) reset(); }
  }, [cart, pays, customerId, discount, useCredit, note, sendSms, busy, tier, nextPay, holds, editing]);

  const sh = shiftQ.data;
  const shiftModal = openingShift && sh && <OpenShift accounts={sh.accounts} mode={sh.mode} onClose={() => setOpeningShift(false)} onDone={shiftQ.reload} />;
  // Admin's "Open a shift before selling": no open shift → no selling until one is opened.
  if (sh && !sh.can_sell) return (
    <>
      <section className="card sh-lock">
        <div className="sh-lock-icon" aria-hidden="true">🔒</div>
        <h2>{sh.mode === 'shared' ? 'Open the drawer shift to start selling' : 'Open a shift to start selling'}</h2>
        <p className="muted">Count the cash in {sh.mode === 'shared' ? 'the' : 'your'} drawer and open {sh.mode === 'shared' ? 'the' : 'your'} shift. Selling needs an open shift.</p>
        <Btn kind="primary" onClick={() => setOpeningShift(true)}>▶ Open shift</Btn>
      </section>
      {shiftModal}
    </>
  );

  return (
    <div className="pos">
      {shiftModal}
      <div className="pos-left">
        <div className="row pos-toolbar">
          {sh?.shift && <Link to="/shifts" className="sh-pos-badge" title="Shift & day close"><Badge tone="ok">Shift open · {sh.shift.user} · since {fdatetime(sh.shift.opened_at)}</Badge></Link>}
          <Btn type="button" className="pos-tree-toggle" aria-expanded={treeOpen}
            aria-controls="pos-product-tree" onClick={() => setTreeOpen((open) => !open)}
            id="pos-tree-toggle">
            <ProductTreeIcon /> Tree view
          </Btn>
          {canSearchInvoices && <InvoiceSearch current={editing?.invoice_no} canEdit={canEdit}
            onPick={canEdit ? openInvoice : (row) => setInvoicePreview(row.id)} />}
          <div className="pos-product-search"><ProductSearch camera hover={priceHover} onPick={(p) => add(p)} onCode={addBySerial} placeholder={narrow ? 'Search product by serial or name' : 'Search product by serial, name, model or brand (F2)'} inputRef={searchRef} autoFocus /></div>
          <div className="row pos-toolbar-actions">
            <Tabs tabs={[['retail', 'Retail'], ['wholesale', 'Wholesale']]} value={tier} onChange={changeTier} />
            <Btn onClick={hold} disabled={!cart.length || !!editing} title={editing ? 'Save or clear the invoice you are editing first' : 'Put this sale aside and serve the next customer (F7)'}>Hold</Btn>
            <Btn onClick={() => setShowHolds(true)} disabled={!holds.length || !!editing} className={holds.length ? 'held-on' : ''} title="Sales on hold">Held{holds.length ? ` · ${holds.length}` : ''}</Btn>
          </div>
        </div>
        {showHolds && (
          <Modal open size="md" title="Sales on hold" onClose={() => setShowHolds(false)} footer={<Btn onClick={() => setShowHolds(false)}>Close</Btn>}>
            {holds.length ? <div className="held-list">{holds.map((h) => (
              <div className="held-row" key={h.id}>
                <div><b>{h.label}</b><small>{h.items} item{h.items === 1 ? '' : 's'} · held {fdatetime(h.at)}{h.note ? ` · ${h.note}` : ''}</small></div>
                <b className="num">{money(h.total)}</b>
                <div className="row" style={{ gap: 6 }}><Btn size="sm" kind="primary" onClick={() => resume(h)}>Resume</Btn><Btn size="sm" onClick={() => dropHold(h)}>Remove</Btn></div>
              </div>
            ))}</div> : <p className="muted">No sales on hold.</p>}
            <p className="muted" style={{ fontSize: 12.5, marginBottom: 0 }}>Held sales stay on this computer until resumed. Stock is not reserved: it is checked when the sale is completed.</p>
          </Modal>
        )}
        {bbNote && customerId && !editing && (
          <div className="pos-edit-banner pos-bb-banner" role="status">
            <b>⟲ Exchange — Buy back {bbNote.no}</b>
            <span>{bbNote.label} from {bbNote.customer_name}: <b>{money(bbNote.amount)}</b> is the customer's advance and is taken off this sale (tick “Use customer advance”). Add the new item.</span>
          </div>
        )}
        {editing && (
          <div className="pos-edit-banner" role="status">
            <b>✎ Editing invoice {editing.invoice_no}</b>
            <span>{fdate(editing.date)}{editing.user_name ? ` · sold by ${editing.user_name}` : ''} — change items, prices, customer or payments, then <b>Save changes</b>. The invoice keeps its number and date. <b>Clear cart</b> stops editing.</span>
          </div>
        )}
        <div className={treeOpen ? 'pos-workspace tree-open' : 'pos-workspace'}>
          <div className="pos-tree-panel" inert={treeOpen ? undefined : ''} aria-hidden={!treeOpen}>
            <PosProductTree id="pos-product-tree" products={products} categories={categories} brands={brands}
            onPick={add} onClose={() => {
              setTreeOpen(false);
              document.getElementById('pos-tree-toggle')?.focus();
            }} />
          </div>
          <div className="cart">
          <table>
            <thead><tr><th>Item</th>{canCost && <th style={{ width: 110 }} className="cost-col">Cost</th>}<th style={{ width: 100 }} className="r">Qty</th><th style={{ width: 150 }} className="r">Price</th><th style={{ width: 110 }} className="r">Amount</th><th style={{ width: 30 }} /></tr></thead>
            <tbody>
              {cart.map((l, i) => {
                const p = pmap[l.product_id]; if (!p) return null;
                return (
                  <tr key={i}>
                    <td className="cn">
                      <ProductHover product={p} customerId={customerId}><b>{p.name}</b></ProductHover>
                      <small>{p.service ? 'Service — no stock' : p.stock_hidden ? 'In stock' : `${fqty(p.available ?? p.stock, p.unit)} in stock`}{p.unit !== 'pcs' ? ` · sold by ${p.unit}` : ''}</small>
                      {isSerial(p) && (l.serials.length
                        ? <div><button className="serial-ok" onClick={() => setSerialFor(i)}>{isImei(p) ? 'IMEI' : 'S/N'}: {l.serials.join(', ')}</button></div>
                        : <div><button className="serial-need" onClick={() => setSerialFor(i)}>{isImei(p) ? 'Pick the phones (IMEI)' : 'Pick serial numbers'}{l.want ? ` (${l.want} planned)` : ''}</button></div>)}
                      {(p.has_warranty || Number(l.warranty_days) > 0) && (() => {
                        const opts = [...new Set([Number(p.warranty_days), ...warrantyPeriods.map((w) => Number(w.days)), 0])].sort((a, b) => a - b);
                        const custom = l.w_custom || !opts.includes(Number(l.warranty_days));
                        const days = Number(l.warranty_days) || 0;
                        const tone = !days ? 'none' : days >= 365 ? 'long' : 'mid';
                        return (
                          <div className={`wchip w-${tone}`}>
                            <span className="wc-ico" aria-hidden="true"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6z" />{days > 0 && <path d="M9 12l2 2 4-4" />}</svg></span>
                            <span className="wc-label">Warranty</span>
                            <span className="wc-sel">
                              <select data-keep-order value={custom ? 'custom' : l.warranty_days} onChange={(e) => upd(i, e.target.value === 'custom' ? { w_custom: true, w_txt: undefined } : { w_custom: false, w_txt: undefined, warranty_days: e.target.value })} aria-label="Warranty period">
                                {opts.map((d) => <option key={d} value={d}>{isLifetime(d) ? 'Lifetime' : d ? `${d} days` : 'No warranty'}</option>)}
                                <option value="custom">Custom days…</option>
                              </select>
                              <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
                            </span>
                            {custom && <span className="wc-custom"><input value={l.w_txt ?? (isLifetime(l.warranty_days) ? 'Lifetime' : l.warranty_days)} onChange={(e) => { const t = e.target.value, d = parseWarrantyDays(t); upd(i, { w_txt: t, ...(d === null ? {} : { warranty_days: d === '' ? '' : String(d) }) }); }} placeholder="Days / Lifetime" aria-label="Custom warranty days for this invoice" style={{ width: 92 }} />{isLifetime(l.warranty_days) ? '' : 'days'}</span>}
                            <span className={`wc-type ${p.warranty_type === 'serial' && !p.service ? 'serial' : 'invoice'}`}>{isImei(p) ? 'IMEI' : p.warranty_type === 'serial' && !p.service ? 'Serial' : 'Invoiced'}</span>
                          </div>
                        );
                      })()}
                      {(p.has_warranty || Number(l.warranty_days) > 0) && (() => {
                        const w = supW[swKey(l)];
                        if (!w || !w.state) return null;
                        const ago = w.days < 0 ? -w.days : 0;
                        const life = w.state !== 'unset' && isLifetimeDate(w.expiry);
                        const text = w.state === 'unset' ? 'Supplier warranty not set' : life ? 'Supplier warranty: Lifetime'
                          : w.state === 'expired' ? 'Supplier warranty expired' : `Supplier warranty: ${w.days} day${w.days === 1 ? '' : 's'} left`;
                        const sub = w.state === 'unset' || life ? '' : w.state === 'expired' ? (ago ? `${ago} day${ago === 1 ? '' : 's'} ago` : 'today') : `till ${fdate(w.expiry)}`;
                        return (
                          <div className={`supw supw-${w.state}`} title="From the purchase this stock came from (set under Purchase)">
                            <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 7h13v10H3z" /><path d="M16 10h4l1 3v4h-5" /><circle cx="7" cy="18" r="1.6" /><circle cx="18" cy="18" r="1.6" /></svg>
                            {text}{sub && <small>· {sub}</small>}
                          </div>
                        );
                      })()}
                    </td>
                    {canCost && <td className="cost-col" data-label="Cost">{(costShown[p.id]
                      ? <span className="cost-peek">{(() => {
                          const h = hist[p.id] || {}, lp = h.last_purchase ? h.last_purchase.cost : null;
                          const avgCost = h.avg_cost;
                          const shownCost = lp ?? avgCost;
                          if (h.loading || !hist[p.id]) return <b>…</b>;
                          if (h.failed) return <b>Unavailable</b>;
                          return <>
                            <b className={Number(l.price) < Number(avgCost) ? 'loss' : ''} title={h.last_purchase ? `Last purchase ${fdate(h.last_purchase.date)}${h.last_purchase.invoice_no ? ` · ${h.last_purchase.invoice_no}` : ''}${h.last_purchase.supplier ? ' · ' + h.last_purchase.supplier : ''}` : 'Average cost'}>{shownCost > 0 ? money(shownCost, false) : 'No cost'}</b>
                            {lp !== null && <small>last buy{avgCost != null && Math.abs(lp - avgCost) > 0.004 ? ` · avg ${money(avgCost, false)}` : ''}</small>}
                          </>;
                        })()}<button type="button" className="link cost-btn" onClick={() => setCostShown({ ...costShown, [p.id]: false })} aria-label={`Hide cost of ${p.name}`}>Hide</button></span>
                      : <span className="cost-peek"><button type="button" className="link cost-btn" onClick={() => setCostShown({ ...costShown, [p.id]: true })} aria-label={`Show cost of ${p.name}`}>Show</button></span>)}</td>}
                    <td data-label="Qty">{isSerial(p)
                      ? <button type="button" className="qty-serial" onClick={() => setSerialFor(i)} aria-label={`Quantity ${l.serials.length} — pick serial numbers of ${p.name}`} title="Quantity = serial numbers picked. Click to add or remove serials.">{l.serials.length}</button>
                      : <input type="number" min="0" step={isDecimalUnit(p.unit) ? 0.5 : 1} value={l.qty} onChange={(e) => upd(i, { qty: e.target.value })} onWheel={noWheel} aria-label="Quantity" />}</td>
                    <td data-label="Price" className={`price-cell ${hist[p.id]?.last_sales?.length ? 'ph-long' : 'ph-short'}`}><input type="number" min="0" step="any" value={l.price} onChange={(e) => upd(i, { price: e.target.value })} aria-label="Unit price" placeholder="Price Not Set" className={l.price === '' ? 'price-missing' : ''} />
                      {(() => {
                        const h = hist[p.id];
                        if (!h || h.loading) return <span className="price-hist">…</span>;
                        if (!h.last_sales || !h.last_sales.length) return <span className="price-hist">{h.failed ? '' : 'Not sold before'}</span>;
                        return <span className="price-hist" aria-label={`Last selling prices of ${p.name}`}><span className="ph-label">Last {h.last_sales.length} sold</span>
                          <span className="ph-vals">{h.last_sales.map((x, k) => <button type="button" key={k} onClick={() => upd(i, { price: x.price })} title={`${fdate(x.date)} · ${x.invoice_no} · ${x.customer} · qty ${x.qty} — click to use this price`}>{money(x.price, false)}</button>)}</span>
                        </span>;
                      })()}
                    </td>
                    <td className="r num" data-label="Amount"><b>{money((Number(l.qty) || 0) * (Number(l.price) || 0), false)}</b></td>
                    <td className="x-cell"><button className="x" onClick={() => del(i)} aria-label={`Remove ${p.name}`}>×</button></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {!cart.length && <QuickPicks products={products} priceFor={priceFor} onPick={(p) => add(p)} hover={priceHover} />}
          </div>
        </div>
        <div className="keys">
          <span><kbd>F2</kbd> search</span><span><kbd>F4</kbd> customer</span><span><kbd>F8</kbd> discount</span>
          <span><kbd>F9</kbd> complete sale</span><span><kbd>F10</kbd> complete & print</span><span><kbd>F7</kbd> hold</span><span><kbd>Ctrl</kbd>+<kbd>Del</kbd> clear cart</span>
        </div>
      </div>

      <div className="pos-right">
        <div className="card">
          <CustomerPicker value={customerId} onChange={selectCustomer} onAddNew={(q) => setQuick(q)} />
        </div>

        <div className="card">
          <div className="totals">
            <span>Subtotal</span><input value={money(subtotal, false)} readOnly tabIndex={-1} className="readonly-num" aria-label="Subtotal (calculated)" />
            <span>Discount</span><input ref={discRef} type="number" min="0" step="any" value={discount} onChange={(e) => setDiscount(e.target.value)} placeholder="0" aria-label="Discount" />
            <span>Total</span><span className="grand">{money(total)}</span>
          </div>
        </div>

        <div className="card pay-card">
          {/* Payment sits under the total with or without a customer, so it never jumps when a customer is picked. */}
          {customer && (
            <div className="collect">
              <PaymentSplit value={pays} onChange={setPays} total={round2(total - credit)} label="Collected balance" />
              {editing && credit > 0 && <div className="muted" style={{ marginTop: 8, fontSize: 12.5 }}>Customer advance used on this invoice: {money(credit)}</div>}
              {advance > 0 && !editing && (
                <label className="check" style={{ marginTop: 8, fontWeight: 500 }}>
                  <input type="checkbox" checked={useCredit} onChange={(e) => setUseCredit(e.target.checked)} /> Use customer advance ({money(advance)})
                </label>
              )}
              {(previousDue > 0.004 || (total > 0 && due > 0.004)) && (
                <div className="prev-due" role="status">
                  {previousDue > 0.004 && <div className="row"><span>Previous due</span><b>{money(previousDue)}</b></div>}
                  {total > 0 && due > 0.004 && <div className="row"><span>Due on this sale</span><b>{money(due)}</b></div>}
                  {previousDue > 0.004 && total > 0 && due > 0.004 && <div className="row total-due"><span>Total due</span><b>{money(Math.max(previousDue - previousPaid, 0) + due)}</b></div>}
                </div>
              )}
              {customer.balance > 0.004 && canPayPrevious && !editing && <div className="pos-previous-payment" style={{marginTop:10}}>
                <label className="check"><input type="checkbox" checked={payPrevious} onChange={(e) => {setPayPrevious(e.target.checked);setPreviousPays(defaultPay(''));}} /> Make previous due payment</label>
                {payPrevious && <div className="previous-due-payment" style={{marginTop:8}}>
                  <PaymentSplit value={previousPays} onChange={setPreviousPays} total={customer.balance} label="Previous due collection (separate receipt)" />
                  <p className="muted" style={{fontSize:12}}>Separate from this sale's collected balance. Leave blank to keep previous due unchanged. Sale returns or cancellation will keep this payment.</p>
                  <div className="row"><span>Previous due remaining</span><b>{money(Math.max(customer.balance-previousPaid,0))}</b></div>
                </div>}
                <button type="button" className="link" style={{marginTop:6}} onClick={() => refresh('customers').catch(() => toast('Could not refresh customer balance','err'))}>Refresh customer balance</button>
              </div>}
              {total > 0 && due > 0.004 && (
                <div className="next-pay">
                  <label htmlFor="pos-next-pay">Next payment date</label>
                  <div className="row">
                    <DateInput id="pos-next-pay" min={inDays(0)} value={nextPay} onChange={(e) => setNextPay(e.target.value)} />
                    {[[3, '3 days'], [7, '1 week'], [15, '15 days'], [30, '1 month']].map(([n, t]) => (
                      <button type="button" key={n} className={`chip ${nextPay === inDays(n) ? 'on' : ''}`} onClick={() => setNextPay(inDays(n))}>{t}</button>
                    ))}
                    {nextPay && <button type="button" className="chip" onClick={() => setNextPay('')} aria-label="Remove the date" title="Remove the date">×</button>}
                  </div>
                  <small>{nextPay ? `The dashboard reminds you on ${fdate(nextPay)} if ${money(due)} is still unpaid.` : 'Optional — pick a date to get a collection reminder on the dashboard.'}</small>
                </div>
              )}
              {change > 0 && <div className="row" style={{ justifyContent: 'space-between', marginTop: 8 }}><span>Change to return</span><b className="change num">{money(change)}</b></div>}
            </div>
          )}
          {!customer && <>
            <PaymentSplit value={pays} onChange={setPays} total={round2(total - credit)} label="Cash sale — received" />
            <div className="totals" style={{ marginTop: 12 }}>
              <span>Paid</span><b className="num">{money(paid, false)}</b>
              {due > 0.004 && <><span>Short by</span><span className="due num">{money(due)}</span></>}
              {change > 0 && <><span>Change to return</span><span className="change num">{money(change)}</span></>}
            </div>
          </>}
          <Field label="Note" wide><input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional" /></Field>
        </div>

        {problems.length > 0 && cart.length > 0 && <div className="note" style={{ borderColor: 'var(--warn)' }}>{problems[0]}</div>}
        <div className={`sms-toggle ${smsReady && sendSms ? 'on' : ''} ${smsReady ? '' : 'off'}`}>
          <div className="sms-text">
            <b>SMS to customer</b>
            <small>{!gatewayOn ? 'SMS gateway is off — turn it on in Settings → SMS gateway' : !saleSmsOn ? 'Sale invoice SMS is off in Settings → SMS settings' : !customer ? 'Select a customer to send the invoice by SMS' : !phone ? 'This customer has no phone number' : sendSms ? `Invoice SMS will go to ${phone}` : 'No SMS will be sent for this sale'}</small>
          </div>
          <button type="button" role="switch" aria-checked={smsReady && sendSms} aria-label="Send SMS to customer" className="switch" disabled={!smsReady} onClick={() => setSmsOverride(!sendSms)}><span /></button>
        </div>
        {vatChoose && <label className="check vat-tick"><input type="checkbox" checked={vatInv} onChange={(e) => setVatInv(e.target.checked)} /> {vatCfg.label} invoice <small className="muted">(shows {vatCfg.label} {vatCfg.rate}% included)</small></label>}
        <div className="row">
          <Btn kind="primary" size="lg" style={{ flex: 1 }} busy={busy} disabled={!cart.length} onClick={() => checkout(true)}>{editing ? 'Save & print' : 'Complete & print'}</Btn>
          <Btn size="lg" disabled={!cart.length || busy} onClick={() => checkout(false)}>{editing ? 'Save changes' : 'Complete'}</Btn>
        </div>
        <button type="button" className="btn clear-cart" disabled={!cart.length && !editing} onClick={async () => { if (await ask(clearAsk())) reset(); }}>
          <span className="cc-ico"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6" /></svg></span>
          <span>Clear cart</span><kbd>Ctrl + Del</kbd>
        </button>
        {confirmUI}
      </div>

      <Modal open={!!oos} onClose={() => { setOos(null); searchRef.current?.focus(); }} title={oos ? `${oos.name} — out of stock` : ''} size="sm"
        footer={<Btn kind="primary" onClick={() => { setOos(null); searchRef.current?.focus(); }}>Close</Btn>}>
        {oos && (() => {
          const h = hist[oos.id] || { loading: true };
          return (
            <div className="oos-info">
              <p className="muted" style={{ marginTop: 0 }}>This product has no stock, so it cannot be sold now. Its prices for reference:</p>
              <div className="kv2">
                <span>Retail price</span><b>{oos.sale_price > 0 ? money(oos.sale_price) : 'Not set'}</b>
                {oos.wholesale_price > 0 && <><span>Wholesale price</span><b>{money(oos.wholesale_price)}</b></>}
                {canCost && <><span>Last purchase price</span><b>{h.loading ? '…' : h.last_purchase ? `${money(h.last_purchase.cost)} · ${fdate(h.last_purchase.date)}${h.last_purchase.supplier ? ' · ' + h.last_purchase.supplier : ''}` : 'Never purchased'}</b></>}
                {canCost && h.avg_cost > 0 && <><span>Average cost</span><b>{money(h.avg_cost)}</b></>}
              </div>
              <h4 style={{ margin: '14px 0 2px' }}>Last selling prices</h4>
              {h.loading ? <p className="muted">Loading…</p> : h.last_sales && h.last_sales.length ? (
                <table><tbody>{h.last_sales.map((x, k) => <tr key={k}><td>{fdate(x.date)}</td><td>{x.invoice_no}</td><td>{x.customer}</td><td className="r num"><b>{money(x.price, false)}</b></td></tr>)}</tbody></table>
              ) : <p className="muted">Not sold before.</p>}
            </div>
          );
        })()}
      </Modal>

      <Modal open={serialFor !== null} onClose={() => setSerialFor(null)} title={serialFor !== null && cart[serialFor] ? `Serial numbers — ${pmap[cart[serialFor].product_id]?.name}` : ''}
        footer={<Btn kind="primary" onClick={() => setSerialFor(null)}>Done</Btn>}>
        {serialFor !== null && cart[serialFor] && (
          <>
            <p className="muted">Click every serial number you are selling, or scan the barcode on each box — the quantity is the number of serials picked.{cart[serialFor].want ? ` Planned: ${cart[serialFor].want}.` : ''}</p>
            <SerialChooser productId={cart[serialFor].product_id} value={cart[serialFor].serials} extra={editing?.serials?.[cart[serialFor].product_id]}
              onChange={(v) => upd(serialFor, { serials: v, qty: v.length })} />
          </>
        )}
      </Modal>

      {canSearchInvoices && invoicePreview && <Suspense fallback={null}>
        <SaleDetail id={invoicePreview} readOnly onClose={() => setInvoicePreview(null)} />
      </Suspense>}
      {editSave && editing && <EditSaveDialog invoiceNo={editing.invoice_no} busy={busy} onClose={() => setEditSave(null)} onSave={saveEdit} />}
      <QuickCustomer open={quick !== null} initial={quick || ''} onClose={() => setQuick(null)} onCreated={(c) => selectCustomer(c.id)} />

      <Modal open={!!done} onClose={() => { setDone(null); searchRef.current?.focus(); }} title="Sale completed" size="sm"
        footer={<>
          <Btn kind="primary" onClick={() => printInvoice(done)}>Print invoice</Btn>
          {done?.previous_due_payment && <Btn onClick={() => printPreviousDueReceipt(done.previous_due_payment)}>Print due payment receipt</Btn>}
          <WhatsAppBtn data={done} />
          <Btn onClick={() => printReceipt(done, 58)}>Print 58mm</Btn>
          <Btn onClick={() => printReceipt(done, 80)}>Print 80mm</Btn>
          <Btn kind="primary" onClick={() => { setDone(null); searchRef.current?.focus(); }}>Next sale</Btn>
        </>}>
        {done && (
          <div className="kv">
            <div><span>Invoice</span><b>{done.sale.invoice_no}</b></div>
            <div><span>Customer</span><b>{done.sale.customer_name}</b></div>
            <div><span>Total</span><b>{money(done.sale.total)}</b></div>
            <div><span>Due</span><b>{money(done.sale.due)}</b></div>
            {done.previous_due_payment && <div><span>Previous due receipt</span><b>{done.previous_due_payment.receipts.map((r) => r.receipt_no).join(", ")} · {money(done.previous_due_payment.amount)}</b></div>}
            {done.change > 0 && <div><span>Change to return</span><b style={{ color: 'var(--ok)' }}>{money(done.change)}</b></div>}
            {done.sms && (() => { const st = smsState(done.sms); return <div><span>SMS</span><b style={{ color: st.color }} title={done.sms.response || undefined}>{st.text}</b></div>; })()}
          </div>
        )}
      </Modal>
    </div>
  );
}

/**
 * What the sale's SMS result means. The online server sends the SMS just after the sale is saved, so a new sale
 * usually reports "queued": it is on its way (Settings → SMS log shows the delivery), not a failure.
 */
function smsState(sms) {
  if (!sms) return null;
  if (sms.ok || sms.status === 'sent') return { text: 'Sent', color: 'var(--ok)' };
  if (sms.status === 'queued') return { text: 'Sending — see SMS log', color: 'var(--text)' };
  if (sms.status === 'unknown') return { text: 'Not confirmed — check SMS log', color: 'var(--warn)' };
  if (sms.status === 'skipped') return { text: "Not sent — check the customer's phone number", color: 'var(--bad)', bad: true };
  return { text: 'Failed — check SMS settings', color: 'var(--bad)', bad: true };
}

/** Saving an edited invoice needs an admin password (as in Sales → Edit invoice); the reason goes to the activity log. */
function EditSaveDialog({ invoiceNo, busy, onClose, onSave }) {
  const [password, setPassword] = useState('');
  const [reason, setReason] = useState('');
  const go = (e) => { e?.preventDefault(); if (password) onSave(password, reason.trim()); };
  return (
    <Modal open size="sm" title={`Save changes to ${invoiceNo}`} onClose={onClose}
      footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" busy={busy} disabled={!password} onClick={go}>Save changes</Btn></>}>
      <form onSubmit={go} className="form">
        <p className="muted wide" style={{ margin: 0 }}>{invoiceNo} keeps its number and date. Stock, serials, payments and the customer's due are corrected; the old version stays in the activity log.</p>
        <Field label="Admin password" wide><input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus autoComplete="current-password" aria-label="Admin password" /></Field>
        <Field label="Reason (optional)" wide><input value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} placeholder="e.g. wrong price" aria-label="Reason" /></Field>
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}
