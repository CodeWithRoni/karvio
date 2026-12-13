# Karvio ERP

Shop management and point of sale for computer, IT, mobile, electronics and networking shops, sold as a
monthly service: every shop gets its own address (`<shop>.karvio.bd`) and its own database on one VPS.

**Start here.** This page says what Karvio is and where everything is explained. A person (or an AI
assistant) given this repository should read, in order:

1. this README,
2. [docs/OPERATIONS.md](docs/OPERATIONS.md): the live server — log in, deploy, backups, **moving to another
   VPS and restoring from the Google Drive backup**, DNS, capacity, troubleshooting,
3. [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): how the code fits together, where to change what, tests,
4. [CHANGES.md](CHANGES.md): what changed recently.

More: [docs/README.md](docs/README.md) (all documents).

## At a glance

| | |
|---|---|
| Live website | <https://karvio.bd> |
| Super admin panel | <https://admin.karvio.bd> (shops, plans, payments, trial requests, server and backup status) |
| Shops | `https://<shop>.karvio.bd`, one PostgreSQL database each (`karvio_shop_<shop>`) |
| Server | EBN Host VPS in Bangladesh (KVM, Ubuntu 24.04, 2 vCPU / 2 GB RAM), IP `115.187.18.162`; Caddy + Node 22 + PostgreSQL 16 |
| Domain | `karvio.bd` (BTCL registration, Cloudflare DNS: `@`, `www`, `*` → VPS, DNS only) |
| Backups | whole server every night 00:00 Dhaka to the owner's Google Drive (`Karvio server backup`, 30 days, password-locked); 7 days of copies on the VPS; each shop can also back up to its own Drive |
| Code | this repository, branch `main` (private) |
| Test site | GitHub Pages + Supabase, updated on every push to `main` (not used by shops) |
| Contact shown to customers | +8801913354321 (phone/WhatsApp), admin@karvio.bd |

### The most common jobs

| I want to… | Where |
|---|---|
| put new code live | push to `main`, then GitHub Actions → **Deploy to VPS** ([OPERATIONS §3](docs/OPERATIONS.md#3-updating-the-live-site)) |
| move everything to a new VPS / recover from a dead VPS | [OPERATIONS §6](docs/OPERATIONS.md#6-moving-to-another-vps-or-restoring-after-a-disaster) |
| check last night's backup | `cat /srv/karvio/logs/offsite-last.txt` on the VPS ([§5.3](docs/OPERATIONS.md#53-checking-it)) |
| restore one shop | [OPERATIONS §7](docs/OPERATIONS.md#7-restoring-one-shop-only) |
| open a new shop | admin panel → New shop ([§8](docs/OPERATIONS.md#8-shops-and-the-super-admin-panel)) |
| know if the VPS is big enough | [OPERATIONS §10](docs/OPERATIONS.md#10-capacity-speed-and-when-to-upgrade) |
| change a feature | [ARCHITECTURE: Making a change](docs/ARCHITECTURE.md#making-a-change) |

## What Karvio does

- **POS and sales:** barcode / serial / IMEI / name search, retail and wholesale prices, split payments,
  customer advance and due, invoices, thermal receipts, quotations, returns, exchanges, online orders and courier.
- **Products and stock:** groups, categories, brands, units, warranty periods, serial and IMEI tracking, stock
  count, branch stock and transfers, price manager, barcode labels, stock and age reports.
- **Purchases and suppliers:** supplier invoices, payments and dues, purchase returns, purchase orders,
  supplier statements, rebates.
- **Repairs, service and warranty:** job cards, technicians, parts, delivery invoices, warranty claims and RMA.
- **Mobile phone shops:** IMEI 1/2, Buy Back of used phones (on with Settings → Shop → IMEI).
- **Money:** cash/bank/MFS accounts, expenses and monthly limits, day close, shifts, owner money, profit,
  day book, party ledgers.
- **People:** users and roles with permissions and work hours, staff attendance and salary, commission,
  approvals, activity log.
- **Admin:** shop/invoice settings, SMS gateway and SMS templates, branches, encrypted backups (download and
  automatic Google Drive), restore, closing books.
- **Apps:** web, Windows, macOS, Linux, Android, iOS (unsigned); one app for all shops, asks the shop address
  on first open.

## Run it locally

Node.js 22 and npm.

```sh
git clone https://github.com/CodeWithRoni/karvio.git
cd karvio/frontend
npm ci
node ../backend/test/server.mjs     # local API on :8787 with a test shop (admin / admin-pass-123)
npm run dev                         # app on :5173; point "Change API connection" to http://localhost:8787
```

Tests and builds: see [ARCHITECTURE: Tests](docs/ARCHITECTURE.md#tests).

## Rules for working on this repository

- `backend/engine.js` (+ `supabase/engine-overrides.txt`) is the only place for business rules; run
  `node scripts/generate-supabase.cjs` after changing them. Never hand-edit generated `engine.mjs`.
- Applied database migrations are never edited; add a new one.
- Nothing goes live without the owner's say-so: pushing to `main` only updates the test site; the VPS changes
  only through **Deploy to VPS**.
- No passwords, keys, tokens or backups in the repository, issues or chats.
- `/etc/caddy/Caddyfile` on the VPS is rewritten by every deploy; change `server/deploy/Caddyfile` instead.

## Downloads (apps)

Releases: <https://github.com/CodeWithRoni/karvio/releases> (current app version: `version` in
`frontend/package.json`). Windows `.exe`, macOS `.dmg` (Apple Silicon and Intel), Linux `.deb`, Android `.apk`,
unsigned iOS `.ipa`; `SHA256SUMS.txt` lists checksums. Desktop builds are unsigned and macOS builds are not
notarized.
