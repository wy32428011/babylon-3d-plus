import { DynamicTexture } from '@babylonjs/core/Materials/Textures/dynamicTexture.js';
import { Texture } from '@babylonjs/core/Materials/Textures/texture.js';
import type { Scene } from '@babylonjs/core/scene.js';

/** 每块两侧保留邻接像素，双线性采样跨块时不出现断笔或串行。 */
export const LED_ATLAS_GUTTER_PX = 2;

const DEFAULT_MAX_IDLE_ENTRIES = 16;
const DEFAULT_MAX_IDLE_BYTES = 8 * 1024 * 1024;

export interface LedTextAtlasLayout {
  width: number;
  height: number;
  tileWidth: number;
  tileHeight: number;
  rows: number;
  textMinX: number;
  textSpan: number;
}

export interface LedTextAtlasMetrics {
  contentWidth: number;
  contentHeight: number;
}

export interface LedTextAtlasOptions {
  textureWidth: number;
  textureHeight: number;
  backgroundColor: string;
  textColor: string;
  textStrokeColor: string;
  textStrokeWidthPx: number;
  fontSizePx: number;
  fontFamily: string;
  fontBold: boolean;
  padding: number;
  unlit: boolean;
  textureUploadInvertY: boolean;
  textVerticalNudgePx: number;
  singleLineTextBaseline: 'alphabetic' | 'middle';
  /** 仅无基底材质的兜底路径为 true，对应不透明深色背景。 */
  fallbackBackground?: boolean;
}

export interface LedTextAtlasEntry {
  readonly signature: string;
  readonly texture: DynamicTexture;
  readonly layout: LedTextAtlasLayout;
  readonly metrics: LedTextAtlasMetrics;
  readonly lineText: string;
  readonly estimatedBytes: number;
  refCount: number;
  idleOrder: number;
}

export interface LedTextAtlasLease {
  readonly entry: LedTextAtlasEntry;
  release(): void;
}

export interface LedTextAtlasCacheMetrics {
  activeEntries: number;
  idleEntries: number;
  activeRefs: number;
  hits: number;
  misses: number;
  estimatedBytes: number;
  measureCanvasAllocations: number;
}

export function ledTextureSizeError(message: string): Error {
  const error = new Error(message);
  error.name = 'LedTextureSizeError';
  return error;
}

export function isTransparentLedBackgroundColor(color: string): boolean {
  const bg = String(color ?? '').trim().toLowerCase();
  return !bg || bg === 'transparent' || bg === 'none';
}

/** 屏宽、UV 和滚动相位不属于图集内容；改变它们不能触发 Canvas 重绘或上传。 */
export function getLedAtlasSignature(text: string, o: LedTextAtlasOptions): string {
  const bg = o.fallbackBackground ? '#020402' : o.backgroundColor;
  return JSON.stringify([
    text,
    o.textColor,
    bg,
    o.textureHeight,
    o.fontSizePx,
    o.fontFamily,
    o.fontBold,
    o.textStrokeColor,
    o.textStrokeWidthPx,
    o.textVerticalNudgePx,
    o.singleLineTextBaseline,
    o.textureUploadInvertY,
  ]);
}

function estimateAtlasBytes(width: number, height: number): number {
  return Math.max(0, width) * Math.max(0, height) * 4;
}

