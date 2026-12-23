#!/usr/bin/env node
/**
 * 生成干净的目标站点初始种子数据库（schema v4，site_meta 已盖章，无管理员、无会话）。
 * 构建 Docker 镜像时调用，保证不依赖 Git 中的二进制 sqlite 文件、也不用过期种子。
 *
 * 用法：
 *   node scripts/init-seed-db.mjs <目标sqlite路径> [--site lin-haoming|cuowen] [--records <json>] [--force]
 * 若未指定 --records 但存在 deploy/seed-records.json，则自动按该站字段规则导入初始记录。
 */
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { readFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { loadConfig, ROOT_DIR } from "../src/config.mjs";
import { TicketStore } from "../src/db.mjs";
import { validateRecordInput } from "../src/validation.mjs";

const argv = process.argv.slice(2);
let targetArg = "";
let siteArg;
let recordsArg;
let force = false;
for (let i = 0; i < argv.length; i += 1) {
  if (argv[i] === "--site") siteArg = argv[++i];
  else if (argv[i] === "--records") recordsArg = argv[++i];
  else if (argv[i] === "--force") force = true;
  else if (!targetArg) targetArg = argv[i];
}

if (!targetArg) {
  console.error("用法：node scripts/init-seed-db.mjs <目标sqlite路径> [--site <siteId>] [--records <json>] [--force]");
  process.exit(1);
}

let store;
try {
  const env = { ...process.env };
  if (siteArg) env.SITE_ID = siteArg;
  const config = loadConfig(env);
  const target = isAbsolute(targetArg) ? targetArg : resolve(ROOT_DIR, targetArg);
  if (existsSync(target)) {
    if (!force) throw new Error(`目标文件已存在（如需重建请加 --force）：${target}`);
    rmSync(target, { force: true });
    for (const suffix of ["-wal", "-shm"]) rmSync(`${target}${suffix}`, { force: true });
  }
  mkdirSync(dirname(target), { recursive: true });

  const defaultRecords = resolve(ROOT_DIR, "deploy/seed-records.json");
  const recordsFile = recordsArg
    ? (isAbsolute(recordsArg) ? recordsArg : resolve(ROOT_DIR, recordsArg))
    : (existsSync(defaultRecords) ? defaultRecords : null);

  store = new TicketStore(target, { siteId: config.siteId, recordMode: config.recordMode });
  let imported = 0;
  if (recordsFile) {
    const payload = JSON.parse(readFileSync(recordsFile, "utf8"));
    const list = Array.isArray(payload) ? payload : payload.records;
    if (!Array.isArray(list)) throw new Error(`初始记录文件缺少 records 数组：${recordsFile}`);
    const validated = list.map((item, index) => {
      const checked = validateRecordInput(
        { name: item.name, number: item.number, tag: item.tag, detail: item.detail, level: item.level },
        config.recordMode,
      );
      if (!checked.ok) {
        throw new Error(`初始记录第 ${index + 1} 条不符合「${config.siteName}」字段规则：${JSON.stringify(checked.errors)}`);
      }
      return checked.value;
    });
    store.db.exec("BEGIN IMMEDIATE");
    try {
      for (const record of validated) store.createRecord(record);
      store.db.exec("COMMIT");
      imported = validated.length;
    } catch (error) {
      store.db.exec("ROLLBACK");
      throw error;
    }
  }

  store.db.exec("PRAGMA journal_mode = DELETE");
  const version = store.db.prepare("PRAGMA user_version").get().user_version;
  store.close();
  store = null;
  for (const suffix of ["-wal", "-shm"]) rmSync(`${target}${suffix}`, { force: true });
  console.log(`已生成「${config.siteName}」种子库：${target}（user_version=${version}，初始记录 ${imported} 条，无管理员）`);
} catch (error) {
  console.error(`种子生成失败：${error?.message || error}`);
  process.exitCode = 1;
} finally {
  store?.close();
}
