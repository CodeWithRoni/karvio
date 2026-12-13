# Karvio on your own VPS (Node.js + PostgreSQL)

> Day-to-day running of the live server (deploys, backups, moving to another VPS, restore, DNS, capacity,
> troubleshooting) is in [docs/OPERATIONS.md](../docs/OPERATIONS.md). This page explains the server itself.

One VPS serves every shop. Each shop has its own address (`computerplus.karvio.bd`) and **its own PostgreSQL
database** (`karvio_shop_computerplus`); shops never share data, sign-ins or backup keys. The API code is the same
code that runs on Supabase (`supabase/functions/karvio-api`), and the database is built from the same
`supabase/migrations`.

```
Browser ──HTTPS──> Caddy ──/api──> Node (127.0.0.1:8787) ──> PostgreSQL: karvio_shop_<shop>
                     └── web app files (/srv/karvio/app)        karvio_control (shop list)
```

What replaces Supabase pieces:

| Supabase | Here |
|---|---|
| Edge Function | `server/main.mjs` (Node 22) |
| pg_cron | the server runs each shop's `cron.job` rows once a minute (UTC) |
| pg_net | jobs queue calls in `net.calls`; the server hands them to that shop's API |
| Daily backups | the app's encrypted Google Drive backup per shop, plus the whole server every night at 00:00 Dhaka (local copies, and your own Google Drive once set up) |

## First setup (once, on a fresh Ubuntu 24.04 VPS)

1. DNS for the domain (DNS only, no proxy): `A  @  <VPS IP>`, `A  www  <VPS IP>`, `A  *  <VPS IP>`.
2. Log in to the VPS as root (`ssh root@<VPS IP>`) and run:
   ```
   curl -fsSL https://raw.githubusercontent.com/CodeWithRoni/karvio/main/server/deploy/install.sh | bash -s -- karvio.bd <your email>
   ```
   It installs PostgreSQL 16, Node.js 22, Caddy, the firewall, swap and nightly dumps, downloads Karvio from
   GitHub, builds it on the server and starts it.
3. Create your admin sign-in: `sudo -u karvio karvio admin:password <your-name>`

## Super admin panel (`https://admin.karvio.bd`)

Create your sign-in once on the server (the password is typed, never shown or saved in history):
`sudo -u karvio karvio admin:password <name>`

Pages: Dashboard (income for 12 months, shops, renewals, server and backup status), Shops (with each shop's own
page: usage, payments, receipts, notes, SMS log), Payments (filters, Excel download, printable receipts),
Plans, Server (disk, memory, CPU, nightly copies and Google Drive backup of every shop) and Settings. Light and
dark themes, English and Bangla.

Two-step sign-in: Settings → Two-step sign-in → scan the QR code with Google Authenticator (or Microsoft
Authenticator, Authy). Lost phone: `sudo -u karvio karvio admin:2fa-off <name>` on the server.

Renewal SMS: Settings → Renewal SMS. The gateway is set like Karvio's own SMS settings (a https URL with
`{api_key}`, `{sender_id}`, `{number}`, `{message}`). Every day after the chosen hour, shop owners whose
paid-until date is one of the chosen days away get one SMS (never twice for the same date).

The panel lists every shop with its plan, paid-until date and status, and records payments (bKash, Nagad,
bank, cash…). A payment moves the paid-until date forward by the plan's months. Settings: plan prices, free
trial days (new shops without a first payment), warning days (the shop's Administrator sees "renew soon") and
grace days after the due date. After the grace days the shop pauses itself; recording a payment opens it again
at once. Shops you pause by hand stay paused until you resume them.

## A new shop

From the panel: "New shop". Or on the server:

```
sudo -u karvio karvio shop:create computerplus "Computer Plus"
```

It prints a one-time **setup key**. The owner opens `https://computerplus.karvio.bd`, chooses
"Set up", enters the key and their password. Then in Settings → Database they add their own Google keys
for Drive backup (the redirect address shown there is `https://computerplus.karvio.bd/api`).

Other commands: `karvio shop:list`, `karvio shop:pause <shop>` (unpaid: the shop sees a paused message),
`karvio shop:resume <shop>`, `karvio shop:setup-key <shop>`, `karvio migrate`.

## Desktop and mobile apps

One Karvio app for every shop. Build it with the shop-address screen:
`npm run desktop:build:win:shops` (also `:mac:shops`, `:linux:shops`) and `npm run android:prepare:shops` /
`ios:prepare:shops` in `frontend/`. The first time it opens, the owner types the shop's address
(`computerplus`), and the app connects to `https://computerplus.<karvioShopDomain>/api`; "Change shop" on the
sign-in screen switches it. The domain is `karvioShopDomain` in `frontend/package.json`. The apps carry the web app
inside, so new features reach them with a new app release; the website updates at once.

## Updates

1. Push to `main`. "Deploy Karvio to GitHub Pages" tests it and puts it on Supabase / GitHub Pages for you to try.
   The VPS does not change.
2. When it's right: GitHub → Actions → **Deploy to VPS** → Run workflow (empty "commit" = the newest main that
   passed step 1). The VPS copies every shop database to `backups/pre-update-<release>`, builds, migrates and
   restarts. One-time setup: on the VPS run `bash /srv/karvio-src/server/deploy/enable-github-deploy.sh <VPS IP>`
   and add the three secrets it prints (`VPS_HOST`, `VPS_KNOWN_HOSTS`, `VPS_SSH_KEY`). That key can only run
   `karvio-update <commit>`.
