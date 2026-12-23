import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh.js';
import { InstancedMesh } from '@babylonjs/core/Meshes/instancedMesh.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import {
  PAINTING_LINE_LIFT_CARRIAGE_NODE_NAME,
  PAINTING_LINE_LIFT_COUNTERWEIGHT_NODE_NAME,
  PAINTING_LINE_LIFT_DRIVE_AND_CHAINS_NODE_NAME,
} from '../../../../editor/model/paintingLineLift';
import { PAINTING_LINE_LIFT_CARRIAGE_AXLE_LOCAL_Y } from './paintingLineLiftTraffic';
import { ensureSyncedWorldMatrix } from './paintingLineRuntimeTransforms';

const AXLE_LOCAL_OFFSET = new Vector3(0, PAINTING_LINE_LIFT_CARRIAGE_AXLE_LOCAL_Y, 0);
/** 配重反向行程比例及相对提升机地面的安全行程范围（配重高 1.48 m，顶驱机构主体位于约 9.26 m 以上）。 */
const COUNTERWEIGHT_TRAVEL_RATIO = 0.5;
const COUNTERWEIGHT_MIN_ABOVE_GROUND = 0.8;
const COUNTERWEIGHT_MAX_ABOVE_GROUND = 7.65;
const CABLE_MIN_LENGTH_LOCAL = 0.02;

type CarriageBaseline = {
  originOffsetFromAxleWorld: Vector3;
  axleOwnerPoint: Vector3;
};

type CounterweightBaseline = {
  originWorld: Vector3;
  initialCarriageOriginWorldY: number;
  groundWorldY: number;
};

type CableGroupRig = {
  mesh: Mesh;
  anchorLocalY: number;
  attachBaseLocalY: number;
  baseLength: number;
  initialOwnerOriginInDriveY: number;
};

type LiftCableRig = {
  driveNode: AbstractMesh;
  originalVisible: boolean;
  staticMesh: Mesh | null;
  carriageCables: CableGroupRig | null;
  counterweightCables: CableGroupRig | null;
};

type LiftNodeRecord = {
  root: TransformNode;
  carriage: TransformNode;
  counterweight: TransformNode | null;
  driveAndChains: TransformNode | null;
  carriageBaseline: CarriageBaseline;
  counterweightBaseline: CounterweightBaseline | null;
  cableRig: LiftCableRig | null;
};

/** 涂装线提升机载货台、配重与牵引线缆驱动：按 owner 空间下轨道底面目标高度做基线绝对定位并立即同步世界矩阵，重复调用幂等且无漂移。 */
export class PaintingLineLiftNodeAnimator {
  private readonly records = new Map<string, LiftNodeRecord>();

  /** 读取载货台当前下轨道底面参考点高度（owner 空间 Y）；强制同步自身及父链矩阵，供梯内小车高度直接跟随机械节点。 */
  readCurrentCarriageAxleOwnerY(modelRoot: TransformNode, ownerRoot: TransformNode): number | null {
    if (modelRoot.isDisposed() || ownerRoot.isDisposed()) return null;
    const { carriage } = findPaintingLineLiftNodes(modelRoot);
    if (!carriage || carriage.isDisposed()) return null;
    const worldMatrix = carriage.computeWorldMatrix(true);
    const axleWorldPoint = Vector3.TransformCoordinates(AXLE_LOCAL_OFFSET, worldMatrix);
    const ownerWorld = ensureSyncedWorldMatrix(ownerRoot);
    return Vector3.TransformCoordinates(axleWorldPoint, Matrix.Invert(ownerWorld)).y;
  }

