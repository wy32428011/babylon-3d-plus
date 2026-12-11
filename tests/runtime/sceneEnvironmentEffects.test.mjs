import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import ts from 'typescript';

const root = new URL('../../', import.meta.url);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('.') && context.parentURL?.startsWith(root.href)) {
      const candidate = new URL(specifier, context.parentURL);
      if (!existsSync(candidate) && existsSync(new URL(candidate.href + '.ts'))) return next(candidate.href + '.ts', context);
      if (!existsSync(candidate) && candidate.href.endsWith('.js') && existsSync(new URL(candidate.href.replace(/\.js$/, '.ts')))) return next(candidate.href.replace(/\.js$/, '.ts'), context);
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.startsWith(root.href) && url.endsWith('.ts')) return { format: 'module', shortCircuit: true, source: ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText };
    return next(url, context);
  },
});
const { SceneEnvironmentEffects } = await import('../../src/runtime/babylon/effects/SceneEnvironmentEffects.ts');
const { TargetModelEffects } = await import('../../src/runtime/babylon/effects/TargetModelEffects.ts');
const { createDefaultPoiEffectComponent } = await import('../../src/editor/model/poiEffect.ts');
const { createTechBlueNightTheme, SCENE_THEME_PRESETS } = await import('../../src/editor/model/sceneTheme.ts');
const { SceneLightRigRuntime } = await import('../../src/runtime/babylon/SceneLightRigRuntime.ts');
const { getSceneLightingConfig } = await import('../../electron/shared/sceneLightingConfig.ts');
hooks.deregister();
const { NullEngine, Scene, ArcRotateCamera, Vector3, MeshBuilder, HemisphericLight, Color3, StandardMaterial, TransformNode } = await import('@babylonjs/core');
function setup(t) {
  const engine = new NullEngine(); const scene = new Scene(engine);
  const camera = new ArcRotateCamera('camera', 1, 1, 20, Vector3.Zero(), scene);
  const target = MeshBuilder.CreateBox('target', {}, scene);
  let runtime = false;
  const effects = new SceneEnvironmentEffects(scene, id => id === 'target' ? target : null, () => runtime);
  t.after(() => { effects.dispose(); scene.dispose(); engine.dispose(); });
  return { scene, camera, target, effects, start: () => { runtime = true; } };
}
test('雾和昼夜关闭后恢复原始灯光，单实例优先且零透明度关闭雾', t => {
  const { scene, effects } = setup(t);
  const light = new HemisphericLight('light', Vector3.Up(), scene); light.intensity = 1.7;
  const day = createDefaultPoiEffectComponent('day-night'); day.visual.progress = 1;
  const fog = createDefaultPoiEffectComponent('environment-fog');
  effects.sync('day', day, true); effects.sync('fog', fog, true); effects.tick(0.1);
  assert.ok(light.intensity < 0.2); assert.equal(scene.fogMode, Scene.FOGMODE_LINEAR);
  fog.visual.opacity = 0; effects.tick(0.1); assert.equal(scene.fogMode, Scene.FOGMODE_NONE);
  effects.sync('day', day, false); effects.disposeMissing(new Set()); effects.tick(0);
  assert.equal(light.intensity, 1.7); assert.equal(scene.environmentIntensity, 1);
  assert.equal(scene.fogMode, Scene.FOGMODE_NONE);
});
test('目标跟随只在运行时生效，移动目标后镜头跟随，关闭后恢复', t => {
  const { effects, camera, target, start } = setup(t);
  const pose = { alpha:camera.alpha,beta:camera.beta,radius:camera.radius,target:camera.target.clone() };
  const config = createDefaultPoiEffectComponent('target-follow'); config.visual.targetEntityId = 'target';
  effects.sync('follow', config, true); effects.tick(.1); assert.equal(camera.radius,20);
  start(); target.position.x = 10; effects.tick(.1); assert.equal(camera.target.x,10);
  target.position.x = 20; effects.tick(.1); assert.ok(camera.target.x > 10);
  effects.sync('follow',config,false); effects.tick(.1);
  assert.equal(camera.radius,pose.radius); assert.deepEqual(camera.target.asArray(),pose.target.asArray());
});
test('用户调整或其他镜头控制器接管后，不再被跟随覆盖', t => {
  const { effects,camera,start,target } = setup(t); start();
  const config = createDefaultPoiEffectComponent('target-follow'); config.visual.targetEntityId='target';
  effects.sync('f',config,true); effects.tick(.1);
  camera.setTarget(new Vector3(30,0,0)); camera.alpha = 2.5; target.position.x=100;
  effects.tick(.1); assert.equal(camera.target.x,30); assert.equal(camera.alpha,2.5);
  effects.disposeMissing(new Set()); effects.tick(.1); assert.equal(camera.target.x,30);
});

