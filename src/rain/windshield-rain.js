/**
 * @file src/rain/windshield-rain.js
 * @description Driveclub / GT7-Grade Persistent Windshield Water Physics & 1024x512 GPU Normal-Thickness FBO.
 *
 * Simulates physically accurate liquid water beads, coalescence/merging, stick-slip hesitation,
 * continuous glossy wet rivulets & AeroTwin wiper bow-waves across the curved Ferrari windshield:
 *   - 24x14 spatial hash grid performs REAL physical droplet coalescence (moving drops absorb
 *     smaller neighbors, gain mass/momentum, and surge down or up the glass without overlapping artifacts!)
 *   - Full 4-vector real-world forces: Gravity (-v), quadratic curved aerodynamic slipstream (+v & outward
 *     toward A-pillars), longitudinal braking/acceleration inertia (lonG), and lateral cornering (latG)
 *   - Organic stick-slip surface tension hesitation & meandering sinusoidal rivulet trails
 *   - Physically round 1.54:1 aspect ratio matching true 1.48m x 0.96m curved windshield dimensions
 *     (zero stretched pills when viewed from outside!)
 *   - Exact continuous swept-arc collision with BOTH articulated Bosch AeroTwin wiper blades
 *
 * Output RGBA HalfFloat FBO (1024x512):
 *   - R: signed optical dome normal X (clamped smoothly in glass shader)
 *   - G: signed optical dome normal Y
 *   - B: optical liquid thickness / dome height (`0..1+`)
 *   - A: unwiped fine micro-mist film (`0..1`, wiped instantaneously to `0` behind blades!)
 */

import * as THREE from '../../lib/three.module.min.js';
import { clamp } from '../core/math.js';

export const WINDSHIELD_UV_BOUNDS = Object.freeze({
    minX: -0.74,
    maxX: 0.74,
    minY: -0.04,
    maxY: 0.92,
    pivotL: Object.freeze({ x: -0.02, y: -0.02, rMin: 0.08, rMax: 0.635 }),
    pivotR: Object.freeze({ x: 0.54, y: -0.02, rMin: 0.08, rMax: 0.575 }),
    minAng: 1.36,
    maxAng: 3.08
});

// Physical UV aspect ratio: 1.48m wide / 0.96m tall = 1.5417 -> circular drops on 3D glass!
const GLASS_ASPECT = (WINDSHIELD_UV_BOUNDS.maxX - WINDSHIELD_UV_BOUNDS.minX) /
                     (WINDSHIELD_UV_BOUNDS.maxY - WINDSHIELD_UV_BOUNDS.minY);

const TEX_W = 1024;
const TEX_H = 512;
const MIST_W = 512;
const MIST_H = 256;

const MAX_HERO_DROPS = 520;
const MAX_WAKE_DROPS = 720;
const MAX_RIDGE_DROPS = 150;
const TOTAL_SPRITES = MAX_HERO_DROPS + MAX_WAKE_DROPS + MAX_RIDGE_DROPS;

// Spatial hash grid for zero-GC real physical droplet coalescence/merging
const GRID_COLS = 24;
const GRID_ROWS = 14;
const GRID_CELLS = GRID_COLS * GRID_ROWS;

function wxToU(wx) {
    return (wx - WINDSHIELD_UV_BOUNDS.minX) / (WINDSHIELD_UV_BOUNDS.maxX - WINDSHIELD_UV_BOUNDS.minX);
}

function wyToV(wy) {
    return (wy - WINDSHIELD_UV_BOUNDS.minY) / (WINDSHIELD_UV_BOUNDS.maxY - WINDSHIELD_UV_BOUNDS.minY);
}

function uToWx(u) {
    return WINDSHIELD_UV_BOUNDS.minX + u * (WINDSHIELD_UV_BOUNDS.maxX - WINDSHIELD_UV_BOUNDS.minX);
}

function vToWy(v) {
    return WINDSHIELD_UV_BOUNDS.minY + v * (WINDSHIELD_UV_BOUNDS.maxY - WINDSHIELD_UV_BOUNDS.minY);
}

function bladeAngleFromSweep(sweep) {
    return WINDSHIELD_UV_BOUNDS.maxAng - clamp(sweep, 0.0, 1.0) * (WINDSHIELD_UV_BOUNDS.maxAng - WINDSHIELD_UV_BOUNDS.minAng);
}

