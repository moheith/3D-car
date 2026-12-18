"""Verify offline Three.js r186 addons, Poly Haven 2K HDRIs, and generated PBR textures."""

from __future__ import annotations

import hashlib
import re
from pathlib import Path

import numpy as np
from PIL import Image


ADDONS_DIR = Path("lib/addons")
TEX_DIR = Path("lib/textures/generated")

REQUIRED_TEXTURES = {
    "carbon_diff.png": (1024, 1024, "RGB"),
    "carbon_nor.png": (1024, 1024, "RGB"),
    "carbon_rough.png": (1024, 1024, "L"),
    "flake_nor.png": (512, 512, "RGB"),
    "alcantara_diff.png": (1024, 1024, "RGB"),
    "alcantara_nor.png": (1024, 1024, "RGB"),
    "alcantara_rough.png": (1024, 1024, "L"),
    "suit_diff.png": (1024, 1024, "RGB"),
    "suit_nor.png": (1024, 1024, "RGB"),
    "suit_rough.png": (1024, 1024, "L"),
    "puddle_mask.png": (1024, 1024, "L"),
    "kerb_diff.png": (1024, 1024, "RGB"),
    "kerb_nor.png": (1024, 1024, "RGB"),
    "kerb_rough.png": (1024, 1024, "L"),
    "foliage_leaf_diff.png": (1024, 1024, "RGBA"),
    "bark_diff.png": (1024, 1024, "RGB"),
    "bark_nor.png": (1024, 1024, "RGB"),
    "rotor_diff.png": (1024, 1024, "RGB"),
    "rotor_nor.png": (1024, 1024, "RGB"),
    "rotor_rough.png": (1024, 1024, "L"),
}

REQUIRED_ADDONS = [
    "postprocessing/EffectComposer.js",
    "postprocessing/RenderPass.js",
    "postprocessing/ShaderPass.js",
    "postprocessing/MaskPass.js",
    "postprocessing/UnrealBloomPass.js",
    "postprocessing/SMAAPass.js",
    "postprocessing/OutputPass.js",
    "shaders/CopyShader.js",
    "shaders/LuminosityHighPassShader.js",
    "shaders/SMAAShader.js",
    "shaders/VignetteShader.js",
    "objects/Sky.js",
    "objects/Lensflare.js",
    "libs/meshopt_decoder.module.js",
    "libs/draco/gltf/draco_decoder.js",
    "libs/draco/gltf/draco_decoder.wasm",
    "libs/draco/gltf/draco_wasm_wrapper.js",
    "loaders/KTX2Loader.js",
    "loaders/DRACOLoader.js",
    "loaders/GLTFLoader.js",
]

IMPORT_RE = re.compile(r"""(?:import|export)\s+(?:[\s\S]*?)\s+from\s+['"]([^'"]+)['"]""")
SIDE_EFFECT_RE = re.compile(r"""import\s+['"]([^'"]+)['"]""")
DYN_IMPORT_RE = re.compile(r"""import\s*\(\s*['"]([^'"]+)['"]\s*\)""")
NEW_URL_RE = re.compile(r"""new\s+URL\s*\(\s*['"]([^'"]+)['"]\s*,\s*import\.meta\.url\s*\)""")


def verify_addons() -> None:
    print("=== ADDONS VERIFICATION ===")
    for req in REQUIRED_ADDONS:
        p = ADDONS_DIR / req
        assert p.exists(), f"Missing required addon: {p}"

    bare_specifiers: set[tuple[str, str]] = set()
    missing_refs: list[tuple[str, str]] = []
    js_files = sorted(ADDONS_DIR.rglob("*.js"))
    block_comment_re = re.compile(r"/\*[\s\S]*?\*/")
    line_comment_re = re.compile(r"//[^\n]*")
    for p in js_files:
        rel = p.relative_to(ADDONS_DIR).as_posix()
        txt = p.read_text(encoding="utf-8", errors="replace")
        code_only = line_comment_re.sub("", block_comment_re.sub("", txt))
        for rx in (IMPORT_RE, SIDE_EFFECT_RE, DYN_IMPORT_RE):
            for m in rx.finditer(code_only):
                spec = m.group(1)
                if spec.startswith("."):
                    if not (p.parent / spec).resolve().exists():
                        missing_refs.append((rel, spec))
                else:
                    bare_specifiers.add((rel, spec))
        for m in NEW_URL_RE.finditer(code_only):
            spec = m.group(1)
            if spec.startswith("."):
                if not (p.parent / spec).resolve().exists():
                    missing_refs.append((rel, f"URL:{spec}"))

    non_three = [b for b in bare_specifiers if b[1] != "three"]
    print(f"Total JS modules in lib/addons/: {len(js_files)}")
    print(f"Bare specifiers: {sorted({b[1] for b in bare_specifiers})}")
    assert not non_three, f"Unexpected non-'three' bare imports: {non_three}"
    assert not missing_refs, f"Missing relative dependencies: {missing_refs}"
    print("All relative imports and asset URLs verified: 0 missing.")


