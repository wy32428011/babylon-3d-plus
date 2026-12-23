import { LoadAssetContainerAsync } from '@babylonjs/core/Loading/sceneLoader.js';
import type { AssetContainer } from '@babylonjs/core/assetContainer.js';
import type { Scene } from '@babylonjs/core/scene.js';
import type { ISceneLoaderProgressEvent } from '@babylonjs/core/Loading/sceneLoader.js';
import type { ModelAssetComponent } from '../../editor/model/components';
import {
  hashModelRuntimeConfiguration,
  normalizeModelRuntimeCapabilities,
  type ModelRuntimeCapabilities,
} from '../../../electron/shared/modelRuntimeCapabilities.ts';
import type { IGLTFLoaderData } from '@babylonjs/loaders/glTF/glTFFileLoader.js';
import type { Material } from '@babylonjs/core/Materials/material.js';
import { MultiMaterial } from '@babylonjs/core/Materials/multiMaterial.js';
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';

const declarations = new WeakMap<AssetContainer, ModelRuntimeCapabilities>();
const MATERIAL_WRITE_PROPERTIES = new Set(['baseColor', 'emissiveColor', 'alpha', 'baseTexture']);

export type CapabilityVerificationFallbackReason =
  | 'missing-asset-declaration'
  | 'missing-gltf-declaration'
  | 'missing-revision'
  | 'declaration-mismatch'
  | 'script-set-mismatch'
  | 'configuration-hash-mismatch'
  | 'unsupported-source-features';

export type CapabilityVerificationResult = {
  capability?: ModelRuntimeCapabilities;
  fallbackReason?: CapabilityVerificationFallbackReason;
};

export type ReadonlyMaterialEligibilityReason =
  | 'eligible'
  | 'capability-not-declared'
  | 'has-scripts'
  | 'has-animations'
  | 'no-referenced-materials'
  | 'all-materials-writable-or-unsupported';

export type ReadonlyMaterialCollectionResult = {
  readonlyMaterials: ReadonlySet<Material>;
  reason: ReadonlyMaterialEligibilityReason;
  referencedMaterialCount: number;
  writableMaterialCount: number;
  unsupportedMaterialCount: number;
  sharedMaterialCount: number;
};

/** 声明必须来自实际加载的 glTF，而非仅来自可编辑的场景快照；不增加一次 GLB 下载或解析。 */
export async function loadCapabilityModelTemplate(
  rootUrl: string,
  fileName: string,
  scene: Scene,
  onProgress?: (event: ISceneLoaderProgressEvent) => void,
): Promise<AssetContainer> {
  let declaration: ModelRuntimeCapabilities | undefined;
  const container = await LoadAssetContainerAsync(fileName, scene, {
    rootUrl,
    onProgress,
    pluginOptions: {
      gltf: {
        onParsed: (data: IGLTFLoaderData) => {
          const json = data.json as { asset?: { extras?: { runtimeCapabilities?: unknown } } };
          declaration = normalizeModelRuntimeCapabilities(json.asset?.extras?.runtimeCapabilities);
        },
      },
    },
  });
  if (declaration) declarations.set(container, declaration);
  return container;
}

/** 只读共享校验并返回细分回退原因；脚本内容仍在执行 factory 之前再次核摘要。 */
export async function verifyModelTemplateCapabilitiesWithReason(
  source: AssetContainer,
  asset: ModelAssetComponent,
): Promise<CapabilityVerificationResult> {
  const requested = normalizeModelRuntimeCapabilities(asset.runtimeCapabilities);
  if (!requested) return { fallbackReason: 'missing-asset-declaration' };
  const actual = declarations.get(source);
  if (!actual) return { fallbackReason: 'missing-gltf-declaration' };
  if (!(asset.sourceSnapshot?.contentSha256 || asset.assetRevision)) {
    return { fallbackReason: 'missing-revision' };
  }
  if (JSON.stringify(requested) !== JSON.stringify(actual)) {
    return { fallbackReason: 'declaration-mismatch' };
  }
  const scripts = asset.scriptAssets ?? [];
  const names = scripts.map((script) => script.name);
  if (
    new Set(names).size !== names.length
    || names.length !== Object.keys(actual.scripts).length
    || names.some((name) => !Object.hasOwn(actual.scripts, name))
  ) {
    return { fallbackReason: 'script-set-mismatch' };
  }
  if ((await hashModelRuntimeConfiguration(asset)) !== actual.configurationSha256) {
    return { fallbackReason: 'configuration-hash-mismatch' };
  }
  // 原生实例、骨骼、Morph 与内嵌 thinInstance 可在复制时引入新的可变数据，首版保持独占。
  if (
    source.skeletons.length
    || source.morphTargetManagers.length
    || source.meshes.some(
      (mesh) => mesh.isAnInstance || mesh.skeleton || mesh.morphTargetManager || mesh.hasThinInstances,
    )
  ) {
    return { fallbackReason: 'unsupported-source-features' };
  }
  return { capability: actual };
}

/** 只读共享先确认实际源、配置和完整脚本集合；脚本内容在执行 factory 之前再次核摘要。 */
export async function verifyModelTemplateCapabilities(
  source: AssetContainer,
  asset: ModelAssetComponent,
): Promise<ModelRuntimeCapabilities | undefined> {
  return (await verifyModelTemplateCapabilitiesWithReason(source, asset)).capability;
}

/**
 * 收集可共享的只读材质并返回精确细分诊断（引用数、声明式写入排除数、不支持数及回退原因）。
 * 首版不接纳脚本或动画，避免无法追踪的公开属性写入；声明式 bindings 与全部 rules.set
 * 中的材质写入目标从一开始保持独占，不能等 GI/入场保存恢复引用后再拆分。
 */
