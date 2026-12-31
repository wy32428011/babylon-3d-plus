import { BrowserWindow, dialog, net } from 'electron';
import type {
  ImportGeoJsonFileResult,
  ListPlatformGisLayersRequest,
  ListPlatformGisLayersResult,
  PickGisOfflineTileDirectoryResult,
  PickGisTilesetFileResult,
  ReadGisGeoJsonTextsRequest,
  ReadGisGeoJsonTextsResult,
  StatGisLocalGeoJsonFilesRequest,
  StatGisLocalGeoJsonFilesResult,
} from '../types.js';
import { getCurrentDataPlatformBinding } from './dataPlatformBindingStore.js';
import { readDataPlatformConfig } from './dataPlatformIpc.js';
import { requestDataPlatformJson } from './dataPlatformTransfer.js';
import { getCurrentProjectRoot } from './projectAssetStore.js';
import { editorIpc } from './trustedEditorIpc.js';
import {
  normalizeGisPlatformProjectGeoOverview,
  parseGisPublicLayerOptionsResponse,
} from '../shared/gisPlatformLayerContract.js';
import { normalizeGisPlatformBaseUrl, resolveGisRuntimeUrl } from '../shared/gisRuntimeUrl.js';
import { GIS_GEOJSON_MAX_BYTES, GIS_MAX_VECTOR_LAYERS } from '../shared/sceneGisContract.js';
import {
  importGeoJsonFileIntoProject,
  inspectAndAuthorizeOfflineTileDirectory,
  inspectAndAuthorizeTilesetFile,
  readLocalGeoJsonAssetTexts,
  statLocalGeoJsonAssetUrls,
} from './gisAssetStore.js';

const GIS_PLATFORM_LAYERS_ENDPOINT = 'api/v1/gis/public/layers/options';
const GIS_PLATFORM_PROJECT_OVERVIEW_ENDPOINT = 'api/v1/gis/public/projects/overview';
const GIS_PLATFORM_LAYERS_TIMEOUT_MS = 10_000;

/** 从主进程受控环境变量读取可用中台认证头（不接受 renderer 任意注入）。 */
function resolveControlledDataPlatformAuthorization(): string | undefined {
  const candidates = [
    process.env.CDP_AUTH_TOKEN,
    process.env.DATA_PLATFORM_AUTH_TOKEN,
    process.env.TWIN_DATA_PLATFORM_AUTH_TOKEN,
    process.env.CDP_PAT,
  ];
  for (const raw of candidates) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!trimmed || /[\r\n\0]/.test(trimmed)) continue;
    if (/^[a-z0-9_-]+\s+\S+$/i.test(trimmed)) return trimmed;
    return `Bearer ${trimmed}`;
  }
  return undefined;
}

