/**
 * @file src/contracts.js
 * @description Shared geometry, spatial queries, terrain heightfield, vehicle/track constants,
 * presets, collision solvers, event bus, and Wave 2 module contracts for Apex Sovereign GT.
 *
 * Coordinate System Conventions (Three.js right-handed Y-up):
 * - World Up: +Y
 * - CarRoot Local Forward: -Z (Left: -X, Right: +X, Up: +Y)
 * - Track Tangent: Forward driving direction along the circuit (on Pit Straight: (0, 0, -1))
 * - Track Binormal: cross(tangent, UP).normalize() -> Right side of track (+X on Pit Straight)
 * - Signed Offset `d`: dot(pos - closestTrackPoint, binormal) -> d > 0 is Right/Inside, d < 0 is Left/Outside
 *
 * Wheelbase & Ground Contact Fix:
 * - Wheelbase = 2.650m (lf = 1.155m front at z=-1.155, lr = 1.495m rear at z=+1.495)
 * - Wheel radius = 0.358m; wheel pivot Y = 0.358m -> carRoot.position.y MUST equal queryTrackSurface().groundY
 *   so tires rest flush on the road surface with zero clipping.
 */

import * as THREE from '../lib/three.module.min.js';

// ============================================================================
// 1. CIRCUIT, VEHICLE & SIMULATION CONSTANTS
// ============================================================================

export const CIRCUIT_CONSTANTS = Object.freeze({
    TRACK_WIDTH: 15.0,
    HALF_TRACK_WIDTH: 7.5,
    KERB_WIDTH: 1.25,
    KERB_OUTER_OFFSET: 8.75,
    BARRIER_OFFSET: 11.2,
    TOTAL_LAPS: 3,
    MAX_STEER: 0.48,

    // Pit lane & paddock layout (inside/+X side of main straight)
    PIT_WIDTH: 5.6,
    PIT_HALF_WIDTH: 2.8,
    PIT_CENTER_X: 12.6,
    PIT_WALL_X: 9.25,
    PIT_WALL_HALF_THICKNESS: 0.35,
    PIT_WALL_START_Z: 28.0,
    PIT_WALL_END_Z: -112.0,
    PIT_OUTER_BARRIER_X: 17.6,
    PIT_ENTRY_Z: 74.0,
    PIT_EXIT_Z: -174.0,
    SPEED_LIMIT_PIT_KMH: 80,

    // Lookup resolution & race sectors
    SAMPLE_COUNT: 1200,
    PIT_SAMPLE_COUNT: 160,
    SECTOR_COUNT: 3,
    SECTOR_FRACTIONS: Object.freeze([0.0, 0.34, 0.68]),

    // Start grid & entity dimensions
    START_LINE_Z: 0.0,
    PLAYER_SPAWN: Object.freeze({ x: 0.0, y: 0.0, z: 40.0, yaw: 0.0 }),
    WALKER_SPAWN_OFFSET: Object.freeze({ x: -1.75, y: 0.0, z: -0.15 }),
    DOOR_OFFSET: Object.freeze({ x: -1.05, y: 0.0, z: -0.15 }),
    CAR_COLLISION_RADIUS: 1.35,
    WALKER_RADIUS: 0.42,
    TERRAIN_BLEND_OUTER: 43.2
});

export const VEHICLE_SPECS = Object.freeze({
    mass: 1485,
    Iz: 2450,
    wheelbase: 2.650,
    lf: 1.155,
    lr: 1.495,
    trackWidth: 1.672,
    wheelRadius: 0.358,
    cgHeight: 0.42,
    halfWidth: 1.02,
    halfLength: 2.28,
    gearRatios: Object.freeze([0, 3.08, 2.18, 1.63, 1.29, 1.03, 0.84, 0.69]),
    finalDrive: 4.10,
    idleRpm: 950,
    redlineRpm: 8850,
    pivots: Object.freeze({
        FL: Object.freeze([-0.843, 0.358, -1.155]),
        FR: Object.freeze([ 0.829, 0.361, -1.155]),
        RL: Object.freeze([-0.821, 0.358,  1.495]),
        RR: Object.freeze([ 0.824, 0.358,  1.496])
    }),
    engineHoodPivot: Object.freeze([0, 0.95, 0.46]),
    frontHoodPivot: Object.freeze([0, 0.81, -0.86]),
    exhaustFlamesPos: Object.freeze([0, 0.32, 2.26]),
    cockpitEyePos: Object.freeze([-0.346, 1.045, 0.068]),
    steeringWheelPos: Object.freeze([-0.346, 0.7989, -0.3457]),
    visualSteerScale: 1.65
});

// ============================================================================
// 2. MATHEMATICAL HELPERS
// ============================================================================

function clamp(v, minVal, maxVal) {
    return v < minVal ? minVal : (v > maxVal ? maxVal : v);
}

function smoothstep(edge0, edge1, x) {
    const t = clamp((x - edge0) / (edge1 - edge0), 0.0, 1.0);
    return t * t * (3.0 - 2.0 * t);
}

function smootherstep(edge0, edge1, x) {
    const t = clamp((x - edge0) / (edge1 - edge0), 0.0, 1.0);
    return t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
}

// ============================================================================
// 3. GRAND PRIX CIRCUIT & PIT LANE SPLINES
// ============================================================================

const BASE_CIRCUIT_CONTROL_POINTS_2D = [
    new THREE.Vector3(0,   0,   0),     // Start/Finish line (t = 0)
    new THREE.Vector3(0,   0, -45),
    new THREE.Vector3(0,   0, -95),
    new THREE.Vector3(0,   0, -145),
    new THREE.Vector3(0,   0, -182),
    new THREE.Vector3(6,   0, -218),
    new THREE.Vector3(24,  0, -256),
    new THREE.Vector3(64,  0, -296),
    new THREE.Vector3(122, 0, -314),    // Northern crest apex (+4.5m)
    new THREE.Vector3(188, 0, -292),
    new THREE.Vector3(236, 0, -238),
    new THREE.Vector3(226, 0, -158),    // Eastern S-curve entry
    new THREE.Vector3(266, 0,  -78),    // Eastern S-curve apex
    new THREE.Vector3(244, 0,    8),    // Eastern S-curve exit
    new THREE.Vector3(206, 0,   92),
    new THREE.Vector3(150, 0,  154),
    new THREE.Vector3(80,  0,  184),    // Southern parabolic sweeper
    new THREE.Vector3(4,   0,  180),
    new THREE.Vector3(-38, 0,  148),
    new THREE.Vector3(-34, 0,  108),    // Final corner onto pit straight
    new THREE.Vector3(-8,  0,   82),
    new THREE.Vector3(0,   0,   64),
    new THREE.Vector3(0,   0,   44),    // Dead-straight alignment through Z=+40 spawn
    new THREE.Vector3(0,   0,   22)
];

function buildUndulatingTrackCurve() {
    const flatCurve = new THREE.CatmullRomCurve3(BASE_CIRCUIT_CONTROL_POINTS_2D, true, 'centripetal', 0.5);
    flatCurve.arcLengthDivisions = CIRCUIT_CONSTANTS.SAMPLE_COUNT;

    // Resample densely to bake an overshoot-free C2 elevation profile directly into the 3D spline
    const M = 180;
    const pts3d = flatCurve.getSpacedPoints(M);
    pts3d.pop(); // closed curve: remove duplicate endpoint

    for (let i = 0; i < pts3d.length; i++) {
        const u = i / pts3d.length;
        let y = 0.0;
        // Pit straight (u in [0..0.14] and [0.77..1.0)) stays flat at y = 0.0m;
        // North Turn 1 climbs to +4.50m crest (u ~ 0.28), then undulates smoothly through Esses back to 0.0m
        if (u > 0.14 && u < 0.77) {
            const rise = smootherstep(0.14, 0.28, u);
            const fall = 1.0 - smootherstep(0.28, 0.77, u);
            const baseCrest = 4.44 * (u < 0.28 ? rise : fall);
            const sMask = smootherstep(0.32, 0.40, u) * (1.0 - smootherstep(0.67, 0.76, u));
            const sWave = 0.52 * Math.sin((u - 0.32) * Math.PI * 5.0) * sMask;
            y = Math.max(0.0, baseCrest + sWave);
        }
        pts3d[i].y = y;
    }

    const curve3d = new THREE.CatmullRomCurve3(pts3d, true, 'centripetal', 0.5);
    curve3d.arcLengthDivisions = CIRCUIT_CONSTANTS.SAMPLE_COUNT;
    return curve3d;
}

export const trackCurve = buildUndulatingTrackCurve();
export const TRACK_LENGTH = trackCurve.getLength();