export function collectReadonlyModelMaterialsWithDiagnostics(
  source: AssetContainer,
  asset: ModelAssetComponent,
  capability: ModelRuntimeCapabilities | undefined,
): ReadonlyMaterialCollectionResult {
  const shared = new Set<Material>();
  const empty = (
    reason: ReadonlyMaterialEligibilityReason,
    referencedMaterialCount = 0,
    writableMaterialCount = 0,
    unsupportedMaterialCount = 0,
  ): ReadonlyMaterialCollectionResult => ({
    readonlyMaterials: shared,
    reason,
    referencedMaterialCount,
    writableMaterialCount,
    unsupportedMaterialCount,
    sharedMaterialCount: shared.size,
  });

  if (capability?.materials !== 'shared-readonly') {
    return empty('capability-not-declared');
  }
  if (
    Object.keys(capability.scripts).length
    || asset.scriptAssets?.length
    || asset.parameterScriptMetadata?.length
    || asset.animationScriptMetadata?.length
  ) {
    return empty('has-scripts');
  }
  if (source.animationGroups.length) {
    return empty('has-animations');
  }
  const hasAnimations = (target: unknown): boolean =>
    Boolean((target as { animations?: { length?: number } }).animations?.length);
  // 连节点动画也保守回退：公开动画属性路径可指向 material/texture 的嵌套字段。
  if (
    [...source.meshes, ...source.transformNodes, ...source.cameras, ...source.lights, ...source.textures].some(
      hasAnimations,
    )
  ) {
    return empty('has-animations');
  }

  const materials = new Set<Material>();
  const collect = (material: Material | null): void => {
    if (!material || materials.has(material)) return;
    materials.add(material);
    if (material instanceof MultiMaterial) {
      for (const child of material.subMaterials) collect(child);
    }
  };
  // 只纳入工作模型实际引用的材质；模板内未使用的材质不能制造“已共享”的空覆盖。
  for (const mesh of source.meshes) collect(mesh.material);
  if (materials.size === 0) {
    return empty('no-referenced-materials');
  }
  for (const material of materials) {
    if (
      hasAnimations(material)
      || material.getActiveTextures().some((texture) => hasAnimations(texture) || texture.isRenderTarget)
    ) {
      return empty('has-animations', materials.size);
    }
  }

  const writableMaterialNames = new Set<string>();
  const writableMeshNames = new Set<string>();
  const config = asset.parameterConfig;
  const collectBindingTargets = (bindings: readonly { target: { kind: string; name: string }; property: string }[]) => {
    for (const binding of bindings) {
      if (binding.target.kind === 'material') {
        writableMaterialNames.add(binding.target.name);
      } else if (binding.target.kind === 'mesh' && MATERIAL_WRITE_PROPERTIES.has(binding.property)) {
        writableMeshNames.add(binding.target.name);
      }
    }
  };
  collectBindingTargets(config?.bindings ?? []);
  for (const rule of config?.rules ?? []) {
    collectBindingTargets(rule.set);
  }

  const writableOwned = new Set<Material>();
  const unsupportedOwned = new Set<Material>();
  const owned = new Set<Material>();
  const markOwned = (material: Material, bucket: Set<Material>): void => {
    bucket.add(material);
    if (owned.has(material)) return;
    owned.add(material);
    if (material instanceof MultiMaterial) {
      for (const child of material.subMaterials) {
        if (child) markOwned(child, bucket);
      }
    }
  };
  if (writableMeshNames.size > 0) {
    for (const mesh of source.meshes) {
      if (mesh.material && writableMeshNames.has(mesh.name)) {
        markOwned(mesh.material, writableOwned);
      }
    }
  }
  const sourceOwnedMaterials = new Set<Material>([...source.materials, ...source.multiMaterials]);
  for (const material of materials) {
    if (writableMaterialNames.has(material.name)) {
      markOwned(material, writableOwned);
    }
    // 借用的每一层必须确由模板持有；未登记的子材质不能靠工作容器释放兜底。
    if (
      material.getScene() !== source.scene
      || !sourceOwnedMaterials.has(material)
      || !(
        material instanceof MultiMaterial
        || material instanceof PBRMaterial
        || material instanceof StandardMaterial
      )
    ) {
      markOwned(material, unsupportedOwned);
    }
  }

  const visited = new Map<Material, boolean>();
  const canShare = (material: Material): boolean => {
    const cached = visited.get(material);
    if (cached !== undefined) return cached;
    // 先登记 false，循环 MultiMaterial 保守独占；父容器引用可写子材质时也必须独占。
    visited.set(material, false);
    if (owned.has(material)) return false;
    const eligible =
      !(material instanceof MultiMaterial)
      || material.subMaterials.every((child) => !child || canShare(child));
    if (eligible) {
      visited.set(material, true);
      shared.add(material);
    }
    return eligible;
  };
  for (const material of materials) canShare(material);

  return {
    readonlyMaterials: shared,
    reason: shared.size > 0 ? 'eligible' : 'all-materials-writable-or-unsupported',
    referencedMaterialCount: materials.size,
    writableMaterialCount: writableOwned.size,
    unsupportedMaterialCount: unsupportedOwned.size,
    sharedMaterialCount: shared.size,
  };
}

/**
 * 只在源声明与配置验证后收集可共享材质。首版不接纳脚本或动画，避免无法追踪的公开属性写入。
 * 声明式材质目标（含尚未命中的条件规则）从一开始独占，不能等 GI/入场保存恢复引用后再拆分。
 */
export function collectReadonlyModelMaterials(
  source: AssetContainer,
  asset: ModelAssetComponent,
  capability: ModelRuntimeCapabilities | undefined,
): ReadonlySet<Material> {
  return collectReadonlyModelMaterialsWithDiagnostics(source, asset, capability).readonlyMaterials;
}
