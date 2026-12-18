"""Vendor Three.js r186 (0.186.0) ES modules & decoder assets into lib/addons/.

Downloads the requested postprocessing, shader, object, loader, and decoder
artifacts from jsDelivr, then recursively inspects every downloaded JS file for
static/dynamic ES module imports and `new URL('...', import.meta.url)` asset
references so every local dependency resolves with zero 404s offline.
"""

from __future__ import annotations

import re
import urllib.request
from pathlib import Path

BASE_URL = "https://cdn.jsdelivr.net/npm/three@0.186.0/examples/jsm/"
ADDONS_DIR = Path("lib/addons")

SEED_FILES = [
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
    "libs/draco/draco_decoder.js",
    "libs/draco/draco_decoder.wasm",
    "libs/draco/draco_wasm_wrapper.js",
    "libs/draco/gltf/draco_decoder.js",
    "libs/draco/gltf/draco_decoder.wasm",
    "libs/draco/gltf/draco_wasm_wrapper.js",
    "loaders/KTX2Loader.js",
    "loaders/DRACOLoader.js",
    "loaders/GLTFLoader.js",
]

# Relative import/export/URL patterns inside ES modules
IMPORT_FROM_RE = re.compile(r"""(?:import|export)\s+[^'"]*?\sfrom\s+['"](\.\.?/[^'"]+)['"]""")
SIDE_EFFECT_IMPORT_RE = re.compile(r"""import\s+['"](\.\.?/[^'"]+)['"]""")
DYNAMIC_IMPORT_RE = re.compile(r"""import\s*\(\s*['"](\.\.?/[^'"]+)['"]\s*\)""")
NEW_URL_RE = re.compile(r"""new\s+URL\s*\(\s*['"](\.\.?/[^'"]+)['"]\s*,\s*import\.meta\.url\s*\)""")


def download_file(rel_path: str) -> Path:
    rel_posix = rel_path.replace("\\", "/")
    dest = ADDONS_DIR / rel_posix
    dest.parent.mkdir(parents=True, exist_ok=True)
    url = BASE_URL + rel_posix
    req = urllib.request.Request(url, headers={"User-Agent": "ApexSovereign/1.0"})
    with urllib.request.urlopen(req, timeout=45) as resp:
        data = resp.read()
    dest.write_bytes(data)
    print(f"[vendor] {rel_posix} ({len(data)} bytes)")
    return dest


def resolve_rel(current_rel: str, target_rel: str) -> str:
    parent = Path(current_rel).parent
    # Compute normalized posix path relative to examples/jsm/
    combined = (Path("examples/jsm") / parent / target_rel).as_posix()
    parts: list[str] = []
    for part in combined.split("/"):
        if part in ("", "."):
            continue
        if part == "..":
            parts.pop()
        else:
            parts.append(part)
    norm = "/".join(parts)
    if not norm.startswith("examples/jsm/"):
        raise ValueError(f"Escaped examples/jsm/: {current_rel} -> {target_rel} => {norm}")
    return norm[len("examples/jsm/") :]


def extract_refs(js_text: str, rel_path: str) -> list[str]:
    refs: list[str] = []
    for rx in (IMPORT_FROM_RE, SIDE_EFFECT_IMPORT_RE, DYNAMIC_IMPORT_RE, NEW_URL_RE):
        for m in rx.finditer(js_text):
            refs.append(resolve_rel(rel_path, m.group(1)))
    return refs


def main() -> None:
    queue = list(SEED_FILES)
    seen: set[str] = set()
    all_edges: list[tuple[str, str]] = []

    while queue:
        rel = queue.pop(0)
        if rel in seen:
            continue
        seen.add(rel)
        dest = download_file(rel)
        if rel.endswith(".js"):
            text = dest.read_text(encoding="utf-8", errors="replace")
            for dep in extract_refs(text, rel):
                all_edges.append((rel, dep))
                if dep not in seen:
                    queue.append(dep)

    # Also ensure KTX2 basis transcoder files exist if KTX2Loader references basis/
    ktx2_path = ADDONS_DIR / "loaders/KTX2Loader.js"
    if ktx2_path.exists():
        ktx_text = ktx2_path.read_text(encoding="utf-8", errors="replace")
        if "basis" in ktx_text:
            for extra in ("libs/basis/basis_transcoder.js", "libs/basis/basis_transcoder.wasm"):
                if extra not in seen:
                    seen.add(extra)
                    download_file(extra)

    # Final verification pass: every relative reference in every .js file exists on disk
    missing: list[tuple[str, str]] = []
    js_count = 0
    for js_file in sorted(ADDONS_DIR.rglob("*.js")):
        js_count += 1
        rel = js_file.relative_to(ADDONS_DIR).as_posix()
        text = js_file.read_text(encoding="utf-8", errors="replace")
        for dep in extract_refs(text, rel):
            if not (ADDONS_DIR / dep).exists():
                missing.append((rel, dep))

    if missing:
        raise RuntimeError(f"Missing relative dependencies: {missing}")
    print(f"[vendor] SUCCESS: {len(seen)} files vendored ({js_count} JS modules), 0 missing dependencies.")


if __name__ == "__main__":
    main()
