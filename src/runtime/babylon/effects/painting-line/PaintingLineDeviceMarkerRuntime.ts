import { Color3 } from '@babylonjs/core/Maths/math.color.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { DynamicTexture } from '@babylonjs/core/Materials/Textures/dynamicTexture.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh.js';
import type { Scene } from '@babylonjs/core/scene.js';
import type { SceneDocument } from '../../../../editor/model/SceneDocument';
import { getPaintingLineMapDeclaration, type PaintingLineMapDeclaration } from '../../../../editor/model/paintingLineMap';
import { analyzePaintingLineBusiness, type PaintingLineDevice } from '../../../../editor/model/paintingLineBusiness';
import { decodePaintingLinePath } from '../../../../../electron/shared/paintingLineMapContract';
import { collectPaintingLineSourceMeshes } from '../../../../editor/model/paintingLineSourceSelection';
import {
  clearSceneSelectionHighlight,
  createSceneSelectionHighlightLayer,
  type SceneSelectionHighlightLayer,
} from '../../sceneSelectionHighlight';
import {
  copyMatrixValues,
  ensureSyncedWorldMatrix,
  matrixValuesEqual,
} from './paintingLineRuntimeTransforms';
import { setPaintingLineStaticHighlightOverride } from './paintingLineBatchSuppression';
import { PAINTING_LINE_STOPPER_LABEL_HEIGHT_OFFSET_METERS } from './paintingLineTrack';

export type PaintingLineDevicePick = { entityId: string; deviceId: string };
export type PaintingLineSegmentPick = { entityId: string; segmentId: string };
export type PaintingLineMapPick = PaintingLineDevicePick | PaintingLineSegmentPick;
export type PaintingLineDeviceMap = { root: TransformNode; declaration: PaintingLineMapDeclaration };

type Candidate = {
  declaration: PaintingLineMapDeclaration;
  visible: boolean;
  markersVisible: boolean;
  pathsVisible: boolean;
};
type Entry = {
  root: TransformNode;
  pins: Map<string, AbstractMesh>;
  pinSources: Mesh[];
  labels: Array<{ mesh: Mesh; localPosition: Vector3 }>;
  paths: Map<string, Mesh>;
  pathMaterial: StandardMaterial | null;
  selectedPathMaterial: StandardMaterial | null;
  sourceHighlight: SceneSelectionHighlightLayer;
  pathCount: number;
  markersVisible: boolean;
  pathsVisible: boolean;
  materials: StandardMaterial[];
  textures: DynamicTexture[];
  declaration: PaintingLineMapDeclaration;
  mapRoot: TransformNode;
  hasSyncedLabels: boolean;
  lastEnabled: boolean;
  lastWorldMatrixValues: Float32Array;
};

export class PaintingLineDeviceMarkerRuntime {
  private readonly candidates = new Map<string, Candidate>();
  private readonly entries = new Map<string, Entry>();
  private hidden = false;
  private selection: PaintingLineMapPick | null = null;
  constructor(private readonly scene: Scene, private readonly labels = true) {}

  setDocument(document: SceneDocument): void {
    this.candidates.clear();
    for (const id of document.entityIds) {
      const entity = document.entities[id];
      const declaration = getPaintingLineMapDeclaration(entity?.components.modelAsset);
      if (!entity || !declaration || declaration.version !== 2) continue;
      const previous = this.candidates.get(id);
      this.candidates.set(id, {
        declaration,
        visible: entity.visible !== false,
        markersVisible: previous?.markersVisible ?? true,
        pathsVisible: previous?.pathsVisible ?? false,
      });
    }
    for (const [id, entry] of this.entries) {
      if (!this.candidates.has(id)) {
        this.disposeEntry(entry);
        this.entries.delete(id);
      }
    }
  }

