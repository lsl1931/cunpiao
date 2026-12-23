#!/usr/bin/env node
/**
 * 按站点验收「价目表与收款码」的浏览器功能。
 * 用法：node scripts/ui/content-check.mjs [lin-haoming|cuowen]（默认主站 lin-haoming）。
 * 使用临时数据库、临时管理员和合成二维码测试图，绝不触碰 storage/ 或真实收款码。
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
const expect = profile.contentUiExpect;

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const ARTIFACTS = join(ROOT, "test-artifacts");
const FIXTURES = join(ROOT, "test", "fixtures");
const SCREENSHOT = (name) => join(ARTIFACTS, `${expect.screenshotPrefix}-${name.replace(/^lm-/u, "")}.png`);
const TEST_PASSWORD = "ui-content-password-123";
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

const tempDirectory = mkdtempSync(join(tmpdir(), "cunpiao-content-ui-"));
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
store.createRecord({ name: "星云", number: 1234 });
store.createRecord({ name: "月白", number: 250 });
store.createRecord({ name: "小满", number: 600 });

const server = createApp({ store, config, logger: quietLogger });
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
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

function watchProblems(page, label) {
  observe(page, label);
}

async function noHorizontalOverflow(page, label) {
  const sizes = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  assert.ok(
    sizes.scrollWidth <= sizes.clientWidth,
    `${label} 出现了横向溢出: ${JSON.stringify(sizes)}`,
  );
}

async function noElementOverflow(locator, label) {
  const sizes = await locator.evaluate((element) => ({
    scrollWidth: element.scrollWidth,
    clientWidth: element.clientWidth,
  }));
  assert.ok(
    sizes.scrollWidth <= sizes.clientWidth + 1,
    `${label} 内部出现横向溢出: ${JSON.stringify(sizes)}`,
  );
}

async function waitForImageLoaded(locator, label) {
  await locator.waitFor({ state: "visible" });
  await locator.evaluate(async (image) => {
    if (image.complete && image.naturalWidth > 0) return;
    await new Promise((resolve, reject) => {
      image.addEventListener("load", resolve, { once: true });
      image.addEventListener("error", () => reject(new Error(`图片加载失败：${image.src}`)), {
        once: true,
      });
    });
  });
  const width = await locator.evaluate((image) => image.naturalWidth);
  assert.ok(width > 0, `${label} 应有可显示的图片`);
}

function rowByName(page, name) {
  return page.locator(".price-admin-row").filter({ hasText: name });
}

async function waitForPriceOrder(page, names) {
  await page.waitForFunction(
    (expected) =>
      [...document.querySelectorAll(".price-admin-name")]
        .map((node) => node.textContent)
        .join("|") === expected.join("|"),
    names,
  );
}

async function addPrice(page, name, price, note = "") {
  await page.locator("#add-price-button").click();
  await page.locator("#price-dialog[open]").waitFor();
  await page.locator("#price-name").fill(name);
  await page.locator("#price-amount").fill(price);
  await page.locator("#price-note").fill(note);
  await page.locator("#price-save").click();
  await page.locator("#price-dialog").waitFor({ state: "hidden" });
  await rowByName(page, name).waitFor();
}

async function chooseQrFile(page, provider, filePath) {
  const chooserPromise = page.waitForEvent("filechooser");
  await page.locator(`#qr-upload-${provider}`).click();
  const chooser = await chooserPromise;
  await chooser.setFiles(filePath);
}

async function waitForToast(page, text, { error = false } = {}) {
  await page
    .locator(`.toast${error ? ".toast--error" : ""}`)
    .filter({ hasText: text })
    .first()
    .waitFor();
}

async function waitForToastsToClear(page) {
  await page.waitForFunction(() => document.querySelectorAll(".toast").length === 0, undefined, {
    timeout: 9000,
  });
}

try {
  mkdirSync(ARTIFACTS, { recursive: true });
  const notImagePath = join(tempDirectory, "not-image.txt");
  const fakePngPath = join(tempDirectory, "fake-image.png");
  const hugePngPath = join(tempDirectory, "too-large.png");
  writeFileSync(notImagePath, "这不是一张图片", "utf8");
  writeFileSync(fakePngPath, "看起来像 PNG 文件但内容不是图片", "utf8");
  writeFileSync(hugePngPath, Buffer.alloc(3 * 1024 * 1024 + 1, 0));

  // ---- Public desktop: empty state before the admin adds anything ----
  const desktopContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
  });
  const desktop = await desktopContext.newPage();
  watchProblems(desktop, "桌面查询页");
  await desktop.goto(`${origin}/`, { waitUntil: "networkidle" });
  await desktop.evaluate(() => document.fonts.ready);
  await desktop.waitForTimeout(750);
  await noHorizontalOverflow(desktop, "桌面查询页");
  const headerButtons = await desktop.locator(".fan-service-nav .service-button").evaluateAll((buttons) =>
    buttons.map((button) => {
      const rect = button.getBoundingClientRect();
      return { text: button.textContent.trim(), width: rect.width, height: rect.height };
    }),
  );
  assert.deepEqual(headerButtons.map((button) => button.text), ["价目表", "收款码"]);
  assert.ok(headerButtons.every((button) => button.height >= 42));
  assert.match(await desktop.title(), new RegExp(expect.titlePattern, "u"));
  assert.doesNotMatch(await desktop.locator("body").innerText(), new RegExp(expect.forbiddenBrandPattern, "u"));
  await desktop.screenshot({ path: SCREENSHOT("lm-public-desktop-idle"), fullPage: true });

  await desktop.locator('[data-open-service="price"]').click();
  await desktop.locator("#price-dialog[open]").waitFor();
  await desktop.locator("#price-dialog-body h3", { hasText: "价目表正在整理中" }).waitFor();
  assert.equal(await desktop.locator("#price-dialog-title").textContent(), expect.priceDialogTitle);
  await noElementOverflow(desktop.locator("#price-dialog"), "桌面空价目弹窗");
  await desktop.waitForTimeout(320);
  await desktop.screenshot({ path: SCREENSHOT("lm-public-desktop-price-empty"), fullPage: false });
  await desktop.keyboard.press("Escape");
  await desktop.locator("#price-dialog").waitFor({ state: "hidden" });
  assert.equal(
    await desktop.evaluate(() => document.activeElement?.dataset.openService),
    "price",
    "关闭价目表后焦点应回到价目表按钮",
  );

  await desktop.locator('[data-open-service="payment"]').click();
  await desktop.locator("#payment-dialog[open]").waitFor();
  await desktop.locator("#payment-dialog-body .payment-tabs").waitFor();
  assert.equal(await desktop.locator("#payment-tab-wechat").getAttribute("aria-selected"), "true");
  assert.match(
    await desktop.locator("#payment-panel-wechat .payment-empty").innerText(),
    /微信支付收款码尚未上传/u,
  );
  await desktop.locator("#payment-tab-alipay").click();
  assert.equal(await desktop.locator("#payment-tab-alipay").getAttribute("aria-selected"), "true");
  assert.match(
    await desktop.locator("#payment-panel-alipay .payment-empty").innerText(),
    /支付宝收款码尚未上传/u,
  );
  await desktop.waitForTimeout(320);
  await desktop.screenshot({ path: SCREENSHOT("lm-public-desktop-payment-empty"), fullPage: false });
  await desktop.mouse.click(8, 8);
  await desktop.locator("#payment-dialog").waitFor({ state: "hidden" });
  assert.equal(await desktop.evaluate(() => document.activeElement?.dataset.openService), "payment");
  results.push("空内容：查询页两个按钮与两个弹窗正常，空状态明确，Esc 关闭并归还焦点");

  // ---- Admin content page: desktop ------------------------------------
  const adminContext = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    deviceScaleFactor: 1,
  });
  const admin = await adminContext.newPage();
  watchProblems(admin, "桌面内容管理");
  await admin.goto(`${origin}/admin/content`, { waitUntil: "networkidle" });
  await admin.waitForURL("**/admin/login");
  await admin.locator("#login-username").fill(TEST_USERNAME);
  await admin.locator("#login-password").fill(TEST_PASSWORD);
  await admin.locator("#login-submit").click();
  await admin.waitForURL("**/admin");
  await admin.locator('a[href="/admin/content"]').click();
  await admin.waitForURL("**/admin/content");
  await admin.evaluate(() => document.fonts.ready);
  await admin.waitForFunction(
    () => document.querySelector("#price-list-region")?.getAttribute("aria-busy") === "false",
  );
  await noHorizontalOverflow(admin, "桌面内容管理");
  assert.match(await admin.title(), /价目与收款/u);
  assert.match(await admin.locator("body").innerText(), new RegExp(expect.adminBrandPattern, "u"));
  assert.doesNotMatch(await admin.locator("body").innerText(), new RegExp(expect.forbiddenBrandPattern, "u"));
  assert.match(await admin.locator(".content-state").innerText(), /价目表还是空的/u);
  assert.equal(await admin.locator("#price-count").textContent(), "共 0 项");
  for (const provider of ["wechat", "alipay"]) {
    assert.equal(await admin.locator(`#qr-meta-${provider}`).textContent(), "尚未上传");
    assert.equal(await admin.locator(`#qr-upload-${provider}`).isEnabled(), true);
    assert.equal(await admin.locator(`#qr-delete-${provider}`).isVisible(), false);
  }
  await admin.screenshot({ path: SCREENSHOT("lm-admin-content-empty"), fullPage: true });

  // Empty form catches errors before sending a request.
  await admin.locator("#add-price-button").click();
  await admin.locator("#price-dialog[open]").waitFor();
  assert.equal(await admin.locator("#price-dialog-title").textContent(), "新增价目项目");
  assert.equal(await admin.evaluate(() => document.activeElement?.id), "price-name");
  await admin.locator("#price-save").click();
  await admin.locator("#price-name-error").waitFor();
  assert.equal(await admin.locator("#price-name-error").textContent(), "请输入项目名称。");
  assert.equal(await admin.locator("#price-amount-error").textContent(), "请输入价格。");
  assert.equal(await admin.evaluate(() => document.activeElement?.id), "price-name");
  await admin.locator("#price-name").fill("只有名字");
  await admin.locator("#price-save").click();
  assert.equal(await admin.locator("#price-amount-error").textContent(), "请输入价格。");
  assert.equal(await admin.evaluate(() => document.activeElement?.id), "price-amount");
  await admin.locator("#price-cancel").click();
  await admin.locator("#price-dialog").waitFor({ state: "hidden" });
  assert.equal(await admin.evaluate(() => document.activeElement?.id), "add-price-button");

  await addPrice(admin, "单张星票", "¥10 / 张", "含电子票根，可备注名字");
  await waitForToast(admin, "价目项目已添加");
  await addPrice(admin, "整册星票", "¥88 / 5张");
  await waitForToastsToClear(admin);
  await addPrice(admin, "私人定制星票册", "面议（根据数量与工艺）", "先发名字和想法，再一起确认细节，制作周期约三天。");
  await waitForToastsToClear(admin);
  assert.equal(await admin.locator("#price-count").textContent(), "共 3 项");
  await waitForPriceOrder(admin, ["单张星票", "整册星票", "私人定制星票册"]);

  // Edit both text fields and note; verify refreshed row.
  await rowByName(admin, "整册星票").locator('[data-price-action="edit"]').click();
  await admin.locator("#price-dialog[open]").waitFor();
  assert.equal(await admin.locator("#price-dialog-title").textContent(), "编辑价目项目");
  assert.equal(await admin.locator("#price-name").inputValue(), "整册星票");
  assert.equal(await admin.locator("#price-amount").inputValue(), "¥88 / 5张");
  await admin.locator("#price-amount").fill("¥90 / 5张");
  await admin.locator("#price-note").fill("售完即止");
  await admin.locator("#price-save").click();
  await admin.locator("#price-dialog").waitFor({ state: "hidden" });
  await waitForToast(admin, "价目项目已更新");
  assert.match(await rowByName(admin, "整册星票").innerText(), /¥90 \/ 5张/u);
  assert.match(await rowByName(admin, "整册星票").innerText(), /售完即止/u);
  assert.equal(await admin.evaluate(() => document.activeElement?.dataset.priceAction), "edit");

  // Reorder: second moves up, then first moves back up. Boundaries disabled.
  const firstRow = admin.locator(".price-admin-row").first();
  const lastRow = admin.locator(".price-admin-row").last();
  assert.equal(await firstRow.locator('[data-price-action="up"]').isDisabled(), true);
  assert.equal(await lastRow.locator('[data-price-action="down"]').isDisabled(), true);
  await waitForToastsToClear(admin);
  await rowByName(admin, "整册星票").locator('[data-price-action="up"]').click();
  await waitForPriceOrder(admin, ["整册星票", "单张星票", "私人定制星票册"]);
  await waitForToast(admin, "价目顺序已调整");
  await rowByName(admin, "单张星票").locator('[data-price-action="up"]').click();
  await waitForPriceOrder(admin, ["单张星票", "整册星票", "私人定制星票册"]);
  await waitForToastsToClear(admin);

  // Add a temporary row, cancel delete once, then confirm.
  await addPrice(admin, "临时测试项目", "¥1", "稍后会删除");
  await waitForToastsToClear(admin);
  await rowByName(admin, "临时测试项目").locator('[data-price-action="delete"]').click();
  await admin.locator("#remove-dialog[open]").waitFor();
  assert.match(await admin.locator("#remove-dialog-copy").innerText(), /临时测试项目/u);
  await admin.locator("#remove-cancel").click();
  await admin.locator("#remove-dialog").waitFor({ state: "hidden" });
  assert.equal(await admin.locator(".price-admin-row").count(), 4);
  await rowByName(admin, "临时测试项目").locator('[data-price-action="delete"]').click();
  await admin.locator("#remove-confirm").click();
  await admin.locator("#remove-dialog").waitFor({ state: "hidden" });
  await waitForToast(admin, "价目项目已删除");
  await waitForPriceOrder(admin, ["单张星票", "整册星票", "私人定制星票册"]);
  results.push("后台价目：空表单校验、新增、编辑、上下排序、删除确认/取消、计数与焦点通过");

  // ---- Admin desktop: QR validation and uploads ------------------------
  await chooseQrFile(admin, "wechat", notImagePath);
  await waitForToast(admin, "只支持 PNG、JPEG 或 WebP 图片", { error: true });
  assert.equal(await admin.locator("#qr-upload-dialog").isVisible(), false);
  await waitForToastsToClear(admin);
  await chooseQrFile(admin, "wechat", fakePngPath);
  await waitForToast(admin, "无法正常显示为图片", { error: true });
  assert.equal(await admin.locator("#qr-upload-dialog").isVisible(), false);
  await waitForToastsToClear(admin);
  await chooseQrFile(admin, "wechat", hugePngPath);
  await waitForToast(admin, "收款码图片不能超过 3MB", { error: true });
  assert.equal(await admin.locator("#qr-upload-dialog").isVisible(), false);
  await waitForToastsToClear(admin);

  // Tiny but valid image shows a quality warning and can be cancelled.
  await chooseQrFile(admin, "wechat", join(FIXTURES, "tiny-test.png"));
  await admin.locator("#qr-upload-dialog[open]").waitFor();
  await waitForImageLoaded(admin.locator("#qr-upload-preview-image"), "低分辨率预览");
  await admin.locator("#qr-upload-warning").waitFor({ state: "visible" });
  assert.match(await admin.locator("#qr-upload-file-info").innerText(), /PNG · .* · 120 × 120 像素/u);
  await admin.locator("#qr-upload-cancel").click();
  await admin.locator("#qr-upload-dialog").waitFor({ state: "hidden" });
  assert.equal(await admin.locator("#qr-meta-wechat").textContent(), "尚未上传");
  assert.equal(await admin.evaluate(() => document.activeElement?.id), "qr-upload-wechat");

  // WeChat PNG upload.
  await chooseQrFile(admin, "wechat", join(FIXTURES, "wechat-test.png"));
  await admin.locator("#qr-upload-dialog[open]").waitFor();
  await waitForImageLoaded(admin.locator("#qr-upload-preview-image"), "微信收款码预览");
  assert.equal(await admin.locator("#qr-upload-warning").isVisible(), false);
  assert.match(await admin.locator("#qr-upload-file-info").innerText(), /PNG · .* · 444 × 444 像素/u);
  assert.equal(await admin.locator("#qr-upload-dialog-title").textContent(), "使用这张微信支付收款码？");
  await admin.locator("#qr-upload-confirm").click();
  await admin.locator("#qr-upload-dialog").waitFor({ state: "hidden" });
  await admin.waitForFunction(() => document.querySelector("#qr-meta-wechat")?.textContent.includes("已上传"));
  await waitForImageLoaded(admin.locator("#qr-preview-wechat img"), "后台微信码预览");
  assert.equal(await admin.locator("#qr-delete-wechat").isVisible(), true);
  assert.match(await admin.locator("#qr-upload-wechat").innerText(), /更换收款码/u);
  await waitForToast(admin, "微信支付收款码已更新");
  await waitForToastsToClear(admin);

  // Alipay JPEG upload.
  await chooseQrFile(admin, "alipay", join(FIXTURES, "alipay-test.jpg"));
  await admin.locator("#qr-upload-dialog[open]").waitFor();
  await waitForImageLoaded(admin.locator("#qr-upload-preview-image"), "支付宝收款码预览");
  assert.match(await admin.locator("#qr-upload-file-info").innerText(), /JPEG · .* · 444 × 444 像素/u);
  await admin.locator("#qr-upload-confirm").click();
  await admin.locator("#qr-upload-dialog").waitFor({ state: "hidden" });
  await admin.waitForFunction(() => document.querySelector("#qr-meta-alipay")?.textContent.includes("已上传"));
  await waitForImageLoaded(admin.locator("#qr-preview-alipay img"), "后台支付宝码预览");
  await waitForToastsToClear(admin);

  // Replace WeChat image; version query in preview URL must change.
  const previousWechatSrc = await admin.locator("#qr-preview-wechat img").getAttribute("src");
  await chooseQrFile(admin, "wechat", join(FIXTURES, "wechat-replacement-test.png"));
  await admin.locator("#qr-upload-dialog[open]").waitFor();
  await admin.locator("#qr-upload-confirm").click();
  await admin.locator("#qr-upload-dialog").waitFor({ state: "hidden" });
  await admin.waitForFunction(
    (oldSrc) => {
      const image = document.querySelector("#qr-preview-wechat img");
      return image && image.getAttribute("src") !== oldSrc && image.complete && image.naturalWidth > 0;
    },
    previousWechatSrc,
  );
  const replacedWechatSrc = await admin.locator("#qr-preview-wechat img").getAttribute("src");
  assert.match(replacedWechatSrc, /\/api\/public\/payment-codes\/wechat\?v=/u);
  await waitForToastsToClear(admin);

  // Screenshot filled desktop content page.
  await noHorizontalOverflow(admin, "已填入内容的桌面管理");
  await noElementOverflow(admin.locator(".content-layout"), "桌面内容双栏");
  await admin.screenshot({ path: SCREENSHOT("lm-admin-content-desktop"), fullPage: true });

  // Delete WeChat: cancel keeps it; confirm removes it; public defaults to Alipay.
  await admin.locator("#qr-delete-wechat").click();
  await admin.locator("#remove-dialog[open]").waitFor();
  assert.match(await admin.locator("#remove-dialog-title").innerText(), /删除微信支付收款码/u);
  await admin.locator("#remove-cancel").click();
  await admin.locator("#remove-dialog").waitFor({ state: "hidden" });
  assert.match(await admin.locator("#qr-meta-wechat").innerText(), /已上传/u);
  await admin.locator("#qr-delete-wechat").click();
  await admin.locator("#remove-confirm").click();
  await admin.locator("#remove-dialog").waitFor({ state: "hidden" });
  assert.equal(await admin.locator("#qr-meta-wechat").textContent(), "尚未上传");
  assert.match(await admin.locator("#qr-upload-wechat").innerText(), /上传收款码/u);
  assert.equal(await admin.locator("#qr-delete-wechat").isVisible(), false);
  await waitForToast(admin, "微信支付收款码已删除");
  results.push("后台收款码：假文件/超限拒绝、小图提醒、PNG/JPEG 上传、替换版本刷新与删除通过");

  // Public desktop: only Alipay present => default to it, WeChat shows empty.
  await desktop.goto(`${origin}/`, { waitUntil: "networkidle" });
  await desktop.evaluate(() => document.fonts.ready);
  await desktop.locator('[data-open-service="payment"]').click();
  await desktop.locator("#payment-dialog[open]").waitFor();
  await desktop.locator("#payment-dialog-body .payment-tabs").waitFor();
  assert.equal(await desktop.locator("#payment-tab-alipay").getAttribute("aria-selected"), "true");
  await waitForImageLoaded(desktop.locator("#payment-panel-alipay img"), "仅支付宝时的收款码");
  await desktop.waitForTimeout(320);
  await desktop.screenshot({ path: SCREENSHOT("lm-public-desktop-payment-alipay-only"), fullPage: false });
  await desktop.locator("#payment-tab-wechat").click();
  assert.match(
    await desktop.locator("#payment-panel-wechat .payment-empty").innerText(),
    /微信支付收款码尚未上传/u,
  );
  await desktop.keyboard.press("Escape");
  await desktop.locator("#payment-dialog").waitFor({ state: "hidden" });

  // Re-upload WeChat, then use fresh public page for complete final content.
  await addQrAgain(admin, "wechat", join(FIXTURES, "wechat-test.png"));
  results.push("公开收款码：仅支付宝已配置时默认选中支付宝，缺失渠道有清楚提示");

  async function addQrAgain(page, provider, filePath) {
    await chooseQrFile(page, provider, filePath);
    await page.locator("#qr-upload-dialog[open]").waitFor();
    await page.locator("#qr-upload-confirm").click();
    await page.locator("#qr-upload-dialog").waitFor({ state: "hidden" });
    await page.waitForFunction(
      (name) => document.querySelector(`#qr-meta-${name}`)?.textContent.includes("已上传"),
      provider,
    );
    await waitForToastsToClear(page);
  }

  // ---- Public desktop: populated price & payment dialogs ---------------
  await desktop.goto(`${origin}/`, { waitUntil: "networkidle" });
  await desktop.evaluate(() => document.fonts.ready);
  await desktop.waitForTimeout(600);
  await desktop.locator('[data-open-service="price"]').click();
  await desktop.locator("#price-dialog[open]").waitFor();
  await desktop.waitForFunction(() => document.querySelectorAll("#price-dialog-body .price-row").length === 3);
  assert.deepEqual(
    await desktop.locator("#price-dialog-body .price-row").evaluateAll((rows) =>
      rows.map((row) => ({
        name: row.querySelector(".price-name")?.textContent,
        price: row.querySelector(".price-value")?.textContent,
        note: row.querySelector(".price-note")?.textContent || "",
      })),
    ),
    [
      { name: "单张星票", price: "¥10 / 张", note: "含电子票根，可备注名字" },
      { name: "整册星票", price: "¥90 / 5张", note: "售完即止" },
      { name: "私人定制星票册", price: "面议（根据数量与工艺）", note: "先发名字和想法，再一起确认细节，制作周期约三天。" },
    ],
  );
  const desktopPriceDialog = desktop.locator("#price-dialog");
  const priceBox = await desktopPriceDialog.boundingBox();
  assert.ok(priceBox.x >= 0 && priceBox.x + priceBox.width <= 1440);
  assert.ok(priceBox.y >= 0 && priceBox.y + priceBox.height <= 900);
  await noElementOverflow(desktopPriceDialog, "桌面价目弹窗");
  await desktop.waitForTimeout(320);
  await desktop.screenshot({ path: SCREENSHOT("lm-public-desktop-price"), fullPage: false });
  await desktop.keyboard.press("Escape");
  await desktop.locator("#price-dialog").waitFor({ state: "hidden" });

  await desktop.locator('[data-open-service="payment"]').click();
  await desktop.locator("#payment-dialog[open]").waitFor();
  await waitForImageLoaded(desktop.locator("#payment-panel-wechat img"), "公开微信收款码");
  assert.equal(await desktop.locator("#payment-tab-wechat").getAttribute("aria-selected"), "true");
  assert.equal(await desktop.locator("#payment-tab-alipay").getAttribute("aria-selected"), "false");
  assert.match(
    await desktop.locator("#payment-panel-wechat .payment-code-frame img").getAttribute("src"),
    /^\/api\/public\/payment-codes\/wechat\?v=/u,
  );
  await desktop.waitForTimeout(320);
  await desktop.screenshot({ path: SCREENSHOT("lm-public-desktop-payment"), fullPage: false });
  await desktop.locator("#payment-tab-alipay").click();
  await waitForImageLoaded(desktop.locator("#payment-panel-alipay img"), "公开支付宝收款码");
  assert.equal(await desktop.locator("#payment-tab-alipay").getAttribute("aria-selected"), "true");
  assert.equal(await desktop.locator("#payment-panel-wechat").isVisible(), false);
  await desktop.keyboard.press("ArrowLeft");
  assert.equal(await desktop.locator("#payment-tab-wechat").getAttribute("aria-selected"), "true");
  assert.equal(await desktop.evaluate(() => document.activeElement?.id), "payment-tab-wechat");
  assert.match(await desktop.locator(".payment-notice").innerText(), new RegExp(expect.paymentNoticePattern, "u"));
  assert.doesNotMatch(await desktop.locator("#payment-dialog").innerText(), new RegExp(expect.forbiddenBrandPattern, "u"));

  // Failed content request can be retried without closing the dialog.
  await desktop.keyboard.press("Escape");
  await desktop.locator("#payment-dialog").waitFor({ state: "hidden" });
  let abortOnce = true;
  await desktop.route("**/api/public/content", async (route) => {
    if (abortOnce) {
      abortOnce = false;
      await route.abort("failed");
    } else {
      await route.continue();
    }
  });
  await desktop.locator('[data-open-service="payment"]').click();
  await desktop.locator("#payment-dialog [data-payment-retry]").waitFor();
  assert.match(
    await desktop.locator("#payment-dialog .fan-dialog-state").innerText(),
    /收款码暂时没有取来/u,
  );
  await desktop.locator("#payment-dialog [data-payment-retry]").click();
  await waitForImageLoaded(desktop.locator("#payment-panel-wechat img"), "重试后的微信收款码");
  await desktop.unroute("**/api/public/content");
  await desktop.keyboard.press("Escape");
  await desktop.locator("#payment-dialog").waitFor({ state: "hidden" });
  results.push("公开价目与收款码：逐项内容/顺序、原图清晰展示、标签切换、方向键、失败重试通过");
  await desktopContext.close();

  // ---- Admin mobile: layout and dialogs --------------------------------
  const mobileAdminContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });
  const mobileAdmin = await mobileAdminContext.newPage();
  watchProblems(mobileAdmin, "手机内容管理");
  await mobileAdmin.goto(`${origin}/admin/login`, { waitUntil: "networkidle" });
  await mobileAdmin.evaluate(() => document.fonts.ready);
  await noHorizontalOverflow(mobileAdmin, "手机登录页");
  await mobileAdmin.locator("#login-username").fill(TEST_USERNAME);
  await mobileAdmin.locator("#login-password").fill(TEST_PASSWORD);
  await mobileAdmin.locator("#login-submit").click();
  await mobileAdmin.waitForURL("**/admin");
  await mobileAdmin.locator('a[href="/admin/content"]').click();
  await mobileAdmin.waitForURL("**/admin/content");
  await mobileAdmin.waitForFunction(
    () => document.querySelector("#price-list-region")?.getAttribute("aria-busy") === "false",
  );
  await mobileAdmin.evaluate(() => document.fonts.ready);
  await noHorizontalOverflow(mobileAdmin, "手机内容管理页");
  assert.equal(await mobileAdmin.locator(".admin-tab").count(), 2);
  const mobileTouch = await mobileAdmin.evaluate(() => ({
    addPrice: document.querySelector("#add-price-button").getBoundingClientRect().height,
    edit: document.querySelector('[data-price-action="edit"]').getBoundingClientRect().height,
    order: document.querySelector('[data-price-action="up"]').getBoundingClientRect().height,
    upload: document.querySelector("#qr-upload-wechat").getBoundingClientRect().height,
    tab: document.querySelector(".admin-tab").getBoundingClientRect().height,
  }));
  assert.ok(
    Object.values(mobileTouch).every((height) => height >= 42),
    `手机内容管理触控高度不足：${JSON.stringify(mobileTouch)}`,
  );
  await mobileAdmin.screenshot({ path: SCREENSHOT("lm-admin-content-mobile"), fullPage: true });
  await mobileAdmin.locator("#add-price-button").click();
  await mobileAdmin.locator("#price-dialog[open]").waitFor();
  await mobileAdmin.waitForTimeout(200);
  const mobileDialogBox = await mobileAdmin.locator("#price-dialog .content-dialog-paper").boundingBox();
  assert.ok(mobileDialogBox.x >= 0 && mobileDialogBox.x + mobileDialogBox.width <= 390);
  assert.ok(mobileDialogBox.height <= 844);
  await noElementOverflow(mobileAdmin.locator("#price-dialog"), "手机价目编辑弹窗");
  await mobileAdmin.screenshot({ path: SCREENSHOT("lm-admin-content-mobile-dialog"), fullPage: false });
  await mobileAdmin.keyboard.press("Escape");
  await mobileAdmin.locator("#price-dialog").waitFor({ state: "hidden" });
  results.push("手机后台：内容页卡片布局、触控尺寸、编辑弹窗与无横向滚动通过");
  await mobileAdminContext.close();

  // ---- Public mobile: 390px final views --------------------------------
  const phoneContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });
  const phone = await phoneContext.newPage();
  watchProblems(phone, "手机查询页");
  await phone.goto(`${origin}/`, { waitUntil: "networkidle" });
  await phone.evaluate(() => document.fonts.ready);
  await phone.waitForTimeout(750);
  await noHorizontalOverflow(phone, "手机查询页");
  assert.match(await phone.title(), new RegExp(expect.titlePattern, "u"));
  const phoneLayout = await phone.evaluate(() => {
    const buttons = [...document.querySelectorAll(".service-button")].map((button) => {
      const rect = button.getBoundingClientRect();
      return { text: button.textContent.trim(), top: rect.top, bottom: rect.bottom, height: rect.height };
    });
    const input = document.querySelector("#name-input").getBoundingClientRect();
    return { buttons, inputTop: input.top, inputBottom: input.bottom, viewport: innerHeight };
  });
  assert.equal(phoneLayout.buttons.length, 2);
  assert.ok(phoneLayout.buttons.every((button) => button.top >= 0 && button.bottom <= phoneLayout.viewport));
  assert.ok(phoneLayout.buttons.every((button) => button.height >= 44));
  assert.ok(Math.abs(phoneLayout.buttons[0].top - phoneLayout.buttons[1].top) < 2);
  assert.ok(phoneLayout.inputTop >= 0 && phoneLayout.inputBottom <= phoneLayout.viewport, "加入按钮后手机首屏仍能看到搜索框");
  assert.ok(phoneLayout.inputTop > Math.max(...phoneLayout.buttons.map((button) => button.bottom)));
  await phone.screenshot({ path: SCREENSHOT("lm-public-mobile-idle"), fullPage: true });

  await phone.locator('[data-open-service="price"]').tap();
  await phone.locator("#price-dialog[open]").waitFor();
  await phone.waitForFunction(() => document.querySelectorAll("#price-dialog-body .price-row").length === 3);
  await phone.waitForTimeout(300);
  const mobilePriceBox = await phone.locator("#price-dialog").boundingBox();
  assert.ok(mobilePriceBox.x >= 0 && mobilePriceBox.x + mobilePriceBox.width <= 390.5);
  assert.ok(mobilePriceBox.y >= 0 && mobilePriceBox.y + mobilePriceBox.height <= 844.5);
  assert.ok(mobilePriceBox.y > 40, "手机价目表应以底部浮层方式出现");
  await noHorizontalOverflow(phone, "手机价目弹窗");
  await noElementOverflow(phone.locator("#price-dialog"), "手机价目弹窗内部");
  assert.equal(await phone.locator("#price-dialog-body .price-row").count(), 3);
  await phone.screenshot({ path: SCREENSHOT("lm-public-mobile-price"), fullPage: false });
  await phone.locator("#price-dialog [data-close-service-dialog]").tap();
  await phone.locator("#price-dialog").waitFor({ state: "hidden" });
  assert.equal(await phone.evaluate(() => document.activeElement?.dataset.openService), "price");

  await phone.locator('[data-open-service="payment"]').tap();
  await phone.locator("#payment-dialog[open]").waitFor();
  await waitForImageLoaded(phone.locator("#payment-panel-wechat img"), "手机微信收款码");
  await phone.waitForTimeout(250);
  const mobilePaymentBox = await phone.locator("#payment-dialog").boundingBox();
  assert.ok(mobilePaymentBox.x >= 0 && mobilePaymentBox.x + mobilePaymentBox.width <= 390.5);
  assert.ok(mobilePaymentBox.y >= 0 && mobilePaymentBox.y + mobilePaymentBox.height <= 844.5);
  await noHorizontalOverflow(phone, "手机收款码弹窗");
  await noElementOverflow(phone.locator("#payment-dialog"), "手机收款码弹窗内部");
  const qrMeasured = await phone.locator("#payment-panel-wechat .payment-code-frame img").evaluate((image) => {
    const rect = image.getBoundingClientRect();
    return { width: rect.width, height: rect.height, objectFit: getComputedStyle(image).objectFit };
  });
  assert.ok(qrMeasured.width >= 220 && Math.abs(qrMeasured.width - qrMeasured.height) < 2);
  assert.equal(qrMeasured.objectFit, "contain");
  await phone.screenshot({ path: SCREENSHOT("lm-public-mobile-payment"), fullPage: false });
  await phone.locator("#payment-tab-alipay").tap();
  await waitForImageLoaded(phone.locator("#payment-panel-alipay img"), "手机支付宝收款码");
  assert.equal(await phone.locator("#payment-tab-alipay").getAttribute("aria-tab-selected"), null);
  assert.equal(await phone.locator("#payment-tab-alipay").getAttribute("aria-selected"), "true");
  await phone.locator("#payment-dialog [data-close-service-dialog]").tap();
  await phone.locator("#payment-dialog").waitFor({ state: "hidden" });
  assert.equal(await phone.evaluate(() => document.activeElement?.dataset.openService), "payment");
  await phone.locator("#name-input").fill("星云");
  await phone.locator("#search-button").tap();
  await phone.locator(".ticket--result").waitFor();
  await phone.waitForTimeout(900);
  assert.equal(await phone.locator(".ticket-number").textContent(), "1,234");
  await waitForToastsToClear(phone);
  results.push("手机查询页：两个入口首屏可见、搜索不被挤出、弹窗底部浮层、二维码完整不裁切与原有查询通过");
  await phoneContext.close();

  // ---- Narrow public screen with extreme valid lengths ----------------
  store.createPriceItem({
    name: "超长项目名称测试".repeat(5).slice(0, 40),
    price: "¥1234567890/限时组合套餐优惠价".repeat(2).slice(0, 30),
    note: "这是一条用于检查窄屏换行和卡片边界的很长说明文字，内容会在卡片内部自动换行而不会撑破弹窗，也不会造成页面出现横向滚动条。".slice(0, 80),
  });
  const edgeContext = await browser.newContext({
    viewport: { width: 320, height: 740 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });
  const edge = await edgeContext.newPage();
  watchProblems(edge, "320px 查询页");
  await edge.goto(`${origin}/`, { waitUntil: "networkidle" });
  await edge.evaluate(() => document.fonts.ready);
  await edge.waitForTimeout(600);
  await noHorizontalOverflow(edge, "320px 查询页");
  const edgeInput = await edge.evaluate(() => {
    const rect = document.querySelector("#name-input").getBoundingClientRect();
    return { top: rect.top, bottom: rect.bottom, viewport: innerHeight };
  });
  assert.ok(edgeInput.top >= 0 && edgeInput.bottom <= edgeInput.viewport, "320px 首屏仍应看到搜索框");
  await edge.locator('[data-open-service="price"]').tap();
  await edge.locator("#price-dialog[open]").waitFor();
  await edge.waitForFunction(() => document.querySelectorAll("#price-dialog-body .price-row").length === 4);
  await edge.waitForTimeout(250);
  await noElementOverflow(edge.locator("#price-dialog"), "320px 长文案价目弹窗");
  await noHorizontalOverflow(edge, "320px 价目弹窗打开时");
  const edgeTextFits = await edge.evaluate(() =>
    [...document.querySelectorAll("#price-dialog-body .price-row")].every((row) => {
      const rowRect = row.getBoundingClientRect();
      return [...row.querySelectorAll(".price-name, .price-note, .price-value")].every((node) => {
        const rect = node.getBoundingClientRect();
        return rect.left >= rowRect.left - 1 && rect.right <= rowRect.right + 1;
      });
    }),
  );
  assert.equal(edgeTextFits, true, "长项目名、长价格和长说明必须留在卡片内");
  await edge.screenshot({ path: SCREENSHOT("lm-public-mobile-price-edge"), fullPage: false });
  await edge.keyboard.press("Escape");
  await edge.locator("#price-dialog").waitFor({ state: "hidden" });
  results.push("320px 窄屏与最大长度文案：首屏搜索、价目换行、边界与无横向溢出通过");
  await edgeContext.close();
  await adminContext.close();

  assert.deepEqual(problems, [], `浏览器发现问题：\n${problems.join("\n")}`);
  console.log(`「${profile.siteName}」价目表与收款码界面验收通过：`);
  for (const line of results) console.log(`  ✓ ${line}`);
  console.log(`  截图保存在 ${ARTIFACTS}`);
} catch (error) {
  if (problems.length > 0) console.error(`浏览器记录的问题：\n${problems.join("\n")}`);
  throw error;
} finally {
  await browser.close().catch(() => {});
  await new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections?.();
  });
  store.close();
  rmSync(tempDirectory, { recursive: true, force: true });
}
