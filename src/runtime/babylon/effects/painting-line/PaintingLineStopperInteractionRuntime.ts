import { Color3 } from '@babylonjs/core/Maths/math.color.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { DynamicTexture } from '@babylonjs/core/Materials/Textures/dynamicTexture.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import type { Scene } from '@babylonjs/core/scene.js';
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
  pin: Mesh;
  pick: Mesh;
  label: Mesh;
  localLabelPosition: Vector3;
  labelMaterial: StandardMaterial;
  texture: DynamicTexture;
};

export class PaintingLineStopperInteractionRuntime {
  private root: TransformNode | null = null;
  private mapRoot: TransformNode | null = null;
  private declaration: PaintingLineMapDeclaration | null = null;
  private readonly entries = new Map<string, StopperEntry>();
  private pinMaterial: StandardMaterial | null = null;
  private pickMaterial: StandardMaterial | null = null;

  constructor(private readonly scene: Scene, private readonly generatorId: string) {}

  sync(options: SyncOptions): void {
    if (!options.enabled || options.declaration.version !== 2) {
      this.disposeResources();
      return;
    }
    if (this.root && this.mapRoot === options.mapRoot && this.declaration === options.declaration) {
      this.syncLabels();
      return;
    }
    this.disposeResources();
    this.mapRoot = options.mapRoot;
    this.declaration = options.declaration;
    this.root = new TransformNode(`${this.generatorId}_paintingLineStopperInteraction`, this.scene);
    this.root.parent = options.mapRoot;
    this.root.metadata = { paintingLineRuntimeOverlay: true };
    this.pinMaterial = new StandardMaterial(`${this.generatorId}_paintingLineStopperInteractionMaterial`, this.scene);
    this.pinMaterial.disableLighting = true;
    this.pinMaterial.emissiveColor = Color3.FromHexString('#ff9f43');
    this.pinMaterial.diffuseColor = Color3.Black();
    this.pickMaterial = new StandardMaterial(`${this.generatorId}_paintingLineStopperPickMaterial`, this.scene);
    this.pickMaterial.alpha = 0;
    this.pickMaterial.disableLighting = true;
    this.pickMaterial.disableDepthWrite = true;

    const analysis = analyzePaintingLineBusiness(options.declaration);
    for (const device of analysis.devices) {
      if (device.kind !== 'stopper') continue;
      const runtimeEntityId = createPaintingLineStopperRuntimeEntityId(this.generatorId, device.id);
      const metadata = {
        generatorEntityId: this.generatorId,
        sourceAssetCode: device.id,
        generatedUnitEntityId: runtimeEntityId,
        paintingLineStopperId: device.id,
        paintingLineMapEntityId: options.mapEntityId,
      };
      const pin = MeshBuilder.CreateSphere(`${runtimeEntityId}_marker`, {
        diameter: 0.38,
        segments: 8,
      }, this.scene);
      pin.parent = this.root;
      pin.position.set(device.position.x, device.position.y + 0.7, device.position.z);
      pin.material = this.pinMaterial;
      pin.isPickable = true;
      pin.renderingGroupId = 0;
      pin.metadata = metadata;

      const pick = MeshBuilder.CreateBox(`${runtimeEntityId}_pick`, { size: 0.9 }, this.scene);
      pick.parent = this.root;
      pick.position.copyFrom(pin.position);
      pick.material = this.pickMaterial;
      pick.isPickable = true;
      pick.renderingGroupId = 0;
      pick.metadata = { ...metadata };

      const texture = new DynamicTexture(`${runtimeEntityId}_texture`, {
        width: 256, height: 80,
      }, this.scene, true);
      texture.hasAlpha = true;
      const context = texture.getContext() as CanvasRenderingContext2D;
      context.clearRect(0, 0, 256, 80);
      context.fillStyle = 'rgba(8, 16, 28, 0.88)';
      context.fillRect(0, 0, 256, 80);
      context.strokeStyle = '#ff9f43';
      context.lineWidth = 4;
      context.strokeRect(2, 2, 252, 76);
      context.fillStyle = '#f4f8ff';
      context.font = 'bold 38px sans-serif';
      context.textAlign = 'center';
      context.textBaseline = 'middle';
      context.fillText(`停止器 ${device.id}`, 128, 40);
      texture.update();
      const labelMaterial = new StandardMaterial(`${runtimeEntityId}_labelMaterial`, this.scene);
      labelMaterial.disableLighting = true;
      labelMaterial.emissiveTexture = texture;
      labelMaterial.opacityTexture = texture;
      labelMaterial.diffuseColor = Color3.Black();
      labelMaterial.backFaceCulling = false;
      const label = MeshBuilder.CreatePlane(`${runtimeEntityId}_label`, {
        width: 1.8, height: 0.56,
      }, this.scene);
      label.material = labelMaterial;
      label.billboardMode = Mesh.BILLBOARDMODE_ALL;
      label.isPickable = true;
      label.renderingGroupId = 0;
      label.metadata = { ...metadata };
      this.entries.set(runtimeEntityId, {
        pin, pick, label,
        localLabelPosition: new Vector3(device.position.x, device.position.y + 1.2, device.position.z),
        labelMaterial, texture,
      });
    }
    this.syncLabels();
  }

  private syncLabels(): void {
    if (!this.mapRoot) return;
    this.mapRoot.computeWorldMatrix(true);
    const worldMatrix = this.mapRoot.getWorldMatrix();
    const worldScaling = this.mapRoot.absoluteScaling;
    const enabled = this.mapRoot.isEnabled();
    for (const entry of this.entries.values()) {
      Vector3.TransformCoordinatesToRef(entry.localLabelPosition, worldMatrix, entry.label.position);
      entry.label.scaling.copyFrom(worldScaling);
      entry.label.setEnabled(enabled);
    }
  }

  disable(): void {
    this.disposeResources();
  }

  dispose(): void {
    this.disposeResources();
  }

  private disposeResources(): void {
    for (const entry of this.entries.values()) {
      entry.label.dispose(false, false);
      entry.pick.dispose(false, false);
      entry.pin.dispose(false, false);
      entry.labelMaterial.dispose();
      entry.texture.dispose();
    }
    this.entries.clear();
    this.root?.dispose(false, false);
    this.root = null;
    this.mapRoot = null;
    this.declaration = null;
    this.pinMaterial?.dispose();
    this.pickMaterial?.dispose();
    this.pinMaterial = null;
    this.pickMaterial = null;
  }
}
