// Online API transport.
// Keep a write's ID until a definitive response so a lost reply cannot charge twice.
import { DEFAULT_API_URL } from '../config';

const CFG_KEY = 'erp_api_config';
const TOKEN_KEY = 'erp_token';
export const isOffline = () => false;
const safe = (fn, fallback) => { try { return fn(); } catch { return fallback; } };

export function getApiConfig() {
  return safe(() => JSON.parse(localStorage.getItem(CFG_KEY)) || {}, {});
}
export function setApiConfig(cfg) { safe(() => localStorage.setItem(CFG_KEY, JSON.stringify(cfg))); }
export function getToken() { return safe(() => localStorage.getItem(TOKEN_KEY), null); }
export function setToken(t) { safe(() => (t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY))); }
export function endpoint(cfg = getApiConfig()) {
  return (cfg.proxyUrl || cfg.scriptUrl || DEFAULT_API_URL || '').trim();
}

let onAuthLost = () => {};
export function onAuthExpired(fn) { onAuthLost = fn; }
export class ApiError extends Error {
  constructor(msg, auth, uncertain = false) { super(msg); this.auth = auth; this.uncertain = uncertain; }
}

// A sale above a customer's credit limit: the screen asks (Administrator: go on? others: change the payment).
let creditHook = null;
export function setCreditHook(fn) { creditHook = fn; }

