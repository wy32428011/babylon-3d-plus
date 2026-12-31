/**
 * 动态地理飞行下钻开场运行时（`'gis-fly-in'` 模板，按需动态 `import()` 懒加载）。
 *
 * 特性与约束：
 * - 基于真实经纬度与 Web Mercator 投影在独立 DOM Canvas 2D 覆盖层演绎：
 *   高空全景 + 真实经纬度发光弧形飞线 → 指数平滑俯冲飞入项目锚点 → 柔和淡出衔接已就绪 3D 场景 `savedPose`；
 * - 可选叠加场景 GIS 瓦片底图 URL 并在纯离线/无瓦片/失败时优雅回退为科技经纬网 +
 *   仓库已有 `src/runtime/opening/data/` 真实国界与省界轮廓，绝不白屏；
 * - 支持跳过、暂停/继续、seek、减少动态（`reduced`）偏好，绝不中断或接管 3D 业务场景初始化。
 */

import {
  WEB_MERCATOR_MAX_LATITUDE,
  clampLatitude,
  clampLongitude,
  convertGeoCrs,
} from '../../../electron/shared/geoTransform.ts';
import {
  isSafeGisUrl,
  type GisBasemapConfig,
  type GisCoordinateSystem,
  type SceneGisConfig,
} from '../../../electron/shared/sceneGisContract.ts';
import { resolveBasemapTileUrl } from '../babylon/gis/GisBasemapRuntime.ts';
import {
  normalizeSceneOpeningGisFlyIn,
  resolveGisFlyInTarget,
  type SceneOpeningAnimationSettings,
  type SceneOpeningGisFlyInFlight,
  type SceneOpeningGisFlyInSettings,
} from '../../editor/model/sceneOpeningAnimation.ts';
import type { OpeningRuntimeHandle } from '../../shared/opening/OpeningPlaybackCoordinator.ts';
import type { OpeningPhase, OpeningSnapshot } from './geographicOpeningMath.ts';

export type GisFlyInStageKind = 'overview' | 'fly-in' | 'handoff' | 'complete';

export type GisFlyInTimelineFrame = OpeningSnapshot & {
  readonly stage: GisFlyInStageKind;
  /** 当前虚拟缩放级（Web Mercator 连续 zoom，约 2.8..16.8）。 */
  readonly zoom: number;
  /** 当前虚拟视点高度（米）。 */
  readonly altitudeMeters: number;
  /** 飞线动画绘制进度（0..1）。 */
  readonly flightProgress: number;
  /** 雷达脉冲动画相位（0..1）。 */
  readonly pulsePhase: number;
  /** 覆盖层不透明度（1 → 0 淡出衔接 3D 场景）。 */
  readonly opacity: number;
};

export type GisFlyInOpeningRuntimeOptions = {
  readonly container: HTMLElement;
  readonly settings: SceneOpeningAnimationSettings;
  readonly gisConfig?: SceneGisConfig | null;
  readonly pageBaseUrl?: string;
  readonly platformBaseUrl?: string;
  readonly onComplete: () => void;
  readonly onSkip?: () => void;
  readonly onError?: (error: unknown) => void;
  readonly onProgress?: (snapshot: OpeningSnapshot) => void;
};

export type FlightLabelPlacementInput = {
  readonly name: string;
  readonly anchorX: number;
  readonly anchorY: number;
  readonly textWidth: number;
  readonly textHeight: number;
};

export type FlightLabelPlacement = {
  readonly name: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
};

type Rect2D = { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number };

function rectsOverlap(a: Rect2D, b: Rect2D): boolean {
  return !(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom);
}

/**
 * 2D 飞线城市中文标签碰撞避让算法（零 Canvas 依赖，供运行时绘制与单元测试复用）：
 * - 避开目标标靶区域与已放置标签盒，依次尝试 6 个方位候选框选取零冲突位置。
 */
export function layoutFlightLabelsWithoutOverlap(
  items: readonly FlightLabelPlacementInput[],
  targetPoint: { readonly x: number; readonly y: number },
  viewport: { readonly width: number; readonly height: number },
): FlightLabelPlacement[] {
  const occupied: Rect2D[] = [
    {
      left: targetPoint.x - 30,
      top: targetPoint.y - 30,
      right: targetPoint.x + 30,
      bottom: targetPoint.y + 30,
    },
  ];
  const padX = 5;
  const padY = 3;
  const margin = 6;
  const placed: FlightLabelPlacement[] = [];

  for (const item of items) {
    const boxW = Math.max(24, item.textWidth) + padX * 2;
    const boxH = Math.max(14, item.textHeight) + padY * 2;
    const candidates: Array<{ left: number; top: number }> = [
      { left: item.anchorX + 8, top: item.anchorY - boxH * 0.5 },
      { left: item.anchorX - boxW * 0.5, top: item.anchorY - boxH - 8 },
      { left: item.anchorX - boxW - 8, top: item.anchorY - boxH * 0.5 },
      { left: item.anchorX - boxW * 0.5, top: item.anchorY + 8 },
      { left: item.anchorX + 8, top: item.anchorY - boxH - 6 },
      { left: item.anchorX + 8, top: item.anchorY + 6 },
      { left: item.anchorX - boxW - 8, top: item.anchorY - boxH - 6 },
      { left: item.anchorX - boxW - 8, top: item.anchorY + 6 },
    ];
    for (let ring = 1; ring <= 4; ring += 1) {
      const stepY = (boxH + 4) * ring;
      const stepX = (boxW * 0.65 + 10) * ring;
      candidates.push(
        { left: item.anchorX + 8, top: item.anchorY - boxH * 0.5 - stepY },
        { left: item.anchorX + 8, top: item.anchorY - boxH * 0.5 + stepY },
        { left: item.anchorX - boxW - 8, top: item.anchorY - boxH * 0.5 - stepY },
        { left: item.anchorX - boxW - 8, top: item.anchorY - boxH * 0.5 + stepY },
        { left: item.anchorX + stepX, top: item.anchorY - boxH * 0.5 },
        { left: item.anchorX - boxW - stepX, top: item.anchorY - boxH * 0.5 },
      );
    }

    let chosen: Rect2D | null = null;
    for (const c of candidates) {
      const clampedLeft = Math.max(margin, Math.min(viewport.width - boxW - margin, c.left));
      const clampedTop = Math.max(margin, Math.min(viewport.height - boxH - margin, c.top));
      const rect: Rect2D = {
        left: clampedLeft,
        top: clampedTop,
        right: clampedLeft + boxW,
        bottom: clampedTop + boxH,
      };
      if (!occupied.some((other) => rectsOverlap(rect, other))) {
        chosen = rect;
        break;
      }
    }

    if (!chosen) {
      const fallbackLeft = Math.max(margin, Math.min(viewport.width - boxW - margin, item.anchorX + 8));
      const fallbackTop = Math.max(margin, Math.min(viewport.height - boxH - margin, item.anchorY - boxH * 0.5));
      chosen = {
        left: fallbackLeft,
        top: fallbackTop,
        right: fallbackLeft + boxW,
        bottom: fallbackTop + boxH,
      };
    }

    occupied.push(chosen);
    placed.push({
      name: item.name,
      x: chosen.left,
      y: chosen.top,
      width: boxW,
      height: boxH,
    });
  }

  return placed;
}

