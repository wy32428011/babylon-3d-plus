import { Constants } from '@babylonjs/core/Engines/constants.js';
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial.js';
import { Color3 } from '@babylonjs/core/Maths/math.color.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import type { Scene } from '@babylonjs/core/scene.js';
import type { PaintingLineMotionArrowsConfig } from '../../../../editor/model/paintingLineMotionArrows';
import {
  ARROW_STYLE_UNIFORMS,
  SURFACE_ARROW_FRAGMENT_SOURCE,
  SURFACE_ARROW_VERTEX_SOURCE,
} from '../ConveyorArrowShaders';
import type { PaintingLineTrack } from './paintingLineTrack';

const FADE_OUT_SECONDS = 0.12;
const MIN_RIBBON_LENGTH_METERS = 0.05;
const MAX_RIBBON_SAMPLES = 321;
const RIBBON_STEP_METERS = 0.35;
const EPSILON = 1e-6;

/**
 * 在共享表面箭头 SDF 片元着色器基础上增加曲线轨道可见区间裁剪、
 * 闭合环线跨接缝回绕与两端柔边；复用全部 10 款箭头样式。
 */
export const PAINTING_LINE_ARROW_FRAGMENT_SOURCE = SURFACE_ARROW_FRAGMENT_SOURCE
  .replace(
    'uniform float breathingFactor;',
    `uniform float breathingFactor;
uniform float visibleMinU;
uniform float visibleMaxU;
uniform float meshLength;
uniform float closedTrack;`,
  )
  .replace(
    /void main\(void\)\s*\{[\s\S]*\}$/,
    `void main(void) {
  float spanU = visibleMaxU - visibleMinU;
  if (spanU <= 0.000001) discard;
  float sampleU = vUV.x;
  bool visible = false;
  if (closedTrack > 0.5) {
    if (sampleU >= visibleMinU && sampleU <= visibleMaxU) {
      visible = true;
    } else if (visibleMaxU > 1.0 && sampleU + 1.0 <= visibleMaxU) {
      sampleU += 1.0;
      visible = true;
    } else if (visibleMinU < 0.0 && sampleU - 1.0 >= visibleMinU) {
      sampleU -= 1.0;
      visible = true;
    }
  } else {
    visible = sampleU >= visibleMinU && sampleU <= visibleMaxU;
  }
  if (!visible) discard;
  float localU = clamp((sampleU - visibleMinU) / spanU, 0.0, 1.0);
  float edgeWidth = min(0.15, stripLength * 0.25);
  float edgeDist = min(localU, 1.0 - localU) * stripLength;
  float endFade = edgeWidth > 0.0001 ? smoothstep(0.0, edgeWidth, edgeDist) : 1.0;
  if (arrowStyle > 3.5) {
    vec2 uv = vec2(direction < 0.0 ? 1.0 - localU : localU, 0.5 + (vUV.y - 0.5) * stripWidth / arrowWidth);
    float style = arrowStyle - 4.0;
    bool repeated = (style > 0.5 && style < 2.5) || (style > 3.5 && style < 4.5);
    float count = repeated ? clamp(floor(stripLength / spacing + 0.5), 1.0, 32.0) : 5.0;
    vec4 color = renderConveyorArrow(uv, vec2(stripLength, arrowWidth), style, count, phase, arrowColor, arrowColor, 1.0, opacity * breathingFactor * endFade);
    if (color.a < 0.001) discard;
    gl_FragColor = color;
    return;
  }
  // 旧 4 款使用轨道锚定距离，避免随着 visibleMinU 推进产生视觉倒滑。
  float along = sampleU * meshLength;
  float across = abs((vUV.y - 0.5) * stripWidth);
  float x = mod(along * direction - phase + spacing * 0.5, spacing) - spacing * 0.5;
  vec2 point = vec2(x, across);
  float shapeDistance;
  if (arrowStyle < 0.5) shapeDistance = singleChevronDistance(point);
  else if (arrowStyle < 1.5) shapeDistance = doubleChevronDistance(point);
  else if (arrowStyle < 2.5) shapeDistance = pipelineArrowDistance(point);
  else shapeDistance = flowArrowDistance(point);
  float softness = min(arrowLength, arrowWidth) * 0.025;
  float core = 1.0 - smoothstep(0.0, softness, shapeDistance);
  float halo = (1.0 - smoothstep(0.0, softness * 5.0, shapeDistance)) * 0.28;
  float alpha = max(core, halo) * opacity * breathingFactor * endFade;
  if (alpha < 0.001) discard;
  gl_FragColor = vec4(arrowColor * (1.0 + core * 0.15) * mix(0.9, 1.0, breathingFactor), alpha);
}`,
  );

