import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import {
  EDITOR_LICENSE_IPC_CHANNELS,
  EditorLicenseError,
  type EditorLicenseStatus,
} from '../../electron/shared/editorLicense.ts';
import {
  extractLicenseErrorMessage,
  getEditorLicenseStatusUi,
  getLicenseToolbarButtonMeta,
  precheckLicenseKeyInput,
  resolveLicenseGateDecision,
  validateLicenseFileMeta,
} from '../../src/editor/license/licenseUiUtils.ts';
import { runTypeScript } from '../../scripts/build-typescript.mjs';

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));

type IpcHandler = (event: unknown, ...args: unknown[]) => unknown;

interface LoadedTrustedIpc {
  LICENSE_EXEMPT_IPC_CHANNELS: ReadonlySet<string>;
  setEditorLicenseGuard: (guard: ((channel: string) => void) | null) => void;
  isLicenseExemptIpcChannel: (channel: string) => boolean;
  assertEditorLicenseAllowed: (channel: string) => void;
  trustEditorWindow: (window: unknown, entryUrl: string) => void;
  editorIpc: {
    handle: (channel: string, listener: IpcHandler) => void;
    removeHandler: (channel: string) => void;
  };
  handlers: Map<string, IpcHandler>;
}

function loadTrustedEditorIpcSandbox(): LoadedTrustedIpc {
  const source = readFileSync(path.join(REPO_ROOT, 'electron', 'ipc', 'trustedEditorIpc.ts'), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    fileName: 'trustedEditorIpc.ts',
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  const handlers = new Map<string, IpcHandler>();
  const exportsObj: Record<string, unknown> = {};
  runInNewContext(outputText, {
    exports: exportsObj,
    URL,
    require: (name: string) => {
      assert.equal(name, 'electron', 'trustedEditorIpc 不应引入额外运行时外部依赖');
      return {
        ipcMain: {
          handle: (channel: string, listener: IpcHandler) => {
            handlers.set(channel, listener);
          },
          removeHandler: (channel: string) => {
            handlers.delete(channel);
          },
        },
      };
    },
  });
  return {
    ...(exportsObj as unknown as Omit<LoadedTrustedIpc, 'handlers'>),
    handlers,
  };
}

function createTrustedEvent(entryUrl = 'http://127.0.0.1:5173/') {
  const mainFrame = { url: entryUrl };
  const sender = {
    isDestroyed: () => false,
    mainFrame,
    getURL: () => entryUrl,
  };
  const win = {
    isDestroyed: () => false,
    webContents: sender,
  };
  return {
    window: win,
    event: { sender, senderFrame: mainFrame },
  };
}

function walkFiles(dir: string, exts: readonly string[]): string[] {
  if (!existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      results.push(full);
    }
  }
  return results;
}

