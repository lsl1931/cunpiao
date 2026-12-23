import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  DEFAULT_RECORD_LEVEL,
  EFFECT_LEVELS,
  MAX_EFFECT_GIF_BYTES,
  nameKey,
  normalizeQuery,
} from "./validation.mjs";

export class DuplicateNameError extends Error {
  constructor(existing) {
    super("DUPLICATE_NAME");
    this.name = "DuplicateNameError";
    this.existing = existing;
  }
}

export class RecordNotFoundError extends Error {
  constructor() {
    super("RECORD_NOT_FOUND");
    this.name = "RecordNotFoundError";
  }
}

export class PriceItemNotFoundError extends Error {
  constructor() {
    super("PRICE_ITEM_NOT_FOUND");
    this.name = "PriceItemNotFoundError";
  }
}

export class InvalidPriceOrderError extends Error {
  constructor() {
    super("INVALID_PRICE_ORDER");
    this.name = "InvalidPriceOrderError";
  }
}

export const PAYMENT_PROVIDERS = ["wechat", "alipay"];
export const CURRENT_SCHEMA_VERSION = 5;

function tableExists(db, tableName) {
  return Boolean(
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(tableName),
  );
}

function tableColumns(db, tableName) {
  return db.prepare(`PRAGMA table_info(${tableName})`).all().map((row) => row.name);
}

function isUniqueConstraint(error) {
  return (
    error?.code === "ERR_SQLITE_ERROR" &&
    (error.errcode === 2067 || String(error.message).includes("UNIQUE constraint failed"))
  );
}

function nowIso() {
  return new Date().toISOString();
}

/**
 * All persistent state lives in this store. Synchronous SQLite calls keep
 * each small record mutation atomic within the single Node process.
 */
export class TicketStore {
  constructor(filePath, options = {}) {
    if (filePath !== ":memory:") mkdirSync(dirname(filePath), { recursive: true });
    this.expectedSiteId = options.siteId ? String(options.siteId).trim() : null;
    this.recordMode = options.recordMode || (this.expectedSiteId === "cuowen" ? "extended" : "simple");
    this.extendedRecords = this.recordMode === "extended";
    this.db = new DatabaseSync(filePath);
    this.db.exec("PRAGMA foreign_keys = ON");
    this.db.exec("PRAGMA busy_timeout = 5000");
    if (filePath !== ":memory:") this.db.exec("PRAGMA journal_mode = WAL");
    try {
      this.migrate();
    } catch (error) {
      try { this.db.close(); } catch { /* 忽略关闭异常，保留原始错误 */ }
      throw error;
    }
  }

