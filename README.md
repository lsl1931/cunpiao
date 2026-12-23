# 存票小屋 · 双站点存票查询平台

给主播粉丝使用的「姓名存票查询 + 管理后台 + 价目表 / 收款码」小站系统。
**一套后端代码 + 按站点配置打包**：公共功能只维护一份，不同主播各自保留独立的主题皮肤、字段规则与发布包，部署在各自独立的服务器与数据库上。

> **许可协议：PolyForm Noncommercial License 1.0.0（仅限非商业用途）**
> 本仓库代码按 [PolyForm Noncommercial License 1.0.0](LICENSE.md) 授权：允许个人学习、研究、测试、爱好项目等**非商业用途**，也允许为非商业目的修改和分发（须保留许可文本与版权声明）；**禁止任何商业用途**。
> 仓库内的角色插画、同人图片、字体等第三方素材**不在上述代码许可范围内**，其权利归各自权利人所有（详见下方“素材与第三方版权”）。

---

## 功能亮点

- **粉丝查询端（手机优先）**：输入完整或部分姓名即可查询；英文不区分大小写；支持唯一命中票据、多条相关姓名的小票册、无结果与网络失败重试、`?q=姓名` 分享链接复现结果、`noindex`。
- **管理后台**：仅管理员登录后可用（加盐 `scrypt` 密码摘要、`HttpOnly`/`SameSite=Strict` 会话 Cookie、CSRF 校验、登录失败限流）；支持分页、按姓名筛选、新增 / 编辑 / 删除，支持键盘操作与手机卡片布局。
- **价目表与收款码**：后台可维护价目项目（增删改、上下排序）并上传微信 / 支付宝收款码（PNG / JPEG / WebP，≤3MB，原图字节无损保存，按真实文件魔数校验）；公开页可打开「价目表」「收款码」弹窗，页脚提示付款不自动确认到账。
- **展示等级与等级特效（GIF）**：每条记录可设「展示等级」1 级普通（默认，无特效）或 2 级带特效；后台「等级特效」页 `/admin/effects` 支持为 2 级上传 / 预览 / 替换 / 删除 GIF 动画（仅 GIF87a/GIF89a，≤10MB，BLOB 存于本站 SQLite，随备份迁移）。1 级固定无特效不可上传；查询命中唯一/精确主票签且为 2 级并已上传 GIF 时，在**屏幕最上层浮层**播放该动画**一遍**后自动消失（不循环、不常驻背景、不挡点击、`prefers-reduced-motion` 不播放）；每次新的搜索命中结果首次显示会再播放，1 级与多结果列表不播放，换查询自动清除。
- **多条结果可点选**：输入部分姓名匹配多条，或精确票签下还有相关记录时，列表每一项都是可点击按钮；点击后把完整姓名填回搜索框并调用与直接搜索相同的流程，显示该人的单人大票签（数字动画与 2 级顶层 GIF 同样复用），地址栏同步为完整姓名；不保留“返回列表”按钮。
- **两站各自的主题皮肤**：
  - 主站 `lin-haoming`：小八星夜（暖金星光、月亮、云海）；
  - 副站 `cuowen`：黑 × 紫 × 红夜蝶主题。
- **安全的单库双模式**：数据库统一为 schema v5（`records.level` + `level_effects`）；`recordMode = simple`（林浩铭站：姓名 + 非负整数）与 `extended`（错吻站：姓名 + 可空可负数字 + 标签 + 附注），两种模式的记录都带展示等级。数据库内记录归属站点标记 `site_meta.site_id`，拿错站配置或备份会被**直接拒绝**，防止串库。

## 仓库不包含什么（隐私与安全）

本仓库仅包含**开源代码与示例配置**，不包含任何真实用户数据、粉丝名单、数据库文件、`.env` 密码、真实线上服务器地址、二维码海报或管理后台凭据。所有测试使用**合成数据**与临时数据库，在随机空闲端口运行。部署到服务器时请填写你自己环境的信息。

## 快速上手

环境：**Node.js 24+**（使用 Node 内置 `node:sqlite`，运行时无 npm 依赖）。`pnpm install` 只用于安装 Playwright（浏览器验收工具）。

```powershell
# 1. 准备本地环境变量（复制模板后填写本地管理员密码，至少 10 位）
Copy-Item .env.example .env
# 编辑 .env，设置 ADMIN_PASSWORD=你的本地密码

# 2. 本地启动主站（林浩铭），默认 http://127.0.0.1:3101
pnpm start        # 或 pnpm dev（热重载）

# 3. 本地启动副站（错吻），默认 http://127.0.0.1:3102
pnpm start:cuowen # 或 pnpm dev:cuowen
```

- 两个站本地默认端口为 **3101 / 3102**，本地数据库按站点分开（`storage/lin-haoming.sqlite3`、`storage/cuowen.sqlite3`），可同时运行不冲突；首次启动会把初始种子库复制到本地数据目录并自动创建初始管理员。
- 生产容器内由 `docker-compose.yml` 注入 `PORT=3000`、`SITE_ID`、`RECORD_MODE`。

