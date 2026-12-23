import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  LoginRateLimiter,
  hashPassword,
  hashToken,
  normalizeUsername,
  safeEqualText,
  validateAdminCredentials,
  verifyPassword,
} from "../src/auth.mjs";
import { loadConfig } from "../src/config.mjs";
import { isLoopbackAddress } from "../src/app.mjs";
import {
  DEFAULT_RECORD_LEVEL,
  EFFECT_LEVELS,
  MAX_EFFECT_GIF_BYTES,
  MAX_NAME_LENGTH,
  MAX_NUMBER,
  MAX_PAYMENT_IMAGE_BYTES,
  MAX_PRICE_NOTE_LENGTH,
  MAX_PRICE_NAME_LENGTH,
  MAX_PRICE_TEXT_LENGTH,
  RECORD_LEVELS,
  decodeLevelEffect,
  decodePaymentImage,
  nameKey,
  normalizeName,
  normalizeQuery,
  parseNumber,
  parseOptionalNumber,
  parseSignedNumber,
  validateDetail,
  validateLevel,
  validateName,
  validatePriceItemInput,
  validateRecordInput,
  validateTag,
} from "../src/validation.mjs";

test("姓名规范化：Unicode、首尾空白、连续空白与控制字符", () => {
  assert.equal(normalizeName("  张\t三\n "), "张 三");
  assert.equal(normalizeName(" Zhou "), "Zhou");
  assert.equal(normalizeName("e\u0301"), "é");
  assert.equal(normalizeName(null), "");
  assert.equal(nameKey("  Alice  "), "alice");
  assert.equal(normalizeQuery("  ALICE "), "alice");
});

test("姓名校验：必填、长度按字符计、不丢中文或英文", () => {
  assert.equal(validateName("  ").ok, false);
  assert.equal(validateName(123).ok, false);
  assert.equal(validateName("星野").ok, true);
  assert.equal(validateName(" 星 野 ").value, "星 野");
  assert.equal(validateName("a".repeat(MAX_NAME_LENGTH)).ok, true);
  assert.equal(validateName("a".repeat(MAX_NAME_LENGTH + 1)).ok, false);
  assert.equal(validateName("😀".repeat(40)).ok, true);
});

test("数字校验：非负整数、千位分隔与超大数字", () => {
  assert.deepEqual(parseNumber(0), { ok: true, value: 0 });
  assert.deepEqual(parseNumber(-0), { ok: true, value: 0 });
  assert.deepEqual(parseNumber(1500), { ok: true, value: 1500 });
  assert.deepEqual(parseNumber("25,000"), { ok: true, value: 25000 });
  assert.deepEqual(parseNumber(" 1，500 "), { ok: true, value: 1500 });
  assert.deepEqual(parseNumber("１２３"), { ok: true, value: 123 });
  assert.deepEqual(parseNumber(MAX_NUMBER), { ok: true, value: MAX_NUMBER });
  for (const invalid of [-1, 1.5, NaN, Infinity, "1.5", "-2", "abc", "", null, {}, []] ) {
    assert.equal(parseNumber(invalid).ok, false, `应拒绝: ${String(invalid)}`);
  }
  assert.equal(parseNumber(MAX_NUMBER + 1).ok, false);
  assert.equal(parseNumber(String(BigInt(MAX_NUMBER) + 1n)).ok, false);
});

test("记录输入的合并校验", () => {
  assert.deepEqual(validateRecordInput({ name: " 阿木 ", number: "1,200" }), {
    ok: true,
    value: { name: "阿木", number: 1200, level: 1 },
  });
  assert.deepEqual(validateRecordInput({ name: " 阿木 ", number: "1,200", level: "2" }), {
    ok: true,
    value: { name: "阿木", number: 1200, level: 2 },
  });
  assert.deepEqual(validateRecordInput({ name: "阿木", number: 1 }, "simple", { defaultLevel: 2 }).value.level, 2);
  const badLevel = validateRecordInput({ name: "阿木", number: 1, level: 3 });
  assert.equal(badLevel.ok, false);
  assert.match(badLevel.errors.level, /1 级或 2 级/u);
  const bad = validateRecordInput({ name: "", number: "-1" });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.name);
  assert.ok(bad.errors.number);
  assert.equal(validateRecordInput(null).ok, false);
});

test("管理员凭据规则", () => {
  assert.equal(validateAdminCredentials("admin", "a".repeat(10)).ok, true);
  assert.equal(validateAdminCredentials("Admin", "a".repeat(10)).username, "admin");
  assert.equal(validateAdminCredentials("a b", "a".repeat(10)).ok, false);
  assert.equal(validateAdminCredentials("admin", "short").ok, false);
  assert.equal(validateAdminCredentials("admin", "a".repeat(129)).ok, false);
  assert.equal(normalizeUsername("  ADMIN "), "admin");
});

