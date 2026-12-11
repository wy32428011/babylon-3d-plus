import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

const root = new URL('../../', import.meta.url);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('.') && context.parentURL?.startsWith(root.href)) {
      const candidate = new URL(specifier, context.parentURL);
      if (!existsSync(candidate) && existsSync(new URL(`${candidate.href}.ts`))) {
        return next(`${candidate.href}.ts`, context);
      }
      if (
        !existsSync(candidate)
        && candidate.href.endsWith('.js')
        && existsSync(new URL(candidate.href.replace(/\.js$/, '.ts')))
      ) {
        return next(candidate.href.replace(/\.js$/, '.ts'), context);
      }
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (/\.(png|jpg|jpeg|webp|svg|bin|env|wasm)(\?.*)?$/i.test(url)) {
      return { format: 'module', shortCircuit: true, source: `export default ${JSON.stringify(url)};` };
    }
    if (url.startsWith(root.href) && url.endsWith('.ts') && !url.includes('/node_modules/')) {
      return {
        format: 'module',
        shortCircuit: true,
        source: ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
          compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
        }).outputText,
      };
    }
    return next(url, context);
  },
});

const { resolveSsaoTextureSamples } = await import('../../src/runtime/babylon/SceneSsaoRuntime.ts');
const {
  ENVIRONMENT_TARGET_ANISOTROPIC_FILTERING_LEVEL,
  SceneEnvironmentRuntime,
  applyEnvironmentMaterialAntiAliasing,
  isEnvironmentAnisotropicTextureEligible,
  resolveEnvironmentAnisotropicFilteringLevel,
} = await import('../../src/runtime/babylon/SceneEnvironmentRuntime.ts');
const { EnvironmentAssetContainerCache } = await import(
  '../../src/runtime/babylon/environmentAssetContainerCache.ts'
);
const { normalizeSceneAppearanceConfig } = await import(
  '../../electron/shared/sceneLightingConfig.ts'
);
hooks.deregister();

const {
  AssetContainer,
  CubeTexture,
  Material,
  MeshBuilder,
  MultiMaterial,
  NullEngine,
  PBRMaterial,
  RawTexture,
  Scene,
  StandardMaterial,
  Texture,
} = await import('@babylonjs/core');

const ssaoSource = readFileSync(
  new URL('../../src/runtime/babylon/SceneSsaoRuntime.ts', import.meta.url),
  'utf8',
);
const appearanceSource = readFileSync(
  new URL('../../src/runtime/babylon/SceneAppearanceRuntime.ts', import.meta.url),
  'utf8',
);

function transpileWithoutImports(source: string, filename: string): string {
  const ast = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  assert.equal(ast.parseDiagnostics.length, 0);
  const body = ast.statements
    .filter((node) => !ts.isImportDeclaration(node))
    .map((node) => node.getText(ast).replace(/^export /, ''))
    .join('\n');
  return ts.transpileModule(body, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
  }).outputText;
}

const combinedRuntimeCode = [
  transpileWithoutImports(ssaoSource, 'SceneSsaoRuntime.ts'),
  transpileWithoutImports(appearanceSource, 'SceneAppearanceRuntime.ts'),
  '({ SceneSsaoRuntime, SceneAppearanceRuntime, resolveSsaoTextureSamples, resolveBloomMsaaSamples });',
].join('\n');

function createObservable<T = unknown>() {
  const observers = new Set<{ callback: (value: T) => void; remove: () => void }>();
  return {
    observers,
    add(callback: (value: T) => void) {
      const token = {
        callback,
        remove() {
          observers.delete(token);
        },
      };
      observers.add(token);
      return token;
    },
    remove(token: { callback: (value: T) => void; remove: () => void }) {
      return observers.delete(token);
    },
    notify(value: T) {
      for (const token of [...observers]) token.callback(value);
    },
  };
}

type MockCamera = { name: string; postProcessOrder: string[] };

