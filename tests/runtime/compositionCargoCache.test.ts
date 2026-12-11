import assert from 'node:assert/strict';
import test from 'node:test';
import type { CompositionDefinition, CompositionLibraryEntry } from '../../electron/shared/compositionTypes.ts';
import type { DeploymentCompositionDocument } from '../../electron/shared/deploymentCompositionUrl.ts';
import { importIsolatedTypeScriptModules } from '../helpers/extensionlessTypeScriptTestBootstrap.ts';

const [
  compositionCargoCache,
  editorAssetUrl,
  runtimeAssetFetch,
  modelTextureAssetUrl,
  runtimeConfig,
  modelGenerator,
  deploymentCompositionUrl,
] = await importIsolatedTypeScriptModules<readonly [
  typeof import('../../src/runtime/babylon/composition/compositionCargoCache'),
  typeof import('../../src/runtime/assets/editorAssetUrl'),
  typeof import('../../src/runtime/assets/runtimeAssetFetch'),
  typeof import('../../src/runtime/assets/modelTextureAssetUrl'),
  typeof import('../../src/player/runtimeConfig'),
  typeof import('../../src/editor/model/modelGenerator'),
  typeof import('../../electron/shared/deploymentCompositionUrl'),
]>([
  'src/runtime/babylon/composition/compositionCargoCache.ts',
  'src/runtime/assets/editorAssetUrl.ts',
  'src/runtime/assets/runtimeAssetFetch.ts',
  'src/runtime/assets/modelTextureAssetUrl.ts',
  'src/player/runtimeConfig.ts',
  'src/editor/model/modelGenerator.ts',
  'electron/shared/deploymentCompositionUrl.ts',
]);

const BASE_ORIGIN = 'https://viewer.example.com/release/';
const ASSET_BASE_URL = new URL('./project/assets/', BASE_ORIGIN);

const PALLET_VIRTUAL_PATH = 'project/assets/models/pallet-01/pallet.glb';
const PALLET_LOGICAL_URL = `editor-asset://local/${encodeURIComponent(PALLET_VIRTUAL_PATH)}`;
const RELATIVE_TEX_VIRTUAL_PATH = 'project/assets/models/pallet-01/textures/label.png';
const RELATIVE_TEX_LOGICAL_URL = `editor-asset://local/${encodeURIComponent(RELATIVE_TEX_VIRTUAL_PATH)}`;
const SYNCED_TEX_VIRTUAL_PATH = 'project/assets/images/logo.png';
const SYNCED_TEX_LOGICAL_URL = `editor-asset://local/${encodeURIComponent(SYNCED_TEX_VIRTUAL_PATH)}`;

const SAMPLE_SHA256 = 'a'.repeat(64);
const MODEL_SHA256 = 'b'.repeat(64);

function createTransform(x = 0) {
  return {
    position: { x, y: 0, z: 0 },
    rotation: { x: 0, y: 0, z: 0 },
    scale: { x: 1, y: 1, z: 1 },
  };
}

function createSampleDefinition(): CompositionDefinition {
  return {
    schemaVersion: 1,
    name: '托盘装箱组合',
    nodes: [
      {
        id: 'node-pallet',
        name: '托盘',
        parentId: null,
        childrenIds: [],
        components: {
          transform: createTransform(0),
          modelAsset: {
            assetCode: '',
            sourcePath: PALLET_LOGICAL_URL,
            sourceUrl: PALLET_LOGICAL_URL,
            assetRevision: 'rev-model-1',
            sourceSnapshot: {
              contentSha256: MODEL_SHA256,
              composition: true,
            },
            lengthUnit: 'meter',
            unitScaleToMeters: 1,
            parameterConfig: {
              schema: 'babylon-editor.model-parameters',
              version: 1,
              parameters: [
                { key: 'labelTex', label: '标签贴图', type: 'texture', defaultValue: 'textures/label.png' },
                { key: 'logoTex', label: '徽标贴图', type: 'texture', defaultValue: 'textures/label.png' },
              ],
              bindings: [],
            },
            parameterValues: {
              labelTex: 'textures/label.png',
              logoTex: SYNCED_TEX_LOGICAL_URL,
            },
          },
        },
      },
      {
        id: 'node-box',
        name: '纸箱',
        parentId: null,
        childrenIds: [],
        components: {
          transform: createTransform(0.5),
          meshRenderer: {
            meshKind: 'cube',
            materialColor: '#8ab4f8',
          },
        },
      },
    ],
  };
}

