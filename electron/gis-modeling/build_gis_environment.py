# -*- coding: utf-8 -*-
"""
build_gis_environment.py — GIS + Blender 1:1 真实地理环境无头建模总装脚本。

用法：
  blender --background --factory-startup --disable-autoexec --python-exit-code 1 \
    --python build_gis_environment.py -- --feed <site_feed.json> --workspace <dir> [--night|--both]

严格遵守 gis-blender-1to1-modeling 技能全部避坑铁律：
  - 严禁顶层 import PIL / shapely / duckdb（Pitfall #8）；
  - 高空中文标注 Label_* 与 Label_BackdropPlates 强制 visible_shadow = False 且导出 GLB 时排除（Pitfall #3）；
  - 水体采用 water_canal.png 图片贴图直连 Base Color + Noise Bump（Pitfall #4）；
  - 夜景补光 POINT 灯强制 visible_glossy = False（Pitfall #5）；
  - 蓝调夜景合成器强制 Fog Glow（Threshold=1.65, Strength=0.20）（Pitfall #6）；
  - top_ortho.png 相机读取精确 ENU 边界设 sensor_fit="HORIZONTAL" 与严格比例分辨率（Pitfall #7）。
"""
import argparse
import json
import math
import os
import sys
import time
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

import bpy
from mathutils import Vector

import mesh_builder_lib as mbl
from texgen_procedural import create_tinted_png, generate_all_textures, write_rgb_png


def emit_progress(phase: str, progress: float, message: str, detail: str = ""):
    payload = {"phase": phase, "progress": round(float(progress), 4), "message": message}
    if detail:
        payload["detail"] = detail
    print("GIS_MODELING_PROGRESS " + json.dumps(payload, ensure_ascii=False), flush=True)


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    mbl.reset_material_registry()


def setup_cycles_render(scene, samples: int = 32):
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = samples
    scene.cycles.use_adaptive_sampling = True
    scene.cycles.max_bounces = 4
    scene.cycles.diffuse_bounces = 2
    scene.cycles.glossy_bounces = 2
    try:
        scene.cycles.use_denoising = True
        scene.cycles.denoiser = "OPENIMAGEDENOISE"
    except Exception:
        pass
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    try:
        scene.view_settings.view_transform = "AgX"
        scene.view_settings.look = "AgX - Medium High Contrast"
    except Exception:
        try:
            scene.view_settings.view_transform = "Filmic"
        except Exception:
            pass


def setup_world_and_lighting(scene, coll_lights, bounds_enu, night: bool = False):
    """配置技能包校准物理天空（白天）或蓝调时刻暮蓝渐变天空（夜景）。"""
    world = bpy.data.worlds.new("GIS_World_Night" if night else "GIS_World_Day")
    scene.world = world
    world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputWorld")
    bg = nt.nodes.new("ShaderNodeBackground")
    nt.links.new(bg.outputs["Background"], out.inputs["Surface"])

    span = max(80.0, min(bounds_enu["x1"] - bounds_enu["x0"], bounds_enu["y1"] - bounds_enu["y0"]))
    if not night:
        # 白天物理天空（严格控制 Strength=0.06 <= 0.10，防过曝发灰）
        sky = nt.nodes.new("ShaderNodeTexSky")
        if hasattr(sky, "sky_type"):
            for candidate in ("MULTIPLE_SCATTERING", "NISHITA", "HOSEK_WILKIE"):
                try:
                    sky.sky_type = candidate
                    break
                except Exception:
                    pass
        if hasattr(sky, "sun_disc"):
            sky.sun_disc = False
        if hasattr(sky, "sun_elevation"):
            sky.sun_elevation = math.radians(41.0)
        if hasattr(sky, "sun_rotation"):
            sky.sun_rotation = math.radians(164.0)
        if hasattr(sky, "air_density"):
            sky.air_density = 1.22
        bg.inputs["Strength"].default_value = 0.065
        nt.links.new(sky.outputs["Color"], bg.inputs["Color"])

        sun_data = bpy.data.lights.new("Sun_Day", "SUN")
        sun_data.energy = 3.9
        sun_data.angle = math.radians(1.8)
        sun_data.color = (1.0, 0.96, 0.91)
        sun_ob = bpy.data.objects.new("Sun_Day", sun_data)
        sun_ob.rotation_euler = (math.radians(49.0), 0.0, math.radians(-16.0))
        coll_lights.objects.link(sun_ob)
    else:
        # 蓝调时刻清透暮蓝渐变背景（告别死黑午夜）
        tc = nt.nodes.new("ShaderNodeTexCoord")
        sep = nt.nodes.new("ShaderNodeSeparateXYZ")
        ramp = nt.nodes.new("ShaderNodeValToRGB")
        elems = ramp.color_ramp.elements
        elems[0].position = 0.0
        elems[0].color = mbl.hexcol("#385482")
        elems[1].position = 0.90
        elems[1].color = mbl.hexcol("#0A1632")
        e1 = ramp.color_ramp.elements.new(0.14)
        e1.color = mbl.hexcol("#1D3B6E")
        e2 = ramp.color_ramp.elements.new(0.45)
        e2.color = mbl.hexcol("#10244D")
        nt.links.new(tc.outputs["Generated"], sep.inputs["Vector"])
        nt.links.new(sep.outputs["Z"], ramp.inputs["Fac"])
        nt.links.new(ramp.outputs["Color"], bg.inputs["Color"])
        bg.inputs["Strength"].default_value = 1.05

        moon_data = bpy.data.lights.new("Sun_MoonBlue", "SUN")
        moon_data.energy = 0.55
        moon_data.angle = math.radians(3.5)
        moon_data.color = (0.60, 0.80, 1.0)
        moon_ob = bpy.data.objects.new("Sun_MoonBlue", moon_data)
        moon_ob.rotation_euler = (math.radians(52.0), 0.0, math.radians(145.0))
        coll_lights.objects.link(moon_ob)

        # 园区柔和夜景暖补光点光源（严格设置 visible_glossy = False，根治水面大白圆球 Pitfall #5）
        cx = 0.5 * (bounds_enu["x0"] + bounds_enu["x1"])
        cy = 0.5 * (bounds_enu["y0"] + bounds_enu["y1"])
        for idx, (ox, oy) in enumerate(((-0.25, -0.2), (0.25, -0.2), (0.0, 0.25))):
            pt_data = bpy.data.lights.new(f"Night_Fill_{idx + 1}", "POINT")
            pt_data.energy = 12000.0
            pt_data.shadow_soft_size = 12.0
            pt_data.color = (1.0, 0.84, 0.62)
            pob = bpy.data.objects.new(f"Night_Fill_{idx + 1}", pt_data)
            pob.location = (cx + ox * span, cy + oy * span, 28.0)
            pob.visible_glossy = False
            coll_lights.objects.link(pob)

    mbl.setup_compositor_compatible(scene, night=night, scene_span=span)