## 测试与验收

```powershell
pnpm test             # 62 项自动化测试：两站校验、接口/权限/CSRF、价目与收款码、等级与 GIF 特效、v1–v4→v5 迁移、防串库、发布包实测启动
pnpm test:ui          # 主站浏览器验收（查询/后台 + 价目/收款 + 等级特效）
pnpm test:ui:cuowen   # 副站浏览器验收
pnpm test:ui:all      # 两站全套浏览器验收
```

浏览器验收需要本机有 Chrome 或 Edge。测试全部使用临时数据库与合成测试数据，截图输出到 `test-artifacts/`（已被 `.gitignore` 忽略）。

## 按站点打包发布

```powershell
pnpm release:lin      # 主站林浩铭 → dist/releases/cunpiao-lin-haoming-<版本>.zip
pnpm release:cuowen   # 副站错吻   → dist/releases/cunpiao-cuowen-<版本>.zip
```

打包脚本（`scripts/build-release.mjs`）会自动：
- 只复制目标站点自己的前端皮肤与文案（`sites/<id>/public`），包内 `docker-compose.yml` 写死 `SITE_ID` 与 `RECORD_MODE`，镜像名带站点标识；
- 排除 `.env`、`storage/`、`backups/`、`art-incoming/`、`test-artifacts/`、任何 `.sqlite3` 和凭据文件；
- 在 Docker 构建阶段现场生成干净的 v5 种子库（`scripts/init-seed-db.mjs`），无需往 Git 提交二进制数据库；
- 写入 `SITE-MANIFEST.json` 与中文 `部署说明.txt`，方便上传前核对目标站点。

> 公开展示配置里 `sites/<id>/site.config.mjs` 的 `server` 字段是占位示例（`YOUR_SERVER_IP` 等）；实际部署前请改成你自己的服务器信息。详细发布、备份、恢复与回滚流程见 [docs/release.md](docs/release.md)。

## 目录结构

```text
src/                             唯一一套后端代码（两站共用）
  server.mjs / app.mjs           启动、HTTP 路由、安全响应头、静态资源
  db.mjs                         SQLite 存储、统一 v5 迁移、level_effects 特效、site_meta 防串库
  validation.mjs                 公共校验 + simple / extended 字段规则 + 展示等级/GIF 校验
  auth.mjs / bootstrap.mjs       密码摘要、会话、限流、初始管理员创建
  config.mjs / site-profiles.mjs 环境配置与站点档案
sites/
  lin-haoming/                   主站配置 site.config.mjs + 前端 public/ + 站点文档
  cuowen/                        副站配置 site.config.mjs + 前端 public/ + 站点文档
scripts/
  start-site.mjs                 按站点本地启动
  build-release.mjs / lib/zip.mjs 按站点生成发布包（纯 Node ZIP 实现，无外部依赖）
  init-seed-db.mjs               生成 v5 干净种子库
  verify-backup.mjs              恢复前校验完整性、管理员数、站点身份
  backup-db.mjs / docker-backup.sh / docker-restore.sh 备份与恢复
  set-admin.mjs / import-records.mjs / extract-records.py 管理员与数据导入工具
  build-*.py / normalize-new-data.py 站点素材生成与名单解析脚本
  ui/ / run-ui-checks.mjs        两站 Playwright 浏览器验收脚本
test/                            自动化测试（含迁移、防串库、发布包实测）
docs/release.md                  发布、备份、回滚手册（通用模板）
```

## 素材与第三方版权

- **代码**：Copyright (c) 2026 lsl1931，按 [PolyForm Noncommercial License 1.0.0](LICENSE.md) 授权，**仅限非商业用途**。
- **小八 / Hachiware 同人插画**（`sites/lin-haoming/public/assets/stickers/`）：以《ちいかわ》角色 Hachiware 为原型的同人 fan art，版权属于原作者 Nagano 及相关权利方；本仓库不宣称任何官方授权，仅作非商业展示。商业使用须自行取得原权利人许可。
- **错吻主题插画**（`sites/cuowen/public/assets/stickers/`）：来自项目制作方提供的角色素材，版权归原权利方所有。
- **字体**：各站点 `public/assets/vendor/fonts/` 下附有对应字体许可文件（Noto Serif SC / Noto Sans SC / Cinzel / ZCOOL KuaiLe / Fredoka 等，均为各自许可的开源字体），遵守其随附许可即可。
- 如你是权利人并认为某素材不宜公开，请通过仓库 Issue 联系移除。

## 站点文档

- [主站 · 林浩铭的存票小屋](sites/lin-haoming/README.md)
- [副站 · 错吻的存票小屋](sites/cuowen/README.md)
- [发布与回滚手册](docs/release.md)
- [AGENTS.md](AGENTS.md)（给 AI 助手与贡献者的开发约定）
