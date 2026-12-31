import type { CadSelectionRegionBoundsMeters } from '../../../electron/shared/editorAgent';
import type { SceneDocument } from '../model/SceneDocument';

export type CadRegionSelectionPhase = 'idle' | 'selecting' | 'dragging' | 'selected';

export interface CadRegionSelectionSessionSnapshot {
  readonly phase: CadRegionSelectionPhase;
  readonly cadEntityId: string | null;
  readonly drawingName: string | null;
  readonly groundYMeters: number;
  readonly regionBounds: CadSelectionRegionBoundsMeters | null;
  readonly anchorPoint: { readonly x: number; readonly z: number } | null;
  readonly notice: string | null;
  readonly autoLaunchPlacementOnComplete: boolean;
  readonly placementBusy: boolean;
}

export interface ResolvedCadSelectionTarget {
  cadEntityId: string;
  drawingName: string;
  groundYMeters: number;
  worldBounds: {
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
    centerX: number;
    centerZ: number;
    widthMeters: number;
    depthMeters: number;
  };
}

export interface CadRegionPlacementTriggerEvent {
  regionBounds: CadSelectionRegionBoundsMeters;
  cadEntityId: string | null;
  drawingName: string | null;
  source: 'drag_complete' | 'hud_button' | 'drawer_button';
}

export const CAD_REGION_MIN_EDGE_METERS = 0.25;
const MAX_ABS_COORD_METERS = 100000;

function roundMeters(value: number): number {
  return Number.isFinite(value) ? Math.round(value * 10000) / 10000 : 0;
}

function isValidCoord(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= MAX_ABS_COORD_METERS;
}

/**
 * 归一化任意来源（视口拖拽 / LLM 工具参数 / 卡片重算）的 CAD 框选区域坐标：
 * 自动保证 min <= max、计算中心与宽高，并拦截非有限值或过小区域。
 */
export function normalizeCadSelectionRegionBounds(
  raw: {
    minX?: number;
    maxX?: number;
    minZ?: number;
    maxZ?: number;
    groundYMeters?: number;
    cadEntityId?: string | null;
    drawingName?: string | null;
    label?: string | null;
  } | null | undefined,
  options: { minEdgeMeters?: number } = {},
): CadSelectionRegionBoundsMeters | null {
  if (!raw || typeof raw !== 'object') return null;
  if (
    !isValidCoord(raw.minX) ||
    !isValidCoord(raw.maxX) ||
    !isValidCoord(raw.minZ) ||
    !isValidCoord(raw.maxZ)
  ) {
    return null;
  }

  const minX = roundMeters(Math.min(raw.minX, raw.maxX));
  const maxX = roundMeters(Math.max(raw.minX, raw.maxX));
  const minZ = roundMeters(Math.min(raw.minZ, raw.maxZ));
  const maxZ = roundMeters(Math.max(raw.minZ, raw.maxZ));
  const widthMeters = roundMeters(maxX - minX);
  const depthMeters = roundMeters(maxZ - minZ);
  const minEdge = options.minEdgeMeters ?? CAD_REGION_MIN_EDGE_METERS;
  if (widthMeters < minEdge || depthMeters < minEdge) {
    return null;
  }

  const groundYMeters = isValidCoord(raw.groundYMeters) ? roundMeters(raw.groundYMeters) : 0;
  const centerX = roundMeters((minX + maxX) / 2);
  const centerZ = roundMeters((minZ + maxZ) / 2);
  const label = typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim().slice(0, 60) : null;

  return {
    ...(typeof raw.cadEntityId === 'string' && raw.cadEntityId.trim()
      ? { cadEntityId: raw.cadEntityId.trim() }
      : {}),
    ...(typeof raw.drawingName === 'string' && raw.drawingName.trim()
      ? { drawingName: raw.drawingName.trim() }
      : {}),
    minX,
    maxX,
    minZ,
    maxZ,
    groundYMeters,
    widthMeters,
    depthMeters,
    centerX,
    centerZ,
    ...(label ? { label } : {}),
  };
}

/** 格式化框选区域可读文案（例如：18.4m × 12.6m [X: -12.0~6.4m, Z: -2.0~10.6m]）。 */
export function formatCadSelectionRegionText(bounds: CadSelectionRegionBoundsMeters): string {
  return `${bounds.widthMeters.toFixed(1)}m × ${bounds.depthMeters.toFixed(1)}m [X: ${bounds.minX.toFixed(1)}~${bounds.maxX.toFixed(1)}m, Z: ${bounds.minZ.toFixed(1)}~${bounds.maxZ.toFixed(1)}m]`;
}