def _prepare_night_ground_image(ground_img: str, tex_dir: Path) -> str:
    """为蓝调夜景生成真实压暗的卫星正射底图文件，确保导出 .glb 时 100% 直连 ShaderNodeTexImage。"""
    if not ground_img or not os.path.exists(ground_img):
        return ""
    night_path = tex_dir / "ground_base_z19_night.png"
    rgb_mul = (0.52, 0.57, 0.68)
    try:
        return create_tinted_png(ground_img, str(night_path), rgb_mul)
    except Exception:
        # 若源图为 JPEG/WEBP 等非 PNG，回退使用 Blender 原生解码像素（优先 numpy 向量化并释放临时图像防冗余打包）
        tmp_img = None
        try:
            tmp_img = bpy.data.images.load(ground_img.replace("\\", "/"), check_existing=False)
            w, h = int(tmp_img.size[0]), int(tmp_img.size[1])
            if w > 0 and h > 0 and len(tmp_img.pixels) >= w * h * 4:
                try:
                    import numpy as np
                    arr = np.empty(w * h * 4, dtype=np.float32)
                    tmp_img.pixels.foreach_get(arr)
                    rgb = arr.reshape((h, w, 4))[::-1, :, :3]
                    rgb *= np.array([255.0 * rgb_mul[0], 255.0 * rgb_mul[1], 255.0 * rgb_mul[2]], dtype=np.float32)
                    out_bytes = np.clip(rgb, 0.0, 255.0).astype(np.uint8).tobytes()
                except Exception:
                    px = list(tmp_img.pixels)
                    buf = bytearray(w * h * 3)
                    dst = 0
                    for row in range(h - 1, -1, -1):
                        base = row * w * 4
                        for col in range(w):
                            s = base + col * 4
                            buf[dst] = max(0, min(255, int(px[s] * 255.0 * rgb_mul[0])))
                            buf[dst + 1] = max(0, min(255, int(px[s + 1] * 255.0 * rgb_mul[1])))
                            buf[dst + 2] = max(0, min(255, int(px[s + 2] * 255.0 * rgb_mul[2])))
                            dst += 3
                    out_bytes = bytes(buf)
                write_rgb_png(night_path, w, h, out_bytes)
                return str(night_path)
        except Exception:
            pass
        finally:
            if tmp_img is not None and hasattr(bpy.data.images, "remove"):
                try:
                    bpy.data.images.remove(tmp_img)
                except Exception:
                    pass
    return ground_img


def register_materials(tex_paths: dict, ground_img: str, night: bool, tex_dir: Path):
    emit_mul = 3.2 if night else 0.0

    # 地面正射贴图：Cycles 保留技能包 Gamma/HSV 配方；导出 GLB 自动切换为 100% 直连 TexImage（夜景使用预压暗独立贴图文件）
    if ground_img and os.path.exists(ground_img):
        night_ground_img = _prepare_night_ground_image(ground_img, tex_dir) if night else ground_img
        mbl.mat_image(
            "ground_ortho",
            ground_img,
            rough=0.92,
            spec=0.18,
            tile=(1.0, 1.0),
            gamma=1.06 if night else 0.89,
            saturation=0.72 if night else 0.91,
            value=0.56 if night else 1.07,
            glb_file=night_ground_img,
        )
    else:
        mbl.mat_image(
            "ground_ortho",
            tex_paths["ground_fallback_night"] if night else tex_paths["ground_fallback"],
            rough=0.94,
            spec=0.15,
            tile=(40.0, 40.0),
        )

    # 水体：严格使用图片贴图 100% 直连 Base Color（无 Mix 节点）+ Noise Bump（Pitfall #4）
    wmat = mbl.mat_image(
        "water_surface",
        tex_paths["water_canal_night"] if night else tex_paths["water_canal"],
        rough=0.14,
        metal=0.0,
        spec=0.85,
        coat=0.35,
        tile=(24.0, 24.0),
    )
    mbl.add_water_ripple_bump(wmat, scale=0.38, strength=0.08)

    mbl.mat_solid("water_bed", "#1d323c", rough=0.95)
    mbl.mat_solid("water_bank", "#646c74", rough=0.88)

    mbl.mat_image(
        "road_asphalt",
        tex_paths["road_asphalt_night"] if night else tex_paths["road_asphalt"],
        rough=0.84,
        spec=0.32,
        tile=(10.0, 10.0),
    )
    mbl.mat_solid("bridge_concrete", "#9aa2ac", rough=0.82)

    mbl.mat_image(
        "facade_industrial",
        tex_paths["facade_industrial"],
        rough=0.56,
        metal=0.18,
        tile=(18.0, 12.0),
        emit_file=tex_paths["facade_industrial_emit"],
        emit_strength=emit_mul,
    )
    mbl.mat_image(
        "facade_glass",
        tex_paths["facade_glass"],
        rough=0.20,
        metal=0.25,
        spec=0.8,
        coat=0.45,
        tile=(14.0, 14.0),
        emit_file=tex_paths["facade_glass_emit"],
        emit_strength=emit_mul * 1.15,
    )
    mbl.mat_image(
        "facade_residential",
        tex_paths["facade_residential"],
        rough=0.72,
        tile=(14.0, 12.0),
        emit_file=tex_paths["facade_residential_emit"],
        emit_strength=emit_mul * 0.9,
    )
    mbl.mat_image("roof_metal", tex_paths["roof_metal"], rough=0.48, metal=0.28, tile=(12.0, 12.0))
    mbl.mat_solid("roof_concrete", "#b4bcc4", rough=0.86)
    mbl.mat_solid("roof_terracotta", "#8f4e3c", rough=0.78)
    mbl.mat_solid("fascia_trim", "#384658", rough=0.42, metal=0.35)
    mbl.mat_solid("soffit_dark", "#2a3340", rough=0.75)
    mbl.mat_solid("hero_fin_alu", "#d6dde6", rough=0.35, metal=0.55)
    mbl.mat_image("solar_panel", tex_paths["solar_panel"], rough=0.24, metal=0.35, spec=0.75, coat=0.35, tile=(7.2, 4.2))
    mbl.mat_solid("solar_frame", "#46505c", rough=0.45, metal=0.5)
    mbl.mat_solid("barrier_wall", "#7a8490", rough=0.84)
    mbl.mat_solid("tree_trunk", "#564334", rough=0.92)
    mbl.mat_solid("tree_crown_0", "#3a6638", rough=0.82)
    mbl.mat_solid("tree_crown_1", "#477541", rough=0.82)
    mbl.mat_solid("tree_crown_2", "#2f5732", rough=0.84)
    mbl.mat_solid("sign_default", "#f8fafc", rough=0.32, metal=0.2, emission=("#fff3d6", 2.4) if night else None)
    mbl.mat_solid("label_backdrop", "#0f172a", rough=0.8, alpha=0.82)
    mbl.mat_solid("label_text", "#f8fafc", rough=0.4, emission=("#ffffff", 1.2))


def _ring_bbox(ring):
    xs = [p[0] for p in ring]
    ys = [p[1] for p in ring]
    return (min(xs), min(ys), max(xs), max(ys))


def _bbox_overlaps(a, b, pad=0.25):
    return not (a[2] + pad < b[0] or a[0] - pad > b[2] or a[3] + pad < b[1] or a[1] - pad > b[3])


def _point_in_ring_2d(px: float, py: float, ring) -> bool:
    inside = False
    n = len(ring)
    j = n - 1
    for i in range(n):
        xi, yi = ring[i]
        xj, yj = ring[j]
        if ((yi > py) != (yj > py)) and (px < (xj - xi) * (py - yi) / (yj - yi + 1e-12) + xi):
            inside = not inside
        j = i
    return inside


def _point_to_seg_dist_sq(px: float, py: float, ax: float, ay: float, bx: float, by: float) -> float:
    dx, dy = bx - ax, by - ay
    l2 = dx * dx + dy * dy
    if l2 < 1e-12:
        return (px - ax) ** 2 + (py - ay) ** 2
    t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / l2))
    qx, qy = ax + t * dx, ay + t * dy
    return (px - qx) ** 2 + (py - qy) ** 2


def _segments_intersect_or_near(a1, a2, b1, b2, pad: float) -> bool:
    def orient(p, q, r):
        return (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])

    o1 = orient(a1, a2, b1)
    o2 = orient(a1, a2, b2)
    o3 = orient(b1, b2, a1)
    o4 = orient(b1, b2, a2)
    if (o1 * o2 < 0.0) and (o3 * o4 < 0.0):
        return True
    pad2 = pad * pad
    if _point_to_seg_dist_sq(a1[0], a1[1], b1[0], b1[1], b2[0], b2[1]) <= pad2:
        return True
    if _point_to_seg_dist_sq(a2[0], a2[1], b1[0], b1[1], b2[0], b2[1]) <= pad2:
        return True
    if _point_to_seg_dist_sq(b1[0], b1[1], a1[0], a1[1], a2[0], a2[1]) <= pad2:
        return True
    if _point_to_seg_dist_sq(b2[0], b2[1], a1[0], a1[1], a2[0], a2[1]) <= pad2:
        return True
    return False


