"""
Builds seamless edge-to-edge 100% opaque PBR foliage-bed maps (`*_bed_diff.png`,
`*_bed_nor.png`, `*_bed_rough.png`) from the real Blender 5.2 Cycles-baked
`oak_cluster_*`, `pine_cluster_*`, and `cypress_cluster_*` botanical sprites.

Every pixel is opaque leaf/needle/shadow depth (ZERO white/transparent gaps),
with toroidal wrapping for seamless RepeatWrapping on sculpted 3D volumetric
sub-crown lobes and curved V-folded 3D sprigs in `lib/ez-tree.js`.
"""

import os
import math
import numpy as np
from PIL import Image, ImageFilter

GEN_DIR = os.path.abspath(
    os.path.join(os.path.dirname(__file__), "..", "lib", "textures", "generated")
)
SIZE = 512


def composite_toroidal(dst_rgb, dst_nor, dst_rough, sprite_rgb, sprite_nor, sprite_rough, mask, cx, cy):
    """Alpha-composites rotated sprite patches seamlessly across tile edges."""
    sh, sw = mask.shape
    h, w, _ = dst_rgb.shape
    x0 = cx - sw // 2
    y0 = cy - sh // 2

    xs = (np.arange(x0, x0 + sw) % w)
    ys = (np.arange(y0, y0 + sh) % h)
    iy = ys[:, None]
    ix = xs[None, :]

    a = mask[:, :, None]
    inv = 1.0 - a
    dst_rgb[iy, ix] = dst_rgb[iy, ix] * inv + sprite_rgb * a
    dst_nor[iy, ix] = dst_nor[iy, ix] * inv + sprite_nor * a
    dst_rough[iy, ix] = dst_rough[iy, ix] * inv + sprite_rough * a