export const pitLaneCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0.0,  0.0,   74.0),   // Pit entry diverge from main straight
    new THREE.Vector3(3.4,  0.0,   58.0),
    new THREE.Vector3(9.8,  0.0,   42.0),
    new THREE.Vector3(12.6, 0.0,   24.0),   // Parallel pit lane straight (X = +12.6m)
    new THREE.Vector3(12.6, 0.0,    0.0),
    new THREE.Vector3(12.6, 0.0,  -50.0),
    new THREE.Vector3(12.6, 0.0, -108.0),
    new THREE.Vector3(11.4, 0.0, -130.0),
    new THREE.Vector3(5.4,  0.0, -152.0),
    new THREE.Vector3(0.0,  0.0, -174.0)    // Pit exit merge onto main straight
], false, 'centripetal', 0.5);
pitLaneCurve.arcLengthDivisions = 300;
export const PIT_LENGTH = pitLaneCurve.getLength();

// ============================================================================
// 4. PRE-SAMPLED TRACK & PIT LOOKUP TABLES (N = 1200)
// ============================================================================

/**
 * @typedef {Object} TrackSample
 * @property {number} index
 * @property {THREE.Vector3} position
 * @property {THREE.Vector3} tangent
 * @property {THREE.Vector3} binormal
 * @property {number} curvature - Signed horizontal curvature (rad/m, + = right turn, - = left turn)
 * @property {number} arcDist - Cumulative arc length from Start/Finish (m)
 * @property {number} s - Alias for arcDist (m)
 * @property {number} trackT - Normalized curve parameter [0, 1)
 * @property {number} t - Alias for trackT [0, 1)
 * @property {number} groundY - Road elevation Y (m)
 * @property {number} slope - Vertical slope dy/ds
 * @property {number} racingOffset - Ideal racing line lateral offset d (m)
 * @property {number} targetSpeed - Grip-limited corner target speed (m/s)
 */

const WORLD_UP = new THREE.Vector3(0, 1, 0);

function buildTrackSamples() {
    const N = CIRCUIT_CONSTANTS.SAMPLE_COUNT;
    const rawPts = new Array(N);
    const samples = new Array(N);
    const dsApprox = TRACK_LENGTH / N;

    for (let i = 0; i < N; i++) {
        rawPts[i] = trackCurve.getPointAt(i / N);
    }

    // First pass: positions, tangents, binormals, arc lengths
    let cumulativeS = 0.0;
    for (let i = 0; i < N; i++) {
        const pPrev = rawPts[(i + N - 1) % N];
        const pCurr = rawPts[i];
        const pNext = rawPts[(i + 1) % N];

        if (i > 0) {
            cumulativeS += rawPts[i - 1].distanceTo(pCurr);
        }

        const tangent = new THREE.Vector3().subVectors(pNext, pPrev).normalize();
        const binormal = new THREE.Vector3().crossVectors(tangent, WORLD_UP).normalize();
        const trackT = cumulativeS / TRACK_LENGTH;

        samples[i] = {
            index: i,
            position: pCurr,
            tangent,
            binormal,
            curvature: 0.0,
            arcDist: cumulativeS,
            s: cumulativeS,
            trackT,
            t: trackT,
            groundY: pCurr.y,
            slope: tangent.y,
            racingOffset: 0.0,
            targetSpeed: 88.0
        };
    }

    // Second pass: signed horizontal curvature & grip-limited target speeds
    const rawCurvature = new Float64Array(N);
    for (let i = 0; i < N; i++) {
        const tPrev = samples[(i + N - 2) % N].tangent;
        const tNext = samples[(i + 2) % N].tangent;
        const bn = samples[i].binormal;
        const dtDotB = (tNext.x - tPrev.x) * bn.x + (tNext.z - tPrev.z) * bn.z;
        const kappa = dtDotB / (4.0 * dsApprox);
        rawCurvature[i] = kappa;
        samples[i].curvature = kappa;
    }

    // Third pass: Mexican-hat (DoG) racing line offset (swing outside on entry/exit, clip apex inside)
    function cyclicBoxSmooth(arr, radius) {
        const out = new Float64Array(N);
        const inv = 1.0 / (radius * 2 + 1);
        for (let i = 0; i < N; i++) {
            let sum = 0.0;
            for (let k = -radius; k <= radius; k++) {
                sum += arr[(i + k + N) % N];
            }
            out[i] = sum * inv;
        }
        return out;
    }

    const narrowK = cyclicBoxSmooth(rawCurvature, 8);
    const wideK = cyclicBoxSmooth(rawCurvature, 36);
    const gLatMax = 1.52 * 9.81;

    for (let i = 0; i < N; i++) {
        const apexSig = 1.70 * narrowK[i] - 0.90 * wideK[i];
        samples[i].racingOffset = clamp(apexSig * 145.0, -4.6, 4.6);

        // Look ahead slightly for corner braking speed calculation
        let maxAbsK = Math.abs(narrowK[i]);
        for (let look = 1; look <= 14; look++) {
            const kAhead = Math.abs(narrowK[(i + look) % N]);
            if (kAhead > maxAbsK) maxAbsK = kAhead;
        }
        const speedLim = Math.sqrt(gLatMax / Math.max(maxAbsK, 0.0018));
        samples[i].targetSpeed = clamp(speedLim, 24.0, 92.0);
    }

    return samples;
}

/** @type {TrackSample[]} */
export const TRACK_SAMPLES = buildTrackSamples();

export const TRACK_LOOKUP = Object.freeze({
    count: CIRCUIT_CONSTANTS.SAMPLE_COUNT,
    length: TRACK_LENGTH,
    samples: TRACK_SAMPLES
});

function buildPitSamples() {
    const NP = CIRCUIT_CONSTANTS.PIT_SAMPLE_COUNT;
    const rawPts = new Array(NP);
    const samples = new Array(NP);
    for (let i = 0; i < NP; i++) {
        rawPts[i] = pitLaneCurve.getPointAt(i / (NP - 1));
    }
    let s = 0.0;
    for (let i = 0; i < NP; i++) {
        if (i > 0) s += rawPts[i - 1].distanceTo(rawPts[i]);
        const pPrev = rawPts[Math.max(0, i - 1)];
        const pNext = rawPts[Math.min(NP - 1, i + 1)];
        const tangent = new THREE.Vector3().subVectors(pNext, pPrev).normalize();
        const binormal = new THREE.Vector3().crossVectors(tangent, WORLD_UP).normalize();
        const t = i / (NP - 1);
        samples[i] = {
            index: i,
            position: rawPts[i],
            tangent,
            binormal,
            arcDist: s,
            t,
            groundY: rawPts[i].y
        };
    }
    return samples;
}

export const PIT_SAMPLES = buildPitSamples();

export const SECTOR_GATES = Object.freeze(
    CIRCUIT_CONSTANTS.SECTOR_FRACTIONS.map((frac, idx) => {
        const sampleIdx = Math.floor(frac * CIRCUIT_CONSTANTS.SAMPLE_COUNT) % CIRCUIT_CONSTANTS.SAMPLE_COUNT;
        const s = TRACK_SAMPLES[sampleIdx];
        return Object.freeze({
            sector: idx + 1,
            name: idx === 0 ? 'Start / Finish (Sector 1)' : `Sector ${idx + 1} Split`,
            trackT: s.trackT,
            arcDist: s.arcDist,
            position: s.position.clone(),
            tangent: s.tangent.clone(),
            binormal: s.binormal.clone()
        });
    })
);

export const RACING_LINE_WAYPOINTS = Object.freeze(
    Array.from({ length: 120 }, (_, k) => {
        const idx = (k * 10) % CIRCUIT_CONSTANTS.SAMPLE_COUNT;
        const s = TRACK_SAMPLES[idx];
        const wx = s.position.x + s.binormal.x * s.racingOffset;
        const wz = s.position.z + s.binormal.z * s.racingOffset;
        return Object.freeze({
            index: k,
            trackT: s.trackT,
            arcDist: s.arcDist,
            x: wx,
            y: s.groundY,
            z: wz,
            tangentX: s.tangent.x,
            tangentZ: s.tangent.z,
            binormalX: s.binormal.x,
            binormalZ: s.binormal.z,
            signedOffset: s.racingOffset,
            curvature: s.curvature,
            targetSpeed: s.targetSpeed
        });
    })
);

// ============================================================================
// 5. STATIC COLLIDERS (SHARED BY ENVIRONMENT VISUALS & COLLISION SOLVER)
// ============================================================================

export const STATIC_COLLIDERS = Object.freeze([
    Object.freeze({
        id: 'grandstand_main',
        type: 'building',
        minX: -36.5, maxX: -19.2,
        minZ: -102.0, maxZ: -18.0
    }),
    Object.freeze({
        id: 'pit_garages_complex',
        type: 'building',
        minX: 18.2, maxX: 29.0,
        minZ: -112.0, maxZ: 28.0
    }),
    Object.freeze({
        id: 'gantry_pillar_left',
        type: 'building',
        minX: -10.6, maxX: -9.1,
        minZ: -0.7, maxZ: 0.7
    }),
    Object.freeze({
        id: 'gantry_pillar_right',
        type: 'building',
        minX: 8.9, maxX: 9.6,
        minZ: -0.7, maxZ: 0.7
    })
]);

