import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { encodeModelGlb, readModelGlb } from '../../scripts/lib/phase2AssetSemantics.mjs';
import {
  DEFAULT_EXTERNAL_SPATIAL_CHUNK_CELL_SIZE_METERS,
  SPATIAL_CHUNK_MANIFEST_VERSION,
  exportExternalEnvironmentSpatialChunks,
  optimizeEnvironmentSpatialChunks,
  verifySpatialChunkOutput,
} from '../../scripts/lib/phase2EnvironmentSpatialChunk.mjs';
import {
  DIST_COLD_HOT_MANIFEST_FORMAT,
  DIST_COLD_HOT_MANIFEST_VERSION,
  SCENE_META_COLD_CHUNK_KEY,
  readDistColdHotManifestFromDirectory,
  reconstructSceneDocumentFromColdHot,
  reconstructSceneDocumentFromDirectory,
  resolveDistColdHotSplitEnabled,
  splitSceneDocumentForDist,
  writeDistColdHotManifestToDirectory,
  type SceneDocumentLike,
  type SceneFileEnvelopeLike,
} from '../../electron/ipc/distColdHotManifestSplitter.ts';
import { VramBudgetLedger } from '../../src/runtime/assets/vramBudgetLedger.ts';
import {
  SpatialChunkStreamingController,
  validateSpatialChunkHysteresis,
  type SpatialChunkManifest,
  type StreamableAssetContainer,
  type StreamableTextureHandle,
} from '../../src/runtime/babylon/streaming/SpatialChunkStreamingController.ts';

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

function makeSyntheticPng(width: number, height: number, fill: number): Buffer {
  const buf = Buffer.alloc(33 + 64, fill);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  buf[24] = 8;
  buf[25] = 6;
  return buf;
}

function buildMultiCellEnvironmentFixtureGlb() {
  const positions = new Float32Array([
    0, 0, 0,
    2, 0, 0,
    0, 2, 0,
  ]);
  const normals = new Float32Array([
    0, 0, 1,
    0, 0, 1,
    0, 0, 1,
  ]);
  const uvs = new Float32Array([
    0, 0,
    1, 0,
    0, 1,
  ]);
  const indices = new Uint16Array([0, 1, 2]);
  const animInput = new Float32Array([0, 1]);
  const animOutput = new Float32Array([0, 0, 0, 2, 0, 0]);
  const sharedPng = makeSyntheticPng(32, 32, 0x42);
  const privatePngCellA = makeSyntheticPng(16, 16, 0x77);

  const segments = [
    Buffer.from(positions.buffer),
    Buffer.from(normals.buffer),
    Buffer.from(uvs.buffer),
    Buffer.from(indices.buffer),
    Buffer.from(animInput.buffer),
    Buffer.from(animOutput.buffer),
    sharedPng,
    privatePngCellA,
  ];
  let offset = 0;
  const bufferViews = segments.map((seg) => {
    const view = { buffer: 0, byteOffset: offset, byteLength: seg.length };
    offset = Math.ceil((offset + seg.length) / 4) * 4;
    return view;
  });
  const binary = Buffer.alloc(offset);
  segments.forEach((seg, idx) => seg.copy(binary, bufferViews[idx].byteOffset));

  const json = {
    asset: { version: '2.0', generator: 'p2-chunk-streaming-fixture' },
    scene: 0,
    scenes: [{ nodes: [0, 1, 2, 3, 4, 5] }],
    nodes: [
      // cell (0, 0): 2 个同材质（含 1 个负缩放镜像）+ 1 个使用私有纹理的静态节点
      { name: 'cell00_shared_a', mesh: 0, translation: [4, 0, 5] },
      { name: 'cell00_shared_mirrored', mesh: 0, translation: [8, 0, 6], scale: [-1, 1, 1] },
      { name: 'cell00_private', mesh: 1, translation: [12, 0, 10] },
      // cell (1, 0): 跨块复用 sharedPng
      { name: 'cell10_shared', mesh: 0, translation: [55, 0, 10] },
      // cell (-1, 1): 负 X 坐标格，复用 sharedPng
      { name: 'cellNeg11_shared', mesh: 0, translation: [-25, 0, 48] },
      // 非静态动画节点，应完整保留在 chunk_nonstatic.glb
      { name: 'animated_crane', mesh: 0, translation: [10, 6, 10] },
    ],
    meshes: [
      {
        name: 'mesh_shared_mat',
        primitives: [
          {
            attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 },
            indices: 3,
            material: 0,
          },
        ],
      },
      {
        name: 'mesh_private_mat',
        primitives: [
          {
            attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 },
            indices: 3,
            material: 1,
          },
        ],
      },
    ],
    materials: [
      {
        name: 'mat_shared',
        pbrMetallicRoughness: {
          baseColorTexture: { index: 0 },
          metallicFactor: 0.1,
          roughnessFactor: 0.7,
        },
      },
      {
        name: 'mat_private',
        pbrMetallicRoughness: {
          baseColorTexture: { index: 1 },
          metallicFactor: 0.5,
          roughnessFactor: 0.4,
        },
      },
    ],
    textures: [{ source: 0 }, { source: 1 }],
    images: [
      { name: 'floor_shared.png', bufferView: 6, mimeType: 'image/png' },
      { name: 'panel_private.png', bufferView: 7, mimeType: 'image/png' },
    ],
    animations: [
      {
        name: 'crane_slide',
        samplers: [{ input: 4, output: 5, interpolation: 'LINEAR' }],
        channels: [{ sampler: 0, target: { node: 5, path: 'translation' } }],
      },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [2, 2, 0] },
      { bufferView: 1, componentType: 5126, count: 3, type: 'VEC3' },
      { bufferView: 2, componentType: 5126, count: 3, type: 'VEC2' },
      { bufferView: 3, componentType: 5123, count: 3, type: 'SCALAR' },
      { bufferView: 4, componentType: 5126, count: 2, type: 'SCALAR', min: [0], max: [1] },
      { bufferView: 5, componentType: 5126, count: 2, type: 'VEC3' },
    ],
    bufferViews,
    buffers: [{ byteLength: binary.length }],
  };

  return {
    glb: encodeModelGlb(json, binary),
    sharedPngSha256: sha256(sharedPng),
    privatePngSha256: sha256(privatePngCellA),
  };
}

