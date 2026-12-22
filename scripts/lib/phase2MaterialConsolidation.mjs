import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { encodeModelGlb, readModelGlb } from './phase2AssetSemantics.mjs';
import {
  DEFAULT_SPATIAL_CHUNK_SIZE_METERS,
  optimizeEnvironmentSpatialChunks,
  validateSpatialChunkSize,
} from './phase2EnvironmentSpatialChunk.mjs';

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const align4 = (size) => Math.ceil(size / 4) * 4;

/** 递归规范化对象键顺序，使语义等价的 JSON 得到确定性字符串签名。 */
function stableStringify(value) {
  if (typeof value === 'number') {
    if (Object.is(value, -0)) return '0';
    return JSON.stringify(value);
  }
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const entries = Object.keys(value)
    .sort()
    .filter((key) => value[key] !== undefined)
    .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`);
  return `{${entries.join(',')}}`;
}

function materialDedupSignature(material) {
  if (!material || typeof material !== 'object') return null;
  const copy = structuredClone(material);
  delete copy.name;
  return stableStringify(copy);
}

function solidColorBucketKey(material) {
  if (!material || typeof material !== 'object') return null;
  if (material.extensions || material.extras) return null;
  if (material.normalTexture || material.occlusionTexture || material.emissiveTexture) return null;
  const alphaMode = material.alphaMode ?? 'OPAQUE';
  if (alphaMode !== 'OPAQUE') return null;
  const pbr = material.pbrMetallicRoughness ?? {};
  if (pbr.extensions || pbr.extras) return null;
  if (pbr.baseColorTexture || pbr.metallicRoughnessTexture) return null;
  const color = pbr.baseColorFactor ?? [1, 1, 1, 1];
  if (!Array.isArray(color) || color.length !== 4 || !color.every(Number.isFinite)) return null;
  return stableStringify({
    alphaMode,
    doubleSided: Boolean(material.doubleSided),
    metallicFactor: pbr.metallicFactor ?? 1,
    roughnessFactor: pbr.roughnessFactor ?? 1,
    emissiveFactor: material.emissiveFactor ?? [0, 0, 0],
  });
}

function collectPrimitiveStats(json) {
  let primitives = 0;
  let triangles = 0;
  for (const mesh of json.meshes ?? []) {
    for (const prim of mesh.primitives ?? []) {
      primitives += 1;
      const mode = prim.mode ?? 4;
      if (mode !== 4) continue;
      if (prim.indices !== undefined) {
        triangles += Math.floor((json.accessors?.[prim.indices]?.count ?? 0) / 3);
      } else if (prim.attributes?.POSITION !== undefined) {
        triangles += Math.floor((json.accessors?.[prim.attributes.POSITION]?.count ?? 0) / 3);
      }
    }
  }
  return { primitives, triangles };
}

function collectImageDigests(json, binary) {
  const digests = [];
  for (const image of json.images ?? []) {
    if (image.bufferView === undefined) {
      digests.push(stableStringify(image));
      continue;
    }
    const view = json.bufferViews?.[image.bufferView];
    if (!view) {
      digests.push('missing-view');
      continue;
    }
    const start = view.byteOffset ?? 0;
    const end = start + (view.byteLength ?? 0);
    digests.push(sha256(binary.subarray(start, end)));
  }
  return digests.sort();
}

function hasSkinnedOrMorphPrimitive(json) {
  const skinnedMeshes = new Set();
  for (const node of json.nodes ?? []) {
    if (node.skin !== undefined && node.mesh !== undefined) skinnedMeshes.add(node.mesh);
  }
  return (json.meshes ?? []).map((mesh, index) => (
    skinnedMeshes.has(index)
      || (mesh.weights?.length ?? 0) > 0
      || (mesh.primitives ?? []).some((prim) => (prim.targets?.length ?? 0) > 0)
  ));
}

function countMaterialReferences(json) {
  const refs = new Map();
  for (const mesh of json.meshes ?? []) {
    for (const prim of mesh.primitives ?? []) {
      if (prim.material === undefined) continue;
      refs.set(prim.material, (refs.get(prim.material) ?? 0) + 1);
    }
  }
  return refs;
}

/** 只读分析 GLB 材质去重与纯色烘焙收敛空间。 */
export function analyzeMaterialConsolidationPlan(inputBytes) {
  const { json } = readModelGlb(inputBytes);
  const materials = json.materials ?? [];
  const dedupGroups = new Map();
  const solidGroups = new Map();
  const meshProtected = hasSkinnedOrMorphPrimitive(json);
  const materialProtected = new Set();
  for (let meshIdx = 0; meshIdx < (json.meshes ?? []).length; meshIdx += 1) {
    const mesh = json.meshes[meshIdx];
    for (const prim of mesh.primitives ?? []) {
      if (prim.material === undefined) continue;
      if (meshProtected[meshIdx] || prim.attributes?.COLOR_0 !== undefined || (prim.mode ?? 4) !== 4) {
        materialProtected.add(prim.material);
      }
    }
  }

  for (let idx = 0; idx < materials.length; idx += 1) {
    const mat = materials[idx];
    const sig = materialDedupSignature(mat);
    if (sig) {
      const list = dedupGroups.get(sig) ?? [];
      list.push(idx);
      dedupGroups.set(sig, list);
    }
    if (!materialProtected.has(idx)) {
      const solidKey = solidColorBucketKey(mat);
      if (solidKey) {
        const list = solidGroups.get(solidKey) ?? [];
        list.push(idx);
        solidGroups.set(solidKey, list);
      }
    }
  }

  const dedupRemovable = [...dedupGroups.values()].reduce((sum, list) => sum + Math.max(0, list.length - 1), 0);
  const solidMergeable = [...solidGroups.values()]
    .filter((list) => list.length >= 2)
    .reduce((sum, list) => sum + (list.length - 1), 0);
  return {
    materialCount: materials.length,
    duplicateMaterialCount: dedupRemovable,
    solidColorMergeableCount: solidMergeable,
    estimatedAfterDedup: Math.max(0, materials.length - dedupRemovable),
    estimatedAfterSolidColorBake: Math.max(0, materials.length - Math.max(dedupRemovable, solidMergeable)),
  };
}

/** 校验材质收敛前后的三角面数、图片 SHA-256 与材质索引完整性。 */
export function verifyMaterialConsolidationOutput(beforeBytes, afterBytes) {
  const before = readModelGlb(beforeBytes);
  const after = readModelGlb(afterBytes);
  const beforeStats = collectPrimitiveStats(before.json);
  const afterStats = collectPrimitiveStats(after.json);
  assert.equal(afterStats.triangles, beforeStats.triangles, '材质收敛后三角面总数必须严格守恒。');
  assert.deepEqual(
    collectImageDigests(after.json, after.binary),
    collectImageDigests(before.json, before.binary),
    '材质收敛后内嵌图片 SHA-256 必须完全守恒。',
  );
  const beforeMatCount = before.json.materials?.length ?? 0;
  const afterMatCount = after.json.materials?.length ?? 0;
  assert.ok(afterMatCount <= beforeMatCount, '材质收敛后材质数量不得增加。');
  for (const mesh of after.json.meshes ?? []) {
    for (const prim of mesh.primitives ?? []) {
      if (prim.material === undefined) continue;
      assert.ok(
        Number.isInteger(prim.material) && prim.material >= 0 && prim.material < afterMatCount,
        `primitive 引用了越界材质索引：${prim.material}（总计 ${afterMatCount}）`,
      );
    }
  }
  return { beforeStats, afterStats, beforeMaterials: beforeMatCount, afterMaterials: afterMatCount };
}

function compactUnusedMaterials(json) {
  const materials = json.materials ?? [];
  if (materials.length === 0) return 0;
  const refs = countMaterialReferences(json);
  const kept = [];
  const remap = new Map();
  for (let idx = 0; idx < materials.length; idx += 1) {
    if (!refs.has(idx)) continue;
    remap.set(idx, kept.length);
    kept.push(materials[idx]);
  }
  const removed = materials.length - kept.length;
  if (removed > 0) {
    json.materials = kept;
    for (const mesh of json.meshes ?? []) {
      for (const prim of mesh.primitives ?? []) {
        if (prim.material !== undefined) prim.material = remap.get(prim.material);
      }
    }
  }
  return removed;
}

function applyStageADedup(json) {
  const materials = json.materials ?? [];
  if (materials.length < 2) return 0;
  const canonicalBySig = new Map();
  const remap = new Map();
  let duplicates = 0;
  for (let idx = 0; idx < materials.length; idx += 1) {
    const sig = materialDedupSignature(materials[idx]);
    if (!sig) continue;
    if (canonicalBySig.has(sig)) {
      remap.set(idx, canonicalBySig.get(sig));
      duplicates += 1;
    } else {
      canonicalBySig.set(sig, idx);
    }
  }
  if (duplicates === 0) return 0;
  for (const mesh of json.meshes ?? []) {
    for (const prim of mesh.primitives ?? []) {
      if (prim.material !== undefined && remap.has(prim.material)) {
        prim.material = remap.get(prim.material);
      }
    }
  }
  return compactUnusedMaterials(json);
}

function applyStageBSolidColorBake(json, binary) {
  const materials = json.materials ?? [];
  if (materials.length < 2) return { bakedMaterials: 0, bakedPrimitives: 0, binary };
  const meshProtected = hasSkinnedOrMorphPrimitive(json);
  const materialProtected = new Set();
  for (let meshIdx = 0; meshIdx < (json.meshes ?? []).length; meshIdx += 1) {
    const mesh = json.meshes[meshIdx];
    for (const prim of mesh.primitives ?? []) {
      if (prim.material === undefined) continue;
      if (
        meshProtected[meshIdx]
        || prim.attributes?.COLOR_0 !== undefined
        || (prim.mode ?? 4) !== 4
        || prim.attributes?.POSITION === undefined
      ) {
        materialProtected.add(prim.material);
      }
    }
  }

  const buckets = new Map();
  for (let idx = 0; idx < materials.length; idx += 1) {
    if (materialProtected.has(idx)) continue;
    const key = solidColorBucketKey(materials[idx]);
    if (!key) continue;
    const list = buckets.get(key) ?? [];
    list.push(idx);
    buckets.set(key, list);
  }

  const mergeTargets = new Map();
  const baseMaterials = [];
  for (const list of buckets.values()) {
    if (list.length < 2) continue;
    const sample = materials[list[0]];
    const baseMaterial = {
      name: `__consolidated_solid_${baseMaterials.length}`,
      pbrMetallicRoughness: {
        baseColorFactor: [1, 1, 1, 1],
        metallicFactor: sample.pbrMetallicRoughness?.metallicFactor ?? 1,
        roughnessFactor: sample.pbrMetallicRoughness?.roughnessFactor ?? 1,
      },
      alphaMode: 'OPAQUE',
      doubleSided: Boolean(sample.doubleSided),
    };
    if (sample.emissiveFactor) baseMaterial.emissiveFactor = [...sample.emissiveFactor];
    const newMatIndex = materials.length + baseMaterials.length;
    baseMaterials.push(baseMaterial);
    for (const oldIdx of list) {
      const color = materials[oldIdx].pbrMetallicRoughness?.baseColorFactor ?? [1, 1, 1, 1];
      mergeTargets.set(oldIdx, { newMatIndex, color: [...color] });
    }
  }

  if (mergeTargets.size === 0) return { bakedMaterials: 0, bakedPrimitives: 0, binary };

  json.materials.push(...baseMaterials);
  json.bufferViews = json.bufferViews ?? [];
  json.accessors = json.accessors ?? [];
  const binChunks = [Buffer.from(binary)];
  let cursor = align4(binary.length);
  if (cursor > binary.length) binChunks.push(Buffer.alloc(cursor - binary.length));
  const colorAccessorCache = new Map();
  let bakedPrimitives = 0;

  for (const mesh of json.meshes ?? []) {
    for (const prim of mesh.primitives ?? []) {
      const target = prim.material !== undefined ? mergeTargets.get(prim.material) : null;
      if (!target) continue;
      const posAccessor = json.accessors[prim.attributes.POSITION];
      const vertexCount = posAccessor?.count ?? 0;
      if (vertexCount <= 0) continue;
      const cacheKey = `${vertexCount}|${target.color.join(',')}`;
      let colorAccessorIndex = colorAccessorCache.get(cacheKey);
      if (colorAccessorIndex === undefined) {
        const floatCount = vertexCount * 4;
        const data = new Float32Array(floatCount);
        const [r, g, b, a] = target.color;
        for (let i = 0; i < vertexCount; i += 1) {
          const offset = i * 4;
          data[offset] = r;
          data[offset + 1] = g;
          data[offset + 2] = b;
          data[offset + 3] = a;
        }
        const chunkBytes = Buffer.from(data.buffer);
        const viewIndex = json.bufferViews.length;
        json.bufferViews.push({
          buffer: 0,
          byteOffset: cursor,
          byteLength: chunkBytes.length,
          target: 34962,
        });
        binChunks.push(chunkBytes);
        const padded = align4(chunkBytes.length);
        if (padded > chunkBytes.length) binChunks.push(Buffer.alloc(padded - chunkBytes.length));
        cursor += padded;
        colorAccessorIndex = json.accessors.length;
        json.accessors.push({
          bufferView: viewIndex,
          componentType: 5126,
          count: vertexCount,
          type: 'VEC4',
          min: [Math.fround(r), Math.fround(g), Math.fround(b), Math.fround(a)],
          max: [Math.fround(r), Math.fround(g), Math.fround(b), Math.fround(a)],
        });
        colorAccessorCache.set(cacheKey, colorAccessorIndex);
      }
      prim.attributes.COLOR_0 = colorAccessorIndex;
      prim.material = target.newMatIndex;
      bakedPrimitives += 1;
    }
  }

  const bakedMaterials = compactUnusedMaterials(json);
  const nextBinary = Buffer.concat(binChunks);
  json.buffers = [{ byteLength: nextBinary.length }];
  return { bakedMaterials, bakedPrimitives, binary: nextBinary };
}

/**
 * 执行 GLB 材质离线收敛：
 * - 阶段 A（默认）：严格等价 PBR 材质去重
 * - 阶段 B（--bake-solid-colors 显式启用）：纯色无贴图材质烘焙进 COLOR_0
 * - 阶段 C（--spatial-chunk 显式启用）：级联调用空间切块合并
 */
export function consolidateGlbMaterials(inputBytes, options = {}) {
  const bakeSolidColors = Boolean(options.bakeSolidColors);
  const spatialChunk = Boolean(options.spatialChunk);
  const chunkSizeMeters = validateSpatialChunkSize(
    options.chunkSizeMeters ?? DEFAULT_SPATIAL_CHUNK_SIZE_METERS,
  );
  const beforeBuffer = Buffer.from(inputBytes);
  const { json, binary } = readModelGlb(beforeBuffer);
  const beforeMaterialCount = json.materials?.length ?? 0;

  const workingJson = structuredClone(json);
  const dedupedMaterials = applyStageADedup(workingJson);

  let workingBinary = binary;
  let bakedSolidMaterials = 0;
  let bakedSolidPrimitives = 0;
  if (bakeSolidColors) {
    const baked = applyStageBSolidColorBake(workingJson, workingBinary);
    bakedSolidMaterials = baked.bakedMaterials;
    bakedSolidPrimitives = baked.bakedPrimitives;
    workingBinary = baked.binary;
  }

  const materialChanged = dedupedMaterials > 0 || bakedSolidMaterials > 0 || bakedSolidPrimitives > 0;
  let stageBytes = materialChanged ? encodeModelGlb(workingJson, workingBinary) : beforeBuffer;
  let spatialChunkSummary = null;
  let spatialChanged = false;

  if (spatialChunk) {
    const chunked = optimizeEnvironmentSpatialChunks(stageBytes, { chunkSizeMeters });
    spatialChanged = Boolean(chunked.improved);
    if (chunked.improved) stageBytes = chunked.bytes;
    spatialChunkSummary = {
      improved: chunked.improved,
      chunkSizeMeters: chunked.chunkSizeMeters,
      mergedBucketCount: chunked.mergedBucketCount,
      estimatedDrawCallBefore: chunked.estimatedDrawCallBefore,
      estimatedDrawCallAfter: chunked.estimatedDrawCallAfter,
      estimatedDrawCallReduction: chunked.estimatedDrawCallReduction,
    };
  }

  const improved = materialChanged || spatialChanged;
  const outputBytes = improved ? stageBytes : beforeBuffer;
  const verification = verifyMaterialConsolidationOutput(beforeBuffer, outputBytes);

  return {
    status: improved ? 'PASS' : 'NO_CHANGE',
    improved,
    bytes: outputBytes,
    beforeMaterialCount,
    afterMaterialCount: verification.afterMaterials,
    dedupedMaterials,
    bakedSolidMaterials,
    bakedSolidPrimitives,
    bakeSolidColors,
    spatialChunk: spatialChunkSummary,
    triangleCount: verification.afterStats.triangles,
  };
}
