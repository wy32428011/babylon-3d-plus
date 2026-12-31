import { VertexBuffer } from '@babylonjs/core/Buffers/buffer.js';
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import type { Observer } from '@babylonjs/core/Misc/observable.js';
import type { Scene } from '@babylonjs/core/scene.js';
import { computeEcefToLocalMatrix } from '../../../../electron/shared/geoTransform.ts';
import type {
  GisCutoutPoint2D,
  GisFlattenPolygon,
  GisGeoAnchor,
  GisTilesetLayerConfig,
} from '../../../../electron/shared/sceneGisContract.ts';
import { resolveGisRuntimeUrl } from '../../../../electron/shared/gisRuntimeUrl.ts';
import { resolveRuntimeAssetUrl } from '../../assets/editorAssetUrl.ts';
import {
  ExternalTileset3DController,
  type ExternalTileset3DMetrics,
  type TileContentLoader,
  type TilesetJsonFetcher,
} from '../streaming/ExternalTileset3DController.ts';

export type GisTilesetLayerStatus = {
  readonly id: string;
  readonly name: string;
  readonly visible: boolean;
  readonly phase: 'idle' | 'loading' | 'ready' | 'error';
  readonly error: string | null;
  readonly totalTiles: number;
  readonly loadedTiles: number;
  readonly visibleTiles: number;
  readonly cachedBytes: number;
  readonly failedTileCount: number;
};

export type GisTilesetRuntimeMetrics = {
  readonly layerCount: number;
  readonly visibleLayerCount: number;
  readonly totalTiles: number;
  readonly loadedTiles: number;
  readonly visibleTiles: number;
  readonly cachedBytes: number;
  readonly failedTileCount: number;
  readonly layers: readonly GisTilesetLayerStatus[];
};

export type GisTilesetWorldBounds = {
  readonly center: { readonly x: number; readonly y: number; readonly z: number };
  readonly radiusMeters: number;
};

export type GisTilesetLayerRuntimeOptions = {
  readonly loadTileContent?: TileContentLoader;
  readonly fetchTilesetJson?: TilesetJsonFetcher;
  readonly pageBaseUrl?: string;
  readonly platformBaseUrl?: string;
  readonly onBoundsChanged?: () => void;
};

type ManagedTilesetLayer = {
  config: GisTilesetLayerConfig;
  anchor: GisGeoAnchor;
  sourceSignature: string;
  wrapperNode: TransformNode;
  controller: ExternalTileset3DController;
  phase: 'idle' | 'loading' | 'ready' | 'error';
  error: string | null;
  loadToken: number;
  hasStartedLoad: boolean;
  lastMetrics: ExternalTileset3DMetrics | null;
};

/** 2D 射线法判断点 (x, z) 是否位于多边形内部。 */
export function isPointInPolygon2D(
  x: number,
  z: number,
  polygon: readonly GisCutoutPoint2D[],
): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].x;
    const zi = polygon[i].z;
    const xj = polygon[j].x;
    const zj = polygon[j].z;
    const intersects = (zi > z) !== (zj > z)
      && x < ((xj - xi) * (z - zi)) / (zj - zi + 1e-12) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

/**
 * 对倾斜摄影瓦片网格执行地基压平：
 * 落入 `flattenPolygons` 区域的顶点世界 Y 坐标被压平至目标高程（防止粗糙屋顶穿刺精细厂房）。
 * 返回本次被压平修改的顶点数。
 */
