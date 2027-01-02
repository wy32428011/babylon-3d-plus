import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const repoRoot = new URL('../../', import.meta.url);
const tsResolveHooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('.') && context.parentURL?.startsWith(repoRoot.href) && !context.parentURL.includes('/node_modules/')) {
      const candidate = new URL(specifier, context.parentURL);
      if (!existsSync(candidate) && existsSync(new URL(`${candidate.href}.ts`))) {
        return { url: new URL(`${candidate.href}.ts`).href, shortCircuit: true };
      }
      if (!existsSync(candidate) && candidate.href.endsWith('.js') && existsSync(new URL(candidate.href.replace(/\.js$/, '.ts')))) {
        return { url: new URL(candidate.href.replace(/\.js$/, '.ts')).href, shortCircuit: true };
      }
    }
    return next(specifier, context);
  },
});

const {
  assertSafeUe5BundleRelativePath,
  BUILTIN_EFFECT_TO_UE5_NIAGARA_MAP,
  isSupportedUe5EngineVersion,
  validateUe5EngineExecutablePath,
} = await import('../../electron/shared/ue5SceneBundleContract.ts');
const { exportUe5SceneBundle } = await import('../../electron/ipc/ue5BundleExportService.ts');
const { createUe5EngineConfigurationService } = await import('../../electron/ipc/ue5EngineConfiguration.ts');
const { POI_EFFECT_KINDS } = await import('../../src/editor/model/poiEffect.ts');
const { parseUe5PlayerRuntimeConfig } = await import('../../src/ue5-player/ue5RuntimeConfig.ts');
tsResolveHooks.deregister();

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

