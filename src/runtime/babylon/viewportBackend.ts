import type { SceneDocument } from '../../editor/model/SceneDocument';
import type { ModelAssetTemplate, ModelGeneratorTarget } from '../../editor/model/components';

export type ViewportBackend = 'webgl' | 'webgpu';
export type WebGpuSnapshotRenderingMode = 'off' | 'standard' | 'fast';
export type ViewportBackendResolveOptions = {
  allowNativeShadows?: boolean;
  allowStaticChartMarkers?: boolean;
  webgpuViewerShowcaseMode?: boolean;
  allowManagedSelectionOutline?: boolean;
};
export type WebGpuCompatibilityReport = {
  readonly nativeShadowsEnabled: boolean;
  readonly bakedGiEnabled: boolean;
  readonly hasUnsupportedEffects: boolean;
  readonly hasScriptModels: boolean;
  readonly snapshotRenderingEligible: boolean;
  readonly hardBlockers: readonly string[];
  readonly experimentalOverrides: readonly string[];
  readonly showcaseModeEligible?: boolean;
  readonly managedSelectionOutlineAllowed?: boolean;
};
export type ViewportBackendDecision = {
  requested: ViewportBackend;
  backend: ViewportBackend;
  reasons: readonly string[];
  compatibilityReport?: WebGpuCompatibilityReport;
};

/** 后端选择只作用于本次视口，不写回场景或改变任何画质默认值。 */
export function readRequestedViewportBackend(search = globalThis.location?.search ?? ''): ViewportBackend {
  return new URLSearchParams(search).get('backend') === 'webgpu' ? 'webgpu' : 'webgl';
}

/** 从 URL 查询参数读取实验性 WebGPU Snapshot Rendering 模式，缺省或非法值返回 off。 */
export function readRequestedWebGpuSnapshotMode(search = globalThis.location?.search ?? ''): WebGpuSnapshotRenderingMode {
  const value = new URLSearchParams(search).get('snapshotRendering');
  if (value === 'standard' || value === 'fast') return value;
  return 'off';
}

/** 从 URL 查询参数读取实验性 WebGPU 兼容覆写开关（默认全 false）。 */
export function readRequestedWebGpuOptions(search = globalThis.location?.search ?? ''): ViewportBackendResolveOptions {
  const p = new URLSearchParams(search);
  const o: ViewportBackendResolveOptions = {
    allowNativeShadows: p.get('webgpuAllowShadows') === '1',
    allowStaticChartMarkers: p.get('webgpuAllowStaticChartMarkers') === '1',
  };
  if (p.get('webgpuViewerShowcaseMode') === '1') o.webgpuViewerShowcaseMode = true;
  if (p.get('webgpuAllowSelectionOutline') === '1') o.allowManagedSelectionOutline = true;
  return o;
}

