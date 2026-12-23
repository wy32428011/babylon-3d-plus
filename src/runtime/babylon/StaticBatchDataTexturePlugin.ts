import { Constants } from '@babylonjs/core/Engines/constants.js';
import { MaterialDefines } from '@babylonjs/core/Materials/materialDefines.js';
import { MaterialPluginBase } from '@babylonjs/core/Materials/materialPluginBase.js';
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture.js';
import { Texture } from '@babylonjs/core/Materials/Textures/texture.js';
import type {
  AbstractEngine,
  AbstractMesh,
  Mesh,
  Scene,
  SubMesh,
  UniformBuffer,
} from '@babylonjs/core';

export const STATIC_BATCH_SLOT_ATTRIBUTE = 'zendingStaticBatchSlot';
export const STATIC_BATCH_MAX_SLOTS = 1024;
export const STATIC_BATCH_MAX_SLOT_LIMIT = 4096;
export const STATIC_BATCH_TEXTURE_HEIGHT = 2;

const clampByte = (value: number): number => {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(255, Math.round(value * 255)));
};

export type StaticBatchSlotState = {
  readonly visible: boolean;
  readonly tint: readonly [number, number, number];
  readonly highlight: readonly [number, number, number, number];
};

export type StaticBatchDirtySlotRange = {
  readonly minSlot: number;
  readonly maxSlot: number;
  readonly count: number;
};

/**
 * 借鉴 xeokit / iTwin.js Data Texture 思路的跨形状静态合批状态插件。
 * 使用宽度为 slotCapacity、高度为 2 的 RGBA8 RawTexture（NEAREST、无 mipmap）：
 * - Row 0 (v = 0.25): R/G/B = tint 色调乘法，A = 显隐 (< 0.5 时 discard)
 * - Row 1 (v = 0.75): R/G/B = highlight 高亮色，A = 高亮混合强度
 * 全程在片元着色器采样，仅由顶点着色器传递 varying float，避免部分核显无顶点纹理单元。
 * 状态数组始终原地写入并仅在发生真实变更且显式 flush() 时上传，零帧循环轮询。
 */
export class StaticBatchDataTexturePlugin extends MaterialPluginBase {
  private readonly slotCapacity: number;
  private readonly stateData: Uint8Array;
  private readonly stateTexture: RawTexture;
  private dirty = false;
  private dirtyMinSlot = Number.POSITIVE_INFINITY;
  private dirtyMaxSlot = -1;
  private uploadCount = 0;
  private slotWriteCount = 0;
  private disposed = false;

  constructor(material: PBRMaterial | StandardMaterial, scene: Scene, slotCount: number) {
    super(
      material,
      'StaticBatchDataTexture',
      225,
      { ZENDING_STATIC_BATCH_DTX: true },
      true,
      false,
    );
    const normalized = Number.isFinite(slotCount) ? Math.floor(slotCount) : 1;
    this.slotCapacity = Math.max(1, Math.min(STATIC_BATCH_MAX_SLOT_LIMIT, normalized));
    this.stateData = new Uint8Array(this.slotCapacity * STATIC_BATCH_TEXTURE_HEIGHT * 4);
    this.resetStateData();

    this.stateTexture = new RawTexture(
      this.stateData,
      this.slotCapacity,
      STATIC_BATCH_TEXTURE_HEIGHT,
      Constants.TEXTUREFORMAT_RGBA,
      scene,
      false,
      false,
      Texture.NEAREST_SAMPLINGMODE,
      Constants.TEXTURETYPE_UNSIGNED_BYTE,
    );
    this.stateTexture.name = `zendingStaticBatchDtx_${material.name}`;
    this.stateTexture.wrapU = Texture.CLAMP_ADDRESSMODE;
    this.stateTexture.wrapV = Texture.CLAMP_ADDRESSMODE;

    this.registerForExtraEvents = true;
    this.doNotSerialize = true;
    this._enable(true);
  }

  override getClassName(): string {
    return 'StaticBatchDataTexturePlugin';
  }

  getSlotCapacity(): number {
    return this.slotCapacity;
  }

  getTexture(): RawTexture {
    return this.stateTexture;
  }

