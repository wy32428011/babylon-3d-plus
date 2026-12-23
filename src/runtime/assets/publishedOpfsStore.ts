import type { PublishedCacheStore } from './publishedAssetCache.ts';
import { hashPublishedBytes } from './publishedBlobHash.ts';
import { createSkyboxCacheGeneration } from '../babylon/skyboxContentHash.ts';

export const PUBLISHED_OPFS_ROOT_DIR = 'zending-published-releases-v1';
/** 与 IndexedDB 发布缓存对齐的 7 天过期保留期。 */
export const PUBLISHED_OPFS_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const PUBLISHED_OPFS_WRITE_CHUNK_BYTES = 16 * 1024 * 1024;
const RELEASE_META_FILE = '_release.json';
const RELEASE_TOUCH_INTERVAL_MS = 60_000;
const OPFS_ENTRY_FORMAT = 'opfs-blob-v1';

export type OpfsWritableLike = {
  write(data: Blob | BufferSource | string): Promise<void>;
  close(): Promise<void>;
  abort?(reason?: unknown): Promise<void>;
};

export type OpfsFileHandleLike = {
  kind?: 'file';
  name?: string;
  getFile(): Promise<Blob>;
  createWritable?: () => Promise<OpfsWritableLike>;
};

export type OpfsDirectoryHandleLike = {
  kind?: 'directory';
  name?: string;
  getDirectoryHandle(
    name: string,
    options?: { create?: boolean },
  ): Promise<OpfsDirectoryHandleLike>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<OpfsFileHandleLike>;
  removeEntry(name: string, options?: { recursive?: boolean }): Promise<void>;
  entries?: () => AsyncIterableIterator<[string, OpfsDirectoryHandleLike | OpfsFileHandleLike]>;
  keys?: () => AsyncIterableIterator<string>;
};

export type OpfsStorageLike = {
  getDirectory?: () => Promise<OpfsDirectoryHandleLike>;
};

type OpfsBlobRecord = {
  blob: Blob;
  type: string;
  sha256?: string;
};

type OpfsEntryMeta = {
  format: typeof OPFS_ENTRY_FORMAT;
  key: string;
  dataFile: string;
  size: number;
  type: string;
  sha256?: string;
  updatedAt: number;
};

type OpfsReleaseMeta = {
  format: 'opfs-release-v1';
  releaseId: string;
  dirName: string;
  createdAt: number;
  lastUsed: number;
  updatedAt: number;
};

export type PublishedOpfsStoreOptions = {
  releaseId: string;
  rootDirName?: string;
  retentionMs?: number;
  writeChunkBytes?: number;
  storage?: OpfsStorageLike | null;
  locks?: LockManager | null;
};

export type PublishedOpfsCleanupOptions = {
  activeReleaseIds?: Iterable<string>;
  retentionMs?: number;
  now?: number;
  signal?: AbortSignal;
  rootDirName?: string;
  storage?: OpfsStorageLike | null;
  locks?: LockManager | null;
  /** 默认需要 navigator.locks 避免误删其他页正在使用的旧版本；测试或单实例环境可显式放开。 */
  requireLocks?: boolean;
};

const defaultProbeCache = new Map<string, Promise<boolean>>();

function isNotFoundError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const name = (error as { name?: unknown }).name;
  return name === 'NotFoundError';
}

/** 将 releaseId 转换为严格安全的单层 OPFS 目录名，杜绝路径穿越与非法文件名字符。 */
export async function normalizeOpfsReleaseDirName(releaseId: string): Promise<string> {
  const trimmed = releaseId.trim();
  if (/^[a-zA-Z0-9._-]{1,96}$/.test(trimmed) && trimmed !== '.' && trimmed !== '..') {
    return trimmed;
  }
  const hash = await hashPublishedBytes(new TextEncoder().encode(trimmed || 'default-release'));
  return `rel-${hash}`;
}

async function resolveStorageRoot(
  storage: OpfsStorageLike | null | undefined,
  rootDirName: string,
  create: boolean,
): Promise<OpfsDirectoryHandleLike | null> {
  const targetStorage = storage === undefined
    ? (globalThis.navigator?.storage as OpfsStorageLike | undefined)
    : storage;
  if (typeof targetStorage?.getDirectory !== 'function') return null;
  const originRoot = await targetStorage.getDirectory();
  if (!originRoot || typeof originRoot.getDirectoryHandle !== 'function') return null;
  return originRoot.getDirectoryHandle(rootDirName, { create });
}

