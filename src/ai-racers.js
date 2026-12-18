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
import { GLTFLoader } from '../lib/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from '../lib/addons/loaders/DRACOLoader.js';
import { MeshoptDecoder } from '../lib/addons/libs/meshopt_decoder.module.js';
import { clone as cloneHierarchy } from '../lib/addons/utils/SkeletonUtils.js';
import { mergeGeometries } from '../lib/addons/utils/BufferGeometryUtils.js';
import {
    CIRCUIT_CONSTANTS,
    VEHICLE_SPECS,
    TRACK_SAMPLES,
    TRACK_LENGTH,
    RACING_LINE_WAYPOINTS,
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

const GRAVITY = 9.81;
const TWO_PI = Math.PI * 2.0;
const HALF_TRACK_LEN = TRACK_LENGTH * 0.5;
const SAMPLE_COUNT = TRACK_SAMPLES.length;
const SAMPLE_STEP_M = TRACK_LENGTH / SAMPLE_COUNT;

const RACE_PHASES = Object.freeze({
    FREE_ROAM: 'FREE_ROAM',
    COUNTDOWN: 'COUNTDOWN',
    RACING: 'RACING',
    FINISHED: 'FINISHED'
});

function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
}

function expAlpha(rate, dt) {
    return 1.0 - Math.exp(-rate * dt);
}

function wrapAngle(a) {
    let x = a;
    while (x > Math.PI) x -= TWO_PI;
    while (x < -Math.PI) x += TWO_PI;
    return x;
}

function toHexString(num) {
    return '#' + (num >>> 0).toString(16).padStart(6, '0');
}

function isBrowserDomAvailable() {
    return typeof document !== 'undefined' && typeof Image !== 'undefined';
}

