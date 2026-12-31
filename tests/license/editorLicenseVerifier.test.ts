import assert from 'node:assert/strict';
import {
  createHash,
  generateKeyPairSync,
  sign,
  type KeyObject,
} from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  EDITOR_LICENSE_MACHINE_CODE_REGEX,
  EDITOR_LICENSE_MAX_BYTES,
  EDITOR_LICENSE_PRODUCT_CODE,
  EDITOR_LICENSE_TOKEN_PREFIX,
  formatEditorLicenseEditionLabel,
  formatEditorLicenseStatusLabel,
  isAllowedEditorLicenseFileName,
  isValidEditorMachineCode,
  normalizeEditorLicenseKey,
  validateEditorLicenseKeyFormat,
} from '../../electron/shared/editorLicense.ts';
import {
  EditorLicenseVerifier,
  computePublicKeyFingerprint,
  loadBundledPublicKey,
  parseEd25519PublicKey,
  resolveBundledPublicKeyPath,
} from '../../electron/license/editorLicenseVerifier.ts';
import {
  EditorMachineFingerprint,
  computeEditorMachineCode,
  extractPhysicalMacAddresses,
  isVirtualNetworkInterfaceName,
} from '../../electron/license/editorMachineFingerprint.ts';

interface IssueV2Overrides {
  schemaVersion?: unknown;
  productCode?: unknown;
  licenseId?: unknown;
  customerName?: unknown;
  edition?: unknown;
  features?: unknown;
  quotas?: unknown;
  machineBindingMode?: unknown;
  machineCode?: unknown;
  machineCodes?: unknown;
  issuedAt?: unknown;
  notBefore?: unknown;
  expiresAt?: unknown;
  remark?: unknown;
}

const VALID_MACHINE_A = 'CDP-MC-V1-0123456789ABCDEF';
const VALID_MACHINE_B = 'CDP-MC-V1-FEDCBA9876543210';

function generateEphemeralKeyPair(): {
  publicKey: KeyObject;
  privateKey: KeyObject;
  spkiDer: Buffer;
  spkiBase64: string;
  pem: string;
} {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const spkiDer = publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
  const spkiBase64 = spkiDer.toString('base64');
  const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  return { publicKey, privateKey, spkiDer, spkiBase64, pem };
}

function issueV2License(
  privateKey: KeyObject,
  overrides: IssueV2Overrides = {},
  prefix = EDITOR_LICENSE_TOKEN_PREFIX,
): string {
  const payload: Record<string, unknown> = {
    schemaVersion: 2,
    productCode: EDITOR_LICENSE_PRODUCT_CODE,
    licenseId: 'LIC-2026-0001',
    customerName: '某工业数字孪生客户',
    edition: 'EDITOR_PRO',
    features: ['editor.full'],
    machineBindingMode: 'UNBOUND',
    machineCode: null,
    issuedAt: '2026-01-01T00:00:00Z',
    notBefore: '2026-01-01T00:00:00Z',
    expiresAt: '2027-01-01T00:00:00Z',
    ...overrides,
  };
  const payloadBytes = Buffer.from(JSON.stringify(payload), 'utf8');
  return signRawPayloadBytes(privateKey, payloadBytes, prefix);
}

function signRawPayloadBytes(
  privateKey: KeyObject,
  payloadBytes: Buffer,
  prefix = EDITOR_LICENSE_TOKEN_PREFIX,
): string {
  const payloadB64 = payloadBytes.toString('base64url');
  const signingInput = Buffer.from(`${prefix}.${payloadB64}`, 'ascii');
  const signature = sign(null, signingInput, privateKey);
  const sigB64 = signature.toString('base64url');
  return `${prefix}.${payloadB64}.${sigB64}`;
}