async function runOpfsProbe(
  storage: OpfsStorageLike | null | undefined,
  rootDirName: string,
): Promise<boolean> {
  let rootDir: OpfsDirectoryHandleLike | null = null;
  const probeFileName = `.zending-opfs-probe-${createSkyboxCacheGeneration().slice(0, 16)}`;
  try {
    rootDir = await resolveStorageRoot(storage, rootDirName, true);
    if (!rootDir) return false;
    const probeHandle = await rootDir.getFileHandle(probeFileName, { create: true });
    if (typeof probeHandle.createWritable !== 'function') return false;
    const writable = await probeHandle.createWritable();
    await writable.write(new Uint8Array([0x5a]));
    await writable.close();
    const verify = await probeHandle.getFile();
    if (verify.size !== 1) return false;
    return true;
  } catch {
    return false;
  } finally {
    if (rootDir) {
      await rootDir.removeEntry(probeFileName).catch(() => undefined);
    }
  }
}

/**
 * 探测当前上下文 OPFS 与 FileSystemFileHandle.createWritable() 是否真实可用。
 * 私密模式、非安全上下文、Safari 缺 createWritable 或配额拒绝时静默返回 false，绝不抛错。
 */
export function probePublishedOpfsSupport(
  options: { storage?: OpfsStorageLike | null; rootDirName?: string } = {},
): Promise<boolean> {
  const rootDirName = options.rootDirName ?? PUBLISHED_OPFS_ROOT_DIR;
  if (options.storage !== undefined) {
    return runOpfsProbe(options.storage, rootDirName);
  }
  let cached = defaultProbeCache.get(rootDirName);
  if (!cached) {
    cached = runOpfsProbe(undefined, rootDirName);
    defaultProbeCache.set(rootDirName, cached);
  }
  return cached;
}

export function resetPublishedOpfsProbeCacheForTests(): void {
  defaultProbeCache.clear();
}

async function writeTextFileAtomically(
  dir: OpfsDirectoryHandleLike,
  fileName: string,
  text: string,
): Promise<void> {
  const handle = await dir.getFileHandle(fileName, { create: true });
  if (typeof handle.createWritable !== 'function') {
    throw new Error('OPFS 不支持 createWritable()。');
  }
  const writable = await handle.createWritable();
  try {
    await writable.write(text);
    await writable.close();
  } catch (error) {
    await writable.abort?.(error).catch(() => undefined);
    throw error;
  }
}

async function readJsonFile<T>(dir: OpfsDirectoryHandleLike, fileName: string): Promise<T | null> {
  try {
    const handle = await dir.getFileHandle(fileName, { create: false });
    const file = await handle.getFile();
    return JSON.parse(await file.text()) as T;
  } catch (error) {
    if (isNotFoundError(error)) return null;
    throw error;
  }
}

async function listChildDirectoryNames(dir: OpfsDirectoryHandleLike): Promise<string[]> {
  const names: string[] = [];
  if (typeof dir.entries === 'function') {
    for await (const [name, handle] of dir.entries()) {
      if (!handle || handle.kind === 'directory') {
        names.push(name);
      }
    }
    return names;
  }
  if (typeof dir.keys === 'function') {
    for await (const name of dir.keys()) {
      names.push(name);
    }
  }
  return names;
}