function createRichSceneDocument(): SceneDocumentLike {
  return {
    id: 'scene_factory_001',
    name: '一号总装车间',
    selectedEntityId: 'entity_motor_1',
    entityIds: ['folder_line_a', 'entity_motor_1', 'entity_motor_2', 'entity_screen_1', 'entity_locator_1'],
    entities: {
      folder_line_a: {
        id: 'folder_line_a',
        name: 'A 产线分组',
        isFolder: true,
        visible: true,
        locked: false,
        parentId: null,
        childrenIds: ['entity_motor_1', 'entity_motor_2'],
        components: {
          transform: {
            position: { x: 0, y: 0, z: 0 },
            rotation: { x: 0, y: 0, z: 0 },
            scale: { x: 1, y: 1, z: 1 },
          },
          compositeDevice: {
            role: 'line-root',
            tags: ['painting', 'critical'],
          },
        },
      },
      entity_motor_1: {
        id: 'entity_motor_1',
        name: '一号堆垛机',
        visible: true,
        locked: false,
        parentId: 'folder_line_a',
        childrenIds: [],
        compositionNodeId: 'comp_node_1',
        customBusinessTag: { department: 'MES', shift: 2 },
        components: {
          transform: {
            position: { x: 12, y: 0, z: 15 },
            rotation: { x: 0, y: 1.57, z: 0 },
            scale: { x: 1, y: 1, z: 1 },
          },
          modelAsset: {
            deviceType: 'STACKER',
            sourcePath: 'Assets/Models/stacker/model.glb',
            sourceUrl: 'editor-asset://local/Assets/Models/stacker/model.glb',
            assetCode: 'DDJ-001',
            assetRevision: 'rev-2026-01',
            lengthUnit: 'm',
            unitScaleToMeters: 1,
            parameterConfig: {
              parameters: [
                { key: 'mastHeight', label: '立柱高度', defaultValue: 18.5, unit: 'm' },
                { key: 'forkStroke', label: '货叉行程', defaultValue: 1.6, unit: 'm' },
              ],
            },
            parameterValues: {
              mastHeight: 22.0,
              forkStroke: 1.8,
              description: '长段业务参数说明'.repeat(40),
            },
            scriptAssets: [
              { path: 'scripts/stackerDrive.ts', sourceUrl: 'editor-asset://local/s.ts', name: 'stackerDrive.ts' },
            ],
            parameterScriptMetadata: [{ entry: 'onParamChange', version: 2 }],
            animationScriptMetadata: [{ entry: 'onFrame', fps: 60 }],
            dataDrivenConfig: {
              enabled: true,
              fields: { x: 'posX', y: 'posY', z: 'posZ', fork: 'forkExt' },
            },
            metaExtensions: {
              vendor: 'ZENDING',
              maintenanceCycleDays: 90,
            },
            inspection: {
              enabled: true,
              detailModelUrl: 'editor-asset://local/Assets/Models/stacker-hd/model.glb',
            },
          },
          clickEventBinding: {
            deviceSlots: [{ id: 'slot-1', deviceType: null }],
            events: [
              {
                id: 'evt-1',
                eventType: 'click',
                effects: ['highlight', 'focus', 'show-chart'],
                chart: { id: 'chart-1', projectId: '10001', screenId: '20001', name: '堆垛机运行态' },
              },
            ],
          },
          telemetryBinding: {
            enabled: true,
            deviceType: 'STACKER',
            assetCode: 'DDJ-001',
          },
        },
      },
      entity_motor_2: {
        id: 'entity_motor_2',
        name: '二号堆垛机',
        visible: true,
        locked: false,
        parentId: 'folder_line_a',
        childrenIds: [],
        components: {
          transform: {
            position: { x: 95, y: 0, z: -20 },
            rotation: { x: 0, y: 0, z: 0 },
            scale: { x: 1, y: 1, z: 1 },
          },
          modelAsset: {
            sourcePath: 'Assets/Models/stacker/model.glb',
            sourceUrl: 'editor-asset://local/Assets/Models/stacker/model.glb',
            assetCode: 'DDJ-002',
            lengthUnit: 'm',
            unitScaleToMeters: 1,
            parameterValues: { mastHeight: 20, memo: '远端分块设备'.repeat(30) },
          },
        },
      },
      entity_screen_1: {
        id: 'entity_screen_1',
        name: '总控大屏',
        visible: true,
        locked: true,
        parentId: null,
        childrenIds: [],
        components: {
          transform: {
            position: { x: 18, y: 4, z: 16 },
            rotation: { x: 0, y: 0, z: 0 },
            scale: { x: 1, y: 1, z: 1 },
          },
          dataPlatformScreen: {
            projectId: '900719925474099312',
            screenId: '900719925474099999',
            screenUrl: 'https://screen.example.local/embed/900719925474099999',
            renderMode: 'iframe',
            widthMeters: 6,
            heightMeters: 3.375,
          },
          chartMarker: {
            contentType: 'screen',
            text: '车间看板',
            clickEvents: [{ type: 'left-click', actions: [{ type: 'refresh' }] }],
          },
        },
      },
      entity_locator_1: {
        id: 'entity_locator_1',
        name: '立体库排架',
        parentId: null,
        childrenIds: [],
        components: {
          transform: {
            position: { x: -50, y: 0, z: 60 },
            rotation: { x: 0, y: 0, z: 0 },
            scale: { x: 1, y: 1, z: 1 },
          },
          locator: {
            assetId: 'LOC-01',
            storageDepth: 'near',
            length: 1.2,
            width: 1.0,
            height: 1.5,
            columns: 20,
            layers: 6,
            startColumn: 1,
            startLayer: 1,
            columnReversed: false,
            columnGap: 0.1,
            layerGap: 0.1,
            deviceAssetCode: 'DDJ-001',
            aisleCode: 'A1',
            rowNumber: 1,
          },
        },
      },
    },
    mqttConfig: {
      enabled: true,
      ip: '10.0.0.8',
      address: 'ws://10.0.0.8:8083/mqtt',
      topic: 'dt/factory/+/status',
      subscriptions: [{ topic: 'dt/factory/+/status', qos: 0, adapter: { kind: 'epv' } }],
      simulatorEnabled: false,
      simulatorAssetCode: 'DDJ-001',
      simulatorScenario: 'cycle',
      simulatorIntervalMs: 500,
    },
    sceneSettings: {
      camera: {
        savedPose: { alpha: 1.2, beta: 1.0, radius: 45, target: { x: 10, y: 2, z: 10 } },
        savedOrientation: 'orbit',
        savedProjection: 'perspective',
        viewDistance: 12000,
      },
      environment: {
        packagePath: 'Assets/Env/factory',
        lengthUnit: 'm',
        unitScaleToMeters: 1,
        placementMode: 'scene-base',
        transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: 1 },
        visible: true,
        opacity: 1,
        activeVariantUrl: 'editor-asset://local/Assets/Env/factory/main.glb',
        variants: [{ name: '主厂房', sourcePath: 'main.glb', sourceUrl: 'editor-asset://local/Assets/Env/factory/main.glb' }],
      },
      skybox: null,
      lighting: { version: 2, mode: 'hybrid' },
      appearance: { theme: 'industrial' },
      sensitivity: { zoom: 10, pan: 10, rotate: 10 },
      regionViews: [{ id: 'rv-1', name: '东区总览', pose: { alpha: 0.5, beta: 1.1, radius: 30, target: { x: 0, y: 0, z: 0 } } }],
      openingAnimation: { enabled: true, durationSeconds: 3.5 },
      modelEntrance: { enabled: false },
      defaultCargoGeneratorId: null,
      viewportScreen: { enabled: false, screenUrl: '' },
    },
    fetchConfig: {
      url: 'https://mes.example.local/api/inventory',
      apiKey: '',
      method: 'POST',
      syncIntervalSeconds: 60,
    },
    extraFutureField: { preserved: true, nested: [1, 2, 3] },
  };
}

