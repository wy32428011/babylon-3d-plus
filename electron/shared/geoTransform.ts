/**
 * 纯算法 GIS 坐标转换与天文日照数学引擎（零外部依赖，跨 Electron 主进程与浏览器渲染进程复用）。
 *
 * 坐标系约定：
 * - 地理坐标：WGS-84 与 GCJ-02（火星坐标系），经度 [-180, 180]，纬度 [-85.05112878, 85.05112878]，海拔单位米。
 * - Babylon.js 局部场景坐标（左手系 Y-up，米制）：
 *   当 northYawDegrees = 0 时，+X 指向正东（East），+Z 指向正北（North），+Y 指向天顶（Up）。
 *   当 northYawDegrees != 0 时，场景 +Z 相对正北顺时针旋转 northYawDegrees 度，
 *   因此局部坐标 (lx, ly, lz) 与标准 ENU (east, up, north) 满足刚体平面旋转关系。
 */

export type GeoCoordinateSystem = 'WGS84' | 'GCJ02';

export type GeoPoint = {
  readonly longitude: number;
  readonly latitude: number;
  readonly altitudeMeters?: number;
  readonly crs?: GeoCoordinateSystem;
};

export type GeoAnchorLike = {
  readonly longitude: number;
  readonly latitude: number;
  readonly altitudeMeters: number;
  readonly northYawDegrees: number;
  readonly crs: GeoCoordinateSystem;
};

export type LocalMetersPoint = {
  readonly x: number;
  readonly y: number;
  readonly z: number;
};

export type EcefPoint = {
  readonly x: number;
  readonly y: number;
  readonly z: number;
};

export type TileCoordinate = {
  readonly z: number;
  readonly x: number;
  readonly y: number;
};

export type GeoBounds = {
  readonly west: number;
  readonly south: number;
  readonly east: number;
  readonly north: number;
};

export type LocalTileRectMeters = {
  readonly z: number;
  readonly x: number;
  readonly y: number;
  readonly centerX: number;
  readonly centerZ: number;
  readonly widthMeters: number;
  readonly heightMeters: number;
  readonly yawRadians: number;
  readonly corners: readonly [LocalMetersPoint, LocalMetersPoint, LocalMetersPoint, LocalMetersPoint];
};

export type EcefToLocalTransform = {
  /** 锚点对应的 WGS-84 ECEF 原点（双精度米），用于渲染前做 Float64 减法消除浮点抖动。 */
  readonly anchorEcef: EcefPoint;
  /** 16 浮点数列主序 4×4 变换矩阵（将相对 ECEF 差值直接变换为 Babylon 左手局部米制坐标）。 */
  readonly columnMajorMatrix: readonly number[];
  /** 16 浮点数行主序 4×4 变换矩阵（兼容 Babylon.Matrix.FromArray 行向量右乘约定）。 */
  readonly rowMajorMatrix: readonly number[];
  /** 局部 +X（场景东向）在 ECEF 中的单位基向量。 */
  readonly axisXInEcef: EcefPoint;
  /** 局部 +Y（场景天顶向）在 ECEF 中的单位基向量。 */
  readonly axisYInEcef: EcefPoint;
  /** 局部 +Z（场景北向）在 ECEF 中的单位基向量。 */
  readonly axisZInEcef: EcefPoint;
};

export type SolarAnglesResult = {
  /** 真太阳方位角（度，0°=正北，90°=正东，180°=正南，270°=正西）。 */
  readonly azimuthDegrees: number;
  /** 太阳高度角（度，-90°..90°，大于 0° 表示位于地平线以上）。 */
  readonly elevationDegrees: number;
  /** 结合 anchor.northYawDegrees 换算后的场景主光方位角（0..360°）。 */
  readonly sceneAzimuthDegrees: number;
  /** 太阳是否位于地平线以上。 */
  readonly isDaylight: boolean;
};

export const WGS84_SEMI_MAJOR_AXIS = 6_378_137.0;
export const WGS84_FLATTENING = 1 / 298.257223563;
export const WGS84_SEMI_MINOR_AXIS = WGS84_SEMI_MAJOR_AXIS * (1 - WGS84_FLATTENING);
export const WGS84_ECCENTRICITY_SQ = 2 * WGS84_FLATTENING - WGS84_FLATTENING * WGS84_FLATTENING;
export const WEB_MERCATOR_MAX_LATITUDE = 85.05112877980659;

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const GCJ_A = 6_378_245.0;
const GCJ_EE = 0.006693421622965943;
const EARTH_MEAN_RADIUS_METERS = 6_371_008.8;

