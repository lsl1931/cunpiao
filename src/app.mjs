import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { ROOT_DIR } from "./config.mjs";
import {
  LoginRateLimiter,
  burnPasswordCheck,
  createOpaqueToken,
  hashToken,
  normalizeUsername,
  safeEqualText,
  verifyPassword,
} from "./auth.mjs";
import {
  DuplicateNameError,
  InvalidPriceOrderError,
  PAYMENT_PROVIDERS,
  PriceItemNotFoundError,
  RecordNotFoundError,
} from "./db.mjs";
import {
  EFFECT_LEVELS,
  MAX_NAME_LENGTH,
  MAX_EFFECT_GIF_BYTES,
  decodePaymentImage,
  decodeLevelEffect,
  normalizeQuery,
  RECORD_LEVELS,
  validatePriceItemInput,
  validateRecordInput,
} from "./validation.mjs";

const DEFAULT_PUBLIC_DIR = resolve(ROOT_DIR, "public");
const JSON_BODY_LIMIT = 32 * 1024;
const PAYMENT_IMAGE_BODY_LIMIT = 6 * 1024 * 1024;
const LEVEL_EFFECT_BODY_LIMIT = Math.ceil((MAX_EFFECT_GIF_BYTES * 4) / 3) + 1024 * 1024;
const LEVEL_LABELS = { 1: "1 级 · 普通", 2: "2 级 · 带特效" };

class HttpError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export function isLoopbackAddress(address) {
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function mimeType(filePath) {
  switch (extname(filePath).toLowerCase()) {
    case ".css":
      return "text/css; charset=utf-8";
    case ".js":
      return "text/javascript; charset=utf-8";
    case ".svg":
      return "image/svg+xml";
    case ".woff2":
      return "font/woff2";
    case ".txt":
      return "text/plain; charset=utf-8";
    case ".png":
      return "image/png";
    case ".webp":
      return "image/webp";
    case ".ico":
      return "image/x-icon";
    default:
      return "application/octet-stream";
  }
}

function parseCookies(header) {
  const cookies = {};
  if (typeof header !== "string") return cookies;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index < 1) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (!(name in cookies)) {
      try {
        cookies[name] = decodeURIComponent(value);
      } catch {
        cookies[name] = value;
      }
    }
  }
  return cookies;
}

function isJsonRequest(req) {
  const type = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
  return type === "application/json";
}

async function readJsonBody(req, { limit = JSON_BODY_LIMIT } = {}) {
  if (!isJsonRequest(req)) {
    throw new HttpError(415, "UNSUPPORTED_MEDIA_TYPE", "请求格式不正确。");
  }
  let size = 0;
  let tooLarge = false;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) {
      tooLarge = true;
      continue;
    }
    chunks.push(chunk);
  }
  if (tooLarge) throw new HttpError(413, "PAYLOAD_TOO_LARGE", "提交的内容太大。");
  if (chunks.length === 0) throw new HttpError(400, "INVALID_JSON", "请求内容为空。");
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "INVALID_JSON", "提交的内容不是有效的 JSON。");
  }
}

function securityHeaders(config) {
  const headers = {
    "Content-Security-Policy": [
      "default-src 'self'",
      "base-uri 'none'",
      "form-action 'self'",
      "frame-ancestors 'none'",
      "object-src 'none'",
      "script-src 'self'",
      "style-src 'self'",
      "img-src 'self' data: blob:",
      "font-src 'self'",
      "connect-src 'self'",
    ].join("; "),
    "Cross-Origin-Resource-Policy": "same-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "X-Robots-Tag": "noindex, nofollow, noarchive",
  };
  if (config.cookieSecure) {
    // COOP is only honoured on trustworthy origins (HTTPS/localhost). Avoid
    // sending it on a temporary plain-HTTP-by-IP deployment where browsers
    // would log an ignored-header warning for every page view.
    headers["Cross-Origin-Opener-Policy"] = "same-origin";
    headers["Strict-Transport-Security"] = "max-age=15552000";
  }
  return headers;
}

function send(res, config, status, body, { contentType = "text/plain; charset=utf-8", headers = {} } = {}) {
  const buffer = body === undefined || body === null ? Buffer.alloc(0) : Buffer.isBuffer(body) ? body : Buffer.from(body, "utf8");
  const finalHeaders = {
    ...securityHeaders(config),
    "Content-Type": contentType,
    "Content-Length": buffer.length,
    ...headers,
  };
  res.writeHead(status, finalHeaders);
  res.end(buffer);
}

