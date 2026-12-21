/**
 * @file src/entities.js
 * @description Player Car Entity Loader, PBR Material Router, Wheel/Rotor/Caliper
 * Separation, Articulated Hood/Decklid Pivots, Grounded AO Contact Shadow, and
 * Detached Steering Wheel Rig for Apex Sovereign GT.
 *
 * Implements `PlayerCarEntityContract` from `src/contracts.js`:
 * `createPlayerCarEntity(simBus, shaderHooks = {})`
 *   -> { carRoot, carChassis, setCarColor, updateVisuals, getWheelWorldPositions, load,
 *        engineHoodPivot, frontHoodPivot, exhaustAnchor, setHeadlightsOn, getSteeringWheel }
 */

import * as THREE from '../lib/three.module.min.js';
import { mergeGeometries } from '../lib/addons/utils/BufferGeometryUtils.js';
import {
    CIRCUIT_CONSTANTS,
    VEHICLE_SPECS,
    WEATHER_PRESETS,
    GENERATED_TEXTURES,
    getTerrainHeight,
    SIM_EVENTS,
    SimBus
} from './contracts.js';
import { clamp } from './core/math.js';
import { isBrowserDomAvailable, loadTextureSafe, createSharedGLTFLoader, loadGltfSource, makeFallbackTex } from './core/assets.js';
import { createGpuClusterDisplay } from './cockpit/cluster-shader.js';

const LOCAL_Y_AXIS = new THREE.Vector3(0, 1, 0);

