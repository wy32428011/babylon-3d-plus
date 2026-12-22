import { Constants } from '@babylonjs/core/Engines/constants.js';
import { Material } from '@babylonjs/core/Materials/material.js';
import { MultiMaterial } from '@babylonjs/core/Materials/multiMaterial.js';
import { Matrix, Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder.js';
import { CreatePlane } from '@babylonjs/core/Meshes/Builders/planeBuilder.js';
import { CreateSphere } from '@babylonjs/core/Meshes/Builders/sphereBuilder.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import { Scene } from '@babylonjs/core/scene.js';
import type { LocatorComponent, ModelGeneratorComponent, ModelGeneratorRule, ModelGeneratorTarget } from '../../editor/model/components';
import type { EffectRuntimeTarget } from '../../editor/model/effectConfiguration';
import { effectReferenceFromGeneratorTarget } from './GeneratedEffectTargets';
import { countModelMeshTriangles } from './modelTriangleStatistics';
import type { LocatorRuntimeEntry } from './SceneRuntime';
import { createMeshModelGeneratorTarget, createModelGeneratorTargetSignature } from '../../editor/model/modelGenerator';

/** fetch 响应中的单条货物记录（data.result[] 或旧接口 data.records[].result[]） */
export type FetchContainerRecord = {
  containerCode: string;
  containerType: string;
  isEmpty: boolean;
  locType: string;
  row: string;
  column: number;
  layer: number;
  tier: number;
  stackingRow: string;
  stackingColumn: number;
  stackingLayer: number;
};

type CargoInstance = {
  cargoCode: string;
  containerCode: string;
  targetSignature: string;
  target: ModelGeneratorTarget;
  column: number;
  layer: number;
};

type GetLocatorBoxWorldMatrix = (locator: LocatorRuntimeEntry, column: number, layer: number) => Matrix | null;
type LoadModelTemplate = (target: ModelGeneratorTarget) => Promise<{ meshes: Mesh[]; dispose: () => void } | null>;

type EffectInstanceEntry = { target: EffectRuntimeTarget; matrix: Matrix | null; batch?: ThinInstanceBatch; localBounds?: { minimum: Vector3; maximum: Vector3 } };

type PartMeshGroup = {
  primaryMesh: Mesh;
  partitionMeshes: Mesh[];
};

type ThinInstanceBatch = {
  meshes: Mesh[];
  partGroups: PartMeshGroup[];
  materials: Material[];
  instances: CargoInstance[];
  /** 已提交的有效格口矩阵数量；零实例不会按源几何补计一份。 */
  instanceCount: number;
};

const FETCH_SPATIAL_PARTITION_MIN_INSTANCES = 64;
const FETCH_SPATIAL_PARTITION_MIN_SPAN_METERS = 24;
const FETCH_SPATIAL_CELL_METERS = 20;

type ApplyRecordsContext = {
  records: FetchContainerRecord[];
  locatorEntry: LocatorRuntimeEntry;
  locatorComponent: LocatorComponent;
  generatorComponent: ModelGeneratorComponent | null;
  getLocatorBoxWorldMatrix: GetLocatorBoxWorldMatrix;
  loadModelTemplate: LoadModelTemplate;
  generatorId: string | null;
};

/** fetch 渲染格口键，用于设备接管渲染期间的格口抑制。 */
export function createFetchCellKey(column: number, layer: number): string {
  return `${column}-${layer}`;
}

/**
 * 归一 record 的 isEmpty 语义：布尔直接使用；字符串/数字按文本兼容（dataflow 可能发 "false"/0）；
 * 缺失或无法识别时视为非空。isEmpty 仅用于业务簿记（格口抑制解除），不控制渲染；
 * 空/非空拆分显示需显式配置生成规则（attributeName='isEmpty'）。
 */
export function readFetchRecordIsEmpty(record: FetchContainerRecord): boolean {
  const value = (record as unknown as Record<string, unknown>).isEmpty;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true' || normalized === '1') return true;
    if (normalized === 'false' || normalized === '0' || normalized === '') return false;
  }
  return false;
}

export type FetchSharedMaterialPool = {
  acquire: (sourceMaterial: Material, suffix: string) => Material | null;
  release: (material: Material) => void;
};

/**
 * 定位线框 fetch 数据驱动的 thinInstance 渲染运行时。
 * 每个实例只服务一条定位线框：HTTP 请求编排由 SceneRuntime 负责，本类只接收本排 records
 * 并完成规则匹配与 thinInstance 合批渲染。
 */
export class LocatorFetchRuntime {
  private batches = new Map<string, ThinInstanceBatch>();
  /** 设备取货/放货期间接管渲染的格口；对应 thinInstance 暂时跳过。 */
  private suppressedCellKeys = new Set<string>();
  /** 内置货格留存货物的格口：设备放货后由设备侧长期渲染，fetch 不渲染也不在同步后解除。 */
  private retainedCellKeys = new Set<string>();
  private lastApplyContext: ApplyRecordsContext | null = null;
  private batchVersion = 0;
  private disposed = false;
  private modelEntranceHidden = false;
  private missingGeneratorReported = false;
  private applyGeneration = 0;
  private statisticsPhase: 'loading' | 'ready' | 'error' = 'ready';
  private statisticsErrorGeneration = -1;
  private statisticsNotificationQueued = false;
  onStatisticsChanged?: () => void;
  private effectTargets = new Map<string, EffectInstanceEntry>();
  private readonly effectPoseNodes = new Map<string, { node: TransformNode; usedAt: number }>();

