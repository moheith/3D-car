"""
Photorealistic Domain-Warped Ridged Dolomite Rock PBR + Hydraulic-Eroded 360-deg Alpine Ring Baker.
Zero cobblestone cells, zero wavy hair scratches, zero negative-power NaNs!
"""
import math
import os
import time
import numpy as np
from scipy.ndimage import gaussian_filter
from PIL import Image

OUT_DIR = r"c:\Users\adith\OneDrive\Desktop\mayur\3D works\Car\lib\textures\generated"
os.makedirs(OUT_DIR, exist_ok=True)


def tileable_fbm(h, w, octaves=6, base_freq=4, seed=42, ridge=False, gain=0.50, y_scale=1.0):
    rng = np.random.default_rng(seed)
    acc = np.zeros((h, w), dtype=np.float32)
    amp = 0.5
    yy = np.linspace(0, 1, h, endpoint=False, dtype=np.float32)[:, None]
    xx = np.linspace(0, 1, w, endpoint=False, dtype=np.float32)[None, :]
    for oc in range(octaves):
        fx = max(2, int(base_freq * (2 ** oc)))
        fy = max(2, int(base_freq * (2 ** oc) * y_scale * (h / w if w > h else 1.0)))
        grid = rng.random((fy, fx), dtype=np.float32)
        gy = yy * fy
        gx = xx * fx
        iy = np.floor(gy).astype(np.int32) % fy
        ix = np.floor(gx).astype(np.int32) % fx
        iy1 = (iy + 1) % fy
        ix1 = (ix + 1) % fx
        ty = gy - np.floor(gy); ty = ty * ty * (3.0 - 2.0 * ty)
        tx = gx - np.floor(gx); tx = tx * tx * (3.0 - 2.0 * tx)
        n = ((grid[iy, ix] * (1 - tx) + grid[iy, ix1] * tx) * (1 - ty)
             + (grid[iy1, ix] * (1 - tx) + grid[iy1, ix1] * tx) * ty)
        if ridge:
            n = 1.0 - np.abs(n * 2.0 - 1.0)
            n = n * n
        acc += n * amp
        amp *= gain
    acc -= acc.min()
    acc /= max(1e-6, acc.max())
    return acc


def sample_periodic(arr, xx, yy):
    h, w = arr.shape
    gx = np.mod(xx, 1.0) * w
    gy = np.mod(yy, 1.0) * h
    ix = np.floor(gx).astype(np.int32) % w
    iy = np.floor(gy).astype(np.int32) % h
    ix1 = (ix + 1) % w
    iy1 = (iy + 1) % h
    tx = gx - np.floor(gx); ty = gy - np.floor(gy)
    return ((arr[iy, ix] * (1 - tx) + arr[iy, ix1] * tx) * (1 - ty)
            + (arr[iy1, ix] * (1 - tx) + arr[iy1, ix1] * tx) * ty)


