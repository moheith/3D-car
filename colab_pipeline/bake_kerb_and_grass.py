"""Colab Pro L4 GPU PBR Baker — Photorealistic 2K FIA Precast Concrete Kerb & Lush Circuit Grass.

Downloads CC0 2K photogrammetry scans from Poly Haven (`brushed_concrete_03` + `grass_ground`),
then composites on GPU (PyTorch CUDA on Colab Pro L4, CPU fallback):
  1. `kerb_diff.png` / `kerb_nor.png` / `kerb_rough.png` (2048x2048 seamless tileable):
     - Real 2K brushed concrete aggregate micro-grain + tangent-space normal map
     - 4 precast FIA concrete slabs per 6m V-repeat (Red / White / Red / White)
     - Deep chamfered mortar expansion joints + subtle FIA drainage flutes
     - Physically realistic paint chipping ONLY along high-wear concrete crests & inner track bevel
     - Directional longitudinal race-tire rubber streaks along the inner racing edge (zero Perlin clouds!)
  2. `grass_diff.jpg` / `grass_nor.jpg` / `grass_rough.jpg` (2048x2048 seamless tileable):
     - Real 2K photogrammetry turf (`grass_ground`) color-calibrated to vibrant Italian Autodromo turf
"""

from __future__ import annotations

import io
import json
import math
import os
import urllib.request
from pathlib import Path

import numpy as np
from PIL import Image

try:
    import torch
    import torch.nn.functional as F
    DEVICE = torch.device("cuda" if torch.cuda.is_available() else "cpu")
except Exception:
    torch = None
    F = None
    DEVICE = None

SIZE = 2048
UA = {"User-Agent": "ApexSovereignGT/2.0 (CC0 Texture Baker)"}


def fetch_json(url: str) -> dict:
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.loads(resp.read().decode("utf-8"))


def download_image(url: str, size: int = SIZE, mode: str = "RGB") -> np.ndarray:
    print(f"Downloading {url} ...")
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=60) as resp:
        raw = resp.read()
    im = Image.open(io.BytesIO(raw)).convert(mode)
    if im.size != (size, size):
        im = im.resize((size, size), Image.Resampling.LANCZOS)
    return np.asarray(im, dtype=np.float32) / 255.0


def pick_polyhaven_url(files_json: dict, map_key: str, res: str = "2k") -> str:
    node = files_json[map_key][res]
    for fmt in ("png", "jpg"):
        if fmt in node and "url" in node[fmt]:
            return node[fmt]["url"]
    first_fmt = next(iter(node.values()))
    return first_fmt["url"]


def to_tensor(arr: np.ndarray) -> "torch.Tensor":
    return torch.from_numpy(arr.astype(np.float32)).to(DEVICE)


def periodic_blur_2d(field: "torch.Tensor", sigma_x: float, sigma_y: float) -> "torch.Tensor":
    """Separable circular-padded Gaussian blur on GPU for seamless tileable streaks/AO."""
    t = field.unsqueeze(0).unsqueeze(0)
    if sigma_y > 0.2:
        ky = max(3, int(round(sigma_y * 3.0)) * 2 + 1)
        yy = torch.arange(ky, device=DEVICE, dtype=torch.float32) - (ky - 1) * 0.5
        wy = torch.exp(-0.5 * (yy / sigma_y) ** 2)
        wy = (wy / wy.sum()).view(1, 1, ky, 1)
        py = ky // 2
        t = F.pad(t, (0, 0, py, py), mode="circular")
        t = F.conv2d(t, wy)
    if sigma_x > 0.2:
        kx = max(3, int(round(sigma_x * 3.0)) * 2 + 1)
        xx = torch.arange(kx, device=DEVICE, dtype=torch.float32) - (kx - 1) * 0.5
        wx = torch.exp(-0.5 * (xx / sigma_x) ** 2)
        wx = (wx / wx.sum()).view(1, 1, 1, kx)
        px = kx // 2
        t = F.pad(t, (px, px, 0, 0), mode="circular")
        t = F.conv2d(t, wx)
    return t[0, 0]


