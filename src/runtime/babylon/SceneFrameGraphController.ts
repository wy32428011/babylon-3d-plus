import type { FrameGraph } from '@babylonjs/core/FrameGraph/frameGraph.js';
import type { Scene } from '@babylonjs/core/scene.js';

export type FrameGraphCompatibilityReport = {
  readonly compatible: boolean;
  readonly reasons: readonly string[];
};

export type SceneFrameGraphMetrics = {
  readonly enabled: boolean;
  readonly active: boolean;
  readonly taskCount: number;
  readonly lastReasons: readonly string[];
};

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
 * 通过兼容门禁检查 legacy 后处理、效果层与自定义渲染入口，并支持安全卸载还原 scene.frameGraph。
 */
export class SceneFrameGraphController {
  private frameGraph: FrameGraph | null = null;
  private enabled = false;
  private active = false;
  private lastReasons: string[] = [];
  private generation = 0;
  private disposed = false;

  constructor(private readonly scene: Scene) {}

  /** 评估当前场景是否满足实验性 FrameGraph 切换前提。 */
  evaluateCompatibility(): FrameGraphCompatibilityReport {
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
    const effectLayers = (this.scene as unknown as { effectLayers?: readonly unknown[] }).effectLayers;
    if ((effectLayers?.length ?? 0) > 0) {
      reasons.push('场景存在传统效果层（effectLayers，如选区描边或辉光）。');
    }
    return {
      compatible: reasons.length === 0,
      reasons,
    };
  }

  /** 按需构建并挂载 FrameGraph；默认遇到兼容阻断时不强行接管。 */
  async activate(options?: { force?: boolean; waitForReadiness?: boolean }): Promise<{
    active: boolean;
    reasons: string[];
  }> {
    if (this.disposed || this.scene.isDisposed) {
      return { active: false, reasons: ['场景或控制器已释放。'] };
    }
    this.enabled = true;
    const token = ++this.generation;
    const compatibility = this.evaluateCompatibility();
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
    try {
      const clearTask = new bundle.FrameGraphClearTextureTask('zendingClear', frameGraph);
      clearTask.targetTexture = bundle.backbufferColorTextureHandle;
      clearTask.depthTexture = bundle.backbufferDepthStencilTextureHandle;
      clearTask.clearColor = true;
      clearTask.clearDepth = true;
      clearTask.color = this.scene.clearColor.clone();

      const objectTask = new bundle.FrameGraphObjectRendererTask(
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
      this.active = false;
      const detail = error instanceof Error ? error.message : String(error);
      this.lastReasons = [...compatibility.reasons, `FrameGraph 构建失败：${detail}`];
      return { active: false, reasons: [...this.lastReasons] };
    }

    if (this.disposed || this.scene.isDisposed || token !== this.generation || !this.enabled) {
      frameGraph.dispose();
      return { active: false, reasons: ['激活操作已取消。'] };
    }

    this.frameGraph = frameGraph;
    this.scene.frameGraph = frameGraph;
    this.active = true;
    return { active: true, reasons: [...compatibility.reasons] };
  }

  /** 安全停用并卸载 FrameGraph，恢复 scene.frameGraph 为 null。 */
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
    });
  }

  private detachAndDisposeGraph(): void {
    const graph = this.frameGraph;
    this.frameGraph = null;
    if (graph && this.scene.frameGraph === graph) {
      this.scene.frameGraph = null;
    }
    graph?.dispose();
    this.active = false;
  }
}
