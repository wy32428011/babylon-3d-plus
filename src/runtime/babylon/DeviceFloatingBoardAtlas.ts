import { DynamicTexture } from '@babylonjs/core/Materials/Textures/dynamicTexture.js';
import { Texture } from '@babylonjs/core/Materials/Textures/texture.js';
import type { Scene } from '@babylonjs/core/scene.js';
import type { DeviceBoardResolvedData } from '../effects/DeviceBoardDataRuntime';

export type DeviceBoardAtlasLod = 'card' | 'compact';

export type DeviceBoardAtlasDrawPayload = {
  data: DeviceBoardResolvedData;
  lod: DeviceBoardAtlasLod;
  backgroundColor: string;
  appearance: 'line' | 'none';
  appearanceColor: string;
};

export type DeviceBoardAtlasUvRect = {
  uMin: number;
  vMin: number;
  uSize: number;
  vSize: number;
};

type SlotRecord = {
  index: number;
  key: string;
  uv: DeviceBoardAtlasUvRect;
  lastSignature: string;
  pendingPayload: DeviceBoardAtlasDrawPayload | null;
  pendingSignature: string;
  queued: boolean;
};

const ATLAS_WIDTH = 2048;
const ATLAS_HEIGHT = 2048;
const ATLAS_COLS = 8;
const ATLAS_ROWS = 16;
const SLOT_WIDTH = ATLAS_WIDTH / ATLAS_COLS;
const SLOT_HEIGHT = ATLAS_HEIGHT / ATLAS_ROWS;
export const DEVICE_BOARD_ATLAS_CAPACITY = ATLAS_COLS * ATLAS_ROWS;
export const DEVICE_BOARD_DEFAULT_DRAWS_PER_FRAME = 8;

const STATUS_COLORS: Record<DeviceBoardResolvedData['status'], string> = {
  online: '#22e58b',
  stale: '#f59e0b',
  waiting: '#38bdf8',
  error: '#ef4444',
  static: '#94a3b8',
};

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
): void {
  const r = Math.min(radius, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function clampPercent(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) return Math.max(0, Math.min(100, raw));
  if (typeof raw === 'string') {
    const parsed = Number.parseFloat(raw.replace('%', '').trim());
    if (Number.isFinite(parsed)) return Math.max(0, Math.min(100, parsed));
  }
  return null;
}

function truncateText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (!text) return '';
  if (ctx.measureText(text).width <= maxWidth) return text;
  let end = text.length;
  while (end > 1 && ctx.measureText(`${text.slice(0, end)}…`).width > maxWidth) {
    end -= 1;
  }
  return `${text.slice(0, Math.max(1, end))}…`;
}

/**
 * 设备跟随立标共享动态纹理图集（2048×2048，128 槽位）：
 * - 空闲链表按设备上下线动态借还槽位，零内存泄漏；
 * - 指纹未变化跳过重绘，单帧限制最大重绘预算，帧末最多一次纹理上传。
 */
export class DeviceFloatingBoardAtlas {
  private readonly texture: DynamicTexture | null;
  private readonly freeSlots: number[] = [];
  private readonly slots = new Map<string, SlotRecord>();
  private readonly dirtyQueue: SlotRecord[] = [];
  private disposed = false;
  private totalDraws = 0;
  private totalUploads = 0;

  constructor(scene: Scene, name = 'device_floating_board_atlas') {
    const canCreateCanvas = typeof document !== 'undefined' || typeof OffscreenCanvas !== 'undefined';
    if (canCreateCanvas) {
      this.texture = new DynamicTexture(
        name,
        { width: ATLAS_WIDTH, height: ATLAS_HEIGHT },
        scene,
        false,
        Texture.BILINEAR_SAMPLINGMODE,
      );
      this.texture.hasAlpha = true;
      this.texture.wrapU = Texture.CLAMP_ADDRESSMODE;
      this.texture.wrapV = Texture.CLAMP_ADDRESSMODE;
    } else {
      this.texture = null;
    }
    for (let index = DEVICE_BOARD_ATLAS_CAPACITY - 1; index >= 0; index -= 1) {
      this.freeSlots.push(index);
    }
  }

