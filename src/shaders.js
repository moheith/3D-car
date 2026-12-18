/**
 * @file src/shaders.js
 * @description Flagship Graphics & Custom GLSL Shader Pipeline for Apex Sovereign GT.
 *
 * Implements `ShadersModuleContract` from `src/contracts.js` plus post-processing,
 * exhaust plasma, header thermal glow, and botanical wind shaders:
 * - Vendored r186 EffectComposer chain:
 *   RenderPass -> UnrealBloomPass -> SpeedAberrationVignettePass -> SMAAPass -> OutputPass (AgXToneMapping + sRGB)
 * - Automotive Tri-Coat Metallic Flake & Wet Droplet Sheen (`createAutomotivePaintMaterial`)
 * - Wet Asphalt with Reflective Mirror Puddles & Rain Ripples (`createWetAsphaltMaterial`)
 * - Clearcoated 2x2 Aerospace Carbon Fiber with UV/Triplanar Fallback (`createCarbonFiberMaterial`)
 * - Carbon-Ceramic Brake Rotor Blackbody Thermal Glow (`createBrakeRotorMaterial`)
 * - Titanium Inconel Exhaust Header Thermal Glow (`createHeaderGlowMaterial`)
 * - GPU Instanced Foliage Gust Wind Sway (`applyFoliageWind`)
 * - Volumetric Mach-Diamond Exhaust Plasma Plumes (`createExhaustPlasmaGroup`)
 */

import * as THREE from '../lib/three.module.min.js';
import { EffectComposer } from '../lib/addons/postprocessing/EffectComposer.js';
import { RenderPass } from '../lib/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from '../lib/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from '../lib/addons/postprocessing/ShaderPass.js';
import { SMAAPass } from '../lib/addons/postprocessing/SMAAPass.js';
import { OutputPass } from '../lib/addons/postprocessing/OutputPass.js';
import { SIM_EVENTS, SimBus, WEATHER_PRESETS } from './contracts.js';

function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
}

function getCustomMaterialHook(mat, key) {
    const fn = mat && mat[key];
    return (typeof fn === 'function' && fn !== THREE.Material.prototype[key]) ? fn : null;
}

// ============================================================================
// 1. CUSTOM POST-PROCESSING SHADER: SPEED CHROMATIC ABERRATION + VIGNETTE
// ============================================================================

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

            // Storm Rain outer-rim refractive lens droplets (only active in actual rain > 0.45, keeps Sunset evening sheen clean!)
            vec2 sampleUv = vUv;
            float dropGlint = 0.0;
            if (uWetness > 0.45 && dist > 0.44) {
                float rimMask = smoothstep(0.44, 0.72, dist) * clamp((uWetness - 0.45) / 0.55, 0.0, 1.0);
                vec2 dGrid = aspectVec * 15.0 + vec2(0.0, uTime * 0.35);
                vec2 dCell = floor(dGrid);
                vec2 dFrac = fract(dGrid) - 0.5;
                vec2 dRnd = hash22Post(dCell) - 0.5;
                vec2 dOff = dFrac - dRnd * 0.44;
                float dLen = length(dOff);
                float dRad = 0.16 + 0.11 * fract(dRnd.x * 13.7);
                float dropAlpha = smoothstep(dRad, dRad * 0.22, dLen) * rimMask;
                sampleUv = clamp(vUv - (dOff / max(dRad, 0.001)) * dropAlpha * 0.0075, vec2(0.001), vec2(0.999));
                dropGlint = smoothstep(dRad * 0.75, dRad, dLen) * dropAlpha * 0.09;
            }

            // Subtle radial chromatic aberration scaling smoothly with speed & edge radius
            float edgeMask = smoothstep(0.18, 0.85, dist);
            float caStrength = (0.0008 + 0.0052 * uSpeedNorm) * edgeMask * dist;

            vec2 uvR = clamp(sampleUv + dir * caStrength, vec2(0.001), vec2(0.999));
            vec2 uvG = sampleUv;
            vec2 uvB = clamp(sampleUv - dir * caStrength, vec2(0.001), vec2(0.999));

            vec4 centerSample = texture2D(tDiffuse, uvG);
            vec3 color = vec3(
                texture2D(tDiffuse, uvR).r,
                centerSample.g,
                texture2D(tDiffuse, uvB).b
            );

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
                vec3 shCool = mix(vec3(0.88, 0.91, 1.08), vec3(0.82, 0.85, 1.04), uCinemaGrade);
                vec3 hiGold = mix(vec3(1.10, 0.99, 0.86), vec3(1.18, 0.97, 0.78), uCinemaGrade);
                vec3 sunsetGrade = mix(shCool, hiGold, hiMask);
                color *= mix(vec3(1.0), sunsetGrade, uSunsetMix * mix(0.85, 1.0, uCinemaGrade));
                // Subtle golden sun-kiss warmth on bright specular streaks in Cinema Grade
                color += vec3(0.16, 0.07, 0.015) * smoothstep(0.85, 1.85, lum) * uSunsetMix * uCinemaGrade;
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

// ============================================================================
// 2. EXHAUST PLASMA VOLUMETRIC MACH-DIAMOND SHADER
// ============================================================================

const EXHAUST_PLASMA_VERT = /* glsl */`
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

const EXHAUST_PLASMA_FRAG = /* glsl */`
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

// ============================================================================
// 3. SHADER SYSTEM FACTORY
// ============================================================================

/**
 * Creates the shared shader and post-processing subsystem.
 *
 * @param {typeof SimBus} [simBus=SimBus]
 */
