import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  EDITOR_LICENSE_MAX_BYTES,
  EDITOR_LICENSE_PRODUCT_CODE,
  EDITOR_LICENSE_TOKEN_PREFIX,
  EditorLicenseError,
  type EditorLicenseStatusSnapshot,
} from '../../electron/shared/editorLicense.ts';
import { EditorLicenseVerifier } from '../../electron/license/editorLicenseVerifier.ts';
import { EditorMachineFingerprint } from '../../electron/license/editorMachineFingerprint.ts';
import {
  EditorLicenseStore,
  type EditorLicenseWatermarkCipher,
} from '../../electron/license/editorLicenseStore.ts';
import {
  EditorLicenseService,
  createEditorLicenseService,
  decodeValidatedLicenseFileBytes,
} from '../../electron/license/editorLicenseService.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const MACHINE_A = 'CDP-MC-V1-1111222233334444';
const MACHINE_B = 'CDP-MC-V1-AAAABBBBCCCCDDDD';

function createTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'zending-license-test-'));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function createMockCipher(): EditorLicenseWatermarkCipher {
  const keyByte = 0x5a;
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plainText: string) => {
      const buf = Buffer.from(plainText, 'utf8');
      for (let i = 0; i < buf.length; i += 1) buf[i] ^= keyByte;
      return buf;
    },
    decryptString: (encrypted: Buffer) => {
      const buf = Buffer.from(encrypted);
      for (let i = 0; i < buf.length; i += 1) buf[i] ^= keyByte;
      return buf.toString('utf8');
    },
  };
}

