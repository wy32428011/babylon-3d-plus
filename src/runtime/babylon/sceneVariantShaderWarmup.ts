import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { InstancedMesh } from '@babylonjs/core/Meshes/instancedMesh.js';
import type { SubMesh } from '@babylonjs/core/Meshes/subMesh.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial.js';
import { MultiMaterial } from '@babylonjs/core/Materials/multiMaterial.js';
import { ShadowGenerator } from '@babylonjs/core/Lights/Shadows/shadowGenerator.js';
import { CascadedShadowGenerator } from '@babylonjs/core/Lights/Shadows/cascadedShadowGenerator.js';
import type { Camera } from '@babylonjs/core/Cameras/camera.js';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh.js';
import type { Material } from '@babylonjs/core/Materials/material.js';
import { Scene } from '@babylonjs/core/scene.js';

export type ParallelShaderCompileCapability = {
  readonly supported: boolean;
  readonly recommendedConcurrency: number;
};

export type SceneWarmupCandidate = {
  readonly fingerprint: string;
  readonly mesh: Mesh;
  readonly subMesh: SubMesh;
  readonly material: Material;
  readonly useInstances: boolean;
  readonly visible: boolean;
  readonly frequency: number;
  readonly priority: number;
  readonly pluginNames: readonly string[];
  readonly hasClipPlane: boolean;
  readonly receiveShadows: boolean;
  readonly hasBakedGi: boolean;
  readonly shadowGenerators: readonly ShadowGenerator[];
};

export type CollectSceneWarmupOptions = {
  maxCandidates?: number;
  includeHidden?: boolean;
  includeShadowVariants?: boolean;
  prioritizeVisible?: boolean;
  camera?: Camera | null;
};

export type SceneMaterialsWarmupOptions = CollectSceneWarmupOptions & {
  /** 并发编译上限；未指定时在支持 KHR_parallel_shader_compile 时默认 5，否则保守 2。 */
  maxConcurrent?: number;
  /** 单帧主线程时间片上限（毫秒），超限自动让出下一帧避免阻塞交互，默认 6ms。 */
  frameBudgetMs?: number;
  /** 总预热预算时间（毫秒），默认 4000ms。 */
  maxWarmupMs?: number;
  /** 可选取消信号。 */
  signal?: AbortSignal;
};

export type SceneMaterialsWarmupResult = {
  readonly parallelShaderCompileSupported: boolean;
  readonly concurrency: number;
  readonly totalCollected: number;
  readonly deduplicatedCandidates: number;
  readonly compiled: number;
  readonly cacheHit: number;
  readonly skipped: number;
  readonly timedOut: number;
  readonly failed: number;
  readonly cancelled: boolean;
  readonly elapsedMs: number;
};

const PARALLEL_WARMUP_DEFAULT_CONCURRENCY = 5;
const SEQUENTIAL_WARMUP_DEFAULT_CONCURRENCY = 2;
const MAX_WARMUP_CONCURRENCY = 8;
const BAKED_LIGHTING_UV_ATTR = 'uvBakedLight';
const SUPPORTED_SCENE_WARMUP_MATERIAL_CLASSES = new Set([
  'PBRMaterial',
  'StandardMaterial',
  'PBRMetallicRoughnessMaterial',
  'PBRSpecularGlossinessMaterial',
]);

const nativeGetEngine = Scene.prototype.getEngine;

function isNativeSceneApi(scene: Scene): boolean {
  return (
    Object.getPrototypeOf(scene) === Scene.prototype &&
    !Object.hasOwn(scene, 'getEngine') &&
    Object.getOwnPropertyDescriptor(Scene.prototype, 'getEngine')?.value === nativeGetEngine
  );
}

const abortReason = (signal: AbortSignal) =>
  signal.reason ?? new DOMException('着色器准备已取消。', 'AbortError');

/** 探测当前引擎是否具备 WebGL KHR_parallel_shader_compile 后台并行编译扩展。 */
export function detectParallelShaderCompileCapability(scene: Scene): ParallelShaderCompileCapability {
  try {
    if (!isNativeSceneApi(scene)) {
      return { supported: false, recommendedConcurrency: SEQUENTIAL_WARMUP_DEFAULT_CONCURRENCY };
    }
    const engine = scene.getEngine?.();
    const caps = engine?.getCaps?.();
    const supported = Boolean(caps && caps.parallelShaderCompile);
    return {
      supported,
      recommendedConcurrency: supported
        ? PARALLEL_WARMUP_DEFAULT_CONCURRENCY
        : SEQUENTIAL_WARMUP_DEFAULT_CONCURRENCY,
    };
  } catch {
    return { supported: false, recommendedConcurrency: SEQUENTIAL_WARMUP_DEFAULT_CONCURRENCY };
  }
}

