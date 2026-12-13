# Karvio operations runbook (the live VPS)

Everything needed to run, update, back up, restore and move the live Karvio server. Commands are run on
the VPS as `root` unless a line says otherwise. Never paste passwords, keys or tokens into chats, issues
or commits: they stay on the VPS, in GitHub Secrets, or with the owner.

- [1. What is live](#1-what-is-live)
- [2. Logging in to the VPS](#2-logging-in-to-the-vps)
- [3. Updating the live site](#3-updating-the-live-site)
- [4. Backups: what exists](#4-backups-what-exists)
- [5. Whole-server Google Drive backup: set up and check](#5-whole-server-google-drive-backup-set-up-and-check)
- [6. Moving to another VPS (or restoring after a disaster)](#6-moving-to-another-vps-or-restoring-after-a-disaster)
- [7. Restoring one shop only](#7-restoring-one-shop-only)
- [8. Shops and the super admin panel](#8-shops-and-the-super-admin-panel)
- [9. DNS and domain](#9-dns-and-domain)
- [10. Capacity, speed and when to upgrade](#10-capacity-speed-and-when-to-upgrade)
- [11. Other domains or apps on the same VPS](#11-other-domains-or-apps-on-the-same-vps)
- [12. Troubleshooting (problems already met, and the fix)](#12-troubleshooting-problems-already-met-and-the-fix)
- [13. Command reference](#13-command-reference)

## 1. What is live

| Item | Value |
|---|---|
| Main website | `https://karvio.bd` (and `www.karvio.bd` → redirects) |
| Super admin panel | `https://admin.karvio.bd` |
| Each shop | `https://<shop>.karvio.bd` (e.g. `computerplus.karvio.bd`) |
| VPS | EBN Host (Bangladesh, BDIX data centre), KVM, Ubuntu 24.04, 2 vCPU, 2 GB RAM, ~35 GB SSD |
| VPS hostname / IP | `server.karvio.com.bd` / `115.187.18.162` |
| Domain | `karvio.bd`, registered at BTCL's .bd portal, nameservers on Cloudflare |
| Code | GitHub `CodeWithRoni/karvio` (private), branch `main` |
| Test site (not the shops) | GitHub Pages + Supabase project `svqhlotlzgmwjneuphpe`, updated on every push to `main` |

On the VPS:

```
Browser ─HTTPS─> Caddy (ports 80/443, certificates) ─/api─> Node 22 (127.0.0.1:8787, systemd "karvio")
                   └─ web app files /srv/karvio/app                     └─> PostgreSQL 16
                                                                          karvio_control      (shops, plans, payments, admins)
                                                                          karvio_shop_<shop>  (one database per shop)
```

| Path | What |
|---|---|
| `/etc/karvio/karvio.env` | server settings: domain, admin e-mail, port, control DB, PostgreSQL login (root:karvio 640) |
| `/etc/default/caddy` | the e-mail Caddy uses for certificates |
| `/etc/caddy/Caddyfile` | **rewritten by every update** from `server/deploy/Caddyfile`, never edit it by hand |
| `/srv/karvio-src` | git checkout used to build releases |
| `/srv/karvio/releases/<id>`, `/srv/karvio/current` | built releases (last five kept); `current` is the running one |
| `/srv/karvio/backups/<YYYY-MM-DD>` | nightly database copies (7 days) and `pre-update-*` copies |
| `/srv/karvio/logs/` | `nightly.log`, `offsite-last.txt` and other logs |
| `/etc/karvio/offsite.env`, `/etc/karvio/offsite.pass` | Google Drive backup folder and the backup password (root only) |
| `/root/.config/rclone/rclone.conf` | the Google Drive connection used by the backup (root only) |
| `/etc/cron.d/karvio-nightly` | runs `karvio-nightly` at 18:00 UTC = 00:00 Dhaka |

## 2. Logging in to the VPS

From Windows CMD / PowerShell / any terminal:

```
ssh root@115.187.18.162
```

The root password is in the EBN Host client area (or the VPS welcome e-mail). Typing a password shows nothing;
that is normal.

Only when connecting Google Drive (sections 5 and 6) log in with a tunnel, so Google's sign-in page can reach
the VPS from your own browser:

```
ssh -L 53682:127.0.0.1:53682 root@115.187.18.162
```

## 3. Updating the live site

1. Push to `main`. GitHub Actions **Deploy Karvio to GitHub Pages** runs every test and publishes to the test
   site (GitHub Pages + Supabase). The VPS does not change.
2. When happy: GitHub → Actions → **Deploy to VPS** → Run workflow (leave "commit" empty for the newest `main`
   that passed step 1). On the VPS this runs `karvio-update <commit>`: a copy of every database goes to
   `/srv/karvio/backups/pre-update-<release>`, the code is built, database changes are applied, Karvio restarts.
3. Something wrong: `karvio-rollback` lists releases, `karvio-rollback previous` goes back one (code only;
   restore a shop database from its `pre-update-*` copy if the update changed data).

You can also run `karvio-update` on the VPS yourself (same result as the button).

**Note.** `karvio-update` runs the *installed* copy of `update.sh`. If a release adds a new server command,
the very first deploy after it may not install that command (the old script does not know it). Run
`bash /srv/karvio-src/server/deploy/update.sh` once in that case; later deploys are normal.

GitHub Secrets used: `VPS_HOST`, `VPS_KNOWN_HOSTS`, `VPS_SSH_KEY` (Deploy to VPS; that key can only run
`karvio-update`), `ANDROID_SIGNING_P12`, `ANDROID_SIGNING_PASSWORD` (app builds), `SUPABASE_ACCESS_TOKEN`,
`STAGING_SETUP_KEY` and the variable `STAGING_PROJECT_ID` (test site / staging). One-time setup of the deploy
key: `bash /srv/karvio-src/server/deploy/enable-github-deploy.sh <VPS IP>` prints the three VPS secrets.

## 4. Backups: what exists

| Backup | Made by | When | Where | Kept | Holds |
|---|---|---|---|---|---|
| **Whole server** | `karvio-nightly` (root cron) | 00:00 Dhaka daily | owner's Google Drive, folder `Karvio server backup`, file `karvio-server-<date>_<time>.tar.gpg` | 30 days | every database (control + all shops, new ones too), `/etc/karvio/karvio.env`, Caddy e-mail, Android signing key if on the VPS; locked with the owner's backup password (AES-256) |
| Local database copies | `karvio-backup` (called by `karvio-nightly`) | 00:00 Dhaka daily | `/srv/karvio/backups/<date>/<db>.dump` on the VPS | 7 days | every database (`pg_dump -Fc`) |
| Before each update | `karvio-update` | each deploy | `/srv/karvio/backups/pre-update-<release>` | with releases | every database |
| Shop's own Drive backup | each shop (Settings → Database → Automatic backup) | the shop's chosen time | that shop owner's Google Drive | owner's choice | that shop only, encrypted `.karvio` file |
| Manual shop backup | shop Administrator (Settings → Database → Download backup) | any time | the owner's computer | owner | that shop only |

The whole-server backup is the one that lets everything move to a new VPS. The others are extra safety.
The admin panel (Shops page and Dashboard) shows each shop's own Drive backup in red when it is not
connected, expired, failing or more than 2 days old; the shop's Administrator also sees a warning on their
Dashboard when a connected backup stops.

## 5. Whole-server Google Drive backup: set up and check

**Already set up on the live VPS (13 Dec 2026).** Repeat only on a new VPS or to change the Google account.

### 5.1 Google Cloud (once per Google account)

rclone's shared Google app is usually at Google's sign-in limit, so the backup uses the owner's own Google app:

1. <https://console.cloud.google.com> → project **Karvio VPS Backup** (or a new project).
2. APIs & Services → Library → **Google Drive API** → Enable.
3. Google Auth Platform → **Branding**: App name `Karvio VPS Backup`, support e-mail and developer e-mail =
   the owner's address, Home page and Privacy policy `https://karvio.bd`, Authorized domain `karvio.bd`.
   **No logo** (a logo needs Google's verification).
4. Google Auth Platform → **Audience** → **Publish app** → status **In production**. In "Testing" Google
   cancels the sign-in after 7 days and the backups stop.
5. Google Auth Platform → **Clients**: a **Web application** client with Authorized redirect URI exactly
   `http://127.0.0.1:53682/` (a *Desktop app* client also works without a redirect URI). Keep its Client ID
   and secret for the next step; they are typed on the VPS only.

Access is `drive.file`: the backup can only see the files it made itself, nothing else in the Drive.

### 5.2 On the VPS

Log in **with the tunnel** (section 2), then:

```
cd / && pkill -f "rclone config"; rclone config delete karvio-drive; read -rp "Client ID: " CID; read -rsp "Client secret: " CS; echo; rclone config create karvio-drive drive scope=drive.file client_id="$CID" client_secret="$CS" >/dev/null && karvio-drive-backup-setup
```

(`karvio-drive-backup-setup` alone also asks for the Client ID and secret.) Then:

1. A line `...go to the following link: http://127.0.0.1:53682/auth?state=XXXX` appears. In the browser on
   your computer type `http://127.0.0.1:53682/auth?state=` followed by the code shown (copying can cut the
   long line in two). Choose the Google account → "Google hasn't verified this app" → Advanced → Go to … →
   Allow. The page says **Success!**
2. If asked "Configure this as a Shared Drive?" press Enter (No).
3. Type the **backup password** twice (12+ characters). **Write it down and keep it away from the VPS.**
   Without it no backup can be opened.
4. The first backup runs at once and ends with `Uploaded to Google Drive` and `Done.`

### 5.3 Checking it

```
cat /srv/karvio/logs/offsite-last.txt          # time and file of the last good upload
tail -20 /srv/karvio/logs/nightly.log          # the last runs
cd / && karvio-nightly                         # make a backup now
```

In Google Drive the folder `Karvio server backup` should get a new file every night.

To sign in to Google again (e.g. after the 7-day "Testing" expiry or a changed password):
`cd / && pkill -f "rclone config"; rclone config reconnect karvio-drive:` (Enter for every question; open the
link as in 5.2).

## 6. Moving to another VPS (or restoring after a disaster)

Use this to switch provider, move to a bigger server, or recover when the old VPS is gone. Needed: the
Google account that holds `Karvio server backup`, the backup password, and access to the domain's DNS.

1. **New VPS:** Ubuntu 24.04, KVM, at least the size in section 10. Log in as root.
2. **Give the VPS read access to the private repository** with a read-only deploy key:
   ```
   ssh-keygen -t ed25519 -N "" -f /root/.ssh/karvio_github -C "karvio vps"
   printf 'Host github.com\n  IdentityFile /root/.ssh/karvio_github\n  IdentitiesOnly yes\n' >> /root/.ssh/config
   cat /root/.ssh/karvio_github.pub
   ```
   GitHub → the repository → Settings → Deploy keys → Add deploy key → paste the printed line, **leave
   "Allow write access" off** → Add key. Then check: `ssh -T git@github.com` (answer `yes` once; it greets you).
3. **Install Karvio** (same domain; the e-mail only gets certificate notices):
   ```
   apt-get update -q && apt-get -y -q install git
   git clone -q --depth 1 git@github.com:CodeWithRoni/karvio.git /srv/karvio-src
   KARVIO_REPO=git@github.com:CodeWithRoni/karvio.git bash /srv/karvio-src/server/deploy/install.sh karvio.bd admin@karvio.bd
   ```
   (If the repository is public again, the one-line `curl -fsSL https://raw.githubusercontent.com/CodeWithRoni/karvio/main/server/deploy/install.sh | bash -s -- karvio.bd admin@karvio.bd` does the same.)
   To see how the current VPS reaches GitHub: `git -C /srv/karvio-src remote -v`.
4. **Log out and log in again with the tunnel** (section 2, new IP).
5. **Restore:**
   ```
   cd / && karvio-restore-server
   ```
   It connects Google Drive (same steps as 5.2: Client ID/secret, link, Allow), lists the backups, downloads
   the newest (or `karvio-restore-server karvio-server-2026-12-20_0000.tar.gpg` for a chosen one), asks for the
   backup password, shows what is inside, and asks you to type `RESTORE`. It then:
   - copies what is on the new VPS first (`before-restore-*`),
   - puts back every database (control + all shops) and the server settings,
   - sets the database password from the backup, brings the code up to date and starts Karvio,
   - offers to keep the nightly Drive backup going from the new VPS with the same password.
   A backup file already on the VPS can be used instead: `karvio-restore-server /path/to/file.tar.gpg`.
6. **DNS:** at Cloudflare change the A records `karvio.bd`, `www` and `*` (and `admin` if listed) to the new IP,
   proxy off (grey cloud). Certificates are issued by themselves within minutes.
7. **GitHub deploy:** on the new VPS run `bash /srv/karvio-src/server/deploy/enable-github-deploy.sh <new IP>`
   and update the secrets `VPS_HOST`, `VPS_KNOWN_HOSTS`, `VPS_SSH_KEY`.
8. **Switch the old VPS off** (or at least stop `karvio` and remove `/etc/cron.d/karvio-nightly` there), so only
   one server takes sales and uploads backups.
9. Check: open `https://karvio.bd`, `https://admin.karvio.bd` and a shop; sign in; run `cd / && karvio-nightly`.

Shops do not need to do anything: their data, sign-ins, encryption keys and their own Drive connections are
inside the databases that were restored.

## 7. Restoring one shop only

- From the shop itself: Settings → Database → Import / Restore (Administrator password + typed RESTORE).
- From a VPS copy (as root):
  ```
  systemctl stop karvio
  sudo -u postgres dropdb --force karvio_shop_<shop>
  sudo -u postgres pg_restore --create -d postgres < /srv/karvio/backups/<date>/karvio_shop_<shop>.dump
  systemctl start karvio
  ```
- From the Drive backup: download the `.tar.gpg`, then
  `gpg -d file.tar.gpg | tar -x` (asks for the backup password) and use `databases/karvio_shop_<shop>.dump`
  as above.

## 8. Shops and the super admin panel

`https://admin.karvio.bd`: Dashboard, Shops (with each shop's page), Trial requests, Payments, Plans, Server,
Settings. Super admin sign-in is created on the VPS:

```
sudo -u karvio karvio admin:password <name>     # create / reset a super admin password
sudo -u karvio karvio admin:2fa-off <name>      # lost authenticator phone
```

New shop: admin panel → New shop, or `sudo -u karvio karvio shop:create <shop> "<Shop Name>"`. It prints a
one-time setup key; the owner opens `https://<shop>.karvio.bd`, chooses Set up, enters the key and a password.
Other commands: `karvio shop:list`, `shop:pause <shop>`, `shop:resume <shop>`, `shop:setup-key <shop>`, `migrate`
(all as `sudo -u karvio karvio …`).

Each shop owner connects their own Google Drive backup with their own Google app (Settings → Database →
Automatic backup shows the steps; redirect address `https://<shop>.karvio.bd/api`). Their Google app must be
**In production** too, or Google stops it after 7 days; the panel shows such shops in red.

## 9. DNS and domain

Cloudflare (nameservers for `karvio.bd`; registration at BTCL), all **DNS only** (grey cloud):

| Type | Name | Value |
|---|---|---|
| A | `karvio.bd` (`@`) | VPS IP |
| A | `www` | VPS IP |
| A | `*` | VPS IP (every shop and `admin`) |

If the whole domain stops resolving (NXDOMAIN) while `curl -I http://<VPS IP>` works, the problem is at the
.bd registry/BTCL (renewal, nameservers), not the VPS. After DNS changes clear caches: `ipconfig /flushdns`
on Windows, and `chrome://net-internals/#dns` → Clear host cache.

## 10. Capacity, speed and when to upgrade

- PostgreSQL settings: `server/deploy/postgresql-2gb.conf` (installed as
  `/etc/postgresql/16/main/conf.d/karvio.conf`): `max_connections = 60` (3 reserved), `shared_buffers = 384MB`.
- Each shop opens at most **3** database connections while busy (closed after 30 s idle); the admin panel and
  backups take 1 per shop briefly. About 19 shops working at the same moment fill 57 connections; in practice
  20–25 shops are fine on this setting.
- Check: `sudo -u postgres psql -tAc "show max_connections" -c "select count(*) from pg_stat_activity where datname like 'karvio%'"`
  and `free -h`, `df -h /`, `nproc`.

| Shops | Users (≈) | vCPU | RAM | Disk | `max_connections` |
|---|---|---|---|---|---|
| up to 15–20 | 60–100 | 2 | 2–4 GB | 40–60 GB | 60 (now) |
| up to 50 | 150–250 | 4 | 8 GB | 100 GB | ~200 |
| 50 + another app (e.g. BikriPro) | | 4–6 | 8–12 GB | 100–150 GB | as needed |

RAM matters most. When moving to a bigger VPS, raise `max_connections` and `shared_buffers` with it (a
`postgresql-4gb.conf` / `-8gb.conf` should be added to `server/deploy` at that time).

Speed test of the live VPS (13 Dec 2026, Ookla, ISP Ebn Host): Dhaka servers 3.5–7.5 ms, 96–720 Mbps down,
358–935 Mbps up, 0–0.7% loss; Singapore 64.5 ms, 552 down / 871 up. The network is not a limit for Karvio.
Re-run:

```
cd /tmp && curl -sL https://install.speedtest.net/app/cli/ookla-speedtest-1.2.0-linux-x86_64.tgz | tar xz speedtest && S="./speedtest --accept-license --accept-gdpr"; $S -L; for id in $($S -L | grep -i bangladesh | head -3 | awk '{print $1}'); do echo "===== BD $id"; $S -s $id; done; echo "===== Singapore"; $S -o speedtest.singnet.com.sg
```

## 11. Other domains or apps on the same VPS

Possible (Caddy can serve more domains; another app must use a port other than 8787), but
`/etc/caddy/Caddyfile` is rewritten by every update, so extra sites must not be added there by hand. Before
adding one, change `server/deploy/Caddyfile` to also `import /etc/caddy/sites/*` and keep extra sites in that
folder. Do not install hosting control panels (cPanel, CloudPanel, aaPanel, CyberPanel) on this VPS: they take
ports 80/443 and would stop every shop. The whole-server backup covers Karvio only. Plan 4 GB+ RAM first.

## 12. Troubleshooting (problems already met, and the fix)

| Symptom | Cause | Fix |
|---|---|---|
| `karvio-drive-backup-setup: command not found` after a deploy | first deploy of a release that adds commands (see section 3) | `bash /srv/karvio-src/server/deploy/update.sh` |
| Browser shows **Failure! … No code returned** at `127.0.0.1:53682` | only part of the long link was opened, or an old tab was reloaded | open `http://127.0.0.1:53682/auth?state=<code>` in a new tab, typed in full |
| Google: **Error 403 rate_limit_exceeded** (rclone app) | rclone's shared Google app is at its limit | use your own Google app (section 5.1) |
| Google: **Error 400 redirect_uri_mismatch** | the Web client lacks the redirect | add `http://127.0.0.1:53682/` to the client (section 5.1) |
| `bind: address already in use` on 53682 | an earlier rclone is still waiting | `pkill -f "rclone config"` and start again |
| `channel 3: open failed: connect refused` in the SSH window | harmless: the browser touched the tunnel while rclone was not listening | ignore |
| Backup stops with `find: ... /root: Permission denied` | started from `/root`; fixed in the scripts (they `cd /`) | update, or run `cd / && karvio-nightly` |
| Drive backup stops after about 7 days | the Google app is still in "Testing" | Publish it (In production), then `rclone config reconnect karvio-drive:` |
| Site not loading, VPS fine | domain/DNS problem (section 9) | check BTCL renewal and Cloudflare records |
| Old addresses with `#/` | the VPS app now uses plain addresses (`/pos`) | old `#/…` links turn into the new form by themselves |
| Many shops get "server busy" at the same time | PostgreSQL connections full (section 10) | bigger VPS + higher `max_connections` |

## 13. Command reference

| Command (root on the VPS) | Does |
|---|---|
| `karvio-update [commit]` | back up, build, migrate, restart (same as the Deploy to VPS button) |
| `karvio-rollback [previous\|<release>]` | switch to an earlier release (code only) |
| `karvio-nightly` | database copies now + Drive upload (run from `/`: `cd / && karvio-nightly`) |
| `karvio-backup [label]` | database copies only (runs as user karvio) |
| `karvio-drive-backup-setup [--connect-only]` | connect Google Drive and set the backup password |
| `karvio-restore-server [file]` | restore the whole server from a Drive backup or a local file |
| `sudo -u karvio karvio <command>` | shops and admins: `shop:create`, `shop:list`, `shop:pause`, `shop:resume`, `shop:setup-key`, `migrate`, `admin:password`, `admin:2fa-off` |
| `systemctl status karvio` / `journalctl -u karvio -n 100` | is the API running, its recent log |
| `systemctl reload caddy` / `journalctl -u caddy -n 100` | web server and certificates |