test('昼夜效果激活期间编辑灯光，关闭后保留新配置', t => {
  const {scene,effects}=setup(t);
  const light = new HemisphericLight('editable-light',Vector3.Up(),scene);
  const config=createDefaultPoiEffectComponent('day-night');config.visual.progress=1;
  effects.sync('day',config,true);effects.tick(.1);
  light.intensity=2;scene.environmentIntensity=.6;
  effects.tick(.1);
  assert.ok(Math.abs(light.intensity-.16)<.000001);
  effects.sync('day',config,false);effects.tick(.1);
  assert.equal(light.intensity,2);assert.equal(scene.environmentIntensity,.6);
});


test('作业灯保持亮度，统一策略禁用及恢复昼夜能力', t => {
 const {scene,effects}=setup(t);
 const fill=new HemisphericLight('fill',Vector3.Up(),scene);fill.intensity=1;
 const work=new HemisphericLight('work',Vector3.Up(),scene);work.intensity=1.5;work.metadata={nightBehavior:'keep'};
 const day=createDefaultPoiEffectComponent('day-night');day.visual.progress=1;
 effects.sync('day',day,true);effects.tick(.1);
 assert.equal(effects.isDayNightCycleActive(),true);
 assert.ok(fill.intensity<.1);assert.equal(work.intensity,1.5);
 effects.setGlobalLightingControl(false);fill.intensity=.42;scene.environmentIntensity=.3;effects.tick(.1);
 assert.equal(effects.isDayNightCycleActive(),false);
 assert.equal(fill.intensity,.42);assert.equal(scene.environmentIntensity,.3);assert.equal(work.intensity,1.5);
 effects.setGlobalLightingControl(true);effects.tick(.1);assert.ok(fill.intensity<.05);assert.equal(work.intensity,1.5);
});
test('显式雾组件关闭后恢复最新的主题雾而非旧场景雾', t => {
  const { scene, effects } = setup(t);
  const fog = createDefaultPoiEffectComponent('environment-fog');
  effects.sync('fog', fog, true);
  effects.tick(.1);
  effects.setAppearanceFog({ ...createTechBlueNightTheme(), fogStart: 180, fogEnd: 700 });
  effects.tick(.1);
  effects.setAppearanceFog({ ...createTechBlueNightTheme(), fogStart: 220, fogEnd: 900 });
  effects.sync('fog', fog, false);
  effects.tick(.1);
  assert.equal(scene.fogStart, 220);
  assert.equal(scene.fogEnd, 900);
});

for (const order of ['fog-theme-clear-theme-clear-fog', 'fog-theme-clear-fog-clear-theme', 'theme-fog-clear-theme-clear-fog']) {
  test('雾组件和主题按任意顺序释放后恢复唯一原始基线：' + order, t => {
    const { scene, effects } = setup(t);
    scene.fogStart = 11;
    scene.fogEnd = 1111;
    scene.fogDensity = 0.01;
    const initial = { mode: scene.fogMode, color: scene.fogColor.asArray(), start: scene.fogStart, end: scene.fogEnd, density: scene.fogDensity };
    const fog = createDefaultPoiEffectComponent('environment-fog');
    const theme = { ...createTechBlueNightTheme(), fogEnabled: false };
    const startFog = () => { effects.sync('fog', fog, true); effects.tick(.1); };
    const stopFog = () => { effects.sync('fog', fog, false); effects.tick(.1); };
    const startTheme = () => { effects.setAppearanceFog(theme); effects.tick(.1); };
    const stopTheme = () => { effects.setAppearanceFog(null); effects.tick(.1); };
    if (order.startsWith('theme')) { startTheme(); startFog(); }
    else { startFog(); startTheme(); }
    assert.equal(scene.fogMode, Scene.FOGMODE_LINEAR, '显式雾优先于主题关闭雾的设置');
    if (order.includes('clear-fog-clear-theme')) {
      stopFog();
      assert.equal(scene.fogMode, Scene.FOGMODE_NONE, '关闭显式雾后恢复主题无雾状态');
      stopTheme();
    } else {
      stopTheme();
      assert.equal(scene.fogMode, Scene.FOGMODE_LINEAR, '停用主题不能提前移除显式雾');
      stopFog();
    }
    assert.deepEqual({ mode: scene.fogMode, color: scene.fogColor.asArray(), start: scene.fogStart, end: scene.fogEnd, density: scene.fogDensity }, initial);
  });
}

