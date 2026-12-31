import {
  getEditorAgentUtf8ByteLength,
  type EditorAgentFeatureCode,
  type EditorAgentToolDefinition,
  type OptimizationSafeActionDescriptor,
  type PublishReadinessCheckItem,
  type PublishReadinessReportCardPayload,
} from '../../../../electron/shared/editorAgent.ts';
import {
  cloneSceneGisConfig,
  GIS_GEOJSON_MAX_BYTES,
  isSafeGisUrl,
  normalizeSceneGisConfig,
} from '../../../../electron/shared/sceneGisContract.ts';
import { normalizeEntityLightingSettings } from '../../../../electron/shared/sceneLightingBakeContract.ts';
import { normalizeSceneLightingConfig } from '../../../../electron/shared/sceneLightingConfig.ts';
import type { DataPlatformChartAssetEntry } from '../../assets/dataPlatformChartLibrary';
import type { Command } from '../../commands/Command';
import {
  executeCommand,
  type CommandHistory,
  type CommandResult,
} from '../../commands/CommandHistory';
import { createSceneUndoRecorder } from '../../commands/scenePatch';
import type { Entity } from '../../model/Entity';
import { isEntityEffectivelyLocked } from '../../model/entityHierarchy';
import { getSceneSkyboxSettings, type SceneDocument } from '../../model/SceneDocument';
import {
  hasModelDataDrivenMotionKey,
  isGeoTelemetryCoordinateMode,
  isSpecializedTelemetryDeviceType,
  normalizeTelemetryDeviceType,
} from '../../model/telemetryBinding';
import {
  classifyManagedAssetPath,
  inspectManagedAssetReference,
  isExternalUnmanagedAssetPath,
  type ManagedAssetPathOptions,
} from '../managedAssetPath.ts';

export const PUBLISH_READINESS_TOOL_NAMES = {
  audit: 'audit_bake_and_publish_readiness',
  previewFixes: 'preview_bake_and_publish_fixes',
  applyFixes: 'apply_bake_and_publish_fixes',
} as const;

export type PublishReadinessFixKind =
  | 'fix_lighting_mobility'
  | 'fix_asset_codes'
  | 'strip_url_credentials'
  | 'fix_all_publish_blockers';

export interface PublishReadinessFixRequest {
  fixKind: PublishReadinessFixKind;
}

const POSITIVE_LONG_ID_REGEX = /^[1-9]\d{0,63}$/;

function isEntityMotionDriven(entity: Entity): boolean {
  if (entity.components.deviceSpawner || entity.components.paintingLineGenerator) return true;
  const ma = entity.components.modelAsset;
  if (ma) {
    if (hasModelDataDrivenMotionKey(ma.dataDrivenConfig)) return true;
    const dev =
      ma.dataDrivenConfig?.device.devType ?? normalizeTelemetryDeviceType(ma.deviceType);
    if (isSpecializedTelemetryDeviceType(dev)) return true;
  }
  const tb = entity.components.telemetryBinding;
  if (tb?.enabled && isSpecializedTelemetryDeviceType(tb.deviceType)) return true;
  if (tb?.enabled && isGeoTelemetryCoordinateMode(tb.coordinateMode)) return true;
  return false;
}

function hasEmbeddedUrlCredentials(rawUrl: string | undefined): boolean {
  if (!rawUrl || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    return Boolean(parsed.username || parsed.password);
  } catch {
    return /:\/\/[^/\s:@]+:[^/\s@]+@/.test(rawUrl);
  }
}

function stripUrlCredentialsSafe(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl.trim());
    parsed.username = '';
    parsed.password = '';
    return parsed
      .toString()
      .replace(/%7B(-?[zxy]|s)%7D/gi, '{$1}');
  } catch {
    return rawUrl.replace(/:\/\/[^/\s@]+@/, '://');
  }
}

function isExternalAbsoluteResourcePath(
  rawPath: string | undefined,
  options?: ManagedAssetPathOptions,
): boolean {
  return isExternalUnmanagedAssetPath(rawPath, options);
}

/**
 * L0 混合光照烘焙预检与数字孪生发布/导出上线守门员：
 * 集中扫描 Blender 烘焙动静错标、空缺/重复 assetCode、断链资产、中台雪花 ID 引用、URL 明文凭据与时光回溯兼容性。
 */
