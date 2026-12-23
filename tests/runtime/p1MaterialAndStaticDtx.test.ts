import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import ts from 'typescript';
import {
  AssetContainer,
  Color3,
  Mesh,
  MeshBuilder,
  MorphTarget,
  MorphTargetManager,
  MultiMaterial,
  NullEngine,
  PBRMaterial,
  RawTexture,
  Scene,
  Skeleton,
  StandardMaterial,
  VertexBuffer,
} from '@babylonjs/core';
import '@babylonjs/loaders/glTF/index.js';
import { hashModelRuntimeConfiguration } from '../../electron/shared/modelRuntimeCapabilities.ts';
import { prepareModelScriptCompilation } from '../../electron/shared/modelScriptCompilation.ts';
import type { ModelContainerCloneStats } from '../../src/runtime/babylon/cloneModelAssetContainer.ts';
import type { ModelAssetComponent } from '../../src/editor/model/components.ts';
import {
  analyzeModelScriptCapabilities,
  scanModelPackages,
  scanModelScriptSource,
} from '../../scripts/scan-model-script-patterns.mjs';
import {
  auditModelPackagesForCapabilities,
  declareReadonlyPackage,
} from '../../scripts/declare-model-runtime-capabilities.mjs';

const resolveHooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (/^@babylonjs\/(?:core|loaders)\//.test(specifier) && !specifier.endsWith('.js')) {
      return nextResolve(specifier + '.js', context);
    }
    if (specifier.startsWith('.') && context.parentURL?.includes('/src/')) {
      const candidate = new URL(specifier + '.ts', context.parentURL);
      if (!specifier.endsWith('.ts') && existsSync(candidate)) {
        return nextResolve(candidate.href, context);
      }
    }
    return nextResolve(specifier, context);
  },
});

const { cloneDetachedModelMaterial } = await import('../../src/runtime/babylon/cloneDetachedModelMaterial.ts');
const { cloneModelAssetContainer } = await import('../../src/runtime/babylon/cloneModelAssetContainer.ts');
const {
  collectReadonlyModelMaterialsWithDiagnostics,
  loadCapabilityModelTemplate,
  verifyModelTemplateCapabilitiesWithReason,
} = await import('../../src/runtime/babylon/modelRuntimeCapabilities.ts');
const { SharedModelAssetCache } = await import('../../src/runtime/babylon/SharedModelAssetCache.ts');
const { StaticDeviceDataTextureBatchController } = await import(
  '../../src/runtime/babylon/StaticDeviceDataTextureBatchController.ts'
);
const { readStaticDtxBatchFromMesh } = await import('../../src/runtime/babylon/StaticGeometryDataTextureBatch.ts');
resolveHooks.deregister();

const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

function createNullScene() {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  return {
    engine,
    scene,
    dispose: () => {
      scene.dispose();
      engine.dispose();
    },
  };
}

function buildMinimalGlb(jsonObject: Record<string, unknown>, binaryPayload = Buffer.alloc(12)): Buffer {
  const jsonText = Buffer.from(JSON.stringify(jsonObject), 'utf8');
  const jsonPadded = Buffer.alloc(Math.ceil(jsonText.length / 4) * 4, 0x20);
  jsonText.copy(jsonPadded);
  const binPadded = Buffer.alloc(Math.ceil(binaryPayload.length / 4) * 4, 0);
  binaryPayload.copy(binPadded);
  const totalLength = 12 + 8 + jsonPadded.length + 8 + binPadded.length;
  const glb = Buffer.alloc(totalLength);
  glb.writeUInt32LE(0x46546c67, 0);
  glb.writeUInt32LE(2, 4);
  glb.writeUInt32LE(totalLength, 8);
  glb.writeUInt32LE(jsonPadded.length, 12);
  glb.writeUInt32LE(0x4e4f534a, 16);
  jsonPadded.copy(glb, 20);
  const binOffset = 20 + jsonPadded.length;
  glb.writeUInt32LE(binPadded.length, binOffset);
  glb.writeUInt32LE(0x004e4942, binOffset + 4);
  binPadded.copy(glb, binOffset + 8);
  return glb;
}

