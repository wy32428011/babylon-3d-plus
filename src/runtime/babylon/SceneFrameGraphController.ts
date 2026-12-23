import type { Camera } from '@babylonjs/core/Cameras/camera.js';
import type { FrameGraph } from '@babylonjs/core/FrameGraph/frameGraph.js';
import type { FrameGraphObjectRendererTask } from '@babylonjs/core/FrameGraph/Tasks/Rendering/objectRendererTask.js';
import type { Observer } from '@babylonjs/core/Misc/observable.js';
import type { Scene } from '@babylonjs/core/scene.js';

export type FrameGraphCompatibilityOptions = {
  /** 默认 true：在 FrameGraph 模式下精准识别并兼容托管内置 SelectionOutlineLayer，不再一刀切拦截。 */
  allowSelectionOutlineCompatibility?: boolean;
  /** 默认 true：即使受管 SelectionOutlineLayer 当前存在活跃选中高亮，也以兼容托管模式放行；设为 false 时在活跃选中期间保守拦截。 */
  allowWhenSelectionActive?: boolean;
};

export type SceneFrameGraphActivateOptions = FrameGraphCompatibilityOptions & {
  force?: boolean;
  waitForReadiness?: boolean;
};

export type FrameGraphCompatibilityReport = {
  readonly compatible: boolean;
  readonly reasons: readonly string[];
  readonly managedSelectionOutlineCount?: number;
  readonly selectionOutlineActive?: boolean;
  readonly blockingEffectLayerNames?: readonly string[];
  readonly selectionOutlineCompatibilityMode?: 'none' | 'managed-passthrough' | 'blocked';
};

export type SceneFrameGraphMetrics = {
  readonly enabled: boolean;
  readonly active: boolean;
  readonly taskCount: number;
  readonly lastReasons: readonly string[];
  readonly selectionOutlineManaged?: boolean;
  readonly managedSelectionOutlineNames?: readonly string[];
  readonly pointerCameraBound?: boolean;
};

type EffectLayerLike = {
  name?: string;
  isEnabled?: boolean;
  getClassName?: () => string;
  getEffectName?: () => string;
  shouldRender?: () => boolean;
  getTrackedSelectionMeshes?: () => ReadonlySet<unknown>;
  metadata?: Record<string, unknown> | null;
};

type EffectLayerClassification = {
  readonly managedSelectionOutlineLayers: readonly EffectLayerLike[];
  readonly managedSelectionOutlineNames: readonly string[];
  readonly selectionOutlineActive: boolean;
  readonly blockingLayerNames: readonly string[];
};

const MANAGED_SELECTION_OUTLINE_LAYER_NAME = 'EditorModelSelectionHighlightLayer';

function readEffectLayerClassName(layer: EffectLayerLike): string {
  if (typeof layer.getClassName === 'function') {
    const className = layer.getClassName();
    if (className) return className;
  }
  if (typeof layer.getEffectName === 'function') {
    const effectName = layer.getEffectName();
    if (effectName) return effectName;
  }
  const ctorName = (layer as { constructor?: { name?: string } }).constructor?.name;
  return ctorName && ctorName !== 'Object' ? ctorName : '';
}

function isExplicitlyBlockingEffectLayer(layer: EffectLayerLike, className: string): boolean {
  const effectName = typeof layer.getEffectName === 'function' ? layer.getEffectName() : '';
  return (
    className === 'GlowLayer'
    || className === 'HighlightLayer'
    || effectName === 'GlowLayer'
    || effectName === 'HighlightLayer'
  );
}

/**
 * 精准识别项目内置受管 SelectionOutlineLayer，严格区别于 GlowLayer / HighlightLayer / 未知自定义层。
 */
function isManagedSelectionOutlineLayer(layer: EffectLayerLike): boolean {
  if (!layer || typeof layer !== 'object') return false;
  const className = readEffectLayerClassName(layer);
  if (isExplicitlyBlockingEffectLayer(layer, className)) return false;
  if (layer.metadata?.frameGraphManagedSelectionOutline === true) return true;
  if (layer.name === MANAGED_SELECTION_OUTLINE_LAYER_NAME) return true;
  if (
    className === 'SceneSelectionHighlightLayer'
    || className === 'SelectionOutlineLayer'
  ) {
    return true;
  }
  if (typeof layer.getEffectName === 'function' && layer.getEffectName() === 'SelectionOutlineLayer') {
    return true;
  }
  return false;
}

