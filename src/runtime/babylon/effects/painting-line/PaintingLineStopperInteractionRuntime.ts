import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { DynamicTexture } from '@babylonjs/core/Materials/Textures/dynamicTexture.js';
import { Color3 } from '@babylonjs/core/Maths/math.color.js';
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder.js';
import type { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import type { Scene } from '@babylonjs/core/scene.js';
import '@babylonjs/core/Meshes/thinInstanceMesh.js';
import { analyzePaintingLineBusiness } from '../../../../editor/model/paintingLineBusiness';
import type { PaintingLineMapDeclaration } from '../../../../editor/model/paintingLineMap';
import type { RuntimeWorldBounds } from '../../runtimeNodeGeometry';
import {
  copyMatrixValues,
  ensureSyncedWorldMatrix,
  matrixValuesEqual,
} from './paintingLineRuntimeTransforms';
import './paintingLineStopperClickAdapter';
import { PAINTING_LINE_DEVICE_LABEL_HEIGHT_OFFSET_METERS } from './paintingLineTrack';

export function createPaintingLineStopperRuntimeEntityId(generatorId: string, stopperId: string): string {
  return `runtime_painting_line_stopper:${generatorId}:${stopperId}`;
}

type SyncOptions = {
  mapEntityId: string;
  mapRoot: TransformNode;
  declaration: PaintingLineMapDeclaration;
  enabled: boolean;
};

type StopperEntry = {
  metadata: Record<string, unknown>;
  pinPosition: Vector3;
  labelPosition: Vector3;
};

type LabelBatch = {
  mesh: Mesh;
  material: StandardMaterial;
  texture: DynamicTexture;
  entries: StopperEntry[];
  positions: Float32Array;
  worldCenters: Float32Array;
};

const LABEL_TEXTURE_WIDTH = 256;
const LABEL_TEXTURE_HEIGHT = 80;
const LABEL_ATLAS_COLUMNS = 16;
const LABELS_PER_ATLAS = 256;
const LABEL_WORLD_WIDTH = 1.8;
const LABEL_WORLD_HEIGHT = 0.56;
const QUAD_CORNER_X = [-1, 1, 1, -1] as const;
const QUAD_CORNER_Y = [-1, -1, 1, 1] as const;
const IDENTITY_MATRIX = Matrix.Identity();
const TMP_RIGHT = new Vector3();
const TMP_UP = new Vector3();
const TMP_CENTER = new Vector3();
const TMP_LABEL_BOUNDS_MIN = new Vector3();
const TMP_LABEL_BOUNDS_MAX = new Vector3();

export class PaintingLineStopperInteractionRuntime {
  private mapRoot: TransformNode | null = null;
  private declaration: PaintingLineMapDeclaration | null = null;
  private readonly entries: StopperEntry[] = [];
  private readonly entriesByRuntimeEntityId = new Map<string, StopperEntry>();
  private readonly labelBatches: LabelBatch[] = [];
  private readonly highlightProxies = new Map<string, Mesh>();
  private pinMesh: Mesh | null = null;
  private pickMesh: Mesh | null = null;
  private pinMaterial: StandardMaterial | null = null;
  private pickMaterial: StandardMaterial | null = null;
  private hasSyncedLabels = false;
  private readonly lastWorldMatrixValues = new Float32Array(16);
  private readonly lastCameraMatrixValues = new Float32Array(16);
  private lastEnabled: boolean | null = null;

  constructor(private readonly scene: Scene, private readonly generatorId: string) {}

  sync(options: SyncOptions): void {
    if (!options.enabled || options.declaration.version !== 2) {
      this.disposeResources();
      return;
    }
    if (this.mapRoot === options.mapRoot && this.declaration === options.declaration) {
      this.syncLabels();
      return;
    }
    this.disposeResources();
    this.mapRoot = options.mapRoot;
    this.declaration = options.declaration;

    const analysis = analyzePaintingLineBusiness(options.declaration);
    for (const device of analysis.devices) {
      if (device.kind !== 'stopper') continue;
      const runtimeEntityId = createPaintingLineStopperRuntimeEntityId(this.generatorId, device.id);
      const entry: StopperEntry = {
        metadata: {
          generatorEntityId: this.generatorId,
          sourceAssetCode: device.id,
          generatedUnitEntityId: runtimeEntityId,
          paintingLineStopperId: device.id,
          paintingLineMapEntityId: options.mapEntityId,
        },
        pinPosition: new Vector3(device.position.x, device.position.y + 0.7, device.position.z),
        labelPosition: new Vector3(
          device.position.x,
          device.position.y + PAINTING_LINE_DEVICE_LABEL_HEIGHT_OFFSET_METERS,
          device.position.z,
        ),
      };
      this.entries.push(entry);
      this.entriesByRuntimeEntityId.set(runtimeEntityId, entry);
    }
    if (this.entries.length === 0) return;
    this.createPinAndPickBatches(options.mapRoot);
    for (let start = 0; start < this.entries.length; start += LABELS_PER_ATLAS) {
      this.labelBatches.push(this.createLabelBatch(this.entries.slice(start, start + LABELS_PER_ATLAS)));
    }
    this.syncLabels();
  }

  disable(): void {
    this.disposeResources();
  }

  dispose(): void {
    this.disposeResources();
  }

  /** 按运行态合成 ID 返回单个停止器球体在世界空间的包围盒，供聚焦动画读取。 */
  getStopperWorldBounds(runtimeEntityId: string): RuntimeWorldBounds | null {
    const entry = this.entriesByRuntimeEntityId.get(runtimeEntityId);
    if (
      !entry
      || !this.mapRoot
      || this.mapRoot.isDisposed()
      || !this.pinMesh
      || this.pinMesh.isDisposed()
      || !this.pinMesh.isEnabled()
    ) {
      return null;
    }
    const worldMatrix = ensureSyncedWorldMatrix(this.mapRoot);
    const center = Vector3.TransformCoordinates(entry.pinPosition, worldMatrix);
    const scaling = this.mapRoot.absoluteScaling;
    const radius = 0.19 * Math.max(Math.abs(scaling.x), Math.abs(scaling.y), Math.abs(scaling.z), 1e-3);
    return {
      minimum: new Vector3(center.x - radius, center.y - radius, center.z - radius),
      maximum: new Vector3(center.x + radius, center.y + radius, center.z + radius),
    };
  }

  /** 仅为当前被高亮的停止器按需创建轻量单球代理，取消高亮时交由调用方在更新描边层后释放。 */
  syncHighlightedStoppers(highlightedEntityIds: ReadonlySet<string>): {
    meshes: Map<string, Mesh>;
    releaseStale: () => void;
  } {
    const meshes = new Map<string, Mesh>();
    const staleProxies: Mesh[] = [];
    const releaseStale = (): void => {
      for (const proxy of staleProxies) {
        if (!proxy.isDisposed()) proxy.dispose(false, false);
      }
      staleProxies.length = 0;
    };
    if (
      !this.mapRoot
      || this.mapRoot.isDisposed()
      || !this.pinMesh
      || this.pinMesh.isDisposed()
      || !this.pinMesh.isEnabled()
      || !this.pinMaterial
    ) {
      for (const proxy of this.highlightProxies.values()) {
        if (!proxy.isDisposed()) {
          proxy.setEnabled(false);
          staleProxies.push(proxy);
        }
      }
      this.highlightProxies.clear();
      return { meshes, releaseStale };
    }

    const activeIds = new Set<string>();
    for (const entityId of highlightedEntityIds) {
      if (this.entriesByRuntimeEntityId.has(entityId)) activeIds.add(entityId);
    }
    for (const [entityId, proxy] of this.highlightProxies) {
      if (activeIds.has(entityId) && !proxy.isDisposed()) continue;
      if (!proxy.isDisposed()) {
        proxy.setEnabled(false);
        staleProxies.push(proxy);
      }
      this.highlightProxies.delete(entityId);
    }
    if (activeIds.size === 0) return { meshes, releaseStale };

    for (const entityId of activeIds) {
      const entry = this.entriesByRuntimeEntityId.get(entityId);
      if (!entry) continue;
      let proxy = this.highlightProxies.get(entityId);
      if (!proxy || proxy.isDisposed()) {
        proxy = MeshBuilder.CreateSphere(
          `${entityId}_highlight_proxy`,
          { diameter: 0.38, segments: 8 },
          this.scene,
        );
        proxy.parent = this.mapRoot;
        proxy.material = this.pinMaterial;
        proxy.isPickable = false;
        proxy.receiveShadows = false;
        proxy.renderingGroupId = 0;
        proxy.metadata = {
          paintingLineStopperBatch: true,
          paintingLineStopperHighlightProxy: true,
        };
        this.highlightProxies.set(entityId, proxy);
      }
      proxy.position.copyFrom(entry.pinPosition);
      proxy.setEnabled(true);
      meshes.set(entityId, proxy);
    }
    return { meshes, releaseStale };
  }

  private createPinAndPickBatches(mapRoot: TransformNode): void {
    this.pinMaterial = new StandardMaterial(`${this.generatorId}_paintingLineStopperInteractionMaterial`, this.scene);
    this.pinMaterial.disableLighting = true;
    this.pinMaterial.emissiveColor = Color3.FromHexString('#ff9f43');
    this.pinMaterial.diffuseColor = Color3.Black();
    this.pinMaterial.freeze();
    this.pickMaterial = new StandardMaterial(`${this.generatorId}_paintingLineStopperPickMaterial`, this.scene);
    this.pickMaterial.alpha = 0;
    this.pickMaterial.disableLighting = true;
    this.pickMaterial.disableDepthWrite = true;
    this.pickMaterial.disableColorWrite = true;
    this.pickMaterial.freeze();

    const pinMatrices = new Float32Array(this.entries.length * 16);
    const pickMatrices = new Float32Array(this.entries.length * 16);
    for (let index = 0; index < this.entries.length; index += 1) {
      writeTranslation(pinMatrices, index, this.entries[index].pinPosition);
      writeTranslation(pickMatrices, index, this.entries[index].pinPosition);
    }
    this.pinMesh = this.createPrimitiveBatch(`${this.generatorId}_paintingLineStopperMarkers`, mapRoot, pinMatrices);
    this.pinMesh.material = this.pinMaterial;
    this.pickMesh = this.createPrimitiveBatch(`${this.generatorId}_paintingLineStopperPicks`, mapRoot, pickMatrices);
    this.pickMesh.material = this.pickMaterial;
  }

  private createPrimitiveBatch(name: string, mapRoot: TransformNode, matrices: Float32Array): Mesh {
    const mesh = name.endsWith('Picks')
      ? MeshBuilder.CreateBox(name, { size: 0.9 }, this.scene)
      : MeshBuilder.CreateSphere(name, { diameter: 0.38, segments: 8 }, this.scene);
    mesh.parent = mapRoot;
    mesh.isPickable = true;
    mesh.receiveShadows = false;
    mesh.renderingGroupId = 0;
    mesh.metadata = this.createBatchMetadata(this.entries);
    mesh.thinInstanceEnablePicking = true;
    mesh.thinInstanceSetBuffer('matrix', matrices, 16, false);
    mesh.thinInstanceCount = this.entries.length;
    mesh.thinInstanceRefreshBoundingInfo(true);
    return mesh;
  }

  private createLabelBatch(entries: StopperEntry[]): LabelBatch {
    const columns = Math.min(LABEL_ATLAS_COLUMNS, entries.length);
    const rows = Math.ceil(entries.length / columns);
    const texture = new DynamicTexture(`${this.generatorId}_paintingLineStopperAtlas_${this.labelBatches.length}`, {
      width: columns * LABEL_TEXTURE_WIDTH,
      height: rows * LABEL_TEXTURE_HEIGHT,
    }, this.scene, true);
    texture.hasAlpha = true;
    const context = texture.getContext() as CanvasRenderingContext2D;
    for (let index = 0; index < entries.length; index += 1) {
      const x = (index % columns) * LABEL_TEXTURE_WIDTH;
      const y = Math.floor(index / columns) * LABEL_TEXTURE_HEIGHT;
      context.clearRect(x, y, LABEL_TEXTURE_WIDTH, LABEL_TEXTURE_HEIGHT);
      context.fillStyle = 'rgba(8, 16, 28, 0.88)';
      context.fillRect(x, y, LABEL_TEXTURE_WIDTH, LABEL_TEXTURE_HEIGHT);
      context.strokeStyle = '#ff9f43';
      context.lineWidth = 4;
      context.strokeRect(x + 2, y + 2, LABEL_TEXTURE_WIDTH - 4, LABEL_TEXTURE_HEIGHT - 4);
      context.fillStyle = '#f4f8ff';
      context.font = 'bold 38px sans-serif';
      context.textAlign = 'center';
      context.textBaseline = 'middle';
      context.fillText(`停止器 ${entries[index].metadata.paintingLineStopperId}`, x + LABEL_TEXTURE_WIDTH / 2, y + LABEL_TEXTURE_HEIGHT / 2);
    }
    texture.update();

    const material = new StandardMaterial(`${this.generatorId}_paintingLineStopperLabelMaterial_${this.labelBatches.length}`, this.scene);
    material.disableLighting = true;
    material.emissiveTexture = texture;
    material.opacityTexture = texture;
    material.diffuseColor = Color3.Black();
    material.backFaceCulling = false;
    material.freeze();

    const positions = new Float32Array(entries.length * 12);
    const uv = new Float32Array(entries.length * 8);
    const indices: number[] = [];
    const textureSize = texture.getSize();
    const atlasWidth = textureSize.width || columns * LABEL_TEXTURE_WIDTH;
    const atlasHeight = textureSize.height || rows * LABEL_TEXTURE_HEIGHT;
    for (let index = 0; index < entries.length; index += 1) {
      const column = index % columns;
      const row = Math.floor(index / columns);
      const uMin = (column * LABEL_TEXTURE_WIDTH) / atlasWidth;
      const uMax = ((column + 1) * LABEL_TEXTURE_WIDTH) / atlasWidth;
      // DynamicTexture.update() 默认 invertY=true，Canvas y=0（第 0 行）位于 UV V=1 顶部。
      const vTop = 1 - (row * LABEL_TEXTURE_HEIGHT) / atlasHeight;
      const vBottom = 1 - ((row + 1) * LABEL_TEXTURE_HEIGHT) / atlasHeight;
      uv[(index * 4) * 2] = uMin;
      uv[(index * 4) * 2 + 1] = vBottom;
      uv[(index * 4 + 1) * 2] = uMax;
      uv[(index * 4 + 1) * 2 + 1] = vBottom;
      uv[(index * 4 + 2) * 2] = uMax;
      uv[(index * 4 + 2) * 2 + 1] = vTop;
      uv[(index * 4 + 3) * 2] = uMin;
      uv[(index * 4 + 3) * 2 + 1] = vTop;
      const first = index * 4;
      indices.push(first, first + 1, first + 2, first, first + 2, first + 3);
    }
    const mesh = new Mesh(`${this.generatorId}_paintingLineStopperLabels_${this.labelBatches.length}`, this.scene);
    mesh.setVerticesData('position', positions, true);
    mesh.setVerticesData('uv', uv, false);
    mesh.setIndices(indices);
    mesh.material = material;
    mesh.isPickable = true;
    mesh.receiveShadows = false;
    mesh.renderingGroupId = 0;
    mesh.metadata = {
      ...this.createBatchMetadata(entries),
      paintingLineStopperFaceMapped: true,
    };
    return {
      mesh,
      material,
      texture,
      entries,
      positions,
      worldCenters: new Float32Array(entries.length * 3),
    };
  }

  private syncLabels(): void {
    if (!this.mapRoot) return;
    const enabled = this.mapRoot.isEnabled();
    if (!enabled) {
      if (this.lastEnabled !== false) {
        this.pinMesh?.setEnabled(false);
        this.pickMesh?.setEnabled(false);
        for (const proxy of this.highlightProxies.values()) {
          if (!proxy.isDisposed()) proxy.setEnabled(false);
        }
        for (const batch of this.labelBatches) batch.mesh.setEnabled(false);
        this.lastEnabled = false;
      }
      return;
    }
    const worldMatrix = ensureSyncedWorldMatrix(this.mapRoot);
    const cameraMatrix = this.scene.activeCamera?.getWorldMatrix() ?? IDENTITY_MATRIX;
    const worldChanged = !this.hasSyncedLabels || !matrixValuesEqual(worldMatrix.m, this.lastWorldMatrixValues);
    const cameraChanged = !this.hasSyncedLabels || !matrixValuesEqual(cameraMatrix.m, this.lastCameraMatrixValues);
    if (!worldChanged && !cameraChanged && this.lastEnabled === enabled) {
      return;
    }
    this.pinMesh?.setEnabled(true);
    this.pickMesh?.setEnabled(true);
    for (const proxy of this.highlightProxies.values()) {
      if (!proxy.isDisposed()) proxy.setEnabled(true);
    }
    const worldScaling = this.mapRoot.absoluteScaling;

    Vector3.TransformNormalToRef(Vector3.RightReadOnly, cameraMatrix, TMP_RIGHT);
    TMP_RIGHT.normalize();
    Vector3.TransformNormalToRef(Vector3.UpReadOnly, cameraMatrix, TMP_UP);
    TMP_UP.normalize();
    const halfWidth = LABEL_WORLD_WIDTH * worldScaling.x / 2;
    const halfHeight = LABEL_WORLD_HEIGHT * worldScaling.y / 2;
    const rx = TMP_RIGHT.x * halfWidth;
    const ry = TMP_RIGHT.y * halfWidth;
    const rz = TMP_RIGHT.z * halfWidth;
    const ux = TMP_UP.x * halfHeight;
    const uy = TMP_UP.y * halfHeight;
    const uz = TMP_UP.z * halfHeight;
    const boundsPad = Math.hypot(halfWidth, halfHeight);

    for (const batch of this.labelBatches) {
      batch.mesh.setEnabled(true);
      const positions = batch.positions;
      const worldCenters = batch.worldCenters;
      if (worldChanged) {
        let minX = Number.POSITIVE_INFINITY;
        let minY = Number.POSITIVE_INFINITY;
        let minZ = Number.POSITIVE_INFINITY;
        let maxX = Number.NEGATIVE_INFINITY;
        let maxY = Number.NEGATIVE_INFINITY;
        let maxZ = Number.NEGATIVE_INFINITY;
        for (let index = 0; index < batch.entries.length; index += 1) {
          Vector3.TransformCoordinatesToRef(batch.entries[index].labelPosition, worldMatrix, TMP_CENTER);
          const c3 = index * 3;
          worldCenters[c3] = TMP_CENTER.x;
          worldCenters[c3 + 1] = TMP_CENTER.y;
          worldCenters[c3 + 2] = TMP_CENTER.z;
          if (TMP_CENTER.x < minX) minX = TMP_CENTER.x;
          if (TMP_CENTER.x > maxX) maxX = TMP_CENTER.x;
          if (TMP_CENTER.y < minY) minY = TMP_CENTER.y;
          if (TMP_CENTER.y > maxY) maxY = TMP_CENTER.y;
          if (TMP_CENTER.z < minZ) minZ = TMP_CENTER.z;
          if (TMP_CENTER.z > maxZ) maxZ = TMP_CENTER.z;
        }
        if (Number.isFinite(minX)) {
          TMP_LABEL_BOUNDS_MIN.set(minX - boundsPad, minY - boundsPad, minZ - boundsPad);
          TMP_LABEL_BOUNDS_MAX.set(maxX + boundsPad, maxY + boundsPad, maxZ + boundsPad);
          batch.mesh.getBoundingInfo().reConstruct(
            TMP_LABEL_BOUNDS_MIN,
            TMP_LABEL_BOUNDS_MAX,
            batch.mesh.getWorldMatrix(),
          );
        }
      }
      for (let index = 0; index < batch.entries.length; index += 1) {
        const c3 = index * 3;
        const cx = worldCenters[c3];
        const cy = worldCenters[c3 + 1];
        const cz = worldCenters[c3 + 2];
        const base = index * 12;
        for (let vertex = 0; vertex < 4; vertex += 1) {
          const sx = QUAD_CORNER_X[vertex];
          const sy = QUAD_CORNER_Y[vertex];
          const offset = base + vertex * 3;
          positions[offset] = cx + rx * sx + ux * sy;
          positions[offset + 1] = cy + ry * sx + uy * sy;
          positions[offset + 2] = cz + rz * sx + uz * sy;
        }
      }
      batch.mesh.updateVerticesData('position', positions);
    }
    copyMatrixValues(worldMatrix.m, this.lastWorldMatrixValues);
    copyMatrixValues(cameraMatrix.m, this.lastCameraMatrixValues);
    this.hasSyncedLabels = true;
    this.lastEnabled = enabled;
  }

  private createBatchMetadata(entries: readonly StopperEntry[]): Record<string, unknown> {
    return {
      paintingLineStopperBatch: true,
      generatedUnitInstances: entries.map(entry => entry.metadata),
    };
  }

  private disposeResources(): void {
    for (const batch of this.labelBatches) {
      batch.mesh.dispose(false, false);
      batch.material.dispose();
      batch.texture.dispose();
    }
    this.labelBatches.length = 0;
    this.entries.length = 0;
    this.entriesByRuntimeEntityId.clear();
    for (const proxy of this.highlightProxies.values()) {
      if (!proxy.isDisposed()) proxy.dispose(false, false);
    }
    this.highlightProxies.clear();
    this.pinMesh?.dispose(false, false);
    this.pickMesh?.dispose(false, false);
    this.pinMesh = null;
    this.pickMesh = null;
    this.mapRoot = null;
    this.declaration = null;
    this.hasSyncedLabels = false;
    this.lastEnabled = null;
    this.pinMaterial?.dispose();
    this.pickMaterial?.dispose();
    this.pinMaterial = null;
    this.pickMaterial = null;
  }
}

function writeTranslation(buffer: Float32Array, index: number, position: Vector3): void {
  const offset = index * 16;
  buffer[offset] = 1;
  buffer[offset + 5] = 1;
  buffer[offset + 10] = 1;
  buffer[offset + 12] = position.x;
  buffer[offset + 13] = position.y;
  buffer[offset + 14] = position.z;
  buffer[offset + 15] = 1;
}
