/**
 * @file src/rain/windshield-rain.js
 * @description Driveclub / CSP-Grade Persistent Windshield Water Physics & GPU Normal-Thickness FBO.
 *
 * Simulates hundreds of real physical water droplets + wake trails + impact splashes on the curved
 * windshield plane (exact matching coordinates with `entities.js` articulated AeroTwin wipers!):
 *   - Gravity pulls beads DOWN when parked/slow (`0-50 km/h`)
 *   - Aerodynamic airflow pushes beads UP & OUTWARD toward the A-pillars at highway/race speeds
 *   - Cornering lateral-G (`latG`) slides beads SIDEWAYS across the glass
 *   - Surface-tension sticking, rain mass growth, meandering rivulet wobble & wake micro-beads
 *   - Exact continuous swept-arc collision with BOTH articulated AeroTwin wiper blades:
 *     pushes swept droplets into a glistening curved bow-wave water ridge along the rubber blade
 *     and carves a crystal-clear dry arc behind the squeegee!
 *
 * Renders all droplets + wiper bow-wave + persistent wet-mist film into a lightweight 512x256
 * HalfFloat GPU FBO (`0` Canvas2D CPU->GPU sync stalls; ~0.15ms/frame).
 *
 * Output RGBA texture channels (UV matches windshield wiper plane: u in [0,1] -> wx in [-0.72,+0.72],
 * v in [0,1] -> wy in [-0.06,+0.72]):
 *   - R: signed optical dome normal X (packed in [-1, 1] HalfFloat, or biased) -> stored as [-1..1] raw in HalfFloat!
 *   - G: signed optical dome normal Y ([-1..1])
 *   - B: droplet optical thickness / refractive lens mask (`0..1+`)
 *   - A: unwiped fine micro-mist film (`0..1`, wiped instantaneously to `0` behind blades!)
 */

import * as THREE from '../../lib/three.module.min.js';
import { clamp } from '../core/math.js';

// Windshield UV mapping in wiper-plane coordinates (matching entities.js buildArticulatedWipers!)
// Covers 100% of curved Ferrari windshield from cowl (wy=-0.04) all the way to roof header (wy=+0.92)!
export const WINDSHIELD_UV_BOUNDS = Object.freeze({
    minX: -0.74,
    maxX: 0.74,
    minY: -0.04,
    maxY: 0.92,
    pivotL: Object.freeze({ x: -0.02, y: -0.02, rMin: 0.08, rMax: 0.635 }),
    pivotR: Object.freeze({ x: 0.54, y: -0.02, rMin: 0.08, rMax: 0.575 }),
    minAng: 1.36, // top of sweep (~78 deg)
    maxAng: 3.08  // parked low along cowl (~176.5 deg)
});

