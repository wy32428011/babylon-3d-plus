import { Material } from '@babylonjs/core/Materials/material.js';
import { MultiMaterial } from '@babylonjs/core/Materials/multiMaterial.js';
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial.js';
import { Texture } from '@babylonjs/core/Materials/Textures/texture.js';
import type { BaseTexture, Scene } from '@babylonjs/core';
import { withNewMaterialDirtyGuard } from './withNewMaterialDirtyGuard.ts';

export const DEFAULT_REALISM_ANISOTROPIC_FILTERING_LEVEL = 16;

const ANISOTROPIC_ELIGIBLE_SAMPLING_MODES = new Set<number>([
  Texture.BILINEAR_SAMPLINGMODE,
  Texture.TRILINEAR_SAMPLINGMODE,
  Texture.LINEAR_LINEAR_MIPNEAREST,
]);

/** 按硬件 maxAnisotropy 与目标档位计算常规 2D 贴图的目标各向异性等级；不支持扩展时返回 null。 */
export function resolveMaterialAnisotropicFilteringLevel(
  maxAnisotropy: number,
  desired = DEFAULT_REALISM_ANISOTROPIC_FILTERING_LEVEL,
): number | null {
  if (!Number.isFinite(maxAnisotropy) || maxAnisotropy < 1) return null;
  if (!Number.isFinite(desired) || desired < 1) return 1;
  return Math.max(1, Math.min(Math.floor(desired), Math.floor(maxAnisotropy)));
}

/** 仅允许常规 2D 且采用双线性/三线性过滤的贴图调整各向异性，排除立方体、3D、RTT 与 NEAREST 采样。 */
export function isMaterialAnisotropicTextureEligible(texture: BaseTexture): boolean {
  if (texture.isCube || texture.is3D || texture.isRenderTarget) return false;
  const samplingMode = (texture as BaseTexture & { samplingMode?: unknown }).samplingMode;
  if (typeof samplingMode === 'number' && !ANISOTROPIC_ELIGIBLE_SAMPLING_MODES.has(samplingMode)) {
    return false;
  }
  return true;
}

function collectExpandedMaterials(
  materials: readonly Material[],
  excludeMaterials?: ReadonlySet<Material>,
): Material[] {
  const collected = new Set<Material>();
  for (const material of materials) {
    if (!material || excludeMaterials?.has(material)) continue;
    collected.add(material);
    if (material instanceof MultiMaterial) {
      for (const subMaterial of material.subMaterials) {
        if (subMaterial && !excludeMaterials?.has(subMaterial)) {
          collected.add(subMaterial);
        }
      }
    }
  }
  return [...collected];
}

/** 收集材质自身非表面/全局共享的特殊纹理引用，避免误改 lightmap、IBL 反射或默认 BRDF LUT。 */
function collectExcludedAnisotropicTextures(material: Material): Set<BaseTexture> {
  const excluded = new Set<BaseTexture>();
  const record = material as unknown as Record<string, unknown>;
  for (const key of ['lightmapTexture', 'reflectionTexture', 'refractionTexture', 'environmentBRDFTexture']) {
    const candidate = record[key];
    if (candidate && typeof candidate === 'object') excluded.add(candidate as BaseTexture);
  }
  return excluded;
}

export type MaterialRealismEnhancementOptions = {
  /** 目标各向异性等级上限（默认 16；平衡档可设为 8，流畅档可设为 4）。 */
  desiredAnisotropy?: number;
  /** 是否允许调低已超出目标档位的常规贴图各向异性（仅在切换性能档位时传 true）。 */
  allowDowngradeAnisotropy?: boolean;
  /** 需要严格跳过的只读/共享源材质集合，防止污染缓存模板。 */
  excludeMaterials?: ReadonlySet<Material>;
  /** 需要严格跳过的只读/共享源纹理集合，防止污染缓存模板。 */
  excludeTextures?: ReadonlySet<BaseTexture>;
};

export type MaterialRealismEnhancementResult = {
  processedMaterials: number;
  specularAaEnabledCount: number;
  updatedTexturesCount: number;
  effectiveAnisotropy: number | null;
};

