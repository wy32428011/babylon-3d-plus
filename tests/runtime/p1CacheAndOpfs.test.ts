import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import test from 'node:test';
import ts from 'typescript';
import { DracoDecoder } from '@babylonjs/core/Meshes/Compression/dracoDecoder.js';
import type { MeshData } from '@babylonjs/core/Meshes/Compression/dracoDecoder.types.js';
import { MeshoptCompression } from '@babylonjs/core/Meshes/Compression/meshoptCompression.js';
import { KTX2Decoder } from '@babylonjs/ktx2decoder';
import type { IDecodedData } from '@babylonjs/core/Materials/Textures/ktx2decoderTypes.js';
import { PublishedAssetCache, type PublishedCacheStore } from '../../src/runtime/assets/publishedAssetCache.ts';
import {
  configurePublishedBlobHashWorkerForTests,
  disposePublishedBlobHashWorker,
  getPublishedBlobHashDiagnostics,
  hashPublishedBlob,
  hashPublishedBytes,
  PUBLISHED_BLOB_HASH_NATIVE_MAX_BYTES,
  type PublishedBlobHashWorkerLike,
} from '../../src/runtime/assets/publishedBlobHash.ts';
import {
  createPublishedBlobHashWorkerMessageHandler,
  type PublishedBlobHashWorkerRequest,
  type PublishedBlobHashWorkerResponse,
} from '../../src/runtime/assets/publishedBlobHash.worker.ts';
import {
  cleanupExpiredPublishedOpfsReleases,
  probePublishedOpfsSupport,
  PublishedOpfsStore,
  PUBLISHED_OPFS_RETENTION_MS,
  resetPublishedOpfsProbeCacheForTests,
  type OpfsDirectoryHandleLike,
  type OpfsFileHandleLike,
  type OpfsStorageLike,
  type OpfsWritableLike,
} from '../../src/runtime/assets/publishedOpfsStore.ts';
import { PublishedRawStore } from '../../src/runtime/assets/publishedRawStore.ts';

const projectRoot = new URL('../../', import.meta.url);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (/^@babylonjs\/(?:core|loaders)\//.test(specifier) && !specifier.endsWith('.js')) {
      return next(`${specifier}.js`, context);
    }
    if (
      specifier.startsWith('.')
      && context.parentURL?.startsWith(projectRoot.href)
      && !context.parentURL.includes('/node_modules/')
    ) {
      const candidate = new URL(specifier, context.parentURL);
      if (!existsSync(candidate) && existsSync(new URL(`${candidate.href}.ts`))) {
        return { url: new URL(`${candidate.href}.ts`).href, shortCircuit: true };
      }
      if (
        !existsSync(candidate)
        && candidate.href.endsWith('.js')
        && existsSync(new URL(candidate.href.replace(/\.js$/, '.ts')))
      ) {
        return { url: new URL(candidate.href.replace(/\.js$/, '.ts')).href, shortCircuit: true };
      }
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.startsWith(projectRoot.href) && url.endsWith('.ts') && !url.includes('/node_modules/')) {
      const raw = readFileSync(new URL(url), 'utf8').replaceAll(
        'import.meta.env',
        "({ DEV: false, BASE_URL: '/' })",
      );
      return {
        format: 'module',
        shortCircuit: true,
        source: ts.transpileModule(raw, {
          compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
        }).outputText,
      };
    }
    return next(url, context);
  },
});

let EDITOR_DECODE_CACHE_DATABASE: typeof import('../../src/editor/runtime/editorBabylonDecodeCache.ts').EDITOR_DECODE_CACHE_DATABASE;
let EDITOR_DECODE_CACHE_LOCAL_STORAGE_KEY: typeof import('../../src/editor/runtime/editorBabylonDecodeCache.ts').EDITOR_DECODE_CACHE_LOCAL_STORAGE_KEY;
let EDITOR_DECODE_CACHE_MAX_BYTES: typeof import('../../src/editor/runtime/editorBabylonDecodeCache.ts').EDITOR_DECODE_CACHE_MAX_BYTES;
let EditorDecodedIndexedDbStore: typeof import('../../src/editor/runtime/editorBabylonDecodeCache.ts').EditorDecodedIndexedDbStore;
let acquireEditorBabylonDecodeCache: typeof import('../../src/editor/runtime/editorBabylonDecodeCache.ts').acquireEditorBabylonDecodeCache;
let getEditorBabylonDecodeCacheDiagnostics: typeof import('../../src/editor/runtime/editorBabylonDecodeCache.ts').getEditorBabylonDecodeCacheDiagnostics;
let installEditorBabylonDecodeCache: typeof import('../../src/editor/runtime/editorBabylonDecodeCache.ts').installEditorBabylonDecodeCache;
let resetEditorBabylonDecodeCacheForTests: typeof import('../../src/editor/runtime/editorBabylonDecodeCache.ts').resetEditorBabylonDecodeCacheForTests;
let resolveEditorBabylonDecodeCacheDisableReason: typeof import('../../src/editor/runtime/editorBabylonDecodeCache.ts').resolveEditorBabylonDecodeCacheDisableReason;
let stableDecodeSignatureStringify: typeof import('../../src/player/publishedBabylonCache.ts').stableDecodeSignatureStringify;

try {
  ({
    EDITOR_DECODE_CACHE_DATABASE,
    EDITOR_DECODE_CACHE_LOCAL_STORAGE_KEY,
    EDITOR_DECODE_CACHE_MAX_BYTES,
    EditorDecodedIndexedDbStore,
    acquireEditorBabylonDecodeCache,
    getEditorBabylonDecodeCacheDiagnostics,
    installEditorBabylonDecodeCache,
    resetEditorBabylonDecodeCacheForTests,
    resolveEditorBabylonDecodeCacheDisableReason,
  } = await import('../../src/editor/runtime/editorBabylonDecodeCache.ts'));
  ({ stableDecodeSignatureStringify } = await import('../../src/player/publishedBabylonCache.ts'));
} finally {
  hooks.deregister();
}

type MemoryChunkStore = PublishedCacheStore & {
  records: Map<string, unknown>;
  delete(key: string): Promise<void>;
  close(): void;
};