type BoundaryGeometry =
  | { type: 'Polygon'; coordinates: number[][][] }
  | { type: 'MultiPolygon'; coordinates: number[][][][] };

type BoundaryFeature = {
  name?: string;
  geometry?: BoundaryGeometry;
};

type MercatorRing = readonly (readonly [number, number])[];

const EARTH_CIRCUMFERENCE_METERS = 40_075_016.68557849;
const TARGET_LANDING_ALTITUDE_METERS = 220;
const SKIP_FADE_SECONDS = 0.45;
const REDUCED_MOTION_DURATION_SECONDS = 1.4;
const MAX_CACHED_OPENING_TILES = 48;

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));
const smoothstep = (v: number): number => {
  const t = clamp01(v);
  return t * t * (3 - 2 * t);
};
const easeInOutCubic = (v: number): number => {
  const t = clamp01(v);
  return t < 0.5 ? 4 * t * t * t : 1 - ((-2 * t + 2) ** 3) * 0.5;
};

/** 经纬度转归一化 Web Mercator 坐标（x, y ∈ [0, 1]，左上角为 (0, 0)）。 */
export function projectLngLatToMercator01(lng: number, lat: number): readonly [number, number] {
  const safeLng = clampLongitude(lng);
  const safeLat = clampLatitude(lat);
  const x = (safeLng + 180) / 360;
  const latRad = (safeLat * Math.PI) / 180;
  const y = (1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) * 0.5;
  return [clamp01(x), clamp01(y)];
}

/** 根据高度（米）和纬度计算等效 Web Mercator 连续缩放级。 */
export function altitudeMetersToMercatorZoom(altitudeMeters: number, latitudeDegrees: number): number {
  const safeAlt = Math.max(100, Number.isFinite(altitudeMeters) ? altitudeMeters : 1_800_000);
  const cosLat = Math.max(0.2, Math.cos((clampLatitude(latitudeDegrees) * Math.PI) / 180));
  // 假定等效垂直视场 45°、参考视口高度 800px，推算每像素地面米数
  const groundSpanMeters = safeAlt * 0.9;
  const idealZoom = Math.log2((EARTH_CIRCUMFERENCE_METERS * cosLat) / Math.max(50, groundSpanMeters));
  return Math.max(1.8, Math.min(17.5, idealZoom));
}

/**
 * 纯函数时间轴求值器：
 * - `overview`（0%..28%）：高空全景 + 真实经纬度飞线汇聚；
 * - `fly-in`（28%..82%）：对数高度俯冲下钻到项目锚点；
 * - `handoff`（82%..100%）：柔和淡出交接 3D 业务场景。
 */