test('UE5 Scene Bundle 零引擎导出支持目录/ZIP、资源按 SHA-256 去重、脱敏凭据且保持静态/动态语义完整', async () => {
  const rootDir = await mkdtemp(path.join(os.tmpdir(), 'zending-ue5-bundle-test-'));
  try {
    const assetsDir = path.join(rootDir, 'assets');
    await mkdir(assetsDir, { recursive: true });
    const envPath = path.join(assetsDir, 'factory.glb');
    const shelfPath = path.join(assetsDir, 'shelf.glb');
    const shelfCopyPath = path.join(assetsDir, 'shelf_dup.glb');
    const skyboxPath = path.join(assetsDir, 'studio.hdr');
    const geojsonPath = path.join(assetsDir, 'park.geojson');

    const envBytes = Buffer.from('GLB-ENV-CONTENT-1');
    const shelfBytes = Buffer.from('GLB-SHELF-DUPLICATED-CONTENT');
    const skyboxBytes = Buffer.from('#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n');
    const geojsonBytes = Buffer.from(JSON.stringify({ type: 'FeatureCollection', features: [] }));

    await Promise.all([
      writeFile(envPath, envBytes),
      writeFile(shelfPath, shelfBytes),
      writeFile(shelfCopyPath, shelfBytes), // 与 shelfPath 内容完全相同，验证自动去重
      writeFile(skyboxPath, skyboxBytes),
      writeFile(geojsonPath, geojsonBytes),
    ]);

    const sceneDoc = {
      version: 6,
      scene: {
        id: 'scene-ue5-demo',
        name: '中鼎旗舰工厂',
        mqttConfig: {
          enabled: true,
          address: 'wss://secretUser:secretPass@broker.local:8084/mqtt?token=abc123',
          subscriptions: [{ topic: 'factory/+/telemetry', qos: 0, adapter: { kind: 'epv' } }],
        },
        sceneSettings: {
          environment: {
            activeVariantUrl: 'editor-asset://local/env',
            variants: [{ sourcePath: envPath, sourceUrl: 'editor-asset://local/env', unitScaleToMeters: 1 }],
            transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
          },
          skybox: { sourcePath: skyboxPath, rotationDegrees: 45 },
          lighting: {
            main: { enabled: true, color: '#fff4e5', azimuthDegrees: 50, elevationDegrees: 60, intensity: 3.0 },
            environmentIntensity: 0.85,
            shadows: { enabled: true },
          },
          appearance: { exposure: 1.2, toneMappingType: 'pbr-neutral' },
          camera: {
            projection: 'perspective',
            savedPose: { alpha: -Math.PI / 2, beta: Math.PI / 3, radius: 24, target: { x: 1, y: 2, z: 3 } },
          },
          regionViews: [
            { id: 'rv-1', name: 'A区高位库', pose: { alpha: 0, beta: 1.1, radius: 15, target: { x: 10, y: 0, z: 5 } } },
          ],
          gis: {
            enabled: true,
            origin: { longitude: 120.155, latitude: 30.274, altitudeMeters: 12, trueNorthOffsetDegrees: 3.5 },
            tilesetLayers: [{ id: 'ts-1', name: '园区实景', url: 'https://gis.local/tiles/tileset.json', visible: true }],
            vectorLayers: [{ id: 'vec-1', name: '园区边界', sourcePath: geojsonPath, visible: true }],
          },
          historyReplay: { enabled: true },
        },
        entityIds: ['ent-shelf-1', 'ent-shelf-2', 'ent-stacker-1', 'ent-light-1', 'ent-patrol-1'],
        entities: {
          'ent-shelf-1': {
            id: 'ent-shelf-1',
            name: '静态货架-1',
            assetCode: 'SHELF-01',
            visible: true,
            components: {
              transform: { position: { x: 2, y: 0, z: 4 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
              modelAsset: { sourcePath: shelfPath, deviceType: 'SHELF', unitScaleToMeters: 1 },
            },
          },
          'ent-shelf-2': {
            id: 'ent-shelf-2',
            name: '静态货架-2',
            assetCode: 'SHELF-02',
            visible: true,
            components: {
              transform: { position: { x: 6, y: 0, z: 4 }, rotation: { x: 0, y: Math.PI / 2, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
              modelAsset: { sourcePath: shelfCopyPath, deviceType: 'SHELF', unitScaleToMeters: 1 },
            },
          },
          'ent-stacker-1': {
            id: 'ent-stacker-1',
            name: '1号堆垛机',
            assetCode: 'STK-01',
            visible: true,
            components: {
              transform: { position: { x: 0, y: 0, z: 10 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
              modelAsset: { sourcePath: shelfPath, deviceType: 'STACKER', unitScaleToMeters: 1 },
              telemetryBinding: { deviceType: 'STACKER', assetCode: 'STK-01' },
              clickEventBinding: { mode: 'show-chart', chartId: 'chart-99' },
              poiEffect: { effectType: 'alarm-beacon' },
            },
          },
          'ent-light-1': {
            id: 'ent-light-1',
            name: '车间顶灯',
            components: {
              transform: { position: { x: 0, y: 8, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
              light: { lightKind: 'point', color: '#ffeecc', intensity: 2, range: 25, castShadows: true },
            },
          },
          'ent-patrol-1': {
            id: 'ent-patrol-1',
            name: '主巡检路线',
            components: {
              transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
              autoPatrol: {
                loop: true,
                waypoints: [{ id: 'wp-1', name: '入口', durationSeconds: 4, dwellSeconds: 1, camera: { alpha: 0, beta: 1, radius: 12, target: { x: 0, y: 1, z: 0 } } }],
              },
            },
          },
        },
      },
    };

    const dirOut = path.join(rootDir, 'out-dir');
    const dirRes = await exportUe5SceneBundle({
      sceneContent: JSON.stringify(sceneDoc),
      bundleName: '中鼎旗舰工厂',
      outputPath: dirOut,
      format: 'directory',
      isAllowedSourceFile: (p) => path.resolve(p).startsWith(path.resolve(assetsDir)),
      pixelStreaming: {
        signalingUrl: 'ws://127.0.0.1:8888',
        streamId: 'factory-01',
        fallbackBabylonUrl: './index.html',
        fallbackTimeoutMs: 6000,
        autoFallbackOnCapacityFull: true,
      },
    });

    // 5 个引用中 2 个货架 + 1 个堆垛机共用同一份 shelfBytes -> 去重后应正好 4 个资产（env + shelf + skybox + geojson）
    assert.equal(dirRes.assetCount, 4);
    assert.equal(dirRes.manifest.schemaVersion, 1);
    assert.ok(dirRes.manifest.environment?.modelPath.startsWith('assets/environment/'));
    assert.equal(dirRes.manifest.lighting.skyboxPath?.startsWith('assets/skybox/'), true);
    assert.equal(dirRes.manifest.lighting.localLights.length, 1);
    assert.equal(dirRes.manifest.cameras.regionViews.length, 1);
    assert.equal(dirRes.manifest.cameras.patrolRoutes.length, 1);
    assert.equal(dirRes.manifest.gis.enabled, true);
    assert.equal(dirRes.manifest.gis.origin?.longitude, 120.155);
    assert.equal(dirRes.manifest.gis.tilesetUrls.length, 1);
    assert.equal(dirRes.manifest.gis.vectorLayers[0]?.filePath?.startsWith('assets/gis/'), true);

    // 静态 vs 动态分流
    const shelf1 = dirRes.manifest.entities.find((e) => e.entityId === 'ent-shelf-1');
    const shelf2 = dirRes.manifest.entities.find((e) => e.entityId === 'ent-shelf-2');
    const stacker = dirRes.manifest.entities.find((e) => e.entityId === 'ent-stacker-1');
    assert.equal(shelf1?.mobility, 'Static');
    assert.equal(shelf1?.naniteEnabled, true);
    assert.equal(shelf1?.modelPath, shelf2?.modelPath, '重复 GLB 应复用同一去重路径');
    assert.equal(stacker?.mobility, 'Movable');
    assert.equal(stacker?.naniteEnabled, false);
    assert.equal(stacker?.niagaraEffectTemplate, '/ZendingTwinBridge/Niagara/NS_AlarmBeacon');

    // MQTT 凭据与 query 必须被剥离
    assert.equal(dirRes.manifest.telemetry.mqttWsAddress, 'wss://broker.local:8084/mqtt');
    assert.equal(dirRes.manifest.telemetry.historyReplayEnabled, true);

    // 校验同步生成的 ue5-runtime-config.json 结构完整且通过解析器严格校验
    const runtimeCfgRaw = JSON.parse(await readFile(path.join(dirOut, 'ue5-runtime-config.json'), 'utf8')) as Record<string, unknown>;
    const parsedRuntimeCfg = parseUe5PlayerRuntimeConfig(runtimeCfgRaw);
    assert.equal(parsedRuntimeCfg.signalingUrl, 'ws://127.0.0.1:8888/');
    assert.equal(parsedRuntimeCfg.streamId, 'factory-01');
    assert.equal(parsedRuntimeCfg.fallbackBabylonUrl, './index.html');
    assert.equal(parsedRuntimeCfg.fallbackTimeoutMs, 6000);
    assert.equal(parsedRuntimeCfg.showEngineSwitcher, true);

    // 校验 asset-hashes.json 内每个文件真实 SHA-256 一致
    const hashesDoc = JSON.parse(await readFile(path.join(dirOut, 'asset-hashes.json'), 'utf8')) as {
      files: Array<{ path: string; sha256: string; sizeBytes: number }>;
    };
    assert.equal(hashesDoc.files.length, 4);
    for (const fileEntry of hashesDoc.files) {
      const diskBytes = await readFile(path.join(dirOut, fileEntry.path));
      assert.equal(sha256(diskBytes), fileEntry.sha256);
      assert.equal(diskBytes.length, fileEntry.sizeBytes);
    }

    // 同时验证 ZIP 格式导出
    const zipOut = path.join(rootDir, 'bundle.zip');
    const zipRes = await exportUe5SceneBundle({
      sceneContent: JSON.stringify(sceneDoc),
      bundleName: '中鼎旗舰工厂',
      outputPath: zipOut,
      format: 'zip',
      isAllowedSourceFile: (p) => path.resolve(p).startsWith(path.resolve(assetsDir)),
    });
    assert.equal(zipRes.format, 'zip');
    assert.ok((await stat(zipOut)).size > 100);
  } finally {
    await rm(rootDir, { recursive: true, force: true });
  }
});

test('UE5 路径安全校验拦截目录穿越，且无 UE5 引擎环境时配置服务优雅降级', async () => {
  assert.equal(assertSafeUe5BundleRelativePath('assets/model/a.glb'), 'assets/model/a.glb');
  for (const bad of ['', '../escape.glb', 'assets/../secret', '/etc/passwd', 'C:\\Windows\\a.glb', 'a\\b.glb']) {
    assert.throws(() => assertSafeUe5BundleRelativePath(bad));
  }

  assert.equal(isSupportedUe5EngineVersion('5.4.0'), true);
  assert.equal(isSupportedUe5EngineVersion('5.5.1'), true);
  assert.equal(isSupportedUe5EngineVersion('5.3.2'), false);
  assert.equal(isSupportedUe5EngineVersion('4.27.2'), false);

  assert.equal(
    validateUe5EngineExecutablePath('C:\\Program Files\\Epic Games\\UE_5.5\\Engine\\Binaries\\Win64\\UnrealEditor-Cmd.exe'),
    'C:\\Program Files\\Epic Games\\UE_5.5\\Engine\\Binaries\\Win64\\UnrealEditor-Cmd.exe',
  );
  assert.throws(() => validateUe5EngineExecutablePath('UnrealEditor-Cmd.exe'));
  assert.throws(() => validateUe5EngineExecutablePath('C:\\Windows\\System32\\cmd.exe'));

  const userDataDir = await mkdtemp(path.join(os.tmpdir(), 'zending-ue5-cfg-'));
  try {
    const svc = createUe5EngineConfigurationService({
      userDataDirectory: userDataDir,
      getEnvironmentPath: () => undefined,
      installationCandidates: async () => [],
    });
    const cfg = await svc.getConfiguration();
    assert.equal(cfg.engine.available, false);
    assert.match(cfg.engine.message ?? '', /零引擎导出/);
  } finally {
    await rm(userDataDir, { recursive: true, force: true });
  }
});

test('UE5 Scene Bundle 精确适配真实 SceneDocument Schema（标量环境缩放/实体天空盒/GIS anchor/regionViews.camera.savedPose/autoPatrol.pose/rectArea/67种真实EFF/光墙围栏）', async () => {
  // 1. 断言仓库全部 67 种真实 POI_EFFECT_KINDS 均在 UE5 Niagara/材质映射表中具备精确条目（不落空）
  for (const kind of POI_EFFECT_KINDS) {
    assert.ok(
      typeof BUILTIN_EFFECT_TO_UE5_NIAGARA_MAP[kind] === 'string' && BUILTIN_EFFECT_TO_UE5_NIAGARA_MAP[kind].startsWith('/ZendingTwinBridge/'),
      `缺失真实 EFF 类型映射：${kind}`,
    );
  }

  const rootDir = await mkdtemp(path.join(os.tmpdir(), 'zending-ue5-real-schema-'));
  try {
    const assetsDir = path.join(rootDir, 'assets');
    await mkdir(assetsDir, { recursive: true });
    const envPath = path.join(assetsDir, 'plant.glb');
    const skyPath = path.join(assetsDir, 'noon.hdr');
    const modelPath = path.join(assetsDir, 'robot.glb');
    await Promise.all([
      writeFile(envPath, Buffer.from('REAL-ENV-GLB')),
      writeFile(skyPath, Buffer.from('#?RADIANCE\nREAL-SKY\n')),
      writeFile(modelPath, Buffer.from('REAL-ROBOT-GLB')),
    ]);

    // 严格按真实 SceneDocument / components.ts / sceneGisContract.ts / sceneRegionViews.ts 结构构造
    const realSceneDoc = {
      version: 6,
      scene: {
        id: 'real-scene-01',
        name: '真实结构工厂',
        mqttConfig: { enabled: false, ip: '', address: '', topic: '', subscriptions: [], simulatorEnabled: false, simulatorAssetCode: '', simulatorScenario: 'cycle', simulatorIntervalMs: 500 },
        sceneSettings: {
          environment: {
            packagePath: assetsDir,
            lengthUnit: 'meter',
            unitScaleToMeters: 1,
            placementMode: 'scene-base',
            transform: { position: { x: 1, y: 0, z: 2 }, rotation: { x: 0, y: 0, z: 0 }, scale: 2.5 },
            visible: true,
            opacity: 1,
            activeVariantUrl: 'editor-asset://local/env-1',
            variants: [{ name: '厂房', sourcePath: envPath, sourceUrl: 'editor-asset://local/env-1' }],
          },
          skybox: null,
          lighting: { main: { source: 'managed', enabled: true, color: '#ffffff', azimuthDegrees: 45, elevationDegrees: 50, intensity: 2 }, environmentIntensity: 0.7, shadows: { enabled: true } },
          appearance: { exposure: 1.0, toneMappingType: 'aces' },
          camera: {
            savedPose: { alpha: -Math.PI / 2, beta: Math.PI / 3, radius: 30, target: { x: 0, y: 1, z: 0 } },
            savedOrientation: 'orbit',
            savedProjection: 'orthographic',
            viewDistance: 12000,
          },
          regionViews: [
            {
              id: 'rv-real-1',
              name: '东区俯视',
              camera: {
                savedPose: { alpha: 0, beta: 1.2, radius: 20, target: { x: 5, y: 2, z: 10 } },
                savedOrientation: 'orbit',
                savedProjection: 'orthographic',
              },
            },
          ],
          gis: {
            version: 1,
            enabled: true,
            anchor: { longitude: 121.4737, latitude: 31.2304, altitudeMeters: 18.5, northYawDegrees: 12.25, crs: 'WGS84' },
            tilesetLayers: [{ id: 'ts-real', name: '倾斜摄影', visible: true, sourceKind: 'url', url: 'https://gis.test/tileset.json' }],
            vectorLayers: [{ id: 'vec-remote', name: '远端矢量', visible: true, sourceKind: 'url', sourceUrl: 'https://gis.test/zone.geojson' }],
          },
        },
        entityIds: ['ent-sky', 'ent-rect-light', 'ent-spot-light', 'ent-hemi-light', 'ent-patrol', 'ent-fence', 'ent-scan-model'],
        entities: {
          'ent-sky': {
            id: 'ent-sky',
            name: '天空盒',
            parentId: null,
            childrenIds: [],
            components: {
              transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: Math.PI / 2, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
              skybox: { packagePath: assetsDir, sourcePath: skyPath, sourceUrl: 'editor-asset://local/sky', format: 'hdr', intensity: 1.2, resolution: 512 },
            },
          },
          'ent-rect-light': {
            id: 'ent-rect-light',
            name: '矩形面灯',
            parentId: null,
            childrenIds: [],
            components: {
              transform: { position: { x: 0, y: 5, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
              light: { lightKind: 'rectArea', intensity: 1.5, color: '#ffffff', range: 15 },
            },
          },
          'ent-spot-light': {
            id: 'ent-spot-light',
            name: '射灯',
            parentId: null,
            childrenIds: [],
            components: {
              transform: { position: { x: 2, y: 6, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
              light: { lightKind: 'spot', intensity: 2, angle: Math.PI / 3, range: 20 },
            },
          },
          'ent-hemi-light': {
            id: 'ent-hemi-light',
            name: '环境补光',
            parentId: null,
            childrenIds: [],
            components: {
              transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
              light: { lightKind: 'hemispheric', intensity: 0.4 },
            },
          },
          'ent-patrol': {
            id: 'ent-patrol',
            name: '厂区巡检',
            parentId: null,
            childrenIds: [],
            components: {
              transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
              autoPatrol: {
                enabled: true,
                autoStart: false,
                pathType: 'smooth',
                playbackMode: 'loop',
                waypoints: [
                  { id: 'wp-real-1', pose: { alpha: 0, beta: Math.PI / 2, radius: 10, target: { x: 3, y: 1, z: 4 } }, travelDurationSeconds: 5.5, dwellSeconds: 2, arrivalActions: [] },
                ],
              },
            },
          },
          'ent-fence': {
            id: 'ent-fence',
            name: '高危光墙围栏',
            parentId: null,
            childrenIds: [],
            components: {
              transform: { position: { x: 10, y: 0, z: 20 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
              poiEffect: {
                effectKind: 'light-wall-fence',
                enabled: true,
                primaryColor: '#22dfff',
                secondaryColor: '#a8f5ff',
                intensity: 1,
                speed: 1,
                density: 1,
                lightWall: { height: 3, opacity: 0.8, points: [{ x: 0, z: 0 }, { x: 4, z: 0 }, { x: 4, z: 5 }, { x: 0, z: 5 }] },
              },
            },
          },
          'ent-scan-model': {
            id: 'ent-scan-model',
            name: '机械臂-01',
            parentId: null,
            childrenIds: [],
            components: {
              transform: { position: { x: 1, y: 0, z: 2 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
              modelAsset: { sourcePath: modelPath, sourceUrl: 'editor-asset://local/robot', assetCode: 'ROBOT-01', deviceType: 'ROBOT', unitScaleToMeters: 1 },
              poiEffect: { effectKind: 'model-scan', enabled: true, primaryColor: '#22dfff', secondaryColor: '#96f4ff', intensity: 1, speed: 1, density: 1 },
            },
          },
        },
      },
    };

    const outDir = path.join(rootDir, 'bundle-out');
    const res = await exportUe5SceneBundle({
      sceneContent: JSON.stringify(realSceneDoc),
      bundleName: '真实结构工厂',
      outputPath: outDir,
      format: 'directory',
      isAllowedSourceFile: (p) => path.resolve(p).startsWith(path.resolve(assetsDir)),
    });

    // 环境标量缩放 2.5 -> UE5 (2.5, 2.5, 2.5)
    assert.deepEqual(res.manifest.environment?.transform.scale, { x: 2.5, y: 2.5, z: 2.5 });
    // 实体天空盒被正确收集、去重与换算 90° 旋转
    assert.ok(res.manifest.lighting.skyboxPath?.startsWith('assets/skybox/'));
    assert.equal(res.manifest.lighting.skyboxRotationDeg, 90);
    // 相机与区域视角真实字段（savedProjection + camera.savedPose）
    assert.equal(res.manifest.cameras.initialPose.projection, 'orthographic');
    assert.equal(res.manifest.cameras.regionViews[0]?.pose.projection, 'orthographic');
    assert.deepEqual(res.manifest.cameras.regionViews[0]?.pose.targetCm, { x: 1000, y: 500, z: 200 });
    // GIS anchor 与远程 URL 矢量层
    assert.equal(res.manifest.gis.origin?.longitude, 121.4737);
    assert.equal(res.manifest.gis.origin?.latitude, 31.2304);
    assert.equal(res.manifest.gis.origin?.altitudeMeters, 18.5);
    assert.equal(res.manifest.gis.origin?.trueNorthOffsetDegrees, 12.25);
    assert.equal(res.manifest.gis.vectorLayers[0]?.url, 'https://gis.test/zone.geojson');
    assert.equal(res.manifest.gis.vectorLayers[0]?.filePath, null);
    // 光墙电子围栏顶点已导出并转换为 UE5 厘米坐标
    assert.equal(res.manifest.gis.geofences.length, 1);
    assert.equal(res.manifest.gis.geofences[0]?.verticesCm.length, 4);
    assert.deepEqual(res.manifest.gis.geofences[0]?.verticesCm[0], { x: 2000, y: 1000, z: 0 });
    // 局部灯光：rectArea 精确映射、spot 弧度转 60° + 方向向量、hemispheric 跳过
    assert.equal(res.manifest.lighting.localLights.length, 2);
    assert.equal(res.manifest.lighting.localLights[0]?.kind, 'rect-area');
    assert.equal(res.manifest.lighting.localLights[1]?.kind, 'spot');
    assert.equal(res.manifest.lighting.localLights[1]?.outerConeAngleDeg, 60);
    assert.deepEqual(res.manifest.lighting.localLights[1]?.directionUe5, { x: 0, y: 0, z: -1 });
    // 巡检路线：playbackMode:'loop' + waypoints[].pose + travelDurationSeconds
    assert.equal(res.manifest.cameras.patrolRoutes[0]?.loop, true);
    assert.equal(res.manifest.cameras.patrolRoutes[0]?.waypoints[0]?.durationSeconds, 5.5);
    assert.deepEqual(res.manifest.cameras.patrolRoutes[0]?.waypoints[0]?.pose.targetCm, { x: 400, y: 300, z: 100 });
    // 真实 modelAsset.assetCode + effectKind:'model-scan'
    const robot = res.manifest.entities.find((e) => e.entityId === 'ent-scan-model');
    assert.equal(robot?.assetCode, 'ROBOT-01');
    assert.equal(robot?.niagaraEffectTemplate, '/ZendingTwinBridge/Materials/MI_BuildingScanSweep');
  } finally {
    await rm(rootDir, { recursive: true, force: true });
  }
});
