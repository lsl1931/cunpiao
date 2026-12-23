/**
 * 零依赖 ZIP 打包器（Deflate + CRC32，统一使用 `/` 路径分隔符与 UTF-8 文件名标志）。
 * 避免 Windows PowerShell Compress-Archive 的反斜杠路径导致 Linux unzip 出错。
 */
import { deflateRawSync } from "node:zlib";
import { writeFileSync } from "node:fs";

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * @param {string} destinationZip 目标 .zip 路径
 * @param {Array<{ name: string, data: Buffer, mode?: number, date?: Date }>} entries
 *   name 使用 `/` 分隔的相对路径（不含盘符、不以 / 开头、不含 ..）。
 */
export function writeZip(destinationZip, entries) {
  const sorted = [...entries].sort((a, b) => a.name.localeCompare(b.name));
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  // 使用真实构建时间作为条目修改时间：解压后的文件 mtime 会随每次发布更新，
  // 避免 `rsync -a`（默认按大小+mtime）把“大小相同的已改文件”误判成未变化而跳过同步。
  // 部署同步同时推荐使用 `rsync -a --checksum`，按内容校验双保险。
  const builtAt = new Date();
  const dosTime =
    ((builtAt.getHours() & 0x1f) << 11) |
    ((builtAt.getMinutes() & 0x3f) << 5) |
    ((Math.floor(builtAt.getSeconds() / 2)) & 0x1f);
  const dosDate =
    (((builtAt.getFullYear() - 1980) & 0x7f) << 9) |
    (((builtAt.getMonth() + 1) & 0x0f) << 5) |
    (builtAt.getDate() & 0x1f);

  for (const entry of sorted) {
    const cleanName = entry.name.replaceAll("\\", "/");
    if (
      cleanName.startsWith("/") ||
      cleanName.includes("../") ||
      cleanName.includes("..\\") ||
      /^[A-Za-z]:/u.test(cleanName)
    ) {
      throw new Error(`非法 zip 条目路径：${entry.name}`);
    }
    const nameBytes = Buffer.from(cleanName, "utf8");
    const raw = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data);
    const compressed = deflateRawSync(raw, { level: 9 });
    const crc = crc32(raw);
    const flags = 0x0800; // UTF-8 文件名
    const method = 8; // deflate

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(flags, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBytes.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra length

    localParts.push(localHeader, nameBytes, compressed);

    const unixMode = (entry.mode ?? 0o100644) & 0xffff;
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE((3 << 8) | 20, 4); // unix version made by
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(flags, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBytes.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra
    centralHeader.writeUInt16LE(0, 32); // comment
    centralHeader.writeUInt16LE(0, 34); // disk
    centralHeader.writeUInt16LE(0, 36); // internal attr
    centralHeader.writeUInt32LE((unixMode << 16) >>> 0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBytes);
    offset += localHeader.length + nameBytes.length + compressed.length;
  }

  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(sorted.length, 8);
  eocd.writeUInt16LE(sorted.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  writeFileSync(destinationZip, Buffer.concat([...localParts, ...centralParts, eocd]));
}