// ============================================================================
// 6. EXACT O(1) SPATIAL ACCELERATION GRID & TRACK SURFACE QUERIES (ZERO GC)
// ============================================================================

const GRID_CELL_SIZE = 16.0;
const GRID_MIN_X = -96.0;
const GRID_MIN_Z = -368.0;
const GRID_COLS = 26; // covers [-96 .. +320]
const GRID_ROWS = 38; // covers [-368 .. +240]

function pointToSegmentDistSq2D(px, pz, ax, az, bx, bz) {
    const abx = bx - ax;
    const abz = bz - az;
    const lenSq = abx * abx + abz * abz;
    if (lenSq < 1e-10) {
        const dx = px - ax;
        const dz = pz - az;
        return dx * dx + dz * dz;
    }
    let u = ((px - ax) * abx + (pz - az) * abz) / lenSq;
    if (u < 0.0) u = 0.0;
    else if (u > 1.0) u = 1.0;
    const cx = ax + abx * u;
    const cz = az + abz * u;
    const dx = px - cx;
    const dz = pz - cz;
    return dx * dx + dz * dz;
}

function buildSpatialGrid() {
    const N = CIRCUIT_CONSTANTS.SAMPLE_COUNT;
    const cells = new Array(GRID_COLS * GRID_ROWS);
    const halfDiag = Math.SQRT2 * (GRID_CELL_SIZE * 0.5);
    const twoDiag = 2.0 * halfDiag;

    for (let r = 0; r < GRID_ROWS; r++) {
        const cz = GRID_MIN_Z + (r + 0.5) * GRID_CELL_SIZE;
        for (let c = 0; c < GRID_COLS; c++) {
            const cx = GRID_MIN_X + (c + 0.5) * GRID_CELL_SIZE;

            let minDist = Infinity;
            for (let i = 0; i < N; i++) {
                const a = TRACK_SAMPLES[i].position;
                const b = TRACK_SAMPLES[(i + 1) % N].position;
                const d = Math.sqrt(pointToSegmentDistSq2D(cx, cz, a.x, a.z, b.x, b.z));
                if (d < minDist) minDist = d;
            }

            // Triangle-inequality bound guarantees the true nearest segment is always in this cell's list
            const cutoff = minDist + twoDiag;
            const list = [];
            for (let i = 0; i < N; i++) {
                const a = TRACK_SAMPLES[i].position;
                const b = TRACK_SAMPLES[(i + 1) % N].position;
                const d = Math.sqrt(pointToSegmentDistSq2D(cx, cz, a.x, a.z, b.x, b.z));
                if (d <= cutoff) list.push(i);
            }
            cells[r * GRID_COLS + c] = new Uint16Array(list);
        }
    }
    return cells;
}

const SPATIAL_GRID = buildSpatialGrid();

// Internal zero-allocation result buffers for spatial lookups
const _closestSegScratch = { segIdx: 0, segU: 0.0, distSq: 0.0, cx: 0.0, cz: 0.0 };
const _pitScratch = { segIdx: 0, segU: 0.0, dist: 0.0, signedOffset: 0.0, t: 0.0, y: 0.0 };
const _defaultSurfaceOut = {};
const _terrainSurfaceScratch = {};
const _collisionSurfaceScratch = {};
const _defaultCollisionOut = { collided: false, normalX: 0, normalZ: 0, penetration: 0, hitType: 'none' };

function findClosestTrackSegment(x, z, out) {
    const N = CIRCUIT_CONSTANTS.SAMPLE_COUNT;
    const col = Math.floor((x - GRID_MIN_X) / GRID_CELL_SIZE);
    const row = Math.floor((z - GRID_MIN_Z) / GRID_CELL_SIZE);

    let bestIdx = 0;
    let bestU = 0.0;
    let bestDistSq = Infinity;
    let bestCx = 0.0;
    let bestCz = 0.0;

    if (col >= 0 && col < GRID_COLS && row >= 0 && row < GRID_ROWS) {
        const candidates = SPATIAL_GRID[row * GRID_COLS + col];
        for (let k = 0; k < candidates.length; k++) {
            const i = candidates[k];
            const a = TRACK_SAMPLES[i].position;
            const b = TRACK_SAMPLES[(i + 1) % N].position;
            const abx = b.x - a.x;
            const abz = b.z - a.z;
            const lenSq = abx * abx + abz * abz;
            let u = lenSq > 1e-10 ? ((x - a.x) * abx + (z - a.z) * abz) / lenSq : 0.0;
            if (u < 0.0) u = 0.0;
            else if (u > 1.0) u = 1.0;
            const cx = a.x + abx * u;
            const cz = a.z + abz * u;
            const dx = x - cx;
            const dz = z - cz;
            const dSq = dx * dx + dz * dz;
            if (dSq < bestDistSq) {
                bestDistSq = dSq;
                bestIdx = i;
                bestU = u;
                bestCx = cx;
                bestCz = cz;
            }
        }
    } else {
        // Coarse-to-fine fallback for coordinates far outside the circuit AABB
        const stride = 15;
        let coarseIdx = 0;
        let coarseBestSq = Infinity;
        for (let i = 0; i < N; i += stride) {
            const p = TRACK_SAMPLES[i].position;
            const dx = x - p.x;
            const dz = z - p.z;
            const dSq = dx * dx + dz * dz;
            if (dSq < coarseBestSq) {
                coarseBestSq = dSq;
                coarseIdx = i;
            }
        }
        const windowHalf = 20;
        for (let offset = -windowHalf; offset <= windowHalf; offset++) {
            const i = (coarseIdx + offset + N) % N;
            const a = TRACK_SAMPLES[i].position;
            const b = TRACK_SAMPLES[(i + 1) % N].position;
            const abx = b.x - a.x;
            const abz = b.z - a.z;
            const lenSq = abx * abx + abz * abz;
            let u = lenSq > 1e-10 ? ((x - a.x) * abx + (z - a.z) * abz) / lenSq : 0.0;
            if (u < 0.0) u = 0.0;
            else if (u > 1.0) u = 1.0;
            const cx = a.x + abx * u;
            const cz = a.z + abz * u;
            const dx = x - cx;
            const dz = z - cz;
            const dSq = dx * dx + dz * dz;
            if (dSq < bestDistSq) {
                bestDistSq = dSq;
                bestIdx = i;
                bestU = u;
                bestCx = cx;
                bestCz = cz;
            }
        }
    }

    out.segIdx = bestIdx;
    out.segU = bestU;
    out.distSq = bestDistSq;
    out.cx = bestCx;
    out.cz = bestCz;
    return out;
}

function findClosestPitSegment(x, z, out) {
    const NP = PIT_SAMPLES.length;
    let bestIdx = 0;
    let bestU = 0.0;
    let bestDistSq = Infinity;
    let bestCx = 0.0;
    let bestCz = 0.0;

    for (let i = 0; i < NP - 1; i++) {
        const a = PIT_SAMPLES[i].position;
        const b = PIT_SAMPLES[i + 1].position;
        const abx = b.x - a.x;
        const abz = b.z - a.z;
        const lenSq = abx * abx + abz * abz;
        let u = lenSq > 1e-10 ? ((x - a.x) * abx + (z - a.z) * abz) / lenSq : 0.0;
        if (u < 0.0) u = 0.0;
        else if (u > 1.0) u = 1.0;
        const cx = a.x + abx * u;
        const cz = a.z + abz * u;
        const dx = x - cx;
        const dz = z - cz;
        const dSq = dx * dx + dz * dz;
        if (dSq < bestDistSq) {
            bestDistSq = dSq;
            bestIdx = i;
            bestU = u;
            bestCx = cx;
            bestCz = cz;
        }
    }

    const sA = PIT_SAMPLES[bestIdx];
    const sB = PIT_SAMPLES[bestIdx + 1];
    const bnx = sA.binormal.x + (sB.binormal.x - sA.binormal.x) * bestU;
    const bnz = sA.binormal.z + (sB.binormal.z - sA.binormal.z) * bestU;
    const bnLen = Math.hypot(bnx, bnz) || 1.0;

    out.segIdx = bestIdx;
    out.segU = bestU;
    out.dist = Math.sqrt(bestDistSq);
    out.signedOffset = ((x - bestCx) * bnx + (z - bestCz) * bnz) / bnLen;
    out.t = sA.t + (sB.t - sA.t) * bestU;
    out.y = sA.groundY + (sB.groundY - sA.groundY) * bestU;
    return out;
}

