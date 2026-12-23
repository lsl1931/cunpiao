# 发布、备份、恢复与回滚手册（通用模板）

本手册适用于「一套后端代码 + 按站点配置打包」的所有发布。请先替换以下占位符为你自己的环境信息：

- `<primary-host>`：主站（林浩铭）服务器地址
- `<secondary-host>`：副站（错吻）服务器地址
- `<ssh-user>`：你的 SSH 登录用户（建议不用 root 或仅用密钥登录）

## 0. 三条红线

1. **一个包只去一台服务器**：`cunpiao-lin-haoming-*.zip` 只能上传到主站服务器，`cunpiao-cuowen-*.zip` 只能上传到副站服务器。两个站点的 `/opt/cunpiao/app` 目录、数据卷、数据库与管理员凭据互相独立，绝不交叉上传或互相拷目录。
2. **先备份、后更新，绝不 `down -v`**：每次部署前在目标服务器执行 `docker-backup.sh` 生成并验证备份。任何时候都不要执行 `docker compose down -v`（会删除数据卷）。数据卷保持名为 `cunpiao_data`、容器名 `cunpiao`，以便更新后沿用磁盘上的原有数据库。
3. **不覆盖线上 `.env`**：上传发布包时不要用本地 `.env` 或 `.env.example` 覆盖服务器已有 `.env`。核对 `.env` 是否被改动可用 `sha256sum .env` 比对哈希，不要把密码打印到终端或文档。

## 1. 日常开发与打包

```powershell
pnpm test             # 自动化测试
pnpm test:ui:all      # 两站浏览器验收
pnpm release:lin      # 主站发布包 dist/releases/cunpiao-lin-haoming-<版本>.zip
pnpm release:cuowen   # 副站发布包 dist/releases/cunpiao-cuowen-<版本>.zip
```

发布包内顶层目录为 `cunpiao/`，包含：`Dockerfile`、`docker-compose.yml`、`.env.example`、`SITE-MANIFEST.json`、`部署说明.txt`、`src/`、`public/`（目标站点前端）、`sites/<id>/site.config.mjs`、`scripts/`、`deploy/Caddyfile.example`。发布包不包含任何 `.env`、数据库、原始名单或测试脚本。

打包前请确保 `sites/<id>/site.config.mjs` 中的 `server` 占位（`YOUR_SERVER_IP` 等）已换成你自己的部署参数（仅本地填写，不要把真实服务器敏感信息提交回公开仓库）。

## 2. 数据库结构与首次迁移

- 合并前的旧版数据库：林浩铭早期 `v1`（无价目表）或 `v2`（有价目表、纯数字）；错吻早期 `v3`（有标签/附注）。
- 本版统一为 **`current_schema_version = 5`**：
  - `records` 统一具备 `number`（可空可负整数范围）、`tag`、`detail`、`level`（展示等级 1/2，默认 1，旧记录自动为 1 级）列；`simple` 模式站点始终把 `tag`/`detail` 存为空串并在接口隐藏；
  - 新增 `level_effects` 表保存 2 级特效 GIF（`image/gif` BLOB，≤10MB，sha256 版本），与记录、价目、收款码一同随数据库备份/恢复；
  - 新增 `site_meta` 表，运行时写入并核对 `site_id`（`lin-haoming` 或 `cuowen`）；旧库依据原表结构判断归属，拿错站配置会拒绝迁移；
  - 旧 v1/v2/v3 与上一版统一 v4 库均可直接就地迁移至 v5（`ALTER TABLE records ADD COLUMN level ... DEFAULT 1` / 重建旧列 / 建 `level_effects`）；全部迁移在一个事务内完成，保留记录、价目、收款码图片、等级特效、管理员密码哈希和会话。
- 使用 Docker 命名卷的已有部署：卷非空时 Docker 不会用镜像内的初始种子覆盖卷内数据库；种子（`scripts/init-seed-db.mjs` 在 Docker 构建阶段生成，schema v5、无管理员）只用于全新空卷。

## 3. 标准上线步骤（每次只操作一站）

```bash
# 本地：上传对应站点的发布包到该服务器的临时目录
scp dist/releases/cunpiao-lin-haoming-<版本>.zip <ssh-user>@<primary-host>:/tmp/

# 登录目标服务器并核对 IP / 主机名
ssh <ssh-user>@<primary-host>
hostname -I

# 进入部署目录，先做在线备份并确认备份非空、完整性通过
cd /opt/cunpiao/app
sudo bash scripts/docker-backup.sh
ls -lh backups/ | tail -n 3
sudo docker compose ps

# 解压到一个独立的版本目录（不要直接解压覆盖正在运行的目录）
sudo mkdir -p /opt/cunpiao/releases/<版本标签>
cd /opt/cunpiao/releases/<版本标签>
sudo unzip -o /tmp/cunpiao-lin-haoming-<版本>.zip
# （如服务器无 unzip，可用：python3 -m zipfile -e /tmp/<包名>.zip .）

# 同步到运行目录，但保护 .env、backups、storage、art-incoming
cd /opt/cunpiao/app
sudo rsync -a --checksum \
  --exclude='.env' --exclude='backups/' --exclude='storage/' --exclude='art-incoming/' \
  /opt/cunpiao/releases/<版本标签>/cunpiao/ /opt/cunpiao/app/
# 必须带 --checksum（或 --ignore-times）：不能只靠 size+mtime；相同大小且 mtime 相同的已改文件（如 docker-compose.yml）会被旧方式跳过。

# 确认 .env 未被改动（哈希与部署前一致），然后构建并启动
sha256sum .env
sudo docker compose up -d --build
sudo docker compose ps
sudo docker compose logs --tail=80 cunpiao
```

