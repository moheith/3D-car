/**
 * @file src/main.js
 * @description Flagship Application Bootstrap, Camera Rig, Input Router,
 * Race Progression Coordinator, Particle Triggers, and Main Simulation Loop
 * for Apex Sovereign GT.
 */

import * as THREE from '../lib/three.module.min.js';
import {
    CIRCUIT_CONSTANTS,
    VEHICLE_SPECS,
    WEATHER_PRESETS,
    GRAPHICS_PRESETS,
    DRIVE_MODES,
    SECTOR_GATES,
    TRACK_LENGTH,
    queryTrackSurface,
    SIM_EVENTS,
    SimBus
} from './contracts.js';
import { clamp, expAlpha, wrapAngle } from './core/math.js';
import {
    QUALITY_CYCLE,
    TIER_ORDER,
    readInitialSavedSettings,
    classifyHardwareTier,
    normalizeSettings,
    buildSettingsFromPreset,
    resolveInitialSettings,
    persistSettings
} from './app/settings.js';
import { createCameraRig } from './app/camera.js';
import { createWindshieldRainSystem } from './rain/windshield-rain.js';
import { createShaderSystem } from './shaders.js';
import { createEnvironment } from './environment.js';
import { createPlayerCarEntity, CAR_PAINT_PRESETS } from './entities.js';
import { createEngineBaySystem } from './engine-bay.js';
import { createCharacterSystem } from './character.js';
import { createVehiclePhysics } from './physics.js';
import { createAudioSystem } from './audio.js';
import { createAIRacers } from './ai-racers.js';
import { createHudController } from './hud.js';

const CAMERA_MODES = Object.freeze(['chase', 'cockpit', 'engine', 'hood', 'orbit']);
const HALF_TRACK_LENGTH = TRACK_LENGTH * 0.5;
const S2_ARC_DIST = SECTOR_GATES[1].arcDist;
const S3_ARC_DIST = SECTOR_GATES[2].arcDist;
const PHYSICAL_KEY_NAMES = Object.freeze([
    'w', 's', 'a', 'd', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'space', 'shift', 'e', 'q', 'm'
]);

function nextFrame() {
    return new Promise((resolve) => {
        if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(() => resolve());
        } else {
            setTimeout(resolve, 0);
        }
    });
}

function logWebGLAdapter(renderer) {
    try {
        const gl = renderer.getContext();
        if (!gl) return 'unknown';
        const dbg = gl.getExtension('WEBGL_debug_renderer_info');
        const vendor = dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR);
        const gpu = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
        const label = `${gpu} (${vendor})`;
        console.info(`[APEX SOVEREIGN GT] WEBGL_RENDERER: ${label}`);
        return label;
    } catch {
        return 'unknown';
    }
}

