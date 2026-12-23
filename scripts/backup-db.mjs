#!/usr/bin/env node
/**
 * 用 SQLite VACUUM INTO 生成在线一致性备份快照，并校验完整性、记录数、管理员数与站点归属。
 * 用法：node scripts/backup-db.mjs <新的备份文件路径> [--site <siteId>]
 * 数据库路径取 DB_PATH（容器内由 docker-compose 注入为 /app/storage/tickets.sqlite3）。
 */
import { existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { loadConfig } from "../src/config.mjs";

const argv = [...process.argv.slice(2)];
let targetArg = "";
let siteArg;
for (let i = 0; i < argv.length; i += 1) {
  if (argv[i] === "--site") siteArg = argv[++i];
  else if (!targetArg) targetArg = argv[i];
}
if (!targetArg) {
  console.error("用法：node scripts/backup-db.mjs <备份文件路径> [--site <siteId>]");
  process.exit(1);
}

let config;
try {
  config = loadConfig(siteArg ? { ...process.env, SITE_ID: siteArg } : process.env);
} catch (error) {
  console.error(`配置错误：${error?.message || error}`);
  process.exit(1);
}

const target = resolve(targetArg);
const source = resolve(config.dbPath);
if (target === source) {
  console.error("备份文件不能和正在使用的数据库是同一个文件。");
  process.exit(1);
}
if (existsSync(target)) {
  console.error(`备份文件已存在，拒绝覆盖：${target}`);
  process.exit(1);
}

mkdirSync(dirname(target), { recursive: true });
const database = new DatabaseSync(source, { readOnly: true });
try {
  database.exec(`VACUUM INTO '${target.replaceAll("'", "''")}'`);
} finally {
  database.close();
}

// 避免在备份旁留下 -wal / -shm 临时文件：转成普通日志模式再关闭。
const cleanup = new DatabaseSync(target);
try {
  cleanup.exec("PRAGMA journal_mode = DELETE");
} finally {
  cleanup.close();
}
for (const suffix of ["-wal", "-shm"]) {
  if (existsSync(`${target}${suffix}`)) rmSync(`${target}${suffix}`, { force: true });
}

const copy = new DatabaseSync(target, { readOnly: true });
try {
  const integrity = copy.prepare("PRAGMA integrity_check").get().integrity_check;
  const records = Number(copy.prepare("SELECT count(*) AS total FROM records").get().total);
  const admins = Number(copy.prepare("SELECT count(*) AS total FROM admins").get().total);
  const tables = copy.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name);
  let siteId = null;
  if (tables.includes("site_meta")) {
    const row = copy.prepare("SELECT value FROM site_meta WHERE key = 'site_id'").get();
    siteId = row ? row.value : null;
  }
  if (integrity !== "ok") throw new Error(`备份完整性检查失败：${integrity}`);
  console.log(
    JSON.stringify({
      ok: true,
      siteId,
      expectedSiteId: config.siteId,
      userVersion: Number(copy.prepare("PRAGMA user_version").get().user_version),
      file: target,
      bytes: statSync(target).size,
      records,
      admins,
      integrity,
    }),
  );
} finally {
  copy.close();
}
