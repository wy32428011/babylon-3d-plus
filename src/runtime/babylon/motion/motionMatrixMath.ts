/**
 * 纯数值零 GC 轨迹插值与 4x4 矩阵计算内核（主线程与 Web Worker 共用）。
 *
 * 约定：
 * - 零 Babylon.js 运行时依赖，不分配任何 Vector3/Matrix/Quaternion 对象；
 * - 矩阵布局与 Babylon.js `Matrix.Compose`（16-float 行向量存储，平移位于索引 12/13/14）100% 一致；
 * - 坐标系遵循项目默认左手坐标系（+X 右、+Y 上、+Z 前）。
 */

export type MatrixDirtyRange = {
  /** 脏区间起始实例索引（非 float/byte 偏移，直接对应 thinInstancePartialBufferUpdate）。 */
  readonly offset: number;
  /** 脏区间连续实例个数。 */
  readonly count: number;
};

export type MotionForwardAxis = '+z' | '+x' | '-z' | '-x';

export type TrsMatrixInput = {
  readonly count: number;
  /** 扁平位置数组 [x0, y0, z0, ...]，长度 >= count * 3。 */
  readonly positions: Float32Array;
  /** 可选扁平四元数数组 [x0, y0, z0, w0, ...]，长度 >= count * 4；缺省为单位四元数。 */
  readonly rotationsQuat?: Float32Array | null;
  /** 可选扁平缩放数组 [sx0, sy0, sz0, ...]，长度 >= count * 3；缺省为 (1, 1, 1)。 */
  readonly scales?: Float32Array | null;
};

export type PolylinePathMatrixInput = {
  readonly count: number;
  /** 扁平折线航点数组 [x0, y0, z0, ...]，长度 >= 6（至少 2 个点）。 */
  readonly waypoints: Float32Array;
  /** 递增累计弧长数组：开路径长度 = 点数 N；闭路径长度 = N + 1（末段回到起点）。 */
  readonly cumulativeLengths: Float32Array;
  /** 各实例当前路径弧长距离（单位：米），长度 >= count。 */
  readonly distances: Float32Array;
  /** 是否循环闭合路径；缺省时由 cumulativeLengths.length === pointCount + 1 自动推断。 */
  readonly closed?: boolean;
  /** 可选扁平缩放数组 [sx0, sy0, sz0, ...]，长度 >= count * 3；缺省为 (1, 1, 1)。 */
  readonly scales?: Float32Array | null;
  /** 可选每实例 Y 轴附加偏移（米），长度 >= count。 */
  readonly yOffsets?: Float32Array | null;
  /** 载具局部前向轴，默认 '+z'。 */
  readonly forwardAxis?: MotionForwardAxis;
};

export type MatrixDiffOptions = {
  /** 上一帧已发布矩阵参考缓冲（可与 outMatrices 为同一缓冲以实现原地零写入）。 */
  readonly previousMatrices?: Float32Array | null;
  /** 上一帧有效实例数；用于标记本帧新增尾部实例为脏行。 */
  readonly previousCount?: number;
  /** 分量差值容差；默认 0（位级精确比较），> 0 时按绝对差值过滤浮点噪声。 */
  readonly dirtyEpsilon?: number;
  /** 若提供且与 previousMatrices 不同，将在检测到脏行时同步写回最新矩阵。 */
  readonly syncPreviousMirror?: boolean;
  /** 可选复用结果数组，避免高频调用产生临时数组分配。 */
  readonly dirtyRangesOut?: MatrixDirtyRange[];
};

export type MatrixComputeStats = {
  readonly activeCount: number;
  readonly dirtyRanges: MatrixDirtyRange[];
  readonly dirtyInstanceCount: number;
  readonly writtenInstanceCount: number;
};

const QUAT_NORM_EPSILON = 1e-6;
const DIR_EPSILON_SQ = 1e-12;
const SEG_LEN_EPSILON = 1e-8;

