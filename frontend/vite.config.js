import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';

// `--mode shops` builds the desktop and mobile apps for shops on the Karvio server: they ask for the shop's address
// on <karvioShopDomain> (package.json). Works the same on Windows, macOS and Linux (no shell variables).
const shopDomain = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).karvioShopDomain || '';

// base './' so the same build works on any static host AND inside Tauri / Electron (file://).
// VITE_ROUTER=path (the VPS build) uses plain page addresses (/pos, /settings): files then load from '/'.
const pathRoutes = process.env.VITE_ROUTER === 'path';
export default defineConfig(({ mode }) => ({
  plugins: [react(), {
    name: 'disable-editor-launch',
    configureServer(server) {
      // Karvio does not need Vite's editor-launch endpoint. Keep it unreachable,
      // including encoded paths, while staying on the current dependency majors.
      server.middlewares.use((req, res, next) => {
        let pathname;
        try { pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname); }
        catch { res.statusCode = 400; res.end('Invalid path'); return; }
        if (pathname.split('/').includes('__open-in-editor')) { res.statusCode = 403; res.end('Editor launch is disabled'); return; }
        next();
      });
    }
  }, {
    name: 'root-page-files',
    // index.html's "./favicon.ico" etc. would resolve under /repairs/… on a plain page address.
    transformIndexHtml: (html) => (pathRoutes ? html.replace(/(href|src)="\.\//g, '$1="/') : html)
  }],
  server: { host: '127.0.0.1', cors: false, fs: { strict: true } },
  base: pathRoutes ? '/' : './',
  build: { chunkSizeWarningLimit: 1500 },
  define: mode === 'shops' ? { 'import.meta.env.VITE_SHOP_DOMAIN': JSON.stringify(shopDomain) } : {}
}));