  getStateDataSnapshot(): Uint8Array {
    return Uint8Array.from(this.stateData);
  }

  hasPendingChanges(): boolean {
    return !this.disposed && this.dirty;
  }

  getDirtySlotRange(): StaticBatchDirtySlotRange | null {
    if (!this.dirty || this.dirtyMaxSlot < this.dirtyMinSlot) return null;
    return {
      minSlot: this.dirtyMinSlot,
      maxSlot: this.dirtyMaxSlot,
      count: this.dirtyMaxSlot - this.dirtyMinSlot + 1,
    };
  }

  getUploadCount(): number {
    return this.uploadCount;
  }

  getSlotWriteCount(): number {
    return this.slotWriteCount;
  }

  getSlotState(slot: number): StaticBatchSlotState | null {
    if (!this.isValidSlot(slot)) return null;
    const row0 = slot * 4;
    const row1 = (this.slotCapacity + slot) * 4;
    return {
      visible: this.stateData[row0 + 3] >= 128,
      tint: [this.stateData[row0] / 255, this.stateData[row0 + 1] / 255, this.stateData[row0 + 2] / 255],
      highlight: [
        this.stateData[row1] / 255,
        this.stateData[row1 + 1] / 255,
        this.stateData[row1 + 2] / 255,
        this.stateData[row1 + 3] / 255,
      ],
    };
  }

  setSlotVisible(slot: number, visible: boolean): boolean {
    if (!this.isValidSlot(slot)) return false;
    const offset = slot * 4 + 3;
    const next = visible ? 255 : 0;
    if (this.stateData[offset] === next) return false;
    this.stateData[offset] = next;
    this.markSlotDirty(slot);
    return true;
  }

  setSlotTint(slot: number, r: number, g: number, b: number): boolean {
    if (!this.isValidSlot(slot)) return false;
    const offset = slot * 4;
    const nr = clampByte(r);
    const ng = clampByte(g);
    const nb = clampByte(b);
    if (
      this.stateData[offset] === nr &&
      this.stateData[offset + 1] === ng &&
      this.stateData[offset + 2] === nb
    ) {
      return false;
    }
    this.stateData[offset] = nr;
    this.stateData[offset + 1] = ng;
    this.stateData[offset + 2] = nb;
    this.markSlotDirty(slot);
    return true;
  }

  setSlotHighlight(slot: number, r: number, g: number, b: number, strength: number): boolean {
    if (!this.isValidSlot(slot)) return false;
    const row1Offset = (this.slotCapacity + slot) * 4;
    const nr = clampByte(r);
    const ng = clampByte(g);
    const nb = clampByte(b);
    const na = clampByte(strength);
    if (
      this.stateData[row1Offset] === nr &&
      this.stateData[row1Offset + 1] === ng &&
      this.stateData[row1Offset + 2] === nb &&
      this.stateData[row1Offset + 3] === na
    ) {
      return false;
    }
    this.stateData[row1Offset] = nr;
    this.stateData[row1Offset + 1] = ng;
    this.stateData[row1Offset + 2] = nb;
    this.stateData[row1Offset + 3] = na;
    this.markSlotDirty(slot);
    return true;
  }

  /** 仅在存在未上传变更时更新 GPU RawTexture（原地更新现有纹理缓冲，不重新分配贴图）。 */
  flush(): boolean {
    if (this.disposed || !this.dirty) return false;
    this.dirty = false;
    this.dirtyMinSlot = Number.POSITIVE_INFINITY;
    this.dirtyMaxSlot = -1;
    this.stateTexture.update(this.stateData);
    this.uploadCount += 1;
    return true;
  }

  override dispose(doNotRecurse?: boolean): void {
    if (!this.disposed) {
      this.disposed = true;
      this.dirty = false;
      this.dirtyMinSlot = Number.POSITIVE_INFINITY;
      this.dirtyMaxSlot = -1;
      this.stateTexture.dispose();
    }
    super.dispose(doNotRecurse);
  }

  override prepareDefines(defines: MaterialDefines, _scene: Scene, mesh: AbstractMesh): void {
    defines.ZENDING_STATIC_BATCH_DTX = mesh.isVerticesDataPresent(STATIC_BATCH_SLOT_ATTRIBUTE);
  }

