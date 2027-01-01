# -*- coding: utf-8 -*-
"""
mesh_builder_lib.py — 无项目硬编码路径的通用高速合批网格构建器与 glTF 2.0 (.glb) 兼容 PBR 材质库。
适用于 Blender 4.0+ / 5.2+ 无头模式 (headless)。纯 Python 列表累积几何后一次性 `from_pydata` 构建，
包含建筑环墙、带洞顶盖、道路条带、工业山墙双坡屋顶、四坡瓦顶、屋顶 3D 光伏板阵列、阔叶乔木、
真 3D 立体网格招牌字及 Blender 4.x/5.2+ 兼容 Fog Glow 合成器配置。
"""
import math
import os
import bpy
from mathutils import Vector
from mathutils.geometry import tessellate_polygon

_MATS = {}
MAT_INFO = {}
TILES = {}
_GLB_EXPORT_OVERRIDES = []


def reset_material_registry():
    _MATS.clear()
    MAT_INFO.clear()
    TILES.clear()
    _GLB_EXPORT_OVERRIDES.clear()


def set_materials_glb_export_mode(enabled: bool):
    """
    在导出 .glb 前临时绕过仅限 Cycles 的 Gamma/HueSaturation 调色节点，改为 100% 直连的
    ShaderNodeTexImage -> Principled BSDF.Base Color 链路（彻底杜绝 Mix/Gamma 引发的 glTF 贴图丢白）；
    导出完成后恢复 Cycles 渲染链路。
    """
    for rec in _GLB_EXPORT_OVERRIDES:
        nt = rec["nt"]
        bsdf = rec["bsdf"]
        base_in = bsdf.inputs["Base Color"]
        for lk in list(base_in.links):
            nt.links.remove(lk)
        if enabled:
            nt.links.new(rec["glb_out"], base_in)
        else:
            nt.links.new(rec["cycles_out"], base_in)


# ------------------------------------------------------------------ 色彩与 PBR 材质辅助
def srgb2lin(c: float) -> float:
    c = c / 255.0
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def hexcol(h: str, a: float = 1.0):
    h = h.lstrip("#")
    return (srgb2lin(int(h[0:2], 16)), srgb2lin(int(h[2:4], 16)), srgb2lin(int(h[4:6], 16)), a)


def _new_principled(name: str):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    return m, nt, bsdf


def mat_image(name: str, file: str, rough: float = 0.8, metal: float = 0.0, tile=(4.0, 4.0),
              spec: float = 0.5, coat: float = 0.0, emit_file: str = None, emit_strength: float = 0.0,
              gamma: float = 1.0, saturation: float = 1.0, value: float = 1.0, glb_file: str = None):
    """
    带无缝图片贴图的 Principled 材质（可选挂载像素级对齐夜景自发光贴图，100% 兼容 GLB 导出）：
    - 无调色节点时直接 `ShaderNodeTexImage -> Principled BSDF.Base Color`；
    - `gamma`/`saturation`/`value` 仅用于 Cycles 渲染精调，导出 `.glb` 时通过 `set_materials_glb_export_mode(True)`
      100% 直连 `ShaderNodeTexImage`（若提供预压暗 `glb_file` 则使用该独立图片文件，绝不插入 `ShaderNodeMix`）。
    """
    if name in _MATS:
        return _MATS[name]
    m, nt, bsdf = _new_principled(name)
    timg = nt.nodes.new("ShaderNodeTexImage")
    timg.location = (-680, 220)
    timg.image = bpy.data.images.load(file.replace("\\", "/"), check_existing=True)
    timg.extension = "REPEAT"

    has_cycles_grade = (
        abs(gamma - 1.0) > 1e-4
        or abs(saturation - 1.0) > 1e-4
        or abs(value - 1.0) > 1e-4
    )
    has_distinct_glb_file = bool(
        glb_file
        and os.path.exists(glb_file)
        and os.path.abspath(glb_file) != os.path.abspath(file)
    )

    if not has_cycles_grade and not has_distinct_glb_file:
        nt.links.new(timg.outputs["Color"], bsdf.inputs["Base Color"])
    else:
        # glTF 2.0 100% 纯净直连链：ShaderNodeTexImage -> Principled BSDF.Base Color（绝无 Mix/Gamma/HSV）
        if has_distinct_glb_file:
            glb_timg = nt.nodes.new("ShaderNodeTexImage")
            glb_timg.location = (-400, 440)
            glb_timg.image = bpy.data.images.load(glb_file.replace("\\", "/"), check_existing=True)
            glb_timg.extension = "REPEAT"
            glb_out = glb_timg.outputs["Color"]
        else:
            glb_out = timg.outputs["Color"]

        # Cycles 精调链（遵循技能包 4.1/4.2 地面调色配方）
        cycles_out = timg.outputs["Color"]
        if abs(gamma - 1.0) > 1e-4:
            gn = nt.nodes.new("ShaderNodeGamma")
            gn.location = (-400, 220)
            gn.inputs["Gamma"].default_value = float(gamma)
            nt.links.new(cycles_out, gn.inputs["Color"])
            cycles_out = gn.outputs["Color"]
        if abs(saturation - 1.0) > 1e-4 or abs(value - 1.0) > 1e-4:
            hsv = nt.nodes.new("ShaderNodeHueSaturation")
            hsv.location = (-180, 220)
            hsv.inputs["Saturation"].default_value = float(saturation)
            hsv.inputs["Value"].default_value = float(value)
            nt.links.new(cycles_out, hsv.inputs["Color"])
            cycles_out = hsv.outputs["Color"]

        nt.links.new(cycles_out, bsdf.inputs["Base Color"])
        _GLB_EXPORT_OVERRIDES.append({
            "name": name,
            "nt": nt,
            "bsdf": bsdf,
            "glb_out": glb_out,
            "cycles_out": cycles_out,
        })

    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Metallic"].default_value = metal
    if "Specular IOR Level" in bsdf.inputs:
        bsdf.inputs["Specular IOR Level"].default_value = spec
    if coat and "Coat Weight" in bsdf.inputs:
        bsdf.inputs["Coat Weight"].default_value = coat
    if emit_file and emit_strength > 0.0 and os.path.exists(emit_file):
        etex = nt.nodes.new("ShaderNodeTexImage")
        etex.location = (-380, -140)
        etex.image = bpy.data.images.load(emit_file.replace("\\", "/"), check_existing=True)
        etex.extension = "REPEAT"
        nt.links.new(etex.outputs["Color"], bsdf.inputs["Emission Color"])
        bsdf.inputs["Emission Strength"].default_value = emit_strength
    _MATS[name] = m
    MAT_INFO[name] = dict(kind="image", tile=tile, file=file)
    TILES[name] = tile
    return m


def mat_solid(name: str, col, rough: float = 0.72, metal: float = 0.0, spec: float = 0.5,
              coat: float = 0.0, emission=None, alpha: float = 1.0):
    if name in _MATS:
        return _MATS[name]
    if isinstance(col, str):
        col = hexcol(col)
    m, nt, bsdf = _new_principled(name)
    bsdf.inputs["Base Color"].default_value = col
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Metallic"].default_value = metal
    if "Specular IOR Level" in bsdf.inputs:
        bsdf.inputs["Specular IOR Level"].default_value = spec
    if coat and "Coat Weight" in bsdf.inputs:
        bsdf.inputs["Coat Weight"].default_value = coat
    if emission is not None:
        ecol = hexcol(emission[0]) if isinstance(emission[0], str) else emission[0]
        bsdf.inputs["Emission Color"].default_value = ecol
        bsdf.inputs["Emission Strength"].default_value = float(emission[1])
    if alpha < 1.0:
        bsdf.inputs["Alpha"].default_value = alpha
    _MATS[name] = m
    MAT_INFO[name] = dict(kind="solid", color=col)
    return m


