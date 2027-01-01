/**
 * GIS + Blender 1:1 真实地理环境建模主服务（Electron 主进程）。
 *
 * 完整编排 gis-blender-1to1-modeling 七步闭环工作流：
 * - Step 1: 锁定唯一局部 ENU 原点，写 `gis/processed/site_origin.json`；
 * - Step 2: 多源 GIS 矢量（场景 GeoJSON / OSM Overpass）与高分正射卫星底图采集拼接；
 * - Step 3: 确定性脏数据清洗与防穿模树木排除掩膜，生成 `gis/processed/<slug>_model_for_blender.json`；
 * - Step 4–6: 展开受控脚本到标准工作区，调用无头 Blender 4+/5.2+ 生成贴图、合批建模、
 *             保存打包 `.blend`、导出 Y-up `.glb`（白天/蓝调夜景）并渲染 `top_ortho.png`；
 * - Step 6b: 执行 `top_ortho.png` vs `ground_base_z19.png` 零位移相关系数校核（dx=0, dy=0 px）；
 * - Step 7: 支持 360° 无缝环绕与低空 FPV 穿梭航拍视频（含 14 向净空 `--dry-check` 与 `ffmpeg` 压制）。
 */

import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  computeGisEnvironmentModelYawRadians,
  createDefaultGisBlenderDroneVideoConfig,
  normalizeGisBlenderDroneVideoConfig,
  normalizeGisBlenderModelingConfig,
  type GisBlenderDroneVideoRequest,
  type GisBlenderDroneVideoResult,
  type GisBlenderElevationSummary,
  type GisBlenderFpvDryCheckResult,
  type GisBlenderModelingConfig,
  type GisBlenderModelingProgress,
  type GisBlenderModelingRunResult,
  type GisBlenderOrthoCheckResult,
  type GisBlenderPreviewFeedResult,
  type GisBlenderSceneVectorInput,
  type GisBlenderToolchainStatus,
} from '../shared/gisBlenderModelingContract.ts';
import {
  composeContactSheetRgba,
  computeOrthoZeroShiftCorrelation,
  decodeBasicPngToRgba,
  encodeRgbaToRgbPng,
  renderEnuAuditGridPng,
  type RawRgbaImage,
} from '../shared/gisBlenderOrthoImage.ts';
import {
  buildGisBlenderPreviewGeometry,
  buildGisBlenderSiteFeed,
  computeWgs84BBoxForRadius,
} from '../shared/gisBlenderSiteFeedBuilder.ts';
import { readUtf8File } from '../shared/strictUtf8.js';
import {
  decodeImageWithElectronNative,
  estimateImageryTileCount,
  fetchAndStitchGroundOrthoImage,
  fetchOsmOverpassData,
  fetchSrtmElevationBaseline,
} from './gisBlenderTileFetcher.ts';
import type { LightingBakeEngineConfigurationService } from './lightingBakeEngineConfiguration.ts';
import { getSharedLightingBakeEngineConfigurationService } from './lightingBakeService.js';
import { importGisBlenderEnvironmentPackageIntoProject } from './projectAssetStore.js';

const GIS_MODELING_SCRIPT_FILES = [
  'coord_transform.py',
  'mesh_builder_lib.py',
  'texgen_procedural.py',
  'build_gis_environment.py',
  'inspect_render.py',
  'render_drone_video.py',
  'fetch_overture_template.py',
] as const;

function resolveBundledScriptsDir(): string {
  return fileURLToPath(new URL('../gis-modeling/', import.meta.url));
}

function isVersionAtLeast(version: string | undefined, majorMin: number, minorMin: number): boolean {
  if (!version) return false;
  const parts = version.split('.').map((n) => Number.parseInt(n, 10));
  if (!Number.isFinite(parts[0])) return false;
  if (parts[0] > majorMin) return true;
  if (parts[0] < majorMin) return false;
  return (parts[1] ?? 0) >= minorMin;
}

