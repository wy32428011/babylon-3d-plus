import { createHash } from 'node:crypto';
import {
  decodePaintingLinePath,
  encodePaintingLinePath,
  type PaintingLineMapDeclaration,
  type PaintingLineMapPoint,
  type PaintingLineMapRouteSelection,
  type PaintingLineMapSegment,
} from './paintingLineMapContract.ts';
import { resolvePaintingLineBusinessGeometry } from './paintingLineBusinessGeometry.ts';
import { decodePaintingLineDracoMesh } from './paintingLineDracoDecoder.ts';

type Vec3 = [number, number, number];
type Mat4 = number[];
type GltfAccessor = {
  bufferView?: number;
  byteOffset?: number;
  componentType: number;
  count: number;
  type: string;
  normalized?: boolean;
  sparse?: unknown;
  min?: number[];
  max?: number[];
};
type GltfPrimitive = {
  attributes?: { POSITION?: number };
  indices?: number;
  mode?: number;
  extensions?: {
    KHR_draco_mesh_compression?: {
      bufferView?: number;
      attributes?: { POSITION?: number };
    };
  };
};
type GltfNode = {
  name?: string;
  mesh?: number;
  children?: number[];
  matrix?: number[];
  translation?: number[];
  rotation?: number[];
  scale?: number[];
};
type GltfDocument = {
  asset?: { version?: string };
  scene?: number;
  scenes?: Array<{ nodes?: number[] }>;
  nodes?: GltfNode[];
  meshes?: Array<{ primitives?: GltfPrimitive[] }>;
  accessors?: GltfAccessor[];
  bufferViews?: Array<{ buffer?: number; byteOffset?: number; byteLength: number; byteStride?: number }>;
  buffers?: Array<{ uri?: string; byteLength: number }>;
};
type ParsedGlb = { gltf: GltfDocument; binary: Uint8Array };
type BoundaryLoop = { points: Vec3[]; perimeter: number };

const GLB_JSON = 0x4e4f534a;
const GLB_BIN = 0x004e4942;
const COMPONENT_SIZES: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const TYPE_SIZES: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };

function assertCondition(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

export function parsePaintingLineGlb(bytes: Uint8Array): ParsedGlb {
  assertCondition(bytes.byteLength >= 28, 'GLB 文件头不完整。');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  assertCondition(view.getUint32(0, true) === 0x46546c67 && view.getUint32(4, true) === 2, '线体必须使用 glTF 2.0 Binary。');
  assertCondition(view.getUint32(8, true) === bytes.byteLength, 'GLB 声明长度与实际文件不一致。');
  let offset = 12;
  let gltf: GltfDocument | null = null;
  let binary: Uint8Array | null = null;
  while (offset < bytes.byteLength) {
    assertCondition(offset + 8 <= bytes.byteLength, 'GLB chunk 头不完整。');
    const length = view.getUint32(offset, true);
    const type = view.getUint32(offset + 4, true);
    const start = offset + 8;
    const end = start + length;
    assertCondition(length > 0 && end <= bytes.byteLength, 'GLB chunk 边界无效。');
    if (type === GLB_JSON) {
      assertCondition(!gltf && offset === 12, 'GLB 首个且唯一的 chunk 必须是 JSON。');
      gltf = JSON.parse(new TextDecoder().decode(bytes.subarray(start, end)).replace(/[\0 ]+$/g, '')) as GltfDocument;
    } else if (type === GLB_BIN) {
      assertCondition(!binary, 'GLB 只能包含一个 BIN chunk。');
      binary = bytes.subarray(start, end);
    }
    offset = end;
  }
  assertCondition(gltf && binary && gltf.asset?.version === '2.0', 'GLB 缺少有效 JSON 或 BIN 数据。');
  return { gltf, binary };
}

function readComponent(view: DataView, offset: number, componentType: number, normalized: boolean): number {
  let value: number;
  if (componentType === 5120) value = view.getInt8(offset);
  else if (componentType === 5121) value = view.getUint8(offset);
  else if (componentType === 5122) value = view.getInt16(offset, true);
  else if (componentType === 5123) value = view.getUint16(offset, true);
  else if (componentType === 5125) value = view.getUint32(offset, true);
  else if (componentType === 5126) value = view.getFloat32(offset, true);
  else throw new Error(`不支持的 GLB accessor componentType：${componentType}`);
  if (!normalized || componentType === 5126) return value;
  if (componentType === 5120) return Math.max(value / 127, -1);
  if (componentType === 5121) return value / 255;
  if (componentType === 5122) return Math.max(value / 32767, -1);
  if (componentType === 5123) return value / 65535;
  return value / 4294967295;
}

function readAccessor(gltf: GltfDocument, binary: Uint8Array, index: number): number[][] {
  const accessor = gltf.accessors?.[index];
  assertCondition(accessor, `GLB accessor ${index} 不存在。`);
  assertCondition(accessor.sparse === undefined, `GLB accessor ${index} 不支持稀疏数据。`);
  assertCondition(accessor.bufferView !== undefined, `GLB accessor ${index} 缺少 bufferView，且未找到可用的 Draco 网格数据。`);
  const bufferView = gltf.bufferViews?.[accessor.bufferView];
  assertCondition(bufferView && (bufferView.buffer ?? 0) === 0, `GLB accessor ${index} 引用了无效 bufferView。`);
  const componentSize = COMPONENT_SIZES[accessor.componentType];
  const componentCount = TYPE_SIZES[accessor.type];
  assertCondition(componentSize && componentCount, `GLB accessor ${index} 类型无效。`);
  assertCondition(Number.isSafeInteger(accessor.count) && accessor.count >= 0 && accessor.count <= 10000000, `GLB accessor ${index} 数量无效。`);
  const stride = bufferView.byteStride ?? componentSize * componentCount;
  const relativeStart = accessor.byteOffset ?? 0;
  const start = (bufferView.byteOffset ?? 0) + relativeStart;
  const required = relativeStart + (accessor.count ? (accessor.count - 1) * stride + componentSize * componentCount : 0);
  assertCondition(stride >= componentSize * componentCount && required <= bufferView.byteLength
    && start + bufferView.byteLength <= binary.byteLength, `GLB accessor ${index} 数据越界。`);
  const view = new DataView(binary.buffer, binary.byteOffset, binary.byteLength);
  return Array.from({ length: accessor.count }, (_, item) => Array.from({ length: componentCount }, (_, component) => (
    readComponent(view, start + item * stride + component * componentSize, accessor.componentType, accessor.normalized === true)
  )));
}

function multiply(left: Mat4, right: Mat4): Mat4 {
  return Array.from({ length: 16 }, (_, index) => {
    const column = index >> 2;
    const row = index & 3;
    return left[row] * right[column * 4] + left[row + 4] * right[column * 4 + 1]
      + left[row + 8] * right[column * 4 + 2] + left[row + 12] * right[column * 4 + 3];
  });
}

function compose(node: GltfNode): Mat4 {
  if (node.matrix) {
    assertCondition(node.matrix.length === 16 && node.matrix.every(Number.isFinite), 'GLB 节点 matrix 无效。');
    return [...node.matrix];
  }
  const [tx = 0, ty = 0, tz = 0] = node.translation ?? [];
  const [qx = 0, qy = 0, qz = 0, qw = 1] = node.rotation ?? [];
  const [sx = 1, sy = 1, sz = 1] = node.scale ?? [];
  const length = Math.hypot(qx, qy, qz, qw) || 1;
  const x = qx / length, y = qy / length, z = qz / length, w = qw / length;
  return [
    (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
    2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
    2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    tx, ty, tz, 1,
  ];
}

function transform(point: Vec3, matrix: Mat4, unitScale: number): Vec3 {
  const [x, y, z] = point;
  const w = matrix[3] * x + matrix[7] * y + matrix[11] * z + matrix[15];
  assertCondition(Math.abs(w) > 1e-12, 'GLB 节点变换包含无效投影。');
  return [
    -(matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12]) / w * unitScale,
    (matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13]) / w * unitScale,
    (matrix[2] * x + matrix[6] * y + matrix[10] * z + matrix[14]) / w * unitScale,
  ];
}