function isSelectionOutlineLayerActive(layer: EffectLayerLike): boolean {
  if (typeof layer.getTrackedSelectionMeshes === 'function') {
    return layer.getTrackedSelectionMeshes().size > 0;
  }
  if (typeof layer.shouldRender === 'function') {
    return Boolean(layer.shouldRender());
  }
  return false;
}

function describeEffectLayer(layer: EffectLayerLike, index: number): string {
  const className = readEffectLayerClassName(layer);
  const name = typeof layer.name === 'string' && layer.name.trim() ? layer.name.trim() : '';
  if (className && name && className !== name) return `${className}(${name})`;
  return className || name || `unknownEffectLayer#${index}`;
}

function classifySceneEffectLayers(scene: Scene): EffectLayerClassification {
  const effectLayers = (scene as unknown as { effectLayers?: readonly EffectLayerLike[] }).effectLayers;
  if (!effectLayers || effectLayers.length === 0) {
    return {
      managedSelectionOutlineLayers: [],
      managedSelectionOutlineNames: [],
      selectionOutlineActive: false,
      blockingLayerNames: [],
    };
  }
  const managedSelectionOutlineLayers: EffectLayerLike[] = [];
  const managedSelectionOutlineNames: string[] = [];
  const blockingLayerNames: string[] = [];
  let selectionOutlineActive = false;

  for (let i = 0; i < effectLayers.length; i += 1) {
    const layer = effectLayers[i];
    if (isManagedSelectionOutlineLayer(layer)) {
      managedSelectionOutlineLayers.push(layer);
      managedSelectionOutlineNames.push(describeEffectLayer(layer, i));
      if (isSelectionOutlineLayerActive(layer)) {
        selectionOutlineActive = true;
      }
    } else {
      blockingLayerNames.push(describeEffectLayer(layer, i));
    }
  }

  return {
    managedSelectionOutlineLayers,
    managedSelectionOutlineNames,
    selectionOutlineActive,
    blockingLayerNames,
  };
}

type FrameGraphBundle = {
  FrameGraph: typeof import('@babylonjs/core/FrameGraph/frameGraph.js').FrameGraph;
  backbufferColorTextureHandle: typeof import('@babylonjs/core/FrameGraph/frameGraphTypes.js').backbufferColorTextureHandle;
  backbufferDepthStencilTextureHandle: typeof import('@babylonjs/core/FrameGraph/frameGraphTypes.js').backbufferDepthStencilTextureHandle;
  FrameGraphClearTextureTask: typeof import('@babylonjs/core/FrameGraph/Tasks/Texture/clearTextureTask.js').FrameGraphClearTextureTask;
  FrameGraphObjectRendererTask: typeof import('@babylonjs/core/FrameGraph/Tasks/Rendering/objectRendererTask.js').FrameGraphObjectRendererTask;
};

let frameGraphBundlePromise: Promise<FrameGraphBundle> | null = null;

/** 按需动态加载 Babylon FrameGraph 核心与任务模块，严禁打入首屏主包。 */
function loadFrameGraphBundle(): Promise<FrameGraphBundle> {
  return (frameGraphBundlePromise ??= Promise.all([
    import('@babylonjs/core/FrameGraph/frameGraph.js'),
    import('@babylonjs/core/FrameGraph/frameGraphTypes.js'),
    import('@babylonjs/core/FrameGraph/Tasks/Texture/clearTextureTask.js'),
    import('@babylonjs/core/FrameGraph/Tasks/Rendering/objectRendererTask.js'),
  ]).then(([fg, types, clearTask, objectTask]) => ({
    FrameGraph: fg.FrameGraph,
    backbufferColorTextureHandle: types.backbufferColorTextureHandle,
    backbufferDepthStencilTextureHandle: types.backbufferDepthStencilTextureHandle,
    FrameGraphClearTextureTask: clearTask.FrameGraphClearTextureTask,
    FrameGraphObjectRendererTask: objectTask.FrameGraphObjectRendererTask,
  })));
}

/**
 * 实验性 FrameGraph 现代渲染管线控制器（默认关闭，不写入场景文件）。
 * 精准区分受管 SelectionOutlineLayer 与阻断型传统特效层，显式维护 cameraToUseForPointers 防拾取断链，
 * 并在停用/销毁时 100% 恢复原渲染循环与指针相机状态。
 */
