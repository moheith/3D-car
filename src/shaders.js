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
import { clamp } from './core/math.js';
import { SpeedAberrationVignetteShader, EXHAUST_PLASMA_VERT, EXHAUST_PLASMA_FRAG } from './shaders/glsl-sources.js';

export { SpeedAberrationVignetteShader };

function getCustomMaterialHook(mat, key) {
    const fn = mat && mat[key];
    return (typeof fn === 'function' && fn !== THREE.Material.prototype[key]) ? fn : null;
}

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
        uCinemaGrade: { value: 0.0 },
        uSunDir: { value: new THREE.Vector3(0.396, 0.788, -0.472).normalize() },
        uPlanarReflTex: { value: null },
        uPlanarReflMatrix: { value: new THREE.Matrix4() },
        uPlanarReflActive: { value: 0.0 },
        uPlanarReflY: { value: 0.0 },
        uPlanarReflStrength: { value: 1.0 }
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
        const p = WEATHER_PRESETS[key];
        if (p && Array.isArray(p.sunDir) && p.sunDir.length === 3) {
            sharedUniforms.uSunDir.value.set(p.sunDir[0], p.sunDir[1], p.sunDir[2]).normalize();
        }
    }

    function setPlanarReflection(tex, textureMatrix, planeY = 0.0, active = false, strength = 1.0) {
        sharedUniforms.uPlanarReflTex.value = active && tex ? tex : null;
        if (textureMatrix && active) {
            sharedUniforms.uPlanarReflMatrix.value.copy(textureMatrix);
        }
        sharedUniforms.uPlanarReflY.value = typeof planeY === 'number' && Number.isFinite(planeY) ? planeY : 0.0;
        sharedUniforms.uPlanarReflActive.value = (active && tex) ? 1.0 : 0.0;
        sharedUniforms.uPlanarReflStrength.value = clamp(typeof strength === 'number' ? strength : 1.0, 0.0, 2.0);
    }

    function setSunDirection(dir) {
        if (!dir) return;
        sharedUniforms.uSunDir.value.set(dir.x || 0, dir.y || 1, dir.z || 0).normalize();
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

        // Driveclub-style live scene refraction pass for the 3D car windshield during Rain:
        // Copies RenderPass HDR buffer -> draws ONLY layer-2 carGlassMesh over the live depth buffer!
        let windshieldGlassMesh = null;
        let sceneCopyRT = new THREE.WebGLRenderTarget(
            Math.max(1, Math.round(width * pixelRatio * 0.65)),
            Math.max(1, Math.round(height * pixelRatio * 0.65)),
            {
                type: THREE.HalfFloatType,
                minFilter: THREE.LinearFilter,
                magFilter: THREE.LinearFilter,
                depthBuffer: false,
                stencilBuffer: false,
                generateMipmaps: false
            }
        );
        sceneCopyRT.texture.name = 'ApexWindshieldBackdropCopy';
        const copyCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
        const copyScene = new THREE.Scene();
        const copyMat = new THREE.ShaderMaterial({
            uniforms: { tDiffuse: { value: null } },
            vertexShader: /* glsl */`
                varying vec2 vUv;
                void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
            `,
            fragmentShader: /* glsl */`
                uniform sampler2D tDiffuse;
                varying vec2 vUv;
                void main() { gl_FragColor = texture2D(tDiffuse, vUv); }
            `,
            depthTest: false,
            depthWrite: false
        });
        copyScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), copyMat));

        const windshieldPass = {
            enabled: false,
            needsSwap: false,
            renderToScreen: false,
            setSize(rw, rh) {
                const cw = Math.max(1, Math.round(rw * 0.65));
                const ch = Math.max(1, Math.round(rh * 0.65));
                if (sceneCopyRT && (sceneCopyRT.width !== cw || sceneCopyRT.height !== ch)) {
                    sceneCopyRT.setSize(cw, ch);
                }
            },
            render(r, writeBuffer, readBuffer) {
                if (!windshieldGlassMesh || !readBuffer || !readBuffer.texture) return;
                const mat = windshieldGlassMesh.material;
                if (!mat || !mat.userData || !mat.userData.tScene) return;

                const prevAutoClear = r.autoClear;
                const prevBg = scene.background;
                r.autoClear = false;

                // 1. Copy opaque world + interior + volumetric rain into backdrop refraction texture (~0.04ms)
                copyMat.uniforms.tDiffuse.value = readBuffer.texture;
                r.setRenderTarget(sceneCopyRT);
                r.render(copyScene, copyCam);

                // 2. Render ONLY the 3D carGlassMesh (layer 2) onto readBuffer preserving scene depth!
                mat.userData.tScene.value = sceneCopyRT.texture;
                if (mat.userData.uResolution) {
                    mat.userData.uResolution.value.set(readBuffer.width, readBuffer.height);
                }
                scene.background = null;
                r.setRenderTarget(readBuffer);
                camera.layers.set(2);
                r.render(scene, camera);
                camera.layers.set(0);

                scene.background = prevBg;
                r.autoClear = prevAutoClear;
            },
            dispose() {
                if (sceneCopyRT) sceneCopyRT.dispose();
                copyMat.dispose();
            }
        };
        composer.addPass(windshieldPass);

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
            if (key === 'night') {
                bloomPass.radius = cinema ? 0.34 : 0.28;
                bloomPass.strength = cinema ? 0.28 : 0.22;
                bloomPass.threshold = cinema ? 1.38 : 1.52;
                speedPass.uniforms.uVignette.value = cinema ? 0.30 : 0.25;
            } else if (key === 'sunset') {
                bloomPass.radius = cinema ? 0.28 : 0.22;
                bloomPass.strength = cinema ? 0.16 : 0.12;
                bloomPass.threshold = cinema ? 2.08 : 2.18;
                speedPass.uniforms.uVignette.value = cinema ? 0.26 : 0.22;
            } else if (key === 'rain') {
                bloomPass.radius = cinema ? 0.30 : 0.24;
                bloomPass.strength = cinema ? 0.22 : 0.17;
                bloomPass.threshold = cinema ? 1.52 : 1.66;
                speedPass.uniforms.uVignette.value = cinema ? 0.28 : 0.24;
            } else {
                bloomPass.radius = cinema ? 0.24 : 0.20;
                bloomPass.strength = cinema ? 0.13 : 0.10;
                bloomPass.threshold = cinema ? 1.98 : 2.08;
                speedPass.uniforms.uVignette.value = cinema ? 0.21 : 0.18;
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
                bloomPass.setSize(Math.max(1, Math.round(nw * 0.5)), Math.max(1, Math.round(nh * 0.5)));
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
                if (windshieldGlassMesh) {
                    windshieldGlassMesh.layers.set(0);
                    if (windshieldGlassMesh.material?.userData?.uRefractActive) {
                        windshieldGlassMesh.material.userData.uRefractActive.value = 0.0;
                    }
                }
                renderer.render(scene, camera);
                return;
            }

            const doGlassRefract = Boolean(
                windshieldGlassMesh &&
                sharedUniforms.uWetness.value > 0.44 &&
                windshieldGlassMesh.material &&
                windshieldGlassMesh.material.userData &&
                windshieldGlassMesh.material.userData.tScene
            );
            if (doGlassRefract) {
                windshieldGlassMesh.layers.set(2);
                windshieldGlassMesh.material.userData.uRefractActive.value = 1.0;
            } else if (windshieldGlassMesh) {
                windshieldGlassMesh.layers.set(0);
                if (windshieldGlassMesh.material?.userData?.uRefractActive) {
                    windshieldGlassMesh.material.userData.uRefractActive.value = 0.0;
                }
            }
            windshieldPass.enabled = doGlassRefract;

            speedPass.uniforms.uSpeedNorm.value = smoothSpeedNorm;
            speedPass.uniforms.uStreakAmount.value = smoothStreak;
            speedPass.uniforms.uLatG.value = smoothLatG;
            speedPass.uniforms.uTime.value = sharedUniforms.uTime.value;
            speedPass.uniforms.uWetness.value = sharedUniforms.uWetness.value;
            speedPass.uniforms.uSunsetMix.value = sharedUniforms.uSunsetMix.value;
            speedPass.uniforms.uNightMix.value = sharedUniforms.uNightMix.value;
            speedPass.uniforms.uCinemaGrade.value = sharedUniforms.uCinemaGrade.value;
            if (speedPass.uniforms.uCockpitView) {
                speedPass.uniforms.uCockpitView.value = (telemetry && telemetry.inCockpitView) ? 1.0 : 0.0;
            }

            composer.render(safeDt);

            if (windshieldGlassMesh) {
                windshieldGlassMesh.layers.set(0);
            }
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
            setWindshieldGlassMesh: (mesh) => {
                windshieldGlassMesh = mesh || null;
            },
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

        const uCarVelWorld = { value: new THREE.Vector3(0, 0, 0) };
        mat.userData.uTime = sharedUniforms.uTime;
        mat.userData.uWetness = sharedUniforms.uWetness;
        mat.userData.uWindStrength = sharedUniforms.uWindStrength;
        mat.userData.uSunsetMix = sharedUniforms.uSunsetMix;
        mat.userData.uCinemaGrade = sharedUniforms.uCinemaGrade;
        mat.userData.uCarVelWorld = uCarVelWorld;
        mat.userData.shaderKey = 'apex_car_paint_v5';

        mat.customProgramCacheKey = () => 'apex_car_paint_v5';
        mat.onBeforeCompile = (shader) => {
            shader.uniforms.uTime = sharedUniforms.uTime;
            shader.uniforms.uWetness = sharedUniforms.uWetness;
            shader.uniforms.uWindStrength = sharedUniforms.uWindStrength;
            shader.uniforms.uSunsetMix = sharedUniforms.uSunsetMix;
            shader.uniforms.uCinemaGrade = sharedUniforms.uCinemaGrade;
            shader.uniforms.uCarVelWorld = uCarVelWorld;

            shader.vertexShader = shader.vertexShader
                .replace(
                    '#include <common>',
                    /* glsl */`#include <common>
                    varying vec3 vPaintWorldPos;
                    varying vec3 vPaintWorldNormal;
                    varying vec3 vPaintLocalPos;
                    varying vec3 vPaintLocalNormal;
                    varying vec3 vPaintWorldFlow;
                    varying vec2 vPaintUv;`
                )
                .replace(
                    '#include <project_vertex>',
                    /* glsl */`#include <project_vertex>
                    vPaintLocalPos = transformed;
                    vPaintLocalNormal = normalize(objectNormal);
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
                    vPaintWorldNormal = normalize(mat3(modelMatrix) * paintWn);
                    // World-space surface slope tangent (for gravity + airflow sliding beads)
                    vPaintWorldFlow = vec3(0.0, -1.0, 0.0) - vPaintWorldNormal * (-vPaintWorldNormal.y);`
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
                    uniform vec3 uCarVelWorld;
                    varying vec3 vPaintWorldPos;
                    varying vec3 vPaintWorldNormal;
                    varying vec3 vPaintLocalPos;
                    varying vec3 vPaintLocalNormal;
                    varying vec3 vPaintWorldFlow;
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

                    // Physically expanding concentric capillary rain-impact ripples on upward-facing wet clearcoat
                    vec2 evalPaintImpactRipples(vec2 posXZ, float timeSec, out float rippleCrest) {
                        vec2 grad = vec2(0.0);
                        rippleCrest = 0.0;
                        for (int layer = 0; layer < 2; layer++) {
                            float fl = float(layer);
                            vec2 p = posXZ * (layer == 0 ? 7.2 : 11.4) + vec2(fl * 4.37, fl * 2.91);
                            vec2 cellId = floor(p);
                            vec2 cellF = fract(p) - 0.5;
                            vec2 rnd = hash22Paint(cellId + fl * 53.7);
                            float freq = 0.90 + rnd.x * 0.95;
                            float cyc = fract(timeSec * freq + rnd.y);
                            float life = cyc / 0.54;
                            if (life >= 1.0) continue;
                            vec2 center = (hash22Paint(cellId + floor(timeSec * freq + rnd.y) * 19.1 + fl * 11.3) - 0.5) * 0.42;
                            vec2 d = cellF - center;
                            float r = length(d);
                            float waveR = 0.04 + life * 0.42;
                            float dr = r - waveR;
                            float env = exp(-dr * dr * 195.0) * (1.0 - life) * smoothstep(0.0, 0.08, life);
                            float osc = sin(dr * 46.0);
                            float amp = env * (layer == 0 ? 1.0 : 0.72);
                            vec2 rDir = d / max(r, 0.002);
                            grad += rDir * (osc * amp * 0.72);
                            rippleCrest = max(rippleCrest, abs(osc) * amp);
                        }
                        return grad;
                    }

                    // Real-world waxed clearcoat water beads + dual-phase gravity/airflow downhill sliding rivulets
                    // Returns tangent-plane normal gradient (xy) and outputs bead coverage mask
                    vec2 evalPaintWaterFilm(vec3 localPos, vec3 localN, vec3 worldN, vec3 carVelW, float timeSec, out float beadMask, out float rippleCrest) {
                        vec3 wN = normalize(worldN);
                        float upMask = smoothstep(0.28, 0.68, wN.y);
                        float topMask = smoothstep(0.26, 0.65, abs(localN.y));

                        // Compute exact surface-tangent gravity + aerodynamic airflow in car-local XZ / side space
                        vec3 aeroW = -carVelW;
                        float speedMs = length(carVelW);
                        // In local space (car nose = -Z, rear = +Z, up = +Y):
                        // Gravity pulls down local slope; airflow pushes backward (+Z) proportional to v^2!
                        vec3 lN = normalize(localN);
                        vec3 rawForceL = vec3(0.0, -0.92, 0.0) + vec3(0.0, 0.0, clamp(speedMs * speedMs * 0.0055, 0.0, 4.2));
                        vec3 surfFlowL = rawForceL - lN * dot(rawForceL, lN);
                        float flowSpd = clamp(length(surfFlowL), 0.05, 3.6);

                        // Dual-phase flow crossfade (zero stretching over arbitrary time!)
                        float ph0 = fract(timeSec * 0.24);
                        float ph1 = fract(timeSec * 0.24 + 0.5);
                        float w0 = 1.0 - abs(2.0 * ph0 - 1.0);
                        float w1 = 1.0 - w0;

                        vec2 gradSum = vec2(0.0);
                        float maskSum = 0.0;

                        // 1. Sliding heavy gravity/airflow beads with thin glossy trailing rivulet tracks
                        vec2 baseCoord = mix(vec2(localPos.z + localPos.x * 0.45, localPos.y), localPos.xz, topMask);
                        vec2 flow2D = mix(vec2(surfFlowL.z, surfFlowL.y), surfFlowL.xz, topMask);
                        float f2Len = length(flow2D);
                        vec2 flowDir2 = (f2Len > 0.001) ? (flow2D / f2Len) : vec2(0.0, -1.0);
                        vec2 flowPerp2 = vec2(-flowDir2.y, flowDir2.x);

                        for (int ph = 0; ph < 2; ph++) {
                            float phase = (ph == 0) ? ph0 : ph1;
                            float pw = (ph == 0) ? w0 : w1;
                            vec2 slideUv = (baseCoord - flow2D * (phase * 0.19)) * 22.0;
                            vec2 cid = floor(slideUv);
                            vec2 cf = fract(slideUv) - 0.5;
                            vec2 rnd = hash22Paint(cid + float(ph) * 41.7);
                            if (rnd.x < 0.34) continue;
                            // Organic sinusoidal stick-slip meander perpendicular to downhill slope
                            float meander = sin(phase * 10.5 + rnd.y * 6.283) * 0.065;
                            vec2 cOff = cf - (rnd - 0.5) * 0.42 - flowPerp2 * meander;
                            float along = dot(cOff, flowDir2);
                            float across = dot(cOff, flowPerp2);
                            float elong = clamp(1.0 + flowSpd * 0.42, 1.0, 2.15);
                            // Teardrop head (along > 0 = plump nose, along < 0 = tapering wet wake!)
                            float taper = mix(1.0, 1.48, smoothstep(0.05, -0.35, along));
                            vec2 shaped = vec2(across * taper, along / elong);
                            float dist = length(shaped);
                            float rad = 0.14 + 0.11 * fract(rnd.x * 19.3);
                            float dm = smoothstep(rad, rad * 0.18, dist);
                            // Thin wet rivulet trail right behind the moving bead
                            float trail = smoothstep(rad * 0.48, rad * 0.12, abs(across))
                                        * smoothstep(-rad * 2.4, -rad * 0.15, along)
                                        * smoothstep(0.08, -0.05, along) * 0.42;
                            float totalM = max(dm, trail) * pw;
                            vec2 localG = (cOff / max(rad, 0.001)) * dm * pw * 0.92;
                            localG += flowPerp2 * sign(across) * trail * pw * 0.38;
                            gradSum += localG;
                            maskSum = max(maskSum, totalM);
                        }

                        // 2. Clinging hydrophobic micro-beads on waxed clearcoat (sharp tiny specular domes!)
                        vec2 microUv = baseCoord * 64.0;
                        vec2 mId = floor(microUv);
                        vec2 mF = fract(microUv) - 0.5;
                        vec2 mR = hash22Paint(mId + 87.3);
                        if (mR.x > 0.32) {
                            vec2 mOff = mF - (mR - 0.5) * 0.48;
                            float mRad = 0.11 + 0.10 * fract(mR.y * 17.7);
                            float mD = length(mOff);
                            float mM = smoothstep(mRad, mRad * 0.22, mD);
                            gradSum += (mOff / max(mRad, 0.001)) * mM * 0.52;
                            maskSum = max(maskSum, mM * 0.65);
                        }

                        // 3. Expanding concentric raindrop impact ripples ONLY on upward-facing exposed panels!
                        rippleCrest = 0.0;
                        if (upMask > 0.02) {
                            vec2 ripGrad = evalPaintImpactRipples(localPos.xz, timeSec, rippleCrest);
                            gradSum += ripGrad * upMask * 0.85;
                            rippleCrest *= upMask;
                        }

                        beadMask = clamp(maskSum, 0.0, 1.0);
                        return clamp(gradSum, vec2(-1.15), vec2(1.15));
                    }`
                )
                .replace(
                    '#include <clearcoat_normal_fragment_maps>',
                    /* glsl */`#include <clearcoat_normal_fragment_maps>
                    vec3 paintViewN = normalize(normal);
                    vec3 paintViewD = normalize(vViewPosition);
                    float paintNdv = clamp(abs(dot(paintViewN, paintViewD)), 0.0, 1.0);

                    // Deep liquid-ruby automotive Fresnel flop: rich dark-crimson edges + golden-hour grazing reflection ribbon
                    float flopLobe = pow(1.0 - paintNdv, 2.0) * smoothstep(0.06, 0.78, paintNdv);
                    float skyRimLobe = pow(1.0 - paintNdv, 3.6);
                    vec3 coreColor = diffuseColor.rgb * mix(0.46, 0.98, pow(paintNdv, 0.72));
                    vec3 warmPearlFlop = diffuseColor.rgb * mix(vec3(1.16, 1.04, 0.90), vec3(1.28, 0.96, 0.68), uSunsetMix);
                    vec3 rimTint = mix(vec3(0.72, 0.84, 1.0), vec3(1.0, 0.58, 0.22), clamp(uSunsetMix, 0.0, 1.0));
                    diffuseColor.rgb = mix(coreColor, warmPearlFlop, flopLobe * 0.28);
                    diffuseColor.rgb = mix(diffuseColor.rgb, mix(diffuseColor.rgb, rimTint, 0.34), skyRimLobe * (0.14 + 0.18 * uCinemaGrade + 0.08 * uSunsetMix));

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
                    diffuseColor.rgb *= mix(1.0, 0.86, clamp(uWetness, 0.0, 1.0) * 0.55);

                    #ifdef USE_CLEARCOAT
                    vec2 peelGrad = evalClearcoatPeelGrad(vPaintLocalPos.xz * 6.5 + vPaintLocalPos.xy * 4.5);
                    clearcoatNormal = normalize(clearcoatNormal + vec3(peelGrad * 0.0085, 0.0));
                    if (uWetness > 0.45) {
                        float dropMask = 0.0;
                        float ripCrest = 0.0;
                        vec2 waterGrad = evalPaintWaterFilm(vPaintLocalPos, vPaintLocalNormal, vPaintWorldNormal, uCarVelWorld, uTime, dropMask, ripCrest);
                        float wetR = clamp((uWetness - 0.45) / 0.55, 0.0, 1.0);
                        // Distance anti-aliasing prevents far-away sparkling aliasing while keeping close-ups razor crisp!
                        float rainAa = 1.0 - smoothstep(0.35, 1.35, length(fwidth(vPaintLocalPos.xz * 26.0)));
                        float amp = wetR * (0.46 * rainAa + 0.12);
                        // Build world-tangent perturbation and rotate into view space for true physical sky/light ripples!
                        vec3 wN = normalize(vPaintWorldNormal);
                        vec3 refAxis = (abs(wN.y) > 0.72) ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
                        vec3 wT = normalize(cross(refAxis, wN));
                        vec3 wB = normalize(cross(wN, wT));
                        vec3 worldPerturb = (wT * waterGrad.x + wB * waterGrad.y) * amp;
                        vec3 viewPerturb = mat3(viewMatrix) * worldPerturb;
                        clearcoatNormal = normalize(clearcoatNormal + viewPerturb);
                        // Delicate physical specular lift on capillary ripple crests & bead rims (zero chalky white spots!)
                        diffuseColor.rgb += vec3(0.05, 0.06, 0.08) * (ripCrest * 0.35 + dropMask * 0.08) * wetR * rainAa;
                    }
                    #endif`
                )
                .replace(
                    '#include <lights_physical_fragment>',
                    /* glsl */`#include <lights_physical_fragment>
                    #ifdef USE_CLEARCOAT
                        material.clearcoat = clamp(mix(material.clearcoat, 1.0, uWetness * 0.65), 0.0, 1.0);
                        material.clearcoatRoughness = mix(material.clearcoatRoughness, 0.009, clamp(uWetness, 0.0, 1.0) * 0.85);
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

        const uCockpitView = { value: 0.0 };
        const uCarInvMatrix = { value: new THREE.Matrix4() };
        const uWiperSweep = { value: 0.0 };
        const uWiperActive = { value: 0.0 };
        const uWiperDir = { value: 1.0 };
        const tScene = { value: null };
        const tWindshieldDrops = { value: null };
        const uHasDropMap = { value: 0.0 };
        const uRefractActive = { value: 0.0 };
        const uResolution = { value: new THREE.Vector2(1440, 900) };

        mat.userData.uTime = sharedUniforms.uTime;
        mat.userData.uWetness = sharedUniforms.uWetness;
        mat.userData.uWindStrength = sharedUniforms.uWindStrength;
        mat.userData.uSunsetMix = sharedUniforms.uSunsetMix;
        mat.userData.uNightMix = sharedUniforms.uNightMix;
        mat.userData.uCockpitView = uCockpitView;
        mat.userData.uCarInvMatrix = uCarInvMatrix;
        mat.userData.uWiperSweep = uWiperSweep;
        mat.userData.uWiperActive = uWiperActive;
        mat.userData.uWiperDir = uWiperDir;
        mat.userData.tScene = tScene;
        mat.userData.tWindshieldDrops = tWindshieldDrops;
        mat.userData.uHasDropMap = uHasDropMap;
        mat.userData.uRefractActive = uRefractActive;
        mat.userData.uResolution = uResolution;
        mat.userData.shaderKey = 'apex_car_glass_v6';

        mat.customProgramCacheKey = () => 'apex_car_glass_v6';
        mat.onBeforeCompile = (shader) => {
            shader.uniforms.uTime = sharedUniforms.uTime;
            shader.uniforms.uWetness = sharedUniforms.uWetness;
            shader.uniforms.uWindStrength = sharedUniforms.uWindStrength;
            shader.uniforms.uSunsetMix = sharedUniforms.uSunsetMix;
            shader.uniforms.uNightMix = sharedUniforms.uNightMix;
            shader.uniforms.uCockpitView = uCockpitView;
            shader.uniforms.uCarInvMatrix = uCarInvMatrix;
            shader.uniforms.uWiperSweep = uWiperSweep;
            shader.uniforms.uWiperActive = uWiperActive;
            shader.uniforms.uWiperDir = uWiperDir;
            shader.uniforms.tScene = tScene;
            shader.uniforms.tWindshieldDrops = tWindshieldDrops;
            shader.uniforms.uHasDropMap = uHasDropMap;
            shader.uniforms.uRefractActive = uRefractActive;
            shader.uniforms.uResolution = uResolution;

            shader.vertexShader = shader.vertexShader
                .replace(
                    '#include <common>',
                    /* glsl */`#include <common>
                    uniform mat4 uCarInvMatrix;
                    varying vec3 vGlassLocalPos;
                    varying vec3 vGlassChassisPos;
                    varying vec3 vGlassWorldNormal;`
                )
                .replace(
                    '#include <project_vertex>',
                    /* glsl */`#include <project_vertex>
                    vGlassLocalPos = transformed;
                    vec4 glassWp = vec4(transformed, 1.0);
                    #ifdef USE_INSTANCING
                        glassWp = instanceMatrix * glassWp;
                    #endif
                    glassWp = modelMatrix * glassWp;
                    vGlassChassisPos = (uCarInvMatrix * glassWp).xyz;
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
                    uniform float uCockpitView;
                    uniform float uWiperSweep;
                    uniform float uWiperActive;
                    uniform float uWiperDir;
                    uniform sampler2D tScene;
                    uniform sampler2D tWindshieldDrops;
                    uniform float uHasDropMap;
                    uniform float uRefractActive;
                    uniform vec2 uResolution;
                    varying vec3 vGlassLocalPos;
                    varying vec3 vGlassChassisPos;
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

                    // Grazing cyan-indigo optical polarizer tint (crystal-clear in 1st-person cockpit — zero milky haze!)
                    vec3 polarCyan = vec3(0.06, 0.24, 0.36);
                    vec3 polarIndigo = vec3(0.24, 0.16, 0.48);
                    vec3 polarTint = mix(polarCyan, polarIndigo, smoothstep(0.15, 0.90, glassFresnel));
                    float extTintAmt = mix(0.32 + glassFresnel * 0.56, 0.05 + glassFresnel * 0.16, uCockpitView);
                    diffuseColor.rgb = mix(diffuseColor.rgb, polarTint, extTintAmt);
                    float extAlpha = clamp(diffuseColor.a * mix(0.76, 1.48, glassFresnel), 0.18, 0.84);
                    float cockpitAlpha = clamp(diffuseColor.a * mix(0.20, 0.56, glassFresnel), 0.03, 0.18);
                    diffuseColor.a = mix(extAlpha, cockpitAlpha, uCockpitView);

                    vec2 gDropNormal = vec2(0.0);
                    float gDropThick = 0.0;
                    float gMistFilm = 0.0;

                    if (uWetness > 0.44) {
                        float wetGlass = clamp((uWetness - 0.44) / 0.56, 0.0, 1.0);
                        bool onWindshield = (vGlassChassisPos.z < -0.22 && vGlassChassisPos.z > -1.24 && vGlassChassisPos.y > 0.74);

                        if (onWindshield && uHasDropMap > 0.5) {
                            // Sample Driveclub GPU persistent droplet normal/thickness/mist FBO (full cowl-to-roof UV!)
                            float wx = vGlassChassisPos.x;
                            float wy = (vGlassChassisPos.y - 0.822) * 0.401 + (vGlassChassisPos.z + 1.118) * 0.916;
                            vec2 wUv = clamp(vec2((wx + 0.74) / 1.48, (wy + 0.04) / 0.96), vec2(0.002), vec2(0.998));
                            vec4 dSample = texture2D(tWindshieldDrops, wUv);
                            gDropNormal = dSample.rg * wetGlass;
                            gDropThick = clamp(dSample.b * wetGlass, 0.0, 1.35);
                            gMistFilm = clamp(dSample.a * wetGlass, 0.0, 1.0);

                            // Fine pinpoint dew/micro-bead sparkle on unwiped wet film (aspect-compensated for raked glass!)
                            if (gMistFilm > 0.08) {
                                vec2 mUv = wUv * vec2(175.0, 56.0);
                                vec2 mId = floor(mUv);
                                vec2 mF = fract(mUv) - 0.5;
                                vec2 mR = hash22Glass(mId + 19.3);
                                if (mR.x > 0.44) {
                                    vec2 mOff = mF - (mR - 0.5) * 0.46;
                                    float mRad = 0.13 + 0.11 * fract(mR.y * 17.1);
                                    float mLen = length(mOff);
                                    float mM = smoothstep(mRad, mRad * 0.20, mLen) * gMistFilm;
                                    gDropNormal += (mOff / max(mRad, 0.001)) * mM * 0.36;
                                    gDropThick = max(gDropThick, mM * 0.42);
                                }
                            }
                        } else {
                            // Side windows & rear decklid glass: aerodynamic wind-sheared beads
                            vec2 gGrad = vec2(0.0);
                            float gMaskMax = 0.0;
                            for (int gl = 0; gl < 2; gl++) {
                                float fgl = float(gl);
                                vec2 gUv = vec2((vGlassLocalPos.z * 26.0 - uTime * (0.45 + uWindStrength * 0.95)), vGlassLocalPos.y * (18.0 + fgl * 18.0) + uTime * 0.22);
                                vec2 gId = floor(gUv);
                                vec2 gF = fract(gUv) - 0.5;
                                vec2 gRnd = hash22Glass(gId + fgl * 29.1);
                                if (gRnd.x < 0.34) continue;
                                vec2 gOff = vec2((gF.x - (gRnd.x - 0.5) * 0.45) * 1.4, gF.y - (gRnd.y - 0.5) * 0.45);
                                float gRad = (gl == 0 ? 0.16 : 0.11) + 0.08 * fract(gRnd.x * 19.7);
                                float gM = smoothstep(gRad, gRad * 0.20, length(gOff));
                                gGrad += (gOff / max(gRad, 0.001)) * gM * (gl == 0 ? 0.85 : 0.50);
                                gMaskMax = max(gMaskMax, gM);
                            }
                            gDropNormal = gGrad * wetGlass;
                            gDropThick = gMaskMax * wetGlass * 0.72;
                            gMistFilm = wetGlass * 0.35;
                        }

                        #ifdef USE_CLEARCOAT
                        clearcoatNormal = normalize(clearcoatNormal + vec3(gDropNormal * 0.55, 0.0));
                        #endif
                    }`
                )
                .replace(
                    '#include <opaque_fragment>',
                    /* glsl */`vec3 glassSky = mix(vec3(0.55, 0.78, 1.0), vec3(1.0, 0.62, 0.36), clamp(uSunsetMix, 0.0, 1.0));
                    glassSky = mix(glassSky, vec3(0.14, 0.20, 0.34), clamp(uNightMix, 0.0, 1.0));
                    float skyLift = pow(1.0 - clamp(abs(dot(normalize(normal), normalize(vViewPosition))), 0.0, 1.0), 3.4);
                    float upLift = smoothstep(-0.2, 0.85, vGlassWorldNormal.y);
                    outgoingLight += glassSky * skyLift * (0.14 + 0.16 * upLift);

                    // TRUE LIVE SCENE OPTICAL DROPLET REFRACTION + VIEW-AWARE CRYSTAL-CLEAR EXTERIOR WATER BEADS!
                    if (uRefractActive > 0.5 && uWetness > 0.44) {
                        vec2 screenUv = gl_FragCoord.xy / max(uResolution, vec2(1.0));
                        // Smoothly saturate combined droplet normal to unit hemisphere (eliminates black normal-overlap explosions!)
                        float rawNLen = length(gDropNormal);
                        float satLen = rawNLen / (1.0 + rawNLen * 0.45);
                        vec2 nDir = (rawNLen > 0.001) ? (gDropNormal / rawNLen) : vec2(0.0, 1.0);
                        vec2 nClamped = nDir * satLen;
                        float dropCov = smoothstep(0.045, 0.24, gDropThick);

                        // 1. Subtle blurred condensation film ONLY on unwiped wet glass (crystal-clear inside wiped wiper arc!)
                        float mistCov = smoothstep(0.16, 0.94, gMistFilm) * mix(0.14, 0.48, uCockpitView);
                        vec3 refrCol = outgoingLight;
                        float outA = diffuseColor.a;

                        if (mistCov > 0.01 && dropCov < 0.98) {
                            float blurR = 0.0032 * gMistFilm;
                            vec3 mistBlur = (
                                texture2D(tScene, clamp(screenUv + vec2( blurR,  blurR), 0.002, 0.998)).rgb +
                                texture2D(tScene, clamp(screenUv + vec2(-blurR,  blurR), 0.002, 0.998)).rgb +
                                texture2D(tScene, clamp(screenUv + vec2( blurR, -blurR), 0.002, 0.998)).rgb +
                                texture2D(tScene, clamp(screenUv + vec2(-blurR, -blurR), 0.002, 0.998)).rgb
                            ) * 0.25;
                            vec3 mistTinted = mistBlur * vec3(0.95, 0.97, 1.02) + vec3(0.014, 0.019, 0.028) * gMistFilm;
                            refrCol = mix(outgoingLight, mistTinted, mistCov);
                            outA = max(outA, mistCov * mix(0.32, 0.68, uCockpitView));
                        }

                        // 2. Physically Accurate Liquid Water Beads (separate optical response for Inside Cockpit vs Outside View!)
                        if (dropCov > 0.008) {
                            float edgeRim = smoothstep(0.32, 0.88, satLen);
                            float meniscus = smoothstep(0.55, 0.94, satLen);
                            float domeZ = sqrt(max(0.04, 1.0 - min(satLen * satLen, 0.96)));
                            // Water-air Schlick Fresnel (F0 = 0.02 for IOR 1.333) across curved hemispherical bead!
                            float waterFresnel = 0.02 + 0.98 * pow(1.0 - domeZ, 3.2);

                            // Overcast rain sky / sunset / night environmental dome color reflected on the bead crest
                            vec3 rainSkyTop = mix(vec3(0.44, 0.52, 0.62), vec3(0.96, 0.66, 0.42), clamp(uSunsetMix, 0.0, 1.0));
                            rainSkyTop = mix(rainSkyTop, vec3(0.16, 0.22, 0.34), clamp(uNightMix, 0.0, 1.0));
                            vec3 rainSkyHi  = rainSkyTop * 1.65 + vec3(0.14, 0.16, 0.20);

                            // Crisp optical highlights: upper-left sky specular pinpoint + lower-right inverted internal caustic
                            float topSpec = pow(max(0.0, dot(nDir, normalize(vec2(-0.34, 0.94)))), 10.0) * edgeRim;
                            float botCaustic = pow(max(0.0, dot(nDir, normalize(vec2(0.28, -0.96)))), 3.6) * edgeRim;
                            float upperDome = smoothstep(-0.15, 0.85, nDir.y) * edgeRim;

                            if (uCockpitView > 0.5) {
                                // INSIDE 1ST-PERSON COCKPIT: Driveclub convex optical lens refraction + inverted horizon lensing!
                                vec2 refrVec = -nClamped * (0.022 + 0.010 * min(gDropThick, 1.0));
                                float rCh = texture2D(tScene, clamp(screenUv + refrVec * 1.035, 0.002, 0.998)).r;
                                float gCh = texture2D(tScene, clamp(screenUv + refrVec,         0.002, 0.998)).g;
                                float bCh = texture2D(tScene, clamp(screenUv + refrVec * 0.965, 0.002, 0.998)).b;
                                vec3 beadRefr = vec3(rCh, gCh, bCh);

                                // Subtle dark top meniscus contact ring + bright focused lower caustic + jewel pinpoint glint
                                vec3 beadLit = beadRefr * (1.03 - meniscus * 0.16);
                                beadLit = mix(beadLit, rainSkyTop * 0.85 + beadRefr * 0.45, waterFresnel * 0.28);
                                beadLit += (beadRefr * 0.38 + rainSkyTop * 0.22) * botCaustic;
                                beadLit += rainSkyHi * topSpec * 0.42;

                                refrCol = mix(refrCol, beadLit, dropCov);
                                outA = max(outA, dropCov * 0.92);
                            } else {
                                // OUTSIDE CAR VIEW: Crystal-clear transparent water beads reflecting bright sky/lights (ZERO black/muddy stains!)
                                vec2 refrVec = -nClamped * (0.0065 + 0.0030 * min(gDropThick, 1.0));
                                vec3 bgClean = texture2D(tScene, clamp(screenUv + refrVec, 0.002, 0.998)).rgb;
                                // Blend clean refracted interior with crisp IOR-1.33 hemispherical sky reflection + sparkling crest
                                vec3 beadExt = bgClean * (1.0 - meniscus * 0.12);
                                beadExt = mix(beadExt, rainSkyTop * 1.15, clamp(waterFresnel * 0.58 + upperDome * 0.26, 0.0, 0.78));
                                beadExt += rainSkyHi * topSpec * 0.72;
                                beadExt += (bgClean * 0.26 + rainSkyTop * 0.34) * botCaustic;

                                refrCol = mix(refrCol, beadExt, dropCov);
                                outA = max(outA, dropCov * 0.78);
                            }
                        }

                        outgoingLight = refrCol;
                        diffuseColor.a = clamp(outA, 0.03, 0.96);
                    }
                    #include <opaque_fragment>`
                );
        };

        registeredMaterials.add(mat);
        return mat;
    }

    // ------------------------------------------------------------------------
    // B2B. LIVE REAL-TIME AUTOMOTIVE MIRROR MATERIAL (apex_live_mirror_v1)
    // ------------------------------------------------------------------------
    function createLiveMirrorMaterial({
        isExterior = false,
        cropRect = [0.22, 0.78, 0.22, 0.80]
    } = {}) {
        const uMirrorMap = { value: null };
        const uMirrorActive = { value: 0.0 };
        const uCropRect = { value: new THREE.Vector4(cropRect[0], cropRect[1], cropRect[2], cropRect[3]) };
        const uIsExterior = { value: isExterior ? 1.0 : 0.0 };

        const mat = new THREE.ShaderMaterial({
            name: isExterior ? 'ApexWingMirrorGlass' : 'ApexRearViewMirrorGlass',
            uniforms: {
                tMirror: uMirrorMap,
                uMirrorActive,
                uCropRect,
                uIsExterior,
                uTime: sharedUniforms.uTime,
                uWetness: sharedUniforms.uWetness,
                uWindStrength: sharedUniforms.uWindStrength,
                uSunsetMix: sharedUniforms.uSunsetMix,
                uNightMix: sharedUniforms.uNightMix,
                uSunDir: sharedUniforms.uSunDir
            },
            vertexShader: /* glsl */`
                varying vec2 vUv;
                varying vec3 vWorldPos;
                varying vec3 vWorldNormal;
                void main() {
                    vUv = uv;
                    vec4 wp = modelMatrix * vec4(position, 1.0);
                    vWorldPos = wp.xyz;
                    vWorldNormal = normalize(mat3(modelMatrix) * normal);
                    gl_Position = projectionMatrix * viewMatrix * wp;
                }
            `,
            fragmentShader: /* glsl */`
                uniform sampler2D tMirror;
                uniform float uMirrorActive;
                uniform vec4 uCropRect;
                uniform float uIsExterior;
                uniform float uTime;
                uniform float uWetness;
                uniform float uWindStrength;
                uniform float uSunsetMix;
                uniform float uNightMix;
                uniform vec3 uSunDir;

                varying vec2 vUv;
                varying vec3 vWorldPos;
                varying vec3 vWorldNormal;

                vec2 hash22Mir(vec2 p) {
                    vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
                    p3 += dot(p3, p3.yzx + 33.33);
                    return fract((p3.xx + p3.yz) * p3.zy);
                }

                // Dual-scale hydrophobic beads on exterior wing mirrors during Rain
                vec2 evalMirrorRainDrops(vec2 uv, float timeSec, float windStr, out float dropMask, out float glint) {
                    vec2 grad = vec2(0.0);
                    dropMask = 0.0;
                    glint = 0.0;
                    for (int k = 0; k < 2; k++) {
                        float fk = float(k);
                        vec2 scale = (k == 0) ? vec2(11.0, 6.5) : vec2(24.0, 14.0);
                        float driftX = (k == 0 ? 0.14 : 0.03) * (0.35 + windStr * 0.9);
                        float fallY = (k == 0 ? 0.24 : 0.05) + windStr * 0.18;
                        vec2 p = uv * scale + vec2(-timeSec * driftX, timeSec * fallY);
                        vec2 id = floor(p);
                        vec2 f = fract(p) - 0.5;
                        vec2 r = hash22Mir(id + fk * 43.7);
                        if (r.x < 0.30) continue;
                        vec2 off = f - (r - 0.5) * 0.48;
                        off.y *= (k == 0 ? 1.25 : 1.0);
                        float rad = (k == 0 ? 0.17 : 0.12) + 0.09 * fract(r.x * 13.7);
                        float d = length(off);
                        float m = smoothstep(rad, rad * 0.18, d);
                        grad += (off / max(rad, 0.001)) * m * (k == 0 ? 1.0 : 0.58);
                        dropMask = max(dropMask, m * (k == 0 ? 1.0 : 0.65));
                        float cres = pow(max(0.0, dot(off / max(d, 0.001), normalize(vec2(-0.35, -0.94)))), 2.4);
                        glint += m * cres * smoothstep(rad * 0.22, rad * 0.85, d) * (k == 0 ? 0.36 : 0.20);
                    }
                    return grad;
                }

                // Crisp chrome reflection fallback when live mirror render target is disabled
                vec3 evalChromeFallback(vec3 reflDir) {
                    float ry = clamp(reflDir.y, -1.0, 1.0);
                    vec3 dayZenith = vec3(0.24, 0.48, 0.86);
                    vec3 dayHoriz  = vec3(0.76, 0.84, 0.92);
                    vec3 sunZenith = vec3(0.18, 0.22, 0.42);
                    vec3 sunHoriz  = vec3(0.95, 0.52, 0.26);
                    vec3 ngtZenith = vec3(0.02, 0.04, 0.09);
                    vec3 ngtHoriz  = vec3(0.08, 0.12, 0.20);

                    vec3 zen = mix(dayZenith, sunZenith, clamp(uSunsetMix, 0.0, 1.0));
                    vec3 hor = mix(dayHoriz, sunHoriz, clamp(uSunsetMix, 0.0, 1.0));
                    zen = mix(zen, ngtZenith, clamp(uNightMix, 0.0, 1.0));
                    hor = mix(hor, ngtHoriz, clamp(uNightMix, 0.0, 1.0));

                    vec3 sky = mix(hor, zen, pow(max(0.0, ry), 0.55));
                    vec3 ground = mix(vec3(0.12, 0.13, 0.15), vec3(0.03, 0.035, 0.045), clamp(uNightMix, 0.0, 1.0));
                    vec3 col = mix(ground, sky, smoothstep(-0.04, 0.05, ry));

                    float sunDot = max(0.0, dot(normalize(reflDir), normalize(uSunDir)));
                    vec3 sunCol = mix(vec3(1.4, 1.35, 1.2), vec3(1.9, 0.85, 0.35), clamp(uSunsetMix, 0.0, 1.0));
                    col += sunCol * pow(sunDot, 48.0) * (1.0 - uNightMix * 0.85);
                    return col;
                }

                void main() {
                    vec3 V = normalize(cameraPosition - vWorldPos);
                    vec3 N = normalize(vWorldNormal);
                    if (!gl_FrontFacing) N = -N;
                    vec3 R = reflect(-V, N);
                    float ndv = clamp(dot(N, V), 0.0, 1.0);
                    float fresnel = pow(1.0 - ndv, 3.2);

                    vec2 centered = vUv * 2.0 - 1.0;
                    float edgeDist = min(min(vUv.x, 1.0 - vUv.x), min(vUv.y, 1.0 - vUv.y));
                    float bevelMask = smoothstep(0.0, 0.026, edgeDist);

                    vec2 mirUv = vUv;
                    if (uIsExterior > 0.5) {
                        mirUv = 0.5 + centered * (0.48 + 0.035 * dot(centered, centered));
                    }

                    // Panoramic horizontal flip: driver-LEFT (vUv.x=0) maps to right side of backward camera (1.0 - panU)
                    float panU = mix(uCropRect.x, uCropRect.y, clamp(mirUv.x, 0.0, 1.0));
                    float panV = mix(uCropRect.z, uCropRect.w, clamp(mirUv.y, 0.0, 1.0));
                    vec2 sampleUv = vec2(1.0 - panU, panV);

                    float dropMask = 0.0;
                    float dropGlint = 0.0;
                    float wetExt = uIsExterior * smoothstep(0.44, 0.95, clamp(uWetness, 0.0, 1.0));
                    if (wetExt > 0.01) {
                        vec2 dGrad = evalMirrorRainDrops(vUv, uTime, uWindStrength, dropMask, dropGlint);
                        sampleUv += dGrad * 0.024 * wetExt;
                    }
                    sampleUv = clamp(sampleUv, vec2(0.004), vec2(0.996));

                    vec3 reflCol;
                    if (uMirrorActive > 0.5) {
                        reflCol = texture2D(tMirror, sampleUv).rgb;
                    } else {
                        reflCol = evalChromeFallback(R);
                    }

                    // Automotive silver-blue mirror coating (~82% physical reflectance) & electrochromic night/rain anti-glare
                    vec3 glassTint = mix(vec3(0.84, 0.87, 0.91), vec3(0.78, 0.85, 0.90), uIsExterior);
                    float dimFactor = max(clamp(uNightMix, 0.0, 1.0), smoothstep(0.45, 0.95, clamp(uWetness, 0.0, 1.0)) * 0.55);
                    float autoDim = mix(1.0, 0.72, dimFactor * (1.0 - uIsExterior * 0.35));
                    vec3 col = reflCol * glassTint * autoDim;

                    if (wetExt > 0.01) {
                        vec3 glintCol = mix(vec3(0.85, 0.92, 1.0), vec3(1.0, 0.72, 0.45), clamp(uSunsetMix, 0.0, 1.0));
                        col *= mix(1.0, 0.84, dropMask * 0.35 * wetExt);
                        col += glintCol * dropGlint * wetExt * 0.85;
                    }

                    // Subtle glass top-coat Fresnel highlight & dark beveled glass rim
                    vec3 sheenCol = mix(vec3(0.55, 0.68, 0.85), vec3(0.95, 0.58, 0.32), clamp(uSunsetMix, 0.0, 1.0));
                    sheenCol = mix(sheenCol, vec3(0.10, 0.16, 0.28), clamp(uNightMix, 0.0, 1.0));
                    col += sheenCol * fresnel * 0.14;
                    col *= mix(0.28, 1.0, bevelMask);

                    gl_FragColor = vec4(col, 1.0);
                    #include <tonemapping_fragment>
                    #include <colorspace_fragment>
                }
            `,
            side: THREE.DoubleSide
        });

        mat.userData.tMirror = uMirrorMap;
        mat.userData.uMirrorActive = uMirrorActive;
        mat.userData.uCropRect = uCropRect;
        mat.userData.shaderKey = 'apex_live_mirror_v1';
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
        mat.userData.uPlanarReflTex = sharedUniforms.uPlanarReflTex;
        mat.userData.shaderKey = 'apex_wet_asphalt_v4';

        mat.customProgramCacheKey = () => (puddleMap ? 'apex_wet_asphalt_tex_v5' : 'apex_wet_asphalt_proc_v5');
        mat.onBeforeCompile = (shader) => {
            shader.uniforms.uTime = sharedUniforms.uTime;
            shader.uniforms.uWetness = sharedUniforms.uWetness;
            shader.uniforms.uSunsetMix = sharedUniforms.uSunsetMix;
            shader.uniforms.uNightMix = sharedUniforms.uNightMix;
            shader.uniforms.uPuddleMap = puddleUniform;
            shader.uniforms.uHasPuddleMap = { value: puddleMap ? 1.0 : 0.0 };
            shader.uniforms.uPlanarReflTex = sharedUniforms.uPlanarReflTex;
            shader.uniforms.uPlanarReflMatrix = sharedUniforms.uPlanarReflMatrix;
            shader.uniforms.uPlanarReflActive = sharedUniforms.uPlanarReflActive;
            shader.uniforms.uPlanarReflY = sharedUniforms.uPlanarReflY;
            shader.uniforms.uPlanarReflStrength = sharedUniforms.uPlanarReflStrength;

            shader.vertexShader = shader.vertexShader
                .replace(
                    '#include <common>',
                    /* glsl */`#include <common>
                    uniform mat4 uPlanarReflMatrix;
                    varying vec3 vAsphaltWorldPos;
                    varying vec2 vAsphaltUv;
                    varying vec4 vPlanarReflUv;`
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
                    vAsphaltWorldPos = asphaltWp.xyz;
                    vPlanarReflUv = uPlanarReflMatrix * asphaltWp;`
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
                    uniform sampler2D uPlanarReflTex;
                    uniform float uPlanarReflActive;
                    uniform float uPlanarReflY;
                    uniform float uPlanarReflStrength;
                    varying vec3 vAsphaltWorldPos;
                    varying vec2 vAsphaltUv;
                    varying vec4 vPlanarReflUv;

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
                        // 4-octave Lagarde multi-scale raindrop ripples (macro impact + secondary capillary waves + fine drizzle)
                        // Computed purely in world-space shader normals & planar reflection refraction — ZERO flat round stickers!
                        for (int k = 0; k < 4; k++) {
                            float fk = float(k);
                            float freq = (k == 0) ? 1.85 : ((k == 1) ? 3.25 : ((k == 2) ? 5.60 : 8.80));
                            vec2 rotP = (k == 1 || k == 3)
                                ? mat2(0.76, -0.65, 0.65, 0.76) * worldXZ
                                : worldXZ;
                            vec2 grid = rotP * freq;
                            vec2 cell = floor(grid);
                            vec2 fracUv = fract(grid) - 0.5;
                            float seed = hashAsphalt(cell + fk * 43.17);
                            // Duty-cycle sparsity: only ~65% of cells actively ripple at once so drops never form grids
                            if (seed < 0.28) continue;
                            float lifeRate = 0.95 + fract(seed * 7.3) * 0.85 + fk * 0.22;
                            float phase = fract(timeSec * lifeRate + seed * 11.4);
                            vec2 center = (vec2(hashAsphalt(cell + 13.7 + fk), hashAsphalt(cell + 71.3 - fk)) - 0.5) * 0.62;
                            vec2 d = fracUv - center;
                            float r = length(d);
                            float waveR = phase * (0.44 - fk * 0.03);
                            float band = abs(r - waveR);
                            // Primary crest + subtle trailing capillary echo inside the impact radius
                            float env = exp(-band * (26.0 + fk * 10.0)) * (1.0 - phase) * (1.0 - phase) * smoothstep(0.0, 0.06, phase);
                            float wave = sin((r - waveR) * (64.0 + fk * 26.0)) * env;
                            float trail = exp(-abs(r - waveR * 0.68) * (34.0 + fk * 12.0)) * sin((r - waveR * 0.68) * 92.0) * (1.0 - phase) * 0.32;
                            float weight = (k == 0) ? 1.0 : ((k == 1) ? 0.72 : ((k == 2) ? 0.45 : 0.28));
                            vec2 dir = (k == 1 || k == 3)
                                ? mat2(0.76, 0.65, -0.65, 0.76) * (d / max(r, 0.001))
                                : (d / max(r, 0.001));
                            grad += dir * (wave + trail) * weight;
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
                    float rubberDarken = grooveMask * (0.12 + 0.15 * brakeZonePatch);

                    // Soften repetitive texture grid contrast gently while injecting rich organic aggregate
                    float avgLum = dot(diffuseColor.rgb, vec3(0.3333));
                    diffuseColor.rgb = mix(vec3(avgLum), diffuseColor.rgb, 0.68);
                    diffuseColor.rgb *= (0.82 + 0.26 * macroPatch) * (0.89 + 0.20 * microWear) * (0.93 + 0.14 * fineAggregate);
                    diffuseColor.rgb *= (1.0 - rubberDarken);
                    // Deepen evening/sunset asphalt subtly so warm golden highlights & red paint pop dramatically
                    diffuseColor.rgb *= mix(0.92, 0.64, clamp(uSunsetMix * 0.8 + uNightMix * 0.6, 0.0, 1.0));

                    float wetnessClamped = clamp(uWetness, 0.0, 1.0);
                    // Smooth continuous damp sheen for Sunset/Night (0..0.42) — NO milky blotches!
                    float eveningDamp = smoothstep(0.04, 0.42, wetnessClamped);
                    diffuseColor.rgb *= mix(1.0, 0.72, eveningDamp * 0.65);

                    // Standing mirror puddles appear ONLY in genuine rain (> 0.44)
                        float rainMask = smoothstep(0.44, 0.78, wetnessClamped);
                        if (rainMask > 0.01) {
                            float rawPuddle = evalPuddleMask(vAsphaltWorldPos);
                            float puddleThreshold = mix(0.76, 0.35, rainMask);
                            float puddleFactor = smoothstep(puddleThreshold, puddleThreshold + 0.14, rawPuddle) * rainMask;
                            float shoreRing = smoothstep(0.02, 0.26, puddleFactor) * (1.0 - smoothstep(0.32, 0.86, puddleFactor));
                            // Lagarde porosity darkening: water fills asphalt micro-pores, lowering diffuse albedo sharply
                            diffuseColor.rgb *= mix(1.0, 0.48, rainMask);
                            diffuseColor.rgb *= mix(1.0, 0.58, puddleFactor);
                            diffuseColor.rgb *= (1.0 - shoreRing * 0.26);
                        }`
                )
                .replace(
                    '#include <roughnessmap_fragment>',
                    /* glsl */`#include <roughnessmap_fragment>
                    vec2 rotXZR = mat2(0.80, -0.60, 0.60, 0.80) * vAsphaltWorldPos.xz;
                    float patchRough = fbmAsphalt(rotXZR * 0.065);
                    float fineGrainRough = (noiseAsphalt(rotXZR * 18.0) - 0.5) * 0.08;
                    float trackCrossR = clamp(vAsphaltUv.x / 3.5, 0.0, 1.0);
                    float rubberPolished = (exp(-pow((trackCrossR - 0.36) / 0.115, 2.0)) + exp(-pow((trackCrossR - 0.64) / 0.115, 2.0))) * 0.12;
                    roughnessFactor = clamp(roughnessFactor * (0.86 + 0.22 * patchRough) + fineGrainRough - rubberPolished, 0.16, 0.96);

                    float wClampedR = clamp(uWetness, 0.0, 1.0);
                    float eveningDampR = smoothstep(0.04, 0.42, wClampedR);
                    // Broad silky evening asphalt sheen (mirrors golden sun cleanly without cutout blotches)
                    float macroSheen = smoothstep(0.28, 0.72, patchRough);
                    roughnessFactor = mix(roughnessFactor, mix(0.20, 0.46, macroSheen), eveningDampR * 0.78);

                    float rainMaskR = smoothstep(0.44, 0.78, wClampedR);
                    if (rainMaskR > 0.01) {
                        float pRawR = evalPuddleMask(vAsphaltWorldPos);
                        float pThreshR = mix(0.76, 0.36, rainMaskR);
                        float pFactorR = smoothstep(pThreshR, pThreshR + 0.16, pRawR) * rainMaskR;
                        float shoreRingR = smoothstep(0.02, 0.28, pFactorR) * (1.0 - smoothstep(0.34, 0.88, pFactorR));
                        float dampRough = mix(roughnessFactor, min(roughnessFactor, 0.24), rainMaskR);
                        dampRough = mix(dampRough, 0.14, shoreRingR * 0.65);
                        roughnessFactor = mix(dampRough, 0.035, pFactorR);
                    }`
                )
                .replace(
                    '#include <normal_fragment_maps>',
                    /* glsl */`#include <normal_fragment_maps>
                    float wClampedN = clamp(uWetness, 0.0, 1.0);
                    float roadNdv = clamp(abs(dot(normalize(normal), normalize(vViewPosition))), 0.0, 1.0);
                    if (wClampedN > 0.03) {
                        // Grazing Fresnel water film sheen smoothing across damp/wet tarmac
                        float waterFilmFresnel = pow(1.0 - roadNdv, 3.2);
                        roughnessFactor = mix(roughnessFactor, min(roughnessFactor, 0.07), waterFilmFresnel * smoothstep(0.04, 0.50, wClampedN) * 0.72);

                        float rainMaskN = smoothstep(0.44, 0.78, wClampedN);
                        if (rainMaskN > 0.02) {
                            float pRawN = evalPuddleMask(vAsphaltWorldPos);
                            float pThreshN = mix(0.76, 0.36, rainMaskN);
                            float pFactorN = smoothstep(pThreshN, pThreshN + 0.16, pRawN) * rainMaskN;
                            if (pFactorN > 0.02) {
                                // Smooth puddle water surface + fwidth anti-aliasing so distant micro-ripples never buzz
                                float distFadeR = 1.0 - smoothstep(18.0, 75.0, length(vAsphaltWorldPos.xz - cameraPosition.xz));
                                vec3 flatN = mix(normal, nonPerturbedNormal, pFactorN * 0.94);
                                vec2 rippleG = evalRainRippleGrad(vAsphaltWorldPos.xz, uTime) * pFactorN * rainMaskN * (0.14 + 0.18 * distFadeR);
                                vec3 viewRipple = (viewMatrix * vec4(rippleG.x, 0.0, rippleG.y, 0.0)).xyz;
                                normal = normalize(flatN + viewRipple);
                            }
                        }
                    }`
                )
                .replace(
                    '#include <opaque_fragment>',
                    /* glsl */`// Real-time planar track reflection (cars, glowing brake lights, gantry, floodlights & clouds!)
                    if (uPlanarReflActive > 0.5 && vPlanarReflUv.w > 0.001) {
                        float yDelta = abs(vAsphaltWorldPos.y - uPlanarReflY);
                        float planeValid = 1.0 - smoothstep(0.32, 1.15, yDelta);
                        if (planeValid > 0.01) {
                            vec2 projUv = vPlanarReflUv.xy / vPlanarReflUv.w;
                            // Subtle organic tarmac grain distortion (stronger on rough dry patches, crisp in puddles!)
                            float wetR = clamp(uWetness, 0.0, 1.0);
                            float rainMaskP = smoothstep(0.44, 0.78, wetR);
                            float puddleBoost = 0.0;
                            if (rainMaskP > 0.02) {
                                float pRawP = evalPuddleMask(vAsphaltWorldPos);
                                float pThreshP = mix(0.76, 0.36, rainMaskP);
                                puddleBoost = smoothstep(pThreshP, pThreshP + 0.16, pRawP) * rainMaskP;
                            }
                            vec2 rippleRefract = vec2(0.0);
                            if (puddleBoost > 0.02) {
                                float rDistFade = 1.0 - smoothstep(20.0, 82.0, length(vAsphaltWorldPos.xz - cameraPosition.xz));
                                rippleRefract = evalRainRippleGrad(vAsphaltWorldPos.xz, uTime) * (0.011 * puddleBoost * (0.25 + 0.75 * rDistFade));
                            }
                            vec2 microDist = vec2(
                                noiseAsphalt(vAsphaltWorldPos.xz * 2.1) - 0.5,
                                noiseAsphalt(vAsphaltWorldPos.xz * 2.1 + vec2(7.3, 19.1)) - 0.5
                            ) * mix(0.016, 0.0022, puddleBoost) * (0.45 + 0.55 * roughnessFactor);
                            vec2 reflUv = clamp(projUv + microDist + rippleRefract, vec2(0.002), vec2(0.998));
                            float edgeFade = smoothstep(0.0, 0.06, projUv.x) * (1.0 - smoothstep(0.94, 1.0, projUv.x))
                                           * smoothstep(0.0, 0.06, projUv.y) * (1.0 - smoothstep(0.94, 1.0, projUv.y));
                            vec3 reflCol = texture2D(uPlanarReflTex, reflUv).rgb;
                            float ndvP = clamp(abs(dot(normalize(normal), normalize(vViewPosition))), 0.0, 1.0);
                            float fresnelP = 0.04 + 0.96 * pow(1.0 - ndvP, 3.0);
                            float dampLift = max(smoothstep(0.06, 0.42, wetR), clamp(uNightMix * 0.52 + uSunsetMix * 0.58, 0.0, 0.72));
                            float sheenWeight = mix(0.18, 0.60, dampLift);
                            sheenWeight = mix(sheenWeight, 0.86, puddleBoost);
                            float reflMix = clamp(fresnelP * sheenWeight * planeValid * edgeFade * uPlanarReflStrength, 0.0, 0.80);
                            // Soft-knee blend preserves crisp shadows under tires while gleaming with golden sky, gantry & LED floodlight reflections
                            outgoingLight = mix(outgoingLight, reflCol * (0.98 + 0.08 * clamp(uNightMix + uSunsetMix, 0.0, 1.0)), reflMix);
                        }
                    }
                    #include <opaque_fragment>`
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
            roughness: 0.92,
            metalness: 0.0,
            envMapIntensity: 0.28
        });

        mat.userData.uTime = sharedUniforms.uTime;
        mat.userData.uWetness = sharedUniforms.uWetness;
        mat.userData.uNightMix = sharedUniforms.uNightMix;
        mat.userData.uSunsetMix = sharedUniforms.uSunsetMix;
        mat.userData.shaderKey = 'apex_terrain_biome_v3';
        mat.customProgramCacheKey = () => (map ? 'apex_terrain_biome_tex_v3' : 'apex_terrain_biome_proc_v3');

        mat.onBeforeCompile = (shader) => {
            shader.uniforms.uTime = sharedUniforms.uTime;
            shader.uniforms.uWetness = sharedUniforms.uWetness;
            shader.uniforms.uNightMix = sharedUniforms.uNightMix;
            shader.uniforms.uSunsetMix = sharedUniforms.uSunsetMix;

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
                    uniform float uNightMix;
                    uniform float uSunsetMix;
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

                    // Enriched emerald clover & sunlit Tuscan olive palette (zero sandy blowout!)
                    vec3 deepEmerald = vec3(0.46, 0.88, 0.44);
                    vec3 emeraldClover = vec3(0.64, 1.12, 0.54);
                    vec3 sunlitOchre = vec3(0.96, 0.88, 0.50);
                    vec3 soilPatch = vec3(0.76, 0.64, 0.44);

                    float cloverRich = smoothstep(0.22, 0.72, midDetail);
                    vec3 cloverTone = mix(deepEmerald, emeraldClover, cloverRich);
                    float ochreMix = smoothstep(0.48, 0.84, macroBiome) * 0.58;
                    float soilMix = smoothstep(0.68, 0.94, midDetail) * 0.35;
                    vec3 meadowTint = mix(cloverTone, sunlitOchre, ochreMix);
                    meadowTint = mix(meadowTint, soilPatch, soilMix);

                    // De-emphasize repeating UV tile pattern gently and blend multi-scale biome richness
                    float baseLuma = dot(diffuseColor.rgb, vec3(0.3333));
                    vec3 detiledBase = mix(vec3(baseLuma), diffuseColor.rgb, 0.72);
                    diffuseColor.rgb = detiledBase * meadowTint * (0.85 + 0.30 * fineGrain);

                    // Limestone/granite rocky slope exposure on steeper hillside embankments
                    float slope = 1.0 - clamp(abs(vTerrWorldNormal.y), 0.0, 1.0);
                    float rockMask = smoothstep(0.055, 0.26, slope) * smoothstep(2.5, 16.0, vTerrWorldPos.y + midDetail * 5.0);
                    vec3 limestoneRock = vec3(0.24, 0.23, 0.20) * (0.82 + 0.36 * fineGrain);
                    diffuseColor.rgb = mix(diffuseColor.rgb, limestoneRock, rockMask * 0.85);

                    // Gentle drifting macro cloud shadows sweeping across valley & hillsides
                    float cloudNoise = noiseTerr(worldXZ * 0.0055 + vec2(uTime * 0.012, uTime * 0.007));
                    float cloudShadow = 0.83 + 0.17 * smoothstep(0.34, 0.66, cloudNoise);
                    diffuseColor.rgb *= cloudShadow;

                    // Rain wetness gated strictly to actual rain (>0.42) so dry Sunset/Night grass never looks glossy!
                    float rainTerr = smoothstep(0.42, 0.92, clamp(uWetness, 0.0, 1.0));
                    diffuseColor.rgb *= mix(1.0, 0.60, rainTerr * 0.82);
                    diffuseColor.rgb *= mix(1.0, 0.88, clamp(uSunsetMix, 0.0, 1.0));
                    diffuseColor.rgb *= mix(1.0, 0.42, clamp(uNightMix, 0.0, 1.0));`
                )
                .replace(
                    '#include <roughnessmap_fragment>',
                    /* glsl */`#include <roughnessmap_fragment>
                    // Keep grass matte in dry Day/Sunset/Night (prevents sky-mirror cyan/sand blowout!)
                    roughnessFactor = clamp(roughnessFactor, 0.86, 0.98);
                    float rainTerrR = smoothstep(0.42, 0.92, clamp(uWetness, 0.0, 1.0));
                    if (rainTerrR > 0.02) {
                        float mudDamp = smoothstep(0.50, 0.82, noiseTerr(vTerrWorldPos.xz * 0.085));
                        float targetWetRough = mix(0.84, 0.68, mudDamp);
                        roughnessFactor = mix(roughnessFactor, targetWetRough, rainTerrR * 0.72);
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
        mat.userData.uSunsetMix = sharedUniforms.uSunsetMix;
        mat.userData.uNightMix = sharedUniforms.uNightMix;
        mat.userData.uWindStrength = sharedUniforms.uWindStrength;
        mat.userData.uSunDir = sharedUniforms.uSunDir;
        mat.userData.uCustomNormals = uCustomNormals;
        mat.userData.uMipCoverageBoost = uMipCoverageBoost;
        mat.userData.shaderKey = 'apex_foliage_wind_v4';

        mat.customProgramCacheKey = () => {
            const baseKey = prevCacheKey ? prevCacheKey.call(mat) : '';
            const suffix = `apex_foliage_wind_v4_${uCustomNormals.value ? 'cn1' : 'cn0'}_${uMipCoverageBoost.value ? 'mc1' : 'mc0'}`;
            return baseKey ? `${baseKey}|${suffix}` : suffix;
        };

        mat.onBeforeCompile = (shader, renderer) => {
            if (prevOnBeforeCompile) {
                prevOnBeforeCompile.call(mat, shader, renderer);
            }

            shader.uniforms.uTime = sharedUniforms.uTime;
            shader.uniforms.uWetness = sharedUniforms.uWetness;
            shader.uniforms.uSunsetMix = sharedUniforms.uSunsetMix;
            shader.uniforms.uNightMix = sharedUniforms.uNightMix;
            shader.uniforms.uWindStrength = sharedUniforms.uWindStrength;
            shader.uniforms.uSunDir = sharedUniforms.uSunDir;
            shader.uniforms.uCustomNormals = uCustomNormals;
            shader.uniforms.uMipCoverageBoost = uMipCoverageBoost;

            if (shader.vertexShader.includes('#include <common>') && shader.vertexShader.includes('#include <begin_vertex>') && shader.vertexShader.includes('#include <project_vertex>')) {
                shader.vertexShader = shader.vertexShader
                    .replace(
                        '#include <common>',
                        /* glsl */`#include <common>
                        uniform float uTime;
                        uniform float uWindStrength;
                        varying vec3 vFoliageWorldPos;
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
                        vec4 foliageWp = vec4(transformed, 1.0);
                        #ifdef USE_INSTANCING
                            foliageWp = instanceMatrix * foliageWp;
                        #endif
                        vFoliageWorldPos = (modelMatrix * foliageWp).xyz;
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
                        uniform float uSunsetMix;
                        uniform float uNightMix;
                        uniform vec3 uSunDir;
                        uniform bool uCustomNormals;
                        uniform bool uMipCoverageBoost;
                        varying vec3 vFoliageWorldPos;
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

            if (shader.fragmentShader.includes('#include <roughnessmap_fragment>')) {
                shader.fragmentShader = shader.fragmentShader
                    .replace(
                        '#include <roughnessmap_fragment>',
                        /* glsl */`#include <roughnessmap_fragment>
                        float rainLeafR = smoothstep(0.48, 0.98, clamp(uWetness, 0.0, 1.0));
                        if (rainLeafR > 0.02) {
                            roughnessFactor = mix(roughnessFactor, min(roughnessFactor, 0.44), rainLeafR * 0.58);
                        }`
                    );
            }

            if (shader.fragmentShader.includes('#include <lights_fragment_end>')) {
                shader.fragmentShader = shader.fragmentShader
                    .replace(
                        '#include <lights_fragment_end>',
                        /* glsl */`#include <lights_fragment_end>
                        // Grounded matte foliage shading: rich deep emerald crevices vs natural olive sunlit crowns (zero chalky sheen!)
                        float foliageUp = smoothstep(0.10, 0.95, clamp(vFoliageWorldNormal.y, -1.0, 1.0));
                        float foliageRim = pow(1.0 - clamp(abs(dot(normalize(normal), normalize(geometryViewDir))), 0.0, 1.0), 2.8)
                                         * smoothstep(-0.15, 0.72, vFoliageWorldNormal.y);
                        float sunBlend = clamp(foliageUp * 0.84 + foliageRim * 0.16, 0.0, 1.0);

                        float wetFoliage = clamp(uWetness, 0.0, 1.0);
                        float sunsetFoliage = clamp(uSunsetMix, 0.0, 1.0);
                        float nightFoliage = clamp(uNightMix, 0.0, 1.0);
                        float rainDim = smoothstep(0.42, 1.0, wetFoliage);
                        float daySunScale = (1.0 - nightFoliage * 0.92) * (1.0 - rainDim * 0.55);

                        vec3 sunlitOlive = mix(vec3(0.95, 0.99, 0.82), vec3(1.16, 0.86, 0.56), sunsetFoliage);
                        vec3 creviceEmerald = mix(vec3(0.54, 0.64, 0.56), vec3(0.50, 0.46, 0.54), sunsetFoliage * 0.55);
                        vec3 foliageGrade = mix(creviceEmerald, sunlitOlive, sunBlend);
                        foliageGrade *= mix(1.0, 0.72, rainDim * 0.65);
                        foliageGrade *= mix(1.0, 0.68, nightFoliage);

                        reflectedLight.directDiffuse *= foliageGrade;
                        reflectedLight.indirectDiffuse *= foliageGrade;
                        reflectedLight.indirectDiffuse += diffuseColor.rgb * sunlitOlive * (0.012 + 0.028 * sunBlend) * daySunScale;

                        // Golden-hour & sunlit subsurface leaf translucency (backlit crown glow)
                        vec3 fViewDirW = normalize(vFoliageWorldPos - cameraPosition);
                        float backLit = pow(max(dot(fViewDirW, normalize(uSunDir)), 0.0), 3.0);
                        float sssWrap = backLit * (0.35 + 0.65 * foliageUp) * (1.0 - rainDim * 0.8) * (1.0 - nightFoliage);
                        vec3 sssTint = mix(vec3(0.55, 0.72, 0.22), vec3(1.15, 0.52, 0.16), sunsetFoliage);
                        reflectedLight.directDiffuse += diffuseColor.rgb * sssTint * sssWrap * (0.28 + 0.52 * sunsetFoliage);`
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
    // H. TRIPLANAR ERODED DOLOMITE MOUNTAIN SHADER (apex_mountain_strata_v3)
    // ------------------------------------------------------------------------
    function createMountainMaterial({
        colorHex = 0xffffff,
        roughness = 0.92,
        metalness = 0.02,
        map = null,
        rockMap = null,
        rockNormalMap = null,
        erosionMaskMap = null,
        usePolarErosion = false
    } = {}) {
        const mat = new THREE.MeshStandardMaterial({
            name: 'ApexMountainStrata',
            color: colorHex,
            vertexColors: true,
            map,
            side: THREE.DoubleSide,
            roughness,
            metalness,
            envMapIntensity: 0.22
        });

        const uRockMap = { value: rockMap || null };
        const uHasRockMap = { value: rockMap ? 1.0 : 0.0 };
        const uRockNorMap = { value: rockNormalMap || null };
        const uHasRockNor = { value: rockNormalMap ? 1.0 : 0.0 };
        const uErosionMap = { value: erosionMaskMap || null };
        const uHasErosion = { value: (erosionMaskMap && usePolarErosion) ? 1.0 : 0.0 };

        mat.userData.uTime = sharedUniforms.uTime;
        mat.userData.uWetness = sharedUniforms.uWetness;
        mat.userData.uSunsetMix = sharedUniforms.uSunsetMix;
        mat.userData.uNightMix = sharedUniforms.uNightMix;
        mat.userData.uSunDir = sharedUniforms.uSunDir;
        mat.userData.shaderKey = 'apex_mountain_strata_v3';

        mat.customProgramCacheKey = () => (map ? 'apex_mountain_strata_tex_v3' : 'apex_mountain_strata_v3');
        mat.onBeforeCompile = (shader) => {
            shader.uniforms.uTime = sharedUniforms.uTime;
            shader.uniforms.uWetness = sharedUniforms.uWetness;
            shader.uniforms.uSunsetMix = sharedUniforms.uSunsetMix;
            shader.uniforms.uNightMix = sharedUniforms.uNightMix;
            shader.uniforms.uSunDir = sharedUniforms.uSunDir;
            shader.uniforms.uRockMap = uRockMap;
            shader.uniforms.uHasRockMap = uHasRockMap;
            shader.uniforms.uRockNorMap = uRockNorMap;
            shader.uniforms.uHasRockNor = uHasRockNor;
            shader.uniforms.uErosionMap = uErosionMap;
            shader.uniforms.uHasErosion = uHasErosion;

            shader.vertexShader = shader.vertexShader
                .replace(
                    '#include <common>',
                    /* glsl */`#include <common>
                    varying vec3 vMtnWorldPos;
                    varying vec3 vMtnWorldNormal;
                    varying vec2 vMtnUv;`
                )
                .replace(
                    '#include <project_vertex>',
                    /* glsl */`#include <project_vertex>
                    #ifdef USE_UV
                        vMtnUv = uv;
                    #else
                        vMtnUv = vec2(0.0);
                    #endif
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
                    uniform vec3 uSunDir;
                    uniform sampler2D uRockMap;
                    uniform float uHasRockMap;
                    uniform sampler2D uRockNorMap;
                    uniform float uHasRockNor;
                    uniform sampler2D uErosionMap;
                    uniform float uHasErosion;
                    varying vec3 vMtnWorldPos;
                    varying vec3 vMtnWorldNormal;
                    varying vec2 vMtnUv;

                    float hashMtn(vec2 p) {
                        vec3 p3 = fract(vec3(p.xyx) * 0.1031);
                        p3 += dot(p3, p3.yzx + 33.33);
                        return fract((p3.x + p3.y) * p3.z);
                    }

                    float noiseMtn(vec2 p) {
                        vec2 i = floor(p);
                        vec2 f = fract(p);
                        f = f * f * (3.0 - 2.0 * f);
                        return mix(
                            mix(hashMtn(i), hashMtn(i + vec2(1.0, 0.0)), f.x),
                            mix(hashMtn(i + vec2(0.0, 1.0)), hashMtn(i + vec2(1.0, 1.0)), f.x),
                            f.y
                        );
                    }

                    float fbmMtn(vec2 p) {
                        float v = 0.0;
                        float a = 0.5;
                        mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
                        for (int i = 0; i < 3; i++) {
                            v += a * noiseMtn(p);
                            p = rot * p * 2.07 + vec2(19.3, 7.9);
                            a *= 0.48;
                        }
                        return v;
                    }

                    vec3 sampleTriplanarTex(sampler2D tex, vec3 wp, vec3 wn, float sc) {
                        vec3 b = pow(abs(wn), vec3(4.0));
                        b /= max(b.x + b.y + b.z, 0.0001);
                        vec3 cx = texture2D(tex, wp.zy * sc).rgb;
                        vec3 cy = texture2D(tex, wp.xz * sc).rgb;
                        vec3 cz = texture2D(tex, wp.xy * sc).rgb;
                        return cx * b.x + cy * b.y + cz * b.z;
                    }

                    float evalTriplanarRock(vec3 wp, vec3 wn) {
                        vec3 blend = pow(abs(wn), vec3(4.0));
                        blend /= max(blend.x + blend.y + blend.z, 0.0001);
                        float rx = fbmMtn(wp.zy * vec2(0.018, 0.038));
                        float ry = fbmMtn(wp.xz * 0.016);
                        float rz = fbmMtn(wp.xy * vec2(0.018, 0.038));
                        return rx * blend.x + ry * blend.y + rz * blend.z;
                    }

                    float evalMountainRelief(vec3 wp, vec3 wn, float steep) {
                        float warp = fbmMtn(wp.xz * 0.0055) * 28.0;
                        float strataY = wp.y + warp + sin(wp.x * 0.011 + wp.z * 0.007) * 8.5;
                        float bandA = 1.0 - abs(fract(strataY * 0.042) * 2.0 - 1.0);
                        float triRock = evalTriplanarRock(wp * 1.45, wn);
                        float fracture = abs(noiseMtn(wp.xz * 0.036 + wp.y * 0.028) - 0.5) * 2.0;
                        return bandA * 0.12 + triRock * 0.88 + (1.0 - fracture) * 0.28 * steep;
                    }`
                )
                .replace(
                    '#include <color_fragment>',
                    /* glsl */`#include <color_fragment>
                    vec3 mtnN = normalize(vMtnWorldNormal);
                    float mtnUp = clamp(mtnN.y, 0.0, 1.0);
                    float mtnSteep = smoothstep(0.16, 0.68, 1.0 - mtnUp);
                    float strataSample = evalMountainRelief(vMtnWorldPos, mtnN, mtnSteep);
                    float macroNoise = fbmMtn(vMtnWorldPos.xz * 0.009);
                    float fineRock = evalTriplanarRock(vMtnWorldPos * 2.8, mtnN);

                    // Hydraulic droplet-eroded couloir/scree mask (baked via bake_dolomite_erosion.py)
                    float couloirFlow = 0.0;
                    float talusScree = 0.0;
                    if (uHasErosion > 0.5) {
                        vec3 ero = texture2D(uErosionMap, vMtnUv).rgb;
                        couloirFlow = ero.g;
                        talusScree = ero.b;
                    }

                    // Sub-alpine pine treeline -> crisp Dolomite limestone slabs -> talus scree
                    vec3 pineCol = mix(vec3(0.042, 0.088, 0.036), vec3(0.092, 0.145, 0.068), macroNoise);
                    vec3 graniteCol;
                    if (uHasRockMap > 0.5) {
                        vec3 tRock = sampleTriplanarTex(uRockMap, vMtnWorldPos, mtnN, 0.015);
                        vec3 tRockDetail = sampleTriplanarTex(uRockMap, vMtnWorldPos, mtnN, 0.044);
                        vec3 mixedRock = mix(tRock, tRockDetail, 0.42);
                        mixedRock = pow(max(mixedRock, vec3(0.01)), vec3(1.22)) * 0.88;
                        graniteCol = mixedRock * (0.62 + 0.68 * fineRock);
                    } else {
                        vec3 strataWarm = vec3(0.24, 0.22, 0.20);
                        vec3 strataSlate = vec3(0.11, 0.13, 0.17);
                        graniteCol = mix(strataSlate, strataWarm, smoothstep(0.32, 0.84, strataSample)) * (0.64 + 0.62 * fineRock);
                    }
                    // Darken wet carved gully bottoms & add pale warm limestone scree aprons
                    graniteCol *= (1.0 - couloirFlow * 0.36);
                    graniteCol = mix(graniteCol, vec3(0.28, 0.27, 0.25) * (0.82 + 0.32 * fineRock), talusScree * 0.42 * (1.0 - mtnSteep * 0.4));

                    float distToCenter = length(vMtnWorldPos.xz);
                    float isOuterRange = smoothstep(390.0, 580.0, distToCenter);
                    float rockMix = clamp(mtnSteep * 1.32 + smoothstep(36.0, 78.0, vMtnWorldPos.y) * 0.82, 0.0, 1.0);
                    vec3 geoCol = mix(pineCol, graniteCol, rockMix);

                    // Crisp snow caps on high Dolomite peaks + sharp packed white snow tongues inside hydraulic couloirs!
                    float snowLine = 196.0 + macroNoise * 24.0 - (1.0 - mtnSteep) * 16.0 - couloirFlow * 68.0;
                    float snowMask = smoothstep(snowLine, snowLine + 14.0, vMtnWorldPos.y)
                                   * smoothstep(0.46, 0.78, mtnUp + couloirFlow * 0.34 + 0.10 * (1.0 - fineRock))
                                   * isOuterRange;
                    vec3 snowCol = mix(vec3(0.60, 0.68, 0.80), vec3(0.86, 0.89, 0.94), smoothstep(0.42, 0.88, mtnUp));
                    geoCol = mix(geoCol, snowCol, snowMask * 0.84);

                    // Strong directional sun vs shadow face sculpting
                    float faceSun = dot(mtnN, normalize(uSunDir));
                    geoCol *= (0.56 + 0.72 * smoothstep(-0.32, 0.62, faceSun));

                    diffuseColor.rgb = mix(diffuseColor.rgb * 0.42 * (0.76 + 0.48 * strataSample), geoCol, 0.88 + 0.08 * isOuterRange);

                    // Subtle alpine blue depth cue WITHOUT double-washing scene FogExp2!
                    float aerialDist = smoothstep(480.0, 1220.0, length(vMtnWorldPos.xz - cameraPosition.xz));
                    float sunsetAmt = clamp(uSunsetMix, 0.0, 1.0);
                    float nightAmt = clamp(uNightMix, 0.0, 1.0);
                    float rainMtn = smoothstep(0.40, 1.0, clamp(uWetness, 0.0, 1.0));
                    vec3 aerialTint = mix(vec3(0.36, 0.48, 0.68), vec3(0.64, 0.42, 0.38), sunsetAmt);
                    aerialTint = mix(aerialTint, vec3(0.20, 0.24, 0.30), rainMtn * 0.85);
                    aerialTint = mix(aerialTint, vec3(0.05, 0.09, 0.18), nightAmt);
                    diffuseColor.rgb = mix(diffuseColor.rgb, aerialTint, aerialDist * (0.09 + 0.14 * rainMtn) * (1.0 - nightAmt * 0.3));

                    // Sun-aligned Golden-Hour Alpenglow on high alpine rock & snow faces
                    if (sunsetAmt > 0.01) {
                        float altMask = smoothstep(34.0, 128.0, vMtnWorldPos.y);
                        float sunSide = smoothstep(-0.14, 0.64, faceSun);
                        vec3 alpenglowTint = mix(vec3(1.42, 0.76, 0.48), vec3(1.52, 0.92, 0.60), snowMask);
                        diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * alpenglowTint, sunsetAmt * altMask * sunSide * 0.88);
                        vec3 alpineShadow = vec3(0.64, 0.62, 0.84);
                        diffuseColor.rgb *= mix(vec3(1.0), alpineShadow, sunsetAmt * (1.0 - sunSide) * 0.46);
                    }

                    diffuseColor.rgb *= mix(1.0, 0.60, rainMtn * 0.78);
                    diffuseColor.rgb *= mix(1.0, 0.24, nightAmt);`
                )
                .replace(
                    '#include <emissivemap_fragment>',
                    /* glsl */`#include <emissivemap_fragment>
                    if (uNightMix > 0.15) {
                        float villaAlt = smoothstep(4.0, 11.0, vMtnWorldPos.y) * (1.0 - smoothstep(22.0, 38.0, vMtnWorldPos.y));
                        float villaSlope = smoothstep(0.35, 0.82, clamp(vMtnWorldNormal.y, 0.0, 1.0));
                        vec2 vGrid = vMtnWorldPos.xz * 0.12;
                        vec2 vCell = floor(vGrid);
                        vec2 vFrac = fract(vGrid) - 0.5;
                        float vSeed = hashMtn(vCell);
                        float cluster = smoothstep(0.48, 0.76, noiseMtn(vMtnWorldPos.xz * 0.008));
                        if (vSeed > 0.90 && cluster > 0.25) {
                            vec2 off = vec2(fract(vSeed * 19.3) - 0.5, fract(vSeed * 37.7) - 0.5) * 0.55;
                            float dDot = length(vFrac - off);
                            float bokeh = smoothstep(0.18, 0.02, dDot);
                            float twinkle = 0.82 + 0.18 * sin(uTime * 1.4 + vSeed * 40.0);
                            vec3 warmLamp = mix(vec3(1.0, 0.72, 0.36), vec3(0.95, 0.92, 0.82), fract(vSeed * 7.1));
                            totalEmissiveRadiance += warmLamp * bokeh * villaAlt * villaSlope * cluster * twinkle * uNightMix * 0.92;
                        }
                    }`
                )
                .replace(
                    '#include <roughnessmap_fragment>',
                    /* glsl */`#include <roughnessmap_fragment>
                    float wetMtnR = smoothstep(0.40, 1.0, clamp(uWetness, 0.0, 1.0));
                    if (wetMtnR > 0.02) {
                        roughnessFactor = mix(roughnessFactor, 0.50, wetMtnR * 0.65);
                    }`
                )
                .replace(
                    '#include <normal_fragment_maps>',
                    /* glsl */`#include <normal_fragment_maps>
                    vec3 mtnNf = normalize(vMtnWorldNormal);
                    float steepN = smoothstep(0.14, 0.68, 1.0 - clamp(abs(mtnNf.y), 0.0, 1.0));
                    if (uHasRockNor > 0.5) {
                        vec3 rnRaw = sampleTriplanarTex(uRockNorMap, vMtnWorldPos, mtnNf, 0.012) * 2.0 - 1.0;
                        vec3 viewRn = (viewMatrix * vec4(rnRaw.x * 0.42, rnRaw.y * 0.32, rnRaw.x * 0.42, 0.0)).xyz;
                        normal = normalize(normal + viewRn * (0.28 + 0.72 * steepN));
                    } else if (steepN > 0.04) {
                        float h0 = evalMountainRelief(vMtnWorldPos, mtnNf, steepN);
                        float hx = evalMountainRelief(vMtnWorldPos + vec3(1.2, 0.0, 1.2), mtnNf, steepN);
                        float hy = evalMountainRelief(vMtnWorldPos + vec3(0.0, 0.8, 0.0), mtnNf, steepN);
                        vec3 worldGrad = vec3(h0 - hx, h0 - hy, h0 - hx) * (steepN * 0.34);
                        vec3 viewMtnBump = (viewMatrix * vec4(worldGrad, 0.0)).xyz;
                        normal = normalize(normal + viewMtnBump);
                    }`
                );
        };

        registeredMaterials.add(mat);
        return mat;
    }

    // ------------------------------------------------------------------------
    // I. SKYBOX CIRRUS, CUMULUS, STARS & CRESCENT MOON (apex_sky_clouds_v2)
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
        mat.userData.uSunDir = sharedUniforms.uSunDir;
        mat.userData.shaderKey = 'apex_sky_clouds_v2';

        mat.customProgramCacheKey = () => {
            const baseKey = prevCacheKey ? prevCacheKey.call(mat) : '';
            return baseKey ? `${baseKey}|apex_sky_clouds_v2` : 'apex_sky_clouds_v2';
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
            shader.uniforms.uSunDir = sharedUniforms.uSunDir;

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
                        uniform vec3 uSunDir;
                        varying vec3 vSkyWorldPos;

                        float hashSky(vec2 p) {
                            vec3 p3 = fract(vec3(p.xyx) * 0.1031);
                            p3 += dot(p3, p3.yzx + 33.33);
                            return fract((p3.x + p3.y) * p3.z);
                        }

                        float hashSky3(vec3 p) {
                            p = fract(p * 0.1031);
                            p += dot(p, p.zyx + 31.32);
                            return fract((p.x + p.y) * p.z);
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
                            for (int i = 0; i < 3; i++) {
                                v += a * noiseSky(p);
                                p = rot * p * 2.04 + vec2(13.7, 29.1);
                                a *= 0.48;
                            }
                            return v;
                        }`
                    )
                    .replace(
                        '#include <color_fragment>',
                        /* glsl */`#include <color_fragment>
                        vec3 skyDir = normalize(vSkyWorldPos);
                        vec3 sDir = normalize(uSunDir);
                        float skyY = skyDir.y;
                        float horizonFade = smoothstep(-0.02, 0.13, skyY);
                        float sunsetSky = clamp(uSunsetMix, 0.0, 1.0);
                        float nightSky = clamp(uNightMix, 0.0, 1.0);
                        float rainSky = smoothstep(0.40, 1.0, clamp(uWetness, 0.0, 1.0));

                        // Crisp astronomical twilight glow at night (deep sapphire-indigo horizon, never pure black)
                        if (nightSky > 0.01) {
                            float twilightBand = exp(-max(0.0, skyY + 0.01) * 6.5);
                            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.055, 0.095, 0.195), nightSky * twilightBand * 0.72);
                            // Twinkling 3D pole-free starfield above horizon
                            if (skyY > 0.03) {
                                float starVis = smoothstep(0.03, 0.24, skyY) * nightSky * (1.0 - rainSky * 0.90);
                                vec3 sp = skyDir * 145.0;
                                vec3 sc = floor(sp);
                                vec3 sf = fract(sp) - 0.5;
                                float rnd = hashSky3(sc);
                                if (rnd > 0.945) {
                                    vec3 off = vec3(hashSky3(sc + 1.1), hashSky3(sc + 2.3), hashSky3(sc + 3.7)) - 0.5;
                                    float sd = length(sf - off * 0.6);
                                    float mag = smoothstep(0.18, 0.025, sd) * pow((rnd - 0.945) / 0.055, 1.15);
                                    float twinkle = 0.72 + 0.28 * sin(uTime * (2.0 + rnd * 3.8) + rnd * 91.0);
                                    vec3 starTint = mix(vec3(0.76, 0.86, 1.0), vec3(1.0, 0.90, 0.78), fract(rnd * 27.3));
                                    diffuseColor.rgb += starTint * mag * twinkle * starVis * 1.15;
                                }
                                // Soft glowing crescent moon disc opposite/elevated from sunDir
                                vec3 moonDir = normalize(vec3(-sDir.x * 0.75 + 0.25, 0.42, -sDir.z * 0.75 - 0.20));
                                float moonCos = dot(skyDir, moonDir);
                                float moonDisc = smoothstep(0.9985, 0.9990, moonCos);
                                float shadowCut = smoothstep(0.9985, 0.9991, dot(skyDir, normalize(moonDir + vec3(0.022, 0.008, -0.014))));
                                float crescent = clamp(moonDisc - shadowCut * 0.92, 0.0, 1.0);
                                float moonHalo = pow(max(0.0, moonCos), 96.0) * 0.28 + pow(max(0.0, moonCos), 12.0) * 0.06;
                                diffuseColor.rgb += vec3(0.78, 0.88, 1.04) * (crescent * 1.25 + moonHalo) * starVis;
                            }
                        }

                        // Subtle sun Mie atmospheric halo directly around sun direction
                        float sunCos = max(0.0, dot(skyDir, sDir));
                        float mieGlow = pow(sunCos, 10.0) * 0.20 + pow(sunCos, 72.0) * 0.42;
                        vec3 sunHaloTint = mix(vec3(1.0, 0.95, 0.84), vec3(1.38, 0.56, 0.20), sunsetSky);
                        diffuseColor.rgb += sunHaloTint * mieGlow * (1.0 - nightSky) * (1.0 - rainSky * 0.85) * smoothstep(-0.08, 0.06, skyY);

                        if (horizonFade > 0.005) {
                            float domeProj = sqrt(max(0.04, skyY + 0.11));
                            vec2 uv = skyDir.xz / domeProj;
                            float windDrift = 0.010 + uWindStrength * 0.008;
                            vec2 cumUv = uv * 1.12 + vec2(uTime * windDrift, uTime * 0.004);
                            vec2 cirUv = mat2(0.86, -0.50, 0.50, 0.86) * (uv * vec2(1.85, 3.40)) + vec2(uTime * (windDrift * 1.45), -uTime * 0.004);

                            float cumNoise = fbmSky(cumUv);
                            float cirNoise = fbmSky(cirUv);
                            float nightFade = 1.0 - nightSky * 0.72;

                            float cumDensity = smoothstep(0.45 - rainSky * 0.24, 0.80, cumNoise);
                            float cirDensity = smoothstep(0.55, 0.86, cirNoise) * 0.46 * (1.0 - rainSky * 0.65);
                            float cloudMask = clamp(cumDensity + cirDensity * (1.0 - cumDensity * 0.6), 0.0, 1.0);

                            // Sun-aligned silver lining rim scattering along cloud edges
                            float silverLining = pow(sunCos, 5.0) * (1.0 - smoothstep(0.50, 0.90, cumNoise)) * cumDensity;

                            vec3 dayCloud = mix(vec3(0.58, 0.66, 0.78), vec3(1.04, 1.01, 0.98), smoothstep(0.26, 0.84, cumNoise));
                            vec3 sunsetCloud = mix(vec3(0.32, 0.18, 0.34), vec3(1.18, 0.62, 0.32), smoothstep(0.22, 0.80, cumNoise));
                            sunsetCloud += vec3(1.45, 0.78, 0.32) * silverLining * 0.88;
                            dayCloud += vec3(1.10, 1.05, 0.95) * silverLining * 0.42;

                            vec3 stormCloud = mix(vec3(0.14, 0.18, 0.24), vec3(0.36, 0.41, 0.50), smoothstep(0.22, 0.82, cumNoise));
                            vec3 nightCloud = mix(vec3(0.05, 0.08, 0.15), vec3(0.14, 0.20, 0.32), smoothstep(0.32, 0.84, cumNoise));

                            vec3 cloudColor = mix(dayCloud, sunsetCloud, sunsetSky);
                            cloudColor = mix(cloudColor, stormCloud, rainSky * 0.90);
                            cloudColor = mix(cloudColor, nightCloud, nightSky);

                            float veilAlpha = cloudMask * horizonFade * mix(0.72, 0.92, rainSky) * nightFade;
                            diffuseColor.rgb = mix(diffuseColor.rgb, cloudColor, veilAlpha);
                        }`
                    );
            }
        };

        mat.needsUpdate = true;
        registeredMaterials.add(mat);
        return mat;
    }

    // ------------------------------------------------------------------------
    // J. GPU-INSTANCED 3D GRASS BLADE TUFTS (apex_grass_blades_v1)
    // ------------------------------------------------------------------------
    function createGrassBladeMaterial({
        baseColorHex = 0x263f1c,
        tipColorHex = 0x5c7d2f
    } = {}) {
        const mat = new THREE.MeshStandardMaterial({
            name: 'ApexGrassBlades',
            color: 0xffffff,
            vertexColors: true,
            roughness: 0.74,
            metalness: 0.0,
            side: THREE.DoubleSide,
            envMapIntensity: 0.62
        });

        const uBaseCol = { value: new THREE.Color(baseColorHex) };
        const uTipCol = { value: new THREE.Color(tipColorHex) };

        mat.userData.shaderKey = 'apex_grass_blades_v2';
        mat.customProgramCacheKey = () => 'apex_grass_blades_v2';

        mat.onBeforeCompile = (shader) => {
            shader.uniforms.uTime = sharedUniforms.uTime;
            shader.uniforms.uWindStrength = sharedUniforms.uWindStrength;
            shader.uniforms.uWetness = sharedUniforms.uWetness;
            shader.uniforms.uSunsetMix = sharedUniforms.uSunsetMix;
            shader.uniforms.uNightMix = sharedUniforms.uNightMix;
            shader.uniforms.uSunDir = sharedUniforms.uSunDir;
            shader.uniforms.uBaseCol = uBaseCol;
            shader.uniforms.uTipCol = uTipCol;

            shader.vertexShader = shader.vertexShader
                .replace(
                    '#include <common>',
                    /* glsl */`#include <common>
                    uniform float uTime;
                    uniform float uWindStrength;
                    varying float vBladeH;
                    varying vec3 vGrassWorldPos;`
                )
                .replace(
                    '#include <begin_vertex>',
                    /* glsl */`#include <begin_vertex>
                    float hNorm = clamp(uv.y, 0.0, 1.0);
                    vBladeH = hNorm;
                    vec3 gInst = vec3(0.0);
                    #ifdef USE_INSTANCING
                        gInst = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
                    #endif
                    // Two-octave traveling wind field pinned cleanly at root (hNorm = 0)
                    float phaseA = gInst.x * 0.21 + gInst.z * 0.16;
                    float gust = sin(uTime * 1.9 + phaseA) * 0.65 + sin(uTime * 4.3 + phaseA * 2.1 + position.x * 3.0) * 0.35;
                    float bend = hNorm * hNorm * (0.14 + 0.12 * clamp(uWindStrength, 0.0, 2.2));
                    transformed.x += gust * bend;
                    transformed.z += gust * bend * 0.52;
                    transformed.y -= abs(gust) * bend * 0.18;`
                )
                .replace(
                    '#include <project_vertex>',
                    /* glsl */`#include <project_vertex>
                    vec4 gwp = vec4(transformed, 1.0);
                    #ifdef USE_INSTANCING
                        gwp = instanceMatrix * gwp;
                    #endif
                    vGrassWorldPos = (modelMatrix * gwp).xyz;`
                );

            shader.fragmentShader = shader.fragmentShader
                .replace(
                    '#include <common>',
                    /* glsl */`#include <common>
                    uniform float uWetness;
                    uniform float uSunsetMix;
                    uniform float uNightMix;
                    uniform float uTime;
                    uniform vec3 uSunDir;
                    uniform vec3 uBaseCol;
                    uniform vec3 uTipCol;
                    varying float vBladeH;
                    varying vec3 vGrassWorldPos;`
                )
                .replace(
                    '#include <color_fragment>',
                    /* glsl */`#include <color_fragment>
                    float rainG = smoothstep(0.42, 1.0, clamp(uWetness, 0.0, 1.0));
                    vec3 bladeGrad = mix(uBaseCol, uTipCol, smoothstep(0.0, 0.92, vBladeH));
                    // Macro sweeping wind-gust highlight ribbons across meadow (Forza / Tsushima feel!)
                    float windWave = 0.5 + 0.5 * sin(vGrassWorldPos.x * 0.075 + vGrassWorldPos.z * 0.055 - uTime * 1.45);
                    bladeGrad *= mix(0.86, 1.20, windWave * vBladeH);
                    // Grounded AO at blade root + golden sunset tips
                    bladeGrad *= mix(0.55, 1.15, vBladeH);
                    bladeGrad = mix(bladeGrad, bladeGrad * vec3(1.16, 0.96, 0.70), clamp(uSunsetMix, 0.0, 1.0) * vBladeH * 0.65);
                    bladeGrad *= mix(1.0, 0.66, rainG * 0.65);
                    bladeGrad *= mix(1.0, 0.42, clamp(uNightMix, 0.0, 1.0));
                    diffuseColor.rgb *= bladeGrad;`
                )
                .replace(
                    '#include <roughnessmap_fragment>',
                    /* glsl */`#include <roughnessmap_fragment>
                    float rainGrR = smoothstep(0.42, 0.95, clamp(uWetness, 0.0, 1.0));
                    if (rainGrR > 0.02) roughnessFactor = mix(roughnessFactor, 0.34, rainGrR * 0.72);`
                )
                .replace(
                    '#include <lights_fragment_end>',
                    /* glsl */`#include <lights_fragment_end>
                    vec3 gvDir = normalize(vGrassWorldPos - cameraPosition);
                    float gBack = pow(max(dot(gvDir, normalize(uSunDir)), 0.0), 2.5) * vBladeH;
                    float gRain = smoothstep(0.40, 1.0, clamp(uWetness, 0.0, 1.0));
                    vec3 gSssCol = mix(vec3(0.45, 0.65, 0.16), vec3(1.08, 0.56, 0.18), clamp(uSunsetMix, 0.0, 1.0));
                    reflectedLight.directDiffuse += diffuseColor.rgb * gSssCol * gBack * (1.0 - gRain * 0.85) * (1.0 - clamp(uNightMix, 0.0, 1.0)) * 0.58;`
                );
        };

        registeredMaterials.add(mat);
        return mat;
    }

    // ------------------------------------------------------------------------
    // K. GPU CLOTH FLAG TRAVELING WAVE SHADER (apex_cloth_wave_v1)
    // ------------------------------------------------------------------------
    function applyClothWaveShader(mat, opts = {}) {
        if (!mat || !mat.isMaterial) return mat;
        if (mat.userData && mat.userData._apexClothWave) return mat;

        const waveAmp = typeof opts.waveAmp === 'number' ? opts.waveAmp : 0.16;
        const waveFreq = typeof opts.waveFreq === 'number' ? opts.waveFreq : 8.5;
        const speedMul = typeof opts.speedMul === 'number' ? opts.speedMul : 1.0;

        const uWaveAmp = { value: waveAmp };
        const uWaveFreq = { value: waveFreq };
        const uSpeedMul = { value: speedMul };

        const prevOnBeforeCompile = getCustomMaterialHook(mat, 'onBeforeCompile');
        const prevCacheKey = getCustomMaterialHook(mat, 'customProgramCacheKey');

        mat.userData = mat.userData || {};
        mat.userData._apexClothWave = true;
        mat.userData.shaderKey = 'apex_cloth_wave_v1';
        mat.customProgramCacheKey = () => {
            const baseKey = prevCacheKey ? prevCacheKey.call(mat) : '';
            return baseKey ? `${baseKey}|apex_cloth_wave_v1` : 'apex_cloth_wave_v1';
        };

        mat.onBeforeCompile = (shader, renderer) => {
            if (prevOnBeforeCompile) prevOnBeforeCompile.call(mat, shader, renderer);
            shader.uniforms.uTime = sharedUniforms.uTime;
            shader.uniforms.uWindStrength = sharedUniforms.uWindStrength;
            shader.uniforms.uWaveAmp = uWaveAmp;
            shader.uniforms.uWaveFreq = uWaveFreq;
            shader.uniforms.uSpeedMul = uSpeedMul;

            shader.vertexShader = shader.vertexShader
                .replace(
                    '#include <common>',
                    /* glsl */`#include <common>
                    uniform float uTime;
                    uniform float uWindStrength;
                    uniform float uWaveAmp;
                    uniform float uWaveFreq;
                    uniform float uSpeedMul;
                    varying float vClothFold;`
                )
                .replace(
                    '#include <begin_vertex>',
                    /* glsl */`#include <begin_vertex>
                    float clothPin = smoothstep(0.0, 0.16, uv.x);
                    float cSeed = 0.0;
                    #ifdef USE_INSTANCING
                        cSeed = instanceMatrix[3][0] * 0.43 + instanceMatrix[3][2] * 0.29;
                    #else
                        cSeed = modelMatrix[3][0] * 0.43 + modelMatrix[3][2] * 0.29;
                    #endif
                    float windSpd = (3.8 + uWindStrength * 3.1) * uSpeedMul;
                    float w1 = sin(uv.x * uWaveFreq - uTime * windSpd + cSeed + uv.y * 1.4);
                    float w2 = sin(uv.x * (uWaveFreq * 1.9) - uTime * (windSpd * 1.45) + cSeed * 1.7 - uv.y * 2.2) * 0.35;
                    float amp = uWaveAmp * (0.65 + 0.55 * clamp(uWindStrength, 0.2, 2.0)) * clothPin;
                    transformed.z += (w1 + w2) * amp;
                    transformed.y += cos(uv.x * uWaveFreq * 0.85 - uTime * windSpd + cSeed) * amp * 0.22;
                    vClothFold = (w1 + w2) * clothPin;`
                );

            shader.fragmentShader = shader.fragmentShader
                .replace(
                    '#include <common>',
                    /* glsl */`#include <common>
                    varying float vClothFold;`
                )
                .replace(
                    '#include <color_fragment>',
                    /* glsl */`#include <color_fragment>
                    // Subtle dynamic crest highlight & valley crease shading across billowing cloth folds
                    diffuseColor.rgb *= (0.86 + 0.22 * clamp(vClothFold * 0.7 + 0.5, 0.0, 1.0));`
                );
        };

        mat.needsUpdate = true;
        registeredMaterials.add(mat);
        return mat;
    }

    // ------------------------------------------------------------------------
    // L. SCROLLING TRACKSIDE LED TICKER / TIMING BOARD SHADER
    // ------------------------------------------------------------------------
    function createLedTickerMaterial({
        map = null,
        scrollSpeed = 0.055,
        emissiveStrength = 1.0,
        tintHex = 0xffffff
    } = {}) {
        const uScrollSpeed = { value: scrollSpeed };
        const uEmissiveStrength = { value: emissiveStrength };
        const mat = new THREE.MeshBasicMaterial({
            name: 'ApexLedTickerMat',
            color: tintHex,
            map,
            toneMapped: true
        });
        mat.userData.shaderKey = 'apex_led_ticker_v1';
        mat.customProgramCacheKey = () => 'apex_led_ticker_v1';
        mat.onBeforeCompile = (shader) => {
            shader.uniforms.uTime = sharedUniforms.uTime;
            shader.uniforms.uNightMix = sharedUniforms.uNightMix;
            shader.uniforms.uScrollSpeed = uScrollSpeed;
            shader.uniforms.uEmissiveStrength = uEmissiveStrength;

            shader.fragmentShader = shader.fragmentShader
                .replace(
                    '#include <common>',
                    /* glsl */`#include <common>
                    uniform float uTime;
                    uniform float uNightMix;
                    uniform float uScrollSpeed;
                    uniform float uEmissiveStrength;`
                )
                .replace(
                    '#include <map_fragment>',
                    /* glsl */`#ifdef USE_MAP
                        vec2 ledUv = vec2(fract(vMapUv.x + uTime * uScrollSpeed), vMapUv.y);
                        vec4 sampledDiffuseColor = texture2D( map, ledUv );
                        // Subtle pixel pitch grid scanlines (real outdoor LED stadium pitch)
                        float px = smoothstep(0.08, 0.35, fract(vMapUv.x * 160.0));
                        float py = smoothstep(0.08, 0.35, fract(vMapUv.y * 24.0));
                        float ledGrid = 0.72 + 0.28 * (px * py);
                        float ledBoost = mix(0.95, 1.38, uNightMix) * uEmissiveStrength;
                        diffuseColor.rgb *= sampledDiffuseColor.rgb * ledGrid * ledBoost;
                    #endif`
                );
        };
        registeredMaterials.add(mat);
        return mat;
    }

    // ------------------------------------------------------------------------
    // M. 3D TUSCAN WILDFLOWER SHADER (solid 3D petals, wind-synced w/ grass)
    // ------------------------------------------------------------------------
    function createWildflowerMaterial(map = null) {
        const useCutout = Boolean(map);
        const mat = new THREE.MeshStandardMaterial({
            name: 'ApexWildflowers',
            color: 0xffffff,
            map: map || null,
            vertexColors: !useCutout,
            alphaTest: useCutout ? 0.42 : 0.0,
            side: THREE.DoubleSide,
            roughness: 0.68,
            metalness: 0.0
        });
        mat.userData.shaderKey = useCutout ? 'apex_wildflowers_tex_v2' : 'apex_wildflowers_3d_v2';
        mat.customProgramCacheKey = () => mat.userData.shaderKey;
        mat.onBeforeCompile = (shader) => {
            shader.uniforms.uTime = sharedUniforms.uTime;
            shader.uniforms.uWindStrength = sharedUniforms.uWindStrength;
            shader.vertexShader = shader.vertexShader
                .replace('#include <common>', '#include <common>\nuniform float uTime;\nuniform float uWindStrength;')
                .replace(
                    '#include <begin_vertex>',
                    /* glsl */`#include <begin_vertex>
                    float fPin = clamp(position.y / 0.42, 0.0, 1.0);
                    vec3 fInst = vec3(0.0);
                    #ifdef USE_INSTANCING
                        fInst = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
                    #endif
                    float fPhase = fInst.x * 0.21 + fInst.z * 0.16;
                    float fGust = sin(uTime * 1.9 + fPhase) * 0.65 + sin(uTime * 4.3 + fPhase * 2.1) * 0.35;
                    float fBend = fPin * fPin * (0.09 + 0.08 * clamp(uWindStrength, 0.0, 2.2));
                    transformed.x += fGust * fBend;
                    transformed.z += fGust * fBend * 0.52;`
                );
        };
        registeredMaterials.add(mat);
        return mat;
    }

    // ------------------------------------------------------------------------
    // N. VOLUMETRIC 3D CAMERA-ALIGNED RAINDROP QUADS + STORM CURTAINS + SPLASHES
    // ------------------------------------------------------------------------
    function createGpuRainMaterial({ boxW = 52.0, boxH = 24.0, boxD = 52.0 } = {}) {
        return new THREE.ShaderMaterial({
            name: 'ApexVolumetricRainMat',
            uniforms: {
                uTime: sharedUniforms.uTime,
                uFocusPos: { value: new THREE.Vector3() },
                uFocusVel: { value: new THREE.Vector3() },
                uHeadlightOrigin: { value: new THREE.Vector3(0, -100, 0) },
                uHeadlightDir: { value: new THREE.Vector3(0, 0, -1) },
                uHeadlightsOn: { value: 0.0 },
                uFloodPos0: { value: new THREE.Vector3(0, -500, 0) },
                uFloodPos1: { value: new THREE.Vector3(0, -500, 0) },
                uFloodPos2: { value: new THREE.Vector3(0, -500, 0) },
                uFloodPos3: { value: new THREE.Vector3(0, -500, 0) },
                uBoxSize: { value: new THREE.Vector3(boxW, boxH, boxD) },
                uRainIntensity: { value: 1.0 },
                uOpacity: { value: 0.36 },
                uRainColor: { value: new THREE.Color(0xc4d6eb) },
                uLightningFlash: { value: 0.0 },
                uCarInvMatrix: { value: new THREE.Matrix4() },
                uHasCarBox: { value: 0.0 },
                uCockpitView: { value: 0.0 }
            },
            vertexShader: /* glsl */`
                uniform float uTime;
                uniform vec3 uFocusPos;
                uniform vec3 uFocusVel;
                uniform vec3 uHeadlightOrigin;
                uniform vec3 uHeadlightDir;
                uniform float uHeadlightsOn;
                uniform vec3 uFloodPos0;
                uniform vec3 uFloodPos1;
                uniform vec3 uFloodPos2;
                uniform vec3 uFloodPos3;
                uniform vec3 uBoxSize;
                uniform float uRainIntensity;
                uniform mat4 uCarInvMatrix;
                uniform float uHasCarBox;
                uniform float uCockpitView;

                attribute vec3 aSeedPos;
                attribute vec4 aDropParams; // (speed, length, width, phase)

                varying vec2 vUv;
                varying float vAlpha;
                varying float vBeamGlow;
                varying float vFloodGlow;
                varying float vNearSoft;

                float evalFloodCone(vec3 wp, vec3 poleTop) {
                    if (poleTop.y < -200.0) return 0.0;
                    vec3 d = wp - poleTop;
                    float dist = length(d);
                    if (dist > 30.0) return 0.0;
                    float downBias = smoothstep(0.25, -0.35, d.y / max(dist, 0.01));
                    float radFade = 1.0 - smoothstep(4.0, 28.0, dist);
                    return downBias * radFade * radFade;
                }

                void main() {
                    vUv = uv;
                    float spd = aDropParams.x;
                    float baseLen = aDropParams.y;
                    float baseW = aDropParams.z;
                    float phase = aDropParams.w;

                    vec3 halfB = uBoxSize * 0.5;
                    vec3 windDrift = vec3(-3.8 + sin(uTime * 0.45 + phase) * 0.85, -spd, 1.05);
                    vec3 falling = aSeedPos + windDrift * uTime;
                    vec3 rel = mod(falling - uFocusPos + halfB, uBoxSize) - halfB;
                    vec3 wpCenter = uFocusPos + rel;

                    // True 3D relative motion vector (wind + gravity - vehicle velocity)
                    vec3 relVel = windDrift - clamp(uFocusVel * 0.72, vec3(-48.0), vec3(48.0));
                    float relSpd = length(relVel);
                    vec3 streakDir = relVel / max(relSpd, 0.001);

                    // Velocity-aligned billboard axes perpendicular to view ray
                    vec3 toCam = cameraPosition - wpCenter;
                    float camDist = length(toCam);
                    vec3 viewDir = toCam / max(camDist, 0.001);
                    vec3 sideAxis = cross(viewDir, streakDir);
                    float sideLen = length(sideAxis);
                    sideAxis = (sideLen > 0.001) ? (sideAxis / sideLen) : vec3(1.0, 0.0, 0.0);

                    float streakLen = clamp(baseLen * (0.48 + relSpd * 0.022) * max(0.55, uRainIntensity), 0.16, 1.35);
                    float dropW = baseW * mix(1.0, 1.65, 1.0 - smoothstep(2.0, 10.0, camDist)) + camDist * 0.00055;

                    vec3 wp = wpCenter + sideAxis * ((uv.x - 0.5) * dropW) + streakDir * ((0.5 - uv.y) * streakLen);

                    float nearMin = mix(1.15, 2.35, uCockpitView);
                    float nearMax = mix(2.85, 4.45, uCockpitView);
                    float nearClipFade = smoothstep(nearMin, nearMax, camDist);
                    vNearSoft = 1.0 - smoothstep(3.0, 14.0, camDist);

                    float cabinMask = 1.0;
                    if (uHasCarBox > 0.5) {
                        vec3 lp = (uCarInvMatrix * vec4(wpCenter, 1.0)).xyz;
                        bool inBody = abs(lp.x) < 1.18 && lp.z > -2.35 && lp.z < 2.35 && lp.y > -0.2 && lp.y < 1.58;
                        bool inCockpitShield = (uCockpitView > 0.5) && (abs(lp.x) < 1.55 && lp.z > -1.32 && lp.z < 2.15 && lp.y < 2.55);
                        if (inBody || inCockpitShield) cabinMask = 0.0;
                    }

                    float boxDist = length(rel.xz);
                    float distFade = 1.0 - smoothstep(halfB.x * 0.50, halfB.x * 0.96, boxDist);
                    float topFade = 1.0 - smoothstep(halfB.y * 0.55, halfB.y, rel.y);
                    float botFade = smoothstep(-halfB.y * 0.85, -halfB.y * 0.35, rel.y);

                    vBeamGlow = 0.0;
                    if (uHeadlightsOn > 0.5) {
                        vec3 toDrop = wpCenter - uHeadlightOrigin;
                        float dBeam = length(toDrop);
                        float cone = dot(toDrop / max(dBeam, 0.001), normalize(uHeadlightDir));
                        float inCone = smoothstep(0.72, 0.95, cone);
                        float rangeFade = smoothstep(1.2, 4.2, dBeam) * (1.0 - smoothstep(14.0, 44.0, dBeam));
                        vBeamGlow = inCone * rangeFade;
                    }

                    vFloodGlow = clamp(
                        evalFloodCone(wpCenter, uFloodPos0) +
                        evalFloodCone(wpCenter, uFloodPos1) +
                        evalFloodCone(wpCenter, uFloodPos2) +
                        evalFloodCone(wpCenter, uFloodPos3),
                        0.0, 1.4
                    );

                    vAlpha = nearClipFade * cabinMask * distFade * topFade * botFade * (0.48 + 0.52 * fract(phase * 3.7));
                    gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
                }
            `,
            fragmentShader: /* glsl */`
                uniform float uOpacity;
                uniform vec3 uRainColor;
                uniform float uLightningFlash;
                varying vec2 vUv;
                varying float vAlpha;
                varying float vBeamGlow;
                varying float vFloodGlow;
                varying float vNearSoft;

                void main() {
                    if (vAlpha < 0.005) discard;
                    float dx = (vUv.x - 0.5) * 2.0;
                    float widthCurve = mix(1.0, 0.42, smoothstep(0.08, 0.95, vUv.y));
                    float radial = exp(-pow(dx / max(widthCurve, 0.15), 2.0) * mix(5.5, 3.2, vNearSoft));
                    float headGlow = exp(-pow((vUv.y - 0.14) / 0.14, 2.0)) * 0.85;
                    float tailFade = smoothstep(0.0, 0.10, vUv.y) * pow(1.0 - vUv.y, 1.35);
                    float shape = radial * (tailFade * 0.72 + headGlow * 0.65);
                    if (shape < 0.015) discard;

                    vec3 c = uRainColor * (0.78 + 0.35 * headGlow);
                    c += vec3(0.42, 0.52, 0.68) * uLightningFlash;
                    c += vec3(0.95, 0.86, 0.66) * vBeamGlow * 1.15;
                    c += vec3(0.74, 0.84, 0.98) * vFloodGlow * 0.88;

                    float a = clamp(vAlpha * shape * (uOpacity + vBeamGlow * 0.42 + vFloodGlow * 0.34), 0.0, 0.78);
                    gl_FragColor = vec4(c, a);
                }
            `,
            transparent: true,
            depthWrite: false,
            side: THREE.DoubleSide,
            blending: THREE.NormalBlending
        });
    }

    // ------------------------------------------------------------------------
    // N2. DRIFTING ATMOSPHERIC VOLUMETRIC RAIN-CURTAIN MIST SHEETS
    // ------------------------------------------------------------------------
    function createRainCurtainMaterial() {
        return new THREE.ShaderMaterial({
            name: 'ApexRainCurtainMat',
            uniforms: {
                uTime: sharedUniforms.uTime,
                uFocusPos: { value: new THREE.Vector3() },
                uRainIntensity: { value: 1.0 },
                uLightningFlash: { value: 0.0 }
            },
            vertexShader: /* glsl */`
                uniform float uTime;
                uniform vec3 uFocusPos;
                attribute vec4 aSheetData; // (angle, radius, heightOffset, speed)
                varying vec2 vUv;
                varying float vFade;
                varying float vSeed;
                void main() {
                    vUv = uv;
                    vSeed = aSheetData.x;
                    float ang = aSheetData.x + sin(uTime * 0.06 + aSheetData.w) * 0.08;
                    float rad = aSheetData.y;
                    vec3 center = vec3(
                        uFocusPos.x + cos(ang) * rad,
                        uFocusPos.y + aSheetData.z,
                        uFocusPos.z + sin(ang) * rad
                    );
                    vec3 toCam = cameraPosition - center;
                    toCam.y = 0.0;
                    float d = length(toCam);
                    vec3 fwd = toCam / max(d, 0.001);
                    vec3 right = normalize(cross(vec3(0.0, 1.0, 0.0), fwd));
                    float sheetW = rad * 0.58;
                    float sheetH = 18.0 + rad * 0.14;
                    vec3 wp = center + right * (position.x * sheetW) + vec3(0.0, position.y * sheetH, 0.0);
                    vFade = smoothstep(10.0, 22.0, d) * (1.0 - smoothstep(52.0, 90.0, d));
                    gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
                }
            `,
            fragmentShader: /* glsl */`
                uniform float uTime;
                uniform float uRainIntensity;
                uniform float uLightningFlash;
                varying vec2 vUv;
                varying float vFade;
                varying float vSeed;

                float hashC(vec2 p) {
                    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
                    p3 += dot(p3, p3.yzx + 33.33);
                    return fract((p3.x + p3.y) * p3.z);
                }
                float noiseC(vec2 p) {
                    vec2 i = floor(p);
                    vec2 f = fract(p);
                    vec2 u = f * f * (3.0 - 2.0 * f);
                    return mix(
                        mix(hashC(i), hashC(i + vec2(1.0, 0.0)), u.x),
                        mix(hashC(i + vec2(0.0, 1.0)), hashC(i + vec2(1.0, 1.0)), u.x),
                        u.y
                    );
                }

                void main() {
                    vec2 p = vec2(vUv.x * 4.5 + vUv.y * 0.95 + vSeed * 4.3, vUv.y * 2.0 + uTime * 1.35);
                    float n1 = noiseC(p);
                    float n2 = noiseC(p * vec2(2.2, 1.5) + vec2(3.1, uTime * 0.95));
                    float wisps = smoothstep(0.30, 0.90, n1 * 0.60 + n2 * 0.40);
                    float edgeX = smoothstep(0.0, 0.32, vUv.x) * smoothstep(1.0, 0.68, vUv.x);
                    float edgeY = smoothstep(0.0, 0.28, vUv.y) * smoothstep(1.0, 0.62, vUv.y);
                    float a = wisps * edgeX * edgeY * vFade * uRainIntensity * 0.095;
                    if (a < 0.004) discard;
                    vec3 col = vec3(0.42, 0.50, 0.62) + vec3(0.30, 0.36, 0.48) * uLightningFlash;
                    gl_FragColor = vec4(col, a);
                }
            `,
            transparent: true,
            depthWrite: false,
            side: THREE.DoubleSide,
            blending: THREE.NormalBlending
        });
    }

    // ------------------------------------------------------------------------
    // N3. PHYSICAL BALLISTIC WATER MICRO-SPLASH DROPLETS (CAR PANELS & WET ASPHALT)
    // ------------------------------------------------------------------------
    function createRainSplashMaterial({ isCarSurface = false } = {}) {
        return new THREE.ShaderMaterial({
            name: isCarSurface ? 'ApexCarRainSplashMat' : 'ApexRoadRainSplashMat',
            uniforms: {
                uTime: sharedUniforms.uTime,
                uWetness: sharedUniforms.uWetness,
                uWindStrength: sharedUniforms.uWindStrength,
                uRainIntensity: { value: 1.0 },
                uSpeedNorm: { value: 0.0 },
                uCarVelWorld: { value: new THREE.Vector3(0, 0, 0) },
                uIsCarSurface: { value: isCarSurface ? 1.0 : 0.0 }
            },
            vertexShader: /* glsl */`
                uniform float uTime;
                uniform float uRainIntensity;
                uniform float uSpeedNorm;
                uniform vec3 uCarVelWorld;
                uniform float uIsCarSurface;

                attribute vec3 aAnchor;
                attribute vec3 aNormal;
                attribute vec4 aSplashMeta; // (phaseOffset, cycleFreq, size, seed)

                varying vec2 vUv;
                varying float vLife;
                varying float vSeed;
                varying float vFade;

                void main() {
                    vUv = uv;
                    vSeed = aSplashMeta.w;
                    float cycle = fract(uTime * aSplashMeta.y + aSplashMeta.x);
                    float activeFrac = clamp(0.24 + uRainIntensity * 0.26, 0.18, 0.54);
                    vLife = cycle / activeFrac;

                    // Cull inactive cycles AND undersides of raised/tilted hoods where worldNormal.y <= 0.22!
                    vec3 worldN = normalize(mat3(modelMatrix) * aNormal);
                    float exposure = (uIsCarSurface > 0.5) ? smoothstep(0.18, 0.45, worldN.y) : 1.0;
                    if (vLife > 1.0 || uRainIntensity < 0.05 || exposure < 0.02) {
                        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
                        vFade = 0.0;
                        return;
                    }

                    vec4 wp4 = modelMatrix * vec4(aAnchor, 1.0);
                    vec3 wpBase = wp4.xyz;
                    vec3 toCam = cameraPosition - wpBase;
                    float dist = length(toCam);
                    vec3 fwd = toCam / max(dist, 0.001);
                    vec3 upAxis = (uIsCarSurface > 0.5) ? normalize(mix(vec3(0.0, 1.0, 0.0), worldN, 0.55)) : vec3(0.0, 1.0, 0.0);
                    vec3 right = cross(upAxis, fwd);
                    float rLen = length(right);
                    right = (rLen > 0.001) ? (right / rLen) : vec3(1.0, 0.0, 0.0);

                    // Crisp real-world 1-2cm splash footprint on car paint / 2.5-4.5cm on wet tarmac
                    float sz = aSplashMeta.z * mix(0.65, 1.28, sqrt(vLife));
                    // Aerodynamic slipstream blows rebounding droplets backward along relative airflow
                    vec3 windBlow = (uIsCarSurface > 0.5)
                        ? (-uCarVelWorld * (0.0032 * vLife))
                        : vec3(-0.022, 0.0, 0.006) * vLife;

                    vec3 wp = wpBase + windBlow + right * ((uv.x - 0.5) * sz) + upAxis * (uv.y * sz * 0.92);
                    float maxDist = (uIsCarSurface > 0.5) ? 18.0 : 28.0;
                    float distFade = 1.0 - smoothstep(maxDist * 0.42, maxDist, dist);
                    vFade = exposure * distFade * smoothstep(0.0, 0.08, vLife) * (1.0 - smoothstep(0.62, 1.0, vLife));
                    gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
                }
            `,
            fragmentShader: /* glsl */`
                uniform float uRainIntensity;
                uniform float uIsCarSurface;
                varying vec2 vUv;
                varying float vLife;
                varying float vSeed;
                varying float vFade;

                void main() {
                    if (vFade < 0.01) discard;
                    // p.x in [-1, 1], p.y in [0, 1] above exact surface impact point
                    vec2 p = vec2((vUv.x - 0.5) * 2.0, vUv.y);

                    // 1. Razor-thin specular base meniscus ring ONLY right at initial impact (vLife 0..0.34, ZERO fuzzy white puff!)
                    float ringLife = clamp(vLife / 0.34, 0.0, 1.0);
                    float ringR = 0.08 + ringLife * 0.62;
                    float ringEnv = (1.0 - ringLife) * (1.0 - ringLife);
                    float baseRing = exp(-pow((abs(p.x) - ringR) / 0.045, 2.0))
                                   * exp(-pow((p.y - 0.045) / 0.032, 2.0)) * ringEnv;

                    // 2. Five crisp ballistic micro-droplets arcing up and falling cleanly under gravity (y = vy*t - 0.5*g*t^2)
                    float dropMask = 0.0;
                    float glint = 0.0;
                    for (int k = 0; k < 5; k++) {
                        float fk = float(k);
                        float h1 = fract(vSeed * (13.7 + fk * 7.31) + fk * 0.19);
                        float h2 = fract(vSeed * (29.3 + fk * 11.17) + fk * 0.37);
                        float dirX = mix(-0.88, 0.88, (fk + 0.2 + 0.6 * h1) / 5.0);
                        float vx = dirX * (0.72 + 0.38 * h2);
                        float vy = 1.48 + 0.62 * h1;
                        // True parabolic ballistic arc under gravity!
                        vec2 dp = vec2(vx * vLife, vy * vLife - 1.72 * vLife * vLife);
                        if (dp.y < 0.01) continue;
                        vec2 dd = p - dp;
                        // Tiny crisp liquid bead (elongated subtly along instantaneous velocity tangent)
                        float rDot = 0.036 + 0.018 * h2;
                        float d = length(dd);
                        float m = smoothstep(rDot, rDot * 0.25, d);
                        dropMask = max(dropMask, m);
                        // Upper-left specular pinhole highlight on each micro-droplet
                        float hi = smoothstep(rDot * 0.65, 0.0, length(dd - vec2(-rDot * 0.25, rDot * 0.30)));
                        glint = max(glint, hi);
                    }

                    float shape = max(dropMask, baseRing * 0.72);
                    if (shape < 0.04) discard;

                    // Physical translucent water color: cool steel-sky refraction + crisp jewel specular highlight (NO milky cartoon puffs!)
                    vec3 waterBody = mix(vec3(0.42, 0.50, 0.60), vec3(0.92, 0.96, 1.04), clamp(glint * 0.85 + baseRing * 0.35, 0.0, 1.0));
                    float baseOp = (uIsCarSurface > 0.5) ? 0.52 : 0.44;
                    float a = clamp(shape * vFade * uRainIntensity * baseOp, 0.0, 0.68);
                    gl_FragColor = vec4(waterBody, a);
                }
            `,
            transparent: true,
            depthWrite: false,
            side: THREE.DoubleSide,
            blending: THREE.NormalBlending
        });
    }

    // ------------------------------------------------------------------------
    // O. LIT BILLOWING TIRE SMOKE / SPRAY / GRAVEL DUST BILLBOARD SHADER
    // ------------------------------------------------------------------------
    function createTireSmokeMaterial(map = null) {
        return new THREE.ShaderMaterial({
            name: 'ApexTireSmokeMat',
            uniforms: {
                uMap: { value: map || null },
                uTime: sharedUniforms.uTime,
                uSunDir: sharedUniforms.uSunDir,
                uSunsetMix: sharedUniforms.uSunsetMix,
                uNightMix: sharedUniforms.uNightMix,
                uWetness: sharedUniforms.uWetness
            },
            vertexShader: /* glsl */`
                attribute float aLife;
                attribute float aKind; // 0 = thick tire smoke, 1 = cool wet spray, 2 = warm gravel dust
                attribute float aSeed;
                varying vec2 vUv;
                varying float vLife;
                varying float vKind;
                varying float vSeed;
                void main() {
                    vUv = uv;
                    vLife = clamp(aLife, 0.0, 1.0);
                    vKind = aKind;
                    vSeed = aSeed;
                    vec4 mv = modelViewMatrix * vec4(position, 1.0);
                    #ifdef USE_INSTANCING
                        mv = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
                    #endif
                    gl_Position = projectionMatrix * mv;
                }
            `,
            fragmentShader: /* glsl */`
                uniform sampler2D uMap;
                uniform float uTime;
                uniform vec3 uSunDir;
                uniform float uSunsetMix;
                uniform float uNightMix;
                uniform float uWetness;
                varying vec2 vUv;
                varying float vLife;
                varying float vKind;
                varying float vSeed;
                void main() {
                    // Per-puff rotating curl UV eliminates identical repeating cloud silhouettes
                    float spin = vSeed * 6.28318 + vLife * (vSeed > 0.5 ? 1.35 : -1.35);
                    float cs = cos(spin);
                    float sn = sin(spin);
                    vec2 cUv = vUv - 0.5;
                    vec2 rUv = vec2(cUv.x * cs - cUv.y * sn, cUv.x * sn + cUv.y * cs) + 0.5;
                    vec4 tex = texture2D(uMap, clamp(rUv, 0.0, 1.0));
                    if (tex.a < 0.01) discard;

                    // Soft vertical dome shading: bright sunlit billowing crest vs shadowed rubber-dark belly
                    float upShade = smoothstep(0.14, 0.86, vUv.y);
                    float radial = 1.0 - smoothstep(0.08, 0.50, length(cUv));
                    float coreLight = 0.58 + 0.42 * upShade + 0.16 * radial;

                    vec3 smokeHi = mix(vec3(0.96, 0.97, 0.99), vec3(1.06, 0.86, 0.68), clamp(uSunsetMix, 0.0, 1.0));
                    vec3 smokeLo = mix(vec3(0.36, 0.39, 0.44), vec3(0.34, 0.28, 0.34), clamp(uSunsetMix, 0.0, 1.0));
                    vec3 smokeCol = mix(smokeLo, smokeHi, smoothstep(0.18, 0.82, upShade + (tex.r - 0.88) * 1.4));

                    // Branch subtle palette tint per kind (0 smoke, 1 cool wet mist spray, 2 warm sand/gravel dust)
                    vec3 sprayCol = mix(vec3(0.56, 0.62, 0.70), vec3(0.84, 0.89, 0.95), upShade);
                    vec3 dustCol = mix(vec3(0.54, 0.44, 0.30), vec3(0.84, 0.72, 0.54), upShade);
                    vec3 col = smokeCol;
                    float density = 0.46;
                    if (vKind > 1.5) {
                        col = dustCol;
                        density = 0.52;
                    } else if (vKind > 0.5) {
                        col = sprayCol;
                        density = 0.30;
                    }

                    // Weather ambient grading (dim slightly at night/storm so smoke never glows unnaturally)
                    float rainDim = smoothstep(0.44, 1.0, clamp(uWetness, 0.0, 1.0));
                    col *= coreLight * mix(1.0, 0.72, rainDim * 0.55) * mix(1.0, 0.34, clamp(uNightMix, 0.0, 1.0));

                    float envIn = smoothstep(0.0, 0.08, vLife);
                    float envOut = pow(1.0 - smoothstep(0.18, 1.0, vLife), 1.55);
                    float a = tex.a * density * envIn * envOut;
                    if (a < 0.006) discard;
                    gl_FragColor = vec4(col, clamp(a, 0.0, 0.78));
                }
            `,
            transparent: true,
            depthWrite: false,
            blending: THREE.NormalBlending
        });
    }

    function getUniforms() {
        return sharedUniforms;
    }

    return {
        createPostPipeline,
        createAutomotivePaintMaterial,
        createCarGlassMaterial,
        createLiveMirrorMaterial,
        createTireRubberMaterial,
        createWetAsphaltMaterial,
        createTerrainMaterial,
        createCarbonFiberMaterial,
        createBrakeRotorMaterial,
        createHeaderGlowMaterial,
        createMountainMaterial,
        createGrassBladeMaterial,
        createWildflowerMaterial,
        createGpuRainMaterial,
        createRainCurtainMaterial,
        createRainSplashMaterial,
        createTireSmokeMaterial,
        createLedTickerMaterial,
        enhanceSkyboxMaterial,
        applyFoliageWind,
        applyCrowdShader,
        applyClothWaveShader,
        updateWeatherShaderUniforms,
        setPlanarReflection,
        setSunDirection,
        createExhaustPlasmaGroup,
        getUniforms,
        getRegisteredMaterials: () => Array.from(registeredMaterials)
    };
}
