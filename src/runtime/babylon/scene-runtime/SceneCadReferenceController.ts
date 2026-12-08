
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { Color4 } from '@babylonjs/core/Maths/math.color.js';
import { Quaternion } from '@babylonjs/core/Maths/math.vector.js';
import { LinesMesh } from '@babylonjs/core/Meshes/linesMesh.js';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData.js';
import '@babylonjs/core/Meshes/thinInstanceMesh.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import type { Entity } from '../../../editor/model/Entity';
import { mapAgvPointToScene } from '../../../editor/model/agvMap';
import { getAgvMapPlane } from '../agv/agvMapPlane';
import { createCadReferenceAnnotationMeshes } from './cadReferenceAnnotationMeshes';
import { createCadReferenceFillMesh } from './cadReferenceFillMesh';
import type { CadReferenceComponent } from '../../../editor/model/components';
import { CAD_REFERENCE_DEFAULT_LINE_COLOR, CAD_REFERENCE_LARGE_FILE_GEOMETRY_BUDGET, CAD_REFERENCE_LARGE_FILE_THRESHOLD_BYTES, consumeCadReferenceParseResult, type CadReferenceParseResult } from '../../../editor/cad/cadReferenceCore';
import { createCadReferenceDxfWorkerTask, shouldParseCadReferenceDxfInWorker } from '../../../editor/cad/cadReferenceWorkerClient';
import { publishCadReferenceLoadStatus, forgetCadReferenceLoadStatus, registerCadReferenceLoadCancellation } from '../../../editor/cad/cadReferenceLoadStatus';
import { CAD_REFERENCE_MAX_BATCH_POINTS, CAD_REFERENCE_MAX_BATCH_POLYLINES } from '../../../editor/cad/cadReferenceGeometryPolicy';
import { mergeCadReferenceRenderLayers } from '../../../editor/cad/cadReferenceRenderLayers';
import { decodeCadDxfBytes } from '../../../editor/cad/cadTextEncoding';
import { waitForSceneRenderReady } from '../sceneRenderReadiness';
import { sanitizeBabylonName } from '../runtimeValueUtils';
import { resolveRuntimeAssetUrl } from '../../assets/editorAssetUrl';
import type { SceneRuntimeContext } from './SceneRuntimeContext';
import { runSceneRuntimeCleanup } from './sceneRuntimeCleanup';
import type { SceneMeshPresentationController } from './SceneMeshPresentationController';
import type { ModelAssetRuntimeController } from './ModelAssetRuntimeController';
import type { SceneTransformPreviewController } from './SceneTransformPreviewController';
import type { SceneDocumentController } from './SceneDocumentController';
import { type CadReferenceRuntimeEntry } from './sceneRuntimeTypes';

/** 此领域仅能访问明确列出的协作能力，资源与缓存由所属 Controller 持有。 */
type Dependencies = {
  readonly presentation: Pick<SceneMeshPresentationController, 'applyTransform' | 'readColor'>;
  readonly assets: Pick<ModelAssetRuntimeController, 'modelLoadSequence'>;
  readonly transforms: Pick<SceneTransformPreviewController, 'clearEntityArrayPreviewIfSource' | 'refreshGroupTransformPreviewTargets'>;
  readonly document: Pick<SceneDocumentController, 'isEntityVisible'>;
};


const ABSOLUTE_URL_SCHEME_PATTERN = /^[a-z][a-z\d+.-]*:/i;
/** 深色视口中若 DXF 图层原色过暗（如纯黑），回退默认线色避免线稿隐身；用户手动改色时始终尊重选色。 */
const CAD_LAYER_MIN_RELATIVE_LUMINANCE = 0.06;
const CAD_LAYER_MIN_CHANNEL_VALUE = 0.2;
/** WebGL2 将 0xFFFF (65535) 保留为图元重启索引，顶点数超出该阈值时切换 Uint32Array 避免索引回绕。 */
const CAD_UINT16_MAX_SAFE_VERTICES = 65_535;