function createMemoryChunkStore(): MemoryChunkStore {
  const records = new Map<string, unknown>();
  return {
    records,
    async get(key: string) {
      return records.get(key);
    },
    async put(key: string, value: unknown) {
      records.set(key, value);
    },
    async delete(key: string) {
      records.delete(key);
    },
    close() {},
  };
}

type MockOpfsNode =
  | { kind: 'directory'; children: Map<string, MockOpfsNode> }
  | { kind: 'file'; data: Uint8Array<ArrayBuffer> };

type MockOpfsFaults = {
  supportCreateWritable?: boolean;
  failWriteOnce?: Error;
  failWriteAlways?: Error;
  failReadOnce?: Error;
  failGetDirectory?: Error;
  corruptWrittenSize?: boolean;
};

/** 完整内存模拟 OPFS（含 createWritable / abort / 递归删除 / 故障注入）。 */
function createMockOpfsStorage(faults: MockOpfsFaults = {}): {
  storage: OpfsStorageLike;
  rootNode: { kind: 'directory'; children: Map<string, MockOpfsNode> };
  faults: MockOpfsFaults;
} {
  const rootNode: { kind: 'directory'; children: Map<string, MockOpfsNode> } = {
    kind: 'directory',
    children: new Map(),
  };
  const state = { supportCreateWritable: true, ...faults };

  const makeFileHandle = (
    name: string,
    node: { kind: 'file'; data: Uint8Array<ArrayBuffer> },
  ): OpfsFileHandleLike => {
    const handle: OpfsFileHandleLike = {
      kind: 'file',
      name,
      async getFile() {
        if (state.failReadOnce && !name.startsWith('.zending-opfs-probe-')) {
          const error = state.failReadOnce;
          state.failReadOnce = undefined;
          throw error;
        }
        return new Blob([node.data]);
      },
    };
    if (state.supportCreateWritable) {
      handle.createWritable = async (): Promise<OpfsWritableLike> => {
        const chunks: Uint8Array[] = [];
        let closed = false;
        let aborted = false;
        return {
          async write(data) {
            if (closed || aborted) throw new Error('Writable stream already closed.');
            if (!name.startsWith('.zending-opfs-probe-')) {
              if (state.failWriteAlways) throw state.failWriteAlways;
              if (state.failWriteOnce) {
                const error = state.failWriteOnce;
                state.failWriteOnce = undefined;
                throw error;
              }
            }
            if (typeof data === 'string') {
              chunks.push(new TextEncoder().encode(data));
            } else if (data instanceof Blob) {
              chunks.push(new Uint8Array(await data.arrayBuffer()));
            } else if (data instanceof ArrayBuffer) {
              chunks.push(new Uint8Array(data.slice(0)));
            } else if (ArrayBuffer.isView(data)) {
              chunks.push(new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)));
            }
          },
          async close() {
            if (closed || aborted) return;
            closed = true;
            const total = chunks.reduce((sum, item) => sum + item.byteLength, 0);
            const merged = new Uint8Array(
              state.corruptWrittenSize && !name.startsWith('.zending-opfs-probe-') && total > 0
                ? total - 1
                : total,
            );
            let offset = 0;
            for (const chunk of chunks) {
              const limit = Math.min(chunk.byteLength, merged.byteLength - offset);
              if (limit <= 0) break;
              merged.set(chunk.subarray(0, limit), offset);
              offset += limit;
            }
            node.data = merged;
          },
          async abort() {
            aborted = true;
            chunks.length = 0;
          },
        };
      };
    }
    return handle;
  };

  const makeDirHandle = (
    name: string,
    dirNode: { kind: 'directory'; children: Map<string, MockOpfsNode> },
  ): OpfsDirectoryHandleLike => ({
    kind: 'directory',
    name,
    async getDirectoryHandle(childName, options) {
      const existing = dirNode.children.get(childName);
      if (existing) {
        if (existing.kind !== 'directory') {
          throw new DOMException('Not a directory', 'TypeMismatchError');
        }
        return makeDirHandle(childName, existing);
      }
      if (!options?.create) {
        throw new DOMException(`Directory not found: ${childName}`, 'NotFoundError');
      }
      const created: { kind: 'directory'; children: Map<string, MockOpfsNode> } = {
        kind: 'directory',
        children: new Map(),
      };
      dirNode.children.set(childName, created);
      return makeDirHandle(childName, created);
    },
    async getFileHandle(childName, options) {
      const existing = dirNode.children.get(childName);
      if (existing) {
        if (existing.kind !== 'file') {
          throw new DOMException('Not a file', 'TypeMismatchError');
        }
        return makeFileHandle(childName, existing);
      }
      if (!options?.create) {
        throw new DOMException(`File not found: ${childName}`, 'NotFoundError');
      }
      const created: { kind: 'file'; data: Uint8Array<ArrayBuffer> } = {
        kind: 'file',
        data: new Uint8Array(0),
      };
      dirNode.children.set(childName, created);
      return makeFileHandle(childName, created);
    },
    async removeEntry(childName, options) {
      const existing = dirNode.children.get(childName);
      if (!existing) {
        throw new DOMException(`Entry not found: ${childName}`, 'NotFoundError');
      }
      if (existing.kind === 'directory' && existing.children.size > 0 && !options?.recursive) {
        throw new DOMException('Directory not empty', 'InvalidModificationError');
      }
      dirNode.children.delete(childName);
    },
    async *entries() {
      for (const [childName, child] of dirNode.children.entries()) {
        yield [
          childName,
          child.kind === 'directory' ? makeDirHandle(childName, child) : makeFileHandle(childName, child),
        ] as [string, OpfsDirectoryHandleLike | OpfsFileHandleLike];
      }
    },
  });

  const storage: OpfsStorageLike = {
    async getDirectory() {
      if (state.failGetDirectory) throw state.failGetDirectory;
      return makeDirHandle('', rootNode);
    },
  };

  return { storage, rootNode, faults: state };
}

