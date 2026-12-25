import { Matrix, Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import type { Scene } from '@babylonjs/core/scene.js';
import type { CarrierDistances } from './paintingLineKinematics';
import type { PaintingLineTrack } from './paintingLineTrack';
import type {
  PaintingLineRigDeclaration,
  PaintingLineRigMeasurements,
} from '../../../../editor/model/paintingLineRig';

type NodeSnapshot = {
  node: TransformNode;
  parent: TransformNode | null;
  position: Vector3;
  rotation: Vector3;
  rotationQuaternion: Quaternion | null;
  scaling: Vector3;
};

export type PaintingLineRigStatus = {
  state: 'unbound' | 'ready' | 'error';
  message: string;
};

const TMP_POS = new Vector3();
const TMP_TANGENT = new Vector3();
const TMP_FRAME_POS = [new Vector3(), new Vector3(), new Vector3(), new Vector3()];
const TMP_M_POS = [new Vector3(), new Vector3(), new Vector3(), new Vector3()];
const TMP_R_POS = [new Vector3(), new Vector3()];
const TMP_YAWS = [0, 0, 0, 0];
const TMP_R_YAWS = [0, 0];

export class PaintingLineRig {
  private root: TransformNode | null = null;
  private frameInverseRelative = Matrix.Identity();
  private rootSnapshot: NodeSnapshot | null = null;
  private baseCenter: TransformNode | null = null;
  private snapshots: NodeSnapshot[] = [];
  private mNodes: TransformNode[] = [];
  private rNodes: TransformNode[] = [];
  private dynamicJoints: TransformNode[] = [];
  private wheelOffsets: Vector3[] = [];
  private mLocalPositions: Vector3[] = [];
  private measurements: PaintingLineRigMeasurements | null = null;
  private status: PaintingLineRigStatus = { state: 'unbound', message: '未绑定涂装线小车。' };

  constructor(private readonly scene: Scene) {}

  getStatus(): PaintingLineRigStatus { return this.status; }
  getTargetRoot(): TransformNode | null { return this.root; }
  getBaseCenter(): TransformNode | null { return this.baseCenter; }
  getMNodes(): readonly TransformNode[] { return this.mNodes; }
  getRNodes(): readonly TransformNode[] { return this.rNodes; }
  getDynamicJoints(): readonly TransformNode[] { return this.dynamicJoints; }
  getMeasurements(): PaintingLineRigMeasurements | null { return this.measurements; }

  attach(root: TransformNode, declaration: PaintingLineRigDeclaration): PaintingLineRigStatus {
    if (this.root === root && this.status.state === 'ready') return this.status;
    this.detach();
    try {
      const descendants = root.getDescendants(false);
      const byName = new Map<string, TransformNode>();
      for (const node of descendants) {
        if (node instanceof TransformNode) byName.set(node.name, node);
      }
      const wheelDeclarations = declaration.rockers.flatMap(rocker => rocker.wheels);
      const base = byName.get(declaration.baseNode);
      const mNodes = wheelDeclarations.map(wheel => byName.get(wheel.node));
      const rNodes = declaration.rockers.map(rocker => byName.get(rocker.node));
      const wheels = wheelDeclarations.map(wheel => byName.get(wheel.trackMesh));
      if (!base || mNodes.some(node => !node) || rNodes.some(node => !node) || wheels.some(node => !node)) {
        throw new Error('模型缺少 paintingLineRig 声明的 Base、R、M 或轮轨网格节点。');
      }
      if (wheels.some(node => !(node instanceof AbstractMesh))) throw new Error('paintingLineRig 的 trackMesh 不是可测量网格。');

      const frame = base.parent;
      if (!(frame instanceof TransformNode)
        || [...rNodes, ...mNodes].some(node => node!.parent !== frame)) {
        throw new Error('Base、M、R 节点必须共享同一个 glTF 装配坐标框。');
      }
      root.computeWorldMatrix(true);
      frame.computeWorldMatrix(true);
      const rootInverse = root.getWorldMatrix().clone().invert();
      const frameInverse = frame.getWorldMatrix().clone().invert();
      const frameRelative = frame.getWorldMatrix().multiply(rootInverse);
      const baseRest = relativeMatrix(base, frameInverse);
      const mRest = mNodes.map(node => relativeMatrix(node!, frameInverse));
      const rRest = rNodes.map(node => relativeMatrix(node!, frameInverse));
      const rRestPositions = rRest.map(matrix => matrix.getTranslation());
      const baseCenterRest = Matrix.Translation(
        (rRestPositions[0].x + rRestPositions[1].x) / 2,
        (rRestPositions[0].y + rRestPositions[1].y) / 2,
        (rRestPositions[0].z + rRestPositions[1].z) / 2,
      );
      const baseCenterInverse = baseCenterRest.clone().invert();
      const mLocalPositions = mRest.map((matrix, index) => {
        const rIndex = index < 2 ? 0 : 1;
        return matrix.multiply(rRest[rIndex].clone().invert()).getTranslation();
      });
      const wheelCentersInFrame: Vector3[] = [];
      const wheelOffsets = wheels.map((wheel, index) => {
        wheel!.computeWorldMatrix(true);
        const boundingBox = (wheel as AbstractMesh).getBoundingInfo().boundingBox;
        const center = Vector3.TransformCoordinates(boundingBox.center, wheel!.getWorldMatrix());
        wheelCentersInFrame.push(Vector3.TransformCoordinates(center, frameInverse));
        return Vector3.TransformCoordinates(center, mNodes[index]!.getWorldMatrix().clone().invert());
      });
      const pairLengthsMeters: [number, number] = [
        planarDistance(wheelCentersInFrame[0], wheelCentersInFrame[1]),
        planarDistance(wheelCentersInFrame[2], wheelCentersInFrame[3]),
      ];
      const baseLengthMeters = planarDistance(
        midpoint(wheelCentersInFrame[0], wheelCentersInFrame[1]),
        midpoint(wheelCentersInFrame[2], wheelCentersInFrame[3]),
      );
      if (![...pairLengthsMeters, baseLengthMeters].every(value => Number.isFinite(value) && value > 0.000001)) {
        throw new Error('无法从 paintingLineRig 声明的静止几何测量有效轮距和 Base 长度。');
      }
      const wheelCenterSpan = baseLengthMeters + Math.max(...pairLengthsMeters);
      const outerLengthMeters = Math.max(
        wheelCenterSpan,
        measureCarrierOuterLengthX([base, ...rNodes, ...mNodes] as TransformNode[], frameInverse),
      );

      this.root = root;
      this.frameInverseRelative = frameRelative.clone().invert();
      this.rootSnapshot = snapshotNode(root);
      this.snapshots = [base, ...rNodes, ...mNodes].map(node => snapshotNode(node!));
      this.mNodes = mNodes as TransformNode[];
      this.rNodes = rNodes as TransformNode[];
      this.wheelOffsets = wheelOffsets;
      this.mLocalPositions = mLocalPositions;
      this.measurements = { pairLengthsMeters, baseLengthMeters, outerLengthMeters };
      this.baseCenter = new TransformNode(`${root.name}_paintingLineBaseCenter`, this.scene);
      this.baseCenter.parent = frame;
      applyLocalMatrix(this.baseCenter, baseCenterRest);
      applyLocalMatrix(base, baseRest.multiply(baseCenterInverse));
      base.parent = this.baseCenter;
      for (let index = 0; index < rNodes.length; index += 1) {
        applyLocalMatrix(rNodes[index]!, rRest[index].multiply(baseCenterInverse));
        rNodes[index]!.parent = this.baseCenter;
      }
      for (let index = 0; index < mNodes.length; index += 1) {
        const rIndex = index < 2 ? 0 : 1;
        applyLocalMatrix(mNodes[index]!, mRest[index].multiply(rRest[rIndex].clone().invert()));
        mNodes[index]!.parent = rNodes[rIndex]!;
      }
      this.dynamicJoints = [root, this.baseCenter, ...this.rNodes, ...this.mNodes];
      this.status = { state: 'ready', message: '涂装线小车装配已就绪。' };
    } catch (error) {
      this.detach();
      this.status = {
        state: 'error',
        message: error instanceof Error ? error.message : '涂装线小车装配失败。',
      };
    }
    return this.status;
  }

  apply(track: PaintingLineTrack, distances: CarrierDistances, heightMeters: number): void {
    if (!this.baseCenter || this.status.state !== 'ready') return;
    for (let index = 0; index < 4; index += 1) {
      const sample = track.sampleAtDistance(distances[index]);
      TMP_POS.set(sample.position.x, heightMeters, sample.position.z);
      Vector3.TransformCoordinatesToRef(TMP_POS, this.frameInverseRelative, TMP_FRAME_POS[index]);
      TMP_TANGENT.set(sample.tangent.x, 0, sample.tangent.z);
      Vector3.TransformNormalToRef(TMP_TANGENT, this.frameInverseRelative, TMP_TANGENT);
      TMP_TANGENT.normalize();
      const yaw = yawForDirection(TMP_TANGENT.x, TMP_TANGENT.z);
      TMP_YAWS[index] = yaw;
      const offset = this.wheelOffsets[index];
      const cos = Math.cos(yaw);
      const sin = Math.sin(yaw);
      const ox = offset.x * cos + offset.z * sin;
      const oz = -offset.x * sin + offset.z * cos;
      TMP_M_POS[index].set(
        TMP_FRAME_POS[index].x - ox,
        TMP_FRAME_POS[index].y - offset.y,
        TMP_FRAME_POS[index].z - oz,
      );
    }
    TMP_R_YAWS[0] = yawForDirection(TMP_M_POS[1].x - TMP_M_POS[0].x, TMP_M_POS[1].z - TMP_M_POS[0].z);
    TMP_R_YAWS[1] = yawForDirection(TMP_M_POS[3].x - TMP_M_POS[2].x, TMP_M_POS[3].z - TMP_M_POS[2].z);
    for (let rIndex = 0; rIndex < 2; rIndex += 1) {
      const first = rIndex * 2;
      const rYaw = TMP_R_YAWS[rIndex];
      const cos = Math.cos(rYaw);
      const sin = Math.sin(rYaw);
      const firstLocal = this.mLocalPositions[first];
      const secondLocal = this.mLocalPositions[first + 1];
      const firstOx = firstLocal.x * cos + firstLocal.z * sin;
      const firstOz = -firstLocal.x * sin + firstLocal.z * cos;
      const secondOx = secondLocal.x * cos + secondLocal.z * sin;
      const secondOz = -secondLocal.x * sin + secondLocal.z * cos;
      TMP_R_POS[rIndex].set(
        (TMP_M_POS[first].x - firstOx + TMP_M_POS[first + 1].x - secondOx) * 0.5,
        (TMP_M_POS[first].y - firstLocal.y + TMP_M_POS[first + 1].y - secondLocal.y) * 0.5,
        (TMP_M_POS[first].z - firstOz + TMP_M_POS[first + 1].z - secondOz) * 0.5,
      );
    }
    const baseYaw = yawForDirection(
      TMP_R_POS[1].x - TMP_R_POS[0].x,
      TMP_R_POS[1].z - TMP_R_POS[0].z,
    );
    this.baseCenter.position.set(
      (TMP_R_POS[0].x + TMP_R_POS[1].x) * 0.5,
      (TMP_R_POS[0].y + TMP_R_POS[1].y) * 0.5,
      (TMP_R_POS[0].z + TMP_R_POS[1].z) * 0.5,
    );
    setYaw(this.baseCenter, baseYaw);
    this.baseCenter.markAsDirty();
    for (let index = 0; index < 2; index += 1) {
      setYaw(this.rNodes[index], TMP_R_YAWS[index] - baseYaw);
      this.rNodes[index].markAsDirty();
    }
    for (let index = 0; index < 4; index += 1) {
      setYaw(this.mNodes[index], TMP_YAWS[index] - TMP_R_YAWS[index < 2 ? 0 : 1]);
      this.mNodes[index].markAsDirty();
    }
  }

  detach(): void {
    for (const snapshot of this.snapshots) restoreSnapshot(snapshot);
    if (this.rootSnapshot) restoreSnapshot(this.rootSnapshot);
    if (this.baseCenter && !this.baseCenter.isDisposed()) this.baseCenter.dispose(false, true);
    this.root = null;
    this.frameInverseRelative = Matrix.Identity();
    this.rootSnapshot = null;
    this.baseCenter = null;
    this.snapshots = [];
    this.mNodes = [];
    this.rNodes = [];
    this.dynamicJoints = [];
    this.wheelOffsets = [];
    this.mLocalPositions = [];
    this.measurements = null;
    this.status = { state: 'unbound', message: '未绑定涂装线小车。' };
  }

  dispose(): void { this.detach(); }
}

function relativeMatrix(node: TransformNode, rootInverse: Matrix): Matrix {
  node.computeWorldMatrix(true);
  return node.getWorldMatrix().multiply(rootInverse);
}

function snapshotNode(node: TransformNode): NodeSnapshot {
  return {
    node,
    parent: node.parent instanceof TransformNode ? node.parent : null,
    position: node.position.clone(),
    rotation: node.rotation.clone(),
    rotationQuaternion: node.rotationQuaternion?.clone() ?? null,
    scaling: node.scaling.clone(),
  };
}

function restoreSnapshot(snapshot: NodeSnapshot): void {
  const { node } = snapshot;
  if (node.isDisposed()) return;
  node.parent = snapshot.parent;
  node.position.copyFrom(snapshot.position);
  node.rotation.copyFrom(snapshot.rotation);
  node.rotationQuaternion = snapshot.rotationQuaternion?.clone() ?? null;
  node.scaling.copyFrom(snapshot.scaling);
}

function applyLocalMatrix(node: TransformNode, matrix: Matrix): void {
  node.rotationQuaternion = Quaternion.Identity();
  matrix.decompose(node.scaling, node.rotationQuaternion, node.position);
}

function setYaw(node: TransformNode, yaw: number): void {
  if (node.rotationQuaternion) {
    Quaternion.RotationAxisToRef(Vector3.UpReadOnly, yaw, node.rotationQuaternion);
  } else {
    node.rotationQuaternion = Quaternion.RotationAxis(Vector3.UpReadOnly, yaw);
  }
}

function yawForDirection(x: number, z: number): number {
  return Math.atan2(-z, x);
}

function planarDistance(left: Vector3, right: Vector3): number {
  return Math.hypot(left.x - right.x, left.z - right.z);
}

function midpoint(left: Vector3, right: Vector3): Vector3 {
  return left.add(right).scale(0.5);
}

/** 在静止装配坐标框内沿 +X 前进轴实测全部挂载网格的外廓总长。 */
function measureCarrierOuterLengthX(
  nodes: readonly TransformNode[],
  frameInverse: Matrix,
): number {
  const seen = new Set<AbstractMesh>();
  const toFrame = new Matrix();
  const corner = new Vector3();
  const transformed = new Vector3();
  let minX = Infinity;
  let maxX = -Infinity;

  const visit = (mesh: AbstractMesh): void => {
    if (seen.has(mesh) || mesh.isDisposed() || mesh.getTotalVertices() <= 0) return;
    seen.add(mesh);
    mesh.computeWorldMatrix(true);
    mesh.getWorldMatrix().multiplyToRef(frameInverse, toFrame);
    const { minimum, maximum } = mesh.getBoundingInfo().boundingBox;
    for (let xi = 0; xi < 2; xi += 1) {
      const x = xi === 0 ? minimum.x : maximum.x;
      for (let yi = 0; yi < 2; yi += 1) {
        const y = yi === 0 ? minimum.y : maximum.y;
        for (let zi = 0; zi < 2; zi += 1) {
          corner.set(x, y, zi === 0 ? minimum.z : maximum.z);
          Vector3.TransformCoordinatesToRef(corner, toFrame, transformed);
          if (!Number.isFinite(transformed.x)) continue;
          if (transformed.x < minX) minX = transformed.x;
          if (transformed.x > maxX) maxX = transformed.x;
        }
      }
    }
  };

  for (const node of nodes) {
    if (node instanceof AbstractMesh) visit(node);
    for (const child of node.getChildMeshes(false)) {
      if (child instanceof AbstractMesh) visit(child);
    }
  }
  return Number.isFinite(minX) && Number.isFinite(maxX) && maxX > minX ? maxX - minX : 0;
}
