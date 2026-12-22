export type PaintingLineCargoColorRule = {
  id: string;
  /** occupiedSkidPaintColors 原始值（字符串化并 trim 后按忽略大小写匹配）。 */
  value: string;
  /** 归一化 '#rrggbb' 颜色。 */
  color: string;
};

export type PaintingLineCargoPaintConfig = {
  enabled: boolean;
  /** 未匹配有效报文颜色时的回退颜色；null 表示保持模型原色。 */
  defaultColor: string | null;
  colorRules: PaintingLineCargoColorRule[];
  /** 匹配网格名或材质名的包含关键字；空数组表示不着色任何网格。 */
  meshKeywords: string[];
};

export const PAINTING_LINE_MAX_CARGO_COLOR_RULES = 64;
export const PAINTING_LINE_MAX_CARGO_KEYWORDS = 32;
export const DEFAULT_PAINTING_LINE_CARGO_MESH_KEYWORDS: readonly string[] = ['运输', '货物', 'Cargo', 'Workpiece'];

const NAMED_COLORS: Record<string, string> = {
  red: '#ff0000',
  crimson: '#dc143c',
  orange: '#ff8c00',
  yellow: '#ffd700',
  gold: '#ffd700',
  green: '#00b050',
  lime: '#00ff00',
  cyan: '#00c8ff',
  skyblue: '#38bdf8',
  blue: '#0066ff',
  royalblue: '#4169e1',
  navy: '#1e3a8a',
  purple: '#8b5cf6',
  violet: '#8b5cf6',
  magenta: '#ff00ff',
  pink: '#ff69b4',
  brown: '#8b4513',
  gray: '#808080',
  grey: '#808080',
  silver: '#c0c0c0',
  white: '#ffffff',
  black: '#141414',
  红: '#ff0000',
  红色: '#ff0000',
  大红: '#ff0000',
  橙: '#ff8c00',
  橙色: '#ff8c00',
  橘: '#ff8c00',
  橘色: '#ff8c00',
  黄: '#ffd700',
  黄色: '#ffd700',
  绿: '#00b050',
  绿色: '#00b050',
  青: '#00c8ff',
  青色: '#00c8ff',
  蓝: '#0066ff',
  蓝色: '#0066ff',
  紫: '#8b5cf6',
  紫色: '#8b5cf6',
  粉: '#ff69b4',
  粉色: '#ff69b4',
  粉红: '#ff69b4',
  棕: '#8b4513',
  棕色: '#8b4513',
  灰: '#808080',
  灰色: '#808080',
  白: '#ffffff',
  白色: '#ffffff',
  黑: '#141414',
  黑色: '#141414',
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function normalizePaintingLineHexColor(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(text) ?? /^0x([0-9a-f]{6})$/i.exec(text);
  if (!match) return null;
  let hex = match[1].toLowerCase();
  if (hex.length === 3) hex = [...hex].map(character => `${character}${character}`).join('');
  return `#${hex}`;
}

function toHexByte(value: number): string {
  return Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, '0');
}

export function parsePaintingLineColorText(value: string): string | null {
  const normalizedHex = normalizePaintingLineHexColor(value);
  if (normalizedHex) return normalizedHex;
  const text = value.trim();
  const bareHex = /^([0-9a-f]{6})$/i.exec(text);
  if (bareHex) return `#${bareHex[1].toLowerCase()}`;
  const rgbMatch = /^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/i.exec(text);
  if (rgbMatch) {
    const channels = [Number(rgbMatch[1]), Number(rgbMatch[2]), Number(rgbMatch[3])];
    if (channels.every(channel => channel >= 0 && channel <= 255)) {
      return `#${channels.map(toHexByte).join('')}`;
    }
    return null;
  }
  return NAMED_COLORS[text.toLowerCase()] ?? null;
}