function createWebGL2AppearanceFixture({
  supportSSAO2 = true,
  supportMSAA = true,
  maxMSAASamples = 8,
  initialCamera = true,
  lazyPrePass = false,
}: {
  supportSSAO2?: boolean;
  supportMSAA?: boolean;
  maxMSAASamples?: number;
  initialCamera?: boolean;
  lazyPrePass?: boolean;
} = {}) {
  let maxSamples = maxMSAASamples;
  let ssaoSupported = supportSSAO2;
  let msaaSupported = supportMSAA;
  const beforeRender = createObservable<unknown>();
  const contextRestored = createObservable<unknown>();

  const ssaoPipelines: Array<{
    name: string;
    samples: number;
    textureSamples: number;
    sampleWrites: number[];
    textureSampleWrites: number[];
    cameras: MockCamera[];
    disposed: boolean;
  }> = [];
  const bloomPipelines: Array<{
    name: string;
    samples: number;
    fxaaEnabled: boolean;
    bloomWeight: number;
    cameras: MockCamera[];
    disposed: boolean;
  }> = [];
  const fxaaPasses: Array<{
    name: string;
    camera: MockCamera | null;
    disposed: boolean;
  }> = [];

  const cameraA: MockCamera = { name: 'camera-a', postProcessOrder: [] };
  const cameraB: MockCamera = { name: 'camera-b', postProcessOrder: [] };

  const prePassRenderer = {
    samples: 1,
    dirtyCount: 0,
    markAsDirty() {
      this.dirtyCount += 1;
    },
  };

  const engine = {
    webGLVersion: 2,
    get _features() {
      return { supportSSAO2: ssaoSupported, supportMSAA: msaaSupported };
    },
    getCaps() {
      return { drawBuffersExtension: true, maxMSAASamples: maxSamples };
    },
    createMultipleRenderTarget() {},
    createRawTexture() {},
    setTextureFromPostProcessOutput() {},
    onContextRestoredObservable: contextRestored,
  };

  const image = {
    applyByPostProcess: false,
    exposure: 1,
    contrast: 1,
    toneMappingEnabled: false,
    toneMappingType: 0,
  };
  const clearColor = {
    r: 0.1,
    g: 0.1,
    b: 0.1,
    a: 1,
    clone() {
      return { r: this.r, g: this.g, b: this.b, a: this.a };
    },
    set(r: number, g: number, b: number, a: number) {
      this.r = r;
      this.g = g;
      this.b = b;
      this.a = a;
    },
    copyFrom(other: { r: number; g: number; b: number; a: number }) {
      this.set(other.r, other.g, other.b, other.a);
    },
  };

  const attachTag = (camera: MockCamera | null, tag: string) => {
    if (!camera) return;
    camera.postProcessOrder.push(tag);
  };
  const detachTag = (camera: MockCamera | null, tag: string) => {
    if (!camera) return;
    camera.postProcessOrder = camera.postProcessOrder.filter((item) => item !== tag);
  };

  const scene: {
    clearColor: typeof clearColor;
    imageProcessingConfiguration: typeof image;
    activeCamera: MockCamera | null;
    onBeforeRenderObservable: typeof beforeRender;
    prePassRenderer: typeof prePassRenderer | null;
    postProcessRenderPipelineManager: {
      attachCamerasToRenderPipeline: (name: string, cameras: MockCamera | MockCamera[]) => void;
      detachCamerasFromRenderPipeline: (name: string, cameras: MockCamera | MockCamera[]) => void;
    };
    getEngine: () => typeof engine;
  } = {
    clearColor,
    imageProcessingConfiguration: image,
    activeCamera: initialCamera ? cameraA : null,
    onBeforeRenderObservable: beforeRender,
    prePassRenderer: lazyPrePass ? null : prePassRenderer,
    postProcessRenderPipelineManager: {
      attachCamerasToRenderPipeline(name, cameras) {
        const list = Array.isArray(cameras) ? cameras : [cameras];
        if (lazyPrePass && list.length > 0 && !scene.prePassRenderer) {
          prePassRenderer.samples = 1;
          scene.prePassRenderer = prePassRenderer;
        }
        for (const cam of list) attachTag(cam, name);
      },
      detachCamerasFromRenderPipeline(name, cameras) {
        const list = Array.isArray(cameras) ? cameras : [cameras];
        for (const cam of list) detachTag(cam, name);
      },
    },
    getEngine: () => engine,
  };

  class MockSSAO2RenderingPipeline {
    static get IsSupported() {
      return ssaoSupported;
    }
    name: string;
    _samples = 8;
    _textureSamples = 1;
    sampleWrites: number[] = [];
    textureSampleWrites: number[] = [];
    cameras: MockCamera[];
    disposed = false;
    constructor(name: string, _scene: unknown, _ratio: unknown, cameras: MockCamera[]) {
      this.name = name;
      this.cameras = [...cameras];
      if (cameras.length > 0) {
        scene.postProcessRenderPipelineManager.attachCamerasToRenderPipeline(name, cameras);
      }
      ssaoPipelines.push(this);
    }
    get samples() {
      return this._samples;
    }
    set samples(value: number) {
      this._samples = value;
      this.sampleWrites.push(value);
    }
    get textureSamples() {
      return this._textureSamples;
    }
    set textureSamples(value: number) {
      this._textureSamples = value;
      this.textureSampleWrites.push(value);
      if (scene.prePassRenderer) scene.prePassRenderer.samples = value;
    }
    dispose() {
      this.disposed = true;
      for (const cam of [cameraA, cameraB]) detachTag(cam, this.name);
    }
  }

  class MockDefaultRenderingPipeline {
    name: string;
    samples = 1;
    fxaaEnabled = false;
    bloomEnabled = false;
    bloomThreshold = 0.9;
    bloomKernel = 64;
    bloomWeight = 0.15;
    cameras: MockCamera[] = [];
    disposed = false;
    constructor(name: string) {
      this.name = name;
      image.applyByPostProcess = true;
      bloomPipelines.push(this);
    }
    addCamera(camera: MockCamera) {
      this.cameras.push(camera);
      attachTag(camera, this.name);
    }
    removeCamera(camera: MockCamera) {
      this.cameras = this.cameras.filter((c) => c !== camera);
      detachTag(camera, this.name);
    }
    dispose() {
      this.disposed = true;
      for (const cam of this.cameras) detachTag(cam, this.name);
      this.cameras = [];
    }
  }

  class MockFxaaPostProcess {
    name: string;
    camera: MockCamera | null;
    disposed = false;
    constructor(name: string, _options: unknown, camera: MockCamera | null) {
      this.name = name;
      this.camera = camera;
      attachTag(camera, name);
      fxaaPasses.push(this);
    }
    dispose(camera?: MockCamera) {
      this.disposed = true;
      detachTag(camera ?? this.camera, this.name);
    }
  }

  const Effect = {
    prototype: {
      setTextureFromPostProcessOutput() {},
    },
  };

  const api = runInNewContext(combinedRuntimeCode, {
    SSAO2RenderingPipeline: MockSSAO2RenderingPipeline,
    DefaultRenderingPipeline: MockDefaultRenderingPipeline,
    FxaaPostProcess: MockFxaaPostProcess,
    Effect,
    ImageProcessingConfiguration: { TONEMAPPING_ACES: 1 },
    Color3: {
      FromHexString(value: string) {
        return {
          r: parseInt(value.slice(1, 3), 16) / 255,
          g: parseInt(value.slice(3, 5), 16) / 255,
          b: parseInt(value.slice(5, 7), 16) / 255,
        };
      },
    },
    refreshSceneLightingMaterialDrawCaches() {},
  }) as {
    SceneSsaoRuntime: new (scene: unknown, onRecreated?: () => void) => {
      sync: (mode: 'off' | 'balanced' | 'high') => boolean;
      setTextureSamples: (samples: number | null) => void;
      setSamples: (samples: number | null) => void;
      getConfiguredTextureSamples: () => number;
      getState: () => { requested: boolean; active: boolean; mode: string; reason: string };
      dispose: () => void;
    };
    SceneAppearanceRuntime: new (scene: unknown) => {
      sync: (appearance: ReturnType<typeof normalizeSceneAppearanceConfig>) => void;
      getBloomMsaaState: () => { requested: boolean; configuredSamples: number; active: boolean; reason: string };
      getSsaoState: () => { requested: boolean; active: boolean; mode: string; reason: string };
      getSsaoTextureSamples: () => number;
      getSsaoFxaaState: () => { active: boolean };
      dispose: () => void;
    };
  };

  return {
    ...api,
    scene,
    engine,
    cameraA,
    cameraB,
    prePassRenderer,
    ssaoPipelines,
    bloomPipelines,
    fxaaPasses,
    beforeRender,
    contextRestored,
    setCapabilities(patch: { supportSSAO2?: boolean; supportMSAA?: boolean; maxMSAASamples?: number }) {
      if (patch.supportSSAO2 !== undefined) ssaoSupported = patch.supportSSAO2;
      if (patch.supportMSAA !== undefined) msaaSupported = patch.supportMSAA;
      if (patch.maxMSAASamples !== undefined) maxSamples = patch.maxMSAASamples;
    },
  };
}

