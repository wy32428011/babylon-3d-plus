import type { Scene } from '@babylonjs/core/scene.js';
import type { VramBudgetLedger } from '../assets/vramBudgetLedger';
import type {
  MotionMatrixWorkerMetrics,
  MotionMatrixWorkerPipeline,
  MotionMatrixWorkerPipelineOptions,
} from './motion/MotionMatrixWorkerPipeline';
import type {
  OptionalDistanceLodController,
  OptionalDistanceLodMetrics,
} from './OptionalDistanceLodController';
import type {
  SpatialGrid2DAndPvsController,
  SpatialGrid2DAndPvsMetrics,
  SpatialGrid2DAndPvsOptions,
} from './spatial/SpatialGrid2DAndPvsController';
import type {
  ExternalTileset3DController,
  ExternalTileset3DMetrics,
  ExternalTileset3DOptions,
} from './streaming/ExternalTileset3DController';
import type {
  SpatialChunkStreamingController,
  SpatialChunkStreamingControllerOptions,
  SpatialChunkStreamingMetrics,
} from './streaming/SpatialChunkStreamingController';

export type SceneP2OptimizationMetrics = {
  loaded: boolean;
  spatialGridPvs: SpatialGrid2DAndPvsMetrics | null;
  chunkStreaming: SpatialChunkStreamingMetrics | null;
  motionMatrixWorker: MotionMatrixWorkerMetrics | null;
  externalTileset3D: ExternalTileset3DMetrics | null;
  optionalDistanceLod: OptionalDistanceLodMetrics | null;
};

/**
 * P2 大场景优化按需统一桥接器。
 *
 * 严格约束：
 * - 本模块自身由 `SceneRuntime.ensureP2Optimizations()` 通过动态 `import()` 按需加载，0 字节进入 Viewer 首屏主包；
 * - 本模块内部所有 P2 子控制器（P2-1 / P2-2 / P2-3 / P2-5 / P2-6B）同样全部通过动态 `import()` 按需独立加载；
 * - 所有子能力严格默认关闭、不写入 `.scene.json`，并在 `dispose()` 时安全隔离释放。
 */
export class SceneP2OptimizationsBridge {
  private readonly scene: Scene;
  private readonly vramBudgetLedger?: VramBudgetLedger;
  private disposed = false;

  private spatialGridPvs: SpatialGrid2DAndPvsController | null = null;
  private spatialGridPvsPromise: Promise<SpatialGrid2DAndPvsController | null> | null = null;

  private chunkStreaming: SpatialChunkStreamingController | null = null;
  private chunkStreamingPromise: Promise<SpatialChunkStreamingController | null> | null = null;

  private motionMatrixWorker: MotionMatrixWorkerPipeline | null = null;
  private motionMatrixWorkerPromise: Promise<MotionMatrixWorkerPipeline | null> | null = null;

  private externalTileset3D: ExternalTileset3DController | null = null;
  private externalTileset3DPromise: Promise<ExternalTileset3DController | null> | null = null;

  private optionalDistanceLod: OptionalDistanceLodController | null = null;
  private optionalDistanceLodPromise: Promise<OptionalDistanceLodController | null> | null = null;

  constructor(scene: Scene, vramBudgetLedger?: VramBudgetLedger) {
    this.scene = scene;
    this.vramBudgetLedger = vramBudgetLedger;
  }

  isDisposed(): boolean {
    return this.disposed;
  }

  getVramBudgetLedger(): VramBudgetLedger | undefined {
    return this.vramBudgetLedger;
  }

  /** 按需动态加载 P2-1：扁平厂房 2D 均匀空间网格与车间 PVS/Portal 剔除控制器。 */
  ensureSpatialGridPvs(
    options?: SpatialGrid2DAndPvsOptions,
  ): Promise<SpatialGrid2DAndPvsController | null> {
    if (this.disposed) return Promise.resolve(null);
    if (this.spatialGridPvs) return Promise.resolve(this.spatialGridPvs);
    if (!this.spatialGridPvsPromise) {
      this.spatialGridPvsPromise = import('./spatial/SpatialGrid2DAndPvsController')
        .then(({ SpatialGrid2DAndPvsController: Controller }) => {
          if (this.disposed) return null;
          if (!this.spatialGridPvs) {
            this.spatialGridPvs = new Controller(this.scene, options);
          }
          return this.spatialGridPvs;
        })
        .catch((error) => {
          this.spatialGridPvsPromise = null;
          throw error;
        });
    }
    return this.spatialGridPvsPromise;
  }

  getSpatialGridPvs(): SpatialGrid2DAndPvsController | null {
    return this.spatialGridPvs;
  }

  /** 按需动态加载 P2-2：外部空间分块流式加载与 AssetContainer L1/L2 状态机控制器。 */
  ensureChunkStreaming(
    options?: SpatialChunkStreamingControllerOptions,
  ): Promise<SpatialChunkStreamingController | null> {
    if (this.disposed) return Promise.resolve(null);
    if (this.chunkStreaming) return Promise.resolve(this.chunkStreaming);
    if (!this.chunkStreamingPromise) {
      this.chunkStreamingPromise = import('./streaming/SpatialChunkStreamingController')
        .then(({ SpatialChunkStreamingController: Controller }) => {
          if (this.disposed) return null;
          if (!this.chunkStreaming) {
            const mergedOptions: SpatialChunkStreamingControllerOptions = {
              vramLedger: this.vramBudgetLedger ?? null,
              ...options,
            };
            this.chunkStreaming = new Controller(this.scene, mergedOptions);
          }
          return this.chunkStreaming;
        })
        .catch((error) => {
          this.chunkStreamingPromise = null;
          throw error;
        });
    }
    return this.chunkStreamingPromise;
  }

