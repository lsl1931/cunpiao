import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { TicketStore, CURRENT_SCHEMA_VERSION } from "../src/db.mjs";
import { hashPassword } from "../src/auth.mjs";
import { createApp } from "../src/app.mjs";
import { ensureInitialAdmin } from "../src/bootstrap.mjs";
import { loadConfig } from "../src/config.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function contentTablesSql() {
  return `
    CREATE TABLE price_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 40),
      price_text TEXT NOT NULL CHECK (length(trim(price_text)) BETWEEN 1 AND 30),
      note TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 80),
      sort_order INTEGER NOT NULL CHECK (sort_order >= 0),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX price_items_sort_order ON price_items(sort_order, id);
    CREATE TABLE payment_codes (
      provider TEXT PRIMARY KEY CHECK (provider IN ('wechat', 'alipay')),
      mime TEXT NOT NULL CHECK (mime IN ('image/png', 'image/jpeg', 'image/webp')),
      image BLOB NOT NULL CHECK (length(image) BETWEEN 1 AND 3145728),
      byte_size INTEGER NOT NULL CHECK (byte_size BETWEEN 1 AND 3145728),
      sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
      updated_at TEXT NOT NULL
    );
  `;
}

function baseSql() {
  return `
    CREATE TABLE admins (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE sessions (
      token_hash TEXT PRIMARY KEY,
      admin_id INTEGER NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
      csrf_token TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX sessions_expires_at ON sessions(expires_at);
  `;
}

function siteMetaSql() {
  return `
    CREATE TABLE site_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `;
}

