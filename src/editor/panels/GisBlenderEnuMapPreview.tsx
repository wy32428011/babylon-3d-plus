import { useMemo, useRef, useState } from 'react';
import type {
  GisBlenderDroneVideoConfig,
  GisBlenderExcludeBox,
  GisBlenderHeroBuildingSpec,
  GisBlenderPreviewGeometry,
  GisBlenderSignSpec,
} from '../../../electron/shared/gisBlenderModelingContract';
import { GisEnuMapHelpTip } from './gisBlenderHelpTips';

export type GisEnuMapPickMode =
  | 'inspect'
  | 'exclude-box'
  | 'hero'
  | 'sign'
  | 'drone-target'
  | 'drone-waypoint';

type Props = {
  boundsEnu: { x0: number; x1: number; y0: number; y1: number };
  orthoImageDataUrl?: string | null;
  previewGeometry?: GisBlenderPreviewGeometry | null;
  excludeBoxes: readonly GisBlenderExcludeBox[];
  heroBuildings: readonly GisBlenderHeroBuildingSpec[];
  signs: readonly GisBlenderSignSpec[];
  droneConfig?: GisBlenderDroneVideoConfig | null;
  activePickMode: GisEnuMapPickMode;
  onPickModeChange: (mode: GisEnuMapPickMode) => void;
  onPickPoint?: (x: number, y: number, mode: GisEnuMapPickMode) => void;
  onPickBox?: (x0: number, y0: number, x1: number, y1: number) => void;
  readOnly?: boolean;
};

const SVG_W = 680;

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function pointsToSvgAttr(
  pts: readonly [number, number][],
  toSvgX: (x: number) => number,
  toSvgY: (y: number) => number,
): string {
  return pts.map(([x, y]) => `${toSvgX(x).toFixed(1)},${toSvgY(y).toFixed(1)}`).join(' ');
}

function heroCorners(hero: GisBlenderHeroBuildingSpec): [number, number][] {
  const rad = (hero.yawDegrees * Math.PI) / 180;
  const ca = Math.cos(rad);
  const sa = Math.sin(rad);
  const hx = hero.lengthMeters * 0.5;
  const hy = hero.widthMeters * 0.5;
  return [
    [-hx, -hy],
    [hx, -hy],
    [hx, hy],
    [-hx, hy],
  ].map(([u, v]) => [hero.cx + u * ca - v * sa, hero.cy + u * sa + v * ca]);
}