function probeCommandLine(
  cmd: string,
  args: string[],
  timeoutMs = 8000,
  signal?: AbortSignal,
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve({ ok: false, stdout: '', stderr: 'aborted' });
      return;
    }
    let stdout = '';
    let stderr = '';
    let settled = false;
    let child: ReturnType<typeof spawn> | null = null;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve({ ok, stdout, stderr });
    };
    const onAbort = () => {
      child?.kill();
      stderr += '\naborted';
      finish(false);
    };
    try {
      child = spawn(cmd, args, { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch {
      finish(false);
      return;
    }
    const timer = setTimeout(() => {
      child?.kill();
      finish(false);
    }, timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout?.on('data', (chunk) => {
      if (stdout.length < 8192) stdout += String(chunk);
    });
    child.stderr?.on('data', (chunk) => {
      if (stderr.length < 8192) stderr += String(chunk);
    });
    child.on('error', () => finish(false));
    child.on('close', (code) => finish(code === 0));
  });
}

/** 检测本机 Blender（复用全进程共享光照烘焙引擎配置单例）、系统 Python 及其 GIS 包、ffmpeg 工具链状态。 */
export async function inspectGisBlenderToolchain(
  userDataDirectory: string,
  engineConfiguration?: LightingBakeEngineConfigurationService,
): Promise<GisBlenderToolchainStatus> {
  const engineConfigService =
    engineConfiguration ?? getSharedLightingBakeEngineConfigurationService(userDataDirectory);

  const pyProbeCode = [
    'import json, sys',
    'mods = {}',
    'for k, m in (("pillow","PIL"),("numpy","numpy"),("scipy","scipy"),("shapely","shapely"),("duckdb","duckdb")):',
    '  try: __import__(m); mods[k] = True',
    '  except Exception: mods[k] = False',
    'print(json.dumps({"exe": sys.executable, "ver": sys.version.split()[0], "mods": mods}))',
  ].join('\n');

  const probeSystemPython = async () => {
    const candidates: Array<[string, string[]]> = [
      ['python', ['-I', '-X', 'utf8', '-c', pyProbeCode]],
      ['python3', ['-I', '-X', 'utf8', '-c', pyProbeCode]],
      ['py', ['-3', '-I', '-X', 'utf8', '-c', pyProbeCode]],
    ];
    for (const [cmd, args] of candidates) {
      const res = await probeCommandLine(cmd, args, 8000);
      if (res.ok && res.stdout.trim().startsWith('{')) return res;
    }
    return { ok: false, stdout: '', stderr: '' };
  };

  const [engineCfg, pyProbe, ffmpegProbe] = await Promise.all([
    engineConfigService.getConfiguration(),
    probeSystemPython(),
    probeCommandLine('ffmpeg', ['-version'], 6000),
  ]);

  let pythonStatus: GisBlenderToolchainStatus['python'] = {
    available: false,
    packages: { pillow: false, numpy: false, scipy: false, shapely: false, duckdb: false },
  };
  if (pyProbe.ok) {
    try {
      const parsed = JSON.parse(pyProbe.stdout.trim()) as {
        exe?: string;
        ver?: string;
        mods?: Record<string, boolean>;
      };
      pythonStatus = {
        available: true,
        path: parsed.exe,
        version: parsed.ver,
        packages: {
          pillow: Boolean(parsed.mods?.pillow),
          numpy: Boolean(parsed.mods?.numpy),
          scipy: Boolean(parsed.mods?.scipy),
          shapely: Boolean(parsed.mods?.shapely),
          duckdb: Boolean(parsed.mods?.duckdb),
        },
      };
    } catch {
      pythonStatus.available = true;
    }
  }

  let ffmpegVersion: string | undefined;
  if (ffmpegProbe.ok) {
    const match = /ffmpeg version ([^\s]+)/i.exec(ffmpegProbe.stdout);
    ffmpegVersion = match?.[1];
  }

  const eng = engineCfg.engine;
  return {
    blender: {
      available: eng.available,
      path: eng.path,
      version: eng.version,
      meetsRecommended52: isVersionAtLeast(eng.version, 5, 2),
      message: eng.message,
    },
    python: pythonStatus,
    ffmpeg: {
      available: ffmpegProbe.ok,
      path: ffmpegProbe.ok ? 'ffmpeg' : undefined,
      version: ffmpegVersion,
    },
  };
}

/**
 * 严格按 gis-blender-1to1-modeling 技能第 1 节目录约定初始化标准项目工作区，
 * 并展开全部受控脚本（Blender 外部进程不从 asar 读取）。
 */
export async function scaffoldGisModelingWorkspace(options: {
  workspaceDir: string;
  config: GisBlenderModelingConfig;
  scriptsSourceDir?: string;
}): Promise<{
  workspaceDir: string;
  blenderDir: string;
  deliverablesDir: string;
  rendersDir: string;
  gisScriptsDir: string;
  gisProcessedDir: string;
  gisRawDir: string;
}> {
  const { workspaceDir, config } = options;
  const blenderDir = path.join(workspaceDir, 'blender');
  const texDir = path.join(blenderDir, 'tex');
  const deliverablesDir = path.join(workspaceDir, 'deliverables');
  const rendersDir = path.join(workspaceDir, 'renders');
  const rendersNightDir = path.join(rendersDir, 'night');
  const gisRawDir = path.join(workspaceDir, 'gis', 'raw');
  const gisScriptsDir = path.join(workspaceDir, 'gis', 'scripts');
  const gisProcessedDir = path.join(workspaceDir, 'gis', 'processed');

  await Promise.all([
    fs.mkdir(texDir, { recursive: true }),
    fs.mkdir(deliverablesDir, { recursive: true }),
    fs.mkdir(rendersNightDir, { recursive: true }),
    fs.mkdir(gisRawDir, { recursive: true }),
    fs.mkdir(gisScriptsDir, { recursive: true }),
    fs.mkdir(gisProcessedDir, { recursive: true }),
  ]);

  const srcDir = options.scriptsSourceDir ?? resolveBundledScriptsDir();
  const blenderScripts = new Set([
    'mesh_builder_lib.py',
    'texgen_procedural.py',
    'build_gis_environment.py',
    'render_drone_video.py',
  ]);
  const gisScripts = new Set(['coord_transform.py', 'inspect_render.py', 'fetch_overture_template.py']);

  for (const name of GIS_MODELING_SCRIPT_FILES) {
    const srcPath = path.join(srcDir, name);
    const exists = await fs.stat(srcPath).then((s) => s.isFile()).catch(() => false);
    if (!exists) continue;
    if (blenderScripts.has(name)) {
      await fs.copyFile(srcPath, path.join(blenderDir, name));
    }
    if (gisScripts.has(name)) {
      await fs.copyFile(srcPath, path.join(gisScriptsDir, name));
    }
  }

  const defaultOrbitCfg = createDefaultGisBlenderDroneVideoConfig();
  const defaultFpvCfg = { ...defaultOrbitCfg, mode: 'fpv-flythrough' as const };
  await Promise.all([
    fs.writeFile(
      path.join(deliverablesDir, 'drone_orbit_config.json'),
      `${JSON.stringify(defaultOrbitCfg, null, 2)}\n`,
      'utf8',
    ),
    fs.writeFile(
      path.join(deliverablesDir, 'drone_fpv_config.json'),
      `${JSON.stringify(defaultFpvCfg, null, 2)}\n`,
      'utf8',
    ),
  ]);

  const slug = config.slug;
  const readmeContent = [
    `# ${config.siteName} (${slug}) — GIS + Blender 1:1 真实地理建模工作区`,
    '',
    '本目录由 **ZENDING 3D EDITOR** 依据 `gis-blender-1to1-modeling` 技能规范自动生成，所有几何均由确定性脚本从局部 ENU 米制 Feed 一键构建。',
    '',
    '## 目录结构',
    '- `gis/processed/site_origin.json` — 唯一 WGS-84 局部 ENU 原点元数据（`1 Blender unit = 1 m`）',
    `- \`gis/processed/${slug}_model_for_blender.json\` — 清洗后的统一地理数据 Feed`,
    '- `gis/scripts/` — 坐标投影器、Overture STAC 检索模板与正射零位移校核脚本',
    '- `blender/` — 无头建模主脚本、合批网格库、程序化昼夜贴图生成器、航拍视频脚本与 `.blend` 工程',
    '- `deliverables/` — 导出自包含 1:1 米制 `.glb`、蓝调夜景 `_night.glb`、航拍配置、统计清单与构建日志',
    '- `renders/` — `top_ortho.png` 正射校核图、多视角透视效果图与拼图看板',
    '',
    '## 一键命令行复现',
    '```bash',
    `# 1. 无头重新生成白天模型与正射校核图`,
    `blender -b --factory-startup --disable-autoexec --python blender/build_gis_environment.py -- --feed gis/processed/${slug}_model_for_blender.json --workspace .`,
    '',
    `# 2. 无头生成蓝调时刻夜景模型与效果图`,
    `blender -b --factory-startup --disable-autoexec --python blender/build_gis_environment.py -- --feed gis/processed/${slug}_model_for_blender.json --workspace . --night`,
    '',
    `# 3. 验证 top_ortho.png 正射零位移相关系数 (dx=0, dy=0 px)`,
    `python -I -X utf8 gis/scripts/inspect_render.py ortho renders/top_ortho.png blender/tex/ground_base_z19.json`,
    '',
    `# 4. 360° 俯瞰环绕航拍与低空 FPV 14 向净空碰撞预检`,
    `blender -b --factory-startup --disable-autoexec --python blender/render_drone_video.py -- --blend blender/${slug}.blend --config deliverables/drone_orbit_config.json --frames-dir renders/frames_orbit --resume`,
    `blender -b --factory-startup --disable-autoexec --python blender/render_drone_video.py -- --blend blender/${slug}.blend --config deliverables/drone_fpv_config.json --frames-dir renders/frames_fpv --dry-check`,
    '```',
    '',
  ].join('\n');
  await fs.writeFile(path.join(workspaceDir, 'README.md'), readmeContent, 'utf8');

  return {
    workspaceDir,
    blenderDir,
    deliverablesDir,
    rendersDir,
    gisScriptsDir,
    gisProcessedDir,
    gisRawDir,
  };
}

function runPythonScriptWithAbort(options: {
  pythonExecutable: string;
  scriptPath: string;
  args: string[];
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    if (options.signal?.aborted) {
      resolve({ ok: false, stdout: '', stderr: 'aborted' });
      return;
    }
    let stdout = '';
    let stderr = '';
    let settled = false;
    let child: ReturnType<typeof spawn>;

    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      resolve({ ok, stdout, stderr });
    };
    const onAbort = () => {
      child?.kill();
      finish(false);
    };

    try {
      child = spawn(options.pythonExecutable, ['-I', '-X', 'utf8', options.scriptPath, ...options.args], {
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      stderr = err instanceof Error ? err.message : String(err);
      finish(false);
      return;
    }
    const timer = setTimeout(() => {
      child.kill();
      stderr += '\nOverture query timed out';
      finish(false);
    }, options.timeoutMs ?? 90_000);
    options.signal?.addEventListener('abort', onAbort, { once: true });

    child.stdout?.on('data', (chunk) => {
      if (stdout.length < 16_384) stdout += String(chunk);
    });
    child.stderr?.on('data', (chunk) => {
      if (stderr.length < 16_384) stderr += String(chunk);
    });
    child.on('error', (err) => {
      stderr = err.message;
      finish(false);
    });
    child.on('close', (code) => finish(code === 0));
  });
}

/**
 * Step 2 Overture Maps STAC 建筑与水体自动拉取（当用户开启且本机 Python 具备 duckdb 时启用）。
 * 输出 GeoJSON 至 `gis/raw/overture_*.geojson` 并回传供 Site Feed 构建引擎零依赖消费。
 */
async function fetchOvertureGeoJsonWithDuckDb(options: {
  config: GisBlenderModelingConfig;
  toolchain: GisBlenderToolchainStatus;
  scriptPath: string;
  outDir: string;
  signal?: AbortSignal;
}): Promise<{ inputs: GisBlenderSceneVectorInput[]; warnings: string[] }> {
  const { config, toolchain, scriptPath, outDir, signal } = options;
  const warnings: string[] = [];
  if (!config.enableOvertureMaps) {
    return { inputs: [], warnings };
  }
  if (!toolchain.python.available || !toolchain.python.path || !toolchain.python.packages.duckdb) {
    warnings.push(
      '已勾选 Overture Maps 采集，但本机系统 Python 未安装 duckdb（可运行 pip install duckdb），已跳过在线 Overture 拉取（仍可导入本地 Overture GeoJSON 或使用 OSM）。',
    );
    return { inputs: [], warnings };
  }

  const bbox = computeWgs84BBoxForRadius(config.anchor, config.radiusMeters + config.osmPaddingMeters);
  await fs.mkdir(outDir, { recursive: true });
  const inputs: GisBlenderSceneVectorInput[] = [];

  for (const ovtType of ['building', 'water'] as const) {
    if (signal?.aborted) throw new Error('GIS 建模采集已取消。');
    const outFile = path.join(outDir, `overture_${ovtType}.geojson`);
    const res = await runPythonScriptWithAbort({
      pythonExecutable: toolchain.python.path,
      scriptPath,
      args: [
        bbox.west.toFixed(6),
        bbox.south.toFixed(6),
        bbox.east.toFixed(6),
        bbox.north.toFixed(6),
        outFile,
        ovtType,
        '--format',
        'geojson',
      ],
      signal,
      timeoutMs: 90_000,
    });
    if (!res.ok) {
      warnings.push(
        `Overture Maps ${ovtType} 分片拉取失败（${(res.stderr || res.stdout).trim().split(/\r?\n/).slice(-1)[0] || '请检查网络与 DuckDB spatial 扩展'}），已回退其余矢量源。`,
      );
      continue;
    }
    const text = await readUtf8File(outFile, `Overture ${ovtType} GeoJSON`).catch(() => '');
    if (text.trim().length > 20) {
      inputs.push({
        id: `overture_${ovtType}`,
        name: `Overture Maps (${ovtType})`,
        crs: 'WGS84',
        geoJsonText: text,
      });
    }
  }
  return { inputs, warnings };
}

/** 仅执行 Step 1–3 数据采集、可选 Overture STAC / SRTM 高程基线评估、清洗与 2D 几何预览（不启动 Blender）。 */
export async function previewGisBlenderSiteFeed(
  rawConfig: unknown,
  options: {
    signal?: AbortSignal;
    userDataDirectory?: string;
    engineConfiguration?: LightingBakeEngineConfigurationService;
  } = {},
): Promise<GisBlenderPreviewFeedResult> {
  const config = normalizeGisBlenderModelingConfig(rawConfig);
  const warnings: string[] = [];

  const [osmRes, elevRes] = await Promise.all([
    config.sourceMode === 'osm-overpass' || config.sourceMode === 'hybrid'
      ? fetchOsmOverpassData(config, { signal: options.signal, timeoutMs: 25_000 })
      : Promise.resolve({ data: null, warnings: [] as string[] }),
    config.enableSrtmElevationCheck !== false && config.sourceMode !== 'scene-vectors'
      ? fetchSrtmElevationBaseline(config, { signal: options.signal, timeoutMs: 10_000 })
      : Promise.resolve({ elevation: null as GisBlenderElevationSummary | null, warnings: [] as string[] }),
  ]);

  let overtureInputs: GisBlenderSceneVectorInput[] = [];
  if (config.enableOvertureMaps) {
    if (config.sourceMode === 'scene-vectors') {
      warnings.push('当前为纯离线模式（仅消费本地/场景 GeoJSON），已跳过在线 Overture Maps STAC 检索。');
    } else if (options.userDataDirectory) {
      const toolchain = await inspectGisBlenderToolchain(
        options.userDataDirectory,
        options.engineConfiguration,
      );
      const tmpOvtDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gis-blender-ovt-preview-'));
      try {
        const ovtRes = await fetchOvertureGeoJsonWithDuckDb({
          config,
          toolchain,
          scriptPath: path.join(resolveBundledScriptsDir(), 'fetch_overture_template.py'),
          outDir: tmpOvtDir,
          signal: options.signal,
        });
        overtureInputs = ovtRes.inputs;
        warnings.push(...ovtRes.warnings);
      } finally {
        await fs.rm(tmpOvtDir, { recursive: true, force: true }).catch(() => undefined);
      }
    }
  }

  const osmData = osmRes.data;
  warnings.push(...osmRes.warnings, ...elevRes.warnings);

  const built = buildGisBlenderSiteFeed({
    config,
    osmResponse: osmData,
    overtureGeoJsonInputs: overtureInputs,
    groundOrthoMeta: null,
    elevationBaseline: elevRes.elevation,
  });
  warnings.push(...built.warnings);

  const sampleBuildings = built.feed.buildings.slice(0, 12).map((b) => ({
    name: b.name || b.id,
    category: b.category,
    heightMeters: b.height_m,
    areaM2: b.area_m2,
  }));

  return {
    slug: config.slug,
    origin: built.feed.origin,
    stats: built.feed.stats,
    warnings,
    estimatedImageryTileCount: estimateImageryTileCount(config),
    elevation: elevRes.elevation,
    previewGeometry: buildGisBlenderPreviewGeometry(built.feed),
    feedPreview: {
      boundsEnu: built.feed.bounds_enu,
      sampleBuildings,
    },
  };
}

async function decodeImageFile(filePath: string): Promise<RawRgbaImage | null> {
  const bytes = await fs.readFile(filePath);
  const nativeDecoded = decodeImageWithElectronNative(bytes);
  if (nativeDecoded) return nativeDecoded;
  try {
    return decodeBasicPngToRgba(bytes);
  } catch {
    return null;
  }
}

/** 对已生成的 `top_ortho.png` 与 `ground_base_z19.json` 执行正射零位移量化校核。 */
export async function runGisOrthoZeroShiftCheck(options: {
  renderPath: string;
  groundMetaPath: string;
}): Promise<GisBlenderOrthoCheckResult> {
  const metaText = await readUtf8File(options.groundMetaPath, '正射底图边界元文件');
  const meta = JSON.parse(metaText) as {
    image_file?: string;
    x0: number;
    x1: number;
    y0: number;
    y1: number;
  };
  const refPath = meta.image_file
    ? path.join(path.dirname(options.groundMetaPath), meta.image_file)
    : options.groundMetaPath.replace(/\.json$/i, '.png');

  const [renderImg, refImg] = await Promise.all([
    decodeImageFile(options.renderPath),
    decodeImageFile(refPath),
  ]);
  if (!renderImg || !refImg) {
    return {
      checked: false,
      passed: false,
      reason: '无法解码正射渲染图或参考底图文件。',
      renderPath: options.renderPath,
      referencePath: refPath,
      zeroShiftCorr: 0,
      bestCorr: 0,
      bestDxPx: 0,
      bestDyPx: 0,
      metersPerPx: 0,
      meanAbsLumDiff: 0,
    };
  }
  return computeOrthoZeroShiftCorrelation({
    renderImage: renderImg,
    referenceImage: refImg,
    boundsEnu: { x0: meta.x0, x1: meta.x1, y0: meta.y0, y1: meta.y1 },
    renderPath: options.renderPath,
    referencePath: refPath,
  });
}

async function buildContactSheetFile(
  imagePaths: readonly string[],
  outputPath: string,
  cols: number,
): Promise<string | null> {
  if (imagePaths.length === 0) return null;
  const decoded: RawRgbaImage[] = [];
  for (const imgPath of imagePaths) {
    const img = await decodeImageFile(imgPath).catch(() => null);
    if (img) decoded.push(img);
  }
  const sheet = composeContactSheetRgba(decoded, { cols, tileWidth: 360, tileHeight: 202, gapPx: 6 });
  if (!sheet) return null;
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await fs.writeFile(outputPath, encodeRgbaToRgbPng(sheet));
  return outputPath;
}

function runHeadlessBlenderProcess(options: {
  enginePath: string;
  scriptPath: string;
  scriptArgs: string[];
  cwd: string;
  logFilePath: string;
  signal: AbortSignal;
  isProjectCurrent?: () => boolean;
  timeoutMs?: number;
  acceptedExitCodes?: readonly number[];
  onLine?: (line: string) => void;
}): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    if (options.signal.aborted) {
      reject(new Error('Blender GIS 建模任务已取消。'));
      return;
    }
    if (options.isProjectCurrent && !options.isProjectCurrent()) {
      reject(new Error('当前工程已切换，已停止 GIS Blender 进程。'));
      return;
    }
    const args = [
      '--background',
      '--factory-startup',
      '--disable-autoexec',
      '--python-exit-code',
      '1',
      '--python',
      options.scriptPath,
      '--',
      ...options.scriptArgs,
    ];
    const child = spawn(options.enginePath, args, {
      cwd: options.cwd,
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
    });

    let stdout = '';
    let stderr = '';
    let lineBuf = '';
    let settled = false;
    let forceKillTimer: ReturnType<typeof setTimeout> | undefined;

    const cleanup = () => {
      clearTimeout(timer);
      clearInterval(projectWatchTimer);
      if (forceKillTimer) clearTimeout(forceKillTimer);
      options.signal.removeEventListener('abort', onAbort);
    };

    const killChild = () => {
      try {
        child.kill('SIGTERM');
      } catch {
        child.kill();
      }
      forceKillTimer = setTimeout(() => {
        if (!settled) {
          try {
            child.kill('SIGKILL');
          } catch {
            // 忽略已退出进程
          }
        }
      }, 3000);
    };

    const finish = (err: Error | null, code = 1) => {
      if (settled) return;
      settled = true;
      cleanup();
      void fs
        .writeFile(
          options.logFilePath,
          `=== STDOUT ===\n${stdout}\n=== STDERR ===\n${stderr}\n`,
          'utf8',
        )
        .catch(() => undefined)
        .finally(() => {
          if (err) reject(err);
          else resolve({ exitCode: code, stdout, stderr });
        });
    };

    const onAbort = () => {
      killChild();
      finish(new Error('Blender GIS 建模任务已取消。'));
    };

    const projectWatchTimer = setInterval(() => {
      if (options.isProjectCurrent && !options.isProjectCurrent()) {
        killChild();
        finish(new Error('当前工程已切换，已停止 GIS Blender 进程。'));
      }
    }, 1000);

    const timer = setTimeout(() => {
      killChild();
      finish(new Error('Blender 无头建模进程超时。'));
    }, options.timeoutMs ?? 600_000);

    options.signal.addEventListener('abort', onAbort, { once: true });

    child.stdout?.on('data', (chunk) => {
      const text = String(chunk);
      if (stdout.length < 256 * 1024) stdout += text;
      lineBuf += text;
      const parts = lineBuf.split(/\r?\n/);
      lineBuf = parts.pop() ?? '';
      for (const line of parts) options.onLine?.(line);
    });
    child.stderr?.on('data', (chunk) => {
      if (stderr.length < 128 * 1024) stderr += String(chunk);
    });
    child.on('error', (error) => {
      finish(new Error(`无法启动 Blender：${error.message}`));
    });
    child.on('close', (code) => {
      if (lineBuf.trim()) options.onLine?.(lineBuf);
      const allowed = options.acceptedExitCodes ?? [0];
      if (code !== null && allowed.includes(code)) {
        finish(null, code);
      } else {
        const tail = (stderr || stdout).trim().split(/\r?\n/).slice(-8).join('\n');
        finish(new Error(`Blender 无头建模退出码 ${code ?? 'unknown'}：${tail || '请查看 build_log.txt'}`));
      }
    });
  });
}

