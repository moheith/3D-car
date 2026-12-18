"""GPU-accelerated seamless PBR texture synthesis for Apex Sovereign GT.

Designed to run headlessly on a Google Colab GPU (L4/T4) via:
    colab run --gpu L4 -s texgen --keep colab_pipeline/generate_textures.py

Writes 20 crisp PBR maps into /content/tex_out/ and bundles /content/tex_out.zip.
"""

from __future__ import annotations

import math
import os
import time
import zipfile
from pathlib import Path

import numpy as np
from PIL import Image
import torch
import torch.nn.functional as F


OUT_DIR = Path("/content/tex_out")
ZIP_PATH = Path("/content/tex_out.zip")


def log(msg: str) -> None:
    print(f"[texgen] {msg}", flush=True)


def get_device() -> torch.device:
    if torch.cuda.is_available():
        dev = torch.device("cuda")
        log(f"Using CUDA GPU: {torch.cuda.get_device_name(0)}")
        return dev
    log("WARNING: CUDA unavailable, falling back to CPU")
    return torch.device("cpu")


def make_grid(res: int, device: torch.device) -> tuple[torch.Tensor, torch.Tensor]:
    """Return periodic pixel-centered UV coordinates (u, v) in [0, 1)^2 of shape (res, res)."""
    coords = (torch.arange(res, device=device, dtype=torch.float32) + 0.5) / res
    v, u = torch.meshgrid(coords, coords, indexing="ij")
    return u, v


def periodic_perlin(
    u: torch.Tensor,
    v: torch.Tensor,
    fx: int,
    fy: int,
    seed: int,
) -> torch.Tensor:
    """100% seamlessly tileable 2D Perlin gradient noise on GPU."""
    g = torch.Generator(device=u.device)
    g.manual_seed(seed)
    angles = torch.rand((fx, fy), generator=g, device=u.device, dtype=torch.float32) * (2.0 * math.pi)
    grads = torch.stack((torch.cos(angles), torch.sin(angles)), dim=-1)  # (fx, fy, 2)

    gx = u * fx
    gy = v * fy
    ix0 = torch.floor(gx).long() % fx
    iy0 = torch.floor(gy).long() % fy
    ix1 = (ix0 + 1) % fx
    iy1 = (iy0 + 1) % fy

    tx = gx - torch.floor(gx)
    ty = gy - torch.floor(gy)

    # Quintic smoothstep
    sx = tx * tx * tx * (tx * (tx * 6.0 - 15.0) + 10.0)
    sy = ty * ty * ty * (ty * (ty * 6.0 - 15.0) + 10.0)

    g00 = grads[ix0, iy0]
    g10 = grads[ix1, iy0]
    g01 = grads[ix0, iy1]
    g11 = grads[ix1, iy1]

    d00 = g00[..., 0] * tx + g00[..., 1] * ty
    d10 = g10[..., 0] * (tx - 1.0) + g10[..., 1] * ty
    d01 = g01[..., 0] * tx + g01[..., 1] * (ty - 1.0)
    d11 = g11[..., 0] * (tx - 1.0) + g11[..., 1] * (ty - 1.0)

    nx0 = d00 + sx * (d10 - d00)
    nx1 = d01 + sx * (d11 - d01)
    n = nx0 + sy * (nx1 - nx0)
    return n * 1.4142135  # roughly [-1, 1]


def periodic_fbm(
    u: torch.Tensor,
    v: torch.Tensor,
    base_fx: int,
    base_fy: int,
    octaves: int,
    seed: int,
    lacunarity: float = 2.0,
    gain: float = 0.5,
) -> torch.Tensor:
    """Multi-octave seamless Perlin fBM mapped roughly to [0, 1]."""
    total = torch.zeros_like(u)
    amp = 1.0
    norm = 0.0
    fx, fy = float(base_fx), float(base_fy)
    for idx in range(octaves):
        ifx = max(1, int(round(fx)))
        ify = max(1, int(round(fy)))
        total = total + amp * periodic_perlin(u, v, ifx, ify, seed + idx * 131)
        norm += amp
        amp *= gain
        fx *= lacunarity
        fy *= lacunarity
    val = total / max(norm, 1e-6)
    return torch.clamp(val * 0.5 + 0.5, 0.0, 1.0)


