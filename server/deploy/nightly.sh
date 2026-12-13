#!/usr/bin/env bash
# The whole server, every night at 00:00 Dhaka (cron runs it as root; installed as karvio-nightly).
#   1. A copy of every database on this VPS (karvio-backup: the control database behind karvio.bd and
#      admin.karvio.bd, and every shop, including shops added later). Kept 7 days in /srv/karvio/backups.
#   2. If Google Drive backup is set up (karvio-drive-backup-setup): one file with those databases and the
#      server settings, locked with the owner's password, uploaded to the owner's Google Drive. The last
#      30 days are kept there. karvio-restore-server puts it back on any new VPS.
# Run it by hand any time:  karvio-nightly
set -euo pipefail
export HOME=/root
cd /   # cron and root shells start in /root, which the karvio user cannot enter (find fails there)
[ "$(id -u)" = 0 ] || { echo "Run as root."; exit 1; }
exec 8>/run/karvio-nightly.lock
flock -n 8 || { echo "A backup is already running."; exit 1; }

STAMP="$(TZ=Asia/Dhaka date +%Y-%m-%d_%H%M)"
DAY="${STAMP%_*}"
log() { echo "$(TZ=Asia/Dhaka date '+%F %T') $*"; }

log "Database copies -> /srv/karvio/backups/$DAY"
sudo -u karvio /usr/local/bin/karvio-backup "$DAY"

CONF=/etc/karvio/offsite.env PASS=/etc/karvio/offsite.pass
if [ ! -f "$CONF" ] || [ ! -f "$PASS" ]; then
  log "Google Drive backup is not set up (karvio-drive-backup-setup); only the copies on this VPS were made."
  exit 0
fi
. "$CONF"
: "${KARVIO_OFFSITE_REMOTE:?missing in $CONF}"
KEEP="${KARVIO_OFFSITE_KEEP_DAYS:-30}"

# The bundle: databases + server settings + a short description. Made in a private folder, and only
# the locked (encrypted) file is ever written: the plain archive goes straight through gpg.
OUT=/var/backups/karvio-offsite
mkdir -p "$OUT"; chmod 700 "$OUT"
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
mkdir -p "$WORK/etc"
cp /etc/karvio/karvio.env "$WORK/etc/karvio.env"
[ -f /etc/default/caddy ] && cp /etc/default/caddy "$WORK/etc/default-caddy"
[ -f /root/karvio-android-signing.p12 ] && cp /root/karvio-android-signing.p12 "$WORK/etc/karvio-android-signing.p12"
set -a; . /etc/karvio/karvio.env; set +a
{
  echo "made=$STAMP (Asia/Dhaka)"
  echo "domain=$KARVIO_BASE_DOMAIN"
  echo "revision=$(cat /srv/karvio/current/REVISION 2>/dev/null || echo unknown)"
  echo "server=$(hostname)"
  echo "shops=$(sudo -u karvio psql -d "$KARVIO_CONTROL_DB" -tAc "select string_agg(subdomain, ' ' order by subdomain) from shops")"
} > "$WORK/MANIFEST"
NAME="karvio-server-$STAMP.tar.gpg"
# The database copies go in straight from /srv/karvio/backups/<day> (stored as databases/), not copied first.
tar -c -C "$WORK" MANIFEST etc -C /srv/karvio/backups --transform "s|^$DAY|databases|" "$DAY" \
  | gpg --batch --yes --quiet --pinentry-mode loopback --passphrase-file "$PASS" \
        --symmetric --cipher-algo AES256 --compress-algo none -o "$OUT/$NAME.tmp"
mv "$OUT/$NAME.tmp" "$OUT/$NAME"
log "Locked file: $NAME ($(du -h "$OUT/$NAME" | cut -f1))"

# Upload (rclone checks the file after uploading), then remove Drive copies older than $KEEP days.
rclone copyto "$OUT/$NAME" "$KARVIO_OFFSITE_REMOTE/$NAME" --retries 5 --low-level-retries 20
log "Uploaded to Google Drive: $KARVIO_OFFSITE_REMOTE/$NAME"
rclone delete "$KARVIO_OFFSITE_REMOTE" --min-age "${KEEP}d" --include 'karvio-server-*.tar.gpg' || log "Could not remove old Drive copies (will try again tomorrow)"
# Here only the last 3 locked files are kept (the database copies above are the 7-day local history).
ls -1t "$OUT"/karvio-server-*.tar.gpg 2>/dev/null | tail -n +4 | xargs -r rm -f
echo "$STAMP ok $NAME" > /srv/karvio/logs/offsite-last.txt
log "Done."