function createDeploymentDoc(
  libraryId = 'comp-pallet',
  revision = 'rev-01',
  overrides: Partial<DeploymentCompositionDocument> = {},
): DeploymentCompositionDocument {
  return {
    schemaVersion: deploymentCompositionUrl.DEPLOYMENT_COMPOSITION_SCHEMA_VERSION,
    id: libraryId,
    name: '托盘装箱组合',
    revision,
    memberCount: 2,
    definition: createSampleDefinition(),
    updatedAt: '2026-12-04T00:00:00.000Z',
    contentSha256: SAMPLE_SHA256,
    resourceId: '900001',
    resourceType: 'ENV_MODEL',
    remoteRevision: 'r3',
    sourceKey: 'source-key-1',
    ...overrides,
  };
}

function createElectronEntry(libraryId = 'comp-pallet', revision = 'rev-01'): CompositionLibraryEntry {
  return {
    id: libraryId,
    name: '桌面组合',
    revision,
    memberCount: 2,
    definition: createSampleDefinition(),
    packagePath: `C:\\Projects\\Assets\\Compositions\\${libraryId}\\${revision}`,
    updatedAt: '2026-12-04T00:00:00.000Z',
    contentSha256: SAMPLE_SHA256,
    syncStatus: 'local',
  };
}

function installSampleDeploymentManifest(libraryId = 'comp-pallet', revision = 'rev-01'): string {
  const compositionLogicalUrl = deploymentCompositionUrl.createDeploymentCompositionUrl(libraryId, revision);
  const compositionRelativePath = deploymentCompositionUrl.createDeploymentCompositionRelativePath(
    libraryId,
    revision,
  );
  const relativeFromAssets = `./${compositionRelativePath.slice('project/assets/'.length)}`;
  const mappings = runtimeConfig.parseDeploymentAssetManifest(
    {
      version: 1,
      assets: [
        { logicalUrl: compositionLogicalUrl, path: relativeFromAssets },
        { logicalUrl: PALLET_LOGICAL_URL, path: './models/pallet-01/pallet.glb' },
        { logicalUrl: RELATIVE_TEX_LOGICAL_URL, path: './models/pallet-01/textures/label.png' },
        { logicalUrl: SYNCED_TEX_LOGICAL_URL, path: './images/logo.png' },
      ],
    },
    ASSET_BASE_URL,
  );
  editorAssetUrl.installDeploymentAssetManifest(mappings);
  return mappings[compositionLogicalUrl];
}

async function withEnvironment(
  setup: {
    windowValue?: unknown;
    fetchMock?: typeof fetch;
  },
  run: () => Promise<void>,
): Promise<void> {
  const hadWindow = Object.hasOwn(globalThis, 'window');
  const previousWindow = (globalThis as Record<string, unknown>).window;
  const previousFetch = globalThis.fetch;

  if (setup.windowValue === undefined) {
    delete (globalThis as Record<string, unknown>).window;
  } else {
    (globalThis as Record<string, unknown>).window = setup.windowValue;
  }
  if (setup.fetchMock) {
    globalThis.fetch = setup.fetchMock;
  }

  compositionCargoCache.clearCompositionCache();
  editorAssetUrl.clearDeploymentAssetManifest();

  try {
    await run();
  } finally {
    compositionCargoCache.clearCompositionCache();
    editorAssetUrl.clearDeploymentAssetManifest();
    globalThis.fetch = previousFetch;
    if (hadWindow) {
      (globalThis as Record<string, unknown>).window = previousWindow;
    } else {
      delete (globalThis as Record<string, unknown>).window;
    }
  }
}

