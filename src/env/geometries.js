/**
 * @file src/env/geometries.js
 * @description Procedural 3D geometry and safety-barrier segment builders for the
 * circuit (botanical tufts, wildflowers, boulders, road deck, pit lane, beveled kerbs,
 * gravel traps, terrain, bucket seats, fallback crowd personas, mountain ring, and barriers).
 */

import * as THREE from '../../lib/three.module.min.js';
import { clamp, seededRand } from '../core/math.js';
import { CIRCUIT_CONSTANTS } from '../core/constants.js';
import {
    TRACK_SAMPLES,
    PIT_SAMPLES,
    queryTrackSurface,
    getTerrainHeight
} from '../core/track.js';

/** 3-blade wide arched 3D V-creased folded-midrib grass tuft (15 tris/tuft — lush coverage, lean GPU budget!). */
export function createGrassTuftGeometry() {
    const positions = [];
    const normals = [];
    const uvs = [];
    const colors = [];
    const indices = [];

    const blades = 3;
    let vBase = 0;
    for (let b = 0; b < blades; b++) {
        const ang = (b / blades) * Math.PI * 2.0 + seededRand(b * 13.7) * 0.55;
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        const px = -sa;
        const pz = ca;
        const rOff = 0.06 + (b % 2) * 0.04;
        const ox = ca * rOff;
        const oz = sa * rOff;
        const bh = 0.16 + (b % 3) * 0.042;
        const hw = 0.044;
        const lean = 0.10 + (b % 2) * 0.035;
        const crease = 0.012;

        // 6 verts per V-folded curved tapered blade:
        // rootL(0), rootR(1), midL(2), midCrease(3), midR(4), tip(5)
        const v0x = ox - px * hw, v0y = 0.0, v0z = oz - pz * hw;
        const v1x = ox + px * hw, v1y = 0.0, v1z = oz + pz * hw;
        const mx = ox + ca * lean * 0.44;
        const my = bh * 0.56;
        const mz = oz + sa * lean * 0.44;
        const v2x = mx - px * hw * 0.68, v2y = my, v2z = mz - pz * hw * 0.68;
        const v3x = mx + ca * crease, v3y = my + 0.008, v3z = mz + sa * crease;
        const v4x = mx + px * hw * 0.68, v4y = my, v4z = mz + pz * hw * 0.68;
        const v5x = ox + ca * lean, v5y = bh, v5z = oz + sa * lean;

        positions.push(
            v0x, v0y, v0z,
            v1x, v1y, v1z,
            v2x, v2y, v2z,
            v3x, v3y, v3z,
            v4x, v4y, v4z,
            v5x, v5y, v5z
        );
        // Subtle opposite-angled crease normals so sunlit left vs shaded right catch glint!
        normals.push(
            ca * 0.22 - px * 0.28, 0.92, sa * 0.22 - pz * 0.28,
            ca * 0.22 + px * 0.28, 0.92, sa * 0.22 + pz * 0.28,
            ca * 0.28 - px * 0.34, 0.89, sa * 0.28 - pz * 0.34,
            ca * 0.36, 0.93, sa * 0.36,
            ca * 0.28 + px * 0.34, 0.89, sa * 0.28 + pz * 0.34,
            ca * 0.42, 0.90, sa * 0.42
        );
        uvs.push(0, 0, 1, 0, 0.14, 0.56, 0.5, 0.56, 0.86, 0.56, 0.5, 1.0);
        const shade = 0.84 + (b % 3) * 0.09;
        colors.push(
            shade * 0.72, shade * 0.76, shade * 0.68,
            shade * 0.72, shade * 0.76, shade * 0.68,
            shade * 0.98, shade * 1.00, shade * 0.90,
            shade * 1.08, shade * 1.08, shade * 0.98,
            shade * 0.98, shade * 1.00, shade * 0.90,
            shade * 1.15, shade * 1.15, shade * 1.02
        );
        indices.push(
            vBase, vBase + 1, vBase + 3,
            vBase, vBase + 3, vBase + 2,
            vBase + 1, vBase + 4, vBase + 3,
            vBase + 2, vBase + 3, vBase + 5,
            vBase + 3, vBase + 4, vBase + 5
        );
        vBase += 6;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setIndex(indices);
    return geo;
}

/** Layer B tall wild meadow grass with slender arched V-folded blades & warm golden seed plumes (20 tris/tuft). */
export function createTallGrassTuftGeometry() {
    const positions = [];
    const normals = [];
    const uvs = [];
    const colors = [];
    const indices = [];

    const blades = 4;
    let vBase = 0;
    for (let b = 0; b < blades; b++) {
        const ang = (b / blades) * Math.PI * 2.0 + 0.6 + seededRand(b * 29.1) * 0.35;
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        const px = -sa;
        const pz = ca;
        const ox = ca * 0.09;
        const oz = sa * 0.09;
        const bh = 0.34 + (b % 2) * 0.11;
        const hw = 0.030;
        const lean = 0.18 + (b % 2) * 0.06;
        const crease = 0.015;

        const v0x = ox - px * hw, v0y = 0.0, v0z = oz - pz * hw;
        const v1x = ox + px * hw, v1y = 0.0, v1z = oz + pz * hw;
        const mx = ox + ca * lean * 0.38;
        const my = bh * 0.58;
        const mz = oz + sa * lean * 0.38;
        const v2x = mx - px * hw * 0.65, v2y = my, v2z = mz - pz * hw * 0.65;
        const v3x = mx + ca * crease, v3y = my + 0.006, v3z = mz + sa * crease;
        const v4x = mx + px * hw * 0.65, v4y = my, v4z = mz + pz * hw * 0.65;
        const v5x = ox + ca * lean, v5y = bh, v5z = oz + sa * lean;

        positions.push(
            v0x, v0y, v0z, v1x, v1y, v1z,
            v2x, v2y, v2z, v3x, v3y, v3z, v4x, v4y, v4z,
            v5x, v5y, v5z
        );
        normals.push(
            ca * 0.25 - px * 0.26, 0.93, sa * 0.25 - pz * 0.26,
            ca * 0.25 + px * 0.26, 0.93, sa * 0.25 + pz * 0.26,
            ca * 0.30 - px * 0.30, 0.90, sa * 0.30 - pz * 0.30,
            ca * 0.38, 0.92, sa * 0.38,
            ca * 0.30 + px * 0.30, 0.90, sa * 0.30 + pz * 0.30,
            ca * 0.48, 0.87, sa * 0.48
        );
        uvs.push(0, 0, 1, 0, 0.14, 0.58, 0.5, 0.58, 0.86, 0.58, 0.5, 1.0);
        const shade = 0.85 + (b % 3) * 0.09;
        // Golden dry Tuscan wheat/seed-head tip!
        colors.push(
            shade * 0.68, shade * 0.74, shade * 0.62,
            shade * 0.68, shade * 0.74, shade * 0.62,
            shade * 0.96, shade * 0.98, shade * 0.78,
            shade * 1.06, shade * 1.04, shade * 0.84,
            shade * 0.96, shade * 0.98, shade * 0.78,
            shade * 1.38, shade * 1.24, shade * 0.80
        );
        indices.push(
            vBase, vBase + 1, vBase + 3,
            vBase, vBase + 3, vBase + 2,
            vBase + 1, vBase + 4, vBase + 3,
            vBase + 2, vBase + 3, vBase + 5,
            vBase + 3, vBase + 4, vBase + 5
        );
        vBase += 6;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setIndex(indices);
    return geo;
}

/**
 * Layer C GENUINE 3D Tuscan wildflower clump BufferGeometry (ZERO 2D billboards!).
 * Builds 3 curved tapered stems, each crowned by 6 cupped angled 3D radial petals
 * surrounding a raised domed pollen center. Per-vertex colors carry daisy white,
 * buttercup gold, poppy crimson, and olive stems.
 */
export function create3dWildflowerClumpGeometry() {
    const positions = [];
    const normals = [];
    const uvs = [];
    const colors = [];
    const indices = [];

    const specs = [
        { ox: -0.10, oz: 0.05, h: 0.34, lx: -0.06, lz: 0.04, petalRgb: [0.96, 0.95, 0.89], centerRgb: [0.92, 0.68, 0.12], r: 0.072 }, // Tuscan daisy
        { ox: 0.11, oz: -0.06, h: 0.28, lx: 0.07, lz: -0.05, petalRgb: [0.96, 0.78, 0.14], centerRgb: [0.62, 0.40, 0.05], r: 0.062 }, // golden buttercup
        { ox: 0.01, oz: 0.12, h: 0.39, lx: 0.02, lz: 0.08, petalRgb: [0.84, 0.16, 0.13], centerRgb: [0.16, 0.12, 0.10], r: 0.076 }   // field poppy
    ];

    let vBase = 0;
    for (let fi = 0; fi < specs.length; fi++) {
        const sp = specs[fi];
        // 1. Curved V-rib 3D stem (4 tris? Just 2-sided angled strip: 2 tris + basal leaf pair = clean silhouette)
        const s0 = vBase;
        positions.push(
            sp.ox - 0.014, 0.0, sp.oz,
            sp.ox + 0.014, 0.0, sp.oz,
            sp.ox + sp.lx - 0.008, sp.h, sp.oz + sp.lz
        );
        normals.push(0, 0.3, 1, 0, 0.3, 1, 0, 0.5, 0.86);
        uvs.push(0, 0, 1, 0, 0.5, 1);
        colors.push(0.18, 0.34, 0.12, 0.18, 0.34, 0.12, 0.28, 0.48, 0.18);
        indices.push(s0, s0 + 1, s0 + 2);
        vBase += 3;

        // Basal leaf tilted outward
        const la = fi * 2.1 + 0.4;
        const lca = Math.cos(la), lsa = Math.sin(la);
        const l0 = vBase;
        positions.push(
            sp.ox, 0.03, sp.oz,
            sp.ox + lca * 0.06 - lsa * 0.026, 0.08, sp.oz + lsa * 0.06 + lca * 0.026,
            sp.ox + lca * 0.06 + lsa * 0.026, 0.08, sp.oz + lsa * 0.06 - lca * 0.026,
            sp.ox + lca * 0.13, 0.06, sp.oz + lsa * 0.13
        );
        for (let k = 0; k < 4; k++) normals.push(lca * 0.25, 0.94, lsa * 0.25);
        uvs.push(0.5, 0, 0, 0.5, 1, 0.5, 0.5, 1);
        colors.push(0.20, 0.38, 0.14, 0.26, 0.44, 0.16, 0.26, 0.44, 0.16, 0.32, 0.52, 0.18);
        indices.push(l0, l0 + 1, l0 + 2, l0 + 1, l0 + 3, l0 + 2);
        vBase += 4;

        // 2. Flower head tilted gently outward toward sun
        const cx = sp.ox + sp.lx;
        const cy = sp.h;
        const cz = sp.oz + sp.lz;
        const petals = 6;
        const pr = sp.r;
        const [pR, pG, pB] = sp.petalRgb;
        const [cR, cG, cB] = sp.centerRgb;

        for (let pi = 0; pi < petals; pi++) {
            const ang = (pi / petals) * Math.PI * 2.0 + fi * 0.4;
            const ca = Math.cos(ang), sa = Math.sin(ang);
            const txa = -sa, tza = ca;
            const p0 = vBase;
            // Cupped diamond 3D petal rising gently upward around center
            const rIn = pr * 0.22;
            const rMid = pr * 0.68;
            const pw = pr * 0.28;
            const liftMid = pr * 0.18;
            const liftTip = pr * 0.30 + (pi % 2) * pr * 0.06;

            positions.push(
                cx + ca * rIn, cy + 0.004, cz + sa * rIn,
                cx + ca * rMid + txa * pw, cy + liftMid, cz + sa * rMid + tza * pw,
                cx + ca * rMid - txa * pw, cy + liftMid, cz + sa * rMid - tza * pw,
                cx + ca * pr, cy + liftTip, cz + sa * pr
            );
            for (let k = 0; k < 4; k++) {
                normals.push(-ca * 0.25, 0.94, -sa * 0.25);
            }
            uvs.push(0.5, 0.6, 0.2, 0.8, 0.8, 0.8, 0.5, 1.0);
            colors.push(
                pR * 0.78, pG * 0.78, pB * 0.78,
                pR, pG, pB,
                pR, pG, pB,
                Math.min(1, pR * 1.06), Math.min(1, pG * 1.06), Math.min(1, pB * 1.06)
            );
            indices.push(p0, p0 + 1, p0 + 2, p0 + 1, p0 + 3, p0 + 2);
            vBase += 4;
        }

        // 3. Domed 4-sided 3D pollen center
        const cr = pr * 0.24;
        const apex = vBase;
        positions.push(cx, cy + cr * 0.85, cz);
        normals.push(0, 1, 0);
        uvs.push(0.5, 0.8);
        colors.push(Math.min(1, cR * 1.15), Math.min(1, cG * 1.15), Math.min(1, cB * 1.15));
        const ringBase = vBase + 1;
        for (let k = 0; k < 4; k++) {
            const ka = (k / 4) * Math.PI * 2.0;
            positions.push(cx + Math.cos(ka) * cr, cy + 0.004, cz + Math.sin(ka) * cr);
            normals.push(Math.cos(ka) * 0.5, 0.86, Math.sin(ka) * 0.5);
            uvs.push(0.5, 0.8);
            colors.push(cR, cG, cB);
        }
        indices.push(
            apex, ringBase, ringBase + 1,
            apex, ringBase + 1, ringBase + 2,
            apex, ringBase + 2, ringBase + 3,
            apex, ringBase + 3, ringBase
        );
        vBase += 5;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setIndex(indices);
    return geo;
}

/** Displaced low-poly limestone boulder BufferGeometry for embankment outcrops. */
export function createBoulderGeometry() {
    const geo = new THREE.IcosahedronGeometry(0.85, 2);
    const pos = geo.getAttribute('position');
    const col = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i);
        let y = pos.getY(i);
        let z = pos.getZ(i);
        const n = 0.72 + 0.34 * seededRand(Math.round(x * 13) * 17.1 + Math.round(y * 13) * 29.3 + Math.round(z * 13) * 43.7);
        x *= n * 1.25;
        y *= n * 0.68;
        z *= n * 1.05;
        if (y < -0.22) y = -0.22; // flatten bottom so boulder seats firmly into embankment
        pos.setXYZ(i, x, y, z);
        const top = clamp((y + 0.25) / 0.85, 0.0, 1.0);
        // Mossy olive base blending into weathered warm grey Dolomite limestone top
        col[i * 3] = 0.24 + top * 0.28;
        col[i * 3 + 1] = 0.29 + top * 0.24;
        col[i * 3 + 2] = 0.19 + top * 0.28;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.computeVertexNormals();
    return geo;
}

// ============================================================================
// GEOMETRY BUILDERS (ROAD, KERBS WITH VERIFIED +Y NORMALS, TERRAIN, FOLIAGE)
// ============================================================================

export function buildTrackRoadGeometry() {
    const N = TRACK_SAMPLES.length;
    const positions = [];
    const uvs = [];
    const indices = [];

    const linePositions = [];
    const lineUvs = [];

    const halfW = CIRCUIT_CONSTANTS.HALF_TRACK_WIDTH;

    for (let i = 0; i < N; i++) {
        const s = TRACK_SAMPLES[i];
        const p = s.position;
        const b = s.binormal;
        const y = s.groundY;

        const lx = p.x - b.x * halfW;
        const lz = p.z - b.z * halfW;
        const rx = p.x + b.x * halfW;
        const rz = p.z + b.z * halfW;

        positions.push(lx, y, lz);
        positions.push(rx, y, rz);

        const vAsphalt = s.arcDist / 4.2;
        uvs.push(0, vAsphalt);
        uvs.push(3.5, vAsphalt);

        linePositions.push(lx, y + 0.005, lz);
        linePositions.push(rx, y + 0.005, rz);
        const vLine = s.arcDist / 12.0;
        lineUvs.push(0, vLine);
        lineUvs.push(1, vLine);

        const i0 = i * 2;
        const i1 = i0 + 1;
        const i2 = ((i + 1) % N) * 2;
        const i3 = i2 + 1;
        // i0 -> i1 is +binormal (+X on straight), i0 -> i2 is +tangent (-Z on straight)
        // (+X) x (-Z) = +Y upward normal!
        indices.push(i0, i1, i2, i2, i1, i3);
    }

    const roadGeo = new THREE.BufferGeometry();
    roadGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    roadGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    roadGeo.setIndex(indices);
    roadGeo.computeVertexNormals();

    const lineGeo = new THREE.BufferGeometry();
    lineGeo.setAttribute('position', new THREE.Float32BufferAttribute(linePositions, 3));
    lineGeo.setAttribute('uv', new THREE.Float32BufferAttribute(lineUvs, 2));
    lineGeo.setIndex(indices);
    lineGeo.computeVertexNormals();

    return { roadGeo, lineGeo };
}

export function buildPitLaneGeometry() {
    const NP = PIT_SAMPLES.length;
    const positions = [];
    const uvs = [];
    const lineUvs = [];
    const indices = [];
    const halfPit = CIRCUIT_CONSTANTS.PIT_HALF_WIDTH;

    for (let i = 0; i < NP; i++) {
        const s = PIT_SAMPLES[i];
        const p = s.position;
        const b = s.binormal;
        // Sit 2mm above main straight in pit apron, tapering smoothly down to 0.5mm at entry/exit ends
        const endTaper = Math.min(1.0, Math.min(i, NP - 1 - i) / 14.0);
        const y = s.groundY + 0.001 + 0.002 * endTaper;

        positions.push(p.x - b.x * halfPit, y, p.z - b.z * halfPit);
        positions.push(p.x + b.x * halfPit, y, p.z + b.z * halfPit);

        uvs.push(0, s.arcDist / 4.2);
        uvs.push(1.4, s.arcDist / 4.2);
        lineUvs.push(0, s.arcDist / 10.0);
        lineUvs.push(1, s.arcDist / 10.0);

        if (i < NP - 1) {
            const i0 = i * 2;
            const i1 = i0 + 1;
            const i2 = i0 + 2;
            const i3 = i0 + 3;
            indices.push(i0, i1, i2, i2, i1, i3);
        }
    }

    const pitGeo = new THREE.BufferGeometry();
    pitGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    pitGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    pitGeo.setIndex(indices);
    pitGeo.computeVertexNormals();

    const pitLineGeo = new THREE.BufferGeometry();
    pitLineGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions.map((v, idx) => (idx % 3 === 1 ? v + 0.003 : v)), 3));
    pitLineGeo.setAttribute('uv', new THREE.Float32BufferAttribute(lineUvs, 2));
    pitLineGeo.setIndex(indices);
    pitLineGeo.computeVertexNormals();

    return { pitGeo, pitLineGeo };
}

