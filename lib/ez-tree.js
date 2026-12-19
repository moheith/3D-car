/**
 * @file lib/ez-tree.js
 * @description Clean procedural 3D tree & botanical foliage generator for Apex Sovereign GT.
 * Adapted from MIT-licensed @dgreenheck/ez-tree v1.1.0 (https://github.com/dgreenheck/ez-tree).
 *
 * MIT License — Copyright (c) 2024 Dan Greenheck / Apex Sovereign GT Integration.
 *
 * Generates recursive organic curving branch skeletons with tubular tapered bark geometry
 * and crossed perpendicular (`Billboard.Double`) foliage cluster cards with spherical rounded
 * canopy normals (`roundedNormals: true`) and baked per-vertex Ambient Occlusion.
 *
 * Zero external dependencies beyond `./three.module.min.js`.
 */

import * as THREE from './three.module.min.js';

const LOCAL_UP = new THREE.Vector3(0, 1, 0);

function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
}

/**
 * Deterministic Mulberry32 PRNG for reproducible botanical variation.
 * @param {number} seed
 * @returns {() => number}
 */
function createRng(seed) {
    let t = (seed >>> 0) || 1;
    return function nextRand() {
        t += 0x6d2b79f5;
        let r = Math.imul(t ^ (t >>> 15), 1 | t);
        r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
        return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
    };
}

function randRange(rng, min, max) {
    return min + rng() * (max - min);
}

/**
 * Curated 4-species Mediterranean & Autodromo presets matching ez-tree parameter layout.
 */
export const EZ_TREE_PRESETS = {
    stonePine: {
        seed: 1047,
        bark: { type: 'pine', tint: 0x9b7a62, textured: true },
        branch: {
            levels: 2,
            children: [5, 3],
            start: [0.55, 0.40],
            stop: [0.97, 0.98],
            angle: [0.68, 0.56],
            gnarliness: [0.06, 0.13, 0.18],
            length: [3.25, 2.25, 1.15],
            radius: [0.24, 0.48, 0.52],
            sections: [4, 3, 1],
            segments: [5, 3, 3],
            taper: [0.62, 0.64, 0.55],
            twist: [0.38, 0.45],
            rootFlare: 1.38,
            force: { direction: [0, 1, 0], strength: 0.08 },
            umbrellaSpread: true
        },
        leaves: {
            billboard: 'double',
            count: 2,
            start: 0.18,
            size: 1.76,
            sizeVariance: 0.28,
            aspect: 0.76,
            angleSpread: 0.36,
            roundedNormals: true,
            aoMin: 0.38,
            aoMax: 1.04,
            minLevel: 2,
            umbrellaFlatten: 0.60
        }
    },
    monzaOak: {
        seed: 2203,
        bark: { type: 'oak', tint: 0x8d7b6b, textured: true },
        branch: {
            levels: 2,
            children: [4, 3],
            start: [0.46, 0.38],
            stop: [0.96, 0.98],
            angle: [0.74, 0.68],
            gnarliness: [0.16, 0.24, 0.28],
            length: [2.20, 1.75, 1.08],
            radius: [0.26, 0.54, 0.55],
            sections: [4, 3, 1],
            segments: [5, 3, 3],
            taper: [0.64, 0.62, 0.56],
            twist: [0.42, 0.55],
            rootFlare: 1.44,
            force: { direction: [0, 1, 0], strength: 0.14 }
        },
        leaves: {
            billboard: 'double',
            count: 2,
            start: 0.15,
            size: 1.66,
            sizeVariance: 0.28,
            aspect: 0.92,
            angleSpread: 0.54,
            roundedNormals: true,
            aoMin: 0.38,
            aoMax: 1.05,
            minLevel: 2
        }
    },
    italianCypress: {
        seed: 3307,
        bark: { type: 'cypress', tint: 0x746353, textured: true },
        branch: {
            levels: 1,
            children: [7],
            start: [0.12],
            stop: [0.96],
            angle: [0.32],
            gnarliness: [0.02, 0.05],
            length: [7.20, 0.78],
            radius: [0.15, 0.36],
            sections: [4, 1],
            segments: [4, 3],
            taper: [0.82, 0.65],
            twist: [0.95],
            rootFlare: 1.24,
            force: { direction: [0, 1, 0], strength: 0.22 }
        },
        leaves: {
            billboard: 'double',
            count: 2,
            start: 0.08,
            size: 1.54,
            sizeVariance: 0.18,
            aspect: 1.38,
            angleSpread: 0.22,
            roundedNormals: true,
            aoMin: 0.40,
            aoMax: 1.04,
            minLevel: 0,
            spireTaper: true
        }
    },
    roadsideShrub: {
        seed: 4409,
        bark: { type: 'oak', tint: 0x7c6a58, textured: true },
        branch: {
            levels: 1,
            children: [5],
            start: [0.14],
            stop: [0.85],
            angle: [0.88],
            gnarliness: [0.18, 0.22],
            length: [0.42, 0.68],
            radius: [0.06, 0.60],
            sections: [1, 1],
            segments: [4, 3],
            taper: [0.68, 0.58],
            twist: [0.60],
            rootFlare: 1.18,
            force: { direction: [0, 1, 0], strength: 0.04 }
        },
        leaves: {
            billboard: 'double',
            count: 2,
            start: 0.20,
            size: 1.14,
            sizeVariance: 0.26,
            aspect: 0.88,
            angleSpread: 0.48,
            roundedNormals: true,
            aoMin: 0.42,
            aoMax: 1.04,
            minLevel: 1
        }
    }
};