// 模块级零分配暂存槽（仅在单次同步函数内写入并立即消费，主线程与 Worker 各自独立隔离）。
const SCRATCH_M = new Float32Array(16);
const SCRATCH_M_BITS = new Uint32Array(SCRATCH_M.buffer);

/**
 * 预计算折线航点的累计弧长数组（单位：米）。
 * - 开路径：返回长度 N（N = floor(waypoints.length / 3)），`out[0] = 0`。
 * - 闭路径：返回长度 N + 1，末项包含尾点回到起点的闭合段长度。
 */
export function computePolylineCumulativeLengths(
  waypoints: Float32Array,
  closed = false,
): Float32Array {
  const pointCount = Math.floor(waypoints.length / 3);
  if (pointCount < 2) {
    throw new RangeError('折线路径至少需要 2 个航点（6 个 float）。');
  }
  const outLength = closed ? pointCount + 1 : pointCount;
  const out = new Float32Array(outLength);
  let total = 0;
  for (let i = 1; i < pointCount; i += 1) {
    const prev = (i - 1) * 3;
    const curr = i * 3;
    const dx = waypoints[curr] - waypoints[prev];
    const dy = waypoints[curr + 1] - waypoints[prev + 1];
    const dz = waypoints[curr + 2] - waypoints[prev + 2];
    total += Math.hypot(dx, dy, dz);
    out[i] = total;
  }
  if (closed) {
    const last = (pointCount - 1) * 3;
    const dx = waypoints[0] - waypoints[last];
    const dy = waypoints[1] - waypoints[last + 1];
    const dz = waypoints[2] - waypoints[last + 2];
    total += Math.hypot(dx, dy, dz);
    out[pointCount] = total;
  }
  return out;
}

/**
 * 将单个 TRS 变换写入目标 Float32Array（与 Babylon.js `Matrix.Compose` 100% 等价）。
 */
export function writeComposeMatrix(
  px: number,
  py: number,
  pz: number,
  qx: number,
  qy: number,
  qz: number,
  qw: number,
  sx: number,
  sy: number,
  sz: number,
  out: Float32Array,
  offset: number,
): void {
  const lenSq = qx * qx + qy * qy + qz * qz + qw * qw;
  let x = qx;
  let y = qy;
  let z = qz;
  let w = qw;
  if (lenSq <= DIR_EPSILON_SQ) {
    x = 0;
    y = 0;
    z = 0;
    w = 1;
  } else if (Math.abs(lenSq - 1) > QUAT_NORM_EPSILON) {
    const invLen = 1 / Math.sqrt(lenSq);
    x *= invLen;
    y *= invLen;
    z *= invLen;
    w *= invLen;
  }

  const x2 = x + x;
  const y2 = y + y;
  const z2 = z + z;
  const xx = x * x2;
  const xy = x * y2;
  const xz = x * z2;
  const yy = y * y2;
  const yz = y * z2;
  const zz = z * z2;
  const wx = w * x2;
  const wy = w * y2;
  const wz = w * z2;

  out[offset] = (1 - (yy + zz)) * sx;
  out[offset + 1] = (xy + wz) * sx;
  out[offset + 2] = (xz - wy) * sx;
  out[offset + 3] = 0;
  out[offset + 4] = (xy - wz) * sy;
  out[offset + 5] = (1 - (xx + zz)) * sy;
  out[offset + 6] = (yz + wx) * sy;
  out[offset + 7] = 0;
  out[offset + 8] = (xz + wy) * sz;
  out[offset + 9] = (yz - wx) * sz;
  out[offset + 10] = (1 - (xx + yy)) * sz;
  out[offset + 11] = 0;
  out[offset + 12] = px;
  out[offset + 13] = py;
  out[offset + 14] = pz;
  out[offset + 15] = 1;
}

