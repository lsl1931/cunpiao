import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createApp } from "../src/app.mjs";
import { ensureInitialAdmin } from "../src/bootstrap.mjs";
import { loadConfig } from "../src/config.mjs";
import { TicketStore } from "../src/db.mjs";

const TEST_PASSWORD = "effects-integration-123";

function makeGif(label, signature = "GIF89a") {
  return Buffer.concat([Buffer.from(signature, "ascii"), Buffer.from(` ${label} animation bytes`, "utf8")]);
}

function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function dataUrl(buffer) {
  return `data:image/gif;base64,${buffer.toString("base64")}`;
}

async function startSite(t, { siteId, recordMode }) {
  const directory = mkdtempSync(join(tmpdir(), `cunpiao-effects-${siteId}-`));
  const config = loadConfig({
    SITE_ID: siteId,
    PORT: "3000",
    HOST: "127.0.0.1",
    DB_PATH: join(directory, "test.sqlite3"),
    COOKIE_SECURE: "false",
    ADMIN_USERNAME: "admin",
    ADMIN_PASSWORD: TEST_PASSWORD,
    SESSION_TTL_HOURS: "1",
  });
  const store = new TicketStore(config.dbPath, { siteId: config.siteId, recordMode: config.recordMode });
  const quietLogger = { info() {}, error(...args) { console.error(...args); } };
  await ensureInitialAdmin(store, config, quietLogger);
  store.createRecord({ name: "默认等级测试", number: 10 });
  store.createRecord({ name: "特效明星测试", number: 20, level: 2 });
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

  async function request(path, { method = "GET", cookie, csrf, body, headers = {} } = {}) {
    const requestHeaders = { ...headers };
    if (cookie) requestHeaders.Cookie = cookie;
    let payload;
    if (body !== undefined) {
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
    const buffer = Buffer.from(await response.arrayBuffer());
    let json = null;
    try {
      json = JSON.parse(buffer.toString("utf8"));
    } catch {
      // HTML, GIF and empty bodies are expected too.
    }
    return { response, status: response.status, headers: response.headers, buffer, json };
  }

  return { request, store, config, baseUrl };
}

async function login(request) {
  const loginResult = await request("/api/admin/login", {
    method: "POST",
    body: { username: "admin", password: TEST_PASSWORD },
  });
  assert.equal(loginResult.status, 200);
  const cookie = loginResult.headers
    .getSetCookie()
    .find((value) => value.startsWith("cunpiao_admin_session="))
    .split(";")[0];
  const page = await request("/admin", { cookie });
  assert.equal(page.status, 200);
  const csrf = page.json === null
    ? page.buffer.toString("utf8").match(/<meta name="csrf-token" content="([A-Za-z0-9_-]+)">/u)?.[1]
    : null;
  assert.ok(csrf, "登录后的管理页应包含 CSRF token");
  return { cookie, csrf };
}

test("等级与等级特效：两站记录字段、GIF 上传/替换/删除与公开接口", async (t) => {
  for (const site of [
    { siteId: "lin-haoming", recordMode: "simple" },
    { siteId: "cuowen", recordMode: "extended" },
  ]) {
    await t.test(`${site.siteId}（${site.recordMode}）`, async (sub) => {
      const { request, store } = await startSite(sub, site);

      // 未登录保护与未上传状态
      assert.equal((await request("/admin/effects")).status, 302);
      assert.equal((await request("/api/admin/level-effects")).status, 401);
      assert.equal((await request("/api/admin/level-effects/2", { method: "PUT", body: {} })).status, 401);
      assert.equal((await request("/api/admin/level-effects/2", { method: "DELETE" })).status, 401);
      assert.equal((await request("/api/public/level-effects/2")).status, 404);
      assert.equal((await request("/api/public/level-effects/1")).status, 404);
      assert.equal((await request("/api/public/level-effects/2")).json.error.code, "LEVEL_EFFECT_NOT_FOUND");

      const { cookie, csrf } = await login(request);
      const effectsPage = await request("/admin/effects", { cookie });
      assert.equal(effectsPage.status, 200);
      const effectsHtml = effectsPage.buffer.toString("utf8");
      assert.match(effectsHtml, /等级特效/u);
      assert.match(effectsHtml, /admin-effects\.js/u);
      assert.match(effectsHtml, /href="\/admin\/effects"/u);
      assert.doesNotMatch(effectsHtml, /\{\{/u);
      const recordsPage = await request("/admin", { cookie });
      assert.match(recordsPage.buffer.toString("utf8"), /id="record-level"/u);
      assert.match(recordsPage.buffer.toString("utf8"), /href="\/admin\/effects"/u);

      const meta = await request("/api/admin/level-effects", { cookie });
      assert.equal(meta.status, 200);
      assert.deepEqual(meta.json.levels.map((entry) => [entry.level, entry.uploadable, entry.effect.available]), [
        [1, false, false],
        [2, true, false],
      ]);

      // 权限与 CSRF
      const gifA = makeGif("first");
      const gifB = makeGif("second", "GIF87a");
      const noCsrf = await request("/api/admin/level-effects/2", {
        method: "PUT",
        cookie,
        body: { image: dataUrl(gifA) },
      });
      assert.equal(noCsrf.status, 403);
      assert.equal((await request("/api/admin/level-effects/2", { cookie })).status, 405);

      // 1 级不可上传/删除；2 级拒绝非 GIF 与伪装 GIF
      const levelOne = await request("/api/admin/level-effects/1", {
        method: "PUT",
        cookie,
        csrf,
        body: { image: dataUrl(gifA) },
      });
      assert.equal(levelOne.status, 400);
      assert.equal(levelOne.json.error.code, "LEVEL_EFFECT_NOT_ALLOWED");
      assert.equal((await request("/api/admin/level-effects/1", { method: "DELETE", cookie, csrf })).status, 400);
      assert.equal((await request("/api/admin/level-effects/9", { method: "PUT", cookie, csrf, body: {} })).status, 404);
      assert.equal((await request("/api/admin/level-effects/2", { method: "DELETE", cookie, csrf })).status, 404);

      const pngBytes = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
      for (const badImage of [
        `data:image/png;base64,${pngBytes.toString("base64")}`,
        `data:image/gif;base64,${pngBytes.toString("base64")}`,
        "data:image/gif;base64,AAAA",
        "data:image/gif;base64,",
        "",
      ]) {
        const bad = await request("/api/admin/level-effects/2", {
          method: "PUT",
          cookie,
          csrf,
          body: { image: badImage },
        });
        assert.equal(bad.status, 422, `应拒绝非法图片: ${badImage.slice(0, 32)}`);
        assert.ok(bad.json.error.fields.image);
      }

      // 上传合法 GIF
      const uploaded = await request("/api/admin/level-effects/2", {
        method: "PUT",
        cookie,
        csrf,
        body: { image: dataUrl(gifA) },
      });
      assert.equal(uploaded.status, 200);
      assert.equal(uploaded.json.level, 2);
      assert.equal(uploaded.json.effect.available, true);
      assert.equal(uploaded.json.effect.mime, "image/gif");
      assert.equal(uploaded.json.effect.byteSize, gifA.length);
      assert.equal(uploaded.json.effect.version, sha256(gifA).slice(0, 16));
      assert.equal(typeof uploaded.json.effect.updatedAt, "string");
      const metaAfter = await request("/api/admin/level-effects", { cookie });
      assert.equal(metaAfter.json.levels.find((entry) => entry.level === 2).effect.available, true);

      // 公开 GIF：原始字节、类型、缓存头、ETag/304
      const publicGif = await request("/api/public/level-effects/2");
      assert.equal(publicGif.status, 200);
      assert.equal(publicGif.headers.get("content-type"), "image/gif");
      assert.equal(publicGif.headers.get("cache-control"), "public, max-age=0, must-revalidate");
      assert.equal(publicGif.headers.get("etag"), `"${sha256(gifA)}"`);
      assert.deepEqual(publicGif.buffer, gifA);
      const notModified = await request("/api/public/level-effects/2", {
        headers: { "If-None-Match": `"${sha256(gifA)}"` },
      });
      assert.equal(notModified.status, 304);
      assert.equal(notModified.buffer.length, 0);

      // 替换 GIF：版本/字节更新，旧 ETag 不再 304
      const replaced = await request("/api/admin/level-effects/2", {
        method: "PUT",
        cookie,
        csrf,
        body: { image: dataUrl(gifB) },
      });
      assert.equal(replaced.status, 200);
      assert.equal(replaced.json.effect.version, sha256(gifB).slice(0, 16));
      assert.notEqual(replaced.json.effect.version, sha256(gifA).slice(0, 16));
      const oldEtag = await request("/api/public/level-effects/2", { headers: { "If-None-Match": `"${sha256(gifA)}"` } });
      assert.equal(oldEtag.status, 200);
      assert.deepEqual(oldEtag.buffer, gifB);
      assert.equal((await request("/api/public/level-effects/2")).headers.get("etag"), `"${sha256(gifB)}"`);

      // 删除 GIF：公开 404，记录等级不受影响
      const removed = await request("/api/admin/level-effects/2", { method: "DELETE", cookie, csrf });
      assert.equal(removed.status, 204);
      assert.equal((await request("/api/public/level-effects/2")).status, 404);
      const afterDelete = await request("/api/admin/level-effects", { cookie });
      assert.equal(afterDelete.json.levels.find((entry) => entry.level === 2).effect.available, false);
      assert.equal((await request("/api/admin/level-effects/2", { method: "DELETE", cookie, csrf })).status, 404);

      // 记录等级：公开结果/后台列表返回 level；默认 1；显式 2；非法拒绝
      const searchDefault = await request("/api/search?q=%E9%BB%98%E8%AE%A4%E7%AD%89%E7%BA%A7%E6%B5%8B%E8%AF%95");
      assert.equal(searchDefault.status, 200);
      const defaultRow = searchDefault.json.results[0];
      assert.equal(defaultRow.name, "默认等级测试");
      assert.equal(defaultRow.level, 1);
      assert.equal(
        Object.keys(defaultRow).sort().join(","),
        site.recordMode === "simple" ? "level,name,number" : "detail,level,name,number,tag",
      );
      const searchSpecial = await request("/api/search?q=%E7%89%B9%E6%95%88%E6%98%8E%E6%98%9F%E6%B5%8B%E8%AF%95");
      assert.equal(searchSpecial.json.results[0].level, 2);

      const list = await request("/api/admin/records", { cookie });
      assert.ok(list.json.items.some((item) => item.name === "特效明星测试" && item.level === 2));
      assert.ok(list.json.items.every((item) => "level" in item));

      const createdDefault = await request("/api/admin/records", {
        method: "POST",
        cookie,
        csrf,
        body: { name: "未传等级新记录", number: 30 },
      });
      assert.equal(createdDefault.status, 201);
      assert.equal(createdDefault.json.item.level, 1);

      const createdInvalid = await request("/api/admin/records", {
        method: "POST",
        cookie,
        csrf,
        body: { name: "非法等级新记录", number: 30, level: 3 },
      });
      assert.equal(createdInvalid.status, 422);
      assert.match(createdInvalid.json.error.fields.level, /1 级或 2 级/u);

      const createdLevelTwo = await request("/api/admin/records", {
        method: "POST",
        cookie,
        csrf,
        body: { name: "显式2级新记录", number: 30, level: 2 },
      });
      assert.equal(createdLevelTwo.status, 201);
      assert.equal(createdLevelTwo.json.item.level, 2);
      const levelTwoId = createdLevelTwo.json.item.id;

      // 旧缓存页面 PUT 不带 level：必须保留原 2 级，不能降回 1 级
      const renameWithoutLevel = await request(`/api/admin/records/${levelTwoId}`, {
        method: "PUT",
        cookie,
        csrf,
        body: { name: "显式2级改名", number: 31 },
      });
      assert.equal(renameWithoutLevel.status, 200);
      assert.equal(renameWithoutLevel.json.item.name, "显式2级改名");
      assert.equal(renameWithoutLevel.json.item.number, 31);
      assert.equal(renameWithoutLevel.json.item.level, 2);

      const downgrade = await request(`/api/admin/records/${levelTwoId}`, {
        method: "PUT",
        cookie,
        csrf,
        body: { name: "显式2级改名", number: 31, level: 1 },
      });
      assert.equal(downgrade.status, 200);
      assert.equal(downgrade.json.item.level, 1);

      // store 层也只允许 2 级拥有特效
      assert.throws(() => store.upsertLevelEffect(1, { mime: "image/gif", image: gifA, sha256: sha256(gifA) }), /INVALID_LEVEL_EFFECT/u);
    });
  }
});

test("等级特效按站点数据库隔离：同一主机上两站各自存储、互不可见", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "cunpiao-effects-isolation-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const lin = new TicketStore(join(dir, "lin.sqlite3"), { siteId: "lin-haoming", recordMode: "simple" });
  const cw = new TicketStore(join(dir, "cuowen.sqlite3"), { siteId: "cuowen", recordMode: "extended" });
  try {
    const linGif = makeGif("lin-only");
    const cwGif = makeGif("cuowen-only");
    lin.upsertLevelEffect(2, { mime: "image/gif", image: linGif, sha256: sha256(linGif) });
    assert.equal(lin.getLevelEffect(2).sha256, sha256(linGif));
    assert.equal(cw.getLevelEffect(2), null);
    cw.upsertLevelEffect(2, { mime: "image/gif", image: cwGif, sha256: sha256(cwGif) });
    assert.equal(cw.getLevelEffect(2).sha256, sha256(cwGif));
    assert.equal(lin.getLevelEffect(2).sha256, sha256(linGif));
    assert.equal(lin.listLevelEffects()[2].byteSize, linGif.length);
    assert.equal(cw.listLevelEffects()[2].byteSize, cwGif.length);
  } finally {
    lin.close();
    cw.close();
  }
});