const SHADER_UNIFORMS = [
  'worldViewProjection',
  'arrowColor',
  'opacity',
  'stripLength',
  'stripWidth',
  'arrowLength',
  'arrowWidth',
  'spacing',
  'phase',
  'direction',
  'arrowStyle',
  'breathingFactor',
  'visibleMinU',
  'visibleMaxU',
  'meshLength',
  'closedTrack',
];

export type PaintingLineArrowRibbonData = {
  positions: number[];
  normals: number[];
  uvs: number[];
  indices: number[];
  sampleCount: number;
};

/** 沿轨道弧长采样生成 ownerRoot 局部 XZ 平面的双侧条带几何；无解或过短返回 null。 */
export function buildPaintingLineArrowRibbonData(
  track: PaintingLineTrack,
  widthMeters: number,
  heightMeters: number,
): PaintingLineArrowRibbonData | null {
  if (!Number.isFinite(track.lengthMeters) || track.lengthMeters <= MIN_RIBBON_LENGTH_METERS) {
    return null;
  }
  if (!Number.isFinite(widthMeters) || widthMeters <= EPSILON || !Number.isFinite(heightMeters)) {
    return null;
  }
  const steps = Math.max(
    1,
    Math.min(MAX_RIBBON_SAMPLES - 1, Math.ceil(track.lengthMeters / RIBBON_STEP_METERS)),
  );
  const sampleCount = steps + 1;
  const halfWidth = widthMeters * 0.5;
  const positions = new Array<number>(sampleCount * 6);
  const normals = new Array<number>(sampleCount * 6);
  const uvs = new Array<number>(sampleCount * 4);
  const indices = new Array<number>(steps * 6);

  let lastTx = 1;
  let lastTz = 0;
  for (let i = 0; i < sampleCount; i += 1) {
    const u = i / steps;
    const distance = track.lengthMeters * u;
    const sample = track.sampleAtDistance(distance);
    let tx = sample.tangent.x;
    let tz = sample.tangent.z;
    const tLen = Math.hypot(tx, tz);
    if (Number.isFinite(tLen) && tLen > EPSILON) {
      tx /= tLen;
      tz /= tLen;
      lastTx = tx;
      lastTz = tz;
    } else {
      tx = lastTx;
      tz = lastTz;
    }
    const rightX = -tz * halfWidth;
    const rightZ = tx * halfWidth;
    const px = Number.isFinite(sample.position.x) ? sample.position.x : 0;
    const pz = Number.isFinite(sample.position.z) ? sample.position.z : 0;

    const vBase = i * 6;
    positions[vBase] = px - rightX;
    positions[vBase + 1] = heightMeters;
    positions[vBase + 2] = pz - rightZ;
    positions[vBase + 3] = px + rightX;
    positions[vBase + 4] = heightMeters;
    positions[vBase + 5] = pz + rightZ;

    normals[vBase] = 0;
    normals[vBase + 1] = 1;
    normals[vBase + 2] = 0;
    normals[vBase + 3] = 0;
    normals[vBase + 4] = 1;
    normals[vBase + 5] = 0;

    const uvBase = i * 4;
    uvs[uvBase] = u;
    uvs[uvBase + 1] = 0;
    uvs[uvBase + 2] = u;
    uvs[uvBase + 3] = 1;

    if (i < steps) {
      const iBase = i * 6;
      const v0 = i * 2;
      indices[iBase] = v0;
      indices[iBase + 1] = v0 + 1;
      indices[iBase + 2] = v0 + 2;
      indices[iBase + 3] = v0 + 1;
      indices[iBase + 4] = v0 + 3;
      indices[iBase + 5] = v0 + 2;
    }
  }
  return { positions, normals, uvs, indices, sampleCount };
}