/** 模拟支持多表、getAll 与 LRU 淘汰的轻量 IndexedDB。 */
function installMockIndexedDb(t: test.TestContext): {
  databases: Map<string, Map<string, Map<string, unknown>>>;
} {
  const databases = new Map<string, Map<string, Map<string, unknown>>>();
  const original = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');

  const createRequest = <T>(compute: () => T): IDBRequest<T> => {
    const request = {
      result: undefined as unknown as T,
      error: null as DOMException | null,
      onsuccess: null as ((event: Event) => void) | null,
      onerror: null as ((event: Event) => void) | null,
    };
    queueMicrotask(() => {
      try {
        request.result = compute();
        request.onsuccess?.({} as Event);
      } catch (error) {
        request.error = error instanceof DOMException ? error : new DOMException(String(error));
        request.onerror?.({} as Event);
      }
    });
    return request as unknown as IDBRequest<T>;
  };

  Object.defineProperty(globalThis, 'indexedDB', {
    configurable: true,
    value: {
      open(name: string) {
        const stores = databases.get(name) ?? new Map<string, Map<string, unknown>>();
        databases.set(name, stores);
        const db = {
          objectStoreNames: {
            contains: (storeName: string) => stores.has(storeName),
          },
          createObjectStore(storeName: string) {
            if (!stores.has(storeName)) stores.set(storeName, new Map());
            return {};
          },
          transaction(storeNames: string[], _mode: IDBTransactionMode) {
            let pendingCount = 0;
            let completed = false;
            let aborted = false;
            const tx = {
              error: null as DOMException | null,
              oncomplete: null as (() => void) | null,
              onabort: null as (() => void) | null,
              onerror: null as (() => void) | null,
              abort() {
                if (aborted || completed) return;
                aborted = true;
                queueMicrotask(() => tx.onabort?.());
              },
              objectStore(storeName: string) {
                if (!storeNames.includes(storeName)) throw new Error(`Store ${storeName} not in transaction`);
                const map = stores.get(storeName)!;
                const track = <T>(fn: () => T) => {
                  pendingCount += 1;
                  const req = createRequest(fn);
                  const origOnSuccess = req.onsuccess;
                  const done = () => {
                    pendingCount -= 1;
                    if (pendingCount === 0 && !aborted && !completed) {
                      queueMicrotask(() => {
                        if (pendingCount === 0 && !aborted && !completed) {
                          completed = true;
                          tx.oncomplete?.();
                        }
                      });
                    }
                  };
                  const proxyReq = {
                    get result() {
                      return req.result;
                    },
                    set onsuccess(cb: ((event: Event) => void) | null) {
                      req.onsuccess = (ev) => {
                        cb?.(ev);
                        origOnSuccess?.call(req, ev);
                        done();
                      };
                    },
                    set onerror(cb: ((event: Event) => void) | null) {
                      req.onerror = (ev) => {
                        tx.error = req.error;
                        cb?.(ev);
                        tx.onerror?.();
                        tx.abort();
                      };
                    },
                  };
                  // 未挂载 onsuccess 的写请求也必须在完成后推进事务。
                  req.onsuccess = () => done();
                  return proxyReq as unknown as IDBRequest<T>;
                };
                return {
                  get: (key: string) => track(() => structuredClone(map.get(key))),
                  getAll: () => track(() => [...map.values()].map((item) => structuredClone(item))),
                  put: (value: unknown, key?: string) =>
                    track(() => {
                      const resolvedKey =
                        key ?? (value && typeof value === 'object' ? String((value as { key?: string }).key) : '');
                      map.set(resolvedKey, structuredClone(value));
                      return resolvedKey;
                    }),
                  delete: (key: string) =>
                    track(() => {
                      map.delete(key);
                      return undefined;
                    }),
                  clear: () =>
                    track(() => {
                      map.clear();
                      return undefined;
                    }),
                };
              },
            };
            return tx;
          },
          close() {},
          onversionchange: null as (() => void) | null,
        };

        const openReq = {
          result: db,
          error: null,
          onupgradeneeded: null as (() => void) | null,
          onsuccess: null as (() => void) | null,
          onerror: null as (() => void) | null,
          onblocked: null as (() => void) | null,
        };
        queueMicrotask(() => {
          if (stores.size === 0) openReq.onupgradeneeded?.();
          openReq.onsuccess?.();
        });
        return openReq;
      },
    },
  });

  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'indexedDB', original);
    else Reflect.deleteProperty(globalThis, 'indexedDB');
  });

  return { databases };
}

test('P1-6.1: PublishedRawStore.get() 以受控并发度 4 并行暖读分块并在乱序完成时严格保序重组', async () => {
  const store = createMemoryChunkStore();
  const payload = Array.from({ length: 10 }, (_, idx) => `C${idx}-payload-`).join('');
  const chunkSize = 11; // 10 个分块
  const writer = new PublishedRawStore('parallel-read-db', store, chunkSize);
  await writer.put('env.glb', { blob: new Blob([payload]), type: 'model/gltf-binary', sha256: 'sha-env' }, payload.length);

  let inFlight = 0;
  let maxInFlight = 0;
  let chunkGets = 0;
  const originalGet = store.get.bind(store);
  store.get = async (key: string) => {
    if (!key.includes(':chunk:')) return originalGet(key);
    chunkGets += 1;
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    const chunkIndex = Number(key.split(':').at(-1));
    // 故意让后序分块先返回、前序分块后返回，验证固定槽位保序重组。
    const delayMs = (10 - chunkIndex) * 4;
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    try {
      return await originalGet(key);
    } finally {
      inFlight -= 1;
    }
  };

  const reader = new PublishedRawStore('parallel-read-db', store, chunkSize);
  const restored = (await reader.get('env.glb')) as { blob: Blob; type: string; sha256: string };
  assert.equal(chunkGets, 10);
  assert.equal(maxInFlight, 4, '默认暖读并发度应精确受控为 4');
  assert.equal(await restored.blob.text(), payload, '乱序完成仍须严格按原 chunk 索引保序重组');
  assert.equal(restored.type, 'model/gltf-binary');
  assert.equal(restored.sha256, 'sha-env');
  assert.equal(reader.getDiagnostics().idbHits, 1);

  // 验证缺块早停与存储异常传播 / close 中止语义。
  const keys = [...store.records.keys()].filter((key) => key.includes(':chunk:'));
  store.records.delete(keys[3]);
  assert.equal(await reader.get('env.glb'), undefined, '缺块必须返回 undefined');

  const failingStore = createMemoryChunkStore();
  await new PublishedRawStore('err-db', failingStore, 4).put(
    'a',
    { blob: new Blob(['0123456789ab']), type: 'application/octet-stream' },
    12,
  );
  const baseGet = failingStore.get.bind(failingStore);
  failingStore.get = async (key: string) => {
    if (key.endsWith(':1')) throw new Error('disk-io-error');
    return baseGet(key);
  };
  await assert.rejects(new PublishedRawStore('err-db', failingStore, 4).get('a'), /disk-io-error/);

  const closable = new PublishedRawStore('close-db', store, chunkSize);
  closable.close();
  await assert.rejects(closable.get('env.glb'), { name: 'AbortError' });
});