test('trustedEditorIpc 精确放行 12 项系统白名单并在未授权时同步拦截全部业务 IPC 通道', () => {
  const sandbox = loadTrustedEditorIpcSandbox();
  const entryUrl = 'http://127.0.0.1:5173/';
  const { window: win, event: trustedEvent } = createTrustedEvent(entryUrl);
  sandbox.trustEditorWindow(win, entryUrl);

  const expectedExempt = [
    EDITOR_LICENSE_IPC_CHANNELS.getStatus,
    EDITOR_LICENSE_IPC_CHANNELS.activate,
    EDITOR_LICENSE_IPC_CHANNELS.pickFileContent,
    EDITOR_LICENSE_IPC_CHANNELS.selectAndActivateFile,
    EDITOR_LICENSE_IPC_CHANNELS.activateFromFileContent,
    EDITOR_LICENSE_IPC_CHANNELS.deactivate,
    'editor:closeReady',
    'editor:confirmClose',
    'app-update:getState',
    'app-update:check',
    'app-update:download',
    'app-update:install',
  ];
  assert.deepEqual([...sandbox.LICENSE_EXEMPT_IPC_CHANNELS].sort(), [...expectedExempt].sort());

  let licensed = false;
  sandbox.setEditorLicenseGuard(() => {
    if (!licensed) {
      throw new EditorLicenseError('EDITOR_LICENSE_REQUIRED', '当前软件尚未激活有效离线商业授权。', 'UNLICENSED');
    }
  });

  // 1. 白名单通道在未授权时全部可正常执行
  for (const channel of expectedExempt) {
    assert.equal(sandbox.isLicenseExemptIpcChannel(channel), true);
    let invoked = 0;
    sandbox.editorIpc.handle(channel, () => {
      invoked += 1;
      return `ok:${channel}`;
    });
    const handler = sandbox.handlers.get(channel);
    assert.ok(handler);
    assert.equal(handler(trustedEvent), `ok:${channel}`);
    assert.equal(invoked, 1);
  }

  // 2. 代表性业务通道在未授权时一律同步抛错且业务处理器零执行
  const businessChannels = [
    'scene:save',
    'scene:load',
    'project:listAssets',
    'assets:scan',
    'data-platform:openProject',
    'lighting-bake:start',
    'deployment:export',
    'mqtt:configure',
    'history:start',
    'app:openNewEditorInstance',
  ];
  for (const channel of businessChannels) {
    assert.equal(sandbox.isLicenseExemptIpcChannel(channel), false);
    let businessExecuted = 0;
    sandbox.editorIpc.handle(channel, () => {
      businessExecuted += 1;
      return 'business-result';
    });
    const handler = sandbox.handlers.get(channel);
    assert.ok(handler);
    assert.throws(() => handler(trustedEvent), /\[EDITOR_LICENSE_REQUIRED\]/);
    assert.equal(businessExecuted, 0, `未授权状态下业务通道 ${channel} 严禁被执行`);
  }

  // 3. 激活授权后业务通道立即恢复正常放行
  licensed = true;
  for (const channel of businessChannels) {
    const handler = sandbox.handlers.get(channel);
    assert.ok(handler);
    assert.equal(handler(trustedEvent), 'business-result');
  }

  // 4. 非可信来源即使对白名单通道也依然被 assertTrustedEditorSender 拦截
  const untrustedEvent = createTrustedEvent('https://evil.example/').event;
  const licenseHandler = sandbox.handlers.get(EDITOR_LICENSE_IPC_CHANNELS.getStatus);
  assert.ok(licenseHandler);
  assert.throws(() => licenseHandler(untrustedEvent), /可信编辑器主页面/);
});

