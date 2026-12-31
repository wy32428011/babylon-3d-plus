import { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera.js';
import { Camera } from '@babylonjs/core/Cameras/camera.js';
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import type { AbstractMesh, AbstractEngine, Material, Scene, Observer } from '@babylonjs/core';
import { EngineInstrumentation } from '@babylonjs/core/Instrumentation/engineInstrumentation';
import { SceneInstrumentation } from '@babylonjs/core/Instrumentation/sceneInstrumentation';
import type { SceneRuntimePerformanceMetrics } from './SceneRuntime';
import type { SceneGisRuntimeMetrics } from './gis/SceneGisRuntime';
import {
  summarizeLatestScenePerformanceGis,
  type ScenePerformanceGisSummary,
} from './gis/gisPerformanceSummary.ts';
import { getGpuCapabilityProfile, type GpuCapabilityProfile } from './gpuCapabilityProfile';
import { GpuFrameTimeSampler, FRAME_WORK_TIMING_SEMANTICS, type FrameWorkTiming } from './GpuFrameTimeSampler.ts';
import { FrameTimingWindow, type FrameTimingReport, type FrameTimingWallClockReport } from './FrameTimingWindow';
import { SceneRenderPassDiagnostics, type SceneRenderPassSnapshot } from './SceneRenderPassDiagnostics.ts';
import { getGpuParticleRuntimeSnapshot, type GpuParticleRuntimeSnapshot } from './gpuParticleRuntime.ts';

const DEFAULT_SAMPLE_INTERVAL_MS = 1_000;
const MAX_HISTORY_SAMPLES = 60;
const MAX_GPU_WORKLOAD_ENTRIES = 12;

export type EditModeThinInstancePlanPerformanceMetrics = {
  planCount: number;
  lastDurationMs: number;
  maxDurationMs: number;
  entityCount: number;
  groupCount: number;
  thinInstanceEntityCount: number;
};

export type ScenePerformanceCameraSnapshot = {
  alpha: number;
  beta: number;
  radius: number;
  target: { x: number; y: number; z: number };
  fovRadians: number;
  fovMode: 'vertical-fixed' | 'horizontal-fixed';
  aspectRatio: number;
  projection: 'perspective' | 'orthographic';
  minZ: number;
  maxZ: number;
};

export type SceneFocusPerformanceMetrics = {
  requestedEntityCount: number;
  resolvedEntityCount: number;
  geometryReadyEntityCount: number;
  missingEntityCount: number;
  notReadyEntityCount: number;
  missingEntityIds: string[];
  notReadyEntityIds: string[];
  geometryReady: boolean;
  center: { x: number; y: number; z: number };
  sizeMeters: { x: number; y: number; z: number };
  radiusMeters: number;
  focusedAt: string;
};

export type ScenePerformanceMaterialWorkload = {
  className: string;
  alpha: number;
  transparencyMode: number | null;
  alphaBlending: boolean;
  alphaTesting: boolean;
  backFaceCulling: boolean;
  separateCullingPass: boolean;
  depthWriteDisabled: boolean;
  forceDepthWrite: boolean;
  textureCount: number;
  alphaTextureCount: number;
  pbrFeatures: string[];
};

export type ScenePerformanceGpuWorkload = {
  meshName: string;
  materialName: string | null;
  material: ScenePerformanceMaterialWorkload | null;
  sourceEntityId: string | null;
  verticesPerInstance: number;
  trianglesPerInstance: number;
  thinInstances: number;
  instanceMultiplier: number;
  estimatedVertexInvocations: number;
  estimatedTriangleInvocations: number;
  frustumVisibleThinInstances: number;
  estimatedFrustumVisibleVertexInvocations: number;
  estimatedFrustumVisibleTriangleInvocations: number;
  boundsSizeMeters: { x: number; y: number; z: number };
};

export type ScenePerformanceGpuSourceWorkload = {
  sourceEntityId: string;
  meshCount: number;
  thinInstances: number;
  estimatedVertexInvocations: number;
  estimatedTriangleInvocations: number;
  alphaBlendedVertexInvocations: number;
  alphaTestedVertexInvocations: number;
  doubleSidedVertexInvocations: number;
  depthWriteDisabledVertexInvocations: number;
  pbrVertexInvocations: number;
};

export type ScenePerformanceGpuMaterialTotals = {
  alphaBlendedVertexInvocations: number;
  alphaTestedVertexInvocations: number;
  doubleSidedVertexInvocations: number;
  depthWriteDisabledVertexInvocations: number;
  pbrVertexInvocations: number;
};

export type ScenePerformanceSnapshot = FrameWorkTiming & {
  sampledAt: string;
  fps: number;
  frameTimeMs: number | null;
  renderTimeMs: number | null;
  activeMeshesEvaluationMs: number | null;
  gpuFrameTimeMs: number | null;
  gpuCapabilityProfile?: GpuCapabilityProfile | null;
  /** 诊断开启期间完整帧的阶段统计；包含式 CPU 时间与 GPU 帧时间分开报告。 */
  renderPasses?: SceneRenderPassSnapshot | null;
  gpuParticles?: GpuParticleRuntimeSnapshot | null;
  /** 实际渲染表面，避免运动降分辨率或DPR变化的收益被误认为同画质提升。 */
  renderSurface?: { width: number; height: number; hardwareScalingLevel: number } | null;
  shaderCompilationMs: number | null;
  drawCalls: number | null;
  activeMeshes: number;
  totalMeshes: number;
  totalVertices: number;
  thinInstances: number;
  activeThinInstances: number;
  estimatedActiveVertexInvocations: number;
  estimatedActiveTriangleInvocations: number;
  frustumVisibleThinInstances: number;
  estimatedFrustumVisibleVertexInvocations: number;
  estimatedFrustumVisibleTriangleInvocations: number;
  topActiveGpuWorkloads: ScenePerformanceGpuWorkload[];
  gpuWorkloadsBySource: ScenePerformanceGpuSourceWorkload[];
  gpuMaterialTotals: ScenePerformanceGpuMaterialTotals;
  camera: ScenePerformanceCameraSnapshot | null;
  focus: SceneFocusPerformanceMetrics | null;
  longTaskCount: number;
  longTaskDurationMs: number;
  runtime: SceneRuntimePerformanceMetrics;
  /** 仅当场景启用 GIS 融合时填充实时 GIS 指标，未启用时省略以保持旧快照兼容。 */
  gis?: SceneGisRuntimeMetrics | null;
  editThinInstancePlan: EditModeThinInstancePlanPerformanceMetrics;
};

export type ScenePerformanceSummary = {
  sampleCount: number;
  averageFps: number;
  minimumFps: number;
  p95FrameTimeMs: number | null;
  maximumGpuFrameTimeMs: number | null;
  maximumDrawCalls: number | null;
  maximumActiveMeshes: number;
  maximumActiveThinInstances: number;
  maximumEstimatedActiveVertexInvocations: number;
  maximumEstimatedActiveTriangleInvocations: number;
  maximumFrustumVisibleThinInstances: number;
  maximumEstimatedFrustumVisibleVertexInvocations: number;
  maximumEstimatedFrustumVisibleTriangleInvocations: number;
  longTaskCount: number;
  longTaskDurationMs: number;
  gis?: ScenePerformanceGisSummary;
};

type ScenePerformanceMonitorOptions = {
  getRuntimeMetrics: () => SceneRuntimePerformanceMetrics;
  getEditThinInstancePlanMetrics: () => EditModeThinInstancePlanPerformanceMetrics;
  getSceneFocusMetrics?: () => SceneFocusPerformanceMetrics | null;
  /** 发布诊断可省略材质、包围盒与资源名称明细；基础 CPU/GPU 计数和几何总量仍正常采集。 */
  collectDetailedGpuWorkloads?: boolean | (() => boolean);
  captureFrameTimings?: boolean;
  /** 显式开启时才在支持的 WebGL2 设备上低频查询，默认关闭。 */
  captureGpuFrameTime?: boolean | (() => boolean);
  /** 默认跟随诊断 GPU 开关；允许单独关闭阶段观察，不影响原有帧计数器。 */
  captureRenderPasses?: boolean | (() => boolean);
  /** 后开启的原生诊断观察器同样登记为宿主回调，不能触发已有合批安全门回退。 */
  withControlledSceneObservers?: (initialize: () => void) => void;
};

/** 未支持或尚未采样不能冒充零；实际 PerfCounter 已采集的零仍为有效测量。 */
function readCounterValue(counter: { current: number; lastSecAverage: number; count: number } | null | undefined): number | null {
  if (!counter || !Number.isFinite(counter.count) || counter.count <= 0) return null;
  const value = counter.lastSecAverage > 0 ? counter.lastSecAverage : counter.current;
  return isAvailableMetric(value) ? value : null;
}

function isAvailableMetric(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function readEngineInfo(engine: AbstractEngine): { vendor: string; renderer: string; version: string } {
  for (const key of ['getGlInfo', 'getInfo'] as const) {
    if (!(key in engine)) continue;
    const getter = Reflect.get(engine, key);
    if (typeof getter !== 'function') continue;
    try {
      const info: unknown = Reflect.apply(getter, engine, []);
      if (typeof info !== 'object' || info === null) continue;
      const vendor = Reflect.get(info, 'vendor'), renderer = Reflect.get(info, 'renderer'), version = Reflect.get(info, 'version');
      if (typeof vendor === 'string' && typeof renderer === 'string' && typeof version === 'string') return { vendor, renderer, version };
    } catch {
      // 不同后端或受限驱动可能不提供标识；诊断缺失不能阻止场景运行。
    }
  }
  return { vendor: 'unavailable', renderer: engine.getClassName(), version: 'unavailable' };
}

function readRenderSurface(engine: AbstractEngine): ScenePerformanceSnapshot['renderSurface'] {
  try {
    const width = engine.getRenderWidth(true), height = engine.getRenderHeight(true), hardwareScalingLevel = engine.getHardwareScalingLevel();
    return [width, height, hardwareScalingLevel].every(value => Number.isFinite(value) && value > 0)
      ? { width, height, hardwareScalingLevel } : null;
  } catch { return null; }
}

/** 只在展示边界做有限数值归一化，保留内部原始采样精度。 */
function normalizeMetric(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/** 计算一段采样历史的稳定摘要，供复制报告和 smoke 复用。 */
export function summarizeScenePerformance(
  snapshots: readonly ScenePerformanceSnapshot[],
): ScenePerformanceSummary {
  if (snapshots.length === 0) {
    return {
      sampleCount: 0,
      averageFps: 0,
      minimumFps: 0,
      p95FrameTimeMs: null,
      maximumGpuFrameTimeMs: null,
      maximumDrawCalls: null,
      maximumActiveMeshes: 0,
      maximumActiveThinInstances: 0,
      maximumEstimatedActiveVertexInvocations: 0,
      maximumEstimatedActiveTriangleInvocations: 0,
      maximumFrustumVisibleThinInstances: 0,
      maximumEstimatedFrustumVisibleVertexInvocations: 0,
      maximumEstimatedFrustumVisibleTriangleInvocations: 0,
      longTaskCount: 0,
      longTaskDurationMs: 0,
    };
  }

  const sortedFrameTimes = snapshots.map((snapshot) => snapshot.frameTimeMs).filter(isAvailableMetric).sort((left, right) => left - right);
  const p95Index = Math.min(sortedFrameTimes.length - 1, Math.ceil(sortedFrameTimes.length * 0.95) - 1);
  const gpuFrameTimes = snapshots
    .map((snapshot) => snapshot.gpuFrameTimeMs)
    .filter(isAvailableMetric);
  const drawCalls = snapshots.map((snapshot) => snapshot.drawCalls).filter(isAvailableMetric);

  const gisSummary = summarizeLatestScenePerformanceGis(snapshots);

  return {
    sampleCount: snapshots.length,
    averageFps: snapshots.reduce((total, snapshot) => total + snapshot.fps, 0) / snapshots.length,
    minimumFps: Math.min(...snapshots.map((snapshot) => snapshot.fps)),
    p95FrameTimeMs: sortedFrameTimes[p95Index] ?? null,
    maximumGpuFrameTimeMs: gpuFrameTimes.length > 0 ? Math.max(...gpuFrameTimes) : null,
    maximumDrawCalls: drawCalls.length > 0 ? Math.max(...drawCalls) : null,
    maximumActiveMeshes: Math.max(...snapshots.map((snapshot) => snapshot.activeMeshes)),
    maximumActiveThinInstances: Math.max(...snapshots.map((snapshot) => snapshot.activeThinInstances ?? 0)),
    maximumEstimatedActiveVertexInvocations: Math.max(
      ...snapshots.map((snapshot) => snapshot.estimatedActiveVertexInvocations ?? 0),
    ),
    maximumEstimatedActiveTriangleInvocations: Math.max(
      ...snapshots.map((snapshot) => snapshot.estimatedActiveTriangleInvocations ?? 0),
    ),
    maximumFrustumVisibleThinInstances: Math.max(
      ...snapshots.map((snapshot) => snapshot.frustumVisibleThinInstances ?? 0),
    ),
    maximumEstimatedFrustumVisibleVertexInvocations: Math.max(
      ...snapshots.map((snapshot) => snapshot.estimatedFrustumVisibleVertexInvocations ?? 0),
    ),
    maximumEstimatedFrustumVisibleTriangleInvocations: Math.max(
      ...snapshots.map((snapshot) => snapshot.estimatedFrustumVisibleTriangleInvocations ?? 0),
    ),
    longTaskCount: snapshots.reduce((total, snapshot) => total + snapshot.longTaskCount, 0),
    longTaskDurationMs: snapshots.reduce((total, snapshot) => total + snapshot.longTaskDurationMs, 0),
    ...(gisSummary ? { gis: gisSummary } : {}),
  };
}

type ActiveGpuWorkloadSummary = {
  activeThinInstances: number;
  estimatedActiveVertexInvocations: number;
  estimatedActiveTriangleInvocations: number;
  frustumVisibleThinInstances: number;
  estimatedFrustumVisibleVertexInvocations: number;
  estimatedFrustumVisibleTriangleInvocations: number;
  topActiveGpuWorkloads: ScenePerformanceGpuWorkload[];
  gpuWorkloadsBySource: ScenePerformanceGpuSourceWorkload[];
  gpuMaterialTotals: ScenePerformanceGpuMaterialTotals;
};

function createEmptyGpuMaterialTotals(): ScenePerformanceGpuMaterialTotals {
  return {
    alphaBlendedVertexInvocations: 0,
    alphaTestedVertexInvocations: 0,
    doubleSidedVertexInvocations: 0,
    depthWriteDisabledVertexInvocations: 0,
    pbrVertexInvocations: 0,
  };
}

/** 读取实际参与当前 Mesh 绘制的材质状态，避免只凭材质名称推断透明或双面成本。 */
function collectMaterialWorkload(material: Material | null, mesh: AbstractMesh): ScenePerformanceMaterialWorkload | null {
  if (!material) return null;

  const activeTextures = material.getActiveTextures();
  const pbrFeatures: string[] = [];
  if (material instanceof PBRMaterial) {
    if (material.unlit) pbrFeatures.push('unlit');
    if (material.albedoTexture) pbrFeatures.push('albedoTexture');
    if (material.metallicTexture) pbrFeatures.push('metallicTexture');
    if (material.ambientTexture) pbrFeatures.push('ambientTexture');
    if (material.opacityTexture) pbrFeatures.push('opacityTexture');
    if (material.reflectionTexture) pbrFeatures.push('reflectionTexture');
    if (material.emissiveTexture) pbrFeatures.push('emissiveTexture');
    if (material.bumpTexture) pbrFeatures.push('bumpTexture');
    if (material.lightmapTexture) pbrFeatures.push('lightmapTexture');
    if (material.clearCoat.isEnabled) pbrFeatures.push('clearCoat');
    if (material.sheen.isEnabled) pbrFeatures.push('sheen');
    if (material.anisotropy.isEnabled) pbrFeatures.push('anisotropy');
    if (material.iridescence.isEnabled) pbrFeatures.push('iridescence');
    if (material.subSurface.isRefractionEnabled) pbrFeatures.push('refraction');
    if (material.subSurface.isTranslucencyEnabled) pbrFeatures.push('translucency');
    if (material.useParallax) pbrFeatures.push('parallax');
    if (material.useParallaxOcclusion) pbrFeatures.push('parallaxOcclusion');
  }

  return {
    className: material.getClassName(),
    alpha: normalizeMetric(material.alpha),
    transparencyMode: material.transparencyMode,
    alphaBlending: material.needAlphaBlendingForMesh(mesh),
    alphaTesting: material.needAlphaTestingForMesh(mesh),
    backFaceCulling: material.backFaceCulling,
    separateCullingPass: material.separateCullingPass,
    depthWriteDisabled: material.disableDepthWrite,
    forceDepthWrite: material.forceDepthWrite,
    textureCount: activeTextures.length,
    alphaTextureCount: activeTextures.filter((texture) => texture.hasAlpha).length,
    pbrFeatures,
  };
}

function accumulateMaterialTotals(
  totals: ScenePerformanceGpuMaterialTotals,
  material: ScenePerformanceMaterialWorkload | null,
  vertexInvocations: number,
): void {
  if (!material) return;
  if (material.alphaBlending) totals.alphaBlendedVertexInvocations += vertexInvocations;
  if (material.alphaTesting) totals.alphaTestedVertexInvocations += vertexInvocations;
  if (!material.backFaceCulling) totals.doubleSidedVertexInvocations += vertexInvocations;
  if (material.depthWriteDisabled) totals.depthWriteDisabledVertexInvocations += vertexInvocations;
  if (material.className.includes('PBR')) totals.pbrVertexInvocations += vertexInvocations;
}

/** 按实际 Active Mesh 估算 GPU 顶点/三角形调用量，识别 thinInstance 批次过大或缺少空间裁剪。 */
function collectActiveGpuWorkload(scene: Scene, collectDetails = true): ActiveGpuWorkloadSummary {
  const activeMeshes = scene.getActiveMeshes();
  const workloads: ScenePerformanceGpuWorkload[] = [];
  let activeThinInstances = 0;
  let estimatedActiveVertexInvocations = 0;
  let estimatedActiveTriangleInvocations = 0;
  let frustumVisibleThinInstances = 0;
  let estimatedFrustumVisibleVertexInvocations = 0;
  let estimatedFrustumVisibleTriangleInvocations = 0;
  const gpuMaterialTotals = createEmptyGpuMaterialTotals();

  for (let index = 0; index < activeMeshes.length; index += 1) {
    const mesh = activeMeshes.data[index] as AbstractMesh | undefined;
    if (!mesh || mesh.isDisposed()) continue;
    const verticesPerInstance = Math.max(0, mesh.getTotalVertices());
    const indicesPerInstance = Math.max(0, mesh.getTotalIndices());
    const thinInstances = mesh instanceof Mesh ? Math.max(0, mesh.thinInstanceCount) : 0;
    const instanceMultiplier = thinInstances > 0 ? thinInstances : 1;
    const trianglesPerInstance = Math.floor((indicesPerInstance > 0 ? indicesPerInstance : verticesPerInstance) / 3);
    const estimatedVertexInvocations = verticesPerInstance * instanceMultiplier;
    const estimatedTriangleInvocations = trianglesPerInstance * instanceMultiplier;
    const material = collectDetails ? collectMaterialWorkload(mesh.material, mesh) : null;
    accumulateMaterialTotals(gpuMaterialTotals, material, estimatedVertexInvocations);
    // 正式批次已在提交矩阵前执行逐实例保守视锥裁剪，因此当前 GPU 实例数就是视锥可见数。
    const frustumVisibleInstanceMultiplier = instanceMultiplier;
    const meshEstimatedFrustumVisibleVertexInvocations = verticesPerInstance * frustumVisibleInstanceMultiplier;
    const meshEstimatedFrustumVisibleTriangleInvocations = trianglesPerInstance * frustumVisibleInstanceMultiplier;
    activeThinInstances += thinInstances;
    estimatedActiveVertexInvocations += estimatedVertexInvocations;
    estimatedActiveTriangleInvocations += estimatedTriangleInvocations;
    frustumVisibleThinInstances += thinInstances > 0 ? frustumVisibleInstanceMultiplier : 0;
    estimatedFrustumVisibleVertexInvocations += meshEstimatedFrustumVisibleVertexInvocations;
    estimatedFrustumVisibleTriangleInvocations += meshEstimatedFrustumVisibleTriangleInvocations;

    if (!collectDetails || estimatedVertexInvocations <= 0) continue;
    const bounds = mesh.getBoundingInfo().boundingBox;
    const metadata = mesh.metadata as Record<string, unknown> | null | undefined;
    const sourceEntityId = readMetadataString(metadata, 'modelArraySourceEntityId')
      ?? readMetadataString(metadata, 'editorEntityId');
    workloads.push({
      meshName: mesh.name,
      materialName: mesh.material?.name ?? null,
      material,
      sourceEntityId,
      verticesPerInstance,
      trianglesPerInstance,
      thinInstances,
      instanceMultiplier,
      estimatedVertexInvocations,
      estimatedTriangleInvocations,
      frustumVisibleThinInstances: thinInstances > 0 ? frustumVisibleInstanceMultiplier : 0,
      estimatedFrustumVisibleVertexInvocations: meshEstimatedFrustumVisibleVertexInvocations,
      estimatedFrustumVisibleTriangleInvocations: meshEstimatedFrustumVisibleTriangleInvocations,
      boundsSizeMeters: {
        x: normalizeMetric(bounds.maximumWorld.x - bounds.minimumWorld.x),
        y: normalizeMetric(bounds.maximumWorld.y - bounds.minimumWorld.y),
        z: normalizeMetric(bounds.maximumWorld.z - bounds.minimumWorld.z),
      },
    });
  }

  const sourceWorkloads = new Map<string, ScenePerformanceGpuSourceWorkload>();
  for (const workload of workloads) {
    if (!workload.sourceEntityId) continue;
    const source = sourceWorkloads.get(workload.sourceEntityId) ?? {
      sourceEntityId: workload.sourceEntityId,
      meshCount: 0,
      thinInstances: 0,
      estimatedVertexInvocations: 0,
      estimatedTriangleInvocations: 0,
      alphaBlendedVertexInvocations: 0,
      alphaTestedVertexInvocations: 0,
      doubleSidedVertexInvocations: 0,
      depthWriteDisabledVertexInvocations: 0,
      pbrVertexInvocations: 0,
    };
    source.meshCount += 1;
    source.thinInstances += workload.thinInstances;
    source.estimatedVertexInvocations += workload.estimatedVertexInvocations;
    source.estimatedTriangleInvocations += workload.estimatedTriangleInvocations;
    if (workload.material?.alphaBlending) {
      source.alphaBlendedVertexInvocations += workload.estimatedVertexInvocations;
    }
    if (workload.material?.alphaTesting) {
      source.alphaTestedVertexInvocations += workload.estimatedVertexInvocations;
    }
    if (workload.material && !workload.material.backFaceCulling) {
      source.doubleSidedVertexInvocations += workload.estimatedVertexInvocations;
    }
    if (workload.material?.depthWriteDisabled) {
      source.depthWriteDisabledVertexInvocations += workload.estimatedVertexInvocations;
    }
    if (workload.material?.className.includes('PBR')) {
      source.pbrVertexInvocations += workload.estimatedVertexInvocations;
    }
    sourceWorkloads.set(workload.sourceEntityId, source);
  }

  workloads.sort((left, right) => right.estimatedVertexInvocations - left.estimatedVertexInvocations);
  return {
    activeThinInstances,
    estimatedActiveVertexInvocations,
    estimatedActiveTriangleInvocations,
    frustumVisibleThinInstances,
    estimatedFrustumVisibleVertexInvocations,
    estimatedFrustumVisibleTriangleInvocations,
    topActiveGpuWorkloads: workloads.slice(0, MAX_GPU_WORKLOAD_ENTRIES),
    gpuWorkloadsBySource: [...sourceWorkloads.values()].sort(
      (left, right) => right.estimatedVertexInvocations - left.estimatedVertexInvocations,
    ),
    gpuMaterialTotals,
  };
}


function readMetadataString(metadata: Record<string, unknown> | null | undefined, key: string): string | null {
  const value = metadata?.[key];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function collectCameraSnapshot(engine: AbstractEngine, scene: Scene): ScenePerformanceCameraSnapshot | null {
  const camera = scene.activeCamera;
  if (!(camera instanceof ArcRotateCamera)) return null;

  const target = camera.getTarget();
  const renderWidth = Math.max(1, engine.getRenderWidth());
  const renderHeight = Math.max(1, engine.getRenderHeight());
  return {
    alpha: camera.alpha,
    beta: camera.beta,
    radius: camera.radius,
    target: { x: target.x, y: target.y, z: target.z },
    fovRadians: camera.fov,
    fovMode: camera.fovMode === Camera.FOVMODE_HORIZONTAL_FIXED ? 'horizontal-fixed' : 'vertical-fixed',
    aspectRatio: renderWidth / renderHeight,
    projection: camera.mode === Camera.ORTHOGRAPHIC_CAMERA ? 'orthographic' : 'perspective',
    minZ: camera.minZ,
    maxZ: camera.maxZ,
  };
}

/**
 * 低频采集 Babylon CPU/GPU 指标和浏览器 Long Task。
 * Instrumentation 每帧只写 Babylon 自带 PerfCounter，React 状态最多每秒更新一次。
 */
export class ScenePerformanceMonitor {
  private readonly sceneInstrumentation: SceneInstrumentation;
  private readonly engineInstrumentation: EngineInstrumentation;
  private readonly renderPassDiagnostics: SceneRenderPassDiagnostics;
  private readonly history: ScenePerformanceSnapshot[] = [];
  private readonly glInfo: { vendor: string; renderer: string; version: string };
  private sampleTimer: ReturnType<typeof setInterval> | null = null;
  private longTaskObserver: PerformanceObserver | null = null;
  private pendingLongTaskCount = 0;
  private pendingLongTaskDurationMs = 0;
  private readonly gpuFrameSampler: GpuFrameTimeSampler;
  private renderPassCaptureEnabled = false;
  private cpuCaptureStartCount = 0;
  private disposed = false;
  private frameTimings: FrameTimingWindow | null = null;
  private frameTimingObserver: Observer<Scene> | null = null;
  private readonly breakFrameTimingContinuity = () => this.frameTimings?.breakContinuity();

  constructor(
    private readonly engine: AbstractEngine,
    private readonly scene: Scene,
    private readonly options: ScenePerformanceMonitorOptions,
  ) {
    this.sceneInstrumentation = new SceneInstrumentation(scene);
    this.sceneInstrumentation.captureFrameTime = true;
    this.sceneInstrumentation.captureRenderTime = true;
    this.sceneInstrumentation.captureActiveMeshesEvaluationTime = true;

    this.engineInstrumentation = new EngineInstrumentation(engine);
    this.engineInstrumentation.captureShaderCompilationTime = true;
    this.renderPassDiagnostics = new SceneRenderPassDiagnostics(scene, () => {
      const counter = this.sceneInstrumentation.drawCallsCounter;
      return counter && counter.count > 0 && isAvailableMetric(counter.current) ? counter.current : null;
    });
    this.gpuFrameSampler = new GpuFrameTimeSampler(engine, () => this.sceneInstrumentation.frameTimeCounter?.count ?? 0);
    this.refreshDiagnostics();

    this.glInfo = readEngineInfo(engine);
    this.observeLongTasks();
    if (options.captureFrameTimings) this.setFrameTimingEnabled(true);
  }

  /** 仅性能运行启用逐帧采集；关闭后冻结结果，新会话重新开始，普通运行不附加观察器。 */
  setFrameTimingEnabled(enabled: boolean, warmupMs = 0): void {
    if (this.disposed) return;
    if (!enabled) {
      if (this.frameTimingObserver) this.scene.onAfterRenderObservable.remove(this.frameTimingObserver);
      this.frameTimingObserver = null;
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', this.breakFrameTimingContinuity);
      this.frameTimings?.breakContinuity();
      return;
    }
    if (this.frameTimingObserver) return;
    this.frameTimings ??= new FrameTimingWindow();
    this.frameTimings.reset();
    const readyAt = performance.now() + Math.max(0, warmupMs);
    this.frameTimingObserver = this.scene.onAfterRenderObservable.add(() => {
      const now = performance.now();
      if ((typeof document !== 'undefined' && document.hidden) || now < readyAt) {
        this.frameTimings?.breakContinuity();
        return;
      }
      this.frameTimings?.record(now);
    });
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', this.breakFrameTimingContinuity);
  }

  getFrameTimingReport(): FrameTimingReport | null {
    return this.frameTimings?.createReport(this.frameTimingObserver ? performance.now() : undefined) ?? null;
  }

  /** 先启用逐帧计量并预热，再固定墙钟起点；不改变渲染循环或旧interval报告。 */
  beginWallClockFrameTimingWindow(startMs = performance.now()): void {
    if (!this.frameTimingObserver || !this.frameTimings) throw new Error('墙钟采样前必须先启用逐帧计量并预热。');
    this.frameTimings.beginWallClockWindow(startMs);
  }

  /** 截止时刻冻结后仍需保留观察器，直到跨窗后邻帧完整结算。 */
  endWallClockFrameTimingWindow(endMs = performance.now()): void {
    if (!this.frameTimings) throw new Error('尚未开始墙钟采样。');
    this.frameTimings.endWallClockWindow(endMs);
  }

  getWallClockFrameTimingReport(): FrameTimingWallClockReport | null {
    return this.frameTimings?.createWallClockReport() ?? null;
  }

  /** 启动低频采样；重复调用会替换旧订阅，不会叠加 interval。 */
  start(
    onSample: (snapshot: ScenePerformanceSnapshot) => void,
    intervalMs = DEFAULT_SAMPLE_INTERVAL_MS,
  ): void {
    if (this.disposed) return;
    if (this.sampleTimer) clearInterval(this.sampleTimer);

    const emitSample = (): void => {
      if (this.disposed) return;
      onSample(this.sample());
    };
    emitSample();
    this.sampleTimer = setInterval(emitSample, Math.max(250, intervalMs));
  }

  /** 返回最近一次实时快照并把它加入有界历史。 */
  sample(): ScenePerformanceSnapshot {
    this.refreshDiagnostics();
    const frameWorkTiming = this.getFrameWorkTiming();
    // installed Babylon 的公开 getter 委托到 engine._drawCalls；缺少此来源时保持不可用，不造替代 counter。
    const drawCalls = readCounterValue(this.sceneInstrumentation.drawCallsCounter);
    const details = this.options.collectDetailedGpuWorkloads;
    const activeGpuWorkload = collectActiveGpuWorkload(this.scene, typeof details === 'function' ? details() : details !== false);
    const runtimeMetrics = this.options.getRuntimeMetrics();
    const activeGisMetrics = runtimeMetrics?.gis?.enabled ? runtimeMetrics.gis : null;
    const snapshot: ScenePerformanceSnapshot = {
      sampledAt: new Date().toISOString(),
      fps: normalizeMetric(this.engine.getFps()),
      frameTimeMs: readCounterValue(this.sceneInstrumentation.frameTimeCounter),
      renderTimeMs: readCounterValue(this.sceneInstrumentation.renderTimeCounter),
      activeMeshesEvaluationMs: readCounterValue(this.sceneInstrumentation.activeMeshesEvaluationTimeCounter),
      ...frameWorkTiming,
      gpuFrameTimeMs: frameWorkTiming.gpuFrameMs,
      gpuCapabilityProfile: getGpuCapabilityProfile(this.engine),
      renderPasses: this.renderPassDiagnostics.sample(),
      gpuParticles: getGpuParticleRuntimeSnapshot(this.scene),
      renderSurface: readRenderSurface(this.engine),
      shaderCompilationMs: readCounterValue(this.engineInstrumentation.shaderCompilationTimeCounter),
      drawCalls: drawCalls === null ? null : Math.round(drawCalls),
      activeMeshes: this.scene.getActiveMeshes().length,
      totalMeshes: this.scene.meshes.length,
      totalVertices: this.scene.getTotalVertices(),
      thinInstances: this.scene.meshes.reduce(
        (total, mesh) => total + (mesh instanceof Mesh ? Math.max(0, mesh.thinInstanceCount) : 0),
        0,
      ),
      ...activeGpuWorkload,
      camera: collectCameraSnapshot(this.engine, this.scene),
      focus: this.options.getSceneFocusMetrics?.() ?? null,
      longTaskCount: this.pendingLongTaskCount,
      longTaskDurationMs: this.pendingLongTaskDurationMs,
      runtime: runtimeMetrics,
      ...(activeGisMetrics ? { gis: activeGisMetrics } : {}),
      editThinInstancePlan: this.options.getEditThinInstancePlanMetrics(),
    };

    this.pendingLongTaskCount = 0;
    this.pendingLongTaskDurationMs = 0;
    this.history.push(snapshot);
    if (this.history.length > MAX_HISTORY_SAMPLES) this.history.shift();
    return snapshot;
  }

  private syncRenderPassCapture(): void {
    const option = this.options.captureRenderPasses ?? this.options.captureGpuFrameTime ?? this.options.captureFrameTimings ?? false;
    const enabled = typeof option === 'function' ? option() : option;
    if (enabled === this.renderPassCaptureEnabled) return;
    const initialize = () => this.renderPassDiagnostics.setEnabled(enabled);
    if (this.options.withControlledSceneObservers) this.options.withControlledSceneObservers(initialize);
    else initialize();
    this.renderPassCaptureEnabled = enabled;
  }

  /** 诊断入口变化时立即同步；低频 HUD 采样也可重新读取动态选项。 */
  refreshDiagnostics(): void {
    if (this.disposed) return;
    const option = this.options.captureGpuFrameTime;
    this.gpuFrameSampler.setEnabled(typeof option === 'function' ? option() : option === true);
    this.syncRenderPassCapture();
  }

  /** CPU 是最近完成的 Babylon 场景帧，不是两帧之间的墙钟间隔。 */
  getFrameWorkTiming(): FrameWorkTiming {
    const gpu = this.gpuFrameSampler.read();
    const counter = this.sceneInstrumentation.frameTimeCounter;
    const cpuFrameMs = !this.disposed && gpu.gpuTimingStatus !== 'context-lost' && counter &&
      counter.count > this.cpuCaptureStartCount && isAvailableMetric(counter.current)
      ? counter.current : null;
    return { cpuFrameMs, ...gpu };
  }

  /** Editor 的 WebGL 引擎可跨文档复用；丢弃上一文档待决查询及报告历史。 */
  resetSceneTiming(): void {
    this.history.length = 0;
    this.cpuCaptureStartCount = this.sceneInstrumentation.frameTimeCounter?.count ?? 0;
    this.gpuFrameSampler.reset();
  }

  /** 生成包含 renderer、最近一分钟采样和摘要的 JSON 报告。 */
  createReport(): string {
    return JSON.stringify({
      generatedAt: new Date().toISOString(),
      renderer: this.glInfo,
      gpuCapabilityProfile: getGpuCapabilityProfile(this.engine),
      summary: summarizeScenePerformance(this.history),
      frameWorkTimingSemantics: FRAME_WORK_TIMING_SEMANTICS,
      frameTiming: this.getFrameTimingReport(),
      wallClockFrameTiming: this.getWallClockFrameTimingReport(),
      samples: this.history,
    }, null, 2);
  }

  dispose(): void {
    if (this.disposed) return;
    this.setFrameTimingEnabled(false);
    this.frameTimings = null;
    this.disposed = true;
    if (this.sampleTimer) {
      clearInterval(this.sampleTimer);
      this.sampleTimer = null;
    }
    this.longTaskObserver?.disconnect();
    this.longTaskObserver = null;
    this.gpuFrameSampler.setEnabled(false);
    this.renderPassDiagnostics.dispose();
    this.engineInstrumentation.dispose();
    this.sceneInstrumentation.dispose();
    this.history.length = 0;
  }

  /** PerformanceObserver 不可用时静默降级；Babylon 指标仍然完整采集。 */
  private observeLongTasks(): void {
    if (typeof PerformanceObserver === 'undefined') return;
    if (!PerformanceObserver.supportedEntryTypes?.includes('longtask')) return;

    this.longTaskObserver = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        this.pendingLongTaskCount += 1;
        this.pendingLongTaskDurationMs += entry.duration;
      }
    });
    try {
      this.longTaskObserver.observe({ entryTypes: ['longtask'] });
    } catch {
      this.longTaskObserver.disconnect();
      this.longTaskObserver = null;
    }
  }
}
