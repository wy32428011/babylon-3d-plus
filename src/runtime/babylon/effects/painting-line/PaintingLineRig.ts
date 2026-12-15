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

export class PaintingLineRig {
  private root: TransformNode | null = null;
  private frameInverseRelative = Matrix.Identity();
  private rootSnapshot: NodeSnapshot | null = null;
  private baseCenter: TransformNode | null = null;
  private snapshots: NodeSnapshot[] = [];
  private mNodes: TransformNode[] = [];
  private rNodes: TransformNode[] = [];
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

      this.root = root;
      this.frameInverseRelative = frameRelative.clone().invert();
      this.rootSnapshot = snapshotNode(root);
      this.snapshots = [base, ...rNodes, ...mNodes].map(node => snapshotNode(node!));
      this.mNodes = mNodes as TransformNode[];
      this.rNodes = rNodes as TransformNode[];
      this.wheelOffsets = wheelOffsets;
      this.mLocalPositions = mLocalPositions;
      this.measurements = { pairLengthsMeters, baseLengthMeters };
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
    const frames = distances.map(distance => {
      const sample = track.sampleAtDistance(distance);
      const position = Vector3.TransformCoordinates(
        new Vector3(sample.position.x, heightMeters, sample.position.z),
        this.frameInverseRelative,
      );
      const tangent = Vector3.TransformNormal(
        new Vector3(sample.tangent.x, 0, sample.tangent.z),
        this.frameInverseRelative,
      ).normalize();
      return { position, tangent };
    });
    const yaws = frames.map(frame => yawForDirection(frame.tangent.x, frame.tangent.z));
    const mPositions = frames.map((frame, index) => {
      const offset = rotateY(this.wheelOffsets[index], yaws[index]);
      return frame.position.subtract(offset);
    });
    const rYaws = [
      yawForDirection(mPositions[1].x - mPositions[0].x, mPositions[1].z - mPositions[0].z),
      yawForDirection(mPositions[3].x - mPositions[2].x, mPositions[3].z - mPositions[2].z),
    ];
    const rPositions = [0, 1].map(rIndex => {
      const first = rIndex * 2;
      const firstOffset = rotateY(this.mLocalPositions[first], rYaws[rIndex]);
      const secondOffset = rotateY(this.mLocalPositions[first + 1], rYaws[rIndex]);
      return new Vector3(
        (mPositions[first].x - firstOffset.x + mPositions[first + 1].x - secondOffset.x) / 2,
        (mPositions[first].y - firstOffset.y + mPositions[first + 1].y - secondOffset.y) / 2,
        (mPositions[first].z - firstOffset.z + mPositions[first + 1].z - secondOffset.z) / 2,
      );
    });
    const baseYaw = yawForDirection(
      rPositions[1].x - rPositions[0].x,
      rPositions[1].z - rPositions[0].z,
    );
    this.baseCenter.position.set(
      (rPositions[0].x + rPositions[1].x) / 2,
      (rPositions[0].y + rPositions[1].y) / 2,
      (rPositions[0].z + rPositions[1].z) / 2,
    );
    setYaw(this.baseCenter, baseYaw);
    for (let index = 0; index < 2; index += 1) setYaw(this.rNodes[index], rYaws[index] - baseYaw);
    for (let index = 0; index < 4; index += 1) {
      setYaw(this.mNodes[index], yaws[index] - rYaws[index < 2 ? 0 : 1]);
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
  node.rotationQuaternion = Quaternion.RotationAxis(Vector3.Up(), yaw);
}

function yawForDirection(x: number, z: number): number {
  return Math.atan2(-z, x);
}

function rotateY(vector: Vector3, yaw: number): Vector3 {
  return Vector3.TransformCoordinates(vector, Matrix.RotationY(yaw));
}

function planarDistance(left: Vector3, right: Vector3): number {
  return Math.hypot(left.x - right.x, left.z - right.z);
}

function midpoint(left: Vector3, right: Vector3): Vector3 {
  return left.add(right).scale(0.5);
}
