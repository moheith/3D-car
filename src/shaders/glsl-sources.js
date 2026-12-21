/**
 * @file src/shaders/glsl-sources.js
 * @description Standalone GLSL shader definitions (post-processing grade/aberration & exhaust plasma).
 */

import * as THREE from '../../lib/three.module.min.js';

export const SpeedAberrationVignetteShader = {
    name: 'SpeedAberrationVignetteShader',
    uniforms: {
        tDiffuse: { value: null },
        uTexelSize: { value: new THREE.Vector2(1.0 / 1280.0, 1.0 / 720.0) },
        uSharpness: { value: 0.26 },
        uSpeedNorm: { value: 0.0 },
        uStreakAmount: { value: 0.0 },
        uLatG: { value: 0.0 },
        uVignette: { value: 0.24 },
        uTime: { value: 0.0 },
        uWetness: { value: 0.0 },
        uSunsetMix: { value: 0.0 },
        uNightMix: { value: 0.0 },
        uCinemaGrade: { value: 0.0 },
        uCockpitView: { value: 0.0 },
        uAspect: { value: 16.0 / 9.0 }
    },
    vertexShader: /* glsl */`
        varying vec2 vUv;
        void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
    `,
    fragmentShader: /* glsl */`
        uniform sampler2D tDiffuse;
        uniform vec2 uTexelSize;
        uniform float uSharpness;
        uniform float uSpeedNorm;
        uniform float uStreakAmount;
        uniform float uLatG;
        uniform float uVignette;
        uniform float uTime;
        uniform float uWetness;
        uniform float uSunsetMix;
        uniform float uNightMix;
        uniform float uCinemaGrade;
        uniform float uCockpitView;
        uniform float uAspect;

        varying vec2 vUv;

        float hash12(vec2 p) {
            vec3 p3 = fract(vec3(p.xyx) * 0.1031);
            p3 += dot(p3, p3.yzx + 33.33);
            return fract((p3.x + p3.y) * p3.z);
        }

        vec2 hash22Post(vec2 p) {
            vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
            p3 += dot(p3, p3.yzx + 33.33);
            return fract((p3.xx + p3.yz) * p3.zy);
        }

        void main() {
            vec2 centered = vUv - vec2(0.5);
            vec2 aspectVec = vec2(centered.x * uAspect, centered.y);
            float dist = length(aspectVec);
            vec2 dir = dist > 1e-4 ? (centered / dist) : vec2(0.0);

            // Heartfelt-inspired 2-layer outer-rim refractive camera lens teardrops, wet trails & speed airflow sweep
            // Strictly active on EXTERIOR cameras in storm rain (disabled inside dry 1st-person cockpit roof!)
            vec2 sampleUv = vUv;
            float dropGlint = 0.0;
            if (uWetness > 0.45 && uCockpitView < 0.5 && dist > 0.34) {
                float rainAmt = clamp((uWetness - 0.45) / 0.55, 0.0, 1.0);
                float rimMask = smoothstep(0.34, 0.68, dist) * rainAmt;
                // Gentle radial airflow sweep pushes drops outward at speed while gravity pulls down when slow
                vec2 flowUv = mix(vec2(0.0, 1.0), -dir, clamp(uSpeedNorm * 1.15, 0.0, 0.85));
                vec2 dropNormal = vec2(0.0);

                for (int layer = 0; layer < 2; layer++) {
                    float fl = float(layer);
                    float scale = (layer == 0) ? 7.5 : 13.0;
                    vec2 aspectScale = vec2(scale, scale * 0.48); // elongated vertical trail cells
                    vec2 st = aspectVec * aspectScale;
                    float fallRate = (layer == 0 ? 0.24 : 0.16) * (0.85 + 0.9 * uSpeedNorm);
                    st += flowUv * (uTime * fallRate * (layer == 0 ? 1.0 : 0.72));
                    vec2 id = floor(st);
                    vec2 gv = fract(st) - 0.5;
                    vec2 rnd = hash22Post(id + fl * 53.7);
                    // Sparse irregular coverage so drops feel organic, never tiled!
                    if (rnd.x < 0.28 + fl * 0.10) continue;

                    float wobble = sin((st.y + rnd.y * 6.28) * 3.1) * 0.11 * (1.0 - rnd.y * 0.4);
                    float xOff = (rnd.x - 0.5) * 0.46 + wobble;
                    float headPhase = fract(uTime * (0.28 + rnd.y * 0.38) + rnd.y * 9.3);
                    float yHead = 0.42 - headPhase * 0.84;

                    // Main rounded teardrop head (solid smooth refractive lens — zero hollow O-ring outline!)
                    vec2 dHead = vec2(gv.x - xOff, (gv.y - yHead) * 1.85);
                    float rHead = 0.105 + 0.055 * fract(rnd.x * 19.3) - fl * 0.025;
                    float headLen = length(dHead);
                    float headMask = smoothstep(rHead, rHead * 0.15, headLen);
                    dropNormal += (dHead / max(rHead, 0.001)) * headMask * (1.0 - fl * 0.32);

                    // Subtle directional top-edge sky crescent highlight (NOT a full 360° circle!)
                    float crescent = pow(max(0.0, dot(dHead / max(headLen, 0.001), normalize(vec2(-0.35, -0.94)))), 3.0);
                    dropGlint += headMask * crescent * smoothstep(rHead * 0.25, rHead * 0.85, headLen) * 0.052;

                    // Soft continuous glistening wet trail behind falling drop (zero dotted ladders!)
                    float behind = gv.y - yHead;
                    if (behind > 0.0 && behind < 0.44) {
                        float trailW = rHead * (0.48 - behind * 0.82);
                        float trailMask = smoothstep(trailW, trailW * 0.08, abs(gv.x - xOff)) * pow(1.0 - behind / 0.44, 1.4);
                        float trailVar = 0.72 + 0.28 * sin(behind * 18.0 + rnd.x * 11.0);
                        dropNormal += vec2((gv.x - xOff) / max(trailW, 0.001), 0.12) * trailMask * trailVar * 0.26;
                        dropGlint += trailMask * trailVar * 0.012;
                    }
                }

                float lensLen = min(length(dropNormal), 1.6);
                vec2 clampedN = (lensLen > 1e-4) ? (dropNormal * (lensLen / max(length(dropNormal), 1e-4))) : vec2(0.0);
                sampleUv = clamp(vUv - clampedN * rimMask * 0.014, vec2(0.001), vec2(0.999));
                dropGlint *= rimMask;
            }

            // Subtle radial chromatic aberration scaling smoothly with speed & edge radius
            float edgeMask = smoothstep(0.18, 0.85, dist);
            float caStrength = (0.0008 + 0.0052 * uSpeedNorm) * edgeMask * dist;

            vec2 uvG = sampleUv;
            vec4 centerSample = texture2D(tDiffuse, uvG);
            vec3 color = centerSample.rgb;
            if (caStrength > 0.00018) {
                vec2 uvR = clamp(sampleUv + dir * caStrength, vec2(0.001), vec2(0.999));
                vec2 uvB = clamp(sampleUv - dir * caStrength, vec2(0.001), vec2(0.999));
                color.r = texture2D(tDiffuse, uvR).r;
                color.b = texture2D(tDiffuse, uvB).b;
            }

            // 5-tap edge-safe Contrast-Adaptive Micro-Sharpening (CAS-Lite, clamped before SMAA)
            if (uSharpness > 0.001) {
                vec3 nN = texture2D(tDiffuse, clamp(uvG + vec2(0.0, uTexelSize.y), vec2(0.001), vec2(0.999))).rgb;
                vec3 nS = texture2D(tDiffuse, clamp(uvG - vec2(0.0, uTexelSize.y), vec2(0.001), vec2(0.999))).rgb;
                vec3 nE = texture2D(tDiffuse, clamp(uvG + vec2(uTexelSize.x, 0.0), vec2(0.001), vec2(0.999))).rgb;
                vec3 nW = texture2D(tDiffuse, clamp(uvG - vec2(uTexelSize.x, 0.0), vec2(0.001), vec2(0.999))).rgb;
                vec3 minN = min(color, min(min(nN, nS), min(nE, nW)));
                vec3 maxN = max(color, max(max(nN, nS), max(nE, nW)));
                vec3 avgN = 0.25 * (nN + nS + nE + nW);
                float edgeSuppress = 1.0 - clamp(length(maxN - minN) * 0.45, 0.0, 0.85);
                color = clamp(color + (color - avgN) * (uSharpness * edgeSuppress), minN, maxN);
            }

            // Cheap 2-tap horizontal anamorphic streak glint on HDR peaks (luma > 1.85)
            vec3 tapL = texture2D(tDiffuse, clamp(uvG - vec2(uTexelSize.x * 11.0, 0.0), vec2(0.001), vec2(0.999))).rgb;
            vec3 tapR = texture2D(tDiffuse, clamp(uvG + vec2(uTexelSize.x * 11.0, 0.0), vec2(0.001), vec2(0.999))).rgb;
            vec3 anamorphicPeak = max(vec3(0.0), 0.5 * (tapL + tapR) - vec3(1.85));
            float peakLuma = dot(anamorphicPeak, vec3(0.2126, 0.7152, 0.0722));
            if (peakLuma > 0.001) {
                vec3 streakTint = mix(vec3(0.68, 0.86, 1.20), vec3(1.18, 0.92, 0.72), 0.35 + 0.45 * uSunsetMix);
                color += anamorphicPeak * streakTint * 0.09;
            }

            // High-speed (>200 km/h) radial streak blur & subtle aerodynamic shimmer at outer periphery
            if (uStreakAmount > 0.001) {
                float outerRing = smoothstep(0.32, 0.78, dist);
                float streakStep = 0.011 * uStreakAmount * outerRing;
                vec3 streakCol = color;
                streakCol += texture2D(tDiffuse, clamp(uvG - dir * streakStep * 0.65, vec2(0.001), vec2(0.999))).rgb * 0.75;
                streakCol += texture2D(tDiffuse, clamp(uvG - dir * streakStep * 1.35, vec2(0.001), vec2(0.999))).rgb * 0.45;
                streakCol += texture2D(tDiffuse, clamp(uvG - dir * streakStep * 2.15, vec2(0.001), vec2(0.999))).rgb * 0.25;
                streakCol /= 2.45;

                float angle = atan(aspectVec.y, aspectVec.x);
                float raySeed = floor(angle * 42.0);
                float rayPulse = hash12(vec2(raySeed, floor(uTime * 18.0)));
                float rayAlpha = smoothstep(0.74, 0.98, rayPulse) * smoothstep(0.45, 0.85, dist) * uStreakAmount * 0.085;
                color = mix(color, streakCol, outerRing * 0.65 * uStreakAmount);
                color += vec3(0.75, 0.84, 0.98) * rayAlpha;
            }

            // Filmic contrast S-curve on shadows/midtones (punches AgX depth — amplified cleanly in Cinema/GOD Grade!)
            float lum = dot(color, vec3(0.2126, 0.7152, 0.0722));
            float shadowZone = smoothstep(1.15, 0.0, lum);
            float contrastExp = mix(1.07, 1.18, uCinemaGrade);
            color = mix(color, pow(max(color, vec3(0.0)), vec3(contrastExp)), shadowZone * mix(0.55, 0.72, uCinemaGrade));

            // Selective vibrance (deepens crimson & warm gold without neon clipping)
            float maxC = max(color.r, max(color.g, color.b));
            float minC = min(color.r, min(color.g, color.b));
            float sat = clamp((maxC - minC) / max(maxC, 0.001), 0.0, 1.0);
            float vibAmount = (1.0 - sat) * mix(0.14, 0.24, uCinemaGrade) * smoothstep(0.0, 0.25, lum);
            color = mix(vec3(lum), color, 1.0 + vibAmount);

            // Weather split-tone grading (Sunset molten gold/deep twilight, Night deep contrast, Rain silver lift)
            float hiMask = smoothstep(0.22, 1.10, lum);
            float shMask = 1.0 - smoothstep(0.04, 0.55, lum);
            if (uSunsetMix > 0.01) {
                vec3 shCool = mix(vec3(0.84, 0.85, 1.09), vec3(0.79, 0.81, 1.07), uCinemaGrade);
                vec3 hiGold = mix(vec3(1.16, 0.96, 0.78), vec3(1.24, 0.94, 0.70), uCinemaGrade);
                vec3 sunsetGrade = mix(shCool, hiGold, hiMask);
                color *= mix(vec3(1.0), sunsetGrade, uSunsetMix * mix(0.90, 1.0, uCinemaGrade));
                // Rich molten-amber golden-hour kiss on low sun reflections & horizon clouds
                color += vec3(0.18, 0.068, 0.010) * smoothstep(0.65, 1.75, lum) * uSunsetMix * (0.55 + 0.45 * uCinemaGrade);
            }
            if (uNightMix > 0.01) {
                vec3 nightGrade = mix(vec3(0.86, 0.92, 1.09), vec3(1.06, 1.05, 1.04), hiMask);
                color *= mix(vec3(1.0), nightGrade, uNightMix * (0.75 * shMask + 0.45 * hiMask));
            }
            if (uWetness > 0.45) {
                vec3 rainLift = mix(vec3(0.95, 0.97, 1.02), vec3(0.94, 0.99, 1.06), hiMask);
                color *= mix(vec3(1.0), rainLift, clamp((uWetness - 0.45) / 0.55, 0.0, 1.0) * 0.70);
                color += vec3(0.76, 0.86, 0.98) * dropGlint;
            }

            // Lateral-G peripheral tension & subtle directional apex warmth
            float latAbs = min(1.0, abs(uLatG) / 1.5);
            float latBias = clamp(centered.x * sign(uLatG) * 1.8 + 0.5, 0.0, 1.0);
            vec3 gTint = mix(vec3(1.0), vec3(1.04, 0.96, 0.92), latAbs * edgeMask * latBias * 0.45);
            color *= gTint;

            // Gentle cinematic vignette (never crushes HUD edges)
            float vigStrength = uVignette + 0.08 * uSpeedNorm + 0.07 * latAbs;
            float vig = 1.0 - smoothstep(0.36, 0.96, dist) * vigStrength;
            color *= clamp(vig, 0.52, 1.0);

            gl_FragColor = vec4(max(color, vec3(0.0)), centerSample.a);
        }
    `
};