export function computeGisFlyInTimelineFrame(
  elapsedSeconds: number,
  gisFlyIn: SceneOpeningGisFlyInSettings,
  targetLatitudeDegrees: number,
  reducedMotion: boolean,
): GisFlyInTimelineFrame {
  const safeElapsed = Math.max(0, Number.isFinite(elapsedSeconds) ? elapsedSeconds : 0);
  const totalDurationSeconds = reducedMotion
    ? Math.min(gisFlyIn.durationSeconds, REDUCED_MOTION_DURATION_SECONDS)
    : gisFlyIn.durationSeconds;
  const clippedElapsed = Math.min(safeElapsed, totalDurationSeconds);
  const progress = totalDurationSeconds > 0 ? clamp01(clippedElapsed / totalDurationSeconds) : 1;

  const startAlt = Math.max(TARGET_LANDING_ALTITUDE_METERS * 2, gisFlyIn.startAltitudeMeters);
  const startZoom = altitudeMetersToMercatorZoom(startAlt, targetLatitudeDegrees);
  const endZoom = altitudeMetersToMercatorZoom(TARGET_LANDING_ALTITUDE_METERS, targetLatitudeDegrees);

  if (reducedMotion) {
    const isComplete = progress >= 1;
    const handoffProgress = smoothstep((progress - 0.35) / 0.65);
    return {
      phase: isComplete ? 'complete' : progress >= 0.35 ? 'handoff' : 'playing',
      stage: isComplete ? 'complete' : progress >= 0.35 ? 'handoff' : 'fly-in',
      label: isComplete ? '场景已就绪' : progress >= 0.35 ? '进入数字孪生' : gisFlyIn.title || '地理定位就绪',
      progress,
      elapsedSeconds: clippedElapsed,
      totalDurationSeconds,
      chinaHoldElapsedSeconds: 0,
      chinaHoldProgress: 0,
      isPaused: false,
      zoom: endZoom - 1.5 * (1 - handoffProgress),
      altitudeMeters: TARGET_LANDING_ALTITUDE_METERS * (1 + 1.5 * (1 - handoffProgress)),
      flightProgress: 1,
      pulsePhase: (clippedElapsed * 0.8) % 1,
      opacity: isComplete ? 0 : 1 - handoffProgress,
    };
  }

  let stage: GisFlyInStageKind;
  let phase: OpeningPhase;
  let label: string;
  let zoom: number;
  let altitudeMeters: number;
  let flightProgress: number;
  let opacity = 1;

  if (progress >= 1) {
    stage = 'complete';
    phase = 'complete';
    label = '场景已就绪';
    zoom = endZoom;
    altitudeMeters = TARGET_LANDING_ALTITUDE_METERS;
    flightProgress = 1;
    opacity = 0;
  } else if (progress < 0.28) {
    const localT = progress / 0.28;
    stage = 'overview';
    phase = 'routes';
    label = gisFlyIn.title || '全域地理全景';
    const altLog = Math.log(startAlt) - smoothstep(localT) * 0.18;
    altitudeMeters = Math.exp(altLog);
    zoom = altitudeMetersToMercatorZoom(altitudeMeters, targetLatitudeDegrees);
    flightProgress = smoothstep(localT * 1.15);
  } else if (progress < 0.82) {
    const localT = (progress - 0.28) / 0.54;
    const eased = easeInOutCubic(localT);
    stage = 'fly-in';
    phase = 'playing';
    label = localT < 0.5 ? (gisFlyIn.subtitle || '俯冲定位目标区域') : '锁定项目地理锚点';
    const startLogAlt = Math.log(startAlt) - 0.18;
    const endLogAlt = Math.log(TARGET_LANDING_ALTITUDE_METERS);
    altitudeMeters = Math.exp(startLogAlt + (endLogAlt - startLogAlt) * eased);
    zoom = startZoom + (endZoom - startZoom) * eased;
    flightProgress = 1;
  } else {
    const localT = (progress - 0.82) / 0.18;
    const eased = smoothstep(localT);
    stage = 'handoff';
    phase = 'handoff';
    label = '进入数字孪生';
    altitudeMeters = TARGET_LANDING_ALTITUDE_METERS * (1 - 0.15 * eased);
    zoom = endZoom + 0.35 * eased;
    flightProgress = 1;
    opacity = 1 - eased;
  }

  return {
    phase,
    stage,
    label,
    progress,
    elapsedSeconds: clippedElapsed,
    totalDurationSeconds,
    chinaHoldElapsedSeconds: 0,
    chinaHoldProgress: 0,
    isPaused: false,
    zoom,
    altitudeMeters,
    flightProgress,
    pulsePhase: (clippedElapsed * 0.85) % 1,
    opacity,
  };
}

function extractMercatorRings(features: readonly BoundaryFeature[]): MercatorRing[] {
  const rings: MercatorRing[] = [];
  const pushRing = (rawRing: number[][]): void => {
    if (!Array.isArray(rawRing) || rawRing.length < 3) return;
    const projected: [number, number][] = [];
    for (let i = 0; i < rawRing.length; i += 1) {
      const coord = rawRing[i];
      if (!Array.isArray(coord) || coord.length < 2) continue;
      const lng = coord[0];
      const lat = coord[1];
      if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue;
      if (lat < -WEB_MERCATOR_MAX_LATITUDE || lat > WEB_MERCATOR_MAX_LATITUDE) continue;
      const [mx, my] = projectLngLatToMercator01(lng, lat);
      projected.push([mx, my]);
    }
    if (projected.length >= 3) rings.push(projected);
  };

  for (const feature of features) {
    const geom = feature?.geometry;
    if (!geom) continue;
    if (geom.type === 'Polygon' && Array.isArray(geom.coordinates)) {
      if (geom.coordinates[0]) pushRing(geom.coordinates[0]);
    } else if (geom.type === 'MultiPolygon' && Array.isArray(geom.coordinates)) {
      for (const poly of geom.coordinates) {
        if (poly?.[0]) pushRing(poly[0]);
      }
    }
  }
  return rings;
}

function formatAltitudeLabel(altitudeMeters: number): string {
  if (altitudeMeters >= 1000) {
    return `${(altitudeMeters / 1000).toFixed(altitudeMeters >= 100_000 ? 0 : 1)} km`;
  }
  return `${Math.round(altitudeMeters)} m`;
}

/**
 * 动态地理飞行下钻开场运行时：独立覆盖层渲染，不阻塞或接管 Babylon 3D Scene 初始化。
 */
export class GisFlyInOpeningRuntime implements OpeningRuntimeHandle {
  private readonly options: GisFlyInOpeningRuntimeOptions;
  private readonly gisFlyIn: SceneOpeningGisFlyInSettings;
  private readonly reducedMotion: boolean;
  private readonly targetWgs84: { longitude: number; latitude: number };
  private readonly targetTileCrs: { longitude: number; latitude: number };
  private readonly flightsWgs84: readonly { name: string; mx: number; my: number }[];
  private readonly tileBasemapConfig: GisBasemapConfig | null;
  private readonly tileCrs: GisCoordinateSystem;
  private readonly tileMinZoom: number;
  private readonly tileMaxZoom: number;
  private logicalWidth = 1280;
  private logicalHeight = 720;
  private canvasDpr = 1;

  private host: HTMLDivElement | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private titleEl: HTMLHeadingElement | null = null;
  private subtitleEl: HTMLParagraphElement | null = null;
  private hudMetaEl: HTMLDivElement | null = null;
  private pauseButtonEl: HTMLButtonElement | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private previousFocus: HTMLElement | null = null;

  private worldRings: MercatorRing[] = [];
  private chinaRings: MercatorRing[] = [];
  private readonly tileCache = new Map<string, HTMLImageElement | 'loading' | 'failed'>();