function cloneOptions(base, overrides) {
    const out = JSON.parse(JSON.stringify(base));
    if (!overrides) return out;
    if (overrides.seed !== undefined) out.seed = overrides.seed;
    if (overrides.bark) Object.assign(out.bark, overrides.bark);
    if (overrides.branch) Object.assign(out.branch, overrides.branch);
    if (overrides.leaves) Object.assign(out.leaves, overrides.leaves);
    return out;
}

/**
 * Procedural recursive tree generator (`EZTree`) producing merged bark branch & crossed foliage geometries.
 */
export class EZTree {
    /**
     * @param {string|Object} [presetOrOptions='stonePine']
     * @param {Object} [overrides]
     */
    constructor(presetOrOptions = 'stonePine', overrides = null) {
        let base;
        let resolvedOverrides = overrides;
        if (typeof presetOrOptions === 'string') {
            base = EZ_TREE_PRESETS[presetOrOptions] || EZ_TREE_PRESETS.stonePine;
        } else if (presetOrOptions && presetOrOptions.preset && !presetOrOptions.branch) {
            base = EZ_TREE_PRESETS[presetOrOptions.preset] || EZ_TREE_PRESETS.stonePine;
            resolvedOverrides = Object.assign({}, presetOrOptions, overrides || {});
        } else {
            base = presetOrOptions || EZ_TREE_PRESETS.stonePine;
        }
        this.options = cloneOptions(base, resolvedOverrides);
    }

