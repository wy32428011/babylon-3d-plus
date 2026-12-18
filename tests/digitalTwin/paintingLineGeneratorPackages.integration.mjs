import assert from 'node:assert/strict';
import { createWriteStream } from 'node:fs';
import { cp, mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pipeline } from 'node:stream/promises';
import electron from 'electron';

const require = createRequire(import.meta.url);
const { app } = electron;
const root = await mkdtemp(path.join(tmpdir(), 'painting-line-packages-'));
app.setPath('userData', path.join(root, 'user-data'));
app.getAppPath = () => process.cwd();
async function cleanup() {
  const relative = path.relative(path.resolve(tmpdir()), path.resolve(root));
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)
    || !path.basename(root).startsWith('painting-line-packages-')) throw new Error('拒绝清理测试临时目录之外的路径');
  await rm(root, { recursive: true, force: true });
}

function paintingEntities(document) {
  return Object.values(document.scene.entities).filter(entity => entity.components.paintingLineGenerator);
}

app.whenReady().then(async () => {
  let code = 1;
  try {
    const { buildDigitalTwinSourcePackage } = await import('../../dist-electron/ipc/digitalTwinSourcePackage.js');
    const { buildDigitalTwinDistPackage } = await import('../../dist-electron/ipc/digitalTwinDistPackage.js');
    const { authorizeAssetFile, authorizeAssetRoot } = await import('../../dist-electron/ipc/assetRegistry.js');
    const content = await readFile('output/playwright/painting-line-generator/viewer.scene.json', 'utf8');
    const source = JSON.parse(content);
    source.scene.mqttConfig.enabled = false;
    source.scene.mqttConfig.simulatorEnabled = false;
    source.scene.sceneSettings.lighting.bake.enabled = false;
    assert.equal(paintingEntities(source).length, 1);
    const generator = paintingEntities(source)[0];
    const targetId = generator.components.paintingLineGenerator.targetEntityId;
    assert.ok(source.scene.entities[targetId]?.components.modelAsset);
    assert.equal(generator.components.paintingLineGenerator.route.kind, 'model');
    const mapId = generator.components.paintingLineGenerator.route.mapEntityId;
    assert.ok(source.scene.entities[mapId]?.components.modelAsset);
    const projectRoot = path.join(root, 'project');
    const entrySceneFilePath = path.join(projectRoot, 'Scenes', 'main.scene.json');
    await mkdir(path.dirname(entrySceneFilePath), { recursive: true });
    const packageName = 'Model-2133117905625784321-涂装物料';
    await mkdir(path.join(projectRoot, 'Assets', 'Models'), { recursive: true });
    const copiedPackageRoot = path.join(projectRoot, 'Assets', 'Models', packageName);
    await cp(path.resolve('SharedResources', 'Assets', 'Models', packageName), copiedPackageRoot, { recursive: true });
    const mapPackageName = 'Model-2129821371589033986-涂装线线体';
    const copiedMapPackageRoot = path.join(projectRoot, 'Assets', 'Models', mapPackageName);
    await cp(path.resolve('SharedResources', 'Assets', 'Models', mapPackageName), copiedMapPackageRoot, { recursive: true });
    const { scanModelPackage } = await import('../../dist-electron/ipc/modelPackageScanner.js');
    const scanned = await scanModelPackage(copiedPackageRoot);
    assert.equal(scanned.asset.metaExtensions.paintingLineRig.baseNode, 'Base');
    assert.equal(scanned.asset.metaExtensions.paintingLineRig.rockers.length, 2);
    assert.equal(typeof scanned.asset.metaExtensions.paintingLineRig.defaultAxleHeightMeters, 'string');
    const scannedMap = await scanModelPackage(copiedMapPackageRoot);
    assert.equal(scannedMap.asset.metaExtensions.paintingLineMap.sourceNode, 'EQ_04_CarryTrack');
    assert.equal(scannedMap.asset.metaExtensions.paintingLineMap.segments.length, 257);
    assert.equal(scannedMap.asset.metaExtensions.paintingLineMap.tracks[0].segmentIds.length, 13);
    authorizeAssetRoot(projectRoot);
    const { readProjectAssetIndex, writeProjectAssetIndex } = await import('../../dist-electron/ipc/projectAssetStore.js');
    await writeProjectAssetIndex(projectRoot, {
      version: 2,
      assets: [scanned.asset, scannedMap.asset].map(asset => ({ ...asset, kind: 'model', libraryKind: 'model' })),
    });
    await writeFile(path.join(copiedMapPackageRoot, 'meta.json'), '{"lengthUnit":"meter"}\n');
    const { parsePaintingLineMapPackage, exportPaintingLineMapMetadataToFile } = await import('../../dist-electron/ipc/paintingLineMapIpc.js');
    const parseRequest = {
      packagePath: copiedMapPackageRoot,
      route: { start: 'DC3', end: 'ST22', branches: { DC3: 'FB', DC4: 'FB', DC5: 'FS' } },
    };
    const parsedMap = await parsePaintingLineMapPackage(parseRequest);
    assert.equal(parsedMap.refreshed, true);
    assert.equal(parsedMap.declaration.segments.length, 257);
    assert.equal(parsedMap.declaration.tracks[0].segmentIds.length, 13);
    assert.equal(parsedMap.warnings.length, 5);
    const indexed = await readProjectAssetIndex(projectRoot);
    assert.equal(indexed.assets.find(asset => asset.id === parsedMap.asset.id).metaExtensions.paintingLineMap.segments.length, 257);
    const unchanged = await parsePaintingLineMapPackage(parseRequest);
    assert.equal(unchanged.refreshed, false);
    const exportedMetaPath = path.join(root, 'exported-painting-line-meta.json');
    await exportPaintingLineMapMetadataToFile({
      packagePath: copiedMapPackageRoot,
      expectedSourceGlbSha256: unchanged.declaration.sourceGlbSha256,
    }, exportedMetaPath);
    const exportedMeta = JSON.parse(await readFile(exportedMetaPath, 'utf8'));
    assert.equal(exportedMeta.paintingLineMap.sourceGlbSha256, unchanged.declaration.sourceGlbSha256);
    assert.equal(exportedMeta.paintingLineMap.segments.length, 257);
    await assert.rejects(exportPaintingLineMapMetadataToFile({
      packagePath: copiedMapPackageRoot,
      expectedSourceGlbSha256: unchanged.declaration.sourceGlbSha256,
    }, path.join(copiedMapPackageRoot, 'meta.json')), /不能覆盖/);
    const absoluteModelPath = path.join(copiedPackageRoot, 'ZYF_EQ_TZXC_Optimized_LowPoly_Draco.glb');
    const model = source.scene.entities[targetId].components.modelAsset;
    model.sourcePath = absoluteModelPath;
    model.sourceUrl = 'editor-asset://local/' + encodeURIComponent(absoluteModelPath);
    const absoluteMapPath = path.join(copiedMapPackageRoot, 'ZYF_EQ_TZJFX_Babylon_Draco_全高空人行道防坠网_钢构修复版(1).glb');
    const mapModel = source.scene.entities[mapId].components.modelAsset;
    mapModel.sourcePath = absoluteMapPath;
    mapModel.sourceUrl = 'editor-asset://local/' + encodeURIComponent(absoluteMapPath);
    const template = generator.components.paintingLineGenerator.defaultTarget;
    assert.equal(template?.kind, 'model');
    template.modelAsset.sourcePath = absoluteModelPath;
    template.modelAsset.sourceUrl = model.sourceUrl;
    await mkdir(path.join(root, 'shared'), { recursive: true });
    await writeFile(entrySceneFilePath, JSON.stringify(source));
    const sourcePackage = await buildDigitalTwinSourcePackage({
      projectRoot,
      sharedResourcesRoot: path.join(root, 'shared'),
      entrySceneFilePath,
      outputRoot: path.join(root, 'source-output'),
      signal: new AbortController().signal,
      manifest: { projectId: '123', projectName: '涂装线产生器验收', editorProjectId: null, baseVersionId: null, resourceRevision: '1' },
      isPlatformImageReference: () => false,
      findSyncedImageForReference: async () => null,
      skyboxCacheDependencies: { getSharedProjectSkyboxRoot: () => null },
    });
    assert.ok(sourcePackage.resourceFiles.some(file => file.sourcePath.toLowerCase().endsWith('.glb')));
    for (const file of sourcePackage.resourceFiles) authorizeAssetFile(file.sourcePath);
    const distPackage = await buildDigitalTwinDistPackage({
      projectId: '123',
      publishName: '涂装线产生器验收',
      sceneContent: sourcePackage.entrySceneContent,
      sourceResourceFiles: sourcePackage.resourceFiles,
      sourceAssetContext: sourcePackage.sourceAssetContext,
      outputRoot: path.join(root, 'dist-output'),
      signal: new AbortController().signal,
    });
    const unzipper = require('unzipper');
    const readEntry = async (archivePath, entryPath) => {
      const archive = await unzipper.Open.file(archivePath);
      const entry = archive.files.find(file => file.path.replace(/\\/g, '/') === entryPath);
      assert.ok(entry, entryPath);
      return JSON.parse((await entry.buffer()).toString('utf8'));
    };
    for (const [archive, entryPath] of [[sourcePackage.filePath, 'Scenes/main.scene.json'], [distPackage.filePath, 'project/scene.json']]) {
      const packaged = await readEntry(archive, entryPath);
      const packagedGenerator = paintingEntities(packaged)[0];
      assert.equal(packagedGenerator.components.paintingLineGenerator.targetEntityId, targetId);
      assert.equal(packagedGenerator.components.paintingLineGenerator.drive.playback, 'ping-pong');
      assert.equal(packagedGenerator.components.paintingLineGenerator.route.mapEntityId, mapId);
      assert.ok(packaged.scene.entities[mapId]?.components.modelAsset.metaExtensions.paintingLineMap);
      assert.equal(packagedGenerator.components.paintingLineGenerator.defaultTarget.kind, 'model');
      assert.equal(
        packagedGenerator.components.paintingLineGenerator.defaultTarget.modelAsset.metaExtensions.paintingLineRig.kind,
        'four-wheel-linked-carrier',
      );
      assert.equal(
        typeof packagedGenerator.components.paintingLineGenerator.defaultTarget.modelAsset.metaExtensions.paintingLineRig.defaultAxleHeightMeters,
        'string',
      );
      assert.ok(packaged.scene.entities[targetId]?.components.modelAsset);
    }
    assert.equal(await readFile(entrySceneFilePath, 'utf8'), JSON.stringify(source), '打包不能修改原场景');

    const viewerRoot = path.resolve('output/playwright/painting-line-generator/viewer');
    const distArchive = await unzipper.Open.file(distPackage.filePath);
    for (const entry of distArchive.files) {
      const destination = path.resolve(viewerRoot, entry.path);
      const relative = path.relative(viewerRoot, destination);
      assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative));
      if (entry.type === 'Directory') await mkdir(destination, { recursive: true });
      else {
        await mkdir(path.dirname(destination), { recursive: true });
        await pipeline(entry.stream(), createWriteStream(destination));
      }
    }
    await writeFile('output/playwright/painting-line-generator/packages-result.json', JSON.stringify({
      ok: true,
      sourceFiles: sourcePackage.resourceFiles.length,
      distFiles: distPackage.fileCount,
      route: 'model',
      targetId,
      viewerRoot,
    }, null, 2));
    console.log('PASS: 涂装线 SOURCE/DIST ZIP 保留 POI、线体主路线、小车绑定和两份真实 GLB。');
    code = 0;
  } catch (error) {
    console.error(error);
  } finally {
    await cleanup();
    app.exit(code);
  }
}).catch(error => { console.error(error); app.exit(1); });
