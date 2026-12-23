#!/usr/bin/env node
/**
 * 创建管理员或重置管理员密码。
 * 新密码通过 ADMIN_NEW_PASSWORD 环境变量传入，避免进入 shell 历史。
 * 支持通过 SITE_ID（或 --site 参数）指定站点，启动时会校验数据库站点归属，防止改错库。
 *
 * 本地（主站林浩铭默认）：
 *   $env:ADMIN_NEW_PASSWORD = "至少10位新密码"; pnpm admin:set-password
 * 本地（错吻）：
 *   $env:SITE_ID = "cuowen"; $env:ADMIN_NEW_PASSWORD = "至少10位新密码"; pnpm admin:set-password
 * Docker：
 *   docker compose exec -e ADMIN_NEW_PASSWORD="..." cunpiao node scripts/set-admin.mjs
 */
import { loadConfig } from "../src/config.mjs";
import { normalizeUsername, hashPassword, validateAdminCredentials } from "../src/auth.mjs";
import { TicketStore } from "../src/db.mjs";

const argv = [...process.argv.slice(2)];
let siteArg;
const positional = [];
for (let i = 0; i < argv.length; i += 1) {
  if (argv[i] === "--site") siteArg = argv[++i];
  else positional.push(argv[i]);
}

let store;
try {
  const env = siteArg ? { ...process.env, SITE_ID: siteArg } : process.env;
  const config = loadConfig(env);
  const username = normalizeUsername(positional[0] || config.adminUsername);
  const checked = validateAdminCredentials(username, process.env.ADMIN_NEW_PASSWORD || "");
  if (!checked.ok) {
    throw new Error(
      `${checked.error} 请通过环境变量 ADMIN_NEW_PASSWORD 提供新密码（10–128 个字符）。`,
    );
  }
  store = new TicketStore(config.dbPath, { siteId: config.siteId, recordMode: config.recordMode });
  const existing = store.getAdminByUsername(checked.username);
  const passwordHash = await hashPassword(checked.password);
  if (existing) {
    store.updateAdminPassword(existing.id, passwordHash);
    console.log(`已更新「${config.siteName}」管理员「${checked.username}」的密码，旧的登录状态已全部失效。`);
  } else {
    store.createAdmin(checked.username, passwordHash);
    console.log(`已为「${config.siteName}」创建管理员「${checked.username}」。`);
  }
} catch (error) {
  console.error(`操作失败：${error?.message || error}`);
  process.exitCode = 1;
} finally {
  store?.close();
}