  getTexture(): DynamicTexture | null {
    return this.texture;
  }

  getStats(): {
    capacity: number;
    allocated: number;
    pendingDirty: number;
    totalDraws: number;
    totalUploads: number;
  } {
    return {
      capacity: DEVICE_BOARD_ATLAS_CAPACITY,
      allocated: this.slots.size,
      pendingDirty: this.dirtyQueue.length,
      totalDraws: this.totalDraws,
      totalUploads: this.totalUploads,
    };
  }

  acquireSlot(key: string): DeviceBoardAtlasUvRect | null {
    if (this.disposed) return null;
    const existing = this.slots.get(key);
    if (existing) return existing.uv;
    const index = this.freeSlots.pop();
    if (index === undefined) return null;
    const col = index % ATLAS_COLS;
    const row = Math.floor(index / ATLAS_COLS);
    // 半像素内缩，避免双线性采样时相邻槽位边缘渗色
    const padU = 1 / ATLAS_WIDTH;
    const padV = 1 / ATLAS_HEIGHT;
    const uv: DeviceBoardAtlasUvRect = {
      uMin: col / ATLAS_COLS + padU,
      vMin: row / ATLAS_ROWS + padV,
      uSize: 1 / ATLAS_COLS - padU * 2,
      vSize: 1 / ATLAS_ROWS - padV * 2,
    };
    this.slots.set(key, {
      index,
      key,
      uv,
      lastSignature: '',
      pendingPayload: null,
      pendingSignature: '',
      queued: false,
    });
    return uv;
  }

  releaseSlot(key: string): void {
    const record = this.slots.get(key);
    if (!record) return;
    record.pendingPayload = null;
    record.queued = false;
    this.slots.delete(key);
    this.freeSlots.push(record.index);
  }

  releaseUnused(activeKeys: ReadonlySet<string>): void {
    for (const key of [...this.slots.keys()]) {
      if (!activeKeys.has(key)) this.releaseSlot(key);
    }
  }

  scheduleDraw(key: string, payload: DeviceBoardAtlasDrawPayload): void {
    if (this.disposed) return;
    const record = this.slots.get(key);
    if (!record) return;
    const signature = `${payload.lod}|${payload.backgroundColor}|${payload.appearance}|${payload.appearanceColor}|${payload.data.fingerprint}`;
    if (record.lastSignature === signature && !record.queued) return;
    if (record.pendingSignature === signature && record.queued) return;
    record.pendingPayload = payload;
    record.pendingSignature = signature;
    if (!record.queued) {
      record.queued = true;
      this.dirtyQueue.push(record);
    }
  }

  /** 分帧绘制脏槽位，避免多台设备同帧回包触发渲染尖峰。 */
  flush(maxDrawsPerFrame = DEVICE_BOARD_DEFAULT_DRAWS_PER_FRAME): number {
    if (this.disposed || this.dirtyQueue.length === 0) return 0;
    const limit = Math.max(1, maxDrawsPerFrame);
    const ctx = this.getCanvas2DContext();
    let drawn = 0;
    while (drawn < limit && this.dirtyQueue.length > 0) {
      const record = this.dirtyQueue.shift()!;
      record.queued = false;
      if (this.slots.get(record.key) !== record || !record.pendingPayload) continue;
      if (record.lastSignature === record.pendingSignature) {
        record.pendingPayload = null;
        continue;
      }
      if (ctx) {
        this.paintSlot(ctx, record.index, record.pendingPayload);
      }
      record.lastSignature = record.pendingSignature;
      record.pendingPayload = null;
      drawn += 1;
      this.totalDraws += 1;
    }
    if (drawn > 0) {
      this.texture?.update(false);
      this.totalUploads += 1;
    }
    return drawn;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.dirtyQueue.length = 0;
    this.slots.clear();
    this.freeSlots.length = 0;
    this.texture?.dispose();
  }