  tick(resolveMap: (id: string) => PaintingLineDeviceMap | null): void {
    if (this.hidden) {
      for (const entry of this.entries.values()) {
        entry.root.setEnabled(false);
        for (const label of entry.labels) label.mesh.setEnabled(false);
      }
      return;
    }
    for (const [id, candidate] of this.candidates) {
      const existing = this.entries.get(id);
      if (!candidate.visible || (!candidate.markersVisible && !candidate.pathsVisible)) {
        if (existing) {
          this.disposeEntry(existing);
          this.entries.delete(id);
        }
        continue;
      }
      const resolved = resolveMap(id);
      if (!resolved || resolved.declaration.version !== 2) continue;
      if (existing && existing.declaration === resolved.declaration && existing.mapRoot === resolved.root
        && existing.markersVisible === candidate.markersVisible
        && existing.pathsVisible === candidate.pathsVisible) {
        existing.root.setEnabled(true);
        this.syncLabels(existing);
        continue;
      }
      if (existing) this.disposeEntry(existing);
      const entry = this.createEntry(id, resolved.root, resolved.declaration);
      this.entries.set(id, entry);
      this.syncLabels(entry);
      this.setSelected(this.selection);
    }
  }

  readPick(mesh: AbstractMesh | null): PaintingLineDevicePick | null {
    const metadata = mesh?.metadata;
    return typeof metadata?.paintingLineDeviceId === 'string' && typeof metadata?.editorEntityId === 'string'
      ? { entityId: metadata.editorEntityId, deviceId: metadata.paintingLineDeviceId }
      : null;
  }

  setSelected(selection: PaintingLineMapPick | null): void {
    this.selection = selection;
    for (const [entityId, entry] of this.entries) {
      for (const [deviceId, pin] of entry.pins) {
        const selected = selection?.entityId === entityId && 'deviceId' in selection
          && selection.deviceId === deviceId;
        pin.scaling.setAll(selected ? 1.65 : 1);
      }
      for (const [segmentId, path] of entry.paths) {
        const selected = selection?.entityId === entityId && 'segmentId' in selection
          && selection.segmentId === segmentId;
        path.material = selected ? entry.selectedPathMaterial : entry.pathMaterial;
      }
      const segmentId = selection?.entityId === entityId && 'segmentId' in selection
        ? selection.segmentId
        : null;
      const sourceMeshes = segmentId
        ? collectPaintingLineSourceMeshes(entry.mapRoot, entry.declaration, segmentId)
        : [];
      setPaintingLineStaticHighlightOverride(entry.mapRoot, this.hidden ? [] : sourceMeshes);
      if (sourceMeshes.length) entry.sourceHighlight.setSelectionGroups([sourceMeshes]);
      else clearSceneSelectionHighlight(entry.sourceHighlight, this.scene);
      entry.sourceHighlight.isEnabled = !this.hidden;
    }
  }

  setEntityVisibility(entityId: string, visibility: { markers: boolean; paths: boolean }): void {
    const candidate = this.candidates.get(entityId);
    if (!candidate) return;
    candidate.markersVisible = visibility.markers;
    candidate.pathsVisible = visibility.paths;
  }

  setHidden(hidden: boolean): void {
    this.hidden = hidden;
    for (const [id, entry] of this.entries) {
      entry.root.setEnabled(!hidden && this.candidates.get(id)?.visible === true);
      this.syncLabels(entry);
      entry.sourceHighlight.isEnabled = !hidden;
    }
  }

  getDeviceCount(entityId: string): number {
    return this.entries.get(entityId)?.pins.size ?? 0;
  }

  getPathCount(entityId: string): number {
    return this.entries.get(entityId)?.pathCount ?? 0;
  }

  dispose(): void {
    for (const entry of this.entries.values()) this.disposeEntry(entry);
    this.entries.clear();
    this.candidates.clear();
  }