def height_to_normal(height: "torch.Tensor", strength: float = 2.0) -> "torch.Tensor":
    """Compute tileable OpenGL tangent-space normal (+X right, +Y up, +Z out) from height."""
    # Image Y runs top->bottom; in OpenGL UV space +V goes bottom->top, so dH/dv = -(H(y+1) - H(y-1))/2
    dx = (torch.roll(height, -1, dims=1) - torch.roll(height, 1, dims=1)) * 0.5
    dy = -(torch.roll(height, -1, dims=0) - torch.roll(height, 1, dims=0)) * 0.5
    nx = -dx * strength
    ny = -dy * strength
    nz = torch.ones_like(height)
    inv_len = torch.rsqrt(nx * nx + ny * ny + nz * nz + 1e-8)
    return torch.stack((nx * inv_len, ny * inv_len, nz * inv_len), dim=-1)


def reoriented_normal_blend(n1: "torch.Tensor", n2: "torch.Tensor") -> "torch.Tensor":
    """Reoriented Normal Mapping (RNM) — preserves full micro-detail on sloped/grooved macro normals."""
    t = torch.stack((n1[..., 0], n1[..., 1], n1[..., 2] + 1.0), dim=-1)
    u = torch.stack((-n2[..., 0], -n2[..., 1], n2[..., 2]), dim=-1)
    dot_tu = (t * u).sum(dim=-1, keepdim=True)
    r = t * (dot_tu / (t[..., 2:3] + 1e-6)) - u
    return r / (torch.linalg.norm(r, dim=-1, keepdim=True) + 1e-8)


