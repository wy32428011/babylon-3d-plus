import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, promises as fs } from 'node:fs';
import { registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import unzipper from 'unzipper';
import {
  createDeploymentCompositionRelativePath,
  createDeploymentCompositionUrl,
  DEPLOYMENT_COMPOSITION_SCHEMA_VERSION,
  type DeploymentCompositionDocument,
} from '../../electron/shared/deploymentCompositionUrl.ts';
import { createDeploymentSceneSummary } from '../../src/editor/deployment/deploymentExport.ts';
import type { SceneDocument } from '../../src/editor/model/SceneDocument.ts';

const electronRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'generator-composition-host-'));
after(async () => {
  if (
    path.dirname(electronRoot) !== os.tmpdir()
    || !path.basename(electronRoot).startsWith('generator-composition-host-')
  ) {
    throw new Error('测试临时目录范围无效');
  }
  await fs.rm(electronRoot, { recursive: true, force: true });
});

const electronStub = 'data:text/javascript,' + encodeURIComponent(
  'export const app={isPackaged:false,getPath:()=>' + JSON.stringify(electronRoot)
  + ',getAppPath:()=>process.cwd()};'
  + 'export const dialog={},ipcMain={},net={},shell={},BrowserWindow={},protocol={},session={},clipboard={};',
);

const electronSourceRoot = new URL('../../electron/', import.meta.url);
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'electron') return nextResolve(electronStub, context);
    if (
      specifier.startsWith('.')
      && specifier.endsWith('.js')
      && context.parentURL?.startsWith(electronSourceRoot.href)
    ) {
      const target = new URL(specifier, context.parentURL);
      const source = new URL(target.href.slice(0, -3) + '.ts');
      if (source.href.startsWith(electronSourceRoot.href) && existsSync(source)) {
        return nextResolve(source.href, context);
      }
    }
    return nextResolve(specifier, context);
  },
});

const registry = await import('../../electron/ipc/assetRegistry.ts');
const compositionPackage = await import('../../electron/ipc/compositionPackage.ts');
const sourcePackageModule = await import('../../electron/ipc/digitalTwinSourcePackage.ts');
const sourceResourcePlanModule = await import('../../electron/ipc/digitalTwinSourceResourcePlan.ts');
const exportSceneModule = await import('../../electron/ipc/deploymentExportScene.ts');
const exportFsModule = await import('../../electron/ipc/deploymentExportFileSystem.ts');
const deploymentCompositionsModule = await import('../../electron/ipc/deploymentCompositions.ts');
const recoveryModule = await import('../../electron/ipc/compositionSceneRecovery.ts');
const clipboardModule = await import('../../electron/ipc/entityClipboardIpc.ts');
hooks.deregister();

function createMinimalGlbBytes(tag: string): Buffer {
  const json = Buffer.from(JSON.stringify({ asset: { version: '2.0', generator: tag } }), 'utf8');
  const paddedLength = Math.ceil(json.length / 4) * 4;
  const paddedJson = Buffer.alloc(paddedLength, 0x20);
  json.copy(paddedJson);
  const totalLength = 12 + 8 + paddedLength;
  const buffer = Buffer.alloc(totalLength);
  buffer.writeUInt32LE(0x46546c67, 0);
  buffer.writeUInt32LE(2, 4);
  buffer.writeUInt32LE(totalLength, 8);
  buffer.writeUInt32LE(paddedLength, 12);
  buffer.writeUInt32LE(0x4e4f534a, 16);
  paddedJson.copy(buffer, 20);
  return buffer;
}

const MINIMAL_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=';

async function createTempDir(t: Parameters<Parameters<typeof test>[1]>[0], prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(async () => {
    if (path.dirname(dir) !== os.tmpdir() || !path.basename(dir).startsWith(prefix)) {
      throw new Error('测试临时目录范围无效');
    }
    await fs.rm(dir, { recursive: true, force: true });
  });
  return dir;
}