  applyTarget(
    liftId: string,
    modelRoot: TransformNode,
    ownerRoot: TransformNode,
    targetAxleOwnerY: number,
  ): boolean {
    if (modelRoot.isDisposed() || ownerRoot.isDisposed() || !Number.isFinite(targetAxleOwnerY)) return false;
    const pair = findPaintingLineLiftNodes(modelRoot);
    if (!pair.carriage || pair.carriage.isDisposed()) return false;

    const { carriage } = pair;
    if (carriage.isWorldMatrixFrozen) carriage.unfreezeWorldMatrix();
    const counterweight = pair.counterweight && !pair.counterweight.isDisposed() ? pair.counterweight : null;
    if (counterweight?.isWorldMatrixFrozen) counterweight.unfreezeWorldMatrix();
    const driveAndChains = pair.driveAndChains && !pair.driveAndChains.isDisposed() ? pair.driveAndChains : null;

    let record = this.records.get(liftId);
    if (record && (
      record.carriage !== carriage
      || record.root !== modelRoot
      || record.counterweight !== counterweight
      || record.driveAndChains !== driveAndChains
    )) {
      disposeCableRig(record.cableRig);
      this.records.delete(liftId);
      record = undefined;
    }
    if (!record) {
      const carriageWorld = carriage.computeWorldMatrix(true);
      const baselineAxleWorld = Vector3.TransformCoordinates(AXLE_LOCAL_OFFSET, carriageWorld);
      const baselineOriginWorld = Vector3.TransformCoordinates(Vector3.Zero(), carriageWorld);
      const counterweightBaseline = counterweight
        ? {
          originWorld: Vector3.TransformCoordinates(Vector3.Zero(), counterweight.computeWorldMatrix(true)),
          initialCarriageOriginWorldY: baselineOriginWorld.y,
          groundWorldY: Vector3.TransformCoordinates(Vector3.Zero(), modelRoot.computeWorldMatrix(true)).y,
        }
        : null;
      const cableRig = createLiftCableRig(
        liftId,
        driveAndChains,
        carriage,
        counterweight,
        baselineOriginWorld,
        counterweightBaseline?.originWorld ?? null,
      );
      record = {
        root: modelRoot,
        carriage,
        counterweight,
        driveAndChains,
        carriageBaseline: {
          originOffsetFromAxleWorld: baselineOriginWorld.subtract(baselineAxleWorld),
          axleOwnerPoint: Vector3.TransformCoordinates(baselineAxleWorld, Matrix.Invert(ensureSyncedWorldMatrix(ownerRoot))),
        },
        counterweightBaseline,
        cableRig,
      };
      this.records.set(liftId, record);
    }

    const ownerWorld = ensureSyncedWorldMatrix(ownerRoot);
    const { carriageBaseline } = record;
    const targetAxleWorldPoint = Vector3.TransformCoordinates(
      new Vector3(carriageBaseline.axleOwnerPoint.x, targetAxleOwnerY, carriageBaseline.axleOwnerPoint.z),
      ownerWorld,
    );
    const desiredOriginWorld = targetAxleWorldPoint.add(carriageBaseline.originOffsetFromAxleWorld);
    const parent = carriage.parent;
    const parentWorld = parent instanceof TransformNode ? parent.computeWorldMatrix(true) : Matrix.Identity();
    carriage.position.copyFrom(Vector3.TransformCoordinates(desiredOriginWorld, Matrix.Invert(parentWorld)));
    carriage.markAsDirty();
    carriage.computeWorldMatrix(true);

    let desiredCwOriginWorld: Vector3 | null = null;
    if (counterweight && record.counterweightBaseline) {
      const cwBase = record.counterweightBaseline;
      const cwDesiredWorldY = clamp(
        cwBase.originWorld.y - (desiredOriginWorld.y - cwBase.initialCarriageOriginWorldY) * COUNTERWEIGHT_TRAVEL_RATIO,
        cwBase.groundWorldY + COUNTERWEIGHT_MIN_ABOVE_GROUND,
        cwBase.groundWorldY + COUNTERWEIGHT_MAX_ABOVE_GROUND,
      );
      desiredCwOriginWorld = new Vector3(cwBase.originWorld.x, cwDesiredWorldY, cwBase.originWorld.z);
      const cwParent = counterweight.parent;
      const cwParentWorld = cwParent instanceof TransformNode ? cwParent.computeWorldMatrix(true) : Matrix.Identity();
      counterweight.position.copyFrom(Vector3.TransformCoordinates(desiredCwOriginWorld, Matrix.Invert(cwParentWorld)));
      counterweight.markAsDirty();
      counterweight.computeWorldMatrix(true);
    }

    if (record.cableRig && !record.cableRig.driveNode.isDisposed()) {
      const driveInv = Matrix.Invert(ensureSyncedWorldMatrix(record.cableRig.driveNode));
      if (record.cableRig.carriageCables) {
        updateCableGroupLength(record.cableRig.carriageCables, desiredOriginWorld, driveInv);
      }
      if (record.cableRig.counterweightCables && desiredCwOriginWorld) {
        updateCableGroupLength(record.cableRig.counterweightCables, desiredCwOriginWorld, driveInv);
      }
    }
    return true;
  }

