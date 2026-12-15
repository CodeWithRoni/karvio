// The Karvio server for one VPS: every shop at <shop>.<base domain>, each with its own PostgreSQL database,
// all served by the same Karvio API code that runs on Supabase (handler.mjs), plus the jobs pg_cron and
// pg_net run there (see compat.sql). Caddy in front terminates HTTPS and serves the web app.
import {createHandler, logRequest} from '../../supabase/functions/karvio-api/handler.mjs';
import {dispatchSms} from '../../supabase/functions/karvio-api/sms.mjs';
import {driveCallback} from '../../supabase/functions/karvio-api/drive.mjs';
import {keyResolver} from '../../supabase/functions/karvio-api/backupCrypto.mjs';
import {createPool, rpcFor} from './db.mjs';
import {parseCron} from './cron.mjs';
import {createAdmin} from './admin.mjs';
import {createSite} from './site.mjs';
import {warmCertificate} from './tlswarm.mjs';
import {ownerResetStore} from './shops.mjs';
import {invoiceFooter, pauseExpired, subscriptionOf} from './billing.mjs';
import {runReminders} from './reminders.mjs';

const CORS = {'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Vary': 'Origin'};
/** Who may call a shop's API from a browser: the Karvio sites themselves, the Android app (https://localhost),
 *  the iPhone app (capacitor://localhost) and the desktop app (a file page, which sends Origin "null"). */
export function allowedOrigin(origin, base, scheme = 'https') {
  const o = String(origin || '').toLowerCase();
  if (!o) return '';
  if (o === 'null' || o === 'https://localhost' || o === 'capacitor://localhost') return origin;
  if (!base) return '';
  const m = /^([a-z]+):\/\/([a-z0-9.-]+)(:\d+)?$/.exec(o);
  if (!m || (m[1] !== 'https' && !(scheme === 'http' && m[1] === 'http'))) return '';
  return m[2] === base || m[2].endsWith('.' + base) ? origin : '';
}
const json = (status, data) => new Response(JSON.stringify(data), {status, headers: {'Content-Type': 'application/json', 'Cache-Control': 'no-store'}});

/**
 * createApp({control, connection, baseDomain, backupKeyEnv, fetch, devShop, log})
 *  handle(Request) → Response   for /api, /healthz and /internal/tls-allowed
 *  tick(date)                   runs due cron jobs and queued calls of every active shop (call once a minute)
 *  close()                      waits for background work and closes every pool
 */
