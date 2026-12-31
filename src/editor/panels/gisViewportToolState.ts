import {
  computeGeodesicDistanceMeters,
  computePolygonAreaSquareMeters,
} from '../../../electron/shared/geoTransform.ts';
import type {
  PickedGeoCoordinateResult,
  SceneGisRuntimeMetrics,
} from '../../runtime/babylon/gis/SceneGisRuntime.ts';

export const GIS_VIEWPORT_TOOL_MAX_POINTS = 64;

export type GisViewportToolMode = 'off' | 'pick' | 'measure' | 'area';

export type GisViewportPickedPoint = PickedGeoCoordinateResult & {
  readonly id: string;
  readonly pickedAt: number;
};

export type GisViewportToolSnapshot = {
  readonly mode: GisViewportToolMode;
  readonly points: readonly GisViewportPickedPoint[];
  readonly segmentDistancesMeters: readonly number[];
  readonly totalDistanceMeters: number;
  readonly perimeterMeters: number;
  readonly areaSquareMeters: number;
  readonly notice: string | null;
};

export type PickedGisVectorFeatureInfo = {
  readonly layerId: string;
  readonly layerName: string;
  readonly featureKind: 'point' | 'line' | 'polygon';
  readonly properties: Readonly<Record<string, unknown>>;
  readonly localMeters: { readonly x: number; readonly y: number; readonly z: number };
  readonly pickedAt: number;
};

export type GisPanelRuntimeAction =
  | { readonly kind: 'focus-anchor' }
  | { readonly kind: 'focus-tileset'; readonly layerId: string }
  | { readonly kind: 'focus-vector'; readonly layerId: string }
  | { readonly kind: 'retry-basemap' }
  | { readonly kind: 'refresh-basemap' }
  | { readonly kind: 'retry-tileset'; readonly layerId: string }
  | { readonly kind: 'retry-vector'; readonly layerId: string }
  | { readonly kind: 'focus-geofence-device'; readonly deviceKey: string };

let pointSeq = 0;

function computeMetricsForPoints(
  mode: GisViewportToolMode,
  points: readonly GisViewportPickedPoint[],
): {
  segmentDistancesMeters: readonly number[];
  totalDistanceMeters: number;
  perimeterMeters: number;
  areaSquareMeters: number;
} {
  const segmentDistances: number[] = [];
  let total = 0;
  for (let i = 1; i < points.length; i += 1) {
    const prev = points[i - 1].wgs84;
    const curr = points[i].wgs84;
    const dist = computeGeodesicDistanceMeters(
      { longitude: prev.longitude, latitude: prev.latitude, altitudeMeters: prev.altitudeMeters, crs: 'WGS84' },
      { longitude: curr.longitude, latitude: curr.latitude, altitudeMeters: curr.altitudeMeters, crs: 'WGS84' },
    );
    segmentDistances.push(dist);
    total += dist;
  }

  let perimeterMeters = total;
  let areaSquareMeters = 0;
  if (mode === 'area' && points.length >= 3) {
    const first = points[0].wgs84;
    const last = points[points.length - 1].wgs84;
    const closingDist = computeGeodesicDistanceMeters(
      { longitude: last.longitude, latitude: last.latitude, altitudeMeters: last.altitudeMeters, crs: 'WGS84' },
      { longitude: first.longitude, latitude: first.latitude, altitudeMeters: first.altitudeMeters, crs: 'WGS84' },
    );
    perimeterMeters = total + closingDist;
    areaSquareMeters = computePolygonAreaSquareMeters(
      points.map((pt) => ({
        longitude: pt.wgs84.longitude,
        latitude: pt.wgs84.latitude,
        altitudeMeters: pt.wgs84.altitudeMeters,
        crs: 'WGS84' as const,
      })),
    );
  }

  return {
    segmentDistancesMeters: Object.freeze(segmentDistances),
    totalDistanceMeters: total,
    perimeterMeters,
    areaSquareMeters,
  };
}

