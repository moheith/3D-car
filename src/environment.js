/**
 * @file src/environment.js
 * @description Flagship Grand Prix Environment, Dynamic Weather, HDRI Lighting,
 * Continuous Safety Infrastructure, Living Trackside Entities, Botanical Foliage,
 * and Zero-GC Pooled GPU Particle Systems for Apex Sovereign GT.
 *
 * Implements `EnvironmentSystemContract` from `src/contracts.js`:
 * `createEnvironment(scene, renderer, simBus, shaderHooks = {})`
 *   -> { applyWeather, update, sunLight, emitParticles, setStartLights, getEnvironmentStats }
 */

import * as THREE from '../lib/three.module.min.js';
import { HDRLoader } from '../lib/HDRLoader.js';
import { GroundedSkybox } from '../lib/GroundedSkybox.module.js';
import { Sky } from '../lib/addons/objects/Sky.js';
import { mergeGeometries } from '../lib/addons/utils/BufferGeometryUtils.js';
import { EZTree } from '../lib/ez-tree.js';
import {
    CIRCUIT_CONSTANTS,
    TRACK_SAMPLES,
    TRACK_LENGTH,
    STATIC_COLLIDERS,
    RIVAL_CONFIGS,
    WEATHER_PRESETS,
    GENERATED_TEXTURES,
    queryTrackSurface,
    getTerrainHeight,
    SIM_EVENTS,
    SimBus
} from './contracts.js';
import { clamp, seededRand } from './core/math.js';
import {
    isBrowserDomAvailable,
    createCanvas2D,
    loadTextureSafe,
    createSharedGLTFLoader
} from './core/assets.js';
import {
    createTrackLinesTexture,
    createCheckeredLineTexture,
    createGridSlotTexture,
    createPitMarkingsTexture,
    createCatchFenceTexture,
    createBrakingBoardTexture,
    createGantryBannerTexture,
    createPitSignTexture,
    createSponsorBoardTexture,
    createFiaApronTexture,
    createScoringPylonTexture,
    createBridgeBannerTexture,
    createSmokeSpriteTexture,
    loadFoliageClusterTexture,
    createCrowdSemanticFallbackAtlas,
    createArmcoWBeamTextures,
    createConcretePanelTextures,
    createVipGlassInteriorTexture,
    createPitWallScreenTexture,
    createCornerNameBoardTexture,
    createRakedGravelTextures,
    createLedTickerTexture,
    createContactAoDiscTexture,
    createCameraFlashTexture
} from './env/textures.js';
import {
    createGrassTuftGeometry,
    createTallGrassTuftGeometry,
    create3dWildflowerClumpGeometry,
    createBoulderGeometry,
    buildTrackRoadGeometry,
    buildPitLaneGeometry,
    buildBeveledKerbGeometries,
    buildGravelTrapsGeometry,
    buildTerrainGeometry,
    buildBucketSeatGeometry,
    buildCrowdPersonaFallbackGeometries,
    buildMountainRingGeometry,
    buildFiaRunoffApronsGeometry,
    buildBarrierSegments
} from './env/geometries.js';

const Z_AXIS = new THREE.Vector3(0, 0, 1);

// ============================================================================
// MAIN EXPORT: createEnvironment(scene, renderer, simBus, shaderHooks = {})
// ============================================================================

/**
 * Creates the full Grand Prix environment system matching `EnvironmentSystemContract`.
 *
 * @param {THREE.Scene} scene
 * @param {THREE.WebGLRenderer} renderer
 * @param {typeof SimBus} [simBus=SimBus]
 * @param {Partial<import('./contracts.js').ShadersModuleContract> & { applyFoliageWind?: (mat: THREE.Material) => void }} [shaderHooks={}]
 */
