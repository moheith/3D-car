/**
 * @file src/physics.js
 * @description Semi-Implicit 2-DOF Pacejka Bicycle + 4-Wheel Dynamic Load Transfer
 * Vehicle Physics Solver for Apex Sovereign GT.
 *
 * Implements `VehiclePhysicsContract` from `src/contracts.js`:
 * - Zero per-frame heap allocations inside `step()`
 * - Smooth dt-independent exponential damping (`1 - Math.exp(-k * dt)`)
 * - Surface-aware grip & rolling resistance (`Crr = 0.015` on dry asphalt)
 * - Weather grip scaling & DRIVE_MODES (TC, ABS, ESC, Drift Assist)
 * - 7-Speed DCT Auto & Manual Sequential shifting with rev-matched downshift blips & Reverse (-1)
 * - Speed-sensitive steering curve & Gamepad API analog polling
 * - Continuous ground elevation + road slope alignment on `carRoot` and suspension pitch/roll on `carChassis`
 * - Elastic tangential scrape + speed scrub collision response emitting `SIM_EVENTS.COLLISION`
 */

import {
    CIRCUIT_CONSTANTS,
    VEHICLE_SPECS,
    WEATHER_PRESETS,
    DRIVE_MODES,
    queryTrackSurface,
    getTerrainHeight,
    resolveObstacleCollision,
    SIM_EVENTS,
    SimBus
} from './contracts.js';

const GRAVITY = 9.81;
const BASE_CRR = 0.015;
const REVERSE_RATIO = 3.25;
const DRIVETRAIN_EFF = 0.90;
const AERO_DRAG_COEFF = 0.46;
const AERO_DOWNFORCE_COEFF = 0.58;
const MAX_FORWARD_SPEED = 98.0;  // ~352 km/h physical limiter
const MAX_REVERSE_SPEED = -16.5; // ~59 km/h reverse limit
const FRONT_WEIGHT_SHARE = 0.44;
const REAR_WEIGHT_SHARE = 0.56;
const CG_LF = VEHICLE_SPECS.wheelbase * REAR_WEIGHT_SHARE; // 1.484m CG -> front axle
const CG_LR = VEHICLE_SPECS.wheelbase * FRONT_WEIGHT_SHARE; // 1.166m CG -> rear axle

const SURFACE_PROPS = Object.freeze({
    asphalt: Object.freeze({ grip: 1.00, rollMult: 1.0,  viscousDrag: 0.0 }),
    pit:     Object.freeze({ grip: 0.95, rollMult: 1.05, viscousDrag: 0.0 }),
    kerb:    Object.freeze({ grip: 0.90, rollMult: 1.45, viscousDrag: 0.25 }),
    grass:   Object.freeze({ grip: 0.65, rollMult: 6.50, viscousDrag: 1.35 }),
    gravel:  Object.freeze({ grip: 0.58, rollMult: 13.5, viscousDrag: 3.40 })
});

function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
}

function expAlpha(rate, dt) {
    return 1.0 - Math.exp(-rate * dt);
}

function applyDeadzone(val, dz = 0.08) {
    const absV = Math.abs(val);
    if (absV <= dz) return 0.0;
    const norm = (absV - dz) / (1.0 - dz);
    return Math.sign(val) * norm;
}

/**
 * 3.9L Twin-Turbo V8 torque curve (Nm).
 * 520 Nm @ 1500 rpm, 770 Nm plateau 3000-6800 rpm, smooth taper toward 8850 rpm limiter.
 * @param {number} rpm
 * @returns {number}
 */
function sampleEngineTorque(rpm) {
    if (rpm < 950) return 420;
    if (rpm < 1500) return 440 + ((rpm - 950) / 550) * 80;
    if (rpm < 3000) return 520 + ((rpm - 1500) / 1500) * 250;
    if (rpm < 6800) return 770;
    if (rpm < 8350) return 770 - ((rpm - 6800) / 1550) * 145;
    if (rpm < VEHICLE_SPECS.redlineRpm) {
        return Math.max(0, 625 * (1.0 - (rpm - 8350) / (VEHICLE_SPECS.redlineRpm - 8350)));
    }
    return 0;
}

/**
 * Calibrated Pacejka Magic Formula lateral tire force (N) with subtle load sensitivity.
 * Peak dry asphalt mu ~ 1.28-1.34 so cornering is crisp without artificial 1.8G spikes.
 * @param {number} alpha - Slip angle (rad)
 * @param {number} Fz - Wheel vertical load (N)
 * @param {number} mu - Peak friction coefficient
 * @returns {number}
 */
function pacejkaLateral(alpha, Fz, mu) {
    const B = 13.5;
    const C = 1.42;
    const E = 0.25;
    const loadRatio = Fz / 3650.0;
    const loadSens = clamp(1.06 - 0.06 * loadRatio, 0.84, 1.08);
    const D = mu * loadSens * Fz;
    const Ba = B * alpha;
    const phi = Ba - E * (Ba - Math.atan(Ba));
    return -D * Math.sin(C * Math.atan(phi));
}

/**
 * Creates the vehicle physics solver matching `VehiclePhysicsContract`.
 * @param {typeof SimBus} [simBus=SimBus]
 */
