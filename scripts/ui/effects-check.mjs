#!/usr/bin/env node
/**
 * 按站点验收「展示等级 + 等级特效 GIF」的浏览器功能。
 * 用法：node scripts/ui/effects-check.mjs [lin-haoming|cuowen]
 * 使用临时数据库、临时管理员与合成 GIF 夹具，不触碰真实数据、线上服务器或真实特效素材。
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { createApp } from "../../src/app.mjs";
import { ensureInitialAdmin } from "../../src/bootstrap.mjs";
import { loadConfig } from "../../src/config.mjs";
import { TicketStore } from "../../src/db.mjs";
import { getSiteProfile } from "../../src/site-profiles.mjs";

const siteId = (process.argv[2] || process.env.SITE_ID || "lin-haoming").trim().toLowerCase();
const profile = getSiteProfile(siteId);
const prefix = profile.contentUiExpect.screenshotPrefix;

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const ARTIFACTS = join(ROOT, "test-artifacts");
const FIXTURES = join(ROOT, "test", "fixtures");
const GIF_ONE = join(FIXTURES, "effect-test-1.gif");
const GIF_TWO = join(FIXTURES, "effect-test-2.gif");
const TEST_PASSWORD = "ui-effects-password-123";
const TEST_USERNAME = "ui-admin";
const SCREENSHOT = (name) => join(ARTIFACTS, `${prefix}-${name}.png`);

const browserPath = [
  process.env.CUNPIAO_TEST_BROWSER,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
].find((candidate) => candidate && existsSync(candidate));
if (!browserPath) throw new Error("没有找到可用于界面验收的 Chrome / Edge。");
for (const fixture of [GIF_ONE, GIF_TWO]) {
  if (!existsSync(fixture)) throw new Error(`缺少合成 GIF 测试夹具：${fixture}`);
}

mkdirSync(ARTIFACTS, { recursive: true });
const tempDirectory = mkdtempSync(join(tmpdir(), `cunpiao-effects-ui-${siteId}-`));
const config = loadConfig({
  SITE_ID: siteId,
  PORT: "3000",
  HOST: "127.0.0.1",
  DB_PATH: join(tempDirectory, "ui.sqlite3"),
  COOKIE_SECURE: "false",
  ADMIN_USERNAME: TEST_USERNAME,
  ADMIN_PASSWORD: TEST_PASSWORD,
  SESSION_TTL_HOURS: "1",
});
const store = new TicketStore(config.dbPath, { siteId: config.siteId, recordMode: config.recordMode });
const quietLogger = { info() {}, error(...args) { console.error(...args); } };
await ensureInitialAdmin(store, config, quietLogger);
store.createRecord({ name: "特效测试甲", number: 111, level: 2 });
store.createRecord({ name: "普通测试甲", number: 222 });
store.createRecord({ name: "多结果测试甲", number: 333, level: 2 });
store.createRecord({ name: "多结果测试乙", number: 444 });

const server = createApp({ store, config, logger: quietLogger });
await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ executablePath: browserPath, headless: true });
const problems = [];
const results = [];

function observe(page, label) {
  page.on("pageerror", (error) => problems.push(`${label} 页面异常: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error" && !message.text().startsWith("Failed to load resource:")) {
      problems.push(`${label} 控制台错误: ${message.text()}`);
    }
  });
}

async function noHorizontalOverflow(page, label) {
  const sizes = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  assert.ok(sizes.scrollWidth <= sizes.clientWidth, `${label} 出现横向溢出: ${JSON.stringify(sizes)}`);
}

async function waitForImageLoaded(locator, label) {
  await locator.waitFor({ state: "visible" });
  await locator.evaluate(async (image) => {
    if (image.complete && image.naturalWidth > 0) return;
    await new Promise((resolveImage, rejectImage) => {
      image.addEventListener("load", resolveImage, { once: true });
      image.addEventListener("error", () => rejectImage(new Error(`图片加载失败：${image.src}`)), { once: true });
    });
  });
  const width = await locator.evaluate((image) => image.naturalWidth);
  assert.ok(width > 0, `${label} 应有可显示的图片`);
}

async function loginThroughUi(page) {
  await page.goto(`${origin}/admin/login`, { waitUntil: "networkidle" });
  await page.locator("#login-username").fill(TEST_USERNAME);
  await page.locator("#login-password").fill(TEST_PASSWORD);
  await page.locator("#login-submit").click();
  await page.waitForURL("**/admin");
}

