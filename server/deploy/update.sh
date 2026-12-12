#!/usr/bin/env bash
# Update this VPS from GitHub. Run as root:
#   karvio-update              the latest main
#   karvio-update <commit>     exactly that commit (what the "Deploy to VPS" button on GitHub sends)
# Downloads the code, builds the web app here, installs it as a new release, copies every shop database
# (backups/pre-update-<release>), brings the databases up to date and restarts the server. If the build
# fails, the running version is left untouched. Undo the code with karvio-rollback.
set -euo pipefail
export HOME=/root
SRC=/srv/karvio-src
REF="${1:-${KARVIO_BRANCH:-main}}"
[ "$(id -u)" = 0 ] || { echo "Run as root."; exit 1; }
[ -f /etc/karvio/karvio.env ] || { echo "Run install.sh first."; exit 1; }
echo "$REF" | grep -Eq '^([0-9a-f]{7,40}|[A-Za-z0-9._/-]{1,100})$' || { echo "Bad commit or branch: $REF"; exit 1; }
# One update at a time.
exec 9>/run/karvio-update.lock
flock -n 9 || { echo "Another update is running. Try again when it finishes."; exit 1; }

git -C "$SRC" fetch -q --depth 1 origin "$REF"
git -C "$SRC" reset -q --hard FETCH_HEAD
REL="$(date -u +%Y%m%d%H%M%S)-$(git -C "$SRC" rev-parse --short HEAD)"
echo "==> Building $REL"

# The web app, with its API at /api on each shop's own address. Desktop/mobile tooling is not needed here.
cd "$SRC/frontend"
export ELECTRON_SKIP_BINARY_DOWNLOAD=1 PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 CYPRESS_INSTALL_BINARY=0
export NODE_OPTIONS=--max-old-space-size=1024
npm ci --no-audit --no-fund --loglevel=error
npm run build:vps

R="/srv/karvio/releases/$REL"
mkdir -p "$R"
rsync -a --delete --exclude node_modules "$SRC/server" "$SRC/supabase" "$R/"
rsync -a --delete "$SRC/frontend/dist/" "$R/app/"
git -C "$SRC" rev-parse HEAD > "$R/REVISION"
chown -R karvio:karvio "$R"
sudo -u karvio -H bash -c "cd '$R/server' && npm ci --omit=dev --no-audit --no-fund --loglevel=error"

# Switch over.
ln -sfn "$R" /srv/karvio/current
# Old on-demand files (assets/) stay 30 days: a page opened before the switch still loads its PDF export,
# QR or page files by their old names. Files of the release now live are never removed.
mkdir -p /srv/karvio/app/assets
rsync -a --checksum --delete --exclude '/assets/' "$R/app/" /srv/karvio/app/
rsync -a "$R/app/assets/" /srv/karvio/app/assets/
find /srv/karvio/app/assets -type f -mtime +30 -print0 | while IFS= read -r -d '' f; do [ -e "$R/app/assets/${f##*/}" ] || rm -f "$f"; done
chown -R karvio:karvio /srv/karvio/app
# Caddy serves these files: it must be able to pass through /srv/karvio and read the app.
chmod 711 /srv/karvio
chmod -R a+rX /srv/karvio/app
cat > /usr/local/bin/karvio <<'CLI'
#!/usr/bin/env bash
set -a; . /etc/karvio/karvio.env; set +a
cd /srv/karvio/current/server && exec node cli.mjs "$@"
CLI
chmod 755 /usr/local/bin/karvio
install -m 755 "$SRC/server/deploy/update.sh" /usr/local/bin/karvio-update
install -m 755 "$SRC/server/deploy/backup.sh" /usr/local/bin/karvio-backup
install -m 755 "$SRC/server/deploy/rollback.sh" /usr/local/bin/karvio-rollback
install -m 755 "$SRC/server/deploy/nightly.sh" /usr/local/bin/karvio-nightly
install -m 755 "$SRC/server/deploy/drive-backup-setup.sh" /usr/local/bin/karvio-drive-backup-setup
install -m 755 "$SRC/server/deploy/restore-server.sh" /usr/local/bin/karvio-restore-server
# Nightly backup at 00:00 Dhaka (replaces the old 02:30 database-only job).
rm -f /etc/cron.d/karvio-backup
echo '0 18 * * * root /usr/local/bin/karvio-nightly >> /srv/karvio/logs/nightly.log 2>&1' > /etc/cron.d/karvio-nightly
# Caddy settings from this release, for this domain (kept as they are if the new file has a mistake).
DOMAIN="$(. /etc/karvio/karvio.env; echo "$KARVIO_BASE_DOMAIN")"
sed "s/karvioerp\.com/$DOMAIN/g" "$SRC/server/deploy/Caddyfile" > /etc/caddy/Caddyfile.new
if (set -a; . /etc/default/caddy; set +a; caddy validate --config /etc/caddy/Caddyfile.new --adapter caddyfile >/dev/null 2>&1); then
  mv /etc/caddy/Caddyfile.new /etc/caddy/Caddyfile; systemctl reload caddy || systemctl restart caddy
else
  rm -f /etc/caddy/Caddyfile.new; echo "Warning: the new Caddyfile did not validate; kept the old one"
fi

sudo -u karvio karvio init
# A copy of every shop before its database changes (kept 7 days, like the nightly copies).
sudo -u karvio /usr/local/bin/karvio-backup "pre-update-$REL" >/dev/null && echo "==> Databases copied to /srv/karvio/backups/pre-update-$REL"
sudo -u karvio karvio migrate
systemctl restart karvio 9>&-
for i in $(seq 1 20); do curl -fsS http://127.0.0.1:8787/healthz >/dev/null 2>&1 && break; sleep 1; done
curl -fsS http://127.0.0.1:8787/healthz >/dev/null && echo "==> Karvio $REL is live" || { echo "Karvio did not start; see: journalctl -u karvio -n 50"; exit 1; }
ls -1dt /srv/karvio/releases/* | tail -n +6 | xargs -r rm -rf   # keep the last 5 releases