/** 清理超过 7 天 TTL 且未被其他标签页锁定的历史发布 OPFS 目录。 */
export async function cleanupExpiredPublishedOpfsReleases(
  options: PublishedOpfsCleanupOptions = {},
): Promise<string[]> {
  const rootDirName = options.rootDirName ?? PUBLISHED_OPFS_ROOT_DIR;
  const retentionMs = options.retentionMs ?? PUBLISHED_OPFS_RETENTION_MS;
  const now = options.now ?? Date.now();
  const requireLocks = options.requireLocks ?? true;
  const locks = options.locks === undefined ? globalThis.navigator?.locks : options.locks;
  const removed: string[] = [];

  options.signal?.throwIfAborted();
  if (requireLocks && !locks) return removed;

  let rootDir: OpfsDirectoryHandleLike | null = null;
  try {
    rootDir = await resolveStorageRoot(options.storage, rootDirName, false);
  } catch {
    return removed;
  }
  if (!rootDir) return removed;

  const activeDirNames = new Set<string>();
  if (options.activeReleaseIds) {
    for (const releaseId of options.activeReleaseIds) {
      activeDirNames.add(await normalizeOpfsReleaseDirName(releaseId));
    }
  }

  let dirNames: string[];
  try {
    dirNames = await listChildDirectoryNames(rootDir);
  } catch {
    return removed;
  }

  for (const dirName of dirNames) {
    options.signal?.throwIfAborted();
    if (dirName.startsWith('.') || activeDirNames.has(dirName)) continue;

    const inspectAndRemove = async (): Promise<void> => {
      let releaseDir: OpfsDirectoryHandleLike;
      try {
        releaseDir = await rootDir!.getDirectoryHandle(dirName, { create: false });
      } catch {
        return;
      }
      let meta: OpfsReleaseMeta | null;
      try {
        meta = await readJsonFile<OpfsReleaseMeta>(releaseDir, RELEASE_META_FILE);
      } catch {
        return;
      }
      if (!meta || meta.format !== 'opfs-release-v1' || !Number.isFinite(meta.lastUsed)) return;
      if (now - meta.lastUsed <= retentionMs) return;

      await rootDir!.removeEntry(dirName, { recursive: true });
      removed.push(dirName);
    };

    try {
      if (locks) {
        await locks.request(
          `${rootDirName}:release:${dirName}`,
          { mode: 'exclusive', ifAvailable: true },
          async (lock) => {
            if (!lock) return;
            options.signal?.throwIfAborted();
            await inspectAndRemove();
          },
        );
      } else {
        await inspectAndRemove();
      }
    } catch (error) {
      if (options.signal?.aborted) throw error;
      // 单目录清理失败不影响其他过期目录和主加载流程。
    }
  }

  return removed;
}

/**
 * 按发布版本（releaseId）隔离目录的 OPFS 高速原始资产存储：
 * - 使用代际数据文件 + 末尾元信息指针提交，保证原子写入与崩溃零损坏；
 * - 读取直接返回零拷贝 File/Blob 切片，避免 IndexedDB 序列化与分块拼装开销；
 * - 不可用时由调用方透明回退至并行 IndexedDB 分块存储。
 */
export class PublishedOpfsStore implements PublishedCacheStore {
  private readonly releaseId: string;
  private readonly rootDirName: string;
  private readonly retentionMs: number;
  private readonly writeChunkBytes: number;
  private readonly storage: OpfsStorageLike | null | undefined;
  private readonly locks: LockManager | null | undefined;
  private readonly keyHashCache = new Map<string, string>();
  private readonly controller = new AbortController();
  private dirNamePromise: Promise<string> | null = null;
  private availabilityPromise: Promise<boolean> | null = null;
  private lastTouchedAt = 0;
  private closed = false;

  constructor(options: PublishedOpfsStoreOptions) {
    this.releaseId = options.releaseId;
    this.rootDirName = options.rootDirName ?? PUBLISHED_OPFS_ROOT_DIR;
    this.retentionMs = options.retentionMs ?? PUBLISHED_OPFS_RETENTION_MS;
    this.writeChunkBytes = Math.max(
      64 * 1024,
      Math.floor(options.writeChunkBytes ?? PUBLISHED_OPFS_WRITE_CHUNK_BYTES),
    );
    this.storage = options.storage;
    this.locks = options.locks;
  }

  private checkOpen(): void {
    if (this.closed) {
      throw new DOMException('OPFS 发布缓存已关闭。', 'AbortError');
    }
  }

  private getDirName(): Promise<string> {
    this.dirNamePromise ??= normalizeOpfsReleaseDirName(this.releaseId);
    return this.dirNamePromise;
  }

  private async getEntryHash(key: string): Promise<string> {
    const cached = this.keyHashCache.get(key);
    if (cached) return cached;
    const hash = await hashPublishedBytes(
      new TextEncoder().encode(key),
      this.controller.signal,
    );
    if (this.keyHashCache.size < 4096) {
      this.keyHashCache.set(key, hash);
    }
    return hash;
  }

  private getLocks(): LockManager | null {
    if (this.locks === null) return null;
    return this.locks ?? globalThis.navigator?.locks ?? null;
  }

  async isAvailable(): Promise<boolean> {
    if (this.closed) return false;
    this.availabilityPromise ??= probePublishedOpfsSupport({
      storage: this.storage,
      rootDirName: this.rootDirName,
    });
    return this.availabilityPromise;
  }

  private async openReleaseDir(create: boolean): Promise<OpfsDirectoryHandleLike | null> {
    this.checkOpen();
    if (!(await this.isAvailable())) return null;
    this.checkOpen();
    const rootDir = await resolveStorageRoot(this.storage, this.rootDirName, create);
    if (!rootDir) return null;
    const dirName = await this.getDirName();
    try {
      return await rootDir.getDirectoryHandle(dirName, { create });
    } catch (error) {
      if (!create && isNotFoundError(error)) return null;
      throw error;
    }
  }

