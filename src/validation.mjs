import { createHash } from "node:crypto";

export const MAX_NAME_LENGTH = 40;
export const MAX_NUMBER = 999_999_999_999;
export const MAX_TAG_LENGTH = 12;
export const MAX_DETAIL_LENGTH = 160;
export const MAX_PRICE_NAME_LENGTH = 40;
export const MAX_PRICE_TEXT_LENGTH = 30;
export const MAX_PRICE_NOTE_LENGTH = 80;
export const MAX_PAYMENT_IMAGE_BYTES = 3 * 1024 * 1024;
export const RECORD_LEVELS = Object.freeze([1, 2]);
export const DEFAULT_RECORD_LEVEL = 1;
export const EFFECT_LEVELS = Object.freeze([2]);
export const MAX_EFFECT_GIF_BYTES = 10 * 1024 * 1024;

/**
 * Display form of a name: Unicode NFC, outer whitespace removed, inner
 * whitespace collapsed. The original spreadsheet is never modified.
 */
export function normalizeName(value) {
  if (typeof value !== "string") return "";
  return value
    .normalize("NFC")
    .replace(/[\u0000-\u001f\u007f]/gu, " ")
    .trim()
    .replace(/\s+/gu, " ");
}

/** The one-to-one lookup key used by both the public site and the admin. */
export function nameKey(value) {
  return normalizeName(value).toLowerCase();
}

export function normalizeQuery(value) {
  if (typeof value !== "string") return "";
  return value
    .normalize("NFC")
    .replace(/[\u0000-\u001f\u007f]/gu, " ")
    .trim()
    .replace(/\s+/gu, " ")
    .toLowerCase();
}

export function validateName(value) {
  if (typeof value !== "string") {
    return { ok: false, error: "请输入姓名。" };
  }
  const name = normalizeName(value);
  const length = [...name].length;
  if (length === 0) return { ok: false, error: "请输入姓名。" };
  if (length > MAX_NAME_LENGTH) {
    return { ok: false, error: `姓名最多 ${MAX_NAME_LENGTH} 个字。` };
  }
  return { ok: true, value: name };
}

/**
 * 主站（simple 模式）数字规则：非负整数（0–999,999,999,999），必填。
 */
export function parseNumber(value) {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || !Number.isInteger(value) || value < 0) {
      return { ok: false, error: "数字只能是非负整数，不能带小数点或负号。" };
    }
    if (!Number.isSafeInteger(value) || value > MAX_NUMBER) {
      return { ok: false, error: "数字太大，请检查是否输入正确。" };
    }
    return { ok: true, value: value === 0 ? 0 : value };
  }
  if (typeof value === "string") {
    const text = value.normalize("NFKC").trim().replace(/[,，\s_]/gu, "");
    if (text === "") return { ok: false, error: "请输入数字。" };
    if (!/^\d+$/u.test(text)) {
      return { ok: false, error: "数字只能是非负整数，不能带小数点或负号。" };
    }
    const big = BigInt(text);
    if (big > BigInt(MAX_NUMBER)) {
      return { ok: false, error: "数字太大，请检查是否输入正确。" };
    }
    return { ok: true, value: Number(big) };
  }
  return { ok: false, error: "请输入数字。" };
}

/**
 * 副站（extended 模式）有符号整数解析：允许负号和全角负号。
 */
export function parseSignedNumber(value) {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || !Number.isInteger(value)) {
      return { ok: false, error: "存票数字必须是整数，可带负号，不能有小数点。" };
    }
    if (!Number.isSafeInteger(value) || Math.abs(value) > MAX_NUMBER) {
      return { ok: false, error: "数字太大，请检查是否输入正确。" };
    }
    return { ok: true, value: value === 0 ? 0 : value };
  }
  if (typeof value === "string") {
    const text = value
      .normalize("NFKC")
      .replace(/[−–—]/gu, "-")
      .trim()
      .replace(/[,，\s_]/gu, "");
    if (text === "") return { ok: false, error: "请输入数字。" };
    if (!/^-?\d+$/u.test(text)) {
      return { ok: false, error: "存票数字必须是整数，可带负号，不能有小数点。" };
    }
    const big = BigInt(text);
    if (big > BigInt(MAX_NUMBER) || big < -BigInt(MAX_NUMBER)) {
      return { ok: false, error: "数字太大，请检查是否输入正确。" };
    }
    const parsed = Number(big);
    return { ok: true, value: parsed === 0 ? 0 : parsed };
  }
  return { ok: false, error: "请输入数字。" };
}

