import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createReadStream, createWriteStream, promises as fs, type Stats } from 'node:fs';
import path from 'node:path';
import { Transform, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { crc32, createDeflateRaw } from 'node:zlib';

const SIG_LFH = 0x04034b50;
const SIG_DD = 0x08074b50;
const SIG_CFH = 0x02014b50;
const SIG_ZIP64_EOCD = 0x06064b50;
const SIG_ZIP64_EOCD_LOC = 0x07064b50;
const SIG_EOCD = 0x06054b50;

const METHOD_STORED = 0;
const METHOD_DEFLATED = 8;
const FLAG_DATA_DESCRIPTOR = 0x0008;
const FLAG_UTF8 = 0x0800;
const VERSION_STANDARD = 20;
const VERSION_ZIP64 = 45;
const VERSION_MADE_BY_UNIX = 3 << 8;
const ZIP64_EXTRA_ID = 0x0001;

const UINT16_MAX = 0xffff;
const UINT32_MAX = 0xffffffff;
const UINT32_MAX_BIGINT = 0xffffffffn;

const SMALL_STORE_READ_THRESHOLD_BYTES = 4 * 1024 * 1024;
const STREAM_CHUNK_BYTES = 256 * 1024;

const DIR_EXTERNAL_ATTR = (((0o040755 & 0xffff) << 16) | 0x10) >>> 0;
const FILE_EXTERNAL_ATTR = (((0o100644 & 0xffff) << 16) | 0x20) >>> 0;

const EMPTY_BUFFER = Buffer.alloc(0);

export type StreamingZipEntryTransformInput = {
  name: string;
  type?: 'directory' | 'file' | 'symlink';
  store?: boolean;
  stats?: Stats;
};

export type WriteStreamingZipDirectoryOptions = {
  zlibLevel: number;
  abortMessage: string;
  throwIfAborted: (signal: AbortSignal) => void;
  entryTransform?: (entry: StreamingZipEntryTransformInput) => StreamingZipEntryTransformInput;
};

type ScannedEntry = {
  absolutePath: string;
  relativePath: string;
  isDirectory: boolean;
  stats: Stats;
};

type CentralDirectoryRecord = {
  nameBuffer: Buffer;
  method: number;
  flags: number;
  versionNeeded: number;
  dosTime: number;
  dosDate: number;
  crc: number;
  compressedSize: bigint;
  uncompressedSize: bigint;
  localHeaderOffset: bigint;
  externalAttributes: number;
};

/** 创建符合 AbortError 约定的取消异常。 */
function createAbortError(message: string): Error {
  const error = new Error(message);
  error.name = 'AbortError';
  return error;
}

/** 统一检查取消信号，确保抛出的异常满足 AbortError 语义。 */
function assertNotAborted(
  signal: AbortSignal,
  throwIfAborted: (abortSignal: AbortSignal) => void,
  abortMessage: string,
): void {
  throwIfAborted(signal);
  if (signal.aborted) {
    throw createAbortError(abortMessage);
  }
}

/** 按 UTC 时间编码 ZIP DOS 日期时间字段（与 archiver 默认行为一致）。 */
function encodeDosDateTime(date: Date): { dosTime: number; dosDate: number } {
  const validDate = Number.isNaN(date.getTime()) ? new Date(0) : date;
  let year = validDate.getUTCFullYear();
  if (year < 1980) {
    return { dosTime: 0, dosDate: (1 << 5) | 1 };
  }
  if (year > 2107) {
    year = 2107;
  }
  const month = validDate.getUTCMonth() + 1;
  const day = validDate.getUTCDate();
  const hours = validDate.getUTCHours();
  const minutes = validDate.getUTCMinutes();
  const seconds = validDate.getUTCSeconds();
  const dosTime = ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | ((seconds >> 1) & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return { dosTime, dosDate };
}

/** 规范化 ZIP 条目相对路径并校验 UTF-8 字节长度。 */
function normalizeArchiveEntryName(rawName: string, isDirectory: boolean): { name: string; nameBuffer: Buffer } {
  let normalized = rawName.replace(/\\/g, '/').replace(/^\/+/, '');
  if (isDirectory) {
    normalized = normalized.replace(/\/+$/, '');
    if (normalized.length > 0) {
      normalized += '/';
    }
  } else {
    normalized = normalized.replace(/\/+$/, '');
  }
  const nameBuffer = Buffer.from(normalized, 'utf8');
  if (nameBuffer.byteLength === 0 || nameBuffer.byteLength > UINT16_MAX) {
    throw new Error(`ZIP 条目路径长度无效：${rawName}`);
  }
  return { name: normalized, nameBuffer };
}

/** 递归确定性扫描暂存目录（保留点目录与空目录，跳过符号链接，不包含根目录本身）。 */
async function scanDirectoryEntries(
  stagingRoot: string,
  signal: AbortSignal,
  throwIfAborted: (abortSignal: AbortSignal) => void,
  abortMessage: string,
): Promise<ScannedEntry[]> {
  const normalizedRoot = path.resolve(stagingRoot);
  const results: ScannedEntry[] = [];

  const visit = async (currentDirectory: string): Promise<void> => {
    assertNotAborted(signal, throwIfAborted, abortMessage);
    const dirents = await fs.readdir(currentDirectory, { withFileTypes: true });
    dirents.sort((left, right) => left.name.localeCompare(right.name, 'en'));
    for (const dirent of dirents) {
      assertNotAborted(signal, throwIfAborted, abortMessage);
      if (dirent.isSymbolicLink()) continue;
      const absolutePath = path.join(currentDirectory, dirent.name);
      const stats = await fs.lstat(absolutePath);
      if (stats.isSymbolicLink()) continue;
      const relativePath = path.relative(normalizedRoot, absolutePath).replace(/\\/g, '/');
      if (stats.isDirectory()) {
        results.push({ absolutePath, relativePath, isDirectory: true, stats });
        await visit(absolutePath);
      } else if (stats.isFile()) {
        results.push({ absolutePath, relativePath, isDirectory: false, stats });
      }
    }
  };

  await visit(normalizedRoot);
  return results;
}

/** 构造仅包含尺寸的 ZIP64 LFH extra 字段（STORED 条目超 4 GiB 时使用）。 */
function buildZip64LfhExtra(uncompressedSize: bigint, compressedSize: bigint): Buffer {
  const extra = Buffer.allocUnsafe(20);
  extra.writeUInt16LE(ZIP64_EXTRA_ID, 0);
  extra.writeUInt16LE(16, 2);
  extra.writeBigUInt64LE(uncompressedSize, 4);
  extra.writeBigUInt64LE(compressedSize, 12);
  return extra;
}

/** 构造 Local File Header 字节块。 */
function buildLocalFileHeader(params: {
  versionNeeded: number;
  flags: number;
  method: number;
  dosTime: number;
  dosDate: number;
  crc: number;
  compressedSize: bigint;
  uncompressedSize: bigint;
  nameBuffer: Buffer;
  extraBuffer: Buffer;
}): Buffer {
  const isZip64 = params.extraBuffer.byteLength > 0;
  const header = Buffer.allocUnsafe(30 + params.nameBuffer.byteLength + params.extraBuffer.byteLength);
  header.writeUInt32LE(SIG_LFH, 0);
  header.writeUInt16LE(params.versionNeeded, 4);
  header.writeUInt16LE(params.flags, 6);
  header.writeUInt16LE(params.method, 8);
  header.writeUInt16LE(params.dosTime, 10);
  header.writeUInt16LE(params.dosDate, 12);
  header.writeUInt32LE(params.crc >>> 0, 14);
  header.writeUInt32LE(isZip64 ? UINT32_MAX : Number(params.compressedSize), 18);
  header.writeUInt32LE(isZip64 ? UINT32_MAX : Number(params.uncompressedSize), 22);
  header.writeUInt16LE(params.nameBuffer.byteLength, 26);
  header.writeUInt16LE(params.extraBuffer.byteLength, 28);
  params.nameBuffer.copy(header, 30);
  if (params.extraBuffer.byteLength > 0) {
    params.extraBuffer.copy(header, 30 + params.nameBuffer.byteLength);
  }
  return header;
}

/** 构造 DEFLATED 条目尾部的 Data Descriptor 字节块。 */
function buildDataDescriptor(crc: number, compressedSize: bigint, uncompressedSize: bigint): { buffer: Buffer; isZip64: boolean } {
  const isZip64 = uncompressedSize >= UINT32_MAX_BIGINT || compressedSize >= UINT32_MAX_BIGINT;
  if (isZip64) {
    const buffer = Buffer.allocUnsafe(24);
    buffer.writeUInt32LE(SIG_DD, 0);
    buffer.writeUInt32LE(crc >>> 0, 4);
    buffer.writeBigUInt64LE(compressedSize, 8);
    buffer.writeBigUInt64LE(uncompressedSize, 16);
    return { buffer, isZip64: true };
  }
  const buffer = Buffer.allocUnsafe(16);
  buffer.writeUInt32LE(SIG_DD, 0);
  buffer.writeUInt32LE(crc >>> 0, 4);
  buffer.writeUInt32LE(Number(compressedSize), 8);
  buffer.writeUInt32LE(Number(uncompressedSize), 12);
  return { buffer, isZip64: false };
}

/** 构造 Central Directory File Header 字节块（按 APPNOTE 4.5.3 顺序写入 ZIP64 extra）。 */
function buildCentralDirectoryHeader(record: CentralDirectoryRecord): Buffer {
  const usizeOverflow = record.uncompressedSize >= UINT32_MAX_BIGINT;
  const csizeOverflow = record.compressedSize >= UINT32_MAX_BIGINT;
  const offsetOverflow = record.localHeaderOffset >= UINT32_MAX_BIGINT;
  const overflowCount = Number(usizeOverflow) + Number(csizeOverflow) + Number(offsetOverflow);

  let versionNeeded = record.versionNeeded;
  let extraBuffer = EMPTY_BUFFER;
  if (overflowCount > 0) {
    versionNeeded = Math.max(versionNeeded, VERSION_ZIP64);
    const dataLength = overflowCount * 8;
    extraBuffer = Buffer.allocUnsafe(4 + dataLength);
    extraBuffer.writeUInt16LE(ZIP64_EXTRA_ID, 0);
    extraBuffer.writeUInt16LE(dataLength, 2);
    let cursor = 4;
    if (usizeOverflow) {
      extraBuffer.writeBigUInt64LE(record.uncompressedSize, cursor);
      cursor += 8;
    }
    if (csizeOverflow) {
      extraBuffer.writeBigUInt64LE(record.compressedSize, cursor);
      cursor += 8;
    }
    if (offsetOverflow) {
      extraBuffer.writeBigUInt64LE(record.localHeaderOffset, cursor);
    }
  }

  const versionMadeBy = VERSION_MADE_BY_UNIX | versionNeeded;
  const header = Buffer.allocUnsafe(46 + record.nameBuffer.byteLength + extraBuffer.byteLength);
  header.writeUInt32LE(SIG_CFH, 0);
  header.writeUInt16LE(versionMadeBy, 4);
  header.writeUInt16LE(versionNeeded, 6);
  header.writeUInt16LE(record.flags, 8);
  header.writeUInt16LE(record.method, 10);
  header.writeUInt16LE(record.dosTime, 12);
  header.writeUInt16LE(record.dosDate, 14);
  header.writeUInt32LE(record.crc >>> 0, 16);
  header.writeUInt32LE(csizeOverflow ? UINT32_MAX : Number(record.compressedSize), 20);
  header.writeUInt32LE(usizeOverflow ? UINT32_MAX : Number(record.uncompressedSize), 24);
  header.writeUInt16LE(record.nameBuffer.byteLength, 28);
  header.writeUInt16LE(extraBuffer.byteLength, 30);
  header.writeUInt16LE(0, 32); // comment length
  header.writeUInt16LE(0, 34); // disk number start
  header.writeUInt16LE(0, 36); // internal file attributes
  header.writeUInt32LE(record.externalAttributes >>> 0, 38);
  header.writeUInt32LE(offsetOverflow ? UINT32_MAX : Number(record.localHeaderOffset), 42);
  record.nameBuffer.copy(header, 46);
  if (extraBuffer.byteLength > 0) {
    extraBuffer.copy(header, 46 + record.nameBuffer.byteLength);
  }
  return header;
}

/** 构造 ZIP64 EOCD 与 Locator 字节块。 */
function buildZip64EndOfCentralDirectory(
  entryCount: bigint,
  centralDirSize: bigint,
  centralDirOffset: bigint,
): Buffer {
  const zip64EocdOffset = centralDirOffset + centralDirSize;
  const buffer = Buffer.allocUnsafe(56 + 20);
  // ZIP64 end of central directory record (56 bytes)
  buffer.writeUInt32LE(SIG_ZIP64_EOCD, 0);
  buffer.writeBigUInt64LE(44n, 4);
  buffer.writeUInt16LE(VERSION_MADE_BY_UNIX | VERSION_ZIP64, 12);
  buffer.writeUInt16LE(VERSION_ZIP64, 14);
  buffer.writeUInt32LE(0, 16);
  buffer.writeUInt32LE(0, 20);
  buffer.writeBigUInt64LE(entryCount, 24);
  buffer.writeBigUInt64LE(entryCount, 32);
  buffer.writeBigUInt64LE(centralDirSize, 40);
  buffer.writeBigUInt64LE(centralDirOffset, 48);
  // ZIP64 end of central directory locator (20 bytes)
  buffer.writeUInt32LE(SIG_ZIP64_EOCD_LOC, 56);
  buffer.writeUInt32LE(0, 60);
  buffer.writeBigUInt64LE(zip64EocdOffset, 64);
  buffer.writeUInt32LE(1, 72);
  return buffer;
}

/** 构造标准 22 字节 EOCD 字节块。 */
function buildEndOfCentralDirectory(
  entryCount: number,
  centralDirSize: bigint,
  centralDirOffset: bigint,
  useZip64: boolean,
): Buffer {
  const buffer = Buffer.allocUnsafe(22);
  buffer.writeUInt32LE(SIG_EOCD, 0);
  buffer.writeUInt16LE(0, 4);
  buffer.writeUInt16LE(0, 6);
  buffer.writeUInt16LE(useZip64 || entryCount >= UINT16_MAX ? UINT16_MAX : entryCount, 8);
  buffer.writeUInt16LE(useZip64 || entryCount >= UINT16_MAX ? UINT16_MAX : entryCount, 10);
  buffer.writeUInt32LE(useZip64 || centralDirSize >= UINT32_MAX_BIGINT ? UINT32_MAX : Number(centralDirSize), 12);
  buffer.writeUInt32LE(useZip64 || centralDirOffset >= UINT32_MAX_BIGINT ? UINT32_MAX : Number(centralDirOffset), 16);
  buffer.writeUInt16LE(0, 20);
  return buffer;
}

/**
 * 零第三方依赖的流式 ZIP 写入器：
 * - 所有 STORED 条目（包括目录与 store=true 文件）均在 Local File Header 中直接写入真实 CRC32 与尺寸，
 *   且绝不设置 bit 3 (DATA_DESCRIPTOR)，完全兼容 Java `java.util.zip.ZipInputStream` 等严格流式解压器；
 * - DEFLATED 条目流式压缩并写入标准 `PK\x07\x08` Data Descriptor；
 * - 支持 UTF-8 文件名、空/隐藏目录、ZIP64、单遍 SHA-256、背压与取消安全清理。
 */
export async function writeStreamingZipDirectoryWithSha256(
  stagingRoot: string,
  archivePath: string,
  signal: AbortSignal,
  options: WriteStreamingZipDirectoryOptions,
): Promise<{ sha256: string; bytes: number }> {
  const { zlibLevel, abortMessage, throwIfAborted, entryTransform } = options;
  assertNotAborted(signal, throwIfAborted, abortMessage);

  const scannedEntries = await scanDirectoryEntries(stagingRoot, signal, throwIfAborted, abortMessage);
  assertNotAborted(signal, throwIfAborted, abortMessage);

  const output = createWriteStream(archivePath, { flags: 'wx' });
  let outputCreated = false;
  let outputError: Error | null = null;
  const hash = createHash('sha256');
  let offset = 0n;

  output.once('open', () => {
    outputCreated = true;
  });
  output.on('error', (error: Error) => {
    if (!outputError) outputError = error;
  });

  const waitForDrainOrStop = (): Promise<void> => new Promise<void>((resolve, reject) => {
    const cleanup = (): void => {
      output.removeListener('drain', onDrain);
      output.removeListener('error', onError);
      output.removeListener('close', onClose);
      signal.removeEventListener('abort', onAbort);
    };
    const onDrain = (): void => {
      cleanup();
      resolve();
    };
    const onError = (error: Error): void => {
      cleanup();
      reject(error);
    };
    const onClose = (): void => {
      cleanup();
      if (outputError) reject(outputError);
      else if (signal.aborted) reject(createAbortError(abortMessage));
      else reject(new Error('ZIP 输出流提前关闭。'));
    };
    const onAbort = (): void => {
      cleanup();
      reject(createAbortError(abortMessage));
    };
    output.once('drain', onDrain);
    output.once('error', onError);
    output.once('close', onClose);
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) {
      onAbort();
    } else if (outputError) {
      onError(outputError);
    } else if (output.closed || output.destroyed) {
      onClose();
    }
  });

  const writeChunk = async (chunk: Buffer): Promise<void> => {
    assertNotAborted(signal, throwIfAborted, abortMessage);
    if (outputError) throw outputError;
    if (chunk.byteLength === 0) return;
    hash.update(chunk);
    offset += BigInt(chunk.byteLength);
    const ok = output.write(chunk);
    if (!ok) {
      await waitForDrainOrStop();
    }
  };

  const closeOutputForCleanup = async (): Promise<void> => {
    if (!output.closed) {
      const closedPromise = once(output, 'close').catch(() => undefined);
      if (!output.destroyed) {
        output.destroy();
      }
      await closedPromise;
    }
  };

  const centralDirectoryRecords: CentralDirectoryRecord[] = [];
  let finishedSuccessfully = false;

  try {
    for (const scanned of scannedEntries) {
      assertNotAborted(signal, throwIfAborted, abortMessage);
      const { dosTime, dosDate } = encodeDosDateTime(scanned.stats.mtime);

      if (scanned.isDirectory) {
        const transformed = entryTransform
          ? entryTransform({ name: scanned.relativePath, type: 'directory', stats: scanned.stats })
          : { name: scanned.relativePath, type: 'directory' as const, stats: scanned.stats };
        const { nameBuffer } = normalizeArchiveEntryName(transformed.name, true);
        const localHeaderOffset = offset;
        const lfh = buildLocalFileHeader({
          versionNeeded: VERSION_STANDARD,
          flags: FLAG_UTF8,
          method: METHOD_STORED,
          dosTime,
          dosDate,
          crc: 0,
          compressedSize: 0n,
          uncompressedSize: 0n,
          nameBuffer,
          extraBuffer: EMPTY_BUFFER,
        });
        await writeChunk(lfh);
        centralDirectoryRecords.push({
          nameBuffer,
          method: METHOD_STORED,
          flags: FLAG_UTF8,
          versionNeeded: VERSION_STANDARD,
          dosTime,
          dosDate,
          crc: 0,
          compressedSize: 0n,
          uncompressedSize: 0n,
          localHeaderOffset,
          externalAttributes: DIR_EXTERNAL_ATTR,
        });
        continue;
      }

      const transformed = entryTransform
        ? entryTransform({ name: scanned.relativePath, type: 'file', stats: scanned.stats })
        : { name: scanned.relativePath, type: 'file' as const, stats: scanned.stats };
      const { name: entryName, nameBuffer } = normalizeArchiveEntryName(transformed.name, false);
      const shouldStore = transformed.store === true;
      const localHeaderOffset = offset;

      if (shouldStore) {
        if (scanned.stats.size <= SMALL_STORE_READ_THRESHOLD_BYTES) {
          let content: Buffer;
          try {
            content = await fs.readFile(scanned.absolutePath, { signal });
          } catch (error) {
            if (signal.aborted) {
              assertNotAborted(signal, throwIfAborted, abortMessage);
            }
            throw error;
          }
          const size = BigInt(content.byteLength);
          const crc = crc32(content) >>> 0;
          const isZip64 = size >= UINT32_MAX_BIGINT;
          const versionNeeded = isZip64 ? VERSION_ZIP64 : VERSION_STANDARD;
          const extraBuffer = isZip64 ? buildZip64LfhExtra(size, size) : EMPTY_BUFFER;
          const lfh = buildLocalFileHeader({
            versionNeeded,
            flags: FLAG_UTF8,
            method: METHOD_STORED,
            dosTime,
            dosDate,
            crc,
            compressedSize: size,
            uncompressedSize: size,
            nameBuffer,
            extraBuffer,
          });
          await writeChunk(lfh);
          await writeChunk(content);
          centralDirectoryRecords.push({
            nameBuffer,
            method: METHOD_STORED,
            flags: FLAG_UTF8,
            versionNeeded,
            dosTime,
            dosDate,
            crc,
            compressedSize: size,
            uncompressedSize: size,
            localHeaderOffset,
            externalAttributes: FILE_EXTERNAL_ATTR,
          });
        } else {
          // 大文件采用两遍流式读取：第一遍计算 CRC32 与精确大小，确保 LFH 无需 Data Descriptor 且避免内存峰值。
          let expectedCrc = 0;
          let expectedSize = 0n;
          const pass1 = createReadStream(scanned.absolutePath, { highWaterMark: STREAM_CHUNK_BYTES });
          try {
            for await (const rawChunk of pass1) {
              assertNotAborted(signal, throwIfAborted, abortMessage);
              const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
              expectedCrc = crc32(chunk, expectedCrc);
              expectedSize += BigInt(chunk.byteLength);
            }
          } finally {
            pass1.destroy();
          }
          const finalExpectedCrc = expectedCrc >>> 0;
          const isZip64 = expectedSize >= UINT32_MAX_BIGINT;
          const versionNeeded = isZip64 ? VERSION_ZIP64 : VERSION_STANDARD;
          const extraBuffer = isZip64 ? buildZip64LfhExtra(expectedSize, expectedSize) : EMPTY_BUFFER;
          const lfh = buildLocalFileHeader({
            versionNeeded,
            flags: FLAG_UTF8,
            method: METHOD_STORED,
            dosTime,
            dosDate,
            crc: finalExpectedCrc,
            compressedSize: expectedSize,
            uncompressedSize: expectedSize,
            nameBuffer,
            extraBuffer,
          });
          await writeChunk(lfh);

          let verifyCrc = 0;
          let writtenSize = 0n;
          const pass2 = createReadStream(scanned.absolutePath, { highWaterMark: STREAM_CHUNK_BYTES });
          try {
            for await (const rawChunk of pass2) {
              assertNotAborted(signal, throwIfAborted, abortMessage);
              const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
              verifyCrc = crc32(chunk, verifyCrc);
              writtenSize += BigInt(chunk.byteLength);
              await writeChunk(chunk);
            }
          } finally {
            pass2.destroy();
          }
          if (writtenSize !== expectedSize || (verifyCrc >>> 0) !== finalExpectedCrc) {
            throw new Error(`归档期间文件内容发生变化：${entryName}`);
          }
          centralDirectoryRecords.push({
            nameBuffer,
            method: METHOD_STORED,
            flags: FLAG_UTF8,
            versionNeeded,
            dosTime,
            dosDate,
            crc: finalExpectedCrc,
            compressedSize: expectedSize,
            uncompressedSize: expectedSize,
            localHeaderOffset,
            externalAttributes: FILE_EXTERNAL_ATTR,
          });
        }
        continue;
      }

      // DEFLATED 条目：使用标准 bit 3 (DATA_DESCRIPTOR) + PK\x07\x08 尾描述符，完全兼容 Java ZipInputStream。
      const deflatedFlags = FLAG_UTF8 | FLAG_DATA_DESCRIPTOR;
      const lfh = buildLocalFileHeader({
        versionNeeded: VERSION_STANDARD,
        flags: deflatedFlags,
        method: METHOD_DEFLATED,
        dosTime,
        dosDate,
        crc: 0,
        compressedSize: 0n,
        uncompressedSize: 0n,
        nameBuffer,
        extraBuffer: EMPTY_BUFFER,
      });
      await writeChunk(lfh);

      let entryCrc = 0;
      let uncompressedSize = 0n;
      let compressedSize = 0n;
      const input = createReadStream(scanned.absolutePath, { highWaterMark: STREAM_CHUNK_BYTES });
      const crcMeter = new Transform({
        transform(chunk, _encoding, callback) {
          const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          entryCrc = crc32(buffer, entryCrc);
          uncompressedSize += BigInt(buffer.byteLength);
          callback(null, buffer);
        },
      });
      const deflate = createDeflateRaw({ level: zlibLevel });
      const sink = new Writable({
        write(chunk, _encoding, callback) {
          const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          compressedSize += BigInt(buffer.byteLength);
          writeChunk(buffer).then(() => callback(), callback);
        },
      });

      try {
        await pipeline(input, crcMeter, deflate, sink, { signal });
      } catch (error) {
        if (signal.aborted) {
          assertNotAborted(signal, throwIfAborted, abortMessage);
        }
        throw error;
      }

      const finalEntryCrc = entryCrc >>> 0;
      const dataDescriptor = buildDataDescriptor(finalEntryCrc, compressedSize, uncompressedSize);
      await writeChunk(dataDescriptor.buffer);
      centralDirectoryRecords.push({
        nameBuffer,
        method: METHOD_DEFLATED,
        flags: deflatedFlags,
        versionNeeded: dataDescriptor.isZip64 ? VERSION_ZIP64 : VERSION_STANDARD,
        dosTime,
        dosDate,
        crc: finalEntryCrc,
        compressedSize,
        uncompressedSize,
        localHeaderOffset,
        externalAttributes: FILE_EXTERNAL_ATTR,
      });
    }

    const centralDirOffset = offset;
    for (const record of centralDirectoryRecords) {
      assertNotAborted(signal, throwIfAborted, abortMessage);
      await writeChunk(buildCentralDirectoryHeader(record));
    }
    const centralDirSize = offset - centralDirOffset;
    const useZip64 = centralDirectoryRecords.length >= UINT16_MAX
      || centralDirSize >= UINT32_MAX_BIGINT
      || centralDirOffset >= UINT32_MAX_BIGINT;
    if (useZip64) {
      await writeChunk(buildZip64EndOfCentralDirectory(
        BigInt(centralDirectoryRecords.length),
        centralDirSize,
        centralDirOffset,
      ));
    }
    await writeChunk(buildEndOfCentralDirectory(
      centralDirectoryRecords.length,
      centralDirSize,
      centralDirOffset,
      useZip64,
    ));

    if (outputError) throw outputError;
    const closedPromise = once(output, 'close');
    output.end();
    await closedPromise;
    if (outputError) throw outputError;
    assertNotAborted(signal, throwIfAborted, abortMessage);

    const totalBytes = Number(offset);
    if (!Number.isSafeInteger(totalBytes)) {
      throw new Error('ZIP 归档总大小超出安全整数范围。');
    }
    finishedSuccessfully = true;
    return { sha256: hash.digest('hex'), bytes: totalBytes };
  } catch (error) {
    await closeOutputForCleanup();
    if (outputCreated) {
      await fs.rm(archivePath, { force: true }).catch(() => undefined);
    }
    if (signal.aborted) {
      assertNotAborted(signal, throwIfAborted, abortMessage);
    }
    throw error;
  } finally {
    if (!finishedSuccessfully) {
      await closeOutputForCleanup();
    }
  }
}