test("管理员密码只保存加盐摘要，并能正确校验", async () => {
  const password = "correct-horse-battery";
  const first = await hashPassword(password);
  const second = await hashPassword(password);
  assert.notEqual(first, second);
  assert.match(first, /^scrypt\$\d+\$\d+\$\d+\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$/u);
  assert.equal(first.includes(password), false);
  assert.equal(await verifyPassword(password, first), true);
  assert.equal(await verifyPassword("wrong-password-123", first), false);
  assert.equal(await verifyPassword(password, "malformed"), false);
  assert.equal(await verifyPassword(password, second), true);
});

test("会话令牌只保存不可逆摘要，比较是恒定时间风格", () => {
  const token = "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG";
  const hashed = hashToken(token);
  assert.match(hashed, /^[0-9a-f]{64}$/u);
  assert.notEqual(hashed, hashToken(token + "x"));
  assert.equal(safeEqualText("same-token", "same-token"), true);
  assert.equal(safeEqualText("same-token", "same-tokeN"), false);
  assert.equal(safeEqualText("short", "longer"), false);
  assert.equal(safeEqualText(null, "x"), false);
});

test("登录失败限流按时间窗与封锁期工作", () => {
  const limiter = new LoginRateLimiter({ maxFailures: 3, windowMs: 1000, lockMs: 5000 });
  const key = "ip|someone";
  assert.equal(limiter.check(key, 100).allowed, true);
  limiter.fail(key, 100);
  limiter.fail(key, 200);
  limiter.fail(key, 300);
  const blocked = limiter.check(key, 400);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSeconds >= 4);
  assert.equal(limiter.check(key, 5301).allowed, true);
  limiter.fail(key, 6000);
  limiter.succeed(key);
  assert.equal(limiter.check(key, 6000).allowed, true);
  limiter.fail(key, 7000);
  limiter.fail(key, 7200);
  limiter.fail(key, 7400);
  assert.equal(limiter.check(key, 7500).allowed, false);
});

test("配置读取：布尔值、端口和会话时长有明确边界", () => {
  const config = loadConfig({
    PORT: "4321",
    HOST: "127.0.0.1",
    DB_PATH: ":memory:",
    COOKIE_SECURE: "false",
    SESSION_TTL_HOURS: "6",
    ADMIN_USERNAME: "Admin",
    ADMIN_PASSWORD: "example-password",
  });
  assert.equal(config.port, 4321);
  assert.equal(config.host, "127.0.0.1");
  assert.equal(config.dbPath, ":memory:");
  assert.equal(config.cookieSecure, false);
  assert.equal(config.sessionTtlMs, 6 * 60 * 60 * 1000);
  assert.equal(config.adminUsername, "admin");
  assert.equal(config.adminLocalOnly, false);
  assert.equal(loadConfig({ ADMIN_LOCAL_ONLY: "true" }).adminLocalOnly, true);
  assert.equal(loadConfig({}).sessionTtlMs, 12 * 60 * 60 * 1000);
  assert.equal(loadConfig({ NODE_ENV: "production" }).cookieSecure, true);
  assert.throws(() => loadConfig({ PORT: "70000" }));
  assert.throws(() => loadConfig({ COOKIE_SECURE: "maybe" }));
  assert.equal(isLoopbackAddress("127.0.0.1"), true);
  assert.equal(isLoopbackAddress("::1"), true);
  assert.equal(isLoopbackAddress("::ffff:127.0.0.1"), true);
  assert.equal(isLoopbackAddress("10.0.4.5"), false);
  assert.equal(isLoopbackAddress("::ffff:10.0.4.5"), false);
});

test("价目输入：必填、空白整理与字符长度边界", () => {
  assert.deepEqual(
    validatePriceItemInput({ name: "  单张\t星票 ", price: "  ¥10  一张 ", note: "  含  电子票根 " }),
    {
      ok: true,
      value: { name: "单张 星票", price: "¥10 一张", note: "含 电子票根" },
    },
  );
  assert.deepEqual(validatePriceItemInput({ name: "面议项目", price: "面议" }), {
    ok: true,
    value: { name: "面议项目", price: "面议", note: "" },
  });
  const empty = validatePriceItemInput({ name: "   ", price: "\t" });
  assert.equal(empty.ok, false);
  assert.ok(empty.errors.name);
  assert.ok(empty.errors.price);
  assert.equal(empty.errors.note, undefined);
  const long = validatePriceItemInput({
    name: "项".repeat(MAX_PRICE_NAME_LENGTH + 1),
    price: "价".repeat(MAX_PRICE_TEXT_LENGTH + 1),
    note: "注".repeat(MAX_PRICE_NOTE_LENGTH + 1),
  });
  assert.equal(long.ok, false);
  assert.ok(long.errors.name);
  assert.ok(long.errors.price);
  assert.ok(long.errors.note);
  assert.equal(
    validatePriceItemInput({
      name: "😀".repeat(MAX_PRICE_NAME_LENGTH),
      price: "😀".repeat(MAX_PRICE_TEXT_LENGTH),
      note: "😀".repeat(MAX_PRICE_NOTE_LENGTH),
    }).ok,
    true,
  );
  assert.equal(validatePriceItemInput(null).ok, false);
  assert.equal(validatePriceItemInput({ name: 123, price: [] }).ok, false);
  assert.equal(validatePriceItemInput({ name: "项", price: "10", note: {} }).ok, false);
});

