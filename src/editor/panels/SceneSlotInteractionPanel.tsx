import {
  applySlotInteractionPreset,
  resolveSceneSlotInteractionSettings,
  SLOT_INTERACTION_PRESETS,
  SLOT_INTERACTION_RANGES,
  type SceneSlotInteractionSettings,
  type SlotFocusAngleMode,
  type SlotFocusSettings,
  type SlotHighlightOcclusionMode,
  type SlotHighlightStyleSettings,
  type SlotInteractionBuiltInPresetId,
} from '../model/sceneSlotInteraction';
import { useEditorStore } from '../store/editorStore';
import { CollapsibleFieldset } from '../ui/CollapsibleFieldset';

const OCCLUSION_MODE_OPTIONS: readonly { value: SlotHighlightOcclusionMode; label: string }[] = [
  { value: 'occluded', label: '真实遮挡（推荐）' },
  { value: 'xray', label: '半透明透视（X-Ray）' },
  { value: 'always-on-top', label: '穿透置顶（旧版）' },
];

const FOCUS_ANGLE_MODE_OPTIONS: readonly { value: SlotFocusAngleMode; label: string }[] = [
  { value: 'front-normal', label: '自动对准正面（推荐）' },
  { value: 'preserve', label: '保持当前视角' },
  { value: 'fixed-isometric', label: '固定斜上方视角' },
];

const BUILTIN_PRESET_LIST = Object.values(SLOT_INTERACTION_PRESETS);

/** 米转毫米用于表单展示，消除浮点尾数噪声。 */
function metersToMillimeters(meters: number): number {
  return Math.round(meters * 1000 * 100) / 100;
}

/** 毫米转米提交底层配置。 */
function millimetersToMeters(millimeters: number): number {
  return Math.round(millimeters * 1000) / 1_000_000;
}

type SceneSlotInteractionPanelProps = {
  readOnly?: boolean;
};