  /**
   * 统一数据库结构（user_version = 5）：
   * - records 具备 number(可空/可负有符号范围)、tag、detail、level(展示等级 1/2) 列；
   *   simple 站点通过 recordMode 校验保证 number 为非负整数且 tag/detail 恒为空串。
   * - level_effects 保存各等级特效（目前仅 2 级可上传 GIF 动画），BLOB 随备份迁移。
   * - site_meta 表记录数据库归属（site_id），启动时与期望 siteId 严格核对，防串库。
   * - 兼容旧库就地升级：v1（小八早期无内容表）、v2（林浩铭纯数字库，或错吻早期带标签库）、
   *   v3（错吻夜蝶库）、v4（统一平台初版）均在保留记录、管理员、会话、价目与收款码的前提下原子迁移到 v5。
   */
  migrate() {
    const { user_version: version } = this.db.prepare("PRAGMA user_version").get();
    if (version > CURRENT_SCHEMA_VERSION) {
      throw new Error(
        `数据库版本 ${version} 比当前程序更新（当前最高支持 ${CURRENT_SCHEMA_VERSION}），请升级程序后再启动。`,
      );
    }

    if (!tableExists(this.db, "records")) {
      if (version !== 0) {
        throw new Error(`数据库结构异常：user_version=${version} 但缺少 records 表，请检查数据库文件或备份。`);
      }
      this.db.exec(`
        BEGIN IMMEDIATE;
        ${this.baseTablesSql()}
        ${this.recordsTableSql()}
        ${this.contentTablesSql()}
        ${this.levelEffectsTableSql()}
        ${this.siteMetaTableSql()}
        PRAGMA user_version = ${CURRENT_SCHEMA_VERSION};
        COMMIT;
      `);
      if (this.expectedSiteId) this.writeSiteId(this.expectedSiteId);
      return;
    }

    const storedSiteId = this.readSiteId();
    if (storedSiteId && this.expectedSiteId && storedSiteId !== this.expectedSiteId) {
      throw new Error(
        `数据库站点身份不匹配：该数据库属于「${storedSiteId}」，当前程序以「${this.expectedSiteId}」配置启动。已拒绝启动以防串库，请检查 DB_PATH 或 Docker 数据卷。`,
      );
    }

    if (version < CURRENT_SCHEMA_VERSION) {
      const columns = tableColumns(this.db, "records");
      const hasTagDetail = columns.includes("tag") && columns.includes("detail");
      const legacyPreV4 = version < 4;
      // v1–v3 没有 site_meta，按旧表是否已有 tag/detail 推断归属；
      // v4 起两站表结构一致，必须以已写入的 site_meta 为准，不再用列结构猜站点。
      const originSiteId = legacyPreV4 ? (hasTagDetail ? "cuowen" : "lin-haoming") : (storedSiteId || this.expectedSiteId || "lin-haoming");

      if (!storedSiteId && this.expectedSiteId && originSiteId !== this.expectedSiteId) {
        const originLabel = originSiteId === "cuowen" ? "错吻（含标签/附注列）" : "林浩铭（纯数字列）";
        throw new Error(
          `数据库归属检查未通过：该旧版数据库结构属于${originLabel}，而当前以「${this.expectedSiteId}」站点配置启动。已拒绝迁移以防串库，请先核对数据库路径或备份来源。`,
        );
      }

      const siteIdToWrite = storedSiteId || this.expectedSiteId || originSiteId;
      this.db.exec("BEGIN IMMEDIATE");
      try {
        this.db.exec(`
          ${this.baseTablesSql()}
          ${this.contentTablesSql()}
          ${this.levelEffectsTableSql()}
          ${this.siteMetaTableSql()}
        `);
        if (!columns.includes("tag") || !columns.includes("detail")) {
          this.db.exec(`
            ALTER TABLE records RENAME TO records_legacy_migrate;
            ${this.recordsTableSql()}
            INSERT INTO records (id, name, name_key, number, tag, detail, level, created_at, updated_at)
              SELECT id, name, name_key, number, '', '', 1, created_at, updated_at FROM records_legacy_migrate;
            DROP TABLE records_legacy_migrate;
          `);
        } else if (!columns.includes("level")) {
          this.db.exec("ALTER TABLE records ADD COLUMN level INTEGER NOT NULL DEFAULT 1 CHECK (level IN (1,2));");
        }
        this.db.exec(`PRAGMA user_version = ${CURRENT_SCHEMA_VERSION};`);
        this.db
          .prepare("INSERT INTO site_meta (key, value) VALUES ('site_id', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
          .run(siteIdToWrite);
        this.db.exec("COMMIT");
      } catch (error) {
        try { this.db.exec("ROLLBACK"); } catch { /* 保留原始异常 */ }
        throw error;
      }
      return;
    }

    // 已是当前版本：若此前未盖章（例如脚本不带 siteId 打开过）而本次显式指定了站点，则补盖站点标记。
    this.db.exec(this.siteMetaTableSql());
    if (!storedSiteId && this.expectedSiteId) {
      this.writeSiteId(this.expectedSiteId);
    }
  }

  readSiteId() {
    if (!tableExists(this.db, "site_meta")) return null;
    const row = this.db.prepare("SELECT value FROM site_meta WHERE key = 'site_id'").get();
    return row && row.value ? String(row.value) : null;
  }

  writeSiteId(siteId) {
    this.db.exec(this.siteMetaTableSql());
    this.db
      .prepare("INSERT INTO site_meta (key, value) VALUES ('site_id', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(siteId);
  }

  baseTablesSql() {
    return `
      CREATE TABLE IF NOT EXISTS admins (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        admin_id INTEGER NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
        csrf_token TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS sessions_expires_at ON sessions(expires_at);
    `;
  }

  recordsTableSql() {
    return `
      CREATE TABLE records (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 40),
        name_key TEXT NOT NULL UNIQUE CHECK (length(name_key) BETWEEN 1 AND 40),
        level INTEGER NOT NULL DEFAULT 1 CHECK (level IN (1,2)),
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
    `;
  }

  siteMetaTableSql() {
    return `
      CREATE TABLE IF NOT EXISTS site_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `;
  }

  contentTablesSql() {
    return `
      CREATE TABLE IF NOT EXISTS price_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 40),
        price_text TEXT NOT NULL CHECK (length(trim(price_text)) BETWEEN 1 AND 30),
        note TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 80),
        sort_order INTEGER NOT NULL CHECK (sort_order >= 0),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS price_items_sort_order ON price_items(sort_order, id);
      CREATE TABLE IF NOT EXISTS payment_codes (
        provider TEXT PRIMARY KEY CHECK (provider IN ('wechat', 'alipay')),
        mime TEXT NOT NULL CHECK (mime IN ('image/png', 'image/jpeg', 'image/webp')),
        image BLOB NOT NULL CHECK (length(image) BETWEEN 1 AND 3145728),
        byte_size INTEGER NOT NULL CHECK (byte_size BETWEEN 1 AND 3145728),
        sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
        updated_at TEXT NOT NULL
      );
    `;
  }

  levelEffectsTableSql() {
    return `
      CREATE TABLE IF NOT EXISTS level_effects (
        level INTEGER PRIMARY KEY CHECK (level IN (1,2)),
        mime TEXT NOT NULL CHECK (mime = 'image/gif'),
        image BLOB NOT NULL CHECK (length(image) BETWEEN 1 AND ${MAX_EFFECT_GIF_BYTES}),
        byte_size INTEGER NOT NULL CHECK (byte_size BETWEEN 1 AND ${MAX_EFFECT_GIF_BYTES}),
        sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
        updated_at TEXT NOT NULL
      );
    `;
  }

  close() {
    this.db.close();
  }

  // ---- Administrators and sessions -------------------------------------

  adminCount() {
    return Number(this.db.prepare("SELECT count(*) AS total FROM admins").get().total);
  }

  getAdminByUsername(username) {
    return this.db
      .prepare("SELECT id, username, password_hash AS passwordHash, created_at AS createdAt FROM admins WHERE username = ?")
      .get(username) ?? null;
  }

  getAdminById(id) {
    return this.db
      .prepare("SELECT id, username, created_at AS createdAt FROM admins WHERE id = ?")
      .get(id) ?? null;
  }

  createAdmin(username, passwordHash) {
    const createdAt = nowIso();
    const result = this.db
      .prepare("INSERT INTO admins (username, password_hash, created_at) VALUES (?, ?, ?)")
      .run(username, passwordHash, createdAt);
    return this.getAdminById(Number(result.lastInsertRowid));
  }

  updateAdminPassword(adminId, passwordHash) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = this.db
        .prepare("UPDATE admins SET password_hash = ? WHERE id = ?")
        .run(passwordHash, adminId);
      this.db.prepare("DELETE FROM sessions WHERE admin_id = ?").run(adminId);
      this.db.exec("COMMIT");
      return result.changes > 0;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  createSession({ adminId, tokenHash, csrfToken, createdAt, expiresAt }) {
    this.deleteExpiredSessions(createdAt);
    this.db
      .prepare(
        "INSERT INTO sessions (token_hash, admin_id, csrf_token, created_at, expires_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(tokenHash, adminId, csrfToken, createdAt, expiresAt);
  }

  getSession(tokenHash, now = Date.now()) {
    const session = this.db
      .prepare(
        `SELECT s.admin_id AS adminId, s.csrf_token AS csrfToken, s.expires_at AS expiresAt,
                a.username AS username
         FROM sessions s JOIN admins a ON a.id = s.admin_id
         WHERE s.token_hash = ?`,
      )
      .get(tokenHash);
    if (!session) return null;
    if (Number(session.expiresAt) <= now) {
      this.deleteSession(tokenHash);
      return null;
    }
    return session;
  }

  deleteSession(tokenHash) {
    this.db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(tokenHash);
  }

  deleteExpiredSessions(now = Date.now()) {
    this.db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(now);
  }

  // ---- Public and admin record operations --------------------------------

  searchPublic(query, { limit = 20 } = {}) {
    const key = normalizeQuery(query);
    if (!key) return { query: "", results: [], total: 0, limited: false };
    const total = Number(
      this.db.prepare("SELECT count(*) AS total FROM records WHERE instr(name_key, ?) > 0").get(key).total,
    );
    const rows = this.db
      .prepare(
        `SELECT name, number, tag, detail, level
         FROM records
         WHERE instr(name_key, ?) > 0
         ORDER BY CASE WHEN name_key = ? THEN 0 WHEN instr(name_key, ?) = 1 THEN 1 ELSE 2 END,
                  name_key ASC, id ASC
         LIMIT ?`,
      )
      .all(key, key, key, limit + 1);
    const limited = rows.length > limit;
    return {
      query: key,
      results: (limited ? rows.slice(0, limit) : rows).map((row) => this.formatPublicRow(row)),
      total,
      limited,
    };
  }

  formatPublicRow(row) {
    const number = row.number === null ? null : Number(row.number);
    const level = Number(row.level ?? DEFAULT_RECORD_LEVEL);
    if (this.extendedRecords) {
      return { name: row.name, number, tag: row.tag ?? "", detail: row.detail ?? "", level };
    }
    return { name: row.name, number, level };
  }

  formatAdminRow(row) {
    if (!row) return null;
    const base = {
      id: Number(row.id),
      name: row.name,
      number: row.number === null ? null : Number(row.number),
      level: Number(row.level ?? DEFAULT_RECORD_LEVEL),
    };
    if (this.extendedRecords) {
      base.tag = row.tag ?? "";
      base.detail = row.detail ?? "";
    }
    if (row.createdAt !== undefined) {
      base.createdAt = row.createdAt;
      base.updatedAt = row.updatedAt;
    }
    return base;
  }

  listRecords({ query = "", page = 1, pageSize = 20 } = {}) {
    const key = normalizeQuery(query);
    const safePage = Number.isInteger(page) && page > 0 ? page : 1;
    const safeSize = Number.isInteger(pageSize) && pageSize > 0 ? Math.min(pageSize, 100) : 20;
    const where = key ? "WHERE instr(name_key, ?) > 0" : "";
    const countArgs = key ? [key] : [];
    const total = Number(
      this.db.prepare(`SELECT count(*) AS total FROM records ${where}`).get(...countArgs).total,
    );
    const rows = this.db
      .prepare(
        `SELECT id, name, number, tag, detail, level, created_at AS createdAt, updated_at AS updatedAt
         FROM records ${where}
         ORDER BY updated_at DESC, id DESC
         LIMIT ? OFFSET ?`,
      )
      .all(...countArgs, safeSize, (safePage - 1) * safeSize);
    return {
      items: rows.map((row) => this.formatAdminRow(row)),
      total,
      page: safePage,
      pageSize: safeSize,
      totalPages: Math.max(1, Math.ceil(total / safeSize)),
    };
  }

  getRecord(id) {
    const row = this.db
      .prepare(
        "SELECT id, name, number, tag, detail, level, created_at AS createdAt, updated_at AS updatedAt FROM records WHERE id = ?",
      )
      .get(id);
    return this.formatAdminRow(row);
  }

  getRecordByKey(key) {
    const row = this.db
      .prepare("SELECT id, name, number, tag, detail, level FROM records WHERE name_key = ?")
      .get(key);
    return this.formatAdminRow(row);
  }

  createRecord({ name, number, tag = "", detail = "", level = DEFAULT_RECORD_LEVEL }) {
    const key = nameKey(name);
    const existing = this.getRecordByKey(key);
    if (existing) throw new DuplicateNameError(existing);
    const storedTag = this.extendedRecords ? tag : "";
    const storedDetail = this.extendedRecords ? detail : "";
    const storedLevel = level ?? DEFAULT_RECORD_LEVEL;
    const timestamp = nowIso();
    let result;
    try {
      result = this.db
        .prepare(
          "INSERT INTO records (name, name_key, number, tag, detail, level, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(name, key, number, storedTag, storedDetail, storedLevel, timestamp, timestamp);
    } catch (error) {
      if (isUniqueConstraint(error)) {
        throw new DuplicateNameError(this.getRecordByKey(key));
      }
      throw error;
    }
    return this.getRecord(Number(result.lastInsertRowid));
  }

  updateRecord(id, { name, number, tag = "", detail = "", level }) {
    const current = this.getRecord(id);
    if (!current) throw new RecordNotFoundError();
    const key = nameKey(name);
    const sameKey = this.getRecordByKey(key);
    if (sameKey && sameKey.id !== id) throw new DuplicateNameError(sameKey);
    const storedTag = this.extendedRecords ? tag : "";
    const storedDetail = this.extendedRecords ? detail : "";
    const storedLevel = level === undefined ? current.level : level;
    try {
      this.db
        .prepare(
          "UPDATE records SET name = ?, name_key = ?, number = ?, tag = ?, detail = ?, level = ?, updated_at = ? WHERE id = ?",
        )
        .run(name, key, number, storedTag, storedDetail, storedLevel, nowIso(), id);
    } catch (error) {
      if (isUniqueConstraint(error)) {
        throw new DuplicateNameError(this.getRecordByKey(key));
      }
      throw error;
    }
    return this.getRecord(id);
  }

  deleteRecord(id) {
    const result = this.db.prepare("DELETE FROM records WHERE id = ?").run(id);
    return result.changes > 0;
  }

  // ---- Price list --------------------------------------------------------

  listPriceItems() {
    return this.db
      .prepare(
        `SELECT id, name, price_text AS price, note, sort_order AS sortOrder,
                created_at AS createdAt, updated_at AS updatedAt
         FROM price_items
         ORDER BY sort_order ASC, id ASC`,
      )
      .all()
      .map((row) => ({
        id: Number(row.id),
        name: row.name,
        price: row.price,
        note: row.note,
        sortOrder: Number(row.sortOrder),
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      }));
  }

  getPriceItem(id) {
    const row = this.db
      .prepare(
        `SELECT id, name, price_text AS price, note, sort_order AS sortOrder,
                created_at AS createdAt, updated_at AS updatedAt
         FROM price_items WHERE id = ?`,
      )
      .get(id);
    if (!row) return null;
    return {
      id: Number(row.id),
      name: row.name,
      price: row.price,
      note: row.note,
      sortOrder: Number(row.sortOrder),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  createPriceItem({ name, price, note }) {
    const timestamp = nowIso();
    this.db.exec("BEGIN IMMEDIATE");
    let result;
    try {
      const next = Number(
        this.db.prepare("SELECT COALESCE(MAX(sort_order), -1) + 1 AS next FROM price_items").get().next,
      );
      result = this.db
        .prepare(
          `INSERT INTO price_items (name, price_text, note, sort_order, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(name, price, note, next, timestamp, timestamp);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return this.getPriceItem(Number(result.lastInsertRowid));
  }

  updatePriceItem(id, { name, price, note }) {
    const current = this.getPriceItem(id);
    if (!current) throw new PriceItemNotFoundError();
    this.db
      .prepare(
        `UPDATE price_items
         SET name = ?, price_text = ?, note = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(name, price, note, nowIso(), id);
    return this.getPriceItem(id);
  }

  deletePriceItem(id) {
    return this.db.prepare("DELETE FROM price_items WHERE id = ?").run(id).changes > 0;
  }

  reorderPriceItems(ids) {
    if (!Array.isArray(ids)) throw new InvalidPriceOrderError();
    const current = this.listPriceItems().map((item) => item.id);
    const unique = new Set(ids);
    if (
      ids.length !== current.length ||
      unique.size !== ids.length ||
      ids.some((id) => !Number.isSafeInteger(id) || id <= 0) ||
      current.some((id) => !unique.has(id))
    ) {
      throw new InvalidPriceOrderError();
    }
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const update = this.db.prepare("UPDATE price_items SET sort_order = ? WHERE id = ?");
      ids.forEach((id, index) => update.run(index, id));
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return this.listPriceItems();
  }

  // ---- Payment QR codes --------------------------------------------------

  listPaymentCodes() {
    const result = {};
    for (const provider of PAYMENT_PROVIDERS) {
      result[provider] = { available: false, version: null, updatedAt: null, mime: null, byteSize: 0 };
    }
    const rows = this.db
      .prepare("SELECT provider, mime, byte_size AS byteSize, sha256, updated_at AS updatedAt FROM payment_codes")
      .all();
    for (const row of rows) {
      if (!(row.provider in result)) continue;
      result[row.provider] = {
        available: true,
        version: row.sha256.slice(0, 16),
        updatedAt: row.updatedAt,
        mime: row.mime,
        byteSize: Number(row.byteSize),
      };
    }
    return result;
  }

  getPaymentCode(provider) {
    if (!PAYMENT_PROVIDERS.includes(provider)) return null;
    const row = this.db
      .prepare(
        `SELECT provider, mime, image, byte_size AS byteSize, sha256, updated_at AS updatedAt
         FROM payment_codes WHERE provider = ?`,
      )
      .get(provider);
    if (!row) return null;
    return {
      provider: row.provider,
      mime: row.mime,
      image: Buffer.from(row.image),
      byteSize: Number(row.byteSize),
      sha256: row.sha256,
      updatedAt: row.updatedAt,
    };
  }

  upsertPaymentCode(provider, { mime, image, sha256 }) {
    if (!PAYMENT_PROVIDERS.includes(provider)) throw new RangeError("INVALID_PAYMENT_PROVIDER");
    this.db
      .prepare(
        `INSERT INTO payment_codes (provider, mime, image, byte_size, sha256, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(provider) DO UPDATE SET
           mime = excluded.mime,
           image = excluded.image,
           byte_size = excluded.byte_size,
           sha256 = excluded.sha256,
           updated_at = excluded.updated_at`,
      )
      .run(provider, mime, image, image.length, sha256, nowIso());
    return this.listPaymentCodes()[provider];
  }

  deletePaymentCode(provider) {
    if (!PAYMENT_PROVIDERS.includes(provider)) return false;
    return this.db.prepare("DELETE FROM payment_codes WHERE provider = ?").run(provider).changes > 0;
  }

  // ---- Level effects (GIF animations by display level) -------------------

  listLevelEffects() {
    const result = {};
    for (const level of EFFECT_LEVELS) {
      result[level] = { available: false, version: null, updatedAt: null, mime: null, byteSize: 0 };
    }
    const rows = this.db
      .prepare("SELECT level, mime, byte_size AS byteSize, sha256, updated_at AS updatedAt FROM level_effects")
      .all();
    for (const row of rows) {
      const level = Number(row.level);
      if (!(level in result)) continue;
      result[level] = {
        available: true,
        version: row.sha256.slice(0, 16),
        updatedAt: row.updatedAt,
        mime: row.mime,
        byteSize: Number(row.byteSize),
      };
    }
    return result;
  }

  getLevelEffect(level) {
    const numericLevel = Number(level);
    if (!EFFECT_LEVELS.includes(numericLevel)) return null;
    const row = this.db
      .prepare(
        `SELECT level, mime, image, byte_size AS byteSize, sha256, updated_at AS updatedAt
         FROM level_effects WHERE level = ?`,
      )
      .get(numericLevel);
    if (!row) return null;
    return {
      level: Number(row.level),
      mime: row.mime,
      image: Buffer.from(row.image),
      byteSize: Number(row.byteSize),
      sha256: row.sha256,
      updatedAt: row.updatedAt,
    };
  }

  upsertLevelEffect(level, { mime, image, sha256 }) {
    const numericLevel = Number(level);
    if (!EFFECT_LEVELS.includes(numericLevel)) throw new RangeError("INVALID_LEVEL_EFFECT");
    this.db
      .prepare(
        `INSERT INTO level_effects (level, mime, image, byte_size, sha256, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(level) DO UPDATE SET
           mime = excluded.mime,
           image = excluded.image,
           byte_size = excluded.byte_size,
           sha256 = excluded.sha256,
           updated_at = excluded.updated_at`,
      )
      .run(numericLevel, mime, image, image.length, sha256, nowIso());
    return this.listLevelEffects()[numericLevel];
  }

  deleteLevelEffect(level) {
    const numericLevel = Number(level);
    if (!EFFECT_LEVELS.includes(numericLevel)) return false;
    return this.db.prepare("DELETE FROM level_effects WHERE level = ?").run(numericLevel).changes > 0;
  }
}
