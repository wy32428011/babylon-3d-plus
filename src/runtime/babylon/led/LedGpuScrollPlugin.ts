import type { Material } from '@babylonjs/core/Materials/material.js';
import { MaterialPluginBase } from '@babylonjs/core/Materials/materialPluginBase.js';
import type { UniformBuffer } from '@babylonjs/core/Materials/uniformBuffer.js';
import type { SubMesh } from '@babylonjs/core/Meshes/subMesh.js';
import type { Scene } from '@babylonjs/core/scene.js';
import type { AbstractEngine } from '@babylonjs/core/Engines/abstractEngine.js';
import { LED_ATLAS_GUTTER_PX, type LedTextAtlasLayout } from './LedTextAtlasCache.ts';

export interface LedUvTransform {
  uScale: number;
  vScale: number;
  uOffset: number;
  vOffset: number;
}

export interface LedUvBounds {
  uMin: number;
  uMax: number;
  vMin: number;
  vMax: number;
}

/**
 * 与 Babylon Texture._prepareRowForTextureGeneration 等价的 UV 换算，
 * 存入插件独立 UBO，使多块不同 UV 范围的 LED 可安全共享同一张 DynamicTexture。
 */
export function computeLedUvTransform(
  bounds: LedUvBounds,
  options: { textureUploadInvertY: boolean; flipU?: boolean; flipV?: boolean },
): LedUvTransform {
  const { uMin, uMax, vMin, vMax } = bounds;
  const du = uMax - uMin;
  const dv = vMax - vMin;
  if (du < 1e-8 || dv < 1e-8) {
    return { uScale: 1, vScale: 1, uOffset: 0, vOffset: 0 };
  }
  const flipU = options.flipU ?? false;
  const flipV = options.flipV ?? false;
  const vNeg = options.textureUploadInvertY ? !flipV : flipV;
  return {
    uScale: flipU ? -1 / du : 1 / du,
    uOffset: flipU ? uMax / du : -uMin / du,
    vScale: vNeg ? -1 / dv : 1 / dv,
    vOffset: vNeg ? vMax / dv : -vMin / dv,
  };
}

/**
 * 屏面 UV 始终固定，通过独立 UBO 的 ledUvTransform 把网格局部 UV 归一到 [0,1]，
 * 再按 ledScrollPhase 换算到共享文字图集；滚动相位只在 Mesh 实际绘制时惰性求值。
 */
export class LedGpuScrollPlugin extends MaterialPluginBase {
  public disposed = false;
  private phase = 0;
  private phaseProvider: (() => number) | null = null;
  private screenWidth: number;
  private screenHeight: number;
  private padding: number;
  private atlas: LedTextAtlasLayout;
  private uvTransform: LedUvTransform;
  private uniformRevision = 0;
  private boundRevision = -1;
  private boundUniformBuffer: UniformBuffer | null = null;

  private readonly fallback: boolean;

  public constructor(
    material: Material,
    atlas: LedTextAtlasLayout,
    options: { textureWidth: number; textureHeight: number; padding: number },
    fallback: boolean,
    uvTransform: LedUvTransform = { uScale: 1, vScale: 1, uOffset: 0, vOffset: 0 },
  ) {
    super(material, 'LedGpuScroll', 200, { LED_SCROLL_FALLBACK: false }, true, false);
    this.fallback = fallback;
    this.atlas = atlas;
    this.screenWidth = options.textureWidth;
    this.screenHeight = options.textureHeight;
    this.padding = options.padding;
    this.uvTransform = { ...uvTransform };
    this.doNotSerialize = true;
    // 即使底材质被冻结，也必须在每次实际绘制时提交当前相位。
    this.registerForExtraEvents = true;
    this._enable(true);
  }

  public override getClassName(): string {
    return 'LedGpuScrollPlugin';
  }

  public getUniformRevision(): number {
    return this.uniformRevision;
  }

  public override prepareDefines(defines: Record<string, unknown>): void {
    // 区分兜底和原材质叠字的 shader 缓存，不能让共享 Effect 串用 diffuse 替换。
    defines.LED_SCROLL_FALLBACK = this.fallback;
  }

  public setPhaseProvider(provider: (() => number) | null): void {
    this.phaseProvider = provider;
  }

  public setPhase(phase: number): void {
    this.phase = phase;
  }

  public setScreenSize(width: number, height: number): void {
    if (this.screenWidth === width && this.screenHeight === height) {
      return;
    }
    this.screenWidth = width;
    this.screenHeight = height;
    this.uniformRevision += 1;
  }

  public updateAtlas(atlas: LedTextAtlasLayout): void {
    this.atlas = atlas;
    this.uniformRevision += 1;
  }

  public setUvTransform(next: LedUvTransform): void {
    if (
      this.uvTransform.uScale === next.uScale &&
      this.uvTransform.vScale === next.vScale &&
      this.uvTransform.uOffset === next.uOffset &&
      this.uvTransform.vOffset === next.vOffset
    ) {
      return;
    }
    this.uvTransform = { ...next };
    this.uniformRevision += 1;
  }