  removeMissing(activeLiftIds: ReadonlySet<string>): void {
    for (const key of [...this.records.keys()]) {
      if (activeLiftIds.has(key)) continue;
      const record = this.records.get(key);
      disposeCableRig(record?.cableRig ?? null);
      this.records.delete(key);
    }
  }

  dispose(): void {
    for (const record of this.records.values()) {
      disposeCableRig(record.cableRig);
    }
    this.records.clear();
  }
}

export function findPaintingLineLiftNodes(modelRoot: TransformNode): {
  carriage: TransformNode | null;
  counterweight: TransformNode | null;
  driveAndChains: TransformNode | null;
} {
  const descendants = modelRoot.getDescendants(false);
  const all: TransformNode[] = [modelRoot, ...(descendants as TransformNode[])];
  let carriage: TransformNode | null = null;
  let counterweight: TransformNode | null = null;
  let driveAndChains: TransformNode | null = null;
  for (const node of all) {
    if (!node || node.isDisposed()) continue;
    const name = String(node.name ?? '');
    if (!carriage && name === PAINTING_LINE_LIFT_CARRIAGE_NODE_NAME) carriage = node;
    if (!counterweight && name === PAINTING_LINE_LIFT_COUNTERWEIGHT_NODE_NAME) counterweight = node;
    if (!driveAndChains && name === PAINTING_LINE_LIFT_DRIVE_AND_CHAINS_NODE_NAME) driveAndChains = node;
  }
  if (!carriage || !counterweight || !driveAndChains) {
    for (const node of all) {
      if (!node || node.isDisposed()) continue;
      const name = String(node.name ?? '');
      if (!carriage && name.includes('Axis1_Lift_Carriage')) carriage = node;
      if (!counterweight && name.includes('Axis2_Counterweight')) counterweight = node;
      if (!driveAndChains && name.includes('Drive_And_Chains')) driveAndChains = node;
    }
  }
  return { carriage, counterweight, driveAndChains };
}

type ConnectedComponent = {
  triangles: number[];
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
};

function updateCableGroupLength(group: CableGroupRig, targetWorldOrigin: Vector3, driveInv: Matrix): void {
  const curY = Vector3.TransformCoordinates(targetWorldOrigin, driveInv).y;
  const deltaY = curY - group.initialOwnerOriginInDriveY;
  const targetAttachY = group.attachBaseLocalY + deltaY;
  const desiredLength = Math.max(CABLE_MIN_LENGTH_LOCAL, group.anchorLocalY - targetAttachY);
  const nextScaleY = desiredLength / group.baseLength;
  if (Math.abs(group.mesh.scaling.y - nextScaleY) > 1e-6) {
    group.mesh.scaling.y = nextScaleY;
    group.mesh.markAsDirty();
  }
  group.mesh.computeWorldMatrix(true);
}

function resolveDriveSourceMesh(driveNode: TransformNode | null): {
  driveMesh: AbstractMesh;
  sourceMesh: Mesh;
} | null {
  if (!driveNode || driveNode.isDisposed()) return null;
  if (driveNode instanceof InstancedMesh) {
    const source = driveNode.sourceMesh;
    if (!source || source.isDisposed()) return null;
    return { driveMesh: driveNode, sourceMesh: source };
  }
  if (driveNode instanceof Mesh) {
    return { driveMesh: driveNode, sourceMesh: driveNode };
  }
  return null;
}

