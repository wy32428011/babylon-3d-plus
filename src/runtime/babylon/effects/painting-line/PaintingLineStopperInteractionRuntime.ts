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
import './paintingLineStopperClickAdapter';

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
};

const LABEL_TEXTURE_WIDTH = 256;
const LABEL_TEXTURE_HEIGHT = 80;
const LABEL_ATLAS_COLUMNS = 16;
const LABELS_PER_ATLAS = 256;
const LABEL_WORLD_WIDTH = 1.8;
const LABEL_WORLD_HEIGHT = 0.56;

export class PaintingLineStopperInteractionRuntime {
  private mapRoot: TransformNode | null = null;
  private declaration: PaintingLineMapDeclaration | null = null;
  private readonly entries: StopperEntry[] = [];
  private readonly labelBatches: LabelBatch[] = [];
  private pinMesh: Mesh | null = null;
  private pickMesh: Mesh | null = null;
  private pinMaterial: StandardMaterial | null = null;
  private pickMaterial: StandardMaterial | null = null;
  private lastWorldMatrix: Matrix | null = null;
  private lastCameraMatrix: Matrix | null = null;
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
      this.entries.push({
        metadata: {
          generatorEntityId: this.generatorId,
          sourceAssetCode: device.id,
          generatedUnitEntityId: runtimeEntityId,
          paintingLineStopperId: device.id,
          paintingLineMapEntityId: options.mapEntityId,
        },
        pinPosition: new Vector3(device.position.x, device.position.y + 0.7, device.position.z),
        labelPosition: new Vector3(device.position.x, device.position.y + 1.2, device.position.z),
      });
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

  private createPinAndPickBatches(mapRoot: TransformNode): void {
    this.pinMaterial = new StandardMaterial(`${this.generatorId}_paintingLineStopperInteractionMaterial`, this.scene);
    this.pinMaterial.disableLighting = true;
    this.pinMaterial.emissiveColor = Color3.FromHexString('#ff9f43');
    this.pinMaterial.diffuseColor = Color3.Black();
    this.pickMaterial = new StandardMaterial(`${this.generatorId}_paintingLineStopperPickMaterial`, this.scene);
    this.pickMaterial.alpha = 0;
    this.pickMaterial.disableLighting = true;
    this.pickMaterial.disableDepthWrite = true;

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
    mesh.alwaysSelectAsActiveMesh = true;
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

    const positions = new Float32Array(entries.length * 12);
    const uv = new Float32Array(entries.length * 8);
    const indices: number[] = [];
    const localUv = [0, 0, 1, 0, 1, 1, 0, 1];
    for (let index = 0; index < entries.length; index += 1) {
      const column = index % columns;
      const row = Math.floor(index / columns);
      for (let vertex = 0; vertex < 4; vertex += 1) {
        uv[(index * 4 + vertex) * 2] = (column + localUv[vertex * 2]) / columns;
        uv[(index * 4 + vertex) * 2 + 1] = (row + localUv[vertex * 2 + 1]) / rows;
      }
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
    mesh.alwaysSelectAsActiveMesh = true;
    mesh.renderingGroupId = 0;
    mesh.metadata = {
      ...this.createBatchMetadata(entries),
      paintingLineStopperFaceMapped: true,
    };
    return { mesh, material, texture, entries, positions };
  }

  private syncLabels(): void {
    if (!this.mapRoot) return;
    this.mapRoot.computeWorldMatrix(true);
    const worldMatrix = this.mapRoot.getWorldMatrix();
    const cameraMatrix = this.scene.activeCamera?.getWorldMatrix() ?? Matrix.Identity();
    const enabled = this.mapRoot.isEnabled();
    if (this.lastEnabled === enabled && this.lastWorldMatrix?.equals(worldMatrix)
      && this.lastCameraMatrix?.equals(cameraMatrix)) return;
    const worldScaling = this.mapRoot.absoluteScaling;
    this.pinMesh?.setEnabled(enabled);
    this.pickMesh?.setEnabled(enabled);

    const right = Vector3.TransformNormal(Vector3.Right(), cameraMatrix).normalize();
    const up = Vector3.TransformNormal(Vector3.Up(), cameraMatrix).normalize();
    const halfWidth = LABEL_WORLD_WIDTH * worldScaling.x / 2;
    const halfHeight = LABEL_WORLD_HEIGHT * worldScaling.y / 2;
    for (const batch of this.labelBatches) {
      batch.mesh.setEnabled(enabled);
      for (let index = 0; index < batch.entries.length; index += 1) {
        const center = Vector3.TransformCoordinates(batch.entries[index].labelPosition, worldMatrix);
        const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
        for (let vertex = 0; vertex < 4; vertex += 1) {
          const [x, y] = corners[vertex];
          const offset = (index * 4 + vertex) * 3;
          batch.positions[offset] = center.x + right.x * x * halfWidth + up.x * y * halfHeight;
          batch.positions[offset + 1] = center.y + right.y * x * halfWidth + up.y * y * halfHeight;
          batch.positions[offset + 2] = center.z + right.z * x * halfWidth + up.z * y * halfHeight;
        }
      }
      batch.mesh.setVerticesData('position', batch.positions, false);
      batch.mesh.refreshBoundingInfo();
    }
    this.lastWorldMatrix = worldMatrix.clone();
    this.lastCameraMatrix = cameraMatrix.clone();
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
    this.pinMesh?.dispose(false, false);
    this.pickMesh?.dispose(false, false);
    this.pinMesh = null;
    this.pickMesh = null;
    this.mapRoot = null;
    this.declaration = null;
    this.lastWorldMatrix = null;
    this.lastCameraMatrix = null;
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
