/**
 * @file src/core/constants.js
 * @description Single source of truth for circuit dimensions, vehicle specs,
 * weather/graphics/drive-mode presets, GT3 rival configurations (with unified
 * driver personas), static world colliders, and generated texture paths.
 */

export const GRAVITY = 9.81;

export const CIRCUIT_CONSTANTS = Object.freeze({
    TRACK_WIDTH: 15.0,
    HALF_TRACK_WIDTH: 7.5,
    KERB_WIDTH: 1.25,
    KERB_OUTER_OFFSET: 8.75,
    BARRIER_OFFSET: 11.2,
    TOTAL_LAPS: 3,
    MAX_STEER: 0.48,

    // Pit lane & paddock layout (inside/+X side of main straight)
    PIT_WIDTH: 5.6,
    PIT_HALF_WIDTH: 2.8,
    PIT_CENTER_X: 12.6,
    PIT_WALL_X: 9.25,
    PIT_WALL_HALF_THICKNESS: 0.35,
    PIT_WALL_START_Z: 28.0,
    PIT_WALL_END_Z: -112.0,
    PIT_OUTER_BARRIER_X: 17.6,
    PIT_ENTRY_Z: 74.0,
    PIT_EXIT_Z: -174.0,
    SPEED_LIMIT_PIT_KMH: 80,

    // Lookup resolution & race sectors
    SAMPLE_COUNT: 1200,
    PIT_SAMPLE_COUNT: 160,
    SECTOR_COUNT: 3,
    SECTOR_FRACTIONS: Object.freeze([0.0, 0.34, 0.68]),

    // Start grid & entity dimensions
    START_LINE_Z: 0.0,
    PLAYER_SPAWN: Object.freeze({ x: 0.0, y: 0.0, z: 40.0, yaw: 0.0 }),
    WALKER_SPAWN_OFFSET: Object.freeze({ x: -1.75, y: 0.0, z: -0.15 }),
    DOOR_OFFSET: Object.freeze({ x: -1.05, y: 0.0, z: -0.15 }),
    CAR_COLLISION_RADIUS: 1.35,
    WALKER_RADIUS: 0.42,
    TERRAIN_BLEND_OUTER: 43.2
});

export const VEHICLE_SPECS = Object.freeze({
    mass: 1485,
    Iz: 2450,
    wheelbase: 2.650,
    lf: 1.155,
    lr: 1.495,
    trackWidth: 1.672,
    wheelRadius: 0.358,
    cgHeight: 0.42,
    halfWidth: 1.02,
    halfLength: 2.28,
    gearRatios: Object.freeze([0, 3.08, 2.18, 1.63, 1.29, 1.03, 0.84, 0.69]),
    finalDrive: 4.10,
    idleRpm: 950,
    redlineRpm: 8850,
    pivots: Object.freeze({
        FL: Object.freeze([-0.843, 0.358, -1.155]),
        FR: Object.freeze([ 0.829, 0.361, -1.155]),
        RL: Object.freeze([-0.821, 0.358,  1.495]),
        RR: Object.freeze([ 0.824, 0.358,  1.496])
    }),
    engineHoodPivot: Object.freeze([0, 0.95, 0.46]),
    frontHoodPivot: Object.freeze([0, 0.81, -0.86]),
    exhaustFlamesPos: Object.freeze([0, 0.32, 2.26]),
    cockpitEyePos: Object.freeze([-0.346, 1.045, 0.068]),
    steeringWheelPos: Object.freeze([-0.346, 0.7989, -0.3457]),
    visualSteerScale: 1.65
});

export const STATIC_COLLIDERS = Object.freeze([
    Object.freeze({ id: 'grandstand_main',    type: 'building', minX: -36.5, maxX: -19.2, minZ: -102.0, maxZ: -18.0 }),
    Object.freeze({ id: 'pit_garages_complex', type: 'building', minX: 18.2,  maxX: 29.0,  minZ: -112.0, maxZ: 28.0 }),
    Object.freeze({ id: 'gantry_pillar_left',  type: 'building', minX: -10.6, maxX: -9.1,  minZ: -0.7,   maxZ: 0.7 }),
    Object.freeze({ id: 'gantry_pillar_right', type: 'building', minX: 8.9,   maxX: 9.6,   minZ: -0.7,   maxZ: 0.7 })
]);

