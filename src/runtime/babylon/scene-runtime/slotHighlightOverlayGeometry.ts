import { Constants } from '@babylonjs/core/Engines/constants.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { Color3 } from '@babylonjs/core/Maths/math.color.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import type { Scene } from '@babylonjs/core/scene.js';
import type { SlotHighlightStyleSettings } from '../../../editor/model/sceneSlotInteraction';
import type { LocatorSlotHighlightOverlay } from './sceneRuntimeTypes';

export type SlotHighlightBoxSize = {
  readonly x: number;
  readonly y: number;
  readonly z: number;
};

export type SlotHighlightBoxSegment = {
  readonly size: readonly [number, number, number];
  readonly center: readonly [number, number, number];
};

/** 边框厚度相对单格最小边长的最大占比（20%），防止极小货格糊成实心块。 */
export const SLOT_HIGHLIGHT_MAX_THICKNESS_RATIO = 0.2;
/** 填充透明度低于该阈值时不创建填充网格，减少透明片元开销。 */
export const SLOT_HIGHLIGHT_FILL_ALPHA_EPSILON = 0.001;
/** 柔和光晕同心外扩合并壳层数（合并为单个 Mesh，仍仅 1 次 Draw Call）。 */
export const SLOT_HIGHLIGHT_GLOW_SHELL_COUNT = 5;
/** 光晕材质在 ALPHA_ADD 下的基础透明度系数（配合双面 5 层归一化顶点权重）。 */
const SLOT_HIGHLIGHT_GLOW_BASE_ALPHA_SCALE = 0.32;
/** 与货架钢梁/货箱表面共面时的轻微深度偏移，降低 Z-Fighting。 */
const SLOT_HIGHLIGHT_DEPTH_Z_OFFSET = -1;

// 与 Babylon CreateBoxVertexData 完全一致的标准单位盒顶点、法线与索引（正面朝外）。
const UNIT_BOX_POSITIONS: readonly number[] = [
  1, -1, 1, -1, -1, 1, -1, 1, 1, 1, 1, 1,
  1, 1, -1, -1, 1, -1, -1, -1, -1, 1, -1, -1,
  1, 1, -1, 1, -1, -1, 1, -1, 1, 1, 1, 1,
  -1, 1, 1, -1, -1, 1, -1, -1, -1, -1, 1, -1,
  -1, 1, 1, -1, 1, -1, 1, 1, -1, 1, 1, 1,
  1, -1, 1, 1, -1, -1, -1, -1, -1, -1, -1, 1,
];

const UNIT_BOX_NORMALS: readonly number[] = [
  0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1,
  0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1,
  1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0,
  -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0,
  0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0,
  0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0,
];

const UNIT_BOX_INDICES: readonly number[] = [
  0, 1, 2, 0, 2, 3,
  4, 5, 6, 4, 6, 7,
  8, 9, 10, 8, 10, 11,
  12, 13, 14, 12, 14, 15,
  16, 17, 18, 16, 18, 19,
  20, 21, 22, 20, 22, 23,
];

const UNIT_BOX_VERTEX_COUNT = 24;

/** 预先计算并归一化的 5 层光晕高斯衰减权重，确保外缘平滑消散且总和恒为 1。 */
const GLOW_SHELL_WEIGHTS: readonly number[] = (() => {
  const raw: number[] = [];
  let sum = 0;
  for (let i = 0; i < SLOT_HIGHLIGHT_GLOW_SHELL_COUNT; i += 1) {
    const progress = (i + 1) / SLOT_HIGHLIGHT_GLOW_SHELL_COUNT;
    const weight = Math.exp(-2.8 * progress * progress) * (1 - 0.55 * progress);
    raw.push(weight);
    sum += weight;
  }
  return raw.map((weight) => weight / sum);
})();

