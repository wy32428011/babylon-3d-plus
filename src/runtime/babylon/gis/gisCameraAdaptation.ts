import type { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera.js';
import type { SceneGisConfig } from '../../../../electron/shared/sceneGisContract.ts';
import {
  clampDigitalTwinCameraRadius,
  syncDigitalTwinCameraPanScale,
} from '../cameraControlStandard.ts';

/** 与 SceneDocument.ts 保持一致的基础相机可视距离范围（米），避免运行时引入整份文档模型依赖。 */
const BASE_VIEW_DISTANCE_MIN_METERS = 100;
const BASE_VIEW_DISTANCE_MAX_METERS = 20_000;
const BASE_VIEW_DISTANCE_DEFAULT_METERS = 12_000;

/** 启用 GIS 时轨道相机最大半径相对覆盖半径的鸟瞰倍率。 */
export const GIS_CAMERA_UPPER_RADIUS_COVERAGE_FACTOR = 1.5;
/** 启用 GIS 时远裁剪面相对覆盖半径的基础保护倍率（保证原地平视不裁切底图边缘）。 */
export const GIS_CAMERA_BASE_MAX_Z_COVERAGE_FACTOR = 1.35;
/** 相机拉远鸟瞰时，远裁剪面相对（覆盖半径 + 相机半径）的余量倍率。 */
export const GIS_CAMERA_DYNAMIC_MAX_Z_MARGIN = 1.25;
/** GIS 模式下允许扩展的轨道相机最大半径硬上限（米）。 */
export const GIS_CAMERA_MAX_UPPER_RADIUS_METERS = 100_000;
/** GIS 模式下允许扩展的远裁剪面硬上限（米）。 */
export const GIS_CAMERA_MAX_FAR_CLIP_METERS = 250_000;

const GIS_BASEMAP_RADIUS_MIN_METERS = 200;
const GIS_BASEMAP_RADIUS_MAX_METERS = 50_000;
const GIS_TILESET_MIN_EXTENT_METERS = 2_000;

export type EffectiveGisCameraLimits = {
  readonly upperRadiusLimit: number;
  readonly maxZ: number;
  readonly minMaxZFloor: number;
  readonly coverageRadiusMeters: number;
  readonly gisExpanded: boolean;
};

function clampFinite(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function sanitizeBaseViewDistance(value: unknown): number {
  return clampFinite(
    value,
    BASE_VIEW_DISTANCE_MIN_METERS,
    BASE_VIEW_DISTANCE_MAX_METERS,
    BASE_VIEW_DISTANCE_DEFAULT_METERS,
  );
}

/**
 * 估算当前启用 GIS 场景需要完整可见的有效水平覆盖半径（米）。
 * - 未启用 GIS 或所有 GIS 图层均关闭时返回 0（完全恢复原 `camera.viewDistance`）；
 * - 综合考虑底图 `radiusMeters`、可见 3D Tiles 图层偏移跨度、已加载真实包围球/包围盒动态外延与可见 GeoJSON 图层范围。
 */
export function resolveGisCoverageRadiusMeters(
  gis?: SceneGisConfig | null,
  dynamicContentExtentMeters = 0,
): number {
  if (!gis || gis.enabled !== true) return 0;

  const basemapRadius = clampFinite(
    gis.basemap?.radiusMeters,
    GIS_BASEMAP_RADIUS_MIN_METERS,
    GIS_BASEMAP_RADIUS_MAX_METERS,
    5_000,
  );
  const visibleBasemapRadius = gis.basemap?.visible ? basemapRadius : 0;

  let maxTilesetExtent = 0;
  if (Array.isArray(gis.tilesetLayers)) {
    for (const layer of gis.tilesetLayers) {
      if (!layer?.visible) continue;
      const ox = Number.isFinite(layer.offsetMeters?.x) ? layer.offsetMeters.x : 0;
      const oy = Number.isFinite(layer.offsetMeters?.y) ? layer.offsetMeters.y : 0;
      const oz = Number.isFinite(layer.offsetMeters?.z) ? layer.offsetMeters.z : 0;
      const offsetDist = Math.hypot(ox, oy, oz);
      const localSpan = Math.min(
        GIS_BASEMAP_RADIUS_MAX_METERS,
        Math.max(GIS_TILESET_MIN_EXTENT_METERS, basemapRadius),
      );
      maxTilesetExtent = Math.max(maxTilesetExtent, offsetDist + localSpan);
    }
  }

  const hasVisibleVector = Array.isArray(gis.vectorLayers)
    && gis.vectorLayers.some((layer) => layer?.visible);
  const vectorExtent = hasVisibleVector ? basemapRadius : 0;
  const safeDynamicExtent = Number.isFinite(dynamicContentExtentMeters) && dynamicContentExtentMeters > 0
    ? dynamicContentExtentMeters
    : 0;

  const coverage = Math.max(visibleBasemapRadius, maxTilesetExtent, vectorExtent, safeDynamicExtent);
  return Math.min(GIS_CAMERA_MAX_UPPER_RADIUS_METERS, Math.max(0, coverage));
}

/**
 * 结合场景基础 `camera.viewDistance`、GIS 配置、动态 3D Tiles/矢量包围球外延、当前轨道半径及相机距原点距离计算有效相机上限：
 * - 关闭 GIS 或旧无 GIS 场景精确恢复原 `sanitizeSceneViewDistance(baseViewDistanceMeters)`；
 * - 启用 GIS 后平滑放宽 `upperRadiusLimit` 与 `maxZ`，防止 20km–50km 覆盖半径的底图或纯 3D Tiles 倾斜摄影
 *   在高空鸟瞰或平移至大园区边缘时被远裁剪面截断。
 */
export function resolveEffectiveGisCameraLimits(
  baseViewDistanceMeters: number,
  gis?: SceneGisConfig | null,
  currentCameraRadiusMeters = 0,
  currentCameraDistanceFromOriginMeters?: number,
  dynamicContentExtentMeters = 0,
): EffectiveGisCameraLimits {
  const base = sanitizeBaseViewDistance(baseViewDistanceMeters);
  const coverageRadiusMeters = resolveGisCoverageRadiusMeters(gis, dynamicContentExtentMeters);
  if (coverageRadiusMeters <= 0) {
    return {
      upperRadiusLimit: base,
      maxZ: base,
      minMaxZFloor: base,
      coverageRadiusMeters: 0,
      gisExpanded: false,
    };
  }

  const safeRadius = Number.isFinite(currentCameraRadiusMeters) && currentCameraRadiusMeters > 0
    ? currentCameraRadiusMeters
    : 0;
  const gisUpperRadius = Math.min(
    GIS_CAMERA_MAX_UPPER_RADIUS_METERS,
    Math.ceil(coverageRadiusMeters * GIS_CAMERA_UPPER_RADIUS_COVERAGE_FACTOR),
  );
  const upperRadiusLimit = Math.max(base, gisUpperRadius);
  const safeCameraDistance = typeof currentCameraDistanceFromOriginMeters === 'number'
    && Number.isFinite(currentCameraDistanceFromOriginMeters)
    && currentCameraDistanceFromOriginMeters > 0
    ? currentCameraDistanceFromOriginMeters
    : 0;
  const effectiveDistanceFromOrigin = Math.min(
    upperRadiusLimit + coverageRadiusMeters,
    Math.max(Math.min(safeRadius, upperRadiusLimit), safeCameraDistance),
  );
  const minMaxZFloor = Math.min(
    GIS_CAMERA_MAX_FAR_CLIP_METERS,
    Math.max(base, Math.ceil(coverageRadiusMeters * GIS_CAMERA_BASE_MAX_Z_COVERAGE_FACTOR)),
  );
  const dynamicMaxZ = Math.ceil(
    (coverageRadiusMeters + effectiveDistanceFromOrigin) * GIS_CAMERA_DYNAMIC_MAX_Z_MARGIN,
  );
  const maxZ = Math.min(
    GIS_CAMERA_MAX_FAR_CLIP_METERS,
    Math.max(minMaxZFloor, dynamicMaxZ),
  );

  return {
    upperRadiusLimit,
    maxZ,
    minMaxZFloor,
    coverageRadiusMeters,
    gisExpanded: upperRadiusLimit > base || maxZ > base,
  };
}

/**
 * 渲染帧内带迟滞死区的平滑 `maxZ` 更新，兼顾不裁切远景与零高频投影矩阵重建：
 * - 需求超出当前 `maxZ` 时立即按 10% 余量扩展，避免当前帧底图/倾斜摄影被裁断；
 * - 明显拉近至当前 `maxZ` 的 80% 以下时平滑收紧（回到最低基线时精确落回 `minMaxZFloor`），保护近景 24-bit 深度缓冲精度；
 * - 中间迟滞区间保持原值不变。
 */
export function resolveSmoothedGisCameraMaxZ(
  currentMaxZ: number,
  desiredMaxZ: number,
  minMaxZFloor: number,
): number {
  const safeFloor = Number.isFinite(minMaxZFloor) && minMaxZFloor > 0 ? minMaxZFloor : desiredMaxZ;
  const safeDesired = Math.min(
    GIS_CAMERA_MAX_FAR_CLIP_METERS,
    Math.max(safeFloor, Number.isFinite(desiredMaxZ) ? desiredMaxZ : safeFloor),
  );
  if (!Number.isFinite(currentMaxZ) || currentMaxZ <= 0) {
    return safeDesired;
  }
  if (safeDesired > currentMaxZ) {
    return Math.min(
      GIS_CAMERA_MAX_FAR_CLIP_METERS,
      Math.max(safeDesired, Math.ceil(safeDesired * 1.1)),
    );
  }
  if (currentMaxZ > safeDesired * 1.25) {
    if (safeDesired <= safeFloor) {
      return Math.min(GIS_CAMERA_MAX_FAR_CLIP_METERS, safeFloor);
    }
    return Math.min(
      GIS_CAMERA_MAX_FAR_CLIP_METERS,
      Math.max(safeFloor, Math.ceil(safeDesired * 1.1)),
    );
  }
  return currentMaxZ;
}

/** 由当前 ArcRotateCamera 轨道参数直接推算相机到场景原点的精确 3D 距离，不依赖本帧已调用 getViewMatrix。 */
export function computeArcRotateCameraDistanceFromOrigin(
  camera: Pick<ArcRotateCamera, 'alpha' | 'beta' | 'radius' | 'target'>,
): number {
  const safeRadius = Number.isFinite(camera.radius) && camera.radius > 0 ? camera.radius : 0;
  const tx = Number.isFinite(camera.target?.x) ? camera.target.x : 0;
  const ty = Number.isFinite(camera.target?.y) ? camera.target.y : 0;
  const tz = Number.isFinite(camera.target?.z) ? camera.target.z : 0;
  const sinBeta = Math.sin(Number.isFinite(camera.beta) ? camera.beta : 0);
  const cosBeta = Math.cos(Number.isFinite(camera.beta) ? camera.beta : 0);
  const alpha = Number.isFinite(camera.alpha) ? camera.alpha : 0;
  const camX = tx + safeRadius * sinBeta * Math.cos(alpha);
  const camY = ty + safeRadius * cosBeta;
  const camZ = tz + safeRadius * sinBeta * Math.sin(alpha);
  return Math.hypot(camX, camY, camZ);
}

export type GisCameraViewDistanceController = {
  setBaseViewDistance: (meters: number) => void;
  setGisConfig: (gis?: SceneGisConfig | null) => void;
  /** 注入已加载 3D Tiles 包围球与 GeoJSON 世界包围盒的实时最大外延（米），动态适配纯 3D Tiles 大场景。 */
  setDynamicExtentMeters: (meters: number) => void;
  /** 渲染帧内或 applyCameraView/Pose 后按迟滞规则平滑同步 `maxZ` 与 `upperRadiusLimit`。 */
  syncDynamicFrame: () => void;
  getState: () => {
    readonly baseViewDistanceMeters: number;
    readonly coverageRadiusMeters: number;
    readonly dynamicExtentMeters: number;
    readonly lastAppliedGisMaxZ: number | null;
  };
};

/**
 * 视口级 GIS 大视距相机控制器：
 * - 分离维护场景 `camera.viewDistance` 与 GIS 覆盖配置，防止普通实体聚焦冲掉 GIS 大视距；
 * - 区分本控制器施加的 `maxZ`/`upperRadiusLimit` 与外部 `ensureBoundsVisible` 抬升，绝不误压低 CAD 俯视视距；
 * - 覆盖半径未变化时避免无关设置重同步破坏迟滞死区；停用 GIS 时精确恢复 `camera.viewDistance` 并钳制超限半径。
 */
export function createGisCameraViewDistanceController(
  camera: ArcRotateCamera,
  initialBaseViewDistanceMeters = BASE_VIEW_DISTANCE_DEFAULT_METERS,
): GisCameraViewDistanceController {
  let baseViewDistanceMeters = sanitizeBaseViewDistance(initialBaseViewDistanceMeters);
  let activeGisConfig: SceneGisConfig | null = null;
  let dynamicExtentMeters = 0;
  let lastCoverageRadiusMeters = 0;
  let lastAppliedGisMaxZ: number | null = null;
  let lastAppliedGisUpperRadius: number | null = null;

  camera.maxZ = baseViewDistanceMeters;
  camera.upperRadiusLimit = baseViewDistanceMeters;

  const computeLimits = (): EffectiveGisCameraLimits => resolveEffectiveGisCameraLimits(
    baseViewDistanceMeters,
    activeGisConfig,
    camera.radius,
    computeArcRotateCameraDistanceFromOrigin(camera),
    dynamicExtentMeters,
  );

  const applyImmediate = (preserveExternalExpansion: boolean): void => {
    const limits = computeLimits();
    const referenceMaxZ = lastAppliedGisMaxZ ?? baseViewDistanceMeters;
    const referenceUpper = lastAppliedGisUpperRadius ?? baseViewDistanceMeters;
    const externalMaxZActive = preserveExternalExpansion
      && Number.isFinite(camera.maxZ)
      && camera.maxZ > Math.max(limits.maxZ, referenceMaxZ);
    const externalUpperActive = preserveExternalExpansion
      && camera.upperRadiusLimit !== null
      && Number.isFinite(camera.upperRadiusLimit)
      && camera.upperRadiusLimit > Math.max(limits.upperRadiusLimit, referenceUpper);

    if (!externalMaxZActive) {
      camera.maxZ = limits.maxZ;
      lastAppliedGisMaxZ = limits.coverageRadiusMeters > 0 ? limits.maxZ : null;
    }
    if (!externalUpperActive) {
      camera.upperRadiusLimit = limits.upperRadiusLimit;
      lastAppliedGisUpperRadius = limits.coverageRadiusMeters > 0 ? limits.upperRadiusLimit : null;
      if (camera.radius > limits.upperRadiusLimit) {
        camera.radius = clampDigitalTwinCameraRadius(Math.min(camera.radius, limits.upperRadiusLimit));
      }
    }
    syncDigitalTwinCameraPanScale(camera);
  };

  const syncDynamicFrame = (): void => {
    if (!activeGisConfig?.enabled && lastAppliedGisMaxZ === null) return;
    const limits = computeLimits();
    if (limits.coverageRadiusMeters <= 0) {
      if (lastAppliedGisMaxZ !== null && camera.maxZ === lastAppliedGisMaxZ) {
        camera.maxZ = baseViewDistanceMeters;
      }
      if (lastAppliedGisUpperRadius !== null && camera.upperRadiusLimit === lastAppliedGisUpperRadius) {
        camera.upperRadiusLimit = baseViewDistanceMeters;
      }
      lastAppliedGisMaxZ = null;
      lastAppliedGisUpperRadius = null;
      return;
    }

    if (camera.upperRadiusLimit === null || camera.upperRadiusLimit < limits.upperRadiusLimit) {
      camera.upperRadiusLimit = limits.upperRadiusLimit;
      lastAppliedGisUpperRadius = limits.upperRadiusLimit;
    }
    const nextMaxZ = resolveSmoothedGisCameraMaxZ(
      camera.maxZ,
      limits.maxZ,
      limits.minMaxZFloor,
    );
    if (nextMaxZ > camera.maxZ) {
      camera.maxZ = nextMaxZ;
      lastAppliedGisMaxZ = nextMaxZ;
    } else if (
      nextMaxZ < camera.maxZ
      && lastAppliedGisMaxZ !== null
      && camera.maxZ === lastAppliedGisMaxZ
    ) {
      camera.maxZ = nextMaxZ;
      lastAppliedGisMaxZ = nextMaxZ;
    }
  };

  return {
    setBaseViewDistance: (meters) => {
      baseViewDistanceMeters = sanitizeBaseViewDistance(meters);
      applyImmediate(false);
    },
    setGisConfig: (gis) => {
      const nextConfig = gis?.enabled ? gis : null;
      if (!nextConfig) dynamicExtentMeters = 0;
      const nextCoverage = resolveGisCoverageRadiusMeters(nextConfig, dynamicExtentMeters);
      const coverageChanged = nextCoverage !== lastCoverageRadiusMeters
        || Boolean(nextConfig) !== Boolean(activeGisConfig);
      activeGisConfig = nextConfig;
      if (!coverageChanged) {
        if (nextCoverage > 0) syncDynamicFrame();
        return;
      }
      const isExpandingOrActive = nextCoverage > 0 && nextCoverage >= lastCoverageRadiusMeters;
      lastCoverageRadiusMeters = nextCoverage;
      applyImmediate(isExpandingOrActive);
    },
    setDynamicExtentMeters: (meters) => {
      const safeNext = Number.isFinite(meters) && meters > 0
        ? Math.min(GIS_CAMERA_MAX_UPPER_RADIUS_METERS, meters)
        : 0;
      if (Math.abs(safeNext - dynamicExtentMeters) < 1) return;
      dynamicExtentMeters = safeNext;
      if (!activeGisConfig?.enabled) return;
      const nextCoverage = resolveGisCoverageRadiusMeters(activeGisConfig, dynamicExtentMeters);
      if (Math.abs(nextCoverage - lastCoverageRadiusMeters) < 1) return;
      const isExpanding = nextCoverage >= lastCoverageRadiusMeters;
      lastCoverageRadiusMeters = nextCoverage;
      applyImmediate(isExpanding);
    },
    syncDynamicFrame,
    getState: () => ({
      baseViewDistanceMeters,
      coverageRadiusMeters: lastCoverageRadiusMeters,
      dynamicExtentMeters,
      lastAppliedGisMaxZ,
    }),
  };
}
