/**
 * 数据中台 GIS 公共图层列表共享契约与安全清洗（跨 Electron 主进程与浏览器渲染进程复用）。
 *
 * 对应中台接口：`POST /api/v1/gis/public/layers/options`
 */

import { isSafeGisUrl, type GisCoordinateSystem } from './sceneGisContract.ts';

export type GisPublicLayerOptionDTO = {
  readonly id: string;
  readonly projectId: string | null;
  readonly name: string;
  readonly layerType: string;
  readonly crs: GisCoordinateSystem;
  readonly minZoom: number | null;
  readonly maxZoom: number | null;
  readonly tileFormat: string | null;
  readonly tmsFlipY: boolean;
  readonly publicUrl: string;
};

export type GisPlatformProjectGeoDTO = {
  readonly projectId: string;
  readonly projectName: string | null;
  readonly longitude: number;
  readonly latitude: number;
  readonly altitudeMeters: number;
  readonly crs: GisCoordinateSystem;
  readonly regionCode?: string | null;
  readonly address?: string | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeLongId(value: unknown): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed ? trimmed.slice(0, 64) : null;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(Math.trunc(value));
  }
  return null;
}

function normalizeZoom(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.max(0, Math.min(22, Math.round(value)));
}

function readApiErrorMessage(payload: Record<string, unknown>): string {
  const candidates = [payload.message, payload.msg, payload.error];
  for (const item of candidates) {
    if (typeof item === 'string' && item.trim()) {
      return item.trim().slice(0, 300);
    }
  }
  return '中台接口返回业务错误';
}

function isFailedApiResultEnvelope(payload: Record<string, unknown>): boolean {
  if (payload.success === false) return true;
  if ('code' in payload && payload.code !== undefined && payload.code !== null) {
    if (typeof payload.code === 'number') {
      return payload.code !== 0;
    }
    if (typeof payload.code === 'string') {
      const normalized = payload.code.trim().toUpperCase();
      return normalized !== '' && normalized !== '0' && normalized !== 'OK' && normalized !== 'SUCCESS';
    }
  }
  return false;
}

/**
 * 严格校验中台 `ApiResult` 业务状态码并解析 GIS 公共图层列表：
 * - 当响应包含非 0 `code` 或 `success === false` 时抛出明确业务错误，避免误报“暂无图层”；
 * - 通过业务校验后执行 URL 安全清洗与字段归一化。
 */
export function parseGisPublicLayerOptionsResponse(payload: unknown): GisPublicLayerOptionDTO[] {
  if (isRecord(payload) && isFailedApiResultEnvelope(payload)) {
    const codeText = payload.code !== undefined && payload.code !== null ? `（code=${String(payload.code)}）` : '';
    throw new Error(`${readApiErrorMessage(payload)}${codeText}`);
  }
  return normalizeGisPublicLayerOptions(payload);
}

/** 清洗并归一化中台 `POST /api/v1/gis/public/layers/options` 响应体，严格拦截危险 URL 协议。 */
export function normalizeGisPublicLayerOptions(payload: unknown): GisPublicLayerOptionDTO[] {
  if (isRecord(payload) && isFailedApiResultEnvelope(payload)) {
    return [];
  }
  let rawList: unknown[] | null = null;
  if (Array.isArray(payload)) {
    rawList = payload;
  } else if (isRecord(payload)) {
    if (Array.isArray(payload.data)) {
      rawList = payload.data;
    } else if (isRecord(payload.data) && Array.isArray(payload.data.records)) {
      rawList = payload.data.records;
    } else if (Array.isArray(payload.records)) {
      rawList = payload.records;
    } else if (Array.isArray(payload.items)) {
      rawList = payload.items;
    }
  }
  if (!rawList) return [];

  const result: GisPublicLayerOptionDTO[] = [];
  const seenIds = new Set<string>();

  for (const item of rawList) {
    if (!isRecord(item)) continue;
    const id = normalizeLongId(item.id);
    const name = typeof item.name === 'string' ? item.name.trim().slice(0, 128) : '';
    const layerType = typeof item.layerType === 'string' ? item.layerType.trim().slice(0, 64) : '';
    const publicUrl = typeof item.publicUrl === 'string' ? item.publicUrl.trim() : '';
    if (!id || !name || !layerType || !publicUrl) continue;
    if (!isSafeGisUrl(publicUrl, { allowEditorAsset: false })) continue;
    if (seenIds.has(id)) continue;
    seenIds.add(id);

    const crsRaw = typeof item.crs === 'string' ? item.crs.trim().toUpperCase() : '';
    const crs: GisCoordinateSystem = crsRaw === 'GCJ02' || crsRaw === 'GCJ-02' ? 'GCJ02' : 'WGS84';
    const minZoom = normalizeZoom(item.minZoom);
    const maxZoom = normalizeZoom(item.maxZoom);
    const tileFormat = typeof item.tileFormat === 'string' && item.tileFormat.trim()
      ? item.tileFormat.trim().slice(0, 16)
      : null;

    result.push({
      id,
      projectId: normalizeLongId(item.projectId),
      name,
      layerType,
      crs,
      minZoom,
      maxZoom: minZoom !== null && maxZoom !== null ? Math.max(minZoom, maxZoom) : maxZoom,
      tileFormat,
      tmsFlipY: item.tmsFlipY === true,
      publicUrl,
    });
  }

  return result;
}