  public override getUniforms() {
    return {
      ubo: [
        { name: 'ledScreen', size: 4, type: 'vec4' },
        { name: 'ledAtlas', size: 4, type: 'vec4' },
        { name: 'ledTextRange', size: 2, type: 'vec2' },
        { name: 'ledBackground', size: 3, type: 'vec3' },
        { name: 'ledUvTransform', size: 4, type: 'vec4' },
      ],
      fragment:
        'uniform vec4 ledScreen;\nuniform vec4 ledAtlas;\nuniform vec2 ledTextRange;\nuniform vec3 ledBackground;\nuniform vec4 ledUvTransform;',
      externalUniforms: ['ledScrollPhase'],
    };
  }

  public override hardBindForSubMesh(
    uniformBuffer: UniformBuffer,
    _scene: Scene,
    _engine: AbstractEngine,
    subMesh: SubMesh,
  ): void {
    const effect = subMesh.effect;
    if (!effect) {
      return;
    }
    const phase = this.phaseProvider ? this.phaseProvider() : this.phase;
    this.phase = phase;
    effect.setFloat('ledScrollPhase', phase);
    // 静态映射在独立材质 UBO 中，避免共享 Effect 的多块 LED 相互覆盖。
    if (
      uniformBuffer !== this.boundUniformBuffer ||
      this.boundRevision !== this.uniformRevision ||
      !uniformBuffer.useUbo
    ) {
      uniformBuffer.updateFloat4(
        'ledScreen',
        this.screenWidth,
        this.screenHeight,
        this.padding,
        LED_ATLAS_GUTTER_PX,
      );
      uniformBuffer.updateFloat4(
        'ledAtlas',
        this.atlas.width,
        this.atlas.height,
        this.atlas.tileWidth,
        this.atlas.tileHeight,
      );
      uniformBuffer.updateFloat2('ledTextRange', this.atlas.textMinX, this.atlas.textSpan);
      uniformBuffer.updateFloat3(
        'ledBackground',
        this.fallback ? 2 / 255 : 0,
        this.fallback ? 4 / 255 : 0,
        this.fallback ? 2 / 255 : 0,
      );
      uniformBuffer.updateFloat4(
        'ledUvTransform',
        this.uvTransform.uScale,
        this.uvTransform.vScale,
        this.uvTransform.uOffset,
        this.uvTransform.vOffset,
      );
      if (this._material.isFrozen && uniformBuffer.useUbo) {
        uniformBuffer.update();
      }
      this.boundUniformBuffer = uniformBuffer;
      this.boundRevision = this.uniformRevision;
    }
  }

  public override getCustomCode(shaderType: string): Record<string, string> | null {
    if (shaderType !== 'fragment') {
      return null;
    }
    return {
      CUSTOM_FRAGMENT_DEFINITIONS: `
uniform float ledScrollPhase;
vec3 ledSampleText(sampler2D atlasSampler, vec2 rawUV) {
	vec2 screenUV = rawUV * ledUvTransform.xy + ledUvTransform.zw;
	vec2 pixel = screenUV * ledScreen.xy;
	float padding = ledScreen.z;
	if (pixel.x < padding || pixel.x > ledScreen.x - padding || pixel.y < padding || pixel.y > ledScreen.y - padding) {
		return ledBackground;
	}
	float sourceX = pixel.x - (ledScreen.x - padding - ledScrollPhase) - ledTextRange.x;
	if (sourceX < 0.0 || sourceX >= ledTextRange.y) { return ledBackground; }
	float row = floor(sourceX / ledAtlas.z);
	vec2 atlasPixel = vec2(sourceX - row * ledAtlas.z + ledScreen.w, row * ledAtlas.w + ledScreen.w + pixel.y);
	return texture2D(atlasSampler, atlasPixel / ledAtlas.xy).rgb;
}`,
      // 插件替换会自动换行，必须替换完整语句，不能把分号留在单独一行。
      '!vec3\\s+emissiveColorTex\\s*=\\s*TEXRD\\(emissiveSampler,\\s*vEmissiveUV\\s*\\+\\s*uvOffset\\)\\.rgb;':
        'vec3 emissiveColorTex = ledSampleText(emissiveSampler, vEmissiveUV);',
      '!emissiveColor\\s*\\+=\\s*TEXRD\\(emissiveSampler,\\s*vEmissiveUV\\s*\\+\\s*uvOffset\\)\\.rgb\\s*\\*\\s*vEmissiveInfos\\.y;':
        'emissiveColor += ledSampleText(emissiveSampler, vEmissiveUV) * vEmissiveInfos.y;',
      '!baseColor\\s*=\\s*TEXRD\\(diffuseSampler,\\s*vDiffuseUV\\s*\\+\\s*uvOffset\\);':
        this.fallback ? 'baseColor = vec4(ledSampleText(diffuseSampler, vDiffuseUV), 1.0);' : '$0',
    };
  }

  public override dispose(): void {
    this.disposed = true;
    this.phaseProvider = null;
  }
}
