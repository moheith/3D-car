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
import { clamp, formatLapTime } from './core/math.js';
import { isBrowserDomAvailable, loadTextureSafe, createSharedGLTFLoader, loadGltfSource, makeFallbackTex } from './core/assets.js';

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

function drawRoundedRect(ctx, x, y, w, h, r) {
    const rad = Math.min(r, w * 0.5, h * 0.5);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.lineTo(x + w - rad, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
    ctx.lineTo(x + w, y + h - rad);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
    ctx.lineTo(x + rad, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
    ctx.lineTo(x, y + rad);
    ctx.quadraticCurveTo(x, y, x + rad, y);
    ctx.closePath();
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
    let clusterSurface = null;
    let clusterMat = null;
    let clusterRedrawTimer = 1.0;
    let clusterRedrawInterval = 1.0 / 30.0;
    let lastClusterGear = null;
    let lastClusterMode = null;
    const tireTempC = [64, 64, 68, 68];
    const swBaseQuat = new THREE.Quaternion();
    const decklidNodes = [];
    const fronthoodNodes = [];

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

    let clusterStaticCanvas = null;
    let clusterDirty = true;

    function buildStaticClusterBackdrop(W, H) {
        if (typeof document === 'undefined') return null;
        const cvs = document.createElement('canvas');
        cvs.width = W;
        cvs.height = H;
        const sctx = cvs.getContext ? cvs.getContext('2d') : null;
        if (!sctx || typeof sctx.save !== 'function' || typeof sctx.arc !== 'function') return null;

        // 1. Deep Carbon Backdrop
        const bgGrad = sctx.createLinearGradient(0, 0, 0, H);
        bgGrad.addColorStop(0.0, '#070a10');
        bgGrad.addColorStop(0.5, '#040609');
        bgGrad.addColorStop(1.0, '#090d14');
        sctx.fillStyle = bgGrad;
        sctx.fillRect(0, 0, W, H);

        // Outer metallic hairline cards left & right
        sctx.strokeStyle = 'rgba(148, 163, 184, 0.24)';
        sctx.lineWidth = 2;
        drawRoundedRect(sctx, 18, 22, 294, H - 44, 16);
        sctx.fillStyle = 'rgba(15, 23, 42, 0.56)';
        sctx.fill();
        sctx.stroke();

        drawRoundedRect(sctx, 712, 22, 294, H - 44, 16);
        sctx.fillStyle = 'rgba(15, 23, 42, 0.56)';
        sctx.fill();
        sctx.stroke();

        // 2. Center Tachometer Static Face, Bevel, Redline Arc, 46 Ticks & Digits 0..9
        const cx = 512;
        const cy = 260;
        const dialR = 204;
        const dialScaleX = 0.748;
        const startAng = Math.PI * 0.75;
        const sweepAng = Math.PI * 1.50;
        const maxRpm = 9000;

        sctx.save();
        sctx.translate(cx, cy);
        sctx.scale(dialScaleX, 1.0);

        const dialGrad = sctx.createRadialGradient(0, -20, 40, 0, 0, dialR);
        dialGrad.addColorStop(0.0, '#141108');
        dialGrad.addColorStop(0.76, '#080a0f');
        dialGrad.addColorStop(1.0, '#1e293b');
        sctx.fillStyle = dialGrad;
        sctx.beginPath();
        sctx.arc(0, 0, dialR, 0, Math.PI * 2);
        sctx.fill();

        sctx.strokeStyle = '#facc15';
        sctx.lineWidth = 5;
        sctx.beginPath();
        sctx.arc(0, 0, dialR - 3, 0, Math.PI * 2);
        sctx.stroke();

        sctx.strokeStyle = '#dc2626';
        sctx.lineWidth = 12;
        sctx.beginPath();
        sctx.arc(0, 0, dialR - 12, startAng + sweepAng * (7800 / maxRpm), startAng + sweepAng);
        sctx.stroke();

        for (let t = 0; t <= 45; t++) {
            const frac = t / 45;
            const ang = startAng + sweepAng * frac;
            const isMajor = (t % 5 === 0);
            const rOut = dialR - 14;
            const rIn = isMajor ? (dialR - 36) : (dialR - 25);
            sctx.strokeStyle = frac >= (7800 / maxRpm) ? '#ef4444' : (isMajor ? '#f8fafc' : '#94a3b8');
            sctx.lineWidth = isMajor ? 4 : 2;
            sctx.beginPath();
            sctx.moveTo(Math.cos(ang) * rIn, Math.sin(ang) * rIn);
            sctx.lineTo(Math.cos(ang) * rOut, Math.sin(ang) * rOut);
            sctx.stroke();

            if (isMajor) {
                const digit = t / 5;
                const rText = dialR - 58;
                sctx.save();
                sctx.translate(Math.cos(ang) * rText, Math.sin(ang) * rText);
                sctx.scale(1.0 / dialScaleX, 1.0);
                sctx.fillStyle = digit >= 8 ? '#ef4444' : '#f8fafc';
                sctx.font = 'bold 26px "Segoe UI", Arial, sans-serif';
                sctx.textAlign = 'center';
                sctx.textBaseline = 'middle';
                sctx.fillText(String(digit), 0, 0);
                sctx.restore();
            }
        }
        sctx.restore();

        sctx.fillStyle = '#94a3b8';
        sctx.font = '600 13px "Segoe UI", Arial, sans-serif';
        sctx.textAlign = 'center';
        sctx.fillText('x1000 RPM', cx, cy - 68);

        // Static Left TFT Labels & Progress Wells
        sctx.textBaseline = 'middle';
        sctx.textAlign = 'right';
        sctx.fillStyle = '#cbd5e1';
        sctx.font = '700 15px "Segoe UI", Arial, sans-serif';
        sctx.fillText('MANETTINO', 278, 65);

        sctx.textAlign = 'left';
        sctx.fillStyle = '#94a3b8';
        sctx.font = '700 16px "Segoe UI", Arial, sans-serif';
        sctx.fillText('TURBO BOOST', 38, 118);
        drawRoundedRect(sctx, 38, 136, 254, 16, 6);
        sctx.fillStyle = '#0f172a';
        sctx.fill();

        sctx.fillStyle = '#94a3b8';
        sctx.fillText('OIL TEMP', 38, 184);
        drawRoundedRect(sctx, 38, 202, 254, 12, 5);
        sctx.fillStyle = '#0f172a';
        sctx.fill();

        sctx.fillStyle = '#94a3b8';
        sctx.fillText('H2O TEMP', 38, 244);
        drawRoundedRect(sctx, 38, 262, 254, 12, 5);
        sctx.fillStyle = '#0f172a';
        sctx.fill();

        drawRoundedRect(sctx, 38, 326, 122, 16, 5);
        sctx.fillStyle = '#0f172a';
        sctx.fill();
        drawRoundedRect(sctx, 170, 326, 122, 16, 5);
        sctx.fillStyle = '#0f172a';
        sctx.fill();

        // Static Right TFT Header, Mini Chassis Silhouette & Lap Box
        sctx.textAlign = 'left';
        sctx.fillStyle = '#f8fafc';
        sctx.font = '800 18px "Segoe UI", Arial, sans-serif';
        sctx.fillText('TIRE MON', 732, 56);
        sctx.textAlign = 'right';
        sctx.fillStyle = '#38bdf8';
        sctx.font = '800 18px "Segoe UI", Arial, sans-serif';
        sctx.fillText('14.1 V', 988, 56);

        drawRoundedRect(sctx, 836, 98, 44, 120, 12);
        sctx.fillStyle = 'rgba(148, 163, 184, 0.14)';
        sctx.fill();
        sctx.strokeStyle = 'rgba(148, 163, 184, 0.42)';
        sctx.lineWidth = 2;
        sctx.stroke();

        drawRoundedRect(sctx, 732, 254, 254, 198, 12);
        sctx.fillStyle = 'rgba(2, 6, 23, 0.85)';
        sctx.fill();
        sctx.strokeStyle = 'rgba(250, 204, 21, 0.45)';
        sctx.lineWidth = 2;
        sctx.stroke();

        sctx.textAlign = 'left';
        sctx.fillStyle = '#94a3b8';
        sctx.font = '700 15px "Segoe UI", Arial, sans-serif';
        sctx.fillText('CURRENT LAP', 750, 326);
        sctx.fillText('BEST LAP', 750, 396);
        return cvs;
    }

    function renderCockpitCluster(physicsState, isSliding, simState) {
        if (!clusterSurface) return;
        const { ctx, tex } = clusterSurface;
        const W = 1024;
        const H = 512;

        if (!clusterStaticCanvas) {
            clusterStaticCanvas = buildStaticClusterBackdrop(W, H);
        }

        const rpm = clamp(physicsState && typeof physicsState.rpm === 'number' ? physicsState.rpm : VEHICLE_SPECS.idleRpm, 0, 9200);
        const speedKmh = Math.round(Math.abs(physicsState && typeof physicsState.speedKmh === 'number' ? physicsState.speedKmh : 0));
        const rawGear = physicsState && typeof physicsState.gear === 'number' ? physicsState.gear : 1;
        const gearLabel = rawGear < 0 ? 'R' : (rawGear === 0 ? 'N' : String(rawGear));
        const manualMode = Boolean(physicsState && physicsState.manualMode);
        const throttlePct = Math.round(clamp(physicsState && typeof physicsState.throttle === 'number' ? physicsState.throttle : 0, 0, 1) * 100);
        const brakePct = Math.round(clamp(Math.max(physicsState?.brake || 0, physicsState?.handbrake || 0), 0, 1) * 100);
        const boostBar = clamp(((rpm - 1800) / 6800) * (0.25 + 0.75 * (throttlePct / 100)) * 1.85, 0.0, 1.85);

        const busState = bus.getState ? bus.getState() : {};
        const driveMode = String((simState && simState.driveMode) || (physicsState && physicsState.driveMode) || busState.driveMode || 'sport').toUpperCase();
        const modeMeta = {
            STRADA: { accent: '#22c55e', tc: 'ON', abs: 'ON', esc: 'ON' },
            SPORT:  { accent: '#38bdf8', tc: 'SPORT', abs: 'ON', esc: 'SPORT' },
            CORSA:  { accent: '#ef4444', tc: 'RACE', abs: 'RACE', esc: 'OFF' },
            DRIFT:  { accent: '#f59e0b', tc: 'OFF', abs: 'ON', esc: 'OFF' }
        }[driveMode] || { accent: '#38bdf8', tc: 'SPORT', abs: 'ON', esc: 'SPORT' };

        const oilTemp = Math.round(clamp(94 + (rpm / 8850) * 16 + (speedKmh / 320) * 6, 90, 118));
        const waterTemp = Math.round(clamp(85 + (rpm / 8850) * 8, 84, 98));
        const lapNum = (simState && simState.currentLap) || busState.currentLap || 1;
        const totalLaps = (simState && simState.totalLaps) || busState.totalLaps || CIRCUIT_CONSTANTS.TOTAL_LAPS;
        const sectorNum = (simState && simState.currentSector) || busState.currentSector || 1;
        const lapTimeMs = (simState && simState.lapTimeMs) || 0;
        const bestLapMs = (simState && simState.bestLapMs) || null;

        // 1. Blit pre-rendered static carbon backdrop, cards, dial ticks, digits & labels (<0.1ms!)
        if (clusterStaticCanvas && typeof ctx.drawImage === 'function') {
            ctx.drawImage(clusterStaticCanvas, 0, 0);
        } else {
            ctx.fillStyle = '#070a10';
            ctx.fillRect(0, 0, W, H);
        }

        // 2. Dynamic Center RPM Sweep Arc, Gear, Speed & Crimson Needle
        const cx = 512;
        const cy = 260;
        const dialR = 204;
        const dialScaleX = 0.748;
        const startAng = Math.PI * 0.75;
        const sweepAng = Math.PI * 1.50;
        const maxRpm = 9000;
        const rpmFrac = clamp(rpm / maxRpm, 0.0, 1.0);
        const arcEnd = startAng + sweepAng * rpmFrac;
        const needleAng = startAng + sweepAng * rpmFrac;

        ctx.save();
        ctx.translate(cx, cy);
        ctx.scale(dialScaleX, 1.0);
        ctx.strokeStyle = rpm >= 7800 ? '#ef4444' : (rpm >= 6200 ? '#f59e0b' : '#facc15');
        ctx.lineWidth = 10;
        ctx.beginPath();
        ctx.arc(0, 0, dialR - 22, startAng, arcEnd);
        ctx.stroke();
        ctx.restore();

        // Unscaled crisp centered Gear & Speed inside tachometer center
        ctx.textAlign = 'center';
        ctx.fillStyle = rawGear < 0 ? '#ef4444' : '#facc15';
        ctx.font = '900 70px "Segoe UI", Arial, sans-serif';
        ctx.fillText(gearLabel, cx, cy - 10);

        ctx.fillStyle = '#ffffff';
        ctx.font = '800 46px "Segoe UI", Arial, sans-serif';
        ctx.fillText(String(speedKmh).padStart(3, '0'), cx, cy + 72);
        ctx.fillStyle = '#94a3b8';
        ctx.font = '700 13px "Segoe UI", Arial, sans-serif';
        ctx.fillText(`KM/H  •  ${manualMode ? 'MAN' : 'AUTO'}`, cx, cy + 106);

        // Rotating Crimson Needle (in dial aspect space) & hub cap
        ctx.save();
        ctx.translate(cx, cy);
        ctx.scale(dialScaleX, 1.0);
        ctx.save();
        ctx.rotate(needleAng);
        ctx.fillStyle = '#ff2a1f';
        ctx.beginPath();
        ctx.moveTo(-18, -5);
        ctx.lineTo(dialR - 20, -2);
        ctx.lineTo(dialR - 14, 0);
        ctx.lineTo(dialR - 20, 2);
        ctx.lineTo(-18, 5);
        ctx.closePath();
        ctx.fill();
        ctx.restore();

        ctx.fillStyle = '#1e293b';
        ctx.beginPath();
        ctx.arc(0, 0, 16, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#94a3b8';
        ctx.lineWidth = 3;
        ctx.stroke();
        ctx.restore();

        // 3. Dynamic Left TFT Values (Mode badge, Boost, Temps, Pedals, Assists)
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        drawRoundedRect(ctx, 36, 42, 258, 44, 10);
        ctx.fillStyle = 'rgba(2, 6, 23, 0.85)';
        ctx.fill();
        ctx.strokeStyle = modeMeta.accent;
        ctx.lineWidth = 2.5;
        ctx.stroke();
        ctx.fillStyle = modeMeta.accent;
        ctx.font = '800 24px "Segoe UI", Arial, sans-serif';
        ctx.fillText(driveMode, 54, 65);
        ctx.fillStyle = '#cbd5e1';
        ctx.textAlign = 'right';
        ctx.font = '700 15px "Segoe UI", Arial, sans-serif';
        ctx.fillText('MANETTINO', 278, 65);

        ctx.fillStyle = '#38bdf8';
        ctx.font = '800 24px "Segoe UI", Arial, sans-serif';
        ctx.fillText(`${boostBar.toFixed(2)} BAR`, 292, 118);

        if (boostBar > 0.02) {
            drawRoundedRect(ctx, 40, 138, Math.max(8, 250 * (boostBar / 1.85)), 12, 5);
            ctx.fillStyle = boostBar > 1.45 ? '#ef4444' : '#38bdf8';
            ctx.fill();
        }

        ctx.fillStyle = '#f8fafc';
        ctx.font = '800 22px "Segoe UI", Arial, sans-serif';
        ctx.fillText(`${oilTemp} °C`, 292, 184);
        drawRoundedRect(ctx, 40, 204, 250 * clamp(oilTemp / 140, 0.1, 1.0), 8, 4);
        ctx.fillStyle = '#f59e0b';
        ctx.fill();

        ctx.fillStyle = '#f8fafc';
        ctx.fillText(`${waterTemp} °C`, 292, 244);
        drawRoundedRect(ctx, 40, 264, 250 * clamp(waterTemp / 120, 0.1, 1.0), 8, 4);
        ctx.fillStyle = '#22c55e';
        ctx.fill();

        ctx.textAlign = 'left';
        ctx.fillStyle = '#22c55e';
        ctx.font = '700 15px "Segoe UI", Arial, sans-serif';
        ctx.fillText(`THR ${throttlePct}%`, 38, 308);
        ctx.textAlign = 'right';
        ctx.fillStyle = '#ef4444';
        ctx.fillText(`BRK ${brakePct}%`, 292, 308);

        if (throttlePct > 0) {
            drawRoundedRect(ctx, 40, 328, Math.max(6, 118 * (throttlePct / 100)), 12, 4);
            ctx.fillStyle = '#22c55e';
            ctx.fill();
        }
        if (brakePct > 0) {
            drawRoundedRect(ctx, 172, 328, Math.max(6, 118 * (brakePct / 100)), 12, 4);
            ctx.fillStyle = '#ef4444';
            ctx.fill();
        }

        const badges = [
            { k: 'TC', v: isSliding ? 'SLIP' : modeMeta.tc, active: !isSliding && modeMeta.tc !== 'OFF', warn: isSliding },
            { k: 'ABS', v: modeMeta.abs, active: true, warn: brakePct > 85 },
            { k: 'ESC', v: modeMeta.esc, active: modeMeta.esc !== 'OFF', warn: false }
        ];
        for (let i = 0; i < badges.length; i++) {
            const b = badges[i];
            const bx = 38 + i * 87;
            drawRoundedRect(ctx, bx, 376, 80, 68, 10);
            ctx.fillStyle = b.warn ? 'rgba(245, 158, 11, 0.25)' : 'rgba(2, 6, 23, 0.85)';
            ctx.fill();
            ctx.strokeStyle = b.warn ? '#f59e0b' : (b.active ? '#22c55e' : '#ef4444');
            ctx.lineWidth = 2;
            ctx.stroke();
            ctx.textAlign = 'center';
            ctx.fillStyle = '#94a3b8';
            ctx.font = '700 15px "Segoe UI", Arial, sans-serif';
            ctx.fillText(b.k, bx + 40, 398);
            ctx.fillStyle = b.warn ? '#fbbf24' : (b.active ? '#4ade80' : '#f87171');
            ctx.font = '800 18px "Segoe UI", Arial, sans-serif';
            ctx.fillText(b.v, bx + 40, 426);
        }

        // 4. Dynamic Right TFT Values (4-Tire Temp/PSI + Lap / Sector)
        const tireBoxes = [
            { label: 'FL', x: 734, y: 88, temp: Math.round(tireTempC[0]) },
            { label: 'FR', x: 894, y: 88, temp: Math.round(tireTempC[1]) },
            { label: 'RL', x: 734, y: 164, temp: Math.round(tireTempC[2]) },
            { label: 'RR', x: 894, y: 164, temp: Math.round(tireTempC[3]) }
        ];
        for (const tb of tireBoxes) {
            const psi = (30.5 + (tb.temp - 60) * 0.085).toFixed(1);
            const tCol = tb.temp >= 94 ? '#ef4444' : (tb.temp >= 72 ? '#22c55e' : '#38bdf8');
            drawRoundedRect(ctx, tb.x, tb.y, 92, 62, 8);
            ctx.fillStyle = 'rgba(2, 6, 23, 0.88)';
            ctx.fill();
            ctx.strokeStyle = tCol;
            ctx.lineWidth = 2;
            ctx.stroke();
            ctx.textAlign = 'left';
            ctx.fillStyle = '#94a3b8';
            ctx.font = '700 14px "Segoe UI", Arial, sans-serif';
            ctx.fillText(tb.label, tb.x + 8, tb.y + 16);
            ctx.textAlign = 'right';
            ctx.fillStyle = tCol;
            ctx.font = '800 18px "Segoe UI", Arial, sans-serif';
            ctx.fillText(`${tb.temp}°`, tb.x + 84, tb.y + 18);
            ctx.textAlign = 'center';
            ctx.fillStyle = '#e2e8f0';
            ctx.font = '700 16px "Segoe UI", Arial, sans-serif';
            ctx.fillText(`${psi} PSI`, tb.x + 46, tb.y + 44);
        }

        ctx.textAlign = 'left';
        ctx.fillStyle = '#facc15';
        ctx.font = '800 22px "Segoe UI", Arial, sans-serif';
        ctx.fillText(`LAP ${lapNum}/${totalLaps}`, 750, 286);
        ctx.textAlign = 'right';
        ctx.fillStyle = '#38bdf8';
        ctx.font = '800 22px "Segoe UI", Arial, sans-serif';
        ctx.fillText(`SECTOR ${sectorNum}`, 968, 286);

        ctx.textAlign = 'left';
        ctx.fillStyle = '#ffffff';
        ctx.font = '800 32px "Segoe UI", Arial, sans-serif';
        ctx.fillText(formatLapTime(lapTimeMs), 750, 358);

        ctx.fillStyle = '#a855f7';
        ctx.font = '800 26px "Segoe UI", Arial, sans-serif';
        ctx.fillText(formatLapTime(bestLapMs), 750, 426);

        tex.needsUpdate = true;
    }

    function buildCockpitCluster() {
        if (cockpitClusterGroup && cockpitClusterGroup.parent) {
            cockpitClusterGroup.parent.remove(cockpitClusterGroup);
        }
        cockpitClusterGroup = new THREE.Group();
        cockpitClusterGroup.name = 'cockpitClusterGroup';
        cockpitClusterGroup.position.set(-0.346, 0.826, -0.436);
        cockpitClusterGroup.rotation.x = -0.36;

        const bezelMat = new THREE.MeshStandardMaterial({
            name: 'ApexClusterBezel',
            color: 0x101318,
            roughness: 0.88,
            metalness: 0.05
        });
        const bezelMesh = new THREE.Mesh(new THREE.BoxGeometry(0.336, 0.130, 0.008), bezelMat);
        bezelMesh.name = 'cockpitClusterBezel';
        bezelMesh.position.set(0, 0, -0.005);
        cockpitClusterGroup.add(bezelMesh);

        // Dark charcoal arched binnacle cowl behind TFT screen (z=-0.016..-0.004, peak y=+0.118)
        // cleanly occluding 100% of dead yellow GLB dial & black crescent from driver eye
        const archShape = new THREE.Shape();
        archShape.moveTo(-0.175, -0.068);
        archShape.lineTo(0.175, -0.068);
        archShape.lineTo(0.175, 0.068);
        archShape.quadraticCurveTo(0.0, 0.168, -0.175, 0.068);
        archShape.closePath();
        const archGeo = new THREE.ExtrudeGeometry(archShape, {
            depth: 0.012,
            bevelEnabled: false,
            curveSegments: 20
        });
        const archMask = new THREE.Mesh(archGeo, bezelMat);
        archMask.name = 'cockpitClusterArchMask';
        archMask.position.set(0, 0, -0.016);
        cockpitClusterGroup.add(archMask);

        clusterSurface = createCanvasSurface(1024, 512);
        const fallbackTex = clusterSurface ? clusterSurface.tex : null;
        clusterMat = new THREE.MeshStandardMaterial({
            name: 'ApexCockpitClusterTFT',
            color: fallbackTex ? 0x161a22 : 0x0b0f17,
            map: fallbackTex,
            emissive: 0xffffff,
            emissiveMap: fallbackTex,
            emissiveIntensity: fallbackTex ? 1.05 : 0.25,
            roughness: 0.28,
            metalness: 0.05
        });
        cockpitClusterMesh = new THREE.Mesh(new THREE.PlaneGeometry(0.326, 0.122), clusterMat);
        cockpitClusterMesh.name = 'cockpitClusterMesh';
        cockpitClusterMesh.position.set(0, 0, 0.001);
        cockpitClusterGroup.add(cockpitClusterMesh);

        carChassis.add(cockpitClusterGroup);
        clusterRedrawTimer = 1.0;
        renderCockpitCluster(null, false, {});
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
        } else if (RIM_MESH_NAMES.has(name)) {
            node.material = matRim;
        } else if (TIRE_MESH_NAMES.has(name)) {
            node.material = matTire;
        } else if (WIPER_TRIM_NAMES.has(name)) {
            node.material = matWiperTrim;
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
                if (!node.isMesh || !node.geometry || Array.isArray(node.material)) return;
                if (isUnderSteering(node)) return;
                const nm = node.name || '';
                if (nm === 'body' || nm === 'interior_light' || HEADLIGHT_MESH_NAMES.has(nm) || TAILLIGHT_MESH_NAMES.has(nm) || BRAKELIGHT_MESH_NAMES.has(nm)) return;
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

        // Mount live triple-screen analog+digital cockpit cluster inside dashboard binnacle
        buildCockpitCluster();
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

        // Tire thermal model + ~30 Hz throttled triple-screen cockpit cluster canvas redraw
        const thermalTarget = clamp(62 + (speedKmh / 240) * 18 + brakeHeat * 14 + (isSliding ? 20 : 0), 58, 108);
        for (let i = 0; i < 4; i++) {
            const rearBias = i >= 2 ? 3.5 : 0.0;
            tireTempC[i] += (thermalTarget + rearBias - tireTempC[i]) * Math.min(1.0, safeDt * 0.65);
        }
        const curGear = physicsState && typeof physicsState.gear === 'number' ? physicsState.gear : 1;
        clusterRedrawTimer += safeDt;
        const roundedRpm = Math.round(rpm / 35);
        const roundedSpd = Math.round(speedKmh);
        const lapMsBucket = simState && typeof simState.lapTimeMs === 'number' ? Math.floor(simState.lapTimeMs / 100) : 0;
        const clusterSig = `${curGear}|${activeMode}|${roundedSpd}|${roundedRpm}|${lapMsBucket}|${isSliding ? 1 : 0}`;
        // Skip redundant 1024x512 Canvas2D redraws & 2MB GPU uploads when outside cockpit view or unchanged!
        const mustRedraw = clusterDirty || (curGear !== lastClusterGear || activeMode !== lastClusterMode);
        if (!cockpitViewActive && lastClusterSig !== '') {
            clusterDirty = true;
        } else if (mustRedraw || (clusterRedrawTimer >= clusterRedrawInterval && clusterSig !== lastClusterSig)) {
            clusterRedrawTimer = 0.0;
            clusterDirty = false;
            lastClusterGear = curGear;
            lastClusterMode = activeMode;
            lastClusterSig = clusterSig;
            renderCockpitCluster(physicsState, isSliding, simState);
        }
    }

    let cockpitViewActive = false;
    let activeCinemaOn = false;
    let lastClusterSig = '';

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
        if (next) {
            clusterDirty = true;
            clusterRedrawTimer = 1.0;
        }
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
        clusterRedrawInterval = hz <= 0 ? Infinity : (1.0 / clamp(hz, 5, 60));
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
        setReflectionMap,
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
