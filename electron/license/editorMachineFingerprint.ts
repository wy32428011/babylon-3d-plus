import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import { EDITOR_LICENSE_MACHINE_CODE_PREFIX } from '../shared/editorLicense.ts';

const HASH_SALT = 'zending-editor-mc-v1|';
const ZERO_MAC = '00:00:00:00:00:00';
const MAC_ADDRESS_REGEX = /^[0-9A-F]{2}(:[0-9A-F]{2}){5}$/;

const VIRTUAL_IFACE_PREFIXES = [
  'docker',
  'veth',
  'br-',
  'virbr',
  'vmnet',
  'vboxnet',
  'utun',
  'tun',
  'tap',
  'wsl',
  'hyper-v',
  'vethernet',
];

const VIRTUAL_IFACE_CONTAINS = [
  'docker',
  'veth',
  'virbr',
  'vmnet',
  'vboxnet',
  'wsl',
  'hyper-v',
  'virtual',
  'vmware',
  'loopback',
  'vethernet',
];

export interface EditorMachineFingerprintInput {
  platform: string;
  arch: string;
  hostname: string;
  macAddresses: readonly string[];
  fallbackSeed?: string;
}

function normalizeComponent(value: string | null | undefined): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function normalizeMacAddress(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/-/g, ':').toUpperCase();
  if (!MAC_ADDRESS_REGEX.test(cleaned) || cleaned === ZERO_MAC) {
    return null;
  }
  return cleaned;
}

/** 判断网卡名称是否为常见虚拟网卡/隧道/回环接口。 */
export function isVirtualNetworkInterfaceName(name: string): boolean {
  const lower = normalizeComponent(name);
  if (!lower) return true;
  if (lower === 'lo' || /^lo\d+$/.test(lower)) {
    return true;
  }
  for (const prefix of VIRTUAL_IFACE_PREFIXES) {
    if (lower.startsWith(prefix)) {
      return true;
    }
  }
  for (const keyword of VIRTUAL_IFACE_CONTAINS) {
    if (lower.includes(keyword)) {
      return true;
    }
  }
  return false;
}

/**
 * 确定性机器码纯函数，生成与数据中台同规范的 CDP-MC-V1-<16位大写HEX>。
 */
export function computeEditorMachineCode(input: EditorMachineFingerprintInput): string {
  const uniqueMacs = new Set<string>();
  for (const mac of input.macAddresses) {
    const normalized = normalizeMacAddress(mac);
    if (normalized) {
      uniqueMacs.add(normalized);
    }
  }
  const sortedMacs = [...uniqueMacs].sort();
  let raw =
    `${HASH_SALT}platform=${normalizeComponent(input.platform)}` +
    `|arch=${normalizeComponent(input.arch)}` +
    `|host=${normalizeComponent(input.hostname)}` +
    `|macs=${sortedMacs.join(',')}`;
  if (sortedMacs.length === 0) {
    raw += `|fallback=${normalizeComponent(input.fallbackSeed)}`;
  }
  const digestHex = createHash('sha256').update(raw, 'utf8').digest('hex').slice(0, 16).toUpperCase();
  return `${EDITOR_LICENSE_MACHINE_CODE_PREFIX}${digestHex}`;
}

/** 从 Node os.networkInterfaces() 结果中提取去重排序后的物理网卡 MAC 列表。 */
export function extractPhysicalMacAddresses(
  interfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]>,
): string[] {
  const preferredPhysical = new Set<string>();
  const allNonInternal = new Set<string>();

  for (const [ifaceName, entries] of Object.entries(interfaces)) {
    if (!entries) continue;
    const isVirtual = isVirtualNetworkInterfaceName(ifaceName);
    for (const entry of entries) {
      if (!entry || entry.internal) continue;
      const mac = normalizeMacAddress(entry.mac);
      if (!mac) continue;
      allNonInternal.add(mac);
      if (!isVirtual) {
        preferredPhysical.add(mac);
      }
    }
  }

  const chosen = preferredPhysical.size > 0 ? preferredPhysical : allNonInternal;
  return [...chosen].sort();
}

function readWindowsMachineGuidSafe(): string {
  if (process.platform !== 'win32') return '';
  try {
    const output = execFileSync(
      'reg',
      ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'],
      { encoding: 'utf8', timeout: 1500, windowsHide: true },
    );
    const match = /MachineGuid\s+REG_\w+\s+([^\r\n]+)/i.exec(output);
    return match ? match[1].trim() : '';
  } catch {
    return '';
  }
}

function readLinuxMachineIdSafe(): string {
  if (process.platform !== 'linux') return '';
  for (const candidate of ['/etc/machine-id', '/var/lib/dbus/machine-id']) {
    try {
      const value = readFileSync(candidate, 'utf8').trim();
      if (value) return value;
    } catch {
      // 忽略不可读路径
    }
  }
  return '';
}

function resolveHostnameSafe(): string {
  try {
    const host = os.hostname().trim();
    if (host) return host;
  } catch {
    // 忽略异常回退环境变量
  }
  const envHost = process.env.COMPUTERNAME ?? process.env.HOSTNAME ?? '';
  return envHost.trim() || 'unknown-host';
}

function resolveFallbackSeed(): string {
  const machineGuid =
    process.platform === 'win32' ? readWindowsMachineGuidSafe() : readLinuxMachineIdSafe();
  let homeDir: string;
  try {
    homeDir = os.homedir();
  } catch {
    homeDir = '';
  }
  return `guid=${normalizeComponent(machineGuid)};home=${normalizeComponent(homeDir)}`;
}

/**
 * 桌面端稳定机器码采集器（进程内缓存，支持单元测试注入固定值）。
 */
export class EditorMachineFingerprint {
  private cachedMachineCode: string | null;

  constructor(fixedMachineCode?: string) {
    this.cachedMachineCode = fixedMachineCode ?? null;
  }

  static fixedForTest(fixedMachineCode: string): EditorMachineFingerprint {
    return new EditorMachineFingerprint(fixedMachineCode);
  }

  getMachineCode(): string {
    if (this.cachedMachineCode !== null) {
      return this.cachedMachineCode;
    }
    const platform = os.platform();
    const arch = os.arch();
    const hostname = resolveHostnameSafe();
    let macAddresses: string[];
    try {
      macAddresses = extractPhysicalMacAddresses(os.networkInterfaces());
    } catch {
      macAddresses = [];
    }
    const fallbackSeed = macAddresses.length === 0 ? resolveFallbackSeed() : '';
    const computed = computeEditorMachineCode({
      platform,
      arch,
      hostname,
      macAddresses,
      fallbackSeed,
    });
    this.cachedMachineCode = computed;
    return computed;
  }
}
