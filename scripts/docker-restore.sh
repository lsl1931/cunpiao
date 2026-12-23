#!/usr/bin/env bash
# 把一份备份恢复到 Docker 命名卷，并启动容器。
# 会先校验备份完整性、管理员存在、数据库版本，并严格核对备份的站点身份与当前包 SITE_ID 一致！
# 用法：sudo bash scripts/docker-restore.sh backups/tickets-YYYYMMDDTHHMMSSZ.sqlite3
set -euo pipefail
cd "$(dirname "$0")/.."

backup="${1:-}"
if [ -z "$backup" ] || [ ! -f "$backup" ]; then
  echo "用法：sudo bash scripts/docker-restore.sh <备份文件.sqlite3>" >&2
  exit 1
fi
backup="$(realpath "$backup")"

# 从 docker-compose.yml 读取当前包配置的镜像，避免旧版硬编码 1.0.0 / 2.0.0 混用。
image="${CUNPIAO_IMAGE:-$(docker compose config --images | head -n 1)}"
volume="${CUNPIAO_VOLUME:-cunpiao_data}"

# 读取当前包的站点身份（compose environment 中写死的 SITE_ID）。
expected_site_id="${SITE_ID:-$(docker compose config | sed -n 's/^[[:space:]]*SITE_ID:[[:space:]]*//p' | head -n 1 | tr -d "\"'[:space:]")}"
if [ -z "$expected_site_id" ] && [ -f .env ]; then
  expected_site_id="$(awk -F= '/^SITE_ID=/ {print $2}' .env | tail -n 1 | tr -d '[:space:]\"')"
fi

if ! docker image inspect "$image" >/dev/null 2>&1; then
  docker compose build
fi

echo "检查备份文件与站点归属（目标站点：${expected_site_id:-未指定}）：$backup"
docker run --rm \
  --user root \
  -e SITE_ID="${expected_site_id}" \
  -v "${backup}:/restore/backup.sqlite3:ro" \
  --entrypoint node "$image" scripts/verify-backup.mjs /restore/backup.sqlite3

echo "再次确认：此操作将覆盖数据卷 ${volume} 中的数据库！3 秒后开始（Ctrl+C 取消）..."
sleep 3

# 先停应用，确保没有写入正在进行；命名卷保留。
docker compose stop cunpiao >/dev/null 2>&1 || true

docker run --rm --user root \
  -v "${volume}:/app/storage" \
  -v "${backup}:/restore/backup.sqlite3:ro" \
  --entrypoint sh "$image" -c '
    set -eu
    rm -f /app/storage/tickets.sqlite3 /app/storage/tickets.sqlite3-wal /app/storage/tickets.sqlite3-shm
    cp /restore/backup.sqlite3 /app/storage/tickets.sqlite3
    chown -R node:node /app/storage
    chmod 640 /app/storage/tickets.sqlite3
  '

docker compose up -d
echo "恢复完成，容器已重新启动。请访问 /healthz 并核对站点标题与记录条数。"