function drawLedTextAtlas(
  ctx: CanvasRenderingContext2D,
  text: string,
  atlas: LedTextAtlasLayout,
  o: LedTextAtlasOptions,
): void {
  const backgroundColor = o.fallbackBackground ? '#020402' : o.backgroundColor;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, atlas.width, atlas.height);
  if (!isTransparentLedBackgroundColor(backgroundColor)) {
    ctx.fillStyle = backgroundColor;
    ctx.fillRect(0, 0, atlas.width, atlas.height);
  }
  ctx.font = `${o.fontBold ? 'bold ' : ''}${o.fontSizePx}px ${o.fontFamily}`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillStyle = o.textColor;
  ctx.strokeStyle = o.textStrokeColor;
  ctx.lineWidth = o.textStrokeWidthPx;
  ctx.lineJoin = 'round';
  ctx.miterLimit = 2;
  for (let row = 0; row < atlas.rows; row += 1) {
    ctx.save();
    try {
      ctx.beginPath();
      ctx.rect(0, row * atlas.tileHeight, atlas.width, atlas.tileHeight);
      ctx.clip();
      const x = LED_ATLAS_GUTTER_PX - atlas.textMinX - row * atlas.tileWidth;
      const y =
        row * atlas.tileHeight +
        LED_ATLAS_GUTTER_PX +
        o.textureHeight / 2 -
        o.textVerticalNudgePx;
      // 每块绘制同一完整字形串的不同窗口，保留连字、字距和跨块描边，不按字符截断。
      if (o.textStrokeColor) {
        ctx.strokeText(text, x, y);
      }
      ctx.fillText(text, x, y);
    } finally {
      ctx.restore();
    }
  }
}

export interface LedTextAtlasCacheOptions {
  maxIdleEntries?: number;
  maxIdleBytes?: number;
}

/**
 * 场景级共享 LED 文字图集缓存。
 * 同一场景内相同文案与样式复用同一张 DynamicTexture 与 2D Canvas，
 * 避免每台 LED 各自创建 GPU 纹理和重复绘制；图集纹理保持单位 UV 矩阵，
 * 各网格的 UV 范围通过 LedGpuScrollPlugin 的 UBO 独立映射。
 */
export class LedTextAtlasCache {
  private readonly active = new Map<string, LedTextAtlasEntry>();
  private readonly idle = new Map<string, LedTextAtlasEntry>();
  private readonly maxIdleEntries: number;
  private readonly maxIdleBytes: number;
  private measureCtx: CanvasRenderingContext2D | null = null;
  private measureCanvasAllocations = 0;
  private idleOrderSequence = 0;
  private idleBytes = 0;
  private hits = 0;
  private misses = 0;
  private disposed = false;

  private readonly scene: Scene;

  constructor(scene: Scene, options: LedTextAtlasCacheOptions = {}) {
    this.scene = scene;
    this.maxIdleEntries = Math.max(0, options.maxIdleEntries ?? DEFAULT_MAX_IDLE_ENTRIES);
    this.maxIdleBytes = Math.max(0, options.maxIdleBytes ?? DEFAULT_MAX_IDLE_BYTES);
    scene.onDisposeObservable.addOnce(() => this.dispose());
  }

  getMetrics(): LedTextAtlasCacheMetrics {
    let activeRefs = 0;
    let activeBytes = 0;
    for (const entry of this.active.values()) {
      activeRefs += entry.refCount;
      activeBytes += entry.estimatedBytes;
    }
    return {
      activeEntries: this.active.size,
      idleEntries: this.idle.size,
      activeRefs,
      hits: this.hits,
      misses: this.misses,
      estimatedBytes: activeBytes + this.idleBytes,
      measureCanvasAllocations: this.measureCanvasAllocations,
    };
  }