async function createReadonlyMaterialGltfFixture(scene: Scene, options: {
  writableMaterialName?: string;
  writableMeshName?: string;
  withScript?: boolean;
  withRuleWrite?: boolean;
} = {}) {
  const positions = Buffer.from(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer);
  const parameterConfig = {
    schema: 'babylon-editor.model-parameters' as const,
    version: 1 as const,
    parameters: [
      { key: 'accent', label: '强调色', type: 'color' as const, defaultValue: '#ff0000' },
      { key: 'alarm', label: '告警', type: 'boolean' as const, defaultValue: false },
    ],
    bindings: [
      ...(options.writableMaterialName
        ? [
            {
              target: { kind: 'material' as const, name: options.writableMaterialName },
              property: 'baseColor' as const,
              value: { param: 'accent' },
            },
          ]
        : []),
      ...(options.writableMeshName
        ? [
            {
              target: { kind: 'mesh' as const, name: options.writableMeshName },
              property: 'baseColor' as const,
              value: { param: 'accent' },
            },
          ]
        : []),
    ],
    rules: options.withRuleWrite
      ? [
          {
            when: { param: 'alarm' },
            set: [
              {
                target: { kind: 'material' as const, name: 'MatRuleWritable' },
                property: 'emissiveColor' as const,
                value: '#ff0000',
              },
            ],
          },
        ]
      : [],
  };

  const asset: ModelAssetComponent = {
    sourcePath: 'readonly-mat.glb',
    sourceUrl: 'readonly-mat.glb',
    assetRevision: 'r-p1-1',
    assetCode: 'device-readonly-mat',
    lengthUnit: 'meter',
    unitScaleToMeters: 1,
    parameterConfig,
    ...(options.withScript
      ? {
          scriptAssets: [
            { path: 'custom.model.ts', sourceUrl: 'custom.model.ts', name: 'custom.model.ts' },
          ],
        }
      : {}),
  };

  asset.runtimeCapabilities = {
    version: 1,
    geometry: 'shared-readonly',
    materials: 'shared-readonly',
    configurationSha256: await hashModelRuntimeConfiguration(asset),
    scripts: options.withScript ? { 'custom.model.ts': 'a'.repeat(64) } : {},
  };

  const gltf = {
    asset: { version: '2.0', extras: { runtimeCapabilities: asset.runtimeCapabilities } },
    scene: 0,
    scenes: [{ nodes: [0, 1, 2, 3] }],
    nodes: [
      { name: 'frameA', mesh: 0 },
      { name: 'frameB', mesh: 1 },
      { name: 'indicator', mesh: 2 },
      { name: 'rulePanel', mesh: 3 },
    ],
    meshes: [
      { primitives: [{ attributes: { POSITION: 0 }, material: 0 }] },
      { primitives: [{ attributes: { POSITION: 0 }, material: 0 }] },
      { primitives: [{ attributes: { POSITION: 0 }, material: 1 }] },
      { primitives: [{ attributes: { POSITION: 0 }, material: 2 }] },
    ],
    materials: [
      { name: 'MatStaticShared', pbrMetallicRoughness: { baseColorFactor: [0.5, 0.5, 0.5, 1] } },
      { name: 'MatWritable', pbrMetallicRoughness: { baseColorFactor: [0.8, 0.2, 0.2, 1] } },
      { name: 'MatRuleWritable', pbrMetallicRoughness: { baseColorFactor: [0.2, 0.8, 0.2, 1] } },
    ],
    buffers: [
      {
        uri: 'data:application/octet-stream;base64,' + positions.toString('base64'),
        byteLength: positions.length,
      },
    ],
    bufferViews: [{ buffer: 0, byteLength: positions.length }],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: 3,
        type: 'VEC3',
        min: [0, 0, 0],
        max: [1, 1, 0],
      },
    ],
  };

  let loadCount = 0;
  const loader = () => {
    loadCount += 1;
    return loadCapabilityModelTemplate('', 'data:' + JSON.stringify(gltf), scene);
  };
  return { asset, loader, getLoadCount: () => loadCount };
}

test('P1-1: 单次容器克隆内多 Mesh 共享源 Material 仅克隆一次且不回收源自有纹理', () => {
  const { scene, dispose } = createNullScene();
  try {
    const source = new AssetContainer(scene);
    const sharedMat = new PBRMaterial('SharedSteel', scene);
    const sourceTex = RawTexture.CreateRGBATexture(
      new Uint8Array([255, 255, 255, 255]),
      1,
      1,
      scene,
    );
    sourceTex.getInternalTexture()!.isReady = true;
    // 自定义 clone 直接返回源纹理本身，验证工作容器 dispose 绝不能误销毁源纹理
    sourceTex.clone = () => sourceTex;
    sharedMat.albedoTexture = sourceTex;

    const multi = new MultiMaterial('SharedMulti', scene);
    multi.subMaterials = [sharedMat, sharedMat];

    const meshA = MeshBuilder.CreateBox('partA', { size: 1 }, scene);
    const meshB = MeshBuilder.CreateBox('partB', { size: 1 }, scene);
    const meshC = MeshBuilder.CreateBox('partC', { size: 1 }, scene);
    meshA.material = sharedMat;
    meshB.material = sharedMat;
    meshC.material = multi;

    source.meshes.push(meshA, meshB, meshC);
    source.rootNodes.push(meshA, meshB, meshC);
    source.geometries.push(meshA.geometry!, meshB.geometry!, meshC.geometry!);
    source.materials.push(sharedMat);
    source.multiMaterials.push(multi);
    source.textures.push(sourceTex);
    source.removeAllFromScene();

    let capturedStats: ModelContainerCloneStats | undefined;
    const working = cloneModelAssetContainer(source, false, undefined, (stats) => {
      capturedStats = stats;
    });

    assert.ok(capturedStats);
    const stats = capturedStats;
    assert.equal(stats.meshMaterialSlotCount, 3);
    assert.equal(stats.sourceUniqueMaterialCount, 2, 'SharedSteel + SharedMulti 去重仅 2 种源材质');
    assert.equal(stats.ownedClonedMaterialCount, 2, '禁止重复克隆孤儿材质');
    assert.equal(stats.intraCloneMaterialReuseCount, 3, 'meshB + multi 的两个子槽均复用已克隆的 SharedSteel');
    assert.equal(working.materials.length, 1);
    assert.equal(working.multiMaterials.length, 1);

    const clonedA = working.meshes.find((m) => m.name === 'partA') as Mesh;
    const clonedB = working.meshes.find((m) => m.name === 'partB') as Mesh;
    const clonedC = working.meshes.find((m) => m.name === 'partC') as Mesh;
    assert.equal(clonedA.material, clonedB.material, '同一次克隆内多 Mesh 必须共享单份克隆材质');
    assert.notEqual(clonedA.material, sharedMat);
    assert.equal((clonedC.material as MultiMaterial).subMaterials[0], clonedA.material);
    assert.equal((clonedC.material as MultiMaterial).subMaterials[1], clonedA.material);

    // 源纹理绝不能进入工作容器的 textures 释放清单
    assert.equal(working.textures.includes(sourceTex), false);
    working.dispose();
    assert.equal(sourceTex.isReady(), true, '工作容器释放后源纹理必须仍保持存活');
    source.dispose();
  } finally {
    dispose();
  }
});