async function makeLegacyDb(filePath, kind) {
  const db = new DatabaseSync(filePath);
  const now = new Date().toISOString();
  const passwordHash = await hashPassword("original-live-password-123");
  if (kind === "lin-v1") {
    db.exec(`
      ${baseSql()}
      CREATE TABLE records (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        name_key TEXT NOT NULL UNIQUE,
        number INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      PRAGMA user_version = 1;
    `);
  } else if (kind === "lin-v2") {
    db.exec(`
      ${baseSql()}
      CREATE TABLE records (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        name_key TEXT NOT NULL UNIQUE,
        number INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      ${contentTablesSql()}
      PRAGMA user_version = 2;
    `);
    db.prepare("INSERT INTO price_items (name, price_text, note, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run("已有价目", "¥10", "迁移前应保留", 0, now, now);
    // 模拟站长已上传的收款码（真实 PNG 字节、sha256 长度 64），验证迁移不丢已上传图片
    const samplePng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
    db.prepare("INSERT INTO payment_codes (provider, mime, image, byte_size, sha256, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run("wechat", "image/png", samplePng, samplePng.length, "a".repeat(64), now);
  } else if (kind === "cuowen-v3") {
    db.exec(`
      ${baseSql()}
      CREATE TABLE records (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        name_key TEXT NOT NULL UNIQUE,
        number INTEGER CHECK (number IS NULL OR (typeof(number) = 'integer' AND number BETWEEN -999999999999 AND 999999999999)),
        tag TEXT NOT NULL DEFAULT '',
        detail TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        CHECK (number IS NOT NULL OR length(trim(detail)) > 0)
      );
      ${contentTablesSql()}
      PRAGMA user_version = 3;
    `);
  } else if (kind === "lin-v4" || kind === "cuowen-v4") {
    db.exec(`
      ${baseSql()}
      CREATE TABLE records (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 40),
        name_key TEXT NOT NULL UNIQUE CHECK (length(name_key) BETWEEN 1 AND 40),
        number INTEGER CHECK (number IS NULL OR (typeof(number) = 'integer' AND number BETWEEN -999999999999 AND 999999999999)),
        tag TEXT NOT NULL DEFAULT '' CHECK (length(tag) <= 12),
        detail TEXT NOT NULL DEFAULT '' CHECK (length(detail) <= 160),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        CHECK (number IS NOT NULL OR length(trim(detail)) > 0)
      );
      ${contentTablesSql()}
      ${siteMetaSql()}
      PRAGMA user_version = 4;
    `);
    db.prepare("INSERT INTO site_meta (key, value) VALUES ('site_id', ?)")
      .run(kind === "lin-v4" ? "lin-haoming" : "cuowen");
    db.prepare("INSERT INTO price_items (name, price_text, note, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run("v4 原有价目", "¥20", "升级 v5 前已有", 0, now, now);
  }

  db.prepare("INSERT INTO admins (username, password_hash, created_at) VALUES (?, ?, ?)").run("admin", passwordHash, now);
  const adminId = Number(db.prepare("SELECT id FROM admins WHERE username = 'admin'").get().id);
  db.prepare("INSERT INTO sessions (token_hash, admin_id, csrf_token, created_at, expires_at) VALUES (?, ?, ?, ?, ?)")
    .run("tok-hash", adminId, "csrf", Date.now(), Date.now() + 3600_000);

  for (let i = 1; i <= 99; i += 1) {
    if (kind === "cuowen-v3" || kind === "cuowen-v4") {
      db.prepare("INSERT INTO records (name, name_key, number, tag, detail, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(`错吻票友${i}`, `错吻票友${i}`, i === 2 ? -250 : (i === 3 ? null : i * 10), i === 1 ? "吉" : "", i === 3 ? "插队状态" : "", now, now);
    } else if (kind === "lin-v4") {
      db.prepare("INSERT INTO records (name, name_key, number, tag, detail, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(`浩铭票友${i}`, `浩铭票友${i}`, i * 10, "", "", now, now);
    } else {
      db.prepare("INSERT INTO records (name, name_key, number, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
        .run(`浩铭票友${i}`, `浩铭票友${i}`, i * 10, now, now);
    }
  }
  db.close();
}

function readRawMeta(filePath) {
  const db = new DatabaseSync(filePath, { readOnly: true });
  try {
    return {
      userVersion: Number(db.prepare("PRAGMA user_version").get().user_version),
      count: Number(db.prepare("SELECT count(*) AS total FROM records").get().total),
    };
  } finally {
    db.close();
  }
}

test("林浩铭旧 v2 库（已有价目表）就地升级 v5：记录、价目、密码与登录完整保留", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "cunpiao-mig-lin-"));
  const file = join(dir, "live.sqlite3");
  await makeLegacyDb(file, "lin-v2");
  const store = new TicketStore(file, { siteId: "lin-haoming", recordMode: "simple" });
  assert.equal(store.db.prepare("PRAGMA user_version").get().user_version, CURRENT_SCHEMA_VERSION);
  assert.equal(store.readSiteId(), "lin-haoming");
  assert.equal(store.listRecords({ pageSize: 100 }).total, 99);
  assert.equal(store.listPriceItems().length, 1);
  assert.equal(store.listPriceItems()[0].name, "已有价目");
  assert.equal(store.listPaymentCodes().wechat.available, true);
  assert.equal(store.getPaymentCode("wechat").image.length, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64").length);
  assert.equal(store.getAdminByUsername("admin").passwordHash.startsWith("scrypt$"), true);

  // API 返回保持林浩铭纯数字结构（不多出 tag/detail 字段），原密码可直接登录。
  const config = loadConfig({
    SITE_ID: "lin-haoming",
    DB_PATH: file,
    COOKIE_SECURE: "false",
    ADMIN_USERNAME: "admin",
    ADMIN_PASSWORD: "brand-new-password-should-not-overwrite",
  });
  await ensureInitialAdmin(store, config, { info() {}, error() {} });
  const server = createApp({ store, config, logger: { info() {}, error() {} } });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    await new Promise((resolve) => { server.close(resolve); server.closeAllConnections?.(); });
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const found = await (await fetch(`${origin}/api/search?q=浩铭票友1`)).json();
  assert.deepEqual(found.results[0], { name: "浩铭票友1", number: 10, level: 1 });

  const login = await fetch(`${origin}/api/admin/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "original-live-password-123" }),
  });
  assert.equal(login.status, 200);

  const adminList = store.listRecords({ query: "浩铭票友1" });
  assert.deepEqual(Object.keys(adminList.items[0]).sort(), ["createdAt", "id", "level", "name", "number", "updatedAt"]);
});

test("错吻旧 v3 库就地升级 v5：负数、空数字、标签与附注全部保留", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "cunpiao-mig-cw-"));
  const file = join(dir, "live.sqlite3");
  await makeLegacyDb(file, "cuowen-v3");
  const store = new TicketStore(file, { siteId: "cuowen", recordMode: "extended" });
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });

  assert.equal(store.db.prepare("PRAGMA user_version").get().user_version, CURRENT_SCHEMA_VERSION);
  assert.equal(store.readSiteId(), "cuowen");
  const neg = store.searchPublic("错吻票友2").results[0];
  assert.equal(neg.number, -250);
  const nullItem = store.searchPublic("错吻票友3").results[0];
  assert.equal(nullItem.number, null);
  assert.equal(nullItem.detail, "插队状态");
  assert.equal(store.searchPublic("错吻票友1").results[0].tag, "吉");
  assert.equal(store.searchPublic("错吻票友2").results[0].level, 1);
});

test("统一平台 v4 库（两站）就地升级 v5：旧记录默认 1 级，原数据与 2 级特效均可保留", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "cunpiao-mig-v4-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const item of [
    { kind: "lin-v4", siteId: "lin-haoming", recordMode: "simple", wrong: "cuowen" },
    { kind: "cuowen-v4", siteId: "cuowen", recordMode: "extended", wrong: "lin-haoming" },
  ]) {
    const file = join(dir, `${item.kind}.sqlite3`);
    await makeLegacyDb(file, item.kind);
    // 升级前：拿错站配置打开 v4 库必须拒绝，且原库不被修改
    assert.throws(
      () => new TicketStore(file, { siteId: item.wrong }),
      /站点身份不匹配|防串库/u,
    );
    assert.deepEqual(readRawMeta(file), { userVersion: 4, count: 99 });

    const store = new TicketStore(file, { siteId: item.siteId, recordMode: item.recordMode });
    assert.equal(store.db.prepare("PRAGMA user_version").get().user_version, CURRENT_SCHEMA_VERSION);
    assert.equal(store.readSiteId(), item.siteId);
    assert.equal(store.listRecords({ pageSize: 100 }).total, 99);
    assert.ok(store.listRecords({ pageSize: 100 }).items.every((row) => row.level === 1));
    assert.equal(store.listPriceItems()[0].name, "v4 原有价目");
    assert.deepEqual(store.listLevelEffects(), {
      2: { available: false, version: null, updatedAt: null, mime: null, byteSize: 0 },
    });

    const gif = Buffer.from("GIF89a" + "v4-to-v5-effect-test", "ascii");
    store.createRecord({ name: "升级后2级测试", number: 10, level: 2 });
    store.upsertLevelEffect(2, { mime: "image/gif", image: gif, sha256: "b".repeat(64) });
    store.close();

    const reopened = new TicketStore(file, { siteId: item.siteId, recordMode: item.recordMode });
    try {
      assert.equal(reopened.searchPublic("升级后2级测试").results[0].level, 2);
      assert.deepEqual(reopened.getLevelEffect(2).image, gif);
      assert.equal(reopened.readSiteId(), item.siteId);
    } finally {
      reopened.close();
    }
  }
});

test("防串库红线：两站旧库与已盖章 v5 库双向拒绝混用，且拒绝时原库不被改动", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "cunpiao-guard-"));
  const linFile = join(dir, "lin.sqlite3");
  const cwFile = join(dir, "cuowen.sqlite3");
  await makeLegacyDb(linFile, "lin-v2");
  await makeLegacyDb(cwFile, "cuowen-v3");
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  // 1. 错吻配置打开林浩铭 v2 库（旧版会误建 price_items 崩溃）-> 明确拒绝，原库仍 v2。
  assert.throws(
    () => new TicketStore(linFile, { siteId: "cuowen", recordMode: "extended" }),
    /串库|归属/u,
  );
  assert.deepEqual(readRawMeta(linFile), { userVersion: 2, count: 99 });

  // 2. 林浩铭配置打开错吻 v3 库 -> 明确拒绝，原库仍 v3。
  assert.throws(
    () => new TicketStore(cwFile, { siteId: "lin-haoming", recordMode: "simple" }),
    /串库|归属/u,
  );
  assert.deepEqual(readRawMeta(cwFile), { userVersion: 3, count: 99 });

  // 3. 各自用正确配置升级到 v5 后，表结构完全一致，仍靠 site_meta 拒绝对方站点启动！
  const linStore = new TicketStore(linFile, { siteId: "lin-haoming", recordMode: "simple" });
  linStore.close();
  const cwStore = new TicketStore(cwFile, { siteId: "cuowen", recordMode: "extended" });
  cwStore.close();

  assert.throws(
    () => new TicketStore(linFile, { siteId: "cuowen", recordMode: "extended" }),
    /站点身份不匹配|防串库/u,
  );
  assert.throws(
    () => new TicketStore(cwFile, { siteId: "lin-haoming", recordMode: "simple" }),
    /站点身份不匹配|防串库/u,
  );

  // 4. 过高版本数据库拒绝启动。
  const futureFile = join(dir, "future.sqlite3");
  const fdb = new DatabaseSync(futureFile);
  fdb.exec("PRAGMA user_version = 99;");
  fdb.close();
  assert.throws(() => new TicketStore(futureFile), /比当前程序更新/u);
});

test("verify-backup.mjs：拦截错站备份与无管理员备份，且不在备份旁留下临时文件", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "cunpiao-verify-test-"));
  const linFile = join(dir, "lin-backup.sqlite3");
  const emptyAdminFile = join(dir, "no-admin.sqlite3");
  await makeLegacyDb(linFile, "lin-v2");
  await makeLegacyDb(emptyAdminFile, "lin-v2");
  const cleanDb = new DatabaseSync(emptyAdminFile);
  cleanDb.exec("DELETE FROM admins;");
  cleanDb.close();
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const script = join(ROOT, "scripts/verify-backup.mjs");
  const run = (file, siteId) => spawnSync(process.execPath, [script, file], {
    env: { ...process.env, SITE_ID: siteId },
    encoding: "utf8",
  });

  assert.equal(run(linFile, "lin-haoming").status, 0);
  const wrongSite = run(linFile, "cuowen");
  assert.equal(wrongSite.status, 1);
  assert.match(wrongSite.stderr, /已拒绝恢复以防两站数据混用/u);
  assert.equal(run(emptyAdminFile, "lin-haoming").status, 1);

  assert.equal(existsSync(`${linFile}-wal`), false);
  assert.equal(existsSync(`${linFile}-shm`), false);
  assert.deepEqual(readdirSync(dir).sort(), ["lin-backup.sqlite3", "no-admin.sqlite3"]);
});

test("init-seed-db.mjs：按站点生成 v5 种子（支持可选 level）并拒绝不符合本站规则的初始记录", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "cunpiao-seed-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const script = join(ROOT, "scripts/init-seed-db.mjs");
  const recordsJson = join(dir, "seed.json");
  writeFileSync(recordsJson, JSON.stringify({
    records: [{ name: "测试负票", number: -50, tag: "折", detail: "扣减", level: 2 }],
  }), "utf8");

  const cwSeed = join(dir, "cuowen-seed.sqlite3");
  const ok = spawnSync(process.execPath, [script, cwSeed, "--site", "cuowen", "--records", recordsJson], { encoding: "utf8" });
  assert.equal(ok.status, 0, ok.stderr);
  const store = new TicketStore(cwSeed, { siteId: "cuowen", recordMode: "extended" });
  assert.equal(store.adminCount(), 0);
  assert.equal(store.readSiteId(), "cuowen");
  assert.equal(store.db.prepare("PRAGMA user_version").get().user_version, CURRENT_SCHEMA_VERSION);
  assert.equal(store.searchPublic("测试负票").results[0].number, -50);
  assert.equal(store.searchPublic("测试负票").results[0].level, 2);
  store.close();

  // 同样的负数种子不能用于林浩铭主站（构建期直接失败，防止带错初始数据上线）。
  const linSeed = join(dir, "lin-seed.sqlite3");
  const bad = spawnSync(process.execPath, [script, linSeed, "--site", "lin-haoming", "--records", recordsJson], { encoding: "utf8" });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /字段规则/u);
});