def _polygons_intersect_2d(ring_a, bb_a, ring_b, bb_b, pad: float = 0.12) -> bool:
    """精确 2D 多边形相交/包含判定（先用 AABB 快路径拒绝，避免斜向平行水体因 AABB 重叠被误杀挖孔）。"""
    if not _bbox_overlaps(bb_a, bb_b, pad=pad):
        return False
    na, nb = len(ring_a), len(ring_b)
    for i in range(na):
        a1, a2 = ring_a[i], ring_a[(i + 1) % na]
        for j in range(nb):
            b1, b2 = ring_b[j], ring_b[(j + 1) % nb]
            if _segments_intersect_or_near(a1, a2, b1, b2, pad):
                return True
    if _point_in_ring_2d(ring_a[0][0], ring_a[0][1], ring_b):
        return True
    if _point_in_ring_2d(ring_b[0][0], ring_b[0][1], ring_a):
        return True
    return False


def _clip_ring_to_rect(ring, x0: float, y0: float, x1: float, y1: float):
    """纯 Python Sutherland-Hodgman 矩形裁切，确保未预裁切的跨界水体也能稳定参与 Ground_Ortho 真挖孔。"""
    def _clip_edge(pts, inside_fn, intersect_fn):
        if not pts:
            return []
        out = []
        prev = pts[-1]
        prev_in = inside_fn(prev)
        for curr in pts:
            curr_in = inside_fn(curr)
            if curr_in:
                if not prev_in:
                    out.append(intersect_fn(prev, curr))
                out.append(curr)
            elif prev_in:
                out.append(intersect_fn(prev, curr))
            prev = curr
            prev_in = curr_in
        return out

    def _ix(ex):
        def fn(a, b):
            dx = b[0] - a[0]
            if abs(dx) < 1e-12:
                return (ex, a[1])
            t = (ex - a[0]) / dx
            return (ex, a[1] + t * (b[1] - a[1]))
        return fn

    def _iy(ey):
        def fn(a, b):
            dy = b[1] - a[1]
            if abs(dy) < 1e-12:
                return (a[0], ey)
            t = (ey - a[1]) / dy
            return (a[0] + t * (b[0] - a[0]), ey)
        return fn

    pts = list(ring)
    pts = _clip_edge(pts, lambda p: p[0] >= x0, _ix(x0))
    pts = _clip_edge(pts, lambda p: p[0] <= x1, _ix(x1))
    pts = _clip_edge(pts, lambda p: p[1] >= y0, _iy(y0))
    pts = _clip_edge(pts, lambda p: p[1] <= y1, _iy(y1))
    clean = []
    for p in pts:
        if not clean or math.hypot(p[0] - clean[-1][0], p[1] - clean[-1][1]) > 1e-3:
            clean.append((float(p[0]), float(p[1])))
    while len(clean) >= 2 and math.hypot(clean[0][0] - clean[-1][0], clean[0][1] - clean[-1][1]) < 1e-3:
        clean.pop()
    return clean


def build_ground_and_water(feed, coll_env):
    bounds = feed["bounds_enu"]
    x0, x1, y0, y1 = bounds["x0"], bounds["x1"], bounds["y0"], bounds["y1"]
    W_m = max(1.0, x1 - x0)
    H_m = max(1.0, y1 - y0)
    outer_ring = [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]

    # 预处理全部水体：自动裁切跨界河道至正射边界内，并按面积降序排列（确保大湖/主河优先挖孔不被小支渠挤掉）
    waters = feed.get("waters", [])
    prepared_waters = []
    pad_edge = min(0.6, min(W_m, H_m) * 0.05)
    for w in waters:
        raw_ring = [(float(p[0]), float(p[1])) for p in w.get("outer", [])]
        if len(raw_ring) < 3:
            continue
        inside_all = all((x0 + pad_edge <= p[0] <= x1 - pad_edge and y0 + pad_edge <= p[1] <= y1 - pad_edge) for p in raw_ring)
        clipped = raw_ring if inside_all else _clip_ring_to_rect(raw_ring, x0 + pad_edge, y0 + pad_edge, x1 - pad_edge, y1 - pad_edge)
        if len(clipped) < 3:
            continue
        area = abs(mbl.ring_area(clipped))
        if area < 4.0:
            continue
        w_islands = []
        for h in w.get("holes", []):
            hr = [(float(p[0]), float(p[1])) for p in h]
            if len(hr) < 3:
                continue
            ch = _clip_ring_to_rect(hr, x0 + pad_edge + 0.25, y0 + pad_edge + 0.25, x1 - pad_edge - 0.25, y1 - pad_edge - 0.25)
            if len(ch) >= 3 and abs(mbl.ring_area(ch)) >= 2.0:
                w_islands.append(mbl.ccw(ch))
        prepared_waters.append((area, clipped, _ring_bbox(clipped), w_islands))
    prepared_waters.sort(key=lambda item: item[0], reverse=True)

    # 筛选真实 2D 多边形互不相交的水体环作为 Ground_Ortho 布尔挖孔，并与各自河心岛成对绑定
    hole_entries = []  # [(hole_cw, islands_ccw)]
    hole_meta = []
    for _area, ring, bb, w_islands in prepared_waters:
        if not any(_polygons_intersect_2d(ring, bb, prev_ring, prev_bb) for prev_ring, prev_bb in hole_meta):
            hole_entries.append((mbl.cw(ring), w_islands))
            hole_meta.append((ring, bb))

    ground_mb = mbl.MB("Ground_Ortho")
    uv_ortho = lambda gx, gy: ((gx - x0) / W_m, (gy - y0) / H_m)
    accepted_entries = []
    if hole_entries:
        ground_mb.cap([outer_ring] + [h for h, _ in hole_entries], 0.0, "ground_ortho", uvf=uv_ortho)
        if ground_mb.faces:
            accepted_entries = hole_entries
        else:
            # 批量带洞三角化失败时逐个增量筛选合法洞，仅保留真正成功挖孔的水体及其河心岛
            accepted_holes = []
            for entry in hole_entries:
                if mbl.tess([outer_ring] + accepted_holes + [entry[0]]):
                    accepted_holes.append(entry[0])
                    accepted_entries.append(entry)
            if accepted_holes:
                ground_mb.cap([outer_ring] + accepted_holes, 0.0, "ground_ortho", uvf=uv_ortho)
                if not ground_mb.faces:
                    accepted_entries = []
    if not ground_mb.faces:
        ground_mb.cap([outer_ring], 0.0, "ground_ortho", uvf=uv_ortho)
    else:
        # 仅对确实挖孔成功的湖泊/河道补回河心岛地面（根治挖孔失败时 z=0 共面 Z-fighting）
        for _hole_cw, islands in accepted_entries:
            for island in islands:
                ground_mb.cap([island], 0.0, "ground_ortho", uvf=uv_ortho)
    ground_mb.build(coll_env)

    if waters:
        water_mb = mbl.MB("Water_Bodies")
        for w in waters:
            ring = mbl.ccw([(float(p[0]), float(p[1])) for p in w["outer"]])
            holes = [mbl.cw([(float(p[0]), float(p[1])) for p in h]) for h in w.get("holes", [])]
            depth = float(w.get("depth_m", 1.1))
            z_surface = -0.22
            z_bed = -max(0.55, depth)
            water_mb.cap([ring] + holes, z_surface, "water_surface", tile=24.0)
            water_mb.cap([ring] + holes, z_bed, "water_bed", tile=12.0)
            water_mb.wall_ring(ring, z_bed, 0.02, "water_bank", tu=6.0, tv=2.0, flip=True)
            for hole in holes:
                water_mb.wall_ring(hole, z_bed, 0.02, "water_bank", tu=6.0, tv=2.0, flip=True)
        water_mb.build(coll_env)