let snapshot: GisViewportToolSnapshot = Object.freeze({
  mode: 'off',
  points: Object.freeze([]),
  segmentDistancesMeters: Object.freeze([]),
  totalDistanceMeters: 0,
  perimeterMeters: 0,
  areaSquareMeters: 0,
  notice: null,
});

const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

export function subscribeGisViewportTool(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getGisViewportToolSnapshot(): GisViewportToolSnapshot {
  return snapshot;
}

/** 切换视口 GIS 交互工具模式；每次切换模式都会自动清空旧采点以防跨模式串脏数据。 */
export function setGisViewportToolMode(mode: GisViewportToolMode): void {
  if (snapshot.mode === mode) return;
  snapshot = Object.freeze({
    mode,
    points: Object.freeze([]),
    segmentDistancesMeters: Object.freeze([]),
    totalDistanceMeters: 0,
    perimeterMeters: 0,
    areaSquareMeters: 0,
    notice: null,
  });
  emit();
}

export function stopGisViewportTool(): void {
  setGisViewportToolMode('off');
}

export function clearGisViewportToolPoints(): void {
  if (snapshot.points.length === 0 && !snapshot.notice) return;
  snapshot = Object.freeze({
    ...snapshot,
    points: Object.freeze([]),
    segmentDistancesMeters: Object.freeze([]),
    totalDistanceMeters: 0,
    perimeterMeters: 0,
    areaSquareMeters: 0,
    notice: null,
  });
  emit();
}

/** 撤销上一个量测采点并重新计算距离、周长与面积；无点可撤时安全无操作。 */
export function undoLastGisViewportPickedPoint(): boolean {
  if (snapshot.mode === 'off' || snapshot.points.length === 0) return false;
  const nextPoints = snapshot.points.slice(0, -1);
  const metrics = computeMetricsForPoints(snapshot.mode, nextPoints);
  snapshot = Object.freeze({
    mode: snapshot.mode,
    points: Object.freeze(nextPoints),
    ...metrics,
    notice: null,
  });
  emit();
  return true;
}

export function setGisViewportToolNotice(notice: string | null): void {
  if (snapshot.notice === notice) return;
  snapshot = Object.freeze({ ...snapshot, notice });
  emit();
}

/** 记录视口中点击命中的地理坐标点；pick 保留最新单点，measure/area 追加顶点并在达 64 点上限时明确提示。 */
export function recordGisViewportPickedPoint(picked: PickedGeoCoordinateResult): void {
  if (snapshot.mode === 'off') return;
  const entry: GisViewportPickedPoint = {
    ...picked,
    id: `gis_pt_${++pointSeq}`,
    pickedAt: Date.now(),
  };

  if (snapshot.mode === 'pick') {
    snapshot = Object.freeze({
      mode: 'pick',
      points: Object.freeze([entry]),
      segmentDistancesMeters: Object.freeze([]),
      totalDistanceMeters: 0,
      perimeterMeters: 0,
      areaSquareMeters: 0,
      notice: null,
    });
    emit();
    return;
  }

  if (snapshot.points.length >= GIS_VIEWPORT_TOOL_MAX_POINTS) {
    setGisViewportToolNotice(
      `已达单次量测上限（${GIS_VIEWPORT_TOOL_MAX_POINTS} 点），请先撤销或清空后再继续采点。`,
    );
    return;
  }

  const nextPoints = [...snapshot.points, entry];
  const metrics = computeMetricsForPoints(snapshot.mode, nextPoints);

  snapshot = Object.freeze({
    mode: snapshot.mode,
    points: Object.freeze(nextPoints),
    ...metrics,
    notice: null,
  });
  emit();
}

// ---- 低频 GIS 运行时诊断快照槽（仅供 SceneGisPanel 与 HUD 订阅，不触发编辑器顶层重绘） ----
let runtimeMetricsSnapshot: SceneGisRuntimeMetrics | null = null;
const metricsListeners = new Set<() => void>();

export function publishGisRuntimeMetrics(next: SceneGisRuntimeMetrics | null): void {
  if (next === null && runtimeMetricsSnapshot === null) return;
  runtimeMetricsSnapshot = next;
  for (const listener of metricsListeners) listener();
}

export function subscribeGisRuntimeMetrics(listener: () => void): () => void {
  metricsListeners.add(listener);
  return () => metricsListeners.delete(listener);
}

export function getGisRuntimeMetricsSnapshot(): SceneGisRuntimeMetrics | null {
  return runtimeMetricsSnapshot;
}

// ---- 桌面端中台预览基址槽（供 SceneGisPanel 与 SceneViewPanel 共享，不写入场景文件） ----
let platformBaseUrlSnapshot = '';
const platformBaseUrlListeners = new Set<() => void>();

export function publishGisPlatformBaseUrl(nextBaseUrl: string | null | undefined): void {
  const normalized = typeof nextBaseUrl === 'string' ? nextBaseUrl.trim() : '';
  if (normalized === platformBaseUrlSnapshot) return;
  platformBaseUrlSnapshot = normalized;
  for (const listener of platformBaseUrlListeners) listener();
}

export function subscribeGisPlatformBaseUrl(listener: () => void): () => void {
  platformBaseUrlListeners.add(listener);
  return () => platformBaseUrlListeners.delete(listener);
}

export function getGisPlatformBaseUrlSnapshot(): string {
  return platformBaseUrlSnapshot;
}

// ---- GeoJSON 可拾取图层属性只读浮卡状态槽 ----
let pickedVectorFeatureSnapshot: PickedGisVectorFeatureInfo | null = null;
const vectorFeatureListeners = new Set<() => void>();

export function publishPickedGisVectorFeature(next: PickedGisVectorFeatureInfo | null): void {
  if (next === null && pickedVectorFeatureSnapshot === null) return;
  pickedVectorFeatureSnapshot = next;
  for (const listener of vectorFeatureListeners) listener();
}

export function subscribePickedGisVectorFeature(listener: () => void): () => void {
  vectorFeatureListeners.add(listener);
  return () => vectorFeatureListeners.delete(listener);
}

export function getPickedGisVectorFeatureSnapshot(): PickedGisVectorFeatureInfo | null {
  return pickedVectorFeatureSnapshot;
}

// ---- 面板指令直通通道（聚焦锚点/图层/设备、重试瓦片/图层，零 Zustand 顶层抖动） ----
const panelActionListeners = new Set<(action: GisPanelRuntimeAction) => void>();

export function dispatchGisPanelRuntimeAction(action: GisPanelRuntimeAction): void {
  for (const listener of panelActionListeners) listener(action);
}

export function subscribeGisPanelRuntimeActions(
  listener: (action: GisPanelRuntimeAction) => void,
): () => void {
  panelActionListeners.add(listener);
  return () => panelActionListeners.delete(listener);
}

// ---- 当前运行时已加载 GeoJSON 电子围栏读取器（供 GPS 试跑器联动，零 Babylon 渲染耦合） ----
import type { GeofencePolygon } from '../../runtime/babylon/gis/gisGeofenceEvaluator.ts';

let geoJsonFencesProvider: (() => readonly GeofencePolygon[]) | null = null;

export function registerGisGeoJsonFencesProvider(
  provider: (() => readonly GeofencePolygon[]) | null,
): () => void {
  geoJsonFencesProvider = provider;
  return () => {
    if (geoJsonFencesProvider === provider) geoJsonFencesProvider = null;
  };
}

export function readActiveGisGeoJsonFences(): readonly GeofencePolygon[] {
  return geoJsonFencesProvider ? geoJsonFencesProvider() : [];
}