/** 供 Web Worker 使用的资产 URL 须解析为绝对地址，避免相对路径按 worker 脚本目录错误拼接。 */
function resolveCadReferenceWorkerAssetUrl(sourceUrl: string): string {
  const resolved = resolveRuntimeAssetUrl(sourceUrl);
  if (ABSOLUTE_URL_SCHEME_PATTERN.test(resolved)) return resolved;
  const base = globalThis.document?.baseURI ?? globalThis.location?.href;
  if (!base) return resolved;
  try {
    return new URL(resolved, base).href;
  } catch {
    return resolved;
  }
}

/** SceneCadReferenceController 的资源、状态及取消/释放操作在同一领域内维护。 */
export class SceneCadReferenceController {
  constructor(private readonly context: SceneRuntimeContext, private readonly dependencies: Dependencies) {}

  public readonly cadReferences = new Map<string, CadReferenceRuntimeEntry>();
  private updatesStopped = false;
  private modelEntranceHidden = false;
  private disposed = false;
  private readonly stoppedLoads = new WeakSet<CadReferenceRuntimeEntry>();
  private readonly disposedReferences = new WeakSet<CadReferenceRuntimeEntry>();

  /** CAD 线稿异步挂在根节点下，入场门控不改变文档中的显隐。 */
  setModelEntranceHidden(hidden: boolean): void {
    if (this.updatesStopped || this.modelEntranceHidden === hidden) return;
    this.modelEntranceHidden = hidden;
    for (const [entityId, reference] of this.cadReferences) {
      this.applyCadReferenceInteractivity(reference, entityId);
    }
  }