/**
 * 解析当前场景可用于框选的目标 CAD 参考图实体（优先指定 ID → 当前选中 CAD → 主 CAD），
 * 并按实体 Transform 计算世界米制标高与平面外接框（与 analyzeImportedCad 严格保持一致）。
 */
export function resolveTargetCadEntityForSelection(
  scene: Pick<SceneDocument, 'entityIds' | 'entities' | 'selectedEntityId'>,
  preferredCadEntityId?: string | null,
): ResolvedCadSelectionTarget | null {
  const findCad = (id: string | null | undefined) => {
    if (!id) return null;
    const ent = scene.entities[id];
    return ent?.components.cadReference ? ent : null;
  };

  let target = findCad(preferredCadEntityId) ?? findCad(scene.selectedEntityId);
  if (!target) {
    for (const id of scene.entityIds) {
      const candidate = findCad(id);
      if (candidate) {
        target = candidate;
        break;
      }
    }
  }
  if (!target || !target.components.cadReference) return null;

  const cadRef = target.components.cadReference;
  const tf = target.components.transform;
  const sx = Number.isFinite(tf.scale.x) ? tf.scale.x : 1;
  const sz = Number.isFinite(tf.scale.z) ? tf.scale.z : 1;
  const yaw = Number.isFinite(tf.rotation.y) ? tf.rotation.y : 0;
  const cos = Math.cos(yaw);
  const sin = Math.sin(yaw);
  const px = Number.isFinite(tf.position.x) ? tf.position.x : 0;
  const py = Number.isFinite(tf.position.y) ? tf.position.y : 0;
  const pz = Number.isFinite(tf.position.z) ? tf.position.z : 0;

  const toWorldXZ = (lx: number, lz: number) => {
    const slx = lx * sx;
    const slz = lz * sz;
    return {
      x: roundMeters(slx * cos + slz * sin + px),
      z: roundMeters(-slx * sin + slz * cos + pz),
    };
  };

  const b = cadRef.bounds;
  const corners = [
    toWorldXZ(b.min.x, b.min.z),
    toWorldXZ(b.min.x, b.max.z),
    toWorldXZ(b.max.x, b.min.z),
    toWorldXZ(b.max.x, b.max.z),
  ];

  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  for (const c of corners) {
    if (c.x < minX) minX = c.x;
    if (c.x > maxX) maxX = c.x;
    if (c.z < minZ) minZ = c.z;
    if (c.z > maxZ) maxZ = c.z;
  }
  if (!Number.isFinite(minX)) {
    minX = px - 10;
    maxX = px + 10;
    minZ = pz - 10;
    maxZ = pz + 10;
  }

  return {
    cadEntityId: target.id,
    drawingName: target.name.trim() || 'CAD图纸',
    groundYMeters: roundMeters(py),
    worldBounds: {
      minX: roundMeters(minX),
      maxX: roundMeters(maxX),
      minZ: roundMeters(minZ),
      maxZ: roundMeters(maxZ),
      centerX: roundMeters((minX + maxX) / 2),
      centerZ: roundMeters((minZ + maxZ) / 2),
      widthMeters: roundMeters(Math.max(1, maxX - minX)),
      depthMeters: roundMeters(Math.max(1, maxZ - minZ)),
    },
  };
}

const INITIAL_SNAPSHOT: CadRegionSelectionSessionSnapshot = Object.freeze({
  phase: 'idle',
  cadEntityId: null,
  drawingName: null,
  groundYMeters: 0,
  regionBounds: null,
  anchorPoint: null,
  notice: null,
  autoLaunchPlacementOnComplete: false,
  placementBusy: false,
});

let snapshot: CadRegionSelectionSessionSnapshot = INITIAL_SNAPSHOT;
let previousSelectedBeforeDrag: CadSelectionRegionBoundsMeters | null = null;
const listeners = new Set<() => void>();
const placementTriggerListeners = new Set<(event: CadRegionPlacementTriggerEvent) => void>();

function publish(next: CadRegionSelectionSessionSnapshot): void {
  snapshot = next;
  for (const fn of [...listeners]) {
    try {
      fn();
    } catch {
      // 忽略单个订阅者异常
    }
  }
}

function emitPlacementTrigger(event: CadRegionPlacementTriggerEvent): void {
  for (const fn of [...placementTriggerListeners]) {
    try {
      fn(event);
    } catch {
      // 忽略单个订阅者异常
    }
  }
}

export function getCadRegionSelectionSnapshot(): CadRegionSelectionSessionSnapshot {
  return snapshot;
}

export function isCadRegionSelectionInteractive(): boolean {
  return snapshot.phase === 'selecting' || snapshot.phase === 'dragging';
}