export async function init() {
    if (typeof document === 'undefined' || typeof window === 'undefined') {
        throw new Error('Apex Sovereign GT init() requires a browser DOM environment.');
    }

    const canvas = document.getElementById('webgl-canvas');
    if (!canvas) {
        throw new Error('Missing #webgl-canvas element in index.html.');
    }

    // ------------------------------------------------------------------------
    // 1. SAVED SETTINGS & WEBGL GPU PREFERENCE, RENDERER, SCENE & CAMERA
    // ------------------------------------------------------------------------
    const savedBoot = readInitialSavedSettings();
    const activeGpuPreference = savedBoot.gpuPreference;

    const renderer = new THREE.WebGLRenderer({
        canvas,
        antialias: false,
        powerPreference: activeGpuPreference,
        stencil: false
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    renderer.setSize(window.innerWidth, window.innerHeight, false);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.toneMapping = THREE.AgXToneMapping;
    renderer.toneMappingExposure = 1.08;
    renderer.outputColorSpace = THREE.SRGBColorSpace;

    const webglAdapterLabel = logWebGLAdapter(renderer);
    const isDiscreteAdapter = /nvidia|geforce|\brtx\b|\bgtx\b|quadro|radeon\s*rx|arc\s*a\d/i.test(webglAdapterLabel);
    const isIntegratedAdapter = /intel.*(uhd|hd graphics|iris)|radeon\(tm\)\s*graphics|vega\s*\d|amd radeon graphics|apple m\d/i.test(webglAdapterLabel);
    let localGpuLauncherAvailable = false;

    // Probe local PLAY_GAME.bat / run_game.py launcher so Settings can switch hardware iGPU <-> dGPU live!
    if (typeof window !== 'undefined' && /^(localhost|127\.0\.0\.1)$/i.test(window.location.hostname || '')) {
        fetch('/__apex_gpu_status', { cache: 'no-store' })
            .then((r) => (r.ok ? r.json() : null))
            .then((data) => {
                if (data && data.localLauncher && data.chromiumAvailable) {
                    localGpuLauncherAvailable = true;
                    if (hud && typeof hud.syncSettingsUI === 'function') {
                        hud.syncSettingsUI(activeSettings, getHardwareSnapshot());
                    }
                }
            })
            .catch(() => {});
    }

    let activeGraphicsMode = 'auto';
    let activeGraphicsTier = 'high';
    let activeDprCap = 1.25;
    let activeSettings = resolveInitialSettings(webglAdapterLabel, savedBoot);
    let autoWinFrames = 0;
    let autoWinTime = 0.0;
    let lowFpsStreak = 0;
    let highFpsStreak = 0;
    let shadowUpdateTimer = 0.0;
    let driverIkTimer = 0.0;
    let smokeFps = 60.0;
    let rawFrameMs = 16.67;

    activeGraphicsMode = activeSettings.mode;
    activeGraphicsTier = activeSettings.tier;
    activeDprCap = activeSettings.dpr;

    let hud = null;
    canvas.addEventListener('webglcontextlost', (e) => {
        if (e && typeof e.preventDefault === 'function') e.preventDefault();
        hud?.showBanner('WEBGL GPU CONTEXT LOST — RECOVERING...', '#ef4444', 3.0);
    }, false);
    canvas.addEventListener('webglcontextrestored', () => {
        applySettings(buildSettingsFromPreset('low', activeGraphicsMode, activeGpuPreference), { announce: false, persist: false });
        hud?.showBanner('GPU CONTEXT RESTORED (LOW QUALITY FOR STABILITY)', '#f59e0b', 2.4);
    }, false);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(
        56,
        window.innerWidth / Math.max(1, window.innerHeight),
        0.1,
        2200
    );

    const shaderSystem = createShaderSystem(SimBus);
    const post = shaderSystem.createPostPipeline(renderer, scene, camera);

    let lastSceneCalls = 0;
    let lastSceneTriangles = 0;
    scene.onAfterRender = (r, s, activeCam) => {
        if (activeCam === camera && (activeCam.layers.mask & 1) !== 0) {
            lastSceneCalls = renderer.info.render.calls;
            lastSceneTriangles = renderer.info.render.triangles;
        }
    };

    const computeEffectiveDpr = (settings) => {
        const s = settings || activeSettings;
        const requested = clamp(typeof s?.dpr === 'number' ? s.dpr : activeDprCap, 0.5, 2.0);
        if (s && s.dynamicRes === false) return requested;
        return clamp(Math.min(window.devicePixelRatio || 1, requested), 0.5, 2.0);
    };

    let cubeRenderTarget = null;
    let cubeCamera = null;
    let cubeCurrentSize = 0;
    let cubeReflectTimer = 0.25;
    let cubeFaceCursor = 0;
    let cubeLastBakeX = 1e9;
    let cubeLastBakeZ = 1e9;
    let cubeLastBakeYaw = 1e9;
    let cubeDirtyFaces = true;
    let cubeSkippedStreak = 0;
    let planarSkippedStreak = 0;
    let planarHasRunOnce = false;

    // Live panoramic rear-view & wing mirror render target + camera
    let mirrorRenderTarget = null;
    let mirrorCamera = null;
    let mirrorTargetKey = '';
    let mirrorUpdateTimer = 1.0;
    let mirrorHasRunOnce = false;
    let mirrorSkippedStreak = 0;
    const _mirrorEyeLocal = new THREE.Vector3(0, 1.24, 0.35);
    const _mirrorLookLocal = new THREE.Vector3(0, 1.18, 45.0);
    const _mirrorEyeWorld = new THREE.Vector3();
    const _mirrorLookWorld = new THREE.Vector3();
    const _mirrorUpWorld = new THREE.Vector3();
    const _chassisWorldQuat = new THREE.Quaternion();

    function resolveMirrorQuality(settings) {
        const s = settings || activeSettings;
        if (!s) return 'high';
        if (s.liveMirrors === 'off' || s.liveMirrors === 'high' || s.liveMirrors === 'ultra') {
            return s.liveMirrors;
        }
        const t = s.tier || activeGraphicsTier;
        if (t === 'potato' || t === 'low') return 'off';
        if (t === 'overdrive') return 'ultra';
        return 'high';
    }

    function ensureMirrorRenderTarget(quality) {
        const mode = (quality === 'ultra' || quality === 'high') ? quality : 'off';
        if (mode === 'off') {
            if (carEntity && typeof carEntity.setMirrorTexture === 'function') {
                carEntity.setMirrorTexture(null, false);
            }
            return;
        }
        const targetW = mode === 'ultra' ? 1536 : 1024;
        const targetH = mode === 'ultra' ? 512 : 384;
        const key = `${targetW}x${targetH}`;
        if (!mirrorRenderTarget || mirrorTargetKey !== key) {
            if (mirrorRenderTarget) mirrorRenderTarget.dispose();
            const isWebGL2 = Boolean(renderer && renderer.capabilities && renderer.capabilities.isWebGL2);
            mirrorRenderTarget = new THREE.WebGLRenderTarget(targetW, targetH, {
                type: THREE.HalfFloatType,
                minFilter: THREE.LinearFilter,
                magFilter: THREE.LinearFilter,
                depthBuffer: true,
                stencilBuffer: false,
                generateMipmaps: false,
                samples: isWebGL2 ? 4 : 0
            });
            mirrorRenderTarget.texture.name = 'apexLiveMirrorRT';
            mirrorTargetKey = key;
            mirrorHasRunOnce = false;
            mirrorUpdateTimer = 1.0;
        }
        if (!mirrorCamera) {
            mirrorCamera = new THREE.PerspectiveCamera(44, targetW / targetH, 0.35, 450);
            mirrorCamera.name = 'carLiveMirrorCamera';
        } else {
            mirrorCamera.aspect = targetW / targetH;
            mirrorCamera.updateProjectionMatrix();
        }
        if (carEntity && typeof carEntity.setMirrorTexture === 'function') {
            carEntity.setMirrorTexture(mirrorRenderTarget.texture, true);
        }
    }

    function ensureCubeReflectionProbe(enabled, reqCubeSize = 256) {
        if (!enabled) {
            if (carEntity && typeof carEntity.setReflectionMap === 'function') {
                carEntity.setReflectionMap(null, Boolean(activeSettings && activeSettings.cinemaGrade));
            }
            return;
        }
        const targetSize = reqCubeSize >= 512 ? 512 : 256;
        if (!cubeRenderTarget || cubeCurrentSize !== targetSize) {
            if (cubeRenderTarget) cubeRenderTarget.dispose();
            if (cubeCamera && cubeCamera.parent) cubeCamera.parent.remove(cubeCamera);
            cubeRenderTarget = new THREE.WebGLCubeRenderTarget(targetSize, {
                type: THREE.HalfFloatType,
                generateMipmaps: true,
                minFilter: THREE.LinearMipmapLinearFilter
            });
            cubeRenderTarget.texture.mapping = THREE.CubeReflectionMapping;
            cubeCamera = new THREE.CubeCamera(0.4, 900, cubeRenderTarget);
            cubeCamera.name = 'carRealtimeReflectionProbe';
            scene.add(cubeCamera);
            cubeCurrentSize = targetSize;
            cubeReflectTimer = 1.0;
            cubeFaceCursor = 0;
            cubeDirtyFaces = true;
        }
        if (carEntity && typeof carEntity.setReflectionMap === 'function') {
            carEntity.setReflectionMap(cubeRenderTarget.texture, Boolean(activeSettings && activeSettings.cinemaGrade));
        }
    }

    const onResize = () => {
        const w = Math.max(1, window.innerWidth);
        const h = Math.max(1, window.innerHeight);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        const dpr = computeEffectiveDpr(activeSettings);
        renderer.setPixelRatio(dpr);
        renderer.setSize(w, h, false);
        post.resize(w, h);
    };
    window.addEventListener('resize', onResize);

    // ------------------------------------------------------------------------
    // 2. INPUT STATE & CAMERA / MODE STATE
    // ------------------------------------------------------------------------
    const physicalKeys = {
        w: false,
        s: false,
        a: false,
        d: false,
        ArrowUp: false,
        ArrowDown: false,
        ArrowLeft: false,
        ArrowRight: false,
        space: false,
        shift: false,
        e: false,
        q: false,
        m: false
    };
    let virtualKeys = null;
    const activeKeys = { ...physicalKeys };

    let cameraMode = SimBus.getState().cameraMode || 'chase';
    let userExplicitHoodToggle = false;
    let cameraSnapPending = true;

    let isPointerDown = false;
    let pointerPrevX = 0;
    let pointerPrevY = 0;
    let driveLookYaw = 0.0;
    let driveLookPitch = 0.0;
    let lookHoldTimer = 0.0;
    let chaseHeadingYaw = CIRCUIT_CONSTANTS.PLAYER_SPAWN.yaw;
    let camZoom = 1.0;
    let orbitYaw = 0.55;
    let orbitPitch = 0.14;
    let walkCamYaw = 0.0;
    let walkCamPitch = 0.20;
    let walkCamDist = 3.4;

    // ------------------------------------------------------------------------
    // 3. SUBSYSTEM REFERENCES & PROGRESSIVE LOADING
    // ------------------------------------------------------------------------
    let env = null;
    let carEntity = null;
    let engineBay = null;
    let charSys = null;
    let physics = null;
    let audio = null;
    let aiRacers = null;

    // Action handlers declared before HUD mount so callbacks bind cleanly
    hud = createHudController(SimBus, {
        onStartRace: () => startRace(),
        onFreeRoam: () => startFreeRoam(),
        onTogglePlayerMode: () => togglePlayerMode(),
        onCycleCamera: () => cycleCamera(),
        onCameraChange: (m) => setCameraMode(m),
        onToggleHood: () => toggleHood(),
        onToggleAudio: () => {
            if (audio) audio.toggleMute();
        },
        onDriveModeChange: (d) => setDriveMode(d),
        onToggleManual: () => {
            if (physics) {
                const isManual = physics.toggleManualMode();
                hud.showBanner(isManual ? 'GEARBOX: MANUAL SEQUENTIAL (E/Q)' : 'GEARBOX: 7-SPEED AUTO DCT', '#38bdf8', 1.6);
            }
        },
        onWeatherChange: (w) => setWeather(w),
        onColorChange: (c) => setCarColor(c),
        onCycleQuality: () => cycleGraphicsQuality(),
        onSelectPreset: (pKey) => setGraphicsQuality(pKey),
        onSettingsChange: (patch) => updateSettings(patch),
        onApplyGpuPreference: (pref) => applyGpuPreference(pref),
        onRequestStats: () => ({ settings: { ...activeSettings }, hw: getHardwareSnapshot() })
    });

    hud.setLoadingProgress(0.15, 'Initializing WebGLRenderer & Post Pipeline...');
    await nextFrame();

    hud.setLoadingProgress(0.28, 'Constructing Circuit, Barriers & HDRI Skies...');
    env = createEnvironment(scene, renderer, SimBus, shaderSystem);
    await nextFrame();

    hud.setLoadingProgress(0.45, 'Loading Flagship GT Chassis & Custom Shaders...');
    carEntity = createPlayerCarEntity(SimBus, shaderSystem);
    await carEntity.load('assets/models/apex_gt_master.glb');
    scene.add(carEntity.carRoot);

    const windshieldRain = createWindshieldRainSystem(renderer);
    if (carEntity && typeof carEntity.setWindshieldRainTexture === 'function') {
        carEntity.setWindshieldRainTexture(windshieldRain.texture);
    }
    if (post && typeof post.setWindshieldGlassMesh === 'function' && carEntity && typeof carEntity.getGlassMesh === 'function') {
        post.setWindshieldGlassMesh(carEntity.getGlassMesh());
    }

    hud.setLoadingProgress(0.60, 'Assembling 3.9L Twin-Turbo V8 & Frunk Bay...');
    engineBay = createEngineBaySystem(carEntity, SimBus, shaderSystem);
    await nextFrame();

    hud.setLoadingProgress(0.74, 'Loading Skinned IK Driver & Trackside Character...');
    charSys = createCharacterSystem(scene, SimBus, shaderSystem);
    await charSys.load({ seated: 'assets/models/driver_seated.glb', walker: 'assets/models/Character_Human.glb' });
    charSys.syncSeatedToCar(carEntity.carChassis);

    hud.setLoadingProgress(0.84, 'Calibrating Pacejka Physics & V8 AudioWorklet...');
    physics = createVehiclePhysics(SimBus);
    physics.reset(carEntity.carRoot, CIRCUIT_CONSTANTS.PLAYER_SPAWN);
    audio = createAudioSystem(SimBus);
    await nextFrame();

    hud.setLoadingProgress(0.94, 'Deploying GT3 AI Rival Grid...');
    aiRacers = createAIRacers(scene, SimBus, env, shaderSystem);
    await aiRacers.loadAll('assets/models/ferrari_ai_base.glb');
    aiRacers.resetGrid();

    // Initial weather & camera sync
    SimBus.setState({
        weather: 'day',
        headlightsOn: Boolean(WEATHER_PRESETS.day.headlightsOn),
        cameraMode: 'chase',
        playerMode: 'driving',
        driveMode: 'sport',
        carColor: 'rosso',
        graphicsMode: activeGraphicsMode,
        graphicsTier: activeGraphicsTier
    });
    env.applyWeather('day');
    post.setWeather('day');
    applySettings(activeSettings, { announce: false, persist: false });

    // ------------------------------------------------------------------------
    // 4. FREE-ROAM TIMING & ACTION CONTROLLERS
    // ------------------------------------------------------------------------
    const freeTracker = {
        lap: 1,
        hasStartedLap1: false,
        sectorMask: 0,
        sector: 1,
        arcDist: TRACK_LENGTH - CIRCUIT_CONSTANTS.PLAYER_SPAWN.z,
        lapTimeMs: 0,
        bestLapMs: null,
        lastLapMs: null
    };

    function resetFreeRoamTracker() {
        const x = carEntity ? carEntity.carRoot.position.x : CIRCUIT_CONSTANTS.PLAYER_SPAWN.x;
        const z = carEntity ? carEntity.carRoot.position.z : CIRCUIT_CONSTANTS.PLAYER_SPAWN.z;
        const surf = queryTrackSurface(x, z, {});
        const behindStart = surf.arcDist > TRACK_LENGTH * 0.75;
        freeTracker.lap = 1;
        freeTracker.hasStartedLap1 = !behindStart;
        freeTracker.sectorMask = 0;
        freeTracker.sector = 1;
        freeTracker.arcDist = surf.arcDist;
        freeTracker.lapTimeMs = 0;
        freeTracker.bestLapMs = null;
        freeTracker.lastLapMs = null;
    }
    resetFreeRoamTracker();

    function updateFreeRoamProgress(dt, newArc) {
        const prevArc = freeTracker.arcDist;
        freeTracker.arcDist = newArc;

        if (freeTracker.hasStartedLap1) {
            freeTracker.lapTimeMs += dt * 1000.0;
        }

        if (prevArc < S2_ARC_DIST && newArc >= S2_ARC_DIST && (newArc - prevArc) < HALF_TRACK_LENGTH) {
            freeTracker.sectorMask |= 2;
            freeTracker.sector = 2;
        }
        if (prevArc < S3_ARC_DIST && newArc >= S3_ARC_DIST && (newArc - prevArc) < HALF_TRACK_LENGTH) {
            freeTracker.sectorMask |= 4;
            freeTracker.sector = 3;
        }

        const crossedStartForward = (prevArc > TRACK_LENGTH * 0.75) && (newArc < TRACK_LENGTH * 0.25);
        if (!freeTracker.hasStartedLap1) {
            if (crossedStartForward || newArc < TRACK_LENGTH * 0.35) {
                freeTracker.hasStartedLap1 = true;
                freeTracker.lap = 1;
                freeTracker.lapTimeMs = 0;
                freeTracker.sectorMask = 0;
                freeTracker.sector = 1;
            }
            return;
        }

        if (crossedStartForward && (freeTracker.sectorMask & 6) === 6) {
            const lapDur = freeTracker.lapTimeMs;
            freeTracker.lastLapMs = lapDur;
            const isBest = freeTracker.bestLapMs === null || lapDur < freeTracker.bestLapMs;
            if (isBest) freeTracker.bestLapMs = lapDur;
            freeTracker.lap += 1;
            freeTracker.lapTimeMs = 0;
            freeTracker.sectorMask = 0;
            freeTracker.sector = 1;

            const totalSec = lapDur / 1000;
            const m = Math.floor(totalSec / 60);
            const s = (totalSec % 60).toFixed(3).padStart(6, '0');
            hud.showBanner(`LAP ${freeTracker.lap - 1} • ${String(m).padStart(2, '0')}:${s}${isBest ? ' (BEST)' : ''}`, isBest ? '#10b981' : '#dc2626', 2.4);
        }
    }

    function setCameraMode(mode) {
        if (!CAMERA_MODES.includes(mode)) return;
        const prevMode = cameraMode;
        cameraMode = mode;
        driveLookYaw = 0.0;
        driveLookPitch = 0.0;
        lookHoldTimer = 0.0;
        if (mode === 'cockpit') {
            camZoom = 1.0;
        }
        cameraSnapPending = true;

        if (mode === 'engine') {
            if (!engineBay.getState().hoodOpen) {
                engineBay.setHoodOpen(true);
            }
        } else if (prevMode === 'engine') {
            if (!userExplicitHoodToggle && engineBay.getState().hoodOpen) {
                engineBay.setHoodOpen(false);
            }
        }

        if (SimBus.getState().cameraMode !== mode) {
            SimBus.setState({ cameraMode: mode });
        }

        const hideHead = mode === 'cockpit' && SimBus.getState().playerMode === 'driving';
        if (carEntity && typeof carEntity.setCockpitView === 'function') {
            carEntity.setCockpitView(hideHead);
        }
        charSys.updateSeatedDriverIK(0.0, physics.state.steerAngle, hideHead, physics.state.latG, physics.state.throttle);
    }

    function cycleCamera() {
        if (SimBus.getState().playerMode !== 'driving') return;
        const idx = CAMERA_MODES.indexOf(cameraMode);
        const next = CAMERA_MODES[(idx + 1) % CAMERA_MODES.length];
        setCameraMode(next);
    }

    function toggleHood(forceOpen) {
        const nextOpen = (typeof forceOpen === 'boolean') ? forceOpen : !engineBay.getState().hoodOpen;
        userExplicitHoodToggle = nextOpen;
        engineBay.setHoodOpen(nextOpen);
        audio.playBlowOffValve();
        return nextOpen;
    }

    function setWeather(weatherKey) {
        const key = String(weatherKey || '').toLowerCase();
        const preset = WEATHER_PRESETS[key];
        if (!preset) return;
        const prevKey = SimBus.getState().weather;
        SimBus.setState({
            weather: key,
            headlightsOn: Boolean(preset.headlightsOn)
        });
        env.applyWeather(key);
        post.setWeather(key);
        if (cubeRenderTarget) {
            cubeDirtyFaces = true;
            cubeFaceCursor = 0;
            cubeReflectTimer = 1.0;
        }
        mirrorHasRunOnce = false;
        mirrorUpdateTimer = 1.0;
        if (key !== prevKey) {
            hud.showBanner(`ENVIRONMENT: ${preset.label.toUpperCase()}`, '#38bdf8', 1.8);
        }
    }

    function setDriveMode(modeKey) {
        const key = String(modeKey || '').toLowerCase();
        const preset = DRIVE_MODES[key];
        if (!preset) return;
        if (SimBus.getState().driveMode !== key) {
            SimBus.setState({ driveMode: key });
        }
        hud.showBanner(`DRIVE MODE: ${preset.label}`, preset.badgeColor || '#dc2626', 1.6);
    }

    function setCarColor(colorKey) {
        const key = String(colorKey || '').toLowerCase();
        const preset = CAR_PAINT_PRESETS[key];
        if (!preset) return;
        carEntity.setCarColor(key);
        if (SimBus.getState().carColor !== key) {
            SimBus.setState({ carColor: key });
        }
    }

    function getHardwareSnapshot() {
        const gpuMismatch = (activeGpuPreference === 'low-power' && isDiscreteAdapter)
            || (activeGpuPreference === 'high-performance' && isIntegratedAdapter && !isDiscreteAdapter);
        return {
            gpuLabel: webglAdapterLabel,
            gpuPreference: activeGpuPreference,
            gpuMismatch,
            isDiscreteAdapter,
            isIntegratedAdapter,
            localGpuLauncher: localGpuLauncherAvailable,
            cores: (typeof navigator !== 'undefined' && typeof navigator.hardwareConcurrency === 'number') ? navigator.hardwareConcurrency : 0,
            memoryGb: (typeof navigator !== 'undefined' && typeof navigator.deviceMemory === 'number') ? navigator.deviceMemory : 0,
            calls: lastSceneCalls || renderer.info.render.calls,
            triangles: lastSceneTriangles || renderer.info.render.triangles,
            fps: Math.round(smokeFps),
            postMode: (post && typeof post.getPostMode === 'function') ? post.getPostMode() : 'full'
        };
    }

    function applySettings(nextSettings, opts = {}) {
        const announce = Boolean(opts.announce);
        const persist = opts.persist !== false;
        const base = nextSettings || activeSettings || buildSettingsFromPreset('medium', 'auto', activeGpuPreference);
        activeSettings = normalizeSettings(base, activeGraphicsTier, activeGpuPreference);

        activeGraphicsMode = activeSettings.mode;
        activeGraphicsTier = activeSettings.tier;
        activeDprCap = activeSettings.dpr;
        autoWinFrames = 0;
        autoWinTime = 0.0;
        lowFpsStreak = 0;
        highFpsStreak = 0;

        const w = Math.max(1, window.innerWidth);
        const h = Math.max(1, window.innerHeight);
        const effectiveDpr = computeEffectiveDpr(activeSettings);
        renderer.setPixelRatio(effectiveDpr);
        renderer.setSize(w, h, false);

        renderer.shadowMap.enabled = activeSettings.shadows;
        if (activeSettings.shadows) {
            renderer.shadowMap.autoUpdate = activeSettings.shadowRateHz >= 60;
            renderer.shadowMap.needsUpdate = true;
            shadowUpdateTimer = 0.0;
        } else {
            renderer.shadowMap.autoUpdate = false;
        }

        if (Math.abs(camera.far - activeSettings.cameraFar) > 1.0) {
            camera.far = activeSettings.cameraFar;
            camera.updateProjectionMatrix();
        }

        if (post && typeof post.setQuality === 'function') {
            post.setQuality(activeSettings);
        }
        post.resize(w, h);

        if (env && typeof env.setQuality === 'function') {
            env.setQuality(activeSettings);
        }
        if (carEntity && typeof carEntity.setQuality === 'function') {
            carEntity.setQuality(activeSettings);
        }
        if (windshieldRain && typeof windshieldRain.setQuality === 'function') {
            windshieldRain.setQuality(activeSettings.rainQuality || (activeSettings.tier === 'overdrive' ? 'ultra' : 'high'));
        }
        ensureCubeReflectionProbe(activeSettings.realtimeReflections, activeSettings.cubeSize || 256);
        ensureMirrorRenderTarget(resolveMirrorQuality(activeSettings));
        if (aiRacers && typeof aiRacers.setQuality === 'function') {
            aiRacers.setQuality(activeSettings);
        }

        SimBus.setState({
            graphicsMode: activeGraphicsMode,
            graphicsTier: activeGraphicsTier
        });

        if (persist) {
            persistSettings(activeSettings);
        }
        if (hud && typeof hud.syncSettingsUI === 'function') {
            hud.syncSettingsUI(activeSettings, getHardwareSnapshot());
        }

        if (announce) {
            const pLbl = GRAPHICS_PRESETS[activeGraphicsTier]?.label || String(activeGraphicsTier).toUpperCase();
            const label = activeGraphicsMode === 'auto'
                ? `AUTO (${pLbl})`
                : (activeGraphicsMode === 'custom' ? 'CUSTOM' : pLbl);
            hud.showBanner(`GRAPHICS QUALITY: ${label}`, '#38bdf8', 1.5);
        }
    }

    function updateSettings(patch) {
        if (!patch || typeof patch !== 'object') return activeSettings;
        const nextMode = typeof patch.mode === 'string' ? patch.mode : 'custom';
        const merged = {
            ...activeSettings,
            ...patch,
            mode: nextMode
        };
        if (typeof patch.shadowSize === 'number') {
            merged.shadowMapSize = patch.shadowSize;
            merged.shadows = patch.shadowSize >= 256;
        } else if (typeof patch.shadowMapSize === 'number') {
            merged.shadowSize = patch.shadowMapSize;
            merged.shadows = patch.shadowMapSize >= 256;
        }
        if (patch.shadows === false) {
            merged.shadowSize = 0;
            merged.shadowMapSize = 0;
        } else if (patch.shadows === true && (merged.shadowSize || 0) < 256) {
            merged.shadowSize = 1024;
            merged.shadowMapSize = 1024;
        }
        autoWinFrames = 0;
        autoWinTime = 0.0;
        lowFpsStreak = 0;
        highFpsStreak = 0;
        applySettings(merged, { announce: false, persist: true });
        return activeSettings;
    }

    function applyGpuPreference(pref) {
        const cleanPref = pref === 'low-power' ? 'low-power' : 'high-performance';
        const toSave = { ...activeSettings, gpuPreference: cleanPref };
        persistSettings(toSave);

        const qMode = activeSettings && activeSettings.mode ? encodeURIComponent(activeSettings.mode) : '';
        if (localGpuLauncherAvailable) {
            const targetName = cleanPref === 'low-power' ? 'INTEGRATED GPU (iGPU)' : 'DISCRETE GPU (dGPU)';
            hud?.showBanner(`LAUNCHING DEDICATED ${targetName} WINDOW...`, '#38bdf8', 3.0);
            fetch(`/__apex_relaunch_gpu?pref=${encodeURIComponent(cleanPref)}&quality=${qMode}`, { method: 'POST' })
                .then((r) => (r.ok ? r.json() : null))
                .then((data) => {
                    if (data && data.ok) {
                        setTimeout(() => {
                            try { window.close(); } catch {}
                        }, 650);
                        return;
                    }
                    const url = new URL(window.location.href);
                    url.searchParams.set('gpu', cleanPref);
                    window.location.href = url.toString();
                })
                .catch(() => {
                    const url = new URL(window.location.href);
                    url.searchParams.set('gpu', cleanPref);
                    window.location.href = url.toString();
                });
            return;
        }

        try {
            const url = new URL(window.location.href);
            url.searchParams.set('gpu', cleanPref);
            window.location.href = url.toString();
        } catch {
            window.location.reload();
        }
    }

    function applyGraphicsQuality(tierKey, modeKey = activeGraphicsMode, customDpr = null, announce = false) {
        const resolvedTier = GRAPHICS_PRESETS[tierKey] ? tierKey : 'medium';
        const resolvedMode = QUALITY_CYCLE.includes(modeKey) ? modeKey : 'auto';
        const next = buildSettingsFromPreset(resolvedTier, resolvedMode, activeGpuPreference);
        if (typeof customDpr === 'number') {
            next.dpr = clamp(customDpr, next.minDpr, next.maxDpr);
        }
        applySettings(next, { announce, persist: resolvedMode !== 'auto' || announce });
    }

    function setGraphicsQuality(modeOrTier) {
        const key = String(modeOrTier || '').toLowerCase();
        if (!QUALITY_CYCLE.includes(key)) return;
        autoWinFrames = 0;
        autoWinTime = 0.0;
        lowFpsStreak = 0;
        highFpsStreak = 0;
        if (key === 'auto') {
            const next = buildSettingsFromPreset(classifyHardwareTier(webglAdapterLabel), 'auto', activeGpuPreference);
            applySettings(next, { announce: true, persist: true });
        } else {
            const next = buildSettingsFromPreset(key, key, activeGpuPreference);
            applySettings(next, { announce: true, persist: true });
        }
    }

    function cycleGraphicsQuality() {
        if (hud && typeof hud.openSettings === 'function') {
            hud.openSettings(!hud.isSettingsOpen());
            return;
        }
        const idx = QUALITY_CYCLE.indexOf(activeGraphicsMode);
        const next = QUALITY_CYCLE[(idx + 1) % QUALITY_CYCLE.length];
        setGraphicsQuality(next);
    }

    function enterDrivingFromWalking(force = false) {
        if (SimBus.getState().playerMode === 'driving') return true;
        if (!force && !charSys.canEnterCar(carEntity.carRoot)) {
            hud.showBanner('MOVE CLOSER TO CAR DOOR [F]', '#f59e0b', 1.8);
            return false;
        }
        SimBus.setState({ playerMode: 'driving' });
        physics.state.handbrake = 0.0;
        charSys.syncSeatedToCar(carEntity.carChassis);
        if (carEntity && typeof carEntity.setCockpitView === 'function') {
            carEntity.setCockpitView(cameraMode === 'cockpit');
        }
        hud.setPlayerModeUI('driving');
        cameraSnapPending = true;
        return true;
    }

    function exitCarToWalking() {
        if (SimBus.getState().playerMode === 'walking') return true;
        if (Math.abs(physics.state.vx) > 2.8) {
            hud.showBanner('SLOW DOWN TO EXIT VEHICLE', '#f59e0b', 1.8);
            return false;
        }
        physics.state.vx = 0;
        physics.state.vy = 0;
        physics.state.yawRate = 0;
        physics.state.speed = 0;
        physics.state.speedKmh = 0;
        if (carEntity && typeof carEntity.setCockpitView === 'function') {
            carEntity.setCockpitView(false);
        }
        physics.state.throttle = 0;
        physics.state.brake = 0;
        physics.state.handbrake = 1.0;

        charSys.enterWalkerFromCar(carEntity.carRoot);
        walkCamYaw = carEntity.carRoot.rotation.y - 0.55;
        walkCamPitch = 0.20;
        SimBus.setState({ playerMode: 'walking' });
        hud.setPlayerModeUI('walking');
        cameraSnapPending = true;
        return true;
    }

    function togglePlayerMode() {
        if (SimBus.getState().playerMode === 'driving') {
            return exitCarToWalking();
        }
        return enterDrivingFromWalking(false);
    }

    function resetCar(nearestTrack = false) {
        if (SimBus.getState().playerMode === 'walking') {
            enterDrivingFromWalking(true);
        }
        if (nearestTrack) {
            const surf = queryTrackSurface(carEntity.carRoot.position.x, carEntity.carRoot.position.z, {});
            const yaw = Math.atan2(-surf.tangent.x, -surf.tangent.z);
            physics.reset(carEntity.carRoot, {
                x: surf.closestPoint.x,
                y: surf.closestPoint.y,
                z: surf.closestPoint.z,
                yaw
            });
        } else {
            physics.reset(carEntity.carRoot, CIRCUIT_CONSTANTS.PLAYER_SPAWN);
        }
        userExplicitHoodToggle = false;
        driveLookYaw = 0.0;
        driveLookPitch = 0.0;
        lookHoldTimer = 0.0;
        chaseHeadingYaw = carEntity.carRoot.rotation.y;
        cameraSnapPending = true;
        hud.showBanner('VEHICLE RESET', '#f59e0b', 1.4);
    }

    function startRace(opts = {}) {
        if (SimBus.getState().playerMode === 'walking') {
            enterDrivingFromWalking(true);
        }
        userExplicitHoodToggle = false;
        driveLookYaw = 0.0;
        driveLookPitch = 0.0;
        lookHoldTimer = 0.0;
        physics.reset(carEntity.carRoot, CIRCUIT_CONSTANTS.PLAYER_SPAWN);
        chaseHeadingYaw = CIRCUIT_CONSTANTS.PLAYER_SPAWN.yaw;
        resetFreeRoamTracker();
        aiRacers.startRace(opts);
        cameraSnapPending = true;
        hud.showBanner('FORMATION SET — WATCH THE START LIGHTS', '#dc2626', 2.4);
    }

    function startFreeRoam() {
        aiRacers.startFreeRoam();
        resetFreeRoamTracker();
        hud.showBanner('FREE ROAM SESSION', '#10b981', 2.0);
    }

    // ------------------------------------------------------------------------
    // 5. EVENT LISTENERS (KEYBOARD, POINTER ORBIT, WHEEL ZOOM, COLLISION SPARKS)
    // ------------------------------------------------------------------------
    const _sparkPos = new THREE.Vector3();
    const _sparkVel = new THREE.Vector3();
    SimBus.on(SIM_EVENTS.COLLISION, (payload) => {
        if (!payload || !env || !carEntity) return;
        const imp = typeof payload.impulse === 'number' ? payload.impulse : 0;
        if (imp <= 1.2) return;
        const p = carEntity.carRoot.position;
        const nx = payload.normalX || 0;
        const nz = payload.normalZ || 0;
        _sparkPos.set(p.x - nx * 1.15, p.y + 0.36, p.z - nz * 1.15);
        const yaw = carEntity.carRoot.rotation.y;
        const cosY = Math.cos(yaw);
        const sinY = Math.sin(yaw);
        _sparkVel.set(
            -sinY * physics.state.vx - cosY * physics.state.vy,
            1.2,
            -cosY * physics.state.vx + sinY * physics.state.vy
        );
        env.emitParticles('sparks', _sparkPos, _sparkVel, clamp(imp / 7.5, 0.5, 2.8));
    });

    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    canvas.addEventListener('dblclick', () => {
        driveLookYaw = 0.0;
        driveLookPitch = 0.0;
        lookHoldTimer = 0.0;
        cameraSnapPending = true;
        if (SimBus.getState().playerMode === 'walking' && charSys) {
            walkCamYaw = charSys.walkerGroup.rotation.y;
            walkCamPitch = 0.20;
        }
    });
    window.addEventListener('contextmenu', (e) => {
        if (isPointerDown || e.target === canvas) e.preventDefault();
    });

    const unlockAudio = () => {
        if (audio) audio.initOnInteraction();
    };

    window.addEventListener('pointerdown', (e) => {
        unlockAudio();
        if (e.target !== canvas) return;
        if (document.activeElement && typeof document.activeElement.blur === 'function' && document.activeElement !== canvas) {
            document.activeElement.blur();
        }
        isPointerDown = true;
        pointerPrevX = e.clientX;
        pointerPrevY = e.clientY;
    });

    window.addEventListener('pointermove', (e) => {
        if (!isPointerDown) return;
        const dx = e.clientX - pointerPrevX;
        const dy = e.clientY - pointerPrevY;
        pointerPrevX = e.clientX;
        pointerPrevY = e.clientY;
        lookHoldTimer = 2.2;

        if (SimBus.getState().playerMode === 'walking') {
            walkCamYaw -= dx * 0.0055;
            walkCamPitch = clamp(walkCamPitch + dy * 0.005, -0.22, 0.72);
        } else if (cameraMode === 'orbit') {
            orbitYaw -= dx * 0.0065;
            orbitPitch = clamp(orbitPitch + dy * 0.005, -0.10, 0.86);
        } else if (cameraMode === 'cockpit' || cameraMode === 'hood') {
            driveLookYaw = clamp(driveLookYaw - dx * 0.0052, -1.55, 1.55);
            driveLookPitch = clamp(driveLookPitch + dy * 0.0048, -0.35, 0.55);
        } else {
            driveLookYaw -= dx * 0.0055;
            driveLookPitch = clamp(driveLookPitch + dy * 0.005, -0.28, 0.75);
        }
    });

    const endPointerDrag = () => {
        isPointerDown = false;
    };
    window.addEventListener('pointerup', endPointerDrag);
    window.addEventListener('pointercancel', endPointerDrag);

    window.addEventListener('wheel', (e) => {
        if (e.target !== canvas) return;
        e.preventDefault();
        if (SimBus.getState().playerMode === 'walking') {
            walkCamDist = clamp(walkCamDist * Math.exp(e.deltaY * 0.0012), 1.8, 8.5);
        } else {
            const minZ = cameraMode === 'cockpit' ? 0.85 : 0.55;
            const maxZ = cameraMode === 'cockpit' ? 1.12 : 2.2;
            camZoom = clamp(camZoom * Math.exp(e.deltaY * 0.0009), minZ, maxZ);
        }
    }, { passive: false });

    function setPhysicalKeyState(e, isDown) {
        const code = e.code;
        const key = (e.key || '').toLowerCase();
        if (code === 'KeyW' || key === 'w') physicalKeys.w = isDown;
        if (code === 'ArrowUp' || e.key === 'ArrowUp') physicalKeys.ArrowUp = isDown;
        if (code === 'KeyS' || key === 's') physicalKeys.s = isDown;
        if (code === 'ArrowDown' || e.key === 'ArrowDown') physicalKeys.ArrowDown = isDown;
        if (code === 'KeyA' || key === 'a') physicalKeys.a = isDown;
        if (code === 'ArrowLeft' || e.key === 'ArrowLeft') physicalKeys.ArrowLeft = isDown;
        if (code === 'KeyD' || key === 'd') physicalKeys.d = isDown;
        if (code === 'ArrowRight' || e.key === 'ArrowRight') physicalKeys.ArrowRight = isDown;
        if (code === 'Space') physicalKeys.space = isDown;
        if (code === 'ShiftLeft' || code === 'ShiftRight' || e.key === 'Shift') physicalKeys.shift = isDown;
    }

    function clearAllKeys() {
        for (let i = 0; i < PHYSICAL_KEY_NAMES.length; i++) physicalKeys[PHYSICAL_KEY_NAMES[i]] = false;
        isPointerDown = false;
    }

    window.addEventListener('keydown', (e) => {
        unlockAudio();
        if (hud && typeof hud.isSettingsOpen === 'function' && hud.isSettingsOpen()) {
            return;
        }
        const code = e.code;
        const key = (e.key || '').toLowerCase();

        if (
            code === 'Space' ||
            code === 'ArrowUp' || e.key === 'ArrowUp' ||
            code === 'ArrowDown' || e.key === 'ArrowDown' ||
            code === 'ArrowLeft' || e.key === 'ArrowLeft' ||
            code === 'ArrowRight' || e.key === 'ArrowRight'
        ) {
            e.preventDefault();
        }

        const isMotionOrActionKey = (
            code === 'Space' ||
            code === 'ArrowUp' || code === 'ArrowDown' || code === 'ArrowLeft' || code === 'ArrowRight' ||
            code === 'KeyW' || code === 'KeyA' || code === 'KeyS' || code === 'KeyD' ||
            code === 'ShiftLeft' || code === 'ShiftRight' || e.key === 'Shift' ||
            code === 'KeyE' || code === 'KeyQ' || code === 'KeyM' ||
            code === 'KeyC' || code === 'KeyH' || code === 'KeyF' || code === 'KeyR' || code === 'KeyV' ||
            code === 'Digit1' || code === 'Digit2' || code === 'Digit3' || code === 'Digit4'
        );
        if (isMotionOrActionKey && document.activeElement && document.activeElement !== canvas && typeof document.activeElement.blur === 'function') {
            document.activeElement.blur();
        }

        setPhysicalKeyState(e, true);

        if (e.repeat) return;

        if (code === 'KeyC' || key === 'c') {
            cycleCamera();
        } else if (code === 'KeyH' || key === 'h') {
            toggleHood();
        } else if (code === 'KeyV' || key === 'v') {
            if (carEntity && typeof carEntity.toggleWipers === 'function') {
                const wm = carEntity.toggleWipers();
                hud.showBanner(`WIPERS: ${wm.toUpperCase()}`, '#38bdf8', 1.5);
            }
        } else if (code === 'KeyF' || key === 'f') {
            togglePlayerMode();
        } else if (code === 'KeyR' || key === 'r') {
            const phase = aiRacers.getRaceState().phase;
            resetCar(phase === 'RACING');
        } else if (code === 'KeyM' || key === 'm') {
            if (physics && SimBus.getState().playerMode === 'driving') physics.toggleManualMode();
        } else if (code === 'KeyE' || key === 'e') {
            if (physics && SimBus.getState().playerMode === 'driving') physics.shiftUp();
        } else if (code === 'KeyQ' || key === 'q') {
            if (physics && SimBus.getState().playerMode === 'driving') physics.shiftDown();
        } else if (code === 'Digit1' || key === '1') {
            setDriveMode('strada');
        } else if (code === 'Digit2' || key === '2') {
            setDriveMode('sport');
        } else if (code === 'Digit3' || key === '3') {
            setDriveMode('corsa');
        } else if (code === 'Digit4' || key === '4') {
            setDriveMode('drift');
        }
    });

    window.addEventListener('keyup', (e) => {
        setPhysicalKeyState(e, false);
    });
    window.addEventListener('blur', clearAllKeys);

    // ------------------------------------------------------------------------
    // 6. CAMERA UPDATE RIG (EXTRACTED TO src/app/camera.js)
    // ------------------------------------------------------------------------
    const cameraRig = createCameraRig(camera);
    const _camFwd = new THREE.Vector3(0, 0, -1);

    function updateCamera(dt, totalTimeSec, playerMode) {
        const snap = cameraSnapPending;
        cameraSnapPending = false;
        const nextCamState = cameraRig.update({
            dt,
            totalTimeSec,
            playerMode,
            cameraMode,
            snap,
            camZoom,
            driveLookYaw,
            driveLookPitch,
            lookHoldTimer,
            isPointerDown,
            chaseHeadingYaw,
            orbitYaw,
            orbitPitch,
            walkCamYaw,
            walkCamPitch,
            walkCamDist,
            activeKeys,
            charSys,
            carEntity,
            physicsState: physics.state
        });
        driveLookYaw = nextCamState.driveLookYaw;
        driveLookPitch = nextCamState.driveLookPitch;
        lookHoldTimer = nextCamState.lookHoldTimer;
        chaseHeadingYaw = nextCamState.chaseHeadingYaw;
        orbitYaw = nextCamState.orbitYaw;
        walkCamYaw = nextCamState.walkCamYaw;
    }

    // ------------------------------------------------------------------------
    // 7. MAIN SIMULATION LOOP (ZERO-GC PER FRAME)
    // ------------------------------------------------------------------------
    const _playerStateAI = {
        x: 0,
        z: 40,
        vx: 0,
        vy: 0,
        speed: 0,
        radius: CIRCUIT_CONSTANTS.CAR_COLLISION_RADIUS,
        isWalking: false,
        walkerX: 0,
        walkerZ: 40
    };
    const _hudSimState = {
        dt: 0.016,
        fps: 60.0,
        frameMs: 16.67,
        gpuLabel: webglAdapterLabel,
        graphicsMode: activeGraphicsMode,
        graphicsTier: activeGraphicsTier,
        playerX: 0,
        playerZ: 40,
        playerYaw: 0,
        canEnterCar: false,
        redCount: 0,
        currentLap: 1,
        currentSector: 1,
        lapTimeMs: 0,
        bestLapMs: null,
        lastLapMs: null
    };
    const _carSimState = {
        weather: 'day',
        driveMode: 'sport',
        headlightsOn: undefined,
        currentLap: 1,
        totalLaps: CIRCUIT_CONSTANTS.TOTAL_LAPS,
        currentSector: 1,
        lapTimeMs: 0,
        bestLapMs: null,
        lastLapMs: null
    };
    const _envContext = {
        weather: 'day',
        camera,
        wheelPositions: null,
        physicsState: physics.state,
        isSliding: false
    };
    const _spawnSurfScratch = {};
    const _particleVel = new THREE.Vector3();
    const _smokePos = new THREE.Vector3();
    const _focusVelVec = new THREE.Vector3();
    const _hlOriginVec = new THREE.Vector3();
    const _hlDirVec = new THREE.Vector3();
    const _carInvMat = new THREE.Matrix4();

    const _walkerObstacles = [];
    let totalTimeSec = 0.0;
    let lastRenderedMs = performance.now();
    let smokeEmitTimer = 0.0;
    let sprayEmitTimer = 0.0;
    let aiSprayEmitTimer = 0.0;
    let gravelEmitTimer = 0.0;
    let footstepTimer = 0.25;
    let prevWalkerMoving = false;
    let launchRpm = VEHICLE_SPECS.idleRpm;
    let prevDrivingThrottle = 0.0;
    let bovCooldown = 0.0;
    let prevManualMode = physics.state.manualMode;

    function syncActiveKeys() {
        for (let i = 0; i < PHYSICAL_KEY_NAMES.length; i++) {
            const k = PHYSICAL_KEY_NAMES[i];
            activeKeys[k] = Boolean(physicalKeys[k] || (virtualKeys && virtualKeys[k]));
        }
        if (virtualKeys) {
            if (virtualKeys.W) activeKeys.w = true;
            if (virtualKeys.S) activeKeys.s = true;
            if (virtualKeys.A) activeKeys.a = true;
            if (virtualKeys.D) activeKeys.d = true;
            if (virtualKeys.Space) activeKeys.space = true;
            if (virtualKeys.Shift) activeKeys.shift = true;
            if (virtualKeys.E) activeKeys.e = true;
            if (virtualKeys.Q) activeKeys.q = true;
            if (virtualKeys.M) activeKeys.m = true;
        }
        activeKeys.shiftUp = Boolean(virtualKeys && virtualKeys.shiftUp);
        activeKeys.shiftDown = Boolean(virtualKeys && virtualKeys.shiftDown);
    }

    function stepFrame(nowMs) {
        // 0. Zero-power background tab skip
        if (typeof document !== 'undefined' && document.hidden) {
            lastRenderedMs = nowMs;
            requestAnimationFrame(stepFrame);
            return;
        }

        // 0B. Configurable FPS Cap Pacing (slashes GPU/CPU power & fan noise!)
        const fpsCap = activeSettings ? activeSettings.fpsCap : 0;
        if (fpsCap > 0) {
            const minFrameMs = (1000.0 / fpsCap) - 1.5;
            if ((nowMs - lastRenderedMs) < minFrameMs) {
                requestAnimationFrame(stepFrame);
                return;
            }
        }

        const rawDt = Math.max(0.0005, (nowMs - lastRenderedMs) / 1000.0);
        lastRenderedMs = nowMs;
        const dt = Math.min(rawDt, 0.05);
        totalTimeSec += dt;
        smokeFps += ((1.0 / rawDt) - smokeFps) * expAlpha(6.0, dt);
        rawFrameMs += (rawDt * 1000.0 - rawFrameMs) * expAlpha(6.0, dt);

        if (bovCooldown > 0) bovCooldown = Math.max(0, bovCooldown - dt);
        syncActiveKeys();

        const busState = SimBus.getState();
        const playerMode = busState.playerMode || 'driving';
        const raceStateBefore = aiRacers.getRaceState();

        // 1. Player Vehicle or Walking Simulation
        if (playerMode === 'driving') {
            if (raceStateBefore.phase === 'COUNTDOWN') {
                physics.step(dt, activeKeys, carEntity.carRoot, []);
                const sp = CIRCUIT_CONSTANTS.PLAYER_SPAWN;
                const spSurf = queryTrackSurface(sp.x, sp.z, _spawnSurfScratch);
                carEntity.carRoot.position.set(sp.x, spSurf.groundY, sp.z);
                carEntity.carRoot.rotation.set(0, sp.yaw, 0);
                physics.state.vx = 0;
                physics.state.vy = 0;
                physics.state.yawRate = 0;
                physics.state.speed = 0;
                physics.state.speedKmh = 0;
                physics.state.wheelRoll = 0;
                physics.state.lonG = 0;
                physics.state.latG = 0;

                const launchTargetRpm = VEHICLE_SPECS.idleRpm + physics.state.throttle * 6750.0;
                const bounce = (physics.state.throttle > 0.85 && launchRpm > 7200.0)
                    ? Math.sin(totalTimeSec * 48.0) * 190.0
                    : 0.0;
                launchRpm += (launchTargetRpm + bounce - launchRpm) * expAlpha(13.0, dt);
                physics.state.rpm = clamp(launchRpm, VEHICLE_SPECS.idleRpm, VEHICLE_SPECS.redlineRpm);

                carEntity.carChassis.rotation.x = -physics.state.throttle * 0.008;
                carEntity.carChassis.rotation.z = Math.sin(totalTimeSec * 42.0) * physics.state.throttle * 0.004;
            } else {
                physics.step(dt, activeKeys, carEntity.carRoot, aiRacers.getObstacleList());
                launchRpm = physics.state.rpm;
            }

            if (physics.state.manualMode !== prevManualMode) {
                prevManualMode = physics.state.manualMode;
                hud.showBanner(
                    prevManualMode ? 'GEARBOX: MANUAL SEQUENTIAL (E/Q)' : 'GEARBOX: 7-SPEED AUTO DCT',
                    '#38bdf8',
                    1.6
                );
            }

            // High-RPM throttle lift-off BOV transient
            if (prevDrivingThrottle > 0.55 && physics.state.throttle < 0.14 && physics.state.rpm > 4800 && bovCooldown <= 0) {
                audio.playBlowOffValve();
                bovCooldown = 0.55;
            }
            prevDrivingThrottle = physics.state.throttle;
        } else {
            prevDrivingThrottle = 0.0;
            _walkerObstacles.length = 0;
            const aiObs = aiRacers.getObstacleList();
            for (let i = 0; i < aiObs.length; i++) _walkerObstacles.push(aiObs[i]);
            _walkerObstacles.push(carEntity.carRoot);
            charSys.updateWalker(dt, activeKeys, walkCamYaw, _walkerObstacles);

            const charState = charSys.getState();
            const isMoving = charState.activeClip === 'Walk' || charState.activeClip === 'Run';
            if (isMoving) {
                const isRunning = charState.activeClip === 'Run';
                const stepInterval = isRunning ? 0.34 : 0.48;
                if (!prevWalkerMoving) footstepTimer = stepInterval * 0.5;
                footstepTimer += dt;
                if (footstepTimer >= stepInterval) {
                    footstepTimer -= stepInterval;
                    audio.playFootstep(isRunning);
                }
            } else {
                footstepTimer = 0.24;
            }
            prevWalkerMoving = isMoving;
        }

        // 2. AI Rivals & Race State Sequence (always track parked player car + walker when on foot!)
        _playerStateAI.x = carEntity.carRoot.position.x;
        _playerStateAI.z = carEntity.carRoot.position.z;
        _playerStateAI.vx = playerMode === 'walking' ? 0 : physics.state.vx;
        _playerStateAI.vy = playerMode === 'walking' ? 0 : physics.state.vy;
        _playerStateAI.speed = playerMode === 'walking' ? 0 : Math.hypot(physics.state.vx || 0, physics.state.vy || 0);
        _playerStateAI.isWalking = (playerMode === 'walking');
        _playerStateAI.walkerX = charSys.walkerGroup.position.x;
        _playerStateAI.walkerZ = charSys.walkerGroup.position.z;

        aiRacers.update(dt, _playerStateAI);
        aiRacers.stepRaceSequence(dt, false);
        const raceState = aiRacers.getRaceState();

        if (raceState.phase === 'FREE_ROAM' && playerMode === 'driving') {
            updateFreeRoamProgress(dt, physics.state.surface.arcDist);
        }

        // 3. Car, Seated Driver IK (throttled to 20Hz in Eco outside cockpit) & Engine Bay Visuals
        const hideHead = (playerMode === 'driving' && cameraMode === 'cockpit');
        const ecoIk = activeSettings && activeSettings.cpuMode === 'eco' && !hideHead;
        if (ecoIk) {
            driverIkTimer += dt;
            if (driverIkTimer >= 0.05) {
                charSys.updateSeatedDriverIK(driverIkTimer, physics.state.steerAngle, hideHead, physics.state.latG, physics.state.throttle);
                driverIkTimer = 0.0;
            }
        } else {
            driverIkTimer = 0.0;
            charSys.updateSeatedDriverIK(dt, physics.state.steerAngle, hideHead, physics.state.latG, physics.state.throttle);
        }

        const isSliding = Boolean(
            physics.state.isSliding ||
            Math.abs(physics.state.rearSlipAngle) > 0.14 ||
            (physics.state.handbrake > 0.25 && physics.state.speedKmh > 12)
        );
        _carSimState.weather = busState.weather;
        _carSimState.driveMode = busState.driveMode || physics.state.driveMode || 'sport';
        _carSimState.headlightsOn = busState.headlightsOn;
        _carSimState.totalLaps = busState.totalLaps || CIRCUIT_CONSTANTS.TOTAL_LAPS;
        if (raceState.phase === 'FREE_ROAM') {
            _carSimState.currentLap = freeTracker.lap;
            _carSimState.currentSector = freeTracker.sector;
            _carSimState.lapTimeMs = freeTracker.lapTimeMs;
            _carSimState.bestLapMs = freeTracker.bestLapMs;
            _carSimState.lastLapMs = freeTracker.lastLapMs;
        } else {
            _carSimState.currentLap = raceState.player.lap;
            _carSimState.currentSector = raceState.player.currentSector;
            _carSimState.lapTimeMs = raceState.player.lapTimeMs;
            _carSimState.bestLapMs = raceState.player.bestLapMs;
            _carSimState.lastLapMs = raceState.player.lastLapMs;
        }
        carEntity.updateVisuals(dt, physics.state, isSliding, _carSimState);
        engineBay.update(dt, physics.state.rpm, physics.state.throttle);

        // 3B. Driveclub Persistent Windshield Water Physics & GPU Normal/Mist FBO
        const curWeatherPreset = WEATHER_PRESETS[busState.weather] || WEATHER_PRESETS.day;
        if (windshieldRain && typeof windshieldRain.update === 'function') {
            const rInt = curWeatherPreset.rainIntensity || 0.0;
            const ws = carEntity.getWipersState ? carEntity.getWipersState() : { sweep: 0, active: false, dir: 1 };
            if (rInt > 0.01 || ws.active) {
                windshieldRain.update(dt, {
                    rainIntensity: rInt,
                    speedKmh: physics.state.speedKmh || 0,
                    latG: physics.state.latG || 0,
                    lonG: physics.state.lonG || 0,
                    wiperSweep: ws.sweep || 0,
                    wiperActive: Boolean(ws.active),
                    wiperDir: ws.dir || 1.0
                });
            }
        }

        // 4. Camera Update
        updateCamera(dt, totalTimeSec, playerMode);

        // 5. Tire Smoke, Rain Water-Spray Rooster Tails & Off-Track Gravel Emitters
        const weatherPreset = WEATHER_PRESETS[busState.weather] || WEATHER_PRESETS.day;
        const isWetSurface = weatherPreset.wetness > 0.44;
        const wheels = carEntity.getWheelWorldPositions();
        if (playerMode === 'driving') {
            const surfType = physics.state.surface.surfaceType;
            const yaw = carEntity.carRoot.rotation.y;
            const cosY = Math.cos(yaw);
            const sinY = Math.sin(yaw);
            _particleVel.set(
                -sinY * physics.state.vx - cosY * physics.state.vy,
                0,
                -cosY * physics.state.vx + sinY * physics.state.vy
            );

            const onPaved = (surfType === 'asphalt' || surfType === 'pit' || surfType === 'kerb');
            const wantsSmoke = (Math.abs(physics.state.rearSlipAngle) > 0.14 ||
                (physics.state.handbrake > 0.25 && physics.state.speedKmh > 12) ||
                physics.state.slipRatio > 0.35) && onPaved;

            if (wantsSmoke) {
                smokeEmitTimer += dt;
                if (smokeEmitTimer >= 0.030) {
                    smokeEmitTimer = 0.0;
                    const smokeInt = clamp(
                        Math.abs(physics.state.rearSlipAngle) * 2.2 + physics.state.handbrake * 0.85 + physics.state.slipRatio * 0.85,
                        0.5,
                        1.85
                    );
                    _smokePos.set(wheels.rl.x - cosY * 0.24, wheels.rl.y - VEHICLE_SPECS.wheelRadius + 0.08, wheels.rl.z + sinY * 0.24);
                    env.emitParticles('smoke', _smokePos, _particleVel, smokeInt);
                    _smokePos.set(wheels.rr.x + cosY * 0.24, wheels.rr.y - VEHICLE_SPECS.wheelRadius + 0.08, wheels.rr.z - sinY * 0.24);
                    env.emitParticles('smoke', _smokePos, _particleVel, smokeInt);
                    if (typeof env.emitSkidmark === 'function') {
                        const skidLen = clamp(Math.abs(physics.state.speedKmh) * 0.025 + 0.45, 0.55, 1.85);
                        _smokePos.set(wheels.rl.x, wheels.rl.y - VEHICLE_SPECS.wheelRadius, wheels.rl.z);
                        env.emitSkidmark(_smokePos, _particleVel, 0.28, skidLen);
                        _smokePos.set(wheels.rr.x, wheels.rr.y - VEHICLE_SPECS.wheelRadius, wheels.rr.z);
                        env.emitSkidmark(_smokePos, _particleVel, 0.28, skidLen);
                    }
                }
            }

            // Continuous aerodynamic wet-tarmac tire spray curtain behind player rear wheels (zero isolated puff balls!)
            if (isWetSurface && onPaved && Math.abs(physics.state.speedKmh) > 35) {
                sprayEmitTimer += dt;
                if (sprayEmitTimer >= 0.024) {
                    sprayEmitTimer = 0.0;
                    const sprayInt = clamp((Math.abs(physics.state.speedKmh) - 28) / 145.0, 0.16, 0.85);
                    _particleVel.set(
                        _particleVel.x * 0.32,
                        0.45 + sprayInt * 0.55,
                        _particleVel.z * 0.32
                    );
                    _smokePos.set(wheels.rl.x, wheels.rl.y - VEHICLE_SPECS.wheelRadius + 0.12, wheels.rl.z);
                    env.emitParticles('spray', _smokePos, _particleVel, sprayInt * 0.72);
                    _smokePos.set(wheels.rr.x, wheels.rr.y - VEHICLE_SPECS.wheelRadius + 0.12, wheels.rr.z);
                    env.emitParticles('spray', _smokePos, _particleVel, sprayInt * 0.72);
                }
            }

            if ((surfType === 'gravel' || surfType === 'grass') && physics.state.speedKmh > 10) {
                gravelEmitTimer += dt;
                if (gravelEmitTimer >= 0.042) {
                    gravelEmitTimer = 0.0;
                    const gravInt = clamp(physics.state.speedKmh / 72.0, 0.4, 2.2);
                    _smokePos.set(wheels.rl.x, wheels.rl.y - VEHICLE_SPECS.wheelRadius + 0.05, wheels.rl.z);
                    env.emitParticles('gravel', _smokePos, _particleVel, gravInt);
                    env.emitParticles('dust', _smokePos, _particleVel, gravInt * 0.45);
                    _smokePos.set(wheels.rr.x, wheels.rr.y - VEHICLE_SPECS.wheelRadius + 0.05, wheels.rr.z);
                    env.emitParticles('gravel', _smokePos, _particleVel, gravInt);
                    env.emitParticles('dust', _smokePos, _particleVel, gravInt * 0.45);
                }
            }
        }

        // Nearby AI rival rear tire water-spray rooster tails (rain), slide smoke & off-track gravel dust
        if (aiRacers && Array.isArray(aiRacers.racers)) {
            aiSprayEmitTimer += dt;
            if (aiSprayEmitTimer >= 0.060) {
                aiSprayEmitTimer = 0.0;
                const camP = camera.position;
                for (let ri = 0; ri < aiRacers.racers.length; ri++) {
                    const r = aiRacers.racers[ri];
                    if (!r || !r.root || !r.root.visible || Math.abs(r.speedKmh || 0) < 22) continue;
                    const dx = r.root.position.x - camP.x;
                    const dz = r.root.position.z - camP.z;
                    if (dx * dx + dz * dz > 6400.0) continue; // > 80m away
                    const rYaw = r.root.rotation.y;
                    // Car forward in Three.js is (-sin(yaw), -cos(yaw)) — FIXED from inverted 180 deg bug!
                    const fwdX = -Math.sin(rYaw);
                    const fwdZ = -Math.cos(rYaw);
                    const sideX = Math.cos(rYaw);
                    const sideZ = -Math.sin(rYaw);
                    const baseRx = r.root.position.x - fwdX * 1.50;
                    const baseRz = r.root.position.z - fwdZ * 1.50;
                    const baseRy = r.root.position.y + 0.16;

                    if (isWetSurface && r.surfaceType !== 'gravel' && r.surfaceType !== 'grass') {
                        const sInt = clamp((Math.abs(r.speedKmh) - 18) / 110.0, 0.32, 1.05);
                        _particleVel.set(-fwdX * 3.0, 0.78 + sInt * 0.75, -fwdZ * 3.0);
                        _smokePos.set(baseRx - sideX * 0.82, baseRy, baseRz - sideZ * 0.82);
                        env.emitParticles('spray', _smokePos, _particleVel, sInt * 0.72);
                        _smokePos.set(baseRx + sideX * 0.82, baseRy, baseRz + sideZ * 0.82);
                        env.emitParticles('spray', _smokePos, _particleVel, sInt * 0.72);
                    } else if (r.surfaceType === 'gravel' || r.surfaceType === 'grass') {
                        const gInt = clamp(Math.abs(r.speedKmh) / 90.0, 0.35, 1.25);
                        _particleVel.set(-fwdX * 2.2, 0.55 + gInt * 0.45, -fwdZ * 2.2);
                        _smokePos.set(baseRx - sideX * 0.82, baseRy - 0.04, baseRz - sideZ * 0.82);
                        env.emitParticles('dust', _smokePos, _particleVel, gInt * 0.55);
                        _smokePos.set(baseRx + sideX * 0.82, baseRy - 0.04, baseRz + sideZ * 0.82);
                        env.emitParticles('dust', _smokePos, _particleVel, gInt * 0.55);
                    } else if (r.isSliding) {
                        const smInt = clamp(Math.abs(r.slipAngle || 0.15) * 3.2, 0.35, 0.95);
                        _particleVel.set(-fwdX * 1.4, 0.32, -fwdZ * 1.4);
                        _smokePos.set(baseRx - sideX * 0.82, baseRy - 0.06, baseRz - sideZ * 0.82);
                        env.emitParticles('smoke', _smokePos, _particleVel, smInt * 0.65);
                        _smokePos.set(baseRx + sideX * 0.82, baseRy - 0.06, baseRz + sideZ * 0.82);
                        env.emitParticles('smoke', _smokePos, _particleVel, smInt * 0.65);
                    }
                }
            }
        }

        // (Removed oversized idle exhaust smoke puff — keeps rear Ferrari badge & emblem crisp in rain.)

        // 6. Environment, Shaders & Spatial Audio
        const focusPos = playerMode === 'walking' ? charSys.walkerGroup.position : carEntity.carRoot.position;
        if (playerMode === 'driving') {
            const cy = Math.cos(carEntity.carRoot.rotation.y);
            const sy = Math.sin(carEntity.carRoot.rotation.y);
            _focusVelVec.set(
                -sy * physics.state.vx - cy * physics.state.vy,
                0,
                -cy * physics.state.vx + sy * physics.state.vy
            );
            _hlDirVec.set(0, -0.08, -1).applyQuaternion(carEntity.carRoot.quaternion).normalize();
            _hlOriginVec.set(0, 0.62, -1.9).applyQuaternion(carEntity.carRoot.quaternion).add(carEntity.carRoot.position);
        } else {
            _focusVelVec.set(0, 0, 0);
        }
        carEntity.carChassis.updateMatrixWorld(false);
        _carInvMat.copy(carEntity.carChassis.matrixWorld).invert();
        _envContext.weather = busState.weather;
        _envContext.wheelPositions = wheels;
        _envContext.physicsState = physics.state;
        _envContext.isSliding = isSliding;
        _envContext.focusVel = _focusVelVec;
        _envContext.headlightsOn = Boolean(playerMode === 'driving' && (weatherPreset.headlightsOn || busState.headlightsOn));
        _envContext.headlightOrigin = _hlOriginVec;
        _envContext.headlightDir = _hlDirVec;
        _envContext.carInvMatrix = _carInvMat;
        _envContext.inCockpitView = (cameraMode === 'cockpit' && playerMode === 'driving');
        env.update(dt, focusPos, _envContext);

        shaderSystem.updateWeatherShaderUniforms(weatherPreset.wetness, totalTimeSec, null, busState.weather);

        if (playerMode === 'driving') {
            audio.update(
                physics.state.rpm,
                physics.state.throttle,
                physics.state.screech || 0,
                physics.state.surface.surfaceType,
                physics.state.speedKmh
            );
        } else {
            audio.update(VEHICLE_SPECS.idleRpm, 0.0, 0.0, 'asphalt', 0.0);
        }
        camera.getWorldDirection(_camFwd);
        audio.updateRivalSpatialAudio(camera.position, _camFwd, aiRacers.racers);

        // 7. HUD Telemetry & Standings
        const standings = aiRacers.getStandingRows(raceState.player.totalProgress, raceState.player.lap, 'Player');
        hud.updateRaceStandings(standings);

        _hudSimState.dt = dt;
        _hudSimState.fps = smokeFps;
        _hudSimState.frameMs = rawFrameMs;
        _hudSimState.gpuLabel = webglAdapterLabel;
        _hudSimState.graphicsMode = activeGraphicsMode;
        _hudSimState.graphicsTier = activeGraphicsTier;
        _hudSimState.playerX = focusPos.x;
        _hudSimState.playerZ = focusPos.z;
        _hudSimState.playerYaw = playerMode === 'walking' ? charSys.walkerGroup.rotation.y : carEntity.carRoot.rotation.y;
        _hudSimState.canEnterCar = playerMode === 'walking' ? charSys.canEnterCar(carEntity.carRoot) : false;
        _hudSimState.redCount = raceState.redCount;
        if (raceState.phase === 'FREE_ROAM') {
            _hudSimState.currentLap = freeTracker.lap;
            _hudSimState.currentSector = freeTracker.sector;
            _hudSimState.lapTimeMs = freeTracker.lapTimeMs;
            _hudSimState.bestLapMs = freeTracker.bestLapMs;
            _hudSimState.lastLapMs = freeTracker.lastLapMs;
        } else {
            _hudSimState.currentLap = raceState.player.lap;
            _hudSimState.currentSector = raceState.player.currentSector;
            _hudSimState.lapTimeMs = raceState.player.lapTimeMs;
            _hudSimState.bestLapMs = raceState.player.bestLapMs;
            _hudSimState.lastLapMs = raceState.player.lastLapMs;
        }
        hud.update(physics.state, _hudSimState, aiRacers.racers);

        // 7B. Shadow Map Update Cadence Throttling + Frame-Budget Staggering
        // Prevents Shadow Pass, CubeCamera PMREM bake, and Planar Road Reflection from stacking onto one spike frame!
        let heavyPassUsedThisFrame = false;
        if (activeSettings && activeSettings.shadows && activeSettings.shadowRateHz < 60) {
            shadowUpdateTimer += rawDt;
            if (shadowUpdateTimer >= (1.0 / activeSettings.shadowRateHz)) {
                shadowUpdateTimer = 0.0;
                renderer.shadowMap.needsUpdate = true;
                heavyPassUsedThisFrame = true;
            }
        }

        // 7C. Stall-Free Time-Sliced Real-Time Car Reflection CubeMap Probe (1 face/step, 256px HalfFloat!)
        // Pauses idle re-bakes inside 1st-person cockpit (after initial dirty bake) to eliminate 150ms PMREM stutter spikes!
        const inCockpitView = (cameraMode === 'cockpit' && busState.playerMode === 'driving');
        if (activeSettings && activeSettings.realtimeReflections && cubeCamera && cubeRenderTarget && carEntity && carEntity.carRoot) {
            const cp = carEntity.carRoot.position;
            const cYaw = carEntity.carRoot.rotation.y;
            cubeCamera.position.set(cp.x, cp.y + 0.88, cp.z);
            const movedDistSq = (cp.x - cubeLastBakeX) * (cp.x - cubeLastBakeX) + (cp.z - cubeLastBakeZ) * (cp.z - cubeLastBakeZ);
            const turned = Math.abs(wrapAngle(cYaw - cubeLastBakeYaw));
            const wantsRefresh = cubeDirtyFaces || (!inCockpitView && (movedDistSq >= 25.0 || turned >= 0.25));
            cubeReflectTimer += rawDt;

            const faceCam = cubeCamera.children[cubeFaceCursor];
            const cubeAllowNow = !heavyPassUsedThisFrame || cubeLastBakeX > 1e8 || cubeSkippedStreak >= 3;
            if (wantsRefresh && faceCam && (cubeDirtyFaces || cubeReflectTimer >= 0.065)) {
                if (!cubeAllowNow) {
                    cubeSkippedStreak += 1;
                } else {
                    cubeSkippedStreak = 0;
                    heavyPassUsedThisFrame = true;
                    cubeReflectTimer = 0.0;
                    cubeDirtyFaces = true;
                    if (cubeCamera.coordinateSystem !== renderer.coordinateSystem) {
                        cubeCamera.coordinateSystem = renderer.coordinateSystem;
                        cubeCamera.updateCoordinateSystem();
                    }
                    const prevVis = carEntity.carRoot.visible;
                    const prevAutoSh = renderer.shadowMap.autoUpdate;
                    const prevRT = renderer.getRenderTarget();
                    const prevFace = renderer.getActiveCubeFace();
                    const prevMip = renderer.getActiveMipmapLevel();
                    const prevXr = renderer.xr.enabled;
                    const planarU = shaderSystem?.getUniforms?.()?.uPlanarReflActive;
                    const prevPlanarActive = planarU ? planarU.value : 0.0;

                    carEntity.carRoot.visible = false;
                    renderer.shadowMap.autoUpdate = false;
                    renderer.xr.enabled = false;
                    if (planarU) planarU.value = 0.0;
                    if (env && typeof env.setReflectionMicroCull === 'function') env.setReflectionMicroCull(true);
                    cubeCamera.updateMatrixWorld(true);
                    const isLastFace = (cubeFaceCursor === 5);
                    cubeRenderTarget.texture.generateMipmaps = isLastFace;
                    renderer.setRenderTarget(cubeRenderTarget, cubeFaceCursor);
                    renderer.render(scene, faceCam);
                    renderer.setRenderTarget(prevRT, prevFace, prevMip);
                    renderer.xr.enabled = prevXr;
                    if (isLastFace) {
                        cubeDirtyFaces = false;
                        cubeLastBakeX = cp.x;
                        cubeLastBakeZ = cp.z;
                        cubeLastBakeYaw = cYaw;
                        cubeRenderTarget.texture.needsPMREMUpdate = true;
                    }
                    if (env && typeof env.setReflectionMicroCull === 'function') env.setReflectionMicroCull(false);
                    if (planarU) planarU.value = prevPlanarActive;
                    renderer.shadowMap.autoUpdate = prevAutoSh;
                    carEntity.carRoot.visible = prevVis;
                    cubeFaceCursor = (cubeFaceCursor + 1) % 6;
                }
            }
        }

        // 7D. Real-Time Half-Res Planar Road Reflection Pass (staggered away from shadow/CubeCamera spikes)
        if (activeSettings && activeSettings.roadReflections && env && typeof env.renderPlanarReflection === 'function') {
            if (!heavyPassUsedThisFrame || !planarHasRunOnce || planarSkippedStreak >= 2) {
                planarSkippedStreak = 0;
                if (env.renderPlanarReflection(camera)) {
                    planarHasRunOnce = true;
                    heavyPassUsedThisFrame = true;
                }
            } else {
                planarSkippedStreak += 1;
            }
        }

        // 7E. Real-Time Panoramic Car Mirror Pass (Interior Rear-View + Left/Right Wing Mirrors)
        const mirrorMode = resolveMirrorQuality(activeSettings);
        if (mirrorMode !== 'off' && mirrorRenderTarget && mirrorCamera && carEntity && carEntity.carChassis) {
            mirrorUpdateTimer += rawDt;
            const mirrorInterval = inCockpitView
                ? (mirrorMode === 'ultra' ? 0.0 : 0.033)
                : 0.25;
            const mirrorDue = !mirrorHasRunOnce || mirrorUpdateTimer >= mirrorInterval;
            const mirrorAllowNow = !heavyPassUsedThisFrame || !mirrorHasRunOnce || mirrorSkippedStreak >= 2 || mirrorMode === 'ultra';
            if (mirrorDue) {
                if (!mirrorAllowNow) {
                    mirrorSkippedStreak += 1;
                } else {
                    mirrorSkippedStreak = 0;
                    mirrorUpdateTimer = 0.0;
                    mirrorHasRunOnce = true;

                    carEntity.carChassis.updateMatrixWorld(true);
                    _mirrorEyeWorld.copy(_mirrorEyeLocal).applyMatrix4(carEntity.carChassis.matrixWorld);
                    _mirrorLookWorld.copy(_mirrorLookLocal).applyMatrix4(carEntity.carChassis.matrixWorld);
                    carEntity.carChassis.getWorldQuaternion(_chassisWorldQuat);
                    _mirrorUpWorld.set(0, 1, 0).applyQuaternion(_chassisWorldQuat).normalize();

                    mirrorCamera.position.copy(_mirrorEyeWorld);
                    mirrorCamera.up.copy(_mirrorUpWorld);
                    mirrorCamera.lookAt(_mirrorLookWorld);
                    mirrorCamera.updateMatrixWorld(true);

                    const prevVis = carEntity.carRoot.visible;
                    const prevAutoSh = renderer.shadowMap.autoUpdate;
                    const prevRT = renderer.getRenderTarget();
                    const prevXr = renderer.xr.enabled;
                    const planarU = shaderSystem?.getUniforms?.()?.uPlanarReflActive;
                    const prevPlanarActive = planarU ? planarU.value : 0.0;

                    carEntity.carRoot.visible = false;
                    renderer.shadowMap.autoUpdate = false;
                    renderer.xr.enabled = false;
                    if (planarU) planarU.value = 0.0;
                    if (env && typeof env.setReflectionMicroCull === 'function') env.setReflectionMicroCull(true);

                    renderer.setRenderTarget(mirrorRenderTarget);
                    renderer.clear(true, true, false);
                    renderer.render(scene, mirrorCamera);
                    renderer.setRenderTarget(prevRT);

                    renderer.xr.enabled = prevXr;
                    if (env && typeof env.setReflectionMicroCull === 'function') env.setReflectionMicroCull(false);
                    if (planarU) planarU.value = prevPlanarActive;
                    renderer.shadowMap.autoUpdate = prevAutoSh;
                    carEntity.carRoot.visible = prevVis;
                }
            }
        }

        // 8. Post-Processing Render
        post.render(dt, {
            speedKmh: physics.state.speedKmh,
            latG: physics.state.latG,
            speedNorm: clamp((physics.state.speedKmh - 95.0) / 225.0, 0.0, 1.0),
            totalTime: totalTimeSec,
            weather: busState.weather,
            inCockpitView
        });

        // 9. Live Adaptive Auto-Scaler (FPS-cap aware & paused while Settings modal is open)
        const allowDynamicScale = activeSettings && (activeSettings.mode === 'auto' || activeSettings.dynamicRes);
        const modalPaused = hud && typeof hud.isSettingsOpen === 'function' && hud.isSettingsOpen();
        if (allowDynamicScale && !modalPaused && totalTimeSec > 3.5 && (typeof document === 'undefined' || !document.hidden)) {
            autoWinFrames += 1;
            autoWinTime += rawDt;
            if (autoWinTime >= 2.5) {
                const winFps = autoWinFrames / Math.max(0.001, autoWinTime);
                autoWinFrames = 0;
                autoWinTime = 0.0;
                const targetFps = (activeSettings.fpsCap > 0) ? Math.min(60, activeSettings.fpsCap) : 60;
                const hardLow = targetFps * 0.58;
                const softLow = targetFps * 0.78;
                const recoverHigh = targetFps * 0.94;
                const curPreset = GRAPHICS_PRESETS[activeGraphicsTier] || GRAPHICS_PRESETS.medium;
                const curIdx = TIER_ORDER.indexOf(activeGraphicsTier);

                if (winFps < hardLow) {
                    lowFpsStreak = 0;
                    highFpsStreak = 0;
                    if (activeSettings.mode === 'auto' && curIdx > 0) {
                        applyGraphicsQuality(TIER_ORDER[curIdx - 1], 'auto', null, false);
                    } else if (activeSettings.dpr > 0.52) {
                        applySettings({ ...activeSettings, dpr: clamp(activeSettings.dpr - 0.10, 0.5, 1.5) }, { announce: false, persist: false });
                    }
                } else if (winFps < softLow) {
                    highFpsStreak = 0;
                    lowFpsStreak += 1;
                    if (lowFpsStreak >= 2) {
                        lowFpsStreak = 0;
                        if (activeSettings.dpr > Math.max(0.5, curPreset.minDpr) + 0.02) {
                            applySettings({ ...activeSettings, dpr: clamp(activeSettings.dpr - 0.10, 0.5, 1.5) }, { announce: false, persist: false });
                        } else if (activeSettings.mode === 'auto' && curIdx > 0) {
                            applyGraphicsQuality(TIER_ORDER[curIdx - 1], 'auto', null, false);
                        }
                    }
                } else if (winFps >= recoverHigh) {
                    lowFpsStreak = 0;
                    highFpsStreak += 1;
                    if (highFpsStreak >= 3) {
                        highFpsStreak = 0;
                        const maxGoal = activeSettings.mode === 'auto' ? curPreset.maxDpr : 1.0;
                        if (activeSettings.dpr < maxGoal - 0.02) {
                            applySettings({ ...activeSettings, dpr: clamp(activeSettings.dpr + 0.08, 0.5, maxGoal) }, { announce: false, persist: false });
                        }
                    }
                } else {
                    lowFpsStreak = 0;
                    highFpsStreak = 0;
                }
            }
        }

        requestAnimationFrame(stepFrame);
    }

    // Snap initial camera cleanly behind spawn before hiding preloader
    updateCamera(0.016, 0.0, 'driving');
    hud.setLoadingProgress(1.0, 'Simulation Online');
    hud.hideLoadingScreen();

    // ------------------------------------------------------------------------
    // 8. READ-ONLY INSPECTION & QA CONTROL HANDLE (`window.__APEX_SIM__`)
    // ------------------------------------------------------------------------
    const simHandle = Object.freeze({
        getTelemetry: () => {
            const busState = SimBus.getState();
            const rs = aiRacers.getRaceState();
            const ps = physics.state;
            const pos = carEntity.carRoot.position;
            const standings = aiRacers.getStandingRows(rs.player.totalProgress, rs.player.lap, 'Player');
            return {
                playerMode: busState.playerMode,
                cameraMode,
                weather: busState.weather,
                driveMode: busState.driveMode,
                hoodOpen: engineBay.getState().hoodOpen,
                carColor: busState.carColor,
                audioMuted: busState.audioMuted,
                position: { x: pos.x, y: pos.y, z: pos.z },
                yaw: carEntity.carRoot.rotation.y,
                roadPitch: ps.roadPitch,
                roadRoll: ps.roadRoll,
                physics: {
                    speedKmh: ps.speedKmh,
                    vx: ps.vx,
                    vy: ps.vy,
                    yawRate: ps.yawRate,
                    steerAngle: ps.steerAngle,
                    throttle: ps.throttle,
                    brake: ps.brake,
                    handbrake: ps.handbrake,
                    gear: ps.gear,
                    rpm: ps.rpm,
                    manualMode: ps.manualMode,
                    latG: ps.latG,
                    lonG: ps.lonG,
                    suspPitch: ps.suspPitch,
                    suspRoll: ps.suspRoll,
                    rearSlipAngle: ps.rearSlipAngle,
                    slipRatio: ps.slipRatio,
                    isSliding: ps.isSliding,
                    tcActive: ps.tcActive,
                    absActive: ps.absActive,
                    escActive: ps.escActive,
                    driftActive: ps.driftActive,
                    pitSpeedWarning: ps.pitSpeedWarning,
                    surfaceType: ps.surface.surfaceType,
                    signedOffset: ps.surface.signedOffset,
                    arcDist: ps.surface.arcDist,
                    groundY: ps.surface.groundY
                },
                race: {
                    phase: rs.phase,
                    redCount: rs.redCount,
                    lightsOut: rs.lightsOut,
                    raceTimeMs: rs.raceTimeMs,
                    currentLap: rs.phase === 'FREE_ROAM' ? freeTracker.lap : rs.player.lap,
                    totalLaps: CIRCUIT_CONSTANTS.TOTAL_LAPS,
                    currentSector: rs.phase === 'FREE_ROAM' ? freeTracker.sector : rs.player.currentSector,
                    lapTimeMs: rs.phase === 'FREE_ROAM' ? freeTracker.lapTimeMs : rs.player.lapTimeMs,
                    bestLapMs: rs.phase === 'FREE_ROAM' ? freeTracker.bestLapMs : rs.player.bestLapMs,
                    lastLapMs: rs.phase === 'FREE_ROAM' ? freeTracker.lastLapMs : rs.player.lastLapMs,
                    standings
                },
                character: charSys.getState(),
                engineBay: engineBay.getState(),
                environment: (() => {
                    const st = env.getEnvironmentStats();
                    return {
                        weather: st.weather,
                        barrierSegments: st.barrierSegments,
                        treeCount: st.treeCount,
                        spectatorCount: st.spectatorCount,
                        marshalCount: st.marshalCount,
                        floodlightCount: st.floodlightCount
                    };
                })(),
                racers: aiRacers.racers.map((r) => ({
                    id: r.id,
                    name: r.name,
                    number: r.number,
                    x: r.x,
                    y: r.y,
                    z: r.z,
                    yaw: r.yaw,
                    speedKmh: r.speedKmh,
                    lap: r.lap,
                    totalProgress: r.totalProgress,
                    finished: r.finished
                })),
                camera: {
                    mode: cameraMode,
                    fov: camera.fov,
                    position: { x: camera.position.x, y: camera.position.y, z: camera.position.z }
                },
                graphics: {
                    mode: activeGraphicsMode,
                    tier: activeGraphicsTier,
                    dpr: Number(renderer.getPixelRatio().toFixed(2)),
                    postMode: (post && typeof post.getPostMode === 'function') ? post.getPostMode() : 'full',
                    fpsCap: activeSettings ? activeSettings.fpsCap : 60,
                    aiCount: aiRacers && typeof aiRacers.getActiveCount === 'function' ? aiRacers.getActiveCount() : 4,
                    gpuPreference: activeGpuPreference,
                    settings: { ...activeSettings }
                }
            };
        },
        setWeather: (k) => setWeather(k),
        setCameraMode: (m) => setCameraMode(m),
        setDriveMode: (d) => setDriveMode(d),
        setCarColor: (c) => setCarColor(c),
        setGraphicsQuality: (q) => setGraphicsQuality(q),
        getSettings: () => ({ ...activeSettings }),
        setSettings: (patch) => updateSettings(patch),
        openSettings: (open) => hud.openSettings(open),
        toggleHood: (open) => toggleHood(open),
        toggleWipers: () => carEntity.toggleWipers?.(),
        setWipersMode: (m) => carEntity.setWipersMode?.(m),
        togglePlayerMode: () => togglePlayerMode(),
        startRace: (opts) => startRace(opts),
        startFreeRoam: () => startFreeRoam(),
        resetCar: () => resetCar(false),
        stepControl: (keysObj) => {
            virtualKeys = keysObj && typeof keysObj === 'object' ? { ...keysObj } : null;
        },
        getSceneStats: () => ({
            webglRenderer: webglAdapterLabel,
            fps: Math.round(smokeFps),
            calls: lastSceneCalls || renderer.info.render.calls,
            triangles: lastSceneTriangles || renderer.info.render.triangles,
            geometries: renderer.info.memory.geometries,
            textures: renderer.info.memory.textures
        })
    });

    Object.defineProperty(window, '__APEX_SIM__', {
        value: simHandle,
        writable: false,
        configurable: true,
        enumerable: true
    });

    lastRenderedMs = performance.now();
    requestAnimationFrame(stepFrame);
    return simHandle;
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    const boot = () => {
        init().catch((err) => {
            console.error('[APEX SOVEREIGN GT] Initialization error:', err);
            const statusEl = document.getElementById('apex-load-status');
            if (statusEl) {
                statusEl.textContent = `Startup error: ${err && err.message ? err.message : String(err)}`;
            }
        });
    };
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot, { once: true });
    } else {
        boot();
    }
}