def bake_species_bed(prefix, base_rgb, count, scale_range, seed, vertical_bias=False):
    rng = np.random.default_rng(seed)

    diff_p = os.path.join(GEN_DIR, f"{prefix}_cluster_diff.png")
    nor_p = os.path.join(GEN_DIR, f"{prefix}_cluster_nor.png")
    rough_p = os.path.join(GEN_DIR, f"{prefix}_cluster_rough.png")

    d_src = Image.open(diff_p).convert("RGBA")
    n_src = Image.open(nor_p).convert("RGB")
    r_src = Image.open(rough_p).convert("L")

    # Crop tight around non-transparent content so sprites pack densely without huge blank padding
    alpha_arr = np.array(d_src.split()[3])
    ys, xs = np.where(alpha_arr > 20)
    pad = 4
    bbox = (
        max(0, int(xs.min()) - pad),
        max(0, int(ys.min()) - pad),
        min(d_src.width, int(xs.max()) + pad),
        min(d_src.height, int(ys.max()) + pad),
    )
    d_crop = d_src.crop(bbox)
    n_crop = n_src.crop(bbox)
    r_crop = r_src.crop(bbox)

    # Dark recessed interior canopy bed so any tiny gap between leaves shows deep botanical shadow (never white!)
    dst_rgb = np.zeros((SIZE, SIZE, 3), dtype=np.float32)
    dst_rgb[:, :, 0] = base_rgb[0] * 0.42
    dst_rgb[:, :, 1] = base_rgb[1] * 0.44
    dst_rgb[:, :, 2] = base_rgb[2] * 0.40

    dst_nor = np.zeros((SIZE, SIZE, 3), dtype=np.float32)
    dst_nor[:, :, 0] = 0.5
    dst_nor[:, :, 1] = 0.5
    dst_nor[:, :, 2] = 1.0

    dst_rough = np.full((SIZE, SIZE, 1), 0.78, dtype=np.float32)

    # Depth-sort layers: deep dark inner foliage -> sunlit bright outer sprigs
    for i in range(count):
        t = i / max(1, count - 1)  # 0 (deep inner AO) -> 1 (sunlit outer leaves)
        sc = float(rng.uniform(scale_range[0], scale_range[1])) * (1.18 - 0.30 * t)
        nw = max(48, int(round(d_crop.width * sc)))
        nh = max(48, int(round(d_crop.height * sc)))
        angle = float(rng.uniform(-22.0, 22.0)) if vertical_bias else float(rng.uniform(0.0, 360.0))

        dr = d_crop.resize((nw, nh), Image.Resampling.BILINEAR).rotate(angle, resample=Image.Resampling.BILINEAR, expand=True)
        nr = n_crop.resize((nw, nh), Image.Resampling.BILINEAR).rotate(angle, resample=Image.Resampling.BILINEAR, expand=True)
        rr = r_crop.resize((nw, nh), Image.Resampling.BILINEAR).rotate(angle, resample=Image.Resampling.BILINEAR, expand=True)

        d_np = np.asarray(dr, dtype=np.float32) / 255.0
        alpha = np.clip((d_np[:, :, 3] - 0.16) / 0.55, 0.0, 1.0)
        # Soft inner darkening under each layer gives crisp stacked leaf AO depth
        shade = 0.36 + 0.72 * (t ** 0.78)
        hue_j = float(rng.uniform(0.90, 1.12))
        s_rgb = np.clip(d_np[:, :, :3] * np.array([hue_j, 1.0, 2.0 - hue_j], dtype=np.float32) * shade, 0.0, 1.0)

        # Rotate tangent-space XY normal to match sprite rotation angle
        n_np = (np.asarray(nr, dtype=np.float32) / 255.0) * 2.0 - 1.0
        rad = math.radians(-angle)
        ca, sa = math.cos(rad), math.sin(rad)
        nx = n_np[:, :, 0] * ca - n_np[:, :, 1] * sa
        ny = n_np[:, :, 0] * sa + n_np[:, :, 1] * ca
        nz = np.maximum(0.25, n_np[:, :, 2])
        nlen = np.sqrt(nx * nx + ny * ny + nz * nz + 1e-6)
        s_nor = np.stack([(nx / nlen) * 0.5 + 0.5, (ny / nlen) * 0.5 + 0.5, (nz / nlen) * 0.5 + 0.5], axis=-1)

        r_np = (np.asarray(rr, dtype=np.float32) / 255.0)[:, :, None]
        # Slightly glossier outer sunlit leaves, rougher deep interior crevices
        s_rough = np.clip(r_np * (1.12 - 0.24 * t), 0.28, 0.96)

        cx = int(rng.integers(0, SIZE))
        cy = int(rng.integers(0, SIZE))

        # Slight soft AO halo cast behind outer leaves onto underlying bed
        ao_mask = np.asarray(
            Image.fromarray((alpha * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(radius=3)),
            dtype=np.float32,
        ) / 255.0
        if t > 0.35:
            sh_x = cx + 2
            sh_y = cy + 3
            sh_a = ao_mask[:, :, None] * 0.24
            xs = np.arange(sh_x - alpha.shape[1] // 2, sh_x - alpha.shape[1] // 2 + alpha.shape[1]) % SIZE
            ys = np.arange(sh_y - alpha.shape[0] // 2, sh_y - alpha.shape[0] // 2 + alpha.shape[0]) % SIZE
            dst_rgb[ys[:, None], xs[None, :]] *= (1.0 - sh_a)

        composite_toroidal(dst_rgb, dst_nor, dst_rough, s_rgb, s_nor, s_rough, alpha, cx, cy)

    # Renormalize composite normals
    nn = dst_nor * 2.0 - 1.0
    nlen = np.sqrt(np.sum(nn * nn, axis=-1, keepdims=True) + 1e-6)
    dst_nor = np.clip((nn / nlen) * 0.5 + 0.5, 0.0, 1.0)

    out_diff = os.path.join(GEN_DIR, f"{prefix}_bed_diff.png")
    out_nor = os.path.join(GEN_DIR, f"{prefix}_bed_nor.png")
    out_rough = os.path.join(GEN_DIR, f"{prefix}_bed_rough.png")

    Image.fromarray(np.clip(dst_rgb * 255.0, 0, 255).astype(np.uint8), "RGB").save(out_diff, optimize=True)
    Image.fromarray(np.clip(dst_nor * 255.0, 0, 255).astype(np.uint8), "RGB").save(out_nor, optimize=True)
    Image.fromarray(np.clip(dst_rough[:, :, 0] * 255.0, 0, 255).astype(np.uint8), "L").save(out_rough, optimize=True)
    print(f"BAKED {prefix}_bed_* -> diff={os.path.getsize(out_diff)}B nor={os.path.getsize(out_nor)}B rough={os.path.getsize(out_rough)}B")


if __name__ == "__main__":
    bake_species_bed("oak", base_rgb=(0.14, 0.24, 0.09), count=210, scale_range=(0.24, 0.36), seed=101, vertical_bias=False)
    bake_species_bed("pine", base_rgb=(0.10, 0.20, 0.08), count=240, scale_range=(0.24, 0.38), seed=202, vertical_bias=False)
    bake_species_bed("cypress", base_rgb=(0.08, 0.17, 0.07), count=220, scale_range=(0.22, 0.34), seed=303, vertical_bias=True)
    unused_flower = os.path.join(GEN_DIR, "meadow_flower_diff.png")
    if os.path.exists(unused_flower):
        os.remove(unused_flower)
        print("REMOVED unused 2D meadow_flower_diff.png")