test('Electron 路径：优先调用 window.editorApi.loadComposition，支持并发去重、失败不缓存与清空重取', async () => {
  let ipcCalls = 0;
  let fetchCalls = 0;
  let resolveFirst!: (entry: CompositionLibraryEntry) => void;
  let mode: 'pending' | 'empty' | 'error' | 'ok' = 'pending';
  const expectedEntry = createElectronEntry('comp-electron', 'v1');

  await withEnvironment(
    {
      windowValue: {
        editorApi: {
          loadComposition: async (libraryId: string, revision?: string) => {
            ipcCalls += 1;
            assert.equal(libraryId, 'comp-electron');
            assert.equal(revision, 'v1');
            if (mode === 'pending') {
              return new Promise<CompositionLibraryEntry>((resolve) => {
                resolveFirst = resolve;
              });
            }
            if (mode === 'empty') {
              return null as unknown as CompositionLibraryEntry;
            }
            if (mode === 'error') {
              throw new Error('桌面 IPC 暂时不可用');
            }
            return expectedEntry;
          },
        },
      },
      fetchMock: (async () => {
        fetchCalls += 1;
        return new Response('{}', { status: 200 });
      }) as typeof fetch,
    },
    async () => {
      installSampleDeploymentManifest('comp-electron', 'v1');

      // 并发调用只发一次 IPC，且完全不触发 fetch
      const p1 = compositionCargoCache.getCompositionLibraryEntry('comp-electron', 'v1');
      const p2 = compositionCargoCache.getCompositionLibraryEntry('comp-electron', 'v1');
      assert.equal(ipcCalls, 1);
      assert.equal(fetchCalls, 0);
      resolveFirst(expectedEntry);
      const [e1, e2] = await Promise.all([p1, p2]);
      assert.equal(e1, expectedEntry);
      assert.equal(e2, expectedEntry);

      // 命中缓存不再发 IPC
      const e3 = await compositionCargoCache.getCompositionLibraryEntry('comp-electron', 'v1');
      assert.equal(e3, expectedEntry);
      assert.equal(ipcCalls, 1);

      // 清空缓存后空返回值报错且不缓存
      compositionCargoCache.clearCompositionCache();
      mode = 'empty';
      await assert.rejects(
        () => compositionCargoCache.getCompositionLibraryEntry('comp-electron', 'v1'),
        /组合库条目不存在：comp-electron（revision v1）。/,
      );
      assert.equal(ipcCalls, 2);

      // IPC 抛错不缓存，后续可重试成功
      mode = 'error';
      await assert.rejects(
        () => compositionCargoCache.getCompositionLibraryEntry('comp-electron', 'v1'),
        /桌面 IPC 暂时不可用/,
      );
      assert.equal(ipcCalls, 3);

      mode = 'ok';
      const retried = await compositionCargoCache.getCompositionLibraryEntry('comp-electron', 'v1');
      assert.equal(retried, expectedEntry);
      assert.equal(ipcCalls, 4);
      assert.equal(fetchCalls, 0);
    },
  );
});