def periodic_voronoi(
    u: torch.Tensor,
    v: torch.Tensor,
    nx: int,
    ny: int,
    seed: int,
    points_per_cell: int = 1,
    jitter: float = 0.92,
) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor, torch.Tensor]:
    """Seamless GPU Voronoi returning (d1, d2, cell_id_hash, edge_dist)."""
    g = torch.Generator(device=u.device)
    g.manual_seed(seed)

    # Generate jittered feature points inside each cell in [0, 1)^2
    pts_x = (torch.arange(nx, device=u.device, dtype=torch.float32)[:, None, None]
             + 0.5 + (torch.rand((nx, ny, points_per_cell), generator=g, device=u.device) - 0.5) * jitter) / nx
    pts_y = (torch.arange(ny, device=u.device, dtype=torch.float32)[None, :, None]
             + 0.5 + (torch.rand((nx, ny, points_per_cell), generator=g, device=u.device) - 0.5) * jitter) / ny
    cell_rand = torch.rand((nx, ny, points_per_cell), generator=g, device=u.device)

    ix = torch.floor(u * nx).long() % nx
    iy = torch.floor(v * ny).long() % ny

    d1 = torch.full_like(u, 1e6)
    d2 = torch.full_like(u, 1e6)
    best_id = torch.zeros_like(u)
    best_dx = torch.zeros_like(u)
    best_dy = torch.zeros_like(u)

    for ox in (-1, 0, 1):
        cx = (ix + ox) % nx
        for oy in (-1, 0, 1):
            cy = (iy + oy) % ny
            for k in range(points_per_cell):
                px = pts_x[cx, cy, k]
                py = pts_y[cx, cy, k]
                # Toroidal wrapped delta
                dx = ((u - px + 0.5) % 1.0) - 0.5
                dy = ((v - py + 0.5) % 1.0) - 0.5
                dist = torch.sqrt(dx * dx + dy * dy + 1e-10)

                is_closer = dist < d1
                d2 = torch.where(is_closer, d1, torch.minimum(d2, dist))
                d1 = torch.where(is_closer, dist, d1)
                best_id = torch.where(is_closer, cell_rand[cx, cy, k], best_id)
                best_dx = torch.where(is_closer, dx, best_dx)
                best_dy = torch.where(is_closer, dy, best_dy)

    return d1, d2, best_id, torch.clamp(d2 - d1, 0.0, 1.0)