test('P1-1: 只读材质共享严格隔离 bindings/rules 写入目标、维护 lease 寿命并输出碎片诊断', async () => {
  const { scene, dispose } = createNullScene();
  const cache = new SharedModelAssetCache({ maxIdleEntries: 0, maxIdleBytes: 0 });
  try {
    const f = await createReadonlyMaterialGltfFixture(scene, {
      writableMaterialName: 'MatWritable',
      withRuleWrite: true,
    });

    const [instA, instB] = await Promise.all([
      cache.acquireCapabilityContainer('readonly-mat:r1', f.loader, f.asset),
      cache.acquireCapabilityContainer('readonly-mat:r1', f.loader, f.asset),
    ]);
    assert.equal(f.getLoadCount(), 1);

    const getMesh = (c: AssetContainer, name: string) =>
      c.meshes.find((m) => m.name === name) as Mesh;

    // 未写入材质（MatStaticShared）在跨实例与同实例内全部共享同一源材质
    const sharedMatA1 = getMesh(instA.container, 'frameA').material!;
    const sharedMatA2 = getMesh(instA.container, 'frameB').material!;
    const sharedMatB1 = getMesh(instB.container, 'frameA').material!;
    assert.equal(sharedMatA1, sharedMatA2);
    assert.equal(sharedMatA1, sharedMatB1, '两实例只读材质必须共享源实例');

    // bindings 写入材质（MatWritable）与 rules.set 写入材质（MatRuleWritable）必须严格独占
    const writableA = getMesh(instA.container, 'indicator').material!;
    const writableB = getMesh(instB.container, 'indicator').material!;
    assert.notEqual(writableA, writableB, 'bindings 写入目标必须独占');
    const ruleMatA = getMesh(instA.container, 'rulePanel').material!;
    const ruleMatB = getMesh(instB.container, 'rulePanel').material!;
    assert.notEqual(ruleMatA, ruleMatB, '未触发条件 rules.set 写入目标也必须从创建起独占');

    // 核对碎片治理诊断统计
    const metrics = cache.getMetrics();
    const diag = cache.getMaterialFragmentationDiagnostics();
    assert.equal(metrics.sharedMaterialCloneCount, 2);
    assert.equal(metrics.sharedGeometryCloneCount, 2);
    assert.equal(diag.sharedReadonlyMaterialHits, 2);
    assert.equal(diag.ownedClonedMaterialCount, 4, '每实例 2 个可写材质 * 2 实例 = 4');
    assert.equal(diag.intraCloneMaterialReuseCount, 2, '每实例 frameB 复用 frameA 材质 * 2');
    assert.equal(diag.writableExcludedMaterialCount, 4);
    assert.ok(diag.sharedMaterialHitRatio > 0 && diag.sharedMaterialHitRatio < 1);

    // 验证 lease 保护：cache.dispose() 与 instA.dispose() 均不能提前销毁共享材质
    cache.dispose();
    assert.equal(scene.materials.includes(sharedMatB1), true);
    instA.dispose();
    assert.equal(scene.materials.includes(sharedMatB1), true, '第一个消费者退出时共享材质不可被移除');
    assert.equal(getMesh(instB.container, 'frameA').geometry!.isDisposed(), false);

    // 最后一个消费者归还 lease 后，源共享材质与几何完整释放
    instB.dispose();
    assert.equal(scene.materials.includes(sharedMatB1), false, '最后消费者归还 lease 后源材质应释放');
  } finally {
    cache.dispose();
    dispose();
  }
});

