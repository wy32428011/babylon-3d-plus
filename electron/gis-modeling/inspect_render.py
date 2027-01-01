# -*- coding: utf-8 -*-
"""
inspect_render.py — 通用渲染图像素统计、ASCII 亮度速览与 top_ortho.png 正射零位移相关系数校核工具。

用法：
  1. 正射零位移校核（验证 dx=0, dy=0 最佳相关）：
     python -I -X utf8 inspect_render.py ortho <renders/top_ortho.png> [blender/tex/ground_base_z19.json] [--json]
  2. 单张渲染图亮度分位数与 ASCII 预览：
     python -I -X utf8 inspect_render.py <renders/view.png> [cols rows]
"""
import json
import math
import struct
import sys
import zlib
from pathlib import Path

try:
    import numpy as np
    from PIL import Image
    HAS_PIL_NUMPY = True
except Exception:
    np = None
    Image = None
    HAS_PIL_NUMPY = False

CH = " .:-=+*#%@"


def _paeth(a: int, b: int, c: int) -> int:
    p = a + b - c
    pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
    if pa <= pb and pa <= pc:
        return a
    return b if pb <= pc else c


def _decode_png_luma_pure(path: Path):
    """纯标准库 8-bit 非隔行 PNG 亮度解码回退（缺少 Pillow/numpy 时仍可完成正射零位移校核）。"""
    data = path.read_bytes()
    if len(data) < 33 or data[:8] != b"\x89PNG\r\n\x1a\n":
        raise RuntimeError(f"缺少 Pillow/numpy 且输入不是标准 PNG：{path}")
    off = 8
    w = h = depth = ctype = interlace = 0
    idat = bytearray()
    while off + 8 <= len(data):
        ln = struct.unpack(">I", data[off:off + 4])[0]
        tp = data[off + 4:off + 8]
        chunk = data[off + 8:off + 8 + ln]
        if tp == b"IHDR":
            w, h, depth, ctype, _comp, _flt, interlace = struct.unpack(">IIBBBBB", chunk[:13])
        elif tp == b"IDAT":
            idat.extend(chunk)
        elif tp == b"IEND":
            break
        off += 12 + ln
    ch_map = {0: 1, 2: 3, 4: 2, 6: 4}
    if depth != 8 or interlace != 0 or ctype not in ch_map:
        raise RuntimeError(f"纯标准库解码暂不支持该 PNG 格式 (depth={depth}, ctype={ctype}, interlace={interlace})")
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
                v = (v + _paeth(left, up, ul)) & 0xFF
            recon[dst + i] = v
    luma = [0.0] * (w * h)
    for p in range(w * h):
        if ch >= 3:
            s = p * ch
            luma[p] = 0.299 * recon[s] + 0.587 * recon[s + 1] + 0.114 * recon[s + 2]
        else:
            luma[p] = float(recon[p * ch])
    return w, h, luma


def _resample_luma_pure(w: int, h: int, luma, out_w: int, out_h: int):
    out = [0.0] * (out_w * out_h)
    sx = w / float(out_w)
    sy = h / float(out_h)
    for y in range(out_h):
        y0 = int(y * sy)
        y1 = max(y0 + 1, min(h, int(math.ceil((y + 1) * sy))))
        for x in range(out_w):
            x0 = int(x * sx)
            x1 = max(x0 + 1, min(w, int(math.ceil((x + 1) * sx))))
            s = 0.0
            c = 0
            for yy in range(y0, y1):
                base = yy * w
                for xx in range(x0, x1):
                    s += luma[base + xx]
                    c += 1
            out[y * out_w + x] = s / c if c else 0.0
    return out


def _corr_pure(lr, lg, w: int, h: int, m: int, dx: int, dy: int) -> float:
    n = 0
    sa = sb = saa = sbb = sab = 0.0
    for y in range(m, h - m):
        ra = (y + dy) * w
        rb = y * w
        for x in range(m, w - m):
            a = lr[ra + x + dx]
            b = lg[rb + x]
            sa += a
            sb += b
            saa += a * a
            sbb += b * b
            sab += a * b
            n += 1
    if n <= 1:
        return 0.0
    ma, mb = sa / n, sb / n
    va = max(0.0, saa / n - ma * ma)
    vb = max(0.0, sbb / n - mb * mb)
    den = math.sqrt(va * vb)
    return (sab / n - ma * mb) / den if den > 1e-8 else 0.0


def ascii_img(path: str, cols: int = 100, rows: int = 42):
    if HAS_PIL_NUMPY:
        im = Image.open(path).convert("RGB")
        W, H = im.size
        a = np.asarray(im, dtype=np.float32)
        L = 0.299 * a[..., 0] + 0.587 * a[..., 1] + 0.114 * a[..., 2]
        print(
            f"{Path(path).name}  {W}x{H}  lum mean={L.mean():.1f} p50={np.percentile(L, 50):.1f} "
            f"p95={np.percentile(L, 95):.1f}  rgb mean={a.reshape(-1, 3).mean(0).round(1)}"
        )
        s = np.asarray(im.resize((cols, rows), Image.BOX), dtype=np.float32)
        l = 0.299 * s[..., 0] + 0.587 * s[..., 1] + 0.114 * s[..., 2]
        for r in l:
            print("|" + "".join(CH[min(9, int(v / 256.0 * 10))] for v in r) + "|")
        return

    W, H, luma = _decode_png_luma_pure(Path(path))
    mean_v = sum(luma) / max(1, len(luma))
    print(f"{Path(path).name}  {W}x{H}  lum mean={mean_v:.1f} (pure-python fallback)")
    grid = _resample_luma_pure(W, H, luma, cols, rows)
    for y in range(rows):
        row = grid[y * cols:(y + 1) * cols]
        print("|" + "".join(CH[min(9, int(v / 256.0 * 10))] for v in row) + "|")