function distance(left: Vec3, right: Vec3): number {
  return Math.hypot(left[0] - right[0], left[1] - right[1], left[2] - right[2]);
}

function boundaryLoops(
  primitives: GltfPrimitive[],
  positions: Map<number, number[][]>,
  indices: Map<number, number[][]>,
  layerTolerance: number,
  layerAxis: 1 | 2 = 2,
): BoundaryLoop[] {
  const planeAxes = layerAxis === 2 ? [0, 1] : [0, 2];
  const allPositions = primitives.flatMap(primitive => {
    const positionIndex = primitive.attributes?.POSITION;
    assertCondition(positionIndex !== undefined, '轨道 primitive 缺少 POSITION。');
    const values = positions.get(positionIndex);
    assertCondition(values && values.every(point => point.length === 3 && point.every(Number.isFinite)), '轨道 POSITION accessor 无效。');
    return values as Vec3[];
  });
  assertCondition(allPositions.length >= 4, '轨道网格没有足够顶点。');
  let minimumLayer = Infinity;
  let maximumLayer = -Infinity;
  for (const point of allPositions) {
    minimumLayer = Math.min(minimumLayer, point[layerAxis]);
    maximumLayer = Math.max(maximumLayer, point[layerAxis]);
  }
  const tolerance = Math.max(layerTolerance, (maximumLayer - minimumLayer) * 1e-5);
  const vertices: Vec3[] = [];
  const vertexByKey = new Map<string, number>();
  const boundary = new Map<string, { a: number; b: number; count: number }>();
  for (const primitive of primitives) {
    assertCondition(primitive.mode === undefined || primitive.mode === 4, '轨道解析只支持三角网格。');
    const positionIndex = primitive.attributes!.POSITION!;
    const positionValues = positions.get(positionIndex)!;
    const remap = new Map<number, number>();
    positionValues.forEach((point, index) => {
      if (Math.abs(point[layerAxis] - minimumLayer) > tolerance) return;
      const key = point.map(value => value.toFixed(8)).join(',');
      let target = vertexByKey.get(key);
      if (target === undefined) {
        target = vertices.length;
        vertices.push(point as Vec3);
        vertexByKey.set(key, target);
      }
      remap.set(index, target);
    });
    assertCondition(primitive.indices !== undefined, '轨道解析要求显式三角索引。');
    const triangleIndices = indices.get(primitive.indices);
    assertCondition(triangleIndices && triangleIndices.every(index => index.length === 1), '轨道索引 accessor 无效。');
    for (let index = 0; index + 2 < triangleIndices.length; index += 3) {
      const sourceTriangle = [triangleIndices[index][0], triangleIndices[index + 1][0], triangleIndices[index + 2][0]];
      const triangle = sourceTriangle.map(value => remap.get(value));
      if (triangle.some(value => value === undefined) || new Set(triangle).size !== 3) continue;
      for (let edge = 0; edge < 3; edge += 1) {
        const a = triangle[edge]!;
        const b = triangle[(edge + 1) % 3]!;
        const key = a < b ? `${a},${b}` : `${b},${a}`;
        const entry = boundary.get(key) ?? { a: Math.min(a, b), b: Math.max(a, b), count: 0 };
        entry.count += 1;
        boundary.set(key, entry);
      }
    }
  }
  const adjacency = new Map<number, Array<{ to: number; edge: string }>>();
  for (const [key, edge] of boundary) {
    if (edge.count !== 1) continue;
    for (const [from, to] of [[edge.a, edge.b], [edge.b, edge.a]]) {
      const entries = adjacency.get(from) ?? [];
      entries.push({ to, edge: key });
      adjacency.set(from, entries);
    }
  }
  const visitedEdges = new Set<string>();
  const loops: BoundaryLoop[] = [];
  for (const [start] of adjacency) {
    const first = adjacency.get(start)?.find(entry => !visitedEdges.has(entry.edge));
    if (!first) continue;
    const points: Vec3[] = [];
    let previous = -1;
    let current = start;
    for (let step = 0; step < 100000; step += 1) {
      points.push(vertices[current]);
      const candidates = (adjacency.get(current) ?? []).filter(entry => !visitedEdges.has(entry.edge) && entry.to !== previous);
      if (candidates.length === 0) break;
      const incoming = previous < 0 ? null : [
        vertices[current][planeAxes[0]] - vertices[previous][planeAxes[0]],
        vertices[current][planeAxes[1]] - vertices[previous][planeAxes[1]],
      ];
      let best: { candidate: { to: number; edge: string }; score: number } | null = null;
      for (const candidate of candidates) {
        if (!incoming) continue;
        const target = vertices[candidate.to];
        const outgoing = [
          target[planeAxes[0]] - vertices[current][planeAxes[0]],
          target[planeAxes[1]] - vertices[current][planeAxes[1]],
        ];
        const score = (incoming[0] * outgoing[0] + incoming[1] * outgoing[1])
          / ((Math.hypot(...incoming) * Math.hypot(...outgoing)) || 1);
        if (!best || score > best.score) best = { candidate, score };
      }
      const next = best?.candidate ?? candidates[0];
      visitedEdges.add(next.edge);
      previous = current;
      current = next.to;
      if (current === start) break;
    }
    if (points.length >= 3) {
      loops.push({
        points,
        perimeter: points.reduce((sum, point, index) => sum + distance(point, points[(index + 1) % points.length]), 0),
      });
    }
  }
  return loops.sort((left, right) => right.perimeter - left.perimeter);
}

