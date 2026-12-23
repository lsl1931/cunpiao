import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { TicketStore } from "../src/db.mjs";

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const IMPORT_SCRIPT = join(ROOT_DIR, "scripts", "import-records.mjs");

function runImporter(inputPath, databasePath, extra = []) {
  return spawnSync(
    process.execPath,
    [IMPORT_SCRIPT, "--input", inputPath, "--db", databasePath, ...extra],
    { cwd: ROOT_DIR, stdio: "ignore", env: { ...process.env, SITE_ID: "lin-haoming" } },
  );
}

test("一次性导入脚本：事务写入、防误覆盖、拒绝非法或重名数据", () => {
  const directory = mkdtempSync(join(tmpdir(), "cunpiao-import-"));
  const databasePath = join(directory, "tickets.sqlite3");
  const inputPath = join(directory, "records.json");
  try {
    const good = {
      records: [
        { sourceRow: 1, name: "甲", number: 10 },
        { sourceRow: 2, name: " 乙 ", number: 0 },
        { sourceRow: 3, name: "Alice", number: 1500 },
      ],
    };
    writeFileSync(inputPath, JSON.stringify(good), "utf8");
    const first = runImporter(inputPath, databasePath);
    assert.equal(first.status, 0);

    let store = new TicketStore(databasePath);
    assert.equal(Number(store.db.prepare("SELECT count(*) AS total FROM records").get().total), 3);
    assert.deepEqual(
      store.db.prepare("SELECT name, number FROM records ORDER BY id").all().map((row) => ({
        name: row.name,
        number: Number(row.number),
      })),
      [
        { name: "甲", number: 10 },
        { name: "乙", number: 0 },
        { name: "Alice", number: 1500 },
      ],
    );
    store.close();

    // A second run must not duplicate or overwrite existing records.
    const refused = runImporter(inputPath, databasePath);
    assert.notEqual(refused.status, 0);
    store = new TicketStore(databasePath);
    assert.equal(Number(store.db.prepare("SELECT count(*) AS total FROM records").get().total), 3);
    store.close();

    // Explicit --force replaces the imported set as one transaction.
    writeFileSync(
      inputPath,
      JSON.stringify({ records: [{ sourceRow: 9, name: "测试丙", number: 20 }] }),
      "utf8",
    );
    const replaced = runImporter(inputPath, databasePath, ["--force"]);
    assert.equal(replaced.status, 0);
    store = new TicketStore(databasePath);
    assert.deepEqual(
      store.db.prepare("SELECT name, number FROM records").all().map((row) => ({
        name: row.name,
        number: Number(row.number),
      })),
      [{ name: "测试丙", number: 20 }],
    );
    store.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }

  const badDirectory = mkdtempSync(join(tmpdir(), "cunpiao-import-bad-"));
  try {
    const badInput = join(badDirectory, "records.json");
    const badDb = join(badDirectory, "tickets.sqlite3");
    for (const records of [
      [
        { name: "Alice", number: 1 },
        { name: "alice", number: 2 },
      ],
      [{ name: "", number: 1 }],
      [{ name: "负数", number: -1 }],
      [{ name: "小数", number: 1.25 }],
    ]) {
      writeFileSync(badInput, JSON.stringify({ records }), "utf8");
      const result = runImporter(badInput, badDb);
      assert.notEqual(result.status, 0);
    }
  } finally {
    rmSync(badDirectory, { recursive: true, force: true });
  }
});

test("一次性导入脚本（错吻 extended 模式）：支持标签/负数/空数字附注，拒绝跨模式脏数据", () => {
  const directory = mkdtempSync(join(tmpdir(), "cunpiao-import-cw-"));
  const dbPath = join(directory, "cuowen.sqlite3");
  const inputPath = join(directory, "records.json");
  try {
    writeFileSync(inputPath, JSON.stringify({
      records: [
        { sourceRow: 1, name: "甲（10礼）", number: 10, tag: "吉", detail: "插/反（1）" },
        { sourceRow: 2, name: " 乙 ", number: -250 },
        { sourceRow: 3, name: "Alice", number: null, detail: "插队 11 次（限）" },
      ],
    }), "utf8");
    const result = runImporter(inputPath, dbPath, ["--site", "cuowen"]);
    assert.equal(result.status, 0);

    const store = new TicketStore(dbPath, { siteId: "cuowen", recordMode: "extended" });
    try {
      assert.equal(store.readSiteId(), "cuowen");
      assert.deepEqual(
        store.db.prepare("SELECT name, number, tag, detail FROM records ORDER BY id").all()
          .map((row) => ({ name: row.name, number: row.number, tag: row.tag, detail: row.detail })),
        [
          { name: "甲（10礼）", number: 10, tag: "吉", detail: "插/反（1）" },
          { name: "乙", number: -250, tag: "", detail: "" },
          { name: "Alice", number: null, tag: "", detail: "插队 11 次（限）" },
        ],
      );
    } finally {
      store.close();
    }

    // 主站模式导入同一批带负数/空数字的数据必须失败。
    const rejectedForPrimary = runImporter(inputPath, join(directory, "should-fail.sqlite3"), ["--site", "lin-haoming"]);
    assert.notEqual(rejectedForPrimary.status, 0);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