test('preload.cts 与 preload.ts 同步暴露全部 7 个授权桥接方法与订阅退订能力', () => {
  const expectedMethods = [
    'getLicenseStatus',
    'activateLicense',
    'pickLicenseFileContent',
    'selectAndActivateLicenseFile',
    'activateLicenseFromFileContent',
    'deactivateLicense',
    'onLicenseStatusChanged',
  ];

  for (const fileName of ['preload.cts', 'preload.ts']) {
    const source = readFileSync(path.join(REPO_ROOT, 'electron', fileName), 'utf8');
    const { outputText } = ts.transpileModule(source, {
      fileName,
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    });
    let exposedApi: Record<string, (...args: unknown[]) => unknown> | undefined;
    const invokedChannels: Array<{ channel: string; payload: unknown }> = [];
    const listeners = new Map<string, (...args: unknown[]) => void>();
    runInNewContext(outputText, {
      exports: {},
      queueMicrotask,
      URL,
      process: {
        isMainFrame: true,
        argv: [`--editor-entry-url=${encodeURIComponent('http://127.0.0.1:5173/')}`],
      },
      location: { href: 'http://127.0.0.1:5173/' },
      require: (name: string) => {
        assert.equal(name, 'electron');
        return {
          contextBridge: {
            exposeInMainWorld: (key: string, api: Record<string, (...args: unknown[]) => unknown>) => {
              assert.equal(key, 'editorApi');
              exposedApi = api;
            },
          },
          ipcRenderer: {
            invoke: (channel: string, payload?: unknown) => {
              invokedChannels.push({ channel, payload });
              return Promise.resolve({ ok: true });
            },
            on: (channel: string, fn: (...args: unknown[]) => void) => listeners.set(channel, fn),
            removeListener: (channel: string, fn: (...args: unknown[]) => void) => {
              if (listeners.get(channel) === fn) listeners.delete(channel);
            },
          },
        };
      },
    });

    assert.ok(exposedApi, `${fileName} 应暴露 window.editorApi`);
    for (const method of expectedMethods) {
      assert.equal(typeof exposedApi[method], 'function', `${fileName} 缺少 ${method}`);
    }

    exposedApi.getLicenseStatus();
    exposedApi.activateLicense({ licenseKey: 'CDP-LIC-V2.a.b' });
    exposedApi.pickLicenseFileContent();
    exposedApi.selectAndActivateLicenseFile();
    exposedApi.activateLicenseFromFileContent({ fileName: 'a.lic', content: 'CDP-LIC-V2.a.b' });
    exposedApi.deactivateLicense();

    assert.deepEqual(
      invokedChannels.map((item) => item.channel),
      [
        EDITOR_LICENSE_IPC_CHANNELS.getStatus,
        EDITOR_LICENSE_IPC_CHANNELS.activate,
        EDITOR_LICENSE_IPC_CHANNELS.pickFileContent,
        EDITOR_LICENSE_IPC_CHANNELS.selectAndActivateFile,
        EDITOR_LICENSE_IPC_CHANNELS.activateFromFileContent,
        EDITOR_LICENSE_IPC_CHANNELS.deactivate,
      ],
    );

    const received: unknown[] = [];
    const unsubscribe = exposedApi.onLicenseStatusChanged((snap: unknown) => received.push(snap)) as () => void;
    listeners.get(EDITOR_LICENSE_IPC_CHANNELS.statusChanged)?.({}, { licensed: true, status: 'ACTIVE' });
    assert.equal(received.length, 1);
    unsubscribe();
    assert.equal(listeners.has(EDITOR_LICENSE_IPC_CHANNELS.statusChanged), false);
  }
});

