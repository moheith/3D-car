# Apex Sovereign GT

Zero-bundler Three.js (r186) Grand Prix driving & track telemetry simulation, served directly as native browser ES modules at **`https://car.moheith.tech`**.

## Quick Start

- **Windows one-click launch:** double-click [`PLAY_GAME.bat`](PLAY_GAME.bat) (starts `run_game.py` and opens Chrome/Edge with `--force_high_performance_gpu` + ANGLE D3D11).
- **CLI local server:**
  ```bash
  python run_game.py                 # http://localhost:8080/index.html (auto-opens dGPU window)
  python run_game.py --no-browser    # headless server only
  python run_game.py --port 8000     # custom port
  ```
- **Static hosting (GitHub Pages):** push to `main`. `.nojekyll` and `CNAME` (`car.moheith.tech`) are already configured. No build step required.

## Controls

| Action | Input |
| :--- | :--- |
| Throttle / Brake / Steer | `W`/`S`/`A`/`D` or Arrow Keys |
| Handbrake | `Space` |
| Shift Up / Down | `E` / `Q` |
| Manual / Auto Gearbox | `M` |
| Cycle Camera | `C` (`CHASE`, `COCKPIT`, `V8 BAY`, `BONNET`, `ORBIT`) |
| Toggle Engine Bay / Frunk | `H` |
| Exit / Enter Car (Walk Mode) | `F` |
| Reset Car | `R` |
| Free Orbit / Zoom | Right-click drag / Mouse wheel |

## Graphics Presets & URL Overrides

Presets are selectable in the in-game Settings dock or via URL query flags:

- `?quality=auto|god|ultra|high|medium|low|potato`
- `?gpu=high-performance|low-power` (aliases: `dgpu`, `igpu`, `high`, `low`)

`auto` classifies the active GPU/CPU/RAM adapter and falls back cleanly on integrated or software renderers (`potato`). `GOD` enables time-sliced `HalfFloatType` `CubeCamera` car reflections, planar wet-road reflections, full shadows, bloom/SMAA, and micro-culled reflection passes.

## Project Layout

```text
index.html                  # Zero-bundler entry point + importmap -> ./src/main.js
run_game.py                 # Local HTTP server (explicit MIME types, dGPU launcher)
PLAY_GAME.bat               # Windows launcher
CNAME / .nojekyll           # GitHub Pages custom domain (car.moheith.tech)

assets/models/              # Runtime GLB assets (Draco + Meshopt)
  apex_gt_master.glb        # Player GT chassis, cockpit, V8 bay & frunk
  ferrari_ai_base.glb       # Lightweight GT3 rival chassis
  Character_Human.glb       # 67-bone skinned walking character
  driver_seated.glb         # 67-bone skinned seated driver
  crowd_personas.glb        # 6 instanced spectator/marshal/mechanic poses

lib/                        # Vendored Three.js r186, addons, HDRIs & PBR textures

src/
  main.js                   # App bootstrap, WebGL lifecycle, main loop & input wiring
  contracts.js              # Backwards-compatible barrel re-exporting src/core/*
  core/
    math.js                 # Shared math & formatting helpers
    constants.js            # Circuit, vehicle, weather, graphics & rival configs
    sim-bus.js              # Error-isolated event/state bus (SIM_EVENTS)
    track.js                # Spline geometry, surface queries & terrain height
    collision.js            # Zero-GC 2D AABB/OBB collision solvers
    assets.js               # Shared singleton DRACOLoader/GLTFLoader & texture utils
  app/
    settings.js             # GPU classification, preset normalization & persistence
    camera.js               # Zero-GC walking + 5 driving camera rigs
  env/
    textures.js             # Procedural Canvas2D & PBR circuit texture generators
    geometries.js           # Procedural terrain, road, foliage, crowd & barrier builders
  environment.js            # Weather, HDRI lighting, entities, trees & GPU particles
  shaders/
    glsl-sources.js         # Post-process vignette & exhaust plasma GLSL sources
  shaders.js                # PBR hooks, rain/wetness, reflections & post pipeline
  hud/
    styles.js               # Matte-carbon HUD stylesheet module
  hud.js                    # Telemetry HUD, radar minimap, shift LEDs & settings dock
  entities.js               # Player car loader, paint/lighting/hoods & cockpit cluster
  engine-bay.js             # Animated 3.9L twin-turbo V8, frunk & exhaust plasma
  character.js              # Seated IK driver & ground-footed walking controller
  physics.js                # Pacejka tire model, aero, suspension & gearbox
  ai-racers.js              # 4 GT3 AI rivals, racing line, overtakes & animated drivers
  audio.js                  # Procedural V8 Web Audio synthesizer & weather acoustics

blender_scripts/            # Offline Blender builders & Cycles verification scripts
  sources/                  # Raw source GLBs (ferrari.glb, readyplayer.me.glb)
colab_pipeline/             # Offline PBR texture bakers, addon vendoring & smoke tests
```

## Headless Checks

```bash
node colab_pipeline/smoke_test_addons.mjs
```