export function SceneSlotInteractionPanel({ readOnly = false }: SceneSlotInteractionPanelProps) {
  const configured = useEditorStore((state) => state.scene.sceneSettings.slotInteraction);
  const runtimeMode = useEditorStore((state) => state.runtimeMode);
  const updateSettings = useEditorStore((state) => state.updateSceneSlotInteractionSettings);

  const settings = resolveSceneSlotInteractionSettings(configured);
  const { highlight, focus } = settings;
  const disabled = readOnly || runtimeMode === 'preview';
  const hasExplicitConfig = configured !== undefined;

  function commitHighlight(patch: Partial<SlotHighlightStyleSettings>, label = '修改虚拟货格高亮样式'): void {
    if (disabled) return;
    const next: SceneSlotInteractionSettings = {
      version: 1,
      preset: 'custom',
      highlight: { ...highlight, ...patch },
      focus: { ...focus },
    };
    updateSettings(next, label);
  }

  function commitFocus(patch: Partial<SlotFocusSettings>, label = '修改虚拟货格聚焦设置'): void {
    if (disabled) return;
    const next: SceneSlotInteractionSettings = {
      version: 1,
      preset: 'custom',
      highlight: { ...highlight },
      focus: { ...focus, ...patch },
    };
    updateSettings(next, label);
  }

  function handlePresetChange(value: string): void {
    if (disabled || value === 'custom') return;
    const presetId = value as SlotInteractionBuiltInPresetId;
    if (!(presetId in SLOT_INTERACTION_PRESETS)) return;
    updateSettings(applySlotInteractionPreset(presetId), '套用虚拟货格预设');
  }

  function handleReset(): void {
    if (disabled || !hasExplicitConfig) return;
    updateSettings(null, '恢复虚拟货格默认配置');
  }

  function renderNumberRow(options: {
    keyId: string;
    label: string;
    value: number;
    min: number;
    max: number;
    step: number;
    title?: string;
    resolveEffective?: (clamped: number) => number;
    onCommit: (nextValue: number) => void;
  }) {
    return (
      <label className="inspector-row" key={options.keyId} title={options.title}>
        <span>{options.label}</span>
        <input
          key={`${options.keyId}-${options.value}`}
          type="number"
          min={options.min}
          max={options.max}
          step={options.step}
          defaultValue={options.value}
          disabled={disabled}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur();
          }}
          onBlur={(event) => {
            const raw = event.currentTarget.value.trim();
            const parsed = raw === '' ? NaN : Number(raw);
            if (Number.isFinite(parsed)) {
              const clamped = Math.min(options.max, Math.max(options.min, parsed));
              const effective = options.resolveEffective ? options.resolveEffective(clamped) : clamped;
              options.onCommit(effective);
              event.currentTarget.value = String(effective);
            } else {
              event.currentTarget.value = String(options.value);
            }
          }}
        />
      </label>
    );
  }

  const edgeThicknessMm = metersToMillimeters(highlight.edgeThicknessMeters);
  const edgeMinMm = metersToMillimeters(SLOT_INTERACTION_RANGES.edgeThicknessMeters.min);
  const edgeMaxMm = metersToMillimeters(SLOT_INTERACTION_RANGES.edgeThicknessMeters.max);

  const glowSpreadMm = metersToMillimeters(highlight.glowSpreadMeters);
  const glowSpreadMinMm = metersToMillimeters(SLOT_INTERACTION_RANGES.glowSpreadMeters.min);
  const glowSpreadMaxMm = metersToMillimeters(SLOT_INTERACTION_RANGES.glowSpreadMeters.max);

  return (
    <CollapsibleFieldset title="虚拟货格高亮与聚焦" className="scene-slot-interaction-panel">
      <p className="muted">
        {hasExplicitConfig
          ? '本场景已自定义虚拟货格交互表现，编辑器预览与发布 Web Viewer 同步生效。'
          : '当前使用默认配置（真实遮挡、细线光晕与正面聚焦）；修改任一项后保存到本场景。'}
      </p>

      <label className="inspector-row">
        <span>风格预设</span>
        <select
          aria-label="虚拟货格风格预设"
          disabled={disabled}
          value={settings.preset}
          onChange={(event) => handlePresetChange(event.target.value)}
        >
          {BUILTIN_PRESET_LIST.map((preset) => (
            <option key={preset.id} value={preset.id} title={preset.description}>
              {preset.label}
            </option>
          ))}
          {settings.preset === 'custom' ? <option value="custom">自定义</option> : null}
        </select>
      </label>

      <div className="scene-settings-button-row">
        <button
          type="button"
          disabled={disabled || !hasExplicitConfig}
          onClick={handleReset}
          title="清除本场景的自定义配置，恢复系统默认"
        >
          恢复默认
        </button>
      </div>

      <span className="scene-effect-title">高亮外观</span>

      <label className="inspector-row">
        <span>遮挡模式</span>
        <select
          aria-label="虚拟货格遮挡模式"
          disabled={disabled}
          value={highlight.occlusionMode}
          onChange={(event) => commitHighlight({ occlusionMode: event.target.value as SlotHighlightOcclusionMode })}
        >
          {OCCLUSION_MODE_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </label>

      {highlight.occlusionMode === 'xray'
        ? renderNumberRow({
            keyId: 'occludedOpacity',
            label: '被遮挡透明度',
            value: highlight.occludedOpacity,
            min: SLOT_INTERACTION_RANGES.occludedOpacity.min,
            max: SLOT_INTERACTION_RANGES.occludedOpacity.max,
            step: 0.05,
            title: 'X-Ray 模式下被前方物体遮挡部分的显示透明度',
            onCommit: (occludedOpacity) => commitHighlight({ occludedOpacity }),
          })
        : null}

      <label className="inspector-row">
        <span>边框颜色</span>
        <input
          aria-label="虚拟货格边框颜色"
          type="color"
          disabled={disabled}
          value={highlight.edgeColor}
          onChange={(event) => commitHighlight({ edgeColor: event.target.value })}
        />
      </label>

      {renderNumberRow({
        keyId: 'edgeOpacity',
        label: '边框透明度',
        value: highlight.edgeOpacity,
        min: SLOT_INTERACTION_RANGES.edgeOpacity.min,
        max: SLOT_INTERACTION_RANGES.edgeOpacity.max,
        step: 0.05,
        onCommit: (edgeOpacity) => commitHighlight({ edgeOpacity }),
      })}

      {renderNumberRow({
        keyId: 'edgeThicknessMm',
        label: '边框粗细 (mm)',
        value: edgeThicknessMm,
        min: edgeMinMm,
        max: edgeMaxMm,
        step: 1,
        title: '货格高亮边框线宽，单位毫米（mm）',
        onCommit: (mm) => commitHighlight({ edgeThicknessMeters: millimetersToMeters(mm) }),
      })}

      <label className="inspector-row">
        <span>填充颜色</span>
        <input
          aria-label="虚拟货格填充颜色"
          type="color"
          disabled={disabled}
          value={highlight.fillColor}
          onChange={(event) => commitHighlight({ fillColor: event.target.value })}
        />
      </label>

      {renderNumberRow({
        keyId: 'fillOpacity',
        label: '填充透明度',
        value: highlight.fillOpacity,
        min: SLOT_INTERACTION_RANGES.fillOpacity.min,
        max: SLOT_INTERACTION_RANGES.fillOpacity.max,
        step: 0.02,
        onCommit: (fillOpacity) => commitHighlight({ fillOpacity }),
      })}

      {renderNumberRow({
        keyId: 'sizeScale',
        label: '选框缩放倍率',
        value: highlight.sizeScale,
        min: SLOT_INTERACTION_RANGES.sizeScale.min,
        max: SLOT_INTERACTION_RANGES.sizeScale.max,
        step: 0.005,
        title: '相对单格净尺寸的外扩比例，避免与货架框重叠闪烁',
        onCommit: (sizeScale) => commitHighlight({ sizeScale }),
      })}

      <label className="inspector-row">
        <span>启用外光晕</span>
        <input
          aria-label="虚拟货格启用外光晕"
          type="checkbox"
          disabled={disabled}
          checked={highlight.glowEnabled}
          onChange={(event) => commitHighlight({ glowEnabled: event.target.checked })}
        />
      </label>

      {highlight.glowEnabled ? (
        <>
          <label className="inspector-row">
            <span>光晕颜色</span>
            <input
              aria-label="虚拟货格光晕颜色"
              type="color"
              disabled={disabled}
              value={highlight.glowColor}
              onChange={(event) => commitHighlight({ glowColor: event.target.value })}
            />
          </label>
          {renderNumberRow({
            keyId: 'glowIntensity',
            label: '光晕强度',
            value: highlight.glowIntensity,
            min: SLOT_INTERACTION_RANGES.glowIntensity.min,
            max: SLOT_INTERACTION_RANGES.glowIntensity.max,
            step: 0.05,
            onCommit: (glowIntensity) => commitHighlight({ glowIntensity }),
          })}
          {renderNumberRow({
            keyId: 'glowSpreadMm',
            label: '光晕扩散 (mm)',
            value: glowSpreadMm,
            min: glowSpreadMinMm,
            max: glowSpreadMaxMm,
            step: 2,
            title: '光晕向外扩散的宽度，单位毫米（mm）',
            onCommit: (mm) => commitHighlight({ glowSpreadMeters: millimetersToMeters(mm) }),
          })}
        </>
      ) : null}

      <label className="inspector-row">
        <span>呼吸脉冲</span>
        <input
          aria-label="虚拟货格呼吸脉冲"
          type="checkbox"
          disabled={disabled}
          checked={highlight.pulseEnabled}
          onChange={(event) => commitHighlight({ pulseEnabled: event.target.checked })}
        />
      </label>

      {highlight.pulseEnabled
        ? renderNumberRow({
            keyId: 'pulseSpeed',
            label: '脉冲频率 (Hz)',
            value: highlight.pulseSpeed,
            min: SLOT_INTERACTION_RANGES.pulseSpeed.min,
            max: SLOT_INTERACTION_RANGES.pulseSpeed.max,
            step: 0.1,
            onCommit: (pulseSpeed) => commitHighlight({ pulseSpeed }),
          })
        : null}

      <span className="scene-effect-title">聚焦视角</span>

      <label className="inspector-row">
        <span>聚焦角度模式</span>
        <select
          aria-label="虚拟货格聚焦角度模式"
          disabled={disabled}
          value={focus.angleMode}
          onChange={(event) => commitFocus({ angleMode: event.target.value as SlotFocusAngleMode })}
        >
          {FOCUS_ANGLE_MODE_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </label>

      {focus.angleMode !== 'preserve'
        ? renderNumberRow({
            keyId: 'pitchDegrees',
            label: '俯仰角 (°)',
            value: focus.pitchDegrees,
            min: SLOT_INTERACTION_RANGES.pitchDegrees.min,
            max: SLOT_INTERACTION_RANGES.pitchDegrees.max,
            step: 1,
            title: '聚焦时的相机俯视倾角（度）',
            onCommit: (pitchDegrees) => commitFocus({ pitchDegrees }),
          })
        : null}

      {renderNumberRow({
        keyId: 'radiusScale',
        label: '聚焦距离倍率',
        value: focus.radiusScale,
        min: SLOT_INTERACTION_RANGES.radiusScale.min,
        max: SLOT_INTERACTION_RANGES.radiusScale.max,
        step: 0.05,
        onCommit: (radiusScale) => commitFocus({ radiusScale }),
      })}

      {renderNumberRow({
        keyId: 'minRadiusMeters',
        label: '最小距离 (m)',
        value: focus.minRadiusMeters,
        min: SLOT_INTERACTION_RANGES.minRadiusMeters.min,
        max: SLOT_INTERACTION_RANGES.minRadiusMeters.max,
        step: 0.1,
        onCommit: (minRadiusMeters) => commitFocus({ minRadiusMeters }),
      })}

      {renderNumberRow({
        keyId: 'maxRadiusMeters',
        label: '最大距离 (m)',
        value: focus.maxRadiusMeters,
        min: SLOT_INTERACTION_RANGES.maxRadiusMeters.min,
        max: SLOT_INTERACTION_RANGES.maxRadiusMeters.max,
        step: 0.5,
        title: '0 表示不限制最大聚焦距离',
        resolveEffective: (clamped) => (clamped === 0 ? 0 : Math.max(focus.minRadiusMeters, clamped)),
        onCommit: (maxRadiusMeters) => commitFocus({ maxRadiusMeters }),
      })}

      {renderNumberRow({
        keyId: 'durationMs',
        label: '过渡时长 (ms)',
        value: focus.durationMs,
        min: SLOT_INTERACTION_RANGES.durationMs.min,
        max: SLOT_INTERACTION_RANGES.durationMs.max,
        step: 50,
        title: '0 表示瞬间定位，无过渡动画',
        resolveEffective: (clamped) => Math.round(clamped),
        onCommit: (durationMs) => commitFocus({ durationMs }),
      })}

      <label
        className="inspector-row"
        title="勾选后，数据中台通过搜索/定位货格坐标触发的聚焦也将使用上述视角与距离配置"
      >
        <span>同步用于搜索定位</span>
        <input
          aria-label="同步用于搜索定位"
          type="checkbox"
          disabled={disabled}
          checked={focus.applyToExternalSearch}
          onChange={(event) => commitFocus({ applyToExternalSearch: event.target.checked })}
        />
      </label>
    </CollapsibleFieldset>
  );
}
