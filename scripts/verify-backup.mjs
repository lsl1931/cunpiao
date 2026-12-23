#!/usr/bin/env node
/**
 * 恢复前校验备份文件：
 * 1. 复制到临时目录检查，绝不在原备份旁产生 -wal / -shm 文件，也不改动原备份；
 * 2. SQLite integrity_check 必须为 ok，且至少存在 1 个管理员；
 * 3. 数据库版本不得超过程序支持的 CURRENT_SCHEMA_VERSION；
 * 4. 站点归属必须与期望站点一致（支持 v4 的 site_meta，也支持旧 v1/v2/v3 按 records 结构推断归属）。
 *
 * 用法：SITE_ID=cuowen node scripts/verify-backup.mjs backups/xxx.sqlite3
 */
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { CURRENT_SCHEMA_VERSION } from "../src/db.mjs";
import { getSiteProfile } from "../src/site-profiles.mjs";

const backupArg = process.argv[2];
const expectedSiteId = String(process.env.SITE_ID || "").trim() || null;
if (!backupArg) {
  console.error("用法：SITE_ID=<siteId> node scripts/verify-backup.mjs <备份文件.sqlite3>");
  process.exit(1);
}
if (expectedSiteId) getSiteProfile(expectedSiteId);

const tempDir = mkdtempSync(join(tmpdir(), "cunpiao-verify-"));
const tempCopy = join(tempDir, "check.sqlite3");
let db;
try {
  copyFileSync(resolve(backupArg), tempCopy);
  db = new DatabaseSync(tempCopy);
  const integrity = db.prepare("PRAGMA integrity_check").get().integrity_check;
  const records = Number(db.prepare("SELECT count(*) AS total FROM records").get().total);
  const admins = Number(db.prepare("SELECT count(*) AS total FROM admins").get().total);
  const userVersion = Number(db.prepare("PRAGMA user_version").get().user_version);
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name);

  let siteId = null;
  if (tables.includes("site_meta")) {
    const row = db.prepare("SELECT value FROM site_meta WHERE key = 'site_id'").get();
    siteId = row ? String(row.value) : null;
  }
  if (!siteId && tables.includes("records")) {
    const cols = db.prepare("PRAGMA table_info(records)").all().map((r) => r.name);
    siteId = (cols.includes("tag") || cols.includes("detail")) ? "cuowen" : "lin-haoming";
  }

  if (integrity !== "ok") throw new Error(`备份完整性检查失败：${integrity}`);
  if (admins < 1) throw new Error("备份里没有管理员账号，拒绝恢复（避免线上锁死）。");
  if (userVersion > CURRENT_SCHEMA_VERSION) {
    throw new Error(`备份数据库版本 ${userVersion} 高于程序支持的 ${CURRENT_SCHEMA_VERSION}，拒绝恢复。`);
  }
  if (expectedSiteId && siteId !== expectedSiteId) {
    throw new Error(
      `备份站点归属为「${siteId || "未知"}」，当前恢复目标为「${expectedSiteId}」，已拒绝恢复以防两站数据混用！`,
    );
  }

  db.close();
  db = null;
  console.log(JSON.stringify({ ok: true, siteId, expectedSiteId, userVersion, records, admins, integrity }));
} catch (error) {
  console.error(`备份校验未通过：${error?.message || error}`);
  process.exitCode = 1;
} finally {
  if (db) { try { db.close(); } catch { /* ignore */ } }
  rmSync(tempDir, { recursive: true, force: true });
}