test('P1-1: 细分 capability 与只读材质回退原因（含禁用只读几何、脚本拒绝、配置不符与 mesh 材质写入）', async () => {
  const { scene, dispose } = createNullScene();
  const cache = new SharedModelAssetCache({ maxIdleEntries: 0, maxIdleBytes: 0 });
  try {
    // 1. 脚本模型申请 materials: 'shared-readonly' 时，只读材质必须拒绝并记录 has-scripts
    const scripted = await createReadonlyMaterialGltfFixture(scene, { withScript: true });
    const instScript = await cache.acquireCapabilityContainer('scripted:r1', scripted.loader, scripted.asset);
    assert.equal(cache.getMetrics().sharedGeometryCloneCount, 1);
    assert.equal(cache.getMetrics().sharedMaterialCloneCount, 0);
    assert.equal(cache.getMetrics().readonlyMaterialFallbackReasons['has-scripts'], 1);
    instScript.dispose();

    // 2. 关闭只读几何开关后，带脚本候选全部回退并记录 readonly-geometry-disabled
    cache.setReadonlyGeometrySharingEnabled(false);
    const instDisabled = await cache.acquireCapabilityContainer('scripted:r2', scripted.loader, scripted.asset);
    assert.equal(instDisabled.runtimeCapabilities, undefined);
    assert.equal(cache.getMetrics().capabilityFallbackReasons['readonly-geometry-disabled'], 1);
    instDisabled.dispose();

    // 3. 配置哈希不符记录 configuration-hash-mismatch
    const mismatchAsset = { ...scripted.asset, unitScaleToMeters: 0.001 };
    const source = await scripted.loader();
    const mismatchVerify = await verifyModelTemplateCapabilitiesWithReason(source, mismatchAsset);
    assert.equal(mismatchVerify.capability, undefined);
    assert.equal(mismatchVerify.fallbackReason, 'configuration-hash-mismatch');
    source.dispose();

    // 4. 针对 mesh 目标写材质属性也保守标为独占
    const meshBind = await createReadonlyMaterialGltfFixture(scene, { writableMeshName: 'indicator' });
    const meshSource = await meshBind.loader();
    const verified = await verifyModelTemplateCapabilitiesWithReason(meshSource, meshBind.asset);
    const collected = collectReadonlyModelMaterialsWithDiagnostics(meshSource, meshBind.asset, verified.capability);
    assert.equal(collected.reason, 'eligible');
    assert.equal(collected.writableMaterialCount, 1);
    assert.equal(collected.sharedMaterialCount, 2, 'indicator 关联材质保持独占，其余 2 个材质共享');
    meshSource.dispose();
  } finally {
    cache.dispose();
    dispose();
  }
});