test('Web Viewer 路径：无 window.editorApi 时经部署清单 + fetchRuntimeAsset 加载组合并完整解析成员模型与贴图 URL', async () => {
  const requests: string[] = [];
  const doc = createDeploymentDoc('comp-pallet', 'rev-01');
  let releaseResponse!: (response: Response) => void;

  await withEnvironment(
    {
      windowValue: {},
      fetchMock: (async (input: RequestInfo | URL) => {
        requests.push(String(input));
        return new Promise<Response>((resolve) => {
          releaseResponse = resolve;
        });
      }) as typeof fetch,
    },
    async () => {
      const expectedCompositionUrl = installSampleDeploymentManifest('comp-pallet', 'rev-01');
      assert.equal(
        expectedCompositionUrl,
        'https://viewer.example.com/release/project/assets/compositions/comp-pallet/rev-01/composition.json',
      );

      // 并发请求同一组合只发起一次 fetch
      const first = compositionCargoCache.getCompositionLibraryEntry('comp-pallet', 'rev-01');
      const second = compositionCargoCache.getCompositionLibraryEntry('comp-pallet', 'rev-01');
      assert.deepEqual(requests, [expectedCompositionUrl]);

      releaseResponse(
        new Response(JSON.stringify(doc), {
          status: 200,
          headers: { 'content-type': 'application/json; charset=utf-8' },
        }),
      );

      const [entry1, entry2] = await Promise.all([first, second]);
      assert.equal(entry1, entry2);
      assert.equal(entry1.id, 'comp-pallet');
      assert.equal(entry1.revision, 'rev-01');
      assert.equal(entry1.name, '托盘装箱组合');
      assert.equal(entry1.memberCount, 2);
      assert.equal(entry1.packagePath, '');
      assert.equal(entry1.syncStatus, 'synced');
      assert.equal(entry1.updatedAt, '2026-12-04T00:00:00.000Z');
      assert.equal(entry1.contentSha256, SAMPLE_SHA256);
      assert.equal(entry1.resourceId, '900001');
      assert.equal(entry1.resourceType, 'ENV_MODEL');
      assert.equal(entry1.remoteRevision, 'r3');
      assert.equal(entry1.sourceKey, 'source-key-1');

      // 校验组合成员 modelAsset 可通过现有模型模板与贴图解析管线（无二次拼接或丢 manifest 映射）
      const palletNode = entry1.definition.nodes.find((node) => node.id === 'node-pallet');
      assert.ok(palletNode);
      const sanitized = modelGenerator.sanitizeModelAssetTemplate(palletNode.components.modelAsset);
      assert.ok(sanitized, '部署版组合成员 modelAsset 必须通过 sanitizeModelAssetTemplate');
      assert.equal(sanitized.parameterValues?.labelTex, 'textures/label.png');
      assert.equal(sanitized.parameterValues?.logoTex, SYNCED_TEX_LOGICAL_URL);
      assert.equal(
        editorAssetUrl.resolveRuntimeAssetUrl(sanitized.sourceUrl),
        'https://viewer.example.com/release/project/assets/models/pallet-01/pallet.glb',
      );
      assert.equal(
        modelTextureAssetUrl.resolveModelTextureAssetUrl(String(sanitized.parameterValues?.labelTex), {
          sourceUrl: sanitized.sourceUrl,
          assetRevision: sanitized.assetRevision,
        }),
        'https://viewer.example.com/release/project/assets/models/pallet-01/textures/label.png?assetRevision=rev-model-1',
      );
      assert.equal(
        modelTextureAssetUrl.resolveModelTextureAssetUrl(String(sanitized.parameterValues?.logoTex), {
          sourceUrl: sanitized.sourceUrl,
          assetRevision: sanitized.assetRevision,
        }),
        'https://viewer.example.com/release/project/assets/images/logo.png?assetRevision=rev-model-1',
      );

      // 命中缓存不再 fetch；清空缓存后重新 fetch
      await compositionCargoCache.getCompositionLibraryEntry('comp-pallet', 'rev-01');
      assert.equal(requests.length, 1);

      compositionCargoCache.clearCompositionCache();
      const reloadedPromise = compositionCargoCache.getCompositionLibraryEntry('comp-pallet', 'rev-01');
      assert.equal(requests.length, 2);
      releaseResponse(new Response(JSON.stringify(doc), { status: 200 }));
      const reloaded = await reloadedPromise;
      assert.equal(reloaded.id, 'comp-pallet');
    },
  );
});

test('Web Viewer 路径：接入 PublishedAssetCache 时经由 fetchRuntimeAsset 读取并传递 10 MB 限额', async () => {
  const doc = createDeploymentDoc('comp-cache', 'rev-02');
  const cacheCalls: Array<{ url: string; maxBytes?: number }> = [];
  let rawFetchCalls = 0;

  await withEnvironment(
    {
      windowValue: {},
      fetchMock: (async () => {
        rawFetchCalls += 1;
        throw new Error('已安装发布缓存时不应绕过 fetchRuntimeAsset');
      }) as typeof fetch,
    },
    async () => {
      const expectedUrl = installSampleDeploymentManifest('comp-cache', 'rev-02');
      const uninstallCache = runtimeAssetFetch.installPublishedAssetCache({
        fetch: async (url, _init, _onProgress, maxBytes) => {
          cacheCalls.push({ url, maxBytes });
          return new Response(JSON.stringify(doc), { status: 200 });
        },
      } as unknown as Parameters<typeof runtimeAssetFetch.installPublishedAssetCache>[0]);

      try {
        const entry = await compositionCargoCache.getCompositionLibraryEntry('comp-cache', 'rev-02');
        assert.equal(entry.id, 'comp-cache');
        assert.equal(rawFetchCalls, 0);
        assert.deepEqual(cacheCalls, [{ url: expectedUrl, maxBytes: 10 * 1024 * 1024 }]);
      } finally {
        uninstallCache();
      }
    },
  );
});