function isPitCurbGapSample(sample) {
    const x = sample.position.x;
    const z = sample.position.z;
    if (x < -2.0 || x > 22.0) return false;
    // Pit entry transition (Z in [26, 74]) and pit exit transition (Z in [-174, -112])
    return (z > 25.5 && z < 73.5) || (z > -173.5 && z < -111.5);
}

/**
 * Builds 3D beveled FIA left & right kerbs (`curbL` & `curbR`) with strictly
 * upward (+Y) normals across every cross-section strip and zero z-fighting.
 */
export function buildBeveledKerbGeometries() {
    const N = TRACK_SAMPLES.length;
    const halfW = CIRCUIT_CONSTANTS.HALF_TRACK_WIDTH;
    const kerbW = CIRCUIT_CONSTANTS.KERB_WIDTH;

    // 4-point beveled profile from track inner edge (t=0) to outer verge edge (t=1):
    // yOffset stays in [0.018 .. 0.045] along top deck, dropping to 0.006 at outer edge
    const profileT = [0.00, 0.16, 0.84, 1.00];
    const profileY = [0.018, 0.045, 0.042, 0.006];

    const posL = [];
    const uvL = [];
    const idxL = [];

    const posR = [];
    const uvR = [];
    const idxR = [];
    const rowMapR = new Int32Array(N).fill(-1);
    let rCount = 0;

    for (let i = 0; i < N; i++) {
        const s = TRACK_SAMPLES[i];
        const p = s.position;
        const b = s.binormal;
        const y0 = s.groundY;
        const vCoord = s.arcDist / 6.0; // 4 FIA slabs per 6m repeat

        // Left kerb: columns j=0..3 MUST order from LEFTMOST (-8.75) -> RIGHTMOST (-7.50)
        // so +j direction aligns strictly with +binormal -> guarantees +Y upward winding!
        for (let k = 3; k >= 0; k--) {
            const t = profileT[k];
            const d = -(halfW + t * kerbW);
            posL.push(p.x + b.x * d, y0 + profileY[k], p.z + b.z * d);
            uvL.push(t, vCoord);
        }

        // Right kerb: emit active rows only (omitting pit entry/exit openings so zero unreferenced verts)
        if (!isPitCurbGapSample(s)) {
            rowMapR[i] = rCount++;
            for (let k = 0; k < 4; k++) {
                const t = profileT[k];
                const d = halfW + t * kerbW;
                posR.push(p.x + b.x * d, y0 + profileY[k], p.z + b.z * d);
                uvR.push(t, vCoord);
            }
        }
    }

    for (let i = 0; i < N; i++) {
        const nextI = (i + 1) % N;
        for (let j = 0; j < 3; j++) {
            const a = i * 4 + j;
            const bIdx = a + 1;
            const c = nextI * 4 + j;
            const dIdx = c + 1;
            idxL.push(a, bIdx, c, c, bIdx, dIdx);

            const rA = rowMapR[i];
            const rC = rowMapR[nextI];
            if (rA >= 0 && rC >= 0) {
                const ra = rA * 4 + j;
                const rb = ra + 1;
                const rc = rC * 4 + j;
                const rd = rc + 1;
                idxR.push(ra, rb, rc, rc, rb, rd);
            }
        }
    }

    const curbLGeo = new THREE.BufferGeometry();
    curbLGeo.setAttribute('position', new THREE.Float32BufferAttribute(posL, 3));
    curbLGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvL, 2));
    curbLGeo.setIndex(idxL);
    curbLGeo.computeVertexNormals();

    const curbRGeo = new THREE.BufferGeometry();
    curbRGeo.setAttribute('position', new THREE.Float32BufferAttribute(posR, 3));
    curbRGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvR, 2));
    curbRGeo.setIndex(idxR);
    curbRGeo.computeVertexNormals();

    return { curbLGeo, curbRGeo };
}