export function createVehiclePhysics(simBus = SimBus) {
    const bus = simBus || SimBus;

    // Reusable zero-GC surface result initialized immediately
    const initialSurface = queryTrackSurface(
        CIRCUIT_CONSTANTS.PLAYER_SPAWN.x,
        CIRCUIT_CONSTANTS.PLAYER_SPAWN.z,
        {}
    );

    /** @type {import('./contracts.js').VehiclePhysicsState & Record<string, any>} */
    const state = {
        vx: 0,
        vy: 0,
        yawRate: 0,
        speed: 0,
        speedKmh: 0,
        steerAngle: 0,
        throttle: 0,
        brake: 0,
        handbrake: 0,
        gear: 1,
        rpm: VEHICLE_SPECS.idleRpm,
        manualMode: false,
        latG: 0,
        lonG: 0,
        suspPitch: 0,
        suspRoll: 0,
        roadPitch: 0,
        roadRoll: 0,
        rearSlipAngle: 0,
        slipRatio: 0,
        screech: 0,
        wheelRoll: 0,
        isSliding: false,
        pitSpeedWarning: false,
        tcActive: false,
        absActive: false,
        escActive: false,
        driftActive: false,
        kerbVibration: 0,
        shiftTimer: 0,
        flLoad: 3640,
        frLoad: 3640,
        rlLoad: 3640,
        rrLoad: 3640,
        surface: initialSurface
    };

    // Internal solver state & pre-allocated scratch structs (zero per-frame heap allocation)
    let downshiftBlipTimer = 0;
    let reverseHoldTimer = 0;
    let absPulsePhase = 0;
    let kerbPhase = 0;
    let collisionCooldown = 0;
    let prevAx = 0;
    let prevAyInertial = 0;
    let cachedChassisRoot = null;
    let cachedChassisNode = null;

    // Edge-trigger memory for keyboard/gamepad momentary buttons
    let prevKeyM = false;
    let prevKeyShiftUp = false;
    let prevKeyShiftDown = false;
    let prevGpRB = false;
    let prevGpLB = false;
    let prevGpY = false;

    const _colOut = { collided: false, normalX: 0, normalZ: 0, penetration: 0, hitType: 'none' };
    const _gpOut = { steer: 0, throttle: 0, brake: 0, handbrake: 0, hasGamepad: false, rb: false, lb: false, y: false };
    const _gearShiftPayload = { gear: 1, prevGear: 1, rpm: VEHICLE_SPECS.idleRpm, isUpshift: false, isDownshift: false, blip: false, manualMode: false };
    const _collisionPayload = { impulse: 0, impulseNs: 0, speedKmh: 0, hitType: 'none', normalX: 0, normalZ: 0, penetration: 0 };

    function getGearRatio(gear) {
        if (gear === -1) return REVERSE_RATIO;
        const g = clamp(gear | 0, 1, VEHICLE_SPECS.gearRatios.length - 1);
        return VEHICLE_SPECS.gearRatios[g];
    }

    function emitGearShift(prevGear, nextGear, isDownshift, blip) {
        if (!bus || typeof bus.emit !== 'function') return;
        _gearShiftPayload.gear = nextGear;
        _gearShiftPayload.prevGear = prevGear;
        _gearShiftPayload.rpm = state.rpm;
        _gearShiftPayload.isUpshift = !isDownshift && nextGear > prevGear;
        _gearShiftPayload.isDownshift = isDownshift;
        _gearShiftPayload.blip = blip;
        _gearShiftPayload.manualMode = state.manualMode;
        bus.emit(SIM_EVENTS.GEAR_SHIFT, _gearShiftPayload);
    }

    function shiftUp() {
        const prev = state.gear;
        if (prev === -1) {
            state.gear = 1;
            state.shiftTimer = 0.14;
            emitGearShift(prev, 1, false, false);
            return true;
        }
        if (prev < 7) {
            state.gear = prev + 1;
            state.shiftTimer = 0.14;
            emitGearShift(prev, state.gear, false, false);
            return true;
        }
        return false;
    }

    function shiftDown() {
        const prev = state.gear;
        if (prev > 1) {
            const nextGear = prev - 1;
            const nextRatio = getGearRatio(nextGear) * VEHICLE_SPECS.finalDrive;
            const wheelOmega = Math.abs(state.vx) / VEHICLE_SPECS.wheelRadius;
            const predictedRpm = (wheelOmega * nextRatio * 60.0) / (Math.PI * 2.0);
            // Prevent catastrophic mechanical over-rev on manual downshift
            if (state.manualMode && predictedRpm > VEHICLE_SPECS.redlineRpm + 350) {
                return false;
            }
            state.gear = nextGear;
            state.shiftTimer = 0.13;
            downshiftBlipTimer = 0.16;
            state.rpm = clamp(Math.max(state.rpm, predictedRpm + 750), VEHICLE_SPECS.idleRpm, VEHICLE_SPECS.redlineRpm);
            emitGearShift(prev, nextGear, true, true);
            return true;
        }
        if (prev === 1 && state.manualMode && Math.abs(state.vx) < 2.2) {
            state.gear = -1;
            state.shiftTimer = 0.16;
            emitGearShift(1, -1, true, false);
            return true;
        }
        return false;
    }

    function toggleManualMode(force) {
        state.manualMode = (typeof force === 'boolean') ? force : !state.manualMode;
        return state.manualMode;
    }

    function pollGamepad(out) {
        out.steer = 0;
        out.throttle = 0;
        out.brake = 0;
        out.handbrake = 0;
        out.hasGamepad = false;
        out.rb = false;
        out.lb = false;
        out.y = false;

        if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') {
            return out;
        }
        let pads;
        try {
            pads = navigator.getGamepads();
        } catch {
            return out;
        }
        if (!pads) return out;

        for (let i = 0; i < pads.length; i++) {
            const gp = pads[i];
            if (!gp || !gp.connected) continue;
            out.hasGamepad = true;
            const ax0 = gp.axes && gp.axes.length > 0 ? gp.axes[0] : 0;
            const rawSteer = -applyDeadzone(ax0, 0.08);
            // Slightly progressive non-linear curve for fine high-speed control
            out.steer = Math.sign(rawSteer) * (0.65 * Math.abs(rawSteer) + 0.35 * rawSteer * rawSteer);

            const btns = gp.buttons;
            if (btns && btns.length > 0) {
                out.throttle = btns[7] ? clamp(btns[7].value || (btns[7].pressed ? 1 : 0), 0, 1) : 0;
                out.brake = btns[6] ? clamp(btns[6].value || (btns[6].pressed ? 1 : 0), 0, 1) : 0;
                out.handbrake = (btns[0] && btns[0].pressed) || (btns[1] && btns[1].pressed) ? 1.0 : 0.0;
                out.rb = Boolean(btns[5] && btns[5].pressed);
                out.lb = Boolean(btns[4] && btns[4].pressed);
                out.y = Boolean(btns[3] && btns[3].pressed);
            }
            break;
        }
        return out;
    }

    function resolveChassisNode(carRoot) {
        if (!carRoot) return null;
        if (carRoot === cachedChassisRoot && cachedChassisNode) return cachedChassisNode;
        cachedChassisRoot = carRoot;
        if (carRoot.userData && carRoot.userData.carChassis) {
            cachedChassisNode = carRoot.userData.carChassis;
            return cachedChassisNode;
        }
        if (typeof carRoot.getObjectByName === 'function') {
            cachedChassisNode = carRoot.getObjectByName('carChassis') || null;
            return cachedChassisNode;
        }
        cachedChassisNode = null;
        return null;
    }

    function reset(carRoot, spawn = CIRCUIT_CONSTANTS.PLAYER_SPAWN) {
        const sx = spawn && typeof spawn.x === 'number' ? spawn.x : CIRCUIT_CONSTANTS.PLAYER_SPAWN.x;
        const sz = spawn && typeof spawn.z === 'number' ? spawn.z : CIRCUIT_CONSTANTS.PLAYER_SPAWN.z;
        const sYaw = spawn && typeof spawn.yaw === 'number' ? spawn.yaw : CIRCUIT_CONSTANTS.PLAYER_SPAWN.yaw;

        queryTrackSurface(sx, sz, state.surface);
        const sy = (spawn && typeof spawn.y === 'number' && spawn.y !== 0) ? spawn.y : state.surface.groundY;

        if (carRoot) {
            if (carRoot.position && typeof carRoot.position.set === 'function') {
                carRoot.position.set(sx, sy, sz);
            } else if (carRoot.position) {
                carRoot.position.x = sx;
                carRoot.position.y = sy;
                carRoot.position.z = sz;
            }
            if (carRoot.rotation) {
                carRoot.rotation.order = 'YXZ';
                if (typeof carRoot.rotation.set === 'function') {
                    carRoot.rotation.set(0, sYaw, 0);
                } else {
                    carRoot.rotation.x = 0;
                    carRoot.rotation.y = sYaw;
                    carRoot.rotation.z = 0;
                }
            }
            const chassis = resolveChassisNode(carRoot);
            if (chassis && chassis.rotation) {
                chassis.rotation.x = 0;
                chassis.rotation.z = 0;
            }
        }

        state.vx = 0;
        state.vy = 0;
        state.yawRate = 0;
        state.speed = 0;
        state.speedKmh = 0;
        state.steerAngle = 0;
        state.throttle = 0;
        state.brake = 0;
        state.handbrake = 0;
        state.shiftTimer = 0;
        state.gear = 1;
        state.rpm = VEHICLE_SPECS.idleRpm;
        state.latG = 0;
        state.lonG = 0;
        state.suspPitch = 0;
        state.suspRoll = 0;
        state.roadPitch = 0;
        state.roadRoll = 0;
        state.rearSlipAngle = 0;
        state.slipRatio = 0;
        state.screech = 0;
        state.wheelRoll = 0;
        state.isSliding = false;
        state.pitSpeedWarning = false;
        state.tcActive = false;
        state.absActive = false;
        state.escActive = false;
        state.driftActive = false;
        state.kerbVibration = 0;

        downshiftBlipTimer = 0;
        reverseHoldTimer = 0;
        absPulsePhase = 0;
        kerbPhase = 0;
        collisionCooldown = 0;
        prevAx = 0;
        prevAyInertial = 0;

        const staticWeight = VEHICLE_SPECS.mass * GRAVITY;
        const staticFront = staticWeight * FRONT_WEIGHT_SHARE * 0.5;
        const staticRear = staticWeight * REAR_WEIGHT_SHARE * 0.5;
        state.flLoad = staticFront;
        state.frLoad = staticFront;
        state.rlLoad = staticRear;
        state.rrLoad = staticRear;

        if (bus && typeof bus.emit === 'function') {
            bus.emit(SIM_EVENTS.CAR_RESET, { x: sx, y: sy, z: sz, yaw: sYaw });
        }
    }

    function step(dt, keys, carRoot, dynamicObstacles = null) {
        if (!(dt > 0) || !carRoot) return;
        const safeDt = Math.min(dt, 0.05);

        const simState = bus && typeof bus.getState === 'function' ? bus.getState() : null;
        const weatherKey = (simState && simState.weather) || 'day';
        const modeKey = (simState && simState.driveMode) || 'sport';
        const weatherPreset = WEATHER_PRESETS[weatherKey] || WEATHER_PRESETS.day;
        const mode = DRIVE_MODES[modeKey] || DRIVE_MODES.sport;

        // 1. Poll Keyboard + Gamepad Inputs & Momentary Triggers
        const k = keys || {};
        const keyW = Boolean(k.w || k.W || k.ArrowUp || k.up);
        const keyS = Boolean(k.s || k.S || k.ArrowDown || k.down);
        const keyA = Boolean(k.a || k.A || k.ArrowLeft || k.left);
        const keyD = Boolean(k.d || k.D || k.ArrowRight || k.right);
        const keySpace = Boolean(k.space || k.Space || k.handbrake);
        const keyM = Boolean(k.m || k.M);
        const keyUp = Boolean(k.shiftUp || k.e || k.E);
        const keyDown = Boolean(k.shiftDown || k.q || k.Q);

        const gp = pollGamepad(_gpOut);

        if ((keyM && !prevKeyM) || (gp.y && !prevGpY)) {
            toggleManualMode();
        }
        prevKeyM = keyM;
        prevGpY = gp.y;

        if ((keyUp && !prevKeyShiftUp) || (gp.rb && !prevGpRB)) {
            shiftUp();
        }
        prevKeyShiftUp = keyUp;
        prevGpRB = gp.rb;

        if ((keyDown && !prevKeyShiftDown) || (gp.lb && !prevGpLB)) {
            shiftDown();
        }
        prevKeyShiftDown = keyDown;
        prevGpLB = gp.lb;

        // Determine gas/brake/reverse intent
        const gasInput = Math.max(keyW ? 1.0 : 0.0, gp.throttle);
        const brkRevInput = Math.max(keyS ? 1.0 : 0.0, gp.brake);
        const hbInput = Math.max(keySpace ? 1.0 : 0.0, gp.handbrake);

        let targetThrottle = 0.0;
        let targetBrake = 0.0;

        if (state.manualMode) {
            if (state.gear === -1) {
                if (state.vx > 0.6) {
                    targetBrake = brkRevInput > 0 ? brkRevInput : gasInput;
                } else {
                    targetThrottle = gasInput;
                    targetBrake = brkRevInput;
                }
            } else {
                targetThrottle = gasInput;
                targetBrake = brkRevInput;
            }
        } else {
            // Automatic DCT with seamless Reverse (-1) engagement
            if (state.gear === -1) {
                if (gasInput > 0.05) {
                    if (state.vx < -0.35) {
                        targetBrake = gasInput;
                    } else {
                        const prevG = state.gear;
                        state.gear = 1;
                        emitGearShift(prevG, 1, false, false);
                        targetThrottle = gasInput;
                    }
                } else if (brkRevInput > 0.05) {
                    targetThrottle = brkRevInput;
                } else if (Math.abs(state.vx) < 0.22) {
                    state.gear = 1;
                }
            } else {
                if (brkRevInput > 0.05 && state.vx <= 0.6 && gasInput <= 0.05) {
                    if (reverseHoldTimer <= 0) {
                        const prevG = state.gear;
                        state.gear = -1;
                        emitGearShift(prevG, -1, true, false);
                        targetThrottle = brkRevInput;
                    } else {
                        targetBrake = brkRevInput;
                    }
                } else {
                    targetThrottle = gasInput;
                    targetBrake = brkRevInput;
                }
            }
        }

        if (state.vx > 0.6 && brkRevInput > 0.05) {
            reverseHoldTimer = 0.06;
        } else if (reverseHoldTimer > 0) {
            reverseHoldTimer = Math.max(0, reverseHoldTimer - safeDt);
        }

        state.throttle += (targetThrottle - state.throttle) * expAlpha(14.0, safeDt);
        state.brake += (targetBrake - state.brake) * expAlpha(16.0, safeDt);
        state.handbrake += (hbInput - state.handbrake) * expAlpha(18.0, safeDt);

        // 2. Speed-Sensitive Steering Curve (+ Crisp Forza-Style Turn-In & Centering)
        const absSpeedKmh = Math.abs(state.vx) * 3.6;
        const speedShiftKmh = Math.max(0.0, absSpeedKmh - 10.0);
        const speedSteerCap = 0.026 + (CIRCUIT_CONSTANTS.MAX_STEER - 0.026) / (1.0 + Math.pow(speedShiftKmh / 34.5, 1.56));
        const baseMaxSteer = state.vx < -2.0
            ? Math.min(speedSteerCap, 0.14 + 0.20 / (1.0 + Math.pow(absSpeedKmh / 24.0, 1.4)))
            : speedSteerCap;

        let rawSteerInput = 0.0;
        if (keyA && !keyD) rawSteerInput = 1.0;
        else if (keyD && !keyA) rawSteerInput = -1.0;
        if (Math.abs(gp.steer) > 0.01) rawSteerInput = gp.steer;

        // Drift Assist virtual counter-steer bias ONLY in Drift mode (driftAssist >= 0.45) or active handbrake
        const bodyBeta = Math.atan2(state.vy, Math.max(2.5, Math.abs(state.vx)));
        const allowDriftAssist = !gp.hasGamepad && (mode.driftAssist >= 0.45 || state.handbrake > 0.25);
        const isDriftingAngle = (Math.abs(bodyBeta) > 0.05 || Math.abs(state.yawRate) > 0.45) && state.vx > 3.5;
        let targetSteer = clamp(rawSteerInput * baseMaxSteer, -baseMaxSteer, baseMaxSteer);
        if (allowDriftAssist && isDriftingAngle) {
            const assistGain = Math.max(mode.driftAssist, 0.55);
            const driftBlend = assistGain * clamp((Math.abs(bodyBeta) - 0.05) / 0.14, 0.0, 1.0);
            const desiredBeta = -rawSteerInput * 0.46; // ~26.4 deg target drift angle
            const driftCounterSteer = clamp(bodyBeta * 0.96 + (bodyBeta - desiredBeta) * 0.65, -0.54, 0.54);
            targetSteer = targetSteer * (1.0 - driftBlend) + driftCounterSteer * driftBlend;
            state.driftActive = true;
        } else {
            state.driftActive = false;
        }

        const isReturning = rawSteerInput === 0.0 && !state.driftActive;
        const isOppositeFlip = rawSteerInput !== 0.0 &&
            Math.abs(state.steerAngle) > 0.004 &&
            Math.sign(targetSteer) !== Math.sign(state.steerAngle);
        const steerRate = state.driftActive
            ? 18.0
            : (isReturning ? 36.0 : (isOppositeFlip ? 24.0 : (16.5 * mode.steerSpeedScale)));
        state.steerAngle += (targetSteer - state.steerAngle) * expAlpha(steerRate, safeDt);
        if (isReturning && Math.abs(state.steerAngle) < 0.0015) {
            state.steerAngle = 0.0;
        }

        // 3. Gearbox & Engine RPM Solver
        if (state.shiftTimer > 0) state.shiftTimer = Math.max(0, state.shiftTimer - safeDt);
        if (downshiftBlipTimer > 0) downshiftBlipTimer = Math.max(0, downshiftBlipTimer - safeDt);

        const activeRatio = getGearRatio(state.gear) * VEHICLE_SPECS.finalDrive;
        const wheelOmega = Math.abs(state.vx) / VEHICLE_SPECS.wheelRadius;
        const wheelDrivenRpm = (wheelOmega * activeRatio * 60.0) / (Math.PI * 2.0);
        const launchClutchFlare = state.throttle * (Math.abs(state.vx) < 8.0 ? 2200.0 * (1.0 - Math.abs(state.vx) / 8.0) : 650.0);
        const wheelspinFlare = state.slipRatio * 1450.0;
        const blipRpm = downshiftBlipTimer > 0 ? 750.0 * (downshiftBlipTimer / 0.16) : 0.0;

        const targetRpm = clamp(
            Math.max(VEHICLE_SPECS.idleRpm, wheelDrivenRpm + launchClutchFlare + wheelspinFlare + blipRpm),
            VEHICLE_SPECS.idleRpm,
            VEHICLE_SPECS.redlineRpm
        );
        state.rpm += (targetRpm - state.rpm) * expAlpha(downshiftBlipTimer > 0 ? 26.0 : 16.0, safeDt);

        // Automatic Dual-Clutch Shifting
        if (!state.manualMode && state.shiftTimer <= 0 && state.gear >= 1 && state.vx > 0.8) {
            if (state.rpm >= mode.shiftRpm && state.gear < 7 && state.throttle > 0.08) {
                const prev = state.gear;
                state.gear = prev + 1;
                state.shiftTimer = 0.15;
                emitGearShift(prev, state.gear, false, false);
            } else if (state.gear > 1) {
                const downThreshold = state.throttle > 0.85 ? mode.downshiftRpm + 1100 : mode.downshiftRpm;
                if (state.rpm <= downThreshold) {
                    const lowerRatio = getGearRatio(state.gear - 1) * VEHICLE_SPECS.finalDrive;
                    const predictedLowerRpm = (wheelOmega * lowerRatio * 60.0) / (Math.PI * 2.0);
                    if (predictedLowerRpm < mode.shiftRpm - 550) {
                        const prev = state.gear;
                        state.gear = prev - 1;
                        state.shiftTimer = 0.14;
                        downshiftBlipTimer = 0.16;
                        state.rpm = clamp(Math.max(state.rpm, predictedLowerRpm + 750), VEHICLE_SPECS.idleRpm, VEHICLE_SPECS.redlineRpm);
                        emitGearShift(prev, state.gear, true, true);
                    }
                }
            }
        }

        // 4. Surface Grip & Weather Calibration
        const surf = queryTrackSurface(carRoot.position.x, carRoot.position.z, state.surface);
        const surfProp = SURFACE_PROPS[surf.surfaceType] || SURFACE_PROPS.asphalt;
        const surfaceGrip = surfProp.grip * weatherPreset.gripMultiplier;
        const muFrontBase = 1.29 * surfaceGrip;
        const rearBaseline = (mode.id === 'strada' || mode.id === 'sport') ? 1.48 : (mode.id === 'corsa' ? 1.40 : 1.32);
        const muRearBase = rearBaseline * surfaceGrip * mode.rearGripScale;

        // 5. Sub-stepped Semi-Implicit 2-DOF Pacejka + 4-Wheel Dynamic Load Transfer
        const subSteps = Math.max(2, Math.ceil(safeDt / 0.010));
        const h = safeDt / subSteps;
        let lastAx = prevAx;
        let lastAyInertial = prevAyInertial;
        let yaw = carRoot.rotation ? carRoot.rotation.y : 0;

        state.tcActive = false;
        state.absActive = false;
        state.escActive = false;

        for (let s = 0; s < subSteps; s++) {
            const vAbs = Math.abs(state.vx);
            const aeroDownforce = AERO_DOWNFORCE_COEFF * state.vx * state.vx;
            const totalWeight = VEHICLE_SPECS.mass * GRAVITY + aeroDownforce;

            // Dynamic longitudinal & lateral load transfer across all 4 wheels (strictly inertial lastAx)
            const rawLoadTransferLon = (VEHICLE_SPECS.mass * lastAx * VEHICLE_SPECS.cgHeight) / VEHICLE_SPECS.wheelbase;
            const loadTransferLon = clamp(rawLoadTransferLon, -0.32 * totalWeight, 0.32 * totalWeight);
            const Fz_front = Math.max(1200.0, totalWeight * FRONT_WEIGHT_SHARE - loadTransferLon);
            const Fz_rear  = Math.max(1200.0, totalWeight * REAR_WEIGHT_SHARE + loadTransferLon);

            const loadTransferLat = (VEHICLE_SPECS.mass * lastAyInertial * VEHICLE_SPECS.cgHeight) / VEHICLE_SPECS.trackWidth;
            const dFz_lat_front = clamp(0.46 * loadTransferLat, -0.38 * Fz_front, 0.38 * Fz_front);
            const dFz_lat_rear  = clamp(0.54 * loadTransferLat, -0.38 * Fz_rear,  0.38 * Fz_rear);

            const Fz_FL = clamp(0.5 * Fz_front - dFz_lat_front, 450.0, totalWeight);
            const Fz_FR = clamp(0.5 * Fz_front + dFz_lat_front, 450.0, totalWeight);
            const Fz_RL = clamp(0.5 * Fz_rear  - dFz_lat_rear,  450.0, totalWeight);
            const Fz_RR = clamp(0.5 * Fz_rear  + dFz_lat_rear,  450.0, totalWeight);

            state.flLoad = Fz_FL;
            state.frLoad = Fz_FR;
            state.rlLoad = Fz_RL;
            state.rrLoad = Fz_RR;

            // Compute Tire Slip Angles & Pure Lateral Forces per wheel
            let Fy_front = 0;
            let Fy_rear = 0;
            let alphaF = 0;
            let alphaR = 0;

            if (vAbs > 1.6) {
                const vxSafe = Math.max(2.4, vAbs);
                const dirSign = state.vx >= 0 ? 1.0 : -1.0;
                alphaF = Math.atan2(state.vy + CG_LF * state.yawRate, vxSafe) - state.steerAngle * dirSign;
                alphaR = Math.atan2(state.vy - CG_LR * state.yawRate, vxSafe);
                state.rearSlipAngle = alphaR;

                // Anti-understeer slip envelope keeps front tires within peak Pacejka traction on keyboard
                const alphaFEff = (!gp.hasGamepad && state.handbrake < 0.1 && mode.id !== 'drift')
                    ? clamp(alphaF, -0.115, 0.115)
                    : alphaF;

                const rearMu = muRearBase * (1.0 - state.handbrake * 0.50);
                const Fy_FL = pacejkaLateral(alphaFEff, Fz_FL, muFrontBase);
                const Fy_FR = pacejkaLateral(alphaFEff, Fz_FR, muFrontBase);
                const Fy_RL = pacejkaLateral(alphaR, Fz_RL, rearMu);
                const Fy_RR = pacejkaLateral(alphaR, Fz_RR, rearMu);

                Fy_front = Fy_FL + Fy_FR;
                Fy_rear = Fy_RL + Fy_RR;
            } else {
                state.rearSlipAngle = 0;
            }

            // Longitudinal Engine Drive + TC + Combined-Slip Friction Circle
            const shiftTorqueCut = state.shiftTimer > 0 ? 0.30 : 1.0;
            const torqueNm = sampleEngineTorque(state.rpm) * state.throttle * mode.torqueMult * shiftTorqueCut;
            let Fx_drive_req = (torqueNm * activeRatio * DRIVETRAIN_EFF) / VEHICLE_SPECS.wheelRadius;
            if (state.gear === -1) {
                Fx_drive_req = -Fx_drive_req * 0.68;
            }

            const rearLatCap = Math.max(200.0, muRearBase * (Fz_RL + Fz_RR));
            const latUsageR = clamp(Math.abs(Fy_rear) / rearLatCap, 0.0, 0.94);
            const Fx_rear_avail = rearLatCap * Math.sqrt(Math.max(0.12, 1.0 - latUsageR * latUsageR));

            let Fx_drive = Fx_drive_req;
            if (Math.abs(Fx_drive_req) > Fx_rear_avail && state.throttle > 0.05) {
                const excess = (Math.abs(Fx_drive_req) - Fx_rear_avail) / Math.max(1.0, Math.abs(Fx_drive_req));
                if (mode.tc > 0.01 && state.gear !== -1) {
                    state.tcActive = excess > 0.05;
                    const tcTrim = Fx_drive_req - Math.sign(Fx_drive_req) * Fx_rear_avail * 0.96;
                    Fx_drive = Fx_drive_req - mode.tc * tcTrim;
                }
                const remExcess = Math.max(0.0, Math.abs(Fx_drive) - Fx_rear_avail);
                state.slipRatio = clamp(remExcess / Math.max(500.0, rearLatCap), 0.0, 1.0);
                Fx_drive = Math.sign(Fx_drive) * Math.min(Math.abs(Fx_drive), Fx_rear_avail * 1.03);
            } else {
                state.slipRatio += (0.0 - state.slipRatio) * expAlpha(12.0, h);
            }

            // Apply combined-slip cornering reduction under heavy rear wheelspin (F1-Trac protects lateral bite in strada/sport)
            if (state.slipRatio > 0.08) {
                const spinLatPenalty = mode.tc > 0.4 ? 0.24 : 0.52;
                Fy_rear *= Math.max(0.45, 1.0 - spinLatPenalty * state.slipRatio);
            }

            // Carbon-Ceramic Braking + ABS Modulation
            let brakeMag = state.brake * 24500.0 + state.handbrake * 9200.0;
            const brakeLimit = (muFrontBase * Fz_front + muRearBase * Fz_rear) * 0.98;
            if (state.brake > 0.05 && brakeMag > brakeLimit * 0.92 && vAbs > 2.2) {
                state.absActive = true;
                absPulsePhase += h * 55.0;
                const absPulse = 0.92 + 0.06 * Math.sin(absPulsePhase);
                const modulated = brakeLimit * absPulse;
                const lockRatio = (1.0 - mode.abs) * clamp((brakeMag - brakeLimit) / Math.max(1000.0, brakeLimit), 0.0, 1.0);
                brakeMag = brakeLimit * absPulse * (1.0 - 0.14 * lockRatio);
                // Partial wheel lockup reduces front cornering authority when ABS authority is low
                Fy_front *= Math.max(0.45, 1.0 - 0.50 * lockRatio);
                void modulated;
            }
            const smoothSignVx = Math.tanh(state.vx * 6.0);
            const Fx_brake = (vAbs > 0.05 && brakeMag > 0) ? -smoothSignVx * brakeMag : 0.0;

            // Physical Rolling Resistance (Crr = 0.015 on dry asphalt) + Off-road Viscous Drag + Aero Drag
            const rollForceMag = BASE_CRR * totalWeight * surfProp.rollMult;
            const Fx_roll = -smoothSignVx * rollForceMag - surfProp.viscousDrag * state.vx * VEHICLE_SPECS.mass * 0.025;
            const Fx_aero = -AERO_DRAG_COEFF * state.vx * vAbs;

            // Road longitudinal gravity grade component (climb resists, descent assists)
            const Fx_grade = -VEHICLE_SPECS.mass * GRAVITY * Math.sin(state.roadPitch);

            const Fx_total = Fx_drive + Fx_brake + Fx_roll + Fx_aero + Fx_grade;
            // True inertial longitudinal acceleration (never leak vy * yawRate Coriolis into load transfer!)
            const axInertial = Fx_total / VEHICLE_SPECS.mass;
            lastAx = axInertial;
            const axBody = axInertial + state.vy * state.yawRate;

            state.vx += axBody * h;
            if ((gasInput <= 0.01 && brkRevInput <= 0.01 && Math.abs(state.vx) < 0.14 && Math.abs(state.roadPitch) < 0.03) ||
                (targetBrake > 0.3 && gasInput <= 0.01 && Math.abs(state.vx) < 0.22)) {
                state.vx = 0.0;
            }
            state.vx = clamp(state.vx, MAX_REVERSE_SPEED, MAX_FORWARD_SPEED);

            // Lateral & Yaw Integration with ESC, Reverse Stability & Drift Assist
            if (Math.abs(state.vx) > 1.6) {
                let yawMoment = CG_LF * Fy_front - CG_LR * Fy_rear;
                let Fy_total = Fy_front + Fy_rear;

                if (state.vx < 0.0) {
                    // Reverse gear stability envelope prevents reverse caster jackknife when holding A/D
                    const maxRevYaw = (muRearBase * GRAVITY) / Math.max(4.0, vAbs);
                    const desiredRevYaw = clamp((state.vx / VEHICLE_SPECS.wheelbase) * Math.tan(state.steerAngle), -maxRevYaw, maxRevYaw);
                    const revYawErr = state.yawRate - desiredRevYaw;
                    const betaRev = Math.atan2(state.vy, Math.max(3.0, vAbs));
                    yawMoment -= revYawErr * 6200.0 + betaRev * 3800.0;
                    Fy_total -= betaRev * 4200.0;
                } else {
                    // Electronic Stability Control & Nose-to-Velocity Alignment (non-drift driving)
                    if (mode.id !== 'drift' && state.handbrake < 0.1) {
                        const stabGain = mode.id === 'strada' ? 1.0 : (mode.id === 'sport' ? 0.72 : 0.42);
                        const maxPhysYaw = (muRearBase * GRAVITY) / Math.max(3.5, vAbs);
                        const desiredYaw = clamp((state.vx / VEHICLE_SPECS.wheelbase) * Math.tan(state.steerAngle), -maxPhysYaw, maxPhysYaw);
                        const yawErr = state.yawRate - desiredYaw;
                        const betaNow = Math.atan2(state.vy, Math.max(3.0, vAbs));

                        state.escActive = mode.esc > 0.05 && (Math.abs(yawErr) > 0.08 || Math.abs(betaNow) > 0.09);
                        // Note: betaNow < 0 means nose points LEFT of velocity -> positive align torque must be NEGATIVE (+betaNow * gain)!
                        yawMoment += stabGain * (betaNow * 9500.0) - Math.max(mode.esc, 0.30) * (yawErr * 9000.0);
                        Fy_total -= stabGain * (betaNow * 8500.0);

                        // Clean straight-ahead tracking when steering is released
                        if (rawSteerInput === 0.0) {
                            const straightWeight = clamp(1.0 - Math.abs(state.steerAngle) / 0.06, 0.0, 1.0);
                            yawMoment -= straightWeight * state.yawRate * 14500.0;
                            Fy_total -= straightWeight * state.vy * 4800.0;
                        }
                    }

                    // Drift Assist yaw envelope damper (speed-scaled to hold crisp 25-38 deg slides at any speed)
                    if (state.driftActive) {
                        const betaNow = Math.atan2(state.vy, Math.max(2.5, vAbs));
                        const baseCurveYaw = rawSteerInput * Math.min(0.95, (1.16 * GRAVITY) / Math.max(9.0, vAbs));
                        const targetBeta = -rawSteerInput * 0.46; // ~26.4 deg sweet-spot drift angle
                        const targetDriftYaw = baseCurveYaw + (betaNow - targetBeta) * 2.10;
                        const driftYawErr = state.yawRate - targetDriftYaw;
                        const assistWt = Math.max(mode.driftAssist, 0.55);
                        yawMoment -= assistWt * (driftYawErr * 19500.0);
                        if (Math.abs(betaNow) > 0.46) {
                            Fy_total -= assistWt * Math.sign(betaNow) * (Math.abs(betaNow) - 0.46) * 34000.0;
                        }
                    }
                }

                lastAyInertial = Fy_total / VEHICLE_SPECS.mass;
                const ay = lastAyInertial - state.vx * state.yawRate;
                const yawAcc = yawMoment / VEHICLE_SPECS.Iz;

                state.vy += ay * h;
                state.yawRate += yawAcc * h;
                if (rawSteerInput === 0.0 && !state.driftActive && state.handbrake < 0.1 && state.vx > 2.0 && mode.id !== 'drift') {
                    // Rapid clean decay of residual slip/yaw once wheel centers
                    state.vy *= Math.exp(-h * 5.2);
                    state.yawRate *= Math.exp(-h * 5.2);
                } else {
                    state.vy *= Math.exp(-h * 0.45);
                    state.yawRate *= Math.exp(-h * 0.30);
                }
            } else {
                state.vy += (0.0 - state.vy) * expAlpha(12.0, h);
                const ackermannYaw = (state.vx / VEHICLE_SPECS.wheelbase) * Math.tan(state.steerAngle);
                state.yawRate += (ackermannYaw - state.yawRate) * expAlpha(14.0, h);
                lastAyInertial = state.vx * state.yawRate;
            }

            // Integrate world pose (Local forward = -Z, Local left = -X)
            yaw += state.yawRate * h;
            const cosY = Math.cos(yaw);
            const sinY = Math.sin(yaw);
            const worldVx = -sinY * state.vx - cosY * state.vy;
            const worldVz = -cosY * state.vx + sinY * state.vy;
            carRoot.position.x += worldVx * h;
            carRoot.position.z += worldVz * h;
        }

        prevAx = lastAx;
        prevAyInertial = lastAyInertial;

        // 6. Solid-World Barrier, Building & Dynamic Vehicle Collisions
        if (collisionCooldown > 0) collisionCooldown = Math.max(0, collisionCooldown - safeDt);

        resolveObstacleCollision(
            carRoot.position,
            CIRCUIT_CONSTANTS.CAR_COLLISION_RADIUS,
            true,
            dynamicObstacles,
            _colOut
        );

        if (_colOut.collided) {
            const cosY = Math.cos(yaw);
            const sinY = Math.sin(yaw);
            const worldVx = -sinY * state.vx - cosY * state.vy;
            const worldVz = -cosY * state.vx + sinY * state.vy;

            const nx = _colOut.normalX;
            const nz = _colOut.normalZ;
            const vn = worldVx * nx + worldVz * nz;

            if (vn < 0.0) {
                const impactSpeed = -vn;
                const restitution = _colOut.hitType === 'vehicle' ? 0.34 : 0.18;

                // Remove inward normal velocity + apply elastic rebound & tangential scrape scrub
                const tx = -nz;
                const tz = nx;
                const vt = worldVx * tx + worldVz * tz;
                const scrapeFactor = Math.max(0.76, 1.0 - 0.16 * Math.min(1.0, impactSpeed / 18.0));
                const newVn = impactSpeed * restitution;
                const newVt = vt * scrapeFactor;

                const newWorldVx = nx * newVn + tx * newVt;
                const newWorldVz = nz * newVn + tz * newVt;

                // Project updated world velocity back onto car's local (fwd, left) axes
                state.vx = clamp(-sinY * newWorldVx - cosY * newWorldVz, MAX_REVERSE_SPEED, MAX_FORWARD_SPEED);
                state.vy = -cosY * newWorldVx + sinY * newWorldVz;
                state.yawRate *= 0.65;

                if (impactSpeed > 0.7 && collisionCooldown <= 0) {
                    collisionCooldown = 0.12;
                    if (bus && typeof bus.emit === 'function') {
                        _collisionPayload.impulse = impactSpeed;
                        _collisionPayload.impulseNs = impactSpeed * VEHICLE_SPECS.mass;
                        _collisionPayload.speedKmh = impactSpeed * 3.6;
                        _collisionPayload.hitType = _colOut.hitType;
                        _collisionPayload.normalX = nx;
                        _collisionPayload.normalZ = nz;
                        _collisionPayload.penetration = _colOut.penetration;
                        bus.emit(SIM_EVENTS.COLLISION, _collisionPayload);
                    }
                }
            }
        }

        // 7. Continuous Elevation & Unsprung Road Slope Grounding
        queryTrackSurface(carRoot.position.x, carRoot.position.z, state.surface);
        carRoot.position.y = state.surface.groundY;

        const cosYaw = Math.cos(yaw);
        const sinYaw = Math.sin(yaw);
        const fwdX = -sinYaw;
        const fwdZ = -cosYaw;
        const rightX = cosYaw;
        const rightZ = -sinYaw;

        const hFront = getTerrainHeight(
            carRoot.position.x + fwdX * VEHICLE_SPECS.lf,
            carRoot.position.z + fwdZ * VEHICLE_SPECS.lf
        );
        const hRear = getTerrainHeight(
            carRoot.position.x - fwdX * VEHICLE_SPECS.lr,
            carRoot.position.z - fwdZ * VEHICLE_SPECS.lr
        );
        const hLeft = getTerrainHeight(
            carRoot.position.x - rightX * (VEHICLE_SPECS.trackWidth * 0.5),
            carRoot.position.z - rightZ * (VEHICLE_SPECS.trackWidth * 0.5)
        );
        const hRight = getTerrainHeight(
            carRoot.position.x + rightX * (VEHICLE_SPECS.trackWidth * 0.5),
            carRoot.position.z + rightZ * (VEHICLE_SPECS.trackWidth * 0.5)
        );

        const targetRoadPitch = Math.atan2(hFront - hRear, VEHICLE_SPECS.wheelbase);
        const targetRoadRoll = Math.atan2(hRight - hLeft, VEHICLE_SPECS.trackWidth);
        state.roadPitch += (targetRoadPitch - state.roadPitch) * expAlpha(16.0, safeDt);
        state.roadRoll += (targetRoadRoll - state.roadRoll) * expAlpha(16.0, safeDt);

        if (carRoot.rotation) {
            carRoot.rotation.order = 'YXZ';
            if (typeof carRoot.rotation.set === 'function') {
                carRoot.rotation.set(state.roadPitch, yaw, state.roadRoll);
            } else {
                carRoot.rotation.x = state.roadPitch;
                carRoot.rotation.y = yaw;
                carRoot.rotation.z = state.roadRoll;
            }
        }

        // 8. Telemetry, G-Forces, Kerb Rumble & Chassis Suspension Pitch/Roll
        state.speed = state.vx;
        state.speedKmh = Math.round(Math.abs(state.vx) * 3.6);
        state.wheelRoll -= (state.vx * safeDt) / VEHICLE_SPECS.wheelRadius;
        state.pitSpeedWarning = Boolean(state.surface.onPit && state.speedKmh > CIRCUIT_CONSTANTS.SPEED_LIMIT_PIT_KMH);

        const rawLonG = lastAx / GRAVITY;
        const rawLatG = lastAyInertial / GRAVITY;
        state.lonG += (rawLonG - state.lonG) * expAlpha(16.0, safeDt);
        state.latG += (rawLatG - state.latG) * expAlpha(18.0, safeDt);

        // Kerb chassis micro-rumble vibration
        let kerbPitchKick = 0.0;
        let kerbRollKick = 0.0;
        if (state.surface.surfaceType === 'kerb' && state.speedKmh > 4) {
            const kerbFreq = 40.0 + Math.min(1.0, state.speedKmh / 160.0) * 60.0;
            kerbPhase += safeDt * kerbFreq;
            const kerbAmp = clamp((state.speedKmh - 4) / 80.0, 0.0, 1.0);
            state.kerbVibration = kerbAmp;
            kerbPitchKick = Math.sin(kerbPhase) * 0.0045 * kerbAmp;
            kerbRollKick = Math.cos(kerbPhase * 1.37) * 0.0065 * kerbAmp;
        } else {
            state.kerbVibration = 0.0;
        }

        const targetSuspPitch = clamp(state.lonG * 0.030, -0.045, 0.038) + kerbPitchKick;
        const targetSuspRoll = clamp(-state.latG * 0.034, -0.055, 0.055) + kerbRollKick;
        state.suspPitch += (targetSuspPitch - state.suspPitch) * expAlpha(14.0, safeDt);
        state.suspRoll += (targetSuspRoll - state.suspRoll) * expAlpha(14.0, safeDt);

        const chassis = resolveChassisNode(carRoot);
        if (chassis && chassis.rotation) {
            chassis.rotation.x = state.suspPitch;
            chassis.rotation.z = state.suspRoll;
        }

        // Slide & tire screech level for audio/smoke
        const highSlip = Math.abs(state.rearSlipAngle) > 0.13 || state.slipRatio > 0.30 || (state.handbrake > 0.35 && Math.abs(state.vx) > 4.5);
        state.isSliding = Boolean(highSlip && state.speedKmh > 6);
        const rawScreech = state.isSliding
            ? clamp((Math.abs(state.rearSlipAngle) - 0.10) * 2.6 + state.slipRatio * 0.65 + state.handbrake * 0.45, 0.0, 1.0)
            : 0.0;
        state.screech += (rawScreech - state.screech) * expAlpha(14.0, safeDt);
    }

    return {
        state,
        step,
        reset,
        shiftUp,
        shiftDown,
        toggleManualMode
    };
}
