# 林浩铭的存票小屋 · 主站档案

`SITE_ID = lin-haoming`，字段模式 `recordMode = simple`，是平台的**主站（默认优先开发与验证）**。站点配置在 [site.config.mjs](site.config.mjs)，前端静态文件在 [public/](public)。

## 主题与素材

- 视觉风格为「星夜童话」：暖金星光、月亮、云海，蓝金童话风；字体为自托管的站酷快乐体、Fredoka、Noto Sans SC（见 `public/assets/vendor/fonts/` 的许可文件）。
- 主形象是以《ちいかわ》的 Hachiware（ハチワレ／小八）为原型的同人插画，版权属于原作者 Nagano 及相关权利方，本站不宣称官方授权，商业使用须自行取得原权利人许可。
- 插画原始文件不随仓库分发；如需重新生成运行图，可将自己拥有的原图放到 `art-incoming/mascot-main.png`，再在仓库根目录运行 `python scripts/build-mascot-assets.py`，脚本会输出到 `sites/lin-haoming/public/assets/stickers/` 与 `sites/lin-haoming/public/favicon.png`。

## 字段规则与功能

- **记录字段（`simple` 模式）**：
  - 姓名：必填，1–40 字；同名按去首尾空格、连续空格合并、英文忽略大小写判重。
  - 存票数字：必填的**非负整数**（`0` 到 `999,999,999,999`），不支持负数和空数字，可输入千位逗号自动整理。
  - 接口返回不含标签/附注字段（`{ name, number, level }`），前端不展示它们；`level` 为展示等级 1/2，默认 1。
- **价目表与收款码**：后台 `/admin/content` 管理价目（新增/编辑/删除/上下排序）与微信、支付宝收款码（PNG/JPEG/WebP，≤3MB，原图字节保留、按真实魔数校验）；前台弹窗展示。仅做静态展示，不接支付接口、不自动确认到账。
- **展示等级与等级特效（GIF）**：每条记录可设「展示等级」1 级普通（默认，无特效）或 2 级带特效（与姓名后缀无关）；后台 `/admin/effects` 管理 2 级 GIF（仅 GIF87a/GIF89a，≤10MB，BLOB 存本站 SQLite `level_effects`，随备份迁移）。查询命中唯一/精确主票签且为 2 级并已上传 GIF 时，在**屏幕最上层浮层**播放该动画**一遍**后自动消失（不循环、不常驻背景、不拦截点击、`prefers-reduced-motion` 不播放）；每次新的搜索命中结果首次显示会再播放，1 级与多结果列表不播放，换查询清除；等级数字不向粉丝显示。
- **多条结果可以点选**：列表每一行以及精确票签下的相关记录行都是可点击按钮；点击后使用该完整姓名走与直接搜索完全相同的流程，显示单人大票签（数字动画与 2 级顶层 GIF 一并复用），地址栏同步完整姓名，不保留“返回列表”按钮。
- **手机端紧凑留白（1.3.1）**：仅林浩铭手机端收紧顶部品牌区、hero、面板、搜索区、票签、脚注、页脚间距并略缩 hero 吉祥物；390×844 实测未查询整页 844px、单结果约 891px（错吻约 893px），查询后不再需要往下滑一点；不改变字号、按钮触控尺寸、点击逻辑和 2 级特效。
- **安全**：密码加盐 `scrypt` 摘要、会话 Cookie `HttpOnly` + `SameSite=Strict`、写操作 CSRF 校验、登录失败限流、CSP 等安全响应头。

## 关于微信内长按微信收款码可能没有「识别二维码」现象

- 先确认码本身是否有效：把微信收款码放到微信聊天窗口/文件传输助手里长按，若能看到「识别图中二维码」，或相机/微信扫一扫能正常打开付款页，说明码本身正常。
- 网页中的长按识别由微信客户端对屏幕上的 `<img>` 区域截屏后识别；不同码内容与账号策略可能导致网页内长按不显示该选项（而支付宝收款码是 `https://` 链接码通常可识别）。
- 因此前端收款码下方提示引导优先用对应 App 的「扫一扫」；微信内长按受限时可截图后在微信「扫一扫 → 相册」中选取。收款码图片自身带白色内衬静区，以减少网页截屏识别失败。

## 本地运行

```powershell
pnpm install                 # 仅安装浏览器验收工具 Playwright
Copy-Item .env.example .env  # 首次需在 .env 里填写本地 ADMIN_PASSWORD（至少 10 位）
pnpm start                   # http://127.0.0.1:3101，数据文件 storage/lin-haoming.sqlite3
```

- 重置本地管理员密码：`$env:ADMIN_NEW_PASSWORD = "至少10位新密码"; pnpm admin:set-password`
- 导入 JSON 名单（会按本站 `simple` 规则校验）：`node scripts/import-records.mjs --site lin-haoming --input <records.json>`；默认拒绝覆盖非空库，慎用 `--force`。
- 原始 Excel 导入规则（仅作说明，仓库不分发任何真实数据）：只读取姓名列和数字列；只有姓名没有数字的行按 0；姓名中的数字作为文本保留；重复姓名按确认后的值去重。线上/本地已有数据后，日常增删改请使用管理后台。

## 部署

公开展示配置里的 `server` 字段为占位。实际部署时请改为你自己的服务器信息并参考 [docs/release.md](../../docs/release.md)：先备份 → 解压对应站点发布包 → rsync（排除 `.env`/`backups`/`storage`/`art-incoming`）→ `docker compose up -d --build` → 验收页面、后台登录与记录条数。
