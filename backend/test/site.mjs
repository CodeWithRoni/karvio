// The public website (server/site): the page, plans and trial length from the admin panel, the app list
// (no downloads: Karvio support hands the apps out), free-trial requests (and the admin side of them) and "Go to my shop" — against a real PostgreSQL.
// Skips like admin-panel.mjs when there is none.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';

let pg;
try { pg = createRequire(new URL('../../server/package.json', import.meta.url))('pg'); }
catch { console.log('Website: server packages not installed, skipped'); process.exit(0); }
const control = new pg.Pool({database: process.env.KARVIO_CONTROL_DB || 'karvio_control', max: 3});
try { await control.query('select 1'); }
catch { console.log('Website: no PostgreSQL login, skipped'); await control.end().catch(() => {}); process.exit(0); }

const {createApp} = await import('../../server/lib/app.mjs');
const {initControl} = await import('../../server/lib/shops.mjs');
const billing = await import('../../server/lib/billing.mjs');

const run = Math.random().toString(36).slice(2, 7);
const BASE = 'karvio.test', ADMIN = `admin.${BASE}`, USER = `site${run}`, PW = 'super-secret-pass-1';
const SUB = `t${run}`, SUB2 = `u${run}`, OPENED = `o${run}`;
await initControl(control);

let outside = 0;
const app = createApp({control, baseDomain: BASE, log: () => {}, fetch: async () => { outside++; return new Response('', {status: 500}); }});
const get = (path, host = BASE) => app.handle(new Request(`https://${host}${path}`, {headers: {Host: host}}));
let ipN = 0, feeBefore = null;
const trial = async (body, {ip, headers = {}} = {}) => {
  const res = await app.handle(new Request(`https://${BASE}/site/trial`, {method: 'POST',
    headers: {Host: BASE, 'Content-Type': 'application/json', 'X-Forwarded-For': ip || `198.51.100.${++ipN}`, Origin: `https://${BASE}`, ...headers}, body: JSON.stringify(body)}));
  return {status: res.status, ...(await res.json())};
};
let cookie = '';
const admin = async (action, data = {}) => {
  const res = await app.handle(new Request(`https://${ADMIN}/admin/api`, {method: 'POST',
    headers: {Host: ADMIN, 'Content-Type': 'application/json', 'X-Karvio-Admin': '1', Cookie: cookie}, body: JSON.stringify({action, ...data})}));
  if (action === 'login') { cookie = res.headers.get('set-cookie').split(';')[0]; return; }
  const j = await res.json();
  if (!j.ok) throw new Error(j.error);
  return j.data;
};