  override getAttributes(attributes: string[], _scene: Scene, mesh: Mesh): void {
    if (mesh.isVerticesDataPresent(STATIC_BATCH_SLOT_ATTRIBUTE)) {
      attributes.push(STATIC_BATCH_SLOT_ATTRIBUTE);
    }
  }

  override getSamplers(samplers: string[]): void {
    samplers.push('zendingStaticBatchDtx');
  }

  override getUniforms() {
    return { externalUniforms: ['zendingStaticBatchTexWidth'] };
  }

  override hardBindForSubMesh(
    _buffer: UniformBuffer,
    _scene: Scene,
    _engine: AbstractEngine,
    subMesh: SubMesh,
  ): void {
    const effect = subMesh.effect;
    if (!effect || this.disposed) return;
    effect.setFloat('zendingStaticBatchTexWidth', this.slotCapacity);
    effect.setTexture('zendingStaticBatchDtx', this.stateTexture);
  }

  override getCustomCode(shaderType: string): Record<string, string> | null {
    if (shaderType === 'vertex') {
      return {
        CUSTOM_VERTEX_DEFINITIONS: `
#ifdef ZENDING_STATIC_BATCH_DTX
attribute float ${STATIC_BATCH_SLOT_ATTRIBUTE};
varying float vZendingBatchSlot;
#endif`,
        CUSTOM_VERTEX_MAIN_BEGIN: `
#ifdef ZENDING_STATIC_BATCH_DTX
vZendingBatchSlot = ${STATIC_BATCH_SLOT_ATTRIBUTE};
#endif`,
      };
    }
    if (shaderType !== 'fragment') return null;

    const fragmentDefinitions = `
#ifdef ZENDING_STATIC_BATCH_DTX
uniform sampler2D zendingStaticBatchDtx;
uniform float zendingStaticBatchTexWidth;
varying float vZendingBatchSlot;
#endif`;
    const fragmentMainBegin = `
#ifdef ZENDING_STATIC_BATCH_DTX
float zendingDtxU = (floor(vZendingBatchSlot + 0.5) + 0.5) / max(zendingStaticBatchTexWidth, 1.0);
vec4 zendingDtxRow0 = texture2D(zendingStaticBatchDtx, vec2(zendingDtxU, 0.25));
if (zendingDtxRow0.a < 0.5) { discard; }
#endif`;
    const outputVar = this._material instanceof PBRMaterial ? 'finalColor' : 'color';
    const fragmentBeforeFragColor = `
#ifdef ZENDING_STATIC_BATCH_DTX
vec4 zendingDtxRow1 = texture2D(zendingStaticBatchDtx, vec2(zendingDtxU, 0.75));
${outputVar}.rgb *= zendingDtxRow0.rgb;
${outputVar}.rgb = mix(${outputVar}.rgb, zendingDtxRow1.rgb, zendingDtxRow1.a);
#endif`;

    return {
      CUSTOM_FRAGMENT_DEFINITIONS: fragmentDefinitions,
      CUSTOM_FRAGMENT_MAIN_BEGIN: fragmentMainBegin,
      CUSTOM_FRAGMENT_BEFORE_FRAGCOLOR: fragmentBeforeFragColor,
    };
  }

  private markSlotDirty(slot: number): void {
    this.dirty = true;
    this.slotWriteCount += 1;
    if (slot < this.dirtyMinSlot) this.dirtyMinSlot = slot;
    if (slot > this.dirtyMaxSlot) this.dirtyMaxSlot = slot;
  }

  private isValidSlot(slot: number): boolean {
    return !this.disposed && Number.isInteger(slot) && slot >= 0 && slot < this.slotCapacity;
  }

  private resetStateData(): void {
    // Row 0 默认纯白且完全可见 (255, 255, 255, 255)
    for (let slot = 0; slot < this.slotCapacity; slot += 1) {
      const offset = slot * 4;
      this.stateData[offset] = 255;
      this.stateData[offset + 1] = 255;
      this.stateData[offset + 2] = 255;
      this.stateData[offset + 3] = 255;
    }
    // Row 1 默认无高亮 (0, 0, 0, 0)
  }
}