function readActiveMaterialPluginNames(material: Material): string[] {
  const manager = material.pluginManager as
    | {
        _activePlugins?: ReadonlyArray<{ name?: unknown; isEnabled?: unknown }>;
        _plugins?: ReadonlyArray<{ name?: unknown; isEnabled?: unknown }>;
      }
    | null
    | undefined;
  if (!manager || typeof manager !== 'object') return [];
  const source = Array.isArray(manager._activePlugins) && manager._activePlugins.length > 0
    ? manager._activePlugins
    : Array.isArray(manager._plugins)
      ? manager._plugins
      : [];
  const names = new Set<string>();
  for (let index = 0; index < source.length; index += 1) {
    const plugin = source[index];
    if (!plugin || typeof plugin !== 'object') continue;
    if (plugin.isEnabled === false) continue;
    if (typeof plugin.name === 'string' && plugin.name.length > 0) {
      names.add(plugin.name);
    }
  }
  return [...names].sort();
}

function readClipPlaneMask(holder: {
  clipPlane?: unknown;
  clipPlane2?: unknown;
  clipPlane3?: unknown;
  clipPlane4?: unknown;
  clipPlane5?: unknown;
  clipPlane6?: unknown;
}): number {
  let mask = 0;
  if (holder.clipPlane) mask |= 1;
  if (holder.clipPlane2) mask |= 2;
  if (holder.clipPlane3) mask |= 4;
  if (holder.clipPlane4) mask |= 8;
  if (holder.clipPlane5) mask |= 16;
  if (holder.clipPlane6) mask |= 32;
  return mask;
}

function readMaterialTextureSlotMask(material: Material): number {
  let mask = 0;
  if (material instanceof PBRMaterial) {
    if (material.albedoTexture) mask |= 1;
    if (material.bumpTexture) mask |= 2;
    if (material.metallicTexture) mask |= 4;
    if (material.emissiveTexture) mask |= 8;
    if (material.opacityTexture) mask |= 16;
    if (material.ambientTexture) mask |= 32;
    if (material.lightmapTexture) mask |= 64;
    if (material.reflectionTexture) mask |= 128;
    if (material.clearCoat.isEnabled) mask |= 256;
    if (material.sheen.isEnabled) mask |= 512;
    if (material.subSurface.isRefractionEnabled || material.subSurface.isTranslucencyEnabled) mask |= 1024;
    if (material.iridescence.isEnabled) mask |= 2048;
    if (material.anisotropy.isEnabled) mask |= 4096;
    if (material.detailMap.isEnabled) mask |= 8192;
  } else if (material instanceof StandardMaterial) {
    if (material.diffuseTexture) mask |= 1;
    if (material.bumpTexture) mask |= 2;
    if (material.specularTexture) mask |= 4;
    if (material.emissiveTexture) mask |= 8;
    if (material.opacityTexture) mask |= 16;
    if (material.ambientTexture) mask |= 32;
    if (material.lightmapTexture) mask |= 64;
    if (material.reflectionTexture) mask |= 128;
    if (material.detailMap.isEnabled) mask |= 8192;
  }
  return mask;
}

function readGeometryAttributeMask(mesh: Mesh): number {
  let mask = 0;
  if (mesh.isVerticesDataPresent('normal')) mask |= 1;
  if (mesh.isVerticesDataPresent('tangent')) mask |= 2;
  if (mesh.isVerticesDataPresent('uv')) mask |= 4;
  if (mesh.isVerticesDataPresent('uv2')) mask |= 8;
  if (mesh.isVerticesDataPresent('color') && mesh.useVertexColors) mask |= 16;
  if (mesh.isVerticesDataPresent(BAKED_LIGHTING_UV_ATTR)) mask |= 32;
  if (mesh.skeleton) mask |= 64;
  if (mesh.morphTargetManager && mesh.morphTargetManager.numTargets > 0) mask |= 128;
  return mask;
}