  getChunkStreaming(): SpatialChunkStreamingController | null {
    return this.chunkStreaming;
  }

  /** 按需动态加载 P2-3：Transferable Float32Array 乒乓双缓冲 Web Worker 轨迹矩阵管线。 */
  ensureMotionMatrixWorker(
    options?: MotionMatrixWorkerPipelineOptions,
  ): Promise<MotionMatrixWorkerPipeline | null> {
    if (this.disposed) return Promise.resolve(null);
    if (this.motionMatrixWorker) return Promise.resolve(this.motionMatrixWorker);
    if (!this.motionMatrixWorkerPromise) {
      this.motionMatrixWorkerPromise = import('./motion/MotionMatrixWorkerPipeline')
        .then(({ MotionMatrixWorkerPipeline: Pipeline }) => {
          if (this.disposed) return null;
          if (!this.motionMatrixWorker) {
            this.motionMatrixWorker = new Pipeline(options);
          }
          return this.motionMatrixWorker;
        })
        .catch((error) => {
          this.motionMatrixWorkerPromise = null;
          throw error;
        });
    }
    return this.motionMatrixWorkerPromise;
  }

  getMotionMatrixWorker(): MotionMatrixWorkerPipeline | null {
    return this.motionMatrixWorker;
  }

  /** 按需动态加载 P2-5：OGC 3D Tiles 1.1 左手系隔离流式加载控制器。 */
  ensureExternalTileset3D(
    options?: ExternalTileset3DOptions,
  ): Promise<ExternalTileset3DController | null> {
    if (this.disposed) return Promise.resolve(null);
    if (this.externalTileset3D) return Promise.resolve(this.externalTileset3D);
    if (!this.externalTileset3DPromise) {
      this.externalTileset3DPromise = import('./streaming/ExternalTileset3DController')
        .then(({ ExternalTileset3DController: Controller }) => {
          if (this.disposed) return null;
          if (!this.externalTileset3D) {
            this.externalTileset3D = new Controller(this.scene, options);
          }
          return this.externalTileset3D;
        })
        .catch((error) => {
          this.externalTileset3DPromise = null;
          throw error;
        });
    }
    return this.externalTileset3DPromise;
  }

  getExternalTileset3D(): ExternalTileset3DController | null {
    return this.externalTileset3D;
  }

  /** 按需动态加载 P2-6B：默认严格关闭、须显式产品 opt-in 的远景原生 LOD 控制器。 */
  ensureOptionalDistanceLod(): Promise<OptionalDistanceLodController | null> {
    if (this.disposed) return Promise.resolve(null);
    if (this.optionalDistanceLod) return Promise.resolve(this.optionalDistanceLod);
    if (!this.optionalDistanceLodPromise) {
      this.optionalDistanceLodPromise = import('./OptionalDistanceLodController')
        .then(({ OptionalDistanceLodController: Controller }) => {
          if (this.disposed) return null;
          if (!this.optionalDistanceLod) {
            this.optionalDistanceLod = new Controller(this.scene);
          }
          return this.optionalDistanceLod;
        })
        .catch((error) => {
          this.optionalDistanceLodPromise = null;
          throw error;
        });
    }
    return this.optionalDistanceLodPromise;
  }

  getOptionalDistanceLod(): OptionalDistanceLodController | null {
    return this.optionalDistanceLod;
  }

  getMetrics(): SceneP2OptimizationMetrics {
    return {
      loaded: !this.disposed,
      spatialGridPvs: this.spatialGridPvs?.getMetrics() ?? null,
      chunkStreaming: this.chunkStreaming?.getMetrics() ?? null,
      motionMatrixWorker: this.motionMatrixWorker?.getMetrics() ?? null,
      externalTileset3D: this.externalTileset3D?.getMetrics() ?? null,
      optionalDistanceLod: this.optionalDistanceLod?.getMetrics() ?? null,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.spatialGridPvsPromise = null;
    this.chunkStreamingPromise = null;
    this.motionMatrixWorkerPromise = null;
    this.externalTileset3DPromise = null;
    this.optionalDistanceLodPromise = null;

    const disposables: Array<{ dispose: () => void } | null> = [
      this.spatialGridPvs,
      this.chunkStreaming,
      this.motionMatrixWorker,
      this.externalTileset3D,
      this.optionalDistanceLod,
    ];
    this.spatialGridPvs = null;
    this.chunkStreaming = null;
    this.motionMatrixWorker = null;
    this.externalTileset3D = null;
    this.optionalDistanceLod = null;

    for (const target of disposables) {
      if (!target) continue;
      try {
        target.dispose();
      } catch {
        // 单个 P2 子模块清理异常不应阻断其余控制器释放。
      }
    }
  }
}

export default SceneP2OptimizationsBridge;