export class SceneFrameGraphController {
  private frameGraph: FrameGraph | null = null;
  private mainObjectTask: FrameGraphObjectRendererTask | null = null;
  private activeCameraObserver: Observer<Scene> | null = null;
  private savedCameraToUseForPointers: Camera | null = null;
  private hasSavedCameraToUseForPointers = false;
  private pointerCameraBound = false;
  private selectionOutlineManaged = false;
  private managedSelectionOutlineNames: string[] = [];
  private enabled = false;
  private active = false;
  private lastReasons: string[] = [];
  private generation = 0;
  private disposed = false;

  constructor(private readonly scene: Scene) {}

  /** 评估当前场景是否满足实验性 FrameGraph 切换前提。 */
  evaluateCompatibility(
    options: FrameGraphCompatibilityOptions = {},
  ): FrameGraphCompatibilityReport {
    const allowSelectionOutline = options.allowSelectionOutlineCompatibility ?? true;
    const allowWhenSelectionActive = options.allowWhenSelectionActive ?? true;
    const reasons: string[] = [];
    if (!this.scene.activeCamera) {
      reasons.push('场景缺少活动相机（activeCamera）。');
    }
    if (this.scene.customRenderFunction) {
      reasons.push('场景存在自定义 render 函数（customRenderFunction）。');
    }
    if ((this.scene.postProcesses?.length ?? 0) > 0) {
      reasons.push('场景存在传统后处理（scene.postProcesses）。');
    }
    const pipelineManager = this.scene.postProcessRenderPipelineManager as {
      supportedPipelines?: readonly unknown[];
    } | null | undefined;
    if ((pipelineManager?.supportedPipelines?.length ?? 0) > 0) {
      reasons.push('场景存在传统后处理管线（postProcessRenderPipelineManager）。');
    }

    const layerInfo = classifySceneEffectLayers(this.scene);
    let selectionOutlineCompatibilityMode: 'none' | 'managed-passthrough' | 'blocked' = 'none';

    if (layerInfo.blockingLayerNames.length > 0) {
      reasons.push(
        `场景存在阻断型传统效果层（effectLayers：${layerInfo.blockingLayerNames.join(', ')}）。`,
      );
    }

    if (layerInfo.managedSelectionOutlineLayers.length > 0) {
      if (!allowSelectionOutline) {
        selectionOutlineCompatibilityMode = 'blocked';
        reasons.push(
          `已禁用 SelectionOutlineLayer 兼容托管（effectLayers：${layerInfo.managedSelectionOutlineNames.join(', ')}）。`,
        );
      } else if (layerInfo.selectionOutlineActive && !allowWhenSelectionActive) {
        selectionOutlineCompatibilityMode = 'blocked';
        reasons.push(
          '受管 SelectionOutlineLayer 当前存在活跃选中高亮，已按策略暂缓切换 FrameGraph（effectLayers）。',
        );
      } else {
        selectionOutlineCompatibilityMode = 'managed-passthrough';
      }
    }

    return {
      compatible: reasons.length === 0,
      reasons,
      managedSelectionOutlineCount: layerInfo.managedSelectionOutlineLayers.length,
      selectionOutlineActive: layerInfo.selectionOutlineActive,
      blockingEffectLayerNames: [...layerInfo.blockingLayerNames],
      selectionOutlineCompatibilityMode,
    };
  }