  private readonly scene: Scene;
  private readonly locatorEntityId: string;
  private readonly onPushLog: (message: string) => void;
  private readonly materialPool: FetchSharedMaterialPool | null;

  constructor(
    scene: Scene,
    locatorEntityId: string,
    onPushLog: (message: string) => void = () => undefined,
    materialPool: FetchSharedMaterialPool | null = null,
  ) {
    this.scene = scene;
    this.locatorEntityId = locatorEntityId;
    this.onPushLog = onPushLog;
    this.materialPool = materialPool;
  }

  /** 返回当前全部活跃且未释放的 ThinInstance 批次网格，供光照分类与仓储阴影过滤接入。 */
  getActiveBatchMeshes(): Mesh[] {
    const result: Mesh[] = [];
    for (const batch of this.batches.values()) {
      for (const mesh of batch.meshes) {
        if (!mesh.isDisposed()) result.push(mesh);
      }
    }
    return result;
  }

  /** 批次创建/矩阵更新/清空时递增，用于静态阴影缓存版本戳校验。 */
  getBatchVersion(): number {
    return this.batchVersion;
  }

  /** 返回当前定位器实体 ID。 */
  getLocatorEntityId(): string {
    return this.locatorEntityId;
  }

  /** 入场隐藏只影响渲染，库存同步继续维护真实实例数量。 */
  setModelEntranceHidden(hidden: boolean): void {
    if (this.disposed || this.modelEntranceHidden === hidden) return;
    this.modelEntranceHidden = hidden;
    for (const batch of this.batches.values()) {
      for (const mesh of batch.meshes) {
        mesh.setEnabled(!hidden && batch.instanceCount > 0 && mesh.thinInstanceCount > 0);
      }
    }
  }

  /** 应用本排库存记录：防御性按排号过滤 → 规则匹配 → 全量重建 thinInstance 批次。 */
  async applyRecords(
    records: FetchContainerRecord[],
    locatorEntry: LocatorRuntimeEntry,
    locatorComponent: LocatorComponent,
    generatorComponent: ModelGeneratorComponent | null,
    getLocatorBoxWorldMatrix: GetLocatorBoxWorldMatrix,
    loadModelTemplate: LoadModelTemplate,
    options: { releaseAbsentSuppressedCells?: boolean; clearSuppressedCells?: boolean; generatorId?: string | null } = {},
  ): Promise<void> {
    if (this.disposed) return;
    const generation = ++this.applyGeneration;
    this.statisticsPhase = 'loading';
    this.queueStatisticsChanged();

    const releaseAbsentSuppressedCells = options.releaseAbsentSuppressedCells === true;
    if (options.clearSuppressedCells === true && this.suppressedCellKeys.size > 0) {
      this.suppressedCellKeys.clear();
    }
    this.lastApplyContext = {
      records,
      locatorEntry,
      locatorComponent,
      generatorComponent,
      getLocatorBoxWorldMatrix,
      loadModelTemplate,
      generatorId: options.generatorId ?? null,
    };

    const rowKey = String(locatorComponent.rowNumber).trim();
    const rowRecords = records.filter((record) => String(record.row ?? '').trim() === rowKey);
    // 服务端已确认本排无货的抑制格口视为设备交接已完成，解除抑制；否则该格口会永久屏蔽后续入库的新货
    if (releaseAbsentSuppressedCells && this.suppressedCellKeys.size > 0) {
      const occupiedCellKeys = new Set(
        rowRecords.filter((record) => !readFetchRecordIsEmpty(record))
          .map((record) => createFetchCellKey(record.column, record.layer)),
      );
      for (const key of [...this.suppressedCellKeys]) {
        if (!occupiedCellKeys.has(key)) this.suppressedCellKeys.delete(key);
      }
    }
    // 本排无记录时忽略本排渲染结果：不重建批次、不强制清空既有货物，
    // 防止服务端瞬时异常/空数据把整排抹空；抑制解除 bookkeeping 已在上一步完成，不受影响。
    // isEmpty 记录不触发此跳过：空货位仍走正常规则匹配/渲染逻辑。
    if (rowRecords.length === 0) {
      this.statisticsPhase = 'ready';
      this.queueStatisticsChanged();
      return;
    }
    const ownRecords = rowRecords.filter(
      (record) => !this.suppressedCellKeys.has(createFetchCellKey(record.column, record.layer))
        && !this.retainedCellKeys.has(createFetchCellKey(record.column, record.layer)),
    );

    if (!generatorComponent) this.reportMissingGeneratorOnce(locatorComponent);
    const fallbackTarget = generatorComponent ? null : createMeshModelGeneratorTarget('cube', '内置立方体');

    const nextInstances: CargoInstance[] = [];
    for (const record of ownRecords) {
      // isEmpty 只是业务标志，不控制数字孪生渲染：所有记录都进规则匹配并正常渲染；
      // 需要空/非空拆分显示时，在生成规则里显式配置 isEmpty 属性匹配（rule.attributeName='isEmpty'）。
      const target = generatorComponent
        ? this.matchRule(generatorComponent.rules, record) ?? generatorComponent.defaultTarget
        : fallbackTarget;
      if (!target) continue;

      nextInstances.push({
        containerCode: typeof record.containerCode === 'string' ? record.containerCode.trim() : '',
        cargoCode: record.containerCode || `${record.containerType}_${record.column}_${record.layer}`,
        targetSignature: createModelGeneratorTargetSignature(target),
        target,
        column: record.column,
        layer: record.layer,
      });
    }

    this.prepareEffectTargets(nextInstances, options.generatorId ?? null, generation);
    try {
      await this.syncBatches(nextInstances, locatorEntry, getLocatorBoxWorldMatrix, loadModelTemplate, generation);
    } catch (error) {
      if (!this.disposed && generation === this.applyGeneration) this.statisticsErrorGeneration = generation;
      throw error;
    } finally {
      if (!this.disposed && generation === this.applyGeneration) {
        this.statisticsPhase = this.statisticsErrorGeneration === generation ? 'error' : 'ready';
        this.queueStatisticsChanged();
      }
    }
  }