export function applyFlattenPolygonsToMesh(
  mesh: AbstractMesh,
  flattenPolygons: readonly GisFlattenPolygon[] | undefined,
): number {
  if (!flattenPolygons || flattenPolygons.length === 0 || mesh.isDisposed()) return 0;
  const rawPositions = mesh.getVerticesData(VertexBuffer.PositionKind);
  if (!rawPositions || rawPositions.length < 3) return 0;
  const positions = Array.from(rawPositions);

  const worldMatrix = mesh.computeWorldMatrix(true);
  const invWorldMatrix = new Matrix();
  if (!worldMatrix.invertToRef(invWorldMatrix)) return 0;

  const localPos = new Vector3();
  const worldPos = new Vector3();
  let modifiedCount = 0;

  for (let i = 0; i < positions.length; i += 3) {
    localPos.set(positions[i], positions[i + 1], positions[i + 2]);
    Vector3.TransformCoordinatesToRef(localPos, worldMatrix, worldPos);

    for (const poly of flattenPolygons) {
      if (poly.points.length < 3) continue;
      if (isPointInPolygon2D(worldPos.x, worldPos.z, poly.points)) {
        if (worldPos.y > poly.targetElevationMeters) {
          worldPos.y = poly.targetElevationMeters;
          Vector3.TransformCoordinatesToRef(worldPos, invWorldMatrix, localPos);
          positions[i] = localPos.x;
          positions[i + 1] = localPos.y;
          positions[i + 2] = localPos.z;
          modifiedCount += 1;
        }
        break;
      }
    }
  }

  if (modifiedCount > 0) {
    mesh.setVerticesData(VertexBuffer.PositionKind, positions, true);
    mesh.refreshBoundingInfo({});
  }
  return modifiedCount;
}

/**
 * 多图层 3D Tiles 倾斜摄影运行时管理器：
 * - 复用 `ExternalTileset3DController`（支持 .b3dm 与 .glb/.gltf）；
 * - 支持 `visible=false` 延迟加载、SSE/缓存/不透明度热更新零重下、失败一键重试；
 * - 暴露真实根包围球与全图层外延半径供大视距相机自适应与面板「一键聚焦」。
 */
export class GisTilesetLayerRuntime {
  private readonly rootNode: TransformNode;
  private readonly layers = new Map<string, ManagedTilesetLayer>();
  private readonly renderObserver: Observer<Scene> | null;
  private readonly loadTileContent?: TileContentLoader;
  private readonly fetchTilesetJson?: TilesetJsonFetcher;
  private readonly pageBaseUrl?: string;
  private platformBaseUrl: string;
  private readonly onBoundsChanged?: () => void;

  private lastCameraSignature = '';
  private disposed = false;

  constructor(
    private readonly scene: Scene,
    options: GisTilesetLayerRuntimeOptions = {},
  ) {
    this.loadTileContent = options.loadTileContent;
    this.fetchTilesetJson = options.fetchTilesetJson;
    this.pageBaseUrl = options.pageBaseUrl;
    this.platformBaseUrl = options.platformBaseUrl?.trim() ?? '';
    this.onBoundsChanged = options.onBoundsChanged;
    this.rootNode = new TransformNode('__gis_tilesets_root__', this.scene);
    this.rootNode.metadata = { gisTilesetsRoot: true };

    this.renderObserver = this.scene.onBeforeRenderObservable.add(() => {
      if (this.disposed || this.layers.size === 0) return;
      this.stepFrame();
    });
  }

  getRootNode(): TransformNode {
    return this.rootNode;
  }

  /** 更新桌面预览中台服务基址；当存在站内相对路径的 3D Tiles 图层时自动重建加载。 */
  setPlatformBaseUrl(baseUrl?: string | null): void {
    const next = baseUrl?.trim() ?? '';
    if (next === this.platformBaseUrl) return;
    this.platformBaseUrl = next;
    for (const [id, managed] of [...this.layers.entries()]) {
      if (managed.config.sourceKind === 'url' && managed.config.url.startsWith('/')) {
        const config = managed.config;
        const anchor = managed.anchor;
        this.disposeManagedLayer(managed);
        this.layers.delete(id);
        const recreated = this.createManagedLayer(anchor, config, this.computeSourceSignature(anchor, config));
        this.layers.set(id, recreated);
      }
    }
    this.lastCameraSignature = '';
  }