function closestOnSegment(point: Vec3, start: Vec3, end: Vec3): Vec3 {
  const dx = end[0] - start[0], dy = end[1] - start[1];
  const lengthSquared = dx * dx + dy * dy;
  const ratio = lengthSquared > 0 ? Math.max(0, Math.min(1, ((point[0] - start[0]) * dx + (point[1] - start[1]) * dy) / lengthSquared)) : 0;
  return [start[0] + dx * ratio, start[1] + dy * ratio, start[2] + (end[2] - start[2]) * ratio];
}

function orderCenterCandidates(candidates: Vec3[]): Vec3[] {
  const unique = new Map<string, Vec3>();
  for (const point of candidates) {
    const key = point.map(value => value.toFixed(7)).join(',');
    unique.set(key, unique.get(key) ?? point);
  }
  const remaining = new Set(unique.values());
  assertCondition(remaining.size >= 2, '轨道下层轮廓无法形成中心线。');
  const centroid = [...remaining].reduce((sum, point) => [sum[0] + point[0] / remaining.size, sum[1] + point[1] / remaining.size, sum[2] + point[2] / remaining.size] as Vec3, [0, 0, 0]);
  const seed = [...remaining].reduce((best, point) => distance(point, centroid) > distance(best, centroid) ? point : best);
  let current = [...remaining].reduce((best, point) => distance(point, seed) > distance(best, seed) ? point : best);
  const target = [...remaining].reduce((best, point) => distance(point, current) > distance(best, current) ? point : best);
  const result: Vec3[] = [];
  while (remaining.size) {
    result.push(current);
    remaining.delete(current);
    if (!remaining.size) break;
    const candidates = remaining.size > 1 && remaining.has(target) ? [...remaining].filter(point => point !== target) : [...remaining];
    current = candidates.reduce((best, point) => distance(point, current) < distance(best, current) ? point : best);
  }
  return result;
}