def add_water_ripple_bump(mat, scale: float = 0.38, strength: float = 0.08):
    """在水波图片贴图材质上叠加程序化微涟漪法线（既保留 GLB 水色贴图，又赋予 Cycles 水面微波反光）。"""
    nt = mat.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    tc = nt.nodes.new("ShaderNodeTexCoord")
    tc.location = (-700, -260)
    ns = nt.nodes.new("ShaderNodeTexNoise")
    ns.location = (-480, -260)
    ns.inputs["Scale"].default_value = scale
    ns.inputs["Detail"].default_value = 3.0
    ns.inputs["Roughness"].default_value = 0.55
    bmp = nt.nodes.new("ShaderNodeBump")
    bmp.location = (-240, -260)
    bmp.inputs["Strength"].default_value = strength
    bmp.inputs["Distance"].default_value = 0.15
    nt.links.new(tc.outputs["Object"], ns.inputs["Vector"])
    nt.links.new(ns.outputs["Fac"], bmp.inputs["Height"])
    nt.links.new(bmp.outputs["Normal"], bsdf.inputs["Normal"])


def get_mat(name: str):
    return _MATS[name]


def new_collection(name: str, parent=None):
    c = bpy.data.collections.new(name)
    (parent or bpy.context.scene.collection).children.link(c)
    return c


# ------------------------------------------------------------------ 平面多边形与旋转几何工具
def ring_area(ring) -> float:
    s = 0.0
    n = len(ring)
    for i in range(n):
        x1, y1 = ring[i]
        x2, y2 = ring[(i + 1) % n]
        s += x1 * y2 - x2 * y1
    return 0.5 * s


def ccw(r):
    return r if ring_area(r) > 0 else r[::-1]


def cw(r):
    return r if ring_area(r) < 0 else r[::-1]


def loc_pt(cx: float, cy: float, u: float, v: float, ang_rad: float):
    ca, sa = math.cos(ang_rad), math.sin(ang_rad)
    return (cx + u * ca - v * sa, cy + u * sa + v * ca)


def orect(cx: float, cy: float, L_: float, W_: float, ang_rad: float):
    hx, hy = L_ / 2.0, W_ / 2.0
    return [loc_pt(cx, cy, u, v, ang_rad) for u, v in ((-hx, -hy), (hx, -hy), (hx, hy), (-hx, hy))]


def offset_ring(ring, d: float):
    n = len(ring)
    out = []
    sgn = 1.0 if ring_area(ring) > 0 else -1.0
    for i in range(n):
        p0, p1, p2 = ring[i - 1], ring[i], ring[(i + 1) % n]
        e1 = (p1[0] - p0[0], p1[1] - p0[1])
        e2 = (p2[0] - p1[0], p2[1] - p1[1])
        l1 = math.hypot(*e1) or 1.0
        l2 = math.hypot(*e2) or 1.0
        n1 = (e1[1] / l1 * sgn, -e1[0] / l1 * sgn)
        n2 = (e2[1] / l2 * sgn, -e2[0] / l2 * sgn)
        nx, ny = n1[0] + n2[0], n1[1] + n2[1]
        ln = math.hypot(nx, ny) or 1.0
        nx /= ln
        ny /= ln
        cosh = max(0.4, nx * n1[0] + ny * n1[1])
        out.append((p1[0] + nx * d / cosh, p1[1] + ny * d / cosh))
    return out


def tess(rings):
    loops = [[Vector((x, y, 0.0)) for x, y in r] for r in rings if r is not None and len(r) >= 3]
    if not loops:
        return []
    pts = [p for lp in loops for p in lp]
    try:
        tris = tessellate_polygon(loops)
    except Exception:
        return []
    out = []
    for i, j, k in tris:
        a, b, c = pts[i], pts[j], pts[k]
        cr = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
        if abs(cr) < 1e-9:
            continue
        if cr < 0:
            b, c = c, b
        out.append((a.x, a.y, b.x, b.y, c.x, c.y))
    return out


