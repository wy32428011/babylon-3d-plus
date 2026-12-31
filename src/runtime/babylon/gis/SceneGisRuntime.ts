import type { Scene } from '@babylonjs/core/scene.js';
import { localMetersToGeo, type LocalMetersPoint } from '../../../../electron/shared/geoTransform.ts';
import type { SceneGisConfig } from '../../../../electron/shared/sceneGisContract.ts';
import type { VramBudgetLedger } from '../../assets/vramBudgetLedger.ts';
import {
  GisBasemapRuntime,
  type GisBasemapMetrics,
  type GisBasemapRuntimeOptions,
} from './GisBasemapRuntime.ts';
import {
  GisTilesetLayerRuntime,
  type GisTilesetLayerRuntimeOptions,
  type GisTilesetRuntimeMetrics,
  type GisTilesetWorldBounds,
} from './GisTilesetLayerRuntime.ts';
import {
  GisVectorLayerRuntime,
  type GisVectorLayerRuntimeOptions,
  type GisVectorPickedFeature,
  type GisVectorRuntimeMetrics,
  type GisVectorWorldBounds,
} from './GisVectorLayerRuntime.ts';
import {
  resolveEffectiveGisCameraLimits,
  type EffectiveGisCameraLimits,
} from './gisCameraAdaptation.ts';
import type { GeofencePolygon } from './gisGeofenceEvaluator.ts';

export type PickedGeoCoordinateResult = {
  readonly localMeters: LocalMetersPoint;
  readonly wgs84: { readonly longitude: number; readonly latitude: number; readonly altitudeMeters: number };
  readonly gcj02: { readonly longitude: number; readonly latitude: number; readonly altitudeMeters: number };
};

export type SceneGisRuntimeMetrics = {
  readonly enabled: boolean;
  readonly basemap: GisBasemapMetrics;
  readonly tilesets: GisTilesetRuntimeMetrics;
  readonly vectors: GisVectorRuntimeMetrics;
  readonly dynamicWorldExtentMeters: number;
};

export type SceneGisRuntimeOptions = {
  readonly vramLedger?: VramBudgetLedger | null;
  readonly pageBaseUrl?: string;
  readonly platformBaseUrl?: string;
  readonly onBoundsChanged?: (extentMeters: number) => void;
  readonly basemap?: GisBasemapRuntimeOptions;
  readonly tilesets?: GisTilesetLayerRuntimeOptions;
  readonly vectors?: GisVectorLayerRuntimeOptions;
};

export type GisLayerWorldBounds = GisTilesetWorldBounds | GisVectorWorldBounds;

/**
 * 场景级 GIS 总协调运行时（由 SceneRuntime 按需动态 import() 懒加载）。
 * 统一管理瓦片底图、3D Tiles 倾斜摄影多图层、GeoJSON 矢量多图层、动态包围球相机外延与视口反查。
 */
export class SceneGisRuntime {
  readonly basemapRuntime: GisBasemapRuntime;
  readonly tilesetRuntime: GisTilesetLayerRuntime;
  readonly vectorRuntime: GisVectorLayerRuntime;

  private readonly onBoundsChanged?: (extentMeters: number) => void;
  private activeConfig: SceneGisConfig | null = null;
  private disposed = false;

  constructor(
    scene: Scene,
    options: SceneGisRuntimeOptions = {},
  ) {
    this.onBoundsChanged = options.onBoundsChanged;
    const handleSubBoundsChanged = (): void => {
      if (this.disposed) return;
      this.onBoundsChanged?.(this.getDynamicWorldExtentMeters());
    };
    this.basemapRuntime = new GisBasemapRuntime(scene, {
      ...options.basemap,
      pageBaseUrl: options.basemap?.pageBaseUrl ?? options.pageBaseUrl,
      platformBaseUrl: options.basemap?.platformBaseUrl ?? options.platformBaseUrl,
      vramLedger: options.vramLedger ?? options.basemap?.vramLedger ?? null,
    });
    this.tilesetRuntime = new GisTilesetLayerRuntime(scene, {
      ...options.tilesets,
      pageBaseUrl: options.tilesets?.pageBaseUrl ?? options.pageBaseUrl,
      platformBaseUrl: options.tilesets?.platformBaseUrl ?? options.platformBaseUrl,
      onBoundsChanged: handleSubBoundsChanged,
    });
    this.vectorRuntime = new GisVectorLayerRuntime(scene, {
      ...options.vectors,
      pageBaseUrl: options.vectors?.pageBaseUrl ?? options.pageBaseUrl,
      platformBaseUrl: options.vectors?.platformBaseUrl ?? options.platformBaseUrl,
      onBoundsChanged: handleSubBoundsChanged,
    });
  }

  /** 更新桌面预览中台服务基址（供中台站内相对路径底图/3D Tiles/GeoJSON 桌面端实时加载）。 */
  setPlatformBaseUrl(baseUrl?: string | null): void {
    if (this.disposed) return;
    this.basemapRuntime.setPlatformBaseUrl(baseUrl);
    this.tilesetRuntime.setPlatformBaseUrl(baseUrl);
    this.vectorRuntime.setPlatformBaseUrl(baseUrl);
  }