  private async touchReleaseMeta(dir: OpfsDirectoryHandleLike, force = false): Promise<void> {
    const now = Date.now();
    if (!force && now - this.lastTouchedAt < RELEASE_TOUCH_INTERVAL_MS) return;
    this.lastTouchedAt = now;
    const dirName = await this.getDirName();
    let createdAt = now;
    try {
      const existing = await readJsonFile<OpfsReleaseMeta>(dir, RELEASE_META_FILE);
      if (existing && Number.isFinite(existing.createdAt)) {
        createdAt = existing.createdAt;
      }
    } catch {
      // 忽略损坏的旧版本元数据并重建。
    }
    const meta: OpfsReleaseMeta = {
      format: 'opfs-release-v1',
      releaseId: this.releaseId,
      dirName,
      createdAt,
      lastUsed: now,
      updatedAt: now,
    };
    await writeTextFileAtomically(dir, RELEASE_META_FILE, JSON.stringify(meta));
  }

  private isValidEntryMeta(meta: unknown, key: string, entryHash: string): meta is OpfsEntryMeta {
    if (!meta || typeof meta !== 'object') return false;
    const candidate = meta as Partial<OpfsEntryMeta>;
    if (
      candidate.format !== OPFS_ENTRY_FORMAT
      || candidate.key !== key
      || typeof candidate.dataFile !== 'string'
      || !Number.isSafeInteger(candidate.size)
      || (candidate.size as number) < 0
      || typeof candidate.type !== 'string'
    ) {
      return false;
    }
    const expectedPattern = new RegExp(`^${entryHash}\\.[a-f0-9]{16,64}\\.bin$`);
    return expectedPattern.test(candidate.dataFile);
  }

  async get(key: string): Promise<OpfsBlobRecord | undefined> {
    this.checkOpen();
    const dir = await this.openReleaseDir(false);
    if (!dir) return undefined;
    const entryHash = await this.getEntryHash(key);
    this.checkOpen();

    let meta: unknown;
    try {
      meta = await readJsonFile<OpfsEntryMeta>(dir, `${entryHash}.meta.json`);
    } catch (error) {
      if (error instanceof SyntaxError) return undefined;
      throw error;
    }
    if (!this.isValidEntryMeta(meta, key, entryHash)) return undefined;

    let file: Blob;
    try {
      const dataHandle = await dir.getFileHandle(meta.dataFile, { create: false });
      file = await dataHandle.getFile();
    } catch (error) {
      if (isNotFoundError(error)) return undefined;
      throw error;
    }
    this.checkOpen();

    if (file.size !== meta.size) return undefined;
    const blob = meta.type && file.type !== meta.type
      ? file.slice(0, file.size, meta.type)
      : file;

    void this.touchReleaseMeta(dir).catch(() => undefined);
    return { blob, type: meta.type, sha256: meta.sha256 };
  }

  async put(key: string, value: unknown, bytes: number): Promise<void> {
    this.checkOpen();
    const record = value as Partial<OpfsBlobRecord> | null | undefined;
    if (!(record?.blob instanceof Blob) || record.blob.size !== bytes || typeof record.type !== 'string') {
      throw new Error('OPFS 发布原始文件记录无效。');
    }
    if (!(await this.isAvailable())) {
      throw new Error('OPFS 不可用。');
    }
    const entryHash = await this.getEntryHash(key);
    const dirName = await this.getDirName();
    const locks = this.getLocks();
    const validRecord: OpfsBlobRecord = {
      blob: record.blob,
      type: record.type,
      sha256: record.sha256,
    };

    if (locks) {
      await locks.request(
        `${this.rootDirName}:${dirName}:write:${entryHash}`,
        { mode: 'exclusive', signal: this.controller.signal },
        () => this.putRecord(key, entryHash, validRecord, bytes),
      );
    } else {
      await this.putRecord(key, entryHash, validRecord, bytes);
    }
  }