async function createSampleComposition(sharedRoot: string, modelFixtureRoot: string, options: { withThumbnail?: boolean } = {}) {
  const palletDir = path.join(modelFixtureRoot, 'pallet');
  const boxDir = path.join(modelFixtureRoot, 'box');
  await fs.mkdir(path.join(palletDir, 'textures'), { recursive: true });
  await fs.mkdir(boxDir, { recursive: true });

  const palletGlb = path.join(palletDir, 'pallet.glb');
  const boxGlb = path.join(boxDir, 'box.glb');
  const relTexture = path.join(palletDir, 'textures', 'label.png');
  const scriptFile = path.join(palletDir, 'ignored.model.ts');
  const metaFile = path.join(palletDir, 'meta.json');
  await fs.writeFile(palletGlb, createMinimalGlbBytes('pallet'));
  await fs.writeFile(boxGlb, createMinimalGlbBytes('box'));
  await fs.writeFile(relTexture, Buffer.from(MINIMAL_PNG_BASE64, 'base64'));
  await fs.writeFile(scriptFile, 'export default function() {}\n', 'utf8');
  await fs.writeFile(metaFile, JSON.stringify({ name: 'pallet' }), 'utf8');

  registry.authorizeAssetRoot(modelFixtureRoot);
  return compositionPackage.saveCompositionPackage(sharedRoot, {
    definition: {
      schemaVersion: 1,
      name: '托盘料箱组合',
      nodes: [
        {
          id: 'node-pallet',
          name: '托盘',
          parentId: null,
          childrenIds: [],
          components: {
            transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
            modelAsset: {
              sourcePath: palletGlb,
              sourceUrl: registry.encodeAssetUrl(palletGlb),
              lengthUnit: 'm',
              unitScaleToMeters: 1,
              scriptAssets: [{ path: scriptFile, sourceUrl: registry.encodeAssetUrl(scriptFile) }],
              scriptPaths: [scriptFile],
              parameterValues: {
                relativeLabel: 'textures/label.png',
                embeddedLabel: registry.encodeAssetUrl(relTexture),
              },
            },
          },
        },
        {
          id: 'node-box',
          name: '料箱',
          parentId: null,
          childrenIds: [],
          components: {
            transform: { position: { x: 0, y: 0.2, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
            modelAsset: {
              sourcePath: boxGlb,
              sourceUrl: registry.encodeAssetUrl(boxGlb),
              lengthUnit: 'm',
              unitScaleToMeters: 1,
            },
          },
        },
      ],
    },
    ...(options.withThumbnail ? { thumbnailDataUrl: `data:image/png;base64,${MINIMAL_PNG_BASE64}` } : {}),
  });
}

test('含无 thumbnailUrl 模型生成器组合目标的场景：SOURCE 与 DIST 全链路打包、完整性绑定及脱敏验证', async (t) => {
  const root = await createTempDir(t, 'gen-comp-publish-');
  const sharedRoot = path.join(root, 'SharedResources');
  const projectRoot = path.join(root, 'Project');
  const fixtureModelsRoot = path.join(root, 'FixtureModels');
  const sourceOut = path.join(root, 'out-source');
  const distStaging = path.join(root, 'dist-staging');

  const entryNoThumb = await createSampleComposition(sharedRoot, path.join(fixtureModelsRoot, 'a'), { withThumbnail: false });
  const entryWithThumb = await createSampleComposition(sharedRoot, path.join(fixtureModelsRoot, 'b'), { withThumbnail: true });

  const sceneDocument = {
    version: 6,
    scene: {
      id: 'scene-comp-gen',
      name: '诺力五期-立库-测试',
      entityIds: ['gen-1'],
      entities: {
        'gen-1': {
          id: 'gen-1',
          name: '货物生成器',
          parentId: null,
          childrenIds: [],
          visible: true,
          components: {
            transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
            modelGenerator: {
              defaultTarget: {
                kind: 'composition',
                libraryId: entryNoThumb.id,
                revision: entryNoThumb.revision,
                displayName: '无缩略图组合',
                memberCount: 2,
              },
              rules: [
                {
                  id: 'rule-1',
                  name: '规则1',
                  target: {
                    kind: 'composition',
                    libraryId: entryWithThumb.id,
                    revision: entryWithThumb.revision,
                    displayName: '有缩略图组合',
                    thumbnailUrl: entryWithThumb.thumbnailUrl,
                    memberCount: 2,
                  },
                },
              ],
            },
          },
        },
      },
      sceneSettings: { lighting: { version: 2, bake: { enabled: false } } },
    },
  };

  const entrySceneFilePath = path.join(projectRoot, 'Scenes', 'main.scene.json');
  await fs.mkdir(path.dirname(entrySceneFilePath), { recursive: true });
  await fs.writeFile(entrySceneFilePath, JSON.stringify(sceneDocument, null, 2), 'utf8');

  const signal = new AbortController().signal;
  const source = await sourcePackageModule.buildDigitalTwinSourcePackage({
    projectRoot,
    sharedResourcesRoot: sharedRoot,
    entrySceneFilePath,
    outputRoot: sourceOut,
    manifest: {
      projectId: '9001',
      projectName: '诺力五期-立库-测试',
      editorProjectId: null,
      baseVersionId: null,
      resourceRevision: '1',
    },
    signal,
    isPlatformImageReference: () => false,
    findSyncedImageForReference: async () => null,
    skyboxCacheDependencies: { getSharedProjectSkyboxRoot: () => null },
  });

  // 1. 验证 SOURCE ZIP 完整包含两个组合包（即使其中一个没有任何 thumbnailUrl）。
  const sourceZip = await unzipper.Open.file(source.filePath);
  const sourcePaths = new Set(sourceZip.files.map((item) => item.path));
  assert.ok(
    sourcePaths.has(`Assets/Compositions/${entryNoThumb.id}/${entryNoThumb.revision}/composition.json`),
    'SOURCE 必须显式打包无 thumbnailUrl 的生成器组合定义',
  );
  assert.ok(
    sourcePaths.has(`Assets/Compositions/${entryNoThumb.id}/${entryNoThumb.revision}/entry.json`),
    'SOURCE 必须显式打包无 thumbnailUrl 的生成器组合元数据',
  );
  assert.ok(
    sourcePaths.has(`Assets/Compositions/${entryWithThumb.id}/${entryWithThumb.revision}/composition.json`),
    'SOURCE 必须打包带 thumbnailUrl 的生成器组合定义',
  );
  const portableScene = JSON.parse(
    (await sourceZip.files.find((item) => item.path === 'Scenes/main.scene.json')!.buffer()).toString('utf8'),
  );
  assert.equal(
    portableScene.scene.entities['gen-1'].components.modelGenerator.rules[0].target.thumbnailUrl,
    `editor-asset://local/${encodeURIComponent(`Assets/Compositions/${entryWithThumb.id}/${entryWithThumb.revision}/thumbnail.png`)}`,
  );

  // 2. 验证 DIST 预检、SOURCE 完整性绑定、成员资源与脱敏 composition.json 写入。
  const prepared = await exportSceneModule.prepareDeploymentExport(
    source.entrySceneContent,
    '诺力五期-立库-测试',
    [distStaging],
    signal,
    () => undefined,
    {
      skipCadReferences: true,
      sourceAssetContext: source.sourceAssetContext,
      skyboxCacheContext: { dataPlatformSkyboxRoot: null, entries: [] },
    },
  );

  // 绑定 SOURCE 资源快照完整性：确保所有成员 GLB/贴图均已锁定在 SOURCE 中。
  const boundAssetFiles = sourceResourcePlanModule.bindSourceResourceIntegrity(
    prepared.assetFiles,
    source.resourceFiles,
  );
  assert.equal(prepared.generatedCompositions.length, 2);
  // 确认组合内成员脚本与原始 entry.json/composition.json 未被作为普通资源复制到 DIST。
  assert.ok(
    !boundAssetFiles.some((file) => file.relativePath.endsWith('.ts')),
    'DIST 不得打包组合货物中无关的成员脚本',
  );
  assert.ok(
    !boundAssetFiles.some((file) => path.basename(file.destinationRelativePath) === 'entry.json'),
    'DIST 不得原样复制含本机路径的 entry.json',
  );
  assert.ok(
    boundAssetFiles.some((file) => file.destinationRelativePath.endsWith('/pallet.glb')),
    'DIST 必须包含组合成员 pallet.glb',
  );
  assert.ok(
    boundAssetFiles.some((file) => file.destinationRelativePath.endsWith('/box.glb')),
    'DIST 必须包含组合成员 box.glb',
  );
  assert.ok(
    boundAssetFiles.some((file) => file.destinationRelativePath.endsWith('/textures/label.png')),
    'DIST 必须包含组合成员相对路径贴图 textures/label.png',
  );

  await fs.mkdir(distStaging, { recursive: true });
  const copiedAssets = await exportFsModule.copyDeploymentFiles(boundAssetFiles, distStaging, 2, signal, () => undefined);
  copiedAssets.push(
    ...await deploymentCompositionsModule.writeGeneratedDeploymentCompositions(
      distStaging,
      prepared.generatedCompositions,
      copiedAssets,
      signal,
    ),
  );

  const manifest = JSON.parse(exportSceneModule.createAssetManifestContent(copiedAssets)) as {
    version: number;
    assets: Array<{ logicalUrl: string; path: string; kind: string; size: number; sha256: string }>;
  };
  const manifestByUrl = new Map(manifest.assets.map((item) => [item.logicalUrl, item]));

  // 核对 DIST 场景本身无本机路径且已移除编辑器缩略图 URL。
  const distScene = JSON.parse(prepared.sceneContent);
  assert.equal(distScene.scene.entities['gen-1'].components.modelGenerator.rules[0].target.thumbnailUrl, undefined);

  for (const entry of [entryNoThumb, entryWithThumb]) {
    const expectedLogicalUrl = createDeploymentCompositionUrl(entry.id, entry.revision);
    const expectedRelativePath = createDeploymentCompositionRelativePath(entry.id, entry.revision);
    const manifestEntry = manifestByUrl.get(expectedLogicalUrl);
    assert.ok(manifestEntry, `asset-manifest.json 必须登记 ${expectedLogicalUrl}`);
    assert.equal(manifestEntry.kind, 'metadata');
    assert.equal(manifestEntry.path, `./${expectedRelativePath.slice('project/assets/'.length)}`);

    const diskPath = path.join(distStaging, expectedRelativePath);
    const rawJson = await fs.readFile(diskPath, 'utf8');
    assert.equal(createHash('sha256').update(rawJson, 'utf8').digest('hex'), manifestEntry.sha256);
    assert.doesNotMatch(rawJson, /"(?:[A-Za-z]:[\\/]|\\\\|file:\/\/)/i, '部署版 composition.json 不得残留任何本机路径');
    assert.doesNotMatch(rawJson, /composition-file:|composition-path:/i, '部署版 composition.json 不得残留未展开的组合内部协议');

    const doc = JSON.parse(rawJson) as DeploymentCompositionDocument & Record<string, unknown>;
    assert.equal(doc.schemaVersion, DEPLOYMENT_COMPOSITION_SCHEMA_VERSION);
    assert.equal(doc.id, entry.id);
    assert.equal(doc.revision, entry.revision);
    assert.equal(doc.memberCount, 2);
    assert.equal('packagePath' in doc, false);
    assert.equal('thumbnailUrl' in doc, false);
    assert.equal('syncStatus' in doc, false);

    const palletNode = doc.definition.nodes.find((node) => node.id === 'node-pallet');
    assert.ok(palletNode);
    const palletAsset = palletNode.components.modelAsset as Record<string, unknown>;
    assert.equal(palletAsset.sourcePath, palletAsset.sourceUrl);
    assert.ok(manifestByUrl.has(String(palletAsset.sourceUrl)), '成员 GLB 虚拟 URL 必须在 asset-manifest.json 中可解析');
    assert.equal(palletAsset.scriptAssets, undefined);
    assert.equal(palletAsset.scriptPaths, undefined);
    assert.equal((palletAsset.sourceSnapshot as Record<string, unknown>)?.compositionResource, undefined);
    assert.equal((palletAsset.sourceSnapshot as Record<string, unknown>)?.contentSha256, entry.contentSha256);

    const params = palletAsset.parameterValues as Record<string, string>;
    assert.equal(params.relativeLabel, 'textures/label.png');
    assert.ok(manifestByUrl.has(params.embeddedLabel), '组合包内嵌入贴图必须改写为 asset-manifest.json 虚拟 URL');
  }
});

test('缺失生成器引用的组合包时，SOURCE 与 DIST 均明确报错阻断', async (t) => {
  const root = await createTempDir(t, 'gen-comp-missing-');
  const sharedRoot = path.join(root, 'SharedResources');
  const projectRoot = path.join(root, 'Project');
  const entrySceneFilePath = path.join(projectRoot, 'Scenes', 'main.scene.json');
  await fs.mkdir(path.dirname(entrySceneFilePath), { recursive: true });
  await fs.mkdir(sharedRoot, { recursive: true });

  const sceneContent = JSON.stringify({
    version: 6,
    scene: {
      id: 'scene-missing',
      name: '缺失组合测试',
      entityIds: ['gen-missing'],
      entities: {
        'gen-missing': {
          id: 'gen-missing',
          name: '生成器',
          components: {
            modelGenerator: {
              defaultTarget: {
                kind: 'composition',
                libraryId: 'missing-comp',
                revision: 'missing-rev',
                displayName: '缺失组合',
              },
              rules: [],
            },
          },
        },
      },
      sceneSettings: { lighting: { version: 2, bake: { enabled: false } } },
    },
  });
  await fs.writeFile(entrySceneFilePath, sceneContent, 'utf8');
  const signal = new AbortController().signal;

  await assert.rejects(
    sourcePackageModule.buildDigitalTwinSourcePackage({
      projectRoot,
      sharedResourcesRoot: sharedRoot,
      entrySceneFilePath,
      outputRoot: path.join(root, 'source-out'),
      manifest: { projectId: '1', projectName: '缺失', editorProjectId: null, baseVersionId: null, resourceRevision: '1' },
      signal,
      isPlatformImageReference: () => false,
      findSyncedImageForReference: async () => null,
      skyboxCacheDependencies: { getSharedProjectSkyboxRoot: () => null },
    }),
    /组合包不存在：missing-comp/,
  );

  await assert.rejects(
    exportSceneModule.prepareDeploymentExport(
      sceneContent,
      '缺失组合测试',
      [path.join(root, 'dist-out')],
      signal,
      () => undefined,
      {
        sourceAssetContext: { projectRoot, sharedResourcesRoot: sharedRoot, platformImagePaths: new Map() },
        skyboxCacheContext: { dataPlatformSkyboxRoot: null, entries: [] },
      },
    ),
    /组合包不存在：missing-comp/,
  );
});

test('异机打开 SOURCE 工程时 recoverSceneCompositions 自动把生成器组合包恢复到共享库', async (t) => {
  const root = await createTempDir(t, 'gen-comp-recover-');
  const machineAShared = path.join(root, 'machineA', 'SharedResources');
  const machineBShared = path.join(root, 'machineB', 'SharedResources');
  const machineBProject = path.join(root, 'machineB', 'ExtractedProject');
  const fixtureModels = path.join(root, 'FixtureModels');
  await fs.mkdir(machineBShared, { recursive: true });

  const saved = await createSampleComposition(machineAShared, fixtureModels, { withThumbnail: true });
  // 模拟从 SOURCE 解压到异机 projectRoot/Assets/Compositions/<id>/<rev>（不带 index.json）。
  const extractedPkg = path.join(machineBProject, 'Assets', 'Compositions', saved.id, saved.revision);
  await fs.cp(saved.packagePath, extractedPkg, { recursive: true });

  const scene = {
    id: 'scene-recover',
    name: '异机恢复',
    entities: {
      gen: {
        id: 'gen',
        name: '货物生成器',
        components: {
          modelGenerator: {
            defaultTarget: {
              kind: 'composition',
              libraryId: saved.id,
              revision: saved.revision,
              displayName: saved.name,
              thumbnailUrl: saved.thumbnailUrl,
            },
            rules: [],
          },
        },
      },
    },
    sceneSettings: { lighting: { version: 2 } },
  };

  const signal = new AbortController().signal;
  const recovered = await recoveryModule.recoverSceneCompositions(
    scene,
    machineBShared,
    machineBProject,
    '',
    signal,
  );
  assert.deepEqual(recovered.issues, []);

  // 验证已落盘到 machineBShared 且可通过 loadCompositionRevisionPackage 加载。
  const loaded = await compositionPackage.loadCompositionRevisionPackage([machineBShared], saved.id, saved.revision);
  assert.equal(loaded.id, saved.id);
  assert.equal(loaded.revision, saved.revision);
  assert.equal(loaded.contentSha256, saved.contentSha256);
  const writtenEntry = JSON.parse(
    await fs.readFile(path.join(loaded.packagePath, 'entry.json'), 'utf8'),
  ) as { packagePath: string; thumbnailUrl?: string };
  assert.equal(path.resolve(writtenEntry.packagePath), path.resolve(loaded.packagePath));
  assert.equal(
    writtenEntry.thumbnailUrl,
    registry.encodeAssetUrl(path.join(loaded.packagePath, 'thumbnail.png')),
  );

  // 两端都缺失且无中台时应记录 issue 而不抛异常中断打开。
  const missingResult = await recoveryModule.recoverSceneCompositions(
    {
      ...scene,
      entities: {
        gen: {
          id: 'gen',
          name: '生成器',
          components: {
            modelGenerator: {
              defaultTarget: {
                kind: 'composition',
                libraryId: 'absent-id',
                revision: 'absent-rev',
                displayName: '不存在的组合',
              },
              rules: [],
            },
          },
        },
      },
    },
    machineBShared,
    machineBProject,
    '',
    signal,
  );
  assert.equal(missingResult.issues.length, 1);
  assert.match(missingResult.issues[0].message, /不存在的组合/);
});

test('writeGeneratedDeploymentCompositions 拒绝路径篡改、资源冲突、重复内容冲突和取消信号', async (t) => {
  const root = await createTempDir(t, 'gen-comp-write-');
  const stagingRoot = path.join(root, 'staging');
  await fs.mkdir(stagingRoot, { recursive: true });
  const relativePath = createDeploymentCompositionRelativePath('comp-1', 'rev-1');
  const logicalUrl = createDeploymentCompositionUrl('comp-1', 'rev-1');
  const validItem = {
    libraryId: 'comp-1',
    revision: 'rev-1',
    destinationRelativePath: relativePath,
    logicalUrl,
    content: '{"schemaVersion":1}\n',
  };

  await assert.rejects(
    deploymentCompositionsModule.writeGeneratedDeploymentCompositions(
      stagingRoot,
      [{ ...validItem, destinationRelativePath: 'project/assets/compositions/other.json' }],
      [],
      new AbortController().signal,
    ),
    /契约不匹配/,
  );

  await assert.rejects(
    deploymentCompositionsModule.writeGeneratedDeploymentCompositions(
      stagingRoot,
      [validItem, { ...validItem, content: '{"schemaVersion":1,"diff":true}\n' }],
      [],
      new AbortController().signal,
    ),
    /重复但内容或标识冲突/,
  );

  await assert.rejects(
    deploymentCompositionsModule.writeGeneratedDeploymentCompositions(
      stagingRoot,
      [validItem],
      [{
        sourcePath: path.join(stagingRoot, relativePath),
        relativePath,
        destinationRelativePath: relativePath,
        logicalUrl,
        kind: 'metadata',
        size: 1,
        mtimeMs: 1,
        sha256: '0'.repeat(64),
      }],
      new AbortController().signal,
    ),
    /现有部署资源冲突/,
  );

  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(
    deploymentCompositionsModule.writeGeneratedDeploymentCompositions(stagingRoot, [validItem], [], aborted.signal),
    { name: 'AbortError' },
  );

  // 完全一致的重复条目自动去重，只写一次。
  const written = await deploymentCompositionsModule.writeGeneratedDeploymentCompositions(
    stagingRoot,
    [validItem, { ...validItem }],
    [],
    new AbortController().signal,
  );
  assert.equal(written.length, 1);
  assert.equal(written[0].logicalUrl, logicalUrl);
  assert.equal(written[0].kind, 'metadata');
});

test('createDeploymentSceneSummary 将模型生成器组合目标按 libraryId:revision 去重计入摘要', () => {
  const scene = {
    id: 'scene-summary',
    name: '摘要测试',
    entities: {
      gen: {
        id: 'gen',
        name: '生成器',
        components: {
          modelGenerator: {
            defaultTarget: {
              kind: 'composition',
              libraryId: 'comp-a',
              revision: 'rev-1',
              displayName: '组合A',
            },
            rules: [
              {
                id: 'r1',
                target: {
                  kind: 'composition',
                  libraryId: 'comp-a',
                  revision: 'rev-1',
                  displayName: '组合A重复引用',
                },
              },
              {
                id: 'r2',
                target: {
                  kind: 'composition',
                  libraryId: 'comp-b',
                  revision: 'rev-2',
                  displayName: '组合B',
                },
              },
            ],
          },
        },
      },
    },
    sceneSettings: {},
  } as unknown as SceneDocument;

  assert.deepEqual(createDeploymentSceneSummary(scene), {
    entityCount: 1,
    resourceCount: 2,
    modelCount: 2,
    environmentCount: 0,
    skyboxCount: 0,
    cadCount: 0,
    scriptCount: 0,
  });
});

test('跨场景剪贴板粘贴带组合生成器的实体时校验目标工作区组合库并刷新缩略图授权', async (t) => {
  const root = await createTempDir(t, 'gen-comp-clipboard-');
  const sharedRoot = path.join(root, 'SharedResources');
  const emptyWorkspace = path.join(root, 'EmptyWorkspace');
  const fixtureModels = path.join(root, 'FixtureModels');
  await fs.mkdir(emptyWorkspace, { recursive: true });
  const saved = await createSampleComposition(sharedRoot, fixtureModels, { withThumbnail: true });

  const payload = {
    schemaVersion: 1 as const,
    clipboardId: 'clip-comp-1',
    copiedAt: new Date().toISOString(),
    sourceContext: {
      sceneSessionId: 'session-1',
      sceneFilePath: null,
      projectRoot: null,
      dataPlatformBaseUrl: null,
      dataPlatformProjectId: null,
    },
    entries: [
      {
        rootId: 'gen-clip',
        entities: [
          {
            id: 'gen-clip',
            name: '复制的生成器',
            parentId: null,
            childrenIds: [],
            components: {
              modelGenerator: {
                defaultTarget: {
                  kind: 'composition',
                  libraryId: saved.id,
                  revision: saved.revision,
                  displayName: saved.name,
                  thumbnailUrl: 'editor-asset://local/Z%3A%5Cother-machine%5Cthumbnail.png',
                },
                rules: [],
              },
            },
          },
        ],
      },
    ],
  };

  const authorized: string[] = [];
  const presentResult = await clipboardModule.prepareCrossSceneClipboardForTarget(payload, {
    projectRoot: null,
    workspaceRoot: root,
    sharedResourcesRoot: sharedRoot,
    dataPlatformBaseUrl: null,
    dataPlatformProjectId: null,
    authorizeFile: (filePath) => authorized.push(filePath),
  });
  assert.equal(presentResult.available, true);
  assert.deepEqual(presentResult.missingResources, []);
  const pastedTarget = (
    (presentResult.payload?.entries[0].entities[0].components as Record<string, unknown>)
      .modelGenerator as Record<string, unknown>
  ).defaultTarget as Record<string, unknown>;
  assert.equal(pastedTarget.thumbnailUrl, saved.thumbnailUrl);
  assert.ok(authorized.some((file) => file.endsWith('thumbnail.png')));

  const missingResult = await clipboardModule.prepareCrossSceneClipboardForTarget(payload, {
    projectRoot: null,
    workspaceRoot: emptyWorkspace,
    sharedResourcesRoot: path.join(emptyWorkspace, 'SharedResources'),
    dataPlatformBaseUrl: null,
    dataPlatformProjectId: null,
    authorizeFile: () => undefined,
  });
  assert.equal(missingResult.available, true);
  assert.equal(missingResult.missingResources.length, 1);
  assert.match(missingResult.missingResources[0].reason, /缺少生成器引用的组合/);
});
