/**
 * 室外 GPS / 北斗实时遥测坐标换算与航向推算纯函数内核（零 Babylon 依赖）。
 *
 * 约定：
 * - 支持 WGS-84 与 GCJ-02 实时投影到场景地理锚点（`geoToLocalMeters`）；
 * - 地理航向角 `headingDegrees` 采用真北顺时针角度（0°=正北、90°=正东、180°=正南、270°=正西）；
 * - 遥测缺失航向角时，依据相邻采样点位移自动推算平滑车头朝向（带最小位移阈值防静止乱转）。
 */

import {
  WEB_MERCATOR_MAX_LATITUDE,
  geoToLocalMeters,
  type GeoAnchorLike,
  type GeoCoordinateSystem,
  type LocalMetersPoint,
} from '../../../../electron/shared/geoTransform.ts';
import {
  isGeoTelemetryCoordinateMode,
  resolveTelemetryGeoFieldKeys,
  type TelemetryGeoFieldMapping,
} from '../../../editor/model/telemetryBinding.ts';
import { readNumberField, type DeviceTelemetryFields } from '../../mqtt/deviceTelemetry.ts';

export type GeoModelForwardAxis = 'x' | '-x' | 'z' | '-z';

export type GeoTelemetrySample = {
  readonly longitude: number;
  readonly latitude: number;
  readonly altitudeMeters: number | null;
  readonly headingDegrees: number | null;
  readonly speed: number | null;
  readonly crs: GeoCoordinateSystem;
};

export type GeoLocalPoseResult = {
  readonly position: LocalMetersPoint;
  readonly sample: GeoTelemetrySample;
};

/** 无显式 heading 时，相邻采样点至少移动该米数才更新推算航向，防止 GPS 静止漂移乱转。 */
export const DEFAULT_GEO_HEADING_MIN_MOVE_METERS = 0.2;

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

export { isGeoTelemetryCoordinateMode };

/** 将遥测坐标模式转换为地理坐标系枚举。 */
export function telemetryCoordinateModeToCrs(mode: 'geo-wgs84' | 'geo-gcj02'): GeoCoordinateSystem {
  return mode === 'geo-gcj02' ? 'GCJ02' : 'WGS84';
}

/** 从标准化遥测字段提取并校验经纬度/海拔/航向/速度。 */
export function extractGeoTelemetrySample(
  fields: DeviceTelemetryFields,
  coordinateMode: 'geo-wgs84' | 'geo-gcj02',
  geoFields?: TelemetryGeoFieldMapping,
): GeoTelemetrySample | null {
  const keys = resolveTelemetryGeoFieldKeys(geoFields);
  const longitude = readNumberField(fields, ...keys.longitude);
  const latitude = readNumberField(fields, ...keys.latitude);
  if (
    longitude === null
    || latitude === null
    || !Number.isFinite(longitude)
    || !Number.isFinite(latitude)
    || longitude < -180
    || longitude > 180
    || latitude < -WEB_MERCATOR_MAX_LATITUDE
    || latitude > WEB_MERCATOR_MAX_LATITUDE
  ) {
    return null;
  }
  const altitudeMeters = readNumberField(fields, ...keys.altitude);
  const headingDegrees = readNumberField(fields, ...keys.heading);
  const speed = readNumberField(fields, ...keys.speed);

  return {
    longitude,
    latitude,
    altitudeMeters: altitudeMeters !== null && Number.isFinite(altitudeMeters) ? altitudeMeters : null,
    headingDegrees: headingDegrees !== null && Number.isFinite(headingDegrees) ? headingDegrees : null,
    speed: speed !== null && Number.isFinite(speed) ? speed : null,
    crs: telemetryCoordinateModeToCrs(coordinateMode),
  };
}

/** 将 GPS 采样点投影为 Babylon 场景局部米制坐标；缺少海拔时保留当前局部 Y 高度。 */
export function projectGeoTelemetrySampleToLocal(
  anchor: GeoAnchorLike,
  sample: GeoTelemetrySample,
  fallbackLocalY = 0,
): LocalMetersPoint {
  const local = geoToLocalMeters(anchor, {
    longitude: sample.longitude,
    latitude: sample.latitude,
    altitudeMeters: sample.altitudeMeters ?? anchor.altitudeMeters,
    crs: sample.crs,
  });
  return {
    x: local.x,
    y: sample.altitudeMeters !== null ? local.y : fallbackLocalY,
    z: local.z,
  };
}

/**
 * 根据局部场景 XZ 平面内相邻两采样点位移推算场景方位角（相对 +Z 顺时针弧度）。
 * 位移小于 `minMoveMeters` 时返回 `null`，保持原有朝向防静止乱转。
 */