test('内置占位公钥文件可合法解析为 44 字节 X.509 SPKI Ed25519 且指纹与注释一致', () => {
  const bundledPath = resolveBundledPublicKeyPath();
  const rawFile = readFileSync(bundledPath, 'utf8');
  assert.ok(!rawFile.includes('PRIVATE KEY'), '内置公钥文件绝不能包含私钥');

  const key = loadBundledPublicKey(bundledPath);
  assert.equal(key.asymmetricKeyType, 'ed25519');
  const spkiDer = key.export({ type: 'spki', format: 'der' }) as Buffer;
  assert.equal(spkiDer.length, 44);
  assert.equal(spkiDer.subarray(0, 12).toString('hex'), '302a300506032b6570032100');

  const expectedFp = `sha256:${createHash('sha256').update(spkiDer).digest('hex').slice(0, 16)}`;
  assert.equal(computePublicKeyFingerprint(key), expectedFp);
  assert.match(expectedFp, /^sha256:[0-9a-f]{16}$/);
  assert.ok(rawFile.includes(expectedFp), '内置公钥文件注释中的指纹应与真实公钥一致');
});

test('公钥解析支持 SPKI Base64、PEM、带注释 .key 文件及 32 字节原始公钥且字节级一致', () => {
  const { publicKey, spkiDer, spkiBase64, pem } = generateEphemeralKeyPair();
  const expectedFp = computePublicKeyFingerprint(publicKey);
  const keyFileText = [
    '# 数字孪生 3D 编辑器 (zending-3d-editor) 离线公钥',
    `# 公钥指纹：${expectedFp}`,
    spkiBase64,
    '',
  ].join('\n');
  const raw32B64 = spkiDer.subarray(12).toString('base64');

  for (const input of [spkiBase64, pem, keyFileText, raw32B64]) {
    const parsed = parseEd25519PublicKey(input);
    assert.equal(computePublicKeyFingerprint(parsed), expectedFp);
  }

  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const rsaPem = rsa.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  assert.throws(() => parseEd25519PublicKey(rsaPem), /Ed25519/);
  assert.throws(() => parseEd25519PublicKey('   '), /不能为空/);
});

test('CDP-LIC-V2 正常签发与验签（UNBOUND / BOUND 单机 / BOUND 多机 / 永久授权 / 空白与 BOM 清洗）', () => {
  const { publicKey, privateKey, spkiBase64 } = generateEphemeralKeyPair();
  const verifier = new EditorLicenseVerifier({ publicKey: spkiBase64 });
  assert.equal(verifier.getPublicKeyFingerprint(), computePublicKeyFingerprint(publicKey));
  assert.equal(verifier.getExpectedProductCode(), 'zending-3d-editor');

  // 1. UNBOUND + 含 UTF-8 BOM 与多行空白
  const unboundToken = issueV2License(privateKey, {
    edition: 'EDITOR_STANDARD',
    expiresAt: null,
    quotas: { maxSeats: 5 },
    remark: '交付批次 A',
  });
  const wrappedToken = `\uFEFF  ${unboundToken.slice(0, 32)}\r\n  ${unboundToken.slice(32)}  \n`;
  const r1 = verifier.verify(wrappedToken);
  assert.equal(r1.valid, true);
  assert.equal(r1.normalizedLicenseKey, unboundToken);
  assert.equal(r1.payload.schemaVersion, 2);
  assert.equal(r1.payload.productCode, 'zending-3d-editor');
  assert.equal(r1.payload.machineBindingMode, 'UNBOUND');
  assert.equal(r1.payload.machineCode, null);
  assert.deepEqual(r1.payload.machineCodes, []);
  assert.equal(r1.payload.expiresAt, null);
  assert.equal(r1.payload.expiresAtMs, null);
  assert.deepEqual(r1.payload.quotas, { maxSeats: 5 });
  assert.equal(r1.payload.remark, '交付批次 A');

  // 2. BOUND 单机与多机去重
  const boundToken = issueV2License(privateKey, {
    machineBindingMode: 'BOUND',
    machineCode: VALID_MACHINE_A,
    machineCodes: [VALID_MACHINE_A, VALID_MACHINE_B],
  });
  const r2 = verifier.verify(boundToken);
  assert.equal(r2.valid, true);
  assert.equal(r2.payload.machineBindingMode, 'BOUND');
  assert.equal(r2.payload.machineCode, VALID_MACHINE_A);
  assert.deepEqual(r2.payload.machineCodes, [VALID_MACHINE_A, VALID_MACHINE_B]);
});