export const GENERATED_TEXTURES = Object.freeze({
    carbon: Object.freeze({
        diff: 'lib/textures/generated/carbon_diff.png',
        nor: 'lib/textures/generated/carbon_nor.png',
        rough: 'lib/textures/generated/carbon_rough.png'
    }),
    flake: Object.freeze({
        nor: 'lib/textures/generated/flake_nor.png'
    }),
    alcantara: Object.freeze({
        diff: 'lib/textures/generated/alcantara_diff.png',
        nor: 'lib/textures/generated/alcantara_nor.png',
        rough: 'lib/textures/generated/alcantara_rough.png'
    }),
    suit: Object.freeze({
        diff: 'lib/textures/generated/suit_diff.png',
        nor: 'lib/textures/generated/suit_nor.png',
        rough: 'lib/textures/generated/suit_rough.png'
    }),
    puddleMask: 'lib/textures/generated/puddle_mask.png',
    kerb: Object.freeze({
        diff: 'lib/textures/generated/kerb_diff.png',
        nor: 'lib/textures/generated/kerb_nor.png',
        rough: 'lib/textures/generated/kerb_rough.png'
    }),
    foliageLeaf: Object.freeze({
        diff: 'lib/textures/generated/foliage_leaf_diff.png'
    }),
    bark: Object.freeze({
        diff: 'lib/textures/generated/bark_diff.png',
        nor: 'lib/textures/generated/bark_nor.png'
    }),
    rotor: Object.freeze({
        diff: 'lib/textures/generated/rotor_diff.png',
        nor: 'lib/textures/generated/rotor_nor.png',
        rough: 'lib/textures/generated/rotor_rough.png'
    })
});

export const WEATHER_PRESETS = Object.freeze({
    day: Object.freeze({
        id: 'day',
        label: 'Clear Day',
        hdri: 'lib/puresky_2k.hdr',
        envIntensity: 1.08,
        exposure: 1.06,
        sunAzimuth: 140,
        sunElevation: 52,
        sunDir: Object.freeze([0.396, 0.788, -0.472]),
        sunColor: 0xfff5e4,
        sunIntensity: 3.05,
        hemiSkyColor: 0xd9ecff,
        hemiGroundColor: 0x2c3829,
        hemiIntensity: 0.48,
        fogColor: 0xa0b9d4,
        fogDensity: 0.00038,
        skyTint: 0xffffff,
        wetness: 0.0,
        rainIntensity: 0.0,
        gripMultiplier: 1.00,
        headlightsOn: false,
        trackLightsOn: false
    }),
    sunset: Object.freeze({
        id: 'sunset',
        label: 'Golden Sunset',
        hdri: 'lib/sunset_2k.hdr',
        envIntensity: 1.26,
        exposure: 0.98,
        sunAzimuth: 242,
        sunElevation: 6.8,
        sunDir: Object.freeze([-0.876, 0.118, -0.467]),
        sunColor: 0xff7e2c,
        sunIntensity: 3.15,
        hemiSkyColor: 0x6278b4,
        hemiGroundColor: 0x261712,
        hemiIntensity: 0.44,
        fogColor: 0x6f4742,
        fogDensity: 0.00040,
        skyTint: 0xffc694,
        wetness: 0.30,
        rainIntensity: 0.0,
        gripMultiplier: 0.98,
        headlightsOn: true,
        trackLightsOn: true
    }),
    night: Object.freeze({
        id: 'night',
        label: 'Midnight Circuit',
        hdri: 'lib/night_2k.hdr',
        envIntensity: 0.48,
        exposure: 1.08,
        sunAzimuth: 210,
        sunElevation: 28,
        sunDir: Object.freeze([-0.441, 0.469, -0.765]),
        sunColor: 0x8fb0e8,
        sunIntensity: 0.68,
        hemiSkyColor: 0x243b66,
        hemiGroundColor: 0x0c111b,
        hemiIntensity: 0.36,
        fogColor: 0x091326,
        fogDensity: 0.00105,
        skyTint: 0x3b588c,
        wetness: 0.24,
        rainIntensity: 0.0,
        gripMultiplier: 0.95,
        headlightsOn: true,
        trackLightsOn: true
    }),
    rain: Object.freeze({
        id: 'rain',
        label: 'Storm Rain',
        hdri: 'lib/puresky_2k.hdr',
        envIntensity: 0.50,
        exposure: 0.90,
        sunAzimuth: 155,
        sunElevation: 34,
        sunDir: Object.freeze([0.350, 0.559, -0.751]),
        sunColor: 0x9cb0c9,
        sunIntensity: 0.72,
        hemiSkyColor: 0x62738a,
        hemiGroundColor: 0x171e27,
        hemiIntensity: 0.42,
        fogColor: 0x384658,
        fogDensity: 0.00142,
        skyTint: 0x425268,
        wetness: 0.94,
        rainIntensity: 1.0,
        gripMultiplier: 0.78,
        headlightsOn: true,
        trackLightsOn: true
    })
});