/**
 * 由左手系前向切线向量与位置/缩放直接构造 4x4 矩阵（无临时对象分配）。
 * 在水平面上与 `Matrix.Compose(scale, Quaternion.RotationYawPitchRoll(Math.atan2(tx, tz), 0, 0), pos)` 一致，
 * 在 3D 斜坡上自然保持正交右手/左手基与俯仰朝向。
 */
export function writeTangentOrientedMatrix(
  px: number,
  py: number,
  pz: number,
  tx: number,
  ty: number,
  tz: number,
  sx: number,
  sy: number,
  sz: number,
  forwardAxis: MotionForwardAxis,
  out: Float32Array,
  offset: number,
): void {
  let fx = tx;
  let fy = ty;
  let fz = tz;
  const fLenSq = fx * fx + fy * fy + fz * fz;
  if (fLenSq > DIR_EPSILON_SQ) {
    const invLen = 1 / Math.sqrt(fLenSq);
    fx *= invLen;
    fy *= invLen;
    fz *= invLen;
  } else {
    fx = 0;
    fy = 0;
    fz = 1;
  }

  // 左手系：right = normalize(cross(up=(0,1,0), forward)) = (fz, 0, -fx)
  let rx = fz;
  let ry = 0;
  let rz = -fx;
  const rLenSq = rx * rx + rz * rz;
  if (rLenSq > DIR_EPSILON_SQ) {
    const invR = 1 / Math.sqrt(rLenSq);
    rx *= invR;
    rz *= invR;
  } else {
    // 切线近乎垂直 Y 轴时的退化安全基
    rx = 1;
    ry = 0;
    rz = 0;
  }

  // orthoUp = cross(forward, right)
  const ux = fy * rz - fz * ry;
  const uy = fz * rx - fx * rz;
  const uz = fx * ry - fy * rx;

  // 根据物体局部前向轴映射局部 X/Y/Z 基向量（保持行列式为 +1 的纯旋转）
  let x0 = rx;
  let x1 = ry;
  let x2 = rz;
  let z0 = fx;
  let z1 = fy;
  let z2 = fz;
  if (forwardAxis === '-z') {
    x0 = -rx;
    x1 = -ry;
    x2 = -rz;
    z0 = -fx;
    z1 = -fy;
    z2 = -fz;
  } else if (forwardAxis === '+x') {
    // 物体 +X 对齐切线 forward，则局部 +Z = -right（cross(up, +Z) = +X）
    x0 = fx;
    x1 = fy;
    x2 = fz;
    z0 = -rx;
    z1 = -ry;
    z2 = -rz;
  } else if (forwardAxis === '-x') {
    x0 = -fx;
    x1 = -fy;
    x2 = -fz;
    z0 = rx;
    z1 = ry;
    z2 = rz;
  }

  out[offset] = x0 * sx;
  out[offset + 1] = x1 * sx;
  out[offset + 2] = x2 * sx;
  out[offset + 3] = 0;
  out[offset + 4] = ux * sy;
  out[offset + 5] = uy * sy;
  out[offset + 6] = uz * sy;
  out[offset + 7] = 0;
  out[offset + 8] = z0 * sz;
  out[offset + 9] = z1 * sz;
  out[offset + 10] = z2 * sz;
  out[offset + 11] = 0;
  out[offset + 12] = px;
  out[offset + 13] = py;
  out[offset + 14] = pz;
  out[offset + 15] = 1;
}

function appendDirtyRow(ranges: MatrixDirtyRange[], row: number): void {
  const len = ranges.length;
  if (len > 0) {
    const last = ranges[len - 1] as { offset: number; count: number };
    if (last.offset + last.count === row) {
      last.count += 1;
      return;
    }
  }
  ranges.push({ offset: row, count: 1 });
}