export function createEnvironment(scene, renderer, simBus = SimBus, shaderHooks = {}) {
    const bus = simBus || SimBus;
    const hooks = shaderHooks || {};
    const maxAniso = (renderer && renderer.capabilities && typeof renderer.capabilities.getMaxAnisotropy === 'function')
        ? Math.min(16, renderer.capabilities.getMaxAnisotropy())
        : 4;
    const texLoader = isBrowserDomAvailable() ? new THREE.TextureLoader() : null;

    const envGroup = new THREE.Group();
    envGroup.name = 'ApexEnvironmentGroup';
    scene.add(envGroup);

    // ------------------------------------------------------------------------
    // 1. SKY, HDRI PMREM CACHE, SUNLIGHT & FOG
    // ------------------------------------------------------------------------
    const sunLight = new THREE.DirectionalLight(0xfff7e8, 2.8);
    sunLight.name = 'sunLight';
    sunLight.position.set(55, 85, -45);
    sunLight.castShadow = true;
    sunLight.shadow.mapSize.set(2048, 2048);
    sunLight.shadow.camera.near = 5;
    sunLight.shadow.camera.far = 220;
    const shadowHalf = 26;
    sunLight.shadow.camera.left = -shadowHalf;
    sunLight.shadow.camera.right = shadowHalf;
    sunLight.shadow.camera.top = shadowHalf;
    sunLight.shadow.camera.bottom = -shadowHalf;
    sunLight.shadow.bias = -0.00014;
    sunLight.shadow.normalBias = 0.022;
    scene.add(sunLight);
    scene.add(sunLight.target);

    const hemiLight = new THREE.HemisphereLight(0xdbeafe, 0x2d3a2e, 0.45);
    scene.add(hemiLight);

    if (!scene.fog) {
        scene.fog = new THREE.FogExp2(WEATHER_PRESETS.day.fogColor, WEATHER_PRESETS.day.fogDensity);
    }

    const sky = new Sky();
    sky.name = 'AtmosphericSky';
    sky.scale.setScalar(4500);
    scene.add(sky);

    // Multi-Layered Hydraulic-Eroded Dolomite Alps & Tuscan Foothills Amphitheater
    const mtnRockDiff = loadTextureSafe(texLoader, 'lib/textures/generated/mountain_rock_diff.jpg', { srgb: true, wrapRepeat: true, anisotropy: maxAniso });
    const mtnRockNor = loadTextureSafe(texLoader, 'lib/textures/generated/mountain_rock_nor.jpg', { wrapRepeat: true, anisotropy: maxAniso });
    let mtnErosionMap;
    if (isBrowserDomAvailable() && texLoader) {
        mtnErosionMap = texLoader.load('lib/textures/generated/mountain_ring_erosion.png', (loadedTex) => {
            // Displace real 3D carved couloir silhouettes along alpineGeo from eroded R channel!
            const img = loadedTex && loadedTex.image;
            const rp = alpineGeo.userData.ridgeProfiles;
            if (img && rp && img.width && img.height) {
                const cvs = createCanvas2D(img.width, img.height);
                if (cvs) {
                    const ctx = cvs.getContext('2d');
                    ctx.drawImage(img, 0, 0);
                    const px = ctx.getImageData(0, 0, img.width, img.height).data;
                    const posAttr = alpineGeo.getAttribute('position');
                    const uvAttr = alpineGeo.getAttribute('uv');
                    for (let i = 0; i < posAttr.count; i++) {
                        const u = uvAttr.getX(i);
                        const v = uvAttr.getY(i);
                        const sx = Math.min(img.width - 1, Math.max(0, Math.floor((u % 1.0) * (img.width - 1))));
                        const sy = Math.min(img.height - 1, Math.max(0, Math.floor((1.0 - v) * (img.height - 1))));
                        const idx = (sy * img.width + sx) * 4;
                        const eroH = px[idx] / 255.0;       // R = hydraulic eroded height
                        const gully = px[idx + 1] / 255.0;  // G = dendritic couloir channel depth
                        const disp = ((eroH - 0.42) * 26.0 - gully * 18.0) * rp[i];
                        posAttr.setY(i, posAttr.getY(i) + disp);
                    }
                    posAttr.needsUpdate = true;
                    alpineGeo.computeVertexNormals();
                }
            }
        });
    } else {
        mtnErosionMap = new THREE.DataTexture(new Uint8Array([128, 0, 0, 255]), 1, 1, THREE.RGBAFormat);
        mtnErosionMap.needsUpdate = true;
    }
    mtnErosionMap.wrapS = THREE.RepeatWrapping;
    mtnErosionMap.wrapT = THREE.ClampToEdgeWrapping;
    mtnErosionMap.anisotropy = Math.min(8, maxAniso);

    const foothillsGeo = buildMountainRingGeometry({
        centerX: 95, centerZ: -70,
        rInner: 455, rOuter: 740,
        radialSegs: 14, angularSegs: 220,
        minPeakH: 46.0, maxPeakH: 96.0,
        isAlpine: false
    });
    const foothillsMat = (typeof hooks.createMountainMaterial === 'function'
        ? hooks.createMountainMaterial({ roughness: 0.94, metalness: 0.0, rockMap: mtnRockDiff, rockNormalMap: mtnRockNor })
        : null) || new THREE.MeshStandardMaterial({
        color: 0xffffff,
        vertexColors: true,
        roughness: 0.94,
        metalness: 0.0,
        side: THREE.DoubleSide
    });
    const foothillsMesh = new THREE.Mesh(foothillsGeo, foothillsMat);
    foothillsMesh.name = 'TuscanFoothillsRing';
    envGroup.add(foothillsMesh);

    const alpineGeo = buildMountainRingGeometry({
        centerX: 95, centerZ: -70,
        rInner: 685, rOuter: 1220,
        radialSegs: 24, angularSegs: 320,
        minPeakH: 118.0, maxPeakH: 255.0,
        isAlpine: true
    });
    const alpineMat = (typeof hooks.createMountainMaterial === 'function'
        ? hooks.createMountainMaterial({
            roughness: 0.92,
            metalness: 0.02,
            rockMap: mtnRockDiff,
            rockNormalMap: mtnRockNor,
            erosionMaskMap: mtnErosionMap,
            usePolarErosion: true
        })
        : null) || new THREE.MeshStandardMaterial({
        color: 0xffffff,
        vertexColors: true,
        roughness: 0.92,
        metalness: 0.02,
        side: THREE.DoubleSide
    });
    const alpineMesh = new THREE.Mesh(alpineGeo, alpineMat);
    alpineMesh.name = 'AlpineGraniteRidge';
    envGroup.add(alpineMesh);

    const hdrCache = new Map();
    const hdrLoading = new Set();
    let pmremGen = null;
    if (renderer && typeof THREE.PMREMGenerator === 'function' && renderer.capabilities) {
        try {
            pmremGen = new THREE.PMREMGenerator(renderer);
            pmremGen.compileEquirectangularShader();
        } catch {
            pmremGen = null;
        }
    }
    const hdrLoader = isBrowserDomAvailable() ? new HDRLoader() : null;
    let currentGroundedSkybox = null;
    let currentWeatherKey = 'day';
    let currentWeatherPreset = WEATHER_PRESETS.day;
    let elapsedTime = 0.0;

    function installEnvironmentTexture(hdrUrl, preset) {
        const entry = hdrCache.get(hdrUrl);
        if (!entry) return;
        scene.environment = entry.envMap;
        scene.environmentIntensity = preset.envIntensity;

        if (currentGroundedSkybox) {
            scene.remove(currentGroundedSkybox);
            currentGroundedSkybox.geometry.dispose();
            currentGroundedSkybox.material.dispose();
            currentGroundedSkybox = null;
        }

        // GroundedSkybox floor lowered to y=-18m so outer meadow grass never gets covered by bright HDR ground sheet!
        sky.visible = false;
        const skybox = new GroundedSkybox(entry.rawTex, 18, 980, 64);
        skybox.position.y = 0;
        skybox.material.color.setHex(preset.skyTint);
        skybox.material.toneMapped = true;
        skybox.material.fog = (preset.id === 'rain');
        if (typeof hooks.enhanceSkyboxMaterial === 'function') {
            hooks.enhanceSkyboxMaterial(skybox.material);
        }
        skybox.renderOrder = -10;
        scene.add(skybox);
        currentGroundedSkybox = skybox;
        scene.background = (preset.id === 'rain') ? new THREE.Color(preset.fogColor) : entry.rawTex;
    }

    function ensureHdriLoaded(hdrUrl, weatherKeyForCallback) {
        if (!hdrLoader || hdrCache.has(hdrUrl) || hdrLoading.has(hdrUrl)) return;
        hdrLoading.add(hdrUrl);
        hdrLoader.load(
            hdrUrl,
            (rawTex) => {
                hdrLoading.delete(hdrUrl);
                rawTex.mapping = THREE.EquirectangularReflectionMapping;
                const envMap = pmremGen ? pmremGen.fromEquirectangular(rawTex).texture : rawTex;
                hdrCache.set(hdrUrl, { rawTex, envMap });
                if (currentWeatherPreset.hdri === hdrUrl) {
                    installEnvironmentTexture(hdrUrl, currentWeatherPreset);
                }
            },
            undefined,
            () => {
                hdrLoading.delete(hdrUrl);
            }
        );
    }

    // ------------------------------------------------------------------------
    // 2. ROAD ASPHALT, PIT LANE, BEVELED KERBS, MARKINGS, GRAVEL & TERRAIN
    // ------------------------------------------------------------------------
    const asphaltDiff = loadTextureSafe(texLoader, 'lib/textures/asphalt_diff.jpg', { srgb: true, wrapRepeat: true, anisotropy: maxAniso });
    const asphaltNor = loadTextureSafe(texLoader, 'lib/textures/asphalt_nor.jpg', { wrapRepeat: true, anisotropy: maxAniso });
    const asphaltRough = loadTextureSafe(texLoader, 'lib/textures/asphalt_rough.jpg', { wrapRepeat: true, anisotropy: maxAniso });
    const puddleMask = loadTextureSafe(texLoader, GENERATED_TEXTURES.puddleMask, { wrapRepeat: true, anisotropy: maxAniso });

    const fallbackAsphaltMat = new THREE.MeshStandardMaterial({
        map: asphaltDiff,
        normalMap: asphaltNor,
        normalScale: new THREE.Vector2(0.85, 0.85),
        roughnessMap: asphaltRough,
        roughness: 0.86,
        metalness: 0.06
    });

    const trackMat = (typeof hooks.createWetAsphaltMaterial === 'function')
        ? (hooks.createWetAsphaltMaterial({
            map: asphaltDiff,
            normalMap: asphaltNor,
            roughnessMap: asphaltRough,
            puddleMap: puddleMask
        }) || fallbackAsphaltMat)
        : fallbackAsphaltMat;

    const { roadGeo, lineGeo } = buildTrackRoadGeometry();
    const trackMesh = new THREE.Mesh(roadGeo, trackMat);
    trackMesh.name = 'trackAsphalt';
    trackMesh.receiveShadow = true;
    envGroup.add(trackMesh);

    const trackLineMat = new THREE.MeshStandardMaterial({
        color: 0xc4cbd4,
        map: createTrackLinesTexture(maxAniso),
        transparent: true,
        roughness: 0.88,
        metalness: 0.02,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1
    });
    const trackLineMesh = new THREE.Mesh(lineGeo, trackLineMat);
    trackLineMesh.name = 'trackLinesOverlay';
    trackLineMesh.receiveShadow = true;
    envGroup.add(trackLineMesh);

    // Start/Finish Checkered Line at Z = 0
    const checkMesh = new THREE.Mesh(
        new THREE.PlaneGeometry(CIRCUIT_CONSTANTS.TRACK_WIDTH - 0.8, 3.0),
        new THREE.MeshStandardMaterial({
            color: 0xc4cbd4,
            map: createCheckeredLineTexture(maxAniso),
            roughness: 0.88,
            metalness: 0.02,
            polygonOffset: true,
            polygonOffsetFactor: -2
        })
    );
    checkMesh.name = 'startFinishLine';
    checkMesh.rotation.x = -Math.PI / 2;
    checkMesh.position.set(0, 0.008, CIRCUIT_CONSTANTS.START_LINE_Z);
    checkMesh.receiveShadow = true;
    envGroup.add(checkMesh);

    // Painted F1/GT3 Starting Grid Boxes (4 AI Rivals + Player P5 at Z = +40)
    const gridSlots = [
        ...RIVAL_CONFIGS.map((r) => ({ x: r.gridSlot.x, z: r.gridSlot.z, num: r.gridSlot.position })),
        { x: CIRCUIT_CONSTANTS.PLAYER_SPAWN.x, z: CIRCUIT_CONSTANTS.PLAYER_SPAWN.z, num: 5 }
    ];
    for (const slot of gridSlots) {
        const y = getTerrainHeight(slot.x, slot.z) + 0.009;
        const gridPlane = new THREE.Mesh(
            new THREE.PlaneGeometry(2.6, 5.2),
            new THREE.MeshStandardMaterial({
                color: 0xc4cbd4,
                map: createGridSlotTexture(slot.num, maxAniso),
                transparent: true,
                roughness: 0.88,
                metalness: 0.02,
                depthWrite: false,
                polygonOffset: true,
                polygonOffsetFactor: -2
            })
        );
        gridPlane.name = `gridBox_P${slot.num}`;
        gridPlane.rotation.x = -Math.PI / 2;
        gridPlane.position.set(slot.x, y, slot.z);
        gridPlane.receiveShadow = true;
        envGroup.add(gridPlane);
    }

    // Pit Lane Road + Markings + Pit Stop Boxes
    const { pitGeo, pitLineGeo } = buildPitLaneGeometry();
    const pitMesh = new THREE.Mesh(pitGeo, trackMat);
    pitMesh.name = 'pitLaneRoad';
    pitMesh.receiveShadow = true;
    envGroup.add(pitMesh);

    const pitLineMesh = new THREE.Mesh(pitLineGeo, new THREE.MeshStandardMaterial({
        color: 0xc4cbd4,
        map: createPitMarkingsTexture(maxAniso),
        transparent: true,
        roughness: 0.88,
        metalness: 0.02,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2
    }));
    pitLineMesh.name = 'pitLaneMarkings';
    pitLineMesh.receiveShadow = true;
    envGroup.add(pitLineMesh);

    // 6 Painted Pit Stop Service Boxes along X = +14.2m (batched into 1 InstancedMesh — saves 17 draw calls!)
    const pitBoxLineMat = new THREE.MeshBasicMaterial({ color: 0xfacc15 });
    const pitBoxUnitGeo = new THREE.PlaneGeometry(1.0, 1.0);
    pitBoxUnitGeo.rotateX(-Math.PI / 2);
    const pitBoxBarsInst = new THREE.InstancedMesh(pitBoxUnitGeo, pitBoxLineMat, 18);
    pitBoxBarsInst.name = 'pitStopBoxLines';
    {
        const pMat = new THREE.Matrix4();
        const pPos = new THREE.Vector3();
        const pQuat = new THREE.Quaternion();
        const pScale = new THREE.Vector3();
        let bi = 0;
        for (let b = 0; b < 6; b++) {
            const bz = 14 - b * 20;
            pPos.set(14.0, 0.009, bz - 2.6);
            pScale.set(2.6, 1.0, 0.16);
            pMat.compose(pPos, pQuat, pScale);
            pitBoxBarsInst.setMatrixAt(bi++, pMat);

            pPos.set(14.0, 0.009, bz + 2.6);
            pMat.compose(pPos, pQuat, pScale);
            pitBoxBarsInst.setMatrixAt(bi++, pMat);

            pPos.set(12.7, 0.009, bz);
            pScale.set(0.16, 1.0, 5.36);
            pMat.compose(pPos, pQuat, pScale);
            pitBoxBarsInst.setMatrixAt(bi++, pMat);
        }
        pitBoxBarsInst.instanceMatrix.needsUpdate = true;
    }
    envGroup.add(pitBoxBarsInst);

    // 3D Beveled Left & Right FIA Kerbs (BOTH guaranteed upward +Y normals!)
    const kerbDiff = loadTextureSafe(texLoader, GENERATED_TEXTURES.kerb.diff, { srgb: true, wrapRepeat: true, anisotropy: maxAniso });
    const kerbNor = loadTextureSafe(texLoader, GENERATED_TEXTURES.kerb.nor, { wrapRepeat: true, anisotropy: maxAniso });
    const kerbRough = loadTextureSafe(texLoader, GENERATED_TEXTURES.kerb.rough, { wrapRepeat: true, anisotropy: maxAniso });

    const kerbMat = new THREE.MeshStandardMaterial({
        map: kerbDiff,
        normalMap: kerbNor,
        normalScale: new THREE.Vector2(0.85, 0.85),
        roughnessMap: kerbRough,
        roughness: 0.72,
        metalness: 0.04
    });

    const { curbLGeo, curbRGeo } = buildBeveledKerbGeometries();
    const curbLMesh = new THREE.Mesh(curbLGeo, kerbMat);
    curbLMesh.name = 'curbL';
    curbLMesh.receiveShadow = true;
    const curbRMesh = new THREE.Mesh(curbRGeo, kerbMat);
    curbRMesh.name = 'curbR';
    curbRMesh.receiveShadow = true;
    envGroup.add(curbLMesh, curbRMesh);

    // Outer Raked Gravel Trap Strips on high-curvature runoff zones
    const gravelGeo = buildGravelTrapsGeometry();
    const rakedGravel = createRakedGravelTextures(maxAniso);
    const gravelMat = new THREE.MeshStandardMaterial({
        color: 0xd9cbb3,
        map: rakedGravel.map,
        normalMap: rakedGravel.normalMap,
        normalScale: new THREE.Vector2(1.85, 1.85),
        roughness: 0.96,
        metalness: 0.01
    });
    const gravelMesh = new THREE.Mesh(gravelGeo, gravelMat);
    gravelMesh.name = 'gravelTraps';
    gravelMesh.receiveShadow = true;
    envGroup.add(gravelMesh);

    // Storm Drainage Grates recessed along track kerb edges every ~36m
    {
        const drainGeo = new THREE.BoxGeometry(0.46, 0.03, 1.65);
        const drainMat = new THREE.MeshStandardMaterial({ color: 0x333840, metalness: 0.68, roughness: 0.56 });
        const drainSpots = [];
        for (let i = 10; i < TRACK_SAMPLES.length; i += 32) {
            const s = TRACK_SAMPLES[i];
            const sideSign = (i % 64 === 10) ? -1 : 1;
            const inPitGap = (sideSign > 0 && s.position.x > 6.5 && s.position.x < 24.0 && s.position.z > -168.0 && s.position.z < 70.0);
            if (inPitGap) continue;
            const off = sideSign * (CIRCUIT_CONSTANTS.HALF_TRACK_WIDTH + 0.34);
            drainSpots.push({ x: s.position.x + s.binormal.x * off, y: s.groundY + 0.008, z: s.position.z + s.binormal.z * off, tangent: s.tangent });
        }
        if (drainSpots.length > 0) {
            const drainInst = new THREE.InstancedMesh(drainGeo, drainMat, drainSpots.length);
            drainInst.name = 'kerbDrainGrates';
            drainInst.receiveShadow = true;
            const dm = new THREE.Matrix4(); const dp = new THREE.Vector3(); const dq = new THREE.Quaternion(); const ds = new THREE.Vector3(1, 1, 1);
            for (let di = 0; di < drainSpots.length; di++) {
                const sp = drainSpots[di];
                dp.set(sp.x, sp.y, sp.z);
                dq.setFromUnitVectors(Z_AXIS, sp.tangent);
                dm.compose(dp, dq, ds);
                drainInst.setMatrixAt(di, dm);
            }
            drainInst.instanceMatrix.needsUpdate = true;
            envGroup.add(drainInst);
        }
    }

    // FIA Emerald-Green & Crimson Painted Tarmac Runoff Aprons outside corner kerbs
    const fiaApronGeo = buildFiaRunoffApronsGeometry();
    const fiaApronMat = new THREE.MeshStandardMaterial({
        color: 0xc8d0da,
        map: createFiaApronTexture(maxAniso),
        normalMap: asphaltNor,
        normalScale: new THREE.Vector2(0.55, 0.55),
        roughness: 0.86,
        metalness: 0.02
    });
    const fiaApronMesh = new THREE.Mesh(fiaApronGeo, fiaApronMat);
    fiaApronMesh.name = 'fiaRunoffAprons';
    fiaApronMesh.receiveShadow = true;
    envGroup.add(fiaApronMesh);

    // Heavy-Braking Corner Rubber Skidmarks along racing line approaches
    const skidN = TRACK_SAMPLES.length;
    const skidMarkers = [];
    for (const apexIdx of [245, 470, 548, 1090]) {
        for (let step = 4; step <= 124; step += 4) {
            const idx = (apexIdx - step + skidN) % skidN;
            const s = TRACK_SAMPLES[idx];
            const fade = 1.0 - step / 128.0;
            for (const tireLat of [-0.82, 0.82]) {
                const d = s.racingOffset + tireLat;
                const sx = s.position.x + s.binormal.x * d;
                const sz = s.position.z + s.binormal.z * d;
                skidMarkers.push({
                    x: sx,
                    y: getTerrainHeight(sx, sz) + 0.007,
                    z: sz,
                    tangent: s.tangent,
                    scaleZ: 4.5,
                    scaleX: 0.85 + fade * 0.35
                });
            }
        }
    }
    if (skidMarkers.length > 0) {
        const skidGeo = new THREE.PlaneGeometry(0.34, 1.0);
        skidGeo.rotateX(-Math.PI / 2);
        const skidMat = new THREE.MeshBasicMaterial({
            color: 0x0b0c0e,
            transparent: true,
            opacity: 0.34,
            depthWrite: false,
            polygonOffset: true,
            polygonOffsetFactor: -1
        });
        const skidInst = new THREE.InstancedMesh(skidGeo, skidMat, skidMarkers.length);
        skidInst.name = 'brakingSkidmarks';
        const smMat = new THREE.Matrix4();
        const smPos = new THREE.Vector3();
        const smQuat = new THREE.Quaternion();
        const smScale = new THREE.Vector3();
        for (let i = 0; i < skidMarkers.length; i++) {
            const sk = skidMarkers[i];
            smPos.set(sk.x, sk.y, sk.z);
            smQuat.setFromUnitVectors(Z_AXIS, sk.tangent);
            smScale.set(sk.scaleX, 1.0, sk.scaleZ);
            smMat.compose(smPos, smQuat, smScale);
            skidInst.setMatrixAt(i, smMat);
        }
        skidInst.instanceMatrix.needsUpdate = true;
        envGroup.add(skidInst);
    }

    // Dynamic Rubber Skidmark Ring Buffer (laid live during braking, ABS & drifting)
    const DYN_SKID_COUNT = 512;
    const dynSkidGeo = new THREE.PlaneGeometry(1.0, 1.0);
    dynSkidGeo.rotateX(-Math.PI / 2);
    const dynSkidMat = new THREE.MeshBasicMaterial({
        color: 0x0a0b0e,
        transparent: true,
        opacity: 0.42,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2
    });
    const dynSkidInst = new THREE.InstancedMesh(dynSkidGeo, dynSkidMat, DYN_SKID_COUNT);
    dynSkidInst.name = 'dynamicSkidmarks';
    dynSkidInst.frustumCulled = false;
    let dynSkidCursor = 0;
    const _dynSkidMat4 = new THREE.Matrix4();
    const _dynSkidPos = new THREE.Vector3(0, -80, 0);
    const _dynSkidQuat = new THREE.Quaternion();
    const _dynSkidScale = new THREE.Vector3(0, 0, 0);
    const _dynSkidDir = new THREE.Vector3();
    _dynSkidMat4.compose(_dynSkidPos, _dynSkidQuat, _dynSkidScale);
    for (let i = 0; i < DYN_SKID_COUNT; i++) dynSkidInst.setMatrixAt(i, _dynSkidMat4);
    dynSkidInst.instanceMatrix.needsUpdate = true;
    envGroup.add(dynSkidInst);

    function emitSkidmark(pos, tangent, width = 0.28, length = 0.85) {
        if (!pos || !tangent) return;
        const idx = dynSkidCursor;
        dynSkidCursor = (idx + 1) % DYN_SKID_COUNT;
        const gx = pos.x;
        const gz = pos.z;
        const gy = (typeof pos.y === 'number' ? pos.y : getTerrainHeight(gx, gz)) + 0.014;
        _dynSkidDir.set(tangent.x || 0, 0, tangent.z || 1);
        if (_dynSkidDir.lengthSq() < 1e-6) _dynSkidDir.set(0, 0, 1);
        else _dynSkidDir.normalize();
        _dynSkidPos.set(gx, gy, gz);
        _dynSkidQuat.setFromUnitVectors(Z_AXIS, _dynSkidDir);
        _dynSkidScale.set(clamp(width, 0.14, 0.65), 1.0, clamp(length, 0.25, 2.2));
        _dynSkidMat4.compose(_dynSkidPos, _dynSkidQuat, _dynSkidScale);
        dynSkidInst.setMatrixAt(idx, _dynSkidMat4);
        dynSkidInst.instanceMatrix.needsUpdate = true;
    }

    // Surrounding Terrain matching getTerrainHeight(x, z)
    const grassDiff = loadTextureSafe(texLoader, 'lib/textures/grass_diff.jpg', { srgb: true, wrapRepeat: true, anisotropy: maxAniso });
    const grassNor = loadTextureSafe(texLoader, 'lib/textures/grass_nor.jpg', { wrapRepeat: true, anisotropy: maxAniso });
    const grassRough = loadTextureSafe(texLoader, 'lib/textures/grass_rough.jpg', { wrapRepeat: true, anisotropy: maxAniso });

    const terrainGeo = buildTerrainGeometry();
    const fallbackTerrainMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        vertexColors: true,
        map: grassDiff,
        normalMap: grassNor,
        normalScale: new THREE.Vector2(0.80, 0.80),
        roughnessMap: grassRough,
        roughness: 0.90,
        metalness: 0.01
    });
    const terrainMat = (typeof hooks.createTerrainMaterial === 'function')
        ? (hooks.createTerrainMaterial({
            map: grassDiff,
            normalMap: grassNor,
            roughnessMap: grassRough
        }) || fallbackTerrainMat)
        : fallbackTerrainMat;
    const terrainMesh = new THREE.Mesh(terrainGeo, terrainMat);
    terrainMesh.name = 'circuitTerrain';
    terrainMesh.receiveShadow = true;
    envGroup.add(terrainMesh);

    // Lush 3-Layer 3D Meadow:
    // Layer A: Dense 5-blade V-creased verge turf (4 frustum-culled sectors)
    // Layer B: Tall wild meadow grass w/ golden seed plumes (outer embankments)
    // Layer C: Genuine 3D Tuscan wildflowers (curved stems + cupped 3D petals, ZERO 2D sprites!)
    const GRASS_SECTORS = 4;
    const grassTuftGeo = createGrassTuftGeometry();
    const tallGrassGeo = createTallGrassTuftGeometry();
    const wildflowerGeo = create3dWildflowerClumpGeometry();

    const grassBladeMat = (typeof hooks.createGrassBladeMaterial === 'function')
        ? hooks.createGrassBladeMaterial({ baseColorHex: 0x456628, tipColorHex: 0x86a846 })
        : new THREE.MeshStandardMaterial({ color: 0x5c7e34, vertexColors: true, roughness: 0.88, side: THREE.DoubleSide });
    const tallGrassMat = (typeof hooks.createGrassBladeMaterial === 'function')
        ? hooks.createGrassBladeMaterial({ baseColorHex: 0x4a6b2b, tipColorHex: 0xb0a44e })
        : new THREE.MeshStandardMaterial({ color: 0x6f8c3a, vertexColors: true, roughness: 0.88, side: THREE.DoubleSide });
    const wildflowerMat = (typeof hooks.createWildflowerMaterial === 'function')
        ? hooks.createWildflowerMaterial(null)
        : new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.68, side: THREE.DoubleSide });

    const grassBuckets = [[], [], [], []];
    const tallGrassBuckets = [[], [], [], []];
    const flowerBuckets = [[], [], [], []];
    const grassColScratch = new THREE.Color();
    const _grassSurf = {};
    for (let i = 0; i < TRACK_SAMPLES.length; i += 2) {
        const s = TRACK_SAMPLES[i];
        const sector = Math.min(GRASS_SECTORS - 1, Math.floor((i / TRACK_SAMPLES.length) * GRASS_SECTORS));
        for (const sideSign of [-1, 1]) {
            // Layer A: dense soft verge lawn turf hugging concrete plinths & kerbs
            const perEdge = 8;
            for (let k = 0; k < perEdge; k++) {
                const seed = i * 31.7 + sideSign * 19.3 + k * 71.1;
                const dOff = sideSign * (CIRCUIT_CONSTANTS.BARRIER_OFFSET + 0.25 + seededRand(seed) * 10.5);
                const gx = s.position.x + s.binormal.x * dOff + (seededRand(seed + 1) - 0.5) * 2.2;
                const gz = s.position.z + s.binormal.z * dOff + (seededRand(seed + 2) - 0.5) * 2.2;
                if (gx > -38 && gx < -14 && gz > -104 && gz < -16) continue;
                if (gx > 9 && gx < 47 && gz > -115 && gz < 36) continue;
                const sf = queryTrackSurface(gx, gz, _grassSurf);
                if (Math.abs(sf.signedOffset) < CIRCUIT_CONSTANTS.KERB_OUTER_OFFSET + 1.0 || sf.onPit) continue;
                grassBuckets[sector].push({
                    x: gx,
                    y: getTerrainHeight(gx, gz) - 0.02,
                    z: gz,
                    rotY: seededRand(seed + 3) * Math.PI * 2,
                    sx: 0.85 + seededRand(seed + 4) * 1.15,
                    sy: 0.75 + seededRand(seed + 5) * 1.45,
                    shade: 0.78 + seededRand(seed + 6) * 0.42
                });
            }
            // Layer B: tall wispy wild meadow grass on outer verges & hillsides
            if (i % 4 === 0) {
                for (let k = 0; k < 2; k++) {
                    const seed = i * 53.3 + sideSign * 37.9 + k * 97.7;
                    const dOff = sideSign * (CIRCUIT_CONSTANTS.BARRIER_OFFSET + 3.2 + seededRand(seed) * 21.0);
                    const gx = s.position.x + s.binormal.x * dOff + (seededRand(seed + 1) - 0.5) * 3.0;
                    const gz = s.position.z + s.binormal.z * dOff + (seededRand(seed + 2) - 0.5) * 3.0;
                    if (gx > -42 && gx < -12 && gz > -108 && gz < -14) continue;
                    if (gx > 8 && gx < 50 && gz > -118 && gz < 38) continue;
                    const sf = queryTrackSurface(gx, gz, _grassSurf);
                    if (Math.abs(sf.signedOffset) < CIRCUIT_CONSTANTS.BARRIER_OFFSET + 1.8 || sf.onPit) continue;
                    tallGrassBuckets[sector].push({
                        x: gx,
                        y: getTerrainHeight(gx, gz) - 0.03,
                        z: gz,
                        rotY: seededRand(seed + 3) * Math.PI * 2,
                        sx: 0.90 + seededRand(seed + 4) * 1.10,
                        sy: 0.82 + seededRand(seed + 5) * 1.15,
                        shade: 0.82 + seededRand(seed + 6) * 0.36
                    });
                }
            }
            // Layer C: genuine 3D wildflower clumps nestled visibly along trackside embankments
            if (i % 3 === 0) {
                const seed = i * 79.1 + sideSign * 43.3;
                const dOff = sideSign * (CIRCUIT_CONSTANTS.BARRIER_OFFSET + 0.75 + seededRand(seed) * 9.5);
                const fx = s.position.x + s.binormal.x * dOff + (seededRand(seed + 1) - 0.5) * 2.5;
                const fz = s.position.z + s.binormal.z * dOff + (seededRand(seed + 2) - 0.5) * 2.5;
                if (fx > -40 && fx < -12 && fz > -106 && fz < -14) continue;
                if (fx > 8 && fx < 48 && fz > -116 && fz < 38) continue;
                const sf = queryTrackSurface(fx, fz, _grassSurf);
                if (Math.abs(sf.signedOffset) < CIRCUIT_CONSTANTS.BARRIER_OFFSET + 0.45 || sf.onPit) continue;
                flowerBuckets[sector].push({
                    x: fx,
                    y: getTerrainHeight(fx, fz) - 0.015,
                    z: fz,
                    rotY: seededRand(seed + 3) * Math.PI * 2,
                    sx: 1.18 + seededRand(seed + 4) * 0.72,
                    sy: 1.05 + seededRand(seed + 5) * 0.65,
                    shade: 0.92 + seededRand(seed + 6) * 0.18
                });
            }
        }
    }
    const scalableGrassMeshes = [];
    const scalableWildflowerMeshes = [];
    let grassTuftCount = 0;
    let wildflowerCount = 0;
    {
        const gm = new THREE.Matrix4(); const gp = new THREE.Vector3(); const gq = new THREE.Quaternion(); const gs = new THREE.Vector3();
        const ge = new THREE.Euler();
        for (let s = 0; s < GRASS_SECTORS; s++) {
            const list = grassBuckets[s];
            if (list.length > 0) {
                grassTuftCount += list.length;
                const gInst = new THREE.InstancedMesh(grassTuftGeo, grassBladeMat, list.length);
                gInst.name = `grassTufts_s${s}`;
                gInst.castShadow = false;
                gInst.receiveShadow = true;
                gInst.frustumCulled = true;
                for (let i = 0; i < list.length; i++) {
                    const it = list[i];
                    ge.set(0, it.rotY, 0);
                    gq.setFromEuler(ge);
                    gp.set(it.x, it.y, it.z);
                    gs.set(it.sx, it.sy, it.sx);
                    gm.compose(gp, gq, gs);
                    gInst.setMatrixAt(i, gm);
                    const warmShift = (seededRand(i * 17.1 + s * 91.3) - 0.5) * 0.14;
                    grassColScratch.setRGB(it.shade * (1.0 + warmShift), it.shade, it.shade * (0.90 - warmShift * 0.5));
                    gInst.setColorAt(i, grassColScratch);
                }
                gInst.instanceMatrix.needsUpdate = true;
                if (gInst.instanceColor) gInst.instanceColor.needsUpdate = true;
                gInst.computeBoundingBox();
                gInst.computeBoundingSphere();
                envGroup.add(gInst);
                scalableGrassMeshes.push({ inst: gInst, maxCount: list.length });
            }

            const tList = tallGrassBuckets[s];
            if (tList.length > 0) {
                grassTuftCount += tList.length;
                const tInst = new THREE.InstancedMesh(tallGrassGeo, tallGrassMat, tList.length);
                tInst.name = `tallGrass_s${s}`;
                tInst.castShadow = false;
                tInst.receiveShadow = true;
                tInst.frustumCulled = true;
                for (let i = 0; i < tList.length; i++) {
                    const it = tList[i];
                    ge.set(0, it.rotY, 0);
                    gq.setFromEuler(ge);
                    gp.set(it.x, it.y, it.z);
                    gs.set(it.sx, it.sy, it.sx);
                    gm.compose(gp, gq, gs);
                    tInst.setMatrixAt(i, gm);
                    const warmShift = (seededRand(i * 23.7 + s * 59.1) - 0.5) * 0.18;
                    grassColScratch.setRGB(it.shade * (1.04 + warmShift), it.shade * 0.98, it.shade * (0.86 - warmShift * 0.4));
                    tInst.setColorAt(i, grassColScratch);
                }
                tInst.instanceMatrix.needsUpdate = true;
                if (tInst.instanceColor) tInst.instanceColor.needsUpdate = true;
                tInst.computeBoundingBox();
                tInst.computeBoundingSphere();
                envGroup.add(tInst);
                scalableGrassMeshes.push({ inst: tInst, maxCount: tList.length });
            }

            const fList = flowerBuckets[s];
            if (fList.length > 0) {
                wildflowerCount += fList.length;
                const fInst = new THREE.InstancedMesh(wildflowerGeo, wildflowerMat, fList.length);
                fInst.name = `wildflowers3d_s${s}`;
                fInst.castShadow = false;
                fInst.receiveShadow = true;
                fInst.frustumCulled = true;
                for (let i = 0; i < fList.length; i++) {
                    const it = fList[i];
                    ge.set(0, it.rotY, 0);
                    gq.setFromEuler(ge);
                    gp.set(it.x, it.y, it.z);
                    gs.set(it.sx, it.sy, it.sx);
                    gm.compose(gp, gq, gs);
                    fInst.setMatrixAt(i, gm);
                    grassColScratch.setRGB(it.shade, it.shade * 0.99, it.shade * 0.96);
                    fInst.setColorAt(i, grassColScratch);
                }
                fInst.instanceMatrix.needsUpdate = true;
                if (fInst.instanceColor) fInst.instanceColor.needsUpdate = true;
                fInst.computeBoundingBox();
                fInst.computeBoundingSphere();
                envGroup.add(fInst);
                scalableWildflowerMeshes.push({ inst: fInst, maxCount: fList.length });
            }
        }
    }

    // Weathered Mossy Limestone Embankment Boulders (~135 boulders outside runoff traps & foothill bases)
    const boulderGeo = createBoulderGeometry();
    const boulderMat = new THREE.MeshStandardMaterial({
        color: 0xd0d4d8,
        vertexColors: true,
        normalMap: rakedGravel.normalMap,
        normalScale: new THREE.Vector2(0.55, 0.55),
        roughness: 0.90,
        metalness: 0.02
    });
    const boulderList = [];
    for (let bi = 0; bi < 140; bi++) {
        const idx = Math.floor(seededRand(bi * 31.7 + 7.1) * TRACK_SAMPLES.length);
        const s = TRACK_SAMPLES[idx];
        const sideSign = seededRand(bi * 19.3) > 0.5 ? 1 : -1;
        const dOff = sideSign * (CIRCUIT_CONSTANTS.BARRIER_OFFSET + 6.5 + seededRand(bi * 43.1) * 42.0);
        const bx = s.position.x + s.binormal.x * dOff;
        const bz = s.position.z + s.binormal.z * dOff;
        if (bx > -42 && bx < 50 && bz > -130 && bz < 48) continue;
        const sf = queryTrackSurface(bx, bz, _grassSurf);
        if (Math.abs(sf.signedOffset) < CIRCUIT_CONSTANTS.BARRIER_OFFSET + 5.0 || sf.onPit) continue;
        boulderList.push({
            x: bx, y: getTerrainHeight(bx, bz) - 0.10, z: bz,
            rotY: seededRand(bi * 11.9) * Math.PI * 2,
            sx: 0.7 + seededRand(bi * 5.3) * 1.9,
            sy: 0.55 + seededRand(bi * 7.7) * 1.25,
            sz: 0.7 + seededRand(bi * 13.1) * 1.7
        });
    }
    const boulderCount = boulderList.length;
    if (boulderCount > 0) {
        const boulderInst = new THREE.InstancedMesh(boulderGeo, boulderMat, boulderCount);
        boulderInst.name = 'embankmentBoulders';
        boulderInst.castShadow = false;
        boulderInst.receiveShadow = true;
        const bm = new THREE.Matrix4(); const bp = new THREE.Vector3(); const bq = new THREE.Quaternion(); const bs = new THREE.Vector3(); const be = new THREE.Euler();
        for (let i = 0; i < boulderCount; i++) {
            const b = boulderList[i];
            be.set((seededRand(i * 3.1) - 0.5) * 0.2, b.rotY, (seededRand(i * 4.7) - 0.5) * 0.2);
            bq.setFromEuler(be);
            bp.set(b.x, b.y, b.z);
            bs.set(b.sx, b.sy, b.sz);
            bm.compose(bp, bq, bs);
            boulderInst.setMatrixAt(i, bm);
        }
        boulderInst.instanceMatrix.needsUpdate = true;
        boulderInst.computeBoundingBox();
        boulderInst.computeBoundingSphere();
        envGroup.add(boulderInst);
    }

    // ------------------------------------------------------------------------
    // 3. CONTINUOUS SAFETY INFRASTRUCTURE (CORRUGATED W-BEAM ARMCO, PIT WALL, TECPRO, CATCH FENCE, BOLLARDS)
    // ------------------------------------------------------------------------
    const barrierSegments = buildBarrierSegments();
    const armcoPbr = createArmcoWBeamTextures(maxAniso);
    const armcoMat = new THREE.MeshStandardMaterial({
        color: 0xc8d0da,
        map: armcoPbr.map,
        normalMap: armcoPbr.normalMap,
        normalScale: new THREE.Vector2(1.45, 1.45),
        roughnessMap: armcoPbr.roughnessMap,
        metalness: 0.62,
        roughness: 1.0, // roughnessMap encodes 0.50..0.82 -> eliminates blinding Sunset laser bar!
        envMapIntensity: 0.72
    });
    const armcoPostMat = new THREE.MeshStandardMaterial({ color: 0x646e7a, metalness: 0.60, roughness: 0.62 });
    // Double-Tier FIA Corrugated W-Beam Armco Guardrail + Grounded Concrete Strip Curb + Bolted Spacer Blocks!
    const armcoRailGeo = new THREE.BoxGeometry(0.18, 0.36, 1.0); // upper & lower W-beam rails
    const armcoCurbGeo = new THREE.BoxGeometry(0.32, 0.22, 1.0); // continuous grounded concrete footing plinth
    const armcoPostGeo = new THREE.BoxGeometry(0.14, 1.02, 0.16);
    const armcoBasePlateGeo = new THREE.BoxGeometry(0.28, 0.05, 0.28);

    const railInst = new THREE.InstancedMesh(armcoRailGeo, armcoMat, barrierSegments.length);
    railInst.name = 'armcoRails';
    railInst.castShadow = true;
    railInst.receiveShadow = true;

    const railLowInst = new THREE.InstancedMesh(armcoRailGeo, armcoMat, barrierSegments.length);
    railLowInst.name = 'armcoRailsLower';
    railLowInst.castShadow = false;
    railLowInst.receiveShadow = true;

    const armcoCurbMat = new THREE.MeshStandardMaterial({ color: 0x8d959e, roughness: 0.90, metalness: 0.04 });
    const curbPlinthInst = new THREE.InstancedMesh(armcoCurbGeo, armcoCurbMat, barrierSegments.length);
    curbPlinthInst.name = 'armcoConcretePlinth';
    curbPlinthInst.castShadow = false;
    curbPlinthInst.receiveShadow = true;

    const postInst = new THREE.InstancedMesh(armcoPostGeo, armcoPostMat, barrierSegments.length);
    postInst.name = 'armcoPosts';
    postInst.castShadow = false;
    postInst.receiveShadow = true;

    const plateInst = new THREE.InstancedMesh(armcoBasePlateGeo, armcoPostMat, barrierSegments.length);
    plateInst.name = 'armcoBasePlates';

    const _dummyMat = new THREE.Matrix4();
    const _dummyPos = new THREE.Vector3();
    const _dummyQuat = new THREE.Quaternion();
    const _dummyScale = new THREE.Vector3();
    const _segDir = new THREE.Vector3();

    const delineatorSpots = [];
    for (let i = 0; i < barrierSegments.length; i++) {
        const seg = barrierSegments[i];
        _segDir.set(seg.bx - seg.ax, seg.by - seg.ay, seg.bz - seg.az);
        const segLen = _segDir.length();
        if (segLen > 1e-4) _segDir.divideScalar(segLen);
        else _segDir.set(0, 0, 1);

        _dummyQuat.setFromUnitVectors(Z_AXIS, _segDir);
        const mx = (seg.ax + seg.bx) * 0.5;
        const my = (seg.ay + seg.by) * 0.5;
        const mz = (seg.az + seg.bz) * 0.5;

        // Upper W-beam rail
        _dummyPos.set(mx, my + 0.72, mz);
        _dummyScale.set(1, 1, segLen * 1.04); // 4% overlap guarantees 0.0m gap!
        _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
        railInst.setMatrixAt(i, _dummyMat);

        // Lower W-beam rub-rail
        _dummyPos.set(mx, my + 0.34, mz);
        _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
        railLowInst.setMatrixAt(i, _dummyMat);

        // Continuous grounded concrete curb plinth eliminating air gap under Armco!
        _dummyPos.set(mx, my + 0.06, mz);
        _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
        curbPlinthInst.setMatrixAt(i, _dummyMat);

        _dummyPos.set(seg.ax, seg.ay + 0.48, seg.az);
        _dummyScale.set(1, 1, 1);
        _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
        postInst.setMatrixAt(i, _dummyMat);

        _dummyPos.set(seg.ax, seg.ay + 0.17, seg.az);
        _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
        plateInst.setMatrixAt(i, _dummyMat);

        if (i % 5 === 0) {
            delineatorSpots.push({ x: seg.ax, y: seg.ay + 0.99, z: seg.az, quat: _dummyQuat.clone(), isAmber: (i % 10 === 0) });
        }
    }
    railInst.instanceMatrix.needsUpdate = true;
    railLowInst.instanceMatrix.needsUpdate = true;
    curbPlinthInst.instanceMatrix.needsUpdate = true;
    postInst.instanceMatrix.needsUpdate = true;
    plateInst.instanceMatrix.needsUpdate = true;
    envGroup.add(railInst, railLowInst, curbPlinthInst, postInst, plateInst);

    // Subtle red/amber corner delineator reflectors mounted atop Armco posts
    if (delineatorSpots.length > 0) {
        const delinGeo = new THREE.BoxGeometry(0.14, 0.14, 0.07);
        const delinMat = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0x220804, roughness: 0.32, metalness: 0.15 });
        const delinInst = new THREE.InstancedMesh(delinGeo, delinMat, delineatorSpots.length);
        delinInst.name = 'armcoDelineators';
        const dCol = new THREE.Color();
        _dummyScale.set(1, 1, 1);
        for (let di = 0; di < delineatorSpots.length; di++) {
            const ds = delineatorSpots[di];
            _dummyPos.set(ds.x, ds.y, ds.z);
            _dummyMat.compose(_dummyPos, ds.quat, _dummyScale);
            delinInst.setMatrixAt(di, _dummyMat);
            dCol.setHex(ds.isAmber ? 0xd97706 : 0xc81e1e);
            delinInst.setColorAt(di, dCol);
        }
        delinInst.instanceMatrix.needsUpdate = true;
        if (delinInst.instanceColor) delinInst.instanceColor.needsUpdate = true;
        envGroup.add(delinInst);
    }

    // Flexible FIA Orange/White Corner Apex Bollards along inside high-curvature kerbs
    const bollardList = [];
    for (let i = 0; i < TRACK_SAMPLES.length; i += 14) {
        const s = TRACK_SAMPLES[i];
        const absK = Math.abs(s.curvature);
        if (absK < 0.014) continue;
        const inSign = s.curvature > 0 ? 1 : -1;
        const dOff = inSign * (CIRCUIT_CONSTANTS.KERB_OUTER_OFFSET + 0.18);
        const bx = s.position.x + s.binormal.x * dOff;
        const bz = s.position.z + s.binormal.z * dOff;
        if (bx > 6 && bx < 24 && bz > -168 && bz < 70) continue;
        bollardList.push({ x: bx, y: getTerrainHeight(bx, bz), z: bz });
    }
    const bollardCount = bollardList.length;
    if (bollardCount > 0) {
        const bStemGeo = new THREE.CylinderGeometry(0.065, 0.075, 0.72, 10);
        const bBandGeo = new THREE.CylinderGeometry(0.069, 0.069, 0.14, 10);
        const bStemInst = new THREE.InstancedMesh(bStemGeo, new THREE.MeshStandardMaterial({ color: 0xea580c, roughness: 0.48 }), bollardCount);
        const bBandInst = new THREE.InstancedMesh(bBandGeo, new THREE.MeshStandardMaterial({ color: 0xf1f5f9, emissive: 0x1e293b, emissiveIntensity: 0.25, roughness: 0.35 }), bollardCount);
        bStemInst.name = 'apexBollards';
        bStemInst.castShadow = false;
        _dummyQuat.identity();
        _dummyScale.set(1, 1, 1);
        for (let bi = 0; bi < bollardCount; bi++) {
            const bl = bollardList[bi];
            _dummyPos.set(bl.x, bl.y + 0.36, bl.z);
            _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
            bStemInst.setMatrixAt(bi, _dummyMat);
            _dummyPos.set(bl.x, bl.y + 0.56, bl.z);
            _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
            bBandInst.setMatrixAt(bi, _dummyMat);
        }
        bStemInst.instanceMatrix.needsUpdate = true;
        bBandInst.instanceMatrix.needsUpdate = true;
        envGroup.add(bStemInst, bBandInst);
    }

    // Weathered Precast Concrete Pit Wall + 5 Team Timing Monitor Perches along X = 9.25 (Z = -112 .. +28)
    const concretePbr = createConcretePanelTextures(maxAniso);
    concretePbr.map.repeat.set(12, 1);
    concretePbr.normalMap.repeat.set(12, 1);
    const pitWallGroup = new THREE.Group();
    pitWallGroup.name = 'pitWall';
    const pitWallLen = CIRCUIT_CONSTANTS.PIT_WALL_START_Z - CIRCUIT_CONSTANTS.PIT_WALL_END_Z; // 140m
    const pitWallCenterZ = (CIRCUIT_CONSTANTS.PIT_WALL_START_Z + CIRCUIT_CONSTANTS.PIT_WALL_END_Z) * 0.5; // -42m
    const pitWallConcrete = new THREE.Mesh(
        new THREE.BoxGeometry(CIRCUIT_CONSTANTS.PIT_WALL_HALF_THICKNESS * 2, 1.05, pitWallLen),
        new THREE.MeshStandardMaterial({
            color: 0x9aa4b0,
            map: concretePbr.map,
            normalMap: concretePbr.normalMap,
            normalScale: new THREE.Vector2(0.95, 0.95),
            roughness: 0.86,
            metalness: 0.03
        })
    );
    pitWallConcrete.position.set(CIRCUIT_CONSTANTS.PIT_WALL_X, 0.525, pitWallCenterZ);
    pitWallConcrete.castShadow = true;
    pitWallConcrete.receiveShadow = true;
    const pitWallCap = new THREE.Mesh(
        new THREE.BoxGeometry(CIRCUIT_CONSTANTS.PIT_WALL_HALF_THICKNESS * 2 + 0.06, 0.14, pitWallLen),
        new THREE.MeshStandardMaterial({ color: 0xa61c1c, roughness: 0.62, metalness: 0.08 })
    );
    pitWallCap.position.set(CIRCUIT_CONSTANTS.PIT_WALL_X, 1.08, pitWallCenterZ);
    pitWallGroup.add(pitWallConcrete, pitWallCap);

    // 5 Motorsport Team Timing Monitor Perches (dual glowing telemetry screens, canopies, antennas)
    const pitScreenTex = createPitWallScreenTexture(maxAniso);
    const pitScreenMat = new THREE.MeshStandardMaterial({
        map: pitScreenTex,
        emissiveMap: pitScreenTex,
        emissive: 0xffffff,
        emissiveIntensity: 0.65,
        roughness: 0.25
    });
    const perchFrameMat = new THREE.MeshStandardMaterial({ color: 0x1c212b, metalness: 0.62, roughness: 0.48 });
    for (let pi = 0; pi < 5; pi++) {
        const pz = -12.0 - pi * 20.0;
        if (Math.abs(pz) < 6.0) continue; // keep Z=0 gantry pillar clear
        const perchDesk = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.14, 3.2), perchFrameMat);
        perchDesk.position.set(CIRCUIT_CONSTANTS.PIT_WALL_X + 0.62, 1.24, pz);
        const perchHood = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.10, 3.4), perchFrameMat);
        perchHood.position.set(CIRCUIT_CONSTANTS.PIT_WALL_X + 0.66, 2.38, pz);
        const perchPostN = new THREE.Mesh(new THREE.BoxGeometry(0.08, 1.24, 0.08), perchFrameMat);
        perchPostN.position.set(CIRCUIT_CONSTANTS.PIT_WALL_X + 0.18, 1.76, pz - 1.52);
        const perchPostS = new THREE.Mesh(new THREE.BoxGeometry(0.08, 1.24, 0.08), perchFrameMat);
        perchPostS.position.set(CIRCUIT_CONSTANTS.PIT_WALL_X + 0.18, 1.76, pz + 1.52);
        const scrA = new THREE.Mesh(new THREE.PlaneGeometry(0.92, 0.46), pitScreenMat);
        scrA.position.set(CIRCUIT_CONSTANTS.PIT_WALL_X + 0.42, 1.74, pz - 0.66);
        scrA.rotation.y = Math.PI * 0.5;
        const scrB = new THREE.Mesh(new THREE.PlaneGeometry(0.92, 0.46), pitScreenMat);
        scrB.position.set(CIRCUIT_CONSTANTS.PIT_WALL_X + 0.42, 1.74, pz + 0.66);
        scrB.rotation.y = Math.PI * 0.5;
        pitWallGroup.add(perchDesk, perchHood, perchPostN, perchPostS, scrA, scrB);
    }
    envGroup.add(pitWallGroup);

    // Red/White Tecpro Barriers (fast sweepers) & Stacked Tire Barrier Walls (sharp apexes)
    const tecproPositions = [];
    const tireBarrierPositions = [];
    const N = TRACK_SAMPLES.length;
    for (let i = 0; i < N; i += 3) {
        const s = TRACK_SAMPLES[i];
        const absK = Math.abs(s.curvature);
        if (absK > 0.0155) {
            const sideSign = s.curvature > 0 ? -1 : 1; // outside of corner
            const inPitApron = (s.position.x > 4 && s.position.x < 24 && s.position.z > -176 && s.position.z < 76);
            if (sideSign > 0 && inPitApron) continue;
            const dOff = sideSign * (CIRCUIT_CONSTANTS.BARRIER_OFFSET - 0.36);
            const tx = s.position.x + s.binormal.x * dOff;
            const tz = s.position.z + s.binormal.z * dOff;
            const ty = getTerrainHeight(tx, tz);
            if (absK > 0.0215) {
                tireBarrierPositions.push({ x: tx, y: ty, z: tz, tangent: s.tangent, isRed: (tireBarrierPositions.length % 2 === 0) });
            } else {
                tecproPositions.push({ x: tx, y: ty, z: tz, tangent: s.tangent, isRed: (tecproPositions.length % 2 === 0) });
            }
        }
    }
    if (tecproPositions.length > 0) {
        const tecproGeo = new THREE.BoxGeometry(0.55, 0.92, 2.2);
        const redCount = tecproPositions.filter((p) => p.isRed).length;
        const whiteCount = tecproPositions.length - redCount;
        const tecRedInst = new THREE.InstancedMesh(tecproGeo, new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.45 }), Math.max(1, redCount));
        const tecWhiteInst = new THREE.InstancedMesh(tecproGeo, new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.45 }), Math.max(1, whiteCount));
        tecRedInst.castShadow = true;
        tecWhiteInst.castShadow = true;
        let ri = 0;
        let wi = 0;
        for (const tp of tecproPositions) {
            _dummyQuat.setFromUnitVectors(Z_AXIS, tp.tangent);
            _dummyPos.set(tp.x, tp.y + 0.46, tp.z);
            _dummyScale.set(1, 1, 1);
            _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
            if (tp.isRed) tecRedInst.setMatrixAt(ri++, _dummyMat);
            else tecWhiteInst.setMatrixAt(wi++, _dummyMat);
        }
        tecRedInst.count = ri;
        tecWhiteInst.count = wi;
        tecRedInst.instanceMatrix.needsUpdate = true;
        tecWhiteInst.instanceMatrix.needsUpdate = true;
        envGroup.add(tecRedInst, tecWhiteInst);
    }
    if (tireBarrierPositions.length > 0) {
        // Real 3-high stacked torus rubber tires (not plain flat solid cylinders!)
        const torusGeo = new THREE.TorusGeometry(0.28, 0.135, 8, 12);
        torusGeo.rotateX(Math.PI * 0.5);
        const tRedCount = tireBarrierPositions.filter((p) => p.isRed).length;
        const tWhiteCount = tireBarrierPositions.length - tRedCount;
        const tireRedInst = new THREE.InstancedMesh(torusGeo, new THREE.MeshStandardMaterial({ color: 0xb91c1c, roughness: 0.78 }), Math.max(1, tRedCount * 3));
        tireRedInst.name = 'tireBarrierRed';
        tireRedInst.castShadow = true;
        tireRedInst.receiveShadow = true;
        const tireWhiteInst = new THREE.InstancedMesh(torusGeo, new THREE.MeshStandardMaterial({ color: 0xd4dae2, roughness: 0.78 }), Math.max(1, tWhiteCount * 3));
        tireWhiteInst.name = 'tireBarrierWhite';
        tireWhiteInst.castShadow = true;
        tireWhiteInst.receiveShadow = true;
        let tri = 0;
        let twi = 0;
        for (const tp of tireBarrierPositions) {
            _dummyQuat.identity();
            for (let layer = 0; layer < 3; layer++) {
                _dummyPos.set(tp.x, tp.y + 0.14 + layer * 0.27, tp.z);
                _dummyScale.set(1, 1, 1);
                _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
                if (tp.isRed) tireRedInst.setMatrixAt(tri++, _dummyMat);
                else tireWhiteInst.setMatrixAt(twi++, _dummyMat);
            }
        }
        tireRedInst.count = tri;
        tireWhiteInst.count = twi;
        tireRedInst.instanceMatrix.needsUpdate = true;
        tireWhiteInst.instanceMatrix.needsUpdate = true;
        envGroup.add(tireRedInst, tireWhiteInst);
    }

    // FIA Catch Fencing (alphaTest double-sided dark chainlink + posts) behind grandstand & major corners
    const fencePlacements = [];
    // Grandstand straight fence at X = -12.0, Z = -104 .. -16
    for (let z = -104; z < -16; z += 4.0) {
        fencePlacements.push({
            ax: -12.0, ay: getTerrainHeight(-12.0, z), az: z,
            bx: -12.0, by: getTerrainHeight(-12.0, z + 4.0), bz: z + 4.0
        });
    }
    // Pit Wall upper catch fence (split cleanly around Z=0 gantry pillar!)
    for (const [zStart, zEnd] of [[-110, -4], [4, 26]]) {
        for (let z = zStart; z < zEnd; z += 4.0) {
            const zNext = Math.min(zEnd, z + 4.0);
            fencePlacements.push({
                ax: CIRCUIT_CONSTANTS.PIT_WALL_X, ay: 1.12, az: z,
                bx: CIRCUIT_CONSTANTS.PIT_WALL_X, by: 1.12, bz: zNext
            });
        }
    }
    // Outer catch fencing at high-curvature corners
    for (let i = 0; i < N; i += 4) {
        const s = TRACK_SAMPLES[i];
        const sNext = TRACK_SAMPLES[(i + 4) % N];
        if (Math.abs(s.curvature) > 0.017) {
            const sideSign = s.curvature > 0 ? -1 : 1;
            const dOff = sideSign * (CIRCUIT_CONSTANTS.BARRIER_OFFSET + 0.35);
            const ax = s.position.x + s.binormal.x * dOff;
            const az = s.position.z + s.binormal.z * dOff;
            const bx = sNext.position.x + sNext.binormal.x * dOff;
            const bz = sNext.position.z + sNext.binormal.z * dOff;
            if (ax > -2 && ax < 24 && az > -176 && az < 76 && sideSign > 0) continue;
            fencePlacements.push({
                ax, ay: getTerrainHeight(ax, az) + 0.85, az,
                bx, by: getTerrainHeight(bx, bz) + 0.85, bz
            });
        }
    }

    if (fencePlacements.length > 0) {
        const fenceTex = createCatchFenceTexture(maxAniso);
        fenceTex.repeat.set(3, 2);
        const fenceMeshGeo = new THREE.PlaneGeometry(1.0, 2.5);
        fenceMeshGeo.rotateY(Math.PI / 2); // aligns panel plane along local Z
        const fenceMat = new THREE.MeshStandardMaterial({
            map: fenceTex,
            alphaTest: 0.40,
            side: THREE.DoubleSide,
            roughness: 0.55,
            metalness: 0.65
        });
        const fencePanelInst = new THREE.InstancedMesh(fenceMeshGeo, fenceMat, fencePlacements.length);
        fencePanelInst.name = 'catchFencing';
        const fencePostGeo = new THREE.CylinderGeometry(0.05, 0.06, 2.75, 6);
        const fencePostMat = new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.72, roughness: 0.38 });
        const fencePostInst = new THREE.InstancedMesh(fencePostGeo, fencePostMat, fencePlacements.length);

        for (let i = 0; i < fencePlacements.length; i++) {
            const fp = fencePlacements[i];
            _segDir.set(fp.bx - fp.ax, fp.by - fp.ay, fp.bz - fp.az);
            const len = _segDir.length();
            if (len > 1e-4) _segDir.divideScalar(len);
            else _segDir.set(0, 0, 1);

            _dummyQuat.setFromUnitVectors(Z_AXIS, _segDir);
            _dummyPos.set((fp.ax + fp.bx) * 0.5, (fp.ay + fp.by) * 0.5 + 1.25, (fp.az + fp.bz) * 0.5);
            _dummyScale.set(1, 1, len * 1.02);
            _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
            fencePanelInst.setMatrixAt(i, _dummyMat);

            _dummyPos.set(fp.ax, fp.ay + 1.35, fp.az);
            _dummyScale.set(1, 1, 1);
            _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
            fencePostInst.setMatrixAt(i, _dummyMat);
        }
        fencePanelInst.instanceMatrix.needsUpdate = true;
        fencePostInst.instanceMatrix.needsUpdate = true;
        envGroup.add(fencePanelInst, fencePostInst);

        // Angled Catch-Fence A-Frame Truss Supports behind ground-mounted fence poles
        const groundFenceIdxs = [];
        for (let i = 0; i < fencePlacements.length; i += 2) {
            if (Math.abs(fencePlacements[i].ax - CIRCUIT_CONSTANTS.PIT_WALL_X) > 0.5) {
                groundFenceIdxs.push(i);
            }
        }
        if (groundFenceIdxs.length > 0) {
            const braceGeo = new THREE.BoxGeometry(0.08, 2.85, 0.08);
            const braceInst = new THREE.InstancedMesh(braceGeo, fencePostMat, groundFenceIdxs.length);
            braceInst.name = 'catchFenceAFrames';
            const outSurf = {};
            const braceEuler = new THREE.Euler();
            for (let k = 0; k < groundFenceIdxs.length; k++) {
                const fp = fencePlacements[groundFenceIdxs[k]];
                const sf = queryTrackSurface(fp.ax, fp.az, outSurf);
                const outSign = sf.signedOffset >= 0 ? 1 : -1;
                const yaw = Math.atan2(sf.tangent.x, sf.tangent.z);
                braceEuler.set(0, yaw, outSign * 0.42, 'YXZ');
                _dummyQuat.setFromEuler(braceEuler);
                _dummyPos.set(
                    fp.ax + sf.binormal.x * outSign * 0.55,
                    fp.ay + 1.25,
                    fp.az + sf.binormal.z * outSign * 0.55
                );
                _dummyScale.set(1, 1, 1);
                _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
                braceInst.setMatrixAt(k, _dummyMat);
            }
            braceInst.instanceMatrix.needsUpdate = true;
            envGroup.add(braceInst);
        }
    }

    // ------------------------------------------------------------------------
    // 4. START/FINISH GANTRY + 5 F1 START COUNTDOWN LIGHT PODS
    // ------------------------------------------------------------------------
    const gantryGroup = new THREE.Group();
    gantryGroup.name = 'startFinishGantry';
    const gantryMetalMat = new THREE.MeshStandardMaterial({ color: 0x1e222b, metalness: 0.78, roughness: 0.30 });

    // Pillars match STATIC_COLLIDERS gantry_pillar_left [-10.6..-9.1] & gantry_pillar_right [8.9..9.6]
    const pillarLeft = new THREE.Mesh(new THREE.BoxGeometry(1.1, 8.8, 1.1), gantryMetalMat);
    pillarLeft.position.set(-9.85, 4.4, 0);
    pillarLeft.castShadow = true;

    const pillarRight = new THREE.Mesh(new THREE.BoxGeometry(0.68, 8.8, 1.1), gantryMetalMat);
    pillarRight.position.set(9.25, 4.4, 0); // sits cleanly on PIT_WALL_X=9.25, OUT of Pit Lane!
    pillarRight.castShadow = true;

    const spanWidth = 20.1; // spans -10.2 .. +9.9
    const gantryBridge = new THREE.Mesh(new THREE.BoxGeometry(spanWidth, 1.35, 1.6), gantryMetalMat);
    gantryBridge.position.set(-0.3, 8.2, 0);
    gantryBridge.castShadow = true;

    // Space-frame diagonal steel lattice struts across gantry bridge & cantilevered pit-exit signal arm
    const trussStrutGeo = new THREE.BoxGeometry(0.11, 1.95, 0.11);
    const strutMatrices = [];
    const strutEuler = new THREE.Euler();
    _dummyScale.set(1, 1, 1);
    for (let gx = -8.6; gx <= 8.2; gx += 1.8) {
        strutEuler.set(0, 0, 0.62);
        _dummyQuat.setFromEuler(strutEuler);
        _dummyPos.set(gx, 9.25, 0.65);
        _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
        strutMatrices.push(_dummyMat.clone());

        strutEuler.set(0, 0, -0.62);
        _dummyQuat.setFromEuler(strutEuler);
        _dummyPos.set(gx + 0.9, 9.25, -0.65);
        _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
        strutMatrices.push(_dummyMat.clone());
    }
    const gantryStrutsInst = new THREE.InstancedMesh(trussStrutGeo, gantryMetalMat, strutMatrices.length);
    for (let si = 0; si < strutMatrices.length; si++) {
        gantryStrutsInst.setMatrixAt(si, strutMatrices[si]);
    }
    gantryStrutsInst.instanceMatrix.needsUpdate = true;
    gantryGroup.add(gantryStrutsInst);
    const topChord = new THREE.Mesh(new THREE.BoxGeometry(spanWidth + 0.4, 0.22, 1.5), gantryMetalMat);
    topChord.position.set(-0.3, 9.85, 0);
    const pitArm = new THREE.Mesh(new THREE.BoxGeometry(5.8, 0.28, 0.42), gantryMetalMat);
    pitArm.position.set(12.2, 5.75, 0);
    const pitSignalLamp = new THREE.Mesh(
        new THREE.BoxGeometry(0.45, 0.72, 0.48),
        new THREE.MeshStandardMaterial({ color: 0x16a34a, emissive: 0x22c55e, emissiveIntensity: 2.2, roughness: 0.2 })
    );
    pitSignalLamp.position.set(12.6, 5.35, 0.12);
    gantryGroup.add(topChord, pitArm, pitSignalLamp);

    const bannerTex = createGantryBannerTexture(maxAniso);
    const bannerMat = new THREE.MeshStandardMaterial({
        map: bannerTex,
        emissiveMap: bannerTex,
        emissive: 0xffffff,
        emissiveIntensity: 0.25,
        roughness: 0.35
    });
    const bannerFront = new THREE.Mesh(new THREE.PlaneGeometry(15.2, 2.2), bannerMat);
    bannerFront.position.set(0, 7.6, 0.82);
    const bannerBack = new THREE.Mesh(new THREE.PlaneGeometry(15.2, 2.2), bannerMat);
    bannerBack.position.set(0, 7.6, -0.82);
    bannerBack.rotation.y = Math.PI;

    // Gantry Concrete Plinth Bases, Rear Service Catwalk Rail, TV Camera Pods & Scrolling LED Timing Strip
    const plinthMat = new THREE.MeshStandardMaterial({ color: 0x7d8691, roughness: 0.86, metalness: 0.03 });
    const plinthL = new THREE.Mesh(new THREE.BoxGeometry(1.55, 0.65, 1.55), plinthMat);
    plinthL.position.set(-9.85, 0.325, 0);
    const plinthR = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.65, 1.55), plinthMat);
    plinthR.position.set(9.25, 0.325, 0);
    const catwalkRail = new THREE.Mesh(new THREE.BoxGeometry(spanWidth, 0.08, 0.08), gantryMetalMat);
    catwalkRail.position.set(-0.3, 10.65, -0.78);
    const ledTickerTex = createLedTickerTexture(maxAniso);
    ledTickerTex.repeat.set(2, 1);
    const ledTickerMat = (typeof hooks.createLedTickerMaterial === 'function')
        ? hooks.createLedTickerMaterial({ map: ledTickerTex, scrollSpeed: 0.055, emissiveStrength: 0.92 })
        : new THREE.MeshBasicMaterial({ map: ledTickerTex });
    const gantryTickerFront = new THREE.Mesh(new THREE.PlaneGeometry(15.2, 0.42), ledTickerMat);
    gantryTickerFront.position.set(0, 9.08, 0.82);
    const gantryTickerBack = new THREE.Mesh(new THREE.PlaneGeometry(15.2, 0.42), ledTickerMat);
    gantryTickerBack.position.set(0, 9.08, -0.82);
    gantryTickerBack.rotation.y = Math.PI;
    const tvPodMat = new THREE.MeshStandardMaterial({ color: 0x161920, metalness: 0.55, roughness: 0.42 });
    const tvPodL = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.42, 0.72), tvPodMat);
    tvPodL.position.set(-5.4, 7.28, 0.92);
    const tvPodR = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.42, 0.72), tvPodMat);
    tvPodR.position.set(5.4, 7.28, 0.92);
    gantryGroup.add(plinthL, plinthR, catwalkRail, gantryTickerFront, gantryTickerBack, tvPodL, tvPodR);

    // 5 Animated F1 Start Countdown Light Pods with Anti-Glare Sun Visors facing +Z (starting grid)
    const startLightPods = [];
    const lightBarHousing = new THREE.Mesh(
        new THREE.BoxGeometry(4.6, 0.72, 0.42),
        new THREE.MeshStandardMaterial({ color: 0x0f1115, metalness: 0.6, roughness: 0.4 })
    );
    lightBarHousing.position.set(0, 6.05, 0.55);
    gantryGroup.add(pillarLeft, pillarRight, gantryBridge, bannerFront, bannerBack, lightBarHousing);

    const lampGeo = new THREE.CircleGeometry(0.11, 16);
    const visorGeo = new THREE.BoxGeometry(0.32, 0.04, 0.24);
    const visorMat = new THREE.MeshStandardMaterial({ color: 0x0a0c10, roughness: 0.72 });
    for (let p = 0; p < 5; p++) {
        const podMat = new THREE.MeshStandardMaterial({
            color: 0x2a0808,
            emissive: 0xff1111,
            emissiveIntensity: 0.0,
            roughness: 0.2
        });
        const px = -1.6 + p * 0.8;
        const lampTop = new THREE.Mesh(lampGeo, podMat);
        lampTop.position.set(px, 6.20, 0.77);
        const lampBot = new THREE.Mesh(lampGeo, podMat);
        lampBot.position.set(px, 5.90, 0.77);
        const visorTop = new THREE.Mesh(visorGeo, visorMat);
        visorTop.position.set(px, 6.32, 0.84);
        gantryGroup.add(lampTop, lampBot, visorTop);
        startLightPods.push(podMat);
    }

    function setStartLights(redCount = 0, lightsOut = false) {
        const activeCount = lightsOut ? 0 : clamp(redCount | 0, 0, 5);
        for (let p = 0; p < 5; p++) {
            const on = p < activeCount;
            startLightPods[p].emissive.setHex(on ? 0xff1212 : 0x220505);
            startLightPods[p].emissiveIntensity = on ? 6.5 : 0.05;
        }
    }
    setStartLights(0, true);
    envGroup.add(gantryGroup);

    // ------------------------------------------------------------------------
    // 5. FLOODLIGHT TOWERS & TRACKSIDE BRAKING DISTANCE BOARDS (200/150/100/50m)
    // ------------------------------------------------------------------------
    const floodPositions = [];
    for (let i = 0; i < N; i += 33) {
        const s = TRACK_SAMPLES[i];
        const sideSign = (i % 66 === 0) ? -1 : 1;
        const dOff = sideSign * (CIRCUIT_CONSTANTS.BARRIER_OFFSET + 3.4);
        const fx = s.position.x + s.binormal.x * dOff;
        const fz = s.position.z + s.binormal.z * dOff;
        // Skip inside grandstand or pit garage footprints
        if (fx > -40 && fx < -16 && fz > -106 && fz < -14) continue;
        if (fx > 6 && fx < 32 && fz > -120 && fz < 36) continue;
        floodPositions.push({
            x: fx,
            y: getTerrainHeight(fx, fz),
            z: fz,
            inwardDirX: -s.binormal.x * sideSign,
            inwardDirZ: -s.binormal.z * sideSign
        });
    }

    const floodHeadMat = new THREE.MeshStandardMaterial({
        color: 0xf1f5ff,
        emissive: 0xeef5ff,
        emissiveIntensity: 0.0,
        roughness: 0.18
    });
    // Single InstancedMesh camera-facing corona halo (1 draw call for all 50+ poles instead of 50 Sprite calls!)
    const floodHaloMat = new THREE.ShaderMaterial({
        uniforms: {
            uOpacity: { value: 0.0 },
            uColor: { value: new THREE.Color(0xeaf3ff) }
        },
        vertexShader: /* glsl */`
            varying vec2 vUv;
            void main() {
                vUv = uv;
                vec4 worldCenter = modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
                vec4 mvCenter = viewMatrix * worldCenter;
                vec2 sc = vec2(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz));
                mvCenter.xy += position.xy * sc;
                gl_Position = projectionMatrix * mvCenter;
            }
        `,
        fragmentShader: /* glsl */`
            uniform float uOpacity;
            uniform vec3 uColor;
            varying vec2 vUv;
            void main() {
                vec2 p = vUv - vec2(0.5);
                float d2 = dot(p, p) * 4.0;
                if (d2 >= 1.0) discard;
                float core = exp(-d2 * 10.5) * 0.72;
                float corona = exp(-d2 * 2.6) * 0.28 * (1.0 - d2);
                float a = uOpacity * (core + corona);
                if (a < 0.002) discard;
                gl_FragColor = vec4(uColor * a, a);
            }
        `,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false
    });
    // Custom terrain-conforming wet-aware elliptical road light-pool shader (zero slope cutoff!)
    const floodPoolMat = new THREE.ShaderMaterial({
        uniforms: {
            uOpacity: { value: 0.0 },
            uWetness: { value: 0.0 },
            uTime: { value: 0.0 },
            uColor: { value: new THREE.Color(0xeaf3ff) }
        },
        vertexShader: /* glsl */`
            attribute float aSurfaceGain;
            varying vec2 vUv;
            varying vec3 vPoolWPos;
            varying float vSurfaceGain;
            void main() {
                vUv = uv;
                vSurfaceGain = aSurfaceGain;
                vec4 wp = modelMatrix * vec4(position, 1.0);
                vPoolWPos = wp.xyz;
                gl_Position = projectionMatrix * viewMatrix * wp;
            }
        `,
        fragmentShader: /* glsl */`
            uniform float uOpacity;
            uniform float uWetness;
            uniform float uTime;
            uniform vec3 uColor;
            varying vec2 vUv;
            varying vec3 vPoolWPos;
            varying float vSurfaceGain;
            void main() {
                vec2 p = (vUv - vec2(0.5)) * 2.0;
                float d2 = dot(p, p);
                if (d2 >= 1.0) discard;
                // True Gaussian photometric beam pool + guaranteed zero-edge smoothstep feather
                float falloff = exp(-d2 * 3.15) * smoothstep(1.0, 0.18, d2);
                // Wet asphalt micro-sparkle streaks during rain/damp night
                float micro = sin(vPoolWPos.x * 2.7 + vPoolWPos.z * 1.9) * cos(vPoolWPos.z * 3.1 - uTime * 0.5);
                float wetSparkle = 1.0 + clamp(uWetness, 0.0, 1.0) * (0.16 + 0.12 * micro);
                float a = clamp(uOpacity * falloff * wetSparkle * vSurfaceGain, 0.0, 0.62);
                if (a < 0.002) discard;
                gl_FragColor = vec4(uColor * a, a);
            }
        `,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -4,
        polygonOffsetUnits: -4
    });
    let floodHaloInst = null;
    let floodPoolInst = null;
    let floodVolumetricInst = null;
    const floodVolumetricMat = new THREE.ShaderMaterial({
        uniforms: {
            uOpacity: { value: 0.0 },
            uTime: { value: 0.0 },
            uWetness: { value: 0.0 },
            uColor: { value: new THREE.Color(0xe6f0ff) }
        },
        vertexShader: /* glsl */`
            varying vec2 vUv;
            varying vec3 vN;
            varying vec3 vV;
            varying vec3 vWPos;
            void main() {
                vUv = uv;
                vec4 wp = vec4(position, 1.0);
                #ifdef USE_INSTANCING
                    wp = modelMatrix * instanceMatrix * wp;
                    vN = normalize(normalMatrix * mat3(instanceMatrix) * normal);
                #else
                    wp = modelMatrix * wp;
                    vN = normalize(normalMatrix * normal);
                #endif
                vWPos = wp.xyz;
                vec4 mv = viewMatrix * wp;
                vV = normalize(-mv.xyz);
                gl_Position = projectionMatrix * mv;
            }
        `,
        fragmentShader: /* glsl */`
            uniform float uOpacity;
            uniform float uTime;
            uniform float uWetness;
            uniform vec3 uColor;
            varying vec2 vUv;
            varying vec3 vN;
            varying vec3 vV;
            varying vec3 vWPos;
            void main() {
                float ndv = abs(dot(normalize(vN), normalize(vV)));
                float rimSoft = pow(ndv, 1.85);
                float coreLobe = pow(ndv, 4.2) * 0.65;
                float vert = smoothstep(0.0, 0.52, vUv.y) * smoothstep(1.0, 0.76, vUv.y);
                // Subtle drifting atmospheric rain-mist modulation (zero CPU cost)
                float mist = 0.88 + 0.12 * sin(vWPos.y * 0.65 - uTime * (0.4 + uWetness * 1.4) + vWPos.x * 0.18);
                float a = uOpacity * (rimSoft * 0.65 + coreLobe) * vert * mist;
                if (a < 0.002) discard;
                gl_FragColor = vec4(uColor * a, a);
            }
        `,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.FrontSide
    });

    if (floodPositions.length > 0) {
        const mastMat = new THREE.MeshStandardMaterial({ color: 0x3b4452, metalness: 0.68, roughness: 0.44 });
        const plinthMatF = new THREE.MeshStandardMaterial({ color: 0x76808a, roughness: 0.86, metalness: 0.04 });
        const mastGeo = new THREE.CylinderGeometry(0.14, 0.28, 12.6, 8);
        const plinthGeoF = new THREE.BoxGeometry(0.95, 0.75, 0.95);
        const armGeoF = new THREE.BoxGeometry(2.1, 0.22, 0.26);
        const headGeo = new THREE.BoxGeometry(0.58, 0.78, 2.65);
        const lensGeoF = new THREE.PlaneGeometry(0.32, 0.28);
        const haloQuadGeo = new THREE.PlaneGeometry(1.0, 1.0);
        const coneGeoF = new THREE.ConeGeometry(4.9, 13.8, 12, 1, true);

        const mastInst = new THREE.InstancedMesh(mastGeo, mastMat, floodPositions.length);
        mastInst.name = 'floodlightMasts';
        mastInst.castShadow = false;
        const plinthInstF = new THREE.InstancedMesh(plinthGeoF, plinthMatF, floodPositions.length);
        const armInstF = new THREE.InstancedMesh(armGeoF, mastMat, floodPositions.length);
        const headInst = new THREE.InstancedMesh(headGeo, mastMat, floodPositions.length);
        headInst.name = 'floodlightHeads';
        const lensInstF = new THREE.InstancedMesh(lensGeoF, floodHeadMat, floodPositions.length * 6);
        lensInstF.name = 'floodlightLenses';
        floodHaloInst = new THREE.InstancedMesh(haloQuadGeo, floodHaloMat, floodPositions.length);
        floodHaloInst.name = 'floodlightHalosInstanced';
        floodHaloInst.frustumCulled = false;
        floodHaloInst.visible = false;
        floodVolumetricInst = new THREE.InstancedMesh(coneGeoF, floodVolumetricMat, floodPositions.length);
        floodVolumetricInst.name = 'floodlightVolumetricCones';
        floodVolumetricInst.visible = false;

        // Build ONE terrain-conforming subdivided mesh for all 35 road light pools (1 draw call, ZERO hill/kerb cutoffs!)
        const poolPosArr = [];
        const poolUvArr = [];
        const poolGainArr = [];
        const poolIdxArr = [];
        const poolSurfScratch = {};
        const POOL_SEGS_U = 10;
        const POOL_SEGS_V = 12;
        const POOL_W = 22.0; // across road
        const POOL_L = 30.0; // along road
        let poolVBase = 0;

        const inVec = new THREE.Vector3();
        const lensQuat = new THREE.Quaternion();
        const localTilt = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -0.58);
        const faceIn = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI * 0.5);
        const coneTilt = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), 0.34);
        let lensCursor = 0;
        for (let i = 0; i < floodPositions.length; i++) {
            const fp = floodPositions[i];
            inVec.set(fp.inwardDirX, 0, fp.inwardDirZ).normalize();
            _dummyQuat.setFromUnitVectors(new THREE.Vector3(1, 0, 0), inVec);

            _dummyPos.set(fp.x, fp.y + 0.375, fp.z);
            _dummyScale.set(1, 1, 1);
            _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
            plinthInstF.setMatrixAt(i, _dummyMat);

            _dummyPos.set(fp.x, fp.y + 6.3, fp.z);
            _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
            mastInst.setMatrixAt(i, _dummyMat);

            _dummyPos.set(fp.x + inVec.x * 0.85, fp.y + 12.25, fp.z + inVec.z * 0.85);
            _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
            armInstF.setMatrixAt(i, _dummyMat);

            const hx = fp.x + inVec.x * 1.45;
            const hy = fp.y + 12.35;
            const hz = fp.z + inVec.z * 1.45;
            lensQuat.copy(_dummyQuat).multiply(localTilt);
            _dummyPos.set(hx, hy, hz);
            _dummyMat.compose(_dummyPos, lensQuat, _dummyScale);
            headInst.setMatrixAt(i, _dummyMat);

            // 6 recessed individual LED luminaire optics per tower head
            const perpX = -inVec.z;
            const perpZ = inVec.x;
            for (let row = 0; row < 2; row++) {
                for (let col = -1; col <= 1; col++) {
                    const lx = hx + inVec.x * 0.26 + perpX * (col * 0.72);
                    const ly = hy + (row === 0 ? 0.19 : -0.17);
                    const lz = hz + inVec.z * 0.26 + perpZ * (col * 0.72);
                    _dummyPos.set(lx, ly, lz);
                    _dummyMat.compose(_dummyPos, lensQuat.clone().multiply(faceIn), _dummyScale);
                    lensInstF.setMatrixAt(lensCursor++, _dummyMat);
                }
            }

            // Crisp instanced luminaire halo billboard (1 draw call for entire circuit!)
            _dummyPos.set(hx + inVec.x * 0.28, hy, hz + inVec.z * 0.28);
            _dummyScale.set(4.6, 4.6, 1.0);
            _dummyQuat.identity();
            _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
            floodHaloInst.setMatrixAt(i, _dummyMat);
            _dummyScale.set(1, 1, 1);

            // Restore pole inward facing quaternion for volumetric beam & elliptical road pool
            _dummyQuat.setFromUnitVectors(new THREE.Vector3(1, 0, 0), inVec);

            // Soft dual-lobe Fresnel mist shaft pointing cleanly inward onto the circuit
            _dummyPos.set(hx + inVec.x * 2.4, hy - 6.0, hz + inVec.z * 2.4);
            _dummyMat.compose(_dummyPos, _dummyQuat.clone().multiply(coneTilt), _dummyScale);
            floodVolumetricInst.setMatrixAt(i, _dummyMat);

            // Terrain-conforming elliptical road light-pool aligned parallel to the racing line (0 slope/kerb clip!)
            const px = fp.x + inVec.x * 7.8;
            const pz = fp.z + inVec.z * 7.8;
            const tangX = -inVec.z;
            const tangZ = inVec.x;
            for (let iv = 0; iv <= POOL_SEGS_V; iv++) {
                const vf = iv / POOL_SEGS_V;
                const dAlong = (vf - 0.5) * POOL_L;
                for (let iu = 0; iu <= POOL_SEGS_U; iu++) {
                    const uf = iu / POOL_SEGS_U;
                    const dAcross = (uf - 0.5) * POOL_W;
                    const wx = px + inVec.x * dAcross + tangX * dAlong;
                    const wz = pz + inVec.z * dAcross + tangZ * dAlong;
                    const pSurf = queryTrackSurface(wx, wz, poolSurfScratch);
                    const baseY = Math.max(getTerrainHeight(wx, wz), pSurf.groundY || 0);
                    const sType = pSurf.surfaceType || 'grass';
                    const yLift = sType === 'kerb' ? 0.062 : (sType === 'asphalt' || sType === 'pit' ? 0.032 : 0.045);
                    const sGain = (sType === 'asphalt' || sType === 'pit') ? 1.0 : (sType === 'kerb' ? 0.85 : 0.38);
                    poolPosArr.push(wx, baseY + yLift, wz);
                    poolUvArr.push(uf, vf);
                    poolGainArr.push(sGain);
                }
            }
            const strideU = POOL_SEGS_U + 1;
            for (let iv = 0; iv < POOL_SEGS_V; iv++) {
                for (let iu = 0; iu < POOL_SEGS_U; iu++) {
                    const a = poolVBase + iv * strideU + iu;
                    const b = a + 1;
                    const c = a + strideU;
                    const d = c + 1;
                    poolIdxArr.push(a, c, b, b, c, d);
                }
            }
            poolVBase += (POOL_SEGS_U + 1) * (POOL_SEGS_V + 1);
        }
        const mergedPoolGeo = new THREE.BufferGeometry();
        mergedPoolGeo.setAttribute('position', new THREE.Float32BufferAttribute(poolPosArr, 3));
        mergedPoolGeo.setAttribute('uv', new THREE.Float32BufferAttribute(poolUvArr, 2));
        mergedPoolGeo.setAttribute('aSurfaceGain', new THREE.Float32BufferAttribute(poolGainArr, 1));
        mergedPoolGeo.setIndex(poolIdxArr);
        mergedPoolGeo.computeBoundingSphere();
        floodPoolInst = new THREE.Mesh(mergedPoolGeo, floodPoolMat);
        floodPoolInst.name = 'floodlightGroundPools';
        floodPoolInst.visible = false;
        floodPoolInst.renderOrder = 3;

        plinthInstF.instanceMatrix.needsUpdate = true;
        armInstF.instanceMatrix.needsUpdate = true;
        mastInst.instanceMatrix.needsUpdate = true;
        headInst.instanceMatrix.needsUpdate = true;
        lensInstF.instanceMatrix.needsUpdate = true;
        floodHaloInst.instanceMatrix.needsUpdate = true;
        floodVolumetricInst.instanceMatrix.needsUpdate = true;
        envGroup.add(plinthInstF, armInstF, mastInst, headInst, lensInstF, floodHaloInst, floodPoolInst, floodVolumetricInst);
    }

    // Dynamic Gantry (5500K cool LED forward of grid so zero pinpoint dot on spawn car!) & Pit Lane (3000K warm amber)
    const trackAccentLights = [];
    for (const [lx, ly, lz, lRange, lColor] of [[0, 9.2, -14.0, 96, 0xebf3ff], [15.5, 6.2, -48, 82, 0xffba66]]) {
        const ptLight = new THREE.PointLight(lColor, 0, lRange, 1.55);
        ptLight.position.set(lx, ly, lz);
        envGroup.add(ptLight);
        trackAccentLights.push(ptLight);
    }

    // Braking Distance Marker Boards (200, 150, 100, 50m) approaching 3 major heavy-braking zones
    const brakeBoardTextures = {
        200: createBrakingBoardTexture(200, maxAniso),
        150: createBrakingBoardTexture(150, maxAniso),
        100: createBrakingBoardTexture(100, maxAniso),
        50: createBrakingBoardTexture(50, maxAniso)
    };
    const brakeBoardMaterials = {
        200: new THREE.MeshStandardMaterial({ map: brakeBoardTextures[200], roughness: 0.4 }),
        150: new THREE.MeshStandardMaterial({ map: brakeBoardTextures[150], roughness: 0.4 }),
        100: new THREE.MeshStandardMaterial({ map: brakeBoardTextures[100], roughness: 0.4 }),
        50: new THREE.MeshStandardMaterial({ map: brakeBoardTextures[50], roughness: 0.4 })
    };
    const boardPostMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.6, roughness: 0.4 });
    const boardPlaneGeo = new THREE.BoxGeometry(1.15, 1.15, 0.08);
    const boardLegGeo = new THREE.CylinderGeometry(0.04, 0.04, 1.15, 6);

    // Brake zones: T1 approach (~idx 175), Eastern S-curve approach (~idx 425), Final Hairpin (~idx 1045)
    const brakeApproaches = [
        { apexIdx: 245, sideSign: -1 },
        { apexIdx: 455, sideSign: -1 },
        { apexIdx: 1065, sideSign: -1 }
    ];
    const stepSamplesPer50m = Math.round(50.0 / (TRACK_LENGTH / N)); // ~45 samples per 50m
    const brakePostMats = [];
    const brakePanelMats = { 200: [], 150: [], 100: [], 50: [] };
    const _localObjMat = new THREE.Matrix4();
    const _groupMat = new THREE.Matrix4();
    const _boardLookVec = new THREE.Vector3();
    _dummyScale.set(1, 1, 1);

    for (const app of brakeApproaches) {
        for (const [stepMult, meters] of [[4, 200], [3, 150], [2, 100], [1, 50]]) {
            const idx = (app.apexIdx - stepMult * stepSamplesPer50m + N) % N;
            const s = TRACK_SAMPLES[idx];
            const dOff = app.sideSign * (CIRCUIT_CONSTANTS.BARRIER_OFFSET - 0.55);
            const bx = s.position.x + s.binormal.x * dOff;
            const bz = s.position.z + s.binormal.z * dOff;
            const by = getTerrainHeight(bx, bz);

            _boardLookVec.set(-s.tangent.x, 0, -s.tangent.z).normalize();
            _dummyPos.set(bx, by, bz);
            _dummyQuat.setFromUnitVectors(Z_AXIS, _boardLookVec);
            _groupMat.compose(_dummyPos, _dummyQuat, _dummyScale);

            _localObjMat.makeTranslation(-0.38, 0.575, 0);
            brakePostMats.push(new THREE.Matrix4().multiplyMatrices(_groupMat, _localObjMat));
            _localObjMat.makeTranslation(0.38, 0.575, 0);
            brakePostMats.push(new THREE.Matrix4().multiplyMatrices(_groupMat, _localObjMat));
            _localObjMat.makeTranslation(0, 1.15, 0);
            brakePanelMats[meters].push(new THREE.Matrix4().multiplyMatrices(_groupMat, _localObjMat));
        }
    }
    const brakePostsInst = new THREE.InstancedMesh(boardLegGeo, boardPostMat, brakePostMats.length);
    brakePostsInst.name = 'brakeBoardPosts';
    for (let i = 0; i < brakePostMats.length; i++) brakePostsInst.setMatrixAt(i, brakePostMats[i]);
    brakePostsInst.instanceMatrix.needsUpdate = true;
    envGroup.add(brakePostsInst);

    for (const meters of [200, 150, 100, 50]) {
        const mats = brakePanelMats[meters];
        const pInst = new THREE.InstancedMesh(boardPlaneGeo, brakeBoardMaterials[meters], mats.length);
        pInst.name = `brakePanels_${meters}m`;
        pInst.castShadow = false;
        for (let i = 0; i < mats.length; i++) pInst.setMatrixAt(i, mats[i]);
        pInst.instanceMatrix.needsUpdate = true;
        envGroup.add(pInst);
    }

    // Trackside Circuit Sponsor Boards outside barriers at major corners & straights
    const sponsorConfigs = [
        { brand: 'APEX SOVEREIGN', sub: 'GRAND TOURISMO', bg: '#14171f', fg: '#e2e8f0', acc: '#dc2626' },
        { brand: 'PIRELLI',        sub: 'P ZERO MOTORSPORT', bg: '#18181b', fg: '#facc15', acc: '#dc2626' },
        { brand: 'BREMBO',         sub: 'CARBON CERAMIC', bg: '#991b1b', fg: '#f8fafc', acc: '#111827' },
        { brand: 'SCUDERIA',       sub: 'AUTODROMO NAZIONALE', bg: '#161b24', fg: '#f1f5f9', acc: '#10b981' }
    ];
    const sponsorMaterials = sponsorConfigs.map((sc) => new THREE.MeshStandardMaterial({
        color: 0xd4dae2,
        map: createSponsorBoardTexture(sc.brand, sc.sub, sc.bg, sc.fg, sc.acc, maxAniso),
        roughness: 0.68,
        metalness: 0.08
    }));
    const sponsorBoardGeo = new THREE.BoxGeometry(6.2, 1.45, 0.14);
    const sponsorLegGeo = new THREE.CylinderGeometry(0.055, 0.065, 1.35, 6);
    const sponsorSamples = [180, 250, 320, 390, 470, 540, 620, 710, 810, 910, 995, 1085, 1135];
    const sponsorPostMats = [];
    const sponsorPanelMats = [[], [], [], []];
    let sponsorCount = 0;
    for (let k = 0; k < sponsorSamples.length; k++) {
        const sIdx = sponsorSamples[k] % N;
        const s = TRACK_SAMPLES[sIdx];
        const sideSign = (s.curvature > 0.006) ? -1 : ((s.curvature < -0.006) ? 1 : ((k % 2 === 0) ? -1 : 1));
        const dOff = sideSign * (CIRCUIT_CONSTANTS.BARRIER_OFFSET + 1.55);
        const sx = s.position.x + s.binormal.x * dOff;
        const sz = s.position.z + s.binormal.z * dOff;
        if (sx > -40 && sx < 32 && sz > -182 && sz < 82) continue;
        const sy = getTerrainHeight(sx, sz);

        sponsorCount++;
        _dummyPos.set(sx, sy, sz);
        _boardLookVec.set(s.position.x - s.tangent.x * 16.0 - sx, 0, s.position.z - s.tangent.z * 16.0 - sz);
        if (_boardLookVec.lengthSq() > 1e-6) _boardLookVec.normalize();
        else _boardLookVec.set(0, 0, 1);
        _dummyQuat.setFromUnitVectors(Z_AXIS, _boardLookVec);
        _groupMat.compose(_dummyPos, _dummyQuat, _dummyScale);
        _localObjMat.makeTranslation(-2.3, 0.675, 0);
        sponsorPostMats.push(new THREE.Matrix4().multiplyMatrices(_groupMat, _localObjMat));
        _localObjMat.makeTranslation(2.3, 0.675, 0);
        sponsorPostMats.push(new THREE.Matrix4().multiplyMatrices(_groupMat, _localObjMat));
        _localObjMat.makeTranslation(0, 1.42, 0);
        sponsorPanelMats[k % sponsorMaterials.length].push(new THREE.Matrix4().multiplyMatrices(_groupMat, _localObjMat));
    }
    if (sponsorPostMats.length > 0) {
        const spPostsInst = new THREE.InstancedMesh(sponsorLegGeo, boardPostMat, sponsorPostMats.length);
        spPostsInst.name = 'sponsorBoardPosts';
        for (let i = 0; i < sponsorPostMats.length; i++) spPostsInst.setMatrixAt(i, sponsorPostMats[i]);
        spPostsInst.instanceMatrix.needsUpdate = true;
        envGroup.add(spPostsInst);
        for (let m = 0; m < sponsorMaterials.length; m++) {
            const mats = sponsorPanelMats[m];
            if (mats.length === 0) continue;
            const sbInst = new THREE.InstancedMesh(sponsorBoardGeo, sponsorMaterials[m], mats.length);
            sbInst.name = `sponsorPanels_${m}`;
            sbInst.castShadow = false;
            sbInst.receiveShadow = true;
            for (let i = 0; i < mats.length; i++) sbInst.setMatrixAt(i, mats[i]);
            sbInst.instanceMatrix.needsUpdate = true;
            envGroup.add(sbInst);
        }
    }

    // 4 Authentic Italian Autodromo Corner Name Marker Boards
    const cornerBoardSpecs = [
        { sampleIdx: 215, num: 'T1', label: 'SAN DONATO', sideSign: -1 },
        { sampleIdx: 440, num: 'T3', label: 'CURVA GRANDE', sideSign: -1 },
        { sampleIdx: 760, num: 'T6', label: 'VARIANTE ASCARI', sideSign: 1 },
        { sampleIdx: 1030, num: 'T9', label: 'PARABOLICA', sideSign: -1 }
    ];
    for (const cb of cornerBoardSpecs) {
        const s = TRACK_SAMPLES[cb.sampleIdx % TRACK_SAMPLES.length];
        const off = cb.sideSign * (CIRCUIT_CONSTANTS.BARRIER_OFFSET + 1.45);
        const cx = s.position.x + s.binormal.x * off;
        const cz = s.position.z + s.binormal.z * off;
        const cy = getTerrainHeight(cx, cz);
        const cbTex = createCornerNameBoardTexture(cb.label, cb.num, maxAniso);
        const cbGroup = new THREE.Group();
        cbGroup.position.set(cx, cy, cz);
        cbGroup.lookAt(s.position.x - s.tangent.x * 18.0, cy, s.position.z - s.tangent.z * 18.0);
        const cbPanel = new THREE.Mesh(
            new THREE.BoxGeometry(3.4, 0.85, 0.12),
            new THREE.MeshStandardMaterial({ map: cbTex, roughness: 0.45, metalness: 0.1 })
        );
        cbPanel.position.set(0, 1.55, 0);
        const postL = new THREE.Mesh(boardLegGeo, boardPostMat);
        postL.position.set(-1.25, 0.72, 0);
        const postR = new THREE.Mesh(boardLegGeo, boardPostMat);
        postR.position.set(1.25, 0.72, 0);
        cbGroup.add(cbPanel, postL, postR);
        envGroup.add(cbGroup);
    }

    // ------------------------------------------------------------------------
    // 5B. 22M SCORING LEADER PYLON TOWER & ARCHED BACKSTRETCH FOOTBRIDGE
    // ------------------------------------------------------------------------
    const scoringTower = new THREE.Group();
    scoringTower.name = 'scoringTower';
    const towerPosX = 18.6;
    const towerPosZ = 38.0;
    const towerBaseY = getTerrainHeight(towerPosX, towerPosZ);
    scoringTower.position.set(towerPosX, towerBaseY, towerPosZ);

    const towerSteelMat = new THREE.MeshStandardMaterial({ color: 0x181c24, metalness: 0.75, roughness: 0.32 });
    const towerPlinth = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.7, 2.4), new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.78 }));
    towerPlinth.position.set(0, 0.35, 0);
    const towerShaft = new THREE.Mesh(new THREE.BoxGeometry(1.45, 22.0, 1.45), towerSteelMat);
    towerShaft.position.set(0, 11.0, 0);
    towerShaft.castShadow = true;

    const pylonTex = createScoringPylonTexture(maxAniso);
    const pylonPanelMat = new THREE.MeshStandardMaterial({
        map: pylonTex,
        emissiveMap: pylonTex,
        emissive: 0xffffff,
        emissiveIntensity: 0.55,
        roughness: 0.25
    });
    const pylonFaceFront = new THREE.Mesh(new THREE.PlaneGeometry(1.28, 16.5), pylonPanelMat);
    pylonFaceFront.position.set(0, 12.2, 0.74);
    const pylonFaceSide = new THREE.Mesh(new THREE.PlaneGeometry(1.28, 16.5), pylonPanelMat);
    pylonFaceSide.position.set(-0.74, 12.2, 0);
    pylonFaceSide.rotation.y = -Math.PI / 2;

    const towerCrown = new THREE.Mesh(
        new THREE.BoxGeometry(1.85, 1.25, 1.85),
        new THREE.MeshStandardMaterial({ color: 0xdc2626, emissive: 0xb91c1c, emissiveIntensity: 1.4, roughness: 0.25 })
    );
    towerCrown.position.set(0, 22.1, 0);
    scoringTower.add(towerPlinth, towerShaft, pylonFaceFront, pylonFaceSide, towerCrown);
    envGroup.add(scoringTower);

    // Arched Steel Overpass Pedestrian & Sponsor Footbridge (Backstretch TRACK_SAMPLES[680])
    const bridgeSample = TRACK_SAMPLES[680];
    const overpassClearance = 8.0; // >= 7.5m strictly verified above groundY!
    const bridgeHalfSpan = CIRCUIT_CONSTANTS.BARRIER_OFFSET + 2.2; // 13.4m (strictly outside barriers!)
    const overpassGroup = new THREE.Group();
    overpassGroup.name = 'overpassBridge';
    overpassGroup.position.set(bridgeSample.position.x, bridgeSample.groundY, bridgeSample.position.z);
    // Align local +X along binormal and local -Z along tangent
    const bridgeYaw = Math.atan2(-bridgeSample.tangent.x, -bridgeSample.tangent.z);
    overpassGroup.rotation.y = bridgeYaw;

    const bridgeSteelMat = new THREE.MeshStandardMaterial({ color: 0x222834, metalness: 0.78, roughness: 0.30 });
    const bridgeWalkMat = new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.78 });
    const bridgeGlassMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.12, metalness: 0.55, transparent: true, opacity: 0.42 });

    const towerHeight = overpassClearance + 2.8;
    const bridgeTowerGeo = new THREE.BoxGeometry(1.5, towerHeight, 3.2);
    const bridgeTowersInst = new THREE.InstancedMesh(bridgeTowerGeo, bridgeSteelMat, 2);
    bridgeTowersInst.castShadow = true;
    _dummyQuat.identity();
    _dummyScale.set(1, 1, 1);
    _dummyPos.set(-bridgeHalfSpan, towerHeight * 0.5 - 0.3, 0);
    _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
    bridgeTowersInst.setMatrixAt(0, _dummyMat);
    _dummyPos.set(bridgeHalfSpan, towerHeight * 0.5 - 0.3, 0);
    _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
    bridgeTowersInst.setMatrixAt(1, _dummyMat);
    bridgeTowersInst.instanceMatrix.needsUpdate = true;

    const deckWidth = bridgeHalfSpan * 2.0 + 1.4;
    const bridgeDeck = new THREE.Mesh(new THREE.BoxGeometry(deckWidth, 0.52, 3.4), bridgeWalkMat);
    bridgeDeck.position.set(0, overpassClearance + 0.26, 0); // underside sits at y = groundY + 8.0m!
    bridgeDeck.castShadow = true;
    bridgeDeck.receiveShadow = true;

    const canopyBridgeRoof = new THREE.Mesh(new THREE.BoxGeometry(deckWidth, 0.24, 3.6), bridgeSteelMat);
    canopyBridgeRoof.position.set(0, overpassClearance + 3.05, 0);
    canopyBridgeRoof.castShadow = true;

    const bridgeGlassInst = new THREE.InstancedMesh(new THREE.BoxGeometry(deckWidth - 2.6, 1.55, 0.08), bridgeGlassMat, 2);
    _dummyPos.set(0, overpassClearance + 1.35, 1.58);
    _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
    bridgeGlassInst.setMatrixAt(0, _dummyMat);
    _dummyPos.set(0, overpassClearance + 1.35, -1.58);
    _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
    bridgeGlassInst.setMatrixAt(1, _dummyMat);
    bridgeGlassInst.instanceMatrix.needsUpdate = true;

    // Dual-sided PIRELLI / APEX SOVEREIGN bridge banners
    const bridgeBannerTex = createBridgeBannerTexture(maxAniso);
    const bridgeBannerMat = new THREE.MeshStandardMaterial({
        color: 0xd8dee6,
        map: bridgeBannerTex,
        emissiveMap: bridgeBannerTex,
        emissive: 0xffffff,
        emissiveIntensity: 0.16,
        roughness: 0.42
    });
    const bridgeBannersInst = new THREE.InstancedMesh(new THREE.PlaneGeometry(21.5, 1.65), bridgeBannerMat, 2);
    _dummyPos.set(0, overpassClearance + 2.25, 1.76);
    _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
    bridgeBannersInst.setMatrixAt(0, _dummyMat);
    _dummyQuat.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI);
    _dummyPos.set(0, overpassClearance + 2.25, -1.76);
    _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
    bridgeBannersInst.setMatrixAt(1, _dummyMat);
    bridgeBannersInst.instanceMatrix.needsUpdate = true;

    // Arched overhead steel truss chords (10 curved arch segments + 10 vertical web struts instanced cleanly)
    const archSegGeo = new THREE.BoxGeometry(5.6, 0.30, 0.26);
    const bridgeArchInst = new THREE.InstancedMesh(archSegGeo, bridgeSteelMat, 10);
    const bridgeArchStrutsInst = new THREE.InstancedMesh(new THREE.BoxGeometry(0.16, 1.0, 0.16), bridgeSteelMat, 10);
    bridgeArchStrutsInst.name = 'BridgeArchStruts';
    const archEuler = new THREE.Euler();
    const roofTopY = overpassClearance + 3.17;
    let archIdx = 0;
    for (let s = -2; s <= 2; s++) {
        const ax = s * 5.0;
        const archH = overpassClearance + 3.8 + (1.0 - (s * s) / 6.2) * 1.4;
        const slope = -s * 0.14;
        const strutLen = Math.max(0.4, archH - roofTopY);
        for (const az of [-1.62, 1.62]) {
            archEuler.set(0, 0, slope);
            _dummyQuat.setFromEuler(archEuler);
            _dummyScale.set(1, 1, 1);
            _dummyPos.set(ax, archH, az);
            _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
            bridgeArchInst.setMatrixAt(archIdx, _dummyMat);

            _dummyQuat.identity();
            _dummyScale.set(1, strutLen, 1);
            _dummyPos.set(ax, roofTopY + strutLen * 0.5, az);
            _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
            bridgeArchStrutsInst.setMatrixAt(archIdx, _dummyMat);
            archIdx++;
        }
    }
    _dummyScale.set(1, 1, 1);
    bridgeArchInst.instanceMatrix.needsUpdate = true;
    bridgeArchStrutsInst.instanceMatrix.needsUpdate = true;

    overpassGroup.add(bridgeTowersInst, bridgeDeck, canopyBridgeRoof, bridgeGlassInst, bridgeBannersInst, bridgeArchInst, bridgeArchStrutsInst);

    // Concrete bridge abutment plinths + warm architectural under-deck linear strip lights
    const brPlinthGeo = new THREE.BoxGeometry(2.3, 0.85, 4.0);
    const brPlinthMat = new THREE.MeshStandardMaterial({ color: 0x7a838e, roughness: 0.88, metalness: 0.02 });
    const brPlinthL = new THREE.Mesh(brPlinthGeo, brPlinthMat);
    brPlinthL.position.set(-bridgeHalfSpan, 0.35, 0);
    const brPlinthR = new THREE.Mesh(brPlinthGeo, brPlinthMat);
    brPlinthR.position.set(bridgeHalfSpan, 0.35, 0);
    const bridgeSoffitMat = new THREE.MeshStandardMaterial({ color: 0xfff0d4, emissive: 0xffd79e, emissiveIntensity: 0.25, roughness: 0.3 });
    const bridgeSoffitStrip = new THREE.Mesh(new THREE.BoxGeometry(deckWidth - 4.0, 0.06, 0.22), bridgeSoffitMat);
    bridgeSoffitStrip.position.set(0, overpassClearance - 0.02, 0);
    overpassGroup.add(brPlinthL, brPlinthR, bridgeSoffitStrip);
    envGroup.add(overpassGroup);

    // ------------------------------------------------------------------------
    // 6. MAIN GRANDSTAND, CONTOURED BUCKET SEATS, CROWDS & TRACKSIDE FANS
    // ------------------------------------------------------------------------
    const crowdFallbackAtlas = createCrowdSemanticFallbackAtlas();
    const personaFallbacks = buildCrowdPersonaFallbackGeometries();

    function bindCrowdShader(mat, opts) {
        if (typeof hooks.applyCrowdShader === 'function') {
            hooks.applyCrowdShader(mat, opts);
        }
        return mat;
    }

    // 3 Opaque Semantic Crowd Materials (Alpha=255 jackets/vests/caps tint cleanly via instanceColor)
    const crowdMatSeated = bindCrowdShader(
        new THREE.MeshStandardMaterial({
            color: 0xffffff,
            map: crowdFallbackAtlas,
            roughness: 0.78,
            metalness: 0.04
        }),
        { isStanding: false, animSpeed: 1.15, animAmp: 1.0 }
    );
    const crowdMatStanding = bindCrowdShader(
        new THREE.MeshStandardMaterial({
            color: 0xffffff,
            map: crowdFallbackAtlas,
            roughness: 0.78,
            metalness: 0.04
        }),
        { isStanding: true, animSpeed: 1.15, animAmp: 1.0 }
    );
    const crowdMatWorkers = bindCrowdShader(
        new THREE.MeshStandardMaterial({
            color: 0xffffff,
            map: crowdFallbackAtlas,
            roughness: 0.62,
            metalness: 0.08
        }),
        { isStanding: true, animSpeed: 0.85, animAmp: 0.55 }
    );

    const seatedWatchPlacements = [];
    const seatedCheerPlacements = [];
    const standingCheerPlacements = [];
    const standingPhonePlacements = [];
    const crowdFanPalette = [
        new THREE.Color(0x9e1b20), // Scuderia Rosso
        new THREE.Color(0xd8dde4), // Racing White / Silver
        new THREE.Color(0x1f2937), // Paddock Charcoal
        new THREE.Color(0x1e3a8a), // Classic Navy
        new THREE.Color(0x1d4d38), // British Racing Green
        new THREE.Color(0xc2410c), // Papaya Orange
        new THREE.Color(0xb45309), // Mustard Amber
        new THREE.Color(0x0284c7), // Gulf Blue
        new THREE.Color(0x475569), // Cool Slate
        new THREE.Color(0xca8a04), // Giallo Modena
        new THREE.Color(0x6b2135), // Burgundy Maroon
        new THREE.Color(0x0f766e), // Aston Teal
        new THREE.Color(0xd6d1c4), // Cream Linen
        new THREE.Color(0x1d4ed8)  // Alpine Blue
    ];
    const moundFanClearanceZones = [];

    const standGroup = new THREE.Group();
    standGroup.name = 'grandstandMain';
    const standSteelMat = new THREE.MeshStandardMaterial({ color: 0x262b35, metalness: 0.65, roughness: 0.44 });
    const standConcreteTex = createConcretePanelTextures(maxAniso);
    standConcreteTex.map.repeat.set(6, 2);
    standConcreteTex.normalMap.repeat.set(6, 2);
    const standDeckMat = new THREE.MeshStandardMaterial({
        color: 0x78808a,
        map: standConcreteTex.map,
        normalMap: standConcreteTex.normalMap,
        normalScale: new THREE.Vector2(0.75, 0.75),
        roughness: 0.84,
        metalness: 0.04
    });
    const stairYellowMat = new THREE.MeshStandardMaterial({ color: 0xeab308, roughness: 0.55 });
    const seatBucketMat = new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.52, metalness: 0.06 });
    const canopyMat = new THREE.MeshStandardMaterial({ color: 0x161920, roughness: 0.48, metalness: 0.32 });

    // Match STATIC_COLLIDERS grandstand_main (X: -36.5..-19.2, Z: -102..-18)
    const standLen = 82.0; // Z from -101 to -19
    const standCenterZ = -60.0;
    const standStepsInst = new THREE.InstancedMesh(new THREE.BoxGeometry(2.05, 0.75, standLen), standDeckMat, 7);
    standStepsInst.castShadow = true;
    standStepsInst.receiveShadow = true;

    const aisleZs = [-80.0, -60.0, -40.0];
    const aisleStepInst = new THREE.InstancedMesh(new THREE.BoxGeometry(1.75, 0.38, 1.56), standDeckMat, 7 * aisleZs.length);
    const stairStripsInst = new THREE.InstancedMesh(new THREE.BoxGeometry(0.11, 0.04, 1.56), stairYellowMat, 14 * aisleZs.length);
    aisleStepInst.receiveShadow = true;

    const seatCoords = [];
    const seatPitchZ = 0.86;
    _dummyQuat.identity();
    _dummyScale.set(1, 1, 1);
    let aisleIdx = 0;
    let stripIdx = 0;
    for (let tier = 0; tier < 7; tier++) {
        const tierX = -21.2 - tier * 1.95; // spans -21.2 .. -32.9 (inside -36.5..-19.2!)
        const tierY = tier * 0.75 + 0.375;
        const deckTopY = tier * 0.75 + 0.75;
        _dummyPos.set(tierX, tierY, standCenterZ);
        _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
        standStepsInst.setMatrixAt(tier, _dummyMat);

        for (const az of aisleZs) {
            _dummyPos.set(tierX + 0.46, deckTopY + 0.19, az);
            _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
            aisleStepInst.setMatrixAt(aisleIdx++, _dummyMat);

            _dummyPos.set(tierX + 0.96, deckTopY + 0.025, az);
            _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
            stairStripsInst.setMatrixAt(stripIdx++, _dummyMat);

            _dummyPos.set(tierX + 0.12, deckTopY + 0.39, az);
            _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
            stairStripsInst.setMatrixAt(stripIdx++, _dummyMat);
        }

        const seatX = tierX - (tier === 0 ? 0.18 : 0.0);
        for (let sz = -99.4; sz <= -20.6; sz += seatPitchZ) {
            let inAisle = false;
            for (const az of aisleZs) {
                if (Math.abs(sz - az) < 1.05) {
                    inAisle = true;
                    break;
                }
            }
            if (inAisle) continue;
            seatCoords.push({ x: seatX, y: deckTopY + 0.01, z: sz, tier });
        }
    }
    standStepsInst.instanceMatrix.needsUpdate = true;
    aisleStepInst.instanceMatrix.needsUpdate = true;
    stairStripsInst.instanceMatrix.needsUpdate = true;

    const bucketSeatGeo = buildBucketSeatGeometry();
    const bucketSeatsInst = new THREE.InstancedMesh(bucketSeatGeo, seatBucketMat, seatCoords.length);
    bucketSeatsInst.name = 'grandstandBucketSeats';
    bucketSeatsInst.castShadow = false;
    bucketSeatsInst.receiveShadow = true;
    const seatEuler = new THREE.Euler(0, Math.PI * 0.5, 0);
    const seatColors = [new THREE.Color(0x991b1b), new THREE.Color(0xb91c1c), new THREE.Color(0x7f1d1d)];
    _dummyQuat.setFromEuler(seatEuler);
    _dummyScale.set(1, 1, 1);
    for (let si = 0; si < seatCoords.length; si++) {
        const sc = seatCoords[si];
        _dummyPos.set(sc.x, sc.y, sc.z);
        _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
        bucketSeatsInst.setMatrixAt(si, _dummyMat);
        const isVipCenter = Math.abs(sc.z - standCenterZ) < 14.0 && sc.tier >= 3;
        bucketSeatsInst.setColorAt(si, isVipCenter ? seatColors[2] : seatColors[si % 2]);
    }
    bucketSeatsInst.instanceMatrix.needsUpdate = true;
    if (bucketSeatsInst.instanceColor) bucketSeatsInst.instanceColor.needsUpdate = true;
    bucketSeatsInst.computeBoundingBox();
    bucketSeatsInst.computeBoundingSphere();

    // Brushed Steel & Dark Smoked-Glass Front Safety Parapet Rail above banner
    const parapetSteelRail = new THREE.Mesh(new THREE.BoxGeometry(0.10, 0.07, standLen - 1.5), standSteelMat);
    parapetSteelRail.position.set(-19.65, 1.48, standCenterZ);
    const parapetGlass = new THREE.Mesh(
        new THREE.BoxGeometry(0.04, 0.42, standLen - 2.0),
        new THREE.MeshStandardMaterial({ color: 0x0f172a, transparent: true, opacity: 0.28, roughness: 0.14, metalness: 0.42 })
    );
    parapetGlass.position.set(-19.65, 1.25, standCenterZ);
    const parapetPostsInst = new THREE.InstancedMesh(new THREE.BoxGeometry(0.08, 0.48, 0.08), standSteelMat, 21);
    _dummyQuat.identity();
    for (let pi = 0; pi < 21; pi++) {
        _dummyPos.set(-19.65, 1.24, -99.0 + (pi / 20) * 78.0);
        _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
        parapetPostsInst.setMatrixAt(pi, _dummyMat);
    }
    parapetPostsInst.instanceMatrix.needsUpdate = true;

    standGroup.add(standStepsInst, aisleStepInst, stairStripsInst, bucketSeatsInst, parapetSteelRail, parapetGlass, parapetPostsInst);

    // Rear wall enclosure, external steel buttress trusses & north/south stairwells
    const backWall = new THREE.Mesh(new THREE.BoxGeometry(0.45, 7.6, standLen), standSteelMat);
    backWall.position.set(-34.9, 3.8, standCenterZ);
    backWall.castShadow = true;
    standGroup.add(backWall);

    const stairMat = new THREE.MeshStandardMaterial({
        color: 0x6c7582,
        map: standConcreteTex.map,
        normalMap: standConcreteTex.normalMap,
        normalScale: new THREE.Vector2(0.85, 0.85),
        roughness: 0.82,
        metalness: 0.08
    });
    const standStairsInst = new THREE.InstancedMesh(new THREE.BoxGeometry(4.2, 6.2, 2.2), stairMat, 2);
    standStairsInst.castShadow = true;
    standStairsInst.receiveShadow = true;
    _dummyPos.set(-33.6, 3.1, -100.0);
    _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
    standStairsInst.setMatrixAt(0, _dummyMat);
    _dummyPos.set(-33.6, 3.1, -20.0);
    _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
    standStairsInst.setMatrixAt(1, _dummyMat);
    standStairsInst.instanceMatrix.needsUpdate = true;

    // Crimson architectural vertical corner fins & brushed steel side-cheek sponsor wraps on grandstand ends
    const standAccentMat = new THREE.MeshStandardMaterial({ color: 0xa61c1c, roughness: 0.56, metalness: 0.16 });
    const standSideTrimMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.42, metalness: 0.62 });
    for (const endZ of [-101.18, -18.82]) {
        const endCheekFin = new THREE.Mesh(new THREE.BoxGeometry(0.45, 7.2, 0.35), standAccentMat);
        endCheekFin.position.set(-31.4, 3.6, endZ);
        const endLowerFascia = new THREE.Mesh(new THREE.BoxGeometry(12.2, 0.95, 0.24), standSideTrimMat);
        endLowerFascia.position.set(-25.8, 1.35, endZ);
        const endRedStripe = new THREE.Mesh(new THREE.BoxGeometry(12.3, 0.22, 0.28), standAccentMat);
        endRedStripe.position.set(-25.8, 1.92, endZ);
        const endDiagBrace = new THREE.Mesh(new THREE.BoxGeometry(0.24, 9.8, 0.24), standSteelMat);
        endDiagBrace.position.set(-27.6, 5.2, endZ);
        endDiagBrace.rotation.z = 0.62;
        standGroup.add(endCheekFin, endLowerFascia, endRedStripe, endDiagBrace);
    }

    // Two rooftop TV Broadcast Camera Platforms overlooking start/finish grid
    for (const camZ of [-84.0, -34.0]) {
        const camDeck = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.18, 3.4), standSteelMat);
        camDeck.position.set(-20.4, 10.75, camZ);
        const camRail = new THREE.Mesh(new THREE.BoxGeometry(0.10, 0.95, 3.4), standSideTrimMat);
        camRail.position.set(-19.15, 11.25, camZ);
        const camBody = new THREE.Mesh(new THREE.BoxGeometry(0.65, 0.38, 0.42), new THREE.MeshStandardMaterial({ color: 0x1e2430, roughness: 0.42, metalness: 0.5 }));
        camBody.position.set(-19.7, 11.75, camZ);
        const camLens = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.13, 0.52, 8), new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.18, metalness: 0.8 }));
        camLens.rotation.z = Math.PI * 0.5;
        camLens.position.set(-19.2, 11.75, camZ);
        standGroup.add(camDeck, camRail, camBody, camLens);
    }
    standGroup.add(standStairsInst);

    // Glazed warm-lit VIP Press Box + Grandstand End Windscreens + Canopy Warm LED Soffits + Aisle Handrails
    const vipGlassTex = createVipGlassInteriorTexture(maxAniso);
    vipGlassTex.repeat.set(2.5, 1);
    const vipPressGlassMat = new THREE.MeshStandardMaterial({
        color: 0xe2e8f0,
        map: vipGlassTex,
        emissiveMap: vipGlassTex,
        emissive: 0xffd79e,
        emissiveIntensity: 0.42,
        roughness: 0.18,
        metalness: 0.45
    });
    const vipPressBox = new THREE.Mesh(
        new THREE.BoxGeometry(2.6, 2.1, 36.0),
        vipPressGlassMat
    );
    vipPressBox.position.set(-33.4, 7.1, standCenterZ);
    standGroup.add(vipPressBox);

    const endGlassMat = new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.14, metalness: 0.52, transparent: true, opacity: 0.24 });
    const endScreenN = new THREE.Mesh(new THREE.BoxGeometry(13.8, 5.2, 0.08), endGlassMat);
    endScreenN.position.set(-27.2, 4.9, -100.8);
    const endScreenS = new THREE.Mesh(new THREE.BoxGeometry(13.8, 5.2, 0.08), endGlassMat);
    endScreenS.position.set(-27.2, 4.9, -19.2);
    const aisleRailGeo = new THREE.BoxGeometry(12.2, 0.06, 0.06);
    const aisleRailMat = standSteelMat;
    for (const az of aisleZs) {
        const rail = new THREE.Mesh(aisleRailGeo, aisleRailMat);
        rail.position.set(-26.8, 3.65, az);
        rail.rotation.z = -0.36;
        standGroup.add(rail);
    }
    const canopySoffitMat = new THREE.MeshStandardMaterial({ color: 0xfff3dc, emissive: 0xffdfb0, emissiveIntensity: 0.35, roughness: 0.25 });
    const canopySoffitA = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.08, standLen - 4.0), canopySoffitMat);
    canopySoffitA.position.set(-21.2, 10.42, standCenterZ);
    const canopySoffitB = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.08, standLen - 4.0), canopySoffitMat);
    canopySoffitB.position.set(-27.8, 9.68, standCenterZ);
    standGroup.add(endScreenN, endScreenS, canopySoffitA, canopySoffitB);

    // Subtle animated LED perimeter ribbon mounted along top of front parapet wrap
    const gsTickerTex = createLedTickerTexture(maxAniso);
    gsTickerTex.repeat.set(5, 1);
    const gsTickerMat = (typeof hooks.createLedTickerMaterial === 'function')
        ? hooks.createLedTickerMaterial({ map: gsTickerTex, scrollSpeed: 0.042, emissiveStrength: 0.85 })
        : new THREE.MeshBasicMaterial({ map: gsTickerTex });
    const gsTickerRibbon = new THREE.Mesh(new THREE.PlaneGeometry(standLen - 2.0, 0.34), gsTickerMat);
    gsTickerRibbon.position.set(-19.52, 0.94, standCenterZ);
    gsTickerRibbon.rotation.y = Math.PI * 0.5;
    standGroup.add(gsTickerRibbon);

    // Matte trackside front parapet banner wraps (PIRELLI / BREMBO / SCUDERIA)
    const parapetWrapTex = createBridgeBannerTexture(maxAniso);
    const parapetWrap = new THREE.Mesh(
        new THREE.BoxGeometry(0.18, 0.88, standLen - 2.0),
        new THREE.MeshStandardMaterial({ color: 0xcbd5e1, map: parapetWrapTex, roughness: 0.65 })
    );
    parapetWrap.position.set(-19.65, 0.62, standCenterZ);
    standGroup.add(parapetWrap);

    // 8 Structural Steel Support Columns + braces + canopy trusses instanced cleanly!
    const columnZ = [-96.0, -72.0, -48.0, -24.0];
    const colGeoFront = new THREE.CylinderGeometry(0.22, 0.26, 10.6, 10);
    const colGeoRear = new THREE.CylinderGeometry(0.24, 0.28, 8.9, 10);
    const standColsFInst = new THREE.InstancedMesh(colGeoFront, standSteelMat, 4);
    standColsFInst.castShadow = true;
    const standColsRInst = new THREE.InstancedMesh(colGeoRear, standSteelMat, 4);
    standColsRInst.castShadow = true;
    const standBracesInst = new THREE.InstancedMesh(new THREE.BoxGeometry(0.22, 7.2, 0.22), standSteelMat, 4);
    const standTrussesInst = new THREE.InstancedMesh(new THREE.BoxGeometry(16.6, 0.48, 0.36), standSteelMat, 4);
    const braceEuler = new THREE.Euler();

    for (let ci = 0; ci < columnZ.length; ci++) {
        const cz = columnZ[ci];
        _dummyQuat.identity();
        const yFrontGround = getTerrainHeight(-20.4, cz);
        _dummyPos.set(-20.4, yFrontGround + 5.3, cz);
        _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
        standColsFInst.setMatrixAt(ci, _dummyMat);

        const yRearGround = getTerrainHeight(-35.2, cz);
        _dummyPos.set(-35.2, yRearGround + 4.45, cz);
        _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
        standColsRInst.setMatrixAt(ci, _dummyMat);

        braceEuler.set(0, 0, -0.18);
        _dummyQuat.setFromEuler(braceEuler);
        _dummyPos.set(-35.7, 3.4, cz);
        _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
        standBracesInst.setMatrixAt(ci, _dummyMat);

        braceEuler.set(0, 0, 0.115);
        _dummyQuat.setFromEuler(braceEuler);
        _dummyPos.set(-27.8, 9.65, cz);
        _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
        standTrussesInst.setMatrixAt(ci, _dummyMat);
    }
    standColsFInst.instanceMatrix.needsUpdate = true;
    standColsRInst.instanceMatrix.needsUpdate = true;
    standBracesInst.instanceMatrix.needsUpdate = true;
    standTrussesInst.instanceMatrix.needsUpdate = true;
    standGroup.add(standColsFInst, standColsRInst, standBracesInst, standTrussesInst);

    // Sloped Cantilevered Canopy Roof resting directly onto the 8 columns & trusses
    const canopy = new THREE.Mesh(new THREE.BoxGeometry(16.8, 0.38, 84.0), canopyMat);
    canopy.position.set(-27.8, 9.95, standCenterZ);
    canopy.rotation.z = 0.115; // gullwing upward slant toward front track edge
    canopy.castShadow = true;
    canopy.receiveShadow = true;
    standGroup.add(canopy);

    // ~504 Grandstand Spectators (350 seated in bucket seats + 154 standing at rails/concourse)
    const gsFanCountGoal = 350;
    const pickedSeatIdxs = [];
    for (let si = 0; si < seatCoords.length; si++) {
        // Organic ~61% seat occupancy weighted slightly fuller in prime mid/front rows
        const r = seededRand(si * 17.3 + 3.1);
        if (r < 0.61) pickedSeatIdxs.push(si);
    }
    for (let k = 0; k < Math.min(gsFanCountGoal, pickedSeatIdxs.length); k++) {
        const sc = seatCoords[pickedSeatIdxs[k]];
        const seed = k * 23.7 + 9.1;
        const rec = {
            x: sc.x + 0.06,
            y: sc.y + 0.08, // seated thigh pan flush on bucket seat cushion
            z: sc.z + (seededRand(seed) - 0.5) * 0.05,
            rotY: Math.PI * 0.5 + (seededRand(seed + 1) - 0.5) * 0.24,
            scale: 0.96 + seededRand(seed + 2) * 0.08,
            color: crowdFanPalette[(k + Math.floor(seededRand(seed + 3) * 3)) % crowdFanPalette.length]
        };
        if (seededRand(seed + 4) < 0.40) seatedCheerPlacements.push(rec);
        else seatedWatchPlacements.push(rec);
    }
    // Top up to exact 350 seated if random occupancy fell slightly short
    for (let si = 0; seatedWatchPlacements.length + seatedCheerPlacements.length < gsFanCountGoal && si < seatCoords.length; si++) {
        if (pickedSeatIdxs.includes(si)) continue;
        const sc = seatCoords[si];
        seatedWatchPlacements.push({
            x: sc.x + 0.06,
            y: sc.y + 0.08,
            z: sc.z,
            rotY: Math.PI * 0.5 + (seededRand(si * 5.9) - 0.5) * 0.2,
            scale: 0.98,
            color: crowdFanPalette[si % crowdFanPalette.length]
        });
    }

    // 64 Standing Front Rail Promenade Fans (Tier 0 front walkway X=-20.45, clearing columns)
    for (let fi = 0; fi < 64; fi++) {
        const fz = -99.2 + (fi / 63) * 78.4;
        const nearCol = columnZ.some((cz) => Math.abs(fz - cz) < 0.85);
        const sz = nearCol ? fz + 0.95 : fz;
        const seed = 4100 + fi * 13.7;
        const rec = {
            x: -20.52 + (seededRand(seed) - 0.5) * 0.14,
            y: 0.75,
            z: sz,
            rotY: Math.PI * 0.5 + (seededRand(seed + 1) - 0.5) * 0.34,
            scale: 0.96 + seededRand(seed + 2) * 0.09,
            color: crowdFanPalette[(fi * 3) % crowdFanPalette.length]
        };
        if (seededRand(seed + 3) < 0.65) standingCheerPlacements.push(rec);
        else standingPhonePlacements.push(rec);
    }

    // 30 Upper Rear Wing Standing Fans (Tier 6 north/south decks, clearing vipPressBox Z=-78..-42)
    for (let wi = 0; wi < 30; wi++) {
        const isNorth = wi < 15;
        const localIdx = isNorth ? wi : wi - 15;
        const wz = isNorth ? (-99.0 + localIdx * 1.25) : (-39.5 + localIdx * 1.25);
        const seed = 4700 + wi * 19.1;
        const rec = {
            x: -33.65 + (seededRand(seed) - 0.5) * 0.14,
            y: 5.25,
            z: wz,
            rotY: Math.PI * 0.5 + (seededRand(seed + 1) - 0.5) * 0.28,
            scale: 0.97 + seededRand(seed + 2) * 0.08,
            color: crowdFanPalette[(wi + 2) % crowdFanPalette.length]
        };
        if (seededRand(seed + 3) < 0.60) standingCheerPlacements.push(rec);
        else standingPhonePlacements.push(rec);
    }

    // 60 Grandstand Front Concourse Promenade Fans (X: -18.2..-14.4 behind X=-12 catch fence)
    for (let ci = 0; ci < 60; ci++) {
        const seed = 5200 + ci * 29.3;
        const fx = -18.2 + seededRand(seed) * 3.8;
        const fz = -99.0 + (ci / 59) * 78.0 + (seededRand(seed + 1) - 0.5) * 0.8;
        const fy = getTerrainHeight(fx, fz);
        const rec = {
            x: fx,
            y: fy,
            z: fz,
            rotY: Math.PI * 0.5 + (seededRand(seed + 2) - 0.5) * 0.42,
            scale: 0.95 + seededRand(seed + 3) * 0.10,
            color: crowdFanPalette[(ci * 5) % crowdFanPalette.length]
        };
        if (seededRand(seed + 4) < 0.62) standingCheerPlacements.push(rec);
        else standingPhonePlacements.push(rec);
    }

    // Waving Overhead Grandstand Flags + 18 Handheld Cheering Pennants (batched into 1 shared InstancedMesh!)
    const grandstandFlags = [];
    const flagColors = [0xdc2626, 0xfacc15, 0x16a34a, 0x2563eb, 0xf8fafc];
    const standFlagPolesInst = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.04, 0.04, 3.2, 6), standSteelMat, 6);
    const handFlagPolesInst = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.014, 0.014, 1.35, 5), standSteelMat, 18);
    _dummyQuat.identity();
    _dummyScale.set(1, 1, 1);
    for (let f = 0; f < 6; f++) {
        const fz = -90 + f * 12.0;
        _dummyPos.set(-19.8, 11.4, fz);
        _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
        standFlagPolesInst.setMatrixAt(f, _dummyMat);

        grandstandFlags.push({
            x: -19.8,
            y: 12.4,
            z: fz,
            w: 1.6,
            h: 1.0,
            color: flagColors[f % flagColors.length],
            phase: f * 1.15,
            baseYaw: 0
        });
    }
    for (let hf = 0; hf < 18; hf++) {
        const fz = -96.0 + (hf / 17) * 72.0;
        const tierRow = hf % 3 === 0 ? 0 : (hf % 3 === 1 ? 2 : 5);
        const fx = -20.8 - tierRow * 1.95;
        const fy = tierRow * 0.75 + 1.45;
        _dummyPos.set(fx, fy, fz);
        _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
        handFlagPolesInst.setMatrixAt(hf, _dummyMat);

        grandstandFlags.push({
            x: fx,
            y: fy + 0.56,
            z: fz,
            w: 0.55,
            h: 0.36,
            color: flagColors[(hf * 2) % flagColors.length],
            phase: hf * 0.85 + 0.4,
            baseYaw: 0
        });
    }
    standFlagPolesInst.instanceMatrix.needsUpdate = true;
    handFlagPolesInst.instanceMatrix.needsUpdate = true;
    standGroup.add(standFlagPolesInst, handFlagPolesInst);
    envGroup.add(standGroup);

    // ------------------------------------------------------------------------
    // 7. MULTI-BAY PIT GARAGES (X: 18.2..29.0, Z: -112..+28) & ANIMATED PIT CREW
    // ------------------------------------------------------------------------
    const garagesGroup = new THREE.Group();
    garagesGroup.name = 'pitGaragesComplex';
    const garageWallMat = new THREE.MeshStandardMaterial({
        color: 0x4b535e,
        map: concretePbr.map,
        normalMap: concretePbr.normalMap,
        normalScale: new THREE.Vector2(0.85, 0.85),
        roughness: 0.76,
        metalness: 0.12
    });
    const garageFloorMat = new THREE.MeshStandardMaterial({ color: 0x3f4752, roughness: 0.72 });
    const garageRoofMat = new THREE.MeshStandardMaterial({ color: 0x1e242e, roughness: 0.50, metalness: 0.42 });
    const bayLightMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        emissive: 0xfff5dc,
        emissiveIntensity: 0.35,
        roughness: 0.2
    });

    // Main Rear Wall, Floor Pad & Upper Observation Deck strictly inside/clear of Pit Lane
    const garageLen = 140.0; // -112 .. +28
    const garageCenterZ = -42.0;
    const garageFloor = new THREE.Mesh(new THREE.BoxGeometry(11.4, 0.14, garageLen), garageFloorMat);
    garageFloor.position.set(23.2, 0.07, garageCenterZ);
    garageFloor.receiveShadow = true;

    const garageRearWall = new THREE.Mesh(new THREE.BoxGeometry(0.6, 5.2, garageLen), garageWallMat);
    garageRearWall.position.set(28.7, 2.6, garageCenterZ);
    garageRearWall.castShadow = true;

    const garageUpperDeck = new THREE.Mesh(new THREE.BoxGeometry(10.8, 0.55, garageLen), garageRoofMat);
    garageUpperDeck.position.set(23.6, 5.2, garageCenterZ);
    garageUpperDeck.castShadow = true;
    garageUpperDeck.receiveShadow = true;

    // 2-Story Glazed Race Control VIP Pavilion with Mullion Interior Glazing & Louver Fins (kills blinding flat white strip!)
    const vipLounge = new THREE.Mesh(
        new THREE.BoxGeometry(7.2, 4.4, 54.0),
        new THREE.MeshStandardMaterial({ color: 0x1a212d, roughness: 0.52, metalness: 0.34 })
    );
    vipLounge.position.set(25.2, 7.7, -18.0);
    vipLounge.castShadow = true;
    const vipFacadeTex = createVipGlassInteriorTexture(maxAniso);
    vipFacadeTex.repeat.set(3.5, 1);
    const vipGlassMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: vipFacadeTex,
        emissiveMap: vipFacadeTex,
        emissive: 0xffd194,
        emissiveIntensity: 0.45,
        roughness: 0.16,
        metalness: 0.40
    });
    const vipGlassFront = new THREE.Mesh(new THREE.PlaneGeometry(51.8, 3.65), vipGlassMat);
    vipGlassFront.position.set(21.56, 7.65, -18.0);
    vipGlassFront.rotation.y = -Math.PI * 0.5;
    const vipRoofLip = new THREE.Mesh(new THREE.BoxGeometry(8.2, 0.34, 55.6), garageRoofMat);
    vipRoofLip.position.set(24.9, 10.02, -18.0);
    // Vertical architectural louver fins framing VIP lounge bays
    const louverInst = new THREE.InstancedMesh(new THREE.BoxGeometry(0.45, 4.3, 0.16), garageRoofMat, 11);
    _dummyQuat.identity();
    _dummyScale.set(1, 1, 1);
    for (let li = 0; li < 11; li++) {
        _dummyPos.set(21.48, 7.7, -43.0 + li * 5.0);
        _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
        louverInst.setMatrixAt(li, _dummyMat);
    }
    louverInst.instanceMatrix.needsUpdate = true;

    // Architectural facade trim band, crimson motorsport stripe & vertical rib piers across pit-garage upper deck fascia!
    const pitFasciaSilverMat = new THREE.MeshStandardMaterial({ color: 0x9aa4b2, roughness: 0.44, metalness: 0.58 });
    const pitFasciaRedMat = new THREE.MeshStandardMaterial({ color: 0xb91c1c, roughness: 0.52, metalness: 0.18 });
    const upperFasciaTrim = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.30, garageLen), pitFasciaSilverMat);
    upperFasciaTrim.position.set(18.18, 5.42, garageCenterZ);
    const upperFasciaRed = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.16, garageLen), pitFasciaRedMat);
    upperFasciaRed.position.set(18.20, 5.10, garageCenterZ);
    const upperDeckTicker = new THREE.Mesh(new THREE.PlaneGeometry(garageLen - 4.0, 0.42), gsTickerMat);
    upperDeckTicker.position.set(18.10, 4.78, garageCenterZ);
    upperDeckTicker.rotation.y = -Math.PI * 0.5;

    // Smoked glass balcony balustrade + brushed stanchions replacing solid dark wall bar!
    const vipBalconyGlassMat = new THREE.MeshStandardMaterial({ color: 0x334155, transparent: true, opacity: 0.28, roughness: 0.14, metalness: 0.5 });
    const vipBalconyRail = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.08, garageLen), pitFasciaSilverMat);
    vipBalconyRail.position.set(18.28, 6.48, garageCenterZ);
    const vipBalconyGlass = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.90, garageLen - 1.0), vipBalconyGlassMat);
    vipBalconyGlass.position.set(18.28, 5.96, garageCenterZ);
    const balcPostInst = new THREE.InstancedMesh(new THREE.BoxGeometry(0.08, 1.02, 0.08), garageRoofMat, 36);
    _dummyQuat.identity();
    _dummyScale.set(1, 1, 1);
    for (let bi = 0; bi < 36; bi++) {
        _dummyPos.set(18.28, 5.98, -110.0 + bi * 3.92);
        _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
        balcPostInst.setMatrixAt(bi, _dummyMat);
    }
    balcPostInst.instanceMatrix.needsUpdate = true;

    // Rooftop HVAC chiller housings & louver exhausts on VIP pavilion roof & rear garage deck
    const hvacInst = new THREE.InstancedMesh(new THREE.BoxGeometry(2.1, 0.95, 2.8), pitFasciaSilverMat, 5);
    for (let hi = 0; hi < 5; hi++) {
        _dummyPos.set(25.2, 10.62, -38.0 + hi * 9.5);
        _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
        hvacInst.setMatrixAt(hi, _dummyMat);
    }
    hvacInst.instanceMatrix.needsUpdate = true;

    // 6 Hospitality Patio Umbrellas along the Pit Terrace overlooking the start/finish straight
    const umbPoleMat = new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.72, roughness: 0.36 });
    const umbCanopyCream = new THREE.MeshStandardMaterial({ color: 0xe6e1d5, roughness: 0.85, side: THREE.DoubleSide });
    const umbCanopyRed = new THREE.MeshStandardMaterial({ color: 0xa61c1c, roughness: 0.82, side: THREE.DoubleSide });
    const umbPoleGeo = new THREE.CylinderGeometry(0.045, 0.055, 2.55, 8);
    const umbTopGeo = new THREE.ConeGeometry(1.75, 0.56, 8);
    for (let ui = 0; ui < 6; ui++) {
        const uz = -86.0 + ui * 18.0;
        if (uz > -44.0 && uz < 10.0) continue; // keep VIP lounge front glass clear
        const uPole = new THREE.Mesh(umbPoleGeo, umbPoleMat);
        uPole.position.set(21.4, 6.72, uz);
        const uTop = new THREE.Mesh(umbTopGeo, ui % 2 === 0 ? umbCanopyCream : umbCanopyRed);
        uTop.position.set(21.4, 8.05, uz);
        garagesGroup.add(uPole, uTop);
    }

    // Architectural concrete louver stripes wrapping south/north pit garage end walls
    for (const endZ of [-112.08, 28.08]) {
        const endTrim = new THREE.Mesh(new THREE.BoxGeometry(11.4, 0.34, 0.24), pitFasciaSilverMat);
        endTrim.position.set(23.5, 5.42, endZ);
        const endStripe = new THREE.Mesh(new THREE.BoxGeometry(11.5, 0.18, 0.26), pitFasciaRedMat);
        endStripe.position.set(23.5, 5.06, endZ);
        const endBayDoor = new THREE.Mesh(new THREE.BoxGeometry(3.8, 3.2, 0.16), new THREE.MeshStandardMaterial({ color: 0x262d38, roughness: 0.60, metalness: 0.38 }));
        endBayDoor.position.set(23.8, 1.6, endZ);
        garagesGroup.add(endTrim, endStripe, endBayDoor);
    }

    const radarDishPivot = new THREE.Group();
    radarDishPivot.name = 'raceControlRadar';
    radarDishPivot.position.set(25.2, 10.2, -18.0);
    const radarMast = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.20, 1.6, 8), garageRoofMat);
    radarMast.position.set(0, 0.8, 0);
    const radarBar = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.36, 0.28), new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.6, roughness: 0.35 }));
    radarBar.position.set(0, 1.65, 0);
    radarDishPivot.add(radarMast, radarBar);
    garagesGroup.add(garageFloor, garageRearWall, garageUpperDeck, vipLounge, vipGlassFront, vipRoofLip, louverInst, upperFasciaTrim, upperFasciaRed, upperDeckTicker, vipBalconyRail, vipBalconyGlass, balcPostInst, hvacInst, radarDishPivot);

    // 80 VIP Paddock Rooftop Crowd along Pit-Garage Observation Terrace (X: 18.65..21.25, Z: -92..+16, y=5.475m)
    for (let vi = 0; vi < 80; vi++) {
        const seed = 6100 + vi * 17.3;
        const vz = -92.0 + (vi / 79) * 108.0 + (seededRand(seed) - 0.5) * 0.7;
        const vx = 18.75 + seededRand(seed + 1) * 2.35;
        const rec = {
            x: vx,
            y: 5.475,
            z: vz,
            rotY: -Math.PI * 0.5 + (seededRand(seed + 2) - 0.5) * 0.45,
            scale: 0.96 + seededRand(seed + 3) * 0.08,
            color: crowdFanPalette[(vi + 1) % crowdFanPalette.length]
        };
        if (seededRand(seed + 4) < 0.60) standingCheerPlacements.push(rec);
        else standingPhonePlacements.push(rec);
    }

    const teamNames = [
        ['SCUDERIA VITTORIA', '#dc2626'],
        ['APEX NORD RACING', '#eab308'],
        ['KUROGANE GT', '#10b981'],
        ['STERLING MOTORSPORT', '#e2e8f0'],
        ['APEX SOVEREIGN LAB', '#dc2626'],
        ['FIA SCRUTINEERING', '#3b82f6'],
        ['PIRELLI PADDOCK', '#f59e0b']
    ];

    const tireStackGeo = new THREE.CylinderGeometry(0.36, 0.36, 0.28, 12);
    const tireMat = new THREE.MeshStandardMaterial({ color: 0x17181c, roughness: 0.88 });
    const toolCabMat = new THREE.MeshStandardMaterial({ color: 0x991b1b, roughness: 0.56, metalness: 0.28 });
    // Tempered satin architectural portal pillars (roughness 0.58 prevents Sunset laser blowout!)
    const ribMat = new THREE.MeshStandardMaterial({ color: 0x8f1d1d, metalness: 0.24, roughness: 0.60 });
    const silverRibMat = new THREE.MeshStandardMaterial({ color: 0x7c8694, metalness: 0.56, roughness: 0.48 });
    const bayBackMat = new THREE.MeshStandardMaterial({ color: 0x11151d, roughness: 0.84 });
    const epoxyPadMat = new THREE.MeshStandardMaterial({ color: 0x263242, roughness: 0.44, metalness: 0.14 });
    const shutterMat = new THREE.MeshStandardMaterial({ color: 0x28303b, roughness: 0.62, metalness: 0.35 });

    const boomPodMat = new THREE.MeshStandardMaterial({ color: 0xdc2626, emissive: 0xef4444, emissiveIntensity: 0.85, roughness: 0.25 });

    // Instanced Pit Garage structural & interior props (cut 76 draw calls down to 9 InstancedMeshes!)
    const divWallsInst = new THREE.InstancedMesh(new THREE.BoxGeometry(10.2, 4.9, 0.45), garageWallMat, 8);
    divWallsInst.castShadow = true;
    const bayBacksInst = new THREE.InstancedMesh(new THREE.BoxGeometry(0.3, 4.5, 16.5), bayBackMat, 7);
    const portalRibsLInst = new THREE.InstancedMesh(new THREE.BoxGeometry(0.55, 5.0, 0.55), ribMat, 7);
    portalRibsLInst.castShadow = true;
    const portalRibsRInst = new THREE.InstancedMesh(new THREE.BoxGeometry(0.55, 5.0, 0.55), silverRibMat, 7);
    portalRibsRInst.castShadow = true;
    const boomArmsInst = new THREE.InstancedMesh(new THREE.BoxGeometry(4.4, 0.22, 0.26), silverRibMat, 6);
    const boomPodsInst = new THREE.InstancedMesh(new THREE.BoxGeometry(0.52, 0.34, 0.42), boomPodMat, 6);
    const bayStripsInst = new THREE.InstancedMesh(new THREE.BoxGeometry(6.8, 0.12, 12.0), bayLightMat, 7);
    const bayEpoxyInst = new THREE.InstancedMesh(new THREE.BoxGeometry(6.8, 0.03, 13.8), epoxyPadMat, 7);
    const shutterBoxInst = new THREE.InstancedMesh(new THREE.BoxGeometry(0.65, 0.52, 16.4), shutterMat, 7);
    const wingRackInst = new THREE.InstancedMesh(new THREE.BoxGeometry(0.45, 0.95, 1.9), silverRibMat, 7);
    const garageTiresInst = new THREE.InstancedMesh(tireStackGeo, tireMat, 21);
    const toolCabsInst = new THREE.InstancedMesh(new THREE.BoxGeometry(0.85, 1.1, 1.8), toolCabMat, 7);
    const gunHoseMat = new THREE.MeshStandardMaterial({ color: 0x161920, roughness: 0.62, metalness: 0.25 });
    const gunNozzleMat = new THREE.MeshStandardMaterial({ color: 0xeab308, roughness: 0.42, metalness: 0.35 });
    const fireExtMat = new THREE.MeshStandardMaterial({ color: 0xb91c1c, roughness: 0.34, metalness: 0.32 });
    const trolleySteelMat = new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.38, metalness: 0.72 });
    const gunHosesInst = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.032, 0.032, 2.25, 6), gunHoseMat, 12);
    const gunNozzlesInst = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.065, 0.048, 0.22, 6), gunNozzleMat, 12);
    const pitExtingInst = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.11, 0.11, 0.68, 8), fireExtMat, 7);
    const pitExtingNozzleInst = new THREE.InstancedMesh(new THREE.BoxGeometry(0.14, 0.10, 0.08), gunHoseMat, 7);
    const tireTrolleyInst = new THREE.InstancedMesh(new THREE.BoxGeometry(0.95, 0.08, 1.45), trolleySteelMat, 7);
    gunHosesInst.castShadow = true;
    pitExtingInst.castShadow = true;

    // Pit Garage Bays (7 bays spanning Z = -102 .. +22, open toward -X pit lane!)
    const pitCrewData = [];
    _dummyQuat.identity();
    for (let b = 0; b < 7; b++) {
        const bz = 18.0 - b * 19.5;
        _dummyScale.set(1, 1, 1);

        _dummyPos.set(23.6, 2.45, bz + 9.6);
        _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
        divWallsInst.setMatrixAt(b, _dummyMat);

        _dummyPos.set(28.2, 2.25, bz);
        _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
        bayBacksInst.setMatrixAt(b, _dummyMat);

        _dummyPos.set(18.4, 2.5, bz + 8.6);
        _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
        portalRibsLInst.setMatrixAt(b, _dummyMat);

        _dummyPos.set(18.4, 2.5, bz - 8.6);
        _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
        portalRibsRInst.setMatrixAt(b, _dummyMat);

        // Overhanging Pit-Wall Wheel-Gun Gantry Booms + coiled air hoses over yellow pit boxes (first 6 bays)
        if (b < 6) {
            const boomZ = 14 - b * 20;
            _dummyPos.set(16.2, 4.15, boomZ);
            _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
            boomArmsInst.setMatrixAt(b, _dummyMat);

            _dummyPos.set(14.1, 3.95, boomZ);
            _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
            boomPodsInst.setMatrixAt(b, _dummyMat);

            for (let hi = 0; hi < 2; hi++) {
                const hz = boomZ + (hi === 0 ? -1.45 : 1.45);
                _dummyPos.set(14.1, 2.82, hz);
                _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
                gunHosesInst.setMatrixAt(b * 2 + hi, _dummyMat);
                _dummyPos.set(14.1, 1.66, hz);
                _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
                gunNozzlesInst.setMatrixAt(b * 2 + hi, _dummyMat);
            }
        }

        // Front bay header fascia & illuminated team sign (unique texture per bay)
        const [tName, tColor] = teamNames[b % teamNames.length];
        const signMat = new THREE.MeshStandardMaterial({
            map: createPitSignTexture(tName, tColor, maxAniso),
            emissive: 0x111111,
            emissiveIntensity: 0.2,
            roughness: 0.4
        });
        const signMesh = new THREE.Mesh(new THREE.BoxGeometry(0.35, 1.15, 16.8), signMat);
        signMesh.position.set(18.4, 4.35, bz);
        garagesGroup.add(signMesh);

        // Illuminated bay ceiling strip light, epoxy floor pad, shutter roller housing & spare front-wing rack
        _dummyPos.set(23.2, 4.85, bz);
        _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
        bayStripsInst.setMatrixAt(b, _dummyMat);

        _dummyPos.set(22.9, 0.155, bz);
        _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
        bayEpoxyInst.setMatrixAt(b, _dummyMat);

        _dummyPos.set(18.65, 3.68, bz);
        _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
        shutterBoxInst.setMatrixAt(b, _dummyMat);

        _dummyPos.set(26.6, 0.62, bz - 5.2);
        _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
        wingRackInst.setMatrixAt(b, _dummyMat);

        // Tire stack, rolling trolley base, fire extinguisher & rolling tool cabinet inside bay
        _dummyPos.set(21.4, 0.18, bz - 5.2);
        _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
        tireTrolleyInst.setMatrixAt(b, _dummyMat);
        for (let t = 0; t < 3; t++) {
            _dummyPos.set(21.4, 0.34 + t * 0.29, bz - 5.2);
            _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
            garageTiresInst.setMatrixAt(b * 3 + t, _dummyMat);
        }
        _dummyPos.set(19.25, 0.48, bz + 7.2);
        _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
        pitExtingInst.setMatrixAt(b, _dummyMat);
        _dummyPos.set(19.25, 0.85, bz + 7.2);
        _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
        pitExtingNozzleInst.setMatrixAt(b, _dummyMat);
        _dummyPos.set(25.2, 0.68, bz + 4.4);
        _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
        toolCabsInst.setMatrixAt(b, _dummyMat);

        // 2 Animated Pit Crew Mechanics per bay
        for (let m = 0; m < 2; m++) {
            pitCrewData.push({
                x: 20.2 + m * 1.4,
                y: 0.14,
                z: bz - 2.2 + m * 4.2,
                phase: b * 1.4 + m * 2.1,
                isLollipop: m === 0 && (b % 2 === 0)
            });
        }
    }

    // End divider wall at Z = -111.5 (0.55m thickness scaled in Z)
    _dummyPos.set(23.6, 2.45, -111.5);
    _dummyScale.set(1, 1, 0.55 / 0.45);
    _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
    divWallsInst.setMatrixAt(7, _dummyMat);
    _dummyScale.set(1, 1, 1);

    for (const inst of [divWallsInst, bayBacksInst, portalRibsLInst, portalRibsRInst, boomArmsInst, boomPodsInst, bayStripsInst, bayEpoxyInst, shutterBoxInst, wingRackInst, garageTiresInst, toolCabsInst, gunHosesInst, gunNozzlesInst, pitExtingInst, pitExtingNozzleInst, tireTrolleyInst]) {
        inst.instanceMatrix.needsUpdate = true;
        garagesGroup.add(inst);
    }

    // Anatomical Pit Crew Mechanics (`Pit_Mechanic` pose grounded cleanly at shoe soles y=mc.y)
    const crewCount = pitCrewData.length;
    const crewBodyInst = new THREE.InstancedMesh(personaFallbacks.Pit_Mechanic, crowdMatWorkers, crewCount);
    crewBodyInst.name = 'pitCrewMechanics';
    crewBodyInst.castShadow = true;
    crewBodyInst.receiveShadow = true;
    const crewSuitPalette = [
        new THREE.Color(0xb91c1c), // Scuderia Rosso
        new THREE.Color(0xd97706), // Papaya Gold
        new THREE.Color(0x0369a1), // Gulf / Alpine Blue
        new THREE.Color(0x0f766e), // Aston Teal
        new THREE.Color(0x334155), // Silver/Slate
        new THREE.Color(0x166534), // British Racing Green
        new THREE.Color(0x475569)  // Technical Charcoal
    ];
    const crewEuler = new THREE.Euler();
    for (let m = 0; m < crewCount; m++) {
        const mc = pitCrewData[m];
        crewEuler.set(0, -Math.PI * 0.5 + (seededRand(m * 11.7) - 0.5) * 0.40, 0);
        _dummyQuat.setFromEuler(crewEuler);
        _dummyScale.set(1, 1, 1);
        _dummyPos.set(mc.x, mc.y, mc.z);
        _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
        crewBodyInst.setMatrixAt(m, _dummyMat);
        crewBodyInst.setColorAt(m, crewSuitPalette[Math.floor(m / 2) % crewSuitPalette.length]);
    }
    crewBodyInst.instanceMatrix.needsUpdate = true;
    if (crewBodyInst.instanceColor) crewBodyInst.instanceColor.needsUpdate = true;
    crewBodyInst.computeBoundingBox();
    crewBodyInst.computeBoundingSphere();
    garagesGroup.add(crewBodyInst);
    envGroup.add(garagesGroup);

    // Paddock Semi-Trailers, Hospitality Canopies & Parked Safety Car (X = 29..46m behind garages & Z = +32.5 pad)
    const paddockGroup = new THREE.Group();
    paddockGroup.name = 'paddockComplex';
    const paddockAsphalt = new THREE.Mesh(
        new THREE.BoxGeometry(19.5, 0.06, 158.0),
        new THREE.MeshStandardMaterial({ color: 0x2a2f38, roughness: 0.88 })
    );
    paddockAsphalt.position.set(37.5, 0.03, -34.0);
    paddockAsphalt.receiveShadow = true;
    paddockGroup.add(paddockAsphalt);

    const trailerColors = [0x991b1b, 0x1e3a8a, 0xb45309, 0x334155];
    const trailersInst = new THREE.InstancedMesh(
        new THREE.BoxGeometry(2.6, 3.4, 13.5),
        new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.42, metalness: 0.28 }),
        4
    );
    trailersInst.castShadow = true;
    trailersInst.receiveShadow = true;
    const cabsInst = new THREE.InstancedMesh(
        new THREE.BoxGeometry(2.5, 2.9, 2.8),
        new THREE.MeshStandardMaterial({ color: 0x181b22, roughness: 0.38, metalness: 0.45 }),
        4
    );
    cabsInst.castShadow = true;
    const _instColor = new THREE.Color();
    _dummyQuat.identity();
    _dummyScale.set(1, 1, 1);
    for (let t = 0; t < 4; t++) {
        const tz = 12.0 - t * 28.0;
        _dummyPos.set(34.5, 2.05, tz);
        _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
        trailersInst.setMatrixAt(t, _dummyMat);
        trailersInst.setColorAt(t, _instColor.setHex(trailerColors[t % trailerColors.length]));

        _dummyPos.set(34.5, 1.8, tz - 8.4);
        _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
        cabsInst.setMatrixAt(t, _dummyMat);
    }
    trailersInst.instanceMatrix.needsUpdate = true;
    if (trailersInst.instanceColor) trailersInst.instanceColor.needsUpdate = true;
    cabsInst.instanceMatrix.needsUpdate = true;
    paddockGroup.add(trailersInst, cabsInst);

    const canopyRoofsInst = new THREE.InstancedMesh(
        new THREE.BoxGeometry(6.8, 0.25, 11.0),
        new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.65 }),
        3
    );
    canopyRoofsInst.castShadow = true;
    const canopyPostsInst = new THREE.InstancedMesh(
        new THREE.CylinderGeometry(0.08, 0.08, 3.6, 6),
        garageRoofMat,
        12
    );
    let postIdx = 0;
    for (let c = 0; c < 3; c++) {
        const cz = -4.0 - c * 32.0;
        _dummyPos.set(42.5, 3.6, cz);
        _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
        canopyRoofsInst.setMatrixAt(c, _dummyMat);
        for (const [px, pz] of [[-3.1, -5.1], [3.1, -5.1], [-3.1, 5.1], [3.1, 5.1]]) {
            _dummyPos.set(42.5 + px, 1.8, cz + pz);
            _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
            canopyPostsInst.setMatrixAt(postIdx++, _dummyMat);
        }
    }
    canopyRoofsInst.instanceMatrix.needsUpdate = true;
    canopyPostsInst.instanceMatrix.needsUpdate = true;
    paddockGroup.add(canopyRoofsInst, canopyPostsInst);

    // Stylized Parked Safety Car on Paddock Entry Apron (19.8, 0, 32.5) — clear of Pit Lane & Garages
    const safetyCarGroup = new THREE.Group();
    safetyCarGroup.name = 'parkedSafetyCar';
    const safetyCarPos = { x: 19.8, y: getTerrainHeight(19.8, 32.5), z: 32.5 };
    safetyCarGroup.position.set(safetyCarPos.x, safetyCarPos.y, safetyCarPos.z);
    safetyCarGroup.rotation.y = 0.22;

    const scBodyMat = new THREE.MeshPhysicalMaterial({ color: 0xcbd5e1, metalness: 0.55, roughness: 0.20, clearcoat: 0.9 });
    const scDarkMat = new THREE.MeshStandardMaterial({ color: 0x111318, roughness: 0.55, metalness: 0.35 });
    const scGlassMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.12, metalness: 0.8 });
    const scLower = new THREE.Mesh(new THREE.BoxGeometry(1.94, 0.52, 4.45), scBodyMat);
    scLower.position.set(0, 0.52, 0);
    scLower.castShadow = true;
    const scCabin = new THREE.Mesh(new THREE.BoxGeometry(1.52, 0.44, 1.95), scGlassMat);
    scCabin.position.set(0, 0.96, 0.15);
    const scWing = new THREE.Mesh(new THREE.BoxGeometry(1.86, 0.08, 0.32), scDarkMat);
    scWing.position.set(0, 0.95, 2.05);
    const scWheelGeo = new THREE.CylinderGeometry(0.35, 0.35, 0.26, 12);
    scWheelGeo.rotateZ(Math.PI / 2);
    const scWheelsInst = new THREE.InstancedMesh(scWheelGeo, scDarkMat, 4);
    scWheelsInst.castShadow = true;
    const wheelOffsets = [[-0.86, -1.32], [0.86, -1.32], [-0.86, 1.38], [0.86, 1.38]];
    for (let wi = 0; wi < 4; wi++) {
        _dummyPos.set(wheelOffsets[wi][0], 0.35, wheelOffsets[wi][1]);
        _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
        scWheelsInst.setMatrixAt(wi, _dummyMat);
    }
    scWheelsInst.instanceMatrix.needsUpdate = true;
    safetyCarGroup.add(scWheelsInst);
    const safetyBarAmberMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, emissive: 0xf59e0b, emissiveIntensity: 2.5, roughness: 0.2 });
    const safetyBarBlueMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, emissive: 0x0ea5e9, emissiveIntensity: 2.5, roughness: 0.2 });
    const scBarL = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.12, 0.22), safetyBarAmberMat);
    scBarL.position.set(-0.32, 1.24, 0.15);
    const scBarR = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.12, 0.22), safetyBarBlueMat);
    scBarR.position.set(0.32, 1.24, 0.15);
    safetyCarGroup.add(scLower, scCabin, scWing, scBarL, scBarR);
    paddockGroup.add(safetyCarGroup);
    envGroup.add(paddockGroup);

    // ------------------------------------------------------------------------
    // 8. COVERED CORNER MARSHAL TOWERS & GLOWING FIA LED FLAG PANELS
    // ------------------------------------------------------------------------
    const marshalConfigs = [
        { sampleIdx: 215, sideSign: -1 },
        { sampleIdx: 345, sideSign: -1 },
        { sampleIdx: 472, sideSign: -1 },
        { sampleIdx: 548, sideSign: 1 },
        { sampleIdx: 625, sideSign: -1 },
        { sampleIdx: 1090, sideSign: -1 }
    ];
    const marshalCount = marshalConfigs.length;
    const marshals = [];
    const marshalTowerBaseGeo = new THREE.BoxGeometry(1.7, 2.2, 1.7);
    {
        const posAttr = marshalTowerBaseGeo.getAttribute('position');
        const colArr = new Float32Array(posAttr.count * 3);
        for (let vi = 0; vi < posAttr.count; vi++) {
            const vy = posAttr.getY(vi);
            if (vy > 0.65) {
                colArr[vi * 3] = 0.96; colArr[vi * 3 + 1] = 0.45; colArr[vi * 3 + 2] = 0.09; // FIA safety-orange collar
            } else if (vy < -0.5) {
                colArr[vi * 3] = 0.16; colArr[vi * 3 + 1] = 0.19; colArr[vi * 3 + 2] = 0.24; // dark plinth
            } else {
                colArr[vi * 3] = 0.25; colArr[vi * 3 + 1] = 0.30; colArr[vi * 3 + 2] = 0.37; // architectural slate concrete
            }
        }
        marshalTowerBaseGeo.setAttribute('color', new THREE.BufferAttribute(colArr, 3));
    }
    const marshalRoofGeo = new THREE.BoxGeometry(2.1, 0.18, 2.1);
    const marshalBoothMat = new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.62 });
    const marshalLedMat = new THREE.MeshStandardMaterial({
        color: 0x0a2e16,
        emissive: 0x22c55e,
        emissiveIntensity: 2.4,
        roughness: 0.25
    });
    const marshalFlagMat = new THREE.MeshStandardMaterial({
        color: 0x16a34a,
        emissive: 0x052e16,
        emissiveIntensity: 0.3,
        side: THREE.DoubleSide,
        roughness: 0.6
    });
    const marshalFlagGeo = new THREE.PlaneGeometry(0.85, 0.60, 4, 1);
    marshalFlagGeo.translate(0.425, 0, 0);
    const marshalStaffGeo = new THREE.CylinderGeometry(0.018, 0.018, 1.15, 6);

    const marshalBasesInst = new THREE.InstancedMesh(marshalTowerBaseGeo, marshalBoothMat, marshalCount);
    marshalBasesInst.castShadow = true;
    const marshalRoofsInst = new THREE.InstancedMesh(marshalRoofGeo, boardPostMat, marshalCount);
    const marshalLegsInst = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.04, 0.04, 2.02, 6), boardPostMat, marshalCount * 4);
    const marshalRailsInst = new THREE.InstancedMesh(new THREE.BoxGeometry(1.56, 0.055, 0.055), standAccentMat, marshalCount * 4);
    const marshalExtingInst = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.095, 0.095, 0.56, 8), fireExtMat, marshalCount);
    const marshalLedsInst = new THREE.InstancedMesh(new THREE.BoxGeometry(0.18, 0.85, 0.85), marshalLedMat, marshalCount);
    const marshalBodiesInst = new THREE.InstancedMesh(personaFallbacks.Marshal_Trackside, crowdMatWorkers, marshalCount);
    marshalBodiesInst.name = 'cornerMarshalBodies';
    marshalBodiesInst.castShadow = true;

    const mGroupMat = new THREE.Matrix4();
    const mLocalMat = new THREE.Matrix4();
    const mWorldMat = new THREE.Matrix4();
    const mRotMat = new THREE.Matrix4();
    const mUnitScale = new THREE.Vector3(1, 1, 1);
    const marshalHiVisColor = new THREE.Color(0xea580c);
    let mLegIdx = 0;
    let mRailIdx = 0;

    for (let i = 0; i < marshalCount; i++) {
        const mc = marshalConfigs[i];
        const s = TRACK_SAMPLES[mc.sampleIdx % N];
        const dOff = mc.sideSign * (CIRCUIT_CONSTANTS.BARRIER_OFFSET + 1.45);
        const mx = s.position.x + s.binormal.x * dOff;
        const mz = s.position.z + s.binormal.z * dOff;
        const my = getTerrainHeight(mx, mz);

        const mGroup = new THREE.Group();
        mGroup.name = `cornerMarshal_${i}`;
        mGroup.position.set(mx, my, mz);
        mGroup.lookAt(s.position.x, my, s.position.z);

        mGroupMat.compose(mGroup.position, mGroup.quaternion, mUnitScale);

        mLocalMat.makeTranslation(-0.9, 1.1, 0);
        mWorldMat.multiplyMatrices(mGroupMat, mLocalMat);
        marshalBasesInst.setMatrixAt(i, mWorldMat);

        mLocalMat.makeTranslation(-0.9, 4.18, 0);
        mWorldMat.multiplyMatrices(mGroupMat, mLocalMat);
        marshalRoofsInst.setMatrixAt(i, mWorldMat);

        for (const [px, pz] of [[-1.65, -0.75], [-1.65, 0.75], [-0.15, -0.75], [-0.15, 0.75]]) {
            mLocalMat.makeTranslation(px, 3.21, pz);
            mWorldMat.multiplyMatrices(mGroupMat, mLocalMat);
            marshalLegsInst.setMatrixAt(mLegIdx++, mWorldMat);
        }

        // Tubular orange safety guardrails around elevated marshal deck (front + rear + mid rail)
        for (const ry of [2.68, 3.16]) {
            mLocalMat.makeTranslation(-0.9, ry, 0.76);
            mWorldMat.multiplyMatrices(mGroupMat, mLocalMat);
            marshalRailsInst.setMatrixAt(mRailIdx++, mWorldMat);
            mLocalMat.makeTranslation(-0.9, ry, -0.76);
            mWorldMat.multiplyMatrices(mGroupMat, mLocalMat);
            marshalRailsInst.setMatrixAt(mRailIdx++, mWorldMat);
        }
        // Trackside fire extinguisher mounted on deck corner
        mLocalMat.makeTranslation(-1.50, 2.48, 0.56);
        mWorldMat.multiplyMatrices(mGroupMat, mLocalMat);
        marshalExtingInst.setMatrixAt(i, mWorldMat);
        void mRotMat;

        mLocalMat.makeTranslation(0.0, 2.75, 0.0);
        mWorldMat.multiplyMatrices(mGroupMat, mLocalMat);
        marshalLedsInst.setMatrixAt(i, mWorldMat);

        // Marshal_Trackside shoe soles stand flush on booth deck top y=2.20 facing +Z toward track
        mLocalMat.makeTranslation(-0.85, 2.20, 0.28);
        mWorldMat.multiplyMatrices(mGroupMat, mLocalMat);
        marshalBodiesInst.setMatrixAt(i, mWorldMat);
        marshalBodiesInst.setColorAt(i, marshalHiVisColor);

        const armPivot = new THREE.Group();
        armPivot.position.set(-1.18, 3.30, 0.62);
        const staff = new THREE.Mesh(marshalStaffGeo, boardPostMat);
        staff.position.set(0, 0.52, 0);
        const flagMesh = new THREE.Mesh(marshalFlagGeo, marshalFlagMat);
        flagMesh.position.set(0, 0.85, 0);
        armPivot.add(staff, flagMesh);

        mGroup.add(armPivot);
        envGroup.add(mGroup);
        marshals.push({ x: mx, z: mz, armPivot, phase: i * 1.7 });
    }
    marshalBodiesInst.instanceMatrix.needsUpdate = true;
    if (marshalBodiesInst.instanceColor) marshalBodiesInst.instanceColor.needsUpdate = true;
    marshalBodiesInst.computeBoundingBox();
    marshalBodiesInst.computeBoundingSphere();
    for (const inst of [marshalBasesInst, marshalRoofsInst, marshalLegsInst, marshalRailsInst, marshalExtingInst, marshalLedsInst, marshalBodiesInst]) {
        inst.instanceMatrix.needsUpdate = true;
        envGroup.add(inst);
    }

    // ------------------------------------------------------------------------
    // 9B. TRACKSIDE SPECTATOR MOUND FANS (TURN 1 & TURN 3), UMBRELLAS, TIFOSI FLAGS & GLB HOT-SWAP
    // ------------------------------------------------------------------------
    const moundZones = [
        { startIdx: 204, endIdx: 266, fanTarget: 52 },
        { startIdx: 454, endIdx: 522, fanTarget: 48 }
    ];
    const umbrellaPositions = [];
    const tifoFlagSpecs = [];
    const surfMoundScratch = {};
    let moundAdded = 0;

    for (let zi = 0; zi < moundZones.length; zi++) {
        const mzSpec = moundZones[zi];
        const span = mzSpec.endIdx - mzSpec.startIdx;
        let zonePlaced = 0;
        for (let step = 0; step < mzSpec.fanTarget * 3 && zonePlaced < mzSpec.fanTarget; step++) {
            const idxFrac = (step + 0.35) / (mzSpec.fanTarget * 1.45);
            const sampleIdx = mzSpec.startIdx + Math.floor((idxFrac % 1.0) * span);
            const s = TRACK_SAMPLES[sampleIdx % N];
            const outSign = s.curvature >= 0 ? -1 : 1;
            const row = step % 3;
            const seed = 7100 + zi * 500 + step * 17.9;
            const dOff = outSign * (CIRCUIT_CONSTANTS.BARRIER_OFFSET + 3.6 + row * 1.55 + seededRand(seed) * 0.85);
            const fx = s.position.x + s.binormal.x * dOff + (seededRand(seed + 1) - 0.5) * 1.2;
            const fz = s.position.z + s.binormal.z * dOff + (seededRand(seed + 2) - 0.5) * 1.2;

            const sf = queryTrackSurface(fx, fz, surfMoundScratch);
            if (Math.abs(sf.signedOffset) < CIRCUIT_CONSTANTS.BARRIER_OFFSET + 3.2 || sf.onPit) continue;
            if (fx > -48.0 && fx < 52.0 && fz > -195.0 && fz < 95.0) continue;

            let blocked = false;
            for (const mr of marshals) {
                if (Math.hypot(fx - mr.x, fz - mr.z) < 3.4) { blocked = true; break; }
            }
            if (!blocked) {
                for (let ci = 0; ci < STATIC_COLLIDERS.length; ci++) {
                    const b = STATIC_COLLIDERS[ci];
                    if (fx >= b.minX - 2.0 && fx <= b.maxX + 2.0 && fz >= b.minZ - 2.0 && fz <= b.maxZ + 2.0) {
                        blocked = true;
                        break;
                    }
                }
            }
            if (blocked) continue;

            const fy = getTerrainHeight(fx, fz);
            const rec = {
                x: fx,
                y: fy,
                z: fz,
                rotY: Math.atan2(s.position.x - fx, s.position.z - fz) + (seededRand(seed + 3) - 0.5) * 0.36,
                scale: 0.96 + seededRand(seed + 4) * 0.10,
                color: crowdFanPalette[(moundAdded + zi * 2) % crowdFanPalette.length]
            };
            if (seededRand(seed + 5) < 0.66) standingCheerPlacements.push(rec);
            else standingPhonePlacements.push(rec);

            moundFanClearanceZones.push({ x: fx, z: fz, r: 2.8 });
            if (row === 2 && zonePlaced % 10 === 2 && umbrellaPositions.length < 10) {
                umbrellaPositions.push({ x: fx + s.binormal.x * outSign * 0.65, y: fy, z: fz + s.binormal.z * outSign * 0.65 });
            }
            if (row >= 1 && zonePlaced % 7 === 4 && tifoFlagSpecs.length < 14) {
                tifoFlagSpecs.push({ x: fx + s.binormal.x * outSign * 0.4, y: fy, z: fz + s.binormal.z * outSign * 0.4, yaw: rec.rotY });
            }
            zonePlaced++;
            moundAdded++;
        }
    }

    // Colorful Spectator Umbrellas & Tall Tifosi Trackside Flags on Turn 1 & Turn 3 Mounds
    if (umbrellaPositions.length > 0) {
        const umbPoleInst = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.035, 0.04, 2.35, 6), standSteelMat, umbrellaPositions.length);
        const umbCanopyGeo = new THREE.ConeGeometry(1.42, 0.52, 8);
        const umbCanopyInst = new THREE.InstancedMesh(
            umbCanopyGeo,
            new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.65, side: THREE.DoubleSide }),
            umbrellaPositions.length
        );
        umbCanopyInst.castShadow = false;
        const umbPalette = [0xdc2626, 0xfacc15, 0x2563eb, 0xf8fafc, 0x16a34a];
        const umbCol = new THREE.Color();
        _dummyQuat.identity();
        _dummyScale.set(1, 1, 1);
        for (let ui = 0; ui < umbrellaPositions.length; ui++) {
            const u = umbrellaPositions[ui];
            _dummyPos.set(u.x, u.y + 1.15, u.z);
            _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
            umbPoleInst.setMatrixAt(ui, _dummyMat);

            _dummyPos.set(u.x, u.y + 2.32, u.z);
            _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
            umbCanopyInst.setMatrixAt(ui, _dummyMat);
            umbCol.setHex(umbPalette[ui % umbPalette.length]);
            umbCanopyInst.setColorAt(ui, umbCol);
        }
        umbPoleInst.instanceMatrix.needsUpdate = true;
        umbCanopyInst.instanceMatrix.needsUpdate = true;
        if (umbCanopyInst.instanceColor) umbCanopyInst.instanceColor.needsUpdate = true;
        envGroup.add(umbPoleInst, umbCanopyInst);
    }

    if (tifoFlagSpecs.length > 0) {
        const tifoPoleInst = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.03, 0.035, 3.6, 6), standSteelMat, tifoFlagSpecs.length);
        const tifoColors = [0xdc2626, 0x16a34a, 0xf8fafc, 0xfacc15];
        _dummyQuat.identity();
        _dummyScale.set(1, 1, 1);
        for (let ti = 0; ti < tifoFlagSpecs.length; ti++) {
            const tf = tifoFlagSpecs[ti];
            _dummyPos.set(tf.x, tf.y + 1.78, tf.z);
            _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
            tifoPoleInst.setMatrixAt(ti, _dummyMat);

            grandstandFlags.push({
                x: tf.x,
                y: tf.y + 3.05,
                z: tf.z,
                w: 1.45,
                h: 0.92,
                color: tifoColors[ti % tifoColors.length],
                phase: ti * 0.95 + 1.4,
                baseYaw: tf.yaw
            });
        }
        tifoPoleInst.instanceMatrix.needsUpdate = true;
        envGroup.add(tifoPoleInst);
    }

    // Single InstancedMesh for all 38 waving flags with TRUE GPU traveling cloth wave shader!
    const unitFlagGeo = new THREE.PlaneGeometry(1.0, 1.0, 10, 2);
    unitFlagGeo.translate(0.5, 0, 0);
    const wavingFlagsMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        side: THREE.DoubleSide,
        roughness: 0.62
    });
    if (typeof hooks.applyClothWaveShader === 'function') {
        hooks.applyClothWaveShader(wavingFlagsMat, { waveAmp: 0.14, waveFreq: 9.0, speedMul: 1.05 });
    }
    const wavingFlagsInst = new THREE.InstancedMesh(unitFlagGeo, wavingFlagsMat, Math.max(1, grandstandFlags.length));
    wavingFlagsInst.name = 'wavingFlagsInst';
    wavingFlagsInst.frustumCulled = false;
    {
        const fCol = new THREE.Color();
        const fEuler = new THREE.Euler();
        for (let f = 0; f < grandstandFlags.length; f++) {
            const fl = grandstandFlags[f];
            fEuler.set(0, fl.baseYaw || 0, 0);
            _dummyQuat.setFromEuler(fEuler);
            _dummyPos.set(fl.x, fl.y, fl.z);
            _dummyScale.set(fl.w, fl.h, 1.0);
            _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
            wavingFlagsInst.setMatrixAt(f, _dummyMat);
            fCol.setHex(fl.color);
            wavingFlagsInst.setColorAt(f, fCol);
        }
        wavingFlagsInst.instanceMatrix.needsUpdate = true;
        if (wavingFlagsInst.instanceColor) wavingFlagsInst.instanceColor.needsUpdate = true;
    }
    envGroup.add(wavingFlagsInst);

    // Build Final Shared Spectator Persona InstancedMeshes (Zero Per-Frame CPU Matrix Loops!)
    const scalableCrowdMeshes = [];
    function buildSpectatorPersonaMesh(name, geo, mat, placements) {
        const inst = new THREE.InstancedMesh(geo, mat, Math.max(1, placements.length));
        inst.name = name;
        inst.castShadow = false;
        inst.receiveShadow = true;
        inst.frustumCulled = true;
        const pEuler = new THREE.Euler();
        for (let i = 0; i < placements.length; i++) {
            const rec = placements[i];
            pEuler.set(0, rec.rotY, 0);
            _dummyQuat.setFromEuler(pEuler);
            _dummyScale.set(rec.scale, rec.scale, rec.scale);
            _dummyPos.set(rec.x, rec.y, rec.z);
            _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
            inst.setMatrixAt(i, _dummyMat);
            inst.setColorAt(i, rec.color);
        }
        if (placements.length === 0) {
            _dummyMat.makeScale(0, 0, 0);
            inst.setMatrixAt(0, _dummyMat);
        } else {
            scalableCrowdMeshes.push({ inst, maxCount: placements.length });
        }
        inst.instanceMatrix.needsUpdate = true;
        if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
        inst.computeBoundingBox();
        inst.computeBoundingSphere();
        return inst;
    }

    const crowdGroup = new THREE.Group();
    crowdGroup.name = 'grandstandSpectators';
    const crowdSeatedWatchInst = buildSpectatorPersonaMesh('Spectator_Seated_Watch', personaFallbacks.Spectator_Seated_Watch, crowdMatSeated, seatedWatchPlacements);
    const crowdSeatedCheerInst = buildSpectatorPersonaMesh('Spectator_Seated_Cheer', personaFallbacks.Spectator_Seated_Cheer, crowdMatSeated, seatedCheerPlacements);
    const crowdStandingCheerInst = buildSpectatorPersonaMesh('Spectator_Standing_Cheer', personaFallbacks.Spectator_Standing_Cheer, crowdMatStanding, standingCheerPlacements);
    const crowdStandingPhoneInst = buildSpectatorPersonaMesh('Spectator_Standing_Phone', personaFallbacks.Spectator_Standing_Phone, crowdMatStanding, standingPhonePlacements);
    crowdGroup.add(crowdSeatedWatchInst, crowdSeatedCheerInst, crowdStandingCheerInst, crowdStandingPhoneInst);
    envGroup.add(crowdGroup);

    const spectatorCount = seatedWatchPlacements.length
        + seatedCheerPlacements.length
        + standingCheerPlacements.length
        + standingPhonePlacements.length;

    const personaInstRegistry = [
        ['Spectator_Seated_Watch', crowdSeatedWatchInst],
        ['Spectator_Seated_Cheer', crowdSeatedCheerInst],
        ['Spectator_Standing_Cheer', crowdStandingCheerInst],
        ['Spectator_Standing_Phone', crowdStandingPhoneInst],
        ['Marshal_Trackside', marshalBodiesInst],
        ['Pit_Mechanic', crewBodyInst]
    ];

    // Async browser-only hot-swap of `./assets/models/crowd_personas.glb` geometries + Crowd_Atlas_Diff semantic RGBA atlas
    if (isBrowserDomAvailable()) {
        try {
            const gltfLoader = createSharedGLTFLoader();
            gltfLoader.load(
                './assets/models/crowd_personas.glb',
                (gltf) => {
                    if (!gltf || !gltf.scene) return;
                    gltf.scene.updateMatrixWorld(true);
                    let sharedAtlasTex = null;
                    const personaMeshMap = new Map();
                    gltf.scene.traverse((obj) => {
                        if (!obj.isMesh || !obj.geometry) return;
                        if (!sharedAtlasTex && obj.material && obj.material.map) {
                            sharedAtlasTex = obj.material.map;
                        }
                        if (obj.name) personaMeshMap.set(obj.name, obj);
                    });
                    if (sharedAtlasTex) {
                        sharedAtlasTex.colorSpace = THREE.SRGBColorSpace;
                        for (const mat of [crowdMatSeated, crowdMatStanding, crowdMatWorkers]) {
                            mat.map = sharedAtlasTex;
                            mat.needsUpdate = true;
                        }
                    }
                    const ident = new THREE.Matrix4();
                    for (const [personaName, instMesh] of personaInstRegistry) {
                        const srcMesh = personaMeshMap.get(personaName);
                        if (!srcMesh || !instMesh) continue;
                        let targetGeo = srcMesh.geometry;
                        const mw = srcMesh.matrixWorld;
                        let maxDiff = 0;
                        for (let k = 0; k < 16; k++) {
                            const d = Math.abs(mw.elements[k] - ident.elements[k]);
                            if (d > maxDiff) maxDiff = d;
                        }
                        if (maxDiff > 1e-4) {
                            targetGeo = targetGeo.clone();
                            targetGeo.applyMatrix4(mw);
                            targetGeo.computeVertexNormals();
                        }
                        targetGeo.computeBoundingBox();
                        targetGeo.computeBoundingSphere();
                        instMesh.geometry = targetGeo;
                        instMesh.computeBoundingBox();
                        instMesh.computeBoundingSphere();
                    }
                },
                undefined,
                () => {
                }
            );
        } catch (_err) {
            // Retain articulated procedural fallback personas seamlessly
        }
    }

    let yellowFlagTimer = 0.0;
    bus.on(SIM_EVENTS.COLLISION, (payload) => {
        if (!payload || payload.impulse > 1.5) {
            yellowFlagTimer = 5.0;
        }
    });

    // ------------------------------------------------------------------------
    // 9. ANIMATED BROADCAST HELICOPTER / CAMERA DRONE
    // ------------------------------------------------------------------------
    const heliGroup = new THREE.Group();
    heliGroup.name = 'broadcastHelicopter';
    const heliBodyMat = new THREE.MeshStandardMaterial({ color: 0x181b22, metalness: 0.65, roughness: 0.28 });
    const heliAccentMat = new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.32, metalness: 0.35 });
    const heliGlassMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.1, metalness: 0.85 });

    const fuselage = new THREE.Mesh(new THREE.CapsuleGeometry(0.95, 2.5, 6, 12), heliBodyMat);
    fuselage.rotation.x = Math.PI / 2;
    const canopyGlass = new THREE.Mesh(new THREE.SphereGeometry(0.92, 12, 8), heliGlassMat);
    canopyGlass.position.set(0, 0.15, -1.05);
    canopyGlass.scale.set(0.95, 0.85, 1.15);
    const tailBoom = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.24, 4.4, 8), heliAccentMat);
    tailBoom.rotation.x = Math.PI / 2;
    tailBoom.position.set(0, 0.25, 3.1);
    const camPod = new THREE.Mesh(new THREE.SphereGeometry(0.32, 10, 8), heliBodyMat);
    camPod.position.set(0, -0.95, -1.4);

    const mainRotorGroup = new THREE.Group();
    mainRotorGroup.position.set(0, 1.25, 0);
    const bladeGeo = new THREE.BoxGeometry(7.2, 0.04, 0.26);
    const blade1 = new THREE.Mesh(bladeGeo, heliBodyMat);
    const blade2 = new THREE.Mesh(bladeGeo, heliBodyMat);
    blade2.rotation.y = Math.PI / 2;
    mainRotorGroup.add(blade1, blade2);

    const tailRotorGroup = new THREE.Group();
    tailRotorGroup.position.set(0.24, 0.35, 5.1);
    const tailBlade = new THREE.Mesh(new THREE.BoxGeometry(0.03, 1.3, 0.14), heliAccentMat);
    tailRotorGroup.add(tailBlade);

    const heliSpotConeMat = new THREE.ShaderMaterial({
        uniforms: {
            uOpacity: { value: 0.0 }
        },
        vertexShader: `
            varying vec2 vBeamUv;
            varying vec3 vBeamViewN;
            varying vec3 vBeamViewDir;
            void main() {
                vBeamUv = uv;
                vBeamViewN = normalize(normalMatrix * normal);
                vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
                vBeamViewDir = normalize(-mvPos.xyz);
                gl_Position = projectionMatrix * mvPos;
            }
        `,
        fragmentShader: `
            uniform float uOpacity;
            varying vec2 vBeamUv;
            varying vec3 vBeamViewN;
            varying vec3 vBeamViewDir;
            void main() {
                float fresnelCore = pow(abs(dot(normalize(vBeamViewN), normalize(vBeamViewDir))), 2.6);
                float bottomFade = smoothstep(0.0, 0.42, vBeamUv.y);
                float tipFade = smoothstep(1.0, 0.78, vBeamUv.y);
                float alpha = uOpacity * fresnelCore * bottomFade * tipFade;
                if (alpha <= 0.001) discard;
                vec3 color = vec3(0.75, 0.88, 1.0) * alpha;
                gl_FragColor = vec4(color, alpha);
            }
        `,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        fog: false,
        side: THREE.FrontSide
    });
    const heliSpotCone = new THREE.Mesh(new THREE.ConeGeometry(8.5, 38.0, 24, 1, true), heliSpotConeMat);
    heliSpotCone.name = 'heliSpotCone';
    heliSpotCone.position.set(0, -19.8, -1.4);
    heliSpotCone.visible = false;

    const heliBeaconMat = new THREE.MeshBasicMaterial({ color: 0xff2b2b, toneMapped: false });
    const heliBeacon = new THREE.Mesh(new THREE.SphereGeometry(0.18, 6, 6), heliBeaconMat);
    heliBeacon.name = 'heliNavBeacon';
    heliBeacon.position.set(0, 0.85, 5.15);
    const heliNavRed = new THREE.Mesh(new THREE.SphereGeometry(0.11, 6, 6), new THREE.MeshBasicMaterial({ color: 0xef4444, toneMapped: false }));
    heliNavRed.position.set(-1.05, -0.05, -0.2);
    const heliNavGreen = new THREE.Mesh(new THREE.SphereGeometry(0.11, 6, 6), new THREE.MeshBasicMaterial({ color: 0x22c55e, toneMapped: false }));
    heliNavGreen.position.set(1.05, -0.05, -0.2);

    heliGroup.add(fuselage, canopyGlass, tailBoom, camPod, mainRotorGroup, tailRotorGroup, heliSpotCone, heliBeacon, heliNavRed, heliNavGreen);
    envGroup.add(heliGroup);

    // High-Altitude APEX Blimp & Soaring Bird Flock
    const apexBlimp = new THREE.Group();
    apexBlimp.name = 'apexBlimp';
    const blimpHull = new THREE.Mesh(
        new THREE.SphereGeometry(5.5, 20, 14),
        new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.45, metalness: 0.15 })
    );
    blimpHull.scale.set(0.95, 0.95, 2.4);
    const blimpGondolaMat = new THREE.MeshStandardMaterial({ color: 0x181c24, emissive: 0xffd194, emissiveIntensity: 0.0, roughness: 0.4 });
    const blimpGondola = new THREE.Mesh(
        new THREE.BoxGeometry(1.8, 1.4, 5.2),
        blimpGondolaMat
    );
    blimpGondola.position.set(0, -5.6, 0);
    const blimpBand = new THREE.Mesh(
        new THREE.BoxGeometry(10.8, 2.4, 11.5),
        new THREE.MeshStandardMaterial({ color: 0xb91c1c, emissive: 0x7f1d1d, emissiveIntensity: 0.4, roughness: 0.35 })
    );
    const finH = new THREE.Mesh(new THREE.BoxGeometry(8.5, 0.14, 3.6), new THREE.MeshStandardMaterial({ color: 0xb91c1c, roughness: 0.45 }));
    finH.position.set(0, 0, 10.6);
    const finV = new THREE.Mesh(new THREE.BoxGeometry(0.14, 8.5, 3.6), new THREE.MeshStandardMaterial({ color: 0xb91c1c, roughness: 0.45 }));
    finV.position.set(0, 0, 10.6);
    const blimpBeaconMat = new THREE.MeshBasicMaterial({ color: 0xff3b30, toneMapped: false });
    const blimpBeacon = new THREE.Mesh(new THREE.SphereGeometry(0.55, 8, 8), blimpBeaconMat);
    blimpBeacon.name = 'blimpBeacon';
    blimpBeacon.position.set(0, 5.5, 0);
    apexBlimp.add(blimpHull, blimpGondola, blimpBand, finH, finV, blimpBeacon);
    envGroup.add(apexBlimp);

    const BIRD_COUNT = 28;
    const birdGeo = new THREE.BufferGeometry();
    birdGeo.setAttribute('position', new THREE.Float32BufferAttribute([
        -0.85, 0.08, 0.18,
         0.0,  0.0, -0.35,
         0.0,  0.0,  0.22,
         0.85, 0.08, 0.18,
         0.0,  0.0, -0.35,
         0.0,  0.0,  0.22
    ], 3));
    birdGeo.computeVertexNormals();
    const birdFlockInst = new THREE.InstancedMesh(
        birdGeo,
        new THREE.MeshBasicMaterial({ color: 0x1e293b, side: THREE.DoubleSide }),
        BIRD_COUNT
    );
    birdFlockInst.name = 'soaringBirdFlock';
    birdFlockInst.frustumCulled = false;
    envGroup.add(birdFlockInst);

    // ------------------------------------------------------------------------
    // 10. AUTHENTIC 4-SPECIES 8-SECTOR FRUSTUM-CULLED 3D VOLUMETRIC FOREST
    //     (100% opaque seamless Cycles leaf/needle beds on bumpy 3D sub-crowns
    //      + curved 3D protruding sprigs — ZERO 2D crossed X cards!)
    // ------------------------------------------------------------------------
    const barkDiff = loadTextureSafe(texLoader, GENERATED_TEXTURES.bark.diff, { srgb: true, wrapRepeat: true, anisotropy: maxAniso });
    const barkNor = loadTextureSafe(texLoader, GENERATED_TEXTURES.bark.nor, { wrapRepeat: true, anisotropy: maxAniso });
    const barkRough = loadTextureSafe(texLoader, 'lib/textures/generated/bark_rough.png', { wrapRepeat: true, anisotropy: maxAniso });

    const pineBedDiff = loadFoliageClusterTexture(texLoader, 'lib/textures/generated/pine_bed_diff.png', maxAniso, 'pine', { wrapRepeat: true });
    const pineBedNor = loadTextureSafe(texLoader, 'lib/textures/generated/pine_bed_nor.png', { wrapRepeat: true, anisotropy: maxAniso });
    const pineBedRough = loadTextureSafe(texLoader, 'lib/textures/generated/pine_bed_rough.png', { wrapRepeat: true, anisotropy: maxAniso });

    const oakBedDiff = loadFoliageClusterTexture(texLoader, 'lib/textures/generated/oak_bed_diff.png', maxAniso, 'oak', { wrapRepeat: true });
    const oakBedNor = loadTextureSafe(texLoader, 'lib/textures/generated/oak_bed_nor.png', { wrapRepeat: true, anisotropy: maxAniso });
    const oakBedRough = loadTextureSafe(texLoader, 'lib/textures/generated/oak_bed_rough.png', { wrapRepeat: true, anisotropy: maxAniso });

    const cypressBedDiff = loadFoliageClusterTexture(texLoader, 'lib/textures/generated/cypress_bed_diff.png', maxAniso, 'cypress', { wrapRepeat: true });
    const cypressBedNor = loadTextureSafe(texLoader, 'lib/textures/generated/cypress_bed_nor.png', { wrapRepeat: true, anisotropy: maxAniso });
    const cypressBedRough = loadTextureSafe(texLoader, 'lib/textures/generated/cypress_bed_rough.png', { wrapRepeat: true, anisotropy: maxAniso });

    const trunkMat = new THREE.MeshStandardMaterial({
        map: barkDiff,
        normalMap: barkNor,
        normalScale: new THREE.Vector2(1.25, 1.25),
        roughnessMap: barkRough,
        roughness: 1.0,
        metalness: 0.0
    });

    const foliageWindUniform = { value: 0.0 };
    function bindFoliageWind(mat) {
        if (typeof hooks.applyFoliageWind === 'function') {
            hooks.applyFoliageWind(mat, { roundedNormals: false, mipCoverageBoost: false });
        } else {
            mat.onBeforeCompile = (shader) => {
                shader.uniforms.uWindTime = foliageWindUniform;
                shader.vertexShader = shader.vertexShader
                    .replace('#include <common>', '#include <common>\nuniform float uWindTime;')
                    .replace(
                        '#include <begin_vertex>',
                        `#include <begin_vertex>
                        float windHeight = max(0.0, position.y - 0.5);
                        vec3 worldInstPos = vec3(0.0);
                        #ifdef USE_INSTANCING
                            worldInstPos = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
                        #endif
                        float sway = sin(uWindTime * 1.9 + worldInstPos.x * 0.17 + worldInstPos.z * 0.13 + position.x) * 0.075 * windHeight;
                        transformed.x += sway;
                        transformed.z += sway * 0.6;`
                    );
            };
        }
        return mat;
    }

    // Matte natural foliage PBR (low envMapIntensity kills plastic HDRI sky glare on 3D crowns!)
    const leafMatOpts = { alphaTest: 0.0, transparent: false, side: THREE.DoubleSide, vertexColors: true, roughness: 0.94, metalness: 0.0, envMapIntensity: 0.14 };
    const pineLeafMat = bindFoliageWind(new THREE.MeshStandardMaterial({ map: pineBedDiff, normalMap: pineBedNor, normalScale: new THREE.Vector2(1.55, 1.55), ...leafMatOpts }));
    const oakLeafMat = bindFoliageWind(new THREE.MeshStandardMaterial({ map: oakBedDiff, normalMap: oakBedNor, normalScale: new THREE.Vector2(1.55, 1.55), ...leafMatOpts }));
    const cypressLeafMat = bindFoliageWind(new THREE.MeshStandardMaterial({ map: cypressBedDiff, normalMap: cypressBedNor, normalScale: new THREE.Vector2(1.50, 1.50), ...leafMatOpts }));
    const shrubLeafMat = bindFoliageWind(new THREE.MeshStandardMaterial({ map: oakBedDiff, normalMap: oakBedNor, normalScale: new THREE.Vector2(1.40, 1.40), color: 0xbfd0a8, ...leafMatOpts }));

    const treePlacements = [];
    const cypressPlacements = [];
    const pinePlacements = [];
    const oakPlacements = [];
    const shrubPlacements = [];
    const surfTreeScratch = {};

    // Overpass anchor coords at TRACK_SAMPLES[680] to exclude trees right under footbridge towers
    const bridgeSampleRef = TRACK_SAMPLES[680];
    const bridgeLPos = {
        x: bridgeSampleRef.position.x - bridgeSampleRef.binormal.x * (CIRCUIT_CONSTANTS.BARRIER_OFFSET + 2.2),
        z: bridgeSampleRef.position.z - bridgeSampleRef.binormal.z * (CIRCUIT_CONSTANTS.BARRIER_OFFSET + 2.2)
    };
    const bridgeRPos = {
        x: bridgeSampleRef.position.x + bridgeSampleRef.binormal.x * (CIRCUIT_CONSTANTS.BARRIER_OFFSET + 2.2),
        z: bridgeSampleRef.position.z + bridgeSampleRef.binormal.z * (CIRCUIT_CONSTANTS.BARRIER_OFFSET + 2.2)
    };

    function canPlaceTreeAt(tx, tz) {
        const surf = queryTrackSurface(tx, tz, surfTreeScratch);
        // Strictly outside road + barriers (> 13.8m from road centerline!)
        if (Math.abs(surf.signedOffset) <= CIRCUIT_CONSTANTS.BARRIER_OFFSET + 2.6) return false;
        if (surf.onPit) return false;
        // Keep Pit Corridor, Pit Apron, Grandstand, Garages, Paddock Trailers & Scoring Tower clear
        if (tx > -48.0 && tx < 52.0 && tz > -195.0 && tz < 95.0) return false;
        // Clear Overpass bridge towers
        if (Math.hypot(tx - bridgeLPos.x, tz - bridgeLPos.z) < 6.0) return false;
        if (Math.hypot(tx - bridgeRPos.x, tz - bridgeRPos.z) < 6.0) return false;
        // Clear Trackside Spectator Mounds on Turn 1 & Turn 3
        for (let mi = 0; mi < moundFanClearanceZones.length; mi++) {
            const mz = moundFanClearanceZones[mi];
            const dx = tx - mz.x;
            const dz = tz - mz.z;
            if (dx * dx + dz * dz < mz.r * mz.r) return false;
        }
        for (let i = 0; i < STATIC_COLLIDERS.length; i++) {
            const b = STATIC_COLLIDERS[i];
            if (tx >= b.minX - 5.0 && tx <= b.maxX + 5.0 && tz >= b.minZ - 5.0 && tz <= b.maxZ + 5.0) {
                return false;
            }
        }
        return true;
    }

    function pushFoliageCandidate(tx, tz, archetype, scaleMin, scaleMax, seed) {
        if (!canPlaceTreeAt(tx, tz)) return false;
        if (archetype === 'shrub') {
            for (let t = Math.max(0, shrubPlacements.length - 48); t < shrubPlacements.length; t++) {
                const dx = shrubPlacements[t].x - tx;
                const dz = shrubPlacements[t].z - tz;
                if (dx * dx + dz * dz < 4.5) return false;
            }
        } else {
            for (let t = Math.max(0, treePlacements.length - 64); t < treePlacements.length; t++) {
                if (treePlacements[t].archetype === 'shrub') continue;
                const dx = treePlacements[t].x - tx;
                const dz = treePlacements[t].z - tz;
                if (dx * dx + dz * dz < 31.0) return false;
            }
        }
        const absOffset = Math.abs(surfTreeScratch.signedOffset);
        const theta = Math.atan2(tz + 70.0, tx - 95.0);
        const thetaNorm = (theta < 0 ? theta + Math.PI * 2.0 : theta) / (Math.PI * 2.0);
        const sector = Math.min(3, Math.floor(thetaNorm * 4.0));
        const ty = getTerrainHeight(tx, tz);
        const sc = scaleMin + seededRand(seed + 3) * (scaleMax - scaleMin);
        const rec = {
            x: tx,
            y: ty,
            z: tz,
            scale: sc,
            rotY: seededRand(seed + 4) * Math.PI * 2,
            tiltX: (seededRand(seed + 6) - 0.5) * 0.06,
            tiltZ: (seededRand(seed + 7) - 0.5) * 0.06,
            archetype,
            tier: absOffset < 42.0 ? 'hero' : 'outer',
            sector
        };
        treePlacements.push(rec);
        if (archetype === 'cypress') cypressPlacements.push(rec);
        else if (archetype === 'pine') pinePlacements.push(rec);
        else if (archetype === 'oak') oakPlacements.push(rec);
        else shrubPlacements.push(rec);
        return true;
    }

    // 1. Dense multi-tier perimeter forests along outer & inner track belts (Hero < 34m & Outer >= 34m)
    for (let i = 0; i < N; i += 6) {
        const s = TRACK_SAMPLES[i];
        for (const sideSign of [-1, 1]) {
            for (let belt = 0; belt < 3; belt++) {
                const seed = i * 41 + (sideSign > 0 ? 17 : 5) + belt * 97;
                const rRoll = seededRand(seed);
                let archetype = 'pine';
                if (belt === 0 && rRoll < 0.28) archetype = 'shrub';
                else if (rRoll < 0.52) archetype = 'oak';
                else if (rRoll < 0.80) archetype = 'pine';
                else archetype = 'cypress';

                const baseDist = CIRCUIT_CONSTANTS.BARRIER_OFFSET + (belt === 0 ? 4.4 : belt === 1 ? 18.0 : 40.0);
                const dist = baseDist + seededRand(seed + 5) * (belt === 0 ? 11.5 : belt === 1 ? 22.0 : 48.0);
                const tx = s.position.x + s.binormal.x * sideSign * dist + (seededRand(seed + 1) - 0.5) * 7.5;
                const tz = s.position.z + s.binormal.z * sideSign * dist + (seededRand(seed + 2) - 0.5) * 7.5;
                pushFoliageCandidate(tx, tz, archetype, 0.88, 1.42, seed);
            }
        }
    }

    // 2. Central valley midfield forest & outer foothill slopes
    for (let k = 0; k < 440; k++) {
        const seed = 9000 + k * 31;
        const isValley = k < 170;
        let tx, tz;
        if (isValley) {
            tx = 58.0 + seededRand(seed) * 145.0;
            tz = -245.0 + seededRand(seed + 1) * 355.0;
        } else {
            const ang = seededRand(seed) * Math.PI * 2.0;
            const rad = 260.0 + seededRand(seed + 1) * 185.0;
            tx = 95.0 + Math.cos(ang) * rad;
            tz = -70.0 + Math.sin(ang) * rad;
        }
        const kindRoll = seededRand(seed + 2);
        const archetype = kindRoll < 0.24 ? 'cypress'
            : (kindRoll < 0.54 ? 'pine' : (kindRoll < 0.82 ? 'oak' : 'shrub'));
        pushFoliageCandidate(tx, tz, archetype, 0.90, 1.46, seed);
    }

    // 3. Undergrowth embankment & tree-base shrub clusters grounding the forest floor
    const baseCanopyTrees = [...pinePlacements, ...oakPlacements];
    for (let pi = 0; pi < baseCanopyTrees.length; pi += 4) {
        const pRec = baseCanopyTrees[pi];
        const uSeed = 21000 + pi * 17;
        const uAng = seededRand(uSeed) * Math.PI * 2.0;
        const uRad = 1.65 + seededRand(uSeed + 1) * 1.35;
        pushFoliageCandidate(
            pRec.x + Math.cos(uAng) * uRad,
            pRec.z + Math.sin(uAng) * uRad,
            'shrub',
            0.78,
            1.28,
            uSeed
        );
    }

    // Generate 2-tier LOD recursive EZ-Tree geometries per species (alternating seeds across sectors for organic variety)
    const speciesConfigs = [
        {
            key: 'pine',
            preset: 'stonePine',
            placements: pinePlacements,
            leafMat: pineLeafMat,
            heroSeeds: [1103, 2207],
            outerSeed: 3301,
            castHeroShadow: true,
            ySink: 0.12,
            tintFn: (i, col) => {
                const sh = 0.64 + seededRand(i * 3.7) * 0.22;
                const hj = (seededRand(i * 8.3) - 0.5) * 0.10;
                col.setRGB((0.86 + hj) * sh, (0.96 + hj * 0.3) * sh, (0.76 - hj) * sh);
            }
        },
        {
            key: 'oak',
            preset: 'monzaOak',
            placements: oakPlacements,
            leafMat: oakLeafMat,
            heroSeeds: [4111, 5227],
            outerSeed: 6301,
            castHeroShadow: true,
            ySink: 0.12,
            tintFn: (i, col) => {
                // Grounded European olive-emerald oak variation
                const t = seededRand(i * 4.9);
                const sh = 0.64 + seededRand(i * 9.3) * 0.22;
                col.setRGB((0.76 + t * 0.10) * sh, (0.82 + t * 0.08) * sh, (0.56 + t * 0.16) * sh);
            }
        },
        {
            key: 'cypress',
            preset: 'italianCypress',
            placements: cypressPlacements,
            leafMat: cypressLeafMat,
            heroSeeds: [7109, 8219],
            outerSeed: 9307,
            castHeroShadow: true,
            ySink: 0.10,
            tintFn: (i, col) => {
                const sh = 0.58 + seededRand(i * 4.3) * 0.22;
                const hj = (seededRand(i * 6.1) - 0.5) * 0.08;
                col.setRGB((0.76 + hj) * sh, 0.94 * sh, (0.76 - hj) * sh);
            }
        },
        {
            key: 'shrub',
            preset: 'roadsideShrub',
            placements: shrubPlacements,
            leafMat: shrubLeafMat,
            heroSeeds: [1409, 1409],
            outerSeed: 2417,
            castHeroShadow: false,
            ySink: 0.06,
            tintFn: (i, col) => {
                const sh = 0.62 + seededRand(i * 5.1) * 0.22;
                const hj = (seededRand(i * 7.9) - 0.5) * 0.10;
                col.setRGB((0.86 + hj) * sh, 0.96 * sh, (0.72 - hj) * sh);
            }
        }
    ];

    const FOREST_SECTOR_COUNT = 4;
    const scalableForestMeshes = [];
    const treeSectorGroups = [];
    for (let s = 0; s < FOREST_SECTOR_COUNT; s++) {
        const g = new THREE.Group();
        g.name = `forestSector_${s}`;
        treeSectorGroups.push(g);
        envGroup.add(g);
    }

    const cTint = new THREE.Color();
    const eulerTmp = new THREE.Euler();

    for (const sp of speciesConfigs) {
        const geoCache = {
            hero: [
                new EZTree(sp.preset, { seed: sp.heroSeeds[0] }).createGeometry('hero'),
                new EZTree(sp.preset, { seed: sp.heroSeeds[1] }).createGeometry('hero')
            ],
            outer: new EZTree(sp.preset, { seed: sp.outerSeed }).createGeometry('outer')
        };

        for (const tier of ['hero', 'outer']) {
            for (let s = 0; s < FOREST_SECTOR_COUNT; s++) {
                const bucket = [];
                for (let pi = 0; pi < sp.placements.length; pi++) {
                    const rec = sp.placements[pi];
                    if (rec.sector === s && rec.tier === tier) bucket.push(rec);
                }
                if (bucket.length === 0) continue;

                const geos = tier === 'hero' ? geoCache.hero[s % 2] : geoCache.outer;
                const isHeroShadow = (tier === 'hero' && sp.castHeroShadow);

                const trunkInst = new THREE.InstancedMesh(geos.branches, trunkMat, bucket.length);
                trunkInst.name = `${sp.key}Trunks_${tier}_s${s}`;
                trunkInst.castShadow = isHeroShadow;
                trunkInst.receiveShadow = isHeroShadow;
                trunkInst.frustumCulled = true;

                const leafInst = new THREE.InstancedMesh(geos.leaves, sp.leafMat, bucket.length);
                leafInst.name = `${sp.key}Leaves_${tier}_s${s}`;
                leafInst.castShadow = false;
                leafInst.receiveShadow = false;
                leafInst.frustumCulled = true;

                for (let i = 0; i < bucket.length; i++) {
                    const tr = bucket[i];
                    eulerTmp.set(tr.tiltX, tr.rotY, tr.tiltZ, 'YXZ');
                    _dummyQuat.setFromEuler(eulerTmp);
                    _dummyPos.set(tr.x, tr.y - sp.ySink, tr.z);
                    _dummyScale.set(tr.scale, tr.scale * (sp.key === 'cypress' ? 1.06 : 1.0), tr.scale);
                    _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
                    trunkInst.setMatrixAt(i, _dummyMat);
                    leafInst.setMatrixAt(i, _dummyMat);

                    sp.tintFn(s * 211 + i, cTint);
                    leafInst.setColorAt(i, cTint);
                }
                trunkInst.instanceMatrix.needsUpdate = true;
                trunkInst.computeBoundingBox();
                trunkInst.computeBoundingSphere();

                leafInst.instanceMatrix.needsUpdate = true;
                if (leafInst.instanceColor) leafInst.instanceColor.needsUpdate = true;
                leafInst.computeBoundingBox();
                leafInst.computeBoundingSphere();

                treeSectorGroups[s].add(trunkInst, leafInst);
                scalableForestMeshes.push({ inst: trunkInst, maxCount: bucket.length, tier, isHeroShadow });
                scalableForestMeshes.push({ inst: leafInst, maxCount: bucket.length, tier, isHeroShadow: false });
            }
        }
    }

    // Tree-Base Soft Contact AO Discs grounding hero trees cleanly into meadow grass
    {
        const aoDiscTex = createContactAoDiscTexture();
        const aoDiscGeo = new THREE.PlaneGeometry(5.8, 5.8);
        aoDiscGeo.rotateX(-Math.PI / 2);
        const aoDiscMat = new THREE.MeshBasicMaterial({
            map: aoDiscTex,
            transparent: true,
            opacity: 0.58,
            depthWrite: false,
            polygonOffset: true,
            polygonOffsetFactor: -1
        });
        const heroTreeList = [];
        for (let i = 0; i < treePlacements.length; i++) {
            const tr = treePlacements[i];
            if (tr.tier === 'hero') heroTreeList.push(tr);
        }
        if (heroTreeList.length > 0) {
            const aoInst = new THREE.InstancedMesh(aoDiscGeo, aoDiscMat, heroTreeList.length);
            aoInst.name = 'treeContactAoDiscs';
            const dm = new THREE.Matrix4(); const dp = new THREE.Vector3(); const dq = new THREE.Quaternion(); const ds = new THREE.Vector3();
            for (let i = 0; i < heroTreeList.length; i++) {
                const tr = heroTreeList[i];
                dp.set(tr.x, tr.y + 0.035, tr.z);
                const rScale = clamp(tr.scale * 0.92, 0.55, 1.5);
                ds.set(rScale, 1.0, rScale);
                dm.compose(dp, dq, ds);
                aoInst.setMatrixAt(i, dm);
            }
            aoInst.instanceMatrix.needsUpdate = true;
            envGroup.add(aoInst);
        }
    }

    // Night Stadium Camera Flashes (twinkling photographer pops in grandstand tiers strictly at Night)
    const FLASH_COUNT = 84;
    const flashPosArr = new Float32Array(FLASH_COUNT * 3);
    const flashPhases = new Float32Array(FLASH_COUNT);
    const flashActiveArr = new Float32Array(FLASH_COUNT * 3);
    for (let i = 0; i < FLASH_COUNT; i++) {
        const tier = i % 7;
        flashPosArr[i * 3] = -21.0 - tier * 1.92 + (seededRand(i * 3.7) - 0.5) * 0.8;
        flashPosArr[i * 3 + 1] = tier * 0.75 + 1.55 + seededRand(i * 5.9) * 0.45;
        flashPosArr[i * 3 + 2] = -98.0 + seededRand(i * 11.3) * 76.0;
        flashPhases[i] = seededRand(i * 19.7) * 60.0;
        flashActiveArr[i * 3] = 0;
        flashActiveArr[i * 3 + 1] = -80;
        flashActiveArr[i * 3 + 2] = 0;
    }
    const flashGeo = new THREE.BufferGeometry();
    flashGeo.setAttribute('position', new THREE.BufferAttribute(flashActiveArr, 3));
    const flashMat = new THREE.PointsMaterial({
        size: 1.5,
        map: createCameraFlashTexture(),
        color: 0xeef6ff,
        transparent: true,
        opacity: 0.92,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        sizeAttenuation: true
    });
    const nightCameraFlashes = new THREE.Points(flashGeo, flashMat);
    nightCameraFlashes.name = 'nightCameraFlashes';
    nightCameraFlashes.frustumCulled = false;
    nightCameraFlashes.visible = false;
    envGroup.add(nightCameraFlashes);

    // (Wave 20: Removed flat 2D valleyMistGroup billboard planes — atmospheric
    //  depth now comes strictly from exponential fog & Rayleigh-Mie mountain scattering.)

    // ------------------------------------------------------------------------
    // 11. POOLED GPU PARTICLE SYSTEMS, GPU SLANTED RAIN & PUDDLE SPLASH RINGS
    // ------------------------------------------------------------------------
    const SMOKE_COUNT = 260;
    const SPARK_COUNT = 160;
    const GRAVEL_COUNT = 140;
    const RAIN_COUNT = 1800;

    function createParticlePoolState(count) {
        return {
            count,
            cursor: 0,
            px: new Float32Array(count),
            py: new Float32Array(count),
            pz: new Float32Array(count),
            vx: new Float32Array(count),
            vy: new Float32Array(count),
            vz: new Float32Array(count),
            life: new Float32Array(count),
            maxLife: new Float32Array(count),
            size: new Float32Array(count),
            kind: new Float32Array(count),
            seed: new Float32Array(count)
        };
    }

    const smokeState = createParticlePoolState(SMOKE_COUNT);
    const smokeGeo = new THREE.PlaneGeometry(1.0, 1.0);
    const smokeLifeAttr = new THREE.InstancedBufferAttribute(new Float32Array(SMOKE_COUNT), 1);
    const smokeKindAttr = new THREE.InstancedBufferAttribute(new Float32Array(SMOKE_COUNT), 1);
    const smokeSeedAttr = new THREE.InstancedBufferAttribute(new Float32Array(SMOKE_COUNT), 1);
    smokeGeo.setAttribute('aLife', smokeLifeAttr);
    smokeGeo.setAttribute('aKind', smokeKindAttr);
    smokeGeo.setAttribute('aSeed', smokeSeedAttr);
    const smokeTex = createSmokeSpriteTexture();
    const smokeMat = (typeof hooks.createTireSmokeMaterial === 'function')
        ? hooks.createTireSmokeMaterial(smokeTex)
        : new THREE.MeshBasicMaterial({
            map: smokeTex,
            color: 0xe2e8f0,
            transparent: true,
            opacity: 0.45,
            depthWrite: false
        });
    const smokeInst = new THREE.InstancedMesh(smokeGeo, smokeMat, SMOKE_COUNT);
    smokeInst.name = 'smokeParticlePool';
    smokeInst.frustumCulled = false;
    smokeInst.visible = false;
    envGroup.add(smokeInst);

    const sparkState = createParticlePoolState(SPARK_COUNT);
    const sparkGeo = new THREE.BoxGeometry(0.035, 0.035, 0.34);
    const sparkMat = new THREE.MeshBasicMaterial({
        color: 0xff9f2e,
        transparent: true,
        opacity: 0.95,
        blending: THREE.AdditiveBlending,
        depthWrite: false
    });
    const sparkInst = new THREE.InstancedMesh(sparkGeo, sparkMat, SPARK_COUNT);
    sparkInst.name = 'sparkParticlePool';
    sparkInst.frustumCulled = false;
    sparkInst.visible = false;
    envGroup.add(sparkInst);

    const gravelState = createParticlePoolState(GRAVEL_COUNT);
    const gravelPartGeo = new THREE.DodecahedronGeometry(0.075, 0);
    const gravelPartMat = new THREE.MeshStandardMaterial({ color: 0x85755e, roughness: 0.95 });
    const gravelInst = new THREE.InstancedMesh(gravelPartGeo, gravelPartMat, GRAVEL_COUNT);
    gravelInst.name = 'gravelParticlePool';
    gravelInst.frustumCulled = false;
    gravelInst.visible = false;
    envGroup.add(gravelInst);

    // Initialize all pools hidden at scale 0
    _dummyScale.set(0, 0, 0);
    _dummyQuat.identity();
    _dummyPos.set(0, -50, 0);
    _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
    for (let i = 0; i < SMOKE_COUNT; i++) smokeInst.setMatrixAt(i, _dummyMat);
    for (let i = 0; i < SPARK_COUNT; i++) sparkInst.setMatrixAt(i, _dummyMat);
    for (let i = 0; i < GRAVEL_COUNT; i++) gravelInst.setMatrixAt(i, _dummyMat);

    // GPU-Wrapped Volumetric 3D Camera-Aligned Raindrops + Drifting Storm Curtains + Wet Road Water Splashes
    const MAX_RAIN_DROPS = 11000;
    const rainBoxW = 54.0;
    const rainBoxH = 24.0;
    const rainBoxD = 54.0;
    const baseDropQuad = new THREE.PlaneGeometry(1.0, 1.0);
    const rainGeo = new THREE.InstancedBufferGeometry();
    rainGeo.index = baseDropQuad.index;
    rainGeo.attributes.position = baseDropQuad.attributes.position;
    rainGeo.attributes.uv = baseDropQuad.attributes.uv;

    const rainSeedPos = new Float32Array(MAX_RAIN_DROPS * 3);
    const rainParams = new Float32Array(MAX_RAIN_DROPS * 4);
    for (let i = 0; i < MAX_RAIN_DROPS; i++) {
        const isHero = (i % 5 === 0);
        rainSeedPos[i * 3] = (seededRand(i * 3.1 + 0.7) - 0.5) * rainBoxW;
        rainSeedPos[i * 3 + 1] = seededRand(i * 5.7 + 1.3) * rainBoxH;
        rainSeedPos[i * 3 + 2] = (seededRand(i * 9.3 + 2.9) - 0.5) * rainBoxD;

        const spd = isHero ? (22.0 + seededRand(i * 11.7) * 7.5) : (16.5 + seededRand(i * 13.1) * 6.5);
        const len = isHero ? (0.48 + seededRand(i * 17.3) * 0.28) : (0.28 + seededRand(i * 19.7) * 0.24);
        const wid = isHero ? (0.0115 + seededRand(i * 23.1) * 0.0055) : (0.0062 + seededRand(i * 29.3) * 0.0040);
        const phs = seededRand(i * 31.7) * Math.PI * 2.0;
        rainParams[i * 4] = spd;
        rainParams[i * 4 + 1] = len;
        rainParams[i * 4 + 2] = wid;
        rainParams[i * 4 + 3] = phs;
    }
    rainGeo.setAttribute('aSeedPos', new THREE.InstancedBufferAttribute(rainSeedPos, 3));
    rainGeo.setAttribute('aDropParams', new THREE.InstancedBufferAttribute(rainParams, 4));
    let activeRainCount = 7200;
    rainGeo.instanceCount = activeRainCount;

    const rainMat = (typeof hooks.createGpuRainMaterial === 'function')
        ? hooks.createGpuRainMaterial({ boxW: rainBoxW, boxH: rainBoxH, boxD: rainBoxD })
        : new THREE.MeshBasicMaterial({ color: 0xcbd5e1, transparent: true, opacity: 0.32, depthWrite: false });
    const rainLines = new THREE.Mesh(rainGeo, rainMat);
    rainLines.name = 'volumetricRainDrops';
    rainLines.frustumCulled = false;
    rainLines.visible = false;
    rainLines.renderOrder = 6;
    envGroup.add(rainLines);

    // Drifting Volumetric Atmospheric Storm Rain Curtains (44 sweeping distant sheets!)
    const RAIN_CURTAIN_COUNT = 44;
    const curtainGeo = new THREE.InstancedBufferGeometry();
    curtainGeo.index = baseDropQuad.index;
    curtainGeo.attributes.position = baseDropQuad.attributes.position;
    curtainGeo.attributes.uv = baseDropQuad.attributes.uv;
    const curtainData = new Float32Array(RAIN_CURTAIN_COUNT * 4);
    for (let i = 0; i < RAIN_CURTAIN_COUNT; i++) {
        const ring = i < 20 ? 0 : 1;
        curtainData[i * 4] = (i / (ring === 0 ? 20 : 24)) * Math.PI * 2.0 + seededRand(i * 4.3) * 0.35;
        curtainData[i * 4 + 1] = ring === 0 ? (20.0 + seededRand(i * 7.1) * 14.0) : (40.0 + seededRand(i * 9.7) * 26.0);
        curtainData[i * 4 + 2] = 7.5 + seededRand(i * 11.3) * 5.0;
        curtainData[i * 4 + 3] = seededRand(i * 15.9) * Math.PI * 2.0;
    }
    curtainGeo.setAttribute('aSheetData', new THREE.InstancedBufferAttribute(curtainData, 4));
    curtainGeo.instanceCount = RAIN_CURTAIN_COUNT;
    const rainCurtainMat = (typeof hooks.createRainCurtainMaterial === 'function')
        ? hooks.createRainCurtainMaterial()
        : new THREE.MeshBasicMaterial({ color: 0x64748b, transparent: true, opacity: 0.08, depthWrite: false });
    const rainCurtainMesh = new THREE.Mesh(curtainGeo, rainCurtainMat);
    rainCurtainMesh.name = 'volumetricRainCurtains';
    rainCurtainMesh.frustumCulled = false;
    rainCurtainMesh.visible = false;
    rainCurtainMesh.renderOrder = 5;
    envGroup.add(rainCurtainMesh);

    // Real-Time 3D Rebounding Water-Crown Micro-Splashes on Wet Asphalt & Kerbs
    const ROAD_SPLASH_COUNT = 600;
    const roadSplashGeo = new THREE.InstancedBufferGeometry();
    roadSplashGeo.index = baseDropQuad.index;
    roadSplashGeo.attributes.position = baseDropQuad.attributes.position;
    roadSplashGeo.attributes.uv = baseDropQuad.attributes.uv;
    const roadSplashAnchors = new Float32Array(ROAD_SPLASH_COUNT * 3);
    const roadSplashNormals = new Float32Array(ROAD_SPLASH_COUNT * 3);
    const roadSplashMeta = new Float32Array(ROAD_SPLASH_COUNT * 4);
    const roadSplashOffsetsX = new Float32Array(ROAD_SPLASH_COUNT);
    const roadSplashOffsetsZ = new Float32Array(ROAD_SPLASH_COUNT);
    for (let i = 0; i < ROAD_SPLASH_COUNT; i++) {
        // Dense near car (2.4..18m), wider around track (18..30m)
        const ang = seededRand(i * 5.3 + 0.4) * Math.PI * 2.0;
        const rad = 2.4 + Math.pow(seededRand(i * 8.7 + 1.1), 0.72) * 28.0;
        roadSplashOffsetsX[i] = Math.cos(ang) * rad;
        roadSplashOffsetsZ[i] = Math.sin(ang) * rad;
        roadSplashAnchors[i * 3] = roadSplashOffsetsX[i];
        roadSplashAnchors[i * 3 + 1] = 0.012;
        roadSplashAnchors[i * 3 + 2] = roadSplashOffsetsZ[i];
        roadSplashNormals[i * 3] = 0.0;
        roadSplashNormals[i * 3 + 1] = 1.0;
        roadSplashNormals[i * 3 + 2] = 0.0;
        roadSplashMeta[i * 4] = seededRand(i * 11.1);
        roadSplashMeta[i * 4 + 1] = 2.4 + seededRand(i * 13.7) * 2.8;
        roadSplashMeta[i * 4 + 2] = 0.026 + seededRand(i * 17.9) * 0.020;
        roadSplashMeta[i * 4 + 3] = seededRand(i * 21.3);
    }
    const roadSplashAnchorAttr = new THREE.InstancedBufferAttribute(roadSplashAnchors, 3);
    roadSplashAnchorAttr.setUsage(THREE.DynamicDrawUsage);
    roadSplashGeo.setAttribute('aAnchor', roadSplashAnchorAttr);
    roadSplashGeo.setAttribute('aNormal', new THREE.InstancedBufferAttribute(roadSplashNormals, 3));
    roadSplashGeo.setAttribute('aSplashMeta', new THREE.InstancedBufferAttribute(roadSplashMeta, 4));
    roadSplashGeo.instanceCount = ROAD_SPLASH_COUNT;
    const roadSplashMat = (typeof hooks.createRainSplashMaterial === 'function')
        ? hooks.createRainSplashMaterial({ isCarSurface: false })
        : new THREE.MeshBasicMaterial({ color: 0xcbd5e1, transparent: true, opacity: 0.2, depthWrite: false });
    const roadSplashMesh = new THREE.Mesh(roadSplashGeo, roadSplashMat);
    roadSplashMesh.name = 'roadRainSplashes';
    roadSplashMesh.frustumCulled = false;
    roadSplashMesh.visible = false;
    roadSplashMesh.renderOrder = 6;
    envGroup.add(roadSplashMesh);
    let lastSplashCenterX = 1e9;
    let lastSplashCenterZ = 1e9;
    const _nearestFloodIdx = [-1, -1, -1, -1];
    const _nearestFloodD2 = [1e18, 1e18, 1e18, 1e18];

    let lightningTimer = 9.0;
    let lightningFlash = 0.0;

    let emitRngSeed = 1;
    function fastRand() {
        emitRngSeed = (emitRngSeed * 1664525 + 1013904223) >>> 0;
        return emitRngSeed / 4294967296;
    }

    /**
     * Emits pooled GPU particles with zero per-call GC allocations.
     * @param {'smoke'|'sparks'|'gravel'} type
     * @param {{x:number, y:number, z:number}} pos
     * @param {{x:number, y:number, z:number}} [vel]
     * @param {number} [intensity=1]
     */
    function emitParticles(type, pos, vel, intensity = 1.0) {
        if (!pos) return;
        const vxBase = vel ? vel.x : 0;
        const vyBase = vel ? vel.y : 0;
        const vzBase = vel ? vel.z : 0;
        const clampedInt = clamp(intensity, 0.1, 3.0);

        if (type === 'smoke' || type === 'spray' || type === 'dust') {
            smokeInst.visible = true;
            const kindVal = type === 'dust' ? 2.0 : (type === 'spray' ? 1.0 : 0.0);
            const isSpray = kindVal === 1.0;
            const isDust = kindVal === 2.0;
            const count = isSpray ? Math.max(1, Math.round(1.6 * clampedInt)) : Math.max(1, Math.round(1.8 * clampedInt));
            for (let k = 0; k < count; k++) {
                const idx = smokeState.cursor;
                smokeState.cursor = (idx + 1) % SMOKE_COUNT;
                smokeState.px[idx] = pos.x + (fastRand() - 0.5) * (isSpray ? 0.55 : 0.30);
                smokeState.py[idx] = pos.y + (isSpray ? 0.06 : 0.08) + fastRand() * (isSpray ? 0.18 : 0.14);
                smokeState.pz[idx] = pos.z + (fastRand() - 0.5) * (isSpray ? 0.55 : 0.30);
                smokeState.vx[idx] = vxBase * (isSpray ? 0.45 : 0.20) + (fastRand() - 0.5) * (isSpray ? 1.4 : 1.75);
                smokeState.vy[idx] = isSpray ? (0.28 + fastRand() * 0.55) : (isDust ? (0.48 + fastRand() * 0.75) : (0.45 + fastRand() * 0.65));
                smokeState.vz[idx] = vzBase * (isSpray ? 0.45 : 0.20) + (fastRand() - 0.5) * (isSpray ? 1.4 : 1.75);
                smokeState.maxLife[idx] = isSpray ? (0.42 + fastRand() * 0.28) : (isDust ? (0.85 + fastRand() * 0.45) : (0.95 + fastRand() * 0.65));
                smokeState.life[idx] = smokeState.maxLife[idx];
                smokeState.size[idx] = isSpray ? (0.58 + 0.44 * clampedInt) : (isDust ? (0.62 + 0.40 * clampedInt) : (0.54 + 0.36 * clampedInt));
                smokeState.kind[idx] = kindVal;
                smokeState.seed[idx] = fastRand();
                smokeKindAttr.setX(idx, kindVal);
                smokeSeedAttr.setX(idx, smokeState.seed[idx]);
                smokeLifeAttr.setX(idx, 0.0);
            }
            smokeKindAttr.needsUpdate = true;
            smokeSeedAttr.needsUpdate = true;
            smokeLifeAttr.needsUpdate = true;
        } else if (type === 'sparks') {
            sparkInst.visible = true;
            const count = Math.max(2, Math.round(8 * clampedInt));
            for (let k = 0; k < count; k++) {
                const idx = sparkState.cursor;
                sparkState.cursor = (idx + 1) % SPARK_COUNT;
                sparkState.px[idx] = pos.x;
                sparkState.py[idx] = pos.y + 0.15;
                sparkState.pz[idx] = pos.z;
                sparkState.vx[idx] = vxBase * 0.45 + (fastRand() - 0.5) * 9.0;
                sparkState.vy[idx] = Math.abs(vyBase * 0.3) + 2.5 + fastRand() * 5.0;
                sparkState.vz[idx] = vzBase * 0.45 + (fastRand() - 0.5) * 9.0;
                sparkState.maxLife[idx] = 0.28 + fastRand() * 0.30;
                sparkState.life[idx] = sparkState.maxLife[idx];
                sparkState.size[idx] = 0.8 + fastRand() * 0.6;
            }
        } else if (type === 'gravel') {
            gravelInst.visible = true;
            const count = Math.max(1, Math.round(3 * clampedInt));
            for (let k = 0; k < count; k++) {
                const idx = gravelState.cursor;
                gravelState.cursor = (idx + 1) % GRAVEL_COUNT;
                gravelState.px[idx] = pos.x + (fastRand() - 0.5) * 0.3;
                gravelState.py[idx] = pos.y + 0.08;
                gravelState.pz[idx] = pos.z + (fastRand() - 0.5) * 0.3;
                gravelState.vx[idx] = vxBase * 0.30 + (fastRand() - 0.5) * 3.0;
                gravelState.vy[idx] = 1.05 + fastRand() * 1.85;
                gravelState.vz[idx] = vzBase * 0.30 + (fastRand() - 0.5) * 3.0;
                gravelState.maxLife[idx] = 0.40 + fastRand() * 0.30;
                gravelState.life[idx] = gravelState.maxLife[idx];
                gravelState.size[idx] = 0.45 + fastRand() * 0.40;
            }
        }
    }

    // ------------------------------------------------------------------------
    // 12. WEATHER & SUNLIGHT CONTROLLER + FRAME UPDATE LOOP
    // ------------------------------------------------------------------------
    const _sunDirVec = new THREE.Vector3(...WEATHER_PRESETS.day.sunDir).normalize();
    const _focusVec = new THREE.Vector3(0, 0, 0);
    const _velDir = new THREE.Vector3();
    const _camEuler = new THREE.Euler();

    function applyWeather(weatherKey) {
        const key = WEATHER_PRESETS[weatherKey] ? weatherKey : 'day';
        const preset = WEATHER_PRESETS[key];
        currentWeatherKey = key;
        currentWeatherPreset = preset;

        _sunDirVec.set(preset.sunDir[0], preset.sunDir[1], preset.sunDir[2]).normalize();
        sunLight.color.setHex(preset.sunColor);
        sunLight.intensity = preset.sunIntensity;

        hemiLight.color.setHex(preset.hemiSkyColor);
        hemiLight.groundColor.setHex(preset.hemiGroundColor);
        hemiLight.intensity = preset.hemiIntensity;

        if (scene.fog) {
            scene.fog.color.setHex(preset.fogColor);
            scene.fog.density = preset.fogDensity;
        }

        if (renderer) {
            renderer.toneMappingExposure = preset.exposure;
        }

        // Update Sky shader uniforms
        const skyUniforms = sky.material && sky.material.uniforms;
        if (skyUniforms) {
            skyUniforms.sunPosition.value.copy(_sunDirVec);
            if (key === 'rain') {
                skyUniforms.turbidity.value = 16.0;
                skyUniforms.rayleigh.value = 0.35;
                skyUniforms.mieCoefficient.value = 0.025;
                skyUniforms.cloudCoverage.value = 0.88;
                skyUniforms.cloudDensity.value = 0.90;
                skyUniforms.showSunDisc.value = 0;
            } else if (key === 'sunset') {
                skyUniforms.turbidity.value = 10.5;
                skyUniforms.rayleigh.value = 3.4;
                skyUniforms.mieCoefficient.value = 0.015;
                if (skyUniforms.mieDirectionalG) skyUniforms.mieDirectionalG.value = 0.88;
                skyUniforms.cloudCoverage.value = 0.38;
                skyUniforms.cloudDensity.value = 0.50;
                skyUniforms.showSunDisc.value = 1;
            } else {
                skyUniforms.turbidity.value = 2.2;
                skyUniforms.rayleigh.value = 1.1;
                skyUniforms.mieCoefficient.value = 0.005;
                skyUniforms.cloudCoverage.value = 0.32;
                skyUniforms.cloudDensity.value = 0.35;
                skyUniforms.showSunDisc.value = key === 'day' ? 1 : 0;
            }
        }

        // Trackside FIA Grade-1 5600K LED floodlights, warm 3000K pit lane contrast, wet road pools & mist shafts
        const lightsOn = Boolean(preset.trackLightsOn);
        const ledColorHex = key === 'sunset' ? 0xffdfa8 : 0xebf3ff;
        floodHeadMat.emissive.setHex(ledColorHex);
        floodHeadMat.emissiveIntensity = lightsOn ? (key === 'night' ? 5.8 : (key === 'rain' ? 4.8 : 2.6)) : 0.0;
        floodHaloMat.uniforms.uColor.value.setHex(ledColorHex);
        floodHaloMat.uniforms.uOpacity.value = lightsOn ? (key === 'night' ? 0.52 : (key === 'rain' ? 0.48 : 0.22)) : 0.0;
        if (floodHaloInst) {
            floodHaloInst.visible = lightsOn;
        }
        floodPoolMat.uniforms.uColor.value.setHex(ledColorHex);
        floodPoolMat.uniforms.uWetness.value = preset.wetness;
        floodPoolMat.uniforms.uOpacity.value = lightsOn ? (key === 'night' ? 0.34 : (key === 'rain' ? 0.38 : 0.14)) : 0.0;
        if (floodPoolInst) {
            floodPoolInst.visible = lightsOn;
        }
        if (floodVolumetricInst) {
            const showVol = lightsOn && !ecoModeActive && (key === 'night' || key === 'rain' || key === 'sunset');
            floodVolumetricInst.visible = showVol;
            floodVolumetricMat.uniforms.uColor.value.setHex(ledColorHex);
            floodVolumetricMat.uniforms.uWetness.value = preset.wetness;
            floodVolumetricMat.uniforms.uOpacity.value = key === 'night' ? 0.17 : (key === 'rain' ? 0.15 : 0.055);
        }
        bayLightMat.emissiveIntensity = lightsOn ? 3.2 : (key === 'sunset' ? 1.15 : 0.45);
        vipGlassMat.emissiveIntensity = key === 'night' ? 1.35 : (key === 'sunset' ? 0.85 : (key === 'rain' ? 0.72 : 0.28));
        vipPressGlassMat.emissiveIntensity = key === 'night' ? 1.25 : (key === 'sunset' ? 0.75 : (key === 'rain' ? 0.62 : 0.22));
        canopySoffitMat.emissiveIntensity = key === 'night' ? 1.45 : (key === 'sunset' ? 0.75 : (key === 'rain' ? 0.68 : 0.18));
        bridgeSoffitMat.emissiveIntensity = key === 'night' ? 1.35 : (key === 'sunset' ? 0.65 : 0.15);
        pitScreenMat.emissiveIntensity = key === 'night' ? 1.15 : 0.68;
        blimpGondolaMat.emissiveIntensity = key === 'night' ? 1.85 : (key === 'sunset' ? 0.65 : 0.0);

        // Constant 2-light setup: [0] = gantry 5500K LED, [1] = pit lane warm 3000K amber
        if (trackAccentLights[0]) {
            trackAccentLights[0].intensity = lightsOn ? (key === 'night' ? 42.0 : (key === 'rain' ? 30.0 : 12.0)) : 0.0;
        }
        if (trackAccentLights[1]) {
            trackAccentLights[1].intensity = lightsOn ? (key === 'night' ? 42.0 : (key === 'rain' ? 30.0 : 16.0)) : 0.0;
        }
        heliSpotConeMat.uniforms.uOpacity.value = (key === 'night' && !ecoModeActive) ? 0.18 : 0.0;
        heliSpotCone.visible = (key === 'night' && !ecoModeActive);
        nightCameraFlashes.visible = (key === 'night' && !ecoModeActive && currentCrowdDensity > 0.15);

        if (typeof hooks.setSunDirection === 'function') {
            hooks.setSunDirection(_sunDirVec);
        }

        const isRaining = preset.rainIntensity > 0.0;
        rainLines.visible = isRaining;
        rainCurtainMesh.visible = isRaining;
        roadSplashMesh.visible = isRaining;
        if (!isRaining) lightningFlash = 0.0;

        // HDRI PMREM switching with cache
        if (hdrCache.has(preset.hdri)) {
            installEnvironmentTexture(preset.hdri, preset);
        } else {
            sky.visible = (key === 'day' || key === 'sunset');
            scene.environmentIntensity = preset.envIntensity;
            scene.background = new THREE.Color(preset.fogColor);
            ensureHdriLoaded(preset.hdri, key);
        }

        if (typeof hooks.updateWeatherShaderUniforms === 'function') {
            hooks.updateWeatherShaderUniforms(preset.wetness, elapsedTime, null, key);
        }
        planarForceRefresh = true;
    }

    let currentCrowdDensity = 1.0;
    let crowdDrawDistSq = 240.0 * 240.0;
    let ecoModeActive = false;
    let flagAnimTimer = 0.0;

    function mergeStaticGroupMeshes(group, excludeSet = null) {
        if (!group) return 0;
        group.updateMatrixWorld(true);
        const invGroupWorld = group.matrixWorld.clone().invert();
        const buckets = new Map();

        function isExcluded(obj) {
            if (!excludeSet) return false;
            let cur = obj;
            while (cur && cur !== group) {
                if (excludeSet.has(cur)) return true;
                cur = cur.parent;
            }
            return false;
        }

        group.traverse((obj) => {
            if (!obj.isMesh || obj.isInstancedMesh || obj.isSkinnedMesh || obj.isSprite) return;
            if (!obj.geometry || !obj.material || Array.isArray(obj.material)) return;
            if (isExcluded(obj)) return;
            const key = `${obj.material.uuid}|${obj.castShadow ? 1 : 0}|${obj.receiveShadow ? 1 : 0}`;
            let list = buckets.get(key);
            if (!list) {
                list = [];
                buckets.set(key, list);
            }
            list.push(obj);
        });

        let savedCalls = 0;
        const relMat = new THREE.Matrix4();
        for (const meshes of buckets.values()) {
            if (meshes.length < 2) continue;
            let hasUv = true;
            let hasColor = true;
            for (let i = 0; i < meshes.length; i++) {
                const attrs = meshes[i].geometry.attributes;
                if (!attrs.uv) hasUv = false;
                if (!attrs.color) hasColor = false;
            }

            const prepared = [];
            let valid = true;
            for (let i = 0; i < meshes.length; i++) {
                const m = meshes[i];
                let g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
                relMat.multiplyMatrices(invGroupWorld, m.matrixWorld);
                g.applyMatrix4(relMat);
                if (!g.attributes.normal) g.computeVertexNormals();
                for (const attrName of Object.keys(g.attributes)) {
                    if (attrName === 'position' || attrName === 'normal') continue;
                    if (attrName === 'uv' && hasUv) continue;
                    if (attrName === 'color' && hasColor) continue;
                    g.deleteAttribute(attrName);
                }
                if (!g.attributes.position) {
                    valid = false;
                    g.dispose();
                    break;
                }
                prepared.push(g);
            }

            if (!valid || prepared.length < 2) {
                for (let i = 0; i < prepared.length; i++) prepared[i].dispose();
                continue;
            }

            const merged = mergeGeometries(prepared, false);
            for (let i = 0; i < prepared.length; i++) prepared[i].dispose();
            if (!merged) continue;

            const ref = meshes[0];
            const mergedMesh = new THREE.Mesh(merged, ref.material);
            mergedMesh.name = `${group.name || 'env'}_merged_${savedCalls}`;
            mergedMesh.castShadow = ref.castShadow;
            mergedMesh.receiveShadow = ref.receiveShadow;
            mergedMesh.matrixAutoUpdate = false;
            mergedMesh.updateMatrix();
            group.add(mergedMesh);

            for (let i = 0; i < meshes.length; i++) {
                const old = meshes[i];
                if (old.parent) old.parent.remove(old);
            }
            savedCalls += meshes.length - 1;
        }
        return savedCalls;
    }

    // Batch static architectural sub-meshes sharing material & shadow flags
    const garageExclude = new Set([radarDishPivot]);
    mergeStaticGroupMeshes(standGroup);
    mergeStaticGroupMeshes(garagesGroup, garageExclude);
    mergeStaticGroupMeshes(gantryGroup);
    mergeStaticGroupMeshes(scoringTower);
    mergeStaticGroupMeshes(overpassGroup);
    mergeStaticGroupMeshes(paddockGroup);

    // Freeze matrixAutoUpdate on all static environment meshes & groups (huge CPU scene-graph win!)
    const dynamicEnvObjects = new Set([
        heliGroup,
        mainRotorGroup,
        tailRotorGroup,
        heliSpotCone,
        heliBeacon,
        apexBlimp,
        blimpBeacon,
        birdFlockInst,
        radarDishPivot,
        smokeInst,
        sparkInst,
        gravelInst,
        rainLines,
        rainCurtainMesh,
        roadSplashMesh,
        wavingFlagsInst,
        dynSkidInst,
        nightCameraFlashes
    ]);
    for (let i = 0; i < marshals.length; i++) {
        dynamicEnvObjects.add(marshals[i].armPivot);
        if (marshals[i].armPivot && marshals[i].armPivot.parent) {
            dynamicEnvObjects.add(marshals[i].armPivot.parent);
        }
    }
    function isInsideDynamicBranch(obj) {
        let cur = obj;
        while (cur) {
            if (dynamicEnvObjects.has(cur)) return true;
            cur = cur.parent;
        }
        return false;
    }
    envGroup.updateMatrixWorld(true);
    envGroup.traverse((obj) => {
        if (isInsideDynamicBranch(obj)) return;
        obj.updateMatrix();
        obj.matrixAutoUpdate = false;
    });
    sky.updateMatrix();
    sky.matrixAutoUpdate = false;

    function setQuality(preset) {
        if (!preset || typeof preset !== 'object') return;
        const reqShadowSize = typeof preset.shadowSize === 'number'
            ? preset.shadowSize
            : (typeof preset.shadowMapSize === 'number' ? preset.shadowMapSize : (preset.shadows ? 1024 : 0));
        const shadowsOn = Boolean(preset.shadows) && reqShadowSize >= 256;
        sunLight.castShadow = shadowsOn;
        if (shadowsOn) {
            const sz = Math.round(reqShadowSize);
            if (sunLight.shadow.mapSize.x !== sz || sunLight.shadow.mapSize.y !== sz) {
                sunLight.shadow.mapSize.set(sz, sz);
                if (sunLight.shadow.map) {
                    sunLight.shadow.map.dispose();
                    sunLight.shadow.map = null;
                }
                sunLight.shadow.needsUpdate = true;
            }
        }

        const treeDensity = clamp(typeof preset.treeDensity === 'number' ? preset.treeDensity : 1.0, 0.0, 1.0);
        const treesEnabled = treeDensity > 0.001;
        const outerVisible = treesEnabled && Boolean(preset.treeOuterVisible);
        for (let i = 0; i < scalableForestMeshes.length; i++) {
            const entry = scalableForestMeshes[i];
            if (!treesEnabled) {
                entry.inst.visible = false;
                entry.inst.count = 0;
                entry.inst.castShadow = false;
            } else if (entry.tier === 'outer') {
                entry.inst.visible = outerVisible;
                entry.inst.count = Math.max(1, Math.round(entry.maxCount * treeDensity));
            } else {
                entry.inst.visible = true;
                entry.inst.count = Math.max(1, Math.round(entry.maxCount * treeDensity));
                entry.inst.castShadow = Boolean(shadowsOn && entry.isHeroShadow);
            }
        }

        currentCrowdDensity = clamp(typeof preset.crowdDensity === 'number' ? preset.crowdDensity : 1.0, 0.0, 1.0);
        const crowdEnabled = currentCrowdDensity > 0.001;
        crowdGroup.visible = crowdEnabled;
        wavingFlagsInst.visible = crowdEnabled;
        for (let i = 0; i < scalableCrowdMeshes.length; i++) {
            const entry = scalableCrowdMeshes[i];
            entry.inst.count = crowdEnabled ? Math.max(1, Math.round(entry.maxCount * currentCrowdDensity)) : 0;
        }
        const drawDist = typeof preset.crowdDrawDist === 'number' ? Math.max(0, preset.crowdDrawDist) : 240.0;
        crowdDrawDistSq = drawDist * drawDist;
        if (!crowdEnabled && drawDist === 0) {
            bucketSeatsInst.visible = false;
        }

        ecoModeActive = preset.cpuMode === 'eco';
        birdFlockInst.visible = !ecoModeActive && (treesEnabled || crowdEnabled);

        const grassDensity = clamp(typeof preset.grassDensity === 'number' ? preset.grassDensity : 0.5, 0.0, 1.0);
        const grassOn = grassDensity > 0.001;
        for (let i = 0; i < scalableGrassMeshes.length; i++) {
            const entry = scalableGrassMeshes[i];
            entry.inst.visible = grassOn;
            entry.inst.count = grassOn ? Math.max(1, Math.round(entry.maxCount * grassDensity)) : 0;
        }
        const flowerOn = grassDensity >= 0.35;
        for (let i = 0; i < scalableWildflowerMeshes.length; i++) {
            const entry = scalableWildflowerMeshes[i];
            entry.inst.visible = flowerOn;
            entry.inst.count = flowerOn ? Math.max(1, Math.round(entry.maxCount * grassDensity)) : 0;
        }

        planarReflEnabled = Boolean(preset.roadReflections);
        if (!planarReflEnabled && typeof hooks.setPlanarReflection === 'function') {
            hooks.setPlanarReflection(null, null, 0, false, 0);
        }

        // Refresh weather-gated effects (volumetrics, flashes, splash rings) against eco/crowd changes
        if (floodVolumetricInst) {
            floodVolumetricInst.visible = Boolean(currentWeatherPreset.trackLightsOn) && !ecoModeActive && (currentWeatherKey === 'night' || currentWeatherKey === 'rain' || currentWeatherKey === 'sunset');
        }
        nightCameraFlashes.visible = (currentWeatherKey === 'night' && !ecoModeActive && currentCrowdDensity > 0.15);
        heliSpotCone.visible = (currentWeatherKey === 'night' && !ecoModeActive);

        const rainQualityKey = typeof preset.rainQuality === 'string' ? preset.rainQuality.toLowerCase() : '';
        const rainScale = clamp(typeof preset.rainScale === 'number' ? preset.rainScale : 1.0, 0.15, 1.8);
        if (rainQualityKey === 'ultra') {
            activeRainCount = MAX_RAIN_DROPS;
            roadSplashGeo.instanceCount = ROAD_SPLASH_COUNT;
            curtainGeo.instanceCount = RAIN_CURTAIN_COUNT;
        } else if (rainQualityKey === 'high') {
            activeRainCount = 7400;
            roadSplashGeo.instanceCount = 460;
            curtainGeo.instanceCount = 36;
        } else if (rainQualityKey === 'medium') {
            activeRainCount = 4400;
            roadSplashGeo.instanceCount = 260;
            curtainGeo.instanceCount = 24;
        } else if (rainQualityKey === 'low') {
            activeRainCount = 2200;
            roadSplashGeo.instanceCount = 120;
            curtainGeo.instanceCount = 14;
        } else {
            activeRainCount = Math.min(MAX_RAIN_DROPS, Math.max(1200, Math.round(7200 * rainScale)));
            roadSplashGeo.instanceCount = Math.min(ROAD_SPLASH_COUNT, Math.max(100, Math.round(440 * rainScale)));
            curtainGeo.instanceCount = Math.min(RAIN_CURTAIN_COUNT, Math.max(12, Math.round(34 * rainScale)));
        }
        rainGeo.instanceCount = activeRainCount;

        // Scale planar road reflection resolution dynamically (up to 1024x576 in OVERDRIVE!)
        const nextPlanarScale = clamp(typeof preset.planarScale === 'number' ? preset.planarScale : 0.40, 0.30, 0.75);
        if (Math.abs(nextPlanarScale - activePlanarScale) > 0.04) {
            activePlanarScale = nextPlanarScale;
            if (planarReflRT) {
                planarReflRT.dispose();
                planarReflRT = null;
            }
            planarForceRefresh = true;
        }
    }

    // Scalable Planar Road Reflection Pass (oblique near-plane clip, zero per-frame heap allocation)
    let planarReflEnabled = false;
    let planarReflRT = null;
    let activePlanarScale = 0.40;
    let planarForceRefresh = true;
    let planarFrameCounter = 0;
    const _lastPlanarCamPos = new THREE.Vector3(1e9, 1e9, 1e9);
    const _reflCam = new THREE.PerspectiveCamera();
    const _reflPlane = new THREE.Plane();
    const _reflNormal = new THREE.Vector3(0, 1, 0);
    const _reflCamWorldPos = new THREE.Vector3();
    const _reflLookTarget = new THREE.Vector3();
    const _reflView = new THREE.Vector3();
    const _reflRotation = new THREE.Matrix4();
    const _reflClipPlane = new THREE.Vector4();
    const _reflQ = new THREE.Vector4();
    const _reflTexMatrix = new THREE.Matrix4();
    const _reflBiasMat = new THREE.Matrix4().set(
        0.5, 0, 0, 0.5,
        0, 0.5, 0, 0.5,
        0, 0, 0.5, 0.5,
        0, 0, 0, 1
    );
    const _reflHiddenList = [];
    const _microCullList = [];

    function setReflectionMicroCull(hide) {
        if (hide) {
            _microCullList.length = 0;
            for (const obj of [smokeInst, gravelInst, rainLines, nightCameraFlashes, birdFlockInst, crowdGroup, wavingFlagsInst, bucketSeatsInst]) {
                if (obj && obj.visible) {
                    obj.visible = false;
                    _microCullList.push(obj);
                }
            }
            for (let i = 0; i < scalableForestMeshes.length; i++) {
                const entry = scalableForestMeshes[i];
                if (entry.tier === 'outer' && entry.inst && entry.inst.visible) {
                    entry.inst.visible = false;
                    _microCullList.push(entry.inst);
                }
            }
            for (let i = 0; i < scalableGrassMeshes.length; i++) {
                const inst = scalableGrassMeshes[i].inst;
                if (inst && inst.visible) {
                    inst.visible = false;
                    _microCullList.push(inst);
                }
            }
            for (let i = 0; i < scalableWildflowerMeshes.length; i++) {
                const inst = scalableWildflowerMeshes[i].inst;
                if (inst && inst.visible) {
                    inst.visible = false;
                    _microCullList.push(inst);
                }
            }
        } else {
            for (let i = 0; i < _microCullList.length; i++) {
                _microCullList[i].visible = true;
            }
            _microCullList.length = 0;
        }
    }

    function ensurePlanarRT() {
        if (planarReflRT || !renderer || typeof THREE.WebGLRenderTarget !== 'function') return planarReflRT;
        const size = renderer.getSize(new THREE.Vector2());
        const maxW = activePlanarScale >= 0.60 ? 1024 : 512;
        const maxH = activePlanarScale >= 0.60 ? 576 : 288;
        const rw = clamp(Math.round((size.x || 1280) * activePlanarScale), 256, maxW);
        const rh = clamp(Math.round((size.y || 720) * activePlanarScale), 144, maxH);
        planarReflRT = new THREE.WebGLRenderTarget(rw, rh, {
            minFilter: THREE.LinearFilter,
            magFilter: THREE.LinearFilter,
            depthBuffer: true,
            type: THREE.HalfFloatType
        });
        planarReflRT.texture.generateMipmaps = false;
        return planarReflRT;
    }

    function renderPlanarReflection(camera) {
        if (!planarReflEnabled || !renderer || !scene || !camera) {
            if (typeof hooks.setPlanarReflection === 'function') {
                hooks.setPlanarReflection(null, null, 0, false, 0);
            }
            return false;
        }
        if (renderer.getContext && renderer.getContext().isContextLost && renderer.getContext().isContextLost()) {
            return false;
        }
        const wetStrength = currentWeatherKey === 'rain' ? 1.0 : (currentWeatherKey === 'sunset' ? 0.88 : (currentWeatherKey === 'night' ? 0.78 : 0.35));
        if (wetStrength <= 0.02) return false;

        const rt = ensurePlanarRT();
        if (!rt) return false;

        const planeY = getTerrainHeight(_focusVec.x, _focusVec.z);
        _reflCamWorldPos.setFromMatrixPosition(camera.matrixWorld);
        if (_reflCamWorldPos.y <= planeY + 0.08) return false;

        // Zero-quality-loss cadence: reuse planar puddle RT on alternating frames when camera is steady
        // (dry subtle sheen refreshes 1/3 frames; wet/sunset refreshes 1/2 frames; immediate on weather/jump!)
        planarFrameCounter += 1;
        const camMovedSq = _reflCamWorldPos.distanceToSquared(_lastPlanarCamPos);
        const cadence = wetStrength >= 0.5 ? 2 : 3;
        if (!planarForceRefresh && camMovedSq < 4.0 && (planarFrameCounter % cadence) !== 0) {
            return true;
        }
        planarForceRefresh = false;
        _lastPlanarCamPos.copy(_reflCamWorldPos);

        _reflNormal.set(0, 1, 0);
        _reflPlane.setFromNormalAndCoplanarPoint(_reflNormal, _reflLookTarget.set(0, planeY, 0));

        // Mirror camera position & look vector across horizontal plane y = planeY
        _reflView.set(0, planeY, 0).sub(_reflCamWorldPos).reflect(_reflNormal).negate();
        _reflCam.fov = camera.fov;
        _reflCam.aspect = camera.aspect;
        _reflCam.near = camera.near;
        _reflCam.far = Math.min(camera.far, 1250.0);
        _reflCam.position.copy(_reflView).add(_reflLookTarget.set(0, planeY, 0));

        _reflRotation.extractRotation(camera.matrixWorld);
        _reflLookTarget.set(0, 0, -1).applyMatrix4(_reflRotation).add(_reflCamWorldPos);
        _reflView.set(0, planeY, 0).sub(_reflLookTarget).reflect(_reflNormal).negate().add(_reflLookTarget.set(0, planeY, 0));
        _reflCam.up.set(0, 1, 0).applyMatrix4(_reflRotation).reflect(_reflNormal);
        _reflCam.lookAt(_reflView);
        _reflCam.updateMatrixWorld(true);
        _reflCam.updateProjectionMatrix();

        // Build projective UV matrix before applying oblique clip matrix
        _reflTexMatrix.copy(_reflBiasMat);
        _reflTexMatrix.multiply(_reflCam.projectionMatrix);
        _reflTexMatrix.multiply(_reflCam.matrixWorldInverse);

        // Lengyel oblique near-plane clip so below-road geometry never leaks into reflection!
        _reflPlane.applyMatrix4(_reflCam.matrixWorldInverse);
        _reflClipPlane.set(_reflPlane.normal.x, _reflPlane.normal.y, _reflPlane.normal.z, _reflPlane.constant + 0.025);
        const pe = _reflCam.projectionMatrix.elements;
        _reflQ.x = (Math.sign(_reflClipPlane.x) + pe[8]) / pe[0];
        _reflQ.y = (Math.sign(_reflClipPlane.y) + pe[9]) / pe[5];
        _reflQ.z = -1.0;
        _reflQ.w = (1.0 + pe[10]) / pe[14];
        const scale = 2.0 / _reflClipPlane.dot(_reflQ);
        _reflClipPlane.multiplyScalar(scale);
        pe[2] = _reflClipPlane.x;
        pe[6] = _reflClipPlane.y;
        pe[10] = _reflClipPlane.z + 1.0 - 0.002;
        pe[14] = _reflClipPlane.w;

        // Hide road & flat overlays + sub-pixel grass/wildflower/particle noise to prevent feedback & slash reflection tris
        _reflHiddenList.length = 0;
        for (const obj of [trackMesh, pitMesh, trackLineMesh, pitLineMesh, pitBoxBarsInst, fiaApronMesh, dynSkidInst, floodPoolInst]) {
            if (obj && obj.visible) {
                obj.visible = false;
                _reflHiddenList.push(obj);
            }
        }
        setReflectionMicroCull(true);
        if (currentGroundedSkybox) currentGroundedSkybox.position.y = 0;

        const prevRT = renderer.getRenderTarget();
        const prevShadowAuto = renderer.shadowMap ? renderer.shadowMap.autoUpdate : false;
        if (renderer.shadowMap) renderer.shadowMap.autoUpdate = false;
        renderer.setRenderTarget(rt);
        renderer.render(scene, _reflCam);
        renderer.setRenderTarget(prevRT);
        if (renderer.shadowMap) renderer.shadowMap.autoUpdate = prevShadowAuto;

        setReflectionMicroCull(false);
        for (let i = 0; i < _reflHiddenList.length; i++) {
            _reflHiddenList[i].visible = true;
        }
        if (typeof hooks.setPlanarReflection === 'function') {
            hooks.setPlanarReflection(rt.texture, _reflTexMatrix, planeY, true, wetStrength);
        }
        return true;
    }

    // Subscribe to SimBus weather & countdown events
    bus.on(SIM_EVENTS.WEATHER_CHANGED, (payload) => {
        if (payload && payload.weather && payload.weather !== currentWeatherKey) {
            applyWeather(payload.weather);
        }
    });
    bus.on(SIM_EVENTS.RACE_COUNTDOWN, (payload) => {
        if (!payload) return;
        const val = typeof payload.redCount === 'number'
            ? payload.redCount
            : (typeof payload.countdownValue === 'number' ? Math.max(0, 6 - payload.countdownValue) : 0);
        setStartLights(val, Boolean(payload.lightsOut));
    });
    bus.on(SIM_EVENTS.RACE_START, () => {
        setStartLights(0, true);
    });

    // Apply initial weather immediately
    applyWeather(bus.getState ? (bus.getState().weather || 'day') : 'day');

    /**
     * Per-frame environment update (zero heap allocation).
     * @param {number} dt
     * @param {THREE.Vector3} [focusPos]
     * @param {Object} [simContext]
     */
    function update(dt, focusPos, simContext = {}) {
        const safeDt = clamp(dt || 0.016, 0.0, 0.05);
        elapsedTime += safeDt;
        foliageWindUniform.value = elapsedTime;

        if (focusPos) {
            _focusVec.set(focusPos.x || 0, focusPos.y || 0, focusPos.z || 0);
        } else {
            _focusVec.set(0, 0, 0);
        }

        // 1. Track sun shadow frustum tightly around focusPos (zero shadow acne)
        sunLight.target.position.copy(_focusVec);
        sunLight.position.copy(_focusVec).addScaledVector(_sunDirVec, 95.0);

        if (sky.material && sky.material.uniforms && sky.material.uniforms.time) {
            sky.material.uniforms.time.value = elapsedTime;
        }
        if (floodVolumetricInst && floodVolumetricInst.visible) {
            floodVolumetricMat.uniforms.uTime.value = elapsedTime;
        }
        if (floodPoolInst && floodPoolInst.visible) {
            floodPoolMat.uniforms.uTime.value = elapsedTime;
        }
        if (typeof hooks.updateWeatherShaderUniforms === 'function') {
            hooks.updateWeatherShaderUniforms(currentWeatherPreset.wetness, elapsedTime, null, currentWeatherKey);
        }

        // 1B. Distance-cull heavy main grandstand spectators & contoured bucket seats when far from main straight
        const gsDx = _focusVec.x + 26.0;
        const gsDz = _focusVec.z + 60.0;
        const gsDistSq = gsDx * gsDx + gsDz * gsDz;
        const nearGrandstand = crowdDrawDistSq > 0 && gsDistSq <= crowdDrawDistSq;
        bucketSeatsInst.visible = nearGrandstand;
        if (currentCrowdDensity > 0.001) {
            crowdSeatedWatchInst.visible = nearGrandstand;
            crowdSeatedCheerInst.visible = nearGrandstand;
        }

        // 2. Animate Grandstand, Handheld & Mound Tifosi Flags (skip CPU loop when GPU cloth wave shader is active!)
        if (wavingFlagsInst.visible && !wavingFlagsMat.userData._apexClothWave) {
            flagAnimTimer += safeDt;
            const flagStep = ecoModeActive ? 0.066 : 0.033;
            if (flagAnimTimer >= flagStep) {
                flagAnimTimer = 0.0;
                for (let f = 0; f < grandstandFlags.length; f++) {
                    const fl = grandstandFlags[f];
                    const yaw = (fl.baseYaw || 0) + Math.sin(elapsedTime * 3.8 + fl.phase) * 0.35;
                    _camEuler.set(0, yaw, 0, 'YXZ');
                    _dummyQuat.setFromEuler(_camEuler);
                    _dummyPos.set(fl.x, fl.y, fl.z);
                    _dummyScale.set(fl.w, fl.h, 1.0);
                    _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
                    wavingFlagsInst.setMatrixAt(f, _dummyMat);
                }
                wavingFlagsInst.instanceMatrix.needsUpdate = true;
            }
        }

        // 2B. Night Stadium Camera Flashes & Aviation Beacons
        const strobeOn = Math.sin(elapsedTime * 5.2) > 0.72;
        heliBeaconMat.color.setHex(strobeOn ? 0xff3b30 : 0x260808);
        const blimpStrobe = Math.sin(elapsedTime * 2.8 + 0.7) > 0.76;
        blimpBeaconMat.color.setHex(blimpStrobe ? 0xff3b30 : 0x2b0808);
        if (nightCameraFlashes.visible) {
            const fp = flashGeo.getAttribute('position');
            const arr = fp.array;
            for (let i = 0; i < FLASH_COUNT; i++) {
                const cyc = (elapsedTime * 0.85 + flashPhases[i]) % 11.0;
                if (cyc < 0.14) {
                    arr[i * 3] = flashPosArr[i * 3];
                    arr[i * 3 + 1] = flashPosArr[i * 3 + 1];
                    arr[i * 3 + 2] = flashPosArr[i * 3 + 2];
                } else {
                    arr[i * 3 + 1] = -80.0;
                }
            }
            fp.needsUpdate = true;
        }

        // 4. Animate Corner Flag Marshals (Green normal / Yellow caution flash on collision)
        if (yellowFlagTimer > 0) yellowFlagTimer = Math.max(0, yellowFlagTimer - safeDt);
        const cautionActive = yellowFlagTimer > 0 || Boolean(simContext && simContext.yellowFlag);
        const yellowFlash = cautionActive && (Math.sin(elapsedTime * 14.0) > 0.0);
        marshalFlagMat.color.setHex(cautionActive ? 0xfacc15 : 0x16a34a);
        marshalFlagMat.emissive.setHex(cautionActive ? 0x713f12 : 0x052e16);
        marshalLedMat.emissive.setHex(cautionActive ? 0xfacc15 : 0x22c55e);
        marshalLedMat.emissiveIntensity = cautionActive ? (yellowFlash ? 4.8 : 0.4) : 2.2;
        const waveSpeed = cautionActive ? 7.5 : 4.2;
        for (let i = 0; i < marshals.length; i++) {
            const mr = marshals[i];
            mr.armPivot.rotation.z = -0.35 + Math.sin(elapsedTime * waveSpeed + mr.phase) * 0.45;
        }

        // Animate Race Control Radar Dish & Parked Safety Car Lightbar
        radarDishPivot.rotation.y += safeDt * 1.15;
        const barPulse = Math.sin(elapsedTime * 11.0) > 0.0;
        safetyBarAmberMat.emissiveIntensity = barPulse ? 3.2 : 0.25;
        safetyBarBlueMat.emissiveIntensity = barPulse ? 0.25 : 3.2;

        // 5. Animate Broadcast Helicopter, APEX Blimp & Soaring Bird Flock
        const heliAng = elapsedTime * 0.16;
        const heliNextAng = heliAng + 0.02;
        const hx = 95.0 + Math.cos(heliAng) * 120.0;
        const hz = -70.0 + Math.sin(heliAng) * 145.0;
        const hy = 42.0 + Math.sin(elapsedTime * 0.55) * 3.5;
        const nx = 95.0 + Math.cos(heliNextAng) * 120.0;
        const nz = -70.0 + Math.sin(heliNextAng) * 145.0;
        heliGroup.position.set(hx, hy, hz);
        heliGroup.lookAt(nx, hy, nz);
        heliGroup.rotateZ(-0.18); // natural bank into left/clockwise orbit
        mainRotorGroup.rotation.y += safeDt * 28.0;
        tailRotorGroup.rotation.x += safeDt * 42.0;

        const blimpAng = -elapsedTime * 0.045 + 1.2;
        const blimpNextAng = blimpAng - 0.02;
        const bx = 95.0 + Math.cos(blimpAng) * 235.0;
        const bz = -70.0 + Math.sin(blimpAng) * 260.0;
        const by = 118.0 + Math.sin(elapsedTime * 0.22) * 3.0;
        apexBlimp.position.set(bx, by, bz);
        apexBlimp.lookAt(95.0 + Math.cos(blimpNextAng) * 235.0, by, -70.0 + Math.sin(blimpNextAng) * 260.0);

        if (birdFlockInst.visible) {
            for (let b = 0; b < BIRD_COUNT; b++) {
                const flockCluster = b % 3;
                const cx = flockCluster === 0 ? 110 : (flockCluster === 1 ? -15 : 220);
                const cz = flockCluster === 0 ? -120 : (flockCluster === 1 ? -210 : 50);
                const ang = elapsedTime * (0.28 + flockCluster * 0.05) + b * 0.45;
                const rad = 28.0 + (b % 7) * 5.2;
                const bwx = cx + Math.cos(ang) * rad;
                const bwz = cz + Math.sin(ang) * rad;
                const bwy = 54.0 + flockCluster * 8.0 + Math.sin(elapsedTime * 1.4 + b) * 2.5;
                _camEuler.set(0, -ang, 0.16, 'YXZ');
                _dummyQuat.setFromEuler(_camEuler);
                _dummyPos.set(bwx, bwy, bwz);
                const flap = 0.65 + 0.55 * Math.sin(elapsedTime * 8.5 + b * 1.7);
                _dummyScale.set(1.0, flap, 1.0);
                _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
                birdFlockInst.setMatrixAt(b, _dummyMat);
            }
            birdFlockInst.instanceMatrix.needsUpdate = true;
        }

        // 6. Update Pooled Smoke, Sparks & Gravel Particles (Zero GC + idle-pool short-circuit)
        const camPos = (simContext && simContext.camera && simContext.camera.position) ? simContext.camera.position : null;
        if (smokeInst.visible) {
            let smokeDirty = false;
            let smokeAlive = 0;
            for (let i = 0; i < SMOKE_COUNT; i++) {
                if (smokeState.life[i] > 0) {
                    smokeDirty = true;
                    smokeState.life[i] -= safeDt;
                    if (smokeState.life[i] <= 0) {
                        _dummyScale.set(0, 0, 0);
                        _dummyQuat.identity();
                        _dummyPos.set(0, -50, 0);
                        _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
                        smokeInst.setMatrixAt(i, _dummyMat);
                    } else {
                        smokeAlive++;
                        smokeState.px[i] += smokeState.vx[i] * safeDt;
                        smokeState.py[i] += smokeState.vy[i] * safeDt;
                        smokeState.pz[i] += smokeState.vz[i] * safeDt;
                        smokeState.vx[i] *= 1.0 - Math.min(1.0, safeDt * 1.45);
                        smokeState.vz[i] *= 1.0 - Math.min(1.0, safeDt * 1.45);
                        const t = 1.0 - (smokeState.life[i] / smokeState.maxLife[i]);
                        smokeLifeAttr.setX(i, t);
                        const isSprayP = smokeState.kind[i] > 0.5 && smokeState.kind[i] < 1.5;
                        const maxSc = isSprayP ? 1.35 : 1.92;
                        const sc = Math.min(maxSc, smokeState.size[i] * (0.58 + Math.pow(t, 0.72) * 2.15));
                        _dummyPos.set(smokeState.px[i], smokeState.py[i], smokeState.pz[i]);
                        let hideNearCam = false;
                        if (camPos) {
                            const dx = smokeState.px[i] - camPos.x;
                            const dy = smokeState.py[i] - camPos.y;
                            const dz = smokeState.pz[i] - camPos.z;
                            if (dx * dx + dy * dy + dz * dz < 5.5) hideNearCam = true;
                        }
                        if (simContext && simContext.camera) {
                            _dummyQuat.copy(simContext.camera.quaternion);
                        } else {
                            _dummyQuat.identity();
                        }
                        if (hideNearCam) {
                            _dummyPos.set(0, -100, 0);
                            _dummyScale.set(0, 0, 0);
                        } else {
                            _dummyScale.set(sc, sc, sc);
                        }
                        _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
                        smokeInst.setMatrixAt(i, _dummyMat);
                    }
                }
            }
            if (smokeDirty) {
                smokeInst.instanceMatrix.needsUpdate = true;
                smokeLifeAttr.needsUpdate = true;
            }
            if (smokeAlive === 0) smokeInst.visible = false;
        }

        if (sparkInst.visible) {
            let sparkDirty = false;
            let sparkAlive = 0;
            for (let i = 0; i < SPARK_COUNT; i++) {
                if (sparkState.life[i] > 0) {
                    sparkDirty = true;
                    sparkState.life[i] -= safeDt;
                    if (sparkState.life[i] <= 0) {
                        _dummyScale.set(0, 0, 0);
                        _dummyQuat.identity();
                        _dummyPos.set(0, -50, 0);
                        _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
                        sparkInst.setMatrixAt(i, _dummyMat);
                    } else {
                        sparkAlive++;
                        sparkState.vy[i] -= 18.0 * safeDt;
                        sparkState.px[i] += sparkState.vx[i] * safeDt;
                        sparkState.py[i] += sparkState.vy[i] * safeDt;
                        sparkState.pz[i] += sparkState.vz[i] * safeDt;
                        const ground = getTerrainHeight(sparkState.px[i], sparkState.pz[i]);
                        if (sparkState.py[i] < ground + 0.03) {
                            sparkState.py[i] = ground + 0.03;
                            sparkState.vy[i] = Math.abs(sparkState.vy[i]) * 0.45;
                        }
                        _velDir.set(sparkState.vx[i], sparkState.vy[i], sparkState.vz[i]);
                        if (_velDir.lengthSq() > 1e-4) _velDir.normalize();
                        else _velDir.copy(Z_AXIS);
                        _dummyQuat.setFromUnitVectors(Z_AXIS, _velDir);
                        _dummyPos.set(sparkState.px[i], sparkState.py[i], sparkState.pz[i]);
                        let hideNearCam = false;
                        if (camPos) {
                            const dx = sparkState.px[i] - camPos.x;
                            const dy = sparkState.py[i] - camPos.y;
                            const dz = sparkState.pz[i] - camPos.z;
                            if (dx * dx + dy * dy + dz * dz < 3.0) hideNearCam = true;
                        }
                        const fade = clamp(sparkState.life[i] / sparkState.maxLife[i], 0.05, 1.0);
                        if (hideNearCam) {
                            _dummyPos.set(0, -100, 0);
                            _dummyScale.set(0, 0, 0);
                        } else {
                            _dummyScale.set(fade, fade, sparkState.size[i] * fade);
                        }
                        _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
                        sparkInst.setMatrixAt(i, _dummyMat);
                    }
                }
            }
            if (sparkDirty) sparkInst.instanceMatrix.needsUpdate = true;
            if (sparkAlive === 0) sparkInst.visible = false;
        }

        if (gravelInst.visible) {
            let gravelDirty = false;
            let gravelAlive = 0;
            for (let i = 0; i < GRAVEL_COUNT; i++) {
                if (gravelState.life[i] > 0) {
                    gravelDirty = true;
                    gravelState.life[i] -= safeDt;
                    if (gravelState.life[i] <= 0) {
                        _dummyScale.set(0, 0, 0);
                        _dummyQuat.identity();
                        _dummyPos.set(0, -50, 0);
                        _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
                        gravelInst.setMatrixAt(i, _dummyMat);
                    } else {
                        gravelAlive++;
                        gravelState.vy[i] -= 15.0 * safeDt;
                        gravelState.px[i] += gravelState.vx[i] * safeDt;
                        gravelState.py[i] += gravelState.vy[i] * safeDt;
                        gravelState.pz[i] += gravelState.vz[i] * safeDt;
                        _dummyPos.set(gravelState.px[i], gravelState.py[i], gravelState.pz[i]);
                        _dummyQuat.identity();
                        let hideNearCam = false;
                        if (camPos) {
                            const dx = gravelState.px[i] - camPos.x;
                            const dy = gravelState.py[i] - camPos.y;
                            const dz = gravelState.pz[i] - camPos.z;
                            if (dx * dx + dy * dy + dz * dz < 4.5) hideNearCam = true;
                        }
                        const s = gravelState.size[i] * clamp(gravelState.life[i] / gravelState.maxLife[i], 0.1, 1.0);
                        if (hideNearCam) {
                            _dummyPos.set(0, -100, 0);
                            _dummyScale.set(0, 0, 0);
                        } else {
                            _dummyScale.set(s, s, s);
                        }
                        _dummyMat.compose(_dummyPos, _dummyQuat, _dummyScale);
                        gravelInst.setMatrixAt(i, _dummyMat);
                    }
                }
            }
            if (gravelDirty) gravelInst.instanceMatrix.needsUpdate = true;
            if (gravelAlive === 0) gravelInst.visible = false;
        }

        // 7. Volumetric 3D Raindrops, Storm Curtains, Wet Road Impact Splashes & Sheet Lightning
        if (currentWeatherPreset.rainIntensity > 0.0) {
            rainLines.visible = true;
            rainCurtainMesh.visible = true;
            roadSplashMesh.visible = true;
            if (rainMat.uniforms) {
                rainMat.uniforms.uFocusPos.value.copy(_focusVec);
                rainMat.uniforms.uRainIntensity.value = currentWeatherPreset.rainIntensity;
                if (rainMat.uniforms.uFocusVel && simContext && simContext.focusVel) {
                    rainMat.uniforms.uFocusVel.value.set(simContext.focusVel.x || 0, simContext.focusVel.y || 0, simContext.focusVel.z || 0);
                } else if (rainMat.uniforms.uFocusVel) {
                    rainMat.uniforms.uFocusVel.value.set(0, 0, 0);
                }
                if (rainMat.uniforms.uHeadlightsOn) {
                    const hlOn = Boolean(simContext && simContext.headlightsOn && simContext.headlightOrigin && simContext.headlightDir);
                    rainMat.uniforms.uHeadlightsOn.value = hlOn ? 1.0 : 0.0;
                    if (hlOn) {
                        rainMat.uniforms.uHeadlightOrigin.value.set(simContext.headlightOrigin.x, simContext.headlightOrigin.y, simContext.headlightOrigin.z);
                        rainMat.uniforms.uHeadlightDir.value.set(simContext.headlightDir.x, simContext.headlightDir.y, simContext.headlightDir.z);
                    }
                }
                // Bind 4 nearest trackside floodlight pole tops so raindrops shimmer silver under every stadium tower!
                if (rainMat.uniforms.uFloodPos0 && floodPositions.length > 0) {
                    _nearestFloodIdx[0] = _nearestFloodIdx[1] = _nearestFloodIdx[2] = _nearestFloodIdx[3] = -1;
                    _nearestFloodD2[0] = _nearestFloodD2[1] = _nearestFloodD2[2] = _nearestFloodD2[3] = 1e18;
                    for (let fi = 0; fi < floodPositions.length; fi++) {
                        const fp = floodPositions[fi];
                        const dx = fp.x - _focusVec.x;
                        const dz = fp.z - _focusVec.z;
                        const d2 = dx * dx + dz * dz;
                        if (d2 < _nearestFloodD2[3]) {
                            let slot = 3;
                            while (slot > 0 && d2 < _nearestFloodD2[slot - 1]) {
                                _nearestFloodD2[slot] = _nearestFloodD2[slot - 1];
                                _nearestFloodIdx[slot] = _nearestFloodIdx[slot - 1];
                                slot--;
                            }
                            _nearestFloodD2[slot] = d2;
                            _nearestFloodIdx[slot] = fi;
                        }
                    }
                    const fUnis = [rainMat.uniforms.uFloodPos0, rainMat.uniforms.uFloodPos1, rainMat.uniforms.uFloodPos2, rainMat.uniforms.uFloodPos3];
                    for (let k = 0; k < 4; k++) {
                        const idx = _nearestFloodIdx[k];
                        if (idx >= 0) {
                            const fp = floodPositions[idx];
                            fUnis[k].value.set(fp.x + fp.inwardDirX * 2.2, fp.y + 15.8, fp.z + fp.inwardDirZ * 2.2);
                        } else {
                            fUnis[k].value.set(0, -500, 0);
                        }
                    }
                }
                if (rainMat.uniforms.uCarInvMatrix && rainMat.uniforms.uHasCarBox) {
                    if (simContext && simContext.carInvMatrix) {
                        rainMat.uniforms.uCarInvMatrix.value.copy(simContext.carInvMatrix);
                        rainMat.uniforms.uHasCarBox.value = 1.0;
                    } else {
                        rainMat.uniforms.uHasCarBox.value = 0.0;
                    }
                }
                if (rainMat.uniforms.uCockpitView) {
                    rainMat.uniforms.uCockpitView.value = (simContext && simContext.inCockpitView) ? 1.0 : 0.0;
                }
                // Rare gentle distant sheet-lightning pulse (~17s cycle, emits SIM_EVENTS.LIGHTNING for delayed rolling thunder!)
                lightningTimer -= safeDt;
                if (lightningTimer <= 0.0) {
                    lightningTimer = 14.0 + seededRand(elapsedTime * 1.37) * 9.0;
                    lightningFlash = 0.34;
                    if (bus && typeof bus.emit === 'function') {
                        bus.emit(SIM_EVENTS.LIGHTNING, { intensity: 0.7 + seededRand(elapsedTime * 3.1) * 0.3 });
                    }
                } else {
                    lightningFlash = Math.max(0.0, lightningFlash - safeDt * 1.85);
                }
                rainMat.uniforms.uLightningFlash.value = lightningFlash;
                if (rainCurtainMat.uniforms) {
                    rainCurtainMat.uniforms.uFocusPos.value.copy(_focusVec);
                    rainCurtainMat.uniforms.uRainIntensity.value = currentWeatherPreset.rainIntensity;
                    rainCurtainMat.uniforms.uLightningFlash.value = lightningFlash;
                }
                if (roadSplashMat.uniforms) {
                    roadSplashMat.uniforms.uRainIntensity.value = currentWeatherPreset.rainIntensity;
                }
                // Re-snap road water splash anchors to terrain height only when car moves > 6.5m!
                const sdx = _focusVec.x - lastSplashCenterX;
                const sdz = _focusVec.z - lastSplashCenterZ;
                if (sdx * sdx + sdz * sdz > 42.0) {
                    lastSplashCenterX = _focusVec.x;
                    lastSplashCenterZ = _focusVec.z;
                    for (let si = 0; si < ROAD_SPLASH_COUNT; si++) {
                        const sx = _focusVec.x + roadSplashOffsetsX[si];
                        const sz = _focusVec.z + roadSplashOffsetsZ[si];
                        roadSplashAnchors[si * 3] = sx;
                        roadSplashAnchors[si * 3 + 1] = getTerrainHeight(sx, sz) + 0.022;
                        roadSplashAnchors[si * 3 + 2] = sz;
                    }
                    roadSplashAnchorAttr.needsUpdate = true;
                }
                if (scene.fog) {
                    scene.fog.color.setHex(currentWeatherPreset.fogColor);
                    if (lightningFlash > 0.01) {
                        scene.fog.color.r = Math.min(1.0, scene.fog.color.r + lightningFlash * 0.28);
                        scene.fog.color.g = Math.min(1.0, scene.fog.color.g + lightningFlash * 0.32);
                        scene.fog.color.b = Math.min(1.0, scene.fog.color.b + lightningFlash * 0.42);
                    }
                }
            }
        } else {
            rainLines.visible = false;
            rainCurtainMesh.visible = false;
            roadSplashMesh.visible = false;
            lightningFlash = 0.0;
        }
    }

    function getEnvironmentStats() {
        return {
            weather: currentWeatherKey,
            barrierSegments: barrierSegments.length,
            treeCount: treePlacements.length,
            cypressCount: cypressPlacements.length,
            pineCount: pinePlacements.length,
            oakCount: oakPlacements.length,
            shrubCount: shrubPlacements.length,
            forestSectorCount: FOREST_SECTOR_COUNT,
            treePlacements,
            mountainRings: 2,
            overpassClearance,
            sponsorCount,
            safetyCarPos,
            birdCount: BIRD_COUNT,
            bucketSeatCount: seatCoords.length,
            spectatorCount,
            marshalCount: marshals.length,
            floodlightCount: floodPositions.length,
            grassTuftCount,
            wildflowerCount,
            boulderCount,
            bollardCount,
            planarReflActive: planarReflEnabled,
            curbLMesh,
            curbRMesh,
            trackMesh,
            terrainMesh,
            foothillsMesh,
            alpineMesh,
            gantryGroup,
            overpassGroup,
            scoringTower
        };
    }

    return {
        applyWeather,
        setQuality,
        update,
        renderPlanarReflection,
        setReflectionMicroCull,
        emitSkidmark,
        sunLight,
        emitParticles,
        setStartLights,
        getEnvironmentStats,
        getStats: getEnvironmentStats
    };
}