export function createApp({control, connection = {}, baseDomain, backupKeyEnv = '', fetch: fetchImpl = globalThis.fetch, devShop = '', log = logRequest, scheme = 'https', poolSize = 3, warmCertificates = false, backupDir, dumpImpl}) {
  const base = String(baseDomain || '').toLowerCase();
  const tenants = new Map(); // subdomain → tenant
  const pending = new Set();
  const track = work => { const p = Promise.resolve(work).catch(e => console.error('Background work failed', e?.message)); pending.add(p); p.finally(() => pending.delete(p)); return p; };
  let shops = new Map(), loadedAt = 0, loading = null;
  const admin = createAdmin({control, connection, secure: scheme === 'https', fetchImpl, onShopsChanged: () => { loadedAt = 0; },
    // A new shop's certificate is made now, so its first visitor does not wait for it.
    warmShop: warmCertificates && base ? sub => warmCertificate(`${sub}.${base}`) : async () => false,
    // A deleted shop: the server lets go of its database before it is dropped.
    closeShop: async sub => { const t = tenants.get(sub); tenants.delete(sub); shops.delete(sub); if (t) await t.pool.end().catch(() => {}); },
    backupDir, dumpImpl,
    // A shop's own encrypted backup made from the admin panel uses the same database connection as its app.
    tenantOf: async sub => { const s = (await loadShops(true)).get(sub); return s ? tenantFor(s) : null; }});

  const site = createSite({control});

  async function loadShops(force = false) {
    if (!force && Date.now() - loadedAt < 30000) return shops;
    loading ||= control.query('select subdomain, name, db_name, status, pause_reason, user_limit from shops').then(r => {
      shops = new Map(r.rows.map(s => [s.subdomain, s])); loadedAt = Date.now(); return shops;
    }).finally(() => { loading = null; });
    return loading;
  }

  function tenantFor(shop) {
    let t = tenants.get(shop.subdomain);
    if (t && t.db_name === shop.db_name) return t;
    const pool = createPool(shop.db_name, {connection, max: poolSize});
    const rpc = rpcFor(pool);
    const apiUrl = `${scheme}://${shop.subdomain}.${base}/api`;
    const backupKey = keyResolver(rpc, backupKeyEnv);
    // The owner enters their own Google keys in Settings → Database; the redirect address is this shop's /api.
    const drive = {clientId: '', clientSecret: '', redirectUri: apiUrl, fetch: fetchImpl};
    const handler = createHandler({rpc, log, backupKey, drive, background: track,
      allowRequest: body => rpc('karvio_request_limit', {session_key: 'tok_' + String(body.token || '').slice(0, 512), action_name: body.action}),
      dispatch: () => track(dispatchSms(rpc)),
      // Customer invoice and quotation links: this shop's own address.
      linkBase: `${scheme}://${shop.subdomain}.${base}/`,
      // The admin panel's limit on active users, read fresh (the shop list is re-read within 30 seconds of a change).
      userLimit: async () => (await loadShops()).get(shop.subdomain)?.user_limit ?? null,
      // Forgotten Administrator password: the one-time key from the admin panel.
      ownerReset: ownerResetStore(pool, {onUsed: () => control.query(`update owner_resets set used_at=now() where id=(select id from owner_resets
        where subdomain=$1 and used_at is null order by id desc limit 1)`, [shop.subdomain]).catch(() => {})})});
    t = {subdomain: shop.subdomain, db_name: shop.db_name, pool, rpc, handler, backupKey, drive, apiUrl, registered: null};
    tenants.set(shop.subdomain, t);
    return t;
  }
  // The scheduler jobs (daily summary, Drive backup) only run once the shop knows its API address.
  // (karvio_register_endpoint only accepts a Supabase address, so the server, as the database owner, writes its own.)
  const ensureRegistered = t => (t.registered ||= t.pool.query(`insert into karvio_private.config(key,value,updated_at) values('edge_endpoint',$1,now())
    on conflict(key) do update set value=excluded.value, updated_at=now() where karvio_private.config.value is distinct from excluded.value`, [t.apiUrl])
    .catch(e => { t.registered = null; throw e; }));

  function subdomainOf(host) {
    const h = String(host || '').toLowerCase().replace(/:\d+$/, '');
    if (devShop && (h === 'localhost' || h === '127.0.0.1')) return devShop;
    if (!base || !h.endsWith('.' + base)) return '';
    const sub = h.slice(0, -(base.length + 1));
    return /^[a-z0-9-]+$/.test(sub) ? sub : '';
  }

  async function handle(request) {
    const url = new URL(request.url);
    if (url.pathname === '/healthz') return json(200, {ok: true});
    // Caddy asks before getting a certificate for a new name: only the main site and real shops.
    if (url.pathname === '/internal/tls-allowed') {
      const domain = String(url.searchParams.get('domain') || '').toLowerCase();
      if (domain === base || domain === 'www.' + base || domain === 'admin.' + base) return json(200, {ok: true});
      const sub = subdomainOf(domain);
      return sub && (await loadShops()).has(sub) ? json(200, {ok: true}) : json(404, {ok: false});
    }
    // Caddy asks before serving a shop's page (forward_auth): a removed or unknown shop gets "not found".
    if (url.pathname === '/internal/shop-known') {
      const sub = subdomainOf(request.headers.get('host') || url.host);
      const known = sub && ((await loadShops()).has(sub) || (await loadShops(true)).has(sub));
      return known ? new Response(null, {status: 204}) : new Response(notFoundPage(base), {status: 404, headers: {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store'}});
    }
    const host = String(request.headers.get('host') || url.host).toLowerCase().replace(/:\d+$/, '');
    // The public website (karvio.bd; Caddy sends www.karvio.bd there).
    if (base && (host === base || host === 'www.' + base)) return site.handle(request);
    const sub = subdomainOf(request.headers.get('host') || url.host);
    if (sub === 'admin') return admin.handle(request);
    // The shop's own users see "renew soon" from this; it says nothing beyond the dates.
    if (url.pathname === '/api/subscription' && request.method === 'GET') {
      const known = sub && (await loadShops()).get(sub);
      // The desktop and mobile apps ask from their own origin.
      const res = known ? json(200, {ok: true, data: await subscriptionOf(control, sub)}) : json(404, {ok: false});
      const ok = allowedOrigin(request.headers.get('origin'), base, scheme);
      if (ok) res.headers.set('Access-Control-Allow-Origin', ok);
      res.headers.set('Vary', 'Origin');
      return res;
    }
    // What every shop shows the same way, set by the super admin: the line at the bottom of the business invoice.
    if (url.pathname === '/api/platform' && request.method === 'GET') {
      const known = sub && (await loadShops()).get(sub);
      const res = known ? json(200, {ok: true, data: {invoice_footer: await invoiceFooter(control)}}) : json(404, {ok: false});
      const ok = allowedOrigin(request.headers.get('origin'), base, scheme);
      if (ok) res.headers.set('Access-Control-Allow-Origin', ok);
      res.headers.set('Vary', 'Origin');
      return res;
    }
    if (url.pathname !== '/api' && url.pathname !== '/api/') return json(404, {ok: false, error: 'Not found'});
    let shop = sub ? (await loadShops()).get(sub) : null;
    if (sub && !shop) shop = (await loadShops(true)).get(sub); // a shop created a moment ago
    // The desktop and mobile apps call from their own origin, so these answers carry CORS headers too.
    const origin = allowedOrigin(request.headers.get('origin'), base, scheme);
    const withCors = res => {
      for (const [k, v] of Object.entries(CORS)) res.headers.set(k, v);
      if (origin) res.headers.set('Access-Control-Allow-Origin', origin); else res.headers.delete('Access-Control-Allow-Origin');
      return res;
    };
    if (!shop) return withCors(json(404, {ok: false, error: 'Unknown shop address'}));
    if (request.method === 'OPTIONS') return withCors(new Response(null, {status: 204, headers: {'Cache-Control': 'no-store'}}));
    if (shop.status !== 'active') return withCors(json(403, {ok: false, error: shop.pause_reason === 'expired'
      ? 'Your Karvio subscription has ended. Renew it to continue; your data is safe.'
      : 'This shop is paused. Contact Karvio support.'}));
    const t = tenantFor(shop);
    track(ensureRegistered(t));
    // The Google sign-in window comes back here with ?code=…&state=….
    if (request.method === 'GET' && url.searchParams.has('state')) return driveCallback(url, t.rpc, {...t.drive, backupKey: await t.backupKey()});
    return withCors(await t.handler(request));
  }

  /** One scheduler minute: each active shop's due jobs, then the calls they queued (pg_net's part). */
  async function tick(date = new Date()) {
    try {
      const paused = await pauseExpired(control);
      if (paused.length) console.log('Paused for non-payment:', paused.join(', '));
    } catch (e) { console.error('Expiry check failed', e.message); }
    try {
      const r = await runReminders(control, {now: date, fetchImpl});
      if (r.sent?.length) console.log('Renewal SMS:', r.sent.map(x => `${x.subdomain} (${x.days}d): ${x.status}`).join(', '));
    } catch (e) { console.error('Renewal SMS failed', e.message); }
    const list = [...(await loadShops(true)).values()].filter(s => s.status === 'active');
    for (const shop of list) {
      const t = tenantFor(shop);
      try {
        await ensureRegistered(t);
        const jobs = (await t.pool.query('select jobname, schedule, command from cron.job order by jobname')).rows;
        for (const job of jobs) {
          let due = false;
          try { due = parseCron(job.schedule).matches(date); } catch { console.error('Bad schedule', shop.subdomain, job.jobname); }
          if (!due) continue;
          try { await t.pool.query(job.command); }
          catch (e) { console.error('Scheduled job failed', shop.subdomain, job.jobname, e.message?.slice(0, 200)); }
        }
        await drainCalls(t);
      } catch (e) { console.error('Scheduler failed for shop', shop.subdomain, e.message?.slice(0, 200)); }
    }
  }
  async function drainCalls(t) {
    for (let round = 0; round < 10; round++) {
      const calls = (await t.pool.query(`update net.calls set done_at=now() where id in
        (select id from net.calls where done_at is null order by id limit 20 for update skip locked) returning id, body`)).rows;
      if (!calls.length) break;
      for (const call of calls) {
        const res = await t.handler(new Request(t.apiUrl, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(call.body || {})}));
        await res.text().catch(() => {});
      }
    }
    await t.pool.query(`delete from net.calls where done_at < now() - interval '2 days'`);
  }

  async function close() {
    await Promise.allSettled([...pending]);
    await Promise.allSettled([...tenants.values()].map(t => t.pool.end()));
  }

  return {handle, tick, close, loadShops, tenants, pending, admin, site};
}

const notFoundPage = base => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>Shop not found · Karvio</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0f1d2b;color:#e6edf4;font:16px/1.6 system-ui,-apple-system,'Segoe UI',sans-serif}
main{max-width:420px;padding:32px 24px;text-align:center}h1{font-size:22px;margin:0 0 8px}p{color:#8ea3b8;margin:0 0 22px}
a{display:inline-block;background:#f2c230;color:#1d1500;text-decoration:none;font-weight:700;padding:10px 18px;border-radius:10px}</style></head>
<body><main><h1>This shop does not exist</h1><p>Check the address, or ask the shop for its Karvio link.<br>এই ঠিকানায় কোনো দোকান নেই। ঠিকানাটা আবার দেখুন।</p>${base ? `<a href="https://${base}/">Go to ${base}</a>` : ''}</main></body></html>`;