  private frameId: number | null = null;
  private running = false;
  private disposed = false;
  private suspended = false;
  private userPaused = false;
  private elapsedSeconds = 0;
  private lastTimeMs = 0;
  private lastProgressEmitMs = -1;
  private skipElapsedSeconds: number | null = null;
  private skipStartOpacity = 1;
  private snapshot: GisFlyInTimelineFrame;

  constructor(options: GisFlyInOpeningRuntimeOptions) {
    this.options = options;
    this.gisFlyIn = normalizeSceneOpeningGisFlyIn(options.settings.gisFlyIn ?? options.settings);
    const motionPref = options.settings.motionPreference ?? this.gisFlyIn.motionPreference;
    this.reducedMotion = motionPref === 'reduced'
      || (motionPref === 'system'
        && typeof matchMedia === 'function'
        && matchMedia('(prefers-reduced-motion: reduce)').matches);

    const target = resolveGisFlyInTarget(this.gisFlyIn, options.gisConfig?.anchor ?? null);
    this.targetWgs84 = convertGeoCrs(target.longitude, target.latitude, target.crs, 'WGS84');

    this.flightsWgs84 = (this.gisFlyIn.showFlights ? this.gisFlyIn.flights : []).map((flight: SceneOpeningGisFlyInFlight) => {
      const wgs = convertGeoCrs(flight.longitude, flight.latitude, this.gisFlyIn.crs, 'WGS84');
      const [mx, my] = projectLngLatToMercator01(wgs.longitude, wgs.latitude);
      return { name: flight.name, mx, my };
    });

    const basemap = options.gisConfig?.basemap;
    const canUseOnlineOrRelative = Boolean(
      basemap
      && basemap.visible
      && (basemap.providerKind === 'online-xyz' || basemap.providerKind === 'platform-relative-xyz')
      && basemap.urlTemplate
      && isSafeGisUrl(basemap.urlTemplate, { allowEditorAsset: false }),
    );
    const canUseOfflineLocal = Boolean(
      basemap
      && basemap.visible
      && basemap.providerKind === 'offline-local-xyz'
      && basemap.localRootUrl
      && isSafeGisUrl(basemap.localRootUrl, { allowEditorAsset: true }),
    );
    if (basemap && (canUseOnlineOrRelative || canUseOfflineLocal)) {
      this.tileBasemapConfig = basemap;
      this.tileCrs = basemap.crs;
      this.tileMinZoom = Math.max(2, basemap.minZoom);
      this.tileMaxZoom = Math.min(18, basemap.maxZoom);
    } else {
      this.tileBasemapConfig = null;
      this.tileCrs = 'WGS84';
      this.tileMinZoom = 2;
      this.tileMaxZoom = 16;
    }
    this.targetTileCrs = convertGeoCrs(
      this.targetWgs84.longitude,
      this.targetWgs84.latitude,
      'WGS84',
      this.tileCrs,
    );

    this.snapshot = computeGisFlyInTimelineFrame(0, this.gisFlyIn, this.targetWgs84.latitude, this.reducedMotion);
  }

  start(): void {
    if (this.running || this.disposed) return;
    if (!this.options.settings.enabled) {
      this.finish();
      return;
    }
    try {
      const container = this.options.container;
      if (!container) throw new Error('地理飞行开场缺少可用展示容器。');
      this.running = true;
      this.previousFocus = typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;

      this.mountOverlayDom(container);
      this.loadVectorBoundaries();
      this.lastTimeMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
      this.renderFrame();
      this.scheduleFrame();
    } catch (error) {
      this.fail(error);
    }
  }

  skip(): void {
    if (!this.running || this.disposed || this.skipElapsedSeconds !== null) return;
    if (this.suspended) {
      this.finish();
      return;
    }
    this.skipElapsedSeconds = 0;
    this.skipStartOpacity = this.snapshot.opacity;
    this.userPaused = false;
    this.lastTimeMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.scheduleFrame();
  }

  pause(): void {
    this.suspended = true;
    this.cancelFrame();
    this.updatePausedSnapshot();
  }

  resume(): void {
    this.suspended = false;
    this.lastTimeMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.updatePausedSnapshot();
    this.scheduleFrame();
  }

  toggleUserPause(): void {
    if (this.disposed || !this.running || this.skipElapsedSeconds !== null) return;
    this.userPaused = !this.userPaused;
    if (this.pauseButtonEl) {
      this.pauseButtonEl.textContent = this.userPaused ? '继续' : '暂停';
    }
    this.lastTimeMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.updatePausedSnapshot();
    if (!this.userPaused) this.scheduleFrame();
    else this.cancelFrame();
  }

  seek(seconds: number): void {
    if (this.disposed || this.skipElapsedSeconds !== null) return;
    const total = this.snapshot.totalDurationSeconds;
    this.elapsedSeconds = Number.isFinite(seconds) ? Math.max(0, Math.min(total, seconds)) : 0;
    this.lastTimeMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.renderFrame();
  }

  getSnapshot(): GisFlyInTimelineFrame {
    return { ...this.snapshot };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.running = false;
    this.cancelFrame();
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.tileCache.clear();
    const ownsFocus = typeof document !== 'undefined' && Boolean(this.host?.contains(document.activeElement));
    this.host?.remove();
    this.host = null;
    this.canvas = null;
    this.ctx = null;
    this.titleEl = null;
    this.subtitleEl = null;
    this.hudMetaEl = null;
    this.pauseButtonEl = null;
    if (ownsFocus && this.previousFocus?.isConnected) {
      this.previousFocus.focus({ preventScroll: true });
    }
    this.previousFocus = null;
  }