# ------------------------------------------------------------------ 高速合批网格构建器 (MeshBuilder)
class MB:
    def __init__(self, name: str):
        self.name = name
        self.verts = []
        self.faces = []
        self.fmat = []
        self.fuv = []
        self.fsmooth = []

    def add(self, pts, mat: str, uvs, smooth: bool = False):
        b = len(self.verts)
        self.verts.extend(pts)
        self.faces.append(tuple(range(b, b + len(pts))))
        self.fmat.append(mat)
        self.fuv.extend(uvs)
        self.fsmooth.append(smooth)

    def quad(self, p0, p1, p2, p3, mat: str, uv=None, smooth: bool = False):
        pts = [p0, p1, p2, p3]
        if uv is None:
            uv = [(p[0] / 4.0, p[1] / 4.0) for p in pts]
        self.add(pts, mat, uv, smooth)

    def wall_ring(self, ring, z0: float, z1: float, mat: str, tu: float = 4.0, tv: float = 4.0,
                  flip: bool = False, v0: float = 0.0):
        n = len(ring)
        u = 0.0
        for i in range(n):
            x1, y1 = ring[i]
            x2, y2 = ring[(i + 1) % n]
            l = math.hypot(x2 - x1, y2 - y1)
            if l < 1e-5:
                continue
            ua, ub = u / tu, (u + l) / tu
            va, vb = (z0 - v0) / tv, (z1 - v0) / tv
            if not flip:
                pts = [(x1, y1, z0), (x2, y2, z0), (x2, y2, z1), (x1, y1, z1)]
                uv = [(ua, va), (ub, va), (ub, vb), (ua, vb)]
            else:
                pts = [(x2, y2, z0), (x1, y1, z0), (x1, y1, z1), (x2, y2, z1)]
                uv = [(ub, va), (ua, va), (ua, vb), (ub, vb)]
            self.add(pts, mat, uv)
            u += l

    def cap(self, rings, z: float, mat: str, tile: float = 4.0, flip: bool = False, uvf=None):
        for (ax, ay, bx, by, cx, cy) in tess(rings):
            pts = [(ax, ay, z), (bx, by, z), (cx, cy, z)]
            if flip:
                pts = pts[::-1]
            uv = [uvf(p[0], p[1]) for p in pts] if uvf else [(p[0] / tile, p[1] / tile) for p in pts]
            self.add(pts, mat, uv)

    def box(self, x0, x1, y0, y1, z0, z1, mat: str, tu=12.0, tv=7.6, top=None, top_tile=4.0, bottom=False):
        ring = [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]
        self.wall_ring(ring, z0, z1, mat, tu, tv)
        if top:
            self.cap([ring], z1, top, top_tile)
        if bottom:
            self.cap([ring], z0, top or mat, top_tile, flip=True)

    def obox(self, cx, cy, sx, sy, ang, z0, z1, mat: str, tu=12.0, tv=7.6, top=None, top_tile=4.0, bottom=False):
        ring = orect(cx, cy, sx, sy, ang)
        self.wall_ring(ring, z0, z1, mat, tu, tv)
        if top:
            self.cap([ring], z1, top, top_tile)
        if bottom:
            self.cap([ring], z0, top or mat, top_tile, flip=True)
        return ring

    def cyl(self, cx, cy, r, z0, z1, mat: str, nseg=20, tu=3.0, tv=3.0, top=None, r_top=None):
        r_top = r if r_top is None else r_top
        for i in range(nseg):
            a1 = 2 * math.pi * i / nseg
            a2 = 2 * math.pi * (i + 1) / nseg
            p0 = (cx + r * math.cos(a1), cy + r * math.sin(a1), z0)
            p1 = (cx + r * math.cos(a2), cy + r * math.sin(a2), z0)
            p2 = (cx + r_top * math.cos(a2), cy + r_top * math.sin(a2), z1)
            p3 = (cx + r_top * math.cos(a1), cy + r_top * math.sin(a1), z1)
            ua, ub = a1 * max(r, r_top) / tu, a2 * max(r, r_top) / tu
            self.add([p0, p1, p2, p3], mat, [(ua, z0 / tv), (ub, z0 / tv), (ub, z1 / tv), (ua, z1 / tv)])
        if top:
            ringt = [
                (cx + r_top * math.cos(2 * math.pi * i / nseg), cy + r_top * math.sin(2 * math.pi * i / nseg))
                for i in range(nseg)
            ]
            self.cap([ringt], z1, top, 4.0)

    def ribbon(self, pts, width: float, z: float, mat: str, tile: float = 6.0, zs=None):
        n = len(pts)
        if n < 2:
            return
        L_, R_, s = [], [], [0.0]
        for i in range(n):
            if i == 0:
                dx, dy, ml = pts[1][0] - pts[0][0], pts[1][1] - pts[0][1], 1.0
            elif i == n - 1:
                dx, dy, ml = pts[-1][0] - pts[-2][0], pts[-1][1] - pts[-2][1], 1.0
            else:
                d1 = (pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1])
                d2 = (pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1])
                l1, l2 = math.hypot(*d1) or 1.0, math.hypot(*d2) or 1.0
                dx, dy = d1[0] / l1 + d2[0] / l2, d1[1] / l1 + d2[1] / l2
                c = (d1[0] / l1) * (d2[0] / l2) + (d1[1] / l1) * (d2[1] / l2)
                ml = 1.0 / max(0.35, math.sqrt(max(0.0, (1.0 + c) / 2.0)))
            ln = math.hypot(dx, dy) or 1.0
            nx, ny = -dy / ln, dx / ln
            hw = width / 2.0 * ml
            L_.append((pts[i][0] + nx * hw, pts[i][1] + ny * hw))
            R_.append((pts[i][0] - nx * hw, pts[i][1] - ny * hw))
            if i > 0:
                s.append(s[-1] + math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]))
        for i in range(n - 1):
            z0 = zs[i] if zs else z
            z1 = zs[i + 1] if zs else z
            v1 = width / tile
            pts4 = [
                (L_[i][0], L_[i][1], z0),
                (R_[i][0], R_[i][1], z0),
                (R_[i + 1][0], R_[i + 1][1], z1),
                (L_[i + 1][0], L_[i + 1][1], z1),
            ]
            uv = [(s[i] / tile, 0.0), (s[i] / tile, v1), (s[i + 1] / tile, v1), (s[i + 1] / tile, 0.0)]
            self.add(pts4, mat, uv)

    def edge_wall(self, edge, zfun_bot, zfun_top, mat: str, tu=2.0, tv=2.0, flip=False):
        n = len(edge)
        u = 0.0
        for i in range(n - 1):
            x1, y1 = edge[i]
            x2, y2 = edge[i + 1]
            l = math.hypot(x2 - x1, y2 - y1)
            if l < 1e-6:
                continue
            zb0, zb1 = zfun_bot(i), zfun_bot(i + 1)
            zt0, zt1 = zfun_top(i), zfun_top(i + 1)
            ua, ub = u / tu, (u + l) / tu
            if not flip:
                pts = [(x2, y2, zb1), (x1, y1, zb0), (x1, y1, zt0), (x2, y2, zt1)]
                uv = [(ub, zb1 / tv), (ua, zb0 / tv), (ua, zt0 / tv), (ub, zt1 / tv)]
            else:
                pts = [(x1, y1, zb0), (x2, y2, zb1), (x2, y2, zt1), (x1, y1, zt0)]
                uv = [(ua, zb0 / tv), (ub, zb1 / tv), (ub, zt1 / tv), (ua, zt0 / tv)]
            self.add(pts, mat, uv)
            u += l

    def solid_wall_polyline(self, pts, z0: float, z1: float, thickness: float, mat: str,
                            tu: float = 4.0, tv: float = 2.4, closed: bool = False, top_mat: str = None):
        """
        沿折线或闭合环生成有真实厚度的 3D 实心墙体（左右偏移外壁 + 顶盖 + 非闭合端头封口），
        彻底消除 Cycles 共面零厚度双面片的自相交 Z-fighting。
        """
        clean = []
        for p in pts:
            if not clean or math.hypot(p[0] - clean[-1][0], p[1] - clean[-1][1]) > 1e-3:
                clean.append((float(p[0]), float(p[1])))
        if closed and len(clean) >= 2 and math.hypot(clean[0][0] - clean[-1][0], clean[0][1] - clean[-1][1]) < 1e-2:
            clean.pop()
        n = len(clean)
        if n < (3 if closed else 2):
            return
        half_t = max(0.06, float(thickness) * 0.5)
        L_, R_ = [], []
        for i in range(n):
            if not closed and i == 0:
                dx, dy, ml = clean[1][0] - clean[0][0], clean[1][1] - clean[0][1], 1.0
            elif not closed and i == n - 1:
                dx, dy, ml = clean[-1][0] - clean[-2][0], clean[-1][1] - clean[-2][1], 1.0
            else:
                prev_p = clean[(i - 1) % n]
                curr_p = clean[i]
                next_p = clean[(i + 1) % n]
                d1 = (curr_p[0] - prev_p[0], curr_p[1] - prev_p[1])
                d2 = (next_p[0] - curr_p[0], next_p[1] - curr_p[1])
                l1, l2 = math.hypot(*d1) or 1.0, math.hypot(*d2) or 1.0
                dx, dy = d1[0] / l1 + d2[0] / l2, d1[1] / l1 + d2[1] / l2
                if math.hypot(dx, dy) < 1e-5:
                    dx, dy, ml = d2[0], d2[1], 1.0
                else:
                    c = (d1[0] / l1) * (d2[0] / l2) + (d1[1] / l1) * (d2[1] / l2)
                    ml = min(1.8, 1.0 / max(0.35, math.sqrt(max(0.0, (1.0 + c) * 0.5))))
            ln = math.hypot(dx, dy) or 1.0
            nx, ny = -dy / ln, dx / ln
            off = half_t * ml
            L_.append((clean[i][0] + nx * off, clean[i][1] + ny * off))
            R_.append((clean[i][0] - nx * off, clean[i][1] - ny * off))

        tmat = top_mat or mat
        seg_count = n if closed else n - 1
        u = 0.0
        for i in range(seg_count):
            j = (i + 1) % n
            seg_len = math.hypot(clean[j][0] - clean[i][0], clean[j][1] - clean[i][1])
            if seg_len < 1e-4:
                continue
            ua, ub = u / tu, (u + seg_len) / tu
            va, vb = z0 / tv, z1 / tv
            # 左侧外壁（法线指向左外侧）
            self.add(
                [(L_[j][0], L_[j][1], z0), (L_[i][0], L_[i][1], z0), (L_[i][0], L_[i][1], z1), (L_[j][0], L_[j][1], z1)],
                mat,
                [(ub, va), (ua, va), (ua, vb), (ub, vb)],
            )
            # 右侧外壁（法线指向右外侧）
            self.add(
                [(R_[i][0], R_[i][1], z0), (R_[j][0], R_[j][1], z0), (R_[j][0], R_[j][1], z1), (R_[i][0], R_[i][1], z1)],
                mat,
                [(ua, va), (ub, va), (ub, vb), (ua, vb)],
            )
            # 顶盖面（法线朝 +Z）
            self.add(
                [(R_[i][0], R_[i][1], z1), (R_[j][0], R_[j][1], z1), (L_[j][0], L_[j][1], z1), (L_[i][0], L_[i][1], z1)],
                tmat,
                [(ua, 0.0), (ub, 0.0), (ub, thickness / tu), (ua, thickness / tu)],
            )
            u += seg_len

        if not closed:
            # 起点与终点实心端面封口
            w_u = thickness / tu
            va, vb = z0 / tv, z1 / tv
            self.add(
                [(L_[0][0], L_[0][1], z0), (R_[0][0], R_[0][1], z0), (R_[0][0], R_[0][1], z1), (L_[0][0], L_[0][1], z1)],
                mat,
                [(0.0, va), (w_u, va), (w_u, vb), (0.0, vb)],
            )
            self.add(
                [(R_[-1][0], R_[-1][1], z0), (L_[-1][0], L_[-1][1], z0), (L_[-1][0], L_[-1][1], z1), (R_[-1][0], R_[-1][1], z1)],
                mat,
                [(0.0, va), (w_u, va), (w_u, vb), (0.0, vb)],
            )

    def solid_parapet_ring(self, outer_ring, z0: float, z1: float, thickness: float, mat: str,
                           tu: float = 6.0, tv: float = 1.0):
        """
        为任意闭合多边形屋顶四周构建有真实厚度的 3D 空心实心女儿墙（外壁 + 内缩内壁 + 顶环盖），
        杜绝同环正反面共面导致的 Cycles Z-fighting；对极窄多边形自动回退分段实心女儿墙。
        """
        ring = ccw([(float(p[0]), float(p[1])) for p in outer_ring])
        if len(ring) < 3:
            return
        outer_area = ring_area(ring)
        if outer_area < 1.0:
            return
        t = max(0.14, min(float(thickness), math.sqrt(outer_area) * 0.12))
        inner = offset_ring(ring, -t)
        inner_area = ring_area(inner)

        def _pt_in_ring(px: float, py: float, poly) -> bool:
            inside = False
            m = len(poly)
            j = m - 1
            for i in range(m):
                xi, yi = poly[i]
                xj, yj = poly[j]
                if ((yi > py) != (yj > py)) and (px < (xj - xi) * (py - yi) / (yj - yi + 1e-12) + xi):
                    inside = not inside
                j = i
            return inside

        def _seg_cross(a1, a2, b1, b2) -> bool:
            def orient(p, q, r):
                return (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])
            o1 = orient(a1, a2, b1)
            o2 = orient(a1, a2, b2)
            o3 = orient(b1, b2, a1)
            o4 = orient(b1, b2, a2)
            return (o1 * o2 < -1e-9) and (o3 * o4 < -1e-9)

        inner_valid = (
            len(inner) == len(ring)
            and 0.25 < inner_area < outer_area * 0.995
            and all(_pt_in_ring(p[0], p[1], ring) for p in inner)
        )
        if inner_valid:
            # 校验内缩环自身不自交且每条边方向未反转
            m = len(inner)
            for i in range(m):
                oa, ob = ring[i], ring[(i + 1) % m]
                ia, ib = inner[i], inner[(i + 1) % m]
                if (ob[0] - oa[0]) * (ib[0] - ia[0]) + (ob[1] - oa[1]) * (ib[1] - ia[1]) <= 1e-4:
                    inner_valid = False
                    break
                for j in range(i + 2, m):
                    if i == 0 and j == m - 1:
                        continue
                    if _seg_cross(ia, ib, inner[j], inner[(j + 1) % m]):
                        inner_valid = False
                        break
                if not inner_valid:
                    break

        if inner_valid:
            self.wall_ring(ring, z0, z1, mat, tu=tu, tv=tv, flip=False)
            self.wall_ring(inner, z0, z1, mat, tu=tu, tv=tv, flip=True)
            # 逐段精确闭合顶环四边形（不依赖易对微凹/共线环失败的 tessellate_polygon，100% 不丢顶盖）
            m = len(ring)
            u = 0.0
            for i in range(m):
                j = (i + 1) % m
                oa, ob = ring[i], ring[j]
                ia, ib = inner[i], inner[j]
                seg_l = math.hypot(ob[0] - oa[0], ob[1] - oa[1])
                if seg_l < 1e-5:
                    continue
                ua, ub = u / tu, (u + seg_l) / tu
                self.add(
                    [(oa[0], oa[1], z1), (ob[0], ob[1], z1), (ib[0], ib[1], z1), (ia[0], ia[1], z1)],
                    mat,
                    [(ua, 0.0), (ub, 0.0), (ub, t / tu), (ua, t / tu)],
                )
                u += seg_l
        else:
            # 复杂凹多边形/极窄翼回退：沿每条外墙边严格向建筑内部挤出实心边墙，绝不向外悬空凸出外墙
            m = len(ring)
            va, vb = z0 / tv, z1 / tv
            u = 0.0
            for i in range(m):
                j = (i + 1) % m
                ax, ay = ring[i]
                bx, by = ring[j]
                ex, ey = bx - ax, by - ay
                seg_l = math.hypot(ex, ey)
                if seg_l < 0.08:
                    continue
                # CCW 环的左法向 (-ey/L, +ex/L) 指向建筑内部
                inx, iny = -ey / seg_l, ex / seg_l
                seg_t = min(t, max(0.08, seg_l * 0.25))
                # 端点微收 0.002m 避免相邻段在凹角共面重叠加剧 Z-fighting
                trim = min(0.002, seg_l * 0.02)
                tx, ty = (ex / seg_l) * trim, (ey / seg_l) * trim
                ax0, ay0 = ax + tx, ay + ty
                bx0, by0 = bx - tx, by - ty
                ainx, ainy = ax0 + inx * seg_t, ay0 + iny * seg_t
                binx, biny = bx0 + inx * seg_t, by0 + iny * seg_t
                ua, ub = u / tu, (u + seg_l) / tu
                w_u = seg_t / tu
                # 外侧面（延续建筑外墙，法线向外）
                self.add([(ax0, ay0, z0), (bx0, by0, z0), (bx0, by0, z1), (ax0, ay0, z1)], mat,
                         [(ua, va), (ub, va), (ub, vb), (ua, vb)])
                # 内侧面（法线向建筑内部）
                self.add([(binx, biny, z0), (ainx, ainy, z0), (ainx, ainy, z1), (binx, biny, z1)], mat,
                         [(ub, va), (ua, va), (ua, vb), (ub, vb)])
                # 顶盖面（法线 +Z）
                self.add([(ax0, ay0, z1), (bx0, by0, z1), (binx, biny, z1), (ainx, ainy, z1)], mat,
                         [(ua, 0.0), (ub, 0.0), (ub, w_u), (ua, w_u)])
                # 起止两端封口面
                self.add([(ainx, ainy, z0), (ax0, ay0, z0), (ax0, ay0, z1), (ainx, ainy, z1)], mat,
                         [(0.0, va), (w_u, va), (w_u, vb), (0.0, vb)])
                self.add([(bx0, by0, z0), (binx, biny, z0), (binx, biny, z1), (bx0, by0, z1)], mat,
                         [(0.0, va), (w_u, va), (w_u, vb), (0.0, vb)])
                u += seg_l

    def build(self, coll, smooth: bool = False):
        if not self.faces:
            return None
        me = bpy.data.meshes.new(self.name)
        me.from_pydata(self.verts, [], self.faces)
        names = sorted(set(self.fmat))
        idx = {n: i for i, n in enumerate(names)}
        for n in names:
            me.materials.append(get_mat(n))
        me.polygons.foreach_set("material_index", [idx[m] for m in self.fmat])
        uv = me.uv_layers.new(name="UVMap")
        uv.data.foreach_set("uv", [c for pair in self.fuv for c in pair])
        if any(self.fsmooth) or smooth:
            me.polygons.foreach_set("use_smooth", [(s or smooth) for s in self.fsmooth])
        me.update()
        ob = bpy.data.objects.new(self.name, me)
        coll.objects.link(ob)
        return ob