  /** 按规则顺序匹配记录字段；属性名留空默认比较 containerType。 */
  private matchRule(rules: ModelGeneratorRule[], record: FetchContainerRecord): ModelGeneratorTarget | null {
    for (const rule of rules) {
      const attributeName = rule.attributeName.trim();
      const rawValue = attributeName
        ? (record as unknown as Record<string, unknown>)[attributeName]
        : record.containerType;
      const recordValue = String(rawValue ?? record.containerType ?? '').trim();
      if (!recordValue) continue;
      if (rule.attributeValue.trim() !== recordValue) continue;
      const target = rule.target;
      if (target) return target;
    }
    return null;
  }

  /** 未绑定货箱生成器时一次性提示，库存货物回退内置立方体。 */
  private reportMissingGeneratorOnce(locatorComponent: LocatorComponent): void {
    if (this.missingGeneratorReported) return;
    this.missingGeneratorReported = true;
    this.onPushLog(`定位线框 ${locatorComponent.assetId} 未绑定货箱生成器，库存货物回退内置立方体。`);
  }

  /** 同步 thinInstance 批次：按 targetSignature 分组，本批 records 即本排全量，缺失分组整体销毁。 */
  private async syncBatches(
    instances: CargoInstance[],
    locatorEntry: LocatorRuntimeEntry,
    getLocatorBoxWorldMatrix: GetLocatorBoxWorldMatrix,
    loadModelTemplate: LoadModelTemplate,
    generation: number,
  ): Promise<void> {
    const groups = new Map<string, CargoInstance[]>();
    for (const instance of instances) {
      const list = groups.get(instance.targetSignature);
      if (list) list.push(instance);
      else groups.set(instance.targetSignature, [instance]);
    }

    for (const signature of [...this.batches.keys()]) {
      if (!groups.has(signature)) {
        this.disposeBatch(signature);
      }
    }

    for (const [signature, group] of groups) {
      if (this.disposed || generation !== this.applyGeneration) return;
      const existing = this.batches.get(signature);
      if (existing) {
        this.updateBatchMatrices(existing, group, locatorEntry, getLocatorBoxWorldMatrix);
      } else {
        await this.createBatch(signature, group, locatorEntry, getLocatorBoxWorldMatrix, loadModelTemplate, generation);
      }
    }
  }

