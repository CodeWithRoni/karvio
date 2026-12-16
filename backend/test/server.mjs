// Local test server for the browser tests and local development: the same engine and API handler as the
// Karvio VPS and Supabase, on an in-process PostgreSQL (PGlite) that starts empty each run.
//   node backend/test/server.mjs      → http://localhost:8787   (admin / admin-pass-123)
// GET /__fetchlog lists what the (mock) SMS gateway was asked to send, newest last.
process.env.TZ = 'Asia/Dhaka';
import http from 'node:http';
import {freshDatabase, rpcFor} from './pg-harness.mjs';
import {createHandler} from '../../supabase/functions/karvio-api/handler.mjs';
import {dispatchSms} from '../../supabase/functions/karvio-api/sms.mjs';

const PORT = Number(process.env.PORT || 8787);
const SETUP_KEY = 'local-test-server';
const db = await freshDatabase({setupKey: SETUP_KEY});
const rpc = rpcFor(db);

// The SMS gateway is never called for real: each request is logged and answered "accepted".
const fetchLog = [];
const smsTransport = async (url, opt = {}) => {
  fetchLog.push({url: String(url), opt: {method: opt.method || 'GET', payload: typeof opt.body === 'string' ? opt.body : ''}});
  // OneCodeSoft v3 balance (GET {base}/v3/balance with the Bearer key)
  if (/\/v3\/balance$/.test(new URL(url).pathname)) {
    const auth = (opt.headers && (opt.headers.Authorization || opt.headers.authorization)) || '';
    if (auth !== 'Bearer test-ocs-key') return new Response('{"status":"error","message":"Unauthenticated."}', {status: 401, headers: {'Content-Type': 'application/json'}});
    return new Response('{"status":"success","data":{"balance":"1250.75","estimate_sms":"5003"}}', {status: 200, headers: {'Content-Type': 'application/json'}});
  }
  return new Response('{"response_code":202,"success_message":"Accepted"}', {status: 200, headers: {'Content-Type': 'application/json'}});
};
let pending = Promise.resolve();
const handler = createHandler({
  rpc, log: () => {}, smsTransport,
  backupKey: 'local-test-server-backup-key-0123456789',
  // SMS go out after the save, one batch at a time, as on the server.
  dispatch: () => { pending = pending.then(() => dispatchSms(rpc, smsTransport)).catch(() => {}); }
});

// The shop's Administrator, as the setup screen would create it.
const init = await (await handler(new Request('http://karvio.test', {method: 'POST',
  body: JSON.stringify({action: 'owner.initialize', payload: {name: 'Administrator', password: 'admin-pass-123', setup_key: SETUP_KEY}})}))).json();
if (!init.ok) throw new Error('owner.initialize: ' + init.error);

// The starting data the browser tests expect: extra units, warranty choices and a small category tree.
{
  const call = async (action, payload = {}, token = '') => {
    const r = await (await handler(new Request('http://karvio.test', {method: 'POST', body: JSON.stringify({action, payload, token, request_id: crypto.randomUUID()})}))).json();
    if (!r.ok) throw new Error(`${action}: ${r.error}`);
    return r.data;
  };
  const token = (await call('login', {username: 'admin', password: 'admin-pass-123'})).token;
  const save = (kind, values) => call('master.save', {kind, ...values}, token);
  for (const u of [{name: 'meter', label: 'Meter', decimal: true}, {name: 'feet', label: 'Feet', decimal: true}]) await save('unit', u);
  for (const d of [7, 30, 90, 180, 300, 900, 36500]) await save('warranty_period', {label: d === 36500 ? 'Lifetime' : d + ' days', days: d});
  const tree = {
    'Core PC Components': ['CPU', 'Motherboard', 'RAM', 'SSD / HDD', 'GPU', 'Power Supply', 'Casing', 'Cooling Fan'],
    'Peripherals & Accessories': ['Keyboard', 'Mouse', 'Monitor', 'Pendrive', 'Type-C / USB Hub', 'Adapter', 'Convertor', 'Power / SATA / HDMI Cable'],
    'Networking & Fiber': ['Router', 'Access Point', 'Cat6 Cable', 'Fiber Cable', 'Patch Cord', 'Splitter', 'Connector', 'Mini UPS', 'Media Converter']
  };
  for (const [group, cats] of Object.entries(tree)) {
    const g = await save('group', {name: group});
    for (const c of cats) await save('category', {name: c, parent_id: g.id});
  }
  await call('logout', {}, token).catch(() => {});
}

// What the server's scheduler does every few seconds: finish queued database restores.
setInterval(() => { db.query('select karvio_private.transfer_restore_worker()').catch(() => {}); }, 1000).unref();

const cors = {'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS, GET'};
http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
  if (req.method === 'GET' && req.url === '/__fetchlog') { await pending; res.writeHead(200, {...cors, 'Content-Type': 'application/json'}); return res.end(JSON.stringify(fetchLog.slice(-20))); }
  const chunks = [];
  for await (const c of req) chunks.push(c);
  try {
    const out = await handler(new Request('http://karvio.test', {method: req.method === 'POST' ? 'POST' : 'GET', body: req.method === 'POST' ? Buffer.concat(chunks) : undefined}));
    res.writeHead(out.status, {...cors, 'Content-Type': out.headers.get('content-type') || 'application/json'});
    res.end(Buffer.from(await out.arrayBuffer()));
  } catch (error) {
    res.writeHead(500, {...cors, 'Content-Type': 'application/json'});
    res.end(JSON.stringify({ok: false, error: String(error?.message || error)}));
  }
}).listen(PORT, () => console.log(`Karvio test API on http://localhost:${PORT}  (admin / admin-pass-123, fresh database each run)`));