test('P1-6.2: PublishedOpfsStore 能力探测、原子代际写入、精确读取、deleteRelease 与 7 天 TTL 过期清理', async (t) => {
  t.after(() => resetPublishedOpfsProbeCacheForTests());

  // 1. 各种不可用环境（无 getDirectory / 缺 createWritable / 私密模式拒绝）均静默返回 false。
  assert.equal(await probePublishedOpfsSupport({ storage: null }), false);
  assert.equal(await probePublishedOpfsSupport({ storage: {} }), false);
  const noWritable = createMockOpfsStorage({ supportCreateWritable: false });
  assert.equal(await probePublishedOpfsSupport({ storage: noWritable.storage }), false);
  const denied = createMockOpfsStorage({
    failGetDirectory: new DOMException('Private mode denied', 'SecurityError'),
  });
  assert.equal(await probePublishedOpfsSupport({ storage: denied.storage }), false);

  // 2. 正常探测通过且探针临时文件自动清理。
  const mock = createMockOpfsStorage();
  assert.equal(await probePublishedOpfsSupport({ storage: mock.storage }), true);
  const rootDirNode = mock.rootNode.children.get('zending-published-releases-v1');
  assert.equal(rootDirNode?.kind, 'directory');
  assert.equal(rootDirNode.kind === 'directory' ? rootDirNode.children.size : -1, 0, '探针文件应已清理');

  // 3. 按 releaseId 隔离、原子写入、覆盖保留旧版防崩溃损坏、精确还原 Blob 与 type。
  const storeA = new PublishedOpfsStore({ releaseId: 'release-alpha', storage: mock.storage, locks: null });
  const storeB = new PublishedOpfsStore({ releaseId: 'release-beta', storage: mock.storage, locks: null });
  const bytesA = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
  await storeA.put('model.glb', { blob: new Blob([bytesA]), type: 'model/gltf-binary', sha256: 'hash-v1' }, bytesA.byteLength);
  assert.equal(await storeB.get('model.glb'), undefined, '不同 releaseId 目录必须严格隔离');

  const loadedA = await storeA.get('model.glb');
  assert.ok(loadedA);
  assert.equal(loadedA.type, 'model/gltf-binary');
  assert.equal(loadedA.blob.type, 'model/gltf-binary');
  assert.equal(loadedA.sha256, 'hash-v1');
  assert.deepEqual(new Uint8Array(await loadedA.blob.arrayBuffer()), bytesA);

  // 覆盖写中途失败时不得损坏已提交的旧版文件。
  mock.faults.failWriteOnce = new DOMException('Quota exceeded', 'QuotaExceededError');
  const nextBytes = new Uint8Array([9, 9, 9, 9]);
  await assert.rejects(
    storeA.put('model.glb', { blob: new Blob([nextBytes]), type: 'model/gltf-binary', sha256: 'hash-v2' }, nextBytes.byteLength),
    { name: 'QuotaExceededError' },
  );
  const intact = await storeA.get('model.glb');
  assert.ok(intact);
  assert.equal(intact.sha256, 'hash-v1');
  assert.deepEqual(new Uint8Array(await intact.blob.arrayBuffer()), bytesA);

  // 4. 写入校验大小不符时拒绝提交且不残留可读记录。
  mock.faults.corruptWrittenSize = true;
  await assert.rejects(
    storeB.put('broken.glb', { blob: new Blob([new Uint8Array(10)]), type: 'application/octet-stream' }, 10),
    /字节长度不一致/,
  );
  mock.faults.corruptWrittenSize = false;
  assert.equal(await storeB.get('broken.glb'), undefined);

  // 5. 7 天 TTL 过期清理与 deleteRelease。
  await storeB.put('ok.glb', { blob: new Blob(['ok']), type: 'model/gltf-binary' }, 2);
  const expiredStore = new PublishedOpfsStore({ releaseId: 'release-expired', storage: mock.storage, locks: null });
  await expiredStore.put('old.glb', { blob: new Blob(['old']), type: 'model/gltf-binary' }, 3);

  // 把 release-expired 的 lastUsed 改写为 8 天前，验证仅清理过期目录。
  const futureNow = Date.now() + PUBLISHED_OPFS_RETENTION_MS + 60_000;
  // 先刷新 storeA 与 storeB 的 lastUsed 到 futureNow 附近，确保仅 release-expired 超期。
  const rootChildren = (mock.rootNode.children.get('zending-published-releases-v1') as {
    kind: 'directory';
    children: Map<string, MockOpfsNode>;
  }).children;
  const expiredDir = rootChildren.get('release-expired') as { kind: 'directory'; children: Map<string, MockOpfsNode> };
  const expiredMetaFile = expiredDir.children.get('_release.json') as { kind: 'file'; data: Uint8Array };
  const expiredMeta = JSON.parse(new TextDecoder().decode(expiredMetaFile.data));
  expiredMeta.lastUsed = Date.now() - PUBLISHED_OPFS_RETENTION_MS - 1_000;
  expiredMetaFile.data = new TextEncoder().encode(JSON.stringify(expiredMeta));

  const removed = await cleanupExpiredPublishedOpfsReleases({
    storage: mock.storage,
    locks: null,
    requireLocks: false,
    activeReleaseIds: ['release-alpha'],
    now: Date.now(),
  });
  assert.deepEqual(removed, ['release-expired']);
  assert.equal(rootChildren.has('release-expired'), false);
  assert.equal(rootChildren.has('release-alpha'), true);
  assert.equal(rootChildren.has('release-beta'), true);
  assert.ok(futureNow > Date.now());

  assert.equal(await storeB.deleteRelease(), true);
  assert.equal(await storeB.deleteRelease(), false);
  assert.equal(rootChildren.has('release-beta'), false);

  storeA.close();
  storeB.close();
  expiredStore.close();
});