test("收款码图片：识别真实格式、保留原始字节并拒绝伪装或超限文件", () => {
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from("fake-png-payload"),
  ]);
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
  const webp = Buffer.concat([
    Buffer.from("RIFF"),
    Buffer.from([0x14, 0x00, 0x00, 0x00]),
    Buffer.from("WEBP"),
    Buffer.from("VP8 "),
  ]);

  for (const [mime, bytes] of [
    ["image/png", png],
    ["image/jpeg", jpeg],
    ["image/webp", webp],
  ]) {
    const decoded = decodePaymentImage(`data:${mime};base64,${bytes.toString("base64")}`);
    assert.equal(decoded.ok, true);
    assert.equal(decoded.value.mime, mime);
    assert.equal(decoded.value.byteSize, bytes.length);
    assert.deepEqual(decoded.value.image, bytes);
    assert.equal(decoded.value.sha256, createHash("sha256").update(bytes).digest("hex"));
  }

  const pngUrl = `data:image/png;base64,${png.toString("base64")}`;
  assert.equal(decodePaymentImage("").ok, false);
  assert.equal(decodePaymentImage(null).ok, false);
  assert.equal(decodePaymentImage("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=").ok, false);
  assert.equal(
    decodePaymentImage(`data:image/jpeg;base64,${png.toString("base64")}`).ok,
    false,
    "声明的 MIME 必须与实际魔数一致",
  );
  assert.equal(
    decodePaymentImage(`data:image/png;base64,${Buffer.from("not an image").toString("base64")}`).ok,
    false,
  );
  assert.equal(decodePaymentImage("data:image/png;base64,AAAA").ok, false);
  assert.equal(decodePaymentImage(pngUrl.replace("data:image/png;base64,", "")).ok, false);
  assert.equal(decodePaymentImage(`${pngUrl}\n`).ok, false);

  const oversized = Buffer.alloc(MAX_PAYMENT_IMAGE_BYTES + 1);
  png.copy(oversized, 0);
  const tooLarge = decodePaymentImage(`data:image/png;base64,${oversized.toString("base64")}`);
  assert.equal(tooLarge.ok, false);
  assert.match(tooLarge.error, /3MB/u);
});

test("副站错吻扩展模式：有符号数字、可空数字、标签与附注校验", () => {
  assert.deepEqual(parseSignedNumber(-250), { ok: true, value: -250 });
  assert.deepEqual(parseSignedNumber("-1,250"), { ok: true, value: -1250 });
  assert.deepEqual(parseSignedNumber("−143"), { ok: true, value: -143 });
  assert.deepEqual(parseSignedNumber(-MAX_NUMBER), { ok: true, value: -MAX_NUMBER });
  assert.equal(parseSignedNumber(-MAX_NUMBER - 1).ok, false);
  assert.deepEqual(parseOptionalNumber(""), { ok: true, value: null });
  assert.deepEqual(parseOptionalNumber(null), { ok: true, value: null });
  assert.deepEqual(parseOptionalNumber(" -250 "), { ok: true, value: -250 });
  assert.deepEqual(validateTag(" 吉 "), { ok: true, value: "吉" });
  assert.equal(validateTag("一".repeat(13)).ok, false);
  assert.equal(validateDetail("字".repeat(161)).ok, false);

  assert.deepEqual(validateRecordInput({ name: " 阿木 ", number: "1,200" }, "extended"), {
    ok: true,
    value: { name: "阿木", number: 1200, tag: "", detail: "", level: 1 },
  });
  assert.deepEqual(
    validateRecordInput({ name: "测试星⭐", number: "", tag: "", detail: "插队 11 次（限）" }, "extended"),
    { ok: true, value: { name: "测试星⭐", number: null, tag: "", detail: "插队 11 次（限）", level: 1 } },
  );
  assert.equal(
    validateRecordInput({ name: "测试星⭐", number: "", tag: "", detail: "状态" }, "extended", { defaultLevel: 2 }).value.level,
    2,
  );
  assert.equal(validateRecordInput({ name: "无票无注", number: "" }, "extended").errors.detail, "没有存票数字时，请填写备注或状态，例如：插/反（1）。");
  // 同一输入在主站模式下应被拒绝负数，在副站模式下允许。
  assert.equal(validateRecordInput({ name: "小橙", number: -250 }, "simple").ok, false);
  assert.equal(validateRecordInput({ name: "小橙", number: -250 }, "extended").ok, true);
  assert.throws(() => validateRecordInput({ name: "甲", number: 1 }, "unknown-mode"));
});