export function computeSceneHeadingRadiansFromDisplacement(
  previousPosition: Pick<LocalMetersPoint, 'x' | 'z'>,
  nextPosition: Pick<LocalMetersPoint, 'x' | 'z'>,
  minMoveMeters = DEFAULT_GEO_HEADING_MIN_MOVE_METERS,
): number | null {
  const dx = nextPosition.x - previousPosition.x;
  const dz = nextPosition.z - previousPosition.z;
  const dist = Math.hypot(dx, dz);
  const threshold = Number.isFinite(minMoveMeters) && minMoveMeters > 0
    ? minMoveMeters
    : DEFAULT_GEO_HEADING_MIN_MOVE_METERS;
  if (!Number.isFinite(dist) || dist < threshold) return null;
  // +Z 为 0 弧度，顺时针向 +X 增大：atan2(dx, dz)
  return Math.atan2(dx, dz);
}

/** 根据局部场景位移推算真北顺时针地理航向角（度，[0, 360)）。 */
export function computeGeoHeadingDegreesFromDisplacement(
  previousPosition: Pick<LocalMetersPoint, 'x' | 'z'>,
  nextPosition: Pick<LocalMetersPoint, 'x' | 'z'>,
  northYawDegrees = 0,
  minMoveMeters = DEFAULT_GEO_HEADING_MIN_MOVE_METERS,
): number | null {
  const sceneHeadingRad = computeSceneHeadingRadiansFromDisplacement(
    previousPosition,
    nextPosition,
    minMoveMeters,
  );
  if (sceneHeadingRad === null) return null;
  const rawDeg = sceneHeadingRad * RAD_TO_DEG + (Number.isFinite(northYawDegrees) ? northYawDegrees : 0);
  return ((rawDeg % 360) + 360) % 360;
}

/**
 * 将相对场景 `+Z` 顺时针方位角（弧度）按模型局部车头轴转换为 Babylon `rotation.y`（弧度）。
 *
 * 验证（Babylon 左手系绕 +Y 旋转 α）：
 * - 局部 +Z (0,0,1) → (sin α, 0, cos α) => α = φ
 * - 局部 -Z (0,0,-1) → (-sin α, 0, -cos α) => α = φ + π
 * - 局部 +X (1,0,0) → (cos α, 0, -sin α) => α = φ - π/2
 * - 局部 -X (-1,0,0) → (-cos α, 0, sin α) => α = φ + π/2
 */
export function sceneHeadingRadiansToModelYaw(
  sceneHeadingRadians: number,
  modelForwardAxis: GeoModelForwardAxis = 'z',
): number {
  switch (modelForwardAxis) {
    case 'z':
      return sceneHeadingRadians;
    case '-z':
      return sceneHeadingRadians + Math.PI;
    case 'x':
      return sceneHeadingRadians - Math.PI * 0.5;
    case '-x':
      return sceneHeadingRadians + Math.PI * 0.5;
  }
}

/**
 * 将真北顺时针地理航向角（度，0°=北、90°=东）结合 `anchor.northYawDegrees` 与 `modelForwardAxis`
 * 转换为 Babylon `rotation.y`（弧度）。
 */
export function geoHeadingDegreesToModelYawRadians(
  headingDegrees: number,
  northYawDegrees = 0,
  modelForwardAxis: GeoModelForwardAxis = 'z',
): number {
  const safeHeading = Number.isFinite(headingDegrees) ? headingDegrees : 0;
  const safeNorthYaw = Number.isFinite(northYawDegrees) ? northYawDegrees : 0;
  const sceneHeadingRad = (safeHeading - safeNorthYaw) * DEG_TO_RAD;
  return sceneHeadingRadiansToModelYaw(sceneHeadingRad, modelForwardAxis);
}

/** 计算与参考角最近的等价目标弧度（最短旋转弧，避免 ±π 边界整圈翻转）。 */
export function resolveShortestYawRadians(targetYaw: number, referenceYaw: number): number {
  const delta = targetYaw - referenceYaw;
  return referenceYaw + Math.atan2(Math.sin(delta), Math.cos(delta));
}

/** 对角度做指数平滑插值（最短弧，alpha ∈ (0, 1]）。 */
export function smoothYawRadians(currentYaw: number, targetYaw: number, alpha: number): number {
  const clampedAlpha = Math.max(0, Math.min(1, Number.isFinite(alpha) ? alpha : 1));
  const closest = resolveShortestYawRadians(targetYaw, currentYaw);
  return currentYaw + (closest - currentYaw) * clampedAlpha;
}