test('P1-6.2: PublishedRawStore 与 PublishedAssetCache 优先走 OPFS，遇不可用或 I/O 异常 100% 透明回退并行 IDB', async (t) => {
  // 场景 A：PublishedRawStore 集成 OPFS，优先绕开 IDB；OPFS 写失败自动回退 IDB。
  const mock = createMockOpfsStorage();
  const idb = createMemoryChunkStore();
  const opfs = new PublishedOpfsStore({ releaseId: 'rel-fast', storage: mock.storage, locks: null });
  const raw = new PublishedRawStore('rel-fast', idb, 4, { opfs });

  await raw.put('a.glb', { blob: new Blob(['hello-opfs']), type: 'model/gltf-binary', sha256: 'h1' }, 10);
  assert.equal(idb.records.size, 0, 'OPFS 可用时写入应直接落 OPFS，不占 IDB 分块');
  const fromOpfs = (await raw.get('a.glb')) as { blob: Blob; sha256: string };
  assert.equal(await fromOpfs.blob.text(), 'hello-opfs');
  assert.equal(raw.getDiagnostics().opfsHits, 1);
  assert.equal(raw.getDiagnostics().opfsWrites, 1);

  // 注入 OPFS 写入配额故障，必须静默降级并透明回退写入 IDB，绝不抛错。
  mock.faults.failWriteAlways = new DOMException('OPFS quota full', 'QuotaExceededError');
  await raw.put('b.glb', { blob: new Blob(['fallback-idb']), type: 'model/gltf-binary', sha256: 'h2' }, 12);
  assert.ok(idb.records.size > 0, 'OPFS 异常后必须回退写入 IDB 分块');
  const fromIdb = (await raw.get('b.glb')) as { blob: Blob; sha256: string };
  assert.equal(await fromIdb.blob.text(), 'fallback-idb');
  assert.equal(raw.getDiagnostics().opfsFallbacks, 1);
  assert.equal(raw.getDiagnostics().idbWrites, 1);
  assert.equal(raw.getDiagnostics().idbHits, 1);
  raw.close();

  // 场景 B：PublishedAssetCache 上层集成 OPFS + IDB 双层与历史 IDB 暖缓存回读。
  const urlA = 'https://viewer.test/release/project/assets/env.glb';
  const urlB = 'https://viewer.test/release/project/assets/legacy.glb';
  const shaA = createHash('sha256').update('opfs-asset-body').digest('hex');
  const shaB = createHash('sha256').update('idb-legacy-body').digest('hex');

  const cacheOpfsMock = createMockOpfsStorage();
  const idbBacking = createMemoryChunkStore();
  const idbRaw = new PublishedRawStore('rel-cache', idbBacking, 8);
  const cacheOpfs = new PublishedOpfsStore({ releaseId: 'rel-cache', storage: cacheOpfsMock.storage, locks: null });

  let networkCalls = 0;
  t.mock.method(globalThis, 'fetch', async (input: unknown) => {
    networkCalls += 1;
    if (String(input).includes('env.glb')) return new Response('opfs-asset-body');
    return new Response('idb-legacy-body');
  });

  const cache = new PublishedAssetCache({
    baseUrl: 'https://viewer.test/release/',
    revision: 'r-opfs',
    assetBase: 'project/assets/',
    documentUrls: [],
    resources: new Map([
      [urlA, { size: 15, sha256: shaA }],
      [urlB, { size: 15, sha256: shaB }],
    ]),
    rawStore: idbRaw,
    opfsStore: cacheOpfs,
  });

  try {
    // 预写入一条仅存在于旧 IDB 的暖缓存，验证 OPFS miss 时无缝回读 IDB 且不联网。
    const legacyKey = `${JSON.stringify(['https://viewer.test/release/', 'r-opfs'])}:resource:${urlB}`;
    await idbRaw.put(legacyKey, { blob: new Blob(['idb-legacy-body']), type: 'model/gltf-binary', sha256: shaB }, 15);
    assert.equal(await (await cache.fetch(urlB)).text(), 'idb-legacy-body');
    assert.equal(networkCalls, 0, '历史 IDB 暖缓存应在 OPFS 未命中时直接复用');

    // 新资源冷下载后写进 OPFS，不触碰 IDB；再次读取直接 OPFS 命中。
    assert.equal(await (await cache.fetch(urlA)).text(), 'opfs-asset-body');
    await cache.flushPendingWrites();
    assert.equal(networkCalls, 1);
    assert.equal(cache.getStorageDiagnostics().opfsWrites, 1);
    assert.equal(await (await cache.fetch(urlA)).text(), 'opfs-asset-body');
    assert.equal(cache.getStorageDiagnostics().opfsHits, 1);
    assert.equal(networkCalls, 1);

    // 注入 OPFS 读异常（针对已写入 OPFS 的 urlA），验证静默回退至 IDB/网络且不触发致命 storageFailures。
    const keyA = `${JSON.stringify(['https://viewer.test/release/', 'r-opfs'])}:resource:${urlA}`;
    await idbRaw.put(keyA, { blob: new Blob(['opfs-asset-body']), type: 'model/gltf-binary', sha256: shaA }, 15);
    cacheOpfsMock.faults.failReadOnce = new Error('OPFS transient read failure');
    assert.equal(await (await cache.fetch(urlA)).text(), 'opfs-asset-body');
    assert.equal(cache.getStorageDiagnostics().opfsFallbacks, 1);
    assert.equal(cache.metrics.storageFailures, 0, 'OPFS 回退 IDB 成功不应记为致命存储故障');
    assert.equal(networkCalls, 1, 'OPFS 读异常后应直接回退 IDB 暖读，无需重新联网');
  } finally {
    cache.dispose();
  }
});

