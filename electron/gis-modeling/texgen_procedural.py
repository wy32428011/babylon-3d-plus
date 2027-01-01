# -*- coding: utf-8 -*-
"""
texgen_procedural.py — 零第三方依赖的程序化无缝贴图生成器（含 1:1 像素对齐夜景自发光贴图与 GLB 水波贴图）。

设计铁律：
  - 不依赖 Pillow / scipy，可在标准系统 Python 与 Blender 4+/5.2+ 内嵌 Python 中直接运行；
  - 所有建筑立面同步产出像素 1:1 对齐的 `*_emit.png` 夜景灯火贴图；
  - 生成无缝 `water_canal.png` 作为水体材质 Base Color，根治纯程序化节点导出 GLB 水面变白（Pitfall #4）。
"""
import math
import os
import struct
import sys
import zlib
from pathlib import Path
from typing import Dict

try:
    import numpy as np  # Blender 内嵌 Python 与多数科学计算环境自带
except Exception:
    np = None


def _png_chunk(chunk_type: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(chunk_type + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + chunk_type + data + struct.pack(">I", crc)


def write_rgb_png(path: Path, width: int, height: int, rgb_bytes: bytes) -> None:
    """用纯标准库 zlib 写入标准 8-bit RGB PNG（零第三方依赖）。"""
    path.parent.mkdir(parents=True, exist_ok=True)
    stride = width * 3
    rows = bytearray((stride + 1) * height)
    for y in range(height):
        dst = y * (stride + 1)
        rows[dst] = 0  # Filter type: None
        src = y * stride
        rows[dst + 1:dst + 1 + stride] = rgb_bytes[src:src + stride]
    raw = zlib.compress(bytes(rows), level=6)
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    png = b"\x89PNG\r\n\x1a\n" + _png_chunk(b"IHDR", ihdr) + _png_chunk(b"IDAT", raw) + _png_chunk(b"IEND", b"")
    path.write_bytes(png)


def _paeth_predictor(a: int, b: int, c: int) -> int:
    p = a + b - c
    pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
    if pa <= pb and pa <= pc:
        return a
    return b if pb <= pc else c


def read_png_rgb(path: Path):
    """纯标准库读取 8-bit 非隔行 PNG 为 (width, height, rgb_bytes)，用于零依赖生成夜景压暗贴图。"""
    data = path.read_bytes()
    if len(data) < 33 or data[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError(f"Not a valid PNG file: {path}")
    off = 8
    w = h = depth = ctype = interlace = 0
    idat = bytearray()
    palette = b""
    while off + 8 <= len(data):
        ln = struct.unpack(">I", data[off:off + 4])[0]
        tp = data[off + 4:off + 8]
        chunk = data[off + 8:off + 8 + ln]
        if tp == b"IHDR":
            w, h, depth, ctype, _comp, _flt, interlace = struct.unpack(">IIBBBBB", chunk[:13])
        elif tp == b"PLTE":
            palette = chunk
        elif tp == b"IDAT":
            idat.extend(chunk)
        elif tp == b"IEND":
            break
        off += 12 + ln
    ch_map = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}
    if depth != 8 or interlace != 0 or ctype not in ch_map:
        raise ValueError(f"Unsupported PNG format (depth={depth}, ctype={ctype}, interlace={interlace})")
    if ctype == 3 and len(palette) < 3:
        raise ValueError(f"Indexed PNG missing PLTE palette: {path}")
    ch = ch_map[ctype]
    raw = zlib.decompress(bytes(idat))
    stride = w * ch
    recon = bytearray(stride * h)
    for y in range(h):
        flt = raw[y * (stride + 1)]
        src = y * (stride + 1) + 1
        dst = y * stride
        prev = (y - 1) * stride
        for i in range(stride):
            v = raw[src + i]
            left = recon[dst + i - ch] if i >= ch else 0
            up = recon[prev + i] if y > 0 else 0
            ul = recon[prev + i - ch] if (y > 0 and i >= ch) else 0
            if flt == 1:
                v = (v + left) & 0xFF
            elif flt == 2:
                v = (v + up) & 0xFF
            elif flt == 3:
                v = (v + ((left + up) >> 1)) & 0xFF
            elif flt == 4:
                v = (v + _paeth_predictor(left, up, ul)) & 0xFF
            recon[dst + i] = v
    if ctype == 2:
        return w, h, bytes(recon)
    rgb = bytearray(w * h * 3)
    if ctype == 3:
        max_idx = (len(palette) // 3) - 1
        for p in range(w * h):
            idx = min(max_idx, recon[p]) * 3
            d = p * 3
            rgb[d] = palette[idx]
            rgb[d + 1] = palette[idx + 1]
            rgb[d + 2] = palette[idx + 2]
    elif ch == 4:
        for p in range(w * h):
            s = p * 4
            d = p * 3
            rgb[d] = recon[s]
            rgb[d + 1] = recon[s + 1]
            rgb[d + 2] = recon[s + 2]
    elif ch == 2:
        for p in range(w * h):
            g = recon[p * 2]
            d = p * 3
            rgb[d] = g
            rgb[d + 1] = g
            rgb[d + 2] = g
    else:
        for p in range(w * h):
            g = recon[p]
            d = p * 3
            rgb[d] = g
            rgb[d + 1] = g
            rgb[d + 2] = g
    return w, h, bytes(rgb)


def create_tinted_png(src_path: str, dst_path: str, rgb_mul) -> str:
    """将 8-bit PNG 按 sRGB RGB 系数压暗/调色并直接落盘为新 PNG，供 glTF 2.0 直连导出（零 Mix 节点）。"""
    w, h, rgb = read_png_rgb(Path(src_path))
    mr, mg, mb = float(rgb_mul[0]), float(rgb_mul[1]), float(rgb_mul[2])
    if np is not None:
        arr = np.frombuffer(rgb, dtype=np.uint8).reshape((h, w, 3)).astype(np.float32)
        arr[..., 0] *= mr
        arr[..., 1] *= mg
        arr[..., 2] *= mb
        out_bytes = np.clip(arr, 0, 255).astype(np.uint8).tobytes()
    else:
        out_buf = bytearray(len(rgb))
        for i in range(0, len(rgb), 3):
            out_buf[i] = _clamp_u8(rgb[i] * mr)
            out_buf[i + 1] = _clamp_u8(rgb[i + 1] * mg)
            out_buf[i + 2] = _clamp_u8(rgb[i + 2] * mb)
        out_bytes = bytes(out_buf)
    dst = Path(dst_path)
    write_rgb_png(dst, w, h, out_bytes)
    return str(dst)


def _clamp_u8(v: float) -> int:
    if v <= 0:
        return 0
    if v >= 255:
        return 255
    return int(v)


def _tile_noise(u: float, v: float, fx: float, fy: float, phase: float = 0.0) -> float:
    return 0.5 + 0.5 * math.sin(2.0 * math.pi * (u * fx + phase)) * math.cos(2.0 * math.pi * (v * fy - phase * 0.7))


def _cell_hash(ix: int, iy: int, seed: int) -> float:
    n = (ix * 374761393 + iy * 668265263 + seed * 1442695041) & 0xFFFFFFFF
    n = ((n ^ (n >> 13)) * 1274126177) & 0xFFFFFFFF
    return ((n ^ (n >> 16)) & 0xFFFF) / 65535.0


def _generate_with_numpy(out_dir: Path, size: int) -> Dict[str, str]:
    u = np.linspace(0.0, 1.0, size, endpoint=False, dtype=np.float32)
    v = np.linspace(0.0, 1.0, size, endpoint=False, dtype=np.float32)
    U, V = np.meshgrid(u, v)

    def fbm_periodic(seed: int) -> "np.ndarray":
        acc = np.zeros_like(U)
        amp = 0.5
        for k, freq in enumerate((2, 4, 8, 16)):
            p1 = (seed * 0.37 + k * 1.13) % 1.0
            p2 = (seed * 0.71 + k * 0.67) % 1.0
            acc += amp * (0.5 + 0.5 * np.sin(2.0 * np.pi * (U * freq + p1)) * np.cos(2.0 * np.pi * (V * freq + p2)))
            amp *= 0.5
        return acc

    def save_arr(name: str, arr: "np.ndarray") -> str:
        clipped = np.clip(arr, 0, 255).astype(np.uint8)
        target = out_dir / name
        write_rgb_png(target, size, size, clipped.tobytes())
        return str(target)

    out: Dict[str, str] = {}
    n1 = fbm_periodic(7)
    n2 = fbm_periodic(19)

    # 1. 工业压型钢板立面 + 1:1 夜景高窗发光贴图
    rib = 0.5 + 0.5 * np.sin(2.0 * np.pi * U * 48.0)
    ind = np.zeros((size, size, 3), dtype=np.float32)
    ind[..., 0] = 202 + rib * 16 + n1 * 10
    ind[..., 1] = 208 + rib * 16 + n1 * 10
    ind[..., 2] = 216 + rib * 18 + n1 * 10
    # 蓝灰企业腰带 + 高窗带
    band_stripe = (V > 0.74) & (V < 0.80)
    ind[band_stripe] = np.array([46, 98, 164], dtype=np.float32)
    win_row = (V > 0.52) & (V < 0.66)
    win_col = ((U * 12.0) % 1.0 > 0.14) & ((U * 12.0) % 1.0 < 0.86)
    win_mask = win_row & win_col
    ind[win_mask] = np.array([44, 62, 82], dtype=np.float32)
    out["facade_industrial"] = save_arr("facade_industrial.png", ind)

    ind_emit = np.zeros((size, size, 3), dtype=np.float32)
    cell_u = np.floor(U * 12.0).astype(np.int32)
    lit_ind = (((cell_u * 29 + 11) % 7) != 0) & win_mask
    ind_emit[lit_ind] = np.array([255, 224, 166], dtype=np.float32)
    out["facade_industrial_emit"] = save_arr("facade_industrial_emit.png", ind_emit)

    # 2. 玻璃幕墙立面 + 1:1 夜景灯火贴图
    gx = (U * 16.0) % 1.0
    gy = (V * 8.0) % 1.0
    mullion = (gx < 0.08) | (gx > 0.92) | (gy < 0.14) | (gy > 0.88)
    spandrel = (gy >= 0.80) | (gy <= 0.18)
    glass = np.zeros((size, size, 3), dtype=np.float32)
    glass[..., 0] = 62 + n2 * 24
    glass[..., 1] = 104 + n2 * 30
    glass[..., 2] = 148 + n2 * 34
    glass[spandrel] = np.array([42, 60, 84], dtype=np.float32)
    glass[mullion] = np.array([156, 166, 178], dtype=np.float32)
    out["facade_glass"] = save_arr("facade_glass.png", glass)

    glass_emit = np.zeros((size, size, 3), dtype=np.float32)
    cu = np.floor(U * 16.0).astype(np.int32)
    cv = np.floor(V * 8.0).astype(np.int32)
    hval = ((cu * 73 + cv * 151 + 17) % 11)
    pane = (~mullion) & (~spandrel)
    warm = pane & (hval < 5)
    cool = pane & (hval >= 5) & (hval < 7)
    glass_emit[warm] = np.array([255, 214, 148], dtype=np.float32)
    glass_emit[cool] = np.array([196, 224, 255], dtype=np.float32)
    out["facade_glass_emit"] = save_arr("facade_glass_emit.png", glass_emit)

    # 3. 标准住宅/公建立面 + 1:1 夜景灯火贴图
    rx = (U * 10.0) % 1.0
    ry = (V * 6.0) % 1.0
    rwin = (rx > 0.22) & (rx < 0.78) & (ry > 0.24) & (ry < 0.76)
    res = np.zeros((size, size, 3), dtype=np.float32)
    res[..., 0] = 216 + n1 * 14
    res[..., 1] = 208 + n1 * 14
    res[..., 2] = 196 + n1 * 12
    res[rwin] = np.array([56, 70, 88], dtype=np.float32)
    out["facade_residential"] = save_arr("facade_residential.png", res)

    res_emit = np.zeros((size, size, 3), dtype=np.float32)
    rcu = np.floor(U * 10.0).astype(np.int32)
    rcv = np.floor(V * 6.0).astype(np.int32)
    rlit = rwin & (((rcu * 41 + rcv * 97 + 5) % 10) < 4)
    res_emit[rlit] = np.array([255, 206, 134], dtype=np.float32)
    out["facade_residential_emit"] = save_arr("facade_residential_emit.png", res_emit)

    # 4. 瓦楞金属屋面
    seam = 0.5 + 0.5 * np.sin(2.0 * np.pi * U * 36.0)
    roof = np.zeros((size, size, 3), dtype=np.float32)
    roof[..., 0] = 152 + seam * 22 + n1 * 12
    roof[..., 1] = 164 + seam * 22 + n1 * 12
    roof[..., 2] = 178 + seam * 24 + n1 * 12
    out["roof_metal"] = save_arr("roof_metal.png", roof)

    # 5. 晶硅太阳能光伏板阵列贴图
    su = (U * 12.0) % 1.0
    sv = (V * 6.0) % 1.0
    sgrid = (su < 0.04) | (sv < 0.05)
    solar = np.zeros((size, size, 3), dtype=np.float32)
    solar[..., 0] = 18 + n2 * 12
    solar[..., 1] = 36 + n2 * 16
    solar[..., 2] = 74 + n2 * 26
    solar[sgrid] = np.array([180, 194, 210], dtype=np.float32)
    out["solar_panel"] = save_arr("solar_panel.png", solar)

    # 6. 沥青道路铺装
    road = np.zeros((size, size, 3), dtype=np.float32)
    road[..., 0] = 68 + n1 * 16 + n2 * 8
    road[..., 1] = 72 + n1 * 16 + n2 * 8
    road[..., 2] = 78 + n1 * 16 + n2 * 8
    center_dash = (np.abs(V - 0.5) < 0.025) & (((U * 4.0) % 1.0) < 0.55)
    edge_line = (V < 0.05) | (V > 0.95)
    road[center_dash] = np.array([228, 192, 74], dtype=np.float32)
    road[edge_line] = np.array([224, 228, 232], dtype=np.float32)
    out["road_asphalt"] = save_arr("road_asphalt.png", road)
    out["road_asphalt_night"] = save_arr(
        "road_asphalt_night.png",
        road * np.array([0.60, 0.64, 0.70], dtype=np.float32),
    )

    # 7. 无缝水波底色图片贴图（严格遵守 Pitfall #4，保证导出 GLB 水体直连图片贴图不发白）
    wave = 0.5 + 0.5 * np.sin(2.0 * np.pi * (U * 6.0 + V * 2.0 + n1 * 0.6))
    water = np.zeros((size, size, 3), dtype=np.float32)
    water[..., 0] = 28 + wave * 12 + n2 * 10
    water[..., 1] = 74 + wave * 18 + n2 * 12
    water[..., 2] = 96 + wave * 20 + n2 * 14
    out["water_canal"] = save_arr("water_canal.png", water)
    out["water_canal_night"] = save_arr(
        "water_canal_night.png",
        water * np.array([0.52, 0.60, 0.72], dtype=np.float32),
    )

    # 8. 无卫星图时的地表参考纹理（含夜景压暗直连版本）
    ggrid = (((U * 8.0) % 1.0) < 0.015) | (((V * 8.0) % 1.0) < 0.015)
    ground = np.zeros((size, size, 3), dtype=np.float32)
    ground[..., 0] = 114 + n1 * 18
    ground[..., 1] = 126 + n1 * 20
    ground[..., 2] = 112 + n1 * 16
    ground[ggrid] = np.array([96, 108, 100], dtype=np.float32)
    out["ground_fallback"] = save_arr("ground_fallback.png", ground)
    out["ground_fallback_night"] = save_arr(
        "ground_fallback_night.png",
        ground * np.array([0.58, 0.62, 0.72], dtype=np.float32),
    )
    return out


def _generate_pure_python(out_dir: Path, size: int) -> Dict[str, str]:
    """纯 Python 无 numpy 回退生成（默认 256px 极速生成，确保任何环境零失败）。"""
    sz = min(size, 256)

    def make_tex(filename: str, fn) -> str:
        buf = bytearray(sz * sz * 3)
        idx = 0
        for y in range(sz):
            v = y / sz
            for x in range(sz):
                u = x / sz
                r, g, b = fn(u, v)
                buf[idx] = _clamp_u8(r)
                buf[idx + 1] = _clamp_u8(g)
                buf[idx + 2] = _clamp_u8(b)
                idx += 3
        target = out_dir / filename
        write_rgb_png(target, sz, sz, bytes(buf))
        return str(target)

    out: Dict[str, str] = {}

    def ind_fn(u, v):
        if 0.74 < v < 0.80:
            return (46, 98, 164)
        if 0.52 < v < 0.66 and 0.14 < ((u * 12.0) % 1.0) < 0.86:
            return (44, 62, 82)
        rib = 8.0 * math.sin(2.0 * math.pi * u * 48.0)
        return (210 + rib, 216 + rib, 224 + rib)

    def ind_emit_fn(u, v):
        if 0.52 < v < 0.66 and 0.14 < ((u * 12.0) % 1.0) < 0.86:
            cu = int(u * 12.0)
            if (cu * 29 + 11) % 7 != 0:
                return (255, 224, 166)
        return (0, 0, 0)

    def glass_fn(u, v):
        gx, gy = (u * 16.0) % 1.0, (v * 8.0) % 1.0
        if gx < 0.08 or gx > 0.92 or gy < 0.14 or gy > 0.88:
            return (156, 166, 178)
        if gy >= 0.80 or gy <= 0.18:
            return (42, 60, 84)
        n = _tile_noise(u, v, 4.0, 4.0, 0.2)
        return (62 + n * 24, 104 + n * 30, 148 + n * 34)

    def glass_emit_fn(u, v):
        gx, gy = (u * 16.0) % 1.0, (v * 8.0) % 1.0
        if gx < 0.08 or gx > 0.92 or gy <= 0.18 or gy >= 0.80:
            return (0, 0, 0)
        h = (int(u * 16.0) * 73 + int(v * 8.0) * 151 + 17) % 11
        if h < 5:
            return (255, 214, 148)
        if h < 7:
            return (196, 224, 255)
        return (0, 0, 0)

    def res_fn(u, v):
        rx, ry = (u * 10.0) % 1.0, (v * 6.0) % 1.0
        if 0.22 < rx < 0.78 and 0.24 < ry < 0.76:
            return (56, 70, 88)
        n = _tile_noise(u, v, 4.0, 4.0, 0.5)
        return (216 + n * 14, 208 + n * 14, 196 + n * 12)

    def res_emit_fn(u, v):
        rx, ry = (u * 10.0) % 1.0, (v * 6.0) % 1.0
        if 0.22 < rx < 0.78 and 0.24 < ry < 0.76:
            if (int(u * 10.0) * 41 + int(v * 6.0) * 97 + 5) % 10 < 4:
                return (255, 206, 134)
        return (0, 0, 0)

    def roof_fn(u, v):
        seam = 0.5 + 0.5 * math.sin(2.0 * math.pi * u * 36.0)
        return (156 + seam * 22, 168 + seam * 22, 182 + seam * 24)

    def solar_fn(u, v):
        if ((u * 12.0) % 1.0) < 0.04 or ((v * 6.0) % 1.0) < 0.05:
            return (180, 194, 210)
        n = _tile_noise(u, v, 6.0, 6.0, 0.3)
        return (18 + n * 12, 36 + n * 16, 74 + n * 26)

    def road_fn(u, v):
        if v < 0.05 or v > 0.95:
            return (224, 228, 232)
        if abs(v - 0.5) < 0.025 and ((u * 4.0) % 1.0) < 0.55:
            return (228, 192, 74)
        n = _tile_noise(u, v, 8.0, 8.0, 0.1)
        return (70 + n * 16, 74 + n * 16, 80 + n * 16)

    def water_fn(u, v):
        w = 0.5 + 0.5 * math.sin(2.0 * math.pi * (u * 6.0 + v * 2.0))
        n = _tile_noise(u, v, 4.0, 4.0, 0.4)
        return (28 + w * 12 + n * 10, 74 + w * 18 + n * 12, 96 + w * 20 + n * 14)

    def ground_fn(u, v):
        if ((u * 8.0) % 1.0) < 0.015 or ((v * 8.0) % 1.0) < 0.015:
            return (96, 108, 100)
        n = _tile_noise(u, v, 4.0, 4.0, 0.6)
        return (114 + n * 18, 126 + n * 20, 112 + n * 16)

    out["facade_industrial"] = make_tex("facade_industrial.png", ind_fn)
    out["facade_industrial_emit"] = make_tex("facade_industrial_emit.png", ind_emit_fn)
    out["facade_glass"] = make_tex("facade_glass.png", glass_fn)
    out["facade_glass_emit"] = make_tex("facade_glass_emit.png", glass_emit_fn)
    out["facade_residential"] = make_tex("facade_residential.png", res_fn)
    out["facade_residential_emit"] = make_tex("facade_residential_emit.png", res_emit_fn)
    out["roof_metal"] = make_tex("roof_metal.png", roof_fn)
    out["solar_panel"] = make_tex("solar_panel.png", solar_fn)
    out["road_asphalt"] = make_tex("road_asphalt.png", road_fn)
    out["road_asphalt_night"] = make_tex(
        "road_asphalt_night.png",
        lambda u, v: (lambda c: (c[0] * 0.60, c[1] * 0.64, c[2] * 0.70))(road_fn(u, v)),
    )
    out["water_canal"] = make_tex("water_canal.png", water_fn)
    out["water_canal_night"] = make_tex(
        "water_canal_night.png",
        lambda u, v: (lambda c: (c[0] * 0.52, c[1] * 0.60, c[2] * 0.72))(water_fn(u, v)),
    )
    out["ground_fallback"] = make_tex("ground_fallback.png", ground_fn)
    out["ground_fallback_night"] = make_tex(
        "ground_fallback_night.png",
        lambda u, v: (lambda c: (c[0] * 0.58, c[1] * 0.62, c[2] * 0.72))(ground_fn(u, v)),
    )
    return out


def generate_all_textures(out_dir: str, size: int = 512) -> Dict[str, str]:
    target = Path(out_dir)
    target.mkdir(parents=True, exist_ok=True)
    if np is not None:
        return _generate_with_numpy(target, size)
    return _generate_pure_python(target, size)


if __name__ == "__main__":
    dest = sys.argv[1] if len(sys.argv) >= 2 else str(Path(__file__).resolve().parent / "tex")
    sz = int(sys.argv[2]) if len(sys.argv) >= 3 else 512
    generated = generate_all_textures(dest, sz)
    print(f"Generated {len(generated)} seamless textures in {dest}")
