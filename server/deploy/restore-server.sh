#!/usr/bin/env bash
# Move the whole Karvio server to this VPS from a Google Drive backup (installed as karvio-restore-server).
# On a NEW VPS, as root:
#   1. curl -fsSL https://raw.githubusercontent.com/CodeWithRoni/karvio/main/server/deploy/install.sh | bash -s -- karvio.bd you@example.com
#   2. log out, log in again with:  ssh -L 53682:127.0.0.1:53682 root@<new-vps-ip>
#   3. karvio-restore-server                     the newest backup on the Drive
#      karvio-restore-server <file name>         a chosen one (it lists them)
#      karvio-restore-server /path/to/file.tar.gpg   a file already on this VPS
#   4. point the domain's DNS (karvio.bd, *.karvio.bd) to this VPS.
# It replaces every database on this VPS (karvio.bd, admin.karvio.bd and all shops) and the server
# settings with the ones in the backup, brings the code up to date and starts Karvio.
set -euo pipefail
export HOME=/root
[ "$(id -u)" = 0 ] || { echo "Run as root."; exit 1; }
[ -f /etc/karvio/karvio.env ] || { echo "Install Karvio on this VPS first (install.sh), then run this again."; exit 1; }
REMOTE="karvio-drive:Karvio server backup"
ARG="${1:-}"
DL=/var/backups/karvio-restore
mkdir -p "$DL"; chmod 700 "$DL"
command -v gpg >/dev/null || { DEBIAN_FRONTEND=noninteractive apt-get -y -q install gnupg >/dev/null; }

# 1. The backup file.
if [ -n "$ARG" ] && [ -f "$ARG" ]; then
  FILE="$ARG"
else
  [ -x /usr/local/bin/karvio-drive-backup-setup ] || { echo "karvio-drive-backup-setup is missing: run karvio-update first."; exit 1; }
  /usr/local/bin/karvio-drive-backup-setup --connect-only
  LIST="$(rclone lsf "$REMOTE" --include 'karvio-server-*.tar.gpg' | sort)"
  [ -n "$LIST" ] || { echo "No backups in the Google Drive folder \"Karvio server backup\" of this Google account."; exit 1; }
  echo "Backups on the Drive (newest last):"; echo "$LIST" | tail -n 10 | sed 's/^/  /'
  NAME="${ARG:-$(echo "$LIST" | tail -n 1)}"
  echo "$LIST" | grep -qx "$NAME" || { echo "No backup named $NAME on the Drive."; exit 1; }
  echo "==> Downloading $NAME"
  rclone copyto "$REMOTE/$NAME" "$DL/$NAME"
  FILE="$DL/$NAME"
fi

