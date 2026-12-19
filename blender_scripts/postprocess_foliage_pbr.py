import math
import os
import numpy as np
from PIL import Image, ImageDraw

OUT_DIR = r"c:\Users\adith\OneDrive\Desktop\mayur\3D works\Car\lib\textures\generated"


def postprocess_atlas(prefix, out_size=512, rough_base=0.60):
    color_path = os.path.join(OUT_DIR, f"_tmp_{prefix}_col.png")
    norm_path = os.path.join(OUT_DIR, f"_tmp_{prefix}_nor.png")
    col_im = Image.open(color_path).convert("RGBA").resize((out_size, out_size), Image.Resampling.LANCZOS)
    nor_im = Image.open(norm_path).convert("RGBA").resize((out_size, out_size), Image.Resampling.LANCZOS)
    carr = np.array(col_im, dtype=np.float32)
    narr = np.array(nor_im, dtype=np.float32)

    alpha = carr[:, :, 3]
    alpha = np.clip((alpha - 96.0) * 1.50 + 96.0, 0.0, 255.0)
    mask = alpha > 42

    rgb = carr[:, :, :3].copy()
    nrgb = narr[:, :, :3].copy()
    cur_m = mask.copy()
    for _ in range(12):
        if cur_m.all():
            break
        acc_c = np.zeros_like(rgb)
        acc_n = np.zeros_like(nrgb)
        cnt = np.zeros((out_size, out_size, 1), dtype=np.float32)
        for dy, dx in [(-1, 0), (1, 0), (0, -1), (0, 1), (-1, -1), (-1, 1), (1, -1), (1, 1)]:
            sm = np.roll(np.roll(cur_m, dy, axis=0), dx, axis=1)
            acc_c += np.roll(np.roll(rgb, dy, axis=0), dx, axis=1) * sm[:, :, None]
            acc_n += np.roll(np.roll(nrgb, dy, axis=0), dx, axis=1) * sm[:, :, None]
            cnt += sm[:, :, None]
        fill = (~cur_m) & (cnt[:, :, 0] > 0)
        rgb[fill] = acc_c[fill] / cnt[fill]
        nrgb[fill] = acc_n[fill] / cnt[fill]
        cur_m |= fill

    carr[:, :, :3] = np.clip(rgb, 0, 255)
    carr[:, :, 3] = alpha
    cov = float((alpha >= 113).mean() * 100.0)
    Image.fromarray(carr.astype(np.uint8), "RGBA").save(os.path.join(OUT_DIR, f"{prefix}_diff.png"), optimize=True)

    nrgb[~cur_m] = [128.0, 128.0, 255.0]
    nvec = (nrgb / 255.0) * 2.0 - 1.0
    nvec[:, :, 2] = np.maximum(0.28, nvec[:, :, 2])
    nlen = np.linalg.norm(nvec, axis=-1, keepdims=True) + 1e-6
    nrgb = np.clip((nvec / nlen * 0.5 + 0.5) * 255.0, 0, 255).astype(np.uint8)
    Image.fromarray(nrgb, "RGB").save(os.path.join(OUT_DIR, f"{prefix}_nor.png"), optimize=True)

    luma = (0.299 * rgb[:, :, 0] + 0.587 * rgb[:, :, 1] + 0.114 * rgb[:, :, 2]) / 255.0
    rough = np.clip((rough_base + 0.24 * (1.0 - luma)) * 255.0, 112, 232).astype(np.uint8)
    Image.fromarray(rough, "L").save(os.path.join(OUT_DIR, f"{prefix}_rough.png"), optimize=True)

    os.remove(color_path)
    os.remove(norm_path)
    print(f"BAKED {prefix}: {out_size}x{out_size} diff+nor+rough, cov={cov:.1f}%")