export function buildGravelTrapsGeometry() {
    const N = TRACK_SAMPLES.length;
    const kerbOut = CIRCUIT_CONSTANTS.KERB_OUTER_OFFSET;
    const barrierOff = CIRCUIT_CONSTANTS.BARRIER_OFFSET - 0.12;
    const positions = [];
    const uvs = [];
    const indices = [];

    for (const sideSign of [-1, 1]) {
        let stripOpen = false;
        let prevIdxA = -1;
        let prevIdxB = -1;

        for (let i = 0; i < N; i++) {
            const s = TRACK_SAMPLES[i];
            const inPitApron = (s.position.x > 6.5 && s.position.x < 24.0 && s.position.z > -168.0 && s.position.z < 70.0);
            const isGravelHere = !inPitApron && (s.curvature * sideSign < 0.0) && Math.abs(s.curvature) > 0.011;

            if (isGravelHere) {
                const p = s.position;
                const b = s.binormal;
                const xIn = p.x + b.x * sideSign * kerbOut;
                const zIn = p.z + b.z * sideSign * kerbOut;
                const xOut = p.x + b.x * sideSign * barrierOff;
                const zOut = p.z + b.z * sideSign * barrierOff;

                const yIn = getTerrainHeight(xIn, zIn) + 0.014;
                const yOut = getTerrainHeight(xOut, zOut) + 0.014;

                const idxA = positions.length / 3;
                if (sideSign > 0) {
                    positions.push(xIn, yIn, zIn, xOut, yOut, zOut);
                    uvs.push(0, s.arcDist * 0.25, 1, s.arcDist * 0.25);
                } else {
                    positions.push(xOut, yOut, zOut, xIn, yIn, zIn);
                    uvs.push(1, s.arcDist * 0.25, 0, s.arcDist * 0.25);
                }
                const idxB = idxA + 1;

                if (stripOpen) {
                    indices.push(prevIdxA, prevIdxB, idxA, idxA, prevIdxB, idxB);
                }
                prevIdxA = idxA;
                prevIdxB = idxB;
                stripOpen = true;
            } else {
                stripOpen = false;
            }
        }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
}

export function buildTerrainGeometry() {
    // Non-uniform rectilinear grid: dense ~2.2m resolution across the full circuit AABB,
    // expanding smoothly outward to +/-1100m so there are ZERO cracks or T-junctions.
    function makeAxisCoords(innerMin, innerMax, innerStep, outerMin, outerMax) {
        const coords = [];
        // Left outer ramp
        const leftSteps = [outerMin, -700, -420, -240, -150];
        for (const v of leftSteps) {
            if (v < innerMin - 5) coords.push(v);
        }
        for (let v = innerMin; v <= innerMax + 0.01; v += innerStep) {
            coords.push(v);
        }
        const rightSteps = [innerMax + 35, innerMax + 95, innerMax + 190, innerMax + 340, innerMax + 580, outerMax];
        for (const v of rightSteps) {
            coords.push(v);
        }
        return coords;
    }

    const xs = makeAxisCoords(-80, 305, 2.35, -1100, 1100);
    const zs = makeAxisCoords(-355, 225, 2.55, -1100, 1100);
    const nx = xs.length;
    const nz = zs.length;

    const positions = new Float32Array(nx * nz * 3);
    const uvs = new Float32Array(nx * nz * 2);
    const colors = new Float32Array(nx * nz * 3);
    const indices = new Uint32Array((nx - 1) * (nz - 1) * 6);

    const surfScratch = {};
    const halfW = CIRCUIT_CONSTANTS.HALF_TRACK_WIDTH;
    const kerbOuter = CIRCUIT_CONSTANTS.KERB_OUTER_OFFSET;

    let ptr = 0;
    let uvPtr = 0;
    let colPtr = 0;

    for (let iz = 0; iz < nz; iz++) {
        const z = zs[iz];
        for (let ix = 0; ix < nx; ix++) {
            const x = xs[ix];
            const surf = queryTrackSurface(x, z, surfScratch);
            let y = surf.groundY;

            // Depress terrain slightly strictly beneath the asphalt surface so triangles never poke
            // through road curves, while meeting the road/kerb outer edge cleanly at groundY!
            const absD = Math.abs(surf.signedOffset);
            if (absD < kerbOuter - 0.15) {
                const t = clamp((absD - (halfW - 0.35)) / ((kerbOuter - 0.15) - (halfW - 0.35)), 0, 1);
                y -= 0.08 * (1.0 - t);
            } else if (surf.onPit) {
                const t = clamp((Math.abs(surf.pitOffset) - (CIRCUIT_CONSTANTS.PIT_HALF_WIDTH - 0.35)) / 0.55, 0, 1);
                y -= 0.07 * (1.0 - t);
            }

            positions[ptr++] = x;
            positions[ptr++] = y;
            positions[ptr++] = z;

            uvs[uvPtr++] = x * 0.08;
            uvs[uvPtr++] = z * 0.08;

            // Vertex tint: Tuscan meadow variation + darker shoulder near barriers + warm limestone hillsides
            const hillMix = clamp((y - 2.0) / 14.0, 0, 1);
            const micro = seededRand(Math.round(x * 0.37) * 73 + Math.round(z * 0.41) * 19);
            const vergeDark = absD < CIRCUIT_CONSTANTS.BARRIER_OFFSET + 1.5 ? 0.86 : 1.0;

            const r = (0.28 + 0.18 * hillMix + 0.05 * micro) * vergeDark;
            const g = (0.46 - 0.04 * hillMix + 0.06 * micro) * vergeDark;
            const b = (0.22 + 0.06 * hillMix + 0.03 * micro) * vergeDark;
            colors[colPtr++] = r;
            colors[colPtr++] = g;
            colors[colPtr++] = b;
        }
    }

    let idxPtr = 0;
    for (let iz = 0; iz < nz - 1; iz++) {
        for (let ix = 0; ix < nx - 1; ix++) {
            const a = iz * nx + ix;
            const b = a + 1;
            const c = a + nx;
            const d = c + 1;
            // (+X) x (+Z) = -Y, so (a, c, b, c, d, b) gives +Y upward normals!
            indices[idxPtr++] = a;
            indices[idxPtr++] = c;
            indices[idxPtr++] = b;
            indices[idxPtr++] = c;
            indices[idxPtr++] = d;
            indices[idxPtr++] = b;
        }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.setIndex(new THREE.BufferAttribute(indices, 1));
    geo.computeVertexNormals();
    return geo;
}

/**
 * Builds a multi-card 3D botanical foliage cluster (6 intersecting curved branch cards)
 * for lush tree canopies with zero flat cross-card look.
 */
/**
 * Merges indexed or non-indexed BufferGeometries into a single indexed BufferGeometry
 * (supporting position, normal, uv, and optional vertex color attributes).
 */
function mergeIndexedGeometries(parts) {
    const positions = [];
    const normals = [];
    const uvs = [];
    const colors = [];
    const indices = [];
    let hasColors = false;

    for (const part of parts) {
        const geo = part.geo;
        const posAttr = geo.getAttribute('position');
        const norAttr = geo.getAttribute('normal');
        const uvAttr = geo.getAttribute('uv');
        const colAttr = geo.getAttribute('color');
        const idxAttr = geo.getIndex();
        const baseVertex = positions.length / 3;
        if (colAttr || typeof part.colorFn === 'function') hasColors = true;

        for (let i = 0; i < posAttr.count; i++) {
            const px = posAttr.getX(i), py = posAttr.getY(i), pz = posAttr.getZ(i);
            positions.push(px, py, pz);
            if (norAttr) normals.push(norAttr.getX(i), norAttr.getY(i), norAttr.getZ(i));
            else normals.push(0, 1, 0);
            if (uvAttr) uvs.push(uvAttr.getX(i), uvAttr.getY(i));
            else uvs.push(0, 0);

            if (typeof part.colorFn === 'function') {
                const nx = norAttr ? norAttr.getX(i) : 0;
                const ny = norAttr ? norAttr.getY(i) : 1;
                const nz = norAttr ? norAttr.getZ(i) : 0;
                const c = part.colorFn(px, py, pz, nx, ny, nz);
                colors.push(c[0], c[1], c[2]);
            } else if (colAttr) {
                colors.push(colAttr.getX(i), colAttr.getY(i), colAttr.getZ(i));
            } else {
                colors.push(1, 1, 1);
            }
        }

        if (idxAttr) {
            for (let k = 0; k < idxAttr.count; k++) {
                indices.push(baseVertex + idxAttr.getX(k));
            }
        } else {
            for (let k = 0; k < posAttr.count; k++) {
                indices.push(baseVertex + k);
            }
        }
    }

    const merged = new THREE.BufferGeometry();
    merged.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    merged.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    merged.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    if (hasColors) {
        merged.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    }
    merged.setIndex(indices);
    return merged;
}

/**
 * Builds a contoured ergonomic stadium bucket seat geometry (`~72 tris`, origin `y=0` at base,
 * facing `+Z`) with pan cushion, side thigh/shoulder bolsters, and angled backrest.
 */
export function buildBucketSeatGeometry() {
    const mkPart = (w, h, d, x, y, z, rx = 0, ry = 0, rz = 0, aoWeight = 1.0) => {
        const g = new THREE.BoxGeometry(w, h, d);
        if (rx) g.rotateX(rx);
        if (ry) g.rotateY(ry);
        if (rz) g.rotateZ(rz);
        g.translate(x, y, z);
        return {
            geo: g,
            colorFn: (_px, py) => {
                const s = clamp(0.68 + py * 0.52, 0.68, 1.04) * aoWeight;
                return [s, s, s];
            }
        };
    };
    return mergeIndexedGeometries([
        mkPart(0.46, 0.08, 0.42, 0, 0.04, 0.06, 0, 0, 0, 0.85),
        mkPart(0.08, 0.14, 0.44, -0.22, 0.08, 0.06, 0, 0, -0.14, 0.96),
        mkPart(0.08, 0.14, 0.44,  0.22, 0.08, 0.06, 0, 0,  0.14, 0.96),
        mkPart(0.42, 0.54, 0.08, 0, 0.34, -0.16, -0.16, 0, 0, 1.02),
        mkPart(0.08, 0.52, 0.13, -0.21, 0.34, -0.13, -0.16, 0.15, 0, 0.98),
        mkPart(0.08, 0.52, 0.13,  0.21, 0.34, -0.13, -0.16, -0.15, 0, 0.98)
    ]);
}

/**
 * Builds anatomical multi-limb procedural human fallback meshes matching the exact
 * persona origins (`Seated` y=0 at seat pan, `Standing` y=0 at shoe soles, facing `+Z`)
 * and semantic atlas UVs (`crowd_personas.glb` hot-swaps these cleanly in browser).
 */
export function buildCrowdPersonaFallbackGeometries() {
    const ATLAS = {
        jacket: [0.10, 0.90, 0.04, 0.20],
        skin:   [0.10, 0.90, 0.28, 0.44],
        pants:  [0.10, 0.90, 0.50, 0.64],
        hair:   [0.06, 0.42, 0.70, 0.82],
        shoes:  [0.54, 0.92, 0.70, 0.82],
        helmet: [0.06, 0.42, 0.88, 0.98],
        phone:  [0.54, 0.92, 0.88, 0.98]
    };

    function remapUv(geo, bandKey) {
        const [u0, u1, v0, v1] = ATLAS[bandKey];
        const uv = geo.getAttribute('uv');
        for (let i = 0; i < uv.count; i++) {
            uv.setXY(i, u0 + uv.getX(i) * (u1 - u0), v0 + uv.getY(i) * (v1 - v0));
        }
        return geo;
    }

    function cylPart(rTop, rBot, h, band, { x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, segs = 6 } = {}) {
        const g = new THREE.CylinderGeometry(rTop, rBot, h, segs, 1);
        remapUv(g, band);
        if (rx) g.rotateX(rx);
        if (ry) g.rotateY(ry);
        if (rz) g.rotateZ(rz);
        g.translate(x, y, z);
        return { geo: g };
    }

    function boxPart(w, h, d, band, { x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0 } = {}) {
        const g = new THREE.BoxGeometry(w, h, d);
        remapUv(g, band);
        if (rx) g.rotateX(rx);
        if (ry) g.rotateY(ry);
        if (rz) g.rotateZ(rz);
        g.translate(x, y, z);
        return { geo: g };
    }

    function addSeatedBase(parts, leanX = 0.04) {
        for (const sx of [-0.105, 0.105]) {
            parts.push(cylPart(0.072, 0.062, 0.36, 'pants', { x: sx, y: 0.06, z: 0.17, rx: Math.PI * 0.5 }));
            parts.push(cylPart(0.060, 0.046, 0.42, 'pants', { x: sx, y: -0.16, z: 0.35 }));
            parts.push(boxPart(0.095, 0.07, 0.19, 'shoes', { x: sx, y: -0.39, z: 0.40 }));
        }
        parts.push(cylPart(0.175, 0.135, 0.48, 'jacket', { x: 0, y: 0.31, z: leanX * 0.35, rx: leanX }));
        parts.push(cylPart(0.055, 0.062, 0.10, 'skin', { x: 0, y: 0.58, z: leanX * 0.5 }));
        parts.push(cylPart(0.095, 0.088, 0.20, 'skin', { x: 0, y: 0.72, z: leanX * 0.6 }));
        parts.push(cylPart(0.100, 0.102, 0.09, 'hair', { x: 0, y: 0.82, z: leanX * 0.5 - 0.01 }));
    }

    function addStandingBase(parts, wideX = 0.105, bodyBand = 'jacket', isHelmeted = false) {
        for (const sx of [-wideX, wideX]) {
            parts.push(boxPart(0.10, 0.08, 0.22, 'shoes', { x: sx, y: 0.04, z: 0.04 }));
            parts.push(cylPart(0.062, 0.048, 0.42, 'pants', { x: sx, y: 0.28, z: 0.0 }));
            parts.push(cylPart(0.078, 0.062, 0.44, 'pants', { x: sx, y: 0.68, z: 0.0 }));
        }
        parts.push(boxPart(0.30, 0.14, 0.18, 'pants', { x: 0, y: 0.89, z: 0.0 }));
        parts.push(cylPart(0.182, 0.138, 0.50, bodyBand, { x: 0, y: 1.18, z: 0.0 }));
        parts.push(cylPart(0.056, 0.064, 0.10, 'skin', { x: 0, y: 1.46, z: 0.0 }));
        if (isHelmeted) {
            parts.push(cylPart(0.125, 0.118, 0.24, 'helmet', { x: 0, y: 1.62, z: 0.0, segs: 8 }));
            parts.push(boxPart(0.17, 0.085, 0.06, 'shoes', { x: 0, y: 1.62, z: 0.108 }));
        } else {
            parts.push(cylPart(0.098, 0.088, 0.21, 'skin', { x: 0, y: 1.61, z: 0.0 }));
            parts.push(cylPart(0.104, 0.104, 0.09, 'hair', { x: 0, y: 1.71, z: -0.01 }));
        }
    }

    const seatedWatchParts = [];
    addSeatedBase(seatedWatchParts, 0.03);
    for (const sx of [-0.21, 0.21]) {
        seatedWatchParts.push(cylPart(0.048, 0.040, 0.26, 'jacket', { x: sx, y: 0.41, z: 0.05, rx: 0.42 }));
        seatedWatchParts.push(cylPart(0.040, 0.034, 0.22, 'skin', { x: sx * 0.72, y: 0.29, z: 0.20, rx: 1.25 }));
    }

    const seatedCheerParts = [];
    addSeatedBase(seatedCheerParts, 0.10);
    seatedCheerParts.push(cylPart(0.046, 0.038, 0.28, 'jacket', { x: -0.22, y: 0.64, z: 0.05, rz: 0.28 }));
    seatedCheerParts.push(cylPart(0.038, 0.032, 0.24, 'skin', { x: -0.27, y: 0.84, z: 0.08, rz: 0.14 }));
    seatedCheerParts.push(cylPart(0.046, 0.038, 0.28, 'jacket', { x: 0.22, y: 0.66, z: 0.09, rz: -0.26, rx: 0.18 }));
    seatedCheerParts.push(cylPart(0.038, 0.032, 0.25, 'skin', { x: 0.27, y: 0.88, z: 0.12, rz: -0.12 }));

    const standingCheerParts = [];
    addStandingBase(standingCheerParts, 0.105, 'jacket', false);
    standingCheerParts.push(cylPart(0.048, 0.040, 0.28, 'jacket', { x: -0.23, y: 1.50, z: 0.04, rz: 0.30 }));
    standingCheerParts.push(cylPart(0.038, 0.032, 0.24, 'skin', { x: -0.29, y: 1.72, z: 0.07, rz: 0.15 }));
    standingCheerParts.push(cylPart(0.048, 0.040, 0.28, 'jacket', { x: 0.23, y: 1.52, z: 0.07, rz: -0.28, rx: 0.16 }));
    standingCheerParts.push(cylPart(0.038, 0.032, 0.25, 'skin', { x: 0.28, y: 1.75, z: 0.10, rz: -0.10 }));

    const standingPhoneParts = [];
    addStandingBase(standingPhoneParts, 0.10, 'jacket', false);
    for (const sx of [-0.21, 0.21]) {
        standingPhoneParts.push(cylPart(0.046, 0.038, 0.26, 'jacket', { x: sx, y: 1.32, z: 0.09, rx: 0.72 }));
        standingPhoneParts.push(cylPart(0.038, 0.032, 0.24, 'skin', { x: sx * 0.56, y: 1.44, z: 0.26, rx: 1.05, rz: -sx * 0.9 }));
    }
    standingPhoneParts.push(boxPart(0.095, 0.15, 0.02, 'shoes', { x: 0, y: 1.50, z: 0.36, rx: -0.18 }));
    standingPhoneParts.push(boxPart(0.08, 0.13, 0.008, 'phone', { x: 0, y: 1.50, z: 0.371, rx: -0.18 }));

    const marshalParts = [];
    addStandingBase(marshalParts, 0.105, 'jacket', false);
    marshalParts.push(boxPart(0.18, 0.035, 0.10, 'jacket', { x: 0, y: 1.69, z: 0.11 }));
    marshalParts.push(cylPart(0.048, 0.038, 0.26, 'jacket', { x: -0.22, y: 1.28, z: 0.02, rz: -0.14 }));
    marshalParts.push(cylPart(0.038, 0.032, 0.22, 'skin', { x: -0.24, y: 1.06, z: 0.06, rx: 0.3 }));
    marshalParts.push(cylPart(0.048, 0.038, 0.26, 'jacket', { x: 0.23, y: 1.32, z: 0.11, rx: 0.85, rz: -0.22 }));
    marshalParts.push(cylPart(0.038, 0.032, 0.22, 'skin', { x: 0.27, y: 1.26, z: 0.26, rx: 1.15 }));

    const mechanicParts = [];
    addStandingBase(mechanicParts, 0.135, 'jacket', true);
    for (const sx of [-0.23, 0.23]) {
        mechanicParts.push(cylPart(0.052, 0.042, 0.26, 'jacket', { x: sx, y: 1.28, z: 0.10, rx: 0.78 }));
        mechanicParts.push(cylPart(0.042, 0.036, 0.24, 'shoes', { x: sx * 0.72, y: 1.14, z: 0.27, rx: 1.32 }));
    }

    return {
        Spectator_Seated_Watch: mergeIndexedGeometries(seatedWatchParts),
        Spectator_Seated_Cheer: mergeIndexedGeometries(seatedCheerParts),
        Spectator_Standing_Cheer: mergeIndexedGeometries(standingCheerParts),
        Spectator_Standing_Phone: mergeIndexedGeometries(standingPhoneParts),
        Marshal_Trackside: mergeIndexedGeometries(marshalParts),
        Pit_Mechanic: mergeIndexedGeometries(mechanicParts)
    };
}

/**
 * Builds a multi-band 360-degree mountain amphitheater ring with vertex colors and +Y upward normals.
 */
export function buildMountainRingGeometry({ centerX, centerZ, rInner, rOuter, radialSegs, angularSegs, minPeakH, maxPeakH, isAlpine }) {
    const rVerts = radialSegs + 1;
    const aVerts = angularSegs + 1; // seamless wrap column at ia = angularSegs (u = 1.0)
    const positions = new Float32Array(rVerts * aVerts * 3);
    const colors = new Float32Array(rVerts * aVerts * 3);
    const uvs = new Float32Array(rVerts * aVerts * 2);
    const ridgeProfiles = isAlpine ? new Float32Array(rVerts * aVerts) : null;
    const indices = [];

    let ptr = 0;
    let colPtr = 0;
    let uvPtr = 0;
    let rpPtr = 0;

    for (let ia = 0; ia < aVerts; ia++) {
        const angIdx = ia % angularSegs;
        const ang = (angIdx / angularSegs) * Math.PI * 2.0;
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);

        // Domain-warped ridged Dolomite peaks + sharp secondary alpine spurs (no smooth sine Play-Doh!)
        const angW = ang + Math.sin(ang * 3.0 - 0.5) * 0.14 + Math.cos(ang * 7.0 + 1.2) * 0.05;
        const w1 = 1.0 - Math.abs(Math.sin(angW * 3.5 + 0.65));
        const w2 = 1.0 - Math.abs(Math.sin(angW * 8.0 - 1.15));
        const w3 = 1.0 - Math.abs(Math.sin(angW * 15.0 + 2.30));
        const w4 = 1.0 - Math.abs(Math.sin(angW * 29.0 - 0.80));
        const ridgePow = Math.pow(clamp(0.44 * w1 + 0.30 * w2 + 0.17 * w3 + 0.09 * w4, 0.0, 1.0), 1.48);
        const passNotch = 0.72 + 0.28 * (0.5 + 0.5 * Math.sin(ang * 2.0 + 1.05));
        const crestH = minPeakH + (maxPeakH - minPeakH) * ridgePow * passNotch;

        for (let ir = 0; ir < rVerts; ir++) {
            const tr = ir / radialSegs; // 0 (inner skirt) -> 1 (outer backdrop)
            const rMod = Math.sin(angW * 6.0 + tr * 4.2) * (isAlpine ? 24.0 : 14.0)
                + Math.cos(ang * 13.0 - tr * 7.1) * (isAlpine ? 11.0 : 5.0);
            const r = rInner + (rOuter - rInner) * tr + rMod;
            const x = centerX + ca * r;
            const z = centerZ + sa * r;

            // Steep concave-ridged radial profile + sharp Dolomite arêtes & glacial cirque gullies
            const peakT = isAlpine ? 0.52 : 0.46;
            const ridgeDist = Math.abs(tr - peakT) / Math.max(peakT, 1.0 - peakT);
            const ridgeProfile = isAlpine
                ? Math.pow(clamp(1.0 - ridgeDist, 0.0, 1.0), 1.22) * Math.sin(Math.min(1.0, tr * 1.15) * Math.PI * 0.90)
                : Math.pow(Math.sin(tr * Math.PI * 0.95), 1.15);
            const spur = Math.pow(1.0 - Math.abs(Math.sin(angW * 16.0 + tr * 5.2)), 1.6) * (isAlpine ? 36.0 : 14.0) * ridgeProfile;
            const crag = (1.0 - Math.abs(Math.sin(ang * 31.0 - tr * 9.5))) * (isAlpine ? 14.0 : 4.5) * ridgeProfile;
            const baseSkirt = isAlpine ? 2.0 : -4.5;
            const y = baseSkirt + ridgeProfile * crestH + spur * 0.52 + crag;

            positions[ptr++] = x;
            positions[ptr++] = y;
            positions[ptr++] = z;
            uvs[uvPtr++] = ia / angularSegs;
            uvs[uvPtr++] = tr;
            if (ridgeProfiles) ridgeProfiles[rpPtr++] = ridgeProfile;

            // Subtle crisp Dolomite base colors (apex_mountain_strata_v3 blends triplanar rock & hydraulic couloirs on top)
            const facetShade = 0.74 + 0.34 * (0.5 + 0.5 * Math.sin(angW * 16.0 + tr * 5.6 + 0.9));
            if (isAlpine) {
                const rockMix = clamp((y - 38.0) / 68.0, 0.0, 1.0);
                const capMix = clamp((y - 128.0) / 52.0, 0.0, 1.0);
                const baseR = (0.11 * (1 - rockMix) + 0.28 * rockMix) * facetShade;
                const baseG = (0.19 * (1 - rockMix) + 0.29 * rockMix) * facetShade;
                const baseB = (0.11 * (1 - rockMix) + 0.33 * rockMix) * facetShade;
                colors[colPtr++] = baseR * (1 - capMix) + 0.76 * capMix;
                colors[colPtr++] = baseG * (1 - capMix) + 0.80 * capMix;
                colors[colPtr++] = baseB * (1 - capMix) + 0.88 * capMix;
            } else {
                const slopeRock = clamp((y - 26.0) / 48.0, 0.0, 1.0);
                colors[colPtr++] = (0.105 * (1 - slopeRock) + 0.25 * slopeRock) * facetShade;
                colors[colPtr++] = (0.195 * (1 - slopeRock) + 0.27 * slopeRock) * facetShade;
                colors[colPtr++] = (0.105 * (1 - slopeRock) + 0.23 * slopeRock) * facetShade;
            }
        }
    }

    for (let ia = 0; ia < angularSegs; ia++) {
        const nextA = ia + 1;
        for (let ir = 0; ir < radialSegs; ir++) {
            const a = ia * rVerts + ir;
            const b = a + 1;
            const c = nextA * rVerts + ir;
            const d = c + 1;
            // (+ang) x (+rad) = +Y upward normal!
            indices.push(a, c, b, c, d, b);
        }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    if (ridgeProfiles) geo.userData.ridgeProfiles = ridgeProfiles;
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
}

/**
 * Builds FIA emerald-green & crimson striped painted runoff aprons outside high-curvature corners.
 */
export function buildFiaRunoffApronsGeometry() {
    const N = TRACK_SAMPLES.length;
    const kerbOut = CIRCUIT_CONSTANTS.KERB_OUTER_OFFSET;
    const apronOuter = CIRCUIT_CONSTANTS.KERB_OUTER_OFFSET + 1.05; // 8.75..9.80m bordering gravel/barrier
    const positions = [];
    const uvs = [];
    const indices = [];

    for (const sideSign of [-1, 1]) {
        let stripOpen = false;
        let prevIdxA = -1;
        let prevIdxB = -1;

        for (let i = 0; i < N; i++) {
            const s = TRACK_SAMPLES[i];
            const inPitApron = (s.position.x > 6.5 && s.position.x < 24.0 && s.position.z > -168.0 && s.position.z < 70.0);
            const isCornerApron = !inPitApron && (s.curvature * sideSign < 0.0) && Math.abs(s.curvature) > 0.0115;

            if (isCornerApron) {
                const p = s.position;
                const b = s.binormal;
                const xIn = p.x + b.x * sideSign * kerbOut;
                const zIn = p.z + b.z * sideSign * kerbOut;
                const xOut = p.x + b.x * sideSign * apronOuter;
                const zOut = p.z + b.z * sideSign * apronOuter;

                const yIn = getTerrainHeight(xIn, zIn) + 0.017;
                const yOut = getTerrainHeight(xOut, zOut) + 0.016;

                const idxA = positions.length / 3;
                if (sideSign > 0) {
                    positions.push(xIn, yIn, zIn, xOut, yOut, zOut);
                    uvs.push(0, s.arcDist / 3.0, 1, s.arcDist / 3.0);
                } else {
                    positions.push(xOut, yOut, zOut, xIn, yIn, zIn);
                    uvs.push(1, s.arcDist / 3.0, 0, s.arcDist / 3.0);
                }
                const idxB = idxA + 1;

                if (stripOpen) {
                    indices.push(prevIdxA, prevIdxB, idxA, idxA, prevIdxB, idxB);
                }
                prevIdxA = idxA;
                prevIdxB = idxB;
                stripOpen = true;
            } else {
                stripOpen = false;
            }
        }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
}

// ============================================================================
// BARRIER POLYLINE GENERATOR (CONTINUOUS ZERO-GAP + PIT CORRIDOR OPENING)
// ============================================================================

export function buildBarrierSegments() {
    const N = TRACK_SAMPLES.length;
    const barrierOff = CIRCUIT_CONSTANTS.BARRIER_OFFSET;
    const segments = [];

    let pitEntryJoinPt = { x: 11.2, z: 74.0 };
    let pitExitJoinPt = { x: 11.2, z: -174.0 };

    function pushLoopSide(sideSign) {
        // Walk track samples and emit continuous segments (~3.3m step, skip ONLY right side in pit opening)
        const stepSamples = 3;
        const pts = [];
        for (let i = 0; i < N; i += stepSamples) {
            const s = TRACK_SAMPLES[i];
            const px = s.position.x + s.binormal.x * sideSign * barrierOff;
            const pz = s.position.z + s.binormal.z * sideSign * barrierOff;

            // Leave right (+1) circuit offset open across Pit Corridor (PIT_EXIT_Z .. PIT_ENTRY_Z)
            const inPitOpening = (sideSign > 0) &&
                (px > -2.0 && px < 25.0 && pz > CIRCUIT_CONSTANTS.PIT_EXIT_Z && pz < CIRCUIT_CONSTANTS.PIT_ENTRY_Z);

            pts.push({ x: px, z: pz, skip: inPitOpening });
        }

        const M = pts.length;
        for (let k = 0; k < M; k++) {
            const a = pts[k];
            const b = pts[(k + 1) % M];
            if (sideSign > 0) {
                if (a.skip && !b.skip && b.z < -150) pitExitJoinPt = { x: b.x, z: b.z };
                if (!a.skip && b.skip && a.z > 50) pitEntryJoinPt = { x: a.x, z: a.z };
            }
            if (a.skip || b.skip) continue;
            const ya = getTerrainHeight(a.x, a.z);
            const yb = getTerrainHeight(b.x, b.z);
            segments.push({ ax: a.x, ay: ya, az: a.z, bx: b.x, by: yb, bz: b.z });
        }
    }

    pushLoopSide(-1);
    pushLoopSide(1);

    // Outer Pit Corridor Armco Barrier connecting exact right-side join points seamlessly
    const pitOuterWaypoints = [
        pitEntryJoinPt,
        { x: 14.4, z: 54.0 },
        { x: 17.6, z: 34.0 },
        { x: 17.6, z: 0.0 },
        { x: 17.6, z: -50.0 },
        { x: 17.6, z: -116.0 },
        { x: 14.5, z: -146.0 },
        pitExitJoinPt
    ];
    for (let w = 0; w < pitOuterWaypoints.length - 1; w++) {
        const p0 = pitOuterWaypoints[w];
        const p1 = pitOuterWaypoints[w + 1];
        const dist = Math.hypot(p1.x - p0.x, p1.z - p0.z);
        const subCount = Math.max(1, Math.round(dist / 3.3));
        for (let s = 0; s < subCount; s++) {
            const t0 = s / subCount;
            const t1 = (s + 1) / subCount;
            const ax = p0.x + (p1.x - p0.x) * t0;
            const az = p0.z + (p1.z - p0.z) * t0;
            const bx = p0.x + (p1.x - p0.x) * t1;
            const bz = p0.z + (p1.z - p0.z) * t1;
            segments.push({
                ax, ay: getTerrainHeight(ax, az), az,
                bx, by: getTerrainHeight(bx, bz), bz
            });
        }
    }

    return segments;
}