try {
  // ---- The page: on the main domain and on www, with its fonts and logo; shops are not affected.
  for (const host of [BASE, 'www.' + BASE]) {
    const page = await get('/', host);
    assert.equal(page.status, 200, host);
    assert.match(page.headers.get('content-type'), /text\/html/);
    assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    const html = await page.text();
    assert.match(html, /Run your whole shop from one place/);
    for (const text of ['Lifetime free updates', 'Google Drive', 'admin@karvio.bd', '+880 1913-354321', 'wa.me/8801913354321', 'iPhone', 'Linux', 'macOS', 'Getting the app'])
      assert.ok(html.includes(text), 'page shows ' + text);
    assert.ok(!/github|\.exe|\.apk|\.dmg|releases/i.test(html), 'no download links on the page');
  }
  assert.equal((await get('/assets/karvio-mark.png')).status, 200);
  assert.equal((await get('/assets/fonts/manrope-latin-400-normal.woff2')).status, 200);
  assert.equal((await get('/assets/../lib/app.mjs')).status, 404);
  assert.equal((await get('/nothing-here')).status, 404);
  assert.match(await (await get('/robots.txt')).text(), /Allow: \//);
  assert.equal((await app.handle(new Request(`http://127.0.0.1/internal/tls-allowed?domain=${BASE}`))).status, 200);
  assert.equal((await get('/api/subscription', `nosuchshop${run}.${BASE}`)).status, 404, 'shops still answer for themselves');

  // ---- Plans and trial length come from the admin panel; app links from the latest GitHub release.
  const info = (await (await get('/site/info')).json()).data;
  const plans = (await control.query('select code, label, months, price::float8 price from plans order by sort, months')).rows;
  assert.deepEqual(info.plans.map(p => p.code), plans.map(p => p.code));
  for (const p of info.plans) assert.equal(p.per_month, Math.round(p.price / p.months));
  assert.equal(info.trial_days, (await control.query(`select value from admin_settings where key='trial_days'`)).rows[0].value * 1);
  // App links come from the admin panel; empty ones are left out (the button then does nothing).
  const before = await billing.appLinks(control);
  try {
    await billing.saveAppLinks(control, {windows: '', android: '', ios: '', mac: '', linux: ''});
    assert.deepEqual((await (await get('/site/info')).json()).data.apps, {}, 'no links set: no download links');
    await assert.rejects(billing.saveAppLinks(control, {windows: 'http://example.com/a.exe'}), /https/);
    await assert.rejects(billing.saveAppLinks(control, {android: 'not a link'}), /https/);
    await billing.saveAppLinks(control, {windows: ' https://files.example.com/Karvio.exe ', android: 'https://drive.google.com/file/d/abc/view'});
    assert.deepEqual((await (await get('/site/info')).json()).data.apps, {windows: 'https://files.example.com/Karvio.exe', android: 'https://drive.google.com/file/d/abc/view'});
  } finally { await billing.saveAppLinks(control, before); }
  assert.equal(outside, 0, 'the website asks no outside service');

  // ---- One-time setup fee (Admin → Plans): shown on the website; asking for a trial needs the tick; 0 = not shown.
  feeBefore = (await control.query(`select value from admin_settings where key='setup_fee'`)).rows[0]?.value ?? null;
  assert.ok(feeBefore !== null, 'a setup fee setting exists (10000 on a new server)');
  await billing.saveSettings(control, {setup_fee: 10000});
  assert.equal((await (await get('/site/info')).json()).data.setup_fee, 10000, 'the website gets the fee');
  await assert.rejects(billing.saveSettings(control, {setup_fee: -1}), /Setup fee/);
  await assert.rejects(billing.saveSettings(control, {setup_fee: 12.5}), /Setup fee/);
  assert.equal((await trial({shop_name: 'Fee shop', phone: '01711000099', subdomain: `fee${run}`})).error, 'fee', 'no tick: refused');
  assert.equal((await trial({shop_name: 'Fee shop', phone: '01711000099', subdomain: `fee${run}`, fee_ok: true})).ok, true, 'ticked: accepted');
  assert.equal(Number((await control.query('select setup_fee from trial_requests where subdomain=$1', [`fee${run}`])).rows[0].setup_fee), 10000, 'the agreed fee is kept with the request');
  await control.query('delete from trial_requests where subdomain=$1', [`fee${run}`]);
  await billing.saveSettings(control, {setup_fee: 0});
  assert.equal((await (await get('/site/info')).json()).data.setup_fee, 0, '0: not shown');

  // ---- Free-trial requests: checked, stored once, limited per address.
  assert.equal((await trial({shop_name: '', phone: '01711000000', subdomain: SUB})).error, 'name');
  assert.equal((await trial({shop_name: 'Test', phone: '12345', subdomain: SUB})).error, 'phone');
  assert.equal((await trial({shop_name: 'Test', phone: '01711000000', subdomain: 'Bad Name'})).error, 'address');
  assert.equal((await trial({shop_name: 'Test', phone: '01711000000', subdomain: 'admin'})).error, 'address', 'reserved names');
  assert.equal((await trial({shop_name: 'Test', phone: '01711000000', subdomain: SUB}, {headers: {Origin: 'https://evil.example'}})).status, 403);
  const bot = await trial({shop_name: 'Spam', phone: '01711000000', subdomain: `spam${run}`, website: 'http://spam'});
  assert.equal(bot.ok, true, 'a bot is told it worked');
  assert.equal((await control.query('select 1 from trial_requests where subdomain=$1', [`spam${run}`])).rowCount, 0, '…but nothing is stored');

  const phone = '0171' + String(Math.floor(Math.random() * 1e7)).padStart(7, '0');
  assert.equal((await trial({shop_name: '  Star   Computer ', phone: phone.slice(0, 3) + ' ' + phone.slice(3), subdomain: SUB})).ok, true);
  assert.equal((await trial({shop_name: 'Star Computer', phone, subdomain: SUB})).ok, true, 'sent twice');
  const mine = (await control.query('select * from trial_requests where subdomain=$1', [SUB])).rows;
  assert.equal(mine.length, 1, 'the same request twice is one request');
  assert.equal(mine[0].shop_name, 'Star Computer');
  assert.equal(mine[0].phone, phone);
  assert.equal(mine[0].status, 'new');

  const ip = '203.0.113.77';
  const rndPhone = () => '0181' + String(Math.floor(Math.random() * 1e7)).padStart(7, '0');
  for (let i = 0; i < 5; i++) assert.equal((await trial({shop_name: 'Flood', phone: rndPhone(), subdomain: `f${i}${run}`}, {ip})).ok, true);
  assert.equal((await trial({shop_name: 'Flood', phone: rndPhone(), subdomain: `f6${run}`}, {ip})).status, 429, 'five an hour from one address');

  // ---- The admin panel lists them; opening the shop marks the request done.
  await billing.setAdminPassword(control, USER, PW);
  await admin('login', {username: USER, password: PW});
  const ov = await admin('overview');
  assert.ok(ov.trials_new >= 2, 'the menu shows how many are new');
  const list = await admin('trials.list', {status: 'new'});
  const req = list.find(r => r.subdomain === SUB);
  assert.ok(req && req.phone === phone && req.taken === false);
  await admin('shop.create', {name: req.shop_name, subdomain: OPENED, phone: req.phone, plan: ov.plans[0].code, trial_id: req.id});
  const done = (await admin('trials.list', {status: 'done'})).find(r => r.id === req.id);
  assert.equal(done.handled_by, USER);
  assert.ok(!(await admin('trials.list')).some(r => r.id === req.id), 'no longer in New');
  // An address that has become a shop cannot be requested again.
  assert.equal((await trial({shop_name: 'Again', phone: '0171' + String(Math.floor(Math.random() * 1e7)).padStart(7, '0'), subdomain: OPENED})).error, 'taken');

  // Dismiss and restore.
  await trial({shop_name: 'Maybe Later', phone: '0161' + String(Math.floor(Math.random() * 1e7)).padStart(7, '0'), subdomain: SUB2});
  const other = (await admin('trials.list')).find(r => r.subdomain === SUB2);
  await admin('trials.set', {id: other.id, status: 'dismissed'});
  assert.ok((await admin('trials.list', {status: 'dismissed'})).some(r => r.id === other.id));
  await admin('trials.set', {id: other.id, status: 'new'});
  assert.equal((await admin('trials.list')).find(r => r.id === other.id).handled_by, null);
  await assert.rejects(admin('trials.set', {id: other.id, status: 'deleted'}), /Unknown status/);

  // ---- "Go to my shop".
  const shopQ = async name => (await (await get('/site/shop?name=' + encodeURIComponent(name))).json()).data.exists;
  assert.equal(await shopQ(OPENED), true);
  assert.equal(await shopQ(`nosuch${run}`), false);
  assert.equal(await shopQ('../etc'), false);

  await app.close();
  console.log('Website: page, plans, app links from the admin panel, free-trial requests and their admin page, go to my shop passed');
} finally {
  if (feeBefore !== null) await control.query(`update admin_settings set value=$1 where key='setup_fee'`, [feeBefore]).catch(() => {});
  const db = (await control.query('select db_name from shops where subdomain=$1', [OPENED])).rows[0]?.db_name;
  await control.query('delete from payments where subdomain=$1', [OPENED]).catch(() => {});
  await control.query('delete from shops where subdomain=$1', [OPENED]).catch(() => {});
  if (db) await control.query(`drop database if exists ${db} with (force)`).catch(e => console.error('cleanup', e.message));
  await control.query(`delete from trial_requests where subdomain like $1`, ['%' + run]).catch(() => {});
  await control.query('delete from admins where username=$1', [USER]).catch(() => {});
  await control.end();
}