/** 夹取经度至 [-180, 180]，NaN/Infinity 安全回退 0。 */
export function clampLongitude(lng: number): number {
  if (!Number.isFinite(lng)) return 0;
  return Math.max(-180, Math.min(180, lng));
}

/** 夹取纬度至 Web Mercator 有效范围 [-85.05112878, 85.05112878]。 */
export function clampLatitude(lat: number): number {
  if (!Number.isFinite(lat)) return 0;
  return Math.max(-WEB_MERCATOR_MAX_LATITUDE, Math.min(WEB_MERCATOR_MAX_LATITUDE, lat));
}

/** 判断经纬度是否位于中国大陆 GCJ-02 偏移区外（境外直通不纠偏）。 */
export function isOutsideChina(lng: number, lat: number): boolean {
  return lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271;
}

function transformGcjLat(x: number, y: number): number {
  let ret = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
  ret += ((20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0) / 3.0;
  ret += ((20.0 * Math.sin(y * Math.PI) + 40.0 * Math.sin((y / 3.0) * Math.PI)) * 2.0) / 3.0;
  ret += ((160.0 * Math.sin((y / 12.0) * Math.PI) + 320 * Math.sin((y * Math.PI) / 30.0)) * 2.0) / 3.0;
  return ret;
}

function transformGcjLng(x: number, y: number): number {
  let ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
  ret += ((20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0) / 3.0;
  ret += ((20.0 * Math.sin(x * Math.PI) + 40.0 * Math.sin((x / 3.0) * Math.PI)) * 2.0) / 3.0;
  ret += ((150.0 * Math.sin((x / 12.0) * Math.PI) + 300.0 * Math.sin((x / 30.0) * Math.PI)) * 2.0) / 3.0;
  return ret;
}

function gcjDelta(lng: number, lat: number): { dLng: number; dLat: number } {
  let dLat = transformGcjLat(lng - 105.0, lat - 35.0);
  let dLng = transformGcjLng(lng - 105.0, lat - 35.0);
  const radLat = lat * DEG_TO_RAD;
  let magic = Math.sin(radLat);
  magic = 1 - GCJ_EE * magic * magic;
  const sqrtMagic = Math.sqrt(magic);
  dLat = (dLat * 180.0) / (((GCJ_A * (1 - GCJ_EE)) / (magic * sqrtMagic)) * Math.PI);
  dLng = (dLng * 180.0) / ((GCJ_A / sqrtMagic) * Math.cos(radLat) * Math.PI);
  return { dLng, dLat };
}

/** WGS-84 转 GCJ-02（中国境外直通返回原值）。 */
export function wgs84ToGcj02(lng: number, lat: number): { longitude: number; latitude: number } {
  const safeLng = clampLongitude(lng);
  const safeLat = clampLatitude(lat);
  if (isOutsideChina(safeLng, safeLat)) {
    return { longitude: safeLng, latitude: safeLat };
  }
  const { dLng, dLat } = gcjDelta(safeLng, safeLat);
  return {
    longitude: clampLongitude(safeLng + dLng),
    latitude: clampLatitude(safeLat + dLat),
  };
}

/**
 * GCJ-02 转 WGS-84（不动点迭代精确求逆，往返残差 < 1e-8°，远高于 1e-6° 门禁要求）。
 * 中国境外直通返回原值。
 */
export function gcj02ToWgs84(lng: number, lat: number): { longitude: number; latitude: number } {
  const safeLng = clampLongitude(lng);
  const safeLat = clampLatitude(lat);
  if (isOutsideChina(safeLng, safeLat)) {
    return { longitude: safeLng, latitude: safeLat };
  }
  let wgsLng = safeLng;
  let wgsLat = safeLat;
  for (let iter = 0; iter < 12; iter += 1) {
    const est = wgs84ToGcj02(wgsLng, wgsLat);
    const errLng = est.longitude - safeLng;
    const errLat = est.latitude - safeLat;
    wgsLng -= errLng;
    wgsLat -= errLat;
    if (Math.abs(errLng) < 1e-9 && Math.abs(errLat) < 1e-9) break;
  }
  return {
    longitude: clampLongitude(wgsLng),
    latitude: clampLatitude(wgsLat),
  };
}

/** 在 WGS-84 与 GCJ-02 之间转换坐标。 */
export function convertGeoCrs(
  lng: number,
  lat: number,
  fromCrs: GeoCoordinateSystem,
  toCrs: GeoCoordinateSystem,
): { longitude: number; latitude: number } {
  if (fromCrs === toCrs) {
    return { longitude: clampLongitude(lng), latitude: clampLatitude(lat) };
  }
  return fromCrs === 'WGS84' ? wgs84ToGcj02(lng, lat) : gcj02ToWgs84(lng, lat);
}

/** 将 WGS-84 大地坐标（度、度、米）转换为地心地固坐标 ECEF（米）。 */
export function geodeticToEcef(lng: number, lat: number, altitudeMeters = 0): EcefPoint {
  const lonRad = clampLongitude(lng) * DEG_TO_RAD;
  const latRad = Math.max(-90, Math.min(90, Number.isFinite(lat) ? lat : 0)) * DEG_TO_RAD;
  const alt = Number.isFinite(altitudeMeters) ? altitudeMeters : 0;
  const sinLat = Math.sin(latRad);
  const cosLat = Math.cos(latRad);
  const sinLon = Math.sin(lonRad);
  const cosLon = Math.cos(lonRad);
  const n = WGS84_SEMI_MAJOR_AXIS / Math.sqrt(1 - WGS84_ECCENTRICITY_SQ * sinLat * sinLat);
  return {
    x: (n + alt) * cosLat * cosLon,
    y: (n + alt) * cosLat * sinLon,
    z: (n * (1 - WGS84_ECCENTRICITY_SQ) + alt) * sinLat,
  };
}

/** 将 WGS-84 ECEF 坐标（米）精确反算为大地坐标（度、度、米，Bowring + 迭代收敛）。 */
export function ecefToGeodetic(x: number, y: number, z: number): {
  longitude: number;
  latitude: number;
  altitudeMeters: number;
} {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    return { longitude: 0, latitude: 0, altitudeMeters: 0 };
  }
  const p = Math.hypot(x, y);
  const lonRad = Math.atan2(y, x);
  if (p < 1e-9) {
    const latDeg = z >= 0 ? 90 : -90;
    return {
      longitude: lonRad * RAD_TO_DEG,
      latitude: latDeg,
      altitudeMeters: Math.abs(z) - WGS84_SEMI_MINOR_AXIS,
    };
  }
  let latRad = Math.atan2(z, p * (1 - WGS84_ECCENTRICITY_SQ));
  for (let iter = 0; iter < 10; iter += 1) {
    const sinLat = Math.sin(latRad);
    const cosLat = Math.cos(latRad);
    const n = WGS84_SEMI_MAJOR_AXIS / Math.sqrt(1 - WGS84_ECCENTRICITY_SQ * sinLat * sinLat);
    const iterAlt = p / Math.max(1e-12, cosLat) - n;
    const nextLat = Math.atan2(z, p * (1 - (WGS84_ECCENTRICITY_SQ * n) / (n + iterAlt)));
    if (Math.abs(nextLat - latRad) < 1e-13) {
      latRad = nextLat;
      break;
    }
    latRad = nextLat;
  }
  const sinLat = Math.sin(latRad);
  const cosLat = Math.cos(latRad);
  const n = WGS84_SEMI_MAJOR_AXIS / Math.sqrt(1 - WGS84_ECCENTRICITY_SQ * sinLat * sinLat);
  const alt = Math.abs(cosLat) > 1e-6 ? p / cosLat - n : z / sinLat - n * (1 - WGS84_ECCENTRICITY_SQ);
  return {
    longitude: lonRad * RAD_TO_DEG,
    latitude: latRad * RAD_TO_DEG,
    altitudeMeters: alt,
  };
}

function resolveAnchorWgs84(anchor: GeoAnchorLike): {
  longitude: number;
  latitude: number;
  altitudeMeters: number;
  northYawRad: number;
} {
  const wgs = convertGeoCrs(anchor.longitude, anchor.latitude, anchor.crs, 'WGS84');
  const altitudeMeters = Number.isFinite(anchor.altitudeMeters) ? anchor.altitudeMeters : 0;
  const northYawRad = (Number.isFinite(anchor.northYawDegrees) ? anchor.northYawDegrees : 0) * DEG_TO_RAD;
  return {
    longitude: wgs.longitude,
    latitude: wgs.latitude,
    altitudeMeters,
    northYawRad,
  };
}

/**
 * 计算以地理锚点为原点的 ECEF → Babylon 左手局部米制坐标系刚体变换。
 *
 * 约定：
 * - east  = (-sinLon, cosLon, 0)
 * - north = (-sinLat*cosLon, -sinLat*sinLon, cosLat)
 * - up    = (cosLat*cosLon, cosLat*sinLon, sinLat)
 * - 当 northYawDegrees = θ（场景 +Z 相对正北顺时针偏转 θ 度）时：
 *   sceneX =  east * cosθ - north * sinθ
 *   sceneZ =  east * sinθ + north * cosθ
 *   sceneY =  up
 */
export function computeEcefToLocalMatrix(anchor: GeoAnchorLike): EcefToLocalTransform {
  const resolved = resolveAnchorWgs84(anchor);
  const anchorEcef = geodeticToEcef(resolved.longitude, resolved.latitude, resolved.altitudeMeters);

  const lonRad = resolved.longitude * DEG_TO_RAD;
  const latRad = resolved.latitude * DEG_TO_RAD;
  const sinLon = Math.sin(lonRad);
  const cosLon = Math.cos(lonRad);
  const sinLat = Math.sin(latRad);
  const cosLat = Math.cos(latRad);

  const eastX = -sinLon;
  const eastY = cosLon;
  const eastZ = 0;

  const northX = -sinLat * cosLon;
  const northY = -sinLat * sinLon;
  const northZ = cosLat;

  const upX = cosLat * cosLon;
  const upY = cosLat * sinLon;
  const upZ = sinLat;

  const cosYaw = Math.cos(resolved.northYawRad);
  const sinYaw = Math.sin(resolved.northYawRad);

  // 场景基向量在 ECEF 中的表示
  const axisXInEcef: EcefPoint = {
    x: eastX * cosYaw - northX * sinYaw,
    y: eastY * cosYaw - northY * sinYaw,
    z: eastZ * cosYaw - northZ * sinYaw,
  };
  const axisYInEcef: EcefPoint = {
    x: upX,
    y: upY,
    z: upZ,
  };
  const axisZInEcef: EcefPoint = {
    x: eastX * sinYaw + northX * cosYaw,
    y: eastY * sinYaw + northY * cosYaw,
    z: eastZ * sinYaw + northZ * cosYaw,
  };

  // 旋转矩阵 R 的行分别为 axisXInEcef, axisYInEcef, axisZInEcef：
  // local = R * (ecef - anchorEcef) = R * ecef + t
  // 为保持双精度，对外提供相对锚点 ECEF 减法后的纯旋转矩阵（无大坐标平移）；
  // 调用方对相对点 d = ecef - anchorEcef 乘以本矩阵即可得到亚毫米精度局部坐标。
  const columnMajorMatrix = [
    axisXInEcef.x, axisYInEcef.x, axisZInEcef.x, 0,
    axisXInEcef.y, axisYInEcef.y, axisZInEcef.y, 0,
    axisXInEcef.z, axisYInEcef.z, axisZInEcef.z, 0,
    0, 0, 0, 1,
  ] as const;

  // 行向量右乘形式 v_row * M_row = local（Babylon Matrix.FromArray 约定）
  const rowMajorMatrix = [
    axisXInEcef.x, axisYInEcef.x, axisZInEcef.x, 0,
    axisXInEcef.y, axisYInEcef.y, axisZInEcef.y, 0,
    axisXInEcef.z, axisYInEcef.z, axisZInEcef.z, 0,
    0, 0, 0, 1,
  ] as const;

  return {
    anchorEcef,
    columnMajorMatrix,
    rowMajorMatrix,
    axisXInEcef,
    axisYInEcef,
    axisZInEcef,
  };
}

/** 双精度将绝对 ECEF 坐标转换至锚点局部米制坐标（先减 anchorEcef 再投影，零大数精度损失）。 */
export function ecefPointToLocalMeters(anchor: GeoAnchorLike, ecef: EcefPoint): LocalMetersPoint {
  const transform = computeEcefToLocalMatrix(anchor);
  const dx = ecef.x - transform.anchorEcef.x;
  const dy = ecef.y - transform.anchorEcef.y;
  const dz = ecef.z - transform.anchorEcef.z;
  return {
    x: dx * transform.axisXInEcef.x + dy * transform.axisXInEcef.y + dz * transform.axisXInEcef.z,
    y: dx * transform.axisYInEcef.x + dy * transform.axisYInEcef.y + dz * transform.axisYInEcef.z,
    z: dx * transform.axisZInEcef.x + dy * transform.axisZInEcef.y + dz * transform.axisZInEcef.z,
  };
}

/** 将真实经纬度/海拔转换为场景局部米制坐标（Babylon 左手系 Y-up）。 */
export function geoToLocalMeters(anchor: GeoAnchorLike, point: GeoPoint): LocalMetersPoint {
  const pointCrs = point.crs ?? anchor.crs;
  const wgs = convertGeoCrs(point.longitude, point.latitude, pointCrs, 'WGS84');
  const altitude = Number.isFinite(point.altitudeMeters)
    ? (point.altitudeMeters as number)
    : anchor.altitudeMeters;
  const ecef = geodeticToEcef(wgs.longitude, wgs.latitude, altitude);
  return ecefPointToLocalMeters(anchor, ecef);
}

/** 将场景局部米制坐标反算为真实经纬度与海拔（默认输出与 anchor 相同坐标系，可指定 outputCrs）。 */
export function localMetersToGeo(
  anchor: GeoAnchorLike,
  pos: LocalMetersPoint,
  outputCrs: GeoCoordinateSystem = anchor.crs,
): {
  longitude: number;
  latitude: number;
  altitudeMeters: number;
  crs: GeoCoordinateSystem;
} {
  const transform = computeEcefToLocalMatrix(anchor);
  const lx = Number.isFinite(pos.x) ? pos.x : 0;
  const ly = Number.isFinite(pos.y) ? pos.y : 0;
  const lz = Number.isFinite(pos.z) ? pos.z : 0;

  // 正交基的逆即转置：ecef = anchorEcef + lx*axisX + ly*axisY + lz*axisZ
  const ecefX =
    transform.anchorEcef.x
    + lx * transform.axisXInEcef.x
    + ly * transform.axisYInEcef.x
    + lz * transform.axisZInEcef.x;
  const ecefY =
    transform.anchorEcef.y
    + lx * transform.axisXInEcef.y
    + ly * transform.axisYInEcef.y
    + lz * transform.axisZInEcef.y;
  const ecefZ =
    transform.anchorEcef.z
    + lx * transform.axisXInEcef.z
    + ly * transform.axisYInEcef.z
    + lz * transform.axisZInEcef.z;

  const wgs = ecefToGeodetic(ecefX, ecefY, ecefZ);
  const converted = convertGeoCrs(wgs.longitude, wgs.latitude, 'WGS84', outputCrs);
  return {
    longitude: converted.longitude,
    latitude: converted.latitude,
    altitudeMeters: wgs.altitudeMeters,
    crs: outputCrs,
  };
}

/** Web Mercator（EPSG:3857）经纬度转 XYZ 瓦片编号。 */
export function lngLatToTileXY(lng: number, lat: number, zoom: number): TileCoordinate {
  const z = Math.max(0, Math.min(22, Math.floor(Number.isFinite(zoom) ? zoom : 0)));
  const n = 2 ** z;
  const safeLng = clampLongitude(lng);
  const safeLat = clampLatitude(lat);
  const latRad = safeLat * DEG_TO_RAD;

  const xFloat = ((safeLng + 180) / 360) * n;
  const yFloat = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;

  const x = Math.max(0, Math.min(n - 1, Math.floor(xFloat)));
  const y = Math.max(0, Math.min(n - 1, Math.floor(yFloat)));
  return { z, x, y };
}

/** Web Mercator XYZ 瓦片编号转地理经纬度范围（west, south, east, north）。 */
export function tileXYToLngLatBounds(z: number, x: number, y: number): GeoBounds {
  const safeZ = Math.max(0, Math.min(22, Math.floor(Number.isFinite(z) ? z : 0)));
  const n = 2 ** safeZ;
  const west = (x / n) * 360 - 180;
  const east = ((x + 1) / n) * 360 - 180;
  const northRad = Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n)));
  const southRad = Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 1)) / n)));
  return {
    west,
    east,
    north: northRad * RAD_TO_DEG,
    south: southRad * RAD_TO_DEG,
  };
}