3. Something wrong? On the VPS: `karvio-rollback` lists releases, `karvio-rollback previous` goes back one.
   It switches the code only; restore a shop's database from its pre-update copy if the update changed it.

`karvio-update` (or `karvio-update <commit>`) on the VPS does the same as the button. The last five releases are
kept in `/srv/karvio/releases`.

## Whole-server backup to Google Drive, and moving to another VPS

Every night at 00:00 (Dhaka) `karvio-nightly` copies every database on the VPS: `karvio.bd` and `admin.karvio.bd`
(the control database) and every shop, including shops made later. The copies stay 7 days in `/srv/karvio/backups`.

To send it to **your** Google Drive as well (once, as root):

    ssh -L 53682:127.0.0.1:53682 root@<vps-ip>     # this lets the Google sign-in page open on your computer
    karvio-drive-backup-setup

It connects your Google Drive (Karvio can only see the files it makes), asks for a backup password and makes the
first backup. Then every night one file, `karvio-server-<date>.tar.gpg`, goes to the Drive folder
"Karvio server backup" and the last 30 days are kept. The file holds all databases and the server settings
(`/etc/karvio/karvio.env`, the Caddy e-mail, the Android signing key if it is on the VPS), locked with your
password (AES-256). **Keep the password safe, away from the VPS: without it the backups cannot be opened.**
Log: `/srv/karvio/logs/nightly.log`. Run a backup now: `karvio-nightly`.

**Move everything to a new VPS** (old one broken, or just a better server):

1. On the new VPS: `curl -fsSL https://raw.githubusercontent.com/CodeWithRoni/karvio/main/server/deploy/install.sh | bash -s -- karvio.bd you@example.com`
2. Log in again with `ssh -L 53682:127.0.0.1:53682 root@<new-vps-ip>` and run `karvio-restore-server`
   (the newest backup; `karvio-restore-server <file name>` for an older one). Sign in to the same Google account,
   type the backup password, then `RESTORE`. It puts back every database and setting, updates the code and starts
   Karvio, and can keep the nightly Drive backup going from the new VPS.
3. Point the DNS of `karvio.bd` and `*.karvio.bd` to the new VPS. Switch the old VPS off.

## App releases

GitHub → Actions → **Build Karvio apps** → Run workflow, backend `vps`: Windows, macOS, Linux, Android and
(unsigned) iOS builds of the shop-address app, attached to a GitHub Release (`v<version>` from
`frontend/package.json`; raise the version for each release). For Android updates to install over the old app,
make the signing key once (`bash /srv/karvio-src/server/deploy/android-signing-key.sh` on the VPS), keep the
`.p12` file and password safe, and add the secrets `ANDROID_SIGNING_P12` and `ANDROID_SIGNING_PASSWORD`.

## Moving a shop from Supabase

Create the shop here, set it up, then in Settings → Database download a backup on the old address and
restore it on the new one (same Administrator password and RESTORE confirmation as always).

## Size

The 2 GB / 2 CPU plan with `postgresql-2gb.conf` (60 database connections) and 2 GB swap is comfortable for
about 15–20 shops of 2–5 users each. Watch `free -h` and `df -h`; move to 4 GB when memory stays above 75%.
Sizing for more shops: [docs/OPERATIONS.md §10](../docs/OPERATIONS.md#10-capacity-speed-and-when-to-upgrade).

## Tests

`node backend/test/node-server.mjs` (from `frontend/`, part of `npm test`) runs against a real PostgreSQL when
`PGHOST`/`PGUSER`/`PGPASSWORD` point at a login with `createdb` (see `lib/roles.sql`) and `server/` packages are
installed; otherwise only the schedule checks run.