  /** 获取单个 3D Tiles 图层的世界包围球（供一键聚焦使用）。 */
  getLayerWorldBounds(layerId: string): GisTilesetWorldBounds | null {
    const layer = this.layers.get(layerId);
    if (!layer) return null;
    const sphere = layer.controller.getRootBoundingSphere();
    if (!sphere) return null;
    return {
      center: { x: sphere.center.x, y: sphere.center.y, z: sphere.center.z },
      radiusMeters: Math.max(5, sphere.radius),
    };
  }

  /** 获取全部可见已加载 3D Tiles 图层距场景原点的最大世界外延半径（米），供大视距相机适配。 */
  getAllVisibleWorldExtentMeters(): number {
    let maxExtent = 0;
    for (const layer of this.layers.values()) {
      if (!layer.config.visible) continue;
      const sphere = layer.controller.getRootBoundingSphere();
      if (!sphere) continue;
      const extent = sphere.center.length() + sphere.radius;
      if (extent > maxExtent) maxExtent = extent;
    }
    return maxExtent;
  }

  /** 重试指定 3D Tiles 图层（根 tileset 失败时重拉根清单，子瓦片失败时重置失败子瓦片重新遍历）。 */
  retryLayer(layerId: string): boolean {
    if (this.disposed) return false;
    const managed = this.layers.get(layerId);
    if (!managed) return false;
    if (managed.phase === 'error' || !managed.hasStartedLoad) {
      this.startLayerRootLoad(managed);
      return true;
    }
    const resetCount = managed.controller.retryFailedTiles();
    if (resetCount > 0) {
      this.lastCameraSignature = '';
      this.stepFrame(true);
    } else {
      // 兜底允许对整个图层重新拉取 tileset.json
      this.startLayerRootLoad(managed);
    }
    return true;
  }

  /** 同步所有 3D Tiles 图层配置；源地址或对齐/压平变更时重建控制器，SSE/缓存/不透明度/变换/显隐原地热更新。 */
  sync(anchor: GisGeoAnchor, layerConfigs: readonly GisTilesetLayerConfig[]): void {
    if (this.disposed) return;

    const activeIds = new Set<string>();
    let boundsMayHaveChanged = false;

    for (const config of layerConfigs) {
      activeIds.add(config.id);
      const nextSig = this.computeSourceSignature(anchor, config);
      const existing = this.layers.get(config.id);

      if (existing && existing.sourceSignature === nextSig) {
        const prevVisible = existing.config.visible;
        const transformChanged =
          existing.config.offsetMeters.x !== config.offsetMeters.x
          || existing.config.offsetMeters.y !== config.offsetMeters.y
          || existing.config.offsetMeters.z !== config.offsetMeters.z
          || existing.config.yawDegrees !== config.yawDegrees
          || existing.config.scale !== config.scale;
        existing.config = config;
        existing.anchor = { ...anchor };
        existing.controller.updateStreamingOptions({
          maxScreenSpaceError: config.maxScreenSpaceError,
          maxCacheBytes: config.maxCacheMiB * 1024 * 1024,
        });
        existing.controller.setOpacity(config.opacity ?? 1);
        this.applyLayerTransformAndVisibility(existing, config);

        // visible 从 false 切为 true 时延迟触发首次根 tileset 加载
        if (config.visible && !existing.hasStartedLoad) {
          this.startLayerRootLoad(existing);
        }
        if (prevVisible !== config.visible || transformChanged) {
          boundsMayHaveChanged = true;
        }
        continue;
      }

      if (existing) {
        this.disposeManagedLayer(existing);
        this.layers.delete(config.id);
      }

      const managed = this.createManagedLayer(anchor, config, nextSig);
      this.layers.set(config.id, managed);
      boundsMayHaveChanged = true;
    }

    for (const [id, managed] of [...this.layers.entries()]) {
      if (!activeIds.has(id)) {
        this.disposeManagedLayer(managed);
        this.layers.delete(id);
        boundsMayHaveChanged = true;
      }
    }

    this.lastCameraSignature = '';
    if (boundsMayHaveChanged) {
      this.onBoundsChanged?.();
    }
  }