/**
 * 计算单个 Web Mercator 瓦片在场景局部米制坐标系下的精确落位矩形（含 WGS-84/GCJ-02 纠偏与 northYawDegrees）。
 * corners 顺序：[西北 NW, 东北 NE, 东南 SE, 西南 SW]。
 */
export function tileBoundsToLocalRectMeters(
  anchor: GeoAnchorLike,
  z: number,
  x: number,
  y: number,
  tileCrs: GeoCoordinateSystem,
): LocalTileRectMeters {
  const bounds = tileXYToLngLatBounds(z, x, y);
  const nw = geoToLocalMeters(anchor, {
    longitude: bounds.west,
    latitude: bounds.north,
    altitudeMeters: anchor.altitudeMeters,
    crs: tileCrs,
  });
  const ne = geoToLocalMeters(anchor, {
    longitude: bounds.east,
    latitude: bounds.north,
    altitudeMeters: anchor.altitudeMeters,
    crs: tileCrs,
  });
  const se = geoToLocalMeters(anchor, {
    longitude: bounds.east,
    latitude: bounds.south,
    altitudeMeters: anchor.altitudeMeters,
    crs: tileCrs,
  });
  const sw = geoToLocalMeters(anchor, {
    longitude: bounds.west,
    latitude: bounds.south,
    altitudeMeters: anchor.altitudeMeters,
    crs: tileCrs,
  });

  const centerX = (nw.x + ne.x + se.x + sw.x) * 0.25;
  const centerZ = (nw.z + ne.z + se.z + sw.z) * 0.25;
  const topWidth = Math.hypot(ne.x - nw.x, ne.z - nw.z);
  const bottomWidth = Math.hypot(se.x - sw.x, se.z - sw.z);
  const leftHeight = Math.hypot(nw.x - sw.x, nw.z - sw.z);
  const rightHeight = Math.hypot(ne.x - se.x, ne.z - se.z);

  const widthMeters = (topWidth + bottomWidth) * 0.5;
  const heightMeters = (leftHeight + rightHeight) * 0.5;

  // 瓦片东向边 (SW -> SE) 在场景 XZ 平面中的方位角；当 northYaw = 0 时向量为 (+w, 0)，yaw = 0
  const eastVecX = ((ne.x - nw.x) + (se.x - sw.x)) * 0.5;
  const eastVecZ = ((ne.z - nw.z) + (se.z - sw.z)) * 0.5;
  // Babylon 左手系绕 +Y 旋转 α 时：x' = x*cosα + z*sinα, z' = -x*sinα + z*cosα
  // 局部 +X (1, 0) 旋转后落到 (cosα, -sinα)，因此 α = atan2(-eastVecZ, eastVecX)
  const yawRadians = Math.atan2(-eastVecZ, eastVecX);

  return {
    z,
    x,
    y,
    centerX,
    centerZ,
    widthMeters,
    heightMeters,
    yawRadians,
    corners: [nw, ne, se, sw],
  };
}