  private mountOverlayDom(container: HTMLElement): void {
    const host = document.createElement('div');
    host.className = 'gis-fly-in-opening-host';
    Object.assign(host.style, {
      position: 'absolute',
      inset: '0',
      zIndex: '79',
      overflow: 'hidden',
      background: 'radial-gradient(circle at 50% 42%, #0a1f3d 0%, #040d1e 62%, #020610 100%)',
      color: '#e2f1ff',
      fontFamily: '"Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif',
      userSelect: 'none',
    });

    const canvas = document.createElement('canvas');
    Object.assign(canvas.style, {
      position: 'absolute',
      inset: '0',
      width: '100%',
      height: '100%',
      display: 'block',
    });
    host.appendChild(canvas);

    const header = document.createElement('div');
    Object.assign(header.style, {
      position: 'absolute',
      top: '28px',
      left: '32px',
      right: '180px',
      pointerEvents: 'none',
      textShadow: '0 2px 12px rgba(2, 10, 24, 0.85)',
    });

    const titleEl = document.createElement('h2');
    titleEl.textContent = this.gisFlyIn.title;
    Object.assign(titleEl.style, {
      margin: '0',
      fontSize: '26px',
      fontWeight: '600',
      letterSpacing: '0.08em',
      color: '#f0f9ff',
    });

    const subtitleEl = document.createElement('p');
    subtitleEl.textContent = this.gisFlyIn.subtitle;
    Object.assign(subtitleEl.style, {
      margin: '6px 0 0',
      fontSize: '13px',
      letterSpacing: '0.16em',
      color: 'rgba(186, 230, 253, 0.88)',
    });

    header.appendChild(titleEl);
    header.appendChild(subtitleEl);
    host.appendChild(header);

    const hudMeta = document.createElement('div');
    Object.assign(hudMeta.style, {
      position: 'absolute',
      left: '32px',
      bottom: '24px',
      fontSize: '12px',
      fontFamily: 'Consolas, "SFMono-Regular", monospace',
      letterSpacing: '0.06em',
      color: 'rgba(125, 211, 252, 0.9)',
      background: 'rgba(4, 16, 36, 0.62)',
      border: '1px solid rgba(56, 189, 248, 0.35)',
      borderRadius: '6px',
      padding: '6px 12px',
      pointerEvents: 'none',
    });
    host.appendChild(hudMeta);

    const controls = document.createElement('div');
    Object.assign(controls.style, {
      position: 'absolute',
      right: '24px',
      bottom: '24px',
      display: 'flex',
      gap: '8px',
      zIndex: '2',
    });

    const buttonStyle: Partial<CSSStyleDeclaration> = {
      background: 'rgba(8, 25, 52, 0.78)',
      color: '#e0f2fe',
      border: '1px solid rgba(56, 189, 248, 0.5)',
      borderRadius: '6px',
      padding: '6px 14px',
      fontSize: '12px',
      cursor: 'pointer',
    };

    const pauseBtn = document.createElement('button');
    pauseBtn.type = 'button';
    pauseBtn.textContent = '暂停';
    Object.assign(pauseBtn.style, buttonStyle);
    pauseBtn.onclick = () => this.toggleUserPause();
    controls.appendChild(pauseBtn);
    this.pauseButtonEl = pauseBtn;

    if (this.options.settings.allowSkip) {
      const skipBtn = document.createElement('button');
      skipBtn.type = 'button';
      skipBtn.textContent = '跳过开场';
      Object.assign(skipBtn.style, buttonStyle);
      skipBtn.onclick = () => {
        if (this.options.onSkip) this.options.onSkip();
        else this.skip();
      };
      controls.appendChild(skipBtn);
    }

    host.appendChild(controls);
    container.appendChild(host);

    this.host = host;
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.titleEl = titleEl;
    this.subtitleEl = subtitleEl;
    this.hudMetaEl = hudMeta;

    this.syncCanvasSize();
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        this.syncCanvasSize();
        this.renderFrame();
      });
      this.resizeObserver.observe(host);
    }
  }

  private syncCanvasSize(): void {
    if (!this.host || !this.canvas) return;
    const rect = this.host.getBoundingClientRect();
    const dpr = typeof window !== 'undefined' ? Math.min(2, Math.max(1, window.devicePixelRatio || 1)) : 1;
    const logicalWidth = Math.max(1, Math.round(rect.width || 1280));
    const logicalHeight = Math.max(1, Math.round(rect.height || 720));
    const pixelWidth = Math.max(1, Math.round(logicalWidth * dpr));
    const pixelHeight = Math.max(1, Math.round(logicalHeight * dpr));
    this.logicalWidth = logicalWidth;
    this.logicalHeight = logicalHeight;
    this.canvasDpr = dpr;
    if (this.canvas.width !== pixelWidth || this.canvas.height !== pixelHeight) {
      this.canvas.width = pixelWidth;
      this.canvas.height = pixelHeight;
    }
  }

  private loadVectorBoundaries(): void {
    // 动态懒加载国界与省界轮廓，确保零首屏主包体积且离线环境永不白屏
    void Promise.all([
      import('./data/worldCountryBoundaries.json').catch(() => ({ default: [] })),
      import('./data/chinaProvinceBoundaries.json').catch(() => ({ default: [] })),
    ]).then(([worldMod, chinaMod]) => {
      if (this.disposed) return;
      const worldRaw = Array.isArray(worldMod.default) ? (worldMod.default as BoundaryFeature[]) : [];
      const chinaRaw = Array.isArray(chinaMod.default) ? (chinaMod.default as BoundaryFeature[]) : [];
      this.worldRings = extractMercatorRings(worldRaw);
      this.chinaRings = extractMercatorRings(chinaRaw);
      this.renderFrame();
    });
  }

  private cancelFrame(): void {
    if (this.frameId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.frameId);
    }
    this.frameId = null;
  }

  private scheduleFrame(): void {
    if (
      this.frameId !== null
      || !this.running
      || this.disposed
      || this.suspended
      || this.userPaused
      || typeof requestAnimationFrame !== 'function'
    ) {
      return;
    }
    this.frameId = requestAnimationFrame(() => {
      this.frameId = null;
      this.tick();
      this.scheduleFrame();
    });
  }

  private tick(): void {
    if (!this.running || this.disposed) return;
    try {
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const dt = Math.min(0.1, Math.max(0, (now - this.lastTimeMs) / 1000));
      this.lastTimeMs = now;
      if (!this.suspended && !this.userPaused) {
        if (this.skipElapsedSeconds !== null) {
          this.skipElapsedSeconds += dt;
        } else {
          this.elapsedSeconds += dt;
        }
      }
      if (
        this.elapsedSeconds >= this.snapshot.totalDurationSeconds
        || (this.skipElapsedSeconds !== null && this.skipElapsedSeconds >= SKIP_FADE_SECONDS)
      ) {
        this.finish();
        return;
      }
      this.renderFrame();
    } catch (error) {
      this.fail(error);
    }
  }

  private updatePausedSnapshot(): void {
    const isPaused = this.suspended || this.userPaused;
    this.snapshot = { ...this.snapshot, isPaused };
    this.options.onProgress?.(this.getSnapshot());
  }

  private renderFrame(): void {
    if (this.disposed) return;
    const baseFrame = computeGisFlyInTimelineFrame(
      this.elapsedSeconds,
      this.gisFlyIn,
      this.targetWgs84.latitude,
      this.reducedMotion,
    );
    const isPaused = this.suspended || this.userPaused;
    const skipT = this.skipElapsedSeconds === null ? 0 : clamp01(this.skipElapsedSeconds / SKIP_FADE_SECONDS);
    const effectiveOpacity = this.skipElapsedSeconds === null
      ? baseFrame.opacity
      : this.skipStartOpacity * (1 - smoothstep(skipT));
    const frame: GisFlyInTimelineFrame = {
      ...baseFrame,
      isPaused,
      opacity: effectiveOpacity,
      ...(this.skipElapsedSeconds !== null ? { phase: 'handoff', stage: 'handoff', label: '进入数字孪生' } : {}),
    };
    this.snapshot = frame;

    if (this.host) {
      this.host.style.opacity = String(clamp01(effectiveOpacity));
    }
    if (this.hudMetaEl) {
      this.hudMetaEl.textContent =
        `LON ${this.targetWgs84.longitude.toFixed(4)}°  LAT ${this.targetWgs84.latitude.toFixed(4)}°`
        + `  |  ALT ${formatAltitudeLabel(frame.altitudeMeters)}  |  Z${frame.zoom.toFixed(1)}`;
    }
    if (this.titleEl && this.subtitleEl) {
      const textFade = frame.stage === 'handoff' ? clamp01(1 - (frame.progress - 0.82) / 0.14) : 1;
      this.titleEl.style.opacity = String(textFade);
      this.subtitleEl.style.opacity = String(textFade);
    }

    this.drawCanvas(frame);

    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (now - this.lastProgressEmitMs >= 50 || isPaused || frame.phase === 'complete') {
      this.lastProgressEmitMs = now;
      this.options.onProgress?.(this.getSnapshot());
    }
  }

  private drawCanvas(frame: GisFlyInTimelineFrame): void {
    const ctx = this.ctx;
    const canvas = this.canvas;
    if (!ctx || !canvas) return;
    const width = this.logicalWidth;
    const height = this.logicalHeight;
    if (width <= 0 || height <= 0) return;

    // 显式按设备像素比缩放坐标系，保证 150%/200% 高分屏字体、线宽与准星保持清晰且比例一致
    ctx.setTransform(this.canvasDpr, 0, 0, this.canvasDpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    // 1. 深空科技渐变底色
    const bgGrad = ctx.createRadialGradient(
      width * 0.5,
      height * 0.48,
      width * 0.04,
      width * 0.5,
      height * 0.5,
      Math.max(width, height) * 0.72,
    );
    bgGrad.addColorStop(0, '#0a2244');
    bgGrad.addColorStop(0.55, '#051227');
    bgGrad.addColorStop(1, '#020712');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, width, height);

    const [centerMx, centerMy] = projectLngLatToMercator01(this.targetWgs84.longitude, this.targetWgs84.latitude);
    const [tileCenterMx, tileCenterMy] = this.tileCrs === 'GCJ02'
      ? projectLngLatToMercator01(this.targetTileCrs.longitude, this.targetTileCrs.latitude)
      : [centerMx, centerMy];
    const worldSizePx = 256 * (2 ** frame.zoom) * (Math.min(width, height) / 720);
    const toScreen = (mx: number, my: number): readonly [number, number] => {
      let dx = mx - centerMx;
      if (dx > 0.5) dx -= 1;
      if (dx < -0.5) dx += 1;
      const sx = width * 0.5 + dx * worldSizePx;
      const sy = height * 0.5 + (my - centerMy) * worldSizePx;
      return [sx, sy];
    };

    // 2. 可选叠加底图瓦片（按底图自身 CRS 对齐中心并支持离线目录；失败优雅降级绝不白屏）
    if (this.tileBasemapConfig) {
      this.drawBasemapTiles(ctx, width, height, tileCenterMx, tileCenterMy, frame.zoom, worldSizePx);
    }

    // 3. 科技经纬网格
    this.drawGraticule(ctx, width, height, toScreen, frame.zoom);

    // 4. 真实国界与省界轮廓（Web Mercator 投影）
    if (this.worldRings.length > 0) {
      this.drawMercatorRings(
        ctx,
        width,
        height,
        this.worldRings,
        toScreen,
        'rgba(18, 65, 118, 0.28)',
        'rgba(56, 189, 248, 0.36)',
        1.1,
      );
    }
    if (this.chinaRings.length > 0) {
      this.drawMercatorRings(
        ctx,
        width,
        height,
        this.chinaRings,
        toScreen,
        'rgba(14, 116, 144, 0.22)',
        'rgba(103, 232, 249, 0.68)',
        1.4,
      );
    }

    // 5. 真实经纬度动态弧形发光飞线
    const [targetSx, targetSy] = toScreen(centerMx, centerMy);
    if (this.flightsWgs84.length > 0 && frame.flightProgress > 0) {
      this.drawFlightArcs(ctx, targetSx, targetSy, toScreen, frame);
    }

    // 6. 项目地理锚点目标标靶与脉冲波纹
    this.drawTargetBeacon(ctx, targetSx, targetSy, frame);
  }

  private drawBasemapTiles(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    centerMx: number,
    centerMy: number,
    zoom: number,
    worldSizePx: number,
  ): void {
    const basemap = this.tileBasemapConfig;
    if (!basemap || typeof Image === 'undefined') return;
    const z = Math.max(this.tileMinZoom, Math.min(this.tileMaxZoom, Math.round(zoom)));
    const tileCount = 2 ** z;
    const tilePx = worldSizePx / tileCount;
    if (!Number.isFinite(tilePx) || tilePx < 32 || tilePx > 4096) return;

    const halfW = width * 0.5 / tilePx + 1;
    const halfH = height * 0.5 / tilePx + 1;
    const centerTileX = centerMx * tileCount;
    const centerTileY = centerMy * tileCount;
    const minTx = Math.floor(centerTileX - halfW);
    const maxTx = Math.floor(centerTileX + halfW);
    const minTy = Math.max(0, Math.floor(centerTileY - halfH));
    const maxTy = Math.min(tileCount - 1, Math.floor(centerTileY + halfH));

    // 单帧控制最大请求瓦片量，防止高空/切换瞬间产生网络风暴
    if ((maxTx - minTx + 1) * (maxTy - minTy + 1) > 25) return;

    ctx.save();
    ctx.globalAlpha = 0.62;
    for (let ty = minTy; ty <= maxTy; ty += 1) {
      for (let tx = minTx; tx <= maxTx; tx += 1) {
        const wrappedTx = ((tx % tileCount) + tileCount) % tileCount;
        const key = `${z}/${wrappedTx}/${ty}`;
        const cached = this.tileCache.get(key);
        const sx = width * 0.5 + (tx - centerTileX) * tilePx;
        const sy = height * 0.5 + (ty - centerTileY) * tilePx;
        if (cached && cached !== 'loading' && cached !== 'failed') {
          ctx.drawImage(cached, sx, sy, tilePx + 0.5, tilePx + 0.5);
        } else if (!cached) {
          const url = resolveBasemapTileUrl(
            basemap,
            z,
            wrappedTx,
            ty,
            this.options.pageBaseUrl,
            this.options.platformBaseUrl,
          );
          if (url) this.requestTileImage(key, url);
        }
      }
    }
    ctx.restore();
  }

  private requestTileImage(key: string, url: string): void {
    if (this.tileCache.size >= MAX_CACHED_OPENING_TILES) {
      const oldestKey = this.tileCache.keys().next().value;
      if (oldestKey) this.tileCache.delete(oldestKey);
    }
    this.tileCache.set(key, 'loading');
    const img = new Image();
    // Canvas 2D 仅执行 drawImage 不读取像素，不设置 crossOrigin='anonymous' 以免拦截无 CORS 头的在线/内网瓦片
    img.referrerPolicy = 'no-referrer';
    img.onload = () => {
      if (!this.disposed) this.tileCache.set(key, img);
    };
    img.onerror = () => {
      if (!this.disposed) this.tileCache.set(key, 'failed');
    };
    img.src = url;
  }

  private drawGraticule(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    toScreen: (mx: number, my: number) => readonly [number, number],
    zoom: number,
  ): void {
    const stepDeg = zoom < 4 ? 15 : zoom < 7 ? 5 : zoom < 10 ? 1 : 0.1;
    ctx.save();
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.12)';
    ctx.lineWidth = 1;
    const minLng = Math.floor((this.targetWgs84.longitude - stepDeg * 12) / stepDeg) * stepDeg;
    const maxLng = Math.ceil((this.targetWgs84.longitude + stepDeg * 12) / stepDeg) * stepDeg;
    const minLat = Math.max(-80, Math.floor((this.targetWgs84.latitude - stepDeg * 8) / stepDeg) * stepDeg);
    const maxLat = Math.min(80, Math.ceil((this.targetWgs84.latitude + stepDeg * 8) / stepDeg) * stepDeg);

    ctx.beginPath();
    for (let lng = minLng; lng <= maxLng; lng += stepDeg) {
      const [x1, y1] = toScreen(...projectLngLatToMercator01(lng, minLat));
      const [x2, y2] = toScreen(...projectLngLatToMercator01(lng, maxLat));
      if (x1 < -width || x1 > width * 2) continue;
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
    }
    for (let lat = minLat; lat <= maxLat; lat += stepDeg) {
      const [x1, y1] = toScreen(...projectLngLatToMercator01(minLng, lat));
      const [x2, y2] = toScreen(...projectLngLatToMercator01(maxLng, lat));
      if (y1 < -height || y1 > height * 2) continue;
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
    }
    ctx.stroke();
    ctx.restore();
  }

  private drawMercatorRings(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    rings: readonly MercatorRing[],
    toScreen: (mx: number, my: number) => readonly [number, number],
    fillStyle: string,
    strokeStyle: string,
    lineWidth: number,
  ): void {
    ctx.save();
    ctx.fillStyle = fillStyle;
    ctx.strokeStyle = strokeStyle;
    ctx.lineWidth = lineWidth;

    const margin = Math.max(width, height) * 0.5;
    for (let r = 0; r < rings.length; r += 1) {
      const ring = rings[r];
      ctx.beginPath();
      let started = false;
      let anyInView = false;
      for (let i = 0; i < ring.length; i += 1) {
        const [sx, sy] = toScreen(ring[i][0], ring[i][1]);
        if (sx >= -margin && sx <= width + margin && sy >= -margin && sy <= height + margin) {
          anyInView = true;
        }
        if (!started) {
          ctx.moveTo(sx, sy);
          started = true;
        } else {
          ctx.lineTo(sx, sy);
        }
      }
      if (!anyInView) continue;
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawFlightArcs(
    ctx: CanvasRenderingContext2D,
    targetSx: number,
    targetSy: number,
    toScreen: (mx: number, my: number) => readonly [number, number],
    frame: GisFlyInTimelineFrame,
  ): void {
    ctx.save();
    const fadeForZoom = frame.stage === 'fly-in' ? clamp01(1 - (frame.progress - 0.5) / 0.32) : 1;
    if (fadeForZoom <= 0.02) {
      ctx.restore();
      return;
    }
    ctx.globalAlpha = fadeForZoom;

    ctx.font = '12px "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif';
    const labelInputs: FlightLabelPlacementInput[] = [];

    for (let i = 0; i < this.flightsWgs84.length; i += 1) {
      const flight = this.flightsWgs84[i];
      const [sx, sy] = toScreen(flight.mx, flight.my);
      const dist = Math.hypot(targetSx - sx, targetSy - sy);
      if (dist < 12) continue;

      const midX = (sx + targetSx) * 0.5;
      const midY = (sy + targetSy) * 0.5 - Math.min(220, dist * 0.28);

      // 发光弧线底轨
      const grad = ctx.createLinearGradient(sx, sy, targetSx, targetSy);
      grad.addColorStop(0, 'rgba(56, 189, 248, 0.25)');
      grad.addColorStop(0.55, 'rgba(34, 211, 238, 0.9)');
      grad.addColorStop(1, 'rgba(250, 204, 21, 0.95)');

      ctx.strokeStyle = grad;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      const steps = 28;
      const drawLimit = Math.max(1, Math.floor(steps * frame.flightProgress));
      for (let s = 0; s <= drawLimit; s += 1) {
        const t = s / steps;
        const omt = 1 - t;
        const px = omt * omt * sx + 2 * omt * t * midX + t * t * targetSx;
        const py = omt * omt * sy + 2 * omt * t * midY + t * t * targetSy;
        if (s === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();

      // 沿弧线移动的脉冲光头
      const pulseT = (frame.pulsePhase + i * 0.17) % 1;
      const headT = Math.min(frame.flightProgress, pulseT);
      const omt = 1 - headT;
      const hx = omt * omt * sx + 2 * omt * headT * midX + headT * headT * targetSx;
      const hy = omt * omt * sy + 2 * omt * headT * midY + headT * headT * targetSy;
      ctx.fillStyle = '#fef08a';
      ctx.beginPath();
      ctx.arc(hx, hy, 4.2, 0, Math.PI * 2);
      ctx.fill();

      // 出发城市端点
      ctx.fillStyle = '#38bdf8';
      ctx.beginPath();
      ctx.arc(sx, sy, 3.2, 0, Math.PI * 2);
      ctx.fill();

      if (sx >= -40 && sx <= this.logicalWidth + 40 && sy >= -40 && sy <= this.logicalHeight + 40) {
        const measuredW = ctx.measureText(flight.name).width;
        labelInputs.push({
          name: flight.name,
          anchorX: sx,
          anchorY: sy,
          textWidth: measuredW,
          textHeight: 14,
        });
      }
    }

    // 2D 碰撞避让后统一绘制出发城市中文标签
    const placements = layoutFlightLabelsWithoutOverlap(
      labelInputs,
      { x: targetSx, y: targetSy },
      { width: this.logicalWidth, height: this.logicalHeight },
    );
    ctx.textBaseline = 'middle';
    for (const label of placements) {
      ctx.fillStyle = 'rgba(4, 16, 36, 0.72)';
      ctx.fillRect(label.x, label.y, label.width, label.height);
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.35)';
      ctx.lineWidth = 1;
      ctx.strokeRect(label.x, label.y, label.width, label.height);
      ctx.fillStyle = 'rgba(224, 242, 254, 0.94)';
      ctx.fillText(label.name, label.x + 5, label.y + label.height * 0.5);
    }
    ctx.restore();
  }

  private drawTargetBeacon(
    ctx: CanvasRenderingContext2D,
    targetSx: number,
    targetSy: number,
    frame: GisFlyInTimelineFrame,
  ): void {
    ctx.save();
    for (let ringIdx = 0; ringIdx < 2; ringIdx += 1) {
      const p = (frame.pulsePhase + ringIdx * 0.5) % 1;
      const radius = 10 + p * 44;
      ctx.strokeStyle = `rgba(34, 211, 238, ${(1 - p) * 0.85})`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(targetSx, targetSy, radius, 0, Math.PI * 2);
      ctx.stroke();
    }

    // 十字瞄准刻度
    ctx.strokeStyle = 'rgba(250, 204, 21, 0.85)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(targetSx - 16, targetSy);
    ctx.lineTo(targetSx - 6, targetSy);
    ctx.moveTo(targetSx + 6, targetSy);
    ctx.lineTo(targetSx + 16, targetSy);
    ctx.moveTo(targetSx, targetSy - 16);
    ctx.lineTo(targetSx, targetSy - 6);
    ctx.moveTo(targetSx, targetSy + 6);
    ctx.lineTo(targetSx, targetSy + 16);
    ctx.stroke();

    ctx.fillStyle = '#facc15';
    ctx.beginPath();
    ctx.arc(targetSx, targetSy, 4.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  private finish(): void {
    if (this.disposed) return;
    this.snapshot = {
      ...computeGisFlyInTimelineFrame(
        this.snapshot.totalDurationSeconds,
        this.gisFlyIn,
        this.targetWgs84.latitude,
        this.reducedMotion,
      ),
      isPaused: false,
    };
    try {
      this.dispose();
      this.options.onProgress?.(this.getSnapshot());
    } catch (error) {
      this.notifyFailure(error);
      return;
    }
    this.options.onComplete();
  }

  private fail(error: unknown): void {
    if (this.disposed) return;
    try {
      this.dispose();
    } catch (cleanupError) {
      console.warn('[GisFlyInOpeningRuntime] 开场释放异常', cleanupError);
    }
    this.notifyFailure(error);
  }

  private notifyFailure(error: unknown): void {
    if (this.options.onError) {
      this.options.onError(error);
    } else {
      console.error('[GisFlyInOpeningRuntime] 地理飞行开场失败，已恢复场景', error);
      this.options.onComplete();
    }
  }
}