  private createEntry(
    entityId: string,
    mapRoot: TransformNode,
    declaration: PaintingLineMapDeclaration,
  ): Entry {
    if (declaration.version !== 2) throw new Error('只有 v2 涂装线业务图支持设备标记。');
    const analysis = analyzePaintingLineBusiness(declaration);
    const root = new TransformNode(`${entityId}_paintingLineDevices`, this.scene);
    root.parent = mapRoot;
    root.metadata = { editorOverlay: true };
    const materials: StandardMaterial[] = [];
    const textures: DynamicTexture[] = [];
    const pins = new Map<string, AbstractMesh>();
    const pinSources: Mesh[] = [];
    const labels: Entry['labels'] = [];
    const candidate = this.candidates.get(entityId);
    const markersVisible = candidate?.markersVisible ?? true;
    const pathsVisible = candidate?.pathsVisible ?? false;
    if (markersVisible) {
      const stopperMaterial = this.createMaterial(`${entityId}_paintingLineStopper`, '#ff9f43');
      const switchMaterial = this.createMaterial(`${entityId}_paintingLineSwitch`, '#35d0ff');
      const issueMaterial = this.createMaterial(`${entityId}_paintingLineIssue`, '#ff5c7a');
      materials.push(stopperMaterial, switchMaterial, issueMaterial);
      const pinSourceMap = new Map<string, Mesh>();
      const getPinSource = (kind: 'switch' | 'stopper', hasIssue: boolean): Mesh => {
        const key = `${kind}_${hasIssue ? 'issue' : 'ok'}`;
        let source = pinSourceMap.get(key);
        if (!source) {
          source = MeshBuilder.CreateSphere(`${entityId}_paintingLinePinSource_${key}`, {
            diameter: kind === 'switch' ? 0.48 : 0.38,
            segments: 8,
          }, this.scene);
          source.material = hasIssue ? issueMaterial : kind === 'switch' ? switchMaterial : stopperMaterial;
          source.receiveShadows = false;
          source.renderingGroupId = 0;
          source.isPickable = false;
          source.setEnabled(false);
          pinSourceMap.set(key, source);
          pinSources.push(source);
        }
        return source;
      };
      let sharedLabelGeometry: Mesh['geometry'] = null;
      for (const device of analysis.devices) {
        const pinSource = getPinSource(device.kind === 'switch' ? 'switch' : 'stopper', device.issueCodes.length > 0);
        const pin = pinSource.createInstance(`${entityId}_${device.id}_paintingLineDevice`);
        pin.parent = root;
        pin.position.set(device.position.x, device.position.y + 0.7, device.position.z);
        pin.isPickable = true;
        pin.metadata = { editorOverlay: true, editorEntityId: entityId, paintingLineDeviceId: device.id };
        pins.set(device.id, pin);
        const stem = MeshBuilder.CreateLines(`${entityId}_${device.id}_paintingLineDeviceStem`, {
          points: [
            new Vector3(device.position.x, device.position.y + 0.03, device.position.z),
            new Vector3(device.position.x, device.position.y + 0.5, device.position.z),
          ],
        }, this.scene);
        stem.parent = root;
        stem.color = device.kind === 'switch' ? Color3.FromHexString('#35d0ff') : Color3.FromHexString('#ff9f43');
        stem.isPickable = false;
        stem.receiveShadows = false;
        stem.renderingGroupId = 0;
        if (this.labels) {
          const label = this.createLabel(entityId, device, textures, materials, sharedLabelGeometry);
          if (!sharedLabelGeometry && label.geometry) {
            sharedLabelGeometry = label.geometry;
          }
          labels.push({
            mesh: label,
            localPosition: new Vector3(
              device.position.x,
              device.position.y + (device.kind === 'switch' ? 1.2 : PAINTING_LINE_STOPPER_LABEL_HEIGHT_OFFSET_METERS),
              device.position.z,
            ),
          });
        }
      }
    }
    let pathCount = 0;
    const paths = new Map<string, Mesh>();
    let pathMaterial: StandardMaterial | null = null;
    let selectedPathMaterial: StandardMaterial | null = null;
    if (pathsVisible) {
      pathMaterial = this.createMaterial(`${entityId}_paintingLinePath`, '#00e5ff', false);
      pathMaterial.disableDepthWrite = true;
      pathMaterial.freeze();
      selectedPathMaterial = this.createMaterial(`${entityId}_paintingLinePathSelected`, '#fff200', false);
      selectedPathMaterial.disableDepthWrite = true;
      selectedPathMaterial.freeze();
      materials.push(pathMaterial, selectedPathMaterial);
      for (const segment of declaration.segments) {
        const points = decodePaintingLinePath(segment.geometry.path);
        if (!points || points.length < 2) continue;
        const path = MeshBuilder.CreateTube(`${entityId}_${segment.id}_paintingLinePath`, {
          path: points.map(point => new Vector3(point.x, point.y + 0.14, point.z)),
          radius: 0.09,
          tessellation: 8,
        }, this.scene);
        path.parent = root;
        path.material = pathMaterial;
        path.isPickable = false;
        path.receiveShadows = false;
        path.renderingGroupId = 0;
        path.metadata = { editorOverlay: true, editorEntityId: entityId, paintingLineSegmentId: segment.id };
        paths.set(segment.id, path);
        pathCount += 1;
      }
    }
    root.setEnabled(candidate?.visible !== false && !this.hidden);
    const sourceHighlight = createSceneSelectionHighlightLayer(this.scene, `${entityId}_paintingLineSourceSelection`);
    sourceHighlight.isEnabled = !this.hidden;
    return {
      root, pins, pinSources, labels, paths, pathMaterial, selectedPathMaterial, sourceHighlight, pathCount,
      markersVisible, pathsVisible, materials, textures, declaration, mapRoot,
      hasSyncedLabels: false, lastEnabled: false, lastWorldMatrixValues: new Float32Array(16),
    };
  }

