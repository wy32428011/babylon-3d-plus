/**
 * 纯 Node 零依赖 PNG 读写与正射零位移量化相关系数校核模块。
 *
 * 与技能包 `inspect_render_template.py` 算法保持完全一致：
 * - 将渲染正射图 `top_ortho.png` 与参考卫星底图 `ground_base_z19.png/jpg` 重采样到统一对比网格；
 * - 在 `dx ∈ [-6, 6]`, `dy ∈ [-6, 6]` 滑窗内计算亮度 Pearson 相关系数；
 * - 验证最佳相关位移是否为 `dx = 0, dy = 0 px`（零系统性偏移）并输出四象限亮度统计。
 */

import { deflateSync, inflateSync } from 'node:zlib';
import type {
  GisBlenderExcludeBox,
  GisBlenderOrthoCheckResult,
  GisBlenderSiteFeed,
} from './gisBlenderModelingContract.ts';

export type RawRgbaImage = {
  width: number;
  height: number;
  /** RGBA 字节数组，长度 = width * height * 4 */
  data: Uint8Array;
};

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Uint8Array): Buffer {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, Buffer.from(data)]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, Buffer.from(data), crcBuf]);
}

/** 将 RGBA 原始像素编码为标准 8-bit RGB PNG（体积更小，适用于正射底图与预览图）。 */
export function encodeRgbaToRgbPng(image: RawRgbaImage): Buffer {
  const { width, height, data } = image;
  if (width <= 0 || height <= 0 || data.length < width * height * 4) {
    throw new Error('无效的 RGBA 图像尺寸或缓冲长度。');
  }
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // Filter: None
    let src = y * width * 4;
    let dst = rowStart + 1;
    for (let x = 0; x < width; x += 1) {
      raw[dst] = data[src];
      raw[dst + 1] = data[src + 1];
      raw[dst + 2] = data[src + 2];
      src += 4;
      dst += 3;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const idat = deflateSync(raw, { level: 6 });
  return Buffer.concat([
    PNG_SIGNATURE,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', idat),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * 纯 Node 基础 PNG 解码器（支持 8-bit 灰度/RGB/RGBA 非隔行扫描全部 5 种行滤波）。
 * 在非 Electron 纯 Node 测试环境或无外部图像库时也可完成像素级相关系数校核。
 */
export function decodeBasicPngToRgba(buffer: Uint8Array): RawRgbaImage {
  const buf = Buffer.from(buffer);
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('不是有效的 PNG 图像。');
  }
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idatChunks: Buffer[] = [];

  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buf.length) break;
    const chunk = buf.subarray(dataStart, dataEnd);
    if (type === 'IHDR' && chunk.length >= 13) {
      width = chunk.readUInt32BE(0);
      height = chunk.readUInt32BE(4);
      bitDepth = chunk[8];
      colorType = chunk[9];
      interlace = chunk[12];
    } else if (type === 'IDAT') {
      idatChunks.push(chunk);
    } else if (type === 'IEND') {
      break;
    }
    offset = dataEnd + 4;
  }

  if (width <= 0 || height <= 0 || bitDepth !== 8 || interlace !== 0) {
    throw new Error(`暂不支持该 PNG 格式（${width}x${height}, depth=${bitDepth}, interlace=${interlace}）。`);
  }
  const channels =
    colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 4 ? 2 : colorType === 6 ? 4 : 0;
  if (channels === 0) {
    throw new Error(`不支持的 PNG colorType=${colorType}。`);
  }

  const inflated = inflateSync(Buffer.concat(idatChunks));
  const stride = width * channels;
  if (inflated.length < (stride + 1) * height) {
    throw new Error('PNG IDAT 像素数据不完整。');
  }

  const recon = new Uint8Array(stride * height);
  for (let y = 0; y < height; y += 1) {
    const filter = inflated[y * (stride + 1)];
    const srcRow = y * (stride + 1) + 1;
    const dstRow = y * stride;
    const prevRow = (y - 1) * stride;
    for (let i = 0; i < stride; i += 1) {
      const rawByte = inflated[srcRow + i];
      const left = i >= channels ? recon[dstRow + i - channels] : 0;
      const up = y > 0 ? recon[prevRow + i] : 0;
      const upLeft = y > 0 && i >= channels ? recon[prevRow + i - channels] : 0;
      let val = rawByte;
      if (filter === 1) val = (rawByte + left) & 0xff;
      else if (filter === 2) val = (rawByte + up) & 0xff;
      else if (filter === 3) val = (rawByte + ((left + up) >>> 1)) & 0xff;
      else if (filter === 4) val = (rawByte + paethPredictor(left, up, upLeft)) & 0xff;
      recon[dstRow + i] = val;
    }
  }

  const rgba = new Uint8Array(width * height * 4);
  for (let p = 0; p < width * height; p += 1) {
    const dst = p * 4;
    if (channels === 4) {
      const src = p * 4;
      rgba[dst] = recon[src];
      rgba[dst + 1] = recon[src + 1];
      rgba[dst + 2] = recon[src + 2];
      rgba[dst + 3] = recon[src + 3];
    } else if (channels === 3) {
      const src = p * 3;
      rgba[dst] = recon[src];
      rgba[dst + 1] = recon[src + 1];
      rgba[dst + 2] = recon[src + 2];
      rgba[dst + 3] = 255;
    } else if (channels === 2) {
      const src = p * 2;
      rgba[dst] = recon[src];
      rgba[dst + 1] = recon[src];
      rgba[dst + 2] = recon[src];
      rgba[dst + 3] = recon[src + 1];
    } else {
      const g = recon[p];
      rgba[dst] = g;
      rgba[dst + 1] = g;
      rgba[dst + 2] = g;
      rgba[dst + 3] = 255;
    }
  }
  return { width, height, data: rgba };
}

/** 盒式/双线性重采样为灰度亮度矩阵（Float32Array，长度 = outW * outH）。 */
export function resampleRgbaToLumaGrid(
  image: RawRgbaImage,
  outW: number,
  outH: number,
): Float32Array {
  const out = new Float32Array(outW * outH);
  const { width, height, data } = image;
  const scaleX = width / outW;
  const scaleY = height / outH;

  for (let y = 0; y < outH; y += 1) {
    const sy0 = Math.floor(y * scaleY);
    const sy1 = Math.max(sy0 + 1, Math.min(height, Math.ceil((y + 1) * scaleY)));
    for (let x = 0; x < outW; x += 1) {
      const sx0 = Math.floor(x * scaleX);
      const sx1 = Math.max(sx0 + 1, Math.min(width, Math.ceil((x + 1) * scaleX)));
      let sum = 0;
      let count = 0;
      for (let sy = sy0; sy < sy1; sy += 1) {
        const rowBase = sy * width * 4;
        for (let sx = sx0; sx < sx1; sx += 1) {
          const idx = rowBase + sx * 4;
          sum += 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
          count += 1;
        }
      }
      out[y * outW + x] = count > 0 ? sum / count : 0;
    }
  }
  return out;
}

/** 缩放 RGBA 图像至目标尺寸（用于拼接正射图限制最大宽 4096 px）。 */
export function resizeRgbaImage(image: RawRgbaImage, outW: number, outH: number): RawRgbaImage {
  if (image.width === outW && image.height === outH) return image;
  const out = new Uint8Array(outW * outH * 4);
  const { width, height, data } = image;
  const scaleX = width / outW;
  const scaleY = height / outH;
  for (let y = 0; y < outH; y += 1) {
    const sy0 = Math.floor(y * scaleY);
    const sy1 = Math.max(sy0 + 1, Math.min(height, Math.ceil((y + 1) * scaleY)));
    for (let x = 0; x < outW; x += 1) {
      const sx0 = Math.floor(x * scaleX);
      const sx1 = Math.max(sx0 + 1, Math.min(width, Math.ceil((x + 1) * scaleX)));
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let count = 0;
      for (let sy = sy0; sy < sy1; sy += 1) {
        const rowBase = sy * width * 4;
        for (let sx = sx0; sx < sx1; sx += 1) {
          const idx = rowBase + sx * 4;
          r += data[idx];
          g += data[idx + 1];
          b += data[idx + 2];
          a += data[idx + 3];
          count += 1;
        }
      }
      const dst = (y * outW + x) * 4;
      const inv = count > 0 ? 1 / count : 0;
      out[dst] = Math.round(r * inv);
      out[dst + 1] = Math.round(g * inv);
      out[dst + 2] = Math.round(b * inv);
      out[dst + 3] = Math.round(a * inv);
    }
  }
  return { width: outW, height: outH, data: out };
}

/**
 * 纯 Node 零依赖网格拼图（用于 Step 6 多机位看板 Contact Sheet 与 Step 7 8 帧时间轴巡检图，
 * 严格遵守 Pitfall #8，不依赖 Pillow）。
 */
export function composeContactSheetRgba(
  images: readonly RawRgbaImage[],
  options: { cols?: number; tileWidth?: number; tileHeight?: number; gapPx?: number } = {},
): RawRgbaImage | null {
  if (images.length === 0) return null;
  const cols = Math.max(1, Math.min(images.length, Math.round(options.cols ?? (images.length <= 2 ? images.length : 4))));
  const rows = Math.ceil(images.length / cols);
  const tileW = Math.max(64, Math.min(800, Math.round(options.tileWidth ?? 360)));
  const tileH = Math.max(48, Math.min(600, Math.round(options.tileHeight ?? 202)));
  const gap = Math.max(0, Math.min(16, Math.round(options.gapPx ?? 6)));

  const outW = cols * tileW + (cols + 1) * gap;
  const outH = rows * tileH + (rows + 1) * gap;
  const out = new Uint8Array(outW * outH * 4);
  for (let i = 0; i < out.length; i += 4) {
    out[i] = 15;
    out[i + 1] = 23;
    out[i + 2] = 36;
    out[i + 3] = 255;
  }

  for (let idx = 0; idx < images.length; idx += 1) {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const resized = resizeRgbaImage(images[idx], tileW, tileH);
    const dstX0 = gap + col * (tileW + gap);
    const dstY0 = gap + row * (tileH + gap);
    for (let y = 0; y < tileH; y += 1) {
      const srcOff = y * tileW * 4;
      const dstOff = ((dstY0 + y) * outW + dstX0) * 4;
      out.set(resized.data.subarray(srcOff, srcOff + tileW * 4), dstOff);
    }
  }
  return { width: outW, height: outH, data: out };
}

function pearsonCorrShifted(
  renderLuma: Float32Array,
  refLuma: Float32Array,
  w: number,
  h: number,
  margin: number,
  dx: number,
  dy: number,
): number {
  let n = 0;
  let sumA = 0;
  let sumB = 0;
  let sumAA = 0;
  let sumBB = 0;
  let sumAB = 0;
  for (let y = margin; y < h - margin; y += 1) {
    const rowA = (y + dy) * w;
    const rowB = y * w;
    for (let x = margin; x < w - margin; x += 1) {
      const a = renderLuma[rowA + x + dx];
      const b = refLuma[rowB + x];
      sumA += a;
      sumB += b;
      sumAA += a * a;
      sumBB += b * b;
      sumAB += a * b;
      n += 1;
    }
  }
  if (n <= 1) return 0;
  const meanA = sumA / n;
  const meanB = sumB / n;
  const varA = Math.max(0, sumAA / n - meanA * meanA);
  const varB = Math.max(0, sumBB / n - meanB * meanB);
  const denom = Math.sqrt(varA * varB);
  if (denom < 1e-8) return 0;
  return (sumAB / n - meanA * meanB) / denom;
}

/**
 * 执行 top_ortho.png 与参考卫星正射底图的零位移量化相关系数校核。
 */
export function computeOrthoZeroShiftCorrelation(options: {
  renderImage: RawRgbaImage;
  referenceImage: RawRgbaImage;
  boundsEnu: { x0: number; x1: number; y0: number; y1: number };
  renderPath: string;
  referencePath: string;
  gridWidth?: number;
  maxShiftPx?: number;
}): GisBlenderOrthoCheckResult {
  const widthM = Math.max(1, options.boundsEnu.x1 - options.boundsEnu.x0);
  const heightM = Math.max(1, options.boundsEnu.y1 - options.boundsEnu.y0);
  const gridW = Math.max(64, Math.min(920, Math.round(options.gridWidth ?? 480)));
  const gridH = Math.max(64, Math.round((gridW * heightM) / widthM));
  const maxShift = Math.max(2, Math.min(10, Math.round(options.maxShiftPx ?? 6)));
  const margin = Math.min(Math.floor(Math.min(gridW, gridH) / 6), maxShift + 4);

  const lr = resampleRgbaToLumaGrid(options.renderImage, gridW, gridH);
  const lg = resampleRgbaToLumaGrid(options.referenceImage, gridW, gridH);

  let bestCorr = -Infinity;
  let bestDx = 0;
  let bestDy = 0;
  for (let dy = -maxShift; dy <= maxShift; dy += 1) {
    for (let dx = -maxShift; dx <= maxShift; dx += 1) {
      const c = pearsonCorrShifted(lr, lg, gridW, gridH, margin, dx, dy);
      if (c > bestCorr) {
        bestCorr = c;
        bestDx = dx;
        bestDy = dy;
      }
    }
  }
  const zeroShiftCorr = pearsonCorrShifted(lr, lg, gridW, gridH, margin, 0, 0);

  let absDiffSum = 0;
  for (let i = 0; i < lr.length; i += 1) {
    absDiffSum += Math.abs(lr[i] - lg[i]);
  }
  const meanAbsLumDiff = lr.length > 0 ? absDiffSum / lr.length : 0;

  const hh = Math.floor(gridH / 2);
  const hw = Math.floor(gridW / 2);
  const quadMean = (arr: Float32Array, y0: number, y1: number, x0: number, x1: number): number => {
    let s = 0;
    let c = 0;
    for (let y = y0; y < y1; y += 1) {
      const base = y * gridW;
      for (let x = x0; x < x1; x += 1) {
        s += arr[base + x];
        c += 1;
      }
    }
    return c > 0 ? Math.round((s / c) * 100) / 100 : 0;
  };

  return {
    checked: true,
    passed: bestDx === 0 && bestDy === 0 && Number.isFinite(zeroShiftCorr) && zeroShiftCorr >= 0.15,
    renderPath: options.renderPath,
    referencePath: options.referencePath,
    zeroShiftCorr: Math.round(zeroShiftCorr * 10000) / 10000,
    bestCorr: Math.round(bestCorr * 10000) / 10000,
    bestDxPx: bestDx,
    bestDyPx: bestDy,
    metersPerPx: Math.round((widthM / gridW) * 10000) / 10000,
    meanAbsLumDiff: Math.round(meanAbsLumDiff * 100) / 100,
    quadrants: {
      NW: { renderMean: quadMean(lr, 0, hh, 0, hw), refMean: quadMean(lg, 0, hh, 0, hw) },
      NE: { renderMean: quadMean(lr, 0, hh, hw, gridW), refMean: quadMean(lg, 0, hh, hw, gridW) },
      SW: { renderMean: quadMean(lr, hh, gridH, 0, hw), refMean: quadMean(lg, hh, gridH, 0, hw) },
      SE: { renderMean: quadMean(lr, hh, gridH, hw, gridW), refMean: quadMean(lg, hh, gridH, hw, gridW) },
    },
  };
}

// ---- Step 3 ENU 50m/100m 坐标网格测绘审计图（零外部库纯 Node 光栅渲染器） ----

const BITMAP_FONT_5X7: Record<string, readonly number[]> = {
  '0': [0x0e, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0e],
  '1': [0x04, 0x0c, 0x04, 0x04, 0x04, 0x04, 0x0e],
  '2': [0x0e, 0x11, 0x01, 0x02, 0x04, 0x08, 0x1f],
  '3': [0x1f, 0x02, 0x04, 0x02, 0x01, 0x11, 0x0e],
  '4': [0x02, 0x06, 0x0a, 0x12, 0x1f, 0x02, 0x02],
  '5': [0x1f, 0x10, 0x1e, 0x01, 0x01, 0x11, 0x0e],
  '6': [0x06, 0x08, 0x10, 0x1e, 0x11, 0x11, 0x0e],
  '7': [0x1f, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
  '8': [0x0e, 0x11, 0x11, 0x0e, 0x11, 0x11, 0x0e],
  '9': [0x0e, 0x11, 0x11, 0x0f, 0x01, 0x02, 0x0c],
  '-': [0x00, 0x00, 0x00, 0x1f, 0x00, 0x00, 0x00],
  '+': [0x00, 0x04, 0x04, 0x1f, 0x04, 0x04, 0x00],
  'E': [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x1f],
  'N': [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
  'm': [0x00, 0x00, 0x1a, 0x15, 0x15, 0x15, 0x15],
  ' ': [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
};

function blendPixel(
  buf: Uint8Array,
  w: number,
  h: number,
  x: number,
  y: number,
  r: number,
  g: number,
  b: number,
  alpha: number,
): void {
  if (x < 0 || x >= w || y < 0 || y >= h || alpha <= 0) return;
  const idx = (y * w + x) * 4;
  if (alpha >= 0.999) {
    buf[idx] = r;
    buf[idx + 1] = g;
    buf[idx + 2] = b;
    buf[idx + 3] = 255;
    return;
  }
  const inv = 1 - alpha;
  buf[idx] = Math.round(r * alpha + buf[idx] * inv);
  buf[idx + 1] = Math.round(g * alpha + buf[idx + 1] * inv);
  buf[idx + 2] = Math.round(b * alpha + buf[idx + 2] * inv);
  buf[idx + 3] = 255;
}

function drawLineRgba(
  buf: Uint8Array,
  w: number,
  h: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  color: readonly [number, number, number, number],
  thickness = 1,
  dashed = false,
): void {
  let ix0 = Math.round(x0);
  let iy0 = Math.round(y0);
  const ix1 = Math.round(x1);
  const iy1 = Math.round(y1);
  const dx = Math.abs(ix1 - ix0);
  const dy = Math.abs(iy1 - iy0);
  const sx = ix0 < ix1 ? 1 : -1;
  const sy = iy0 < iy1 ? 1 : -1;
  let err = dx - dy;
  let step = 0;
  const half = Math.max(0, Math.floor(thickness / 2));

  while (true) {
    if (!dashed || (step % 10) < 6) {
      for (let oy = -half; oy <= half; oy += 1) {
        for (let ox = -half; ox <= half; ox += 1) {
          blendPixel(buf, w, h, ix0 + ox, iy0 + oy, color[0], color[1], color[2], color[3]);
        }
      }
    }
    if (ix0 === ix1 && iy0 === iy1) break;
    const e2 = 2 * err;
    if (e2 > -dy) {
      err -= dy;
      ix0 += sx;
    }
    if (e2 < dx) {
      err += dx;
      iy0 += sy;
    }
    step += 1;
    if (step > (w + h) * 4) break;
  }
}

function fillPolygonRgba(
  buf: Uint8Array,
  w: number,
  h: number,
  pts: readonly [number, number][],
  color: readonly [number, number, number, number],
): void {
  if (pts.length < 3) return;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [, py] of pts) {
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
  }
  const yStart = Math.max(0, Math.floor(minY));
  const yEnd = Math.min(h - 1, Math.ceil(maxY));
  for (let y = yStart; y <= yEnd; y += 1) {
    const scanY = y + 0.5;
    const xs: number[] = [];
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [x1, y1] = pts[i];
      const [x2, y2] = pts[j];
      if ((y1 <= scanY && y2 > scanY) || (y2 <= scanY && y1 > scanY)) {
        xs.push(x1 + ((scanY - y1) * (x2 - x1)) / (y2 - y1));
      }
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const xStart = Math.max(0, Math.floor(xs[k]));
      const xEnd = Math.min(w - 1, Math.ceil(xs[k + 1]));
      for (let x = xStart; x <= xEnd; x += 1) {
        blendPixel(buf, w, h, x, y, color[0], color[1], color[2], color[3]);
      }
    }
  }
}

function drawBitmapTextRgba(
  buf: Uint8Array,
  w: number,
  h: number,
  x: number,
  y: number,
  text: string,
  color: readonly [number, number, number, number],
  scale = 1,
): void {
  let cursorX = Math.round(x);
  const startY = Math.round(y);
  for (let ci = 0; ci < text.length; ci += 1) {
    const glyph = BITMAP_FONT_5X7[text[ci]] ?? BITMAP_FONT_5X7[' '];
    for (let row = 0; row < 7; row += 1) {
      const bits = glyph[row];
      for (let col = 0; col < 5; col += 1) {
        if ((bits & (1 << (4 - col))) !== 0) {
          for (let sy = 0; sy < scale; sy += 1) {
            for (let sx = 0; sx < scale; sx += 1) {
              blendPixel(buf, w, h, cursorX + col * scale + sx, startY + row * scale + sy, color[0], color[1], color[2], color[3]);
            }
          }
        }
      }
    }
    cursorX += 6 * scale;
  }
}

/**
 * Step 3 确定性测绘审计图（`gis/processed/audit_feed_complete.png`）：
 * 叠加正射卫星底图、50m/100m ENU 坐标网格、水体、道路、清洗后建筑、拆迁排除框、Hero 核心建筑、
 * 独立 3D 招牌及防穿模乔木，便于目视复核零穿模与精准读取 ENU 米制坐标。
 */
export function renderEnuAuditGridRgba(options: {
  feed: GisBlenderSiteFeed;
  excludeBoxes?: readonly GisBlenderExcludeBox[];
  groundImage?: RawRgbaImage | null;
  widthPx?: number;
}): RawRgbaImage {
  const { feed, excludeBoxes = [], groundImage = null } = options;
  const { x0, x1, y0, y1 } = feed.bounds_enu;
  const spanX = Math.max(10, x1 - x0);
  const spanY = Math.max(10, y1 - y0);
  const width = Math.max(256, Math.min(1200, Math.round(options.widthPx ?? 960)));
  const height = Math.max(256, Math.min(1200, Math.round((width * spanY) / spanX)));

  const data = new Uint8Array(width * height * 4);
  if (groundImage) {
    const resized = resizeRgbaImage(groundImage, width, height);
    for (let i = 0; i < data.length; i += 4) {
      data[i] = Math.round(resized.data[i] * 0.72);
      data[i + 1] = Math.round(resized.data[i + 1] * 0.74);
      data[i + 2] = Math.round(resized.data[i + 2] * 0.78);
      data[i + 3] = 255;
    }
  } else {
    for (let i = 0; i < data.length; i += 4) {
      data[i] = 16;
      data[i + 1] = 24;
      data[i + 2] = 38;
      data[i + 3] = 255;
    }
  }

  const toPx = (ex: number, ey: number): [number, number] => [
    ((ex - x0) / spanX) * (width - 1),
    ((y1 - ey) / spanY) * (height - 1),
  ];

  // 1. 50m 次网格与 100m 主网格
  const minorStep = 50;
  const majorStep = 100;
  const gxStart = Math.ceil(x0 / minorStep) * minorStep;
  for (let gx = gxStart; gx <= x1; gx += minorStep) {
    const [px] = toPx(gx, y0);
    const isOrigin = Math.abs(gx) < 1e-6;
    const isMajor = Math.abs(gx % majorStep) < 1e-6;
    const col: readonly [number, number, number, number] = isOrigin
      ? [248, 113, 113, 0.85]
      : isMajor
        ? [148, 163, 184, 0.55]
        : [148, 163, 184, 0.24];
    drawLineRgba(data, width, height, px, 0, px, height - 1, col, isOrigin ? 2 : 1);
    if (isMajor && px > 18 && px < width - 38) {
      drawBitmapTextRgba(data, width, height, px + 3, height - 14, `${Math.round(gx)}`, [226, 232, 240, 0.92], 1);
    }
  }

  const gyStart = Math.ceil(y0 / minorStep) * minorStep;
  for (let gy = gyStart; gy <= y1; gy += minorStep) {
    const [, py] = toPx(x0, gy);
    const isOrigin = Math.abs(gy) < 1e-6;
    const isMajor = Math.abs(gy % majorStep) < 1e-6;
    const col: readonly [number, number, number, number] = isOrigin
      ? [56, 189, 248, 0.85]
      : isMajor
        ? [148, 163, 184, 0.55]
        : [148, 163, 184, 0.24];
    drawLineRgba(data, width, height, 0, py, width - 1, py, col, isOrigin ? 2 : 1);
    if (isMajor && py > 12 && py < height - 20) {
      drawBitmapTextRgba(data, width, height, 6, py - 9, `${Math.round(gy)}`, [226, 232, 240, 0.92], 1);
    }
  }

  // 2. 水体（青蓝半透明填充 + 边界）
  for (const w of feed.waters) {
    const poly = w.outer.map(([x, y]) => toPx(x, y));
    fillPolygonRgba(data, width, height, poly, [14, 165, 233, 0.42]);
    for (let i = 0; i < poly.length; i += 1) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      drawLineRgba(data, width, height, a[0], a[1], b[0], b[1], [56, 189, 248, 0.9], 2);
    }
  }

  // 3. 道路与桥梁
  for (const rd of feed.roads) {
    const pts = rd.points.map(([x, y]) => toPx(x, y));
    const isBridge = rd.road_class === 'bridge';
    const rcol: readonly [number, number, number, number] = isBridge
      ? [251, 191, 36, 0.92]
      : [203, 213, 225, 0.65];
    for (let i = 0; i + 1 < pts.length; i += 1) {
      drawLineRgba(data, width, height, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], rcol, isBridge ? 3 : 2);
    }
  }

  // 4. 清洗后建筑（琥珀半透明填充 + 轮廓）
  for (const b of feed.buildings) {
    const poly = b.outer.map(([x, y]) => toPx(x, y));
    fillPolygonRgba(data, width, height, poly, [245, 158, 11, 0.36]);
    for (let i = 0; i < poly.length; i += 1) {
      const a = poly[i];
      const bpt = poly[(i + 1) % poly.length];
      drawLineRgba(data, width, height, a[0], a[1], bpt[0], bpt[1], [251, 191, 36, 0.92], 1);
    }
  }

  // 5. 拆迁伪框排除区（红色虚线矩形）
  for (const ex of excludeBoxes) {
    const corners: [number, number][] = [
      toPx(ex.x0, ex.y0),
      toPx(ex.x1, ex.y0),
      toPx(ex.x1, ex.y1),
      toPx(ex.x0, ex.y1),
    ];
    fillPolygonRgba(data, width, height, corners, [239, 68, 68, 0.18]);
    for (let i = 0; i < 4; i += 1) {
      const a = corners[i];
      const b = corners[(i + 1) % 4];
      drawLineRgba(data, width, height, a[0], a[1], b[0], b[1], [248, 113, 113, 0.95], 2, true);
    }
  }

  // 6. Hero 核心建筑（亮青色填充 + 粗框）
  for (const h of feed.hero_buildings) {
    const rad = (h.yawDegrees * Math.PI) / 180;
    const ca = Math.cos(rad);
    const sa = Math.sin(rad);
    const hx = h.lengthMeters * 0.5;
    const hy = h.widthMeters * 0.5;
    const corners: [number, number][] = [
      [-hx, -hy],
      [hx, -hy],
      [hx, hy],
      [-hx, hy],
    ].map(([u, v]) => toPx(h.cx + u * ca - v * sa, h.cy + u * sa + v * ca));
    fillPolygonRgba(data, width, height, corners, [34, 211, 238, 0.44]);
    for (let i = 0; i < 4; i += 1) {
      const a = corners[i];
      const b = corners[(i + 1) % 4];
      drawLineRgba(data, width, height, a[0], a[1], b[0], b[1], [103, 232, 249, 1], 2);
    }
  }

  // 7. 防穿模乔木（翠绿圆点）
  for (const t of feed.trees) {
    const [tx, ty] = toPx(t.x, t.y);
    const ix = Math.round(tx);
    const iy = Math.round(ty);
    for (let oy = -2; oy <= 2; oy += 1) {
      for (let ox = -2; ox <= 2; ox += 1) {
        if (ox * ox + oy * oy <= 4) {
          blendPixel(data, width, height, ix + ox, iy + oy, 74, 222, 128, 0.85);
        }
      }
    }
  }

  // 8. 独立 3D 招牌点位（品红菱形）
  for (const s of feed.signs_3d) {
    const [sx, sy] = toPx(s.x, s.y);
    const ix = Math.round(sx);
    const iy = Math.round(sy);
    for (let oy = -4; oy <= 4; oy += 1) {
      for (let ox = -4; ox <= 4; ox += 1) {
        if (Math.abs(ox) + Math.abs(oy) <= 4) {
          blendPixel(data, width, height, ix + ox, iy + oy, 244, 114, 182, 0.96);
        }
      }
    }
  }

  // 9. 右上角指北针标记
  drawLineRgba(data, width, height, width - 26, 36, width - 26, 14, [248, 250, 252, 0.95], 2);
  drawBitmapTextRgba(data, width, height, width - 31, 40, 'N', [248, 250, 252, 0.95], 2);
  drawBitmapTextRgba(data, width, height, 10, 10, 'E-N 50m/100m', [226, 232, 240, 0.92], 1);

  return { width, height, data };
}

export function renderEnuAuditGridPng(options: {
  feed: GisBlenderSiteFeed;
  excludeBoxes?: readonly GisBlenderExcludeBox[];
  groundImage?: RawRgbaImage | null;
  widthPx?: number;
}): Buffer {
  return encodeRgbaToRgbPng(renderEnuAuditGridRgba(options));
}