  /** 将最新 SceneGisConfig 增量同步至底图、3D Tiles 与 GeoJSON 矢量三个子运行时。 */
  sync(config: SceneGisConfig): void {
    if (this.disposed) return;
    this.activeConfig = config;
    if (!config.enabled) {
      this.basemapRuntime.sync(config.anchor, { ...config.basemap, visible: false });
      this.tilesetRuntime.sync(config.anchor, []);
      this.vectorRuntime.sync(config.anchor, []);
      this.onBoundsChanged?.(0);
      return;
    }
    this.basemapRuntime.sync(config.anchor, config.basemap);
    this.tilesetRuntime.sync(config.anchor, config.tilesetLayers);
    this.vectorRuntime.sync(config.anchor, config.vectorLayers);
    this.onBoundsChanged?.(this.getDynamicWorldExtentMeters());
  }

  /** 清空底图失败瓦片冷却并立即重试。 */
  retryBasemapFailedTiles(): void {
    this.basemapRuntime.retryFailedTiles();
  }

  /** 刷新底图缓存并重新加载。 */
  refreshBasemap(): void {
    this.basemapRuntime.refreshBasemap();
  }

  /** 重试指定 3D Tiles 图层。 */
  retryTilesetLayer(layerId: string): boolean {
    return this.tilesetRuntime.retryLayer(layerId);
  }

  /** 重试指定 GeoJSON 矢量图层。 */
  retryVectorLayer(layerId: string): boolean {
    return this.vectorRuntime.retryLayer(layerId);
  }

  /** 获取单个 3D Tiles 或 GeoJSON 图层的世界包围球（供面板一键聚焦）。 */
  getLayerWorldBounds(kind: 'tileset' | 'vector', layerId: string): GisLayerWorldBounds | null {
    return kind === 'tileset'
      ? this.tilesetRuntime.getLayerWorldBounds(layerId)
      : this.vectorRuntime.getLayerWorldBounds(layerId);
  }

  /** 汇总当前所有可见 3D Tiles 与 GeoJSON 的真实世界最大外延（米），用于纯 3D Tiles 大视距适配。 */
  getDynamicWorldExtentMeters(): number {
    if (!this.activeConfig?.enabled) return 0;
    return Math.max(
      this.tilesetRuntime.getAllVisibleWorldExtentMeters(),
      this.vectorRuntime.getAllVisibleWorldExtentMeters(),
    );
  }

  /** 解析可拾取 GeoJSON 图层网格命中点的要素只读属性。 */
  resolvePickedVectorFeature(
    mesh: { readonly metadata?: unknown },
    worldPoint: { readonly x: number; readonly y: number; readonly z: number },
    thinInstanceIndex = -1,
  ): GisVectorPickedFeature | null {
    if (!this.activeConfig?.enabled) return null;
    return this.vectorRuntime.resolvePickedFeature(mesh, worldPoint, thinInstanceIndex);
  }

  /** 将任意场景局部米制点反算为同时包含 WGS-84 与 GCJ-02 的地理坐标。 */
  resolveGeoCoordinateForLocalPoint(localMeters: LocalMetersPoint): PickedGeoCoordinateResult | null {
    if (!this.activeConfig) return null;
    const wgs = localMetersToGeo(this.activeConfig.anchor, localMeters, 'WGS84');
    const gcj = localMetersToGeo(this.activeConfig.anchor, localMeters, 'GCJ02');
    return {
      localMeters: { x: localMeters.x, y: localMeters.y, z: localMeters.z },
      wgs84: {
        longitude: wgs.longitude,
        latitude: wgs.latitude,
        altitudeMeters: wgs.altitudeMeters,
      },
      gcj02: {
        longitude: gcj.longitude,
        latitude: gcj.latitude,
        altitudeMeters: gcj.altitudeMeters,
      },
    };
  }

  /** 依据当前激活的 GIS 覆盖半径及实时 3D Tiles/矢量外延计算推荐的有效相机 `upperRadiusLimit` 与 `maxZ`。 */
  getRecommendedCameraLimits(
    baseViewDistanceMeters: number,
    currentCameraRadiusMeters = 0,
    currentCameraDistanceFromOriginMeters?: number,
  ): EffectiveGisCameraLimits {
    return resolveEffectiveGisCameraLimits(
      baseViewDistanceMeters,
      this.activeConfig,
      currentCameraRadiusMeters,
      currentCameraDistanceFromOriginMeters,
      this.getDynamicWorldExtentMeters(),
    );
  }

  /** 返回当前生效的 SceneGisConfig（关闭或未同步时返回 null）。 */
  getActiveConfig(): SceneGisConfig | null {
    return this.activeConfig;
  }

  /** 返回当前已加载可见 GeoJSON 图层的电子围栏多边形集合。 */
  getGeofencePolygons(): GeofencePolygon[] {
    if (!this.activeConfig?.enabled) return [];
    return this.vectorRuntime.getGeofencePolygons();
  }

  getMetrics(): SceneGisRuntimeMetrics {
    return {
      enabled: Boolean(this.activeConfig?.enabled),
      basemap: this.basemapRuntime.getMetrics(),
      tilesets: this.tilesetRuntime.getMetrics(),
      vectors: this.vectorRuntime.getMetrics(),
      dynamicWorldExtentMeters: this.getDynamicWorldExtentMeters(),
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.basemapRuntime.dispose();
    this.tilesetRuntime.dispose();
    this.vectorRuntime.dispose();
    this.activeConfig = null;
  }
}
