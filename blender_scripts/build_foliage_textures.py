import math
import os
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

OUT_DIR = r"c:\Users\adith\OneDrive\Desktop\mayur\3D works\Car\lib\textures\generated"
S = 1024   # supersampled canvas
OUT = 512  # final crisp output size


def lerp_rgb(c0, c1, t):
    t = max(0.0, min(1.0, t))
    return (
        int(round(c0[0] + (c1[0] - c0[0]) * t)),
        int(round(c0[1] + (c1[1] - c0[1]) * t)),
        int(round(c0[2] + (c1[2] - c0[2]) * t)),
    )


def dilate_rgb_over_zero_alpha(rgba_arr, passes=6, alpha_thresh=48):
    """Fills alpha<=alpha_thresh RGB pixels with dilated nearby foliage RGB (eliminates halo fringes)."""
    out = rgba_arr.copy()
    rgb = out[:, :, :3].astype(np.float32)
    mask = out[:, :, 3] > alpha_thresh

    for _ in range(passes):
        if mask.all():
            break
        acc = np.zeros_like(rgb)
        cnt = np.zeros((rgb.shape[0], rgb.shape[1], 1), dtype=np.float32)
        for dy, dx in [(-1, 0), (1, 0), (0, -1), (0, 1), (-1, -1), (-1, 1), (1, -1), (1, 1)]:
            sm = np.roll(np.roll(mask, dy, axis=0), dx, axis=1)
            sv = np.roll(np.roll(rgb, dy, axis=0), dx, axis=1)
            acc += sv * sm[:, :, None]
            cnt += sm[:, :, None]
        fill = (~mask) & (cnt[:, :, 0] > 0)
        rgb[fill] = acc[fill] / cnt[fill]
        mask = mask | fill

    out[:, :, :3] = np.clip(rgb, 0, 255).astype(np.uint8)
    return out


def finalize_sprite(rgb_img, alpha_img, out_path):
    rgb_sm = rgb_img.resize((OUT, OUT), Image.Resampling.LANCZOS)
    alp_sm = alpha_img.resize((OUT, OUT), Image.Resampling.LANCZOS)
    arr = np.zeros((OUT, OUT, 4), dtype=np.uint8)
    arr[:, :, :3] = np.array(rgb_sm, dtype=np.uint8)
    a = np.array(alp_sm, dtype=np.float32)
    # Crisp edge contrast around alphaTest=0.44 while keeping anti-aliased tip falloff
    a = np.clip((a - 110.0) * 1.35 + 110.0, 0.0, 255.0)
    arr[:, :, 3] = a.astype(np.uint8)
    arr = dilate_rgb_over_zero_alpha(arr, passes=8, alpha_thresh=40)
    cov = float((arr[:, :, 3] >= 113).mean() * 100.0)
    Image.fromarray(arr, mode='RGBA').save(out_path, optimize=True)
    print(f"Saved {os.path.basename(out_path)}: {OUT}x{OUT} RGBA, opaque coverage (>=0.44) = {cov:.2f}%")
    return cov