/**
 * Analytical rolling Tuscan hills surrounding the circuit, smoothly flattened across
 * the entire Pit Straight / Grandstand / Pit Garages paddock pad so structures sit at y = 0.0m.
 * @param {number} x
 * @param {number} z
 * @returns {number}
 */
function analyticalOuterTerrainHeight(x, z) {
    // Keep the entire pit straight, paddock, pit lane, and grandstand dead-flat at y = 0.0m
    const paddockDist = Math.hypot(x, (z + 45.0) * 0.55);
    const paddockMask = smootherstep(36.0, 96.0, paddockDist);

    const n1 = Math.sin(x * 0.011 + 0.4) * Math.cos(z * 0.010 - 0.3) * 2.2;
    const n2 = Math.sin(x * 0.024 - z * 0.019) * 0.85;

    const dx = x - 110.0;
    const dz = z + 65.0;
    const radial = Math.hypot(dx, dz);
    const ridge = smoothstep(245.0, 540.0, radial) * (14.5 + 5.5 * Math.sin(Math.atan2(dz, dx) * 3.0 + 0.7));

    return Math.max(-0.6, (n1 + n2) * paddockMask + ridge);
}

/**
 * Queries the closest circuit/pit-lane point, surface material classification,
 * signed lateral offset, orientation basis, curvature, progress, and exact C2-continuous groundY.
 * Zero GC allocation when caller passes a reusable `outObj`.
 *
 * @param {number} x - World X coordinate (m)
 * @param {number} z - World Z coordinate (m)
 * @param {TrackSurfaceQueryResult} [outObj] - Optional reusable output object
 * @returns {TrackSurfaceQueryResult}
 */
export function queryTrackSurface(x, z, outObj = _defaultSurfaceOut) {
    const N = CIRCUIT_CONSTANTS.SAMPLE_COUNT;
    const seg = findClosestTrackSegment(x, z, _closestSegScratch);
    const iA = seg.segIdx;
    const iB = (iA + 1) % N;
    const u = seg.segU;
    const sA = TRACK_SAMPLES[iA];
    const sB = TRACK_SAMPLES[iB];

    const trackY = sA.groundY + (sB.groundY - sA.groundY) * u;

    let tx = sA.tangent.x + (sB.tangent.x - sA.tangent.x) * u;
    let ty = sA.tangent.y + (sB.tangent.y - sA.tangent.y) * u;
    let tz = sA.tangent.z + (sB.tangent.z - sA.tangent.z) * u;
    const tLen = Math.hypot(tx, ty, tz) || 1.0;
    tx /= tLen; ty /= tLen; tz /= tLen;

    // Binormal = normalize(tangent x UP) = normalize(-tz, 0, tx)
    const bnLen = Math.hypot(tx, tz) || 1.0;
    const bnx = -tz / bnLen;
    const bnz = tx / bnLen;

    const dx = x - seg.cx;
    const dz = z - seg.cz;
    const d = dx * bnx + dz * bnz;
    const absD = Math.abs(d);

    const curvature = sA.curvature + (sB.curvature - sA.curvature) * u;
    const segArcLen = (iB === 0 ? TRACK_LENGTH : sB.arcDist) - sA.arcDist;
    let arcDist = sA.arcDist + segArcLen * u;
    if (arcDist >= TRACK_LENGTH) arcDist -= TRACK_LENGTH;
    const trackT = arcDist / TRACK_LENGTH;

    const racingOffset = sA.racingOffset + (sB.racingOffset - sA.racingOffset) * u;
    const targetSpeed = sA.targetSpeed + (sB.targetSpeed - sA.targetSpeed) * u;

    // Pit lane proximity check (fast AABB guard skips 95%+ of calls)
    let onPit = false;
    let pitOffset = 0.0;
    let pitT = 0.0;
    let effectiveRoadDist = absD;

    const inPitAABB = (x > -2.0 && x < 26.0 && z > -182.0 && z < 82.0);
    if (inPitAABB) {
        const pit = findClosestPitSegment(x, z, _pitScratch);
        pitOffset = pit.signedOffset;
        pitT = pit.t;
        if (pit.dist <= CIRCUIT_CONSTANTS.PIT_HALF_WIDTH) {
            onPit = true;
        }
        // Keep pit lane and paddock apron ground flat at pitY (0.0m)
        const pitRoadDist = pit.dist + (CIRCUIT_CONSTANTS.KERB_OUTER_OFFSET - CIRCUIT_CONSTANTS.PIT_HALF_WIDTH);
        if (pitRoadDist < effectiveRoadDist) {
            effectiveRoadDist = pitRoadDist;
        }
    }

    // Surface classification
    const halfW = CIRCUIT_CONSTANTS.HALF_TRACK_WIDTH;
    const kerbOuter = CIRCUIT_CONSTANTS.KERB_OUTER_OFFSET;
    const barrierOff = CIRCUIT_CONSTANTS.BARRIER_OFFSET;
    const inPitApron = (x > 6.5 && x < 24.0 && z > -168.0 && z < 70.0);

    let surfaceType;
    if (absD <= halfW) {
        surfaceType = 'asphalt';
    } else if (onPit) {
        surfaceType = 'pit';
    } else if (absD <= kerbOuter) {
        surfaceType = 'kerb';
    } else if (absD <= barrierOff && !inPitApron && (curvature * d < 0.0) && Math.abs(curvature) > 0.011) {
        surfaceType = 'gravel';
    } else {
        surfaceType = 'grass';
    }

    // C2-smooth ground height blending: exact road height inside |d| <= TRACK_WIDTH/2 + KERB_WIDTH,
    // transitioning smoothly past BARRIER_OFFSET into the analytical countryside terrain
    let groundY = trackY;
    if (effectiveRoadDist > kerbOuter) {
        const blend = smootherstep(kerbOuter, CIRCUIT_CONSTANTS.TERRAIN_BLEND_OUTER, effectiveRoadDist);
        if (blend > 0.0) {
            const outerH = analyticalOuterTerrainHeight(x, z);
            groundY = trackY + (outerH - trackY) * blend;
        }
    }

    // Reuse nested vector objects on outObj with zero heap allocations after first call
    if (!outObj.tangent) outObj.tangent = new THREE.Vector3();
    if (!outObj.binormal) outObj.binormal = new THREE.Vector3();
    if (!outObj.closestPoint) outObj.closestPoint = new THREE.Vector3();

    outObj.tangent.set(tx, ty, tz);
    outObj.binormal.set(bnx, 0.0, bnz);
    outObj.closestPoint.set(seg.cx, trackY, seg.cz);

    outObj.groundY = groundY;
    outObj.surfaceType = surfaceType;
    outObj.signedOffset = d;
    outObj.curvature = curvature;
    outObj.trackT = trackT;
    outObj.arcDist = arcDist;
    outObj.onTrack = absD <= halfW;
    outObj.onPit = onPit && absD > halfW;
    outObj.pitOffset = pitOffset;
    outObj.pitT = pitT;
    outObj.sampleIndex = iA;
    outObj.racingOffset = racingOffset;
    outObj.targetSpeed = targetSpeed;

    return outObj;
}

/**
 * Returns the exact continuous terrain elevation y(x, z) matching queryTrackSurface().groundY
 * across the road, kerbs, pit lane, runoff, barriers, buildings, and surrounding countryside.
 *
 * @param {number} x
 * @param {number} z
 * @returns {number}
 */
export function getTerrainHeight(x, z) {
    return queryTrackSurface(x, z, _terrainSurfaceScratch).groundY;
}

// ============================================================================
// 7. WEATHER PRESETS & DRIVE MODES
// ============================================================================

export const GENERATED_TEXTURES = Object.freeze({
    carbon: Object.freeze({
        diff: 'lib/textures/generated/carbon_diff.png',
        nor: 'lib/textures/generated/carbon_nor.png',
        rough: 'lib/textures/generated/carbon_rough.png'
    }),
    flake: Object.freeze({
        nor: 'lib/textures/generated/flake_nor.png'
    }),
    alcantara: Object.freeze({
        diff: 'lib/textures/generated/alcantara_diff.png',
        nor: 'lib/textures/generated/alcantara_nor.png',
        rough: 'lib/textures/generated/alcantara_rough.png'
    }),
    suit: Object.freeze({
        diff: 'lib/textures/generated/suit_diff.png',
        nor: 'lib/textures/generated/suit_nor.png',
        rough: 'lib/textures/generated/suit_rough.png'
    }),
    puddleMask: 'lib/textures/generated/puddle_mask.png',
    kerb: Object.freeze({
        diff: 'lib/textures/generated/kerb_diff.png',
        nor: 'lib/textures/generated/kerb_nor.png',
        rough: 'lib/textures/generated/kerb_rough.png'
    }),
    foliageLeaf: Object.freeze({
        diff: 'lib/textures/generated/foliage_leaf_diff.png'
    }),
    bark: Object.freeze({
        diff: 'lib/textures/generated/bark_diff.png',
        nor: 'lib/textures/generated/bark_nor.png'
    }),
    rotor: Object.freeze({
        diff: 'lib/textures/generated/rotor_diff.png',
        nor: 'lib/textures/generated/rotor_nor.png',
        rough: 'lib/textures/generated/rotor_rough.png'
    })
});

