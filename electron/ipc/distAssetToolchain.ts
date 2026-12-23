import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { readUtf8File } from '../shared/strictUtf8.js';
import {
  createDistKtx2Plan,
  encodeGlbContainerBytes,
  FORBIDDEN_MESHOPT_EXTENSION,
  MESHOPT_EXTENSION,
  parseGlbContainerBytes,
  type MeshoptCodecHandles,
  type MeshoptDecoderLike,
  type MeshoptEncoderLike,
} from './distAssetGlbCore.ts';

const GLTF_TRANSFORM_CLI_VERSION = '4.4.2';
const KTX_PROBE_TIMEOUT_MS = 5_000;
const KTX_STEP_TIMEOUT_MS = 10 * 60 * 1000;

export interface DistAssetToolchainStatus {
  meshoptAvailable: boolean;
  ktxTextureTieringAvailable: boolean;
  dracoAvailable: boolean;
}

export interface DistAssetMeshoptToolchainInfo {
  toolchainRoot: string;
  productDecoderPath: string;
  version: string;
}

export interface DistAssetKtxToolchainInfo {
  ktxBin: string;
  ktxVersion: string;
  gltfTransformCliPath: string;
  gltfTransformPackageRoot: string;
  gltfTransformVersion: string;
}

export interface DistAssetDracoToolchainInfo {
  encoderJsPath: string;
  encoderWasmPath: string;
  decoderJsPath: string;
  decoderWasmPath: string;
}

export interface DistAssetToolchainProbeResult {
  status: DistAssetToolchainStatus;
  meshopt?: DistAssetMeshoptToolchainInfo;
  ktx?: DistAssetKtxToolchainInfo;
  draco?: DistAssetDracoToolchainInfo;
  diagnostics: string[];
}

export interface Ktx2TieringExecutionResult {
  bytes: Buffer;
  improved: boolean;
  reason: string;
  encodedCount: number;
  skippedLightingCount: number;
}

const requireFromSelf = createRequire(import.meta.url);
const meshoptHandleCache = new Map<string, Promise<MeshoptCodecHandles>>();

const sha256Hex = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

function collectSearchRoots(): string[] {
  const roots = new Set<string>();
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  roots.add(path.resolve(moduleDir, '../..'));
  roots.add(path.resolve(process.cwd()));
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (typeof resourcesPath === 'string' && resourcesPath.length > 0) {
    roots.add(path.resolve(resourcesPath));
  }
  return [...roots];
}

async function isRegularFile(filePath: string): Promise<boolean> {
  try {
    const stat = await lstat(filePath);
    return stat.isFile() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

async function findFirstRegularFile(candidates: readonly string[]): Promise<string | null> {
  for (const candidate of candidates) {
    if (await isRegularFile(candidate)) return candidate;
  }
  return null;
}

async function runProcessWithTimeout(
  command: string,
  args: readonly string[],
  timeoutMs: number,
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(new Error(`命令超时（>${timeoutMs}ms）：${command}`));
    }, timeoutMs);

    child.stdout?.on('data', (chunk: Buffer) => {
      stdout = (stdout + chunk.toString('utf8')).slice(-8192);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-8192);
    });
    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(`命令失败（exit=${code ?? 'null'}）：${(stderr || stdout).trim()}`));
    });
  });
}

async function probeDraco(roots: readonly string[]): Promise<DistAssetDracoToolchainInfo | null> {
  const encoderJsCandidates = roots.map((root) =>
    path.join(root, 'node_modules', '@babylonjs', 'core', 'assets', 'Draco', 'draco_encoder_wasm_wrapper.js'),
  );
  const encoderWasmCandidates = roots.map((root) =>
    path.join(root, 'node_modules', '@babylonjs', 'core', 'assets', 'Draco', 'draco_encoder.wasm'),
  );
  const decoderJsCandidates = roots.flatMap((root) => [
    path.join(root, 'public', 'babylon-decoders', 'draco', 'draco_wasm_wrapper_gltf.js'),
    path.join(root, 'dist', 'babylon-decoders', 'draco', 'draco_wasm_wrapper_gltf.js'),
    path.join(root, 'export-viewer', 'babylon-decoders', 'draco', 'draco_wasm_wrapper_gltf.js'),
  ]);
  const decoderWasmCandidates = roots.flatMap((root) => [
    path.join(root, 'public', 'babylon-decoders', 'draco', 'draco_decoder_gltf.wasm'),
    path.join(root, 'dist', 'babylon-decoders', 'draco', 'draco_decoder_gltf.wasm'),
    path.join(root, 'export-viewer', 'babylon-decoders', 'draco', 'draco_decoder_gltf.wasm'),
  ]);

  const [encoderJsPath, encoderWasmPath, decoderJsPath, decoderWasmPath] = await Promise.all([
    findFirstRegularFile(encoderJsCandidates),
    findFirstRegularFile(encoderWasmCandidates),
    findFirstRegularFile(decoderJsCandidates),
    findFirstRegularFile(decoderWasmCandidates),
  ]);

  if (!encoderJsPath || !encoderWasmPath || !decoderJsPath || !decoderWasmPath) {
    return null;
  }
  return { encoderJsPath, encoderWasmPath, decoderJsPath, decoderWasmPath };
}

