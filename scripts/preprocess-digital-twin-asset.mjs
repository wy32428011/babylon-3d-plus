import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_SPATIAL_CHUNK_SIZE_METERS,
  optimizeEnvironmentSpatialChunks,
  validateSpatialChunkSize,
} from './lib/phase2EnvironmentSpatialChunk.mjs';
import {
  analyzeMaterialConsolidationPlan,
  consolidateGlbMaterials,
} from './lib/phase2MaterialConsolidation.mjs';
import { analyzeGlbOptimizationPlan } from './lib/phase2TextureTiering.mjs';
import { optimizeEnvironment, resolveToolchain } from './optimize-environment-glb.mjs';

const VALID_PIPELINE_MODES = ['auto', 'environment', 'model'];
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

export function parsePreprocessArgs(args) {
  const positional = [];
  let mode = 'auto';
  let chunkSizeMeters = DEFAULT_SPATIAL_CHUNK_SIZE_METERS;
  let bakeSolidColors = false;
  let enableKtx2 = false;
  let enableMeshopt = false;

  const readValue = (argument, index, flag) => {
    if (argument === flag) {
      assert.ok(index + 1 < args.length, `参数 ${flag} 缺少取值。`);
      return { value: args[index + 1], nextIndex: index + 1 };
    }
    return { value: argument.slice(flag.length + 1), nextIndex: index };
  };

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--mode' || argument.startsWith('--mode=')) {
      const read = readValue(argument, index, '--mode');
      mode = read.value;
      index = read.nextIndex;
    } else if (argument === '--chunk-size' || argument.startsWith('--chunk-size=')) {
      const read = readValue(argument, index, '--chunk-size');
      chunkSizeMeters = validateSpatialChunkSize(read.value);
      index = read.nextIndex;
    } else if (argument === '--bake-solid-colors') {
      bakeSolidColors = true;
    } else if (argument === '--enable-ktx2') {
      enableKtx2 = true;
    } else if (argument === '--enable-meshopt') {
      enableMeshopt = true;
    } else if (argument.startsWith('-')) {
      throw new Error(`未知参数：${argument}`);
    } else {
      positional.push(argument);
    }
  }

  assert.equal(
    positional.length,
    2,
    '用法：npm run preprocess:asset -- <input.glb> <outputDir> [--mode auto|environment|model] [--chunk-size 20] [--bake-solid-colors] [--enable-ktx2] [--enable-meshopt]',
  );
  assert.ok(
    VALID_PIPELINE_MODES.includes(mode),
    '--mode 必须为 auto、environment 或 model。',
  );
  const input = path.resolve(positional[0]);
  const outputDir = path.resolve(positional[1]);
  assert.ok(/\.glb$/i.test(input), '输入必须为 .glb 文件。');
  return {
    input,
    outputDir,
    mode,
    chunkSizeMeters,
    bakeSolidColors,
    enableKtx2,
    enableMeshopt,
  };
}

/**
 * 面向中台的数字孪生 GLB 离线预处理流水线：
 * 1. 基线只读诊断（纹理分级建议 + 空间切块建议 + 材质收敛空间）
 * 2. 材质收敛（严格等价 PBR 去重 + 可选 --bake-solid-colors）
 * 3. 空间切块合并（environment 模式或 auto 推荐命中）
 * 4. 可选外部工具链（--enable-ktx2 / --enable-meshopt；未就绪时明确标记 SKIPPED 并保留前序产物）
 * 输出：<outputDir>/<baseName>.processed.glb 与标准化 preprocess-manifest.json
 */