export type RunGisBlenderModelingJobOptions = {
  jobId: string;
  rawConfig: unknown;
  projectRoot: string;
  userDataDirectory: string;
  signal: AbortSignal;
  isProjectCurrent: () => boolean;
  onProgress: (progress: GisBlenderModelingProgress) => void;
  /** 若为 true，仅完成 Step 1–3 数据采集、清洗与标准工程目录脚手架，不调用 Blender。 */
  scaffoldOnly?: boolean;
  /** 可选注入共享 Blender 引擎配置单例（默认按 userDataDirectory 获取全进程单例）。 */
  engineConfiguration?: LightingBakeEngineConfigurationService;
};

/** 运行完整 GIS + Blender 1:1 真实地理环境建模任务。 */
export async function runGisBlenderModelingJob(
  options: RunGisBlenderModelingJobOptions,
): Promise<GisBlenderModelingRunResult> {
  const { jobId, projectRoot, userDataDirectory, signal, isProjectCurrent, onProgress } = options;
  const config = normalizeGisBlenderModelingConfig(rawConfigOrDefault(options.rawConfig));
  const warnings: string[] = [];
  const engineConfigService =
    options.engineConfiguration ?? getSharedLightingBakeEngineConfigurationService(userDataDirectory);

  const emit = (phase: GisBlenderModelingProgress['phase'], progress: number, message: string, detail?: string) => {
    onProgress({ jobId, phase, progress: Math.max(0, Math.min(1, progress)), message, ...(detail ? { detail } : {}) });
  };

  const assertActive = () => {
    if (signal.aborted) throw new Error('GIS + Blender 1:1 环境建模任务已取消。');
    if (!isProjectCurrent()) throw new Error('当前工程已切换，原 GIS 建模任务已停止。');
  };

  emit('preflight', 0.03, '正在检查工作区与 Blender 工具链…');
  const toolchain = await inspectGisBlenderToolchain(userDataDirectory, engineConfigService);
  assertActive();

  const workspaceDir = path.join(projectRoot, '.babylon-editor', 'gis-modeling', config.slug);
  const dirs = await scaffoldGisModelingWorkspace({ workspaceDir, config });
  assertActive();

  // Step 1: 锁定唯一局部 ENU 原点
  emit('origin', 0.08, `正在锁定唯一 ENU 原点 (${config.anchor.latitude.toFixed(6)}, ${config.anchor.longitude.toFixed(6)})…`);
  let osmData = null;
  let overtureInputs: GisBlenderSceneVectorInput[] = [];
  let elevationBaseline: GisBlenderElevationSummary | null = null;

  // Step 2a: 采集 OSM 矢量 + 可选 Overture Maps (DuckDB) + OpenTopoData SRTM 30m 9×9 高程基线
  if (config.sourceMode === 'osm-overpass' || config.sourceMode === 'hybrid') {
    emit('fetch-gis', 0.14, '正在拉取目标范围 OSM 建筑/道路/水系矢量与 SRTM 30m 高程基线…');
    const [osmRes, srtmRes] = await Promise.all([
      fetchOsmOverpassData(config, {
        signal,
        cacheFilePath: path.join(dirs.gisRawDir, 'osm_overpass.json'),
      }),
      config.enableSrtmElevationCheck !== false
        ? fetchSrtmElevationBaseline(config, { signal, timeoutMs: 10_000 })
        : Promise.resolve({ elevation: null as GisBlenderElevationSummary | null, warnings: [] as string[] }),
    ]);
    osmData = osmRes.data;
    elevationBaseline = srtmRes.elevation;
    warnings.push(...osmRes.warnings, ...srtmRes.warnings);
    assertActive();
  }

  if (config.enableOvertureMaps) {
    if (config.sourceMode === 'scene-vectors') {
      warnings.push('当前为纯离线模式（仅消费本地/场景 GeoJSON），已跳过在线 Overture Maps STAC 检索。');
    } else {
      emit('fetch-gis', 0.19, '正在通过 DuckDB 查询 Overture Maps STAC 建筑与水体分片…');
      const ovtRes = await fetchOvertureGeoJsonWithDuckDb({
        config,
        toolchain,
        scriptPath: path.join(dirs.gisScriptsDir, 'fetch_overture_template.py'),
        outDir: dirs.gisRawDir,
        signal,
      });
      overtureInputs = ovtRes.inputs;
      warnings.push(...ovtRes.warnings);
      assertActive();
    }
  }

  if (elevationBaseline) {
    await fs.writeFile(
      path.join(dirs.gisProcessedDir, 'srtm_elevation_9x9.json'),
      `${JSON.stringify(elevationBaseline, null, 2)}\n`,
      'utf8',
    );
  }

  // Step 2b: 采集并拼接高分正射卫星底图
  let groundOrthoMeta = null;
  let groundImagePath: string | null = null;
  let groundMetaPath: string | null = null;
  if (config.imageryProvider !== 'none') {
    emit('fetch-imagery', 0.22, `正在并发采集正射底图（${config.imageryProvider} z${config.imageryZoom}）…`);
    const imgRes = await fetchAndStitchGroundOrthoImage({
      config,
      workspaceDir,
      signal,
      onProgress: (done, total) => {
        const p = 0.22 + (done / Math.max(1, total)) * 0.16;
        emit('fetch-imagery', p, `正射瓦片拼接中 (${done}/${total})…`);
      },
    });
    groundOrthoMeta = imgRes.meta;
    groundImagePath = imgRes.imagePath;
    groundMetaPath = imgRes.metaPath;
    warnings.push(...imgRes.warnings);
    assertActive();
  }

  // Step 3: 确定性脏数据清洗、防穿模树木掩膜与 ENU 50m/100m 测绘审计图生成
  emit('clean-feed', 0.42, '正在执行幽灵框剔除、碎片去重、防穿模树木掩膜与 ENU 网格审计图构建…');
  const feedBuilt = buildGisBlenderSiteFeed({
    config,
    osmResponse: osmData,
    overtureGeoJsonInputs: overtureInputs,
    groundOrthoMeta,
    elevationBaseline,
  });
  warnings.push(...feedBuilt.warnings);

  const originPath = path.join(dirs.gisProcessedDir, 'site_origin.json');
  const feedPath = path.join(dirs.gisProcessedDir, `${config.slug}_model_for_blender.json`);
  const auditGridPath = path.join(dirs.gisProcessedDir, 'audit_feed_complete.png');
  await fs.writeFile(originPath, `${JSON.stringify(feedBuilt.feed.origin, null, 2)}\n`, 'utf8');
  await fs.writeFile(feedPath, `${JSON.stringify(feedBuilt.feed, null, 2)}\n`, 'utf8');

  let writtenAuditGridPath: string | null = null;
  try {
    const decodedGround = groundImagePath ? await decodeImageFile(groundImagePath).catch(() => null) : null;
    const auditPng = renderEnuAuditGridPng({
      feed: feedBuilt.feed,
      excludeBoxes: config.excludeBoxes,
      groundImage: decodedGround,
      widthPx: 960,
    });
    await fs.writeFile(auditGridPath, auditPng);
    writtenAuditGridPath = auditGridPath;
  } catch {
    // 审计图生成失败不阻断建模主流程，保持 writtenAuditGridPath 为 null
  }
  assertActive();

  const previewGeometry = buildGisBlenderPreviewGeometry(feedBuilt.feed);
  const environmentYawRadians = computeGisEnvironmentModelYawRadians(config.anchor.northYawDegrees);
  const reproCommands = {
    blenderDay: `blender -b --factory-startup --disable-autoexec --python blender/build_gis_environment.py -- --feed gis/processed/${config.slug}_model_for_blender.json --workspace .`,
    blenderNight: `blender -b --factory-startup --disable-autoexec --python blender/build_gis_environment.py -- --feed gis/processed/${config.slug}_model_for_blender.json --workspace . --night`,
    orthoCheck: 'python -I -X utf8 gis/scripts/inspect_render.py ortho renders/top_ortho.png blender/tex/ground_base_z19.json',
    orbitVideo: `blender -b --factory-startup --disable-autoexec --python blender/render_drone_video.py -- --blend blender/${config.slug}.blend --config deliverables/drone_orbit_config.json --frames-dir renders/frames_orbit --resume`,
    fpvDryCheck: `blender -b --factory-startup --disable-autoexec --python blender/render_drone_video.py -- --blend blender/${config.slug}.blend --config deliverables/drone_fpv_config.json --frames-dir renders/frames_fpv --dry-check`,
  };

  if (options.scaffoldOnly) {
    emit('complete', 1, '标准技能工作区、ENU 网格审计图与清洗后的 Site Feed 已准备完成。');
    return {
      jobId,
      slug: config.slug,
      siteName: config.siteName,
      workspaceDir,
      originPath,
      feedPath,
      auditGridPath: writtenAuditGridPath,
      groundMetaPath,
      groundImagePath,
      elevation: elevationBaseline,
      previewGeometry,
      blendPath: null,
      blendNightPath: null,
      glbDayPath: null,
      glbNightPath: null,
      topOrthoPath: null,
      contactSheetPath: null,
      renderPaths: [],
      orthoCheck: null,
      feedStats: feedBuilt.feed.stats,
      buildStats: null,
      warnings,
      environmentYawRadians,
      importedEnvironmentAsset: null,
      reproCommands,
    };
  }

  // Step 4–6: 通过共享 Blender 引擎单例持有并发租约（与光照烘焙配置保存严格互斥）
  let blenderResultPayload: Record<
    string,
    {
      blendPath?: string;
      glbPath?: string;
      topOrthoPath?: string;
      renderPaths?: string[];
      objectCount?: number;
      vertexCount?: number;
      faceCount?: number;
      buildSeconds?: number;
      blenderVersion?: string;
    }
  > = {};

  await engineConfigService.withBakeJob(async () => {
    assertActive();
    const liveEngine = (await engineConfigService.getConfiguration()).engine;
    if (!liveEngine.available || !liveEngine.path) {
      throw new Error(
        liveEngine.message
          ?? '未找到可用的 Blender 4+（推荐 5.2+）。请点击「配置本机 Blender 引擎」指定 blender.exe，或先点击「仅导出技能项目工作区」。',
      );
    }
    if (!isVersionAtLeast(liveEngine.version, 5, 2)) {
      warnings.push(
        `当前检测到 Blender ${liveEngine.version ?? '未知'}（技能包推荐 5.2+），已自动启用 Blender 4.x 兼容合成器与着色器路径。`,
      );
    }

    emit('blender-textures', 0.48, `正在启动无头 Blender ${liveEngine.version ?? ''} 执行 1:1 建模…`);
    const scriptArgs = [
      '--feed',
      feedPath,
      '--workspace',
      workspaceDir,
      '--render-preset',
      config.renderPreset,
    ];
    if (config.lightingMode === 'night') scriptArgs.push('--night');
    else if (config.lightingMode === 'both') scriptArgs.push('--both');

    await runHeadlessBlenderProcess({
      enginePath: liveEngine.path,
      scriptPath: path.join(dirs.blenderDir, 'build_gis_environment.py'),
      scriptArgs,
      cwd: workspaceDir,
      logFilePath: path.join(dirs.deliverablesDir, 'build_log.txt'),
      signal,
      isProjectCurrent,
      onLine: (line) => {
        if (line.startsWith('GIS_MODELING_PROGRESS ')) {
          try {
            const ev = JSON.parse(line.slice('GIS_MODELING_PROGRESS '.length)) as {
              phase?: GisBlenderModelingProgress['phase'];
              progress?: number;
              message?: string;
              detail?: string;
            };
            if (ev.phase && typeof ev.progress === 'number' && ev.message) {
              emit(ev.phase, ev.progress, ev.message, ev.detail);
            }
          } catch {
            // 忽略非 JSON 日志行
          }
        } else if (line.startsWith('GIS_MODELING_RESULT ')) {
          try {
            blenderResultPayload = JSON.parse(line.slice('GIS_MODELING_RESULT '.length));
          } catch {
            // 忽略
          }
        }
      },
    });
  }, { exclusive: true, label: 'GIS + Blender 1:1 环境建模' });
  assertActive();

  const dayRes = blenderResultPayload.day;
  const nightRes = blenderResultPayload.night;
  const primaryRes = dayRes ?? nightRes;
  const blendPath = dayRes?.blendPath ?? nightRes?.blendPath ?? null;
  const blendNightPath = nightRes?.blendPath ?? null;
  const glbDayPath = dayRes?.glbPath ?? null;
  const glbNightPath = nightRes?.glbPath ?? null;
  const topOrthoPath = dayRes?.topOrthoPath ?? nightRes?.topOrthoPath ?? null;
  const renderPaths = [...(dayRes?.renderPaths ?? []), ...(nightRes?.renderPaths ?? [])];

  // Step 6b: 正射零位移量化相关系数校核与多机位拼图看板（Contact Sheet）
  let orthoCheck: GisBlenderOrthoCheckResult | null = null;
  if (topOrthoPath && groundMetaPath) {
    emit('ortho-check', 0.9, '正在执行 top_ortho.png 正射零位移量化校核 (dx=0, dy=0 px)…');
    orthoCheck = await runGisOrthoZeroShiftCheck({
      renderPath: topOrthoPath,
      groundMetaPath,
    }).catch((err) => ({
      checked: false,
      passed: false,
      reason: err instanceof Error ? err.message : String(err),
      renderPath: topOrthoPath,
      referencePath: groundImagePath ?? groundMetaPath,
      zeroShiftCorr: 0,
      bestCorr: 0,
      bestDxPx: 0,
      bestDyPx: 0,
      metersPerPx: 0,
      meanAbsLumDiff: 0,
    }));
    if (orthoCheck.checked && !orthoCheck.passed) {
      warnings.push(
        `正射零位移校核检测到微位移 dx=${orthoCheck.bestDxPx}px, dy=${orthoCheck.bestDyPx}px (corr=${orthoCheck.bestCorr})，建议检查底图 CRS 与建筑边界。`,
      );
    }
    assertActive();
  }

  let contactSheetPath: string | null = null;
  if (renderPaths.length >= 2) {
    contactSheetPath = await buildContactSheetFile(
      renderPaths.slice(0, 12),
      path.join(dirs.rendersDir, 'contact_sheet.png'),
      renderPaths.length <= 2 ? 2 : 4,
    ).catch(() => null);
  }

  // Step 7 集成：自动按 1:1 米制导入工程环境库（白天 + 可选夜景双变体）
  let importedEnvironmentAsset: GisBlenderModelingRunResult['importedEnvironmentAsset'] = null;
  const primaryGlb = glbDayPath ?? glbNightPath;
  if (config.autoImportToEnvironment && primaryGlb) {
    emit('import-environment', 0.95, '正在将 1:1 米制环境模型导入当前工程环境库…');
    const imported = await importGisBlenderEnvironmentPackageIntoProject({
      primaryGlbPath: primaryGlb,
      nightGlbPath: glbDayPath && glbNightPath ? glbNightPath : null,
      thumbnailPath: topOrthoPath ?? renderPaths[0] ?? null,
      displayName: `${config.siteName} (GIS 1:1)`,
      slug: config.slug,
      projectRoot,
    });
    importedEnvironmentAsset = imported.importedAsset;
  }

  emit('complete', 1, 'GIS + Blender 1:1 环境建模已完成。');

  return {
    jobId,
    slug: config.slug,
    siteName: config.siteName,
    workspaceDir,
    originPath,
    feedPath,
    auditGridPath: writtenAuditGridPath,
    groundMetaPath,
    groundImagePath,
    elevation: elevationBaseline,
    previewGeometry,
    blendPath,
    blendNightPath,
    glbDayPath,
    glbNightPath,
    topOrthoPath,
    contactSheetPath,
    renderPaths,
    orthoCheck,
    feedStats: feedBuilt.feed.stats,
    buildStats: primaryRes
      ? {
          objectCount: primaryRes.objectCount,
          vertexCount: primaryRes.vertexCount,
          faceCount: primaryRes.faceCount,
          buildSeconds: primaryRes.buildSeconds,
          blenderVersion: primaryRes.blenderVersion,
        }
      : null,
    warnings,
    environmentYawRadians,
    importedEnvironmentAsset,
    reproCommands,
  };
}

