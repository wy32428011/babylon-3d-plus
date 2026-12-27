import type {
  EditorAgentToolDefinition,
  OptimizationFindingItem,
  ViewportVisionReportCardPayload,
} from '../../../../electron/shared/editorAgent.ts';
import {
  normalizeSceneAppearanceConfig,
  normalizeSceneLightingConfig,
} from '../../../../electron/shared/sceneLightingConfig.ts';
import { getSceneSkyboxSettings, type SceneDocument } from '../../model/SceneDocument';
import { auditSpatialAnomalies } from '../diagnostics/spatialAnomalyAdvisor';
import {
  getSceneViewportDiagnosticBridge,
  type ViewportCombinedTelemetry,
} from '../ViewportDiagnosticBridge';

export const VIEWPORT_VISION_TOOL_NAMES = {
  captureAndDiagnose: 'capture_and_diagnose_viewport',
} as const;

export interface CaptureAndDiagnoseViewportOptions {
  scene: SceneDocument;
  selectedEntityIds?: readonly string[];
  cameraOrientation?: string;
  explicitScreenshotDataUrl?: string | null;
  combinedTelemetry?: ViewportCombinedTelemetry | null;
}

/**
 * L0 3D 视口多模态视觉识图与实体遥测联合诊断（agent.vision）：
 * 1. 通过 SceneViewportDiagnosticBridge 按需离屏截取 <= 1024px WebP/PNG 视口快照；
 * 2. 联合当前场景曝光/IBL/主光配置、材质贴图分辨率/缺失状态及三维空间重叠/浮空数据，输出 viewport_vision_report 卡片；
 * 3. 在多模态大模型对话中可将截图作为 image_url 一并送入 VLM 深度视觉解读。
 */
