#!/usr/bin/env bash
# 在容器运行中导出安全一致的数据库备份到宿主机 ./backups/。
# 用法：sudo bash scripts/docker-backup.sh
set -euo pipefail
cd "$(dirname "$0")/.."

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
name="tickets-${stamp}.sqlite3"
inside="/app/storage/backup-${stamp}.sqlite3"
mkdir -p backups

docker compose exec -T cunpiao node scripts/backup-db.mjs "$inside"
docker compose cp "cunpiao:${inside}" "backups/${name}"
docker compose exec -T cunpiao rm -f "$inside" "${inside}-wal" "${inside}-shm"
chmod 0600 "backups/${name}"
if [ -n "${SUDO_USER:-}" ] && [ "${SUDO_USER}" != "root" ]; then
  chown "${SUDO_USER}:" "backups/${name}"
fi

echo "备份已保存：$(pwd)/backups/${name}"