def bake_fia_kerb(out_dir: Path) -> None:
    print(f"\n=== BAKING 2K FIA PRECAST CONCRETE KERB ON {DEVICE} ===")
    files = fetch_json("https://api.polyhaven.com/files/brushed_concrete_03")
    conc_diff_np = download_image(pick_polyhaven_url(files, "Diffuse", "2k"), SIZE, "RGB")
    conc_nor_np = download_image(pick_polyhaven_url(files, "nor_gl", "2k"), SIZE, "RGB")
    conc_rough_np = download_image(pick_polyhaven_url(files, "Rough", "2k"), SIZE, "L")

    conc_diff = to_tensor(conc_diff_np)
    conc_nor = to_tensor(conc_nor_np) * 2.0 - 1.0
    conc_rough = to_tensor(conc_rough_np)

    # Neutralize raw concrete albedo into clean light architectural concrete gray with crisp pores
    conc_luma = conc_diff[..., 0] * 0.299 + conc_diff[..., 1] * 0.587 + conc_diff[..., 2] * 0.114
    conc_detail = conc_luma - periodic_blur_2d(conc_luma, 36.0, 36.0)
    raw_concrete = torch.clamp(
        torch.stack((
            0.57 + conc_detail * 1.45,
            0.565 + conc_detail * 1.45,
            0.545 + conc_detail * 1.42,
        ), dim=-1),
        0.18, 0.88,
    )

    # Coordinate grids: u in [0,1) across kerb width (0=track edge, 1=grass verge); v in [0,1) along track (6m)
    lin = torch.linspace(0.0, 1.0, SIZE, device=DEVICE, dtype=torch.float32)[:-1]
    lin = torch.cat([lin, torch.tensor([1.0 - 1.0 / SIZE], device=DEVICE)])
    vv, uu = torch.meshgrid(lin, lin, indexing="ij")

    # 1. Precast FIA 4-slab layout along V (Red, White, Red, White -> 1.5m per slab)
    slab_phase = (vv * 4.0) % 1.0
    slab_idx = torch.floor(vv * 4.0).long() % 2
    is_red = (slab_idx == 0).float()

    # Recessed chamfered mortar expansion joints between precast concrete blocks (V seams)
    dist_joint = torch.minimum(slab_phase, 1.0 - slab_phase)
    joint_width = 0.011  # ~16mm real expansion gap per 1.5m precast block
    joint_depth = torch.clamp((joint_width - dist_joint) / joint_width, 0.0, 1.0)
    joint_groove = joint_depth * joint_depth * (3.0 - 2.0 * joint_depth)
    # Subtle micro-bevel chamfer flanking each expansion joint
    chamfer = torch.clamp((joint_width * 2.4 - dist_joint) / (joint_width * 1.4), 0.0, 1.0)
    chamfer = chamfer * chamfer * (3.0 - 2.0 * chamfer) * (1.0 - joint_groove)

    # 2. Authentic FIA ribbed traction / drainage flutes on the top slab (u in [0.16..0.82])
    # 5 gentle transverse traction ribs per slab (20 cycles per 6m tile -> seamless!)
    flute_wave = 0.5 + 0.5 * torch.cos(vv * 20.0 * 2.0 * math.pi)
    flute_profile = torch.pow(flute_wave, 1.35)
    top_deck_mask = (
        torch.clamp((uu - 0.14) / 0.05, 0.0, 1.0)
        * torch.clamp((0.86 - uu) / 0.05, 0.0, 1.0)
    )
    # Slight smooth transition near slab expansion joints so flutes stop cleanly inside each block
    block_interior = torch.clamp((dist_joint - 0.018) / 0.025, 0.0, 1.0)
    flute_h = (flute_profile - 0.5) * 0.24 * top_deck_mask * block_interior

    # Inner & outer chamfered concrete kerb bevel edges along U
    inner_bevel_lip = torch.exp(-((uu - 0.155) / 0.014) ** 2) * 0.08
    outer_bevel_lip = torch.exp(-((uu - 0.845) / 0.014) ** 2) * 0.06

    # Macro height field -> macro normals + AO
    macro_h = flute_h - joint_groove * 0.72 - chamfer * 0.14 + inner_bevel_lip + outer_bevel_lip
    macro_nor = height_to_normal(macro_h, strength=18.0)

    # Combine macro architectural kerb normals with real scanned concrete pore micro-normals via RNM
    conc_nor_scaled = torch.stack((conc_nor[..., 0] * 0.82, conc_nor[..., 1] * 0.82, conc_nor[..., 2]), dim=-1)
    conc_nor_scaled = conc_nor_scaled / (torch.linalg.norm(conc_nor_scaled, dim=-1, keepdim=True) + 1e-8)
    final_nor = reoriented_normal_blend(macro_nor, conc_nor_scaled)

    # 3. Road Paint Colors (Authentic Monza/Imola FIA Rosso & Chalk White road enamel)
    # Concrete micro-grain modulates paint luminance subtly (painted over brushed concrete, NOT plastic!)
    paint_tex_mod = 1.0 + conc_detail * 0.55
    red_paint = torch.stack((
        torch.full_like(uu, 0.74),
        torch.full_like(uu, 0.135),
        torch.full_like(uu, 0.115),
    ), dim=-1) * paint_tex_mod.unsqueeze(-1)
    white_paint = torch.stack((
        torch.full_like(uu, 0.855),
        torch.full_like(uu, 0.845),
        torch.full_like(uu, 0.810),
    ), dim=-1) * paint_tex_mod.unsqueeze(-1)

    painted_col = is_red.unsqueeze(-1) * red_paint + (1.0 - is_red).unsqueeze(-1) * white_paint

    # 4. Physically Grounded Paint Chipping (ONLY along high-wear inner lip, joint edges & flute crests)
    # Uses real concrete pore/grain high-frequency mask -> crisp chipped enamel flakes, ZERO grey clouds!
    g = torch.Generator(device=DEVICE)
    g.manual_seed(4207)
    fine_noise = torch.rand((SIZE, SIZE), generator=g, device=DEVICE)
    fine_chips = periodic_blur_2d(fine_noise, 1.8, 3.2)
    chip_field = (fine_chips - 0.5) * 1.6 + conc_detail * 2.4

    # Wear hotspots: meandering inner track ramp/crest where race tires climb + slab joint lips + flute crests
    u_meander = 0.145 + 0.032 * torch.sin(vv * 2.0 * math.pi + 0.7) + 0.016 * torch.sin(vv * 6.0 * math.pi + 2.1)
    inner_wear = torch.exp(-((uu - u_meander) / 0.068) ** 2) * 0.44 + torch.clamp((0.045 - uu) / 0.045, 0.0, 1.0) * 0.52
    joint_wear = chamfer * 0.48
    crest_wear = torch.clamp(flute_profile - 0.68, 0.0, 1.0) * top_deck_mask * 0.22
    chip_prob = inner_wear + joint_wear + crest_wear
    # Crisp organic paint-flake chipping using high-frequency concrete micro-grain (ZERO straight bands or grey clouds!)
    paint_chip_mask = torch.clamp((chip_prob + chip_field * 0.48 - 0.54) / 0.09, 0.0, 1.0)
    # Raw concrete fills the recessed mortar expansion joint completely
    exposed_concrete = torch.clamp(torch.maximum(paint_chip_mask, joint_groove * 1.15), 0.0, 1.0)

    albedo = painted_col * (1.0 - exposed_concrete.unsqueeze(-1)) + raw_concrete * exposed_concrete.unsqueeze(-1)

    # Darken recessed expansion joints & flute valleys with physical crevice AO
    joint_ao = 1.0 - joint_groove * 0.60 - chamfer * 0.12
    flute_ao = 1.0 - (1.0 - flute_profile) * top_deck_mask * block_interior * 0.11
    albedo = albedo * (joint_ao * flute_ao).unsqueeze(-1)

    # 5. Broad, Soft Racing-Tire Rubber Scuff Ribbons along V (real ~30cm GT3 tire contact patch width!)
    g2 = torch.Generator(device=DEVICE)
    g2.manual_seed(9114)
    broad_scuff = periodic_blur_2d(torch.rand((SIZE, SIZE), generator=g2, device=DEVICE), 42.0, 240.0)
    med_scuff = periodic_blur_2d(torch.rand((SIZE, SIZE), generator=g2, device=DEVICE), 14.0, 110.0)
    s_norm = (broad_scuff - broad_scuff.mean()) / (broad_scuff.std() + 1e-6)
    m_norm = (med_scuff - med_scuff.mean()) / (med_scuff.std() + 1e-6)
    scuff_raw = torch.clamp((s_norm * 0.68 + m_norm * 0.32 - 0.15) / 1.85, 0.0, 1.0)
    # Soft rubber deposit across inner racing-line half of kerb (u in [0.06 .. 0.68]), gently modulated by concrete pores
    apex_zone = torch.clamp((uu - 0.04) / 0.10, 0.0, 1.0) * torch.clamp((0.72 - uu) / 0.36, 0.0, 1.0)
    pore_mod = torch.clamp(0.75 + conc_detail * 1.8, 0.35, 1.15)
    crest_bias = 0.60 + 0.40 * flute_profile
    rubber_mask = torch.clamp(scuff_raw * apex_zone * crest_bias * pore_mod * (1.0 - joint_groove) * 0.62, 0.0, 0.44)

    rubber_col = torch.tensor([0.13, 0.132, 0.14], device=DEVICE).view(1, 1, 3)
    albedo = albedo * (1.0 - rubber_mask.unsqueeze(-1)) + rubber_col * rubber_mask.unsqueeze(-1)

    # 6. Subtle Outer Grass-Verge Soil Dust Blend (ONLY on outer drop edge u > 0.87)
    outer_dust = torch.clamp((uu - 0.86) / 0.14, 0.0, 1.0) ** 1.4
    dust_var = 0.72 + 0.28 * torch.clamp(fine_chips * 1.4, 0.0, 1.0)
    verge_col = torch.tensor([0.26, 0.28, 0.19], device=DEVICE).view(1, 1, 3)
    albedo = albedo * (1.0 - (outer_dust * dust_var * 0.42).unsqueeze(-1)) + verge_col * (outer_dust * dust_var * 0.42).unsqueeze(-1)

    # 7. Physically Calibrated Roughness Map:
    # - Painted enamel road paint: ~0.68..0.80 (micro-concrete modulated)
    # - Chipped raw concrete & mortar joint: ~0.86..0.95
    # - Burnished racing-tire rubber streaks: ~0.46..0.56 (subtle wet/satin sheen!)
    base_rough = torch.clamp(0.68 + (conc_rough - 0.5) * 0.28, 0.56, 0.86)
    rough = base_rough * (1.0 - exposed_concrete) + torch.clamp(conc_rough * 1.05 + 0.10, 0.80, 0.96) * exposed_concrete
    rough = rough * (1.0 - rubber_mask) + 0.48 * rubber_mask
    rough = torch.clamp(rough + joint_groove * 0.12 + outer_dust * 0.08, 0.38, 0.97)

    # Save 2048x2048 PNGs matching GENERATED_TEXTURES paths
    diff_u8 = (torch.clamp(albedo, 0.0, 1.0).cpu().numpy() * 255.0 + 0.5).astype(np.uint8)
    nor_u8 = (torch.clamp(final_nor * 0.5 + 0.5, 0.0, 1.0).cpu().numpy() * 255.0 + 0.5).astype(np.uint8)
    rough_u8 = (torch.clamp(rough, 0.0, 1.0).cpu().numpy() * 255.0 + 0.5).astype(np.uint8)

    out_dir.mkdir(parents=True, exist_ok=True)
    Image.fromarray(diff_u8, mode="RGB").save(out_dir / "kerb_diff.png", optimize=True)
    Image.fromarray(nor_u8, mode="RGB").save(out_dir / "kerb_nor.png", optimize=True)
    Image.fromarray(rough_u8, mode="L").save(out_dir / "kerb_rough.png", optimize=True)
    print(f"Saved 2K FIA kerb PBR maps -> {out_dir}")