/** 生成高亮样式签名；仅高亮视觉字段变化时触发 overlay 重建，避免聚焦调参引发闪烁。 */
export function createSlotHighlightStyleSignature(style: SlotHighlightStyleSettings): string {
  return [
    style.occlusionMode,
    style.occludedOpacity.toFixed(4),
    style.edgeColor.toLowerCase(),
    style.edgeOpacity.toFixed(4),
    style.edgeThicknessMeters.toFixed(4),
    style.fillColor.toLowerCase(),
    style.fillOpacity.toFixed(4),
    style.sizeScale.toFixed(4),
    style.glowEnabled ? '1' : '0',
    style.glowColor.toLowerCase(),
    style.glowIntensity.toFixed(4),
    style.glowSpreadMeters.toFixed(4),
    style.pulseEnabled ? '1' : '0',
    style.pulseSpeed.toFixed(4),
  ].join('|');
}

/** 计算经过安全上限保护后的实际边框粗细：不超过单格最小边的 20%。 */
export function resolveEffectiveSlotEdgeThickness(
  size: SlotHighlightBoxSize,
  requestedThicknessMeters: number,
): number {
  const minDimension = Math.max(1e-4, Math.min(size.x, size.y, size.z));
  const safeRequested =
    Number.isFinite(requestedThicknessMeters) && requestedThicknessMeters > 0
      ? requestedThicknessMeters
      : 0.008;
  const maxAllowed = minDimension * SLOT_HIGHLIGHT_MAX_THICKNESS_RATIO;
  return Math.max(1e-4, Math.min(safeRequested, maxAllowed));
}

/**
 * 构建 12 条无缝衔接、零角点重叠的立方体棱段：
 * - 4 条 X 方向棱两端各延伸 t/2（总长 sizeX + t），完整占据 8 个 t×t×t 角块；
 * - 4 条 Y 方向棱与 4 条 Z 方向棱精确内接角块内表面（长 sizeY - t / sizeZ - t），
 *   彻底消除 8 个角点缺口，同时避免三棱在角点重叠导致 Z-Fighting 或叠加亮斑。
 */
export function buildSeamlessFrameEdgeSegments(
  size: SlotHighlightBoxSize,
  thickness: number,
): SlotHighlightBoxSegment[] {
  const hx = size.x / 2;
  const hy = size.y / 2;
  const hz = size.z / 2;
  const t = Math.max(1e-4, thickness);
  const lenX = size.x + t;
  const lenY = Math.max(0, size.y - t);
  const lenZ = Math.max(0, size.z - t);

  const segments: SlotHighlightBoxSegment[] = [
    { size: [lenX, t, t], center: [0, -hy, -hz] },
    { size: [lenX, t, t], center: [0, -hy, hz] },
    { size: [lenX, t, t], center: [0, hy, -hz] },
    { size: [lenX, t, t], center: [0, hy, hz] },
  ];
  if (lenY > 1e-6) {
    segments.push(
      { size: [t, lenY, t], center: [-hx, 0, -hz] },
      { size: [t, lenY, t], center: [hx, 0, -hz] },
      { size: [t, lenY, t], center: [-hx, 0, hz] },
      { size: [t, lenY, t], center: [hx, 0, hz] },
    );
  }
  if (lenZ > 1e-6) {
    segments.push(
      { size: [t, t, lenZ], center: [-hx, -hy, 0] },
      { size: [t, t, lenZ], center: [hx, -hy, 0] },
      { size: [t, t, lenZ], center: [-hx, hy, 0] },
      { size: [t, t, lenZ], center: [hx, hy, 0] },
    );
  }
  return segments;
}