  /** 按需构建并挂载 FrameGraph；默认遇到兼容阻断时不强行接管。 */
  async activate(options?: SceneFrameGraphActivateOptions): Promise<{
    active: boolean;
    reasons: string[];
  }> {
    if (this.disposed || this.scene.isDisposed) {
      return { active: false, reasons: ['场景或控制器已释放。'] };
    }
    this.enabled = true;
    const token = ++this.generation;
    const compatibility = this.evaluateCompatibility(options);
    const layerInfo = classifySceneEffectLayers(this.scene);
    this.lastReasons = [...compatibility.reasons];

    if (!compatibility.compatible && !options?.force) {
      return { active: false, reasons: [...compatibility.reasons] };
    }
    if (!this.scene.activeCamera) {
      return { active: false, reasons: ['场景缺少活动相机（activeCamera）。'] };
    }

    const bundle = await loadFrameGraphBundle();
    if (this.disposed || this.scene.isDisposed || token !== this.generation || !this.enabled) {
      return { active: false, reasons: ['激活操作已取消。'] };
    }

    this.detachAndDisposeGraph();
    const frameGraph = new bundle.FrameGraph(this.scene);
    let objectTask: FrameGraphObjectRendererTask;
    try {
      const clearTask = new bundle.FrameGraphClearTextureTask('zendingClear', frameGraph);
      clearTask.targetTexture = bundle.backbufferColorTextureHandle;
      clearTask.depthTexture = bundle.backbufferDepthStencilTextureHandle;
      clearTask.clearColor = true;
      clearTask.clearDepth = true;
      clearTask.color = this.scene.clearColor.clone();

      objectTask = new bundle.FrameGraphObjectRendererTask(
        'zendingMainObjects',
        frameGraph,
        this.scene,
      );
      objectTask.targetTexture = clearTask.outputTexture;
      objectTask.depthTexture = clearTask.outputDepthTexture;
      objectTask.camera = this.scene.activeCamera;
      objectTask.objectList = {
        meshes: this.scene.meshes,
        particleSystems: this.scene.particleSystems,
      };
      objectTask.isMainObjectRenderer = true;

      frameGraph.addTask(clearTask);
      frameGraph.addTask(objectTask);

      await frameGraph.buildAsync(options?.waitForReadiness ?? false);
    } catch (error) {
      try { frameGraph.dispose(); } catch { /* 构建失败的残留图按最佳努力释放 */ }
      this.frameGraph = null;
      this.mainObjectTask = null;
      this.active = false;
      const detail = error instanceof Error ? error.message : String(error);
      this.lastReasons = [...compatibility.reasons, `FrameGraph 构建失败：${detail}`];
      return { active: false, reasons: [...this.lastReasons] };
    }

    if (this.disposed || this.scene.isDisposed || token !== this.generation || !this.enabled) {
      frameGraph.dispose();
      return { active: false, reasons: ['激活操作已取消。'] };
    }

    // 显式保存并绑定 cameraToUseForPointers，防止接管渲染循环后鼠标拾取断链。
    if (!this.hasSavedCameraToUseForPointers) {
      this.savedCameraToUseForPointers = this.scene.cameraToUseForPointers;
      this.hasSavedCameraToUseForPointers = true;
    }
    this.scene.cameraToUseForPointers = this.scene.activeCamera;
    this.pointerCameraBound = this.scene.activeCamera !== null;

    this.selectionOutlineManaged = layerInfo.managedSelectionOutlineLayers.length > 0;
    this.managedSelectionOutlineNames = [...layerInfo.managedSelectionOutlineNames];

    this.frameGraph = frameGraph;
    this.mainObjectTask = objectTask;
    this.scene.frameGraph = frameGraph;
    this.active = true;
    this.attachActiveCameraObserver();
    return { active: true, reasons: [...compatibility.reasons] };
  }

  /** 安全停用并卸载 FrameGraph，100% 恢复 scene.frameGraph 与 cameraToUseForPointers。 */
  disable(): void {
    this.enabled = false;
    this.generation += 1;
    this.detachAndDisposeGraph();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.disable();
  }

  getMetrics(): Readonly<SceneFrameGraphMetrics> {
    return Object.freeze({
      enabled: this.enabled,
      active: this.active,
      taskCount: this.frameGraph?.tasks.length ?? 0,
      lastReasons: [...this.lastReasons],
      selectionOutlineManaged: this.selectionOutlineManaged,
      managedSelectionOutlineNames: [...this.managedSelectionOutlineNames],
      pointerCameraBound: this.pointerCameraBound,
    });
  }

  private attachActiveCameraObserver(): void {
    if (this.activeCameraObserver) return;
    this.activeCameraObserver = this.scene.onActiveCameraChanged.add(() => {
      if (!this.active || !this.scene.activeCamera) return;
      this.scene.cameraToUseForPointers = this.scene.activeCamera;
      this.pointerCameraBound = true;
      if (this.mainObjectTask) {
        this.mainObjectTask.camera = this.scene.activeCamera;
      }
    });
  }

  private detachAndDisposeGraph(): void {
    if (this.activeCameraObserver) {
      this.scene.onActiveCameraChanged.remove(this.activeCameraObserver);
      this.activeCameraObserver = null;
    }
    const graph = this.frameGraph;
    this.frameGraph = null;
    this.mainObjectTask = null;
    if (graph && this.scene.frameGraph === graph) {
      this.scene.frameGraph = null;
    }
    graph?.dispose();
    if (this.hasSavedCameraToUseForPointers && !this.scene.isDisposed) {
      this.scene.cameraToUseForPointers = this.savedCameraToUseForPointers;
    }
    this.savedCameraToUseForPointers = null;
    this.hasSavedCameraToUseForPointers = false;
    this.pointerCameraBound = false;
    this.selectionOutlineManaged = false;
    this.managedSelectionOutlineNames = [];
    this.active = false;
  }
}
