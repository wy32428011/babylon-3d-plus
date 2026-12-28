export type FloatingWindowRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type FloatingViewportBounds = {
  width: number;
  height: number;
};

export type FloatingResizeDirection = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

export const MODEL_PARAMETERS_FLOATING_STORAGE_KEY = 'zending.editor.modelParametersFloatingRect.v1';

export const MODEL_PARAMETERS_FLOATING_CONSTRAINTS = {
  minWidth: 300,
  minHeight: 240,
  defaultWidth: 420,
  defaultHeight: 520,
  toolbarSafeTop: 56,
  edgeMargin: 12,
  minVisibleHorizontal: 140,
  minVisibleTopBar: 44,
  inspectorRightOffset: 336,
} as const;

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.min(max, Math.max(min, value));
}

function normalizeViewport(viewport: FloatingViewportBounds): FloatingViewportBounds {
  return {
    width: Number.isFinite(viewport.width) && viewport.width > 0 ? Math.round(viewport.width) : 1280,
    height: Number.isFinite(viewport.height) && viewport.height > 0 ? Math.round(viewport.height) : 720,
  };
}

function resolveSizeBounds(viewport: FloatingViewportBounds): {
  minWidth: number;
  maxWidth: number;
  minHeight: number;
  maxHeight: number;
} {
  const safeViewport = normalizeViewport(viewport);
  const margin = MODEL_PARAMETERS_FLOATING_CONSTRAINTS.edgeMargin;
  const availableWidth = Math.max(180, safeViewport.width - margin * 2);
  const availableHeight = Math.max(160, safeViewport.height - margin * 2);

  return {
    minWidth: Math.min(MODEL_PARAMETERS_FLOATING_CONSTRAINTS.minWidth, availableWidth),
    maxWidth: availableWidth,
    minHeight: Math.min(MODEL_PARAMETERS_FLOATING_CONSTRAINTS.minHeight, availableHeight),
    maxHeight: availableHeight,
  };
}

/** 计算模型参数浮窗在当前视口内的默认位置与尺寸（默认贴近右侧栏左缘，避开顶栏）。 */
export function createDefaultFloatingRect(viewport: FloatingViewportBounds): FloatingWindowRect {
  const safeViewport = normalizeViewport(viewport);
  const { minWidth, maxWidth, minHeight, maxHeight } = resolveSizeBounds(safeViewport);
  const margin = MODEL_PARAMETERS_FLOATING_CONSTRAINTS.edgeMargin;

  const width = clamp(MODEL_PARAMETERS_FLOATING_CONSTRAINTS.defaultWidth, minWidth, maxWidth);
  const maxDefaultHeight = Math.max(
    minHeight,
    safeViewport.height - MODEL_PARAMETERS_FLOATING_CONSTRAINTS.toolbarSafeTop - margin * 2,
  );
  const height = clamp(
    MODEL_PARAMETERS_FLOATING_CONSTRAINTS.defaultHeight,
    minHeight,
    Math.min(maxHeight, maxDefaultHeight),
  );

  const preferredX = safeViewport.width - MODEL_PARAMETERS_FLOATING_CONSTRAINTS.inspectorRightOffset - width;
  const fallbackX = safeViewport.width - width - margin;
  const x = clamp(preferredX >= margin ? preferredX : fallbackX, margin, Math.max(margin, safeViewport.width - width - margin));
  const y = clamp(
    MODEL_PARAMETERS_FLOATING_CONSTRAINTS.toolbarSafeTop + 8,
    margin,
    Math.max(margin, safeViewport.height - height - margin),
  );

  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(width),
    height: Math.round(height),
  };
}

/** 将浮窗位置和尺寸钳制到安全范围内，确保标题栏始终可抓取且尺寸合法。 */
export function clampFloatingRect(
  rect: FloatingWindowRect,
  viewport: FloatingViewportBounds,
): FloatingWindowRect {
  const safeViewport = normalizeViewport(viewport);
  const { minWidth, maxWidth, minHeight, maxHeight } = resolveSizeBounds(safeViewport);

  const width = clamp(Math.round(rect.width), minWidth, maxWidth);
  const height = clamp(Math.round(rect.height), minHeight, maxHeight);

  const minVisibleX = Math.min(width, MODEL_PARAMETERS_FLOATING_CONSTRAINTS.minVisibleHorizontal);
  const minX = -(width - minVisibleX);
  const maxX = Math.max(minX, safeViewport.width - minVisibleX);
  const minY = 0;
  const maxY = Math.max(minY, safeViewport.height - MODEL_PARAMETERS_FLOATING_CONSTRAINTS.minVisibleTopBar);

  return {
    x: clamp(Math.round(rect.x), minX, maxX),
    y: clamp(Math.round(rect.y), minY, maxY),
    width,
    height,
  };
}