/** 注册 GIS 离线瓦片目录、本地 3D Tiles 与本地 GeoJSON 受控资产通道。 */
export function registerGisAssetIpc(): void {
  editorIpc.handle('gis:pickOfflineTileDirectory', async (event): Promise<PickGisOfflineTileDirectoryResult> => {
    const win = BrowserWindow.fromWebContents(event.sender) ?? undefined;
    const selection = win
      ? await dialog.showOpenDialog(win, {
          title: '选择本地离线 XYZ 瓦片根目录',
          properties: ['openDirectory'],
        })
      : await dialog.showOpenDialog({
          title: '选择本地离线 XYZ 瓦片根目录',
          properties: ['openDirectory'],
        });

    if (selection.canceled || selection.filePaths.length === 0) {
      return {
        canceled: true,
        localRootUrl: null,
        displayName: null,
        minZoom: 0,
        maxZoom: 0,
        tileExtension: 'png',
        sampledTileCount: 0,
      };
    }

    const inspected = await inspectAndAuthorizeOfflineTileDirectory(selection.filePaths[0]);
    return {
      canceled: false,
      localRootUrl: inspected.localRootUrl,
      displayName: inspected.displayName,
      minZoom: inspected.minZoom,
      maxZoom: inspected.maxZoom,
      tileExtension: inspected.tileExtension,
      sampledTileCount: inspected.sampledTileCount,
    };
  });

  editorIpc.handle('gis:pickTilesetFile', async (event): Promise<PickGisTilesetFileResult> => {
    const win = BrowserWindow.fromWebContents(event.sender) ?? undefined;
    const selection = win
      ? await dialog.showOpenDialog(win, {
          title: '选择本地 3D Tiles tileset.json',
          properties: ['openFile'],
          filters: [{ name: '3D Tiles 清单 (tileset.json)', extensions: ['json'] }],
        })
      : await dialog.showOpenDialog({
          title: '选择本地 3D Tiles tileset.json',
          properties: ['openFile'],
          filters: [{ name: '3D Tiles 清单 (tileset.json)', extensions: ['json'] }],
        });

    if (selection.canceled || selection.filePaths.length === 0) {
      return {
        canceled: true,
        sourceUrl: null,
        displayName: null,
        assetVersion: null,
        boundingVolumeKind: 'unknown',
        hasTransform: false,
      };
    }

    const inspected = await inspectAndAuthorizeTilesetFile(selection.filePaths[0]);
    return {
      canceled: false,
      sourceUrl: inspected.sourceUrl,
      displayName: inspected.displayName,
      assetVersion: inspected.assetVersion,
      boundingVolumeKind: inspected.boundingVolumeKind,
      hasTransform: inspected.hasTransform,
    };
  });

  editorIpc.handle('gis:importGeoJsonFile', async (event): Promise<ImportGeoJsonFileResult> => {
    const projectRoot = getCurrentProjectRoot();
    if (!projectRoot) {
      throw new Error('请先打开或选择项目目录，再导入本地 GeoJSON 矢量文件。');
    }

    const win = BrowserWindow.fromWebContents(event.sender) ?? undefined;
    const selection = win
      ? await dialog.showOpenDialog(win, {
          title: '导入本地 GeoJSON 矢量文件',
          properties: ['openFile'],
          filters: [{ name: 'GeoJSON 矢量文件', extensions: ['geojson', 'json'] }],
        })
      : await dialog.showOpenDialog({
          title: '导入本地 GeoJSON 矢量文件',
          properties: ['openFile'],
          filters: [{ name: 'GeoJSON 矢量文件', extensions: ['geojson', 'json'] }],
        });

    if (selection.canceled || selection.filePaths.length === 0) {
      return {
        canceled: true,
        sourceUrl: null,
        fileName: null,
        fileSizeBytes: 0,
        featureCount: 0,
      };
    }

    if (getCurrentProjectRoot() !== projectRoot) {
      throw new Error('当前工程已切换，请重新导入 GeoJSON 矢量文件。');
    }

    const imported = await importGeoJsonFileIntoProject(projectRoot, selection.filePaths[0]);
    return {
      canceled: false,
      sourceUrl: imported.sourceUrl,
      fileName: imported.fileName,
      fileSizeBytes: imported.fileSizeBytes,
      featureCount: imported.featureCount,
    };
  });

  editorIpc.handle(
    'gis:listPlatformLayers',
    async (_event, request?: ListPlatformGisLayersRequest): Promise<ListPlatformGisLayersResult> => {
      const config = await readDataPlatformConfig();
      if (!config.baseUrl) {
        throw new Error('尚未配置数据中台地址，请先在首页「数据中台设置」中填写服务地址。');
      }
      const binding = getCurrentDataPlatformBinding();
      const requestedProjectId = typeof request?.projectId === 'string' && request.projectId.trim()
        ? request.projectId.trim().slice(0, 64)
        : binding?.metadata.projectId ?? null;
      const requestedLayerType = typeof request?.layerType === 'string' && request.layerType.trim()
        ? request.layerType.trim().slice(0, 64)
        : undefined;

      const controller = new AbortController();
      const overviewController = new AbortController();
      const authorization = resolveControlledDataPlatformAuthorization();
      const [rawLayers, rawOverview] = await Promise.all([
        requestDataPlatformJson({
          baseUrl: config.baseUrl,
          endpointPath: GIS_PLATFORM_LAYERS_ENDPOINT,
          body: {
            ...(requestedProjectId ? { projectId: requestedProjectId } : {}),
            ...(requestedLayerType ? { layerType: requestedLayerType } : {}),
          },
          signal: controller.signal,
          timeoutMs: GIS_PLATFORM_LAYERS_TIMEOUT_MS,
          context: '拉取数据中台 GIS 图层选项',
          ...(authorization ? { authorization } : {}),
        }),
        requestedProjectId
          ? requestDataPlatformJson({
              baseUrl: config.baseUrl,
              endpointPath: GIS_PLATFORM_PROJECT_OVERVIEW_ENDPOINT,
              body: {
                projectIds: [requestedProjectId],
                includeBoundary: false,
              },
              signal: overviewController.signal,
              timeoutMs: GIS_PLATFORM_LAYERS_TIMEOUT_MS,
              context: '拉取数据中台项目地理锚点概览',
              ...(authorization ? { authorization } : {}),
            }).catch(() => null)
          : Promise.resolve(null),
      ]);
      const projectGeo = requestedProjectId
        ? normalizeGisPlatformProjectGeoOverview(rawOverview, requestedProjectId)
        : null;
      return {
        baseUrl: config.baseUrl,
        projectId: requestedProjectId,
        layers: parseGisPublicLayerOptionsResponse(rawLayers),
        projectGeo,
      };
    },
  );

  editorIpc.handle(
    'gis:statLocalGeoJsonFiles',
    async (
      _event,
      request?: StatGisLocalGeoJsonFilesRequest,
    ): Promise<StatGisLocalGeoJsonFilesResult> => {
      const rawUrls = Array.isArray(request?.urls) ? request.urls.slice(0, 64) : [];
      const projectRoot = getCurrentProjectRoot();
      const stats = await statLocalGeoJsonAssetUrls(rawUrls, { projectRoot });
      return { stats };
    },
  );

  editorIpc.handle(
    'gis:readGeoJsonTexts',
    async (
      _event,
      request?: ReadGisGeoJsonTextsRequest,
    ): Promise<ReadGisGeoJsonTextsResult> => {
      const rawUrls = Array.isArray(request?.urls)
        ? request.urls
            .filter((u): u is string => typeof u === 'string' && u.trim().length > 0)
            .slice(0, Math.max(16, GIS_MAX_VECTOR_LAYERS * 2))
        : [];
      if (rawUrls.length === 0) {
        return { texts: {} };
      }

      const projectRoot = getCurrentProjectRoot();
      const localUrls = rawUrls.filter((u) => /^editor-asset:/i.test(u.trim()));
      const remoteCandidates = rawUrls.filter((u) => !/^editor-asset:/i.test(u.trim()));

      const texts: Record<string, string> =
        localUrls.length > 0
          ? await readLocalGeoJsonAssetTexts(localUrls, {
              projectRoot,
              maxBytes: GIS_GEOJSON_MAX_BYTES,
            })
          : {};

      if (remoteCandidates.length > 0) {
        const config = await readDataPlatformConfig().catch(() => ({ baseUrl: '' }));
        const configuredBase = normalizeGisPlatformBaseUrl(config.baseUrl);
        if (configuredBase) {
          let configuredOrigin = '';
          try {
            configuredOrigin = new URL(configuredBase).origin;
          } catch {
            configuredOrigin = '';
          }
          const authorization = resolveControlledDataPlatformAuthorization();
          const fetchFn: (url: string, init?: RequestInit) => Promise<Response> =
            typeof net?.fetch === 'function'
              ? (url, init) => net.fetch(url, init)
              : (url, init) => globalThis.fetch(url, init);

          await Promise.all(
            remoteCandidates.map(async (rawKey) => {
              const trimmed = rawKey.trim();
              if (!trimmed || Object.prototype.hasOwnProperty.call(texts, trimmed)) return;
              // 主进程仅代拉取站内相对 `/api/v1/gis/...` 或与已配置中台严格同源的 GeoJSON，绝不成为任意外网 SSRF 代理
              const isPlatformRelative =
                trimmed.startsWith('/') && !trimmed.startsWith('//');
              const resolvedUrl = isPlatformRelative
                ? resolveGisRuntimeUrl(trimmed, undefined, configuredBase)
                : trimmed;
              let parsedResolved: URL;
              try {
                parsedResolved = new URL(resolvedUrl);
              } catch {
                return;
              }
              if (
                !configuredOrigin ||
                parsedResolved.origin !== configuredOrigin ||
                parsedResolved.username ||
                parsedResolved.password
              ) {
                return;
              }

              const controller = new AbortController();
              const timer = setTimeout(() => controller.abort(), GIS_PLATFORM_LAYERS_TIMEOUT_MS);
              try {
                const res = await fetchFn(parsedResolved.toString(), {
                  method: 'GET',
                  redirect: 'error',
                  headers: {
                    Accept: 'application/geo+json, application/json;q=0.9, text/plain;q=0.8',
                    'Cache-Control': 'no-store',
                    ...(authorization ? { Authorization: authorization } : {}),
                  },
                  signal: controller.signal,
                });
                if (!res.ok) return;
                const lenHeader = res.headers?.get?.('content-length');
                if (lenHeader) {
                  const parsedLen = Number(lenHeader);
                  if (Number.isFinite(parsedLen) && parsedLen > GIS_GEOJSON_MAX_BYTES) {
                    controller.abort();
                    return;
                  }
                }
                if (typeof res.body?.getReader === 'function') {
                  const reader = res.body.getReader();
                  const chunks: Uint8Array[] = [];
                  let totalBytes = 0;
                  while (true) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    if (!value || value.byteLength === 0) continue;
                    totalBytes += value.byteLength;
                    if (totalBytes > GIS_GEOJSON_MAX_BYTES) {
                      await reader.cancel().catch(() => undefined);
                      controller.abort();
                      return;
                    }
                    chunks.push(value);
                  }
                  const merged = Buffer.concat(chunks.map((c) => Buffer.from(c)), totalBytes);
                  const decoded = merged.toString('utf8');
                  if (decoded.trim()) {
                    texts[rawKey] = decoded;
                    texts[trimmed] = decoded;
                  }
                  return;
                }
                const text = await res.text();
                if (Buffer.byteLength(text, 'utf8') <= GIS_GEOJSON_MAX_BYTES && text.trim()) {
                  texts[rawKey] = text;
                  texts[trimmed] = text;
                }
              } catch {
                // 网络或超限异常静默跳过，允许上层按需降级
              } finally {
                clearTimeout(timer);
              }
            }),
          );
        }
      }

      return { texts };
    },
  );
}