function sendJson(res, config, status, payload, headers = {}) {
  send(res, config, status, JSON.stringify(payload), {
    contentType: "application/json; charset=utf-8",
    headers: { "Cache-Control": "no-store", ...headers },
  });
}

function sendNoContent(res, config, headers = {}) {
  res.writeHead(204, { ...securityHeaders(config), "Cache-Control": "no-store", ...headers });
  res.end();
}

function redirect(res, config, location, status = 303) {
  send(res, config, status, "", { headers: { Location: location, "Cache-Control": "no-store" } });
}

function methodNotAllowed(res, config, allowed) {
  sendJson(
    res,
    config,
    405,
    { error: { code: "METHOD_NOT_ALLOWED", message: "不支持这种请求方式。" } },
    { Allow: allowed.join(", ") },
  );
}

export function createApp({ store, config, logger = console }) {
  const publicDir = config.publicDir || DEFAULT_PUBLIC_DIR;
  const assetsDir = resolve(publicDir, "assets");
  const loginLimiter = new LoginRateLimiter();

  function levelEffectsPayload() {
    const effects = store.listLevelEffects();
    return {
      levels: RECORD_LEVELS.map((level) => ({
        level,
        label: LEVEL_LABELS[level] || `${level} 级`,
        uploadable: EFFECT_LEVELS.includes(level),
        effect: effects[level] || {
          available: false,
          version: null,
          updatedAt: null,
          mime: null,
          byteSize: 0,
        },
      })),
    };
  }

  function buildSessionCookie(rawValue, maxAgeSeconds) {
    const parts = [
      `${config.sessionCookieName}=${rawValue}`,
      "Path=/",
      "HttpOnly",
      "SameSite=Strict",
      `Max-Age=${maxAgeSeconds}`,
    ];
    if (config.cookieSecure) parts.push("Secure");
    return parts.join("; ");
  }

  function readSession(req) {
    const cookies = parseCookies(req.headers.cookie);
    const rawToken = cookies[config.sessionCookieName];
    if (!rawToken || !/^[A-Za-z0-9_-]{20,100}$/u.test(rawToken)) return null;
    const tokenHash = hashToken(rawToken);
    const session = store.getSession(tokenHash);
    if (!session) return null;
    return { ...session, tokenHash };
  }

  function requireAdmin(req) {
    const session = readSession(req);
    if (!session) {
      throw new HttpError(401, "UNAUTHENTICATED", "登录已过期，请重新登录。");
    }
    return session;
  }

  function requireCsrf(req, session) {
    const supplied = req.headers["x-csrf-token"];
    if (typeof supplied !== "string" || !safeEqualText(supplied, session.csrfToken)) {
      throw new HttpError(403, "CSRF_FAILED", "页面已过期，请刷新后重试。");
    }
  }

  function clientAddress(req) {
    if (config.trustProxy) {
      const forwarded = req.headers["x-forwarded-for"];
      const text = Array.isArray(forwarded) ? forwarded[0] : forwarded;
      if (typeof text === "string" && text.trim()) return text.split(",")[0].trim();
    }
    return req.socket.remoteAddress || "unknown";
  }

  async function getFile(pathname) {
    let decoded;
    try {
      decoded = decodeURIComponent(pathname);
    } catch {
      return null;
    }
    if (decoded.includes("\\") || decoded.includes("\0")) return null;
    const relative = decoded.slice("/assets/".length);
    if (!/^[A-Za-z0-9._/-]+$/u.test(relative) || relative.split("/").includes("..")) return null;
    const absolute = resolve(assetsDir, relative);
    if (!absolute.startsWith(`${assetsDir}${sep}`)) return null;
    try {
      return { data: await readFile(absolute), type: mimeType(absolute), immutable: extname(absolute) === ".woff2" };
    } catch (error) {
      if (error?.code === "ENOENT" || error?.code === "EISDIR") return null;
      throw error;
    }
  }

  async function serveAdminPage(req, res, fileName = "admin.html") {
    const session = readSession(req);
    if (!session) return redirect(res, config, "/admin/login", 302);
    const template = await readFile(resolve(publicDir, fileName), "utf8");
    const html = template
      .replaceAll("{{CSRF_TOKEN}}", escapeHtml(session.csrfToken))
      .replaceAll("{{USERNAME}}", escapeHtml(session.username));
    send(res, config, 200, html, {
      contentType: "text/html; charset=utf-8",
      headers: { "Cache-Control": "no-store" },
    });
  }

  function duplicateError(res, error) {
    const existingId = error.existing?.id ?? null;
    sendJson(res, config, 409, {
      error: {
        code: "DUPLICATE_NAME",
        message: "已有相同姓名的记录，请直接编辑原记录。",
        existingId,
      },
    });
  }

  async function handleRequest(req, res) {
    let url;
    try {
      url = new URL(req.url, "http://localhost");
    } catch {
      throw new HttpError(400, "BAD_REQUEST", "请求地址不正确。");
    }
    const { pathname } = url;
    const method = req.method || "GET";

    // When the app is published over plain HTTP by IP, the admin area can be
    // kept private and reached only through an SSH tunnel to loopback.
    if (
      config.adminLocalOnly &&
      (pathname === "/admin" ||
        pathname.startsWith("/admin/") ||
        pathname.startsWith("/api/admin/")) &&
      !isLoopbackAddress(req.socket.remoteAddress)
    ) {
      throw new HttpError(404, "NOT_FOUND", "页面不存在。");
    }

    // ---- Public pages and assets -----------------------------------------
    if (pathname === "/healthz") {
      if (method !== "GET") return methodNotAllowed(res, config, ["GET"]);
      store.db.prepare("SELECT 1").get();
      return sendJson(res, config, 200, { status: "ok" });
    }
    if (pathname === "/robots.txt") {
      if (method !== "GET") return methodNotAllowed(res, config, ["GET"]);
      return send(res, config, 200, "User-agent: *\nDisallow: /\n", {
        headers: { "Cache-Control": "public, max-age=3600" },
      });
    }
    if (pathname === "/" || pathname === "/index.html") {
      if (method !== "GET") return methodNotAllowed(res, config, ["GET"]);
      const html = await readFile(resolve(publicDir, "index.html"));
      return send(res, config, 200, html, {
        contentType: "text/html; charset=utf-8",
        headers: { "Cache-Control": "no-cache" },
      });
    }
    if (pathname === "/favicon.png") {
      if (method !== "GET") return methodNotAllowed(res, config, ["GET"]);
      const data = await readFile(resolve(publicDir, "favicon.png"));
      return send(res, config, 200, data, {
        contentType: "image/png",
        headers: { "Cache-Control": "public, max-age=86400" },
      });
    }
    if (pathname.startsWith("/assets/")) {
      if (method !== "GET") return methodNotAllowed(res, config, ["GET"]);
      const file = await getFile(pathname);
      if (!file) throw new HttpError(404, "NOT_FOUND", "资源不存在。");
      return send(res, config, 200, file.data, {
        contentType: file.type,
        headers: {
          "Cache-Control": file.immutable
            ? "public, max-age=31536000, immutable"
            : "public, max-age=0, must-revalidate",
        },
      });
    }

    // ---- Public price list and payment codes ------------------------------
    if (pathname === "/api/public/content") {
      if (method !== "GET") return methodNotAllowed(res, config, ["GET"]);
      const paymentCodes = store.listPaymentCodes();
      return sendJson(res, config, 200, {
        priceItems: store.listPriceItems().map(({ name, price, note }) => ({ name, price, note })),
        paymentCodes: Object.fromEntries(
          PAYMENT_PROVIDERS.map((provider) => {
            const { available, version, updatedAt } = paymentCodes[provider];
            return [provider, { available, version, updatedAt }];
          }),
        ),
      });
    }

    const publicPaymentMatch = pathname.match(/^\/api\/public\/payment-codes\/(wechat|alipay)$/u);
    if (publicPaymentMatch) {
      if (method !== "GET") return methodNotAllowed(res, config, ["GET"]);
      const code = store.getPaymentCode(publicPaymentMatch[1]);
      if (!code) throw new HttpError(404, "PAYMENT_CODE_NOT_FOUND", "这张收款码尚未上传。");
      const etag = `"${code.sha256}"`;
      const headers = {
        ETag: etag,
        "Cache-Control": "public, max-age=0, must-revalidate",
        "Content-Disposition": "inline",
      };
      const supplied = req.headers["if-none-match"];
      if (
        typeof supplied === "string" &&
        supplied.split(",").some((value) => value.trim() === etag || value.trim() === `W/${etag}`)
      ) {
        res.writeHead(304, { ...securityHeaders(config), ...headers });
        return res.end();
      }
      return send(res, config, 200, code.image, { contentType: code.mime, headers });
    }

    const publicLevelEffectMatch = pathname.match(/^\/api\/public\/level-effects\/([1-9]\d{0,3})$/u);
    if (publicLevelEffectMatch) {
      if (method !== "GET") return methodNotAllowed(res, config, ["GET"]);
      const level = Number(publicLevelEffectMatch[1]);
      if (!EFFECT_LEVELS.includes(level)) {
        throw new HttpError(404, "LEVEL_EFFECT_NOT_FOUND", "这个等级没有可展示的特效。");
      }
      const effect = store.getLevelEffect(level);
      if (!effect) throw new HttpError(404, "LEVEL_EFFECT_NOT_FOUND", "这个等级还没有设置特效。");
      const etag = `"${effect.sha256}"`;
      const headers = {
        ETag: etag,
        "Cache-Control": "public, max-age=0, must-revalidate",
        "Content-Disposition": "inline",
      };
      const supplied = req.headers["if-none-match"];
      if (
        typeof supplied === "string" &&
        supplied.split(",").some((value) => value.trim() === etag || value.trim() === `W/${etag}`)
      ) {
        res.writeHead(304, { ...securityHeaders(config), ...headers });
        return res.end();
      }
      return send(res, config, 200, effect.image, { contentType: effect.mime, headers });
    }

    // ---- Public search API ------------------------------------------------
    if (pathname === "/api/search") {
      if (method !== "GET") return methodNotAllowed(res, config, ["GET"]);
      const raw = url.searchParams.get("q") || "";
      const query = normalizeQuery(raw);
      if ([...query].length > MAX_NAME_LENGTH) {
        throw new HttpError(400, "QUERY_TOO_LONG", `搜索内容最多 ${MAX_NAME_LENGTH} 个字。`);
      }
      const found = store.searchPublic(query);
      return sendJson(res, config, 200, found);
    }

    // ---- Admin pages ------------------------------------------------------
    if (pathname === "/admin/content" || pathname === "/admin/content/") {
      if (method !== "GET") return methodNotAllowed(res, config, ["GET"]);
      return serveAdminPage(req, res, "admin-content.html");
    }
    if (pathname === "/admin/effects" || pathname === "/admin/effects/") {
      if (method !== "GET") return methodNotAllowed(res, config, ["GET"]);
      return serveAdminPage(req, res, "admin-effects.html");
    }
    if (pathname === "/admin" || pathname === "/admin/") {
      if (method !== "GET") return methodNotAllowed(res, config, ["GET"]);
      return serveAdminPage(req, res);
    }
    if (pathname === "/admin/login") {
      if (method !== "GET") return methodNotAllowed(res, config, ["GET"]);
      if (readSession(req)) return redirect(res, config, "/admin", 302);
      const html = await readFile(resolve(publicDir, "admin-login.html"));
      return send(res, config, 200, html, {
        contentType: "text/html; charset=utf-8",
        headers: { "Cache-Control": "no-store" },
      });
    }

    // ---- Admin authentication --------------------------------------------
    if (pathname === "/api/admin/login") {
      if (method !== "POST") return methodNotAllowed(res, config, ["POST"]);
      const body = await readJsonBody(req);
      if (typeof body?.username !== "string" || typeof body?.password !== "string") {
        throw new HttpError(400, "INVALID_INPUT", "请输入账号和密码。");
      }
      const username = normalizeUsername(body.username).slice(0, 64);
      const limiterKey = `${clientAddress(req)}|${username}`;
      const allowed = loginLimiter.check(limiterKey);
      if (!allowed.allowed) {
        return sendJson(
          res,
          config,
          429,
          { error: { code: "TOO_MANY_ATTEMPTS", message: "尝试次数过多，请稍后再试。" } },
          { "Retry-After": String(allowed.retryAfterSeconds) },
        );
      }
      const admin = store.getAdminByUsername(username);
      let valid = false;
      if (admin) valid = await verifyPassword(body.password, admin.passwordHash);
      else await burnPasswordCheck(body.password);
      if (!valid) {
        loginLimiter.fail(limiterKey);
        logger.info?.(`管理员登录失败：账号=${username || "（空）"}，来源=${clientAddress(req)}`);
        throw new HttpError(401, "INVALID_CREDENTIALS", "账号或密码不正确。");
      }
      loginLimiter.succeed(limiterKey);
      const previous = readSession(req);
      if (previous) store.deleteSession(previous.tokenHash);
      const token = createOpaqueToken();
      const csrfToken = createOpaqueToken();
      const now = Date.now();
      store.createSession({
        adminId: admin.id,
        tokenHash: hashToken(token),
        csrfToken,
        createdAt: now,
        expiresAt: now + config.sessionTtlMs,
      });
      logger.info?.(`管理员登录成功：账号=${admin.username}，来源=${clientAddress(req)}`);
      return sendJson(res, config, 200, { ok: true, username: admin.username }, {
        "Set-Cookie": buildSessionCookie(token, Math.floor(config.sessionTtlMs / 1000)),
      });
    }
    if (pathname === "/api/admin/logout") {
      if (method !== "POST") return methodNotAllowed(res, config, ["POST"]);
      const session = requireAdmin(req);
      requireCsrf(req, session);
      await readJsonBody(req); // Still reject non-JSON requests.
      store.deleteSession(session.tokenHash);
      return sendNoContent(res, config, { "Set-Cookie": buildSessionCookie("", 0) });
    }

    // ---- Admin content management -----------------------------------------
    if (pathname === "/api/admin/content") {
      requireAdmin(req);
      if (method !== "GET") return methodNotAllowed(res, config, ["GET"]);
      return sendJson(res, config, 200, {
        priceItems: store.listPriceItems(),
        paymentCodes: store.listPaymentCodes(),
      });
    }

    if (pathname === "/api/admin/level-effects") {
      const session = requireAdmin(req);
      if (method !== "GET") return methodNotAllowed(res, config, ["GET"]);
      void session;
      return sendJson(res, config, 200, levelEffectsPayload());
    }

    const adminLevelEffectMatch = pathname.match(/^\/api\/admin\/level-effects\/([1-9]\d{0,3})$/u);
    if (adminLevelEffectMatch) {
      const session = requireAdmin(req);
      if (method !== "PUT" && method !== "DELETE") {
        return methodNotAllowed(res, config, ["PUT", "DELETE"]);
      }
      requireCsrf(req, session);
      const level = Number(adminLevelEffectMatch[1]);
      if (!RECORD_LEVELS.includes(level)) {
        throw new HttpError(404, "LEVEL_EFFECT_NOT_FOUND", "不支持的等级。");
      }
      if (!EFFECT_LEVELS.includes(level)) {
        throw new HttpError(400, "LEVEL_EFFECT_NOT_ALLOWED", "1 级为普通等级，没有特效可上传；只有 2 级支持 GIF 特效。");
      }
      if (method === "PUT") {
        const body = await readJsonBody(req, { limit: LEVEL_EFFECT_BODY_LIMIT });
        const decoded = decodeLevelEffect(body?.image);
        if (!decoded.ok) {
          throw new HttpError(422, "VALIDATION_ERROR", "请检查上传的 GIF 特效文件。", {
            fields: { image: decoded.error },
          });
        }
        const effect = store.upsertLevelEffect(level, decoded.value);
        logger.info?.(`管理员更新等级特效：level=${level}，bytes=${decoded.value.byteSize}，账号=${session.username}`);
        return sendJson(res, config, 200, { level, effect });
      }
      if (!store.deleteLevelEffect(level)) {
        throw new HttpError(404, "LEVEL_EFFECT_NOT_FOUND", "这个等级还没有设置特效。");
      }
      logger.info?.(`管理员删除等级特效：level=${level}，账号=${session.username}`);
      return sendNoContent(res, config);
    }

    if (pathname === "/api/admin/price-items") {
      const session = requireAdmin(req);
      if (method !== "POST") return methodNotAllowed(res, config, ["POST"]);
      requireCsrf(req, session);
      const body = await readJsonBody(req);
      const checked = validatePriceItemInput(body);
      if (!checked.ok) {
        throw new HttpError(422, "VALIDATION_ERROR", "请检查填写的价目内容。", { fields: checked.errors });
      }
      const item = store.createPriceItem(checked.value);
      logger.info?.(`管理员新增价目：id=${item.id}，账号=${session.username}`);
      return sendJson(res, config, 201, { item });
    }

    if (pathname === "/api/admin/price-items/order") {
      const session = requireAdmin(req);
      if (method !== "PUT") return methodNotAllowed(res, config, ["PUT"]);
      requireCsrf(req, session);
      const body = await readJsonBody(req);
      let priceItems;
      try {
        priceItems = store.reorderPriceItems(body?.ids);
      } catch (error) {
        if (error instanceof InvalidPriceOrderError) {
          throw new HttpError(400, "INVALID_PRICE_ORDER", "价目顺序已发生变化，请刷新后再调整。");
        }
        throw error;
      }
      logger.info?.(`管理员调整价目顺序：账号=${session.username}`);
      return sendJson(res, config, 200, { priceItems });
    }

    const priceItemMatch = pathname.match(/^\/api\/admin\/price-items\/([1-9]\d{0,15})$/u);
    if (priceItemMatch) {
      const session = requireAdmin(req);
      if (method !== "PUT" && method !== "DELETE") {
        return methodNotAllowed(res, config, ["PUT", "DELETE"]);
      }
      requireCsrf(req, session);
      const id = Number(priceItemMatch[1]);
      if (!Number.isSafeInteger(id)) {
        throw new HttpError(404, "PRICE_ITEM_NOT_FOUND", "这个价目项目已经不存在了。");
      }
      if (method === "PUT") {
        const body = await readJsonBody(req);
        const checked = validatePriceItemInput(body);
        if (!checked.ok) {
          throw new HttpError(422, "VALIDATION_ERROR", "请检查填写的价目内容。", { fields: checked.errors });
        }
        let item;
        try {
          item = store.updatePriceItem(id, checked.value);
        } catch (error) {
          if (error instanceof PriceItemNotFoundError) {
            throw new HttpError(404, "PRICE_ITEM_NOT_FOUND", "这个价目项目已经不存在了。");
          }
          throw error;
        }
        logger.info?.(`管理员修改价目：id=${item.id}，账号=${session.username}`);
        return sendJson(res, config, 200, { item });
      }
      if (!store.deletePriceItem(id)) {
        throw new HttpError(404, "PRICE_ITEM_NOT_FOUND", "这个价目项目已经不存在了。");
      }
      logger.info?.(`管理员删除价目：id=${id}，账号=${session.username}`);
      return sendNoContent(res, config);
    }

    const adminPaymentMatch = pathname.match(/^\/api\/admin\/payment-codes\/([a-z]+)$/u);
    if (adminPaymentMatch) {
      const session = requireAdmin(req);
      if (method !== "PUT" && method !== "DELETE") {
        return methodNotAllowed(res, config, ["PUT", "DELETE"]);
      }
      requireCsrf(req, session);
      const provider = adminPaymentMatch[1];
      if (!PAYMENT_PROVIDERS.includes(provider)) {
        throw new HttpError(404, "PAYMENT_CODE_NOT_FOUND", "不支持这个收款渠道。");
      }
      if (method === "PUT") {
        const body = await readJsonBody(req, { limit: PAYMENT_IMAGE_BODY_LIMIT });
        const decoded = decodePaymentImage(body?.image);
        if (!decoded.ok) {
          throw new HttpError(422, "VALIDATION_ERROR", "请检查上传的收款码图片。", {
            fields: { image: decoded.error },
          });
        }
        const paymentCode = store.upsertPaymentCode(provider, decoded.value);
        logger.info?.(
          `管理员更新收款码：provider=${provider}，bytes=${decoded.value.byteSize}，账号=${session.username}`,
        );
        return sendJson(res, config, 200, { paymentCode });
      }
      if (!store.deletePaymentCode(provider)) {
        throw new HttpError(404, "PAYMENT_CODE_NOT_FOUND", "这张收款码尚未上传。");
      }
      logger.info?.(`管理员删除收款码：provider=${provider}，账号=${session.username}`);
      return sendNoContent(res, config);
    }

    // ---- Admin records API ------------------------------------------------
    if (pathname === "/api/admin/records") {
      const session = requireAdmin(req);
      if (method === "GET") {
        const raw = url.searchParams.get("q") || "";
        const query = normalizeQuery(raw);
        if ([...query].length > MAX_NAME_LENGTH) {
          throw new HttpError(400, "QUERY_TOO_LONG", `搜索内容最多 ${MAX_NAME_LENGTH} 个字。`);
        }
        const pageValue = Number(url.searchParams.get("page") || "1");
        const page = Number.isSafeInteger(pageValue) && pageValue > 0 ? pageValue : 1;
        return sendJson(res, config, 200, store.listRecords({ query, page, pageSize: 20 }));
      }
      if (method === "POST") {
        requireCsrf(req, session);
        const body = await readJsonBody(req);
        const checked = validateRecordInput(body, config.recordMode);
        if (!checked.ok) {
          throw new HttpError(422, "VALIDATION_ERROR", "请检查填写内容。", { fields: checked.errors });
        }
        let item;
        try {
          item = store.createRecord(checked.value);
        } catch (error) {
          if (error instanceof DuplicateNameError) return duplicateError(res, error);
          throw error;
        }
        logger.info?.(`管理员新增记录：id=${item.id}，账号=${session.username}`);
        return sendJson(res, config, 201, { item });
      }
      return methodNotAllowed(res, config, ["GET", "POST"]);
    }

    const recordMatch = pathname.match(/^\/api\/admin\/records\/([1-9]\d{0,15})$/u);
    if (recordMatch) {
      const session = requireAdmin(req);
      if (method !== "PUT" && method !== "DELETE") {
        return methodNotAllowed(res, config, ["PUT", "DELETE"]);
      }
      requireCsrf(req, session);
      const id = Number(recordMatch[1]);
      if (!Number.isSafeInteger(id)) throw new HttpError(404, "RECORD_NOT_FOUND", "这条记录不存在，可能已被删除。");
      if (method === "PUT") {
        const body = await readJsonBody(req);
        const current = store.getRecord(id);
        if (!current) {
          throw new HttpError(404, "RECORD_NOT_FOUND", "这条记录不存在，可能已被删除。");
        }
        // 旧版缓存页面的 PUT 可能不带 level：以当前等级为默认值，避免把 2 级意外降回 1 级。
        const checked = validateRecordInput(body, config.recordMode, { defaultLevel: current.level });
        if (!checked.ok) {
          throw new HttpError(422, "VALIDATION_ERROR", "请检查填写内容。", { fields: checked.errors });
        }
        let item;
        try {
          item = store.updateRecord(id, checked.value);
        } catch (error) {
          if (error instanceof DuplicateNameError) return duplicateError(res, error);
          if (error instanceof RecordNotFoundError) {
            throw new HttpError(404, "RECORD_NOT_FOUND", "这条记录不存在，可能已被删除。");
          }
          throw error;
        }
        logger.info?.(`管理员修改记录：id=${item.id}，账号=${session.username}`);
        return sendJson(res, config, 200, { item });
      }
      if (!store.deleteRecord(id)) {
        throw new HttpError(404, "RECORD_NOT_FOUND", "这条记录不存在，可能已被删除。");
      }
      logger.info?.(`管理员删除记录：id=${id}，账号=${session.username}`);
      return sendNoContent(res, config);
    }

    if (pathname.startsWith("/api/admin/")) {
      requireAdmin(req);
      throw new HttpError(404, "NOT_FOUND", "接口不存在。");
    }

    throw new HttpError(404, "NOT_FOUND", "页面不存在。");
  }

  const server = createServer(async (req, res) => {
    try {
      await handleRequest(req, res);
    } catch (error) {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if (error instanceof HttpError) {
        const payload = { error: { code: error.code, message: error.message, ...error.extra } };
        return sendJson(res, config, error.status, payload);
      }
      logger.error?.("处理请求时发生未预期的错误：", error);
      return sendJson(res, config, 500, {
        error: { code: "INTERNAL_ERROR", message: "服务器暂时出了点问题，请稍后再试。" },
      });
    }
  });
  server.headersTimeout = 15_000;
  server.requestTimeout = 15_000;
  server.keepAliveTimeout = 5_000;
  return server;
}
