import { resolveBabylonScriptRuntimeNamespace, type BabylonScriptRuntimeNamespace } from './babylonScriptRuntimeNamespace.js';
import {
  digestModelScriptText,
  normalizePrecompiledModelScript,
  prepareModelScriptCompilation,
  MODEL_SCRIPT_CACHE_MAX_BYTES,
  type PrecompiledModelScript,
} from '../../../electron/shared/modelScriptCompilation.js';
import { fetchRuntimeAsset, getPublishedAssetCache } from '../assets/runtimeAssetFetch';
import { MultiMaterial } from '@babylonjs/core/Materials/multiMaterial.js';
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { Scene } from '@babylonjs/core/scene.js';
import type { TransformNode } from '@babylonjs/core';
import type * as TypeScriptModule from 'typescript';
import type { ModelAssetComponent, ModelScriptAsset } from '../../editor/model/components';
import type { ModelParameterDefinition, ModelParameterValue, ModelParameterValues } from '../../editor/model/modelParameters';
import { resolveModelTextureAssetUrl } from '../assets/modelTextureAssetUrl';
import { resolveRuntimeAssetUrl } from '../assets/editorAssetUrl';
import { readUtf8ResponseText } from '../../shared/text/strictUtf8';
import { modelInitializationScheduler } from './modelInitializationScheduler';
import { withNewMaterialDirtyGuard } from './withNewMaterialDirtyGuard';
import type { LedScreenController } from './led/LedDisplayRuntime';

type ExternalModelScriptInstance = {
  onStart?: () => void;
  onUpdate?: () => void;
  onStop?: () => void;
  [key: string]: unknown;
};

/** 外置模型脚本运行模式，编辑态只响应参数，运行态可读取遥测快照。 */
export type ExternalModelScriptRuntimeMode = 'edit' | 'runtime';

export type ExternalModelScriptInitializationTiming = {
  stage: 'scriptConstructor' | 'scriptOnStart';
  scriptAsset: ModelScriptAsset;
  className: string;
  /** 同步调用区间；onStart 为一次可选分派，包含 getter/错误处理，不等待返回的 Promise。 */
  durationMs: number;
  failed: boolean;
};
type InitializationContext = { scriptAsset: ModelScriptAsset; className: string };
type ExternalModelScriptRuntimeOptions = {
  /** 仅来源容器认证后注入；摘要必须在执行脚本模块之前核对。 */
  expectedScriptHashes?: Readonly<Record<string, string>>;
  /** 阵列 LED 运行时独立文字代理，跳过 Box009 几何检查与 shared-geometry 告警退避。 */
  ledOverlayProxy?: boolean;
  /** 宿主确认仍处于加载准备蒙版期间时返回 true，供默认关闭的准备期材质脏检查保护使用。 */
  isScenePreparing?: () => boolean;
  onInitializationTiming?: (timing: ExternalModelScriptInitializationTiming) => void;
  /** 同步真实边界观察；返回的结束回调不等待脚本 Promise，也不改变旧计时回调。 */
  onInitializationStageStart?: (stage: ExternalModelScriptInitializationTiming['stage'], context: InitializationContext) => ((failed: boolean) => void) | undefined;
};

/** 注入到外置模型脚本实例的只读遥测快照，避免脚本直接依赖 MQTT store。 */
export type ExternalModelScriptTelemetrySnapshot = {
  deviceType: string;
  assetCode: string;
  faulted: boolean;
  fields: Record<string, unknown>;
};

/** 外置模型脚本运行时上下文，SceneRuntime 负责按预览生命周期更新。 */
export type ExternalModelScriptRuntimeContext = {
  mode: ExternalModelScriptRuntimeMode;
  telemetry: ExternalModelScriptTelemetrySnapshot | null;
};

type ExternalModelScriptClass = new (node: TransformNode) => ExternalModelScriptInstance;

type CompiledExternalModelScript = {
  classes: Record<string, ExternalModelScriptClass | undefined>;
  dataDriven?: unknown;
  initializationError?: string;
};

const DEFAULT_RUNTIME_CLASS_NAMES = [
  'default',
  'ParametricModelRuntimeComponent',
  'ModelRuntimeComponent',
  'RuntimeComponent',
];
const sourceHashRequests = new Map<string, Promise<string>>();
const compiledScriptCache = new Map<string, CompiledExternalModelScript>();
const scriptTextRequests = new Map<string, Promise<string>>();
const precompiledScriptRequests = new Map<string, Promise<unknown>>();
const compiledScriptRequests = new Map<string, Promise<CompiledExternalModelScript>>();
const scriptLoadDiagnostics = { readRequests: 0, sharedReads: 0, sharedPrecompiledReads: 0, compileRequests: 0, sharedCompiles: 0,
  precompiledHits: 0, singleRequestPrecompiledHits: 0, compilerFallbacks: 0, compiledCacheHits: 0, compileElapsedMs: 0,
  initializationCount: 0, initializationQueueMs: 0, initializationMs: 0, maxInitializationMs: 0,
  cancelledInitializations: 0, diagnosticFailures: 0 };