export function parseOptionalNumber(value) {
  if (value === null || value === undefined) return { ok: true, value: null };
  if (typeof value === "string" && value.trim() === "") return { ok: true, value: null };
  return parseSignedNumber(value);
}

function normalizeShortText(value, maxLength, label) {
  if (value === null || value === undefined) return { ok: true, value: "" };
  if (typeof value !== "string") return { ok: false, error: `${label}格式不正确。` };
  const text = value
    .normalize("NFC")
    .replace(/[\u0000-\u001f\u007f]/gu, " ")
    .trim()
    .replace(/\s+/gu, " ");
  if ([...text].length > maxLength) {
    return { ok: false, error: `${label}最多 ${maxLength} 个字。` };
  }
  return { ok: true, value: text };
}

export function validateTag(value) {
  return normalizeShortText(value, MAX_TAG_LENGTH, "标签");
}

export function validateDetail(value) {
  return normalizeShortText(value, MAX_DETAIL_LENGTH, "备注");
}

/**
 * 展示等级：1 级普通（默认，无特效）；2 级带特效动画。
 * 缺省/空串取 fallback（新建默认 1、编辑默认沿用当前等级），其余只接受 1 或 2。
 */
export function validateLevel(value, fallback = DEFAULT_RECORD_LEVEL) {
  if (!RECORD_LEVELS.includes(fallback)) {
    throw new Error(`未知默认等级：${fallback}`);
  }
  if (value === undefined || value === null || value === "") {
    return { ok: true, value: fallback };
  }
  let parsed;
  if (typeof value === "number") {
    parsed = value;
  } else if (typeof value === "string" && /^[12]$/u.test(value.trim())) {
    parsed = Number(value.trim());
  } else {
    return { ok: false, error: "等级只能是 1 级或 2 级。" };
  }
  if (!RECORD_LEVELS.includes(parsed)) {
    return { ok: false, error: "等级只能是 1 级或 2 级。" };
  }
  return { ok: true, value: parsed };
}

/**
 * 统一记录输入校验，按站点字段模式分流：
 * - simple（默认，主站林浩铭）：姓名 + 必填非负整数，返回 { name, number, level }。
 * - extended（副站错吻）：姓名 + 可空有符号数字 + 标签 + 附注（无数字时附注必填），返回含 level。
 * options.defaultLevel 用于编辑时：请求未带 level 则保留原等级。
 */
export function validateRecordInput(payload, mode = "simple", options = {}) {
  const source = payload && typeof payload === "object" && !Array.isArray(payload)
    ? payload
    : {};
  const name = validateName(source.name);
  const level = validateLevel(source.level, options?.defaultLevel ?? DEFAULT_RECORD_LEVEL);

  if (mode === "extended") {
    const number = parseOptionalNumber(source.number);
    const tag = validateTag(source.tag);
    const detail = validateDetail(source.detail);
    const errors = {};
    if (!name.ok) errors.name = name.error;
    if (!number.ok) errors.number = number.error;
    if (!tag.ok) errors.tag = tag.error;
    if (!detail.ok) errors.detail = detail.error;
    if (!level.ok) errors.level = level.error;
    if (number.ok && detail.ok && number.value === null && detail.value === "") {
      errors.detail = "没有存票数字时，请填写备注或状态，例如：插/反（1）。";
    }
    if (Object.keys(errors).length > 0) return { ok: false, errors };
    return {
      ok: true,
      value: {
        name: name.value,
        number: number.value,
        tag: tag.value,
        detail: detail.value,
        level: level.value,
      },
    };
  }

  if (mode !== "simple") {
    throw new Error(`未知字段模式 recordMode：${mode}`);
  }
  const number = parseNumber(source.number);
  const errors = {};
  if (!name.ok) errors.name = name.error;
  if (!number.ok) errors.number = number.error;
  if (!level.ok) errors.level = level.error;
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value: { name: name.value, number: number.value, level: level.value } };
}