function appendBoxToBuffers(
  positions: number[],
  normals: number[],
  indices: number[],
  colors: number[] | null,
  segment: SlotHighlightBoxSegment,
  vertexAlpha: number,
): void {
  const baseVertex = positions.length / 3;
  const sx = segment.size[0] / 2;
  const sy = segment.size[1] / 2;
  const sz = segment.size[2] / 2;
  const cx = segment.center[0];
  const cy = segment.center[1];
  const cz = segment.center[2];

  for (let v = 0; v < UNIT_BOX_VERTEX_COUNT; v += 1) {
    const offset = v * 3;
    positions.push(
      cx + UNIT_BOX_POSITIONS[offset] * sx,
      cy + UNIT_BOX_POSITIONS[offset + 1] * sy,
      cz + UNIT_BOX_POSITIONS[offset + 2] * sz,
    );
    normals.push(
      UNIT_BOX_NORMALS[offset],
      UNIT_BOX_NORMALS[offset + 1],
      UNIT_BOX_NORMALS[offset + 2],
    );
    if (colors) {
      colors.push(1, 1, 1, vertexAlpha);
    }
  }
  for (let i = 0; i < UNIT_BOX_INDICES.length; i += 1) {
    indices.push(baseVertex + UNIT_BOX_INDICES[i]);
  }
}

/** 将 12 条无缝边框棱段合并为一份单 Mesh VertexData（零临时 Mesh 分配）。 */
export function createSlotFrameVertexData(
  size: SlotHighlightBoxSize,
  thickness: number,
): VertexData {
  const segments = buildSeamlessFrameEdgeSegments(size, thickness);
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  for (const segment of segments) {
    appendBoxToBuffers(positions, normals, indices, null, segment, 1);
  }
  const vertexData = new VertexData();
  vertexData.positions = positions;
  vertexData.normals = normals;
  vertexData.indices = indices;
  return vertexData;
}

/** 生成与单格尺寸一致的填充盒 VertexData。 */
export function createSlotFillVertexData(size: SlotHighlightBoxSize): VertexData {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  appendBoxToBuffers(
    positions,
    normals,
    indices,
    null,
    { size: [size.x, size.y, size.z], center: [0, 0, 0] },
    1,
  );
  const vertexData = new VertexData();
  vertexData.positions = positions;
  vertexData.normals = normals;
  vertexData.indices = indices;
  return vertexData;
}

/**
 * 构建多层同心渐扩柔和外晕的合并 VertexData：
 * - 5 层由内到外平滑扩展，每层采用无缝零角点重叠棱段；
 * - 通过顶点色 alpha 编码高斯衰减权重，搭配 ALPHA_ADD + disableDepthWrite 形成柔和光晕，
 *   无需额外 RTT、不阻断 FrameGraph，且 100% 跟随本体深度遮挡。
 */
export function createSlotGlowVertexData(
  size: SlotHighlightBoxSize,
  edgeThickness: number,
  spreadMeters: number,
): VertexData {
  const minDimension = Math.max(1e-4, Math.min(size.x, size.y, size.z));
  const effectiveSpread = Math.max(1e-4, Math.min(spreadMeters, minDimension * 0.45));
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const colors: number[] = [];

  for (let shellIndex = 0; shellIndex < SLOT_HIGHLIGHT_GLOW_SHELL_COUNT; shellIndex += 1) {
    const progress = (shellIndex + 1) / SLOT_HIGHLIGHT_GLOW_SHELL_COUNT;
    const shellThickness = edgeThickness + 2 * effectiveSpread * Math.pow(progress, 1.15);
    const weight = GLOW_SHELL_WEIGHTS[shellIndex];
    const segments = buildSeamlessFrameEdgeSegments(size, shellThickness);
    for (const segment of segments) {
      appendBoxToBuffers(positions, normals, indices, colors, segment, weight);
    }
  }

  const vertexData = new VertexData();
  vertexData.positions = positions;
  vertexData.normals = normals;
  vertexData.indices = indices;
  vertexData.colors = colors;
  return vertexData;
}

/** 计算给定光晕强度与倍率（脉冲/透视）下的光晕材质透明度。 */
export function computeSlotGlowMaterialAlpha(glowIntensity: number, multiplier = 1): number {
  const raw = glowIntensity * SLOT_HIGHLIGHT_GLOW_BASE_ALPHA_SCALE * multiplier;
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  return Math.min(0.999, raw);
}

