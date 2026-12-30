import {
  isControlledDataPlatformRelativeUrl,
  sanitizeDataPlatformUrlForPublish,
  resolveRuntimePublishedUrl,
  resolveUrlOriginSafe,
} from '../../../electron/shared/dataPlatformPublishedUrl.ts';

export {
  isControlledDataPlatformRelativeUrl,
  sanitizeDataPlatformUrlForPublish,
  resolveRuntimePublishedUrl,
  resolveUrlOriginSafe,
};

/** 大屏内容只能从公开 HTTP(S) 地址或受控同源中台相对路径加载，避免场景文件携带脚本协议。 */
export function normalizeDataPlatformScreenUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim().slice(0, 2048);
  if (!normalized) return undefined;

  if (normalized.startsWith('/')) {
    return isControlledDataPlatformRelativeUrl(normalized) ? normalized : undefined;
  }

  try {
    const url = new URL(normalized);
    return (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password
      ? normalized
      : undefined;
  } catch {
    return undefined;
  }
}