# ------------------------------------------------------------------ 高阶建筑与景观构件生成器
def gable_roof(mb: MB, cx, cy, L_, W_, ang_rad, z_eave, z_ridge, roof_mat, wall_mat,
               fascia_mat, soffit_mat, overhang_u=0.40, overhang_v=0.50, split_roof_mats=None):
    """工业厂房标准山墙双坡屋顶（含两端三角形山墙、挑檐底板与檐口/屋脊封边）。"""
    hx, hy = L_ / 2.0, W_ / 2.0
    hxo, hyo = hx + overhang_u, hy + overhang_v
    mat_s, mat_n = split_roof_mats if split_roof_mats else (roof_mat, roof_mat)
    tu_r, tv_r = TILES.get(mat_s, (8.0, 8.0))
    tu_w, tv_w = TILES.get(wall_mat, (18.0, 12.0))

    def P(u, v, z):
        x, y = loc_pt(cx, cy, u, v, ang_rad)
        return (x, y, z)

    mb.add([P(hx, -hy, z_eave), P(hx, hy, z_eave), P(hx, 0.0, z_ridge)], wall_mat,
           [(0, z_eave / tv_w), (W_ / tu_w, z_eave / tv_w), (W_ * 0.5 / tu_w, z_ridge / tv_w)])
    mb.add([P(-hx, hy, z_eave), P(-hx, -hy, z_eave), P(-hx, 0.0, z_ridge)], wall_mat,
           [(0, z_eave / tv_w), (W_ / tu_w, z_eave / tv_w), (W_ * 0.5 / tu_w, z_ridge / tv_w)])

    flen, slen = 2.0 * hxo, math.hypot(hyo, z_ridge - z_eave)
    mb.add([P(-hxo, -hyo, z_eave), P(hxo, -hyo, z_eave), P(hxo, 0.0, z_ridge), P(-hxo, 0.0, z_ridge)],
           mat_s, [(0, 0), (flen / tu_r, 0), (flen / tu_r, slen / tv_r), (0, slen / tv_r)])
    mb.add([P(hxo, hyo, z_eave), P(-hxo, hyo, z_eave), P(-hxo, 0.0, z_ridge), P(hxo, 0.0, z_ridge)],
           mat_n, [(0, 0), (flen / tu_r, 0), (flen / tu_r, slen / tv_r), (0, slen / tv_r)])

    mb.cap([orect(cx, cy, 2.0 * hxo, 2.0 * hyo, ang_rad)], z_eave, soffit_mat, tile=4.0, flip=True)
    mb.obox(cx, cy, 2.0 * hxo + 0.1, 0.52, ang_rad, z_ridge - 0.12, z_ridge + 0.18, fascia_mat, top=fascia_mat)


