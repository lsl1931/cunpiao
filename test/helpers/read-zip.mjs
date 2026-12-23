import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { inflateRawSync } from "node:zlib";
import { crc32 } from "../../scripts/lib/zip.mjs";

export function readZipEntries(zipPath) {
  const buffer = readFileSync(zipPath);
  let eocdOffset = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65557); i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { eocdOffset = i; break; }
  }
  if (eocdOffset < 0) throw new Error(`不是有效的 ZIP 文件（缺少 EOCD）：${zipPath}`);
  const count = buffer.readUInt16LE(eocdOffset + 10);
  let pointer = buffer.readUInt32LE(eocdOffset + 16);
  const entries = new Map();

  for (let index = 0; index < count; index += 1) {
    if (buffer.readUInt32LE(pointer) !== 0x02014b50) throw new Error(`ZIP 中央目录损坏于第 ${index} 项`);
    const method = buffer.readUInt16LE(pointer + 10);
    const expectedCrc = buffer.readUInt32LE(pointer + 16);
    const compressedSize = buffer.readUInt32LE(pointer + 20);
    const uncompressedSize = buffer.readUInt32LE(pointer + 24);
    const nameLength = buffer.readUInt16LE(pointer + 28);
    const extraLength = buffer.readUInt16LE(pointer + 30);
    const commentLength = buffer.readUInt16LE(pointer + 32);
    const localOffset = buffer.readUInt32LE(pointer + 42);
    const name = buffer.subarray(pointer + 46, pointer + 46 + nameLength).toString("utf8");

    if (buffer.readUInt32LE(localOffset) !== 0x04034b50) throw new Error(`ZIP 本地头损坏：${name}`);
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const compressed = buffer.subarray(dataStart, dataStart + compressedSize);
    const data = method === 8 ? inflateRawSync(compressed) : compressed;
    if (data.length !== uncompressedSize || crc32(data) !== expectedCrc) {
      throw new Error(`ZIP 条目 CRC 或长度校验失败：${name}`);
    }
    entries.set(name, data);
    pointer += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

export function readZipEntryTimes(zipPath) {
  const buffer = readFileSync(zipPath);
  let eocdOffset = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65557); i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { eocdOffset = i; break; }
  }
  if (eocdOffset < 0) throw new Error(`不是有效的 ZIP 文件（缺少 EOCD）：${zipPath}`);
  const count = buffer.readUInt16LE(eocdOffset + 10);
  let pointer = buffer.readUInt32LE(eocdOffset + 16);
  const times = new Map();
  for (let index = 0; index < count; index += 1) {
    if (buffer.readUInt32LE(pointer) !== 0x02014b50) throw new Error(`ZIP 中央目录损坏于第 ${index} 项`);
    const time = buffer.readUInt16LE(pointer + 12);
    const date = buffer.readUInt16LE(pointer + 14);
    const nameLength = buffer.readUInt16LE(pointer + 28);
    const extraLength = buffer.readUInt16LE(pointer + 30);
    const commentLength = buffer.readUInt16LE(pointer + 32);
    const name = buffer.subarray(pointer + 46, pointer + 46 + nameLength).toString("utf8");
    times.set(name, {
      time,
      date,
      year: 1980 + ((date >> 9) & 0x7f),
      month: (date >> 5) & 0x0f,
      day: date & 0x1f,
    });
    pointer += 46 + nameLength + extraLength + commentLength;
  }
  return times;
}

export function extractZip(entries, destinationDir) {
  for (const [name, data] of entries) {
    const target = join(destinationDir, name);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, data);
  }
}