  /** 主动驱动所有可见图层执行一次遍历（便于单测或强制刷新）。 */
  stepFrame(force = false): void {
    if (this.disposed || this.layers.size === 0) return;
    const camera = this.scene.activeCamera;
    if (!camera) return;

    const pos = camera.globalPosition ?? camera.position;
    const camSig = `${Math.round(pos.x * 10)},${Math.round(pos.y * 10)},${Math.round(pos.z * 10)},${Math.round((camera.fov || 0.8) * 1000)}`;
    const cameraChanged = force || camSig !== this.lastCameraSignature;
    if (cameraChanged) this.lastCameraSignature = camSig;

    for (const layer of this.layers.values()) {
      if (!layer.config.visible) continue;
      const metrics = layer.controller.getMetrics();
      layer.lastMetrics = metrics;
      const hasPendingWork =
        metrics.activeDownloads > 0
        || metrics.queuedDownloads > 0
        || !metrics.loaded
        || layer.controller.hasPendingTraverse();
      if (!cameraChanged && !hasPendingWork) continue;
      if (metrics.loaded) {
        layer.controller.update(camera);
        layer.lastMetrics = layer.controller.getMetrics();
      }
    }
  }

  getMetrics(): GisTilesetRuntimeMetrics {
    let visibleLayerCount = 0;
    let totalTiles = 0;
    let loadedTiles = 0;
    let visibleTiles = 0;
    let cachedBytes = 0;
    let failedTileCount = 0;
    const statuses: GisTilesetLayerStatus[] = [];

    for (const layer of this.layers.values()) {
      const m = layer.controller.getMetrics();
      layer.lastMetrics = m;
      if (layer.config.visible) visibleLayerCount += 1;
      totalTiles += m.totalTiles;
      loadedTiles += m.loadedTiles;
      visibleTiles += m.visibleTiles;
      cachedBytes += m.cachedBytes;
      failedTileCount += m.failedTileCount;
      statuses.push({
        id: layer.config.id,
        name: layer.config.name,
        visible: layer.config.visible,
        phase: layer.phase,
        error: layer.error,
        totalTiles: m.totalTiles,
        loadedTiles: m.loadedTiles,
        visibleTiles: m.visibleTiles,
        cachedBytes: m.cachedBytes,
        failedTileCount: m.failedTileCount,
      });
    }

    return {
      layerCount: this.layers.size,
      visibleLayerCount,
      totalTiles,
      loadedTiles,
      visibleTiles,
      cachedBytes,
      failedTileCount,
      layers: statuses,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.renderObserver) {
      this.scene.onBeforeRenderObservable.remove(this.renderObserver);
    }
    for (const layer of this.layers.values()) {
      this.disposeManagedLayer(layer);
    }
    this.layers.clear();
    if (!this.rootNode.isDisposed()) {
      this.rootNode.dispose(false, false);
    }
  }

  private computeSourceSignature(anchor: GisGeoAnchor, config: GisTilesetLayerConfig): string {
    // 仅包含决定底层加载源与几何压平拓扑的字段；SSE/缓存/不透明度/变换/显隐全部支持热更新零重下
    return JSON.stringify({
      anchor: config.geoAlignMode === 'auto-anchor' ? anchor : null,
      url: config.url,
      sourceKind: config.sourceKind,
      sourceUpAxis: config.sourceUpAxis,
      geoAlignMode: config.geoAlignMode,
      flattenPolygons: config.flattenPolygons ?? null,
    });
  }