def hip_roof(mb: MB, cx, cy, L_, W_, ang_rad, z_eave, z_ridge, roof_mat, fascia_mat, soffit_mat,
             overhang=0.45):
    """标准四坡屋顶（适用于欧式/中式住宅与公建楼宇，自动沿较长边起脊）。"""
    if W_ > L_ + 0.5:
        L_, W_ = W_, L_
        ang_rad = ang_rad + math.pi / 2.0
    hx, hy = L_ / 2.0 + overhang, W_ / 2.0 + overhang
    ridge_half = max(0.0, (L_ - W_) * 0.42)
    tu_r, tv_r = TILES.get(roof_mat, (8.0, 8.0))

    def P(u, v, z):
        x, y = loc_pt(cx, cy, u, v, ang_rad)
        return (x, y, z)

    p_sw = P(-hx, -hy, z_eave)
    p_se = P(hx, -hy, z_eave)
    p_ne = P(hx, hy, z_eave)
    p_nw = P(-hx, hy, z_eave)
    r_w = P(-ridge_half, 0.0, z_ridge)
    r_e = P(ridge_half, 0.0, z_ridge)
    slen = math.hypot(hy, z_ridge - z_eave)

    if ridge_half > 0.25:
        mb.add([p_sw, p_se, r_e, r_w], roof_mat,
               [(0, 0), (2 * hx / tu_r, 0), ((hx + ridge_half) / tu_r, slen / tv_r), ((hx - ridge_half) / tu_r, slen / tv_r)])
        mb.add([p_ne, p_nw, r_w, r_e], roof_mat,
               [(0, 0), (2 * hx / tu_r, 0), ((hx + ridge_half) / tu_r, slen / tv_r), ((hx - ridge_half) / tu_r, slen / tv_r)])
        mb.add([p_se, p_ne, r_e], roof_mat, [(0, 0), (2 * hy / tu_r, 0), (hy / tu_r, slen / tv_r)])
        mb.add([p_nw, p_sw, r_w], roof_mat, [(0, 0), (2 * hy / tu_r, 0), (hy / tu_r, slen / tv_r)])
        mb.obox(cx, cy, 2.0 * ridge_half + 0.35, 0.42, ang_rad, z_ridge - 0.1, z_ridge + 0.14, fascia_mat, top=fascia_mat)
    else:
        apex = P(0.0, 0.0, z_ridge)
        mb.add([p_sw, p_se, apex], roof_mat, [(0, 0), (2 * hx / tu_r, 0), (hx / tu_r, slen / tv_r)])
        mb.add([p_se, p_ne, apex], roof_mat, [(0, 0), (2 * hy / tu_r, 0), (hy / tu_r, slen / tv_r)])
        mb.add([p_ne, p_nw, apex], roof_mat, [(0, 0), (2 * hx / tu_r, 0), (hx / tu_r, slen / tv_r)])
        mb.add([p_nw, p_sw, apex], roof_mat, [(0, 0), (2 * hy / tu_r, 0), (hy / tu_r, slen / tv_r)])

    mb.cap([orect(cx, cy, 2.0 * hx, 2.0 * hy, ang_rad)], z_eave, soffit_mat, tile=4.0, flip=True)


def build_flat_parapet(mb: MB, cx, cy, L_, W_, ang_rad, z_roof, parapet_h=0.75, wall_t=0.38, mat="fascia_trim"):
    """在平顶屋面四周构建空心真女儿墙（绝不封死屋面或吞没屋顶光伏阵列）。"""
    hx, hy = L_ / 2.0, W_ / 2.0
    t = min(wall_t, min(L_, W_) * 0.15)
    # 南、北两条长边女儿墙
    for sgn in (-1.0, 1.0):
        px, py = loc_pt(cx, cy, 0.0, sgn * (hy - t * 0.5 + 0.08), ang_rad)
        mb.obox(px, py, L_ + 0.16, t, ang_rad, z_roof, z_roof + parapet_h, mat, top=mat)
    # 东、西两条短边女儿墙
    inner_w = max(0.2, W_ - 2.0 * t + 0.16)
    for sgn in (-1.0, 1.0):
        px, py = loc_pt(cx, cy, sgn * (hx - t * 0.5 + 0.08), 0.0, ang_rad)
        mb.obox(px, py, t, inner_w, ang_rad, z_roof, z_roof + parapet_h, mat, top=mat)


def add_ridge_skylight(mb: MB, cx, cy, L_, W_, ang_rad, z_ridge, glass_mat="facade_glass", frame_mat="fascia_trim"):
    """为工业双坡厂房添加屋脊采光通风气楼（Step 5 细节雕刻）。"""
    sky_len = max(8.0, L_ * 0.62)
    sky_w = max(1.6, min(3.2, W_ * 0.085))
    if sky_len < 8.0 or W_ < 16.0:
        return
    mb.obox(cx, cy, sky_len, sky_w, ang_rad, z_ridge - 0.05, z_ridge + 0.85, glass_mat, top=frame_mat)
    mb.obox(cx, cy, sky_len + 0.4, sky_w + 0.5, ang_rad, z_ridge + 0.82, z_ridge + 1.02, frame_mat, top=frame_mat)


def add_roof_solar_arrays(mb: MB, cx, cy, L_, W_, ang_rad, z_eave, z_ridge, solar_mat, frame_mat,
                          margin_u=4.5, margin_v=3.2, roof_kind: str = "gable"):
    """在工业双坡、四坡或现代平顶屋面上铺设悬浮 0.30m+ 的 3D 晶硅太阳能光伏板阵列（零穿模）。"""
    if roof_kind == "hip" and W_ > L_ + 0.5:
        L_, W_ = W_, L_
        ang_rad = ang_rad + math.pi / 2.0

    if roof_kind == "hip":
        ridge_half = max(0.0, (L_ - W_) * 0.42)
        hx = min(L_ / 2.0 - margin_u, ridge_half - 1.2)
    else:
        hx = L_ / 2.0 - margin_u
    hy = W_ / 2.0 - margin_v
    if hx < 3.0 or hy < 2.8:
        return

    n_blocks = 3 if (2.0 * hx) >= 95.0 else (2 if (2.0 * hx) >= 45.0 else 1)
    gap_u = 2.0
    blk_len = (2.0 * hx - (n_blocks - 1) * gap_u) / n_blocks
    z_top = z_eave if roof_kind == "flat" else max(z_eave, z_ridge)
    dz_dv = 0.0 if roof_kind == "flat" else (z_top - z_eave) / max(1.0, W_ / 2.0)
    lift = 0.38 if roof_kind == "flat" else 0.30
    tu_s, tv_s = TILES.get(solar_mat, (7.2, 4.2))

    def P(u, v, z):
        x, y = loc_pt(cx, cy, u, v, ang_rad)
        return (x, y, z)

    for bi in range(n_blocks):
        u0 = -hx + bi * (blk_len + gap_u)
        u1 = u0 + blk_len
        for sgn in (-1.0, 1.0):
            inner_v = min(hy - 0.8, 1.8 if roof_kind != "flat" else 1.2)
            v_a, v_b = (hy * sgn, inner_v * sgn) if sgn < 0 else (inner_v * sgn, hy * sgn)
            za = z_top - abs(v_a) * dz_dv + lift
            zb = z_top - abs(v_b) * dz_dv + lift
            p0, p1, p2, p3 = P(u0, v_a, za), P(u1, v_a, za), P(u1, v_b, zb), P(u0, v_b, zb)
            ulen, vlen = u1 - u0, math.hypot(v_b - v_a, zb - za)
            mb.add([p0, p1, p2, p3], solar_mat, [(0, 0), (ulen / tu_s, 0), (ulen / tu_s, vlen / tv_s), (0, vlen / tv_s)])
            mb.add([P(u0, v_a, za - 0.22), P(u1, v_a, za - 0.22), p1, p0], frame_mat, [(0, 0), (1, 0), (1, 1), (0, 1)])