/** 计算指定时刻与速度下的呼吸脉冲倍率（光晕与填充平滑正弦调制）。 */
export function computeSlotHighlightPulseFactors(
  elapsedSeconds: number,
  pulseSpeed: number,
): { glowFactor: number; fillFactor: number } {
  const safeSpeed = Number.isFinite(pulseSpeed) && pulseSpeed > 0 ? pulseSpeed : 1.2;
  const wave = 0.5 + 0.5 * Math.sin(elapsedSeconds * safeSpeed * Math.PI * 2);
  return {
    glowFactor: 0.65 + 0.55 * wave,
    fillFactor: 0.72 + 0.43 * wave,
  };
}

/** 在不重建网格、零对象分配的前提下应用呼吸脉冲调制到指定 overlay。 */
export function applySlotHighlightOverlayPulse(
  overlay: LocatorSlotHighlightOverlay,
  pulseSpeed: number,
  elapsedSeconds: number,
): void {
  const { glowFactor, fillFactor } = computeSlotHighlightPulseFactors(elapsedSeconds, pulseSpeed);
  const { fillAlpha, glowIntensity, occludedOpacity } = overlay.pulseBase;
  if (overlay.fillMaterial) {
    overlay.fillMaterial.alpha = Math.min(1, fillAlpha * fillFactor);
  }
  if (overlay.occludedFillMaterial) {
    overlay.occludedFillMaterial.alpha = Math.min(1, fillAlpha * occludedOpacity * fillFactor);
  }
  if (overlay.glowMaterial) {
    overlay.glowMaterial.alpha = computeSlotGlowMaterialAlpha(glowIntensity, glowFactor);
  }
  if (overlay.occludedGlowMaterial) {
    overlay.occludedGlowMaterial.alpha = computeSlotGlowMaterialAlpha(
      glowIntensity,
      occludedOpacity * glowFactor,
    );
  }
}

function createUnlitColorMaterial(
  name: string,
  scene: Scene,
  hexColor: string,
  options: {
    alpha: number;
    depthFunction: number;
    disableDepthWrite: boolean;
    backFaceCulling: boolean;
    alphaMode?: number;
    zOffset?: number;
    zeroDiffuse?: boolean;
  },
): StandardMaterial {
  const material = new StandardMaterial(name, scene);
  const color3 = Color3.FromHexString(hexColor);
  material.disableLighting = true;
  material.diffuseColor = options.zeroDiffuse ? Color3.Black() : color3.clone();
  material.specularColor = Color3.Black();
  material.emissiveColor = color3;
  material.alpha = options.alpha;
  material.depthFunction = options.depthFunction;
  material.disableDepthWrite = options.disableDepthWrite;
  material.backFaceCulling = options.backFaceCulling;
  if (options.alphaMode !== undefined) {
    material.alphaMode = options.alphaMode;
  }
  if (options.zOffset !== undefined) {
    material.zOffset = options.zOffset;
  }
  return material;
}

function createMeshFromVertexData(
  name: string,
  scene: Scene,
  vertexData: VertexData,
  parent: TransformNode,
  material: StandardMaterial,
  renderingGroupId: number,
  useVertexAlpha = false,
): Mesh {
  const mesh = new Mesh(name, scene);
  vertexData.applyToMesh(mesh, false);
  mesh.parent = parent;
  mesh.material = material;
  mesh.isPickable = false;
  mesh.receiveShadows = false;
  mesh.renderingGroupId = renderingGroupId;
  if (useVertexAlpha) {
    mesh.useVertexColors = true;
    mesh.hasVertexAlpha = true;
  }
  return mesh;
}

export type BuildSlotHighlightOverlayParams = {
  readonly scene: Scene;
  readonly source: 'local' | 'external';
  readonly entityId: string;
  readonly coordinate: { readonly row: number; readonly column: number; readonly layer: number };
  readonly parent: TransformNode;
  readonly localCenter: { readonly x: number; readonly y: number; readonly z: number };
  readonly localSize: SlotHighlightBoxSize;
  readonly style: SlotHighlightStyleSettings;
};

/**
 * 构建完整的单格高亮 overlay（支持 occluded / xray / always-on-top、单 Mesh 无缝线框、
 * 边/面双色解耦及多层合并柔和外光晕）。
 */
