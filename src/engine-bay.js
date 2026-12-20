/**
 * @file src/engine-bay.js
 * @description Hero-Detail Mid-Engine 3.9L Twin-Turbo V8 Assembly, Front Frunk Bay,
 * Clearcoated Carbon Bay Surround, Quilted Gold Kapton Firewall, Articulated
 * Hydraulic Hood Struts, Decklid/Frunk Hinges, Occlusion Culling, and Exhaust Plasma
 * Flames for Apex Sovereign GT.
 *
 * Implements `EngineBaySystemContract` from `src/contracts.js`.
 */

import * as THREE from '../lib/three.module.min.js';
import { SIM_EVENTS, SimBus, VEHICLE_SPECS } from './contracts.js';
import { clamp } from './core/math.js';
import {
    createRossoCrinkleMaps,
    createGoldFoilMaps,
    createCastAlumMaps,
    createBrushedMetalMaps,
    createBraidedSteelMaps,
    createIntercoolerFinMaps,
    createHeatTintInconelMap,
    createPleatedFilterMap,
    createEnginePlaqueTexture,
    createWarningDecalTexture,
    loadGlossCarbonMaps,
    loadAlcantaraMaps
} from './engine-bay/textures.js';

const _strutUp = new THREE.Vector3(0, 1, 0);
const _strutPosA = new THREE.Vector3();
const _strutPosB = new THREE.Vector3();
const _strutDir = new THREE.Vector3();
const _strutQuat = new THREE.Quaternion();
const _instDummy = new THREE.Object3D();

function makeTubeAlongPoints(points, radius, tubularSegments, radialSegments, material, castShadow = true) {
    const curve = new THREE.CatmullRomCurve3(points);
    const geo = new THREE.TubeGeometry(curve, tubularSegments, radius, radialSegments, false);
    const mesh = new THREE.Mesh(geo, material);
    mesh.castShadow = castShadow;
    mesh.receiveShadow = true;
    return mesh;
}

/** Builds a chamfered extruded cast valve-cover profile along Z (realistic F154/F136 shoulders). */
function createValveCoverGeometry(lengthZ = 0.61) {
    const shape = new THREE.Shape();
    shape.moveTo(-0.078, 0.0);
    shape.lineTo(0.078, 0.0);
    shape.lineTo(0.078, 0.012); // perimeter bolt flange
    shape.lineTo(0.068, 0.015);
    shape.lineTo(0.062, 0.044); // chamfered shoulder wall
    shape.lineTo(0.048, 0.056);
    shape.lineTo(-0.048, 0.056);
    shape.lineTo(-0.062, 0.044);
    shape.lineTo(-0.068, 0.015);
    shape.lineTo(-0.078, 0.012);
    shape.closePath();

    const geo = new THREE.ExtrudeGeometry(shape, {
        depth: lengthZ,
        bevelEnabled: true,
        bevelThickness: 0.008,
        bevelSize: 0.006,
        bevelSegments: 2
    });
    geo.translate(0, 0, -lengthZ * 0.5);
    geo.computeVertexNormals();
    return geo;
}

/** Builds a sculpted tapered intake plenum profile along Z. */
function createPlenumGeometry(lengthZ = 0.54) {
    const shape = new THREE.Shape();
    shape.moveTo(-0.056, -0.026);
    shape.quadraticCurveTo(0.0, -0.036, 0.056, -0.026);
    shape.lineTo(0.064, 0.008);
    shape.quadraticCurveTo(0.060, 0.040, 0.036, 0.046);
    shape.lineTo(-0.036, 0.046);
    shape.quadraticCurveTo(-0.060, 0.040, -0.064, 0.008);
    shape.closePath();

    const geo = new THREE.ExtrudeGeometry(shape, {
        depth: lengthZ,
        bevelEnabled: true,
        bevelThickness: 0.014,
        bevelSize: 0.010,
        bevelSegments: 3
    });
    geo.translate(0, 0, -lengthZ * 0.5);
    geo.computeVertexNormals();
    return geo;
}

/** Builds a rounded leather duffle bag silhouette for the front frunk. */
function createRoundedBoxGeometry(w, h, d, radius = 0.025) {
    const shape = new THREE.Shape();
    const hw = w * 0.5;
    const hh = h * 0.5;
    const r = Math.min(radius, hw * 0.45, hh * 0.45);
    shape.moveTo(-hw + r, -hh);
    shape.lineTo(hw - r, -hh);
    shape.quadraticCurveTo(hw, -hh, hw, -hh + r);
    shape.lineTo(hw, hh - r);
    shape.quadraticCurveTo(hw, hh, hw - r, hh);
    shape.lineTo(-hw + r, hh);
    shape.quadraticCurveTo(-hw, hh, -hw, hh - r);
    shape.lineTo(-hw, -hh + r);
    shape.quadraticCurveTo(-hw, -hh, -hw + r, -hh);

    const geo = new THREE.ExtrudeGeometry(shape, {
        depth: d - r * 2,
        bevelEnabled: true,
        bevelThickness: r,
        bevelSize: r * 0.4,
        bevelSegments: 3
    });
    geo.translate(0, 0, -(d - r * 2) * 0.5);
    geo.computeVertexNormals();
    return geo;
}

/**
 * Adds a silicone coupler collar with dual stainless T-bolt clamp rings along a curve point.
 */
function addSiliconeCoupler(parent, pos, rotEuler, radius, length, matSilicone, matClamp) {
    const grp = new THREE.Group();
    grp.position.copy(pos);
    grp.rotation.copy(rotEuler);
    const sleeve = new THREE.Mesh(new THREE.CylinderGeometry(radius * 1.07, radius * 1.07, length, 16), matSilicone);
    grp.add(sleeve);
    for (const yOff of [-length * 0.34, length * 0.34]) {
        const ring = new THREE.Mesh(new THREE.TorusGeometry(radius * 1.11, 0.0032, 6, 18), matClamp);
        ring.rotation.x = Math.PI / 2;
        ring.position.y = yOff;
        grp.add(ring);
        const stud = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.006, 0.008), matClamp);
        stud.position.set(radius * 1.15, yOff, 0);
        grp.add(stud);
    }
    parent.add(grp);
    return grp;
}

/**
 * Populates an InstancedMesh cleanly from an array of `{ pos, rot, scale }` descriptors.
 */
function buildInstancedFasteners(parent, geo, mat, items, name) {
    if (!items.length) return null;
    const inst = new THREE.InstancedMesh(geo, mat, items.length);
    inst.name = name;
    for (let i = 0; i < items.length; i++) {
        const it = items[i];
        _instDummy.position.set(it.px, it.py, it.pz);
        _instDummy.rotation.set(it.rx || 0, it.ry || 0, it.rz || 0);
        const s = it.s !== undefined ? it.s : 1;
        _instDummy.scale.set(s, s, s);
        _instDummy.updateMatrix();
        inst.setMatrixAt(i, _instDummy.matrix);
    }
    inst.instanceMatrix.needsUpdate = true;
    parent.add(inst);
    return inst;
}

/**
 * Builds the Hero-Detail Mid-Engine 3.9L Twin-Turbo V8 Assembly, Front Frunk Bay,
 * Articulated Hood/Decklid Struts & Hinges, and Mach-Diamond Exhaust Plasma Flames.
 *
 * @param {Object} carEntity - Output of `createPlayerCarEntity` (or mock with pivots/chassis)
 * @param {typeof SimBus} [simBus=SimBus]
 * @param {Object|null} [shaderSystem=null]
 */