export function auditBakeAndPublishReadiness(options: {
  scene: SceneDocument;
  syncedCharts?: readonly DataPlatformChartAssetEntry[];
  projectRoot?: string | null;
  localGeoJsonFileStats?: Readonly<
    Record<string, { readonly exists: boolean; readonly sizeBytes?: number }>
  >;
}): {
  card: PublishReadinessReportCardPayload;
  dynamicMisclassifiedAsStaticIds: string[];
  staticStructureMisclassifiedAsDynamicIds: string[];
  emptyOrDuplicateAssetCodeIds: string[];
  credentialLeakTargets: string[];
} {
  const {
    scene,
    syncedCharts = [],
    projectRoot = null,
    localGeoJsonFileStats,
  } = options;
  const pathOptions: ManagedAssetPathOptions | undefined = projectRoot
    ? { projectRoot }
    : undefined;
  const lighting = normalizeSceneLightingConfig(scene.sceneSettings?.lighting);
  const checks: PublishReadinessCheckItem[] = [];

  const dynamicMisclassifiedAsStaticIds: string[] = [];
  const staticStructureMisclassifiedAsDynamicIds: string[] = [];
  const emptyAssetCodeIds: string[] = [];
  const codeOwners = new Map<string, string[]>();
  const brokenResourceEntityIdSet = new Set<string>();
  const recoverModelsRiskEntityIdSet = new Set<string>();
  const recoverModelsRiskPackages = new Map<string, string[]>();
  const recoverModelsExtraDetails: string[] = [];
  const invalidPlatformRefIds: string[] = [];
  const credentialLeakTargets: string[] = [];

  const syncedScreenIds = new Set(syncedCharts.map((c) => String(c.screenId).trim()));

  for (const id of scene.entityIds) {
    const ent = scene.entities[id];
    if (!ent || ent.isFolder) continue;

    // 1. 动静光照分类排雷
    const mobility = ent.components.lighting?.mobility;
    const motionDriven = isEntityMotionDriven(ent);
    if (motionDriven && mobility === 'static') {
      dynamicMisclassifiedAsStaticIds.push(id);
    } else if (
      !motionDriven &&
      mobility === 'dynamic' &&
      ent.components.meshRenderer &&
      /墙|地面|地坪|立柱|wall|floor|column/i.test(ent.name)
    ) {
      staticStructureMisclassifiedAsDynamicIds.push(id);
    }

    // 2. assetCode / locator.assetId 唯一性与非空核查
    if (ent.components.modelAsset) {
      const code = ent.components.modelAsset.assetCode.trim();
      if (!code || /\s/.test(code)) {
        emptyAssetCodeIds.push(id);
      } else {
        codeOwners.set(code, [...(codeOwners.get(code) ?? []), id]);
      }

      const mainRef = inspectManagedAssetReference(
        ent.components.modelAsset.sourcePath,
        ent.components.modelAsset.sourceUrl,
        pathOptions,
      );
      if (mainRef.status === 'broken_or_unsafe') {
        brokenResourceEntityIdSet.add(id);
      } else if (mainRef.status === 'external_unmanaged') {
        recoverModelsRiskEntityIdSet.add(id);
        const pkgKey =
          mainRef.externalTarget || ent.components.modelAsset.sourcePath.trim() || ent.components.modelAsset.sourceUrl.trim();
        recoverModelsRiskPackages.set(pkgKey, [
          ...(recoverModelsRiskPackages.get(pkgKey) ?? []),
          ent.name,
        ]);
      }

      if (ent.components.modelAsset.scriptAssets?.length) {
        for (const script of ent.components.modelAsset.scriptAssets) {
          const scriptRef = inspectManagedAssetReference(
            script.path,
            script.sourceUrl,
            pathOptions,
          );
          if (scriptRef.status === 'broken_or_unsafe') {
            brokenResourceEntityIdSet.add(id);
          } else if (scriptRef.status === 'external_unmanaged') {
            recoverModelsRiskEntityIdSet.add(id);
            recoverModelsExtraDetails.push(
              `实体「${ent.name}」的脚本 ${script.name || script.path} 指向项目外绝对路径`,
            );
          }
        }
      }

      if (ent.components.modelAsset.inspection) {
        const verId = ent.components.modelAsset.inspection.model.versionId;
        if (!POSITIVE_LONG_ID_REGEX.test(verId)) {
          invalidPlatformRefIds.push(id);
        }
      }
    }

    if (ent.components.locator) {
      const code = ent.components.locator.assetId.trim();
      if (!code || /\s/.test(code)) {
        emptyAssetCodeIds.push(id);
      } else {
        codeOwners.set(code, [...(codeOwners.get(code) ?? []), id]);
      }
    }

    // 3. 中台大屏雪花 ID 精度与离线索引核查
    if (ent.components.dataPlatformScreen) {
      const { projectId, screenId } = ent.components.dataPlatformScreen;
      if (!POSITIVE_LONG_ID_REGEX.test(projectId) || !POSITIVE_LONG_ID_REGEX.test(screenId)) {
        invalidPlatformRefIds.push(id);
      }
    }
    if (ent.components.clickEventBinding) {
      for (const slot of ent.components.clickEventBinding.deviceSlots) {
        const dt = slot.deviceType;
        if (!dt) continue;
        const slotRef = inspectManagedAssetReference(dt.sourcePath, dt.sourceUrl, pathOptions);
        if (slotRef.status === 'broken_or_unsafe') {
          brokenResourceEntityIdSet.add(id);
        } else if (slotRef.status === 'external_unmanaged') {
          recoverModelsRiskEntityIdSet.add(id);
          recoverModelsExtraDetails.push(
            `点击绑定「${ent.name}」槽位「${dt.displayName}」引用项目外路径 ${slotRef.externalTarget ?? dt.sourcePath}`,
          );
        }
      }
      for (const evt of ent.components.clickEventBinding.events) {
        if (evt.chart?.screenId && !POSITIVE_LONG_ID_REGEX.test(evt.chart.screenId)) {
          invalidPlatformRefIds.push(id);
        } else if (
          evt.chart?.screenId &&
          syncedScreenIds.size > 0 &&
          !syncedScreenIds.has(evt.chart.screenId)
        ) {
          invalidPlatformRefIds.push(id);
        }
      }
    }

    if (ent.components.modelGenerator) {
      const checkGenTarget = (
        label: string,
        target: NonNullable<typeof ent.components.modelGenerator>['defaultTarget'],
      ) => {
        if (!target || target.kind !== 'model') return;
        const targetRef = inspectManagedAssetReference(
          target.modelAsset.sourcePath,
          target.modelAsset.sourceUrl,
          pathOptions,
        );
        if (targetRef.status === 'broken_or_unsafe') {
          brokenResourceEntityIdSet.add(id);
        } else if (
          targetRef.status === 'external_unmanaged' ||
          isExternalAbsoluteResourcePath(target.modelAsset.sourcePath, pathOptions)
        ) {
          recoverModelsRiskEntityIdSet.add(id);
          recoverModelsExtraDetails.push(
            `模型生成器「${ent.name}」的${label}引用项目外路径 ${targetRef.externalTarget ?? target.modelAsset.sourcePath}`,
          );
        }
      };
      checkGenTarget('默认模型', ent.components.modelGenerator.defaultTarget);
      for (const rule of ent.components.modelGenerator.rules) {
        checkGenTarget(`规则(${rule.attributeName}=${rule.attributeValue})`, rule.target);
      }
    }

    // 4. 实体级外部 URL 凭据泄露检查
    if (hasEmbeddedUrlCredentials(ent.components.alarmManager?.contentUrl)) {
      credentialLeakTargets.push(`entity:${id}:alarmManager.contentUrl`);
    }
    if (hasEmbeddedUrlCredentials(ent.components.chartMarker?.videoUrl)) {
      credentialLeakTargets.push(`entity:${id}:chartMarker.videoUrl`);
    }
  }

  if (hasEmbeddedUrlCredentials(scene.fetchConfig?.url)) {
    credentialLeakTargets.push('scene:fetchConfig.url');
  }
  if (hasEmbeddedUrlCredentials(scene.mqttConfig?.address)) {
    credentialLeakTargets.push('scene:mqttConfig.address');
  }

  // 5. GIS 实景图层、室外 GPS 与电子围栏发布一致性检查
  const gis = normalizeSceneGisConfig(scene.sceneSettings?.gis);
  const activeGeoDrivenEntityIds: string[] = [];
  const activeGeofenceAlarmEntityIds: string[] = [];
  let visibleLightWallFenceCount = 0;

  for (const id of scene.entityIds) {
    const ent = scene.entities[id];
    if (!ent || ent.isFolder || !ent.visible) continue;
    const tb = ent.components.telemetryBinding;
    if (tb?.enabled && isGeoTelemetryCoordinateMode(tb.coordinateMode)) {
      activeGeoDrivenEntityIds.push(id);
      if (tb.geoGeofenceAlarmEnabled) activeGeofenceAlarmEntityIds.push(id);
    }
    const sp = ent.components.deviceSpawner;
    if (sp && isGeoTelemetryCoordinateMode(sp.coordinateMode)) {
      activeGeoDrivenEntityIds.push(id);
      if (sp.geoGeofenceAlarmEnabled) activeGeofenceAlarmEntityIds.push(id);
    }
    if (
      ent.components.poiEffect?.enabled !== false &&
      ent.components.poiEffect?.effectKind === 'light-wall-fence'
    ) {
      visibleLightWallFenceCount += 1;
    }
  }

  const gisBlockers: string[] = [];
  const gisWarnings: string[] = [];
  const gisRelatedEntityIds = new Set<string>();
  let brokenGisGeoJsonCount = 0;

  if (gis) {
    if (hasEmbeddedUrlCredentials(gis.basemap.urlTemplate)) {
      credentialLeakTargets.push('scene:gis.basemap.urlTemplate');
      gisBlockers.push('GIS 底图 urlTemplate 内嵌 user:password@ 明文凭据');
    }
    if (hasEmbeddedUrlCredentials(gis.basemap.publishedUrlTemplate)) {
      credentialLeakTargets.push('scene:gis.basemap.publishedUrlTemplate');
      gisBlockers.push('GIS 底图 publishedUrlTemplate 内嵌 user:password@ 明文凭据');
    }
    for (const ts of gis.tilesetLayers) {
      if (hasEmbeddedUrlCredentials(ts.url)) {
        credentialLeakTargets.push(`scene:gis.tilesetLayers:${ts.id}:url`);
        gisBlockers.push(`3D Tiles 图层「${ts.name}」url 内嵌明文凭据`);
      }
      if (hasEmbeddedUrlCredentials(ts.publishedUrl)) {
        credentialLeakTargets.push(`scene:gis.tilesetLayers:${ts.id}:publishedUrl`);
        gisBlockers.push(`3D Tiles 图层「${ts.name}」publishedUrl 内嵌明文凭据`);
      }
    }
    for (const vec of gis.vectorLayers) {
      if (hasEmbeddedUrlCredentials(vec.sourceUrl)) {
        credentialLeakTargets.push(`scene:gis.vectorLayers:${vec.id}:sourceUrl`);
        gisBlockers.push(`GeoJSON 图层「${vec.name}」sourceUrl 内嵌明文凭据`);
      }
    }
  }

  if (activeGeoDrivenEntityIds.length > 0 && !gis?.enabled) {
    activeGeoDrivenEntityIds.forEach((id) => gisRelatedEntityIds.add(id));
    gisBlockers.push(
      `场景包含 ${activeGeoDrivenEntityIds.length} 个已启用室外 GPS/北斗遥测（geo-wgs84/geo-gcj02）的实体或产生器，但尚未启用场景级 GIS 地理锚点（sceneSettings.gis.enabled=false），运行态无法将经纬度投影至局部空间`,
    );
  }

  if (gis?.enabled) {
    if (
      gis.basemap.visible &&
      gis.basemap.providerKind === 'offline-local-xyz' &&
      !gis.basemap.publishedUrlTemplate?.trim()
    ) {
      gisWarnings.push(
        '底图使用桌面本地离线瓦片目录（offline-local-xyz）但未填写发布托管地址 publishedUrlTemplate，DIST 发布时将自动剥离本机路径并隐藏底图',
      );
    }

    const tiandituTpl = `${gis.basemap.urlTemplate ?? ''} ${gis.basemap.publishedUrlTemplate ?? ''}`;
    if (gis.basemap.visible && /YOUR_TIANDITU_TOKEN/i.test(tiandituTpl)) {
      gisWarnings.push(
        '天地图底图模板仍保留 YOUR_TIANDITU_TOKEN 占位符，请替换为真实天地图业务 tk 否则瓦片请求将返回鉴权失败',
      );
    }

    for (const ts of gis.tilesetLayers) {
      if (!ts.visible) continue;
      if (ts.sourceKind === 'local-file' && !ts.publishedUrl?.trim()) {
        gisWarnings.push(
          `本地 3D Tiles 倾斜摄影「${ts.name}」未填写发布托管地址 publishedUrl，DIST 发布时将自动剥离本机盘符路径并隐藏该图层`,
        );
      }
    }

    for (const vec of gis.vectorLayers) {
      if (vec.sourceKind === 'local-file') {
        const rawUrl = vec.sourceUrl?.trim() ?? '';
        const pathClass = classifyManagedAssetPath(rawUrl, pathOptions);
        const fileStat = rawUrl ? localGeoJsonFileStats?.[rawUrl] : undefined;
        if (
          !rawUrl ||
          !isSafeGisUrl(rawUrl, { allowEditorAsset: true }) ||
          pathClass === 'empty' ||
          pathClass === 'unsafe' ||
          pathClass === 'external_unmanaged' ||
          fileStat?.exists === false
        ) {
          brokenGisGeoJsonCount += 1;
          gisBlockers.push(
            `本地 GeoJSON 图层「${vec.name}」路径缺失、失效或指向非受控项目外目录，SOURCE/DIST 打包将失败`,
          );
        } else if (
          typeof fileStat?.sizeBytes === 'number' &&
          fileStat.sizeBytes > GIS_GEOJSON_MAX_BYTES
        ) {
          brokenGisGeoJsonCount += 1;
          gisBlockers.push(
            `本地 GeoJSON 图层「${vec.name}」文件体积（${(fileStat.sizeBytes / (1024 * 1024)).toFixed(1)} MiB）超过 16 MiB 发布打包上限`,
          );
        }
      } else if (vec.sourceKind === 'inline' && vec.inlineGeoJson) {
        const byteLen = getEditorAgentUtf8ByteLength(vec.inlineGeoJson);
        if (byteLen > GIS_GEOJSON_MAX_BYTES) {
          brokenGisGeoJsonCount += 1;
          gisBlockers.push(`内联 GeoJSON 图层「${vec.name}」体积超过 16 MiB 上限`);
        }
      }
    }
  }

  const visibleVectorFenceLayerCount = gis?.enabled
    ? gis.vectorLayers.filter((v) => v.visible).length
    : 0;
  if (
    activeGeofenceAlarmEntityIds.length > 0 &&
    visibleLightWallFenceCount === 0 &&
    visibleVectorFenceLayerCount === 0
  ) {
    activeGeofenceAlarmEntityIds.forEach((id) => gisRelatedEntityIds.add(id));
    gisWarnings.push(
      `有 ${activeGeofenceAlarmEntityIds.length} 个室外 GPS 实体开启了电子围栏告警（geoGeofenceAlarmEnabled），但场景内既无可见的 LightWallFence 光墙围栏实体也无可见的 GeoJSON 矢量围栏图层`,
    );
  }

  const duplicateIds: string[] = [];
  const duplicateCodeNames: string[] = [];
  for (const [code, owners] of codeOwners.entries()) {
    if (owners.length > 1) {
      duplicateCodeNames.push(code);
      duplicateIds.push(...owners.slice(1));
    }
  }
  const emptyOrDuplicateAssetCodeIds = [...new Set([...emptyAssetCodeIds, ...duplicateIds])];
  const misclassifiedCount =
    dynamicMisclassifiedAsStaticIds.length + staticStructureMisclassifiedAsDynamicIds.length;

  // 组装 6 大域结构化检查项
  const skybox = getSceneSkyboxSettings(scene);
  const bakeDayNightConflict =
    lighting.bake.enabled &&
    lighting.allowDayNightCycle &&
    Object.values(scene.entities).some(
      (e) => e.visible && e.components.poiEffect?.enabled && e.components.poiEffect.effectKind === 'day-night',
    );
  const bakeSkyboxMissingSource =
    lighting.bake.enabled &&
    skybox?.sourceAvailable === false &&
    lighting.environment?.source !== 'sandbox';

  if (dynamicMisclassifiedAsStaticIds.length > 0 || bakeSkyboxMissingSource) {
    checks.push({
      id: 'chk_hybrid_bake_blocker',
      domain: 'hybrid_bake',
      status: 'blocker',
      title: 'Blender 混合烘焙动静错标或缺失 HDR 源图',
      detail: [
        dynamicMisclassifiedAsStaticIds.length > 0
          ? `${dynamicMisclassifiedAsStaticIds.length} 台运动遥测设备被误标为 static（离线烘焙后将在地面留下永久残影）`
          : '',
        bakeSkyboxMissingSource
          ? '当前为 DIST 运行态天空盒（sourceAvailable=false，无原始 HDR/EXR），触发 Cycles 烘焙将失败'
          : '',
      ]
        .filter(Boolean)
        .join('；'),
      entityIds: dynamicMisclassifiedAsStaticIds,
    });
  } else if (staticStructureMisclassifiedAsDynamicIds.length > 0 || bakeDayNightConflict) {
    checks.push({
      id: 'chk_hybrid_bake_warn',
      domain: 'hybrid_bake',
      status: 'warn',
      title: '混合光照烘焙分类与昼夜稳定性提醒',
      detail: [
        staticStructureMisclassifiedAsDynamicIds.length > 0
          ? `${staticStructureMisclassifiedAsDynamicIds.length} 个静态墙体/地坪被标为 dynamic，将漏失静态 GI 间接光接收`
          : '',
        bakeDayNightConflict
          ? '开启了离线烘焙且同时允许昼夜循环特效，烘焙前建议关闭 allowDayNightCycle'
          : '',
      ]
        .filter(Boolean)
        .join('；'),
      entityIds: staticStructureMisclassifiedAsDynamicIds,
    });
  } else {
    checks.push({
      id: 'chk_hybrid_bake_ok',
      domain: 'hybrid_bake',
      status: 'pass',
      title: '混合光照动静分类与烘焙输入正常',
      detail: '所有动态遥测设备与静态围护结构的光照分类边界清晰，无烘焙黑影错标。',
    });
  }

  if (emptyOrDuplicateAssetCodeIds.length > 0) {
    checks.push({
      id: 'chk_asset_codes',
      domain: 'asset_code',
      status: 'blocker',
      title: '存在空缺或重复冲突的资产编码 (assetCode)',
      detail: `发现空缺/含空白编码 ${emptyAssetCodeIds.length} 个，重复编码 ${duplicateCodeNames.length} 组（${duplicateCodeNames.slice(0, 4).join('、')}），发布后将引发 MQTT 驱动串台。`,
      entityIds: emptyOrDuplicateAssetCodeIds,
    });
  } else {
    checks.push({
      id: 'chk_asset_codes_ok',
      domain: 'asset_code',
      status: 'pass',
      title: '全场资产编码非空且 100% 唯一',
      detail: `已核验 ${codeOwners.size} 个模型与库位资产编码，无重号与空白异常。`,
    });
  }

  const brokenResourceEntityIds = [...brokenResourceEntityIdSet];
  const recoverModelsRiskEntityIds = [...recoverModelsRiskEntityIdSet];

  if (brokenResourceEntityIds.length > 0) {
    checks.push({
      id: 'chk_resource_links',
      domain: 'resource_link',
      status: 'blocker',
      title: '检测到本地模型资源断链、畸形资产 URL 或越界路径',
      detail: `共 ${brokenResourceEntityIds.length} 个实体的主模型/脚本/绑定资源 sourceUrl/sourcePath 为空、格式非法或包含 ".." / 控制字符越界路径，打包导出与 digital-twin-publish:recoverModels 将失败。`,
      entityIds: brokenResourceEntityIds,
    });
  }
  if (recoverModelsRiskEntityIds.length > 0) {
    const pkgSummary = [...recoverModelsRiskPackages.entries()]
      .slice(0, 3)
      .map(([pkg, owners]) => `${pkg}（共享实体 ${owners.length} 个：${owners.slice(0, 3).join('、')}）`)
      .join('；');
    const extraSummary = recoverModelsExtraDetails.slice(0, 2).join('；');
    checks.push({
      id: 'chk_recover_models_risk',
      domain: 'resource_link',
      status: 'warn',
      title: '检测到项目外本地模型路径（可能触发 digital-twin-publish:recoverModels 报错）',
      detail: `${[pkgSummary, extraSummary].filter(Boolean).join('；')}。建议按 5 步复核：先另存工作副本，将完整定制模型包（主 GLB/meta.json/脚本）整理到独立无重名目录后通过「模型库 → 导入模型文件夹」纳入 Assets/Models，再同步重连所有共享实体及点击绑定/生成器的 sourcePath、sourceUrl、assetRevision 与 scriptAssets 后重开验收。`,
      entityIds: recoverModelsRiskEntityIds,
    });
  }
  if (brokenResourceEntityIds.length === 0 && recoverModelsRiskEntityIds.length === 0) {
    checks.push({
      id: 'chk_resource_links_ok',
      domain: 'resource_link',
      status: 'pass',
      title: '场景模型与环境资源路径完整',
      detail: '全部实体、脚本、点击绑定与生成器资源引用均符合项目受控本地资产协议。',
    });
  }

  if (invalidPlatformRefIds.length > 0) {
    checks.push({
      id: 'chk_dp_refs',
      domain: 'data_platform_ref',
      status: 'warn',
      title: '部分数据中台大屏或爆炸图版本引用待核对',
      detail: `有 ${invalidPlatformRefIds.length} 处大屏/爆炸图引用的雪花 ID 格式异常或不在当前已同步大屏列表中。`,
      entityIds: invalidPlatformRefIds,
    });
  } else {
    checks.push({
      id: 'chk_dp_refs_ok',
      domain: 'data_platform_ref',
      status: 'pass',
      title: '数据中台大屏与爆炸图雪花 Long ID 校验通过',
      detail: '所有中台关联资源 ID 均保持完整十进制字符串精度。',
    });
  }

  if (credentialLeakTargets.length > 0) {
    checks.push({
      id: 'chk_url_creds',
      domain: 'security_url',
      status: 'blocker',
      title: '外部接口/视频 URL 内嵌明文账号密码风险',
      detail: `在 ${credentialLeakTargets.length} 处 URL（${credentialLeakTargets.slice(0, 3).join('、')}）中检测到 user:password@ 明文凭据，发布到 Web Viewer 将导致凭据泄露。`,
    });
  } else {
    checks.push({
      id: 'chk_url_creds_ok',
      domain: 'security_url',
      status: 'pass',
      title: '发布配置 URL 零内嵌明文凭据',
      detail: 'Fetch / MQTT / 告警与流媒体地址均未内嵌敏感 URL 账号密码。',
    });
  }

  const hr = scene.sceneSettings?.historyReplay;
  if (hr && (hr as Record<string, unknown>).enabled === true && codeOwners.size === 0) {
    checks.push({
      id: 'chk_history_replay_warn',
      domain: 'history_replay',
      status: 'warn',
      title: '已开启时光回溯声明但场景暂无具名遥测资产',
      detail: '时光回溯 v2 依赖稳定的设备 assetCode 索引关键帧，请先摆放并编号业务设备。',
    });
  } else {
    checks.push({
      id: 'chk_history_replay_ok',
      domain: 'history_replay',
      status: 'pass',
      title: '时光回溯 v2 (historyReplay) 兼容就绪',
      detail: '无凭据回溯声明与设备编号契约兼容。',
    });
  }

  if (gisBlockers.length > 0) {
    checks.push({
      id: 'chk_gis_publish_blocker',
      domain: 'gis_publish',
      status: 'blocker',
      title: 'GIS 实景图层、本地 GeoJSON 或室外 GPS 锚点存在上线阻断项',
      detail: `${gisBlockers.join('；')}。`,
      ...(gisRelatedEntityIds.size > 0 ? { entityIds: [...gisRelatedEntityIds] } : {}),
    });
  } else if (gisWarnings.length > 0) {
    checks.push({
      id: 'chk_gis_publish_warn',
      domain: 'gis_publish',
      status: 'warn',
      title: 'GIS 离线图层发布托管 URL 或电子围栏覆盖待完善',
      detail: `${gisWarnings.join('；')}。`,
      ...(gisRelatedEntityIds.size > 0 ? { entityIds: [...gisRelatedEntityIds] } : {}),
    });
  } else {
    checks.push({
      id: 'chk_gis_publish_ok',
      domain: 'gis_publish',
      status: 'pass',
      title: gis?.enabled
        ? 'GIS 实景图层、离线发布 URL 与室外 GPS 电子围栏契约就绪'
        : 'GIS 与室外 GPS 发布契约兼容正常（无未配准 GPS 或死链风险）',
      detail: gis?.enabled
        ? '场景地理锚点、图层 URL 安全白名单及室外 GPS 围栏关联均已通过上线校验。'
        : '当前场景保持标准米制室内/园区兼容状态，零 GIS 字段冗余漂移。',
    });
  }

  const writeFeatures: EditorAgentFeatureCode[] = ['agent.publish.audit', 'agent.tools.write'];
  const inEditorActions: OptimizationSafeActionDescriptor[] = [];

  if (misclassifiedCount > 0) {
    inEditorActions.push({
      actionId: 'pub_fix_mobility',
      title: '一键修正动静态光照分类 (lighting.mobility)',
      summary: `将 ${dynamicMisclassifiedAsStaticIds.length} 台运动设备恢复为 dynamic，将 ${staticStructureMisclassifiedAsDynamicIds.length} 个静态墙地恢复为 static（支持 Ctrl+Z 撤销）。`,
      toolName: PUBLISH_READINESS_TOOL_NAMES.applyFixes,
      requiredFeatures: writeFeatures,
      args: { fixKind: 'fix_lighting_mobility' },
      targetCount: misclassifiedCount,
    });
  }

  if (emptyOrDuplicateAssetCodeIds.length > 0) {
    inEditorActions.push({
      actionId: 'pub_fix_asset_codes',
      title: '一键补齐并去重冲突资产编码',
      summary: `为 ${emptyOrDuplicateAssetCodeIds.length} 个空缺或重号实体自动分配全场唯一资产编号（支持 Ctrl+Z 撤销）。`,
      toolName: PUBLISH_READINESS_TOOL_NAMES.applyFixes,
      requiredFeatures: writeFeatures,
      args: { fixKind: 'fix_asset_codes' },
      targetCount: emptyOrDuplicateAssetCodeIds.length,
    });
  }

  if (credentialLeakTargets.length > 0) {
    inEditorActions.push({
      actionId: 'pub_strip_url_creds',
      title: '一键剥离 URL 内嵌明文账号密码',
      summary: `安全清除 ${credentialLeakTargets.length} 处 URL 中的 user:password@ 明文段（支持 Ctrl+Z 撤销）。`,
      toolName: PUBLISH_READINESS_TOOL_NAMES.applyFixes,
      requiredFeatures: writeFeatures,
      args: { fixKind: 'strip_url_credentials' },
      targetCount: credentialLeakTargets.length,
    });
  }

  const blockerCount = checks.filter((c) => c.status === 'blocker').length;
  const warningCount = checks.filter((c) => c.status === 'warn').length;
  const passedCount = checks.filter((c) => c.status === 'pass').length;
  const readyToPublish = blockerCount === 0;

  const card: PublishReadinessReportCardPayload = {
    cardType: 'publish_readiness_report',
    reportId: `pub_audit_${Date.now().toString(36)}`,
    title: '混合光照烘焙预检与发布/导出上线守门报告',
    summary: readyToPublish
      ? `上线守门检查通过（${passedCount} 项绿灯，${warningCount} 项提示，0 阻断项），可安全打开「数字孪生发布」或「部署工程导出」向导。`
      : `检出 ${blockerCount} 项上线阻断风险与 ${warningCount} 项警告，建议先执行下方一键合规修复后再发布或导出离线包。`,
    readyToPublish,
    metrics: {
      blockerCount,
      warningCount,
      passedCount,
      misclassifiedMobilityCount: misclassifiedCount,
      duplicateOrEmptyAssetCodes: emptyOrDuplicateAssetCodeIds.length,
      brokenResourceLinks: brokenResourceEntityIds.length + brokenGisGeoJsonCount,
    },
    checks,
    inEditorActions,
  };

  return {
    card,
    dynamicMisclassifiedAsStaticIds,
    staticStructureMisclassifiedAsDynamicIds,
    emptyOrDuplicateAssetCodeIds,
    credentialLeakTargets,
  };
}

