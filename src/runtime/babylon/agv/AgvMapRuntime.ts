import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { Color3 } from '@babylonjs/core/Maths/math.color.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder.js';
import '@babylonjs/core/Meshes/thinInstanceMesh.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import type { Scene } from '@babylonjs/core/scene.js';
import type { AgvMapComponent } from '../../../editor/model/components';
import { getAgvMapDefinition } from '../../../editor/model/agvMapLibrary.ts';
import { mapAgvPointToScene, resolveAgvMapTrackPoints, type AgvMapDefinition, type AgvMapPoint } from '../../../editor/model/agvMap.ts';
import { getAgvMapPlane } from './agvMapPlane.ts';

const TRACK_COLOR = Color3.FromHexString('#20d9ff');
const NODE_COLOR = '#ffb020';
const MAP_HEIGHT_OFFSET_METERS = 0.035;
const MAX_LINE_BATCH_POINTS = 32_000;
const SPATIAL_PARTITION_MIN_NODES = 256;
const NODE_SPATIAL_CELL_METERS = 48;

/** AGV 地图只持有运行时几何；地图选择、映射与比例尺的权威数据仍在 SceneDocument。 */
export class AgvMapRuntime {
  public readonly root: TransformNode;
  private component: AgvMapComponent | null = null;
  private nodeMaterial: StandardMaterial | null = null;

  constructor(scene: Scene, entityId: string) {
    this.root = new TransformNode(`${entityId}_agvMapRoot`, scene);
    this.root.metadata = { editorOverlay: true };
  }

  public sync(component: AgvMapComponent, visible: boolean): void {
    const map = getAgvMapDefinition(component);
    this.root.setEnabled(visible && component.showTrajectories && Boolean(map));
    const previous = this.component;
    if (previous && getAgvMapDefinition(previous) === map
      && previous.showTrajectories === component.showTrajectories
      && previous.xAxis === component.xAxis && previous.yAxis === component.yAxis
      && previous.scale === component.scale) return;
    this.component = component;
    this.clearGeometry();
    if (!map || !component.showTrajectories) return;

    const scene = this.root.getScene();
    this.nodeMaterial = new StandardMaterial(`${map.id}_businessNodeMaterial`, scene);
    this.nodeMaterial.disableLighting = true;
    this.nodeMaterial.emissiveColor = Color3.FromHexString(NODE_COLOR);
    this.nodeMaterial.diffuseColor = Color3.Black();
    this.nodeMaterial.freeze();
    if (map === component.importedMap) {
      this.buildImportedMap(map, component, this.nodeMaterial);
      return;
    }
    for (const track of map.tracks) {
      const points = resolveAgvMapTrackPoints(map, track).map(point => {
        const position = mapAgvPointToScene(point, component);
        return new Vector3(position.x, position.y + MAP_HEIGHT_OFFSET_METERS, position.z);
      });
      if (points.length < 2) continue;
      const line = MeshBuilder.CreateLines(`${map.id}_${track.id}_track`, { points }, scene);
      line.parent = this.root;
      line.color = TRACK_COLOR;
      line.isPickable = false;
      line.checkCollisions = false;
      line.metadata = { editorOverlay: true, agvMapTrackId: track.id };
    }

    for (const node of map.nodes) {
      const position = mapAgvPointToScene(node, component);
      const marker = MeshBuilder.CreateSphere(`${map.id}_${node.id}_businessNode`, { diameter: 0.28, segments: 2 }, scene);
      marker.parent = this.root;
      marker.position.set(position.x, position.y + MAP_HEIGHT_OFFSET_METERS * 2, position.z);
      marker.material = this.nodeMaterial;
      marker.isPickable = false;
      marker.checkCollisions = false;
      marker.metadata = { editorOverlay: true, agvBusinessNodeId: node.id };
    }
  }

