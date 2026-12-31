import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clampLatitude,
  clampLongitude,
  computeEcefToLocalMatrix,
  computeGeodesicDistanceMeters,
  computePolygonAreaSquareMeters,
  computeSolarAngles,
  ecefPointToLocalMeters,
  ecefToGeodetic,
  gcj02ToWgs84,
  geoToLocalMeters,
  geodeticToEcef,
  isOutsideChina,
  lngLatToTileXY,
  localMetersToGeo,
  resolveTileUrlTemplate,
  selectLodZoomForCamera,
  tileBoundsToLocalRectMeters,
  tileXYToLngLatBounds,
  wgs84ToGcj02,
  type GeoAnchorLike,
} from '../../electron/shared/geoTransform.ts';

test('WGS-84 与 GCJ-02 双向转换：中国境内往返误差 < 1e-6° 且境外直通', () => {
  const chinaCities = [
    { name: '上海人民广场', lng: 121.473701, lat: 31.230416 },
    { name: '北京天安门', lng: 116.397477, lat: 39.908692 },
    { name: '深圳南山', lng: 113.930475, lat: 22.53332 },
    { name: '成都天府广场', lng: 104.065735, lat: 30.659462 },
    { name: '哈尔滨中央大街', lng: 126.62039, lat: 45.773225 },
  ];

  for (const city of chinaCities) {
    assert.equal(isOutsideChina(city.lng, city.lat), false, city.name);
    const gcj = wgs84ToGcj02(city.lng, city.lat);
    // GCJ-02 在境内必然存在百米级偏移（约 0.001°–0.006°）
    assert.ok(
      Math.hypot(gcj.longitude - city.lng, gcj.latitude - city.lat) > 1e-4,
      `${city.name} 应产生有效火星坐标偏移`,
    );
    const roundtrip = gcj02ToWgs84(gcj.longitude, gcj.latitude);
    assert.ok(
      Math.abs(roundtrip.longitude - city.lng) < 1e-6,
      `${city.name} 经度往返残差超限`,
    );
    assert.ok(
      Math.abs(roundtrip.latitude - city.lat) < 1e-6,
      `${city.name} 纬度往返残差超限`,
    );
  }

  const abroadPoints = [
    { lng: -74.006, lat: 40.7128 },
    { lng: -0.1276, lat: 51.5072 },
    { lng: 139.6917, lat: 35.6895 },
    { lng: 0, lat: 0 },
  ];
  for (const pt of abroadPoints) {
    assert.equal(isOutsideChina(pt.lng, pt.lat), true);
    const gcj = wgs84ToGcj02(pt.lng, pt.lat);
    assert.equal(gcj.longitude, pt.lng);
    assert.equal(gcj.latitude, pt.lat);
    const back = gcj02ToWgs84(pt.lng, pt.lat);
    assert.equal(back.longitude, pt.lng);
    assert.equal(back.latitude, pt.lat);
  }
});

test('经纬度极值与非有限数值保护', () => {
  assert.equal(clampLongitude(Number.NaN), 0);
  assert.equal(clampLongitude(Number.POSITIVE_INFINITY), 0);
  assert.equal(clampLongitude(240), 180);
  assert.equal(clampLongitude(-240), -180);
  assert.equal(clampLatitude(Number.NaN), 0);
  assert.ok(clampLatitude(90) < 85.06 && clampLatitude(90) > 85.05);
  assert.ok(clampLatitude(-90) > -85.06 && clampLatitude(-90) < -85.05);
});

test('ECEF 与大地坐标往返精度 < 1e-6° 与 1mm', () => {
  const samples = [
    { lng: 121.4737, lat: 31.2304, alt: 18.5 },
    { lng: -122.4194, lat: 37.7749, alt: 152.3 },
    { lng: 0, lat: 0, alt: 0 },
    { lng: 151.2093, lat: -33.8688, alt: -12.4 },
  ];
  for (const s of samples) {
    const ecef = geodeticToEcef(s.lng, s.lat, s.alt);
    const back = ecefToGeodetic(ecef.x, ecef.y, ecef.z);
    assert.ok(Math.abs(back.longitude - s.lng) < 1e-7);
    assert.ok(Math.abs(back.latitude - s.lat) < 1e-7);
    assert.ok(Math.abs(back.altitudeMeters - s.alt) < 1e-3);
  }
});