def build_roads_and_barriers(feed, coll_env):
    water_depth = float(feed.get("options", {}).get("water_depth_m", 1.1))
    bed_z = -max(2.2, water_depth + 0.9)
    roads = feed.get("roads", [])
    if roads:
        road_mb = mbl.MB("Roads_Network")
        for r in roads:
            pts = [(float(p[0]), float(p[1])) for p in r.get("points", [])]
            if len(pts) < 2:
                continue
            width = float(r.get("width_m", 7.0))
            elev = float(r.get("elevation_m", 0.05))
            if r.get("road_class") == "bridge" and elev > 0.4:
                # 实心 3D 跨河拱/梁桥：含引桥坡道、梁腹板与梁底、双侧实心护栏及直达河床双排桥墩
                mbl.add_bridge_3d(
                    road_mb,
                    pts,
                    width,
                    elev,
                    "road_asphalt",
                    "bridge_concrete",
                    "fascia_trim",
                    bed_z=bed_z,
                    ground_z=0.05,
                )
            else:
                road_mb.ribbon(pts, width, elev, "road_asphalt", tile=max(6.0, width))
        road_mb.build(coll_env)

    barriers = feed.get("barriers", [])
    if barriers:
        wall_mb = mbl.MB("Site_Walls_Barriers")
        for b in barriers:
            pts = [(float(p[0]), float(p[1])) for p in b.get("points", [])]
            if len(pts) < 2:
                continue
            h = float(b.get("height_m", 2.4))
            thickness = max(0.14, float(b.get("thickness_m", 0.28)))
            is_closed = len(pts) >= 4 and math.hypot(pts[0][0] - pts[-1][0], pts[0][1] - pts[-1][1]) < 0.25
            wall_mb.solid_wall_polyline(
                pts,
                0.0,
                h,
                thickness,
                "barrier_wall",
                tu=4.0,
                tv=2.4,
                closed=is_closed,
                top_mat="fascia_trim",
            )
        wall_mb.build(coll_env)


def _resolve_optional_hex_material(color_str, prefix: str, default_mat: str, rough: float = 0.78) -> str:
    if not isinstance(color_str, str):
        return default_mat
    c = color_str.strip()
    if len(c) == 7 and c.startswith("#") and all(ch in "0123456789abcdefABCDEF" for ch in c[1:]):
        mname = f"{prefix}_{c[1:].lower()}"
        mbl.mat_solid(mname, c, rough=rough)
        return mname
    return default_mat


def _fit_oriented_rect_if_rectangular(outer):
    """若 4 顶点建筑外环近似矩形，返回 (cx, cy, L, W, ang_rad)，用于生成真实双坡/四坡屋顶。"""
    if len(outer) != 4:
        return None
    p0, p1, p2, p3 = outer
    e01 = (p1[0] - p0[0], p1[1] - p0[1])
    e12 = (p2[0] - p1[0], p2[1] - p1[1])
    e23 = (p3[0] - p2[0], p3[1] - p2[1])
    e30 = (p0[0] - p3[0], p0[1] - p3[1])
    l0 = math.hypot(*e01)
    l1 = math.hypot(*e12)
    l2 = math.hypot(*e23)
    l3 = math.hypot(*e30)
    if min(l0, l1, l2, l3) < 4.0:
        return None
    if abs(l0 - l2) / max(l0, l2) > 0.12 or abs(l1 - l3) / max(l1, l3) > 0.12:
        return None
    dot = (e01[0] * e12[0] + e01[1] * e12[1]) / (l0 * l1)
    if abs(dot) > 0.18:
        return None
    cx = 0.25 * (p0[0] + p1[0] + p2[0] + p3[0])
    cy = 0.25 * (p0[1] + p1[1] + p2[1] + p3[1])
    if l0 >= l1:
        return (cx, cy, 0.5 * (l0 + l2), 0.5 * (l1 + l3), math.atan2(e01[1], e01[0]))
    return (cx, cy, 0.5 * (l1 + l3), 0.5 * (l0 + l2), math.atan2(e12[1], e12[0]))


def build_generic_buildings(feed, coll_bld):
    buildings = feed.get("buildings", [])
    if not buildings:
        return
    groups = {
        "industrial": mbl.MB("Buildings_Industrial"),
        "commercial": mbl.MB("Buildings_Commercial"),
        "residential": mbl.MB("Buildings_Residential"),
        "generic": mbl.MB("Buildings_Generic"),
    }
    mat_map = {
        "industrial": ("facade_industrial", "roof_metal"),
        "commercial": ("facade_glass", "roof_concrete"),
        "residential": ("facade_residential", "roof_terracotta"),
        "generic": ("facade_industrial", "roof_concrete"),
    }
    for b in buildings:
        cat = b.get("category", "generic")
        mb = groups.get(cat, groups["generic"])
        default_wall, default_roof = mat_map.get(cat, mat_map["generic"])
        wall_mat = _resolve_optional_hex_material(b.get("facade_color"), "bld_wall", default_wall, rough=0.72)
        roof_mat = _resolve_optional_hex_material(b.get("roof_color"), "bld_roof", default_roof, rough=0.75)
        outer = mbl.ccw([(float(p[0]), float(p[1])) for p in b["outer"]])
        holes = [mbl.cw([(float(p[0]), float(p[1])) for p in h]) for h in b.get("holes", [])]
        h = max(2.5, float(b.get("height_m", 10.0)))
        mb.wall_ring(outer, 0.0, h, wall_mat, tu=14.0, tv=10.0)
        for hole in holes:
            mb.wall_ring(hole, 0.0, h, wall_mat, tu=14.0, tv=10.0)

        rkind = b.get("roof_kind", "flat")
        rect_fit = _fit_oriented_rect_if_rectangular(outer) if (not holes and rkind in ("gable", "hip")) else None
        if rect_fit is not None:
            rcx, rcy, rL, rW, rang = rect_fit
            ridge_h = h + max(1.2, min(4.2, rW * 0.14))
            if rkind == "gable":
                mbl.gable_roof(mb, rcx, rcy, rL, rW, rang, h, ridge_h, roof_mat, wall_mat, "fascia_trim", "soffit_dark")
            else:
                mbl.hip_roof(mb, rcx, rcy, rL, rW, rang, h, ridge_h, roof_mat, "fascia_trim", "soffit_dark")
        else:
            # 平顶屋面 + 实心有厚度女儿墙（消除零厚度共面双面片 Cycles Z-fighting）
            mb.cap([outer] + holes, h, roof_mat, tile=10.0)
            mb.solid_parapet_ring(outer, h, h + 0.48, 0.30, "fascia_trim", tu=6.0, tv=1.0)
    for mb in groups.values():
        mb.build(coll_bld)


