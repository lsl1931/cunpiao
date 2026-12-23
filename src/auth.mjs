import {
  createHash,
  randomBytes,
  scrypt as scryptCallback,
  timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";

const scrypt = promisify(scryptCallback);
const SCRYPT_N = 32768;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEY_LENGTH = 64;
const SCRYPT_OPTIONS = {
  N: SCRYPT_N,
  r: SCRYPT_R,
  p: SCRYPT_P,
  maxmem: 64 * 1024 * 1024,
};

export function normalizeUsername(value) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

export function validateAdminCredentials(usernameValue, passwordValue) {
  const username = normalizeUsername(usernameValue);
  const password = typeof passwordValue === "string" ? passwordValue : "";
  if (!/^[a-z0-9][a-z0-9_.-]{2,31}$/u.test(username)) {
    return {
      ok: false,
      error: "管理员账号需为 3–32 位小写字母、数字、点、短横线或下划线。",
    };
  }
  const length = [...password].length;
  if (length < 10 || length > 128) {
    return { ok: false, error: "管理员密码需为 10–128 个字符。" };
  }
  return { ok: true, username, password };
}

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const derived = await scrypt(password, salt, SCRYPT_KEY_LENGTH, SCRYPT_OPTIONS);
  return [
    "scrypt",
    SCRYPT_N,
    SCRYPT_R,
    SCRYPT_P,
    salt.toString("base64url"),
    derived.toString("base64url"),
  ].join("$");
}

export async function verifyPassword(password, stored) {
  if (typeof password !== "string" || typeof stored !== "string") return false;
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const n = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  if (n !== SCRYPT_N || r !== SCRYPT_R || p !== SCRYPT_P) return false;
  try {
    const salt = Buffer.from(parts[4], "base64url");
    const expected = Buffer.from(parts[5], "base64url");
    if (salt.length < 16 || expected.length !== SCRYPT_KEY_LENGTH) return false;
    const actual = await scrypt(password, salt, expected.length, SCRYPT_OPTIONS);
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

/**
 * Runs the same expensive operation for an unknown username so that login
 * timing does not reveal whether an account exists.
 */
export async function burnPasswordCheck(password) {
  try {
    await scrypt(
      typeof password === "string" ? password : "",
      Buffer.alloc(16, 0),
      SCRYPT_KEY_LENGTH,
      SCRYPT_OPTIONS,
    );
  } catch {
    // The result is intentionally discarded.
  }
  return false;
}

export function createOpaqueToken() {
  return randomBytes(32).toString("base64url");
}

export function hashToken(token) {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function safeEqualText(left, right) {
  if (typeof left !== "string" || typeof right !== "string") return false;
  const a = Buffer.from(left, "utf8");
  const b = Buffer.from(right, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Small in-memory limiter for failed admin logins. Keys combine the client
 * address and submitted username so one visitor cannot lock out everyone.
 */
export class LoginRateLimiter {
  constructor({ maxFailures = 5, windowMs = 10 * 60_000, lockMs = 10 * 60_000 } = {}) {
    this.maxFailures = maxFailures;
    this.windowMs = windowMs;
    this.lockMs = lockMs;
    this.entries = new Map();
  }

  check(key, now = Date.now()) {
    const entry = this.entries.get(key);
    if (!entry) return { allowed: true };
    if (entry.blockedUntil > now) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((entry.blockedUntil - now) / 1000)),
      };
    }
    entry.failures = entry.failures.filter((time) => now - time < this.windowMs);
    if (entry.failures.length === 0) {
      this.entries.delete(key);
    }
    return { allowed: true };
  }

  fail(key, now = Date.now()) {
    let entry = this.entries.get(key);
    if (!entry) {
      entry = { failures: [], blockedUntil: 0 };
      this.entries.set(key, entry);
    }
    entry.failures = entry.failures.filter((time) => now - time < this.windowMs);
    entry.failures.push(now);
    if (entry.failures.length >= this.maxFailures) {
      entry.blockedUntil = now + this.lockMs;
      entry.failures = [];
    }
    if (this.entries.size > 5000) this.cleanup(now);
  }

  succeed(key) {
    this.entries.delete(key);
  }

  cleanup(now = Date.now()) {
    for (const [key, entry] of this.entries) {
      const recentlyFailed = entry.failures.some((time) => now - time < this.windowMs);
      if (entry.blockedUntil <= now && !recentlyFailed) this.entries.delete(key);
    }
  }
}
