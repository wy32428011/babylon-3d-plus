import type { Camera } from '@babylonjs/core/Cameras/camera.js';
import type { AssetContainer } from '@babylonjs/core/assetContainer.js';
import type { Material } from '@babylonjs/core/Materials/material.js';
import type { BaseTexture } from '@babylonjs/core/Materials/Textures/baseTexture.js';
import { Frustum } from '@babylonjs/core/Maths/math.frustum.js';
import { Plane } from '@babylonjs/core/Maths/math.plane.js';
import { Matrix, Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import type { Scene } from '@babylonjs/core/scene.js';
import { isB3dmBuffer, parseB3dm } from '../../../../electron/shared/b3dmParser.ts';
import {
  applyGisDeploymentMountPrefix,
  isSameOriginAsGisPage,
  resolveGisRuntimeUrl,
} from '../../../../electron/shared/gisRuntimeUrl.ts';

export type Tileset3DRefineMode = 'ADD' | 'REPLACE';
export type Tileset3DSourceUpAxis = 'z-up' | 'y-up';
export type Tileset3DTileLoadState = 'unloaded' | 'queued' | 'loading' | 'loaded' | 'failed';

export type Tileset3DVector3Like = {
  readonly x: number;
  readonly y: number;
  readonly z: number;
};

export type Tileset3DBoundingVolumeJson = {
  /** 12 浮点数 OBB：[cx, cy, cz, hx1, hx2, hx3, hy1, hy2, hy3, hz1, hz2, hz3] */
  readonly box?: readonly number[];
  /** 4 浮点数球体：[cx, cy, cz, radius] */
  readonly sphere?: readonly number[];
  /** 6 浮点数地理区域：[west, south, east, north, minHeight, maxHeight]（弧度 + 米） */
  readonly region?: readonly number[];
};

export type Tileset3DContentJson = {
  readonly uri?: string;
  readonly url?: string;
  readonly boundingVolume?: Tileset3DBoundingVolumeJson;
};

export type Tileset3DNodeJson = {
  readonly boundingVolume: Tileset3DBoundingVolumeJson;
  readonly viewerRequestVolume?: Tileset3DBoundingVolumeJson;
  readonly geometricError: number;
  readonly refine?: Tileset3DRefineMode;
  /** 16 浮点数列主序局部变换矩阵（OGC 3D Tiles / glTF 规范）。 */
  readonly transform?: readonly number[];
  readonly content?: Tileset3DContentJson;
  readonly contents?: readonly Tileset3DContentJson[];
  readonly children?: readonly Tileset3DNodeJson[];
};

export type Tileset3DJson = {
  readonly asset: {
    readonly version: string;
    readonly tilesetVersion?: string;
    /** OGC 3D Tiles 规范可选声明内嵌 glTF 上轴（默认 'Y'）。 */
    readonly gltfUpAxis?: 'X' | 'Y' | 'Z';
  };
  readonly geometricError: number;
  readonly root: Tileset3DNodeJson;
  readonly extensionsUsed?: readonly string[];
  readonly extensionsRequired?: readonly string[];
};

export type LoadedTileContentResult = {
  readonly rootNodes?: readonly TransformNode[];
  readonly meshes?: readonly AbstractMesh[];
  readonly materials?: readonly Material[];
  readonly textures?: readonly BaseTexture[];
  readonly assetContainer?: AssetContainer;
  readonly estimatedBytes?: number;
  readonly dispose?: () => void;
};

export type TileContentLoadContext = {
  readonly tileId: string;
  readonly uri: string;
  readonly resolvedUrl: string;
  readonly depth: number;
  readonly geometricError: number;
  readonly signal: AbortSignal;
  readonly parentNode: TransformNode;
  readonly scene: Scene;
  /** 可选 B3DM RTC_CENTER 回调：将瓦片相对中心映射到当前场景局部偏移。 */
  readonly resolveRtcOffset?: (rtcCenter: readonly [number, number, number]) => Vector3;
  /**
   * 精确施加 OGC 3D Tiles 瓦片变换矩阵到 `parentNode`（含 Float64 消抖、worldTransformColMajor、
   * 可选 B3DM RTC_CENTER、gltfUpAxis 旋转与 Babylon 左手系 glTF `__root__` 手性抵消）。
   */
  readonly applyTileContentTransform?: (options?: {
    readonly rtcCenter?: readonly [number, number, number] | null;
    readonly babylonGltfRootApplied?: boolean;
  }) => void;
};

export type TileContentLoader = (context: TileContentLoadContext) => Promise<LoadedTileContentResult>;
export type TilesetJsonFetcher = (url: string, signal: AbortSignal) => Promise<Tileset3DJson>;

export type ExternalTileset3DOptions = {
  readonly name?: string;
  /** 最大允许屏幕空间误差（像素，默认 16）。 */
  readonly maxScreenSpaceError?: number;
  /** 视角骤然拉近时跳过未加载中间冗余层级（默认 true）。 */
  readonly skipLevelOfDetail?: boolean;
  /** 触发跳跃细化的基准 SSE（默认 1024 px）。 */
  readonly baseScreenSpaceError?: number;
  /** 触发跳跃细化的 SSE 倍率因子（默认 16）。 */
  readonly skipScreenSpaceErrorFactor?: number;
  /** 跳跃细化最少可跨层数（默认 1）。 */
  readonly skipLevels?: number;
  /** 最大并发瓦片下载/解析数（默认 6）。 */
  readonly maxConcurrentRequests?: number;
  /** LRU 缓存显存估算上限（字节，默认 256 MiB）。 */
  readonly maxCacheBytes?: number;
  /** LRU 最大缓存瓦片数（默认 512）。 */
  readonly maxCachedTiles?: number;
  /** 源 3D Tiles 上轴约定（默认 z-up，标准 OGC 3D Tiles ENU/ECEF；glTF 局部直出可设 y-up）。 */
  readonly sourceUpAxis?: Tileset3DSourceUpAxis;
  /** 局部相对原点偏移（RTC，单位米）；未提供且 autoComputeRtcCenter=true 时大坐标自动取根中心。 */
  readonly rtcCenter?: Tileset3DVector3Like | null;
  /** 当根包围体中心距原点超过 1000m 或使用 region 时是否自动计算 RTC 原点（默认 true）。 */
  readonly autoComputeRtcCenter?: boolean;
  /** 将 3D Tiles 独立根节点放置到当前场景米制坐标系的平移偏移。 */
  readonly worldOffset?: Tileset3DVector3Like;
  /** 源单位到米制比例（默认 1）。 */
  readonly unitScale?: number;
  /**
   * 可选外部 4×4 正交根旋转矩阵（16 浮点数，行向量右乘约定 `v_row * M`），
   * 供 GIS GeoAnchor 将相对 ECEF 差值精确变换到当前场景左手米制坐标系。
   */
  readonly externalRootMatrix?: readonly number[] | null;
  /** 单个瓦片网格加载完成后的钩子（例如地基压平、不可拾取标记等）。 */
  readonly onTileContentLoaded?: (context: {
    readonly tileId: string;
    readonly tileNode: TransformNode;
    readonly meshes: readonly AbstractMesh[];
  }) => void;
  /** 自定义瓦片内容加载回调（便于注入业务缓存、离线协议或纯 Node 单测）。 */
  readonly loadTileContent?: TileContentLoader;
  /** 自定义 tileset.json 拉取回调（便于注入离线协议或纯 Node 单测）。 */
  readonly fetchTilesetJson?: TilesetJsonFetcher;
  /** 可选页面基准地址，供站内相对路径适配发布态反代子路径挂载前缀。 */
  readonly pageBaseUrl?: string;
  /** 可选桌面预览中台服务基址，供站内相对路径 `/api/v1/gis/...` 在桌面端直连加载。 */
  readonly platformBaseUrl?: string;
};

export type ExternalTileset3DUpdateResult = {
  readonly frameId: number;
  readonly visitedTiles: number;
  readonly visibleTiles: number;
  readonly culledTiles: number;
  readonly queuedDownloads: number;
  readonly activeDownloads: number;
  readonly abortedRequests: number;
  readonly skippedIntermediateTiles: number;
  readonly evictedTiles: number;
};

export type ExternalTileset3DMetrics = {
  readonly enabled: boolean;
  readonly loaded: boolean;
  readonly totalTiles: number;
  readonly loadedTiles: number;
  readonly visibleTiles: number;
  readonly activeDownloads: number;
  readonly queuedDownloads: number;
  readonly cachedTileCount: number;
  readonly cachedBytes: number;
  readonly maxCacheBytes: number;
  readonly abortedRequestCount: number;
  readonly skippedIntermediateTilesCount: number;
  readonly evictedTileCount: number;
  readonly disposedResourceCount: number;
  readonly failedTileCount: number;
  readonly sourceUpAxis: Tileset3DSourceUpAxis;
  readonly rtcCenter: Tileset3DVector3Like;
  readonly sceneRightHandedUntouched: boolean;
};

type Mat4Array = readonly number[];

type ParsedWorldBoundingVolume =
  | {
    readonly kind: 'obb';
    readonly center: Vector3;
    readonly halfAxes: readonly [Vector3, Vector3, Vector3];
    readonly boundingRadius: number;
  }
  | {
    readonly kind: 'sphere';
    readonly center: Vector3;
    readonly radius: number;
    readonly boundingRadius: number;
  };

type TileNode = {
  readonly id: string;
  readonly depth: number;
  readonly parent: TileNode | null;
  readonly children: TileNode[];
  readonly geometricError: number;
  readonly refine: Tileset3DRefineMode;
  readonly worldTransformColMajor: Mat4Array;
  readonly boundingVolume: ParsedWorldBoundingVolume;
  readonly contentUri: string | null;
  readonly contentResolvedUrl: string | null;
  readonly contentIsExternalTileset: boolean;
  readonly baseUrl: string;
  state: Tileset3DTileLoadState;
  lastUsedFrame: number;
  lastSse: number;
  lastDistance: number;
  inFrustum: boolean;
  skippedRecorded: boolean;
  tileNode: TransformNode | null;
  loadedContent: LoadedTileContentResult | null;
  estimatedBytes: number;
  externalTilesetExpanded: boolean;
};

type DisposableLike = {
  dispose: () => void;
  isDisposed?: () => boolean;
};

type TileTrackedResources = {
  readonly disposables: Set<DisposableLike>;
  readonly customDispose?: () => void;
  readonly assetContainer?: AssetContainer;
  readonly tileNode: TransformNode | null;
};

type PriorityQueueEntry = {
  readonly tile: TileNode;
  priority: number;
  readonly controller: AbortController;
  started: boolean;
};

const IDENTITY_MAT4: Mat4Array = [
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 1, 0,
  0, 0, 0, 1,
];

const WGS84_SEMI_MAJOR_AXIS = 6_378_137.0;
const WGS84_ECCENTRICITY_SQ = 0.00669437999014;
const AUTO_RTC_DISTANCE_THRESHOLD_METERS = 1_000;
const DEFAULT_FALLBACK_TILE_BYTES = 64 * 1024;
const SSE_MIN_DISTANCE_EPSILON = 1e-3;

function multiplyColumnMajorMat4(a: Mat4Array, b: Mat4Array): number[] {
  const out = new Array<number>(16);
  for (let col = 0; col < 4; col += 1) {
    const colOffset = col * 4;
    const b0 = b[colOffset + 0];
    const b1 = b[colOffset + 1];
    const b2 = b[colOffset + 2];
    const b3 = b[colOffset + 3];
    for (let row = 0; row < 4; row += 1) {
      out[colOffset + row] =
        a[0 + row] * b0
        + a[4 + row] * b1
        + a[8 + row] * b2
        + a[12 + row] * b3;
    }
  }
  return out;
}

function transformPointColMajor(
  m: Mat4Array,
  x: number,
  y: number,
  z: number,
): [number, number, number] {
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ];
}

