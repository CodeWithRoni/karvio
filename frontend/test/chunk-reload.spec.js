import { test, expect } from '@playwright/test';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

// After an update, a page opened earlier asks for on-demand files by their old names. A missing file makes the
// page reload once for the new version (with a note) instead of showing "Failed to fetch dynamically imported module".
const endpoint = 'http://localhost:8787';
// The built app (dist), as a host serves it: only a build names its on-demand files and loads them this way.
const DIST = path.resolve('dist');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };
let server, base;
let token;
test.skip(!fs.existsSync(path.join(DIST, 'index.html')), 'needs a build (npm run build)');
test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    let file = path.join(DIST, url === '/' ? 'index.html' : url);
    if (!file.startsWith(DIST) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = url.startsWith('/assets/') ? '' : path.join(DIST, 'index.html');
    if (!file) { res.writeHead(404); return res.end('missing'); }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${server.address().port}/`;
});
test.afterAll(() => server?.close());
test.beforeAll(async ({ request }) => {
  token = (await (await request.post(endpoint, { data: { action: 'login', payload: { username: 'admin', password: 'admin-pass-123' } } })).json()).data.token;
  await request.post(endpoint, { data: { action: 'product.save', payload: { name: 'Chunk reload mouse', sale_price: 500 }, token } });
});
test.beforeEach(async ({ page }) => {
  await page.addInitScript(({ endpoint, token }) => { localStorage.setItem('erp_api_config', JSON.stringify({ scriptUrl: endpoint })); localStorage.setItem('erp_token', token); }, { endpoint, token });
});

test('a missing PDF file after an update reloads the page once, then PDF works', async ({ page }) => {
  let blocked = 0;
  await page.route(/\/assets\/jspdf[^/]*\.js$/, (route) => { if (blocked++ === 0) return route.fulfill({ status: 404, body: 'gone' }); return route.continue(); });
  await page.goto(base + '#/products');
  await expect(page.locator('.dt tbody tr').first()).toBeVisible();
  const reloaded = page.waitForEvent('load');
  await page.locator('.dt-tools').getByRole('button', { name: 'PDF' }).first().click();
  await reloaded;
  await expect(page.getByText('Karvio was updated, so the page reloaded')).toBeVisible();
  await expect(page.getByText(/Failed to fetch dynamically imported module/)).toHaveCount(0);
  // Now the file loads: PDF export downloads.
  await expect(page.locator('.dt tbody tr').first()).toBeVisible();
  const download = page.waitForEvent('download');
  await page.locator('.dt-tools').getByRole('button', { name: 'PDF' }).first().click();
  expect((await download).suggestedFilename()).toMatch(/\.pdf$/);
});

test('a file that stays missing shows the error instead of reloading again and again', async ({ page }) => {
  await page.route(/\/assets\/jspdf[^/]*\.js$/, (route) => route.fulfill({ status: 404, body: 'gone' }));
  await page.goto(base + '#/products');
  await expect(page.locator('.dt tbody tr').first()).toBeVisible();
  const reloaded = page.waitForEvent('load');
  await page.locator('.dt-tools').getByRole('button', { name: 'PDF' }).first().click();
  await reloaded;
  await expect(page.locator('.dt tbody tr').first()).toBeVisible();
  await page.locator('.dt-tools').getByRole('button', { name: 'PDF' }).first().click();
  await expect(page.getByText(/Export failed/)).toBeVisible();
});