async function chooseGif(page, filePath, expectDialog = true) {
  const chooserPromise = page.waitForEvent("filechooser");
  await page.locator("#effect-2-upload").click();
  const chooser = await chooserPromise;
  await chooser.setFiles(filePath);
  if (expectDialog) {
    await page.locator("#effect-upload-dialog[open]").waitFor();
    await waitForImageLoaded(page.locator("#effect-upload-preview"), "待上传 GIF 预览");
  }
}

function sha256File(filePath) {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

async function publicFetchEffect(level = 2) {
  const response = await fetch(`${origin}/api/public/level-effects/${level}`);
  return response;
}

try {
  // ---- Admin: login, empty state, invalid file, upload, replace, delete ----
  const adminContext = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
  const admin = await adminContext.newPage();
  observe(admin, "桌面等级特效管理");
  await admin.goto(`${origin}/admin/effects`, { waitUntil: "networkidle" });
  await admin.waitForURL("**/admin/login");
  await admin.locator("#login-username").fill(TEST_USERNAME);
  await admin.locator("#login-password").fill(TEST_PASSWORD);
  await admin.locator("#login-submit").click();
  await admin.waitForURL("**/admin");
  await admin.locator('a[href="/admin/effects"]').click();
  await admin.waitForURL("**/admin/effects");
  await admin.locator("#effect-2-card[aria-busy='false']").waitFor();
  await admin.evaluate(() => document.fonts.ready);

  assert.match(await admin.title(), /等级特效/u);
  assert.equal(await admin.locator(".admin-tab").count(), 3);
  assert.match(await admin.locator("#effect-level-1-heading").innerText(), /1 级.*普通/u);
  assert.match(await admin.locator("#effect-level-1-heading").innerText(), /无特效/u);
  assert.equal(await admin.locator("#effect-level-1-panel button").count(), 0);
  await admin.locator("#effect-2-empty").waitFor();
  assert.equal(await admin.locator("#effect-2-count").innerText(), "尚未上传");
  await admin.locator("#effect-2-upload").waitFor();
  assert.equal(await admin.locator("#effect-2-delete").count(), 0);
  await noHorizontalOverflow(admin, "桌面等级特效管理");
  await admin.screenshot({ path: SCREENSHOT("effects-admin-empty"), fullPage: false });

  // 非 GIF 文件在前端被拒绝，不弹预览窗口
  await admin.locator("#effect-file-2").setInputFiles(join(FIXTURES, "tiny-test.png"));
  await admin.locator(".toast", { hasText: "只支持 GIF" }).waitFor();
  assert.equal(await admin.locator("#effect-upload-dialog[open]").count(), 0);

  // 上传合成 GIF 1：预览弹窗 → 确认 → 卡片出现动图与元数据
  await chooseGif(admin, GIF_ONE);
  const previewInfo = await admin.locator("#effect-upload-file-info").innerText();
  assert.match(previewInfo, /GIF 动图/u);
  assert.match(previewInfo, /64 × 36 像素/u);
  await admin.locator("#effect-upload-confirm").click();
  await admin.locator("#effect-upload-dialog").waitFor({ state: "hidden" });
  await admin.locator("#effect-2-current").waitFor();
  await waitForImageLoaded(admin.locator("#effect-2-preview"), "2 级特效卡片预览");
  assert.equal(await admin.locator("#effect-2-count").innerText(), "已上传");
  assert.match(await admin.locator("#effect-2-size").innerText(), /GIF 动图/u);
  await admin.locator(".toast", { hasText: "2 级特效已更新" }).waitFor();
  const firstVersionSrc = await admin.locator("#effect-2-preview").getAttribute("src");
  assert.match(firstVersionSrc, /\/api\/public\/level-effects\/2\?v=/u);

  let publicResponse = await publicFetchEffect(2);
  assert.equal(publicResponse.status, 200);
  const firstPublicBytes = Buffer.from(await publicResponse.arrayBuffer());
  assert.equal(sha256(firstPublicBytes), sha256File(GIF_ONE));

  // 手机宽度下等级特效页可正常使用、无横向溢出，按钮触控高度足够
  const mobileAdmin = await adminContext.newPage();
  observe(mobileAdmin, "手机等级特效管理");
  await mobileAdmin.setViewportSize({ width: 390, height: 844 });
  await mobileAdmin.goto(`${origin}/admin/effects`, { waitUntil: "networkidle" });
  await mobileAdmin.locator("#effect-2-current").waitFor();
  await mobileAdmin.evaluate(() => document.fonts.ready);
  await noHorizontalOverflow(mobileAdmin, "手机等级特效管理");
  const mobileAdminMetrics = await mobileAdmin.evaluate(() => ({
    tabs: document.querySelectorAll(".admin-tab").length,
    tabHeight: document.querySelector(".admin-tab").getBoundingClientRect().height,
    uploadHeight: document.querySelector("#effect-2-upload").getBoundingClientRect().height,
    deleteHeight: document.querySelector("#effect-2-delete").getBoundingClientRect().height,
  }));
  assert.equal(mobileAdminMetrics.tabs, 3);
  assert.ok(mobileAdminMetrics.tabHeight >= 42, `手机标签高度不足: ${JSON.stringify(mobileAdminMetrics)}`);
  assert.ok(mobileAdminMetrics.uploadHeight >= 42, `手机上传按钮高度不足: ${JSON.stringify(mobileAdminMetrics)}`);
  assert.ok(mobileAdminMetrics.deleteHeight >= 42, `手机删除按钮高度不足: ${JSON.stringify(mobileAdminMetrics)}`);
  await mobileAdmin.screenshot({ path: SCREENSHOT("effects-admin-mobile"), fullPage: true });
  await mobileAdmin.close();

  // ---- Public: 2 级命中时顶层浮层只播一遍；1 级、多结果不展示；切换查询会清除 ----
  const publicContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 1,
    hasTouch: true,
  });
  const publicPage = await publicContext.newPage();
  observe(publicPage, "手机查询端特效");
  await publicPage.goto(`${origin}/`, { waitUntil: "networkidle" });
  await publicPage.locator("#name-input").fill("特效测试甲");
  const effectTriggeredAt = Date.now();
  await publicPage.locator("#search-button").tap();
  await publicPage.locator(".ticket--result").waitFor();
  await publicPage.waitForFunction(() => {
    const stage = document.querySelector("#level-effect-stage");
    const image = document.querySelector("#level-effect-image");
    return stage && image && !stage.hidden && stage.classList.contains("is-active") && image.complete && image.naturalWidth > 0;
  });
  const activeStage = await publicPage.locator("#level-effect-stage").evaluate((stage) => {
    const style = getComputedStyle(stage);
    const rect = stage.getBoundingClientRect();
    return {
      position: style.position,
      pointerEvents: style.pointerEvents,
      zIndex: style.zIndex,
      shellZIndex: getComputedStyle(document.querySelector(".fan-shell")).zIndex,
      ariaHidden: stage.getAttribute("aria-hidden"),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    };
  });
  assert.equal(activeStage.position, "fixed");
  assert.equal(activeStage.pointerEvents, "none");
  assert.equal(activeStage.zIndex, "100");
  assert.ok(Number(activeStage.zIndex) > Number(activeStage.shellZIndex), "特效浮层应位于页面内容之上");
  assert.equal(activeStage.ariaHidden, "true");
  assert.equal(activeStage.width, 390);
  assert.equal(activeStage.height, 844);
  const effectImage = publicPage.locator("#level-effect-image");
  assert.equal(await effectImage.evaluate((image) => image.naturalWidth), 64);
  assert.equal(await effectImage.evaluate((image) => image.naturalHeight), 36);
  assert.equal(await effectImage.evaluate((image) => getComputedStyle(image).objectFit), "contain");
  await publicPage.screenshot({ path: SCREENSHOT("effects-public-level2"), fullPage: false });

  // 两帧各 1 秒（无限循环 GIF）→ 应只播放约 2 秒后自动消失，不再常驻/循环
  await publicPage.waitForFunction(() => document.querySelector("#level-effect-stage")?.hidden === true, null, {
    timeout: 8000,
  });
  const elapsedMs = Date.now() - effectTriggeredAt;
  assert.ok(elapsedMs >= 1200 && elapsedMs <= 6000, `单次特效自动消失时长异常: ${elapsedMs}ms`);
  assert.equal(await publicPage.locator("#level-effect-image").getAttribute("src"), null);
  await publicPage.waitForTimeout(500);
  assert.equal(await publicPage.locator("#level-effect-stage").isHidden(), true, "特效播完后不应继续循环或残留");

  await publicPage.locator("#name-input").fill("普通测试甲");
  await publicPage.locator("#search-button").tap();
  await publicPage.locator(".ticket--result").waitFor();
  await publicPage.waitForTimeout(300);
  assert.equal(await publicPage.locator("#level-effect-stage").isHidden(), true);
  assert.equal(await publicPage.locator("#level-effect-image").getAttribute("src"), null);

  await publicPage.locator("#name-input").fill("多结果");
  await publicPage.locator("#search-button").tap();
  await publicPage.locator(".result-ledger").waitFor();
  assert.equal(await publicPage.locator(".ledger-row").count(), 2);
  await publicPage.waitForTimeout(300);
  assert.equal(await publicPage.locator("#level-effect-stage").isHidden(), true);
  assert.equal(await publicPage.locator(".ticket--result").count(), 0);

  // 从多结果列表点中 1 级用户：进入单人大票签，但不播放特效
  await publicPage.locator('.ledger-row[data-search-name="多结果测试乙"]').click();
  await publicPage.locator(".ticket--result").waitFor();
  assert.equal(await publicPage.locator(".ticket-name").textContent(), "多结果测试乙");
  await publicPage.waitForTimeout(300);
  assert.equal(await publicPage.locator("#level-effect-stage").isHidden(), true);

  // 从多结果列表点中 2 级用户：同样进入单人大票签，并触发一次顶层 GIF
  await publicPage.locator("#name-input").fill("多结果");
  await publicPage.locator("#search-button").tap();
  await publicPage.locator(".result-ledger").waitFor();
  await publicPage.locator('.ledger-row[data-search-name="多结果测试甲"]').click();
  await publicPage.locator(".ticket--result").waitFor();
  assert.equal(await publicPage.locator(".ticket-name").textContent(), "多结果测试甲");
  assert.equal(await publicPage.locator(".result-ledger").count(), 0);
  assert.equal(new URL(publicPage.url()).searchParams.get("q"), "多结果测试甲");
  await publicPage.waitForFunction(() => {
    const stage = document.querySelector("#level-effect-stage");
    const image = document.querySelector("#level-effect-image");
    return stage && !stage.hidden && stage.classList.contains("is-active") && image && image.naturalWidth > 0;
  });
  await publicPage.waitForFunction(() => document.querySelector("#level-effect-stage")?.hidden === true, null, {
    timeout: 8000,
  });
  assert.equal(await publicPage.getByRole("button", { name: /返回/ }).count(), 0, "不保留返回列表按钮");

  // 再次搜索命中：作为一次新的结果展示，再播放一遍
  await publicPage.locator("#name-input").fill("特效测试甲");
  await publicPage.locator("#search-button").tap();
  await publicPage.waitForFunction(() => {
    const stage = document.querySelector("#level-effect-stage");
    return stage && !stage.hidden && stage.classList.contains("is-active");
  });
  // 播放中切换查询：立即清除，不等播完
  await publicPage.locator("#name-input").fill("普通测试甲");
  await publicPage.locator("#search-button").tap();
  await publicPage.locator(".ticket--result").waitFor();
  await publicPage.waitForFunction(() => document.querySelector("#level-effect-stage")?.hidden === true);
  assert.equal(await publicPage.locator("#level-effect-image").getAttribute("src"), null);
  results.push("查询端：2 级命中在最上层播放一遍后自动消失、列表点中 2 级同样触发/1 级不触发、切换查询立即清除");

  // 减少动态效果偏好：不播放 GIF
  const reducedContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    reducedMotion: "reduce",
    deviceScaleFactor: 1,
    hasTouch: true,
  });
  const reducedPage = await reducedContext.newPage();
  observe(reducedPage, "减少动态效果查询端");
  await reducedPage.goto(`${origin}/?q=${encodeURIComponent("特效测试甲")}`, { waitUntil: "networkidle" });
  await reducedPage.locator(".ticket--result").waitFor();
  await reducedPage.waitForTimeout(200);
  assert.equal(await reducedPage.locator("#level-effect-stage").isHidden(), true);
  assert.equal(await reducedPage.locator("#level-effect-image").getAttribute("src"), null);
  await reducedContext.close();

  // ---- Replace: 新版本 src 更新、公开字节更新、公开页仍能显示 ----
  await chooseGif(admin, GIF_TWO);
  await admin.locator("#effect-upload-confirm").click();
  await admin.locator("#effect-upload-dialog").waitFor({ state: "hidden" });
  await admin.locator("#effect-2-current").waitFor();
  await waitForImageLoaded(admin.locator("#effect-2-preview"), "替换后的 2 级特效预览");
  const secondVersionSrc = await admin.locator("#effect-2-preview").getAttribute("src");
  assert.notEqual(secondVersionSrc, firstVersionSrc);
  publicResponse = await publicFetchEffect(2);
  assert.equal(publicResponse.status, 200);
  const secondPublicBytes = Buffer.from(await publicResponse.arrayBuffer());
  assert.equal(sha256(secondPublicBytes), sha256File(GIF_TWO));
  assert.notEqual(sha256(secondPublicBytes), sha256(firstPublicBytes));

  const publicAgain = await publicContext.newPage();
  observe(publicAgain, "手机查询端替换后的特效");
  await publicAgain.goto(`${origin}/?q=${encodeURIComponent("特效测试甲")}`, { waitUntil: "networkidle" });
  await publicAgain.locator(".ticket--result").waitFor();
  await publicAgain.waitForFunction(() => {
    const stage = document.querySelector("#level-effect-stage");
    return stage && !stage.hidden && stage.classList.contains("is-active");
  });
  results.push("后台：2 级 GIF 上传、预览、替换（版本更新）正常；1 级卡片无上传入口");

  // ---- Delete: 取消不影响，确认后公开 404、查询页不再播放 ----
  await admin.locator("#effect-2-delete").click();
  await admin.locator("#effect-delete-dialog[open]").waitFor();
  await admin.locator("#effect-delete-cancel").click();
  await admin.locator("#effect-delete-dialog").waitFor({ state: "hidden" });
  await admin.locator("#effect-2-current").waitFor();
  assert.equal(await admin.locator("#effect-2-count").innerText(), "已上传");

  await admin.locator("#effect-2-delete").click();
  await admin.locator("#effect-delete-dialog[open]").waitFor();
  await admin.locator("#effect-delete-confirm").click();
  await admin.locator("#effect-delete-dialog").waitFor({ state: "hidden" });
  await admin.locator("#effect-2-empty").waitFor();
  assert.equal(await admin.locator("#effect-2-count").innerText(), "尚未上传");
  assert.equal(await admin.locator("#effect-2-preview").count(), 0);
  await admin.screenshot({ path: SCREENSHOT("effects-admin-deleted"), fullPage: false });

  publicResponse = await publicFetchEffect(2);
  assert.equal(publicResponse.status, 404);
  assert.equal((await publicResponse.json()).error.code, "LEVEL_EFFECT_NOT_FOUND");

  await publicAgain.reload({ waitUntil: "networkidle" });
  await publicAgain.locator(".ticket--result").waitFor();
  await publicAgain.waitForFunction(() => document.querySelector("#level-effect-stage")?.hidden === true);
  assert.equal(await publicAgain.locator("#level-effect-image").getAttribute("src"), null);
  await publicAgain.close();
  await publicContext.close();
  results.push("后台：删除确认/取消、删除后公开 404 与查询端不再播放正常");

  // 后台记录列表也有 2 级徽标（非空值验证），并确认不会因多出面板产生控制台问题
  await admin.goto(`${origin}/admin`, { waitUntil: "networkidle" });
  await admin.locator("#records-summary").filter({ hasText: "共" }).waitFor();
  await admin.locator("#records-search").fill("特效测试甲");
  await admin.waitForFunction(() => document.querySelectorAll("#records-body tr[data-record-id]").length === 1);
  assert.equal(await admin.locator(".level-badge").innerText(), "2 级");
  results.push("后台记录列表：2 级徽标正常显示");
  await adminContext.close();

  assert.deepEqual(problems, [], `浏览器发现问题：\n${problems.join("\n")}`);
  console.log(`「${profile.siteName}」等级特效界面验收通过：`);
  for (const line of results) console.log(`  ✓ ${line}`);
  console.log(`  截图保存在 ${ARTIFACTS}`);
} catch (error) {
  if (problems.length > 0) console.error(`浏览器记录的问题：\n${problems.join("\n")}`);
  throw error;
} finally {
  await browser.close().catch(() => {});
  await new Promise((resolveClose) => {
    server.close(resolveClose);
    server.closeAllConnections?.();
  });
  store.close();
  rmSync(tempDirectory, { recursive: true, force: true });
}