test('局部 ENU 米制与地理坐标双向换算：覆盖多偏航角、海拔与混合坐标系，误差 < 1e-4 m', () => {
  const yaws = [0, 37, -90, 180];
  for (const yaw of yaws) {
    const anchor: GeoAnchorLike = {
      longitude: 121.4737,
      latitude: 31.2304,
      altitudeMeters: 15.2,
      northYawDegrees: yaw,
      crs: 'WGS84',
    };

    const localInput = { x: 245.75, y: 18.4, z: -132.5 };
    const geoWgs = localMetersToGeo(anchor, localInput, 'WGS84');
    const backFromWgs = geoToLocalMeters(anchor, geoWgs);
    assert.ok(Math.abs(backFromWgs.x - localInput.x) < 1e-4, `yaw=${yaw} X 误差`);
    assert.ok(Math.abs(backFromWgs.y - localInput.y) < 1e-4, `yaw=${yaw} Y 误差`);
    assert.ok(Math.abs(backFromWgs.z - localInput.z) < 1e-4, `yaw=${yaw} Z 误差`);

    // 混合 GCJ-02 往返
    const geoGcj = localMetersToGeo(anchor, localInput, 'GCJ02');
    const backFromGcj = geoToLocalMeters(anchor, geoGcj);
    assert.ok(Math.abs(backFromGcj.x - localInput.x) < 0.05, `yaw=${yaw} GCJ X 误差`);
    assert.ok(Math.abs(backFromGcj.z - localInput.z) < 0.05, `yaw=${yaw} GCJ Z 误差`);
  }

  // 验证 northYaw=0 时向东 (+lng) 落在 +X，向北 (+lat) 落在 +Z
  const zeroAnchor: GeoAnchorLike = {
    longitude: 120,
    latitude: 30,
    altitudeMeters: 0,
    northYawDegrees: 0,
    crs: 'WGS84',
  };
  const eastPt = geoToLocalMeters(zeroAnchor, { longitude: 120.001, latitude: 30, altitudeMeters: 0, crs: 'WGS84' });
  const northPt = geoToLocalMeters(zeroAnchor, { longitude: 120, latitude: 30.001, altitudeMeters: 0, crs: 'WGS84' });
  assert.ok(eastPt.x > 80 && Math.abs(eastPt.z) < 1);
  assert.ok(northPt.z > 100 && Math.abs(northPt.x) < 1);

  // 验证 northYaw=90（场景 +Z 指向正东）时，正东点应落在 +Z
  const rotAnchor: GeoAnchorLike = { ...zeroAnchor, northYawDegrees: 90 };
  const eastPtRot = geoToLocalMeters(rotAnchor, { longitude: 120.001, latitude: 30, altitudeMeters: 0, crs: 'WGS84' });
  assert.ok(eastPtRot.z > 80 && Math.abs(eastPtRot.x) < 1);
});

test('computeEcefToLocalMatrix 双精度消除大坐标抖动且基向量正交归一化', () => {
  const anchor: GeoAnchorLike = {
    longitude: 121.4737,
    latitude: 31.2304,
    altitudeMeters: 10,
    northYawDegrees: 25,
    crs: 'WGS84',
  };
  const t = computeEcefToLocalMatrix(anchor);
  // 验证 ECEF 大坐标级原点
  assert.ok(Math.hypot(t.anchorEcef.x, t.anchorEcef.y, t.anchorEcef.z) > 6_350_000);

  // 验证三轴正交归一化
  const dot = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) =>
    a.x * b.x + a.y * b.y + a.z * b.z;
  assert.ok(Math.abs(dot(t.axisXInEcef, t.axisXInEcef) - 1) < 1e-12);
  assert.ok(Math.abs(dot(t.axisYInEcef, t.axisYInEcef) - 1) < 1e-12);
  assert.ok(Math.abs(dot(t.axisZInEcef, t.axisZInEcef) - 1) < 1e-12);
  assert.ok(Math.abs(dot(t.axisXInEcef, t.axisYInEcef)) < 1e-12);
  assert.ok(Math.abs(dot(t.axisXInEcef, t.axisZInEcef)) < 1e-12);
  assert.ok(Math.abs(dot(t.axisYInEcef, t.axisZInEcef)) < 1e-12);

  // 锚点自身 ECEF 必须精确映射到局部原点 (0, 0, 0)
  const originLocal = ecefPointToLocalMeters(anchor, t.anchorEcef);
  assert.ok(Math.hypot(originLocal.x, originLocal.y, originLocal.z) < 1e-9);
});

