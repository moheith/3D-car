/**
 * @file src/engine-bay.js
 * @description Hero-Detail Mid-Engine 3.9L Twin-Turbo V8 Assembly, Front Frunk Bay,
 * Articulated Decklid/Frunk Hinges, Occlusion Culling, and Exhaust Plasma Flames
 * for Apex Sovereign GT.
 *
 * Implements `EngineBaySystemContract` from `src/contracts.js`.
 */

import * as THREE from '../lib/three.module.min.js';
import { SIM_EVENTS, SimBus, VEHICLE_SPECS } from './contracts.js';

function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
}

function createBadgeTexture(title, subtitle, bgHex = '#14171d', accentHex = '#dc2626', textHex = '#f8fafc') {
    if (typeof document === 'undefined') {
        const data = new Uint8Array([180, 30, 30, 255]);
        const tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
        tex.needsUpdate = true;
        return tex;
    }
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 192;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = bgHex;
    ctx.fillRect(0, 0, 512, 192);

    ctx.strokeStyle = accentHex;
    ctx.lineWidth = 8;
    ctx.strokeRect(8, 8, 496, 176);

    ctx.fillStyle = accentHex;
    ctx.fillRect(20, 22, 472, 10);

    ctx.fillStyle = textHex;
    ctx.font = 'bold 34px Inter, Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(title, 256, 94);

    ctx.fillStyle = '#cbd5e1';
    ctx.font = 'bold 20px monospace';
    ctx.fillText(subtitle, 256, 142);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
}

function createWarningDecalTexture() {
    if (typeof document === 'undefined') {
        const data = new Uint8Array([234, 179, 8, 255]);
        const tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
        tex.needsUpdate = true;
        return tex;
    }
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 128;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#eab308';
    ctx.fillRect(0, 0, 512, 128);
    ctx.fillStyle = '#111827';
    ctx.fillRect(10, 10, 492, 108);
    ctx.fillStyle = '#facc15';
    ctx.fillRect(16, 16, 480, 28);
    ctx.fillStyle = '#111827';
    ctx.font = 'bold 19px monospace';
    ctx.textAlign = 'center';
    ctx.fillText('APEX SOVEREIGN GT • SPEC PLATE', 256, 37);
    ctx.fillStyle = '#f8fafc';
    ctx.font = 'bold 18px monospace';
    ctx.fillText('3.9L TT V8 • DRY SUMP • CARBON MONOCOQUE', 256, 76);
    ctx.fillStyle = '#94a3b8';
    ctx.font = '15px monospace';
    ctx.fillText('MAX BOOST 1.85 BAR • REDLINE 8850 RPM', 256, 104);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
}

