// The public website at <base domain> (karvio.bd): one page (site/index.html) and a small JSON API under /site.
//  GET  /site/info          plans and free-trial length (from the admin panel) and the latest app downloads
//  POST /site/trial         a free-trial request; it appears in the admin panel under "Trial requests"
//  GET  /site/shop?name=…   whether <name>.<base domain> is a shop (for "Go to my shop")
import fs from 'node:fs';
import * as billing from './billing.mjs';
import {validSubdomain} from './shops.mjs';

const PAGE = new URL('../site/index.html', import.meta.url);
const ASSETS = new URL('../admin/assets/', import.meta.url);
const ASSET_TYPES = {'.png': 'image/png', '.woff2': 'font/woff2', '.svg': 'image/svg+xml'};
const MAX_BODY = 4 * 1024;

const security = {
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};
const json = (status, data, extra = {}) => new Response(JSON.stringify(data), {status, headers: {'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...security, ...extra}});

// Which release file is which button.
const APP_FILES = [
  ['windows', /-win-x64\.exe$/i], ['android', /\.apk$/i], ['ios', /\.ipa$/i],
  ['mac_arm64', /-mac-arm64\.dmg$/i], ['mac_x64', /-mac-x64\.dmg$/i], ['linux', /\.deb$/i],
];

export function createSite({control, fetchImpl = globalThis.fetch, repo = 'CodeWithRoni/karvio', now = () => Date.now()}) {
  let page = null, apps = null, appsAt = 0, appsLoading = null;
  const assetCache = new Map();
  const tries = new Map(); // ip → {n, until}: 5 trial requests an hour from one address
  const releasesPage = `https://github.com/${repo}/releases/latest`;

  async function latestApps() {
    const fresh = apps && now() - appsAt < (apps.ok ? 30 : 5) * 60000;
    if (fresh) return apps;
    appsLoading ||= (async () => {
      try {
        const r = await fetchImpl(`https://api.github.com/repos/${repo}/releases/latest`, {headers: {Accept: 'application/vnd.github+json', 'User-Agent': 'karvio-site'}, signal: AbortSignal.timeout(8000)});
        if (!r.ok) throw new Error('GitHub ' + r.status);
        const rel = await r.json();
        const links = {};
        for (const a of rel.assets || []) for (const [key, re] of APP_FILES) if (!links[key] && re.test(a.name)) links[key] = {url: a.browser_download_url, size: a.size};
        apps = {ok: true, version: String(rel.tag_name || '').replace(/^v/, ''), links, page: rel.html_url || releasesPage};
      } catch (e) {
        // Keep the last good answer; without one the buttons open the releases page.
        apps = apps?.ok ? {...apps, stale: true} : {ok: false, version: '', links: {}, page: releasesPage};
        if (!apps.ok) console.error('Latest release lookup failed', e.message);
      }
      appsAt = now();
      return apps;
    })().finally(() => { appsLoading = null; });
    return appsLoading;
  }

  async function handle(request) {
    const url = new URL(request.url), path = url.pathname;
    if (request.method === 'GET' && (path === '/' || path === '/index.html')) {
      page ||= fs.readFileSync(PAGE);
      return new Response(page, {headers: {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', ...security}});
    }
    if (request.method === 'GET' && path === '/robots.txt') return new Response(`User-agent: *\nAllow: /\n`, {headers: {'Content-Type': 'text/plain'}});
    if (request.method === 'GET' && path.startsWith('/assets/')) {
      const rel = path.slice('/assets/'.length);
      if (!/^(fonts\/)?[a-z0-9-]+\.(png|woff2|svg)$/.test(rel)) return json(404, {ok: false});
      if (!assetCache.has(rel)) { try { assetCache.set(rel, fs.readFileSync(new URL(rel, ASSETS))); } catch { return json(404, {ok: false}); } }
      return new Response(assetCache.get(rel), {headers: {'Content-Type': ASSET_TYPES[rel.slice(rel.lastIndexOf('.'))], 'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff'}});
    }
    if (request.method === 'GET' && path === '/site/info') {
      const [offer, app] = await Promise.all([billing.publicOffer(control), latestApps()]);
      return json(200, {ok: true, data: {...offer, apps: app}}, {'Cache-Control': 'public, max-age=60'});
    }
    if (request.method === 'GET' && path === '/site/shop') {
      const name = String(url.searchParams.get('name') || '').trim().toLowerCase();
      if (!/^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/.test(name)) return json(200, {ok: true, data: {exists: false}});
      const r = await control.query(`select 1 from shops where subdomain=$1`, [name]);
      return json(200, {ok: true, data: {exists: r.rowCount > 0}});
    }
    if (path === '/site/trial') {
      if (request.method !== 'POST') return json(405, {ok: false, error: 'POST only'});
      const origin = request.headers.get('origin');
      if (!/application\/json/.test(request.headers.get('content-type') || '') || (origin && new URL(origin).host !== (request.headers.get('host') || url.host)))
        return json(403, {ok: false, error: 'forbidden'});
      const text = await request.text();
      if (text.length > MAX_BODY) return json(413, {ok: false, error: 'too_large'});
      let body; try { body = JSON.parse(text || '{}'); } catch { return json(400, {ok: false, error: 'bad_request'}); }
      // A hidden field people never fill: anything in it is a bot. Answer as if it worked.
      if (body.website) return json(200, {ok: true, data: {}});
      const ip = String(request.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'local';
      const t = tries.get(ip);
      if (t && t.until > now() && t.n >= 5) return json(429, {ok: false, error: 'too_many'});
      if (!validSubdomain(String(body.subdomain || '').trim().toLowerCase())) return json(400, {ok: false, error: 'address'});
      try {
        const r = await billing.addTrialRequest(control, {...body, ip});
        if (!r.duplicate) { const cur = t && t.until > now() ? t : {n: 0, until: now() + 3600e3}; cur.n++; tries.set(ip, cur); }
        return json(200, {ok: true, data: {}});
      } catch (e) {
        if (['name', 'phone', 'address', 'taken'].includes(e.message)) return json(400, {ok: false, error: e.message});
        console.error('Trial request failed', e.message);
        return json(500, {ok: false, error: 'server'});
      }
    }
    return json(404, {ok: false, error: 'not_found'});
  }
  return {handle, latestApps};
}
