import {
  parseDataPlatformScreenRoute,
  sanitizeDataPlatformUrlForPublish,
} from '../shared/dataPlatformPublishedUrl.ts';

export type SanitizeDeploymentSceneUrlsOptions = {
  /** 当前绑定数据中台的已知 origin（用于剥离非私网域名的编辑期中台源）。 */
  knownPlatformOrigins?: readonly string[];
  /** 可选记录 URL 改写映射（供光照烘焙签名逆向还原使用）。 */
  referenceMap?: Map<string, string>;
};

export type SanitizeDeploymentSceneUrlsResult = {
  convertedPreviewScreenCount: number;
  relativizedUrlCount: number;
};

/** 删除部署场景中仅供编辑器资源面板使用的缩略图 URL。 */
export function removeOptionalEditorOnlyUrls(value: unknown): void {
  removeOptionalEditorOnlyUrlsAtContext(value);
}

function removeOptionalEditorOnlyUrlsAtContext(value: unknown): void {
  if (Array.isArray(value)) {
    for (const item of value) removeOptionalEditorOnlyUrlsAtContext(item);
    return;
  }
  if (!isPlainObject(value)) return;

  delete value.thumbnailUrl;

  for (const child of Object.values(value)) {
    removeOptionalEditorOnlyUrlsAtContext(child);
  }
}

/**
 * 打包 DIST 写入 `project/scene.json` 前的发布态 URL 清洗防线：
 * - 将所有内嵌中台大屏 `screenUrl`（3D 大屏、图表立标、视窗 HUD、移动设备跟随大屏、报警主题/立标）
 *   归一为同源发布态相对地址 `/#/bigscreen-designer/published/{id}`（或 `/#/visual-apps/{id}/published`），
 *   严禁残留内网 origin 或 `/bigscreen-designer/preview/{id}`；
 * - 将指向中台受控路径的内网/回环或编辑期中台 `videoUrl`、`contentUrl`、场景跳转 `url` 与 `fetchConfig.url`
 *   归一为同源相对路径；
 * - 保留用户配置的真正第三方外网 URL 原样不变。
 */
export function sanitizeDeploymentSceneUrls(
  target: unknown,
  options: SanitizeDeploymentSceneUrlsOptions = {},
): SanitizeDeploymentSceneUrlsResult {
  const result: SanitizeDeploymentSceneUrlsResult = {
    convertedPreviewScreenCount: 0,
    relativizedUrlCount: 0,
  };
  if (!isPlainObject(target)) return result;

  const scene = isPlainObject(target.scene) ? target.scene : target;
  const knownPlatformOrigins = options.knownPlatformOrigins;
  const referenceMap = options.referenceMap;

  const rewriteField = (
    container: Record<string, unknown>,
    key: string,
    rewriteOptions: { alwaysRelativizeScreenRoute: boolean; skipScreenRouteRewrite?: boolean },
  ): void => {
    const raw = container[key];
    if (typeof raw !== 'string' || !raw.trim()) return;

    const beforeRoute = rewriteOptions.skipScreenRouteRewrite ? null : parseDataPlatformScreenRoute(raw);
    const sanitized = sanitizeDataPlatformUrlForPublish(raw, {
      knownPlatformOrigins,
      alwaysRelativizeScreenRoute: rewriteOptions.alwaysRelativizeScreenRoute,
      skipScreenRouteRewrite: rewriteOptions.skipScreenRouteRewrite,
    });
    if (sanitized !== raw) {
      container[key] = sanitized;
      referenceMap?.set(raw, sanitized);
      result.relativizedUrlCount += 1;
      if (beforeRoute?.mode === 'preview') {
        result.convertedPreviewScreenCount += 1;
      }
    }
  };

  const sanitizeThemeScreen = (value: unknown): void => {
    if (!isPlainObject(value)) return;
    rewriteField(value, 'screenUrl', { alwaysRelativizeScreenRoute: true });
  };

  const sanitizeChartMarker = (marker: unknown): void => {
    if (!isPlainObject(marker)) return;
    rewriteField(marker, 'videoUrl', {
      alwaysRelativizeScreenRoute: false,
      skipScreenRouteRewrite: true,
    });
    if (!Array.isArray(marker.clickEvents)) return;
    for (const event of marker.clickEvents) {
      if (!isPlainObject(event) || !Array.isArray(event.actions)) continue;
      for (const action of event.actions) {
        if (!isPlainObject(action)) continue;
        if (action.type === 'theme') {
          sanitizeThemeScreen(action.screen);
        } else if (action.type === 'scene-switch') {
          rewriteField(action, 'url', { alwaysRelativizeScreenRoute: true });
        }
      }
    }
  };

  // 1. 视窗 HUD 大屏
  if (isPlainObject(scene.sceneSettings) && isPlainObject(scene.sceneSettings.viewportScreen)) {
    rewriteField(scene.sceneSettings.viewportScreen, 'screenUrl', {
      alwaysRelativizeScreenRoute: true,
    });
  }

  // 2. 货架 Fetch 配置
  if (isPlainObject(scene.fetchConfig)) {
    rewriteField(scene.fetchConfig, 'url', {
      alwaysRelativizeScreenRoute: false,
      skipScreenRouteRewrite: true,
    });
  }

  // 3. 场景实体组件
  if (isPlainObject(scene.entities)) {
    for (const entity of Object.values(scene.entities)) {
      if (!isPlainObject(entity) || !isPlainObject(entity.components)) continue;
      const components = entity.components;

      if (isPlainObject(components.dataPlatformScreen)) {
        rewriteField(components.dataPlatformScreen, 'screenUrl', {
          alwaysRelativizeScreenRoute: true,
        });
      }

      if (isPlainObject(components.chartMarker)) {
        sanitizeChartMarker(components.chartMarker);
      }

      if (isPlainObject(components.deviceFloatingBoard)) {
        sanitizeThemeScreen(components.deviceFloatingBoard.screen);
      }

      if (isPlainObject(components.alarmManager)) {
        const alarm = components.alarmManager;
        sanitizeThemeScreen(alarm.theme);
        sanitizeThemeScreen(alarm.warehouseTheme);
        sanitizeThemeScreen(alarm.markerScreen);
        rewriteField(alarm, 'contentUrl', {
          alwaysRelativizeScreenRoute: true,
          skipScreenRouteRewrite: alarm.associationType === 'video',
        });
        sanitizeChartMarker(alarm.marker);
      }
    }
  }

  return result;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