export type PaintingLineMotionArrowUpdate = {
  routeKey: string;
  track: PaintingLineTrack;
  startDistanceMeters: number;
  endDistanceMeters: number;
  direction: 1 | -1;
  heightMeters: number;
  config: PaintingLineMotionArrowsConfig;
};

type ArrowEntry = {
  key: string;
  mesh: Mesh;
  material: ShaderMaterial;
  routeKey: string;
  trackRef: PaintingLineTrack | null;
  width: number;
  heightMeters: number;
  phase: number;
  breathingPhase: number;
  fade: number;
  direction: 1 | -1;
  activeThisFrame: boolean;
  hasStaticUniforms: boolean;
  lastStyleValue: number;
  lastColor: string;
  lastIntensity: number;
  lastOpacity: number;
  lastStripLength: number;
  lastStripWidth: number;
  lastArrowLength: number;
  lastArrowWidth: number;
  lastSpacing: number;
  lastDirection: number;
  lastVisibleMinU: number;
  lastVisibleMaxU: number;
  lastMeshLength: number;
  lastClosedTrack: number;
  lastBreathingFactor: number;
};

/** 涂装线曲线轨道行驶箭头渲染器；按路线缓存条带几何，行驶中仅更新 shader uniform。 */
export class PaintingLineMotionArrowRenderer {
  private readonly entries = new Map<string, ArrowEntry>();
  private disposed = false;

  constructor(
    private readonly scene: Scene,
    private readonly ownerRoot: TransformNode,
    private readonly generatorId: string,
  ) {}

  beginFrame(): void {
    for (const entry of this.entries.values()) entry.activeThisFrame = false;
  }