export async function preprocessDigitalTwinAsset(options, environment = process.env) {
  const startedAt = performance.now();
  const realInput = await realpath(options.input);
  assert.ok((await lstat(realInput)).isFile(), '输入必须是普通 GLB 文件。');
  await mkdir(options.outputDir, { recursive: true });

  const baseName = path.basename(realInput, path.extname(realInput));
  const outputGlbPath = path.join(options.outputDir, `${baseName}.processed.glb`);
  const manifestPath = path.join(options.outputDir, 'preprocess-manifest.json');
  assert.notEqual(
    realInput.toLowerCase(),
    path.resolve(outputGlbPath).toLowerCase(),
    '输入与输出文件不能是同一路径。',
  );

  const beforeBytes = await readFile(realInput);
  const beforeSha = sha256(beforeBytes);
  const steps = [];

  // 步骤 1：基线诊断
  const plan = analyzeGlbOptimizationPlan(beforeBytes);
  const materialPlan = analyzeMaterialConsolidationPlan(beforeBytes);
  steps.push({
    name: 'baseline-diagnosis',
    status: 'PASS',
    materialPlan,
    spatialChunkRecommendation: plan.spatialChunkRecommendation ?? null,
    geometryRatio: plan.geometryRatio ?? null,
  });

  let currentBytes = beforeBytes;
  const effectiveMode = options.mode === 'auto'
    ? (plan.spatialChunkRecommendation?.recommended ? 'environment' : 'model')
    : options.mode;

  // 步骤 2：材质收敛
  const shouldConsolidateMaterials = effectiveMode === 'environment'
    || materialPlan.duplicateMaterialCount > 0
    || options.bakeSolidColors;
  if (shouldConsolidateMaterials) {
    const consolidated = consolidateGlbMaterials(currentBytes, {
      bakeSolidColors: options.bakeSolidColors,
      spatialChunk: false,
      chunkSizeMeters: options.chunkSizeMeters,
    });
    if (consolidated.improved) currentBytes = consolidated.bytes;
    steps.push({
      name: 'material-consolidation',
      status: consolidated.status,
      beforeMaterialCount: consolidated.beforeMaterialCount,
      afterMaterialCount: consolidated.afterMaterialCount,
      dedupedMaterials: consolidated.dedupedMaterials,
      bakedSolidMaterials: consolidated.bakedSolidMaterials,
      bakedSolidPrimitives: consolidated.bakedSolidPrimitives,
    });
  } else {
    steps.push({
      name: 'material-consolidation',
      status: 'SKIPPED',
      reason: 'no-duplicate-materials-and-not-environment-mode',
    });
  }

  // 步骤 3：空间切块合并
  const shouldSpatialChunk = effectiveMode === 'environment';
  if (shouldSpatialChunk) {
    const chunked = optimizeEnvironmentSpatialChunks(currentBytes, {
      chunkSizeMeters: options.chunkSizeMeters,
    });
    if (chunked.improved) currentBytes = chunked.bytes;
    steps.push({
      name: 'spatial-chunk',
      status: chunked.status,
      chunkSizeMeters: chunked.chunkSizeMeters,
      mergedBucketCount: chunked.mergedBucketCount,
      estimatedDrawCallBefore: chunked.estimatedDrawCallBefore,
      estimatedDrawCallAfter: chunked.estimatedDrawCallAfter,
      estimatedDrawCallReduction: chunked.estimatedDrawCallReduction,
    });
  } else {
    steps.push({
      name: 'spatial-chunk',
      status: 'SKIPPED',
      reason: effectiveMode === 'model' ? 'model-mode-preserves-hierarchy' : 'not-recommended',
    });
  }

  const staging = await mkdtemp(path.join(options.outputDir, '.preprocess-stage-'));
  try {
    let stageFile = path.join(staging, 'stage-base.glb');
    await writeFile(stageFile, currentBytes);

    // 步骤 4a：可选 KTX2
    if (options.enableKtx2) {
      let ktxAvailable = false;
      let skipReason = '';
      try {
        await resolveToolchain(environment);
        ktxAvailable = true;
      } catch (error) {
        skipReason = error instanceof Error ? error.message : String(error);
      }
      if (!ktxAvailable) {
        steps.push({ name: 'ktx2', status: 'SKIPPED', reason: skipReason });
      } else {
        const ktxOut = path.join(staging, 'stage-ktx2.glb');
        try {
          const report = await optimizeEnvironment(
            {
              input: stageFile,
              output: ktxOut,
              mode: 'ktx2',
              planOnly: false,
              reportPath: path.join(staging, 'stage-ktx2.report.json'),
              ktx2Codec: 'uastc',
              textureTier: null,
              maxTextureSize: null,
              draco: {},
              chunkSizeMeters: options.chunkSizeMeters,
              bakeSolidColors: false,
              spatialChunk: false,
            },
            environment,
          );
          currentBytes = await readFile(ktxOut);
          stageFile = ktxOut;
          steps.push({ name: 'ktx2', status: report.status, afterBytes: currentBytes.length });
        } catch (error) {
          steps.push({
            name: 'ktx2',
            status: 'SKIPPED',
            reason: error instanceof Error ? error.message : String(error),
          });
        }
      }
    } else {
      steps.push({ name: 'ktx2', status: 'DISABLED' });
    }

    // 步骤 4b：可选 meshopt
    if (options.enableMeshopt) {
      const toolchainRoot = environment.ZENDING_MESHOPT_TOOLCHAIN;
      if (!toolchainRoot || !path.isAbsolute(toolchainRoot)) {
        steps.push({
          name: 'meshopt',
          status: 'SKIPPED',
          reason: '未配置绝对路径 ZENDING_MESHOPT_TOOLCHAIN，已跳过无损 meshopt 压缩。',
        });
      } else {
        const meshoptOut = path.join(staging, 'stage-meshopt.glb');
        try {
          const report = await optimizeEnvironment(
            {
              input: stageFile,
              output: meshoptOut,
              mode: 'model-meshopt-lossless',
              planOnly: false,
              reportPath: path.join(staging, 'stage-meshopt.report.json'),
              ktx2Codec: 'uastc',
              textureTier: null,
              maxTextureSize: null,
              draco: {},
              chunkSizeMeters: options.chunkSizeMeters,
              bakeSolidColors: false,
              spatialChunk: false,
            },
            environment,
          );
          currentBytes = await readFile(meshoptOut);
          stageFile = meshoptOut;
          steps.push({ name: 'meshopt', status: report.status, afterBytes: currentBytes.length });
        } catch (error) {
          steps.push({
            name: 'meshopt',
            status: 'SKIPPED',
            reason: error instanceof Error ? error.message : String(error),
          });
        }
      }
    } else {
      steps.push({ name: 'meshopt', status: 'DISABLED' });
    }

    assert.equal(sha256(await readFile(realInput)), beforeSha, '预处理期间输入文件发生变化。');
    await copyFile(stageFile, outputGlbPath, constants.COPYFILE_EXCL).catch(async (error) => {
      if (error.code === 'EEXIST') {
        throw new Error(`拒绝覆盖已存在的输出文件：${outputGlbPath}`);
      }
      throw error;
    });

    const manifest = {
      schemaVersion: 1,
      generatedAt: new Date().toISOString(),
      requestedMode: options.mode,
      effectiveMode,
      input: {
        path: realInput,
        bytes: beforeBytes.length,
        sha256: beforeSha,
      },
      output: {
        path: outputGlbPath,
        bytes: currentBytes.length,
        sha256: sha256(currentBytes),
        byteDelta: currentBytes.length - beforeBytes.length,
      },
      options: {
        chunkSizeMeters: options.chunkSizeMeters,
        bakeSolidColors: options.bakeSolidColors,
        enableKtx2: options.enableKtx2,
        enableMeshopt: options.enableMeshopt,
      },
      sourceUnchanged: true,
      durationMs: performance.now() - startedAt,
      steps,
    };

    await writeFile(manifestPath, JSON.stringify(manifest, null, 2), { encoding: 'utf8', flag: 'wx' }).catch((error) => {
      if (error.code === 'EEXIST') {
        throw new Error(`拒绝覆盖已存在的清单文件：${manifestPath}`);
      }
      throw error;
    });
    console.log(JSON.stringify({ status: 'PASS', effectiveMode, outputGlbPath, manifestPath }));
    return manifest;
  } finally {
    const relative = path.relative(options.outputDir, staging);
    assert.ok(relative.startsWith('.preprocess-stage-') && !relative.includes(path.sep), '暂存目录超出清理范围。');
    await rm(staging, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  preprocessDigitalTwinAsset(parsePreprocessArgs(process.argv.slice(2))).catch((error) => {
    console.error('[preprocess-digital-twin-asset] 失败：', error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