export function createEngineBaySystem(carEntity = {}, simBus = SimBus, shaderSystem = null) {
    const bus = simBus || SimBus;
    const maxAniso = 8;

    const carChassis = (carEntity && carEntity.carChassis) ? carEntity.carChassis : new THREE.Group();

    let engineHoodPivot = (carEntity && carEntity.engineHoodPivot) || (carChassis.userData && carChassis.userData.engineHoodPivot);
    if (!engineHoodPivot) {
        engineHoodPivot = new THREE.Group();
        engineHoodPivot.name = 'engineHoodPivot';
        engineHoodPivot.position.set(...VEHICLE_SPECS.engineHoodPivot);
        carChassis.add(engineHoodPivot);
    }

    let frontHoodPivot = (carEntity && carEntity.frontHoodPivot) || (carChassis.userData && carChassis.userData.frontHoodPivot);
    if (!frontHoodPivot) {
        frontHoodPivot = new THREE.Group();
        frontHoodPivot.name = 'frontHoodPivot';
        frontHoodPivot.position.set(...VEHICLE_SPECS.frontHoodPivot);
        carChassis.add(frontHoodPivot);
    }

    let exhaustAnchor = (carEntity && carEntity.exhaustAnchor) || (carChassis.userData && carChassis.userData.exhaustAnchor);
    if (!exhaustAnchor) {
        exhaustAnchor = new THREE.Group();
        exhaustAnchor.name = 'exhaustAnchor';
        exhaustAnchor.position.set(...VEHICLE_SPECS.exhaustFlamesPos);
        carChassis.add(exhaustAnchor);
    }

    // ------------------------------------------------------------------------
    // 1. HIGH-RES PROCEDURAL PBR ENGINE & FRUNK MATERIALS
    // ------------------------------------------------------------------------
    const rossoMaps = createRossoCrinkleMaps(maxAniso);
    const goldMaps = createGoldFoilMaps(maxAniso);
    const castMaps = createCastAlumMaps(maxAniso);
    const brushedMaps = createBrushedMetalMaps(maxAniso);
    const braidMaps = createBraidedSteelMaps(maxAniso);
    const icMaps = createIntercoolerFinMaps(maxAniso);
    const heatTintMap = createHeatTintInconelMap(maxAniso);
    const filterMap = createPleatedFilterMap(maxAniso);
    const carbonBayMaps = loadGlossCarbonMaps(maxAniso, 4.5, 4.5);
    const carbonTubeMaps = loadGlossCarbonMaps(maxAniso, 3.0, 2.0);
    const alcantaraMaps = loadAlcantaraMaps(maxAniso, 3.5, 3.5);

    const matRossoWrinkle = new THREE.MeshPhysicalMaterial({
        name: 'EngineRossoWrinkle',
        color: 0xffffff,
        map: rossoMaps.map,
        normalMap: rossoMaps.normalMap,
        normalScale: new THREE.Vector2(0.36, 0.36),
        roughnessMap: rossoMaps.roughnessMap,
        roughness: 0.68,
        metalness: 0.14,
        envMapIntensity: 0.72
    });

    const matCastAlum = new THREE.MeshStandardMaterial({
        name: 'EngineCastAluminum',
        color: 0xd0d6de,
        map: castMaps.map,
        normalMap: castMaps.normalMap,
        normalScale: new THREE.Vector2(0.26, 0.26),
        roughnessMap: castMaps.roughnessMap,
        roughness: 0.46,
        metalness: 0.80,
        envMapIntensity: 0.78
    });

    const matCastDark = new THREE.MeshStandardMaterial({
        name: 'EngineCastDarkPlenum',
        color: 0x4b525e,
        map: castMaps.map,
        normalMap: castMaps.normalMap,
        normalScale: new THREE.Vector2(0.20, 0.20),
        roughnessMap: castMaps.roughnessMap,
        roughness: 0.40,
        metalness: 0.72,
        envMapIntensity: 0.82
    });

    const matBilletAlum = new THREE.MeshStandardMaterial({
        name: 'EngineBilletAluminum',
        color: 0xdce2eb,
        map: brushedMaps.map,
        normalMap: brushedMaps.normalMap,
        normalScale: new THREE.Vector2(0.38, 0.38),
        roughnessMap: brushedMaps.roughnessMap,
        roughness: 0.34,
        metalness: 0.86,
        envMapIntensity: 0.85
    });

    const matChromeRod = new THREE.MeshStandardMaterial({
        name: 'EngineChromeStrutRod',
        color: 0xf4f7fb,
        roughness: 0.08,
        metalness: 0.98,
        envMapIntensity: 1.25
    });

    const matDarkAnodized = new THREE.MeshStandardMaterial({
        name: 'EngineDarkAnodized',
        color: 0x1a1d23,
        normalMap: brushedMaps.normalMap,
        normalScale: new THREE.Vector2(0.32, 0.32),
        roughness: 0.36,
        metalness: 0.76,
        envMapIntensity: 0.85
    });

    const matSiliconeBlack = new THREE.MeshStandardMaterial({
        name: 'EngineSiliconeCoupler',
        color: 0x14161a,
        roughness: 0.42,
        metalness: 0.04,
        envMapIntensity: 0.72
    });

    const matGoldFoil = new THREE.MeshStandardMaterial({
        name: 'EngineGoldHeatFoil',
        color: 0xe6bd55,
        map: goldMaps.map,
        normalMap: goldMaps.normalMap,
        normalScale: new THREE.Vector2(0.95, 0.95),
        roughnessMap: goldMaps.roughnessMap,
        roughness: 0.38,
        metalness: 0.92,
        envMapIntensity: 0.86
    });

    const matBraidedSteel = new THREE.MeshStandardMaterial({
        name: 'EngineBraidedFuelLine',
        color: 0xcad2de,
        map: braidMaps.map,
        normalMap: braidMaps.normalMap,
        normalScale: new THREE.Vector2(0.55, 0.55),
        roughnessMap: braidMaps.roughnessMap,
        roughness: 0.38,
        metalness: 0.84,
        envMapIntensity: 0.78
    });

    const matAnodizedRed = new THREE.MeshStandardMaterial({
        name: 'EngineAnodizedRed',
        color: 0xb91c1c,
        roughness: 0.24,
        metalness: 0.88,
        envMapIntensity: 1.0
    });

    const matAnodizedBlue = new THREE.MeshStandardMaterial({
        name: 'EngineAnodizedBlue',
        color: 0x1d4ed8,
        roughness: 0.24,
        metalness: 0.88,
        envMapIntensity: 1.0
    });

    const matAnodizedGold = new THREE.MeshStandardMaterial({
        name: 'EngineAnodizedGold',
        color: 0xd4a020,
        roughness: 0.24,
        metalness: 0.90,
        envMapIntensity: 1.05
    });

    const matBeltRubber = new THREE.MeshStandardMaterial({
        name: 'EngineSerpentineBelt',
        color: 0x121316,
        roughness: 0.88,
        metalness: 0.04
    });

    const matCarbonGloss = new THREE.MeshPhysicalMaterial({
        name: 'EngineGlossCarbon',
        color: 0xffffff,
        map: carbonTubeMaps.map,
        normalMap: carbonTubeMaps.normalMap,
        normalScale: new THREE.Vector2(0.45, 0.45),
        roughnessMap: carbonTubeMaps.roughnessMap,
        roughness: 0.42,
        metalness: 0.16,
        clearcoat: 0.92,
        clearcoatRoughness: 0.08,
        envMapIntensity: 0.95
    });

    const matCarbonSurround = new THREE.MeshPhysicalMaterial({
        name: 'EngineBayCarbonSurround',
        color: 0xe6eaf0,
        map: carbonBayMaps.map,
        normalMap: carbonBayMaps.normalMap,
        normalScale: new THREE.Vector2(0.55, 0.55),
        roughnessMap: carbonBayMaps.roughnessMap,
        roughness: 0.48,
        metalness: 0.16,
        clearcoat: 0.82,
        clearcoatRoughness: 0.10,
        envMapIntensity: 0.88
    });

    const matIntercoolerCore = new THREE.MeshStandardMaterial({
        name: 'EngineIntercoolerCore',
        color: 0xd8dee6,
        map: icMaps.map,
        normalMap: icMaps.normalMap,
        normalScale: new THREE.Vector2(1.25, 1.25),
        roughness: 0.34,
        metalness: 0.85,
        envMapIntensity: 0.95
    });

    const matPleatedFilter = new THREE.MeshStandardMaterial({
        name: 'EnginePleatedAirFilter',
        color: 0xffffff,
        map: filterMap,
        roughness: 0.80,
        metalness: 0.05
    });

    const matCoolantTank = new THREE.MeshPhysicalMaterial({
        name: 'EngineCoolantTank',
        color: 0xf4ead8,
        roughness: 0.22,
        metalness: 0.02,
        transparent: true,
        opacity: 0.58,
        clearcoat: 0.65,
        clearcoatRoughness: 0.12
    });

    const matCoolantFluid = new THREE.MeshStandardMaterial({
        name: 'EngineCoolantFluid',
        color: 0xe11d48,
        roughness: 0.20,
        metalness: 0.0,
        emissive: 0x6b0b1e,
        emissiveIntensity: 0.18
    });

    const matHeaderGlow = (shaderSystem && typeof shaderSystem.createHeaderGlowMaterial === 'function')
        ? shaderSystem.createHeaderGlowMaterial({ colorHex: 0xffffff, metalness: 0.88, roughness: 0.26 })
        : new THREE.MeshStandardMaterial({
            name: 'EngineTitaniumHeader',
            color: 0xffffff,
            metalness: 0.88,
            roughness: 0.26,
            emissive: 0xff3b08,
            emissiveIntensity: 0.0
        });
    matHeaderGlow.map = heatTintMap;
    matHeaderGlow.normalMap = brushedMaps.normalMap;
    matHeaderGlow.normalScale = new THREE.Vector2(0.28, 0.28);
    matHeaderGlow.needsUpdate = true;
    if (!matHeaderGlow.userData.uHeaderTemp) {
        matHeaderGlow.userData.uHeaderTemp = { value: 0.0 };
    }

    const matBadge = new THREE.MeshStandardMaterial({
        name: 'EngineSovereignPlaque',
        map: createEnginePlaqueTexture(maxAniso),
        roughness: 0.26,
        metalness: 0.62,
        envMapIntensity: 0.95
    });

    const matLedStrip = new THREE.MeshStandardMaterial({
        name: 'EngineBayAccentLed',
        color: 0xffffff,
        emissive: 0xffefd0,
        emissiveIntensity: 0.82,
        roughness: 0.20,
        metalness: 0.0
    });

    const matFrunkLiner = new THREE.MeshStandardMaterial({
        name: 'FrunkAlcantaraLiner',
        color: 0xd0d4dc,
        map: alcantaraMaps.map,
        normalMap: alcantaraMaps.normalMap,
        normalScale: new THREE.Vector2(0.85, 0.85),
        roughnessMap: alcantaraMaps.roughnessMap,
        roughness: 0.92,
        metalness: 0.02
    });

    const matWeekendBag = new THREE.MeshStandardMaterial({
        name: 'FrunkSovereignLeatherBag',
        color: 0x763a18,
        normalMap: rossoMaps.normalMap,
        normalScale: new THREE.Vector2(0.28, 0.28),
        roughness: 0.46,
        metalness: 0.04
    });

    const matHelmetShell = new THREE.MeshPhysicalMaterial({
        name: 'FrunkRacingHelmet',
        color: 0x9b0d0b,
        roughness: 0.12,
        metalness: 0.34,
        clearcoat: 1.0,
        clearcoatRoughness: 0.03
    });

    const matHelmetVisor = new THREE.MeshPhysicalMaterial({
        name: 'FrunkHelmetVisor',
        color: 0x0b1220,
        roughness: 0.05,
        metalness: 0.88,
        clearcoat: 1.0
    });

    const matWarningDecal = new THREE.MeshStandardMaterial({
        name: 'FrunkWarningDecal',
        map: createWarningDecalTexture(maxAniso),
        roughness: 0.32,
        metalness: 0.14
    });

    // Upgrade apex_gt_master.glb's flat engine_bay_frame & decklid_liner to clearcoated 2x2 twill carbon
    carChassis.traverse((obj) => {
        if (!obj || !obj.isMesh) return;
        if (obj.name === 'engine_bay_frame' || obj.name === 'decklid_liner') {
            obj.material = matCarbonSurround;
            obj.castShadow = true;
            obj.receiveShadow = true;
        }
    });

    // ------------------------------------------------------------------------
    // 2. REAR MID-ENGINE BAY ASSEMBLY (Strictly within X:+-0.46, Y:0.35..0.85, Z:0.58..1.78)
    // ------------------------------------------------------------------------
    const engineBayGroup = new THREE.Group();
    engineBayGroup.name = 'engineBayGroup';
    engineBayGroup.visible = false; // Occlusion optimization: skipped by GPU while decklid is closed!
    carChassis.add(engineBayGroup);

    const boltItems = [];
    const rivetItems = [];
    const hexAnRedItems = [];
    const hexAnBlueItems = [];

    // 2A. Quilted Aerospace Gold Kapton Firewall Shield (Z = 0.588) + riveted retention battens
    const firewallGroup = new THREE.Group();
    firewallGroup.name = 'engineFirewallGoldFoil';
    const foilBackplate = new THREE.Mesh(new THREE.BoxGeometry(0.90, 0.48, 0.012), matGoldFoil);
    foilBackplate.position.set(0, 0.60, 0.588);
    firewallGroup.add(foilBackplate);

    // Side carbon inner tub walls + recessed gold foil heat-shield blankets with dark anodized frame
    const bayFloor = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.016, 1.22), matDarkAnodized);
    bayFloor.position.set(0, 0.352, 1.18);
    firewallGroup.add(bayFloor);

    for (const sx of [-1, 1]) {
        const innerWall = new THREE.Mesh(new THREE.BoxGeometry(0.014, 0.48, 1.18), matCarbonSurround);
        innerWall.position.set(sx * 0.456, 0.59, 1.17);
        firewallGroup.add(innerWall);

        const wingFoil = new THREE.Mesh(new THREE.BoxGeometry(0.010, 0.32, 0.38), matGoldFoil);
        wingFoil.position.set(sx * 0.446, 0.55, 1.54);
        const wingTrimT = new THREE.Mesh(new THREE.BoxGeometry(0.016, 0.014, 0.40), matDarkAnodized);
        wingTrimT.position.set(sx * 0.446, 0.71, 1.54);
        const wingTrimF = new THREE.Mesh(new THREE.BoxGeometry(0.016, 0.33, 0.014), matDarkAnodized);
        wingTrimF.position.set(sx * 0.446, 0.55, 1.345);
        firewallGroup.add(wingFoil, wingTrimT, wingTrimF);
    }

    // Brushed titanium vertical retention battens + instanced stainless rivets
    for (const bx of [-0.39, -0.14, 0.14, 0.39]) {
        const batten = new THREE.Mesh(new THREE.BoxGeometry(0.016, 0.46, 0.016), matDarkAnodized);
        batten.position.set(bx, 0.60, 0.594);
        firewallGroup.add(batten);
        for (const ry of [0.42, 0.54, 0.66, 0.78]) {
            rivetItems.push({ px: bx, py: ry, pz: 0.604, rx: Math.PI / 2, s: 1.0 });
        }
    }
    // Top bulkhead trim lip
    const fwTopLip = new THREE.Mesh(new THREE.BoxGeometry(0.91, 0.022, 0.028), matCarbonGloss);
    fwTopLip.position.set(0, 0.836, 0.596);
    firewallGroup.add(fwTopLip);
    engineBayGroup.add(firewallGroup);

    // 2B. Perimeter Clearcoated Carbon & CNC Billet Structural Frame (ZERO obstruction over V8 plaque!)
    const structGroup = new THREE.Group();
    structGroup.name = 'engineBayStructuralBracing';
    for (const sx of [-1, 1]) {
        // Side rail structural carbon tube along upper bay ledge
        const rail = makeTubeAlongPoints(
            [
                new THREE.Vector3(sx * 0.435, 0.822, 0.64),
                new THREE.Vector3(sx * 0.442, 0.826, 1.15),
                new THREE.Vector3(sx * 0.435, 0.822, 1.66)
            ],
            0.012, 12, 8, matCarbonGloss
        );
        structGroup.add(rail);

        // Angled front corner triangulation gusset seated flush into side rail & bulkhead lip
        const cornerGusset = makeTubeAlongPoints(
            [
                new THREE.Vector3(sx * 0.436, 0.822, 0.78),
                new THREE.Vector3(sx * 0.28, 0.830, 0.602)
            ],
            0.0095, 8, 8, matBilletAlum
        );
        structGroup.add(cornerGusset);

        // Recessed warm-white LED inspection strip tucked cleanly forward of strut tower (no overlap!)
        const ledBar = new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.006, 0.54), matLedStrip);
        ledBar.position.set(sx * 0.442, 0.794, 0.99);
        structGroup.add(ledBar);

        // Rear suspension strut-tower billet column + top hat + 3 camber studs (grounded to floor!)
        const towerCol = new THREE.Mesh(new THREE.CylinderGeometry(0.044, 0.056, 0.44, 16), matCarbonSurround);
        towerCol.position.set(sx * 0.422, 0.59, 1.38);
        const topHat = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.042, 0.022, 18), matBilletAlum);
        topHat.position.set(sx * 0.422, 0.818, 1.38);
        const topCap = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.028, 12), matAnodizedRed);
        topCap.position.set(sx * 0.422, 0.824, 1.38);
        structGroup.add(towerCol, topHat, topCap);
        for (let st = 0; st < 3; st++) {
            const ang = (st / 3) * Math.PI * 2 + 0.3;
            boltItems.push({
                px: sx * 0.422 + Math.cos(ang) * 0.028,
                py: 0.831,
                pz: 1.38 + Math.sin(ang) * 0.028,
                s: 1.15
            });
        }

        // Billet corner clevis mounts
        for (const cz of [0.64, 1.66]) {
            const clevis = new THREE.Mesh(new THREE.CylinderGeometry(0.020, 0.023, 0.024, 12), matBilletAlum);
            clevis.position.set(sx * 0.435, 0.818, cz);
            structGroup.add(clevis);
            boltItems.push({ px: sx * 0.435, py: 0.832, pz: cz, s: 1.1 });
        }
    }

    // Rear transverse machined cross-brace cleanly behind the V8 turbo inlets
    const rearBrace = makeTubeAlongPoints(
        [
            new THREE.Vector3(-0.435, 0.822, 1.66),
            new THREE.Vector3(0.0, 0.828, 1.685),
            new THREE.Vector3(0.435, 0.822, 1.66)
        ],
        0.013, 14, 10, matCarbonGloss
    );
    const rearCenterClamp = new THREE.Mesh(new THREE.BoxGeometry(0.072, 0.028, 0.036), matBilletAlum);
    rearCenterClamp.position.set(0, 0.828, 1.685);
    structGroup.add(rearBrace, rearCenterClamp);
    engineBayGroup.add(structGroup);

    // 2C. Fluid Tanks, Side-Mounted Intercoolers & ECU Electronics Box
    // Left front: Translucent Coolant Expansion Tank with visible Rosso coolant level + black ribbed cap
    const coolantGrp = new THREE.Group();
    coolantGrp.name = 'coolantExpansionTank';
    coolantGrp.position.set(-0.375, 0.645, 0.72);
    const tankShell = new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.046, 0.135, 20), matCoolantTank);
    const tankFluid = new THREE.Mesh(new THREE.CylinderGeometry(0.043, 0.042, 0.082, 18), matCoolantFluid);
    tankFluid.position.y = -0.022;
    const tankSeam = new THREE.Mesh(new THREE.TorusGeometry(0.048, 0.004, 6, 20), matSiliconeBlack);
    tankSeam.rotation.x = Math.PI / 2;
    tankSeam.position.y = 0.012;
    const tankNeck = new THREE.Mesh(new THREE.CylinderGeometry(0.020, 0.022, 0.026, 14), matCoolantTank);
    tankNeck.position.y = 0.076;
    const tankCap = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.027, 0.020, 16), matDarkAnodized);
    tankCap.position.y = 0.094;
    const tankBracket = new THREE.Mesh(new THREE.TorusGeometry(0.049, 0.005, 6, 20), matBilletAlum);
    tankBracket.rotation.x = Math.PI / 2;
    tankBracket.position.y = -0.015;
    coolantGrp.add(tankFluid, tankShell, tankSeam, tankNeck, tankCap, tankBracket);
    engineBayGroup.add(coolantGrp);

    // Right front: Brushed Billet Dry-Sump Oil Reservoir + anodized red cap + catch can
    const oilTankGrp = new THREE.Group();
    oilTankGrp.name = 'drySumpOilTank';
    oilTankGrp.position.set(0.375, 0.625, 0.72);
    const oilBody = new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.048, 0.175, 20), matBilletAlum);
    const oilRingTop = new THREE.Mesh(new THREE.TorusGeometry(0.049, 0.004, 6, 20), matDarkAnodized);
    oilRingTop.rotation.x = Math.PI / 2;
    oilRingTop.position.y = 0.078;
    const oilRingMid = oilRingTop.clone();
    oilRingMid.position.y = -0.010;
    const oilCap = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.022, 16), matAnodizedRed);
    oilCap.position.y = 0.096;
    const oilCapTop = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.026, 6), matAnodizedGold);
    oilCapTop.position.y = 0.097;
    oilTankGrp.add(oilBody, oilRingTop, oilRingMid, oilCap, oilCapTop);
    hexAnRedItems.push({ px: 0.340, py: 0.700, pz: 0.755, rx: Math.PI / 2, s: 1.0 });
    hexAnBlueItems.push({ px: 0.340, py: 0.640, pz: 0.755, rx: Math.PI / 2, s: 1.0 });
    engineBayGroup.add(oilTankGrp);

    // Twin side-mounted finned air-to-liquid intercoolers + end tanks
    for (const sx of [-1, 1]) {
        const icGrp = new THREE.Group();
        icGrp.position.set(sx * 0.388, 0.61, 1.13);
        icGrp.rotation.y = sx * 0.08;
        const icCore = new THREE.Mesh(new THREE.BoxGeometry(0.056, 0.165, 0.34), matIntercoolerCore);
        const icTankF = new THREE.Mesh(new THREE.BoxGeometry(0.064, 0.172, 0.042), matCastAlum);
        icTankF.position.z = -0.185;
        const icTankR = icTankF.clone();
        icTankR.position.z = 0.185;
        const icShroud = new THREE.Mesh(new THREE.BoxGeometry(0.068, 0.014, 0.38), matCarbonGloss);
        icShroud.position.y = 0.090;
        icGrp.add(icCore, icTankF, icTankR, icShroud);
        engineBayGroup.add(icGrp);

        // Dual Carbon-Fiber Cold-Air Intake Boxes with visible pleated Rosso air-filter cones
        const airboxGrp = new THREE.Group();
        airboxGrp.position.set(sx * 0.305, 0.725, 0.79);
        const boxShell = new THREE.Mesh(new THREE.CylinderGeometry(0.054, 0.050, 0.19, 18, 1, true, Math.PI * 0.18, Math.PI * 1.64), matCarbonGloss);
        boxShell.rotation.x = Math.PI / 2;
        const filterCone = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.046, 0.155, 18), matPleatedFilter);
        filterCone.rotation.x = Math.PI / 2;
        const filterCap = new THREE.Mesh(new THREE.CylinderGeometry(0.037, 0.037, 0.014, 18), matDarkAnodized);
        filterCap.rotation.x = Math.PI / 2;
        filterCap.position.z = -0.080;
        const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.056, 0.056, 0.016, 18), matBilletAlum);
        collar.rotation.x = Math.PI / 2;
        collar.position.z = 0.088;
        airboxGrp.add(boxShell, filterCone, filterCap, collar);
        engineBayGroup.add(airboxGrp);
    }

    // 2D. Vibrating V8 Engine Core Block (`v8ShakeGroup`)
    const v8PivotOrigin = new THREE.Vector3(0, 0.50, 1.12);
    const v8ShakeGroup = new THREE.Group();
    v8ShakeGroup.name = 'v8EngineShakeGroup';
    v8ShakeGroup.position.copy(v8PivotOrigin);
    engineBayGroup.add(v8ShakeGroup);

    const v8Local = (x, y, z) => new THREE.Vector3(x - v8PivotOrigin.x, y - v8PivotOrigin.y, z - v8PivotOrigin.z);

    // Sand-cast aluminum crankcase, ribbed dry-sump pan, bellhousing & finned DCT transaxle
    const crankcase = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.175, 0.66), matCastAlum);
    crankcase.position.copy(v8Local(0, 0.48, 1.07));
    const oilPan = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.048, 0.62), matDarkAnodized);
    oilPan.position.copy(v8Local(0, 0.376, 1.07));
    const bellHousing = new THREE.Mesh(new THREE.CylinderGeometry(0.118, 0.142, 0.18, 20), matCastAlum);
    bellHousing.rotation.x = Math.PI / 2;
    bellHousing.position.copy(v8Local(0, 0.495, 1.48));
    // Perimeter bellhousing bolts
    for (let b = 0; b < 10; b++) {
        const a = (b / 10) * Math.PI * 2;
        boltItems.push({
            px: Math.cos(a) * 0.130,
            py: 0.495 + Math.sin(a) * 0.130,
            pz: 1.40,
            rx: Math.PI / 2,
            s: 1.15
        });
    }
    const transaxleCase = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.15, 0.24), matCastDark);
    transaxleCase.position.copy(v8Local(0, 0.46, 1.65));
    for (let rf = -3; rf <= 3; rf++) {
        const fin = new THREE.Mesh(new THREE.BoxGeometry(0.009, 0.156, 0.215), matCastAlum);
        fin.position.copy(v8Local(rf * 0.028, 0.46, 1.65));
        v8ShakeGroup.add(fin);
    }
    v8ShakeGroup.add(crankcase, oilPan, bellHousing, transaxleCase);

    const valveCoverGeo = createValveCoverGeometry(0.61);
    const plenumGeo = createPlenumGeometry(0.54);
    const rotatingPulleys = [];
    const turboWheels = [];

    // 90-degree V8 Cylinder Banks (Left = -X tilted -41 deg, Right = +X tilted +41 deg)
    for (const sideSign of [-1, 1]) {
        const bankGroup = new THREE.Group();
        bankGroup.position.copy(v8Local(sideSign * 0.105, 0.548, 1.07));
        bankGroup.rotation.z = -sideSign * 0.72;

        // Cast cylinder head block
        const headBlock = new THREE.Mesh(new THREE.BoxGeometry(0.145, 0.112, 0.61), matCastAlum);
        headBlock.position.set(0, 0.052, 0);

        // Chamfered Rosso Corsa crinkle-coat valve cover!
        const valveCover = new THREE.Mesh(valveCoverGeo, matRossoWrinkle);
        valveCover.position.set(0, 0.104, 0);
        valveCover.castShadow = true;
        valveCover.receiveShadow = true;

        // Recessed gloss carbon-fiber central coil valley cover strip (cleanly raised above bevel!)
        const coilValley = new THREE.Mesh(new THREE.BoxGeometry(0.050, 0.008, 0.57), matCarbonGloss);
        coilValley.position.set(0, 0.168, 0);
        bankGroup.add(coilValley);

        // Brushed CNC billet raised longitudinal cooling ribs flanking the coil valley
        for (const rOff of [-0.036, -0.028, 0.028, 0.036]) {
            const fin = new THREE.Mesh(new THREE.BoxGeometry(0.0045, 0.009, 0.56), matBilletAlum);
            fin.position.set(rOff, 0.173, 0);
            bankGroup.add(fin);
        }

        // 4 Red-Top Ignition Coil-on-Plug Packs per bank + harness wire loom
        for (let c = 0; c < 4; c++) {
            const zCyl = -0.21 + c * 0.14;
            const coilBase = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.014, 0.034), matDarkAnodized);
            coilBase.position.set(0, 0.177, zCyl);
            const coilTop = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.010, 0.024), matAnodizedRed);
            coilTop.position.set(0, 0.187, zCyl);
            bankGroup.add(coilBase, coilTop);
        }
        const coilLoom = makeTubeAlongPoints(
            [
                new THREE.Vector3(0.016 * sideSign, 0.178, -0.30),
                new THREE.Vector3(0.020 * sideSign, 0.180, -0.10),
                new THREE.Vector3(0.020 * sideSign, 0.180, 0.12),
                new THREE.Vector3(0.016 * sideSign, 0.178, 0.29)
            ],
            0.0055, 14, 6, matSiliconeBlack, false
        );
        bankGroup.add(coilLoom);

        // Machined billet aluminum oil filler cap on left bank front shoulder
        if (sideSign === -1) {
            const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.020, 0.022, 0.026, 16), matDarkAnodized);
            neck.position.set(-0.028, 0.168, -0.265);
            const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.024, 0.014, 16), matBilletAlum);
            cap.position.set(-0.028, 0.184, -0.265);
            const ring = new THREE.Mesh(new THREE.TorusGeometry(0.019, 0.0025, 6, 16), matAnodizedRed);
            ring.rotation.x = Math.PI / 2;
            ring.position.set(-0.028, 0.192, -0.265);
            bankGroup.add(neck, cap, ring);
        }

        // Perimeter flange hex bolts (local to bankGroup — clean real cast flange look!)
        const vcBoltList = [];
        for (const bx of [-0.072, 0.072]) {
            for (let bz = -0.27; bz <= 0.275; bz += 0.09) {
                vcBoltList.push({ px: bx, py: 0.120, pz: bz, s: 0.9 });
            }
        }
        buildInstancedFasteners(bankGroup, new THREE.CylinderGeometry(0.0042, 0.0042, 0.006, 6), matBilletAlum, vcBoltList, `vcBolts_${sideSign}`);

        // Dual Spoked CNC Camshaft Sprockets exposed on forward timing face
        for (const camX of [-0.036, 0.036]) {
            const camGear = new THREE.Group();
            camGear.position.set(camX, 0.105, -0.335);
            const rim = new THREE.Mesh(new THREE.TorusGeometry(0.032, 0.006, 8, 22), matBilletAlum);
            const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.014, 14), matAnodizedRed);
            hub.rotation.x = Math.PI / 2;
            const nut = new THREE.Mesh(new THREE.CylinderGeometry(0.007, 0.007, 0.019, 6), matAnodizedGold);
            nut.rotation.x = Math.PI / 2;
            for (let s = 0; s < 5; s++) {
                const sp = new THREE.Mesh(new THREE.BoxGeometry(0.052, 0.006, 0.008), matBilletAlum);
                sp.rotation.z = (s / 5) * Math.PI;
                camGear.add(sp);
            }
            camGear.add(rim, hub, nut);
            bankGroup.add(camGear);
            rotatingPulleys.push({ mesh: camGear, ratio: 0.5, dir: 1 });
        }

        bankGroup.add(headBlock, valveCover);
        v8ShakeGroup.add(bankGroup);

        // Sculpted Tapered Cast-Titanium Twin Intake Plenums (contrasts sharply against Rosso covers!)
        const plenum = new THREE.Mesh(plenumGeo, matCastDark);
        plenum.position.copy(v8Local(sideSign * 0.132, 0.728, 1.09));
        plenum.rotation.z = -sideSign * 0.14;
        plenum.castShadow = true;
        plenum.receiveShadow = true;
        v8ShakeGroup.add(plenum);

        // Rosso crinkle shoulder strip + brushed aluminum raised cooling ribs on top of each plenum
        const plenumStripe = new THREE.Mesh(new THREE.BoxGeometry(0.088, 0.010, 0.49), matRossoWrinkle);
        plenumStripe.position.copy(v8Local(sideSign * 0.138, 0.778, 1.09));
        plenumStripe.rotation.z = -sideSign * 0.14;
        v8ShakeGroup.add(plenumStripe);

        for (const rOff of [-0.026, 0.0, 0.026]) {
            const pRib = new THREE.Mesh(new THREE.BoxGeometry(0.006, 0.008, 0.46), matBilletAlum);
            pRib.position.copy(v8Local(sideSign * 0.140 + rOff, 0.785, 1.09));
            pRib.rotation.z = -sideSign * 0.14;
            v8ShakeGroup.add(pRib);
        }

        // Twin CNC Billet Drive-by-Wire Throttle Bodies at front of each plenum
        const tbGrp = new THREE.Group();
        tbGrp.position.copy(v8Local(sideSign * 0.132, 0.730, 0.795));
        const tbBody = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.038, 0.048, 20), matBilletAlum);
        tbBody.rotation.x = Math.PI / 2;
        const tbServo = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.044, 0.038), matDarkAnodized);
        tbServo.position.set(sideSign * 0.038, 0.006, 0.0);
        const tbFlange = new THREE.Mesh(new THREE.BoxGeometry(0.082, 0.082, 0.010), matBilletAlum);
        tbFlange.position.z = 0.022;
        tbGrp.add(tbBody, tbServo, tbFlange);
        v8ShakeGroup.add(tbGrp);

        // 4 Sculpted Curved Intake Runners per bank + Fuel Injectors
        for (let r = 0; r < 4; r++) {
            const rz = 0.88 + r * 0.14;
            const runner = makeTubeAlongPoints(
                [
                    v8Local(sideSign * 0.136, 0.715, rz),
                    v8Local(sideSign * 0.086, 0.665, rz),
                    v8Local(sideSign * 0.106, 0.605, rz)
                ],
                0.020, 12, 10, matCastAlum
            );
            v8ShakeGroup.add(runner);
            const injBody = new THREE.Mesh(new THREE.CylinderGeometry(0.0065, 0.0065, 0.026, 8), matDarkAnodized);
            injBody.position.copy(v8Local(sideSign * 0.082, 0.648, rz));
            injBody.rotation.z = sideSign * 0.45;
            const injHead = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.012, 0.014), matAnodizedRed);
            injHead.position.copy(v8Local(sideSign * 0.075, 0.660, rz));
            v8ShakeGroup.add(injBody, injHead);
        }

        // Machined Billet Fuel Rail + Anodized Red/Blue AN-8 Fittings
        const fuelRail = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.018, 0.56), matAnodizedGold);
        fuelRail.position.copy(v8Local(sideSign * 0.068, 0.666, 1.09));
        v8ShakeGroup.add(fuelRail);
        hexAnRedItems.push({ px: sideSign * 0.068, py: 0.666, pz: 0.798, rx: Math.PI / 2, s: 1.0 });
        hexAnBlueItems.push({ px: sideSign * 0.068, py: 0.666, pz: 1.382, rx: Math.PI / 2, s: 1.0 });

        // Carbon Charge Intake Pipe from airbox/intercooler into Throttle Body + Silicone Couplers & T-Bolt Clamps
        const snorkel = makeTubeAlongPoints(
            [
                v8Local(sideSign * 0.285, 0.715, 0.74),
                v8Local(sideSign * 0.215, 0.735, 0.715),
                v8Local(sideSign * 0.132, 0.730, 0.785)
            ],
            0.032, 14, 12, matCarbonGloss
        );
        v8ShakeGroup.add(snorkel);
        addSiliconeCoupler(
            v8ShakeGroup,
            v8Local(sideSign * 0.132, 0.730, 0.768),
            new THREE.Euler(Math.PI / 2, 0, 0),
            0.033, 0.036, matSiliconeBlack, matBilletAlum
        );

        // Equal-Length Heat-Tinted Inconel 4-into-1 Exhaust Headers (glowing dynamically under boost!)
        for (let h = 0; h < 4; h++) {
            const hz = 0.86 + h * 0.145;
            const flange = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.044, 0.048), matCastAlum);
            flange.position.copy(v8Local(sideSign * 0.212, 0.555, hz));
            v8ShakeGroup.add(flange);

            const headerTube = makeTubeAlongPoints(
                [
                    v8Local(sideSign * 0.215, 0.555, hz),
                    v8Local(sideSign * 0.312, 0.505 + (h % 2) * 0.012, hz + 0.055),
                    v8Local(sideSign * 0.295, 0.495 + (h % 2) * 0.010, 1.43),
                    v8Local(sideSign * 0.268, 0.545, 1.51)
                ],
                0.017, 16, 10, matHeaderGlow
            );
            v8ShakeGroup.add(headerTube);
        }

        // Twin Ball-Bearing Scroll Turbocharger Assembly (Bronze Turbine + Billet Compressor + Impeller)
        const turboGroup = new THREE.Group();
        turboGroup.position.copy(v8Local(sideSign * 0.268, 0.565, 1.545));

        const hotHousing = new THREE.Mesh(new THREE.TorusGeometry(0.052, 0.028, 14, 24), matHeaderGlow);
        hotHousing.rotation.y = Math.PI / 2;
        hotHousing.position.set(0, 0, -0.028);

        const chraCore = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.026, 0.050, 16), matDarkAnodized);
        chraCore.rotation.x = Math.PI / 2;
        chraCore.position.set(0, 0.004, 0.012);

        const vBand = new THREE.Mesh(new THREE.TorusGeometry(0.042, 0.005, 8, 22), matBilletAlum);
        vBand.rotation.y = Math.PI / 2;
        vBand.position.set(0, 0, -0.005);

        const coldVolute = new THREE.Mesh(new THREE.TorusGeometry(0.056, 0.028, 14, 24), matCastAlum);
        coldVolute.rotation.y = Math.PI / 2;
        coldVolute.position.set(0, 0.008, 0.048);

        const inletBell = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.032, 0.044, 20, 1, true), matBilletAlum);
        inletBell.rotation.x = Math.PI / 2;
        inletBell.position.set(0, 0.008, 0.078);

        // Visible 9-Blade Spinning Billet Compressor Wheel inside inlet bell
        const wheelGroup = new THREE.Group();
        wheelGroup.position.set(0, 0.008, 0.068);
        const noseCone = new THREE.Mesh(new THREE.ConeGeometry(0.012, 0.026, 12), matAnodizedRed);
        noseCone.rotation.x = Math.PI / 2;
        wheelGroup.add(noseCone);
        for (let b = 0; b < 9; b++) {
            const ang = (b / 9) * Math.PI * 2;
            const blade = new THREE.Mesh(new THREE.BoxGeometry(0.003, 0.032, 0.014), matChromeRod);
            blade.position.set(Math.cos(ang) * 0.016, Math.sin(ang) * 0.016, -0.002);
            blade.rotation.z = ang + 0.35;
            blade.rotation.y = 0.28;
            wheelGroup.add(blade);
        }
        turboWheels.push(wheelGroup);

        // External Wastegate Can + Actuator Rod + Dump Pipe + Blow-Off Valve
        const wgCan = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.038, 14), matAnodizedGold);
        wgCan.position.set(sideSign * 0.052, 0.048, 0.012);
        const wgRod = new THREE.Mesh(new THREE.CylinderGeometry(0.0028, 0.0028, 0.056, 6), matChromeRod);
        wgRod.rotation.x = Math.PI / 2;
        wgRod.position.set(sideSign * 0.052, 0.030, -0.010);
        const wastegatePipe = makeTubeAlongPoints(
            [new THREE.Vector3(0, 0.048, -0.022), new THREE.Vector3(sideSign * 0.044, 0.092, 0.042), new THREE.Vector3(sideSign * 0.022, 0.035, 0.145)],
            0.011, 12, 8, matBraidedSteel
        );
        const bovValve = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.019, 0.038, 14), matAnodizedBlue);
        bovValve.position.set(-sideSign * 0.042, 0.072, 0.034);

        // Braided turbo oil-feed line neatly hugging from CHRA top straight into block AN fitting
        const oilFeed = makeTubeAlongPoints(
            [
                new THREE.Vector3(0, 0.028, 0.012),
                new THREE.Vector3(sideSign * 0.016, 0.056, -0.048),
                new THREE.Vector3(-sideSign * 0.048, 0.022, -0.148)
            ],
            0.0046, 12, 8, matBraidedSteel, false
        );
        hexAnRedItems.push({ px: sideSign * 0.268, py: 0.596, pz: 1.557, rx: 0, s: 0.65 });
        hexAnRedItems.push({ px: sideSign * 0.220, py: 0.587, pz: 1.397, rx: Math.PI / 2, s: 0.65 });

        // Rear Charge Pipe sweeping up from compressor discharge into plenum rear with billet collar & coupler
        const chargePipe = makeTubeAlongPoints(
            [
                v8Local(sideSign * 0.268, 0.618, 1.590),
                v8Local(sideSign * 0.242, 0.728, 1.500),
                v8Local(sideSign * 0.136, 0.730, 1.375)
            ],
            0.024, 14, 12, matBilletAlum
        );
        v8ShakeGroup.add(chargePipe);
        addSiliconeCoupler(
            v8ShakeGroup,
            v8Local(sideSign * 0.140, 0.730, 1.378),
            new THREE.Euler(Math.PI / 2, 0, sideSign * 0.14),
            0.025, 0.042, matSiliconeBlack, matBilletAlum
        );
        addSiliconeCoupler(
            v8ShakeGroup,
            v8Local(sideSign * 0.268, 0.630, 1.586),
            new THREE.Euler(0.28, 0, 0),
            0.024, 0.034, matSiliconeBlack, matBilletAlum
        );

        turboGroup.add(hotHousing, chraCore, vBand, coldVolute, inletBell, wheelGroup, wgCan, wgRod, wastegatePipe, bovValve, oilFeed);
        v8ShakeGroup.add(turboGroup);
    }

    // Braided stainless fuel crossover hose linking both rails at rear
    const fuelCross = makeTubeAlongPoints(
        [
            v8Local(-0.068, 0.666, 1.382),
            v8Local(0.0, 0.692, 1.425),
            v8Local(0.068, 0.666, 1.382)
        ],
        0.0068, 14, 8, matBraidedSteel, false
    );
    v8ShakeGroup.add(fuelCross);

    // Dual braided AN-10 dry-sump oil lines terminating into actual block/oil-cooler AN fittings
    for (const [yLine, yEnd, zEnd] of [[0.640, 0.545, 1.44], [0.700, 0.585, 1.48]]) {
        const line = makeTubeAlongPoints(
            [
                new THREE.Vector3(0.340, yLine, 0.755),
                new THREE.Vector3(0.312, yLine - 0.010, 0.96),
                new THREE.Vector3(0.285, yLine - 0.055, 1.24),
                new THREE.Vector3(0.240, yEnd, zEnd)
            ],
            0.0056, 16, 8, matBraidedSteel, false
        );
        engineBayGroup.add(line);
        hexAnBlueItems.push({ px: 0.240, py: yEnd, pz: zEnd, rx: Math.PI / 2, s: 0.75 });
    }

    // Central Titanium Cross-Over Balance Pipes + Unobstructed Hero Sovereign Plaque!
    for (const cz of [0.90, 1.28]) {
        const crossPipe = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.23, 14), matBilletAlum);
        crossPipe.rotation.z = Math.PI / 2;
        crossPipe.position.copy(v8Local(0, 0.742, cz));
        v8ShakeGroup.add(crossPipe);
        addSiliconeCoupler(
            v8ShakeGroup,
            v8Local(0, 0.742, cz),
            new THREE.Euler(0, 0, Math.PI / 2),
            0.019, 0.044, matSiliconeBlack, matBilletAlum
        );
    }

    // Elevated crisp CNC engine badge plaque seated cleanly between the twin plenums
    const plaquePedestal = new THREE.Mesh(new THREE.BoxGeometry(0.184, 0.018, 0.088), matCarbonGloss);
    plaquePedestal.position.copy(v8Local(0, 0.768, 1.09));
    const plaqueFrame = new THREE.Mesh(new THREE.BoxGeometry(0.178, 0.010, 0.082), matBilletAlum);
    plaqueFrame.position.copy(v8Local(0, 0.779, 1.09));
    const plaqueFace = new THREE.Mesh(new THREE.PlaneGeometry(0.168, 0.068), matBadge);
    plaqueFace.rotation.x = -Math.PI / 2;
    plaqueFace.position.copy(v8Local(0, 0.785, 1.09));
    v8ShakeGroup.add(plaquePedestal, plaqueFrame, plaqueFace);

    // Exposed CNC Serpentine Pulley Drive (front timing chest Z=0.725)
    const pulleySpecs = [
        { name: 'crankPulley', x: 0.0, y: 0.48, r: 0.056, ratio: 1.0, dir: 1, colorMat: matDarkAnodized },
        { name: 'alternatorPulley', x: 0.19, y: 0.50, r: 0.026, ratio: 2.1, dir: 1, colorMat: matBilletAlum },
        { name: 'waterPumpPulley', x: 0.0, y: 0.585, r: 0.032, ratio: 1.4, dir: -1, colorMat: matBilletAlum },
        { name: 'tensionerPulley', x: -0.17, y: 0.51, r: 0.024, ratio: 2.0, dir: 1, colorMat: matAnodizedRed }
    ];
    for (const ps of pulleySpecs) {
        const pGrp = new THREE.Group();
        pGrp.name = ps.name;
        pGrp.position.copy(v8Local(ps.x, ps.y, 0.725));
        const wheel = new THREE.Mesh(new THREE.CylinderGeometry(ps.r, ps.r, 0.018, 22), ps.colorMat);
        wheel.rotation.x = Math.PI / 2;
        const bar1 = new THREE.Mesh(new THREE.BoxGeometry(ps.r * 1.72, 0.007, 0.021), matBilletAlum);
        const bar2 = new THREE.Mesh(new THREE.BoxGeometry(0.007, ps.r * 1.72, 0.021), matBilletAlum);
        const centerBolt = new THREE.Mesh(new THREE.CylinderGeometry(0.010, 0.010, 0.024, 6), matAnodizedGold);
        centerBolt.rotation.x = Math.PI / 2;
        pGrp.add(wheel, bar1, bar2, centerBolt);
        v8ShakeGroup.add(pGrp);
        rotatingPulleys.push({ mesh: pGrp, ratio: ps.ratio, dir: ps.dir });
    }

    const beltCurve = new THREE.CatmullRomCurve3([
        v8Local(0.0, 0.425, 0.725),
        v8Local(0.19, 0.475, 0.725),
        v8Local(0.19, 0.525, 0.725),
        v8Local(0.0, 0.615, 0.725),
        v8Local(-0.17, 0.535, 0.725),
        v8Local(-0.17, 0.485, 0.725)
    ], true);
    const beltMesh = new THREE.Mesh(new THREE.TubeGeometry(beltCurve, 36, 0.0075, 6, true), matBeltRubber);
    v8ShakeGroup.add(beltMesh);

    // Build shared instanced fastener batches (tiny draw call footprint!)
    const boltGeo = new THREE.CylinderGeometry(0.0052, 0.0052, 0.008, 6);
    const anGeo = new THREE.CylinderGeometry(0.013, 0.013, 0.022, 6);
    buildInstancedFasteners(engineBayGroup, boltGeo, matBilletAlum, boltItems, 'engineBayBolts');
    buildInstancedFasteners(engineBayGroup, boltGeo, matChromeRod, rivetItems, 'firewallRivets');
    buildInstancedFasteners(engineBayGroup, anGeo, matAnodizedRed, hexAnRedItems, 'engineAnFittingsRed');
    buildInstancedFasteners(engineBayGroup, anGeo, matAnodizedBlue, hexAnBlueItems, 'engineAnFittingsBlue');

    // 2E. Articulated Twin Gas-Charged Hydraulic Decklid Lift Struts (seated cleanly on inner frame!)
    const rearStruts = [];
    for (const sx of [-1, 1]) {
        const lowerAnchor = new THREE.Object3D();
        lowerAnchor.position.set(sx * 0.415, 0.68, 1.06);
        engineBayGroup.add(lowerAnchor);

        const bracket = new THREE.Mesh(new THREE.BoxGeometry(0.038, 0.022, 0.032), matBilletAlum);
        bracket.position.set(sx * 0.432, 0.68, 1.06);
        engineBayGroup.add(bracket);

        const upperAnchor = new THREE.Object3D();
        upperAnchor.position.set(sx * 0.365, -0.02, 0.82); // seats onto solid decklid_liner rib
        engineHoodPivot.add(upperAnchor);

        const bodyMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.0085, 0.0085, 0.40, 12), matDarkAnodized);
        bodyMesh.geometry.translate(0, 0.20, 0);
        bodyMesh.geometry.computeBoundingSphere();
        bodyMesh.frustumCulled = false;
        const collarMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.0108, 0.0108, 0.020, 12), matBilletAlum);
        collarMesh.geometry.translate(0, 0.40, 0);
        collarMesh.geometry.computeBoundingSphere();
        collarMesh.frustumCulled = false;
        bodyMesh.add(collarMesh);

        const rodMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.0048, 0.0048, 0.45, 10), matChromeRod);
        rodMesh.geometry.translate(0, 0.225, 0);
        rodMesh.geometry.computeBoundingSphere();
        rodMesh.frustumCulled = false;

        engineBayGroup.add(bodyMesh, rodMesh);
        rearStruts.push({ lowerAnchor, upperAnchor, bodyMesh, rodMesh });
    }

    function updateStruts() {
        carChassis.updateMatrixWorld(true);
        for (let i = 0; i < rearStruts.length; i++) {
            const s = rearStruts[i];
            _strutPosA.copy(s.lowerAnchor.position);
            // Convert upperAnchor world position cleanly into engineBayGroup (= carChassis) local space
            s.upperAnchor.getWorldPosition(_strutPosB);
            engineBayGroup.worldToLocal(_strutPosB);

            _strutDir.subVectors(_strutPosB, _strutPosA);
            const len = _strutDir.length();
            if (len < 1e-4) continue;
            _strutDir.multiplyScalar(1.0 / len);

            s.bodyMesh.position.copy(_strutPosA);
            _strutQuat.setFromUnitVectors(_strutUp, _strutDir);
            s.bodyMesh.quaternion.copy(_strutQuat);

            s.rodMesh.position.copy(_strutPosB);
            _strutDir.negate();
            _strutQuat.setFromUnitVectors(_strutUp, _strutDir);
            s.rodMesh.quaternion.copy(_strutQuat);
        }
    }

    // ------------------------------------------------------------------------
    // 3. FRONT FRUNK BAY ASSEMBLY (Strictly within X:+-0.45, Y:0.345..0.61, Z:-1.80..-1.08)
    // ------------------------------------------------------------------------
    const frunkBayGroup = new THREE.Group();
    frunkBayGroup.name = 'frunkBayGroup';
    frunkBayGroup.visible = false; // Occlusion optimization: skipped by GPU while frunk hood is closed!
    carChassis.add(frunkBayGroup);

    // Tailored Alcantara luggage floor mat + Rosso stitched edge trim
    const frunkMatFloor = new THREE.Mesh(new THREE.BoxGeometry(0.84, 0.012, 0.72), matFrunkLiner);
    frunkMatFloor.position.set(0, 0.350, -1.46);
    const frunkEdgeTrim = new THREE.Mesh(new THREE.BoxGeometry(0.86, 0.010, 0.74), matRossoWrinkle);
    frunkEdgeTrim.position.set(0, 0.347, -1.46);
    frunkBayGroup.add(frunkEdgeTrim, frunkMatFloor);

    // Clearcoated Carbon Front Strut-Tower Bar + Billet Tower Mounts
    const frontStrutBar = new THREE.Mesh(new THREE.CylinderGeometry(0.013, 0.013, 0.88, 16), matCarbonGloss);
    frontStrutBar.rotation.z = Math.PI / 2;
    frontStrutBar.position.set(0, 0.605, -1.14);
    frunkBayGroup.add(frontStrutBar);
    for (const sx of [-0.43, 0.43]) {
        const towerMount = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.038, 0.038, 16), matBilletAlum);
        towerMount.position.set(sx, 0.59, -1.14);
        const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.042, 12), matAnodizedRed);
        cap.position.set(sx, 0.592, -1.14);
        frunkBayGroup.add(towerMount, cap);
    }

    // Yellow Chassis Spec / Warning Decal Plate along rear frunk cowl bulkhead
    const warningPlate = new THREE.Mesh(new THREE.PlaneGeometry(0.46, 0.11), matWarningDecal);
    warningPlate.position.set(0, 0.54, -1.072);
    warningPlate.rotation.x = -0.35;
    frunkBayGroup.add(warningPlate);

    // Sculpted Leather & Carbon Weekend Duffle Bag (maxY ~ 0.495m < fronthood_liner 0.58m)
    const bagGroup = new THREE.Group();
    bagGroup.name = 'frunkWeekendBag';
    bagGroup.position.set(-0.14, 0.422, -1.43);
    bagGroup.rotation.y = 0.08;
    const bagBody = new THREE.Mesh(createRoundedBoxGeometry(0.32, 0.13, 0.24, 0.024), matWeekendBag);
    const bagCarbonStripe = new THREE.Mesh(new THREE.BoxGeometry(0.326, 0.030, 0.244), matCarbonGloss);
    const bagStrapL = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.136, 0.246), matDarkAnodized);
    bagStrapL.position.x = -0.09;
    const bagStrapR = bagStrapL.clone();
    bagStrapR.position.x = 0.09;
    const buckleL = new THREE.Mesh(new THREE.BoxGeometry(0.024, 0.016, 0.010), matAnodizedGold);
    buckleL.position.set(-0.09, 0.068, 0.055);
    const buckleR = buckleL.clone();
    buckleR.position.set(0.09, 0.068, 0.055);
    const bagHandleL = new THREE.Mesh(new THREE.TorusGeometry(0.04, 0.007, 8, 16, Math.PI), matDarkAnodized);
    bagHandleL.position.set(0, 0.065, -0.05);
    const bagHandleR = bagHandleL.clone();
    bagHandleR.position.set(0, 0.065, 0.05);
    bagGroup.add(bagBody, bagCarbonStripe, bagStrapL, bagStrapR, buckleL, buckleR, bagHandleL, bagHandleR);
    frunkBayGroup.add(bagGroup);

    // Track-Day Racing Helmet with visor pivot discs & rubber chin trim (maxY ~ 0.535m)
    const helmetGroup = new THREE.Group();
    helmetGroup.name = 'frunkRacingHelmet';
    helmetGroup.position.set(0.21, 0.445, -1.45);
    helmetGroup.rotation.y = -0.32;
    const helmetDome = new THREE.Mesh(new THREE.SphereGeometry(0.095, 24, 18), matHelmetShell);
    helmetDome.scale.set(0.95, 0.92, 1.12);
    const helmetChin = new THREE.Mesh(createRoundedBoxGeometry(0.14, 0.065, 0.09, 0.016), matHelmetShell);
    helmetChin.position.set(0, -0.042, -0.055);
    const helmetVisor = new THREE.Mesh(
        new THREE.CylinderGeometry(0.098, 0.100, 0.052, 22, 1, true, -Math.PI * 0.36, Math.PI * 0.72),
        matHelmetVisor
    );
    helmetVisor.rotation.y = Math.PI;
    helmetVisor.position.set(0, 0.008, -0.012);
    for (const sx of [-1, 1]) {
        const pivotDisc = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.008, 12), matBilletAlum);
        pivotDisc.rotation.z = Math.PI / 2;
        pivotDisc.position.set(sx * 0.094, 0.008, -0.008);
        helmetGroup.add(pivotDisc);
    }
    helmetGroup.add(helmetDome, helmetChin, helmetVisor);
    frunkBayGroup.add(helmetGroup);

    // ------------------------------------------------------------------------
    // 4. EXHAUST PLASMA ATTACHMENT (Aligned to apex_gt_master.glb triple chrome pipes)
    // ------------------------------------------------------------------------
    const exhaustPlasmaGroup = (shaderSystem && typeof shaderSystem.createExhaustPlasmaGroup === 'function')
        ? shaderSystem.createExhaustPlasmaGroup()
        : (() => {
            const grp = new THREE.Group();
            grp.name = 'exhaustPlasmaGroup';
            grp.visible = false;
            grp.userData.uniforms = {
                uIntensity: { value: 0.0 },
                uTime: { value: 0.0 },
                uColorCore: { value: new THREE.Color(0x5cc8ff) }
            };
            return grp;
        })();

    exhaustPlasmaGroup.position.set(0, 0.092, 0.006);
    exhaustAnchor.add(exhaustPlasmaGroup);

    // ------------------------------------------------------------------------
    // 5. STATE, SIMBUS WIRING & PER-FRAME ANIMATION
    // ------------------------------------------------------------------------
    let targetHoodOpen = Boolean(bus && typeof bus.getState === 'function' && bus.getState().hoodOpen);
    let hoodProgress = targetHoodOpen ? 1.0 : 0.0;
    let flameTimer = 0.0;
    let flamePeakDuration = 0.24;
    let headerHeat = 0.0;
    let prevThrottle = 0.0;
    let totalTime = 0.0;

    function applyHoodAngles() {
        const rearAngle = -0.68 * hoodProgress;
        const frontAngle = 0.58 * hoodProgress;
        engineHoodPivot.rotation.x = rearAngle;
        frontHoodPivot.rotation.x = frontAngle;

        engineBayGroup.visible = Math.abs(rearAngle) > 0.02;
        frunkBayGroup.visible = Math.abs(frontAngle) > 0.02;
        if (engineBayGroup.visible) {
            updateStruts();
        }
    }

    applyHoodAngles();

    function setHoodOpen(open) {
        const next = Boolean(open);
        targetHoodOpen = next;
        if (bus && typeof bus.getState === 'function' && typeof bus.setState === 'function') {
            if (Boolean(bus.getState().hoodOpen) !== next) {
                bus.setState({ hoodOpen: next });
            }
        }
        return targetHoodOpen;
    }

    function toggleHood() {
        return setHoodOpen(!targetHoodOpen);
    }

    function triggerExhaustFlames(durationSec = 0.24) {
        const dur = clamp(typeof durationSec === 'number' ? durationSec : 0.24, 0.05, 1.5);
        flameTimer = Math.max(flameTimer, dur);
        flamePeakDuration = Math.max(flamePeakDuration, dur);
    }

    if (bus && typeof bus.on === 'function') {
        bus.on(SIM_EVENTS.HOOD_TOGGLED, (payload) => {
            if (payload && typeof payload.open === 'boolean') {
                targetHoodOpen = payload.open;
            }
        });
        bus.on(SIM_EVENTS.GEAR_SHIFT, (payload) => {
            const dur = payload && payload.isDownshift ? 0.26 : 0.19;
            triggerExhaustFlames(dur);
        });
        bus.on(SIM_EVENTS.CAR_RESET, () => {
            flameTimer = 0.0;
            headerHeat = 0.0;
            prevThrottle = 0.0;
            setHoodOpen(false);
        });
    }

    function update(dt = 0.016, rpm = VEHICLE_SPECS.idleRpm, throttle = 0.0) {
        const safeDt = clamp(dt || 0.016, 0.0, 0.05);
        totalTime += safeDt;

        const safeRpm = clamp(typeof rpm === 'number' && Number.isFinite(rpm) ? rpm : VEHICLE_SPECS.idleRpm, 0, 10500);
        const safeThrottle = clamp(typeof throttle === 'number' && Number.isFinite(throttle) ? throttle : 0.0, 0.0, 1.0);

        // 1. Smoothly animate rear engine decklid (0 <-> -0.68 rad) & front frunk hood (0 <-> +0.58 rad)
        const targetProg = targetHoodOpen ? 1.0 : 0.0;
        const hoodAlpha = 1.0 - Math.exp(-7.2 * safeDt);
        hoodProgress += (targetProg - hoodProgress) * hoodAlpha;
        if (Math.abs(targetProg - hoodProgress) < 1e-4) hoodProgress = targetProg;
        applyHoodAngles();

        // 2. Overrun & rev-limiter automatic exhaust plasma triggers
        if (safeRpm > 7550 && safeThrottle > 0.45) {
            triggerExhaustFlames(0.16);
        } else if (prevThrottle > 0.42 && safeThrottle < 0.12 && safeRpm > 4400) {
            triggerExhaustFlames(0.28);
        }
        prevThrottle = safeThrottle;

        // 3. Exhaust plasma intensity & visibility
        if (flameTimer > 0.0) {
            flameTimer = Math.max(0.0, flameTimer - safeDt);
        }
        const rawDecay = flamePeakDuration > 1e-4 ? clamp(flameTimer / flamePeakDuration, 0.0, 1.0) : 0.0;
        const flicker = 0.78 + 0.22 * Math.sin(totalTime * 64.0);
        const plasmaIntensity = flameTimer > 0.0 ? Math.pow(rawDecay, 0.55) * flicker : 0.0;
        if (flameTimer <= 0.0) flamePeakDuration = 0.24;

        exhaustPlasmaGroup.visible = plasmaIntensity > 0.005;
        if (exhaustPlasmaGroup.userData && exhaustPlasmaGroup.userData.uniforms) {
            exhaustPlasmaGroup.userData.uniforms.uIntensity.value = plasmaIntensity;
            if (exhaustPlasmaGroup.userData.uniforms.uTime) {
                exhaustPlasmaGroup.userData.uniforms.uTime.value = totalTime;
            }
        }

        // 4. Titanium Inconel exhaust header thermal glow
        const rpmNorm = clamp((safeRpm - 3200) / (VEHICLE_SPECS.redlineRpm - 3200), 0.0, 1.0);
        const targetHeaderHeat = clamp(rpmNorm * (0.35 + 0.65 * safeThrottle), 0.0, 1.0);
        const heatRate = targetHeaderHeat > headerHeat ? 0.55 : 0.24;
        headerHeat += (targetHeaderHeat - headerHeat) * (1.0 - Math.exp(-heatRate * safeDt));
        if (matHeaderGlow.userData && matHeaderGlow.userData.uHeaderTemp) {
            matHeaderGlow.userData.uHeaderTemp.value = headerHeat;
        }
        if ('emissiveIntensity' in matHeaderGlow && !(shaderSystem && shaderSystem.createHeaderGlowMaterial)) {
            matHeaderGlow.emissiveIntensity = Math.pow(headerHeat, 1.4) * 1.4;
        }

        // 5. Skip heavy V8 sub-part animation updates when occluded behind closed decklid
        if (!engineBayGroup.visible) return;

        const crankOmega = (safeRpm / 60.0) * Math.PI * 2.0 * 0.14;
        for (let i = 0; i < rotatingPulleys.length; i++) {
            const p = rotatingPulleys[i];
            p.mesh.rotation.z += crankOmega * p.ratio * p.dir * safeDt;
        }

        const turboOmega = crankOmega * (2.6 + 2.4 * safeThrottle);
        for (let i = 0; i < turboWheels.length; i++) {
            turboWheels[i].rotation.z += turboOmega * safeDt;
        }

        const rpmRatio = clamp(safeRpm / VEHICLE_SPECS.redlineRpm, 0.0, 1.0);
        const torqueKick = -(0.014 * safeThrottle * (0.4 + 0.6 * rpmRatio));
        const vibAmp = 0.0012 + 0.0022 * safeThrottle + 0.0014 * rpmRatio;
        const vibFreq = 24.0 + rpmRatio * 55.0;
        const vibY = Math.sin(totalTime * vibFreq) * vibAmp;
        const vibX = Math.cos(totalTime * vibFreq * 1.37) * vibAmp * 0.7;
        const rollJitter = Math.sin(totalTime * vibFreq * 0.5) * (0.003 + 0.006 * safeThrottle);

        v8ShakeGroup.position.set(
            v8PivotOrigin.x + vibX,
            v8PivotOrigin.y + vibY,
            v8PivotOrigin.z
        );
        v8ShakeGroup.rotation.z += (torqueKick + rollJitter - v8ShakeGroup.rotation.z) * (1.0 - Math.exp(-18.0 * safeDt));
    }

    function getState() {
        return {
            hoodOpen: targetHoodOpen,
            hoodProgress,
            engineHoodAngle: engineHoodPivot.rotation.x,
            frontHoodAngle: frontHoodPivot.rotation.x,
            engineBayVisible: engineBayGroup.visible,
            frunkBayVisible: frunkBayGroup.visible,
            exhaustFlamesVisible: exhaustPlasmaGroup.visible,
            exhaustIntensity: exhaustPlasmaGroup.userData?.uniforms?.uIntensity?.value || 0.0,
            headerTemp: headerHeat
        };
    }

    return {
        engineBayGroup,
        frunkBayGroup,
        engineHoodPivot,
        frontHoodPivot,
        exhaustPlasmaGroup,
        toggleHood,
        setHoodOpen,
        triggerExhaustFlames,
        update,
        getState
    };
}