  private getCanvas2DContext(): CanvasRenderingContext2D | null {
    if (!this.texture) return null;
    try {
      const ctx = this.texture.getContext() as unknown;
      if (ctx && typeof (ctx as CanvasRenderingContext2D).fillRect === 'function') {
        return ctx as CanvasRenderingContext2D;
      }
      return null;
    } catch {
      return null;
    }
  }

  private paintSlot(
    ctx: CanvasRenderingContext2D,
    slotIndex: number,
    payload: DeviceBoardAtlasDrawPayload,
  ): void {
    const col = slotIndex % ATLAS_COLS;
    const row = Math.floor(slotIndex / ATLAS_COLS);
    const originX = col * SLOT_WIDTH;
    const originY = row * SLOT_HEIGHT;
    const accent = payload.appearanceColor === 'transparent' ? '#00cbe6' : payload.appearanceColor;
    const isTransparent = payload.backgroundColor === 'transparent';
    const hasBorder = payload.appearance !== 'none' && payload.appearanceColor !== 'transparent';
    const statusColor = STATUS_COLORS[payload.data.status] ?? STATUS_COLORS.waiting;

    ctx.save();
    ctx.clearRect(originX, originY, SLOT_WIDTH, SLOT_HEIGHT);
    ctx.beginPath();
    ctx.rect(originX, originY, SLOT_WIDTH, SLOT_HEIGHT);
    ctx.clip();

    if (payload.lod === 'compact') {
      this.paintCompactPill(
        ctx,
        originX,
        originY,
        payload.data.title,
        isTransparent ? 'transparent' : payload.backgroundColor,
        accent,
        statusColor,
        hasBorder,
      );
      ctx.restore();
      return;
    }

    const pad = 4;
    const cardX = originX + pad;
    const cardY = originY + pad;
    const cardW = SLOT_WIDTH - pad * 2;
    const cardH = SLOT_HEIGHT - pad * 2;

    // 透明无色时不填充卡片底色，完全透出后方 3D 场景；实色时绘制半透明科技底
    drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 10);
    if (!isTransparent) {
      ctx.globalAlpha = 0.92;
      ctx.fillStyle = payload.backgroundColor;
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    if (hasBorder) {
      ctx.lineWidth = 2;
      ctx.strokeStyle = accent;
      ctx.stroke();
      ctx.fillStyle = accent;
      ctx.fillRect(cardX + 10, cardY, cardW - 20, 3);
    }

    if (isTransparent) {
      ctx.shadowColor = 'rgba(0, 14, 28, 0.95)';
      ctx.shadowBlur = 6;
      ctx.shadowOffsetY = 1;
    }

    // 标题栏 + 状态呼吸点
    const headerH = 30;
    ctx.fillStyle = statusColor;
    ctx.beginPath();
    ctx.arc(cardX + 16, cardY + 17, 5, 0, Math.PI * 2);
    ctx.fill();

    ctx.font = 'bold 16px "Microsoft YaHei", sans-serif';
    ctx.fillStyle = '#f8fafc';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    const titleMaxW = cardW - 76;
    ctx.fillText(truncateText(ctx, payload.data.title, titleMaxW), cardX + 28, cardY + 17);

    if (payload.data.status === 'stale' || payload.data.status === 'error') {
      ctx.font = 'bold 11px "Microsoft YaHei", sans-serif';
      ctx.fillStyle = statusColor;
      ctx.textAlign = 'right';
      ctx.fillText(payload.data.status === 'stale' ? '陈旧' : '异常', cardX + cardW - 10, cardY + 17);
    }

    // 分隔线
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cardX + 10, cardY + headerH);
    ctx.lineTo(cardX + cardW - 10, cardY + headerH);
    ctx.stroke();

    // 数据指标行（自适应行高，最多显示 6 行保持清晰）
    const rows = payload.data.rows.slice(0, 6);
    const bodyTop = cardY + headerH + 6;
    const bodyHeight = cardH - headerH - 12;
    const rowCount = Math.max(1, rows.length);
    const rowHeight = Math.min(26, Math.floor(bodyHeight / rowCount));
    const fontSize = rowCount >= 5 ? 11 : 13;

