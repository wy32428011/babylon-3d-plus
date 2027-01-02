import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  isSupportedUe5EngineVersion,
  validateUe5EngineExecutablePath,
  type Ue5EngineConfiguration,
  type Ue5EngineStatus,
} from '../shared/ue5SceneBundleContract.ts';
import { readUtf8File } from '../shared/strictUtf8.js';

const UE5_CONFIG_FILE_NAME = 'ue5-engine.json';
const UE5_NOT_FOUND_MESSAGE = '当前本机未检测到 UE 5.4+（UnrealEditor-Cmd）；仍可直接零引擎导出标准 UE5 Scene Bundle。';
const UE5_CONFIG_ERROR = '本机 ue5-engine.json 配置不可读取或格式错误，请修复后再保存。';

type ConfigurationFile = {
  text: string | null;
  fields: Record<string, unknown>;
  configuredPath: string | null;
  error?: string;
};

export type Ue5EngineConfigurationOptions = {
  userDataDirectory: string;
  detectEnginePath?: (candidate: string) => Promise<Ue5EngineStatus>;
  getEnvironmentPath?: () => string | undefined;
  installationCandidates?: () => Promise<string[]>;
};

function isMissing(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT');
}

async function defaultDetectUe5EnginePath(candidate: string): Promise<Ue5EngineStatus> {
  try {
    const validated = validateUe5EngineExecutablePath(candidate);
    const stat = await fs.lstat(validated);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      return { available: false, path: validated, message: '指定的 UE5 可执行文件不存在或为符号链接。' };
    }
    // 依据典型安装路径（如 .../UE_5.5/Engine/Binaries/Win64/UnrealEditor-Cmd.exe）或 Build.version 解析版本
    const buildVersionPath = path.resolve(path.dirname(validated), '..', '..', 'Build', 'Build.version');
    let version = '';
    try {
      const rawVersion = JSON.parse(await readUtf8File(buildVersionPath, 'UE5 Build.version')) as {
        MajorVersion?: number;
        MinorVersion?: number;
        PatchVersion?: number;
      };
      if (typeof rawVersion.MajorVersion === 'number' && typeof rawVersion.MinorVersion === 'number') {
        version = `${rawVersion.MajorVersion}.${rawVersion.MinorVersion}.${rawVersion.PatchVersion ?? 0}`;
      }
    } catch {
      const pathMatch = /UE[_-](\d+\.\d+(?:\.\d+)?)/i.exec(validated);
      if (pathMatch) version = pathMatch[1];
    }
    if (!version) {
      return { available: false, path: validated, message: '无法从 Build.version 或安装路径识别 UE5 版本（要求 5.4+）。' };
    }
    if (!isSupportedUe5EngineVersion(version)) {
      return { available: false, path: validated, version, message: `检测到 UE ${version}，低于最低要求 5.4。` };
    }
    return { available: true, path: validated, version };
  } catch (error) {
    return {
      available: false,
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

async function defaultUe5InstallationCandidates(): Promise<string[]> {
  if (process.platform !== 'win32') return [];
  const roots = [
    path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Epic Games'),
    'D:\\Program Files\\Epic Games',
    'E:\\Program Files\\Epic Games',
  ];
  const candidates: string[] = [];
  for (const base of roots) {
    try {
      const entries = await fs.readdir(base, { withFileTypes: true });
      const ueDirs = entries
        .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink() && /^UE_5\.\d+/i.test(entry.name))
        .map((entry) => entry.name)
        .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
      for (const dir of ueDirs) {
        candidates.push(path.join(base, dir, 'Engine', 'Binaries', 'Win64', 'UnrealEditor-Cmd.exe'));
      }
    } catch {
      // 忽略不存在的安装盘目录
    }
  }
  return candidates;
}

async function readConfigFile(configPath: string): Promise<ConfigurationFile> {
  try {
    const stat = await fs.lstat(configPath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1024 * 1024) {
      return { text: null, fields: {}, configuredPath: null, error: UE5_CONFIG_ERROR };
    }
    const text = await readUtf8File(configPath, 'UE5 引擎配置');
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { text, fields: {}, configuredPath: null, error: UE5_CONFIG_ERROR };
    }
    const raw = (parsed as Record<string, unknown>).unrealEditorCmdPath;
    if (raw !== undefined && raw !== null && typeof raw !== 'string') {
      return { text, fields: {}, configuredPath: null, error: UE5_CONFIG_ERROR };
    }
    return {
      text,
      fields: parsed as Record<string, unknown>,
      configuredPath: typeof raw === 'string' && raw.trim() ? raw.trim() : null,
    };
  } catch (error) {
    return isMissing(error)
      ? { text: null, fields: {}, configuredPath: null }
      : { text: null, fields: {}, configuredPath: null, error: UE5_CONFIG_ERROR };
  }
}

