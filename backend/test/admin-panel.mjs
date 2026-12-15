// Super admin panel (server/admin): sign-in, shops, plans, payments, automatic pause for non-payment and the
// shop's own "renew soon" notice — against a real PostgreSQL. Skips like node-server.mjs when there is none.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';

let pg;
try { pg = createRequire(new URL('../../server/package.json', import.meta.url))('pg'); }
catch { console.log('Admin panel: server packages not installed, skipped'); process.exit(0); }
const control = new pg.Pool({database: process.env.KARVIO_CONTROL_DB || 'karvio_control', max: 3});
try { await control.query('select 1'); }
catch { console.log('Admin panel: no PostgreSQL login, skipped'); await control.end().catch(() => {}); process.exit(0); }

const {createApp} = await import('../../server/lib/app.mjs');
const {initControl} = await import('../../server/lib/shops.mjs');
const billing = await import('../../server/lib/billing.mjs');

const run = Math.random().toString(36).slice(2, 7);
const BASE = 'karvio.test', ADMIN = `admin.${BASE}`, USER = `boss${run}`, PW = 'super-secret-pass-1';
const SHOP = `a${run}`, SHOP2 = `b${run}`, SHOP3 = `c${run}`, SHOP4 = `d${run}`, PASSWORD = 'owner-password-123';
await initControl(control);
await initControl(control); // twice: every step is safe to repeat
// A fake SMS gateway: records what it was asked to send.
const smsSent = [];
// A fake OneCodeSoft (Bulk SMS API v3): POST JSON with a bearer key; HTTP 200 with status "error" when it fails.
const ocsCalls = [];
const ocsFetch = async (u, init = {}) => {
  const auth = init.headers?.Authorization || '';
  ocsCalls.push({path: u.pathname, method: init.method, auth, type: init.headers?.['Content-Type'], body: init.body ? JSON.parse(init.body) : null});
  if (auth !== 'Bearer ocs-key-1') return Response.json({status: 'error', message: 'Unauthenticated.'}, {status: 401});
  if (u.pathname === '/api/v3/balance') return Response.json({status: 'success', data: {balance: '120.50', estimate_sms: 344}});
  if (u.pathname !== '/api/v3/send-sms') return new Response('not found', {status: 404});
  const b = JSON.parse(init.body);
  if (b.number === '8801700000009') return Response.json({status: 'error', message: 'Insufficient balance. Required 0.70, available 0.35.'});
  if (b.number === '8801700000008') return Response.json({status: 'success', data: {results: [{to: b.number, status: 'blocked'}]}});
  return Response.json({status: 'success', message: 'SMS request processed.', data: {results: [{to: b.number, status: 'sent'}]}});
};
const fakeFetch = async (url, init) => { const u = new URL(url); if (u.hostname === 'sms-ocs.example.com') return ocsFetch(u, init); if (u.hostname === 'sms.example.com') { smsSent.push(Object.fromEntries(u.searchParams)); return new Response(u.searchParams.get('contacts') === '8801700000009' ? '1007' : 'SMS SUBMITTED'); } return globalThis.fetch(url); };
const BACKUPS = (await import('node:fs')).mkdtempSync((await import('node:path')).join((await import('node:os')).tmpdir(), 'karvio-bk-'));
const app = createApp({control, baseDomain: BASE, log: () => {}, fetch: fakeFetch, backupDir: BACKUPS});
const {codeAt, stepOf} = await import('../../server/lib/totp.mjs');
const {smsNumber, parseDays, fill} = await import('../../server/lib/reminders.mjs');
const today = (await control.query(`select (now() at time zone 'Asia/Dhaka')::date::text d`)).rows[0].d;
const plusDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const plusMonths = (d, n) => { const [y, m, dd] = d.split('-').map(Number); const t = new Date(Date.UTC(y, m - 1 + n, dd)); if (t.getUTCDate() !== dd) t.setUTCDate(0); return t.toISOString().slice(0, 10); };

let cookie = '';
const admin = async (action, data = {}, {headers = {}, raw = false} = {}) => {
  const res = await app.handle(new Request(`https://${ADMIN}/admin/api`, {method: 'POST',
    headers: {Host: ADMIN, 'Content-Type': 'application/json', 'X-Karvio-Admin': '1', Cookie: cookie, 'X-Forwarded-For': '203.0.113.9', ...headers},
    body: JSON.stringify({action, ...data})}));
  if (raw) return res;
  const j = await res.json();
  if (!j.ok) throw Object.assign(new Error(j.error), {status: res.status});
  return j.data;
};
const shopCall = async (sub, action, payload = {}, token = '') => {
  const res = await app.handle(new Request(`https://${sub}.${BASE}/api`, {method: 'POST', headers: {Host: `${sub}.${BASE}`, 'Content-Type': 'application/json'},
    body: JSON.stringify({action, payload, token, request_id: crypto.randomUUID()})}));
  return {status: res.status, ...(await res.json())};
};