/** 只放行可明确识别的原生 glTF 资产；未知包内脚本不能靠加载后报错来判兼容。 */
function isNativeModel(model: ModelAssetTemplate): boolean {
  return !model.scriptAssets?.length
    && !model.parameterScriptMetadata?.length
    && !model.animationScriptMetadata?.length
    && !model.sourceSnapshot?.composition
    && /\.(?:glb|gltf)(?:$|[?#])/i.test(model.sourcePath || model.sourceUrl);
}

/** Editor 与 Player 共用创建前判定，包含当前未显示但之后可能激活的效果和生成模板。 */
export function resolveViewportBackend(
  document: SceneDocument,
  requested = readRequestedViewportBackend(),
  options?: ViewportBackendResolveOptions,
): ViewportBackendDecision {
  if (requested === 'webgl') return { requested, backend: 'webgl', reasons: [] };
  const reasons = new Set<string>();
  const experimentalOverrides = new Set<string>();
  const lighting = document.sceneSettings.lighting;
  const nativeShadowsEnabled = Boolean(lighting.shadows.enabled);
  const bakedGiEnabled = Boolean(lighting.bake.enabled && lighting.result);
  let hasUnsupportedEffects = false;
  let hasScriptModels = false;

  const showcase = options?.webgpuViewerShowcaseMode === true;
  const allowOutline = (options?.allowManagedSelectionOutline === true || showcase) && !bakedGiEnabled;
  // 当前 EnvironmentAndSkyboxController 将已启用的阴影统一接入 hybrid 缓存。
  if (nativeShadowsEnabled) {
    if ((options?.allowNativeShadows === true || showcase) && !bakedGiEnabled) {
      experimentalOverrides.add('实验性允许无烘焙 GI 场景在 WebGPU 下使用原生阴影');
    } else {
      reasons.add('混合阴影缓存需要 WebGL');
    }
  }
  if (allowOutline) experimentalOverrides.add('允许受管 SelectionOutlineLayer');
  if (bakedGiEnabled) reasons.add('烘焙光照插件及有限 Mip 贴图需要 WebGL');
  if (document.sceneSettings.modelEntrance?.enabled) {
    hasUnsupportedEffects = true;
    reasons.add('模型入场材质插件尚未纳入 WebGPU 兼容范围');
  }
  const inspectTarget = (target: ModelGeneratorTarget | null): void => {
    if (target?.kind === 'composition') {
      hasUnsupportedEffects = true;
      reasons.add('组合生成模板需要保留完整 WebGL 运行时');
    }
    if (target?.kind === 'model' && !isNativeModel(target.modelAsset)) {
      hasScriptModels = true;
      reasons.add('模型生成模板包含脚本或未确认的资产格式');
    }
  };
  for (const id of document.entityIds) {
    const entity = document.entities[id];
    if (!entity) continue;
    const components = entity.components;
    if (entity.composition) {
      hasUnsupportedEffects = true;
      reasons.add('组合资源需要保留完整 WebGL 运行时');
    }
    if (components.poiEffect) {
      hasUnsupportedEffects = true;
      reasons.add('POI 特效包含 WebGL 自定义材质路径');
    }
    if (components.alarmManager) {
      hasUnsupportedEffects = true;
      reasons.add('告警可能延迟激活自定义材质效果');
    }
    if (components.chartMarker) {
      if (options?.allowStaticChartMarkers === true && !bakedGiEnabled) {
        experimentalOverrides.add('实验性允许静态图表立标在 WebGPU 下运行');
      } else {
        hasUnsupportedEffects = true;
        reasons.add('图表立标尚未纳入 WebGPU 兼容范围');
      }
    }
    if (components.modelAsset && !isNativeModel(components.modelAsset)) {
      hasScriptModels = true;
      reasons.add('模型包含脚本或未确认的资产格式');
    }
    if (components.modelArray) {
      hasUnsupportedEffects = true;
      reasons.add('旧版隐藏模型阵列尚未纳入 WebGPU 兼容范围');
    }
    if (components.modelGenerator) {
      inspectTarget(components.modelGenerator.defaultTarget);
      for (const rule of components.modelGenerator.rules) inspectTarget(rule.target);
    }
  }
  const hardBlockers = [...reasons];
  const backend: ViewportBackend = hardBlockers.length ? 'webgl' : 'webgpu';
  const compatibilityReport: WebGpuCompatibilityReport = {
    nativeShadowsEnabled,
    bakedGiEnabled,
    hasUnsupportedEffects,
    hasScriptModels,
    snapshotRenderingEligible: backend === 'webgpu' && !hasUnsupportedEffects && !hasScriptModels,
    hardBlockers,
    experimentalOverrides: [...experimentalOverrides],
    showcaseModeEligible: !bakedGiEnabled && !hasUnsupportedEffects && !hasScriptModels,
    managedSelectionOutlineAllowed: allowOutline,
  };
  return { requested, backend, reasons: hardBlockers, compatibilityReport };
}
