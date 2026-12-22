import { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import { Quaternion } from '@babylonjs/core/Maths/math.vector.js';
import { Scene } from '@babylonjs/core/scene.js';
import type { Nullable, Observer } from '@babylonjs/core';
import type { Entity } from '../../../editor/model/Entity';
import type { ModelAssetComponent } from '../../../editor/model/components';
import { type SceneDocument } from '../../../editor/model/SceneDocument';
import type { TelemetryBindingComponent } from '../../../editor/model/telemetryBinding';
import { sanitizeBabylonName } from '../runtimeValueUtils';
import { resolveModelAssetSharedInstancingPolicy } from '../SharedModelAssetCache';
import { EntityArrayThinInstanceBatch } from '../EntityArrayThinInstanceBatch';
import { createConveyorTelemetryState, createHcliftTelemetryState, createLiftTelemetryState, createRgvTelemetryState, createRgvNlTelemetryState, createShuttleTelemetryState, createStackerTelemetryState, isConveyorModelAsset, isLedRuntimeModel } from '../telemetry/specialized/specializedModelAssets';
import { InstancedMesh } from '@babylonjs/core/Meshes/instancedMesh.js';
import { ExternalModelScriptRuntime } from '../ExternalModelScriptRuntime';
import type { SceneRuntimeContext } from './SceneRuntimeContext';
import type { ModelAssetRuntimeController } from './ModelAssetRuntimeController';
import type { ParameterVariantHostPool } from './ParameterVariantHostPool';
import type { SceneMeshPresentationController } from './SceneMeshPresentationController';
import type { SceneTriangleAndReadinessController } from './SceneTriangleAndReadinessController';
import type { ScenePickingAndSelectionController } from './ScenePickingAndSelectionController';
import type { SceneTelemetryController } from './SceneTelemetryController';
import type { SceneWorldBoundsController } from './SceneWorldBoundsController';
import type { SceneDocumentController } from './SceneDocumentController';
import type { SceneTransformPreviewController } from './SceneTransformPreviewController';
import { runSceneRuntimeCleanup } from './sceneRuntimeCleanup';
import { EDITOR_ENTITY_ID_METADATA_KEY, type ModelRuntimeEntry, type ModelArrayParameterVariantRuntimeEntry, type SceneRuntimeModelArrayIdentityMode } from './sceneRuntimeTypes';

/** 此领域仅能访问明确列出的协作能力，资源与缓存由所属 Controller 持有。 */
type Dependencies = {
  readonly assets: Pick<ModelAssetRuntimeController, 'models' | 'applyModelInteractivity' | 'suspendModelArrayHost' | 'restoreModelArrayHostMeshes' | 'refreshModelMeshes' | 'refreshModelEntityMeshes'>;
  readonly variants: Pick<ParameterVariantHostPool, 'disposeModelArrayParameterVariantsForSource' | 'modelArrayParameterVariantByEntityId' | 'rekeyReusableModelArrayParameterVariant' | 'syncModelArrayParameterVariant' | 'modelArrayParameterVariants' | 'disposeMissingModelArrayParameterVariants' | 'restoreModelArrayParameterVariantHost' | 'hideModelArrayParameterVariantHost'>;
  readonly presentation: Pick<SceneMeshPresentationController, 'applyTransform' | 'syncConveyorTrajectoriesForArrayInstances'>;
  readonly readiness: Pick<SceneTriangleAndReadinessController, 'modelReadinessErrors' | 'loadDiagnostics'>;
  readonly selection: Pick<ScenePickingAndSelectionController, 'rebuildModelSelectionOutline' | 'outlinedModelArrayBatches'>;
  readonly telemetry: Pick<SceneTelemetryController, 'motionStaticBatchRuntime' | 'telemetryPreviewActive' | 'isModelEntranceHidden'>;
  readonly bounds: Pick<SceneWorldBoundsController, 'isModelBoundsMesh'>;
  readonly document: Pick<SceneDocumentController, 'isEntityVisible' | 'isEntityScenePickable'>;
  readonly transforms: Pick<SceneTransformPreviewController, 'refreshGroupTransformPreviewTargets'>;
};


/** ModelArrayRuntimeController 的资源、状态及取消/释放操作在同一领域内维护。 */
export class ModelArrayRuntimeController {
  constructor(private readonly context: SceneRuntimeContext, private readonly dependencies: Dependencies) {}

  /** 阵列副本保留完整 Scene Entity；相同参数组合共享一个脚本宿主，而不是逐实体加载模型。 */
  public readonly modelArrayInstanceEntities = new Map<string, Entity>();
  /** 合批设备的遥测代理（key=实例实体 ID）：conveyor 无几何，LED 仅含独立文字层。 */
  public readonly modelArrayTelemetryProxies = new Map<string, ModelRuntimeEntry>();
  /** 复合模型的逻辑子设备代理（key=逻辑实体 ID），与阵列实例一样共享几何但独立接收遥测。 */
  public readonly devicePartTelemetryProxies = new Map<string, ModelRuntimeEntry>();
  public readonly pendingModelArraySourceResyncs = new Map<string, string | null>();
  public readonly pendingModelArrayVariantRenderSuppressions = new Set<TransformNode>();
  public readonly suppressedModelArrayVariantRootsThisFrame = new Set<TransformNode>();
  public modelArrayJsonSignatureCache = new WeakMap<object, string>();
  public modelArrayTransientJsonSignatureCache = new WeakMap<object, string>();
  public readonly modelArrayCanonicalSignatureIds = new Map<string, number>();
  public modelArrayCanonicalSignatureSequence = 0;
  public readonly modelArrayBatchByMeshUniqueId = new Map<number, EntityArrayThinInstanceBatch>();
  public modelArrayVariantRenderSuppressionObserver: Nullable<Observer<Scene>> = null;
  public modelArrayVariantRenderRestoreObserver: Nullable<Observer<Scene>> = null;
  public modelArrayIdentityMode: SceneRuntimeModelArrayIdentityMode = 'device';
  private telemetryProxyPreviewActive = false;
  private readonly suspendedLedHosts = new Set<ModelRuntimeEntry>();
  private updatesStopped = false;
  private disposed = false;

  /** 先停渲染观察器与微任务，再恢复本帧禁用的宿主；释放模型时仍需读取宿主原状态。 */
  public stopUpdates(): void {
    if (this.updatesStopped) return;
    this.updatesStopped = true;
    const suppressionObserver = this.modelArrayVariantRenderSuppressionObserver;
    const restoreObserver = this.modelArrayVariantRenderRestoreObserver;
    this.modelArrayVariantRenderSuppressionObserver = null;
    this.modelArrayVariantRenderRestoreObserver = null;
    if (suppressionObserver) {
      runSceneRuntimeCleanup(this.context, '阵列宿主渲染抑制观察器', () => {
        this.context.scene.onBeforeActiveMeshesEvaluationObservable.remove(suppressionObserver);
      });
    }
    if (restoreObserver) {
      runSceneRuntimeCleanup(this.context, '阵列宿主渲染恢复观察器', () => {
        this.context.scene.onAfterRenderObservable.remove(restoreObserver);
      });
    }
    this.pendingModelArraySourceResyncs.clear();
    this.pendingModelArrayVariantRenderSuppressions.clear();
    const suppressedRoots = [...this.suppressedModelArrayVariantRootsThisFrame];
    this.suppressedModelArrayVariantRootsThisFrame.clear();
    for (const root of suppressedRoots) {
      runSceneRuntimeCleanup(this.context, `阵列宿主恢复 ${root.name}`, () => {
        if (!root.isDisposed()) root.setEnabled(true);
      });
    }
  }

  /** 模型与参数变体全部释放后调用；网格索引仅借用 batch，不拥有第二次销毁权。 */
  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopUpdates();
    for (const [entityId, proxy] of [...this.modelArrayTelemetryProxies]) {
      runSceneRuntimeCleanup(this.context, `阵列遥测代理 ${entityId}`, () => this.disposeModelArrayTelemetryProxy(entityId, proxy));
    }
    this.modelArrayTelemetryProxies.clear();
    for (const [entityId, proxy] of [...this.devicePartTelemetryProxies]) {
      runSceneRuntimeCleanup(this.context, `逻辑设备遥测代理 ${entityId}`, () => {
        if (!proxy.root.isDisposed()) proxy.root.dispose(false, false);
        this.devicePartTelemetryProxies.delete(entityId);
      });
    }
    this.devicePartTelemetryProxies.clear();
    this.modelArrayInstanceEntities.clear();
    this.suspendedLedHosts.clear();
    this.modelArrayCanonicalSignatureIds.clear();
    this.modelArrayCanonicalSignatureSequence = 0;
    this.modelArrayJsonSignatureCache = new WeakMap<object, string>();
    this.modelArrayTransientJsonSignatureCache = new WeakMap<object, string>();
    this.modelArrayBatchByMeshUniqueId.clear();
  }

  /** 在文档实体完成同步后，按源模型统一刷新全部独立逻辑实例的矩阵批次。 */
  public syncAllModelArrayBatches(
    document: SceneDocument,
    sourceEntityIds: ReadonlySet<string>,
    parameterOnlyChangedEntityId?: string,
  ): void {
    if (this.updatesStopped) return;
    for (const sourceEntityId of sourceEntityIds) {
      const model = this.dependencies.assets.models.get(sourceEntityId);
      if (!model) continue;
      const sourceEntity = document.entities[sourceEntityId];
      if (!sourceEntity?.components.modelAsset || sourceEntity.components.modelArrayInstance) {
        this.disposeModelArrayBatch(model);
        this.dependencies.variants.disposeModelArrayParameterVariantsForSource(sourceEntityId);
        continue;
      }
      this.syncModelArrayBatch(sourceEntity, model, parameterOnlyChangedEntityId);
    }
  }

  /**
   * 合批设备保留独立遥测身份：conveyor 使用无几何代理承载链路状态；
   * LED 额外创建独立 Box010 文字层，避免动态文字材质进入静态批次。
   */
  public syncModelArrayTelemetryProxies(): void {
    if (this.updatesStopped) return;
    const previewActive = this.dependencies.telemetry.telemetryPreviewActive;
    const previewChanged = this.telemetryProxyPreviewActive !== previewActive;
    if (previewChanged) {
      this.telemetryProxyPreviewActive = previewActive;
      if (!previewActive) {
        // 退出运行预览时先恢复宿主 LED 文字材质，再重建编辑态批次。
        for (const host of this.suspendedLedHosts) {
          host.externalScriptRuntime?.setLedDisplaySuspended?.(false);
        }
        this.suspendedLedHosts.clear();
      }
      for (const model of this.dependencies.assets.models.values()) {
        if (isLedRuntimeModel(model)) this.refreshModelArrayRuntimeRepresentation(model);
      }
      for (const variant of this.dependencies.variants.modelArrayParameterVariants.values()) {
        if (isLedRuntimeModel(variant.model)) this.refreshModelArrayRuntimeRepresentation(variant.model);
      }
    }
    const desired = new Map<string, { entity: Entity; host: ModelRuntimeEntry }>();
    for (const instanceEntity of this.modelArrayInstanceEntities.values()) {
      const modelAsset = instanceEntity.components.modelAsset;
      const binding = instanceEntity.components.telemetryBinding;
      // 无显式绑定的实例与真实模型一致：按 assetCode 走默认绑定解析，不得跳过代理创建。
      // 禁用遥测仍可进行箭头编辑预览；专用绑定解析继续阻止其真实设备驱动。
      if (!modelAsset || (binding?.enabled === false && binding.surfaceArrows?.enabled === false)) continue;
      // devType 归一化在导入边界已统一小写；文件名关键词识别兜底未声明 devType 的旧包。
      const devType = modelAsset.dataDrivenConfig?.device?.devType?.trim().toLowerCase();
      if (devType === 'led' && !this.dependencies.telemetry.telemetryPreviewActive) continue;
      if (devType !== 'led' && devType !== 'conveyor' && !isConveyorModelAsset(modelAsset)) continue;

      const variant = this.dependencies.variants.modelArrayParameterVariantByEntityId.get(instanceEntity.id);
      if (variant) {
        // 变体代表机的位姿与身份由变体宿主模型直接承载；LED 文字仍需逐实例独立绘制。
        if (devType !== 'led' && variant.representativeEntityId === instanceEntity.id) continue;
        if (devType === 'led') {
          const sourceModel = this.dependencies.assets.models.get(variant.sourceEntityId);
          const sourceEntity = sourceModel?.entitySnapshot;
          const sourceModelAsset = sourceEntity?.components.modelAsset;
          if (sourceModel && sourceEntity && sourceModelAsset) {
            desired.set(variant.sourceEntityId, { entity: sourceEntity, host: sourceModel });
            if (this.createModelArrayRenderSignature(modelAsset, binding)
              === this.createModelArrayRenderSignature(sourceModelAsset, sourceEntity.components.telemetryBinding)) {
              desired.set(instanceEntity.id, { entity: instanceEntity, host: sourceModel });
              continue;
            }
          }
        }
        desired.set(instanceEntity.id, { entity: instanceEntity, host: variant.model });
        continue;
      }

      // 未映射变体：与源同签名说明由源批次承载；签名不同则参数变体宿主尚未就绪，等重同步后再建代理。
      const sourceEntityId = instanceEntity.components.modelArrayInstance?.sourceEntityId;
      const sourceModel = sourceEntityId ? this.dependencies.assets.models.get(sourceEntityId) : null;
      const sourceEntity = sourceModel?.entitySnapshot ?? null;
      const sourceModelAsset = sourceEntity?.components.modelAsset;
      if (!sourceModel || !sourceEntity || !sourceModelAsset) continue;
      if (
        this.createModelArrayRenderSignature(modelAsset, binding)
        !== this.createModelArrayRenderSignature(sourceModelAsset, sourceEntity.components.telemetryBinding)
      ) {
        continue;
      }
      desired.set(instanceEntity.id, { entity: instanceEntity, host: sourceModel });
      if (devType === 'led' && sourceEntityId) desired.set(sourceEntityId, { entity: sourceEntity, host: sourceModel });
    }

    for (const [entityId, proxy] of [...this.modelArrayTelemetryProxies.entries()]) {
      const target = desired.get(entityId);
      if (!target || proxy.telemetryProxySource !== target.host) {
        this.disposeModelArrayTelemetryProxy(entityId, proxy);
      }
    }
    const nextSuspendedLedHosts = new Set<ModelRuntimeEntry>();
    for (const [entityId, target] of desired) {
      const existing = this.modelArrayTelemetryProxies.get(entityId);
      if (isLedRuntimeModel(target.host) && (!target.host.assetHandle || !target.host.measurementReady)) {
        if (existing) this.disposeModelArrayTelemetryProxy(entityId, existing);
        continue;
      }
      const proxy = existing ?? this.createModelArrayTelemetryProxy(target.entity, target.host);
      proxy.entitySnapshot = target.entity;
      proxy.assetCode = target.entity.components.modelAsset?.assetCode ?? proxy.assetCode;
      proxy.telemetryBinding = target.entity.components.telemetryBinding ?? null;
      proxy.externalScriptRuntime?.updateAssetCode(proxy.assetCode);
      proxy.externalScriptRuntime?.updateParameterValues(target.entity.components.modelAsset?.parameterValues);
      this.dependencies.presentation.applyTransform(proxy.root, target.entity.components.transform);
      if (previewActive && isLedRuntimeModel(target.host)) {
        nextSuspendedLedHosts.add(target.host);
      }
    }
    for (const host of this.suspendedLedHosts) {
      if (!nextSuspendedLedHosts.has(host)) {
        host.externalScriptRuntime?.setLedDisplaySuspended?.(false);
      }
    }
    for (const host of nextSuspendedLedHosts) {
      host.externalScriptRuntime?.setLedDisplaySuspended?.(true);
    }
    this.suspendedLedHosts.clear();
    for (const host of nextSuspendedLedHosts) this.suspendedLedHosts.add(host);
  }

  /** 创建合批设备遥测代理：加载/就绪门控通过访问器跟随宿主，避免异步时序两处各写一份。 */
  public createModelArrayTelemetryProxy(entity: Entity, host: ModelRuntimeEntry): ModelRuntimeEntry {
    return this.createTelemetryProxy(entity, host, this.modelArrayTelemetryProxies, false);
  }

  /** LED 只复用屏幕几何；独立脚本和材质消费各自 MQTT，框体仍由宿主批次渲染。 */
  private initializeLedTelemetryOverlay(
    proxy: ModelRuntimeEntry,
    host: ModelRuntimeEntry,
    modelAsset: ModelAssetComponent,
  ): void {
    const source = host.meshes.find((mesh) => /^Box010(?:\.|_|$)/i.test(mesh.name) && mesh.getTotalVertices() > 0);
    const geometrySource = source instanceof InstancedMesh ? source.sourceMesh : source;
    if (!source || !(geometrySource instanceof Mesh) || !geometrySource.geometry) {
      proxy.readinessError = 'LED 宿主缺少 Box010 屏幕网格，无法创建独立文字层。';
      return;
    }
    const overlay = new Mesh(`Box010_${sanitizeBabylonName(proxy.entitySnapshot?.id ?? 'led')}`, this.context.scene);
    geometrySource.geometry.applyToMesh(overlay);
    overlay.parent = proxy.contentRoot;
    host.root.computeWorldMatrix(true);
    source.computeWorldMatrix(true);
    const inverseHostRoot = host.root.getWorldMatrix().clone();
    inverseHostRoot.invert();
    overlay.rotationQuaternion = Quaternion.Identity();
    source.getWorldMatrix().multiply(inverseHostRoot).decompose(overlay.scaling, overlay.rotationQuaternion, overlay.position);
    const sourceOverlayMeta = (source.metadata as Record<string, unknown> | undefined)?.meshCanvasLabelEmissiveOverlay as
      | { previousMaterial?: AbstractMesh['material'] }
      | undefined;
    const cleanSourceMaterial = sourceOverlayMeta && 'previousMaterial' in sourceOverlayMeta
      ? sourceOverlayMeta.previousMaterial ?? null
      : source.material;
    overlay.material = cleanSourceMaterial;
    overlay.sideOrientation = geometrySource.sideOrientation;
    overlay.visibility = source.visibility;
    overlay.isVisible = source.isVisible;
    const hostVariant = [...this.dependencies.variants.modelArrayParameterVariants.values()]
      .find((variant) => variant.model === host);
    overlay.layerMask = hostVariant?.sourceLayerMasks.get(source.uniqueId) ?? source.layerMask;
    overlay.renderingGroupId = source.renderingGroupId;
    overlay.alphaIndex = source.alphaIndex;
    overlay.receiveShadows = source.receiveShadows;
    overlay.isPickable = true;
    overlay.metadata = { [EDITOR_ENTITY_ID_METADATA_KEY]: proxy.entitySnapshot?.id ?? null };
    proxy.meshes = [overlay];

    const runtime = new ExternalModelScriptRuntime(proxy.contentRoot, modelAsset, {
      expectedScriptHashes: host.assetHandle?.runtimeCapabilities?.scripts,
      ledOverlayProxy: true,
    });
    proxy.externalScriptRuntime = runtime;
    proxy.externalScriptStarting = true;
    runtime.updateAssetCode(proxy.assetCode);
    runtime.updateParameterValues(modelAsset.parameterValues);
    runtime.updateRuntimeContext({
      mode: this.dependencies.telemetry.telemetryPreviewActive ? 'runtime' : 'edit',
      telemetry: null,
    });
    void runtime.start().then(() => {
      if (proxy.externalScriptRuntime !== runtime || proxy.root.isDisposed()) return;
      proxy.externalScriptStarting = false;
      proxy.readinessError = runtime.getInitializationError() ?? undefined;
      runtime.update();
    });
  }

  private createTelemetryProxy(
    entity: Entity,
    host: ModelRuntimeEntry,
    registry: Map<string, ModelRuntimeEntry>,
    useHostPose: boolean,
  ): ModelRuntimeEntry {
    if (this.updatesStopped) throw new Error('运行时已停止，无法创建遥测代理。');
    const modelAsset = entity.components.modelAsset;
    const root = new TransformNode(`__telemetryProxy_${sanitizeBabylonName(entity.id)}`, this.context.scene);
    root.setEnabled(!this.dependencies.telemetry.isModelEntranceHidden && this.dependencies.document.isEntityVisible(entity.id));
    const contentRoot = new TransformNode(`__telemetryProxyContent_${sanitizeBabylonName(entity.id)}`, this.context.scene);
    contentRoot.parent = root;
    this.dependencies.presentation.applyTransform(root,
      useHostPose ? host.entitySnapshot!.components.transform : entity.components.transform);

    const proxy: ModelRuntimeEntry = {
      sourceUrl: modelAsset?.sourceUrl ?? host.sourceUrl,
      assetRevision: modelAsset?.assetRevision ?? host.assetRevision,
      assetSignature: host.assetSignature,
      entitySnapshot: entity,
      assetCode: modelAsset?.assetCode ?? entity.components.telemetryBinding?.assetCode ?? '',
      telemetryBinding: entity.components.telemetryBinding ?? null,
      stackerCapable: false,
      conveyorCapable: modelAsset?.dataDrivenConfig?.device.devType !== 'led',
      rgvCapable: false,
      liftCapable: false,
      root,
      contentRoot,
      assetHandle: null,
      meshes: [],
      modelArraySuspendedMeshes: new Set(),
      modelArrayBatch: null,
      modelArraySourceSignature: '',
      modelArrayFailureSignature: '',
      highlighted: false,
      loadToken: 0,
      cancelLoad: null,
      parameterSignature: '',
      parameterBaseline: new Map(),
      textureCache: new Map(),
      externalScriptRuntime: null,
      externalScriptSignature: '',
      externalScriptStarting: false,
      measurementReady: true,
      stackerTelemetry: createStackerTelemetryState(root),
      conveyorTelemetry: createConveyorTelemetryState(),
      rgvTelemetry: createRgvTelemetryState(root),
      rgvNlTelemetry: createRgvNlTelemetryState(),
      shuttleTelemetry: createShuttleTelemetryState(root),
      liftTelemetry: createLiftTelemetryState(root),
      hcliftTelemetry: createHcliftTelemetryState(root),
      stackerTelemetryReady: false,
      telemetryPreviewBaseline: null,
      telemetryProxySource: host,
    };
    Object.defineProperty(proxy, 'assetHandle', { get: () => host.assetHandle });
    Object.defineProperty(proxy, 'stackerTelemetryReady', { get: () => host.stackerTelemetryReady });
    if (modelAsset?.dataDrivenConfig?.device.devType === 'led') {
      this.initializeLedTelemetryOverlay(proxy, host, modelAsset);
    }
    registry.set(entity.id, proxy);
    return proxy;
  }

  /** 销毁遥测代理：先释放独立脚本文字资源，再释放代理位姿和屏幕网格。 */
  public disposeModelArrayTelemetryProxy(entityId: string, proxy: ModelRuntimeEntry): void {
    if (this.modelArrayTelemetryProxies.get(entityId) !== proxy) return;
    this.modelArrayTelemetryProxies.delete(entityId);
    runSceneRuntimeCleanup(this.context, `阵列遥测代理脚本 ${entityId}`, () => proxy.externalScriptRuntime?.dispose());
    runSceneRuntimeCleanup(this.context, `阵列遥测代理节点 ${entityId}`, () => {
      if (!proxy.root.isDisposed()) proxy.root.dispose(false, false);
    });
  }

  /** 为共享宿主几何的逻辑子设备维护独立遥测身份；空 assetCode 仅保留配置，不参与驱动。 */
  public syncDevicePartTelemetryProxies(document: SceneDocument): void {
    if (this.updatesStopped) return;
    const desired = new Map<string, { entity: Entity; host: ModelRuntimeEntry }>();
    for (const entityId of document.entityIds) {
      const entity = document.entities[entityId];
      const part = entity?.components.devicePartBinding;
      if (!entity?.components.telemetryBinding || !part) continue;
      const host = this.dependencies.assets.models.get(part.hostEntityId);
      if (host) desired.set(entityId, { entity, host });
    }
    for (const [entityId, proxy] of [...this.devicePartTelemetryProxies]) {
      const target = desired.get(entityId);
      if (target && proxy.telemetryProxySource === target.host) continue;
      this.devicePartTelemetryProxies.delete(entityId);
      runSceneRuntimeCleanup(this.context, `逻辑设备遥测代理节点 ${entityId}`, () => {
        if (!proxy.root.isDisposed()) proxy.root.dispose(false, false);
      });
    }
    for (const [entityId, target] of desired) {
      const proxy = this.devicePartTelemetryProxies.get(entityId)
        ?? this.createTelemetryProxy(target.entity, target.host, this.devicePartTelemetryProxies, true);
      proxy.entitySnapshot = target.entity;
      proxy.assetCode = target.entity.components.telemetryBinding?.assetCode ?? '';
      proxy.telemetryBinding = target.entity.components.telemetryBinding ?? null;
      this.dependencies.presentation.applyTransform(proxy.root, target.host.entitySnapshot!.components.transform);
    }
  }

  /**
   * 将引用同一源模型的 N 个独立 Scene Entity 一次性提交为 thinInstance 矩阵。
   * 每个实体继续拥有独立名称、资产编号、Transform、显隐、锁定、删除和选择语义。
   */
  public syncModelArrayBatch(
    entity: Entity,
    model: ModelRuntimeEntry,
    parameterOnlyChangedEntityId?: string,
  ): void {
    if (this.updatesStopped) return;
    const modelAsset = entity.components.modelAsset;
    if (!modelAsset) return;

    const instanceEntities = [...this.modelArrayInstanceEntities.values()]
      .filter((instanceEntity) => (
        instanceEntity.components.modelArrayInstance?.sourceEntityId === entity.id
      ));
    const legacyItems = entity.components.modelArray?.items ?? [];
    if (instanceEntities.length === 0 && legacyItems.length === 0) {
      for (const [key, failure] of this.dependencies.readiness.modelReadinessErrors) {
        if (key.startsWith('variant:') && failure.entityIds[0] === entity.id) this.dependencies.readiness.modelReadinessErrors.delete(key);
      }
      this.disposeModelArrayBatch(model);
      this.dependencies.variants.disposeModelArrayParameterVariantsForSource(entity.id);
      model.modelArrayFailureSignature = '';
      this.dependencies.assets.applyModelInteractivity(model, entity.id);
      return;
    }

    const previousVariantByEntityId = new Map<string, ModelArrayParameterVariantRuntimeEntry>();
    for (const instanceEntity of instanceEntities) {
      const previousVariant = this.dependencies.variants.modelArrayParameterVariantByEntityId.get(instanceEntity.id);
      if (previousVariant?.model.modelArrayBatch?.hasEntityId(instanceEntity.id)) {
        previousVariantByEntityId.set(instanceEntity.id, previousVariant);
      }
    }

    const sourceRenderSignature = this.createModelArrayRenderSignature(
      modelAsset,
      entity.components.telemetryBinding,
    );
    const groups = new Map<string, Entity[]>();
    for (const instanceEntity of instanceEntities) {
      const instanceModelAsset = instanceEntity.components.modelAsset;
      const renderSignature = instanceModelAsset
        ? this.createModelArrayRenderSignature(instanceModelAsset, instanceEntity.components.telemetryBinding)
        : sourceRenderSignature;
      const group = groups.get(renderSignature) ?? [];
      group.push(instanceEntity);
      groups.set(renderSignature, group);
    }

    const baseInstances = groups.get(sourceRenderSignature) ?? [];
    groups.delete(sourceRenderSignature);
    const activeVariantKeys = new Set<string>();
    const targetVariantByEntityId = new Map<string, ModelArrayParameterVariantRuntimeEntry>();
    for (const [renderSignature, entities] of groups) {
      const key = this.createModelArrayParameterVariantKey(entity.id, renderSignature);
      this.dependencies.variants.rekeyReusableModelArrayParameterVariant(entity.id, key, renderSignature, entities, activeVariantKeys);
      activeVariantKeys.add(key);
      const variant = this.dependencies.variants.syncModelArrayParameterVariant(
        entity,
        key,
        renderSignature,
        entities,
        parameterOnlyChangedEntityId && entities.some((item) => item.id === parameterOnlyChangedEntityId)
          ? parameterOnlyChangedEntityId
          : undefined,
      );
      if (!variant) continue;
      for (const instanceEntity of entities) targetVariantByEntityId.set(instanceEntity.id, variant);
    }

    // 参数回到基础模型或另一参数组后，旧变体失败不再属于当前场景要求。
    for (const [key, failure] of this.dependencies.readiness.modelReadinessErrors) {
      if (key.startsWith('variant:') && failure.entityIds[0] === entity.id && !activeVariantKeys.has(key.slice('variant:'.length))) {
        this.dependencies.readiness.modelReadinessErrors.delete(key);
      }
    }
    const renderEntitiesByVariant = new Map<ModelArrayParameterVariantRuntimeEntry, Entity[]>();
    const renderEntityIdsByVariant = new Map<ModelArrayParameterVariantRuntimeEntry, Set<string>>();
    const fallbackBaseInstances: Entity[] = [];
    const retainedVariantKeys = new Set(activeVariantKeys);
    const appendVariantEntity = (variant: ModelArrayParameterVariantRuntimeEntry, instanceEntity: Entity): void => {
      const renderEntityIds = renderEntityIdsByVariant.get(variant) ?? new Set<string>();
      if (renderEntityIds.has(instanceEntity.id)) return;
      renderEntityIds.add(instanceEntity.id);
      renderEntityIdsByVariant.set(variant, renderEntityIds);
      const renderEntities = renderEntitiesByVariant.get(variant) ?? [];
      renderEntities.push(instanceEntity);
      renderEntitiesByVariant.set(variant, renderEntities);
      retainedVariantKeys.add(variant.key);
    };

    for (const instanceEntity of instanceEntities) {
      const targetVariant = targetVariantByEntityId.get(instanceEntity.id);
      if (!targetVariant) continue;
      if (this.isModelArrayBatchCurrent(targetVariant.model, targetVariant.renderSignature)) {
        appendVariantEntity(targetVariant, instanceEntity);
        continue;
      }

      const previousVariant = previousVariantByEntityId.get(instanceEntity.id);
      if (previousVariant?.model.modelArrayBatch?.hasEntityId(instanceEntity.id)) {
        appendVariantEntity(previousVariant, instanceEntity);
      } else if (model.modelArrayBatch?.hasEntityId(instanceEntity.id)) {
        fallbackBaseInstances.push(instanceEntity);
      }
    }

    const baseBatchCurrent = this.isModelArrayBatchCurrent(model, sourceRenderSignature);
    const mustKeepPreviousBaseBatch = !baseBatchCurrent && fallbackBaseInstances.length > 0;
    if (mustKeepPreviousBaseBatch) {
      for (const baseInstance of baseInstances) {
        const previousVariant = previousVariantByEntityId.get(baseInstance.id);
        if (previousVariant?.model.modelArrayBatch?.hasEntityId(baseInstance.id)) {
          appendVariantEntity(previousVariant, baseInstance);
        }
      }
    }

    for (const variant of this.dependencies.variants.modelArrayParameterVariants.values()) {
      if (variant.sourceEntityId !== entity.id) continue;
      const targetEntities = variant.entities.filter((instanceEntity) => (
        targetVariantByEntityId.get(instanceEntity.id) === variant
        && this.isModelArrayBatchCurrent(variant.model, variant.renderSignature)
      ));
      for (const targetEntity of targetEntities) appendVariantEntity(variant, targetEntity);
    }

    for (const [variant, renderEntities] of renderEntitiesByVariant) {
      if (!this.isModelArrayBatchCurrent(variant.model, variant.renderSignature)) continue;
      const representative = variant.entities.find((item) => item.id === variant.representativeEntityId)
        ?? variant.entities[0]
        ?? renderEntities[0];
      if (!representative) continue;
      this.syncModelArrayBatchForEntities(representative, variant.model, renderEntities, [], {
        sourceEntityId: variant.sourceEntityId,
        namePrefix: '__modelArrayParameterVariantThinInstance',
        variantKey: variant.key,
        renderSignature: variant.renderSignature,
        resolveLayerMask: (mesh) => variant.sourceLayerMasks.get(mesh.uniqueId) ?? mesh.layerMask,
        parameterOnlyChangedEntityId,
      });
    }

    if (!mustKeepPreviousBaseBatch) {
      const baseRenderEntities: Entity[] = [];
      const baseRenderEntityIds = new Set<string>();
      for (const renderEntity of [entity, ...baseInstances, ...fallbackBaseInstances]) {
        if (baseRenderEntityIds.has(renderEntity.id)) continue;
        baseRenderEntityIds.add(renderEntity.id);
        baseRenderEntities.push(renderEntity);
      }
      this.syncModelArrayBatchForEntities(entity, model, baseRenderEntities, legacyItems, {
        sourceEntityId: entity.id,
        namePrefix: '__modelArrayThinInstance',
        renderSignature: sourceRenderSignature,
        parameterOnlyChangedEntityId,
      });
    } else {
      // 源参数已变化而副本的旧参数宿主尚未 ready：完整保留旧批次，等待新宿主就绪后原子切换。
      this.dependencies.assets.suspendModelArrayHost(model);
    }

    for (const [entityId, variant] of this.dependencies.variants.modelArrayParameterVariantByEntityId) {
      if (variant.sourceEntityId === entity.id) this.dependencies.variants.modelArrayParameterVariantByEntityId.delete(entityId);
    }
    for (const instanceEntity of instanceEntities) {
      const targetVariant = targetVariantByEntityId.get(instanceEntity.id);
      if (targetVariant?.model.modelArrayBatch?.hasEntityId(instanceEntity.id)
        && this.isModelArrayBatchCurrent(targetVariant.model, targetVariant.renderSignature)) {
        this.dependencies.variants.modelArrayParameterVariantByEntityId.set(instanceEntity.id, targetVariant);
        continue;
      }
      const previousVariant = previousVariantByEntityId.get(instanceEntity.id);
      if (previousVariant?.model.modelArrayBatch?.hasEntityId(instanceEntity.id)
        && (Boolean(targetVariant) || mustKeepPreviousBaseBatch)) {
        this.dependencies.variants.modelArrayParameterVariantByEntityId.set(instanceEntity.id, previousVariant);
      }
    }

    this.dependencies.variants.disposeMissingModelArrayParameterVariants(entity.id, retainedVariantKeys);
    this.dependencies.presentation.syncConveyorTrajectoriesForArrayInstances(entity.id);
  }

  /** 编辑态按完整参数组合分组；运行态 LED 忽略默认文案，由逐设备文字层显示实时内容。 */
  public createModelArrayRenderSignature(
    modelAsset: ModelAssetComponent,
    telemetryBinding: TelemetryBindingComponent | null | undefined = null,
  ): string {
    const ledOverlayOnly = modelAsset.dataDrivenConfig?.device.devType === 'led' || modelAsset.deviceType === 'led';
    const telemetryIdentity = !ledOverlayOnly && this.modelArrayIdentityMode === 'device'
      && telemetryBinding
      && telemetryBinding.enabled !== false
      ? {
          assetCode: modelAsset.assetCode,
          binding: this.createModelArrayJsonSignature(telemetryBinding),
        }
      : null;
    const parameterValues = ledOverlayOnly && this.dependencies.telemetry.telemetryPreviewActive && modelAsset.parameterValues
      ? Object.fromEntries(Object.entries(modelAsset.parameterValues).filter(([key]) => key !== 'displayText'))
      : modelAsset.parameterValues;
    return JSON.stringify({
      sourcePath: modelAsset.sourcePath,
      sourceUrl: modelAsset.sourceUrl,
      assetRevision: modelAsset.assetRevision ?? null,
      lengthUnit: modelAsset.lengthUnit,
      unitScaleToMeters: modelAsset.unitScaleToMeters,
      instancingMode: resolveModelAssetSharedInstancingPolicy(modelAsset).mode,
      scripts: (modelAsset.scriptAssets ?? []).map((script) => ({
        path: script.path,
        name: script.name,
        source: this.createModelArrayCanonicalStringSignature(script.sourceUrl),
      })),
      parameterScripts: this.createModelArrayJsonSignature(modelAsset.parameterScriptMetadata),
      animationScripts: this.createModelArrayJsonSignature(modelAsset.animationScriptMetadata),
      parameterConfig: this.createModelArrayJsonSignature(modelAsset.parameterConfig),
      parameterValues: this.createModelArrayTransientJsonSignature(parameterValues),
      dataDrivenConfig: this.createModelArrayJsonSignature(modelAsset.dataDrivenConfig),
      telemetryIdentity,
    });
  }

  /** 参数值可能随滑块持续变化，不进入长期驻留缓存，避免编辑会话内无界增长。 */
  public createModelArrayTransientJsonSignature(value: unknown): string {
    if (value === undefined) return '-';
    if (value !== null && typeof value === 'object') {
      const cached = this.modelArrayTransientJsonSignatureCache.get(value);
      if (cached) return cached;
      const signature = this.serializeModelArrayJsonValue(value);
      this.modelArrayTransientJsonSignatureCache.set(value, signature);
      return signature;
    }
    return this.serializeModelArrayJsonValue(value);
  }

  /** 对不可变 JSON 快照缓存精确的场景内编号，既避免大字符串重复拼接，也不存在哈希碰撞。 */
  public createModelArrayJsonSignature(value: unknown): string {
    if (value === undefined) return '-';
    if (value !== null && typeof value === 'object') {
      const cached = this.modelArrayJsonSignatureCache.get(value);
      if (cached) return cached;
      const signature = this.createModelArrayCanonicalStringSignature(this.serializeModelArrayJsonValue(value));
      this.modelArrayJsonSignatureCache.set(value, signature);
      return signature;
    }
    return this.createModelArrayCanonicalStringSignature(this.serializeModelArrayJsonValue(value));
  }

  public serializeModelArrayJsonValue(value: unknown): string {
    if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
    if (Array.isArray(value)) return `[${value.map((item) => this.serializeModelArrayJsonValue(item)).join(',')}]`;

    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .filter((key) => record[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${this.serializeModelArrayJsonValue(record[key])}`)
      .join(',')}}`;
  }

  public createModelArrayCanonicalStringSignature(value: string): string {
    const existingId = this.modelArrayCanonicalSignatureIds.get(value);
    if (existingId !== undefined) return `s${existingId}`;
    const nextId = ++this.modelArrayCanonicalSignatureSequence;
    this.modelArrayCanonicalSignatureIds.set(value, nextId);
    return `s${nextId}`;
  }

  public createModelArrayParameterVariantKey(sourceEntityId: string, renderSignature: string): string {
    return `${sourceEntityId}\u0000${renderSignature}`;
  }

  /** 脚本异步刷新期间只保留宿主的脚本可见性，禁止它和上一份有效批次同时参与绘制。 */
  public beginModelArrayHostRenderSuppression(model: ModelRuntimeEntry): void {
    if (this.updatesStopped) return;
    if (!model.root.isDisposed()) this.pendingModelArrayVariantRenderSuppressions.add(model.root);
  }

  /** 脚本完成并原子提交新批次后，结束宿主的逐帧渲染屏蔽。 */
  public endModelArrayHostRenderSuppression(model: ModelRuntimeEntry): void {
    const root = model.root;
    this.pendingModelArrayVariantRenderSuppressions.delete(root);
    if (this.suppressedModelArrayVariantRootsThisFrame.delete(root) && !root.isDisposed()) {
      root.setEnabled(true);
    }
  }

  /** 在 onBeforeActiveMeshesEvaluation 中临时禁用 pending 宿主；脚本编译和生命周期在帧间仍读取完整启用状态。 */
  public suppressPendingModelArrayVariantHostsForRender(): void {
    if (this.updatesStopped) return;
    this.restoreSuppressedModelArrayVariantHostsAfterRender();
    for (const root of this.pendingModelArrayVariantRenderSuppressions) {
      if (root.isDisposed() || !root.isEnabled(false)) continue;
      root.setEnabled(false);
      this.suppressedModelArrayVariantRootsThisFrame.add(root);
    }
  }

  /** 每帧渲染完成后立即恢复宿主，避免临时渲染状态污染参数脚本基线。 */
  public restoreSuppressedModelArrayVariantHostsAfterRender(): void {
    for (const root of this.suppressedModelArrayVariantRootsThisFrame) {
      if (!root.isDisposed()) root.setEnabled(true);
    }
    this.suppressedModelArrayVariantRootsThisFrame.clear();
  }

  /** 参数变体异步 ready 后合并同一源的多次请求，并在微任务中完成最终原子换批。 */
  public scheduleModelArraySourceResync(
    sourceEntityId: string,
    parameterOnlyChangedEntityId?: string,
  ): void {
    if (this.updatesStopped) return;
    const nextChangedEntityId = parameterOnlyChangedEntityId ?? null;
    if (this.pendingModelArraySourceResyncs.has(sourceEntityId)) {
      const pendingChangedEntityId = this.pendingModelArraySourceResyncs.get(sourceEntityId) ?? null;
      if (pendingChangedEntityId !== nextChangedEntityId) {
        // 同一微任务窗口内出现不同变化来源时不能再假设只有一个参数实体变化。
        this.pendingModelArraySourceResyncs.set(sourceEntityId, null);
      }
      return;
    }

    this.pendingModelArraySourceResyncs.set(sourceEntityId, nextChangedEntityId);
    queueMicrotask(() => {
      if (this.updatesStopped || !this.pendingModelArraySourceResyncs.has(sourceEntityId)) return;
      const changedEntityId = this.pendingModelArraySourceResyncs.get(sourceEntityId) ?? undefined;
      this.pendingModelArraySourceResyncs.delete(sourceEntityId);
      const sourceModel = this.dependencies.assets.models.get(sourceEntityId);
      const sourceEntity = sourceModel?.entitySnapshot;
      if (!sourceModel || !sourceEntity?.components.modelAsset || sourceEntity.components.modelArrayInstance) return;
      this.syncModelArrayBatch(sourceEntity, sourceModel, changedEntityId);
      this.syncModelArrayTelemetryProxies();
      this.dependencies.selection.rebuildModelSelectionOutline();
    });
  }

  /** 在运行态脚本或遥测修改前恢复当前阵列宿主；返回是否需要在修改后重提批次。 */
  public prepareModelArrayRuntimeMutation(model: ModelRuntimeEntry): boolean {
    if (this.updatesStopped) return false;
    if (!model.modelArrayBatch && model.modelArraySuspendedMeshes.size === 0) return false;
    const variant = [...this.dependencies.variants.modelArrayParameterVariants.values()].find((item) => item.model === model);
    if (variant) this.dependencies.variants.restoreModelArrayParameterVariantHost(variant);
    this.dependencies.assets.restoreModelArrayHostMeshes(model);
    model.root.setEnabled(true);
    return true;
  }

  /**
   * 运行态脚本/遥测可能改变 Transform、显隐、材质或增删 Mesh；重新收集宿主并更新当前参数组，
   * Geometry、网格集合和材质身份未变时仅改写矩阵，不重复创建批次。
   */
  public refreshModelArrayRuntimeRepresentation(model: ModelRuntimeEntry): void {
    if (this.updatesStopped) return;
    if (!model.modelArrayBatch && model.modelArraySuspendedMeshes.size === 0) return;
    const variant = [...this.dependencies.variants.modelArrayParameterVariants.values()].find((item) => item.model === model);
    if (variant) {
      const activeVariant = this.dependencies.variants.modelArrayParameterVariants.get(variant.key);
      if (!activeVariant || activeVariant.model !== model) return;
      const representative = activeVariant.entities.find((entity) => entity.id === activeVariant.representativeEntityId)
        ?? activeVariant.entities[0];
      if (!representative) return;
      this.dependencies.assets.refreshModelMeshes(model, {
        modelArrayParameterVariant: true,
        modelArraySourceEntityId: activeVariant.sourceEntityId,
      });
      this.dependencies.variants.hideModelArrayParameterVariantHost(activeVariant);
      this.syncModelArrayBatchForEntities(representative, model, activeVariant.entities, [], {
        sourceEntityId: activeVariant.sourceEntityId,
        namePrefix: '__modelArrayParameterVariantThinInstance',
        variantKey: activeVariant.key,
        renderSignature: activeVariant.renderSignature,
        resolveLayerMask: (mesh) => activeVariant.sourceLayerMasks.get(mesh.uniqueId) ?? mesh.layerMask,
      });
      for (const entity of activeVariant.entities) Reflect.apply(this.context.onModelMeasurementChanged, this.context.callbackReceiver, [entity.id]);
      return;
    }

    const entity = model.entitySnapshot;
    const modelAsset = entity?.components.modelAsset;
    if (!entity || !modelAsset || entity.components.modelArrayInstance) return;
    this.dependencies.assets.refreshModelEntityMeshes(entity, model);
    const sourceRenderSignature = this.createModelArrayRenderSignature(
      modelAsset,
      entity.components.telemetryBinding,
    );
    const baseInstances = [...this.modelArrayInstanceEntities.values()].filter((instanceEntity) => {
      if (instanceEntity.components.modelArrayInstance?.sourceEntityId !== entity.id) return false;
      const instanceAsset = instanceEntity.components.modelAsset;
      return !instanceAsset || this.createModelArrayRenderSignature(
        instanceAsset,
        instanceEntity.components.telemetryBinding,
      ) === sourceRenderSignature;
    });
    this.syncModelArrayBatchForEntities(
      entity,
      model,
      [entity, ...baseInstances],
      entity.components.modelArray?.items ?? [],
      {
        sourceEntityId: entity.id,
        namePrefix: '__modelArrayThinInstance',
        renderSignature: sourceRenderSignature,
      },
    );
    Reflect.apply(this.context.onModelMeasurementChanged, this.context.callbackReceiver, [entity.id]);
    for (const instanceEntity of baseInstances) Reflect.apply(this.context.onModelMeasurementChanged, this.context.callbackReceiver, [instanceEntity.id]);
  }

  /** 判断当前批次是否已经承载给定视觉签名的完整 Geometry。 */
  public isModelArrayBatchCurrent(model: ModelRuntimeEntry, renderSignature: string): boolean {
    return Boolean(
      model.modelArrayBatch
      && model.modelArraySourceSignature.startsWith(`${renderSignature}|representation:original-geometry|`),
    );
  }

  /** 基础源和参数变体共用的矩阵批次提交路径。 */
  public syncModelArrayBatchForEntities(
    entity: Entity,
    model: ModelRuntimeEntry,
    instanceEntities: readonly Entity[],
    legacyItems: ReadonlyArray<NonNullable<Entity['components']['modelArray']>['items'][number]>,
    options: {
      sourceEntityId: string;
      namePrefix: string;
      renderSignature: string;
      variantKey?: string;
      resolveLayerMask?: (mesh: AbstractMesh) => number;
      parameterOnlyChangedEntityId?: string;
    },
  ): void {
    if (this.updatesStopped) return;
    const totalInstanceCount = instanceEntities.length + legacyItems.length;
    if (totalInstanceCount === 0) {
      this.disposeModelArrayBatch(model);
      model.modelArrayFailureSignature = '';
      if (options.variantKey) this.dependencies.assets.suspendModelArrayHost(model);
      else this.dependencies.assets.applyModelInteractivity(model, entity.id);
      return;
    }
    if (!model.assetHandle || !model.measurementReady) return;

    // 整机阵列接管前先归还动静批次的原件。不能在 onSettled 之后再恢复，否则会把已挂起的宿主重新加入场景。
    this.dependencies.telemetry.motionStaticBatchRuntime.markModelDirty(model);

    // 必须与聚焦/测量共用同一份有效可见几何：参数脚本关闭部件后，隐藏 Mesh 不能继续留在阵列批次中。
    // 有效集合变化会同步改变 sourceSignature，避免参数快速路径复用包含旧几何的批次。
    const ledOverlayOnly = this.dependencies.telemetry.telemetryPreviewActive && isLedRuntimeModel(model);
    const sourceMeshes = model.meshes.filter((mesh) => this.dependencies.bounds.isModelBoundsMesh(model, mesh)
      && (!ledOverlayOnly || !/^Box010(?:\.|_|$)/i.test(mesh.name)));
    const hasSourceGeometry = model.meshes.some((mesh) => (
      !mesh.isDisposed() && mesh.getTotalVertices() > 0
    ));
    // 批次 Geometry 与脚本宿主隔离；参数或脚本输入变化时必须重建，才能复制最新顶点数据。
    // 文案等脚本可能释放并替换材质，材质身份也必须失效旧批次，避免宿主隐藏后渲染已释放资源。
    const sourceSignature = `${options.renderSignature}|representation:original-geometry|${sourceMeshes
      .map((mesh) => `${mesh.uniqueId}:${mesh.geometry?.uniqueId ?? 0}:${mesh.material?.uniqueId ?? 0}:${mesh instanceof Mesh ? mesh.thinInstanceCount : 0}`)
      .join('|')}`;
    const failureSignature = `${options.variantKey ?? 'base'}:${sourceSignature}:${totalInstanceCount}`;

    if (sourceMeshes.length === 0) {
      // 全部原始几何仍存在但被参数脚本隐藏时，旧批次会与聚焦 bounds 脱节，必须立即移除。
      if (hasSourceGeometry) {
        this.disposeModelArrayBatch(model);
        this.dependencies.assets.suspendModelArrayHost(model);
        model.modelArrayFailureSignature = '';
        return;
      }
      if (model.modelArrayBatch) this.dependencies.assets.suspendModelArrayHost(model);
      else if (options.variantKey) this.dependencies.assets.suspendModelArrayHost(model);
      else this.dependencies.assets.applyModelInteractivity(model, entity.id);
      this.reportModelArrayBatchFailure(entity, model, failureSignature, '参数脚本执行后没有可渲染 Mesh，已保留上一份有效阵列');
      return;
    }

    const parameterOnlyChangedEntityId = options.parameterOnlyChangedEntityId;
    if (
      parameterOnlyChangedEntityId
      && model.modelArrayBatch
      && model.modelArraySourceSignature === sourceSignature
    ) {
      const shouldContainChangedEntity = instanceEntities.some((instance) => (
        instance.id === parameterOnlyChangedEntityId && this.dependencies.document.isEntityVisible(instance.id)
      )) || (
        legacyItems.length > 0
        && entity.id === parameterOnlyChangedEntityId
        && this.dependencies.document.isEntityVisible(entity.id)
      );
      if (model.modelArrayBatch.hasEntityId(parameterOnlyChangedEntityId) === shouldContainChangedEntity) {
        // 参数值变化未改变当前批次成员、Transform、显隐或拾取状态，复用既有 GPU 矩阵缓冲。
        model.modelArrayFailureSignature = '';
        this.dependencies.assets.suspendModelArrayHost(model);
        this.dependencies.transforms.refreshGroupTransformPreviewTargets();
        return;
      }
    }

    const visibleInstances = instanceEntities
      .filter((instanceEntity) => this.dependencies.document.isEntityVisible(instanceEntity.id))
      .map((instanceEntity) => ({
        entityId: instanceEntity.id,
        transform: instanceEntity.components.transform,
        pickable: this.dependencies.document.isEntityScenePickable(instanceEntity.id),
      }));
    // 兼容尚未经过反序列化迁移的内存场景；旧隐藏项继续映射回源实体。
    for (const item of legacyItems) {
      if (!this.dependencies.document.isEntityVisible(entity.id)) continue;
      visibleInstances.push({
        entityId: entity.id,
        transform: {
          ...entity.components.transform,
          position: {
            x: entity.components.transform.position.x + item.offset.x,
            y: entity.components.transform.position.y + item.offset.y,
            z: entity.components.transform.position.z + item.offset.z,
          },
        },
        pickable: this.dependencies.document.isEntityScenePickable(entity.id),
      });
    }

    const batchToken = this.dependencies.readiness.loadDiagnostics.beginTraceTask('modelArrayBatch', { entityId: entity.id });
    let batchFailed = true;
    try {
      model.root.computeWorldMatrix(true);
      if (!model.modelArrayBatch || model.modelArraySourceSignature !== sourceSignature) {
        let candidate: EntityArrayThinInstanceBatch | null = null;
        try {
          candidate = EntityArrayThinInstanceBatch.create(options.sourceEntityId, sourceMeshes, {
            interactive: true,
            mergeStaticMeshesByMaterial: true,
            sourceRootWorldMatrix: model.root.getWorldMatrix().clone(),
            metadata: {
              modelArraySourceEntityId: options.sourceEntityId,
              ...(options.variantKey ? { modelArrayParameterVariant: true } : {}),
            },
            namePrefix: options.namePrefix,
            resolveLayerMask: options.resolveLayerMask,
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          Reflect.apply(this.context.pushLog, this.context.callbackReceiver, [`模型“${entity.name}”阵列批次创建失败：${message}`]);
        }

        if (!candidate || !candidate.updateEntityTransforms(model.root.getWorldMatrix().clone(), visibleInstances)) {
          candidate?.dispose();
          if (model.modelArrayBatch) this.dependencies.assets.suspendModelArrayHost(model);
          else if (options.variantKey) this.dependencies.assets.suspendModelArrayHost(model);
          else this.dependencies.assets.applyModelInteractivity(model, entity.id);
          this.reportModelArrayBatchFailure(
            entity,
            model,
            failureSignature,
            candidate
              ? '矩阵数量超过保护上限、Transform 非法或参数脚本输出 Mesh 不支持批量实例，已保留上一份有效阵列'
              : '参数脚本输出 Mesh 不支持批量实例，已保留上一份有效阵列',
          );
          return;
        }

        const previousBatch = model.modelArrayBatch;
        model.modelArrayBatch = candidate;
        model.modelArraySourceSignature = sourceSignature;
        for (const mesh of candidate.meshes) this.modelArrayBatchByMeshUniqueId.set(mesh.uniqueId, candidate);
        if (previousBatch) this.disposeModelArrayBatchResources(previousBatch);
      } else if (!model.modelArrayBatch.updateEntityTransforms(model.root.getWorldMatrix().clone(), visibleInstances)) {
        this.dependencies.assets.suspendModelArrayHost(model);
        this.reportModelArrayBatchFailure(
          entity,
          model,
          failureSignature,
          '矩阵数量超过保护上限、Transform 非法或参数脚本输出 Mesh 不支持批量实例，已保留上一份有效阵列',
        );
        return;
      }

      for (const mesh of model.modelArrayBatch.meshes) {
        this.modelArrayBatchByMeshUniqueId.set(mesh.uniqueId, model.modelArrayBatch);
      }
      model.modelArrayFailureSignature = '';
      this.dependencies.assets.suspendModelArrayHost(model);
      this.dependencies.transforms.refreshGroupTransformPreviewTargets();
      batchFailed = false;
    } finally {
      batchToken?.end(batchFailed ? 'error' : 'ok', batchFailed ? 'operation-failed' : undefined);
    }
  }

  /** 同一失败形态只记录一次，避免场景同步循环刷屏。 */
  public reportModelArrayBatchFailure(
    entity: Entity,
    model: ModelRuntimeEntry,
    failureSignature: string,
    reason: string,
  ): void {
    if (model.modelArrayFailureSignature === failureSignature) return;
    model.modelArrayFailureSignature = failureSignature;
    Reflect.apply(this.context.pushLog, this.context.callbackReceiver, [`模型“${entity.name}”矩阵阵列创建失败：${reason}。`]);
  }

  /** 释放一个正式矩阵阵列批次的隔离 Geometry，但保留源模型几何、材质和纹理。 */
  public disposeModelArrayBatchResources(modelArrayBatch: EntityArrayThinInstanceBatch): void {
    this.dependencies.selection.outlinedModelArrayBatches.delete(modelArrayBatch);
    for (const mesh of modelArrayBatch.meshes) {
      this.modelArrayBatchByMeshUniqueId.delete(mesh.uniqueId);
    }
    runSceneRuntimeCleanup(this.context, '模型阵列批次', () => modelArrayBatch.dispose());
  }

  public disposeModelArrayBatch(model: ModelRuntimeEntry): void {
    if (!model.modelArrayBatch) {
      model.modelArraySourceSignature = '';
      return;
    }

    const modelArrayBatch = model.modelArrayBatch;
    model.modelArrayBatch = null;
    model.modelArraySourceSignature = '';
    this.disposeModelArrayBatchResources(modelArrayBatch);
    if (!this.updatesStopped) this.dependencies.transforms.refreshGroupTransformPreviewTargets();
  }

  /** 根据逻辑实体直接定位所属矩阵批次，避免选择变化扫描全部源模型和参数变体。 */
  public resolveModelArrayBatchForEntityId(entityId: string): EntityArrayThinInstanceBatch | null {
    const parameterVariant = this.dependencies.variants.modelArrayParameterVariantByEntityId.get(entityId);
    if (parameterVariant?.model.modelArrayBatch) return parameterVariant.model.modelArrayBatch;

    const sourceBatch = this.dependencies.assets.models.get(entityId)?.modelArrayBatch;
    if (sourceBatch) return sourceBatch;

    const instanceEntity = this.modelArrayInstanceEntities.get(entityId);
    const sourceEntityId = instanceEntity?.components.modelArrayInstance?.sourceEntityId;
    return sourceEntityId ? this.dependencies.assets.models.get(sourceEntityId)?.modelArrayBatch ?? null : null;
  }
  /** 按原构造顺序连接此领域的资源与回调。 */
  initializeModelArrayVariantRenderSuppressionObserver(): void {
    if (this.updatesStopped || this.modelArrayVariantRenderSuppressionObserver) return;
    this.modelArrayVariantRenderSuppressionObserver = this.context.scene.onBeforeActiveMeshesEvaluationObservable.add(() => {
      this.suppressPendingModelArrayVariantHostsForRender();
    });
  }

  /** 按原构造顺序连接此领域的资源与回调。 */
  initializeModelArrayVariantRenderRestoreObserver(): void {
    if (this.updatesStopped || this.modelArrayVariantRenderRestoreObserver) return;
    this.modelArrayVariantRenderRestoreObserver = this.context.scene.onAfterRenderObservable.add(() => {
      this.restoreSuppressedModelArrayVariantHostsAfterRender();
    });
  }

}
