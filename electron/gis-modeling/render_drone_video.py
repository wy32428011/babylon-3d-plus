# -*- coding: utf-8 -*-
"""
render_drone_video.py — Step 7 无人机航拍漫游视频引擎（360° 无缝环绕 & 低空 FPV Catmull-Rom 穿梭）。

严格遵守 gis-blender-1to1-modeling 技能全部规程与避坑铁律：
  - 隐藏全部 Label_* 高空标注，严禁污染航拍画面；
  - 创建独立动画空物体 Target 并对相机添加 TRACK_TO（-Z 指向目标，Y 向上），消除欧拉角跨 ±180° 跳帧；
  - 修改输出格式为 JPEG 前先将动画相机轨道回存至 .blend；
  - 低空 FPV 穿梭支持 `--dry-check` 强制 14 向球形净空 + 段间连通 ray_cast 碰撞预检（min_dist >= 2.0 m，Pitfall #9）；
  - 开启 use_persistent_data=True、max_bounces=4、OPENIMAGEDENOISE、JPEG quality=95 与 --resume 断点续渲；
  - 严禁顶层 import PIL / shapely / duckdb（Pitfall #8）。
"""
import argparse
import json
import math
import os
import sys
from pathlib import Path

import bpy
from mathutils import Vector

# 14 向球形净空采样方向（6 轴向 + 8 对角）
DIRECTIONS_14 = [
    Vector((1, 0, 0)), Vector((-1, 0, 0)),
    Vector((0, 1, 0)), Vector((0, -1, 0)),
    Vector((0, 0, 1)), Vector((0, 0, -1)),
    Vector((1, 1, 1)).normalized(), Vector((1, 1, -1)).normalized(),
    Vector((1, -1, 1)).normalized(), Vector((1, -1, -1)).normalized(),
    Vector((-1, 1, 1)).normalized(), Vector((-1, 1, -1)).normalized(),
    Vector((-1, -1, 1)).normalized(), Vector((-1, -1, -1)).normalized(),
]


def emit_progress(phase: str, progress: float, message: str, detail: str = ""):
    payload = {"phase": phase, "progress": round(float(progress), 4), "message": message}
    if detail:
        payload["detail"] = detail
    print("GIS_MODELING_PROGRESS " + json.dumps(payload, ensure_ascii=False), flush=True)


def catmull_rom(p0: Vector, p1: Vector, p2: Vector, p3: Vector, t: float) -> Vector:
    t2 = t * t
    t3 = t2 * t
    return 0.5 * (
        (2.0 * p1)
        + (-p0 + p2) * t
        + (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3) * t2
        + (-p0 + 3.0 * p1 - 3.0 * p2 + p3) * t3
    )