const WRITES = new Set(['campaign.save', 'user.delete', 'customer.credit_limit', 'approval.decide', 'sale.edit', 'purchase.edit', 'note.save', 'note.delete', 'branch.save', 'branch.assign', 'branch.transfer.send', 'branch.transfer.receive', 'branch.transfer.cancel', 'order.save', 'order.confirm', 'order.ship', 'order.deliver', 'order.settle', 'order.return', 'order.cancel', 'courier.call', 'courier.reset', 'stockcount.apply', 'shift.open', 'shift.close', 'quote.save', 'quote.delete', 'service.save', 'service.status', 'service.complete', 'service.cancel', 'service.type.save', 'service.type.delete', 'ledger.adjust', 'customer.promise', 'supplier.rebate', 'rebate.promise', 'rebate.promise.cancel', 'dayclose.reopen', 'sessions.revoke', 'customer.remind', 'dayclose.save', 'account.delete', 'summary.send', 'products.import', 'expense.recurring.save', 'expense.recurring.record',
  'password.change', 'dashboard.mine', 'nav.favorites', 'po.save', 'po.cancel', 'buyback.cancel', 'buyback.create', 'hr.adjust', 'hr.attendance', 'hr.attendance.fill', 'hr.pay', 'hr.pay.all', 'hr.setup', 'sale.vat', 'warranty.remind', 'commission.save', 'product.save', 'products.bulk', 'product.delete', 'product.barcodes', 'sale.promise',
  'stock.adjust', 'master.save', 'master.delete', 'master.deleteMany', 'master.import', 'customers.import', 'suppliers.import', 'price.update',
  'customer.save', 'customer.quickAdd', 'customer.delete', 'customer.payment',
  'supplier.save', 'supplier.delete', 'supplier.payment', 'supplier.payment_edit', 'customer.payment_edit', 'account.save', 'account.entry',
  'purchase.create', 'preturn.create', 'sale.create', 'sreturn.create', 'expense.create',
  'expense.categories', 'reverse', 'claim.create', 'claim.update', 'claim.restock', 'repair.save', 'repair.status', 'repair.deliver', 'repair.cancel', 'user.save',
  'rolePerms.save', 'settings.save', 'sale.link', 'expense.update', 'sale.exchange', 'quote.send',
  'purchase.warranty', 'repair.seen', 'courier.manual.save', 'courier.manual.paid', 'courier.challan.save'
]);
const pendingWrites = new Map();
const PENDING_KEY = 'erp_pending_writes_v1';
const PRINCIPALS_KEY = 'erp_replay_users_v1';
// Server receipts live for seven days. Stop before that boundary rather than risk a new charge.
const REPLAY_MAX_AGE = 6 * 864e5;
const stored = (key) => safe(() => { const v = JSON.parse(localStorage.getItem(key)); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; }, {});
function fingerprint(text) {
  // An opaque lookup key, not a password hash. Never persist the payload or session token.
  let a = 2166136261, b = 3339675911;
  for (let i = 0; i < text.length; i++) {
    a = Math.imul(a ^ text.charCodeAt(i), 16777619);
    b = Math.imul(b ^ text.charCodeAt(i), 2246822519);
  }
  return `${(a >>> 0).toString(16).padStart(8, '0')}${(b >>> 0).toString(16).padStart(8, '0')}`;
}
function savePending(key, record) {
  const all = stored(PENDING_KEY);
  if (record) all[key] = record; else delete all[key];
  // A write must not be sent if its retry identity cannot survive a reload.
  localStorage.setItem(PENDING_KEY, JSON.stringify(all));
}
/** How long a read may wait for the server (ms). Reports, exports and backups can take longer. */
export const READ_MS = 25000, HEAVY_READ_MS = 120000;
const HEAVY_READ = /report|export|backup|import|restore|statement|summary|analytics|search|reconcile|audit|insight|pnl|daybook|ledger/i;
/** Never sent twice, even without a reply: they reach the outside world (an SMS, a courier, Google Drive) or move data. */
const NO_RETRY = /^ping$|^(sms|courier|drive)\.|send|notify|test|backup|export|restore|import|transfer/i; // ping: the quick backend check
const endpointCapabilities = new Map();
const capabilityProbes = new Map();
let fallbackCounter = 0;
export function newRequestId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  if (globalThis.crypto?.getRandomValues) {
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  return `req-${Date.now().toString(36)}-${(++fallbackCounter).toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export async function api(action, payload = {}, { url, requestId } = {}) {
  if (globalThis.window?.karvio?.offline) throw new ApiError('This offline installer is no longer supported. Install Karvio Online to continue.');
  if (globalThis.navigator?.onLine === false) throw new ApiError('Internet connection required. Reconnect to use Karvio.');
  const target = url || endpoint();
  if (!target) throw new ApiError('API URL is not configured. Open Change API connection on the sign-in screen.');
  const token = getToken(), write = WRITES.has(action) || ['database.transfer.export.begin','database.transfer.export.close','database.transfer.restore.begin','database.transfer.restore.page','database.transfer.restore.finish','database.transfer.abort'].includes(action);
  if (write && !endpointCapabilities.has(target)) {
    // A user may upload the frontend before the backend. Old backends ignore IDs,
    // so discover support with a read-only ping before allowing automatic retries.
    let probe = capabilityProbes.get(target);
    if (!probe) {
      probe = api('ping', {}, { url: target }).catch(() => {}).finally(() => capabilityProbes.delete(target));
      capabilityProbes.set(target, probe);
    }
    await probe;
  }
  const canReplay = endpointCapabilities.get(target) === true;
  const principal = stored(PRINCIPALS_KEY)[fingerprint(target)] || token;
  const key = write ? fingerprint(JSON.stringify([target, principal, action, payload])) : '';
  const prior = write && (pendingWrites.get(key) || stored(PENDING_KEY)[key]);
  if (prior && !requestId && !canReplay) {
    throw new ApiError('Could not confirm the earlier server result. Check the invoice or ledger before trying again; this backend has not confirmed safe retry support.', false, true);
  }
  if (prior && !requestId && (!prior.at || Date.now() - prior.at >= REPLAY_MAX_AGE)) {
    throw new ApiError('An earlier save is still unconfirmed and is too old to retry safely. Check the invoice or ledger with an administrator before starting a new operation.', false, true);
  }
  const id = requestId || (prior && prior.id) || newRequestId();
  if (write) {
    const record = { id, at: prior && prior.id === id ? prior.at : Date.now() };
    try { savePending(key, record); } catch { throw new ApiError('Allow storage on this device before saving, so an interrupted save can be retried safely.'); }
    pendingWrites.set(key, record);
  }
  // The branch this device works in (staff fixed to a branch always work in theirs; the server decides).
  let branch = '';
  try { branch = localStorage.getItem('karvio_branch') || ''; } catch { /* storage blocked */ }
  const request = { action, payload, token, request_id: id, ...(branch ? { branch } : {}) };
  const encoded = JSON.stringify(request);
  let body, uncertainError;
  // Only idempotent writes get one transport retry. SMS test sends are never retried.
  // A read never waits for ever: with no reply in time it is tried once more, then fails with a clear message
  // (a lost reply on a weak connection used to leave "Loading…" on screen). Writes keep no time limit: a save
  // must never be cut off half way.
  const readLimit = write ? 0 : (HEAVY_READ.test(action) ? HEAVY_READ_MS : (globalThis.__karvioReadMs || READ_MS)); // tests shorten it
  let timedOut = false;
  for (let attempt = 0; attempt < (write ? (canReplay ? 2 : 1) : (NO_RETRY.test(action) ? 1 : 2)); attempt++) {
    const ctl = readLimit && typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctl ? setTimeout(() => { timedOut = true; ctl.abort(); }, readLimit) : null;
    try {
      {
        const res = await fetch(target, {
          method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: encoded, redirect: 'follow', ...(ctl ? { signal: ctl.signal } : {})
        });
        body = await res.json();
      }
      if (!body || typeof body.ok !== 'boolean') throw new Error('Invalid API response');
      uncertainError = null;
      break;
    } catch {
      uncertainError = !write
        ? new ApiError(timedOut ? 'The server did not answer in time. Check your internet connection, then try again.' : 'Could not reach the server. Check your internet connection, then try again.', false, false)
        : new ApiError(!canReplay
          ? 'Could not confirm the server result. Check the invoice or ledger before trying again; this backend has not confirmed safe retry support.'
          : 'Could not confirm the server result. Check your connection, then retry the same action.', false, write);
    } finally { if (timer) clearTimeout(timer); }
  }
  if (uncertainError) throw uncertainError;
  if (write && !body.auth && !body.uncertain && !body.retryable && pendingWrites.get(key)?.id === id) {
    try { savePending(key, null); pendingWrites.delete(key); }
    catch {
      // Keep the cart/operation unresolved instead of silently reusing its ID for a later sale.
      if (body.ok) throw new ApiError('Save confirmed, but this device could not record the confirmation. Allow storage, then retry the same action to finish safely.', false, true);
    }
  }
  if (!body.ok) {
    const message = String(body.error || 'Unknown error').replace(/^AUTH:\s*/, '');
    if (body.auth) { setToken(null); onAuthLost(message); }
    if (/^Credit limit reached:/.test(message) && creditHook && payload?.credit_override !== true) {
      const goOn = await creditHook(message);
      if (goOn) return api(action, { ...payload, credit_override: true }, { url });
      const e = new ApiError(message, false, false); e.quiet = true; e.creditLimit = true; throw e; // the dialog said it
    }
    throw new ApiError(message, body.auth, Boolean(body.uncertain || body.retryable));
  }
  if (action === 'ping' || action === 'bootstrap') endpointCapabilities.set(target, body.data?.apiCapabilities?.idempotency === true);
  if ((action === 'login' || action === 'bootstrap') && body.data?.user?.id) {
    const users = stored(PRINCIPALS_KEY);
    users[fingerprint(target)] = body.data.user.id;
    safe(() => localStorage.setItem(PRINCIPALS_KEY, JSON.stringify(users)));
  }
  return body.data;
}

export async function testConnection(url) { return api('ping', {}, { url }); }