test("展示等级：默认普通 1 级、可选 2 级，拒绝非法等级", () => {
  assert.deepEqual(RECORD_LEVELS, [1, 2]);
  assert.deepEqual(EFFECT_LEVELS, [2]);
  assert.equal(DEFAULT_RECORD_LEVEL, 1);
  assert.deepEqual(validateLevel(undefined), { ok: true, value: 1 });
  assert.deepEqual(validateLevel("", 2), { ok: true, value: 2 });
  assert.deepEqual(validateLevel(1), { ok: true, value: 1 });
  assert.deepEqual(validateLevel("2"), { ok: true, value: 2 });
  for (const invalid of [0, 3, -1, 1.5, "3", "abc", null, true, {}, []]) {
    if (invalid === null) {
      assert.deepEqual(validateLevel(invalid, 2), { ok: true, value: 2 });
    } else {
      assert.equal(validateLevel(invalid).ok, false, `应拒绝等级: ${String(invalid)}`);
    }
  }
});

test("等级特效 GIF：识别真实 GIF87a/GIF89a、保留字节并拒绝伪装与超限文件", () => {
  const gif89 = Buffer.concat([Buffer.from("GIF89a", "ascii"), Buffer.from("2d-animation-bytes")]);
  const decoded89 = decodeLevelEffect(`data:image/gif;base64,${gif89.toString("base64")}`);
  assert.equal(decoded89.ok, true);
  assert.equal(decoded89.value.mime, "image/gif");
  assert.equal(decoded89.value.byteSize, gif89.length);
  assert.deepEqual(decoded89.value.image, gif89);
  assert.equal(decoded89.value.sha256, createHash("sha256").update(gif89).digest("hex"));

  const gif87 = Buffer.concat([Buffer.from("GIF87a", "ascii"), Buffer.from("old-gif")]);
  assert.equal(decodeLevelEffect(`data:image/gif;base64,${gif87.toString("base64")}`).ok, true);

  const pngAsGif = `data:image/gif;base64,${Buffer.from("89504e470d0a1a0a", "hex").toString("base64")}`;
  assert.equal(decodeLevelEffect(pngAsGif).ok, false);
  assert.equal(decodeLevelEffect("data:image/png;base64,AAAA").ok, false);
  assert.equal(decodeLevelEffect("data:image/gif;base64,AAAA").ok, false);
  assert.equal(decodeLevelEffect("data:image/gif;base64,").ok, false);
  assert.deepEqual(decodeLevelEffect(""), { ok: false, error: "请选择 GIF 特效文件。" });
  assert.equal(decodeLevelEffect(null).ok, false);

  const oversized = Buffer.alloc(MAX_EFFECT_GIF_BYTES + 1);
  Buffer.from("GIF89a", "ascii").copy(oversized, 0);
  const tooLarge = decodeLevelEffect(`data:image/gif;base64,${oversized.toString("base64")}`);
  assert.equal(tooLarge.ok, false);
  assert.match(tooLarge.error, /10MB/u);
});

test("站点配置：默认主站林浩铭，错吻副站自动切换端口、字段模式与前端目录", () => {
  const primary = loadConfig({});
  assert.equal(primary.siteId, "lin-haoming");
  assert.equal(primary.recordMode, "simple");
  assert.equal(primary.port, 3101); // 非生产本地默认 3101，避开本机 3000 已有进程
  assert.ok(primary.publicDir.replaceAll("\\", "/").endsWith("sites/lin-haoming/public"));
  assert.ok(primary.dbPath.replaceAll("\\", "/").endsWith("storage/lin-haoming.sqlite3"));

  const secondary = loadConfig({ SITE_ID: "cuowen" });
  assert.equal(secondary.siteId, "cuowen");
  assert.equal(secondary.recordMode, "extended");
  assert.equal(secondary.port, 3102);
  assert.ok(secondary.publicDir.replaceAll("\\", "/").endsWith("sites/cuowen/public"));
  assert.ok(secondary.dbPath.replaceAll("\\", "/").endsWith("storage/cuowen.sqlite3"));

  const prodSecondary = loadConfig({ SITE_ID: "cuowen", NODE_ENV: "production" });
  assert.equal(prodSecondary.port, 3000); // 生产容器内 compose 注入 PORT=3000
  assert.throws(() => loadConfig({ SITE_ID: "unknown-host" }), /未知站点/u);
});