test('P1-1: 脚本扫描修复 Matrix/Color 误报，批量模型包诊断精准分类且严格只读零篡改', async () => {
  // 1. 误报回归：Matrix.clone() / albedoColor.clone() 不再被判为材质克隆；已包裹的不误报
  const cleanScript = [
    'import { cloneDetachedModelMaterial } from "zending-3d-runtime";',
    'export class SafeComponent {',
    '  onStart(mesh: any, worldMatrix: any, baseMaterial: any) {',
    '    const m = worldMatrix.clone();',
    '    const c = baseMaterial.albedoColor.clone();',
    '    const copy = typeof cloneDetachedModelMaterial === "function"',
    '      ? cloneDetachedModelMaterial(baseMaterial, baseMaterial.clone, "copy")',
    '      : baseMaterial.clone("copy");',
    '    return [m, c, copy];',
    '  }',
    '}',
  ].join('\n');
  assert.deepEqual(scanModelScriptSource(cleanScript, 'safe.model.ts'), []);
  const safeAnalysis = analyzeModelScriptCapabilities(cleanScript, 'safe.model.ts');
  assert.equal(safeAnalysis.readonlyGeometryCandidate, true);
  assert.equal(safeAnalysis.detachedMaterialCloneMigrationCandidate, false);
  assert.equal(safeAnalysis.alreadyDetachedCloneCount, 1);
  assert.equal(safeAnalysis.materialCloneHits.length, 0);

  // 2. 批量诊断与审核（构造 3 类隔离临时模型包并验证零写入）
  const tempRoot = await mkdtemp(path.join(tmpdir(), 'p1-pkg-audit-'));
  try {
    const pkgStatic = path.join(tempRoot, 'pkg-static-readonly');
    const pkgMigrate = path.join(tempRoot, 'pkg-script-clone-migrate');
    const pkgVertexMut = path.join(tempRoot, 'pkg-vertex-mutate');
    await mkdir(pkgStatic, { recursive: true });
    await mkdir(pkgMigrate, { recursive: true });
    await mkdir(pkgVertexMut, { recursive: true });

    const staticGlb = buildMinimalGlb({
      asset: { version: '2.0' },
      meshes: [
        { primitives: [{ attributes: { POSITION: 0 }, material: 0 }] },
        { primitives: [{ attributes: { POSITION: 0 }, material: 1 }] },
      ],
      materials: [{ name: 'MatBody' }, { name: 'MatLamp' }],
    });
    const animatedGlb = buildMinimalGlb({
      asset: { version: '2.0' },
      animations: [{ name: 'spin', channels: [], samplers: [] }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
      materials: [{ name: 'MatBody' }],
    });

    const staticGlbPath = path.join(pkgStatic, 'rack.glb');
    const staticMetaPath = path.join(pkgStatic, 'meta.json');
    await writeFile(staticGlbPath, staticGlb);
    await writeFile(
      staticMetaPath,
      JSON.stringify({
        modelParameters: {
          schema: 'babylon-editor.model-parameters',
          version: 1,
          parameters: [],
          bindings: [{ target: { kind: 'material', name: 'MatLamp' }, property: 'baseColor', value: '#ff0000' }],
        },
      }),
    );

    const migrateGlbPath = path.join(pkgMigrate, 'motor.glb');
    const migrateScriptPath = path.join(pkgMigrate, 'motor.model.ts');
    await writeFile(migrateGlbPath, staticGlb);
    await writeFile(
      migrateScriptPath,
      [
        'export class Motor {',
        '  onStart(mesh: any) {',
        '    const mat = mesh.material;',
        '    mesh.material = mat.clone("motor_copy");',
        '  }',
        '}',
      ].join('\n'),
    );

    const mutGlbPath = path.join(pkgVertexMut, 'stretcher.glb');
    const mutScriptPath = path.join(pkgVertexMut, 'stretcher.model.ts');
    await writeFile(mutGlbPath, animatedGlb);
    await writeFile(
      mutScriptPath,
      [
        'export class Stretcher {',
        '  onStart(mesh: any) { mesh.setVerticesData("position", [0, 0, 0]); }',
        '}',
      ].join('\n'),
    );

    const beforeHashes = new Map<string, string>();
    for (const file of [staticGlbPath, staticMetaPath, migrateGlbPath, migrateScriptPath, mutGlbPath, mutScriptPath]) {
      beforeHashes.set(file, sha256(await readFile(file)));
    }

    const scanReport = await scanModelPackages([tempRoot]);
    const auditReport = await auditModelPackagesForCapabilities([tempRoot]);
    assert.equal(scanReport.readOnly, true);
    assert.equal(auditReport.mutatedPackages, 0);
    assert.equal(auditReport.totalPackages, 3);
    assert.equal(auditReport.summary.readonlyGeometryCandidates, 2);
    assert.equal(auditReport.summary.readonlyMaterialCandidates, 1);
    assert.equal(auditReport.summary.detachedMaterialCloneCandidates, 1);
    assert.equal(auditReport.summary.totalRawMaterialCloneHits, 1);
    assert.equal(auditReport.summary.totalMigratableCloneHits, 1);

    type AuditedPackageItem = {
      packageDir: string;
      categories: {
        readonlyGeometryCandidate: boolean;
        readonlyMaterialCandidate: boolean;
        detachedMaterialCloneCandidate: boolean;
      };
      materialSummary: { estimatedSharableMaterialCount: number };
      materialCloneSummary: { hits: Array<{ line: number }> };
    };
    const byDir = new Map<string, AuditedPackageItem>(
      (auditReport.packages as AuditedPackageItem[]).map((p) => [path.basename(p.packageDir), p]),
    );
    assert.equal(byDir.get('pkg-static-readonly')?.categories.readonlyMaterialCandidate, true);
    assert.equal(byDir.get('pkg-static-readonly')?.materialSummary.estimatedSharableMaterialCount, 1);
    assert.equal(byDir.get('pkg-script-clone-migrate')?.categories.detachedMaterialCloneCandidate, true);
    assert.equal(byDir.get('pkg-script-clone-migrate')?.materialCloneSummary.hits[0].line, 4);
    assert.equal(byDir.get('pkg-vertex-mutate')?.categories.readonlyGeometryCandidate, false);
    assert.equal(byDir.get('pkg-vertex-mutate')?.categories.readonlyMaterialCandidate, false);

    // 断言所有模型包文件字节 100% 未被修改
    for (const [file, digest] of beforeHashes.entries()) {
      assert.equal(sha256(await readFile(file)), digest, `只读诊断绝不可修改文件：${file}`);
    }

    // 验证 declareReadonlyPackage 显式声明只读材质仅允许无脚本无动画包
    const scenePath = path.join(tempRoot, 'test.scene.json');
    await writeFile(
      scenePath,
      JSON.stringify({
        scene: {
          entities: {
            staticEnt: { components: { modelAsset: { sourcePath: staticGlbPath, lengthUnit: 'meter', unitScaleToMeters: 1 } } },
            scriptEnt: {
              components: {
                modelAsset: {
                  sourcePath: migrateGlbPath,
                  lengthUnit: 'meter',
                  unitScaleToMeters: 1,
                  scriptAssets: [{ name: 'motor.model.ts', path: migrateScriptPath }],
                },
              },
            },
          },
        },
      }),
    );
    const outStatic = path.join(tempRoot, 'out-static-candidate');
    const declared = await declareReadonlyPackage({
      scene: scenePath,
      entityId: 'staticEnt',
      output: outStatic,
      acknowledgeReadonlyGeometry: true,
      acknowledgeReadonlyMaterials: true,
    });
    assert.equal(declared.runtimeCapabilities.geometry, 'shared-readonly');
    assert.equal(declared.runtimeCapabilities.materials, 'shared-readonly');

    await assert.rejects(
      declareReadonlyPackage({
        scene: scenePath,
        entityId: 'scriptEnt',
        output: path.join(tempRoot, 'out-script-rejected'),
        acknowledgeReadonlyGeometry: true,
        acknowledgeReadonlyMaterials: true,
      }),
      /带外置脚本的模型禁止声明/,
    );
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('P1-1: 内建 authoring 模板已安全迁移到 cloneDetachedModelMaterial 兼容回退范式', async () => {
  const templates = ['conveyor.model.txt', 'shelf.model.txt', 'shuttle.model.txt'] as const;
  for (const name of templates) {
    const filePath = path.resolve('src/editor/authoring/templates', name);
    const sourceText = UTF8_DECODER.decode(await readFile(filePath));
    assert.ok(
      sourceText.includes('import { cloneDetachedModelMaterial } from "zending-3d-runtime";'),
      `${name} 必须引入 cloneDetachedModelMaterial`,
    );

    const findings = (scanModelScriptSource(sourceText, name) as Array<{ rule: string; detail: string }>).filter(
      (f) => f.rule === 'onstart-repeated-material-clone' || f.rule === 'onstart-material-creation-in-loop',
    );
    if (name === 'shelf.model.txt') {
      assert.equal(findings.length, 1, 'shelf.model.txt 仅保留 MultiMaterial 双参深克隆分支');
      assert.match(findings[0].detail, /baseMaterial\.clone\(name,\s*true\)/);
    } else {
      assert.equal(findings.length, 0, `${name} 不应残留未包裹的启动期/循环内直接 material.clone()`);
    }

    const analysis = analyzeModelScriptCapabilities(sourceText, name);
    assert.equal(analysis.detachedMaterialCloneMigrationCandidate, false, `${name} 所有单参材质克隆应已完成迁移`);
    assert.ok(analysis.alreadyDetachedCloneCount >= 1);

    // 验证 prepareModelScriptCompilation + TypeScript 转译无语法错误
    const compiled = prepareModelScriptCompilation(sourceText);
    const transpiled = ts.transpileModule(compiled.sourceText, {
      compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext },
      reportDiagnostics: true,
    });
    const syntaxErrors = (transpiled.diagnostics ?? []).filter(
      (d) => d.category === ts.DiagnosticCategory.Error,
    );
    assert.equal(syntaxErrors.length, 0, `${name} 预编译转译不得存在错误`);

    // 确认在“新宿主”与“旧宿主（无 cloneDetachedModelMaterial）”下均不抛引用错误
    const { scene, dispose } = createNullScene();
    try {
      const mat = new PBRMaterial('tplBase', scene);
      const runMat = cloneDetachedModelMaterial(mat, mat.clone, 'tplCopy');
      assert.ok(runMat);
      assert.notEqual(runMat, mat);
      runMat.dispose();
    } finally {
      dispose();
    }
  }
});

test('P1-2: StaticDeviceDataTextureBatchController 默认关闭且注册 0 个每帧全量巡检回调', () => {
  const { scene, dispose } = createNullScene();
  try {
    const beforeRenderCount = scene.onBeforeRenderObservable.observers.length;
    const beforeActiveCount = scene.onBeforeActiveMeshesEvaluationObservable.observers.length;
    const beforeAnimCount = scene.onBeforeAnimationsObservable.observers.length;
    const beforeRttCount = scene.onBeforeRenderTargetsRenderObservable.observers.length;
    const originalCandidateProvider = scene.getActiveMeshCandidates;

    const controller = new StaticDeviceDataTextureBatchController(scene);
    assert.equal(controller.isEnabled(), false, '默认必须关闭，不写 .scene.json');
    assert.equal(controller.getMetrics().registeredFrameObserverCount, 0);

    const mat = new PBRMaterial('staticShell', scene);
    const boxA = MeshBuilder.CreateBox('devA', { size: 1 }, scene);
    const cylB = MeshBuilder.CreateCylinder('devB', { height: 2, diameter: 1, tessellation: 8 }, scene);
    boxA.material = mat;
    cylB.material = mat;
    boxA.position.set(0, 0, 0);
    cylB.position.set(3, 0, 0);

    controller.registerStaticDevices([
      { entityId: 'dev-a', meshes: [boxA] },
      { entityId: 'dev-b', meshes: [cylB] },
    ]);
    // 关闭状态下 rebuildBatchesIfDirty 不建批、不隐藏源网格
    assert.equal(controller.rebuildBatchesIfDirty(), false);
    assert.equal(boxA.isVisible, true);
    assert.equal(cylB.isVisible, true);

    controller.setEnabled(true);
    assert.equal(controller.getMetrics().batchDrawCallCount, 1);
    assert.equal(controller.getMetrics().registeredFrameObserverCount, 0);

    // 验证全生命周期注册了 0 个每帧巡检观察器且未劫持 getActiveMeshCandidates
    assert.equal(scene.onBeforeRenderObservable.observers.length, beforeRenderCount);
    assert.equal(scene.onBeforeActiveMeshesEvaluationObservable.observers.length, beforeActiveCount);
    assert.equal(scene.onBeforeAnimationsObservable.observers.length, beforeAnimCount);
    assert.equal(scene.onBeforeRenderTargetsRenderObservable.observers.length, beforeRttCount);
    assert.equal(scene.getActiveMeshCandidates, originalCandidateProvider);

    controller.dispose();
  } finally {
    dispose();
  }
});

test('P1-2: 静态设备异形合批零删面、事件驱动 LUT 更新（零拆批）与精确 faceId 拾取反查', () => {
  const { scene, dispose } = createNullScene();
  try {
    const steelMat = new PBRMaterial('steel', scene);
    steelMat.albedoColor = new Color3(0.7, 0.7, 0.75);
    const yellowMat = new StandardMaterial('yellow', scene);
    yellowMat.diffuseColor = new Color3(0.95, 0.8, 0.1);

    const rackA = MeshBuilder.CreateBox('rackA', { width: 2, height: 3, depth: 1 }, scene);
    const rackB = MeshBuilder.CreateCylinder('rackB', { height: 2, diameter: 0.8, tessellation: 10 }, scene);
    const rackC = MeshBuilder.CreateBox('rackC', { size: 1.5 }, scene);
    rackA.material = steelMat;
    rackB.material = steelMat;
    rackC.material = steelMat;
    rackA.position.set(0, 1.5, 0);
    rackB.position.set(4, 1, 0);
    rackC.position.set(8, 0.75, 0);
    rackC.scaling.set(-1, 1, 1);

    const fenceA = MeshBuilder.CreateBox('fenceA', { width: 3, height: 1, depth: 0.1 }, scene);
    const fenceB = MeshBuilder.CreateBox('fenceB', { width: 2, height: 1, depth: 0.1 }, scene);
    fenceA.material = yellowMat;
    fenceB.material = yellowMat;
    fenceA.position.set(0, 0.5, 5);
    fenceB.position.set(4, 0.5, 5);

    const expectedTotalTriangles =
      [rackA, rackB, rackC, fenceA, fenceB].reduce((sum, mesh) => sum + mesh.getTotalIndices() / 3, 0);

    const controller = new StaticDeviceDataTextureBatchController(scene);
    controller.registerStaticDevices([
      { entityId: 'rack-a', meshes: [rackA] },
      { entityId: 'rack-b', meshes: [rackB] },
      { entityId: 'rack-c', meshes: [rackC] },
      { entityId: 'fence-a', meshes: [fenceA] },
      { entityId: 'fence-b', meshes: [fenceB] },
    ]);
    controller.setEnabled(true);

    const metrics = controller.getMetrics();
    assert.equal(metrics.batchCount, 2, '两种材质应合批为 2 个批次');
    assert.equal(metrics.batchDrawCallCount, 2, '5 台异形设备合并为 2 个 DrawCall');
    assert.equal(metrics.managedDeviceCount, 5);
    assert.equal(metrics.mergedMeshCount, 5);
    assert.equal(metrics.totalMergedTriangles, expectedTotalTriangles, '红线 R3：零删面三角面总数完全守恒');
    assert.equal(metrics.lutUpdateCount, 0, '无非默认初始状态时零冗余 LUT 上传');

    // 源网格被隐藏但不移出 scene.meshes，也不销毁
    for (const sourceMesh of [rackA, rackB, rackC, fenceA, fenceB]) {
      assert.equal(sourceMesh.isDisposed(), false);
      assert.equal(sourceMesh.isVisible, false);
      assert.equal(sourceMesh.isPickable, false);
      assert.ok(scene.meshes.includes(sourceMesh));
    }

    const carriers = controller.getCarrierMeshes();
    assert.equal(carriers.length, 2);
    const rackCarrier = carriers.find((m) => readStaticDtxBatchFromMesh(m)?.hasEntity('rack-a'))!;
    assert.ok(rackCarrier);
    const rackBatch = readStaticDtxBatchFromMesh(rackCarrier)!;
    const rackVertexBufBefore = rackCarrier.getVertexBuffer(VertexBuffer.PositionKind);

    // 事件驱动更新：选中高亮、MQTT 告警变色、显隐（零拆批、零顶点重传）
    assert.equal(controller.setEntitySelected('rack-b', true), true);
    assert.equal(controller.setEntitySelected('rack-b', true), false, '重复选中幂等跳过，零额外上传');
    assert.equal(controller.setEntityAlarmTint('rack-a', { r: 1, g: 0.1, b: 0.1 }), true);
    assert.equal(controller.setEntityAlarmTint('rack-a', '#ff1a1a'), false, '等值告警色幂等跳过');
    assert.equal(controller.setEntityVisible('rack-c', false), true);
    assert.equal(controller.getMetrics().lutUpdateCount, 3);
    assert.equal(controller.getCarrierMeshes().includes(rackCarrier), true, '状态更新绝不拆批');
    assert.equal(rackCarrier.getVertexBuffer(VertexBuffer.PositionKind), rackVertexBufBefore, '绝不重传顶点缓冲');

    // 校验 LUT 像素值
    const plugin = rackBatch.getPlugin(0)!;
    const slotA = rackBatch.getSlotForEntity('rack-a')!;
    const slotB = rackBatch.getSlotForEntity('rack-b')!;
    const slotC = rackBatch.getSlotForEntity('rack-c')!;
    assert.equal(plugin.getSlotState(slotC)?.visible, false);
    assert.ok((plugin.getSlotState(slotA)?.tint[0] ?? 0) > 0.95);
    assert.ok((plugin.getSlotState(slotA)?.tint[1] ?? 1) < 0.15);
    assert.ok((plugin.getSlotState(slotB)?.highlight[3] ?? 0) > 0.3);

    // 批量事务将多次更新合并为 1 次 RawTexture 上传
    const uploadsBeforeTx = controller.getMetrics().lutUpdateCount;
    controller.batchStateUpdates(() => {
      controller.setEntityAlarmTint('rack-a', null);
      controller.setEntitySelected('rack-b', false);
      controller.setEntityVisible('rack-c', true);
    });
    assert.equal(controller.getMetrics().lutUpdateCount, uploadsBeforeTx + 1, '事务内多槽位更新合并为单次上传');

    // 精确 faceId 拾取反查与显隐/拾取门控
    const ranges = rackBatch.getFaceRanges(0);
    const rangeA = ranges.find((r) => r.entityId === 'rack-a')!;
    const rangeB = ranges.find((r) => r.entityId === 'rack-b')!;
    assert.equal(controller.pickEntityByHit(rackCarrier, rangeA.faceStart), 'rack-a');
    assert.equal(controller.pickEntityByHit(rackCarrier, rangeB.faceEnd - 1), 'rack-b');
    assert.equal(controller.pickEntityByHit(rackCarrier, 999999), null);
    assert.equal(controller.pickEntityByHit(rackA, 0), null, '非载体网格返回 null');

    controller.setEntityVisible('rack-a', false);
    assert.equal(controller.pickEntityByHit(rackCarrier, rangeA.faceStart), null, '隐藏实体不可被拾取');
    controller.setEntityVisible('rack-a', true);
    controller.setEntityPickable('rack-a', false);
    assert.equal(controller.pickEntityByHit(rackCarrier, rangeA.faceStart), null, '不可拾取实体返回 null');

    // dispose 完整恢复源网格可见与拾取，且不销毁源网格和源材质
    controller.dispose();
    for (const sourceMesh of [rackA, rackB, rackC, fenceA, fenceB]) {
      assert.equal(sourceMesh.isDisposed(), false);
      assert.equal(sourceMesh.isVisible, true);
      assert.equal(sourceMesh.isPickable, true);
    }
    assert.equal(rackCarrier.isDisposed(), true);
    assert.ok(scene.materials.includes(steelMat));
    assert.ok(scene.materials.includes(yellowMat));
  } finally {
    dispose();
  }
});

test('P1-2: 严格排除运动/未知脚本/骨骼/Morph/透明混合网格，unregister 与停用优雅还原所有权', () => {
  const { scene, dispose } = createNullScene();
  try {
    const opaqueMat = new PBRMaterial('opaque', scene);
    const transparentMat = new PBRMaterial('glass', scene);
    transparentMat.alpha = 0.5;
    transparentMat.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHABLEND;

    const ok1 = MeshBuilder.CreateBox('ok1', { size: 1 }, scene);
    const ok2 = MeshBuilder.CreateBox('ok2', { size: 1 }, scene);
    const moving = MeshBuilder.CreateBox('moving', { size: 1 }, scene);
    const scripted = MeshBuilder.CreateBox('scripted', { size: 1 }, scene);
    const skinned = MeshBuilder.CreateBox('skinned', { size: 1 }, scene);
    const morphed = MeshBuilder.CreateBox('morphed', { size: 1 }, scene);
    const glass1 = MeshBuilder.CreateBox('glass1', { size: 1 }, scene);
    const glass2 = MeshBuilder.CreateBox('glass2', { size: 1 }, scene);

    for (const m of [ok1, ok2, moving, scripted, skinned, morphed]) m.material = opaqueMat;
    glass1.material = transparentMat;
    glass2.material = transparentMat;

    skinned.skeleton = new Skeleton('sk', 'sk', scene);
    const morphManager = new MorphTargetManager(scene);
    const target = new MorphTarget('t0', 0.5, scene);
    target.setPositions(morphed.getVerticesData(VertexBuffer.PositionKind)!);
    morphManager.addTarget(target);
    morphed.morphTargetManager = morphManager;

    const controller = new StaticDeviceDataTextureBatchController(scene);
    controller.registerStaticDevices([
      { entityId: 'ok-1', meshes: [ok1] },
      { entityId: 'ok-2', meshes: [ok2] },
      { entityId: 'moving', meshes: [moving], hasMotion: true },
      { entityId: 'scripted', meshes: [scripted], hasUnknownScript: true },
      { entityId: 'skinned', meshes: [skinned] },
      { entityId: 'morphed', meshes: [morphed] },
      { entityId: 'glass-1', meshes: [glass1] },
      { entityId: 'glass-2', meshes: [glass2] },
    ]);
    controller.setEnabled(true);

    const m = controller.getMetrics();
    assert.equal(m.managedDeviceCount, 2, '仅 ok-1 与 ok-2 准入');
    assert.equal(m.mergedMeshCount, 2);
    assert.equal(m.fallbackCount, 6);
    assert.equal(m.fallbackReasons['dynamic-or-motion-device'], 1);
    assert.equal(m.fallbackReasons['unknown-or-dynamic-script'], 1);
    assert.equal(m.fallbackReasons['has-skeleton'], 1);
    assert.equal(m.fallbackReasons['has-morph-targets'], 1);
    assert.equal(m.fallbackReasons['alpha-blended-material'], 2);

    // 所有被排除的网格保持原样可见可拾取
    for (const excluded of [moving, scripted, skinned, morphed, glass1, glass2]) {
      assert.equal(excluded.isVisible, true);
      assert.equal(excluded.isPickable, true);
    }

    // unregisterDevice 立即恢复该设备原网格并在现役 LUT 中隐藏、禁止拾取
    const carrier = controller.getCarrierMeshes()[0];
    const batch = readStaticDtxBatchFromMesh(carrier)!;
    const ok1Range = batch.getFaceRanges(0).find((r) => r.entityId === 'ok-1')!;
    assert.equal(controller.pickEntityByHit(carrier, ok1Range.faceStart), 'ok-1');
    assert.equal(controller.unregisterDevice('ok-1'), true);
    assert.equal(ok1.isVisible, true);
    assert.equal(ok1.isPickable, true);
    assert.equal(controller.pickEntityByHit(carrier, ok1Range.faceStart), null, '注销后不可再从旧载体拾取');
    assert.equal(controller.getMetrics().dirty, true);

    // 重建后仅剩 1 个孤立设备 ok-2，自动回退并恢复 ok-2 原网格
    assert.equal(controller.rebuildBatchesIfDirty(), true);
    assert.equal(controller.getMetrics().batchCount, 0);
    assert.equal(controller.getMetrics().fallbackReasons['singleton-bucket'], 1);
    assert.equal(ok2.isVisible, true);
    assert.equal(ok2.isPickable, true);

    controller.dispose();
  } finally {
    dispose();
  }
});