function rowDiffersFromScratch(
  target: Float32Array,
  targetBits: Uint32Array | null,
  offset: number,
  epsilon: number,
): boolean {
  if (epsilon <= 0 && targetBits) {
    for (let k = 0; k < 16; k += 1) {
      if (targetBits[offset + k] !== SCRATCH_M_BITS[k]) return true;
    }
    return false;
  }
  for (let k = 0; k < 16; k += 1) {
    const a = target[offset + k];
    const b = SCRATCH_M[k];
    if (Math.abs(a - b) > epsilon || Number.isNaN(a) !== Number.isNaN(b)) {
      return true;
    }
  }
  return false;
}

function copyScratchToTarget(target: Float32Array, offset: number): void {
  for (let k = 0; k < 16; k += 1) {
    target[offset + k] = SCRATCH_M[k];
  }
}

function commitRowWithDiff(
  row: number,
  outMatrices: Float32Array,
  outBits: Uint32Array | null,
  prevMatrices: Float32Array | null,
  prevBits: Uint32Array | null,
  prevCount: number,
  sameBuffer: boolean,
  syncPreviousMirror: boolean,
  epsilon: number,
  dirtyRanges: MatrixDirtyRange[],
): { dirty: boolean; written: boolean } {
  const offset = row * 16;
  const isNewRow = !prevMatrices || row >= prevCount;
  if (isNewRow) {
    copyScratchToTarget(outMatrices, offset);
    if (prevMatrices && syncPreviousMirror && !sameBuffer && offset + 16 <= prevMatrices.length) {
      copyScratchToTarget(prevMatrices, offset);
    }
    appendDirtyRow(dirtyRanges, row);
    return { dirty: true, written: true };
  }

  const changedVsPrev = rowDiffersFromScratch(prevMatrices, prevBits, offset, epsilon);
  if (sameBuffer) {
    if (!changedVsPrev) {
      // 原地更新且实例静止：真正做到 0 写入、0 脏区间。
      return { dirty: false, written: false };
    }
    copyScratchToTarget(outMatrices, offset);
    appendDirtyRow(dirtyRanges, row);
    return { dirty: true, written: true };
  }

  // 双缓冲乒乓场景：仅当目标缓冲该行陈旧时补齐同步，避免陈旧快照；静止行不进 dirtyRanges。
  let written = false;
  if (changedVsPrev) {
    copyScratchToTarget(outMatrices, offset);
    written = true;
    if (syncPreviousMirror && offset + 16 <= prevMatrices.length) {
      copyScratchToTarget(prevMatrices, offset);
    }
    appendDirtyRow(dirtyRanges, row);
    return { dirty: true, written };
  }

  if (rowDiffersFromScratch(outMatrices, outBits, offset, epsilon)) {
    copyScratchToTarget(outMatrices, offset);
    written = true;
  }
  return { dirty: false, written };
}

/**
 * 批量计算 TRS/四元数矩阵（模式 ①），并输出合并后的脏实例区间。
 */