  /** 先封闭新加载并取消在途任务，线稿保留到对应的资源释放阶段。 */
  stopUpdates(): void {
    if (this.updatesStopped) return;
    this.updatesStopped = true;
    for (const [entityId, reference] of this.cadReferences) {
      runSceneRuntimeCleanup(this.context, `CAD 加载 ${entityId}`, () => this.cancelCadReferenceLoad(reference));
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopUpdates();
    for (const [entityId, reference] of [...this.cadReferences]) {
      runSceneRuntimeCleanup(this.context, `CAD 参考图 ${entityId}`, () => this.disposeCadReference(entityId, reference));
    }
    this.cadReferences.clear();
  }

  /** 同步 CAD/DXF 网格参考层，线稿不可拾取，只作为建模布局底图。 */
  public syncCadReferenceEntity(entity: Entity): void {
    if (this.updatesStopped) return;
    const reference = entity.components.cadReference;
    if (!reference) return;
    const existing = this.cadReferences.get(entity.id);
    if (existing && (existing.sourceUrl !== reference.sourceUrl || existing.unitScaleToMeters !== reference.unitScaleToMeters
      || Boolean(existing.drawingRoot) !== Boolean(reference.agvMapOrigin))) {
      this.disposeCadReference(entity.id, existing);
    }
    const current = this.cadReferences.get(entity.id);
    if (current) {
      this.dependencies.presentation.applyTransform(current.root, entity.components.transform);
      this.syncAgvDrawingPlacement(current, entity);
      this.applyCadReferenceStyle(current, reference);
      this.applyCadReferenceInteractivity(current, entity.id);
      return;
    }
    const root = new TransformNode(entity.id + '_cadReferenceRoot', this.context.scene);
    this.dependencies.presentation.applyTransform(root, entity.components.transform);
    const drawingRoot = reference.agvMapOrigin ? new TransformNode(entity.id + '_agvCadDrawing', this.context.scene) : undefined;
    if (drawingRoot) drawingRoot.parent = root;
    const pending: CadReferenceRuntimeEntry = {
      drawingRoot,
      sourceUrl: reference.sourceUrl, unitScaleToMeters: reference.unitScaleToMeters,
      root, lineMeshes: [], highlighted: false, loadToken: ++this.dependencies.assets.modelLoadSequence,
      lineColor: reference.lineColor, opacity: reference.opacity, geometryReady: false,
      cancelLoad: null, abortController: new AbortController(), unregisterCancellation: () => undefined,
    };
    this.cadReferences.set(entity.id, pending);
    this.syncAgvDrawingPlacement(pending, entity);
    pending.unregisterCancellation = registerCadReferenceLoadCancellation(entity.id, () => {
      if (!this.isActiveCadReferenceLoad(entity.id, pending)) return;
      this.stopCadReferenceLoad(pending);
      publishCadReferenceLoadStatus({ entityId: entity.id, sourceUrl: reference.sourceUrl, state: 'canceled', percent: 0, detail: 'CAD 加载已取消。' });
    });
    this.applyCadReferenceInteractivity(pending, entity.id);
    publishCadReferenceLoadStatus({ entityId: entity.id, sourceUrl: reference.sourceUrl, state: 'loading', percent: 0, detail: '正在加载 CAD 参考图...' });
    void this.loadCadReferenceGeometry(entity.id, pending, reference).catch(error => {
      if (!this.isActiveCadReferenceLoad(entity.id, pending) || pending.abortController.signal.aborted) return;
      const detail = 'CAD 参考图加载失败：' + (error instanceof Error ? error.message : String(error));
      Reflect.apply(this.context.pushLog, this.context.callbackReceiver, [detail]);
      this.stopCadReferenceLoad(pending);
      publishCadReferenceLoadStatus({ entityId: entity.id, sourceUrl: reference.sourceUrl, state: 'error', percent: 100, detail });
    });
  }

  /** CAD 的局部几何以图纸中心为零，AGV 地图以原始坐标系的原点为零。 */
  private syncAgvDrawingPlacement(entry: CadReferenceRuntimeEntry, entity: Entity): void {
    const drawing = entry.drawingRoot;
    const origin = entity.components.cadReference?.agvMapOrigin;
    const map = entity.components.agvMap;
    if (!drawing || !origin || !map) return;
    const position = mapAgvPointToScene(origin, map);
    const { right, up, forward } = getAgvMapPlane(map);
    drawing.position.set(position.x, position.y, position.z);
    drawing.rotationQuaternion = Quaternion.RotationQuaternionFromAxis(right, up, forward);
    drawing.scaling.setAll(map.scale);
    drawing.setEnabled(map.showBaseMap && map.mapId === map.importedMap?.id);
  }

  /** 新导入复用缓存；重开同时检查元数据和响应长度，旧场景未知大小走安全后台路径。 */
  public async loadCadReferenceGeometry(entityId: string, pending: CadReferenceRuntimeEntry, reference: CadReferenceComponent): Promise<void> {
    if (!this.isActiveCadReferenceLoad(entityId, pending)) return;
    const signal = pending.abortController.signal;
    const includeAnnotations = Boolean(reference.agvMapOrigin);
    let geometry = consumeCadReferenceParseResult(reference.sourceUrl, reference.unitScaleToMeters, includeAnnotations);
    if (!geometry) {
      const useWorker = shouldParseCadReferenceDxfInWorker(reference.sourceFileSizeBytes, { importMode: reference.importMode, preferSafeUnknownSize: true, includeAnnotations })
        || reference.polylineCount >= CAD_REFERENCE_LARGE_FILE_GEOMETRY_BUDGET.maxPolylines * 0.5
        || reference.pointCount >= CAD_REFERENCE_LARGE_FILE_GEOMETRY_BUDGET.maxPoints * 0.5;
      const parseInWorker = async (): Promise<CadReferenceParseResult> => {
        const task = createCadReferenceDxfWorkerTask(resolveCadReferenceWorkerAssetUrl(reference.sourceUrl), progress => {
          if (!this.isActiveCadReferenceLoad(entityId, pending)) return;
          publishCadReferenceLoadStatus({ entityId, sourceUrl: reference.sourceUrl, state: 'loading', ...progress });
        }, reference.unitScaleToMeters, { signal, includeAnnotations });
        pending.cancelLoad = task.cancel;
        return task.promise;
      };
      if (useWorker) geometry = await parseInWorker();
      else {
        const response = await fetch(resolveRuntimeAssetUrl(reference.sourceUrl), { signal });
        if (!this.isActiveCadReferenceLoad(entityId, pending)) return;
        if (!response.ok) throw new Error('读取 CAD 文件失败：HTTP ' + response.status);
        const headerSize = Number(response.headers.get('content-length') ?? 0);
        if (!Number.isFinite(headerSize) || headerSize <= 0 || headerSize >= CAD_REFERENCE_LARGE_FILE_THRESHOLD_BYTES) {
          await response.body?.cancel();
          if (!this.isActiveCadReferenceLoad(entityId, pending)) return;
          geometry = await parseInWorker();
        } else {
          const bytes = await response.arrayBuffer();
          if (!this.isActiveCadReferenceLoad(entityId, pending)) return;
          const content = decodeCadDxfBytes(new Uint8Array(bytes));
          const { parseCadReferenceDxf } = await import('../../../editor/cad/cadReferenceParser');
          if (!this.isActiveCadReferenceLoad(entityId, pending) || signal.aborted) return;
          geometry = parseCadReferenceDxf(content, { unitScaleToMeters: reference.unitScaleToMeters });
        }
      }
    }
    if (!this.isActiveCadReferenceLoad(entityId, pending) || signal.aborted) return;
    pending.cancelLoad = null;
    await this.applyCadReferenceGeometry(entityId, pending, geometry);
  }

  /** 先使任务失效，再逐项取消；某个注销或取消失败不能阻断其它任务与几何的清理。 */
  private cancelCadReferenceLoad(cadReference: CadReferenceRuntimeEntry): void {
    if (this.stoppedLoads.has(cadReference)) return;
    this.stoppedLoads.add(cadReference);
    const unregister = cadReference.unregisterCancellation;
    const cancel = cadReference.cancelLoad;
    cadReference.unregisterCancellation = () => undefined;
    cadReference.cancelLoad = null;
    const label = cadReference.root.name;
    runSceneRuntimeCleanup(this.context, `CAD 取消入口 ${label}`, () => unregister());
    runSceneRuntimeCleanup(this.context, `CAD 请求 ${label}`, () => cadReference.abortController.abort());
    runSceneRuntimeCleanup(this.context, `CAD 解析任务 ${label}`, () => cancel?.());
  }

  /** 停止后台和构建任务，保留终止记录，避免其它实体编辑自动重试大图。 */
  public stopCadReferenceLoad(cadReference: CadReferenceRuntimeEntry): void {
    this.cancelCadReferenceLoad(cadReference);
    const meshes = cadReference.lineMeshes.splice(0);
    cadReference.geometryReady = false;
    cadReference.contentBounds = undefined;
    for (const [index, lineMesh] of meshes.entries()) {
      runSceneRuntimeCleanup(this.context, `CAD 线稿 ${cadReference.root.name}/${index}`, () => lineMesh.dispose());
    }
    for (const mesh of cadReference.surfaces?.splice(0) ?? []) {
      runSceneRuntimeCleanup(this.context, mesh.name, () => mesh.dispose());
    }
  }

  /** 释放 CAD 参考图的所有线稿 Mesh 与根节点。 */
  public disposeCadReference(entityId: string, cadReference: CadReferenceRuntimeEntry): void {
    if (this.disposedReferences.has(cadReference)) return;
    this.disposedReferences.add(cadReference);
    if (this.cadReferences.get(entityId) === cadReference) this.cadReferences.delete(entityId);
    runSceneRuntimeCleanup(this.context, `CAD 阵列预览 ${entityId}`, () => this.dependencies.transforms.clearEntityArrayPreviewIfSource(entityId));
    this.stopCadReferenceLoad(cadReference);
    runSceneRuntimeCleanup(this.context, `CAD 图纸节点 ${entityId}`, () => cadReference.drawingRoot?.dispose());
    runSceneRuntimeCleanup(this.context, `CAD 根节点 ${entityId}`, () => cadReference.root.dispose(true));
    runSceneRuntimeCleanup(this.context, `CAD 加载状态 ${entityId}`, () => forgetCadReferenceLoadStatus(entityId));
  }

  /** 根据解析后的紧凑 CAD 几何分批创建 Babylon 线稿，避免大图纸制造海量 Vector3 临时对象。 */
  public async applyCadReferenceGeometry(
    entityId: string,
    cadReference: CadReferenceRuntimeEntry,
    geometry: CadReferenceParseResult,
  ): Promise<void> {
    if (!this.isActiveCadReferenceLoad(entityId, cadReference)) return;
    const maxBatchPointCount = CAD_REFERENCE_MAX_BATCH_POINTS;
    const maxBatchPolylineCount = CAD_REFERENCE_MAX_BATCH_POLYLINES;
    const renderLayers = mergeCadReferenceRenderLayers(geometry.layers);
    let completedBatches = 0;

    for (const layer of renderLayers) {
      if (!this.isActiveCadReferenceLoad(entityId, cadReference)) return;
      if (layer.isChunk) {
        this.createCadReferenceLineBatch(entityId, cadReference, layer.name, completedBatches,
          layer.positions, layer.polylinePointCounts, layer.instanceMatrices);
        completedBatches += 1;
        publishCadReferenceLoadStatus({ entityId, sourceUrl: cadReference.sourceUrl, state: 'rendering',
          percent: 90 + completedBatches / renderLayers.length * 8,
          detail: '正在创建 CAD 线稿 ' + completedBatches + '/' + renderLayers.length + ' 批...' });
        await this.waitForCadReferenceRenderFrame(cadReference.abortController.signal);
        continue;
      }
      let polylineIndex = 0;
      let pointOffset = 0;
      let batchIndex = 0;

      while (polylineIndex < layer.polylinePointCounts.length) {
        const currentPointCount = layer.polylinePointCounts[polylineIndex];
        if (currentPointCount > maxBatchPointCount) {
          let remainingPointCount = currentPointCount;
          let chunkPointOffset = pointOffset;
          while (remainingPointCount > 1) {
            if (!this.isActiveCadReferenceLoad(entityId, cadReference)) return;
            const chunkPointCount = Math.min(maxBatchPointCount, remainingPointCount);
            this.createCadReferenceLineBatch(
              entityId,
              cadReference,
              layer.name,
              batchIndex,
              layer.positions.subarray(chunkPointOffset * 3, (chunkPointOffset + chunkPointCount) * 3),
              new Uint32Array([chunkPointCount]),
              layer.instanceMatrices,
            );
            batchIndex += 1;
            await this.waitForCadReferenceRenderFrame(cadReference.abortController.signal);

            if (chunkPointCount === remainingPointCount) break;
            chunkPointOffset += chunkPointCount - 1;
            remainingPointCount -= chunkPointCount - 1;
          }

          pointOffset += currentPointCount;
          polylineIndex += 1;
          continue;
        }

        const batchPointOffset = pointOffset;
        const batchPolylineIndex = polylineIndex;
        let batchPointCount = 0;
        let batchPolylineCount = 0;

        while (polylineIndex < layer.polylinePointCounts.length) {
          const polylinePointCount = layer.polylinePointCounts[polylineIndex];
          if (polylinePointCount > maxBatchPointCount) break;
          const exceedsBatchBudget = batchPolylineCount > 0 && (
            batchPolylineCount >= maxBatchPolylineCount
            || batchPointCount + polylinePointCount > maxBatchPointCount
          );
          if (exceedsBatchBudget) break;

          batchPointCount += polylinePointCount;
          batchPolylineCount += 1;
          pointOffset += polylinePointCount;
          polylineIndex += 1;
        }

        if (batchPolylineCount === 0) continue;
        if (!this.isActiveCadReferenceLoad(entityId, cadReference)) return;
        this.createCadReferenceLineBatch(
          entityId,
          cadReference,
          layer.name,
          batchIndex,
          layer.positions.subarray(batchPointOffset * 3, (batchPointOffset + batchPointCount) * 3),
          layer.polylinePointCounts.subarray(batchPolylineIndex, batchPolylineIndex + batchPolylineCount),
          layer.instanceMatrices,
        );
        batchIndex += 1;
        await this.waitForCadReferenceRenderFrame(cadReference.abortController.signal);
      }
    }

    if (!this.isActiveCadReferenceLoad(entityId, cadReference)) return;
    if (cadReference.lineMeshes.length === 0) throw new Error('DXF 中没有可显示的线稿图元。');
    cadReference.contentBounds = geometry.contentBounds;
    cadReference.layerColors = geometry.layerColors;
    const drawingRoot = cadReference.drawingRoot;
    if (drawingRoot) {
      cadReference.surfaces = [];
      if (geometry.fillCircles?.length) {
        cadReference.surfaces.push(createCadReferenceFillMesh(entityId, drawingRoot, geometry.fillCircles));
      }
      if (geometry.annotations?.length) {
        cadReference.surfaces.push(...createCadReferenceAnnotationMeshes(entityId, drawingRoot, geometry.annotations));
      }
    }
    this.applyCadReferenceLineMeshStyle(cadReference);
    this.applyCadReferenceInteractivity(cadReference, entityId);
    this.dependencies.transforms.refreshGroupTransformPreviewTargets();
    publishCadReferenceLoadStatus({ entityId, sourceUrl: cadReference.sourceUrl, state: 'rendering', percent: 99, detail: '正在等待 CAD 首帧显示...' });
    await waitForSceneRenderReady(this.context.scene, cadReference.abortController.signal);
    if (!this.isActiveCadReferenceLoad(entityId, cadReference)) return;
    cadReference.geometryReady = true;
    publishCadReferenceLoadStatus({ entityId, sourceUrl: cadReference.sourceUrl, state: 'ready', percent: 100, detail: 'CAD 参考图已显示。' });
  }

  /** 判断当前 CAD 分批任务是否仍属于场景中的有效加载记录。 */
  public isActiveCadReferenceLoad(entityId: string, cadReference: CadReferenceRuntimeEntry): boolean {
    const activeEntry = this.cadReferences.get(entityId);
    return !this.updatesStopped && !this.context.scene.isDisposed
      && !this.stoppedLoads.has(cadReference) && !cadReference.abortController.signal.aborted
      && !cadReference.root.isDisposed()
      && activeEntry === cadReference && activeEntry.loadToken === cadReference.loadToken;
  }

  /** 从紧凑点数组直接创建单个受控大小的 CAD LinesMesh，避免二次对象化和通用 Builder 拷贝。 */
  public createCadReferenceLineBatch(
    entityId: string,
    cadReference: CadReferenceRuntimeEntry,
    layerName: string,
    batchIndex: number,
    positions: Float32Array,
    polylinePointCounts: Uint32Array,
    instanceMatrices?: Float32Array,
  ): LinesMesh | null {
    let segmentCount = 0;
    let vertexCount = 0;
    for (const pointCount of polylinePointCounts) {
      vertexCount += pointCount;
      segmentCount += Math.max(0, pointCount - 1);
    }
    if (segmentCount === 0) return null;

    const totalVertices = Math.max(vertexCount, Math.floor(positions.length / 3));
    const indices = totalVertices > CAD_UINT16_MAX_SAFE_VERTICES
      ? new Uint32Array(segmentCount * 2)
      : new Uint16Array(segmentCount * 2);
    let vertexOffset = 0;
    let indexOffset = 0;
    for (const pointCount of polylinePointCounts) {
      for (let pointIndex = 1; pointIndex < pointCount; pointIndex += 1) {
        indices[indexOffset] = vertexOffset + pointIndex - 1;
        indices[indexOffset + 1] = vertexOffset + pointIndex;
        indexOffset += 2;
      }
      vertexOffset += pointCount;
    }

    const lineMesh = new LinesMesh(
      `${entityId}_cadLayer_${sanitizeBabylonName(layerName)}_${batchIndex}`,
      this.context.scene,
      null,
      null,
      undefined,
      false,
      true,
    );
    const vertexData = new VertexData();
    vertexData.positions = positions;
    vertexData.indices = indices;
    vertexData.applyToMesh(lineMesh, false);
    lineMesh.parent = cadReference.drawingRoot ?? cadReference.root;
    if (instanceMatrices && instanceMatrices.length >= 16) {
      lineMesh.thinInstanceSetBuffer('matrix', instanceMatrices, 16, true);
      lineMesh.thinInstanceRefreshBoundingInfo(true);
    }
    lineMesh.computeWorldMatrix(true);
    lineMesh.isPickable = false;
    lineMesh.metadata = { ...(lineMesh.metadata ?? {}), cadReferenceLayer: layerName };
    cadReference.lineMeshes.push(lineMesh);
    return lineMesh;
  }

  /** 在 CAD 批次之间让出一帧，使编辑器输入、进度和重绘保持响应。 */
  public waitForCadReferenceRenderFrame(signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      let frame = 0;
      let timeout: ReturnType<typeof setTimeout>;
      let settled = false;
      const finish = (canceled = false): void => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', abort);
        clearTimeout(timeout);
        if (frame && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
        if (canceled) { const error = new Error('CAD 构建已取消。'); error.name = 'AbortError'; reject(error); }
        else resolve();
      };
      const abort = (): void => finish(true);
      signal.addEventListener('abort', abort, { once: true });
      // 后台标签页可能暂停 RAF；取消及构建调度都不能无限等待。
      timeout = setTimeout(() => finish(), 100);
      if (signal.aborted) abort();
      else if (typeof requestAnimationFrame === 'function') frame = requestAnimationFrame(() => finish());
      else { clearTimeout(timeout); timeout = setTimeout(() => finish(), 0); }
    });
  }

  /** CAD 参考图永远不参与鼠标拾取，只响应 Hierarchy 显隐。 */
  public applyCadReferenceInteractivity(cadReference: CadReferenceRuntimeEntry, entityId: string): void {
    const visible = this.dependencies.document.isEntityVisible(entityId);
    cadReference.root.setEnabled(visible && !this.modelEntranceHidden);

    for (const lineMesh of cadReference.lineMeshes) {
      lineMesh.isPickable = false;
    }
  }

  /** 根据组件显示参数刷新 CAD 参考图线稿颜色和透明度。 */
  public applyCadReferenceStyle(
    cadReference: CadReferenceRuntimeEntry,
    cadReferenceComponent: CadReferenceComponent,
  ): void {
    cadReference.lineColor = cadReferenceComponent.lineColor;
    cadReference.opacity = cadReferenceComponent.opacity;
    this.applyCadReferenceLineMeshStyle(cadReference);
  }

  /** 把 CAD 参考图运行时记录里的最新样式应用到所有线稿 Mesh。 */
  public applyCadReferenceLineMeshStyle(cadReference: CadReferenceRuntimeEntry): void {
    const color = this.dependencies.presentation.readColor(cadReference.lineColor);
    const alpha = Math.min(1, Math.max(0, cadReference.opacity));

    const colorForLayer = (layer: string) => {
      const sourceColor = cadReference.lineColor === CAD_REFERENCE_DEFAULT_LINE_COLOR && cadReference.layerColors?.get(layer);
      if (!sourceColor) return color;
      const parsed = this.dependencies.presentation.readColor(sourceColor);
      const luminance = 0.2126 * parsed.r + 0.7152 * parsed.g + 0.0722 * parsed.b;
      const maxChannel = Math.max(parsed.r, parsed.g, parsed.b);
      return luminance < CAD_LAYER_MIN_RELATIVE_LUMINANCE && maxChannel < CAD_LAYER_MIN_CHANNEL_VALUE
        ? color
        : parsed;
    };
    for (const lineMesh of cadReference.lineMeshes) {
      const lineColor = colorForLayer(lineMesh.metadata?.cadReferenceLayer);
      lineMesh.color = lineColor;
      lineMesh.alpha = alpha;
      // Babylon 9.12 的 thinInstance LinesMesh 先执行 material.bindForSubMesh 再执行 LinesMesh._bind，
      // 预先同步 ShaderMaterial 的 color uniform，确保首帧和改色帧立即可见。
      if (lineMesh.material instanceof ShaderMaterial) {
        lineMesh.material.setColor4('color', new Color4(lineColor.r, lineColor.g, lineColor.b, alpha));
      }
    }
    for (const mesh of cadReference.surfaces ?? []) {
      if (!(mesh.material instanceof StandardMaterial)) continue;
      mesh.material.emissiveColor = colorForLayer(mesh.metadata?.cadReferenceLayer);
      mesh.material.alpha = alpha;
    }
  }
}
