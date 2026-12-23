import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import { PAINTING_LINE_LIFT_CARRIAGE_NODE_NAME, PAINTING_LINE_LIFT_COUNTERWEIGHT_NODE_NAME } from '../../../../editor/model/paintingLineLift';
import { PAINTING_LINE_LIFT_CARRIAGE_AXLE_LOCAL_Y } from './paintingLineLiftTraffic';
import { ensureSyncedWorldMatrix } from './paintingLineRuntimeTransforms';

const AXLE_LOCAL_OFFSET = new Vector3(0, PAINTING_LINE_LIFT_CARRIAGE_AXLE_LOCAL_Y, 0);
/** 配重反向行程比例及相对提升机地面的安全行程范围（配重高 1.48 m，顶驱机构主体位于约 9.26 m 以上）。 */
const COUNTERWEIGHT_TRAVEL_RATIO = 0.5;
const COUNTERWEIGHT_MIN_ABOVE_GROUND = 0.8;
const COUNTERWEIGHT_MAX_ABOVE_GROUND = 7.65;

type CarriageBaseline = {
  originOffsetFromAxleWorld: Vector3;
  axleOwnerPoint: Vector3;
};

type CounterweightBaseline = {
  originWorld: Vector3;
  initialCarriageOriginWorldY: number;
  groundWorldY: number;
};

type LiftNodeRecord = {
  root: TransformNode;
  carriage: TransformNode;
  counterweight: TransformNode | null;
  carriageBaseline: CarriageBaseline;
  counterweightBaseline: CounterweightBaseline | null;
};

/** 涂装线提升机载货台与配重节点驱动：按 owner 空间轮轴目标高度做基线绝对定位并立即同步世界矩阵，重复调用幂等且无漂移。 */
export class PaintingLineLiftNodeAnimator {
  private readonly records = new Map<string, LiftNodeRecord>();

  /** 读取载货台当前轮轴参考点高度（owner 空间 Y）；强制同步自身及父链矩阵，供梯内小车高度直接跟随机械节点。 */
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

    let record = this.records.get(liftId);
    if (record && (record.carriage !== carriage || record.root !== modelRoot || record.counterweight !== counterweight)) {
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
      record = {
        root: modelRoot,
        carriage,
        counterweight,
        carriageBaseline: {
          originOffsetFromAxleWorld: baselineOriginWorld.subtract(baselineAxleWorld),
          axleOwnerPoint: Vector3.TransformCoordinates(baselineAxleWorld, Matrix.Invert(ensureSyncedWorldMatrix(ownerRoot))),
        },
        counterweightBaseline,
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

    if (counterweight && record.counterweightBaseline) {
      const cwBase = record.counterweightBaseline;
      const cwDesiredWorldY = clamp(
        cwBase.originWorld.y - (desiredOriginWorld.y - cwBase.initialCarriageOriginWorldY) * COUNTERWEIGHT_TRAVEL_RATIO,
        cwBase.groundWorldY + COUNTERWEIGHT_MIN_ABOVE_GROUND,
        cwBase.groundWorldY + COUNTERWEIGHT_MAX_ABOVE_GROUND,
      );
      const desiredCwOriginWorld = new Vector3(cwBase.originWorld.x, cwDesiredWorldY, cwBase.originWorld.z);
      const cwParent = counterweight.parent;
      const cwParentWorld = cwParent instanceof TransformNode ? cwParent.computeWorldMatrix(true) : Matrix.Identity();
      counterweight.position.copyFrom(Vector3.TransformCoordinates(desiredCwOriginWorld, Matrix.Invert(cwParentWorld)));
      counterweight.markAsDirty();
      counterweight.computeWorldMatrix(true);
    }
    return true;
  }

  removeMissing(activeLiftIds: ReadonlySet<string>): void {
    for (const key of [...this.records.keys()]) {
      if (!activeLiftIds.has(key)) this.records.delete(key);
    }
  }

  dispose(): void {
    this.records.clear();
  }
}

export function findPaintingLineLiftNodes(modelRoot: TransformNode): {
  carriage: TransformNode | null;
  counterweight: TransformNode | null;
} {
  const descendants = modelRoot.getDescendants(false);
  const all: TransformNode[] = [modelRoot, ...(descendants as TransformNode[])];
  let carriage: TransformNode | null = null;
  let counterweight: TransformNode | null = null;
  for (const node of all) {
    if (!node || node.isDisposed()) continue;
    const name = String(node.name ?? '');
    if (!carriage && name === PAINTING_LINE_LIFT_CARRIAGE_NODE_NAME) carriage = node;
    if (!counterweight && name === PAINTING_LINE_LIFT_COUNTERWEIGHT_NODE_NAME) counterweight = node;
  }
  if (!carriage || !counterweight) {
    for (const node of all) {
      if (!node || node.isDisposed()) continue;
      const name = String(node.name ?? '');
      if (!carriage && name.includes('Axis1_Lift_Carriage')) carriage = node;
      if (!counterweight && name.includes('Axis2_Counterweight')) counterweight = node;
    }
  }
  return { carriage, counterweight };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
