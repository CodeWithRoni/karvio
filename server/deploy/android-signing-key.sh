#!/usr/bin/env bash
# Make the Android signing key once (any Linux machine with openssl; the VPS is fine). Run as root:
#   bash /srv/karvio-src/server/deploy/android-signing-key.sh
# Every Karvio APK is then signed with this same key, so updates install over the old app.
# It asks for a password, saves the key to /root/karvio-android-signing.p12 and prints the two values for
# GitHub (Settings → Secrets and variables → Actions): ANDROID_SIGNING_P12 and ANDROID_SIGNING_PASSWORD (the
# password you typed). KEEP A COPY of the .p12 file and the password somewhere safe: if they are lost, the
# installed apps can never be updated, only uninstalled and installed again.
set -euo pipefail
OUT="${1:-/root/karvio-android-signing.p12}"
[ -e "$OUT" ] && { echo "$OUT already exists. Use it (see the end of this script), or move it away to make a new key."; exit 1; }
read -rsp "Password for the signing key (at least 12 characters): " PW; echo
read -rsp "Same password again: " PW2; echo
[ "$PW" = "$PW2" ] || { echo "The two passwords are different."; exit 1; }
[ "${#PW}" -ge 12 ] || { echo "Use at least 12 characters."; exit 1; }
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
umask 077
openssl req -x509 -newkey rsa:4096 -sha256 -days 10000 -nodes -subj "/CN=Karvio/O=Karvio/C=BD" \
  -keyout "$TMP/key.pem" -out "$TMP/cert.pem" 2>/dev/null
PW="$PW" openssl pkcs12 -export -name karvio -inkey "$TMP/key.pem" -in "$TMP/cert.pem" -passout env:PW -out "$OUT"
chmod 600 "$OUT"
cat <<EOF

Saved: $OUT   (copy it to a safe place, e.g. a USB drive, together with the password)

GitHub → Settings → Secrets and variables → Actions → New repository secret:
  ANDROID_SIGNING_PASSWORD = the password you just typed
  ANDROID_SIGNING_P12      = the long text below (one line)

$(base64 -w0 "$OUT")

EOF