def verify_hdris() -> None:
    print("\n=== HDRIS VERIFICATION ===")
    for name in ("puresky_2k.hdr", "sunset_2k.hdr", "night_2k.hdr"):
        p = Path("lib") / name
        assert p.exists(), f"Missing HDRI: {p}"
        raw = p.read_bytes()
        header = raw[:256].decode("latin1", errors="replace").splitlines()[:5]
        md5 = hashlib.md5(raw).hexdigest()
        assert header[0].startswith("#?RADIANCE"), f"Invalid Radiance header in {p}: {header[0]}"
        print(f"{name}: {len(raw):,} bytes, md5={md5}, lines={header[:4]}")


def verify_textures() -> None:
    print("\n=== GENERATED TEXTURES VERIFICATION ===")
    if not TEX_DIR.exists():
        print("lib/textures/generated/ does not exist yet.")
        return
    for name, (exp_w, exp_h, exp_mode) in REQUIRED_TEXTURES.items():
        p = TEX_DIR / name
        assert p.exists(), f"Missing texture: {p}"
        im = Image.open(p)
        assert im.size == (exp_w, exp_h), f"{name} size {im.size} != {(exp_w, exp_h)}"
        assert im.mode == exp_mode, f"{name} mode {im.mode} != {exp_mode}"
        arr = np.asarray(im, dtype=np.float32)

        extra = ""
        if name == "flake_nor.png":
            mean_rgb = arr.mean(axis=(0, 1))
            assert 125 <= mean_rgb[0] <= 131 and 125 <= mean_rgb[1] <= 131 and mean_rgb[2] >= 248, (
                f"flake_nor mean {mean_rgb} not centered near (128,128,255)"
            )
            # Check 2D FFT of R channel for any grid spikes
            fft_mag = np.abs(np.fft.fft2(arr[..., 0] - arr[..., 0].mean()))
            fft_mag[0, 0] = 0.0
            peak_ratio = float(fft_mag.max() / (fft_mag.mean() + 1e-6))
            extra = f", meanRGB=({mean_rgb[0]:.1f},{mean_rgb[1]:.1f},{mean_rgb[2]:.1f}), fftPeak/Mean={peak_ratio:.1f}"
        elif name == "foliage_leaf_diff.png":
            alpha = arr[..., 3] / 255.0
            solid_frac = float((alpha > 0.5).mean())
            assert 0.25 <= solid_frac <= 0.85, f"foliage alpha coverage unusual: {solid_frac:.3f}"
            extra = f", alpha>0.5={solid_frac*100:.1f}%"
        elif name == "puddle_mask.png":
            wet_frac = float((arr > 128).mean())
            extra = f", wet>0.5={wet_frac*100:.1f}%"
        elif name.endswith("_nor.png"):
            mean_rgb = arr.mean(axis=(0, 1))
            extra = f", meanRGB=({mean_rgb[0]:.1f},{mean_rgb[1]:.1f},{mean_rgb[2]:.1f})"
        else:
            extra = f", range=[{arr.min():.0f},{arr.max():.0f}]"

        # Check tileable seam continuity relative to interior neighbor gradient
        if name not in ("foliage_leaf_diff.png", "rotor_diff.png", "rotor_nor.png", "rotor_rough.png"):
            seam_lr = float(np.abs(arr[:, 0] - arr[:, -1]).mean())
            int_lr = float(np.abs(arr[:, 1:] - arr[:, :-1]).mean())
            seam_tb = float(np.abs(arr[0, :] - arr[-1, :]).mean())
            int_tb = float(np.abs(arr[1:, :] - arr[:-1, :]).mean())
            extra += f", seam/int_LR={seam_lr/(int_lr+1e-3):.2f}, seam/int_TB={seam_tb/(int_tb+1e-3):.2f}"

        print(f"{name:22s} {im.size[0]}x{im.size[1]} {im.mode:4s} {p.stat().st_size:8,d} B{extra}")


if __name__ == "__main__":
    verify_addons()
    verify_hdris()
    verify_textures()