export function computeTrsMatrices(
  input: TrsMatrixInput,
  outMatrices: Float32Array,
  diffOptions: MatrixDiffOptions = {},
): MatrixComputeStats {
  const { count, positions, rotationsQuat = null, scales = null } = input;
  if (!Number.isInteger(count) || count < 0) {
    throw new RangeError(`无效的实例数量 count=${count}。`);
  }
  if (positions.length < count * 3) {
    throw new RangeError('positions 缓冲长度不足 count * 3。');
  }
  if (rotationsQuat && rotationsQuat.length < count * 4) {
    throw new RangeError('rotationsQuat 缓冲长度不足 count * 4。');
  }
  if (scales && scales.length < count * 3) {
    throw new RangeError('scales 缓冲长度不足 count * 3。');
  }
  if (outMatrices.length < count * 16) {
    throw new RangeError('outMatrices 缓冲长度不足 count * 16。');
  }

  const dirtyRanges = diffOptions.dirtyRangesOut ?? [];
  dirtyRanges.length = 0;
  if (count === 0) {
    return { activeCount: 0, dirtyRanges, dirtyInstanceCount: 0, writtenInstanceCount: 0 };
  }

  const epsilon = Math.max(0, diffOptions.dirtyEpsilon ?? 0);
  const prevMatrices = diffOptions.previousMatrices ?? null;
  const prevCount = prevMatrices
    ? Math.min(diffOptions.previousCount ?? Math.floor(prevMatrices.length / 16), Math.floor(prevMatrices.length / 16))
    : 0;
  const sameBuffer = prevMatrices !== null
    && prevMatrices.buffer === outMatrices.buffer
    && prevMatrices.byteOffset === outMatrices.byteOffset;
  const syncPreviousMirror = diffOptions.syncPreviousMirror ?? false;
  const outBits = epsilon <= 0
    ? new Uint32Array(outMatrices.buffer, outMatrices.byteOffset, count * 16)
    : null;
  const prevBits = epsilon <= 0 && prevMatrices && prevCount > 0
    ? (sameBuffer
      ? outBits
      : new Uint32Array(prevMatrices.buffer, prevMatrices.byteOffset, Math.min(count, prevCount) * 16))
    : null;

  let dirtyInstanceCount = 0;
  let writtenInstanceCount = 0;

  for (let i = 0; i < count; i += 1) {
    const p3 = i * 3;
    const px = positions[p3];
    const py = positions[p3 + 1];
    const pz = positions[p3 + 2];

    let qx = 0;
    let qy = 0;
    let qz = 0;
    let qw = 1;
    if (rotationsQuat) {
      const q4 = i * 4;
      qx = rotationsQuat[q4];
      qy = rotationsQuat[q4 + 1];
      qz = rotationsQuat[q4 + 2];
      qw = rotationsQuat[q4 + 3];
    }

    let sx = 1;
    let sy = 1;
    let sz = 1;
    if (scales) {
      sx = scales[p3];
      sy = scales[p3 + 1];
      sz = scales[p3 + 2];
    }

    writeComposeMatrix(px, py, pz, qx, qy, qz, qw, sx, sy, sz, SCRATCH_M, 0);
    const rowResult = commitRowWithDiff(
      i,
      outMatrices,
      outBits,
      prevMatrices,
      prevBits,
      prevCount,
      sameBuffer,
      syncPreviousMirror,
      epsilon,
      dirtyRanges,
    );
    if (rowResult.dirty) dirtyInstanceCount += 1;
    if (rowResult.written) writtenInstanceCount += 1;
  }

  return {
    activeCount: count,
    dirtyRanges,
    dirtyInstanceCount,
    writtenInstanceCount,
  };
}

