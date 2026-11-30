// A new shop's HTTPS certificate is fetched right after the shop is created (server/lib/tlswarm.mjs):
// ready only with a certificate the browser would trust, gives up in time, never throws.
import assert from 'node:assert/strict';
import https from 'node:https';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const {warmCertificate} = await import('../../server/lib/tlswarm.mjs');
const fast = {wait: ms => new Promise(r => setTimeout(r, 100))};

let t = Date.now();
assert.equal(await warmCertificate('shop.karvio.test', {port: 9, within: 1200, ...fast}), false, 'nothing listening');
assert.ok(Date.now() - t < 5000, 'gives up in time');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'warm-'));
try {
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(dir, 'k.pem'), '-out', path.join(dir, 'c.pem'),
    '-subj', '/CN=shop.karvio.test', '-addext', 'subjectAltName=DNS:shop.karvio.test', '-days', '1'], {stdio: 'ignore'});
} catch { console.log('TLS warm-up: no openssl, skipped'); process.exit(0); }
const cert = fs.readFileSync(path.join(dir, 'c.pem')), key = fs.readFileSync(path.join(dir, 'k.pem'));
let hosts = [];
const srv = https.createServer({key, cert}, (q, r) => { hosts.push(q.headers.host); r.end('ok'); });
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const port = srv.address().port;
try {
  assert.equal(await warmCertificate('shop.karvio.test', {port, within: 1000, ...fast}), false, 'a certificate nobody trusts is not ready');
  assert.equal(await warmCertificate('other.karvio.test', {port, within: 1000, ca: cert, ...fast}), false, 'a certificate for another name is not ready');
  hosts = [];
  assert.equal(await warmCertificate('shop.karvio.test', {port, within: 3000, ca: cert, ...fast}), true, 'a trusted certificate is ready');
  assert.deepEqual(hosts, ['shop.karvio.test'], 'asks for the shop by its own name');
  console.log('TLS warm-up: new shop certificate checks passed');
} finally { srv.close(); fs.rmSync(dir, {recursive: true, force: true}); }