function createLiftCableRig(
  liftId: string,
  driveNode: TransformNode | null,
  carriage: TransformNode,
  counterweight: TransformNode | null,
  baselineCarriageOriginWorld: Vector3,
  baselineCwOriginWorld: Vector3 | null,
): LiftCableRig | null {
  const resolved = resolveDriveSourceMesh(driveNode);
  if (!resolved) return null;
  const { driveMesh, sourceMesh } = resolved;

  const vertexData = VertexData.ExtractFromMesh(sourceMesh, true, true);
  const positions = vertexData.positions;
  const indices = vertexData.indices;
  if (!positions || !indices || positions.length < 9 || indices.length < 3) return null;
  const normals = vertexData.normals && vertexData.normals.length === positions.length
    ? vertexData.normals
    : null;
  const uvs = vertexData.uvs && vertexData.uvs.length === (positions.length / 3) * 2
    ? vertexData.uvs
    : null;

  const vertexCount = positions.length / 3;
  const parent = new Int32Array(vertexCount);
  for (let i = 0; i < vertexCount; i += 1) parent[i] = i;
  const find = (x: number): number => {
    let cur = x;
    while (parent[cur] !== cur) {
      parent[cur] = parent[parent[cur]];
      cur = parent[cur];
    }
    return cur;
  };
  const unite = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  };

  const coordMap = new Map<string, number>();
  let meshMaxY = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < vertexCount; i += 1) {
    const x = positions[i * 3];
    const y = positions[i * 3 + 1];
    const z = positions[i * 3 + 2];
    if (y > meshMaxY) meshMaxY = y;
    const key = `${Math.round(x * 1000)},${Math.round(y * 1000)},${Math.round(z * 1000)}`;
    const existing = coordMap.get(key);
    if (existing !== undefined) unite(i, existing);
    else coordMap.set(key, i);
  }
  for (let t = 0; t + 2 < indices.length; t += 3) {
    unite(indices[t], indices[t + 1]);
    unite(indices[t + 1], indices[t + 2]);
  }

  const componentMap = new Map<number, ConnectedComponent>();
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const i0 = indices[t];
    const i1 = indices[t + 1];
    const i2 = indices[t + 2];
    const root = find(i0);
    let comp = componentMap.get(root);
    if (!comp) {
      comp = {
        triangles: [],
        minX: Number.POSITIVE_INFINITY,
        maxX: Number.NEGATIVE_INFINITY,
        minY: Number.POSITIVE_INFINITY,
        maxY: Number.NEGATIVE_INFINITY,
        minZ: Number.POSITIVE_INFINITY,
        maxZ: Number.NEGATIVE_INFINITY,
      };
      componentMap.set(root, comp);
    }
    comp.triangles.push(i0, i1, i2);
    for (const idx of [i0, i1, i2]) {
      const x = positions[idx * 3];
      const y = positions[idx * 3 + 1];
      const z = positions[idx * 3 + 2];
      if (x < comp.minX) comp.minX = x;
      if (x > comp.maxX) comp.maxX = x;
      if (y < comp.minY) comp.minY = y;
      if (y > comp.maxY) comp.maxY = y;
      if (z < comp.minZ) comp.minZ = z;
      if (z > comp.maxZ) comp.maxZ = z;
    }
  }

  const driveWorld = ensureSyncedWorldMatrix(driveMesh);
  const driveInv = Matrix.Invert(driveWorld);
  const carriageCenterInDrive = getNodeCenterInSpace(carriage, driveInv);
  const cwCenterInDrive = counterweight ? getNodeCenterInSpace(counterweight, driveInv) : null;

  const carriageComps: ConnectedComponent[] = [];
  const counterweightComps: ConnectedComponent[] = [];
  const staticComps: ConnectedComponent[] = [];

  for (const comp of componentMap.values()) {
    const dx = comp.maxX - comp.minX;
    const dy = comp.maxY - comp.minY;
    const dz = comp.maxZ - comp.minZ;
    const isCable = dx <= 0.15
      && dz <= 0.15
      && dy >= 0.3
      && comp.maxY >= meshMaxY - 0.35
      && comp.minY < meshMaxY - 0.45;
    if (!isCable) {
      staticComps.push(comp);
      continue;
    }
    if (!cwCenterInDrive) {
      carriageComps.push(comp);
      continue;
    }
    const cx = (comp.minX + comp.maxX) * 0.5;
    const cz = (comp.minZ + comp.maxZ) * 0.5;
    const distCarriage = Math.hypot(cx - carriageCenterInDrive.x, cz - carriageCenterInDrive.z);
    const distCw = Math.hypot(cx - cwCenterInDrive.x, cz - cwCenterInDrive.z);
    if (distCw < distCarriage) counterweightComps.push(comp);
    else carriageComps.push(comp);
  }

  if (carriageComps.length === 0 && counterweightComps.length === 0) return null;

  const scene = driveMesh.getScene();
  const buildSubMesh = (
    suffix: string,
    comps: readonly ConnectedComponent[],
    yOffset: number,
  ): Mesh | null => {
    if (comps.length === 0) return null;
    const outPositions: number[] = [];
    const outNormals: number[] = [];
    const outUvs: number[] = [];
    const outIndices: number[] = [];
    const remap = new Map<number, number>();
    for (const comp of comps) {
      for (const oldIndex of comp.triangles) {
        let nextIndex = remap.get(oldIndex);
        if (nextIndex === undefined) {
          nextIndex = outPositions.length / 3;
          remap.set(oldIndex, nextIndex);
          outPositions.push(
            positions[oldIndex * 3],
            positions[oldIndex * 3 + 1] - yOffset,
            positions[oldIndex * 3 + 2],
          );
          if (normals) {
            outNormals.push(
              normals[oldIndex * 3],
              normals[oldIndex * 3 + 1],
              normals[oldIndex * 3 + 2],
            );
          }
          if (uvs) {
            outUvs.push(uvs[oldIndex * 2], uvs[oldIndex * 2 + 1]);
          }
        }
        outIndices.push(nextIndex);
      }
    }
    const mesh = new Mesh(`${driveMesh.name}__${liftId}_${suffix}`, scene);
    const subData = new VertexData();
    subData.positions = outPositions;
    subData.indices = outIndices;
    if (normals) subData.normals = outNormals;
    if (uvs) subData.uvs = outUvs;
    subData.applyToMesh(mesh, false);
    mesh.parent = driveMesh;
    mesh.position.set(0, yOffset, 0);
    mesh.material = sourceMesh.material;
    mesh.sideOrientation = sourceMesh.sideOrientation;
    mesh.layerMask = sourceMesh.layerMask;
    mesh.renderingGroupId = sourceMesh.renderingGroupId;
    mesh.receiveShadows = sourceMesh.receiveShadows;
    mesh.isPickable = sourceMesh.isPickable;
    mesh.metadata = driveMesh.metadata;
    mesh.doNotSerialize = true;
    mesh.computeWorldMatrix(true);
    return mesh;
  };

  const buildCableGroup = (
    suffix: string,
    comps: readonly ConnectedComponent[],
    baselineOwnerOriginWorld: Vector3 | null,
  ): CableGroupRig | null => {
    if (comps.length === 0 || !baselineOwnerOriginWorld) return null;
    let anchorLocalY = Number.NEGATIVE_INFINITY;
    let attachBaseLocalY = Number.POSITIVE_INFINITY;
    for (const comp of comps) {
      if (comp.maxY > anchorLocalY) anchorLocalY = comp.maxY;
      if (comp.minY < attachBaseLocalY) attachBaseLocalY = comp.minY;
    }
    const baseLength = anchorLocalY - attachBaseLocalY;
    if (!Number.isFinite(baseLength) || baseLength <= CABLE_MIN_LENGTH_LOCAL) return null;
    const mesh = buildSubMesh(suffix, comps, anchorLocalY);
    if (!mesh) return null;
    return {
      mesh,
      anchorLocalY,
      attachBaseLocalY,
      baseLength,
      initialOwnerOriginInDriveY: Vector3.TransformCoordinates(baselineOwnerOriginWorld, driveInv).y,
    };
  };

  const originalVisible = driveMesh.isVisible;
  const staticMesh = buildSubMesh('drive_static', staticComps, 0);
  const carriageCables = buildCableGroup('carriage_cables', carriageComps, baselineCarriageOriginWorld);
  const counterweightCables = buildCableGroup('counterweight_cables', counterweightComps, baselineCwOriginWorld);
  if (!carriageCables && !counterweightCables) {
    staticMesh?.dispose(false, false);
    return null;
  }
  driveMesh.isVisible = false;

  return {
    driveNode: driveMesh,
    originalVisible,
    staticMesh,
    carriageCables,
    counterweightCables,
  };
}

function getNodeCenterInSpace(node: TransformNode, targetSpaceInv: Matrix): Vector3 {
  const nodeWorld = ensureSyncedWorldMatrix(node);
  const maybeMesh = node as unknown as Partial<AbstractMesh>;
  if (typeof maybeMesh.getBoundingInfo === 'function') {
    const bb = maybeMesh.getBoundingInfo()?.boundingBox;
    if (bb) {
      const worldCenter = Vector3.TransformCoordinates(bb.center, nodeWorld);
      return Vector3.TransformCoordinates(worldCenter, targetSpaceInv);
    }
  }
  const worldOrigin = Vector3.TransformCoordinates(Vector3.Zero(), nodeWorld);
  return Vector3.TransformCoordinates(worldOrigin, targetSpaceInv);
}

function disposeCableRig(rig: LiftCableRig | null): void {
  if (!rig) return;
  rig.staticMesh?.dispose(false, false);
  rig.carriageCables?.mesh.dispose(false, false);
  rig.counterweightCables?.mesh.dispose(false, false);
  if (!rig.driveNode.isDisposed()) {
    rig.driveNode.isVisible = rig.originalVisible;
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