async function probeMeshopt(
  roots: readonly string[],
  environment: NodeJS.ProcessEnv,
  diagnostics: string[],
): Promise<DistAssetMeshoptToolchainInfo | null> {
  const rawRoot = environment.ZENDING_MESHOPT_TOOLCHAIN;
  if (typeof rawRoot !== 'string' || !rawRoot.trim()) {
    diagnostics.push('meshopt: 未配置 ZENDING_MESHOPT_TOOLCHAIN，将跳过无损 EXT_meshopt_compression。');
    return null;
  }
  if (!path.isAbsolute(rawRoot)) {
    diagnostics.push('meshopt: ZENDING_MESHOPT_TOOLCHAIN 必须为绝对路径，已跳过。');
    return null;
  }

  const productDecoderPath = await findFirstRegularFile(
    roots.flatMap((root) => [
      path.join(root, 'public', 'babylon-decoders', 'meshopt', 'meshopt_decoder.js'),
      path.join(root, 'dist', 'babylon-decoders', 'meshopt', 'meshopt_decoder.js'),
      path.join(root, 'export-viewer', 'babylon-decoders', 'meshopt', 'meshopt_decoder.js'),
    ]),
  );
  if (!productDecoderPath) {
    diagnostics.push('meshopt: 未找到产品内置 meshopt_decoder.js，已跳过。');
    return null;
  }

  try {
    const resolvedRoot = path.resolve(rawRoot);
    const packageRoot = path.join(resolvedRoot, 'node_modules', 'meshoptimizer');
    const pkgStat = await lstat(packageRoot);
    if (pkgStat.isSymbolicLink() || !pkgStat.isDirectory()) {
      diagnostics.push('meshopt: 工具链目录无效或为符号链接，已跳过。');
      return null;
    }
    const pkgJson = JSON.parse(
      await readUtf8File(path.join(packageRoot, 'package.json'), 'meshoptimizer package.json'),
    ) as {
      name?: string;
      version?: string;
    };
    if (pkgJson.name !== 'meshoptimizer' || typeof pkgJson.version !== 'string') {
      diagnostics.push('meshopt: package.json 非合法 meshoptimizer 包，已跳过。');
      return null;
    }
    const encoderFile = path.join(packageRoot, 'meshopt_encoder.js');
    const decoderFile = path.join(packageRoot, 'meshopt_decoder.js');
    if (!(await isRegularFile(encoderFile)) || !(await isRegularFile(decoderFile))) {
      diagnostics.push('meshopt: 缺少 meshopt_encoder.js 或 meshopt_decoder.js，已跳过。');
      return null;
    }
    const encoderSource = await readUtf8File(encoderFile, 'meshopt_encoder.js');
    if (!/meshopt_encodeVertexVersion\(0\)/.test(encoderSource)) {
      diagnostics.push('meshopt: 编码器未固定 vertex bitstream v0（EXT_meshopt_compression 要求），已跳过。');
      return null;
    }
    return {
      toolchainRoot: resolvedRoot,
      productDecoderPath,
      version: pkgJson.version,
    };
  } catch (error) {
    diagnostics.push(`meshopt: 探测失败（${error instanceof Error ? error.message : String(error)}），已跳过。`);
    return null;
  }
}