export const WEATHER_PRESETS = Object.freeze({
    day: Object.freeze({
        id: 'day',
        label: 'Clear Day',
        hdri: 'lib/puresky_2k.hdr',
        envIntensity: 1.08,
        exposure: 1.06,
        sunAzimuth: 140,
        sunElevation: 52,
        sunDir: Object.freeze([0.396, 0.788, -0.472]),
        sunColor: 0xfff5e4,
        sunIntensity: 3.05,
        hemiSkyColor: 0xd9ecff,
        hemiGroundColor: 0x2c3829,
        hemiIntensity: 0.48,
        fogColor: 0xa0b9d4,
        fogDensity: 0.00038,
        skyTint: 0xffffff,
        wetness: 0.0,
        rainIntensity: 0.0,
        gripMultiplier: 1.00,
        headlightsOn: false,
        trackLightsOn: false
    }),
    sunset: Object.freeze({
        id: 'sunset',
        label: 'Golden Sunset',
        hdri: 'lib/sunset_2k.hdr',
        envIntensity: 1.38,
        exposure: 1.00,
        sunAzimuth: 245,
        sunElevation: 11,
        sunDir: Object.freeze([-0.890, 0.191, -0.415]),
        sunColor: 0xff9840,
        sunIntensity: 3.20,
        hemiSkyColor: 0xffc688,
        hemiGroundColor: 0x241712,
        hemiIntensity: 0.38,
        fogColor: 0xa86c4b,
        fogDensity: 0.00034,
        skyTint: 0xffd7b2,
        wetness: 0.24,
        rainIntensity: 0.0,
        gripMultiplier: 0.98,
        headlightsOn: true,
        trackLightsOn: true
    }),
    night: Object.freeze({
        id: 'night',
        label: 'Midnight Circuit',
        hdri: 'lib/night_2k.hdr',
        envIntensity: 0.44,
        exposure: 1.06,
        sunAzimuth: 210,
        sunElevation: 28,
        sunDir: Object.freeze([-0.441, 0.469, -0.765]),
        sunColor: 0x9ab8e8,
        sunIntensity: 0.62,
        hemiSkyColor: 0x253859,
        hemiGroundColor: 0x0d1119,
        hemiIntensity: 0.34,
        fogColor: 0x0b152a,
        fogDensity: 0.00112,
        skyTint: 0x45608c,
        wetness: 0.16,
        rainIntensity: 0.0,
        gripMultiplier: 0.95,
        headlightsOn: true,
        trackLightsOn: true
    }),
    rain: Object.freeze({
        id: 'rain',
        label: 'Storm Rain',
        hdri: 'lib/puresky_2k.hdr',
        envIntensity: 0.50,
        exposure: 0.90,
        sunAzimuth: 155,
        sunElevation: 34,
        sunDir: Object.freeze([0.350, 0.559, -0.751]),
        sunColor: 0x9cb0c9,
        sunIntensity: 0.72,
        hemiSkyColor: 0x62738a,
        hemiGroundColor: 0x171e27,
        hemiIntensity: 0.42,
        fogColor: 0x384658,
        fogDensity: 0.00142,
        skyTint: 0x425268,
        wetness: 0.94,
        rainIntensity: 1.0,
        gripMultiplier: 0.78,
        headlightsOn: true,
        trackLightsOn: true
    })
});

export const GRAPHICS_PRESETS = Object.freeze({
    god: Object.freeze({
        id: 'god',
        label: 'GOD',
        dpr: 1.5,
        maxDpr: 2.0,
        minDpr: 1.25,
        dynamicRes: false,
        bloom: true,
        smaa: true,
        speedFx: true,
        cinemaGrade: true,
        realtimeReflections: true,
        roadReflections: true,
        grassDensity: 1.0,
        postMode: 'full',
        shadows: true,
        shadowSize: 2048,
        shadowMapSize: 2048,
        shadowRateHz: 30,
        treeOuterVisible: true,
        treeDensity: 1.0,
        crowdDensity: 1.0,
        crowdDrawDist: 380,
        aiCount: 4,
        rainScale: 1.0,
        cameraFar: 2200,
        fpsCap: 0,
        cpuMode: 'full',
        cockpitHudHz: 30
    }),
    ultra: Object.freeze({
        id: 'ultra',
        label: 'ULTRA',
        dpr: 1.5,
        maxDpr: 1.5,
        minDpr: 1.0,
        dynamicRes: false,
        bloom: true,
        smaa: true,
        speedFx: true,
        cinemaGrade: true,
        realtimeReflections: false,
        roadReflections: false,
        grassDensity: 0.75,
        postMode: 'full',
        shadows: true,
        shadowSize: 2048,
        shadowMapSize: 2048,
        shadowRateHz: 60,
        treeOuterVisible: true,
        treeDensity: 1.0,
        crowdDensity: 1.0,
        crowdDrawDist: 320,
        aiCount: 4,
        rainScale: 1.0,
        cameraFar: 2200,
        fpsCap: 0,
        cpuMode: 'full',
        cockpitHudHz: 30
    }),
    high: Object.freeze({
        id: 'high',
        label: 'HIGH',
        dpr: 1.25,
        maxDpr: 1.35,
        minDpr: 0.90,
        dynamicRes: true,
        bloom: true,
        smaa: true,
        speedFx: true,
        cinemaGrade: false,
        realtimeReflections: false,
        roadReflections: false,
        grassDensity: 0.50,
        postMode: 'full',
        shadows: true,
        shadowSize: 1024,
        shadowMapSize: 1024,
        shadowRateHz: 30,
        treeOuterVisible: true,
        treeDensity: 1.0,
        crowdDensity: 1.0,
        crowdDrawDist: 240,
        aiCount: 4,
        rainScale: 1.0,
        cameraFar: 1600,
        fpsCap: 60,
        cpuMode: 'full',
        cockpitHudHz: 20
    }),
    medium: Object.freeze({
        id: 'medium',
        label: 'MED',
        dpr: 1.0,
        maxDpr: 1.0,
        minDpr: 0.72,
        dynamicRes: true,
        bloom: false,
        smaa: false,
        speedFx: true,
        cinemaGrade: false,
        realtimeReflections: false,
        roadReflections: false,
        grassDensity: 0.25,
        postMode: 'lite',
        shadows: true,
        shadowSize: 1024,
        shadowMapSize: 1024,
        shadowRateHz: 30,
        treeOuterVisible: false,
        treeDensity: 0.65,
        crowdDensity: 0.65,
        crowdDrawDist: 175,
        aiCount: 4,
        rainScale: 0.55,
        cameraFar: 1600,
        fpsCap: 60,
        cpuMode: 'full',
        cockpitHudHz: 20
    }),
    low: Object.freeze({
        id: 'low',
        label: 'LOW',
        dpr: 0.75,
        maxDpr: 0.80,
        minDpr: 0.55,
        dynamicRes: true,
        bloom: false,
        smaa: false,
        speedFx: false,
        cinemaGrade: false,
        realtimeReflections: false,
        roadReflections: false,
        grassDensity: 0.0,
        postMode: 'direct',
        shadows: false,
        shadowSize: 0,
        shadowMapSize: 512,
        shadowRateHz: 20,
        treeOuterVisible: false,
        treeDensity: 0.35,
        crowdDensity: 0.30,
        crowdDrawDist: 120,
        aiCount: 2,
        rainScale: 0.25,
        cameraFar: 1200,
        fpsCap: 60,
        cpuMode: 'eco',
        cockpitHudHz: 10
    }),
    potato: Object.freeze({
        id: 'potato',
        label: 'POTATO',
        dpr: 0.60,
        maxDpr: 0.65,
        minDpr: 0.50,
        dynamicRes: true,
        bloom: false,
        smaa: false,
        speedFx: false,
        cinemaGrade: false,
        realtimeReflections: false,
        roadReflections: false,
        grassDensity: 0.0,
        postMode: 'direct',
        shadows: false,
        shadowSize: 0,
        shadowMapSize: 512,
        shadowRateHz: 20,
        treeOuterVisible: false,
        treeDensity: 0.0,
        crowdDensity: 0.0,
        crowdDrawDist: 0,
        aiCount: 0,
        rainScale: 0.25,
        cameraFar: 850,
        fpsCap: 60,
        cpuMode: 'eco',
        cockpitHudHz: 0
    })
});

