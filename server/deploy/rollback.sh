#!/usr/bin/env bash
# Go back to an earlier Karvio release on this VPS. Run as root:
#   karvio-rollback            list the releases kept here (newest first)
#   karvio-rollback previous   the release before the current one
#   karvio-rollback <release>  a release by name, as listed
# This switches the code and the web app only. Shop databases stay as they are: if an update changed
# them, restore the copy made just before it (shown below) with pg_restore.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run as root."; exit 1; }
cd /srv/karvio/releases
CURRENT="$(basename "$(readlink -f /srv/karvio/current)")"
mapfile -t ALL < <(ls -1t)

if [ $# -eq 0 ]; then
  for r in "${ALL[@]}"; do
    rev="$(cat "$r/REVISION" 2>/dev/null | cut -c1-7 || true)"
    printf '%s %s%s\n' "$([ "$r" = "$CURRENT" ] && echo '*' || echo ' ')" "$r" "${rev:+  (commit $rev)}"
  done
  echo; echo "* = running now. Use: karvio-rollback previous   or   karvio-rollback <release>"
  exit 0
fi

TARGET="$1"
if [ "$TARGET" = previous ]; then
  TARGET=""
  for i in "${!ALL[@]}"; do [ "${ALL[$i]}" = "$CURRENT" ] && TARGET="${ALL[$((i + 1))]:-}"; done
  [ -n "$TARGET" ] || { echo "No earlier release is kept here."; exit 1; }
fi
echo "$TARGET" | grep -Eq '^[0-9]{14}(-[0-9a-f]+)?$' && [ -d "$TARGET/server" ] || { echo "No release \"$TARGET\". Run karvio-rollback to see the list."; exit 1; }
[ "$TARGET" != "$CURRENT" ] || { echo "$TARGET is already running."; exit 0; }

exec 9>/run/karvio-update.lock
flock -n 9 || { echo "An update is running. Try again when it finishes."; exit 1; }
ln -sfn "/srv/karvio/releases/$TARGET" /srv/karvio/current
# Old on-demand files (assets/) stay 30 days: a page opened before the switch still loads its PDF export,
# QR or page files by their old names. Files of the release now live are never removed.
mkdir -p /srv/karvio/app/assets
rsync -a --checksum --delete --exclude '/assets/' "/srv/karvio/releases/$TARGET/app/" /srv/karvio/app/
rsync -a "/srv/karvio/releases/$TARGET/app/assets/" /srv/karvio/app/assets/
find /srv/karvio/app/assets -type f -mtime +30 -print0 | while IFS= read -r -d '' f; do [ -e "/srv/karvio/releases/$TARGET/app/assets/${f##*/}" ] || rm -f "$f"; done
chown -R karvio:karvio /srv/karvio/app
systemctl restart karvio 9>&-
for i in $(seq 1 20); do curl -fsS http://127.0.0.1:8787/healthz >/dev/null 2>&1 && break; sleep 1; done
curl -fsS http://127.0.0.1:8787/healthz >/dev/null && echo "Running $TARGET again (was $CURRENT)." || { echo "Karvio did not start; see: journalctl -u karvio -n 50"; exit 1; }
if [ -d "/srv/karvio/backups/pre-update-$CURRENT" ]; then
  echo "Databases as they were before $CURRENT: /srv/karvio/backups/pre-update-$CURRENT"
  echo "Restore one shop only if that update changed its data:"
  echo "  sudo -u karvio pg_restore --clean --if-exists -d karvio_shop_<shop> /srv/karvio/backups/pre-update-$CURRENT/karvio_shop_<shop>.dump"
fi