def bake_circuit_grass(out_dir: Path) -> None:
    print(f"\n=== BAKING 2K LUSH AUTODROMO GRASS PBR ON {DEVICE} ===")
    files = fetch_json("https://api.polyhaven.com/files/grass_ground")
    diff_np = download_image(pick_polyhaven_url(files, "Diffuse", "2k"), SIZE, "RGB")
    nor_np = download_image(pick_polyhaven_url(files, "nor_gl", "2k"), SIZE, "RGB")
    rough_np = download_image(pick_polyhaven_url(files, "Rough", "2k"), SIZE, "L")

    diff = to_tensor(diff_np)
    nor = to_tensor(nor_np) * 2.0 - 1.0
    rough = to_tensor(rough_np)

    # Remove low-frequency illumination bias so 100m grass plains never show repetitive dark patches!
    mean_c = diff.mean(dim=(0, 1), keepdim=True)
    low_freq = torch.stack([periodic_blur_2d(diff[..., c], 96.0, 96.0) for c in range(3)], dim=-1)
    leveled = torch.clamp(diff - (low_freq - mean_c) * 0.65, 0.0, 1.0)

    # Botanical Italian Circuit Turf color grading:
    # Shift dead dry brown/straw tones into vibrant healthy chlorophyll emerald-green while keeping real soil micro-contrast!
    r, g_ch, b = leveled[..., 0], leveled[..., 1], leveled[..., 2]
    luma = r * 0.299 + g_ch * 0.587 + b * 0.114
    # Blade tips (higher luma) get sunlit warm-meadow green; deeper shaded roots stay deep rich forest/soil green
    tip_mask = torch.clamp((luma - 0.12) / 0.42, 0.0, 1.0)
    graded_r = r * 0.64 + luma * 0.18 + tip_mask * 0.04
    graded_g = g_ch * 1.14 + luma * 0.16 + tip_mask * 0.07
    graded_b = b * 0.54 + luma * 0.09
    graded = torch.clamp(torch.stack((graded_r, graded_g, graded_b), dim=-1), 0.02, 0.92)

    # Subtle micro-blade normal crispness boost
    nor_boost = torch.stack((nor[..., 0] * 1.15, nor[..., 1] * 1.15, nor[..., 2]), dim=-1)
    nor_boost = nor_boost / (torch.linalg.norm(nor_boost, dim=-1, keepdim=True) + 1e-8)
    rough_cal = torch.clamp(rough * 0.92 + 0.08, 0.55, 0.96)

    diff_u8 = (graded.cpu().numpy() * 255.0 + 0.5).astype(np.uint8)
    nor_u8 = (torch.clamp(nor_boost * 0.5 + 0.5, 0.0, 1.0).cpu().numpy() * 255.0 + 0.5).astype(np.uint8)
    rough_u8 = (rough_cal.cpu().numpy() * 255.0 + 0.5).astype(np.uint8)

    out_dir.mkdir(parents=True, exist_ok=True)
    Image.fromarray(diff_u8, mode="RGB").save(out_dir / "grass_diff.jpg", quality=92, optimize=True)
    Image.fromarray(nor_u8, mode="RGB").save(out_dir / "grass_nor.jpg", quality=90, optimize=True)
    Image.fromarray(rough_u8, mode="L").save(out_dir / "grass_rough.jpg", quality=90, optimize=True)
    print(f"Saved 2K Autodromo grass PBR maps -> {out_dir}")


def main() -> None:
    if torch is None:
        raise RuntimeError("PyTorch is required to run bake_kerb_and_grass.py")
    print(f"Running on device: {DEVICE} ({torch.cuda.get_device_name(0) if torch.cuda.is_available() else 'CPU'})")
    out_root = Path(os.environ.get("APEX_BAKE_OUT", "lib/textures"))
    bake_fia_kerb(out_root / "generated")
    bake_circuit_grass(out_root)
    print("\nALL 2K PBR MAPS BAKED SUCCESSFULLY.")


if __name__ == "__main__":
    main()