/**
 * 为环境或业务模型的工作副本材质无损启用 PBR 镜面高光抗锯齿（Specular AA）并配置常规贴图各向异性过滤：
 * - 不修改漫反射底色、金属度、粗糙度、透明裁剪或深度写入等物理材质语义；
 * - 正确处理已冻结材质（先解冻再重冻，并在退出 dirty guard 后刷新）；
 * - 通过 excludeMaterials / excludeTextures 严格隔离共享只读源缓存。
 */
export function applyMaterialRealismEnhancements(
  materials: readonly Material[],
  maxAnisotropy: number,
  options: MaterialRealismEnhancementOptions = {},
): MaterialRealismEnhancementResult {
  const targetAnisotropy = resolveMaterialAnisotropicFilteringLevel(
    maxAnisotropy,
    options.desiredAnisotropy ?? DEFAULT_REALISM_ANISOTROPIC_FILTERING_LEVEL,
  );
  const allowDowngrade = options.allowDowngradeAnisotropy === true;
  const visitedTextures = new Set<BaseTexture>();
  const collected = collectExpandedMaterials(materials, options.excludeMaterials);
  const scene = collected[0]?.getScene?.() ?? null;
  const dirtyFrozenMaterials: Material[] = [];
  let specularAaEnabledCount = 0;
  let updatedTexturesCount = 0;

  const applyAll = (): void => {
    for (const material of collected) {
      const wasFrozen = material.isFrozen;
      let shaderDefinesChanged = false;

      if (material instanceof PBRMaterial && material.enableSpecularAntiAliasing !== true) {
        if (wasFrozen) material.unfreeze();
        // Babylon SPECULARAA 仅在片元阶段按几何法线导数抑制远距/斜视角高光闪烁，不改变物理材质语义。
        material.enableSpecularAntiAliasing = true;
        shaderDefinesChanged = true;
        specularAaEnabledCount += 1;
      }

      if (targetAnisotropy !== null) {
        const excluded = collectExcludedAnisotropicTextures(material);
        for (const texture of material.getActiveTextures()) {
          if (
            visitedTextures.has(texture)
            || excluded.has(texture)
            || options.excludeTextures?.has(texture)
          ) {
            continue;
          }
          visitedTextures.add(texture);
          if (!isMaterialAnisotropicTextureEligible(texture)) continue;
          const current = texture.anisotropicFilteringLevel;
          if (allowDowngrade ? current !== targetAnisotropy : current < targetAnisotropy) {
            texture.anisotropicFilteringLevel = targetAnisotropy;
            updatedTexturesCount += 1;
          }
        }
      }

      if (shaderDefinesChanged && wasFrozen) {
        material.freeze();
        dirtyFrozenMaterials.push(material);
      }
    }
  };

  if (scene && typeof scene._forceBlockMaterialDirtyMechanism === 'function') {
    withNewMaterialDirtyGuard(scene, applyAll);
  } else {
    applyAll();
  }
  for (const material of dirtyFrozenMaterials) {
    material.markDirty(true);
  }

  return {
    processedMaterials: collected.length,
    specularAaEnabledCount,
    updatedTexturesCount,
    effectiveAnisotropy: targetAnisotropy,
  };
}

/** 按当前性能档位批量调节场景内常规 2D 表面贴图的各向异性上限（不污染受保护只读纹理）。 */
export function applySceneAnisotropyBudget(
  scene: Scene,
  desiredAnisotropy: number,
  excludeMaterials?: ReadonlySet<Material>,
  excludeTextures?: ReadonlySet<BaseTexture>,
): MaterialRealismEnhancementResult {
  const maxAnisotropy = scene.getEngine?.()?.getCaps?.()?.maxAnisotropy ?? 1;
  return applyMaterialRealismEnhancements(scene.materials, maxAnisotropy, {
    desiredAnisotropy,
    allowDowngradeAnisotropy: true,
    excludeMaterials,
    excludeTextures,
  });
}