interface MockTexture extends StreamableTextureHandle {
  disposedCount: number;
}

function createMockTexture(name: string, hash?: string): MockTexture {
  const tex: MockTexture = {
    name,
    metadata: hash ? { sha256: hash } : null,
    disposedCount: 0,
    dispose() {
      tex.disposedCount += 1;
    },
  };
  return tex;
}

interface MockContainer extends StreamableAssetContainer {
  addCalls: number;
  removeCalls: number;
  disposeCalls: number;
  inScene: boolean;
  disposed: boolean;
}

function createMockContainer(
  textures: MockTexture[] = [],
  sharedTexturesByHash?: Record<string, MockTexture>,
): MockContainer {
  const container: MockContainer = {
    textures: [...textures],
    sharedTexturesByHash,
    addCalls: 0,
    removeCalls: 0,
    disposeCalls: 0,
    inScene: false,
    disposed: false,
    addAllToScene() {
      container.addCalls += 1;
      container.inScene = true;
    },
    removeAllFromScene() {
      container.removeCalls += 1;
      container.inScene = false;
    },
    dispose() {
      container.disposeCalls += 1;
      container.disposed = true;
      container.inScene = false;
      for (const tex of container.textures ?? []) {
        tex.dispose();
      }
    },
  };
  return container;
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test('P2-2A: exportExternalEnvironmentSpatialChunks 按 2D XZ 网格无损拆分子 GLB 并登记跨块共享纹理', async () => {
  const { glb, sharedPngSha256, privatePngSha256 } = buildMultiCellEnvironmentFixtureGlb();
  assert.equal(DEFAULT_EXTERNAL_SPATIAL_CHUNK_CELL_SIZE_METERS, 40);

  // 先确认既有单文件合并函数 100% 保持原行为与守恒校验通过。
  const legacyOptimized = optimizeEnvironmentSpatialChunks(glb, { chunkSizeMeters: 20 });
  assert.equal(legacyOptimized.status, 'PASS');
  verifySpatialChunkOutput(glb, legacyOptimized.bytes);

  const workDir = await fs.mkdtemp(path.join(tmpdir(), 'p2-ext-chunks-'));
  try {
    const inputPath = path.join(workDir, 'factory-env.glb');
    const outDir = path.join(workDir, 'exported');
    await fs.writeFile(inputPath, glb);

    const exported = await exportExternalEnvironmentSpatialChunks(inputPath, outDir);
    assert.equal(exported.manifestVersion, SPATIAL_CHUNK_MANIFEST_VERSION);
    assert.equal(exported.manifest.cellSizeMeters, 40);
    assert.equal(exported.manifest.sourceSha256, sha256(glb));
    assert.equal(exported.manifest.totalTriangleCount, 6, '总三角面必须严格守恒（零删面）');
    assert.equal(exported.manifest.hasPreservedNonStaticChunk, true);

    // 应产出 3 个静态 2D XZ 分块（chunk_-1_1、chunk_0_0、chunk_1_0）+ 1 个非静态保留块（chunk_nonstatic）。
    const chunkIds = exported.manifest.chunks.map((c: { chunkId: string }) => c.chunkId);
    assert.deepEqual(chunkIds, ['chunk_-1_1', 'chunk_0_0', 'chunk_1_0', 'chunk_nonstatic']);

    // 校验跨块共享纹理登记表：sharedPng 被全部 4 个块引用，privatePng 仅被 chunk_0_0 引用。
    assert.equal(exported.manifest.sharedTextureCount, 1);
    const sharedTextures = exported.manifest.sharedTextures as Record<string, { referenceCount: number }>;
    assert.ok(sharedTextures[sharedPngSha256]);
    assert.equal(sharedTextures[sharedPngSha256].referenceCount, 4);
    assert.equal(sharedTextures[privatePngSha256], undefined);

    const cell00 = exported.manifest.chunks.find((c: { chunkId: string }) => c.chunkId === 'chunk_0_0');
    assert.ok(cell00);
    assert.equal(cell00.uri, 'chunks/chunk_0_0.glb');
    assert.equal(cell00.triangleCount, 3);
    assert.deepEqual(cell00.sharedTextureHashes, [sharedPngSha256]);
    assert.ok(cell00.textureHashes.includes(privatePngSha256));
    assert.ok(cell00.estimatedBytes >= cell00.byteLength);

    // 逐个验证写出的子 GLB 均可独立严格解析，且 chunk_0_0 负缩放镜像三角形绕序已翻转。
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const manifestBytes = await fs.readFile(exported.manifestPath);
    assert.notEqual(manifestBytes[0], 0xef, 'chunks-manifest.json 不得包含 UTF-8 BOM');
    const diskManifest = JSON.parse(decoder.decode(manifestBytes));
    assert.deepEqual(diskManifest, exported.manifest);

    for (const chunkEntry of exported.manifest.chunks) {
      const chunkAbsPath = path.join(outDir, chunkEntry.uri);
      const chunkBytes = await fs.readFile(chunkAbsPath);
      const parsed = readModelGlb(chunkBytes);
      assert.equal(parsed.json.asset.version, '2.0');
      assert.equal(sha256(chunkBytes), chunkEntry.sha256);

      if (chunkEntry.chunkId === 'chunk_0_0') {
        // 找到合并了 2 个同材质（其中第 2 个镜像）的网格，验证索引绕序为 [0,1,2, 3,5,4]
        const sharedMesh = parsed.json.meshes.find((m: { name: string }) => m.name.includes('_m0_'));
        assert.ok(sharedMesh);
        const idxAcc = parsed.json.accessors[sharedMesh.primitives[0].indices];
        const idxView = parsed.json.bufferViews[idxAcc.bufferView];
        const idxSlice = parsed.binary.subarray(idxView.byteOffset, idxView.byteOffset + idxView.byteLength);
        const idxArr = new Uint16Array(idxSlice.buffer, idxSlice.byteOffset, idxSlice.byteLength / 2);
        assert.deepEqual([...idxArr], [0, 1, 2, 3, 5, 4]);
      }
      if (chunkEntry.chunkId === 'chunk_nonstatic') {
        assert.equal(parsed.json.animations.length, 1);
      }
    }
  } finally {
    await fs.rm(workDir, { recursive: true, force: true });
  }
});

test('P2-2B: distColdHotManifestSplitter 默认关闭 opt-in，拆分与无损还原 100% deepStrictEqual 并支持磁盘完整性校验', async () => {
  // 默认 opt-in 开关必须关闭，绝不改变默认发布包行为。
  assert.equal(resolveDistColdHotSplitEnabled(), false);
  assert.equal(resolveDistColdHotSplitEnabled({ enabled: false }), false);
  assert.equal(resolveDistColdHotSplitEnabled({ enabled: true }), true);

  const originalDoc = createRichSceneDocument();

  // 1. 空间网格切分（cellSizeMeters=40，maxEntitiesPerChunk=2 触发同格细分）
  const spatialSplit = splitSceneDocumentForDist(originalDoc, {
    enabled: true,
    mode: 'spatial-grid',
    cellSizeMeters: 40,
    maxEntitiesPerChunk: 2,
  });
  assert.equal(spatialSplit.hotManifest.format, DIST_COLD_HOT_MANIFEST_FORMAT);
  assert.equal(spatialSplit.hotManifest.version, DIST_COLD_HOT_MANIFEST_VERSION);
  assert.equal(spatialSplit.hotManifest.optIn, true);
  assert.equal(spatialSplit.hotManifest.entities.length, 5);
  assert.ok(spatialSplit.coldChunks[SCENE_META_COLD_CHUNK_KEY]);
  // 热清单剔除了大段参数/脚本/点击绑定/大屏等冷字典，体积应显著小于完整文档。
  assert.ok(
    spatialSplit.stats.hotManifestJsonBytes < spatialSplit.stats.originalJsonBytes,
    `热清单 (${spatialSplit.stats.hotManifestJsonBytes}B) 应小于完整文档 (${spatialSplit.stats.originalJsonBytes}B)`,
  );
  // 校验极轻定位项完整包含 id/name/assetRef/transform/bounds/chunkKey
  const motorHot = spatialSplit.hotManifest.entities.find((e) => e.id === 'entity_motor_1');
  if (!motorHot) assert.fail('热清单中应存在 entity_motor_1');
  assert.equal(motorHot.assetRef?.kind, 'model');
  assert.equal(motorHot.transform?.position.x, 12);
  assert.equal(motorHot.bounds.min.length, 3);
  assert.ok(motorHot.chunkKey.startsWith('cell_0_0'));

  const restoredSpatial = reconstructSceneDocumentFromColdHot(
    spatialSplit.hotManifest,
    spatialSplit.coldChunks,
  );
  assert.deepStrictEqual(restoredSpatial, originalDoc);

  // 2. 实体批号模式（entity-batch）同样 100% 无损还原
  const batchSplit = splitSceneDocumentForDist(originalDoc, {
    enabled: true,
    mode: 'entity-batch',
    maxEntitiesPerChunk: 2,
  });
  assert.ok(batchSplit.coldChunks.batch_0);
  assert.ok(batchSplit.coldChunks.batch_1);
  assert.ok(batchSplit.coldChunks.batch_2);
  const restoredBatch = reconstructSceneDocumentFromColdHot(batchSplit.hotManifest, batchSplit.coldChunks);
  assert.deepStrictEqual(restoredBatch, originalDoc);

  // 3. 外层 { version, scene } 场景文件包同样 100% 无损还原
  const envelope: SceneFileEnvelopeLike = {
    version: 7,
    scene: originalDoc,
    exportedBy: 'dist-test',
  };
  const envSplit = splitSceneDocumentForDist(envelope, { enabled: true });
  const restoredEnv = reconstructSceneDocumentFromColdHot(envSplit.hotManifest, envSplit.coldChunks);
  assert.deepStrictEqual(restoredEnv, envelope);

  // 4. 缺失分片必须明确拒绝
  const incompleteChunks = { ...spatialSplit.coldChunks };
  delete incompleteChunks[motorHot.chunkKey];
  assert.throws(
    () => reconstructSceneDocumentFromColdHot(spatialSplit.hotManifest, incompleteChunks),
    /缺少冷元数据分片/,
  );

  // 5. 磁盘读写助手：UTF-8 无 BOM + 按需读取部分冷分片 + 全量无损还原 + 篡改/损坏 UTF-8 拦截
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'p2-cold-hot-'));
  try {
    const written = await writeDistColdHotManifestToDirectory(dir, spatialSplit);
    assert.equal(written.totalWrittenFiles, 1 + spatialSplit.hotManifest.chunkIndex.length);

    const rawHotBytes = await fs.readFile(written.hotManifestPath);
    assert.notEqual(rawHotBytes[0], 0xef, 'hot-manifest.json 不得带 BOM');

    // 按需仅读取单个冷分片
    const partial = await readDistColdHotManifestFromDirectory(dir, {
      chunkKeys: [motorHot.chunkKey],
    });
    assert.deepEqual(Object.keys(partial.coldChunks), [motorHot.chunkKey]);

    // 全量磁盘读回无损还原
    const diskRestored = await reconstructSceneDocumentFromDirectory(dir);
    assert.deepStrictEqual(diskRestored, originalDoc);

    // 篡改一个冷分片内容 -> SHA-256 完整性校验拦截
    const tamperedPath = written.coldChunkPaths[motorHot.chunkKey];
    await fs.writeFile(tamperedPath, '{"tampered": true}\n', 'utf8');
    await assert.rejects(
      () => readDistColdHotManifestFromDirectory(dir),
      /完整性校验失败/,
    );

    // 写入非法 UTF-8 字节 -> readUtf8File 严格拒绝
    await fs.writeFile(tamperedPath, Buffer.from([0xff, 0xfe, 0xfd]));
    await assert.rejects(
      () => readDistColdHotManifestFromDirectory(dir),
      /不是有效的 UTF-8 文本/,
    );
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('P2-2C: SpatialChunkStreamingController 滞后带校验、五态生命周期与 0 延迟软恢复', async () => {
  // 三段滞后带必须严格单调递增（0 < load < softUnload < hardDispose）
  assert.throws(
    () => validateSpatialChunkHysteresis({ loadDistanceMeters: 0, softUnloadDistanceMeters: 50, hardDisposeDistanceMeters: 100 }),
    RangeError,
  );
  assert.throws(
    () => validateSpatialChunkHysteresis({ loadDistanceMeters: 80, softUnloadDistanceMeters: 80, hardDisposeDistanceMeters: 120 }),
    RangeError,
  );
  assert.throws(
    () => validateSpatialChunkHysteresis({ loadDistanceMeters: 80, softUnloadDistanceMeters: 120, hardDisposeDistanceMeters: 110 }),
    RangeError,
  );

  const manifest: SpatialChunkManifest = {
    version: 1,
    cellSizeMeters: 40,
    chunks: [
      {
        chunkId: 'chunk_0_0',
        uri: 'chunks/chunk_0_0.glb',
        boundsMin: [0, 0, 0],
        boundsMax: [20, 10, 20],
        estimatedBytes: 1024 * 1024,
        triangleCount: 500,
        sharedTextureHashes: [],
      },
    ],
  };

  let loaderCalls = 0;
  const createdContainers: MockContainer[] = [];
  const controller = new SpatialChunkStreamingController(null, {
    hysteresis: {
      loadDistanceMeters: 50,
      softUnloadDistanceMeters: 80,
      hardDisposeDistanceMeters: 120,
    },
    loadChunkContainer: async () => {
      loaderCalls += 1;
      const container = createMockContainer();
      createdContainers.push(container);
      return container;
    },
  });

  // 默认关闭，update 不触发任何加载。
  controller.setManifest(manifest);
  assert.equal(controller.isEnabled(), false);
  const disabledUpdate = controller.update({ position: [10, 2, 10] });
  assert.deepEqual(disabledUpdate.startedLoads, []);
  assert.equal(controller.getChunkState('chunk_0_0'), 'unloaded');

  // 启用并处于分块内（距离 0 <= 50） -> loading -> active
  controller.setEnabled(true);
  const step1 = controller.update({ position: [10, 2, 10] });
  assert.deepEqual(step1.startedLoads, ['chunk_0_0']);
  assert.equal(controller.getChunkState('chunk_0_0'), 'loading');
  await controller.flushPendingLoads();

  assert.equal(controller.getChunkState('chunk_0_0'), 'active');
  assert.equal(loaderCalls, 1);
  assert.equal(createdContainers[0].addCalls, 1);
  assert.equal(createdContainers[0].inScene, true);

  // 移动到滞后带内（x=85 -> 距 AABB max.x=20 距离 65m，介于 50..80 之间）：保持 active 不抖动！
  const stepHysteresis = controller.update({ position: [85, 2, 10] });
  assert.deepEqual(stepHysteresis.softUnloaded, []);
  assert.equal(controller.getChunkState('chunk_0_0'), 'active');

  // 移动到软卸载带（x=115 -> 距 95m，介于 80..120 之间）：L1 软卸载 removeAllFromScene，不 dispose
  const stepSoft = controller.update({ position: [115, 2, 10] });
  assert.deepEqual(stepSoft.softUnloaded, ['chunk_0_0']);
  assert.equal(controller.getChunkState('chunk_0_0'), 'soft-unloaded');
  assert.equal(createdContainers[0].removeCalls, 1);
  assert.equal(createdContainers[0].disposeCalls, 0);

  // 相机回看（x=60 -> 距 40m <= 50）：0 延迟软恢复，不重复触发 loader！
  const stepRestore = controller.update({ position: [60, 2, 10] });
  assert.deepEqual(stepRestore.softRestored, ['chunk_0_0']);
  assert.equal(controller.getChunkState('chunk_0_0'), 'active');
  assert.equal(loaderCalls, 1, 'L1 软恢复严禁重新加载资产');
  assert.equal(createdContainers[0].addCalls, 2);
  assert.equal(controller.getMetrics().softRestoreCount, 1);

  // 移远超出硬释放距离（x=160 -> 距 140m > 120）：L2 硬释放 dispose
  const stepHard = controller.update({ position: [160, 2, 10] });
  assert.deepEqual(stepHard.hardDisposed, ['chunk_0_0']);
  assert.equal(controller.getChunkState('chunk_0_0'), 'hard-disposed');
  assert.equal(createdContainers[0].disposeCalls, 1);
  assert.equal(createdContainers[0].disposed, true);

  // 硬释放后再次靠近：重新加载并进入 active
  controller.update({ position: [10, 2, 10] });
  await controller.flushPendingLoads();
  assert.equal(loaderCalls, 2);
  assert.equal(controller.getChunkState('chunk_0_0'), 'active');
  assert.equal(createdContainers[1].inScene, true);

  controller.dispose();
  assert.equal(createdContainers[1].disposed, true);
});

test('P2-2C: 并发限流 + 视锥优先排序 + AbortSignal 与代数令牌防竞态孤儿容器泄漏', async () => {
  const manifest: SpatialChunkManifest = {
    version: 1,
    cellSizeMeters: 20,
    chunks: [
      // 相机位于 (0,0,0) 朝 +Z (0,0,1)
      { chunkId: 'back_near', uri: 'chunks/back_near.glb', boundsMin: [-5, 0, -25], boundsMax: [5, 5, -15], estimatedBytes: 100 },
      { chunkId: 'front_far', uri: 'chunks/front_far.glb', boundsMin: [-5, 0, 35], boundsMax: [5, 5, 45], estimatedBytes: 100 },
      { chunkId: 'front_near', uri: 'chunks/front_near.glb', boundsMin: [-5, 0, 10], boundsMax: [5, 5, 20], estimatedBytes: 100 },
      { chunkId: 'back_far', uri: 'chunks/back_far.glb', boundsMin: [-5, 0, -45], boundsMax: [5, 5, -35], estimatedBytes: 100 },
    ],
  };

  const pending = new Map<string, { deferred: ReturnType<typeof createDeferred<MockContainer>>; signal: AbortSignal }>();
  const startOrder: string[] = [];
  let maxObservedConcurrent = 0;
  let currentRunning = 0;

  const controller = new SpatialChunkStreamingController(null, {
    enabled: true,
    maxConcurrentLoads: 2,
    hysteresis: {
      loadDistanceMeters: 60,
      softUnloadDistanceMeters: 90,
      hardDisposeDistanceMeters: 130,
    },
    loadChunkContainer: (chunk, signal) => {
      startOrder.push(chunk.chunkId);
      currentRunning += 1;
      maxObservedConcurrent = Math.max(maxObservedConcurrent, currentRunning);
      const deferred = createDeferred<MockContainer>();
      pending.set(chunk.chunkId, { deferred, signal });
      return deferred.promise.finally(() => {
        currentRunning -= 1;
      });
    },
  });

  controller.setManifest(manifest);
  const firstStep = controller.update({
    position: [0, 0, 0],
    forward: [0, 0, 1],
  });

  // 并发限流 = 2，视锥内（front_near, front_far）必须严格优先于视锥外（back_near, back_far）！
  assert.deepEqual(firstStep.startedLoads, ['front_near', 'front_far']);
  assert.equal(maxObservedConcurrent, 2);
  assert.equal(controller.getMetrics().inFlightCount, 2);

  // 相机瞬间远离（超出 loadDistanceMeters=60） -> 中止在途 2 个请求并立即释放并发槽位
  const abortStep = controller.update({
    position: [0, 0, 500],
    forward: [0, 0, 1],
  });
  assert.deepEqual(abortStep.abortedLoads.sort(), ['front_far', 'front_near']);
  assert.equal(pending.get('front_near')!.signal.aborted, true);
  assert.equal(pending.get('front_far')!.signal.aborted, true);
  assert.equal(controller.getMetrics().inFlightCount, 0);

  // 模拟一个忽略 AbortSignal 的慢加载器事后仍 resolve 返回容器 -> 必须立刻 dispose 杜绝孤儿泄漏！
  const orphanContainer = createMockContainer();
  pending.get('front_near')!.deferred.resolve(orphanContainer);
  pending.get('front_far')!.deferred.reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
  await controller.flushPendingLoads();

  assert.equal(orphanContainer.disposed, true, '过期返回容器必须立即 dispose 防止显存泄漏');
  assert.equal(orphanContainer.addCalls, 0);
  assert.equal(controller.getMetrics().staleLoadDiscardedCount, 1);
  assert.equal(controller.getChunkState('front_near'), 'unloaded');

  // 相机回到原点并逐个完成加载，验证队列自动补位调度全部 4 块
  controller.update({ position: [0, 0, 0], forward: [0, 0, 1] });
  assert.equal(controller.getMetrics().inFlightCount, 2);
  // 依次完成所有在途
  while (pending.size > 0) {
    const entries = [...pending.entries()];
    pending.clear();
    for (const [, item] of entries) {
      if (!item.signal.aborted) {
        item.deferred.resolve(createMockContainer());
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  await controller.flushPendingLoads();
  assert.equal(controller.getMetrics().activeCount, 4);
  assert.equal(maxObservedConcurrent, 2);
  // 最后两块被调度顺序应为 back_near 先于 back_far
  assert.deepEqual(startOrder.slice(-2), ['back_near', 'back_far']);

  controller.dispose();
});

test('P2-2C: 跨分块共享纹理引用计数隔离释放（仅引用归零才 dispose）与 VramBudgetLedger LRU 淘汰', async () => {
  const sharedHash = 'sha256_shared_floor_texture';
  const sharedTex = createMockTexture('shared-floor', sharedHash);
  const privateTexA = createMockTexture('private-A');
  const privateTexB = createMockTexture('private-B');
  const privateTexC = createMockTexture('private-C');

  const manifest: SpatialChunkManifest = {
    version: 1,
    cellSizeMeters: 40,
    chunks: [
      {
        chunkId: 'chunk_A',
        uri: 'chunks/chunk_A.glb',
        boundsMin: [0, 0, 0],
        boundsMax: [20, 10, 20],
        estimatedBytes: 1000,
        sharedTextureHashes: [sharedHash],
      },
      {
        chunkId: 'chunk_B',
        uri: 'chunks/chunk_B.glb',
        boundsMin: [30, 0, 0],
        boundsMax: [50, 10, 20],
        estimatedBytes: 1000,
        sharedTextureHashes: [sharedHash],
      },
      {
        chunkId: 'chunk_C',
        uri: 'chunks/chunk_C.glb',
        boundsMin: [60, 0, 0],
        boundsMax: [80, 10, 20],
        estimatedBytes: 1000,
        sharedTextureHashes: [],
      },
    ],
  };

  const ledger = new VramBudgetLedger({ softLimitBytes: 3500, hardLimitBytes: 5000 });
  const controller = new SpatialChunkStreamingController(null, {
    enabled: true,
    maxConcurrentLoads: 4,
    vramLedger: ledger,
    hysteresis: {
      loadDistanceMeters: 90,
      softUnloadDistanceMeters: 110,
      hardDisposeDistanceMeters: 300,
    },
    loadChunkContainer: async (chunk, _signal, ctx) => {
      if (chunk.chunkId === 'chunk_A') {
        const reused = (ctx.getSharedTexture(sharedHash) as MockTexture | null) ?? sharedTex;
        return createMockContainer([reused, privateTexA], { [sharedHash]: reused });
      }
      if (chunk.chunkId === 'chunk_B') {
        const reused = (ctx.getSharedTexture(sharedHash) as MockTexture | null) ?? sharedTex;
        return createMockContainer([reused, privateTexB], { [sharedHash]: reused });
      }
      return createMockContainer([privateTexC]);
    },
  });

  controller.setManifest(manifest);
  // 相机在 (40, 0, 10)，三块距离均 <= 90 -> 全部加载并激活
  controller.update({ position: [40, 0, 10] });
  await controller.flushPendingLoads();

  assert.equal(controller.getChunkState('chunk_A'), 'active');
  assert.equal(controller.getChunkState('chunk_B'), 'active');
  assert.equal(controller.getChunkState('chunk_C'), 'active');
  assert.equal(controller.getSharedTextureRefCount(sharedHash), 2);
  assert.equal(ledger.getSnapshot().totalBytes, 3000);

  // 相机移到 (170, 0, 10)：
  // dist(chunk_C) = 90 <= 110 (active)
  // dist(chunk_B) = 120 in (110, 300] (soft-unloaded)
  // dist(chunk_A) = 150 in (110, 300] (soft-unloaded, 更远!)
  controller.update({ position: [170, 0, 10] });
  assert.equal(controller.getChunkState('chunk_C'), 'active');
  assert.equal(controller.getChunkState('chunk_B'), 'soft-unloaded');
  assert.equal(controller.getChunkState('chunk_A'), 'soft-unloaded');
  assert.equal(sharedTex.disposedCount, 0);

  // 手动按 VRAM 预算淘汰至 2000B：应优先硬释放最远的 soft-unloaded 块 chunk_A，绝不碰 active 块 chunk_C！
  const eviction1 = controller.evictToVramBudget(2000);
  assert.deepEqual(eviction1.evictedChunkIds, ['chunk_A']);
  assert.equal(eviction1.freedBytes, 1000);
  assert.equal(controller.getChunkState('chunk_A'), 'hard-disposed');
  assert.equal(privateTexA.disposedCount, 1, 'chunk_A 私有纹理应立即释放');
  assert.equal(sharedTex.disposedCount, 0, 'chunk_B 仍引用共享纹理，绝不能误杀！');
  assert.equal(controller.getSharedTextureRefCount(sharedHash), 1);
  assert.equal(ledger.getSnapshot().totalBytes, 2000);

  // 外部模型写入账本触发 VRAM 软上限（2000 + 1800 = 3800 >= 3500），压力回调应自动淘汰剩余 soft-unloaded 块 chunk_B！
  ledger.record({ resourceKey: 'external:heavy-model', category: 'model', bytes: 1800, referenceCount: 1 });
  assert.equal(controller.getChunkState('chunk_B'), 'hard-disposed');
  assert.equal(controller.getChunkState('chunk_C'), 'active', 'active 块绝不能被 VRAM 淘汰强杀');
  assert.equal(privateTexB.disposedCount, 1);
  assert.equal(sharedTex.disposedCount, 1, '引用计数归零后共享纹理必须精确释放一次');
  assert.equal(controller.getSharedTextureRefCount(sharedHash), 0);
  assert.equal(controller.getMetrics().sharedTextureDisposedCount, 1);

  // 验证同距离按 LRU 顺序淘汰（先把两块等距软卸载：old 先于 young）
  const sameDistController = new SpatialChunkStreamingController(null, {
    enabled: true,
    maxConcurrentLoads: 4,
    hysteresis: { loadDistanceMeters: 50, softUnloadDistanceMeters: 80, hardDisposeDistanceMeters: 300 },
    loadChunkContainer: async () => createMockContainer(),
  });
  sameDistController.setManifest({
    version: 1,
    cellSizeMeters: 20,
    chunks: [
      { chunkId: 'left_old', uri: 'chunks/l.glb', boundsMin: [-120, 0, 0], boundsMax: [-100, 10, 10], estimatedBytes: 500 },
      { chunkId: 'right_young', uri: 'chunks/r.glb', boundsMin: [100, 0, 0], boundsMax: [120, 10, 10], estimatedBytes: 500 },
    ],
  });
  // 先加载 left_old，移到原点使其软卸载（lruOrder=1）；再靠近 right_young 加载后移回原点使其软卸载（lruOrder=2）
  sameDistController.update({ position: [-100, 0, 0] });
  await sameDistController.flushPendingLoads();
  sameDistController.update({ position: [0, 0, 0] }); // left_old 距离 100 -> soft-unloaded (lru=1)
  sameDistController.update({ position: [100, 0, 0] }); // right_young 距离 0 -> loading/active; left_old 距离 200 仍 soft-unloaded
  await sameDistController.flushPendingLoads();
  sameDistController.update({ position: [0, 0, 0] }); // 两块此刻距离均为 100，left_old lru=1 < right_young lru=2
  const lruEvict = sameDistController.evictToVramBudget(500);
  assert.deepEqual(lruEvict.evictedChunkIds, ['left_old']);
  assert.equal(sameDistController.getChunkState('right_young'), 'soft-unloaded');

  sameDistController.dispose();
  controller.dispose();
  ledger.dispose();
});

test('P2-2 端到端闭环与工程红线静态守护：导出清单直喂流式控制器、零根路径值导入、严格 UTF-8 读盘', async () => {
  const { glb } = buildMultiCellEnvironmentFixtureGlb();
  const workDir = await fs.mkdtemp(path.join(tmpdir(), 'p2-e2e-'));
  try {
    const inputPath = path.join(workDir, 'env.glb');
    const outDir = path.join(workDir, 'chunks-out');
    await fs.writeFile(inputPath, glb);

    const exported = await exportExternalEnvironmentSpatialChunks(inputPath, outDir, {
      cellSizeMeters: 40,
    });
    const streaming = new SpatialChunkStreamingController(null, {
      enabled: true,
      hysteresis: { loadDistanceMeters: 30, softUnloadDistanceMeters: 60, hardDisposeDistanceMeters: 100 },
      loadChunkContainer: async (chunk) => {
        const bytes = await fs.readFile(path.join(outDir, chunk.uri));
        readModelGlb(bytes);
        return createMockContainer();
      },
    });
    streaming.setManifest(exported.manifest as unknown as SpatialChunkManifest);
    streaming.update({ position: [5, 0, 5] });
    await streaming.flushPendingLoads();
    assert.equal(streaming.getChunkState('chunk_0_0'), 'active');
    assert.equal(streaming.getChunkState('chunk_1_0'), 'unloaded');
    streaming.dispose();
  } finally {
    await fs.rm(workDir, { recursive: true, force: true });
  }

  // 静态红线审计：严禁从 @babylonjs/core 根入口做运行时值导入，严禁 Electron 端宽松 fs.readFile(..., 'utf8')
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const streamingSrc = decoder.decode(
    await fs.readFile(
      new URL('../../src/runtime/babylon/streaming/SpatialChunkStreamingController.ts', import.meta.url),
    ),
  );
  assert.equal(
    /import\s+(?!type\b)[\s\S]*?from\s+['"]@babylonjs\/(?:core|loaders)['"]/.test(streamingSrc),
    false,
    'SpatialChunkStreamingController.ts 严禁从 @babylonjs/core 或 @babylonjs/loaders 根入口做运行时值导入',
  );

  const splitterSrc = decoder.decode(
    await fs.readFile(
      new URL('../../electron/ipc/distColdHotManifestSplitter.ts', import.meta.url),
    ),
  );
  assert.equal(
    /fs\.readFile\([\s\S]{0,200}?['"]utf-?8['"]/.test(splitterSrc),
    false,
    'distColdHotManifestSplitter.ts 严禁使用宽松 fs.readFile(..., "utf8")',
  );
  assert.match(splitterSrc, /readUtf8File/, 'distColdHotManifestSplitter.ts 必须使用严格 readUtf8File');
});