def add_bridge_3d(mb: MB, pts, width: float, deck_elev: float, deck_mat: str, concrete_mat: str,
                  rail_mat: str, bed_z: float = -2.2, ground_z: float = 0.05):
    """
    构建真实 3D 跨河拱/梁桥（Step 5 规程）：
    - 折线细分为平滑纵向曲线，两端引桥坡道精确衔接 ground_z (0.05m) 地面道路；
    - 闭合 3D 实心桥面板（沥青路面 + 混凝土梁底 + 两侧梁腹板 + 端头桥台）；
    - 左右双侧 3D 实心混凝土护栏与扶手；
    - 双排混凝土圆柱桥墩 + 横向盖梁直达河床 bed_z，杜绝任何悬空。
    """
    clean = []
    for p in pts:
        if not clean or math.hypot(p[0] - clean[-1][0], p[1] - clean[-1][1]) > 0.1:
            clean.append((float(p[0]), float(p[1])))
    if len(clean) < 2:
        return

    # 累计弧长并重采样，确保引桥坡道与主跨微拱平滑无折痕
    cum_s = [0.0]
    for i in range(1, len(clean)):
        cum_s.append(cum_s[-1] + math.hypot(clean[i][0] - clean[i - 1][0], clean[i][1] - clean[i - 1][1]))
    total_len = cum_s[-1]
    if total_len < 2.0:
        return

    n_samples = max(10, min(64, int(math.ceil(total_len / 5.0)) + 1))
    s_pts = []
    s_vals = []
    seg_idx = 0
    for k in range(n_samples):
        s_target = total_len * (k / float(n_samples - 1))
        while seg_idx + 1 < len(cum_s) - 1 and cum_s[seg_idx + 1] < s_target:
            seg_idx += 1
        s0, s1 = cum_s[seg_idx], cum_s[seg_idx + 1]
        frac = 0.0 if (s1 - s0) < 1e-6 else max(0.0, min(1.0, (s_target - s0) / (s1 - s0)))
        px = clean[seg_idx][0] + (clean[seg_idx + 1][0] - clean[seg_idx][0]) * frac
        py = clean[seg_idx][1] + (clean[seg_idx + 1][1] - clean[seg_idx][1]) * frac
        s_pts.append((px, py))
        s_vals.append(s_target)

    # 纵向高程：两端引桥 smoothstep 从 ground_z + 0.015 平滑抬升至 deck_elev（避免与地面道路 z=0.05 共面 Z-fighting），主跨微拱
    ramp_z0 = ground_z + 0.015
    ramp_frac = min(0.30, 14.0 / max(1.0, total_len))
    arch_rise = min(0.45, max(0.12, (deck_elev - ramp_z0) * 0.22)) if deck_elev > ramp_z0 + 0.3 else 0.0
    z_top = []
    z_bot = []
    deck_thick = 0.55
    for idx_s, s_val in enumerate(s_vals):
        u = s_val / total_len
        if u < ramp_frac:
            t = u / max(1e-6, ramp_frac)
            blend = t * t * (3.0 - 2.0 * t)
            zt = ramp_z0 + (deck_elev - ramp_z0) * blend
        elif u > 1.0 - ramp_frac:
            t = (1.0 - u) / max(1e-6, ramp_frac)
            blend = t * t * (3.0 - 2.0 * t)
            zt = ramp_z0 + (deck_elev - ramp_z0) * blend
        else:
            mid_t = (u - ramp_frac) / max(1e-6, 1.0 - 2.0 * ramp_frac)
            zt = deck_elev + arch_rise * math.sin(math.pi * mid_t)
        z_top.append(zt)
        # 起止桥台端头深入地面 -0.25m 锚固，引桥贴地段底部埋入 -0.15m 防悬空缝隙，主跨保持 0.55m 梁厚
        if idx_s == 0 or idx_s == n_samples - 1:
            z_bot.append(ground_z - 0.25)
        else:
            z_bot.append(min(ground_z - 0.15, zt - 0.24) if (zt - ground_z) < deck_thick else (zt - deck_thick))

    # 计算每个采样点的左右法向及受限 miter 缩放（防止急弯内侧护栏/桥面自交翻转）
    normals = []
    miters = []
    for i in range(n_samples):
        if i == 0:
            dx, dy, ml = s_pts[1][0] - s_pts[0][0], s_pts[1][1] - s_pts[0][1], 1.0
        elif i == n_samples - 1:
            dx, dy, ml = s_pts[-1][0] - s_pts[-2][0], s_pts[-1][1] - s_pts[-2][1], 1.0
        else:
            d1 = (s_pts[i][0] - s_pts[i - 1][0], s_pts[i][1] - s_pts[i - 1][1])
            d2 = (s_pts[i + 1][0] - s_pts[i][0], s_pts[i + 1][1] - s_pts[i][1])
            l1, l2 = math.hypot(*d1) or 1.0, math.hypot(*d2) or 1.0
            dx, dy = d1[0] / l1 + d2[0] / l2, d1[1] / l1 + d2[1] / l2
            if math.hypot(dx, dy) < 1e-5:
                dx, dy, ml = d2[0], d2[1], 1.0
            else:
                dot = max(-0.95, min(1.0, (d1[0] / l1) * (d2[0] / l2) + (d1[1] / l1) * (d2[1] / l2)))
                ml = min(1.35, 1.0 / max(0.55, math.sqrt(max(0.0, (1.0 + dot) * 0.5))))
        ln = math.hypot(dx, dy) or 1.0
        normals.append((-dy / ln, dx / ln))
        miters.append(ml)

    hw = max(2.0, width * 0.5)
    rail_w = 0.26
    rail_h = 1.02
    tile = max(6.0, width)

    L_out = [(s_pts[i][0] + normals[i][0] * hw * miters[i], s_pts[i][1] + normals[i][1] * hw * miters[i]) for i in range(n_samples)]
    R_out = [(s_pts[i][0] - normals[i][0] * hw * miters[i], s_pts[i][1] - normals[i][1] * hw * miters[i]) for i in range(n_samples)]
    L_in = [(s_pts[i][0] + normals[i][0] * (hw - rail_w) * miters[i], s_pts[i][1] + normals[i][1] * (hw - rail_w) * miters[i]) for i in range(n_samples)]
    R_in = [(s_pts[i][0] - normals[i][0] * (hw - rail_w) * miters[i], s_pts[i][1] - normals[i][1] * (hw - rail_w) * miters[i]) for i in range(n_samples)]

    for i in range(n_samples - 1):
        sa, sb = s_vals[i] / tile, s_vals[i + 1] / tile
        v1 = width / tile
        zt0, zt1 = z_top[i], z_top[i + 1]
        zb0, zb1 = z_bot[i], z_bot[i + 1]

        # 1. 桥面沥青顶面（法线 +Z）
        mb.add(
            [(L_out[i][0], L_out[i][1], zt0), (R_out[i][0], R_out[i][1], zt0),
             (R_out[i + 1][0], R_out[i + 1][1], zt1), (L_out[i + 1][0], L_out[i + 1][1], zt1)],
            deck_mat,
            [(sa, 0.0), (sa, v1), (sb, v1), (sb, 0.0)],
        )
        # 2. 混凝土梁底（法线 -Z）
        mb.add(
            [(R_out[i][0], R_out[i][1], zb0), (L_out[i][0], L_out[i][1], zb0),
             (L_out[i + 1][0], L_out[i + 1][1], zb1), (R_out[i + 1][0], R_out[i + 1][1], zb1)],
            concrete_mat,
            [(sa, 0.0), (sa, v1), (sb, v1), (sb, 0.0)],
        )
        # 3. 左侧混凝土梁腹板（法线向左外）
        mb.add(
            [(L_out[i + 1][0], L_out[i + 1][1], zb1), (L_out[i][0], L_out[i][1], zb0),
             (L_out[i][0], L_out[i][1], zt0), (L_out[i + 1][0], L_out[i + 1][1], zt1)],
            concrete_mat,
            [(sb, 0.0), (sa, 0.0), (sa, 0.2), (sb, 0.2)],
        )
        # 4. 右侧混凝土梁腹板（法线向右外）
        mb.add(
            [(R_out[i][0], R_out[i][1], zb0), (R_out[i + 1][0], R_out[i + 1][1], zb1),
             (R_out[i + 1][0], R_out[i + 1][1], zt1), (R_out[i][0], R_out[i][1], zt0)],
            concrete_mat,
            [(sa, 0.0), (sb, 0.0), (sb, 0.2), (sa, 0.2)],
        )
        # 5. 左右 3D 实心护栏（外壁、内壁、顶部扶手）
        zr0, zr1 = zt0 + rail_h, zt1 + rail_h
        for out_edge, in_edge, flip_side in ((L_out, L_in, False), (R_out, R_in, True)):
            if not flip_side:
                # 左护栏外侧面、内侧面、顶面
                mb.add(
                    [(out_edge[i + 1][0], out_edge[i + 1][1], zt1), (out_edge[i][0], out_edge[i][1], zt0),
                     (out_edge[i][0], out_edge[i][1], zr0), (out_edge[i + 1][0], out_edge[i + 1][1], zr1)],
                    concrete_mat, [(sb, 0), (sa, 0), (sa, 0.35), (sb, 0.35)],
                )
                mb.add(
                    [(in_edge[i][0], in_edge[i][1], zt0), (in_edge[i + 1][0], in_edge[i + 1][1], zt1),
                     (in_edge[i + 1][0], in_edge[i + 1][1], zr1), (in_edge[i][0], in_edge[i][1], zr0)],
                    concrete_mat, [(sa, 0), (sb, 0), (sb, 0.35), (sa, 0.35)],
                )
                mb.add(
                    [(in_edge[i][0], in_edge[i][1], zr0), (in_edge[i + 1][0], in_edge[i + 1][1], zr1),
                     (out_edge[i + 1][0], out_edge[i + 1][1], zr1), (out_edge[i][0], out_edge[i][1], zr0)],
                    rail_mat, [(sa, 0), (sb, 0), (sb, 0.1), (sa, 0.1)],
                )
            else:
                # 右护栏外侧面、内侧面、顶面
                mb.add(
                    [(out_edge[i][0], out_edge[i][1], zt0), (out_edge[i + 1][0], out_edge[i + 1][1], zt1),
                     (out_edge[i + 1][0], out_edge[i + 1][1], zr1), (out_edge[i][0], out_edge[i][1], zr0)],
                    concrete_mat, [(sa, 0), (sb, 0), (sb, 0.35), (sa, 0.35)],
                )
                mb.add(
                    [(in_edge[i + 1][0], in_edge[i + 1][1], zt1), (in_edge[i][0], in_edge[i][1], zt0),
                     (in_edge[i][0], in_edge[i][1], zr0), (in_edge[i + 1][0], in_edge[i + 1][1], zr1)],
                    concrete_mat, [(sb, 0), (sa, 0), (sa, 0.35), (sb, 0.35)],
                )
                mb.add(
                    [(out_edge[i][0], out_edge[i][1], zr0), (out_edge[i + 1][0], out_edge[i + 1][1], zr1),
                     (in_edge[i + 1][0], in_edge[i + 1][1], zr1), (in_edge[i][0], in_edge[i][1], zr0)],
                    rail_mat, [(sa, 0), (sb, 0), (sb, 0.1), (sa, 0.1)],
                )

    # 5b. 起止端头桥台封闭面 + 左右双侧护栏端头封口（彻底闭合零敞口穿帮）
    zb_start, zt_start, zr_start = z_bot[0], z_top[0], z_top[0] + rail_h
    zb_end, zt_end, zr_end = z_bot[-1], z_top[-1], z_top[-1] + rail_h
    # 起点梁端/桥台 + 左/右护栏端面（法线背离桥身）
    mb.add(
        [(L_out[0][0], L_out[0][1], zb_start), (R_out[0][0], R_out[0][1], zb_start),
         (R_out[0][0], R_out[0][1], zt_start), (L_out[0][0], L_out[0][1], zt_start)],
        concrete_mat, [(0, 0), (1, 0), (1, 0.3), (0, 0.3)],
    )
    mb.add(
        [(L_out[0][0], L_out[0][1], zt_start), (L_in[0][0], L_in[0][1], zt_start),
         (L_in[0][0], L_in[0][1], zr_start), (L_out[0][0], L_out[0][1], zr_start)],
        concrete_mat, [(0, 0), (0.1, 0), (0.1, 0.35), (0, 0.35)],
    )
    mb.add(
        [(R_in[0][0], R_in[0][1], zt_start), (R_out[0][0], R_out[0][1], zt_start),
         (R_out[0][0], R_out[0][1], zr_start), (R_in[0][0], R_in[0][1], zr_start)],
        concrete_mat, [(0, 0), (0.1, 0), (0.1, 0.35), (0, 0.35)],
    )
    # 终点梁端/桥台 + 左/右护栏端面（法线背离桥身）
    mb.add(
        [(R_out[-1][0], R_out[-1][1], zb_end), (L_out[-1][0], L_out[-1][1], zb_end),
         (L_out[-1][0], L_out[-1][1], zt_end), (R_out[-1][0], R_out[-1][1], zt_end)],
        concrete_mat, [(0, 0), (1, 0), (1, 0.3), (0, 0.3)],
    )
    mb.add(
        [(L_in[-1][0], L_in[-1][1], zt_end), (L_out[-1][0], L_out[-1][1], zt_end),
         (L_out[-1][0], L_out[-1][1], zr_end), (L_in[-1][0], L_in[-1][1], zr_end)],
        concrete_mat, [(0, 0), (0.1, 0), (0.1, 0.35), (0, 0.35)],
    )
    mb.add(
        [(R_out[-1][0], R_out[-1][1], zt_end), (R_in[-1][0], R_in[-1][1], zt_end),
         (R_in[-1][0], R_in[-1][1], zr_end), (R_out[-1][0], R_out[-1][1], zr_end)],
        concrete_mat, [(0, 0), (0.1, 0), (0.1, 0.35), (0, 0.35)],
    )

    # 6. 双排混凝土桥墩与横向盖梁（索引去重防重叠 Z-fighting，严格深入河床 bed_z 杜绝悬空）
    pier_span = max(10.0, min(18.0, total_len / 3.0))
    n_piers = max(2, int(round((total_len * (1.0 - 1.5 * ramp_frac)) / pier_span)) + 1)
    pier_offset = max(0.8, hw * 0.62)
    pier_r = max(0.38, min(0.65, width * 0.06))
    used_pier_indices = set()
    for pi in range(n_piers):
        u_p = ramp_frac * 0.85 + (1.0 - 1.7 * ramp_frac) * (pi / float(max(1, n_piers - 1)))
        idx = max(1, min(n_samples - 2, int(round(u_p * (n_samples - 1)))))
        if idx in used_pier_indices:
            continue
        used_pier_indices.add(idx)
        px, py = s_pts[idx]
        nx, ny = normals[idx]
        zb = z_bot[idx]
        # 左/右双排桥墩
        for sgn in (-1.0, 1.0):
            mb.cyl(px + nx * pier_offset * sgn, py + ny * pier_offset * sgn, pier_r, bed_z, zb + 0.12, concrete_mat, nseg=10)
        # 横向盖梁连接双墩与主梁
        tang_ang = math.atan2(-nx, ny)
        mb.obox(px, py, 1.15, width * 0.86, tang_ang, zb - 0.52, zb + 0.06, concrete_mat, top=concrete_mat, bottom=True)


