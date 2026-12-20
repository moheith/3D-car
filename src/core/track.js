/**
 * @file src/core/track.js
 * @description Grand Prix circuit & pit lane C2-continuous splines, pre-sampled
 * lookup tables, O(1) spatial acceleration grid, and zero-GC track surface queries.
 */

import * as THREE from '../../lib/three.module.min.js';
import { CIRCUIT_CONSTANTS } from './constants.js';
import { clamp, smoothstep, smootherstep } from './math.js';

const WORLD_UP = new THREE.Vector3(0, 1, 0);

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

    const M = 180;
    const pts3d = flatCurve.getSpacedPoints(M);
    pts3d.pop();

    for (let i = 0; i < pts3d.length; i++) {
        const u = i / pts3d.length;
        let y = 0.0;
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
    new THREE.Vector3(0.0,  0.0,   74.0),
    new THREE.Vector3(3.4,  0.0,   58.0),
    new THREE.Vector3(9.8,  0.0,   42.0),
    new THREE.Vector3(12.6, 0.0,   24.0),
    new THREE.Vector3(12.6, 0.0,    0.0),
    new THREE.Vector3(12.6, 0.0,  -50.0),
    new THREE.Vector3(12.6, 0.0, -108.0),
    new THREE.Vector3(11.4, 0.0, -130.0),
    new THREE.Vector3(5.4,  0.0, -152.0),
    new THREE.Vector3(0.0,  0.0, -174.0)
], false, 'centripetal', 0.5);
pitLaneCurve.arcLengthDivisions = 300;
export const PIT_LENGTH = pitLaneCurve.getLength();

