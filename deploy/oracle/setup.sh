#!/bin/bash
# Tawseela — one-time setup of a free Oracle Cloud "Always Free" Ubuntu server.
# Paste this whole file as "cloud-init script" when creating the instance. It contains no secrets:
# the app's data and keys are copied later from the old server with a one-time code (see server/lib/migration.js).
set -euo pipefail
exec > >(tee -a /var/log/tawseela-setup.log) 2>&1
echo "== Tawseela setup started $(date -u)"

REPO="https://github.com/Q8Kush/tawssela-app2.git"
OLD_SERVER="https://tawseela-production-7e6fe782.up.railway.app"
APP=/opt/tawseela/app
DATA=/var/lib/tawseela

export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y git curl ca-certificates iptables-persistent sqlite3

# Swap so the small free VM never runs out of memory.
if ! swapon --show | grep -q /swapfile; then
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
  echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

# Node.js 24 (official build, checksum verified).
case "$(uname -m)" in aarch64) NARCH=arm64 ;; x86_64) NARCH=x64 ;; *) echo "unsupported CPU"; exit 1 ;; esac
cd /tmp
curl -fsSLO https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt
NODE_TAR=$(grep -o "node-v24[0-9.]*-linux-${NARCH}.tar.xz" SHASUMS256.txt | head -1)
curl -fsSLO "https://nodejs.org/dist/latest-v24.x/${NODE_TAR}"
grep " ${NODE_TAR}\$" SHASUMS256.txt | sha256sum -c -
mkdir -p /opt/node && tar -xJf "${NODE_TAR}" -C /opt/node --strip-components=1
ln -sf /opt/node/bin/node /usr/local/bin/node && ln -sf /opt/node/bin/npm /usr/local/bin/npm
node -v

# Caddy (automatic HTTPS certificates).
curl -fsSL -o /usr/local/bin/caddy "https://caddyserver.com/api/download?os=linux&arch=${NARCH}"
chmod +x /usr/local/bin/caddy && /usr/local/bin/caddy version
id caddy >/dev/null 2>&1 || useradd -r -m -d /var/lib/caddy -s /usr/sbin/nologin caddy

# App (code is read-only for the service user; only the data folder is writable).
id tawseela >/dev/null 2>&1 || useradd -r -s /usr/sbin/nologin tawseela
mkdir -p /opt/tawseela "$DATA" /etc/tawseela
[ -d "$APP/.git" ] || git clone --depth 50 "$REPO" "$APP"
chown -R tawseela:tawseela "$DATA" && chmod 700 "$DATA"

# Public address: https://<ip-with-dashes>.sslip.io (free, no domain purchase needed).
IP=$(curl -fsS https://api.ipify.org || curl -fsS https://ifconfig.me)
HOST="${IP//./-}.sslip.io"
if [ ! -f /etc/tawseela/env ]; then
  cat > /etc/tawseela/env <<ENV
NODE_ENV=production
HOST=127.0.0.1
PORT=8080
DATA_DIR=$DATA
PUBLIC_URL=https://$HOST
AWAIT_MIGRATION=1
MIGRATION_SOURCE=$OLD_SERVER
LOG_REQUESTS=false
ENV
  chmod 600 /etc/tawseela/env
fi
echo "$HOST" > /etc/tawseela/host

cat > /etc/caddy.Caddyfile <<CADDY
$HOST {
  encode gzip
  reverse_proxy 127.0.0.1:8080 {
    header_up X-Real-IP {remote_host}
  }
}
CADDY

cat > /etc/systemd/system/tawseela.service <<'UNIT'
[Unit]
Description=Tawseela app
After=network-online.target
Wants=network-online.target
[Service]
User=tawseela
EnvironmentFile=/etc/tawseela/env
WorkingDirectory=/opt/tawseela/app
ExecStart=/usr/local/bin/node --disable-warning=ExperimentalWarning server/index.js
Restart=always
RestartSec=2
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=/var/lib/tawseela
ProtectHome=true
PrivateTmp=true
[Install]
WantedBy=multi-user.target
UNIT

cat > /etc/systemd/system/caddy.service <<'UNIT'
[Unit]
Description=Caddy (HTTPS)
After=network-online.target
Wants=network-online.target
[Service]
User=caddy
ExecStart=/usr/local/bin/caddy run --config /etc/caddy.Caddyfile --adapter caddyfile
Restart=always
AmbientCapabilities=CAP_NET_BIND_SERVICE
Environment=XDG_DATA_HOME=/var/lib/caddy XDG_CONFIG_HOME=/var/lib/caddy
[Install]
WantedBy=multi-user.target
UNIT

# Auto-update from GitHub every 2 minutes: tests must pass and the new version must answer, otherwise it rolls back.
cat > /etc/systemd/system/tawseela-update.service <<'UNIT'
[Unit]
Description=Tawseela safe auto-update
[Service]
Type=oneshot
ExecStart=/bin/bash /opt/tawseela/app/deploy/oracle/update.sh
UNIT
cat > /etc/systemd/system/tawseela-update.timer <<'UNIT'
[Unit]
Description=Check GitHub for Tawseela updates
[Timer]
OnBootSec=3min
OnUnitActiveSec=2min
[Install]
WantedBy=timers.target
UNIT

# Open the web ports in Ubuntu's firewall (Oracle images block them by default).
for p in 443 80; do
  iptables -C INPUT -p tcp --dport $p -m state --state NEW -j ACCEPT 2>/dev/null || iptables -I INPUT 1 -p tcp --dport $p -m state --state NEW -j ACCEPT
done
netfilter-persistent save

systemctl daemon-reload
systemctl enable --now tawseela caddy tawseela-update.timer
echo "== Tawseela setup finished $(date -u) — https://$HOST"