test('旧场景迁移的照明参数配合显式策略暂停昼夜，重新允许后恢复基线', t => {
  const { scene, effects } = setup(t);
  const fill = new HemisphericLight('EditorLight', Vector3.Up(), scene); fill.intensity = 1.4;
  scene.environmentIntensity = .85;
  const runtime = new SceneLightRigRuntime(scene);
  t.after(() => runtime.dispose());
  const day = createDefaultPoiEffectComponent('day-night');
  day.visual.loop = true; day.visual.duration = 4;
  effects.sync('day', day, true);
  effects.tick(1);
  assert.ok(Math.abs(fill.intensity - 1.4 * .54) < 1e-6);
  effects.setGlobalLightingControl(false);
  for (const preset of SCENE_THEME_PRESETS) {
    runtime.sync(getSceneLightingConfig({ sceneSettings: { theme: preset.settings, shadows: preset.shadows } }));
    effects.setAppearanceFog(preset.settings);
    for (let i = 0; i < 3; i++) effects.tick(.5);
    assert.equal(fill.intensity, preset.shadows.fillIntensity);
    assert.equal(runtime.mainLight.intensity, preset.shadows.sunIntensity);
    assert.equal(scene.environmentIntensity, preset.settings.environmentIntensity);
    assert.equal(effects.getStatus('day').status, 'occupied');
  }
  runtime.dispose();
  effects.setGlobalLightingControl(true); effects.setAppearanceFog(null); effects.tick(1);
  assert.ok(Math.abs(fill.intensity - 1.4 * .08) < 1e-6);
  assert.ok(Math.abs(scene.environmentIntensity - .85 * .08) < 1e-6);
  assert.equal(effects.getStatus('day').status, 'active');
  effects.sync('day', day, false); effects.tick(.1);
  assert.equal(fill.intensity, 1.4);
  assert.equal(scene.environmentIntensity, .85);
});

test('显式雾覆盖五套主题，释放后恢复每套最新雾配置且完全停用回到原始值', t => {
  const { scene, effects } = setup(t);
  scene.fogStart = 29; scene.fogEnd = 1900; scene.fogDensity = .032;
  const baseline = { mode: scene.fogMode, color: scene.fogColor.asArray(), start: scene.fogStart, end: scene.fogEnd, density: scene.fogDensity };
  const fog = createDefaultPoiEffectComponent('environment-fog');
  fog.primaryColor = '#eeaabb'; fog.visual.radius = 37;
  for (const preset of SCENE_THEME_PRESETS) {
    effects.sync('fog', fog, true); effects.tick(.1);
    effects.setAppearanceFog(preset.settings); effects.tick(.1);
    assert.equal(scene.fogMode, Scene.FOGMODE_LINEAR);
    assert.equal(scene.fogStart, fog.visual.radius);
    assert.deepEqual(scene.fogColor.asArray(), Color3.FromHexString(fog.primaryColor).asArray());
    effects.sync('fog', fog, false); effects.tick(.1);
    assert.equal(scene.fogMode, preset.settings.fogEnabled ? Scene.FOGMODE_LINEAR : Scene.FOGMODE_NONE);
    assert.equal(scene.fogStart, preset.settings.fogStart);
    assert.equal(scene.fogEnd, preset.settings.fogEnd);
    assert.deepEqual(scene.fogColor.asArray(), Color3.FromHexString(preset.settings.fogColor).asArray());
  }
  effects.setAppearanceFog(null); effects.tick(.1);
  assert.deepEqual({ mode: scene.fogMode, color: scene.fogColor.asArray(), start: scene.fogStart, end: scene.fogEnd, density: scene.fogDensity }, baseline);
});

test('TargetModelEffects 在 local 坐标系零缩放奇异矩阵下不产生 NaN 平面且同帧复用缓存一致', t => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const target = new TransformNode('target', scene);
  const mesh = MeshBuilder.CreateBox('body', {}, scene);
  mesh.parent = target;
  mesh.material = new StandardMaterial('source-material', scene);
  const runtime = new TargetModelEffects(scene, id => id === 'target' ? target : null);
  t.after(() => { runtime.dispose(); scene.dispose(); engine.dispose(); });
  const readUniforms = () => {
    const values = new Map();
    const updateFloat4 = mesh.material._uniformBuffer.updateFloat4;
    mesh.material._uniformBuffer.updateFloat4 = (name, ...value) => values.set(name, value);
    try { mesh.material._callbackPluginEventHardBindForSubMesh({ subMesh: mesh.subMeshes[0] }); }
    finally { mesh.material._uniformBuffer.updateFloat4 = updateFloat4; }
    return values;
  };
  const fx = {
    ...createDefaultPoiEffectComponent('model-scan'),
    enabled: true,
    visual: { ...createDefaultPoiEffectComponent('model-scan').visual, targetEntityId: 'target', axis: 'y' },
    configuration: { parameters: { coordinateSpace: 'local', axis: 'y' } },
  };
  target.scaling.set(0, 0, 0);
  runtime.sync('scan', fx, true);
  const planeZero = readUniforms().get('dtEffectPlane');
  assert.ok(planeZero.every(Number.isFinite), '奇异世界矩阵不得向着色器写入 NaN/Infinity');
  assert.deepEqual(planeZero, [0, 1, 0, 0]);

  target.scaling.set(1, 2, 1);
  target.position.set(0, 4, 0);
  runtime.tick(0.016);
  const localPlane = readUniforms().get('dtEffectPlane');
  assert.ok(localPlane.every(Number.isFinite));
  assert.ok(Math.abs(localPlane[1] - 0.5) < 1e-6 && Math.abs(localPlane[3] + 2) < 1e-6);
  assert.deepEqual(readUniforms().get('dtEffectPlane'), localPlane);
});