  acquire(text: string, options: LedTextAtlasOptions): LedTextAtlasLease {
    if (this.disposed) {
      throw new Error('LED 文字图集缓存已释放');
    }
    const signature = getLedAtlasSignature(text, options);
    const activeEntry = this.active.get(signature);
    if (activeEntry) {
      if (this.isEntryUsable(activeEntry)) {
        activeEntry.refCount += 1;
        this.hits += 1;
        return this.createLease(activeEntry);
      }
      this.active.delete(signature);
      this.disposeEntryTexture(activeEntry);
    }

    const idleEntry = this.idle.get(signature);
    if (idleEntry) {
      this.idle.delete(signature);
      this.idleBytes -= idleEntry.estimatedBytes;
      if (this.isEntryUsable(idleEntry)) {
        idleEntry.refCount = 1;
        this.active.set(signature, idleEntry);
        this.hits += 1;
        return this.createLease(idleEntry);
      }
      this.disposeEntryTexture(idleEntry);
    }

    this.misses += 1;
    const entry = this.buildEntry(signature, text, options);
    this.active.set(signature, entry);
    return this.createLease(entry);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const entry of this.active.values()) {
      this.disposeEntryTexture(entry);
    }
    for (const entry of this.idle.values()) {
      this.disposeEntryTexture(entry);
    }
    this.active.clear();
    this.idle.clear();
    this.idleBytes = 0;
    this.measureCtx = null;
  }

  private createLease(entry: LedTextAtlasEntry): LedTextAtlasLease {
    let released = false;
    return {
      entry,
      release: () => {
        if (released) return;
        released = true;
        this.releaseEntry(entry);
      },
    };
  }

  private releaseEntry(entry: LedTextAtlasEntry): void {
    if (this.disposed) return;
    if (this.active.get(entry.signature) !== entry) {
      return;
    }
    entry.refCount -= 1;
    if (entry.refCount > 0) return;

    this.active.delete(entry.signature);
    if (
      !this.isEntryUsable(entry) ||
      this.maxIdleEntries === 0 ||
      entry.estimatedBytes > this.maxIdleBytes
    ) {
      this.disposeEntryTexture(entry);
      return;
    }

    entry.idleOrder = ++this.idleOrderSequence;
    this.idle.set(entry.signature, entry);
    this.idleBytes += entry.estimatedBytes;
    this.evictIdleEntries();
  }

  private evictIdleEntries(): void {
    if (this.idle.size <= this.maxIdleEntries && this.idleBytes <= this.maxIdleBytes) {
      return;
    }
    // Map 迭代顺序即插入/最近归还顺序，最先插入的即为最旧空闲条目。
    for (const [key, entry] of this.idle) {
      if (this.idle.size <= this.maxIdleEntries && this.idleBytes <= this.maxIdleBytes) {
        break;
      }
      this.idle.delete(key);
      this.idleBytes -= entry.estimatedBytes;
      this.disposeEntryTexture(entry);
    }
  }

  private isEntryUsable(entry: LedTextAtlasEntry): boolean {
    return Boolean(entry.texture.getInternalTexture()) && this.scene.textures.includes(entry.texture);
  }

  private getMeasureContext(): CanvasRenderingContext2D {
    if (this.measureCtx) return this.measureCtx;
    const engine = this.scene.getEngine() as unknown as {
      createCanvas?: (width: number, height: number) => HTMLCanvasElement | OffscreenCanvas;
    };
    if (typeof engine.createCanvas !== 'function') {
      throw new Error('无法创建文字测量上下文');
    }
    const canvas = engine.createCanvas(1, 1);
    const ctx = canvas.getContext('2d') as CanvasRenderingContext2D | null;
    if (!ctx) {
      throw new Error('无法创建文字测量上下文');
    }
    this.measureCtx = ctx;
    this.measureCanvasAllocations += 1;
    return ctx;
  }

  private measureAtlas(
    text: string,
    o: LedTextAtlasOptions,
  ): { layout: LedTextAtlasLayout; metrics: LedTextAtlasMetrics; lineText: string } {
    const ctx = this.getMeasureContext();
    ctx.font = `${o.fontBold ? 'bold ' : ''}${o.fontSizePx}px ${o.fontFamily}`;
    ctx.textAlign = 'left';
    const lineText =
      text
        .replace(/[\r\n\u2028\u2029]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim() || ' ';
    const met = ctx.measureText(lineText);
    const stroke = o.textStrokeColor ? o.textStrokeWidthPx / 2 : 0;
    const textMinX = Math.floor(
      Math.min(0, -(met.actualBoundingBoxLeft || 0)) - stroke - LED_ATLAS_GUTTER_PX,
    );
    const textMaxX = Math.ceil(
      Math.max(met.width, met.actualBoundingBoxRight || 0) + stroke + LED_ATLAS_GUTTER_PX,
    );
    const textSpan = Math.max(1, textMaxX - textMinX);
    const maxSize = Math.floor(this.scene.getEngine().getCaps().maxTextureSize);
    const tileHeight = o.textureHeight + LED_ATLAS_GUTTER_PX * 2;
    if (!Number.isFinite(maxSize) || maxSize < tileHeight) {
      throw ledTextureSizeError(
        `设备纹理上限 ${maxSize} 无法容纳固定字号的 ${tileHeight}px 图集行`,
      );
    }
    const tileWidth = Math.min(textSpan, maxSize - LED_ATLAS_GUTTER_PX * 2);
    const rows = Math.ceil(textSpan / tileWidth);
    if (
      !Number.isFinite(textSpan) ||
      !Number.isFinite(met.width) ||
      rows > Math.floor(maxSize / tileHeight)
    ) {
      throw ledTextureSizeError(
        `文字需要 ${rows} 行 ${tileWidth}×${tileHeight} 图集，超过设备 ${maxSize}×${maxSize} 容量；保留上次画面，不缩字或截断`,
      );
    }
    return {
      layout: {
        width: tileWidth + LED_ATLAS_GUTTER_PX * 2,
        height: rows * tileHeight,
        tileWidth,
        tileHeight,
        rows,
        textMinX,
        textSpan,
      },
      metrics: {
        contentWidth: met.width,
        contentHeight:
          (met.actualBoundingBoxAscent ?? o.fontSizePx * 0.72) +
          (met.actualBoundingBoxDescent ?? o.fontSizePx * 0.28),
      },
      lineText,
    };
  }

  private buildEntry(
    signature: string,
    text: string,
    options: LedTextAtlasOptions,
  ): LedTextAtlasEntry {
    const { layout, metrics, lineText } = this.measureAtlas(text, options);
    let texture: DynamicTexture | null = null;
    try {
      texture = new DynamicTexture(
        `ledSharedAtlas_${Date.now()}`,
        { width: layout.width, height: layout.height },
        this.scene,
        false,
        Texture.BILINEAR_SAMPLINGMODE,
      );
      const actualSize = texture.getSize();
      if (actualSize.width !== layout.width || actualSize.height !== layout.height) {
        throw new Error(
          `设备未按要求分配 ${layout.width}×${layout.height} 图集，保留上次画面`,
        );
      }
      texture.wrapU = Texture.CLAMP_ADDRESSMODE;
      texture.wrapV = Texture.CLAMP_ADDRESSMODE;
      // 共享图集始终保持单位 UV 矩阵，网格 UV 范围由 LedGpuScrollPlugin 的 UBO 映射。
      texture.uScale = 1;
      texture.vScale = 1;
      texture.uOffset = 0;
      texture.vOffset = 0;
      texture.hasAlpha = !options.fallbackBackground;
      const ctx = texture.getContext() as CanvasRenderingContext2D | null;
      if (!ctx || ctx.canvas.width !== layout.width || ctx.canvas.height !== layout.height) {
        throw new Error('DynamicTexture 不提供所需大小的 2D 绘图上下文');
      }
      drawLedTextAtlas(ctx, lineText, layout, options);
      texture.update(options.textureUploadInvertY);
      if (!texture.getInternalTexture() || !texture.isReady()) {
        throw new Error('文字图集尚未成功上传，保留上次画面');
      }
      return {
        signature,
        texture,
        layout,
        metrics,
        lineText,
        estimatedBytes: estimateAtlasBytes(layout.width, layout.height),
        refCount: 1,
        idleOrder: 0,
      };
    } catch (error) {
      if (texture) {
        try {
          texture.dispose();
        } catch {
          // 清理未完成图集失败不覆盖原始错误
        }
      }
      throw error;
    }
  }

  private disposeEntryTexture(entry: LedTextAtlasEntry): void {
    try {
      entry.texture.dispose();
    } catch {
      // 单条图集销毁失败不阻断缓存回收
    }
  }
}

const sceneAtlasCaches = new WeakMap<Scene, LedTextAtlasCache>();

/** 获取指定 Scene 的共享 LED 文字图集缓存单例。 */
export function getLedTextAtlasCache(scene: Scene): LedTextAtlasCache {
  let cache = sceneAtlasCaches.get(scene);
  if (!cache) {
    cache = new LedTextAtlasCache(scene);
    sceneAtlasCaches.set(scene, cache);
  }
  return cache;
}
