#!/usr/bin/env node
/**
 * 副站（错吻）查询端与管理后台浏览器验收脚本。
 * 使用临时数据库与内置合成测试数据（不读取私有 storage/、不触碰真实数据），随机空闲端口运行。
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { createApp } from "../../src/app.mjs";
import { ensureInitialAdmin } from "../../src/bootstrap.mjs";
import { loadConfig } from "../../src/config.mjs";
import { TicketStore } from "../../src/db.mjs";
import { validateRecordInput } from "../../src/validation.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const ARTIFACTS = join(ROOT, "test-artifacts");
const SCREENSHOT = (name) => join(ARTIFACTS, `${name}.png`);
const TEST_PASSWORD = "ui-check-password-123";
const TEST_USERNAME = "ui-admin";

const browserPath = [
  process.env.CUNPIAO_TEST_BROWSER,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
].find((candidate) => candidate && existsSync(candidate));
if (!browserPath) throw new Error("没有找到可用于界面验收的 Chrome / Edge。");

const tempDirectory = mkdtempSync(join(tmpdir(), "cunpiao-ui-"));
const config = loadConfig({
  SITE_ID: "cuowen",
  PORT: "3000",
  HOST: "127.0.0.1",
  DB_PATH: join(tempDirectory, "ui.sqlite3"),
  COOKIE_SECURE: "false",
  ADMIN_USERNAME: TEST_USERNAME,
  ADMIN_PASSWORD: TEST_PASSWORD,
  SESSION_TTL_HOURS: "1",
});
const store = new TicketStore(config.dbPath, { siteId: config.siteId, recordMode: config.recordMode });
// 固定 93 条合成记录：覆盖断言所需的小柠唯一匹配、云朵、柚精确命中 + 3 条相关（含 -250 负数），其余为不干扰查询的编号名。
const sourceRecords = [
  { name: "小柠（10礼）", number: 600, tag: "吉", detail: "插/反（1）" },
  { name: "云朵", number: 2350, tag: "折", detail: "" },
  { name: "柚", number: 0, tag: "", detail: "" },
  { name: "小柚", number: -250, tag: "", detail: "" },
  { name: "柚晓", number: 1200, tag: "", detail: "" },
  { name: "阿柚", number: 45, tag: "", detail: "" },
];
for (let index = 1; index <= 87; index += 1) {
  sourceRecords.push({
    name: `夜蝶票友${String(index).padStart(3, "0")}`,
    number: index % 5 === 0 ? null : index * 11,
    tag: index % 5 === 0 ? "折" : "",
    detail: index % 5 === 0 ? `状态记录 ${index}` : "",
  });
}
assert.equal(sourceRecords.length, 93);
const quietLogger = { info() {}, error(...args) { console.error(...args); } };
await ensureInitialAdmin(store, config, quietLogger);
for (const record of sourceRecords) {
  const checked = validateRecordInput({
    name: record.name,
    number: record.number,
    tag: record.tag,
    detail: record.detail,
  }, config.recordMode);
  assert.equal(checked.ok, true);
  store.createRecord(checked.value);
}

const server = createApp({ store, config, logger: quietLogger });
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ executablePath: browserPath, headless: true });
const problems = [];
const results = [];

function observe(page, label) {
  page.on("pageerror", (error) => problems.push(`${label} 页面异常: ${error.message}`));
  page.on("console", (message) => {
    // Failed-resource notices are emitted by Chrome for responses that these
    // checks deliberately provoke (aborted fetch, wrong login, duplicate name).
    // Script errors and all other console errors still fail the check.
    if (message.type() === "error" && !message.text().startsWith("Failed to load resource:")) {
      problems.push(`${label} 控制台错误: ${message.text()}`);
    }
  });
}

async function noHorizontalOverflow(page, label) {
  const overflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  assert.ok(
    overflow.scrollWidth <= overflow.clientWidth,
    `${label} 出现了横向溢出: ${JSON.stringify(overflow)}`,
  );
}

async function waitForRowCount(page, expected) {
  await page.waitForFunction(
    (count) => document.querySelectorAll("#records-body tr[data-record-id]").length === count,
    expected,
  );
}

async function searchAdmin(page, query) {
  const input = page.locator("#records-search");
  await input.fill(query);
  if (query === "") {
    await page.waitForFunction(() => document.querySelector("#records-summary")?.textContent?.includes("共 93 条记录"));
  } else {
    await page.locator("#records-summary", { hasText: `找到` }).waitFor();
  }
}

try {
  mkdirSync(ARTIFACTS, { recursive: true });

  // ---- Public site: desktop -------------------------------------------
  const desktopContext = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const desktop = await desktopContext.newPage();
  observe(desktop, "桌面查询页");
  await desktop.goto(`${origin}/`, { waitUntil: "networkidle" });
  await desktop.evaluate(() => document.fonts.ready);
  await desktop.waitForTimeout(850);
  await noHorizontalOverflow(desktop, "桌面查询页");
  assert.match(await desktop.title(), /错吻的存票小屋/u);
  await desktop.screenshot({ path: SCREENSHOT("public-desktop-idle"), fullPage: true });

  await desktop.locator("#name-input").fill("小柠");
  await desktop.locator("#name-input").press("Enter");
  await desktop.locator(".ticket--result").waitFor();
  await desktop.waitForTimeout(750);
  assert.equal(await desktop.locator(".ticket-name").textContent(), "小柠（10礼）");
  assert.equal(await desktop.locator(".ticket-number").textContent(), "600");
  assert.equal(await desktop.locator(".ticket-tag").textContent(), "吉");
  assert.equal(await desktop.locator(".detail-chip").textContent(), "插/反（1）");
  assert.equal(new URL(desktop.url()).searchParams.get("q"), "小柠");
  await desktop.screenshot({ path: SCREENSHOT("public-desktop-result"), fullPage: true });
  results.push("桌面查询页：首屏、回车查询、结果票据与地址参数同步通过");

  // Shared URL restores the query and result.
  await desktop.goto(`${origin}/?q=${encodeURIComponent("云朵")}`, { waitUntil: "networkidle" });
  await desktop.locator(".ticket--result").waitFor();
  await desktop.waitForTimeout(750);
  assert.equal(await desktop.locator(".ticket-name").textContent(), "云朵");
  assert.equal(await desktop.locator(".ticket-number").textContent(), "2,350");
  assert.equal(await desktop.locator(".ticket-tag").textContent(), "折");
  results.push("带查询参数的链接可直接打开对应结果");
  await desktopContext.close();

  // ---- Public site: phone primary experience --------------------------
  const phoneContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });
  const phone = await phoneContext.newPage();
  observe(phone, "手机查询页");
  await phone.goto(`${origin}/`, { waitUntil: "networkidle" });
  await phone.evaluate(() => document.fonts.ready);
  await phone.waitForTimeout(850);
  await noHorizontalOverflow(phone, "手机查询页");

  const firstScreen = await phone.evaluate(() => {
    const input = document.querySelector("#name-input").getBoundingClientRect();
    const button = document.querySelector("#search-button").getBoundingClientRect();
    return { inputTop: input.top, inputBottom: input.bottom, buttonHeight: button.height, viewport: innerHeight };
  });
  assert.ok(firstScreen.inputTop >= 0 && firstScreen.inputBottom <= firstScreen.viewport, "手机首屏应能看到完整搜索框");
  assert.ok(firstScreen.buttonHeight >= 44, "手机搜索按钮的触控高度应至少 44px");
  await phone.screenshot({ path: SCREENSHOT("public-mobile-idle"), fullPage: true });

  // Empty submission is caught locally and focuses the input.
  await phone.locator("#search-button").tap();
  await phone.waitForFunction(() => document.querySelector("#search-hint")?.classList.contains("is-error"));
  assert.equal(await phone.locator("#search-hint").textContent(), "请先输入姓名。");
  assert.equal(await phone.locator("#name-input").getAttribute("aria-invalid"), "true");
  assert.equal(await phone.evaluate(() => document.activeElement?.id), "name-input");

  await phone.locator("#name-input").fill("小柠");
  await phone.locator("#search-button").tap();
  await phone.locator(".ticket--result").waitFor();
  await phone.waitForTimeout(850);
  assert.equal(await phone.evaluate(() => document.activeElement?.id), "", "提交后手机输入框应收起键盘");
  assert.equal(await phone.locator(".ticket-number").textContent(), "600");
  assert.match(await phone.locator(".ticket .sr-only").textContent(), /600/u);
  const resultInView = await phone.evaluate(() => {
    const rect = document.querySelector(".ticket--result").getBoundingClientRect();
    return rect.top >= 0 && rect.top < innerHeight && rect.bottom > 0;
  });
  assert.equal(resultInView, true, "手机提交后应把结果票据带入视野");
  await noHorizontalOverflow(phone, "手机查询结果");
  await phone.screenshot({ path: SCREENSHOT("public-mobile-result"), fullPage: true });
  results.push("手机查询：首屏可见搜索、触控尺寸、收起键盘、结果进入视野及可读数字通过");

  // No-result feedback keeps the query legible and stays inside the viewport.
  await phone.locator("#name-input").fill("这个人不存在");
  await phone.locator("#search-button").tap();
  await phone.locator(".empty-result").waitFor();
  assert.match(await phone.locator(".empty-result h3").textContent(), /没有找到「这个人不存在」/u);
  await phone.waitForTimeout(320);
  await phone.screenshot({ path: SCREENSHOT("public-mobile-empty"), fullPage: true });

  // Partial-name results use the paper ledger list.
  await phone.locator("#name-input").fill("柚");
  await phone.locator("#search-button").tap();
  await phone.locator(".ticket--result").waitFor();
  await phone.locator(".result-ledger").waitFor();
  assert.equal(await phone.locator(".ticket-name").textContent(), "柚");
  assert.equal(await phone.locator(".ticket-number").textContent(), "0");
  assert.equal(await phone.locator(".ledger-row").count(), 3);
  assert.match(await phone.locator(".related-head h3").textContent(), /还有 3 条相关记录/u);
  assert.equal(await phone.locator(".ledger-number.is-negative").textContent(), "-250");
  await phone.waitForTimeout(480);
  await phone.screenshot({ path: SCREENSHOT("public-mobile-matches"), fullPage: true });
  results.push("手机无结果与部分姓名多条匹配状态通过");

  // The related rows shown below an exact ticket are clickable and use the same single-result flow.
  assert.equal(
    await phone.locator(".ledger-row").evaluateAll((rows) => rows.every((row) => row.tagName === "BUTTON" && row.type === "button")),
    true,
    "相关记录列表项应为可点击按钮",
  );
  await phone.locator('.ledger-row[data-search-name="小柚"]').click();
  await phone.locator(".ticket--result").waitFor();
  assert.equal(await phone.locator(".ticket-name").textContent(), "小柚");
  await phone.waitForFunction(
    () => document.querySelector(".ticket--result .ticket-number")?.textContent?.trim() === "-250",
    null,
    { timeout: 5000 },
  );
  assert.equal(await phone.locator(".result-ledger").count(), 0);
  assert.equal(await phone.locator("#name-input").inputValue(), "小柚");
  assert.equal(new URL(phone.url()).searchParams.get("q"), "小柚");
  assert.equal(await phone.getByRole("button", { name: /返回/ }).count(), 0, "不保留返回列表按钮");
  await phone.waitForTimeout(350);
  await phone.screenshot({ path: SCREENSHOT("public-mobile-picked-result"), fullPage: true });
  results.push("手机相关记录点击列表项进入同一套单人大票签流程（姓名、负数数字、地址同步、无返回按钮）通过");

  // Failed query exposes retry; retrying succeeds.
  let abortOnce = true;
  await phone.route("**/api/search?*", async (route) => {
    if (abortOnce) {
      abortOnce = false;
      await route.abort("failed");
    } else {
      await route.continue();
    }
  });
  await phone.locator("#name-input").fill("云朵");
  await phone.locator("#search-button").tap();
  await phone.locator(".load-error .retry-button").waitFor();
  await phone.locator(".retry-button").click();
  await phone.locator(".ticket--result").waitFor();
  await phone.waitForTimeout(750);
  assert.equal(await phone.locator(".ticket-number").textContent(), "2,350");
  await phone.unroute("**/api/search?*");
  results.push("手机查询失败后可原地重试，并获得正确结果");
  await phoneContext.close();

  // ---- Admin: desktop workflow ----------------------------------------
  const adminContext = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
  const admin = await adminContext.newPage();
  observe(admin, "桌面管理后台");
  await admin.goto(`${origin}/admin`, { waitUntil: "networkidle" });
  await admin.waitForURL("**/admin/login");
  await admin.evaluate(() => document.fonts.ready);
  await admin.waitForTimeout(800);
  await noHorizontalOverflow(admin, "管理员登录页");
  await admin.screenshot({ path: SCREENSHOT("admin-login-desktop"), fullPage: true });

  await admin.locator("#login-username").fill(TEST_USERNAME);
  await admin.locator("#login-password").fill("wrong-password");
  await admin.locator("#login-submit").click();
  await admin.locator("#login-error").waitFor();
  assert.equal(await admin.locator("#login-error").textContent(), "账号或密码不正确。");

  await admin.locator("#login-password").fill(TEST_PASSWORD);
  await admin.locator("#login-submit").click();
  await admin.waitForURL("**/admin");
  await waitForRowCount(admin, 20);
  assert.equal(await admin.locator("#records-summary").textContent(), "共 93 条记录");
  assert.equal(await admin.locator("#page-indicator").textContent(), "第 1 / 5 页");
  assert.equal(await admin.locator("#pagination-summary").textContent(), "显示第 1–20 条，共 93 条");
  assert.equal(await admin.locator("#admin-username").textContent(), TEST_USERNAME);
  await noHorizontalOverflow(admin, "桌面管理后台");
  await admin.screenshot({ path: SCREENSHOT("admin-desktop-list"), fullPage: false });

  await admin.locator("#next-page").click();
  await admin.waitForFunction(() => document.querySelector("#page-indicator")?.textContent === "第 2 / 5 页");
  assert.equal(await admin.locator(".cell-name").count(), 20);
  await admin.locator("#previous-page").click();
  await admin.waitForFunction(() => document.querySelector("#page-indicator")?.textContent === "第 1 / 5 页");

  await admin.locator("#records-search").fill("小柠");
  await waitForRowCount(admin, 1);
  assert.match(await admin.locator("#records-summary").textContent(), /找到 1 条/u);
  assert.equal(await admin.locator(".cell-name").textContent(), "小柠（10礼）");
  assert.equal(await admin.locator(".cell-number").textContent(), "600");
  assert.equal(await admin.locator(".admin-tag").textContent(), "吉");
  assert.equal(await admin.locator(".cell-detail-text").textContent(), "插/反（1）");
  assert.equal(await admin.locator("#search-clear").isVisible(), true);
  await admin.screenshot({ path: SCREENSHOT("admin-desktop-filtered"), fullPage: false });

  // Edit a record and verify both the table and public API update.
  await admin.locator('[data-action="edit"]').click();
  await admin.locator("#record-dialog[open]").waitFor();
  assert.equal(await admin.locator("#record-dialog-title").textContent(), "编辑记录");
  assert.equal(await admin.locator("#record-name").inputValue(), "小柠（10礼）");
  assert.equal(await admin.locator("#record-number").inputValue(), "600");
  assert.equal(await admin.locator("#record-tag").inputValue(), "吉");
  assert.equal(await admin.locator("#record-detail").inputValue(), "插/反（1）");
  assert.equal(await admin.locator("#record-level").inputValue(), "1");
  await admin.locator("#record-number").fill("601");
  await admin.locator("#record-level").selectOption("2");
  await admin.locator("#record-save").click();
  await admin.locator("#record-dialog").waitFor({ state: "hidden" });
  await admin.waitForFunction(() => document.querySelector(".cell-number")?.textContent === "601");
  await admin.locator(".toast", { hasText: "已保存「小柠（10礼）」的修改" }).waitFor();
  assert.equal(await admin.locator(".level-badge").textContent(), "2 级");
  const changedPublic = await (await fetch(`${origin}/api/search?q=${encodeURIComponent("小柠")}`)).json();
  assert.deepEqual(changedPublic.results, [{ name: "小柠（10礼）", number: 601, tag: "吉", detail: "插/反（1）", level: 2 }]);

  // Restore the number and normal level for later screenshots.
  await admin.locator('[data-action="edit"]').click();
  await admin.locator("#record-dialog[open]").waitFor();
  assert.equal(await admin.locator("#record-level").inputValue(), "2");
  await admin.locator("#record-number").fill("600");
  await admin.locator("#record-level").selectOption("1");
  await admin.locator("#record-save").click();
  await admin.locator("#record-dialog").waitFor({ state: "hidden" });
  await admin.waitForFunction(() => document.querySelector(".cell-number")?.textContent === "600");
  assert.equal(await admin.locator(".level-badge").count(), 0);
  const restoredPublic = await (await fetch(`${origin}/api/search?q=${encodeURIComponent("小柠")}`)).json();
  assert.deepEqual(restoredPublic.results, [{ name: "小柠（10礼）", number: 600, tag: "吉", detail: "插/反（1）", level: 1 }]);
  results.push("后台登录、分页、筛选、编辑等级与数字并立即同步公众查询通过");

  // Add, reject duplicate, and delete.
  await admin.locator("#search-clear").click();
  await waitForRowCount(admin, 20);
  await admin.waitForFunction(() => document.querySelectorAll(".toast").length === 0);
  await admin.locator("#add-record-button").click();
  await admin.locator("#record-dialog[open]").waitFor();
  await admin.waitForTimeout(350);
  assert.equal(await admin.locator("#record-dialog-title").textContent(), "新增记录");
  assert.equal(await admin.locator("#record-level").inputValue(), "1");
  await admin.locator("#record-name").fill("界面验收测试");
  await admin.locator("#record-number").fill("123,456");
  await admin.locator("#record-tag").fill("折");
  await admin.locator("#record-detail").fill("星限 0 · 会员限 0");
  await admin.screenshot({ path: SCREENSHOT("admin-desktop-add-dialog"), fullPage: false });
  await admin.locator("#record-save").click();
  await admin.locator("#record-dialog").waitFor({ state: "hidden" });
  await admin.locator(".toast", { hasText: "已新增「界面验收测试」" }).waitFor();
  await admin.waitForFunction(() => document.querySelector("#records-summary")?.textContent === "共 94 条记录");
  assert.equal(await admin.locator("#records-body tr[data-record-id]").first().locator(".cell-name").textContent(), "界面验收测试");
  assert.equal(await admin.locator("#records-body tr[data-record-id]").first().locator(".cell-number").textContent(), "123,456");
  assert.equal(await admin.locator("#records-body tr[data-record-id]").first().locator(".admin-tag").textContent(), "折");
  assert.equal(await admin.locator("#records-body tr[data-record-id]").first().locator(".cell-detail-text").textContent(), "星限 0 · 会员限 0");
  const createdPublic = await (await fetch(`${origin}/api/search?q=${encodeURIComponent("界面验收测试")}`)).json();
  assert.deepEqual(createdPublic.results, [{ name: "界面验收测试", number: 123456, tag: "折", detail: "星限 0 · 会员限 0", level: 1 }]);

  await admin.locator("#add-record-button").click();
  await admin.locator("#record-dialog[open]").waitFor();
  await admin.locator("#record-name").fill("界面验收测试");
  await admin.locator("#record-number").fill("9");
  await admin.locator("#record-save").click();
  await admin.locator("#record-name-error").waitFor();
  assert.match(await admin.locator("#record-name-error").textContent(), /已有相同姓名/u);
  await admin.locator("#record-cancel").click();
  await admin.locator("#record-dialog").waitFor({ state: "hidden" });

  await admin.locator("#records-search").fill("界面验收测试");
  await waitForRowCount(admin, 1);
  await admin.waitForFunction(() => document.querySelectorAll(".toast").length === 0);
  await admin.locator('[data-action="delete"]').click();
  await admin.locator("#delete-dialog[open]").waitFor();
  await admin.waitForTimeout(350);
  assert.equal(await admin.locator("#delete-name-preview").textContent(), "界面验收测试");
  assert.equal(await admin.locator("#delete-number-preview").textContent(), "123,456（折） · 星限 0 · 会员限 0");
  await admin.screenshot({ path: SCREENSHOT("admin-desktop-delete-dialog"), fullPage: false });
  await admin.keyboard.press("Escape");
  await admin.locator("#delete-dialog").waitFor({ state: "hidden" });
  await admin.locator('[data-action="delete"]').click();
  await admin.locator("#delete-dialog[open]").waitFor();
  await admin.locator("#delete-confirm").click();
  await admin.locator("#delete-dialog").waitFor({ state: "hidden" });
  await admin.locator(".toast", { hasText: "已删除「界面验收测试」" }).waitFor();
  await admin.locator(".table-empty-row").waitFor();
  const deletedPublic = await (await fetch(`${origin}/api/search?q=${encodeURIComponent("界面验收测试")}`)).json();
  assert.equal(deletedPublic.total, 0);
  results.push("新增（含千位逗号）、同名拦截、删除确认、Esc 取消与删除同步通过");

  // Edge data: a long name and the largest allowed number on narrow phones.
  await admin.locator("#search-clear").click();
  await waitForRowCount(admin, 20);
  await admin.waitForFunction(() => document.querySelectorAll(".toast").length === 0);
  await admin.locator("#add-record-button").click();
  await admin.locator("#record-dialog[open]").waitFor();
  await admin.locator("#record-name").fill("超长名字测试一二三");
  await admin.locator("#record-number").fill("999999999999");
  await admin.locator("#record-save").click();
  await admin.locator("#record-dialog").waitFor({ state: "hidden" });
  await admin.waitForFunction(() => document.querySelector("#records-summary")?.textContent === "共 94 条记录");

  for (const width of [320, 360, 375]) {
    const edgeContext = await browser.newContext({
      viewport: { width, height: 800 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
    });
    const edgePage = await edgeContext.newPage();
    observe(edgePage, `${width}px 手机查询页`);
    await edgePage.goto(`${origin}/?q=${encodeURIComponent("超长名字测试一二三")}`, { waitUntil: "networkidle" });
    await edgePage.locator(".ticket--result").waitFor();
    await edgePage.waitForTimeout(1000);
    const fit = await edgePage.evaluate(() => {
      const card = document.querySelector(".ticket--result").getBoundingClientRect();
      const number = document.querySelector(".ticket-number").getBoundingClientRect();
      const heading = document.querySelector(".ticket-name").getBoundingClientRect();
      const mascot = document.querySelector(".ticket-mascot").getBoundingClientRect();
      const nameRange = document.createRange();
      nameRange.selectNodeContents(document.querySelector(".ticket-name"));
      const nameClearsMascot = [...nameRange.getClientRects()].every(
        (line) => line.right <= mascot.left || line.left >= mascot.right || line.bottom <= mascot.top || line.top >= mascot.bottom,
      );
      return {
        viewport: innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
        numberInside: number.left >= card.left + 4 && number.right <= card.right - 4,
        nameInside: heading.left >= card.left && heading.right <= card.right,
        nameClearsMascot,
        numberText: document.querySelector(".ticket-number").textContent,
      };
    });
    assert.ok(fit.scrollWidth <= fit.viewport, `${width}px 查询结果横向溢出: ${JSON.stringify(fit)}`);
    assert.equal(fit.numberInside, true, `${width}px 最大数字溢出星票: ${JSON.stringify(fit)}`);
    assert.equal(fit.nameInside, true, `${width}px 超长姓名溢出星票: ${JSON.stringify(fit)}`);
    assert.equal(fit.nameClearsMascot, true, `${width}px 超长姓名被错吻头像遮挡: ${JSON.stringify(fit)}`);
    assert.equal(fit.numberText, "999,999,999,999");
    if (width === 360) await edgePage.screenshot({ path: SCREENSHOT("public-mobile-edge-360"), fullPage: true });
    await edgeContext.close();
  }
  results.push("320–375px 窄屏、10 字长姓名和 12 位最大数字均无溢出通过");

  await admin.locator("#records-search").fill("超长名字测试一二三");
  await waitForRowCount(admin, 1);
  await admin.waitForFunction(() => document.querySelectorAll(".toast").length === 0);
  await admin.locator('[data-action="delete"]').click();
  await admin.locator("#delete-dialog[open]").waitFor();
  await admin.locator("#delete-confirm").click();
  await admin.locator("#delete-dialog").waitFor({ state: "hidden" });
  await admin.locator(".table-empty-row").waitFor();
  const afterEdgeCleanup = await (await fetch(`${origin}/api/search?q=${encodeURIComponent("超长名字测试一二三")}`)).json();
  assert.equal(afterEdgeCleanup.total, 0);

  await admin.locator("#logout-button").click();
  await admin.waitForURL("**/admin/login");
  await admin.reload({ waitUntil: "networkidle" });
  assert.equal(await admin.locator("#login-form").isVisible(), true);
  results.push("退出登录后回到登录页，会话不可复用");
  await adminContext.close();

  // ---- Admin: occasional phone use -----------------------------------
  const mobileAdminContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });
  const mobileAdmin = await mobileAdminContext.newPage();
  observe(mobileAdmin, "手机管理后台");
  await mobileAdmin.goto(`${origin}/admin/login`, { waitUntil: "networkidle" });
  await mobileAdmin.evaluate(() => document.fonts.ready);
  await mobileAdmin.waitForTimeout(800);
  await noHorizontalOverflow(mobileAdmin, "手机登录页");
  await mobileAdmin.screenshot({ path: SCREENSHOT("admin-login-mobile"), fullPage: true });
  await mobileAdmin.locator("#login-username").fill(TEST_USERNAME);
  await mobileAdmin.locator("#login-password").fill(TEST_PASSWORD);
  await mobileAdmin.locator("#login-submit").click();
  await mobileAdmin.waitForURL("**/admin");
  await waitForRowCount(mobileAdmin, 20);
  await noHorizontalOverflow(mobileAdmin, "手机管理后台");
  const touchTargets = await mobileAdmin.evaluate(() => ({
    add: document.querySelector("#add-record-button").getBoundingClientRect().height,
    search: document.querySelector("#admin-search-form input").getBoundingClientRect().height,
    edit: document.querySelector(".row-action").getBoundingClientRect().height,
  }));
  assert.ok(touchTargets.add >= 44 && touchTargets.search >= 44 && touchTargets.edit >= 38, JSON.stringify(touchTargets));
  await mobileAdmin.screenshot({ path: SCREENSHOT("admin-mobile-list"), fullPage: false });

  await mobileAdmin.locator("#add-record-button").click();
  await mobileAdmin.locator("#record-dialog[open]").waitFor();
  await mobileAdmin.waitForTimeout(350);
  const dialogBox = await mobileAdmin.locator("#record-dialog .dialog-paper").boundingBox();
  assert.ok(dialogBox.x >= 0 && dialogBox.x + dialogBox.width <= 390, "手机后台弹窗应完整落在视口内");
  assert.ok(dialogBox.height <= 844, "手机后台弹窗默认不应超出视口高度");
  await mobileAdmin.screenshot({ path: SCREENSHOT("admin-mobile-add-dialog"), fullPage: false });
  await mobileAdmin.locator("#record-close").click();
  await mobileAdmin.locator("#record-dialog").waitFor({ state: "hidden" });
  results.push("手机后台：卡片式记录、触控目标、弹窗适配与无横向滚动通过");
  await mobileAdminContext.close();

  assert.deepEqual(problems, [], `浏览器发现问题：\n${problems.join("\n")}`);
  console.log("界面验收通过：");
  for (const line of results) console.log(`  ✓ ${line}`);
  console.log(`  截图保存在 ${ARTIFACTS}`);
} finally {
  await browser.close().catch(() => {});
  await new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections?.();
  });
  store.close();
  rmSync(tempDirectory, { recursive: true, force: true });
}