let scriptStartMaterialDirtyGuardEnabled = false;
let scriptStartGuardedStarts = 0;
let scriptStartFlushedMaterialCount = 0;
let scriptStartSkippedGuardStarts = 0;
const sceneMaterialDirtyGuardOverrides = new WeakMap<object, boolean>();

/** 控制准备期内单脚本构造/onStart 是否启用同步材质脏检查保护（默认关闭）。 */
export function setScriptStartMaterialDirtyGuardEnabled(enabled: boolean): void {
  scriptStartMaterialDirtyGuardEnabled = Boolean(enabled);
}

/** 读取准备期单脚本材质脏检查保护开关状态。 */
export function isScriptStartMaterialDirtyGuardEnabled(): boolean {
  return scriptStartMaterialDirtyGuardEnabled;
}

/** 为指定 Scene 实例设置或清除准备期材质脏检查保护覆盖，隔离多场景及 A/B 对照。 */
export function setSceneScriptStartMaterialDirtyGuardEnabled(
  scene: object | null | undefined,
  enabled: boolean | null,
): void {
  if (!scene || typeof scene !== 'object') return;
  if (enabled === null) {
    sceneMaterialDirtyGuardOverrides.delete(scene);
    return;
  }
  sceneMaterialDirtyGuardOverrides.set(scene, Boolean(enabled));
}

/** 查询指定 Scene 当前生效的准备期材质脏检查保护开关状态（无场景覆盖时回退模块全局开关）。 */
export function isSceneScriptStartMaterialDirtyGuardEnabled(
  scene?: object | null,
): boolean {
  if (scene && typeof scene === 'object') {
    const override = sceneMaterialDirtyGuardOverrides.get(scene);
    if (override !== undefined) return override;
  }
  return scriptStartMaterialDirtyGuardEnabled;
}

/** 读取准备期单脚本材质脏检查保护累计指标。 */
export function getScriptStartMaterialDirtyGuardMetrics(scene?: object | null): Readonly<{
  enabled: boolean;
  guardedStarts: number;
  flushedMaterialCount: number;
  skippedStarts: number;
}> {
  return Object.freeze({
    enabled: isSceneScriptStartMaterialDirtyGuardEnabled(scene),
    guardedStarts: scriptStartGuardedStarts,
    flushedMaterialCount: scriptStartFlushedMaterialCount,
    skippedStarts: scriptStartSkippedGuardStarts,
  });
}

function collectNodeMaterials(node: TransformNode): Set<unknown> {
  const materials = new Set<unknown>();
  const addMaterial = (material: unknown): void => {
    if (!material || typeof material !== 'object' || materials.has(material)) return;
    materials.add(material);
    const subMaterials = (material as { subMaterials?: unknown[] }).subMaterials;
    if (Array.isArray(subMaterials)) {
      for (const sub of subMaterials) addMaterial(sub);
    }
  };
  if (typeof (node as { material?: unknown })?.material === 'object') {
    addMaterial((node as { material?: unknown }).material);
  }
  const childMeshes = typeof node?.getChildMeshes === 'function' ? node.getChildMeshes(false) : [];
  for (const mesh of childMeshes) {
    addMaterial((mesh as { material?: unknown }).material);
  }
  return materials;
}

function isUntamperedNativeMaterial(material: unknown): boolean {
  if (!material || typeof material !== 'object') return false;
  if (Object.hasOwn(material, 'clone') || Object.hasOwn(material, 'markDirty')) return false;
  const descriptors = Object.getOwnPropertyDescriptors(material);
  for (const descriptor of Object.values(descriptors)) {
    if (!('value' in descriptor)) return false;
  }
  const prototype = Object.getPrototypeOf(material);
  const hasNativeConstructors =
    typeof PBRMaterial === 'function'
    && typeof StandardMaterial === 'function'
    && typeof MultiMaterial === 'function';
  if (!hasNativeConstructors) return true;
  return (
    prototype === PBRMaterial.prototype
    || prototype === StandardMaterial.prototype
    || prototype === MultiMaterial.prototype
  );
}

/** 仅在原生场景、无外层嵌套阻断、无新建材质/纹理监听且宿主未挂载定制材质时允许准备期脏检查保护。 */
function canGuardScriptStartMaterials(node: TransformNode, scene: Scene): boolean {
  if (
    !scene
    || typeof scene._forceBlockMaterialDirtyMechanism !== 'function'
    || typeof scene.blockMaterialDirtyMechanism !== 'boolean'
    || !Array.isArray(scene.materials)
  ) {
    return false;
  }
  if (scene.blockMaterialDirtyMechanism) return false;
  if (typeof Scene === 'function' && scene instanceof Scene) {
    if (
      Object.hasOwn(scene, 'blockMaterialDirtyMechanism')
      || Object.hasOwn(scene, '_forceBlockMaterialDirtyMechanism')
    ) {
      return false;
    }
    if (
      scene.onNewMaterialAddedObservable?.hasObservers?.()
      || scene.onNewTextureAddedObservable?.hasObservers?.()
    ) {
      return false;
    }
  }
  for (const material of collectNodeMaterials(node)) {
    if (!isUntamperedNativeMaterial(material)) return false;
  }
  return true;
}
let typescriptModulePromise: Promise<typeof TypeScriptModule> | null = null;
let ledDisplayRuntimeModulePromise: Promise<typeof import('./led/LedDisplayRuntime')> | null = null;