  updateActive(key: string, params: PaintingLineMotionArrowUpdate): boolean {
    if (this.disposed) return false;
    const { config, track } = params;
    if (!config.enabled || config.opacity <= 0 || config.intensity <= 0) return false;
    if (!Number.isFinite(track.lengthMeters) || track.lengthMeters <= MIN_RIBBON_LENGTH_METERS) {
      return false;
    }
    const rawMin = params.startDistanceMeters;
    const rawMax = params.endDistanceMeters;
    if (!Number.isFinite(rawMin) || !Number.isFinite(rawMax)) return false;
    const spanMeters = rawMax - rawMin;
    if (spanMeters <= MIN_RIBBON_LENGTH_METERS) return false;

    const existing = this.entries.get(key);
    const entry = existing ?? this.createEntry(key);
    if (!entry) return false;

    const geometryDirty = entry.trackRef !== track
      || entry.routeKey !== params.routeKey
      || Math.abs(entry.width - config.width) > EPSILON
      || Math.abs(entry.heightMeters - params.heightMeters) > EPSILON;
    if (geometryDirty) {
      const data = buildPaintingLineArrowRibbonData(track, config.width, params.heightMeters);
      if (!data) {
        this.removeEntry(key);
        return false;
      }
      const vertexData = new VertexData();
      vertexData.positions = data.positions;
      vertexData.normals = data.normals;
      vertexData.uvs = data.uvs;
      vertexData.indices = data.indices;
      vertexData.applyToMesh(entry.mesh, false);
      entry.mesh.computeWorldMatrix(true);
      entry.trackRef = track;
      entry.routeKey = params.routeKey;
      entry.width = config.width;
      entry.heightMeters = params.heightMeters;
    }

    const clampedSpan = track.closed ? Math.min(spanMeters, track.lengthMeters) : spanMeters;
    const visibleMinU = rawMin / track.lengthMeters;
    const visibleMaxU = (rawMin + clampedSpan) / track.lengthMeters;
    const closedTrack = track.closed ? 1 : 0;

    entry.direction = params.direction;
    entry.fade = 1;
    entry.activeThisFrame = true;

    const styleValue = ARROW_STYLE_UNIFORMS[config.style] ?? 1;
    const effectiveArrowWidth = Math.min(config.arrowWidth, config.width);
    const mat = entry.material;

    if (!entry.hasStaticUniforms || entry.lastStyleValue !== styleValue) {
      mat.setFloat('arrowStyle', styleValue);
      entry.lastStyleValue = styleValue;
    }
    if (
      !entry.hasStaticUniforms
      || entry.lastColor !== config.color
      || entry.lastIntensity !== config.intensity
    ) {
      mat.setColor3('arrowColor', Color3.FromHexString(config.color).scale(config.intensity));
      entry.lastColor = config.color;
      entry.lastIntensity = config.intensity;
    }
    if (!entry.hasStaticUniforms || Math.abs(entry.lastStripLength - clampedSpan) > EPSILON) {
      mat.setFloat('stripLength', clampedSpan);
      entry.lastStripLength = clampedSpan;
    }
    if (!entry.hasStaticUniforms || Math.abs(entry.lastStripWidth - config.width) > EPSILON) {
      mat.setFloat('stripWidth', config.width);
      entry.lastStripWidth = config.width;
    }
    if (!entry.hasStaticUniforms || Math.abs(entry.lastArrowLength - config.arrowLength) > EPSILON) {
      mat.setFloat('arrowLength', config.arrowLength);
      entry.lastArrowLength = config.arrowLength;
    }
    if (
      !entry.hasStaticUniforms
      || Math.abs(entry.lastArrowWidth - effectiveArrowWidth) > EPSILON
    ) {
      mat.setFloat('arrowWidth', effectiveArrowWidth);
      entry.lastArrowWidth = effectiveArrowWidth;
    }
    if (!entry.hasStaticUniforms || Math.abs(entry.lastSpacing - config.spacing) > EPSILON) {
      mat.setFloat('spacing', config.spacing);
      entry.lastSpacing = config.spacing;
    }
    if (!entry.hasStaticUniforms || entry.lastDirection !== params.direction) {
      mat.setFloat('direction', params.direction);
      entry.lastDirection = params.direction;
    }
    if (!entry.hasStaticUniforms || Math.abs(entry.lastVisibleMinU - visibleMinU) > EPSILON) {
      mat.setFloat('visibleMinU', visibleMinU);
      entry.lastVisibleMinU = visibleMinU;
    }
    if (!entry.hasStaticUniforms || Math.abs(entry.lastVisibleMaxU - visibleMaxU) > EPSILON) {
      mat.setFloat('visibleMaxU', visibleMaxU);
      entry.lastVisibleMaxU = visibleMaxU;
    }
    if (
      !entry.hasStaticUniforms
      || Math.abs(entry.lastMeshLength - track.lengthMeters) > EPSILON
    ) {
      mat.setFloat('meshLength', track.lengthMeters);
      entry.lastMeshLength = track.lengthMeters;
    }
    if (!entry.hasStaticUniforms || entry.lastClosedTrack !== closedTrack) {
      mat.setFloat('closedTrack', closedTrack);
      entry.lastClosedTrack = closedTrack;
    }
    entry.hasStaticUniforms = true;
    entry.mesh.setEnabled(true);
    return true;
  }

