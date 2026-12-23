#!/usr/bin/env node
/**
 * 将 JSON 记录导入应用的 SQLite 数据库（按站点字段模式校验）。
 * 默认拒绝覆盖已有记录的表，除非显式传入 --force。
 *
 * 参数：
 *   --site <lin-haoming|cuowen>  站点与字段模式（默认取环境变量 SITE_ID 或主站 lin-haoming）
 *   --input <json路径>           输入文件（含 records 数组），默认 storage/import-records.json
 *   --db <sqlite路径>            目标数据库，默认 storage/<siteId>.sqlite3 或环境变量 DB_PATH
 *   --force                     覆盖现有记录
 */
import { readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { loadConfig, ROOT_DIR } from "../src/config.mjs";
import { TicketStore } from "../src/db.mjs";
import { validateRecordInput } from "../src/validation.mjs";

function parseArguments(argv) {
  const result = { input: null, db: null, site: null, force: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--input") result.input = argv[++index];
    else if (arg === "--db") result.db = argv[++index];
    else if (arg === "--site") result.site = argv[++index];
    else if (arg === "--force") result.force = true;
    else throw new Error(`未知参数：${arg}`);
  }
  for (const key of ["input", "db"]) {
    if (key === "input" && result.input === null) continue;
    if (result[key] !== null) {
      if (!result[key]) throw new Error(`--${key} 缺少值`);
      if (!isAbsolute(result[key])) result[key] = resolve(ROOT_DIR, result[key]);
    }
  }
  return result;
}

let store;
try {
  const args = parseArguments(process.argv.slice(2));
  const env = { ...process.env };
  if (args.site) env.SITE_ID = args.site;
  const config = loadConfig(env);
  const inputPath = args.input || resolve(ROOT_DIR, "storage/import-records.json");
  const dbPath = args.db || config.dbPath;

  const payload = JSON.parse(readFileSync(inputPath, "utf8"));
  if (!Array.isArray(payload.records)) throw new Error("输入文件缺少 records 数组。");
  const checkedRecords = payload.records.map((record, index) => {
    const checked = validateRecordInput(
      {
        name: record.name,
        number: record.number,
        tag: record.tag,
        detail: record.detail,
        level: record.level,
      },
      config.recordMode,
    );
    if (!checked.ok) {
      throw new Error(`第 ${index + 1} 条数据不合格（${config.siteId}/${config.recordMode}）：${JSON.stringify(checked.errors)}`);
    }
    return { ...checked.value, sourceRow: record.sourceRow };
  });
  const keys = new Set();
  for (const record of checkedRecords) {
    const key = record.name.toLowerCase();
    if (keys.has(key)) throw new Error(`待导入数据中存在重复姓名：${record.name}`);
    keys.add(key);
  }
  if (checkedRecords.length === 0) throw new Error("没有可导入的记录。");

  store = new TicketStore(dbPath, { siteId: config.siteId, recordMode: config.recordMode });
  const existing = Number(store.db.prepare("SELECT count(*) AS total FROM records").get().total);
  if (existing > 0 && !args.force) {
    throw new Error(`数据库中已有 ${existing} 条记录；为避免覆盖，未执行导入。`);
  }

  store.db.exec("BEGIN IMMEDIATE");
  try {
    if (args.force) store.db.exec("DELETE FROM records");
    for (const record of checkedRecords) {
      store.createRecord(record);
    }
    store.db.exec("COMMIT");
  } catch (error) {
    store.db.exec("ROLLBACK");
    throw error;
  }
  const total = Number(store.db.prepare("SELECT count(*) AS total FROM records").get().total);
  console.log(`已按「${config.siteName}」字段规则导入 ${total} 条记录到 ${dbPath}`);
} catch (error) {
  console.error(`导入失败：${error?.message || error}`);
  process.exitCode = 1;
} finally {
  store?.close();
}
