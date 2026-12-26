import type { SceneAppearanceConfig } from '../../../electron/shared/sceneLightingConfig';
import { SCENE_THEME_PRESETS, type SceneThemePresetId } from '../model/sceneTheme';
import { LightingManagerColorField, LightingManagerNumberField, LightingManagerToggle } from './LightingBakeManagerWidgets';

export function LightingBakeManagerAppearance({ appearance, disabled, onChange, onPreset }: {
  appearance: SceneAppearanceConfig; disabled: boolean;
  onChange: (appearance: SceneAppearanceConfig) => void; onPreset: (id: SceneThemePresetId) => void;
}) {
  const patch = (value: Partial<SceneAppearanceConfig>) => onChange({ ...appearance, ...value });
  return <details className="lighting-manager-card lighting-manager-config-section">
    <summary>显示效果<span>背景、曝光与雾</span></summary>
    <label className="lighting-manager-field"><span>显示预设</span><select aria-label="显示预设" value="" disabled={disabled}
      onChange={event => { if (event.target.value) onPreset(event.target.value as SceneThemePresetId); }}>
      <option value="">选择后暂存到草稿</option>{SCENE_THEME_PRESETS.map(preset => <option key={preset.id} value={preset.id}>{preset.name}</option>)}
    </select></label>
    <p className="lighting-manager-note">显示设置在应用配置后生效；曝光、背景和雾的调整不改变已烘焙照明。</p>
    <LightingManagerColorField label="背景颜色" value={appearance.backgroundColor} disabled={disabled} onChange={backgroundColor => patch({ backgroundColor })} />
    <LightingManagerToggle label="显示天空盒" checked={appearance.skyboxVisible} disabled={disabled} onChange={skyboxVisible => patch({ skyboxVisible })} />
    <p className="lighting-manager-note">显示天空盒需要先配置场景天空盒；若使用天空盒对象，请保持对象及其上级可见。选择 GLB 标准环境时，天空盒只作为背景，照明与反射仍来自标准环境。隐藏背景不会关闭环境照明。</p>
    <LightingManagerNumberField label="曝光" value={appearance.exposure} min={0.1} max={4} step={0.05} disabled={disabled} onChange={exposure => patch({ exposure })} />
    <LightingManagerToggle label="色调映射" checked={appearance.toneMappingEnabled} disabled={disabled} onChange={toneMappingEnabled => patch({ toneMappingEnabled })} />
    <label className="lighting-manager-field"><span>色调映射算法</span><select aria-label="色调映射算法" value={appearance.toneMappingType ?? 'aces'} disabled={disabled || !appearance.toneMappingEnabled}
      onChange={event => {
        const value = event.target.value as 'aces' | 'pbr-neutral' | 'standard';
        const next = { ...appearance };
        if (value === 'aces') delete next.toneMappingType;
        else next.toneMappingType = value;
        onChange(next);
      }}>
      <option value="aces">ACES 电影级（默认）</option>
      <option value="pbr-neutral">Khronos PBR Neutral（工业真色彩）</option>
      <option value="standard">标准</option>
    </select></label>
    <LightingManagerNumberField label="对比度" value={appearance.contrast} min={0.1} max={3} step={0.05} disabled={disabled} onChange={contrast => patch({ contrast })} />
    <LightingManagerNumberField label="色彩饱和度" value={appearance.saturation ?? 0} min={-100} max={100} step={2} disabled={disabled}
      onChange={saturation => {
        const next = { ...appearance };
        if (Math.abs(saturation) <= 0.001) delete next.saturation;
        else next.saturation = saturation;
        onChange(next);
      }} />
    <LightingManagerToggle label="防色带抖动（Dithering）" checked={appearance.ditheringEnabled === true} disabled={disabled}
      onChange={ditheringEnabled => {
        const next = { ...appearance };
        if (ditheringEnabled) next.ditheringEnabled = true;
        else delete next.ditheringEnabled;
        onChange(next);
      }} />
    <LightingManagerNumberField label="锐化强度" value={appearance.sharpenAmount ?? 0} min={0} max={1} step={0.05} disabled={disabled}
      onChange={sharpenAmount => {
        const next = { ...appearance };
        if (sharpenAmount <= 0) delete next.sharpenAmount;
        else next.sharpenAmount = sharpenAmount;
        onChange(next);
      }} />
    <LightingManagerNumberField label="光学暗角" value={appearance.vignetteWeight ?? 0} min={0} max={5} step={0.1} disabled={disabled}
      onChange={vignetteWeight => {
        const next = { ...appearance };
        if (vignetteWeight <= 0) delete next.vignetteWeight;
        else next.vignetteWeight = vignetteWeight;
        onChange(next);
      }} />
    <LightingManagerNumberField label="特效光晕" value={appearance.glowIntensity} min={0} max={3} step={0.05} disabled={disabled} onChange={glowIntensity => patch({ glowIntensity })} />
    <label className="lighting-manager-field"><span>接触暗影（SSAO）</span><select aria-label="接触暗影" value={appearance.ssaoMode ?? 'off'} disabled={disabled}
      onChange={event => {
        const value = event.target.value as 'off' | 'balanced' | 'high';
        if (value === 'off') {
          const next = { ...appearance };
          delete next.ssaoMode;
          onChange(next);
        } else patch({ ssaoMode: value });
      }}>
      <option value="off">关闭</option>
      <option value="balanced">标准（半分辨率）</option>
      <option value="high">高清</option>
    </select></label>
    <p className="lighting-manager-note">无需 Blender，实时在货架、托盘和设备底部生成接触暗影；WebGL2 不支持时安全跳过。</p>
    <label className="lighting-manager-field"><span>屏幕空间反射（SSR）</span><select aria-label="屏幕空间反射" value={appearance.ssrMode ?? 'off'} disabled={disabled}
      onChange={event => {
        const value = event.target.value as 'off' | 'balanced' | 'high';
        if (value === 'off') {
          const next = { ...appearance };
          delete next.ssrMode;
          onChange(next);
        } else patch({ ssrMode: value });
      }}>
      <option value="off">关闭</option>
      <option value="balanced">标准（半分辨率）</option>
      <option value="high">高清（平滑反射）</option>
    </select></label>
    <p className="lighting-manager-note">在环氧地坪、金属设备与玻璃表面生成实时环境倒影；核显或流畅性能档会自动安全降载。</p>
    <LightingManagerToggle label="柔和泛光" checked={appearance.bloomEnabled} disabled={disabled} onChange={bloomEnabled => patch({ bloomEnabled })} />
    <LightingManagerNumberField label="泛光强度" value={appearance.bloomWeight} min={0} max={1} step={0.05} disabled={disabled || !appearance.bloomEnabled}
      onChange={bloomWeight => patch({ bloomWeight })} />
    <LightingManagerNumberField label="泛光阈值" value={appearance.bloomThreshold ?? 0.95} min={0} max={2} step={0.05} disabled={disabled || !appearance.bloomEnabled}
      onChange={bloomThreshold => {
        const next = { ...appearance };
        if (Math.abs(bloomThreshold - 0.95) <= 0.001) delete next.bloomThreshold;
        else next.bloomThreshold = bloomThreshold;
        onChange(next);
      }} />
    <LightingManagerToggle label="泛光抗锯齿（MSAA）" checked={appearance.bloomMsaaEnabled === true} disabled={disabled || !appearance.bloomEnabled}
      onChange={bloomMsaaEnabled => patch({ bloomMsaaEnabled })} />
    <p className="lighting-manager-note">改善柔和泛光画面的边缘锯齿，会增加 GPU 开销；仅在柔和泛光开启时生效。</p>
    <LightingManagerToggle label="距离雾" checked={appearance.fogEnabled} disabled={disabled} onChange={fogEnabled => patch({ fogEnabled })} />
    <LightingManagerColorField label="雾颜色" value={appearance.fogColor} disabled={disabled || !appearance.fogEnabled} onChange={fogColor => patch({ fogColor })} />
    <LightingManagerNumberField label="起雾距离" value={appearance.fogStart} min={0} max={Math.min(100000, appearance.fogEnd - 1)} unit="米"
      disabled={disabled || !appearance.fogEnabled} onChange={fogStart => patch({ fogStart })} />
    <LightingManagerNumberField label="最远雾距离" value={appearance.fogEnd} min={appearance.fogStart + 1} max={200000} unit="米"
      disabled={disabled || !appearance.fogEnabled} onChange={fogEnd => patch({ fogEnd })} />
  </details>;
}
