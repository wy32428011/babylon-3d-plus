import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import test from 'node:test';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire, registerHooks } from 'node:module';

// NodeNext 源码保留编译后的 .js 引用；仅在本测试加载真实模块期间映射尚未生成的 TS 文件。
// 已存在的 JS 文件保持原样，避免改写生产导入或依赖上一次 build 的产物。
async function loadSourcePackageModules() {
  const sourceRoot = new URL('../../electron/', import.meta.url);
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier.startsWith('.') && specifier.endsWith('.js')
        && context.parentURL?.startsWith(sourceRoot.href)) {
        const target = new URL(specifier, context.parentURL);
        const source = new URL(target.href.slice(0, -3) + '.ts');
        if (source.href.startsWith(sourceRoot.href) && !existsSync(target) && existsSync(source)) {
          return nextResolve(source.href, context);
        }
      }
      return nextResolve(specifier, context);
    },
  });
  try {
    return await Promise.all([
      import('../../electron/ipc/digitalTwinSourceEnvironmentRelink.ts'),
      import('../../electron/ipc/digitalTwinSourcePackage.ts'),
      import('../../electron/shared/sceneShadowBakeContract.ts'),
      import('../../electron/ipc/dataPlatformSceneRelocation.ts'),
      import('../../electron/shared/sceneLightingConfig.ts'),
      import('../../electron/shared/sceneLightingBakeContract.ts'),
      import('../../electron/ipc/digitalTwinSourceResourcePlan.ts'),
    ]);
  } finally {
    hooks.deregister();
  }
}

const [{ prepareSourceSceneEnvironment }, { buildDigitalTwinSourcePackage },
  { getSceneShadowBakeSignatureContract },
  { relocateDataPlatformScene },
  { normalizeSceneLightingConfig, normalizeSceneAppearanceConfig },
  { getSceneLightingBakeSignature, getSceneLightingBakeError }, { createSourceResourcePlan }] = await loadSourcePackageModules();

const require = createRequire(import.meta.url);
const NO_SKYBOX_CACHE = { getSharedProjectSkyboxRoot: () => null };

/** 资源收集和授权用例明确使用实时照明，避免被与被测资源无关的待烘焙门禁提前拦截。 */
function createResourceSceneSettings() {
  return { lighting: normalizeSceneLightingConfig({ version: 2, bake: { enabled: false } }),
    appearance: normalizeSceneAppearanceConfig({ version: 1 }) };
}

