import {shopSalesHistory} from './shop-sales.mjs';
// The super admin panel at admin.<base domain>: one page (admin/index.html) and its JSON API (/admin/api).
// Only signed-in admins (see `karvio admin:password`) can use it; the session lives in an HttpOnly cookie.
import fs from 'node:fs';
import path from 'node:path';
import {Readable} from 'node:stream';
import {randomUUID} from 'node:crypto';
import {encryptedBackupLines} from '../../supabase/functions/karvio-api/drive.mjs';
import {createPool} from './db.mjs';
import {createShop, deleteShop, newOwnerResetKey, newSetupKey, setSetupKey, validSubdomain} from './shops.mjs';
import * as billing from './billing.mjs';
import {serverStatus, diskBackups, shopUsage, shopTables, allDrive} from './insights.mjs';
import {sendSms, runReminders, reminderText, ocsBalance} from './reminders.mjs';
import {newSecret, otpauthUrl} from './totp.mjs';
import {xlsx} from './xlsx.mjs';
import QRCode from 'qrcode';

const PAGE = new URL('../admin/index.html', import.meta.url);
const ASSETS = new URL('../admin/assets/', import.meta.url);
const ASSET_TYPES = {'.png': 'image/png', '.woff2': 'font/woff2', '.svg': 'image/svg+xml'};
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const day = iso => { if (!iso) return ''; const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number); return `${d} ${MONTHS[m - 1]} ${y}`; };
const taka = n => 'Tk ' + Number(n || 0).toLocaleString('en-IN', {maximumFractionDigits: 2});
const COOKIE = 'karvio_admin';
const MAX_BODY = 64 * 1024;

const security = {
  'Cache-Control': 'no-store',
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};
const json = (status, data, extra = {}) => new Response(JSON.stringify(data), {status, headers: {'Content-Type': 'application/json', ...security, ...extra}});
const cookieOf = req => (String(req.headers.get('cookie') || '').split(/;\s*/).find(c => c.startsWith(COOKIE + '=')) || '').slice(COOKIE.length + 1);

