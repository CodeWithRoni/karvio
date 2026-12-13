#!/usr/bin/env bash
# Set up the nightly whole-server backup to YOUR Google Drive (installed as karvio-drive-backup-setup).
# Run as root, logged in with this SSH command so the Google sign-in page opens on your own computer:
#   ssh -L 53682:127.0.0.1:53682 root@<vps-ip>
#   karvio-drive-backup-setup
# It connects your Google Drive (you sign in in your browser; Karvio only gets access to the files it
# makes itself), asks for a backup password, and makes the first backup. From then on karvio-nightly
# uploads one locked file every night at 00:00 Dhaka and keeps the last 30 days on the Drive.
#   karvio-drive-backup-setup --connect-only    only connect Google Drive (used by karvio-restore-server)
set -euo pipefail
export HOME=/root
[ "$(id -u)" = 0 ] || { echo "Run as root."; exit 1; }
REMOTE_NAME=karvio-drive
FOLDER="Karvio server backup"
CONF=/etc/karvio/offsite.env PASS=/etc/karvio/offsite.pass

if ! command -v rclone >/dev/null || ! command -v gpg >/dev/null; then
  echo "==> Installing rclone and gnupg"
  DEBIAN_FRONTEND=noninteractive apt-get -y -q install rclone gnupg >/dev/null
fi

# A connection left half-made by an earlier try (sign-in cancelled or failed) is removed first.
if rclone listremotes | grep -qx "$REMOTE_NAME:" && ! rclone lsd "$REMOTE_NAME:" --max-depth 1 >/dev/null 2>&1; then
  rclone config delete "$REMOTE_NAME"
fi
if ! rclone listremotes | grep -qx "$REMOTE_NAME:"; then
  cat <<'EOF'

==> Connect your Google Drive
A link starting with http://127.0.0.1:53682/auth appears below. Open it in the browser on your computer,
sign in with the Google account that should keep the backups, and press Allow.
(The link works only if you logged in with:  ssh -L 53682:127.0.0.1:53682 root@<vps-ip>
 If it does not open, press Ctrl+C, log out, log in with that command and run this again.)

EOF
  echo "Tip: the link is long and may wrap onto two lines. Copy ALL of it, up to the end of auth?state=..."
  echo
  # rclone's shared Google app is often at its sign-in limit, so your own Google "Desktop app" client is used
  # when you give one (Google Cloud Console -> Google Auth Platform -> Clients -> Create client -> Desktop app).
  read -rp "Your Google OAuth Client ID (press Enter to use rclone's shared one): " CID
  EXTRA=()
  if [ -n "$CID" ]; then read -rsp "Client secret: " CSEC; echo; EXTRA=("client_id=$CID" "client_secret=$CSEC"); fi
  if ! rclone config create "$REMOTE_NAME" drive scope=drive.file "${EXTRA[@]}" >/dev/null; then
    rclone config delete "$REMOTE_NAME" 2>/dev/null || true
    echo
    echo "Google Drive was not connected (the sign-in did not finish). Run karvio-drive-backup-setup again"
    echo "and open the whole link, including the part after auth?state="
    exit 1
  fi
fi
rclone mkdir "$REMOTE_NAME:$FOLDER"
rclone lsf "$REMOTE_NAME:$FOLDER" >/dev/null && echo "==> Google Drive connected (folder: $FOLDER)"
[ "${1:-}" = "--connect-only" ] && exit 0

if [ -f "$PASS" ]; then
  read -rp "A backup password is already set. Change it? Old backups keep their old password. [y/N] " A
  case "$A" in [yY]*) rm -f "$PASS" ;; esac
fi
if [ ! -f "$PASS" ]; then
  cat <<'EOF'

==> Backup password
Every backup file is locked with this password. You need it to restore on a new VPS.
Write it down and keep it safe (not on this server). If it is lost, the backups cannot be opened.
EOF
  while :; do
    read -rsp "Backup password (at least 12 characters): " P1; echo
    read -rsp "Same password again: " P2; echo
    [ "$P1" = "$P2" ] || { echo "The two passwords are different. Try again."; continue; }
    [ "${#P1}" -ge 12 ] || { echo "Use at least 12 characters."; continue; }
    break
  done
  (umask 077; printf '%s' "$P1" > "$PASS")
  unset P1 P2
fi
chmod 600 "$PASS"
(umask 077; printf "KARVIO_OFFSITE_REMOTE='%s:%s'\nKARVIO_OFFSITE_KEEP_DAYS=30\n" "$REMOTE_NAME" "$FOLDER" > "$CONF")

echo "==> Making the first backup now"
/usr/local/bin/karvio-nightly
echo
echo "Done. Every night at 00:00 (Dhaka) the whole server is backed up to your Google Drive,"
echo "folder \"$FOLDER\" (last 30 days). Log: /srv/karvio/logs/nightly.log"
