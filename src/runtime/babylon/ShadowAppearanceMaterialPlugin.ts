import { MaterialDefines } from '@babylonjs/core/Materials/materialDefines.js';
import { MaterialPluginBase } from '@babylonjs/core/Materials/materialPluginBase.js';
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { Color3 } from '@babylonjs/core/Maths/math.color.js';
import type { AbstractEngine, Material, SubMesh, UniformBuffer } from '@babylonjs/core';

export type ShadowAppearanceUniformState = {
  enabled: boolean;
  strength: number;
  colorSrgb: Color3;
  colorLinear: Color3;
};

const pluginsByMaterial = new WeakMap<Material, ShadowAppearanceMaterialPlugin>();

/**
 * 基于 Babylon 原生 ShadowGenerator / CascadedShadowGenerator 计算出的逐灯 shadow 因子，
 * 在原生阴影区域内按需压暗环境光/补光/反射并叠入可配置阴影色，不增加额外阴影贴图或采样器。
 */
export class ShadowAppearanceMaterialPlugin extends MaterialPluginBase {
  private readonly state: ShadowAppearanceUniformState;
  private readonly isPbr: boolean;
  private active = true;

  constructor(material: PBRMaterial | StandardMaterial, state: ShadowAppearanceUniformState) {
    super(material, 'ShadowAppearance', 210, { SHADOW_APPEARANCE: false }, true, false);
    this.state = state;
    this.isPbr = material instanceof PBRMaterial;
    pluginsByMaterial.set(material, this);
    this.registerForExtraEvents = true;
    this.doNotSerialize = true;
    this._enable(true);
  }

  override getClassName(): string {
    return 'ShadowAppearanceMaterialPlugin';
  }

  setActive(active: boolean): boolean {
    if (this.active === active) return false;
    this.active = active;
    if (active) this._enable(true);
    this.markAllDefinesAsDirty();
    return true;
  }

  isActive(): boolean {
    return this.active;
  }

  override prepareDefines(defines: MaterialDefines): void {
    defines.SHADOW_APPEARANCE = this.active;
  }

  override getUniforms() {
    return { externalUniforms: ['zendingShadowStrength', 'zendingShadowTint'] };
  }

  override hardBindForSubMesh(
    _buffer: UniformBuffer,
    _scene: unknown,
    _engine: AbstractEngine,
    subMesh: SubMesh,
  ): void {
    const effect = subMesh.effect;
    if (!effect) return;
    const strength = this.active && this.state.enabled ? this.state.strength : 0;
    const tint = this.isPbr ? this.state.colorLinear : this.state.colorSrgb;
    effect.setFloat('zendingShadowStrength', strength);
    effect.setFloat3('zendingShadowTint', tint.r, tint.g, tint.b);
  }

  override getCustomCode(shaderType: string): Record<string, string> | null {
    if (shaderType !== 'fragment') return null;
    const definitions = `
uniform float zendingShadowStrength;
uniform vec3 zendingShadowTint;
`;
    // Babylon MaterialPluginManager 对每次正则命中都使用 string.replace(match[0], newCode)，
    // 若 newCode 仍包含原精确子串，后续灯位会重复命中 0 号灯。这里改写空格分隔确保逐灯全部注入。
    const trackNativeShadow = {
      CUSTOM_FRAGMENT_DEFINITIONS: definitions,
      CUSTOM_FRAGMENT_MAIN_BEGIN: 'float zendingShadowMin = 1.0;',
      '!aggShadow\\+=shadow;numLights\\+=1\\.0;':
        'aggShadow += shadow; numLights += 1.0;\nzendingShadowMin = min(zendingShadowMin, shadow);',
    };
    if (this._material instanceof PBRMaterial) {
      return {
        ...trackNativeShadow,
        CUSTOM_FRAGMENT_BEFORE_FINALCOLORCOMPOSITION: `
#ifndef UNLIT
#ifdef SHADOW_APPEARANCE
if (zendingShadowStrength > 0.001 && zendingShadowMin < 0.97) {
  float zendingShadowMask = clamp((0.97 - zendingShadowMin) / 0.97, 0.0, 1.0) * zendingShadowStrength;
  vec3 zendingShadowFactor = mix(vec3(1.0), zendingShadowTint, zendingShadowMask);
#ifdef REFLECTION
  finalIrradiance *= zendingShadowFactor;
  finalRadianceScaled *= zendingShadowFactor;
#endif
  finalDiffuse *= zendingShadowFactor;
  finalAmbient *= zendingShadowFactor;
}
#endif
#endif`,
      };
    }
    return {
      ...trackNativeShadow,
      CUSTOM_FRAGMENT_BEFORE_FOG: `
#ifdef SHADOW_APPEARANCE
if (zendingShadowStrength > 0.001 && zendingShadowMin < 0.97) {
  float zendingShadowMask = clamp((0.97 - zendingShadowMin) / 0.97, 0.0, 1.0) * zendingShadowStrength;
  vec3 zendingShadowFactor = mix(vec3(1.0), zendingShadowTint, zendingShadowMask);
  vec3 zendingEmissive = emissiveColor;
  color.rgb = max(color.rgb - zendingEmissive, 0.0) * zendingShadowFactor + zendingEmissive;
}
#endif`,
    };
  }
}

function mutateFrozenMaterial(material: Material, mutate: () => boolean): boolean {
  const wasFrozen = material.isFrozen;
  if (wasFrozen) material.unfreeze();
  const changed = mutate();
  if (wasFrozen) {
    material.freeze();
    if (changed) material.markDirty(true);
  }
  return changed;
}

/** 为接收阴影的材质挂载或激活阴影外观插件；返回本次是否触发了挂载/状态切换。 */
export function ensureShadowAppearanceMaterialPlugin(
  material: Material,
  state: ShadowAppearanceUniformState,
): boolean {
  if (!(material instanceof PBRMaterial || material instanceof StandardMaterial)) return false;
  const existing = pluginsByMaterial.get(material);
  if (existing) {
    if (existing.isActive()) return false;
    return mutateFrozenMaterial(material, () => existing.setActive(true));
  }
  return mutateFrozenMaterial(material, () => {
    new ShadowAppearanceMaterialPlugin(material, state);
    return true;
  });
}

/** 停用指定材质上的阴影外观插件，保留材质其余状态与冻结属性。 */
export function setShadowAppearanceMaterialPluginEnabled(
  material: Material,
  enabled: boolean,
): boolean {
  const existing = pluginsByMaterial.get(material);
  if (!existing || existing.isActive() === enabled) return false;
  return mutateFrozenMaterial(material, () => existing.setActive(enabled));
}

export function getShadowAppearanceMaterialPlugin(material: Material | null | undefined): ShadowAppearanceMaterialPlugin | null {
  return material ? pluginsByMaterial.get(material) ?? null : null;
}