  private async putRecord(
    key: string,
    entryHash: string,
    record: OpfsBlobRecord,
    bytes: number,
  ): Promise<void> {
    this.checkOpen();
    const dir = await this.openReleaseDir(true);
    if (!dir) throw new Error('OPFS 目录打开失败。');

    let previousDataFile: string | null = null;
    try {
      const previous = await readJsonFile<OpfsEntryMeta>(dir, `${entryHash}.meta.json`);
      if (this.isValidEntryMeta(previous, key, entryHash)) {
        previousDataFile = previous.dataFile;
      }
    } catch {
      // 损坏的旧元数据忽略，后续覆盖即可。
    }

    const generation = createSkyboxCacheGeneration();
    const dataFile = `${entryHash}.${generation}.bin`;
    const metaFile = `${entryHash}.meta.json`;
    let dataCreated = false;

    try {
      const dataHandle = await dir.getFileHandle(dataFile, { create: true });
      dataCreated = true;
      if (typeof dataHandle.createWritable !== 'function') {
        throw new Error('OPFS 不支持 createWritable()。');
      }
      const writable = await dataHandle.createWritable();
      try {
        if (bytes <= this.writeChunkBytes) {
          this.checkOpen();
          await writable.write(record.blob);
        } else {
          for (let offset = 0; offset < bytes; offset += this.writeChunkBytes) {
            this.checkOpen();
            const end = Math.min(bytes, offset + this.writeChunkBytes);
            await writable.write(record.blob.slice(offset, end));
          }
        }
        this.checkOpen();
        await writable.close();
      } catch (error) {
        await writable.abort?.(error).catch(() => undefined);
        throw error;
      }

      const writtenFile = await dataHandle.getFile();
      if (writtenFile.size !== bytes) {
        throw new Error(`OPFS 写入字节长度不一致：期望 ${bytes}，实际 ${writtenFile.size}。`);
      }

      this.checkOpen();
      const meta: OpfsEntryMeta = {
        format: OPFS_ENTRY_FORMAT,
        key,
        dataFile,
        size: bytes,
        type: record.type,
        sha256: record.sha256,
        updatedAt: Date.now(),
      };
      // 元信息指针最后写入；数据未落盘校验前绝不对外可见。
      await writeTextFileAtomically(dir, metaFile, JSON.stringify(meta));
      await this.touchReleaseMeta(dir, true);
    } catch (error) {
      if (dataCreated) {
        await dir.removeEntry(dataFile).catch(() => undefined);
      }
      throw error;
    }

    if (previousDataFile && previousDataFile !== dataFile) {
      await dir.removeEntry(previousDataFile).catch(() => undefined);
    }
  }

  async delete(key: string): Promise<void> {
    this.checkOpen();
    const dir = await this.openReleaseDir(false);
    if (!dir) return;
    const entryHash = await this.getEntryHash(key);
    let dataFile: string | null = null;
    try {
      const meta = await readJsonFile<OpfsEntryMeta>(dir, `${entryHash}.meta.json`);
      if (this.isValidEntryMeta(meta, key, entryHash)) {
        dataFile = meta.dataFile;
      }
    } catch {
      // 忽略损坏元信息，继续删除文件。
    }
    await dir.removeEntry(`${entryHash}.meta.json`).catch(() => undefined);
    if (dataFile) {
      await dir.removeEntry(dataFile).catch(() => undefined);
    }
  }

  async deleteRelease(targetReleaseId = this.releaseId): Promise<boolean> {
    const dirName = await normalizeOpfsReleaseDirName(targetReleaseId);
    let rootDir: OpfsDirectoryHandleLike | null = null;
    try {
      rootDir = await resolveStorageRoot(this.storage, this.rootDirName, false);
    } catch {
      return false;
    }
    if (!rootDir) return false;

    const removeTarget = async (): Promise<boolean> => {
      try {
        await rootDir!.removeEntry(dirName, { recursive: true });
        return true;
      } catch (error) {
        if (isNotFoundError(error)) return false;
        throw error;
      }
    };

    const locks = this.getLocks();
    if (locks) {
      let deleted = false;
      await locks.request(
        `${this.rootDirName}:release:${dirName}`,
        { mode: 'exclusive', ifAvailable: true },
        async (lock) => {
          if (!lock) return;
          deleted = await removeTarget();
        },
      );
      return deleted;
    }

    return removeTarget();
  }

  async cleanupExpiredReleases(
    options: Omit<PublishedOpfsCleanupOptions, 'rootDirName' | 'storage' | 'locks'> = {},
  ): Promise<string[]> {
    const active = new Set<string>([this.releaseId]);
    if (options.activeReleaseIds) {
      for (const id of options.activeReleaseIds) active.add(id);
    }
    return cleanupExpiredPublishedOpfsReleases({
      ...options,
      activeReleaseIds: active,
      retentionMs: options.retentionMs ?? this.retentionMs,
      rootDirName: this.rootDirName,
      storage: this.storage,
      locks: this.locks,
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.controller.abort();
    this.keyHashCache.clear();
  }
}