function loadLedDisplayRuntimeModule(): Promise<typeof import('./led/LedDisplayRuntime')> {
  return (ledDisplayRuntimeModulePromise ??= import('./led/LedDisplayRuntime'));
}

function isLedScriptCandidate(modelAsset: ModelAssetComponent, dataDriven: unknown): boolean {
  const assetDevType = (
    modelAsset.dataDrivenConfig?.device?.devType ??
    modelAsset.deviceType ??
    ''
  )
    .trim()
    .toLowerCase();
  if (assetDevType === 'led') return true;
  if (isPlainObject(dataDriven) && isPlainObject(dataDriven.device)) {
    const scriptDevType = dataDriven.device.devType;
    return typeof scriptDevType === 'string' && scriptDevType.trim().toLowerCase() === 'led';
  }
  return false;
}

/** 只读 renderer 会话计数；编译耗时包含首次等待 TypeScript 模块的时间。 */
export function getExternalModelScriptLoadDiagnostics() {
  return Object.freeze({ scope: 'renderer-session' as const, ...scriptLoadDiagnostics,
    pendingReads: scriptTextRequests.size, pendingCompiles: compiledScriptRequests.size,
    cachedCompiles: compiledScriptCache.size });
}

/** 管理单个导入模型上的外置参数化脚本生命周期。 */
export class ExternalModelScriptRuntime {
  private readonly instances: ExternalModelScriptInstance[] = [];
  private readonly ledControllers: LedScreenController[] = [];
  private ledDisplaySuspended = false;
  private readonly dataDrivenConfigs: unknown[] = [];
  private parameterValues: ModelParameterValues = {};
  private assetCode: string;
  private runtimeContext: ExternalModelScriptRuntimeContext = { mode: 'edit', telemetry: null };
  private disposed = false;
  private started = false;
  private initializationError: string | null = null;

  /** 创建本地可信模型脚本运行器。 */
  constructor(
    private readonly node: TransformNode,
    private readonly modelAsset: ModelAssetComponent,
    private readonly options: ExternalModelScriptRuntimeOptions = {},
  ) {
    this.assetCode = modelAsset.assetCode;
  }

  /** 加载、转译并启动模型包内的运行脚本。 */
  async start(): Promise<void> {
    if (this.started || this.disposed) return;
    this.started = true;

    for (const scriptAsset of this.modelAsset.scriptAssets ?? []) {
      await this.startScriptAsset(scriptAsset);
    }
  }

  /** 读取模型脚本导出的 dataDriven 配置，供遥测运行时按模型包声明查找运动节点。 */
  getDataDrivenConfigs(): readonly unknown[] {
    return this.dataDrivenConfigs;
  }

  /** 严格场景同步读取已被本地容错捕获的错误；同一脚本运行代次保留首次失败。 */
  getInitializationError(): string | null {
    return this.initializationError;
  }

  /** 将 Inspector 参数实时注入所有已启动脚本实例。 */
  updateParameterValues(values: ModelParameterValues | undefined): void {
    this.parameterValues = values ? { ...values } : {};
    for (const instance of this.instances) {
      this.assignParameterValues(instance);
    }
  }

  /** 将当前导入模型实例资产编号注入脚本实例，供动画数据按实例识别。 */
  updateAssetCode(assetCode: string): void {
    this.assetCode = assetCode;
    for (const instance of this.instances) {
      this.assignParameterValues(instance);
    }
  }

  /** 供遥测调度识别运行中由其他同步路径清空的上下文，避免缓存阻止恢复注入。 */
  hasRuntimeTelemetrySnapshot(): boolean {
    return this.runtimeContext.telemetry !== null;
  }

  /** 更新脚本运行时上下文，固定注入 runtimeMode 与 runtimeTelemetry 给所有实例。 */
  updateRuntimeContext(context: ExternalModelScriptRuntimeContext): void {
    this.runtimeContext = {
      mode: context.mode,
      telemetry: context.telemetry
        ? {
            deviceType: context.telemetry.deviceType,
            assetCode: context.telemetry.assetCode,
            faulted: context.telemetry.faulted,
            fields: { ...context.telemetry.fields },
          }
        : null,
    };
    for (const instance of this.instances) {
      this.assignParameterValues(instance);
      this.callLifecycle(instance, 'onUpdate');
    }
  }

  /** 触发脚本的增量刷新入口。 */
  update(): void {
    if (this.disposed) return;

    for (const instance of this.instances) {
      this.callLifecycle(instance, 'onUpdate');
    }
  }

  /** 挂起或恢复标准 LED 运行时屏幕资源（阵列宿主运行态由独立代理接管时释放图集）。 */
  setLedDisplaySuspended(suspended: boolean): void {
    this.ledDisplaySuspended = suspended;
    for (const controller of this.ledControllers) {
      controller.setSuspended(suspended);
    }
  }

