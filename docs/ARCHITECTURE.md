# Karvio architecture and code map

How the code fits together, where to change what, and how changes are tested and shipped.
For running the live server see [OPERATIONS.md](OPERATIONS.md).

## The big picture

Karvio is a multi-shop ERP / POS (sales, purchases, stock with serial and IMEI, repairs, warranty, accounts,
staff, reports, SMS, courier, branches). One code base runs in three places:

| Where | Used for | API | Web app addresses |
|---|---|---|---|
| **VPS** (`karvio.bd`) | **the real shops** | Node 22 server (`server/`) + PostgreSQL, one database per shop | plain: `/pos`, `/settings` |
| GitHub Pages + Supabase | test site after every push to `main` | Supabase Edge Function `karvio-api` | hash: `/#/pos` |
| Desktop / mobile apps | shops that prefer an installed app | the shop's VPS address (asked on first open) | hash inside the app |

There is **one business engine**: `backend/engine.js`. It is written against a small spreadsheet-like storage
API (sheets, rows, `getRange`…), which the hosted runtime (`supabase/functions/karvio-api/runtime.mjs`)
emulates in memory on top of PostgreSQL tables: each request loads the needed tables, runs the engine, and
commits the changed tables in one transaction with a revision check. The old Google Apps Script backend is
retired; the "Sheets" names in the engine are only this storage API.

```
frontend (React, Vite)  ──POST {action, payload, token}──>  /api
                                                             │
     VPS: server/main.mjs → server/lib/app.mjs (per-shop pools, cron, Drive, admin panel)
     Supabase: supabase/functions/karvio-api/index.ts
                                                             │
                     handler.mjs / runtime.mjs  →  engine.mjs (generated from backend/engine.js
                                                   + supabase/engine-overrides.txt)
                                                             │
                                                  PostgreSQL (supabase/migrations schema)
```

## Repository map

| Path | What |
|---|---|
| `backend/engine.js` | **all business rules** and API actions (`ROUTES` table: `'sale.create': r_(...)`) |
| `supabase/engine-overrides.txt` | hosted-only replacements of engine functions (backups, links, info…) |
| `scripts/generate-supabase.cjs` | builds `supabase/functions/karvio-api/engine.mjs` from the two above. **Run after every engine change**; never edit `engine.mjs` by hand |
| `supabase/functions/karvio-api/` | hosted runtime, request handler, Google Drive backup (`drive.mjs`), SMS, release info |
| `supabase/migrations/` | PostgreSQL schema (used by Supabase **and** the VPS). Applied migrations are never edited; add a new one |
| `server/` | the VPS: `main.mjs` (entry), `cli.mjs` (`karvio …` commands), `lib/app.mjs` (routing per shop), `lib/admin.mjs` + `admin/index.html` (super admin panel), `lib/insights.mjs` (server/backup status), `lib/site.mjs` (karvio.bd website), `lib/cron.mjs`, `lib/billing.mjs`, `lib/reminders.mjs` |
| `server/deploy/` | VPS scripts: `install.sh`, `setup-ubuntu.sh`, `update.sh`, `rollback.sh`, `backup.sh`, `nightly.sh`, `drive-backup-setup.sh`, `restore-server.sh`, `Caddyfile`, `postgresql-2gb.conf`, `karvio.service` |
| `frontend/src/` | React app: `App.jsx` (routes), `pages/` (one file per screen), `components/` (shared UI: `ui.jsx`, `DataTable.jsx`, `Layout.jsx` side menu…), `lib/` (`api.js`, `store.js`, `format.js`, `routing.js`) |
| `frontend/desktop/`, Capacitor config | Electron and Android/iOS wrappers |
| `backend/test/`, `frontend/test/` | engine/server tests (Node) and browser tests (Playwright) |
| `.github/workflows/` | `deploy.yml` (test + GitHub Pages/Supabase on push), `deploy-vps.yml` (manual live deploy), `release.yml` (apps), `staging.yml` (test Supabase project) |
| `CHANGES.md` | change log |

## Making a change

1. Business rule or new API action: edit `backend/engine.js` (and `supabase/engine-overrides.txt` if the hosted
   version differs), then `node scripts/generate-supabase.cjs`.
2. Database shape: a new file in `supabase/migrations/` (both Supabase and the VPS apply it; the VPS through
   `karvio migrate`, which `karvio-update` runs).
3. Screen: `frontend/src/pages/*.jsx`; menu entries in `components/Layout.jsx` (`NAV`); routes in `App.jsx`.
   Write actions must be listed in `frontend/src/lib/api.js` (write list) so they are not cached.
4. VPS-only behaviour (domains, admin panel, cron, backups): `server/`.
5. Page addresses: `frontend/src/lib/routing.js`. The VPS build (`npm run build:vps`, `VITE_ROUTER=path`)
   uses plain addresses and turns old `#/…` links into plain ones; other builds keep `#/`.

House rules kept so far: UI text in English (the admin panel has English + Bangla); small focused changes;
new features are shown as screenshots/mockups before they are built; shops' data never mixes (one database
each); secrets never go into the repository.

## Tests

From `frontend/`:

| Command | Runs |
|---|---|
| `npm test` | engine, server and client regressions (Node). VPS tests that need PostgreSQL run when `PGHOST`/`PGUSER`/`PGPASSWORD` point at a server with a `createdb` login (see `server/lib/roles.sql`), else skip |
| `npm run test:supabase` | hosted runtime / gateway |
| `npm run test:e2e` (Playwright) | ~260 browser cases against `backend/test/server.mjs` (the real engine on an in-process PostgreSQL; admin / `admin-pass-123`), with plain page addresses like the VPS. `KARVIO_ROUTER=hash` runs them with `#/` |
| `npm run check:deploy-build` | production build + asset checks |

The full browser suite takes about 12 minutes; run it in the background and don't start other servers on ports
8787/5178 while it runs. In CI set `KARVIO_BROWSER_CHANNEL=chromium`.

## Shipping

- Push to `main` → **Deploy Karvio to GitHub Pages** tests everything and updates the test site.
- Live shops: GitHub Actions → **Deploy to VPS** (manual). See [OPERATIONS.md §3](OPERATIONS.md#3-updating-the-live-site).
- Apps: GitHub Actions → **Build Karvio apps** (raise `version` in `frontend/package.json` first).

## Security notes

- Passwords: PBKDF2-SHA256 (600,000 rounds); sessions are bound to credentials; work hours and permissions are
  checked on the server.
- Shop backups are AES-256-GCM encrypted with a per-shop server key kept inside that shop's database.
- The whole-server Drive backup is GPG AES-256 with the owner's password, which lives only in
  `/etc/karvio/offsite.pass` (root) and with the owner.
- Google access is `drive.file` (only files the app made). Customer invoice/quotation links use random keys;
  SMS logs keep only the first four characters.