function orderCenterLoopCandidates(candidates: Vec3[]): Vec3[] | null {
  if (candidates.length < 4) return null;
  const count = candidates.length;
  const turns = candidates.map((point, index) => {
    let previousIndex = (index + count - 1) % count;
    while (previousIndex !== index && distance(candidates[previousIndex], point) < 1e-7) {
      previousIndex = (previousIndex + count - 1) % count;
    }
    let nextIndex = (index + 1) % count;
    while (nextIndex !== index && distance(candidates[nextIndex], point) < 1e-7) {
      nextIndex = (nextIndex + 1) % count;
    }
    if (previousIndex === index || nextIndex === index) return 1;
    const previous = candidates[previousIndex];
    const next = candidates[nextIndex];
    const incoming = [point[0] - previous[0], point[2] - previous[2]];
    const outgoing = [next[0] - point[0], next[2] - point[2]];
    return (incoming[0] * outgoing[0] + incoming[1] * outgoing[1])
      / ((Math.hypot(...incoming) * Math.hypot(...outgoing)) || 1);
  });
  const first = turns.reduce((best, turn, index) => turn < turns[best] ? index : best, 0);
  if (turns[first] > 0.5) return null;
  let second = -1;
  for (let index = 0; index < count; index += 1) {
    const separation = Math.abs(index - first);
    if (Math.min(separation, count - separation) < Math.ceil(count * 0.4)) continue;
    if (second < 0 || turns[index] < turns[second]) second = index;
  }
  if (second < 0 || turns[second] > 0.5) return null;
  const result: Vec3[] = [];
  for (let index = first; ; index = (index + 1) % count) {
    result.push(candidates[index]);
    if (index === second) break;
  }
  return result;
}

function orderAlongDominantAxis(candidates: Vec3[], proximityOrdered: Vec3[]): Vec3[] {
  const rangeX = Math.max(...candidates.map(point => point[0])) - Math.min(...candidates.map(point => point[0]));
  const rangeZ = Math.max(...candidates.map(point => point[2])) - Math.min(...candidates.map(point => point[2]));
  const axis = rangeX >= rangeZ ? 0 : 2;
  let forward = 0;
  let backward = 0;
  for (let index = 1; index < proximityOrdered.length; index += 1) {
    const delta = proximityOrdered[index][axis] - proximityOrdered[index - 1][axis];
    if (delta > 0) forward += delta;
    else backward -= delta;
  }
  const steps = proximityOrdered.slice(1).map((point, index) => distance(point, proximityOrdered[index]));
  const sortedSteps = [...steps].sort((left, right) => left - right);
  const maximumStep = sortedSteps.at(-1) ?? 0;
  const medianStep = sortedSteps[Math.floor(sortedSteps.length / 2)] ?? 0;
  const hasDiscontinuousJump = maximumStep > Math.max(10, medianStep * 24);
  if (Math.min(forward, backward) > 0.2 && !hasDiscontinuousJump) return proximityOrdered;
  const sorted = [...candidates].sort((left, right) => left[axis] - right[axis]);
  const groups: Vec3[][] = [];
  for (const point of sorted) {
    const group = groups[groups.length - 1];
    if (!group || Math.abs(point[axis] - group[group.length - 1][axis]) > 0.002) groups.push([point]);
    else group.push(point);
  }
  const ordered = groups.map(group => [0, 1, 2].map(component => (
    group.reduce((sum, point) => sum + point[component], 0) / group.length
  )) as Vec3);
  // 只在大跳段回退到主轴排序时保留原始业务端点，避免组内平均把起终点拉离轨道。
  if (hasDiscontinuousJump && ordered.length >= 2 && proximityOrdered.length >= 2) {
    ordered[0] = proximityOrdered[0];
    ordered[ordered.length - 1] = proximityOrdered[proximityOrdered.length - 1];
  }
  return ordered;
}

function perpendicularDistance(point: Vec3, start: Vec3, end: Vec3): number {
  return distance(point, closestOnSegment(point, start, end));
}

function smoothCenterline(points: Vec3[], fixedRadius?: 1 | 2): Vec3[] {
  const spacings = points.slice(1).map((point, index) => distance(point, points[index])).sort((a, b) => a - b);
  const medianSpacing = spacings[Math.floor(spacings.length / 2)] ?? 0;
  const radius = fixedRadius ?? ((spacings[spacings.length - 1] ?? 0) > medianSpacing * 4 ? 1 : 2);
  if (points.length < radius * 2 + 1) return points;
  let result = points;
  for (let pass = 0; pass < 6; pass += 1) {
    result = result.map((point, index) => {
      if (index < radius || index >= result.length - radius) return point;
      const window = result.slice(index - radius, index + radius + 1);
      return [0, 1, 2].map(component => (
        window.reduce((sum, candidate) => sum + candidate[component], 0) / window.length
      )) as Vec3;
    });
  }
  return result;
}

function fitStraightLine(points: Vec3[]): Vec3[] | null {
  if (points.length < 2) return null;
  const center = points.reduce((sum, point) => [sum[0] + point[0] / points.length, sum[1] + point[1] / points.length, sum[2] + point[2] / points.length] as Vec3, [0, 0, 0]);
  const xx = points.reduce((sum, point) => sum + (point[0] - center[0]) ** 2, 0) / points.length;
  const zz = points.reduce((sum, point) => sum + (point[2] - center[2]) ** 2, 0) / points.length;
  const xz = points.reduce((sum, point) => sum + (point[0] - center[0]) * (point[2] - center[2]), 0) / points.length;
  const angle = Math.atan2(2 * xz, xx - zz) / 2;
  const direction = [Math.cos(angle), 0, Math.sin(angle)] as Vec3;
  let maximumDeviation = 0;
  let minimumProjection = Infinity;
  let maximumProjection = -Infinity;
  for (const point of points) {
    const projection = (point[0] - center[0]) * direction[0] + (point[2] - center[2]) * direction[2];
    minimumProjection = Math.min(minimumProjection, projection);
    maximumProjection = Math.max(maximumProjection, projection);
    maximumDeviation = Math.max(maximumDeviation, Math.hypot(
      point[0] - center[0] - projection * direction[0],
      point[2] - center[2] - projection * direction[2],
    ));
  }
  if (maximumDeviation > 0.06) return null;
  return [minimumProjection, maximumProjection].map(projection => [
    center[0] + projection * direction[0], center[1], center[2] + projection * direction[2],
  ] as Vec3);
}