export function GisBlenderEnuMapPreview({
  boundsEnu,
  orthoImageDataUrl = null,
  previewGeometry = null,
  excludeBoxes,
  heroBuildings,
  signs,
  droneConfig = null,
  activePickMode,
  onPickModeChange,
  onPickPoint,
  onPickBox,
  readOnly = false,
}: Props) {
  const svgRef = useRef<SVGSVGElement>(null);
  const [showOrtho, setShowOrtho] = useState(true);
  const [hoverEnu, setHoverEnu] = useState<{ x: number; y: number } | null>(null);
  const [boxFirstCorner, setBoxFirstCorner] = useState<{ x: number; y: number } | null>(null);
  const [lastPickedText, setLastPickedText] = useState<string | null>(null);

  const effectiveBounds = previewGeometry?.boundsEnu ?? boundsEnu;
  const x0 = effectiveBounds.x0;
  const x1 = effectiveBounds.x1;
  const y0 = effectiveBounds.y0;
  const y1 = effectiveBounds.y1;
  const spanX = Math.max(20, x1 - x0);
  const spanY = Math.max(20, y1 - y0);
  const svgH = Math.max(280, Math.min(540, Math.round((SVG_W * spanY) / spanX)));

  const toSvgX = (ex: number): number => ((ex - x0) / spanX) * SVG_W;
  const toSvgY = (ey: number): number => ((y1 - ey) / spanY) * svgH;

  const gridLines = useMemo(() => {
    const xs: Array<{ val: number; pos: number; major: boolean; origin: boolean }> = [];
    const ys: Array<{ val: number; pos: number; major: boolean; origin: boolean }> = [];
    const step = spanX > 1600 || spanY > 1600 ? 100 : 50;
    const majorMod = step === 100 ? 200 : 100;

    for (let gx = Math.ceil(x0 / step) * step; gx <= x1; gx += step) {
      xs.push({
        val: Math.round(gx),
        pos: ((gx - x0) / spanX) * SVG_W,
        major: Math.abs(gx % majorMod) < 1e-6,
        origin: Math.abs(gx) < 1e-6,
      });
    }
    for (let gy = Math.ceil(y0 / step) * step; gy <= y1; gy += step) {
      ys.push({
        val: Math.round(gy),
        pos: ((y1 - gy) / spanY) * svgH,
        major: Math.abs(gy % majorMod) < 1e-6,
        origin: Math.abs(gy) < 1e-6,
      });
    }
    return { xs, ys, step, majorMod };
  }, [x0, x1, y0, y1, spanX, spanY, svgH]);

  function clientToEnu(clientX: number, clientY: number): { x: number; y: number } | null {
    const svg = svgRef.current;
    if (!svg) return null;
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const u = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const v = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
    return {
      x: round1(x0 + u * spanX),
      y: round1(y1 - v * spanY),
    };
  }

  function handleSvgClick(event: React.MouseEvent<SVGSVGElement>): void {
    const pt = clientToEnu(event.clientX, event.clientY);
    if (!pt) return;
    if (readOnly || activePickMode === 'inspect') {
      setLastPickedText(`拾取坐标：东 E = ${pt.x} m，北 N = ${pt.y} m`);
      return;
    }
    if (activePickMode === 'exclude-box') {
      if (!boxFirstCorner) {
        setBoxFirstCorner(pt);
        setLastPickedText(`已定起点 (${pt.x}, ${pt.y})，请再点击对角点完成拆迁排除区拉框…`);
        return;
      }
      const bx0 = Math.min(boxFirstCorner.x, pt.x);
      const bx1 = Math.max(boxFirstCorner.x, pt.x);
      const by0 = Math.min(boxFirstCorner.y, pt.y);
      const by1 = Math.max(boxFirstCorner.y, pt.y);
      setBoxFirstCorner(null);
      if (bx1 - bx0 >= 1 && by1 - by0 >= 1) {
        onPickBox?.(bx0, by0, bx1, by1);
        setLastPickedText(`已新增拆迁排除区：X=[${bx0}, ${bx1}] m，Y=[${by0}, ${by1}] m`);
      } else {
        setLastPickedText('选框面积过小（需 ≥ 1m × 1m），已取消。');
      }
      return;
    }
    onPickPoint?.(pt.x, pt.y, activePickMode);
    setLastPickedText(`已定位坐标：东 E = ${pt.x} m，北 N = ${pt.y} m`);
  }

  const modeHint =
    activePickMode === 'exclude-box'
      ? boxFirstCorner
        ? '点击对角点完成拆迁伪框排除区'
        : '依次点击两个对角点划定拆迁伪框排除区'
      : activePickMode === 'hero'
        ? '点击地图在目标位置新增核心建筑'
        : activePickMode === 'sign'
          ? '点击地图在目标位置新增独立 3D 立体招牌'
          : activePickMode === 'drone-target'
            ? '点击地图设定 360° 环绕注视中心 (targetX, targetY)'
            : activePickMode === 'drone-waypoint'
              ? '点击地图按顺序追加低空 FPV 航拍样条航点'
              : '移动鼠标实时读出局部 ENU 米制坐标 (E, N)';

  const draftBoxRect =
    activePickMode === 'exclude-box' && boxFirstCorner && hoverEnu
      ? {
          x: Math.min(toSvgX(boxFirstCorner.x), toSvgX(hoverEnu.x)),
          y: Math.min(toSvgY(boxFirstCorner.y), toSvgY(hoverEnu.y)),
          w: Math.abs(toSvgX(hoverEnu.x) - toSvgX(boxFirstCorner.x)),
          h: Math.abs(toSvgY(hoverEnu.y) - toSvgY(boxFirstCorner.y)),
        }
      : null;

  return (
    <div className="gis-blender-map-wrap">
      <div className="gis-blender-map-toolbar">
        <div className="gis-blender-map-modes" role="group" aria-label="ENU 交互拾取模式">
          {(
            [
              ['inspect', '仅读坐标'],
              ['exclude-box', '拉框拆迁排除区'],
              ['hero', '点选核心建筑'],
              ['sign', '点选 3D 招牌'],
              ['drone-target', '点选环绕中心'],
              ['drone-waypoint', '点选 FPV 航点'],
            ] as const
          ).map(([mode, label]) => (
            <button
              key={mode}
              type="button"
              disabled={readOnly && mode !== 'inspect'}
              className={`gis-blender-map-mode-btn${activePickMode === mode ? ' is-active' : ''}`}
              onClick={() => {
                setBoxFirstCorner(null);
                onPickModeChange(mode);
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="gis-blender-map-toolbar-right">
          {orthoImageDataUrl ? (
            <label className="gis-blender-map-toggle">
              <input
                type="checkbox"
                checked={showOrtho}
                onChange={(e) => setShowOrtho(e.target.checked)}
              />
              叠加卫星底图
            </label>
          ) : null}
          <GisEnuMapHelpTip />
        </div>
      </div>

      <div className="gis-blender-map-stage">
        <svg
          ref={svgRef}
          className={`gis-blender-map-svg${activePickMode !== 'inspect' && !readOnly ? ' is-picking' : ''}`}
          viewBox={`0 0 ${SVG_W} ${svgH}`}
          onMouseMove={(e) => setHoverEnu(clientToEnu(e.clientX, e.clientY))}
          onMouseLeave={() => setHoverEnu(null)}
          onClick={handleSvgClick}
        >
          <rect x={0} y={0} width={SVG_W} height={svgH} fill="#0b1322" />

          {orthoImageDataUrl && showOrtho ? (
            <image
              href={orthoImageDataUrl}
              x={0}
              y={0}
              width={SVG_W}
              height={svgH}
              preserveAspectRatio="none"
              opacity={0.62}
            />
          ) : null}

          {/* 50m / 100m ENU 坐标网格 */}
          {gridLines.xs.map((ln) => (
            <g key={`gx-${ln.val}`}>
              <line
                x1={ln.pos}
                y1={0}
                x2={ln.pos}
                y2={svgH}
                stroke={
                  ln.origin
                    ? 'rgba(248, 113, 113, 0.72)'
                    : ln.major
                      ? 'rgba(148, 163, 184, 0.34)'
                      : 'rgba(148, 163, 184, 0.14)'
                }
                strokeWidth={ln.origin ? 1.4 : 0.8}
              />
              {ln.major && ln.pos > 16 && ln.pos < SVG_W - 28 ? (
                <text x={ln.pos + 3} y={svgH - 6} fill="#94a3b8" fontSize={9.5}>
                  {ln.val}m
                </text>
              ) : null}
            </g>
          ))}
          {gridLines.ys.map((ln) => (
            <g key={`gy-${ln.val}`}>
              <line
                x1={0}
                y1={ln.pos}
                x2={SVG_W}
                y2={ln.pos}
                stroke={
                  ln.origin
                    ? 'rgba(56, 189, 248, 0.72)'
                    : ln.major
                      ? 'rgba(148, 163, 184, 0.34)'
                      : 'rgba(148, 163, 184, 0.14)'
                }
                strokeWidth={ln.origin ? 1.4 : 0.8}
              />
              {ln.major && ln.pos > 12 && ln.pos < svgH - 14 ? (
                <text x={4} y={ln.pos - 3} fill="#94a3b8" fontSize={9.5}>
                  {ln.val}m
                </text>
              ) : null}
            </g>
          ))}

          {/* 水体 */}
          {previewGeometry?.waters.map((w) => (
            <polygon
              key={w.id}
              points={pointsToSvgAttr(w.outer, toSvgX, toSvgY)}
              fill="rgba(14, 165, 233, 0.34)"
              stroke="#38bdf8"
              strokeWidth={1.1}
            />
          ))}

          {/* 道路与桥梁 */}
          {previewGeometry?.roads.map((rd) => (
            <polyline
              key={rd.id}
              points={pointsToSvgAttr(rd.points, toSvgX, toSvgY)}
              fill="none"
              stroke={rd.road_class === 'bridge' ? '#fbbf24' : 'rgba(203, 213, 225, 0.58)'}
              strokeWidth={rd.road_class === 'bridge' ? 2.6 : 1.4}
            />
          ))}

          {/* 清洗后普通建筑 */}
          {previewGeometry?.buildings.map((b) => (
            <polygon
              key={b.id}
              points={pointsToSvgAttr(b.outer, toSvgX, toSvgY)}
              fill="rgba(245, 158, 11, 0.28)"
              stroke="#fbbf24"
              strokeWidth={0.9}
            />
          ))}

          {/* 树木点 */}
          {previewGeometry?.trees.map((t, idx) => (
            <circle
              key={`tr-${idx}`}
              cx={toSvgX(t.x)}
              cy={toSvgY(t.y)}
              r={1.8}
              fill="rgba(74, 222, 128, 0.65)"
            />
          ))}

          {/* 拆迁排除框 */}
          {excludeBoxes.map((ex) => {
            const left = Math.min(toSvgX(ex.x0), toSvgX(ex.x1));
            const top = Math.min(toSvgY(ex.y0), toSvgY(ex.y1));
            const rw = Math.abs(toSvgX(ex.x1) - toSvgX(ex.x0));
            const rh = Math.abs(toSvgY(ex.y1) - toSvgY(ex.y0));
            return (
              <g key={ex.id}>
                <rect
                  x={left}
                  y={top}
                  width={rw}
                  height={rh}
                  fill="rgba(239, 68, 68, 0.16)"
                  stroke="#f87171"
                  strokeWidth={1.5}
                  strokeDasharray="5 3"
                />
                {ex.label ? (
                  <text x={left + 4} y={top + 12} fill="#fca5a5" fontSize={10}>
                    {ex.label}
                  </text>
                ) : null}
              </g>
            );
          })}

          {/* Hero 核心建筑 */}
          {heroBuildings.map((h) => {
            const corners = heroCorners(h);
            return (
              <g key={h.id}>
                <polygon
                  points={pointsToSvgAttr(corners, toSvgX, toSvgY)}
                  fill="rgba(34, 211, 238, 0.34)"
                  stroke="#67e8f9"
                  strokeWidth={1.8}
                />
                <text
                  x={toSvgX(h.cx)}
                  y={toSvgY(h.cy) + 3}
                  textAnchor="middle"
                  fill="#ecfeff"
                  fontSize={10}
                  fontWeight={600}
                >
                  {h.name}
                </text>
              </g>
            );
          })}

          {/* 独立 3D 招牌 */}
          {signs.map((s) => {
            const sx = toSvgX(s.x);
            const sy = toSvgY(s.y);
            return (
              <g key={s.id}>
                <polygon
                  points={`${sx},${sy - 5} ${sx + 5},${sy} ${sx},${sy + 5} ${sx - 5},${sy}`}
                  fill="#f472b6"
                  stroke="#fdf2f8"
                  strokeWidth={1}
                />
                <text x={sx + 7} y={sy + 3} fill="#fbcfe8" fontSize={9.5}>
                  {s.text}
                </text>
              </g>
            );
          })}

          {/* 无人机航拍轨迹可视化 */}
          {droneConfig && droneConfig.mode === 'orbit-360' ? (
            <g>
              <ellipse
                cx={toSvgX(droneConfig.targetX)}
                cy={toSvgY(droneConfig.targetY)}
                rx={(droneConfig.orbitRadiusMeters / spanX) * SVG_W}
                ry={(droneConfig.orbitRadiusMeters / spanY) * svgH}
                fill="none"
                stroke="#a78bfa"
                strokeWidth={1.6}
                strokeDasharray="6 4"
              />
              {droneConfig.orbitRadiusDeltaMeters > 0 ? (
                <>
                  <ellipse
                    cx={toSvgX(droneConfig.targetX)}
                    cy={toSvgY(droneConfig.targetY)}
                    rx={(Math.max(15, droneConfig.orbitRadiusMeters - droneConfig.orbitRadiusDeltaMeters) / spanX) * SVG_W}
                    ry={(Math.max(15, droneConfig.orbitRadiusMeters - droneConfig.orbitRadiusDeltaMeters) / spanY) * svgH}
                    fill="none"
                    stroke="rgba(167, 139, 250, 0.36)"
                    strokeWidth={1}
                    strokeDasharray="2 3"
                  />
                  <ellipse
                    cx={toSvgX(droneConfig.targetX)}
                    cy={toSvgY(droneConfig.targetY)}
                    rx={((droneConfig.orbitRadiusMeters + droneConfig.orbitRadiusDeltaMeters) / spanX) * SVG_W}
                    ry={((droneConfig.orbitRadiusMeters + droneConfig.orbitRadiusDeltaMeters) / spanY) * svgH}
                    fill="none"
                    stroke="rgba(167, 139, 250, 0.36)"
                    strokeWidth={1}
                    strokeDasharray="2 3"
                  />
                </>
              ) : null}
              <circle
                cx={toSvgX(droneConfig.targetX)}
                cy={toSvgY(droneConfig.targetY)}
                r={4}
                fill="#c4b5fd"
              />
            </g>
          ) : null}

          {droneConfig && droneConfig.mode === 'fpv-flythrough' && droneConfig.fpvWaypoints.length > 0 ? (
            <g>
              <polyline
                points={droneConfig.fpvWaypoints
                  .map((w) => `${toSvgX(w.x).toFixed(1)},${toSvgY(w.y).toFixed(1)}`)
                  .join(' ')}
                fill="none"
                stroke="#a78bfa"
                strokeWidth={2}
              />
              {droneConfig.fpvWaypoints.map((w, idx) => (
                <g key={`wp-${idx}`}>
                  <circle
                    cx={toSvgX(w.x)}
                    cy={toSvgY(w.y)}
                    r={6.5}
                    fill="#7c3aed"
                    stroke="#ede9fe"
                    strokeWidth={1.2}
                  />
                  <text
                    x={toSvgX(w.x)}
                    y={toSvgY(w.y) + 3}
                    textAnchor="middle"
                    fill="#ffffff"
                    fontSize={8.5}
                    fontWeight={700}
                  >
                    {idx + 1}
                  </text>
                </g>
              ))}
            </g>
          ) : null}

          {/* 拆迁区实时拉框草图 */}
          {draftBoxRect ? (
            <rect
              x={draftBoxRect.x}
              y={draftBoxRect.y}
              width={draftBoxRect.w}
              height={draftBoxRect.h}
              fill="rgba(248, 113, 113, 0.16)"
              stroke="#fca5a5"
              strokeWidth={1.6}
              strokeDasharray="4 2"
            />
          ) : null}

          {/* 指北针 */}
          <g transform={`translate(${SVG_W - 24}, 22)`}>
            <line x1={0} y1={12} x2={0} y2={-8} stroke="#f8fafc" strokeWidth={1.8} />
            <polygon points="0,-11 -4,-4 4,-4" fill="#f8fafc" />
            <text x={0} y={23} textAnchor="middle" fill="#f8fafc" fontSize={10} fontWeight={700}>
              N
            </text>
          </g>
        </svg>
      </div>

      <div className="gis-blender-map-statusbar">
        <span>
          {hoverEnu
            ? `指针 ENU：东 E = ${hoverEnu.x} m，北 N = ${hoverEnu.y} m`
            : `网格步进：${gridLines.step}m / ${gridLines.majorMod}m ｜ 范围 [${Math.round(x0)}, ${Math.round(x1)}] × [${Math.round(y0)}, ${Math.round(y1)}] m`}
        </span>
        <span className="gis-blender-map-hint">{lastPickedText ?? modeHint}</span>
      </div>

      <div className="gis-blender-map-legend">
        <span><i style={{ background: '#fbbf24' }} /> 建筑/桥梁</span>
        <span><i style={{ background: '#38bdf8' }} /> 水体</span>
        <span><i style={{ background: '#67e8f9' }} /> Hero 建筑</span>
        <span><i style={{ background: '#f87171' }} /> 拆迁排除区</span>
        <span><i style={{ background: '#f472b6' }} /> 3D 招牌</span>
        <span><i style={{ background: '#a78bfa' }} /> 航拍轨道</span>
        <span><i style={{ background: '#4ade80' }} /> 乔木</span>
      </div>
    </div>
  );
}
