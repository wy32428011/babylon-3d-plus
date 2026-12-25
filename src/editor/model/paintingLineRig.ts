export const PAINTING_LINE_RIG_META_KEY = 'paintingLineRig';

export type PaintingLineWheelDeclaration = {
  node: string;
  trackMesh: string;
};

export type PaintingLineRockerDeclaration = {
  node: string;
  wheels: [PaintingLineWheelDeclaration, PaintingLineWheelDeclaration];
};

export type PaintingLineRigDeclaration = {
  version: 1;
  kind: 'four-wheel-linked-carrier';
  baseNode: string;
  rockers: [PaintingLineRockerDeclaration, PaintingLineRockerDeclaration];
  axes: {
    forward: 'x';
    up: 'y';
    joint: 'y';
  };
  trackReference: 'wheel-axle-center';
  defaultAxleHeightMeters: number;
};

export type PaintingLineRigMeasurements = {
  pairLengthsMeters: [number, number];
  baseLengthMeters: number;
  /** 静止装配坐标框内沿前进轴 (+X) 实测的全车身外廓总长（米）。 */
  outerLengthMeters?: number;
};

type PaintingLineRigSource = {
  metaExtensions?: Record<string, unknown>;
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function readNodeName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const name = value.trim();
  const hasControlCharacter = Array.from(name).some(character => character.charCodeAt(0) <= 0x1f);
  return name && name.length <= 256 && !hasControlCharacter ? name : null;
}

function readWheel(value: unknown, names: Set<string>): PaintingLineWheelDeclaration | null {
  if (!isPlainObject(value)) return null;
  const node = readNodeName(value.node);
  const trackMesh = readNodeName(value.trackMesh);
  if (!node || !trackMesh || names.has(node) || names.has(trackMesh)) return null;
  names.add(node);
  names.add(trackMesh);
  return { node, trackMesh };
}

function readAxleHeight(value: unknown): number | null {
  if (typeof value === 'string') {
    const normalized = value.trim();
    if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(normalized)) return null;
    value = Number(normalized);
  }
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 10000 ? value : null;
}

/** 读取模型包装配声明；V1 求解器要求水平 XZ 轨道、模型 +X 前进和 +Y 关节轴。 */
export function sanitizePaintingLineRigDeclaration(value: unknown): PaintingLineRigDeclaration | null {
  if (!isPlainObject(value) || value.version !== 1 || value.kind !== 'four-wheel-linked-carrier'
    || value.trackReference !== 'wheel-axle-center') return null;
  const baseNode = readNodeName(value.baseNode);
  const defaultAxleHeightMeters = readAxleHeight(value.defaultAxleHeightMeters);
  if (!baseNode || defaultAxleHeightMeters === null || !isPlainObject(value.axes) || value.axes.forward !== 'x'
    || value.axes.up !== 'y' || value.axes.joint !== 'y'
    || !Array.isArray(value.rockers) || value.rockers.length !== 2) return null;

  const names = new Set<string>([baseNode]);
  const rockers: PaintingLineRockerDeclaration[] = [];
  for (const rawRocker of value.rockers) {
    if (!isPlainObject(rawRocker)) return null;
    const node = readNodeName(rawRocker.node);
    if (!node || names.has(node) || !Array.isArray(rawRocker.wheels) || rawRocker.wheels.length !== 2) return null;
    names.add(node);
    const first = readWheel(rawRocker.wheels[0], names);
    const second = readWheel(rawRocker.wheels[1], names);
    if (!first || !second) return null;
    rockers.push({ node, wheels: [first, second] });
  }

  return {
    version: 1,
    kind: 'four-wheel-linked-carrier',
    baseNode,
    rockers: rockers as [PaintingLineRockerDeclaration, PaintingLineRockerDeclaration],
    axes: { forward: 'x', up: 'y', joint: 'y' },
    trackReference: 'wheel-axle-center',
    defaultAxleHeightMeters,
  };
}

export function getPaintingLineRigDeclaration(
  source: PaintingLineRigSource | null | undefined,
): PaintingLineRigDeclaration | null {
  return sanitizePaintingLineRigDeclaration(source?.metaExtensions?.[PAINTING_LINE_RIG_META_KEY]);
}
