import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createApp } from "../src/app.mjs";
import { ensureInitialAdmin } from "../src/bootstrap.mjs";
import { loadConfig } from "../src/config.mjs";
import { TicketStore } from "../src/db.mjs";

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_SIGNATURE = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function dataUrl(mime, bytes) {
  return `data:${mime};base64,${bytes.toString("base64")}`;
}

function makeImage(mime, marker) {
  const signature = mime === "image/png" ? PNG_SIGNATURE : JPEG_SIGNATURE;
  return Buffer.concat([signature, Buffer.from(marker)]);
}

test("数据库从 v2 升级到 v3：保留旧数据、新内容表和二进制图片重开后仍在", () => {
  const directory = mkdtempSync(join(tmpdir(), "cunpiao-migrate-"));
  const file = join(directory, "tickets.sqlite3");
  try {
    const legacy = new DatabaseSync(file);
    legacy.exec(`
      PRAGMA foreign_keys = ON;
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
      CREATE TABLE records (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 40),
        name_key TEXT NOT NULL UNIQUE CHECK (length(name_key) BETWEEN 1 AND 40),
        number INTEGER CHECK (
          number IS NULL OR (
            typeof(number) = 'integer' AND number BETWEEN -999999999999 AND 999999999999
          )
        ),
        tag TEXT NOT NULL DEFAULT '' CHECK (length(tag) <= 12),
        detail TEXT NOT NULL DEFAULT '' CHECK (length(detail) <= 160),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        CHECK (number IS NOT NULL OR length(trim(detail)) > 0)
      );
      PRAGMA user_version = 2;
    `);
    legacy
      .prepare("INSERT INTO admins (username, password_hash, created_at) VALUES (?, ?, ?)")
      .run("admin", "scrypt$test$hash", "2026-12-23T00:00:00.000Z");
    legacy
      .prepare(
        `INSERT INTO records (name, name_key, number, tag, detail, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run("旧票记录", "旧票记录", -250, "折", "升级前已有", "2026-12-23T00:00:00.000Z", "2026-12-23T00:00:01.000Z");
    legacy.close();

    const store = new TicketStore(file, { siteId: "cuowen", recordMode: "extended" });
    let png;
    try {
      assert.equal(store.db.prepare("PRAGMA user_version").get().user_version, 5);
      assert.equal(store.readSiteId(), "cuowen");
      assert.equal(store.getAdminByUsername("admin").passwordHash, "scrypt$test$hash");
      assert.deepEqual(
        store.listRecords().items.map((item) => ({
          name: item.name,
          number: item.number,
          tag: item.tag,
          detail: item.detail,
          level: item.level,
        })),
        [{ name: "旧票记录", number: -250, tag: "折", detail: "升级前已有", level: 1 }],
      );
      assert.deepEqual(store.listPriceItems(), []);
      assert.deepEqual(store.listPaymentCodes(), {
        wechat: { available: false, version: null, updatedAt: null, mime: null, byteSize: 0 },
        alipay: { available: false, version: null, updatedAt: null, mime: null, byteSize: 0 },
      });
      store.createPriceItem({ name: "升级后新项目", price: "¥9.9", note: "迁移后添加" });
      png = makeImage("image/png", "wechat-after-migration");
      store.upsertPaymentCode("wechat", {
        mime: "image/png",
        image: png,
        sha256: sha256(png),
      });
    } finally {
      store.close();
    }

    const reopened = new TicketStore(file, { siteId: "cuowen", recordMode: "extended" });
    try {
      assert.equal(reopened.db.prepare("PRAGMA user_version").get().user_version, 5);
      assert.equal(reopened.getAdminByUsername("admin").username, "admin");
      assert.deepEqual(reopened.listRecords().items.map((item) => item.name), ["旧票记录"]);
      assert.deepEqual(reopened.listPriceItems().map((item) => item.name), ["升级后新项目"]);
      assert.deepEqual(reopened.getPaymentCode("wechat").image, png);
    } finally {
      reopened.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("价目表与收款码：公开内容、权限、校验、上传、替换、排序和删除", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "cunpiao-content-"));
  const config = loadConfig({
    SITE_ID: "cuowen",
    PORT: "3000",
    HOST: "127.0.0.1",
    DB_PATH: join(directory, "test.sqlite3"),
    COOKIE_SECURE: "false",
    ADMIN_USERNAME: "admin",
    ADMIN_PASSWORD: "content-integration-123",
    SESSION_TTL_HOURS: "1",
  });
  const store = new TicketStore(config.dbPath, { siteId: config.siteId, recordMode: config.recordMode });
  const quietLogger = { info() {}, error(...args) { console.error(...args); } };
  await ensureInitialAdmin(store, config, quietLogger);
  store.createRecord({ name: "原本的票", number: 321, tag: "吉", detail: "内容功能不影响查询" });
  const server = createApp({ store, config, logger: quietLogger });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections?.();
    });
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });

  async function request(path, { method = "GET", cookie, csrf, body, rawBody, headers = {} } = {}) {
    const requestHeaders = { ...headers };
    if (cookie) requestHeaders.Cookie = cookie;
    let payload;
    if (rawBody !== undefined) {
      payload = rawBody;
    } else if (body !== undefined) {
      payload = JSON.stringify(body);
      if (!Object.keys(requestHeaders).some((name) => name.toLowerCase() === "content-type")) {
        requestHeaders["Content-Type"] = "application/json";
      }
    }
    if (csrf) requestHeaders["X-CSRF-Token"] = csrf;
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: requestHeaders,
      body: payload,
      redirect: "manual",
    });
    const text = await response.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { response, status: response.status, headers: response.headers, text, json };
  }

  let cookie = "";
  let csrf = "";

  await t.test("初始为空：公开两个入口和内容接口可用，未上传的收款码返回 404", async () => {
    const home = await request("/");
    assert.equal(home.status, 200);
    for (const marker of [
      'data-open-service="price"',
      'data-open-service="payment"',
      'id="price-dialog"',
      'id="payment-dialog"',
      "/assets/public.js",
    ]) {
      assert.ok(home.text.includes(marker), `首页应包含 ${marker}`);
    }
    const css = await request("/assets/public.css");
    assert.equal(css.status, 200);
    assert.match(css.text, /\.payment-tabs/u);
    const adminJs = await request("/assets/admin-content.js");
    assert.equal(adminJs.status, 200);
    assert.match(adminJs.headers.get("content-type"), /^text\/javascript/u);

    const content = await request("/api/public/content");
    assert.equal(content.status, 200);
    assert.equal(content.headers.get("cache-control"), "no-store");
    assert.deepEqual(content.json, {
      priceItems: [],
      paymentCodes: {
        wechat: { available: false, version: null, updatedAt: null },
        alipay: { available: false, version: null, updatedAt: null },
      },
    });
    for (const provider of ["wechat", "alipay"]) {
      const missing = await request(`/api/public/payment-codes/${provider}`);
      assert.equal(missing.status, 404);
      assert.equal(missing.json.error.code, "PAYMENT_CODE_NOT_FOUND");
    }
    assert.equal((await request("/api/public/payment-codes/bank")).status, 404);
    assert.equal((await request("/api/public/content", { method: "POST" })).status, 405);

    assert.equal((await request("/api/admin/content")).status, 401);
    const unauthPrice = await request("/api/admin/price-items", {
      method: "POST",
      body: { name: "不能写入", price: "1" },
    });
    assert.equal(unauthPrice.status, 401);
    const unauthQr = await request("/api/admin/payment-codes/wechat", {
      method: "PUT",
      body: { image: "data:image/png;base64,AAAA" },
    });
    assert.equal(unauthQr.status, 401);
    const adminPage = await request("/admin/content");
    assert.equal(adminPage.status, 302);
    assert.equal(adminPage.headers.get("location"), "/admin/login");
  });

  await t.test("管理员登录后内容管理页受保护、带 CSRF，旧票查询不受影响", async () => {
    const login = await request("/api/admin/login", {
      method: "POST",
      body: { username: "admin", password: "content-integration-123" },
    });
    assert.equal(login.status, 200);
    cookie = login.headers
      .getSetCookie()
      .find((value) => value.startsWith(`${config.sessionCookieName}=`))
      .split(";")[0];
    const page = await request("/admin/content", { cookie });
    assert.equal(page.status, 200);
    assert.match(page.text, /价目与收款/u);
    assert.match(page.text, /微信支付/u);
    assert.match(page.text, /支付宝/u);
    assert.doesNotMatch(page.text, /\{\{/u);
    assert.doesNotMatch(page.text, /password_hash|passwordHash/u);
    const csrfMatch = page.text.match(/<meta name="csrf-token" content="([A-Za-z0-9_-]+)">/u);
    assert.ok(csrfMatch);
    csrf = csrfMatch[1];

    const recordsPage = await request("/admin", { cookie });
    assert.match(recordsPage.text, /href="\/admin\/content"/u);
    const content = await request("/api/admin/content", { cookie });
    assert.equal(content.status, 200);
    assert.deepEqual(content.json, {
      priceItems: [],
      paymentCodes: {
        wechat: { available: false, version: null, updatedAt: null, mime: null, byteSize: 0 },
        alipay: { available: false, version: null, updatedAt: null, mime: null, byteSize: 0 },
      },
    });
    const search = await request("/api/search?q=%E5%8E%9F%E6%9C%AC%E7%9A%84%E7%A5%A8");
    assert.deepEqual(search.json.results, [
      { name: "原本的票", number: 321, tag: "吉", detail: "内容功能不影响查询", level: 1 },
    ]);
  });

  let first;
  let second;
  let third;

  await t.test("价目 CRUD、排序与输入校验", async () => {
    const noCsrf = await request("/api/admin/price-items", {
      method: "POST",
      cookie,
      body: { name: "不应保存", price: "1元" },
    });
    assert.equal(noCsrf.status, 403);
    assert.equal(noCsrf.json.error.code, "CSRF_FAILED");
    const wrongCsrf = await request("/api/admin/price-items", {
      method: "POST",
      cookie,
      csrf: "wrong-token",
      body: { name: "不应保存", price: "1元" },
    });
    assert.equal(wrongCsrf.status, 403);

    for (const [body, field] of [
      [{ name: "  ", price: "¥10" }, "name"],
      [{ name: "项目", price: "" }, "price"],
      [{ name: "项".repeat(41), price: "¥10" }, "name"],
      [{ name: "项目", price: "价".repeat(31) }, "price"],
      [{ name: "项目", price: "¥10", note: "字".repeat(81) }, "note"],
    ]) {
      const invalid = await request("/api/admin/price-items", {
        method: "POST",
        cookie,
        csrf,
        body,
      });
      assert.equal(invalid.status, 422);
      assert.equal(invalid.json.error.code, "VALIDATION_ERROR");
      assert.ok(invalid.json.error.fields[field]);
    }
    assert.equal((await request("/api/admin/content", { cookie })).json.priceItems.length, 0);

    const createdFirst = await request("/api/admin/price-items", {
      method: "POST",
      cookie,
      csrf,
      body: { name: "  单张\t星票 ", price: "  ¥10  一张 ", note: "  含  电子票根 " },
    });
    assert.equal(createdFirst.status, 201);
    first = createdFirst.json.item;
    assert.deepEqual(
      { name: first.name, price: first.price, note: first.note, sortOrder: first.sortOrder },
      { name: "单张 星票", price: "¥10 一张", note: "含 电子票根", sortOrder: 0 },
    );
    assert.ok(Number.isInteger(first.id));

    const createdSecond = await request("/api/admin/price-items", {
      method: "POST",
      cookie,
      csrf,
      body: { name: "整册星票", price: "¥88 / 5张" },
    });
    assert.equal(createdSecond.status, 201);
    second = createdSecond.json.item;
    assert.equal(second.note, "");
    assert.equal(second.sortOrder, 1);
    const createdThird = await request("/api/admin/price-items", {
      method: "POST",
      cookie,
      csrf,
      body: { name: "私人定制", price: "面议", note: "先沟通再确认" },
    });
    third = createdThird.json.item;
    assert.equal(third.sortOrder, 2);

    const publicBefore = await request("/api/public/content");
    assert.deepEqual(publicBefore.json.priceItems, [
      { name: "单张 星票", price: "¥10 一张", note: "含 电子票根" },
      { name: "整册星票", price: "¥88 / 5张", note: "" },
      { name: "私人定制", price: "面议", note: "先沟通再确认" },
    ]);
    assert.deepEqual(Object.keys(publicBefore.json.priceItems[0]).sort(), ["name", "note", "price"]);

    const edited = await request(`/api/admin/price-items/${second.id}`, {
      method: "PUT",
      cookie,
      csrf,
      body: { name: "整册星票", price: "¥90 / 5张", note: "售完即止" },
    });
    assert.equal(edited.status, 200);
    assert.equal(edited.json.item.price, "¥90 / 5张");
    assert.equal(edited.json.item.note, "售完即止");
    assert.equal(edited.json.item.id, second.id);
    second = edited.json.item;
    const publicEdited = await request("/api/public/content");
    assert.equal(publicEdited.json.priceItems[1].price, "¥90 / 5张");

    for (const ids of [
      [first.id, first.id, second.id],
      [first.id, second.id],
      [first.id, second.id, third.id, 99999],
      "not-an-array",
    ]) {
      const badOrder = await request("/api/admin/price-items/order", {
        method: "PUT",
        cookie,
        csrf,
        body: { ids },
      });
      assert.equal(badOrder.status, 400);
      assert.equal(badOrder.json.error.code, "INVALID_PRICE_ORDER");
    }
    const badOrderNoCsrf = await request("/api/admin/price-items/order", {
      method: "PUT",
      cookie,
      body: { ids: [third.id, second.id, first.id] },
    });
    assert.equal(badOrderNoCsrf.status, 403);

    const reordered = await request("/api/admin/price-items/order", {
      method: "PUT",
      cookie,
      csrf,
      body: { ids: [third.id, first.id, second.id] },
    });
    assert.equal(reordered.status, 200);
    assert.deepEqual(reordered.json.priceItems.map((item) => item.name), [
      "私人定制",
      "单张 星票",
      "整册星票",
    ]);
    assert.deepEqual(reordered.json.priceItems.map((item) => item.sortOrder), [0, 1, 2]);
    assert.deepEqual(
      (await request("/api/public/content")).json.priceItems.map((item) => item.name),
      ["私人定制", "单张 星票", "整册星票"],
    );

    assert.equal(
      (await request("/api/admin/price-items/999999", {
        method: "PUT",
        cookie,
        csrf,
        body: { name: "不存在", price: "1" },
      })).status,
      404,
    );
    assert.equal(
      (await request("/api/admin/price-items/999999", { method: "DELETE", cookie, csrf })).status,
      404,
    );
    const removed = await request(`/api/admin/price-items/${first.id}`, {
      method: "DELETE",
      cookie,
      csrf,
    });
    assert.equal(removed.status, 204);
    assert.deepEqual(
      (await request("/api/public/content")).json.priceItems.map((item) => item.name),
      ["私人定制", "整册星票"],
    );
    const staleOrder = await request("/api/admin/price-items/order", {
      method: "PUT",
      cookie,
      csrf,
      body: { ids: [third.id, first.id, second.id] },
    });
    assert.equal(staleOrder.status, 400);
  });

  await t.test("收款码上传、原图读取、条件请求、替换与删除", async () => {
    const wechatA = makeImage("image/png", "wechat-collection-code-first");
    const wechatB = makeImage("image/png", "wechat-collection-code-second");
    const alipay = makeImage("image/jpeg", "alipay-collection-code");

    const noCsrf = await request("/api/admin/payment-codes/wechat", {
      method: "PUT",
      cookie,
      body: { image: dataUrl("image/png", wechatA) },
    });
    assert.equal(noCsrf.status, 403);

    for (const [payload, message] of [
      [{ image: "" }, "请选择收款码图片"],
      [{ image: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=" }, "只支持"],
      [{ image: dataUrl("image/png", Buffer.from("not-an-image")) }, "图片内容"],
      [{ image: dataUrl("image/jpeg", wechatA) }, "图片内容与格式不符"],
      [{ image: 123 }, "请选择收款码图片"],
    ]) {
      const invalid = await request("/api/admin/payment-codes/wechat", {
        method: "PUT",
        cookie,
        csrf,
        body: payload,
      });
      assert.equal(invalid.status, 422);
      assert.equal(invalid.json.error.code, "VALIDATION_ERROR");
      assert.ok(invalid.json.error.fields.image);
      assert.match(invalid.json.error.fields.image, new RegExp(message, "u"));
    }
    assert.equal((await request("/api/public/content")).json.paymentCodes.wechat.available, false);
    assert.equal(
      (await request("/api/admin/payment-codes/bank", {
        method: "PUT",
        cookie,
        csrf,
        body: { image: dataUrl("image/png", wechatA) },
      })).status,
      404,
    );

    const oversized = Buffer.alloc(3 * 1024 * 1024 + 1);
    PNG_SIGNATURE.copy(oversized, 0);
    const tooBig = await request("/api/admin/payment-codes/wechat", {
      method: "PUT",
      cookie,
      csrf,
      body: { image: dataUrl("image/png", oversized) },
    });
    assert.equal(tooBig.status, 422);
    assert.match(tooBig.json.error.fields.image, /3MB/u);
    const bodyTooLarge = await request("/api/admin/payment-codes/wechat", {
      method: "PUT",
      cookie,
      csrf,
      rawBody: JSON.stringify({ image: `data:image/png;base64,${"A".repeat(6 * 1024 * 1024 + 64)}` }),
      headers: { "Content-Type": "application/json" },
    });
    assert.equal(bodyTooLarge.status, 413);
    assert.equal((await request("/api/public/content")).json.paymentCodes.wechat.available, false);

    const uploadedA = await request("/api/admin/payment-codes/wechat", {
      method: "PUT",
      cookie,
      csrf,
      body: { image: dataUrl("image/png", wechatA) },
    });
    assert.equal(uploadedA.status, 200);
    const firstMeta = uploadedA.json.paymentCode;
    assert.equal(firstMeta.available, true);
    assert.equal(firstMeta.version, sha256(wechatA).slice(0, 16));
    assert.equal(firstMeta.mime, "image/png");
    assert.equal(firstMeta.byteSize, wechatA.length);
    assert.ok(Date.parse(firstMeta.updatedAt));

    const adminContent = await request("/api/admin/content", { cookie });
    assert.deepEqual(adminContent.json.paymentCodes.wechat, firstMeta);
    assert.equal(adminContent.json.paymentCodes.alipay.available, false);
    assert.equal(JSON.stringify(adminContent.json).includes(wechatA.toString("base64")), false);
    const publicAfterA = await request("/api/public/content");
    assert.deepEqual(publicAfterA.json.paymentCodes.wechat, {
      available: true,
      version: firstMeta.version,
      updatedAt: firstMeta.updatedAt,
    });

    const imageResponseA = await fetch(`${baseUrl}/api/public/payment-codes/wechat?v=${firstMeta.version}`);
    assert.equal(imageResponseA.status, 200);
    assert.equal(imageResponseA.headers.get("content-type"), "image/png");
    assert.equal(imageResponseA.headers.get("content-length"), String(wechatA.length));
    assert.equal(imageResponseA.headers.get("etag"), `"${sha256(wechatA)}"`);
    assert.equal(imageResponseA.headers.get("x-content-type-options"), "nosniff");
    assert.match(imageResponseA.headers.get("cache-control"), /^public, max-age=0, must-revalidate/u);
    assert.deepEqual(Buffer.from(await imageResponseA.arrayBuffer()), wechatA);

    const cached = await fetch(`${baseUrl}/api/public/payment-codes/wechat`, {
      headers: { "If-None-Match": `"${sha256(wechatA)}"` },
    });
    assert.equal(cached.status, 304);
    assert.equal((await cached.arrayBuffer()).byteLength, 0);
    const changed = await fetch(`${baseUrl}/api/public/payment-codes/wechat`, {
      headers: { "If-None-Match": `"${sha256(wechatB)}"` },
    });
    assert.equal(changed.status, 200);
    assert.deepEqual(Buffer.from(await changed.arrayBuffer()), wechatA);

    const uploadedAlipay = await request("/api/admin/payment-codes/alipay", {
      method: "PUT",
      cookie,
      csrf,
      body: { image: dataUrl("image/jpeg", alipay) },
    });
    assert.equal(uploadedAlipay.status, 200);
    assert.equal(uploadedAlipay.json.paymentCode.mime, "image/jpeg");
    const imageResponseAlipay = await fetch(`${baseUrl}/api/public/payment-codes/alipay`);
    assert.equal(imageResponseAlipay.status, 200);
    assert.equal(imageResponseAlipay.headers.get("content-type"), "image/jpeg");
    assert.deepEqual(Buffer.from(await imageResponseAlipay.arrayBuffer()), alipay);

    const replaced = await request("/api/admin/payment-codes/wechat", {
      method: "PUT",
      cookie,
      csrf,
      body: { image: dataUrl("image/png", wechatB) },
    });
    assert.equal(replaced.status, 200);
    const replacedMeta = replaced.json.paymentCode;
    assert.notEqual(replacedMeta.version, firstMeta.version);
    assert.equal(replacedMeta.version, sha256(wechatB).slice(0, 16));
    const imageResponseB = await fetch(
      `${baseUrl}/api/public/payment-codes/wechat?v=${replacedMeta.version}`,
    );
    assert.equal(imageResponseB.headers.get("etag"), `"${sha256(wechatB)}"`);
    assert.deepEqual(Buffer.from(await imageResponseB.arrayBuffer()), wechatB);
    const cachedOld = await fetch(`${baseUrl}/api/public/payment-codes/wechat`, {
      headers: { "If-None-Match": `"${sha256(wechatA)}"` },
    });
    assert.equal(cachedOld.status, 200);
    assert.deepEqual(Buffer.from(await cachedOld.arrayBuffer()), wechatB);

    const deleted = await request("/api/admin/payment-codes/alipay", {
      method: "DELETE",
      cookie,
      csrf,
    });
    assert.equal(deleted.status, 204);
    assert.equal((await request("/api/public/payment-codes/alipay")).status, 404);
    assert.equal((await request("/api/admin/content", { cookie })).json.paymentCodes.alipay.available, false);
    assert.equal(
      (await request("/api/admin/payment-codes/alipay", { method: "DELETE", cookie, csrf })).status,
      404,
    );
    assert.equal((await request("/api/admin/payment-codes/wechat", {
      method: "DELETE",
      cookie,
    })).status, 403);
    assert.equal((await request("/api/admin/content", { cookie })).json.paymentCodes.wechat.available, true);
    const finalContent = await request("/api/public/content");
    assert.equal(finalContent.json.paymentCodes.wechat.version, replacedMeta.version);
    assert.equal(finalContent.json.paymentCodes.alipay.available, false);
    assert.deepEqual(finalContent.json.priceItems.map((item) => item.name), ["私人定制", "整册星票"]);
  });
});