/** 根据相机高度、垂直视野角与视口高度选择最优 Web Mercator 瓦片 LOD 缩放级。 */
export function selectLodZoomForCamera(
  cameraAltitudeMeters: number,
  fovRadians: number,
  viewportHeightPx: number,
  minZoom: number,
  maxZoom: number,
  latitudeDegrees = 0,
  tileSizePx = 256,
): number {
  const safeMin = Math.max(0, Math.min(20, Math.floor(minZoom)));
  const safeMax = Math.max(safeMin, Math.min(20, Math.floor(maxZoom)));
  const alt = Math.max(1, Number.isFinite(cameraAltitudeMeters) ? Math.abs(cameraAltitudeMeters) : 100);
  const fov = Number.isFinite(fovRadians) && fovRadians > 0.05 && fovRadians < Math.PI
    ? fovRadians
    : 0.8;
  const vpHeight = Math.max(64, Number.isFinite(viewportHeightPx) ? viewportHeightPx : 720);
  const tileSize = tileSizePx === 512 ? 512 : 256;

  // 屏幕每像素对应的地面米数
  const metersPerPixel = (2 * alt * Math.tan(fov * 0.5)) / vpHeight;
  const cosLat = Math.max(0.1, Math.cos(clampLatitude(latitudeDegrees) * DEG_TO_RAD));
  const initialResolution = (2 * Math.PI * WGS84_SEMI_MAJOR_AXIS * cosLat) / tileSize;
  const idealZoom = Math.log2(initialResolution / Math.max(1e-4, metersPerPixel));
  const rounded = Math.round(idealZoom);
  return Math.max(safeMin, Math.min(safeMax, rounded));
}