export function createAdmin({control, connection = {}, secure = true, onShopsChanged = () => {}, fetchImpl = globalThis.fetch, warmShop = async () => false, closeShop = async () => {}, backupDir, dumpImpl, tenantOf = async () => null}) {
  const backupRoot = () => backupDir || process.env.KARVIO_BACKUP_DIR || '/srv/karvio/backups';
  let page = null;
  const assetCache = new Map();
  const attempts = new Map(); // ip → {n, until}: 8 wrong passwords lock that address for 15 minutes
  const cookie = (token, maxAge) => `${COOKIE}=${token}; HttpOnly; ${secure ? 'Secure; ' : ''}SameSite=Strict; Path=/; Max-Age=${maxAge}`;

  async function action(name, body, who, ip) {
    switch (name) {
      case 'overview': {
        const data = await billing.overview(control);
        const shops = (await control.query('select subdomain, db_name from shops')).rows;
        data.drive = await allDrive(control, shops, {connection, fresh: !!body.fresh}).catch(() => ({}));
        data.backups = await diskBackups(shops).catch(() => ({available: false}));
        data.server = await serverStatus(control).catch(() => null);
        data.trials_new = await billing.countNewTrials(control).catch(() => 0);
        return data;
      }
      case 'shop.detail': {
        const sub = String(body.subdomain || '');
        const shop = (await control.query('select subdomain, name, db_name, status, pause_reason, plan, paid_until::text, phone, note, lifetime, created_at from shops where subdomain=$1', [sub])).rows[0];
        if (!shop) throw new Error('Shop not found');
        const usage = await shopUsage(control, shop, {connection}).catch(e => ({error: 'Could not read this shop: ' + e.message.slice(0, 120)}));
        const backups = await diskBackups([shop]).catch(() => ({available: false}));
        const {db_name: _db, ...pub} = shop;
        const resets = (await control.query(`select created_by, created_at, expires_at, used_at from owner_resets where subdomain=$1 order by id desc limit 5`, [sub])).rows;
        return {shop: pub, usage, payments: await billing.shopPayments(control, sub, 200), reminders: await billing.shopReminders(control, sub), resets,
          nightly: backups.available ? {latest: backups.latest, file: backups.files?.[sub] || null} : null};
      }
      case 'shop.sales_history': {
        const shop = (await control.query('select subdomain, db_name from shops where subdomain=$1', [String(body.subdomain || '')])).rows[0];
        if (!shop) throw new Error('Shop not found');
        return shopSalesHistory(shop, body, {connection});
      }
      case 'shop.invoice_link': {
        // Open one invoice as the shop shows it to its customer (Print, Download PDF): a one-hour link made by the
        // shop's own engine through the server gateway (internal only), so the shop's books stay consistent.
        const shop = (await control.query('select subdomain, db_name from shops where subdomain=$1', [String(body.subdomain || '')])).rows[0];
        if (!shop) throw new Error('Shop not found');
        const t = await tenantOf(shop.subdomain);
        if (!t?.handler?.internal) throw new Error('This shop cannot open invoices right now');
        const r = await t.handler.internal({action: 'admin.invoice_link', payload: {sale_id: String(body.sale_id || '').slice(0, 64)}});
        if (!r.ok) throw new Error(r.error || 'Could not open the invoice');
        console.log(`Admin ${who} opened invoice ${r.data.invoice_no} of ${shop.subdomain}`);
        return r.data;
      }
      case 'shop.db_tables': {
        const shop = (await control.query('select subdomain, db_name from shops where subdomain=$1', [String(body.subdomain || '')])).rows[0];
        if (!shop) throw new Error('Shop not found');
        return shopTables(control, shop, {connection});
      }
      case 'shop.backups': {
        const shop = (await control.query('select subdomain, name, db_name from shops where subdomain=$1', [String(body.subdomain || '')])).rows[0];
        if (!shop) throw new Error('Shop not found');
        return {dumps: await shopDumps(backupRoot(), shop.db_name), restorable: !!(await tenantOf(shop.subdomain))};
      }
      case 'payments.list': return billing.listPayments(control, body);
      case 'server': {
        const shops = (await control.query('select subdomain, name, db_name, status from shops order by name')).rows;
        const [status, disk, drive] = await Promise.all([serverStatus(control), diskBackups(shops), allDrive(control, shops, {connection, fresh: true})]);
        const sizes = Object.fromEntries((await control.query(`select s.subdomain, pg_database_size(s.db_name)::float8 as bytes from shops s`)).rows.map(r => [r.subdomain, r.bytes]));
        return {status, disk, shops: shops.map(s => ({subdomain: s.subdomain, name: s.name, status: s.status, db_bytes: sizes[s.subdomain] || 0,
          nightly: disk.available ? disk.files?.[s.subdomain] || null : null, drive: drive[s.subdomain] || {connected: false}}))};
      }
      case 'sms.settings': return billing.publicTextSettings(control);
      case 'sms.save': await billing.saveTextSettings(control, body.settings || {}); return billing.publicTextSettings(control);
      case 'sms.test': {
        const s = await billing.textSettings(control);
        const msg = String(body.message || '').trim() || 'Test SMS from Karvio admin.';
        const r = await sendSms(s, String(body.phone || ''), msg.slice(0, 480), {fetchImpl});
        return r;
      }
      case 'sms.preview': {
        const s = await billing.textSettings(control);
        const plan = (await control.query('select label, price::float8 as price from plans order by sort limit 1')).rows[0];
        return {message: reminderText({...s, sms_template: body.template || s.sms_template}, {name: 'Star Computer', subdomain: 'starcomputer', paid_until: new Date(Date.now() + 3 * 864e5 + 6 * 3600e3).toISOString().slice(0, 10)}, plan, 3)};
      }
      case 'sms.run': return runReminders(control, {fetchImpl, force: true});
      case 'sms.balance': return ocsBalance(await billing.textSettings(control), {fetchImpl});
      case 'totp.status': return billing.totpStatus(control, who);
      case 'totp.begin': {
        const secret = newSecret();
        await billing.totpBegin(control, who, secret);
        const url = otpauthUrl(secret, who);
        return {secret, url, qr: await QRCode.toString(url, {type: 'svg', margin: 1, errorCorrectionLevel: 'M'})};
      }
      case 'totp.confirm': await billing.totpConfirm(control, who, body.code); return {enabled: true};
      case 'totp.disable': await billing.totpDisable(control, who, body.code); return {enabled: false};
      case 'payments': return billing.shopPayments(control, String(body.subdomain || ''));
      case 'shop.note': {
        const r = await control.query('update shops set note=nullif($2,\'\'), updated_at=now() where subdomain=$1', [String(body.subdomain || ''), String(body.note || '').slice(0, 2000)]);
        if (!r.rowCount) throw new Error('Shop not found');
        return {};
      }
      case 'shop.create': {
        const subdomain = String(body.subdomain || '').trim().toLowerCase();
        if (!validSubdomain(subdomain)) throw new Error('Address: 1-32 lower-case letters, digits or dashes (not www, admin, api…)');
        const shop = await createShop({control, connection, subdomain, name: body.name});
        // Paid at once: the paid months start today. Otherwise the free trial.
        await billing.startSubscription(control, {subdomain, plan: body.plan, phone: body.phone, note: body.note, trial: !(Number(body.amount) > 0)});
        // "Never expire": no end date, never paused for payment, no renewal SMS.
        if (body.lifetime === true) await billing.updateShop(control, {subdomain, lifetime: true});
        let payment = null;
        if (Number(body.amount) > 0) payment = await billing.recordPayment(control, {subdomain, amount: body.amount, method: body.method || 'Cash', plan: body.plan, by: who});
        // Opened from a website trial request: that request is now done.
        if (body.trial_id) await billing.setTrialStatus(control, body.trial_id, 'done', who).catch(() => {});
        onShopsChanged();
        // Before the setup key is shown: the shop's HTTPS certificate (a few seconds, at most half a minute).
        const https_ready = await warmShop(subdomain).catch(() => false);
        return {subdomain, setup_key: shop.setupKey, paid_until: payment?.paid_until, https_ready};
      }
      case 'shop.update': await billing.updateShop(control, body); onShopsChanged(); return {};
      case 'shop.reset_key': return newOwnerResetKey({control, connection, subdomain: String(body.subdomain || ''), by: who});
      case 'shop.delete': {
        // Permanent: the address typed exactly, the admin's password again (and the 2-step code when on).
        const sub = String(body.subdomain || '');
        if (!sub || String(body.confirm || '').trim().toLowerCase() !== sub) throw new Error('Type the shop address exactly to confirm');
        await billing.confirmAdmin(control, who, body.password, body.code);
        const r = await deleteShop({control, subdomain: sub, by: who, ...(backupDir ? {backupDir} : {}), ...(dumpImpl ? {dump: dumpImpl} : {}),
          beforeDrop: async s => { onShopsChanged(); await closeShop(s); }});
        onShopsChanged();
        console.log(`Shop ${sub} deleted by ${who}; last copy: ${r.last_copy}`);
        return r;
      }
      case 'shop.pause': await billing.pauseShop(control, String(body.subdomain || ''), true); onShopsChanged(); return {};
      case 'shop.resume': await billing.pauseShop(control, String(body.subdomain || ''), false); onShopsChanged(); return {};
      case 'shop.setup_key': {
        const shop = (await control.query('select db_name from shops where subdomain=$1', [String(body.subdomain || '')])).rows[0];
        if (!shop) throw new Error('Shop not found');
        const pool = createPool(shop.db_name, {connection, max: 1});
        try { const key = newSetupKey(); await setSetupKey(pool, key); return {setup_key: key}; }
        catch (e) { if (/already has/.test(e.message)) throw new Error('This shop already has its Administrator account. The owner resets passwords from inside the shop.'); throw e; }
        finally { await pool.end(); }
      }
      case 'payment.record': {
        const r = await billing.recordPayment(control, {...body, by: who});
        if (r.resumed) onShopsChanged();
        return r;
      }
      case 'trials.list': return billing.trialRequests(control, {status: body.status || 'new'});
      case 'trials.set': await billing.setTrialStatus(control, body.id, String(body.status || ''), who); return {};
      case 'plans.save': await billing.savePlans(control, body.plans); return {};
      case 'settings.save': await billing.saveSettings(control, body.settings || {}); return {};
      case 'footer.get': return billing.invoiceFooter(control);
      case 'footer.save': return billing.saveInvoiceFooter(control, body.footer || {});
      case 'apps.links': return billing.appLinks(control);
      case 'apps.save': return billing.saveAppLinks(control, body.links || {});
      default: throw new Error('Unknown action');
    }
  }

  async function handle(request) {
    const url = new URL(request.url);
    if (request.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      page ||= fs.readFileSync(PAGE);
      return new Response(page, {headers: {'Content-Type': 'text/html; charset=utf-8', ...security}});
    }
    if (request.method === 'GET' && url.pathname.startsWith('/assets/')) {
      const rel = url.pathname.slice('/assets/'.length);
      if (!/^(fonts\/)?[a-z0-9-]+\.(png|woff2|svg)$/.test(rel)) return json(404, {ok: false});
      if (!assetCache.has(rel)) { try { assetCache.set(rel, fs.readFileSync(new URL(rel, ASSETS))); } catch { return json(404, {ok: false}); } }
      return new Response(assetCache.get(rel), {headers: {'Content-Type': ASSET_TYPES[rel.slice(rel.lastIndexOf('.'))], 'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff'}});
    }
    // Downloads and the printable receipt: signed-in admins only (the cookie is SameSite=Strict).
    if (request.method === 'GET' && (url.pathname.startsWith('/admin/receipt/') || url.pathname === '/admin/payments.xlsx')) {
      const who = await billing.adminSession(control, cookieOf(request));
      if (!who) return new Response('Sign in again', {status: 401, headers: {'Content-Type': 'text/plain; charset=utf-8', ...security}});
      if (url.pathname === '/admin/payments.xlsx') {
        const q = Object.fromEntries(url.searchParams);
        const {rows} = await billing.listPayments(control, {...q, limit: 5000});
        const file = xlsx([
          ['Receipt', 'Payment date', 'Shop', 'Address', 'Amount (Tk)', 'Paid by', 'Plan', 'Months', 'Paid from', 'Paid until', 'Note', 'Recorded by'],
          ...rows.map(p => [p.receipt, p.paid_on, p.deleted ? `${p.shop} (deleted)` : p.shop, p.subdomain, p.amount, p.method, p.plan || '', p.months, p.from_date || '', p.to_date || '', p.note || '', p.recorded_by || '']),
        ], {sheet: 'Payments', widths: [12, 13, 28, 20, 13, 10, 12, 8, 12, 12, 30, 14]});
        const stamp = new Date(Date.now() + 6 * 3600e3).toISOString().slice(0, 10);
        return new Response(file, {headers: {...security, 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': `attachment; filename="karvio-payments-${stamp}.xlsx"`}});
      }
      const p = await billing.paymentReceipt(control, url.pathname.slice('/admin/receipt/'.length));
      if (!p) return new Response('Receipt not found', {status: 404, headers: {'Content-Type': 'text/plain; charset=utf-8', ...security}});
      return new Response(receiptHtml(p, url.host.replace(/^admin\./, '')), {headers: {'Content-Type': 'text/html; charset=utf-8', ...security}});
    }
    // A shop's backup: a nightly / before-update PostgreSQL dump from the server, or a fresh encrypted Karvio backup
    // that the shop's Settings → Database can restore. Signed-in admins only.
    const bk = /^\/admin\/backup\/([a-z0-9-]{1,40})\/(dump\/([A-Za-z0-9._-]{1,80})|karvio)$/.exec(url.pathname);
    if (request.method === 'GET' && bk) {
      const plain = (status, text) => new Response(text, {status, headers: {'Content-Type': 'text/plain; charset=utf-8', ...security}});
      const who = await billing.adminSession(control, cookieOf(request));
      if (!who) return plain(401, 'Sign in again');
      const shop = (await control.query('select subdomain, name, db_name from shops where subdomain=$1', [bk[1]])).rows[0];
      if (!shop) return plain(404, 'Shop not found');
      if (bk[3]) {
        const set = bk[3];
        if (!validDumpSet(set)) return plain(404, 'Backup not found');
        const file = path.join(backupRoot(), set, `${shop.db_name}.dump`);
        let st; try { st = await fs.promises.stat(file); } catch { return plain(404, 'Backup not found'); }
        if (!st.isFile()) return plain(404, 'Backup not found');
        console.log(`Admin ${who} downloaded the ${set} database copy of ${shop.subdomain}`);
        return new Response(Readable.toWeb(fs.createReadStream(file)), {headers: {...security, 'Content-Type': 'application/octet-stream', 'Content-Length': String(st.size),
          'Content-Disposition': `attachment; filename="${shop.subdomain}-${set}.dump"`, 'Cache-Control': 'no-store'}});
      }
      const t = await tenantOf(shop.subdomain);
      if (!t) return plain(503, 'This shop cannot make a backup right now');
      let key, job;
      try {
        key = await t.backupKey();
        if (!key) return plain(503, 'The server backup key is not available yet. Try again in a minute.');
        job = await t.rpc('karvio_drive_export_begin', {request_key: `admin-${new Date().toISOString().slice(0, 10)}-${randomUUID()}`});
      } catch (e) { return plain(500, 'Could not start the backup: ' + String(e?.message || e).slice(0, 200)); }
      const lines = encryptedBackupLines(t.rpc, key, job);
      const enc = new TextEncoder();
      let closed = false;
      const close = async (ok) => { if (closed) return; closed = true; await t.rpc('karvio_drive_export_close', {job_id: job.job_id, uploaded: ok}).catch(() => {}); };
      const body = new ReadableStream({
        async pull(ctrl) {
          try {
            const {value, done} = await lines.next();
            if (done) { await close(true); ctrl.close(); } else ctrl.enqueue(enc.encode(value));
          } catch (e) { await close(false); ctrl.error(e); }
        },
        async cancel() { await lines.return?.(); await close(false); }
      });
      const d = new Date(Date.now() + 6 * 3600e3).toISOString(), slug = String(shop.name || shop.subdomain).replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '') || shop.subdomain;
      console.log(`Admin ${who} downloaded a Karvio backup of ${shop.subdomain}`);
      return new Response(body, {headers: {...security, 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store',
        'Content-Disposition': `attachment; filename="Karvio-backup-${slug}-${d.slice(0, 10)}-${d.slice(11, 16).replace(':', '')}.karvio"`}});
    }
    if (url.pathname !== '/admin/api') return json(404, {ok: false, error: 'Not found'});
    if (request.method !== 'POST') return json(405, {ok: false, error: 'POST only'});
    // Only this page may call the API: a custom header, JSON, and (when sent) our own origin.
    const origin = request.headers.get('origin');
    if (request.headers.get('x-karvio-admin') !== '1' || !/application\/json/.test(request.headers.get('content-type') || '') ||
        (origin && new URL(origin).host !== (request.headers.get('host') || url.host))) return json(403, {ok: false, error: 'Forbidden'});
    const text = await request.text();
    if (text.length > MAX_BODY) return json(413, {ok: false, error: 'Too large'});
    let body; try { body = JSON.parse(text || '{}'); } catch { return json(400, {ok: false, error: 'Bad request'}); }
    const ip = String(request.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'local';
    const name = String(body.action || '');

    if (name === 'login') {
      const a = attempts.get(ip);
      if (a && a.until > Date.now() && a.n >= 8) return json(429, {ok: false, error: 'Too many tries. Wait 15 minutes.'});
      const s = await billing.adminLogin(control, body.username, body.password, body.code);
      if (!s || s.wrong_code) {
        const cur = a && a.until > Date.now() ? a : {n: 0, until: Date.now() + 15 * 60000};
        cur.n++; attempts.set(ip, cur);
        if (!s) return json(401, {ok: false, error: 'Wrong username or password'});
      }
      if (s.need_code) return json(401, {ok: false, need_code: true, error: s.wrong_code ? 'That code is not right. Use the newest code from your authenticator app.' : 'Enter the 6-digit code from your authenticator app'});
      attempts.delete(ip);
      return json(200, {ok: true, data: {username: s.username}}, {'Set-Cookie': cookie(s.token, 12 * 3600)});
    }
    const token = cookieOf(request);
    const who = await billing.adminSession(control, token);
    if (name === 'logout') { await billing.adminLogout(control, token); return json(200, {ok: true, data: {}}, {'Set-Cookie': cookie('', 0)}); }
    if (name === 'session') return json(200, {ok: true, data: {username: who, has_admin: await billing.hasAdmin(control)}});
    if (!who) return json(401, {ok: false, error: 'Sign in again', auth: true});
    try {
      return json(200, {ok: true, data: await action(name, body, who, ip)});
    } catch (e) {
      const known = e && (e.code === undefined || e.code === 'P0001');
      if (!known) console.error('Admin action failed', name, e.message);
      return json(400, {ok: false, error: known ? e.message : 'That could not be saved. Check the values and try again.'});
    }
  }
  return {handle};
}

function receiptHtml(p, base) {
  const period = p.months ? `${day(p.from_date)} – ${day(p.to_date)}` : '—';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(p.receipt)} · ${esc(p.shop)}</title>
<style>
@font-face{font-family:Manrope;src:url(/assets/fonts/manrope-latin-400-normal.woff2) format('woff2');font-weight:400}
@font-face{font-family:Manrope;src:url(/assets/fonts/manrope-latin-700-normal.woff2) format('woff2');font-weight:700}
@font-face{font-family:'Hind Siliguri';src:url(/assets/fonts/hind-siliguri-bengali-400-normal.woff2) format('woff2');font-weight:400}
@font-face{font-family:'Hind Siliguri';src:url(/assets/fonts/hind-siliguri-bengali-600-normal.woff2) format('woff2');font-weight:600}
*{box-sizing:border-box}body{margin:0;background:#eef2f6;color:#13212f;font:14px/1.5 Manrope,'Hind Siliguri',system-ui,sans-serif}
.page{max-width:640px;margin:24px auto;background:#fff;border:1px solid #d6dee7;border-radius:14px;padding:32px 34px}
.top{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #f2c230;padding-bottom:16px;margin-bottom:20px}
.top img{height:44px}.r{text-align:right}.muted{color:#5d7186}.big{font-size:26px;font-weight:700}
h1{font-size:18px;margin:0 0 2px;letter-spacing:.5px}table{width:100%;border-collapse:collapse;margin:14px 0}
td{padding:9px 0;border-bottom:1px solid #e4e9ef;vertical-align:top}td:first-child{color:#5d7186;width:40%}
.total{background:#f5f8fb;border:1px solid #d6dee7;border-radius:10px;padding:14px 16px;display:flex;justify-content:space-between;align-items:center;margin-top:8px}
.paid{display:inline-block;border:2px solid #15803d;color:#15803d;border-radius:8px;padding:2px 10px;font-weight:700;letter-spacing:1px}
.foot{margin-top:22px;font-size:12px;color:#5d7186;text-align:center}
.bar{max-width:640px;margin:16px auto 0;display:flex;gap:8px;justify-content:flex-end}
.bar button{font:inherit;border:0;border-radius:8px;padding:9px 16px;background:#e0ac0b;color:#1d1500;font-weight:700;cursor:pointer}
@media print{body{background:#fff}.bar{display:none}.page{border:0;margin:0;max-width:none;padding:10mm}}
</style></head><body>
<div class="bar"><button onclick="window.print()">Save as PDF / Print</button></div>
<div class="page">
 <div class="top"><img src="/assets/karvio-logo.png" alt="Karvio"><div class="r"><h1>PAYMENT RECEIPT</h1><div class="muted">${esc(p.receipt)}</div><div class="muted">${esc(day(p.paid_on))}</div></div></div>
 <div class="muted">Received from</div>
 <div style="font-size:17px;font-weight:700">${esc(p.shop)}</div>
 <div class="muted">${esc(p.subdomain)}.${esc(base)}${p.phone ? ' · ' + esc(p.phone) : ''}</div>
 <table>
  <tr><td>Plan</td><td>${esc(p.plan_label || p.plan || '—')}${p.months ? ` (${p.months} month${p.months === 1 ? '' : 's'})` : ''}</td></tr>
  <tr><td>Subscription period</td><td>${esc(period)}</td></tr>
  <tr><td>Paid by</td><td>${esc(p.method)}</td></tr>
  ${p.note ? `<tr><td>Note</td><td>${esc(p.note)}</td></tr>` : ''}
 </table>
 <div class="total"><div><div class="muted">Amount received</div><div class="big">${esc(taka(p.amount))}</div></div><span class="paid">PAID</span></div>
 <div class="foot">Karvio · ${esc(base)} · Thank you for your payment.</div>
</div></body></html>`;
}

/* ---- A shop's PostgreSQL copies on this server: nightly (YYYY-MM-DD) and before each update (pre-update-<release>). ---- */
const validDumpSet = set => /^\d{4}-\d{2}-\d{2}$/.test(set) || /^pre-update-[A-Za-z0-9._-]{1,60}$/.test(set);
async function shopDumps(root, dbName) {
  let names; try { names = await fs.promises.readdir(root); } catch { return []; }
  const out = [];
  for (const set of names.filter(validDumpSet)) {
    try {
      const st = await fs.promises.stat(path.join(root, set, `${dbName}.dump`));
      if (st.isFile()) out.push({set, kind: set.startsWith('pre-update-') ? 'pre_update' : 'nightly', bytes: st.size, at: st.mtime.toISOString()});
    } catch { /* this shop has no copy in that set */ }
  }
  return out.sort((a, b) => b.at.localeCompare(a.at));
}