def add_broadleaf_tree(mb: MB, x: float, y: float, trunk_h: float, crown_r: float, crown_h: float,
                       trunk_mat: str, crown_mat: str):
    """低面数高质量合批阔叶乔木（八棱树干 + 三层平滑椭球冠）。"""
    mb.cyl(x, y, max(0.14, crown_r * 0.08), 0.0, trunk_h, trunk_mat, nseg=6, r_top=max(0.10, crown_r * 0.06))
    nseg = 8
    z_base = trunk_h * 0.85
    levels = [
        (z_base, crown_r * 0.52),
        (z_base + crown_h * 0.34, crown_r),
        (z_base + crown_h * 0.72, crown_r * 0.76),
        (z_base + crown_h, 0.08),
    ]
    for li in range(len(levels) - 1):
        za, ra = levels[li]
        zb, rb = levels[li + 1]
        for i in range(nseg):
            a1 = 2.0 * math.pi * i / nseg
            a2 = 2.0 * math.pi * (i + 1) / nseg
            p0 = (x + ra * math.cos(a1), y + ra * math.sin(a1), za)
            p1 = (x + ra * math.cos(a2), y + ra * math.sin(a2), za)
            p2 = (x + rb * math.cos(a2), y + rb * math.sin(a2), zb)
            p3 = (x + rb * math.cos(a1), y + rb * math.sin(a1), zb)
            mb.add([p0, p1, p2, p3], crown_mat, [(0, 0), (1, 0), (1, 1), (0, 1)], smooth=True)