/** L1 预览烘焙与发布前合规修复动作。 */
export function previewBakeAndPublishFixes(
  scene: SceneDocument,
  request: PublishReadinessFixRequest,
): {
  valid: boolean;
  title: string;
  summary: string;
  targetCount: number;
  frozenRequest: PublishReadinessFixRequest;
} {
  const audited = auditBakeAndPublishReadiness({ scene });
  const fixMobility =
    request.fixKind === 'fix_lighting_mobility' ||
    request.fixKind === 'fix_all_publish_blockers';
  const fixCodes =
    request.fixKind === 'fix_asset_codes' ||
    request.fixKind === 'fix_all_publish_blockers';
  const fixCreds =
    request.fixKind === 'strip_url_credentials' ||
    request.fixKind === 'fix_all_publish_blockers';

  const count =
    (fixMobility
      ? audited.dynamicMisclassifiedAsStaticIds.length +
        audited.staticStructureMisclassifiedAsDynamicIds.length
      : 0) +
    (fixCodes ? audited.emptyOrDuplicateAssetCodeIds.length : 0) +
    (fixCreds ? audited.credentialLeakTargets.length : 0);

  if (count === 0) {
    return {
      valid: false,
      title: '当前无待修复的烘焙或发布阻断项',
      summary: '所选范围内所有检查项均已合规，无需修改场景。',
      targetCount: 0,
      frozenRequest: request,
    };
  }

  return {
    valid: true,
    title: '烘焙与发布上线合规修复预览',
    summary: `将单步修复 ${count} 项烘焙分类、资产编码或 URL 凭据风险（绝不自动启动 Blender 或代执行生产覆盖发布，支持 Ctrl+Z 撤销）。`,
    targetCount: count,
    frozenRequest: request,
  };
}