  /** 创建新的 thinInstance batch：通过 loadModelTemplate 走完整资产加载管线获取模板几何。 */
  private async createBatch(
    signature: string,
    instances: CargoInstance[],
    locatorEntry: LocatorRuntimeEntry,
    getLocatorBoxWorldMatrix: GetLocatorBoxWorldMatrix,
    loadModelTemplate: LoadModelTemplate,
    generation: number,
  ): Promise<void> {
    const target = instances[0].target;

    let template: Awaited<ReturnType<LocatorFetchRuntime['loadTemplateMesh']>>;
    try { template = await this.loadTemplateMesh(target, loadModelTemplate); }
    catch (error) {
      if (generation === this.applyGeneration && !this.disposed) {
        const message = error instanceof Error ? error.message : String(error);
        this.markEffectTargetsFailed(instances, message);
        this.onPushLog(`创建 thinInstance batch 失败：${message}`);
      }
      return;
    }
    if (this.disposed || generation !== this.applyGeneration) { template?.dispose(); return; }
    if (!template) {
      this.markEffectTargetsFailed(instances, '无法获取目标模型几何');
      this.onPushLog(`创建 thinInstance batch 失败：无法获取目标模型几何 (${target.kind})`);
      return;
    }

    try {
      // 逐 mesh 抽取顶点并烘焙各自世界矩阵（含单位换算、锚定偏移与 GLB 节点 TRS），
      // 仅对材质、绕向与顶点属性集完全一致的标准三角形子网格做无损合批，避免多部件货箱产生数十倍 Draw Call 与重复材质克隆。
      const parts = this.extractTemplateParts(template.meshes);
      if (parts.length === 0) {
        template.dispose();
        this.markEffectTargetsFailed(instances, '目标模型无顶点数据');
        this.onPushLog(`创建 thinInstance batch 失败：目标模型无顶点数据 (${target.kind})`);
        return;
      }

      const meshes: Mesh[] = [];
      const partGroups: PartMeshGroup[] = [];
      const materials: Material[] = [];
      for (const [index, part] of parts.entries()) {
        const batchMesh = new Mesh(`fetch_batch_${this.locatorEntityId}_${signature.slice(0, 8)}_${index}`, this.scene);
        part.vertexData.applyToMesh(batchMesh);
        // GLB 模板带 z=-1 镜像（sideOrientation=CW）：烘焙时 VertexData.transform 已翻转索引绕向，
        // 复制源 sideOrientation 正好与烘焙翻转抵消；缺了这步批次渲染内外面颠倒
        batchMesh.sideOrientation = part.sideOrientation;
        if (part.material) {
          const sharedMaterial = this.materialPool
            ? this.materialPool.acquire(part.material, String(index))
            : part.material.clone(`${part.material.name}_fetch_batch_${index}`);
          if (sharedMaterial) {
            batchMesh.material = sharedMaterial;
            materials.push(sharedMaterial);
          }
        }
        batchMesh.doNotSerialize = true;
        batchMesh.metadata = {
          ...(batchMesh.metadata ?? {}),
          generatedCargo: true,
          locatorFetchBatch: true,
          locatorEntityId: this.locatorEntityId,
          locatorFetchBatchVersion: this.batchVersion,
        };
        // thinInstance 矩阵是世界矩阵，Babylon 渲染时会再乘 mesh 自身世界矩阵，
        // 因此 batchMesh 必须保持单位变换，不能挂到 locator.root 下（否则双重变换）
        batchMesh.freezeWorldMatrix(batchMesh.computeWorldMatrix(true));
        meshes.push(batchMesh);
        partGroups.push({ primaryMesh: batchMesh, partitionMeshes: [batchMesh] });
      }
      template.dispose();

      const batch: ThinInstanceBatch = {
        meshes,
        partGroups,
        materials,
        instances: [...instances],
        instanceCount: 0,
      };
      this.batches.set(signature, batch);
      this.updateBatchMatrices(batch, instances, locatorEntry, getLocatorBoxWorldMatrix);
    } catch (error) {
      template.dispose();
      const message = error instanceof Error ? error.message : String(error);
      this.markEffectTargetsFailed(instances, message);
      this.onPushLog(`创建 thinInstance batch 失败：${message}`);
    }
  }

  /** 根据 target 类型加载模板 mesh：model/composition target 走注入的资产加载管线，mesh target 创建内置几何体。 */
  private async loadTemplateMesh(
    target: ModelGeneratorTarget,
    loadModelTemplate: LoadModelTemplate,
  ): Promise<{ meshes: Mesh[]; dispose: () => void } | null> {
    if (target.kind !== 'mesh') {
      return loadModelTemplate(target);
    }

    const meshOpts = { updatable: false };
    let mesh: Mesh;
    switch (target.meshKind) {
      case 'cube':
        mesh = CreateBox('fetch_batch_source', { size: 1, ...meshOpts }, this.scene);
        mesh.position.y = 0.5;
        break;
      case 'sphere':
        mesh = CreateSphere('fetch_batch_source', { diameter: 1, ...meshOpts }, this.scene);
        mesh.position.y = 0.5;
        break;
      case 'plane':
        mesh = CreatePlane('fetch_batch_source', { size: 1, ...meshOpts }, this.scene);
        break;
      default:
        return null;
    }
    mesh.doNotSerialize = true;
    // 内置几何体中心在原点：position 抬半高后由抽取步骤烘焙，底部中心同样锚定到原点
    return { meshes: [mesh], dispose: () => mesh.dispose() };
  }