function cyclicBoxSmooth(arr, radius) {
    const N = arr.length;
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

function buildTrackSamples() {
    const N = CIRCUIT_CONSTANTS.SAMPLE_COUNT;
    const rawPts = new Array(N);
    const samples = new Array(N);
    const dsApprox = TRACK_LENGTH / N;

    for (let i = 0; i < N; i++) {
        rawPts[i] = trackCurve.getPointAt(i / N);
    }

    let cumulativeS = 0.0;
    for (let i = 0; i < N; i++) {
        const pPrev = rawPts[(i + N - 1) % N];
        const pCurr = rawPts[i];
        const pNext = rawPts[(i + 1) % N];
        if (i > 0) cumulativeS += rawPts[i - 1].distanceTo(pCurr);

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

    const narrowK = cyclicBoxSmooth(rawCurvature, 8);
    const wideK = cyclicBoxSmooth(rawCurvature, 36);
    const gLatMax = 1.52 * 9.81;

    for (let i = 0; i < N; i++) {
        const apexSig = 1.70 * narrowK[i] - 0.90 * wideK[i];
        samples[i].racingOffset = clamp(apexSig * 145.0, -4.6, 4.6);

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
        samples[i] = {
            index: i,
            position: rawPts[i],
            tangent,
            binormal,
            arcDist: s,
            t: i / (NP - 1),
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
        return Object.freeze({
            index: k,
            trackT: s.trackT,
            arcDist: s.arcDist,
            x: s.position.x + s.binormal.x * s.racingOffset,
            y: s.groundY,
            z: s.position.z + s.binormal.z * s.racingOffset,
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

const GRID_CELL_SIZE = 16.0;
const GRID_MIN_X = -96.0;
const GRID_MIN_Z = -368.0;
const GRID_COLS = 26;
const GRID_ROWS = 38;

function testSegmentCandidate(x, z, a, b, idx, out) {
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
    if (dSq < out.distSq) {
        out.distSq = dSq;
        out.segIdx = idx;
        out.segU = u;
        out.cx = cx;
        out.cz = cz;
    }
}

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
    const dx = px - (ax + abx * u);
    const dz = pz - (az + abz * u);
    return dx * dx + dz * dz;
}

function buildSpatialGrid() {
    const N = CIRCUIT_CONSTANTS.SAMPLE_COUNT;
    const cells = new Array(GRID_COLS * GRID_ROWS);
    const twoDiag = 2.0 * Math.SQRT2 * (GRID_CELL_SIZE * 0.5);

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

const _closestSegScratch = { segIdx: 0, segU: 0.0, distSq: 0.0, cx: 0.0, cz: 0.0 };
const _pitSegScratch = { segIdx: 0, segU: 0.0, distSq: 0.0, cx: 0.0, cz: 0.0 };
const _pitScratch = { segIdx: 0, segU: 0.0, dist: 0.0, signedOffset: 0.0, t: 0.0, y: 0.0 };
const _defaultSurfaceOut = {};
const _terrainSurfaceScratch = {};

function findClosestTrackSegment(x, z, out) {
    const N = CIRCUIT_CONSTANTS.SAMPLE_COUNT;
    const col = Math.floor((x - GRID_MIN_X) / GRID_CELL_SIZE);
    const row = Math.floor((z - GRID_MIN_Z) / GRID_CELL_SIZE);

    out.segIdx = 0;
    out.segU = 0.0;
    out.distSq = Infinity;
    out.cx = 0.0;
    out.cz = 0.0;

    if (col >= 0 && col < GRID_COLS && row >= 0 && row < GRID_ROWS) {
        const candidates = SPATIAL_GRID[row * GRID_COLS + col];
        for (let k = 0; k < candidates.length; k++) {
            const i = candidates[k];
            testSegmentCandidate(x, z, TRACK_SAMPLES[i].position, TRACK_SAMPLES[(i + 1) % N].position, i, out);
        }
    } else {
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
        for (let offset = -20; offset <= 20; offset++) {
            const i = (coarseIdx + offset + N) % N;
            testSegmentCandidate(x, z, TRACK_SAMPLES[i].position, TRACK_SAMPLES[(i + 1) % N].position, i, out);
        }
    }
    return out;
}

function findClosestPitSegment(x, z, out) {
    const NP = PIT_SAMPLES.length;
    _pitSegScratch.segIdx = 0;
    _pitSegScratch.segU = 0.0;
    _pitSegScratch.distSq = Infinity;
    _pitSegScratch.cx = 0.0;
    _pitSegScratch.cz = 0.0;

    for (let i = 0; i < NP - 1; i++) {
        testSegmentCandidate(x, z, PIT_SAMPLES[i].position, PIT_SAMPLES[i + 1].position, i, _pitSegScratch);
    }

    const bestIdx = _pitSegScratch.segIdx;
    const bestU = _pitSegScratch.segU;
    const sA = PIT_SAMPLES[bestIdx];
    const sB = PIT_SAMPLES[bestIdx + 1];
    const bnx = sA.binormal.x + (sB.binormal.x - sA.binormal.x) * bestU;
    const bnz = sA.binormal.z + (sB.binormal.z - sA.binormal.z) * bestU;
    const bnLen = Math.hypot(bnx, bnz) || 1.0;

    out.segIdx = bestIdx;
    out.segU = bestU;
    out.dist = Math.sqrt(_pitSegScratch.distSq);
    out.signedOffset = ((x - _pitSegScratch.cx) * bnx + (z - _pitSegScratch.cz) * bnz) / bnLen;
    out.t = sA.t + (sB.t - sA.t) * bestU;
    out.y = sA.groundY + (sB.groundY - sA.groundY) * bestU;
    return out;
}

function analyticalOuterTerrainHeight(x, z) {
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
 * Queries closest circuit/pit-lane point, surface classification, orientation basis,
 * curvature, lap progress, and C2-continuous groundY. Zero GC when `outObj` is reused.
 * @param {number} x
 * @param {number} z
 * @param {Object} [outObj]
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

    const bnLen = Math.hypot(tx, tz) || 1.0;
    const bnx = -tz / bnLen;
    const bnz = tx / bnLen;

    const d = (x - seg.cx) * bnx + (z - seg.cz) * bnz;
    const absD = Math.abs(d);

    const curvature = sA.curvature + (sB.curvature - sA.curvature) * u;
    const segArcLen = (iB === 0 ? TRACK_LENGTH : sB.arcDist) - sA.arcDist;
    let arcDist = sA.arcDist + segArcLen * u;
    if (arcDist >= TRACK_LENGTH) arcDist -= TRACK_LENGTH;
    const trackT = arcDist / TRACK_LENGTH;

    const racingOffset = sA.racingOffset + (sB.racingOffset - sA.racingOffset) * u;
    const targetSpeed = sA.targetSpeed + (sB.targetSpeed - sA.targetSpeed) * u;

    let onPit = false;
    let pitOffset = 0.0;
    let pitT = 0.0;
    let effectiveRoadDist = absD;

    if (x > -2.0 && x < 26.0 && z > -182.0 && z < 82.0) {
        const pit = findClosestPitSegment(x, z, _pitScratch);
        pitOffset = pit.signedOffset;
        pitT = pit.t;
        if (pit.dist <= CIRCUIT_CONSTANTS.PIT_HALF_WIDTH) onPit = true;
        const pitRoadDist = pit.dist + (CIRCUIT_CONSTANTS.KERB_OUTER_OFFSET - CIRCUIT_CONSTANTS.PIT_HALF_WIDTH);
        if (pitRoadDist < effectiveRoadDist) effectiveRoadDist = pitRoadDist;
    }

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

    let groundY = trackY;
    if (effectiveRoadDist > kerbOuter) {
        const blend = smootherstep(kerbOuter, CIRCUIT_CONSTANTS.TERRAIN_BLEND_OUTER, effectiveRoadDist);
        if (blend > 0.0) {
            groundY = trackY + (analyticalOuterTerrainHeight(x, z) - trackY) * blend;
        }
    }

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
 * Returns continuous terrain height y(x, z) matching queryTrackSurface().groundY.
 * @param {number} x
 * @param {number} z
 * @returns {number}
 */
export function getTerrainHeight(x, z) {
    return queryTrackSurface(x, z, _terrainSurfaceScratch).groundY;
}