function readShadowGeneratorsForMesh(scene: Scene, mesh: Mesh): ShadowGenerator[] {
  const result: ShadowGenerator[] = [];
  for (let index = 0; index < scene.lights.length; index += 1) {
    const light = scene.lights[index];
    if (!light.isEnabled() || !light.shadowEnabled) continue;
    const generator = light.getShadowGenerator?.();
    if (!(generator instanceof ShadowGenerator)) continue;
    const renderList = generator.getShadowMap()?.renderList;
    if (renderList && renderList.includes(mesh)) {
      result.push(generator);
    }
  }
  return result;
}

/**
 * 为网格 + 子网格 + 材质组合计算全变体着色器指纹。
 * 覆盖材质类型、插件（GI/阴影外观/报警/溶解/LED/DTX）、阴影、实例、CLIPPLANE 与顶点属性。
 */
export function computeMaterialVariantFingerprint(
  scene: Scene,
  mesh: Mesh,
  _subMesh: SubMesh,
  material: Material,
  useInstances: boolean,
): {
  fingerprint: string;
  pluginNames: string[];
  hasClipPlane: boolean;
  hasBakedGi: boolean;
} {
  const pluginNames = readActiveMaterialPluginNames(material);
  const sceneClipMask = readClipPlaneMask(scene);
  const materialClipMask = readClipPlaneMask(material);
  const hasClipPlane = (sceneClipMask | materialClipMask) !== 0;
  const hasBakedGi =
    pluginNames.includes('BakedIndirectLighting') && mesh.isVerticesDataPresent(BAKED_LIGHTING_UV_ATTR);
  const alphaTest = material.needAlphaTestingForMesh(mesh) ? 1 : 0;
  const alphaBlend = material.needAlphaBlendingForMesh(mesh) ? 1 : 0;
  const textureMask = readMaterialTextureSlotMask(material);
  const attrMask = readGeometryAttributeMask(mesh);
  let activeShadowLightSummary = 0;
  if (mesh.receiveShadows) {
    for (let index = 0; index < mesh.lightSources.length; index += 1) {
      const light = mesh.lightSources[index];
      if (!light.isEnabled()) continue;
      const gen = light.getShadowGenerator?.();
      if (gen instanceof CascadedShadowGenerator) activeShadowLightSummary += 100;
      else if (gen instanceof ShadowGenerator) activeShadowLightSummary += 1;
    }
  }
  const fingerprint = [
    material.getClassName(),
    material.transparencyMode ?? -1,
    alphaTest,
    alphaBlend,
    material.backFaceCulling ? 1 : 0,
    material.useLogarithmicDepth ? 1 : 0,
    material.fogEnabled && scene.fogMode !== 0 ? 1 : 0,
    textureMask,
    attrMask,
    useInstances ? 1 : 0,
    mesh.receiveShadows ? 1 : 0,
    activeShadowLightSummary,
    sceneClipMask,
    materialClipMask,
    scene.environmentTexture ? 1 : 0,
    scene.imageProcessingConfiguration?.toneMappingEnabled ? 1 : 0,
    pluginNames.join('+'),
  ].join('|');
  return { fingerprint, pluginNames, hasClipPlane, hasBakedGi };
}

function isMeshVisibleForWarmup(mesh: AbstractMesh): boolean {
  return !mesh.isDisposed() && mesh.isEnabled() && mesh.isVisible && mesh.visibility > 0;
}

function isAuxiliaryEditorMesh(mesh: AbstractMesh): boolean {
  const metadata = mesh.metadata as Record<string, unknown> | null | undefined;
  return Boolean(
    metadata?.editorOverlay === true
      || metadata?.editorLightMarker === true
      || metadata?.editorAutoPatrolMarker === true
      || metadata?.manualRoamCollider === true
      || metadata?.manualRoamCollisionProxy === true
      || metadata?.manualRoamLocalTriangleCollider === true,
  );
}

/**
 * 从当前主场景收集并按着色器变体指纹去重后的预热候选列表。
 * 优先覆盖当前可见、高频复用及近相机的主场景材质变体（含 GI、阴影、报警、溶解、CLIPPLANE、LED）。
 */