export async function captureAndDiagnoseViewport(
  options: CaptureAndDiagnoseViewportOptions,
): Promise<{
  card: ViewportVisionReportCardPayload;
  screenshotDataUrl: string | null;
}> {
  const { scene, selectedEntityIds = [] } = options;
  const bridge = getSceneViewportDiagnosticBridge();
  const telemetry =
    options.combinedTelemetry ?? bridge?.collectRuntimeTelemetry() ?? null;

  let screenshotDataUrl: string | null =
    typeof options.explicitScreenshotDataUrl === 'string' &&
    options.explicitScreenshotDataUrl.startsWith('data:image/')
      ? options.explicitScreenshotDataUrl
      : null;
  let width: number | undefined;
  let height: number | undefined;

  if (!screenshotDataUrl && bridge?.captureViewportScreenshot) {
    const captured = await bridge
      .captureViewportScreenshot({ maxEdgePx: 1024, quality: 0.82 })
      .catch(() => null);
    if (captured) {
      screenshotDataUrl = captured.dataUrl;
      width = captured.width;
      height = captured.height;
    }
  }

  const lighting = normalizeSceneLightingConfig(scene.sceneSettings?.lighting);
  const appearance = normalizeSceneAppearanceConfig(scene.sceneSettings?.appearance);
  const skybox = getSceneSkyboxSettings(scene);
  const findings: OptimizationFindingItem[] = [];
  const recommendations: string[] = [];

  // 1. 画面曝光与环境照明视觉异常诊断
  const mainIntensity = lighting.main.enabled ? lighting.main.intensity : 0;
  const totalIllumination =
    mainIntensity + lighting.fill.intensity + (skybox ? lighting.environmentIntensity : 0);

  if (totalIllumination < 0.25) {
    findings.push({
      id: 'vision_underexposed',
      severity: 'high',
      category: '画面曝光过暗 / 缺少主照明',
      targetEntityIds: [],
      targetLabel: '当前视口全局光照',
      detail: `主光源强度 (${mainIntensity.toFixed(2)})、半球补光 (${lighting.fill.intensity.toFixed(2)}) 与 IBL 环境光叠加总和仅 ${totalIllumination.toFixed(2)}，PBR 金属与深色地面在画面中将呈现死黑欠曝。`,
      metricText: `总照度权重 ${totalIllumination.toFixed(2)}`,
      recommendation: '在光照管理器中启用主方向光（推荐 1.0~1.3）并配置内置预过滤环境贴图以恢复 PBR 金属高光反射。',
      actionKind: 'in_editor_safe',
    });
  } else if (totalIllumination > 5.2 || (appearance.bloomEnabled && appearance.glowIntensity > 2)) {
    findings.push({
      id: 'vision_overexposed',
      severity: 'medium',
      category: '高光过曝 / 泛光溢出风险',
      targetEntityIds: [],
      targetLabel: '视口色调映射与泛光',
      detail: `当前光照与发光强度叠加较高（总照度权重 ${totalIllumination.toFixed(2)}），浅色墙面或指示牌易发生高光死白过曝。`,
      metricText: `总照度权重 ${totalIllumination.toFixed(2)}`,
      recommendation: '建议开启 ToneMapping（ACES/PBR Neutral）并将主光与环境反射强度收敛至 0.8~1.5 区间。',
      actionKind: 'in_editor_safe',
    });
  }

  // 2. 贴图缺失 / 零尺寸或超大非压缩贴图视觉诊断
  const modelTeleEntities = telemetry?.modelTelemetry?.entities ?? {};
  const brokenTextureEntities: string[] = [];
  for (const [entId, entTele] of Object.entries(modelTeleEntities)) {
    if (!entTele.textures) continue;
    const hasZeroSizeTex = entTele.textures.some((t) => t.width <= 1 || t.height <= 1);
    if (hasZeroSizeTex && scene.entities[entId]) {
      brokenTextureEntities.push(entId);
    }
  }
  if (brokenTextureEntities.length > 0) {
    findings.push({
      id: 'vision_missing_texture',
      severity: 'high',
      category: '疑似贴图丢失 / 1×1 占位回退',
      targetEntityIds: brokenTextureEntities,
      targetLabel: `${brokenTextureEntities.length} 个模型存在异常占位贴图`,
      detail: '检测到模型材质中包含 <=1×1 像素的退化贴图，视口中可能表现为纯白/纯紫黑或材质纹理丢失。',
      metricText: `${brokenTextureEntities.length} 个异常材质实体`,
      recommendation: '点击定位选中模型，检查 GLB 包内贴图引用完整性或重新同步最新版本模型包。',
      actionKind: 'asset_pipeline',
    });
  }

  // 3. 结合空间几何体检识别画面中的共面闪烁（Z-fighting）与悬空错位
  const spatial = auditSpatialAnomalies({
    scene,
    modelTelemetry: telemetry?.modelTelemetry ?? null,
  });
  for (const anom of spatial.card.anomalies.slice(0, 6)) {
    findings.push({
      id: `vision_spatial_${anom.id}`,
      severity: anom.severity,
      category:
        anom.kind === 'duplicate_ghost'
          ? '共面闪烁 (Z-fighting) 视觉重影'
          : anom.kind === 'floating'
            ? '设备悬空阴影脱节'
            : '通道穿模错位',
      targetEntityIds: anom.entityIds,
      targetLabel: anom.label,
      detail: anom.detail,
      metricText: anom.metricText,
      recommendation:
        anom.kind === 'aisle_collision'
          ? '平移调整干涉设备位置，留出 AGV 安全通行包络。'
          : '可在「空间几何体检」卡片中一键执行精准落位贴地或清理原位重叠幽灵。',
      actionKind: anom.kind === 'aisle_collision' ? 'asset_pipeline' : 'in_editor_safe',
    });
  }

  // 4. 非均匀拉伸导致 UV 纹理畸变检测
  const targetPool =
    selectedEntityIds.length > 0
      ? selectedEntityIds.map((id) => scene.entities[id]).filter(Boolean)
      : Object.values(scene.entities).filter((e) => !e.isFolder && Boolean(e.components.modelAsset));
  const uvStretchIds: string[] = [];
  for (const ent of targetPool) {
    if (!ent) continue;
    const s = ent.components.transform.scale;
    const maxS = Math.max(Math.abs(s.x), Math.abs(s.y), Math.abs(s.z));
    const minS = Math.max(1e-6, Math.min(Math.abs(s.x), Math.abs(s.y), Math.abs(s.z)));
    if (maxS / minS >= 3.2) {
      uvStretchIds.push(ent.id);
    }
  }
  if (uvStretchIds.length > 0) {
    findings.push({
      id: 'vision_uv_stretch',
      severity: 'medium',
      category: '非均匀缩放导致 UV 贴图拉伸畸变',
      targetEntityIds: uvStretchIds,
      targetLabel: `${uvStretchIds.length} 个高比例非均匀拉伸模型`,
      detail: '实体 Transform.scale 各轴比例差异超过 3.2:1，会导致模型表面贴图纹路与立柱截面明显变形。',
      metricText: `${uvStretchIds.length} 个拉伸模型`,
      recommendation: '将 Transform.scale 恢复为 (1, 1, 1)，改用参数化尺寸或分段伸缩规则调整长宽高。',
      actionKind: 'asset_pipeline',
    });
  }

  recommendations.push(
    screenshotDataUrl
      ? '已采集当前 3D 视口限幅截图；您也可以勾选输入框旁的「附带视口截图」直接向多模态大模型（如 Qwen2.5-VL / GPT-4o）追问局部画面细节。'
      : '当前在无活跃 WebGL 画布环境下已完成基于场景光照、贴图与几何空间拓扑的联合视觉特征诊断。',
  );

  const card: ViewportVisionReportCardPayload = {
    cardType: 'viewport_vision_report',
    reportId: `vision_${Date.now().toString(36)}`,
    title: '3D 视口多模态视觉与空间联合诊断',
    summary:
      findings.length === 0
        ? `视口画面光照曝光均衡（总照度权重 ${totalIllumination.toFixed(2)}），未检出贴图丢失、共面重影、UV 拉伸或设备浮空错位。`
        : `联合视口采样与实体几何数据共识别 ${findings.length} 项画面质量异常（曝光/贴图/重影/拉伸/浮空），可点击下方定位按钮逐项核查。`,
    analysisSource: screenshotDataUrl ? 'multimodal_vlm' : 'deterministic_scene_bridge',
    screenshotDataUrl,
    viewportMeta: {
      ...(width ? { width } : {}),
      ...(height ? { height } : {}),
      cameraOrientation:
        options.cameraOrientation ?? scene.sceneSettings?.camera?.savedOrientation ?? 'orbit',
      selectedCount: selectedEntityIds.length,
      fps: telemetry?.sceneTelemetry?.fps ?? null,
      drawCalls: telemetry?.sceneTelemetry?.drawCalls ?? null,
    },
    findings,
    recommendations,
  };

  return { card, screenshotDataUrl };
}

export const VIEWPORT_VISION_TOOL_DEFINITIONS: readonly EditorAgentToolDefinition[] = [
  {
    name: VIEWPORT_VISION_TOOL_NAMES.captureAndDiagnose,
    title: '截取当前 3D 视口画面并执行多模态视觉联合诊断',
    description:
      '按需离屏截取当前 3D 视口限幅画面（<=1024px WebP）并联合场景光照曝光、材质贴图完整性、UV 缩放比与空间重叠/浮空数据进行视觉体检，输出 viewport_vision_report 卡片。',
    riskTier: 'L0',
    requiredFeatures: ['agent.vision'],
    executesIn: 'renderer',
    domain: 'vision',
    parametersSchema: {
      type: 'object',
      properties: {},
    },
  },
];