const MAX_WEB_MERCATOR_LATITUDE = 85.05112878;

/**
 * 解析并安全归一化中台 `POST /api/v1/gis/public/projects/overview` 返回的项目地理锚点摘要：
 * - 严格保持雪花 Long ID 为十进制字符串；
 * - 仅当经纬度合法且在 Web Mercator 有效范围内时返回对象；异常/未录入坐标静默返回 `null`。
 */
export function normalizeGisPlatformProjectGeoOverview(
  payload: unknown,
  expectedProjectId?: string | null,
): GisPlatformProjectGeoDTO | null {
  if (isRecord(payload) && isFailedApiResultEnvelope(payload)) {
    return null;
  }
  let rawList: unknown[] | null = null;
  if (Array.isArray(payload)) {
    rawList = payload;
  } else if (isRecord(payload)) {
    if (Array.isArray(payload.data)) {
      rawList = payload.data;
    } else if (isRecord(payload.data) && Array.isArray(payload.data.records)) {
      rawList = payload.data.records;
    } else if (isRecord(payload.data)) {
      rawList = [payload.data];
    } else if (Array.isArray(payload.records)) {
      rawList = payload.records;
    } else if (Array.isArray(payload.items)) {
      rawList = payload.items;
    }
  }
  if (!rawList || rawList.length === 0) return null;

  const targetId = expectedProjectId ? expectedProjectId.trim() : null;
  for (const item of rawList) {
    if (!isRecord(item)) continue;
    const projectId = normalizeLongId(item.projectId ?? item.id) ?? targetId;
    if (!projectId) continue;
    if (targetId && projectId !== targetId) continue;

    const lng = item.longitude;
    const lat = item.latitude;
    if (
      typeof lng !== 'number' ||
      !Number.isFinite(lng) ||
      lng < -180 ||
      lng > 180 ||
      typeof lat !== 'number' ||
      !Number.isFinite(lat) ||
      lat < -MAX_WEB_MERCATOR_LATITUDE ||
      lat > MAX_WEB_MERCATOR_LATITUDE
    ) {
      continue;
    }

    const altRaw = item.altitudeMeters ?? item.altitude;
    const altitudeMeters =
      typeof altRaw === 'number' && Number.isFinite(altRaw)
        ? Math.max(-500, Math.min(9000, altRaw))
        : 0;
    const crsRaw = typeof item.crs === 'string' ? item.crs.trim().toUpperCase() : '';
    const crs: GisCoordinateSystem =
      crsRaw === 'GCJ02' || crsRaw === 'GCJ-02' ? 'GCJ02' : 'WGS84';
    const rawName = item.projectName ?? item.name;
    const projectName =
      typeof rawName === 'string' && rawName.trim() ? rawName.trim().slice(0, 128) : null;
    const regionCode =
      typeof item.regionCode === 'string' && item.regionCode.trim()
        ? item.regionCode.trim().slice(0, 64)
        : null;
    const address =
      typeof item.address === 'string' && item.address.trim()
        ? item.address.trim().slice(0, 255)
        : null;

    return {
      projectId,
      projectName,
      longitude: lng,
      latitude: lat,
      altitudeMeters,
      crs,
      ...(regionCode ? { regionCode } : {}),
      ...(address ? { address } : {}),
    };
  }

  return null;
}