  endFrame(config: PaintingLineMotionArrowsConfig, deltaSeconds: number): void {
    if (this.disposed) return;
    if (!config.enabled || config.opacity <= 0 || config.intensity <= 0) {
      this.clear();
      return;
    }
    const delta = Number.isFinite(deltaSeconds) ? Math.max(0, deltaSeconds) : 0;
    const styleValue = ARROW_STYLE_UNIFORMS[config.style] ?? 1;
    const styled = styleValue >= 4;
    const period = styled ? 1 : config.spacing;
    const rate = styled ? config.speed * 0.65 : config.speed;

    for (const [key, entry] of [...this.entries]) {
      if (entry.activeThisFrame) {
        entry.phase %= period;
        if (rate > 0 && delta > 0) {
          entry.phase = (entry.phase + (delta % (period / rate)) * rate) % period;
        }
        entry.material.setFloat('phase', entry.phase);
        if (config.breathingEnabled && config.breathingPeriod > 0) {
          entry.breathingPhase =
            (entry.breathingPhase + (delta % config.breathingPeriod) / config.breathingPeriod) % 1;
        }
        const breathingFactor = config.breathingEnabled
          ? 1 - config.breathingStrength * (1 - Math.cos(entry.breathingPhase * Math.PI * 2)) * 0.5
          : 1;
        if (
          !Number.isFinite(entry.lastBreathingFactor)
          || Math.abs(entry.lastBreathingFactor - breathingFactor) > EPSILON
        ) {
          entry.material.setFloat('breathingFactor', breathingFactor);
          entry.lastBreathingFactor = breathingFactor;
        }
        const finalOpacity = config.opacity * entry.fade;
        if (
          !Number.isFinite(entry.lastOpacity)
          || Math.abs(entry.lastOpacity - finalOpacity) > EPSILON
        ) {
          entry.material.setFloat('opacity', finalOpacity);
          entry.lastOpacity = finalOpacity;
        }
      } else {
        entry.fade = Math.max(0, entry.fade - delta / FADE_OUT_SECONDS);
        if (entry.fade <= 0) {
          this.removeEntry(key);
          continue;
        }
        const finalOpacity = config.opacity * entry.fade;
        entry.material.setFloat('opacity', finalOpacity);
        entry.lastOpacity = finalOpacity;
      }
    }
  }

  getActiveCount(): number {
    return this.entries.size;
  }

  getMeshByKey(key: string): Mesh | null {
    return this.entries.get(key)?.mesh ?? null;
  }

  clear(): void {
    for (const key of [...this.entries.keys()]) this.removeEntry(key);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clear();
  }

  private createEntry(key: string): ArrowEntry | null {
    if (this.ownerRoot.isDisposed()) return null;
    const prefix = this.generatorId ? `${this.generatorId}_` : '';
    const safeKey = key.replace(/[^a-zA-Z0-9_-]/g, '_');
    const name = `__paintingLineMotionArrow_${prefix}${safeKey}`;
    const mesh = new Mesh(name, this.scene);
    mesh.parent = this.ownerRoot;
    mesh.isPickable = false;
    mesh.checkCollisions = false;
    mesh.receiveShadows = false;
    mesh.renderingGroupId = 0;
    mesh.metadata = {
      paintingLineMotionArrow: true,
      generatorId: this.generatorId,
      vehicleKey: key,
    };
    const material = new ShaderMaterial(
      `${name}_material`,
      this.scene,
      {
        vertexSource: SURFACE_ARROW_VERTEX_SOURCE,
        fragmentSource: PAINTING_LINE_ARROW_FRAGMENT_SOURCE,
      },
      {
        attributes: ['position', 'uv'],
        uniforms: SHADER_UNIFORMS,
        needAlphaBlending: true,
      },
    );
    material.backFaceCulling = false;
    material.disableDepthWrite = true;
    material.depthFunction = Constants.LEQUAL;
    material.alphaMode = Constants.ALPHA_COMBINE;
    mesh.material = material;
    const entry: ArrowEntry = {
      key,
      mesh,
      material,
      routeKey: '',
      trackRef: null,
      width: 0,
      heightMeters: 0,
      phase: 0,
      breathingPhase: 0,
      fade: 1,
      direction: 1,
      activeThisFrame: false,
      hasStaticUniforms: false,
      lastStyleValue: Number.NaN,
      lastColor: '',
      lastIntensity: Number.NaN,
      lastOpacity: Number.NaN,
      lastStripLength: Number.NaN,
      lastStripWidth: Number.NaN,
      lastArrowLength: Number.NaN,
      lastArrowWidth: Number.NaN,
      lastSpacing: Number.NaN,
      lastDirection: 0,
      lastVisibleMinU: Number.NaN,
      lastVisibleMaxU: Number.NaN,
      lastMeshLength: Number.NaN,
      lastClosedTrack: -1,
      lastBreathingFactor: Number.NaN,
    };
    this.entries.set(key, entry);
    return entry;
  }

  private removeEntry(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    entry.mesh.dispose(false, false);
    entry.material.dispose();
    this.entries.delete(key);
  }
}