/** L2 经 CommandHistory 单步可撤销应用烘焙动静分类、资产编码与 URL 脱敏修复。 */
export function applyBakeAndPublishFixes(
  scene: SceneDocument,
  history: CommandHistory,
  request: PublishReadinessFixRequest,
): CommandResult & {
  ok: boolean;
  title: string;
  summary: string;
  affectedEntityIds: string[];
} {
  const audited = auditBakeAndPublishReadiness({ scene });
  const fixMobility =
    request.fixKind === 'fix_lighting_mobility' ||
    request.fixKind === 'fix_all_publish_blockers';
  const fixCodes =
    request.fixKind === 'fix_asset_codes' ||
    request.fixKind === 'fix_all_publish_blockers';
  const fixCreds =
    request.fixKind === 'strip_url_credentials' ||
    request.fixKind === 'fix_all_publish_blockers';

  const recorder = createSceneUndoRecorder();
  const affected: string[] = [];
  let changedCount = 0;

  const command: Command = {
    label: `智能体发布前合规修复（${request.fixKind}）`,
    execute: (current: SceneDocument): SceneDocument => {
      const nextEntities: Record<string, Entity> = { ...current.entities };
      let nextFetch = current.fetchConfig;
      let nextMqtt = current.mqttConfig;

      if (fixMobility) {
        for (const id of audited.dynamicMisclassifiedAsStaticIds) {
          const ent = nextEntities[id];
          if (!ent || isEntityEffectivelyLocked(nextEntities, ent)) continue;
          nextEntities[id] = {
            ...ent,
            components: {
              ...ent.components,
              lighting: {
                ...normalizeEntityLightingSettings(ent.components.lighting),
                mobility: 'dynamic',
              },
            },
          };
          affected.push(id);
          changedCount += 1;
        }
        for (const id of audited.staticStructureMisclassifiedAsDynamicIds) {
          const ent = nextEntities[id];
          if (!ent || isEntityEffectivelyLocked(nextEntities, ent)) continue;
          nextEntities[id] = {
            ...ent,
            components: {
              ...ent.components,
              lighting: {
                ...normalizeEntityLightingSettings(ent.components.lighting),
                mobility: 'static',
              },
            },
          };
          affected.push(id);
          changedCount += 1;
        }
      }

      if (fixCodes) {
        const occupied = new Set<string>();
        for (const ent of Object.values(nextEntities)) {
          const c =
            ent.components.modelAsset?.assetCode?.trim() ||
            ent.components.locator?.assetId?.trim();
          if (c && !/\s/.test(c)) occupied.add(c);
        }
        const alloc = (base: string): string => {
          const clean = base.replace(/\s+/g, '_').toUpperCase() || 'ASSET';
          let idx = 1;
          while (occupied.has(`${clean}_${String(idx).padStart(3, '0')}`)) idx += 1;
          const res = `${clean}_${String(idx).padStart(3, '0')}`;
          occupied.add(res);
          return res;
        };

        for (const id of audited.emptyOrDuplicateAssetCodeIds) {
          const ent = nextEntities[id];
          if (!ent || isEntityEffectivelyLocked(nextEntities, ent)) continue;
          if (ent.components.modelAsset) {
            const nextCode = alloc(ent.components.modelAsset.assetCode || 'DEV');
            nextEntities[id] = {
              ...ent,
              components: {
                ...ent.components,
                modelAsset: { ...ent.components.modelAsset, assetCode: nextCode },
              },
            };
            affected.push(id);
            changedCount += 1;
          } else if (ent.components.locator) {
            const nextCode = alloc(ent.components.locator.assetId || 'LOC');
            nextEntities[id] = {
              ...ent,
              components: {
                ...ent.components,
                locator: { ...ent.components.locator, assetId: nextCode },
              },
            };
            affected.push(id);
            changedCount += 1;
          }
        }
      }

      let nextSceneSettings = current.sceneSettings;
      if (fixCreds) {
        if (hasEmbeddedUrlCredentials(nextFetch?.url)) {
          nextFetch = { ...nextFetch, url: stripUrlCredentialsSafe(nextFetch.url) };
          changedCount += 1;
        }
        if (hasEmbeddedUrlCredentials(nextMqtt?.address)) {
          nextMqtt = { ...nextMqtt, address: stripUrlCredentialsSafe(nextMqtt.address) };
          changedCount += 1;
        }
        if (current.sceneSettings?.gis) {
          const clonedGis = cloneSceneGisConfig(current.sceneSettings.gis);
          if (clonedGis) {
            let gisCredStripped = false;
            if (hasEmbeddedUrlCredentials(clonedGis.basemap.urlTemplate)) {
              clonedGis.basemap.urlTemplate = stripUrlCredentialsSafe(
                clonedGis.basemap.urlTemplate,
              );
              changedCount += 1;
              gisCredStripped = true;
            }
            if (hasEmbeddedUrlCredentials(clonedGis.basemap.publishedUrlTemplate)) {
              clonedGis.basemap.publishedUrlTemplate = stripUrlCredentialsSafe(
                clonedGis.basemap.publishedUrlTemplate!,
              );
              changedCount += 1;
              gisCredStripped = true;
            }
            clonedGis.tilesetLayers = clonedGis.tilesetLayers.map((ts) => {
              let updated = ts;
              if (hasEmbeddedUrlCredentials(updated.url)) {
                updated = { ...updated, url: stripUrlCredentialsSafe(updated.url) };
                changedCount += 1;
                gisCredStripped = true;
              }
              if (hasEmbeddedUrlCredentials(updated.publishedUrl)) {
                updated = {
                  ...updated,
                  publishedUrl: stripUrlCredentialsSafe(updated.publishedUrl!),
                };
                changedCount += 1;
                gisCredStripped = true;
              }
              return updated;
            });
            clonedGis.vectorLayers = clonedGis.vectorLayers.map((vec) => {
              if (hasEmbeddedUrlCredentials(vec.sourceUrl)) {
                changedCount += 1;
                gisCredStripped = true;
                return { ...vec, sourceUrl: stripUrlCredentialsSafe(vec.sourceUrl!) };
              }
              return vec;
            });
            if (gisCredStripped) {
              nextSceneSettings = {
                ...current.sceneSettings,
                gis: clonedGis,
              };
            }
          }
        }
        for (const ent of Object.values(nextEntities)) {
          if (hasEmbeddedUrlCredentials(ent.components.alarmManager?.contentUrl)) {
            nextEntities[ent.id] = {
              ...ent,
              components: {
                ...ent.components,
                alarmManager: {
                  ...ent.components.alarmManager!,
                  contentUrl: stripUrlCredentialsSafe(ent.components.alarmManager!.contentUrl),
                },
              },
            };
            affected.push(ent.id);
            changedCount += 1;
          }
          if (hasEmbeddedUrlCredentials(ent.components.chartMarker?.videoUrl)) {
            nextEntities[ent.id] = {
              ...ent,
              components: {
                ...ent.components,
                chartMarker: {
                  ...ent.components.chartMarker!,
                  videoUrl: stripUrlCredentialsSafe(ent.components.chartMarker!.videoUrl!),
                },
              },
            };
            affected.push(ent.id);
            changedCount += 1;
          }
        }
      }

      const nextScene: SceneDocument = {
        ...current,
        entities: nextEntities,
        fetchConfig: nextFetch,
        mqttConfig: nextMqtt,
        ...(nextSceneSettings !== current.sceneSettings
          ? { sceneSettings: nextSceneSettings }
          : {}),
      };
      recorder.capture(current, nextScene);
      return nextScene;
    },
    undo: (current: SceneDocument): SceneDocument => recorder.undo(current),
  };

  const prevHistory = history;
  const res = executeCommand(scene, history, command);
  if (changedCount === 0) {
    return {
      scene,
      history: prevHistory,
      ok: false,
      title: '无待执行的修复项',
      summary: '未检测到可修改的未锁定问题项。',
      affectedEntityIds: [],
    };
  }

  return {
    ...res,
    ok: true,
    title: '已完成烘焙预检与发布上线合规修复',
    summary: `已原子修复 ${changedCount} 项光照分类、唯一资产编码或 URL 脱敏配置（按 Ctrl+Z 可一步撤销）。`,
    affectedEntityIds: [...new Set(affected)],
  };
}