    /**
     * Generates indexed `BufferGeometry` pairs `{ branches, leaves }` for the requested LOD detail.
     * @param {'hero'|'outer'} [lodDetail='hero']
     * @returns {{ branches: THREE.BufferGeometry, leaves: THREE.BufferGeometry, stats: { branchTris: number, leafTris: number } }}
     */
    createGeometry(lodDetail = 'hero') {
        const isOuter = lodDetail === 'outer';
        const opt = this.options;
        const rng = createRng(opt.seed + (isOuter ? 997 : 0));

        const branchBuf = {
            positions: [],
            normals: [],
            uvs: [],
            indices: []
        };
        const leafQueue = [];

        const bOpt = opt.branch;
        const lOpt = opt.leaves;
        const maxLevels = bOpt.levels;

        const qTmp = new THREE.Quaternion();
        const qPitch = new THREE.Quaternion();
        const qRoll = new THREE.Quaternion();
        const dirTmp = new THREE.Vector3();
        const posTmp = new THREE.Vector3();
        const perpTmp = new THREE.Vector3();
        const vTmp = new THREE.Vector3();
        const axisX = new THREE.Vector3(1, 0, 0);
        const axisY = new THREE.Vector3(0, 1, 0);
        const forceDir = bOpt.force && bOpt.force.direction
            ? new THREE.Vector3(bOpt.force.direction[0], bOpt.force.direction[1], bOpt.force.direction[2]).normalize()
            : new THREE.Vector3(0, 1, 0);
        const forceStrength = bOpt.force ? (bOpt.force.strength || 0) : 0;

        function generateBranch(origin, orientation, length, radius, level) {
            const rawSections = bOpt.sections[Math.min(level, bOpt.sections.length - 1)] || 3;
            const rawSegments = bOpt.segments[Math.min(level, bOpt.segments.length - 1)] || 4;
            const sectionCount = isOuter ? Math.max(1, Math.ceil(rawSections * 0.6)) : rawSections;
            const radialSegments = isOuter ? Math.max(3, rawSegments - 1) : rawSegments;

            const taper = bOpt.taper[Math.min(level, bOpt.taper.length - 1)] ?? 0.65;
            const gnarliness = bOpt.gnarliness[Math.min(level, bOpt.gnarliness.length - 1)] ?? 0.12;
            const secLen = length / sectionCount;
            const flare = level === 0 ? (bOpt.rootFlare || 1.25) : 1.0;

            const sections = [];
            const curPos = origin.clone();
            const curOri = orientation.clone();

            for (let s = 0; s <= sectionCount; s++) {
                const frac = s / sectionCount;
                let secRadius = radius * (1.0 - taper * frac);
                if (level === 0 && s === 0) secRadius *= flare;
                secRadius = Math.max(0.012, secRadius);

                const cols = radialSegments + 1;
                const ringStart = branchBuf.positions.length / 3;
                const vCoord = frac * Math.max(1.0, length * 0.65);

                for (let ia = 0; ia < cols; ia++) {
                    const wrapIa = ia % radialSegments;
                    const theta = (wrapIa / radialSegments) * Math.PI * 2.0;
                    vTmp.set(Math.cos(theta) * secRadius, 0, -Math.sin(theta) * secRadius)
                        .applyQuaternion(curOri)
                        .add(curPos);
                    branchBuf.positions.push(vTmp.x, vTmp.y, vTmp.z);
                    branchBuf.normals.push(0, 1, 0);
                    branchBuf.uvs.push((ia / radialSegments) * (level === 0 ? 2.0 : 1.0), vCoord);
                }

                sections.push({
                    ringStart,
                    cols,
                    pos: curPos.clone(),
                    ori: curOri.clone(),
                    radius: secRadius,
                    frac
                });

                if (s < sectionCount) {
                    // Advance along current branch direction and apply organic gnarliness + phototropism force
                    dirTmp.copy(LOCAL_UP).applyQuaternion(curOri);
                    curPos.addScaledVector(dirTmp, secLen);

                    const rx = (rng() - 0.5) * 2.0 * gnarliness;
                    const rz = (rng() - 0.5) * 2.0 * gnarliness;
                    qPitch.setFromEuler(new THREE.Euler(rx, 0, rz, 'XYZ'));
                    curOri.multiply(qPitch);

                    if (forceStrength !== 0) {
                        dirTmp.copy(LOCAL_UP).applyQuaternion(curOri);
                        qTmp.setFromUnitVectors(dirTmp, forceDir);
                        curOri.slerp(qTmp.clone().multiply(curOri), clamp(forceStrength, 0, 0.35));
                    }
                }
            }

            // Emit outward-wound cylinder quads across branch sections
            for (let s = 0; s < sectionCount; s++) {
                const r0 = sections[s];
                const r1 = sections[s + 1];
                for (let ia = 0; ia < radialSegments; ia++) {
                    const a = r0.ringStart + ia;
                    const b = a + 1;
                    const c = r1.ringStart + ia;
                    const d = c + 1;
                    branchBuf.indices.push(a, b, c, b, d, c);
                }
            }

            // Spawn child branches recursively
            if (level < maxLevels) {
                const baseChildCount = bOpt.children[Math.min(level, bOpt.children.length - 1)] || 3;
                const childCount = isOuter ? Math.max(2, Math.round(baseChildCount * 0.72)) : baseChildCount;
                const cStart = bOpt.start[Math.min(level, bOpt.start.length - 1)] ?? 0.45;
                const cStop = (bOpt.stop && bOpt.stop[Math.min(level, bOpt.stop.length - 1)]) ?? 0.96;
                const cAngle = bOpt.angle[Math.min(level, bOpt.angle.length - 1)] ?? 0.62;
                const lenRatio = (bOpt.length[Math.min(level + 1, bOpt.length.length - 1)] || 1.2) /
                    Math.max(0.1, bOpt.length[Math.min(level, bOpt.length.length - 1)] || 2.0);
                const radRatio = bOpt.radius[Math.min(level + 1, bOpt.radius.length - 1)] || 0.52;
                const twistStep = (bOpt.twist && bOpt.twist[Math.min(level, bOpt.twist.length - 1)]) || 0.4;
                let radialAzimuth = rng() * Math.PI * 2.0;

                for (let ci = 0; ci < childCount; ci++) {
                    const uFrac = childCount === 1
                        ? (cStart + cStop) * 0.5
                        : cStart + ((ci + rng() * 0.35) / childCount) * (cStop - cStart);
                    const secFloat = clamp(uFrac, 0, 0.999) * sectionCount;
                    const sIdx = Math.min(sectionCount - 1, Math.floor(secFloat));
                    const sFrac = secFloat - sIdx;
                    const sA = sections[sIdx];
                    const sB = sections[sIdx + 1];

                    posTmp.lerpVectors(sA.pos, sB.pos, sFrac);
                    const parentRad = sA.radius + (sB.radius - sA.radius) * sFrac;

                    radialAzimuth += (Math.PI * 2.0) / childCount + (rng() - 0.5) * twistStep;
                    qRoll.setFromAxisAngle(axisY, radialAzimuth);
                    const pitchJitter = cAngle * (0.86 + rng() * 0.28);
                    qPitch.setFromAxisAngle(axisX, pitchJitter);

                    const childOri = sA.ori.clone().slerp(sB.ori, sFrac).multiply(qRoll).multiply(qPitch);
                    if (bOpt.umbrellaSpread && level === 0) {
                        // Gently fan upper Stone Pine umbrella limbs outward into wide parasol canopy
                        const flatDir = LOCAL_UP.clone().applyQuaternion(childOri);
                        flatDir.y = clamp(flatDir.y * 0.72 + 0.14, 0.22, 0.75);
                        flatDir.normalize();
                        qTmp.setFromUnitVectors(LOCAL_UP, flatDir);
                        childOri.copy(qTmp);
                    }

                    const childLen = length * lenRatio * (0.85 + rng() * 0.30);
                    const childRad = Math.max(0.015, parentRad * radRatio * (0.90 + rng() * 0.18));
                    generateBranch(posTmp, childOri, childLen, childRad, level + 1);
                }
            }

            // Collect leaf cluster anchor specs
            const minLeafLevel = lOpt.minLevel !== undefined ? lOpt.minLevel : maxLevels;
            const spawnLeavesHere = lOpt.spireTaper
                ? level === 0
                : (level >= minLeafLevel || (isOuter && level === maxLevels - 1 && rng() > 0.45));

            if (spawnLeavesHere) {
                if (lOpt.spireTaper) {
                    // Italian Cypress: continuous bottom-to-tip ascending frond clusters tapering smoothly to spire peak
                    const clusterTotal = isOuter ? 13 : 22;
                    for (let li = 0; li < clusterTotal; li++) {
                        const t = lOpt.start + (li / Math.max(1, clusterTotal - 1)) * (1.0 - lOpt.start);
                        const secFloat = clamp(t, 0, 0.999) * sectionCount;
                        const sIdx = Math.min(sectionCount - 1, Math.floor(secFloat));
                        const sFrac = secFloat - sIdx;
                        const sA = sections[sIdx];
                        const sB = sections[sIdx + 1];
                        posTmp.lerpVectors(sA.pos, sB.pos, sFrac);

                        // Taper spire width continuously (swells around t=0.22, tapers smoothly to narrow tip)
                        const spireEnv = t < 0.22
                            ? (0.45 + 0.55 * (t / 0.22))
                            : Math.pow(Math.max(0.06, 1.0 - (t - 0.22) / 0.78), 0.76);
                        const ang = li * 2.39996 + rng() * 0.5;
                        const rOut = 0.24 * spireEnv;
                        const cPos = posTmp.clone().add(new THREE.Vector3(Math.cos(ang) * rOut, 0.15, Math.sin(ang) * rOut));
                        const cSize = lOpt.size * spireEnv * (isOuter ? 1.24 : 1.0) * (1.0 + (rng() - 0.5) * lOpt.sizeVariance);
                        leafQueue.push({
                            pos: cPos,
                            yaw: ang,
                            pitch: (rng() - 0.5) * lOpt.angleSpread,
                            roll: (rng() - 0.5) * lOpt.angleSpread,
                            size: Math.max(0.45, cSize),
                            aspect: lOpt.aspect || 1.0
                        });
                    }
                } else {
                    const countBase = isOuter ? 1 : (lOpt.count || 2);
                    for (let li = 0; li < countBase; li++) {
                        const t = lOpt.start + ((li + rng() * 0.7) / Math.max(1, countBase)) * (1.02 - lOpt.start);
                        const secFloat = clamp(t, 0, 1.0) * sectionCount;
                        const sIdx = Math.min(sectionCount - 1, Math.floor(secFloat));
                        const sFrac = secFloat - sIdx;
                        const sA = sections[sIdx];
                        const sB = sections[Math.min(sectionCount, sIdx + 1)];
                        posTmp.lerpVectors(sA.pos, sB.pos, sFrac);

                        dirTmp.copy(LOCAL_UP).applyQuaternion(sA.ori);
                        const spreadY = lOpt.umbrellaFlatten ? lOpt.umbrellaFlatten : 1.0;
                        perpTmp.set((rng() - 0.5) * 0.45, (rng() - 0.35) * 0.30 * spreadY, (rng() - 0.5) * 0.45);
                        const cPos = posTmp.clone().add(perpTmp);
                        const lodScale = isOuter ? 1.48 : 1.0;
                        const cSize = lOpt.size * lodScale * (1.0 + (rng() - 0.5) * lOpt.sizeVariance);

                        leafQueue.push({
                            pos: cPos,
                            yaw: rng() * Math.PI * 2.0,
                            pitch: (rng() - 0.5) * lOpt.angleSpread,
                            roll: (rng() - 0.5) * lOpt.angleSpread,
                            size: Math.max(0.55, cSize),
                            aspect: lOpt.aspect || 1.0
                        });
                    }
                }
            }
        }

        const rootLen = bOpt.length[0] || 2.8;
        const rootRad = bOpt.radius[0] || 0.24;
        generateBranch(new THREE.Vector3(0, 0, 0), new THREE.Quaternion(), rootLen, rootRad, 0);

        // Finalize Branch BufferGeometry with smooth outward normals & averaged seam normals
        const branchGeo = new THREE.BufferGeometry();
        branchGeo.setAttribute('position', new THREE.Float32BufferAttribute(branchBuf.positions, 3));
        branchGeo.setAttribute('normal', new THREE.Float32BufferAttribute(branchBuf.normals, 3));
        branchGeo.setAttribute('uv', new THREE.Float32BufferAttribute(branchBuf.uvs, 2));
        branchGeo.setIndex(branchBuf.indices);
        branchGeo.computeVertexNormals();

        // --------------------------------------------------------------------
        // 100% TRUE 3D VOLUMETRIC BOTANICAL CANOPY (ZERO 2D CROSSED X-CARDS!)
        // Sculpted bumpy organic 3D sub-crown lobes + protruding 3D V-creased
        // curved leaf/needle frond sprigs oriented by Fibonacci phyllotaxis.
        // Every tree looks lush, dense, and volumetric from 360° (even straight
        // underneath or directly overhead from a helicopter!).
        // --------------------------------------------------------------------
        const leafPositions = [];
        const leafNormals = [];
        const leafUvs = [];
        const leafColors = [];
        const leafIndices = [];

        let minLeafY = Infinity;
        let maxLeafY = -Infinity;
        let sumLeafY = 0;
        let maxRadius = 0.5;
        for (const lf of leafQueue) {
            sumLeafY += lf.pos.y;
            if (lf.pos.y < minLeafY) minLeafY = lf.pos.y;
            if (lf.pos.y > maxLeafY) maxLeafY = lf.pos.y;
        }
        const canopyCenterY = leafQueue.length > 0 ? sumLeafY / leafQueue.length : 2.0;
        for (const lf of leafQueue) {
            const d = Math.hypot(lf.pos.x, lf.pos.y - canopyCenterY, lf.pos.z);
            if (d > maxRadius) maxRadius = d;
        }
        maxRadius += (lOpt.size || 1.2) * 0.55;

        const aoMin = lOpt.aoMin ?? 0.24;
        const aoMax = lOpt.aoMax ?? 0.88;
        const spanY = Math.max(0.5, maxLeafY - minLeafY);

        // Precompute sculpted botanical sub-crown template (craggy multi-frequency bumpy 3D cluster!)
        // Hero uses OctahedronGeometry(1, 1) (32 tris/lobe, 2.5x lighter than Icosa(1,1)!) + curved 3D shoots
        const baseShellGeo = isOuter
            ? new THREE.IcosahedronGeometry(1.0, 0)
            : new THREE.OctahedronGeometry(1.0, 1);
        const sPosAttr = baseShellGeo.getAttribute('position');
        const sIdxAttr = baseShellGeo.getIndex();
        const sVertCount = sPosAttr.count;

        const tmpV = new THREE.Vector3();
        const tmpN = new THREE.Vector3();
        const lobeAxis = new THREE.Vector3();
        const sideVec = new THREE.Vector3();
        const upVec = new THREE.Vector3();
        const fPt0 = new THREE.Vector3();
        const fPt1 = new THREE.Vector3();
        const fPt2 = new THREE.Vector3();
        const fPt3 = new THREE.Vector3();
        const fPt4 = new THREE.Vector3();

        const isCypress = Boolean(lOpt.spireTaper);
        const isPine = Boolean(lOpt.umbrellaFlatten);

        // Species squash factors so every 3D foliage cluster matches authentic Italian botany
        const rxBase = isCypress ? 0.42 : (isPine ? 0.66 : 0.56);
        const ryBase = isCypress ? 0.86 : (isPine ? 0.34 : 0.48);
        const rzBase = isCypress ? 0.42 : (isPine ? 0.66 : 0.56);

        for (let qIdx = 0; qIdx < leafQueue.length; qIdx++) {
            const lf = leafQueue[qIdx];
            const lobeR = lf.size * (isOuter ? 0.80 : 0.66);
            const lobePhase = qIdx * 3.17 + rng() * 6.28;

            // 1. Sharp asymmetrical craggy 3D foliage cluster (ZERO smooth clay balls!)
            const baseV = leafPositions.length / 3;
            for (let vi = 0; vi < sVertCount; vi++) {
                const ux = sPosAttr.getX(vi);
                const uy = sPosAttr.getY(vi);
                const uz = sPosAttr.getZ(vi);
                const bump = 1.0
                    + 0.28 * Math.sin(ux * 4.7 + lobePhase) * Math.cos(uz * 4.3 - lobePhase * 0.8)
                    + 0.20 * Math.sin(uy * 6.3 + ux * 5.1 + uz * 4.4);
                const lx = ux * lobeR * rxBase * bump;
                const ly = uy * lobeR * ryBase * bump + (isCypress ? lobeR * 0.16 : 0.0);
                const lz = uz * lobeR * rzBase * bump;

                const cy = Math.cos(lf.yaw);
                const sy = Math.sin(lf.yaw);
                const wx = lf.pos.x + (lx * cy - lz * sy);
                const wy = lf.pos.y + ly;
                const wz = lf.pos.z + (lx * sy + lz * cy);

                leafPositions.push(wx, wy, wz);
                const uvScale = isOuter ? 2.8 : 3.8;
                const su = (0.5 + Math.atan2(uz, ux) / (Math.PI * 2.0)) * uvScale;
                const sv = (0.5 - Math.asin(clamp(uy, -1.0, 1.0)) / Math.PI) * uvScale * (isCypress ? 1.1 : 0.85);
                leafUvs.push(su, sv);

                tmpN.set(ux * (0.75 + 0.45 * bump), uy * 1.1, uz * (0.75 + 0.45 * bump)).normalize();
                if (lOpt.roundedNormals) {
                    tmpV.set(wx, (wy - canopyCenterY) + maxRadius * 0.25, wz).normalize();
                    tmpN.lerp(tmpV, 0.18).normalize();
                }
                leafNormals.push(tmpN.x, tmpN.y, tmpN.z);

                const rDist = clamp(Math.hypot(wx, wy - canopyCenterY, wz) / maxRadius, 0, 1);
                const hFrac = clamp((wy - minLeafY) / spanY, 0, 1);
                const lobeCrest = clamp((bump - 0.62) / 0.78, 0, 1);
                const ao = clamp(aoMin + (aoMax - aoMin) * (0.34 * rDist + 0.26 * hFrac + 0.16 * Math.max(0, tmpN.y) + 0.24 * lobeCrest), aoMin, aoMax);
                leafColors.push(ao * (0.92 + lobeCrest * 0.10), ao * (1.00 + lobeCrest * 0.06), ao * 0.82);
            }
            if (sIdxAttr) {
                for (let ii = 0; ii < sIdxAttr.count; ii++) {
                    leafIndices.push(baseV + sIdxAttr.getX(ii));
                }
            } else {
                for (let ii = 0; ii < sVertCount; ii += 3) {
                    leafIndices.push(baseV + ii, baseV + ii + 1, baseV + ii + 2);
                }
            }

            // 2. Protruding 3D Curved V-Folded Leaf / Needle Sprigs!
            // Full density on Hero trees; lean upper-crown shoots on alternating Outer lobes (ZERO flat X-cards, lean tris!)
            if (!isOuter || (qIdx % 2 === 0)) {
                const sprigCount = isOuter
                    ? (isCypress ? 2 : 3)
                    : (isCypress ? 5 : (isPine ? 7 : 6));
                for (let si = 0; si < sprigCount; si++) {
                    const phi = Math.acos(clamp(1.0 - (si + 0.5) / (sprigCount + 0.4) * (isCypress ? 1.55 : 1.25), -0.80, 0.96));
                    const theta = si * 2.39996 + lobePhase;
                    const dirX = Math.sin(phi) * Math.cos(theta);
                    const dirY = Math.cos(phi) * (isCypress ? 1.18 : (isPine ? 0.62 : 0.90)) + (isCypress ? 0.42 : 0.08);
                    const dirZ = Math.sin(phi) * Math.sin(theta);
                    lobeAxis.set(dirX, dirY, dirZ).normalize();

                    const startR = lobeR * (isCypress ? 0.28 : 0.38);
                    fPt0.set(
                        lf.pos.x + dirX * rxBase * startR,
                        lf.pos.y + Math.cos(phi) * ryBase * startR,
                        lf.pos.z + dirZ * rzBase * startR
                    );

                    const refUp = Math.abs(lobeAxis.y) < 0.9 ? LOCAL_UP : new THREE.Vector3(1, 0, 0);
                    sideVec.crossVectors(lobeAxis, refUp).normalize();
                    upVec.crossVectors(sideVec, lobeAxis).normalize();

                    const sprigLen = lobeR * (isPine ? 0.96 : (isCypress ? 0.78 : 0.84)) * (0.85 + rng() * 0.40);
                    const sprigW = sprigLen * (isPine ? 0.36 : (isCypress ? 0.36 : 0.52));
                    const arch = sprigLen * (isPine ? 0.16 : 0.26);

                    fPt1.copy(fPt0).addScaledVector(sideVec, -sprigW);
                    fPt2.copy(fPt0).addScaledVector(sideVec, sprigW);
                    fPt3.copy(fPt0).addScaledVector(lobeAxis, sprigLen * 0.56).addScaledVector(upVec, arch).addScaledVector(sideVec, -sprigW * 0.66);
                    fPt4.copy(fPt0).addScaledVector(lobeAxis, sprigLen * 0.56).addScaledVector(upVec, arch).addScaledVector(sideVec, sprigW * 0.66);
                    tmpV.copy(fPt0).addScaledVector(lobeAxis, sprigLen).addScaledVector(upVec, -arch * 0.28);

                    const fvBase = leafPositions.length / 3;
                    leafPositions.push(
                        fPt1.x, fPt1.y, fPt1.z,
                        fPt2.x, fPt2.y, fPt2.z,
                        fPt3.x, fPt3.y, fPt3.z,
                        fPt4.x, fPt4.y, fPt4.z,
                        tmpV.x, tmpV.y, tmpV.z
                    );
                    leafUvs.push(0.0, 0.0, 1.0, 0.0, 0.15, 0.6, 0.85, 0.6, 0.5, 1.0);
                    const fShade = clamp(0.68 + 0.26 * Math.max(0, lobeAxis.y) + (rng() - 0.5) * 0.18, 0.40, 0.96);
                    for (let vk = 0; vk < 5; vk++) {
                        leafNormals.push(lobeAxis.x * 0.68, lobeAxis.y * 0.68 + 0.36, lobeAxis.z * 0.68);
                        const tipMul = vk === 4 ? 1.06 : (vk >= 2 ? 0.94 : 0.66);
                        leafColors.push(fShade * tipMul * 0.94, fShade * tipMul * 1.00, fShade * tipMul * 0.80);
                    }
                    leafIndices.push(
                        fvBase, fvBase + 1, fvBase + 2,
                        fvBase + 1, fvBase + 3, fvBase + 2,
                        fvBase + 2, fvBase + 3, fvBase + 4
                    );
                }
            }
        }
        baseShellGeo.dispose();

        const leafGeo = new THREE.BufferGeometry();
        leafGeo.setAttribute('position', new THREE.Float32BufferAttribute(leafPositions, 3));
        leafGeo.setAttribute('normal', new THREE.Float32BufferAttribute(leafNormals, 3));
        leafGeo.setAttribute('uv', new THREE.Float32BufferAttribute(leafUvs, 2));
        leafGeo.setAttribute('color', new THREE.Float32BufferAttribute(leafColors, 3));
        leafGeo.setIndex(leafIndices);

        return {
            branches: branchGeo,
            leaves: leafGeo,
            stats: {
                branchTris: branchBuf.indices.length / 3,
                leafTris: leafIndices.length / 3
            }
        };
    }
}

/**
 * Convenience factory matching `EZTree` preset names.
 * @param {string|Object} [presetOrOptions='stonePine']
 * @param {'hero'|'outer'} [lodDetail='hero']
 * @param {Object} [overrides]
 */
export function createEZTreeGeometry(presetOrOptions = 'stonePine', lodDetail = 'hero', overrides = null) {
    return new EZTree(presetOrOptions, overrides).createGeometry(lodDetail);
}