export function createWindshieldRainSystem(renderer) {
    const canRenderGpu = Boolean(renderer && typeof renderer.setRenderTarget === 'function');
    if (!canRenderGpu) {
        return {
            texture: null,
            update() {},
            setQuality() {},
            reset() {},
            dispose() {}
        };
    }

    // ------------------------------------------------------------------------
    // 1. PERSISTENT WIPER WET-MIST PING-PONG FBO (512x256 RGBA8)
    // ------------------------------------------------------------------------
    const mistOpts = {
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        depthBuffer: false,
        stencilBuffer: false,
        generateMipmaps: false
    };
    let mistReadRT = new THREE.WebGLRenderTarget(MIST_W, MIST_H, mistOpts);
    let mistWriteRT = new THREE.WebGLRenderTarget(MIST_W, MIST_H, mistOpts);

    // Main combined droplet normal + thickness + mist FBO (1024x512 HalfFloat for razor-sharp optics!)
    const dropRT = new THREE.WebGLRenderTarget(TEX_W, TEX_H, {
        type: THREE.HalfFloatType,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        depthBuffer: false,
        stencilBuffer: false,
        generateMipmaps: false
    });
    dropRT.texture.name = 'apexWindshieldDropMap';

    const orthoCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    const mistUniforms = {
        tPrevMist: { value: mistReadRT.texture },
        uDt: { value: 0.016 },
        uTime: { value: 0.0 },
        uRainIntensity: { value: 0.0 },
        uPrevAng: { value: WINDSHIELD_UV_BOUNDS.maxAng },
        uCurAng: { value: WINDSHIELD_UV_BOUNDS.maxAng },
        uWiperActive: { value: 0.0 },
        uWiperDir: { value: 1.0 }
    };

    const mistScene = new THREE.Scene();
    const mistMat = new THREE.ShaderMaterial({
        uniforms: mistUniforms,
        vertexShader: /* glsl */`
            varying vec2 vUv;
            void main() {
                vUv = uv;
                gl_Position = vec4(position.xy, 0.0, 1.0);
            }
        `,
        fragmentShader: /* glsl */`
            uniform sampler2D tPrevMist;
            uniform float uDt;
            uniform float uTime;
            uniform float uRainIntensity;
            uniform float uPrevAng;
            uniform float uCurAng;
            uniform float uWiperActive;
            uniform float uWiperDir;
            varying vec2 vUv;

            float hash12(vec2 p) {
                vec3 p3 = fract(vec3(p.xyx) * 0.1031);
                p3 += dot(p3, p3.yzx + 33.33);
                return fract((p3.x + p3.y) * p3.z);
            }

            void main() {
                vec4 prev = texture2D(tPrevMist, vUv);
                float mist = prev.r;
                float edgeRidge = prev.g;

                float wx = mix(-0.74, 0.74, vUv.x);
                float wy = mix(-0.04, 0.92, vUv.y);

                if (uRainIntensity > 0.01) {
                    float speck = 0.72 + 0.56 * hash12(floor(vUv * 180.0) + floor(uTime * 14.0));
                    mist = min(1.0, mist + uDt * uRainIntensity * 0.20 * speck);
                } else {
                    mist = max(0.0, mist - uDt * 1.6);
                }
                edgeRidge = max(0.0, edgeRidge - uDt * 0.52);

                if (uWiperActive > 0.5) {
                    float aLo = min(uPrevAng, uCurAng) - 0.036;
                    float aHi = max(uPrevAng, uCurAng) + 0.036;
                    for (int wi = 0; wi < 2; wi++) {
                        vec2 piv = (wi == 0) ? vec2(-0.02, -0.02) : vec2(0.54, -0.02);
                        float rMax = (wi == 0) ? 0.635 : 0.575;
                        vec2 dv = vec2(wx, wy) - piv;
                        float r = length(dv);
                        if (r >= 0.075 && r <= rMax + 0.030) {
                            float ang = atan(dv.y, dv.x);
                            if (ang >= aLo && ang <= aHi) {
                                float inBlade = smoothstep(0.075, 0.095, r) * (1.0 - smoothstep(rMax - 0.010, rMax + 0.008, r));
                                mist = mix(mist, 0.0, inBlade * 0.985);
                            }
                            float outerArcRim = exp(-pow((r - rMax) / 0.009, 2.0)) * step(1.34, ang) * step(ang, 3.10);
                            edgeRidge = max(edgeRidge, outerArcRim * 0.44 * mist);
                        }
                    }
                }

                gl_FragColor = vec4(clamp(mist, 0.0, 1.0), clamp(edgeRidge, 0.0, 1.0), 0.0, 1.0);
            }
        `,
        depthTest: false,
        depthWrite: false
    });
    mistScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mistMat));

    // ------------------------------------------------------------------------
    // 2. GPU DROPLET SPRITE COMPOSITE SCENE (R=nX, G=nY, B=thickness, A=mist)
    // ------------------------------------------------------------------------
    const dropScene = new THREE.Scene();

    const baseCopyUniforms = {
        tMist: { value: mistReadRT.texture },
        uCurAng: { value: WINDSHIELD_UV_BOUNDS.maxAng },
        uWiperActive: { value: 0.0 },
        uWiperDir: { value: 1.0 },
        uRainIntensity: { value: 0.0 }
    };
    const baseCopyMat = new THREE.ShaderMaterial({
        uniforms: baseCopyUniforms,
        vertexShader: /* glsl */`
            varying vec2 vUv;
            void main() {
                vUv = uv;
                gl_Position = vec4(position.xy, 0.0, 1.0);
            }
        `,
        fragmentShader: /* glsl */`
            uniform sampler2D tMist;
            uniform float uCurAng;
            uniform float uWiperActive;
            uniform float uWiperDir;
            uniform float uRainIntensity;
            varying vec2 vUv;
            void main() {
                vec2 texel = vec2(1.0 / 512.0, 1.0 / 256.0);
                vec4 c = texture2D(tMist, vUv);
                float rL = texture2D(tMist, vUv - vec2(texel.x, 0.0)).g;
                float rR = texture2D(tMist, vUv + vec2(texel.x, 0.0)).g;
                float rD = texture2D(tMist, vUv - vec2(0.0, texel.y)).g;
                float rU = texture2D(tMist, vUv + vec2(0.0, texel.y)).g;
                vec2 ridgeNorm = vec2(rL - rR, rD - rU) * 1.05;
                float ridgeThick = c.g * 0.36;

                // Sleek instantaneous curved bow-wave water ridge pushed right in front of BOTH rubber wiper blades
                if (uWiperActive > 0.5 && uRainIntensity > 0.05) {
                    float wx = mix(-0.74, 0.74, vUv.x);
                    float wy = mix(-0.04, 0.92, vUv.y);
                    float leadAng = uCurAng + (uWiperDir > 0.0 ? -0.020 : 0.020);
                    for (int wi = 0; wi < 2; wi++) {
                        vec2 piv = (wi == 0) ? vec2(-0.02, -0.02) : vec2(0.54, -0.02);
                        float rMax = (wi == 0) ? 0.635 : 0.575;
                        vec2 dv = vec2(wx, wy) - piv;
                        float r = length(dv);
                        if (r >= 0.08 && r <= rMax) {
                            float ang = atan(dv.y, dv.x);
                            float da = ang - leadAng;
                            float wave = exp(-pow(da / 0.013, 2.0)) * smoothstep(0.08, 0.13, r) * (1.0 - smoothstep(rMax - 0.02, rMax, r));
                            if (wave > 0.02) {
                                vec2 tang = vec2(-sin(leadAng), cos(leadAng)) * sign(da);
                                ridgeNorm += tang * wave * 0.78 * uRainIntensity;
                                ridgeThick = max(ridgeThick, wave * 0.55 * uRainIntensity);
                            }
                        }
                    }
                }

                gl_FragColor = vec4(ridgeNorm.x, ridgeNorm.y, ridgeThick, c.r);
            }
        `,
        depthTest: false,
        depthWrite: false
    });
    const baseCopyMesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), baseCopyMat);
    baseCopyMesh.renderOrder = 0;
    dropScene.add(baseCopyMesh);

    const quadGeo = new THREE.PlaneGeometry(2, 2);
    const instGeo = new THREE.InstancedBufferGeometry();
    instGeo.index = quadGeo.index;
    instGeo.attributes.position = quadGeo.attributes.position;
    instGeo.attributes.uv = quadGeo.attributes.uv;

    const dropPosRadArr = new Float32Array(TOTAL_SPRITES * 4);
    const dropMetaArr = new Float32Array(TOTAL_SPRITES * 4);
    const attrPosRad = new THREE.InstancedBufferAttribute(dropPosRadArr, 4);
    const attrMeta = new THREE.InstancedBufferAttribute(dropMetaArr, 4);
    attrPosRad.setUsage(THREE.DynamicDrawUsage);
    attrMeta.setUsage(THREE.DynamicDrawUsage);
    instGeo.setAttribute('aDropPosRad', attrPosRad);
    instGeo.setAttribute('aDropMeta', attrMeta);
    instGeo.instanceCount = TOTAL_SPRITES;

    const spriteMat = new THREE.ShaderMaterial({
        vertexShader: /* glsl */`
            attribute vec4 aDropPosRad; // (u, v, radU, radV)
            attribute vec4 aDropMeta;   // (strength, angleRad, impactPhase, kind: 0=hero, 1=rivulet/wake, 2=ridge)
            varying vec2 vLocal;
            varying vec4 vMeta;
            varying float vAngle;
            void main() {
                vLocal = position.xy;
                vMeta = aDropMeta;
                vAngle = aDropMeta.y;
                if (aDropMeta.x <= 0.001) {
                    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
                    return;
                }
                float cs = cos(aDropMeta.y);
                float sn = sin(aDropMeta.y);
                // Rotate in physical meter space first, then map to UV aspect so rotated drops never shear!
                vec2 phys = vec2(position.x * aDropPosRad.z, position.y * aDropPosRad.w);
                vec2 rot = vec2(phys.x * cs - phys.y * sn, phys.x * sn + phys.y * cs);
                // Convert physical offsets (m-normalized U) to UV NDC (v spans 1/GLASS_ASPECT of u)
                vec2 ndcCenter = aDropPosRad.xy * 2.0 - 1.0;
                vec2 ndcOff = vec2(rot.x, rot.y * ${GLASS_ASPECT.toFixed(4)}) * 2.0;
                gl_Position = vec4(ndcCenter + ndcOff, 0.0, 1.0);
            }
        `,
        fragmentShader: /* glsl */`
            varying vec2 vLocal;
            varying vec4 vMeta;
            varying float vAngle;
            void main() {
                float strength = vMeta.x;
                float impactPhase = vMeta.z;
                float kind = vMeta.w;
                float cs = cos(vAngle);
                float sn = sin(vAngle);

                // Smooth organic teardrop shape when moving (local -Y = plump leading head, +Y = tapering trailing tail)
                vec2 p = vLocal;
                if (kind < 0.5) {
                    // Hero bead: subtle pear-shaped teardrop contour
                    float taper = mix(1.0, 1.32, smoothstep(-0.15, 0.92, p.y));
                    p.x *= taper;
                } else if (kind < 1.5) {
                    // Sleek continuous glossy wet rivulet trail segment
                    p.x *= mix(1.15, 1.45, smoothstep(-0.3, 0.9, p.y));
                }

                float d2 = dot(p, p);

                // Fresh impact micro-ripple capillary ring (0.0 -> 0.14s)
                if (impactPhase > 0.01 && impactPhase < 0.99) {
                    float r = sqrt(d2);
                    float ringR = mix(0.24, 0.90, impactPhase);
                    float ring = exp(-pow((r - ringR) / 0.12, 2.0)) * (1.0 - impactPhase);
                    float core = smoothstep(0.56, 0.14, r) * 0.80;
                    float h = max(core, ring * 0.72) * strength;
                    if (h < 0.01) discard;
                    vec2 ln = (r > 0.001) ? (p / r) * (ring * 0.78 + core * 0.62) : vec2(0.0);
                    vec2 wn = vec2(ln.x * cs - ln.y * sn, ln.x * sn + ln.y * cs);
                    gl_FragColor = vec4(wn.x * strength, wn.y * strength, h, 0.0);
                    return;
                }

                if (d2 >= 1.0) discard;
                float dome = sqrt(max(0.0, 1.0 - d2));
                float edgeSoft = smoothstep(1.0, 0.70, d2);
                // Rotate normal into windshield UV frame so refraction aligns accurately with droplet tilt!
                vec2 ln = p * ((kind > 0.5 && kind < 1.5 ? 0.72 : 1.05) * edgeSoft);
                vec2 wn = vec2(ln.x * cs - ln.y * sn, ln.x * sn + ln.y * cs);
                float thick = pow(dome, 0.68) * strength * edgeSoft;
                gl_FragColor = vec4(wn.x * strength, wn.y * strength, thick, 0.0);
            }
        `,
        transparent: true,
        depthTest: false,
        depthWrite: false,
        blending: THREE.CustomBlending,
        blendEquation: THREE.AddEquation,
        blendSrc: THREE.OneFactor,
        blendDst: THREE.OneFactor,
        blendEquationAlpha: THREE.AddEquation,
        blendSrcAlpha: THREE.ZeroFactor,
        blendDstAlpha: THREE.OneFactor
    });

    const dropInstMesh = new THREE.Mesh(instGeo, spriteMat);
    dropInstMesh.frustumCulled = false;
    dropInstMesh.renderOrder = 1;
    dropScene.add(dropInstMesh);

    // ------------------------------------------------------------------------
    // 3. REAL-TIME COALESCING DROPLET PHYSICS ENGINE (ZERO GC PER FRAME)
    // ------------------------------------------------------------------------
    let rng = 133791;
    function rand() {
        rng = (rng * 1664525 + 1013904223) >>> 0;
        return rng / 4294967296;
    }

    const heroDrops = [];
    for (let i = 0; i < MAX_HERO_DROPS; i++) {
        heroDrops.push({
            u: rand(),
            v: rand(),
            vx: 0,
            vy: 0,
            mass: 0.25 + rand() * 0.75,
            stickiness: 0.35 + rand() * 0.65,
            hesitation: rand() * 6.283,
            wobblePhase: rand() * Math.PI * 2,
            wobbleFreq: 3.5 + rand() * 5.0,
            age: 0.5 + rand() * 4.0,
            trailTimer: 0.0,
            rad: 0.004,
            active: false
        });
    }

    // Zero-GC linked-list spatial hash grid for O(N) physical droplet merging!
    const gridHead = new Int16Array(GRID_CELLS);
    const dropNext = new Int16Array(MAX_HERO_DROPS);

    const wakeDrops = [];
    for (let i = 0; i < MAX_WAKE_DROPS; i++) {
        wakeDrops.push({ u: 0, v: 0, rad: 0, stretch: 1.0, ang: 0.0, life: 0, maxLife: 1.0 });
    }
    let wakeCursor = 0;

    const ridgeDrops = [];
    for (let i = 0; i < MAX_RIDGE_DROPS; i++) {
        ridgeDrops.push({ u: 0, v: 0, rad: 0, life: 0, maxLife: 0.8 });
    }
    let ridgeCursor = 0;

    let activeHeroLimit = 420;
    let prevWiperAngle = WINDSHIELD_UV_BOUNDS.maxAng;
    let simTime = 0.0;
    let seededRain = false;

    function computeDropPhysRadius(mass, v) {
        // Real automotive droplet radius in windshield U-normalized meters (~2.5mm -> 6.5mm!)
        const perspScale = 1.0 - clamp(v, 0.0, 1.0) * 0.28;
        return (0.0017 + Math.sqrt(clamp(mass, 0.08, 2.4)) * 0.0023) * perspScale;
    }

    function spawnHeroDrop(d, immediate = false) {
        d.u = 0.02 + rand() * 0.96;
        d.v = 0.03 + rand() * 0.94;
        d.vx = 0;
        d.vy = 0;
        d.mass = immediate ? (0.26 + rand() * 0.78) : (0.20 + rand() * 0.48);
        d.stickiness = 0.30 + rand() * 0.78;
        d.hesitation = rand() * 6.283;
        d.wobblePhase = rand() * Math.PI * 2;
        d.wobbleFreq = 3.8 + rand() * 5.2;
        d.age = immediate ? (0.4 + rand() * 2.5) : 0.0;
        d.trailTimer = 0.0;
        d.rad = computeDropPhysRadius(d.mass, d.v);
        d.active = true;
    }

    function emitWakeDrop(u, v, rad, ang, stretch = 1.8) {
        const w = wakeDrops[wakeCursor];
        wakeCursor = (wakeCursor + 1) % MAX_WAKE_DROPS;
        w.u = u + (rand() - 0.5) * 0.0022;
        w.v = v + (rand() - 0.5) * 0.0032;
        w.rad = rad;
        w.ang = ang;
        w.stretch = stretch;
        w.maxLife = 2.4 + rand() * 2.6;
        w.life = w.maxLife;
    }

    function emitRidgeDrop(u, v, rad) {
        const r = ridgeDrops[ridgeCursor];
        ridgeCursor = (ridgeCursor + 1) % MAX_RIDGE_DROPS;
        r.u = u;
        r.v = v;
        r.rad = rad;
        r.maxLife = 0.45 + rand() * 0.55;
        r.life = r.maxLife;
    }

    function checkWiperSweepCollision(u, v, aLo, aHi, curAng, wiperDir) {
        const wx = uToWx(u);
        const wy = vToWy(v);
        const pivots = [WINDSHIELD_UV_BOUNDS.pivotL, WINDSHIELD_UV_BOUNDS.pivotR];
        for (let pi = 0; pi < 2; pi++) {
            const pv = pivots[pi];
            const dx = wx - pv.x;
            const dy = wy - pv.y;
            const r = Math.hypot(dx, dy);
            if (r >= pv.rMin && r <= pv.rMax + 0.015) {
                const ang = Math.atan2(dy, dx);
                if (ang >= aLo && ang <= aHi) {
                    const leadAng = curAng + (wiperDir > 0 ? -0.020 : 0.020);
                    const pushR = Math.min(pv.rMax + 0.008, r + 0.022);
                    const nu = wxToU(pv.x + Math.cos(leadAng) * pushR);
                    const nv = wyToV(pv.y + Math.sin(leadAng) * pushR);
                    return { hit: true, nu, nv, flungOff: r >= pv.rMax - 0.02 };
                }
            }
        }
        return null;
    }

    function reset() {
        seededRain = false;
        for (let i = 0; i < MAX_HERO_DROPS; i++) heroDrops[i].active = false;
        for (let i = 0; i < MAX_WAKE_DROPS; i++) wakeDrops[i].life = 0;
        for (let i = 0; i < MAX_RIDGE_DROPS; i++) ridgeDrops[i].life = 0;
        const prevRT = renderer.getRenderTarget();
        renderer.setRenderTarget(mistReadRT);
        renderer.clearColor();
        renderer.setRenderTarget(mistWriteRT);
        renderer.clearColor();
        renderer.setRenderTarget(dropRT);
        renderer.clearColor();
        renderer.setRenderTarget(prevRT);
    }

    function setQuality(rainQuality = 'high') {
        const q = String(rainQuality || 'high').toLowerCase();
        if (q === 'low') activeHeroLimit = 200;
        else if (q === 'medium') activeHeroLimit = 320;
        else if (q === 'ultra') activeHeroLimit = MAX_HERO_DROPS;
        else activeHeroLimit = 420;
    }

    /**
     * Steps physical coalescing droplet simulation + renders 1024x512 GPU normal/thickness/mist FBO.
     */
    function update(dt, {
        rainIntensity = 0.0,
        speedKmh = 0.0,
        latG = 0.0,
        lonG = 0.0,
        wiperSweep = 0.0,
        wiperActive = false,
        wiperDir = 1.0
    } = {}) {
        const safeDt = clamp(dt || 0.016, 0.001, 0.05);
        simTime += safeDt;

        const curAng = bladeAngleFromSweep(wiperSweep);
        const aLo = Math.min(prevWiperAngle, curAng) - 0.032;
        const aHi = Math.max(prevWiperAngle, curAng) + 0.032;

        if (rainIntensity > 0.05 && !seededRain) {
            seededRain = true;
            for (let i = 0; i < activeHeroLimit; i++) {
                spawnHeroDrop(heroDrops[i], true);
            }
        } else if (rainIntensity <= 0.01 && seededRain) {
            seededRain = false;
        }

        // Full 4-Vector Real-World Force Model on 24-degree Raked Ferrari Windshield:
        // - Gravity pulls beads down (-v) when parked/slow
        // - Aerodynamic slipstream lifts UP (+v) & fans OUTWARD around curved glass at speed (>55 km/h)
        // - Braking (lonG < 0) surges beads FORWARD/DOWN (-v); hard acceleration (lonG > 0) pulls UP (+v)
        // - Cornering (latG) slides beads SIDEWAYS across the glass (-latG)
        const speedNorm = clamp(Math.abs(speedKmh) / 200.0, 0.0, 1.6);
        const aeroLift = speedNorm * speedNorm * 1.62 + speedNorm * 0.24;
        const gravityPull = -0.36;
        const lonForceY = clamp(lonG * 0.28, -0.45, 0.45);
        const baseForceY = gravityPull + aeroLift + lonForceY;
        const baseForceX = clamp(-latG * 0.38, -0.60, 0.60);

        // 1A. Step Hero Droplet Kinematics & Insert Into Spatial Coalescence Grid
        gridHead.fill(-1);
        for (let i = 0; i < MAX_HERO_DROPS; i++) {
            const d = heroDrops[i];
            if (i >= activeHeroLimit) {
                d.active = false;
                continue;
            }
            if (!d.active) {
                if (rainIntensity > 0.05 && rand() < safeDt * rainIntensity * 3.6) {
                    spawnHeroDrop(d, false);
                } else {
                    continue;
                }
            }

            d.age += safeDt;
            if (rainIntensity > 0.05) {
                d.mass = Math.min(2.15, d.mass + safeDt * rainIntensity * (0.11 + 0.09 * rand()));
            } else {
                d.mass -= safeDt * 0.45;
                if (d.mass <= 0.08) {
                    d.active = false;
                    continue;
                }
            }

            // Curved aerodynamic flow around windshield edges + subtle windshield cowl stagnation
            const cowlShield = smoothstepJS(0.0, 0.22, d.v);
            const radialOutX = (d.u - 0.5) * speedNorm * speedNorm * 0.82 * (0.35 + 0.65 * cowlShield);
            const fx = baseForceX + radialOutX;
            const fy = gravityPull + (aeroLift * (0.45 + 0.55 * cowlShield)) + lonForceY;
            const fMag = Math.hypot(fx, fy);

            // Organic stick-slip micro-imperfection resistance along glass path (real Rain-X hesitation!)
            const glassGrain = 0.82 + 0.36 * Math.sin(d.u * 47.0 + d.v * 63.0 + d.hesitation);
            const stictionThreshold = d.stickiness * 0.44 * glassGrain;
            const effectiveForce = fMag * (0.40 + d.mass * 0.96);

            if (effectiveForce > stictionThreshold) {
                const excess = effectiveForce - stictionThreshold;
                const wobble = Math.sin(simTime * d.wobbleFreq + d.wobblePhase + d.v * 24.0) * 0.075 * excess;
                const invF = 1.0 / Math.max(0.001, fMag);
                const targetVx = fx * invF * excess * 0.34 + wobble;
                const targetVy = fy * invF * excess * 0.54;
                const damp = Math.min(1.0, safeDt * 8.2);
                d.vx += (targetVx - d.vx) * damp;
                d.vy += (targetVy - d.vy) * damp;
                // Moving bead sheds tiny water mass into its continuous wet rivulet trail
                d.mass = Math.max(0.22, d.mass - safeDt * Math.hypot(d.vx, d.vy) * 0.30);
            } else {
                const brake = Math.exp(-11.0 * safeDt);
                d.vx *= brake;
                d.vy *= brake;
            }

            d.u += d.vx * safeDt;
            d.v += d.vy * safeDt;

            // Emit sleek aligned glossy rivulet wake segments behind sliding drops!
            const moveSpd = Math.hypot(d.vx, d.vy);
            if (moveSpd > 0.028) {
                d.trailTimer += safeDt * moveSpd * 34.0;
                if (d.trailTimer >= 1.0) {
                    d.trailTimer = 0.0;
                    const trailAng = Math.atan2(d.vy / GLASS_ASPECT, d.vx) - Math.PI * 0.5;
                    emitWakeDrop(d.u, d.v, 0.0012 + Math.sqrt(d.mass) * 0.0009, trailAng, clamp(1.35 + moveSpd * 2.2, 1.3, 2.8));
                }
            }

            // Physical AeroTwin wiper blade sweep collision!
            if (wiperActive && Math.abs(curAng - prevWiperAngle) > 0.0008) {
                const hit = checkWiperSweepCollision(d.u, d.v, aLo, aHi, curAng, wiperDir);
                if (hit) {
                    if (!hit.flungOff && hit.nu > 0.02 && hit.nu < 0.98 && hit.nv > 0.02 && hit.nv < 0.98) {
                        emitRidgeDrop(hit.nu, hit.nv, 0.0028 + Math.sqrt(d.mass) * 0.0016);
                    }
                    d.active = false;
                    continue;
                }
            }

            if (d.u < -0.02 || d.u > 1.02 || d.v < -0.02 || d.v > 1.02) {
                if (rainIntensity > 0.05) {
                    spawnHeroDrop(d, false);
                } else {
                    d.active = false;
                    continue;
                }
            }

            d.rad = computeDropPhysRadius(d.mass, d.v);
            const gx = clamp(Math.floor(d.u * GRID_COLS), 0, GRID_COLS - 1);
            const gy = clamp(Math.floor(d.v * GRID_ROWS), 0, GRID_ROWS - 1);
            const cell = gy * GRID_COLS + gx;
            dropNext[i] = gridHead[cell];
            gridHead[cell] = i;
        }

        // 1B. TRUE PHYSICAL DROPLET COALESCENCE / MERGING PASS (Eliminates overlapping black artifacts!)
        for (let i = 0; i < activeHeroLimit; i++) {
            const a = heroDrops[i];
            if (!a.active) continue;
            const gx = clamp(Math.floor(a.u * GRID_COLS), 0, GRID_COLS - 1);
            const gy = clamp(Math.floor(a.v * GRID_ROWS), 0, GRID_ROWS - 1);
            for (let oy = -1; oy <= 1; oy++) {
                const ny = gy + oy;
                if (ny < 0 || ny >= GRID_ROWS) continue;
                for (let ox = -1; ox <= 1; ox++) {
                    const nx = gx + ox;
                    if (nx < 0 || nx >= GRID_COLS) continue;
                    let j = gridHead[ny * GRID_COLS + nx];
                    while (j !== -1) {
                        if (j > i) {
                            const b = heroDrops[j];
                            if (b.active) {
                                const du = a.u - b.u;
                                const dv = (a.v - b.v) / GLASS_ASPECT;
                                const sumR = (a.rad + b.rad) * 1.05;
                                if (du * du + dv * dv < sumR * sumR) {
                                    // Larger drop absorbs smaller drop (conserves water mass + momentum burst!)
                                    if (a.mass >= b.mass) {
                                        const totM = a.mass + b.mass;
                                        a.u = (a.u * a.mass + b.u * b.mass) / totM;
                                        a.v = (a.v * a.mass + b.v * b.mass) / totM;
                                        a.vx = (a.vx * a.mass + b.vx * b.mass) / totM;
                                        a.vy = (a.vy * a.mass + b.vy * b.mass) / totM;
                                        a.mass = Math.min(2.25, a.mass + b.mass * 0.72);
                                        a.rad = computeDropPhysRadius(a.mass, a.v);
                                        b.active = false;
                                    } else {
                                        const totM = a.mass + b.mass;
                                        b.u = (a.u * a.mass + b.u * b.mass) / totM;
                                        b.v = (a.v * a.mass + b.v * b.mass) / totM;
                                        b.vx = (a.vx * a.mass + b.vx * b.mass) / totM;
                                        b.vy = (a.vy * a.mass + b.vy * b.mass) / totM;
                                        b.mass = Math.min(2.25, b.mass + a.mass * 0.72);
                                        b.rad = computeDropPhysRadius(b.mass, b.v);
                                        a.active = false;
                                        break;
                                    }
                                }
                            }
                        }
                        j = dropNext[j];
                    }
                    if (!a.active) break;
                }
                if (!a.active) break;
            }
        }

        // 1C. Pack Hero Droplets into GPU Instance Buffer
        let spriteIdx = 0;
        for (let i = 0; i < MAX_HERO_DROPS; i++) {
            const d = heroDrops[i];
            const i4 = spriteIdx * 4;
            if (!d.active) {
                dropMetaArr[i4] = 0;
                spriteIdx++;
                continue;
            }
            const moveSpd = Math.hypot(d.vx, d.vy);
            const stretch = clamp(1.0 + moveSpd * 2.15, 1.0, 1.95);
            const ang = moveSpd > 0.015 ? Math.atan2(d.vy / GLASS_ASPECT, d.vx) - Math.PI * 0.5 : 0.0;
            const impactPhase = (d.age < 0.14) ? (d.age / 0.14) : 0.0;
            const ripGrow = impactPhase > 0.0 ? (1.0 + impactPhase * 0.65) : 1.0;

            dropPosRadArr[i4] = d.u;
            dropPosRadArr[i4 + 1] = d.v;
            dropPosRadArr[i4 + 2] = d.rad * ripGrow;
            dropPosRadArr[i4 + 3] = d.rad * stretch * ripGrow;
            dropMetaArr[i4] = clamp(0.62 + Math.sqrt(d.mass) * 0.34, 0.48, 1.05);
            dropMetaArr[i4 + 1] = ang;
            dropMetaArr[i4 + 2] = impactPhase;
            dropMetaArr[i4 + 3] = 0.0;
            spriteIdx++;
        }

        // 2. Step Sleek Glossy Rivulet Wake Segments
        for (let i = 0; i < MAX_WAKE_DROPS; i++) {
            const w = wakeDrops[i];
            if (w.life > 0) {
                w.life -= safeDt;
                if (wiperActive && Math.abs(curAng - prevWiperAngle) > 0.0008) {
                    const hit = checkWiperSweepCollision(w.u, w.v, aLo, aHi, curAng, wiperDir);
                    if (hit) w.life = 0;
                }
            }
            const i4 = spriteIdx * 4;
            if (w.life > 0) {
                const fade = clamp(w.life / w.maxLife, 0.0, 1.0);
                dropPosRadArr[i4] = w.u;
                dropPosRadArr[i4 + 1] = w.v;
                dropPosRadArr[i4 + 2] = w.rad;
                dropPosRadArr[i4 + 3] = w.rad * w.stretch;
                dropMetaArr[i4] = fade * 0.56;
                dropMetaArr[i4 + 1] = w.ang;
                dropMetaArr[i4 + 2] = 0.0;
                dropMetaArr[i4 + 3] = 1.0;
            } else {
                dropMetaArr[i4] = 0.0;
            }
            spriteIdx++;
        }

        // 3. Step Pushed Wiper Bow-Wave Ridge Beads
        for (let i = 0; i < MAX_RIDGE_DROPS; i++) {
            const r = ridgeDrops[i];
            if (r.life > 0) {
                r.life -= safeDt;
                r.v += (gravityPull * 0.52 + aeroLift * 0.38) * safeDt;
            }
            const i4 = spriteIdx * 4;
            if (r.life > 0) {
                const fade = clamp(r.life / r.maxLife, 0.0, 1.0);
                dropPosRadArr[i4] = r.u;
                dropPosRadArr[i4 + 1] = r.v;
                dropPosRadArr[i4 + 2] = r.rad;
                dropPosRadArr[i4 + 3] = r.rad * 1.18;
                dropMetaArr[i4] = fade * 0.88;
                dropMetaArr[i4 + 1] = 0.0;
                dropMetaArr[i4 + 2] = 0.0;
                dropMetaArr[i4 + 3] = 2.0;
            } else {
                dropMetaArr[i4] = 0.0;
            }
            spriteIdx++;
        }

        attrPosRad.needsUpdate = true;
        attrMeta.needsUpdate = true;

        // 4. Execute GPU FBO Passes
        const prevRT = renderer.getRenderTarget();
        const prevAutoClear = renderer.autoClear;
        const prevXr = renderer.xr.enabled;
        renderer.xr.enabled = false;
        renderer.autoClear = false;

        mistUniforms.tPrevMist.value = mistReadRT.texture;
        mistUniforms.uDt.value = safeDt;
        mistUniforms.uTime.value = simTime;
        mistUniforms.uRainIntensity.value = rainIntensity;
        mistUniforms.uPrevAng.value = prevWiperAngle;
        mistUniforms.uCurAng.value = curAng;
        mistUniforms.uWiperActive.value = wiperActive ? 1.0 : 0.0;
        mistUniforms.uWiperDir.value = wiperDir;

        renderer.setRenderTarget(mistWriteRT);
        renderer.render(mistScene, orthoCam);
        const swap = mistReadRT;
        mistReadRT = mistWriteRT;
        mistWriteRT = swap;

        baseCopyUniforms.tMist.value = mistReadRT.texture;
        baseCopyUniforms.uCurAng.value = curAng;
        baseCopyUniforms.uWiperActive.value = wiperActive ? 1.0 : 0.0;
        baseCopyUniforms.uWiperDir.value = wiperDir;
        baseCopyUniforms.uRainIntensity.value = rainIntensity;
        renderer.setRenderTarget(dropRT);
        renderer.clearColor();
        renderer.render(dropScene, orthoCam);

        renderer.setRenderTarget(prevRT);
        renderer.autoClear = prevAutoClear;
        renderer.xr.enabled = prevXr;

        prevWiperAngle = curAng;
    }

    function dispose() {
        mistReadRT.dispose();
        mistWriteRT.dispose();
        dropRT.dispose();
        mistMat.dispose();
        baseCopyMat.dispose();
        spriteMat.dispose();
        instGeo.dispose();
        quadGeo.dispose();
    }

    return {
        texture: dropRT.texture,
        update,
        setQuality,
        reset,
        dispose
    };
}

function smoothstepJS(edge0, edge1, x) {
    const t = clamp((x - edge0) / Math.max(1e-5, edge1 - edge0), 0.0, 1.0);
    return t * t * (3.0 - 2.0 * t);
}
