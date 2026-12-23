import { existsSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_SITE_ID, RECORD_MODES, getSiteProfile } from "./site-profiles.mjs";

export const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function parseInteger(value, name, { min, max, fallback }) {
  if (value === undefined || value === null || value === "") return fallback;
  if (!/^\d+$/u.test(String(value).trim())) {
    throw new Error(`${name} 必须是整数。`);
  }
  const parsed = Number.parseInt(String(value).trim(), 10);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${name} 必须在 ${min} 到 ${max} 之间。`);
  }
  return parsed;
}

function parseBoolean(value, name, fallback) {
  if (value === undefined || value === null || value === "") return fallback;
  const normalized = String(value).trim().toLowerCase();
  if (["true", "1", "yes", "on"].includes(normalized)) return true;
  if (["false", "0", "no", "off"].includes(normalized)) return false;
  throw new Error(`${name} 只能是 true 或 false。`);
}

export function resolvePublicDir(siteId, explicitPublicDir) {
  if (explicitPublicDir) {
    return isAbsolute(explicitPublicDir) ? explicitPublicDir : resolve(ROOT_DIR, explicitPublicDir);
  }
  const sitePublic = resolve(ROOT_DIR, "sites", siteId, "public");
  if (existsSync(sitePublic)) return sitePublic;
  // 发布包内把目标站点前端放在根目录 public/，sites/<id>/ 下只保留配置文件。
  return resolve(ROOT_DIR, "public");
}

export function loadConfig(env = process.env) {
  const siteId = String(env.SITE_ID || DEFAULT_SITE_ID).trim().toLowerCase();
  const profile = getSiteProfile(siteId);
  const recordMode = String(env.RECORD_MODE || profile.recordMode).trim();
  if (!RECORD_MODES.includes(recordMode)) {
    throw new Error(`RECORD_MODE 只能是 ${RECORD_MODES.join(" / ")}，收到：${recordMode}。`);
  }

  const production = String(env.NODE_ENV || "").toLowerCase() === "production";
  const fallbackPort = production ? (profile.prodPort || 3000) : profile.localPort;
  const port = parseInteger(env.PORT, "PORT", { min: 1, max: 65535, fallback: fallbackPort });
  const host = String(env.HOST || "0.0.0.0").trim();
  const dbValue = String(env.DB_PATH || `storage/${siteId}.sqlite3`).trim();
  const dbPath = dbValue === ":memory:" ? dbValue : (isAbsolute(dbValue) ? dbValue : resolve(ROOT_DIR, dbValue));
  const publicDir = resolvePublicDir(siteId, env.PUBLIC_DIR);
  const cookieSecure = parseBoolean(env.COOKIE_SECURE, "COOKIE_SECURE", production);
  const trustProxy = parseBoolean(env.TRUST_PROXY, "TRUST_PROXY", false);
  const adminLocalOnly = parseBoolean(env.ADMIN_LOCAL_ONLY, "ADMIN_LOCAL_ONLY", false);
  const sessionTtlHours = parseInteger(env.SESSION_TTL_HOURS, "SESSION_TTL_HOURS", {
    min: 1,
    max: 168,
    fallback: 12,
  });
  return {
    siteId: profile.siteId,
    siteName: profile.siteName,
    recordMode,
    publicDir,
    port,
    host,
    dbPath,
    production,
    cookieSecure,
    trustProxy,
    adminLocalOnly,
    sessionTtlMs: sessionTtlHours * 60 * 60 * 1000,
    sessionCookieName: "cunpiao_admin_session",
    adminUsername: String(env.ADMIN_USERNAME || "admin").trim().toLowerCase(),
    adminPassword: typeof env.ADMIN_PASSWORD === "string" ? env.ADMIN_PASSWORD : "",
  };
}