test('P1-6.3: 大文件 SHA-256 走 Worker 流式分块消除整包 arrayBuffer 峰值，支持取消、空闲释放与无 Worker 回退', async (t) => {
  t.after(() => {
    configurePublishedBlobHashWorkerForTests({ factory: null });
    disposePublishedBlobHashWorker();
  });

  // 1. 真实 Worker 消息处理器驱动 Mock Worker：验证 > 4 MiB 大文件绝不调用整包 blob.arrayBuffer()。
  let workerCreated = 0;
  let workerTerminated = 0;
  let chunkMessages = 0;
  let maxChunkByteLength = 0;
  const cancelledJobs: number[] = [];

  const createRealProtocolMockWorker = (): PublishedBlobHashWorkerLike => {
    workerCreated += 1;
    const listeners = new Map<string, Set<(event: unknown) => void>>();
    const dispatch = (type: string, event: unknown) => {
      for (const listener of listeners.get(type) ?? []) listener(event);
    };
    const handler = createPublishedBlobHashWorkerMessageHandler((response: PublishedBlobHashWorkerResponse) => {
      queueMicrotask(() => dispatch('message', { data: response }));
    });
    return {
      postMessage(request: PublishedBlobHashWorkerRequest) {
        if (request.type === 'chunk') {
          chunkMessages += 1;
          maxChunkByteLength = Math.max(maxChunkByteLength, request.chunk.byteLength);
        } else if (request.type === 'cancel') {
          cancelledJobs.push(request.jobId);
        }
        queueMicrotask(() => handler(request));
      },
      addEventListener(type, listener) {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(listener);
      },
      terminate() {
        workerTerminated += 1;
      },
    };
  };

  configurePublishedBlobHashWorkerForTests({
    factory: createRealProtocolMockWorker,
    idleTimeoutMs: 30,
  });

  // 构造 5 MiB + 123 字节（超过 4 MiB 阈值），并拦截整包 blob.arrayBuffer() 以确保 0 次整包读取。
  const largeSize = PUBLISHED_BLOB_HASH_NATIVE_MAX_BYTES + 1024 * 1024 + 123;
  const largeBytes = new Uint8Array(largeSize);
  for (let i = 0; i < largeBytes.length; i += 1) {
    largeBytes[i] = (i * 131 + 7) & 0xff;
  }
  const expectedLargeSha = createHash('sha256').update(largeBytes).digest('hex');
  const largeBlob = new Blob([largeBytes]);
  let wholeArrayBufferCalls = 0;
  const origArrayBuffer = largeBlob.arrayBuffer.bind(largeBlob);
  largeBlob.arrayBuffer = async () => {
    wholeArrayBufferCalls += 1;
    return origArrayBuffer();
  };

  const workerDigest = await hashPublishedBlob(largeBlob);
  assert.equal(workerDigest, expectedLargeSha, 'Worker 流式 SHA-256 必须与标准 SHA-256 100% 一致');
  assert.equal(wholeArrayBufferCalls, 0, '> 4 MiB 大文件绝不允许调用整包 blob.arrayBuffer()');
  assert.equal(workerCreated, 1);
  assert.equal(chunkMessages, 2, '5 MiB+ 文件按 4 MiB 分片应切为 2 片送入 Worker');
  assert.ok(maxChunkByteLength <= 4 * 1024 * 1024);

  // 同时验证大内存缓冲 hashPublishedBytes 走 Worker 且不破坏源 Uint8Array 所有权。
  const bytesDigest = await hashPublishedBytes(largeBytes);
  assert.equal(bytesDigest, expectedLargeSha);
  assert.equal(largeBytes.byteLength, largeSize, '分片拷贝送 Worker 不得 detach 调用方原始缓冲');

  // 空闲超时后自动 terminate 释放 Worker。
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(workerTerminated, 1, '空闲窗口后应自动释放 SHA-256 Worker');
  assert.equal(getPublishedBlobHashDiagnostics().hasLiveWorker, false);

  // 2. 验证中途 AbortSignal 取消会向 Worker 发 cancel 并立即 reject AbortError。
  const abortController = new AbortController();
  configurePublishedBlobHashWorkerForTests({
    factory: () => {
      const listeners = new Map<string, Set<(event: unknown) => void>>();
      return {
        postMessage(request) {
          if (request.type === 'init') {
            queueMicrotask(() => {
              for (const fn of listeners.get('message') ?? []) {
                fn({ data: { type: 'ack', jobId: request.jobId } });
              }
            });
          } else if (request.type === 'chunk') {
            abortController.abort();
          } else if (request.type === 'cancel') {
            cancelledJobs.push(request.jobId);
          }
        },
        addEventListener(type, listener) {
          let set = listeners.get(type);
          if (!set) {
            set = new Set();
            listeners.set(type, set);
          }
          set.add(listener);
        },
        terminate() {},
      };
    },
    idleTimeoutMs: 30,
  });
  await assert.rejects(hashPublishedBlob(largeBlob, abortController.signal), { name: 'AbortError' });
  assert.ok(cancelledJobs.length >= 1, '中止计算必须向 Worker 投递 cancel');

  // 3. Worker 构造抛错（模拟 CSP 受限）且无 crypto.subtle（模拟内网 HTTP）时自动回退异步分片，结果 100% 一致。
  configurePublishedBlobHashWorkerForTests({
    factory: () => {
      throw new Error('CSP blocked Worker');
    },
  });
  const cryptoDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  try {
    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: undefined });
    const sample = Uint8Array.from({ length: 300_000 }, (_, i) => (i * 17 + 3) & 0xff);
    const expectedSample = createHash('sha256').update(sample).digest('hex');
    assert.equal(await hashPublishedBlob(new Blob([sample]), undefined, 65_536), expectedSample);
    assert.equal(await hashPublishedBytes(sample, undefined, 65_536), expectedSample);
  } finally {
    if (cryptoDescriptor) Object.defineProperty(globalThis, 'crypto', cryptoDescriptor);
    else Reflect.deleteProperty(globalThis, 'crypto');
  }
});