export const DRIVE_MODES = Object.freeze({
    strada: Object.freeze({
        id: 'strada',
        label: 'STRADA',
        description: 'Maximum traction control, smooth shifts, and active yaw stability.',
        tc: 0.90,
        abs: 0.95,
        esc: 0.85,
        driftAssist: 0.0,
        torqueMult: 0.86,
        shiftRpm: 7200,
        downshiftRpm: 2600,
        rearGripScale: 1.04,
        steerSpeedScale: 0.88,
        exhaustPopProb: 0.25,
        badgeColor: '#10b981'
    }),
    sport: Object.freeze({
        id: 'sport',
        label: 'SPORT',
        description: 'Balanced road-track calibration with progressive slip tolerance.',
        tc: 0.55,
        abs: 0.85,
        esc: 0.45,
        driftAssist: 0.15,
        torqueMult: 1.00,
        shiftRpm: 8250,
        downshiftRpm: 3300,
        rearGripScale: 1.00,
        steerSpeedScale: 1.00,
        exhaustPopProb: 0.75,
        badgeColor: '#f59e0b'
    }),
    corsa: Object.freeze({
        id: 'corsa',
        label: 'CORSA',
        description: 'Full 720 PS track attack mapping, crisp shifts, minimal intervention.',
        tc: 0.18,
        abs: 0.70,
        esc: 0.12,
        driftAssist: 0.0,
        torqueMult: 1.08,
        shiftRpm: 8650,
        downshiftRpm: 4200,
        rearGripScale: 1.05,
        steerSpeedScale: 1.12,
        exhaustPopProb: 1.00,
        badgeColor: '#dc2626'
    }),
    drift: Object.freeze({
        id: 'drift',
        label: 'DRIFT',
        description: 'TC off, loosened rear grip balance, and active counter-steer hold.',
        tc: 0.0,
        abs: 0.45,
        esc: 0.0,
        driftAssist: 0.82,
        torqueMult: 1.05,
        shiftRpm: 8500,
        downshiftRpm: 3800,
        rearGripScale: 0.74,
        steerSpeedScale: 1.22,
        exhaustPopProb: 1.00,
        badgeColor: '#38bdf8'
    })
});

// ============================================================================
// 8. GT3 AI RIVAL CONFIGURATIONS
// ============================================================================

export const RIVAL_CONFIGS = Object.freeze([
    Object.freeze({
        id: 'rival_1',
        name: 'Lorenzo Vance',
        team: 'Scuderia Vittoria',
        number: 16,
        color: 0x0e2f7a,       // Blu Tour de France
        accentColor: 0xfacc15,
        skill: 0.96,
        lineOffset: -1.2,
        aggression: 0.78,
        gridSlot: Object.freeze({ position: 1, x: -2.8, y: 0.0, z: 10.0, yaw: 0.0 })
    }),
    Object.freeze({
        id: 'rival_2',
        name: 'Elena Rostova',
        team: 'Apex Nord Racing',
        number: 7,
        color: 0xd99b06,       // Giallo Modena
        accentColor: 0x18181b,
        skill: 0.92,
        lineOffset: 1.2,
        aggression: 0.68,
        gridSlot: Object.freeze({ position: 2, x: 2.8, y: 0.0, z: 18.0, yaw: 0.0 })
    }),
    Object.freeze({
        id: 'rival_3',
        name: 'Marcus Sato',
        team: 'Kurogane GT',
        number: 88,
        color: 0x053b21,       // Verde British
        accentColor: 0xe5e7eb,
        skill: 0.89,
        lineOffset: -0.5,
        aggression: 0.84,
        gridSlot: Object.freeze({ position: 3, x: -2.8, y: 0.0, z: 26.0, yaw: 0.0 })
    }),
    Object.freeze({
        id: 'rival_4',
        name: 'Julian Mercer',
        team: 'Sterling Motorsport',
        number: 23,
        color: 0xf1f5f9,       // Bianco Fuji
        accentColor: 0xdc2626,
        skill: 0.85,
        lineOffset: 1.8,
        aggression: 0.58,
        gridSlot: Object.freeze({ position: 4, x: 2.8, y: 0.0, z: 33.0, yaw: 0.0 })
    })
]);

// ============================================================================
// 9. BARRIER, BUILDING & OBSTACLE COLLISION SOLVER
// ============================================================================

function pushOutAABB2D(pos, radius, minX, maxX, minZ, maxZ) {
    const cx = clamp(pos.x, minX, maxX);
    const cz = clamp(pos.z, minZ, maxZ);
    const dx = pos.x - cx;
    const dz = pos.z - cz;
    const distSq = dx * dx + dz * dz;

    if (distSq >= radius * radius) return null;

    if (distSq > 1e-8) {
        const dist = Math.sqrt(distSq);
        const nx = dx / dist;
        const nz = dz / dist;
        const pen = radius - dist;
        pos.x += nx * pen;
        pos.z += nz * pen;
        return { nx, nz, pen };
    }

    // Center is inside AABB: eject along shallowest axis
    const dLeft = pos.x - minX;
    const dRight = maxX - pos.x;
    const dBack = pos.z - minZ;
    const dFront = maxZ - pos.z;
    const minEdge = Math.min(dLeft, dRight, dBack, dFront);

    if (minEdge === dLeft) {
        const pen = dLeft + radius;
        pos.x = minX - radius;
        return { nx: -1, nz: 0, pen };
    } else if (minEdge === dRight) {
        const pen = dRight + radius;
        pos.x = maxX + radius;
        return { nx: 1, nz: 0, pen };
    } else if (minEdge === dBack) {
        const pen = dBack + radius;
        pos.z = minZ - radius;
        return { nx: 0, nz: -1, pen };
    } else {
        const pen = dFront + radius;
        pos.z = maxZ + radius;
        return { nx: 0, nz: 1, pen };
    }
}

/**
 * Resolves Armco track barrier and pit-wall collisions for vehicles or the walking hero.
 * Mutates `pos.x` and `pos.z` in place if penetration occurs.
 *
 * @param {{x: number, y?: number, z: number}} pos
 * @param {number} [radius=1.35]
 * @param {boolean} [isCar=true]
 * @param {CollisionResult} [outObj]
 * @returns {CollisionResult}
 */
export function resolveBarrierCollision(pos, radius = CIRCUIT_CONSTANTS.CAR_COLLISION_RADIUS, isCar = true, outObj = _defaultCollisionOut) {
    outObj.collided = false;
    outObj.normalX = 0.0;
    outObj.normalZ = 0.0;
    outObj.penetration = 0.0;
    outObj.hitType = 'none';

    const surf = queryTrackSurface(pos.x, pos.z, _collisionSurfaceScratch);
    const d = surf.signedOffset;
    const absD = Math.abs(d);
    const bnx = surf.binormal.x;
    const bnz = surf.binormal.z;
    const barrierOff = CIRCUIT_CONSTANTS.BARRIER_OFFSET;

    // Pit straight opening on +X side: pit entry (Z > 28) & pit exit (Z < -112) stay barrier-free
    const inPitCorridor = (pos.x > -2.0 && pos.x < 25.0 && pos.z > CIRCUIT_CONSTANTS.PIT_EXIT_Z && pos.z < CIRCUIT_CONSTANTS.PIT_ENTRY_Z);

    // 1. Left Armco barrier (-binormal side, d < 0)
    if (isCar) {
        if (d < 0.0 && absD < barrierOff + 4.5 && (d - radius) < -barrierOff) {
            const pen = -barrierOff - (d - radius);
            pos.x += bnx * pen;
            pos.z += bnz * pen;
            outObj.collided = true;
            outObj.normalX = bnx;
            outObj.normalZ = bnz;
            outObj.penetration = pen;
            outObj.hitType = 'barrier';
            return outObj;
        }
        // 2. Right Armco barrier (+binormal side, d > 0) outside pit lane corridor
        if (!inPitCorridor && d > 0.0 && absD < barrierOff + 4.5 && (d + radius) > barrierOff) {
            const pen = (d + radius) - barrierOff;
            pos.x -= bnx * pen;
            pos.z -= bnz * pen;
            outObj.collided = true;
            outObj.normalX = -bnx;
            outObj.normalZ = -bnz;
            outObj.penetration = pen;
            outObj.hitType = 'barrier';
            return outObj;
        }
    } else {
        // Walking hero can explore both sides of Armco barriers without clipping through steel rails
        const railHalfThick = 0.25;
        const hitLeftRail = Math.abs(d + barrierOff) < (radius + railHalfThick);
        const hitRightRail = !inPitCorridor && Math.abs(d - barrierOff) < (radius + railHalfThick);
        if (hitLeftRail) {
            const sign = (d + barrierOff) >= 0 ? 1.0 : -1.0;
            const targetD = -barrierOff + sign * (radius + railHalfThick);
            const delta = targetD - d;
            pos.x += bnx * delta;
            pos.z += bnz * delta;
            outObj.collided = true;
            outObj.normalX = bnx * sign;
            outObj.normalZ = bnz * sign;
            outObj.penetration = Math.abs(delta);
            outObj.hitType = 'barrier';
            return outObj;
        }
        if (hitRightRail) {
            const sign = (d - barrierOff) >= 0 ? 1.0 : -1.0;
            const targetD = barrierOff + sign * (radius + railHalfThick);
            const delta = targetD - d;
            pos.x += bnx * delta;
            pos.z += bnz * delta;
            outObj.collided = true;
            outObj.normalX = bnx * sign;
            outObj.normalZ = bnz * sign;
            outObj.penetration = Math.abs(delta);
            outObj.hitType = 'barrier';
            return outObj;
        }
    }

    // 3. Pit corridor outer car apron limit (X = +17.6m) & central Pit Wall (X = +9.25m, Z in [-112, +28])
    if (inPitCorridor) {
        if (isCar && pos.x + radius > CIRCUIT_CONSTANTS.PIT_OUTER_BARRIER_X) {
            const pen = (pos.x + radius) - CIRCUIT_CONSTANTS.PIT_OUTER_BARRIER_X;
            pos.x -= pen;
            outObj.collided = true;
            outObj.normalX = -1.0;
            outObj.normalZ = 0.0;
            outObj.penetration = pen;
            outObj.hitType = 'barrier';
            return outObj;
        }
        if (pos.z <= CIRCUIT_CONSTANTS.PIT_WALL_START_Z && pos.z >= CIRCUIT_CONSTANTS.PIT_WALL_END_Z) {
            const wallX = CIRCUIT_CONSTANTS.PIT_WALL_X;
            const halfT = CIRCUIT_CONSTANTS.PIT_WALL_HALF_THICKNESS;
            if (Math.abs(pos.x - wallX) < (radius + halfT)) {
                const sign = pos.x < wallX ? -1.0 : 1.0;
                const targetX = wallX + sign * (radius + halfT);
                const pen = Math.abs(targetX - pos.x);
                pos.x = targetX;
                outObj.collided = true;
                outObj.normalX = sign;
                outObj.normalZ = 0.0;
                outObj.penetration = pen;
                outObj.hitType = 'pitwall';
                return outObj;
            }
        }
    }

    return outObj;
}