def sample_fpv_spline(waypoints, frame_count: int):
    pts = [Vector((float(w["x"]), float(w["y"]), float(w["z"]))) for w in waypoints]
    if len(pts) < 2:
        pts = [Vector((-120, -80, 22)), Vector((0, 0, 18)), Vector((120, 80, 24))]
        waypoints = []
    has_custom_look = (
        len(waypoints) == len(pts)
        and any(("lookAtX" in w and "lookAtY" in w) for w in waypoints)
    )
    padded = [pts[0]] + pts + [pts[-1]]
    segs = len(pts) - 1
    positions = []
    for f in range(frame_count):
        u = (f / max(1, frame_count - 1)) * segs
        si = min(segs - 1, int(math.floor(u)))
        lt = u - si
        pos = catmull_rom(padded[si], padded[si + 1], padded[si + 2], padded[si + 3], lt)
        positions.append(pos)

    targets = []
    if has_custom_look:
        look_pts = []
        for idx, w in enumerate(waypoints):
            if "lookAtX" in w and "lookAtY" in w:
                lz = float(w.get("lookAtZ", pts[idx].z * 0.5))
                look_pts.append(Vector((float(w["lookAtX"]), float(w["lookAtY"]), lz)))
            else:
                nxt = pts[min(len(pts) - 1, idx + 1)]
                look_pts.append(nxt if idx < len(pts) - 1 else pts[idx] + (pts[idx] - pts[idx - 1]))
        padded_look = [look_pts[0]] + look_pts + [look_pts[-1]]
        for f in range(frame_count):
            u = (f / max(1, frame_count - 1)) * segs
            si = min(segs - 1, int(math.floor(u)))
            lt = u - si
            targets.append(catmull_rom(padded_look[si], padded_look[si + 1], padded_look[si + 2], padded_look[si + 3], lt))
    else:
        for f in range(frame_count):
            ahead = min(frame_count - 1, f + max(1, frame_count // 25))
            if ahead == f and f > 0:
                tangent = (positions[f] - positions[f - 1]).normalized()
                targets.append(positions[f] + tangent * 20.0)
            else:
                targets.append(positions[ahead])
    return positions, targets


def sample_orbit_360(cfg, frame_count: int):
    r0 = float(cfg.get("orbitRadiusMeters", 280.0))
    dr = float(cfg.get("orbitRadiusDeltaMeters", 35.0))
    z0 = float(cfg.get("orbitHeightMeters", 110.0))
    dz = float(cfg.get("orbitHeightDeltaMeters", 20.0))
    tx = float(cfg.get("targetX", 0.0))
    ty = float(cfg.get("targetY", 0.0))
    tz = float(cfg.get("targetZ", 12.0))
    positions = []
    targets = []
    for f in range(frame_count):
        # 严格周期闭合：t = f / N（首尾衔接零跳变）
        t = f / float(max(1, frame_count))
        ang = 2.0 * math.pi * t
        radius = max(15.0, r0 - dr * math.cos(ang))
        height = max(5.0, z0 - dz * math.cos(ang))
        positions.append(Vector((tx + radius * math.cos(ang), ty + radius * math.sin(ang), height)))
        targets.append(Vector((tx, ty, tz)))
    return positions, targets


def hide_all_labels(scene):
    for ob in scene.objects:
        if ob.name.startswith("Label_"):
            ob.hide_viewport = True
            ob.hide_render = True


def setup_drone_camera(scene, mode: str, positions, targets, fps: int):
    cam_name = f"Cam_Drone_{mode}"
    tgt_name = f"Target_Drone_{mode}"
    for old_name in (cam_name, tgt_name):
        old = bpy.data.objects.get(old_name)
        if old is not None:
            bpy.data.objects.remove(old, do_unlink=True)

    tgt = bpy.data.objects.new(tgt_name, None)
    tgt.empty_display_type = "PLAIN_AXES"
    scene.collection.objects.link(tgt)

    cd = bpy.data.cameras.new(cam_name)
    cd.lens = 28.0 if mode == "fpv" else 34.0
    cd.clip_start = 0.5
    cd.clip_end = 8000.0
    cam = bpy.data.objects.new(cam_name, cd)
    scene.collection.objects.link(cam)

    track = cam.constraints.new(type="TRACK_TO")
    track.target = tgt
    track.track_axis = "TRACK_NEGATIVE_Z"
    track.up_axis = "UP_Y"

    scene.render.fps = fps
    scene.frame_start = 1
    scene.frame_end = len(positions)
    for idx, (pos, look) in enumerate(zip(positions, targets), start=1):
        cam.location = pos
        cam.keyframe_insert(data_path="location", frame=idx)
        tgt.location = look
        tgt.keyframe_insert(data_path="location", frame=idx)

    scene.camera = cam
    return cam, tgt


def run_fpv_dry_check(scene, positions, min_required: float = 2.0):
    """使用 scene.ray_cast(depsgraph, ...) 对全部帧做段间视线连通与 14 向球形净空探测（Pitfall #9）。"""
    bpy.context.view_layer.update()
    depsgraph = bpy.context.evaluated_depsgraph_get()
    segment_collisions = 0
    min_clearance = 9999.0
    issues = []

    for i, pos in enumerate(positions):
        # 1. 段间连通检测
        if i + 1 < len(positions):
            seg = positions[i + 1] - pos
            dist = seg.length
            if dist > 1e-4:
                hit, loc, _norm, _idx, obj, _mat = scene.ray_cast(depsgraph, pos, seg.normalized(), distance=dist)
                if hit:
                    hit_d = (loc - pos).length
                    segment_collisions += 1
                    if len(issues) < 32:
                        issues.append({
                            "frame": i + 1,
                            "kind": "segment-collision",
                            "distanceMeters": round(float(hit_d), 3),
                            "obstacleName": obj.name if obj else "unknown",
                        })

        # 2. 14 向球形净空扫描
        frame_min = 9999.0
        nearest_obj = ""
        for dvec in DIRECTIONS_14:
            hit, loc, _norm, _idx, obj, _mat = scene.ray_cast(depsgraph, pos, dvec, distance=25.0)
            if hit:
                d = (loc - pos).length
                if d < frame_min:
                    frame_min = d
                    nearest_obj = obj.name if obj else "unknown"
        if frame_min < min_clearance:
            min_clearance = frame_min
        if frame_min < min_required and len(issues) < 32:
            issues.append({
                "frame": i + 1,
                "kind": "clearance-low",
                "distanceMeters": round(float(frame_min), 3),
                "obstacleName": nearest_obj,
            })

    return {
        "framesChecked": len(positions),
        "segmentCollisions": segment_collisions,
        "minClearanceMeters": round(float(min_clearance if min_clearance < 9000 else 25.0), 3),
        "requiredMinClearanceMeters": min_required,
        "passed": segment_collisions == 0 and min_clearance >= min_required,
        "issues": issues,
    }


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(description="无人机航拍漫游视频渲染与 FPV 净空预检")
    parser.add_argument("--blend", required=True)
    parser.add_argument("--config", required=True)
    parser.add_argument("--frames-dir", required=True)
    parser.add_argument("--dry-check", action="store_true")
    parser.add_argument("--resume", action="store_true")
    args = parser.parse_args(argv)

    cfg = json.loads(Path(args.config).read_text(encoding="utf-8"))
    mode = "fpv" if cfg.get("mode") == "fpv-flythrough" else "orbit"
    frame_count = max(16, int(cfg.get("frameCount", 120)))
    fps = max(12, int(cfg.get("fps", 24)))
    width = max(320, int(cfg.get("width", 1280)))
    height = max(240, int(cfg.get("height", 720)))
    samples = max(8, int(cfg.get("samples", 28)))

    bpy.ops.wm.open_mainfile(filepath=args.blend)
    scene = bpy.context.scene
    hide_all_labels(scene)

    if mode == "fpv":
        positions, targets = sample_fpv_spline(cfg.get("fpvWaypoints", []), frame_count)
    else:
        positions, targets = sample_orbit_360(cfg, frame_count)

    setup_drone_camera(scene, mode, positions, targets, fps)
    # 在改为 JPEG 输出前先回存包含动画相机的 .blend（遵循 Step 7 规程）
    bpy.ops.wm.save_as_mainfile(filepath=args.blend)

    dry_result = None
    if mode == "fpv" or args.dry_check:
        emit_progress("drone-dry-check", 0.15, "正在执行 14 向球形净空与段间连通 ray_cast 碰撞预检…")
        dry_result = run_fpv_dry_check(scene, positions, min_required=2.0)
        print("GIS_DRONE_DRYCHECK " + json.dumps(dry_result, ensure_ascii=False), flush=True)
        if args.dry_check:
            return
        if mode == "fpv" and not dry_result["passed"]:
            print(
                f"ERROR: 低空 FPV 净空预检未通过：segment_collisions={dry_result['segmentCollisions']}, "
                f"min_clearance={dry_result['minClearanceMeters']}m (< 2.0m)。请调整航点后再渲染。",
                file=sys.stderr,
                flush=True,
            )
            sys.exit(2)

    # 高速光追序列帧配置
    scene.render.engine = "CYCLES"
    scene.cycles.samples = samples
    scene.cycles.max_bounces = 4
    scene.cycles.use_adaptive_sampling = True
    try:
        scene.render.use_persistent_data = True
    except Exception:
        pass
    try:
        scene.cycles.use_denoising = True
        scene.cycles.denoiser = "OPENIMAGEDENOISE"
    except Exception:
        pass
    scene.render.resolution_x = width
    scene.render.resolution_y = height
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "JPEG"
    scene.render.image_settings.quality = 95

    frames_dir = Path(args.frames_dir)
    frames_dir.mkdir(parents=True, exist_ok=True)
    rendered_count = 0
    for frame in range(1, frame_count + 1):
        out_jpg = frames_dir / f"frame_{frame:04d}.jpg"
        if args.resume and out_jpg.exists() and out_jpg.stat().st_size > 1024:
            rendered_count += 1
            continue
        scene.frame_set(frame)
        scene.render.filepath = str(out_jpg)
        bpy.ops.render.render(write_still=True)
        rendered_count += 1
        ratio = 0.2 + 0.72 * (frame / float(frame_count))
        emit_progress("drone-render", ratio, f"正在渲染航拍序列帧 {frame}/{frame_count}…")

    print("GIS_DRONE_RENDER_DONE " + json.dumps({"frameCountRendered": rendered_count, "framesDir": str(frames_dir)}), flush=True)


if __name__ == "__main__":
    main()