export const EXHAUST_PLASMA_VERT = /* glsl */`
    uniform float uIntensity;
    uniform float uTime;

    varying vec2 vPlasmaUv;
    varying float vViewFacing;

    void main() {
        vPlasmaUv = uv;
        vec3 pos = position;

        // Extend flame length dynamically along +Z with intensity
        float axial = clamp(uv.y, 0.0, 1.0);
        float lenScale = 0.28 + 0.82 * clamp(uIntensity, 0.0, 1.0);
        pos.z *= lenScale;

        // High-frequency turbulent jet flutter expanding slightly toward tail
        float flutter = sin(uTime * 54.0 + axial * 12.0 + pos.x * 30.0) * 0.008 * axial * uIntensity;
        float flutterY = cos(uTime * 47.0 + axial * 10.0) * 0.007 * axial * uIntensity;
        pos.x += flutter;
        pos.y += flutterY;

        vec4 mvPosition = modelViewMatrix * vec4(pos, 1.0);
        vec3 viewNormal = normalize(normalMatrix * normal);
        vec3 viewDir = normalize(-mvPosition.xyz);
        vViewFacing = abs(dot(viewNormal, viewDir));

        gl_Position = projectionMatrix * mvPosition;
    }
`;

export const EXHAUST_PLASMA_FRAG = /* glsl */`
    uniform float uIntensity;
    uniform float uTime;
    uniform vec3 uColorCore;

    varying vec2 vPlasmaUv;
    varying float vViewFacing;

    void main() {
        float inten = clamp(uIntensity, 0.0, 1.5);
        if (inten <= 0.004) discard;

        // uv.x: radial across card (-1..1 centered at 0.5), uv.y: axial (0 nozzle -> 1 tail)
        float t = clamp(vPlasmaUv.y, 0.0, 1.0);
        float radialCoord = (vPlasmaUv.x - 0.5) * 2.0;

        // Smooth Gaussian profile with zero hard polygon borders
        float radialProfile = exp(-radialCoord * radialCoord * 5.2);
        float nozzleEntry = smoothstep(0.0, 0.07, t);
        float tailFade = pow(max(0.0, 1.0 - t), 1.45);
        float envelope = radialProfile * nozzleEntry * tailFade;

        // Standing Mach shock diamonds pulsing inside supersonic exhaust plume
        float shockPhase = t * 4.4 - fract(uTime * 11.5) * 0.35;
        float shockWave = max(0.0, cos(shockPhase * 6.283185));
        float shockDiamonds = pow(shockWave, 6.0) * (1.0 - t * 0.85);

        // Turbulent flicker modulation
        float flicker = 0.84 + 0.16 * sin(uTime * 68.0 - t * 18.0) * cos(uTime * 43.0 + t * 9.0);

        // Blue-violet ionized nozzle -> incandescent white-cyan Mach nodes -> amber/crimson tail
        vec3 coreBlue = uColorCore * vec3(1.15, 1.35, 1.65);
        vec3 midAmber = vec3(2.35, 0.72, 0.14);
        vec3 tailRed = vec3(1.20, 0.16, 0.02);

        vec3 plumeColor = mix(coreBlue, midAmber, smoothstep(0.12, 0.52, t));
        plumeColor = mix(plumeColor, tailRed, smoothstep(0.50, 0.95, t));

        // Add white-hot Mach diamond nodes near centerline
        float coreCenter = exp(-radialCoord * radialCoord * 14.0);
        plumeColor += mix(uColorCore, vec3(1.85, 1.95, 2.20), 0.65) * shockDiamonds * coreCenter * 1.95;

        // Soft grazing fade for crossed cards so there are no sharp intersection seams
        float angleFade = smoothstep(0.06, 0.42, vViewFacing);
        float alpha = clamp(envelope * inten * flicker * (0.65 + 0.35 * angleFade), 0.0, 1.0);

        gl_FragColor = vec4(plumeColor * envelope * inten * flicker * (0.85 + 0.55 * angleFade), alpha);
    }
`;

