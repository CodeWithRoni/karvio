// SMS balance (OneCodeSoft Bulk SMS API v3): the shop backend asks GET {base}/v3/balance with the saved Bearer key and
// gives the browser the balance only. Other gateways have no balance; the key never appears in a reply.
import assert from 'node:assert/strict';
import {createHandler} from '../../supabase/functions/karvio-api/handler.mjs';
import {freshDatabase, rpcFor} from './pg-harness.mjs';
import {gatewayBalance} from '../../supabase/functions/karvio-api/sms.mjs';
const db = await freshDatabase({setupKey: 'k'}), rpc = rpcFor(db);
const asked = []; let answer = () => new Response('{"status":"success","data":{"balance":"88.5","estimate_sms":"354"}}', {status: 200});
const smsTransport = async (url, opt) => { asked.push({url: String(url), opt}); return answer(); };
const handler = createHandler({rpc, log: () => {}, smsTransport, backupKey: 'local-test-server-backup-key-0123456789'});
const post = async (action, payload = {}, token = '') => (await handler(new Request('http://karvio.test', {method: 'POST', body: JSON.stringify({action, payload, token, request_id: crypto.randomUUID()})}))).json();
assert.equal((await post('owner.initialize', {name: 'Owner', password: 'owner-password-12', setup_key: 'k'})).ok, true);
const t = (await post('login', {username: 'admin', password: 'owner-password-12'})).data.token;
let checks = 0; const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
const save = async (values) => assert.equal((await post('settings.save', {values}, t)).ok, true);

let r = await post('sms.balance', {}, t);
eq([r.ok, r.error], [false, 'Balance can be checked for OneCodeSoft (Bulk SMS API v3) only'], 'no gateway');
await save({sms_url: 'https://sms.ocs-api.top/api/v3/send-sms', sms_method: 'POST', sms_body_type: 'json', sms_headers: 'Authorization: Bearer {api_key}\nAccept: application/json'});
r = await post('sms.balance', {}, t); eq([r.ok, r.error], [false, 'Save the API key first'], 'no key');
await save({sms_api_key: 'secret-key-123'});
r = await post('sms.balance', {}, t);
eq(r.ok, true, 'balance read'); eq([r.data.balance, r.data.estimate_sms], [88.5, 354], 'balance and SMS estimate');
eq(JSON.stringify(r).includes('secret-key-123'), false, 'key not in the reply');
eq(asked.at(-1).url, 'https://sms.ocs-api.top/api/v3/balance', 'balance URL from the send URL');
eq([asked.at(-1).opt.method, asked.at(-1).opt.headers.Authorization], ['GET', 'Bearer secret-key-123'], 'GET with the Bearer key');
answer = () => new Response('{"status":"error","message":"Unauthenticated."}', {status: 401});
r = await post('sms.balance', {}, t); eq(r.ok, false, 'refused key'); assert.match(r.error, /refused the API key/);
answer = () => new Response('<html>oops</html>', {status: 500});
r = await post('sms.balance', {}, t); assert.match(r.error, /did not return a balance \(HTTP 500\)/); checks++;
answer = () => { throw new Error('ECONNRESET'); };
r = await post('sms.balance', {}, t); eq(r.error, 'Could not reach the SMS gateway', 'network failure');
// A non-public address is never asked
eq((await gatewayBalance({url: 'https://127.0.0.1/v3/balance', headers: {}}, () => { throw new Error('asked'); })).ok, false, 'private address');
// Staff without Settings permission cannot read it
await post('user.save', {name: 'Sara', username: 'sara', password: 'sara-password-1', role: 'sales', active: true}, t);
const st = (await post('login', {username: 'sara', password: 'sara-password-1'})).data.token;
r = await post('sms.balance', {}, st); eq(r.ok, false, 'sales user refused');
console.log(`sms-balance: ${checks} checks passed`);
