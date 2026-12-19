import { roundDecimal } from './round';
import { useStore, shopDay } from './store';

/** A person's name or username for display: the first letter always in capitals ("admin" → "Admin"). */
export const cap1 = (v) => { const t = String(v ?? ''); return t ? t.charAt(0).toUpperCase() + t.slice(1) : t; };
export const cur = () => useStore.getState().settings.currency || 'Tk';

export function money(n, withCur = true, precision = 2) {
  const v = Number(n) || 0;
  const s = v.toLocaleString('en-IN', { minimumFractionDigits: v % 1 ? 2 : 0, maximumFractionDigits: precision });
  return withCur ? `${cur()} ${s}` : s;
}
// Unit rates retain the four decimals supported by saved invoice lines.
export function unitPrice(n, fixed = false) {
  const v = Number(n) || 0;
  return v.toLocaleString('en-IN', { minimumFractionDigits: fixed || v % 1 ? 2 : 0, maximumFractionDigits: 4 });
}
const SHORT = { meter: 'm', feet: 'ft' };
/** Units such as meter / feet allow 1.5; pcs, box, set need whole numbers. */
export function isDecimalUnit(code) {
  const u = useStore.getState().units.find((x) => x.name === code);
  return u ? !!u.decimal : !!code && code !== 'pcs';
}
export function qty(n, unit) {
  const v = Number(n) || 0;
  const s = v.toLocaleString('en-IN', { maximumFractionDigits: 4 });
  return unit && unit !== 'pcs' ? `${s} ${SHORT[unit] || unit}` : s;
}
export function fdate(d) {
  if (!d) return '';
  const [y, m, day] = String(d).slice(0, 10).split('-');
  if (!day) return d;
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m) - 1];
  return `${Number(day)} ${mon} ${y}`;
}
export function fdatetime(ts) {
  if (!ts) return '';
  const t = String(ts).slice(11, 16);
  return `${fdate(ts)}${t ? ', ' + t : ''}`;
}
export function today() {
  return shopDay();
}
export function addDays(dateStr, n) {
  const d = new Date(dateStr + 'T12:00:00');
  d.setDate(d.getDate() + n);
  return d.toISOString().slice(0, 10);
}
export function monthStart() { return today().slice(0, 8) + '01'; }

export const unitLabel = (u) => u || 'pcs';
export const round2 = (n) => roundDecimal(n, 2);
export const splitList = (s, sep = ',') => String(s || '').split(sep).map((x) => x.trim()).filter(Boolean);

/** A product's stock for people who may not see quantities (the server then sends stock_hidden): only in / out of stock. */
export const stockQty = (p, value = p?.stock) => (p?.stock_hidden ? (Number(value) > 0 ? 'In stock' : 'Out of stock') : qty(value, p?.unit));
export const stockText = (p, value = p?.stock) => (p?.stock_hidden ? (Number(value) > 0 ? 'In stock' : 'Out of stock') : `${qty(value, p?.unit)} in stock`);

/* Lifetime warranty: kept as 36500 days (customer) or the date 9999-12-31 (supplier). Shown as "Lifetime", never as
 * days, an end date, days left or expired. */
export const LIFETIME_DAYS = 36500;
export const LIFETIME_DATE = '9999-12-31';
export const isLifetime = (days) => Number(days) >= LIFETIME_DAYS;
export const isLifetimeDate = (d) => String(d || '') >= '2100';
/** The period's name: its label from Product setup → Warranty periods when there is one (a Lifetime period keeps
 *  its own label, e.g. "Lifetime Warranty"), else "Lifetime" or "N days". */
export const warrantyText = (days, periods) => {
  const w = (periods || []).find((x) => Number(x.days) === Number(days) || (isLifetime(days) && isLifetime(x.days)));
  return w?.label || (isLifetime(days) ? 'Lifetime' : `${days} days`);
};
/** Typed warranty days: a whole number, or "Lifetime" (any capitals / spaces). '' when empty, null when not valid. */
export const parseWarrantyDays = (text) => {
  const t = String(text ?? '').trim();
  if (!t) return '';
  if (/^life\s*time$/i.test(t)) return LIFETIME_DAYS;
  if (!/^\d+$/.test(t)) return null;
  return Math.min(Number(t), LIFETIME_DAYS);
};

/** "1 Dec 2026 – 19 Dec 2026" (one date when both match; 'All dates' when open) for report headers. */
export function periodOf(from, to) {
  if (!from && !to) return 'All dates';
  if (from && to && String(from).slice(0, 10) === String(to).slice(0, 10)) return fdate(from);
  return `${from ? fdate(from) : 'Start'} – ${to ? fdate(to) : fdate(today())}`;
}
/** Report filter line: "Customer: Rahim" from a picked id and its list ([{ id, name }]). */
export const pickedName = (label, id, list = []) => (id ? `${label}: ${(list.find((x) => String(x.id) === String(id)) || {}).name || id}` : '');

/** Seller on invoices / receipts: the sign-in name with a capital first letter ("Roni"); old data falls back to the full name. */
export const sellerName = (s) => cap1(String((s && (s.user_username || s.user_name)) || '').trim());