/** 解析 XYZ / TMS 瓦片 URL 模板，支持 {z}/{x}/{y}/{-y}/{s} 占位符。 */
export function resolveTileUrlTemplate(
  template: string,
  z: number,
  x: number,
  y: number,
  subdomains: readonly string[] = ['0', '1', '2', '3'],
): string {
  const tmsY = (1 << Math.max(0, Math.min(22, Math.floor(z)))) - 1 - y;
  const subdomain = subdomains.length > 0
    ? subdomains[Math.abs(x + y) % subdomains.length]
    : '';
  return template
    .replace(/\{z\}/gi, String(z))
    .replace(/\{x\}/gi, String(x))
    .replace(/\{-y\}/gi, String(tmsY))
    .replace(/\{y\}/gi, String(y))
    .replace(/\{s\}/gi, subdomain);
}

/**
 * 基于 NOAA 简化天文算法计算给定 WGS-84 经纬度与 UTC 时刻的真实太阳方位角与高度角（误差 < 0.5°）。
 */
export function computeSolarAngles(
  lng: number,
  lat: number,
  dateUtc: Date,
  northYawDegrees = 0,
  crs: GeoCoordinateSystem = 'WGS84',
): SolarAnglesResult {
  const wgs = convertGeoCrs(lng, lat, crs, 'WGS84');
  const timeMs = dateUtc instanceof Date && Number.isFinite(dateUtc.getTime())
    ? dateUtc.getTime()
    : Date.UTC(2026, 5, 21, 4, 0, 0);

  // 儒略日 JD 与儒略世纪 T (J2000.0)
  const julianDay = timeMs / 86_400_000 + 2_440_587.5;
  const julianCentury = (julianDay - 2_451_545.0) / 36_525.0;

  // 太阳平黄经 (度) 与平近点角 (度)
  const geomMeanLongSun = (280.46646 + julianCentury * (36_000.76983 + julianCentury * 0.0003032)) % 360;
  const geomMeanAnomSun = 357.52911 + julianCentury * (35_999.05029 - 0.0001537 * julianCentury);
  const eccentEarthOrbit = 0.016708634 - julianCentury * (0.000042037 + 0.0000001267 * julianCentury);

  const anomRad = geomMeanAnomSun * DEG_TO_RAD;
  const sunEqOfCtr =
    Math.sin(anomRad) * (1.914602 - julianCentury * (0.004817 + 0.000014 * julianCentury))
    + Math.sin(2 * anomRad) * (0.019993 - 0.000101 * julianCentury)
    + Math.sin(3 * anomRad) * 0.000289;

  const sunTrueLong = geomMeanLongSun + sunEqOfCtr;
  const omega = 125.04 - 1934.136 * julianCentury;
  const sunAppLong = sunTrueLong - 0.00569 - 0.00478 * Math.sin(omega * DEG_TO_RAD);

  const meanObliqEcliptic =
    23 + (26 + (21.448 - julianCentury * (46.815 + julianCentury * (0.00059 - julianCentury * 0.001813))) / 60) / 60;
  const obliqCorr = meanObliqEcliptic + 0.00256 * Math.cos(omega * DEG_TO_RAD);

  // 赤纬 δ
  const sinDeclin = Math.sin(obliqCorr * DEG_TO_RAD) * Math.sin(sunAppLong * DEG_TO_RAD);
  const declinRad = Math.asin(Math.max(-1, Math.min(1, sinDeclin)));

  // 时差 (分钟)
  const tanHalfObliq = Math.tan((obliqCorr * 0.5) * DEG_TO_RAD);
  const varY = tanHalfObliq * tanHalfObliq;
  const meanLongRad = geomMeanLongSun * DEG_TO_RAD;
  const eqOfTimeMinutes =
    4
    * RAD_TO_DEG
    * (varY * Math.sin(2 * meanLongRad)
      - 2 * eccentEarthOrbit * Math.sin(anomRad)
      + 4 * eccentEarthOrbit * varY * Math.sin(anomRad) * Math.cos(2 * meanLongRad)
      - 0.5 * varY * varY * Math.sin(4 * meanLongRad)
      - 1.25 * eccentEarthOrbit * eccentEarthOrbit * Math.sin(2 * anomRad));

  const utcDate = new Date(timeMs);
  const utcMinutes =
    utcDate.getUTCHours() * 60
    + utcDate.getUTCMinutes()
    + utcDate.getUTCSeconds() / 60
    + utcDate.getUTCMilliseconds() / 60_000;

  let trueSolarTime = (utcMinutes + eqOfTimeMinutes + 4 * wgs.longitude) % 1440;
  if (trueSolarTime < 0) trueSolarTime += 1440;

  const hourAngleDeg = trueSolarTime / 4 < 0 ? trueSolarTime / 4 + 180 : trueSolarTime / 4 - 180;
  const hourAngleRad = hourAngleDeg * DEG_TO_RAD;
  const latRad = wgs.latitude * DEG_TO_RAD;

  const cosZenith = Math.max(
    -1,
    Math.min(
      1,
      Math.sin(latRad) * Math.sin(declinRad)
        + Math.cos(latRad) * Math.cos(declinRad) * Math.cos(hourAngleRad),
    ),
  );
  const zenithRad = Math.acos(cosZenith);
  const elevationDegrees = 90 - zenithRad * RAD_TO_DEG;

  const sinZenith = Math.sin(zenithRad);
  let azimuthDegrees = 180;
  if (sinZenith > 1e-6 && Math.abs(Math.cos(latRad)) > 1e-6) {
    const cosAz = Math.max(
      -1,
      Math.min(
        1,
        (Math.sin(latRad) * cosZenith - Math.sin(declinRad)) / (Math.cos(latRad) * sinZenith),
      ),
    );
    const baseAz = Math.acos(cosAz) * RAD_TO_DEG;
    azimuthDegrees = hourAngleDeg > 0 ? (baseAz + 180) % 360 : (540 - baseAz) % 360;
  }

  const normalizedYaw = Number.isFinite(northYawDegrees) ? northYawDegrees : 0;
  const sceneAzimuthDegrees = (((azimuthDegrees - normalizedYaw) % 360) + 360) % 360;

  return {
    azimuthDegrees,
    elevationDegrees,
    sceneAzimuthDegrees,
    isDaylight: elevationDegrees > 0,
  };
}