async function resolveGltfTransformCli(
  environment: NodeJS.ProcessEnv,
  diagnostics: string[],
): Promise<{ cliPath: string; packageRoot: string; version: string } | null> {
  const candidates: string[] = [];
  const hasExplicitEnv = Object.hasOwn(environment, 'ZENDING_GLTF_TRANSFORM_CLI');
  if (hasExplicitEnv) {
    const explicit = environment.ZENDING_GLTF_TRANSFORM_CLI?.trim() ?? '';
    if (!explicit) {
      diagnostics.push('ktx: ZENDING_GLTF_TRANSFORM_CLI 为空，已禁用 @gltf-transform/cli。');
      return null;
    }
    const resolved = path.resolve(explicit);
    try {
      const stat = await lstat(resolved);
      candidates.push(stat.isDirectory() ? path.join(resolved, 'bin', 'cli.js') : resolved);
    } catch {
      diagnostics.push(`ktx: 指定的 ZENDING_GLTF_TRANSFORM_CLI 不存在（${resolved}）。`);
      return null;
    }
  } else {
    try {
      candidates.push(requireFromSelf.resolve('@gltf-transform/cli'));
    } catch {
      // 未作为项目依赖安装时，继续检查已有的本地 _npx 离线缓存（绝不联网下载）
    }
    const cacheRoots = [
      environment.npm_config_cache,
      environment.LOCALAPPDATA ? path.join(environment.LOCALAPPDATA, 'npm-cache') : undefined,
      path.join(homedir(), '.npm'),
    ].filter((item): item is string => typeof item === 'string' && item.length > 0);

    for (const cacheRoot of new Set(cacheRoots)) {
      const npxRoot = path.join(cacheRoot, '_npx');
      const entries = await readdir(npxRoot, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        candidates.push(path.join(npxRoot, entry.name, 'node_modules', '@gltf-transform', 'cli', 'bin', 'cli.js'));
      }
    }
  }

  for (const candidate of candidates) {
    const packageRoot = path.resolve(path.dirname(candidate), '..');
    try {
      const metaPath = path.join(packageRoot, 'package.json');
      if (!existsSync(metaPath)) continue;
      const meta = JSON.parse(await readUtf8File(metaPath, '@gltf-transform/cli package.json')) as {
        name?: string;
        version?: string;
      };
      if (meta.name !== '@gltf-transform/cli') continue;
      if (!hasExplicitEnv && meta.version !== GLTF_TRANSFORM_CLI_VERSION) continue;
      const cliPath = path.join(packageRoot, 'bin', 'cli.js');
      if (!(await isRegularFile(cliPath))) continue;
      return {
        cliPath,
        packageRoot,
        version: meta.version ?? 'unknown',
      };
    } catch {
      // 忽略单个无效候选项
    }
  }

  diagnostics.push(`ktx: 未找到离线 @gltf-transform/cli@${GLTF_TRANSFORM_CLI_VERSION}，已跳过 KTX2 转码。`);
  return null;
}

async function probeKtx(
  environment: NodeJS.ProcessEnv,
  diagnostics: string[],
): Promise<DistAssetKtxToolchainInfo | null> {
  const hasExplicitKtxBin = Object.hasOwn(environment, 'ZENDING_KTX_BIN');
  const ktxBin = hasExplicitKtxBin ? (environment.ZENDING_KTX_BIN?.trim() ?? '') : 'ktx';
  if (!ktxBin) {
    diagnostics.push('ktx: ZENDING_KTX_BIN 为空，已跳过 KTX2 转码。');
    return null;
  }

  let ktxVersion: string;
  try {
    const output = await runProcessWithTimeout(ktxBin, ['--version'], KTX_PROBE_TIMEOUT_MS);
    const combined = `${output.stdout}\n${output.stderr}`;
    const match = /(\d+)\.(\d+)\.(\d+)/.exec(combined);
    if (!match) {
      diagnostics.push('ktx: 无法解析 ktx --version 输出，已跳过 KTX2 转码。');
      return null;
    }
    const major = Number(match[1]);
    const minor = Number(match[2]);
    if (major < 4 || (major === 4 && minor < 3)) {
      diagnostics.push(`ktx: 检测到 KTX-Software ${match[0]}，低于 4.3.0 最低要求，已跳过。`);
      return null;
    }
    ktxVersion = match[0];
  } catch (error) {
    diagnostics.push(`ktx: ktx CLI 不可用（${error instanceof Error ? error.message : String(error)}），已跳过。`);
    return null;
  }

  const cliInfo = await resolveGltfTransformCli(environment, diagnostics);
  if (!cliInfo) return null;

  return {
    ktxBin,
    ktxVersion,
    gltfTransformCliPath: cliInfo.cliPath,
    gltfTransformPackageRoot: cliInfo.packageRoot,
    gltfTransformVersion: cliInfo.version,
  };
}

/** 跨机器零阻塞探测本地内置与外部优化工具链，绝不因缺失外部 CLI 抛错。 */
export async function probeDistAssetToolchain(
  environment: NodeJS.ProcessEnv = process.env,
): Promise<DistAssetToolchainProbeResult> {
  const roots = collectSearchRoots();
  const diagnostics: string[] = [];

  const [draco, meshopt, ktx] = await Promise.all([
    probeDraco(roots),
    probeMeshopt(roots, environment, diagnostics),
    probeKtx(environment, diagnostics),
  ]);

  if (!draco) {
    diagnostics.push('draco: 未找到内置 draco_encoder.wasm 或 draco_decoder_gltf.wasm。');
  }

  return {
    status: {
      meshoptAvailable: meshopt !== null,
      ktxTextureTieringAvailable: ktx !== null,
      dracoAvailable: draco !== null,
    },
    ...(meshopt ? { meshopt } : {}),
    ...(ktx ? { ktx } : {}),
    ...(draco ? { draco } : {}),
    diagnostics,
  };
}

