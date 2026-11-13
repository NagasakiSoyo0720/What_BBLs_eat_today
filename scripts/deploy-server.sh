#!/usr/bin/env bash
# 在 Linux 服务器上执行（root/sudo）：部署 sched-server。
#
# 用法（把发布包与本脚本放同一目录）：
#   sudo FIXED_PASSWORD='<统一固定密码>' ADMIN_USERNAME='<首个管理员>' \
#        bash deploy-server.sh sched-server-3.0.0-linux-x86_64.tar.gz
#
# 可选：LISTEN_ADDR（默认 0.0.0.0:8443）。
# 不修改系统 PATH；.env 不进 Git、不进包；密码不出现在日志与响应。
set -euo pipefail

FIXED_PASSWORD="${FIXED_PASSWORD:?需要 FIXED_PASSWORD}"
ADMIN_USERNAME="${ADMIN_USERNAME:?需要 ADMIN_USERNAME}"
LISTEN_ADDR="${LISTEN_ADDR:-0.0.0.0:8443}"
TARBALL="${1:?用法: bash deploy-server.sh <sched-server-*.tar.gz>}"

ARCH="$(uname -m)"
if [ "$ARCH" != "x86_64" ]; then
  echo "当前架构 $ARCH；发布包为 x86_64（需 aarch64 构建时另发）" >&2
  exit 1
fi

id sched >/dev/null 2>&1 || useradd -r -s /usr/sbin/nologin sched
mkdir -p /opt/sched
tar -xzf "$TARBALL" -C /opt/sched
chmod +x /opt/sched/sched-server

if [ ! -f /opt/sched/.env ]; then
  cat > /opt/sched/.env <<EOF
FIXED_PASSWORD=${FIXED_PASSWORD}
ADMIN_USERNAME=${ADMIN_USERNAME}
DATABASE_PATH=/opt/sched/data/sched.db
CERT_DIR=/opt/sched/data/certs
BACKUP_DIR=/opt/sched/data/backups
LISTEN_ADDR=${LISTEN_ADDR}
EOF
  chmod 600 /opt/sched/.env
else
  echo "保留已有 /opt/sched/.env（不覆盖）"
fi

chown -R sched:sched /opt/sched
cp /opt/sched/sched-server.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now sched-server
sleep 2
systemctl --no-pager status sched-server | head -5 || true
echo "---- TLS fingerprint（带外交给客户端打包者）----"
journalctl -u sched-server --no-pager 2>/dev/null | grep -o 'fingerprint_sha256[^ ]*' | tail -1 || true
echo "---- 检查端口 ----"
ss -lntp 2>/dev/null | grep -E '8443|${LISTEN_ADDR##*:}' || true