function simplify(points: Vec3[], tolerance: number): Vec3[] {
  if (points.length <= 2) return points;
  let farthestIndex = 0;
  let farthestDistance = tolerance;
  for (let index = 1; index < points.length - 1; index += 1) {
    const value = perpendicularDistance(points[index], points[0], points[points.length - 1]);
    if (value > farthestDistance) {
      farthestDistance = value;
      farthestIndex = index;
    }
  }
  if (!farthestIndex) return [points[0], points[points.length - 1]];
  const left = simplify(points.slice(0, farthestIndex + 1), tolerance);
  const right = simplify(points.slice(farthestIndex), tolerance);
  return [...left.slice(0, -1), ...right];
}

function extractPairedCenterline(
  group: BoundaryLoop[],
  other: BoundaryLoop[],
  fixedRadius?: 1 | 2,
): Vec3[] {
  const candidates: Vec3[] = [];
  const candidateLoops: Vec3[][] = [];
  for (const loop of group) {
    const loopCandidates: Vec3[] = [];
    for (const point of loop.points) {
      let nearest: Vec3 | null = null;
      let nearestDistance = Infinity;
      for (const otherLoop of other) {
        for (let index = 0; index < otherLoop.points.length; index += 1) {
          const projected = closestOnSegment(point, otherLoop.points[index], otherLoop.points[(index + 1) % otherLoop.points.length]);
          const value = distance(point, projected);
          if (value < nearestDistance) {
            nearest = projected;
            nearestDistance = value;
          }
        }
      }
      assertCondition(nearest, '轨道下层轮廓配对失败。');
      const center = [(point[0] + nearest[0]) / 2, (point[1] + nearest[1]) / 2, (point[2] + nearest[2]) / 2] as Vec3;
      candidates.push(center);
      loopCandidates.push(center);
    }
    candidateLoops.push(loopCandidates);
  }
  const fragmented = group.length !== 1 || other.length !== 1;
  if (fragmented) {
    for (const loop of other) {
      for (const point of loop.points) {
        let nearest: Vec3 | null = null;
        let nearestDistance = Infinity;
        for (const otherLoop of group) {
          for (let index = 0; index < otherLoop.points.length; index += 1) {
            const projected = closestOnSegment(point, otherLoop.points[index], otherLoop.points[(index + 1) % otherLoop.points.length]);
            const value = distance(point, projected);
            if (value < nearestDistance) {
              nearest = projected;
              nearestDistance = value;
            }
          }
        }
        assertCondition(nearest, '轨道下层轮廓配对失败。');
        candidates.push([(point[0] + nearest[0]) / 2, (point[1] + nearest[1]) / 2, (point[2] + nearest[2]) / 2]);
      }
    }
  }
  const loopOrdered = fragmented ? null : orderCenterLoopCandidates(candidateLoops[0]);
  const proximityOrdered = loopOrdered ?? orderCenterCandidates(candidates);
  const candidatesInOrder = loopOrdered ?? orderAlongDominantAxis(candidates, proximityOrdered);
  const spacings = candidatesInOrder.slice(1).map((point, index) => distance(point, candidatesInOrder[index])).sort((a, b) => a - b);
  const medianSpacing = spacings[Math.floor(spacings.length / 2)] ?? 0;
  const preserveLoopSampling = loopOrdered && (spacings.at(-1) ?? 0) > medianSpacing * 4;
  return fitStraightLine(candidatesInOrder) ?? simplify(
    preserveLoopSampling ? candidatesInOrder : smoothCenterline(candidatesInOrder, fixedRadius),
    0.005,
  );
}

function joinCenterlineFragments(fragments: Vec3[][]): Vec3[] {
  assertCondition(fragments.length >= 2 && fragments.every(fragment => fragment.length >= 2), '长点轨道碎片无法组成完整中心线。');
  let best: Vec3[][] | null = null;
  let bestGap = Infinity;
  for (let startIndex = 0; startIndex < fragments.length; startIndex += 1) {
    for (const startReversed of [false, true]) {
      const used = new Set([startIndex]);
      const first = startReversed ? [...fragments[startIndex]].reverse() : fragments[startIndex];
      const chain = [first];
      let totalGap = 0;
      while (used.size < fragments.length) {
        const end = chain[chain.length - 1][chain[chain.length - 1].length - 1];
        let nextIndex = -1;
        let nextReversed = false;
        let nextGap = Infinity;
        for (let index = 0; index < fragments.length; index += 1) {
          if (used.has(index)) continue;
          const fragment = fragments[index];
          const forwardGap = distance(end, fragment[0]);
          const reverseGap = distance(end, fragment[fragment.length - 1]);
          if (forwardGap < nextGap || reverseGap < nextGap) {
            nextIndex = index;
            nextReversed = reverseGap < forwardGap;
            nextGap = Math.min(forwardGap, reverseGap);
          }
        }
        used.add(nextIndex);
        const next = nextReversed ? [...fragments[nextIndex]].reverse() : fragments[nextIndex];
        chain.push(next);
        totalGap += nextGap;
      }
      if (totalGap < bestGap) {
        best = chain;
        bestGap = totalGap;
      }
    }
  }
  const result: Vec3[] = [];
  for (const fragment of best ?? []) {
    const append = result.length && distance(result[result.length - 1], fragment[0]) <= 0.03
      ? fragment.slice(1)
      : fragment;
    result.push(...append);
  }
  return result;
}