/** 构建用于缓存键的稳定工具链版本指纹；当机器新增外部 CLI 时自动触发重新优化。 */
export function buildToolchainFingerprint(probe: DistAssetToolchainProbeResult): string {
  const meshoptPart = probe.meshopt ? `meshopt:${probe.meshopt.version}` : 'meshopt:off';
  const ktxPart = probe.ktx
    ? `ktx:${probe.ktx.ktxVersion}+gt:${probe.ktx.gltfTransformVersion}`
    : 'ktx:off';
  return `${meshoptPart}|${ktxPart}`;
}

/** 懒加载并缓存受控隔离的 meshopt 编码器 + 双解码器（工具链 0.23 + 产品内置 0.20）。 */
export async function loadMeshoptCodecHandles(
  info: DistAssetMeshoptToolchainInfo,
): Promise<MeshoptCodecHandles> {
  const cacheKey = `${info.toolchainRoot}\0${info.productDecoderPath}`;
  const cached = meshoptHandleCache.get(cacheKey);
  if (cached) return cached;

  const loader = (async (): Promise<MeshoptCodecHandles> => {
    const packageRoot = path.join(info.toolchainRoot, 'node_modules', 'meshoptimizer');
    const toolRequire = createRequire(path.join(packageRoot, 'package.json'));
    const encoderModule = toolRequire(path.join(packageRoot, 'meshopt_encoder.js')) as MeshoptEncoderLike & {
      ready: Promise<void>;
    };
    const toolDecoderModule = toolRequire(path.join(packageRoot, 'meshopt_decoder.js')) as MeshoptDecoderLike & {
      ready: Promise<void>;
    };

    const productSource = await readUtf8File(info.productDecoderPath, '产品内置 meshopt_decoder.js');
    const sandboxModule: { exports: unknown } = { exports: {} };
    const context = vm.createContext({
      module: sandboxModule,
      exports: sandboxModule.exports,
      WebAssembly,
      console,
    });
    new vm.Script(productSource, { filename: info.productDecoderPath }).runInContext(context, {
      timeout: 10_000,
    });
    const productDecoder = sandboxModule.exports as MeshoptDecoderLike & { ready: Promise<void> };

    await Promise.all([encoderModule.ready, toolDecoderModule.ready, productDecoder.ready]);
    if (!encoderModule.supported || !toolDecoderModule.supported || !productDecoder.supported) {
      throw new Error('meshopt 编解码器 WASM 初始化未就绪。');
    }
    return {
      encoder: encoderModule,
      decoders: [
        { name: `meshoptimizer@${info.version}`, decoder: toolDecoderModule },
        { name: 'product-meshoptimizer', decoder: productDecoder },
      ],
    };
  })();

  meshoptHandleCache.set(cacheKey, loader);
  try {
    return await loader;
  } catch (error) {
    meshoptHandleCache.delete(cacheKey);
    throw error;
  }
}

/**
 * 在隔离临时目录中调用 @gltf-transform/cli + ktx 执行 KTX2 分槽转码（color -> ETC1S, data/mixed -> UASTC），
 * 严格跳过红线 R7 命中的光照内嵌图并做独立回读校验。
 */