function rawConfigOrDefault(raw: unknown): unknown {
  return raw && typeof raw === 'object' ? raw : {};
}

/** 执行 Step 7 无人机航拍漫游视频渲染或低空 FPV 14 向净空碰撞预检（--dry-check）。 */
export async function runGisBlenderDroneVideoJob(options: {
  request: GisBlenderDroneVideoRequest;
  userDataDirectory: string;
  signal: AbortSignal;
  isProjectCurrent?: () => boolean;
  onProgress: (progress: GisBlenderModelingProgress) => void;
  engineConfiguration?: LightingBakeEngineConfigurationService;
}): Promise<GisBlenderDroneVideoResult> {
  const { request, userDataDirectory, signal, onProgress } = options;
  const cfg = normalizeGisBlenderDroneVideoConfig(request.config);
  const mode = cfg.mode === 'fpv-flythrough' ? 'fpv-flythrough' : 'orbit-360';
  const warnings: string[] = [];
  const engineConfigService =
    options.engineConfiguration ?? getSharedLightingBakeEngineConfigurationService(userDataDirectory);

  const emit = (phase: GisBlenderModelingProgress['phase'], progress: number, message: string) => {
    onProgress({ jobId: request.jobId, phase, progress, message });
  };

  const toolchain = await inspectGisBlenderToolchain(userDataDirectory, engineConfigService);

  const workspaceDir = path.resolve(request.workspaceDir);
  const blendPath = path.resolve(request.blendPath);
  const scriptPath = path.join(workspaceDir, 'blender', 'render_drone_video.py');
  const scriptExists = await fs.stat(scriptPath).then((s) => s.isFile()).catch(() => false);
  if (!scriptExists) {
    await fs.mkdir(path.dirname(scriptPath), { recursive: true });
    await fs.copyFile(path.join(resolveBundledScriptsDir(), 'render_drone_video.py'), scriptPath);
  }

  const deliverablesDir = path.join(workspaceDir, 'deliverables');
  await fs.mkdir(deliverablesDir, { recursive: true });
  const cfgFileName = mode === 'fpv-flythrough' ? 'drone_fpv_config.json' : 'drone_orbit_config.json';
  const cfgFilePath = path.join(deliverablesDir, cfgFileName);
  await fs.writeFile(cfgFilePath, `${JSON.stringify(cfg, null, 2)}\n`, 'utf8');

  const tag = `${mode === 'fpv-flythrough' ? 'fpv' : 'orbit'}${cfg.night ? '_night' : ''}`;
  const framesDir = path.join(workspaceDir, 'renders', `frames_${tag}`);
  const mp4Path = path.join(deliverablesDir, `${request.slug}_${tag}.mp4`);
  const ffmpegCommand = `ffmpeg -y -framerate ${cfg.fps} -i "${path.join(framesDir, 'frame_%04d.jpg')}" -c:v libx264 -preset slow -crf 18 -pix_fmt yuv420p -movflags +faststart "${mp4Path}"`;

  const scriptArgs = [
    '--blend',
    blendPath,
    '--config',
    cfgFilePath,
    '--frames-dir',
    framesDir,
  ];
  if (cfg.dryCheckOnly) scriptArgs.push('--dry-check');
  if (cfg.resume) scriptArgs.push('--resume');

  const droneState: {
    dryCheck: GisBlenderFpvDryCheckResult | null;
    frameCountRendered: number;
  } = {
    dryCheck: null,
    frameCountRendered: 0,
  };

  emit(
    cfg.dryCheckOnly ? 'drone-dry-check' : 'drone-render',
    0.05,
    cfg.dryCheckOnly ? '正在启动 Blender 执行 FPV 14 向净空碰撞预检…' : '正在启动 Blender 渲染无人机航拍序列帧…',
  );

  // 通过共享 Blender 引擎单例持有排他并发租约，防止与光照烘焙、配置保存及其他建模/航拍并发冲突
  const procRes = await engineConfigService.withBakeJob(async () => {
    const liveEngine = (await engineConfigService.getConfiguration()).engine;
    if (!liveEngine.available || !liveEngine.path) {
      throw new Error(liveEngine.message ?? '未找到可用的 Blender 4+，无法执行无人机航拍渲染。');
    }
    return runHeadlessBlenderProcess({
      enginePath: liveEngine.path,
      scriptPath,
      scriptArgs,
      cwd: workspaceDir,
      logFilePath: path.join(deliverablesDir, `drone_${tag}_log.txt`),
      signal,
      isProjectCurrent: options.isProjectCurrent,
      timeoutMs: 1_800_000,
      // 退出码 2 表示 FPV 14 向净空预检未通过并主动中止渲染，保留完整 dryCheck 报告返给前端展示
      acceptedExitCodes: [0, 2],
      onLine: (line) => {
        if (line.startsWith('GIS_MODELING_PROGRESS ')) {
          try {
            const ev = JSON.parse(line.slice('GIS_MODELING_PROGRESS '.length)) as {
              phase?: GisBlenderModelingProgress['phase'];
              progress?: number;
              message?: string;
            };
            if (ev.phase && typeof ev.progress === 'number' && ev.message) {
              emit(ev.phase, ev.progress, ev.message);
            }
          } catch {
            // 忽略
          }
        } else if (line.startsWith('GIS_DRONE_DRYCHECK ')) {
          try {
            droneState.dryCheck = JSON.parse(
              line.slice('GIS_DRONE_DRYCHECK '.length),
            ) as GisBlenderFpvDryCheckResult;
          } catch {
            // 忽略
          }
        } else if (line.startsWith('GIS_DRONE_RENDER_DONE ')) {
          try {
            const done = JSON.parse(line.slice('GIS_DRONE_RENDER_DONE '.length)) as {
              frameCountRendered?: number;
            };
            droneState.frameCountRendered = done.frameCountRendered ?? 0;
          } catch {
            // 忽略
          }
        }
      },
    });
  }, { exclusive: true, label: 'GIS + Blender 无人机航拍渲染' });

  const { dryCheck, frameCountRendered } = droneState;

  if (cfg.dryCheckOnly || procRes.exitCode === 2) {
    const blockedByClearance = procRes.exitCode === 2 && !cfg.dryCheckOnly;
    if (blockedByClearance) {
      warnings.push(
        `低空 FPV 净空预检未通过（段间碰撞 ${dryCheck?.segmentCollisions ?? 0} 次，最小净空 ${dryCheck?.minClearanceMeters ?? 0} m < 2.0 m），已自动阻止渲染。请调整航点后重试。`,
      );
    }
    emit('complete', 1, blockedByClearance ? 'FPV 净空预检未通过，已拦截渲染。' : 'FPV 14 向净空碰撞预检已完成。');
    return {
      jobId: request.jobId,
      mode,
      dryCheckOnly: cfg.dryCheckOnly || blockedByClearance,
      dryCheck,
      framesDir: null,
      frameCountRendered: 0,
      timelineQaPath: null,
      mp4Path: null,
      ffmpegAvailable: toolchain.ffmpeg.available,
      ffmpegCommand,
      warnings,
    };
  }

  // Step 7 规程：零 Pillow 依赖自动采样最多 8 帧生成时间轴画质巡检图
  let timelineQaPath: string | null = null;
  if (frameCountRendered > 0) {
    const sampleCount = Math.min(8, frameCountRendered);
    const samplePaths: string[] = [];
    for (let i = 0; i < sampleCount; i += 1) {
      const frameIdx = sampleCount === 1
        ? 1
        : Math.max(1, Math.min(frameCountRendered, Math.round(1 + (i * (frameCountRendered - 1)) / (sampleCount - 1))));
      const file = path.join(framesDir, `frame_${String(frameIdx).padStart(4, '0')}.jpg`);
      samplePaths.push(file);
    }
    timelineQaPath = await buildContactSheetFile(
      samplePaths,
      path.join(workspaceDir, 'renders', `timeline_qa_${tag}.png`),
      sampleCount <= 2 ? sampleCount : 4,
    ).catch(() => null);
  }

  let encodedMp4Path: string | null = null;
  if (cfg.encodeMp4 && frameCountRendered > 0) {
    if (signal.aborted) throw new Error('无人机航拍视频任务已取消。');
    if (toolchain.ffmpeg.available) {
      emit('drone-encode', 0.94, '正在调用 ffmpeg 压制 H.264 高清航拍 MP4…');
      const ff = await probeCommandLine(
        'ffmpeg',
        [
          '-y',
          '-framerate',
          String(cfg.fps),
          '-i',
          path.join(framesDir, 'frame_%04d.jpg'),
          '-c:v',
          'libx264',
          '-preset',
          'slow',
          '-crf',
          '18',
          '-pix_fmt',
          'yuv420p',
          '-movflags',
          '+faststart',
          mp4Path,
        ],
        300_000,
        signal,
      );
      if (signal.aborted) throw new Error('无人机航拍视频压制已取消。');
      if (ff.ok) {
        encodedMp4Path = mp4Path;
      } else {
        warnings.push(`ffmpeg 压制 MP4 失败，完整 JPEG 序列帧已保留在 ${framesDir}。`);
      }
    } else {
      warnings.push(`本机未检测到 ffmpeg，完整 JPEG 序列帧已保留在 ${framesDir}，可安装 ffmpeg 后手动执行压制命令。`);
    }
  }

  emit('complete', 1, encodedMp4Path ? '无人机航拍高清 MP4 已生成。' : '无人机航拍序列帧渲染完成。');
  return {
    jobId: request.jobId,
    mode,
    dryCheckOnly: false,
    dryCheck,
    framesDir,
    frameCountRendered,
    timelineQaPath,
    mp4Path: encodedMp4Path,
    ffmpegAvailable: toolchain.ffmpeg.available,
    ffmpegCommand,
    warnings,
  };
}

/** 将受控建模工作区完整导出到用户选择的目标目录。 */
export async function exportGisModelingWorkspace(
  sourceWorkspaceDir: string,
  destinationParentDir: string,
  slug: string,
): Promise<string> {
  const safeDest = path.join(path.resolve(destinationParentDir), `${slug}_gis_blender_project`);
  await fs.mkdir(safeDest, { recursive: true });
  await fs.cp(path.resolve(sourceWorkspaceDir), safeDest, { recursive: true, force: true });
  return safeDest;
}