function extractCenterline(
  primitives: GltfPrimitive[],
  positions: Map<number, number[][]>,
  indices: Map<number, number[][]>,
  matrix: Mat4,
  normalization: Vec3,
  unitScale: number,
  joinFragments: boolean,
): PaintingLineMapPoint[] {
  let exactLoops: BoundaryLoop[] = [];
  let detectedLoops: BoundaryLoop[] = [];
  let detectedPerimeter = -Infinity;
  for (const layerAxis of [2, 1] as const) {
    const exact = boundaryLoops(primitives, positions, indices, 1e-7, layerAxis);
    const detected = exact.length === 2
      ? exact
      : boundaryLoops(primitives, positions, indices, 0.00002, layerAxis);
    if (detected.length < 2) continue;
    const perimeter = detected[0].perimeter + detected[1].perimeter;
    if (perimeter <= detectedPerimeter) continue;
    exactLoops = exact;
    detectedLoops = detected;
    detectedPerimeter = perimeter;
  }
  assertCondition(detectedLoops.length >= 2, `轨道下层应包含两条可配对的钢轨轮廓，实际识别到 ${detectedLoops.length} 条。`);
  const worldLoops = detectedLoops.map(loop => ({
    perimeter: loop.perimeter,
    points: loop.points.map(point => {
      const transformed = transform(point, matrix, unitScale);
      return [transformed[0] - normalization[0], transformed[1] - normalization[1], transformed[2] - normalization[2]] as Vec3;
    }),
  }));
  const groups: BoundaryLoop[][] = [];
  for (const loop of worldLoops) {
    const touching = groups.filter(group => group.some(candidate => (
      loop.points.some(point => candidate.points.some(other => distance(point, other) < 0.001))
    )));
    if (!touching.length) {
      groups.push([loop]);
      continue;
    }
    touching[0].push(loop);
    for (const extra of touching.slice(1)) {
      touching[0].push(...extra);
      groups.splice(groups.indexOf(extra), 1);
    }
  }
  const perimeter = (group: BoundaryLoop[]) => group.reduce((sum, loop) => (
    sum + loop.points.reduce((length, point, index) => (
      length + distance(point, loop.points[(index + 1) % loop.points.length])
    ), 0)
  ), 0);
  groups.sort((left, right) => perimeter(right) - perimeter(left));
  assertCondition(groups.length >= 2, '轨道下层轮廓无法分为两条钢轨。');
  const fixedRadius = exactLoops.length === 2 ? 2 : undefined;
  if (joinFragments && groups.length > 2 && groups.length % 2 === 0) {
    const fragments: Vec3[][] = [];
    for (let index = 0; index < groups.length; index += 2) {
      fragments.push(extractPairedCenterline(groups[index], groups[index + 1], fixedRadius));
    }
    return joinCenterlineFragments(fragments).map(point => ({ x: point[0], y: point[1], z: point[2] }));
  }
  const ordered = extractPairedCenterline(groups[0], groups[1], fixedRadius);
  return ordered.map(point => ({ x: point[0], y: point[1], z: point[2] }));
}

export function parsePaintingLineNodeName(sourceNode: string): Pick<PaintingLineMapSegment, 'from' | 'to' | 'kind' | 'branch'> {
  const name = sourceNode.trim();
  const separator = name.indexOf('_');
  if (separator < 0) return { from: name, to: name, kind: 'junction' };
  const rawFrom = name.slice(0, separator);
  const to = name.slice(separator + 1).replace(/ \d+$/, '').trim();
  const branch = /^(DC\d+)(FB|FS)$/.exec(rawFrom);
  const from = branch ? branch[1] : rawFrom;
  assertCondition(from && to, `轨道节点名称缺少业务端点：${sourceNode}`);
  return { from, to, kind: 'segment', ...(branch ? { branch: branch[2] as 'FB' | 'FS' } : {}) };
}

export function resolvePaintingLineSegmentRoute(
  segments: readonly PaintingLineMapSegment[],
  selection: PaintingLineMapRouteSelection,
): PaintingLineMapSegment[] {
  const byId = new Map(segments.map(segment => [segment.id, segment]));
  assertCondition(byId.size === segments.length, '轨道节点名称必须唯一。');
  const queue: Array<{ node: string; ids: string[] }> = [{ node: selection.start, ids: [] }];
  let result: string[] | null = null;
  while (queue.length) {
    const current = queue.shift()!;
    if (current.node === selection.end && current.ids.length > 0) {
      result = current.ids;
      break;
    }
    const junction = segments.find(segment => segment.kind === 'junction' && segment.from === current.node && !current.ids.includes(segment.id));
    const candidates = junction ? [junction] : segments;
    for (const segment of candidates) {
      if (segment.from !== current.node || current.ids.includes(segment.id)) continue;
      const selectedBranch = selection.branches[current.node];
      if (segment.branch && selectedBranch && segment.branch !== selectedBranch) continue;
      queue.push({ node: segment.to, ids: [...current.ids, segment.id] });
    }
  }
  assertCondition(result, `无法按业务端点从 ${selection.start} 连接到 ${selection.end}；请检查 FB/FS 选择。`);
  return result.map(id => byId.get(id)!);
}