  /** 批量绘制实图路线和点位，避免为数千个图元分别提交绘制。 */
  private buildImportedMap(map: AgvMapDefinition, component: AgvMapComponent, material: StandardMaterial): void {
    const scene = this.root.getScene();
    const { up } = getAgvMapPlane(component);
    const trackOffset = up.scale(MAP_HEIGHT_OFFSET_METERS * component.scale);
    const nodeOffset = trackOffset.scale(2);
    const toVector = (point: AgvMapPoint, offset: Vector3) => {
      const { x, y, z } = mapAgvPointToScene(point, component);
      return new Vector3(x + offset.x, y + offset.y, z + offset.z);
    };
    const nodesById = new Map(map.nodes.map(node => [node.id, node]));
    let lines: Vector3[][] = [];
    let pointCount = 0;
    let batch = 0;
    const drawLines = () => {
      if (lines.length === 0) return;
      const mesh = MeshBuilder.CreateLineSystem(`${map.id}_tracks_${batch++}`, { lines }, scene);
      mesh.parent = this.root;
      mesh.color = TRACK_COLOR;
      mesh.isPickable = false;
      mesh.receiveShadows = false;
      mesh.checkCollisions = false;
      mesh.metadata = { editorOverlay: true };
      lines = [];
      pointCount = 0;
    };
    for (const track of map.tracks) {
      const from = nodesById.get(track.fromNodeId);
      const to = nodesById.get(track.toNodeId);
      const points = track.points ?? (from && to ? [from, to] : []);
      if (points.length < 2) continue;
      if (pointCount + points.length > MAX_LINE_BATCH_POINTS) drawLines();
      lines.push(points.map(point => toVector(point, trackOffset)));
      pointCount += points.length;
    }
    drawLines();

    if (map.nodes.length === 0) return;
    if (map.nodes.length < SPATIAL_PARTITION_MIN_NODES) {
      this.createBusinessNodeBatch(`${map.id}_businessNodes`, map.nodes, nodeOffset, toVector, material, scene);
      return;
    }

    // 大规模导入地图（如 3,000+ 点位）按 48m 空间网格分块，使局部视角下视野外 80%+ 的点位球被 Babylon 原生视锥剔除。
    const cells = new Map<string, Array<{ x: number; y: number; z: number }>>();
    for (let index = 0; index < map.nodes.length; index += 1) {
      const pos = toVector(map.nodes[index], nodeOffset);
      const cellX = Math.floor(pos.x / NODE_SPATIAL_CELL_METERS);
      const cellZ = Math.floor(pos.z / NODE_SPATIAL_CELL_METERS);
      const key = `${cellX},${cellZ}`;
      const list = cells.get(key);
      if (list) list.push({ x: pos.x, y: pos.y, z: pos.z });
      else cells.set(key, [{ x: pos.x, y: pos.y, z: pos.z }]);
    }

    if (cells.size <= 1) {
      this.createBusinessNodeBatch(`${map.id}_businessNodes`, map.nodes, nodeOffset, toVector, material, scene);
      return;
    }

    let cellOrdinal = 0;
    for (const positions of cells.values()) {
      const markers = MeshBuilder.CreateSphere(`${map.id}_businessNodes_${cellOrdinal++}`, { diameter: 0.28, segments: 2 }, scene);
      const matrices = new Float32Array(positions.length * 16);
      for (let index = 0; index < positions.length; index += 1) {
        const p = positions[index];
        const offset = index * 16;
        matrices[offset] = matrices[offset + 5] = matrices[offset + 10] = matrices[offset + 15] = 1;
        matrices[offset + 12] = p.x;
        matrices[offset + 13] = p.y;
        matrices[offset + 14] = p.z;
      }
      markers.parent = this.root;
      markers.material = material;
      markers.isPickable = false;
      markers.receiveShadows = false;
      markers.checkCollisions = false;
      markers.metadata = { editorOverlay: true };
      markers.thinInstanceSetBuffer('matrix', matrices, 16, true);
      markers.thinInstanceRefreshBoundingInfo(true);
    }
  }

  private createBusinessNodeBatch(
    name: string,
    nodes: readonly AgvMapPoint[],
    nodeOffset: Vector3,
    toVector: (point: AgvMapPoint, offset: Vector3) => Vector3,
    material: StandardMaterial,
    scene: Scene,
  ): void {
    const markers = MeshBuilder.CreateSphere(name, { diameter: 0.28, segments: 2 }, scene);
    const matrices = new Float32Array(nodes.length * 16);
    for (let index = 0; index < nodes.length; index += 1) {
      const { x, y, z } = toVector(nodes[index], nodeOffset);
      const offset = index * 16;
      matrices[offset] = matrices[offset + 5] = matrices[offset + 10] = matrices[offset + 15] = 1;
      matrices[offset + 12] = x;
      matrices[offset + 13] = y;
      matrices[offset + 14] = z;
    }
    markers.parent = this.root;
    markers.material = material;
    markers.isPickable = false;
    markers.receiveShadows = false;
    markers.checkCollisions = false;
    markers.metadata = { editorOverlay: true };
    markers.thinInstanceSetBuffer('matrix', matrices, 16, true);
    markers.thinInstanceRefreshBoundingInfo(true);
  }

  private clearGeometry(): void {
    for (const mesh of this.root.getChildMeshes(false) as Mesh[]) mesh.dispose(false, true);
    this.nodeMaterial?.dispose();
    this.nodeMaterial = null;
  }

  public dispose(): void {
    this.component = null;
    this.clearGeometry();
    this.root.dispose();
  }
}