export function createShaderSystem(simBus = SimBus) {
    const bus = simBus || SimBus;

    const sharedUniforms = {
        uTime: { value: 0.0 },
        uWetness: { value: 0.0 },
        uWindStrength: { value: 0.75 },
        uSunsetMix: { value: 0.0 },
        uNightMix: { value: 0.0 },
        uCinemaGrade: { value: 0.0 }
    };

    /** @type {Set<{ setWeather?: Function, uniforms?: Object }>} */
    const registeredPipelines = new Set();
    /** @type {Set<THREE.Material>} */
    const registeredMaterials = new Set();

    let manualWindOverride = false;
    let currentWeatherKey = 'day';

    function syncWeatherMix(weatherKey) {
        const key = WEATHER_PRESETS[weatherKey] ? weatherKey : currentWeatherKey;
        currentWeatherKey = key;
        sharedUniforms.uSunsetMix.value = (key === 'sunset') ? 1.0 : 0.0;
        sharedUniforms.uNightMix.value = (key === 'night') ? 1.0 : 0.0;
    }

    // Sync initial weather from SimBus if available
    if (bus && typeof bus.getState === 'function') {
        const st = bus.getState();
        if (st && st.weather && WEATHER_PRESETS[st.weather]) {
            syncWeatherMix(st.weather);
            sharedUniforms.uWetness.value = WEATHER_PRESETS[st.weather].wetness || 0.0;
        }
    }

    function updateWeatherShaderUniforms(wetness, timeSec = sharedUniforms.uTime.value, windStrength = null, weatherKey = null) {
        const safeWet = clamp(typeof wetness === 'number' ? wetness : 0.0, 0.0, 1.0);
        const safeTime = typeof timeSec === 'number' && Number.isFinite(timeSec) ? timeSec : sharedUniforms.uTime.value;

        sharedUniforms.uWetness.value = safeWet;
        sharedUniforms.uTime.value = safeTime;
        if (weatherKey && WEATHER_PRESETS[weatherKey]) {
            syncWeatherMix(weatherKey);
        } else if (bus && typeof bus.getState === 'function') {
            const busWeather = bus.getState()?.weather;
            if (busWeather && WEATHER_PRESETS[busWeather] && busWeather !== currentWeatherKey) {
                syncWeatherMix(busWeather);
            }
        }

        if (typeof windStrength === 'number' && Number.isFinite(windStrength)) {
            manualWindOverride = true;
            sharedUniforms.uWindStrength.value = clamp(windStrength, 0.0, 3.0);
        } else if (!manualWindOverride) {
            sharedUniforms.uWindStrength.value = 0.75 + safeWet * 0.90;
        }

        for (const pipe of registeredPipelines) {
            if (pipe && pipe.uniforms) {
                if (pipe.uniforms.uWetness) pipe.uniforms.uWetness.value = safeWet;
                if (pipe.uniforms.uTime) pipe.uniforms.uTime.value = safeTime;
                if (pipe.uniforms.uSunsetMix) pipe.uniforms.uSunsetMix.value = sharedUniforms.uSunsetMix.value;
                if (pipe.uniforms.uNightMix) pipe.uniforms.uNightMix.value = sharedUniforms.uNightMix.value;
            }
        }
    }

    if (bus && typeof bus.on === 'function') {
        bus.on(SIM_EVENTS.WEATHER_CHANGED, (payload) => {
            if (!payload || !payload.weather) return;
            syncWeatherMix(payload.weather);
            const preset = payload.preset || WEATHER_PRESETS[payload.weather];
            if (preset) {
                updateWeatherShaderUniforms(preset.wetness, sharedUniforms.uTime.value, null, payload.weather);
            }
            for (const pipe of registeredPipelines) {
                if (pipe && typeof pipe.setWeather === 'function') {
                    pipe.setWeather(payload.weather);
                }
            }
        });
    }

    // ------------------------------------------------------------------------
    // A. POST-PROCESSING PIPELINE (EffectComposer r186)
    // ------------------------------------------------------------------------
    function createPostPipeline(renderer, scene, camera) {
        const canCompose = Boolean(
            renderer &&
            scene &&
            camera &&
            typeof renderer.getSize === 'function' &&
            typeof renderer.getPixelRatio === 'function' &&
            typeof renderer.render === 'function'
        );

        if (!canCompose) {
            return {
                composer: null,
                passes: {},
                isFallback: true,
                resize() {},
                setQuality() {},
                render(dt, telemetry) {
                    if (telemetry && typeof telemetry.wetness === 'number') {
                        updateWeatherShaderUniforms(telemetry.wetness, sharedUniforms.uTime.value + (dt || 0));
                    }
                    if (renderer && scene && camera && typeof renderer.render === 'function') {
                        renderer.render(scene, camera);
                    }
                },
                setWeather(weatherKey) {
                    const preset = WEATHER_PRESETS[weatherKey];
                    if (preset) updateWeatherShaderUniforms(preset.wetness, sharedUniforms.uTime.value);
                },
                dispose() {}
            };
        }

        // Enforce AgX + sRGB on renderer so OutputPass produces calibrated HDR roll-off
        renderer.toneMapping = THREE.AgXToneMapping;
        renderer.outputColorSpace = THREE.SRGBColorSpace;

        const size = renderer.getSize(new THREE.Vector2());
        const width = Math.max(1, size.x || 1280);
        const height = Math.max(1, size.y || 720);
        const pixelRatio = Math.max(1, renderer.getPixelRatio() || 1);

        const renderTarget = new THREE.WebGLRenderTarget(
            Math.round(width * pixelRatio),
            Math.round(height * pixelRatio),
            { type: THREE.HalfFloatType }
        );
        renderTarget.texture.name = 'ApexComposerHDR.rt';

        const composer = new EffectComposer(renderer, renderTarget);
        composer.setPixelRatio(pixelRatio);
        composer.setSize(width, height);

        const renderPass = new RenderPass(scene, camera);
        composer.addPass(renderPass);

        // Crisp selective bloom at HALF resolution (cuts 11-pass bloom fillrate by 75% with identical soft glow!)
        const bloomPass = new UnrealBloomPass(
            new THREE.Vector2(Math.max(1, Math.round(width * 0.5)), Math.max(1, Math.round(height * 0.5))),
            0.16,
            0.32,
            1.68
        );
        composer.addPass(bloomPass);

        // Custom radial speed aberration, CAS-Lite sharpen, >200 km/h streaks, anamorphic glint, weather grade & vignette
        const speedPass = new ShaderPass(SpeedAberrationVignetteShader);
        speedPass.uniforms.uAspect.value = width / Math.max(1, height);
        speedPass.uniforms.uTexelSize.value.set(1.0 / (width * pixelRatio), 1.0 / (height * pixelRatio));
        speedPass.uniforms.uSharpness.value = 0.26;
        speedPass.uniforms.uWetness.value = sharedUniforms.uWetness.value;
        speedPass.uniforms.uSunsetMix.value = sharedUniforms.uSunsetMix.value;
        speedPass.uniforms.uNightMix.value = sharedUniforms.uNightMix.value;
        composer.addPass(speedPass);

        // SMAA requires DOM Image() for embedded LUT PNGs; guard cleanly for headless Node smoke tests
        let smaaPass = null;
        if (typeof Image !== 'undefined' && typeof document !== 'undefined') {
            smaaPass = new SMAAPass();
            smaaPass.setSize(Math.round(width * pixelRatio), Math.round(height * pixelRatio));
            composer.addPass(smaaPass);
        }

        const outputPass = new OutputPass();
        composer.addPass(outputPass);

        let smoothSpeedNorm = 0.0;
        let smoothStreak = 0.0;
        let smoothLatG = 0.0;
        let postMode = 'full';
        let cinemaGradeEnabled = false;

        function applyBloomTuning(key) {
            const cinema = cinemaGradeEnabled;
            bloomPass.radius = cinema ? 0.46 : 0.32;
            if (key === 'night') {
                bloomPass.strength = cinema ? 0.34 : 0.26;
                bloomPass.threshold = cinema ? 1.24 : 1.48;
                speedPass.uniforms.uVignette.value = cinema ? 0.32 : 0.30;
            } else if (key === 'sunset') {
                bloomPass.strength = cinema ? 0.24 : 0.18;
                bloomPass.threshold = cinema ? 1.52 : 1.62;
                speedPass.uniforms.uVignette.value = cinema ? 0.28 : 0.25;
            } else if (key === 'rain') {
                bloomPass.strength = cinema ? 0.24 : 0.18;
                bloomPass.threshold = cinema ? 1.40 : 1.62;
                speedPass.uniforms.uVignette.value = cinema ? 0.30 : 0.28;
            } else {
                bloomPass.strength = cinema ? 0.22 : 0.16;
                bloomPass.threshold = cinema ? 1.44 : 1.68;
                speedPass.uniforms.uVignette.value = cinema ? 0.24 : 0.22;
            }
        }

        function setQuality(presetOrMode) {
            if (typeof presetOrMode === 'string') {
                const rawMode = presetOrMode;
                postMode = (rawMode === 'direct' || rawMode === 'lite') ? rawMode : 'full';
                bloomPass.enabled = (postMode === 'full');
                speedPass.enabled = (postMode !== 'direct');
                if (smaaPass) smaaPass.enabled = (postMode === 'full');
                return;
            }
            const cfg = presetOrMode && typeof presetOrMode === 'object' ? presetOrMode : {};
            const hasGranular = ('bloom' in cfg) || ('smaa' in cfg) || ('speedFx' in cfg) || ('cinemaGrade' in cfg);
            cinemaGradeEnabled = Boolean(cfg.cinemaGrade);
            sharedUniforms.uCinemaGrade.value = cinemaGradeEnabled ? 1.0 : 0.0;
            speedPass.uniforms.uCinemaGrade.value = sharedUniforms.uCinemaGrade.value;
            applyBloomTuning(currentWeatherKey);

            if (hasGranular) {
                const useBloom = Boolean(cfg.bloom);
                const useSmaa = Boolean(cfg.smaa);
                const useSpeed = Boolean(cfg.speedFx) || cinemaGradeEnabled;
                bloomPass.enabled = useBloom;
                speedPass.enabled = useSpeed;
                if (smaaPass) smaaPass.enabled = useSmaa;
                if (!useBloom && !useSmaa && !useSpeed) {
                    postMode = 'direct';
                } else if (!useBloom && !useSmaa) {
                    postMode = 'lite';
                } else {
                    postMode = 'full';
                }
            } else {
                const rawMode = cfg.postMode || 'full';
                postMode = (rawMode === 'direct' || rawMode === 'lite') ? rawMode : 'full';
                bloomPass.enabled = (postMode === 'full');
                speedPass.enabled = (postMode !== 'direct');
                if (smaaPass) smaaPass.enabled = (postMode === 'full');
            }
        }

        function setWeather(weatherKey) {
            const key = WEATHER_PRESETS[weatherKey] ? weatherKey : 'day';
            const preset = WEATHER_PRESETS[key];
            syncWeatherMix(key);
            applyBloomTuning(key);
            speedPass.uniforms.uWetness.value = preset ? preset.wetness : 0.0;
            speedPass.uniforms.uSunsetMix.value = sharedUniforms.uSunsetMix.value;
            speedPass.uniforms.uNightMix.value = sharedUniforms.uNightMix.value;
            speedPass.uniforms.uCinemaGrade.value = sharedUniforms.uCinemaGrade.value;
        }

        setWeather(currentWeatherKey);

        function resize(w, h) {
            const nw = Math.max(1, Math.round(w || 1280));
            const nh = Math.max(1, Math.round(h || 720));
            const pr = Math.max(0.5, renderer.getPixelRatio() || 1);
            composer.setPixelRatio(pr);
            composer.setSize(nw, nh);
            if (bloomPass && typeof bloomPass.setSize === 'function') {
                bloomPass.setSize(Math.max(1, Math.round(nw * pr * 0.5)), Math.max(1, Math.round(nh * pr * 0.5)));
            }
            if (smaaPass && typeof smaaPass.setSize === 'function') {
                smaaPass.setSize(Math.max(1, Math.round(nw * pr)), Math.max(1, Math.round(nh * pr)));
            }
            speedPass.uniforms.uAspect.value = nw / nh;
            speedPass.uniforms.uTexelSize.value.set(1.0 / (nw * pr), 1.0 / (nh * pr));
        }

        function render(dt = 0.016, telemetry = null) {
            const safeDt = clamp(dt || 0.016, 0.0, 0.05);
            const alpha = 1.0 - Math.exp(-10.0 * safeDt);

            if (telemetry) {
                const speedKmh = typeof telemetry.speedKmh === 'number' ? Math.abs(telemetry.speedKmh) : 0.0;
                const latG = typeof telemetry.latG === 'number' ? telemetry.latG : 0.0;
                const targetSpeedNorm = clamp((speedKmh - 95.0) / 225.0, 0.0, 1.0);
                const targetStreak = clamp((speedKmh - 200.0) / 130.0, 0.0, 1.0);

                smoothSpeedNorm += (targetSpeedNorm - smoothSpeedNorm) * alpha;
                smoothStreak += (targetStreak - smoothStreak) * alpha;
                smoothLatG += (latG - smoothLatG) * alpha;

                if (telemetry.weather && telemetry.weather !== currentWeatherKey) {
                    setWeather(telemetry.weather);
                }
            } else {
                smoothSpeedNorm += (0.0 - smoothSpeedNorm) * alpha;
                smoothStreak += (0.0 - smoothStreak) * alpha;
                smoothLatG += (0.0 - smoothLatG) * alpha;
            }

            if (postMode === 'direct') {
                renderer.render(scene, camera);
                return;
            }

            speedPass.uniforms.uSpeedNorm.value = smoothSpeedNorm;
            speedPass.uniforms.uStreakAmount.value = smoothStreak;
            speedPass.uniforms.uLatG.value = smoothLatG;
            speedPass.uniforms.uTime.value = sharedUniforms.uTime.value;
            speedPass.uniforms.uWetness.value = sharedUniforms.uWetness.value;
            speedPass.uniforms.uSunsetMix.value = sharedUniforms.uSunsetMix.value;
            speedPass.uniforms.uNightMix.value = sharedUniforms.uNightMix.value;
            speedPass.uniforms.uCinemaGrade.value = sharedUniforms.uCinemaGrade.value;

            composer.render(safeDt);
        }

        function dispose() {
            registeredPipelines.delete(api);
            for (const pass of composer.passes) {
                if (pass && typeof pass.dispose === 'function') pass.dispose();
            }
            composer.dispose();
        }

        const api = {
            composer,
            passes: {
                renderPass,
                bloomPass,
                speedPass,
                smaaPass,
                outputPass
            },
            uniforms: speedPass.uniforms,
            isFallback: false,
            resize,
            render,
            setWeather,
            setQuality,
            getPostMode: () => postMode,
            dispose
        };

        registeredPipelines.add(api);
        return api;
    }

    // ------------------------------------------------------------------------
    // B. AUTOMOTIVE TRI-COAT METALLIC PAINT MATERIAL (apex_car_paint_v2)
    // ------------------------------------------------------------------------
    function createAutomotivePaintMaterial({
        colorHex = 0x8f0606,
        metalness = 0.32,
        roughness = 0.125,
        clearcoat = 1.0,
        flakeNormalMap = null
    } = {}) {
        const mat = new THREE.MeshPhysicalMaterial({
            name: 'ApexCarPaint',
            color: colorHex,
            metalness,
            roughness,
            clearcoat,
            clearcoatRoughness: 0.012,
            normalMap: flakeNormalMap || null,
            normalScale: new THREE.Vector2(0.032, 0.032),
            envMapIntensity: 1.48,
            side: THREE.DoubleSide
        });

        mat.userData.uTime = sharedUniforms.uTime;
        mat.userData.uWetness = sharedUniforms.uWetness;
        mat.userData.uWindStrength = sharedUniforms.uWindStrength;
        mat.userData.uSunsetMix = sharedUniforms.uSunsetMix;
        mat.userData.uCinemaGrade = sharedUniforms.uCinemaGrade;
        mat.userData.shaderKey = 'apex_car_paint_v3';

        mat.customProgramCacheKey = () => 'apex_car_paint_v3';
        mat.onBeforeCompile = (shader) => {
            shader.uniforms.uTime = sharedUniforms.uTime;
            shader.uniforms.uWetness = sharedUniforms.uWetness;
            shader.uniforms.uWindStrength = sharedUniforms.uWindStrength;
            shader.uniforms.uSunsetMix = sharedUniforms.uSunsetMix;
            shader.uniforms.uCinemaGrade = sharedUniforms.uCinemaGrade;

            shader.vertexShader = shader.vertexShader
                .replace(
                    '#include <common>',
                    /* glsl */`#include <common>
                    varying vec3 vPaintWorldPos;
                    varying vec3 vPaintWorldNormal;
                    varying vec3 vPaintLocalPos;
                    varying vec2 vPaintUv;`
                )
                .replace(
                    '#include <project_vertex>',
                    /* glsl */`#include <project_vertex>
                    vPaintLocalPos = transformed;
                    vPaintUv = uv;
                    vec4 paintWp = vec4(transformed, 1.0);
                    #ifdef USE_INSTANCING
                        paintWp = instanceMatrix * paintWp;
                    #endif
                    paintWp = modelMatrix * paintWp;
                    vPaintWorldPos = paintWp.xyz;
                    vec3 paintWn = objectNormal;
                    #ifdef USE_INSTANCING
                        paintWn = mat3(instanceMatrix) * paintWn;
                    #endif
                    vPaintWorldNormal = normalize(mat3(modelMatrix) * paintWn);`
                );

            shader.fragmentShader = shader.fragmentShader
                .replace(
                    '#include <common>',
                    /* glsl */`#include <common>
                    uniform float uTime;
                    uniform float uWetness;
                    uniform float uWindStrength;
                    uniform float uSunsetMix;
                    uniform float uCinemaGrade;
                    varying vec3 vPaintWorldPos;
                    varying vec3 vPaintWorldNormal;
                    varying vec3 vPaintLocalPos;
                    varying vec2 vPaintUv;

                    vec2 hash22Paint(vec2 p) {
                        vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
                        p3 += dot(p3, p3.yzx + 33.33);
                        return fract((p3.xx + p3.yz) * p3.zy);
                    }

                    // Smooth gradient wave for subtle hand-rubbed liquid clearcoat depth
                    vec2 evalClearcoatPeelGrad(vec2 uv) {
                        vec2 i = floor(uv);
                        vec2 f = fract(uv);
                        vec2 u = f * f * (3.0 - 2.0 * f);
                        vec2 g00 = hash22Paint(i) - 0.5;
                        vec2 g10 = hash22Paint(i + vec2(1.0, 0.0)) - 0.5;
                        vec2 g01 = hash22Paint(i + vec2(0.0, 1.0)) - 0.5;
                        vec2 g11 = hash22Paint(i + vec2(1.0, 1.0)) - 0.5;
                        return mix(mix(g00, g10, u.x), mix(g01, g11, u.x), u.y);
                    }

                    // Procedural raindrop bead relief & speed-accelerated side-panel runoff streaks
                    vec3 evalPaintRainBeads(vec3 localPos, vec3 worldNormal, float timeSec, float windStr, out float dropMask) {
                        float upMask = smoothstep(0.25, 0.72, abs(worldNormal.y));
                        vec2 uvTop = localPos.xz * 26.0;
                        float flowRate = 0.42 + windStr * 0.85;
                        vec2 uvSide = vec2((localPos.x + localPos.z) * 18.0, localPos.y * 16.0 + timeSec * flowRate);
                        vec2 cellUv = mix(uvSide, uvTop, upMask);

                        vec2 cellId = floor(cellUv);
                        vec2 cellF = fract(cellUv) - 0.5;
                        vec2 rnd = hash22Paint(cellId) - 0.5;
                        vec2 offset = cellF - rnd * 0.48;
                        offset.y *= mix(0.68, 1.0, upMask);
                        float dist = length(offset);
                        float rad = 0.14 + 0.13 * fract(rnd.x * 17.3);

                        dropMask = smoothstep(rad, rad * 0.25, dist);
                        vec2 grad = offset / max(rad, 0.001);
                        return vec3(grad * dropMask, 1.0);
                    }`
                )
                .replace(
                    '#include <clearcoat_normal_fragment_maps>',
                    /* glsl */`#include <clearcoat_normal_fragment_maps>
                    vec3 paintViewN = normalize(normal);
                    vec3 paintViewD = normalize(vViewPosition);
                    float paintNdv = clamp(abs(dot(paintViewN, paintViewD)), 0.0, 1.0);

                    // Deep liquid-ruby automotive Fresnel flop: rich dark-crimson edges + golden-hour grazing reflection kiss
                    float flopLobe = pow(1.0 - paintNdv, 2.0) * smoothstep(0.06, 0.78, paintNdv);
                    float skyRimLobe = pow(1.0 - paintNdv, 3.8);
                    vec3 coreColor = diffuseColor.rgb * mix(0.48, 0.98, pow(paintNdv, 0.72));
                    vec3 warmPearlFlop = diffuseColor.rgb * mix(vec3(1.18, 1.06, 0.92), vec3(1.32, 1.04, 0.82), uSunsetMix);
                    vec3 rimTint = mix(vec3(0.72, 0.84, 1.0), vec3(1.0, 0.66, 0.30), clamp(uSunsetMix, 0.0, 1.0));
                    diffuseColor.rgb = mix(coreColor, warmPearlFlop, flopLobe * 0.26);
                    diffuseColor.rgb = mix(diffuseColor.rgb, mix(diffuseColor.rgb, rimTint, 0.28), skyRimLobe * (0.14 + 0.16 * uCinemaGrade));

                    // Anti-aliased 3D-projected circular micro-flakes (fwidth distance attenuation, zero salt-and-pepper shimmer)
                    vec2 flakeProj = mat2(0.84, -0.54, 0.54, 0.84) * vec2(vPaintLocalPos.x + vPaintLocalPos.z * 0.78, vPaintLocalPos.y + vPaintLocalPos.z * 0.62);
                    vec2 flakeScaled = flakeProj * 185.0;
                    float flakeAa = 1.0 - smoothstep(0.45, 1.35, length(fwidth(flakeScaled)));
                    if (flakeAa > 0.01) {
                        vec2 flakeCell = floor(flakeScaled);
                        vec2 flakeLocal = fract(flakeScaled) - 0.5;
                        vec2 flakeRnd = hash22Paint(flakeCell);
                        vec2 flakeCenter = (flakeRnd - 0.5) * 0.42;
                        float flakeDist = length(flakeLocal - flakeCenter);
                        float flakeDisk = smoothstep(0.32, 0.06, flakeDist);
                        vec2 flakeAng = hash22Paint(flakeCell + vec2(17.3, 41.9));
                        vec3 flakeDir = normalize(vec3((flakeAng.x - 0.5) * 0.55, 0.92, (flakeAng.y - 0.5) * 0.55));
                        float flakeSpec = pow(max(0.0, dot(reflect(-paintViewD, paintViewN), flakeDir)), 22.0);
                        vec3 flakeColor = mix(diffuseColor.rgb * 1.35, vec3(1.0, 0.96, 0.88), 0.30);
                        diffuseColor.rgb += flakeColor * flakeDisk * flakeSpec * flakeAa * (0.08 + 0.18 * metalnessFactor);
                    }

                    // Wet darkening & slick sheen during rain
                    diffuseColor.rgb *= mix(1.0, 0.88, clamp(uWetness, 0.0, 1.0) * 0.55);

                    #ifdef USE_CLEARCOAT
                    vec2 peelGrad = evalClearcoatPeelGrad(vPaintLocalPos.xz * 6.5 + vPaintLocalPos.xy * 4.5);
                    clearcoatNormal = normalize(clearcoatNormal + vec3(peelGrad * 0.0085, 0.0));
                    if (uWetness > 0.45) {
                        float dropMask = 0.0;
                        vec3 bead = evalPaintRainBeads(vPaintLocalPos, vPaintWorldNormal, uTime, uWindStrength, dropMask);
                        float beadAmp = clamp((uWetness - 0.45) / 0.55, 0.0, 1.0) * 0.24;
                        clearcoatNormal = normalize(clearcoatNormal + vec3(bead.x * beadAmp, bead.y * beadAmp, 0.0));
                    }
                    #endif`
                )
                .replace(
                    '#include <lights_physical_fragment>',
                    /* glsl */`#include <lights_physical_fragment>
                    #ifdef USE_CLEARCOAT
                        material.clearcoat = clamp(mix(material.clearcoat, 1.0, uWetness * 0.5), 0.0, 1.0);
                        material.clearcoatRoughness = mix(material.clearcoatRoughness, 0.016, clamp(uWetness, 0.0, 1.0) * 0.78);
                    #endif`
                );
        };

        registeredMaterials.add(mat);
        return mat;
    }

    // ------------------------------------------------------------------------
    // B2. POLARIZED IRIDESCENT WINDSHIELD GLASS MATERIAL (apex_car_glass_v1)
    // ------------------------------------------------------------------------
    function createCarGlassMaterial({
        colorHex = 0x0b1622,
        opacity = 0.34,
        roughness = 0.05,
        clearcoat = 1.0,
        side = THREE.DoubleSide
    } = {}) {
        const mat = new THREE.MeshPhysicalMaterial({
            name: 'ApexCarGlass',
            color: colorHex,
            metalness: 0.08,
            roughness,
            clearcoat,
            clearcoatRoughness: 0.02,
            ior: 1.52,
            reflectivity: 0.92,
            transmission: 0,
            transparent: true,
            opacity,
            depthWrite: false,
            envMapIntensity: 1.62,
            side
        });

        mat.userData.uTime = sharedUniforms.uTime;
        mat.userData.uWetness = sharedUniforms.uWetness;
        mat.userData.uWindStrength = sharedUniforms.uWindStrength;
        mat.userData.uSunsetMix = sharedUniforms.uSunsetMix;
        mat.userData.uNightMix = sharedUniforms.uNightMix;
        mat.userData.shaderKey = 'apex_car_glass_v1';

        mat.customProgramCacheKey = () => 'apex_car_glass_v1';
        mat.onBeforeCompile = (shader) => {
            shader.uniforms.uTime = sharedUniforms.uTime;
            shader.uniforms.uWetness = sharedUniforms.uWetness;
            shader.uniforms.uWindStrength = sharedUniforms.uWindStrength;
            shader.uniforms.uSunsetMix = sharedUniforms.uSunsetMix;
            shader.uniforms.uNightMix = sharedUniforms.uNightMix;

            shader.vertexShader = shader.vertexShader
                .replace(
                    '#include <common>',
                    /* glsl */`#include <common>
                    varying vec3 vGlassLocalPos;
                    varying vec3 vGlassWorldNormal;`
                )
                .replace(
                    '#include <project_vertex>',
                    /* glsl */`#include <project_vertex>
                    vGlassLocalPos = transformed;
                    vec3 glassWn = objectNormal;
                    #ifdef USE_INSTANCING
                        glassWn = mat3(instanceMatrix) * glassWn;
                    #endif
                    vGlassWorldNormal = normalize(mat3(modelMatrix) * glassWn);`
                );

            shader.fragmentShader = shader.fragmentShader
                .replace(
                    '#include <common>',
                    /* glsl */`#include <common>
                    uniform float uTime;
                    uniform float uWetness;
                    uniform float uWindStrength;
                    uniform float uSunsetMix;
                    uniform float uNightMix;
                    varying vec3 vGlassLocalPos;
                    varying vec3 vGlassWorldNormal;

                    vec2 hash22Glass(vec2 p) {
                        vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
                        p3 += dot(p3, p3.yzx + 33.33);
                        return fract((p3.xx + p3.yz) * p3.zy);
                    }`
                )
                .replace(
                    '#include <clearcoat_normal_fragment_maps>',
                    /* glsl */`#include <clearcoat_normal_fragment_maps>
                    float glassNdv = clamp(abs(dot(normalize(normal), normalize(vViewPosition))), 0.0, 1.0);
                    float glassFresnel = pow(1.0 - glassNdv, 3.0);

                    // Grazing cyan-indigo optical polarizer tint
                    vec3 polarCyan = vec3(0.06, 0.24, 0.36);
                    vec3 polarIndigo = vec3(0.24, 0.16, 0.48);
                    vec3 polarTint = mix(polarCyan, polarIndigo, smoothstep(0.15, 0.90, glassFresnel));
                    diffuseColor.rgb = mix(diffuseColor.rgb, polarTint, 0.32 + glassFresnel * 0.56);
                    diffuseColor.a = clamp(diffuseColor.a * mix(0.76, 1.48, glassFresnel), 0.18, 0.84);

                    #ifdef USE_CLEARCOAT
                    if (uWetness > 0.03) {
                        vec2 dropUv = vec2(vGlassLocalPos.x * 28.0, vGlassLocalPos.z * 22.0 + vGlassLocalPos.y * 16.0 - uTime * (0.65 + uWindStrength * 0.90));
                        vec2 dId = floor(dropUv);
                        vec2 dF = fract(dropUv) - 0.5;
                        vec2 dRnd = hash22Glass(dId) - 0.5;
                        vec2 dOff = dF - dRnd * 0.48;
                        float dRad = 0.11 + 0.10 * fract(dRnd.x * 19.7);
                        float dMask = smoothstep(dRad, dRad * 0.22, length(dOff));
                        vec2 dGrad = dOff / max(dRad, 0.001);
                        float wetAmp = clamp(uWetness, 0.0, 1.0) * 0.32;
                        clearcoatNormal = normalize(clearcoatNormal + vec3(dGrad * dMask * wetAmp, 0.0));
                    }
                    #endif`
                )
                .replace(
                    '#include <opaque_fragment>',
                    /* glsl */`vec3 glassSky = mix(vec3(0.55, 0.78, 1.0), vec3(1.0, 0.62, 0.36), clamp(uSunsetMix, 0.0, 1.0));
                    glassSky = mix(glassSky, vec3(0.14, 0.20, 0.34), clamp(uNightMix, 0.0, 1.0));
                    float skyLift = pow(1.0 - clamp(abs(dot(normalize(normal), normalize(vViewPosition))), 0.0, 1.0), 3.4);
                    float upLift = smoothstep(-0.2, 0.85, vGlassWorldNormal.y);
                    outgoingLight += glassSky * skyLift * (0.14 + 0.16 * upLift);
                    #include <opaque_fragment>`
                );
        };

        registeredMaterials.add(mat);
        return mat;
    }

    // ------------------------------------------------------------------------
    // B3. VULCANIZED TREAD & SIDEWALL TIRE RUBBER MATERIAL (apex_tire_rubber_v1)
    // ------------------------------------------------------------------------
    function createTireRubberMaterial({
        colorHex = 0x141519,
        roughness = 0.85,
        metalness = 0.04,
        map = null,
        normalMap = null,
        roughnessMap = null
    } = {}) {
        const mat = new THREE.MeshStandardMaterial({
            name: 'ApexTireRubber',
            color: colorHex,
            map,
            normalMap,
            roughnessMap,
            roughness,
            metalness,
            envMapIntensity: 0.95
        });

        mat.userData.uWetness = sharedUniforms.uWetness;
        mat.userData.shaderKey = 'apex_tire_rubber_v1';

        mat.customProgramCacheKey = () => 'apex_tire_rubber_v1';
        mat.onBeforeCompile = (shader) => {
            shader.uniforms.uWetness = sharedUniforms.uWetness;

            shader.vertexShader = shader.vertexShader
                .replace(
                    '#include <common>',
                    /* glsl */`#include <common>
                    varying vec3 vTireLocalPos;
                    varying vec3 vTireLocalNormal;`
                )
                .replace(
                    '#include <project_vertex>',
                    /* glsl */`#include <project_vertex>
                    vTireLocalPos = transformed;
                    vTireLocalNormal = normalize(objectNormal);`
                );

            shader.fragmentShader = shader.fragmentShader
                .replace(
                    '#include <common>',
                    /* glsl */`#include <common>
                    uniform float uWetness;
                    varying vec3 vTireLocalPos;
                    varying vec3 vTireLocalNormal;

                    float hashTire(vec2 p) {
                        vec3 p3 = fract(vec3(p.xyx) * 0.1031);
                        p3 += dot(p3, p3.yzx + 33.33);
                        return fract((p3.x + p3.y) * p3.z);
                    }

                    float noiseTire(vec2 p) {
                        vec2 i = floor(p);
                        vec2 f = fract(p);
                        vec2 u = f * f * (3.0 - 2.0 * f);
                        return mix(
                            mix(hashTire(i), hashTire(i + vec2(1.0, 0.0)), u.x),
                            mix(hashTire(i + vec2(0.0, 1.0)), hashTire(i + vec2(1.0, 1.0)), u.x),
                            u.y
                        );
                    }`
                )
                .replace(
                    '#include <color_fragment>',
                    /* glsl */`#include <color_fragment>
                    // Trig-free vulcanized micro-grain rubber texture with fwidth anti-aliasing
                    vec2 tireCoord = vTireLocalPos.yz * 190.0 + vTireLocalPos.xz * 75.0;
                    float tireAa = 1.0 - smoothstep(0.55, 1.45, length(fwidth(tireCoord)));
                    float microGrain = mix(0.5, noiseTire(tireCoord), tireAa);
                    float sidewallMask = smoothstep(0.35, 0.78, abs(vTireLocalNormal.x));
                    float radDist = length(vTireLocalPos.yz);
                    float sidewallRib = 1.0 - abs(fract(radDist * 22.0) * 2.0 - 1.0);
                    float satinRing = sidewallMask * smoothstep(0.35, 0.85, sidewallRib);

                    diffuseColor.rgb *= mix(0.90, 1.08, microGrain);
                    diffuseColor.rgb *= mix(1.0, 0.88, sidewallMask * 0.35);
                    diffuseColor.rgb *= mix(1.0, 1.12, satinRing * 0.45);
                    diffuseColor.rgb *= mix(1.0, 0.72, clamp(uWetness, 0.0, 1.0) * 0.75);`
                )
                .replace(
                    '#include <roughnessmap_fragment>',
                    /* glsl */`#include <roughnessmap_fragment>
                    vec2 tireCoordR = vTireLocalPos.yz * 190.0 + vTireLocalPos.xz * 75.0;
                    float tireAaR = 1.0 - smoothstep(0.55, 1.45, length(fwidth(tireCoordR)));
                    float grainR = mix(0.5, noiseTire(tireCoordR), tireAaR);
                    float sidewallR = smoothstep(0.35, 0.78, abs(vTireLocalNormal.x));
                    roughnessFactor = clamp(roughnessFactor + (grainR - 0.5) * 0.12, 0.25, 0.96);
                    roughnessFactor = mix(roughnessFactor, 0.52, sidewallR * 0.58);
                    float wetTire = clamp(uWetness, 0.0, 1.0);
                    if (wetTire > 0.02) {
                        roughnessFactor = mix(roughnessFactor, 0.28, wetTire * 0.75);
                    }`
                );
        };

        registeredMaterials.add(mat);
        return mat;
    }

    // ------------------------------------------------------------------------
    // C. WET ASPHALT & DYNAMIC PUDDLE RIPPLE MATERIAL
    // ------------------------------------------------------------------------
    function createWetAsphaltMaterial({
        map = null,
        normalMap = null,
        roughnessMap = null,
        puddleMap = null
    } = {}) {
        const mat = new THREE.MeshStandardMaterial({
            name: 'ApexWetAsphalt',
            color: 0xffffff,
            map,
            normalMap,
            normalScale: new THREE.Vector2(0.85, 0.85),
            roughnessMap,
            roughness: 0.86,
            metalness: 0.06,
            envMapIntensity: 1.05
        });

        const puddleUniform = { value: puddleMap || null };
        mat.userData.uTime = sharedUniforms.uTime;
        mat.userData.uWetness = sharedUniforms.uWetness;
        mat.userData.uSunsetMix = sharedUniforms.uSunsetMix;
        mat.userData.uNightMix = sharedUniforms.uNightMix;
        mat.userData.uPuddleMap = puddleUniform;
        mat.userData.shaderKey = 'apex_wet_asphalt_v3';

        mat.customProgramCacheKey = () => (puddleMap ? 'apex_wet_asphalt_tex_v3' : 'apex_wet_asphalt_proc_v3');
        mat.onBeforeCompile = (shader) => {
            shader.uniforms.uTime = sharedUniforms.uTime;
            shader.uniforms.uWetness = sharedUniforms.uWetness;
            shader.uniforms.uSunsetMix = sharedUniforms.uSunsetMix;
            shader.uniforms.uNightMix = sharedUniforms.uNightMix;
            shader.uniforms.uPuddleMap = puddleUniform;
            shader.uniforms.uHasPuddleMap = { value: puddleMap ? 1.0 : 0.0 };

            shader.vertexShader = shader.vertexShader
                .replace(
                    '#include <common>',
                    /* glsl */`#include <common>
                    varying vec3 vAsphaltWorldPos;
                    varying vec2 vAsphaltUv;`
                )
                .replace(
                    '#include <project_vertex>',
                    /* glsl */`#include <project_vertex>
                    vAsphaltUv = uv;
                    vec4 asphaltWp = vec4(transformed, 1.0);
                    #ifdef USE_INSTANCING
                        asphaltWp = instanceMatrix * asphaltWp;
                    #endif
                    asphaltWp = modelMatrix * asphaltWp;
                    vAsphaltWorldPos = asphaltWp.xyz;`
                );

            shader.fragmentShader = shader.fragmentShader
                .replace(
                    '#include <common>',
                    /* glsl */`#include <common>
                    uniform float uTime;
                    uniform float uWetness;
                    uniform float uSunsetMix;
                    uniform float uNightMix;
                    uniform float uHasPuddleMap;
                    uniform sampler2D uPuddleMap;
                    varying vec3 vAsphaltWorldPos;
                    varying vec2 vAsphaltUv;

                    float hashAsphalt(vec2 p) {
                        vec3 p3 = fract(vec3(p.xyx) * 0.1031);
                        p3 += dot(p3, p3.yzx + 33.33);
                        return fract((p3.x + p3.y) * p3.z);
                    }

                    float noiseAsphalt(vec2 p) {
                        vec2 i = floor(p);
                        vec2 f = fract(p);
                        f = f * f * (3.0 - 2.0 * f);
                        float a = hashAsphalt(i);
                        float b = hashAsphalt(i + vec2(1.0, 0.0));
                        float c = hashAsphalt(i + vec2(0.0, 1.0));
                        float d = hashAsphalt(i + vec2(1.0, 1.0));
                        return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
                    }

                    float fbmAsphalt(vec2 p) {
                        float v = 0.0;
                        float a = 0.5;
                        mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
                        for (int i = 0; i < 2; i++) {
                            v += a * noiseAsphalt(p);
                            p = rot * p * 2.07 + vec2(17.3, 9.1);
                            a *= 0.5;
                        }
                        return v;
                    }

                    float evalPuddleMask(vec3 worldPos) {
                        vec2 pUv = worldPos.xz * 0.032;
                        float maskVal;
                        if (uHasPuddleMap > 0.5) {
                            maskVal = texture2D(uPuddleMap, pUv).r;
                            // Layer low-frequency variation so puddles break organically over long straights
                            maskVal = mix(maskVal, noiseAsphalt(worldPos.xz * 0.085), 0.28);
                        } else {
                            maskVal = 0.65 * noiseAsphalt(pUv * 2.2) + 0.35 * noiseAsphalt(pUv * 5.1);
                        }
                        return maskVal;
                    }

                    vec2 evalRainRippleGrad(vec2 worldXZ, float timeSec) {
                        vec2 grad = vec2(0.0);
                        // Dual-scale splash ripples (macro raindrop ring + capillary secondary ring)
                        for (int k = 0; k < 2; k++) {
                            float fk = float(k);
                            vec2 grid = worldXZ * (2.3 + fk * 3.1);
                            vec2 cell = floor(grid);
                            vec2 fracUv = fract(grid) - 0.5;
                            float seed = hashAsphalt(cell + fk * 37.0);
                            float phase = fract(timeSec * (1.12 + seed * 0.52 + fk * 0.25) + seed * 6.28);
                            vec2 center = vec2(hashAsphalt(cell + 13.7), hashAsphalt(cell + 71.3)) - 0.5;
                            vec2 d = fracUv - center * 0.44;
                            float r = length(d);
                            float waveR = phase * 0.46;
                            float ring = exp(-abs(r - waveR) * (24.0 + fk * 8.0)) * (1.0 - phase);
                            float ripple = sin((r - waveR) * (58.0 + fk * 28.0)) * ring;
                            grad += (d / max(r, 0.001)) * ripple * (1.0 - fk * 0.35);
                        }
                        return grad;
                    }`
                )
                .replace(
                    '#include <color_fragment>',
                    /* glsl */`#include <color_fragment>
                    // World-space multi-scale aggregate breakup + rubber wear eliminates square tiling in Chase view
                    vec2 rotXZ = mat2(0.80, -0.60, 0.60, 0.80) * vAsphaltWorldPos.xz;
                    float macroPatch = fbmAsphalt(vAsphaltWorldPos.xz * 0.036);
                    float microWear = noiseAsphalt(rotXZ * 0.34);
                    float fineAggregate = noiseAsphalt(rotXZ * 2.75);

                    // Crisp tire-rubber racing-line & braking-zone groove contrast along road width
                    float trackCross = clamp(vAsphaltUv.x / 3.5, 0.0, 1.0);
                    float grooveL = exp(-pow((trackCross - 0.36) / 0.115, 2.0));
                    float grooveR = exp(-pow((trackCross - 0.64) / 0.115, 2.0));
                    float grooveMask = grooveL + grooveR;
                    float brakeZonePatch = smoothstep(0.42, 0.78, noiseAsphalt(vAsphaltWorldPos.xz * 0.024 + vec2(4.2, -1.7)));
                    float rubberDarken = grooveMask * (0.09 + 0.14 * brakeZonePatch);

                    // Soften repetitive texture grid contrast gently while injecting rich organic aggregate
                    float avgLum = dot(diffuseColor.rgb, vec3(0.3333));
                    diffuseColor.rgb = mix(vec3(avgLum), diffuseColor.rgb, 0.72);
                    diffuseColor.rgb *= (0.85 + 0.25 * macroPatch) * (0.90 + 0.19 * microWear) * (0.94 + 0.12 * fineAggregate);
                    diffuseColor.rgb *= (1.0 - rubberDarken);

                    float wetnessClamped = clamp(uWetness, 0.0, 1.0);
                    if (wetnessClamped > 0.03) {
                        float rawPuddle = evalPuddleMask(vAsphaltWorldPos);
                        float puddleThreshold = mix(0.95, 0.38, wetnessClamped);
                        float puddleFactor = smoothstep(puddleThreshold, puddleThreshold + 0.13, rawPuddle) * smoothstep(0.10, 0.35, wetnessClamped);
                        // Sharpened damp porous shoreline transition ring around puddle boundaries
                        float shoreRing = smoothstep(0.02, 0.26, puddleFactor) * (1.0 - smoothstep(0.32, 0.88, puddleFactor));

                        // Darken porous wet aggregate and enrich specular contrast in standing puddles
                        float dampFactor = smoothstep(0.03, 0.65, wetnessClamped);
                        diffuseColor.rgb *= mix(1.0, 0.42, dampFactor);
                        diffuseColor.rgb *= mix(1.0, 0.64, puddleFactor);
                        diffuseColor.rgb *= (1.0 - shoreRing * 0.22);
                    }`
                )
                .replace(
                    '#include <roughnessmap_fragment>',
                    /* glsl */`#include <roughnessmap_fragment>
                    vec2 rotXZR = mat2(0.80, -0.60, 0.60, 0.80) * vAsphaltWorldPos.xz;
                    float patchRough = noiseAsphalt(rotXZR * 0.09);
                    float fineGrainRough = (noiseAsphalt(rotXZR * 18.0) - 0.5) * 0.08;
                    float trackCrossR = clamp(vAsphaltUv.x / 3.5, 0.0, 1.0);
                    float rubberPolished = (exp(-pow((trackCrossR - 0.36) / 0.115, 2.0)) + exp(-pow((trackCrossR - 0.64) / 0.115, 2.0))) * 0.05;
                    roughnessFactor = clamp(roughnessFactor * (0.90 + 0.20 * patchRough) + fineGrainRough - rubberPolished, 0.18, 0.98);

                    float wClampedR = clamp(uWetness, 0.0, 1.0);
                    if (wClampedR > 0.03) {
                        float pRawR = evalPuddleMask(vAsphaltWorldPos);
                        float pThreshR = mix(0.95, 0.38, wClampedR);
                        float pFactorR = smoothstep(pThreshR, pThreshR + 0.13, pRawR) * smoothstep(0.10, 0.35, wClampedR);
                        float shoreRingR = smoothstep(0.02, 0.26, pFactorR) * (1.0 - smoothstep(0.32, 0.88, pFactorR));
                        float dampRough = mix(roughnessFactor, min(roughnessFactor, 0.29), smoothstep(0.05, 0.70, wClampedR));
                        dampRough = mix(dampRough, 0.18, shoreRingR * 0.65);
                        // Mirror-like smooth standing puddles (roughness ~ 0.04)
                        roughnessFactor = mix(dampRough, 0.04, pFactorR);
                    }`
                )
                .replace(
                    '#include <normal_fragment_maps>',
                    /* glsl */`#include <normal_fragment_maps>
                    float wClampedN = clamp(uWetness, 0.0, 1.0);
                    if (wClampedN > 0.03) {
                        // Grazing Fresnel water film sheen smoothing across wet tarmac
                        float roadNdv = clamp(abs(dot(normalize(normal), normalize(vViewPosition))), 0.0, 1.0);
                        float waterFilmFresnel = pow(1.0 - roadNdv, 3.6);
                        roughnessFactor = mix(roughnessFactor, min(roughnessFactor, 0.08), waterFilmFresnel * wClampedN * 0.62);

                        if (wClampedN > 0.10) {
                            float pRawN = evalPuddleMask(vAsphaltWorldPos);
                            float pThreshN = mix(0.95, 0.38, wClampedN);
                            float pFactorN = smoothstep(pThreshN, pThreshN + 0.13, pRawN) * smoothstep(0.10, 0.35, wClampedN);
                            if (pFactorN > 0.02) {
                                // Flatten rough aggregate grain inside damp sheen & only add raindrop ripples during active rain (> 0.45)
                                vec3 flatN = mix(normal, nonPerturbedNormal, pFactorN * 0.92);
                                float rainRipMask = smoothstep(0.45, 0.75, wClampedN);
                                vec2 rippleG = evalRainRippleGrad(vAsphaltWorldPos.xz, uTime) * pFactorN * rainRipMask * 0.16;
                                vec3 viewRipple = (viewMatrix * vec4(rippleG.x, 0.0, rippleG.y, 0.0)).xyz;
                                normal = normalize(flatN + viewRipple);
                            }
                        }
                    }`
                );
        };

        registeredMaterials.add(mat);
        return mat;
    }

    // ------------------------------------------------------------------------
    // C2. WORLD-SPACE FBM TUSCAN BIOME TERRAIN MATERIAL
    // ------------------------------------------------------------------------
    function createTerrainMaterial({
        map = null,
        normalMap = null,
        roughnessMap = null
    } = {}) {
        const mat = new THREE.MeshStandardMaterial({
            name: 'ApexTuscanTerrain',
            color: 0xffffff,
            vertexColors: true,
            map,
            normalMap,
            normalScale: new THREE.Vector2(0.85, 0.85),
            roughnessMap,
            roughness: 0.90,
            metalness: 0.01
        });

        mat.userData.uTime = sharedUniforms.uTime;
        mat.userData.uWetness = sharedUniforms.uWetness;
        mat.userData.shaderKey = 'apex_terrain_biome_v2';
        mat.customProgramCacheKey = () => (map ? 'apex_terrain_biome_tex_v2' : 'apex_terrain_biome_proc_v2');

        mat.onBeforeCompile = (shader) => {
            shader.uniforms.uTime = sharedUniforms.uTime;
            shader.uniforms.uWetness = sharedUniforms.uWetness;

            shader.vertexShader = shader.vertexShader
                .replace(
                    '#include <common>',
                    /* glsl */`#include <common>
                    varying vec3 vTerrWorldPos;
                    varying vec3 vTerrWorldNormal;`
                )
                .replace(
                    '#include <project_vertex>',
                    /* glsl */`#include <project_vertex>
                    vec4 terrWp = vec4(transformed, 1.0);
                    #ifdef USE_INSTANCING
                        terrWp = instanceMatrix * terrWp;
                    #endif
                    terrWp = modelMatrix * terrWp;
                    vTerrWorldPos = terrWp.xyz;
                    vec3 terrWn = objectNormal;
                    #ifdef USE_INSTANCING
                        terrWn = mat3(instanceMatrix) * terrWn;
                    #endif
                    vTerrWorldNormal = normalize(mat3(modelMatrix) * terrWn);`
                );

            shader.fragmentShader = shader.fragmentShader
                .replace(
                    '#include <common>',
                    /* glsl */`#include <common>
                    uniform float uTime;
                    uniform float uWetness;
                    varying vec3 vTerrWorldPos;
                    varying vec3 vTerrWorldNormal;

                    float hashTerr(vec2 p) {
                        vec3 p3 = fract(vec3(p.xyx) * 0.1031);
                        p3 += dot(p3, p3.yzx + 33.33);
                        return fract((p3.x + p3.y) * p3.z);
                    }

                    float noiseTerr(vec2 p) {
                        vec2 i = floor(p);
                        vec2 f = fract(p);
                        f = f * f * (3.0 - 2.0 * f);
                        float a = hashTerr(i);
                        float b = hashTerr(i + vec2(1.0, 0.0));
                        float c = hashTerr(i + vec2(0.0, 1.0));
                        float d = hashTerr(i + vec2(1.0, 1.0));
                        return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
                    }

                    float fbmTerr(vec2 p) {
                        float v = 0.0;
                        float a = 0.5;
                        mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
                        for (int i = 0; i < 2; i++) {
                            v += a * noiseTerr(p);
                            p = rot * p * 2.03 + vec2(23.1, 11.7);
                            a *= 0.5;
                        }
                        return v;
                    }

                    // 1-tap trig-free analytical noise gradient for crisp grass blade micro-relief
                    vec2 evalTerrBladeGrad(vec2 p) {
                        vec2 i = floor(p);
                        vec2 f = fract(p);
                        vec2 u = f * f * (3.0 - 2.0 * f);
                        vec2 du = 6.0 * f * (1.0 - f);
                        float a = hashTerr(i);
                        float b = hashTerr(i + vec2(1.0, 0.0));
                        float c = hashTerr(i + vec2(0.0, 1.0));
                        float d = hashTerr(i + vec2(1.0, 1.0));
                        float k1 = b - a;
                        float k2 = c - a;
                        float k3 = a - b - c + d;
                        return vec2(du.x * (k1 + k3 * u.y), du.y * (k2 + k3 * u.x));
                    }`
                )
                .replace(
                    '#include <color_fragment>',
                    /* glsl */`#include <color_fragment>
                    // Multi-scale world-space FBM eliminates repeating grass squares across wide Tuscan vistas
                    vec2 worldXZ = vTerrWorldPos.xz;
                    float macroBiome = fbmTerr(worldXZ * 0.016);
                    float midDetail = noiseTerr(worldXZ * 0.085);
                    float fineGrain = noiseTerr(worldXZ * 0.52);

                    // Enriched emerald clover & sunlit ochre palette contrast
                    vec3 deepEmerald = vec3(0.54, 0.98, 0.52);
                    vec3 emeraldClover = vec3(0.74, 1.24, 0.66);
                    vec3 sunlitOchre = vec3(1.34, 1.05, 0.58);
                    vec3 soilPatch = vec3(0.88, 0.72, 0.50);

                    float cloverRich = smoothstep(0.22, 0.72, midDetail);
                    vec3 cloverTone = mix(deepEmerald, emeraldClover, cloverRich);
                    float ochreMix = smoothstep(0.40, 0.76, macroBiome);
                    float soilMix = smoothstep(0.64, 0.90, midDetail) * 0.45;
                    vec3 meadowTint = mix(cloverTone, sunlitOchre, ochreMix);
                    meadowTint = mix(meadowTint, soilPatch, soilMix);

                    // De-emphasize repeating UV tile pattern gently and blend multi-scale biome richness
                    float baseLuma = dot(diffuseColor.rgb, vec3(0.3333));
                    vec3 detiledBase = mix(vec3(baseLuma), diffuseColor.rgb, 0.72);
                    diffuseColor.rgb = detiledBase * meadowTint * (0.85 + 0.30 * fineGrain);

                    // Limestone/granite rocky slope exposure on steeper hillside embankments
                    float slope = 1.0 - clamp(abs(vTerrWorldNormal.y), 0.0, 1.0);
                    float rockMask = smoothstep(0.055, 0.26, slope) * smoothstep(2.5, 16.0, vTerrWorldPos.y + midDetail * 5.0);
                    vec3 limestoneRock = vec3(0.28, 0.27, 0.24) * (0.82 + 0.36 * fineGrain);
                    diffuseColor.rgb = mix(diffuseColor.rgb, limestoneRock, rockMask * 0.85);

                    // Gentle drifting macro cloud shadows sweeping across valley & hillsides
                    float cloudNoise = noiseTerr(worldXZ * 0.0055 + vec2(uTime * 0.012, uTime * 0.007));
                    float cloudShadow = 0.83 + 0.17 * smoothstep(0.34, 0.66, cloudNoise);
                    diffuseColor.rgb *= cloudShadow;

                    // Rain wetness: rich dark turf & saturated damp soil
                    float wetT = clamp(uWetness, 0.0, 1.0);
                    diffuseColor.rgb *= mix(1.0, 0.56, wetT * 0.85);`
                )
                .replace(
                    '#include <roughnessmap_fragment>',
                    /* glsl */`#include <roughnessmap_fragment>
                    float wetTR = clamp(uWetness, 0.0, 1.0);
                    if (wetTR > 0.02) {
                        float mudDamp = smoothstep(0.45, 0.75, noiseTerr(vTerrWorldPos.xz * 0.085));
                        float targetWetRough = mix(0.54, 0.26, mudDamp);
                        roughnessFactor = mix(roughnessFactor, targetWetRough, wetTR * 0.78);
                    }`
                )
                .replace(
                    '#include <normal_fragment_maps>',
                    /* glsl */`#include <normal_fragment_maps>
                    vec2 bladeUv = vTerrWorldPos.xz * 3.8;
                    float bladeAa = 1.0 - smoothstep(0.45, 1.40, length(fwidth(bladeUv)));
                    if (bladeAa > 0.02) {
                        float slopeN = 1.0 - clamp(abs(vTerrWorldNormal.y), 0.0, 1.0);
                        float grassArea = 1.0 - smoothstep(0.08, 0.26, slopeN);
                        vec2 bGrad = evalTerrBladeGrad(bladeUv) * bladeAa * grassArea * 0.16;
                        vec3 viewBlade = (viewMatrix * vec4(bGrad.x, 0.0, bGrad.y, 0.0)).xyz;
                        normal = normalize(normal + viewBlade);
                    }`
                );
        };

        registeredMaterials.add(mat);
        return mat;
    }

    // ------------------------------------------------------------------------
    // D. AEROSPACE 2x2 TWILL CARBON FIBER MATERIAL (WITH NON-UV FALLBACK)
    // ------------------------------------------------------------------------
    function createCarbonFiberMaterial({
        map = null,
        normalMap = null,
        roughnessMap = null,
        roughness = 0.60,
        envMapIntensity = 0.16
    } = {}) {
        const clampedRoughness = Math.max(typeof roughness === 'number' && Number.isFinite(roughness) ? roughness : 0.60, 0.60);
        const clampedEnv = Math.min(typeof envMapIntensity === 'number' && Number.isFinite(envMapIntensity) ? envMapIntensity : 0.16, 0.16);
        const mat = new THREE.MeshPhysicalMaterial({
            name: 'ApexCarbonFiber',
            color: 0xffffff,
            map,
            normalMap: null,
            normalScale: new THREE.Vector2(0.0, 0.0),
            roughnessMap: null,
            roughness: clampedRoughness,
            metalness: 0.02,
            specularIntensity: 0.05,
            clearcoat: 0.0,
            clearcoatRoughness: 1.0,
            envMapIntensity: clampedEnv,
            side: THREE.DoubleSide
        });

        mat.userData.uWetness = sharedUniforms.uWetness;
        mat.userData.shaderKey = 'apex_carbon_fiber_v6';
        mat.customProgramCacheKey = () => (map ? 'apex_carbon_fiber_tex_v6' : 'apex_carbon_fiber_proc_v6');

        mat.onBeforeCompile = (shader) => {
            shader.uniforms.uWetness = sharedUniforms.uWetness;

            shader.vertexShader = shader.vertexShader
                .replace(
                    '#include <common>',
                    /* glsl */`#include <common>
                    varying vec3 vCarbonLocalPos;
                    varying vec2 vCarbonUv;`
                )
                .replace(
                    '#include <project_vertex>',
                    /* glsl */`#include <project_vertex>
                    vCarbonLocalPos = transformed;
                    vCarbonUv = uv;`
                );

            shader.fragmentShader = shader.fragmentShader
                .replace(
                    '#include <common>',
                    /* glsl */`#include <common>
                    uniform float uWetness;
                    varying vec3 vCarbonLocalPos;
                    varying vec2 vCarbonUv;

                    // Smooth, aliasing-free 2x2 twill weave with fwidth distance attenuation
                    float evalTwillWeaveSmooth(vec2 p) {
                        vec2 g = p * 84.0;
                        float aaFade = 1.0 - smoothstep(0.18, 0.82, length(fwidth(g)));
                        float diagA = 0.5 + 0.5 * sin((g.x + g.y) * 1.570796);
                        float diagB = 0.5 + 0.5 * sin((g.x - g.y) * 1.570796);
                        float weave = mix(diagB, diagA, 0.5 + 0.42 * sin(g.x * 1.570796));
                        return mix(0.935, 0.85 + 0.17 * weave, aaFade);
                    }`
                )
                .replace(
                    '#include <color_fragment>',
                    /* glsl */`#include <color_fragment>
                    // Nyquist-safe dark satin motorsport charcoal carbon (zero confetti aliasing under CAS)
                    vec3 satinCharcoal = vec3(0.018, 0.020, 0.024);
                    float rawUvSpread = length(fwidth(vCarbonUv));
                    float uvSpread3x = length(fwidth(vCarbonUv * 3.0));
                    float texAa = 1.0 - smoothstep(0.002, 0.012, uvSpread3x);
                    float useProc = step(rawUvSpread, 1e-5);
                    #ifndef USE_MAP
                        useProc = 1.0;
                    #endif
                    if (useProc > 0.5) {
                        vec2 procUv = rawUvSpread > 1e-5
                            ? vCarbonUv * 0.45
                            : (vCarbonLocalPos.xz + vec2(vCarbonLocalPos.y * 0.7, -vCarbonLocalPos.y * 0.7));
                        float weave = evalTwillWeaveSmooth(procUv);
                        float weaveTone = mix(0.86, 1.16, (weave - 0.85) / 0.17);
                        diffuseColor.rgb = mix(satinCharcoal, satinCharcoal * weaveTone, 0.45 * texAa);
                    } else {
                        vec3 sampledCarbon = clamp(diffuseColor.rgb, vec3(0.012), vec3(0.028));
                        diffuseColor.rgb = mix(satinCharcoal, sampledCarbon, 0.35 * texAa);
                    }
                    diffuseColor.rgb = clamp(diffuseColor.rgb, vec3(0.012), vec3(0.028));`
                )
                .replace(
                    '#include <roughnessmap_fragment>',
                    /* glsl */`#include <roughnessmap_fragment>
                    float uvSpreadR = length(fwidth(vCarbonUv));
                    float useProcR = step(uvSpreadR, 1e-5);
                    #ifndef USE_MAP
                        useProcR = 1.0;
                    #endif
                    if (useProcR > 0.5) {
                        vec2 procUvR = uvSpreadR > 1e-5
                            ? vCarbonUv * 0.45
                            : (vCarbonLocalPos.xz + vec2(vCarbonLocalPos.y * 0.7, -vCarbonLocalPos.y * 0.7));
                        float weaveR = evalTwillWeaveSmooth(procUvR);
                        roughnessFactor = mix(0.66, 0.56, (weaveR - 0.85) / 0.17);
                    }
                    roughnessFactor = clamp(roughnessFactor, 0.56, 0.84);`
                )
                .replace(
                    '#include <normal_fragment_maps>',
                    /* glsl */`#include <normal_fragment_maps>
                    normal = normalize(nonPerturbedNormal);`
                )
                .replace(
                    '#include <lights_physical_fragment>',
                    /* glsl */`// Subtle satin charcoal carbon shading (zero HDR normal-map / Nyquist confetti)
                    float cfNdv = clamp(abs(dot(normalize(normal), normalize(vViewPosition))), 0.0, 1.0);
                    diffuseColor.rgb *= mix(0.92, 1.04, cfNdv);
                    #include <lights_physical_fragment>
                    material.roughness = clamp(material.roughness, 0.58, 0.88);
                    #ifdef USE_CLEARCOAT
                        material.clearcoat = 0.0;
                        material.clearcoatRoughness = 1.0;
                    #endif`
                );
        };

        registeredMaterials.add(mat);
        return mat;
    }

    // ------------------------------------------------------------------------
    // E. CARBON-CERAMIC BRAKE ROTOR BLACKBODY THERMAL GLOW MATERIAL
    // ------------------------------------------------------------------------
    function createBrakeRotorMaterial({
        map = null,
        normalMap = null,
        roughnessMap = null
    } = {}) {
        const mat = new THREE.MeshStandardMaterial({
            name: 'ApexBrakeRotor',
            color: 0xd4d8de,
            map,
            normalMap,
            normalScale: new THREE.Vector2(0.6, 0.6),
            roughnessMap,
            roughness: 0.32,
            metalness: 0.90,
            emissive: 0x000000,
            emissiveIntensity: 1.0
        });

        const uBrakeTemp = { value: 0.0 };
        mat.userData.uBrakeTemp = uBrakeTemp;
        mat.userData.uTime = sharedUniforms.uTime;
        mat.userData.shaderKey = 'apex_brake_rotor_v1';

        mat.customProgramCacheKey = () => 'apex_brake_rotor_v1';
        mat.onBeforeCompile = (shader) => {
            shader.uniforms.uBrakeTemp = uBrakeTemp;
            shader.uniforms.uTime = sharedUniforms.uTime;

            shader.vertexShader = shader.vertexShader
                .replace(
                    '#include <common>',
                    /* glsl */`#include <common>
                    varying vec3 vRotorLocalPos;
                    varying vec2 vRotorUv;`
                )
                .replace(
                    '#include <project_vertex>',
                    /* glsl */`#include <project_vertex>
                    vRotorLocalPos = position;
                    vRotorUv = uv;`
                );

            shader.fragmentShader = shader.fragmentShader
                .replace(
                    '#include <common>',
                    /* glsl */`#include <common>
                    uniform float uBrakeTemp;
                    uniform float uTime;
                    varying vec3 vRotorLocalPos;
                    varying vec2 vRotorUv;

                    float evalRotorRNorm(vec3 localPos, vec2 rUv, out vec2 radialTexUv) {
                        float rLocal = length(localPos.yz);
                        float uvSpan = length(fwidth(rUv));
                        if (rLocal > 0.035 && uvSpan < 1e-4) {
                            // apex_gt_master.glb rotors have degenerate UVs and centered YZ plane (R ~ 0.203..0.216m)
                            radialTexUv = (localPos.yz / 0.445) + 0.5;
                            return clamp(rLocal / 0.216, 0.0, 1.0);
                        }
                        if (rLocal > 0.035 && abs(localPos.x) < 0.04) {
                            radialTexUv = (localPos.yz / 0.445) + 0.5;
                            return clamp(rLocal / 0.216, 0.0, 1.0);
                        }
                        radialTexUv = rUv;
                        return clamp(length(rUv - vec2(0.5)) * 2.0, 0.0, 1.0);
                    }`
                )
                .replace(
                    '#include <map_fragment>',
                    /* glsl */`#include <map_fragment>
                    #ifdef USE_MAP
                        vec2 rTexUvM;
                        float rNormM = evalRotorRNorm(vRotorLocalPos, vRotorUv, rTexUvM);
                        vec4 rotorTexSample = texture2D(map, rTexUvM);
                        // Ensure cross-drilled disc texture renders even when mesh UVs are constant (0,1)
                        float uvDegenerate = step(length(fwidth(vRotorUv)), 1e-4);
                        diffuseColor.rgb = mix(diffuseColor.rgb, diffuse * rotorTexSample.rgb, uvDegenerate);
                    #endif`
                )
                .replace(
                    '#include <emissivemap_fragment>',
                    /* glsl */`#include <emissivemap_fragment>
                    vec2 rTexUvE;
                    float rNorm = evalRotorRNorm(vRotorLocalPos, vRotorUv, rTexUvE);
                    float temp = clamp(uBrakeTemp, 0.0, 1.0);

                    // Outer swept friction track (inner hat r < 0.48 stays cool metallic)
                    float frictionBand = smoothstep(0.47, 0.59, rNorm) * (1.0 - smoothstep(0.93, 1.0, rNorm));
                    float groove = 0.86 + 0.14 * sin(rNorm * 150.0);
                    float peakSweep = exp(-pow((rNorm - 0.76) / 0.16, 2.0));

                    // Blackbody ramp: 800K deep cherry-red -> 1100K molten orange -> 1400K bright orange-yellow
                    vec3 cherryRed = vec3(0.95, 0.06, 0.008);
                    vec3 moltenOrange = vec3(1.95, 0.38, 0.025);
                    vec3 brightYellowOrange = vec3(3.45, 1.28, 0.20);

                    vec3 blackbody = mix(cherryRed, moltenOrange, smoothstep(0.18, 0.62, temp));
                    blackbody = mix(blackbody, brightYellowOrange, smoothstep(0.62, 1.0, temp));

                    float heatPower = pow(temp, 1.35) * frictionBand * groove * (0.55 + 0.65 * peakSweep);
                    totalEmissiveRadiance += blackbody * heatPower * 2.55;`
                );
        };

        registeredMaterials.add(mat);
        return mat;
    }

    // ------------------------------------------------------------------------
    // F. TITANIUM INCONEL EXHAUST HEADER THERMAL GLOW MATERIAL
    // ------------------------------------------------------------------------
    function createHeaderGlowMaterial({
        colorHex = 0x9b8e80,
        metalness = 0.88,
        roughness = 0.25
    } = {}) {
        const mat = new THREE.MeshStandardMaterial({
            name: 'ApexTitaniumHeader',
            color: colorHex,
            metalness,
            roughness,
            emissive: 0x000000,
            emissiveIntensity: 1.0
        });

        const uHeaderTemp = { value: 0.0 };
        mat.userData.uHeaderTemp = uHeaderTemp;
        mat.userData.shaderKey = 'apex_header_glow_v1';

        mat.customProgramCacheKey = () => 'apex_header_glow_v1';
        mat.onBeforeCompile = (shader) => {
            shader.uniforms.uHeaderTemp = uHeaderTemp;

            shader.vertexShader = shader.vertexShader
                .replace(
                    '#include <common>',
                    /* glsl */`#include <common>
                    varying vec2 vHeaderUv;`
                )
                .replace(
                    '#include <project_vertex>',
                    /* glsl */`#include <project_vertex>
                    vHeaderUv = uv;`
                );

            shader.fragmentShader = shader.fragmentShader
                .replace(
                    '#include <common>',
                    /* glsl */`#include <common>
                    uniform float uHeaderTemp;
                    varying vec2 vHeaderUv;`
                )
                .replace(
                    '#include <color_fragment>',
                    /* glsl */`#include <color_fragment>
                    // Subtle heat-cycled titanium straw-gold -> iridescent violet oxide patina along runners
                    float heatBand = sin(vHeaderUv.x * 12.566) * 0.5 + 0.5;
                    vec3 patina = mix(vec3(0.95, 0.86, 0.68), vec3(0.66, 0.54, 0.82), heatBand);
                    diffuseColor.rgb *= mix(vec3(1.0), patina, 0.35 + 0.35 * clamp(uHeaderTemp, 0.0, 1.0));`
                )
                .replace(
                    '#include <emissivemap_fragment>',
                    /* glsl */`#include <emissivemap_fragment>
                    float ht = clamp(uHeaderTemp, 0.0, 1.0);
                    float activeGlow = smoothstep(0.18, 1.0, ht);
                    float runnerCore = 0.65 + 0.35 * sin(vHeaderUv.x * 6.28318);
                    vec3 headerCol = mix(vec3(0.85, 0.08, 0.01), vec3(2.2, 0.55, 0.06), smoothstep(0.35, 0.95, ht));
                    totalEmissiveRadiance += headerCol * pow(activeGlow, 1.4) * runnerCore * 1.65;`
                );
        };

        registeredMaterials.add(mat);
        return mat;
    }

    // ------------------------------------------------------------------------
    // G. BOTANICAL FOLIAGE GPU INSTANCED WIND SWAY, CUSTOM NORMALS & MIP DENSITY
    // ------------------------------------------------------------------------
    function applyFoliageWind(mat, opts = {}) {
        if (!mat || !mat.isMaterial) return mat;
        if (mat.userData && mat.userData._apexFoliageWind) return mat;

        const hasAlphaTest = typeof mat.alphaTest === 'number' && mat.alphaTest > 0;
        const useCustomNormals = opts.roundedNormals !== undefined ? Boolean(opts.roundedNormals) : hasAlphaTest;
        const useMipCoverageBoost = opts.mipCoverageBoost !== undefined ? Boolean(opts.mipCoverageBoost) : hasAlphaTest;

        const prevOnBeforeCompile = getCustomMaterialHook(mat, 'onBeforeCompile');
        const prevCacheKey = getCustomMaterialHook(mat, 'customProgramCacheKey');

        const uCustomNormals = { value: useCustomNormals };
        const uMipCoverageBoost = { value: useMipCoverageBoost };

        mat.userData = mat.userData || {};
        mat.userData._apexFoliageWind = true;
        mat.userData.uTime = sharedUniforms.uTime;
        mat.userData.uWetness = sharedUniforms.uWetness;
        mat.userData.uNightMix = sharedUniforms.uNightMix;
        mat.userData.uWindStrength = sharedUniforms.uWindStrength;
        mat.userData.uCustomNormals = uCustomNormals;
        mat.userData.uMipCoverageBoost = uMipCoverageBoost;
        mat.userData.shaderKey = 'apex_foliage_wind_v3';

        mat.customProgramCacheKey = () => {
            const baseKey = prevCacheKey ? prevCacheKey.call(mat) : '';
            const suffix = `apex_foliage_wind_v3_${uCustomNormals.value ? 'cn1' : 'cn0'}_${uMipCoverageBoost.value ? 'mc1' : 'mc0'}`;
            return baseKey ? `${baseKey}|${suffix}` : suffix;
        };

        mat.onBeforeCompile = (shader, renderer) => {
            if (prevOnBeforeCompile) {
                prevOnBeforeCompile.call(mat, shader, renderer);
            }

            shader.uniforms.uTime = sharedUniforms.uTime;
            shader.uniforms.uWetness = sharedUniforms.uWetness;
            shader.uniforms.uNightMix = sharedUniforms.uNightMix;
            shader.uniforms.uWindStrength = sharedUniforms.uWindStrength;
            shader.uniforms.uCustomNormals = uCustomNormals;
            shader.uniforms.uMipCoverageBoost = uMipCoverageBoost;

            if (shader.vertexShader.includes('#include <common>') && shader.vertexShader.includes('#include <begin_vertex>') && shader.vertexShader.includes('#include <project_vertex>')) {
                shader.vertexShader = shader.vertexShader
                    .replace(
                        '#include <common>',
                        /* glsl */`#include <common>
                        uniform float uTime;
                        uniform float uWindStrength;
                        varying vec3 vFoliageWorldNormal;`
                    )
                    .replace(
                        '#include <begin_vertex>',
                        /* glsl */`#include <begin_vertex>
                        float branchHeight = max(0.0, position.y - 0.5);
                        vec3 worldInstPos = vec3(0.0);
                        #ifdef USE_INSTANCING
                            worldInstPos = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
                        #endif
                        float treePhase = worldInstPos.x * 0.17 + worldInstPos.z * 0.13;
                        float gustWave = sin(uTime * 1.45 + treePhase) * 0.65
                                       + sin(uTime * 3.10 + treePhase * 1.7 + position.x * 1.4) * 0.35;
                        float leafFlutter = sin(uTime * 5.8 + position.x * 4.5 + position.z * 3.9 + uv.y * 2.4 + treePhase)
                                          * (0.016 + 0.010 * uv.y);
                        float swayHeight = min(branchHeight, 3.4) * 0.90 + max(0.0, branchHeight - 3.4) * 0.32;
                        float disp = (gustWave * 0.056 + leafFlutter) * swayHeight * clamp(uWindStrength, 0.0, 2.5);
                        transformed.x += disp;
                        transformed.z += disp * 0.58;
                        transformed.y += leafFlutter * swayHeight * 0.22;`
                    )
                    .replace(
                        '#include <project_vertex>',
                        /* glsl */`#include <project_vertex>
                        vec3 foliageWn = objectNormal;
                        #ifdef USE_INSTANCING
                            foliageWn = mat3(instanceMatrix) * foliageWn;
                        #endif
                        vFoliageWorldNormal = normalize(mat3(modelMatrix) * foliageWn);`
                    );
            }

            if (shader.fragmentShader.includes('#include <common>')) {
                shader.fragmentShader = shader.fragmentShader
                    .replace(
                        '#include <common>',
                        /* glsl */`#include <common>
                        uniform float uWetness;
                        uniform float uNightMix;
                        uniform bool uCustomNormals;
                        uniform bool uMipCoverageBoost;
                        varying vec3 vFoliageWorldNormal;`
                    );
            }

            if (shader.fragmentShader.includes('#include <map_fragment>')) {
                shader.fragmentShader = shader.fragmentShader
                    .replace(
                        '#include <map_fragment>',
                        /* glsl */`#ifdef USE_MAP
                            vec4 sampledDiffuseColor = texture2D( map, vMapUv );
                            #ifdef DECODE_VIDEO_TEXTURE
                                sampledDiffuseColor = sRGBTransferEOTF( sampledDiffuseColor );
                            #endif
                            #ifdef USE_ALPHATEST
                                if (uMipCoverageBoost) {
                                    vec2 duv = fwidth(vMapUv);
                                    float mipBoost = clamp(1.0 + sqrt(dot(duv, duv)) * 22.0, 1.0, 2.6);
                                    sampledDiffuseColor.a = clamp((sampledDiffuseColor.a - 0.44) * mipBoost + 0.44, 0.0, 1.0);
                                }
                            #endif
                            diffuseColor *= sampledDiffuseColor;
                        #endif`
                    );
            }

            if (shader.fragmentShader.includes('#include <normal_fragment_begin>')) {
                const patchedNormalBegin = THREE.ShaderChunk.normal_fragment_begin.replace(
                    'normal *= faceDirection;',
                    'if (!uCustomNormals) { normal *= faceDirection; }'
                );
                shader.fragmentShader = shader.fragmentShader
                    .replace('#include <normal_fragment_begin>', patchedNormalBegin);
            }

            if (shader.fragmentShader.includes('#include <lights_fragment_end>')) {
                shader.fragmentShader = shader.fragmentShader
                    .replace(
                        '#include <lights_fragment_end>',
                        /* glsl */`#include <lights_fragment_end>
                        // Subtle wrap-diffuse / sunlit olive-gold crown translucency vs deep emerald underside crevices
                        float foliageUp = smoothstep(0.15, 0.95, clamp(vFoliageWorldNormal.y, -1.0, 1.0));
                        float foliageRim = pow(1.0 - clamp(abs(dot(normalize(normal), normalize(geometryViewDir))), 0.0, 1.0), 2.2)
                                         * smoothstep(-0.25, 0.65, vFoliageWorldNormal.y);
                        float sunBlend = clamp(foliageUp * 0.78 + foliageRim * 0.45, 0.0, 1.0);

                        float wetFoliage = clamp(uWetness, 0.0, 1.0);
                        float nightFoliage = clamp(uNightMix, 0.0, 1.0);
                        float daySunScale = (1.0 - nightFoliage * 0.92) * (1.0 - wetFoliage * 0.58);

                        vec3 sunlitOlive = vec3(1.06, 1.09, 0.92);
                        vec3 creviceEmerald = vec3(0.84, 0.90, 0.85);
                        vec3 foliageGrade = mix(creviceEmerald, sunlitOlive, sunBlend);
                        foliageGrade *= mix(1.0, 0.68, wetFoliage * 0.65);
                        foliageGrade *= mix(1.0, 0.78, nightFoliage);

                        reflectedLight.directDiffuse *= foliageGrade;
                        reflectedLight.indirectDiffuse *= foliageGrade;
                        reflectedLight.indirectDiffuse += diffuseColor.rgb * sunlitOlive * (0.04 + 0.075 * sunBlend) * daySunScale;`
                    );
            }
        };
        mat.needsUpdate = true;

        registeredMaterials.add(mat);
        return mat;
    }

    // ------------------------------------------------------------------------
    // G2. SEMANTIC OPAQUE CROWD TINTING & GPU TORSO/ARM CHEER ANIMATION
    // ------------------------------------------------------------------------
    function applyCrowdShader(mat, opts = {}) {
        if (!mat || !mat.isMaterial) return mat;
        if (mat.userData && mat.userData._apexCrowdShader) return mat;

        // Crowd atlas uses alpha strictly as jacket/cap tint mask while geometry stays 100% opaque
        mat.transparent = false;
        mat.alphaTest = 0;
        mat.depthWrite = true;

        const isStanding = opts.isStanding !== undefined ? Boolean(opts.isStanding) : true;
        const animSpeed = typeof opts.animSpeed === 'number' && Number.isFinite(opts.animSpeed) ? opts.animSpeed : 1.0;
        const animAmp = typeof opts.animAmp === 'number' && Number.isFinite(opts.animAmp) ? opts.animAmp : 1.0;

        const prevOnBeforeCompile = getCustomMaterialHook(mat, 'onBeforeCompile');
        const prevCacheKey = getCustomMaterialHook(mat, 'customProgramCacheKey');

        const uIsStanding = { value: isStanding ? 1.0 : 0.0 };
        const uCrowdAnimSpeed = { value: animSpeed };
        const uCrowdAnimAmp = { value: animAmp };

        mat.userData = mat.userData || {};
        mat.userData._apexCrowdShader = true;
        mat.userData.uTime = sharedUniforms.uTime;
        mat.userData.uWetness = sharedUniforms.uWetness;
        mat.userData.uNightMix = sharedUniforms.uNightMix;
        mat.userData.uIsStanding = uIsStanding;
        mat.userData.uCrowdAnimSpeed = uCrowdAnimSpeed;
        mat.userData.uCrowdAnimAmp = uCrowdAnimAmp;
        mat.userData.shaderKey = 'apex_crowd_v1';

        mat.customProgramCacheKey = () => {
            const baseKey = prevCacheKey ? prevCacheKey.call(mat) : '';
            return baseKey ? `${baseKey}|apex_crowd_v1` : 'apex_crowd_v1';
        };

        mat.onBeforeCompile = (shader, renderer) => {
            if (prevOnBeforeCompile) {
                prevOnBeforeCompile.call(mat, shader, renderer);
            }

            shader.uniforms.uTime = sharedUniforms.uTime;
            shader.uniforms.uWetness = sharedUniforms.uWetness;
            shader.uniforms.uNightMix = sharedUniforms.uNightMix;
            shader.uniforms.uIsStanding = uIsStanding;
            shader.uniforms.uCrowdAnimSpeed = uCrowdAnimSpeed;
            shader.uniforms.uCrowdAnimAmp = uCrowdAnimAmp;

            if (shader.vertexShader.includes('#include <common>') && shader.vertexShader.includes('#include <begin_vertex>')) {
                shader.vertexShader = shader.vertexShader
                    .replace(
                        '#include <common>',
                        /* glsl */`#include <common>
                        uniform float uTime;
                        uniform float uIsStanding;
                        uniform float uCrowdAnimSpeed;
                        uniform float uCrowdAnimAmp;
                        varying vec3 vCrowdColor;`
                    )
                    .replace(
                        '#include <color_vertex>',
                        /* glsl */`#include <color_vertex>
                        vCrowdColor = vec3(1.0);
                        #ifdef USE_COLOR_ALPHA
                            vCrowdColor *= color.rgb;
                        #elif defined( USE_COLOR )
                            vCrowdColor *= color;
                        #endif
                        #ifdef USE_INSTANCING_COLOR
                            vCrowdColor *= instanceColor.rgb;
                        #endif`
                    )
                    .replace(
                        '#include <begin_vertex>',
                        /* glsl */`#include <begin_vertex>
                        float cPhase = 0.0;
                        #ifdef USE_INSTANCING
                            cPhase = instanceMatrix[3][0] * 1.37 + instanceMatrix[3][2] * 2.13;
                        #endif
                        float cTime = uTime * uCrowdAnimSpeed + cPhase;
                        float torsoMask = uIsStanding > 0.5
                            ? smoothstep(0.68, 1.52, position.y)
                            : smoothstep(0.08, 0.78, position.y);
                        float armCheerMask = uIsStanding > 0.5
                            ? smoothstep(1.18, 1.82, position.y) * smoothstep(0.14, 0.34, abs(position.x))
                            : smoothstep(0.38, 0.95, position.y) * smoothstep(0.14, 0.34, abs(position.x));

                        // Gentle upper-torso sway & asymmetric arm cheer bounce (feet/hips stay firmly planted)
                        float swayX = sin(cTime * 1.35 + cPhase * 0.7) * 0.024 * torsoMask;
                        float leanZ = sin(cTime * 2.10 + cPhase * 1.1) * 0.018 * torsoMask;
                        float armBounceY = abs(sin(cTime * 3.6 + sign(position.x) * 0.45)) * 0.032 * armCheerMask;
                        float armSwingZ = cos(cTime * 3.6) * 0.022 * armCheerMask;

                        transformed.x += swayX * uCrowdAnimAmp;
                        transformed.y += armBounceY * uCrowdAnimAmp;
                        transformed.z += (leanZ + armSwingZ) * uCrowdAnimAmp;`
                    );
            }

            if (shader.fragmentShader.includes('#include <common>')) {
                shader.fragmentShader = shader.fragmentShader
                    .replace(
                        '#include <common>',
                        /* glsl */`#include <common>
                        varying vec3 vCrowdColor;`
                    );
            }

            if (shader.fragmentShader.includes('#include <map_fragment>')) {
                shader.fragmentShader = shader.fragmentShader
                    .replace(
                        '#include <map_fragment>',
                        /* glsl */`#ifdef USE_MAP
                            vec4 sampledDiffuseColor = texture2D( map, vMapUv );
                            #ifdef DECODE_VIDEO_TEXTURE
                                sampledDiffuseColor = sRGBTransferEOTF( sampledDiffuseColor );
                            #endif
                            float crowdTintMask = smoothstep(0.35, 0.65, sampledDiffuseColor.a);
                            sampledDiffuseColor.rgb *= mix(vec3(1.0), vCrowdColor, crowdTintMask);
                            sampledDiffuseColor.a = 1.0;
                            diffuseColor *= sampledDiffuseColor;
                            diffuseColor.a = 1.0;
                        #endif`
                    );
            }

            if (shader.fragmentShader.includes('#include <color_fragment>')) {
                shader.fragmentShader = shader.fragmentShader
                    .replace(
                        '#include <color_fragment>',
                        /* glsl */`#ifndef USE_MAP
                            diffuseColor.rgb *= vCrowdColor;
                        #endif
                        diffuseColor.a = 1.0;`
                    );
            }
        };
        mat.needsUpdate = true;

        registeredMaterials.add(mat);
        return mat;
    }

    // ------------------------------------------------------------------------
    // H. VOLUMETRIC EXHAUST PLASMA FLAMES + MACH SHOCK DIAMONDS
    // ------------------------------------------------------------------------
    function createExhaustPlasmaGroup(opts = {}) {
        const tipOffsets = Array.isArray(opts.tipOffsets) && opts.tipOffsets.length > 0
            ? opts.tipOffsets
            : [-0.112, 0.0, 0.104]; // Exact center triple chrome pipe X spacing on apex_gt_master.glb

        const uIntensity = { value: 0.0 };
        const uColorCore = { value: new THREE.Color(opts.coreColor || 0x5cc8ff) };

        const plasmaMat = new THREE.ShaderMaterial({
            name: 'ApexExhaustPlasmaMat',
            uniforms: {
                uIntensity,
                uTime: sharedUniforms.uTime,
                uColorCore
            },
            vertexShader: EXHAUST_PLASMA_VERT,
            fragmentShader: EXHAUST_PLASMA_FRAG,
            transparent: true,
            depthWrite: false,
            blending: THREE.AdditiveBlending,
            side: THREE.DoubleSide,
            toneMapped: false
        });

        const group = new THREE.Group();
        group.name = 'exhaustPlasmaGroup';
        group.visible = false;

        // Crossed tapered flame cards oriented along +Z (0 at nozzle, 1 at tail) + open inner cone
        const cardGeoH = new THREE.PlaneGeometry(0.11, 0.46, 1, 8);
        cardGeoH.rotateX(Math.PI / 2); // plane lies in XZ, uv.y=0 at -Z -> shift +0.23 so nozzle is Z=0, tail Z=+0.46
        cardGeoH.translate(0, 0, 0.23);

        const cardGeoV = new THREE.PlaneGeometry(0.11, 0.46, 1, 8);
        cardGeoV.rotateX(Math.PI / 2);
        cardGeoV.rotateZ(Math.PI / 2);
        cardGeoV.translate(0, 0, 0.23);

        const cardGeoDiag = new THREE.PlaneGeometry(0.09, 0.40, 1, 6);
        cardGeoDiag.rotateX(Math.PI / 2);
        cardGeoDiag.rotateZ(Math.PI / 4);
        cardGeoDiag.translate(0, 0, 0.20);

        const coneGeo = new THREE.CylinderGeometry(0.008, 0.036, 0.36, 14, 6, true);
        coneGeo.rotateX(Math.PI / 2); // uv.y=0 at wider base (nozzle), uv.y=1 at narrow tip
        coneGeo.translate(0, 0, 0.18);

        const tipGroups = [];
        for (let i = 0; i < tipOffsets.length; i++) {
            const xOff = tipOffsets[i];
            const tipGroup = new THREE.Group();
            tipGroup.name = `exhaustPlasmaTip_${i}`;
            tipGroup.position.set(xOff, 0, 0);

            const mH = new THREE.Mesh(cardGeoH, plasmaMat);
            const mV = new THREE.Mesh(cardGeoV, plasmaMat);
            const mD = new THREE.Mesh(cardGeoDiag, plasmaMat);
            const mC = new THREE.Mesh(coneGeo, plasmaMat);
            mH.renderOrder = 8;
            mV.renderOrder = 8;
            mD.renderOrder = 8;
            mC.renderOrder = 8;

            tipGroup.add(mH, mV, mD, mC);
            group.add(tipGroup);
            tipGroups.push(tipGroup);
        }

        group.userData.uniforms = {
            uIntensity,
            uTime: sharedUniforms.uTime,
            uColorCore
        };
        group.userData.material = plasmaMat;
        group.userData.tipGroups = tipGroups;

        return group;
    }

    // ------------------------------------------------------------------------
    // H. GEOLOGICAL MOUNTAIN STRATA SHADER (apex_mountain_strata_v1)
    // ------------------------------------------------------------------------
    function createMountainMaterial({
        colorHex = 0xffffff,
        roughness = 0.92,
        metalness = 0.02,
        map = null
    } = {}) {
        const mat = new THREE.MeshStandardMaterial({
            name: 'ApexMountainStrata',
            color: colorHex,
            vertexColors: true,
            map,
            side: THREE.DoubleSide,
            roughness,
            metalness,
            envMapIntensity: 0.88
        });

        mat.userData.uTime = sharedUniforms.uTime;
        mat.userData.uWetness = sharedUniforms.uWetness;
        mat.userData.uSunsetMix = sharedUniforms.uSunsetMix;
        mat.userData.uNightMix = sharedUniforms.uNightMix;
        mat.userData.shaderKey = 'apex_mountain_strata_v1';

        mat.customProgramCacheKey = () => (map ? 'apex_mountain_strata_tex_v1' : 'apex_mountain_strata_v1');
        mat.onBeforeCompile = (shader) => {
            shader.uniforms.uTime = sharedUniforms.uTime;
            shader.uniforms.uWetness = sharedUniforms.uWetness;
            shader.uniforms.uSunsetMix = sharedUniforms.uSunsetMix;
            shader.uniforms.uNightMix = sharedUniforms.uNightMix;

            shader.vertexShader = shader.vertexShader
                .replace(
                    '#include <common>',
                    /* glsl */`#include <common>
                    varying vec3 vMtnWorldPos;
                    varying vec3 vMtnWorldNormal;`
                )
                .replace(
                    '#include <project_vertex>',
                    /* glsl */`#include <project_vertex>
                    vec4 mtnWp = vec4(transformed, 1.0);
                    #ifdef USE_INSTANCING
                        mtnWp = instanceMatrix * mtnWp;
                    #endif
                    mtnWp = modelMatrix * mtnWp;
                    vMtnWorldPos = mtnWp.xyz;
                    vec3 mtnWn = objectNormal;
                    #ifdef USE_INSTANCING
                        mtnWn = mat3(instanceMatrix) * mtnWn;
                    #endif
                    vMtnWorldNormal = normalize(mat3(modelMatrix) * mtnWn);`
                );

            shader.fragmentShader = shader.fragmentShader
                .replace(
                    '#include <common>',
                    /* glsl */`#include <common>
                    uniform float uTime;
                    uniform float uWetness;
                    uniform float uSunsetMix;
                    uniform float uNightMix;
                    varying vec3 vMtnWorldPos;
                    varying vec3 vMtnWorldNormal;

                    float hashMtn(vec2 p) {
                        vec3 p3 = fract(vec3(p.xyx) * 0.1031);
                        p3 += dot(p3, p3.yzx + 33.33);
                        return fract((p3.x + p3.y) * p3.z);
                    }

                    float noiseMtn(vec2 p) {
                        vec2 i = floor(p);
                        vec2 f = fract(p);
                        f = f * f * (3.0 - 2.0 * f);
                        float a = hashMtn(i);
                        float b = hashMtn(i + vec2(1.0, 0.0));
                        float c = hashMtn(i + vec2(0.0, 1.0));
                        float d = hashMtn(i + vec2(1.0, 1.0));
                        return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
                    }

                    float fbmMtn(vec2 p) {
                        float v = 0.0;
                        float a = 0.5;
                        mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
                        for (int i = 0; i < 2; i++) {
                            v += a * noiseMtn(p);
                            p = rot * p * 2.05 + vec2(19.3, 7.9);
                            a *= 0.5;
                        }
                        return v;
                    }

                    // Trig-free triangle-wave sedimentary strata & crag relief
                    float evalMountainRelief(vec3 wp, float steep) {
                        float warp = fbmMtn(wp.xz * 0.0042) * 9.0;
                        float strataY = wp.y + warp;
                        float bandA = 1.0 - abs(fract(strataY * 0.065) * 2.0 - 1.0);
                        float bandB = 1.0 - abs(fract(strataY * 0.19) * 2.0 - 1.0);
                        float crag = noiseMtn(vec2(wp.x + wp.z * 0.75, wp.y * 1.65) * 0.036);
                        return (bandA * 0.52 + bandB * 0.28 + crag * 0.45 * steep);
                    }`
                )
                .replace(
                    '#include <color_fragment>',
                    /* glsl */`#include <color_fragment>
                    float mtnSteep = smoothstep(0.18, 0.72, 1.0 - clamp(abs(vMtnWorldNormal.y), 0.0, 1.0));
                    float strataSample = evalMountainRelief(vMtnWorldPos, mtnSteep);
                    float fineRock = noiseMtn(vMtnWorldPos.xz * 0.055 + vec2(vMtnWorldPos.y * 0.08, 0.0));

                    // Sedimentary limestone / warm Tuscan sandstone strata vs slate shadow crevices
                    vec3 strataWarm = vec3(1.12, 1.02, 0.90);
                    vec3 strataSlate = vec3(0.76, 0.79, 0.84);
                    vec3 strataTint = mix(strataSlate, strataWarm, smoothstep(0.28, 0.82, strataSample));
                    diffuseColor.rgb *= mix(vec3(1.0), strataTint, 0.25 + 0.55 * mtnSteep);
                    diffuseColor.rgb *= (0.86 + 0.28 * fineRock);

                    // Sunset alpenglow illuminating elevated rocky crests
                    float sunsetAmt = clamp(uSunsetMix, 0.0, 1.0);
                    if (sunsetAmt > 0.01) {
                        float altMask = smoothstep(26.0, 115.0, vMtnWorldPos.y);
                        float sunSide = smoothstep(-0.15, 0.75, normalize(vMtnWorldNormal).x * 0.65 + 0.45);
                        vec3 alpenglowTint = vec3(1.36, 0.86, 0.64);
                        diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * alpenglowTint, sunsetAmt * altMask * sunSide * 0.78);
                    }

                    // Rain wetness & Night crest darkening
                    diffuseColor.rgb *= mix(1.0, 0.60, clamp(uWetness, 0.0, 1.0) * 0.75);
                    diffuseColor.rgb *= mix(1.0, 0.16, clamp(uNightMix, 0.0, 1.0));`
                )
                .replace(
                    '#include <roughnessmap_fragment>',
                    /* glsl */`#include <roughnessmap_fragment>
                    float wetMtnR = clamp(uWetness, 0.0, 1.0);
                    if (wetMtnR > 0.02) {
                        roughnessFactor = mix(roughnessFactor, 0.48, wetMtnR * 0.72);
                    }`
                )
                .replace(
                    '#include <normal_fragment_maps>',
                    /* glsl */`#include <normal_fragment_maps>
                    float steepN = smoothstep(0.18, 0.72, 1.0 - clamp(abs(vMtnWorldNormal.y), 0.0, 1.0));
                    if (steepN > 0.04) {
                        // Cheap 2-tap world-space strata height perturbation converted to view space
                        float h0 = evalMountainRelief(vMtnWorldPos, steepN);
                        float hx = evalMountainRelief(vMtnWorldPos + vec3(0.45, 0.0, 0.45), steepN);
                        float hy = evalMountainRelief(vMtnWorldPos + vec3(0.0, 0.35, 0.0), steepN);
                        vec3 worldGrad = vec3(h0 - hx, h0 - hy, h0 - hx) * (steepN * 0.24);
                        vec3 viewMtnBump = (viewMatrix * vec4(worldGrad, 0.0)).xyz;
                        normal = normalize(normal + viewMtnBump);
                    }`
                );
        };

        registeredMaterials.add(mat);
        return mat;
    }

    // ------------------------------------------------------------------------
    // I. DYNAMIC SKYBOX CIRRUS & CUMULUS CLOUD VEIL (apex_sky_clouds_v1)
    // ------------------------------------------------------------------------
    function enhanceSkyboxMaterial(mat) {
        if (!mat || !mat.isMaterial) return mat;
        if (mat.userData && mat.userData._apexSkyboxEnhanced) return mat;

        const prevOnBeforeCompile = getCustomMaterialHook(mat, 'onBeforeCompile');
        const prevCacheKey = getCustomMaterialHook(mat, 'customProgramCacheKey');

        mat.userData = mat.userData || {};
        mat.userData._apexSkyboxEnhanced = true;
        mat.userData.uTime = sharedUniforms.uTime;
        mat.userData.uWetness = sharedUniforms.uWetness;
        mat.userData.uWindStrength = sharedUniforms.uWindStrength;
        mat.userData.uSunsetMix = sharedUniforms.uSunsetMix;
        mat.userData.uNightMix = sharedUniforms.uNightMix;
        mat.userData.shaderKey = 'apex_sky_clouds_v1';

        mat.customProgramCacheKey = () => {
            const baseKey = prevCacheKey ? prevCacheKey.call(mat) : '';
            return baseKey ? `${baseKey}|apex_sky_clouds_v1` : 'apex_sky_clouds_v1';
        };

        mat.onBeforeCompile = (shader, renderer) => {
            if (prevOnBeforeCompile) {
                prevOnBeforeCompile.call(mat, shader, renderer);
            }

            shader.uniforms.uTime = sharedUniforms.uTime;
            shader.uniforms.uWetness = sharedUniforms.uWetness;
            shader.uniforms.uWindStrength = sharedUniforms.uWindStrength;
            shader.uniforms.uSunsetMix = sharedUniforms.uSunsetMix;
            shader.uniforms.uNightMix = sharedUniforms.uNightMix;

            if (shader.vertexShader.includes('#include <common>') && shader.vertexShader.includes('#include <project_vertex>')) {
                shader.vertexShader = shader.vertexShader
                    .replace(
                        '#include <common>',
                        /* glsl */`#include <common>
                        varying vec3 vSkyWorldPos;`
                    )
                    .replace(
                        '#include <project_vertex>',
                        /* glsl */`#include <project_vertex>
                        vec4 skyWp = vec4(transformed, 1.0);
                        #ifdef USE_INSTANCING
                            skyWp = instanceMatrix * skyWp;
                        #endif
                        vSkyWorldPos = (modelMatrix * skyWp).xyz;`
                    );
            }

            if (shader.fragmentShader.includes('#include <common>') && shader.fragmentShader.includes('#include <color_fragment>')) {
                shader.fragmentShader = shader.fragmentShader
                    .replace(
                        '#include <common>',
                        /* glsl */`#include <common>
                        uniform float uTime;
                        uniform float uWetness;
                        uniform float uWindStrength;
                        uniform float uSunsetMix;
                        uniform float uNightMix;
                        varying vec3 vSkyWorldPos;

                        float hashSky(vec2 p) {
                            vec3 p3 = fract(vec3(p.xyx) * 0.1031);
                            p3 += dot(p3, p3.yzx + 33.33);
                            return fract((p3.x + p3.y) * p3.z);
                        }

                        float noiseSky(vec2 p) {
                            vec2 i = floor(p);
                            vec2 f = fract(p);
                            f = f * f * (3.0 - 2.0 * f);
                            float a = hashSky(i);
                            float b = hashSky(i + vec2(1.0, 0.0));
                            float c = hashSky(i + vec2(0.0, 1.0));
                            float d = hashSky(i + vec2(1.0, 1.0));
                            return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
                        }

                        float fbmSky(vec2 p) {
                            float v = 0.0;
                            float a = 0.5;
                            mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
                            for (int i = 0; i < 2; i++) {
                                v += a * noiseSky(p);
                                p = rot * p * 2.04 + vec2(13.7, 29.1);
                                a *= 0.5;
                            }
                            return v;
                        }`
                    )
                    .replace(
                        '#include <color_fragment>',
                        /* glsl */`#include <color_fragment>
                        vec3 skyDir = normalize(vSkyWorldPos);
                        float skyY = skyDir.y;
                        float horizonFade = smoothstep(-0.02, 0.14, skyY);
                        if (horizonFade > 0.005) {
                            float domeProj = sqrt(max(0.035, skyY + 0.10));
                            vec2 uv = skyDir.xz / domeProj;
                            float windDrift = 0.011 + uWindStrength * 0.009;
                            vec2 cumUv = uv * 1.15 + vec2(uTime * windDrift, uTime * 0.005);
                            vec2 cirUv = mat2(0.86, -0.50, 0.50, 0.86) * (uv * vec2(1.85, 3.40)) + vec2(uTime * (windDrift * 1.45), -uTime * 0.004);

                            float cumNoise = fbmSky(cumUv);
                            float cirNoise = fbmSky(cirUv);
                            float wetSky = clamp(uWetness, 0.0, 1.0);
                            float sunsetSky = clamp(uSunsetMix, 0.0, 1.0);
                            float nightFade = 1.0 - clamp(uNightMix, 0.0, 1.0) * 0.84;

                            float cumDensity = smoothstep(0.46 - wetSky * 0.20, 0.82, cumNoise);
                            float cirDensity = smoothstep(0.56, 0.88, cirNoise) * 0.48 * (1.0 - wetSky * 0.55);
                            float cloudMask = clamp(cumDensity + cirDensity * (1.0 - cumDensity * 0.6), 0.0, 1.0);

                            // Weather-responsive 2-tier cloud contrast palette (curved dome projection prevents horizon stretch)
                            vec3 dayCloud = mix(vec3(0.56, 0.65, 0.78), vec3(1.02, 1.0, 0.97), smoothstep(0.28, 0.84, cumNoise));
                            vec3 sunsetCloud = mix(vec3(0.46, 0.22, 0.36), vec3(1.04, 0.66, 0.38), smoothstep(0.24, 0.82, cumNoise));
                            vec3 stormCloud = mix(vec3(0.16, 0.20, 0.26), vec3(0.42, 0.46, 0.54), smoothstep(0.22, 0.82, cumNoise));

                            vec3 cloudColor = mix(dayCloud, sunsetCloud, sunsetSky);
                            cloudColor = mix(cloudColor, stormCloud, wetSky * 0.88);
                            cloudColor = mix(cloudColor, vec3(0.14, 0.17, 0.24), clamp(uNightMix, 0.0, 1.0));

                            float veilAlpha = cloudMask * horizonFade * mix(0.74, 0.90, wetSky) * nightFade;
                            diffuseColor.rgb = mix(diffuseColor.rgb, cloudColor, veilAlpha);
                        }`
                    );
            }
        };

        mat.needsUpdate = true;
        registeredMaterials.add(mat);
        return mat;
    }

    function getUniforms() {
        return sharedUniforms;
    }

    return {
        createPostPipeline,
        createAutomotivePaintMaterial,
        createCarGlassMaterial,
        createTireRubberMaterial,
        createWetAsphaltMaterial,
        createTerrainMaterial,
        createCarbonFiberMaterial,
        createBrakeRotorMaterial,
        createHeaderGlowMaterial,
        createMountainMaterial,
        enhanceSkyboxMaterial,
        applyFoliageWind,
        applyCrowdShader,
        updateWeatherShaderUniforms,
        createExhaustPlasmaGroup,
        getUniforms,
        getRegisteredMaterials: () => Array.from(registeredMaterials)
    };
}