test('异常场景：未命中部署清单或非法标识段立即拒绝且不发起 fetch，补装清单后可重试成功', async () => {
  let fetchCalls = 0;
  const doc = createDeploymentDoc('comp-missing', 'rev-01');

  await withEnvironment(
    {
      windowValue: undefined,
      fetchMock: (async () => {
        fetchCalls += 1;
        return new Response(JSON.stringify(doc), { status: 200 });
      }) as typeof fetch,
    },
    async () => {
      // 未安装部署清单
      await assert.rejects(
        () => compositionCargoCache.getCompositionLibraryEntry('comp-missing', 'rev-01'),
        /部署资源清单缺少组合定义：comp-missing（revision rev-01）。/,
      );
      assert.equal(fetchCalls, 0);

      // 已安装清单但不包含该组合
      installSampleDeploymentManifest('other-comp', 'rev-99');
      await assert.rejects(
        () => compositionCargoCache.getCompositionLibraryEntry('comp-missing', 'rev-01'),
        /部署资源清单缺少组合定义：comp-missing（revision rev-01）。/,
      );
      assert.equal(fetchCalls, 0);

      // 非法 libraryId / revision 段
      await assert.rejects(
        () => compositionCargoCache.getCompositionLibraryEntry('../evil', 'rev-01'),
        /组合 libraryId格式无效/,
      );
      await assert.rejects(
        () => compositionCargoCache.getCompositionLibraryEntry('comp-missing', 'rev/01'),
        /组合 revision格式无效/,
      );
      assert.equal(fetchCalls, 0);

      // 补装清单后，先前的失败未被缓存，重试可成功
      installSampleDeploymentManifest('comp-missing', 'rev-01');
      const loaded = await compositionCargoCache.getCompositionLibraryEntry('comp-missing', 'rev-01');
      assert.equal(loaded.id, 'comp-missing');
      assert.equal(fetchCalls, 1);
    },
  );
});

test('异常场景：HTTP 失败、网络错误与损坏 UTF-8/JSON 不缓存失败 Promise，恢复后可重试', async () => {
  const validDoc = createDeploymentDoc('comp-errors', 'rev-01');
  const responses: Array<() => Promise<Response>> = [
    async () => new Response('Not Found', { status: 404 }),
    async () => new Response('Server Error', { status: 500 }),
    async () => {
      throw new TypeError('network down');
    },
    async () => new Response(new Uint8Array([0xff, 0xfe, 0xfd]), { status: 200 }),
    async () => new Response('{broken json', { status: 200 }),
    async () => new Response(JSON.stringify(validDoc), { status: 200 }),
  ];
  let callIndex = 0;

  await withEnvironment(
    {
      windowValue: {},
      fetchMock: (async () => {
        const handler = responses[callIndex++];
        assert.ok(handler, '意外的多余 fetch 调用');
        return handler();
      }) as typeof fetch,
    },
    async () => {
      installSampleDeploymentManifest('comp-errors', 'rev-01');

      await assert.rejects(
        () => compositionCargoCache.getCompositionLibraryEntry('comp-errors', 'rev-01'),
        /读取组合定义失败（HTTP 404）/,
      );
      await assert.rejects(
        () => compositionCargoCache.getCompositionLibraryEntry('comp-errors', 'rev-01'),
        /读取组合定义失败（HTTP 500）/,
      );
      await assert.rejects(
        () => compositionCargoCache.getCompositionLibraryEntry('comp-errors', 'rev-01'),
        /network down/,
      );
      await assert.rejects(
        () => compositionCargoCache.getCompositionLibraryEntry('comp-errors', 'rev-01'),
        /不是有效的 UTF-8 文本/,
      );
      await assert.rejects(
        () => compositionCargoCache.getCompositionLibraryEntry('comp-errors', 'rev-01'),
        /组合定义 JSON 解析失败/,
      );

      // 全部异常均未永久缓存，第 6 次重试成功
      const entry = await compositionCargoCache.getCompositionLibraryEntry('comp-errors', 'rev-01');
      assert.equal(entry.id, 'comp-errors');
      assert.equal(callIndex, 6);
    },
  );
});