/**
 * Full solid-world collision resolver: resolves Armco barriers, pit wall, static structures
 * (grandstand, pit garages, gantry pillars), and optional dynamic entity spheres (cars/NPCs).
 *
 * @param {{x: number, y?: number, z: number}} pos - Position mutated in place on collision
 * @param {number} [radius=1.35] - Bounding radius (m)
 * @param {boolean} [isCar=true] - True for vehicles (kept inside track/pit corridor), false for walker
 * @param {Array<{x?: number, z?: number, position?: {x: number, z: number}, radius?: number}>|null} [dynamicObstacles=null]
 * @param {CollisionResult} [outObj]
 * @returns {CollisionResult}
 */
export function resolveObstacleCollision(
    pos,
    radius = CIRCUIT_CONSTANTS.CAR_COLLISION_RADIUS,
    isCar = true,
    dynamicObstacles = null,
    outObj = _defaultCollisionOut
) {
    resolveBarrierCollision(pos, radius, isCar, outObj);
    let maxPen = outObj.penetration;

    // Static building & gantry pillar AABBs
    for (let i = 0; i < STATIC_COLLIDERS.length; i++) {
        const b = STATIC_COLLIDERS[i];
        const hit = pushOutAABB2D(pos, radius, b.minX, b.maxX, b.minZ, b.maxZ);
        if (hit && hit.pen >= maxPen) {
            maxPen = hit.pen;
            outObj.collided = true;
            outObj.normalX = hit.nx;
            outObj.normalZ = hit.nz;
            outObj.penetration = hit.pen;
            outObj.hitType = 'building';
        }
    }

    // Dynamic entity circles (player car / AI racers)
    if (dynamicObstacles && dynamicObstacles.length > 0) {
        for (let i = 0; i < dynamicObstacles.length; i++) {
            const obs = dynamicObstacles[i];
            if (!obs) continue;
            const ox = obs.position ? obs.position.x : obs.x;
            const oz = obs.position ? obs.position.z : obs.z;
            const orad = obs.radius !== undefined ? obs.radius : CIRCUIT_CONSTANTS.CAR_COLLISION_RADIUS;
            const dx = pos.x - ox;
            const dz = pos.z - oz;
            const minDist = radius + orad;
            const distSq = dx * dx + dz * dz;
            if (distSq > 1e-7 && distSq < minDist * minDist) {
                const dist = Math.sqrt(distSq);
                const nx = dx / dist;
                const nz = dz / dist;
                const pen = minDist - dist;
                pos.x += nx * pen;
                pos.z += nz * pen;
                if (pen >= maxPen) {
                    maxPen = pen;
                    outObj.collided = true;
                    outObj.normalX = nx;
                    outObj.normalZ = nz;
                    outObj.penetration = pen;
                    outObj.hitType = 'vehicle';
                }
            }
        }
    }

    return outObj;
}

// ============================================================================
// 10. SIMBUS (TYPED SHARED STATE & EVENT BUS)
// ============================================================================

export const SIM_EVENTS = Object.freeze({
    STATE_CHANGED: 'state:changed',
    RACE_COUNTDOWN: 'race:countdown',
    RACE_START: 'race:start',
    LAP_CROSSED: 'race:lapCrossed',
    SECTOR_CROSSED: 'race:sectorCrossed',
    RACE_FINISHED: 'race:finished',
    COLLISION: 'physics:collision',
    GEAR_SHIFT: 'physics:gearShift',
    PLAYER_MODE_CHANGED: 'player:modeChanged',
    CAMERA_CHANGED: 'camera:changed',
    HOOD_TOGGLED: 'car:hoodToggled',
    COLOR_CHANGED: 'car:colorChanged',
    DRIVE_MODE_CHANGED: 'car:driveModeChanged',
    CAR_RESET: 'car:reset',
    WEATHER_CHANGED: 'env:weatherChanged',
    GRAPHICS_CHANGED: 'gfx:graphicsChanged',
    AUDIO_MUTE_CHANGED: 'audio:muteChanged'
});

function createSimBus() {
    /** @type {Map<string, Set<Function>>} */
    const listeners = new Map();

    const state = {
        playerMode: 'driving',
        cameraMode: 'chase',
        weather: 'day',
        driveMode: 'sport',
        graphicsMode: 'auto',
        graphicsTier: 'high',
        hoodOpen: false,
        headlightsOn: false,
        racePhase: 'idle',
        countdownValue: 3,
        currentLap: 1,
        totalLaps: CIRCUIT_CONSTANTS.TOTAL_LAPS,
        currentSector: 1,
        lapTimeMs: 0,
        bestLapMs: null,
        lastLapMs: null,
        sectorTimesMs: [null, null, null],
        positionRank: 5,
        totalRacers: 5,
        inPitLane: false,
        audioMuted: false,
        carColor: 'rosso'
    };

    function on(event, handler) {
        if (!listeners.has(event)) listeners.set(event, new Set());
        listeners.get(event).add(handler);
        return () => off(event, handler);
    }

    function off(event, handler) {
        const set = listeners.get(event);
        if (set) set.delete(handler);
    }

    function once(event, handler) {
        const unsub = on(event, (payload) => {
            unsub();
            handler(payload);
        });
        return unsub;
    }

    function emit(event, payload) {
        const set = listeners.get(event);
        if (!set || set.size === 0) return;
        for (const fn of set) {
            fn(payload);
        }
    }

    function setState(patch) {
        Object.assign(state, patch);
        emit(SIM_EVENTS.STATE_CHANGED, state);
        if ('playerMode' in patch) emit(SIM_EVENTS.PLAYER_MODE_CHANGED, { mode: state.playerMode });
        if ('cameraMode' in patch) emit(SIM_EVENTS.CAMERA_CHANGED, { mode: state.cameraMode });
        if ('hoodOpen' in patch) emit(SIM_EVENTS.HOOD_TOGGLED, { open: state.hoodOpen });
        if ('weather' in patch) emit(SIM_EVENTS.WEATHER_CHANGED, { weather: state.weather, preset: WEATHER_PRESETS[state.weather] });
        if ('driveMode' in patch) emit(SIM_EVENTS.DRIVE_MODE_CHANGED, { driveMode: state.driveMode, preset: DRIVE_MODES[state.driveMode] });
        if ('carColor' in patch) emit(SIM_EVENTS.COLOR_CHANGED, { colorKey: state.carColor });
        if ('graphicsMode' in patch || 'graphicsTier' in patch) {
            emit(SIM_EVENTS.GRAPHICS_CHANGED, {
                graphicsMode: state.graphicsMode,
                graphicsTier: state.graphicsTier,
                preset: GRAPHICS_PRESETS[state.graphicsTier]
            });
        }
        if ('audioMuted' in patch) emit(SIM_EVENTS.AUDIO_MUTE_CHANGED, { muted: state.audioMuted });
    }

    function getState() {
        return state;
    }

    return {
        state,
        on,
        off,
        once,
        emit,
        setState,
        getState,
        events: SIM_EVENTS
    };
}