# 2. Unlock it into a private folder.
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
for try in 1 2 3; do
  read -rsp "Backup password: " PW; echo
  if printf '%s' "$PW" | gpg --batch --quiet --pinentry-mode loopback --passphrase-fd 0 --decrypt "$FILE" 2>/dev/null | tar -x -C "$WORK" 2>/dev/null \
     && [ -f "$WORK/MANIFEST" ]; then break; fi
  rm -rf "${WORK:?}"/*
  [ "$try" = 3 ] && { echo "Wrong password (or the file is damaged)."; exit 1; }
  echo "Wrong password. Try again."
done
echo; echo "This backup:"; sed 's/^/  /' "$WORK/MANIFEST"; echo
NEWDOMAIN="$(. "$WORK/etc/karvio.env"; echo "$KARVIO_BASE_DOMAIN")"
NOWDOMAIN="$(. /etc/karvio/karvio.env; echo "$KARVIO_BASE_DOMAIN")"
[ "$NEWDOMAIN" = "$NOWDOMAIN" ] || echo "Note: this VPS was installed for $NOWDOMAIN; after the restore it serves $NEWDOMAIN (from the backup)."
echo "Everything on THIS VPS (all shops, karvio.bd, admin.karvio.bd and the server settings) will be replaced."
read -rp "Type RESTORE to go on: " OK
[ "$OK" = RESTORE ] || { echo "Stopped. Nothing was changed."; exit 1; }

# 3. A copy of what is here now, just in case, then the databases from the backup.
sudo -u karvio /usr/local/bin/karvio-backup "before-restore-$(date -u +%Y%m%d%H%M%S)" >/dev/null 2>&1 || true
systemctl stop karvio
PGPW="$(. "$WORK/etc/karvio.env"; echo "$PGPASSWORD")"
echo "$PGPW" | grep -Eq '^[A-Za-z0-9]{16,200}$' || { echo "The database password in the backup looks wrong; stopped."; systemctl start karvio; exit 1; }
FAILED=0
CONTROL="$(. "$WORK/etc/karvio.env"; echo "$KARVIO_CONTROL_DB")"
for f in "$WORK/databases/$CONTROL.dump" $(ls "$WORK"/databases/*.dump | grep -v "/$CONTROL.dump$"); do
  db="$(basename "$f" .dump)"
  echo "$db" | grep -Eq '^[a-z0-9_]{1,63}$' || { echo "Skipped odd file name: $db"; FAILED=1; continue; }
  sudo -u postgres dropdb --if-exists --force "$db"
  if sudo -u postgres pg_restore --create --no-password -d postgres < "$f" 2>"$WORK/err.txt"; then
    echo "  restored $db"
  else
    # pg_restore also stops here for harmless notices; the database is there if it was created.
    if sudo -u postgres psql -tAc "select 1 from pg_database where datname='$db'" | grep -q 1; then echo "  restored $db (with warnings)"; sed 's/^/    /' "$WORK/err.txt" | head -5
    else echo "  FAILED $db"; sed 's/^/    /' "$WORK/err.txt" | head -10; FAILED=1; fi
  fi
done

# 4. Server settings from the backup (the database password must match them).
install -o root -g karvio -m 640 "$WORK/etc/karvio.env" /etc/karvio/karvio.env
printf "alter role karvio password '%s';\n" "$PGPW" | sudo -u postgres psql -q
unset PGPW PW
[ -f "$WORK/etc/default-caddy" ] && install -m 644 "$WORK/etc/default-caddy" /etc/default/caddy
if [ -f "$WORK/etc/karvio-android-signing.p12" ] && [ ! -f /root/karvio-android-signing.p12 ]; then
  install -m 600 "$WORK/etc/karvio-android-signing.p12" /root/karvio-android-signing.p12
fi

# 5. Latest code, database updates and start (also writes the web server settings for the domain).
echo "==> Bringing Karvio up to date and starting it"
/usr/local/bin/karvio-update

# 6. Keep the nightly Drive backup going from this VPS, with the same password.
if [ ! -f /etc/karvio/offsite.pass ] && rclone listremotes 2>/dev/null | grep -qx 'karvio-drive:'; then
  read -rp "Back up this VPS to the same Google Drive every night, with the same password? [Y/n] " A
  case "$A" in [nN]*) ;; *)
    read -rsp "Backup password once more: " PW; echo
    (umask 077; printf '%s' "$PW" > /etc/karvio/offsite.pass); unset PW
    (umask 077; printf "KARVIO_OFFSITE_REMOTE='%s'\nKARVIO_OFFSITE_KEEP_DAYS=30\n" "$REMOTE" > /etc/karvio/offsite.env)
    echo "  Nightly Drive backup is on." ;;
  esac
fi

IP="$(hostname -I 2>/dev/null | awk '{print $1}')"
echo
[ "$FAILED" = 0 ] && echo "Restore finished." || echo "Restore finished, but some databases FAILED (see above)."
cat <<EOF
Last step: at your domain's DNS, point these to this VPS ($IP):
  $NEWDOMAIN   *.$NEWDOMAIN   (A records)
Then switch off the old VPS (or its nightly backup), so only one server takes sales.
EOF
[ "$FAILED" = 0 ]