    for (let i = 0; i < rows.length; i += 1) {
      const item = rows[i];
      const y = bodyTop + i * rowHeight + rowHeight * 0.5;
      ctx.font = `${fontSize}px "Microsoft YaHei", sans-serif`;
      ctx.textAlign = 'left';
      ctx.fillStyle = '#94a3b8';
      ctx.fillText(truncateText(ctx, item.label || item.id, 72), cardX + 12, y);

      const valueDisplay = item.valueText === '--'
        ? '--'
        : `${item.valueText}${item.unit}`;

      if (item.format === 'percent') {
        const pct = clampPercent(item.rawValue);
        const barW = 76;
        const barH = Math.max(6, Math.min(10, rowHeight - 8));
        const barX = cardX + cardW - barW - 52;
        const barY = y - barH * 0.5;
        drawRoundedRect(ctx, barX, barY, barW, barH, 3);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.15)';
        ctx.fill();
        if (pct !== null && pct > 0) {
          drawRoundedRect(ctx, barX, barY, Math.max(3, (barW * pct) / 100), barH, 3);
          ctx.fillStyle = pct < 20 ? '#ef4444' : pct < 50 ? '#f59e0b' : '#22e58b';
          ctx.fill();
        }
        ctx.textAlign = 'right';
        ctx.fillStyle = '#e2e8f0';
        ctx.fillText(truncateText(ctx, valueDisplay, 46), cardX + cardW - 10, y);
      } else if (item.format === 'badge') {
        ctx.font = `bold ${Math.max(11, fontSize - 1)}px "Microsoft YaHei", sans-serif`;
        const badgeText = truncateText(ctx, valueDisplay, 96);
        const textW = ctx.measureText(badgeText).width;
        const pillW = Math.min(cardW - 92, textW + 14);
        const pillH = Math.min(rowHeight - 3, 19);
        const pillX = cardX + cardW - pillW - 10;
        const pillY = y - pillH * 0.5;
        drawRoundedRect(ctx, pillX, pillY, pillW, pillH, 6);
        ctx.fillStyle = 'rgba(0, 203, 230, 0.22)';
        ctx.fill();
        ctx.strokeStyle = accent;
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.textAlign = 'center';
        ctx.fillStyle = '#e0faff';
        ctx.fillText(badgeText, pillX + pillW * 0.5, y);
      } else {
        ctx.font = `bold ${fontSize}px "Microsoft YaHei", sans-serif`;
        ctx.textAlign = 'right';
        ctx.fillStyle = '#f1f5f9';
        ctx.fillText(truncateText(ctx, valueDisplay, cardW - 96), cardX + cardW - 10, y);
      }
    }

    ctx.restore();
  }

  private paintCompactPill(
    ctx: CanvasRenderingContext2D,
    originX: number,
    originY: number,
    title: string,
    bg: string,
    accent: string,
    statusColor: string,
    hasBorder: boolean,
  ): void {
    const pillW = SLOT_WIDTH - 28;
    const pillH = 54;
    const x = originX + 14;
    const y = originY + (SLOT_HEIGHT - pillH) * 0.5;
    const isTransparent = bg === 'transparent';
    drawRoundedRect(ctx, x, y, pillW, pillH, 27);
    if (!isTransparent) {
      ctx.globalAlpha = 0.9;
      ctx.fillStyle = bg;
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    if (hasBorder) {
      ctx.lineWidth = 3;
      ctx.strokeStyle = accent;
      ctx.stroke();
    }
    if (isTransparent) {
      ctx.shadowColor = 'rgba(0, 14, 28, 0.95)';
      ctx.shadowBlur = 6;
      ctx.shadowOffsetY = 1;
    }

    ctx.fillStyle = statusColor;
    ctx.beginPath();
    ctx.arc(x + 28, y + pillH * 0.5, 9, 0, Math.PI * 2);
    ctx.fill();

    ctx.font = 'bold 22px "Microsoft YaHei", sans-serif';
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(truncateText(ctx, title, pillW - 56), x + 46, y + pillH * 0.5);
  }
}