function transformVectorColMajor(
  m: Mat4Array,
  x: number,
  y: number,
  z: number,
): [number, number, number] {
  return [
    m[0] * x + m[4] * y + m[8] * z,
    m[1] * x + m[5] * y + m[9] * z,
    m[2] * x + m[6] * y + m[10] * z,
  ];
}

function maxColumnScaleColMajor(m: Mat4Array): number {
  const sx = Math.hypot(m[0], m[1], m[2]);
  const sy = Math.hypot(m[4], m[5], m[6]);
  const sz = Math.hypot(m[8], m[9], m[10]);
  return Math.max(sx, sy, sz, 1e-6);
}

function geodeticToEcef(lonRad: number, latRad: number, heightMeters: number): [number, number, number] {
  const cosLat = Math.cos(latRad);
  const sinLat = Math.sin(latRad);
  const cosLon = Math.cos(lonRad);
  const sinLon = Math.sin(lonRad);
  const primeVerticalRadius =
    WGS84_SEMI_MAJOR_AXIS / Math.sqrt(1 - WGS84_ECCENTRICITY_SQ * sinLat * sinLat);
  const x = (primeVerticalRadius + heightMeters) * cosLat * cosLon;
  const y = (primeVerticalRadius + heightMeters) * cosLat * sinLon;
  const z = (primeVerticalRadius * (1 - WGS84_ECCENTRICITY_SQ) + heightMeters) * sinLat;
  return [x, y, z];
}

const LOCAL_EDITOR_ASSET_URL_PREFIX = 'editor-asset://local/';
const DEV_EDITOR_ASSET_URL_MARKER = '/__editor_asset__/';