def ortho_check(render_path: str, meta_json_path: str = None, emit_json: bool = False):
    rp = Path(render_path).resolve()
    if meta_json_path:
        mp = Path(meta_json_path).resolve()
    else:
        mp = rp.parent.parent / "blender" / "tex" / "ground_base_z19.json"
    meta = json.loads(mp.read_text(encoding="utf-8"))
    ref_path = mp.parent / meta["image_file"] if meta.get("image_file") else mp.with_suffix(".jpg")
    if not ref_path.exists():
        ref_path = mp.with_suffix(".png")

    x0, x1, y0, y1 = meta["x0"], meta["x1"], meta["y0"], meta["y1"]
    W_m, H_m = max(1.0, x1 - x0), max(1.0, y1 - y0)

    if HAS_PIL_NUMPY:
        grid_w = 920
        grid_h = max(64, int(round(grid_w * H_m / W_m)))
        R = np.asarray(Image.open(rp).convert("RGB").resize((grid_w, grid_h), Image.BOX), dtype=np.float32)
        G = np.asarray(Image.open(ref_path).convert("RGB").resize((grid_w, grid_h), Image.BOX), dtype=np.float32)
        Lr = 0.299 * R[..., 0] + 0.587 * R[..., 1] + 0.114 * R[..., 2]
        Lg = 0.299 * G[..., 0] + 0.587 * G[..., 1] + 0.114 * G[..., 2]

        m = 10
        best = None
        for dy in range(-6, 7):
            for dx in range(-6, 7):
                a = Lr[m + dy:grid_h - m + dy, m + dx:grid_w - m + dx]
                b = Lg[m:grid_h - m, m:grid_w - m]
                c = float(np.corrcoef(a.ravel(), b.ravel())[0, 1])
                if best is None or c > best[0]:
                    best = (c, dx, dy)
        c0 = float(np.corrcoef(Lr.ravel(), Lg.ravel())[0, 1])
        diff = np.abs(Lr - Lg)
        mean_abs_diff = float(diff.mean())
        hh, hw = grid_h // 2, grid_w // 2
        quads = {}
        for nm, (v0, v1, u0, u1) in dict(
            NW=(0, hh, 0, hw), NE=(0, hh, hw, grid_w), SW=(hh, grid_h, 0, hw), SE=(hh, grid_h, hw, grid_w)
        ).items():
            quads[nm] = {
                "renderMean": round(float(Lr[v0:v1, u0:u1].mean()), 2),
                "refMean": round(float(Lg[v0:v1, u0:u1].mean()), 2),
            }
    else:
        grid_w = 240
        grid_h = max(64, int(round(grid_w * H_m / W_m)))
        rw, rh, rl = _decode_png_luma_pure(rp)
        gw, gh, gl = _decode_png_luma_pure(ref_path)
        lr = _resample_luma_pure(rw, rh, rl, grid_w, grid_h)
        lg = _resample_luma_pure(gw, gh, gl, grid_w, grid_h)
        m = 10
        best = None
        for dy in range(-6, 7):
            for dx in range(-6, 7):
                c = _corr_pure(lr, lg, grid_w, grid_h, m, dx, dy)
                if best is None or c > best[0]:
                    best = (c, dx, dy)
        c0 = _corr_pure(lr, lg, grid_w, grid_h, m, 0, 0)
        mean_abs_diff = sum(abs(a - b) for a, b in zip(lr, lg)) / max(1, len(lr))
        hh, hw = grid_h // 2, grid_w // 2
        quads = {}
        for nm, (v0, v1, u0, u1) in dict(
            NW=(0, hh, 0, hw), NE=(0, hh, hw, grid_w), SW=(hh, grid_h, 0, hw), SE=(hh, grid_h, hw, grid_w)
        ).items():
            rs = gs = 0.0
            cnt = 0
            for y in range(v0, v1):
                base = y * grid_w
                for x in range(u0, u1):
                    rs += lr[base + x]
                    gs += lg[base + x]
                    cnt += 1
            quads[nm] = {
                "renderMean": round(rs / max(1, cnt), 2),
                "refMean": round(gs / max(1, cnt), 2),
            }

    result = {
        "checked": True,
        "passed": best[1] == 0 and best[2] == 0,
        "renderPath": str(rp),
        "referencePath": str(ref_path),
        "zeroShiftCorr": round(c0, 4),
        "bestCorr": round(best[0], 4),
        "bestDxPx": int(best[1]),
        "bestDyPx": int(best[2]),
        "metersPerPx": round(W_m / grid_w, 4),
        "meanAbsLumDiff": round(mean_abs_diff, 2),
        "quadrants": quads,
    }
    if emit_json:
        print(json.dumps(result, ensure_ascii=False))
        return

    print(
        f"zero-shift corr={c0:.4f} ; best corr={best[0]:.4f} at shift dx={best[1]} dy={best[2]} px "
        f"(1 px = {W_m / grid_w:.3f} m)"
    )
    print(f"mean |lum diff|={mean_abs_diff:.1f}")
    for nm, q in quads.items():
        print(f"  {nm}: render={q['renderMean']:.1f}  ref={q['refMean']:.1f}")


if __name__ == "__main__":
    raw_args = sys.argv[1:]
    emit_json = "--json" in raw_args
    args = [a for a in raw_args if a != "--json"]
    if len(args) >= 2 and args[0] == "ortho":
        ortho_check(args[1], args[2] if len(args) >= 3 else None, emit_json=emit_json)
    else:
        cols = int(args[1]) if len(args) > 1 else 100
        rows = int(args[2]) if len(args) > 2 else 42
        ascii_img(args[0], cols, rows)
