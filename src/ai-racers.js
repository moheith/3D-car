/**
 * @file src/ai-racers.js
 * @description 4-Car GT3 AI Rival System, Racing Line Lookahead Braking,
 * Dynamic Overtaking & Collision Avoidance, Wheel/Caliper Separation, and
 * F1 5-Light Start Sequence State Machine for Apex Sovereign GT.
 *
 * Implements `AIRacersSystemContract` from `src/contracts.js`:
 * `createAIRacers(scene, simBus = SimBus, env = null, shaderHooks = {})`
 *   -> { racers, loadAll, update, resetGrid, getStandingRows, stepRaceSequence,
 *        setHeadlights, getObstacleList, startRace, startFreeRoam, getRaceState }
 */

import * as THREE from '../lib/three.module.min.js';
import { clone as cloneHierarchy } from '../lib/addons/utils/SkeletonUtils.js';
import { mergeGeometries } from '../lib/addons/utils/BufferGeometryUtils.js';
import {
    GRAVITY,
    CIRCUIT_CONSTANTS,
    VEHICLE_SPECS,
    TRACK_SAMPLES,
    TRACK_LENGTH,
    RIVAL_CONFIGS,
    WEATHER_PRESETS,
    SECTOR_GATES,
    GENERATED_TEXTURES,
    queryTrackSurface,
    getTerrainHeight,
    resolveObstacleCollision,
    SIM_EVENTS,
    SimBus
} from './contracts.js';
import { TWO_PI, clamp, expAlpha, wrapAngle } from './core/math.js';
import { isBrowserDomAvailable, loadTextureSafe, createSharedGLTFLoader, loadGltfSource } from './core/assets.js';

const HALF_TRACK_LEN = TRACK_LENGTH * 0.5;
const SAMPLE_COUNT = TRACK_SAMPLES.length;
const SAMPLE_STEP_M = TRACK_LENGTH / SAMPLE_COUNT;

const RACE_PHASES = Object.freeze({
    FREE_ROAM: 'FREE_ROAM',
    COUNTDOWN: 'COUNTDOWN',
    RACING: 'RACING',
    FINISHED: 'FINISHED'
});

function toHexString(num) {
    return '#' + (num >>> 0).toString(16).padStart(6, '0');
}

function normalizeRacePhase(raw) {
    if (!raw || typeof raw !== 'string') return null;
    const up = raw.toUpperCase();
    if (up === 'FREE_ROAM' || up === 'IDLE' || up === 'FREEROAM') return RACE_PHASES.FREE_ROAM;
    if (up === 'COUNTDOWN') return RACE_PHASES.COUNTDOWN;
    if (up === 'RACING' || up === 'RACE') return RACE_PHASES.RACING;
    if (up === 'FINISHED' || up === 'FINISH') return RACE_PHASES.FINISHED;
    return null;
}

/**
 * Signed forward delta along closed circuit from arcA to arcB in [-L/2, +L/2].
 * Positive means B is ahead of A along driving direction.
 */
function signedArcDelta(arcA, arcB) {
    let d = arcB - arcA;
    if (d > HALF_TRACK_LEN) d -= TRACK_LENGTH;
    if (d < -HALF_TRACK_LEN) d += TRACK_LENGTH;
    return d;
}

/**
 * Creates a standalone or scene-mounted AI GT3 Rivals controller matching `AIRacersSystemContract`.
 *
 * @param {THREE.Scene|null} scene
 * @param {typeof SimBus} [simBus=SimBus]
 * @param {{ setStartLights?: (redCount: number, lightsOut: boolean) => void }|null} [env=null]
 * @param {Partial<import('./contracts.js').ShadersModuleContract>} [shaderHooks={}]
 */
