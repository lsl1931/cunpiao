import { hashPassword, validateAdminCredentials } from "./auth.mjs";

/**
 * Creates the first administrator from the deployment environment. Existing
 * administrators are never overwritten on restart.
 */
export async function ensureInitialAdmin(store, config, logger = console) {
  if (store.adminCount() > 0) return false;
  if (!config.adminPassword) {
    throw new Error(
      "尚未设置管理员。请在 .env 中设置 ADMIN_PASSWORD（至少 10 个字符），然后重新启动。",
    );
  }
  const checked = validateAdminCredentials(config.adminUsername, config.adminPassword);
  if (!checked.ok) {
    throw new Error(`初始管理员配置不正确：${checked.error}`);
  }
  const passwordHash = await hashPassword(checked.password);
  try {
    store.createAdmin(checked.username, passwordHash);
  } catch (error) {
    // Another process may have completed first-time setup at the same time.
    if (store.adminCount() > 0) return false;
    throw error;
  }
  logger.info?.(`已创建初始管理员账号：${checked.username}`);
  return true;
}