export function collectWarmupCandidatesFromScene(
  scene: Scene,
  options: CollectSceneWarmupOptions = {},
): SceneWarmupCandidate[] {
  const maxCandidates = Math.max(1, Math.min(512, Math.floor(options.maxCandidates ?? 128)));
  const includeHidden = options.includeHidden ?? true;
  const includeShadowVariants = options.includeShadowVariants ?? true;
  const prioritizeVisible = options.prioritizeVisible ?? true;
  const camera = options.camera ?? scene.activeCamera ?? null;
  const cameraPos = camera ? (camera.globalPosition ?? camera.position) : null;

  type MutableCandidate = {
    fingerprint: string;
    mesh: Mesh;
    subMesh: SubMesh;
    material: Material;
    useInstances: boolean;
    visible: boolean;
    frequency: number;
    distanceSq: number;
    pluginNames: string[];
    hasClipPlane: boolean;
    receiveShadows: boolean;
    hasBakedGi: boolean;
    shadowGenerators: ShadowGenerator[];
  };

  const byFingerprint = new Map<string, MutableCandidate>();
  const renderPassId = scene.getEngine().currentRenderPassId;

  for (let index = 0; index < scene.meshes.length; index += 1) {
    const rawMesh = scene.meshes[index];
    if (rawMesh.isDisposed() || isAuxiliaryEditorMesh(rawMesh)) continue;
    const isInstance = rawMesh instanceof InstancedMesh;
    const mesh = isInstance ? rawMesh.sourceMesh : rawMesh instanceof Mesh ? rawMesh : null;
    if (!mesh || mesh.isDisposed() || !mesh.geometry || mesh.getTotalVertices() <= 0) continue;

    const visible = isMeshVisibleForWarmup(rawMesh);
    if (!includeHidden && !visible) continue;
    const useInstances = isInstance || mesh.hasThinInstances || mesh.thinInstanceCount > 0;

    let distanceSq = 1e9;
    if (cameraPos) {
      const worldPos = rawMesh.getAbsolutePosition?.();
      if (worldPos && Number.isFinite(worldPos.x)) {
        const dx = worldPos.x - cameraPos.x;
        const dy = worldPos.y - cameraPos.y;
        const dz = worldPos.z - cameraPos.z;
        distanceSq = dx * dx + dy * dy + dz * dz;
      }
    }

    const subMeshes = mesh.subMeshes;
    if (!subMeshes?.length) continue;
    const passMaterial = mesh.getMaterialForRenderPass(renderPassId) ?? mesh.material;

    for (let subIndex = 0; subIndex < subMeshes.length; subIndex += 1) {
      const subMesh = subMeshes[subIndex];
      const material =
        passMaterial instanceof MultiMaterial
          ? passMaterial.subMaterials[subMesh.materialIndex] ?? null
          : subMesh.getMaterial() ?? passMaterial;
      if (!material) continue;
      if (!SUPPORTED_SCENE_WARMUP_MATERIAL_CLASSES.has(material.getClassName())) continue;

      const info = computeMaterialVariantFingerprint(scene, mesh, subMesh, material, useInstances);
      const existing = byFingerprint.get(info.fingerprint);
      if (existing) {
        existing.frequency += 1;
        // 优先保留可见且更近相机的代表网格，确保首帧最常命中的变体先就绪。
        if ((visible && !existing.visible) || (visible === existing.visible && distanceSq < existing.distanceSq)) {
          existing.mesh = mesh;
          existing.subMesh = subMesh;
          existing.material = material;
          existing.visible = visible;
          existing.distanceSq = distanceSq;
        }
        continue;
      }
      const shadowGenerators = includeShadowVariants ? readShadowGeneratorsForMesh(scene, mesh) : [];
      byFingerprint.set(info.fingerprint, {
        fingerprint: info.fingerprint,
        mesh,
        subMesh,
        material,
        useInstances,
        visible,
        frequency: 1,
        distanceSq,
        pluginNames: info.pluginNames,
        hasClipPlane: info.hasClipPlane,
        receiveShadows: mesh.receiveShadows,
        hasBakedGi: info.hasBakedGi,
        shadowGenerators,
      });
    }
  }

  const ranked = [...byFingerprint.values()].map((item) => {
    const visibleScore = prioritizeVisible && item.visible ? 10_000 : 0;
    const freqScore = Math.min(2_000, item.frequency * 40);
    const giBonus = item.hasBakedGi ? 200 : 0;
    const pluginBonus = item.pluginNames.length > 0 ? 150 : 0;
    const clipBonus = item.hasClipPlane ? 100 : 0;
    const distanceBonus = Number.isFinite(item.distanceSq)
      ? Math.max(0, 500 - Math.sqrt(item.distanceSq) * 2)
      : 0;
    const priority = visibleScore + freqScore + giBonus + pluginBonus + clipBonus + distanceBonus;
    return {
      fingerprint: item.fingerprint,
      mesh: item.mesh,
      subMesh: item.subMesh,
      material: item.material,
      useInstances: item.useInstances,
      visible: item.visible,
      frequency: item.frequency,
      priority,
      pluginNames: item.pluginNames,
      hasClipPlane: item.hasClipPlane,
      receiveShadows: item.receiveShadows,
      hasBakedGi: item.hasBakedGi,
      shadowGenerators: item.shadowGenerators,
    } satisfies SceneWarmupCandidate;
  });

  ranked.sort((left, right) => right.priority - left.priority);
  if (ranked.length > maxCandidates) ranked.length = maxCandidates;
  return ranked;
}