> 小提示：用 `ssh user@host "bash -s"` 从标准输入传脚本时，脚本里的 `docker compose exec` 会读取同一输入流，可能吞掉后续脚本行；建议把脚本 Base64 编码后远端 `echo <base64> | base64 -d | bash` 执行，或给交互式 exec 加 `< /dev/null`。

## 4. 上线后验收

1. **容器与健康检查**：`sudo docker compose ps` 显示 `Up ... (healthy)`，日志出现 `存票查询站已启动（...）`，无数据库身份报错。公网访问 `/healthz` 返回 `{"status":"ok"}`。
2. **站点身份**：打开首页确认标题、站名、Logo 与主题是目标站点的，不混入另一站名称。
3. **数据核对**：随机查几个姓名，确认存票数字与升级前一致；登录管理后台核对记录总数不变（升级前可记下条数），字段结构符合本站模式（simple 不出现多余标签/附注字段；extended 仍正常展示标签与附注）。
4. **价目与收款码**：`/admin/content` 与前台弹窗确认原有价目、已上传收款码原图仍在、显示正常（可对比升级前后图片 SHA256）。如本站从未上传收款码，应显示「尚未上传」空状态，面板切换正常隐藏。
5. **展示等级与等级特效**：后台 `/admin/effects` 可打开，1 级固定无特效、2 级显示当前 GIF 状态；记录编辑弹窗「展示等级」默认 1 级。升级前已有 2 级记录与特效应保留；不要在验收时擅自改动真实粉丝等级或上传真实素材。
6. **归档**：更新对应站点 `README.md` 与总览的线上版本、并打 Git 标签（例如 `deployed-<站点>-<版本>`）。

## 5. 回滚

统一版运行后数据库已是 v5；**所有更早版本镜像（最高支持 v2/v3/v4）看到 v5 都会拒绝启动**，所以不能只把镜像 tag 切回旧版就直接启动。

### 场景 A（首选）：仅界面/业务逻辑问题，无需回退数据库

若当前已有与 v5 兼容的先前/修复版本（保持 `CURRENT_SCHEMA_VERSION = 5`），直接重新打包发布或改回该镜像标签，不用动数据库，数据不丢。当前第一次上线 v5 尚无更早的兼容版本，请前向修复或走场景 B。

### 场景 B：必须退回旧镜像（v5 之前的版本）

必须先恢复升级前备份再切旧镜像：

```bash
cd /opt/cunpiao/app
# 1) 把当前 v5 库再备份一份留底（万一之后要找回上线后改动）
sudo bash scripts/docker-backup.sh

# 2) 用统一镜像的校验脚本核对备份归属与完整性
BACKUP_FILE="$(realpath backups/tickets-<升级前时间>.sqlite3)"
sudo docker run --rm -e SITE_ID=<lin-haoming|cuowen> \
  -v "${BACKUP_FILE}:/restore/backup.sqlite3:ro" \
  --entrypoint node "$(sudo docker compose config --images | head -n 1)" \
  scripts/verify-backup.mjs /restore/backup.sqlite3

# 3) 短暂停服，把备份写入数据卷（会覆盖当前库，务必确认备份正确）
sudo docker compose stop cunpiao
sudo docker run --rm --user root \
  -v "cunpiao_data:/app/storage" -v "${BACKUP_FILE}:/restore/backup.sqlite3:ro" \
  --entrypoint sh "$(sudo docker compose config --images | head -n 1)" -c '
    set -eu
    rm -f /app/storage/tickets.sqlite3 /app/storage/tickets.sqlite3-wal /app/storage/tickets.sqlite3-shm
    cp /restore/backup.sqlite3 /app/storage/tickets.sqlite3
    chown -R node:node /app/storage
    chmod 640 /app/storage/tickets.sqlite3
  '

# 4) 在 .env 中把 CUNPIAO_IMAGE 设为你的旧镜像标签（v5 之前的版本，如上一统一版或合并前旧镜像），然后：
sudo docker compose up -d --no-build
sudo docker compose ps
```

恢复后请立即检查首页、管理员登录与记录条数。回滚只保留备份时刻数据，升级后新增改动需从第 1 步的留底备份手工补录。

## 6. 日常备份、恢复与 HTTPS

- **在线备份**：服务器 `/opt/cunpiao/app` 下 `sudo bash scripts/docker-backup.sh`；备份在 `./backups/tickets-UTC时间.sqlite3`，权限 600。可下载一份到本地安全位置（本地 `dist/backups/` 已被 `.gitignore` 忽略）。
- **恢复备份**：`sudo bash scripts/docker-restore.sh backups/tickets-<时间>.sqlite3`。恢复前脚本会核对：完整性 `ok`、至少 1 个管理员、数据库版本不高于程序支持版本、且**备份站点的 `site_id` 必须与当前包一致**，错站备份会被拒绝。
- **启用 HTTPS（建议尽早）**：
  1. 域名 A 记录解析到你的服务器；
  2. 参考 `deploy/Caddyfile.example` 配置 Caddy，将示例域名换成你的域名、反代到 `127.0.0.1:3000`；
  3. 修改 `.env`：`APP_BIND=127.0.0.1`、`APP_PORT=3000`、`COOKIE_SECURE=true`、`TRUST_PROXY=true`，再 `docker compose up -d`；
  4. 通过 `https://你的域名/admin` 验证管理员登录与后台可用。
- **迁移到新服务器**：旧机 `docker-backup.sh` 取最新备份 → 新机按发布包构建并放入 `.env` → 上传备份并用 `docker-restore.sh` 恢复 → 切换 DNS/安全组后验收。