export const PUBLISH_READINESS_TOOL_DEFINITIONS: readonly EditorAgentToolDefinition[] = [
  {
    name: PUBLISH_READINESS_TOOL_NAMES.audit,
    title: '混合光照烘焙预检与发布/导出上线守门员检查',
    description:
      '一站式扫描 Blender 混合烘焙动静错标（动态设备误标 static）、昼夜循环与天空盒源图冲突、空缺/重复 assetCode、断链资源、中台雪花 ID 引用、URL 内嵌明文凭据与时光回溯 v2 兼容性，输出 publish_readiness_report 卡片。',
    riskTier: 'L0',
    requiredFeatures: ['agent.publish.audit'],
    executesIn: 'renderer',
    domain: 'publish',
    parametersSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: PUBLISH_READINESS_TOOL_NAMES.previewFixes,
    title: '预览烘焙分类、资产编码去重与 URL 凭据脱敏修复方案',
    description: '预览发布上线前安全合规修复方案并生成一次性 L2 确认单。',
    riskTier: 'L1',
    requiredFeatures: ['agent.publish.audit'],
    executesIn: 'renderer',
    domain: 'publish',
    parametersSchema: {
      type: 'object',
      properties: {
        fixKind: {
          type: 'string',
          enum: [
            'fix_lighting_mobility',
            'fix_asset_codes',
            'strip_url_credentials',
            'fix_all_publish_blockers',
          ],
        },
      },
      required: ['fixKind'],
    },
  },
  {
    name: PUBLISH_READINESS_TOOL_NAMES.applyFixes,
    title: '执行烘焙与发布上线前合规修复（需人工二次确认）',
    description: '消费 confirmToken 后经 CommandHistory 单步可撤销修复光照动静分类、重复编码与 URL 脱敏。',
    riskTier: 'L2',
    requiredFeatures: ['agent.tools.write', 'agent.publish.audit'],
    executesIn: 'renderer',
    domain: 'publish',
    parametersSchema: {
      type: 'object',
      properties: {
        fixKind: {
          type: 'string',
          enum: [
            'fix_lighting_mobility',
            'fix_asset_codes',
            'strip_url_credentials',
            'fix_all_publish_blockers',
          ],
        },
      },
      required: ['fixKind'],
    },
  },
];