export const GRAPHICS_PRESETS = Object.freeze({
    overdrive: Object.freeze({
        id: 'overdrive', label: 'OVERDRIVE',
        dpr: 2.0, maxDpr: 2.0, minDpr: 1.5, dynamicRes: false,
        bloom: true, smaa: true, speedFx: true, cinemaGrade: true,
        realtimeReflections: true, cubeSize: 512,
        roadReflections: true, planarScale: 0.72,
        liveMirrors: 'ultra', rainQuality: 'ultra',
        grassDensity: 1.0, postMode: 'full',
        shadows: true, shadowSize: 4096, shadowMapSize: 4096, shadowRateHz: 60,
        treeOuterVisible: true, treeDensity: 1.0,
        crowdDensity: 1.0, crowdDrawDist: 450,
        aiCount: 4, rainScale: 1.8, cameraFar: 2600,
        fpsCap: 0, cpuMode: 'full', cockpitHudHz: 60
    }),
    god: Object.freeze({
        id: 'god', label: 'GOD',
        dpr: 1.5, maxDpr: 2.0, minDpr: 1.25, dynamicRes: false,
        bloom: true, smaa: true, speedFx: true, cinemaGrade: true,
        realtimeReflections: true, cubeSize: 256,
        roadReflections: true, planarScale: 0.42,
        liveMirrors: 'high', rainQuality: 'high',
        grassDensity: 1.0, postMode: 'full',
        shadows: true, shadowSize: 2048, shadowMapSize: 2048, shadowRateHz: 30,
        treeOuterVisible: true, treeDensity: 1.0,
        crowdDensity: 1.0, crowdDrawDist: 380,
        aiCount: 4, rainScale: 1.0, cameraFar: 2200,
        fpsCap: 0, cpuMode: 'full', cockpitHudHz: 30
    }),
    ultra: Object.freeze({
        id: 'ultra', label: 'ULTRA',
        dpr: 1.5, maxDpr: 1.5, minDpr: 1.0, dynamicRes: false,
        bloom: true, smaa: true, speedFx: true, cinemaGrade: true,
        realtimeReflections: false, cubeSize: 256,
        roadReflections: false, planarScale: 0.36,
        liveMirrors: 'high', rainQuality: 'high',
        grassDensity: 0.75, postMode: 'full',
        shadows: true, shadowSize: 2048, shadowMapSize: 2048, shadowRateHz: 60,
        treeOuterVisible: true, treeDensity: 1.0,
        crowdDensity: 1.0, crowdDrawDist: 320,
        aiCount: 4, rainScale: 1.0, cameraFar: 2200,
        fpsCap: 0, cpuMode: 'full', cockpitHudHz: 30
    }),
    high: Object.freeze({
        id: 'high', label: 'HIGH',
        dpr: 1.25, maxDpr: 1.35, minDpr: 0.90, dynamicRes: true,
        bloom: true, smaa: true, speedFx: true, cinemaGrade: false,
        realtimeReflections: false, cubeSize: 256,
        roadReflections: false, planarScale: 0.36,
        liveMirrors: 'high', rainQuality: 'high',
        grassDensity: 0.50, postMode: 'full',
        shadows: true, shadowSize: 1024, shadowMapSize: 1024, shadowRateHz: 30,
        treeOuterVisible: true, treeDensity: 1.0,
        crowdDensity: 1.0, crowdDrawDist: 240,
        aiCount: 4, rainScale: 1.0, cameraFar: 1600,
        fpsCap: 60, cpuMode: 'full', cockpitHudHz: 20
    }),
    medium: Object.freeze({
        id: 'medium', label: 'MED',
        dpr: 1.0, maxDpr: 1.0, minDpr: 0.72, dynamicRes: true,
        bloom: false, smaa: false, speedFx: true, cinemaGrade: false,
        realtimeReflections: false, cubeSize: 256,
        roadReflections: false, planarScale: 0.36,
        liveMirrors: 'high', rainQuality: 'medium',
        grassDensity: 0.25, postMode: 'lite',
        shadows: true, shadowSize: 1024, shadowMapSize: 1024, shadowRateHz: 30,
        treeOuterVisible: false, treeDensity: 0.65,
        crowdDensity: 0.65, crowdDrawDist: 175,
        aiCount: 4, rainScale: 0.55, cameraFar: 1600,
        fpsCap: 60, cpuMode: 'full', cockpitHudHz: 20
    }),
    low: Object.freeze({
        id: 'low', label: 'LOW',
        dpr: 0.75, maxDpr: 0.80, minDpr: 0.55, dynamicRes: true,
        bloom: false, smaa: false, speedFx: false, cinemaGrade: false,
        realtimeReflections: false, cubeSize: 256,
        roadReflections: false, planarScale: 0.36,
        liveMirrors: 'off', rainQuality: 'low',
        grassDensity: 0.0, postMode: 'direct',
        shadows: false, shadowSize: 0, shadowMapSize: 512, shadowRateHz: 20,
        treeOuterVisible: false, treeDensity: 0.35,
        crowdDensity: 0.30, crowdDrawDist: 120,
        aiCount: 2, rainScale: 0.25, cameraFar: 1200,
        fpsCap: 60, cpuMode: 'eco', cockpitHudHz: 10
    }),
    potato: Object.freeze({
        id: 'potato', label: 'POTATO',
        dpr: 0.60, maxDpr: 0.65, minDpr: 0.50, dynamicRes: true,
        bloom: false, smaa: false, speedFx: false, cinemaGrade: false,
        realtimeReflections: false, cubeSize: 256,
        roadReflections: false, planarScale: 0.36,
        liveMirrors: 'off', rainQuality: 'low',
        grassDensity: 0.0, postMode: 'direct',
        shadows: false, shadowSize: 0, shadowMapSize: 512, shadowRateHz: 20,
        treeOuterVisible: false, treeDensity: 0.0,
        crowdDensity: 0.0, crowdDrawDist: 0,
        aiCount: 0, rainScale: 0.25, cameraFar: 850,
        fpsCap: 60, cpuMode: 'eco', cockpitHudHz: 0
    })
});