test('resolveSsaoTextureSamples 正确按硬件 maxMSAASamples 夹紧且默认启用 4x', () => {
  assert.equal(resolveSsaoTextureSamples(null, true, 8), 4);
  assert.equal(resolveSsaoTextureSamples(null, true, 4), 4);
  assert.equal(resolveSsaoTextureSamples(null, true, 3), 2);
  assert.equal(resolveSsaoTextureSamples(null, true, 2), 2);
  assert.equal(resolveSsaoTextureSamples(null, true, 1), 1);
  assert.equal(resolveSsaoTextureSamples(null, true, 0), 1);
  assert.equal(resolveSsaoTextureSamples(null, true, Number.NaN), 1);
  assert.equal(resolveSsaoTextureSamples(null, false, 8), 1);
  assert.equal(resolveSsaoTextureSamples(4, true, 2), 2);
  assert.equal(resolveSsaoTextureSamples(2, true, 8), 2);
  assert.equal(resolveSsaoTextureSamples(1, true, 8), 1);
});

test('SceneSsaoRuntime 开启 SSAO2 时保留 16/24 AO 采样数，同时通过 textureSamples 启用最高 4x MSAA', () => {
  const f = createWebGL2AppearanceFixture({ maxMSAASamples: 8 });
  const ssao = new f.SceneSsaoRuntime(f.scene);

  ssao.sync('balanced');
  assert.equal(f.ssaoPipelines.length, 1);
  const balanced = f.ssaoPipelines[0];
  assert.equal(balanced.samples, 16, 'balanced 档 AO 核采样点必须保持 16');
  assert.equal(balanced.textureSamples, 4, 'balanced 档必须通过 textureSamples 启用 4x MSAA');
  assert.equal(f.prePassRenderer.samples, 4);
  assert.equal(ssao.getConfiguredTextureSamples(), 4);
  assert.deepEqual(
    { ...ssao.getState() },
    {
      requested: true,
      active: true,
      mode: 'balanced',
      reason: 'active',
    },
  );

  // 显式调用 setTextureSamples / 兼容 setSamples 只更新 textureSamples，绝不破坏 samples=16
  ssao.setSamples(2);
  assert.equal(balanced.samples, 16);
  assert.equal(balanced.textureSamples, 2);
  assert.equal(f.prePassRenderer.samples, 2);

  ssao.setTextureSamples(null);
  assert.equal(balanced.samples, 16);
  assert.equal(balanced.textureSamples, 4, '传 null 应恢复默认 4x MSAA');

  // 切换到 high 档位：AO 采样升至 24，MSAA 仍为 4x
  ssao.sync('high');
  assert.equal(f.ssaoPipelines.length, 2);
  const high = f.ssaoPipelines[1];
  assert.equal(balanced.disposed, true);
  assert.equal(high.samples, 24, 'high 档 AO 核采样点必须保持 24');
  assert.equal(high.textureSamples, 4);

  // 上下文恢复后按新硬件能力夹紧到 2x，仍不破坏 samples=24
  f.setCapabilities({ maxMSAASamples: 2 });
  f.contextRestored.notify(f.engine);
  const restored = f.ssaoPipelines[2];
  assert.equal(restored.samples, 24);
  assert.equal(restored.textureSamples, 2);

  ssao.dispose();
  assert.equal(f.beforeRender.observers.size, 0);
  assert.equal(f.contextRestored.observers.size, 0);
});