test('SOURCE使用全部已准备场景并保留原文件，新增未准备场景拒绝混入', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'zending-prepared-source-'));
  const projectRoot = path.join(root, 'project');
  const entry = path.join(projectRoot, 'Scenes', 'main.scene.json');
  const second = path.join(projectRoot, 'Scenes', 'second.scene.json');
  const content = (name: string) => JSON.stringify({ version: 5, scene: { name, entityIds: [], entities: {}, sceneSettings: { ...createResourceSceneSettings(),} } });
  try {
    await mkdir(path.dirname(entry), { recursive: true });
    await writeFile(entry, content('old main')); await writeFile(second, content('old second'));
    const options = { projectRoot, sharedResourcesRoot: path.join(root, 'shared'), entrySceneFilePath: entry,
      outputRoot: path.join(root, 'output'), manifest: { projectId: '42', projectName: '准备场景', editorProjectId: null, baseVersionId: null, resourceRevision: '7' },
      signal: new AbortController().signal, isPlatformImageReference: () => false, findSyncedImageForReference: async () => null,
      skyboxCacheDependencies: NO_SKYBOX_CACHE, preparedSceneContents: new Map([[entry, content('new main')], [second, content('new second')]]) };
    const result = await buildDigitalTwinSourcePackage(options);
    assert.deepEqual(result.sceneContents.map(c => JSON.parse(c).scene.name).sort(), ['new main', 'new second']);
    assert.equal(JSON.parse(result.entrySceneContent).scene.name, 'new main');
    assert.equal(await readFile(second, 'utf8'), content('old second'));
    await writeFile(path.join(projectRoot, 'Scenes', 'late.scene.json'), content('late'));
    await assert.rejects(buildDigitalTwinSourcePackage(options), /场景集合.*变化/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('SOURCE往返保留全部业务内容，旧太阳烘焙迁移后不能恢复为有效统一光照', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'zending-source-shadow-roundtrip-'));
  const projectRoot = path.join(root, 'original');
  const scenePath = path.join(projectRoot, 'Scenes', 'main.scene.json');
  const modelPath = path.join(projectRoot, 'Assets', 'Models', 'Pump', 'main.glb');
  const envPath = path.join(projectRoot, 'Assets', 'Environments', 'Floor', 'floor.glb');
  const cadPath = path.join(projectRoot, 'Assets', 'Cad', 'drawing.dxf');
  const imagePath = path.join(projectRoot, 'Assets', 'Images', 'marker.png');
  const url = (value: string) => `editor-asset://local/${encodeURIComponent(value)}`;
  const dataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a5i8AAAAASUVORK5CYII=';
  const scene: any = {
    name: '包含完整编辑内容的场景', entityIds: ['pump', 'cad'], selectedEntityId: 'pump',
    entities: {
      pump: { id: 'pump', components: { transform: { position: { x: 1, y: 2, z: 3 } },
        modelAsset: { sourcePath: modelPath, sourceUrl: url(modelPath), assetRevision: 'saved-revision', parameterValues: { length: 9, custom: '保留' } },
        telemetryBinding: { enabled: true }, clickEventBinding: { action: 'saved-action' } } },
      cad: { id: 'cad', components: { cadReference: { name: '参考图', sourcePath: cadPath, sourceUrl: url(cadPath), geometry: { lines: [[0, 0, 1, 1]] } } } },
    },
    sceneSettings: { lightingBake: { enabled: false }, environment: { packagePath: path.dirname(envPath), activeVariantUrl: url(envPath),
      variants: [{ name: 'floor', sourcePath: envPath, sourceUrl: url(envPath) }] },
      shadows: { enabled: true, mode: 'baked', darkness: .4 }, camera: { savedPose: { position: [1, 2, 3] } } },
    metadata: { futureEditorContent: { enabled: true, values: ['不会被字段白名单丢弃'] }, customImage: url(imagePath) },
  };
  scene.sceneSettings.shadows.bake = { version: 1, signature: getSceneShadowBakeSignatureContract(scene), createdAt: '2026-09-08T00:00:00Z', surfaces: [
    { key: '0:floor', kind: 'shadow-mask', dataUrl, width: 1, height: 1, uvBounds: [0, 0, 1, 1] },
    { key: '1:floor', kind: 'shadow-mask', textureRef: '0:floor', dataUrl: '', width: 1, height: 1, uvBounds: [1, 0, 2, 1] },
  ] };
  try {
    for (const file of [scenePath, modelPath, envPath, cadPath, imagePath]) await mkdir(path.dirname(file), { recursive: true });
    await writeFile(modelPath, 'model'); await writeFile(envPath, 'environment');
    await writeFile(cadPath, 'cad'); await writeFile(imagePath, 'image');
    await writeFile(scenePath, JSON.stringify({ version: 3, scene }));
    const result = await buildDigitalTwinSourcePackage({ projectRoot, sharedResourcesRoot: path.join(root, 'shared'), entrySceneFilePath: scenePath,
      outputRoot: path.join(root, 'output'), manifest: { projectId: '42', projectName: '保留场景', editorProjectId: null, baseVersionId: null, resourceRevision: '1' },
      signal: new AbortController().signal, isPlatformImageReference: () => false, findSyncedImageForReference: async () => null, skyboxCacheDependencies: NO_SKYBOX_CACHE });
    const archive = await unzipper.Open.file(result.filePath);
    const packaged = JSON.parse((await archive.files.find(file => file.path.replace(/\\/g, '/') === 'Scenes/main.scene.json')!.buffer()).toString('utf8')).scene;
    assert.equal(Object.hasOwn(packaged.sceneSettings, 'shadows'), false, '旧太阳阴影字段必须迁移掉');
    assert.equal(Object.hasOwn(packaged.sceneSettings, 'lightingBake'), false);
    assert.equal(packaged.sceneSettings.lighting.version, 2);
    assert.equal(packaged.sceneSettings.appearance.version, 1);
    assert.equal(packaged.sceneSettings.lighting.result, null, '旧太阳遮罩不能冒充新的材质与间接光结果');
    assert.equal(getSceneLightingBakeError(packaged), null, '迁移 fixture 明确关闭统一烘焙');
    const portable = (value: string) => value.replace(/\\/g, '/').slice(value.replace(/\\/g, '/').indexOf('Assets/'));
    const canonicalSettings = {
      lighting: normalizeSceneLightingConfig({ version: 2, main: { enabled: false }, shadows: { enabled: true, darkness: .4 }, bake: { enabled: false } }),
      appearance: normalizeSceneAppearanceConfig({ version: 1 }),
    };
    const expected = structuredClone(scene);
    delete expected.sceneSettings.shadows; delete expected.sceneSettings.lightingBake;
    Object.assign(expected.sceneSettings, structuredClone(canonicalSettings));
    expected.entities.pump.components.modelAsset.sourcePath = portable(modelPath);
    expected.entities.pump.components.modelAsset.sourceUrl = url(portable(modelPath));
    assert.match(packaged.entities.pump.components.modelAsset.sourceSnapshot.contentSha256, /^[0-9a-f]{64}$/);
    expected.entities.pump.components.modelAsset.sourceSnapshot = packaged.entities.pump.components.modelAsset.sourceSnapshot;
    expected.entities.cad.components.cadReference.sourcePath = portable(cadPath);
    expected.entities.cad.components.cadReference.sourceUrl = url(portable(cadPath));
    expected.metadata.customImage = url(portable(imagePath));
    expected.sceneSettings.environment.packagePath = portable(path.dirname(envPath));
    expected.sceneSettings.environment.activeVariantUrl = url(portable(envPath));
    expected.sceneSettings.environment.variants[0].sourcePath = portable(envPath);
    expected.sceneSettings.environment.variants[0].sourceUrl = url(portable(envPath));
    assert.deepEqual(packaged, expected, '除资源位置和已明确验证的光照迁移外，SOURCE必须保留完整场景对象');
    assert.deepEqual(packaged.entities.pump.components.modelAsset.parameterValues, scene.entities.pump.components.modelAsset.parameterValues);
    assert.deepEqual(packaged.sceneSettings.camera, scene.sceneSettings.camera);
    assert.ok(archive.files.some(file => file.path.replace(/\\/g, '/') === 'Assets/Cad/drawing.dxf'));
    assert.ok(archive.files.some(file => file.path.replace(/\\/g, '/') === 'Assets/Images/marker.png'));
    const reopened = (relocateDataPlatformScene({ version: 3, scene: packaged }, path.join(root, 'another-computer')) as any).scene;
    assert.equal(reopened.sceneSettings.lighting.result, null, '换工作区不能重新启用旧太阳结果');
    assert.equal(Object.hasOwn(reopened.sceneSettings, 'shadows'), false);
    assert.equal(reopened.entities.cad.components.cadReference.sourcePath, path.join(root, 'another-computer', 'Assets', 'Cad', 'drawing.dxf'));
    assert.equal(reopened.metadata.customImage, url(path.join(root, 'another-computer', 'Assets', 'Images', 'marker.png')));
    const expectedReopened = structuredClone(scene);
    delete expectedReopened.sceneSettings.shadows; delete expectedReopened.sceneSettings.lightingBake;
    Object.assign(expectedReopened.sceneSettings, structuredClone(canonicalSettings));
    expectedReopened.entities.pump.components.modelAsset.sourceSnapshot = packaged.entities.pump.components.modelAsset.sourceSnapshot;
    assert.deepEqual((relocateDataPlatformScene({ scene: reopened }, projectRoot) as any).scene, expectedReopened, '迁回原工作区后完整场景与新增快照身份应逐字段一致');
    const stale = structuredClone(scene); stale.entities.pump.components.transform.position.x++;
    const staleReopened = (relocateDataPlatformScene({ scene: stale }, path.join(root, 'stale')) as any).scene;
    assert.equal(staleReopened.sceneSettings.lighting.result, null, '过期的旧太阳结果不得因换目录被洗成新结果');
    assert.equal(Object.hasOwn(staleReopened.sceneSettings, 'shadows'), false);
    for (const change of ['revision', 'parameter', 'resource', 'sun']) {
      const changed = structuredClone(scene);
      if (change === 'revision') changed.entities.pump.components.modelAsset.assetRevision = 'new-version';
      if (change === 'parameter') changed.entities.pump.components.modelAsset.parameterValues.length++;
      if (change === 'resource') changed.entities.pump.components.modelAsset.sourcePath = 'Assets/Models/Other/main.glb';
      if (change === 'sun') changed.sceneSettings.shadows.sunAzimuthDegrees = 90;
      const migrated = (relocateDataPlatformScene({ scene: changed }, path.join(root, 'changed-' + change)) as any).scene;
      assert.equal(migrated.sceneSettings.lighting.result, null, change + '变化不能复用旧太阳烘焙');
      assert.equal(Object.hasOwn(migrated.sceneSettings, 'shadows'), false);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

const unzipper = require('unzipper') as { Open: { file: (filePath: string) => Promise<{ files: Array<{ path: string; buffer: () => Promise<Buffer> }> }> } };

async function writeEnvironmentIndex(options: {
  sharedRoot: string;
  sourceKey: string;
  resourceId: string;
  fileRevision: string;
  runtimeRevision: string;
  modelContent: string;
}): Promise<void> {
  const relativePath = `.babylon-editor/data-platform-cache/environments/${options.sourceKey}/${options.resourceId}/${options.fileRevision}/model.glb`;
  await mkdir(path.join(options.sharedRoot, '.babylon-editor'), { recursive: true });
  await writeFile(path.join(options.sharedRoot, '.babylon-editor', 'data-platform-environment-index.json'), JSON.stringify({
    version: 1,
    protocolVersion: '1',
    sourceKey: options.sourceKey,
    manifestRevision: options.runtimeRevision,
    entries: [{
      sourceKey: options.sourceKey,
      resourceId: options.resourceId,
      displayName: '园区环境',
      relativePath,
      fileName: 'model.glb',
      fileSizeBytes: Buffer.byteLength(options.modelContent),
      fileSha256: createHash('sha256').update(options.modelContent).digest('hex'),
      fileRevision: options.fileRevision,
      runtimeRevision: options.runtimeRevision,
      lengthUnit: 'meter',
      status: 'active',
      syncedAt: '2026-08-26T00:00:00.000Z',
      lastUsedAt: '2026-08-26T00:00:00.000Z',
      warning: null,
    }],
  }), 'utf8');
}

/** 新统一烘焙使用真实可复制的资源与摘要，版本变化测试不能再借用旧太阳遮罩充当有效结果。 */
async function attachCanonicalLightingBake(scene: any, projectRoot: string, entityId: string): Promise<void> {
  const assets = [];
  for (const [id, kind, file] of [['g', 'geometry', 'g.json'], ['l', 'lightmap', 'l.png'], ['p', 'probes', 'p.json']]) {
    const absolute = path.join(projectRoot, 'Assets', 'LightingBakes', 'source-fixture', file);
    const content = Buffer.from('source-lighting-' + kind);
    await mkdir(path.dirname(absolute), { recursive: true }); await writeFile(absolute, content);
    assets.push({ id, kind, url: 'editor-asset://local/' + encodeURIComponent(absolute), byteLength: content.length,
      sha256: createHash('sha256').update(content).digest('hex') });
  }
  scene.sceneSettings.lighting.bake.enabled = true;
  scene.sceneSettings.lighting.result = { version: 1, signature: getSceneLightingBakeSignature(scene), createdAt: '2026-10-21T00:00:00Z',
    engineVersion: 'source-fixture', assets, surfaces: [{ key: entityId + '/root', entityId, nodeKey: 'root', geometryAssetId: 'g', lightmapAssetId: 'l' }], probeAssetId: 'p',
    statistics: { meshCount: 1, triangleCount: 12, atlasCount: 1, probeCount: 1, textureBytes: 16, durationMs: 2 } };
}

function createPortableEnvironmentPackagePath(resourceId: string): string {
  return `Assets/Environments/Env-${resourceId}`;
}

test('源工程包保留多场景且只复制场景实际引用的共享资源', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'zending-source-package-'));
  const projectRoot = path.join(root, 'Projects', '42');
  const sharedRoot = path.join(root, 'SharedResources');
  const tempRoot = path.join(root, 'temp');
  const mainScenePath = path.join(projectRoot, 'Scenes', 'main.scene.json');
  const secondaryScenePath = path.join(projectRoot, 'Scenes', 'secondary.scene.json');
  const usedModelRoot = path.join(sharedRoot, 'Assets', 'Models', 'Model-101-Pump');
  const unusedModelRoot = path.join(sharedRoot, 'Assets', 'Models', 'Model-999-Unused');
  try {
    await Promise.all([
      mkdir(path.dirname(mainScenePath), { recursive: true }),
      mkdir(usedModelRoot, { recursive: true }),
      mkdir(unusedModelRoot, { recursive: true }),
    ]);
    await writeFile(path.join(usedModelRoot, 'main.glb'), 'used', 'utf8');
    await writeFile(path.join(usedModelRoot, 'meta.json'), '{"lengthUnit":"meter"}', 'utf8');
    await writeFile(path.join(unusedModelRoot, 'main.glb'), 'unused', 'utf8');
    const scene = (name: string) => JSON.stringify({
      version: 3,
      scene: {
        name,
        sceneSettings: createResourceSceneSettings(),
        entities: {
          model: { components: { modelAsset: { sourcePath: path.join(usedModelRoot, 'main.glb'), packagePath: usedModelRoot } } },
        },
        metadata: {
          description: path.join(unusedModelRoot, 'main.glb'),
        },
      },
    });
    await writeFile(mainScenePath, scene('主场景'), 'utf8');
    await writeFile(secondaryScenePath, scene('备用场景'), 'utf8');

    const result = await buildDigitalTwinSourcePackage({
      projectRoot,
      sharedResourcesRoot: sharedRoot,
      entrySceneFilePath: mainScenePath,
      outputRoot: tempRoot,
      manifest: {
        projectId: '42',
        projectName: '测试工程',
        editorProjectId: null,
        baseVersionId: null,
        resourceRevision: '7',
      },
      signal: new AbortController().signal,
      isPlatformImageReference: () => false,
      findSyncedImageForReference: async () => null,
      skyboxCacheDependencies: NO_SKYBOX_CACHE,
    });

    assert.equal(result.sceneCount, 2);
    assert.match(result.sha256, /^[a-f0-9]{64}$/);
    assert.ok(result.fileSize > 0);
    const archive = await unzipper.Open.file(result.filePath);
    const paths = archive.files.map((entry) => entry.path.replace(/\\/g, '/')).sort();
    assert.ok(paths.includes('.babylon-editor/digital-twin-source-manifest.json'));
    assert.ok(paths.includes('Scenes/main.scene.json'));
    assert.ok(paths.includes('Scenes/secondary.scene.json'));
    assert.ok(paths.includes('Assets/Models/Model-101-Pump/main.glb'));
    assert.ok(!paths.some((entry) => entry.includes('Model-999-Unused')));
    const manifestEntry = archive.files.find((entry) => entry.path.replace(/\\/g, '/') === '.babylon-editor/digital-twin-source-manifest.json');
    assert.ok(manifestEntry);
    const manifest = JSON.parse((await manifestEntry!.buffer()).toString('utf8'));
    assert.equal(manifest.entryScenePath, 'Scenes/main.scene.json');
    assert.equal(manifest.scenes.length, 2);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('源工程包对项目和共享缓存外的资源仅警告并继续打包有效资源', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'zending-source-external-warning-'));
  const projectRoot = path.join(root, 'project');
  const sharedRoot = path.join(root, 'shared');
  const scenePath = path.join(projectRoot, 'Scenes', 'main.scene.json');
  const validPath = path.join(sharedRoot, 'Assets', 'Models', 'Valid', 'main.glb');
  const externalPath = path.join(root, 'old-project', 'Assets', 'Models', '链条机', 'main.glb');
  try {
    await mkdir(path.dirname(scenePath), { recursive: true });
    await mkdir(path.dirname(validPath), { recursive: true });
    await mkdir(path.dirname(externalPath), { recursive: true });
    await writeFile(validPath, 'valid-model');
    await writeFile(externalPath, 'external-model-must-not-be-copied');
    await writeFile(scenePath, JSON.stringify({ version: 3, scene: {
      name: '外部资源警告', sceneSettings: createResourceSceneSettings(), entities: {
        valid: { components: { modelAsset: { sourcePath: validPath } } },
        external: { components: { modelAsset: { sourcePath: externalPath, sourceUrl: `editor-asset://local/${encodeURIComponent(externalPath)}` } } },
        missing: { components: { modelAsset: { sourcePath: path.join(root, 'missing', 'Assets', 'Models', 'Missing', 'main.glb') } } },
        unbundled: { components: { modelAsset: { sourcePath: path.join(root, 'external', 'device.glb') } } },
      },
    } }));
    const result = await buildDigitalTwinSourcePackage({
      projectRoot, sharedResourcesRoot: sharedRoot, entrySceneFilePath: scenePath,
      outputRoot: path.join(root, 'output'),
      manifest: { projectId: '42', projectName: '测试', editorProjectId: null, baseVersionId: null, resourceRevision: '7' },
      signal: new AbortController().signal,
      isPlatformImageReference: () => false,
      findSyncedImageForReference: async () => null,
      skyboxCacheDependencies: NO_SKYBOX_CACHE,
    });
    assert.ok(result.warnings.some((warning) => warning.includes('链条机') && warning.includes('已跳过')));
    assert.ok(result.warnings.some((warning) => warning.includes('Missing')));
    assert.ok(result.omittedResources.some(resource => resource.endsWith('device.glb')), 'Assets目录之外的明确本地模型也必须计入遗漏资源');
    assert.equal(result.warnings.filter((warning) => warning.includes('链条机')).length, 1);
    const archive = await unzipper.Open.file(result.filePath);
    const paths = archive.files.map((entry) => entry.path.replace(/\\/g, '/'));
    assert.ok(paths.includes('Assets/Models/Valid/main.glb'));
    assert.ok(paths.includes('Scenes/main.scene.json'));
    assert.ok(!paths.some((entry) => entry.includes('链条机') || entry.includes('Missing')));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('源工程包允许场景携带 Fetch 配置并原样保留', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'zending-source-api-key-'));
  const projectRoot = path.join(root, 'Projects', '42');
  const sharedRoot = path.join(root, 'SharedResources');
  const tempRoot = path.join(root, 'temp');
  const mainScenePath = path.join(projectRoot, 'Scenes', 'main.scene.json');
  const secondaryScenePath = path.join(projectRoot, 'Scenes', 'secondary.scene.json');
  const fetchConfig = { url: 'https://fetch.example.test/inventory', apiKey: 'source-package-test-api-key' };
  try {
    await Promise.all([
      mkdir(path.dirname(mainScenePath), { recursive: true }),
      mkdir(path.join(sharedRoot, '.babylon-editor'), { recursive: true }),
    ]);
    await writeFile(
      path.join(sharedRoot, '.babylon-editor', 'data-platform-environment-index.json'),
      'unrelated-invalid-index',
      'utf8',
    );
    await writeFile(mainScenePath, JSON.stringify({ version: 3, scene: { name: '主场景', entities: {}, sceneSettings: createResourceSceneSettings() } }), 'utf8');
    await writeFile(secondaryScenePath, JSON.stringify({
      version: 3,
      scene: { name: '备用场景', entities: {}, fetchConfig, sceneSettings: createResourceSceneSettings() },
    }), 'utf8');

    const result = await buildDigitalTwinSourcePackage({
      projectRoot,
      sharedResourcesRoot: sharedRoot,
      entrySceneFilePath: mainScenePath,
      outputRoot: tempRoot,
      manifest: {
        projectId: '42',
        projectName: '测试工程',
        editorProjectId: null,
        baseVersionId: null,
        resourceRevision: '7',
      },
      signal: new AbortController().signal,
      isPlatformImageReference: () => false,
      findSyncedImageForReference: async () => null,
      skyboxCacheDependencies: NO_SKYBOX_CACHE,
    });

    const archive = await unzipper.Open.file(result.filePath);
    const sceneEntry = archive.files.find((entry) => entry.path.replace(/\\/g, '/') === 'Scenes/secondary.scene.json');
    assert.ok(sceneEntry);
    const packagedScene = JSON.parse((await sceneEntry!.buffer()).toString('utf8'));
    assert.deepEqual(packagedScene.scene.fetchConfig, fetchConfig);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test('数字孪生源工程包按发布策略剔除 CAD 引用且不读取缺失 DXF', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'zending-source-skip-cad-'));
  const projectRoot = path.join(root, 'Projects', '42');
  const sharedRoot = path.join(root, 'SharedResources');
  const tempRoot = path.join(root, 'temp');
  const scenePath = path.join(projectRoot, 'Scenes', 'main.scene.json');
  try {
    await Promise.all([
      mkdir(path.dirname(scenePath), { recursive: true }),
      mkdir(sharedRoot, { recursive: true }),
    ]);
    await writeFile(scenePath, JSON.stringify({
      version: 3,
      scene: {
        name: '跳过 CAD',
        entityIds: ['cad'],
        entities: {
          cad: {
            components: {
              transform: { position: { x: 0, y: 0, z: 0 } },
              cadReference: {
                sourcePath: 'C:\\missing-digital-twin-cad\\layout.dxf',
                sourceUrl: 'editor-asset://local/C%3A%5Cmissing-digital-twin-cad%5Clayout.dxf',
              },
            },
          },
        },
      },
    }), 'utf8');

    const result = await buildDigitalTwinSourcePackage({
      projectRoot,
      sharedResourcesRoot: sharedRoot,
      entrySceneFilePath: scenePath,
      outputRoot: tempRoot,
      manifest: {
        projectId: '42',
        projectName: '测试工程',
        editorProjectId: null,
        baseVersionId: null,
        resourceRevision: '1',
      },
      signal: new AbortController().signal,
      isPlatformImageReference: () => false,
      findSyncedImageForReference: async () => null,
      skyboxCacheDependencies: NO_SKYBOX_CACHE,
      skipCadReferences: true,
    });

    const archive = await unzipper.Open.file(result.filePath);
    const sceneEntry = archive.files.find((entry) => entry.path.replace(/\\/g, '/') === 'Scenes/main.scene.json');
    assert.ok(sceneEntry);
    const packagedScene = JSON.parse((await sceneEntry!.buffer()).toString('utf8'));
    assert.equal('cadReference' in packagedScene.scene.entities.cad.components, false);
    assert.equal(result.sceneContents.some((item) => item.includes('missing-digital-twin-cad')), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('源工程包复制数据中台环境缓存并将场景引用改写为便携路径', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'zending-source-environment-cache-'));
  const projectRoot = path.join(root, 'Projects', '42');
  const sharedRoot = path.join(root, 'SharedResources');
  const tempRoot = path.join(root, 'temp');
  const scenePath = path.join(projectRoot, 'Scenes', 'main.scene.json');
  const sourceKey = 'd8b7b05d99f03cdcd06d43a2bcb79a4eebc77d8c1636bd0723401bae08ed3199';
  const resourceId = '2088100088037199873';
  const fileRevision = '2092171410874761217';
  const runtimeRevision = '7645194092844337573';
  const revisionRoot = path.join(
    sharedRoot,
    '.babylon-editor',
    'data-platform-cache',
    'environments',
    sourceKey,
    resourceId,
    fileRevision,
  );
  const modelPath = path.join(revisionRoot, 'model.glb');
  const modelUrl = `editor-asset://local/${encodeURIComponent(modelPath)}?assetRevision=${runtimeRevision}`;
  const alternateModelPath = path.join(revisionRoot, 'alternate.glb');
  const alternateModelUrl = `editor-asset://local/${encodeURIComponent(alternateModelPath)}?assetRevision=${runtimeRevision}`;
  const portablePackagePath = createPortableEnvironmentPackagePath(resourceId);
  const portableModelPath = `${portablePackagePath}/model.glb`;
  const portableModelUrl = `editor-asset://local/${encodeURIComponent(portableModelPath)}`;

  try {
    await Promise.all([
      mkdir(path.dirname(scenePath), { recursive: true }),
      mkdir(revisionRoot, { recursive: true }),
    ]);
    await writeFile(modelPath, 'environment', 'utf8');
    await writeFile(path.join(revisionRoot, 'metadata.json'), '{"lengthUnit":"meter"}', 'utf8');
    await writeEnvironmentIndex({
      sharedRoot,
      sourceKey,
      resourceId,
      fileRevision,
      runtimeRevision,
      modelContent: 'environment',
    });
    await writeFile(scenePath, JSON.stringify({
      version: 3,
      scene: {
        name: '环境缓存',
        entities: {},
        sceneSettings: { ...createResourceSceneSettings(),
          environment: {
            packagePath: revisionRoot,
            activeVariantUrl: modelUrl,
            variants: [
              { name: '备用效果', sourcePath: alternateModelPath, sourceUrl: alternateModelUrl },
              { name: '当前效果', sourcePath: modelPath, sourceUrl: modelUrl },
            ],
          },
        },
      },
    }), 'utf8');
    const bakedInput = JSON.parse(await readFile(scenePath, 'utf8'));
    Object.assign(bakedInput.scene.sceneSettings.environment, { source: 'data-platform', resourceType: 'ENV_MODEL',
      dataPlatformSourceKey: sourceKey, dataPlatformResourceId: resourceId, dataPlatformRevision: runtimeRevision });
    await writeFile(scenePath, JSON.stringify(bakedInput));
    const build = (stage = 'initial') => buildDigitalTwinSourcePackage({
      projectRoot,
      sharedResourcesRoot: sharedRoot,
      entrySceneFilePath: scenePath,
      outputRoot: path.join(tempRoot, stage),
      manifest: {
        projectId: '42',
        projectName: '测试工程',
        editorProjectId: null,
        baseVersionId: null,
        resourceRevision: '1',
      },
      signal: new AbortController().signal,
      isPlatformImageReference: () => false,
      findSyncedImageForReference: async () => null,
      skyboxCacheDependencies: NO_SKYBOX_CACHE,
    });

    const result = await build();
    const archive = await unzipper.Open.file(result.filePath);
    const paths = archive.files.map((entry) => entry.path.replace(/\\/g, '/'));
    assert.ok(paths.includes(portableModelPath));
    assert.equal(paths.includes(`${portablePackagePath}/metadata.json`), false);
    const sceneEntry = archive.files.find((entry) => entry.path.replace(/\\/g, '/') === 'Scenes/main.scene.json');
    assert.ok(sceneEntry);
    const sceneContent = (await sceneEntry!.buffer()).toString('utf8');
    const environment = JSON.parse(sceneContent).scene.sceneSettings.environment;
    const runtimeEnvironment = JSON.parse(result.entrySceneContent).scene.sceneSettings.environment;
    assert.equal(runtimeEnvironment.variants[0].sourcePath, modelPath, 'DIST 必须使用 SOURCE 完成定位后的同一受管资源');
    assert.ok(result.resourceFiles.some(file => path.resolve(file.sourcePath) === path.resolve(runtimeEnvironment.variants[0].sourcePath)));
    assert.equal(environment.packagePath, portablePackagePath);
    assert.equal(environment.activeVariantUrl, portableModelUrl);
    assert.equal(environment.variants.length, 1);
    assert.equal(environment.variants[0].name, '当前效果');
    assert.equal(environment.variants[0].sourcePath, portableModelPath);
    assert.equal(environment.variants[0].sourceUrl, portableModelUrl);
    assert.equal(environment.source, 'data-platform');
    assert.equal(environment.resourceType, 'ENV_MODEL');
    assert.equal(environment.dataPlatformResourceId, resourceId);
    assert.equal(environment.dataPlatformSourceKey, sourceKey);
    assert.equal(environment.dataPlatformRevision, runtimeRevision);
    const portableScene = JSON.parse(sceneContent).scene;
    assert.equal(getSceneLightingBakeError(portableScene), null, '资源定位用例明确使用实时照明');
    assert.equal(portableScene.sceneSettings.lighting.bake.enabled, false);
    const relocated = relocateDataPlatformScene({ scene: portableScene }, path.join(root, 'reopened')) as any;
    assert.equal(getSceneLightingBakeError(relocated.scene), null);
    // 先完成 active variant 筛选与受管身份规范化，再为实际输入创建新结果；备用缺失项不属于烘焙后可等价删除的输入。
    bakedInput.scene.sceneSettings.environment = structuredClone(runtimeEnvironment);
    await attachCanonicalLightingBake(bakedInput.scene, projectRoot, '$environment');
    await writeFile(scenePath, JSON.stringify(bakedInput));
    const bakedResult = await build('baked');
    const bakedArchive = await unzipper.Open.file(bakedResult.filePath);
    const bakedPortable = JSON.parse((await bakedArchive.files.find(file => file.path.replace(/\\/g, '/') === 'Scenes/main.scene.json')!.buffer()).toString('utf8')).scene;
    assert.equal(bakedPortable.sceneSettings.lighting.bake.enabled, true);
    assert.equal(getSceneLightingBakeError(bakedPortable), null, '有效 v2 GI 仅因资源搬迁不应失效');
    assert.equal(getSceneLightingBakeError((relocateDataPlatformScene({ scene: bakedPortable }, path.join(root, 'baked-reopened')) as any).scene), null);
    bakedInput.scene.sceneSettings.environment.dataPlatformRevision = '7645194092844337572';
    bakedInput.scene.sceneSettings.lighting.result.signature = getSceneLightingBakeSignature(bakedInput.scene);
    await writeFile(scenePath, JSON.stringify(bakedInput));
    await assert.rejects(build('changed-revision'), /输入或产物.*准备 SOURCE 时变化/, '准备阶段真实资源变更不能偷偷发布失效烘焙');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('源工程包拒绝通过祖先 Junction 读取共享缓存外资源', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'zending-source-environment-junction-'));
  const projectRoot = path.join(root, 'Projects', '42');
  const sharedRoot = path.join(root, 'SharedResources');
  const tempRoot = path.join(root, 'temp');
  const scenePath = path.join(projectRoot, 'Scenes', 'main.scene.json');
  const sourceKey = 'd8b7b05d99f03cdcd06d43a2bcb79a4eebc77d8c1636bd0723401bae08ed3199';
  const resourceId = '2088100088037199873';
  const fileRevision = '2092171410874761217';
  const runtimeRevision = '7645194092844337573';
  const externalSourceRoot = path.join(root, 'outside-environment-cache');
  const externalRevisionRoot = path.join(externalSourceRoot, resourceId, fileRevision);
  const linkedSourceRoot = path.join(
    sharedRoot,
    '.babylon-editor',
    'data-platform-cache',
    'environments',
    sourceKey,
  );
  const revisionRoot = path.join(linkedSourceRoot, resourceId, fileRevision);
  const modelPath = path.join(revisionRoot, 'model.glb');
  const modelUrl = `editor-asset://local/${encodeURIComponent(modelPath)}?assetRevision=${runtimeRevision}`;

  try {
    await Promise.all([
      mkdir(path.dirname(scenePath), { recursive: true }),
      mkdir(externalRevisionRoot, { recursive: true }),
      mkdir(path.dirname(linkedSourceRoot), { recursive: true }),
    ]);
    await writeFile(path.join(externalRevisionRoot, 'model.glb'), 'environment', 'utf8');
    await writeFile(path.join(externalRevisionRoot, 'secret.txt'), 'outside', 'utf8');
    await symlink(externalSourceRoot, linkedSourceRoot, process.platform === 'win32' ? 'junction' : 'dir');
    await writeEnvironmentIndex({
      sharedRoot,
      sourceKey,
      resourceId,
      fileRevision,
      runtimeRevision,
      modelContent: 'environment',
    });
    await writeFile(scenePath, JSON.stringify({
      version: 3,
      scene: {
        name: 'Junction 环境缓存',
        entities: {},
        sceneSettings: { ...createResourceSceneSettings(),
          environment: {
            packagePath: revisionRoot,
            activeVariantUrl: modelUrl,
            variants: [{ name: '默认', sourcePath: modelPath, sourceUrl: modelUrl }],
          },
        },
      },
    }), 'utf8');

    await assert.rejects(
      buildDigitalTwinSourcePackage({
        projectRoot,
        sharedResourcesRoot: sharedRoot,
        entrySceneFilePath: scenePath,
        outputRoot: tempRoot,
        manifest: {
          projectId: '42',
          projectName: '测试工程',
          editorProjectId: null,
          baseVersionId: null,
          resourceRevision: '1',
        },
        signal: new AbortController().signal,
        isPlatformImageReference: () => false,
        findSyncedImageForReference: async () => null,
        skyboxCacheDependencies: NO_SKYBOX_CACHE,
      }),
      /符号链接或 Junction/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('源工程包拒绝缺少 Sidecar 完整性记录的数据中台环境缓存', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'zending-source-environment-no-sidecar-'));
  const projectRoot = path.join(root, 'Projects', '42');
  const sharedRoot = path.join(root, 'SharedResources');
  const tempRoot = path.join(root, 'temp');
  const scenePath = path.join(projectRoot, 'Scenes', 'main.scene.json');
  const sourceKey = 'd8b7b05d99f03cdcd06d43a2bcb79a4eebc77d8c1636bd0723401bae08ed3199';
  const resourceId = '2088100088037199873';
  const fileRevision = '2092171410874761217';
  const revisionRoot = path.join(
    sharedRoot,
    '.babylon-editor',
    'data-platform-cache',
    'environments',
    sourceKey,
    resourceId,
    fileRevision,
  );
  const modelPath = path.join(revisionRoot, 'model.glb');
  try {
    await Promise.all([
      mkdir(path.dirname(scenePath), { recursive: true }),
      mkdir(revisionRoot, { recursive: true }),
    ]);
    await writeFile(modelPath, 'environment', 'utf8');
    await writeFile(scenePath, JSON.stringify({
      version: 3,
      scene: {
        name: '缺少 Sidecar 的环境缓存',
        entities: {},
        sceneSettings: { ...createResourceSceneSettings(),
          environment: {
            packagePath: revisionRoot,
            activeVariantUrl: `editor-asset://local/${encodeURIComponent(modelPath)}`,
          },
        },
      },
    }), 'utf8');

    await assert.rejects(
      buildDigitalTwinSourcePackage({
        projectRoot,
        sharedResourcesRoot: sharedRoot,
        entrySceneFilePath: scenePath,
        outputRoot: tempRoot,
        manifest: {
          projectId: '42',
          projectName: '测试工程',
          editorProjectId: null,
          baseVersionId: null,
          resourceRevision: '1',
        },
        signal: new AbortController().signal,
        isPlatformImageReference: () => false,
        findSyncedImageForReference: async () => null,
        skyboxCacheDependencies: NO_SKYBOX_CACHE,
      }),
      /Sidecar/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('源工程包拒绝数据中台环境缓存引用中的 dot-segment', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'zending-source-environment-dot-segment-'));
  const projectRoot = path.join(root, 'Projects', '42');
  const sharedRoot = path.join(root, 'SharedResources');
  const tempRoot = path.join(root, 'temp');
  const scenePath = path.join(projectRoot, 'Scenes', 'main.scene.json');
  const sourceKey = 'd8b7b05d99f03cdcd06d43a2bcb79a4eebc77d8c1636bd0723401bae08ed3199';
  const resourceId = '2088100088037199873';
  const fileRevision = '2092171410874761217';
  const unsafeModelPath = `${sharedRoot}${path.sep}.babylon-editor${path.sep}data-platform-cache${path.sep}environments${path.sep}${sourceKey}${path.sep}${resourceId}${path.sep}${fileRevision}${path.sep}..${path.sep}..${path.sep}model.glb`;
  try {
    await Promise.all([
      mkdir(path.dirname(scenePath), { recursive: true }),
      mkdir(sharedRoot, { recursive: true }),
    ]);
    await writeFile(scenePath, JSON.stringify({
      version: 3,
      scene: {
        name: '不安全环境缓存路径',
        entities: {},
        sceneSettings: { ...createResourceSceneSettings(),
          environment: {
            source: 'data-platform',
            resourceType: 'ENV_MODEL',
            dataPlatformResourceId: resourceId,
            dataPlatformSourceKey: sourceKey,
            dataPlatformRevision: '7645194092844337573',
            activeVariantUrl: `editor-asset://local/${encodeURIComponent(unsafeModelPath)}`,
          },
        },
      },
    }), 'utf8');

    await assert.rejects(
      buildDigitalTwinSourcePackage({
        projectRoot,
        sharedResourcesRoot: sharedRoot,
        entrySceneFilePath: scenePath,
        outputRoot: tempRoot,
        manifest: {
          projectId: '42',
          projectName: '测试工程',
          editorProjectId: null,
          baseVersionId: null,
          resourceRevision: '1',
        },
        signal: new AbortController().signal,
        isPlatformImageReference: () => false,
        findSyncedImageForReference: async () => null,
        skyboxCacheDependencies: NO_SKYBOX_CACHE,
      }),
      /不安全路径片段/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('源工程包拒绝 Sidecar 校验后被同长度替换的环境模型', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'zending-source-environment-toctou-'));
  const projectRoot = path.join(root, 'Projects', '42');
  const sharedRoot = path.join(root, 'SharedResources');
  const tempRoot = path.join(root, 'temp');
  const scenePath = path.join(projectRoot, 'Scenes', 'main.scene.json');
  const sourceKey = 'd8b7b05d99f03cdcd06d43a2bcb79a4eebc77d8c1636bd0723401bae08ed3199';
  const resourceId = '2088100088037199873';
  const fileRevision = '2092171410874761217';
  const runtimeRevision = '7645194092844337573';
  const revisionRoot = path.join(
    sharedRoot,
    '.babylon-editor',
    'data-platform-cache',
    'environments',
    sourceKey,
    resourceId,
    fileRevision,
  );
  const modelPath = path.join(revisionRoot, 'model.glb');
  const trustedContent = 'trusted-model';
  const replacedContent = 'altered-model';
  try {
    await Promise.all([
      mkdir(path.dirname(scenePath), { recursive: true }),
      mkdir(revisionRoot, { recursive: true }),
    ]);
    await writeFile(modelPath, trustedContent, 'utf8');
    await writeEnvironmentIndex({
      sharedRoot,
      sourceKey,
      resourceId,
      fileRevision,
      runtimeRevision,
      modelContent: trustedContent,
    });
    await writeFile(scenePath, JSON.stringify({
      version: 3,
      scene: {
        name: '复制阶段完整性校验',
        entities: {},
        sceneSettings: { ...createResourceSceneSettings(),
          environment: {
            packagePath: revisionRoot,
            activeVariantUrl: `editor-asset://local/${encodeURIComponent(modelPath)}?assetRevision=${runtimeRevision}`,
          },
        },
      },
    }), 'utf8');

    let replaced = false;
    await assert.rejects(
      buildDigitalTwinSourcePackage({
        projectRoot,
        sharedResourcesRoot: sharedRoot,
        entrySceneFilePath: scenePath,
        outputRoot: tempRoot,
        manifest: {
          projectId: '42',
          projectName: '测试工程',
          editorProjectId: null,
          baseVersionId: null,
          resourceRevision: '1',
        },
        signal: new AbortController().signal,
        isPlatformImageReference: () => false,
        findSyncedImageForReference: async () => null,
        skyboxCacheDependencies: NO_SKYBOX_CACHE,
        onProgress: (detail) => {
          if (replaced || detail !== '正在复制源工程场景…') return;
          replaced = true;
          writeFileSync(modelPath, replacedContent, 'utf8');
        },
      }),
      /复制文件 SHA-256/,
    );
    assert.equal(replaced, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('受管便携环境即使稳定身份被删除，缺少 Sidecar 仍拒绝发布', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'zending-source-portable-environment-'));
  const projectRoot = path.join(root, 'Projects', '42');
  const sharedRoot = path.join(root, 'SharedResources');
  const tempRoot = path.join(root, 'temp');
  const scenePath = path.join(projectRoot, 'Scenes', 'main.scene.json');
  const resourceId = '2088100088037199873';
  const portablePackagePath = `Assets/Environments/Env-${resourceId}`;
  const portableModelPath = `${portablePackagePath}/model.glb`;
  const portableModelUrl = `editor-asset://local/${encodeURIComponent(portableModelPath)}`;
  const localModelPath = path.join(projectRoot, ...portableModelPath.split('/'));
  try {
    await Promise.all([
      mkdir(path.dirname(scenePath), { recursive: true }),
      mkdir(path.dirname(localModelPath), { recursive: true }),
      mkdir(sharedRoot, { recursive: true }),
    ]);
    await writeFile(localModelPath, 'portable-local-model', 'utf8');
    await writeFile(scenePath, JSON.stringify({
      version: 3,
      scene: {
        name: '便携环境重发布',
        entities: {},
        sceneSettings: { ...createResourceSceneSettings(),
          environment: {
            packagePath: portablePackagePath,
            activeVariantUrl: portableModelUrl,
            variants: [{ name: '默认', sourcePath: portableModelPath, sourceUrl: portableModelUrl }],
          },
        },
      },
    }), 'utf8');

    await assert.rejects(
      buildDigitalTwinSourcePackage({
        projectRoot,
        sharedResourcesRoot: sharedRoot,
        entrySceneFilePath: scenePath,
        outputRoot: tempRoot,
        manifest: {
          projectId: '42',
          projectName: '测试工程',
          editorProjectId: null,
          baseVersionId: null,
          resourceRevision: '1',
        },
        signal: new AbortController().signal,
        isPlatformImageReference: () => false,
        findSyncedImageForReference: async () => null,
        skyboxCacheDependencies: NO_SKYBOX_CACHE,
      }),
      /Sidecar/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('便携 SOURCE 二次发布时按路径资源 ID 刷新已变更来源的受管环境', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'zending-source-portable-environment-relink-'));
  const projectRoot = path.join(root, 'Projects', '42');
  const sharedRoot = path.join(root, 'SharedResources');
  const tempRoot = path.join(root, 'temp');
  const scenePath = path.join(projectRoot, 'Scenes', 'main.scene.json');
  const resourceId = '2088100088037199873';
  const oldSourceKey = 'd8b7b05d99f03cdcd06d43a2bcb79a4eebc77d8c1636bd0723401bae08ed3199';
  const currentSourceKey = 'aa45e7400c925369a484dcf740cb335a59e8d3cd036e7a07d52381ae4c65d5df';
  const oldRuntimeRevision = '7645194092844337573';
  const currentRuntimeRevision = '7645194092844337574';
  const currentFileRevision = '2092171410874761217';
  const legacyPortablePackagePath = `Assets/Environments/Env-${resourceId}`;
  const legacyPortableModelPath = `${legacyPortablePackagePath}/model.glb`;
  const legacyPortableModelUrl = `editor-asset://local/${encodeURIComponent(legacyPortableModelPath)}`;
  const localModelPath = path.join(projectRoot, ...legacyPortableModelPath.split('/'));
  const portablePackagePath = createPortableEnvironmentPackagePath(resourceId);
  const portableModelPath = `${portablePackagePath}/model.glb`;
  const portableModelUrl = `editor-asset://local/${encodeURIComponent(portableModelPath)}`;
  const currentModelPath = path.join(
    sharedRoot,
    '.babylon-editor',
    'data-platform-cache',
    'environments',
    currentSourceKey,
    resourceId,
    currentFileRevision,
    'model.glb',
  );
  const currentModelContent = 'current-sidecar-model';
  try {
    await Promise.all([
      mkdir(path.dirname(scenePath), { recursive: true }),
      mkdir(path.dirname(localModelPath), { recursive: true }),
      mkdir(path.dirname(currentModelPath), { recursive: true }),
    ]);
    await writeFile(localModelPath, 'stale-portable-model', 'utf8');
    await writeFile(currentModelPath, currentModelContent, 'utf8');
    await writeEnvironmentIndex({
      sharedRoot,
      sourceKey: currentSourceKey,
      resourceId,
      fileRevision: currentFileRevision,
      runtimeRevision: currentRuntimeRevision,
      modelContent: currentModelContent,
    });
    await writeFile(scenePath, JSON.stringify({
      version: 3,
      scene: {
        name: '便携环境重发布',
        entities: {},
        sceneSettings: { ...createResourceSceneSettings(),
          environment: {
            packagePath: legacyPortablePackagePath,
            source: 'data-platform',
            resourceType: 'ENV_MODEL',
            dataPlatformResourceId: resourceId,
            dataPlatformSourceKey: oldSourceKey,
            dataPlatformRevision: oldRuntimeRevision,
            displayNameSnapshot: '园区环境',
            activeVariantUrl: legacyPortableModelUrl,
            variants: [{ name: '默认', sourcePath: legacyPortableModelPath, sourceUrl: legacyPortableModelUrl }],
          },
        },
      },
    }), 'utf8');

    const result = await buildDigitalTwinSourcePackage({
      projectRoot,
      sharedResourcesRoot: sharedRoot,
      entrySceneFilePath: scenePath,
      outputRoot: tempRoot,
      manifest: {
        projectId: '42',
        projectName: '测试工程',
        editorProjectId: null,
        baseVersionId: null,
        resourceRevision: '1',
      },
      signal: new AbortController().signal,
      isPlatformImageReference: () => false,
      findSyncedImageForReference: async () => null,
      skyboxCacheDependencies: NO_SKYBOX_CACHE,
    });

    const archive = await unzipper.Open.file(result.filePath);
    const modelEntry = archive.files.find((entry) => entry.path.replace(/\\/g, '/') === portableModelPath);
    assert.ok(modelEntry);
    assert.equal((await modelEntry!.buffer()).toString('utf8'), currentModelContent);
    const sceneEntry = archive.files.find((entry) => entry.path.replace(/\\/g, '/') === 'Scenes/main.scene.json');
    assert.ok(sceneEntry);
    const environment = JSON.parse((await sceneEntry!.buffer()).toString('utf8')).scene.sceneSettings.environment;
    assert.equal(environment.source, 'data-platform');
    assert.equal(environment.resourceType, 'ENV_MODEL');
    assert.equal(environment.dataPlatformResourceId, resourceId);
    assert.equal(environment.dataPlatformSourceKey, currentSourceKey);
    assert.equal(environment.dataPlatformRevision, currentRuntimeRevision);
    assert.equal(environment.displayNameSnapshot, '园区环境');
    assert.equal(environment.packagePath, portablePackagePath);
    assert.equal(environment.activeVariantUrl, portableModelUrl);
    const publishedEnvironment = JSON.parse(result.sceneContents[0]).scene.sceneSettings.environment;
    assert.equal(publishedEnvironment.dataPlatformResourceId, resourceId);
    assert.equal(publishedEnvironment.dataPlatformSourceKey, currentSourceKey);
    assert.equal(publishedEnvironment.dataPlatformRevision, currentRuntimeRevision);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('旧稳定身份仅允许按相同受管路径资源 ID 回退匹配', async () => {
  const resourceId = '2088100088037199873';
  const currentSourceKey = 'aa45e7400c925369a484dcf740cb335a59e8d3cd036e7a07d52381ae4c65d5df';
  const cacheEntry = {
    sourceKey: currentSourceKey,
    resourceId,
    runtimeRevision: '7645194092844337574',
    relativePath: `.babylon-editor/data-platform-cache/environments/${currentSourceKey}/${resourceId}/2092171410874761217/model.glb`,
    fileSizeBytes: 1,
    fileSha256: '0'.repeat(64),
  };
  const indexes = {
    byIdentity: new Map(),
    uniqueByResourceRevision: new Map(),
    uniqueByResourceId: new Map([[resourceId, cacheEntry]]),
  };
  const stableIdentity = {
    source: 'data-platform',
    resourceType: 'ENV_MODEL',
    dataPlatformResourceId: resourceId,
    dataPlatformSourceKey: 'd8b7b05d99f03cdcd06d43a2bcb79a4eebc77d8c1636bd0723401bae08ed3199',
    dataPlatformRevision: '7645194092844337573',
  };
  const unsafeReferences = [
    {
      label: '受管路径中的资源 ID 与稳定身份不一致',
      environment: { packagePath: 'Assets/Environments/Env-2088100088037199874' },
    },
    {
      label: '普通本地环境路径不能按资源 ID 回退',
      environment: { packagePath: 'Assets/Environments/Local-Campus' },
    },
    {
      label: '多个受管引用指向不同资源 ID 时不能回退',
      environment: {
        packagePath: `Assets/Environments/Env-${resourceId}`,
        activeVariantUrl: `editor-asset://local/${encodeURIComponent('Assets/Environments/Env-2088100088037199874/model.glb')}`,
      },
    },
  ];

  for (const reference of unsafeReferences) {
    await assert.rejects(
      prepareSourceSceneEnvironment({
        scene: {
          sceneSettings: { ...createResourceSceneSettings(),
            environment: { ...stableIdentity, ...reference.environment },
          },
        },
      }, 'unused-shared-root', indexes, new AbortController().signal),
      /不存在或无法唯一匹配/,
      reference.label,
    );
  }
});

test('普通本地环境使用非受管目录时不依赖 Sidecar 且保留本地修改', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'zending-source-local-portable-environment-'));
  const projectRoot = path.join(root, 'Projects', '42');
  const sharedRoot = path.join(root, 'SharedResources');
  const tempRoot = path.join(root, 'temp');
  const scenePath = path.join(projectRoot, 'Scenes', 'main.scene.json');
  const portablePackagePath = 'Assets/Environments/Local-Campus';
  const portableModelPath = `${portablePackagePath}/model.glb`;
  const portableModelUrl = `editor-asset://local/${encodeURIComponent(portableModelPath)}`;
  const localModelPath = path.join(projectRoot, ...portableModelPath.split('/'));
  const localModelContent = 'locally-modified-portable-model';
  try {
    await Promise.all([
      mkdir(path.dirname(scenePath), { recursive: true }),
      mkdir(path.dirname(localModelPath), { recursive: true }),
      mkdir(sharedRoot, { recursive: true }),
    ]);
    await writeFile(localModelPath, localModelContent, 'utf8');
    await writeFile(scenePath, JSON.stringify({
      version: 3,
      scene: {
        name: '本地便携环境',
        entities: {},
        sceneSettings: { ...createResourceSceneSettings(),
          environment: {
            packagePath: portablePackagePath,
            displayNameSnapshot: '园区环境',
            activeVariantUrl: portableModelUrl,
            variants: [{ name: '默认', sourcePath: portableModelPath, sourceUrl: portableModelUrl }],
          },
        },
      },
    }), 'utf8');

    const result = await buildDigitalTwinSourcePackage({
      projectRoot,
      sharedResourcesRoot: sharedRoot,
      entrySceneFilePath: scenePath,
      outputRoot: tempRoot,
      manifest: {
        projectId: '42',
        projectName: '测试工程',
        editorProjectId: null,
        baseVersionId: null,
        resourceRevision: '1',
      },
      signal: new AbortController().signal,
      isPlatformImageReference: () => false,
      findSyncedImageForReference: async () => null,
      skyboxCacheDependencies: NO_SKYBOX_CACHE,
    });

    const archive = await unzipper.Open.file(result.filePath);
    const modelEntry = archive.files.find((entry) => entry.path.replace(/\\/g, '/') === portableModelPath);
    assert.ok(modelEntry);
    assert.equal((await modelEntry!.buffer()).toString('utf8'), localModelContent);
    const environment = JSON.parse(result.sceneContents[0]).scene.sceneSettings.environment;
    assert.equal('dataPlatformResourceId' in environment, false);
    assert.equal(environment.packagePath, portablePackagePath);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('源工程包拒绝身份格式非法的数据中台环境缓存路径', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'zending-source-invalid-environment-identity-'));
  const projectRoot = path.join(root, 'Projects', '42');
  const sharedRoot = path.join(root, 'SharedResources');
  const tempRoot = path.join(root, 'temp');
  const scenePath = path.join(projectRoot, 'Scenes', 'main.scene.json');
  const invalidModelPath = path.join(
    sharedRoot,
    '.babylon-editor',
    'data-platform-cache',
    'environments',
    'invalid-source-key',
    '2088100088037199873',
    '2092171410874761217',
    'model.glb',
  );
  try {
    await Promise.all([
      mkdir(path.dirname(scenePath), { recursive: true }),
      mkdir(sharedRoot, { recursive: true }),
    ]);
    await writeFile(scenePath, JSON.stringify({
      version: 3,
      scene: {
        name: '非法环境缓存身份',
        entities: {},
        sceneSettings: { ...createResourceSceneSettings(),
          environment: {
            activeVariantUrl: `editor-asset://local/${encodeURIComponent(invalidModelPath)}`,
          },
        },
      },
    }), 'utf8');

    await assert.rejects(
      buildDigitalTwinSourcePackage({
        projectRoot,
        sharedResourcesRoot: sharedRoot,
        entrySceneFilePath: scenePath,
        outputRoot: tempRoot,
        manifest: {
          projectId: '42',
          projectName: '测试工程',
          editorProjectId: null,
          baseVersionId: null,
          resourceRevision: '1',
        },
        signal: new AbortController().signal,
        isPlatformImageReference: () => false,
        findSyncedImageForReference: async () => null,
        skyboxCacheDependencies: NO_SKYBOX_CACHE,
      }),
      /身份格式无效/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('源工程包拒绝 percent 编码损坏的本地环境 URL', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'zending-source-invalid-environment-url-'));
  const projectRoot = path.join(root, 'Projects', '42');
  const sharedRoot = path.join(root, 'SharedResources');
  const tempRoot = path.join(root, 'temp');
  const scenePath = path.join(projectRoot, 'Scenes', 'main.scene.json');
  try {
    await Promise.all([
      mkdir(path.dirname(scenePath), { recursive: true }),
      mkdir(sharedRoot, { recursive: true }),
    ]);
    await writeFile(scenePath, JSON.stringify({
      version: 3,
      scene: {
        name: '损坏的本地环境 URL',
        entities: {},
        sceneSettings: { ...createResourceSceneSettings(),
          environment: {
            activeVariantUrl: 'editor-asset://local/D%3A%5CDT%5CZD%5CSharedResources%5C.babylon-editor%5Cdata-platform-cache%5Cenvironments%5Cbad%ZZ',
          },
        },
      },
    }), 'utf8');

    await assert.rejects(
      buildDigitalTwinSourcePackage({
        projectRoot,
        sharedResourcesRoot: sharedRoot,
        entrySceneFilePath: scenePath,
        outputRoot: tempRoot,
        manifest: {
          projectId: '42',
          projectName: '测试工程',
          editorProjectId: null,
          baseVersionId: null,
          resourceRevision: '1',
        },
        signal: new AbortController().signal,
        isPlatformImageReference: () => false,
        findSyncedImageForReference: async () => null,
        skyboxCacheDependencies: NO_SKYBOX_CACHE,
      }),
      /本地环境资源 URL 格式无效/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('源工程包按稳定身份将旧共享目录环境重关联到当前缓存', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'zending-source-environment-relink-'));
  const projectRoot = path.join(root, 'Projects', '42');
  const sharedRoot = path.join(root, 'SharedResources');
  const tempRoot = path.join(root, 'temp');
  const scenePath = path.join(projectRoot, 'Scenes', 'main.scene.json');
  const legacyScenePath = path.join(projectRoot, 'Scenes', 'legacy.scene.json');
  const oldSourceKey = 'd8b7b05d99f03cdcd06d43a2bcb79a4eebc77d8c1636bd0723401bae08ed3199';
  const currentSourceKey = 'aa45e7400c925369a484dcf740cb335a59e8d3cd036e7a07d52381ae4c65d5df';
  const resourceId = '2088100088037199873';
  const runtimeRevision = '7645194092844337573';
  const currentFileRevision = '2092171410874761217';
  const oldRevisionRoot = path.join(
    'D:\\DT\\ZD\\SharedResources',
    '.babylon-editor',
    'data-platform-cache',
    'environments',
    oldSourceKey,
    resourceId,
    '1999999999999999999',
  );
  const oldModelPath = path.join(oldRevisionRoot, 'model.glb');
  const oldModelUrl = `editor-asset://local/${encodeURIComponent(oldModelPath)}?assetRevision=${runtimeRevision}`;
  const oldThumbnailUrl = `editor-asset://local/${encodeURIComponent(path.join(oldRevisionRoot, 'thumbnail.png'))}`;
  const currentRelativePath = `.babylon-editor/data-platform-cache/environments/${currentSourceKey}/${resourceId}/${currentFileRevision}/model.glb`;
  const currentModelPath = path.resolve(sharedRoot, ...currentRelativePath.split('/'));
  const portablePackagePath = createPortableEnvironmentPackagePath(resourceId);
  const portableModelPath = `${portablePackagePath}/model.glb`;

  try {
    await Promise.all([
      mkdir(path.dirname(scenePath), { recursive: true }),
      mkdir(path.dirname(currentModelPath), { recursive: true }),
      mkdir(path.join(sharedRoot, '.babylon-editor'), { recursive: true }),
    ]);
    await writeFile(currentModelPath, 'current-environment', 'utf8');
    await writeFile(path.join(path.dirname(currentModelPath), 'metadata.json'), '{"lengthUnit":"meter"}', 'utf8');
    await writeFile(path.join(sharedRoot, '.babylon-editor', 'data-platform-environment-index.json'), JSON.stringify({
      version: 1,
      protocolVersion: '1',
      sourceKey: currentSourceKey,
      manifestRevision: runtimeRevision,
      entries: [{
        sourceKey: currentSourceKey,
        resourceId,
        displayName: '园区环境',
        relativePath: currentRelativePath,
        fileName: 'model.glb',
        fileSizeBytes: Buffer.byteLength('current-environment'),
        fileSha256: createHash('sha256').update('current-environment').digest('hex'),
        fileRevision: currentFileRevision,
        runtimeRevision,
        lengthUnit: 'meter',
        status: 'active',
        syncedAt: '2026-08-26T00:00:00.000Z',
        lastUsedAt: '2026-08-26T00:00:00.000Z',
        warning: null,
      }],
    }), 'utf8');
    await writeFile(scenePath, JSON.stringify({
      version: 3,
      scene: {
        name: '旧环境缓存引用',
        entities: {},
        sceneSettings: { ...createResourceSceneSettings(),
          environment: {
            packagePath: oldRevisionRoot,
            source: 'data-platform',
            resourceType: 'ENV_MODEL',
            dataPlatformResourceId: resourceId,
            dataPlatformSourceKey: oldSourceKey,
            dataPlatformRevision: runtimeRevision,
            thumbnailUrl: oldThumbnailUrl,
            activeVariantUrl: oldModelUrl,
            variants: [{ name: '默认', sourcePath: oldModelPath, sourceUrl: oldModelUrl }],
          },
        },
      },
    }), 'utf8');
    await writeFile(legacyScenePath, JSON.stringify({
      version: 3,
      scene: {
        name: '无稳定身份的旧环境缓存引用',
        entities: {},
        sceneSettings: { ...createResourceSceneSettings(),
          environment: {
            packagePath: oldRevisionRoot,
            activeVariantUrl: oldModelUrl,
            variants: [{ name: '默认', sourcePath: oldModelPath, sourceUrl: oldModelUrl }],
          },
        },
      },
    }), 'utf8');

    const result = await buildDigitalTwinSourcePackage({
      projectRoot,
      sharedResourcesRoot: sharedRoot,
      entrySceneFilePath: scenePath,
      outputRoot: tempRoot,
      manifest: {
        projectId: '42',
        projectName: '测试工程',
        editorProjectId: null,
        baseVersionId: null,
        resourceRevision: '1',
      },
      signal: new AbortController().signal,
      isPlatformImageReference: () => false,
      findSyncedImageForReference: async () => null,
      skyboxCacheDependencies: NO_SKYBOX_CACHE,
    });

    const archive = await unzipper.Open.file(result.filePath);
    const paths = archive.files.map((entry) => entry.path.replace(/\\/g, '/'));
    assert.ok(paths.includes(portableModelPath));
    assert.equal(paths.includes(`${portablePackagePath}/metadata.json`), false);
    const sceneEntry = archive.files.find((entry) => entry.path.replace(/\\/g, '/') === 'Scenes/main.scene.json');
    assert.ok(sceneEntry);
    const sceneContent = (await sceneEntry!.buffer()).toString('utf8');
    const environment = JSON.parse(sceneContent).scene.sceneSettings.environment;
    assert.equal(environment.packagePath, portablePackagePath);
    assert.equal(environment.source, 'data-platform');
    assert.equal(environment.resourceType, 'ENV_MODEL');
    assert.equal(environment.dataPlatformResourceId, resourceId);
    assert.equal(environment.dataPlatformSourceKey, currentSourceKey);
    assert.equal(environment.dataPlatformRevision, runtimeRevision);
    assert.equal('thumbnailUrl' in environment, false);
    assert.equal(environment.variants[0].sourcePath, portableModelPath);
    assert.equal(sceneContent.includes(oldSourceKey), false);
    assert.equal(sceneContent.includes('D:\\\\DT\\\\ZD'), false);
    const legacySceneEntry = archive.files.find((entry) => entry.path.replace(/\\/g, '/') === 'Scenes/legacy.scene.json');
    assert.ok(legacySceneEntry);
    const legacyEnvironment = JSON.parse((await legacySceneEntry!.buffer()).toString('utf8')).scene.sceneSettings.environment;
    assert.equal(legacyEnvironment.packagePath, portablePackagePath);
    assert.equal(legacyEnvironment.source, 'data-platform');
    assert.equal(legacyEnvironment.resourceType, 'ENV_MODEL');
    assert.equal(legacyEnvironment.dataPlatformResourceId, resourceId);
    assert.equal(legacyEnvironment.dataPlatformSourceKey, currentSourceKey);
    assert.equal(legacyEnvironment.dataPlatformRevision, runtimeRevision);
    assert.equal(legacyEnvironment.variants[0].sourcePath, portableModelPath);

    await rm(scenePath);
    const legacyOnlyResult = await buildDigitalTwinSourcePackage({
      projectRoot,
      sharedResourcesRoot: sharedRoot,
      entrySceneFilePath: legacyScenePath,
      outputRoot: path.join(root, 'legacy-temp'),
      manifest: {
        projectId: '42',
        projectName: '测试工程',
        editorProjectId: null,
        baseVersionId: null,
        resourceRevision: '1',
      },
      signal: new AbortController().signal,
      isPlatformImageReference: () => false,
      findSyncedImageForReference: async () => null,
      skyboxCacheDependencies: NO_SKYBOX_CACHE,
    });
    assert.equal(legacyOnlyResult.sceneContents.length, 1);
    const legacyOnlyEnvironment = JSON.parse(
      legacyOnlyResult.sceneContents[0],
    ).scene.sceneSettings.environment;
    assert.equal(legacyOnlyEnvironment.source, 'data-platform');
    assert.equal(legacyOnlyEnvironment.resourceType, 'ENV_MODEL');
    assert.equal(legacyOnlyEnvironment.dataPlatformResourceId, resourceId);
    assert.equal(legacyOnlyEnvironment.dataPlatformSourceKey, currentSourceKey);
    assert.equal(legacyOnlyEnvironment.dataPlatformRevision, runtimeRevision);
    assert.equal(legacyOnlyEnvironment.packagePath, portablePackagePath);

    await writeFile(currentModelPath, 'CURRENT-environment', 'utf8');
    await assert.rejects(
      buildDigitalTwinSourcePackage({
        projectRoot,
        sharedResourcesRoot: sharedRoot,
        entrySceneFilePath: legacyScenePath,
        outputRoot: path.join(root, 'tampered-temp'),
        manifest: {
          projectId: '42',
          projectName: '测试工程',
          editorProjectId: null,
          baseVersionId: null,
          resourceRevision: '1',
        },
        signal: new AbortController().signal,
        isPlatformImageReference: () => false,
        findSyncedImageForReference: async () => null,
        skyboxCacheDependencies: NO_SKYBOX_CACHE,
      }),
      /SHA-256/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('源工程包拒绝普通资源目录与受管环境文件使用重叠目标', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'zending-source-environment-target-overlap-'));
  const projectRoot = path.join(root, 'Projects', '42');
  const sharedRoot = path.join(root, 'SharedResources');
  const tempRoot = path.join(root, 'temp');
  const scenePath = path.join(projectRoot, 'Scenes', 'main.scene.json');
  const managedScenePath = path.join(projectRoot, 'Scenes', 'managed.scene.json');
  const sourceKey = 'd8b7b05d99f03cdcd06d43a2bcb79a4eebc77d8c1636bd0723401bae08ed3199';
  const resourceId = '2088100088037199873';
  const fileRevision = '2092171410874761217';
  const runtimeRevision = '7645194092844337573';
  const portablePackagePath = createPortableEnvironmentPackagePath(resourceId);
  const portableModelPath = `${portablePackagePath}/model.glb`;
  const portableModelUrl = `editor-asset://local/${encodeURIComponent(portableModelPath)}`;
  const localPackageRoot = path.join(projectRoot, ...portablePackagePath.split('/'));
  const managedPackageRoot = path.join(
    sharedRoot,
    '.babylon-editor',
    'data-platform-cache',
    'environments',
    sourceKey,
    resourceId,
    fileRevision,
  );
  const managedModelPath = path.join(managedPackageRoot, 'model.glb');
  const managedModelUrl = `editor-asset://local/${encodeURIComponent(managedModelPath)}?assetRevision=${runtimeRevision}`;
  try {
    await Promise.all([
      mkdir(path.dirname(scenePath), { recursive: true }),
      mkdir(localPackageRoot, { recursive: true }),
      mkdir(managedPackageRoot, { recursive: true }),
    ]);
    await writeFile(path.join(localPackageRoot, 'model.glb'), 'local-environment', 'utf8');
    await writeFile(path.join(localPackageRoot, 'local-only.txt'), 'local-only', 'utf8');
    await writeFile(managedModelPath, 'managed-environment', 'utf8');
    await writeEnvironmentIndex({
      sharedRoot,
      sourceKey,
      resourceId,
      fileRevision,
      runtimeRevision,
      modelContent: 'managed-environment',
    });
    await writeFile(scenePath, JSON.stringify({
      version: 3,
      scene: {
        name: '普通资源冲突',
        entities: {
          local: {
            components: {
              modelAsset: {
                packagePath: portablePackagePath,
                sourcePath: portableModelPath,
                sourceUrl: portableModelUrl,
              },
            },
          },
        },
        sceneSettings: { ...createResourceSceneSettings(),},
      },
    }), 'utf8');
    await writeFile(managedScenePath, JSON.stringify({
      version: 3,
      scene: {
        name: '受管环境',
        entities: {},
        sceneSettings: { ...createResourceSceneSettings(),
          environment: {
            packagePath: managedPackageRoot,
            activeVariantUrl: managedModelUrl,
            variants: [{ name: '受管', sourcePath: managedModelPath, sourceUrl: managedModelUrl }],
          },
        },
      },
    }), 'utf8');

    await assert.rejects(
      buildDigitalTwinSourcePackage({
        projectRoot,
        sharedResourcesRoot: sharedRoot,
        entrySceneFilePath: scenePath,
        outputRoot: tempRoot,
        manifest: {
          projectId: '42',
          projectName: '测试工程',
          editorProjectId: null,
          baseVersionId: null,
          resourceRevision: '1',
        },
        signal: new AbortController().signal,
        isPlatformImageReference: () => false,
        findSyncedImageForReference: async () => null,
        skyboxCacheDependencies: NO_SKYBOX_CACHE,
      }),
      /源工程资源目标冲突/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test('SOURCE分离同模型的普通资源和固定高模，并校验完整包与元数据改写', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'zending-inspection-source-'));
  const projectRoot = path.join(root, 'project'), sharedResourcesRoot = path.join(root, 'shared');
  const entry = path.join(projectRoot, 'Scenes', 'main.scene.json');
  const lowRoot = path.join(projectRoot, 'Assets', 'Models', 'Model-101-Pump');
  const highRoot = path.join(sharedResourcesRoot, '.babylon-editor', 'fixed', 'Assets', 'Models', 'Model-101-Pump');
  const low = path.join(lowRoot, 'main.glb'), high = path.join(highRoot, 'main.gltf'), meta = path.join(highRoot, 'meta.json');
  const url = (value: string) => 'editor-asset://local/' + encodeURIComponent(value);
  const signal = new AbortController().signal;
  try {
    for (const dir of [path.dirname(entry), lowRoot, highRoot]) await mkdir(dir, { recursive: true });
    await writeFile(low, 'low-v2'); await writeFile(high, JSON.stringify({ asset: { version: '2.0' }, buffers: [{ uri: 'data:application/octet-stream;base64,AQ==', byteLength: 1 }] })); await writeFile(meta, '{"lengthUnit":"m"}');
    const plan = await createSourceResourcePlan([{ sourcePath: highRoot, destinationRelativePath: 'Assets/Models/Model-101-Pump' }], projectRoot, signal);
    const contentSha256 = plan.bundles[0].contentSha256;
    const inspection = { schemaVersion: 1, model: { dataPlatformModel: { sourceKey: 'a'.repeat(64), kind: 'model', resourceId: '101', modelPath: 'main.gltf' },
      versionId: '1', contentSha256, sourcePath: high, sourceUrl: url(high), metaPath: meta, metaUrl: url(meta), unitScaleToMeters: 1 },
      configuration: { id: '1', parameters: {} }, device: { namespace: 'factory', deviceType: 'pump', deviceNo: '1' }, parts: [{ partKey: 'body', name: '泵体', nodePath: 'Pump/Body', fixed: true }] };
    const scene = { name: 'inspection', entityIds: ['pump'], entities: { pump: { id: 'pump', components: {
      modelAsset: { sourcePath: low, sourceUrl: url(low), inspection },
    } } }, sceneSettings: createResourceSceneSettings() };
    await writeFile(entry, JSON.stringify({ version: 5, scene }));
    const options = { projectRoot, sharedResourcesRoot, entrySceneFilePath: entry, outputRoot: path.join(root, 'output'),
      manifest: { projectId: '42', projectName: 'inspection', editorProjectId: null, baseVersionId: null, resourceRevision: '1' },
      signal, isPlatformImageReference: () => false, findSyncedImageForReference: async () => null, skyboxCacheDependencies: NO_SKYBOX_CACHE };
    const result = await buildDigitalTwinSourcePackage(options);
    const archive = await unzipper.Open.file(result.filePath);
    const packaged = JSON.parse((await archive.files.find(file => file.path.replace(/\\/g, '/') === 'Scenes/main.scene.json')!.buffer()).toString('utf8')).scene.entities.pump.components.modelAsset;
    assert.notEqual(path.posix.dirname(packaged.sourcePath), path.posix.dirname(packaged.inspection.model.sourcePath));
    assert.match(packaged.inspection.model.sourcePath, /__zsrc-/);
    assert.equal(decodeURIComponent(new URL(packaged.inspection.model.metaUrl).pathname.slice(1)), packaged.inspection.model.metaPath);
    assert.equal(packaged.inspection.model.contentSha256, contentSha256);
    assert.equal(packaged.inspection.model.sourceSnapshot, undefined);
    const onlyHigh = structuredClone(scene);
    delete onlyHigh.entities.pump.components.modelAsset.sourcePath;
    delete onlyHigh.entities.pump.components.modelAsset.sourceUrl;
    await writeFile(entry, JSON.stringify({ version: 5, scene: onlyHigh }));
    await buildDigitalTwinSourcePackage({ ...options, outputRoot: path.join(root, 'high-only-output') });
    onlyHigh.entities.pump.components.modelAsset.inspection.model.contentSha256 = '0'.repeat(64);
    await writeFile(entry, JSON.stringify({ version: 5, scene: onlyHigh }));
    await assert.rejects(buildDigitalTwinSourcePackage(options), /完整内容摘要不一致/);
    await writeFile(entry, JSON.stringify({ version: 5, scene }));
    await writeFile(meta, '{"lengthUnit":"cm"}');
    await assert.rejects(buildDigitalTwinSourcePackage(options), /完整内容摘要不一致/);
    await writeFile(meta, '{"lengthUnit":"m"}');
    await writeFile(high, JSON.stringify({ asset: { version: '2.0' }, buffers: [{ uri: 'model.bin', byteLength: 1 }] }));
    await writeFile(path.join(highRoot, 'model.bin'), Buffer.from([1]));
    const external = await createSourceResourcePlan([{ sourcePath: highRoot, destinationRelativePath: 'Assets/Models/Model-101-Pump' }], projectRoot, signal);
    inspection.model.contentSha256 = external.bundles[0].contentSha256;
    await writeFile(entry, JSON.stringify({ version: 5, scene }));
    await assert.rejects(buildDigitalTwinSourcePackage(options), /不支持外部缓冲区或纹理/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