/** 根据拖拽位移更新浮窗位置，保持尺寸不变且不会拖出可见操作区。 */
export function moveFloatingRect(
  startRect: FloatingWindowRect,
  deltaX: number,
  deltaY: number,
  viewport: FloatingViewportBounds,
): FloatingWindowRect {
  return clampFloatingRect(
    {
      x: startRect.x + deltaX,
      y: startRect.y + deltaY,
      width: startRect.width,
      height: startRect.height,
    },
    viewport,
  );
}

/** 根据 8 方向手柄拖拽调整浮窗尺寸，并严格锚定对侧边不漂移。 */
export function resizeFloatingRect(
  startRect: FloatingWindowRect,
  direction: FloatingResizeDirection,
  deltaX: number,
  deltaY: number,
  viewport: FloatingViewportBounds,
): FloatingWindowRect {
  const safeViewport = normalizeViewport(viewport);
  const { minWidth, maxWidth, minHeight, maxHeight } = resolveSizeBounds(safeViewport);
  const right = startRect.x + startRect.width;
  const bottom = startRect.y + startRect.height;

  let nextX = startRect.x;
  let nextY = startRect.y;
  let nextWidth = startRect.width;
  let nextHeight = startRect.height;

  if (direction.includes('e')) {
    const maxRightWidth = Math.max(minWidth, Math.min(maxWidth, safeViewport.width - startRect.x));
    nextWidth = clamp(Math.round(startRect.width + deltaX), minWidth, maxRightWidth);
  } else if (direction.includes('w')) {
    const minAllowedX = Math.max(Math.min(0, startRect.x), right - maxWidth);
    const maxAllowedX = right - minWidth;
    nextX = clamp(Math.round(startRect.x + deltaX), Math.min(minAllowedX, maxAllowedX), maxAllowedX);
    nextWidth = right - nextX;
  }

  if (direction.includes('s')) {
    const maxBottomHeight = Math.max(minHeight, Math.min(maxHeight, safeViewport.height - startRect.y));
    nextHeight = clamp(Math.round(startRect.height + deltaY), minHeight, maxBottomHeight);
  } else if (direction.includes('n')) {
    const minAllowedY = Math.max(0, bottom - maxHeight);
    const maxAllowedY = bottom - minHeight;
    nextY = clamp(Math.round(startRect.y + deltaY), Math.min(minAllowedY, maxAllowedY), maxAllowedY);
    nextHeight = bottom - nextY;
  }

  return clampFloatingRect(
    {
      x: nextX,
      y: nextY,
      width: nextWidth,
      height: nextHeight,
    },
    safeViewport,
  );
}

/** 序列化浮窗矩形，仅持久化数值坐标与宽高。 */
export function serializeFloatingRect(rect: FloatingWindowRect): string {
  return JSON.stringify({
    x: Math.round(rect.x),
    y: Math.round(rect.y),
    width: Math.round(rect.width),
    height: Math.round(rect.height),
  });
}

/** 从持久化字符串安全解析浮窗矩形，非法数据返回 null。 */
export function parseStoredFloatingRect(
  raw: string | null | undefined,
  viewport: FloatingViewportBounds,
): FloatingWindowRect | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<FloatingWindowRect> | null;
    if (!parsed || typeof parsed !== 'object') return null;
    const { x, y, width, height } = parsed;
    if (
      typeof x !== 'number' || !Number.isFinite(x)
      || typeof y !== 'number' || !Number.isFinite(y)
      || typeof width !== 'number' || !Number.isFinite(width)
      || typeof height !== 'number' || !Number.isFinite(height)
      || width <= 0
      || height <= 0
    ) {
      return null;
    }
    return clampFloatingRect({ x, y, width, height }, viewport);
  } catch {
    return null;
  }
}
