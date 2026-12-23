/** 大屏内容只能从公开 HTTP(S) 地址加载，避免场景文件携带脚本协议。 */
export function normalizeDataPlatformScreenUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim().slice(0, 2048);
  if (!normalized) return undefined;

  try {
    const url = new URL(normalized);
    return url.protocol === 'http:' || url.protocol === 'https:' ? normalized : undefined;
  } catch {
    return undefined;
  }
}