  private createManagedLayer(
    anchor: GisGeoAnchor,
    config: GisTilesetLayerConfig,
    sourceSignature: string,
  ): ManagedTilesetLayer {
    const wrapperNode = new TransformNode(`__gis_tileset_layer_${config.id}`, this.scene);
    wrapperNode.parent = this.rootNode;

    const ecefTransform = config.geoAlignMode === 'auto-anchor'
      ? computeEcefToLocalMatrix(anchor)
      : null;

    const controller = new ExternalTileset3DController(this.scene, {
      name: `__gis_tileset_ctrl_${config.id}`,
      maxScreenSpaceError: config.maxScreenSpaceError,
      maxCacheBytes: config.maxCacheMiB * 1024 * 1024,
      sourceUpAxis: config.sourceUpAxis,
      rtcCenter: ecefTransform ? ecefTransform.anchorEcef : null,
      autoComputeRtcCenter: config.geoAlignMode === 'local-origin',
      externalRootMatrix: ecefTransform ? ecefTransform.rowMajorMatrix : null,
      pageBaseUrl: this.pageBaseUrl,
      platformBaseUrl: this.platformBaseUrl,
      loadTileContent: this.loadTileContent,
      fetchTilesetJson: this.fetchTilesetJson,
      onTileContentLoaded: ({ meshes }) => {
        for (const mesh of meshes) {
          mesh.isPickable = false;
          if (config.flattenPolygons && config.flattenPolygons.length > 0) {
            applyFlattenPolygonsToMesh(mesh, config.flattenPolygons);
          }
        }
      },
    });
    controller.getRootNode().parent = wrapperNode;
    controller.setOpacity(config.opacity ?? 1);

    const managed: ManagedTilesetLayer = {
      config,
      anchor: { ...anchor },
      sourceSignature,
      wrapperNode,
      controller,
      phase: 'idle',
      error: null,
      loadToken: 0,
      hasStartedLoad: false,
      lastMetrics: null,
    };

    this.applyLayerTransformAndVisibility(managed, config);

    // 隐藏图层延迟到首次 visible=true 时再发网络请求
    if (config.visible) {
      this.startLayerRootLoad(managed);
    }

    return managed;
  }

  private startLayerRootLoad(managed: ManagedTilesetLayer): void {
    const resolvedUrl = managed.config.url
      ? resolveGisRuntimeUrl(
          resolveRuntimeAssetUrl(managed.config.url),
          this.pageBaseUrl,
          this.platformBaseUrl,
        )
      : '';
    if (!resolvedUrl) {
      managed.phase = 'idle';
      managed.error = null;
      return;
    }

    managed.hasStartedLoad = true;
    managed.phase = 'loading';
    managed.error = null;
    const token = ++managed.loadToken;
    void managed.controller
      .loadTilesetFromUrl(resolvedUrl)
      .then(() => {
        if (this.disposed || managed.loadToken !== token) return;
        managed.phase = 'ready';
        managed.error = null;
        this.lastCameraSignature = '';
        this.stepFrame(true);
        this.onBoundsChanged?.();
      })
      .catch((error: unknown) => {
        if (this.disposed || managed.loadToken !== token) return;
        managed.phase = 'error';
        managed.error = error instanceof Error ? error.message : String(error);
      });
  }

  private applyLayerTransformAndVisibility(
    managed: ManagedTilesetLayer,
    config: GisTilesetLayerConfig,
  ): void {
    managed.wrapperNode.position.set(
      config.offsetMeters.x,
      config.offsetMeters.y,
      config.offsetMeters.z,
    );
    managed.wrapperNode.rotation.set(0, (config.yawDegrees * Math.PI) / 180, 0);
    managed.wrapperNode.scaling.set(config.scale, config.scale, config.scale);
    managed.wrapperNode.setEnabled(config.visible);
    managed.controller.setEnabled(config.visible);
  }

  private disposeManagedLayer(managed: ManagedTilesetLayer): void {
    managed.loadToken += 1;
    managed.controller.dispose();
    if (!managed.wrapperNode.isDisposed()) {
      managed.wrapperNode.dispose(false, false);
    }
  }
}