/** 归一化相对路径段并拒绝 `..` 逃逸出基目录，用于本地 editor-asset tileset 相对子瓦片解析。 */
function normalizeSafeRelativeSegments(rawRelative: string): string[] | null {
  const withoutQuery = rawRelative.split(/[?#]/, 1)[0];
  if (!withoutQuery || /^(?:[a-z][a-z\d+.-]*:|\/|\\)/i.test(withoutQuery)) return null;
  const out: string[] = [];
  for (const segment of withoutQuery.split(/[\\/]+/)) {
    if (!segment || segment === '.') continue;
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      return null;
    }
    if (decoded === '..' || decoded.includes('..') || decoded.includes('/') || decoded.includes('\\')) {
      return null;
    }
    out.push(decoded);
  }
  return out.length > 0 ? out : null;
}

/**
 * 解析 3D Tiles 子内容 URI：
 * - 完整支持桌面端 `editor-asset://local/<encodedFullPath>` 与开发代理 `/__editor_asset__/<encodedFullPath>`，
 *   按编码前的真实父目录安全拼接相对子瓦片（禁止 `..` 目录穿越）；
 * - 对单 `/` 开头的站内相对子瓦片自动补齐发布态反代子路径前缀（防重复拼接）；
 * - 普通 HTTP(S)/相对路径按标准 WHATWG URL 解析（含根相对 `baseUrl`）。
 */
export function resolveTilesetChildUrl(
  uri: string,
  baseUrl: string,
  pageBaseUrl?: string,
): string {
  const trimmedUri = uri.trim();
  if (/^(?:https?:|file:|editor-asset:|blob:|data:)/i.test(trimmedUri)) {
    return trimmedUri;
  }
  if (
    trimmedUri.startsWith('/')
    && !trimmedUri.startsWith('//')
    && !trimmedUri.startsWith(DEV_EDITOR_ASSET_URL_MARKER)
  ) {
    if (/^https?:\/\//i.test(baseUrl)) {
      const effectivePath = isSameOriginAsGisPage(baseUrl, pageBaseUrl)
        ? applyGisDeploymentMountPrefix(trimmedUri, pageBaseUrl)
        : trimmedUri;
      try {
        return new URL(effectivePath, baseUrl).href;
      } catch {
        return effectivePath;
      }
    }
    return applyGisDeploymentMountPrefix(trimmedUri, pageBaseUrl);
  }
  if (baseUrl) {
    const queryHashIdx = trimmedUri.search(/[?#]/);
    const suffix = queryHashIdx >= 0 ? trimmedUri.slice(queryHashIdx) : '';

    if (baseUrl.startsWith(LOCAL_EDITOR_ASSET_URL_PREFIX)) {
      const segments = normalizeSafeRelativeSegments(trimmedUri);
      if (!segments) return trimmedUri;
      try {
        const parsedBase = new URL(baseUrl);
        const decodedBase = decodeURIComponent(parsedBase.pathname.slice(1));
        const sep = decodedBase.includes('\\') ? '\\' : '/';
        const lastSep = Math.max(decodedBase.lastIndexOf('\\'), decodedBase.lastIndexOf('/'));
        if (lastSep >= 0) {
          const baseDir = decodedBase.slice(0, lastSep);
          const joined = `${baseDir}${sep}${segments.join(sep)}`;
          return `${LOCAL_EDITOR_ASSET_URL_PREFIX}${encodeURIComponent(joined)}${suffix}`;
        }
      } catch { /* fall through */ }
    }

    const devMarkerIdx = baseUrl.indexOf(DEV_EDITOR_ASSET_URL_MARKER);
    if (devMarkerIdx >= 0) {
      const segments = normalizeSafeRelativeSegments(trimmedUri);
      if (!segments) return trimmedUri;
      try {
        const prefix = baseUrl.slice(0, devMarkerIdx + DEV_EDITOR_ASSET_URL_MARKER.length);
        const encodedPart = baseUrl.slice(devMarkerIdx + DEV_EDITOR_ASSET_URL_MARKER.length).split(/[?#]/, 1)[0];
        const decodedBase = decodeURIComponent(encodedPart);
        const sep = decodedBase.includes('\\') ? '\\' : '/';
        const lastSep = Math.max(decodedBase.lastIndexOf('\\'), decodedBase.lastIndexOf('/'));
        if (lastSep >= 0) {
          const baseDir = decodedBase.slice(0, lastSep);
          const joined = `${baseDir}${sep}${segments.join(sep)}`;
          return `${prefix}${encodeURIComponent(joined)}${suffix}`;
        }
      } catch { /* fall through */ }
    }

    if (baseUrl.startsWith('/') && !baseUrl.startsWith('//')) {
      try {
        const resolved = new URL(trimmedUri, `http://placeholder.local${baseUrl}`);
        return `${resolved.pathname}${resolved.search}${resolved.hash}`;
      } catch { /* fall through */ }
    }

    try {
      return new URL(trimmedUri, baseUrl).href;
    } catch {
      const baseQueryHashIdx = baseUrl.search(/[?#]/);
      const baseWithoutQuery = baseQueryHashIdx >= 0 ? baseUrl.slice(0, baseQueryHashIdx) : baseUrl;
      const trimmedBase = baseWithoutQuery.replace(/[^/\\]+$/, '');
      const cleanUri = trimmedUri.replace(/^\/+/, '');
      return `${trimmedBase}${cleanUri}`;
    }
  }
  return trimmedUri;
}

function resolveTileUrl(uri: string, baseUrl: string, pageBaseUrl?: string): string {
  return resolveTilesetChildUrl(uri, baseUrl, pageBaseUrl);
}

function extractRawVolumeCenter(
  volume: Tileset3DBoundingVolumeJson,
  worldTransform: Mat4Array,
): [number, number, number] {
  if (volume.box && volume.box.length >= 12) {
    return transformPointColMajor(worldTransform, volume.box[0], volume.box[1], volume.box[2]);
  }
  if (volume.sphere && volume.sphere.length >= 4) {
    return transformPointColMajor(worldTransform, volume.sphere[0], volume.sphere[1], volume.sphere[2]);
  }
  if (volume.region && volume.region.length >= 6) {
    const [west, south, east, north, minH, maxH] = volume.region;
    return geodeticToEcef((west + east) * 0.5, (south + north) * 0.5, (minH + maxH) * 0.5);
  }
  return [0, 0, 0];
}

function computeDistanceToBoundingVolume(
  volume: ParsedWorldBoundingVolume,
  point: Vector3,
): number {
  if (volume.kind === 'sphere') {
    return Math.max(0, Vector3.Distance(point, volume.center) - volume.radius);
  }
  const dx = point.x - volume.center.x;
  const dy = point.y - volume.center.y;
  const dz = point.z - volume.center.z;

  // 精确投影至 OBB 三条半轴求到表面的最短距离
  let closestX = volume.center.x;
  let closestY = volume.center.y;
  let closestZ = volume.center.z;
  for (let i = 0; i < 3; i += 1) {
    const axis = volume.halfAxes[i];
    const lenSq = axis.x * axis.x + axis.y * axis.y + axis.z * axis.z;
    if (lenSq <= 1e-12) continue;
    let proj = (dx * axis.x + dy * axis.y + dz * axis.z) / lenSq;
    if (proj < -1) proj = -1;
    else if (proj > 1) proj = 1;
    closestX += axis.x * proj;
    closestY += axis.y * proj;
    closestZ += axis.z * proj;
  }
  return Math.hypot(point.x - closestX, point.y - closestY, point.z - closestZ);
}

function isBoundingVolumeInFrustum(
  volume: ParsedWorldBoundingVolume,
  planes: readonly Plane[],
): boolean {
  const cx = volume.center.x;
  const cy = volume.center.y;
  const cz = volume.center.z;

  if (volume.kind === 'sphere') {
    const r = volume.radius;
    for (let i = 0; i < planes.length; i += 1) {
      const p = planes[i];
      const dist = p.normal.x * cx + p.normal.y * cy + p.normal.z * cz + p.d;
      if (dist < -r) return false;
    }
    return true;
  }

  const [hx, hy, hz] = volume.halfAxes;
  for (let i = 0; i < planes.length; i += 1) {
    const p = planes[i];
    const nx = p.normal.x;
    const ny = p.normal.y;
    const nz = p.normal.z;
    const effectiveRadius =
      Math.abs(nx * hx.x + ny * hx.y + nz * hx.z)
      + Math.abs(nx * hy.x + ny * hy.y + nz * hy.z)
      + Math.abs(nx * hz.x + ny * hz.y + nz * hz.z);
    const dist = nx * cx + ny * cy + nz * cz + p.d;
    if (dist < -effectiveRadius) return false;
  }
  return true;
}

function estimateLoadedTileBytes(result: LoadedTileContentResult): number {
  if (typeof result.estimatedBytes === 'number' && Number.isFinite(result.estimatedBytes) && result.estimatedBytes >= 0) {
    return Math.round(result.estimatedBytes);
  }
  let bytes = 0;
  if (result.meshes) {
    for (const mesh of result.meshes) {
      if (!mesh || mesh.isDisposed()) continue;
      const verts = typeof mesh.getTotalVertices === 'function' ? mesh.getTotalVertices() : 0;
      const indices = typeof mesh.getTotalIndices === 'function' ? mesh.getTotalIndices() : 0;
      bytes += verts * 32 + indices * 4;
    }
  }
  if (result.textures) {
    for (const texture of result.textures) {
      if (!texture) continue;
      const size = typeof texture.getSize === 'function' ? texture.getSize() : { width: 0, height: 0 };
      if (size.width > 0 && size.height > 0) {
        bytes += size.width * size.height * 4;
      }
    }
  }
  return bytes > 0 ? bytes : DEFAULT_FALLBACK_TILE_BYTES;
}

/**
 * 引用计数资源追踪器（借鉴 3DTilesRendererJS resourceTracker）：
 * 追踪每个瓦片关联的网格、几何、材质、纹理与容器，确保多瓦片共享资源不被误删、
 * 淘汰或整树 dispose 时 100% 精确释放无内存泄漏。
 */
class TileResourceTracker {
  private readonly refCounts = new Map<DisposableLike, number>();
  private readonly tileRecords = new Map<string, TileTrackedResources>();
  private disposedCount = 0;

  trackTile(tileId: string, tileNode: TransformNode | null, content: LoadedTileContentResult): void {
    this.releaseTile(tileId);
    const disposables = new Set<DisposableLike>();

    const register = (resource: unknown): void => {
      if (!resource || typeof resource !== 'object') return;
      const candidate = resource as Partial<DisposableLike>;
      if (typeof candidate.dispose !== 'function') return;
      if (disposables.has(candidate as DisposableLike)) return;
      disposables.add(candidate as DisposableLike);
      this.refCounts.set(
        candidate as DisposableLike,
        (this.refCounts.get(candidate as DisposableLike) ?? 0) + 1,
      );
    };

    if (!content.assetContainer) {
      if (content.meshes) {
        for (const mesh of content.meshes) {
          register(mesh);
          const meshWithGeometry = mesh as AbstractMesh & { geometry?: DisposableLike | null };
          if (meshWithGeometry.geometry) {
            register(meshWithGeometry.geometry);
          }
        }
      }
      if (content.materials) {
        for (const mat of content.materials) register(mat);
      }
      if (content.textures) {
        for (const tex of content.textures) register(tex);
      }
      if (content.rootNodes) {
        for (const node of content.rootNodes) register(node);
      }
    }

    this.tileRecords.set(tileId, {
      disposables,
      customDispose: content.dispose,
      assetContainer: content.assetContainer,
      tileNode,
    });
  }

  releaseTile(tileId: string): number {
    const record = this.tileRecords.get(tileId);
    if (!record) return 0;
    this.tileRecords.delete(tileId);

    let releasedNow = 0;
    if (record.assetContainer) {
      try {
        for (const rootNode of record.assetContainer.rootNodes) {
          if (record.tileNode && rootNode.parent === record.tileNode) {
            rootNode.parent = null;
          }
        }
        record.assetContainer.removeAllFromScene();
        record.assetContainer.dispose();
        releasedNow += 1;
      } catch { /* 容器销毁异常按最佳努力继续清理 */ }
    }

    for (const resource of record.disposables) {
      const nextCount = (this.refCounts.get(resource) ?? 1) - 1;
      if (nextCount <= 0) {
        this.refCounts.delete(resource);
        try {
          if (!resource.isDisposed?.()) {
            resource.dispose();
            releasedNow += 1;
          }
        } catch { /* 单个资源释放失败不阻断其余资源清理 */ }
      } else {
        this.refCounts.set(resource, nextCount);
      }
    }

    if (record.customDispose) {
      try {
        record.customDispose();
        releasedNow += 1;
      } catch { /* 自定义释放钩子异常保护 */ }
    }

    if (record.tileNode && !record.tileNode.isDisposed()) {
      try {
        record.tileNode.dispose(false, false);
      } catch { /* 瓦片局部根节点释放异常保护 */ }
    }

    this.disposedCount += releasedNow;
    return releasedNow;
  }

  releaseAll(): number {
    let total = 0;
    for (const tileId of [...this.tileRecords.keys()]) {
      total += this.releaseTile(tileId);
    }
    this.refCounts.clear();
    return total;
  }

  getDisposedResourceCount(): number {
    return this.disposedCount;
  }
}

/**
 * 基于估算字节数与瓦片数量的 LRU 缓存（借鉴 CesiumJS cacheBytes + 3DTilesRendererJS LRUCache）：
 * 保护当前帧活跃/垫底瓦片不被误淘汰，按最久未使用顺序精准释放非活跃瓦片显存。
 */
class TileLruCache {
  /** 利用 JS Map 插入顺序维护 LRU：头部为最久未使用，尾部为最近访问。 */
  private readonly entries = new Map<string, { tile: TileNode; bytes: number }>();
  private totalBytes = 0;

  get size(): number {
    return this.entries.size;
  }

  get cachedBytes(): number {
    return this.totalBytes;
  }

  put(tile: TileNode, bytes: number): void {
    const existing = this.entries.get(tile.id);
    if (existing) {
      this.totalBytes -= existing.bytes;
      this.entries.delete(tile.id);
    }
    const normalized = Math.max(0, Math.round(bytes));
    this.entries.set(tile.id, { tile, bytes: normalized });
    this.totalBytes += normalized;
  }

  touch(tileId: string): void {
    const existing = this.entries.get(tileId);
    if (!existing) return;
    this.entries.delete(tileId);
    this.entries.set(tileId, existing);
  }

  delete(tileId: string): boolean {
    const existing = this.entries.get(tileId);
    if (!existing) return false;
    this.entries.delete(tileId);
    this.totalBytes -= existing.bytes;
    return true;
  }

  evictUnused(
    activeFrameId: number,
    maxBytes: number,
    maxTiles: number,
    onEvict: (tile: TileNode) => void,
  ): number {
    let evicted = 0;
    if (this.totalBytes <= maxBytes && this.entries.size <= maxTiles) {
      return 0;
    }
    for (const [tileId, entry] of [...this.entries.entries()]) {
      if (this.totalBytes <= maxBytes && this.entries.size <= maxTiles) {
        break;
      }
      if (entry.tile.lastUsedFrame === activeFrameId) {
        continue;
      }
      this.entries.delete(tileId);
      this.totalBytes -= entry.bytes;
      onEvict(entry.tile);
      evicted += 1;
    }
    return evicted;
  }

  clear(): void {
    this.entries.clear();
    this.totalBytes = 0;
  }
}

const UNSUPPORTED_TILE_FORMAT_PATTERN = /\.(i3dm|pnts|cmpt)(?:$|[?#])/i;

/** 检测二进制字节流是否为 GLB 且为旧版 glTF 1.0（常含 CESIUM_RTC，Babylon 仅支持 glTF 2.0）。 */
export function detectGlbVersion(bytes: Uint8Array): number | null {
  if (bytes.byteLength < 8) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint32(0, true);
  if (magic !== 0x46546c67) return null;
  return view.getUint32(4, true);
}

/** 从瓦片 URL 路径推导 Babylon SceneLoader 插件扩展名，带 query 或无后缀时默认 '.glb'。 */
export function resolveTilesetContentPluginExtension(resolvedUrl: string): '.glb' | '.gltf' {
  const queryHashIdx = resolvedUrl.search(/[?#]/);
  const pathPart = (queryHashIdx >= 0 ? resolvedUrl.slice(0, queryHashIdx) : resolvedUrl).toLowerCase();
  if (pathPart.endsWith('.gltf')) return '.gltf';
  return '.glb';
}

async function defaultLoadGlbTileContent(context: TileContentLoadContext): Promise<LoadedTileContentResult> {
  const unsupportedMatch = UNSUPPORTED_TILE_FORMAT_PATTERN.exec(context.resolvedUrl);
  if (unsupportedMatch) {
    throw new Error(
      `暂不支持的 3D Tiles 瓦片格式（.${unsupportedMatch[1].toLowerCase()}），当前仅支持 .b3dm、.glb 与 .gltf。`,
    );
  }

  const [{ SceneLoader }] = await Promise.all([
    import('@babylonjs/core/Loading/sceneLoader.js'),
    import('../babylonGltfLoader.ts'),
  ]);
  if (context.signal.aborted || context.scene.isDisposed) {
    throw new DOMException('Tile content load aborted', 'AbortError');
  }

  const isB3dmUrl = /\.b3dm(?:$|[?#])/i.test(context.resolvedUrl);
  let container: AssetContainer;
  let parsedRtcCenter: readonly [number, number, number] | null = null;

  if (isB3dmUrl) {
    const response = await fetch(context.resolvedUrl, { signal: context.signal });
    if (!response.ok) {
      throw new Error(`加载 B3DM 瓦片失败（HTTP ${response.status}）：${context.resolvedUrl}`);
    }
    const rawBuffer = await response.arrayBuffer();
    if (context.signal.aborted || context.scene.isDisposed) {
      throw new DOMException('Tile content load aborted', 'AbortError');
    }
    let glbBytes: Uint8Array;
    if (isB3dmBuffer(rawBuffer)) {
      const parsed = parseB3dm(rawBuffer);
      glbBytes = parsed.glbBytes;
      parsedRtcCenter = parsed.rtcCenter;
    } else {
      glbBytes = new Uint8Array(rawBuffer);
    }

    const glbVersion = detectGlbVersion(glbBytes);
    if (glbVersion === 1) {
      throw new Error(
        `该 B3DM 瓦片内嵌旧版 glTF 1.0（可能含 CESIUM_RTC 扩展），当前渲染器需要 glTF 2.0，请使用 3d-tiles-tools 升级后加载：${context.uri}`,
      );
    }

    // 拷贝为 byteOffset=0 的独立 Uint8Array 直接交给 Babylon glTF Loader，避免 Blob URL 二次拉取、CSP 限制及 subarray 偏移风险
    const ownedCopy = new Uint8Array(glbBytes.byteLength);
    ownedCopy.set(glbBytes);
    container = await SceneLoader.LoadAssetContainerAsync('', ownedCopy, context.scene, undefined, '.glb');
  } else {
    const queryHashIdx = context.resolvedUrl.search(/[?#]/);
    const pathPart = queryHashIdx >= 0 ? context.resolvedUrl.slice(0, queryHashIdx) : context.resolvedUrl;
    const lastSlash = Math.max(pathPart.lastIndexOf('/'), pathPart.lastIndexOf('\\'));
    const rootUrl = lastSlash >= 0 ? context.resolvedUrl.slice(0, lastSlash + 1) : '';
    const fileName = lastSlash >= 0 ? context.resolvedUrl.slice(lastSlash + 1) : context.resolvedUrl;
    const pluginExtension = resolveTilesetContentPluginExtension(context.resolvedUrl);
    container = await SceneLoader.LoadAssetContainerAsync(
      rootUrl,
      fileName,
      context.scene,
      undefined,
      pluginExtension,
    );
  }

  if (context.signal.aborted || context.scene.isDisposed) {
    container.dispose();
    throw new DOMException('Tile content load aborted', 'AbortError');
  }
  const hasBabylonGltfRoot = container.rootNodes.some((node) => node.name === '__root__');
  if (context.applyTileContentTransform) {
    context.applyTileContentTransform({
      rtcCenter: parsedRtcCenter,
      babylonGltfRootApplied: hasBabylonGltfRoot,
    });
  } else if (parsedRtcCenter && context.resolveRtcOffset) {
    const localPos = context.resolveRtcOffset(parsedRtcCenter);
    context.parentNode.position.copyFrom(localPos);
  }
  container.addAllToScene();
  for (const rootNode of container.rootNodes) {
    if ('parent' in rootNode) {
      (rootNode as TransformNode).parent = context.parentNode;
    }
  }
  return {
    assetContainer: container,
    meshes: container.meshes,
    materials: container.materials,
    textures: container.textures,
  };
}

async function defaultFetchTilesetJson(url: string, signal: AbortSignal): Promise<Tileset3DJson> {
  const response = await fetch(url, { signal });
  if (!response.ok) {
    throw new Error(`加载 tileset.json 失败（HTTP ${response.status}）：${url}`);
  }
  return (await response.json()) as Tileset3DJson;
}

/**
 * 纯 TypeScript 零外依赖 OGC 3D Tiles 1.1 左手系隔离流式加载控制器（默认关闭，不写入场景文件）。
 * - 严格隔离左手坐标系：通过独立根 TransformNode 与 Float64 RTC + 正交右手→左手变换，
 *   绝不修改 scene.useRightHandedSystem，100% 保护旧左手系工厂、漫游与 CAD 坐标；
 * - 完整支持 tileset.json（box / sphere / region、ADD / REPLACE、嵌套外部子 tileset、.glb/.gltf）；
 * - 内置标准 SSE 屏幕空间误差遍历 + Cesium 风格 skipLevelOfDetail 跳跃细化；
 * - 内置 PriorityQueue + maxConcurrentRequests + AbortSignal 取消过期请求；
 * - 内置基于估算字节数的 LRUCache + resourceTracker 精确资源释放追踪，零泄漏。
 */
export class ExternalTileset3DController {
  private maxScreenSpaceError: number;
  private readonly skipLevelOfDetail: boolean;
  private readonly baseScreenSpaceError: number;
  private readonly skipScreenSpaceErrorFactor: number;
  private readonly skipLevels: number;
  private readonly maxConcurrentRequests: number;
  private maxCacheBytes: number;
  private readonly maxCachedTiles: number;
  private readonly sourceUpAxis: Tileset3DSourceUpAxis;
  private readonly explicitRtcCenter: Tileset3DVector3Like | null;
  private readonly autoComputeRtcCenter: boolean;
  private readonly worldOffset: Tileset3DVector3Like;
  private readonly unitScale: number;
  private readonly externalRootMatrix: readonly number[] | null;
  private readonly onTileContentLoaded?: ExternalTileset3DOptions['onTileContentLoaded'];
  private readonly loadTileContent: TileContentLoader;
  private readonly fetchTilesetJson: TilesetJsonFetcher;
  private readonly pageBaseUrl?: string;
  private readonly platformBaseUrl?: string;
  private opacity = 1;
  private readonly baseMaterialAlphas = new WeakMap<Material, number>();

  private readonly rootNode: TransformNode;
  private readonly initialSceneRightHanded: boolean;
  private readonly frustumPlanes: Plane[] = Array.from({ length: 6 }, () => new Plane(0, 0, 0, 0));
  private readonly tmpViewProj = new Matrix();
  private readonly resourceTracker = new TileResourceTracker();
  private readonly lruCache = new TileLruCache();
  private readonly allTiles = new Map<string, TileNode>();
  private readonly pendingQueue = new Map<string, PriorityQueueEntry>();
  private readonly activeDownloads = new Map<string, PriorityQueueEntry>();

  private rootTile: TileNode | null = null;
  private resolvedRtcCenter: Tileset3DVector3Like = { x: 0, y: 0, z: 0 };
  private tilesetGltfUpAxis: 'X' | 'Y' | 'Z' = 'Y';
  private enabled = false;
  private needsTraverse = false;
  private frameId = 0;
  private nextTileSeq = 0;
  private visibleTileCount = 0;
  private abortedRequestCount = 0;
  private skippedIntermediateTilesCount = 0;
  private evictedTileCount = 0;
  private failedTileCount = 0;
  private rootLoadController: AbortController | null = null;
  private disposed = false;

  constructor(
    private readonly scene: Scene,
    options: ExternalTileset3DOptions = {},
  ) {
    this.maxScreenSpaceError = Math.max(0.5, options.maxScreenSpaceError ?? 16);
    this.skipLevelOfDetail = options.skipLevelOfDetail ?? true;
    this.baseScreenSpaceError = Math.max(this.maxScreenSpaceError, options.baseScreenSpaceError ?? 1024);
    this.skipScreenSpaceErrorFactor = Math.max(2, options.skipScreenSpaceErrorFactor ?? 16);
    this.skipLevels = Math.max(1, Math.floor(options.skipLevels ?? 1));
    this.maxConcurrentRequests = Math.max(1, Math.floor(options.maxConcurrentRequests ?? 6));
    this.maxCacheBytes = Math.max(1024, Math.floor(options.maxCacheBytes ?? 256 * 1024 * 1024));
    this.maxCachedTiles = Math.max(1, Math.floor(options.maxCachedTiles ?? 512));
    this.sourceUpAxis = options.sourceUpAxis ?? 'z-up';
    this.explicitRtcCenter = options.rtcCenter ?? null;
    if (this.explicitRtcCenter) {
      this.resolvedRtcCenter = { ...this.explicitRtcCenter };
    }
    this.autoComputeRtcCenter = options.autoComputeRtcCenter ?? true;
    this.worldOffset = options.worldOffset ?? { x: 0, y: 0, z: 0 };
    this.unitScale = Number.isFinite(options.unitScale) && (options.unitScale ?? 1) > 0
      ? (options.unitScale ?? 1)
      : 1;
    this.externalRootMatrix =
      options.externalRootMatrix && options.externalRootMatrix.length === 16
        ? [...options.externalRootMatrix]
        : null;
    this.onTileContentLoaded = options.onTileContentLoaded;
    this.loadTileContent = options.loadTileContent ?? defaultLoadGlbTileContent;
    this.fetchTilesetJson = options.fetchTilesetJson ?? defaultFetchTilesetJson;
    this.pageBaseUrl = options.pageBaseUrl;
    this.platformBaseUrl = options.platformBaseUrl;

    this.initialSceneRightHanded = Boolean(this.scene.useRightHandedSystem);
    this.rootNode = new TransformNode(
      options.name ?? '__zendingExternalTileset3DRoot',
      this.scene,
    );
    this.rootNode.position.set(this.worldOffset.x, this.worldOffset.y, this.worldOffset.z);
    this.rootNode.scaling.set(this.unitScale, this.unitScale, this.unitScale);
    this.syncRootNodeMetadata();
  }

  /** 获取隔离的 3D Tiles 独立根 TransformNode（左手系场景内隔离承载）。 */
  getRootNode(): TransformNode {
    return this.rootNode;
  }

  /**
   * 获取已加载根瓦片在世界坐标系中的包围球（含父级 wrapperNode 平移/旋转/缩放）。
   * 尚未加载完成时返回 null，供大视距相机自适应与「一键聚焦」使用。
   */
  getRootBoundingSphere(): { readonly center: Vector3; readonly radius: number } | null {
    if (!this.rootTile || this.disposed) return null;
    const localCenter = this.rootTile.boundingVolume.center;
    const localRadius = this.rootTile.boundingVolume.boundingRadius;
    const parent = this.rootNode.parent as TransformNode | null;
    if (!parent) {
      return {
        center: localCenter.clone(),
        radius: Math.max(0, localRadius),
      };
    }
    const parentWorld = parent.computeWorldMatrix(true);
    const worldCenter = Vector3.TransformCoordinates(localCenter, parentWorld);
    const scaling = new Vector3();
    let maxScale = 1;
    if (parentWorld.decompose(scaling)) {
      maxScale = Math.max(Math.abs(scaling.x), Math.abs(scaling.y), Math.abs(scaling.z));
      if (!Number.isFinite(maxScale) || maxScale <= 0) maxScale = 1;
    }
    return {
      center: worldCenter,
      radius: Math.max(0, localRadius * maxScale),
    };
  }

  /** 动态热更新 SSE 阈值与显存缓存上限，零销毁重下全部瓦片。 */
  updateStreamingOptions(patch: {
    readonly maxScreenSpaceError?: number;
    readonly maxCacheBytes?: number;
  }): void {
    if (this.disposed) return;
    let changed = false;
    if (typeof patch.maxScreenSpaceError === 'number' && Number.isFinite(patch.maxScreenSpaceError)) {
      const nextSse = Math.max(0.5, patch.maxScreenSpaceError);
      if (Math.abs(nextSse - this.maxScreenSpaceError) > 1e-4) {
        this.maxScreenSpaceError = nextSse;
        changed = true;
      }
    }
    if (typeof patch.maxCacheBytes === 'number' && Number.isFinite(patch.maxCacheBytes)) {
      const nextBytes = Math.max(1024, Math.floor(patch.maxCacheBytes));
      if (nextBytes !== this.maxCacheBytes) {
        this.maxCacheBytes = nextBytes;
        this.evictedTileCount += this.lruCache.evictUnused(
          this.frameId,
          this.maxCacheBytes,
          this.maxCachedTiles,
          (tile) => this.evictTileResources(tile),
        );
        changed = true;
      }
    }
    if (changed) {
      this.needsTraverse = true;
    }
  }

  /** 重置所有已失败子瓦片状态并重新参与遍历下载。 */
  retryFailedTiles(): number {
    if (this.disposed) return 0;
    let resetCount = 0;
    for (const tile of this.allTiles.values()) {
      if (tile.state === 'failed') {
        tile.state = 'unloaded';
        tile.skippedRecorded = false;
        resetCount += 1;
      }
    }
    this.failedTileCount = 0;
    if (resetCount > 0) {
      this.needsTraverse = true;
    }
    return resetCount;
  }

  /** 动态设置已加载及后续加载瓦片材质的不透明度（0.05..1，原地生效不重下）。 */
  setOpacity(opacity: number): void {
    const clamped = Number.isFinite(opacity) ? Math.max(0.05, Math.min(1, opacity)) : 1;
    if (Math.abs(clamped - this.opacity) < 1e-4) return;
    this.opacity = clamped;
    for (const tile of this.allTiles.values()) {
      if (tile.loadedContent) {
        this.applyOpacityToLoadedContent(tile.loadedContent);
      }
    }
  }

  private applyOpacityToLoadedContent(content: LoadedTileContentResult): void {
    const materials = new Set<Material>();
    if (content.materials) {
      for (const mat of content.materials) {
        if (mat) materials.add(mat);
      }
    }
    if (content.meshes) {
      for (const mesh of content.meshes) {
        if (mesh?.material) materials.add(mesh.material);
      }
    }
    for (const mat of materials) {
      if (!this.baseMaterialAlphas.has(mat)) {
        this.baseMaterialAlphas.set(mat, Number.isFinite(mat.alpha) ? mat.alpha : 1);
      }
      const baseAlpha = this.baseMaterialAlphas.get(mat) ?? 1;
      mat.alpha = baseAlpha * this.opacity;
    }
  }

  /**
   * 返回标准右手系（Z-up 或 Y-up）→ 左手系 Y-up + RTC + 米制缩放偏移的 4×4 局部根变换矩阵（行向量右乘约定）。
   * 行列式为 -unitScale^3，无全局翻转 scene.useRightHandedSystem。
   */
  getRootCoordinateTransformMatrix(): Matrix {
    const s = this.unitScale;
    const rx = this.resolvedRtcCenter.x;
    const ry = this.resolvedRtcCenter.y;
    const rz = this.resolvedRtcCenter.z;
    const ox = this.worldOffset.x;
    const oy = this.worldOffset.y;
    const oz = this.worldOffset.z;

    if (this.externalRootMatrix) {
      const m = this.externalRootMatrix;
      const tx = -(rx * m[0] + ry * m[4] + rz * m[8]) * s + ox;
      const ty = -(rx * m[1] + ry * m[5] + rz * m[9]) * s + oy;
      const tz = -(rx * m[2] + ry * m[6] + rz * m[10]) * s + oz;
      return Matrix.FromValues(
        m[0] * s, m[1] * s, m[2] * s, 0,
        m[4] * s, m[5] * s, m[6] * s, 0,
        m[8] * s, m[9] * s, m[10] * s, 0,
        tx, ty, tz, 1,
      );
    }

    if (this.sourceUpAxis === 'z-up') {
      // (x, y, z) -> ((x - rx)*s + ox, (z - rz)*s + oy, (y - ry)*s + oz)
      return Matrix.FromValues(
        s, 0, 0, 0,
        0, 0, s, 0,
        0, s, 0, 0,
        -rx * s + ox, -rz * s + oy, -ry * s + oz, 1,
      );
    }
    // sourceUpAxis === 'y-up': (x, y, z) -> ((x - rx)*s + ox, (y - ry)*s + oy, -(z - rz)*s + oz)
    return Matrix.FromValues(
      s, 0, 0, 0,
      0, s, 0, 0,
      0, 0, -s, 0,
      -rx * s + ox, -ry * s + oy, rz * s + oz, 1,
    );
  }

  /** 将 OGC 3D Tiles 右手系坐标点（Float64 RTC 降精度后）转换为当前左手系场景米制坐标。 */
  convertTilesPointToScenePoint(point: Tileset3DVector3Like): Vector3 {
    const dx = point.x - this.resolvedRtcCenter.x;
    const dy = point.y - this.resolvedRtcCenter.y;
    const dz = point.z - this.resolvedRtcCenter.z;
    if (this.externalRootMatrix) {
      const m = this.externalRootMatrix;
      return new Vector3(
        (dx * m[0] + dy * m[4] + dz * m[8]) * this.unitScale + this.worldOffset.x,
        (dx * m[1] + dy * m[5] + dz * m[9]) * this.unitScale + this.worldOffset.y,
        (dx * m[2] + dy * m[6] + dz * m[10]) * this.unitScale + this.worldOffset.z,
      );
    }
    const lx = dx * this.unitScale;
    const ly = dy * this.unitScale;
    const lz = dz * this.unitScale;
    if (this.sourceUpAxis === 'z-up') {
      return new Vector3(
        lx + this.worldOffset.x,
        lz + this.worldOffset.y,
        ly + this.worldOffset.z,
      );
    }
    return new Vector3(
      lx + this.worldOffset.x,
      ly + this.worldOffset.y,
      -lz + this.worldOffset.z,
    );
  }

  /** 将 OGC 3D Tiles 右手系方向/半轴向量转换为当前左手系场景米制方向向量。 */
  convertTilesDirectionToSceneDirection(dir: Tileset3DVector3Like): Vector3 {
    if (this.externalRootMatrix) {
      const m = this.externalRootMatrix;
      return new Vector3(
        (dir.x * m[0] + dir.y * m[4] + dir.z * m[8]) * this.unitScale,
        (dir.x * m[1] + dir.y * m[5] + dir.z * m[9]) * this.unitScale,
        (dir.x * m[2] + dir.y * m[6] + dir.z * m[10]) * this.unitScale,
      );
    }
    const lx = dir.x * this.unitScale;
    const ly = dir.y * this.unitScale;
    const lz = dir.z * this.unitScale;
    if (this.sourceUpAxis === 'z-up') {
      return new Vector3(lx, lz, ly);
    }
    return new Vector3(lx, ly, -lz);
  }

  /** 开启或关闭流式加载与显示（默认关闭，不写 .scene.json）。 */
  setEnabled(enabled: boolean): void {
    if (this.disposed) return;
    this.enabled = Boolean(enabled);
    this.rootNode.setEnabled(this.enabled);
    if (this.enabled) {
      this.needsTraverse = true;
    } else {
      this.needsTraverse = false;
      this.abortAllPendingDownloads();
      this.setAllLoadedTilesVisible(false);
      this.visibleTileCount = 0;
    }
  }

  /** 是否存在刚加载完成的瓦片或刚展开的子 tileset 需要下一帧执行遍历刷新。 */
  hasPendingTraverse(): boolean {
    return this.needsTraverse;
  }

  /** 从 URL 拉取并解析 OGC 3D Tiles 1.1 tileset.json。 */
  async loadTilesetFromUrl(url: string): Promise<void> {
    if (this.disposed) return;
    this.rootLoadController?.abort();
    const controller = new AbortController();
    this.rootLoadController = controller;
    const effectiveUrl = resolveGisRuntimeUrl(url, this.pageBaseUrl, this.platformBaseUrl);
    try {
      const json = await this.fetchTilesetJson(effectiveUrl, controller.signal);
      if (this.disposed || controller.signal.aborted) return;
      this.loadTilesetFromJson(json, effectiveUrl);
    } finally {
      if (this.rootLoadController === controller) {
        this.rootLoadController = null;
      }
    }
  }

  /** 直接解析内存中的 OGC 3D Tiles 1.1 tileset.json，建立左手系隔离瓦片树。 */
  loadTilesetFromJson(json: Tileset3DJson, baseUrl = ''): void {
    if (this.disposed) return;
    if (!json?.root?.boundingVolume) {
      throw new Error('无效的 3D Tiles tileset.json：缺少 root.boundingVolume。');
    }
    this.resetLoadedTree();

    const rawUpAxis = json.asset?.gltfUpAxis;
    this.tilesetGltfUpAxis = rawUpAxis === 'X' || rawUpAxis === 'Z' || rawUpAxis === 'Y'
      ? rawUpAxis
      : 'Y';

    const rootTransform = json.root.transform && json.root.transform.length === 16
      ? [...json.root.transform]
      : IDENTITY_MAT4;

    if (this.explicitRtcCenter) {
      this.resolvedRtcCenter = { ...this.explicitRtcCenter };
    } else if (this.autoComputeRtcCenter) {
      const [cx, cy, cz] = extractRawVolumeCenter(json.root.boundingVolume, rootTransform);
      const isRegion = Boolean(json.root.boundingVolume.region);
      if (isRegion || Math.hypot(cx, cy, cz) > AUTO_RTC_DISTANCE_THRESHOLD_METERS) {
        this.resolvedRtcCenter = { x: cx, y: cy, z: cz };
      } else {
        this.resolvedRtcCenter = { x: 0, y: 0, z: 0 };
      }
    } else {
      this.resolvedRtcCenter = { x: 0, y: 0, z: 0 };
    }

    const normalizedBaseUrl = baseUrl ? resolveGisRuntimeUrl(baseUrl, this.pageBaseUrl, this.platformBaseUrl) : '';
    this.syncRootNodeMetadata();
    this.rootTile = this.buildTileNode(
      json.root,
      null,
      0,
      IDENTITY_MAT4,
      json.root.refine ?? 'REPLACE',
      normalizedBaseUrl,
    );
    this.rootNode.setEnabled(this.enabled);
    this.needsTraverse = true;
  }

  /**
   * 每帧遍历入口：执行视锥裁剪、SSE 计算、skipLevelOfDetail 跳跃细化、
   * 优先级并发队列调度（带过期 AbortSignal 取消）与 LRU 显存字节预算淘汰。
   */
  update(
    cameraOverride?: Camera | null,
    viewport?: { readonly width: number; readonly height: number },
  ): ExternalTileset3DUpdateResult {
    this.frameId += 1;
    const currentFrame = this.frameId;
    this.needsTraverse = false;

    if (this.disposed || !this.enabled || !this.rootTile) {
      return {
        frameId: currentFrame,
        visitedTiles: 0,
        visibleTiles: 0,
        culledTiles: 0,
        queuedDownloads: this.pendingQueue.size,
        activeDownloads: this.activeDownloads.size,
        abortedRequests: 0,
        skippedIntermediateTiles: 0,
        evictedTiles: 0,
      };
    }

    const camera = cameraOverride ?? this.scene.activeCamera;
    if (!camera) {
      return {
        frameId: currentFrame,
        visitedTiles: 0,
        visibleTiles: 0,
        culledTiles: 0,
        queuedDownloads: this.pendingQueue.size,
        activeDownloads: this.activeDownloads.size,
        abortedRequests: 0,
        skippedIntermediateTiles: 0,
        evictedTiles: 0,
      };
    }

    const engine = this.scene.getEngine?.();
    const viewportWidth = Math.max(1, viewport?.width ?? engine?.getRenderWidth?.() ?? 1280);
    const viewportHeight = Math.max(1, viewport?.height ?? engine?.getRenderHeight?.() ?? 720);

    const viewMatrix = camera.getViewMatrix();
    const projectionMatrix = camera.getProjectionMatrix();
    viewMatrix.multiplyToRef(projectionMatrix, this.tmpViewProj);
    Frustum.GetPlanesToRef(this.tmpViewProj, this.frustumPlanes);

    const cameraPosition = camera.globalPosition ?? camera.position;
    const fov = Number.isFinite(camera.fov) && camera.fov > 0 ? camera.fov : 0.8;
    const sseDenominator = Math.max(1e-4, 2 * Math.tan(fov * 0.5));
    const isOrtho = camera.mode === 1;
    const orthoHeight = isOrtho
      ? Math.max(1e-3, Math.abs((camera.orthoTop ?? 10) - (camera.orthoBottom ?? -10)))
      : 0;

    const visibleTileIds = new Set<string>();
    const activeFrameTileIds = new Set<string>();
    const desiredDownloads = new Map<string, { tile: TileNode; priority: number }>();

    let visitedTiles = 0;
    let culledTiles = 0;
    let skippedThisFrame = 0;

    const computeSse = (tile: TileNode, distance: number): number => {
      if (tile.geometricError <= 0) return 0;
      if (isOrtho && orthoHeight > 0) {
        return (tile.geometricError * viewportHeight) / orthoHeight;
      }
      if (distance <= SSE_MIN_DISTANCE_EPSILON) {
        return Number.POSITIVE_INFINITY;
      }
      return (tile.geometricError * viewportHeight) / (distance * sseDenominator);
    };

    const computePriority = (tile: TileNode, sse: number, distance: number): number => {
      const safeSse = Number.isFinite(sse) ? Math.min(sse, 1e6) : 1e6;
      const distBonus = 1_000 / (distance + 1);
      // 更高 SSE 与更近距离优先下载，同级优先稍浅层以更快填满画面
      return safeSse * 10 + distBonus - tile.depth * 0.5;
    };

    const enqueueDesired = (tile: TileNode, sse: number, distance: number): void => {
      if (!tile.contentResolvedUrl) return;
      if (tile.state === 'loaded' || tile.state === 'failed') return;
      const priority = computePriority(tile, sse, distance);
      const prev = desiredDownloads.get(tile.id);
      if (!prev || priority > prev.priority) {
        desiredDownloads.set(tile.id, { tile, priority });
      }
    };

    const shouldSkipIntermediate = (tile: TileNode, sse: number): boolean => {
      if (!this.skipLevelOfDetail) return false;
      if (tile.refine !== 'REPLACE') return false;
      if (tile.state === 'loaded') return false;
      if (tile.children.length === 0) return false;
      if (tile.contentIsExternalTileset && !tile.externalTilesetExpanded) return false;
      // 至少具备跳过 skipLevels 层的子树或直接抵达精细子层
      const hasSkippableDescendant = this.hasDescendantAtLeastDepth(tile, this.skipLevels);
      if (!hasSkippableDescendant) return false;
      return (
        sse >= this.baseScreenSpaceError
        || sse >= this.maxScreenSpaceError * this.skipScreenSpaceErrorFactor
      );
    };

    /**
     * 递归遍历返回：该子树在当前帧是否“渲染完备”（对 REPLACE 父瓦片决定是否可隐藏父粗模）。
     */
    const traverse = (tile: TileNode): boolean => {
      visitedTiles += 1;
      const inFrustum = isBoundingVolumeInFrustum(tile.boundingVolume, this.frustumPlanes);
      tile.inFrustum = inFrustum;
      if (!inFrustum) {
        culledTiles += 1;
        return true;
      }

      const distance = computeDistanceToBoundingVolume(tile.boundingVolume, cameraPosition);
      const sse = computeSse(tile, distance);
      tile.lastDistance = distance;
      tile.lastSse = sse;

      // 未展开的外部子 tileset.json 视为需先下载解析才能展开子节点
      if (tile.contentIsExternalTileset && !tile.externalTilesetExpanded) {
        enqueueDesired(tile, sse, distance);
        return false;
      }

      const hasRenderableContent = Boolean(
        tile.contentResolvedUrl && !tile.contentIsExternalTileset,
      );
      const hasChildren = tile.children.length > 0;
      const wantsRefine = hasChildren && tile.geometricError > 0 && sse > this.maxScreenSpaceError;

      if (!wantsRefine) {
        if (!hasRenderableContent) {
          return true;
        }
        if (tile.state === 'loaded') {
          visibleTileIds.add(tile.id);
          activeFrameTileIds.add(tile.id);
          tile.lastUsedFrame = currentFrame;
          return true;
        }
        enqueueDesired(tile, sse, distance);
        return false;
      }

      // 需要细化
      if (tile.refine === 'ADD') {
        if (hasRenderableContent) {
          if (tile.state === 'loaded') {
            visibleTileIds.add(tile.id);
            activeFrameTileIds.add(tile.id);
            tile.lastUsedFrame = currentFrame;
          } else {
            enqueueDesired(tile, sse, distance);
          }
        }
        let allChildrenReady = true;
        for (const child of tile.children) {
          if (!traverse(child)) {
            allChildrenReady = false;
          }
        }
        return (!hasRenderableContent || tile.state === 'loaded') && allChildrenReady;
      }

      // REPLACE 细化模式：结合 skipLevelOfDetail 决定是否跳过中间未加载瓦片直接下载目标精细层
      const skipCurrent = shouldSkipIntermediate(tile, sse);
      if (skipCurrent && hasRenderableContent && !tile.skippedRecorded) {
        tile.skippedRecorded = true;
        this.skippedIntermediateTilesCount += 1;
        skippedThisFrame += 1;
      }

      // 暂存本子树内子瓦片的可见集合，若子瓦片尚未全部就绪且当前瓦片已加载则回退显示当前瓦片
      const visibleSnapshotBeforeChildren = new Set<string>(visibleTileIds);
      let allChildrenReady = true;
      for (const child of tile.children) {
        if (!traverse(child)) {
          allChildrenReady = false;
        }
      }

      if (allChildrenReady) {
        return true;
      }

      if (hasRenderableContent && tile.state === 'loaded') {
        // 子层未齐，回退展示已加载的当前父瓦片并撤回子层部分可见，避免 REPLACE 父子重影
        for (const id of [...visibleTileIds]) {
          if (!visibleSnapshotBeforeChildren.has(id)) {
            visibleTileIds.delete(id);
          }
        }
        visibleTileIds.add(tile.id);
        activeFrameTileIds.add(tile.id);
        tile.lastUsedFrame = currentFrame;
        return true;
      }

      // 当前瓦片未加载：若未跳过且有内容则也排队加载作为过渡层；若已跳过则绝不请求当前冗余层
      if (!skipCurrent && hasRenderableContent) {
        enqueueDesired(tile, sse, distance);
      }
      return false;
    };

    traverse(this.rootTile);

    // 1. 同步所有已加载瓦片的显隐并保护当前帧活跃瓦片
    for (const tile of this.allTiles.values()) {
      if (tile.state === 'loaded' && tile.tileNode) {
        const shouldShow = visibleTileIds.has(tile.id);
        this.setTileContentVisible(tile, shouldShow);
        if (shouldShow || activeFrameTileIds.has(tile.id)) {
          tile.lastUsedFrame = currentFrame;
          this.lruCache.touch(tile.id);
        }
      }
    }
    this.visibleTileCount = visibleTileIds.size;

    // 2. 取消所有过期/离视锥/被跳过的在途与排队下载（AbortSignal）
    const abortedThisFrame = this.reconcilePriorityQueue(desiredDownloads);

    // 3. 按估算字节数与瓦片数执行 LRU 显存预算淘汰
    const evictedThisFrame = this.lruCache.evictUnused(
      currentFrame,
      this.maxCacheBytes,
      this.maxCachedTiles,
      (evictedTile) => {
        this.evictTileResources(evictedTile);
      },
    );
    this.evictedTileCount += evictedThisFrame;

    // 保留 viewportWidth 参与诊断可扩展（避免未使用警告）
    void viewportWidth;

    return {
      frameId: currentFrame,
      visitedTiles,
      visibleTiles: this.visibleTileCount,
      culledTiles,
      queuedDownloads: this.pendingQueue.size,
      activeDownloads: this.activeDownloads.size,
      abortedRequests: abortedThisFrame,
      skippedIntermediateTiles: skippedThisFrame,
      evictedTiles: evictedThisFrame,
    };
  }

  /** 获取当前只读诊断指标。 */
  getMetrics(): Readonly<ExternalTileset3DMetrics> {
    let loadedTiles = 0;
    for (const tile of this.allTiles.values()) {
      if (tile.state === 'loaded' && !tile.contentIsExternalTileset) loadedTiles += 1;
    }
    return Object.freeze({
      enabled: this.enabled,
      loaded: this.rootTile !== null,
      totalTiles: this.allTiles.size,
      loadedTiles,
      visibleTiles: this.visibleTileCount,
      activeDownloads: this.activeDownloads.size,
      queuedDownloads: this.pendingQueue.size,
      cachedTileCount: this.lruCache.size,
      cachedBytes: this.lruCache.cachedBytes,
      maxCacheBytes: this.maxCacheBytes,
      abortedRequestCount: this.abortedRequestCount,
      skippedIntermediateTilesCount: this.skippedIntermediateTilesCount,
      evictedTileCount: this.evictedTileCount,
      disposedResourceCount: this.resourceTracker.getDisposedResourceCount(),
      failedTileCount: this.failedTileCount,
      sourceUpAxis: this.sourceUpAxis,
      rtcCenter: { ...this.resolvedRtcCenter },
      sceneRightHandedUntouched: Boolean(this.scene.useRightHandedSystem) === this.initialSceneRightHanded,
    });
  }

  /** 彻底中止下载、释放全部瓦片资源与独立根 TransformNode，保证零显存/节点泄漏。 */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.enabled = false;
    this.rootLoadController?.abort();
    this.rootLoadController = null;
    this.resetLoadedTree();
    if (!this.rootNode.isDisposed()) {
      this.rootNode.dispose(false, false);
    }
  }

  private syncRootNodeMetadata(): void {
    this.rootNode.metadata = {
      externalTileset3D: true,
      isolatedLeftHandedRoot: true,
      sourceUpAxis: this.sourceUpAxis,
      rtcCenter: { ...this.resolvedRtcCenter },
      worldOffset: { ...this.worldOffset },
      unitScale: this.unitScale,
    };
  }

  private hasDescendantAtLeastDepth(tile: TileNode, minLevels: number): boolean {
    if (minLevels <= 0) return true;
    for (const child of tile.children) {
      if (minLevels === 1) return true;
      if (this.hasDescendantAtLeastDepth(child, minLevels - 1)) return true;
    }
    return false;
  }

  private buildTileNode(
    json: Tileset3DNodeJson,
    parent: TileNode | null,
    depth: number,
    parentTransformColMajor: Mat4Array,
    inheritedRefine: Tileset3DRefineMode,
    baseUrl: string,
  ): TileNode {
    const localTransform = json.transform && json.transform.length === 16
      ? json.transform
      : IDENTITY_MAT4;
    const worldTransformColMajor = multiplyColumnMajorMat4(parentTransformColMajor, localTransform);
    const refine: Tileset3DRefineMode = json.refine ?? inheritedRefine;
    const contentEntry = json.content ?? json.contents?.[0];
    const contentUri = contentEntry?.uri ?? contentEntry?.url ?? null;
    const contentResolvedUrl = contentUri
      ? resolveTileUrl(contentUri, baseUrl, this.pageBaseUrl)
      : null;
    const contentIsExternalTileset = Boolean(
      contentResolvedUrl && /\.json(?:$|[?#])/i.test(contentResolvedUrl),
    );

    const id = `tile_${this.nextTileSeq++}`;
    const tile: TileNode = {
      id,
      depth,
      parent,
      children: [],
      geometricError: Number.isFinite(json.geometricError) ? Math.max(0, json.geometricError) : 0,
      refine,
      worldTransformColMajor,
      boundingVolume: this.parseBoundingVolumeToSceneSpace(
        json.boundingVolume,
        worldTransformColMajor,
      ),
      contentUri,
      contentResolvedUrl,
      contentIsExternalTileset,
      baseUrl,
      state: 'unloaded',
      lastUsedFrame: 0,
      lastSse: 0,
      lastDistance: Number.POSITIVE_INFINITY,
      inFrustum: false,
      skippedRecorded: false,
      tileNode: null,
      loadedContent: null,
      estimatedBytes: 0,
      externalTilesetExpanded: false,
    };
    this.allTiles.set(id, tile);

    if (json.children && json.children.length > 0) {
      for (const childJson of json.children) {
        const child = this.buildTileNode(
          childJson,
          tile,
          depth + 1,
          worldTransformColMajor,
          refine,
          baseUrl,
        );
        tile.children.push(child);
      }
    }
    return tile;
  }

  private parseBoundingVolumeToSceneSpace(
    volume: Tileset3DBoundingVolumeJson,
    worldTransformColMajor: Mat4Array,
  ): ParsedWorldBoundingVolume {
    if (volume.box && volume.box.length >= 12) {
      const [cx, cy, cz] = transformPointColMajor(
        worldTransformColMajor,
        volume.box[0],
        volume.box[1],
        volume.box[2],
      );
      const [hxx, hxy, hxz] = transformVectorColMajor(
        worldTransformColMajor,
        volume.box[3],
        volume.box[4],
        volume.box[5],
      );
      const [hyx, hyy, hyz] = transformVectorColMajor(
        worldTransformColMajor,
        volume.box[6],
        volume.box[7],
        volume.box[8],
      );
      const [hzx, hzy, hzz] = transformVectorColMajor(
        worldTransformColMajor,
        volume.box[9],
        volume.box[10],
        volume.box[11],
      );
      const center = this.convertTilesPointToScenePoint({ x: cx, y: cy, z: cz });
      const hx = this.convertTilesDirectionToSceneDirection({ x: hxx, y: hxy, z: hxz });
      const hy = this.convertTilesDirectionToSceneDirection({ x: hyx, y: hyy, z: hyz });
      const hz = this.convertTilesDirectionToSceneDirection({ x: hzx, y: hzy, z: hzz });
      const boundingRadius = hx.length() + hy.length() + hz.length();
      return {
        kind: 'obb',
        center,
        halfAxes: [hx, hy, hz],
        boundingRadius,
      };
    }

    if (volume.sphere && volume.sphere.length >= 4) {
      const [cx, cy, cz] = transformPointColMajor(
        worldTransformColMajor,
        volume.sphere[0],
        volume.sphere[1],
        volume.sphere[2],
      );
      const center = this.convertTilesPointToScenePoint({ x: cx, y: cy, z: cz });
      const scale = maxColumnScaleColMajor(worldTransformColMajor) * this.unitScale;
      const radius = Math.max(0, volume.sphere[3] * scale);
      return {
        kind: 'sphere',
        center,
        radius,
        boundingRadius: radius,
      };
    }

    if (volume.region && volume.region.length >= 6) {
      const [west, south, east, north, minH, maxH] = volume.region;
      const lons = [west, (west + east) * 0.5, east];
      const lats = [south, (south + north) * 0.5, north];
      const heights = [minH, maxH];

      let minX = Number.POSITIVE_INFINITY;
      let minY = Number.POSITIVE_INFINITY;
      let minZ = Number.POSITIVE_INFINITY;
      let maxX = Number.NEGATIVE_INFINITY;
      let maxY = Number.NEGATIVE_INFINITY;
      let maxZ = Number.NEGATIVE_INFINITY;

      for (const lon of lons) {
        for (const lat of lats) {
          for (const h of heights) {
            const [ex, ey, ez] = geodeticToEcef(lon, lat, h);
            const p = this.convertTilesPointToScenePoint({ x: ex, y: ey, z: ez });
            if (p.x < minX) minX = p.x;
            if (p.y < minY) minY = p.y;
            if (p.z < minZ) minZ = p.z;
            if (p.x > maxX) maxX = p.x;
            if (p.y > maxY) maxY = p.y;
            if (p.z > maxZ) maxZ = p.z;
          }
        }
      }

      const center = new Vector3(
        (minX + maxX) * 0.5,
        (minY + maxY) * 0.5,
        (minZ + maxZ) * 0.5,
      );
      const hx = new Vector3((maxX - minX) * 0.5, 0, 0);
      const hy = new Vector3(0, (maxY - minY) * 0.5, 0);
      const hz = new Vector3(0, 0, (maxZ - minZ) * 0.5);
      return {
        kind: 'obb',
        center,
        halfAxes: [hx, hy, hz],
        boundingRadius: Math.hypot(hx.x, hy.y, hz.z),
      };
    }

    return {
      kind: 'sphere',
      center: this.convertTilesPointToScenePoint({ x: 0, y: 0, z: 0 }),
      radius: 0,
      boundingRadius: 0,
    };
  }

  private reconcilePriorityQueue(
    desiredDownloads: Map<string, { tile: TileNode; priority: number }>,
  ): number {
    let abortedNow = 0;

    // 取消不再需要的排队任务
    for (const [tileId, entry] of [...this.pendingQueue.entries()]) {
      const next = desiredDownloads.get(tileId);
      if (!next) {
        this.pendingQueue.delete(tileId);
        entry.controller.abort();
        if (entry.tile.state === 'queued') {
          entry.tile.state = 'unloaded';
        }
        abortedNow += 1;
      } else {
        entry.priority = next.priority;
      }
    }

    // 取消不再需要的在途下载任务（AbortSignal）
    for (const [tileId, entry] of [...this.activeDownloads.entries()]) {
      const next = desiredDownloads.get(tileId);
      if (!next) {
        this.activeDownloads.delete(tileId);
        entry.controller.abort();
        if (entry.tile.state === 'loading') {
          entry.tile.state = 'unloaded';
        }
        abortedNow += 1;
      } else {
        entry.priority = next.priority;
      }
    }

    // 入队新的待下载瓦片
    for (const [tileId, { tile, priority }] of desiredDownloads.entries()) {
      if (this.activeDownloads.has(tileId) || this.pendingQueue.has(tileId)) continue;
      if (tile.state === 'loaded' || tile.state === 'failed') continue;
      tile.state = 'queued';
      this.pendingQueue.set(tileId, {
        tile,
        priority,
        controller: new AbortController(),
        started: false,
      });
    }

    this.abortedRequestCount += abortedNow;
    this.pumpDownloadQueue();
    return abortedNow;
  }

  private pumpDownloadQueue(): void {
    if (this.disposed || !this.enabled) return;
    while (this.activeDownloads.size < this.maxConcurrentRequests && this.pendingQueue.size > 0) {
      let bestEntry: PriorityQueueEntry | null = null;
      for (const entry of this.pendingQueue.values()) {
        if (!bestEntry || entry.priority > bestEntry.priority) {
          bestEntry = entry;
        }
      }
      if (!bestEntry) break;
      this.pendingQueue.delete(bestEntry.tile.id);
      this.startTileDownload(bestEntry);
    }
  }

  private startTileDownload(entry: PriorityQueueEntry): void {
    const { tile, controller } = entry;
    if (!tile.contentResolvedUrl || controller.signal.aborted) {
      if (tile.state === 'queued') tile.state = 'unloaded';
      return;
    }

    entry.started = true;
    tile.state = 'loading';
    this.activeDownloads.set(tile.id, entry);

    if (tile.contentIsExternalTileset) {
      void this.loadExternalSubTileset(tile, entry);
      return;
    }

    const tileNode = new TransformNode(`__tile_${tile.id}`, this.scene);
    tileNode.parent = this.rootNode;
    this.applyTileTransformToNode(tileNode, tile, null, false);
    tileNode.setEnabled(false);

    const context: TileContentLoadContext = {
      tileId: tile.id,
      uri: tile.contentUri ?? '',
      resolvedUrl: tile.contentResolvedUrl,
      depth: tile.depth,
      geometricError: tile.geometricError,
      signal: controller.signal,
      parentNode: tileNode,
      scene: this.scene,
      resolveRtcOffset: (rtcCenter) => {
        const scenePoint = this.convertTilesPointToScenePoint({
          x: rtcCenter[0],
          y: rtcCenter[1],
          z: rtcCenter[2],
        });
        // rootNode 已包含 worldOffset 与 unitScale，扣除后转为 rootNode 局部坐标
        return new Vector3(
          (scenePoint.x - this.worldOffset.x) / this.unitScale,
          (scenePoint.y - this.worldOffset.y) / this.unitScale,
          (scenePoint.z - this.worldOffset.z) / this.unitScale,
        );
      },
      applyTileContentTransform: (options) => {
        this.applyTileTransformToNode(
          tileNode,
          tile,
          options?.rtcCenter ?? null,
          Boolean(options?.babylonGltfRootApplied),
        );
      },
    };

    void this.loadTileContent(context)
      .then((result) => {
        const stillActive = this.activeDownloads.get(tile.id) === entry;
        if (stillActive) {
          this.activeDownloads.delete(tile.id);
        }

        if (
          this.disposed
          || this.scene.isDisposed
          || !stillActive
          || controller.signal.aborted
          || !this.allTiles.has(tile.id)
        ) {
          // 过期或已取消下载的迟到结果立即释放，绝不泄漏资源
          this.disposeOrphanLoadedContent(tileNode, result);
          if (tile.state === 'loading') {
            tile.state = 'unloaded';
          }
          return;
        }

        const estimatedBytes = estimateLoadedTileBytes(result);
        tile.tileNode = tileNode;
        tile.loadedContent = result;
        tile.estimatedBytes = estimatedBytes;
        tile.state = 'loaded';
        tile.lastUsedFrame = this.frameId;
        this.resourceTracker.trackTile(tile.id, tileNode, result);
        this.lruCache.put(tile, estimatedBytes);
        if (this.opacity < 0.9999) {
          this.applyOpacityToLoadedContent(result);
        }
        if (this.onTileContentLoaded && result.meshes && result.meshes.length > 0) {
          try {
            this.onTileContentLoaded({
              tileId: tile.id,
              tileNode,
              meshes: result.meshes,
            });
          } catch { /* 后处理异常不阻断瓦片展示 */ }
        }
        this.setTileContentVisible(tile, false);
        this.needsTraverse = true;
      })
      .catch(() => {
        const stillActive = this.activeDownloads.get(tile.id) === entry;
        if (stillActive) {
          this.activeDownloads.delete(tile.id);
        }
        if (!tileNode.isDisposed()) {
          tileNode.dispose(false, false);
        }
        if (controller.signal.aborted || this.disposed) {
          if (tile.state === 'loading') tile.state = 'unloaded';
        } else {
          tile.state = 'failed';
          this.failedTileCount += 1;
        }
      })
      .finally(() => {
        this.pumpDownloadQueue();
      });
  }

  private async loadExternalSubTileset(tile: TileNode, entry: PriorityQueueEntry): Promise<void> {
    const { controller } = entry;
    try {
      const subJson = await this.fetchTilesetJson(tile.contentResolvedUrl!, controller.signal);
      const stillActive = this.activeDownloads.get(tile.id) === entry;
      if (stillActive) this.activeDownloads.delete(tile.id);
      if (this.disposed || !stillActive || controller.signal.aborted || !this.allTiles.has(tile.id)) {
        if (tile.state === 'loading') tile.state = 'unloaded';
        return;
      }
      if (subJson?.root?.boundingVolume) {
        const childRoot = this.buildTileNode(
          subJson.root,
          tile,
          tile.depth + 1,
          tile.worldTransformColMajor,
          subJson.root.refine ?? tile.refine,
          tile.contentResolvedUrl!,
        );
        tile.children.push(childRoot);
      }
      tile.externalTilesetExpanded = true;
      tile.state = 'loaded';
      this.needsTraverse = true;
    } catch {
      const stillActive = this.activeDownloads.get(tile.id) === entry;
      if (stillActive) this.activeDownloads.delete(tile.id);
      if (controller.signal.aborted || this.disposed) {
        if (tile.state === 'loading') tile.state = 'unloaded';
      } else {
        tile.state = 'failed';
        this.failedTileCount += 1;
      }
    } finally {
      this.pumpDownloadQueue();
    }
  }

  /**
   * 计算并施加 OGC 3D Tiles 瓦片在 `rootNode` 局部空间下的精确刚体/仿射变换矩阵：
   * - 全程 Float64 完成 `origin - resolvedRtcCenter` 减法消除 ECEF 大数抖动；
   * - 组合 `R_scene * W_3x3 * M_up * B^-1`，当加载真实 Babylon glTF/B3DM 时抵消 `__root__` 的 `diag(-1, 1, 1)`，
   *   使总行列式 = +1（零镜像、法线与正面绕序完全正确）。
   */
  private applyTileTransformToNode(
    tileNode: TransformNode,
    tile: TileNode,
    rtcCenter: readonly [number, number, number] | null,
    babylonGltfRootApplied: boolean,
  ): void {
    const w = tile.worldTransformColMajor;
    const wtMag = Math.hypot(w[12], w[13], w[14]);
    const rtcMag = rtcCenter ? Math.hypot(rtcCenter[0], rtcCenter[1], rtcCenter[2]) : 0;

    // 计算瓦片原点在 tileset 空间（如 ECEF）的 Float64 坐标：
    // 若 worldTransform 与 RTC_CENTER 同时为绝对 ECEF 大坐标（部分非标导出器），防止双倍叠加地心距。
    let ox: number;
    let oy: number;
    let oz: number;
    if (rtcCenter) {
      if (wtMag > 1e6 && rtcMag > 1e6) {
        ox = rtcCenter[0];
        oy = rtcCenter[1];
        oz = rtcCenter[2];
      } else {
        [ox, oy, oz] = transformPointColMajor(w, rtcCenter[0], rtcCenter[1], rtcCenter[2]);
      }
    } else {
      ox = w[12];
      oy = w[13];
      oz = w[14];
    }

    const dx = ox - this.resolvedRtcCenter.x;
    const dy = oy - this.resolvedRtcCenter.y;
    const dz = oz - this.resolvedRtcCenter.z;

    // 线性 3×3 变换 R_scene：tileset 空间向量 -> Babylon 左手局部米制向量（行主序 3×3，每行对应 scene X/Y/Z 轴）
    let r00: number; let r01: number; let r02: number;
    let r10: number; let r11: number; let r12: number;
    let r20: number; let r21: number; let r22: number;
    if (this.externalRootMatrix) {
      const m = this.externalRootMatrix;
      r00 = m[0]; r01 = m[4]; r02 = m[8];
      r10 = m[1]; r11 = m[5]; r12 = m[9];
      r20 = m[2]; r21 = m[6]; r22 = m[10];
    } else if (this.sourceUpAxis === 'z-up') {
      r00 = 1; r01 = 0; r02 = 0;
      r10 = 0; r11 = 0; r12 = 1;
      r20 = 0; r21 = 1; r22 = 0;
    } else {
      r00 = 1; r01 = 0; r02 = 0;
      r10 = 0; r11 = 1; r12 = 0;
      r20 = 0; r21 = 0; r22 = -1;
    }

    const tx = r00 * dx + r01 * dy + r02 * dz;
    const ty = r10 * dx + r11 * dy + r12 * dz;
    const tz = r20 * dx + r21 * dy + r22 * dz;

    const isIdentityWorldLinear =
      Math.abs(w[0] - 1) < 1e-12 && Math.abs(w[1]) < 1e-12 && Math.abs(w[2]) < 1e-12
      && Math.abs(w[4]) < 1e-12 && Math.abs(w[5] - 1) < 1e-12 && Math.abs(w[6]) < 1e-12
      && Math.abs(w[8]) < 1e-12 && Math.abs(w[9]) < 1e-12 && Math.abs(w[10] - 1) < 1e-12;

    if (!babylonGltfRootApplied) {
      // 非 Babylon glTF 加载（如纯 Node 单测挂原生 Babylon Mesh）：仅施加精确局部平移与非单位层级旋转
      if (isIdentityWorldLinear && !this.externalRootMatrix) {
        tileNode.position.set(tx, ty, tz);
        tileNode.rotationQuaternion = null;
        tileNode.rotation.set(0, 0, 0);
        tileNode.scaling.set(1, 1, 1);
        return;
      }
      // 将 tile 局部轴向变换到场景坐标系（保留右手转左手的 Y/Z 互换为正交旋转，不引入镜像翻转）
      const m00 = r00 * w[0] + r01 * w[1] + r02 * w[2];
      const m10 = r10 * w[0] + r11 * w[1] + r12 * w[2];
      const m20 = r20 * w[0] + r21 * w[1] + r22 * w[2];
      // tile 本地 Y-up 轴与 Z 轴映射（遵循 gltf Y-up -> tile Z-up）
      const useZUpMap = Boolean(this.externalRootMatrix) || this.sourceUpAxis === 'z-up';
      const u1x = useZUpMap ? w[8] : w[4];
      const u1y = useZUpMap ? w[9] : w[5];
      const u1z = useZUpMap ? w[10] : w[6];
      const u2x = useZUpMap ? w[4] : -w[8];
      const u2y = useZUpMap ? w[5] : -w[9];
      const u2z = useZUpMap ? w[6] : -w[10];
      const m01 = r00 * u1x + r01 * u1y + r02 * u1z;
      const m11 = r10 * u1x + r11 * u1y + r12 * u1z;
      const m21 = r20 * u1x + r21 * u1y + r22 * u1z;
      const m02 = r00 * u2x + r01 * u2y + r02 * u2z;
      const m12 = r10 * u2x + r11 * u2y + r12 * u2z;
      const m22 = r20 * u2x + r21 * u2y + r22 * u2z;
      const mat = Matrix.FromValues(
        m00, m10, m20, 0,
        m01, m11, m21, 0,
        m02, m12, m22, 0,
        tx, ty, tz, 1,
      );
      const scale = new Vector3();
      const rot = tileNode.rotationQuaternion ? tileNode.rotationQuaternion.clone() : Quaternion.Identity();
      const pos = new Vector3();
      if (mat.decompose(scale, rot, pos)) {
        tileNode.scaling.copyFrom(scale);
        tileNode.position.copyFrom(pos);
        tileNode.rotationQuaternion = rot;
      } else {
        tileNode.position.set(tx, ty, tz);
      }
      return;
    }

    // 完整 OGC 3D Tiles -> Babylon glTF __root__ 精确组合矩阵：L = R_scene * W_3x3 * M_up * B^-1
    // 1. M_up: glTF 坐标 -> tileset 坐标（列主序 3×3 的三列 c0, c1, c2）
    let up00 = 1; let up10 = 0; let up20 = 0;
    let up01 = 0; let up11 = 1; let up21 = 0;
    let up02 = 0; let up12 = 0; let up22 = 1;
    const needsUpAxisToZ = Boolean(this.externalRootMatrix) || this.sourceUpAxis === 'z-up';
    if (needsUpAxisToZ && this.tilesetGltfUpAxis === 'Y') {
      // 标准 OGC 3D Tiles：glTF Y-up -> tile Z-up: (x, y, z) -> (x, -z, y)
      up00 = 1; up10 = 0; up20 = 0;
      up01 = 0; up11 = 0; up21 = 1;
      up02 = 0; up12 = -1; up22 = 0;
    } else if (needsUpAxisToZ && this.tilesetGltfUpAxis === 'X') {
      up00 = 0; up10 = 0; up20 = 1;
      up01 = 0; up11 = 1; up21 = 0;
      up02 = -1; up12 = 0; up22 = 0;
    }

    // 2. B^-1: 抵消 Babylon 左手场景 glTF Loader 自动创建的 __root__ = diag(-1, 1, 1)
    const bx = this.scene.useRightHandedSystem ? 1 : -1;
    // M_up * B^-1 的三列
    const a00 = up00 * bx; const a10 = up10 * bx; const a20 = up20 * bx;
    const a01 = up01; const a11 = up11; const a21 = up21;
    const a02 = up02; const a12 = up12; const a22 = up22;

    // 3. W_3x3 * (M_up * B^-1) 的三列（W 为列主序）
    const b00 = w[0] * a00 + w[4] * a10 + w[8] * a20;
    const b10 = w[1] * a00 + w[5] * a10 + w[9] * a20;
    const b20 = w[2] * a00 + w[6] * a10 + w[10] * a20;
    const b01 = w[0] * a01 + w[4] * a11 + w[8] * a21;
    const b11 = w[1] * a01 + w[5] * a11 + w[9] * a21;
    const b21 = w[2] * a01 + w[6] * a11 + w[10] * a21;
    const b02 = w[0] * a02 + w[4] * a12 + w[8] * a22;
    const b12 = w[1] * a02 + w[5] * a12 + w[9] * a22;
    const b22 = w[2] * a02 + w[6] * a12 + w[10] * a22;

    // 4. L = R_scene * W_3x3 * M_up * B^-1 的三列（即行主序 Babylon Matrix 的前三行！）
    const l00 = r00 * b00 + r01 * b10 + r02 * b20;
    const l10 = r10 * b00 + r11 * b10 + r12 * b20;
    const l20 = r20 * b00 + r21 * b10 + r22 * b20;

    const l01 = r00 * b01 + r01 * b11 + r02 * b21;
    const l11 = r10 * b01 + r11 * b11 + r12 * b21;
    const l21 = r20 * b01 + r21 * b11 + r22 * b21;

    const l02 = r00 * b02 + r01 * b12 + r02 * b22;
    const l12 = r10 * b02 + r11 * b12 + r12 * b22;
    const l22 = r20 * b02 + r21 * b12 + r22 * b22;

    // Babylon 行向量右乘矩阵：第 0 行 = L 的第 0 列，第 1 行 = L 的第 1 列，第 2 行 = L 的第 2 列，第 3 行 = (tx, ty, tz, 1)
    const rowMajor = Matrix.FromValues(
      l00, l10, l20, 0,
      l01, l11, l21, 0,
      l02, l12, l22, 0,
      tx, ty, tz, 1,
    );

    const scale = new Vector3();
    const rot = tileNode.rotationQuaternion ? tileNode.rotationQuaternion.clone() : Quaternion.Identity();
    const pos = new Vector3();
    if (rowMajor.decompose(scale, rot, pos)) {
      tileNode.scaling.copyFrom(scale);
      tileNode.rotationQuaternion = rot;
      tileNode.position.copyFrom(pos);
    } else {
      tileNode.position.set(tx, ty, tz);
    }
  }

  private disposeOrphanLoadedContent(
    tileNode: TransformNode,
    result: LoadedTileContentResult,
  ): void {
    const tempId = `__orphan_${this.nextTileSeq++}`;
    this.resourceTracker.trackTile(tempId, tileNode, result);
    this.resourceTracker.releaseTile(tempId);
  }

  private setTileContentVisible(tile: TileNode, visible: boolean): void {
    if (tile.tileNode && !tile.tileNode.isDisposed()) {
      tile.tileNode.setEnabled(visible);
    }
    const meshes = tile.loadedContent?.meshes;
    if (meshes) {
      for (const mesh of meshes) {
        if (mesh && !mesh.isDisposed()) {
          mesh.isVisible = visible;
        }
      }
    }
  }

  private setAllLoadedTilesVisible(visible: boolean): void {
    for (const tile of this.allTiles.values()) {
      if (tile.state === 'loaded') {
        this.setTileContentVisible(tile, visible);
      }
    }
  }

  private evictTileResources(tile: TileNode): void {
    this.resourceTracker.releaseTile(tile.id);
    tile.tileNode = null;
    tile.loadedContent = null;
    tile.estimatedBytes = 0;
    tile.state = 'unloaded';
    tile.skippedRecorded = false;
  }

  private abortAllPendingDownloads(): void {
    for (const entry of this.pendingQueue.values()) {
      entry.controller.abort();
      if (entry.tile.state === 'queued') entry.tile.state = 'unloaded';
      this.abortedRequestCount += 1;
    }
    this.pendingQueue.clear();
    for (const entry of this.activeDownloads.values()) {
      entry.controller.abort();
      if (entry.tile.state === 'loading') entry.tile.state = 'unloaded';
      this.abortedRequestCount += 1;
    }
    this.activeDownloads.clear();
  }

  private resetLoadedTree(): void {
    this.abortAllPendingDownloads();
    this.resourceTracker.releaseAll();
    this.lruCache.clear();
    this.allTiles.clear();
    this.rootTile = null;
    this.visibleTileCount = 0;
  }
}