/** 本机 UE5 引擎路径配置单例服务（不写入 .scene.json；无 UE5 时始终优雅降级）。 */
export function createUe5EngineConfigurationService(options: Ue5EngineConfigurationOptions) {
  const configPath = path.join(options.userDataDirectory, UE5_CONFIG_FILE_NAME);
  const detect = options.detectEnginePath ?? defaultDetectUe5EnginePath;
  const getEnvironmentPath = options.getEnvironmentPath ?? (() => process.env.ZENDING_UE5_EDITOR_CMD);
  const getCandidates = options.installationCandidates ?? defaultUe5InstallationCandidates;
  let saving = false;

  async function getConfiguration(): Promise<Ue5EngineConfiguration> {
    const file = await readConfigFile(configPath);
    const environmentPath = getEnvironmentPath()?.trim() || null;
    const base = {
      configuredPath: file.configuredPath,
      configPath,
      environmentPath,
      ...(file.error ? { configurationError: file.error } : {}),
    };
    const checked = new Set<string>();
    const prioritized: Array<[string | null, Ue5EngineConfiguration['source']]> = [
      [environmentPath, 'environment'],
      [file.configuredPath, 'configuration'],
    ];
    for (const [candidate, source] of prioritized) {
      if (!candidate || checked.has(candidate)) continue;
      checked.add(candidate);
      const engine = await detect(candidate);
      if (engine.available) return { ...base, source, engine, busy: saving };
    }
    for (const candidate of await getCandidates()) {
      if (checked.has(candidate)) continue;
      checked.add(candidate);
      const engine = await detect(candidate);
      if (engine.available) return { ...base, source: 'installation', engine, busy: saving };
    }
    return {
      ...base,
      source: null,
      engine: { available: false, message: file.error ?? UE5_NOT_FOUND_MESSAGE },
      busy: saving,
    };
  }

  async function saveConfiguration(raw: unknown): Promise<Ue5EngineConfiguration> {
    if (saving) throw new Error('正在保存本机 UE5 引擎配置，请稍后重试。');
    if (raw !== null && typeof raw !== 'string') {
      throw new Error('UE5 引擎路径必须是字符串，清空配置请传 null。');
    }
    const candidate = typeof raw === 'string' && raw.trim()
      ? validateUe5EngineExecutablePath(raw)
      : null;
    saving = true;
    try {
      const file = await readConfigFile(configPath);
      if (file.error) throw new Error(file.error);
      if (candidate !== null) {
        const engine = await detect(candidate);
        if (!engine.available) {
          throw new Error(engine.message ?? '所选 UE5 路径不可用，原配置已保留。');
        }
      }
      const nextFields = { ...file.fields };
      if (candidate === null) delete nextFields.unrealEditorCmdPath;
      else nextFields.unrealEditorCmdPath = candidate;
      const tmpPath = path.join(options.userDataDirectory, `.ue5-engine-${randomUUID()}.tmp`);
      await fs.mkdir(options.userDataDirectory, { recursive: true });
      try {
        await fs.writeFile(tmpPath, `${JSON.stringify(nextFields, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
        await fs.rename(tmpPath, configPath);
      } finally {
        await fs.rm(tmpPath, { force: true }).catch(() => undefined);
      }
      return await getConfiguration();
    } finally {
      saving = false;
    }
  }

  return {
    getConfiguration,
    saveConfiguration,
    detectPath: (candidate: unknown) => detect(validateUe5EngineExecutablePath(candidate)),
  };
}

export type Ue5EngineConfigurationService = ReturnType<typeof createUe5EngineConfigurationService>;