  /**
   * 逐 mesh 抽取顶点数据（烘焙各自世界矩阵）、材质与 sideOrientation；无几何的 mesh 跳过。
   * 对材质、sideOrientation、渲染模式与顶点属性集完全一致的子网格按 65,000 顶点上限无损合并。
   */
  private extractTemplateParts(
    meshes: Mesh[],
  ): Array<{ vertexData: VertexData; material: Material | null; sideOrientation: number }> {
    type ExtractedPart = {
      vertexData: VertexData;
      material: Material | null;
      sideOrientation: number;
      mergeKey: string | null;
      vertexCount: number;
    };
    const extracted: ExtractedPart[] = [];
    for (const mesh of meshes) {
      if (mesh.getTotalVertices() === 0) continue;
      mesh.computeWorldMatrix(true);
      const vertexData = VertexData.ExtractFromMesh(mesh, true, true);
      vertexData.transform(mesh.getWorldMatrix());
      const material = mesh.material ?? null;
      const positions = vertexData.positions;
      const vertexCount = positions ? Math.floor(positions.length / 3) : 0;
      const fillMode = mesh.overrideRenderingFillMode ?? material?.fillMode ?? Constants.MATERIAL_TriangleFillMode;
      const mergeable = vertexCount > 0
        && vertexCount <= 65_000
        && fillMode === Constants.MATERIAL_TriangleFillMode
        && !(material instanceof MultiMaterial)
        && !vertexData.matricesIndices
        && !vertexData.matricesWeights
        && !vertexData.matricesIndicesExtra
        && !vertexData.matricesWeightsExtra
        && !vertexData.uvs3
        && !vertexData.uvs4
        && !vertexData.uvs5
        && !vertexData.uvs6;
      const attrMask = [
        vertexData.normals ? 'N' : '',
        vertexData.uvs ? 'U1' : '',
        vertexData.uvs2 ? 'U2' : '',
        vertexData.colors ? 'C' : '',
        vertexData.tangents ? 'T' : '',
      ].join(',');
      const mergeKey = mergeable
        ? `${material ? material.uniqueId : 'none'}|${mesh.sideOrientation}|${attrMask}`
        : null;
      extracted.push({
        vertexData,
        material,
        sideOrientation: mesh.sideOrientation,
        mergeKey,
        vertexCount,
      });
    }

    const parts: Array<{ vertexData: VertexData; material: Material | null; sideOrientation: number }> = [];
    const grouped = new Map<string, ExtractedPart[]>();
    for (const item of extracted) {
      if (!item.mergeKey) {
        parts.push({
          vertexData: item.vertexData,
          material: item.material,
          sideOrientation: item.sideOrientation,
        });
        continue;
      }
      const list = grouped.get(item.mergeKey);
      if (list) list.push(item);
      else grouped.set(item.mergeKey, [item]);
    }

    for (const group of grouped.values()) {
      let chunk: ExtractedPart[] = [];
      let chunkVertices = 0;
      const flushChunk = (): void => {
        if (chunk.length === 0) return;
        const first = chunk[0];
        if (chunk.length === 1) {
          parts.push({
            vertexData: first.vertexData,
            material: first.material,
            sideOrientation: first.sideOrientation,
          });
        } else {
          parts.push({
            vertexData: mergeExtractedVertexData(chunk.map(entry => entry.vertexData)),
            material: first.material,
            sideOrientation: first.sideOrientation,
          });
        }
        chunk = [];
        chunkVertices = 0;
      };
      for (const item of group) {
        if (chunk.length > 0 && chunkVertices + item.vertexCount > 65_000) {
          flushChunk();
        }
        chunk.push(item);
        chunkVertices += item.vertexCount;
      }
      flushChunk();
    }
    return parts;
  }

  /** 更新 thinInstance 矩阵 buffer；格口越界的记录直接跳过，不做位置兜底。 */
  private updateBatchMatrices(
    batch: ThinInstanceBatch,
    instances: CargoInstance[],
    locatorEntry: LocatorRuntimeEntry,
    getLocatorBoxWorldMatrix: GetLocatorBoxWorldMatrix,
  ): void {
    batch.instances = instances;

    const matrices: Matrix[] = [];
    let localBounds: { minimum: Vector3; maximum: Vector3 } | undefined;
    for (const group of batch.partGroups) {
      const bounds = group.primaryMesh.geometry?.extend; if (!bounds) continue;
      localBounds = localBounds ? { minimum: Vector3.Minimize(localBounds.minimum, bounds.minimum), maximum: Vector3.Maximize(localBounds.maximum, bounds.maximum) } : { minimum: bounds.minimum.clone(), maximum: bounds.maximum.clone() };
    }
    for (const instance of instances) {
      const worldMatrix = getLocatorBoxWorldMatrix(locatorEntry, instance.column, instance.layer);
      if (worldMatrix) matrices.push(worldMatrix);
      else this.statisticsErrorGeneration = this.applyGeneration;
      const effect = this.effectTargets.get(this.effectTargetId(instance));
      if (effect) {
        effect.matrix = worldMatrix?.clone() ?? null;
        effect.localBounds = localBounds;
        effect.batch = batch;
        effect.target.state = worldMatrix ? 'ready' : 'error';
        effect.target.message = worldMatrix ? undefined : '库存格口坐标无效';
      }
    }

    batch.instanceCount = matrices.length;
    this.batchVersion += 1;
    const enabled = matrices.length > 0;
    const partitionBuffers = enabled ? partitionFetchMatrices(matrices) : [];
    const activeMeshes: Mesh[] = [];

    for (const group of batch.partGroups) {
      if (!enabled) {
        while (group.partitionMeshes.length > 1) {
          group.partitionMeshes.pop()?.dispose(false, false);
        }
        group.primaryMesh.setEnabled(false);
        group.primaryMesh.thinInstanceCount = 0;
        activeMeshes.push(group.primaryMesh);
        continue;
      }

      while (group.partitionMeshes.length > partitionBuffers.length) {
        group.partitionMeshes.pop()?.dispose(false, false);
      }
      while (group.partitionMeshes.length < partitionBuffers.length) {
        const pIndex = group.partitionMeshes.length;
        const partitionMesh = group.primaryMesh.clone(`${group.primaryMesh.name}_p${pIndex}`, null, true, false);
        partitionMesh.makeGeometryUnique();
        const sharedMaterial = group.primaryMesh.material;
        const savedSide = sharedMaterial?.sideOrientation;
        partitionMesh.sideOrientation = group.primaryMesh.sideOrientation;
        partitionMesh.material = sharedMaterial;
        if (sharedMaterial && sharedMaterial.sideOrientation !== savedSide) {
          sharedMaterial.sideOrientation = savedSide ?? null;
        }
        partitionMesh.doNotSerialize = true;
        partitionMesh.metadata = {
          ...(partitionMesh.metadata ?? {}),
          generatedCargo: true,
          locatorFetchBatch: true,
          locatorEntityId: this.locatorEntityId,
          locatorFetchBatchVersion: this.batchVersion,
        };
        partitionMesh.freezeWorldMatrix(partitionMesh.computeWorldMatrix(true));
        group.partitionMeshes.push(partitionMesh);
      }

      for (let pIndex = 0; pIndex < partitionBuffers.length; pIndex += 1) {
        const mesh = group.partitionMeshes[pIndex];
        const buffer = partitionBuffers[pIndex];
        mesh.setEnabled(!this.modelEntranceHidden);
        mesh.metadata = {
          ...(mesh.metadata ?? {}),
          generatedCargo: true,
          locatorFetchBatch: true,
          locatorEntityId: this.locatorEntityId,
          locatorFetchBatchVersion: this.batchVersion,
        };
        mesh.thinInstanceSetBuffer('matrix', buffer, 16, true);
        mesh.thinInstanceEnablePicking = true;
        mesh.thinInstanceRefreshBoundingInfo?.(true);
        activeMeshes.push(mesh);
      }
    }

    batch.meshes = activeMeshes;
    this.queueStatisticsChanged();
  }