export function validatePriceItemInput(payload) {
  const source = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};
  const name = normalizeShortText(source.name, MAX_PRICE_NAME_LENGTH, "项目名称");
  const price = normalizeShortText(source.price, MAX_PRICE_TEXT_LENGTH, "价格");
  const note = normalizeShortText(source.note, MAX_PRICE_NOTE_LENGTH, "说明");
  const errors = {};
  if (!name.ok) errors.name = name.error;
  else if (name.value === "") errors.name = "请输入项目名称。";
  if (!price.ok) errors.price = price.error;
  else if (price.value === "") errors.price = "请输入价格。";
  if (!note.ok) errors.note = note.error;
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value: { name: name.value, price: price.value, note: note.value } };
}

function detectImageMime(bytes) {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString("ascii") === "RIFF" &&
    bytes.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }
  return null;
}

/**
 * Decode the admin page's FileReader data URL. The declared type must agree
 * with the actual file signature. Original bytes are kept untouched so QR
 * modules never go through lossy recompression.
 */
export function decodePaymentImage(dataUrl) {
  if (typeof dataUrl !== "string" || dataUrl.length === 0) {
    return { ok: false, error: "请选择收款码图片。" };
  }
  const match = dataUrl.match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/u);
  if (!match) {
    return { ok: false, error: "只支持 PNG、JPEG 或 WebP 图片，最大 3MB。" };
  }
  const declaredMime = match[1].toLowerCase();
  const base64 = match[2];
  if (base64.length % 4 !== 0) {
    return { ok: false, error: "图片内容不完整，请重新选择。" };
  }
  const image = Buffer.from(base64, "base64");
  if (image.length === 0) {
    return { ok: false, error: "图片内容为空，请重新选择。" };
  }
  if (image.length > MAX_PAYMENT_IMAGE_BYTES) {
    return { ok: false, error: "收款码图片不能超过 3MB。" };
  }
  const detectedMime = detectImageMime(image);
  if (!detectedMime || detectedMime !== declaredMime) {
    return { ok: false, error: "图片内容与格式不符，请选择真实的 PNG、JPEG 或 WebP 图片。" };
  }
  return {
    ok: true,
    value: {
      mime: detectedMime,
      image,
      byteSize: image.length,
      sha256: createHash("sha256").update(image).digest("hex"),
    },
  };
}

function detectGifMime(bytes) {
  if (bytes.length < 6) return null;
  const signature = bytes.subarray(0, 6).toString("ascii");
  return signature === "GIF87a" || signature === "GIF89a" ? "image/gif" : null;
}

/**
 * 解析后台等级特效的 GIF 上传（Data URL）。只接受真实 GIF 字节，
 * 保留原始动图字节不做重编码；1 级无特效，仅 2 级可上传。
 */
export function decodeLevelEffect(dataUrl) {
  if (typeof dataUrl !== "string" || dataUrl.length === 0) {
    return { ok: false, error: "请选择 GIF 特效文件。" };
  }
  const match = dataUrl.match(/^data:image\/gif;base64,([A-Za-z0-9+/]+={0,2})$/u);
  if (!match) {
    return { ok: false, error: "只支持 GIF 动图文件，最大 10MB。" };
  }
  const base64 = match[1];
  if (base64.length % 4 !== 0) {
    return { ok: false, error: "文件内容不完整，请重新选择。" };
  }
  const image = Buffer.from(base64, "base64");
  if (image.length === 0) {
    return { ok: false, error: "文件内容为空，请重新选择。" };
  }
  if (image.length > MAX_EFFECT_GIF_BYTES) {
    return { ok: false, error: "GIF 特效文件不能超过 10MB。" };
  }
  const mime = detectGifMime(image);
  if (!mime) {
    return { ok: false, error: "文件内容不是有效的 GIF 动图，请选择真实的 GIF 文件。" };
  }
  return {
    ok: true,
    value: {
      mime,
      image,
      byteSize: image.length,
      sha256: createHash("sha256").update(image).digest("hex"),
    },
  };
}