test('SceneSsaoRuntime 在延迟创建 PrePassRenderer 后首次挂载相机时仍正确同步 4x MSAA', () => {
  const f = createWebGL2AppearanceFixture({ initialCamera: false, lazyPrePass: true, maxMSAASamples: 4 });
  const ssao = new f.SceneSsaoRuntime(f.scene);

  ssao.sync('balanced');
  assert.equal(f.scene.prePassRenderer, null);
  assert.equal(f.ssaoPipelines[0].textureSamples, 4);

  // 相机随后就绪，触发懒创建 prePassRenderer（初始 samples=1），syncCamera 必须同步为 4
  f.scene.activeCamera = f.cameraA;
  f.beforeRender.notify(f.scene);
  assert.ok(f.scene.prePassRenderer);
  assert.equal(f.scene.prePassRenderer.samples, 4);
  assert.equal(f.ssaoPipelines[0].samples, 16);

  ssao.dispose();
});

test('SceneAppearanceRuntime 无后处理走原生 MSAA 零额外 RTT；仓储 SSAO 预设自动配 4x MSAA + 末端 FXAA 且顺序正确', () => {
  const f = createWebGL2AppearanceFixture({ maxMSAASamples: 8 });
  const appearance = new f.SceneAppearanceRuntime(f.scene);

  // 1. 默认无 SSAO 无 Bloom：零多余 RTT、零 FXAA、零观察者
  appearance.sync(normalizeSceneAppearanceConfig({ bloomEnabled: false }));
  assert.equal(f.ssaoPipelines.length, 0);
  assert.equal(f.bloomPipelines.length, 0);
  assert.equal(f.fxaaPasses.length, 0);
  assert.equal(f.beforeRender.observers.size, 0);
  assert.deepEqual({ ...appearance.getSsaoFxaaState() }, { active: false });

  // 2. 开启智慧仓储预设常见状态（ssaoMode='balanced', bloomEnabled=false）
  appearance.sync(normalizeSceneAppearanceConfig({ ssaoMode: 'balanced', bloomEnabled: false }));
  assert.equal(f.ssaoPipelines.length, 1);
  assert.equal(f.bloomPipelines.length, 0);
  assert.equal(f.fxaaPasses.length, 1);
  assert.equal(f.ssaoPipelines[0].samples, 16);
  assert.equal(f.ssaoPipelines[0].textureSamples, 4);
  assert.equal(appearance.getSsaoTextureSamples(), 4);
  assert.deepEqual({ ...appearance.getSsaoFxaaState() }, { active: true });
  assert.deepEqual(f.cameraA.postProcessOrder, ['sceneAppearanceSsao2', 'sceneAppearanceSsaoFxaa']);

  // 3. 切换相机：SSAO2 先挂载、独立 FXAA 后挂载，顺序仍为 SSAO2 -> FXAA 且旧相机清空
  f.scene.activeCamera = f.cameraB;
  f.beforeRender.notify(f.scene);
  assert.deepEqual(f.cameraA.postProcessOrder, []);
  assert.deepEqual(f.cameraB.postProcessOrder, ['sceneAppearanceSsao2', 'sceneAppearanceSsaoFxaa']);

  // 4. WebGL 上下文恢复重建 SSAO2：独立 FXAA 随之重排在 SSAO2 之后
  f.contextRestored.notify(f.engine);
  assert.deepEqual(f.cameraB.postProcessOrder, ['sceneAppearanceSsao2', 'sceneAppearanceSsaoFxaa']);

  // 5. 同时开启 Bloom（bloomMsaaEnabled 未开）：卸载独立 FXAA 防重复，SSAO 保持 4x MSAA 和 16 AO 采样
  appearance.sync(normalizeSceneAppearanceConfig({ ssaoMode: 'balanced', bloomEnabled: true }));
  assert.deepEqual({ ...appearance.getSsaoFxaaState() }, { active: false });
  assert.equal(f.bloomPipelines.length, 1);
  assert.equal(f.bloomPipelines[0].fxaaEnabled, true);
  assert.equal(f.bloomPipelines[0].samples, 1);
  assert.equal(f.ssaoPipelines.at(-1)!.samples, 16);
  assert.equal(f.ssaoPipelines.at(-1)!.textureSamples, 4);
  assert.deepEqual(f.cameraB.postProcessOrder, ['sceneAppearanceSsao2', 'sceneAppearanceBloom']);

  // 6. 开启 Bloom MSAA：两者对齐 4x，且 SSAO AO 核采样保持 16 不变
  appearance.sync(
    normalizeSceneAppearanceConfig({ ssaoMode: 'balanced', bloomEnabled: true, bloomMsaaEnabled: true }),
  );
  assert.equal(f.bloomPipelines[0].samples, 4);
  assert.equal(f.ssaoPipelines.at(-1)!.samples, 16);
  assert.equal(f.ssaoPipelines.at(-1)!.textureSamples, 4);

  // 6.5 SSAO2 切换档位重建 + 上下文恢复重建后，再切换 activeCamera 仍必须维持 SSAO2 -> Bloom 顺序
  appearance.sync(
    normalizeSceneAppearanceConfig({ ssaoMode: 'high', bloomEnabled: true, bloomMsaaEnabled: true }),
  );
  assert.deepEqual(f.cameraB.postProcessOrder, ['sceneAppearanceSsao2', 'sceneAppearanceBloom']);
  f.scene.activeCamera = f.cameraA;
  f.beforeRender.notify(f.scene);
  assert.deepEqual(f.cameraB.postProcessOrder, []);
  assert.deepEqual(f.cameraA.postProcessOrder, ['sceneAppearanceSsao2', 'sceneAppearanceBloom']);

  f.contextRestored.notify(f.engine);
  assert.deepEqual(f.cameraA.postProcessOrder, ['sceneAppearanceSsao2', 'sceneAppearanceBloom']);
  f.scene.activeCamera = f.cameraB;
  f.beforeRender.notify(f.scene);
  assert.deepEqual(f.cameraA.postProcessOrder, []);
  assert.deepEqual(f.cameraB.postProcessOrder, ['sceneAppearanceSsao2', 'sceneAppearanceBloom']);

  // 7. 关闭 Bloom 保留 SSAO：释放 Bloom 管线，SSAO 仍为 24 AO 采样 + 4x MSAA，并自动恢复末端 FXAA
  appearance.sync(normalizeSceneAppearanceConfig({ ssaoMode: 'high', bloomEnabled: false }));
  assert.equal(f.bloomPipelines[0].disposed, true);
  assert.equal(f.ssaoPipelines.at(-1)!.samples, 24);
  assert.equal(f.ssaoPipelines.at(-1)!.textureSamples, 4);
  assert.deepEqual({ ...appearance.getSsaoFxaaState() }, { active: true });
  assert.deepEqual(f.cameraB.postProcessOrder, ['sceneAppearanceSsao2', 'sceneAppearanceSsaoFxaa']);

  // 8. 全部关闭：彻底释放所有管线、FXAA 与观察者
  appearance.sync(normalizeSceneAppearanceConfig({ bloomEnabled: false }));
  assert.deepEqual(f.cameraB.postProcessOrder, []);
  assert.deepEqual({ ...appearance.getSsaoFxaaState() }, { active: false });
  assert.equal(f.beforeRender.observers.size, 0);

  appearance.dispose();
});

