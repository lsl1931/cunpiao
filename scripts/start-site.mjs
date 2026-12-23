#!/usr/bin/env node
/**
 * 本地启动指定站点的开发服务器（统一主目录内使用，两站可同时运行不抢端口、不共用数据库）。
 *
 * 用法：
 *   node scripts/start-site.mjs                # 默认主站 lin-haoming，本地端口 3101
 *   node scripts/start-site.mjs lin-haoming    # 林浩铭，本地端口 3101，库 storage/lin-haoming.sqlite3
 *   node scripts/start-site.mjs cuowen         # 错吻，本地端口 3102，库 storage/cuowen.sqlite3
 *   node scripts/start-site.mjs cuowen --port 3200
 */
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { ROOT_DIR } from "../src/config.mjs";
import { getSiteProfile } from "../src/site-profiles.mjs";

const argv = process.argv.slice(2);
let siteArg;
let portArg;
for (let i = 0; i < argv.length; i += 1) {
  if (argv[i] === "--port") portArg = argv[++i];
  else if (!siteArg) siteArg = argv[i];
  else throw new Error(`未知参数：${argv[i]}`);
}

// 先加载本地 .env（若存在），再让命令行指定的 --site / --port 覆盖，避免被 .env 写死的端口串站。
const envPath = resolve(ROOT_DIR, ".env");
if (existsSync(envPath) && typeof process.loadEnvFile === "function") {
  process.loadEnvFile(envPath);
  process.env.__CUNPIAO_ENV_LOADED = "1";
}

const siteId = (siteArg || process.env.SITE_ID || "lin-haoming").trim().toLowerCase();
const profile = getSiteProfile(siteId);
process.env.SITE_ID = profile.siteId;
process.env.RECORD_MODE = profile.recordMode;
if (portArg) process.env.PORT = String(portArg);

await import("../src/server.mjs");