/** 计算两点之间的地球表面测地距离（米，Haversine，自动统一至 WGS-84）。 */
export function computeGeodesicDistanceMeters(p1: GeoPoint, p2: GeoPoint): number {
  const a = convertGeoCrs(p1.longitude, p1.latitude, p1.crs ?? 'WGS84', 'WGS84');
  const b = convertGeoCrs(p2.longitude, p2.latitude, p2.crs ?? 'WGS84', 'WGS84');
  const lat1 = a.latitude * DEG_TO_RAD;
  const lat2 = b.latitude * DEG_TO_RAD;
  const dLat = (b.latitude - a.latitude) * DEG_TO_RAD;
  const dLon = (b.longitude - a.longitude) * DEG_TO_RAD;
  const sinDLat = Math.sin(dLat * 0.5);
  const sinDLon = Math.sin(dLon * 0.5);
  const h = sinDLat * sinDLat + Math.cos(lat1) * Math.cos(lat2) * sinDLon * sinDLon;
  const c = 2 * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
  const surfaceDistance = EARTH_MEAN_RADIUS_METERS * c;
  const alt1 = Number.isFinite(p1.altitudeMeters) ? (p1.altitudeMeters as number) : 0;
  const alt2 = Number.isFinite(p2.altitudeMeters) ? (p2.altitudeMeters as number) : 0;
  const dAlt = alt2 - alt1;
  return dAlt === 0 ? surfaceDistance : Math.hypot(surfaceDistance, dAlt);
}