const TEX_W = 512;
const TEX_H = 384;
const MAX_HERO_DROPS = 580;
const MAX_WAKE_DROPS = 560;
const MAX_RIDGE_DROPS = 140;
const TOTAL_SPRITES = MAX_HERO_DROPS + MAX_WAKE_DROPS + MAX_RIDGE_DROPS;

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
    // 1. PERSISTENT WIPER WET-MIST PING-PONG FBO (256x128 RGBA8 -> ultra-fast!)
    // ------------------------------------------------------------------------
    const mistOpts = {
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        depthBuffer: false,
        stencilBuffer: false,
        generateMipmaps: false
    };
    let mistReadRT = new THREE.WebGLRenderTarget(256, 128, mistOpts);
    let mistWriteRT = new THREE.WebGLRenderTarget(256, 128, mistOpts);

    // Main combined droplet normal + thickness + mist FBO (512x256 HalfFloat for signed normals!)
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

    // 1A. Persistent Wet-Mist & Wiper Swept-Arc Update Pass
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

                // Map UV back to exact full-height wiper-plane coordinates (m)
                float wx = mix(-0.74, 0.74, vUv.x);
                float wy = mix(-0.04, 0.92, vUv.y);

                // Rain steadily re-wets the glass; dry weather evaporates mist cleanly
                if (uRainIntensity > 0.01) {
                    float speck = 0.72 + 0.56 * hash12(floor(vUv * 120.0) + floor(uTime * 14.0));
                    mist = min(1.0, mist + uDt * uRainIntensity * 0.22 * speck);
                } else {
                    mist = max(0.0, mist - uDt * 1.6);
                }
                edgeRidge = max(0.0, edgeRidge - uDt * 0.55);

                // Exact continuous swept sector wiping for BOTH articulated AeroTwin wipers (ZERO spoked ghosts!)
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
                                // Inside rubber squeegee sweep -> crystal-clear wiped glass!
                                float inBlade = smoothstep(0.075, 0.095, r) * (1.0 - smoothstep(rMax - 0.010, rMax + 0.008, r));
                                mist = mix(mist, 0.0, inBlade * 0.98);
                            }
                            // Subtle continuous outer-arc water meniscus rim ONLY along r ~ rMax (no frame-step spokes!)
                            float outerArcRim = exp(-pow((r - rMax) / 0.011, 2.0)) * step(1.34, ang) * step(ang, 3.10);
                            edgeRidge = max(edgeRidge, outerArcRim * 0.42 * mist);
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

    // Base pass: copies mist (A), outer arc meniscus & LIVE instantaneous rubber-blade bow wave (ZERO spokes!)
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
                vec2 texel = vec2(1.0 / 256.0, 1.0 / 128.0);
                vec4 c = texture2D(tMist, vUv);
                float rL = texture2D(tMist, vUv - vec2(texel.x, 0.0)).g;
                float rR = texture2D(tMist, vUv + vec2(texel.x, 0.0)).g;
                float rD = texture2D(tMist, vUv - vec2(0.0, texel.y)).g;
                float rU = texture2D(tMist, vUv + vec2(0.0, texel.y)).g;
                vec2 ridgeNorm = vec2(rL - rR, rD - rU) * 1.15;
                float ridgeThick = c.g * 0.42;

                // Instantaneous sleek curved bow-wave water bead pushed right in front of BOTH rubber wiper blades
                if (uWiperActive > 0.5 && uRainIntensity > 0.05) {
                    float wx = mix(-0.74, 0.74, vUv.x);
                    float wy = mix(-0.04, 0.92, vUv.y);
                    float leadAng = uCurAng + (uWiperDir > 0.0 ? -0.022 : 0.022);
                    for (int wi = 0; wi < 2; wi++) {
                        vec2 piv = (wi == 0) ? vec2(-0.02, -0.02) : vec2(0.54, -0.02);
                        float rMax = (wi == 0) ? 0.635 : 0.575;
                        vec2 dv = vec2(wx, wy) - piv;
                        float r = length(dv);
                        if (r >= 0.08 && r <= rMax) {
                            float ang = atan(dv.y, dv.x);
                            float da = ang - leadAng;
                            float wave = exp(-pow(da / 0.015, 2.0)) * smoothstep(0.08, 0.13, r) * (1.0 - smoothstep(rMax - 0.02, rMax, r));
                            if (wave > 0.02) {
                                // Normal perpendicular to the wiper blade so the live bow wave refracts smoothly!
                                vec2 tang = vec2(-sin(leadAng), cos(leadAng)) * sign(da);
                                ridgeNorm += tang * wave * 0.85 * uRainIntensity;
                                ridgeThick = max(ridgeThick, wave * 0.62 * uRainIntensity);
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

    // Instanced analytic dome droplets (single draw call for all 790 hero + wake + ridge droplets!)
    // Per-instance attributes:
    //   aDropPosRad: (u, v, radU, radV) in [0..1] UV space
    //   aDropMeta:   (strength, stretchAngleRad, impactRipplePhase, kind)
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
            attribute vec4 aDropMeta;   // (strength, angleRad, impactPhase, kind)
            varying vec2 vLocal;
            varying vec4 vMeta;
            void main() {
                vLocal = position.xy; // [-1, 1]
                vMeta = aDropMeta;
                if (aDropMeta.x <= 0.001) {
                    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
                    return;
                }
                float cs = cos(aDropMeta.y);
                float sn = sin(aDropMeta.y);
                // Rotate quad along droplet motion direction (elongated teardrop tail!)
                vec2 rot = vec2(position.x * cs - position.y * sn, position.x * sn + position.y * cs);
                // Compensate 2:1 aspect ratio so circular drops are physically round on the windshield!
                vec2 ndcCenter = aDropPosRad.xy * 2.0 - 1.0;
                vec2 ndcOff = vec2(rot.x * aDropPosRad.z, rot.y * aDropPosRad.w) * 2.0;
                gl_Position = vec4(ndcCenter + ndcOff, 0.0, 1.0);
            }
        `,
        fragmentShader: /* glsl */`
            varying vec2 vLocal;
            varying vec4 vMeta;
            void main() {
                float strength = vMeta.x;
                float impactPhase = vMeta.z;
                // Slightly teardrop-tapered dome when moving (vLocal.y > 0 = trailing tail, vLocal.y < 0 = plump bulbous head)
                vec2 p = vLocal;
                float taper = mix(1.0, 1.38, smoothstep(-0.2, 0.9, p.y));
                p.x *= taper;
                float d2 = dot(p, p);

                // Splash impact expanding capillary ring on fresh hits (impactPhase in (0, 1))
                if (impactPhase > 0.01 && impactPhase < 0.99) {
                    float r = sqrt(d2);
                    float ringR = mix(0.22, 0.92, impactPhase);
                    float ring = exp(-pow((r - ringR) / 0.14, 2.0)) * (1.0 - impactPhase);
                    float core = smoothstep(0.55, 0.12, r) * 0.78;
                    float h = max(core, ring * 0.85) * strength;
                    if (h < 0.008) discard;
                    vec2 nrm = (r > 0.001) ? (p / r) * (ring * 0.95 + core * 0.65) : vec2(0.0);
                    gl_FragColor = vec4(nrm.x * strength, nrm.y * strength, h, 0.0);
                    return;
                }

                if (d2 >= 1.0) discard;
                // Physically plausible plump hemispherical liquid meniscus profile (steep edge -> strong optical lens refraction!)
                float dome = sqrt(max(0.0, 1.0 - d2));
                float edgeSoft = smoothstep(1.0, 0.72, d2);
                vec2 nrm = p * (1.28 * edgeSoft);
                float thick = pow(dome, 0.65) * strength * edgeSoft;
                // Output additive normal & thickness into HalfFloat FBO (A=0 preserves base mist!)
                gl_FragColor = vec4(nrm.x * strength, nrm.y * strength, thick, 0.0);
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
    // 3. REAL-TIME DROPLET PHYSICS ENGINE (ZERO GC PER FRAME)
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
            wobblePhase: rand() * Math.PI * 2,
            wobbleFreq: 3.5 + rand() * 5.0,
            age: 0.5 + rand() * 4.0,
            trailTimer: 0.0,
            active: false
        });
    }

    const wakeDrops = [];
    for (let i = 0; i < MAX_WAKE_DROPS; i++) {
        wakeDrops.push({ u: 0, v: 0, rad: 0, life: 0, maxLife: 1.0 });
    }
    let wakeCursor = 0;

    const ridgeDrops = [];
    for (let i = 0; i < MAX_RIDGE_DROPS; i++) {
        ridgeDrops.push({ u: 0, v: 0, rad: 0, life: 0, maxLife: 0.8 });
    }
    let ridgeCursor = 0;

    let activeHeroLimit = 460;
    let prevWiperAngle = WINDSHIELD_UV_BOUNDS.maxAng;
    let simTime = 0.0;
    let seededRain = false;

    function spawnHeroDrop(d, immediate = false) {
        d.u = 0.02 + rand() * 0.96;
        d.v = 0.03 + rand() * 0.94;
        d.vx = 0;
        d.vy = 0;
        d.mass = immediate ? (0.32 + rand() * 0.85) : (0.26 + rand() * 0.58);
        d.stickiness = 0.30 + rand() * 0.72;
        d.wobblePhase = rand() * Math.PI * 2;
        d.wobbleFreq = 4.0 + rand() * 5.5;
        d.age = immediate ? (0.4 + rand() * 2.5) : 0.0;
        d.trailTimer = 0.0;
        d.active = true;
    }

    function emitWakeDrop(u, v, rad) {
        const w = wakeDrops[wakeCursor];
        wakeCursor = (wakeCursor + 1) % MAX_WAKE_DROPS;
        w.u = u + (rand() - 0.5) * 0.004;
        w.v = v + (rand() - 0.5) * 0.006;
        w.rad = rad;
        w.maxLife = 2.6 + rand() * 2.8;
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
                    // Push droplet onto leading edge of moving blade (slightly ahead in sweep direction)
                    const leadAng = curAng + (wiperDir > 0 ? -0.022 : 0.022);
                    const pushR = Math.min(pv.rMax + 0.008, r + 0.024);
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
        else if (q === 'medium') activeHeroLimit = 340;
        else if (q === 'ultra') activeHeroLimit = MAX_HERO_DROPS;
        else activeHeroLimit = 460;
    }

    /**
     * Steps persistent droplet physics + renders 512x256 GPU normal/thickness/mist FBO.
     */
    function update(dt, {
        rainIntensity = 0.0,
        speedKmh = 0.0,
        latG = 0.0,
        wiperSweep = 0.0,
        wiperActive = false,
        wiperDir = 1.0
    } = {}) {
        const safeDt = clamp(dt || 0.016, 0.001, 0.05);
        simTime += safeDt;

        const curAng = bladeAngleFromSweep(wiperSweep);
        const aLo = Math.min(prevWiperAngle, curAng) - 0.032;
        const aHi = Math.max(prevWiperAngle, curAng) + 0.032;

        // Instant burst-seed when entering Rain so windshield already has gorgeous droplets on frame 1!
        if (rainIntensity > 0.05 && !seededRain) {
            seededRain = true;
            for (let i = 0; i < activeHeroLimit; i++) {
                spawnHeroDrop(heroDrops[i], true);
            }
        } else if (rainIntensity <= 0.01 && seededRain) {
            seededRain = false;
        }

        // Physical force model:
        // - Parked (0 km/h): gravity pulls down (-v)
        // - Moving (>65 km/h): aerodynamic slipstream pushes UP (+v) & OUTWARD from windshield center (u - 0.5)!
        // - Turning (latG): centrifugal force slides droplets sideways (-latG)
        const speedNorm = clamp(Math.abs(speedKmh) / 210.0, 0.0, 1.5);
        const aeroLift = speedNorm * speedNorm * 1.48 + speedNorm * 0.28;
        const gravityPull = -0.34;
        const baseForceY = gravityPull + aeroLift;
        const baseForceX = clamp(-latG * 0.36, -0.55, 0.55);

        let spriteIdx = 0;

        // 1. Step Hero Droplets
        for (let i = 0; i < MAX_HERO_DROPS; i++) {
            const d = heroDrops[i];
            if (i >= activeHeroLimit) {
                d.active = false;
            } else if (!d.active && rainIntensity > 0.05) {
                if (rand() < safeDt * rainIntensity * 3.8) {
                    spawnHeroDrop(d, false);
                }
            }

            if (!d.active) {
                dropMetaArr[spriteIdx * 4] = 0;
                spriteIdx++;
                continue;
            }

            d.age += safeDt;
            if (rainIntensity > 0.05) {
                // Continuous raindrop coalescence growth (droplets grow plump until overcoming surface tension!)
                d.mass = Math.min(1.85, d.mass + safeDt * rainIntensity * (0.14 + 0.10 * rand()));
            } else {
                d.mass -= safeDt * 0.45;
                if (d.mass <= 0.08) {
                    d.active = false;
                    dropMetaArr[spriteIdx * 4] = 0;
                    spriteIdx++;
                    continue;
                }
            }

            // Outward aerodynamic shear near windshield sides at speed
            const radialOutX = (d.u - 0.5) * speedNorm * speedNorm * 0.72;
            const fx = baseForceX + radialOutX;
            const fy = baseForceY;
            const fMag = Math.hypot(fx, fy);

            // Surface-tension stiction threshold: heavy beads break free & stream; small beads cling!
            const effectiveForce = fMag * (0.45 + d.mass * 0.95);
            if (effectiveForce > d.stickiness * 0.42) {
                const excess = effectiveForce - d.stickiness * 0.42;
                const wobble = Math.sin(simTime * d.wobbleFreq + d.wobblePhase) * 0.085 * excess;
                const targetVx = (fx / Math.max(0.001, fMag)) * excess * 0.34 + wobble;
                const targetVy = (fy / Math.max(0.001, fMag)) * excess * 0.56;
                const damp = Math.min(1.0, safeDt * 7.5);
                d.vx += (targetVx - d.vx) * damp;
                d.vy += (targetVy - d.vy) * damp;
                // Sliding drops slowly lose a tiny amount of water to their wake micro-beads
                d.mass = Math.max(0.24, d.mass - safeDt * Math.hypot(d.vx, d.vy) * 0.38);
            } else {
                const brake = Math.exp(-9.0 * safeDt);
                d.vx *= brake;
                d.vy *= brake;
            }

            d.u += d.vx * safeDt;
            d.v += d.vy * safeDt;

            // Leave sparkling wet micro-bead wake trails behind moving drops!
            const moveSpd = Math.hypot(d.vx, d.vy);
            if (moveSpd > 0.032) {
                d.trailTimer += safeDt * moveSpd * 24.0;
                if (d.trailTimer >= 1.0) {
                    d.trailTimer = 0.0;
                    emitWakeDrop(d.u, d.v, 0.0017 + d.mass * 0.0014);
                }
            }

            // Physical AeroTwin wiper blade sweep collision!
            if (wiperActive && Math.abs(curAng - prevWiperAngle) > 0.0008) {
                const hit = checkWiperSweepCollision(d.u, d.v, aLo, aHi, curAng, wiperDir);
                if (hit) {
                    if (!hit.flungOff && hit.nu > 0.02 && hit.nu < 0.98 && hit.nv > 0.02 && hit.nv < 0.98) {
                        // Spawn a crisp pushed water bead right on the blade's leading edge!
                        emitRidgeDrop(hit.nu, hit.nv, 0.0034 + d.mass * 0.0022);
                    }
                    d.active = false;
                    dropMetaArr[spriteIdx * 4] = 0;
                    spriteIdx++;
                    continue;
                }
            }

            // Recycle beads that stream off windshield edges
            if (d.u < -0.02 || d.u > 1.02 || d.v < -0.02 || d.v > 1.02) {
                if (rainIntensity > 0.05) {
                    spawnHeroDrop(d, false);
                } else {
                    d.active = false;
                }
            }

            // Realistic jewel-like 3-8mm automotive droplets!
            // Compensate BOTH UV aspect/rake foreshortening AND closer eye distance near upper roof header (d.v -> 1)!
            const perspScale = 1.0 - clamp(d.v, 0.0, 1.0) * 0.44;
            const baseR = (0.0020 + Math.sqrt(d.mass) * 0.0026) * perspScale;
            const stretch = clamp(1.0 + moveSpd * 2.4, 1.0, 2.05);
            const ang = moveSpd > 0.015 ? Math.atan2(d.vy, d.vx) - Math.PI * 0.5 : 0.0;
            const impactPhase = (d.age < 0.14) ? (d.age / 0.14) : 0.0;

            const i4 = spriteIdx * 4;
            dropPosRadArr[i4] = d.u;
            dropPosRadArr[i4 + 1] = d.v;
            dropPosRadArr[i4 + 2] = baseR * (impactPhase > 0.0 ? (1.0 + impactPhase * 0.72) : 1.0);
            dropPosRadArr[i4 + 3] = baseR * 2.85 * stretch * (impactPhase > 0.0 ? (1.0 + impactPhase * 0.72) : 1.0);
            dropMetaArr[i4] = d.active ? clamp(0.68 + d.mass * 0.42, 0.48, 1.25) : 0.0;
            dropMetaArr[i4 + 1] = ang;
            dropMetaArr[i4 + 2] = impactPhase;
            dropMetaArr[i4 + 3] = 0.0;
            spriteIdx++;
        }

        // 2. Step Wake Micro-Beads (also wiped cleanly by wipers!)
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
                dropPosRadArr[i4 + 3] = w.rad * 3.15;
                dropMetaArr[i4] = fade * 0.75;
                dropMetaArr[i4 + 1] = 0.0;
                dropMetaArr[i4 + 2] = 0.0;
                dropMetaArr[i4 + 3] = 1.0;
            } else {
                dropMetaArr[i4] = 0.0;
            }
            spriteIdx++;
        }

        // 3. Step Pushed Wiper Bow-Wave Ridge Beads (glisten right ahead of rubber blades & trickle down!)
        for (let i = 0; i < MAX_RIDGE_DROPS; i++) {
            const r = ridgeDrops[i];
            if (r.life > 0) {
                r.life -= safeDt;
                r.v += (gravityPull * 0.55 + aeroLift * 0.40) * safeDt;
            }
            const i4 = spriteIdx * 4;
            if (r.life > 0) {
                const fade = clamp(r.life / r.maxLife, 0.0, 1.0);
                dropPosRadArr[i4] = r.u;
                dropPosRadArr[i4 + 1] = r.v;
                dropPosRadArr[i4 + 2] = r.rad;
                dropPosRadArr[i4 + 3] = r.rad * 3.25;
                dropMetaArr[i4] = fade * 1.05;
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

        // 4. Execute Ultra-Light GPU FBO Passes (~0.14ms total)
        const prevRT = renderer.getRenderTarget();
        const prevAutoClear = renderer.autoClear;
        const prevXr = renderer.xr.enabled;
        renderer.xr.enabled = false;
        renderer.autoClear = false;

        // Pass A: Update persistent wet-mist & wiper bow-wave buffer (ping-pong)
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

        // Pass B: Composite mist + live rubber-blade bow-wave + all 1,280 optical droplets into dropRT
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