function makeTubeAlongPoints(points, radius, tubularSegments, radialSegments, material) {
    const curve = new THREE.CatmullRomCurve3(points);
    const geo = new THREE.TubeGeometry(curve, tubularSegments, radius, radialSegments, false);
    const mesh = new THREE.Mesh(geo, material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
}

/**
 * Builds the Hero-Detail Mid-Engine 3.9L Twin-Turbo V8 Assembly, Front Frunk Bay,
 * Articulated Hood/Decklid animation, and Mach-Diamond Exhaust Plasma Flames.
 *
 * @param {Object} carEntity - Output of `createPlayerCarEntity` (or mock with pivots/chassis)
 * @param {typeof SimBus} [simBus=SimBus]
 * @param {Object|null} [shaderSystem=null]
 */
export function createEngineBaySystem(carEntity = {}, simBus = SimBus, shaderSystem = null) {
    const bus = simBus || SimBus;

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
    // 1. CALIBRATED ENGINE & FRUNK MATERIALS
    // ------------------------------------------------------------------------
    const matRossoWrinkle = new THREE.MeshStandardMaterial({
        name: 'EngineRossoWrinkle',
        color: 0xb91c1c,
        roughness: 0.56,
        metalness: 0.16
    });

    const matCastAlum = new THREE.MeshStandardMaterial({
        name: 'EngineCastAluminum',
        color: 0x8d94a0,
        roughness: 0.38,
        metalness: 0.82
    });

    const matBilletAlum = new THREE.MeshStandardMaterial({
        name: 'EngineBilletAluminum',
        color: 0xb0b8c4,
        roughness: 0.34,
        metalness: 0.80
    });

    const matDarkAnodized = new THREE.MeshStandardMaterial({
        name: 'EngineDarkAnodized',
        color: 0x1b1e24,
        roughness: 0.38,
        metalness: 0.72
    });

    const matGoldFoil = new THREE.MeshStandardMaterial({
        name: 'EngineGoldHeatFoil',
        color: 0xc99a1e,
        roughness: 0.28,
        metalness: 0.90,
        envMapIntensity: 1.05
    });

    const matBraidedSteel = new THREE.MeshStandardMaterial({
        name: 'EngineBraidedFuelLine',
        color: 0xa6aeb9,
        roughness: 0.34,
        metalness: 0.82
    });

    const matAnodizedBlue = new THREE.MeshStandardMaterial({
        name: 'EngineAnodizedBlue',
        color: 0x1d4ed8,
        roughness: 0.24,
        metalness: 0.86
    });

    const matBeltRubber = new THREE.MeshStandardMaterial({
        name: 'EngineSerpentineBelt',
        color: 0x121316,
        roughness: 0.88,
        metalness: 0.04
    });

    const matCarbonBay = (shaderSystem && typeof shaderSystem.createCarbonFiberMaterial === 'function')
        ? shaderSystem.createCarbonFiberMaterial({})
        : new THREE.MeshPhysicalMaterial({
            name: 'EngineCarbonFiber',
            color: 0x181a20,
            roughness: 0.32,
            metalness: 0.22,
            clearcoat: 0.85,
            clearcoatRoughness: 0.06
        });

    const matHeaderGlow = (shaderSystem && typeof shaderSystem.createHeaderGlowMaterial === 'function')
        ? shaderSystem.createHeaderGlowMaterial({ colorHex: 0x9b8c7c, metalness: 0.88, roughness: 0.24 })
        : new THREE.MeshStandardMaterial({
            name: 'EngineTitaniumHeader',
            color: 0x9b8c7c,
            metalness: 0.88,
            roughness: 0.24,
            emissive: 0xff3b08,
            emissiveIntensity: 0.0
        });
    if (!matHeaderGlow.userData.uHeaderTemp) {
        matHeaderGlow.userData.uHeaderTemp = { value: 0.0 };
    }

    const matBadge = new THREE.MeshStandardMaterial({
        name: 'EngineSovereignPlaque',
        map: createBadgeTexture('APEX SOVEREIGN V8', '3.9L TWIN-TURBO • 720 PS'),
        roughness: 0.28,
        metalness: 0.55
    });

    const matFrunkLiner = new THREE.MeshStandardMaterial({
        name: 'FrunkAlcantaraLiner',
        color: 0x17191f,
        roughness: 0.90,
        metalness: 0.02
    });

    const matWeekendBag = new THREE.MeshStandardMaterial({
        name: 'FrunkSovereignLeatherBag',
        color: 0x6b371b,
        roughness: 0.48,
        metalness: 0.05
    });

    const matHelmetShell = new THREE.MeshPhysicalMaterial({
        name: 'FrunkRacingHelmet',
        color: 0xb80f0a,
        roughness: 0.14,
        metalness: 0.30,
        clearcoat: 1.0,
        clearcoatRoughness: 0.03
    });

    const matHelmetVisor = new THREE.MeshPhysicalMaterial({
        name: 'FrunkHelmetVisor',
        color: 0x0f172a,
        roughness: 0.06,
        metalness: 0.85,
        clearcoat: 1.0
    });

    const matWarningDecal = new THREE.MeshStandardMaterial({
        name: 'FrunkWarningDecal',
        map: createWarningDecalTexture(),
        roughness: 0.35,
        metalness: 0.12
    });

    // ------------------------------------------------------------------------
    // 2. REAR MID-ENGINE BAY ASSEMBLY (Strictly within X:+-0.46, Y:0.35..0.85, Z:0.58..1.78)
    // ------------------------------------------------------------------------
    const engineBayGroup = new THREE.Group();
    engineBayGroup.name = 'engineBayGroup';
    engineBayGroup.visible = false; // Occlusion optimization: skipped by GPU while decklid is closed!
    carChassis.add(engineBayGroup);

    // 2A. Gold Heat-Reflective Foil Firewall Shield (against forward cabin bulkhead Z=0.588)
    const firewallGroup = new THREE.Group();
    firewallGroup.name = 'engineFirewallGoldFoil';
    const foilBackplate = new THREE.Mesh(new THREE.BoxGeometry(0.88, 0.46, 0.014), matGoldFoil);
    foilBackplate.position.set(0, 0.60, 0.588);
    firewallGroup.add(foilBackplate);
    for (let k = -3; k <= 3; k++) {
        const rib = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.44, 0.018), matGoldFoil);
        rib.position.set(k * 0.115, 0.60, 0.592);
        firewallGroup.add(rib);
    }
    engineBayGroup.add(firewallGroup);

    // 2B. Machined Carbon-Fiber Strut-Tower X-Braces (framing V8 cleanly without clipping decklid_liner)
    const braceLeft = makeTubeAlongPoints(
        [new THREE.Vector3(-0.44, 0.835, 0.68), new THREE.Vector3(0.0, 0.842, 1.08), new THREE.Vector3(0.44, 0.835, 1.48)],
        0.014, 16, 8, matCarbonBay
    );
    const braceRight = makeTubeAlongPoints(
        [new THREE.Vector3(0.44, 0.835, 0.68), new THREE.Vector3(0.0, 0.842, 1.08), new THREE.Vector3(-0.44, 0.835, 1.48)],
        0.014, 16, 8, matCarbonBay
    );
    const centerGusset = new THREE.Mesh(new THREE.BoxGeometry(0.095, 0.022, 0.095), matBilletAlum);
    centerGusset.position.set(0, 0.842, 1.08);
    centerGusset.rotation.y = Math.PI / 4;
    engineBayGroup.add(braceLeft, braceRight, centerGusset);

    for (const sx of [-0.435, 0.435]) {
        for (const sz of [0.68, 1.48]) {
            const clevis = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.025, 0.024, 12), matBilletAlum);
            clevis.position.set(sx, 0.832, sz);
            engineBayGroup.add(clevis);
        }
    }

    // 2C. Coolant Expansion Tank (left front corner) & Dry-Sump Oil Tank (right front corner)
    const coolantTank = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.15, 16), matBilletAlum);
    coolantTank.position.set(-0.37, 0.62, 0.72);
    const coolantCap = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.024, 0.022, 12), matRossoWrinkle);
    coolantCap.position.set(-0.37, 0.705, 0.72);
    const oilTank = new THREE.Mesh(new THREE.CylinderGeometry(0.052, 0.052, 0.18, 16), matDarkAnodized);
    oilTank.position.set(0.37, 0.60, 0.72);
    const oilCap = new THREE.Mesh(new THREE.CylinderGeometry(0.020, 0.020, 0.020, 12), matGoldFoil);
    oilCap.position.set(0.37, 0.70, 0.72);
    engineBayGroup.add(coolantTank, coolantCap, oilTank, oilCap);

    // 2D. Vibrating V8 Engine Core Block (`v8ShakeGroup`)
    const v8PivotOrigin = new THREE.Vector3(0, 0.50, 1.12);
    const v8ShakeGroup = new THREE.Group();
    v8ShakeGroup.name = 'v8EngineShakeGroup';
    v8ShakeGroup.position.copy(v8PivotOrigin);
    engineBayGroup.add(v8ShakeGroup);

    // Helper to place meshes using carChassis local coordinates cleanly inside v8ShakeGroup
    const v8Local = (x, y, z) => new THREE.Vector3(x - v8PivotOrigin.x, y - v8PivotOrigin.y, z - v8PivotOrigin.z);

    // Crankcase & Ribbed Dry-Sump Oil Pan
    const crankcase = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.17, 0.66), matCastAlum);
    crankcase.position.copy(v8Local(0, 0.48, 1.07));
    const oilPan = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.05, 0.62), matDarkAnodized);
    oilPan.position.copy(v8Local(0, 0.375, 1.07));
    const bellHousing = new THREE.Mesh(new THREE.CylinderGeometry(0.115, 0.135, 0.18, 18), matCastAlum);
    bellHousing.rotation.x = Math.PI / 2;
    bellHousing.position.copy(v8Local(0, 0.495, 1.48));
    const transaxleCase = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.15, 0.22), matCastAlum);
    transaxleCase.position.copy(v8Local(0, 0.46, 1.66));
    v8ShakeGroup.add(crankcase, oilPan, bellHousing, transaxleCase);

    // 90-degree V8 Cylinder Banks (Left = -X tilted -42 deg, Right = +X tilted +42 deg)
    const rotatingPulleys = [];
    const turboWheels = [];

    for (const sideSign of [-1, 1]) {
        const bankGroup = new THREE.Group();
        bankGroup.position.copy(v8Local(sideSign * 0.11, 0.55, 1.07));
        bankGroup.rotation.z = -sideSign * 0.72; // ~41 deg half-angle V8

        const headBlock = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.11, 0.60), matCastAlum);
        headBlock.position.set(0, 0.05, 0);

        // Rosso Corsa CNC Valve Cover with Machined Aluminum Cooling Ribs
        const valveCover = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.055, 0.61), matRossoWrinkle);
        valveCover.position.set(0, 0.132, 0);

        for (let r = -1; r <= 1; r++) {
            const fin = new THREE.Mesh(new THREE.BoxGeometry(0.010, 0.008, 0.56), matBilletAlum);
            fin.position.set(r * 0.036, 0.162, 0);
            bankGroup.add(fin);
        }

        // 4 Ignition Coil-on-Plug Packs per bank
        for (let c = 0; c < 4; c++) {
            const zCyl = -0.21 + c * 0.14;
            const coil = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.022, 0.038), matDarkAnodized);
            coil.position.set(0, 0.168, zCyl);
            bankGroup.add(coil);
        }

        // Dual Camshaft Sprockets exposed on forward timing face (Z = -0.325 local to bank)
        for (const camX of [-0.036, 0.036]) {
            const camGear = new THREE.Group();
            camGear.position.set(camX, 0.105, -0.335);
            const rim = new THREE.Mesh(new THREE.TorusGeometry(0.032, 0.006, 8, 18), matBilletAlum);
            const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.014, 10), matRossoWrinkle);
            hub.rotation.x = Math.PI / 2;
            const spoke1 = new THREE.Mesh(new THREE.BoxGeometry(0.056, 0.007, 0.008), matBilletAlum);
            const spoke2 = new THREE.Mesh(new THREE.BoxGeometry(0.007, 0.056, 0.008), matBilletAlum);
            camGear.add(rim, hub, spoke1, spoke2);
            bankGroup.add(camGear);
            rotatingPulleys.push({ mesh: camGear, ratio: 0.5, dir: 1 });
        }

        bankGroup.add(headBlock, valveCover);
        v8ShakeGroup.add(bankGroup);

        // Rosso Corsa Wrinkle-Red CNC Plenum Intake Manifold (above each bank in V-valley)
        const plenum = new THREE.Mesh(new THREE.CylinderGeometry(0.058, 0.064, 0.54, 16), matRossoWrinkle);
        plenum.rotation.x = Math.PI / 2;
        plenum.position.copy(v8Local(sideSign * 0.135, 0.725, 1.08));
        v8ShakeGroup.add(plenum);

        // Plenum top machined ribs
        const plenumTopPlate = new THREE.Mesh(new THREE.BoxGeometry(0.072, 0.012, 0.48), matBilletAlum);
        plenumTopPlate.position.copy(v8Local(sideSign * 0.135, 0.785, 1.08));
        plenumTopPlate.rotation.z = -sideSign * 0.18;
        v8ShakeGroup.add(plenumTopPlate);

        // 4 Curved Intake Runners per bank sweeping from plenum into cylinder head
        for (let r = 0; r < 4; r++) {
            const rz = 0.87 + r * 0.14;
            const runner = makeTubeAlongPoints(
                [
                    v8Local(sideSign * 0.14, 0.72, rz),
                    v8Local(sideSign * 0.09, 0.67, rz),
                    v8Local(sideSign * 0.11, 0.61, rz)
                ],
                0.019, 10, 8, matCastAlum
            );
            v8ShakeGroup.add(runner);
        }

        // Braided AN-10 Fuel Rail + Red/Blue AN Fittings
        const fuelRail = new THREE.Mesh(new THREE.CylinderGeometry(0.010, 0.010, 0.56, 10), matBraidedSteel);
        fuelRail.rotation.x = Math.PI / 2;
        fuelRail.position.copy(v8Local(sideSign * 0.072, 0.665, 1.08));
        v8ShakeGroup.add(fuelRail);
        for (const fz of [0.80, 1.36]) {
            const anFit = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.024, 6), matAnodizedBlue);
            anFit.rotation.x = Math.PI / 2;
            anFit.position.copy(v8Local(sideSign * 0.072, 0.665, fz));
            v8ShakeGroup.add(anFit);
        }

        // Twin Carbon-Fiber Airbox Snorkels feeding from front bulkhead ducts into plenums
        const snorkel = makeTubeAlongPoints(
            [
                v8Local(sideSign * 0.30, 0.69, 0.64),
                v8Local(sideSign * 0.22, 0.72, 0.73),
                v8Local(sideSign * 0.14, 0.725, 0.84)
            ],
            0.038, 12, 10, matCarbonBay
        );
        v8ShakeGroup.add(snorkel);

        // Titanium Inconel 4-into-1 Exhaust Headers glowing with uHeaderTemp
        for (let h = 0; h < 4; h++) {
            const hz = 0.86 + h * 0.145;
            const headerTube = makeTubeAlongPoints(
                [
                    v8Local(sideSign * 0.22, 0.55, hz),
                    v8Local(sideSign * 0.32, 0.49, hz + 0.06),
                    v8Local(sideSign * 0.30, 0.48, 1.44),
                    v8Local(sideSign * 0.27, 0.53, 1.52)
                ],
                0.016, 14, 8, matHeaderGlow
            );
            v8ShakeGroup.add(headerTube);
        }

        // Twin Scroll Turbocharger Assembly (Turbine + Billet Compressor Volute + Spinning Wheel)
        const turboGroup = new THREE.Group();
        turboGroup.position.copy(v8Local(sideSign * 0.27, 0.54, 1.56));

        const hotHousing = new THREE.Mesh(new THREE.TorusGeometry(0.052, 0.026, 12, 20), matHeaderGlow);
        hotHousing.rotation.y = Math.PI / 2;
        hotHousing.position.set(0, 0, -0.025);

        const coldVolute = new THREE.Mesh(new THREE.TorusGeometry(0.056, 0.028, 12, 20), matBilletAlum);
        coldVolute.rotation.y = Math.PI / 2;
        coldVolute.position.set(0, 0.008, 0.045);

        const inletBell = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.032, 0.04, 16, 1, true), matBilletAlum);
        inletBell.rotation.x = Math.PI / 2;
        inletBell.position.set(0, 0.008, 0.075);

        // Visible 9-Blade Spinning Billet Compressor Wheel inside inlet bell
        const wheelGroup = new THREE.Group();
        wheelGroup.position.set(0, 0.008, 0.064);
        const noseCone = new THREE.Mesh(new THREE.ConeGeometry(0.011, 0.026, 10), matRossoWrinkle);
        noseCone.rotation.x = Math.PI / 2;
        wheelGroup.add(noseCone);
        for (let b = 0; b < 9; b++) {
            const ang = (b / 9) * Math.PI * 2;
            const blade = new THREE.Mesh(new THREE.BoxGeometry(0.003, 0.032, 0.014), matBilletAlum);
            blade.position.set(Math.cos(ang) * 0.016, Math.sin(ang) * 0.016, -0.002);
            blade.rotation.z = ang + 0.35;
            blade.rotation.y = 0.28;
            wheelGroup.add(blade);
        }
        turboWheels.push(wheelGroup);

        // Stainless Wastegate Dump Pipe & Blow-Off Valve
        const wastegatePipe = makeTubeAlongPoints(
            [new THREE.Vector3(0, 0.045, -0.02), new THREE.Vector3(sideSign * 0.04, 0.095, 0.04), new THREE.Vector3(sideSign * 0.02, 0.04, 0.14)],
            0.011, 10, 8, matBraidedSteel
        );
        const bovValve = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.018, 0.036, 12), matAnodizedBlue);
        bovValve.position.set(-sideSign * 0.04, 0.07, 0.03);

        // Charge Pipe routing from compressor up into intake plenum rear
        const chargePipe = makeTubeAlongPoints(
            [
                v8Local(sideSign * 0.27, 0.59, 1.60),
                v8Local(sideSign * 0.24, 0.72, 1.48),
                v8Local(sideSign * 0.14, 0.725, 1.35)
            ],
            0.024, 12, 10, matBilletAlum
        );
        v8ShakeGroup.add(chargePipe);

        turboGroup.add(hotHousing, coldVolute, inletBell, wheelGroup, wastegatePipe, bovValve);
        v8ShakeGroup.add(turboGroup);
    }

    // Central Titanium Cross-Over Balance Pipes + Sovereign Crest Plaque
    for (const cz of [0.92, 1.24]) {
        const crossPipe = new THREE.Mesh(new THREE.CylinderGeometry(0.020, 0.020, 0.24, 12), matBilletAlum);
        crossPipe.rotation.z = Math.PI / 2;
        crossPipe.position.copy(v8Local(0, 0.745, cz));
        v8ShakeGroup.add(crossPipe);
    }
    const plaquePlate = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.012, 0.08), matDarkAnodized);
    plaquePlate.position.copy(v8Local(0, 0.752, 1.08));
    const plaqueFace = new THREE.Mesh(new THREE.PlaneGeometry(0.16, 0.068), matBadge);
    plaqueFace.rotation.x = -Math.PI / 2;
    plaqueFace.position.copy(v8Local(0, 0.759, 1.08));
    v8ShakeGroup.add(plaquePlate, plaqueFace);

    // Exposed CNC Serpentine Pulley Drive (front face Z=0.725, spinning proportionally to RPM)
    const pulleySpecs = [
        { name: 'crankPulley', x: 0.0, y: 0.48, r: 0.056, ratio: 1.0, dir: 1, colorMat: matDarkAnodized },
        { name: 'alternatorPulley', x: 0.19, y: 0.50, r: 0.026, ratio: 2.1, dir: 1, colorMat: matBilletAlum },
        { name: 'waterPumpPulley', x: 0.0, y: 0.585, r: 0.032, ratio: 1.4, dir: -1, colorMat: matBilletAlum },
        { name: 'tensionerPulley', x: -0.17, y: 0.51, r: 0.024, ratio: 2.0, dir: 1, colorMat: matRossoWrinkle }
    ];
    for (const ps of pulleySpecs) {
        const pGrp = new THREE.Group();
        pGrp.name = ps.name;
        pGrp.position.copy(v8Local(ps.x, ps.y, 0.725));
        const wheel = new THREE.Mesh(new THREE.CylinderGeometry(ps.r, ps.r, 0.018, 20), ps.colorMat);
        wheel.rotation.x = Math.PI / 2;
        const bar1 = new THREE.Mesh(new THREE.BoxGeometry(ps.r * 1.75, 0.008, 0.021), matBilletAlum);
        const bar2 = new THREE.Mesh(new THREE.BoxGeometry(0.008, ps.r * 1.75, 0.021), matBilletAlum);
        const centerBolt = new THREE.Mesh(new THREE.CylinderGeometry(0.010, 0.010, 0.024, 6), matRossoWrinkle);
        centerBolt.rotation.x = Math.PI / 2;
        pGrp.add(wheel, bar1, bar2, centerBolt);
        v8ShakeGroup.add(pGrp);
        rotatingPulleys.push({ mesh: pGrp, ratio: ps.ratio, dir: ps.dir });
    }

    // Serpentine belt loop connecting crank, tensioner, water pump & alternator
    const beltCurve = new THREE.CatmullRomCurve3([
        v8Local(0.0, 0.425, 0.725),
        v8Local(0.19, 0.475, 0.725),
        v8Local(0.19, 0.525, 0.725),
        v8Local(0.0, 0.615, 0.725),
        v8Local(-0.17, 0.535, 0.725),
        v8Local(-0.17, 0.485, 0.725)
    ], true);
    const beltGeo = new THREE.TubeGeometry(beltCurve, 32, 0.007, 6, true);
    const beltMesh = new THREE.Mesh(beltGeo, matBeltRubber);
    v8ShakeGroup.add(beltMesh);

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

    // Forged Billet Aluminum Front Strut-Tower Bar
    const frontStrutBar = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.88, 12), matBilletAlum);
    frontStrutBar.rotation.z = Math.PI / 2;
    frontStrutBar.position.set(0, 0.605, -1.14);
    frunkBayGroup.add(frontStrutBar);
    for (const sx of [-0.43, 0.43]) {
        const towerMount = new THREE.Mesh(new THREE.CylinderGeometry(0.034, 0.040, 0.04, 14), matDarkAnodized);
        towerMount.position.set(sx, 0.59, -1.14);
        frunkBayGroup.add(towerMount);
    }

    // Yellow Chassis Spec / Warning Decal Plate along rear frunk cowl bulkhead
    const warningPlate = new THREE.Mesh(new THREE.PlaneGeometry(0.46, 0.11), matWarningDecal);
    warningPlate.position.set(0, 0.54, -1.072);
    warningPlate.rotation.x = -0.35;
    frunkBayGroup.add(warningPlate);

    // Sovereign Leather & Carbon Weekend Bag (maxY ~ 0.495m < fronthood_liner 0.58m)
    const bagGroup = new THREE.Group();
    bagGroup.name = 'frunkWeekendBag';
    bagGroup.position.set(-0.14, 0.42, -1.43);
    bagGroup.rotation.y = 0.08;
    const bagBody = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.13, 0.24), matWeekendBag);
    const bagCarbonStripe = new THREE.Mesh(new THREE.BoxGeometry(0.324, 0.032, 0.244), matCarbonBay);
    const bagHandleL = new THREE.Mesh(new THREE.TorusGeometry(0.04, 0.007, 8, 14, Math.PI), matDarkAnodized);
    bagHandleL.position.set(0, 0.065, -0.05);
    const bagHandleR = new THREE.Mesh(new THREE.TorusGeometry(0.04, 0.007, 8, 14, Math.PI), matDarkAnodized);
    bagHandleR.position.set(0, 0.065, 0.05);
    bagGroup.add(bagBody, bagCarbonStripe, bagHandleL, bagHandleR);
    frunkBayGroup.add(bagGroup);

    // Track-Day Racing Helmet (maxY ~ 0.535m < fronthood_liner 0.58m)
    const helmetGroup = new THREE.Group();
    helmetGroup.name = 'frunkRacingHelmet';
    helmetGroup.position.set(0.21, 0.445, -1.45);
    helmetGroup.rotation.y = -0.32;
    const helmetDome = new THREE.Mesh(new THREE.SphereGeometry(0.095, 20, 16), matHelmetShell);
    helmetDome.scale.set(0.95, 0.92, 1.12);
    const helmetChin = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.065, 0.09), matHelmetShell);
    helmetChin.position.set(0, -0.042, -0.055);
    const helmetVisor = new THREE.Mesh(
        new THREE.CylinderGeometry(0.098, 0.100, 0.052, 18, 1, true, -Math.PI * 0.36, Math.PI * 0.72),
        matHelmetVisor
    );
    helmetVisor.rotation.y = Math.PI;
    helmetVisor.position.set(0, 0.008, -0.012);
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

    // exhaustAnchor sits at [0, 0.32, 2.26]; chrome triple tips sit at Y=0.412, Z=2.266 -> local offset (0, +0.092, +0.006)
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

        // Occlusion culling: hide all sub-meshes when decklid/frunk are closed
        engineBayGroup.visible = Math.abs(rearAngle) > 0.02;
        frunkBayGroup.visible = Math.abs(frontAngle) > 0.02;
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
            // Crisp exhaust flame crackle on hard upshift or rev-matched downshift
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

        // 4. Titanium Inconel exhaust header thermal glow (even updated gently for continuous heat memory)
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

        // Crank/Cam/Alternator Serpentine Pulley rotation proportional to RPM (rad/s)
        const crankOmega = (safeRpm / 60.0) * Math.PI * 2.0 * 0.14;
        for (let i = 0; i < rotatingPulleys.length; i++) {
            const p = rotatingPulleys[i];
            p.mesh.rotation.z += crankOmega * p.ratio * p.dir * safeDt;
        }

        // Twin-Turbo Billet Compressor Wheel high-speed spin proportional to RPM + throttle boost
        const turboOmega = crankOmega * (2.6 + 2.4 * safeThrottle);
        for (let i = 0; i < turboWheels.length; i++) {
            turboWheels[i].rotation.z += turboOmega * safeDt;
        }

        // Torsional engine block torque rock + combustion micro-vibration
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
