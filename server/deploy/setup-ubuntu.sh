#!/usr/bin/env bash
# One-time setup of a fresh Ubuntu 24.04 VPS for Karvio. Run as root:
#   KARVIO_BASE_DOMAIN=karvio.bd KARVIO_ADMIN_EMAIL=you@example.com bash setup-ubuntu.sh
# Installs PostgreSQL 16, Node.js 22 and Caddy, adds 2 GB swap, a firewall, the karvio user,
# the database roles and the shop list. The database password is generated here and only
# written to /etc/karvio/karvio.env — it is never printed.
set -euo pipefail
: "${KARVIO_BASE_DOMAIN:?set KARVIO_BASE_DOMAIN, e.g. karvio.bd}"
: "${KARVIO_ADMIN_EMAIL:?set KARVIO_ADMIN_EMAIL, used for certificate notices}"
HERE="$(cd "$(dirname "$0")" && pwd)"
export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a

apt-get update
apt-get -y upgrade
apt-get -y install curl ca-certificates gnupg ufw rsync git sudo unattended-upgrades postgresql-16

# Node.js 22 (NodeSource)
if ! command -v node >/dev/null || ! node -v | grep -q '^v22'; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get -y install nodejs
fi
# Caddy (official repository)
if ! command -v caddy >/dev/null; then
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update && apt-get -y install caddy
fi

# 2 GB swap so a busy moment never kills PostgreSQL.
if ! swapon --show | grep -q /swapfile; then
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
  echo '/swapfile none swap sw 0 0' >> /etc/fstab
  echo 'vm.swappiness=10' > /etc/sysctl.d/90-karvio.conf && sysctl -p /etc/sysctl.d/90-karvio.conf
fi

# Firewall: SSH and web only. PostgreSQL and the Node server stay on localhost.
ufw allow OpenSSH
ufw allow 80/tcp
ufw allow 443/tcp
ufw --force enable

# Karvio user and folders.
id karvio >/dev/null 2>&1 || useradd --system --create-home --home-dir /srv/karvio --shell /bin/bash karvio
mkdir -p /srv/karvio/{releases,app,logs,backups} /etc/karvio
chown -R karvio:karvio /srv/karvio
# Ubuntu makes a new home folder private (750); Caddy must reach the web app inside it (/srv/karvio/app).
# 711: others may pass through but not list it. Backups stay 700 (backup.sh).
chmod 711 /srv/karvio

# PostgreSQL: tuning, roles, shop list.
install -m 644 "$HERE/postgresql-2gb.conf" /etc/postgresql/16/main/conf.d/karvio.conf
systemctl restart postgresql
sudo -u postgres psql -q -v ON_ERROR_STOP=1 -f "$HERE/../lib/roles.sql"
if [ ! -f /etc/karvio/karvio.env ]; then
  PW="$(openssl rand -hex 24)"
  sudo -u postgres psql -q -c "alter role karvio password '$PW'"
  cat > /etc/karvio/karvio.env <<EOF
KARVIO_BASE_DOMAIN=$KARVIO_BASE_DOMAIN
KARVIO_ADMIN_EMAIL=$KARVIO_ADMIN_EMAIL
KARVIO_PORT=8787
KARVIO_CONTROL_DB=karvio_control
PGHOST=127.0.0.1
PGPORT=5432
PGUSER=karvio
PGPASSWORD=$PW
EOF
  unset PW
fi
chown root:karvio /etc/karvio/karvio.env && chmod 640 /etc/karvio/karvio.env
sudo -u postgres psql -tAc "select 1 from pg_database where datname='karvio_control'" | grep -q 1 || sudo -u postgres createdb -O karvio karvio_control

# Caddy and the service file (the code itself arrives with update.sh).
grep -q KARVIO_ADMIN_EMAIL /etc/default/caddy 2>/dev/null || echo "KARVIO_ADMIN_EMAIL=$KARVIO_ADMIN_EMAIL" >> /etc/default/caddy
mkdir -p /etc/systemd/system/caddy.service.d
printf '[Service]\nEnvironmentFile=-/etc/default/caddy\n' > /etc/systemd/system/caddy.service.d/karvio.conf
sed "s/karvioerp\.com/$KARVIO_BASE_DOMAIN/g" "$HERE/Caddyfile" > /etc/caddy/Caddyfile
install -m 644 "$HERE/karvio.service" /etc/systemd/system/karvio.service
install -m 755 "$HERE/backup.sh" /usr/local/bin/karvio-backup
install -m 755 "$HERE/nightly.sh" /usr/local/bin/karvio-nightly
install -m 755 "$HERE/drive-backup-setup.sh" /usr/local/bin/karvio-drive-backup-setup
install -m 755 "$HERE/restore-server.sh" /usr/local/bin/karvio-restore-server
# Every night at 00:00 Dhaka (18:00 UTC): database copies here, and the Google Drive backup once set up.
rm -f /etc/cron.d/karvio-backup
echo '0 18 * * * root /usr/local/bin/karvio-nightly >> /srv/karvio/logs/nightly.log 2>&1' > /etc/cron.d/karvio-nightly
systemctl daemon-reload
systemctl enable karvio caddy
systemctl restart caddy
echo "Server setup done."
