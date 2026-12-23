import { ensureInitialAdmin } from "./bootstrap.mjs";
import { loadConfig } from "./config.mjs";
import { TicketStore } from "./db.mjs";
import { createApp } from "./app.mjs";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

let store;

try {
  const config = loadConfig(process.env);
  // `pnpm start` loads .env itself; this fallback keeps direct `node src/server.mjs`
  // convenient for operators too.
  if (!process.env.ADMIN_PASSWORD && !process.env.__CUNPIAO_ENV_LOADED) {
    const envPath = resolve(process.cwd(), ".env");
    if (existsSync(envPath) && typeof process.loadEnvFile === "function") {
      process.loadEnvFile(envPath);
    }
  }
  const effectiveConfig = loadConfig(process.env);
  // Use loaded values if they changed after the fallback above.
  Object.assign(config, effectiveConfig);
  store = new TicketStore(config.dbPath, { siteId: config.siteId, recordMode: config.recordMode });
  await ensureInitialAdmin(store, config);
  const server = createApp({ store, config });

  await new Promise((resolveReady, rejectReady) => {
    server.once("error", rejectReady);
    server.listen(config.port, config.host, () => {
      server.off("error", rejectReady);
      resolveReady();
    });
  });

  const shownHost = config.host === "0.0.0.0" || config.host === "::" ? "127.0.0.1" : config.host;
  console.info(`存票查询站已启动（${config.siteId} · ${config.siteName}，字段模式 ${config.recordMode}）：http://${shownHost}:${config.port}`);
  console.info(`管理后台：http://${shownHost}:${config.port}/admin`);

  let closing = false;
  const shutdown = (signal) => {
    if (closing) return;
    closing = true;
    console.info(`收到 ${signal}，正在停止服务…`);
    server.close(() => {
      store.close();
      process.exit(0);
    });
    setTimeout(() => {
      console.error("停止服务超时，强制退出。");
      process.exit(1);
    }, 8000).unref();
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
} catch (error) {
  console.error(`启动失败：${error?.message || error}`);
  try {
    store?.close();
  } catch {
    // Ignore closing errors during startup failure.
  }
  process.exitCode = 1;
}