export async function runKtx2TieringWithCli(
  inputBytes: Buffer,
  ktxInfo: DistAssetKtxToolchainInfo,
  options: { textureTier: 'high' | 'medium' | 'low'; logger?: (message: string) => void },
): Promise<Ktx2TieringExecutionResult> {
  const plan = createDistKtx2Plan(inputBytes, { textureTier: options.textureTier });
  if (plan.skippedLightingCount > 0) {
    options.logger?.(
      `[dist-optimizer] 已按红线 R7 保护跳过 ${plan.skippedLightingCount} 张 GLB 内嵌光照贴图。`,
    );
  }
  if (plan.selected.length === 0) {
    return {
      bytes: inputBytes,
      improved: false,
      reason: plan.skippedLightingCount > 0 ? 'only-protected-lighting-textures' : 'no-eligible-ktx2-textures',
      encodedCount: 0,
      skippedLightingCount: plan.skippedLightingCount,
    };
  }

  const stagingDir = await mkdtemp(path.join(tmpdir(), 'zending-dist-ktx2-'));
  try {
    let stageInputPath = path.join(stagingDir, 'input.glb');
    if (plan.needsAliases) {
      const parsed = parseGlbContainerBytes(inputBytes);
      const aliasedJson = structuredClone(parsed.json);
      const images = aliasedJson.images ?? [];
      for (const entry of [...plan.selected, ...plan.skipped]) {
        if (images[entry.index]) {
          images[entry.index].name = entry.codingName;
          delete images[entry.index].uri;
        }
      }
      await writeFile(stageInputPath, encodeGlbContainerBytes(aliasedJson, parsed.binary));
    } else {
      await writeFile(stageInputPath, inputBytes);
    }

    const steps = [...plan.resizeSteps, ...plan.encodeSteps];
    for (let stepIdx = 0; stepIdx < steps.length; stepIdx += 1) {
      const stepOutputPath = path.join(stagingDir, `step-${stepIdx}.glb`);
      const cliArgs = steps[stepIdx].buildArgs(stageInputPath, stepOutputPath);
      await runProcessWithTimeout(
        process.execPath,
        [ktxInfo.gltfTransformCliPath, ...cliArgs],
        KTX_STEP_TIMEOUT_MS,
      );
      stageInputPath = stepOutputPath;
    }

    let outputBytes: Buffer = await readFile(stageInputPath);
    const parsedOut = parseGlbContainerBytes(outputBytes);

    // 校验绝不引入 KHR_meshopt_compression
    const outExts = new Set([
      ...(parsedOut.json.extensionsUsed ?? []),
      ...(parsedOut.json.extensionsRequired ?? []),
    ]);
    if (outExts.has(FORBIDDEN_MESHOPT_EXTENSION)) {
      throw new Error(`KTX2 CLI 产物意外包含禁止的 ${FORBIDDEN_MESHOPT_EXTENSION}`);
    }

    // 校验所有被跳过的图片（含光照红线内嵌图）字节 100% 保持原样
    const outImagesByName = new Map<string, { index: number; mimeType: string; bytes: Buffer }>();
    for (let idx = 0; idx < (parsedOut.json.images?.length ?? 0); idx += 1) {
      const img = parsedOut.json.images![idx];
      let imgBytes: Buffer = Buffer.alloc(0);
      if (typeof img.bufferView === 'number') {
        const view = parsedOut.json.bufferViews?.[img.bufferView];
        if (view && !view.extensions?.[MESHOPT_EXTENSION]) {
          const offset = view.byteOffset ?? 0;
          const length = view.byteLength ?? 0;
          if (offset >= 0 && length >= 0 && offset + length <= parsedOut.binary.length) {
            imgBytes = parsedOut.binary.subarray(offset, offset + length);
          }
        }
      }
      outImagesByName.set(img.name ?? '', { index: idx, mimeType: img.mimeType ?? '', bytes: imgBytes });
    }

    for (const skippedEntry of plan.skipped) {
      const outEntry = outImagesByName.get(skippedEntry.codingName);
      if (!outEntry || sha256Hex(outEntry.bytes) !== skippedEntry.sha256) {
        throw new Error(`受保护/跳过的纹理在 KTX2 转码期间被意外修改：${skippedEntry.name || skippedEntry.index}`);
      }
    }

    for (const selectedEntry of plan.selected) {
      const outEntry = outImagesByName.get(selectedEntry.codingName);
      if (!outEntry || outEntry.mimeType !== 'image/ktx2') {
        throw new Error(`纹理未成功转码为 image/ktx2：${selectedEntry.name || selectedEntry.index}`);
      }
    }

    if (plan.needsAliases) {
      const restoredJson = structuredClone(parsedOut.json);
      const restoreNameByAlias = new Map(
        [...plan.selected, ...plan.skipped].map((entry) => [entry.codingName, entry.name]),
      );
      for (const img of restoredJson.images ?? []) {
        if (typeof img.name === 'string' && restoreNameByAlias.has(img.name)) {
          const originalName = restoreNameByAlias.get(img.name)!;
          if (originalName) img.name = originalName;
          else delete img.name;
        }
      }
      outputBytes = encodeGlbContainerBytes(restoredJson, parsedOut.binary);
    }

    const improved = outputBytes.length < inputBytes.length;
    return {
      bytes: improved ? outputBytes : inputBytes,
      improved,
      reason: improved ? 'ktx2-tiered-encoded' : 'ktx2-not-smaller',
      encodedCount: improved ? plan.selected.length : 0,
      skippedLightingCount: plan.skippedLightingCount,
    };
  } finally {
    await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