export const SimBus = createSimBus();

// ============================================================================
// 11. JSDOC MODULE CONTRACTS FOR WAVE 2 SUBSYSTEMS
// ============================================================================

/**
 * @typedef {Object} TrackSurfaceQueryResult
 * @property {number} groundY - Exact continuous ground elevation at (x, z)
 * @property {'asphalt'|'pit'|'kerb'|'grass'|'gravel'} surfaceType
 * @property {number} signedOffset - Signed lateral distance from track centerline (m)
 * @property {THREE.Vector3} tangent - Unit forward track direction
 * @property {THREE.Vector3} binormal - Unit rightward track vector
 * @property {THREE.Vector3} closestPoint - Closest point on track centerline
 * @property {number} curvature - Signed horizontal curvature (rad/m)
 * @property {number} trackT - Normalized lap progress [0, 1)
 * @property {number} arcDist - Arc distance along circuit from Start/Finish (m)
 * @property {boolean} onTrack
 * @property {boolean} onPit
 * @property {number} pitOffset
 * @property {number} pitT
 * @property {number} sampleIndex
 * @property {number} racingOffset
 * @property {number} targetSpeed
 */

/**
 * @typedef {Object} CollisionResult
 * @property {boolean} collided
 * @property {number} normalX
 * @property {number} normalZ
 * @property {number} penetration
 * @property {'none'|'barrier'|'pitwall'|'building'|'vehicle'} hitType
 */

/**
 * Wave 2 Contract — `src/shaders.js`
 * @typedef {Object} ShadersModuleContract
 * @property {(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera) => { composer: Object|null, passes: Object, resize: (w: number, h: number) => void, render: (dt?: number, telemetry?: Object|null) => void, setWeather: (weatherKey: string) => void, dispose: () => void }} [createPostPipeline]
 * @property {(opts?: {colorHex?: number, metalness?: number, roughness?: number, clearcoat?: number, flakeNormalMap?: THREE.Texture|null}) => THREE.MeshPhysicalMaterial} createAutomotivePaintMaterial
 * @property {(opts?: {colorHex?: number, opacity?: number, roughness?: number, clearcoat?: number, side?: number}) => THREE.MeshPhysicalMaterial} [createCarGlassMaterial]
 * @property {(opts?: {colorHex?: number, roughness?: number, metalness?: number, map?: THREE.Texture|null, normalMap?: THREE.Texture|null, roughnessMap?: THREE.Texture|null}) => THREE.MeshStandardMaterial} [createTireRubberMaterial]
 * @property {(opts: {map: THREE.Texture, normalMap: THREE.Texture, roughnessMap: THREE.Texture, puddleMap?: THREE.Texture|null}) => THREE.MeshStandardMaterial} createWetAsphaltMaterial
 * @property {(opts?: {map?: THREE.Texture|null, normalMap?: THREE.Texture|null, roughnessMap?: THREE.Texture|null}) => THREE.MeshStandardMaterial} [createTerrainMaterial]
 * @property {(opts?: {colorHex?: number, roughness?: number, metalness?: number, map?: THREE.Texture|null}) => THREE.MeshStandardMaterial} [createMountainMaterial]
 * @property {(mat: THREE.Material) => THREE.Material} [enhanceSkyboxMaterial]
 * @property {(opts?: {map?: THREE.Texture|null, normalMap?: THREE.Texture|null, roughnessMap?: THREE.Texture|null}) => THREE.MeshPhysicalMaterial} createCarbonFiberMaterial
 * @property {(opts?: {map?: THREE.Texture|null, normalMap?: THREE.Texture|null, roughnessMap?: THREE.Texture|null}) => THREE.MeshStandardMaterial} createBrakeRotorMaterial
 * @property {(opts?: {colorHex?: number, metalness?: number, roughness?: number}) => THREE.MeshStandardMaterial} [createHeaderGlowMaterial]
 * @property {(mat: THREE.Material) => THREE.Material} [applyFoliageWind]
 * @property {(opts?: {tipOffsets?: number[], coreColor?: number}) => THREE.Group} [createExhaustPlasmaGroup]
 * @property {(wetness: number, timeSec: number, windStrength?: number|null, weatherKey?: string|null) => void} updateWeatherShaderUniforms
 * @property {() => Object} [getUniforms]
 */

/**
 * Wave 2 Contract — `src/engine-bay.js`
 * @typedef {Object} EngineBaySystemContract
 * @property {THREE.Group} engineBayGroup
 * @property {THREE.Group} engineHoodPivot
 * @property {THREE.Group} frontHoodPivot
 * @property {() => boolean} toggleHood
 * @property {(open: boolean) => void} setHoodOpen
 * @property {(durationSec?: number) => void} triggerExhaustFlames
 * @property {(dt: number, rpm: number, throttle: number) => void} update
 */

/**
 * Wave 2 Contract — `src/character.js`
 * @typedef {Object} CharacterSystemContract
 * @property {THREE.Group} seatedDriver
 * @property {THREE.Group} walkerGroup
 * @property {(dt: number, keys: Object, camYaw: number, dynamicObstacles?: Array) => void} updateWalker
 * @property {(dt: number, steerAngle: number, hideHead: boolean) => void} updateSeatedDriverIK
 * @property {(carRoot: THREE.Object3D) => void} enterWalkerFromCar
 * @property {(carRoot: THREE.Object3D) => boolean} canEnterCar
 */

/**
 * Wave 2 Contract — `src/physics.js`
 * @typedef {Object} VehiclePhysicsState
 * @property {number} vx - Longitudinal speed (m/s)
 * @property {number} vy - Lateral speed (m/s)
 * @property {number} yawRate - rad/s
 * @property {number} speedKmh
 * @property {number} steerAngle - rad
 * @property {number} throttle - 0..1
 * @property {number} brake - 0..1
 * @property {number} handbrake - 0..1
 * @property {number} gear - 1..7
 * @property {number} rpm
 * @property {number} latG
 * @property {number} lonG
 * @property {number} suspPitch
 * @property {number} suspRoll
 * @property {number} rearSlipAngle
 * @property {TrackSurfaceQueryResult} surface
 *
 * @typedef {Object} VehiclePhysicsContract
 * @property {VehiclePhysicsState} state
 * @property {(dt: number, keys: Object, carRoot: THREE.Object3D, dynamicObstacles?: Array) => void} step
 * @property {(carRoot: THREE.Object3D, spawn?: {x: number, y: number, z: number, yaw: number}) => void} reset
 */

/**
 * Wave 2 Contract — `src/audio.js`
 * @typedef {Object} AudioSystemContract
 * @property {() => Promise<void>} initOnInteraction
 * @property {(rpm: number, throttle: number, screech: number, surfaceType: string, speedKmh: number) => void} update
 * @property {() => void} playBackfirePop
 * @property {() => void} playBlowOffValve
 * @property {(impulse: number) => void} playCollisionImpact
 * @property {(muted?: boolean) => boolean} toggleMute
 */

/**
 * Wave 2 Contract — `src/environment.js`
 * @typedef {Object} EnvironmentSystemContract
 * @property {(weatherKey: 'day'|'sunset'|'night'|'rain') => void} applyWeather
 * @property {(dt: number, focusPos: THREE.Vector3) => void} update
 * @property {THREE.DirectionalLight} sunLight
 */

/**
 * Wave 2 Contract — `src/entities.js`
 * @typedef {Object} PlayerCarEntityContract
 * @property {THREE.Group} carRoot
 * @property {THREE.Group} carChassis
 * @property {(colorKey: string) => void} setCarColor
 * @property {(dt: number, physicsState: VehiclePhysicsState, isSliding: boolean) => void} updateVisuals
 * @property {() => Promise<void>} load
 */

/**
 * Wave 2 Contract — `src/ai-racers.js`
 * @typedef {Object} AIRacersSystemContract
 * @property {Array<{id: string, name: string, number: number, root: THREE.Group, lap: number, arcDist: number, totalProgress: number, speed: number, radius: number}>} racers
 * @property {() => Promise<void>} loadAll
 * @property {(dt: number, playerState: {x: number, z: number, totalProgress: number, radius: number}) => void} update
 * @property {() => void} resetGrid
 */

/**
 * Wave 2 Contract — `src/hud.js`
 * @typedef {Object} HudControllerContract
 * @property {(physicsState: VehiclePhysicsState, simState: Object, racers: Array) => void} update
 * @property {(mode: string) => void} setPlayerModeUI
 * @property {(progress01: number, statusText: string) => void} setLoadingProgress
 * @property {() => void} hideLoadingScreen
 */