export function createAIRacers(scene, simBus = SimBus, env = null, shaderHooks = {}) {
    const bus = simBus || SimBus;
    const hooks = shaderHooks || {};
    const texLoader = isBrowserDomAvailable() ? new THREE.TextureLoader() : null;

    const aiGroup = new THREE.Group();
    aiGroup.name = 'AIRacersGroup';
    if (scene && typeof scene.add === 'function') {
        scene.add(aiGroup);
    }

    // ------------------------------------------------------------------------
    // 1. SHARED AUTOMOTIVE PBR MATERIALS FOR AI FLEET
    // ------------------------------------------------------------------------
    const flakeNor = loadTextureSafe(texLoader, GENERATED_TEXTURES.flake.nor, {
        wrapRepeat: true,
        repeatX: 26,
        repeatY: 26
    });
    const carbonDiff = loadTextureSafe(texLoader, GENERATED_TEXTURES.carbon.diff, {
        srgb: true,
        wrapRepeat: true,
        repeatX: 10,
        repeatY: 10
    });
    const carbonNor = loadTextureSafe(texLoader, GENERATED_TEXTURES.carbon.nor, {
        wrapRepeat: true,
        repeatX: 10,
        repeatY: 10
    });
    const carbonRough = loadTextureSafe(texLoader, GENERATED_TEXTURES.carbon.rough, {
        wrapRepeat: true,
        repeatX: 10,
        repeatY: 10
    });
    const rotorDiff = loadTextureSafe(texLoader, GENERATED_TEXTURES.rotor.diff, { srgb: true, wrapRepeat: true });
    const rotorNor = loadTextureSafe(texLoader, GENERATED_TEXTURES.rotor.nor, { wrapRepeat: true });
    const rotorRough = loadTextureSafe(texLoader, GENERATED_TEXTURES.rotor.rough, { wrapRepeat: true });
    const aoTex = loadTextureSafe(texLoader, 'lib/textures/ferrari_ao.png');

    const fallbackSharedGlass = new THREE.MeshPhysicalMaterial({
        name: 'AIGlassDark',
        color: 0x0d1522,
        metalness: 0.06,
        roughness: 0.08,
        ior: 1.5,
        clearcoat: 1.0,
        clearcoatRoughness: 0.04,
        transparent: true,
        opacity: 0.62,
        transmission: 0,
        envMapIntensity: 1.25,
        depthWrite: false
    });
    const matSharedGlass = (typeof hooks.createCarGlassMaterial === 'function')
        ? (hooks.createCarGlassMaterial({
            colorHex: 0x162638,
            opacity: 0.34,
            roughness: 0.05,
            clearcoat: 1.0
        }) || fallbackSharedGlass)
        : fallbackSharedGlass;

    const matSharedChrome = new THREE.MeshStandardMaterial({
        name: 'AIChrome',
        color: 0xf1f5f9,
        metalness: 0.96,
        roughness: 0.08,
        envMapIntensity: 1.35
    });

    const fallbackSharedCarbonTrim = new THREE.MeshPhysicalMaterial({
        name: 'AICarbonTrim',
        color: 0xffffff,
        map: carbonDiff,
        normalMap: carbonNor,
        normalScale: new THREE.Vector2(0.7, 0.7),
        roughnessMap: carbonRough,
        roughness: 0.36,
        metalness: 0.16,
        clearcoat: 0.80,
        clearcoatRoughness: 0.08
    });
    const matSharedCarbonTrim = (typeof hooks.createCarbonFiberMaterial === 'function')
        ? (hooks.createCarbonFiberMaterial({
            map: carbonDiff,
            normalMap: carbonNor,
            roughnessMap: carbonRough
        }) || fallbackSharedCarbonTrim)
        : fallbackSharedCarbonTrim;

    const matSharedInterior = new THREE.MeshStandardMaterial({
        name: 'AIInteriorDark',
        color: 0x16181f,
        roughness: 0.88,
        metalness: 0.02
    });

    const matSharedRim = new THREE.MeshPhysicalMaterial({
        name: 'AIRimAlloy',
        color: 0x9aa3af,
        metalness: 0.92,
        roughness: 0.19,
        clearcoat: 0.45,
        envMapIntensity: 1.30
    });

    const fallbackSharedTire = new THREE.MeshStandardMaterial({
        name: 'AITireRubber',
        color: 0x16171a,
        roughness: 0.86,
        metalness: 0.04
    });
    const matSharedTire = (typeof hooks.createTireRubberMaterial === 'function')
        ? (hooks.createTireRubberMaterial({
            colorHex: 0x16171a,
            roughness: 0.86,
            metalness: 0.04
        }) || fallbackSharedTire)
        : fallbackSharedTire;

    const fallbackSharedRotor = new THREE.MeshStandardMaterial({
        name: 'AIBrakeRotor',
        color: 0xd0d5dd,
        map: rotorDiff,
        normalMap: rotorNor,
        normalScale: new THREE.Vector2(0.55, 0.55),
        roughnessMap: rotorRough,
        roughness: 0.34,
        metalness: 0.88
    });
    const matSharedRotor = (typeof hooks.createBrakeRotorMaterial === 'function')
        ? (hooks.createBrakeRotorMaterial({
            map: rotorDiff,
            normalMap: rotorNor,
            roughnessMap: rotorRough
        }) || fallbackSharedRotor)
        : fallbackSharedRotor;

    const matAoShadow = new THREE.MeshBasicMaterial({
        map: aoTex,
        blending: THREE.MultiplyBlending,
        toneMapped: false,
        transparent: true,
        premultipliedAlpha: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2
    });

    const aoGeo = new THREE.PlaneGeometry(0.655 * 4.0, 1.30 * 4.0);
    const beamConeGeo = new THREE.ConeGeometry(0.95, 7.2, 24, 1, true);
    beamConeGeo.rotateX(Math.PI / 2);
    beamConeGeo.translate(0, 0, -3.6);

    // Shared lightweight hero geometry for all 4 rival GT3 cars (zero extra GLB weight!)
    const wingBladeGeo = new THREE.BoxGeometry(1.74, 0.028, 0.25);
    const wingPylonGeo = new THREE.BoxGeometry(0.028, 0.28, 0.14);
    const wingEndplateGeo = new THREE.BoxGeometry(0.020, 0.20, 0.34);
    const rainLedGeo = new THREE.BoxGeometry(0.044, 0.115, 0.026);
    const exhaustFlameGeo = new THREE.ConeGeometry(0.048, 0.36, 10, 1, true);
    exhaustFlameGeo.rotateX(Math.PI * 0.5);
    exhaustFlameGeo.translate(0, 0, 0.18);
    const driverTorsoGeo = new THREE.CylinderGeometry(0.145, 0.17, 0.28, 12);
    const driverShoulderGeo = new THREE.BoxGeometry(0.38, 0.11, 0.20);
    const driverHansGeo = new THREE.TorusGeometry(0.105, 0.022, 8, 16, Math.PI * 1.45);
    const driverHelmetGeo = new THREE.SphereGeometry(0.120, 18, 14);
    driverHelmetGeo.scale(0.96, 1.05, 1.18);
    const driverVisorGeo = new THREE.SphereGeometry(0.122, 16, 10, -Math.PI * 0.36, Math.PI * 0.72, Math.PI * 0.30, Math.PI * 0.26);
    driverVisorGeo.scale(0.97, 1.05, 1.20);
    const driverStripeGeo = new THREE.BoxGeometry(0.036, 0.145, 0.275);
    const driverUpperArmGeo = new THREE.CylinderGeometry(0.038, 0.032, 0.29, 8);
    const driverForearmGeo = new THREE.CylinderGeometry(0.031, 0.025, 0.29, 8);
    const driverGloveGeo = new THREE.BoxGeometry(0.038, 0.062, 0.056);
    const aiWheelRimGeo = new THREE.TorusGeometry(0.148, 0.017, 8, 18);
    const aiWheelHubGeo = new THREE.CylinderGeometry(0.046, 0.050, 0.032, 12);
    aiWheelHubGeo.rotateX(Math.PI * 0.5);
    const aiWheelSpokeHGeo = new THREE.BoxGeometry(0.282, 0.030, 0.015);
    const aiWheelSpokeVGeo = new THREE.BoxGeometry(0.030, 0.140, 0.015);
    const aiWheelStripeGeo = new THREE.BoxGeometry(0.018, 0.038, 0.038);
    const numberPlateGeo = new THREE.PlaneGeometry(0.56, 0.29);
    const hoodPlateGeo = new THREE.PlaneGeometry(0.46, 0.46);
    const hoodStripeGeo = new THREE.PlaneGeometry(0.24, 0.84);
    const deckStripeGeo = new THREE.PlaneGeometry(0.22, 1.14);

    function createNumberPlateTexture(number, bgHex, accentHex, textHex = '#0f172a') {
        if (!isBrowserDomAvailable()) return null;
        const c = document.createElement('canvas');
        c.width = 512;
        c.height = 256;
        const ctx = c.getContext('2d');
        ctx.fillStyle = bgHex;
        ctx.fillRect(0, 0, 512, 256);
        ctx.fillStyle = accentHex;
        ctx.fillRect(0, 0, 512, 42);
        ctx.strokeStyle = '#0f172a';
        ctx.lineWidth = 10;
        ctx.strokeRect(5, 5, 502, 246);
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 24px system-ui, -apple-system, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('APEX GT3', 256, 22);
        ctx.fillStyle = textHex;
        ctx.font = '900 162px system-ui, -apple-system, sans-serif';
        ctx.fillText(String(number), 256, 152);
        const tex = new THREE.CanvasTexture(c);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = 4;
        return tex;
    }

    function createHoodPlateTexture(number, accentHex) {
        if (!isBrowserDomAvailable()) return null;
        const c = document.createElement('canvas');
        c.width = 256;
        c.height = 256;
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#f8fafc';
        ctx.fillRect(0, 0, 256, 256);
        ctx.fillStyle = accentHex;
        ctx.fillRect(0, 0, 256, 48);
        ctx.strokeStyle = '#111827';
        ctx.lineWidth = 10;
        ctx.strokeRect(5, 5, 246, 246);
        ctx.fillStyle = '#0f172a';
        ctx.font = '900 144px system-ui, -apple-system, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(number), 128, 154);
        const tex = new THREE.CanvasTexture(c);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = 4;
        return tex;
    }

    function createStripeTexture(accentHex, secondaryHex = '#f8fafc') {
        if (!isBrowserDomAvailable()) return null;
        const c = document.createElement('canvas');
        c.width = 128;
        c.height = 256;
        const ctx = c.getContext('2d');
        ctx.fillStyle = secondaryHex;
        ctx.fillRect(0, 0, 128, 256);
        ctx.fillStyle = accentHex;
        ctx.fillRect(16, 0, 96, 256);
        ctx.fillStyle = secondaryHex;
        ctx.fillRect(58, 0, 12, 256);
        const tex = new THREE.CanvasTexture(c);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = 4;
        return tex;
    }

    const matExhaustFlame = new THREE.MeshBasicMaterial({
        color: 0xff8a24,
        transparent: true,
        opacity: 0.0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide
    });
    const matDriverVisor = new THREE.MeshPhysicalMaterial({
        color: 0x0b1220,
        metalness: 0.88,
        roughness: 0.06,
        clearcoat: 1.0,
        clearcoatRoughness: 0.02
    });
    const matDriverSuit = new THREE.MeshStandardMaterial({
        color: 0x161920,
        roughness: 0.84,
        metalness: 0.04
    });

    const BEAM_VERTEX_SHADER = `
        varying vec2 vUv;
        varying vec3 vViewNormal;
        varying vec3 vViewPos;
        void main() {
            vUv = uv;
            vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
            vViewPos = mvPos.xyz;
            vViewNormal = normalize(normalMatrix * normal);
            gl_Position = projectionMatrix * mvPos;
        }
    `;

    const BEAM_FRAGMENT_SHADER = `
        uniform float uOpacity;
        uniform vec3 uColor;
        varying vec2 vUv;
        varying vec3 vViewNormal;
        varying vec3 vViewPos;
        void main() {
            vec3 n = normalize(vViewNormal);
            vec3 vDir = normalize(-vViewPos);
            float edgeFresnel = pow(clamp(dot(n, vDir), 0.0, 1.0), 2.8);
            float distFrac = clamp(1.0 - vUv.y, 0.0, 1.0);
            float axialFade = smoothstep(0.0, 0.16, distFrac) * pow(1.0 - distFrac, 2.0);
            float alpha = uOpacity * edgeFresnel * axialFade;
            if (alpha < 0.002) discard;
            gl_FragColor = vec4(uColor, alpha);
        }
    `;

    // ------------------------------------------------------------------------
    // 2. RIVAL STATE & HIERARCHY INITIALIZATION
    // ------------------------------------------------------------------------
    let headlightsOverride = null;
    let baseModelScene = null;
    let isLoaded = false;

    const racers = RIVAL_CONFIGS.map((cfg, idx) => {
        const root = new THREE.Group();
        root.name = `aiRacer_${cfg.id}`;
        root.rotation.order = 'YXZ';

        const chassis = new THREE.Group();
        chassis.name = `aiChassis_${cfg.id}`;
        root.add(chassis);

        // Grounded AO Contact Shadow anchored on root (never bounces with chassis pitch/roll)
        const aoPlane = new THREE.Mesh(aoGeo, matAoShadow);
        aoPlane.name = `aiShadowAO_${cfg.id}`;
        aoPlane.rotation.x = -Math.PI / 2;
        aoPlane.position.set(0, 0.015, 0);
        aoPlane.renderOrder = 2;
        root.add(aoPlane);

        // Separate wheel pivots (yaw on pivotFL/FR, rolling spin on spin*, calipers stay upright on pivot!)
        const pivotFL = new THREE.Group(); pivotFL.name = 'wheelPivot_FL'; pivotFL.position.set(...VEHICLE_SPECS.pivots.FL);
        const pivotFR = new THREE.Group(); pivotFR.name = 'wheelPivot_FR'; pivotFR.position.set(...VEHICLE_SPECS.pivots.FR);
        const pivotRL = new THREE.Group(); pivotRL.name = 'wheelPivot_RL'; pivotRL.position.set(...VEHICLE_SPECS.pivots.RL);
        const pivotRR = new THREE.Group(); pivotRR.name = 'wheelPivot_RR'; pivotRR.position.set(...VEHICLE_SPECS.pivots.RR);
        root.add(pivotFL, pivotFR, pivotRL, pivotRR);

        const spinFL = new THREE.Group(); spinFL.name = 'wheelSpin_FL'; pivotFL.add(spinFL);
        const spinFR = new THREE.Group(); spinFR.name = 'wheelSpin_FR'; pivotFR.add(spinFR);
        const spinRL = new THREE.Group(); spinRL.name = 'wheelSpin_RL'; pivotRL.add(spinRL);
        const spinRR = new THREE.Group(); spinRR.name = 'wheelSpin_RR'; pivotRR.add(spinRR);

        // Per-rival paint, caliper, headlight & taillight materials
        const fallbackPaint = new THREE.MeshPhysicalMaterial({
            name: `AIPaint_${cfg.id}`,
            color: cfg.color,
            metalness: cfg.color === 0xf1f5f9 ? 0.20 : 0.36,
            roughness: 0.15,
            clearcoat: 1.0,
            clearcoatRoughness: 0.035,
            normalMap: flakeNor,
            normalScale: new THREE.Vector2(0.05, 0.05),
            envMapIntensity: 1.25,
            side: THREE.DoubleSide
        });
        const matPaint = (typeof hooks.createAutomotivePaintMaterial === 'function')
            ? (hooks.createAutomotivePaintMaterial({
                colorHex: cfg.color,
                metalness: cfg.color === 0xf1f5f9 ? 0.20 : 0.36,
                roughness: 0.15,
                clearcoat: 1.0,
                flakeNormalMap: flakeNor
            }) || fallbackPaint)
            : fallbackPaint;

        const matCaliper = new THREE.MeshPhysicalMaterial({
            name: `AICaliper_${cfg.id}`,
            color: cfg.accentColor || 0xdc2626,
            metalness: 0.42,
            roughness: 0.22,
            clearcoat: 0.85
        });

        const matHeadlight = new THREE.MeshStandardMaterial({
            name: `AIHeadlight_${cfg.id}`,
            color: 0xffffff,
            emissive: 0xfff8e7,
            emissiveIntensity: 0.75,
            roughness: 0.12
        });

        const matTaillight = new THREE.MeshStandardMaterial({
            name: `AITaillight_${cfg.id}`,
            color: 0xb91c1c,
            emissive: 0xff0c0c,
            emissiveIntensity: 1.2,
            roughness: 0.12
        });

        // Authentic FIA GT3 driver personality profile sourced from RIVAL_CONFIGS (zero rubber-banding!)
        const persona = cfg.persona || { wetSkill: 0.95, consistency: 0.97, brakeConf: 1.0, draftGain: 1.0, defendTendency: 0.6, helmetColor: 0xf8fafc, helmetStripe: 0xdc2626 };

        // Per-rival glowing carbon-ceramic brake rotor material (heats orange-red under heavy Turn 1 braking!)
        const matRotor = (typeof hooks.createBrakeRotorMaterial === 'function')
            ? (hooks.createBrakeRotorMaterial({
                map: rotorDiff,
                normalMap: rotorNor,
                roughnessMap: rotorRough
            }) || fallbackSharedRotor.clone())
            : fallbackSharedRotor.clone();

        const matRainLed = new THREE.MeshStandardMaterial({
            name: `AIRainLed_${cfg.id}`,
            color: 0x450a0a,
            emissive: 0xff1a1a,
            emissiveIntensity: 0.0,
            roughness: 0.2
        });

        const matFlame = matExhaustFlame.clone();
        const matAccent = new THREE.MeshPhysicalMaterial({
            color: cfg.accentColor || 0xdc2626,
            metalness: 0.30,
            roughness: 0.22,
            clearcoat: 0.90
        });
        const matHelmet = new THREE.MeshPhysicalMaterial({
            color: persona.helmetColor,
            metalness: 0.32,
            roughness: 0.14,
            clearcoat: 1.0,
            clearcoatRoughness: 0.03
        });
        const matHelmetStripe = new THREE.MeshStandardMaterial({
            color: persona.helmetStripe,
            roughness: 0.22,
            metalness: 0.20
        });

        // A) GT3 Carbon Swan-Neck Rear Wing (raycast-fitted to decklid X=+-0.44, Z=1.94, Y=0.93..1.19!)
        const wingGroup = new THREE.Group();
        wingGroup.name = `aiRearWing_${cfg.id}`;
        const wingBlade = new THREE.Mesh(wingBladeGeo, matSharedCarbonTrim);
        wingBlade.position.set(0, 1.19, 2.02);
        wingBlade.rotation.x = 0.14;
        wingBlade.castShadow = true;
        const pylonL = new THREE.Mesh(wingPylonGeo, matSharedCarbonTrim);
        pylonL.position.set(-0.44, 1.055, 1.95);
        pylonL.rotation.x = 0.22;
        const pylonR = new THREE.Mesh(wingPylonGeo, matSharedCarbonTrim);
        pylonR.position.set(0.44, 1.055, 1.95);
        pylonR.rotation.x = 0.22;
        const endL = new THREE.Mesh(wingEndplateGeo, matAccent);
        endL.position.set(-0.875, 1.16, 2.02);
        const endR = new THREE.Mesh(wingEndplateGeo, matAccent);
        endR.position.set(0.875, 1.16, 2.02);
        wingGroup.add(wingBlade, pylonL, pylonR, endL, endR);
        chassis.add(wingGroup);

        // B) Seated Helmeted GT3 Driver inside Open Cockpit (height matched 1:1 to player helmet!)
        const driverGroup = new THREE.Group();
        driverGroup.name = `aiDriver_${cfg.id}`;
        driverGroup.position.set(-0.346, 0.065, 0.145);
        const torsoMesh = new THREE.Mesh(driverTorsoGeo, matDriverSuit);
        torsoMesh.position.set(0, 0.72, 0.05);
        torsoMesh.rotation.x = -0.18;
        const shouldersMesh = new THREE.Mesh(driverShoulderGeo, matDriverSuit);
        shouldersMesh.position.set(0, 0.81, 0.04);
        const hansMesh = new THREE.Mesh(driverHansGeo, matSharedCarbonTrim);
        hansMesh.position.set(0, 0.86, 0.03);
        hansMesh.rotation.x = Math.PI * 0.45;
        hansMesh.rotation.z = Math.PI * 0.775;
        const headPivot = new THREE.Group();
        headPivot.position.set(0, 0.975, 0.01);
        const helmetMesh = new THREE.Mesh(driverHelmetGeo, matHelmet);
        helmetMesh.castShadow = true;
        const visorMesh = new THREE.Mesh(driverVisorGeo, matDriverVisor);
        // SphereGeometry phi=0 points +X; rotate +PI/2 around Y so visor faces forward (-Z)!
        visorMesh.rotation.set(0, Math.PI * 0.5, 0);
        const stripeMesh = new THREE.Mesh(driverStripeGeo, matHelmetStripe);
        stripeMesh.position.set(0, 0.068, 0.005);
        headPivot.add(helmetMesh, visorMesh, stripeMesh);

        // GT3 Steering Wheel & Articulated Matte-Nomex Driver Arms/Gloves (matched to VEHICLE_SPECS.steeringWheelPos!)
        const wheelCenterX = 0.0;
        const wheelCenterY = VEHICLE_SPECS.steeringWheelPos[1] - 0.065; // 0.7339
        const wheelCenterZ = VEHICLE_SPECS.steeringWheelPos[2] - 0.145; // -0.4907
        const wheelTiltX = 0.28;
        const aiWheelPivot = new THREE.Group();
        aiWheelPivot.name = `aiWheelPivot_${cfg.id}`;
        aiWheelPivot.position.set(wheelCenterX, wheelCenterY, wheelCenterZ);
        aiWheelPivot.rotation.x = wheelTiltX;

        const aiWheelSpin = new THREE.Group();
        const wheelRim = new THREE.Mesh(aiWheelRimGeo, matDriverSuit);
        const wheelHub = new THREE.Mesh(aiWheelHubGeo, matSharedCarbonTrim);
        const wheelSpokeH = new THREE.Mesh(aiWheelSpokeHGeo, matSharedCarbonTrim);
        const wheelSpokeV = new THREE.Mesh(aiWheelSpokeVGeo, matSharedCarbonTrim);
        wheelSpokeV.position.set(0, -0.072, 0);
        const wheelTopStripe = new THREE.Mesh(aiWheelStripeGeo, matAccent);
        wheelTopStripe.position.set(0, 0.148, 0);
        const gloveL = new THREE.Mesh(driverGloveGeo, matAccent);
        gloveL.position.set(-0.146, 0.0, 0.004);
        const gloveR = new THREE.Mesh(driverGloveGeo, matAccent);
        gloveR.position.set(0.146, 0.0, 0.004);
        aiWheelSpin.add(wheelRim, wheelHub, wheelSpokeH, wheelSpokeV, wheelTopStripe, gloveL, gloveR);
        aiWheelPivot.add(aiWheelSpin);

        const armUpperL = new THREE.Mesh(driverUpperArmGeo, matDriverSuit);
        const armUpperR = new THREE.Mesh(driverUpperArmGeo, matDriverSuit);
        const armForeL = new THREE.Mesh(driverForearmGeo, matDriverSuit);
        const armForeR = new THREE.Mesh(driverForearmGeo, matDriverSuit);
        driverGroup.add(torsoMesh, shouldersMesh, hansMesh, headPivot, aiWheelPivot, armUpperL, armUpperR, armForeL, armForeR);
        chassis.add(driverGroup);

        // C) Crisp Racing Livery Stripes & Number Plates (#16, #7, #88, #23) raycast-fitted to body shell!
        const sideTex = createNumberPlateTexture(cfg.number, '#f8fafc', toHexString(cfg.accentColor || 0xdc2626), '#0f172a');
        const hoodTex = createHoodPlateTexture(cfg.number, toHexString(cfg.accentColor || 0xdc2626));
        const stripeTex = createStripeTexture(toHexString(cfg.accentColor || 0xdc2626), '#f8fafc');
        if (sideTex && hoodTex && stripeTex) {
            const matSidePlate = new THREE.MeshStandardMaterial({
                map: sideTex,
                roughness: 0.32,
                metalness: 0.10,
                polygonOffset: true,
                polygonOffsetFactor: -3,
                polygonOffsetUnits: -3
            });
            const plateL = new THREE.Mesh(numberPlateGeo, matSidePlate);
            plateL.position.set(-0.958, 0.612, 0.02);
            plateL.rotation.y = -Math.PI * 0.5;
            const plateR = new THREE.Mesh(numberPlateGeo, matSidePlate);
            plateR.position.set(0.958, 0.612, 0.02);
            plateR.rotation.y = Math.PI * 0.5;
            chassis.add(plateL, plateR);

            const matHoodPlate = new THREE.MeshStandardMaterial({
                map: hoodTex,
                roughness: 0.28,
                metalness: 0.12,
                polygonOffset: true,
                polygonOffsetFactor: -3,
                polygonOffsetUnits: -3
            });
            const hoodPlate = new THREE.Mesh(hoodPlateGeo, matHoodPlate);
            hoodPlate.position.set(0, 0.778, -1.56);
            hoodPlate.rotation.x = -Math.PI * 0.5 - 0.25;
            chassis.add(hoodPlate);

            const matStripe = new THREE.MeshStandardMaterial({
                map: stripeTex,
                roughness: 0.26,
                metalness: 0.18,
                polygonOffset: true,
                polygonOffsetFactor: -2,
                polygonOffsetUnits: -2
            });
            const hoodStripe = new THREE.Mesh(hoodStripeGeo, matStripe);
            hoodStripe.position.set(0, 0.720, -1.78);
            hoodStripe.rotation.x = -Math.PI * 0.5 - 0.28;
            const deckStripe = new THREE.Mesh(deckStripeGeo, matStripe);
            deckStripe.position.set(0, 1.008, 1.24);
            deckStripe.rotation.x = -Math.PI * 0.5 + 0.045;
            chassis.add(hoodStripe, deckStripe);
        }

        // D) Pulsing Center Rear FIA Rain LED Strip (flush outside diffuser above central triple-exit exhaust)
        const rainLedMesh = new THREE.Mesh(rainLedGeo, matRainLed);
        rainLedMesh.name = `aiRainLed_${cfg.id}`;
        rainLedMesh.position.set(0, 0.455, 2.268);
        chassis.add(rainLedMesh);

        // E) Exhaust Shift/Downshift Backfire Flame Cones
        const flameGroup = new THREE.Group();
        flameGroup.name = `aiExhaustFlames_${cfg.id}`;
        flameGroup.position.set(0, 0.32, 2.265);
        for (const tx of [-0.082, 0.0, 0.082]) {
            const fm = new THREE.Mesh(exhaustFlameGeo, matFlame);
            fm.position.set(tx, 0, 0);
            flameGroup.add(fm);
        }
        flameGroup.visible = false;
        chassis.add(flameGroup);

        // Lightweight volumetric soft-edge Fresnel headlight beam cones + 1 non-shadow SpotLight per rival
        const matBeam = new THREE.ShaderMaterial({
            name: `AIHeadlightBeam_${cfg.id}`,
            uniforms: {
                uOpacity: { value: 0.0 },
                uColor: { value: new THREE.Color(0xfff5d9) }
            },
            vertexShader: BEAM_VERTEX_SHADER,
            fragmentShader: BEAM_FRAGMENT_SHADER,
            transparent: true,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
            fog: false,
            side: THREE.FrontSide
        });
        matBeam.opacity = 0.0;
        const beamL = new THREE.Mesh(beamConeGeo, matBeam);
        beamL.position.set(-0.68, 0.56, -1.96);
        beamL.visible = false;
        const beamR = new THREE.Mesh(beamConeGeo, matBeam);
        beamR.position.set(0.68, 0.56, -1.96);
        beamR.visible = false;

        const headlightSpot = new THREE.SpotLight(0xfff5e0, 0, 56, Math.PI * 0.24, 0.60, 1.5);
        headlightSpot.castShadow = false;
        headlightSpot.visible = true; // Keep NUM_SPOT_LIGHTS constant across weather switches (zero shader recompile stall!)
        headlightSpot.position.set(0, 0.62, -1.95);
        headlightSpot.target.position.set(0, 0.0, -22.0);
        chassis.add(beamL, beamR, headlightSpot, headlightSpot.target);

        aiGroup.add(root);

        const topSpeed = typeof cfg.topSpeed === 'number'
            ? cfg.topSpeed
            : (78.5 + (cfg.skill || 0.9) * 14.5); // ~90.8..92.4 m/s (~327..333 km/h) competitive GT3 pack!

        const surfInit = queryTrackSurface(cfg.gridSlot.x, cfg.gridSlot.z, {});

        return {
            index: idx,
            id: cfg.id,
            name: cfg.name,
            team: cfg.team || 'GT3 Team',
            number: cfg.number,
            color: cfg.color,
            accentColor: cfg.accentColor || 0xdc2626,
            colorHex: toHexString(cfg.color),
            accentColorHex: toHexString(cfg.accentColor || 0xdc2626),
            skill: cfg.skill,
            aggression: cfg.aggression,
            persona,
            topSpeed,
            preferredOffset: cfg.lineOffset || 0.0,
            gridSlot: cfg.gridSlot,
            radius: CIRCUIT_CONSTANTS.CAR_COLLISION_RADIUS,
            root,
            chassis,
            headPivot,
            aiWheelSpin,
            armRig: {
                wheelCenter: { x: wheelCenterX, y: wheelCenterY, z: wheelCenterZ },
                wheelTiltX,
                upperL: armUpperL,
                upperR: armUpperR,
                foreL: armForeL,
                foreR: armForeR
            },
            flameGroup,
            modelGroup: null,
            pivots: { fl: pivotFL, fr: pivotFR, rl: pivotRL, rr: pivotRR },
            spins: { fl: spinFL, fr: spinFR, rl: spinRL, rr: spinRR },
            materials: {
                paint: matPaint,
                caliper: matCaliper,
                rotor: matRotor,
                rainLed: matRainLed,
                flame: matFlame,
                headlight: matHeadlight,
                taillight: matTaillight,
                beam: matBeam
            },
            beams: [beamL, beamR],
            headlightSpot,

            // Live kinematic & race progression state
            x: cfg.gridSlot.x,
            y: surfInit.groundY,
            z: cfg.gridSlot.z,
            yaw: cfg.gridSlot.yaw || 0.0,
            vx: 0.0,
            vz: 0.0,
            speed: 0.0,
            speedMs: 0.0,
            speedKmh: 0,
            gear: 1,
            rpm: VEHICLE_SPECS.idleRpm,
            shiftCooldown: 0.0,
            backfireTimer: 0.0,
            brakeTemp: 0.0,
            tireTemp: 0.55,
            tireWear: 0.0,
            slipAngle: 0.0,
            isSliding: false,
            surfaceType: surfInit.surfaceType || 'asphalt',
            draftFactor: 0.0,
            steerAngle: 0.0,
            wheelRoll: 0.0,
            braking: 0.0,
            throttle: 0.0,
            lateralOffset: surfInit.signedOffset,
            overtakeOffset: 0.0,
            passSide: 0,
            passHoldTimer: 0.0,
            defendSide: 0,
            defendTimer: 0.0,
            defendCooldown: 0.0,
            arcDist: surfInit.arcDist,
            frameStartArcDist: surfInit.arcDist,
            lap: 1,
            hasStartedLap1: false,
            sectorMask: 0,
            currentSector: 1,
            totalProgress: surfInit.arcDist - TRACK_LENGTH,
            lapStartMs: 0,
            lapTimeMs: 0,
            lastLapMs: null,
            bestLapMs: null,
            finished: false,
            finishTimeMs: null,
            launchReactionTimer: 0.08 + (1.0 - cfg.skill) * 1.4,
            suspPitch: 0.0,
            suspRoll: 0.0,
            roadPitch: 0.0,
            roadRoll: 0.0,
            posScratch: { x: cfg.gridSlot.x, y: surfInit.groundY, z: cfg.gridSlot.z },
            surfScratch: { ...surfInit }
        };
    });

    // Zero-GC dynamic obstacle export pool for physics.js
    let activeRacerCount = racers.length;
    let aiShadowsEnabled = true;
    let ecoModeActive = false;

    const _obstaclePool = racers.map((r) => ({
        id: r.id,
        x: r.x,
        z: r.z,
        vx: 0,
        vz: 0,
        radius: r.radius
    }));
    const _activeObstacles = [];

    function syncObstaclePool() {
        _activeObstacles.length = 0;
        for (let i = 0; i < activeRacerCount; i++) {
            const r = racers[i];
            const obs = _obstaclePool[i];
            obs.x = r.x;
            obs.z = r.z;
            obs.vx = r.vx;
            obs.vz = r.vz;
            obs.radius = r.radius;
            _activeObstacles.push(obs);
        }
        return _activeObstacles;
    }

    function setActiveCount(count) {
        const next = Math.max(0, Math.min(racers.length, Math.round(typeof count === 'number' ? count : racers.length)));
        activeRacerCount = next;
        for (let i = 0; i < racers.length; i++) {
            racers[i].root.visible = (i < activeRacerCount);
        }
    }

    function setQuality(cfg) {
        if (!cfg || typeof cfg !== 'object') return;
        if (typeof cfg.aiCount === 'number') {
            setActiveCount(cfg.aiCount);
        }
        if (typeof cfg.cpuMode === 'string') {
            ecoModeActive = (cfg.cpuMode === 'eco');
        }
        if (typeof cfg.shadows === 'boolean' || typeof cfg.shadowSize === 'number') {
            aiShadowsEnabled = typeof cfg.shadowSize === 'number' ? (cfg.shadowSize > 0) : Boolean(cfg.shadows);
            if (!aiShadowsEnabled) {
                for (let i = 0; i < racers.length; i++) {
                    if (racers[i].bodyMesh) racers[i].bodyMesh.castShadow = false;
                }
            }
        }
    }

    // ------------------------------------------------------------------------
    // 3. GLTF LOADING, CLONING & WHEEL/CALIPER RIGGING
    // ------------------------------------------------------------------------
    function wireModelToRacer(racer, clonedScene) {
        if (racer.modelGroup && racer.modelGroup.parent) {
            racer.modelGroup.parent.remove(racer.modelGroup);
        }
        clonedScene.name = `aiModel_${racer.id}`;

        racer.bodyMesh = null;
        clonedScene.traverse((node) => {
            if (!node.isMesh) return;
            const n = node.name;
            node.castShadow = (n === 'body') && aiShadowsEnabled;
            node.receiveShadow = true;
            if (n === 'body') {
                node.material = racer.materials.paint;
                racer.bodyMesh = node;
            } else if (n === 'glass') {
                node.material = matSharedGlass;
            } else if (n === 'chrome') {
                node.material = matSharedChrome;
            } else if (n === 'grills') {
                node.material = matSharedCarbonTrim;
            } else if (n === 'interior_dark') {
                node.material = matSharedInterior;
            } else if (n === 'lights' || n === 'leds') {
                node.material = racer.materials.headlight;
            } else if (n === 'lights_red') {
                node.material = racer.materials.taillight;
            } else if (n.startsWith('caliper_')) {
                node.material = racer.materials.caliper;
            } else if (n.startsWith('rotor_')) {
                node.material = racer.materials.rotor;
            } else if (n.startsWith('rim_')) {
                node.material = matSharedRim;
            } else if (n.startsWith('tire_')) {
                node.material = matSharedTire;
            } else {
                node.material = matSharedCarbonTrim;
            }
        });

        racer.modelGroup = clonedScene;
        racer.chassis.add(clonedScene);
        racer.root.updateMatrixWorld(true);

        // Re-align wheel pivots precisely to GLB wheel node local positions if present
        const corners = [
            ['wheel_fl', racer.pivots.fl, racer.spins.fl],
            ['wheel_fr', racer.pivots.fr, racer.spins.fr],
            ['wheel_rl', racer.pivots.rl, racer.spins.rl],
            ['wheel_rr', racer.pivots.rr, racer.spins.rr]
        ];

        for (const [wheelName, pivotGroup, spinGroup] of corners) {
            // Reset children cleanly if reloaded
            while (spinGroup.children.length > 0) spinGroup.remove(spinGroup.children[0]);
            for (const c of [...pivotGroup.children]) {
                if (c !== spinGroup) pivotGroup.remove(c);
            }

            const wheelNode = clonedScene.getObjectByName(wheelName);
            if (!wheelNode) continue;

            pivotGroup.position.copy(wheelNode.position);
            pivotGroup.updateMatrixWorld(true);
            spinGroup.position.set(0, 0, 0);

            const children = [...wheelNode.children];
            for (const child of children) {
                if (child.name.startsWith('caliper_')) {
                    pivotGroup.attach(child);
                } else {
                    spinGroup.attach(child);
                }
            }
            if (wheelNode.parent) wheelNode.parent.remove(wheelNode);
        }

        // Merge static chassis sub-meshes sharing identical materials per AI rival (slashes AI draw calls ~50%!)
        try {
            clonedScene.updateMatrixWorld(true);
            const invRoot = new THREE.Matrix4().copy(clonedScene.matrixWorld).invert();
            const buckets = new Map();
            clonedScene.traverse((node) => {
                if (!node.isMesh || !node.geometry || Array.isArray(node.material)) return;
                if (node === racer.bodyMesh) return;
                const key = node.material.uuid;
                if (!buckets.has(key)) buckets.set(key, { mat: node.material, nodes: [] });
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
                    const m = new THREE.Mesh(merged, b.mat);
                    m.name = `aiMerged_${racer.id}_${b.mat.name || 'mat'}`;
                    m.castShadow = false;
                    m.receiveShadow = true;
                    clonedScene.add(m);
                    for (const n of b.nodes) {
                        if (n.parent) n.parent.remove(n);
                    }
                }
            }
        } catch {
            // Preserve original child hierarchy on fallback
        }
        racer.root.visible = (racer.index < activeRacerCount);
    }

    /**
     * Loads `ferrari_ai_base.glb` once and instantiates 4 painted/rigged GT3 rivals.
     * Supports URL string (default `'assets/models/ferrari_ai_base.glb'`) or ArrayBuffer/TypedArray for Node tests.
     *
     * @param {string|ArrayBuffer|ArrayBufferView} [source='assets/models/ferrari_ai_base.glb']
     */
    async function loadAll(source = 'assets/models/ferrari_ai_base.glb') {
        const loader = createSharedGLTFLoader();
        const gltf = await loadGltfSource(loader, source);

        baseModelScene = gltf.scene;
        for (let i = 0; i < racers.length; i++) {
            const cloned = cloneHierarchy(baseModelScene);
            wireModelToRacer(racers[i], cloned);
        }
        isLoaded = true;
        resetGrid();
        return gltf;
    }

    // ------------------------------------------------------------------------
    // 4. HEADLIGHT & RACE STATE MACHINE
    // ------------------------------------------------------------------------
    let racePhase = RACE_PHASES.FREE_ROAM;
    let countdownElapsed = 0.0;
    let countdownRedLights = 0;
    let countdownHoldDuration = 1.05;
    let raceTimeMs = 0.0;
    let visualClockSec = 0.0;
    let raceActive = false;
    let isInternalBusSync = false;
    let seqSteppedExternally = false;
    let seqSteppedInUpdate = false;

    const playerTracker = {
        lap: 1,
        hasStartedLap1: false,
        sectorMask: 0,
        currentSector: 1,
        arcDist: TRACK_LENGTH - CIRCUIT_CONSTANTS.PLAYER_SPAWN.z,
        totalProgress: -CIRCUIT_CONSTANTS.PLAYER_SPAWN.z,
        lapStartMs: 0,
        lapTimeMs: 0,
        lastLapMs: null,
        bestLapMs: null,
        finished: false,
        finishTimeMs: null
    };

    function resetPlayerTracker(spawnX = CIRCUIT_CONSTANTS.PLAYER_SPAWN.x, spawnZ = CIRCUIT_CONSTANTS.PLAYER_SPAWN.z) {
        const surf = queryTrackSurface(spawnX, spawnZ, {});
        const behindStart = surf.arcDist > TRACK_LENGTH * 0.75;
        playerTracker.lap = 1;
        playerTracker.hasStartedLap1 = !behindStart;
        playerTracker.sectorMask = 0;
        playerTracker.currentSector = 1;
        playerTracker.arcDist = surf.arcDist;
        playerTracker.totalProgress = behindStart ? (surf.arcDist - TRACK_LENGTH) : surf.arcDist;
        playerTracker.lapStartMs = 0;
        playerTracker.lapTimeMs = 0;
        playerTracker.lastLapMs = null;
        playerTracker.bestLapMs = null;
        playerTracker.finished = false;
        playerTracker.finishTimeMs = null;
    }

    function setHeadlights(on) {
        headlightsOverride = (typeof on === 'boolean') ? on : null;
    }

    function getEffectiveHeadlightsOn(weatherKey) {
        if (headlightsOverride !== null) return headlightsOverride;
        const busState = bus.getState ? bus.getState() : null;
        if (busState && typeof busState.headlightsOn === 'boolean' && busState.weather === weatherKey) {
            const preset = WEATHER_PRESETS[weatherKey];
            if (preset && preset.headlightsOn) return true;
            return busState.headlightsOn;
        }
        const preset = WEATHER_PRESETS[weatherKey];
        return Boolean(preset && preset.headlightsOn);
    }

    function applyRacerLightsVisuals(racer, headlightsOn, dt, isWet = false) {
        const isBraking = racer.braking > 0.05;
        const brakeIntensity = clamp(racer.braking, 0.0, 1.0);
        racer.materials.headlight.emissiveIntensity = headlightsOn ? 6.0 : 0.75;
        racer.materials.taillight.emissiveIntensity = isBraking
            ? (3.0 + brakeIntensity * 9.5)
            : (headlightsOn ? 3.2 : 1.0);

        // Per-rival blackbody carbon-ceramic brake rotor glow
        const rotorMat = racer.materials.rotor;
        if (rotorMat) {
            if (rotorMat.userData && rotorMat.userData.uBrakeTemp) {
                rotorMat.userData.uBrakeTemp.value = racer.brakeTemp;
            } else if ('emissiveIntensity' in rotorMat) {
                rotorMat.emissive.setHex(0xff4d0a);
                rotorMat.emissiveIntensity = Math.pow(racer.brakeTemp, 1.35) * 3.6;
            }
        }

        // FIA pulsing central rear rain LED strip in wet weather (visible even in trough, runs in FREE_ROAM & RACING!)
        if (racer.materials.rainLed) {
            if (isWet) {
                const pulse = Math.sin(visualClockSec * 22.0 + racer.index * 1.4) > -0.25 ? 7.8 : 2.2;
                racer.materials.rainLed.emissiveIntensity = pulse;
            } else {
                racer.materials.rainLed.emissiveIntensity = 0.0;
            }
        }

        // Subtle shift/downshift exhaust backfire flames
        if (racer.flameGroup && racer.materials.flame) {
            const active = racer.backfireTimer > 0.005;
            racer.flameGroup.visible = active;
            if (active) {
                const flicker = 0.75 + Math.random() * 0.55;
                const sc = clamp(racer.backfireTimer / 0.12, 0.35, 1.15) * flicker;
                racer.flameGroup.scale.set(0.85, 0.85, sc);
                racer.materials.flame.opacity = clamp(sc * 0.85, 0.0, 0.92);
            } else {
                racer.materials.flame.opacity = 0.0;
            }
        }

        // Seated driver helmet turns into corners + steering wheel & articulated arms track 9-and-3 rim!
        if (racer.headPivot) {
            racer.headPivot.rotation.y = clamp(racer.steerAngle * 0.75, -0.34, 0.34);
        }
        if (racer.aiWheelSpin && racer.armRig) {
            const wAngle = clamp(racer.steerAngle * VEHICLE_SPECS.visualSteerScale, -0.82, 0.82);
            racer.aiWheelSpin.rotation.z = wAngle;
            const rig = racer.armRig;
            const cosW = Math.cos(wAngle);
            const sinW = Math.sin(wAngle);
            const cosT = Math.cos(rig.wheelTiltX);
            const sinT = Math.sin(rig.wheelTiltX);
            const wc = rig.wheelCenter;

            // Compute left/right grip positions in driverGroup local space (pure trig, zero GC!)
            for (let side = 0; side < 2; side++) {
                const sgn = side === 0 ? -1.0 : 1.0;
                const shX = sgn * 0.165; const shY = 0.79; const shZ = 0.04;
                const elX = sgn * 0.215; const elY = 0.675; const elZ = -0.215;
                const rx = sgn * 0.146;
                const gxLocal = rx * cosW;
                const gyLocal = rx * sinW;
                const gx = wc.x + gxLocal;
                const gy = wc.y + gyLocal * cosT;
                const gz = wc.z + gyLocal * sinT;

                const upper = side === 0 ? rig.upperL : rig.upperR;
                const fore = side === 0 ? rig.foreL : rig.foreR;

                _armDir.set(elX - shX, elY - shY, elZ - shZ);
                const uLen = _armDir.length();
                if (uLen > 1e-4) {
                    _armDir.divideScalar(uLen);
                    upper.position.set((shX + elX) * 0.5, (shY + elY) * 0.5, (shZ + elZ) * 0.5);
                    upper.scale.set(1, uLen / 0.29, 1);
                    upper.quaternion.setFromUnitVectors(_armUpAxis, _armDir);
                }
                _armDir.set(gx - elX, gy - elY, gz - elZ);
                const fLen = _armDir.length();
                if (fLen > 1e-4) {
                    _armDir.divideScalar(fLen);
                    fore.position.set((elX + gx) * 0.5, (elY + gy) * 0.5, (elZ + gz) * 0.5);
                    fore.scale.set(1, fLen / 0.29, 1);
                    fore.quaternion.setFromUnitVectors(_armUpAxis, _armDir);
                }
            }
        }

        const targetBeamOpacity = headlightsOn ? 0.22 : 0.0;
        const nextOpacity = racer.materials.beam.uniforms.uOpacity.value +
            (targetBeamOpacity - racer.materials.beam.uniforms.uOpacity.value) * expAlpha(10.0, dt || 0.016);
        racer.materials.beam.uniforms.uOpacity.value = nextOpacity;
        racer.materials.beam.opacity = nextOpacity;
        const showBeams = nextOpacity > 0.005;
        racer.beams[0].visible = showBeams;
        racer.beams[1].visible = showBeams;
        const useSpot = headlightsOn && !ecoModeActive;
        racer.headlightSpot.intensity = useSpot ? 26.0 : 0.0;
    }

    function emitPhaseChange(nextPhase, extra = {}) {
        const payload = { phase: nextPhase, racePhase: nextPhase, ...extra };
        if (bus) {
            if (typeof bus.setState === 'function') {
                const lower = nextPhase === RACE_PHASES.FREE_ROAM ? 'free_roam' : nextPhase.toLowerCase();
                isInternalBusSync = true;
                try {
                    bus.setState({ racePhase: lower, ...extra.statePatch });
                } finally {
                    isInternalBusSync = false;
                }
            }
            if (typeof bus.emit === 'function') {
                bus.emit(SIM_EVENTS.RACE_STATE_CHANGED, payload);
            }
        }
    }

    function resetGrid() {
        raceTimeMs = 0.0;
        seqSteppedExternally = false;
        seqSteppedInUpdate = false;
        for (let i = 0; i < racers.length; i++) {
            const r = racers[i];
            const slot = r.gridSlot;
            const surf = queryTrackSurface(slot.x, slot.z, r.surfScratch);
            const y = surf.groundY;
            const yaw = typeof slot.yaw === 'number'
                ? slot.yaw
                : Math.atan2(-surf.tangent.x, -surf.tangent.z);

            r.x = slot.x;
            r.y = y;
            r.z = slot.z;
            r.yaw = yaw;
            r.vx = 0.0;
            r.vz = 0.0;
            r.speed = 0.0;
            r.speedMs = 0.0;
            r.speedKmh = 0;
            r.gear = 1;
            r.rpm = VEHICLE_SPECS.idleRpm;
            r.shiftCooldown = 0.0;
            r.backfireTimer = 0.0;
            r.brakeTemp = 0.0;
            r.tireTemp = 0.55;
            r.tireWear = 0.0;
            r.slipAngle = 0.0;
            r.isSliding = false;
            r.surfaceType = surf.surfaceType || 'asphalt';
            r.draftFactor = 0.0;
            r.steerAngle = 0.0;
            r.wheelRoll = 0.0;
            r.braking = 0.65;
            r.throttle = 0.0;
            r.lateralOffset = surf.signedOffset;
            r.overtakeOffset = 0.0;
            r.passSide = 0;
            r.passHoldTimer = 0.0;
            r.defendSide = 0;
            r.defendTimer = 0.0;
            r.defendCooldown = 0.0;
            r.arcDist = surf.arcDist;
            r.frameStartArcDist = surf.arcDist;
            r.lap = 1;
            r.hasStartedLap1 = surf.arcDist <= TRACK_LENGTH * 0.75;
            r.sectorMask = 0;
            r.currentSector = 1;
            r.totalProgress = r.hasStartedLap1 ? surf.arcDist : (surf.arcDist - TRACK_LENGTH);
            r.lapStartMs = 0;
            r.lapTimeMs = 0;
            r.lastLapMs = null;
            r.bestLapMs = null;
            r.finished = false;
            r.finishTimeMs = null;
            r.launchReactionTimer = 0.06 + (1.0 - r.skill) * 1.15;
            r.suspPitch = 0.0;
            r.suspRoll = 0.0;
            r.roadPitch = 0.0;
            r.roadRoll = 0.0;

            r.root.position.set(r.x, r.y, r.z);
            r.root.rotation.set(0, r.yaw, 0);
            r.chassis.rotation.set(0, 0, 0);
            r.pivots.fl.rotation.y = 0;
            r.pivots.fr.rotation.y = 0;
            r.spins.fl.rotation.x = 0;
            r.spins.fr.rotation.x = 0;
            r.spins.rl.rotation.x = 0;
            r.spins.rr.rotation.x = 0;
        }
        resetPlayerTracker();
        syncObstaclePool();
    }

    function startRace(options = {}) {
        resetGrid();
        racePhase = RACE_PHASES.COUNTDOWN;
        countdownElapsed = 0.0;
        countdownRedLights = 0;
        countdownHoldDuration = typeof options.holdDelaySec === 'number'
            ? clamp(options.holdDelaySec, 0.2, 2.5)
            : (0.65 + Math.random() * 0.95);
        raceActive = true;
        env?.setStartLights?.(0, false);
        emitPhaseChange(RACE_PHASES.COUNTDOWN, {
            redCount: 0,
            lightsOut: false,
            statePatch: { countdownValue: 5, currentLap: 1, lapTimeMs: 0, bestLapMs: null, lastLapMs: null }
        });
    }

    function startFreeRoam() {
        racePhase = RACE_PHASES.FREE_ROAM;
        countdownElapsed = 0.0;
        countdownRedLights = 0;
        raceActive = false;
        seqSteppedExternally = false;
        seqSteppedInUpdate = false;
        for (let i = 0; i < racers.length; i++) {
            racers[i].finished = false;
            racers[i].finishTimeMs = null;
            racers[i].launchReactionTimer = 0;
        }
        env?.setStartLights?.(0, true);
        emitPhaseChange(RACE_PHASES.FREE_ROAM, {
            redCount: 0,
            lightsOut: true,
            statePatch: { countdownValue: 0 }
        });
    }

    function completePlayerLapCrossing() {
        if (racePhase !== RACE_PHASES.RACING || playerTracker.finished) return;

        if (!playerTracker.hasStartedLap1) {
            playerTracker.hasStartedLap1 = true;
            playerTracker.lap = 1;
            playerTracker.lapStartMs = raceTimeMs;
            playerTracker.lapTimeMs = 0;
            playerTracker.sectorMask = 0;
            playerTracker.currentSector = 1;
            return;
        }

        const lapDur = Math.max(0, raceTimeMs - playerTracker.lapStartMs);
        playerTracker.lastLapMs = lapDur;
        if (playerTracker.bestLapMs === null || lapDur < playerTracker.bestLapMs) {
            playerTracker.bestLapMs = lapDur;
        }

        const completedLap = playerTracker.lap;
        if (bus && typeof bus.emit === 'function') {
            bus.emit(SIM_EVENTS.LAP_CROSSED, {
                racerId: 'player',
                lap: completedLap,
                lapTimeMs: lapDur,
                bestLapMs: playerTracker.bestLapMs
            });
        }

        if (completedLap >= CIRCUIT_CONSTANTS.TOTAL_LAPS) {
            playerTracker.finished = true;
            playerTracker.finishTimeMs = raceTimeMs;
            playerTracker.totalProgress = Math.max(playerTracker.totalProgress, CIRCUIT_CONSTANTS.TOTAL_LAPS * TRACK_LENGTH);
            racePhase = RACE_PHASES.FINISHED;
            raceActive = false;
            const rows = getStandingRows(playerTracker.totalProgress, playerTracker.lap, 'Player');
            if (bus && typeof bus.emit === 'function') {
                bus.emit(SIM_EVENTS.RACE_FINISHED, {
                    finishTimeMs: raceTimeMs,
                    bestLapMs: playerTracker.bestLapMs,
                    standings: rows
                });
            }
            emitPhaseChange(RACE_PHASES.FINISHED, {
                standings: rows,
                statePatch: {
                    currentLap: CIRCUIT_CONSTANTS.TOTAL_LAPS,
                    lastLapMs: playerTracker.lastLapMs,
                    bestLapMs: playerTracker.bestLapMs
                }
            });
        } else {
            playerTracker.lap += 1;
            playerTracker.lapStartMs = raceTimeMs;
            playerTracker.lapTimeMs = 0;
            playerTracker.sectorMask = 0;
            playerTracker.currentSector = 1;
            if (bus && typeof bus.setState === 'function') {
                bus.setState({
                    currentLap: playerTracker.lap,
                    lastLapMs: playerTracker.lastLapMs,
                    bestLapMs: playerTracker.bestLapMs
                });
            }
        }
    }

    function advanceRaceSequenceInternal(safeDt, playerCrossedStart, advanceClock = true) {
        if (racePhase === RACE_PHASES.COUNTDOWN) {
            if (advanceClock) countdownElapsed += safeDt;
            const lightStepSec = 0.78;
            const targetRed = Math.min(5, Math.floor(countdownElapsed / lightStepSec) + 1);

            if (targetRed !== countdownRedLights && countdownElapsed < 5 * lightStepSec + countdownHoldDuration) {
                countdownRedLights = targetRed;
                env?.setStartLights?.(countdownRedLights, false);
                const payload = {
                    redCount: countdownRedLights,
                    lightsOut: false,
                    countdownValue: 6 - countdownRedLights,
                    phase: RACE_PHASES.COUNTDOWN
                };
                if (bus && typeof bus.setState === 'function') {
                    isInternalBusSync = true;
                    try {
                        bus.setState({ countdownValue: payload.countdownValue });
                    } finally {
                        isInternalBusSync = false;
                    }
                }
                if (bus && typeof bus.emit === 'function') {
                    bus.emit(SIM_EVENTS.RACE_COUNTDOWN, payload);
                }
                emitPhaseChange(RACE_PHASES.COUNTDOWN, payload);
            }

            if (countdownElapsed >= 5 * lightStepSec + countdownHoldDuration) {
                // LIGHTS OUT!
                countdownRedLights = 0;
                racePhase = RACE_PHASES.RACING;
                raceTimeMs = 0.0;
                for (let i = 0; i < racers.length; i++) {
                    racers[i].braking = 0.0;
                    racers[i].lapStartMs = 0;
                }
                playerTracker.lapStartMs = 0;
                env?.setStartLights?.(0, true);
                if (bus && typeof bus.emit === 'function') {
                    bus.emit(SIM_EVENTS.RACE_COUNTDOWN, { redCount: 0, lightsOut: true, countdownValue: 0, phase: RACE_PHASES.RACING });
                    bus.emit(SIM_EVENTS.RACE_START, { phase: RACE_PHASES.RACING });
                }
                emitPhaseChange(RACE_PHASES.RACING, {
                    redCount: 0,
                    lightsOut: true,
                    statePatch: { countdownValue: 0, currentLap: 1 }
                });
            }
        } else if (racePhase === RACE_PHASES.RACING) {
            if (advanceClock) raceTimeMs += safeDt * 1000.0;
            if (playerTracker.hasStartedLap1 && !playerTracker.finished) {
                playerTracker.lapTimeMs = Math.max(0, raceTimeMs - playerTracker.lapStartMs);
            }
            if (playerCrossedStart) {
                completePlayerLapCrossing();
            }
        }

        return {
            phase: racePhase,
            redCount: countdownRedLights,
            lightsOut: racePhase !== RACE_PHASES.COUNTDOWN,
            raceTimeMs
        };
    }

    /**
     * Advances F1 5-light start countdown and player lap progression.
     *
     * @param {number} dt
     * @param {boolean} [playerCrossedStart=false]
     */
    function stepRaceSequence(dt, playerCrossedStart = false) {
        const safeDt = clamp(dt || 0.0, 0.0, 0.1);
        let advanceClock = true;
        if (seqSteppedInUpdate) {
            seqSteppedInUpdate = false;
            advanceClock = false;
        }
        seqSteppedExternally = true;
        return advanceRaceSequenceInternal(safeDt, playerCrossedStart, advanceClock);
    }

    // ------------------------------------------------------------------------
    // 5. SECTOR / LAP TRACKING HELPERS
    // ------------------------------------------------------------------------
    const s2Arc = SECTOR_GATES[1].arcDist;
    const s3Arc = SECTOR_GATES[2].arcDist;

    function updateEntityLapProgress(tracker, prevArc, newArc, isPlayer) {
        if (tracker.finished) return;

        // Detect sector gates S2 & S3 along forward travel
        if (prevArc < s2Arc && newArc >= s2Arc && (newArc - prevArc) < HALF_TRACK_LEN) {
            tracker.sectorMask |= 2;
            tracker.currentSector = 2;
            if (isPlayer && bus && typeof bus.emit === 'function') {
                bus.emit(SIM_EVENTS.SECTOR_CROSSED, { sector: 2, timeMs: raceTimeMs - tracker.lapStartMs });
            }
        }
        if (prevArc < s3Arc && newArc >= s3Arc && (newArc - prevArc) < HALF_TRACK_LEN) {
            tracker.sectorMask |= 4;
            tracker.currentSector = 3;
            if (isPlayer && bus && typeof bus.emit === 'function') {
                bus.emit(SIM_EVENTS.SECTOR_CROSSED, { sector: 3, timeMs: raceTimeMs - tracker.lapStartMs });
            }
        }

        // Detect forward crossing of Start/Finish line (arcDist wraps from high -> low)
        const crossedStartForward = (prevArc > TRACK_LENGTH * 0.75) && (newArc < TRACK_LENGTH * 0.25);

        if (!tracker.hasStartedLap1) {
            if (crossedStartForward || newArc < TRACK_LENGTH * 0.35) {
                tracker.hasStartedLap1 = true;
                tracker.lap = 1;
                tracker.lapStartMs = raceTimeMs;
                tracker.lapTimeMs = 0;
                tracker.sectorMask = 0;
                tracker.currentSector = 1;
                if (isPlayer && racePhase === RACE_PHASES.RACING) {
                    tracker.totalProgress = newArc;
                    return;
                }
            }
            tracker.totalProgress = newArc - TRACK_LENGTH;
            return;
        }

        if (crossedStartForward && (tracker.sectorMask & 6) === 6) {
            if (isPlayer && racePhase === RACE_PHASES.RACING) {
                completePlayerLapCrossing();
                tracker.totalProgress = tracker.finished
                    ? CIRCUIT_CONSTANTS.TOTAL_LAPS * TRACK_LENGTH + newArc
                    : (tracker.lap - 1) * TRACK_LENGTH + newArc;
                return;
            }

            const lapDur = Math.max(0, raceTimeMs - tracker.lapStartMs);
            tracker.lastLapMs = lapDur;
            if (tracker.bestLapMs === null || lapDur < tracker.bestLapMs) {
                tracker.bestLapMs = lapDur;
            }
            const completedLap = tracker.lap;

            if (racePhase === RACE_PHASES.RACING && completedLap >= CIRCUIT_CONSTANTS.TOTAL_LAPS) {
                tracker.finished = true;
                tracker.finishTimeMs = raceTimeMs;
                tracker.totalProgress = CIRCUIT_CONSTANTS.TOTAL_LAPS * TRACK_LENGTH + newArc;
            } else {
                tracker.lap += 1;
                tracker.lapStartMs = raceTimeMs;
                tracker.lapTimeMs = 0;
                tracker.sectorMask = 0;
                tracker.currentSector = 1;
                tracker.totalProgress = (tracker.lap - 1) * TRACK_LENGTH + newArc;
            }
        } else {
            tracker.totalProgress = (tracker.lap - 1) * TRACK_LENGTH + newArc;
        }
    }

    // ------------------------------------------------------------------------
    // 6. AI RACING LINE, SLIPSTREAM, COMMITTED OVERTAKING, DEFENDING & GEARBOX
    // ------------------------------------------------------------------------
    const _colScratch = { collided: false, normalX: 0, normalZ: 0, penetration: 0, hitType: 'none' };
    const _playerSurfScratch = {};
    const _armDir = new THREE.Vector3();
    const _armUpAxis = new THREE.Vector3(0, 1, 0);

    function updateVirtualGearbox(racer, dt, prevSpeed) {
        const ratios = VEHICLE_SPECS.gearRatios;
        const wheelR = VEHICLE_SPECS.wheelRadius;
        const fd = VEHICLE_SPECS.finalDrive;
        const wheelOmega = Math.max(0, racer.speed / wheelR);
        const gearIdx = clamp(racer.gear | 0, 1, ratios.length - 1);
        const rawRpm = (wheelOmega * ratios[gearIdx] * fd * 60.0) / TWO_PI;
        const isLaunching = (racePhase === RACE_PHASES.COUNTDOWN) || (racer.launchReactionTimer > 0);

        if (racer.shiftCooldown > 0) racer.shiftCooldown = Math.max(0, racer.shiftCooldown - dt);
        if (racer.backfireTimer > 0) racer.backfireTimer = Math.max(0, racer.backfireTimer - dt);

        if (isLaunching) {
            const targetLaunchRpm = racePhase === RACE_PHASES.COUNTDOWN
                ? (3600 + 950 * (0.5 + 0.5 * Math.sin(countdownElapsed * (8.5 + racer.index * 1.4) + racer.index)))
                : 5400;
            racer.gear = 1;
            racer.rpm += (targetLaunchRpm - racer.rpm) * expAlpha(10.0, dt);
            return;
        }

        const clampedRpm = clamp(rawRpm, VEHICLE_SPECS.idleRpm, VEHICLE_SPECS.redlineRpm + 180);
        racer.rpm += (clampedRpm - racer.rpm) * expAlpha(20.0, dt);

        if (racer.shiftCooldown <= 0) {
            // Realistic GT3 upshift ~8400 rpm (slight aggression variance)
            const upshiftRpm = 8280 + racer.aggression * 240;
            if (racer.gear < ratios.length - 1 && rawRpm > upshiftRpm && racer.speed >= prevSpeed - 0.1) {
                racer.gear += 1;
                racer.shiftCooldown = 0.24;
                racer.backfireTimer = racer.throttle > 0.65 ? (0.09 + Math.random() * 0.08) : 0.0;
                const nextRaw = (wheelOmega * ratios[racer.gear] * fd * 60.0) / TWO_PI;
                racer.rpm = clamp(nextRaw, VEHICLE_SPECS.idleRpm + 800, VEHICLE_SPECS.redlineRpm);
            } else if (racer.gear > 1) {
                const lowerRaw = (wheelOmega * ratios[racer.gear - 1] * fd * 60.0) / TWO_PI;
                const downshiftTrigger = racer.braking > 0.25 ? 4950 : 4100;
                if (rawRpm < downshiftTrigger && lowerRaw < 8050) {
                    racer.gear -= 1;
                    racer.shiftCooldown = 0.22;
                    racer.rpm = clamp(lowerRaw + 520, VEHICLE_SPECS.idleRpm, VEHICLE_SPECS.redlineRpm);
                    if (racer.braking > 0.35 && racer.speed > 26.0) {
                        racer.backfireTimer = 0.12 + Math.random() * 0.10;
                    }
                }
            }
        }
    }

    function computeLookaheadTargetSpeed(racer, sampleIdx, gripMult, effectiveWetGrip, dirtyAirFactor) {
        const persona = racer.persona;
        const isWet = gripMult < 0.92;
        const wetScale = isWet ? persona.wetSkill : 1.0;

        // Subtle organic lap/corner rhythm (prevents robotic identical lap telemetry, zero rubber-banding hacks!)
        const rhythm = 1.0 + Math.sin(racer.arcDist * 0.0042 + racer.index * 2.1 + racer.lap * 1.7) * (1.0 - persona.consistency) * 0.55;
        let limit = racer.topSpeed * (0.95 + 0.05 * Math.sqrt(effectiveWetGrip)) * rhythm;
        if (racePhase === RACE_PHASES.FINISHED || racer.finished) {
            limit = Math.min(limit, 34.0);
        } else if (racePhase === RACE_PHASES.FREE_ROAM) {
            limit = Math.min(limit, racer.topSpeed * 0.90);
        }

        // Physical curvature lookahead braking with trail-brake persona + wet caution + dirty-air wash
        const aeroWashMult = 1.0 - dirtyAirFactor * 0.045;
        const aBrakeComfort = (14.2 + racer.skill * 1.9) * persona.brakeConf * effectiveWetGrip;
        const skillCornerMult = (0.90 + racer.skill * 0.095) * wetScale * Math.sqrt(effectiveWetGrip) * aeroWashMult;

        // Scan 235m ahead along pre-sampled circuit curvature & grip limits
        const maxLookSamples = 212;
        for (let k = 1; k <= maxLookSamples; k += 2) {
            const sAhead = TRACK_SAMPLES[(sampleIdx + k) % SAMPLE_COUNT];
            const distAhead = k * SAMPLE_STEP_M;
            const vCorner = clamp(sAhead.targetSpeed * skillCornerMult, 17.5, limit);
            const vEntrySafe = Math.sqrt(vCorner * vCorner + 2.0 * aBrakeComfort * distAhead);
            if (vEntrySafe < limit) {
                limit = vEntrySafe;
            }
        }
        return limit;
    }

    function updateRacerAI(racer, dt, playerState, gripMult, headlightsOn) {
        const surf = queryTrackSurface(racer.x, racer.z, racer.surfScratch);
        racer.frameStartArcDist = surf.arcDist;
        racer.arcDist = surf.arcDist;
        racer.lateralOffset = surf.signedOffset;
        racer.surfaceType = surf.surfaceType || 'asphalt';

        const isWet = gripMult < 0.92;
        const tireWarmthGrip = 0.945 + 0.055 * clamp((racer.tireTemp - 0.35) / 0.55, 0.0, 1.0);
        const tireWearGrip = 1.0 - clamp(racer.tireWear, 0.0, 1.0) * 0.09;
        const baseGrip = gripMult * tireWarmthGrip * tireWearGrip;
        const effectiveWetGrip = isWet ? clamp(baseGrip * (0.96 + (racer.persona.wetSkill - 0.90) * 0.28), 0.58, 0.98) : baseGrip;

        // Keep stationary on grid during COUNTDOWN (subtle engine idle rev vibration + launch readiness)
        if (racePhase === RACE_PHASES.COUNTDOWN) {
            racer.speed = 0.0;
            racer.speedMs = 0.0;
            racer.speedKmh = 0;
            racer.vx = 0.0;
            racer.vz = 0.0;
            racer.braking = 0.72;
            racer.throttle = 0.35;
            racer.steerAngle = 0.0;
            racer.brakeTemp = 0.0;
            racer.draftFactor = 0.0;
            racer.slipAngle = 0.0;
            racer.isSliding = false;
            updateVirtualGearbox(racer, dt, 0.0);
            const idleVib = Math.sin((countdownElapsed * 56.0) + racer.index * 1.9) * 0.0024;
            racer.root.position.set(racer.x, surf.groundY, racer.z);
            racer.root.rotation.set(0, racer.yaw, 0);
            racer.chassis.rotation.set(-0.005 + idleVib, 0, idleVib * 0.6);
            applyRacerLightsVisuals(racer, headlightsOn, dt, isWet);
            return;
        }

        // Launch reaction timer right after LIGHTS OUT (rev squat + brief launch smoke prep)
        if (racePhase === RACE_PHASES.RACING && racer.launchReactionTimer > 0) {
            racer.launchReactionTimer = Math.max(0, racer.launchReactionTimer - dt);
            racer.braking = 0.18;
            racer.throttle = 0.85;
            updateVirtualGearbox(racer, dt, 0.0);
            racer.chassis.rotation.set(0.010, 0, 0);
            applyRacerLightsVisuals(racer, headlightsOn, dt, isWet);
            return;
        }

        // Timers for committed overtaking & FIA One-Move defending
        if (racer.passHoldTimer > 0) racer.passHoldTimer = Math.max(0, racer.passHoldTimer - dt);
        if (racer.defendTimer > 0) racer.defendTimer = Math.max(0, racer.defendTimer - dt);
        if (racer.defendCooldown > 0) racer.defendCooldown = Math.max(0, racer.defendCooldown - dt);

        // 1. Tactical Traffic Scan: Nearest Obstacle, Committed Overtaking Corridor,
        //    Slipstream Tow, Dirty Air, Blind-Spot Overlap & FIA One-Move Defense
        let nearestThreatDs = Infinity;
        let nearestThreatOff = 0.0;
        let nearestThreatSpd = racer.topSpeed;
        let nearestHazardDs = Infinity;
        let nearestHazardOff = 0.0;
        let closestBlockingDist = Infinity;
        let closestBlockingSpeed = racer.topSpeed;
        let maxDraft = 0.0;
        let dirtyAir = 0.0;
        let overlapLeftLimit = -5.65;
        let overlapRightLimit = 5.65;
        let sideYield = 0.0;
        let chaserThreat = false;
        let chaserOff = 0.0;
        let chaserDs = -999.0;

        const baseRacingOff = surf.racingOffset + racer.preferredOffset * 0.28;
        const absCurv = Math.abs(surf.curvature || 0.0);

        const evaluateCar = (otherX, otherZ, otherArc, otherOffset, otherSpeed, otherRadius) => {
            const ds = signedArcDelta(racer.arcDist, otherArc);
            const dd = otherOffset - racer.lateralOffset;
            const absDd = Math.abs(dd);
            const dist2D = Math.hypot(otherX - racer.x, otherZ - racer.z);

            // A) Aerodynamic Slipstream Tow & High-Speed Corner Dirty Air
            if (ds > 4.2 && ds < 34.0 && absDd < 2.05) {
                const latAlign = 1.0 - clamp(absDd / 2.05, 0.0, 1.0);
                const distAlign = 1.0 - Math.abs(ds - 15.0) / 19.0;
                const tow = clamp(latAlign * clamp(distAlign, 0.0, 1.0), 0.0, 1.0);
                if (tow > maxDraft) maxDraft = tow;
                if (absCurv > 0.008 && ds < 22.0) {
                    dirtyAir = Math.max(dirtyAir, tow * clamp((absCurv - 0.008) / 0.015, 0.0, 1.0));
                }
            }

            // B) Forward Threat for Committed Overtaking (track stationary hazards independently so traffic never blinds AI!)
            const closingSpeed = racer.speed - otherSpeed;
            const isSlowHazard = otherSpeed < 8.5;
            const threatHorizon = (isSlowHazard && closingSpeed > 5.0)
                ? clamp((closingSpeed * closingSpeed) / (2.0 * 11.5) + 28.0, 44.0, 118.0)
                : 38.0;
            const latSenseBand = isSlowHazard ? 3.85 : 3.10;
            if (ds > 0.2 && ds < threatHorizon && absDd < latSenseBand) {
                if (isSlowHazard) {
                    if (ds < nearestHazardDs) {
                        nearestHazardDs = ds;
                        nearestHazardOff = otherOffset;
                    }
                } else if ((closingSpeed > -2.0 || ds < 17.5) && ds < nearestThreatDs) {
                    nearestThreatDs = ds;
                    nearestThreatOff = otherOffset;
                    nearestThreatSpd = otherSpeed;
                }
                const hazardExtraHeadway = isSlowHazard
                    ? clamp((closingSpeed * closingSpeed) / (2.0 * 13.0) + 12.0, 14.0, 62.0)
                    : 0.0;
                const safeHeadway = 5.6 + Math.max(0, racer.speed * 0.16) + hazardExtraHeadway;
                const blockBand = isSlowHazard ? 2.65 : 2.25;
                if (absDd < blockBand && ds < safeHeadway + 4.4 && ds < closestBlockingDist) {
                    closestBlockingDist = ds;
                    closestBlockingSpeed = otherSpeed;
                }
            }

            // C) Blind-Spot / Side-by-Side Overlap Protection (never chop across overlapping car!)
            if (Math.abs(ds) < 5.8 && dist2D < 4.5 && absDd < 3.15) {
                const minGap = 2.68;
                if (dd < 0) {
                    // Other car is on our LEFT (-offset): forbid drifting left past otherOffset + minGap
                    overlapLeftLimit = Math.max(overlapLeftLimit, otherOffset + minGap);
                    if (absDd < minGap) sideYield += clamp((minGap - absDd) * 1.15, 0.0, 2.0);
                } else {
                    // Other car is on our RIGHT (+offset): forbid drifting right past otherOffset - minGap
                    overlapRightLimit = Math.min(overlapRightLimit, otherOffset - minGap);
                    if (absDd < minGap) sideYield -= clamp((minGap - absDd) * 1.15, 0.0, 2.0);
                }
            }

            // D) Emergency close-range braking if directly overlapping front bumper
            if (ds > 0.0 && ds < (racer.radius + otherRadius + 3.0) && absDd < 2.15) {
                if (ds < closestBlockingDist) {
                    closestBlockingDist = ds;
                    closestBlockingSpeed = Math.min(otherSpeed * 0.85, Math.max(0, otherSpeed - 2.0));
                }
            }

            // E) Rear Chaser Detection for FIA "One Defensive Move" Rule
            if (ds < -2.6 && ds > -19.0 && (otherSpeed > racer.speed + 1.4 || ds > -9.0) && absDd < 3.8) {
                if (ds > chaserDs) {
                    chaserThreat = true;
                    chaserDs = ds;
                    chaserOff = otherOffset;
                }
            }
        };

        for (let j = 0; j < activeRacerCount; j++) {
            const other = racers[j];
            if (other === racer) continue;
            evaluateCar(other.x, other.z, other.arcDist, other.lateralOffset, other.speed, other.radius);
        }

        // Always evaluate player's car even when player stepped out on foot (prevents rear-ending parked cars!)
        if (playerState && typeof playerState.x === 'number' && typeof playerState.z === 'number') {
            const pSurf = queryTrackSurface(playerState.x, playerState.z, _playerSurfScratch);
            const pSpeed = playerState.isWalking
                ? 0.0
                : (typeof playerState.speed === 'number'
                    ? Math.abs(playerState.speed)
                    : (typeof playerState.vx === 'number' ? Math.hypot(playerState.vx, playerState.vy || 0) : 0.0));
            evaluateCar(
                playerState.x,
                playerState.z,
                pSurf.arcDist,
                pSurf.signedOffset,
                pSpeed,
                playerState.radius || CIRCUIT_CONSTANTS.CAR_COLLISION_RADIUS
            );
            // If walking on/near tarmac away from car, treat pedestrian as a stationary wide-berth hazard too
            if (playerState.isWalking && typeof playerState.walkerX === 'number' && typeof playerState.walkerZ === 'number') {
                const wSurf = queryTrackSurface(playerState.walkerX, playerState.walkerZ, _playerSurfScratch);
                if (Math.abs(wSurf.signedOffset) < CIRCUIT_CONSTANTS.HALF_TRACK_WIDTH + 2.5) {
                    evaluateCar(playerState.walkerX, playerState.walkerZ, wSurf.arcDist, wSurf.signedOffset, 0.0, 1.45);
                }
            }
        }

        racer.draftFactor += (maxDraft - racer.draftFactor) * expAlpha(4.5, dt);

        // Prioritize stationary hazards over moving pack battles so a leading rival never hides a parked car!
        const nearestThreatHazard = nearestHazardDs < 118.0;
        if (nearestThreatHazard) {
            nearestThreatDs = nearestHazardDs;
            nearestThreatOff = nearestHazardOff;
            nearestThreatSpd = 0.0;
        }

        // 2. Overtaking Corridor Commitment (zero erratic weaving; early clean lane-pick around parked hazards!)
        let desiredAbsOffset = baseRacingOff;
        const marginLimit = 5.55;
        const activeHorizon = nearestThreatHazard ? 118.0 : 38.0;
        if (nearestThreatDs < activeHorizon) {
            const spaceLeft = nearestThreatOff - (-marginLimit);
            const spaceRight = marginLimit - nearestThreatOff;
            const minPassClearance = nearestThreatHazard ? 3.25 : 2.65;
            if (racer.passHoldTimer <= 0 || racer.passSide === 0) {
                // Commit to side with cleaner gap (favor inside line approaching corner!)
                const sCornerAhead = TRACK_SAMPLES[(surf.sampleIndex + 36) % SAMPLE_COUNT];
                const insideBias = (sCornerAhead.curvature || 0) > 0.005 ? 0.65 : ((sCornerAhead.curvature || 0) < -0.005 ? -0.65 : 0.0);
                const dd = nearestThreatOff - racer.lateralOffset;
                let pickSide;
                if (!nearestThreatHazard && Math.abs(dd) > 0.45) {
                    pickSide = dd > 0 ? -1 : 1;
                    if (pickSide < 0 && spaceLeft < minPassClearance && spaceRight >= minPassClearance) pickSide = 1;
                    if (pickSide > 0 && spaceRight < minPassClearance && spaceLeft >= minPassClearance) pickSide = -1;
                } else if (nearestThreatHazard) {
                    // For stationary cars on track, deterministically choose whichever side has wider clear asphalt!
                    if (spaceLeft >= minPassClearance && spaceRight >= minPassClearance) {
                        pickSide = (Math.abs(dd) > 1.1) ? (dd > 0 ? -1 : 1) : (spaceLeft >= spaceRight ? -1 : 1);
                    } else {
                        pickSide = spaceLeft >= spaceRight ? -1 : 1;
                    }
                } else {
                    pickSide = (spaceLeft - insideBias) >= (spaceRight + insideBias) ? -1 : 1;
                }
                racer.passSide = pickSide;
                racer.passHoldTimer = (nearestThreatHazard ? 1.35 : 0.85) + (1.0 - racer.aggression) * 0.45;
            }
            const passGap = nearestThreatHazard ? 3.85 : (3.05 + racer.aggression * 0.55);
            desiredAbsOffset = clamp(nearestThreatOff + racer.passSide * passGap, -marginLimit, marginLimit);
        } else {
            if (racer.passHoldTimer <= 0) racer.passSide = 0;
            // FIA One-Move Defensive Line when leading against a closing attacker (no overlap yet!)
            if (racer.defendTimer > 0 && racer.defendSide !== 0) {
                desiredAbsOffset = clamp(baseRacingOff + racer.defendSide * 1.95, -marginLimit, marginLimit);
            } else if (
                chaserThreat &&
                racer.defendCooldown <= 0 &&
                overlapLeftLimit <= -5.0 &&
                overlapRightLimit >= 5.0 &&
                racer.speed > 26.0 &&
                racer.persona.defendTendency > 0.42
            ) {
                const sCornerAhead = TRACK_SAMPLES[(surf.sampleIndex + 40) % SAMPLE_COUNT];
                const insideDir = (sCornerAhead.curvature || 0) >= 0 ? 1 : -1;
                racer.defendSide = (Math.abs(sCornerAhead.curvature || 0) > 0.004)
                    ? insideDir
                    : (chaserOff >= racer.lateralOffset ? 1 : -1);
                racer.defendTimer = 2.0;
                racer.defendCooldown = 6.5;
                desiredAbsOffset = clamp(baseRacingOff + racer.defendSide * 1.95, -marginLimit, marginLimit);
            }
        }

        // Enforce blind-spot room bounds cleanly (if boxed between two cars, stay centered between them)
        if (overlapLeftLimit <= overlapRightLimit) {
            desiredAbsOffset = clamp(desiredAbsOffset + sideYield * 0.45, overlapLeftLimit, overlapRightLimit);
        } else {
            desiredAbsOffset = 0.5 * (overlapLeftLimit + overlapRightLimit);
        }

        const targetOffsetDelta = desiredAbsOffset - baseRacingOff;
        const evadeRate = (nearestThreatHazard && nearestThreatDs < 75.0) ? 7.5 : 4.2;
        racer.overtakeOffset += (targetOffsetDelta - racer.overtakeOffset) * expAlpha(evadeRate, dt);

        // 3. Base Curvature Lookahead Speed + Slipstream Tow + Traffic Envelope
        let desiredSpeed = computeLookaheadTargetSpeed(racer, surf.sampleIndex, gripMult, effectiveWetGrip, dirtyAir);

        // Slipstream straight-line top-speed boost (subtle realistic tow, zero rubber-banding!)
        const towTopMult = 1.0 + racer.draftFactor * 0.038 * racer.persona.draftGain * (1.0 - dirtyAir * 0.6);
        const effTopSpeed = racer.topSpeed * towTopMult;
        if (racer.draftFactor > 0.05 && absCurv < 0.008 && !racer.finished && racePhase === RACE_PHASES.RACING) {
            desiredSpeed = Math.min(effTopSpeed, desiredSpeed * towTopMult);
        }

        // Off-track recovery moderation (gravel/grass scrub!)
        if (Math.abs(surf.signedOffset) > CIRCUIT_CONSTANTS.HALF_TRACK_WIDTH + 0.6) {
            desiredSpeed = Math.min(desiredSpeed, 30.0);
        }

        // Traffic & stationary-hazard kinematic braking cap (slows smoothly to pass cleanly, NEVER deadlocks at 0 m/s!)
        if (closestBlockingSpeed < 8.5 && closestBlockingDist < 58.0) {
            const availStopDist = Math.max(0.0, closestBlockingDist - 7.0);
            const kinematicSafeSpeed = Math.sqrt(Math.max(0.0, closestBlockingSpeed * closestBlockingSpeed + 2.0 * 14.0 * effectiveWetGrip * availStopDist));
            // Keep maneuver speed (>= 10 m/s if space exists, >= 5 m/s close up) so car steers smoothly around hazard
            const minPassCreep = closestBlockingDist > 9.5 ? 11.0 : 5.5;
            desiredSpeed = Math.min(desiredSpeed, Math.max(minPassCreep, kinematicSafeSpeed));
        } else if (closestBlockingDist < 12.5) {
            const gapRatio = clamp((closestBlockingDist - 5.0) / 7.5, 0.0, 1.0);
            const safeTrafficSpeed = Math.max(0.0, closestBlockingSpeed * (0.74 + 0.26 * gapRatio));
            desiredSpeed = Math.min(desiredSpeed, safeTrafficSpeed);
        }

        // 4. Lookahead Steering Point along Circuit Racing Line
        // When dodging a stationary hazard (especially exiting a corner!), aim directly at absolute
        // clear corridor `desiredAbsOffset` instead of adding a relative delta to a shifted corner racingOffset!
        const lookSamples = (nearestThreatHazard && nearestThreatDs < 55.0)
            ? clamp(Math.round(6 + racer.speed * 0.22), 6, 18)
            : clamp(Math.round(9 + racer.speed * 0.34), 9, 32);
        const sTarget = TRACK_SAMPLES[(surf.sampleIndex + lookSamples) % SAMPLE_COUNT];
        const targetBaseOff = sTarget.racingOffset + racer.preferredOffset * 0.28;
        let clampedOffset = clamp(targetBaseOff + racer.overtakeOffset, -5.65, 5.65);
        if (nearestThreatHazard && nearestThreatDs < activeHorizon) {
            const blendAbs = clamp(1.0 - (nearestThreatDs - 35.0) / 65.0, 0.35, 1.0);
            clampedOffset = clamp(clampedOffset + (desiredAbsOffset - clampedOffset) * blendAbs, -5.65, 5.65);
        }

        const targetX = sTarget.position.x + sTarget.binormal.x * clampedOffset;
        const targetZ = sTarget.position.z + sTarget.binormal.z * clampedOffset;

        const dx = targetX - racer.x;
        const dz = targetZ - racer.z;
        const desiredYaw = Math.atan2(-dx, -dz);
        const yawErr = wrapAngle(desiredYaw - racer.yaw);

        const speedSteerCap = clamp(CIRCUIT_CONSTANTS.MAX_STEER / (1.0 + Math.pow((racer.speed * 3.6) / 60.0, 1.15)), 0.055, CIRCUIT_CONSTANTS.MAX_STEER);
        const targetSteer = clamp(yawErr * 1.18, -speedSteerCap, speedSteerCap);
        racer.steerAngle += (targetSteer - racer.steerAngle) * expAlpha(12.5, dt);

        // Smooth physical yaw tracking with strong GT3 front-end grip authority
        const maxPhysYawRate = (1.74 * effectiveWetGrip * GRAVITY) / Math.max(3.5, racer.speed);
        const desiredYawRate = clamp(yawErr * 5.3, -maxPhysYawRate, maxPhysYawRate);
        racer.yaw = wrapAngle(racer.yaw + desiredYawRate * dt);

        // 5. Longitudinal Throttle / Braking Acceleration Solver
        const speedErr = desiredSpeed - racer.speed;
        const prevSpeed = racer.speed;
        let ax = 0.0;

        if (speedErr > 0.4) {
            const throttleCmd = clamp(speedErr / 4.0, 0.14, 1.0);
            racer.throttle = throttleCmd;
            racer.braking = 0.0;
            const speedNorm = racer.speed / 96.0;
            const draftAccelMult = 1.0 + racer.draftFactor * 0.14;
            const maxAccel = (13.8 * (1.0 - 0.50 * speedNorm * speedNorm)) * (0.76 + 0.24 * effectiveWetGrip) * draftAccelMult;
            ax = throttleCmd * Math.max(2.6, maxAccel);
        } else if (speedErr < -0.55) {
            const brakeCmd = clamp((-speedErr - 0.45) / 4.8, 0.08, 1.0);
            racer.throttle = 0.0;
            racer.braking = brakeCmd;
            const maxDecel = 18.4 * effectiveWetGrip;
            ax = -brakeCmd * maxDecel;
        } else {
            racer.throttle = 0.18;
            racer.braking = 0.0;
            ax = speedErr * 1.25;
        }

        racer.speed = clamp(racer.speed + ax * dt, 0.0, effTopSpeed);
        racer.speedMs = racer.speed;
        racer.speedKmh = Math.round(racer.speed * 3.6);

        // Advance world position along car forward (-sin(yaw), -cos(yaw))
        const fwdX = -Math.sin(racer.yaw);
        const fwdZ = -Math.cos(racer.yaw);
        racer.vx = fwdX * racer.speed;
        racer.vz = fwdZ * racer.speed;
        racer.x += racer.vx * dt;
        racer.z += racer.vz * dt;

        // 6. Virtual Gearbox, Thermal Brake Rotor Glow, Tire Slide Telemetry & Dynamics
        updateVirtualGearbox(racer, dt, prevSpeed);

        const brakeHeatGen = racer.braking * clamp(racer.speedKmh / 135.0, 0.0, 1.6) * 1.45;
        racer.brakeTemp = clamp(racer.brakeTemp + brakeHeatGen * dt, 0.0, 1.0);
        racer.brakeTemp *= Math.exp(-0.52 * dt);

        racer.wheelRoll -= (racer.speed * dt) / VEHICLE_SPECS.wheelRadius;
        const lonG = ((racer.speed - prevSpeed) / Math.max(0.001, dt)) / GRAVITY;
        const latG = (racer.speed * desiredYawRate) / GRAVITY;
        // Subtle tire warmth ramp (Lap 1 builds optimal peak grip; late stint adds realistic micro wear!)
        const heatGen = (0.016 * clamp(racer.speed / 60.0, 0.0, 1.2) + 0.022 * Math.abs(latG) + 0.014 * racer.braking);
        racer.tireTemp = clamp(racer.tireTemp + (heatGen - (racer.tireTemp - 0.42) * 0.028 * (isWet ? 1.35 : 1.0)) * dt, 0.40, 1.0);
        const wearRate = (Math.abs(latG) > 1.0 ? 0.0014 * Math.abs(latG) : 0.0002) + (racer.isSliding ? 0.0032 : 0.0);
        racer.tireWear = clamp(racer.tireWear + wearRate * dt, 0.0, 0.35);
        racer.slipAngle = clamp(latG * 0.085 + (Math.abs(surf.signedOffset) > CIRCUIT_CONSTANTS.HALF_TRACK_WIDTH ? 0.16 : 0.0), -0.35, 0.35);
        racer.isSliding = (Math.abs(latG) > 1.22 && racer.speed > 24.0) || (racer.braking > 0.78 && racer.speed > 34.0 && Math.abs(yawErr) > 0.10);

        const targetSuspPitch = clamp(lonG * 0.028, -0.044, 0.034);
        const targetSuspRoll = clamp(-latG * 0.031, -0.052, 0.052);
        racer.suspPitch += (targetSuspPitch - racer.suspPitch) * expAlpha(12.0, dt);
        racer.suspRoll += (targetSuspRoll - racer.suspRoll) * expAlpha(12.0, dt);

        applyRacerLightsVisuals(racer, headlightsOn, dt, isWet);
    }

    function resolveFleetCollisionsAndGround(dt, playerState) {
        // Pairwise rival-to-rival separation (active rivals only)
        for (let i = 0; i < activeRacerCount; i++) {
            const a = racers[i];
            for (let j = i + 1; j < activeRacerCount; j++) {
                const b = racers[j];
                const dx = b.x - a.x;
                const dz = b.z - a.z;
                const minDist = a.radius + b.radius + 0.10;
                const dSq = dx * dx + dz * dz;
                if (dSq > 1e-8 && dSq < minDist * minDist) {
                    const dist = Math.sqrt(dSq);
                    const nx = dx / dist;
                    const nz = dz / dist;
                    const pen = (minDist - dist) * 0.5;
                    a.x -= nx * pen;
                    a.z -= nz * pen;
                    b.x += nx * pen;
                    b.z += nz * pen;

                    const relVx = b.vx - a.vx;
                    const relVz = b.vz - a.vz;
                    const relVn = relVx * nx + relVz * nz;
                    if (relVn < 0) {
                        // Gentle scrub for light side door rubs vs firm scrub for nose-to-tail bumps
                        const fAx = -Math.sin(a.yaw);
                        const fAz = -Math.cos(a.yaw);
                        const alignment = Math.abs(nx * fAx + nz * fAz);
                        const scrub = alignment < 0.45 ? 0.985 : 0.94;
                        a.speed *= scrub;
                        b.speed *= scrub;
                    }
                }
            }
        }

        // Player car separation (ALWAYS active even when player stepped out walking — prevents ghost clipping!)
        const playerActive = playerState && typeof playerState.x === 'number' && typeof playerState.z === 'number';
        const pRad = playerActive ? (playerState.radius || CIRCUIT_CONSTANTS.CAR_COLLISION_RADIUS) : 0;

        for (let i = 0; i < activeRacerCount; i++) {
            const r = racers[i];
            if (r.bodyMesh) {
                if (aiShadowsEnabled && playerState && typeof playerState.x === 'number') {
                    const sdx = r.x - playerState.x;
                    const sdz = r.z - playerState.z;
                    r.bodyMesh.castShadow = (sdx * sdx + sdz * sdz) < 3025.0; // 55m shadow radius
                } else {
                    r.bodyMesh.castShadow = aiShadowsEnabled;
                }
            }
            if (playerActive) {
                const dx = r.x - playerState.x;
                const dz = r.z - playerState.z;
                const dSq = dx * dx + dz * dz;
                // True oriented car-footprint separation (2.30m side-to-side x 4.80m nose-to-tail -> 0 bumper overlap!)
                if (dSq > 1e-8 && dSq < 28.0) {
                    const rfX = -Math.sin(r.yaw);
                    const rfZ = -Math.cos(r.yaw);
                    const rrX = -rfZ;
                    const rrZ = rfX;
                    const along = dx * rfX + dz * rfZ;
                    const side = dx * rrX + dz * rrZ;
                    const minAlong = 4.80;
                    const minSide = Math.max(2.32, r.radius + pRad - 0.35);
                    const penAlong = minAlong - Math.abs(along);
                    const penSide = minSide - Math.abs(side);
                    if (penAlong > 0.0 && penSide > 0.0) {
                        if (penSide <= penAlong * 1.35) {
                            const sgn = side >= 0.0 ? 1.0 : -1.0;
                            r.x += rrX * sgn * penSide;
                            r.z += rrZ * sgn * penSide;
                            r.speed *= 0.985;
                        } else {
                            const sgn = along >= 0.0 ? 1.0 : -1.0;
                            r.x += rfX * sgn * penAlong;
                            r.z += rfZ * sgn * penAlong;
                            r.speed *= 0.86;
                        }
                        // Re-clamp immediately against static walls so player cannot shove AI past Armco!
                        r.posScratch.x = r.x; r.posScratch.y = r.y; r.posScratch.z = r.z;
                        resolveObstacleCollision(r.posScratch, r.radius, true, null, _colScratch);
                        r.x = r.posScratch.x; r.z = r.posScratch.z;
                    }
                }
            }

            r.posScratch.x = r.x;
            r.posScratch.y = r.y;
            r.posScratch.z = r.z;
            resolveObstacleCollision(r.posScratch, r.radius, true, null, _colScratch);
            r.x = r.posScratch.x;
            r.z = r.posScratch.z;

            if (_colScratch.collided) {
                // Softly steer back toward track centerline & scrub wall-scrape speed
                r.speed *= 0.92;
                const surfAfter = queryTrackSurface(r.x, r.z, r.surfScratch);
                r.lateralOffset = surfAfter.signedOffset;
                const tangYaw = Math.atan2(-surfAfter.tangent.x, -surfAfter.tangent.z);
                r.yaw = wrapAngle(r.yaw + wrapAngle(tangYaw - r.yaw) * 0.25);
            }

            // Road elevation, lap/sector progress & slope alignment
            const surf = queryTrackSurface(r.x, r.z, r.surfScratch);
            r.y = surf.groundY;
            r.arcDist = surf.arcDist;
            r.lateralOffset = surf.signedOffset;
            if (racePhase !== RACE_PHASES.COUNTDOWN) {
                updateEntityLapProgress(r, r.frameStartArcDist, surf.arcDist, false);
            }

            const fwdX = -Math.sin(r.yaw);
            const fwdZ = -Math.cos(r.yaw);
            const rightX = Math.cos(r.yaw);
            const rightZ = -Math.sin(r.yaw);
            const hFront = getTerrainHeight(r.x + fwdX * VEHICLE_SPECS.lf, r.z + fwdZ * VEHICLE_SPECS.lf);
            const hRear = getTerrainHeight(r.x - fwdX * VEHICLE_SPECS.lr, r.z - fwdZ * VEHICLE_SPECS.lr);
            const hLeft = getTerrainHeight(r.x - rightX * (VEHICLE_SPECS.trackWidth * 0.5), r.z - rightZ * (VEHICLE_SPECS.trackWidth * 0.5));
            const hRight = getTerrainHeight(r.x + rightX * (VEHICLE_SPECS.trackWidth * 0.5), r.z + rightZ * (VEHICLE_SPECS.trackWidth * 0.5));

            const targetRoadPitch = Math.atan2(hFront - hRear, VEHICLE_SPECS.wheelbase);
            const targetRoadRoll = Math.atan2(hRight - hLeft, VEHICLE_SPECS.trackWidth);
            r.roadPitch += (targetRoadPitch - r.roadPitch) * expAlpha(14.0, dt);
            r.roadRoll += (targetRoadRoll - r.roadRoll) * expAlpha(14.0, dt);

            r.root.position.set(r.x, r.y, r.z);
            r.root.rotation.set(r.roadPitch, r.yaw, r.roadRoll);
            r.chassis.rotation.set(r.suspPitch, 0, r.suspRoll);

            // Apply wheel yaw & rolling spin (calipers stay fixed on pivot!)
            r.pivots.fl.rotation.y = r.steerAngle;
            r.pivots.fr.rotation.y = r.steerAngle;
            r.spins.fl.rotation.x = r.wheelRoll;
            r.spins.fr.rotation.x = r.wheelRoll;
            r.spins.rl.rotation.x = r.wheelRoll;
            r.spins.rr.rotation.x = r.wheelRoll;
        }
    }

    // ------------------------------------------------------------------------
    // 7. STANDINGS & PUBLIC FRAME UPDATE
    // ------------------------------------------------------------------------
    function getStandingRows(playerProgress, playerLap, playerName = 'Player') {
        const pProg = typeof playerProgress === 'number' && Number.isFinite(playerProgress)
            ? playerProgress
            : playerTracker.totalProgress;
        const pLap = typeof playerLap === 'number' && Number.isFinite(playerLap)
            ? playerLap
            : playerTracker.lap;

        const entries = [];
        for (let i = 0; i < activeRacerCount; i++) {
            const r = racers[i];
            entries.push({
                id: r.id,
                name: r.name,
                number: r.number,
                colorHex: r.colorHex,
                lap: r.lap,
                totalProgress: r.totalProgress,
                speedKmh: r.speedKmh,
                finished: r.finished,
                finishTimeMs: r.finishTimeMs,
                bestLapMs: r.bestLapMs,
                isPlayer: false
            });
        }

        entries.push({
            id: 'player',
            name: playerName || 'Player',
            number: 1,
            colorHex: '#dc2626',
            lap: pLap,
            totalProgress: pProg,
            speedKmh: 0,
            finished: playerTracker.finished,
            finishTimeMs: playerTracker.finishTimeMs,
            bestLapMs: playerTracker.bestLapMs,
            isPlayer: true
        });

        entries.sort((a, b) => {
            if (a.finished && b.finished) {
                return (a.finishTimeMs || 0) - (b.finishTimeMs || 0);
            }
            if (a.finished !== b.finished) return a.finished ? -1 : 1;
            return b.totalProgress - a.totalProgress;
        });

        const leader = entries[0];
        const leaderProg = leader.totalProgress;
        const leaderRefSpeed = 58.0; // approximate reference m/s for time gap estimation
        return entries.map((e, idx) => {
            const gapMeters = Math.max(0, leaderProg - e.totalProgress);
            let gapSec = 0.0;
            if (idx > 0) {
                if (e.finished && leader.finished && typeof e.finishTimeMs === 'number' && typeof leader.finishTimeMs === 'number') {
                    gapSec = Math.max(0, (e.finishTimeMs - leader.finishTimeMs) / 1000.0);
                } else {
                    gapSec = gapMeters / leaderRefSpeed;
                }
            }
            return {
                position: idx + 1,
                id: e.id,
                name: e.name,
                number: e.number,
                colorHex: e.colorHex,
                lap: e.lap,
                totalProgress: e.totalProgress,
                gapMeters,
                gapSec,
                finished: e.finished,
                finishTimeMs: e.finishTimeMs,
                bestLapMs: e.bestLapMs,
                isPlayer: e.isPlayer
            };
        });
    }

    /**
     * Per-frame AI update.
     *
     * @param {number} dt
     * @param {{ x: number, z: number, totalProgress?: number, radius?: number, speed?: number, vx?: number, isWalking?: boolean }|null} [playerState=null]
     * @param {string|{ phase?: string, racePhase?: string, weather?: string }|null} [raceState=null]
     */
    function update(dt, playerState = null, raceState = null) {
        if (!(dt > 0)) return;
        const safeDt = Math.min(dt, 0.05);
        visualClockSec += safeDt;

        const busState = bus.getState ? bus.getState() : null;
        if (raceState) {
            const requested = typeof raceState === 'string'
                ? normalizeRacePhase(raceState)
                : normalizeRacePhase(raceState.phase || raceState.racePhase);
            if (requested && requested !== racePhase) {
                if (requested === RACE_PHASES.COUNTDOWN) startRace();
                else if (requested === RACE_PHASES.FREE_ROAM) startFreeRoam();
                else racePhase = requested;
            }
        }

        const weatherKey = (raceState && typeof raceState === 'object' && raceState.weather)
            || (busState && busState.weather)
            || 'day';
        const weatherPreset = WEATHER_PRESETS[weatherKey] || WEATHER_PRESETS.day;
        const gripMult = weatherPreset.gripMultiplier || 1.0;
        const headlightsOn = getEffectiveHeadlightsOn(weatherKey);

        // Advance race clock / countdown lights unless already stepped via stepRaceSequence()
        if (seqSteppedExternally) {
            seqSteppedExternally = false;
        } else {
            seqSteppedInUpdate = true;
            advanceRaceSequenceInternal(safeDt, false, true);
        }

        // Track player spatial progress automatically if playerState has (x, z)
        if (playerState && typeof playerState.x === 'number' && typeof playerState.z === 'number') {
            const pSurf = queryTrackSurface(playerState.x, playerState.z, _playerSurfScratch);
            const prevPArc = playerTracker.arcDist;
            playerTracker.arcDist = pSurf.arcDist;
            updateEntityLapProgress(playerTracker, prevPArc, pSurf.arcDist, true);
        }

        // Update active AI rivals only (skip inactive cars completely to save CPU + GPU!)
        for (let i = 0; i < activeRacerCount; i++) {
            updateRacerAI(racers[i], safeDt, playerState, gripMult, headlightsOn);
        }

        resolveFleetCollisionsAndGround(safeDt, playerState);
        syncObstaclePool();

        // Sync live player rank & timing to SimBus during active race
        if ((racePhase === RACE_PHASES.RACING || racePhase === RACE_PHASES.COUNTDOWN) && bus && typeof bus.setState === 'function') {
            const rows = getStandingRows(
                playerState && typeof playerState.totalProgress === 'number' ? playerState.totalProgress : playerTracker.totalProgress,
                playerTracker.lap
            );
            const playerRow = rows.find((row) => row.isPlayer);
            if (playerRow) {
                isInternalBusSync = true;
                try {
                    bus.setState({
                        positionRank: playerRow.position,
                        totalRacers: rows.length,
                        currentLap: playerTracker.lap,
                        currentSector: playerTracker.currentSector,
                        lapTimeMs: playerTracker.lapTimeMs,
                        bestLapMs: playerTracker.bestLapMs,
                        lastLapMs: playerTracker.lastLapMs
                    });
                } finally {
                    isInternalBusSync = false;
                }
            }
        }
    }

    // Listen for SimBus racePhase changes requested externally (e.g. HUD Start Race / Free Roam buttons)
    if (bus && typeof bus.on === 'function') {
        bus.on(SIM_EVENTS.STATE_CHANGED, (st) => {
            if (isInternalBusSync || !st || !st.racePhase) return;
            const req = normalizeRacePhase(st.racePhase);
            if (!req || req === racePhase) return;
            if (req === RACE_PHASES.COUNTDOWN && racePhase !== RACE_PHASES.RACING) {
                startRace();
            } else if (req === RACE_PHASES.FREE_ROAM) {
                startFreeRoam();
            }
        });
    }

    // Initialize grid cleanly at creation
    resetGrid();

    return {
        racers,
        loadAll,
        update,
        resetGrid,
        getStandingRows,
        stepRaceSequence,
        setHeadlights,
        setActiveCount,
        setQuality,
        getActiveCount: () => activeRacerCount,
        getObstacleList: syncObstaclePool,
        startRace,
        startFreeRoam,
        getRaceState: () => ({
            phase: racePhase,
            redCount: countdownRedLights,
            lightsOut: racePhase !== RACE_PHASES.COUNTDOWN,
            raceTimeMs,
            isLoaded,
            player: { ...playerTracker }
        }),
        getGroup: () => aiGroup
    };
}