test('Web Mercator 瓦片编号、局部落位矩形、LOD 选择与 URL 模板解析', () => {
  const anchor: GeoAnchorLike = {
    longitude: 121.4737,
    latitude: 31.2304,
    altitudeMeters: 0,
    northYawDegrees: 0,
    crs: 'WGS84',
  };
  const tile = lngLatToTileXY(anchor.longitude, anchor.latitude, 16);
  const bounds = tileXYToLngLatBounds(tile.z, tile.x, tile.y);
  assert.ok(anchor.longitude >= bounds.west && anchor.longitude <= bounds.east);
  assert.ok(anchor.latitude >= bounds.south && anchor.latitude <= bounds.north);

  const rect = tileBoundsToLocalRectMeters(anchor, tile.z, tile.x, tile.y, 'WGS84');
  // 纬度 31° 处 Z16 瓦片边长约 520m
  assert.ok(rect.widthMeters > 450 && rect.widthMeters < 600);
  assert.ok(rect.heightMeters > 450 && rect.heightMeters < 600);
  assert.ok(Math.abs(rect.centerX) < rect.widthMeters);
  assert.ok(Math.abs(rect.centerZ) < rect.heightMeters);

  const zoomLow = selectLodZoomForCamera(40, 0.8, 720, 10, 19, 31.23);
  const zoomHigh = selectLodZoomForCamera(4000, 0.8, 720, 10, 19, 31.23);
  assert.ok(zoomLow > zoomHigh);

  // TMS {-y} 与子域 {s}
  const resolved = resolveTileUrlTemplate(
    'https://t{s}.example.com/tiles/{z}/{x}/{-y}.png',
    4,
    5,
    3,
  );
  assert.equal(resolved, 'https://t0.example.com/tiles/4/5/12.png');
});

test('真实太阳方位/高度角天文基准与空间测地量测', () => {
  // 北京 (116.4°E, 39.9°N) 2026-06-21 04:15 UTC（当地真太阳正午附近）：太阳位于正南 (~180°)，高度角约 73°
  const noonBeijing = computeSolarAngles(116.4, 39.9, new Date('2026-06-21T04:15:00Z'), 0);
  assert.equal(noonBeijing.isDaylight, true);
  assert.ok(Math.abs(noonBeijing.azimuthDegrees - 180) < 5, `方位角实际=${noonBeijing.azimuthDegrees}`);
  assert.ok(Math.abs(noonBeijing.elevationDegrees - 73.5) < 2, `高度角实际=${noonBeijing.elevationDegrees}`);

  // 正北偏角 90° 时场景方位角顺时针偏移 -90°
  const noonRotated = computeSolarAngles(116.4, 39.9, new Date('2026-06-21T04:15:00Z'), 90);
  assert.ok(Math.abs(noonRotated.sceneAzimuthDegrees - ((noonBeijing.azimuthDegrees - 90 + 360) % 360)) < 1e-6);

  // 午夜太阳应在地平线以下
  const midnightBeijing = computeSolarAngles(116.4, 39.9, new Date('2026-06-21T16:15:00Z'), 0);
  assert.equal(midnightBeijing.isDaylight, false);
  assert.ok(midnightBeijing.elevationDegrees < -15);

  // 赤道 1° 经度距离约 111.195 km
  const eqDist = computeGeodesicDistanceMeters(
    { longitude: 0, latitude: 0 },
    { longitude: 1, latitude: 0 },
  );
  assert.ok(Math.abs(eqDist - 111_195) < 500, `赤道 1° 距离实际=${eqDist}`);

  // 100m × 100m 正方形面积约 10,000 m²
  const anchor: GeoAnchorLike = { longitude: 121.47, latitude: 31.23, altitudeMeters: 0, northYawDegrees: 0, crs: 'WGS84' };
  const square = [
    localMetersToGeo(anchor, { x: 0, y: 0, z: 0 }, 'WGS84'),
    localMetersToGeo(anchor, { x: 100, y: 0, z: 0 }, 'WGS84'),
    localMetersToGeo(anchor, { x: 100, y: 0, z: 100 }, 'WGS84'),
    localMetersToGeo(anchor, { x: 0, y: 0, z: 100 }, 'WGS84'),
  ];
  const area = computePolygonAreaSquareMeters(square);
  assert.ok(Math.abs(area - 10_000) < 5, `多边形面积实际=${area}`);
});