function createCanvasSurface(width, height) {
    if (typeof document === 'undefined') return null;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext ? canvas.getContext('2d') : null;
    if (!ctx || typeof ctx.save !== 'function' || typeof ctx.translate !== 'function' ||
        typeof ctx.scale !== 'function' || typeof ctx.arc !== 'function' ||
        typeof ctx.quadraticCurveTo !== 'function') {
        return null;
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    return { canvas, ctx, tex };
}

export const CAR_PAINT_PRESETS = Object.freeze({
    rosso:   Object.freeze({ label: 'Rosso Corsa',    color: 0x8f0606, metalness: 0.32, roughness: 0.12 }),
    giallo:  Object.freeze({ label: 'Giallo Modena',  color: 0xe0a208, metalness: 0.22, roughness: 0.14 }),
    nero:    Object.freeze({ label: 'Nero Daytona',   color: 0x111317, metalness: 0.32, roughness: 0.14 }),
    onyx:    Object.freeze({ label: 'Nero Daytona',   color: 0x111317, metalness: 0.32, roughness: 0.14 }),
    blu:     Object.freeze({ label: 'Blu Corsa',      color: 0x0f348c, metalness: 0.40, roughness: 0.15 }),
    blue:    Object.freeze({ label: 'Blu Corsa',      color: 0x0f348c, metalness: 0.40, roughness: 0.15 }),
    grigio:  Object.freeze({ label: 'Grigio Titanio', color: 0x7c8491, metalness: 0.58, roughness: 0.17 }),
    verde:   Object.freeze({ label: 'Verde Mantis',   color: 0x2ea022, metalness: 0.32, roughness: 0.15 }),
    emerald: Object.freeze({ label: 'Verde British',  color: 0x053b21, metalness: 0.35, roughness: 0.15 })
});

// Exact node name sets from verified apex_gt_master.glb (ZERO substring clobbering!)
const PAINT_MESH_NAMES = new Set(['body', 'decklid_body', 'fronthood_body']);
const CARBON_MESH_NAMES = new Set([
    'carbon_fibre', 'carbon fibre', 'carbon_fibre_trim',
    'decklid_liner', 'fronthood_liner', 'engine_bay_frame', 'frunk_bay_tub',
    'steering_carbon'
]);
const ALCANTARA_MESH_NAMES = new Set([
    'steering_leather', 'steering_column', 'interior_dark', 'decklid_dark', 'fronthood_dark'
]);
const CHROME_MESH_NAMES = new Set([
    'chrome', 'metal', 'decklid_chrome', 'steering_metal',
    'nuts_fl', 'nuts_fr', 'nuts_rl', 'nuts_rr'
]);
const RIM_MESH_NAMES = new Set([
    'rim_fl', 'rim_fr', 'rim_rl', 'rim_rr',
    'rim_spokes_fl', 'rim_spokes_fr', 'rim_spokes_rl', 'rim_spokes_rr'
]);
const TIRE_MESH_NAMES = new Set(['tire_fl', 'tire_fr', 'tire_rl', 'tire_rr']);
const WIPER_TRIM_NAMES = new Set(['wipers']);
const ROTOR_MESH_NAMES = new Set(['rotor_fl', 'rotor_fr', 'rotor_rl', 'rotor_rr']);
const CALIPER_MESH_NAMES = new Set(['caliper_fl', 'caliper_fr', 'caliper_rl', 'caliper_rr']);
const YELLOW_EMBLEM_NAMES = new Set([
    'yellow_trim', 'steering_centre',
    'centre_yellow_trim_fl', 'centre_yellow_trim_fr', 'centre_yellow_trim_rl', 'centre_yellow_trim_rr'
]);
const ROSSO_TRIM_NAMES = new Set(['trim', 'steering_trim']);
const GRILL_MESH_NAMES = new Set(['grills', 'decklid_grills']);
const HEADLIGHT_MESH_NAMES = new Set(['lights', 'leds']);
const TAILLIGHT_MESH_NAMES = new Set(['lights_red']);
const BRAKELIGHT_MESH_NAMES = new Set(['lights_brake']);

const DECKLID_NODE_NAMES = new Set([
    'decklid_body', 'decklid_grills', 'decklid_dark', 'decklid_chrome', 'decklid_liner'
]);
const FRONTHOOD_NODE_NAMES = new Set([
    'fronthood_body', 'fronthood_dark', 'fronthood_liner'
]);

/**
 * Creates the player car entity matching `PlayerCarEntityContract`.
 *
 * @param {typeof SimBus} [simBus=SimBus]
 * @param {Partial<import('./contracts.js').ShadersModuleContract>} [shaderHooks={}]
 */
export function createPlayerCarEntity(simBus = SimBus, shaderHooks = {}) {
    const bus = simBus || SimBus;
    const hooks = shaderHooks || {};
    const texLoader = isBrowserDomAvailable() ? new THREE.TextureLoader() : null;

    // ------------------------------------------------------------------------
    // 1. ROOT, CHASSIS, GROUNDED AO SHADOW & ARTICULATED PIVOTS
    // ------------------------------------------------------------------------
    const spawn = CIRCUIT_CONSTANTS.PLAYER_SPAWN;
    const spawnY = getTerrainHeight(spawn.x, spawn.z);

    const carRoot = new THREE.Group();
    carRoot.name = 'carRoot';
    carRoot.position.set(spawn.x, spawnY, spawn.z);
    carRoot.rotation.order = 'YXZ';
    carRoot.rotation.y = spawn.yaw;

    const carChassis = new THREE.Group();
    carChassis.name = 'carChassis';
    carRoot.userData.carChassis = carChassis;
    carRoot.add(carChassis);

    // Grounded Baked AO Contact Shadow anchored on carRoot (road-slope aligned, zero suspension bounce!)
    function createGroundedContactShadowTex() {
        if (!isBrowserDomAvailable()) {
            return makeFallbackTex(0, 0, 0, 224);
        }
        const cvs = document.createElement('canvas');
        cvs.width = 256;
        cvs.height = 512;
        const ctx = cvs.getContext('2d');
        // Seed immediately with soft planted underbody + rear-diffuser elliptical shadow
        ctx.clearRect(0, 0, 256, 512);
        const grad = ctx.createRadialGradient(128, 268, 28, 128, 260, 128);
        grad.addColorStop(0.0, 'rgba(0, 0, 0, 0.96)');
        grad.addColorStop(0.55, 'rgba(0, 0, 0, 0.72)');
        grad.addColorStop(0.85, 'rgba(0, 0, 0, 0.18)');
        grad.addColorStop(1.0, 'rgba(0, 0, 0, 0.0)');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, 256, 512);

        const tex = new THREE.CanvasTexture(cvs);
        tex.colorSpace = THREE.SRGBColorSpace;

        const img = new Image();
        img.onload = () => {
            ctx.clearRect(0, 0, 256, 512);
            ctx.drawImage(img, 0, 0, 256, 512);
            const imgData = ctx.getImageData(0, 0, 256, 512);
            const px = imgData.data;
            for (let y = 0; y < 512; y++) {
                const rearBoost = y > 330 ? 1.18 : 1.05; // enrich rear diffuser contact shadow
                for (let x = 0; x < 256; x++) {
                    const idx = (y * 256 + x) * 4;
                    const lum = px[idx] / 255.0;
                    const alpha = clamp((1.0 - lum) * rearBoost, 0.0, 1.0);
                    px[idx] = 0;
                    px[idx + 1] = 0;
                    px[idx + 2] = 0;
                    px[idx + 3] = Math.round(alpha * 255);
                }
            }
            ctx.putImageData(imgData, 0, 0);
            tex.needsUpdate = true;
        };
        img.src = 'lib/textures/ferrari_ao.png';
        return tex;
    }

    const aoTex = createGroundedContactShadowTex();
    const aoPlane = new THREE.Mesh(
        new THREE.PlaneGeometry(0.655 * 4.05, 1.30 * 4.05),
        new THREE.MeshBasicMaterial({
            map: aoTex,
            blending: THREE.NormalBlending,
            toneMapped: false,
            transparent: true,
            opacity: 0.88,
            depthWrite: false,
            polygonOffset: true,
            polygonOffsetFactor: -2,
            polygonOffsetUnits: -2
        })
    );
    aoPlane.name = 'carContactShadowAO';
    aoPlane.rotation.x = -Math.PI / 2;
    aoPlane.position.set(0, 0.015, 0);
    aoPlane.renderOrder = 2;
    carRoot.add(aoPlane);

    // Wheel steering carriers (on carRoot so tires NEVER sink into road during chassis dive/roll!)
    const pivotFL = new THREE.Group(); pivotFL.name = 'wheelPivot_FL'; pivotFL.position.set(...VEHICLE_SPECS.pivots.FL);
    const pivotFR = new THREE.Group(); pivotFR.name = 'wheelPivot_FR'; pivotFR.position.set(...VEHICLE_SPECS.pivots.FR);
    const pivotRL = new THREE.Group(); pivotRL.name = 'wheelPivot_RL'; pivotRL.position.set(...VEHICLE_SPECS.pivots.RL);
    const pivotRR = new THREE.Group(); pivotRR.name = 'wheelPivot_RR'; pivotRR.position.set(...VEHICLE_SPECS.pivots.RR);
    carRoot.add(pivotFL, pivotFR, pivotRL, pivotRR);

    // Wheel rolling spin groups (children of steering pivots; calipers stay on pivot, NOT spin!)
    const spinFL = new THREE.Group(); spinFL.name = 'wheelSpin_FL'; pivotFL.add(spinFL);
    const spinFR = new THREE.Group(); spinFR.name = 'wheelSpin_FR'; pivotFR.add(spinFR);
    const spinRL = new THREE.Group(); spinRL.name = 'wheelSpin_RL'; pivotRL.add(spinRL);
    const spinRR = new THREE.Group(); spinRR.name = 'wheelSpin_RR'; pivotRR.add(spinRR);

    // Articulated Hinges for Rear Engine Decklid & Front Frunk Hood (on carChassis)
    const engineHoodPivot = new THREE.Group();
    engineHoodPivot.name = 'engineHoodPivot';
    engineHoodPivot.position.set(...VEHICLE_SPECS.engineHoodPivot);
    carChassis.add(engineHoodPivot);

    const frontHoodPivot = new THREE.Group();
    frontHoodPivot.name = 'frontHoodPivot';
    frontHoodPivot.position.set(...VEHICLE_SPECS.frontHoodPivot);
    carChassis.add(frontHoodPivot);

    const exhaustAnchor = new THREE.Group();
    exhaustAnchor.name = 'exhaustAnchor';
    exhaustAnchor.position.set(...VEHICLE_SPECS.exhaustFlamesPos);
    carChassis.add(exhaustAnchor);

    carChassis.userData.engineHoodPivot = engineHoodPivot;
    carChassis.userData.frontHoodPivot = frontHoodPivot;
    carChassis.userData.exhaustAnchor = exhaustAnchor;

    // Lightweight non-shadow SpotLight pair for Night/Rain driving beams
    const headlightSpotL = new THREE.SpotLight(0xfff6e5, 0, 75, Math.PI * 0.24, 0.55, 1.4);
    headlightSpotL.castShadow = false;
    headlightSpotL.position.set(-0.68, 0.62, -1.95);
    headlightSpotL.target.position.set(-0.45, 0.0, -24.0);
    const headlightSpotR = new THREE.SpotLight(0xfff6e5, 0, 75, Math.PI * 0.24, 0.55, 1.4);
    headlightSpotR.castShadow = false;
    headlightSpotR.position.set(0.68, 0.62, -1.95);
    headlightSpotR.target.position.set(0.45, 0.0, -24.0);
    carChassis.add(headlightSpotL, headlightSpotL.target, headlightSpotR, headlightSpotR.target);

    // ------------------------------------------------------------------------
    // 2. GENERATED PBR TEXTURES & CALIBRATED AUTOMOTIVE MATERIALS
    // ------------------------------------------------------------------------
    const flakeNor = loadTextureSafe(texLoader, GENERATED_TEXTURES.flake.nor, { wrapRepeat: true, repeatX: 28, repeatY: 28 });

    const carbonDiff = loadTextureSafe(texLoader, GENERATED_TEXTURES.carbon.diff, {
        srgb: true,
        wrapRepeat: true,
        repeatX: 3,
        repeatY: 3,
        anisotropy: 2
    });

    const alcantaraNor = loadTextureSafe(texLoader, GENERATED_TEXTURES.alcantara.nor, { wrapRepeat: true, repeatX: 4, repeatY: 4 });

    const rotorDiff = loadTextureSafe(texLoader, GENERATED_TEXTURES.rotor.diff, { srgb: true, wrapRepeat: true });
    const rotorNor = loadTextureSafe(texLoader, GENERATED_TEXTURES.rotor.nor, { wrapRepeat: true });
    const rotorRough = loadTextureSafe(texLoader, GENERATED_TEXTURES.rotor.rough, { wrapRepeat: true });

    const initialPaint = CAR_PAINT_PRESETS.rosso;
    const fallbackPaintMat = new THREE.MeshPhysicalMaterial({
        name: 'ApexCarPaint',
        color: initialPaint.color,
        metalness: initialPaint.metalness,
        roughness: initialPaint.roughness,
        clearcoat: 1.0,
        clearcoatRoughness: 0.03,
        normalMap: flakeNor,
        normalScale: new THREE.Vector2(0.055, 0.055),
        envMapIntensity: 1.25,
        side: THREE.DoubleSide
    });
    const matCarPaint = (typeof hooks.createAutomotivePaintMaterial === 'function')
        ? (hooks.createAutomotivePaintMaterial({
            colorHex: initialPaint.color,
            metalness: initialPaint.metalness,
            roughness: initialPaint.roughness,
            clearcoat: 1.0,
            flakeNormalMap: flakeNor
        }) || fallbackPaintMat)
        : fallbackPaintMat;

    const fallbackCarbonMat = new THREE.MeshPhysicalMaterial({
        name: 'ApexCarbonFiber',
        color: 0xffffff,
        map: carbonDiff,
        normalMap: null,
        roughnessMap: null,
        roughness: 0.60,
        metalness: 0.02,
        clearcoat: 0.0,
        clearcoatRoughness: 1.0,
        specularIntensity: 0.05,
        envMapIntensity: 0.16,
        side: THREE.DoubleSide
    });
    const matCarbon = (typeof hooks.createCarbonFiberMaterial === 'function')
        ? (hooks.createCarbonFiberMaterial({
            map: carbonDiff,
            normalMap: null,
            roughnessMap: null,
            roughness: 0.60,
            envMapIntensity: 0.16
        }) || fallbackCarbonMat)
        : fallbackCarbonMat;

    const fallbackRotorMat = new THREE.MeshStandardMaterial({
        name: 'ApexBrakeRotor',
        color: 0xd4d8de,
        map: rotorDiff,
        normalMap: rotorNor,
        normalScale: new THREE.Vector2(0.6, 0.6),
        roughnessMap: rotorRough,
        roughness: 0.32,
        metalness: 0.90,
        emissive: 0xff4500,
        emissiveIntensity: 0.0
    });
    const matRotor = (typeof hooks.createBrakeRotorMaterial === 'function')
        ? (hooks.createBrakeRotorMaterial({
            map: rotorDiff,
            normalMap: rotorNor,
            roughnessMap: rotorRough
        }) || fallbackRotorMat)
        : fallbackRotorMat;

    const matAlcantara = new THREE.MeshPhysicalMaterial({
        name: 'ApexAlcantara',
        color: 0x1b1e24,
        normalMap: alcantaraNor,
        normalScale: new THREE.Vector2(0.008, 0.008),
        roughness: 0.72,
        metalness: 0.0,
        specularIntensity: 0.06,
        sheen: 0.22,
        sheenRoughness: 0.85,
        sheenColor: 0x3b4252,
        side: THREE.DoubleSide
    });

    const matInteriorSatin = new THREE.MeshStandardMaterial({
        name: 'ApexInteriorSatin',
        color: 0x222630,
        roughness: 0.66,
        metalness: 0.08,
        side: THREE.DoubleSide
    });

    const matLeather = new THREE.MeshStandardMaterial({
        name: 'ApexSaddleLeather',
        color: 0x7c4322,
        roughness: 0.50,
        metalness: 0.02,
        side: THREE.DoubleSide
    });

    const matRossoTrim = new THREE.MeshStandardMaterial({
        name: 'ApexRossoTrim',
        color: 0xb91c1c,
        roughness: 0.44,
        metalness: 0.05,
        side: THREE.DoubleSide
    });

    const matCarpet = new THREE.MeshStandardMaterial({
        name: 'ApexCarpet',
        color: 0x121419,
        roughness: 0.94,
        metalness: 0.0,
        side: THREE.DoubleSide
    });

    const matYellowEmblem = new THREE.MeshStandardMaterial({
        name: 'ApexYellowEmblem',
        color: 0xeab308,
        roughness: 0.24,
        metalness: 0.28
    });

    // CRITICAL RTX 2050 FPS OPTIMIZATION: transmission = 0 (avoids +150 FBO passes!)
    const fallbackGlassMat = new THREE.MeshPhysicalMaterial({
        name: 'ApexCockpitGlass',
        color: 0xbfd8f2,
        metalness: 0.04,
        roughness: 0.08,
        ior: 1.5,
        clearcoat: 1.0,
        clearcoatRoughness: 0.05,
        transparent: true,
        opacity: 0.34,
        transmission: 0,
        envMapIntensity: 1.25,
        depthWrite: false
    });
    const matGlass = (typeof hooks.createCarGlassMaterial === 'function')
        ? (hooks.createCarGlassMaterial({
            colorHex: 0x162638,
            opacity: 0.34,
            roughness: 0.05,
            clearcoat: 1.0
        }) || fallbackGlassMat)
        : fallbackGlassMat;

    const matRim = new THREE.MeshPhysicalMaterial({
        name: 'ApexAlloyRim',
        color: 0x9aa2ad,
        metalness: 0.93,
        roughness: 0.18,
        clearcoat: 0.50,
        envMapIntensity: 1.35
    });

    const fallbackTireMat = new THREE.MeshStandardMaterial({
        name: 'ApexTireRubber',
        color: 0x16171a,
        roughness: 0.84,
        metalness: 0.04
    });
    const matTire = (typeof hooks.createTireRubberMaterial === 'function')
        ? (hooks.createTireRubberMaterial({
            colorHex: 0x16171a,
            roughness: 0.84,
            metalness: 0.04
        }) || fallbackTireMat)
        : fallbackTireMat;

    const matCaliper = new THREE.MeshPhysicalMaterial({
        name: 'ApexBremboCaliper',
        color: 0xdc2626,
        metalness: 0.45,
        roughness: 0.20,
        clearcoat: 0.90
    });

    const matChrome = new THREE.MeshStandardMaterial({
        name: 'ApexChrome',
        color: 0xf1f5f9,
        metalness: 0.97,
        roughness: 0.07,
        envMapIntensity: 1.40
    });

    const fallbackMirrorMat = new THREE.MeshStandardMaterial({
        name: 'ApexMirrorFallback',
        color: 0xe2e8f0,
        metalness: 0.98,
        roughness: 0.04,
        envMapIntensity: 1.45
    });
    const matMirrorRear = typeof hooks.createLiveMirrorMaterial === 'function'
        ? (hooks.createLiveMirrorMaterial({ isExterior: false, cropRect: [0.16, 0.84, 0.30, 0.72] }) || fallbackMirrorMat)
        : fallbackMirrorMat;
    const matMirrorLeft = typeof hooks.createLiveMirrorMaterial === 'function'
        ? (hooks.createLiveMirrorMaterial({ isExterior: true, cropRect: [0.02, 0.44, 0.18, 0.80] }) || fallbackMirrorMat)
        : fallbackMirrorMat;
    const matMirrorRight = typeof hooks.createLiveMirrorMaterial === 'function'
        ? (hooks.createLiveMirrorMaterial({ isExterior: true, cropRect: [0.56, 0.98, 0.18, 0.80] }) || fallbackMirrorMat)
        : fallbackMirrorMat;
    const mirrorMaterials = [matMirrorRear, matMirrorLeft, matMirrorRight];
    let rearViewMirrorGlass = null;
    let leftWingMirrorGlass = null;
    let rightWingMirrorGlass = null;
    let carGlassMesh = null;
    const carRainSplashMeshes = [];
    let engineOpenRainSplashMesh = null;
    let carRainSplashMat = null;
    let lastWiperActive = false;

    const matGrill = new THREE.MeshStandardMaterial({
        name: 'ApexGrill',
        color: 0x14171d,
        roughness: 0.52,
        metalness: 0.48
    });

    const matPlastic = new THREE.MeshStandardMaterial({
        name: 'ApexPlastic',
        color: 0x262930,
        roughness: 0.64,
        metalness: 0.08
    });

    const matWiperTrim = new THREE.MeshStandardMaterial({
        name: 'ApexWiperTrim',
        color: 0x16181e,
        roughness: 0.42,
        metalness: 0.28
    });

    const matBlue = new THREE.MeshStandardMaterial({
        name: 'ApexManettinoBlue',
        color: 0x1d4ed8,
        roughness: 0.28,
        metalness: 0.25
    });

    const matHeadlight = new THREE.MeshStandardMaterial({
        name: 'ApexHeadlightLED',
        color: 0xffffff,
        emissive: 0xfff8e7,
        emissiveIntensity: 0.80,
        roughness: 0.12
    });

    const matTaillight = new THREE.MeshStandardMaterial({
        name: 'ApexTaillight',
        color: 0x5c0505,
        emissive: 0xcc0606,
        emissiveIntensity: 0.28,
        roughness: 0.14
    });

    const matBrakeLight = new THREE.MeshStandardMaterial({
        name: 'ApexBrakeLight',
        color: 0x450303,
        emissive: 0xe60808,
        emissiveIntensity: 0.04,
        roughness: 0.14
    });

    const matSteerLed = new THREE.MeshStandardMaterial({
        name: 'ApexSteeringShiftLED',
        color: 0xef4444,
        emissive: 0xff1e10,
        emissiveIntensity: 0.45,
        roughness: 0.18
    });

    // ------------------------------------------------------------------------
    // 3. COLOR & LIGHT CONTROLS
    // ------------------------------------------------------------------------
    let currentColorKey = 'rosso';
    let headlightsOverride = null;

    function setCarColor(colorKey) {
        const key = String(colorKey || '').toLowerCase();
        const preset = CAR_PAINT_PRESETS[key];
        if (!preset) return;
        currentColorKey = key;
        matCarPaint.color.setHex(preset.color);
        matCarPaint.metalness = preset.metalness;
        matCarPaint.roughness = preset.roughness;
    }

    function setHeadlightsOn(on) {
        headlightsOverride = (typeof on === 'boolean') ? on : null;
    }

    bus.on(SIM_EVENTS.COLOR_CHANGED, (payload) => {
        if (payload && payload.colorKey && payload.colorKey !== currentColorKey) {
            setCarColor(payload.colorKey);
        }
    });

    // ------------------------------------------------------------------------
    // 4. GLB LOAD & EXACT HIERARCHY WIRING (APEX_GT_MASTER.GLB)
    // ------------------------------------------------------------------------
    let carModel = null;
    let steeringWheel = null;
    let steeringHeroDetails = null;
    let manettinoKnobGroup = null;
    const shiftLedPills = [];
    let cockpitClusterGroup = null;
    let cockpitClusterMesh = null;
    let gpuClusterDisplay = null;
    let clusterUpdatesEnabled = true;
    const tireTempC = [64, 64, 68, 68];
    const swBaseQuat = new THREE.Quaternion();
    const decklidNodes = [];
    const fronthoodNodes = [];
    const _chassisInvMat = new THREE.Matrix4();

    // Articulated Bosch AeroTwin flat-blade wipers mounted cleanly on windshield plane
    let wiperPlaneGroup = null;
    let wiperPivotL = null;
    let wiperPivotR = null;
    let wiperMode = 'auto'; // 'auto' (active in Rain) | 'on' | 'off'
    let wiperPhase = 0.0;
    let wiperSweep = 0.0; // 0 = parked low along cowl, 1 = top of arc
    let wiperDir = 1.0;

    function buildArticulatedWipers() {
        if (wiperPlaneGroup && wiperPlaneGroup.parent) {
            wiperPlaneGroup.parent.remove(wiperPlaneGroup);
        }
        wiperPlaneGroup = new THREE.Group();
        wiperPlaneGroup.name = 'windshieldWiperPlane';
        // Exact front windshield cowl base & rake plane measured from apex_gt_master.glb
        // Local +X = right, Local +Y = up windshield (0, 0.400, 0.916), Local -Z = outward normal
        wiperPlaneGroup.position.set(0.0, 0.822, -1.118);
        wiperPlaneGroup.rotation.x = 1.159;

        const rubberMat = new THREE.MeshStandardMaterial({
            name: 'ApexWiperRubber',
            color: 0x0b0d11,
            roughness: 0.78,
            metalness: 0.08
        });

        function makeWiperAssembly(name, px, py, armLen, bladeLen) {
            const pivot = new THREE.Group();
            pivot.name = name;
            pivot.position.set(px, py, -0.015);

            // Cowl spindle cap
            const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.018, 0.024, 10), matWiperTrim);
            cap.rotation.x = Math.PI * 0.5;
            cap.position.set(0, 0, 0.004);
            pivot.add(cap);

            // Tapered stamped steel wiper arm extending along local +X
            const arm = new THREE.Mesh(new THREE.BoxGeometry(armLen, 0.012, 0.010), matWiperTrim);
            arm.position.set(armLen * 0.5, 0, -0.006);
            pivot.add(arm);

            // AeroTwin spoiler spine & curved rubber squeegee blade
            const bladeStart = armLen - bladeLen * 0.52;
            const spine = new THREE.Mesh(new THREE.BoxGeometry(bladeLen, 0.015, 0.011), matWiperTrim);
            spine.position.set(bladeStart + bladeLen * 0.5, 0.002, -0.004);
            pivot.add(spine);

            const squeegee = new THREE.Mesh(new THREE.BoxGeometry(bladeLen * 0.98, 0.005, 0.008), rubberMat);
            squeegee.position.set(bladeStart + bladeLen * 0.5, 0.002, 0.004);
            pivot.add(squeegee);

            // Rest angle (~176.5 deg = tucked sleekly along lower cowl toward -X)
            pivot.rotation.z = 3.08;
            return pivot;
        }

        // LHD Ferrari tandem parallel layout (zero collision, sweeps right across driver sightline!)
        wiperPivotL = makeWiperAssembly('wiperPivot_Driver', -0.02, -0.02, 0.42, 0.46);
        wiperPivotR = makeWiperAssembly('wiperPivot_Passenger', 0.54, -0.02, 0.37, 0.42);
        wiperPlaneGroup.add(wiperPivotL, wiperPivotR);
        carChassis.add(wiperPlaneGroup);
    }

    function setWipersMode(mode) {
        const key = String(mode || 'auto').toLowerCase();
        if (key === 'on' || key === 'off' || key === 'auto') {
            wiperMode = key;
        }
        return wiperMode;
    }

    function toggleWipers() {
        const order = ['auto', 'on', 'off'];
        wiperMode = order[(order.indexOf(wiperMode) + 1) % order.length];
        return wiperMode;
    }

    function buildCrestEmblemTexture() {
        const surf = createCanvasSurface(256, 256);
        if (!surf) return null;
        const { ctx, tex } = surf;
        ctx.clearRect(0, 0, 256, 256);

        // Outer metallic gold field
        const grad = ctx.createRadialGradient(128, 108, 16, 128, 128, 122);
        grad.addColorStop(0.0, '#fef08a');
        grad.addColorStop(0.55, '#eab308');
        grad.addColorStop(1.0, '#a16207');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(128, 128, 120, 0, Math.PI * 2);
        ctx.fill();

        // Dark outer rim hairline
        ctx.strokeStyle = '#1e293b';
        ctx.lineWidth = 8;
        ctx.stroke();

        // Inner Scuderia shield silhouette
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(64, 52);
        ctx.lineTo(192, 52);
        ctx.lineTo(192, 134);
        ctx.quadraticCurveTo(192, 194, 128, 222);
        ctx.quadraticCurveTo(64, 194, 64, 134);
        ctx.closePath();
        ctx.fillStyle = '#facc15';
        ctx.fill();
        ctx.lineWidth = 5;
        ctx.strokeStyle = '#0f172a';
        ctx.stroke();
        ctx.clip();

        // Tricolore header band
        ctx.fillStyle = '#16a34a';
        ctx.fillRect(64, 52, 43, 18);
        ctx.fillStyle = '#f8fafc';
        ctx.fillRect(107, 52, 42, 18);
        ctx.fillStyle = '#dc2626';
        ctx.fillRect(149, 52, 43, 18);
        ctx.fillStyle = '#0f172a';
        ctx.fillRect(64, 70, 128, 3);

        // Sovereign stylized emblem + GT monogram
        ctx.fillStyle = '#0f172a';
        ctx.beginPath();
        ctx.moveTo(124, 86);
        ctx.lineTo(148, 96);
        ctx.lineTo(138, 118);
        ctx.lineTo(156, 138);
        ctx.lineTo(142, 174);
        ctx.lineTo(126, 178);
        ctx.lineTo(130, 152);
        ctx.lineTo(112, 166);
        ctx.lineTo(100, 154);
        ctx.lineTo(116, 130);
        ctx.lineTo(104, 110);
        ctx.closePath();
        ctx.fill();

        ctx.font = 'bold 26px "Segoe UI", Arial, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('GT', 128, 198);
        ctx.restore();

        tex.needsUpdate = true;
        return tex;
    }

    function buildStartButtonTexture() {
        const surf = createCanvasSurface(128, 128);
        if (!surf) return null;
        const { ctx, tex } = surf;
        const grad = ctx.createRadialGradient(64, 54, 8, 64, 64, 62);
        grad.addColorStop(0.0, '#ef4444');
        grad.addColorStop(0.65, '#dc2626');
        grad.addColorStop(1.0, '#7f1d1d');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(64, 64, 62, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = '#fca5a5';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(64, 64, 52, 0, Math.PI * 2);
        ctx.stroke();

        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = '700 18px "Segoe UI", Arial, sans-serif';
        ctx.fillText('ENGINE', 64, 51);
        ctx.font = '800 22px "Segoe UI", Arial, sans-serif';
        ctx.fillText('START', 64, 77);
        tex.needsUpdate = true;
        return tex;
    }

    function buildSteeringHeroDetails(targetWheel) {
        if (!targetWheel) return;
        if (steeringHeroDetails && steeringHeroDetails.parent) {
            steeringHeroDetails.parent.remove(steeringHeroDetails);
        }
        shiftLedPills.length = 0;

        steeringHeroDetails = new THREE.Group();
        steeringHeroDetails.name = 'steeringHeroDetails';

        // 1. 12-O'Clock Yellow Centering Stripe hugging the top rim crown (local +Z)
        const stripeMat = new THREE.MeshStandardMaterial({
            name: 'ApexSteerTopStripe',
            color: 0xfacc15,
            roughness: 0.30,
            metalness: 0.08
        });
        const stripeCollar = new THREE.Mesh(
            new THREE.CylinderGeometry(0.0144, 0.0144, 0.0115, 16),
            stripeMat
        );
        stripeCollar.name = 'steeringTopStripe';
        stripeCollar.rotation.z = Math.PI / 2;
        stripeCollar.scale.set(0.95, 1.0, 0.68);
        stripeCollar.position.set(0, 0.0125, 0.1645);
        steeringHeroDetails.add(stripeCollar);

        // 2. Carbon Shift LED Housing + 7 Progressive Emissive RPM LED Pills (local -Y faces driver)
        const ledPodMat = new THREE.MeshStandardMaterial({
            name: 'ApexSteerLedPod',
            color: 0x0d1016,
            roughness: 0.38,
            metalness: 0.25
        });
        const ledPod = new THREE.Mesh(new THREE.BoxGeometry(0.094, 0.010, 0.0095), ledPodMat);
        ledPod.name = 'steeringShiftLedPod';
        ledPod.position.set(0, 0.0042, 0.1558);
        steeringHeroDetails.add(ledPod);

        const ledSpecs = [
            { hex: 0x22c55e, rpm: 4500 },
            { hex: 0x22c55e, rpm: 5200 },
            { hex: 0xfacc15, rpm: 5900 },
            { hex: 0xfacc15, rpm: 6600 },
            { hex: 0xef4444, rpm: 7300 },
            { hex: 0xef4444, rpm: 7950 },
            { hex: 0xef4444, rpm: 8450 }
        ];
        const pillGeo = new THREE.BoxGeometry(0.0076, 0.0032, 0.0044);
        for (let i = 0; i < ledSpecs.length; i++) {
            const spec = ledSpecs[i];
            const px = -0.036 + i * 0.012;
            const curveDz = -(px * px) * 0.85;
            const pillMat = new THREE.MeshStandardMaterial({
                name: `ApexShiftPill_${i}`,
                color: 0x161a22,
                emissive: spec.hex,
                emissiveIntensity: 0.08,
                roughness: 0.22,
                metalness: 0.10
            });
            const pill = new THREE.Mesh(pillGeo, pillMat);
            pill.name = `steeringShiftLed_${i}`;
            pill.position.set(px, -0.0014, 0.1558 + curveDz);
            steeringHeroDetails.add(pill);
            shiftLedPills.push({ mat: pillMat, baseHex: spec.hex, thresholdRpm: spec.rpm });
        }

        // 3. Crested Center Horn Emblem ([0, -0.0022, 0] flush over steering_centre)
        const crestBezel = new THREE.Mesh(
            new THREE.CylinderGeometry(0.0218, 0.0218, 0.0026, 28),
            matChrome
        );
        crestBezel.name = 'steeringCrestBezel';
        crestBezel.position.set(0, -0.0014, 0);
        steeringHeroDetails.add(crestBezel);

        const crestTex = buildCrestEmblemTexture();
        const crestMat = new THREE.MeshStandardMaterial({
            name: 'ApexSteeringCrest',
            color: crestTex ? 0xffffff : 0xfacc15,
            map: crestTex,
            roughness: 0.26,
            metalness: 0.22
        });
        const crestDisc = new THREE.Mesh(new THREE.CircleGeometry(0.0204, 28), crestMat);
        crestDisc.name = 'steeringCrestEmblem';
        crestDisc.rotation.x = Math.PI / 2;
        crestDisc.position.set(0, -0.0028, 0);
        steeringHeroDetails.add(crestDisc);

        // 4. Crimson ENGINE START Button on Left Lower Spoke (-0.070, +0.0155, -0.062)
        const startBezelMat = new THREE.MeshStandardMaterial({
            name: 'ApexStartBezel',
            color: 0x262b34,
            roughness: 0.34,
            metalness: 0.72
        });
        const startBarrel = new THREE.Mesh(
            new THREE.CylinderGeometry(0.0138, 0.0138, 0.013, 24),
            startBezelMat
        );
        startBarrel.name = 'steeringStartBezel';
        startBarrel.position.set(-0.070, 0.0155, -0.062);
        steeringHeroDetails.add(startBarrel);

        const startTex = buildStartButtonTexture();
        const startCapMat = new THREE.MeshStandardMaterial({
            name: 'ApexEngineStartCap',
            color: startTex ? 0xffffff : 0xdc2626,
            map: startTex,
            emissive: 0x991b1b,
            emissiveMap: startTex,
            emissiveIntensity: 0.45,
            roughness: 0.28,
            metalness: 0.14
        });
        const startCap = new THREE.Mesh(new THREE.CircleGeometry(0.0114, 24), startCapMat);
        startCap.name = 'steeringStartButton';
        startCap.rotation.x = Math.PI / 2;
        startCap.position.set(-0.070, 0.0086, -0.062);
        steeringHeroDetails.add(startCap);

        // 5. Red Metallic Manettino Mode Dial (+0.0862, +0.010, -0.0662 aligned with steering_metal)
        const manBase = new THREE.Mesh(
            new THREE.CylinderGeometry(0.0152, 0.0152, 0.012, 24),
            startBezelMat
        );
        manBase.name = 'steeringManettinoBase';
        manBase.position.set(0.0862, 0.0115, -0.0662);
        steeringHeroDetails.add(manBase);

        const modePipColors = [0xf8fafc, 0xfacc15, 0xef4444, 0xf97316];
        const modePipAngles = [-0.85, -0.28, 0.28, 0.85];
        for (let i = 0; i < modePipColors.length; i++) {
            const ang = modePipAngles[i];
            const pip = new THREE.Mesh(
                new THREE.BoxGeometry(0.0024, 0.0020, 0.0036),
                new THREE.MeshStandardMaterial({
                    color: modePipColors[i],
                    emissive: modePipColors[i],
                    emissiveIntensity: 0.55,
                    roughness: 0.3
                })
            );
            pip.position.set(
                0.0862 + Math.sin(ang) * 0.0125,
                0.0049,
                -0.0662 + Math.cos(ang) * 0.0125
            );
            pip.rotation.y = ang;
            steeringHeroDetails.add(pip);
        }

        manettinoKnobGroup = new THREE.Group();
        manettinoKnobGroup.name = 'steeringManettinoKnob';
        manettinoKnobGroup.position.set(0.0862, 0.0046, -0.0662);

        const manKnobMat = new THREE.MeshStandardMaterial({
            name: 'ApexManettinoRed',
            color: 0xdc2626,
            metalness: 0.68,
            roughness: 0.24
        });
        const manCap = new THREE.Mesh(new THREE.CylinderGeometry(0.0086, 0.0092, 0.0048, 20), manKnobMat);
        manettinoKnobGroup.add(manCap);

        const manLever = new THREE.Mesh(new THREE.BoxGeometry(0.0042, 0.0068, 0.0185), manKnobMat);
        manLever.position.set(0, -0.0018, 0.002);
        manettinoKnobGroup.add(manLever);

        const manPointer = new THREE.Mesh(
            new THREE.BoxGeometry(0.0020, 0.0022, 0.0065),
            new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 0.4 })
        );
        manPointer.position.set(0, -0.0048, 0.0068);
        manettinoKnobGroup.add(manPointer);
        steeringHeroDetails.add(manettinoKnobGroup);

        // 6. Dual Sleek Brushed-Titanium F1 Shift Paddles (+ / -) tucked clear of TFT screens
        const paddleMat = new THREE.MeshStandardMaterial({
            name: 'ApexF1ShiftPaddle',
            color: 0x383e48,
            metalness: 0.72,
            roughness: 0.34
        });
        const paddleTipMat = new THREE.MeshStandardMaterial({
            name: 'ApexPaddleAccent',
            color: 0xdc2626,
            roughness: 0.32,
            metalness: 0.30
        });
        const paddleGeo = new THREE.BoxGeometry(0.020, 0.0040, 0.064);
        const armGeo = new THREE.BoxGeometry(0.042, 0.0045, 0.014);
        const accentGeo = new THREE.BoxGeometry(0.0075, 0.0012, 0.0020);

        for (const sideSign of [-1, 1]) {
            const paddleGroup = new THREE.Group();
            paddleGroup.name = sideSign < 0 ? 'steeringPaddleLeft' : 'steeringPaddleRight';
            paddleGroup.position.set(sideSign * 0.138, 0.036, 0.018);
            paddleGroup.rotation.z = sideSign * 0.08;
            paddleGroup.rotation.y = -sideSign * 0.08;

            const blade = new THREE.Mesh(paddleGeo, paddleMat);
            blade.position.set(0, 0, 0.008);
            paddleGroup.add(blade);

            const arm = new THREE.Mesh(armGeo, paddleMat);
            arm.position.set(-sideSign * 0.028, 0.002, -0.006);
            paddleGroup.add(arm);

            // Small engraved '-' / '+' accent at outer upper paddle tip facing driver (-Y)
            const hBar = new THREE.Mesh(accentGeo, paddleTipMat);
            hBar.position.set(sideSign * 0.002, -0.0024, 0.030);
            paddleGroup.add(hBar);
            if (sideSign > 0) {
                const vBar = new THREE.Mesh(new THREE.BoxGeometry(0.0020, 0.0012, 0.0075), paddleTipMat);
                vBar.position.set(sideSign * 0.002, -0.0024, 0.030);
                paddleGroup.add(vBar);
            }

            steeringHeroDetails.add(paddleGroup);
        }

        targetWheel.add(steeringHeroDetails);
    }

    function buildCockpitCluster() {
        if (cockpitClusterGroup && cockpitClusterGroup.parent) {
            cockpitClusterGroup.parent.remove(cockpitClusterGroup);
        }
        if (gpuClusterDisplay && typeof gpuClusterDisplay.dispose === 'function') {
            gpuClusterDisplay.dispose();
            gpuClusterDisplay = null;
        }
        cockpitClusterGroup = new THREE.Group();
        cockpitClusterGroup.name = 'cockpitClusterGroup';
        // Seated cleanly inside the sculpted Ferrari 458 leather dashboard binnacle cavity
        // (fills full trapezoidal-arched aperture between left/right air vents, zero boxy corners!)
        cockpitClusterGroup.position.set(-0.346, 0.854, -0.464);
        cockpitClusterGroup.rotation.x = -0.21;

        const cowlW = 0.368;
        const cowlH = 0.146;

        // 1. Sculpted Curved Ferrari 458 Binnacle Backplate & Contoured Cowl Seal (matches exact arched hood!)
        const binnacleShape = new THREE.Shape();
        binnacleShape.moveTo(-0.184, -0.072);
        binnacleShape.lineTo(0.184, -0.072);
        binnacleShape.quadraticCurveTo(0.192, -0.012, 0.168, 0.046);
        binnacleShape.quadraticCurveTo(0.088, 0.078, 0.0, 0.082);
        binnacleShape.quadraticCurveTo(-0.088, 0.078, -0.168, 0.046);
        binnacleShape.quadraticCurveTo(-0.192, -0.012, -0.184, -0.072);
        binnacleShape.closePath();

        const binnacleBackMat = new THREE.MeshStandardMaterial({
            name: 'ApexClusterBinnacleHousing',
            color: 0x0d1015,
            roughness: 0.78,
            metalness: 0.14
        });
        const binnacleBackGeo = new THREE.ExtrudeGeometry(binnacleShape, {
            depth: 0.022,
            bevelEnabled: true,
            bevelThickness: 0.004,
            bevelSize: 0.004,
            bevelSegments: 3,
            curveSegments: 32
        });
        const binnacleHousing = new THREE.Mesh(binnacleBackGeo, binnacleBackMat);
        binnacleHousing.name = 'cockpitClusterBinnacle';
        // Front bevel terminates cleanly at z = -0.002m (3.5mm BEHIND cockpitClusterMesh at z = +0.0015m!)
        binnacleHousing.position.set(0, 0, -0.028);
        cockpitClusterGroup.add(binnacleHousing);

        // 2. Shaped Curved Cluster Display Surface (exact same sculpted binnacle silhouette with planar UV!)
        const faceGeo = new THREE.ShapeGeometry(binnacleShape, 36);
        const fPos = faceGeo.getAttribute('position');
        const fUv = new Float32Array(fPos.count * 2);
        for (let i = 0; i < fPos.count; i++) {
            const fx = fPos.getX(i);
            const fy = fPos.getY(i);
            // Map x in [-0.184..0.184] -> u [0..1], y in [-0.072..0.082] -> v [0..1]
            fUv[i * 2] = clamp((fx + cowlW * 0.5) / cowlW, 0.0, 1.0);
            fUv[i * 2 + 1] = clamp((fy + 0.072) / 0.154, 0.0, 1.0);
        }
        faceGeo.setAttribute('uv', new THREE.BufferAttribute(fUv, 2));

        gpuClusterDisplay = createGpuClusterDisplay();
        cockpitClusterMesh = new THREE.Mesh(faceGeo, gpuClusterDisplay.material);
        cockpitClusterMesh.name = 'cockpitClusterMesh';
        cockpitClusterMesh.position.set(0, 0, 0.0015);
        cockpitClusterGroup.add(cockpitClusterMesh);

        // 3. Real Physical 3D Brushed-Aluminum Ferrari 458 Central Tachometer Bezel Ring + Inner Recessed Barrel!
        // Matches shader pixel (512, 221) on 1024x512 -> u=0.500, v=1-221/512=0.56836 -> fy = -0.072 + 0.56836*0.154 = +0.0155m
        // Matches shader r=174px on 512px height -> 174/512 * 0.154m = 0.0523m!
        const tachCenterY = 0.0155;
        const tachRadius = 0.0526;
        const brushedAlumMat = new THREE.MeshStandardMaterial({
            name: 'ApexTachAluminumBezel',
            color: 0xb6bec8,
            metalness: 0.85,
            roughness: 0.32,
            envMapIntensity: 0.88
        });
        const darkBezelInnerMat = new THREE.MeshStandardMaterial({
            name: 'ApexTachInnerHood',
            color: 0x111419,
            metalness: 0.35,
            roughness: 0.55
        });

        // Sculpted satin-machined aluminum outer bezel ring catching natural cockpit light without bloom blowout
        const tachRing = new THREE.Mesh(
            new THREE.TorusGeometry(tachRadius, 0.0028, 16, 56),
            brushedAlumMat
        );
        tachRing.name = 'cockpitTachAluminumRing';
        tachRing.position.set(0, tachCenterY, 0.0040);
        cockpitClusterGroup.add(tachRing);

        // Recessed matte-black chamfered barrel wall around the central yellow analog dial
        const tachBarrel = new THREE.Mesh(
            new THREE.CylinderGeometry(tachRadius - 0.0016, tachRadius - 0.0020, 0.0060, 48, 1, true),
            darkBezelInnerMat
        );
        tachBarrel.name = 'cockpitTachRecessBarrel';
        tachBarrel.rotation.x = Math.PI * 0.5;
        tachBarrel.position.set(0, tachCenterY, 0.0032);
        cockpitClusterGroup.add(tachBarrel);

        // Subtle dark-anodized trim collar tucked flush along upper curved cowl rim
        const upperTrimMat = new THREE.MeshStandardMaterial({
            name: 'ApexCowlAnodizedTrim',
            color: 0x3b4048,
            metalness: 0.65,
            roughness: 0.44
        });
        const rimPts = [];
        for (let i = 0; i <= 28; i++) {
            const t = i / 28;
            const x = -0.156 + t * 0.312;
            const y = 0.045 + (1.0 - Math.pow((t - 0.5) * 2.0, 2.0)) * 0.034;
            rimPts.push(new THREE.Vector3(x, y, 0.0020));
        }
        const rimCurve = new THREE.CatmullRomCurve3(rimPts);
        const upperTrim = new THREE.Mesh(
            new THREE.TubeGeometry(rimCurve, 32, 0.0012, 8, false),
            upperTrimMat
        );
        upperTrim.name = 'cockpitCowlUpperTrim';
        cockpitClusterGroup.add(upperTrim);

        // 4. Anti-Glare Recessed Instrument Cover Glass (subtle optical sheen preserving crisp dial contrast)
        const coverGlassMat = new THREE.MeshPhysicalMaterial({
            name: 'ApexClusterAntiGlareGlass',
            color: 0x0b111a,
            roughness: 0.10,
            metalness: 0.0,
            clearcoat: 1.0,
            clearcoatRoughness: 0.08,
            transparent: true,
            opacity: 0.032,
            depthWrite: false,
            envMapIntensity: 0.42
        });
        const coverGlass = new THREE.Mesh(faceGeo, coverGlassMat);
        coverGlass.name = 'cockpitClusterCoverGlass';
        coverGlass.position.set(0, 0, 0.0062);
        cockpitClusterGroup.add(coverGlass);

        carChassis.add(cockpitClusterGroup);
        gpuClusterDisplay.update(null, false, {}, bus.getState ? bus.getState() : {}, tireTempC);
    }

    function extractCarMirrors() {
        if (!carModel) return;
        for (const oldM of [rearViewMirrorGlass, leftWingMirrorGlass, rightWingMirrorGlass]) {
            if (oldM && oldM.parent) oldM.parent.remove(oldM);
            if (oldM && oldM.geometry) oldM.geometry.dispose();
        }
        rearViewMirrorGlass = null;
        leftWingMirrorGlass = null;
        rightWingMirrorGlass = null;

        carChassis.updateMatrixWorld(true);
        const invChassis = new THREE.Matrix4().copy(carChassis.matrixWorld).invert();
        const relMat = new THREE.Matrix4();
        const normMat = new THREE.Matrix3();

        const buckets = {
            rear: { pos: [], norm: [] },
            left: { pos: [], norm: [] },
            right: { pos: [], norm: [] }
        };

        const va = new THREE.Vector3();
        const vb = new THREE.Vector3();
        const vc = new THREE.Vector3();
        const na = new THREE.Vector3();
        const nb = new THREE.Vector3();
        const nc = new THREE.Vector3();
        const e1 = new THREE.Vector3();
        const e2 = new THREE.Vector3();
        const fn = new THREE.Vector3();

        const targetNodes = [];
        carModel.traverse((node) => {
            // ONLY `chrome` holds the recessed mirror glass polygons (interior_light is the outer housing/bezel rim!)
            if (node.isMesh && node.name === 'chrome' && node.geometry) {
                targetNodes.push(node);
            }
        });

        for (const node of targetNodes) {
            const origGeo = node.geometry;
            const srcGeo = origGeo.index ? origGeo.toNonIndexed() : origGeo;
            if (!srcGeo.getAttribute('normal')) srcGeo.computeVertexNormals();
            const posAttr = srcGeo.getAttribute('position');
            const normAttr = srcGeo.getAttribute('normal');
            const uvAttr = srcGeo.getAttribute('uv');
            if (!posAttr || !normAttr) continue;

            relMat.multiplyMatrices(invChassis, node.matrixWorld);
            normMat.getNormalMatrix(relMat);

            const keptPos = [];
            const keptNorm = [];
            const keptUv = uvAttr ? [] : null;
            let extractedCount = 0;

            for (let i = 0; i < posAttr.count; i += 3) {
                va.fromBufferAttribute(posAttr, i).applyMatrix4(relMat);
                vb.fromBufferAttribute(posAttr, i + 1).applyMatrix4(relMat);
                vc.fromBufferAttribute(posAttr, i + 2).applyMatrix4(relMat);

                na.fromBufferAttribute(normAttr, i).applyMatrix3(normMat).normalize();
                nb.fromBufferAttribute(normAttr, i + 1).applyMatrix3(normMat).normalize();
                nc.fromBufferAttribute(normAttr, i + 2).applyMatrix3(normMat).normalize();

                e1.subVectors(vb, va);
                e2.subVectors(vc, va);
                fn.crossVectors(e1, e2).normalize();
                const avgNz = (na.z + nb.z + nc.z) / 3.0;
                const nz = Math.max(avgNz, fn.z);

                const cx = (va.x + vb.x + vc.x) / 3.0;
                const cy = (va.y + vb.y + vc.y) / 3.0;
                const cz = (va.z + vb.z + vc.z) / 3.0;

                let dest = null;
                if (
                    nz > 0.88 &&
                    cx >= -0.130 && cx <= 0.116 &&
                    cy >= 1.060 && cy <= 1.124 &&
                    cz >= -0.305 && cz <= -0.266
                ) {
                    dest = buckets.rear;
                } else if (
                    nz > 0.42 &&
                    cx >= -1.124 && cx <= -0.942 &&
                    cy >= 0.802 && cy <= 0.920 &&
                    cz >= -0.468 && cz <= -0.376
                ) {
                    dest = buckets.left;
                } else if (
                    nz > 0.42 &&
                    cx >= 0.942 && cx <= 1.124 &&
                    cy >= 0.802 && cy <= 0.920 &&
                    cz >= -0.468 && cz <= -0.376
                ) {
                    dest = buckets.right;
                }

                if (dest) {
                    extractedCount += 1;
                    dest.pos.push(va.x, va.y, va.z, vb.x, vb.y, vb.z, vc.x, vc.y, vc.z);
                    dest.norm.push(na.x, na.y, na.z, nb.x, nb.y, nb.z, nc.x, nc.y, nc.z);
                } else {
                    for (let k = 0; k < 3; k++) {
                        keptPos.push(posAttr.getX(i + k), posAttr.getY(i + k), posAttr.getZ(i + k));
                        keptNorm.push(normAttr.getX(i + k), normAttr.getY(i + k), normAttr.getZ(i + k));
                        if (keptUv) keptUv.push(uvAttr.getX(i + k), uvAttr.getY(i + k));
                    }
                }
            }

            if (extractedCount > 0) {
                const newGeo = new THREE.BufferGeometry();
                newGeo.setAttribute('position', new THREE.Float32BufferAttribute(keptPos, 3));
                newGeo.setAttribute('normal', new THREE.Float32BufferAttribute(keptNorm, 3));
                if (keptUv) newGeo.setAttribute('uv', new THREE.Float32BufferAttribute(keptUv, 2));
                newGeo.computeBoundingBox();
                newGeo.computeBoundingSphere();
                origGeo.dispose();
                node.geometry = newGeo;
            }
            if (srcGeo !== origGeo) {
                srcGeo.dispose();
            }
        }

        function buildMirrorMesh(name, bucket, mat) {
            if (!bucket.pos.length) return null;
            let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
            for (let i = 0; i < bucket.pos.length; i += 3) {
                const x = bucket.pos[i];
                const y = bucket.pos[i + 1];
                if (x < minX) minX = x;
                if (x > maxX) maxX = x;
                if (y < minY) minY = y;
                if (y > maxY) maxY = y;
            }
            const spanX = Math.max(0.001, maxX - minX);
            const spanY = Math.max(0.001, maxY - minY);
            const uvs = new Float32Array((bucket.pos.length / 3) * 2);
            const shiftedPos = new Float32Array(bucket.pos.length);
            for (let i = 0, ui = 0; i < bucket.pos.length; i += 3, ui += 2) {
                const x = bucket.pos[i];
                const y = bucket.pos[i + 1];
                const z = bucket.pos[i + 2];
                const nx = bucket.norm[i];
                const ny = bucket.norm[i + 1];
                const nz = bucket.norm[i + 2];
                // 0.25mm micro-offset along surface normal (keeps glass strictly recessed INSIDE bezel with 0 Z-fighting!)
                shiftedPos[i] = x + nx * 0.00025;
                shiftedPos[i + 1] = y + ny * 0.00025;
                shiftedPos[i + 2] = z + nz * 0.00025;
                uvs[ui] = clamp((x - minX) / spanX, 0.0, 1.0);
                uvs[ui + 1] = clamp((y - minY) / spanY, 0.0, 1.0);
            }
            const geo = new THREE.BufferGeometry();
            geo.setAttribute('position', new THREE.BufferAttribute(shiftedPos, 3));
            geo.setAttribute('normal', new THREE.Float32BufferAttribute(bucket.norm, 3));
            geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
            geo.computeBoundingBox();
            geo.computeBoundingSphere();

            const mesh = new THREE.Mesh(geo, mat);
            mesh.name = name;
            mesh.castShadow = false;
            mesh.receiveShadow = false;
            carChassis.add(mesh);
            return mesh;
        }

        rearViewMirrorGlass = buildMirrorMesh('rearViewMirrorGlass', buckets.rear, matMirrorRear);
        leftWingMirrorGlass = buildMirrorMesh('leftWingMirrorGlass', buckets.left, matMirrorLeft);
        rightWingMirrorGlass = buildMirrorMesh('rightWingMirrorGlass', buckets.right, matMirrorRight);
    }

    function buildCarRainSplashes() {
        for (let i = 0; i < carRainSplashMeshes.length; i++) {
            const m = carRainSplashMeshes[i];
            if (m && m.parent) m.parent.remove(m);
            if (m && m.geometry) m.geometry.dispose();
        }
        carRainSplashMeshes.length = 0;
        engineOpenRainSplashMesh = null;
        if (typeof hooks.createRainSplashMaterial !== 'function') return;

        carRainSplashMat = hooks.createRainSplashMaterial({ isCarSurface: true });
        carRoot.updateMatrixWorld(true);

        const baseQ = new THREE.PlaneGeometry(1.0, 1.0);
        const va = new THREE.Vector3();
        const vb = new THREE.Vector3();
        const vc = new THREE.Vector3();
        const e1 = new THREE.Vector3();
        const e2 = new THREE.Vector3();
        const fn = new THREE.Vector3();
        const relMat = new THREE.Matrix4();
        const invParent = new THREE.Matrix4();
        const normMat = new THREE.Matrix3();

        function createSplashMeshFromPoints(name, parentObj, pts, seedStart, szMin, szMax) {
            const count = pts.length;
            if (!count || !parentObj) return null;
            const geo = new THREE.InstancedBufferGeometry();
            geo.index = baseQ.index;
            geo.attributes.position = baseQ.attributes.position;
            geo.attributes.uv = baseQ.attributes.uv;

            const anchors = new Float32Array(count * 3);
            const normals = new Float32Array(count * 3);
            const meta = new Float32Array(count * 4);
            let seed = seedStart >>> 0;
            const rnd = () => {
                seed = (seed * 1664525 + 1013904223) >>> 0;
                return seed / 4294967296;
            };
            for (let i = 0; i < count; i++) {
                const pt = pts[i];
                anchors[i * 3] = pt.x;
                anchors[i * 3 + 1] = pt.y;
                anchors[i * 3 + 2] = pt.z;
                normals[i * 3] = pt.nx;
                normals[i * 3 + 1] = pt.ny;
                normals[i * 3 + 2] = pt.nz;
                meta[i * 4] = rnd();
                meta[i * 4 + 1] = 2.8 + rnd() * 3.4;
                meta[i * 4 + 2] = szMin + rnd() * (szMax - szMin);
                meta[i * 4 + 3] = rnd();
            }
            geo.setAttribute('aAnchor', new THREE.InstancedBufferAttribute(anchors, 3));
            geo.setAttribute('aNormal', new THREE.InstancedBufferAttribute(normals, 3));
            geo.setAttribute('aSplashMeta', new THREE.InstancedBufferAttribute(meta, 4));
            geo.instanceCount = count;

            const mesh = new THREE.Mesh(geo, carRainSplashMat);
            mesh.name = name;
            mesh.frustumCulled = false;
            mesh.visible = false;
            mesh.renderOrder = 7;
            parentObj.add(mesh);
            carRainSplashMeshes.push(mesh);
            return mesh;
        }

        // Exact triangle-area-weighted sampler directly from loaded GLB mesh geometry!
        // Guarantees 0.000mm panel contact AND physically pivots with open/closed hoods & decklid!
        function sampleMeshSurfaceSplashes(srcMesh, parentObj, name, count, filterFn, seedStart, szMin, szMax) {
            if (!srcMesh || !srcMesh.geometry || !parentObj) return null;
            const g = srcMesh.geometry;
            const posAttr = g.getAttribute('position');
            if (!posAttr) return null;
            const idxAttr = g.index;
            const triCount = idxAttr ? Math.floor(idxAttr.count / 3) : Math.floor(posAttr.count / 3);

            invParent.copy(parentObj.matrixWorld).invert();
            relMat.multiplyMatrices(invParent, srcMesh.matrixWorld);
            normMat.getNormalMatrix(relMat);

            const tris = [];
            let totalArea = 0;
            for (let t = 0; t < triCount; t++) {
                const i0 = idxAttr ? idxAttr.getX(t * 3) : (t * 3);
                const i1 = idxAttr ? idxAttr.getX(t * 3 + 1) : (t * 3 + 1);
                const i2 = idxAttr ? idxAttr.getX(t * 3 + 2) : (t * 3 + 2);
                va.fromBufferAttribute(posAttr, i0).applyMatrix4(relMat);
                vb.fromBufferAttribute(posAttr, i1).applyMatrix4(relMat);
                vc.fromBufferAttribute(posAttr, i2).applyMatrix4(relMat);

                e1.subVectors(vb, va);
                e2.subVectors(vc, va);
                fn.crossVectors(e1, e2);
                const dblArea = fn.length();
                if (dblArea < 1e-6) continue;
                fn.divideScalar(dblArea);
                if (fn.y < 0.50) continue;

                const cx = (va.x + vb.x + vc.x) / 3.0;
                const cy = (va.y + vb.y + vc.y) / 3.0;
                const cz = (va.z + vb.z + vc.z) / 3.0;
                if (filterFn && !filterFn(cx, cy, cz, fn)) continue;

                const area = dblArea * 0.5;
                totalArea += area;
                tris.push({
                    ax: va.x, ay: va.y, az: va.z,
                    bx: vb.x, by: vb.y, bz: vb.z,
                    cx: vc.x, cy: vc.y, cz: vc.z,
                    nx: fn.x, ny: fn.y, nz: fn.z,
                    cdf: totalArea
                });
            }
            if (!tris.length || totalArea <= 0) return null;

            let seed = (seedStart ^ 0x5bd1e995) >>> 0;
            const rnd = () => {
                seed = (seed * 1664525 + 1013904223) >>> 0;
                return seed / 4294967296;
            };

            const pts = [];
            for (let i = 0; i < count; i++) {
                const target = rnd() * totalArea;
                let lo = 0, hi = tris.length - 1;
                while (lo < hi) {
                    const mid = (lo + hi) >>> 1;
                    if (tris[mid].cdf < target) lo = mid + 1;
                    else hi = mid;
                }
                const tr = tris[lo];
                let r1 = rnd();
                let r2 = rnd();
                if (r1 + r2 > 1.0) {
                    r1 = 1.0 - r1;
                    r2 = 1.0 - r2;
                }
                const r0 = 1.0 - r1 - r2;
                pts.push({
                    x: tr.ax * r0 + tr.bx * r1 + tr.cx * r2 + tr.nx * 0.0035,
                    y: tr.ay * r0 + tr.by * r1 + tr.cy * r2 + tr.ny * 0.0035,
                    z: tr.az * r0 + tr.bz * r1 + tr.cz * r2 + tr.nz * 0.0035,
                    nx: tr.nx,
                    ny: tr.ny,
                    nz: tr.nz
                });
            }
            return createSplashMeshFromPoints(name, parentObj, pts, seedStart + 71, szMin, szMax);
        }

        const frontHoodMesh = frontHoodPivot.getObjectByName('fronthood_body');
        const decklidMesh = engineHoodPivot.getObjectByName('decklid_body');
        const bodyMesh = carModel ? carModel.getObjectByName('body') : null;

        // 1. Front Frunk Hood (mounted on frontHoodPivot -> rotates with hood, NEVER floats over open frunk!)
        sampleMeshSurfaceSplashes(
            frontHoodMesh, frontHoodPivot, 'frontHoodRainSplashes', 110,
            (_x, _y, _z, n) => n.y > 0.54,
            19411, 0.011, 0.018
        );

        // 2. Rear Engine Decklid (mounted on engineHoodPivot -> pivots cleanly with decklid, ZERO floating over open V8!)
        sampleMeshSurfaceSplashes(
            decklidMesh, engineHoodPivot, 'decklidRainSplashes', 95,
            (_x, _y, _z, n) => n.y > 0.54,
            37813, 0.011, 0.018
        );

        // 3. Static Exterior Body Panels (fenders, rear haunches, wing mirror caps, windshield header)
        sampleMeshSurfaceSplashes(
            bodyMesh, carChassis, 'carBodyRainSplashes', 145,
            (x, y, z, n) => n.y > 0.56 && y > 0.52 && !(Math.abs(x) < 0.62 && z > 0.65 && z < 1.88 && y < 0.90),
            61223, 0.011, 0.019
        );

        // 4. Exposed V8 Engine Intake Plenums & Valve Covers (ONLY active when rear engine decklid is OPEN!)
        const enginePts = [];
        let eSeed = 88421;
        const eRnd = () => {
            eSeed = (eSeed * 1664525 + 1013904223) >>> 0;
            return eSeed / 4294967296;
        };
        for (let i = 0; i < 48; i++) {
            const bank = (i % 2 === 0) ? -1 : 1;
            const px = bank * (0.11 + eRnd() * 0.21);
            const pz = 0.88 + eRnd() * 0.68;
            const py = 0.818 - Math.abs(px - bank * 0.21) * 0.18;
            enginePts.push({ x: px, y: py, z: pz, nx: 0, ny: 1, nz: 0 });
        }
        engineOpenRainSplashMesh = createSplashMeshFromPoints(
            'engineBayOpenRainSplashes', carChassis, enginePts, 91277, 0.010, 0.016
        );
    }

    function setWindshieldRainTexture(tex) {
        if (matGlass && matGlass.userData) {
            if (matGlass.userData.tWindshieldDrops) matGlass.userData.tWindshieldDrops.value = tex || null;
            if (matGlass.userData.uHasDropMap) matGlass.userData.uHasDropMap.value = tex ? 1.0 : 0.0;
        }
    }

    function setMirrorTexture(tex, active = true) {
        for (let i = 0; i < mirrorMaterials.length; i++) {
            const m = mirrorMaterials[i];
            if (!m || !m.userData) continue;
            if (m.userData.tMirror) m.userData.tMirror.value = tex || null;
            if (m.userData.uMirrorActive) m.userData.uMirrorActive.value = (tex && active) ? 1.0 : 0.0;
        }
    }

    function assignMaterialByExactName(node) {
        const name = node.name;
        if (PAINT_MESH_NAMES.has(name)) {
            node.material = matCarPaint;
        } else if (CARBON_MESH_NAMES.has(name)) {
            node.material = matCarbon;
        } else if (ALCANTARA_MESH_NAMES.has(name)) {
            node.material = matAlcantara;
        } else if (name === 'interior_light') {
            node.material = matInteriorSatin;
        } else if (name === 'leather') {
            node.material = matLeather;
        } else if (ROSSO_TRIM_NAMES.has(name)) {
            node.material = matRossoTrim;
        } else if (name === 'carpet') {
            node.material = matCarpet;
        } else if (YELLOW_EMBLEM_NAMES.has(name)) {
            node.material = matYellowEmblem;
        } else if (name === 'glass') {
            node.material = matGlass;
            carGlassMesh = node;
        } else if (RIM_MESH_NAMES.has(name)) {
            node.material = matRim;
        } else if (TIRE_MESH_NAMES.has(name)) {
            node.material = matTire;
        } else if (WIPER_TRIM_NAMES.has(name)) {
            node.material = matWiperTrim;
            node.visible = false; // replaced by articulated working AeroTwin wipers in wiperPlaneGroup
        } else if (ROTOR_MESH_NAMES.has(name)) {
            node.material = matRotor;
        } else if (CALIPER_MESH_NAMES.has(name)) {
            node.material = matCaliper;
        } else if (CHROME_MESH_NAMES.has(name)) {
            node.material = matChrome;
        } else if (GRILL_MESH_NAMES.has(name)) {
            node.material = matGrill;
        } else if (name === 'plastic_gray') {
            node.material = matPlastic;
        } else if (name === 'blue') {
            node.material = matBlue;
        } else if (HEADLIGHT_MESH_NAMES.has(name)) {
            node.material = matHeadlight;
        } else if (TAILLIGHT_MESH_NAMES.has(name)) {
            node.material = matTaillight;
        } else if (BRAKELIGHT_MESH_NAMES.has(name)) {
            node.material = matBrakeLight;
        } else if (name === 'steering_red_lights') {
            node.material = matSteerLed;
        } else {
            node.material = matInteriorSatin;
        }
    }

    function wireLoadedGltf(gltf) {
        carModel = gltf.scene;
        carModel.name = 'apexGtMasterModel';

        decklidNodes.length = 0;
        fronthoodNodes.length = 0;

        carModel.traverse((node) => {
            if (node.isMesh) {
                const n = node.name || '';
                const castsHeroShadow = (
                    n === 'body' ||
                    TIRE_MESH_NAMES.has(n) ||
                    n.startsWith('tire_') ||
                    DECKLID_NODE_NAMES.has(n) ||
                    FRONTHOOD_NODE_NAMES.has(n)
                );
                node.castShadow = castsHeroShadow;
                node.receiveShadow = true;
                assignMaterialByExactName(node);
            }
            if (DECKLID_NODE_NAMES.has(node.name)) decklidNodes.push(node);
            if (FRONTHOOD_NODE_NAMES.has(node.name)) fronthoodNodes.push(node);
        });

        // Add carModel to carChassis and update matrices BEFORE calling .attach()
        carChassis.add(carModel);
        carRoot.updateMatrixWorld(true);

        // Extract exact rear-view & left/right wing mirror glass faces BEFORE static merging
        extractCarMirrors();

        // Attach articulated rear decklid & front frunk meshes preserving world transforms
        for (const node of decklidNodes) {
            engineHoodPivot.attach(node);
        }
        for (const node of fronthoodNodes) {
            frontHoodPivot.attach(node);
        }

        // Attach corner wheel parts cleanly:
        // - caliper_* stays fixed inside steering carrier `pivot` (yaw only, NO X spin!)
        // - rotor_*, rim_*, rim_spokes_*, tire_*, centre_yellow_trim_*, nuts_* attach to `spin`!
        const wheelCorners = [
            ['wheel_fl', pivotFL, spinFL],
            ['wheel_fr', pivotFR, spinFR],
            ['wheel_rl', pivotRL, spinRL],
            ['wheel_rr', pivotRR, spinRR]
        ];
        for (const [wheelName, pivotGroup, spinGroup] of wheelCorners) {
            const wheelNode = carModel.getObjectByName(wheelName);
            if (!wheelNode) continue;
            const children = [...wheelNode.children];
            for (const child of children) {
                if (CALIPER_MESH_NAMES.has(child.name) || child.name.startsWith('caliper_')) {
                    pivotGroup.attach(child);
                } else {
                    spinGroup.attach(child);
                }
            }
            if (wheelNode.parent) wheelNode.parent.remove(wheelNode);
        }

        // Capture steering_wheel base orientation (steering_column & blue remain stationary on `main`)
        steeringWheel = carModel.getObjectByName('steering_wheel') || null;
        if (steeringWheel) {
            swBaseQuat.copy(steeringWheel.quaternion);
            buildSteeringHeroDetails(steeringWheel);
        }

        // Batch static non-moving chassis sub-meshes sharing identical materials to slash draw calls
        try {
            carModel.updateMatrixWorld(true);
            const invRoot = new THREE.Matrix4().copy(carModel.matrixWorld).invert();
            const isUnderSteering = (obj) => {
                let p = obj;
                while (p) {
                    if (p === steeringWheel) return true;
                    p = p.parent;
                }
                return false;
            };
            const buckets = new Map();
            carModel.traverse((node) => {
                if (!node.isMesh || !node.visible || !node.geometry || Array.isArray(node.material)) return;
                if (isUnderSteering(node)) return;
                const nm = node.name || '';
                if (nm === 'body' || nm === 'interior_light' || nm === 'glass' || HEADLIGHT_MESH_NAMES.has(nm) || TAILLIGHT_MESH_NAMES.has(nm) || BRAKELIGHT_MESH_NAMES.has(nm)) return;
                const key = `${node.material.uuid}_${node.castShadow ? 1 : 0}_${node.receiveShadow ? 1 : 0}`;
                if (!buckets.has(key)) buckets.set(key, { mat: node.material, cast: node.castShadow, recv: node.receiveShadow, nodes: [] });
                buckets.get(key).nodes.push(node);
            });
            for (const b of buckets.values()) {
                if (b.nodes.length < 2) continue;
                const allHaveUv = b.nodes.every((n) => Boolean(n.geometry.getAttribute('uv')));
                const geos = [];
                for (const n of b.nodes) {
                    const g = n.geometry.index ? n.geometry.toNonIndexed() : n.geometry.clone();
                    if (!g.getAttribute('normal')) g.computeVertexNormals();
                    const relMat = new THREE.Matrix4().multiplyMatrices(invRoot, n.matrixWorld);
                    g.applyMatrix4(relMat);
                    for (const attrName of Object.keys(g.attributes)) {
                        if (attrName !== 'position' && attrName !== 'normal' && !(allHaveUv && attrName === 'uv')) {
                            g.deleteAttribute(attrName);
                        }
                    }
                    geos.push(g);
                }
                const merged = mergeGeometries(geos, false);
                for (const g of geos) g.dispose();
                if (merged) {
                    const mergedMesh = new THREE.Mesh(merged, b.mat);
                    mergedMesh.name = `chassisMerged_${b.mat.name || 'mat'}`;
                    mergedMesh.castShadow = b.cast;
                    mergedMesh.receiveShadow = b.recv;
                    carModel.add(mergedMesh);
                    for (const n of b.nodes) {
                        if (n.parent) n.parent.remove(n);
                    }
                }
            }
        } catch {
            // Keep individual meshes intact if any geometry attribute cannot merge cleanly
        }

        // Mount live triple-screen analog+digital cockpit cluster, articulated AeroTwin wipers & body rain splashes
        buildCockpitCluster();
        buildArticulatedWipers();
        buildCarRainSplashes();
    }

    /**
     * Loads `apex_gt_master.glb` with GLTFLoader + DRACOLoader + MeshoptDecoder.
     * Accepts a URL string (default `'assets/models/apex_gt_master.glb'`) or an ArrayBuffer for Node/offline tests.
     *
     * @param {string|ArrayBuffer} [source='assets/models/apex_gt_master.glb']
     */
    async function load(source = 'assets/models/apex_gt_master.glb') {
        const loader = createSharedGLTFLoader();
        const gltf = await loadGltfSource(loader, source);
        wireLoadedGltf(gltf);
        return gltf;
    }

    // ------------------------------------------------------------------------
    // 5. PER-FRAME VISUAL UPDATE & WHEEL WORLD POSITIONS (ZERO GC)
    // ------------------------------------------------------------------------
    let fallbackRoll = 0.0;
    let brakeHeat = 0.0;
    let shiftLedTimer = 0.0;
    const _steerQuat = new THREE.Quaternion();

    const _wpFL = new THREE.Vector3();
    const _wpFR = new THREE.Vector3();
    const _wpRL = new THREE.Vector3();
    const _wpRR = new THREE.Vector3();
    const _wheelPositionsOut = [_wpFL, _wpFR, _wpRL, _wpRR];
    _wheelPositionsOut.fl = _wpFL;
    _wheelPositionsOut.fr = _wpFR;
    _wheelPositionsOut.rl = _wpRL;
    _wheelPositionsOut.rr = _wpRR;

    /**
     * Returns world positions of the 4 wheel centers (array [FL, FR, RL, RR] with .fl/.fr/.rl/.rr aliases).
     * Zero heap allocation.
     */
    function getWheelWorldPositions() {
        carRoot.updateMatrixWorld(true);
        pivotFL.getWorldPosition(_wpFL);
        pivotFR.getWorldPosition(_wpFR);
        pivotRL.getWorldPosition(_wpRL);
        pivotRR.getWorldPosition(_wpRR);
        return _wheelPositionsOut;
    }

    /**
     * Updates wheels, stationary calipers, brake rotor glow, steering wheel, headlights & brake lights.
     *
     * @param {number} dt
     * @param {import('./contracts.js').VehiclePhysicsState} physicsState
     * @param {boolean} [isSliding=false]
     * @param {Object} [simState={}]
     */
    function updateVisuals(dt, physicsState, isSliding = false, simState = {}) {
        const safeDt = clamp(dt || 0.016, 0.0, 0.05);
        shiftLedTimer += safeDt;

        const steerAngle = physicsState && typeof physicsState.steerAngle === 'number'
            ? physicsState.steerAngle
            : 0.0;
        const speedKmh = physicsState && typeof physicsState.speedKmh === 'number'
            ? physicsState.speedKmh
            : 0.0;
        const vx = physicsState && typeof physicsState.vx === 'number'
            ? physicsState.vx
            : 0.0;

        let wheelRoll;
        if (physicsState && typeof physicsState.wheelRoll === 'number') {
            wheelRoll = physicsState.wheelRoll;
            fallbackRoll = wheelRoll;
        } else {
            fallbackRoll -= (vx * safeDt) / VEHICLE_SPECS.wheelRadius;
            wheelRoll = fallbackRoll;
        }

        // Front wheel yaw steering & all-wheel rolling spin
        pivotFL.rotation.y = steerAngle;
        pivotFR.rotation.y = steerAngle;
        pivotRL.rotation.y = 0.0;
        pivotRR.rotation.y = 0.0;

        spinFL.rotation.x = wheelRoll;
        spinFR.rotation.x = wheelRoll;
        spinRL.rotation.x = wheelRoll;
        spinRR.rotation.x = wheelRoll;

        // Detached Steering Wheel Rotation:
        // steering_wheel base has Rx(-110 deg) so local +Y points forward along shaft into dash.
        // Rotating by -steerAngle * visualSteerScale around local +Y rotates counter-clockwise
        // (+Z toward driver) when turning LEFT (+steerAngle), matching character.js 1:1.
        if (steeringWheel) {
            const steerScale = VEHICLE_SPECS.visualSteerScale || 1.65;
            _steerQuat.setFromAxisAngle(LOCAL_Y_AXIS, -steerAngle * steerScale);
            steeringWheel.quaternion.copy(swBaseQuat).multiply(_steerQuat);
        }

        // Brake temperature & carbon-ceramic rotor glow
        const brakeInput = physicsState ? clamp(Math.max(physicsState.brake || 0, physicsState.handbrake || 0), 0, 1) : 0;
        const heatGen = brakeInput * clamp(speedKmh / 140.0, 0.0, 1.5) * 1.35;
        brakeHeat = clamp(brakeHeat + heatGen * safeDt, 0.0, 1.0);
        brakeHeat *= Math.exp(-0.55 * safeDt);

        if (matRotor.userData && matRotor.userData.uBrakeTemp) {
            matRotor.userData.uBrakeTemp.value = brakeHeat;
        } else if ('emissiveIntensity' in matRotor) {
            matRotor.emissive.setHex(0xff4d0a);
            matRotor.emissiveIntensity = Math.pow(brakeHeat, 1.4) * 3.4;
        }

        // Headlights, Taillights & Brake lights
        const busState = bus.getState ? bus.getState() : {};
        const weatherKey = (simState && simState.weather) || busState.weather || 'day';
        const presetLights = Boolean(WEATHER_PRESETS[weatherKey] && WEATHER_PRESETS[weatherKey].headlightsOn);
        const headlightsOn = (headlightsOverride !== null)
            ? headlightsOverride
            : (typeof simState?.headlightsOn === 'boolean'
                ? simState.headlightsOn
                : (typeof busState.headlightsOn === 'boolean' ? busState.headlightsOn : presetLights));

        matHeadlight.emissiveIntensity = headlightsOn ? 6.0 : 0.75;
        headlightSpotL.intensity = headlightsOn ? 48.0 : 0.0;
        headlightSpotR.intensity = headlightsOn ? 48.0 : 0.0;

        const isBraking = brakeInput > 0.05;
        matBrakeLight.emissiveIntensity = isBraking ? (1.6 + brakeInput * 7.5) : (headlightsOn ? 0.55 : 0.04);
        matTaillight.emissiveIntensity = isBraking ? (3.6 + brakeInput * 5.0) : (headlightsOn ? 1.35 : 0.28);

        // Steering wheel red RPM shift LEDs (lower GLB trim + 7 top-rim progressive LED pills)
        const rpm = physicsState && typeof physicsState.rpm === 'number' ? physicsState.rpm : VEHICLE_SPECS.idleRpm;
        const rpmRatio = clamp((rpm - 5500) / (VEHICLE_SPECS.redlineRpm - 5500), 0.0, 1.0);
        const redlinePulse = rpm > 8550 ? (0.35 + 0.65 * Math.sin(shiftLedTimer * 36.0)) : 1.0;
        matSteerLed.emissiveIntensity = 0.25 + rpmRatio * 0.45;

        const isShiftFlash = rpm >= 8550;
        for (let i = 0; i < shiftLedPills.length; i++) {
            const p = shiftLedPills[i];
            if (isShiftFlash) {
                p.mat.emissive.setHex(0x38bdf8);
                p.mat.emissiveIntensity = 3.2 * redlinePulse;
            } else if (rpm >= p.thresholdRpm) {
                p.mat.emissive.setHex(p.baseHex);
                p.mat.emissiveIntensity = 2.6;
            } else {
                p.mat.emissive.setHex(p.baseHex);
                p.mat.emissiveIntensity = 0.08;
            }
        }

        // Manettino switch dial rotation synced to active drive mode
        const activeMode = String((simState && simState.driveMode) || (physicsState && physicsState.driveMode) || busState.driveMode || 'sport').toLowerCase();
        if (manettinoKnobGroup) {
            const targetManAngle = {
                strada: -0.85,
                sport: -0.28,
                corsa: 0.28,
                drift: 0.85
            }[activeMode] ?? -0.28;
            manettinoKnobGroup.rotation.y += (targetManAngle - manettinoKnobGroup.rotation.y) * Math.min(1.0, safeDt * 16.0);
        }

        // Tire thermal model + zero-upload 60-120 Hz GPU-shader cockpit TFT uniform sync
        const thermalTarget = clamp(62 + (speedKmh / 240) * 18 + brakeHeat * 14 + (isSliding ? 20 : 0), 58, 108);
        for (let i = 0; i < 4; i++) {
            const rearBias = i >= 2 ? 3.5 : 0.0;
            tireTempC[i] += (thermalTarget + rearBias - tireTempC[i]) * Math.min(1.0, safeDt * 0.65);
        }
        if (gpuClusterDisplay && clusterUpdatesEnabled) {
            gpuClusterDisplay.update(physicsState, isSliding, simState, busState, tireTempC);
        }

        // Articulated twin windshield wipers (auto in Rain or manual KeyV) + glass droplet clearing uniforms
        const rainIntensity = (WEATHER_PRESETS[weatherKey] && typeof WEATHER_PRESETS[weatherKey].rainIntensity === 'number')
            ? WEATHER_PRESETS[weatherKey].rainIntensity
            : 0.0;
        const rainActive = rainIntensity > 0.05;
        const wipersWanted = wiperMode === 'on' || (wiperMode === 'auto' && rainActive);
        lastWiperActive = Boolean(wipersWanted || wiperSweep > 0.01);

        // Compute world velocity vector once for clearcoat aerodynamic water beads + ballistic hood micro-splashes
        const carYaw = carRoot.rotation.y || 0;
        const cosCY = Math.cos(carYaw);
        const sinCY = Math.sin(carYaw);
        const vyLocal = physicsState && typeof physicsState.vy === 'number' ? physicsState.vy : 0.0;
        const velWX = -sinCY * vx - cosCY * vyLocal;
        const velWZ = -cosCY * vx + sinCY * vyLocal;
        if (matCarPaint && matCarPaint.userData && matCarPaint.userData.uCarVelWorld) {
            matCarPaint.userData.uCarVelWorld.value.set(velWX, 0.0, velWZ);
        }
        if (carRainSplashMat && carRainSplashMat.uniforms) {
            carRainSplashMat.uniforms.uRainIntensity.value = rainIntensity;
            carRainSplashMat.uniforms.uSpeedNorm.value = clamp(Math.abs(speedKmh) / 180.0, 0.0, 1.4);
            if (carRainSplashMat.uniforms.uCarVelWorld) {
                carRainSplashMat.uniforms.uCarVelWorld.value.set(velWX, 0.0, velWZ);
            }
            const decklidOpen = Math.abs(engineHoodPivot.rotation.x) > 0.18;
            for (let i = 0; i < carRainSplashMeshes.length; i++) {
                const sm = carRainSplashMeshes[i];
                if (sm === engineOpenRainSplashMesh) {
                    sm.visible = rainActive && decklidOpen;
                } else {
                    sm.visible = rainActive;
                }
            }
        }
        if (wiperPivotL && wiperPivotR) {
            const minAng = 1.36; // ~78 deg (top of sweep)
            const maxAng = 3.08; // ~176.5 deg (parked sleekly along cowl)
            if (wipersWanted) {
                // Smooth realistic speed-sensitive sweep cadence (~0.85 Hz parked -> ~1.25 Hz at highway speed)
                const sweepHz = 0.85 + clamp(speedKmh / 240.0, 0.0, 0.42);
                const prevSin = Math.sin(wiperPhase);
                wiperPhase = (wiperPhase + safeDt * sweepHz * Math.PI * 2.0) % (Math.PI * 2.0);
                // Smooth asymmetric dwell at bottom cowl using shaped cosine
                const rawWave = 0.5 - 0.5 * Math.cos(wiperPhase);
                const prevSweep = wiperSweep;
                wiperSweep = Math.pow(rawWave, 1.15);
                wiperDir = (wiperSweep >= prevSweep) ? 1.0 : -1.0;
                if (Math.abs(wiperSweep - prevSweep) < 1e-5) wiperDir = prevSin >= 0 ? 1.0 : -1.0;
            } else if (wiperSweep > 0.002) {
                // Smoothly park blades down along the cowl when turned off or rain stops
                wiperSweep = Math.max(0.0, wiperSweep - safeDt * 2.4);
                wiperDir = -1.0;
                if (wiperSweep <= 0.002) {
                    wiperSweep = 0.0;
                    wiperPhase = 0.0;
                }
            }
            const bladeAng = maxAng - wiperSweep * (maxAng - minAng);
            wiperPivotL.rotation.z = bladeAng;
            wiperPivotR.rotation.z = bladeAng;
            // Subtle curved-windshield lift follow so rubber blade stays seated across the crown
            const zLift = -0.015 - Math.sin(wiperSweep * Math.PI) * 0.009;
            wiperPivotL.position.z = zLift;
            wiperPivotR.position.z = zLift;
        }
        if (matGlass && matGlass.userData) {
            if (matGlass.userData.uCarInvMatrix) {
                carChassis.updateMatrixWorld(false);
                _chassisInvMat.copy(carChassis.matrixWorld).invert();
                matGlass.userData.uCarInvMatrix.value.copy(_chassisInvMat);
            }
            if (matGlass.userData.uWiperSweep) matGlass.userData.uWiperSweep.value = wiperSweep;
            if (matGlass.userData.uWiperActive) matGlass.userData.uWiperActive.value = (wipersWanted || wiperSweep > 0.01) ? 1.0 : 0.0;
            if (matGlass.userData.uWiperDir) matGlass.userData.uWiperDir.value = wiperDir;
        }
    }

    let cockpitViewActive = false;
    let activeCinemaOn = false;

    function applyReflectiveMaterialTuning() {
        if (matCarPaint) {
            matCarPaint.envMapIntensity = activeCinemaOn ? 1.72 : 1.44;
            if ('clearcoatRoughness' in matCarPaint) {
                matCarPaint.clearcoatRoughness = activeCinemaOn ? 0.012 : 0.016;
            }
        }
        if (matGlass) {
            matGlass.envMapIntensity = cockpitViewActive ? 0.36 : (activeCinemaOn ? 1.42 : 1.15);
            matGlass.opacity = cockpitViewActive ? 0.14 : 0.34;
            if (matGlass.userData && matGlass.userData.uCockpitView) {
                matGlass.userData.uCockpitView.value = cockpitViewActive ? 1.0 : 0.0;
            }
        }
        if (matRim) matRim.envMapIntensity = activeCinemaOn ? 1.52 : 1.25;
        if (matChrome) {
            matChrome.envMapIntensity = cockpitViewActive ? 0.62 : (activeCinemaOn ? 1.48 : 1.22);
            matChrome.roughness = cockpitViewActive ? 0.24 : 0.07;
        }
    }

    function setCockpitView(active) {
        const next = Boolean(active);
        if (cockpitViewActive === next) return;
        cockpitViewActive = next;
        applyReflectiveMaterialTuning();
    }

    function setReflectionMap(envTex, cinemaOn = false) {
        const targetEnv = envTex || null;
        const mats = [matCarPaint, matGlass, matChrome, matRim];
        for (let i = 0; i < mats.length; i++) {
            const m = mats[i];
            if (!m) continue;
            if (m.envMap !== targetEnv) {
                m.envMap = targetEnv;
                m.needsUpdate = true;
            }
        }
        activeCinemaOn = Boolean(cinemaOn);
        applyReflectiveMaterialTuning();
    }

    function setQuality(preset) {
        if (!preset || typeof preset !== 'object') return;
        const hz = (typeof preset.cockpitHudHz === 'number') ? preset.cockpitHudHz : 30;
        clusterUpdatesEnabled = hz > 0;
        activeCinemaOn = Boolean(preset.cinemaGrade);
        applyReflectiveMaterialTuning();
    }

    return {
        carRoot,
        carChassis,
        engineHoodPivot,
        frontHoodPivot,
        exhaustAnchor,
        setCarColor,
        setHeadlightsOn,
        setWipersMode,
        toggleWipers,
        getWipersState: () => ({ mode: wiperMode, sweep: wiperSweep, active: lastWiperActive, dir: wiperDir }),
        getGlassMesh: () => carGlassMesh,
        setWindshieldRainTexture,
        setReflectionMap,
        setMirrorTexture,
        getMirrorMeshes: () => ({
            rear: rearViewMirrorGlass,
            left: leftWingMirrorGlass,
            right: rightWingMirrorGlass
        }),
        setCockpitView,
        setQuality,
        updateVisuals,
        getWheelWorldPositions,
        getSteeringWheel: () => steeringWheel,
        getSteeringHeroDetails: () => steeringHeroDetails,
        getCockpitClusterMesh: () => cockpitClusterMesh,
        getMaterials: () => ({
            paint: matCarPaint,
            carbon: matCarbon,
            alcantara: matAlcantara,
            glass: matGlass,
            rotor: matRotor,
            caliper: matCaliper,
            rim: matRim,
            tire: matTire,
            headlight: matHeadlight,
            taillight: matTaillight,
            brakeLight: matBrakeLight,
            rossoTrim: matRossoTrim,
            yellowEmblem: matYellowEmblem
        }),
        load
    };
}