export function setCadRegionPlacementBusy(busy: boolean): void {
  const nextBusy = Boolean(busy);
  if (snapshot.placementBusy === nextBusy) return;
  publish({
    ...snapshot,
    placementBusy: nextBusy,
  });
}

export function subscribeCadRegionSelection(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function subscribeCadRegionPlacementRequest(
  listener: (event: CadRegionPlacementTriggerEvent) => void,
): () => void {
  placementTriggerListeners.add(listener);
  return () => {
    placementTriggerListeners.delete(listener);
  };
}

/** 主动触发「用智能体在此框选区域摆放模型」（由视口 HUD 或面板快捷按钮调用）。 */
export function requestCadRegionPlacement(
  source: CadRegionPlacementTriggerEvent['source'] = 'hud_button',
  explicitBounds?: CadSelectionRegionBoundsMeters | null,
): boolean {
  const bounds = explicitBounds ?? snapshot.regionBounds;
  if (!bounds) return false;
  emitPlacementTrigger({
    regionBounds: bounds,
    cadEntityId: bounds.cadEntityId ?? snapshot.cadEntityId,
    drawingName: bounds.drawingName ?? snapshot.drawingName,
    source,
  });
  return true;
}

/** 启动 3D 视口 CAD 区域框选模式（进入十字准星等待左键拖拉）。 */
export function startCadRegionSelection(params: {
  cadEntityId: string;
  drawingName: string;
  groundYMeters: number;
  autoLaunchPlacementOnComplete?: boolean;
}): void {
  previousSelectedBeforeDrag =
    snapshot.phase === 'selected' && snapshot.cadEntityId === params.cadEntityId
      ? snapshot.regionBounds
      : null;
  publish({
    phase: 'selecting',
    cadEntityId: params.cadEntityId,
    drawingName: params.drawingName,
    groundYMeters: isValidCoord(params.groundYMeters) ? roundMeters(params.groundYMeters) : 0,
    regionBounds: previousSelectedBeforeDrag,
    anchorPoint: null,
    notice: null,
    autoLaunchPlacementOnComplete: Boolean(params.autoLaunchPlacementOnComplete),
    placementBusy: snapshot.placementBusy,
  });
}

/** 左键按下 CAD 水平面起点，开始实时拖拽选框。 */
export function beginCadRegionDrag(anchor: { x: number; z: number }): boolean {
  if (snapshot.phase !== 'selecting') return false;
  if (!isValidCoord(anchor.x) || !isValidCoord(anchor.z)) {
    setCadRegionSelectionNotice('落点坐标超出范围，请调整视角俯视 CAD 图纸后再拖拽框选。');
    return false;
  }
  const ax = roundMeters(anchor.x);
  const az = roundMeters(anchor.z);
  publish({
    ...snapshot,
    phase: 'dragging',
    anchorPoint: { x: ax, z: az },
    regionBounds: {
      ...(snapshot.cadEntityId ? { cadEntityId: snapshot.cadEntityId } : {}),
      ...(snapshot.drawingName ? { drawingName: snapshot.drawingName } : {}),
      minX: ax,
      maxX: ax,
      minZ: az,
      maxZ: az,
      groundYMeters: snapshot.groundYMeters,
      widthMeters: 0,
      depthMeters: 0,
      centerX: ax,
      centerZ: az,
    },
    notice: null,
  });
  return true;
}

/** 鼠标左键拖拽移动时实时更新 3D 矩形选框。 */
export function updateCadRegionDrag(current: { x: number; z: number }): void {
  if (snapshot.phase !== 'dragging' || !snapshot.anchorPoint) return;
  if (!isValidCoord(current.x) || !isValidCoord(current.z)) return;
  const cx = roundMeters(current.x);
  const cz = roundMeters(current.z);
  const minX = roundMeters(Math.min(snapshot.anchorPoint.x, cx));
  const maxX = roundMeters(Math.max(snapshot.anchorPoint.x, cx));
  const minZ = roundMeters(Math.min(snapshot.anchorPoint.z, cz));
  const maxZ = roundMeters(Math.max(snapshot.anchorPoint.z, cz));
  publish({
    ...snapshot,
    regionBounds: {
      ...(snapshot.cadEntityId ? { cadEntityId: snapshot.cadEntityId } : {}),
      ...(snapshot.drawingName ? { drawingName: snapshot.drawingName } : {}),
      minX,
      maxX,
      minZ,
      maxZ,
      groundYMeters: snapshot.groundYMeters,
      widthMeters: roundMeters(maxX - minX),
      depthMeters: roundMeters(maxZ - minZ),
      centerX: roundMeters((minX + maxX) / 2),
      centerZ: roundMeters((minZ + maxZ) / 2),
    },
    notice: null,
  });
}

/** 松开鼠标左键结束拖拽：满足最小尺寸则锁定选区并视配置自动触发智能体摆放；否则保持框选模式并提示重拉。 */
export function completeCadRegionDrag(
  end: { x: number; z: number },
  options: { minEdgeMeters?: number } = {},
): CadSelectionRegionBoundsMeters | null {
  if (snapshot.phase !== 'dragging' || !snapshot.anchorPoint) return null;
  const normalized = normalizeCadSelectionRegionBounds(
    {
      minX: snapshot.anchorPoint.x,
      maxX: end.x,
      minZ: snapshot.anchorPoint.z,
      maxZ: end.z,
      groundYMeters: snapshot.groundYMeters,
      cadEntityId: snapshot.cadEntityId,
      drawingName: snapshot.drawingName,
      label: '框选区域',
    },
    options,
  );

  if (!normalized) {
    publish({
      ...snapshot,
      phase: 'selecting',
      anchorPoint: null,
      regionBounds: previousSelectedBeforeDrag,
      notice: '框选范围过小（至少 0.3m × 0.3m），请按住鼠标左键在 CAD 图纸上拖拽拉出目标区域。',
    });
    return null;
  }

  const shouldAutoLaunch = snapshot.autoLaunchPlacementOnComplete;
  previousSelectedBeforeDrag = normalized;
  publish({
    phase: 'selected',
    cadEntityId: snapshot.cadEntityId,
    drawingName: snapshot.drawingName,
    groundYMeters: snapshot.groundYMeters,
    regionBounds: normalized,
    anchorPoint: null,
    notice: null,
    autoLaunchPlacementOnComplete: false,
    placementBusy: snapshot.placementBusy,
  });

  if (shouldAutoLaunch) {
    emitPlacementTrigger({
      regionBounds: normalized,
      cadEntityId: normalized.cadEntityId ?? snapshot.cadEntityId,
      drawingName: normalized.drawingName ?? snapshot.drawingName,
      source: 'drag_complete',
    });
  }
  return normalized;
}

/** 取消当前拖拽动作，回到待框选态（或恢复拖拽前的锁定选区）。 */
export function cancelCadRegionDrag(): void {
  if (snapshot.phase !== 'dragging') return;
  publish({
    ...snapshot,
    phase: 'selecting',
    anchorPoint: null,
    regionBounds: previousSelectedBeforeDrag,
    notice: null,
  });
}

/** 退出鼠标框选交互态（例如按 Esc 或点“取消框选”）：若此前已有有效锁定选区则恢复 selected，否则回到 idle。 */
export function stopCadRegionSelectionMode(): void {
  if (snapshot.phase === 'idle' || snapshot.phase === 'selected') return;
  if (previousSelectedBeforeDrag) {
    publish({
      ...snapshot,
      phase: 'selected',
      regionBounds: previousSelectedBeforeDrag,
      anchorPoint: null,
      notice: null,
      autoLaunchPlacementOnComplete: false,
      placementBusy: snapshot.placementBusy,
    });
    return;
  }
  publish({
    ...INITIAL_SNAPSHOT,
    placementBusy: snapshot.placementBusy,
  });
}

/** 以编程方式直接设置或清空锁定选区（用于测试、卡片切换或外部同步）。 */
export function setSelectedCadRegion(bounds: CadSelectionRegionBoundsMeters | null): void {
  if (!bounds) {
    clearCadRegionSelection();
    return;
  }
  const normalized = normalizeCadSelectionRegionBounds(bounds);
  if (!normalized) {
    clearCadRegionSelection();
    return;
  }
  previousSelectedBeforeDrag = normalized;
  publish({
    phase: 'selected',
    cadEntityId: normalized.cadEntityId ?? snapshot.cadEntityId,
    drawingName: normalized.drawingName ?? snapshot.drawingName,
    groundYMeters: normalized.groundYMeters,
    regionBounds: normalized,
    anchorPoint: null,
    notice: null,
    autoLaunchPlacementOnComplete: false,
    placementBusy: snapshot.placementBusy,
  });
}

/** 彻底清空框选区域与框选模式。 */
export function clearCadRegionSelection(): void {
  previousSelectedBeforeDrag = null;
  if (snapshot.phase === 'idle' && !snapshot.regionBounds && !snapshot.notice) return;
  publish({
    ...INITIAL_SNAPSHOT,
    placementBusy: snapshot.placementBusy,
  });
}

export function setCadRegionSelectionNotice(message: string | null): void {
  if (snapshot.phase === 'idle') return;
  publish({
    ...snapshot,
    notice: message,
  });
}