test('验签严格拦截签名篡改、载荷篡改、公钥不匹配与跨产品 productCode 串用', () => {
  const pairA = generateEphemeralKeyPair();
  const pairB = generateEphemeralKeyPair();
  const verifierA = new EditorLicenseVerifier({ publicKey: pairA.publicKey });

  const validToken = issueV2License(pairA.privateKey);
  const [prefix, payloadB64, sigB64] = validToken.split('.');

  // 1. 签名篡改（翻转最后一个字节）
  const tamperedSig = Buffer.from(sigB64, 'base64url');
  tamperedSig[tamperedSig.length - 1] ^= 0xff;
  const rSig = verifierA.verify(`${prefix}.${payloadB64}.${tamperedSig.toString('base64url')}`);
  assert.equal(rSig.valid, false);
  assert.equal(rSig.errorCode, 'EDITOR_LICENSE_INVALID');

  // 2. 载荷篡改（修改客户名但沿用原签名）
  const tamperedPayload = Buffer.from(
    JSON.stringify({
      schemaVersion: 2,
      productCode: EDITOR_LICENSE_PRODUCT_CODE,
      licenseId: 'LIC-2026-0001',
      customerName: '篡改后的客户',
      edition: 'EDITOR_PRO',
      features: ['editor.full'],
      machineBindingMode: 'UNBOUND',
      machineCode: null,
      issuedAt: '2026-01-01T00:00:00Z',
      notBefore: '2026-01-01T00:00:00Z',
      expiresAt: '2099-01-01T00:00:00Z',
    }),
    'utf8',
  ).toString('base64url');
  const rPayload = verifierA.verify(`${prefix}.${tamperedPayload}.${sigB64}`);
  assert.equal(rPayload.valid, false);
  assert.equal(rPayload.errorCode, 'EDITOR_LICENSE_INVALID');

  // 3. 公钥不匹配（使用另一对 Ed25519 私钥签发）
  const wrongKeyToken = issueV2License(pairB.privateKey);
  const rKey = verifierA.verify(wrongKeyToken);
  assert.equal(rKey.valid, false);
  assert.equal(rKey.errorCode, 'EDITOR_LICENSE_INVALID');

  // 4. 跨产品串用（productCode 属于 central-data-platform-agent）
  const wrongProductToken = issueV2License(pairA.privateKey, {
    productCode: 'central-data-platform-agent',
  });
  const rProd = verifierA.verify(wrongProductToken);
  assert.equal(rProd.valid, false);
  assert.equal(rProd.errorCode, 'EDITOR_LICENSE_PRODUCT_MISMATCH');

  // 5. 拒绝 V1 前缀
  const v1Token = issueV2License(pairA.privateKey, { schemaVersion: 1 }, 'CDP-LIC-V1');
  const rV1 = verifierA.verify(v1Token);
  assert.equal(rV1.valid, false);
  assert.equal(rV1.errorCode, 'EDITOR_LICENSE_INVALID');
});