test('前端 licenseUiUtils 精确覆盖启动分流（已授权无感直进 vs 未授权强制弹框）、工具栏临期与文件预检', () => {
  // 1. 纯浏览器环境：不渲染编辑器，不弹无效激活框
  assert.deepEqual(
    resolveLicenseGateDecision({
      hasElectronApi: false,
      loading: false,
      snapshot: null,
      inActiveWorkSession: false,
    }),
    {
      stage: 'unsupported-browser',
      renderApp: false,
      showBlockingDialog: false,
      preserveWorkspaceBehindGate: false,
    },
  );

  // 2. 启动首帧检查中：不渲染首页，避免触发业务 IPC
  assert.deepEqual(
    resolveLicenseGateDecision({
      hasElectronApi: true,
      loading: true,
      snapshot: null,
      inActiveWorkSession: false,
    }),
    {
      stage: 'checking',
      renderApp: false,
      showBlockingDialog: false,
      preserveWorkspaceBehindGate: false,
    },
  );

  // 3. 已授权（ACTIVE / EXPIRING_SOON）：不弹授权框，直接进入编辑器
  for (const status of ['ACTIVE', 'EXPIRING_SOON'] as const) {
    assert.deepEqual(
      resolveLicenseGateDecision({
        hasElectronApi: true,
        loading: false,
        snapshot: { licensed: true, status },
        inActiveWorkSession: false,
      }),
      {
        stage: 'authorized',
        renderApp: true,
        showBlockingDialog: false,
        preserveWorkspaceBehindGate: false,
      },
    );
  }

  // 4. 未授权或失效（进入前）：不挂载首页，强制弹出不可关闭激活弹框
  const blockedStatuses: EditorLicenseStatus[] = [
    'UNLICENSED',
    'EXPIRED',
    'NOT_YET_VALID',
    'MACHINE_MISMATCH',
    'CLOCK_ROLLBACK',
    'INVALID_SIGNATURE',
  ];
  for (const status of blockedStatuses) {
    assert.deepEqual(
      resolveLicenseGateDecision({
        hasElectronApi: true,
        loading: false,
        snapshot: { licensed: false, status },
        inActiveWorkSession: false,
      }),
      {
        stage: 'blocked-entry',
        renderApp: false,
        showBlockingDialog: true,
        preserveWorkspaceBehindGate: false,
      },
    );
  }

  // 5. 运行途中授权失效：保留底层内存工作台并覆盖强制弹框防丢稿
  assert.deepEqual(
    resolveLicenseGateDecision({
      hasElectronApi: true,
      loading: false,
      snapshot: { licensed: false, status: 'EXPIRED' },
      inActiveWorkSession: true,
    }),
    {
      stage: 'blocked-in-session',
      renderApp: true,
      showBlockingDialog: true,
      preserveWorkspaceBehindGate: true,
    },
  );

  // 6. 8 种状态 UI 文案完备 + 工具栏按钮元数据
  for (const status of ['ACTIVE', 'EXPIRING_SOON', ...blockedStatuses] as EditorLicenseStatus[]) {
    const ui = getEditorLicenseStatusUi(status);
    assert.ok(ui.label.length > 0 && ui.headline.length > 0 && ui.guidance.length > 0);
  }
  const soonBtn = getLicenseToolbarButtonMeta({
    licensed: true,
    status: 'EXPIRING_SOON',
    edition: 'EDITOR_PRO',
    remainingDays: 12,
    expiringSoon: true,
  });
  assert.equal(soonBtn.expiringSoon, true);
  assert.equal(soonBtn.label, '授权余 12 天');

  const okBtn = getLicenseToolbarButtonMeta({
    licensed: true,
    status: 'ACTIVE',
    edition: 'EDITOR_STANDARD',
    remainingDays: 200,
    expiringSoon: false,
  });
  assert.equal(okBtn.expiringSoon, false);
  assert.equal(okBtn.label, '授权信息');

  // 7. 文件预检与错误解包
  assert.equal(validateLicenseFileMeta({ name: 'demo.lic', size: 256 }).ok, true);
  assert.equal(validateLicenseFileMeta({ name: 'demo.pdf', size: 256 }).ok, false);
  assert.equal(validateLicenseFileMeta({ name: 'demo.lic', size: 0 }).ok, false);
  assert.equal(validateLicenseFileMeta({ name: 'demo.lic', size: 65537 }).ok, false);
  assert.equal(precheckLicenseKeyInput('CDP-LIC-V2.abc.def').ok, true);
  assert.equal(precheckLicenseKeyInput('INVALID').ok, false);
  assert.equal(
    extractLicenseErrorMessage(new Error("Error invoking remote method 'scene:save': Error: [EDITOR_LICENSE_REQUIRED] 未授权")),
    '[EDITOR_LICENSE_REQUIRED] 未授权',
  );
});