def bake_bark_and_flowers():
    from scipy.ndimage import gaussian_filter
    S = 512
    yy = np.linspace(0, 1, S, endpoint=False, dtype=np.float32)[:, None]
    xx = np.linspace(0, 1, S, endpoint=False, dtype=np.float32)[None, :]
    rng = np.random.default_rng(913)

    # True anisotropic vertical ridged-FBM oak/pine bark (zero regular sweater waves!)
    def aniso_fbm(fx0, fy0, octs=5, ridge=False):
        acc = np.zeros((S, S), dtype=np.float32)
        amp = 0.5
        for oc in range(octs):
            fx = max(2, int(fx0 * (2 ** oc)))
            fy = max(2, int(fy0 * (2 ** oc)))
            g = rng.random((fy, fx), dtype=np.float32)
            gy = yy * fy; gx = xx * fx
            iy = np.floor(gy).astype(np.int32) % fy; ix = np.floor(gx).astype(np.int32) % fx
            iy1 = (iy + 1) % fy; ix1 = (ix + 1) % fx
            ty = gy - np.floor(gy); ty = ty * ty * (3 - 2 * ty)
            tx = gx - np.floor(gx); tx = tx * tx * (3 - 2 * tx)
            n = ((g[iy, ix] * (1 - tx) + g[iy, ix1] * tx) * (1 - ty)
                 + (g[iy1, ix] * (1 - tx) + g[iy1, ix1] * tx) * ty)
            if ridge:
                n = 1.0 - np.abs(n * 2.0 - 1.0)
                n = n * n
            acc += n * amp
            amp *= 0.52
        acc -= acc.min(); acc /= max(1e-6, acc.max())
        return acc

    fissures = aniso_fbm(10, 3, octs=5, ridge=True)
    plates = aniso_fbm(18, 4, octs=4, ridge=False)
    grit = aniso_fbm(28, 18, octs=3, ridge=False)
    moss_n = aniso_fbm(5, 4, octs=4, ridge=False)
    h = np.clip(fissures * 0.62 + plates * 0.28 + grit * 0.14, 0.0, 1.0)
    h = gaussian_filter(h, sigma=0.6, mode='wrap')

    moss = np.clip((moss_n - 0.62) * 3.0, 0.0, 1.0) * np.clip(1.0 - h * 1.15, 0.0, 1.0)
    r = (0.11 + 0.28 * h) * (1.0 - moss * 0.65) + moss * 0.14
    g = (0.088 + 0.22 * h) * (1.0 - moss * 0.25) + moss * 0.26
    b = (0.068 + 0.16 * h) * (1.0 - moss * 0.68) + moss * 0.10
    diff = np.clip(np.stack([r, g, b], axis=-1) * 255.0, 0, 255).astype(np.uint8)
    Image.fromarray(diff, "RGB").save(os.path.join(OUT_DIR, "bark_diff.png"), optimize=True)

    gx = (np.roll(h, -1, axis=1) - np.roll(h, 1, axis=1)) * 9.0
    gy = (np.roll(h, -1, axis=0) - np.roll(h, 1, axis=0)) * 4.5
    nz = np.ones_like(h)
    inv = 1.0 / np.sqrt(gx * gx + gy * gy + nz * nz)
    nor = np.clip(np.stack([-gx * inv * 0.5 + 0.5, -gy * inv * 0.5 + 0.5, nz * inv * 0.5 + 0.5], axis=-1) * 255.0, 0, 255).astype(np.uint8)
    Image.fromarray(nor, "RGB").save(os.path.join(OUT_DIR, "bark_nor.png"), optimize=True)
    rough = np.clip((0.82 + (1.0 - h) * 0.16) * 255.0, 188, 252).astype(np.uint8)
    Image.fromarray(rough, "L").save(os.path.join(OUT_DIR, "bark_rough.png"), optimize=True)
    print("BAKED bark: 512x512 diff+nor+rough")

    F = 256
    f_im = Image.new("RGBA", (F, F), (0, 0, 0, 0))
    dr = ImageDraw.Draw(f_im)
    # Graceful curved basal grass blades framing natural delicate stems (no triangle leaves!)
    for bx, lean, bh in [(96, -34, 108), (118, -14, 128), (140, 18, 120), (160, 38, 102), (128, -4, 92)]:
        pts = [(bx, 254), (bx + lean * 0.45, 254 - bh * 0.55), (bx + lean, 254 - bh), (bx + lean * 0.55 + 6, 254 - bh * 0.52), (bx + 8, 254)]
        dr.polygon(pts, fill=(64, 104, 38, 255))
    stems = [
        ((118, 254), (78, 86), 'daisy'),
        ((134, 254), (174, 70), 'daisy'),
        ((126, 254), (124, 48), 'gold'),
        ((110, 254), (50, 134), 'gold'),
        ((146, 254), (204, 122), 'poppy'),
    ]
    for p0, p1, kind in stems:
        mx = (p0[0] + p1[0]) * 0.5 + (6 if p1[0] > 128 else -6)
        my = (p0[1] + p1[1]) * 0.5
        dr.line([p0, (mx, my), p1], fill=(58, 96, 36, 255), width=4)
        if kind == 'daisy':
            for pa in range(11):
                ang = pa * math.pi * 2.0 / 11.0
                px = p1[0] + math.cos(ang) * 13
                py = p1[1] + math.sin(ang) * 13
                dr.ellipse((px - 5, py - 5, px + 5, py + 5), fill=(240, 238, 226, 255))
            dr.ellipse((p1[0] - 7, p1[1] - 7, p1[0] + 7, p1[1] + 7), fill=(224, 178, 42, 255))
        elif kind == 'gold':
            for pa in range(5):
                ang = pa * math.pi * 2.0 / 5.0
                px = p1[0] + math.cos(ang) * 9
                py = p1[1] + math.sin(ang) * 9
                dr.ellipse((px - 6, py - 6, px + 6, py + 6), fill=(232, 192, 56, 255))
            dr.ellipse((p1[0] - 4, p1[1] - 4, p1[0] + 4, p1[1] + 4), fill=(176, 122, 22, 255))
        elif kind == 'poppy':
            for pa in range(4):
                ang = pa * math.pi * 0.5 + 0.3
                px = p1[0] + math.cos(ang) * 10
                py = p1[1] + math.sin(ang) * 10
                dr.ellipse((px - 8, py - 8, px + 8, py + 8), fill=(186, 40, 32, 255))
            dr.ellipse((p1[0] - 4, p1[1] - 4, p1[0] + 4, p1[1] + 4), fill=(32, 18, 18, 255))
    f_im.save(os.path.join(OUT_DIR, "meadow_flower_diff.png"), optimize=True)
    print("BAKED meadow_flower_diff.png: 256x256 RGBA")


if __name__ == "__main__":
    postprocess_atlas("oak_cluster", 512, 0.56)
    postprocess_atlas("pine_cluster", 512, 0.66)
    postprocess_atlas("cypress_cluster", 512, 0.70)
    bake_bark_and_flowers()
    print("POSTPROCESS_OK")
