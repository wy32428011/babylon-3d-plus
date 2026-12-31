import assert from 'node:assert/strict';
import test from 'node:test';
import { isB3dmBuffer, parseB3dm } from '../../electron/shared/b3dmParser.ts';

function padTo8Bytes(bytes: Uint8Array, padByte: number): Uint8Array {
  const remainder = bytes.byteLength % 8;
  if (remainder === 0) return bytes;
  const padded = new Uint8Array(bytes.byteLength + (8 - remainder));
  padded.set(bytes, 0);
  padded.fill(padByte, bytes.byteLength);
  return padded;
}

function buildMinimalGlbBytes(payloadSize = 16): Uint8Array {
  const total = 12 + payloadSize;
  const buf = new Uint8Array(total);
  const view = new DataView(buf.buffer);
  view.setUint32(0, 0x46546c67, true); // 'glTF'
  view.setUint32(4, 2, true); // version 2
  view.setUint32(8, total, true);
  for (let i = 12; i < total; i += 1) buf[i] = i & 0xff;
  return buf;
}

function buildSyntheticB3dm(options: {
  featureTableJson?: Record<string, unknown>;
  featureTableBin?: Uint8Array;
  batchTableJson?: Record<string, unknown> | null;
  batchTableBin?: Uint8Array;
  glbBytes?: Uint8Array;
  version?: number;
  magic?: string;
}): Uint8Array {
  const encoder = new TextEncoder();
  const ftJson = options.featureTableJson
    ? padTo8Bytes(encoder.encode(JSON.stringify(options.featureTableJson)), 0x20)
    : new Uint8Array(0);
  const ftBin = options.featureTableBin ? padTo8Bytes(options.featureTableBin, 0x00) : new Uint8Array(0);
  const btJson = options.batchTableJson
    ? padTo8Bytes(encoder.encode(JSON.stringify(options.batchTableJson)), 0x20)
    : new Uint8Array(0);
  const btBin = options.batchTableBin ? padTo8Bytes(options.batchTableBin, 0x00) : new Uint8Array(0);
  const glb = options.glbBytes ?? buildMinimalGlbBytes(24);

  const byteLength = 28 + ftJson.byteLength + ftBin.byteLength + btJson.byteLength + btBin.byteLength + glb.byteLength;
  const out = new Uint8Array(byteLength);
  const view = new DataView(out.buffer);
  const magic = options.magic ?? 'b3dm';
  for (let i = 0; i < 4; i += 1) out[i] = magic.charCodeAt(i);
  view.setUint32(4, options.version ?? 1, true);
  view.setUint32(8, byteLength, true);
  view.setUint32(12, ftJson.byteLength, true);
  view.setUint32(16, ftBin.byteLength, true);
  view.setUint32(20, btJson.byteLength, true);
  view.setUint32(24, btBin.byteLength, true);

  let offset = 28;
  out.set(ftJson, offset); offset += ftJson.byteLength;
  out.set(ftBin, offset); offset += ftBin.byteLength;
  out.set(btJson, offset); offset += btJson.byteLength;
  out.set(btBin, offset); offset += btBin.byteLength;
  out.set(glb, offset);
  return out;
}

test('解析标准 B3DM 二进制流：提取 RTC_CENTER、BatchTable 并精确切片 GLB', () => {
  const glb = buildMinimalGlbBytes(32);
  const b3dm = buildSyntheticB3dm({
    featureTableJson: {
      BATCH_LENGTH: 3,
      RTC_CENTER: [-2849956.25, 4656221.5, 3288812.75],
    },
    featureTableBin: new Uint8Array([1, 2, 3, 4]),
    batchTableJson: {
      buildingId: ['B1', 'B2', 'B3'],
      height: [12.5, 18.0, 9.2],
    },
    batchTableBin: new Uint8Array([9, 8, 7]),
    glbBytes: glb,
  });

  assert.equal(isB3dmBuffer(b3dm), true);
  const parsed = parseB3dm(b3dm);
  assert.equal(parsed.version, 1);
  assert.equal(parsed.batchLength, 3);
  assert.deepEqual(parsed.rtcCenter, [-2849956.25, 4656221.5, 3288812.75]);
  assert.deepEqual(parsed.batchTableJson, {
    buildingId: ['B1', 'B2', 'B3'],
    height: [12.5, 18.0, 9.2],
  });
  assert.equal(parsed.glbBytes.byteLength, glb.byteLength);
  assert.deepEqual([...parsed.glbBytes], [...glb]);
});

test('最小合法 B3DM（无 RTC_CENTER、无 BatchTable）正常解析', () => {
  const b3dm = buildSyntheticB3dm({
    featureTableJson: { BATCH_LENGTH: 0 },
  });
  const parsed = parseB3dm(b3dm);
  assert.equal(parsed.batchLength, 0);
  assert.equal(parsed.rtcCenter, null);
  assert.equal(parsed.batchTableJson, null);
  assert.ok(parsed.glbBytes.byteLength >= 12);
});

test('拒绝非法魔数、非 1 版本、截断与越界长度及损坏内嵌 GLB', () => {
  assert.equal(isB3dmBuffer(new Uint8Array(10)), false);
  assert.throws(() => parseB3dm(new Uint8Array(12)), /小于 28 字节/);

  const wrongMagic = buildSyntheticB3dm({ magic: 'i3dm' });
  assert.equal(isB3dmBuffer(wrongMagic), false);
  assert.throws(() => parseB3dm(wrongMagic), /魔数不是 "b3dm"/);

  const wrongVersion = buildSyntheticB3dm({ version: 2 });
  assert.throws(() => parseB3dm(wrongVersion), /不支持的 B3DM 版本/);

  const truncated = buildSyntheticB3dm({ featureTableJson: { BATCH_LENGTH: 1 } });
  const truncatedView = new DataView(truncated.buffer);
  truncatedView.setUint32(8, truncated.byteLength + 64, true);
  assert.throws(() => parseB3dm(truncated), /超出实际缓冲区长度/);

  const overflowTable = buildSyntheticB3dm({ featureTableJson: { BATCH_LENGTH: 1 } });
  const overflowView = new DataView(overflowTable.buffer);
  overflowView.setUint32(12, 9999, true);
  assert.throws(() => parseB3dm(overflowTable), /表长度之和/);

  const badGlb = buildSyntheticB3dm({
    featureTableJson: { BATCH_LENGTH: 1 },
    glbBytes: new Uint8Array(24).fill(0x55),
  });
  assert.throws(() => parseB3dm(badGlb), /缺少 "glTF" 魔数/);
});