  private effectTargetId(instance: CargoInstance): string {
    return 'runtime-fetch:' + encodeURIComponent(this.locatorEntityId) + ':' + instance.column + ':' + instance.layer + ':' + encodeURIComponent(instance.cargoCode);
  }

  private prepareEffectTargets(instances: CargoInstance[], generatorId: string | null, generation: number): void {
    const next = new Map<string, EffectInstanceEntry>();
    for (const instance of instances) {
      if (instance.target.kind !== 'model') continue;
      const id = this.effectTargetId(instance);
      const prior = this.effectTargets.get(id);
      const sameOutput = this.batches.has(instance.targetSignature) && prior?.target.generatorId === generatorId
        && prior.target.model.sourceUrl === instance.target.modelAsset.sourceUrl && prior.target.model.sourcePath === instance.target.modelAsset.sourcePath;
      next.set(id, { target: {
        id, name: instance.target.displayName + ' ' + instance.cargoCode, origin: 'generated',
        model: effectReferenceFromGeneratorTarget(instance.target), identity: null, modelEffectsSupported: false,
        ...(instance.containerCode ? { containerCode: instance.containerCode } : {}),
        generatorId, generation: sameOutput ? prior!.target.generation : generation, state: 'loading',
      }, matrix: null });
    }
    this.effectTargets = next;
    for (const [id, pose] of this.effectPoseNodes) {
      if (next.has(id)) continue;
      pose.node.dispose(); this.effectPoseNodes.delete(id);
    }
  }

  private markEffectTargetsFailed(instances: CargoInstance[], message: string): void {
    this.statisticsErrorGeneration = this.applyGeneration;
    this.queueStatisticsChanged();
    for (const instance of instances) {
      const effect = this.effectTargets.get(this.effectTargetId(instance));
      if (!effect) continue;
      effect.target.state = 'error'; effect.target.message = message; effect.matrix = null;
    }
  }

  /** 返回实际 Fetch 批次面数；模板和无有效矩阵的批次不计，隐藏状态不影响总量。 */
  getTriangleStatistics(): { triangleCount: number; phase: 'loading' | 'ready' | 'error' } {
    let triangleCount = 0;
    for (const batch of this.batches.values()) {
      if (batch.instanceCount === 0) continue;
      for (const group of batch.partGroups) {
        triangleCount += countModelMeshTriangles(group.primaryMesh, { includeThinInstances: false }) * batch.instanceCount;
      }
    }
    return { triangleCount, phase: this.statisticsPhase };
  }

  /** 同一拍的矩阵、加载与清空变化合并通知；销毁后不再触发宿主回调。 */
  private queueStatisticsChanged(): void {
    if (this.disposed || this.statisticsNotificationQueued) return;
    this.statisticsNotificationQueued = true;
    queueMicrotask(() => {
      this.statisticsNotificationQueued = false;
      if (!this.disposed) this.onStatisticsChanged?.();
    });
  }