test('P1-6.4: 编辑器 Draco/Meshopt/KTX2 解码持久化缓存幂等安装、严格键值隔离、A/B 开关、独立库 LRU 与 SceneViewPanel 最小接线', async (t) => {
  const originalDraco = DracoDecoder.prototype.decodeMeshToMeshDataAsync;
  const originalMeshopt = MeshoptCompression.prototype.decodeGltfBufferAsync;
  const originalKtx = KTX2Decoder.prototype.decode;

  t.after(() => {
    resetEditorBabylonDecodeCacheForTests();
    DracoDecoder.prototype.decodeMeshToMeshDataAsync = originalDraco;
    MeshoptCompression.prototype.decodeGltfBufferAsync = originalMeshopt;
    KTX2Decoder.prototype.decode = originalKtx;
  });

  // 1. Node / 无 IndexedDB 环境下静默跳过，不污染 Babylon 原型。
  resetEditorBabylonDecodeCacheForTests();
  const skipped = installEditorBabylonDecodeCache();
  assert.equal(skipped.active, false);
  assert.equal(skipped.disableReason, 'indexeddb-unavailable');
  assert.equal(DracoDecoder.prototype.decodeMeshToMeshDataAsync, originalDraco);

  // 2. A/B 开关验证：localStorage 与 env 可显式禁用。
  const prevLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const prevEnv = process.env.ZENDING_EDITOR_DECODE_CACHE;
  try {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: { getItem: (key: string) => (key === EDITOR_DECODE_CACHE_LOCAL_STORAGE_KEY ? 'off' : null) },
    });
    assert.equal(
      resolveEditorBabylonDecodeCacheDisableReason({ store: createMemoryChunkStore() }),
      'local-storage-disabled',
    );
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: { getItem: () => null },
    });
    process.env.ZENDING_EDITOR_DECODE_CACHE = '0';
    assert.equal(
      resolveEditorBabylonDecodeCacheDisableReason({ store: createMemoryChunkStore() }),
      'env-disabled',
    );
  } finally {
    if (prevLocalStorage) Object.defineProperty(globalThis, 'localStorage', prevLocalStorage);
    else Reflect.deleteProperty(globalThis, 'localStorage');
    if (prevEnv === undefined) delete process.env.ZENDING_EDITOR_DECODE_CACHE;
    else process.env.ZENDING_EDITOR_DECODE_CACHE = prevEnv;
  }

  // 3. 注入内存存储测试 Draco / Meshopt / KTX2 持久化命中、版本隔离、内容 SHA-256 隔离、能力参数排序稳定性与幂等租约。
  let dracoCalls = 0;
  let meshoptCalls = 0;
  let ktxCalls = 0;

  DracoDecoder.prototype.decodeMeshToMeshDataAsync = async function () {
    dracoCalls += 1;
    const mesh: MeshData = {
      totalVertices: 3,
      indices: new Uint16Array([0, 1, 2]),
      attributes: [
        {
          kind: 'position',
          data: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
          size: 3,
          byteOffset: 0,
          byteStride: 12,
          normalized: false,
        },
      ],
    };
    return mesh;
  };

  MeshoptCompression.prototype.decodeGltfBufferAsync = async function (_source, count, stride) {
    meshoptCalls += 1;
    return Uint8Array.from({ length: count * stride }, (_, idx) => (idx + meshoptCalls) & 0xff);
  };

  KTX2Decoder.prototype.decode = async function () {
    ktxCalls += 1;
    const decoded: IDecodedData = {
      width: 4,
      height: 4,
      transcodedFormat: 1,
      transcoderName: 'mock-ktx2',
      isInGammaSpace: true,
      hasAlpha: false,
      mipmaps: [{ data: new Uint8Array([10, 20, 30, 40]), width: 4, height: 4 }],
    };
    return decoded;
  };

  const sharedBacking = createMemoryChunkStore();
  // 深拷贝模拟 IndexedDB structuredClone 跨读取实例隔离。
  const isolatedStore: PublishedCacheStore = {
    async get(key) {
      return structuredClone(sharedBacking.records.get(key));
    },
    async put(key, value) {
      sharedBacking.records.set(key, structuredClone(value));
    },
    close() {},
  };

  const lease1 = acquireEditorBabylonDecodeCache({ store: isolatedStore, decoderVersion: '9.12.0' });
  const wrappedDracoAfterLease1 = DracoDecoder.prototype.decodeMeshToMeshDataAsync;
  const lease2 = acquireEditorBabylonDecodeCache({ store: isolatedStore, decoderVersion: '9.12.0' });
  assert.equal(lease1.active, true);
  assert.equal(lease2.active, true);
  assert.equal(
    DracoDecoder.prototype.decodeMeshToMeshDataAsync,
    wrappedDracoAfterLease1,
    '幂等租约不得重复叠套原型包装',
  );

  // Draco：首读 miss + 写盘，次读 hit，修改调用方返回缓冲不污染缓存，输入字节改变触发 miss。
  const dracoInputA = new Uint8Array([1, 2, 3, 4]);
  const dracoInputB = new Uint8Array([1, 2, 3, 5]);
  const fakeDraco = Object.create(DracoDecoder.prototype) as DracoDecoder;
  const mesh1 = await fakeDraco.decodeMeshToMeshDataAsync(dracoInputA, { position: 0 }, { position: false });
  await lease1.flushPendingWrites();
  (mesh1.indices as Uint16Array)[0] = 999;
  const mesh2 = await fakeDraco.decodeMeshToMeshDataAsync(dracoInputA, { position: 0 }, { position: false });
  assert.equal(dracoCalls, 1, '同输入+同版本 Draco 二次解码应命中持久化缓存');
  assert.equal((mesh2.indices as Uint16Array)[0], 0, '缓存命中返回须与前次实例严格隔离');
  await fakeDraco.decodeMeshToMeshDataAsync(dracoInputB, { position: 0 }, { position: false });
  assert.equal(dracoCalls, 2, '输入字节 SHA-256 变更必须失效并重新解码');

  // Meshopt：同参数命中，格式参数（filter/mode）变更必须 miss。
  const fakeMeshopt = Object.create(MeshoptCompression.prototype) as MeshoptCompression;
  const meshoptInput = new Uint8Array([7, 8, 9, 10]);
  await fakeMeshopt.decodeGltfBufferAsync(meshoptInput, 2, 4, 'ATTRIBUTES', 'NONE');
  await lease1.flushPendingWrites();
  await fakeMeshopt.decodeGltfBufferAsync(meshoptInput, 2, 4, 'ATTRIBUTES', 'NONE');
  assert.equal(meshoptCalls, 1);
  await fakeMeshopt.decodeGltfBufferAsync(meshoptInput, 2, 4, 'ATTRIBUTES', 'OCTAHEDRAL');
  assert.equal(meshoptCalls, 2, 'Meshopt filter 变更必须隔离缓存键');

  // KTX2：能力对象键序不同仍稳定命中；能力值变更必须 miss。
  const fakeKtx = Object.create(KTX2Decoder.prototype) as KTX2Decoder;
  const ktxInput = new Uint8Array([0xab, 0x4b, 0x54, 0x58]);
  assert.equal(
    stableDecodeSignatureStringify({ b: 1, a: true }),
    stableDecodeSignatureStringify({ a: true, b: 1 }),
  );
  await fakeKtx.decode(ktxInput, { bptc: true, astc: false });
  await lease1.flushPendingWrites();
  await fakeKtx.decode(ktxInput, { astc: false, bptc: true });
  assert.equal(ktxCalls, 1, 'GPU 能力对象属性顺序不同仍应命中同一缓存键');
  await fakeKtx.decode(ktxInput, { astc: true, bptc: true });
  assert.equal(ktxCalls, 2, 'GPU 能力变更必须隔离缓存键，防跨显卡格式污染');

  const diag = getEditorBabylonDecodeCacheDiagnostics();
  assert.equal(diag.databaseName, EDITOR_DECODE_CACHE_DATABASE);
  assert.equal(diag.maxBytes, EDITOR_DECODE_CACHE_MAX_BYTES);
  assert.equal(diag.metrics.dracoHits, 1);
  assert.equal(diag.metrics.meshoptHits, 1);
  assert.equal(diag.metrics.ktx2Hits, 1);

  // 引用计数租约释放：释放第 1 个租约保持活动，释放第 2 个租约彻底卸载。
  lease1.release();
  assert.equal(getEditorBabylonDecodeCacheDiagnostics().installed, true);
  lease2.release();
  assert.equal(getEditorBabylonDecodeCacheDiagnostics().installed, false);

  // 升级解码器版本后，同共享存储中的旧缓存绝不误命中！
  const nextVersionHandle = installEditorBabylonDecodeCache({
    store: isolatedStore,
    decoderVersion: '9.13.0-next',
  });
  assert.equal(nextVersionHandle.active, true);
  await fakeDraco.decodeMeshToMeshDataAsync(dracoInputA, { position: 0 }, { position: false });
  assert.equal(dracoCalls, 3, '解码器版本升级必须严格隔离旧版本缓存，防止陈旧解码污染');
  nextVersionHandle.dispose();

  // 4. 独立 IndexedDB 库名与 LRU 容量上限淘汰验证。
  const { databases } = installMockIndexedDb(t);
  const idbStore = new EditorDecodedIndexedDbStore({
    maxBytes: 10,
    maxEntryBytes: 6,
    maxEntries: 2,
  });
  await idbStore.put('k1', new Uint8Array([1, 2, 3, 4, 5]), 5);
  await new Promise((resolve) => setTimeout(resolve, 5));
  await idbStore.put('k2', new Uint8Array([6, 7, 8, 9, 10]), 5);
  await new Promise((resolve) => setTimeout(resolve, 5));
  // 写入第 3 条（5 字节）超出 10 字节与 2 条上限，必须按 LRU 淘汰最旧的 k1。
  await idbStore.put('k3', new Uint8Array([11, 12, 13, 14, 15]), 5);
  assert.equal(await idbStore.get('k1'), undefined, '超出配额应按 LRU 淘汰最久未用条目');
  assert.deepEqual(await idbStore.get('k2'), new Uint8Array([6, 7, 8, 9, 10]));
  assert.deepEqual(await idbStore.get('k3'), new Uint8Array([11, 12, 13, 14, 15]));
  assert.equal(databases.has(EDITOR_DECODE_CACHE_DATABASE), true, '应写入编辑器专属独立库');
  assert.equal(databases.has('zending-published-assets-v1'), false, '绝不能触碰 Web Viewer 发布库');
  idbStore.close();

  // 5. 验证 SceneViewPanel.tsx 仅做最小接线，完整保留 P0-4 并发/分类门/首屏门控逻辑，
  // 且 publishedRawStore / publishedBabylonCache / publishedBlobHash 均只做懒加载拆分以守住首屏体积预算。
  const [panelSource, rawStoreSource, viewerCacheSource, blobHashSource] = await Promise.all([
    readFile(new URL('../../src/editor/panels/SceneViewPanel.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../../src/runtime/assets/publishedRawStore.ts', import.meta.url), 'utf8'),
    readFile(new URL('../../src/player/publishedBabylonCache.ts', import.meta.url), 'utf8'),
    readFile(new URL('../../src/runtime/assets/publishedBlobHash.ts', import.meta.url), 'utf8'),
  ]);
  assert.match(panelSource, /acquireEditorBabylonDecodeCache/);
  assert.match(panelSource, /runtime\.setAssetLoadConcurrency\(6\);/);
  assert.match(panelSource, /runtime\.setDeferCargoPreloadInInitialLoad\(true\);/);
  assert.match(panelSource, /runtime\.setPreparationClassificationEnabled\(true\);/);
  assert.doesNotMatch(panelSource, /cargoPreload\.pendingCount === 0/);
  assert.doesNotMatch(rawStoreSource, /^import\s+\{[^}]*\}\s+from\s+['"]\.\/publishedOpfsStore/m);
  assert.doesNotMatch(viewerCacheSource, /^import\s+\{[^}]*\}\s+from\s+['"]\.\.\/runtime\/assets\/publishedOpfsStore/m);
  assert.doesNotMatch(blobHashSource, /^import\s+\{[^}]*\}\s+from\s+['"]\.\/publishedBlobHashFallback/m);
  assert.match(rawStoreSource, /import\(['"]\.\/publishedOpfsStore\.ts['"]\)/);
  assert.match(viewerCacheSource, /import\(['"]\.\.\/runtime\/assets\/publishedOpfsStore\.ts['"]\)/);
  assert.match(blobHashSource, /import\(['"]\.\/publishedBlobHashFallback\.ts['"]\)/);
});