function loadTextureSafe(texLoader, url, opts = {}) {
    let tex;
    if (isBrowserDomAvailable() && texLoader) {
        tex = texLoader.load(url);
    } else {
        const data = new Uint8Array([128, 128, 128, 255]);
        tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
        tex.needsUpdate = true;
    }
    if (opts.srgb) tex.colorSpace = THREE.SRGBColorSpace;
    if (opts.wrapRepeat) {
        tex.wrapS = THREE.RepeatWrapping;
        tex.wrapT = THREE.RepeatWrapping;
    }
    if (opts.repeatX !== undefined && opts.repeatY !== undefined) {
        tex.repeat.set(opts.repeatX, opts.repeatY);
    }
    return tex;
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
        headlightSpot.position.set(0, 0.62, -1.95);
        headlightSpot.target.position.set(0, 0.0, -22.0);
        chassis.add(beamL, beamR, headlightSpot, headlightSpot.target);

        aiGroup.add(root);

        const topSpeed = typeof cfg.topSpeed === 'number'
            ? cfg.topSpeed
            : (76.0 + (cfg.skill || 0.9) * 15.0); // ~88.75..90.4 m/s (~320..325 km/h)

        const surfInit = queryTrackSurface(cfg.gridSlot.x, cfg.gridSlot.z, {});

        return {
            index: idx,
            id: cfg.id,
            name: cfg.name,
            team: cfg.team || 'GT3 Team',
            number: cfg.number,
            color: cfg.color,
            colorHex: toHexString(cfg.color),
            accentColorHex: toHexString(cfg.accentColor || 0xdc2626),
            skill: cfg.skill,
            aggression: cfg.aggression,
            topSpeed,
            preferredOffset: cfg.lineOffset || 0.0,
            gridSlot: cfg.gridSlot,
            radius: CIRCUIT_CONSTANTS.CAR_COLLISION_RADIUS,
            root,
            chassis,
            modelGroup: null,
            pivots: { fl: pivotFL, fr: pivotFR, rl: pivotRL, rr: pivotRR },
            spins: { fl: spinFL, fr: spinFR, rl: spinRL, rr: spinRR },
            materials: {
                paint: matPaint,
                caliper: matCaliper,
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
            steerAngle: 0.0,
            wheelRoll: 0.0,
            braking: 0.0,
            throttle: 0.0,
            lateralOffset: surfInit.signedOffset,
            overtakeOffset: 0.0,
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
                node.material = matSharedRotor;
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
     * Supports URL string (default `'ferrari_ai_base.glb'`) or ArrayBuffer/TypedArray for Node tests.
     *
     * @param {string|ArrayBuffer|ArrayBufferView} [source='ferrari_ai_base.glb']
     */
    async function loadAll(source = 'ferrari_ai_base.glb') {
        const loader = new GLTFLoader();
        if (typeof DRACOLoader === 'function') {
            const dracoLoader = new DRACOLoader();
            dracoLoader.setDecoderPath('lib/addons/libs/draco/');
            loader.setDRACOLoader(dracoLoader);
        }
        if (MeshoptDecoder) {
            loader.setMeshoptDecoder(MeshoptDecoder);
        }

        let gltf;
        if (source instanceof ArrayBuffer || ArrayBuffer.isView(source)) {
            const buf = source instanceof ArrayBuffer
                ? source
                : source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength);
            gltf = await loader.parseAsync(buf, '');
        } else {
            gltf = await loader.loadAsync(source);
        }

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

    function applyRacerLightsVisuals(racer, headlightsOn, dt) {
        const isBraking = racer.braking > 0.05;
        const brakeIntensity = clamp(racer.braking, 0.0, 1.0);
        racer.materials.headlight.emissiveIntensity = headlightsOn ? 6.0 : 0.75;
        racer.materials.taillight.emissiveIntensity = isBraking
            ? (3.0 + brakeIntensity * 9.5)
            : (headlightsOn ? 3.2 : 1.0);

        const targetBeamOpacity = headlightsOn ? 0.22 : 0.0;
        const nextOpacity = racer.materials.beam.uniforms.uOpacity.value +
            (targetBeamOpacity - racer.materials.beam.uniforms.uOpacity.value) * expAlpha(10.0, dt || 0.016);
        racer.materials.beam.uniforms.uOpacity.value = nextOpacity;
        racer.materials.beam.opacity = nextOpacity;
        const showBeams = nextOpacity > 0.005;
        racer.beams[0].visible = showBeams;
        racer.beams[1].visible = showBeams;
        racer.headlightSpot.intensity = headlightsOn ? 26.0 : 0.0;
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
                if (SIM_EVENTS.RACE_STATE_CHANGED) {
                    bus.emit(SIM_EVENTS.RACE_STATE_CHANGED, payload);
                }
                bus.emit('race:stateChanged', payload);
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
            r.steerAngle = 0.0;
            r.wheelRoll = 0.0;
            r.braking = 0.65;
            r.throttle = 0.0;
            r.lateralOffset = surf.signedOffset;
            r.overtakeOffset = 0.0;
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
    // 6. AI RACING LINE, LOOKAHEAD BRAKING & OVERTAKING SOLVER
    // ------------------------------------------------------------------------
    const _colScratch = { collided: false, normalX: 0, normalZ: 0, penetration: 0, hitType: 'none' };
    const _playerSurfScratch = {};

    function computeLookaheadTargetSpeed(racer, sampleIdx, gripMult) {
        let limit = racer.topSpeed * (0.94 + 0.06 * Math.sqrt(gripMult));
        if (racePhase === RACE_PHASES.FINISHED || racer.finished) {
            limit = Math.min(limit, 36.0);
        } else if (racePhase === RACE_PHASES.FREE_ROAM) {
            limit = Math.min(limit, racer.topSpeed * 0.88);
        }

        const aBrakeComfort = (10.8 + racer.skill * 1.4) * gripMult;
        const skillCornerMult = (0.85 + racer.skill * 0.09) * Math.sqrt(gripMult);

        // Scan 220m ahead along pre-sampled circuit curvature & grip limits
        const maxLookSamples = 198;
        for (let k = 1; k <= maxLookSamples; k += 2) {
            const sAhead = TRACK_SAMPLES[(sampleIdx + k) % SAMPLE_COUNT];
            const distAhead = k * SAMPLE_STEP_M;
            const vCorner = clamp(sAhead.targetSpeed * skillCornerMult, 18.0, limit);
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

        // Keep stationary on grid during COUNTDOWN (subtle engine idle vibration + brake lights)
        if (racePhase === RACE_PHASES.COUNTDOWN) {
            racer.speed = 0.0;
            racer.speedMs = 0.0;
            racer.speedKmh = 0;
            racer.vx = 0.0;
            racer.vz = 0.0;
            racer.braking = 0.65;
            racer.steerAngle = 0.0;
            const idleVib = Math.sin((countdownElapsed * 52.0) + racer.index * 1.9) * 0.0022;
            racer.root.position.set(racer.x, surf.groundY, racer.z);
            racer.root.rotation.set(0, racer.yaw, 0);
            racer.chassis.rotation.set(-0.004 + idleVib, 0, idleVib * 0.6);
            applyRacerLightsVisuals(racer, headlightsOn, dt);
            return;
        }

        // Launch reaction timer right after LIGHTS OUT
        if (racePhase === RACE_PHASES.RACING && racer.launchReactionTimer > 0) {
            racer.launchReactionTimer = Math.max(0, racer.launchReactionTimer - dt);
            racer.braking = 0.25;
            applyRacerLightsVisuals(racer, headlightsOn, dt);
            return;
        }

        // 1. Base racing-line target speed with lookahead corner braking
        let desiredSpeed = computeLookaheadTargetSpeed(racer, surf.sampleIndex, gripMult);

        // Gentle off-track recovery speed moderation
        if (Math.abs(surf.signedOffset) > CIRCUIT_CONSTANTS.HALF_TRACK_WIDTH + 0.6) {
            desiredSpeed = Math.min(desiredSpeed, 34.0);
        }

        // 2. Dynamic Overtaking & Traffic Awareness (check all other AI cars + Player)
        let targetOvertake = 0.0;
        let sideYield = 0.0;
        let closestBlockingDist = Infinity;
        let closestBlockingSpeed = desiredSpeed;

        const checkTrafficCar = (otherX, otherZ, otherArc, otherOffset, otherSpeed, otherRadius) => {
            const ds = signedArcDelta(racer.arcDist, otherArc);
            const dd = otherOffset - racer.lateralOffset;
            const dist2D = Math.hypot(otherX - racer.x, otherZ - racer.z);

            // Car ahead in same lane or close proximity
            if (ds > 0.2 && ds < 34.0) {
                const latOverlap = Math.abs(dd) < 3.15;
                if (latOverlap) {
                    const closingSpeed = racer.speed - otherSpeed;
                    if (closingSpeed > -1.5 || ds < 16.0) {
                        // Pick open passing lane staying comfortably inside asphalt margins [-5.5 .. +5.5]
                        const spaceLeft = (otherOffset - (-5.8));
                        const spaceRight = (5.8 - otherOffset);
                        let passSign;
                        if (Math.abs(dd) > 0.35) {
                            passSign = dd > 0 ? -1.0 : 1.0;
                            if (passSign < 0 && spaceLeft < 2.6 && spaceRight >= 2.6) passSign = 1.0;
                            if (passSign > 0 && spaceRight < 2.6 && spaceLeft >= 2.6) passSign = -1.0;
                        } else {
                            passSign = spaceLeft >= spaceRight ? -1.0 : 1.0;
                        }
                        const passWidth = 3.1 + racer.aggression * 0.85;
                        const candidateOffset = clamp(otherOffset + passSign * passWidth, -5.6, 5.6) - (surf.racingOffset + racer.preferredOffset * 0.35);
                        if (Math.abs(candidateOffset) > Math.abs(targetOvertake)) {
                            targetOvertake = candidateOffset;
                        }
                    }

                    // Follow/brake envelope so AI never rams rear bumper of slower car!
                    const safeHeadway = 5.4 + Math.max(0, racer.speed * 0.16);
                    if (Math.abs(dd) < 2.35 && ds < safeHeadway + 4.0) {
                        if (ds < closestBlockingDist) {
                            closestBlockingDist = ds;
                            closestBlockingSpeed = otherSpeed;
                        }
                    }
                }
            }

            // Side-by-side clean racing room
            if (Math.abs(ds) < 6.0 && dist2D < 4.2 && Math.abs(dd) < 2.75) {
                const pushDir = racer.lateralOffset >= otherOffset ? 1.0 : -1.0;
                const pen = 2.75 - Math.abs(dd);
                sideYield += pushDir * clamp(pen * 1.15, 0.0, 2.2);
            }

            // Emergency close-range braking if directly overlapping ahead
            if (ds > 0.0 && ds < (racer.radius + otherRadius + 3.2) && Math.abs(dd) < 2.2) {
                closestBlockingDist = Math.min(closestBlockingDist, ds);
                closestBlockingSpeed = Math.min(closestBlockingSpeed, otherSpeed * 0.85);
            }
        };

        for (let j = 0; j < racers.length; j++) {
            const other = racers[j];
            if (other === racer) continue;
            checkTrafficCar(other.x, other.z, other.arcDist, other.lateralOffset, other.speed, other.radius);
        }

        if (playerState && typeof playerState.x === 'number' && typeof playerState.z === 'number' && !playerState.isWalking) {
            const pSurf = queryTrackSurface(playerState.x, playerState.z, _playerSurfScratch);
            const pSpeed = typeof playerState.speed === 'number'
                ? Math.abs(playerState.speed)
                : (typeof playerState.vx === 'number' ? Math.abs(playerState.vx) : 0.0);
            checkTrafficCar(
                playerState.x,
                playerState.z,
                pSurf.arcDist,
                pSurf.signedOffset,
                pSpeed,
                playerState.radius || CIRCUIT_CONSTANTS.CAR_COLLISION_RADIUS
            );
        }

        // Apply traffic braking cap if blocked ahead
        if (closestBlockingDist < 12.0) {
            const gapRatio = clamp((closestBlockingDist - 4.8) / 7.2, 0.0, 1.0);
            const safeTrafficSpeed = Math.max(0.0, closestBlockingSpeed * (0.72 + 0.28 * gapRatio));
            desiredSpeed = Math.min(desiredSpeed, safeTrafficSpeed);
        }

        racer.overtakeOffset += (targetOvertake + sideYield - racer.overtakeOffset) * expAlpha(4.8, dt);

        // 3. Lookahead Steering Point along Circuit Racing Line
        const lookSamples = clamp(Math.round(9 + racer.speed * 0.34), 9, 32);
        const sTarget = TRACK_SAMPLES[(surf.sampleIndex + lookSamples) % SAMPLE_COUNT];
        const baseOffset = sTarget.racingOffset + racer.preferredOffset * 0.35;
        const clampedOffset = clamp(baseOffset + racer.overtakeOffset, -5.8, 5.8);

        const targetX = sTarget.position.x + sTarget.binormal.x * clampedOffset;
        const targetZ = sTarget.position.z + sTarget.binormal.z * clampedOffset;

        const dx = targetX - racer.x;
        const dz = targetZ - racer.z;
        const desiredYaw = Math.atan2(-dx, -dz);
        const yawErr = wrapAngle(desiredYaw - racer.yaw);

        const speedSteerCap = clamp(CIRCUIT_CONSTANTS.MAX_STEER / (1.0 + Math.pow((racer.speed * 3.6) / 60.0, 1.15)), 0.055, CIRCUIT_CONSTANTS.MAX_STEER);
        const targetSteer = clamp(yawErr * 1.15, -speedSteerCap, speedSteerCap);
        racer.steerAngle += (targetSteer - racer.steerAngle) * expAlpha(12.0, dt);

        // Smooth physical yaw tracking with strong GT3 front-end grip authority
        const maxPhysYawRate = (1.72 * gripMult * GRAVITY) / Math.max(3.5, racer.speed);
        const desiredYawRate = clamp(yawErr * 5.2, -maxPhysYawRate, maxPhysYawRate);
        racer.yaw = wrapAngle(racer.yaw + desiredYawRate * dt);

        // 4. Longitudinal Throttle / Braking Acceleration Solver
        const speedErr = desiredSpeed - racer.speed;
        const prevSpeed = racer.speed;
        let ax = 0.0;

        if (speedErr > 0.4) {
            const throttleCmd = clamp(speedErr / 4.0, 0.14, 1.0);
            racer.throttle = throttleCmd;
            racer.braking = 0.0;
            // Realistic GT3 acceleration curve: ~10.6 m/s^2 low speed tapering smoothly at >250 km/h
            const speedNorm = racer.speed / 95.0;
            const maxAccel = (10.6 * (1.0 - 0.68 * speedNorm * speedNorm)) * (0.75 + 0.25 * gripMult);
            ax = throttleCmd * Math.max(1.8, maxAccel);
        } else if (speedErr < -0.6) {
            const brakeCmd = clamp((-speedErr - 0.5) / 5.0, 0.08, 1.0);
            racer.throttle = 0.0;
            racer.braking = brakeCmd;
            const maxDecel = 15.8 * gripMult;
            ax = -brakeCmd * maxDecel;
        } else {
            racer.throttle = 0.15;
            racer.braking = 0.0;
            ax = speedErr * 1.2;
        }

        racer.speed = clamp(racer.speed + ax * dt, 0.0, racer.topSpeed);
        racer.speedMs = racer.speed;
        racer.speedKmh = Math.round(racer.speed * 3.6);

        // Advance world position along car forward (-sin(yaw), -cos(yaw))
        const fwdX = -Math.sin(racer.yaw);
        const fwdZ = -Math.cos(racer.yaw);
        racer.vx = fwdX * racer.speed;
        racer.vz = fwdZ * racer.speed;
        racer.x += racer.vx * dt;
        racer.z += racer.vz * dt;

        // 5. Update chassis dynamics visuals (wheel spin, front steer, brake dive, body roll)
        racer.wheelRoll -= (racer.speed * dt) / VEHICLE_SPECS.wheelRadius;
        const lonG = ((racer.speed - prevSpeed) / Math.max(0.001, dt)) / GRAVITY;
        const latG = (racer.speed * desiredYawRate) / GRAVITY;
        const targetSuspPitch = clamp(lonG * 0.026, -0.042, 0.032);
        const targetSuspRoll = clamp(-latG * 0.030, -0.050, 0.050);
        racer.suspPitch += (targetSuspPitch - racer.suspPitch) * expAlpha(12.0, dt);
        racer.suspRoll += (targetSuspRoll - racer.suspRoll) * expAlpha(12.0, dt);

        applyRacerLightsVisuals(racer, headlightsOn, dt);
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
                        a.speed *= 0.94;
                        b.speed *= 0.94;
                    }
                }
            }
        }

        // Player separation + solid-world barrier & building collision clamping
        const playerActive = playerState && typeof playerState.x === 'number' && typeof playerState.z === 'number' && !playerState.isWalking;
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
                const minDist = r.radius + pRad;
                const dSq = dx * dx + dz * dz;
                if (dSq > 1e-8 && dSq < minDist * minDist) {
                    const dist = Math.sqrt(dSq);
                    const nx = dx / dist;
                    const nz = dz / dist;
                    const pen = minDist - dist;
                    r.x += nx * pen;
                    r.z += nz * pen;
                    r.speed *= 0.90;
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