function yieldSceneWarmupFrame(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(abortReason(signal));
  return new Promise((resolve, reject) => {
    let settled = false;
    const raf = (globalThis as typeof globalThis & {
      requestAnimationFrame?: (cb: () => void) => number;
      cancelAnimationFrame?: (id: number) => void;
    }).requestAnimationFrame;
    const caf = (globalThis as typeof globalThis & {
      cancelAnimationFrame?: (id: number) => void;
    }).cancelAnimationFrame;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let rafId: number | null = null;
    const cleanup = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (rafId !== null && typeof caf === 'function') {
        caf(rafId);
        rafId = null;
      }
      signal.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(abortReason(signal));
    };
    const finish = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };
    signal.addEventListener('abort', onAbort, { once: true });
    if (typeof raf === 'function') {
      rafId = raf(finish);
      // 后台标签页下 rAF 可能被暂停，额外兜底 32ms 保证预热不会永久挂起。
      timer = setTimeout(finish, 32);
    } else {
      timer = setTimeout(finish, 16);
    }
  });
}

function isCandidateReadyWithoutCompile(candidate: SceneWarmupCandidate): boolean {
  const { mesh, subMesh, material } = candidate;
  if (mesh.isDisposed()) return true;
  const effect = subMesh.effect;
  if (!effect || !effect.isReady()) return false;
  if (subMesh.materialDefines && subMesh.materialDefines.isDirty) return false;
  if (material.isFrozen && effect.isReady()) return true;
  return false;
}

/**
 * 异步分帧预热场景级全材质变体（支持 KHR_parallel_shader_compile 并发编排）。
 * - 检测到 parallelShaderCompile 时提高并发度（默认 5），后台多线程并行编译；
 * - 无并行扩展时降级保守并发（默认 2）并严格受单帧 frameBudgetMs 约束，防止阻塞交互。
 */