test('resolveEnvironmentAnisotropicFilteringLevel 正确按 maxAnisotropy 夹紧且不支持扩展时不降级为 0', () => {
  assert.equal(ENVIRONMENT_TARGET_ANISOTROPIC_FILTERING_LEVEL, 16);
  assert.equal(resolveEnvironmentAnisotropicFilteringLevel(16), 16);
  assert.equal(resolveEnvironmentAnisotropicFilteringLevel(32), 16);
  assert.equal(resolveEnvironmentAnisotropicFilteringLevel(8), 8);
  assert.equal(resolveEnvironmentAnisotropicFilteringLevel(4), 4);
  assert.equal(resolveEnvironmentAnisotropicFilteringLevel(1), 1);
  assert.equal(resolveEnvironmentAnisotropicFilteringLevel(0), null);
  assert.equal(resolveEnvironmentAnisotropicFilteringLevel(Number.NaN), null);
});

test('SceneEnvironmentRuntime 对工作副本 PBR 材质开启 Specular AA 与最高 16x 各向异性，且零污染源缓存与特殊纹理', async (t) => {
  const engine = new NullEngine();
  // 模拟 WebGL2 硬件 16x 各向异性能力
  engine.getCaps().maxAnisotropy = 16;
  const scene = new Scene(engine);
  const cache = new EnvironmentAssetContainerCache();
  t.after(() => {
    cache.dispose();
    scene.dispose();
    engine.dispose();
  });

  // 构造带多种材质/贴图类型的只读源容器
  const sourceContainer = new AssetContainer(scene);
  const roofMesh = MeshBuilder.CreateGround('roof-pv', { width: 4, height: 4 }, scene);
  const roofPbr = new PBRMaterial('MAT_Roof_Solar_PV', scene);
  const albedoTex = new Texture(null, scene, false, false, Texture.TRILINEAR_SAMPLINGMODE);
  const nearestTex = new Texture(null, scene, false, false, Texture.NEAREST_SAMPLINGMODE);
  const lightmapTex = new Texture(null, scene, false, false, Texture.BILINEAR_SAMPLINGMODE);
  lightmapTex.anisotropicFilteringLevel = 1;
  const reflectionCube = new CubeTexture('', scene);
  reflectionCube.anisotropicFilteringLevel = 1;
  roofPbr.albedoTexture = albedoTex;
  roofPbr.bumpTexture = nearestTex;
  roofPbr.lightmapTexture = lightmapTex;
  roofPbr.reflectionTexture = reflectionCube;
  roofMesh.material = roofPbr;

  const fenceMesh = MeshBuilder.CreatePlane('wire-fence', { size: 2 }, scene);
  const fencePbr = new PBRMaterial('MAT_ENV_WireMesh_Mask', scene);
  fencePbr.transparencyMode = Material.MATERIAL_ALPHATEST;
  fencePbr.alphaCutOff = 0.5;
  const fenceTex = RawTexture.CreateRGBATexture(new Uint8Array([255, 255, 255, 255]), 1, 1, scene);
  fencePbr.albedoTexture = fenceTex;
  fenceMesh.material = fencePbr;

  const standardMesh = MeshBuilder.CreateBox('standard-wall', { size: 2 }, scene);
  const wallStd = new StandardMaterial('wall-std', scene);
  const stdTex = new Texture(null, scene, false, false, Texture.TRILINEAR_SAMPLINGMODE);
  wallStd.diffuseTexture = stdTex;
  standardMesh.material = wallStd;

  for (const mesh of [roofMesh, fenceMesh, standardMesh]) {
    scene.removeMesh(mesh);
    sourceContainer.meshes.push(mesh);
    sourceContainer.rootNodes.push(mesh);
  }
  for (const mat of [roofPbr, fencePbr, wallStd]) {
    scene.removeMaterial(mat);
    sourceContainer.materials.push(mat);
  }
  for (const tex of [albedoTex, nearestTex, lightmapTex, reflectionCube, fenceTex, stdTex]) {
    scene.removeTexture(tex);
    sourceContainer.textures.push(tex);
  }

  const runtime = new SceneEnvironmentRuntime(scene, {
    resolveAssetUrl: (url) => url,
    loadAssetContainer: async (rootUrl, fileName) =>
      cache.acquireWorkingContainer({
        cacheKey: `${rootUrl}${fileName}`,
        scene,
        loadSource: async () => sourceContainer,
      }),
  });
  t.after(() => runtime.dispose());

  await runtime.apply(
    {
      packagePath: 'C:/fixture/factory57',
      lengthUnit: 'meter',
      unitScaleToMeters: 1,
      placementMode: 'scene-base',
      visible: true,
      opacity: 1,
      transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: 1 },
      activeVariantUrl: 'editor-asset://local/factory57.glb',
      variants: [
        {
          name: 'factory57',
          sourcePath: 'C:/fixture/factory57.glb',
          sourceUrl: 'editor-asset://local/factory57.glb',
        },
      ],
    },
    { requestId: null, autoAlign: false },
  );

  // 1. 验证源缓存容器完全未被污染
  assert.equal(roofPbr.enableSpecularAntiAliasing, false, '源容器 PBR 材质不能被污染');
  assert.equal(fencePbr.enableSpecularAntiAliasing, false, '源容器 ALPHATEST 材质不能被污染');
  assert.equal(albedoTex.anisotropicFilteringLevel, 4, '源容器贴图各向异性不能被污染');
  assert.equal(fenceTex.anisotropicFilteringLevel, 4);
  assert.equal(stdTex.anisotropicFilteringLevel, 4);

  // 2. 验证场景中已提交的工作副本材质均正确开启 Specular AA 与 16x 各向异性，且保持冻结
  const surfaces = runtime.getLightingSurfaces();
  const workingRoof = surfaces.find((s) => s.mesh.name === 'roof-pv')?.material as PBRMaterial;
  const workingFence = surfaces.find((s) => s.mesh.name === 'wire-fence')?.material as PBRMaterial;
  const workingWall = surfaces.find((s) => s.mesh.name === 'standard-wall')?.material as StandardMaterial;
  assert.ok(workingRoof && workingRoof !== roofPbr);
  assert.ok(workingFence && workingFence !== fencePbr);
  assert.ok(workingWall && workingWall !== wallStd);

  assert.equal(workingRoof.enableSpecularAntiAliasing, true);
  assert.equal(workingRoof.isFrozen, true);
  assert.equal(workingRoof.albedoTexture?.anisotropicFilteringLevel, 16);
  assert.equal(
    workingRoof.bumpTexture?.anisotropicFilteringLevel,
    4,
    'NEAREST 采样贴图不应强行提升各向异性',
  );
  assert.equal(
    workingRoof.lightmapTexture?.anisotropicFilteringLevel,
    1,
    'lightmapTexture 必须排除在外，保持 1',
  );
  assert.equal(
    workingRoof.reflectionTexture?.anisotropicFilteringLevel,
    1,
    'Cube/reflectionTexture 必须排除在外，保持 1',
  );

  // ALPHATEST 材质保留 transparencyMode 与 alphaCutOff，同时开启 Specular AA 与 16x 各向异性
  assert.equal(workingFence.enableSpecularAntiAliasing, true);
  assert.equal(workingFence.transparencyMode, Material.MATERIAL_ALPHATEST);
  assert.equal(workingFence.alphaCutOff, 0.5);
  assert.equal(workingFence.albedoTexture?.anisotropicFilteringLevel, 16);
  assert.equal(workingFence.isFrozen, true);

  // StandardMaterial 表面贴图同样提升至 16x
  assert.equal(workingWall.diffuseTexture?.anisotropicFilteringLevel, 16);

  // 3. 验证 MultiMaterial 子材质递归处理及已冻结材质解冻-修改-重冻与硬件上限 8 夹紧
  const subPbr = new PBRMaterial('sub-pbr', scene);
  const subTex = new Texture(null, scene, false, false, Texture.BILINEAR_SAMPLINGMODE);
  subPbr.albedoTexture = subTex;
  const subStd = new StandardMaterial('sub-std', scene);
  const subStdTex = new Texture(null, scene, false, false, Texture.TRILINEAR_SAMPLINGMODE);
  subStd.diffuseTexture = subStdTex;
  const multi = new MultiMaterial('env-multi', scene);
  multi.subMaterials = [subPbr, subStd];
  applyEnvironmentMaterialAntiAliasing([multi], 16);
  assert.equal(subPbr.enableSpecularAntiAliasing, true);
  assert.equal(subPbr.albedoTexture.anisotropicFilteringLevel, 16);
  assert.equal(subStd.diffuseTexture.anisotropicFilteringLevel, 16);
  multi.dispose(true, true);

  const frozenMat = new PBRMaterial('already-frozen', scene);
  const frozenTex = new Texture(null, scene, false, false, Texture.TRILINEAR_SAMPLINGMODE);
  frozenMat.albedoTexture = frozenTex;
  frozenMat.freeze();
  applyEnvironmentMaterialAntiAliasing([frozenMat], 8);
  assert.equal(frozenMat.enableSpecularAntiAliasing, true);
  assert.equal(frozenMat.isFrozen, true);
  assert.equal(frozenTex.anisotropicFilteringLevel, 8);
  assert.equal(isEnvironmentAnisotropicTextureEligible(nearestTex), false);
  assert.equal(isEnvironmentAnisotropicTextureEligible(reflectionCube), false);
  assert.equal(isEnvironmentAnisotropicTextureEligible(albedoTex), true);
  frozenMat.dispose(true, true);
});