test('异常场景：校验拒绝非法 schemaVersion、标识不匹配、缺失成员与非法成员模型 URL', async () => {
  const cases: Array<{ label: string; payload: unknown; expectedError: RegExp }> = [
    {
      label: '顶层非对象',
      payload: ['not-an-object'],
      expectedError: /组合定义格式无效/,
    },
    {
      label: '不支持的 schemaVersion',
      payload: { ...createDeploymentDoc('comp-validate', 'rev-01'), schemaVersion: 2 },
      expectedError: /schemaVersion 不受支持/,
    },
    {
      label: 'id/revision 不匹配',
      payload: createDeploymentDoc('comp-other', 'rev-01'),
      expectedError: /标识与请求不匹配/,
    },
    {
      label: '空名称',
      payload: createDeploymentDoc('comp-validate', 'rev-01', { name: '   ' }),
      expectedError: /缺少有效名称/,
    },
    {
      label: '非法 memberCount',
      payload: createDeploymentDoc('comp-validate', 'rev-01', { memberCount: -1 }),
      expectedError: /memberCount 无效/,
    },
    {
      label: '非法 resourceType',
      payload: { ...createDeploymentDoc('comp-validate', 'rev-01'), resourceType: 'MODEL' },
      expectedError: /resourceType 无效/,
    },
    {
      label: '缺少成员（仅 1 个有效模型）',
      payload: createDeploymentDoc('comp-validate', 'rev-01', {
        definition: {
          schemaVersion: 1,
          name: '单成员组合',
          nodes: [createSampleDefinition().nodes[0]],
        },
      }),
      expectedError: /至少需要两个有效模型/,
    },
    {
      label: '成员缺少可复用模型组件',
      payload: createDeploymentDoc('comp-validate', 'rev-01', {
        definition: {
          schemaVersion: 1,
          name: '空节点组合',
          nodes: [
            {
              id: 'empty-1',
              name: '空节点',
              parentId: null,
              childrenIds: [],
              components: { transform: createTransform(0) },
            },
            createSampleDefinition().nodes[1],
          ],
        },
      }),
      expectedError: /不是可复用模型/,
    },
    {
      label: '成员 modelAsset 缺少部署虚拟 URL（残留本机路径）',
      payload: createDeploymentDoc('comp-validate', 'rev-01', {
        definition: {
          schemaVersion: 1,
          name: '未脱敏组合',
          nodes: [
            {
              ...createSampleDefinition().nodes[0],
              components: {
                transform: createTransform(0),
                modelAsset: {
                  sourcePath: 'C:\\local\\pallet.glb',
                  sourceUrl: 'file:///C:/local/pallet.glb',
                  lengthUnit: 'meter',
                  unitScaleToMeters: 1,
                },
              },
            },
            createSampleDefinition().nodes[1],
          ],
        },
      }),
      expectedError: /缺少有效的部署模型地址/,
    },
  ];

  let nextPayload: unknown = null;
  await withEnvironment(
    {
      windowValue: {},
      fetchMock: (async () => new Response(JSON.stringify(nextPayload), { status: 200 })) as typeof fetch,
    },
    async () => {
      installSampleDeploymentManifest('comp-validate', 'rev-01');
      for (const item of cases) {
        nextPayload = item.payload;
        await assert.rejects(
          () => compositionCargoCache.getCompositionLibraryEntry('comp-validate', 'rev-01'),
          item.expectedError,
          `应拒绝：${item.label}`,
        );
      }

      // 全部校验失败均未污染缓存，合法数据立即成功
      nextPayload = createDeploymentDoc('comp-validate', 'rev-01');
      const ok = await compositionCargoCache.getCompositionLibraryEntry('comp-validate', 'rev-01');
      assert.equal(ok.id, 'comp-validate');
    },
  );
});

test('缓存竞态：清空缓存后旧请求的晚到失败不会删除新请求的缓存项', async () => {
  const doc = createDeploymentDoc('comp-race', 'rev-01');
  let rejectStale!: (reason: Error) => void;
  let callCount = 0;

  await withEnvironment(
    {
      windowValue: {},
      fetchMock: (async () => {
        callCount += 1;
        if (callCount === 1) {
          return new Promise<Response>((_resolve, reject) => {
            rejectStale = reject;
          });
        }
        return new Response(JSON.stringify(doc), { status: 200 });
      }) as typeof fetch,
    },
    async () => {
      installSampleDeploymentManifest('comp-race', 'rev-01');

      const stalePromise = compositionCargoCache.getCompositionLibraryEntry('comp-race', 'rev-01');
      compositionCargoCache.clearCompositionCache();

      const freshEntry = await compositionCargoCache.getCompositionLibraryEntry('comp-race', 'rev-01');
      assert.equal(freshEntry.id, 'comp-race');

      rejectStale(new Error('stale failure'));
      await assert.rejects(() => stalePromise, /stale failure/);

      // 新缓存仍完好，不会触发第 3 次 fetch
      const cachedAgain = await compositionCargoCache.getCompositionLibraryEntry('comp-race', 'rev-01');
      assert.equal(cachedAgain, freshEntry);
      assert.equal(callCount, 2);
    },
  );
});