function issueToken(
  privateKey: KeyObject,
  overrides: Record<string, unknown> = {},
): string {
  const payload = {
    schemaVersion: 2,
    productCode: EDITOR_LICENSE_PRODUCT_CODE,
    licenseId: 'LIC-SERVICE-001',
    customerName: '示例制造集团',
    edition: 'EDITOR_PRO',
    features: ['editor.full'],
    machineBindingMode: 'BOUND',
    machineCode: MACHINE_A,
    issuedAt: '2026-01-01T00:00:00Z',
    notBefore: '2026-01-01T00:00:00Z',
    expiresAt: '2026-06-01T00:00:00Z',
    ...overrides,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sigB64 = sign(
    null,
    Buffer.from(`${EDITOR_LICENSE_TOKEN_PREFIX}.${payloadB64}`, 'ascii'),
    privateKey,
  ).toString('base64url');
  return `${EDITOR_LICENSE_TOKEN_PREFIX}.${payloadB64}.${sigB64}`;
}

test('完整覆盖 8 种授权状态：UNLICENSED / ACTIVE / EXPIRING_SOON / EXPIRED / NOT_YET_VALID / MACHINE_MISMATCH / CLOCK_ROLLBACK / INVALID_SIGNATURE', (t) => {
  const tempDir = createTempDir(t);
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  let nowMs = Date.parse('2026-02-01T00:00:00Z');
  const verifier = new EditorLicenseVerifier({ publicKey });

  const service = createEditorLicenseService({
    userDataDir: tempDir,
    safeStorage: createMockCipher(),
    verifier,
    machineFingerprint: EditorMachineFingerprint.fixedForTest(MACHINE_A),
    clock: () => new Date(nowMs),
    envLicenseFilePath: null,
    installDir: null,
  });

  // 1. UNLICENSED
  const initial = service.getStatus();
  assert.equal(initial.status, 'UNLICENSED');
  assert.equal(initial.licensed, false);
  assert.equal(initial.errorCode, 'EDITOR_LICENSE_REQUIRED');
  assert.equal(initial.machineCode, MACHINE_A);
  assert.throws(
    () => service.assertLicensed(),
    (err: unknown) => err instanceof EditorLicenseError && err.code === 'EDITOR_LICENSE_REQUIRED',
  );

  // 2. ACTIVE（剩余 > 30 天）
  const activeToken = issueToken(privateKey, {
    notBefore: '2026-01-01T00:00:00Z',
    expiresAt: '2026-06-01T00:00:00Z',
  });
  const actRes = service.activate(activeToken);
  assert.equal(actRes.ok, true);
  assert.equal(actRes.status.status, 'ACTIVE');
  assert.equal(actRes.status.licensed, true);
  assert.equal(actRes.status.expiringSoon, false);
  assert.equal(actRes.status.source, 'LOCAL_STORE');
  assert.doesNotThrow(() => service.assertLicensed());

  // 3. EXPIRING_SOON（剩余 <= 30 天边界）
  nowMs = Date.parse('2026-05-10T00:00:00Z'); // 剩余 22 天
  const soon = service.getStatus();
  assert.equal(soon.status, 'EXPIRING_SOON');
  assert.equal(soon.licensed, true);
  assert.equal(soon.expiringSoon, true);
  assert.equal(soon.remainingDays, 22);
  assert.doesNotThrow(() => service.assertLicensed());

  // 4. CLOCK_ROLLBACK（先容忍 <= 24h，再回拨 > 24h 触发拦截）
  nowMs = Date.parse('2026-05-09T01:00:00Z'); // 回拨 23 小时，在容忍窗口内
  assert.equal(service.getStatus().status, 'EXPIRING_SOON');
  assert.equal(service.getStatus().licensed, true);

  nowMs = Date.parse('2026-05-08T23:59:59Z'); // 回拨 24 小时 1 秒
  const rollback = service.getStatus();
  assert.equal(rollback.status, 'CLOCK_ROLLBACK');
  assert.equal(rollback.licensed, false);
  assert.equal(rollback.errorCode, 'EDITOR_LICENSE_CLOCK_ROLLBACK');
  assert.throws(
    () => service.assertLicensed(),
    (err: unknown) => err instanceof EditorLicenseError && err.code === 'EDITOR_LICENSE_CLOCK_ROLLBACK',
  );

  // 校准回正常时间后恢复，并推进到过期
  // 5. EXPIRED（到期边界自动失效）
  nowMs = Date.parse('2026-06-01T00:00:00Z');
  const expired = service.getStatus();
  assert.equal(expired.status, 'EXPIRED');
  assert.equal(expired.licensed, false);
  assert.equal(expired.errorCode, 'EDITOR_LICENSE_EXPIRED');
  assert.equal(expired.remainingDays, 0);

  // 激活已过期授权码被拒绝
  const expiredActivate = service.activate(activeToken);
  assert.equal(expiredActivate.ok, false);
  assert.equal(expiredActivate.errorCode, 'EDITOR_LICENSE_EXPIRED');

  // 6. NOT_YET_VALID（激活未生效码被拒；预置未生效码评估为 NOT_YET_VALID 并在到达生效时间后自动生效）
  const futureDir = createTempDir(t);
  let futureNow = Date.parse('2026-01-10T00:00:00Z');
  const futureToken = issueToken(privateKey, {
    notBefore: '2026-02-01T00:00:00Z',
    expiresAt: '2026-12-31T00:00:00Z',
  });
  const futureService = createEditorLicenseService({
    userDataDir: futureDir,
    verifier,
    machineFingerprint: EditorMachineFingerprint.fixedForTest(MACHINE_A),
    clock: () => new Date(futureNow),
    envLicenseFilePath: null,
    installDir: null,
  });
  const futureActRes = futureService.activate(futureToken);
  assert.equal(futureActRes.ok, false);
  assert.equal(futureActRes.errorCode, 'EDITOR_LICENSE_NOT_YET_VALID');

  const futureStore = new EditorLicenseStore({ userDataDir: futureDir });
  futureStore.saveActivatedRecord(futureToken, new Date(futureNow).toISOString());
  futureService.invalidateCache();
  assert.equal(futureService.getStatus().status, 'NOT_YET_VALID');
  assert.equal(futureService.getStatus().licensed, false);
  futureNow = Date.parse('2026-02-01T00:00:00Z');
  assert.equal(futureService.getStatus().status, 'ACTIVE');
  assert.equal(futureService.getStatus().licensed, true);

  // 7. MACHINE_MISMATCH（激活拒绝不匹配机器码；磁盘已有绑定他机授权时实时拦截）
  const mismatchDir = createTempDir(t);
  const mismatchStore = new EditorLicenseStore({ userDataDir: mismatchDir });
  const boundOtherToken = issueToken(privateKey, {
    machineBindingMode: 'BOUND',
    machineCode: MACHINE_B,
  });
  const mismatchService = createEditorLicenseService({
    userDataDir: mismatchDir,
    verifier,
    machineFingerprint: EditorMachineFingerprint.fixedForTest(MACHINE_A),
    clock: () => new Date(Date.parse('2026-02-01T00:00:00Z')),
    envLicenseFilePath: null,
    installDir: null,
  });
  const mismatchAct = mismatchService.activate(boundOtherToken);
  assert.equal(mismatchAct.ok, false);
  assert.equal(mismatchAct.errorCode, 'EDITOR_LICENSE_MACHINE_MISMATCH');

  mismatchStore.saveActivatedRecord(boundOtherToken, '2026-02-01T00:00:00.000Z');
  mismatchService.invalidateCache();
  const mismatchStatus = mismatchService.getStatus();
  assert.equal(mismatchStatus.status, 'MACHINE_MISMATCH');
  assert.equal(mismatchStatus.licensed, false);
  assert.equal(mismatchStatus.errorCode, 'EDITOR_LICENSE_MACHINE_MISMATCH');

  // 8. INVALID_SIGNATURE（绝不信任磁盘明文，篡改本地持久化 license-record.json 立刻拦截）
  const recordPath = path.join(tempDir, 'license', 'license-record.json');
  const storedJson = JSON.parse(readFileSync(recordPath, 'utf8')) as Record<string, unknown>;
  storedJson.licenseKey = `${activeToken.slice(0, -4)}AAAA`;
  writeFileSync(recordPath, JSON.stringify(storedJson, null, 2), 'utf8');
  service.invalidateCache();
  const tampered = service.getStatus();
  assert.equal(tampered.status, 'INVALID_SIGNATURE');
  assert.equal(tampered.licensed, false);
});

test('停用授权绝不清空历史最高 lastSeenAt 水位，阻断停用后回拨时钟重激活', (t) => {
  const tempDir = createTempDir(t);
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const verifier = new EditorLicenseVerifier({ publicKey });
  const cipher = createMockCipher();

  let nowMs = Date.parse('2026-03-01T00:00:00Z');
  const token = issueToken(privateKey, {
    notBefore: '2026-01-01T00:00:00Z',
    expiresAt: '2026-03-20T00:00:00Z',
  });

  const service = createEditorLicenseService({
    userDataDir: tempDir,
    safeStorage: cipher,
    verifier,
    machineFingerprint: EditorMachineFingerprint.fixedForTest(MACHINE_A),
    clock: () => new Date(nowMs),
    envLicenseFilePath: null,
    installDir: null,
  });

  assert.equal(service.activate(token).ok, true);

  // 模拟使用 10 天后水位推进到 2026-03-11
  nowMs += 10 * DAY_MS;
  assert.equal(service.getStatus().licensed, true);

  // 停用本机授权
  const deactivated = service.deactivate();
  assert.equal(deactivated.ok, true);
  assert.equal(deactivated.status.status, 'UNLICENSED');
  assert.equal(deactivated.status.licensed, false);

  // 核实水位文件已使用 safeStorage 加密保存且不低于 T+10d
  const watermarkPath = path.join(tempDir, 'license', 'clock-watermark.json');
  const envelope = JSON.parse(readFileSync(watermarkPath, 'utf8')) as {
    encoding: string;
    payload: string;
  };
  assert.equal(envelope.encoding, 'safeStorage');
  assert.ok(!envelope.payload.includes('2026-03-11'), 'safeStorage 密文不应包含明文时间戳');

  // 模拟重启新服务实例并将系统时钟回拨 3 天（> 24 小时）尝试重激活
  const rolledBackNow = nowMs - 3 * DAY_MS;
  const restarted = new EditorLicenseService({
    userDataDir: tempDir,
    safeStorage: cipher,
    verifier,
    machineFingerprint: EditorMachineFingerprint.fixedForTest(MACHINE_A),
    clock: () => new Date(rolledBackNow),
    envLicenseFilePath: null,
    installDir: null,
  });
  const reactivate = restarted.activate(token);
  assert.equal(reactivate.ok, false);
  assert.equal(reactivate.errorCode, 'EDITOR_LICENSE_CLOCK_ROLLBACK');
  assert.equal(restarted.isLicensed(), false);

  // 回拨不超过 24 小时但仍晚于过期前时可正常重新激活
  const withinToleranceNow = nowMs - 12 * HOUR_MS;
  const restartedOk = new EditorLicenseService({
    userDataDir: tempDir,
    safeStorage: cipher,
    verifier,
    machineFingerprint: EditorMachineFingerprint.fixedForTest(MACHINE_A),
    clock: () => new Date(withinToleranceNow),
    envLicenseFilePath: null,
    installDir: null,
  });
  assert.equal(restartedOk.activate(token).ok, true);
});

test('外部挂载 .lic 文件（环境变量路径 / 安装目录旁置）强制实时验签并拦截篡改与非法字节', (t) => {
  const tempDir = createTempDir(t);
  const installDir = createTempDir(t);
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const verifier = new EditorLicenseVerifier({ publicKey });
  const nowMs = Date.parse('2026-02-01T00:00:00Z');
  const validToken = issueToken(privateKey, {
    machineBindingMode: 'UNBOUND',
    machineCode: null,
    expiresAt: null,
  });

  // 1. 环境变量路径挂载有效 .lic 文件
  const envFile = path.join(tempDir, 'mounted.lic');
  writeFileSync(envFile, `\uFEFF${validToken}\n`, 'utf8');
  const envService = createEditorLicenseService({
    userDataDir: path.join(tempDir, 'user-env'),
    verifier,
    machineFingerprint: EditorMachineFingerprint.fixedForTest(MACHINE_A),
    clock: () => new Date(nowMs),
    envLicenseFilePath: envFile,
    installDir: null,
  });
  const s1 = envService.getStatus();
  assert.equal(s1.licensed, true);
  assert.equal(s1.status, 'ACTIVE');
  assert.equal(s1.source, 'ENV_FILE');
  assert.equal(s1.remainingDays, null);

  // 2. 篡改外部挂载 .lic 文件内容 -> 实时验签拦截
  writeFileSync(envFile, `${validToken.slice(0, -3)}XYZ`, 'utf8');
  envService.invalidateCache();
  const s2 = envService.getStatus();
  assert.equal(s2.licensed, false);
  assert.equal(s2.status, 'INVALID_SIGNATURE');
  assert.equal(s2.source, 'ENV_FILE');

  // 3. 外部挂载文件写入 NUL 字节 / 超 64KB -> 拦截
  writeFileSync(envFile, Buffer.concat([Buffer.from(validToken, 'utf8'), Buffer.from([0])]));
  envService.invalidateCache();
  assert.equal(envService.getStatus().licensed, false);
  assert.equal(envService.getStatus().errorCode, 'EDITOR_LICENSE_FILE_INVALID');

  writeFileSync(envFile, 'A'.repeat(EDITOR_LICENSE_MAX_BYTES + 10), 'utf8');
  envService.invalidateCache();
  assert.equal(envService.getStatus().licensed, false);
  assert.equal(envService.getStatus().errorCode, 'EDITOR_LICENSE_FILE_TOO_LARGE');

  // 4. 安装目录旁置 license.lic 挂载
  const installFile = path.join(installDir, 'license.lic');
  writeFileSync(installFile, validToken, 'utf8');
  const installService = createEditorLicenseService({
    userDataDir: path.join(tempDir, 'user-install'),
    verifier,
    machineFingerprint: EditorMachineFingerprint.fixedForTest(MACHINE_A),
    clock: () => new Date(nowMs),
    envLicenseFilePath: null,
    installDir,
  });
  const sInstall = installService.getStatus();
  assert.equal(sInstall.licensed, true);
  assert.equal(sInstall.source, 'INSTALL_DIR_FILE');
});

test('文件字节/文本激活校验与状态订阅通知准确工作', (t) => {
  const tempDir = createTempDir(t);
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const verifier = new EditorLicenseVerifier({ publicKey });
  const nowMs = Date.parse('2026-02-01T00:00:00Z');
  const validToken = issueToken(privateKey, { machineBindingMode: 'UNBOUND', machineCode: null });

  const service = createEditorLicenseService({
    userDataDir: tempDir,
    verifier,
    machineFingerprint: EditorMachineFingerprint.fixedForTest(MACHINE_A),
    clock: () => new Date(nowMs),
    envLicenseFilePath: null,
    installDir: null,
  });

  // 文件预检拦截非法扩展名、非法 UTF-8、NUL 字节、超 64KB
  assert.equal(decodeValidatedLicenseFileBytes('bad.json', Buffer.from(validToken)).ok, false);
  assert.equal(decodeValidatedLicenseFileBytes('bad.lic', Buffer.from([0xff, 0xfe])).ok, false);
  assert.equal(decodeValidatedLicenseFileBytes('bad.lic', Buffer.from([0x41, 0x00, 0x42])).ok, false);
  assert.equal(
    decodeValidatedLicenseFileBytes('huge.lic', Buffer.alloc(EDITOR_LICENSE_MAX_BYTES + 1, 0x41)).ok,
    false,
  );
  assert.equal(service.activateFromFileContent('bad.exe', validToken).ok, false);
  assert.equal(service.activateFromFileContent('empty.lic', '   ').ok, false);

  // 订阅通知：激活 + 停用
  const events: EditorLicenseStatusSnapshot[] = [];
  const unsubscribe = service.subscribe((snap) => events.push(snap));

  const actBytes = service.activateFromFileBytes('customer.lic', Buffer.from(`\uFEFF${validToken}`, 'utf8'));
  assert.equal(actBytes.ok, true);
  assert.equal(events.length, 1);
  assert.equal(events[0].licensed, true);

  service.deactivate();
  assert.equal(events.length, 2);
  assert.equal(events[1].licensed, false);
  assert.equal(events[1].status, 'UNLICENSED');

  unsubscribe();
  assert.equal(service.activateFromFileContent('customer.txt', validToken).ok, true);
  assert.equal(events.length, 2, '取消订阅后不应再收到通知');
});