export const DRIVE_MODES = Object.freeze({
    strada: Object.freeze({
        id: 'strada', label: 'STRADA',
        description: 'Maximum traction control, smooth shifts, and active yaw stability.',
        tc: 0.90, abs: 0.95, esc: 0.85, driftAssist: 0.0,
        torqueMult: 0.86, shiftRpm: 7200, downshiftRpm: 2600,
        rearGripScale: 1.04, steerSpeedScale: 0.88, exhaustPopProb: 0.25, badgeColor: '#10b981'
    }),
    sport: Object.freeze({
        id: 'sport', label: 'SPORT',
        description: 'Balanced road-track calibration with progressive slip tolerance.',
        tc: 0.55, abs: 0.85, esc: 0.45, driftAssist: 0.15,
        torqueMult: 1.00, shiftRpm: 8250, downshiftRpm: 3300,
        rearGripScale: 1.00, steerSpeedScale: 1.00, exhaustPopProb: 0.75, badgeColor: '#f59e0b'
    }),
    corsa: Object.freeze({
        id: 'corsa', label: 'CORSA',
        description: 'Full 720 PS track attack mapping, crisp shifts, minimal intervention.',
        tc: 0.18, abs: 0.70, esc: 0.12, driftAssist: 0.0,
        torqueMult: 1.08, shiftRpm: 8650, downshiftRpm: 4200,
        rearGripScale: 1.05, steerSpeedScale: 1.12, exhaustPopProb: 1.00, badgeColor: '#dc2626'
    }),
    drift: Object.freeze({
        id: 'drift', label: 'DRIFT',
        description: 'TC off, loosened rear grip balance, and active counter-steer hold.',
        tc: 0.0, abs: 0.45, esc: 0.0, driftAssist: 0.82,
        torqueMult: 1.05, shiftRpm: 8500, downshiftRpm: 3800,
        rearGripScale: 0.74, steerSpeedScale: 1.22, exhaustPopProb: 1.00, badgeColor: '#38bdf8'
    })
});