export function buildSlotHighlightOverlay(
  params: BuildSlotHighlightOverlayParams,
): LocatorSlotHighlightOverlay {
  const { scene, source, entityId, coordinate, parent, localCenter, localSize, style } = params;
  const prefix = `${source}_${entityId}_slotHighlight`;
  const scaledSize: SlotHighlightBoxSize = {
    x: Math.max(1e-3, localSize.x * style.sizeScale),
    y: Math.max(1e-3, localSize.y * style.sizeScale),
    z: Math.max(1e-3, localSize.z * style.sizeScale),
  };
  const edgeThickness = resolveEffectiveSlotEdgeThickness(scaledSize, style.edgeThicknessMeters);

  const isAlwaysOnTop = style.occlusionMode === 'always-on-top';
  const isXray = style.occlusionMode === 'xray';
  const renderingGroupId = isAlwaysOnTop ? 1 : 0;
  const primaryDepthFunction = isAlwaysOnTop ? Constants.ALWAYS : Constants.LEQUAL;
  const depthZOffset = isAlwaysOnTop ? 0 : SLOT_HIGHLIGHT_DEPTH_Z_OFFSET;

  const root = new TransformNode(`${prefix}_root`, scene);
  root.parent = parent;
  root.position.set(localCenter.x, localCenter.y, localCenter.z);

  const meshes: Mesh[] = [];
  const materials: StandardMaterial[] = [];

  // 1. 边框主网格（12 条无缝棱合并为 1 个 Mesh，1 次 Draw Call）
  const edgeVertexData = createSlotFrameVertexData(scaledSize, edgeThickness);
  const edgeMaterial = createUnlitColorMaterial(`${prefix}_edgeMat`, scene, style.edgeColor, {
    alpha: style.edgeOpacity,
    depthFunction: primaryDepthFunction,
    disableDepthWrite: isAlwaysOnTop || isXray || style.edgeOpacity < 0.999,
    backFaceCulling: true,
    zOffset: depthZOffset,
  });
  const edgeMesh = createMeshFromVertexData(
    `${prefix}_edgeMesh`,
    scene,
    edgeVertexData,
    root,
    edgeMaterial,
    renderingGroupId,
  );
  meshes.push(edgeMesh);
  materials.push(edgeMaterial);

  // 2. 填充主网格（fillOpacity <= 0.001 时不创建，零 fill-rate 开销）
  let fillVertexData: VertexData | null = null;
  let fillMesh: Mesh | null = null;
  let fillMaterial: StandardMaterial | null = null;
  if (style.fillOpacity > SLOT_HIGHLIGHT_FILL_ALPHA_EPSILON) {
    fillVertexData = createSlotFillVertexData(scaledSize);
    fillMaterial = createUnlitColorMaterial(`${prefix}_fillMat`, scene, style.fillColor, {
      alpha: style.fillOpacity,
      depthFunction: primaryDepthFunction,
      disableDepthWrite: true,
      backFaceCulling: false,
      zOffset: depthZOffset,
    });
    fillMesh = createMeshFromVertexData(
      `${prefix}_fillMesh`,
      scene,
      fillVertexData,
      root,
      fillMaterial,
      renderingGroupId,
    );
    meshes.push(fillMesh);
    materials.push(fillMaterial);
  }

  // 3. 轻量多层柔和光晕主网格（零 RTT、不阻断 FrameGraph、深度遮挡与本体 100% 同步）
  const glowActive =
    style.glowEnabled && style.glowIntensity > 0 && style.glowSpreadMeters > 0;
  let glowVertexData: VertexData | null = null;
  let glowMesh: Mesh | null = null;
  let glowMaterial: StandardMaterial | null = null;
  if (glowActive) {
    glowVertexData = createSlotGlowVertexData(scaledSize, edgeThickness, style.glowSpreadMeters);
    glowMaterial = createUnlitColorMaterial(`${prefix}_glowMat`, scene, style.glowColor, {
      alpha: computeSlotGlowMaterialAlpha(style.glowIntensity, 1),
      depthFunction: primaryDepthFunction,
      disableDepthWrite: true,
      backFaceCulling: false,
      alphaMode: Constants.ALPHA_ADD,
      zOffset: depthZOffset,
      zeroDiffuse: true,
    });
    glowMesh = createMeshFromVertexData(
      `${prefix}_glowMesh`,
      scene,
      glowVertexData,
      root,
      glowMaterial,
      renderingGroupId,
      true,
    );
    meshes.push(glowMesh);
    materials.push(glowMaterial);
  }

  // 4. X-Ray 模式被遮挡透视层（同在 renderingGroupId = 0，depthFunction = GREATER，不写深度）
  let occludedEdgeMesh: Mesh | null = null;
  let occludedEdgeMaterial: StandardMaterial | null = null;
  let occludedFillMesh: Mesh | null = null;
  let occludedFillMaterial: StandardMaterial | null = null;
  let occludedGlowMesh: Mesh | null = null;
  let occludedGlowMaterial: StandardMaterial | null = null;

  if (isXray) {
    occludedEdgeMaterial = createUnlitColorMaterial(
      `${prefix}_occludedEdgeMat`,
      scene,
      style.edgeColor,
      {
        alpha: style.edgeOpacity * style.occludedOpacity,
        depthFunction: Constants.GREATER,
        disableDepthWrite: true,
        backFaceCulling: true,
        zOffset: depthZOffset,
      },
    );
    occludedEdgeMesh = createMeshFromVertexData(
      `${prefix}_occludedEdgeMesh`,
      scene,
      edgeVertexData,
      root,
      occludedEdgeMaterial,
      0,
    );
    meshes.push(occludedEdgeMesh);
    materials.push(occludedEdgeMaterial);

    if (fillVertexData) {
      occludedFillMaterial = createUnlitColorMaterial(
        `${prefix}_occludedFillMat`,
        scene,
        style.fillColor,
        {
          alpha: style.fillOpacity * style.occludedOpacity,
          depthFunction: Constants.GREATER,
          disableDepthWrite: true,
          backFaceCulling: false,
          zOffset: depthZOffset,
        },
      );
      occludedFillMesh = createMeshFromVertexData(
        `${prefix}_occludedFillMesh`,
        scene,
        fillVertexData,
        root,
        occludedFillMaterial,
        0,
      );
      meshes.push(occludedFillMesh);
      materials.push(occludedFillMaterial);
    }

    if (glowVertexData) {
      occludedGlowMaterial = createUnlitColorMaterial(
        `${prefix}_occludedGlowMat`,
        scene,
        style.glowColor,
        {
          alpha: computeSlotGlowMaterialAlpha(style.glowIntensity, style.occludedOpacity),
          depthFunction: Constants.GREATER,
          disableDepthWrite: true,
          backFaceCulling: false,
          alphaMode: Constants.ALPHA_ADD,
          zOffset: depthZOffset,
          zeroDiffuse: true,
        },
      );
      occludedGlowMesh = createMeshFromVertexData(
        `${prefix}_occludedGlowMesh`,
        scene,
        glowVertexData,
        root,
        occludedGlowMaterial,
        0,
        true,
      );
      meshes.push(occludedGlowMesh);
      materials.push(occludedGlowMaterial);
    }
  }

  return {
    entityId,
    coordinate: { row: coordinate.row, column: coordinate.column, layer: coordinate.layer },
    root,
    edgeMesh,
    edgeMaterial,
    fillMesh,
    fillMaterial,
    glowMesh,
    glowMaterial,
    occludedEdgeMesh,
    occludedEdgeMaterial,
    occludedFillMesh,
    occludedFillMaterial,
    occludedGlowMesh,
    occludedGlowMaterial,
    meshes,
    materials,
    pulseBase: {
      fillAlpha: style.fillOpacity,
      glowIntensity: glowActive ? style.glowIntensity : 0,
      occludedOpacity: style.occludedOpacity,
    },
  };
}