  /** 仅返回渲染实例的只读描述，不为库存列表分配 Babylon 节点。 */
  getEffectTargets(): readonly EffectRuntimeTarget[] {
    const now = Date.now();
    for (const [id, pose] of this.effectPoseNodes) {
      if (now - pose.usedAt <= 1000 && this.effectTargets.has(id)) continue;
      pose.node.dispose(); this.effectPoseNodes.delete(id);
    }
    return [...this.effectTargets.values()].map(entry => {
      if (entry.target.state === 'ready' || entry.target.state === 'hidden') entry.target.state = this.isEffectInstanceVisible(entry) ? 'ready' : 'hidden';
      return entry.target;
    });
  }

  private isEffectInstanceVisible(entry: EffectInstanceEntry): boolean {
    return !!entry.batch?.meshes.some(mesh => !mesh.isDisposed() && mesh.isEnabled() && mesh.isVisible && mesh.visibility > 0);
  }

  /** 只为实际跟随的实例建立轻量位姿，矩阵使用当前批次已经提交的世界矩阵。 */
  resolveEffectTargetNode(id: string): TransformNode | null {
    const entry = this.effectTargets.get(id);
    if (!entry?.matrix || (entry.target.state !== 'ready' && entry.target.state !== 'hidden') || !this.isEffectInstanceVisible(entry)) return null;
    let pose = this.effectPoseNodes.get(id);
    if (!pose) {
      const node = new TransformNode(id + '_effectPose', this.scene);
      node.doNotSerialize = true; node.rotationQuaternion = Quaternion.Identity();
      pose = { node, usedAt: Date.now() }; this.effectPoseNodes.set(id, pose);
    }
    pose.usedAt = Date.now();
    entry.matrix.decompose(pose.node.scaling, pose.node.rotationQuaternion!, pose.node.position);
    pose.node.computeWorldMatrix(true);
    if (entry.localBounds) {
      let minimum = new Vector3(Infinity, Infinity, Infinity), maximum = new Vector3(-Infinity, -Infinity, -Infinity);
      for (const x of [entry.localBounds.minimum.x, entry.localBounds.maximum.x]) for (const y of [entry.localBounds.minimum.y, entry.localBounds.maximum.y]) for (const z of [entry.localBounds.minimum.z, entry.localBounds.maximum.z]) {
        const point = Vector3.TransformCoordinates(new Vector3(x, y, z), entry.matrix);
        minimum = Vector3.Minimize(minimum, point); maximum = Vector3.Maximize(maximum, point);
      }
      pose.node.metadata = { effectBounds: { minimum, maximum } };
    }
    return pose.node;
  }

  /** 清空全部 thinInstance batch；退出运行预览回编辑态时调用，runtime 本身保留复用 */
  clearAllBatches(): void {
    this.applyGeneration += 1;
    this.statisticsPhase = 'ready';
    this.statisticsErrorGeneration = -1;
    this.effectTargets.clear();
    for (const { node } of this.effectPoseNodes.values()) node.dispose();
    this.effectPoseNodes.clear();
    this.suppressedCellKeys.clear();
    this.retainedCellKeys.clear();
    this.lastApplyContext = null;
    for (const signature of [...this.batches.keys()]) {
      this.disposeBatch(signature);
    }
    this.queueStatisticsChanged();
  }

  /** 抑制某格口的 fetch 渲染：设备（如 stacker）接管该格口货物期间调用，幂等。 */
  suppressCell(column: number, layer: number): void {
    const key = createFetchCellKey(column, layer);
    if (this.suppressedCellKeys.has(key)) return;
    this.suppressedCellKeys.add(key);
    this.replayLastRecords();
  }

  /** 解除全部格口抑制：fetch 单排同步响应应用后调用，渲染权重回 fetch 数据。 */
  clearSuppressedCells(): void {
    if (this.suppressedCellKeys.size === 0) return;
    this.suppressedCellKeys.clear();
    this.replayLastRecords();
  }

  /** 持久抑制某格口：内置货格留存货物期间由设备侧渲染，fetch 同步（含全量）不得渲染或解除。 */
  retainCell(column: number, layer: number): void {
    const key = createFetchCellKey(column, layer);
    if (this.retainedCellKeys.has(key)) return;
    this.retainedCellKeys.add(key);
    this.replayLastRecords();
  }

  /** 设备取走留存货物后解除持久抑制，渲染权交还 fetch。 */
  releaseRetainedCell(column: number, layer: number): void {
    const key = createFetchCellKey(column, layer);
    if (!this.retainedCellKeys.delete(key)) return;
    this.replayLastRecords();
  }

  /** 抑制集合变化后按上次 records 重建批次，避免等待下一次数据到达。 */
  private replayLastRecords(): void {
    const context = this.lastApplyContext;
    if (!context || this.disposed) return;
    void this.applyRecords(
      context.records,
      context.locatorEntry,
      context.locatorComponent,
      context.generatorComponent,
      context.getLocatorBoxWorldMatrix,
      context.loadModelTemplate,
      // 重放沿用上次数据，不做"无记录即解除"判定：否则 suppressCell 后的立即重放会把刚建立的抑制解除
      { releaseAbsentSuppressedCells: false, generatorId: context.generatorId },
    );
  }

