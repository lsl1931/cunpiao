import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createApp } from "../src/app.mjs";
import { ensureInitialAdmin } from "../src/bootstrap.mjs";
import { loadConfig } from "../src/config.mjs";
import { TicketStore } from "../src/db.mjs";

test("存票平台集成：公开查询、权限、增删改查与输入校验", async (t) => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "cunpiao-integration-"));
  const config = loadConfig({
  SITE_ID: "cuowen",
    PORT: "3000",
    HOST: "127.0.0.1",
    DB_PATH: join(temporaryDirectory, "test.sqlite3"),
    COOKIE_SECURE: "false",
    ADMIN_USERNAME: "admin",
    ADMIN_PASSWORD: "integration-password-123",
    SESSION_TTL_HOURS: "1",
  });
  const store = new TicketStore(config.dbPath, { siteId: config.siteId, recordMode: config.recordMode });
  const quietLogger = { info() {}, error(...args) { console.error(...args); } };
  await ensureInitialAdmin(store, config, quietLogger);

  const seed = [
    { name: "林晓", number: 1200, tag: "吉", detail: "插/反（1）" },
    { name: "听雨", number: -250 },
    { name: "林晓风", number: null, detail: "插队（1）" },
    { name: "Alice", number: 1500, tag: "折", detail: "星限 0 · 会员限 0" },
    { name: "bob", number: 25000 },
    { name: "阿木", number: 7 },
  ];
  for (let index = 1; index <= 24; index += 1) {
    seed.push({ name: `测试${String(index).padStart(2, "0")}`, number: index * 10 });
  }
  for (const record of seed) store.createRecord(record);

  const server = createApp({ store, config, logger: quietLogger });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections?.();
    });
    store.close();
    rmSync(temporaryDirectory, { recursive: true, force: true });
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
      // HTML and plain-text routes are expected too.
    }
    return { response, status: response.status, headers: response.headers, text, json };
  }

  let cookie = "";
  let csrf = "";

  await t.test("公开页面、资源和安全响应头", async () => {
    const home = await request("/");
    assert.equal(home.status, 200);
    assert.match(home.headers.get("content-type"), /^text\/html/u);
    assert.match(home.text, /错吻的存票小屋/u);
    assert.match(home.text, /\/assets\/public\.js/u);
    assert.match(home.text, /\/assets\/stickers\/butterfly-main\.webp/u);
    assert.match(home.text, /\/assets\/stickers\/butterfly-mark\.svg/u);
    assert.match(home.text, /错吻/u);
    assert.match(home.text, /rel="icon" href="\/favicon\.png"/u);
    assert.doesNotMatch(home.text, /hachi-|star-smile|xiaoba|favicon\.svg/u);
    assert.doesNotMatch(home.text, /\{\{/u);
    assert.match(home.headers.get("content-security-policy"), /default-src 'self'/u);
    assert.match(home.headers.get("content-security-policy"), /frame-ancestors 'none'/u);
    assert.equal(home.headers.get("x-content-type-options"), "nosniff");
    assert.match(home.headers.get("x-robots-tag"), /noindex/u);
    assert.equal(home.headers.get("x-frame-options"), "DENY");
    assert.equal(home.headers.get("strict-transport-security"), null);

    const robots = await request("/robots.txt");
    assert.equal(robots.status, 200);
    assert.match(robots.text, /Disallow: \//u);

    const script = await request("/assets/public.js");
    assert.equal(script.status, 200);
    assert.match(script.headers.get("content-type"), /^text\/javascript/u);
    assert.match(script.headers.get("cache-control"), /must-revalidate/u);

    const font = await request("/assets/vendor/fonts/cinzel/files/cinzel-latin-700-normal.woff2");
    assert.equal(font.status, 200);
    assert.equal(font.headers.get("content-type"), "font/woff2");
    assert.match(font.headers.get("cache-control"), /immutable/u);

    const mascot = await request("/assets/stickers/butterfly-main.webp");
    assert.equal(mascot.status, 200);
    assert.equal(mascot.headers.get("content-type"), "image/webp");

    const avatar = await request("/assets/stickers/butterfly-avatar.webp");
    assert.equal(avatar.status, 200);
    assert.equal(avatar.headers.get("content-type"), "image/webp");

    const favicon = await request("/favicon.png");
    assert.equal(favicon.status, 200);
    assert.equal(favicon.headers.get("content-type"), "image/png");

    const emblem = await request("/assets/stickers/butterfly-mark.svg");
    assert.equal(emblem.status, 200);
    assert.equal(emblem.headers.get("content-type"), "image/svg+xml");

    for (const retired of ["/assets/stickers/xiaoba-main.webp", "/assets/stickers/xiaoba-avatar.webp", "/assets/stickers/hachi-hero.svg", "/assets/vendor/fonts/fredoka/fonts.css"]) {
      assert.equal((await request(retired)).status, 404, `旧主题资源应已移除：${retired}`);
    }

    const oldFavicon = await request("/favicon.svg");
    assert.equal(oldFavicon.status, 404);

    const traversal = await request("/assets/%2e%2e/%2e%2e/package.json");
    assert.equal(traversal.status, 404);
  });

  await t.test("公开搜索：精确优先、部分匹配、大小写与空查询", async () => {
    const empty = await request("/api/search?q=");
    assert.equal(empty.status, 200);
    assert.deepEqual(empty.json, { query: "", results: [], total: 0, limited: false });
    assert.equal(empty.headers.get("cache-control"), "no-store");

    const missing = await request("/api/search");
    assert.equal(missing.json.total, 0);

    const related = await request(`/api/search?q=${encodeURIComponent("林晓")}`);
    assert.equal(related.status, 200);
    assert.equal(related.json.total, 2);
    assert.equal(related.json.limited, false);
    assert.deepEqual(related.json.results, [
      { name: "林晓", number: 1200, tag: "吉", detail: "插/反（1）", level: 1 },
      { name: "林晓风", number: null, tag: "", detail: "插队（1）", level: 1 },
    ]);
    assert.deepEqual(Object.keys(related.json.results[0]).sort(), ["detail", "level", "name", "number", "tag"]);

    const caseInsensitive = await request("/api/search?q=%20ALICE%20");
    assert.deepEqual(caseInsensitive.json.results, [
      { name: "Alice", number: 1500, tag: "折", detail: "星限 0 · 会员限 0", level: 1 },
    ]);

    const oneCharacter = await request(`/api/search?q=${encodeURIComponent("木")}`);
    assert.deepEqual(oneCharacter.json.results, [{ name: "阿木", number: 7, tag: "", detail: "", level: 1 }]);

    const negative = await request(`/api/search?q=${encodeURIComponent("听雨")}`);
    assert.deepEqual(negative.json.results, [{ name: "听雨", number: -250, tag: "", detail: "", level: 1 }]);

    for (const literal of ["%", "_", "' OR 1=1 --"]) {
      const result = await request(`/api/search?q=${encodeURIComponent(literal)}`);
      assert.equal(result.status, 200);
      assert.equal(result.json.total, 0, `${literal} 不应被当作通配符或 SQL`);
    }

    const limited = await request(`/api/search?q=${encodeURIComponent("测试")}`);
    assert.equal(limited.status, 200);
    assert.equal(limited.json.total, 24);
    assert.equal(limited.json.results.length, 20);
    assert.equal(limited.json.limited, true);

    const tooLong = await request(`/api/search?q=${"长".repeat(41)}`);
    assert.equal(tooLong.status, 400);
    assert.equal(tooLong.json.error.code, "QUERY_TOO_LONG");
  });

  await t.test("后台页面与接口未登录时不会泄露数据", async () => {
    const page = await request("/admin");
    assert.equal(page.status, 302);
    assert.equal(page.headers.get("location"), "/admin/login");

    const loginPage = await request("/admin/login");
    assert.equal(loginPage.status, 200);
    assert.match(loginPage.text, /管理员登录/u);

    const api = await request("/api/admin/records");
    assert.equal(api.status, 401);
    assert.equal(api.json.error.code, "UNAUTHENTICATED");

    const badCookie = await request("/api/admin/records", { cookie: "cunpiao_admin_session=not-a-real-session-token" });
    assert.equal(badCookie.status, 401);
  });

  await t.test("管理员登录：通用错误、会话 Cookie 与 CSRF 凭证", async () => {
    const wrong = await request("/api/admin/login", {
      method: "POST",
      body: { username: "admin", password: "definitely-wrong-password" },
    });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.json.error.code, "INVALID_CREDENTIALS");
    assert.equal(wrong.json.error.message, "账号或密码不正确。");
    assert.equal(wrong.json.details, undefined);

    const valid = await request("/api/admin/login", {
      method: "POST",
      body: { username: " ADMIN ", password: "integration-password-123" },
    });
    assert.equal(valid.status, 200);
    assert.deepEqual(valid.json, { ok: true, username: "admin" });
    const setCookies = valid.headers.getSetCookie();
    const sessionCookie = setCookies.find((value) => value.startsWith(`${config.sessionCookieName}=`));
    assert.ok(sessionCookie);
    assert.match(sessionCookie, /;\s*HttpOnly/u);
    assert.match(sessionCookie, /;\s*SameSite=Strict/u);
    assert.match(sessionCookie, /;\s*Path=\//u);
    assert.match(sessionCookie, /;\s*Max-Age=3600/u);
    assert.doesNotMatch(sessionCookie, /;\s*Secure/u);
    cookie = sessionCookie.split(";")[0];
    assert.match(cookie, /cunpiao_admin_session=[A-Za-z0-9_-]+$/u);

    const admin = await request("/admin", { cookie });
    assert.equal(admin.status, 200);
    assert.match(admin.text, /票鉴管理/u);
    assert.doesNotMatch(admin.text, /\{\{/u);
    assert.doesNotMatch(admin.text, /password_hash|passwordHash/u);
    const csrfMatch = admin.text.match(/<meta name="csrf-token" content="([A-Za-z0-9_-]+)">/u);
    assert.ok(csrfMatch);
    csrf = csrfMatch[1];
    assert.ok(csrf.length >= 40);

    const alreadyLoggedIn = await request("/admin/login", { cookie });
    assert.equal(alreadyLoggedIn.status, 302);
    assert.equal(alreadyLoggedIn.headers.get("location"), "/admin");
  });

  await t.test("后台列表：分页、姓名筛选与不泄露密码字段", async () => {
    const first = await request("/api/admin/records", { cookie });
    assert.equal(first.status, 200);
    assert.equal(first.json.total, 30);
    assert.equal(first.json.page, 1);
    assert.equal(first.json.pageSize, 20);
    assert.equal(first.json.totalPages, 2);
    assert.equal(first.json.items.length, 20);
    assert.equal("passwordHash" in first.json.items[0], false);
    assert.equal("nameKey" in first.json.items[0], false);
    assert.deepEqual(Object.keys(first.json.items[0]).sort(), ["createdAt", "detail", "id", "level", "name", "number", "tag", "updatedAt"]);

    const second = await request("/api/admin/records?page=2", { cookie });
    assert.equal(second.status, 200);
    assert.equal(second.json.page, 2);
    assert.equal(second.json.items.length, 10);
    const ids = new Set([...first.json.items, ...second.json.items].map((item) => item.id));
    assert.equal(ids.size, 30);

    const filtered = await request(`/api/admin/records?q=${encodeURIComponent("林晓")}`, { cookie });
    assert.equal(filtered.status, 200);
    assert.equal(filtered.json.total, 2);
    assert.deepEqual(filtered.json.items.map((item) => item.name).sort(), ["林晓", "林晓风"].sort());

    const outOfRange = await request("/api/admin/records?page=99", { cookie });
    assert.equal(outOfRange.status, 200);
    assert.equal(outOfRange.json.total, 30);
    assert.deepEqual(outOfRange.json.items, []);
  });

  await t.test("CSRF 与字段校验在写入前生效", async () => {
    const noCsrf = await request("/api/admin/records", {
      method: "POST",
      cookie,
      body: { name: "不应被写入", number: 1 },
    });
    assert.equal(noCsrf.status, 403);
    assert.equal(noCsrf.json.error.code, "CSRF_FAILED");

    const wrongCsrf = await request("/api/admin/records", {
      method: "POST",
      cookie,
      csrf: "wrong-token",
      body: { name: "不应被写入", number: 1 },
    });
    assert.equal(wrongCsrf.status, 403);

    const invalid = await request("/api/admin/records", {
      method: "POST",
      cookie,
      csrf,
      body: { name: "   ", number: "abc" },
    });
    assert.equal(invalid.status, 422);
    assert.equal(invalid.json.error.code, "VALIDATION_ERROR");
    assert.ok(invalid.json.error.fields.name);
    assert.ok(invalid.json.error.fields.number);

    for (const [body, field] of [
      [{ name: "小数", number: 1.5 }, "number"],
      [{ name: "长".repeat(41), number: 0 }, "name"],
      [{ name: "过大", number: 1000000000000 }, "number"],
      [{ name: "没数字也没附注", number: "" }, "detail"],
      [{ name: "标签太长", number: 1, tag: "一".repeat(13) }, "tag"],
      [{ name: "附注太长", number: 1, detail: "字".repeat(161) }, "detail"],
    ]) {
      const checked = await request("/api/admin/records", { method: "POST", cookie, csrf, body });
      assert.equal(checked.status, 422);
      assert.ok(checked.json.error.fields[field]);
    }

    const wrongType = await request("/api/admin/records", {
      method: "POST",
      cookie,
      csrf,
      rawBody: "name=plain",
      headers: { "Content-Type": "text/plain" },
    });
    assert.equal(wrongType.status, 415);

    const afterRejected = await request(`/api/search?q=${encodeURIComponent("不应被写入")}`);
    assert.equal(afterRejected.json.total, 0);
  });

  await t.test("增加、改名、改数字、重名保护与删除", async () => {
    const created = await request("/api/admin/records", {
      method: "POST",
      cookie,
      csrf,
      body: { name: "  新 朋友 ", number: "1,234", tag: "吉", detail: "插/反（1）" },
    });
    assert.equal(created.status, 201);
    assert.equal(created.json.item.name, "新 朋友");
    assert.equal(created.json.item.number, 1234);
    assert.equal(created.json.item.tag, "吉");
    assert.equal(created.json.item.detail, "插/反（1）");
    const newId = created.json.item.id;
    assert.ok(Number.isInteger(newId));

    const found = await request(`/api/search?q=${encodeURIComponent("新 朋友")}`);
    assert.deepEqual(found.json.results, [
      { name: "新 朋友", number: 1234, tag: "吉", detail: "插/反（1）", level: 1 },
    ]);

    const duplicate = await request("/api/admin/records", {
      method: "POST",
      cookie,
      csrf,
      body: { name: "新   朋友", number: 9 },
    });
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.json.error.code, "DUPLICATE_NAME");
    assert.equal(duplicate.json.error.existingId, newId);

    const caseDuplicate = await request("/api/admin/records", {
      method: "POST",
      cookie,
      csrf,
      body: { name: "alice", number: 9 },
    });
    assert.equal(caseDuplicate.status, 409);
    assert.equal(caseDuplicate.json.error.code, "DUPLICATE_NAME");

    const renamed = await request(`/api/admin/records/${newId}`, {
      method: "PUT",
      cookie,
      csrf,
      body: { name: "新朋友甲", number: 2000, tag: "折", detail: "星限 0 · 会员限 0" },
    });
    assert.equal(renamed.status, 200);
    assert.equal(renamed.json.item.name, "新朋友甲");
    assert.equal(renamed.json.item.number, 2000);
    assert.equal(renamed.json.item.tag, "折");
    assert.equal(renamed.json.item.detail, "星限 0 · 会员限 0");

    const oldName = await request(`/api/search?q=${encodeURIComponent("新 朋友")}`);
    assert.equal(oldName.json.total, 0);
    const newName = await request(`/api/search?q=${encodeURIComponent("新朋友甲")}`);
    assert.deepEqual(newName.json.results, [
      { name: "新朋友甲", number: 2000, tag: "折", detail: "星限 0 · 会员限 0", level: 1 },
    ]);

    const negativeCreated = await request("/api/admin/records", {
      method: "POST",
      cookie,
      csrf,
      body: { name: "负票测试", number: "-1,250" },
    });
    assert.equal(negativeCreated.status, 201);
    assert.equal(negativeCreated.json.item.number, -1250);
    assert.equal(negativeCreated.json.item.tag, "");
    assert.equal(negativeCreated.json.item.detail, "");
    const negativeId = negativeCreated.json.item.id;

    const statusCreated = await request("/api/admin/records", {
      method: "POST",
      cookie,
      csrf,
      body: { name: "插队的小蝶", number: "", tag: "", detail: "插队 11 次（限）" },
    });
    assert.equal(statusCreated.status, 201);
    assert.equal(statusCreated.json.item.number, null);
    assert.equal(statusCreated.json.item.detail, "插队 11 次（限）");
    const statusId = statusCreated.json.item.id;
    const statusSearch = await request(`/api/search?q=${encodeURIComponent("插队的小蝶")}`);
    assert.deepEqual(statusSearch.json.results, [
      { name: "插队的小蝶", number: null, tag: "", detail: "插队 11 次（限）", level: 1 },
    ]);

    for (const extraId of [negativeId, statusId]) {
      const removedExtra = await request(`/api/admin/records/${extraId}`, { method: "DELETE", cookie, csrf });
      assert.equal(removedExtra.status, 204);
    }

    const duplicateEdit = await request(`/api/admin/records/${newId}`, {
      method: "PUT",
      cookie,
      csrf,
      body: { name: "林晓", number: 1 },
    });
    assert.equal(duplicateEdit.status, 409);
    assert.equal(duplicateEdit.json.error.existingId, 1);

    const missingUpdate = await request("/api/admin/records/999999", {
      method: "PUT",
      cookie,
      csrf,
      body: { name: "不存在", number: 1 },
    });
    assert.equal(missingUpdate.status, 404);

    const removed = await request(`/api/admin/records/${newId}`, {
      method: "DELETE",
      cookie,
      csrf,
    });
    assert.equal(removed.status, 204);
    const gone = await request(`/api/search?q=${encodeURIComponent("新朋友甲")}`);
    assert.equal(gone.json.total, 0);

    const removedAgain = await request(`/api/admin/records/${newId}`, {
      method: "DELETE",
      cookie,
      csrf,
    });
    assert.equal(removedAgain.status, 404);

    const finalPage = await request("/api/admin/records", { cookie });
    assert.equal(finalPage.json.total, 30);
  });

  await t.test("退出登录清除会话，旧 Cookie 随即失效", async () => {
    const noCsrf = await request("/api/admin/logout", {
      method: "POST",
      cookie,
      body: {},
    });
    assert.equal(noCsrf.status, 403);

    const logout = await request("/api/admin/logout", {
      method: "POST",
      cookie,
      csrf,
      body: {},
    });
    assert.equal(logout.status, 204);
    const clearCookie = logout.headers.getSetCookie().find((value) => value.startsWith(`${config.sessionCookieName}=`));
    assert.ok(clearCookie);
    assert.match(clearCookie, /Max-Age=0/u);
    assert.match(clearCookie, /HttpOnly/u);

    const afterward = await request("/api/admin/records", { cookie });
    assert.equal(afterward.status, 401);
  });

  await t.test("同一来源同一账号连续失败会被限流", async () => {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const failure = await request("/api/admin/login", {
        method: "POST",
        body: { username: "nobody", password: "wrong-password-123" },
      });
      assert.equal(failure.status, 401);
    }
    const blocked = await request("/api/admin/login", {
      method: "POST",
      body: { username: "nobody", password: "wrong-password-123" },
    });
    assert.equal(blocked.status, 429);
    assert.equal(blocked.json.error.code, "TOO_MANY_ATTEMPTS");
    assert.ok(Number(blocked.headers.get("retry-after")) > 0);
  });
});