export async function scheduleSceneMaterialsWarmup(
  scene: Scene,
  options: SceneMaterialsWarmupOptions = {},
): Promise<SceneMaterialsWarmupResult> {
  const startedAt = performance.now();
  const capability = detectParallelShaderCompileCapability(scene);
  const concurrency = Math.max(
    1,
    Math.min(
      MAX_WARMUP_CONCURRENCY,
      Math.floor(options.maxConcurrent ?? capability.recommendedConcurrency),
    ),
  );
  const frameBudgetMs = Math.max(1, Math.min(50, options.frameBudgetMs ?? 6));
  const maxWarmupMs = Math.max(16, Math.min(30_000, options.maxWarmupMs ?? 4000));
  const deadline = startedAt + maxWarmupMs;

  const internalAbort = new AbortController();
  const externalSignal = options.signal;
  const onExternalAbort = () => internalAbort.abort(externalSignal?.reason);
  if (externalSignal) {
    if (externalSignal.aborted) {
      return {
        parallelShaderCompileSupported: capability.supported,
        concurrency,
        totalCollected: 0,
        deduplicatedCandidates: 0,
        compiled: 0,
        cacheHit: 0,
        skipped: 0,
        timedOut: 0,
        failed: 0,
        cancelled: true,
        elapsedMs: performance.now() - startedAt,
      };
    }
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }
  const disposeObserver = scene.onDisposeObservable.addOnce(() => {
    internalAbort.abort(new DOMException('场景已释放，停止着色器变体预热。', 'AbortError'));
  });

  let totalCollected = 0;
  let compiled = 0;
  let cacheHit = 0;
  let skipped = 0;
  let timedOut = 0;
  let failed = 0;
  let cancelled = false;

  try {
    const candidates = collectWarmupCandidatesFromScene(scene, options);
    for (let index = 0; index < candidates.length; index += 1) {
      totalCollected += candidates[index].frequency;
    }

    type ActiveTask = {
      candidate: SceneWarmupCandidate;
      shadowIndex: number;
      colorReady: boolean;
      shadowReady: boolean;
    };

    const queue = candidates.slice();
    const inFlight: ActiveTask[] = [];

    const checkTaskStep = (task: ActiveTask): 'done' | 'pending' | 'failed' | 'skipped' => {
      const { candidate } = task;
      const { mesh, subMesh, material, useInstances } = candidate;
      if (mesh.isDisposed() || !mesh.geometry) return 'skipped';
      if (subMesh.getRenderingMesh() !== mesh) return 'skipped';

      const prevHotSwap = material.allowShaderHotSwapping;
      try {
        material.allowShaderHotSwapping = false;
        if (!task.colorReady) {
          const ready = material.isReadyForSubMesh(mesh, subMesh, useInstances);
          if (ready) {
            task.colorReady = true;
          } else {
            const effect = subMesh.effect;
            const err = effect?.getCompilationError();
            if (err && effect?.allFallbacksProcessed()) {
              return 'failed';
            }
            return 'pending';
          }
        }
        while (task.shadowIndex < candidate.shadowGenerators.length) {
          const generator = candidate.shadowGenerators[task.shadowIndex];
          if (!generator.getShadowMap()) {
            task.shadowIndex += 1;
            continue;
          }
          const shadowOk = generator.isReady(
            subMesh,
            useInstances,
            material.needAlphaBlendingForMesh(mesh),
          );
          if (!shadowOk) {
            return 'pending';
          }
          task.shadowIndex += 1;
        }
        task.shadowReady = true;
        return 'done';
      } catch {
        return 'failed';
      } finally {
        material.allowShaderHotSwapping = prevHotSwap;
      }
    };

    while ((queue.length > 0 || inFlight.length > 0) && !internalAbort.signal.aborted) {
      if (performance.now() >= deadline) {
        timedOut += inFlight.length + queue.length;
        break;
      }
      const sliceStart = performance.now();

      // 优先推进已在途的并行编译检查，避免积压过多未收尾任务。
      for (let i = inFlight.length - 1; i >= 0; i -= 1) {
        if (internalAbort.signal.aborted) break;
        const status = checkTaskStep(inFlight[i]);
        if (status === 'done') {
          compiled += 1;
          inFlight.splice(i, 1);
        } else if (status === 'failed') {
          failed += 1;
          inFlight.splice(i, 1);
        } else if (status === 'skipped') {
          skipped += 1;
          inFlight.splice(i, 1);
        }
        if (performance.now() - sliceStart >= frameBudgetMs) break;
      }

      // 填充并发槽位：支持 parallelShaderCompile 时同时拉起多条后台编译管线；无扩展时严控时间片。
      while (
        queue.length > 0
        && inFlight.length < concurrency
        && !internalAbort.signal.aborted
        && performance.now() < deadline
        && performance.now() - sliceStart < frameBudgetMs
      ) {
        const candidate = queue.shift()!;
        if (candidate.mesh.isDisposed() || !candidate.mesh.geometry) {
          skipped += 1;
          continue;
        }
        if (isCandidateReadyWithoutCompile(candidate) && candidate.shadowGenerators.length === 0) {
          cacheHit += 1;
          continue;
        }
        const task: ActiveTask = {
          candidate,
          shadowIndex: 0,
          colorReady: false,
          shadowReady: candidate.shadowGenerators.length === 0,
        };
        const status = checkTaskStep(task);
        if (status === 'done') {
          compiled += 1;
        } else if (status === 'failed') {
          failed += 1;
        } else if (status === 'skipped') {
          skipped += 1;
        } else {
          inFlight.push(task);
        }
      }

      if ((queue.length > 0 || inFlight.length > 0) && !internalAbort.signal.aborted) {
        if (performance.now() >= deadline) {
          timedOut += inFlight.length + queue.length;
          break;
        }
        try {
          await yieldSceneWarmupFrame(internalAbort.signal);
        } catch {
          cancelled = true;
          break;
        }
      }
    }

    if (internalAbort.signal.aborted) {
      cancelled = true;
    }

    return {
      parallelShaderCompileSupported: capability.supported,
      concurrency,
      totalCollected,
      deduplicatedCandidates: candidates.length,
      compiled,
      cacheHit,
      skipped,
      timedOut,
      failed,
      cancelled,
      elapsedMs: performance.now() - startedAt,
    };
  } finally {
    externalSignal?.removeEventListener('abort', onExternalAbort);
    scene.onDisposeObservable.remove(disposeObserver);
  }
}