export function createDefaultPaintingLineCargoPaintConfig(): PaintingLineCargoPaintConfig {
  return {
    enabled: true,
    defaultColor: null,
    colorRules: [],
    meshKeywords: [...DEFAULT_PAINTING_LINE_CARGO_MESH_KEYWORDS],
  };
}

export function sanitizePaintingLineCargoPaint(value: unknown): PaintingLineCargoPaintConfig {
  const fallback = createDefaultPaintingLineCargoPaintConfig();
  if (!isPlainRecord(value)) return fallback;

  const colorRules: PaintingLineCargoColorRule[] = [];
  const usedRuleIds = new Set<string>();
  if (Array.isArray(value.colorRules)) {
    for (let index = 0; index < value.colorRules.length && colorRules.length < PAINTING_LINE_MAX_CARGO_COLOR_RULES; index += 1) {
      const item = value.colorRules[index];
      if (!isPlainRecord(item)) continue;
      const color = normalizePaintingLineHexColor(item.color);
      if (!color) continue;
      const rawValue = item.value;
      const ruleValue = typeof rawValue === 'string' ? rawValue.trim().slice(0, 128)
        : typeof rawValue === 'number' && Number.isFinite(rawValue) ? String(rawValue).slice(0, 128) : '';
      const baseId = typeof item.id === 'string' && item.id.trim()
        ? item.id.trim().slice(0, 64) : `paint_color_rule_${index}`;
      let id = baseId;
      while (usedRuleIds.has(id)) id = `${baseId}_${index}`;
      usedRuleIds.add(id);
      colorRules.push({ id, value: ruleValue, color });
    }
  }

  let meshKeywords = fallback.meshKeywords;
  if (Array.isArray(value.meshKeywords)) {
    meshKeywords = [];
    const seenKeywords = new Set<string>();
    for (const item of value.meshKeywords) {
      if (typeof item !== 'string') continue;
      const keyword = item.trim().slice(0, 64);
      const key = keyword.toLowerCase();
      if (!keyword || seenKeywords.has(key)) continue;
      seenKeywords.add(key);
      meshKeywords.push(keyword);
      if (meshKeywords.length >= PAINTING_LINE_MAX_CARGO_KEYWORDS) break;
    }
  }

  return {
    enabled: value.enabled !== false,
    defaultColor: normalizePaintingLineHexColor(value.defaultColor),
    colorRules,
    meshKeywords,
  };
}

/** 把报文颜色值解析为最终 '#rrggbb'；返回 null 表示不着色、保持模型原色。 */
export function resolvePaintingLineCargoColor(
  rawColorValue: string | null | undefined,
  config: PaintingLineCargoPaintConfig,
): string | null {
  if (!config.enabled) return null;
  const text = rawColorValue === null || rawColorValue === undefined ? '' : String(rawColorValue).trim();
  if (text) {
    const lower = text.toLowerCase();
    for (const rule of config.colorRules) {
      const ruleKey = rule.value.trim().toLowerCase();
      if (ruleKey && ruleKey === lower) return normalizePaintingLineHexColor(rule.color) ?? config.defaultColor;
    }
    const parsed = parsePaintingLineColorText(text);
    if (parsed) return parsed;
  }
  return config.defaultColor;
}

/** 生成用于网格/材质名包含匹配的小写关键字列表。 */
export function normalizePaintingLineCargoKeywords(keywords: readonly string[]): string[] {
  return keywords.map(keyword => keyword.trim().toLowerCase()).filter(Boolean);
}

export function matchesPaintingLineCargoMesh(
  meshName: string,
  materialName: string | null | undefined,
  keywordsLower: readonly string[],
): boolean {
  if (keywordsLower.length === 0) return false;
  const meshKey = meshName.toLowerCase();
  const materialKey = materialName?.toLowerCase() ?? '';
  return keywordsLower.some(keyword => meshKey.includes(keyword) || (materialKey.length > 0 && materialKey.includes(keyword)));
}
