#!/usr/bin/env bash
# Let GitHub's "Deploy to VPS" button update this server — and do nothing else. Run once on the VPS as root:
#   bash /srv/karvio-src/server/deploy/enable-github-deploy.sh <VPS IP>
# Creates the user karvio-deploy, whose only possible command is `karvio-update <commit>`, makes a new SSH
# key for it, and prints the three values to store in GitHub (Settings → Secrets and variables → Actions):
#   VPS_HOST, VPS_KNOWN_HOSTS and VPS_SSH_KEY. Run it again to replace the key (the old one stops working).
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run as root."; exit 1; }
HOST="${1:-}"
echo "$HOST" | grep -Eq '^[0-9]{1,3}(\.[0-9]{1,3}){3}$|^[a-z0-9.-]+\.[a-z]{2,}$' || { echo "Usage: bash enable-github-deploy.sh <VPS IP>"; exit 1; }
[ -x /usr/local/bin/karvio-update ] || { echo "Install Karvio first (install.sh)."; exit 1; }

id karvio-deploy >/dev/null 2>&1 || useradd --create-home --shell /bin/bash karvio-deploy
passwd -l karvio-deploy >/dev/null

# The only thing that key can run: "deploy <full commit id>".
cat > /usr/local/bin/karvio-ci-gate <<'GATE'
#!/usr/bin/env bash
set -euo pipefail
if [[ "${SSH_ORIGINAL_COMMAND:-}" =~ ^deploy\ ([0-9a-f]{40})$ ]]; then
  exec sudo -n /usr/local/bin/karvio-update "${BASH_REMATCH[1]}"
fi
echo "Only 'deploy <commit>' is allowed here." >&2
exit 1
GATE
chmod 755 /usr/local/bin/karvio-ci-gate
echo 'karvio-deploy ALL=(root) NOPASSWD: /usr/local/bin/karvio-update' > /etc/sudoers.d/karvio-deploy.tmp
chmod 440 /etc/sudoers.d/karvio-deploy.tmp
visudo -cf /etc/sudoers.d/karvio-deploy.tmp >/dev/null && mv /etc/sudoers.d/karvio-deploy.tmp /etc/sudoers.d/karvio-deploy

TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
ssh-keygen -q -t ed25519 -N '' -C "github-deploy@$(hostname)" -f "$TMP/key"
install -d -m 700 -o karvio-deploy -g karvio-deploy /home/karvio-deploy/.ssh
echo "restrict,command=\"/usr/local/bin/karvio-ci-gate\" $(cat "$TMP/key.pub")" > /home/karvio-deploy/.ssh/authorized_keys
chown karvio-deploy:karvio-deploy /home/karvio-deploy/.ssh/authorized_keys
chmod 600 /home/karvio-deploy/.ssh/authorized_keys

KNOWN=""
for f in /etc/ssh/ssh_host_ed25519_key.pub /etc/ssh/ssh_host_ecdsa_key.pub /etc/ssh/ssh_host_rsa_key.pub; do
  [ -f "$f" ] && KNOWN+="$HOST $(cut -d' ' -f1,2 "$f")"$'\n'
done

cat <<EOF

GitHub deploy is ready. In GitHub open: your repository → Settings → Secrets and variables → Actions →
New repository secret, and add these three (copy each value exactly, nothing else):

── VPS_HOST ─────────────────────────────────────────────
$HOST
── VPS_KNOWN_HOSTS ──────────────────────────────────────
${KNOWN%$'\n'}
── VPS_SSH_KEY (all lines, BEGIN to END) ────────────────
$(cat "$TMP/key")
─────────────────────────────────────────────────────────
This key is not kept on the server. Do not send it to anyone else; if it leaks, run this script again.
EOF