export const RIVAL_CONFIGS = Object.freeze([
    Object.freeze({
        id: 'rival_1',
        name: 'Lorenzo Vance',
        team: 'Scuderia Vittoria',
        number: 16,
        color: 0x0e2f7a,       // Blu Tour de France
        accentColor: 0xfacc15,
        skill: 0.96,
        lineOffset: -1.2,
        aggression: 0.78,
        gridSlot: Object.freeze({ position: 1, x: -2.8, y: 0.0, z: 10.0, yaw: 0.0 }),
        persona: Object.freeze({ wetSkill: 0.96, consistency: 0.98, brakeConf: 1.03, draftGain: 1.05, defendTendency: 0.72, helmetColor: 0xfacc15, helmetStripe: 0x0e2f7a })
    }),
    Object.freeze({
        id: 'rival_2',
        name: 'Elena Rostova',
        team: 'Apex Nord Racing',
        number: 7,
        color: 0xd99b06,       // Giallo Modena
        accentColor: 0x18181b,
        skill: 0.92,
        lineOffset: 1.2,
        aggression: 0.68,
        gridSlot: Object.freeze({ position: 2, x: 2.8, y: 0.0, z: 18.0, yaw: 0.0 }),
        persona: Object.freeze({ wetSkill: 1.04, consistency: 0.99, brakeConf: 0.99, draftGain: 1.00, defendTendency: 0.80, helmetColor: 0xf8fafc, helmetStripe: 0xd97706 })
    }),
    Object.freeze({
        id: 'rival_3',
        name: 'Marcus Sato',
        team: 'Kurogane GT',
        number: 88,
        color: 0x053b21,       // Verde British
        accentColor: 0xe5e7eb,
        skill: 0.89,
        lineOffset: -0.5,
        aggression: 0.84,
        gridSlot: Object.freeze({ position: 3, x: -2.8, y: 0.0, z: 26.0, yaw: 0.0 }),
        persona: Object.freeze({ wetSkill: 0.93, consistency: 0.94, brakeConf: 1.06, draftGain: 1.08, defendTendency: 0.58, helmetColor: 0xe5e7eb, helmetStripe: 0xdc2626 })
    }),
    Object.freeze({
        id: 'rival_4',
        name: 'Julian Mercer',
        team: 'Sterling Motorsport',
        number: 23,
        color: 0xf1f5f9,       // Bianco Fuji
        accentColor: 0xdc2626,
        skill: 0.85,
        lineOffset: 1.8,
        aggression: 0.58,
        gridSlot: Object.freeze({ position: 4, x: 2.8, y: 0.0, z: 33.0, yaw: 0.0 }),
        persona: Object.freeze({ wetSkill: 0.91, consistency: 0.97, brakeConf: 0.96, draftGain: 0.98, defendTendency: 0.48, helmetColor: 0xdc2626, helmetStripe: 0xf8fafc })
    })
]);