try {
  // ---- The page and its protection.
  const page = await app.handle(new Request(`https://${ADMIN}/`, {headers: {Host: ADMIN}}));
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.match(await page.text(), /Karvio admin/);
  assert.equal((await app.handle(new Request(`http://127.0.0.1/internal/tls-allowed?domain=${ADMIN}`))).status, 200, 'admin address gets HTTPS');

  // ---- Sign-in.
  await assert.rejects(billing.setAdminPassword(control, USER, 'short'), /at least 10/);
  await billing.setAdminPassword(control, USER, PW);
  assert.equal((await admin('session')).username, null);
  await assert.rejects(admin('overview'), e => e.status === 401);
  await assert.rejects(admin('login', {username: USER, password: 'wrong-password'}), e => e.status === 401 && /Wrong/.test(e.message));
  const login = await admin('login', {username: USER, password: PW}, {raw: true});
  assert.equal(login.status, 200);
  const set = login.headers.get('set-cookie');
  assert.match(set, /HttpOnly/); assert.match(set, /Secure/); assert.match(set, /SameSite=Strict/);
  cookie = set.split(';')[0];
  assert.equal((await admin('session')).username, USER);
  // Another site cannot use the session: no custom header, or a foreign origin, is refused.
  assert.equal((await admin('overview', {}, {raw: true, headers: {'X-Karvio-Admin': ''}})).status, 403);
  assert.equal((await admin('overview', {}, {raw: true, headers: {Origin: 'https://evil.example'}})).status, 403);
  assert.equal((await admin('overview', {}, {raw: true, headers: {Origin: `https://${ADMIN}`}})).status, 200);
  // Repeated wrong passwords from one address are locked out, even with the right one afterwards.
  const ip = {headers: {'X-Forwarded-For': '198.51.100.7'}};
  for (let i = 0; i < 8; i++) await admin('login', {username: USER, password: 'nope-nope-nope'}, {...ip, raw: true});
  assert.equal((await admin('login', {username: USER, password: PW}, {...ip, raw: true})).status, 429);

  // ---- New shop: trial, setup key, the owner can set up.
  await assert.rejects(admin('shop.create', {name: 'X', subdomain: 'admin'}), /Address/);
  await assert.rejects(admin('shop.create', {name: '', subdomain: SHOP}), /name/i);
  const made = await admin('shop.create', {name: 'Shop <b>A</b>', subdomain: SHOP, plan: 'monthly', phone: '01711000000'});
  assert.ok(made.setup_key && made.setup_key.length >= 24);
  let ov = await admin('overview');
  let a = ov.shops.find(s => s.subdomain === SHOP);
  assert.equal(a.paid_until, plusDays(today, ov.settings.trial_days), 'starts with the free trial');
  assert.equal(a.plan, 'monthly'); assert.equal(a.status, 'active'); assert.equal(a.name, 'Shop <b>A</b>');
  assert.equal((await shopCall(SHOP, 'owner.initialize', {name: 'Owner', password: PASSWORD, setup_key: made.setup_key})).ok, true);
  const token = (await shopCall(SHOP, 'login', {username: 'admin', password: PASSWORD})).data.token;
  assert.ok(token);
  await assert.rejects(admin('shop.setup_key', {subdomain: SHOP}), /already has/);
  await assert.rejects(admin('shop.create', {name: 'Again', subdomain: SHOP}), /already exists/);

  // A shop created with its first payment starts paid for the plan's months.
  const made2 = await admin('shop.create', {name: 'Shop B', subdomain: SHOP2, plan: 'yearly', amount: 12000, method: 'bKash'});
  assert.equal(made2.paid_until, plusMonths(today, 12));
  assert.ok((await admin('shop.setup_key', {subdomain: SHOP2})).setup_key, 'a lost setup key can be replaced before set-up');

  // ---- Payments extend from the paid-until date, not from today.
  const trialEnd = a.paid_until;
  await assert.rejects(admin('payment.record', {subdomain: SHOP, amount: 0, method: 'Cash'}), /amount/);
  await assert.rejects(admin('payment.record', {subdomain: SHOP, amount: 100, method: 'Paypal'}), /how it was paid/);
  const p1 = await admin('payment.record', {subdomain: SHOP, amount: '1500', method: 'Nagad', note: 'TX123'});
  assert.equal(p1.paid_until, plusMonths(trialEnd, 1));
  const pays = await admin('payments', {subdomain: SHOP});
  assert.equal(pays.length, 1); assert.equal(pays[0].amount, 1500); assert.equal(pays[0].from_date, trialEnd); assert.equal(pays[0].note, 'TX123');
  ov = await admin('overview');
  assert.ok(ov.totals.month_received >= 13500, 'this month\'s takings include both payments');

  // ---- The shop's Administrator sees "renew soon" only near the end.
  const subInfo = async () => (await (await app.handle(new Request(`https://${SHOP}.${BASE}/api/subscription`, {headers: {Host: `${SHOP}.${BASE}`}}))).json()).data;
  assert.equal((await subInfo()).warn, false);
  await admin('shop.update', {subdomain: SHOP, paid_until: plusDays(today, 3)});
  assert.deepEqual({...(await subInfo())}, {paid_until: plusDays(today, 3), days_left: 3, warn: true, grace_days: ov.settings.grace_days});
  assert.equal((await app.handle(new Request(`https://nope${run}.${BASE}/api/subscription`, {headers: {Host: `nope${run}.${BASE}`}}))).status, 404);

  // ---- Not paid: grace days, then the shop pauses itself; a payment starts it again from today.
  await admin('shop.update', {subdomain: SHOP, paid_until: plusDays(today, -ov.settings.grace_days)});
  await app.tick(new Date());
  assert.equal((await admin('overview')).shops.find(s => s.subdomain === SHOP).status, 'active', 'still inside the grace days');
  await admin('shop.update', {subdomain: SHOP, paid_until: plusDays(today, -ov.settings.grace_days - 1)});
  await app.tick(new Date());
  a = (await admin('overview')).shops.find(s => s.subdomain === SHOP);
  assert.equal(a.status, 'suspended'); assert.equal(a.pause_reason, 'expired');
  const blocked = await shopCall(SHOP, 'bootstrap', {}, token);
  assert.equal(blocked.status, 403); assert.match(blocked.error, /subscription has ended/);
  // The desktop and mobile apps (another origin) can read these answers.
  const appCall = async (host, method = 'POST', origin = 'https://localhost') => app.handle(new Request(`https://${host}/api`, {method, headers: {Host: host, Origin: origin, 'Content-Type': 'text/plain'}, body: method === 'POST' ? '{"action":"ping"}' : undefined}));
  for (const res of [await appCall(`${SHOP}.${BASE}`), await appCall(`nope${run}.${BASE}`), await appCall(`${SHOP}.${BASE}`, 'OPTIONS')]) assert.equal(res.headers.get('access-control-allow-origin'), 'https://localhost');
  assert.equal((await appCall(`${SHOP}.${BASE}`, 'OPTIONS')).status, 204);
  // Only Karvio's own sites and apps get a CORS answer; any other website gets none.
  for (const o of ['capacitor://localhost', 'null', `https://${SHOP}.${BASE}`, `https://${BASE}`]) assert.equal((await appCall(`${SHOP}.${BASE}`, 'POST', o)).headers.get('access-control-allow-origin'), o, o);
  for (const o of ['https://evil.example', `https://${BASE}.evil.example`, `http://${SHOP}.${BASE}`, `https://evil${BASE}`]) assert.equal((await appCall(`${SHOP}.${BASE}`, 'POST', o)).headers.get('access-control-allow-origin'), null, o);
  assert.equal((await app.handle(new Request(`https://${SHOP}.${BASE}/api/subscription`, {headers: {Host: `${SHOP}.${BASE}`, Origin: 'https://localhost'}}))).headers.get('access-control-allow-origin'), 'https://localhost');
  assert.equal((await app.handle(new Request(`https://${SHOP}.${BASE}/api/subscription`, {headers: {Host: `${SHOP}.${BASE}`, Origin: 'https://evil.example'}}))).headers.get('access-control-allow-origin'), null);
  const p2 = await admin('payment.record', {subdomain: SHOP, amount: 7500, method: 'Bank', plan: 'half-yearly'});
  assert.equal(p2.resumed, true); assert.equal(p2.paid_until, plusMonths(today, 6));
  a = (await admin('overview')).shops.find(s => s.subdomain === SHOP);
  assert.equal(a.status, 'active'); assert.equal(a.plan, 'half-yearly');
  assert.equal((await shopCall(SHOP, 'bootstrap', {}, token)).ok, true, 'the shop works again at once, same sign-in');

  // ---- Forgotten Administrator password: a one-time reset key from the admin panel.
  await assert.rejects(admin('shop.reset_key', {subdomain: SHOP2}), /no Administrator account yet/);
  assert.equal((await shopCall(SHOP, 'owner.reset_password', {new_password: 'sneaky-password-1'})).error, 'Unknown action: owner.reset_password', 'the inner step is never reachable directly');
  assert.match((await shopCall(SHOP, 'owner.reset', {reset_key: 'nothing-yet', new_password: 'new-owner-password-1'})).error, /wrong, already used or expired/);
  const rk1 = await admin('shop.reset_key', {subdomain: SHOP});
  const rk = await admin('shop.reset_key', {subdomain: SHOP});
  assert.ok(rk.reset_key.length >= 24 && Date.parse(rk.expires_at) > Date.now() + 23 * 3600e3);
  assert.match((await shopCall(SHOP, 'owner.reset', {reset_key: rk1.reset_key, new_password: 'new-owner-password-1'})).error, /wrong/, 'a new key cancels the old one');
  assert.match((await shopCall(SHOP, 'owner.reset', {reset_key: rk.reset_key, new_password: 'short'})).error, /at least 12/);
  assert.match((await shopCall(SHOP, 'owner.reset', {reset_key: rk.reset_key + 'x', new_password: 'new-owner-password-1'})).error, /wrong/);
  let det = await admin('shop.detail', {subdomain: SHOP});
  assert.equal(det.resets[0].created_by, USER); assert.equal(det.resets[0].used_at, null);
  const NEWPW = 'new-owner-password-1';
  assert.equal((await shopCall(SHOP, 'owner.reset', {reset_key: ` ${rk.reset_key} `, new_password: NEWPW})).ok, true);
  assert.equal((await shopCall(SHOP, 'bootstrap', {}, token)).ok, false, 'every device is signed out');
  assert.equal((await shopCall(SHOP, 'login', {username: 'admin', password: PASSWORD})).ok, false, 'the old password no longer works');
  const token2 = (await shopCall(SHOP, 'login', {username: 'admin', password: NEWPW})).data?.token;
  assert.ok(token2, 'the new password works');
  assert.equal((await shopCall(SHOP, 'bootstrap', {}, token2)).ok, true);
  assert.match((await shopCall(SHOP, 'owner.reset', {reset_key: rk.reset_key, new_password: 'another-password-22'})).error, /wrong, already used/, 'a key works once');
  det = await admin('shop.detail', {subdomain: SHOP});
  assert.ok(det.resets[0].used_at, 'the admin panel shows it was used');
  // Database space: tables with rows and size, plus the fixed PostgreSQL part; total = system + tables.
  const space = await admin('shop.db_tables', {subdomain: SHOP});
  assert.ok(space.total > 0 && space.system > 0 && space.tables > 0, 'database space has a total, a system part and tables');
  assert.ok(Math.abs(space.total - space.system - space.tables) < 1, 'the parts add up');
  const usersRow = space.list.find(r => r.schema === 'public' && r.name === 'Users');
  assert.ok(usersRow && usersRow.rows >= 1 && usersRow.bytes > 0, 'Users table: exact rows and size');
  assert.ok(space.list.every((r, i, a) => !i || a[i - 1].bytes >= r.bytes), 'biggest tables first');
  assert.match(await admin('shop.db_tables', {subdomain: 'no-such-shop'}).then(() => '', e => e.message), /Shop not found/);
  // Backups: the server's PostgreSQL copies (nightly / before an update) and a fresh Karvio backup; signed-in admins only.
  {
    const fsm = await import('node:fs'), pth = await import('node:path');
    const dbName = (await control.query('select db_name from shops where subdomain=$1', [SHOP])).rows[0].db_name;
    for (const [set, text] of [['2026-12-01', 'PGDMP-nightly'], ['pre-update-20261201000000-abc1234', 'PGDMP-pre']]) {
      fsm.mkdirSync(pth.join(BACKUPS, set), {recursive: true}); fsm.writeFileSync(pth.join(BACKUPS, set, dbName + '.dump'), text);
    }
    const list = await admin('shop.backups', {subdomain: SHOP});
    assert.deepEqual(list.dumps.map(d => d.set).sort(), ['2026-12-01', 'pre-update-20261201000000-abc1234'], 'both copies of this shop are listed');
    assert.deepEqual(list.dumps.map(d => d.kind).sort(), ['nightly', 'pre_update']);
    assert.equal(list.restorable, true);
    const dl = (p, withCookie = true) => app.handle(new Request(`https://${ADMIN}${p}`, {headers: {Host: ADMIN, ...(withCookie ? {Cookie: cookie} : {})}}));
    let r = await dl(`/admin/backup/${SHOP}/dump/2026-12-01`);
    assert.equal(r.status, 200); assert.equal(await r.text(), 'PGDMP-nightly'); assert.match(r.headers.get('content-disposition'), new RegExp(`${SHOP}-2026-12-01\\.dump`));
    assert.equal((await dl(`/admin/backup/${SHOP}/dump/2026-12-01`, false)).status, 401, 'no download without signing in');
    assert.equal((await dl(`/admin/backup/${SHOP}/dump/2020-01-01`)).status, 404);
    assert.equal((await dl(`/admin/backup/${SHOP}/dump/..%2F..%2Fetc`)).status, 404, 'no path outside the backups');
    assert.equal((await dl(`/admin/backup/no-such-shop/dump/2026-12-01`)).status, 404);
    r = await dl(`/admin/backup/${SHOP}/karvio`);
    assert.equal(r.status, 200, 'a fresh Karvio backup: ' + r.status);
    assert.match(r.headers.get('content-disposition'), /\.karvio"/);
    const lines = (await r.text()).trim().split('\n');
    assert.equal(JSON.parse(lines[0]).format, 'Karvio streaming backup');
    assert.ok(JSON.parse(lines[0]).encryption, 'the Karvio backup is encrypted');
    assert.equal(JSON.parse(lines.at(-1)).kind, 'end');
    assert.equal((await dl(`/admin/backup/${SHOP}/karvio`, false)).status, 401);
  }
  // An expired key does not work.
  const rk3 = await admin('shop.reset_key', {subdomain: SHOP});
  const dbA = (await control.query('select db_name from shops where subdomain=$1', [SHOP])).rows[0].db_name;
  const {createPool: cp} = await import('../../server/lib/db.mjs');
  const shopPool = cp(dbA, {max: 1});
  await shopPool.query(`update karvio_private.config set value=jsonb_set(value::jsonb, '{expires}', to_jsonb(1))::text where key='owner_reset'`);
  await shopPool.end();
  assert.match((await shopCall(SHOP, 'owner.reset', {reset_key: rk3.reset_key, new_password: 'another-password-22'})).error, /expired/);
  assert.equal((await shopCall(SHOP, 'login', {username: 'admin', password: NEWPW})).ok, true, 'still the password the owner chose');

  // ---- Customer links (invoice, quotation) open on the shop's own address, never a GitHub page.
  const tk3 = (await shopCall(SHOP, 'login', {username: 'admin', password: NEWPW})).data.token;
  const sq = async (action, payload) => { const r = await shopCall(SHOP, action, payload, tk3); assert.ok(r.ok, action + ': ' + r.error); return r.data; };
  assert.equal((await shopCall(SHOP, 'ping')).data.linkBase, `https://${SHOP}.${BASE}/`, 'the app learns the shop address');
  const bootA = await sq('bootstrap', {}), cashA = bootA.accounts.find(x => x.type === 'cash').id;
  const supA = await sq('supplier.save', {name: 'S'}), prodA = await sq('product.save', {name: 'Mouse', sale_price: 550});
  await sq('purchase.create', {supplier_id: supA.id, items: [{product_id: prodA.id, qty: 5, cost: 400}], payments: []});
  const custA = await sq('customer.save', {name: 'Rahim', phones: ['01711000999']});
  const saleA = await sq('sale.create', {customer_id: custA.id, items: [{product_id: prodA.id, qty: 1, price: 550}], payments: [{account_id: cashA, amount: 550}], send_sms: false});
  let linkA = await sq('sale.link', {id: saleA.sale.id});
  assert.ok(linkA.url.startsWith(`https://${SHOP}.${BASE}/i/`), linkA.url);
  await sq('settings.save', {values: {invoice_link_base: 'https://codewithroni.github.io/karvio/'}});
  linkA = await sq('sale.link', {id: saleA.sale.id});
  assert.ok(linkA.url.startsWith(`https://${SHOP}.${BASE}/i/`), 'an old GitHub address in Settings is not used');
  assert.equal((await shopCall(SHOP, 'invoice.public', {token: linkA.url.split('/i/')[1]})).data.sale.invoice_no, saleA.sale.invoice_no, 'the link opens on the shop');
  // Admin panel → Sales History: purchase cost and profit; an invoice opens through a one-hour link made by the shop itself.
  const hist = await admin('shop.sales_history', {subdomain: SHOP});
  const rowA = hist.rows.find(r => r.id === saleA.sale.id);
  assert.deepEqual([rowA.cost, rowA.profit, hist.totals.cost, hist.totals.profit], [400, 150, 400, 150], 'cost and profit per invoice and in total');
  const adminLink = await admin('shop.invoice_link', {subdomain: SHOP, sale_id: saleA.sale.id});
  assert.ok(adminLink.url.startsWith(`https://${SHOP}.${BASE}/i/`) && adminLink.minutes === 60, adminLink.url);
  const pub = await shopCall(SHOP, 'invoice.public', {token: adminLink.url.split('/i/')[1]});
  assert.equal(pub.data.sale.invoice_no, saleA.sale.invoice_no, 'the admin link opens the shop invoice');
  assert.ok(pub.data.expires_at > new Date().toISOString().slice(0, 10) && !String(pub.data.expires_at).startsWith('9999'), 'a short-lived link');
  await assert.rejects(admin('shop.invoice_link', {subdomain: SHOP, sale_id: 'nope'}), /Invoice not found/);
  assert.equal((await shopCall(SHOP, 'admin.invoice_link', {sale_id: saleA.sale.id}, tk3)).ok, false, 'a browser cannot ask for it');
  // Users allowed: set in the admin panel, enforced by the shop; a lower limit removes nobody.
  const ulBefore = (await shopCall(SHOP, 'users.limit', {}, tk3)).data;
  assert.equal(ulBefore.limit, null, 'no limit by default');
  await admin('shop.update', {subdomain: SHOP, user_limit: ulBefore.active});
  assert.equal((await admin('overview')).shops.find(x => x.subdomain === SHOP).user_limit, ulBefore.active, 'kept in the shop list');
  assert.deepEqual((await shopCall(SHOP, 'users.limit', {}, tk3)).data, {limit: ulBefore.active, active: ulBefore.active}, 'the shop sees it at once');
  const extra = {name: 'Limit Extra', username: 'limitextra', password: 'limit-extra-pass-1', role: 'sales', active: true};
  assert.match((await shopCall(SHOP, 'user.save', extra, tk3)).error || '', /User limit reached/, 'no room: refused');
  await assert.rejects(admin('shop.update', {subdomain: SHOP, user_limit: 0.5}), /whole number/);
  await admin('shop.update', {subdomain: SHOP, user_limit: null});
  const ulAdded = await shopCall(SHOP, 'user.save', extra, tk3);
  assert.equal(ulAdded.ok, true, 'Unlimited again: added');
  assert.equal((await shopCall(SHOP, 'user.delete', {id: ulAdded.data.id, password: NEWPW}, tk3)).ok, true, 'and removed again (never used)');

  // A manual pause stays until you resume it, whatever is paid.
  await admin('shop.pause', {subdomain: SHOP2});
  await admin('payment.record', {subdomain: SHOP2, amount: 100, method: 'Cash', months: 0});
  assert.equal((await admin('overview')).shops.find(s => s.subdomain === SHOP2).status, 'suspended');
  assert.equal((await shopCall(SHOP2, 'login', {username: 'admin', password: 'x'})).status, 403);
  await admin('shop.resume', {subdomain: SHOP2});
  assert.notEqual((await shopCall(SHOP2, 'login', {username: 'admin', password: 'x'})).status, 403);

  // ---- Plans and settings.
  const plans = (await admin('overview')).plans;
  await assert.rejects(admin('plans.save', {plans: [{...plans[0], months: 0}]}), /1-60 months/);
  await admin('plans.save', {plans: plans.map(p => p.code === 'monthly' ? {...p, price: 1600} : p)});
  await assert.rejects(admin('settings.save', {settings: {grace_days: -1}}), /0 to 60/);
  const before = (await admin('overview')).settings;
  await admin('settings.save', {settings: {warn_days: 10}});
  assert.equal((await admin('overview')).settings.warn_days, 10);
  assert.equal((await admin('overview')).plans.find(p => p.code === 'monthly').price, 1600);
  await admin('plans.save', {plans}); await admin('settings.save', {settings: before});
  // Adding and removing plans.
  await admin('plans.save', {plans: [...plans, {label: 'Weekly Special!', months: 3, price: 2500}, {label: 'Weekly Special!', months: 2, price: 1800}]});
  let added = (await admin('overview')).plans;
  assert.equal(added.length, plans.length + 2);
  const [w1, w2] = added.slice(-2);
  assert.equal(w1.code, 'weekly-special'); assert.equal(w2.code, 'weekly-special-2', 'codes stay unique');
  assert.deepEqual(added.slice(0, plans.length).map(p => p.code), plans.map(p => p.code), 'order kept');
  assert.equal((await (await app.handle(new Request(`https://${BASE}/site/info`, {headers: {Host: BASE}}))).json()).data.plans.length, plans.length + 2, 'the website shows new plans');
  await admin('plans.save', {plans: [...plans, w2, w1]});
  assert.deepEqual((await admin('overview')).plans.slice(-2).map(p => p.code), [w2.code, w1.code], 'reordered');
  await admin('plans.save', {plans});
  assert.equal((await admin('overview')).plans.length, plans.length, 'removed');
  const usedPlan = (await admin('overview')).shops.find(s => s.subdomain === SHOP).plan;
  await assert.rejects(admin('plans.save', {plans: plans.filter(p => p.code !== usedPlan)}), /used by \d+ shop/);
  await assert.rejects(admin('plans.save', {plans: []}), /at least one plan/);
  assert.equal((await admin('overview')).plans.length, plans.length, 'nothing changed after a refused save');

  // ---- Website app links.
  const linksBefore = await admin('apps.links');
  assert.deepEqual(Object.keys(linksBefore).sort(), ['android', 'ios', 'linux', 'mac', 'windows']);
  await assert.rejects(admin('apps.save', {links: {mac: 'ftp://x.example.com/k.dmg'}}), /https/);
  assert.equal((await admin('apps.save', {links: {mac: 'https://x.example.com/k.dmg'}})).mac, 'https://x.example.com/k.dmg');
  await admin('apps.save', {links: linksBefore});

  // ---- Invoice footer line: set by the super admin, read by every shop at /api/platform.
  const platform = async (host, origin = 'https://localhost') => app.handle(new Request(`https://${host}/api/platform`, {headers: {Host: host, Origin: origin}}));
  assert.deepEqual(await admin('footer.get'), {on: true, site: 'karvio.bd', text: 'For Software: 01913354321'}, 'default line');
  let pf = await platform(`${SHOP}.${BASE}`);
  assert.equal(pf.status, 200); assert.equal(pf.headers.get('access-control-allow-origin'), 'https://localhost');
  assert.deepEqual((await pf.json()).data.invoice_footer, {on: true, site: 'karvio.bd', text: 'For Software: 01913354321'});
  await assert.rejects(admin('footer.save', {footer: {on: true, site: '<b>x</b>', text: 'y'}}), /Site name/);
  await assert.rejects(admin('footer.save', {footer: {on: true, site: '', text: ''}}), /turn the line off/);
  assert.deepEqual(await admin('footer.save', {footer: {on: true, site: ' karvio.bd ', text: 'Software:  01700000000'}}), {on: true, site: 'karvio.bd', text: 'Software: 01700000000'});
  assert.deepEqual(await admin('footer.save', {footer: {on: false, site: 'karvio.bd', text: 'x'}}), {on: false, site: 'karvio.bd', text: 'x'});
  assert.equal((await (await platform(`${SHOP}.${BASE}`)).json()).data.invoice_footer.on, false, 'shops see the change');
  assert.equal((await platform(`nope${run}.${BASE}`)).status, 404, 'unknown shop address');
  assert.equal((await platform(`${SHOP}.${BASE}`, 'https://evil.example')).headers.get('access-control-allow-origin'), null);
  await admin('footer.save', {footer: {on: true, site: 'karvio.bd', text: 'For Software: 01913354321'}});

  // ---- Dashboard numbers: 12 months of income and shops, this and last month.
  ov = await admin('overview');
  assert.equal(ov.series.length, 12);
  assert.equal(ov.series[11].month, today.slice(0, 7));
  assert.ok(ov.series[11].income >= 13500 && ov.series[11].shops >= 2);
  assert.ok('last_month_received' in ov.totals && 'due_amount' in ov.totals && 'new_this_month' in ov.totals);
  assert.ok(ov.server && ov.server.memory.total > 0 && ov.backups, 'server and backup status on the dashboard');

  // ---- One shop's page: usage read from its own database.
  const detail = await admin('shop.detail', {subdomain: SHOP});
  assert.equal(detail.shop.subdomain, SHOP); assert.equal(detail.shop.db_name, undefined, 'database name stays on the server');
  assert.equal(detail.usage.users, 1); assert.equal(detail.usage.set_up, true); assert.equal(detail.usage.branches, 1);
  assert.equal(detail.usage.drive.connected, false); assert.ok(detail.usage.db_bytes > 0);
  assert.ok(detail.payments.length >= 2);
  await admin('shop.note', {subdomain: SHOP, note: 'Owner prefers bKash'});
  assert.equal((await admin('overview')).shops.find(s => s.subdomain === SHOP).note, 'Owner prefers bKash');

  // ---- Every payment, filters, Excel and the receipt.
  const all = await admin('payments.list', {});
  assert.ok(all.count >= 3 && all.rows[0].receipt.startsWith('KR-'));
  const onlyBank = await admin('payments.list', {method: 'Bank'});
  assert.ok(onlyBank.rows.length >= 1 && onlyBank.rows.every(p => p.method === 'Bank'));
  assert.equal((await admin('payments.list', {subdomain: SHOP2})).rows.every(p => p.subdomain === SHOP2), true);
  assert.equal((await admin('payments.list', {from: '2000-01-01', to: '2000-01-31'})).count, 0);
  const get = async (path, withCookie = true) => app.handle(new Request(`https://${ADMIN}${path}`, {headers: {Host: ADMIN, ...(withCookie ? {Cookie: cookie} : {})}}));
  assert.equal((await get('/admin/payments.xlsx', false)).status, 401, 'downloads need the sign-in');
  const x = await get('/admin/payments.xlsx?method=Bank');
  assert.equal(x.status, 200); assert.match(x.headers.get('content-type'), /spreadsheetml/);
  const xb = Buffer.from(await x.arrayBuffer());
  assert.equal(xb.subarray(0, 2).toString(), 'PK', 'a real .xlsx (zip)');
  assert.ok(xb.includes(Buffer.from('Shop &lt;b&gt;A&lt;/b&gt;')), 'names are escaped inside the sheet');
  const rc = await get(`/admin/receipt/${onlyBank.rows[0].id}`);
  assert.equal(rc.status, 200);
  const html = await rc.text();
  assert.match(html, /PAYMENT RECEIPT/); assert.match(html, new RegExp(onlyBank.rows[0].receipt));
  assert.ok(!html.includes('<b>A</b>'), 'shop names are escaped on the receipt');
  assert.equal((await get('/admin/receipt/99999999')).status, 404);
  assert.equal((await get('/admin/receipt/1;drop')).status, 404);
  assert.equal((await get('/assets/karvio-mark.png', false)).status, 200, 'logo and fonts load before sign-in');
  assert.equal((await get('/assets/fonts/manrope-latin-400-normal.woff2', false)).headers.get('content-type'), 'font/woff2');
  assert.equal((await get('/assets/../lib/db.mjs', false)).status, 404);

  // ---- Server page.
  const srv = await admin('server');
  assert.ok(srv.status.cpus >= 1 && srv.shops.some(s => s.subdomain === SHOP) && 'db_bytes' in srv.shops[0]);

  // ---- SMS reminders: settings, preview, test, the daily run (once per shop and date).
  assert.equal(smsNumber('01711-000000'), '8801711000000'); assert.equal(smsNumber('+8801711000000', 'local'), '01711000000'); assert.equal(smsNumber('12345'), '');
  assert.deepEqual(parseDays('7, 3,1,1,99'), [7, 3, 1]);
  assert.equal(fill('{shop} {x}', {shop: 'A'}), 'A {x}');
  await assert.rejects(admin('sms.save', {settings: {sms_url: 'http://sms.example.com/?to={number}&m={message}'}}), /https/);
  await assert.rejects(admin('sms.save', {settings: {sms_url: 'https://sms.example.com/?m={message}'}}), /\{number\}/);
  await assert.rejects(admin('sms.save', {settings: {sms_days: '7, x'}}), /Days before/);
  await assert.rejects(admin('sms.save', {settings: {sms_send_hour: 24}}), /0 to 23/);
  let sm = await admin('sms.save', {settings: {sms_enabled: true, sms_days: '3, 1', sms_provider: 'url', sms_number_format: 'intl', sms_url: 'https://sms.example.com/api?api_key={api_key}&contacts={number}&senderid={sender_id}&msg={message}&type={sms_type}', sms_api_key: 'secret-key-1', sms_sender_id: 'KARVIO'}});
  assert.equal(sm.sms_api_key_set, true); assert.equal(sm.sms_days, '3,1'); assert.ok(!JSON.stringify(sm).includes('secret-key-1'), 'the API key never goes back to the page');
  sm = await admin('sms.save', {settings: {sms_api_key: ''}});
  assert.equal(sm.sms_api_key_set, true, 'an empty key keeps the saved one');
  assert.match((await admin('sms.preview', {template: 'Hi {shop}, {days} days, {amount}'})).message, /^Hi Star Computer, 3 days, Tk /);
  let test = await admin('sms.test', {phone: '01711000000', message: 'hello'});
  assert.equal(test.status, 'sent'); assert.equal(smsSent.at(-1).contacts, '8801711000000'); assert.equal(smsSent.at(-1).api_key, 'secret-key-1'); assert.equal(smsSent.at(-1).msg, 'hello');
  test = await admin('sms.test', {phone: '01700000009'});
  assert.equal(test.status, 'failed', 'gateway error codes count as failed');
  assert.equal((await admin('sms.test', {phone: '123'})).status, 'skipped');
  await admin('shop.update', {subdomain: SHOP, paid_until: plusDays(today, 3), phone: '01711222333'});
  await admin('shop.update', {subdomain: SHOP2, paid_until: plusDays(today, 2)});
  const smsBefore = smsSent.length;
  const run1 = await admin('sms.run');
  assert.deepEqual(run1.sent.filter(r => r.subdomain === SHOP), [{subdomain: SHOP, days: 3, status: 'sent'}]);
  assert.ok(!run1.sent.some(r => r.subdomain === SHOP2), 'only on the chosen days');
  assert.match(smsSent.at(-1).msg, /Shop <b>A<\/b>: your Karvio subscription ends on /);
  await admin('sms.run');
  assert.equal(smsSent.filter((_, i) => i >= smsBefore).filter(m => m.contacts === '8801711222333').length, 1, 'never twice for the same date');
  assert.equal((await admin('shop.detail', {subdomain: SHOP})).reminders[0].status, 'sent');
  // The scheduler: once a day after the chosen hour (Bangladesh time).
  await control.query(`update admin_settings set value='' where key='sms_last_run'`);
  await control.query(`delete from sms_reminders where subdomain=$1`, [SHOP]);
  const {runReminders} = await import('../../server/lib/reminders.mjs');
  assert.equal((await runReminders(control, {now: new Date(`${today}T02:00:00Z`), fetchImpl: fakeFetch})).skipped, 'too early', '08:00 in Dhaka');
  assert.ok((await runReminders(control, {now: new Date(`${today}T05:00:00Z`), fetchImpl: fakeFetch})).sent.some(r => r.subdomain === SHOP));
  assert.equal((await runReminders(control, {now: new Date(`${today}T06:00:00Z`), fetchImpl: fakeFetch})).skipped, 'done today');
  // OneCodeSoft (Bulk SMS API v3): POST JSON, the key as a bearer token, numbers as 8801XXXXXXXXX.
  assert.equal((await admin('sms.balance')).error, 'Balance is only available for OneCodeSoft');
  await assert.rejects(admin('sms.save', {settings: {sms_provider: 'onecodesoft', sms_ocs_base: 'http://sms-ocs.example.com/api'}}), /https/);
  sm = await admin('sms.save', {settings: {sms_provider: 'onecodesoft', sms_ocs_base: 'https://sms-ocs.example.com/api/v3/send-sms/', sms_api_key: 'ocs-key-1', sms_sender_id: '', sms_number_format: 'local'}});
  assert.equal(sm.sms_provider, 'onecodesoft'); assert.equal(sm.sms_ocs_base, 'https://sms-ocs.example.com/api', 'a pasted endpoint becomes the base URL');
  assert.ok(!JSON.stringify(sm).includes('ocs-key-1'));
  test = await admin('sms.test', {phone: '01711 000000', message: 'হ্যালো'});
  assert.equal(test.status, 'sent');
  assert.deepEqual(ocsCalls.at(-1), {path: '/api/v3/send-sms', method: 'POST', auth: 'Bearer ocs-key-1', type: 'application/json', body: {number: '8801711000000', message: 'হ্যালো'}}, 'no senderid when empty; always 880 numbers');
  await admin('sms.save', {settings: {sms_sender_id: 'KARVIO'}});
  await admin('sms.test', {phone: '01711000000', message: 'x'});
  assert.equal(ocsCalls.at(-1).body.senderid, 'KARVIO');
  test = await admin('sms.test', {phone: '01700000009'});
  assert.equal(test.status, 'failed', 'HTTP 200 with status "error" is a failure'); assert.match(test.response, /Insufficient balance/);
  assert.equal((await admin('sms.test', {phone: '01700000008'})).status, 'failed', 'a blocked number is a failure');
  assert.deepEqual(await admin('sms.balance'), {balance: 120.5, estimate_sms: 344});
  await admin('sms.save', {settings: {sms_api_key: 'wrong-key'}});
  assert.equal((await admin('sms.test', {phone: '01711000000'})).status, 'failed', 'a wrong key fails');
  assert.match((await admin('sms.balance')).error, /Unauthenticated/);
  await admin('sms.save', {settings: {sms_provider: 'url', sms_api_key: 'secret-key-1', sms_number_format: 'intl'}});
  assert.equal((await admin('sms.test', {phone: '01711000000', message: 'back'})).status, 'sent');
  assert.equal(smsSent.at(-1).msg, 'back', 'switching back uses the GET link again');
  await admin('sms.save', {settings: {sms_enabled: false}});
  assert.equal((await admin('sms.run')).skipped, 'off');

  // ---- No end date (always on): never paused for payment, no SMS, payments recorded without a date.
  await admin('shop.update', {subdomain: SHOP2, paid_until: plusDays(today, -30)});
  await app.tick(new Date());
  assert.equal((await admin('overview')).shops.find(s => s.subdomain === SHOP2).pause_reason, 'expired');
  await admin('shop.update', {subdomain: SHOP2, lifetime: true});
  let b2 = (await admin('overview')).shops.find(s => s.subdomain === SHOP2);
  assert.equal(b2.lifetime, true); assert.equal(b2.paid_until, null); assert.equal(b2.status, 'active', 'an unpaid-paused shop opens again');
  assert.equal((await shopCall(SHOP2, 'login', {username: 'admin', password: 'x'})).status !== 403, true);
  const lp = await admin('payment.record', {subdomain: SHOP2, amount: 500, method: 'Cash', plan: 'yearly'});
  assert.equal(lp.paid_until, null, 'a payment keeps the date empty');
  assert.equal((await admin('payments.list', {subdomain: SHOP2})).rows[0].months, 0);
  await admin('shop.update', {subdomain: SHOP2, paid_until: plusDays(today, -40)}); // a stray date is ignored while always on
  assert.equal((await admin('overview')).shops.find(s => s.subdomain === SHOP2).paid_until, null);
  await control.query(`update shops set paid_until=$2::date where subdomain=$1`, [SHOP2, plusDays(today, -40)]); // even if it got there directly
  await app.tick(new Date());
  assert.equal((await admin('overview')).shops.find(s => s.subdomain === SHOP2).status, 'active', 'never paused for payment');
  assert.equal((await (await app.handle(new Request(`https://${SHOP2}.${BASE}/api/subscription`, {headers: {Host: `${SHOP2}.${BASE}`}}))).json()).data.warn, false);
  await control.query(`update shops set paid_until=null where subdomain=$1`, [SHOP2]);
  await assert.rejects(admin('shop.update', {subdomain: SHOP2, lifetime: false}), /paid-until date/);
  await admin('shop.update', {subdomain: SHOP2, lifetime: false, paid_until: plusDays(today, 30)});
  b2 = (await admin('overview')).shops.find(s => s.subdomain === SHOP2);
  assert.equal(b2.lifetime, false); assert.equal(b2.paid_until, plusDays(today, 30));

  // A new shop that never expires: no end date from the start, even with a first payment.
  const created3 = await admin('shop.create', {name: 'Forever Shop', subdomain: SHOP3, plan: plans[0].code, lifetime: true, amount: 5000, method: 'Cash'});
  const c3 = (await admin('overview')).shops.find(s => s.subdomain === SHOP3);
  assert.equal(c3.lifetime, true); assert.equal(c3.paid_until, null); assert.equal(c3.days_left, null);
  assert.equal(created3.paid_until, null);
  assert.equal(created3.https_ready, false, 'no certificate warm-up outside the VPS');
  assert.equal((await admin('payments.list', {subdomain: SHOP3})).rows[0].months, 0, 'the payment is kept, no months added');
  await app.tick(new Date());
  assert.equal((await admin('overview')).shops.find(s => s.subdomain === SHOP3).status, 'active');

  // ---- Two-step sign-in.
  assert.equal((await admin('totp.status')).enabled, false);
  const setup = await admin('totp.begin');
  assert.match(setup.url, /^otpauth:\/\/totp\//); assert.match(setup.qr, /^<svg/); assert.equal(setup.secret.length, 32);
  await assert.rejects(admin('totp.confirm', {code: '000000'}), /not right/);
  await admin('totp.confirm', {code: codeAt(setup.secret, stepOf())});
  assert.equal((await admin('totp.status')).enabled, true);
  const login2 = async (code, ip = '192.0.2.50') => admin('login', {username: USER, password: PW, code}, {raw: true, headers: {'X-Forwarded-For': ip}});
  let res = await login2('');
  assert.equal(res.status, 401); assert.equal((await res.json()).need_code, true, 'password alone is not enough');
  res = await login2('123456', '192.0.2.51');
  assert.equal(res.status, 401); assert.match((await res.json()).error, /not right/);
  const wrongPw = await admin('login', {username: USER, password: 'wrong-wrong', code: codeAt(setup.secret, stepOf() + 1)}, {raw: true, headers: {'X-Forwarded-For': '192.0.2.52'}});
  assert.equal(wrongPw.status, 401); assert.equal((await wrongPw.json()).need_code, undefined, 'a wrong password never reveals that 2FA is on');
  const goodCode = codeAt(setup.secret, stepOf() + 1);
  res = await login2(goodCode, '192.0.2.53');
  assert.equal(res.status, 200, 'password + code signs in');
  res = await login2(goodCode, '192.0.2.54');
  assert.equal(res.status, 401, 'the same code cannot be used twice');
  await assert.rejects(admin('totp.disable', {code: '000000'}), /not right/);
  await billing.totpReset(control, USER);
  cookie = (await admin('login', {username: USER, password: PW}, {raw: true, headers: {'X-Forwarded-For': '192.0.2.55'}})).headers.get('set-cookie').split(';')[0];
  assert.equal((await admin('totp.status')).enabled, false, 'admin:2fa-off turns it off from the server');

  // ---- Deleting a shop for good: a last copy first, payments kept, database and address gone.
  await admin('shop.create', {name: 'Gone Shop', subdomain: SHOP4, plan: plans[0].code, phone: '01711333444'});
  const goneDb = (await control.query('select db_name from shops where subdomain=$1', [SHOP4])).rows[0].db_name;
  const goneUser = await shopCall(SHOP4, 'ping');
  assert.notEqual(goneUser.status, 404, 'the shop answers before');
  const gonePay = await admin('payment.record', {subdomain: SHOP4, amount: 777, method: 'bKash', note: 'last'});
  await assert.rejects(admin('shop.delete', {subdomain: SHOP4, confirm: 'wrong', password: PW}), /Type the shop address/);
  await assert.rejects(admin('shop.delete', {subdomain: SHOP4, confirm: SHOP4, password: 'not-the-password'}), /Wrong password/);
  const {deleteShop} = await import('../../server/lib/shops.mjs');
  await assert.rejects(deleteShop({control, subdomain: SHOP4, backupDir: BACKUPS, dump: async () => { throw new Error('disk full'); }}), /nothing was deleted: disk full/);
  assert.ok((await admin('overview')).shops.some(s => s.subdomain === SHOP4), 'still there after refusals');
  const del = await admin('shop.delete', {subdomain: SHOP4, confirm: ` ${SHOP4.toUpperCase()} `, password: PW});
  assert.equal(del.database_removed, true);
  const fsm = await import('node:fs');
  assert.ok(del.last_copy.startsWith(BACKUPS + '/deleted-' + SHOP4 + '-'), 'the last copy sits with the other backups (removed after 7 days)');
  assert.ok(fsm.statSync(del.last_copy + '/' + goneDb + '.dump').size > 1000, 'the last copy is a real dump');
  assert.equal(fsm.statSync(del.last_copy).mode & 0o777, 0o700);
  assert.ok(!(await admin('overview')).shops.some(s => s.subdomain === SHOP4), 'gone from the list');
  assert.equal((await control.query('select 1 from pg_database where datname=$1', [goneDb])).rowCount, 0, 'database dropped');
  assert.equal((await shopCall(SHOP4, 'ping')).status, 404, 'its API is gone');
  assert.equal((await app.handle(new Request(`http://127.0.0.1/internal/shop-known`, {headers: {Host: `${SHOP4}.${BASE}`}}))).status, 404, 'its page shows "not found"');
  assert.equal((await app.handle(new Request(`http://127.0.0.1/internal/shop-known`, {headers: {Host: `${SHOP}.${BASE}`}}))).status, 204, 'other shops still open');
  assert.equal((await app.handle(new Request(`http://127.0.0.1/internal/tls-allowed?domain=${SHOP4}.${BASE}`))).status, 404, 'no new certificate for it');
  const kept = (await admin('payments.list', {})).rows.find(p => p.id === gonePay.id);
  assert.equal(kept.deleted, true); assert.equal(kept.shop, 'Gone Shop'); assert.equal(kept.amount, 777);
  const receiptRes = await app.handle(new Request(`https://${ADMIN}/admin/receipt/${gonePay.id}`, {headers: {Host: ADMIN, Cookie: cookie}}));
  assert.equal(receiptRes.status, 200); assert.match(await receiptRes.text(), /Gone Shop/);
  await assert.rejects(admin('shop.delete', {subdomain: SHOP4, confirm: SHOP4, password: PW}), /Shop not found/);
  // The same address can be used again, and the old payments do not show up there.
  await admin('shop.create', {name: 'New Owner', subdomain: SHOP4, plan: plans[0].code});
  assert.equal((await admin('shop.detail', {subdomain: SHOP4})).payments.length, 0);
  assert.equal((await admin('payments.list', {subdomain: SHOP4})).rows.length, 0);
  assert.equal((await admin('payments.list', {})).rows.find(p => p.id === gonePay.id).shop, 'Gone Shop');

  // ---- Sign out ends the session.
  await admin('logout');
  await assert.rejects(admin('overview'), e => e.status === 401);
  await app.close();
  console.log('Admin panel: sign-in, 2FA, lockout, shops, trial, payments, receipts, Excel, renew notice, SMS reminders (GET link and OneCodeSoft, balance), auto-pause and resume, no-end-date shops (also from the start), adding and removing plans, deleting a shop for good, Administrator password reset keys, customer links on each shop address, server status passed');
} finally {
  for (const sub of [SHOP, SHOP2, SHOP3, SHOP4]) {
    const db = (await control.query('select db_name from shops where subdomain=$1', [sub])).rows[0]?.db_name;
    await control.query('delete from payments where subdomain=$1', [sub]).catch(() => {});
    await control.query('delete from shops where subdomain=$1', [sub]).catch(() => {});
    if (db) await control.query(`drop database if exists ${db} with (force)`).catch(e => console.error('cleanup', e.message));
  }
  await control.query(`delete from payments where subdomain=$1`, [SHOP4]).catch(() => {});
  await control.query(`delete from deleted_shops where subdomain=$1`, [SHOP4]).catch(() => {});
  (await import('node:fs')).rmSync(BACKUPS, {recursive: true, force: true});
  await control.query('delete from admins where username=$1', [USER]).catch(() => {});
  await control.end();
}