  private disposeBatch(signature: string): void {
    const batch = this.batches.get(signature);
    if (!batch) return;
    for (const group of batch.partGroups) {
      for (const mesh of group.partitionMeshes) mesh.dispose(false, false);
    }
    for (const material of batch.materials) {
      if (this.materialPool) this.materialPool.release(material);
      else material.dispose();
    }
    this.batches.delete(signature);
    this.queueStatisticsChanged();
  }

  dispose(): void {
    this.disposed = true;
    this.clearAllBatches();
  }
}

/** 合并同材质且顶点属性集完全一致的烘焙 VertexData，保持所有索引绕向与顶点属性零失真。 */
function mergeExtractedVertexData(items: readonly VertexData[]): VertexData {
  const sample = items[0];
  let totalVertices = 0;
  let totalIndices = 0;
  for (const item of items) {
    const vCount = item.positions ? Math.floor(item.positions.length / 3) : 0;
    totalVertices += vCount;
    totalIndices += item.indices && item.indices.length > 0 ? item.indices.length : vCount;
  }

  const positions = new Float32Array(totalVertices * 3);
  const normals = sample.normals ? new Float32Array(totalVertices * 3) : null;
  const uvs = sample.uvs ? new Float32Array(totalVertices * 2) : null;
  const uvs2 = sample.uvs2 ? new Float32Array(totalVertices * 2) : null;
  const colors = sample.colors ? new Float32Array(totalVertices * 4) : null;
  const tangents = sample.tangents ? new Float32Array(totalVertices * 4) : null;
  const indices = totalVertices <= 65_535 ? new Uint16Array(totalIndices) : new Uint32Array(totalIndices);

  let vertexOffset = 0;
  let indexOffset = 0;
  for (const item of items) {
    const srcPos = item.positions!;
    const vCount = Math.floor(srcPos.length / 3);
    positions.set(srcPos, vertexOffset * 3);
    if (normals && item.normals) normals.set(item.normals, vertexOffset * 3);
    if (uvs && item.uvs) uvs.set(item.uvs, vertexOffset * 2);
    if (uvs2 && item.uvs2) uvs2.set(item.uvs2, vertexOffset * 2);
    if (colors && item.colors) colors.set(item.colors, vertexOffset * 4);
    if (tangents && item.tangents) tangents.set(item.tangents, vertexOffset * 4);

    if (item.indices && item.indices.length > 0) {
      for (let i = 0; i < item.indices.length; i += 1) {
        indices[indexOffset + i] = item.indices[i] + vertexOffset;
      }
      indexOffset += item.indices.length;
    } else {
      for (let v = 0; v < vCount; v += 1) {
        indices[indexOffset + v] = vertexOffset + v;
      }
      indexOffset += vCount;
    }
    vertexOffset += vCount;
  }

  const merged = new VertexData();
  merged.positions = positions;
  merged.indices = indices;
  if (normals) merged.normals = normals;
  if (uvs) merged.uvs = uvs;
  if (uvs2) merged.uvs2 = uvs2;
  if (colors) merged.colors = colors;
  if (tangents) merged.tangents = tangents;
  return merged;
}

/**
 * 长货架排（如 90m 长、数百个货箱）静态空间分片：仅当实例数 >= 64 且水平跨度 >= 24m 时按主轴每 20m 分桶，
 * 运行期 0 每帧 CPU/重传开销即可由 Babylon 原生包围盒视锥裁剪跳过视野外 75%+ 货箱；小样本保持单缓冲不变。
 */
function partitionFetchMatrices(matrices: readonly Matrix[]): Float32Array[] {
  const count = matrices.length;
  if (count < FETCH_SPATIAL_PARTITION_MIN_INSTANCES) {
    return [packMatrices(matrices)];
  }
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  for (let index = 0; index < count; index += 1) {
    const m = matrices[index].m;
    const x = m[12];
    const z = m[14];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  const spanX = maxX - minX;
  const spanZ = maxZ - minZ;
  const primarySpan = Math.max(spanX, spanZ);
  if (!Number.isFinite(primarySpan) || primarySpan < FETCH_SPATIAL_PARTITION_MIN_SPAN_METERS) {
    return [packMatrices(matrices)];
  }

  const useX = spanX >= spanZ;
  const origin = useX ? minX : minZ;
  const buckets = new Map<number, Matrix[]>();
  for (let index = 0; index < count; index += 1) {
    const matrix = matrices[index];
    const coord = useX ? matrix.m[12] : matrix.m[14];
    const cell = Math.floor((coord - origin) / FETCH_SPATIAL_CELL_METERS);
    const list = buckets.get(cell);
    if (list) list.push(matrix);
    else buckets.set(cell, [matrix]);
  }
  if (buckets.size <= 1) {
    return [packMatrices(matrices)];
  }
  const sortedCells = [...buckets.keys()].sort((a, b) => a - b);
  return sortedCells.map(cell => packMatrices(buckets.get(cell)!));
}

function packMatrices(matrices: readonly Matrix[]): Float32Array {
  const buffer = new Float32Array(matrices.length * 16);
  for (let index = 0; index < matrices.length; index += 1) {
    matrices[index].copyToArray(buffer, index * 16);
  }
  return buffer;
}
