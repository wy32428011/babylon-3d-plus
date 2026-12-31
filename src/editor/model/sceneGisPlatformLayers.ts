/**
 * 数据中台 GIS 公共图层列表适配与快捷填入纯函数模块。
 *
 * 对应中台接口：`POST /api/v1/gis/public/layers/options`
 * 返回项 `GisPublicLayerOptionDTO`:
 * `{ id, projectId, name, layerType, crs, minZoom, maxZoom, tileFormat, tmsFlipY, publicUrl }`
 */

import {
  DEFAULT_GIS_VECTOR_LAYER_STYLE,
  GIS_MAX_TILESET_LAYERS,
  GIS_MAX_VECTOR_LAYERS,
  type GisTileExtension,
  type GisTilesetLayerConfig,
  type GisVectorLayerConfig,
  type SceneGisConfig,
} from '../../../electron/shared/sceneGisContract.ts';
import {
  normalizeGisPublicLayerOptions,
  parseGisPublicLayerOptionsResponse,
  type GisPublicLayerOptionDTO,
} from '../../../electron/shared/gisPlatformLayerContract.ts';

export {
  normalizeGisPublicLayerOptions,
  parseGisPublicLayerOptionsResponse,
  type GisPublicLayerOptionDTO,
};

export type GisPublicLayerKind = 'basemap' | 'tileset' | 'geojson';

function normalizeTileExtension(tileFormat: string | null, publicUrl: string): GisTileExtension {
  const raw = (tileFormat ?? '').trim().toLowerCase().replace(/^\./, '');
  if (raw === 'jpg' || raw === 'jpeg') return 'jpg';
  if (raw === 'webp') return 'webp';
  if (raw === 'png') return 'png';
  const urlLower = publicUrl.toLowerCase();
  if (urlLower.endsWith('.jpg') || urlLower.endsWith('.jpeg')) return 'jpg';
  if (urlLower.endsWith('.webp')) return 'webp';
  return 'png';
}

/** 识别中台图层类型归属（底图 XYZ / 3D Tiles 倾斜摄影 / GeoJSON 矢量）。 */
export function classifyPlatformGisLayerType(layerType: string): GisPublicLayerKind {
  const upper = layerType.trim().toUpperCase();
  if (upper.includes('TILESET') || upper.includes('3D_TILE') || upper.includes('3DTILE') || upper.includes('OBLIQUE')) {
    return 'tileset';
  }
  if (upper.includes('GEOJSON') || upper.includes('VECTOR')) {
    return 'geojson';
  }
  return 'basemap';
}

/** 若底图标记 `tmsFlipY === true` 且模板只含 `{y}`，转换为 `{-y}` 以复用统一 XYZ/TMS 解析器。 */
export function resolvePlatformBasemapTemplateUrl(publicUrl: string, tmsFlipY: boolean): string {
  if (!tmsFlipY) return publicUrl;
  if (/\{-y\}/i.test(publicUrl)) return publicUrl;
  return publicUrl.replace(/\{y\}/gi, '{-y}');
}

/** 将一条中台公共 GIS 图层一键填入场景 GIS 配置（返回不可变新配置与中文摘要）。 */
export function applyPlatformLayerOptionToSceneGis(
  gis: SceneGisConfig,
  option: GisPublicLayerOptionDTO,
): { next: SceneGisConfig; kind: GisPublicLayerKind; summary: string } {
  const kind = classifyPlatformGisLayerType(option.layerType);

  if (kind === 'basemap') {
    const urlTemplate = resolvePlatformBasemapTemplateUrl(option.publicUrl, option.tmsFlipY);
    const minZoom = option.minZoom ?? gis.basemap.minZoom;
    const maxZoom = Math.max(minZoom, option.maxZoom ?? gis.basemap.maxZoom);
    const tileExtension = normalizeTileExtension(option.tileFormat, urlTemplate);
    const providerKind = /^https?:\/\//i.test(urlTemplate) ? 'online-xyz' : 'platform-relative-xyz';
    const next: SceneGisConfig = {
      ...gis,
      enabled: true,
      basemap: {
        ...gis.basemap,
        visible: true,
        providerKind,
        presetId: 'custom',
        urlTemplate,
        localRootUrl: undefined,
        tileExtension,
        crs: option.crs,
        minZoom,
        maxZoom,
      },
    };
    return {
      next,
      kind,
      summary: `已填入中台瓦片底图「${option.name}」（${option.crs}，Z${minZoom}–Z${maxZoom}${option.tmsFlipY ? '，TMS 翻转 Y' : ''}）。`,
    };
  }

  if (kind === 'tileset') {
    const existingIdx = gis.tilesetLayers.findIndex(
      (layer) => layer.url === option.publicUrl || layer.id === `platform-ts-${option.id}`,
    );
    const baseLayer: GisTilesetLayerConfig = existingIdx >= 0
      ? {
          ...gis.tilesetLayers[existingIdx],
          name: option.name,
          visible: true,
          sourceKind: 'url',
          url: option.publicUrl,
        }
      : {
          id: `platform-ts-${option.id}`,
          name: option.name,
          visible: true,
          sourceKind: 'url',
          url: option.publicUrl,
          sourceUpAxis: 'z-up',
          geoAlignMode: 'auto-anchor',
          offsetMeters: { x: 0, y: 0, z: 0 },
          yawDegrees: 0,
          scale: 1,
          maxScreenSpaceError: 16,
          maxCacheMiB: 256,
        };
    const nextLayers = existingIdx >= 0
      ? gis.tilesetLayers.map((item, idx) => (idx === existingIdx ? baseLayer : item))
      : [...gis.tilesetLayers.slice(0, GIS_MAX_TILESET_LAYERS - 1), baseLayer];
    return {
      next: { ...gis, enabled: true, tilesetLayers: nextLayers },
      kind,
      summary: `已填入中台 3D Tiles 倾斜摄影图层「${option.name}」。`,
    };
  }

  const existingIdx = gis.vectorLayers.findIndex(
    (layer) => layer.sourceUrl === option.publicUrl || layer.id === `platform-vec-${option.id}`,
  );
  const baseVector: GisVectorLayerConfig = existingIdx >= 0
    ? {
        ...gis.vectorLayers[existingIdx],
        name: option.name,
        visible: true,
        sourceKind: 'url',
        sourceUrl: option.publicUrl,
        inlineGeoJson: undefined,
        crs: option.crs,
      }
    : {
        id: `platform-vec-${option.id}`,
        name: option.name,
        visible: true,
        sourceKind: 'url',
        sourceUrl: option.publicUrl,
        crs: option.crs,
        elevationOffsetMeters: 0,
        style: { ...DEFAULT_GIS_VECTOR_LAYER_STYLE },
      };
  const nextVectors = existingIdx >= 0
    ? gis.vectorLayers.map((item, idx) => (idx === existingIdx ? baseVector : item))
    : [...gis.vectorLayers.slice(0, GIS_MAX_VECTOR_LAYERS - 1), baseVector];
  return {
    next: { ...gis, enabled: true, vectorLayers: nextVectors },
    kind,
    summary: `已填入中台 GeoJSON 矢量图层「${option.name}」（${option.crs}）。`,
  };
}