def smoothstep(edge0: float, edge1: float, x: torch.Tensor) -> torch.Tensor:
    t = torch.clamp((x - edge0) / (edge1 - edge0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def height_to_normal(height: torch.Tensor, strength: float, periodic: bool = True) -> torch.Tensor:
    """Convert 2D heightfield (H, W) into OpenGL tangent-space normal RGB tensor in [0, 1].

    Image rows go top->bottom (+row = -V), cols go left->right (+col = +U).
    """
    if periodic:
        h_r = torch.roll(height, shifts=-1, dims=1)
        h_l = torch.roll(height, shifts=1, dims=1)
        h_d = torch.roll(height, shifts=-1, dims=0)
        h_u = torch.roll(height, shifts=1, dims=0)
    else:
        padded = F.pad(height[None, None], (1, 1, 1, 1), mode="replicate")[0, 0]
        h_r = padded[1:-1, 2:]
        h_l = padded[1:-1, :-2]
        h_d = padded[2:, 1:-1]
        h_u = padded[:-2, 1:-1]

    # Sobel-weighted central difference scaled by resolution-normalized strength
    dh_du = (h_r - h_l) * 0.5
    dh_dv = (h_u - h_d) * 0.5  # up minus down

    nx = -dh_du * strength
    ny = -dh_dv * strength
    nz = torch.ones_like(height)
    inv_len = torch.rsqrt(nx * nx + ny * ny + nz * nz + 1e-10)
    n = torch.stack((nx * inv_len, ny * inv_len, nz * inv_len), dim=-1)
    return torch.clamp(n * 0.5 + 0.5, 0.0, 1.0)


def save_png(tensor: torch.Tensor, path: Path, mode: str = "RGB") -> None:
    arr = torch.clamp(tensor * 255.0 + 0.5, 0.0, 255.0).to(torch.uint8).cpu().numpy()
    if mode == "L" and arr.ndim == 3:
        arr = arr[..., 0]
    Image.fromarray(arr, mode=mode).save(path, format="PNG", optimize=True)
    log(f"Saved {path.name} ({arr.shape[1]}x{arr.shape[0]} {mode})")


def build_carbon_twill(device: torch.device, res: int = 1024) -> None:
    """2x2 aerospace carbon fiber twill weave (diff, nor, rough)."""
    u, v = make_grid(res, device)
    tows = 64.0  # 16 repeats of 4x4 twill pattern = 16 px per tow
    tx = u * tows
    ty = v * tows

    ix = torch.floor(tx)
    iy = torch.floor(ty)
    fx = tx - ix
    fy = ty - iy

    # Smooth 2x2 twill over-under wave (4-tow cycle along diagonal)
    warp_phase = 2.0 * math.pi * ((ix + ty - 1.0) / 4.0)
    warp_arch = 0.5 + 0.5 * torch.cos(warp_phase)
    weft_arch = 1.0 - warp_arch

    # Transverse cylindrical tow pillow profile
    warp_pillow = torch.pow(torch.clamp(torch.sin(math.pi * fx), 0.0, 1.0), 0.52)
    weft_pillow = torch.pow(torch.clamp(torch.sin(math.pi * fy), 0.0, 1.0), 0.52)

    warp_h = warp_arch * warp_pillow
    weft_h = weft_arch * weft_pillow

    # Smooth blend where warp dominates vs weft dominates
    warp_mask = torch.sigmoid((warp_h - weft_h) * 14.0)
    base_h = torch.maximum(warp_h, weft_h) + 0.06 * torch.minimum(warp_h, weft_h)

    # Crisp carbon micro-filaments running along each tow's fiber axis
    fil_noise_x = periodic_fbm(u, v, 64, 16, 3, seed=101)
    fil_noise_y = periodic_fbm(u, v, 16, 64, 3, seed=102)
    warp_filaments = 0.5 + 0.5 * torch.sin(fx * (2.0 * math.pi * 6.0) + fil_noise_x * 2.2)
    weft_filaments = 0.5 + 0.5 * torch.sin(fy * (2.0 * math.pi * 6.0) + fil_noise_y * 2.2)
    filaments = warp_mask * warp_filaments + (1.0 - warp_mask) * weft_filaments

    # Epoxy resin micro-variation
    resin_var = periodic_fbm(u, v, 8, 8, 4, seed=105)

    height = base_h * 0.85 + filaments * 0.11 + resin_var * 0.04
    normal = height_to_normal(height, strength=18.0, periodic=True)

    # Rich graphite albedo: warp & weft catch anisotropic light differently
    tow_tone = warp_mask * (0.115 + 0.045 * filaments + 0.025 * warp_pillow) + (1.0 - warp_mask) * (
        0.072 + 0.032 * filaments + 0.018 * weft_pillow
    )
    ao_valley = 0.55 + 0.45 * torch.clamp(base_h, 0.0, 1.0)
    lum = torch.clamp(tow_tone * ao_valley + 0.012 * resin_var, 0.035, 0.22)
    diff = torch.stack((lum * 0.98, lum * 1.00, lum * 1.05), dim=-1)  # subtle cool carbon tint

    # Roughness: glossy epoxy resin in valleys (~0.20), satin carbon filaments on crown (~0.36)
    rough = torch.clamp(0.18 + 0.14 * filaments + 0.06 * (1.0 - base_h) + 0.04 * resin_var, 0.16, 0.44)

    save_png(diff, OUT_DIR / "carbon_diff.png", "RGB")
    save_png(normal, OUT_DIR / "carbon_nor.png", "RGB")
    save_png(rough, OUT_DIR / "carbon_rough.png", "L")


def build_metallic_flakes(device: torch.device, res: int = 512) -> None:
    """512x512 multi-scale metallic car-paint flake normal map centered at (128,128,255)."""
    u, v = make_grid(res, device)

    # Use 2 jittered points per cell across 3 incommensurate scales to erase any grid harmonic
    scales = [
        (46, 2, 0.085, 0.13, 201),
        (74, 2, 0.080, 0.11, 202),
        (118, 2, 0.075, 0.09, 203),
    ]

    nx_acc = torch.zeros_like(u)
    ny_acc = torch.zeros_like(u)
    w_acc = torch.zeros_like(u)

    for n_cells, ppc, edge_margin, tilt_std, seed in scales:
        _, _, cell_id, edge = periodic_voronoi(u, v, n_cells, n_cells, seed=seed, points_per_cell=ppc, jitter=0.98)
        # Shrunk polygonal Voronoi platelets using edge distance (no circular/grid look)
        flake_mask = smoothstep(edge_margin, edge_margin + 0.04, edge * n_cells)
        # Keep ~52% of cells per layer so resin binder stays flat at (128, 128, 255)
        active = (torch.frac(cell_id * 17.31) < 0.52).float() * flake_mask

        # Zero-mean random platelet tilt per flake
        ang = torch.frac(cell_id * 97.13) * (2.0 * math.pi)
        mag = (0.35 + 0.65 * torch.frac(cell_id * 53.79)) * tilt_std
        fx = torch.cos(ang) * mag
        fy = torch.sin(ang) * mag

        # Prefer upper visible flake layer without averaging away tilt
        take = active > w_acc
        nx_acc = torch.where(take, fx * active, nx_acc)
        ny_acc = torch.where(take, fy * active, ny_acc)
        w_acc = torch.maximum(w_acc, active)

    # Zero-center residual numerical drift so overall mean is strictly (128, 128, ~254)
    nx = nx_acc - nx_acc.mean()
    ny = ny_acc - ny_acc.mean()
    nz = torch.sqrt(torch.clamp(1.0 - nx * nx - ny * ny, 0.5, 1.0))
    inv = torch.rsqrt(nx * nx + ny * ny + nz * nz)
    nor = torch.stack((nx * inv, ny * inv, nz * inv), dim=-1) * 0.5 + 0.5
    save_png(nor, OUT_DIR / "flake_nor.png", "RGB")


def build_alcantara(device: torch.device, res: int = 1024) -> None:
    """Dark charcoal microsuede / Alcantara PBR set (diff, nor, rough)."""
    u, v = make_grid(res, device)

    # Macro brushed nap directional blotches + fine velvety microfiber fuzz
    nap_low = periodic_fbm(u, v, 5, 5, 4, seed=301)
    nap_mid = periodic_fbm(u + nap_low * 0.08, v + nap_low * 0.04, 14, 10, 4, seed=302)
    fiber_fine = periodic_fbm(u, v, 140, 140, 3, seed=303)
    micro_grain = periodic_fbm(u, v, 320, 320, 2, seed=304)

    nap_field = nap_low * 0.35 + nap_mid * 0.45 + fiber_fine * 0.20
    height = nap_mid * 0.35 + fiber_fine * 0.45 + micro_grain * 0.20

    normal = height_to_normal(height, strength=6.5, periodic=True)

    # Deep charcoal suede (~28-52 / 255) with warm/cool subtle brushed nap shift
    base = 0.11 + 0.055 * nap_field + 0.025 * (fiber_fine - 0.5)
    diff = torch.stack((base * 0.97, base * 0.98, base * 1.02), dim=-1)

    rough = torch.clamp(0.76 + 0.13 * nap_field + 0.06 * micro_grain, 0.72, 0.95)

    save_png(diff, OUT_DIR / "alcantara_diff.png", "RGB")
    save_png(normal, OUT_DIR / "alcantara_nor.png", "RGB")
    save_png(rough, OUT_DIR / "alcantara_rough.png", "L")


def build_suit_fabric(device: torch.device, res: int = 1024) -> None:
    """Dark matte-carbon motorsport Nomex/ripstop fabric weave (diff, nor, rough)."""
    u, v = make_grid(res, device)

    # 128x128 fine Nomex basketweave + 16x16 reinforced ripstop grid threads
    threads = 128.0
    tx = u * threads
    ty = v * threads
    ix = torch.floor(tx)
    iy = torch.floor(ty)
    fx = tx - ix
    fy = ty - iy

    checker = ((ix + iy) % 2.0) < 1.0
    wx = torch.pow(torch.clamp(torch.sin(math.pi * fx), 0.0, 1.0), 0.55)
    wy = torch.pow(torch.clamp(torch.sin(math.pi * fy), 0.0, 1.0), 0.55)
    weave_h = torch.where(checker, wx * (0.65 + 0.35 * wy), wy * (0.65 + 0.35 * wx))

    # Ripstop thicker reinforcement yarn every 8th thread
    rip_x = ((ix % 8.0) < 0.5).float() * torch.sin(math.pi * fx)
    rip_y = ((iy % 8.0) < 0.5).float() * torch.sin(math.pi * fy)
    ripstop = torch.maximum(rip_x, rip_y)

    fabric_creases = periodic_fbm(u, v, 8, 8, 4, seed=401)
    micro_fuzz = periodic_fbm(u, v, 240, 240, 2, seed=402)

    height = weave_h * 0.62 + ripstop * 0.24 + fabric_creases * 0.14
    normal = height_to_normal(height, strength=12.0, periodic=True)

    base = 0.095 + 0.042 * weave_h + 0.025 * ripstop + 0.02 * (fabric_creases - 0.5)
    diff = torch.stack((base * 0.96, base * 0.99, base * 1.05), dim=-1)

    rough = torch.clamp(0.70 + 0.14 * (1.0 - weave_h) + 0.06 * micro_fuzz - 0.05 * ripstop, 0.62, 0.90)

    save_png(diff, OUT_DIR / "suit_diff.png", "RGB")
    save_png(normal, OUT_DIR / "suit_nor.png", "RGB")
    save_png(rough, OUT_DIR / "suit_rough.png", "L")


def build_puddle_mask(device: torch.device, res: int = 1024) -> None:
    """Seamless wet-asphalt Perlin/simplex puddle mask for rain/wet shader."""
    u, v = make_grid(res, device)

    # Domain warp for organic shallow asphalt basins
    warp_u = periodic_fbm(u, v, 3, 3, 3, seed=501) - 0.5
    warp_v = periodic_fbm(u, v, 3, 3, 3, seed=502) - 0.5
    uw = (u + 0.08 * warp_u) % 1.0
    vw = (v + 0.08 * warp_v) % 1.0

    # Broad puddle basins + subtle tire-groove anisotropy along V + asphalt micro-roughness breakup
    basin = periodic_fbm(uw, vw, 4, 3, 5, seed=503)
    tire_grooves = periodic_fbm(u, v, 8, 2, 3, seed=504)
    micro_agg = periodic_fbm(u, v, 96, 96, 3, seed=505)

    field = basin * 0.68 + tire_grooves * 0.22 + (micro_agg - 0.5) * 0.14
    # Crisp standing water pools (~40% pooled water, smooth meniscus edge, damp dry crown)
    puddle = smoothstep(0.45, 0.56, field)
    puddle = torch.clamp(puddle * (0.90 + 0.10 * micro_agg), 0.0, 1.0)
    save_png(puddle, OUT_DIR / "puddle_mask.png", "L")


def build_kerb(device: torch.device, res: int = 1024) -> None:
    """Weathered sculpted concrete / painted FIA rumble-strip kerb (diff, nor, rough)."""
    u, v = make_grid(res, device)

    # 4 concrete kerb slabs along V (alternating Rosso red & weathered off-white)
    blocks_v = 4.0
    bv = v * blocks_v
    b_idx = torch.floor(bv)
    b_frac = bv - b_idx
    is_red = (b_idx % 2.0) < 0.5

    # Expansion mortar joint between blocks
    joint_v = smoothstep(0.015, 0.04, torch.minimum(b_frac, 1.0 - b_frac))

    # Sculpted angled sawtooth rumble flutes along kerb
    flutes = 16.0
    flute_phase = (v * flutes + u * 1.2) % 1.0
    # Asymmetric FIA sawtooth ramp profile across track-facing outer 75%
    ramp_mask = smoothstep(0.06, 0.16, u) * smoothstep(0.98, 0.90, u)
    sawtooth = torch.where(flute_phase < 0.72, flute_phase / 0.72, (1.0 - flute_phase) / 0.28)
    sawtooth = torch.pow(torch.clamp(sawtooth, 0.0, 1.0), 0.75) * ramp_mask

    # Concrete aggregate & micro-pitting
    agg = periodic_fbm(u, v, 32, 32, 4, seed=601)
    fine_grain = periodic_fbm(u, v, 128, 128, 3, seed=602)
    scuff_noise = periodic_fbm(u, v, 6, 18, 4, seed=603)

    height = joint_v * (0.35 + 0.50 * sawtooth) + 0.10 * agg + 0.05 * fine_grain
    normal = height_to_normal(height, strength=22.0, periodic=True)

    # Painted FIA red & off-white concrete
    red_col = torch.tensor([0.74, 0.11, 0.09], device=device).view(1, 1, 3)
    white_col = torch.tensor([0.84, 0.82, 0.77], device=device).view(1, 1, 3)
    paint_col = torch.where(is_red[..., None], red_col, white_col)

    # Raw chipped concrete color along sawtooth crests & expansion joints
    concrete_col = torch.tensor([0.46, 0.45, 0.43], device=device).view(1, 1, 3) * (0.75 + 0.45 * agg[..., None])
    chip_mask = smoothstep(0.68, 0.84, agg * 0.65 + sawtooth * 0.45) * 0.65
    chip_mask = torch.maximum(chip_mask, 1.0 - joint_v)

    col = paint_col * (1.0 - chip_mask[..., None]) + concrete_col * chip_mask[..., None]

    # Black rubber tire scuff marks on kerb apex / track edge
    rubber_streak = smoothstep(0.55, 0.78, scuff_noise + 0.25 * (1.0 - u) - 0.15 * torch.abs(u - 0.45))
    rubber_col = torch.tensor([0.10, 0.10, 0.11], device=device).view(1, 1, 3)
    col = col * (1.0 - 0.68 * rubber_streak[..., None]) + rubber_col * (0.68 * rubber_streak[..., None])

    # Grime inside recessed mortar grooves
    groove_ao = 0.45 + 0.55 * joint_v
    col = torch.clamp(col * groove_ao[..., None] * (0.90 + 0.16 * fine_grain[..., None]), 0.0, 1.0)

    rough = torch.clamp(
        0.54 + 0.30 * chip_mask + 0.10 * fine_grain - 0.24 * rubber_streak + 0.22 * (1.0 - joint_v),
        0.24,
        0.96,
    )

    save_png(col, OUT_DIR / "kerb_diff.png", "RGB")
    save_png(normal, OUT_DIR / "kerb_nor.png", "RGB")
    save_png(rough, OUT_DIR / "kerb_rough.png", "L")


def build_foliage_and_bark(device: torch.device, res: int = 1024) -> None:
    """RGBA cutout botanical leaf cluster + seamless fissured tree bark (diff, nor)."""
    u, v = make_grid(res, device)

    # --- 1. Foliage Leaf Cluster (RGBA cutout, alpha > 0.5 solid silhouettes) ---
    # Canvas coordinates: x in [-1, 1], y in [-1, 1] (bottom-to-top: y=1 top, y=-1 bottom)
    cx = (u - 0.5) * 2.0
    cy = (0.5 - v) * 2.0

    # Render twigs using distance to quadratic Bezier branches
    twig_dist = torch.full_like(cx, 10.0)
    branches = [
        ((0.0, -0.96), (0.02, -0.35), (0.0, 0.55), 0.032, 0.012),
        ((0.0, -0.60), (-0.28, -0.30), (-0.62, -0.05), 0.020, 0.008),
        ((0.0, -0.45), (0.30, -0.18), (0.65, 0.08), 0.020, 0.008),
        ((0.0, -0.12), (-0.26, 0.20), (-0.54, 0.52), 0.016, 0.007),
        ((0.0, 0.05), (0.25, 0.30), (0.50, 0.58), 0.016, 0.007),
        ((0.0, 0.28), (-0.15, 0.52), (-0.24, 0.78), 0.012, 0.006),
        ((0.0, 0.34), (0.16, 0.56), (0.26, 0.80), 0.012, 0.006),
    ]
    ts = torch.linspace(0.0, 1.0, 48, device=device)
    for p0, p1, p2, r0, r1 in branches:
        bx = (1 - ts) ** 2 * p0[0] + 2 * (1 - ts) * ts * p1[0] + ts**2 * p2[0]
        by = (1 - ts) ** 2 * p0[1] + 2 * (1 - ts) * ts * p1[1] + ts**2 * p2[1]
        rad = r0 * (1 - ts) + r1 * ts
        dx = cx[..., None] - bx.view(1, 1, -1)
        dy = cy[..., None] - by.view(1, 1, -1)
        d = torch.sqrt(dx * dx + dy * dy + 1e-8) - rad.view(1, 1, -1)
        twig_dist = torch.minimum(twig_dist, d.min(dim=-1).values)

    twig_alpha = smoothstep(0.005, -0.003, twig_dist)
    rgb = torch.zeros((res, res, 3), device=device, dtype=torch.float32)
    alpha = twig_alpha.clone()

    twig_col = torch.tensor([0.24, 0.17, 0.11], device=device).view(1, 1, 3)
    rgb = torch.where(twig_alpha[..., None] > 0.01, twig_col, rgb)

    # Generate ~220 organic curved botanical leaves along twigs & crown cluster
    rng = np.random.default_rng(707)
    leaf_specs = []
    for p0, p1, p2, _, _ in branches:
        for t in np.linspace(0.16, 0.99, 15):
            bx = (1 - t) ** 2 * p0[0] + 2 * (1 - t) * t * p1[0] + t**2 * p2[0]
            by = (1 - t) ** 2 * p0[1] + 2 * (1 - t) * t * p1[1] + t**2 * p2[1]
            tx_dir = 2 * (1 - t) * (p1[0] - p0[0]) + 2 * t * (p2[0] - p1[0])
            ty_dir = 2 * (1 - t) * (p1[1] - p0[1]) + 2 * t * (p2[1] - p1[1])
            base_ang = math.atan2(ty_dir, tx_dir)
            for side in (-1.0, 1.0):
                ang = base_ang + side * rng.uniform(0.32, 1.15) + rng.uniform(-0.22, 0.22)
                L = rng.uniform(0.11, 0.19)
                W = L * rng.uniform(0.34, 0.44)
                jx = bx + rng.uniform(-0.045, 0.045)
                jy = by + rng.uniform(-0.045, 0.045)
                depth = rng.uniform(0.0, 1.0)
                bend = rng.uniform(-0.18, 0.18)
                leaf_specs.append((depth, jx, jy, ang, L, W, rng.uniform(0.0, 1.0), bend))

    # Add central & mid-crown cluster leaves for a rich, gap-free natural canopy card
    for _ in range(55):
        r_ang = rng.uniform(0, 2 * math.pi)
        r_rad = rng.uniform(0.0, 0.54)
        jx = math.cos(r_ang) * r_rad * 0.90
        jy = math.sin(r_ang) * r_rad * 0.85 + 0.14
        ang = math.atan2(jy + 0.55, jx) + rng.uniform(-0.75, 0.75)
        L = rng.uniform(0.10, 0.18)
        W = L * rng.uniform(0.34, 0.45)
        bend = rng.uniform(-0.18, 0.18)
        leaf_specs.append((rng.uniform(0.05, 1.0), jx, jy, ang, L, W, rng.uniform(0.0, 1.0), bend))

    # Sort back-to-front so overlapping leaves layer naturally
    leaf_specs.sort(key=lambda x: x[0])
    leaf_vein_noise = periodic_fbm(u, v, 40, 40, 3, seed=708)

    for depth, ox, oy, ang, L, W, tint, bend in leaf_specs:
        ca, sa = math.cos(ang), math.sin(ang)
        dx = cx - ox
        dy = cy - oy
        lx = dx * ca + dy * sa
        ly = -dx * sa + dy * ca

        # Graceful natural leaf spine arch
        s_raw = lx / L
        s = torch.clamp(s_raw, 0.0, 1.0)
        ly_bent = ly - bend * L * (s * (1.0 - s))

        # Smooth rounded-base lanceolate leaf profile (zero diamond corner!)
        in_len = (lx >= 0.0) & (lx <= L)
        envelope = torch.pow(torch.clamp(torch.sin(math.pi * torch.pow(s, 0.82)), 0.0, 1.0), 0.75)
        serr = 1.0 + 0.032 * torch.sin(s * 34.0)
        half_w = W * envelope * serr

        # Distance outside curved leaf silhouette (including rounded tip/base cap)
        end_dist = torch.maximum(-lx, lx - L)
        lat_dist = torch.abs(ly_bent) - half_w
        dist = torch.where(in_len, lat_dist, torch.maximum(end_dist, torch.abs(ly_bent)))

        leaf_cov = smoothstep(0.004, -0.0025, dist)
        if not torch.any(leaf_cov > 0.01):
            continue

        # Botanical shading: delicate midrib, soft feathered side veins, sunlit depth gradient
        midrib = torch.exp(-((ly_bent / (W * 0.08)) ** 2)) * 0.11 * (1.0 - 0.5 * s)
        vein_coord = torch.abs(ly_bent) * 1.6 - lx * 0.65
        veins = torch.pow(torch.clamp(torch.cos(vein_coord * 58.0), 0.0, 1.0), 7.0) * 0.05 * (1.0 - torch.abs(ly_bent) / (W + 1e-4))
        shade = 0.54 + 0.48 * depth + 0.14 * s - 0.12 * torch.clamp(torch.abs(ly_bent) / (half_w + 1e-4), 0.0, 1.0)
        shade = shade * (0.90 + 0.20 * leaf_vein_noise)

        c_dark = torch.tensor([0.11, 0.24, 0.08], device=device)
        c_mid = torch.tensor([0.22, 0.44, 0.13], device=device)
        c_sun = torch.tensor([0.39, 0.60, 0.19], device=device)
        base_leaf = c_dark * (1.0 - tint) + c_mid * tint
        base_leaf = base_leaf * (1.0 - 0.48 * depth) + c_sun * (0.48 * depth)

        leaf_rgb = base_leaf.view(1, 1, 3) * shade[..., None] + torch.tensor([0.14, 0.22, 0.06], device=device).view(1, 1, 3) * (midrib + veins)[..., None]
        leaf_rgb = torch.clamp(leaf_rgb, 0.0, 1.0)

        # Ambient occlusion shadow cast onto deeper leaves
        ao_shadow = smoothstep(0.028, 0.0, dist) * 0.28 * alpha
        rgb = rgb * (1.0 - ao_shadow[..., None])

        rgb = leaf_rgb * leaf_cov[..., None] + rgb * (1.0 - leaf_cov[..., None])
        alpha = torch.maximum(alpha, leaf_cov)

    alpha_out = torch.where(alpha > 0.5, torch.ones_like(alpha), torch.zeros_like(alpha))

    # Color bleed / dilation into alpha == 0 pixels to eliminate mipmap black fringes!
    bleed_rgb = rgb.permute(2, 0, 1)[None]
    bleed_mask = (alpha_out > 0.5).float()[None, None]
    for _ in range(20):
        dil_rgb = F.max_pool2d(bleed_rgb * bleed_mask, kernel_size=3, stride=1, padding=1)
        dil_m = F.max_pool2d(bleed_mask, kernel_size=3, stride=1, padding=1)
        fill = (bleed_mask < 0.5) & (dil_m > 0.5)
        bleed_rgb = torch.where(fill, dil_rgb, bleed_rgb)
        bleed_mask = torch.maximum(bleed_mask, dil_m)
    rgb_final = bleed_rgb[0].permute(1, 2, 0)
    bg_leaf = torch.tensor([0.20, 0.36, 0.12], device=device).view(1, 1, 3)
    rgb_final = torch.where(bleed_mask[0, 0, ..., None] > 0.5, rgb_final, bg_leaf)

    rgba = torch.cat((rgb_final, alpha_out[..., None]), dim=-1)
    save_png(rgba, OUT_DIR / "foliage_leaf_diff.png", "RGBA")

    # --- 2. Fissured Tree Bark (bark_diff.png, bark_nor.png) ---
    # 100% seamless multi-scale domain-warped vertical ridged bark (zero Voronoi boundary cuts)
    warp_u = periodic_fbm(u, v, 8, 3, 4, seed=710) - 0.5
    warp_v = periodic_fbm(u, v, 6, 4, 3, seed=715) - 0.5
    uw = (u + 0.08 * warp_u) % 1.0
    vw = (v + 0.03 * warp_v) % 1.0

    # Deep vertical bark fissures via absolute-ridged Perlin waves
    r1 = 1.0 - torch.abs(periodic_perlin(uw, vw, 14, 3, seed=711))
    r2 = 1.0 - torch.abs(periodic_perlin(uw, vw, 28, 6, seed=712))
    r3 = 1.0 - torch.abs(periodic_perlin(uw, vw, 56, 12, seed=713))
    furrow_field = torch.clamp(r1 * 0.55 + r2 * 0.30 + r3 * 0.15, 0.0, 1.0)
    plate_height = smoothstep(0.32, 0.78, furrow_field)

    # Fibrous vertical wood grain + subtle horizontal lenticel rings
    fibers = periodic_fbm(uw, vw, 96, 18, 3, seed=714)
    lenticels = periodic_fbm(u, v, 12, 64, 2, seed=716)
    coarse_tonal = periodic_fbm(u, v, 6, 4, 3, seed=717)

    bark_h = plate_height * (0.58 + 0.28 * fibers) + 0.14 * lenticels
    bark_nor = height_to_normal(bark_h, strength=22.0, periodic=True)

    c_crevice = torch.tensor([0.08, 0.06, 0.048], device=device).view(1, 1, 3)
    c_ridge = torch.tensor([0.34, 0.27, 0.21], device=device).view(1, 1, 3)
    c_warm = torch.tensor([0.42, 0.33, 0.24], device=device).view(1, 1, 3)
    c_lichen = torch.tensor([0.35, 0.37, 0.28], device=device).view(1, 1, 3)
    lichen_mask = smoothstep(0.68, 0.82, periodic_fbm(u, v, 8, 8, 3, seed=718)) * plate_height * 0.42

    ridge_col = c_ridge * (1.0 - 0.5 * coarse_tonal[..., None]) + c_warm * (0.5 * coarse_tonal[..., None])
    bark_col = c_crevice * (1.0 - plate_height[..., None]) + ridge_col * plate_height[..., None]
    bark_col = bark_col * (0.76 + 0.40 * fibers[..., None]) * (0.90 + 0.18 * lenticels[..., None])
    bark_col = bark_col * (1.0 - lichen_mask[..., None]) + c_lichen * lichen_mask[..., None]

    save_png(bark_col, OUT_DIR / "bark_diff.png", "RGB")
    save_png(bark_nor, OUT_DIR / "bark_nor.png", "RGB")


def build_brake_rotor(device: torch.device, res: int = 1024) -> None:
    """Radial brushed steel / carbon-ceramic cross-drilled brake rotor (diff, nor, rough)."""
    u, v = make_grid(res, device)
    dx = u - 0.5
    dy = 0.5 - v
    r = torch.sqrt(dx * dx + dy * dy + 1e-10)
    theta = torch.atan2(dy, dx)  # [-pi, pi]

    # Radial zones
    in_hub = r < 0.215
    in_slot = (r >= 0.215) & (r < 0.232)
    in_face = (r >= 0.232) & (r <= 0.476)
    in_outer = r > 0.476

    # Brushed concentric radial lathe grooves + subtle carbon-ceramic matrix weave
    groove_jitter = periodic_fbm(u, v, 48, 48, 3, seed=801)
    concentric = 0.5 + 0.5 * torch.sin(r * 1150.0 + groove_jitter * 2.4)
    fine_lathe = 0.5 + 0.5 * torch.sin(r * 2400.0 + groove_jitter * 1.1)
    sic_weave = 0.5 + 0.5 * torch.sin(u * 180.0 * math.pi) * torch.sin(v * 180.0 * math.pi)

    # Cross-drilled curved spoke cooling holes: 20 spokes x 4 staggered holes along curved arc
    n_spokes = 20
    hole_mask = torch.zeros_like(r)
    hole_chamfer = torch.zeros_like(r)
    hole_depth = torch.zeros_like(r)

    radii = [0.268, 0.324, 0.382, 0.438]
    hole_rad = 0.0135
    for k in range(n_spokes):
        base_a = (2.0 * math.pi * k) / n_spokes
        for j, rr in enumerate(radii):
            ang = base_a + j * 0.145  # classic Brembo curved drill arc
            hx = rr * math.cos(ang)
            hy = rr * math.sin(ang)
            hd = torch.sqrt((dx - hx) ** 2 + (dy - hy) ** 2 + 1e-10)
            # Inner bore + smooth bevel chamfer
            in_bore = smoothstep(hole_rad * 0.92, hole_rad * 0.72, hd)
            chamfer = smoothstep(hole_rad * 1.38, hole_rad * 0.85, hd)
            hole_mask = torch.maximum(hole_mask, in_bore)
            hole_chamfer = torch.maximum(hole_chamfer, chamfer)
            hole_depth = torch.maximum(hole_depth, smoothstep(hole_rad * 1.38, hole_rad * 0.65, hd))

    # Hub mounting bolts (10 around r = 0.165)
    bolt_bump = torch.zeros_like(r)
    for k in range(10):
        ang = (2.0 * math.pi * k) / 10.0
        bx = 0.165 * math.cos(ang)
        by = 0.165 * math.sin(ang)
        bd = torch.sqrt((dx - bx) ** 2 + (dy - by) ** 2 + 1e-10)
        bolt_bump = torch.maximum(bolt_bump, smoothstep(0.018, 0.008, bd))

    # Heightfield
    face_h = 0.72 + 0.045 * concentric + 0.025 * fine_lathe + 0.015 * sic_weave
    face_h = face_h - 0.58 * hole_depth
    hub_h = 0.56 + 0.16 * bolt_bump
    height = torch.where(in_face, face_h, torch.where(in_hub, hub_h, torch.full_like(r, 0.25)))
    normal = height_to_normal(height, strength=16.0, periodic=False)

    # Albedo: carbon-ceramic satin metallic dark gunmetal-silver with subtle heat-tempered band
    heat_band = torch.exp(-(((r - 0.355) / 0.075) ** 2))
    face_col = torch.stack(
        (
            0.39 + 0.09 * concentric + 0.03 * heat_band + 0.04 * sic_weave,
            0.39 + 0.09 * concentric + 0.01 * heat_band + 0.04 * sic_weave,
            0.41 + 0.09 * concentric - 0.02 * heat_band + 0.04 * sic_weave,
        ),
        dim=-1,
    )
    bore_col = torch.tensor([0.05, 0.05, 0.06], device=device).view(1, 1, 3)
    hub_col = torch.tensor([0.14, 0.15, 0.17], device=device).view(1, 1, 3) + 0.20 * bolt_bump[..., None]
    edge_col = torch.tensor([0.08, 0.08, 0.09], device=device).view(1, 1, 3)

    col = torch.where(in_face[..., None], face_col, torch.where(in_hub[..., None], hub_col, edge_col))
    col = col * (1.0 - hole_mask[..., None]) + bore_col * hole_mask[..., None]
    col = torch.where(in_slot[..., None], edge_col, col)

    # Roughness: swept disc is semi-metallic brushed (0.24..0.38), drilled bores & hub matte (0.70..0.90)
    face_rough = 0.24 + 0.12 * (1.0 - concentric) + 0.05 * sic_weave
    rough = torch.where(in_face, face_rough, torch.full_like(r, 0.62))
    rough = torch.clamp(rough + 0.55 * hole_mask - 0.14 * bolt_bump * in_hub.float(), 0.20, 0.94)

    save_png(col, OUT_DIR / "rotor_diff.png", "RGB")
    save_png(normal, OUT_DIR / "rotor_nor.png", "RGB")
    save_png(rough, OUT_DIR / "rotor_rough.png", "L")


def main() -> None:
    t0 = time.time()
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    device = get_device()

    log("Synthesizing 2x2 aerospace carbon fiber twill...")
    build_carbon_twill(device, 1024)

    log("Synthesizing 512x512 multi-scale metallic car-paint flakes...")
    build_metallic_flakes(device, 512)

    log("Synthesizing charcoal Alcantara microsuede...")
    build_alcantara(device, 1024)

    log("Synthesizing matte-carbon motorsport suit fabric...")
    build_suit_fabric(device, 1024)

    log("Synthesizing wet-asphalt puddle mask...")
    build_puddle_mask(device, 1024)

    log("Synthesizing weathered FIA rumble-strip kerb...")
    build_kerb(device, 1024)

    log("Synthesizing RGBA botanical foliage cluster & fissured bark...")
    build_foliage_and_bark(device, 1024)

    log("Synthesizing cross-drilled carbon-ceramic brake rotor...")
    build_brake_rotor(device, 1024)

    if device.type == "cuda":
        torch.cuda.synchronize()

    pngs = sorted(OUT_DIR.glob("*.png"))
    with zipfile.ZipFile(ZIP_PATH, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        for p in pngs:
            zf.write(p, arcname=p.name)

    elapsed = time.time() - t0
    log(f"Generated {len(pngs)} PNGs into {OUT_DIR} and archived {ZIP_PATH} ({ZIP_PATH.stat().st_size} bytes) in {elapsed:.2f}s")


if __name__ == "__main__":
    main()