export async function parsePaintingLineMap(
  bytes: Uint8Array,
  sourceGlbFile: string,
  route: PaintingLineMapRouteSelection,
  unitScaleToMeters = 1,
): Promise<{ declaration: PaintingLineMapDeclaration; warnings: string[] }> {
  assertCondition(Number.isFinite(unitScaleToMeters) && unitScaleToMeters > 0, '模型单位换算必须为正数。');
  const { gltf, binary } = parsePaintingLineGlb(bytes);
  const nodes = gltf.nodes ?? [];
  const sceneRoots = gltf.scenes?.[gltf.scene ?? 0]?.nodes ?? [];
  const matrices = new Map<number, Mat4>();
  const visit = (index: number, parent: Mat4) => {
    const node = nodes[index];
    assertCondition(node && !matrices.has(index), 'GLB 默认场景包含无效或重复节点。');
    const matrix = multiply(parent, compose(node));
    matrices.set(index, matrix);
    for (const child of node.children ?? []) visit(child, matrix);
  };
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  for (const root of sceneRoots) visit(root, identity);
  const positions = new Map<number, number[][]>();
  const indices = new Map<number, number[][]>();
  const getPositions = (index: number) => {
    if (!positions.has(index)) positions.set(index, readAccessor(gltf, binary, index));
    return positions.get(index)!;
  };
  const getIndices = (index: number) => {
    if (!indices.has(index)) indices.set(index, readAccessor(gltf, binary, index));
    return indices.get(index)!;
  };
  const dracoPrimitives = new Map<GltfPrimitive, Promise<void>>();
  const prepareDracoPrimitive = (primitive: GltfPrimitive): Promise<void> => {
    const existing = dracoPrimitives.get(primitive);
    if (existing) return existing;
    const pending = (async () => {
      const draco = primitive.extensions?.KHR_draco_mesh_compression;
      const positionIndex = primitive.attributes?.POSITION;
      const positionAccessor = positionIndex === undefined ? undefined : gltf.accessors?.[positionIndex];
      assertCondition(draco && positionIndex !== undefined && positionAccessor, 'Draco 轨道缺少 POSITION accessor。');
      assertCondition(positionAccessor.type === 'VEC3' && positionAccessor.componentType === 5126
        && positionAccessor.sparse === undefined, `Draco POSITION accessor ${positionIndex} 类型无效。`);
      assertCondition(primitive.indices !== undefined, '轨道解析要求显式三角索引。');
      const indexAccessor = gltf.accessors?.[primitive.indices];
      assertCondition(indexAccessor?.type === 'SCALAR' && indexAccessor.sparse === undefined
        && [5121, 5123, 5125].includes(indexAccessor.componentType), 'Draco 轨道索引 accessor 类型无效。');
      const bufferView = gltf.bufferViews?.[draco.bufferView ?? -1];
      assertCondition(bufferView && (bufferView.buffer ?? 0) === 0
        && Number.isSafeInteger(bufferView.byteOffset ?? 0) && (bufferView.byteOffset ?? 0) >= 0
        && Number.isSafeInteger(bufferView.byteLength) && bufferView.byteLength > 0
        && (bufferView.byteOffset ?? 0) + bufferView.byteLength <= binary.byteLength, 'Draco 轨道 bufferView 无效。');
      const positionAttributeId = draco.attributes?.POSITION;
      assertCondition(typeof positionAttributeId === 'number' && Number.isSafeInteger(positionAttributeId)
        && positionAttributeId >= 0, 'Draco 轨道缺少 POSITION 属性 ID。');
      const start = bufferView.byteOffset ?? 0;
      const decoded = await decodePaintingLineDracoMesh(binary.subarray(start, start + bufferView.byteLength), positionAttributeId);
      assertCondition(decoded.positions.length === positionAccessor.count * 3
        && decoded.indices.length === indexAccessor.count, 'Draco 解码数量与 accessor 声明不一致。');
      assertCondition(decoded.positions.every(Number.isFinite), 'Draco POSITION 包含非有限数值。');
      assertCondition(decoded.indices.every(index => index < positionAccessor.count), 'Draco 三角索引超出 POSITION 范围。');
      positions.set(positionIndex, Array.from({ length: positionAccessor.count }, (_, index) => [
        decoded.positions[index * 3], decoded.positions[index * 3 + 1], decoded.positions[index * 3 + 2],
      ]));
      indices.set(primitive.indices, Array.from(decoded.indices, index => [index]));
    })();
    dracoPrimitives.set(primitive, pending);
    return pending;
  };
  const minimum: Vec3 = [Infinity, Infinity, Infinity];
  const maximum: Vec3 = [-Infinity, -Infinity, -Infinity];
  const includePoint = (point: Vec3, matrix: Mat4) => {
    const world = transform(point, matrix, unitScaleToMeters);
    for (let axis = 0; axis < 3; axis += 1) {
      minimum[axis] = Math.min(minimum[axis], world[axis]);
      maximum[axis] = Math.max(maximum[axis], world[axis]);
    }
  };
  const includeAccessorBounds = (accessor: GltfAccessor, matrix: Mat4) => {
    assertCondition(accessor.min?.length === 3 && accessor.max?.length === 3
      && [...accessor.min, ...accessor.max].every(Number.isFinite), 'Draco POSITION accessor 缺少有效 min/max。');
    for (let corner = 0; corner < 8; corner += 1) {
      includePoint([
        corner & 1 ? accessor.max[0] : accessor.min[0],
        corner & 2 ? accessor.max[1] : accessor.min[1],
        corner & 4 ? accessor.max[2] : accessor.min[2],
      ], matrix);
    }
  };
  for (const [nodeIndex, matrix] of matrices) {
    const node = nodes[nodeIndex];
    for (const primitive of gltf.meshes?.[node.mesh ?? -1]?.primitives ?? []) {
      const positionIndex = primitive.attributes?.POSITION;
      if (positionIndex === undefined) continue;
      if (primitive.extensions?.KHR_draco_mesh_compression) {
        const accessor = gltf.accessors?.[positionIndex];
        assertCondition(accessor, `GLB accessor ${positionIndex} 不存在。`);
        includeAccessorBounds(accessor, matrix);
      } else {
        for (const point of getPositions(positionIndex)) includePoint(point as Vec3, matrix);
      }
    }
  }
  assertCondition(minimum.every(Number.isFinite) && maximum.every(Number.isFinite), '线体模型没有可测量的顶点。');
  const normalization: Vec3 = [(minimum[0] + maximum[0]) / 2, minimum[1], (minimum[2] + maximum[2]) / 2];
  const sourceIndex = nodes.findIndex(node => node.name === 'EQ_04_CarryTrack');
  assertCondition(sourceIndex >= 0 && matrices.has(sourceIndex), 'GLB 默认场景中缺少 EQ_04_CarryTrack。');
  const segments: PaintingLineMapSegment[] = [];
  for (const nodeIndex of nodes[sourceIndex].children ?? []) {
    const sourceNode = nodes[nodeIndex]?.name?.trim();
    const matrix = matrices.get(nodeIndex);
    assertCondition(sourceNode && matrix, 'EQ_04_CarryTrack 的直接子节点必须具有名称和场景变换。');
    const primitives = gltf.meshes?.[nodes[nodeIndex].mesh ?? -1]?.primitives;
    assertCondition(primitives && primitives.length > 0, `轨道节点 ${sourceNode} 缺少网格。`);
    const business = parsePaintingLineNodeName(sourceNode);
    let points: PaintingLineMapPoint[];
    try {
      for (const primitive of primitives) {
        if (primitive.extensions?.KHR_draco_mesh_compression) await prepareDracoPrimitive(primitive);
        else {
          if (primitive.attributes?.POSITION !== undefined) getPositions(primitive.attributes.POSITION);
          if (primitive.indices !== undefined) getIndices(primitive.indices);
        }
      }
      points = extractCenterline(
        primitives, positions, indices, matrix, normalization, unitScaleToMeters, business.kind === 'junction',
      );
    } catch (error) {
      throw new Error(`轨道节点 ${sourceNode}：${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
    segments.push({
      id: sourceNode,
      sourceNode,
      ...business,
      geometry: { kind: points.length === 2 ? 'line' : 'composite', path: encodePaintingLinePath(points) },
    });
  }
  const routeSegments = resolvePaintingLineSegmentRoute(segments, route);
  const finalSegments = resolvePaintingLineBusinessGeometry(segments).segments;
  const orientedById = new Map(finalSegments.map(segment => [segment.id, segment]));
  const warnings: string[] = [];
  for (let index = 1; index < routeSegments.length; index += 1) {
    const previous = orientedById.get(routeSegments[index - 1].id)!;
    const current = orientedById.get(routeSegments[index].id)!;
    const previousPoints = decodePaintingLinePath(previous.geometry.path)!;
    const currentPoints = decodePaintingLinePath(current.geometry.path)!;
    const previousEnd = previousPoints[previousPoints.length - 1];
    const currentStart = currentPoints[0];
    const gap = distance([previousEnd.x, previousEnd.y, previousEnd.z], [currentStart.x, currentStart.y, currentStart.z]);
    if (gap > 0.1) warnings.push(`${previous.sourceNode} → ${current.sourceNode} 业务端点相同，但几何端点相距 ${gap.toFixed(3)} m；未强行焊接。`);
  }
  return {
    declaration: {
      version: 2,
      kind: 'carry-track-business-graph',
      parserVersion: 1,
      sourceNode: 'EQ_04_CarryTrack',
      sourceGlbFile,
      sourceGlbSha256: createHash('sha256').update(bytes).digest('hex'),
      referenceLayer: 'lower',
      coordinateSpace: 'normalized-model-meters',
      segments: finalSegments,
      tracks: [{ id: 'main', name: '下层主路线（DC3 → ST22）', closed: false, segmentIds: routeSegments.map(segment => segment.id) }],
    },
    warnings,
  };
}
