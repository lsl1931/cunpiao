# 错吻的存票小屋 · 副站档案

`SITE_ID = cuowen`，字段模式 `recordMode = extended`。站点配置在 [site.config.mjs](site.config.mjs)，前端静态文件在 [public/](public)。

## 主题与素材

- 视觉方向：**黑 × 紫 × 红（约 60 : 30 : 10）的夜蝶主题**，站名为「错吻的存票小屋」；自托管字体为 Noto Serif SC、Noto Sans SC、Cinzel，不请求外部字体或图片。
- 角色插画由项目制作方提供，版权归原权利方所有；原始素材不随仓库分发。
- 素材再生成工具（如你拥有对应原图，可放到 `art-incoming/` 后运行，输出到本站 `sites/cuowen/public/assets/...`）：
  - `python scripts/build-butterfly-assets.py`：全身主视觉、圆形头像、favicon；
  - `python scripts/build-butterfly-reference-assets.py`：星蝶/墨蝶参考装饰。

## 字段规则与数据解析

- **记录字段（`extended` 模式）**：
  - 姓名：必填，最多 40 字（例如 `某粉丝（10礼）` 整体保留为姓名，不拆字段）。
  - 存票数字：**可空、可负整数**（`-999,999,999,999` 到 `999,999,999,999`），允许 `0`；无数字的状态记录前端显示 `—`。
  - 标签：最多 12 字（如 `吉`、`折`、`原`），以彩色小标签展示。
  - 附注：最多 160 字；**当存票数字为空时，附注必填**。
  - 展示等级 `level`：1 级普通（默认，无特效）/ 2 级带特效；只控制查询端特效，**和姓名里自带的 `（10礼）` 后缀无关**。
- **等级特效（GIF）**：后台 `/admin/effects` 中 1 级固定无特效、不可上传；2 级可上传/预览/替换/删除 GIF（仅 GIF87a/GIF89a，≤10MB，BLOB 存本站 SQLite `level_effects`，随备份迁移）。查询命中唯一/精确主票签且为 2 级并已上传 GIF 时，在**屏幕最上层浮层**播放该动画**一遍**后自动消失（不循环、不常驻背景、不拦截点击、`prefers-reduced-motion` 不播放）；每次新的搜索命中结果首次显示会再播放，1 级与多结果列表不播放，换查询清除；等级数字不向粉丝显示。
- **多条结果可以点选**：列表每一行以及精确票签下的相关记录行都是可点击按钮；点击后使用该完整姓名走与直接搜索完全相同的流程，显示单人大票签（数字动画与 2 级顶层 GIF 一并复用），地址栏同步完整姓名，不保留“返回列表”按钮。
- **名单解析规则示例**（`scripts/normalize-new-data.py`，输入为个人本地的 `art-incoming/new-data-raw.txt`，不随仓库分发）：
  - 每行第一个数字算式的最终值作为主数字（例如 `2435-199=2236` 记为 `2236`），逐项校验算式、拒绝重名；允许负数。
  - 紧跟主数字后的短标签识别为标签；其余字段保留在附注中。
  - 只有状态没有数字的行，以附注展示。
  - 解析结果可经 `node scripts/import-records.mjs --site cuowen --input storage/new-records.json` 导入空库（不要在有真实数据的库上随意 `--force`）。

## 统一架构时修复的前端问题（记录）

- 收款码弹窗在面板尚未挂载时调用填充函数导致空白 → 已调整为先挂载面板再填充。
- 后台收款码预览曾使用 `blob:` 地址，与 `img-src 'self' data:` 的 CSP 冲突 → 改用 DataURL 解码预览（与主站一致）。
- 删除收款码流程中的变量名错误、`[hidden]` 全局样式缺失导致隐藏面板仍显示、手机端标签触控高度偏小（40px → 42px）等问题已修正。

## 本地运行

```powershell
pnpm install
Copy-Item .env.example .env   # 在 .env 里设置本地 ADMIN_PASSWORD（至少 10 位）
pnpm start:cuowen             # http://127.0.0.1:3102，数据文件 storage/cuowen.sqlite3
```

- 重置本地管理员密码：`$env:ADMIN_NEW_PASSWORD = "至少10位新密码"; pnpm admin:set-password --site cuowen`

## 部署

将 `site.config.mjs` 的 `server` 占位改为你自己的部署信息，使用 `pnpm release:cuowen` 打本站专属包，按 [docs/release.md](../../docs/release.md) 部署到你自己的服务器。