def build_rock_pbr():
    t0 = time.time()
    W, H = 1024, 512
    yy = np.linspace(0, 1, H, endpoint=False, dtype=np.float32)[:, None]
    xx = np.linspace(0, 1, W, endpoint=False, dtype=np.float32)[None, :]

    # Two-stage domain warp creates authentic fractured Dolomite granite slabs & mineral veins!
    wx = tileable_fbm(H, W, octaves=4, base_freq=3, seed=11) - 0.5
    wy = tileable_fbm(H, W, octaves=4, base_freq=3, seed=23) - 0.5
    base_rid = tileable_fbm(H, W, octaves=6, base_freq=5, seed=37, ridge=True, gain=0.54)
    base_soft = tileable_fbm(H, W, octaves=5, base_freq=4, seed=53, ridge=False, gain=0.52)
    fine_grit = tileable_fbm(H, W, octaves=5, base_freq=18, seed=71, ridge=False, gain=0.56)
    lichen_n = tileable_fbm(H, W, octaves=4, base_freq=8, seed=89, ridge=False)

    warped_rid = sample_periodic(base_rid, xx + wx * 0.14, yy + wy * 0.14)
    warped_soft = sample_periodic(base_soft, xx - wy * 0.10, yy + wx * 0.10)
    # Subtle tilted mineral ledges + sharp chiseled crevices
    chisel = np.clip(warped_rid * 0.58 + warped_soft * 0.30 + fine_grit * 0.18, 0.0, 1.0)
    rock_h = np.clip(chisel ** 1.15, 0.0, 1.0)

    # Color variation: cool slate shadow troughs -> warm limestone-buff highlights -> olive alpine lichen
    ao = np.clip(0.45 + 0.55 * (rock_h ** 0.72), 0.34, 1.0)
    warm = np.clip(warped_soft * 1.15 - 0.15, 0.0, 1.0)
    lichen = np.clip((lichen_n - 0.65) * 3.2, 0.0, 1.0) * np.clip(rock_h * 1.3, 0.0, 1.0)
    speck = (fine_grit - 0.5) * 0.14

    r = (0.24 * (1 - warm) + 0.48 * warm) * ao + lichen * 0.06 + speck
    g = (0.26 * (1 - warm) + 0.46 * warm) * ao + lichen * 0.09 + speck
    b = (0.31 * (1 - warm) + 0.42 * warm) * ao + lichen * 0.04 + speck
    diff = np.clip(np.stack([r, g, b], axis=-1) * 255.0, 0, 255).astype(np.uint8)

    gx = (np.roll(rock_h, -1, axis=1) - np.roll(rock_h, 1, axis=1)) * 10.5
    gy = (np.roll(rock_h, -1, axis=0) - np.roll(rock_h, 1, axis=0)) * 10.5
    nz = np.ones_like(rock_h)
    inv = 1.0 / np.sqrt(gx * gx + gy * gy + nz * nz)
    nor = np.clip(np.stack([-gx * inv * 0.5 + 0.5, -gy * inv * 0.5 + 0.5, nz * inv * 0.5 + 0.5], axis=-1) * 255.0, 0, 255).astype(np.uint8)
    rough = np.clip((0.76 + (1.0 - rock_h) * 0.18 + fine_grit * 0.08) * 255.0, 155, 248).astype(np.uint8)

    Image.fromarray(diff, "RGB").save(os.path.join(OUT_DIR, "mountain_rock_diff.jpg"), quality=88, optimize=True)
    Image.fromarray(nor, "RGB").save(os.path.join(OUT_DIR, "mountain_rock_nor.jpg"), quality=86, optimize=True)
    Image.fromarray(rough, "L").save(os.path.join(OUT_DIR, "mountain_rock_rough.jpg"), quality=85, optimize=True)
    print(f"ROCK_PBR_OK in {time.time() - t0:.2f}s")