test('验签严格拦截超过 64KB、NUL 字节、非 UTF-8 载荷字节以及非法业务字段', () => {
  const { publicKey, privateKey } = generateEphemeralKeyPair();
  const verifier = new EditorLicenseVerifier({ publicKey });

  // 1. 超过 64KB 上限
  const oversized = `${EDITOR_LICENSE_TOKEN_PREFIX}.${'A'.repeat(EDITOR_LICENSE_MAX_BYTES)}.${'B'.repeat(86)}`;
  const rLarge = verifier.verify(oversized);
  assert.equal(rLarge.valid, false);
  assert.equal(rLarge.errorCode, 'EDITOR_LICENSE_FILE_TOO_LARGE');

  // 2. 原始输入含 NUL 字节
  const validToken = issueV2License(privateKey);
  const rNulInput = verifier.verify(`${validToken}\u0000`);
  assert.equal(rNulInput.valid, false);
  assert.equal(rNulInput.errorCode, 'EDITOR_LICENSE_FILE_INVALID');

  // 3. 已正确签名但载荷字节包含非法 UTF-8 序列
  const invalidUtf8Token = signRawPayloadBytes(privateKey, Buffer.from([0x7b, 0xff, 0xfe, 0x7d]));
  const rUtf8 = verifier.verify(invalidUtf8Token);
  assert.equal(rUtf8.valid, false);
  assert.equal(rUtf8.errorCode, 'EDITOR_LICENSE_INVALID');

  // 4. 已正确签名但载荷字节包含 NUL 字节
  const nulPayloadToken = signRawPayloadBytes(
    privateKey,
    Buffer.from('{"schemaVersion":2}\u0000', 'utf8'),
  );
  const rNulPayload = verifier.verify(nulPayloadToken);
  assert.equal(rNulPayload.valid, false);
  assert.equal(rNulPayload.errorCode, 'EDITOR_LICENSE_INVALID');

  // 5. 业务载荷校验：BOUND 缺机器码、非法机器码、空 features、expiresAt < notBefore、非法日期
  const invalidCases: IssueV2Overrides[] = [
    { schemaVersion: 1 },
    { features: [] },
    { machineBindingMode: 'BOUND', machineCode: null, machineCodes: [] },
    { machineBindingMode: 'BOUND', machineCode: 'CDP-MC-V1-not-hex-lower' },
    { notBefore: '2026-06-01T00:00:00Z', expiresAt: '2026-05-01T00:00:00Z' },
    { issuedAt: '2026-02-30T00:00:00Z' },
  ];
  for (const overrides of invalidCases) {
    const res = verifier.verify(issueV2License(privateKey, overrides));
    assert.equal(res.valid, false, `非法载荷应被拦截：${JSON.stringify(overrides)}`);
  }
});

