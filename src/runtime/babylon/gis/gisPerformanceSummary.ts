import type { SceneGisRuntimeMetrics } from './SceneGisRuntime';

/** 性能报告与运行会话使用的纯数值 GIS 指标摘要（不含图层名称、URL 或业务配置）。 */
export type ScenePerformanceGisSummary = {
  enabled: true;
  basemapVisible: boolean;
  basemapActiveZoom: number;
  basemapVisibleTiles: number;
  basemapDesiredTiles: number;
  basemapCachedTiles: number;
  basemapCachedBytes: number;
  basemapCachedMiB: number;
  tilesetLayerCount: number;
  tilesetVisibleLayerCount: number;
  tilesetVisibleTiles: number;
  tilesetLoadedTiles: number;
  tilesetCachedBytes: number;
  tilesetCachedMiB: number;
  vectorLayerCount: number;
  vectorVisibleLayerCount: number;
  vectorTotalPoints: number;
  vectorTotalLines: number;
  vectorTotalPolygons: number;
  vectorTotalFeatures: number;
};

export type ScenePerformanceGisInput =
  | SceneGisRuntimeMetrics
  | ScenePerformanceGisSummary
  | null
  | undefined;

function nonNegativeInt(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.round(value)
    : 0;
}

function bytesToMiB(bytes: number): number {
  if (!Number.isFinite(bytes) || bytes <= 0) return 0;
  return Math.round((bytes / (1024 * 1024)) * 100) / 100;
}

function isGisSummaryShape(
  value: SceneGisRuntimeMetrics | ScenePerformanceGisSummary,
): value is ScenePerformanceGisSummary {
  return 'basemapActiveZoom' in value;
}

/** 将运行时 GIS 指标或已有摘要归一化为纯数值结构；未启用 GIS 时返回 null。 */
export function summarizeSceneGisMetrics(
  gis: ScenePerformanceGisInput,
): ScenePerformanceGisSummary | null {
  if (!gis || gis.enabled !== true) return null;

  if (isGisSummaryShape(gis)) {
    const basemapCachedBytes = nonNegativeInt(gis.basemapCachedBytes);
    const tilesetCachedBytes = nonNegativeInt(gis.tilesetCachedBytes);
    const vectorTotalPoints = nonNegativeInt(gis.vectorTotalPoints);
    const vectorTotalLines = nonNegativeInt(gis.vectorTotalLines);
    const vectorTotalPolygons = nonNegativeInt(gis.vectorTotalPolygons);
    return {
      enabled: true,
      basemapVisible: gis.basemapVisible === true,
      basemapActiveZoom: nonNegativeInt(gis.basemapActiveZoom),
      basemapVisibleTiles: nonNegativeInt(gis.basemapVisibleTiles),
      basemapDesiredTiles: nonNegativeInt(gis.basemapDesiredTiles),
      basemapCachedTiles: nonNegativeInt(gis.basemapCachedTiles),
      basemapCachedBytes,
      basemapCachedMiB: bytesToMiB(basemapCachedBytes),
      tilesetLayerCount: nonNegativeInt(gis.tilesetLayerCount),
      tilesetVisibleLayerCount: nonNegativeInt(gis.tilesetVisibleLayerCount),
      tilesetVisibleTiles: nonNegativeInt(gis.tilesetVisibleTiles),
      tilesetLoadedTiles: nonNegativeInt(gis.tilesetLoadedTiles),
      tilesetCachedBytes,
      tilesetCachedMiB: bytesToMiB(tilesetCachedBytes),
      vectorLayerCount: nonNegativeInt(gis.vectorLayerCount),
      vectorVisibleLayerCount: nonNegativeInt(gis.vectorVisibleLayerCount),
      vectorTotalPoints,
      vectorTotalLines,
      vectorTotalPolygons,
      vectorTotalFeatures: vectorTotalPoints + vectorTotalLines + vectorTotalPolygons,
    };
  }

  const basemapCachedBytes = nonNegativeInt(gis.basemap?.cachedBytes);
  const tilesetCachedBytes = nonNegativeInt(gis.tilesets?.cachedBytes);
  const vectorTotalPoints = nonNegativeInt(gis.vectors?.totalPoints);
  const vectorTotalLines = nonNegativeInt(gis.vectors?.totalLines);
  const vectorTotalPolygons = nonNegativeInt(gis.vectors?.totalPolygons);

  return {
    enabled: true,
    basemapVisible: gis.basemap?.visible === true,
    basemapActiveZoom: nonNegativeInt(gis.basemap?.activeZoom),
    basemapVisibleTiles: nonNegativeInt(gis.basemap?.visibleTileCount),
    basemapDesiredTiles: nonNegativeInt(gis.basemap?.desiredTileCount),
    basemapCachedTiles: nonNegativeInt(gis.basemap?.cachedTileCount),
    basemapCachedBytes,
    basemapCachedMiB: bytesToMiB(basemapCachedBytes),
    tilesetLayerCount: nonNegativeInt(gis.tilesets?.layerCount),
    tilesetVisibleLayerCount: nonNegativeInt(gis.tilesets?.visibleLayerCount),
    tilesetVisibleTiles: nonNegativeInt(gis.tilesets?.visibleTiles),
    tilesetLoadedTiles: nonNegativeInt(gis.tilesets?.loadedTiles),
    tilesetCachedBytes,
    tilesetCachedMiB: bytesToMiB(tilesetCachedBytes),
    vectorLayerCount: nonNegativeInt(gis.vectors?.layerCount),
    vectorVisibleLayerCount: nonNegativeInt(gis.vectors?.visibleLayerCount),
    vectorTotalPoints,
    vectorTotalLines,
    vectorTotalPolygons,
    vectorTotalFeatures: vectorTotalPoints + vectorTotalLines + vectorTotalPolygons,
  };
}

/** 从一组性能采样中提取最近一次启用 GIS 的纯数值摘要；无启用 GIS 样本时返回 null。 */
export function summarizeLatestScenePerformanceGis(
  samples: readonly {
    gis?: ScenePerformanceGisInput;
    runtime?: { gis?: SceneGisRuntimeMetrics | null } | null;
  }[],
): ScenePerformanceGisSummary | null {
  for (let index = samples.length - 1; index >= 0; index -= 1) {
    const sample = samples[index];
    const summary = summarizeSceneGisMetrics(sample?.gis ?? sample?.runtime?.gis);
    if (summary) return summary;
  }
  return null;
}