def build_hero_buildings_and_signs(feed, coll_hero, coll_signs, night: bool):
    heroes = feed.get("hero_buildings", [])
    hero_mb = mbl.MB("Buildings_Hero")
    solar_mb = mbl.MB("Roof_Solar_Arrays")

    facade_map = {
        "industrial": ("facade_industrial", "roof_metal"),
        "glass-office": ("facade_glass", "roof_concrete"),
        "residential": ("facade_residential", "roof_terracotta"),
    }

    for idx, h in enumerate(heroes):
        cx, cy = float(h["cx"]), float(h["cy"])
        L_, W_ = float(h["lengthMeters"]), float(h["widthMeters"])
        ang = math.radians(float(h.get("yawDegrees", 0.0)))
        ze = float(h.get("eaveHeightMeters", 12.0))
        zr = float(h.get("ridgeHeightMeters", ze))
        rkind = h.get("roofKind", "flat")
        fkind = h.get("facadeKind", "industrial")
        wall_mat, roof_mat = facade_map.get(fkind, facade_map["industrial"])

        # 主体建筑墙体
        hero_mb.obox(cx, cy, L_, W_, ang, 0.0, ze, wall_mat, tu=14.0, tv=10.0, top=(roof_mat if rkind == "flat" else None))

        # 3D 建筑细部：立面铝板水平腰线 + 竖向翼片 + 入口悬挑迎宾雨篷
        for z_belt in (ze * 0.45, ze - 0.35):
            if z_belt > 2.2:
                hero_mb.obox(cx, cy, L_ + 0.36, W_ + 0.36, ang, z_belt - 0.22, z_belt + 0.22, "hero_fin_alu", top="hero_fin_alu")
        n_fins = max(3, min(14, int(L_ // 9.0)))
        for fi in range(n_fins):
            u = -L_ * 0.44 + (L_ * 0.88) * (fi / max(1, n_fins - 1))
            for sgn in (-1.0, 1.0):
                fx, fy = mbl.loc_pt(cx, cy, u, sgn * (W_ * 0.5 + 0.16), ang)
                hero_mb.obox(fx, fy, 0.24, 0.32, ang, 0.2, ze - 0.4, "hero_fin_alu", top="hero_fin_alu")
        # 悬挑迎宾雨篷（南侧入口）
        canopy_w = min(L_ * 0.32, 16.0)
        canopy_d = min(4.2, W_ * 0.22)
        cnx, cny = mbl.loc_pt(cx, cy, 0.0, -(W_ * 0.5 + canopy_d * 0.5), ang)
        hero_mb.obox(cnx, cny, canopy_w, canopy_d, ang, 3.8, 4.25, "fascia_trim", top="hero_fin_alu", bottom=True)

        # 屋顶造型
        if rkind == "gable" and zr > ze + 0.2:
            mbl.gable_roof(hero_mb, cx, cy, L_, W_, ang, ze, zr, roof_mat, wall_mat, "fascia_trim", "soffit_dark")
            if fkind == "industrial" and L_ >= 36.0 and W_ >= 16.0:
                mbl.add_ridge_skylight(hero_mb, cx, cy, L_, W_, ang, zr, "facade_glass", "fascia_trim")
        elif rkind == "hip" and zr > ze + 0.2:
            mbl.hip_roof(hero_mb, cx, cy, L_, W_, ang, ze, zr, roof_mat, "fascia_trim", "soffit_dark")
        else:
            # 平顶四周空心女儿墙（不封死屋面，保证屋顶材质与光伏阵列清晰可见）
            mbl.build_flat_parapet(hero_mb, cx, cy, L_, W_, ang, ze, parapet_h=0.75, wall_t=0.38, mat="fascia_trim")

        # 分布式 3D 悬浮屋顶太阳能光伏阵列（适配 gable / hip / flat 零穿模）
        if h.get("hasSolarArrays"):
            mbl.add_roof_solar_arrays(
                solar_mb,
                cx,
                cy,
                L_,
                W_,
                ang,
                ze,
                zr,
                "solar_panel",
                "solar_frame",
                roof_kind=rkind,
            )

        # 立面真 3D 立体网格字招牌
        sign_text = (h.get("signText") or "").strip()
        if sign_text:
            side = h.get("signSide", "south")
            if side == "north":
                sx, sy = mbl.loc_pt(cx, cy, 0.0, W_ * 0.5 + 0.35, ang)
                n_ang = ang + math.pi / 2.0
            elif side == "east":
                sx, sy = mbl.loc_pt(cx, cy, L_ * 0.5 + 0.35, 0.0, ang)
                n_ang = ang
            elif side == "west":
                sx, sy = mbl.loc_pt(cx, cy, -(L_ * 0.5 + 0.35), 0.0, ang)
                n_ang = ang + math.pi
            else:
                sx, sy = mbl.loc_pt(cx, cy, 0.0, -(W_ * 0.5 + 0.35), ang)
                n_ang = ang - math.pi / 2.0
            sz = max(3.5, ze - 1.6)
            font_sz = max(1.0, min(3.8, min(L_, W_) * 0.08))
            mbl.build_3d_sign_mesh(
                coll_signs,
                f"Sign_Hero_{idx + 1}",
                sign_text,
                (sx, sy, sz),
                n_ang,
                font_sz,
                0.18,
                "sign_default",
            )

    hero_mb.build(coll_hero)
    solar_mb.build(coll_hero)

    # 独立 3D 招牌字
    for idx, s in enumerate(feed.get("signs_3d", [])):
        txt = (s.get("text") or "").strip()
        if not txt:
            continue
        col_hex = s.get("colorHex", "#f8fafc")
        mname = f"sign_custom_{idx + 1}"
        mbl.mat_solid(mname, col_hex, rough=0.3, metal=0.2, emission=(col_hex, 2.2) if night else None)
        mbl.build_3d_sign_mesh(
            coll_signs,
            f"Sign_Custom_{idx + 1}",
            txt,
            (float(s["x"]), float(s["y"]), float(s["z"])),
            math.radians(float(s.get("yawDegrees", 0.0))),
            float(s.get("sizeMeters", 2.4)),
            float(s.get("extrudeMeters", 0.18)),
            mname,
        )


def build_trees(feed, coll_env):
    trees = feed.get("trees", [])
    if not trees:
        return
    tree_mb = mbl.MB("Trees_Canopy")
    for t in trees:
        var = int(t.get("variant", 0)) % 3
        mbl.add_broadleaf_tree(
            tree_mb,
            float(t["x"]),
            float(t["y"]),
            float(t.get("trunk_h", 3.0)),
            float(t.get("crown_r", 3.4)),
            float(t.get("crown_h", 5.5)),
            "tree_trunk",
            f"tree_crown_{var}",
        )
    tree_mb.build(coll_env)


def build_top_ortho_labels(feed, coll_labels):
    """
    高空正射中文标注：
    - 强制所有 Label_* 与 Label_BackdropPlates 设置 visible_shadow = False（根治 Pitfall #3）；
    - 仅用于 top_ortho.png 俯视校核渲染，导出 GLB 时自动排除！
    """
    labels = feed.get("labels", [])
    if not labels or not feed.get("options", {}).get("include_top_ortho_labels", True):
        return []

    created = []
    font = None
    for fpath in (
        r"C:/Windows/Fonts/msyhbd.ttc",
        r"C:/Windows/Fonts/msyh.ttc",
        r"C:/Windows/Fonts/simhei.ttf",
        r"C:/Windows/Fonts/simsun.ttc",
        r"C:/Windows/Fonts/Dengb.ttf",
        "/usr/share/fonts/truetype/noto/NotoSansCJK-Bold.ttc",
        "/System/Library/Fonts/PingFang.ttc",
    ):
        if os.path.exists(fpath):
            try:
                font = bpy.data.fonts.load(fpath)
                break
            except Exception:
                pass

    plate_mb = mbl.MB("Label_BackdropPlates")
    for idx, lb in enumerate(labels):
        text = str(lb.get("text", "")).strip()
        if not text:
            continue
        x, y, z = float(lb["x"]), float(lb["y"]), float(lb["z"])
        fsize = 11.0 if idx == 0 else 7.5
        pw = max(18.0, len(text) * fsize * 0.95 + 8.0)
        ph = fsize * 1.85
        plate_mb.box(x - pw / 2.0, x + pw / 2.0, y - ph / 2.0, y + ph / 2.0, z - 0.35, z - 0.05, "label_backdrop", top="label_backdrop")

        cu = bpy.data.curves.new(f"Label_{idx + 1}_cu", "FONT")
        cu.body = text
        if font is not None:
            cu.font = font
        cu.size = fsize
        cu.align_x = "CENTER"
        cu.align_y = "CENTER"
        cu.extrude = 0.08
        ob = bpy.data.objects.new(f"Label_{idx + 1}", cu)
        ob.location = (x, y, z + 0.05)
        ob.data.materials.append(mbl.get_mat("label_text"))
        # Pitfall #3 铁律：高空标注绝不投射假阴影到下方屋顶
        ob.visible_shadow = False
        coll_labels.objects.link(ob)
        created.append(ob)

    plate_ob = plate_mb.build(coll_labels)
    if plate_ob is not None:
        plate_ob.visible_shadow = False
        created.append(plate_ob)
    return created


def set_labels_visibility(label_objs, visible: bool):
    for ob in label_objs:
        ob.hide_viewport = not visible
        ob.hide_render = not visible


def export_clean_glb(filepath: str, label_objs):
    """导出标准 Y-up 自包含 GLB，自动排除高空 Label_*、灯光与相机，并切回 glTF 兼容材质链防贴图丢白。"""
    bpy.ops.object.select_all(action="DESELECT")
    label_set = set(label_objs)
    for ob in bpy.context.scene.objects:
        if ob in label_set or ob.name.startswith("Label_"):
            continue
        if ob.type in ("MESH", "EMPTY"):
            ob.select_set(True)
    Path(filepath).parent.mkdir(parents=True, exist_ok=True)
    mbl.set_materials_glb_export_mode(True)
    try:
        bpy.ops.export_scene.gltf(
            filepath=filepath,
            export_format="GLB",
            use_selection=True,
            export_yup=True,
            export_apply=True,
            export_materials="EXPORT",
            export_lights=False,
            export_cameras=False,
        )
    finally:
        mbl.set_materials_glb_export_mode(False)


def ensure_default_cameras(scene, coll_cams, bounds_enu):
    """预先创建正射校核相机与西南俯瞰默认透视相机，确保 .blend 打开即有可用主相机。"""
    x0, x1, y0, y1 = bounds_enu["x0"], bounds_enu["x1"], bounds_enu["y0"], bounds_enu["y1"]
    W_m = max(1.0, x1 - x0)
    cx = 0.5 * (x0 + x1)
    cy = 0.5 * (y0 + y1)
    span = max(120.0, min(W_m, max(1.0, y1 - y0)))
    r = span * 0.56

    cd_ortho = bpy.data.cameras.new("Cam_TopOrtho")
    cd_ortho.type = "ORTHO"
    cd_ortho.sensor_fit = "HORIZONTAL"
    cd_ortho.ortho_scale = W_m
    cd_ortho.clip_start = 1.0
    cd_ortho.clip_end = 5000.0
    ortho_cam = bpy.data.objects.new("Cam_TopOrtho", cd_ortho)
    ortho_cam.location = (cx, cy, 900.0)
    ortho_cam.rotation_euler = (0.0, 0.0, 0.0)
    coll_cams.objects.link(ortho_cam)

    cd_persp = bpy.data.cameras.new("Cam_DefaultAerial")
    cd_persp.lens = 32.0
    cd_persp.clip_start = 0.5
    cd_persp.clip_end = 8000.0
    persp_cam = bpy.data.objects.new("Cam_DefaultAerial", cd_persp)
    loc = (cx - r * 0.82, cy - r * 0.82, r * 0.42)
    persp_cam.location = loc
    persp_cam.rotation_euler = (Vector((cx, cy, 8.0)) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
    coll_cams.objects.link(persp_cam)

    scene.camera = persp_cam
    return ortho_cam, persp_cam


def render_top_ortho(scene, coll_cams, bounds_enu, out_path: str, rx: int = 1600, ortho_cam=None):
    """
    渲染与 ground_base_z19.json 严格零位移对齐的正射俯视图（根治 Pitfall #7）：
    - 显式设 sensor_fit = "HORIZONTAL"；
    - ortho_scale = x1 - x0；
    - ry = round(rx * (y1 - y0) / (x1 - x0))；
    - 渲染期间临时关闭合成器 Mist 雾化，避免 900m 俯拍高度触发大气雾洗白/洗黑正射校核图。
    """
    x0, x1, y0, y1 = bounds_enu["x0"], bounds_enu["x1"], bounds_enu["y0"], bounds_enu["y1"]
    W_m = max(1.0, x1 - x0)
    H_m = max(1.0, y1 - y0)
    ry = max(256, int(round(rx * H_m / W_m)))

    if ortho_cam is None:
        cd = bpy.data.cameras.new("Cam_TopOrtho")
        cd.type = "ORTHO"
        cd.sensor_fit = "HORIZONTAL"
        cd.ortho_scale = W_m
        cd.clip_start = 1.0
        cd.clip_end = 5000.0
        ortho_cam = bpy.data.objects.new("Cam_TopOrtho", cd)
        ortho_cam.location = (0.5 * (x0 + x1), 0.5 * (y0 + y1), 900.0)
        ortho_cam.rotation_euler = (0.0, 0.0, 0.0)
        coll_cams.objects.link(ortho_cam)

    prev_cam = scene.camera
    prev_comp = scene.render.use_compositing
    scene.camera = ortho_cam
    scene.render.use_compositing = False
    scene.render.resolution_x = rx
    scene.render.resolution_y = ry
    scene.render.resolution_percentage = 100
    scene.render.filepath = out_path
    Path(out_path).parent.mkdir(parents=True, exist_ok=True)
    try:
        bpy.ops.render.render(write_still=True)
    finally:
        scene.render.use_compositing = prev_comp
        if prev_cam is not None:
            scene.camera = prev_cam
    return ortho_cam


def _polyline_midpoint(pts):
    """按折线弧长精确计算中点坐标（修复 2 点直线桥梁直接取 bpts[len//2] 误瞄准端点的缺陷）。"""
    if not pts:
        return (0.0, 0.0)
    if len(pts) == 1:
        return (float(pts[0][0]), float(pts[0][1]))
    seg_lens = []
    total = 0.0
    for i in range(len(pts) - 1):
        d = math.hypot(float(pts[i + 1][0]) - float(pts[i][0]), float(pts[i + 1][1]) - float(pts[i][1]))
        seg_lens.append(d)
        total += d
    if total < 1e-6:
        return (float(pts[0][0]), float(pts[0][1]))
    half = total * 0.5
    acc = 0.0
    for i, sl in enumerate(seg_lens):
        if acc + sl >= half or i == len(seg_lens) - 1:
            frac = 0.0 if sl < 1e-6 else max(0.0, min(1.0, (half - acc) / sl))
            x0, y0 = float(pts[i][0]), float(pts[i][1])
            x1, y1 = float(pts[i + 1][0]), float(pts[i + 1][1])
            return (x0 + (x1 - x0) * frac, y0 + (y1 - y0) * frac)
        acc += sl
    return (float(pts[-1][0]), float(pts[-1][1]))


_CAM_CLEARANCE_DIRS_14 = (
    (1.0, 0.0, 0.0), (-1.0, 0.0, 0.0),
    (0.0, 1.0, 0.0), (0.0, -1.0, 0.0),
    (0.0, 0.0, 1.0), (0.0, 0.0, -1.0),
    (0.57735, 0.57735, 0.57735), (0.57735, 0.57735, -0.57735),
    (0.57735, -0.57735, 0.57735), (0.57735, -0.57735, -0.57735),
    (-0.57735, 0.57735, 0.57735), (-0.57735, 0.57735, -0.57735),
    (-0.57735, -0.57735, 0.57735), (-0.57735, -0.57735, -0.57735),
)


def _is_camera_view_obstructed(scene, depsgraph, loc_vec: Vector, target_vec: Vector) -> bool:
    """用 scene.ray_cast 检测相机视线是否被近景树冠/外围建筑遮挡，或相机 14 向 2.4m 净空不足。"""
    to_target = target_vec - loc_vec
    dist = to_target.length
    if dist < 1.0:
        return False
    d_norm = to_target.normalized()
    # 1. 视线方向前段若撞到树冠或建筑墙体则视为前景遮挡
    hit, hit_loc, _norm, _idx, obj, _mat = scene.ray_cast(depsgraph, loc_vec, d_norm, distance=dist * 0.85)
    if hit and obj is not None:
        hit_d = (hit_loc - loc_vec).length
        oname = getattr(obj, "name", "")
        if oname.startswith("Trees_") and hit_d < dist * 0.78:
            return True
        if hit_d < dist * 0.45 and not oname.startswith("Ground_"):
            return True
    # 2. 相机周边 14 向 2.4m 球形净空自检，防穿入树冠/建筑
    for dx, dy, dz in _CAM_CLEARANCE_DIRS_14:
        phit, _ploc, _pnorm, _pidx, pobj, _pmat = scene.ray_cast(depsgraph, loc_vec, Vector((dx, dy, dz)), distance=2.4)
        if phit and pobj is not None and not getattr(pobj, "name", "").startswith("Ground_"):
            return True
    return False


def _resolve_unobstructed_camera_location(scene, depsgraph, loc, target, max_building_h: float = 18.0):
    """对存在树冠/建筑遮挡的机位自动执行确定性抬升、方位微调与高空外扩兜底，确保无遮挡构图。"""
    base_loc = Vector(loc)
    tgt_vec = Vector(target)
    if not _is_camera_view_obstructed(scene, depsgraph, base_loc, tgt_vec):
        return (base_loc.x, base_loc.y, base_loc.z)

    rel = base_loc - tgt_vec
    horiz = max(12.0, math.hypot(rel.x, rel.y))
    base_ang = math.atan2(rel.y, rel.x)
    safe_high_z = max(base_loc.z + 24.0, float(max_building_h) + 18.0)
    # 依次尝试抬高 (+6m, +14m, +24m)、轻微方位偏转 (±12°, ±22°) 及高空外扩兜底
    candidates = [
        (base_loc.x, base_loc.y, base_loc.z + 6.0),
        (base_loc.x, base_loc.y, base_loc.z + 14.0),
        (base_loc.x, base_loc.y, base_loc.z + 24.0),
    ]
    for deg in (12.0, -12.0, 22.0, -22.0):
        ang = base_ang + math.radians(deg)
        for dz in (4.0, 12.0):
            candidates.append((tgt_vec.x + horiz * math.cos(ang), tgt_vec.y + horiz * math.sin(ang), base_loc.z + dz))
    candidates.append((tgt_vec.x + horiz * 1.18 * math.cos(base_ang), tgt_vec.y + horiz * 1.18 * math.sin(base_ang), safe_high_z))

    for cand in candidates:
        cvec = Vector(cand)
        if not _is_camera_view_obstructed(scene, depsgraph, cvec, tgt_vec):
            return cand
    return (tgt_vec.x + horiz * 1.18 * math.cos(base_ang), tgt_vec.y + horiz * 1.18 * math.sin(base_ang), safe_high_z)


def render_perspective_views(scene, coll_cams, bounds_enu, out_dir: Path, feed=None, suffix: str = ""):
    """
    Step 6 全套作品集：生成 8–10 个覆盖高空全景、四向中空立面、核心建筑特写及滨水/低空街景的
    零遮挡透视机位（通过 scene.ray_cast 自动避让树冠与建筑前景遮挡）。
    """
    cx = 0.5 * (bounds_enu["x0"] + bounds_enu["x1"])
    cy = 0.5 * (bounds_enu["y0"] + bounds_enu["y1"])
    span = max(120.0, min(bounds_enu["x1"] - bounds_enu["x0"], bounds_enu["y1"] - bounds_enu["y0"]))
    max_h = 18.0
    if isinstance(feed, dict):
        max_h = max(12.0, float(feed.get("stats", {}).get("maxBuildingHeightMeters", 18.0)))

    r = span * 0.56
    rm = span * 0.44
    z_high = max(max_h + 26.0, r * 0.42)
    z_mid = max(max_h + 10.0, rm * 0.24)
    z_tgt = max(6.0, min(28.0, max_h * 0.45))

    views = [
        ("view_01_sw_aerial", (cx - r * 0.82, cy - r * 0.82, z_high), (cx, cy, z_tgt), 32.0),
        ("view_02_se_aerial", (cx + r * 0.82, cy - r * 0.78, z_high * 0.94), (cx, cy, z_tgt), 32.0),
        ("view_03_ne_aerial", (cx + r * 0.78, cy + r * 0.82, z_high * 1.05), (cx, cy, z_tgt), 32.0),
        ("view_04_nw_aerial", (cx - r * 0.80, cy + r * 0.80, z_high * 1.05), (cx, cy, z_tgt), 32.0),
        ("view_05_south_mid", (cx, cy - rm * 1.08, z_mid), (cx, cy, z_tgt), 35.0),
        ("view_06_east_mid", (cx + rm * 1.06, cy - rm * 0.14, z_mid * 1.04), (cx, cy, z_tgt), 35.0),
        ("view_07_west_mid", (cx - rm * 1.06, cy + rm * 0.14, z_mid * 1.04), (cx, cy, z_tgt), 35.0),
        ("view_08_north_mid", (cx + rm * 0.10, cy + rm * 1.08, z_mid * 1.08), (cx, cy, z_tgt), 35.0),
    ]

    # 第 9 机位：核心 Hero 建筑（或最大面积主体建筑）南立面特写
    heroes = feed.get("hero_buildings", []) if isinstance(feed, dict) else []
    buildings = feed.get("buildings", []) if isinstance(feed, dict) else []
    if heroes:
        h0 = heroes[0]
        hx, hy = float(h0["cx"]), float(h0["cy"])
        h_span = max(float(h0.get("lengthMeters", 40.0)), float(h0.get("widthMeters", 24.0)))
        hz = float(h0.get("eaveHeightMeters", 12.0))
        ang = math.radians(float(h0.get("yawDegrees", 0.0)))
        dist_h = max(38.0, h_span * 1.25)
        cam_x, cam_y = mbl.loc_pt(hx, hy, dist_h * 0.35, -dist_h, ang)
        views.append(("view_09_hero_closeup", (cam_x, cam_y, max(12.0, hz * 1.35)), (hx, hy, hz * 0.52), 38.0))
    elif buildings:
        biggest = max(buildings, key=lambda item: float(item.get("area_m2", 0.0)))
        bx, by = float(biggest.get("cx", cx)), float(biggest.get("cy", cy))
        bh = float(biggest.get("height_m", 12.0))
        dist_b = max(48.0, math.sqrt(max(100.0, float(biggest.get("area_m2", 400.0)))) * 2.2)
        views.append(("view_09_core_closeup", (bx + dist_b * 0.55, by - dist_b * 0.95, max(14.0, bh * 1.4)), (bx, by, bh * 0.5), 36.0))
    else:
        views.append(("view_09_sw_low", (cx - rm * 0.72, cy - rm * 0.72, max(14.0, z_mid * 0.58)), (cx, cy, z_tgt * 0.8), 34.0))

    # 第 10 机位：滨水/跨河桥视角（按弧长精确取桥跨中点）或东南低空街景透视
    waters = feed.get("waters", []) if isinstance(feed, dict) else []
    bridges = [rd for rd in (feed.get("roads", []) if isinstance(feed, dict) else []) if rd.get("road_class") == "bridge"]
    if bridges and bridges[0].get("points"):
        wx, wy = _polyline_midpoint(bridges[0]["points"])
        views.append(("view_10_bridge_waterfront", (wx - 36.0, wy - 44.0, 14.0), (wx, wy, 2.5), 34.0))
    elif waters and waters[0].get("outer"):
        wpts = waters[0]["outer"]
        wx = sum(float(p[0]) for p in wpts) / len(wpts)
        wy = sum(float(p[1]) for p in wpts) / len(wpts)
        views.append(("view_10_waterfront_low", (wx - rm * 0.45, wy - rm * 0.52, max(16.0, z_mid * 0.52)), (cx, cy, z_tgt * 0.75), 34.0))
    else:
        views.append(("view_10_se_street_low", (cx + rm * 0.68, cy - rm * 0.72, max(15.0, z_mid * 0.55)), (cx, cy, z_tgt * 0.8), 34.0))

    bpy.context.view_layer.update()
    depsgraph = bpy.context.evaluated_depsgraph_get()
    rendered = []
    prev_cam = scene.camera
    scene.render.resolution_x = 1600
    scene.render.resolution_y = 900
    scene.render.resolution_percentage = 100

    try:
        for vname, raw_loc, target, lens in views:
            safe_loc = _resolve_unobstructed_camera_location(scene, depsgraph, raw_loc, target, max_building_h=max_h)
            cd = bpy.data.cameras.new(f"Cam_{vname}")
            cd.lens = lens
            cd.clip_start = 0.5
            cd.clip_end = 8000.0
            cob = bpy.data.objects.new(f"Cam_{vname}", cd)
            cob.location = safe_loc
            direction = Vector(target) - Vector(safe_loc)
            cob.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
            coll_cams.objects.link(cob)
            scene.camera = cob
            target_file = str(out_dir / f"{vname}{suffix}.png")
            scene.render.filepath = target_file
            bpy.ops.render.render(write_still=True)
            rendered.append(target_file)
    finally:
        if prev_cam is not None:
            scene.camera = prev_cam
    return rendered


def build_variant(feed: dict, workspace: Path, tex_paths: dict, night: bool, render_preset: str):
    t0 = time.perf_counter()
    clear_scene()
    scene = bpy.context.scene
    slug = feed["slug"]
    bounds_enu = feed["bounds_enu"]
    ground_ortho = feed.get("ground_ortho")
    ground_img = ""
    if ground_ortho and ground_ortho.get("image_file"):
        candidate = workspace / "blender" / "tex" / ground_ortho["image_file"]
        if candidate.exists():
            ground_img = str(candidate)

    setup_cycles_render(scene, samples=28 if night else 24)
    coll_env = mbl.new_collection("01_Environment")
    coll_bld = mbl.new_collection("02_Buildings")
    coll_hero = mbl.new_collection("03_Hero")
    coll_signs = mbl.new_collection("04_Signs3D")
    coll_labels = mbl.new_collection("05_TopOrthoLabels")
    coll_lights = mbl.new_collection("06_Lights")
    coll_cams = mbl.new_collection("07_Cameras")

    setup_world_and_lighting(scene, coll_lights, bounds_enu, night=night)
    register_materials(tex_paths, ground_img, night=night, tex_dir=(workspace / "blender" / "tex"))

    emit_progress("blender-build", 0.56 if not night else 0.72, f"正在高速合批建模（{'蓝调夜景' if night else '白天'}）…")
    build_ground_and_water(feed, coll_env)
    build_roads_and_barriers(feed, coll_env)
    build_generic_buildings(feed, coll_bld)
    build_hero_buildings_and_signs(feed, coll_hero, coll_signs, night=night)
    build_trees(feed, coll_env)
    label_objs = build_top_ortho_labels(feed, coll_labels)

    # 预先创建默认主相机与正射相机，并隐藏高空标注再打包保存 .blend（确保打开即可直接 F12 渲染）
    ortho_cam, _default_persp_cam = ensure_default_cameras(scene, coll_cams, bounds_enu)
    set_labels_visibility(label_objs, False)

    # 统计几何规模
    mesh_objs = [o for o in scene.objects if o.type == "MESH"]
    total_verts = sum(len(o.data.vertices) for o in mesh_objs)
    total_faces = sum(len(o.data.polygons) for o in mesh_objs)
    build_sec = round(time.perf_counter() - t0, 3)

    # 打包所有外部贴图与字体并保存 .blend
    try:
        bpy.ops.file.pack_all()
    except Exception:
        pass
    suffix = "_night" if night else ""
    blend_path = str(workspace / "blender" / f"{slug}{suffix}.blend")
    Path(blend_path).parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=blend_path)

    emit_progress("blender-export", 0.66 if not night else 0.80, f"正在导出 1:1 米制 GLB（{'蓝调夜景' if night else '白天'}）…")
    glb_path = str(workspace / "deliverables" / f"{slug}{suffix}.glb")
    export_clean_glb(glb_path, label_objs)

    top_ortho_path = None
    render_paths = []
    if render_preset in ("glb-and-ortho", "full-portfolio"):
        emit_progress("blender-render", 0.76 if not night else 0.86, f"正在渲染正射校核图（{'蓝调夜景' if night else '白天'}）…")
        renders_dir = (workspace / "renders" / "night") if night else (workspace / "renders")
        renders_dir.mkdir(parents=True, exist_ok=True)
        # 无文字纯净正射图用于与卫星底图做零位移相关系数校核（Pitfall #3 & #7）
        top_ortho_clean = str(renders_dir / "top_ortho.png")
        set_labels_visibility(label_objs, False)
        render_top_ortho(scene, coll_cams, bounds_enu, top_ortho_clean, rx=1400, ortho_cam=ortho_cam)
        top_ortho_path = top_ortho_clean
        render_paths.append(top_ortho_clean)

        if label_objs:
            top_ortho_labeled = str(renders_dir / "top_ortho_labeled.png")
            set_labels_visibility(label_objs, True)
            render_top_ortho(scene, coll_cams, bounds_enu, top_ortho_labeled, rx=1400, ortho_cam=ortho_cam)
            render_paths.append(top_ortho_labeled)
            set_labels_visibility(label_objs, False)

        if render_preset == "full-portfolio":
            emit_progress("blender-render", 0.82 if not night else 0.89, f"正在渲染 10 机位无遮挡透视图（{'蓝调夜景' if night else '白天'}）…")
            render_paths.extend(render_perspective_views(scene, coll_cams, bounds_enu, renders_dir, feed=feed, suffix=suffix))

    return {
        "night": night,
        "blendPath": blend_path,
        "glbPath": glb_path,
        "topOrthoPath": top_ortho_path,
        "renderPaths": render_paths,
        "objectCount": len(mesh_objs),
        "vertexCount": total_verts,
        "faceCount": total_faces,
        "buildSeconds": build_sec,
        "blenderVersion": bpy.app.version_string,
    }


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(description="GIS + Blender 1:1 真实地理环境无头建模")
    parser.add_argument("--feed", required=True, help="Site Feed JSON 路径")
    parser.add_argument("--workspace", required=True, help="标准项目工作区目录")
    parser.add_argument("--night", action="store_true", help="仅渲染蓝调夜景版本")
    parser.add_argument("--both", action="store_true", help="同时生成白天与蓝调夜景双版本")
    parser.add_argument("--render-preset", default=None, choices=("glb-only", "glb-and-ortho", "full-portfolio"))
    args = parser.parse_args(argv)

    workspace = Path(args.workspace).resolve()
    feed = json.loads(Path(args.feed).read_text(encoding="utf-8"))
    render_preset = args.render_preset or feed.get("options", {}).get("render_preset", "glb-and-ortho")
    lighting_mode = "both" if args.both else ("night" if args.night else feed.get("options", {}).get("lighting_mode", "day"))

    emit_progress("blender-textures", 0.50, "正在生成无缝程序化 PBR 与夜景灯火贴图…")
    tex_dir = workspace / "blender" / "tex"
    tex_paths = generate_all_textures(str(tex_dir), size=512)

    results = {}
    if lighting_mode in ("day", "both"):
        results["day"] = build_variant(feed, workspace, tex_paths, night=False, render_preset=render_preset)
    if lighting_mode in ("night", "both"):
        results["night"] = build_variant(feed, workspace, tex_paths, night=True, render_preset=render_preset)

    stats_path = workspace / "deliverables" / "build_stats.json"
    stats_path.parent.mkdir(parents=True, exist_ok=True)
    stats_path.write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8")
    print("GIS_MODELING_RESULT " + json.dumps(results, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