test('机器码采集具备确定性、虚拟网卡过滤与 CDP-MC-V1-<16位大写HEX> 格式规范', () => {
  const code1 = computeEditorMachineCode({
    platform: 'win32',
    arch: 'x64',
    hostname: 'Factory-Node-01',
    macAddresses: ['aa-bb-cc-dd-ee-ff', '11:22:33:44:55:66', '00:00:00:00:00:00'],
  });
  const code2 = computeEditorMachineCode({
    platform: 'WIN32',
    arch: 'X64',
    hostname: '  factory-node-01  ',
    macAddresses: ['11:22:33:44:55:66', 'AA:BB:CC:DD:EE:FF', 'AA:BB:CC:DD:EE:FF'],
  });
  assert.equal(code1, code2);
  assert.match(code1, EDITOR_LICENSE_MACHINE_CODE_REGEX);
  assert.equal(isValidEditorMachineCode(code1), true);
  assert.equal(isValidEditorMachineCode('cdp-mc-v1-0123456789abcdef'), false);

  // 无物理网卡时 fallbackSeed 决定机器码稳定性
  const fbA = computeEditorMachineCode({
    platform: 'win32',
    arch: 'x64',
    hostname: 'offline-box',
    macAddresses: [],
    fallbackSeed: 'guid=abc-123;home=c:\\users\\demo',
  });
  const fbB = computeEditorMachineCode({
    platform: 'win32',
    arch: 'x64',
    hostname: 'offline-box',
    macAddresses: [],
    fallbackSeed: 'guid=xyz-999;home=c:\\users\\demo',
  });
  assert.notEqual(fbA, fbB);
  assert.match(fbA, EDITOR_LICENSE_MACHINE_CODE_REGEX);

  // 虚拟网卡过滤
  for (const virtualName of [
    'docker0',
    'veth9a8b7c',
    'br-123456',
    'virbr0',
    'vmnet8',
    'vboxnet0',
    'utun2',
    'tun0',
    'tap0',
    'lo',
    'lo0',
    'vEthernet (WSL)',
    'Hyper-V Virtual Ethernet Adapter',
    'VMware Network Adapter VMnet1',
  ]) {
    assert.equal(isVirtualNetworkInterfaceName(virtualName), true, `应识别虚拟网卡：${virtualName}`);
  }
  for (const physicalName of ['以太网', 'WLAN', 'eth0', 'en0', 'ens33']) {
    assert.equal(isVirtualNetworkInterfaceName(physicalName), false, `不应误判物理网卡：${physicalName}`);
  }

  // extractPhysicalMacAddresses 优先物理网卡、忽略 internal 与全零 MAC
  const fakeInterfaces: NodeJS.Dict<import('node:os').NetworkInterfaceInfo[]> = {
    lo: [
      { address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', mac: '00:00:00:00:00:00', internal: true, cidr: '127.0.0.1/8' },
    ],
    docker0: [
      { address: '172.17.0.1', netmask: '255.255.0.0', family: 'IPv4', mac: '02:42:ac:11:00:01', internal: false, cidr: '172.17.0.1/16' },
    ],
    'vEthernet (WSL)': [
      { address: '172.20.0.1', netmask: '255.255.240.0', family: 'IPv4', mac: '00:15:5d:12:34:56', internal: false, cidr: '172.20.0.1/20' },
    ],
    以太网: [
      { address: '192.168.1.10', netmask: '255.255.255.0', family: 'IPv4', mac: 'dc-a6-32-11-22-33', internal: false, cidr: '192.168.1.10/24' },
    ],
    WLAN: [
      { address: '192.168.1.11', netmask: '255.255.255.0', family: 'IPv4', mac: '10:20:30:40:50:60', internal: false, cidr: '192.168.1.11/24' },
    ],
  };
  assert.deepEqual(extractPhysicalMacAddresses(fakeInterfaces), [
    '10:20:30:40:50:60',
    'DC:A6:32:11:22:33',
  ]);

  // 无物理网卡时回退所有非 internal 网卡
  const onlyVirtual: NodeJS.Dict<import('node:os').NetworkInterfaceInfo[]> = {
    docker0: fakeInterfaces.docker0,
  };
  assert.deepEqual(extractPhysicalMacAddresses(onlyVirtual), ['02:42:AC:11:00:01']);

  // fixedForTest 与共享工具函数
  assert.equal(EditorMachineFingerprint.fixedForTest(VALID_MACHINE_A).getMachineCode(), VALID_MACHINE_A);
  assert.equal(isAllowedEditorLicenseFileName('customer.LIC'), true);
  assert.equal(isAllowedEditorLicenseFileName('license.txt'), true);
  assert.equal(isAllowedEditorLicenseFileName('malware.exe'), false);
  assert.equal(normalizeEditorLicenseKey('\uFEFF CDP-LIC-V2.aa.bb \r\n'), 'CDP-LIC-V2.aa.bb');
  assert.equal(validateEditorLicenseKeyFormat('CDP-LIC-V2.abc.def').valid, true);
  assert.equal(formatEditorLicenseStatusLabel('CLOCK_ROLLBACK'), '系统时间异常');
  assert.equal(formatEditorLicenseEditionLabel('EDITOR_PRO'), '专业版');
});

test('跨仓库协议对齐：license-studio 签发结构与编辑器验签字节级一致', () => {
  const { publicKey, privateKey } = generateEphemeralKeyPair();
  // 按 license-studio internal/license/codec.go PayloadV2 字段顺序与无转义 JSON 序列化构造
  const goStylePayload = JSON.stringify({
    schemaVersion: 2,
    productCode: 'zending-3d-editor',
    licenseId: 'LIC-20261225-0001',
    customerName: '华东数字孪生基地 <A&B>',
    edition: 'EDITOR_PRO',
    features: ['editor.full'],
    machineBindingMode: 'BOUND',
    machineCode: VALID_MACHINE_A,
    issuedAt: '2026-12-25T06:00:00Z',
    notBefore: '2026-12-25T06:00:00Z',
    expiresAt: '2027-12-25T06:00:00Z',
    remark: 'License Studio 签发',
  });
  const token = signRawPayloadBytes(privateKey, Buffer.from(goStylePayload, 'utf8'));
  const verifier = new EditorLicenseVerifier({ publicKey });
  const res = verifier.verify(token);
  assert.equal(res.valid, true);
  assert.equal(res.payload.customerName, '华东数字孪生基地 <A&B>');
  assert.equal(res.payload.machineCode, VALID_MACHINE_A);
  assert.equal(path.basename(resolveBundledPublicKeyPath()), 'editor-license-public.key');
});