def draw_twig_branch(d_rgb, d_alp, pts, w0, w1, col_dark=(44, 30, 20), col_hi=(76, 54, 34)):
    n = len(pts) - 1
    for i in range(n):
        t0, t1 = i / max(1, n), (i + 1) / max(1, n)
        w = max(2, int(round(w0 + (w1 - w0) * (t0 + t1) * 0.5)))
        p0, p1 = pts[i], pts[i + 1]
        d_rgb.line([p0, p1], fill=lerp_rgb(col_dark, col_hi, t0), width=w)
        d_alp.line([p0, p1], fill=255, width=w)
        # Highlight edge
        d_rgb.line([(p0[0] - 1, p0[1] - 1), (p1[0] - 1, p1[1] - 1)], fill=col_hi, width=max(1, w // 3))


def build_pine_cluster():
    rng = np.random.default_rng(1401)
    rgb = Image.new("RGB", (S, S), (22, 44, 21))
    alp = Image.new("L", (S, S), 0)
    dr = ImageDraw.Draw(rgb)
    da = ImageDraw.Draw(alp)

    # Central woody Pinus pinea stem & 12 evenly spaced radiating twigs (NO floating islands!)
    cx, cy = S * 0.50, S * 0.50
    twigs = []
    for idx in range(12):
        ang = (2.0 * math.pi * idx) / 12.0 + 0.12 * math.sin(idx * 2.1)
        length = S * (0.41 + 0.04 * math.sin(idx * 1.7))
        bx = cx + math.cos(ang) * (S * 0.05)
        by = cy + math.sin(ang) * (S * 0.05)
        mx = cx + math.cos(ang + 0.10 * math.sin(idx)) * (length * 0.54)
        my = cy + math.sin(ang + 0.10 * math.sin(idx)) * (length * 0.54)
        ex = cx + math.cos(ang) * length
        ey = cy + math.sin(ang) * length
        twigs.append([(cx, cy), (bx, by), (mx, my), (ex, ey)])

    # Layer 0: Dense dark evergreen pine core bed (eliminates center pinholes, hits ~68-72% coverage!)
    # Layer 1: Mid-tone fascicle body
    # Layer 2: Sunlit upper/outer tip needle fascicles
    for layer in range(3):
        n_tufts = [480, 380, 260][layer]
        for k in range(n_tufts):
            tw = twigs[int(rng.integers(0, len(twigs)))]
            t = float(rng.uniform(0.02, 0.98)) if layer < 2 else float(rng.uniform(0.20, 1.0))
            ax = tw[0][0] * (1 - t) ** 2 + 2 * tw[1][0] * t * (1 - t) + tw[3][0] * t * t
            ay = tw[0][1] * (1 - t) ** 2 + 2 * tw[1][1] * t * (1 - t) + tw[3][1] * t * t
            ax += float(rng.normal(0, S * (0.068 if layer == 0 else 0.048)))
            ay += float(rng.normal(0, S * (0.068 if layer == 0 else 0.048)))

            # Soft outer circular envelope clamp so zero isolated outer fans break off
            dx, dy = ax - cx, ay - cy
            d_rad = math.hypot(dx, dy)
            max_r = S * 0.425
            if d_rad > max_r:
                ax = cx + dx * (max_r / d_rad)
                ay = cy + dy * (max_r / d_rad)

            base_dir = math.atan2(ay - cy, ax - cx)
            light_t = max(0.0, min(1.0, (1.0 - ay / S) * 0.60 + layer * 0.28 + float(rng.uniform(-0.08, 0.14))))
            col_root = lerp_rgb((15, 34, 15), (32, 65, 26), layer / 2.0)
            col_tip = lerp_rgb((34, 66, 28), (86, 134, 55), light_t)

            n_needles = 18 if layer == 0 else (14 + layer)
            fan_spread = 2.85 if layer == 0 else (1.95 - layer * 0.2)
            n_len_base = S * (0.112 - layer * 0.012)
            for ni in range(n_needles):
                rel = (ni / max(1, n_needles - 1)) - 0.5
                ang = base_dir + rel * fan_spread + float(rng.uniform(-0.08, 0.08))
                n_len = n_len_base * float(rng.uniform(0.82, 1.12))
                nx = max(S * 0.015, min(S * 0.985, ax + math.cos(ang) * n_len))
                ny = max(S * 0.015, min(S * 0.985, ay + math.sin(ang) * n_len))
                px, py = -math.sin(ang), math.cos(ang)
                bw = 6.2 if layer == 0 else (4.2 - layer * 0.4)
                pts = [
                    (ax - px * bw, ay - py * bw),
                    (ax + px * bw, ay + py * bw),
                    (nx + px * 0.8, ny + py * 0.8),
                    (nx - px * 0.8, ny - py * 0.8),
                ]
                midx = (ax + nx) * 0.5
                midy = (ay + ny) * 0.5
                dr.polygon([(ax - px * bw, ay - py * bw), (ax + px * bw, ay + py * bw), (midx + px * 2.6, midy + py * 2.6), (midx - px * 2.6, midy - py * 2.6)], fill=col_root)
                dr.polygon(pts, fill=lerp_rgb(col_root, col_tip, 0.70 + 0.30 * abs(rel)))
                da.polygon(pts, fill=255)

        if layer == 0:
            for tw in twigs:
                draw_twig_branch(dr, da, tw, 13, 4)

    finalize_sprite(rgb, alp, os.path.join(OUT_DIR, "pine_cluster_diff.png"))


def draw_oak_leaf(dr, da, cx, cy, angle, length, width, col_base, col_tip, col_vein):
    """Draws an authentic smooth-lobed Quercus oak leaf with central midrib and lateral veins."""
    ca, sa = math.cos(angle), math.sin(angle)
    tx, ty = ca, sa
    nx, ny = -sa, ca

    def to_pt(u, v):
        return (cx + tx * (u * length) + nx * (v * width), cy + ty * (u * length) + ny * (v * width))

    # Smooth rounded 5-lobe Quercus robur leaf contour (computed continuously, zero sharp zigzags!)
    right_pts = []
    steps = 28
    for i in range(steps + 1):
        u = i / steps
        # Overall obovate leaf envelope peaking around u=0.62, plus 4 rounded sinusoidal oak lobes
        env = math.sin(math.pi * (u ** 0.72)) * (0.45 + 0.55 * math.sin(math.pi * u))
        lobes = 0.65 + 0.35 * math.cos(u * math.pi * 7.0 - 0.8)
        v = max(0.02 if u < 0.98 else 0.0, env * (0.68 + 0.32 * lobes))
        if u < 0.06:
            v = 0.06
        right_pts.append(to_pt(u, v))
    left_pts = []
    for i in range(steps - 1, -1, -1):
        u = i / steps
        env = math.sin(math.pi * (u ** 0.72)) * (0.45 + 0.55 * math.sin(math.pi * u))
        lobes = 0.65 + 0.35 * math.cos(u * math.pi * 7.0 - 0.8)
        v = max(0.02 if u < 0.98 else 0.0, env * (0.68 + 0.32 * lobes))
        if u < 0.06:
            v = 0.06
        left_pts.append(to_pt(u, -v))
    poly = right_pts + left_pts

    dr.polygon(poly, fill=col_base)
    da.polygon(poly, fill=255)

    # Upper sunlit blade half + tip gradient for 3D leaf fold
    half_poly = right_pts + [to_pt(0.0, 0.0)]
    dr.polygon(half_poly, fill=lerp_rgb(col_base, col_tip, 0.65))

    # Crisp midrib & subtle lateral veins
    dr.line([to_pt(-0.04, 0.0), to_pt(0.92, 0.0)], fill=col_vein, width=3)
    for lu, lv in [(0.28, 0.42), (0.50, 0.70), (0.72, 0.66)]:
        dr.line([to_pt(lu - 0.06, 0.0), to_pt(lu, lv)], fill=col_vein, width=2)
        dr.line([to_pt(lu - 0.06, 0.0), to_pt(lu, -lv)], fill=col_vein, width=2)


def build_oak_cluster():
    rng = np.random.default_rng(1402)
    rgb = Image.new("RGB", (S, S), (25, 50, 22))
    alp = Image.new("L", (S, S), 0)
    dr = ImageDraw.Draw(rgb)
    da = ImageDraw.Draw(alp)

    cx, cy = S * 0.50, S * 0.50
    twigs = [
        [(S * 0.50, S * 0.92), (S * 0.50, S * 0.64), (S * 0.49, S * 0.38), (S * 0.50, S * 0.10)],
        [(S * 0.50, S * 0.68), (S * 0.32, S * 0.56), (S * 0.16, S * 0.42)],
        [(S * 0.50, S * 0.66), (S * 0.68, S * 0.54), (S * 0.84, S * 0.40)],
        [(S * 0.49, S * 0.46), (S * 0.31, S * 0.30), (S * 0.18, S * 0.17)],
        [(S * 0.49, S * 0.44), (S * 0.68, S * 0.29), (S * 0.82, S * 0.16)],
        [(S * 0.50, S * 0.78), (S * 0.27, S * 0.73), (S * 0.14, S * 0.64)],
        [(S * 0.50, S * 0.77), (S * 0.73, S * 0.72), (S * 0.86, S * 0.62)],
        [(S * 0.49, S * 0.52), (S * 0.37, S * 0.44), (S * 0.26, S * 0.46)],
        [(S * 0.49, S * 0.52), (S * 0.62, S * 0.43), (S * 0.74, S * 0.45)],
    ]

    # Dense layered Quercus leaves anchored strictly to twigs + inner crown (~225 leaves -> ~70% crisp coverage!)
    for layer in range(3):
        n_leaves = [90, 74, 58][layer]
        for k in range(n_leaves):
            if k < int(n_leaves * 0.58):
                tw = twigs[int(rng.integers(0, len(twigs)))]
                seg = int(rng.integers(0, len(tw) - 1))
                t = float(rng.uniform(0.05, 0.95))
                p0, p1 = tw[seg], tw[seg + 1]
                px = p0[0] + (p1[0] - p0[0]) * t + float(rng.normal(0, S * 0.032))
                py = p0[1] + (p1[1] - p0[1]) * t + float(rng.normal(0, S * 0.032))
                ang = math.atan2(py - cy * 1.06, px - cx) + float(rng.uniform(-0.75, 0.75))
            elif k < int(n_leaves * 0.84):
                rad = math.sqrt(float(rng.uniform(0.0, 0.85))) * S * 0.25
                th = float(rng.uniform(0, 2 * math.pi))
                px = cx + math.cos(th) * rad * 1.08
                py = cy + math.sin(th) * rad * 1.02
                ang = math.atan2(py - cy * 1.06, px - cx) + float(rng.uniform(-0.75, 0.75))
            else:
                # Place leaf mid-blades directly over the center twig junction
                th = float(rng.uniform(0, 2 * math.pi))
                tx = cx + float(rng.uniform(-S * 0.06, S * 0.06))
                ty = cy + float(rng.uniform(-S * 0.06, S * 0.06))
                px = tx - math.cos(th) * S * 0.09
                py = ty - math.sin(th) * S * 0.09
                ang = th

            px = max(S * 0.14, min(S * 0.86, px))
            py = max(S * 0.14, min(S * 0.86, py))
            length = S * float(rng.uniform(0.155, 0.215)) * (1.06 - layer * 0.06)
            width = length * float(rng.uniform(0.36, 0.46))

            shade = max(0.0, min(1.0, (1.0 - py / S) * 0.55 + layer * 0.25 + float(rng.uniform(-0.08, 0.14))))
            col_b = lerp_rgb((22, 48, 19), (52, 90, 36), shade)
            col_t = lerp_rgb((36, 72, 28), (84, 128, 50), shade)
            col_v = lerp_rgb((50, 88, 36), (112, 152, 70), shade)
            draw_oak_leaf(dr, da, px, py, ang, length, width, col_b, col_t, col_v)

        if layer == 0:
            for tw in twigs:
                draw_twig_branch(dr, da, tw, 12, 4)

    finalize_sprite(rgb, alp, os.path.join(OUT_DIR, "oak_cluster_diff.png"))


def build_cypress_cluster():
    rng = np.random.default_rng(1403)
    rgb = Image.new("RGB", (S, S), (20, 39, 20))
    alp_img = Image.new("L", (S, S), 0)
    dr = ImageDraw.Draw(rgb)
    da = ImageDraw.Draw(alp_img)

    # Ascending feathery Cupressus sempervirens shoots rising vertically/outward along central woody stem
    cx = S * 0.50
    draw_twig_branch(dr, da, [(cx, S * 0.94), (cx, S * 0.55), (cx, S * 0.12)], 18, 4, (40, 28, 18), (66, 48, 32))

    # 3 dense layers of upward-sweeping scale-leaf branchlet sprays filling ~70% with natural spire top!
    for layer in range(3):
        n_sprays = [365, 320, 250][layer]
        for k in range(n_sprays):
            ty = float(rng.uniform(0.18, 0.95))
            norm_h = (ty - 0.18) / 0.77  # 0 at spire tip, 1 at base
            env_w = S * (0.48 * math.sin(math.pi * (norm_h ** 0.88)) + 0.025 + 0.065 * norm_h)
            sx = cx + float(rng.uniform(-env_w, env_w))
            sy = S * ty

            out_tilt = ((sx - cx) / max(1.0, S * 0.44)) * 0.30
            base_ang = -math.pi * 0.5 + out_tilt + float(rng.uniform(-0.14, 0.14))
            shade = max(0.0, min(1.0, (1.0 - ty) * 0.50 + layer * 0.25 + float(rng.uniform(-0.08, 0.12))))
            col_dark = lerp_rgb((16, 34, 17), (32, 60, 27), layer / 2.0)
            col_lit = lerp_rgb((28, 56, 25), (60, 98, 42), shade)

            flen = S * float(rng.uniform(0.115, 0.155)) * (1.06 - layer * 0.08)
            ex = max(S * 0.03, min(S * 0.97, sx + math.cos(base_ang) * flen))
            ey = max(S * 0.03, min(S * 0.97, sy + math.sin(base_ang) * flen))
            dr.line([(sx, sy), (ex, ey)], fill=col_dark, width=6)
            da.line([(sx, sy), (ex, ey)], fill=255, width=6)

            for s_idx in range(10):
                st = (s_idx + 1) / 10.5
                mx = sx + (ex - sx) * st
                my = sy + (ey - sy) * st
                for side in (-1.0, 1.0):
                    sang = base_ang + side * (0.46 - 0.16 * st)
                    slen = flen * (0.54 - 0.24 * st)
                    tx = mx + math.cos(sang) * slen
                    ty_pt = my + math.sin(sang) * slen
                    px, py = -math.sin(sang) * 7.2, math.cos(sang) * 7.2
                    poly = [(mx - px, my - py), (mx + px, my + py), (tx, ty_pt)]
                    dr.polygon(poly, fill=lerp_rgb(col_dark, col_lit, st * 0.8 + 0.2))
                    da.polygon(poly, fill=255)

    finalize_sprite(rgb, alp_img, os.path.join(OUT_DIR, "cypress_cluster_diff.png"))


if __name__ == "__main__":
    os.makedirs(OUT_DIR, exist_ok=True)
    build_pine_cluster()
    build_oak_cluster()
    build_cypress_cluster()