def build_3d_sign_mesh(coll, name: str, text: str, location, normal_ang_rad: float, size: float,
                       extrude: float, mat_name: str):
    """创建竖立在建筑立面/门牌景墙上的真 3D 立体字并永久转为 MESH（确保完整导出至 GLB）。"""
    font = None
    for fpath in (
        r"C:/Windows/Fonts/msyhbd.ttc",
        r"C:/Windows/Fonts/msyh.ttc",
        r"C:/Windows/Fonts/simhei.ttf",
        r"C:/Windows/Fonts/simsun.ttc",
        r"C:/Windows/Fonts/Dengb.ttf",
        r"C:/Windows/Fonts/STZHONGS.TTF",
        "/usr/share/fonts/truetype/noto/NotoSansCJK-Bold.ttc",
        "/System/Library/Fonts/PingFang.ttc",
    ):
        if os.path.exists(fpath):
            try:
                font = bpy.data.fonts.load(fpath)
                break
            except Exception:
                pass
    cu = bpy.data.curves.new(name + "_cu", "FONT")
    cu.body = text
    if font is not None:
        cu.font = font
    cu.size = size
    cu.align_x = "CENTER"
    cu.align_y = "CENTER"
    cu.extrude = extrude
    tob = bpy.data.objects.new(name + "_tmp", cu)
    tob.location = location
    tob.rotation_euler = (math.pi / 2.0, 0.0, normal_ang_rad + math.pi / 2.0)
    coll.objects.link(tob)
    bpy.context.view_layer.update()
    deps = bpy.context.evaluated_depsgraph_get()
    me = bpy.data.meshes.new_from_object(tob.evaluated_get(deps))
    if len(me.vertices) == 0:
        bpy.data.meshes.remove(me, do_unlink=True)
        bpy.data.objects.remove(tob, do_unlink=True)
        bpy.data.curves.remove(cu, do_unlink=True)
        return None
    me.name = name
    me.materials.clear()
    me.materials.append(get_mat(mat_name))
    for p in me.polygons:
        p.material_index = 0
    mob = bpy.data.objects.new(name, me)
    mob.matrix_world = tob.matrix_world.copy()
    coll.objects.link(mob)
    bpy.data.objects.remove(tob, do_unlink=True)
    bpy.data.curves.remove(cu, do_unlink=True)
    return mob


def setup_compositor_compatible(scene, night: bool = False, scene_span: float = 400.0):
    """
    兼容 Blender 5.2+ (`scene.compositing_node_group`) 与 Blender 4.x (`scene.use_nodes`/`scene.node_tree`) 的合成器配置：
    - 显式按场景跨度设置 world.mist_settings（杜绝默认 start=5m/depth=25m 把航拍图全部糊白/糊黑）；
    - 蓝调夜景强制使用 Fog Glow（Threshold=1.65, Strength=0.20），杜绝默认 Streaks 廉价星芒（Pitfall #6）。
    """
    scene.view_layers[0].use_pass_mist = True
    scene.render.use_compositing = True
    if scene.world is not None and hasattr(scene.world, "mist_settings"):
        span = max(120.0, float(scene_span))
        scene.world.mist_settings.start = max(120.0, span * 0.75)
        scene.world.mist_settings.depth = max(450.0, span * 2.4)
        scene.world.mist_settings.falloff = "QUADRATIC"
    fog_col = (0.009, 0.026, 0.084, 1.0) if night else (0.58, 0.67, 0.77, 1.0)

    if hasattr(scene, "compositing_node_group"):
        ng = bpy.data.node_groups.new("Scene_Comp", "CompositorNodeTree")
        scene.compositing_node_group = ng
        ng.interface.new_socket(name="Image", in_out="OUTPUT", socket_type="NodeSocketColor")
        N, L_ = ng.nodes, ng.links
        rl = N.new("CompositorNodeRLayers")
        mul = N.new("ShaderNodeMath")
        mul.operation = "MULTIPLY"
        mul.inputs[1].default_value = 0.60 if night else 0.62
        mix = N.new("ShaderNodeMix")
        mix.data_type = "RGBA"
        mix.inputs[7].default_value = fog_col
        out = N.new("NodeGroupOutput")
        L_.new(rl.outputs["Mist"], mul.inputs[0])
        L_.new(mul.outputs["Value"], mix.inputs[0])
        L_.new(rl.outputs["Image"], mix.inputs[6])
        if night:
            glare = N.new("CompositorNodeGlare")
            if "Type" in glare.inputs:
                glare.inputs["Type"].default_value = "Fog Glow"
            else:
                glare.glare_type = "FOG_GLOW"
            if "Quality" in glare.inputs:
                glare.inputs["Quality"].default_value = "Medium"
            if "Threshold" in glare.inputs:
                glare.inputs["Threshold"].default_value = 1.65
            if "Strength" in glare.inputs:
                glare.inputs["Strength"].default_value = 0.20
            if "Size" in glare.inputs:
                glare.inputs["Size"].default_value = 0.70
            L_.new(mix.outputs[2], glare.inputs["Image"])
            L_.new(glare.outputs["Image"], out.inputs[0])
        else:
            L_.new(mix.outputs[2], out.inputs[0])
        return

    # Blender 4.x 回退路径
    scene.use_nodes = True
    nt = scene.node_tree
    N, L_ = nt.nodes, nt.links
    N.clear()
    rl = N.new("CompositorNodeRLayers")
    mul = N.new("CompositorNodeMath")
    mul.operation = "MULTIPLY"
    mul.inputs[1].default_value = 0.60 if night else 0.62
    mix = N.new("CompositorNodeMixRGB")
    mix.blend_type = "MIX"
    mix.inputs[2].default_value = fog_col
    comp = N.new("CompositorNodeComposite")
    L_.new(rl.outputs["Mist"], mul.inputs[0])
    L_.new(mul.outputs["Value"], mix.inputs[0])
    L_.new(rl.outputs["Image"], mix.inputs[1])
    if night:
        glare = N.new("CompositorNodeGlare")
        glare.glare_type = "FOG_GLOW"
        glare.quality = "MEDIUM"
        glare.threshold = 1.65
        glare.mix = -0.60
        glare.size = 7
        L_.new(mix.outputs["Image"], glare.inputs["Image"])
        L_.new(glare.outputs["Image"], comp.inputs["Image"])
    else:
        L_.new(mix.outputs["Image"], comp.inputs["Image"])