function binarySearchSegment(
  cumulativeLengths: Float32Array,
  segmentCount: number,
  distance: number,
): number {
  let low = 0;
  let high = segmentCount - 1;
  while (low < high) {
    const mid = (low + high + 1) >>> 1;
    if (cumulativeLengths[mid] <= distance) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  return low;
}

function resolveSegmentEndpoints(
  segIndex: number,
  pointCount: number,
  closed: boolean,
): { a: number; b: number } {
  const a = segIndex % pointCount;
  const b = closed ? (segIndex + 1) % pointCount : Math.min(segIndex + 1, pointCount - 1);
  return { a, b };
}

/**
 * 批量按折线路径距离采样位置与切线朝向并写入 4x4 矩阵（模式 ②）。
 * 自动二分求段、线性插值位置与切线方向，支持开路径与闭合路径，并输出合并后的脏实例区间。
 */
export function computePolylinePathMatrices(
  input: PolylinePathMatrixInput,
  outMatrices: Float32Array,
  diffOptions: MatrixDiffOptions = {},
): MatrixComputeStats {
  const {
    count,
    waypoints,
    cumulativeLengths,
    distances,
    scales = null,
    yOffsets = null,
    forwardAxis = '+z',
  } = input;

  if (!Number.isInteger(count) || count < 0) {
    throw new RangeError(`无效的实例数量 count=${count}。`);
  }
  const pointCount = Math.floor(waypoints.length / 3);
  if (pointCount < 2) {
    throw new RangeError('waypoints 至少需要 2 个航点（6 个 float）。');
  }
  const closed = input.closed ?? cumulativeLengths.length === pointCount + 1;
  const segmentCount = closed ? pointCount : pointCount - 1;
  if (cumulativeLengths.length < segmentCount + 1) {
    throw new RangeError('cumulativeLengths 长度与航点数/闭合模式不匹配。');
  }
  if (distances.length < count) {
    throw new RangeError('distances 缓冲长度不足 count。');
  }
  if (scales && scales.length < count * 3) {
    throw new RangeError('scales 缓冲长度不足 count * 3。');
  }
  if (yOffsets && yOffsets.length < count) {
    throw new RangeError('yOffsets 缓冲长度不足 count。');
  }
  if (outMatrices.length < count * 16) {
    throw new RangeError('outMatrices 缓冲长度不足 count * 16。');
  }

  const dirtyRanges = diffOptions.dirtyRangesOut ?? [];
  dirtyRanges.length = 0;
  if (count === 0) {
    return { activeCount: 0, dirtyRanges, dirtyInstanceCount: 0, writtenInstanceCount: 0 };
  }

  const totalLength = cumulativeLengths[segmentCount];
  const epsilon = Math.max(0, diffOptions.dirtyEpsilon ?? 0);
  const prevMatrices = diffOptions.previousMatrices ?? null;
  const prevCount = prevMatrices
    ? Math.min(diffOptions.previousCount ?? Math.floor(prevMatrices.length / 16), Math.floor(prevMatrices.length / 16))
    : 0;
  const sameBuffer = prevMatrices !== null
    && prevMatrices.buffer === outMatrices.buffer
    && prevMatrices.byteOffset === outMatrices.byteOffset;
  const syncPreviousMirror = diffOptions.syncPreviousMirror ?? false;
  const outBits = epsilon <= 0
    ? new Uint32Array(outMatrices.buffer, outMatrices.byteOffset, count * 16)
    : null;
  const prevBits = epsilon <= 0 && prevMatrices && prevCount > 0
    ? (sameBuffer
      ? outBits
      : new Uint32Array(prevMatrices.buffer, prevMatrices.byteOffset, Math.min(count, prevCount) * 16))
    : null;

  let dirtyInstanceCount = 0;
  let writtenInstanceCount = 0;

  for (let i = 0; i < count; i += 1) {
    const rawDist = distances[i];
    let dist = 0;
    if (totalLength > SEG_LEN_EPSILON && Number.isFinite(rawDist)) {
      if (closed) {
        const wrapped = rawDist % totalLength;
        dist = wrapped < 0 ? wrapped + totalLength : wrapped;
      } else if (rawDist <= 0) {
        dist = 0;
      } else if (rawDist >= totalLength) {
        dist = totalLength;
      } else {
        dist = rawDist;
      }
    }

    const seg = binarySearchSegment(cumulativeLengths, segmentCount, dist);
    const l0 = cumulativeLengths[seg];
    const l1 = cumulativeLengths[seg + 1];
    const segLen = l1 - l0;
    const t = segLen > SEG_LEN_EPSILON ? Math.min(1, Math.max(0, (dist - l0) / segLen)) : 0;

    const { a, b } = resolveSegmentEndpoints(seg, pointCount, closed);
    const a3 = a * 3;
    const b3 = b * 3;
    const ax = waypoints[a3];
    const ay = waypoints[a3 + 1];
    const az = waypoints[a3 + 2];
    const bx = waypoints[b3];
    const by = waypoints[b3 + 1];
    const bz = waypoints[b3 + 2];

    const px = ax + (bx - ax) * t;
    const py = ay + (by - ay) * t + (yOffsets ? yOffsets[i] : 0);
    const pz = az + (bz - az) * t;

    let tx = bx - ax;
    let ty = by - ay;
    let tz = bz - az;

    // 若当前折线段退化为零长，向前后邻段回溯寻找有效切线方向。
    if (tx * tx + ty * ty + tz * tz <= DIR_EPSILON_SQ) {
      for (let step = 1; step < segmentCount; step += 1) {
        const nextSeg = seg + step < segmentCount ? seg + step : seg - step;
        if (nextSeg < 0 || nextSeg >= segmentCount) continue;
        const ep = resolveSegmentEndpoints(nextSeg, pointCount, closed);
        const dx = waypoints[ep.b * 3] - waypoints[ep.a * 3];
        const dy = waypoints[ep.b * 3 + 1] - waypoints[ep.a * 3 + 1];
        const dz = waypoints[ep.b * 3 + 2] - waypoints[ep.a * 3 + 2];
        if (dx * dx + dy * dy + dz * dz > DIR_EPSILON_SQ) {
          tx = dx;
          ty = dy;
          tz = dz;
          break;
        }
      }
    }

    let sx = 1;
    let sy = 1;
    let sz = 1;
    if (scales) {
      const s3 = i * 3;
      sx = scales[s3];
      sy = scales[s3 + 1];
      sz = scales[s3 + 2];
    }

    writeTangentOrientedMatrix(px, py, pz, tx, ty, tz, sx, sy, sz, forwardAxis, SCRATCH_M, 0);
    const rowResult = commitRowWithDiff(
      i,
      outMatrices,
      outBits,
      prevMatrices,
      prevBits,
      prevCount,
      sameBuffer,
      syncPreviousMirror,
      epsilon,
      dirtyRanges,
    );
    if (rowResult.dirty) dirtyInstanceCount += 1;
    if (rowResult.written) writtenInstanceCount += 1;
  }

  return {
    activeCount: count,
    dirtyRanges,
    dirtyInstanceCount,
    writtenInstanceCount,
  };
}

/**
 * 独立对比两块矩阵缓冲并返回合并后的脏实例区间（适用于离线校验与测试断言）。
 */
export function diffMatrixBuffers(
  previous: Float32Array,
  next: Float32Array,
  count: number,
  dirtyEpsilon = 0,
): MatrixDirtyRange[] {
  if (!Number.isInteger(count) || count < 0 || count * 16 > next.length) {
    throw new RangeError('矩阵差异比较范围无效。');
  }
  const prevCount = Math.floor(previous.length / 16);
  const ranges: MatrixDirtyRange[] = [];
  const epsilon = Math.max(0, dirtyEpsilon);
  const useBits = epsilon <= 0;
  const prevBits = useBits && prevCount > 0
    ? new Uint32Array(previous.buffer, previous.byteOffset, Math.min(count, prevCount) * 16)
    : null;
  const nextBits = useBits
    ? new Uint32Array(next.buffer, next.byteOffset, count * 16)
    : null;

  for (let row = 0; row < count; row += 1) {
    if (row >= prevCount) {
      appendDirtyRow(ranges, row);
      continue;
    }
    const offset = row * 16;
    let dirty = false;
    if (useBits && prevBits && nextBits) {
      for (let k = 0; k < 16; k += 1) {
        if (prevBits[offset + k] !== nextBits[offset + k]) {
          dirty = true;
          break;
        }
      }
    } else {
      for (let k = 0; k < 16; k += 1) {
        const a = previous[offset + k];
        const b = next[offset + k];
        if (Math.abs(a - b) > epsilon || Number.isNaN(a) !== Number.isNaN(b)) {
          dirty = true;
          break;
        }
      }
    }
    if (dirty) appendDirtyRow(ranges, row);
  }
  return ranges;
}
