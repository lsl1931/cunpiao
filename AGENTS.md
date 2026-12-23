# AGENTS.md —— 存票小屋公开仓库开发约定

本项目采用 **一套后端代码 + 按站点配置打包**：公共功能只维护一份，各站点的前端皮肤、文案与字段规则互相独立。

## 许可与边界（最高优先级）

- 本仓库代码采用 **PolyForm Noncommercial License 1.0.0（禁止任何商业用途）**。贡献或分发不得违反 `LICENSE.md`。
- 仓库中角色插画、同人图片、字体等第三方素材不在代码许可范围内，请勿擅自用于商业场景。
- 本仓库不得包含：真实粉丝数据、`.env`、数据库（`*.sqlite3`）、`storage/`、`art-incoming/`、`dist/`、`backups/`、线上服务器真实地址/密码/凭据、二维码海报或管理后台入口二维码。
- 测试使用合成数据与临时数据库，禁止连接线上服务器。

## 架构约定

- `src/` 只有一套：两站差异通过 `SITE_ID` 与 `recordMode`（`simple` / `extended`）表达。不要在 `src/` 写死某站专属文案。
- 站点配置来源：`sites/<siteId>/site.config.mjs`（站名、字段模式、端口、发布版本、镜像名等；`server` 字段仅为示例占位，请勿提交自己真实的服务器敏感信息）。
- 站点前端各自放在 `sites/<siteId>/public/`；不要用一份 CSS 盲目覆盖另一站。
- `simple` 模式：姓名 + 必填非负整数，无标签/附注；`extended` 模式：姓名 + 可空可负整数 + 标签(≤12字) + 附注(≤160字，无数字时附注必填)。
- 展示等级与等级特效：`records.level` 为 1（默认普通无特效）或 2（带特效）；`level_effects` 仅 2 级可保存 GIF（`GIF87a`/`GIF89a`，≤10MB）。后台 `/admin/effects` 管理、接口 `/api/admin/level-effects`、公开字节接口 `/api/public/level-effects/2`。修改时须保持两站主题各自适配，等级数字不向粉丝展示；特效是**屏幕最上层浮层**，仅用于主票签命中且结果首次显示时**播放一遍后自动消失**（不得常驻背景或循环，不拦截点击、遵守 `prefers-reduced-motion`）。
- 多条结果列表可点击：列表项及「还有 N 条相关记录」项必须是按钮；点击后把输入框设为该完整姓名并调用同一搜索流程（与直接搜该姓名完全一致的票签渲染、数字动画、2 级顶层特效、地址栏同步），不要另做详情页/弹窗，也不要增加“返回列表”按钮。
- 前端静态路径优先取 `sites/<siteId>/public`，发布包内回退到根 `public/`；不要在两处重复维护前端。

## 数据库红线

- 当前统一 schema 版本 `CURRENT_SCHEMA_VERSION = 5`：`records.level`（1/2，默认 1）+ `level_effects`（GIF BLOB）+ 表 `site_meta` 的 `site_id` 标记数据库归属。
- `TicketStore` 收到 `siteId` 时启动会核对数据库归属与旧结构来源；不一致直接拒绝启动，不能绕过。
- 修改表结构必须：递增版本、在事务中做幂等且向后兼容的迁移（`CREATE TABLE IF NOT EXISTS`、先查 `table_info` 再决定是否重建）、保留全部记录（包括 level）、价目、收款码、等级特效、管理员数据，并在 `test/migration.test.mjs` 补正向迁移与跨站拒绝测试。
- 禁止手工改 `PRAGMA user_version` 骗过程序的版本检查。

## 开发与验证流程

1. 在 `main` 上保持工作区干净；改动请分清晰提交。
2. 先在主站（`lin-haoming`）实现并验证；公共改动需同时确认副站 `cuowen` 的前端与测试通过。
3. 本地启动用独立端口（主站 3101、副站 3102），不要占用其他程序常用端口。
4. 改完必须跑 `pnpm test`；涉及前端/主题/交互改动跑 `pnpm test:ui:all`。
5. 测试失败先查根因修代码，不为通过测试而放宽断言、隐藏错误或写死返回值。

## 打包与部署

- 发布包只能用 `pnpm release:lin` / `pnpm release:cuowen` 生成；不要手工压缩整个文件夹。
- 发布包禁止包含 `.env`、`storage/`、`backups/`、`art-incoming/`、`test-artifacts/`、任何 `.sqlite3` 与凭据文件。
- 实际部署前先改 `sites/<id>/site.config.mjs` 的 `server` 占位为你自己的服务器信息，并按 `docs/release.md` 先做备份；备份校验会拦截拿错站点的备份。
- 向上线环境执行部署前必须获得站点所有者明确许可；不要擅自操作线上服务器。

## 汇报

用通俗中文说明改了什么、根因、验证结果与未解决问题；避免在文档或回复中暴露真实密码、真实服务器地址或个人数据。