  /** 停止脚本并恢复脚本自己维护的运行态资源。 */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    for (const instance of [...this.instances].reverse()) {
      this.callLifecycle(instance, 'onStop');
    }
    for (const controller of [...this.ledControllers].reverse()) {
      controller.dispose();
    }
    this.ledControllers.length = 0;
    this.instances.length = 0;
  }

  /** 启动单个 TypeScript 模型脚本中声明的运行组件。 */
  private async startScriptAsset(scriptAsset: ModelScriptAsset): Promise<void> {
    try {
      const expected = this.options.expectedScriptHashes;
      if (expected && !Object.hasOwn(expected, scriptAsset.name)) throw new Error(`只读模型声明缺少脚本：${scriptAsset.name}`);
      const compiledScript = await loadCompiledExternalModelScript(scriptAsset,
        this.modelAsset.sourceSnapshot?.contentSha256 ?? this.modelAsset.assetRevision, expected?.[scriptAsset.name]);
      if (this.disposed) return;
      this.initializationError ??= compiledScript.initializationError ?? null;
      if (compiledScript.dataDriven !== undefined) {
        this.dataDrivenConfigs.push(compiledScript.dataDriven);
      }

      const ledRuntimeModule = isLedScriptCandidate(this.modelAsset, compiledScript.dataDriven)
        ? await loadLedDisplayRuntimeModule()
        : null;
      if (this.disposed) return;

      const queuedAt = performance.now();
      await modelInitializationScheduler.run(() => {
        if (this.disposed) { scriptLoadDiagnostics.cancelledInitializations += 1; return; }
        const startedAt = performance.now();
        scriptLoadDiagnostics.initializationQueueMs += startedAt - queuedAt;
        try {
          for (const className of this.getRuntimeClassNamesForAsset(scriptAsset)) {
            const ScriptClass = compiledScript.classes[className];
            if (!ScriptClass) continue;

            const timingContext = { scriptAsset, className };
            const rawScene = typeof this.node?.getScene === 'function' ? this.node.getScene() : null;
            const guardEnabled = isSceneScriptStartMaterialDirtyGuardEnabled(rawScene);
            const scene = guardEnabled && this.options.isScenePreparing?.() === true ? rawScene : null;
            const shouldGuardDirty = Boolean(
              scene && canGuardScriptStartMaterials(this.node, scene),
            );
            if (scene && !shouldGuardDirty) {
              scriptStartSkippedGuardStarts += 1;
            }
            const runSingleClassStart = (): void => {
              const finishTrace = this.beginInitializationStage('scriptConstructor', timingContext);
              const constructorStartedAt = this.options.onInitializationTiming ? performance.now() : null;
              let instance: ExternalModelScriptInstance, failed = true;
              try {
                instance = new ScriptClass(this.node);
                failed = false;
              } finally {
                const endedAt = constructorStartedAt === null ? undefined : performance.now();
                finishTrace?.(failed);
                this.reportInitializationTiming('scriptConstructor', timingContext, constructorStartedAt, failed, endedAt);
              }
              const ledController = ledRuntimeModule?.attachOptimizedLedRuntime(
                instance,
                this.node,
                this.modelAsset,
                { overlayProxy: this.options.ledOverlayProxy },
              );
              if (ledController) {
                this.ledControllers.push(ledController);
                if (this.ledDisplaySuspended) ledController.setSuspended(true);
              }
              this.assignParameterValues(instance);
              this.instances.push(instance);
              this.callLifecycle(instance, 'onStart', timingContext);
            };
            if (shouldGuardDirty && scene) {
              const materialsBefore = new Set(scene.materials);
              const hostMaterialsBefore = collectNodeMaterials(this.node);
              try {
                withNewMaterialDirtyGuard(scene, () => {
                  runSingleClassStart();
                });
              } finally {
                scriptStartGuardedStarts += 1;
                const flushed = new Set<unknown>();
                const flushMaterial = (material: unknown): void => {
                  if (!material || flushed.has(material)) return;
                  flushed.add(material);
                  const candidate = material as {
                    isDisposed?: boolean;
                    markDirty?: (force?: boolean) => void;
                  };
                  if (candidate.isDisposed === true || typeof candidate.markDirty !== 'function') return;
                  try {
                    candidate.markDirty(true);
                    scriptStartFlushedMaterialCount += 1;
                  } catch (error) {
                    console.warn('[Babylon] 准备期脚本材质脏标记补发失败。', error);
                  }
                };
                for (const material of scene.materials) {
                  if (!materialsBefore.has(material)) flushMaterial(material);
                }
                for (const material of collectNodeMaterials(this.node)) {
                  if (scene.materials.includes(material as never)) flushMaterial(material);
                }
                for (const material of hostMaterialsBefore) {
                  if (scene.materials.includes(material as never)) flushMaterial(material);
                }
              }
            } else {
              runSingleClassStart();
            }
          }
        } finally {
          const elapsed = performance.now() - startedAt;
          scriptLoadDiagnostics.initializationCount += 1;
          scriptLoadDiagnostics.initializationMs += elapsed;
          scriptLoadDiagnostics.maxInitializationMs = Math.max(scriptLoadDiagnostics.maxInitializationMs, elapsed);
        }
      });
    } catch (error) {
      if (!this.disposed) {
        this.initializationError ??= `脚本 ${scriptAsset.name} 加载失败：${error instanceof Error ? error.message : String(error)}`;
      }
      console.warn(`模型脚本加载失败：${scriptAsset.name}`, error);
    }
  }

  /** 根据 meta.json 的 animationScripts 选择真正需要实例化的运行类。 */
  private getRuntimeClassNamesForAsset(scriptAsset: ModelScriptAsset): string[] {
    const names = new Set<string>();
    const metadata = Array.isArray(this.modelAsset.animationScriptMetadata)
      ? this.modelAsset.animationScriptMetadata
      : [];

    for (const item of metadata) {
      if (!isPlainObject(item) || typeof item.className !== 'string') continue;
      const scriptFilename = typeof item.scriptFilename === 'string' ? item.scriptFilename : '';
      if (!scriptFilename || scriptFilename.toLowerCase() === scriptAsset.name.toLowerCase()) {
        names.add(item.className);
      }
    }

    for (const fallbackName of DEFAULT_RUNTIME_CLASS_NAMES) {
      names.add(fallbackName);
    }

    return [...names];
  }

  /** 把当前参数值和运行上下文写到脚本实例属性上，兼容现有模型脚本的读取方式。 */
  private assignParameterValues(instance: ExternalModelScriptInstance): void {
    for (const [key, value] of Object.entries(this.parameterValues)) {
      instance[key] = this.resolveParameterInjectionValue(key, value);
    }
    instance.assetCode = this.assetCode;
    instance.runtimeMode = this.runtimeContext.mode;
    instance.runtimeTelemetry = this.runtimeContext.telemetry;
  }

  /** 解析单个参数的脚本注入值，贴图参数会转换为 Babylon 可直接读取的真实 URL。 */
  private resolveParameterInjectionValue(key: string, value: ModelParameterValue): ModelParameterValue {
    const definition = this.findParameterDefinition(key);
    if (definition?.type !== 'texture' || typeof value !== 'string') return value;

    const resolved = resolveModelTextureAssetUrl(value, {
      sourceUrl: this.modelAsset.sourceUrl,
      assetRevision: this.modelAsset.assetRevision,
    });
    if (!resolved && value.trim().startsWith('editor-image://')) {
      throw new Error(`贴图参数「${key}」的图片未登记，请恢复本地图片库或同步该资源。`);
    }
    return resolved ?? value;
  }

  /** 按参数 key 查找模型包声明，用于区分普通字符串和贴图逻辑引用。 */
  private findParameterDefinition(key: string): ModelParameterDefinition | null {
    return this.modelAsset.parameterConfig?.parameters.find((definition) => definition.key === key) ?? null;
  }

  /** 调用脚本生命周期，避免单个脚本异常中断编辑器运行时。 */
  private callLifecycle(instance: ExternalModelScriptInstance, methodName: 'onStart' | 'onUpdate' | 'onStop', context?: InitializationContext): void {
    const finishTrace = context ? this.beginInitializationStage('scriptOnStart', context) : undefined;
    const startedAt = context && this.options.onInitializationTiming ? performance.now() : null;
    let failed = true;
    try {
      instance[methodName]?.();
      failed = false;
    } catch (error) {
      if (!this.disposed && methodName !== 'onStop') {
        this.initializationError ??= `脚本 ${methodName} 失败：${error instanceof Error ? error.message : String(error)}`;
      }
      console.warn(`模型脚本生命周期执行失败：${methodName}`, error);
    } finally {
      const endedAt = startedAt === null ? undefined : performance.now();
      finishTrace?.(failed);
      if (context) this.reportInitializationTiming('scriptOnStart', context, startedAt, failed, endedAt);
    }
  }

  private beginInitializationStage(stage: ExternalModelScriptInitializationTiming['stage'], context: InitializationContext): ((failed: boolean) => void) | undefined {
    try {
      const finish = this.options.onInitializationStageStart?.(stage, context);
      return finish ? failed => { try { finish(failed); } catch { scriptLoadDiagnostics.diagnosticFailures += 1; } } : undefined;
    } catch { scriptLoadDiagnostics.diagnosticFailures += 1; return undefined; }
  }

  /** 诊断只观察完成后的数值，不能重复执行脚本；诊断失败也不能覆盖原业务异常。 */
  private reportInitializationTiming(stage: ExternalModelScriptInitializationTiming['stage'], context: InitializationContext,
    startedAt: number | null, failed: boolean, endedAt?: number): void {
    if (startedAt === null) return;
    try {
      this.options.onInitializationTiming?.({ stage, ...context, durationMs: (endedAt ?? performance.now()) - startedAt, failed });
    } catch (error) {
      scriptLoadDiagnostics.diagnosticFailures += 1;
      console.warn('模型脚本初始化诊断失败', error);
    }
  }
}