  private syncLabels(entry: Entry): void {
    const worldMatrix = ensureSyncedWorldMatrix(entry.mapRoot);
    const enabled = entry.root.isEnabled();
    if (
      entry.hasSyncedLabels
      && entry.lastEnabled === enabled
      && matrixValuesEqual(worldMatrix.m, entry.lastWorldMatrixValues)
    ) {
      return;
    }
    const worldScaling = entry.mapRoot.absoluteScaling;
    for (const label of entry.labels) {
      Vector3.TransformCoordinatesToRef(label.localPosition, worldMatrix, label.mesh.position);
      label.mesh.scaling.copyFrom(worldScaling);
      label.mesh.setEnabled(enabled);
    }
    copyMatrixValues(worldMatrix.m, entry.lastWorldMatrixValues);
    entry.lastEnabled = enabled;
    entry.hasSyncedLabels = true;
  }

  private createMaterial(name: string, color: string, freeze = true): StandardMaterial {
    const material = new StandardMaterial(name, this.scene);
    material.disableLighting = true;
    material.emissiveColor = Color3.FromHexString(color);
    material.diffuseColor = Color3.Black();
    if (freeze) material.freeze();
    return material;
  }

  private createLabel(
    entityId: string,
    device: PaintingLineDevice,
    textures: DynamicTexture[],
    materials: StandardMaterial[],
    sharedGeometry: Mesh['geometry'],
  ): Mesh {
    const texture = new DynamicTexture(`${entityId}_${device.id}_paintingLineDeviceLabel`, {
      width: 256, height: 80,
    }, this.scene, true);
    texture.hasAlpha = true;
    const context = texture.getContext() as CanvasRenderingContext2D;
    context.clearRect(0, 0, 256, 80);
    context.fillStyle = 'rgba(8, 16, 28, 0.88)';
    context.fillRect(0, 0, 256, 80);
    context.strokeStyle = device.issueCodes.length ? '#ff5c7a' : device.kind === 'switch' ? '#35d0ff' : '#ff9f43';
    context.lineWidth = 4;
    context.strokeRect(2, 2, 252, 76);
    context.fillStyle = '#f4f8ff';
    context.font = 'bold 38px sans-serif';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.fillText(`${device.kind === 'switch' ? '道岔' : '停止器'} ${device.id}`, 128, 40);
    texture.update();
    textures.push(texture);
    const material = new StandardMaterial(`${entityId}_${device.id}_paintingLineDeviceLabelMat`, this.scene);
    material.disableLighting = true;
    material.emissiveTexture = texture;
    material.opacityTexture = texture;
    material.diffuseColor = Color3.Black();
    material.backFaceCulling = false;
    material.freeze();
    materials.push(material);
    let label: Mesh;
    if (sharedGeometry) {
      label = new Mesh(`${entityId}_${device.id}_paintingLineDeviceLabel`, this.scene);
      sharedGeometry.applyToMesh(label);
    } else {
      label = MeshBuilder.CreatePlane(`${entityId}_${device.id}_paintingLineDeviceLabel`, {
        width: 1.8, height: 0.56,
      }, this.scene);
    }
    label.material = material;
    label.billboardMode = Mesh.BILLBOARDMODE_ALL;
    label.isPickable = true;
    label.receiveShadows = false;
    label.renderingGroupId = 0;
    label.metadata = { editorOverlay: true, editorEntityId: entityId, paintingLineDeviceId: device.id };
    return label;
  }

  private disposeEntry(entry: Entry): void {
    setPaintingLineStaticHighlightOverride(entry.mapRoot, []);
    entry.sourceHighlight.dispose();
    entry.root.dispose(false, false);
    for (const pinSource of entry.pinSources) pinSource.dispose(false, false);
    for (const label of entry.labels) label.mesh.dispose();
    for (const material of entry.materials) material.dispose();
    for (const texture of entry.textures) texture.dispose();
  }
}