def hydraulic_erode_ring(height, num_steps=260, droplets=14000, seed=99):
    h, w = height.shape
    hm = np.nan_to_num(height.astype(np.float32), nan=0.0).copy()
    flow = np.zeros_like(hm)
    dep = np.zeros_like(hm)
    rng = np.random.default_rng(seed)

    px = rng.uniform(0.0, w - 1.001, size=droplets).astype(np.float32)
    py = rng.uniform(2.0, h - 3.001, size=droplets).astype(np.float32)
    dx = np.zeros(droplets, dtype=np.float32)
    dy = np.zeros(droplets, dtype=np.float32)
    speed = np.ones(droplets, dtype=np.float32)
    water = np.ones(droplets, dtype=np.float32)
    sediment = np.zeros(droplets, dtype=np.float32)

    for _ in range(num_steps):
        px = np.mod(px, w)
        py = np.clip(py, 1.0, h - 2.001)
        ix = np.floor(px).astype(np.int32)
        iy = np.floor(py).astype(np.int32)
        ix1 = (ix + 1) % w
        iy1 = np.minimum(iy + 1, h - 1)
        fx = px - ix; fy = py - iy

        h00 = hm[iy, ix]; h10 = hm[iy, ix1]; h01 = hm[iy1, ix]; h11 = hm[iy1, ix1]
        gx = (h10 - h00) * (1 - fy) + (h11 - h01) * fy
        gy = (h01 - h00) * (1 - fx) + (h11 - h10) * fx
        old_h = h00 * (1 - fx) * (1 - fy) + h10 * fx * (1 - fy) + h01 * (1 - fx) * fy + h11 * fx * fy

        dx = dx * 0.25 - gx * 0.75
        dy = dy * 0.25 - gy * 0.75
        norm = np.sqrt(dx * dx + dy * dy) + 1e-6
        dx /= norm; dy /= norm
        npx = np.mod(px + dx, w)
        npy = np.clip(py + dy, 1.0, h - 2.001)
        nix = np.floor(npx).astype(np.int32); niy = np.floor(npy).astype(np.int32)
        nix1 = (nix + 1) % w; niy1 = np.minimum(niy + 1, h - 1)
        nfx = npx - nix; nfy = npy - niy
        new_h = (hm[niy, nix] * (1 - nfx) * (1 - nfy) + hm[niy, nix1] * nfx * (1 - nfy)
                 + hm[niy1, nix] * (1 - nfx) * nfy + hm[niy1, nix1] * nfx * nfy)

        dh = np.clip(new_h - old_h, -0.20, 0.20)
        cap = np.maximum(-dh * speed * water * 3.8, 0.004)
        is_dep = (sediment > cap) | (dh > 0.0)
        dep_amt = np.where(dh > 0.0, np.minimum(dh, sediment), (sediment - cap) * 0.20)
        ero_amt = np.minimum((cap - sediment) * 0.18, np.maximum(-dh, 0.0))
        delta = np.clip(np.where(is_dep, dep_amt, -ero_amt), -0.006, 0.006)
        sediment = np.clip(np.where(is_dep, sediment - dep_amt, sediment + ero_amt), 0.0, 0.20)

        np.add.at(hm, (iy, ix), delta * (1 - fx) * (1 - fy))
        np.add.at(hm, (iy, ix1), delta * fx * (1 - fy))
        np.add.at(hm, (iy1, ix), delta * (1 - fx) * fy)
        np.add.at(hm, (iy1, ix1), delta * fx * fy)
        np.clip(hm, 0.0, 1.3, out=hm)
        np.add.at(flow, (iy, ix), water * 0.04)
        np.add.at(dep, (iy, ix), np.maximum(delta, 0.0))

        speed = np.sqrt(np.maximum(0.05, speed * speed + np.maximum(-dh, -0.03) * 3.5))
        water *= 0.975
        px, py = npx, npy
        dead = water < 0.12
        if dead.any():
            cnt = int(dead.sum())
            px[dead] = rng.uniform(0.0, w - 1.001, size=cnt)
            py[dead] = rng.uniform(2.0, h - 3.001, size=cnt)
            dx[dead] = 0.0; dy[dead] = 0.0; speed[dead] = 1.0; water[dead] = 1.0; sediment[dead] = 0.0

    flow_s = gaussian_filter(flow, sigma=(1.2, 1.6), mode=('nearest', 'wrap'))
    dep_s = gaussian_filter(dep, sigma=(1.2, 1.6), mode=('nearest', 'wrap'))
    hm_s = gaussian_filter(hm, sigma=(0.8, 1.0), mode=('nearest', 'wrap'))
    hm_s -= hm_s.min(); hm_s /= max(1e-6, hm_s.max())
    flow_s = np.log1p(flow_s * 6.0); flow_s /= max(1e-6, flow_s.max())
    dep_s = np.log1p(dep_s * 12.0); dep_s /= max(1e-6, dep_s.max())
    return hm_s, flow_s, dep_s


def build_polar_alpine_ring():
    t0 = time.time()
    W, H = 1024, 128
    rid = tileable_fbm(H, W, octaves=6, base_freq=8, seed=707, ridge=True)
    warp = tileable_fbm(H, W, octaves=4, base_freq=4, seed=808, ridge=False)
    vv = np.linspace(0, 1, H, dtype=np.float32)[:, None]
    massif = np.maximum(0.0, np.sin(vv * math.pi)) ** 1.12
    ang = np.linspace(0, math.pi * 2.0, W, endpoint=False, dtype=np.float32)[None, :]
    pass_mod = 0.62 + 0.38 * (0.5 + 0.5 * np.sin(ang * 3.0 + 0.9)) * (0.72 + 0.28 * np.cos(ang * 5.0 - 0.5))
    h0 = np.clip((0.26 + 0.74 * rid + (warp - 0.5) * 0.22) * massif * pass_mod, 0.0, 1.0)

    eroded_h, flow, dep = hydraulic_erode_ring(h0, num_steps=260, droplets=14000, seed=99)
    skirt = np.clip(np.maximum(0.0, np.sin(vv * math.pi)) * 2.4, 0.0, 1.0)
    eroded_h = np.clip(eroded_h * skirt, 0.0, 1.0)
    packed = np.clip(np.stack([eroded_h, flow, dep], axis=-1) * 255.0, 0, 255).astype(np.uint8)
    Image.fromarray(packed, "RGB").save(os.path.join(OUT_DIR, "mountain_ring_erosion.png"), optimize=True)
    print(f"RING_EROSION_OK in {time.time() - t0:.2f}s")


if __name__ == "__main__":
    build_rock_pbr()
    build_polar_alpine_ring()
    for fn in ("mountain_rock_diff.jpg", "mountain_rock_nor.jpg", "mountain_rock_rough.jpg", "mountain_ring_erosion.png"):
        fp = os.path.join(OUT_DIR, fn)
        print(f"OUT {fn} {os.path.getsize(fp)} bytes")