const PRECOMPILED_FETCH_ENVELOPE_FLAG = '__zendingPrecompiledFetchEnvelope';

function digestCachedScriptText(text: string): Promise<string> {
  let hashRequest = sourceHashRequests.get(text);
  if (!hashRequest) {
    hashRequest = digestModelScriptText(text);
    sourceHashRequests.set(text, hashRequest);
    if (sourceHashRequests.size > 128) sourceHashRequests.delete(sourceHashRequests.keys().next().value!);
  }
  return hashRequest;
}

function resolvePrecompiledModelScriptUrl(
  sourceUrl: string,
): { url: string; isLocalProtocol: boolean } {
  const isLocalProtocol =
    sourceUrl.startsWith('editor-asset://local/') || sourceUrl.startsWith('/__editor_asset__/');
  const suffix = sourceUrl.search(/[?#]/);
  const url = isLocalProtocol
    ? sourceUrl + (sourceUrl.includes('?') ? '&' : '?') + 'modelScriptCompiled=1'
    : suffix < 0
      ? sourceUrl + '.compiled.json'
      : sourceUrl.slice(0, suffix) + '.compiled.json' + sourceUrl.slice(suffix);
  return { url, isLocalProtocol };
}

function unwrapPrecompiledFetchResult(
  value: unknown,
): { payload: unknown; sourceVerified: boolean; isLocalProtocol: boolean } {
  if (isPlainObject(value) && value[PRECOMPILED_FETCH_ENVELOPE_FLAG] === true) {
    return {
      payload: value.payload,
      sourceVerified: value.sourceVerified === true,
      isLocalProtocol: value.isLocalProtocol === true,
    };
  }
  return { payload: value, sourceVerified: false, isLocalProtocol: false };
}

/** 从预编译代码的 __babylon 注入前导语句还原等效 import 声明，避免单请求路径额外拉取原 TS 文本。 */
function extractBabylonImportPreludeFromCompiledCode(code: string): string {
  const namedCore = new Set<string>();
  const namedProject = new Set<string>();
  let namespaceAlias: string | null = null;
  const pattern =
    /^\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*__babylon(?:\[\s*"([A-Za-z_$][\w$]*)"\s*\])?\s*;?\s*$/gm;
  for (const match of code.matchAll(pattern)) {
    const localName = match[1];
    const importedName = match[2];
    if (!importedName) {
      namespaceAlias ??= localName;
    } else if (importedName === 'cloneDetachedModelMaterial') {
      namedProject.add(importedName);
    } else {
      namedCore.add(importedName);
    }
  }
  const lines: string[] = [];
  if (namespaceAlias) lines.push(`import * as ${namespaceAlias} from "@babylonjs/core";`);
  if (namedCore.size > 0) lines.push(`import { ${[...namedCore].join(', ')} } from "@babylonjs/core";`);
  if (namedProject.size > 0) {
    lines.push(`import { ${[...namedProject].join(', ')} } from "zending-3d-runtime";`);
  }
  return lines.join('\n');
}

function shouldPreferSingleRequestPrecompiled(
  scriptAsset: ModelScriptAsset,
  assetRevision: string | undefined,
): boolean {
  if (fetchPrecompiledModelScript.length < 2) return false;
  const versionedUrl = createVersionedRuntimeAssetUrl(scriptAsset.sourceUrl, assetRevision);
  const { url, isLocalProtocol } = resolvePrecompiledModelScriptUrl(versionedUrl);
  if (isLocalProtocol) return true;
  return typeof getPublishedAssetCache === 'function'
    && getPublishedAssetCache()?.accepts(url) === true;
}

async function instantiatePrecompiledExternalModelScript(
  cached: PrecompiledModelScript,
): Promise<CompiledExternalModelScript> {
  const syntheticImports = extractBabylonImportPreludeFromCompiledCode(cached.code);
  const babylon = await resolveBabylonScriptRuntimeNamespace(syntheticImports);
  const factory = new Function('__babylon', '__decorator', cached.code) as (
    babylon: BabylonScriptRuntimeNamespace,
    decorator: () => PropertyDecorator,
  ) => CompiledExternalModelScript;
  return {
    ...factory(babylon, createNoopDecorator),
    ...(cached.initializationError ? { initializationError: cached.initializationError } : {}),
  };
}

/** 加载并缓存已经转译好的外置脚本。 */
async function loadCompiledExternalModelScript(
  scriptAsset: ModelScriptAsset,
  assetRevision: string | undefined,
  expectedSourceHash?: string,
): Promise<CompiledExternalModelScript> {
  let prefetchedPrecompiled: unknown;
  let hasPrefetchedPrecompiled = false;
  if (shouldPreferSingleRequestPrecompiled(scriptAsset, assetRevision)) {
    const raw = await fetchPrecompiledModelScript(scriptAsset, assetRevision);
    const fetched = unwrapPrecompiledFetchResult(raw);
    prefetchedPrecompiled = fetched.payload;
    hasPrefetchedPrecompiled = true;
    const cached = normalizePrecompiledModelScript(fetched.payload);
    if (fetched.sourceVerified && cached) {
      if (expectedSourceHash !== undefined && cached.sourceSha256 !== expectedSourceHash) {
        if (fetched.isLocalProtocol) {
          throw new Error(`只读模型脚本内容已改变，请重新导入模型：${scriptAsset.name}`);
        }
        // 非实时本地协议若与预期摘要不符，不直接执行，回退读取原始 TS 执行权威校验。
      } else {
        const cacheKey = `${scriptAsset.sourceUrl}:${cached.sourceSha256}`;
        const cachedScript = compiledScriptCache.get(cacheKey);
        if (cachedScript) {
          scriptLoadDiagnostics.compiledCacheHits += 1;
          scriptLoadDiagnostics.singleRequestPrecompiledHits += 1;
          return cachedScript;
        }
        const pendingCompiled = compiledScriptRequests.get(cacheKey);
        if (pendingCompiled) {
          scriptLoadDiagnostics.sharedCompiles += 1;
          return pendingCompiled;
        }
        if ((await digestCachedScriptText(cached.code)) === cached.codeSha256) {
          const cachedAfterHash = compiledScriptCache.get(cacheKey);
          if (cachedAfterHash) {
            scriptLoadDiagnostics.compiledCacheHits += 1;
            scriptLoadDiagnostics.singleRequestPrecompiledHits += 1;
            return cachedAfterHash;
          }
          const pendingAfterHash = compiledScriptRequests.get(cacheKey);
          if (pendingAfterHash) {
            scriptLoadDiagnostics.sharedCompiles += 1;
            return pendingAfterHash;
          }
          scriptLoadDiagnostics.compileRequests += 1;
          const startedAt = performance.now();
          const request = instantiatePrecompiledExternalModelScript(cached);
          compiledScriptRequests.set(cacheKey, request);
          try {
            const compiledScript = await request;
            compiledScriptCache.set(cacheKey, compiledScript);
            scriptLoadDiagnostics.precompiledHits += 1;
            scriptLoadDiagnostics.singleRequestPrecompiledHits += 1;
            return compiledScript;
          } finally {
            if (compiledScriptRequests.get(cacheKey) === request) compiledScriptRequests.delete(cacheKey);
            scriptLoadDiagnostics.compileElapsedMs += Math.max(0, performance.now() - startedAt);
          }
        }
      }
    }
  }

  const sourceText = await fetchScriptText(scriptAsset, assetRevision);
  const sourceHash = await digestCachedScriptText(sourceText);
  if (expectedSourceHash !== undefined && sourceHash !== expectedSourceHash) {
    throw new Error(`只读模型脚本内容已改变，请重新导入模型：${scriptAsset.name}`);
  }
  const cacheKey = `${scriptAsset.sourceUrl}:${sourceHash}`;
  const cachedScript = compiledScriptCache.get(cacheKey);
  if (cachedScript) {
    scriptLoadDiagnostics.compiledCacheHits += 1;
    return cachedScript;
  }
  const pending = compiledScriptRequests.get(cacheKey);
  if (pending) {
    scriptLoadDiagnostics.sharedCompiles += 1;
    return pending;
  }

  // 首次 compiler import 会让多个实例同时等待，在 await 前登记任务才可避免重复转译。
  scriptLoadDiagnostics.compileRequests += 1;
  const startedAt = performance.now();
  const request = compileExternalModelScript(
    sourceText,
    scriptAsset,
    assetRevision,
    sourceHash,
    hasPrefetchedPrecompiled ? { payload: prefetchedPrecompiled } : undefined,
  );
  compiledScriptRequests.set(cacheKey, request);
  try {
    const compiledScript = await request;
    compiledScriptCache.set(cacheKey, compiledScript);
    return compiledScript;
  } finally {
    if (compiledScriptRequests.get(cacheKey) === request) compiledScriptRequests.delete(cacheKey);
    scriptLoadDiagnostics.compileElapsedMs += Math.max(0, performance.now() - startedAt);
  }
}

/** 从 editor-asset 协议读取模型包内的 TypeScript 源码。 */
async function fetchScriptText(scriptAsset: ModelScriptAsset, assetRevision: string | undefined): Promise<string> {
  const url = createVersionedRuntimeAssetUrl(scriptAsset.sourceUrl, assetRevision);
  const pending = scriptTextRequests.get(url);
  if (pending) {
    scriptLoadDiagnostics.sharedReads += 1;
    return pending;
  }
  scriptLoadDiagnostics.readRequests += 1;
  const request = (async () => {
    const response = await fetchRuntimeAsset(url);
    if (!response.ok) throw new Error(`无法读取脚本：${response.status}`);
    return readUtf8ResponseText(response, `模型脚本 ${scriptAsset.name}`);
  })();
  scriptTextRequests.set(url, request);
  try {
    return await request;
  } finally {
    // 只合并进行中的读取；后续请求仍可发现未版本化脚本的修改，失败也可再次读取。
    if (scriptTextRequests.get(url) === request) scriptTextRequests.delete(url);
  }
}

/** 外置脚本跟随模型包导入版本追加查询参数，避免重新导入后仍读取旧脚本文本。 */
function createVersionedRuntimeAssetUrl(sourceUrl: string, assetRevision: string | undefined): string {
  const runtimeUrl = resolveRuntimeAssetUrl(sourceUrl);
  if (!assetRevision) return runtimeUrl;

  const separator = runtimeUrl.includes('?') ? '&' : '?';
  return `${runtimeUrl}${separator}assetRevision=${encodeURIComponent(assetRevision)}`;
}

/** 只从既有授权协议或 Viewer 资源读取派生产物，绝不执行 scene 内的 inline code。 */
async function fetchPrecompiledModelScript(scriptAsset: ModelScriptAsset, assetRevision: string | undefined): Promise<unknown> {
  const sourceUrl = createVersionedRuntimeAssetUrl(scriptAsset.sourceUrl, assetRevision);
  const { url, isLocalProtocol } = resolvePrecompiledModelScriptUrl(sourceUrl);
  const pending = precompiledScriptRequests.get(url);
  if (pending) {
    scriptLoadDiagnostics.sharedPrecompiledReads += 1;
    return pending;
  }
  const request = (async () => {
    try {
      const response = await fetchRuntimeAsset(url, undefined, undefined, MODEL_SCRIPT_CACHE_MAX_BYTES);
      if (!response.ok) return undefined;
      const parsed = JSON.parse(await readUtf8ResponseText(response, '模型脚本预转译缓存')) as unknown;
      const verifiedHeader = response.headers?.get?.('x-zending-model-script-source-verified');
      const hasLiveFileSha256 =
        isPlainObject(parsed)
        && typeof parsed.sourceFileSha256 === 'string'
        && /^[a-f0-9]{64}$/.test(parsed.sourceFileSha256);
      const publishedCacheVerified =
        !isLocalProtocol
        && typeof getPublishedAssetCache === 'function'
        && getPublishedAssetCache()?.accepts(url) === true;
      const sourceVerified =
        verifiedHeader === 'live-source'
        || (isLocalProtocol && hasLiveFileSha256)
        || publishedCacheVerified;
      return {
        [PRECOMPILED_FETCH_ENVELOPE_FLAG]: true,
        payload: parsed,
        sourceVerified,
        isLocalProtocol,
      };
    } catch {
      // 旧包、开发服务器或损坏派生缓存不阻断已经授权的原 TS 兼容读取。
      return undefined;
    }
  })();
  precompiledScriptRequests.set(url, request);
  try {
    return await request;
  } finally {
    if (precompiledScriptRequests.get(url) === request) precompiledScriptRequests.delete(url);
  }
}

/** 将 TypeScript 模型脚本转成可在 renderer 内执行的本地函数模块。 */
async function compileExternalModelScript(
  sourceText: string,
  scriptAsset: ModelScriptAsset,
  assetRevision: string | undefined,
  sourceHash: string,
  prefetched?: { payload: unknown },
): Promise<CompiledExternalModelScript> {
  const rawPrecompiled = prefetched
    ? prefetched.payload
    : unwrapPrecompiledFetchResult(await fetchPrecompiledModelScript(scriptAsset, assetRevision)).payload;
  const cached = normalizePrecompiledModelScript(rawPrecompiled);
  let code: string;
  let initializationError: string | undefined;
  if (cached && cached.sourceSha256 === sourceHash && await digestCachedScriptText(cached.code) === cached.codeSha256) {
    code = cached.code;
    initializationError = cached.initializationError;
    scriptLoadDiagnostics.precompiledHits += 1;
  } else {
    // 旧工程和开发期裸 TS 保持可用；新导入/导出脚本优先使用 Node 生成的缓存。
    scriptLoadDiagnostics.compilerFallbacks += 1;
    const ts = await loadTypeScriptCompiler();
    const prepared = prepareModelScriptCompilation(sourceText);
    const transpiled = ts.transpileModule(prepared.sourceText, {
      reportDiagnostics: true,
      compilerOptions: {
        target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.None,
        experimentalDecorators: true, useDefineForClassFields: false,
      },
    });
    code = transpiled.outputText + '\n' + prepared.returnStatement;
    const diagnostic = transpiled.diagnostics?.find(item => item.file && item.category === ts.DiagnosticCategory.Error);
    initializationError = diagnostic ? ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n') : undefined;
  }
  const babylon = await resolveBabylonScriptRuntimeNamespace(sourceText);
  const factory = new Function('__babylon', '__decorator', code) as (
    babylon: BabylonScriptRuntimeNamespace, decorator: () => PropertyDecorator,
  ) => CompiledExternalModelScript;
  return { ...factory(babylon, createNoopDecorator), ...(initializationError ? { initializationError } : {}) };
}

/** 延迟加载 TypeScript 编译器，避免 Electron 首屏启动时预构建整个 compiler 包。 */
function loadTypeScriptCompiler(): Promise<typeof TypeScriptModule> {
  typescriptModulePromise ??= import('typescript');
  return typescriptModulePromise;
}

/** 创建空装饰器函数，兼容 Babylon Editor 脚本的可见性装饰器。 */
function createNoopDecorator(): PropertyDecorator {
  return () => undefined;
}

/** 判断对象是否为普通 JSON 对象。 */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && Object.getPrototypeOf(value) === Object.prototype;
}