test('构建脚本自动复制内置公钥并支持构建期 ZENDING_EDITOR_PUBLIC_KEY_FILE 覆盖', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'zending-ts-license-key-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  mkdirSync(path.join(root, 'electron', 'license'), { recursive: true });
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({ type: 'module' }));
  writeFileSync(
    path.join(root, 'tsconfig.node.json'),
    JSON.stringify({
      compilerOptions: {
        composite: true,
        target: 'ES2022',
        module: 'NodeNext',
        moduleResolution: 'NodeNext',
        outDir: 'dist-electron',
        rootDir: 'electron',
        types: [],
        skipLibCheck: true,
      },
      include: ['electron/**/*.ts'],
    }),
  );
  writeFileSync(path.join(root, 'electron', 'main.ts'), 'export const ok = true;\n');
  writeFileSync(
    path.join(root, 'electron', 'license', 'editor-license-public.key'),
    '# default key\nDEFAULT_SPKI_KEY\n',
  );

  const prevEnv = process.env.ZENDING_EDITOR_PUBLIC_KEY_FILE;
  t.after(() => {
    if (prevEnv === undefined) delete process.env.ZENDING_EDITOR_PUBLIC_KEY_FILE;
    else process.env.ZENDING_EDITOR_PUBLIC_KEY_FILE = prevEnv;
  });

  // 1. 默认复制内置公钥
  delete process.env.ZENDING_EDITOR_PUBLIC_KEY_FILE;
  const r1 = runTypeScript({ root, mode: 'electron', stdio: 'pipe' });
  assert.equal(r1.status, 0, r1.stderr);
  assert.equal(
    readFileSync(path.join(root, 'dist-electron', 'license', 'editor-license-public.key'), 'utf8'),
    '# default key\nDEFAULT_SPKI_KEY\n',
  );

  // 2. 构建期环境变量覆盖复制正式公钥
  const customKeyPath = path.join(root, 'release-public.key');
  writeFileSync(customKeyPath, '# release key\nRELEASE_SPKI_KEY\n');
  process.env.ZENDING_EDITOR_PUBLIC_KEY_FILE = customKeyPath;
  const r2 = runTypeScript({ root, mode: 'electron', stdio: 'pipe' });
  assert.equal(r2.status, 0, r2.stderr);
  assert.equal(
    readFileSync(path.join(root, 'dist-electron', 'license', 'editor-license-public.key'), 'utf8'),
    '# release key\nRELEASE_SPKI_KEY\n',
  );

  // 3. 覆盖路径不存在时构建明确失败
  process.env.ZENDING_EDITOR_PUBLIC_KEY_FILE = path.join(root, 'missing.key');
  const r3 = runTypeScript({ root, mode: 'electron', stdio: 'pipe' });
  assert.notEqual(r3.status, 0);
  assert.match(r3.stderr ?? '', /指定的授权公钥文件不存在/);
});

test('安全红线静态审计：零私钥残留、零跳过授权后门、全仓 IPC 统一经 trustedEditorIpc、Web Viewer 零耦合', () => {
  const electronFiles = walkFiles(path.join(REPO_ROOT, 'electron'), ['.ts', '.cts', '.key']);
  const srcFiles = walkFiles(path.join(REPO_ROOT, 'src'), ['.ts', '.tsx']);

  const forbiddenPattern =
    /BEGIN [A-Z ]*PRIVATE KEY|SKIP_LICENSE|BYPASS_LICENSE|DISABLE_LICENSE|LICENSE_BYPASS|NO_LICENSE/;
  for (const file of [...electronFiles, ...srcFiles]) {
    const content = readFileSync(file, 'utf8');
    assert.equal(
      forbiddenPattern.test(content),
      false,
      `文件包含违禁私钥或授权绕过后门关键字：${path.relative(REPO_ROOT, file)}`,
    );
  }

  // electron/ 下除 trustedEditorIpc.ts 外绝不直接从 'electron' 导入 ipcMain
  for (const file of electronFiles) {
    const rel = path.relative(REPO_ROOT, file).replaceAll('\\', '/');
    if (rel === 'electron/ipc/trustedEditorIpc.ts' || !rel.endsWith('.ts')) continue;
    const content = readFileSync(file, 'utf8');
    const directIpcMain = /import\s+\{[^}]*\bipcMain\b[^}]*\}\s+from\s+['"]electron['"]/.test(content);
    assert.equal(directIpcMain, false, `${rel} 不得绕过 trustedEditorIpc 直接导入 ipcMain`);
  }

  // 发布态 Web Viewer（src/player/ 与 vite.viewer.config.ts）完全不引入任何授权校验代码
  const viewerFiles = [
    ...walkFiles(path.join(REPO_ROOT, 'src', 'player'), ['.ts', '.tsx']),
    path.join(REPO_ROOT, 'vite.viewer.config.ts'),
  ];
  for (const file of viewerFiles) {
    const content = readFileSync(file, 'utf8');
    assert.equal(
      /editorLicense|EditorLicenseDialog|licenseUiUtils/.test(content),
      false,
      `发布态 Web Viewer 不应耦合桌面端商业授权：${path.relative(REPO_ROOT, file)}`,
    );
  }
});