/** 计算地理多边形面积（平方米），以顶点均值为切平面原点做局部 ENU 鞋带公式积分。 */
export function computePolygonAreaSquareMeters(points: readonly GeoPoint[]): number {
  if (!Array.isArray(points) || points.length < 3) return 0;
  const wgsPoints = points.map((pt) => convertGeoCrs(pt.longitude, pt.latitude, pt.crs ?? 'WGS84', 'WGS84'));
  let sumLng = 0;
  let sumLat = 0;
  for (const pt of wgsPoints) {
    sumLng += pt.longitude;
    sumLat += pt.latitude;
  }
  const anchor: GeoAnchorLike = {
    longitude: sumLng / wgsPoints.length,
    latitude: sumLat / wgsPoints.length,
    altitudeMeters: 0,
    northYawDegrees: 0,
    crs: 'WGS84',
  };
  const local = wgsPoints.map((pt) =>
    geoToLocalMeters(anchor, { longitude: pt.longitude, latitude: pt.latitude, altitudeMeters: 0, crs: 'WGS84' }),
  );
  let area2 = 0;
  for (let i = 0; i < local.length; i += 1) {
    const a = local[i];
    const b = local[(i + 1) % local.length];
    area2 += a.x * b.z - b.x * a.z;
  }
  return Math.abs(area2) * 0.5;
}
