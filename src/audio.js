/**
 * @file src/audio.js
 * @description Sample-Accurate AudioWorklet V8 Synthesizer, Surface/Aero Foley,
 * Event One-Shots, and 4-Voice Spatial AI Rival Audio Engine for Apex Sovereign GT.
 *
 * Implements `AudioSystemContract` from `src/contracts.js`:
 * - Zero main-thread continuous oscillator buzz
 * - Tire squeal driven strictly by wheel/vehicle slip speed (680-1150 Hz bandpass), silent at rest
 * - 8-cylinder stereo L/R exhaust blowdown banks, 950 RPM cam-lope idle, Helmholtz muffler SVF
 * - Perspective audio filtering (cockpit damped vs hoodOpen/engine metallic valvetrain & turbo spool)
 * - Kerb rumble (35-55 Hz), Gravel/Grass hiss, Wind rush (>150 km/h), Exhaust overrun crackle
 * - One-shots: playBackfirePop, playBlowOffValve, playCollisionImpact, playFootstep
 * - 4-voice StereoPanner spatial pool with Doppler shift for rival AI racers
 */

import { VEHICLE_SPECS, WEATHER_PRESETS, SIM_EVENTS, SimBus } from './contracts.js';
import { clamp } from './core/math.js';

const MASTER_VOLUME = 0.85;
const MAX_RIVAL_VOICES = 4;

const SURFACE_KIND_MAP = Object.freeze({
    asphalt: 0,
    pit: 0,
    kerb: 1,
    gravel: 2,
    grass: 3
});

const V8_WORKLET_CODE = `
class V8SovereignProcessor extends AudioWorkletProcessor {
    static get parameterDescriptors() {
        return [
            { name: 'rpm', defaultValue: 950, minValue: 600, maxValue: 9500 },
            { name: 'throttle', defaultValue: 0.0, minValue: 0.0, maxValue: 1.0 },
            { name: 'screech', defaultValue: 0.0, minValue: 0.0, maxValue: 1.0 },
            { name: 'speedKmh', defaultValue: 0.0, minValue: 0.0, maxValue: 400.0 },
            { name: 'surfaceKind', defaultValue: 0.0, minValue: 0.0, maxValue: 3.0 },
            { name: 'cabinBlend', defaultValue: 0.0, minValue: 0.0, maxValue: 1.0 },
            { name: 'hoodBlend', defaultValue: 0.0, minValue: 0.0, maxValue: 1.0 },
            { name: 'overrun', defaultValue: 0.0, minValue: 0.0, maxValue: 1.0 },
            { name: 'wetness', defaultValue: 0.0, minValue: 0.0, maxValue: 1.0 }
        ];
    }

    constructor() {
        super();
        this.phase = 0.0;
        this.turboPhase = 0.0;
        this.tirePhase = 0.0;
        this.tirePhase2 = 0.0;
        this.kerbPhase = 0.0;
        this.flutterPhase = 0.0;
        this.noiseState = 135792468;

        // 2-pole SVF muffler states (L/R)
        this.svfLowL = 0.0;
        this.svfBandL = 0.0;
        this.svfLowR = 0.0;
        this.svfBandR = 0.0;

        // Tire squeal bandpass SVF
        this.tireLow = 0.0;
        this.tireBand = 0.0;

        // Surface hiss bandpass SVF
        this.surfLow = 0.0;
        this.surfBand = 0.0;

        // Aerodynamic wind bandpass SVF
        this.windLow = 0.0;
        this.windBand = 0.0;

        // Wet asphalt tire water-spray wash + discrete raindrop patter SVFs
        this.wetLowL = 0.0;
        this.wetBandL = 0.0;
        this.wetLowR = 0.0;
        this.wetBandR = 0.0;
        this.dropEnvL = 0.0;
        this.dropEnvR = 0.0;
        this.dropLowL = 0.0;
        this.dropBandL = 0.0;
        this.dropLowR = 0.0;
        this.dropBandR = 0.0;

        // Envelopes & turbo boost state
        this.boostState = 0.0;
        this.flutterEnv = 0.0;
        this.overrunEnv = 0.0;
        this.overrunLow = 0.0;
    }

    nextNoise() {
        this.noiseState = (this.noiseState * 1664525 + 1013904223) | 0;
        return (this.noiseState / 2147483648.0);
    }

    process(inputs, outputs, parameters) {
        const output = outputs[0];
        if (!output || output.length === 0) return true;
        const outL = output[0];
        const outR = output[1] || outL;
        const sr = sampleRate;
        const twoPi = 6.28318530718;

        const rpmArr = parameters.rpm;
        const thrArr = parameters.throttle;
        const scrArr = parameters.screech;
        const spdArr = parameters.speedKmh;
        const surfArr = parameters.surfaceKind;
        const cabArr = parameters.cabinBlend;
        const hoodArr = parameters.hoodBlend;
        const ovrArr = parameters.overrun;
        const wetArr = parameters.wetness;

        // Cross/flat-plane V8 firing intervals across 720-deg cycle
        const offsets = [0.0, 0.123, 0.250, 0.377, 0.500, 0.622, 0.750, 0.876];
        const boostUpCoeff = 1.0 - Math.exp(-3.8 / sr);
        const boostDownCoeff = 1.0 - Math.exp(-6.5 / sr);
        const flutterDecay = Math.exp(-7.5 / sr);
        const overrunDecay = Math.exp(-1.0 / (sr * 0.017));

        for (let i = 0; i < outL.length; i++) {
            const rpm = rpmArr.length > 1 ? rpmArr[i] : rpmArr[0];
            const thr = thrArr.length > 1 ? thrArr[i] : thrArr[0];
            const scr = scrArr.length > 1 ? scrArr[i] : scrArr[0];
            const spd = spdArr.length > 1 ? spdArr[i] : spdArr[0];
            const surf = surfArr.length > 1 ? surfArr[i] : surfArr[0];
            const cab = cabArr.length > 1 ? cabArr[i] : cabArr[0];
            const hood = hoodArr.length > 1 ? hoodArr[i] : hoodArr[0];
            const ovr = ovrArr.length > 1 ? ovrArr[i] : ovrArr[0];
            const wet = wetArr ? (wetArr.length > 1 ? wetArr[i] : wetArr[0]) : 0.0;

            const rpmNorm = Math.max(0.0, Math.min(1.0, (rpm - 900.0) / 8000.0));
            const noise = this.nextNoise();

            // 1. Crankshaft Cycle & Warm Cam-Lope Idle Modulation
            const cycleFreq = (rpm / 60.0) * 0.5;
            this.phase += cycleFreq / sr;
            if (this.phase >= 1.0) this.phase -= 1.0;

            const idleBlend = Math.max(0.0, Math.min(1.0, 1.0 - (rpm - 950.0) / 850.0)) * (1.0 - thr * 0.7);
            const camLope = 1.0 + idleBlend * 0.24 * Math.sin(twoPi * this.phase + 0.4);

            let bankL = 0.0;
            let bankR = 0.0;
            const sharpness = 20.0 + thr * 18.0 + rpmNorm * 14.0;

            for (let c = 0; c < 8; c++) {
                let dp = this.phase - offsets[c];
                if (dp < 0.0) dp += 1.0;
                const cylTrim = 1.0 + idleBlend * (((c & 1) ? 0.12 : -0.10));
                const env = Math.exp(-dp * sharpness) * cylTrim;
                const ring = Math.sin(dp * 62.8318 * (1.0 + thr * 0.45)) + 0.32 * Math.sin(dp * 125.6637);
                const pulse = env * ring;
                if ((c & 1) === 0) bankL += pulse;
                else bankR += pulse;
            }

            // Stereo cross-feed between L/R exhaust manifolds
            const exhaustL = bankL * 0.78 + bankR * 0.22;
            const exhaustR = bankR * 0.78 + bankL * 0.22;

            // Sub-bass firing fundamental (4th order) + deep crankcase rumble (2nd order)
            const sub4 = Math.sin(this.phase * twoPi * 4.0) * (0.36 - rpmNorm * 0.14);
            const sub2 = Math.sin(this.phase * twoPi * 2.0) * (0.16 * (1.0 - rpmNorm * 0.5));
            const sub = (sub4 + sub2) * camLope;

            // Intake Air Induction Roar + Open-Hood Mechanical Valvetrain Shimmer
            const intakeRush = noise * (0.03 + thr * 0.12) * (0.35 + 0.65 * rpmNorm);
            const intakeBark = (Math.sin(this.phase * twoPi * 8.0) * 0.14 + Math.sin(this.phase * twoPi * 12.0) * 0.07) * thr;
            const valvetrain = hood > 0.02
                ? hood * (Math.sin(this.phase * twoPi * 16.0) * 0.048 + Math.sin(this.phase * twoPi * 24.0) * 0.028 + noise * 0.022)
                : 0.0;

            // 2. Twin-Turbo Compressor Spool & Surge Flutter
            const targetBoost = thr * Math.max(0.0, Math.min(1.0, (rpm - 1700.0) / 5600.0));
            const prevBoost = this.boostState;
            this.boostState += (targetBoost - this.boostState) * (targetBoost > prevBoost ? boostUpCoeff : boostDownCoeff);
            if (prevBoost - this.boostState > 0.000018 && thr < 0.18 && this.boostState > 0.15) {
                this.flutterEnv = Math.min(1.0, this.flutterEnv + 0.008);
            }
            this.flutterEnv *= flutterDecay;

            this.flutterPhase += 18.0 / sr;
            if (this.flutterPhase >= 1.0) this.flutterPhase -= 1.0;
            const flutterMod = 0.5 + 0.5 * Math.sin(twoPi * this.flutterPhase);

            const turboFreq = 1650.0 + this.boostState * 3400.0 + rpmNorm * 1100.0;
            this.turboPhase += turboFreq / sr;
            if (this.turboPhase >= 1.0) this.turboPhase -= 1.0;
            const turboLevel = (0.038 + hood * 0.088 - cab * 0.018) * (this.boostState + this.flutterEnv * flutterMod * 0.65);
            const turboWhine = (Math.sin(twoPi * this.turboPhase) + 0.25 * Math.sin(2.0 * twoPi * this.turboPhase)) * turboLevel;

            // 3. Exhaust Overrun Crackle / Decel Burble
            let overrunSample = 0.0;
            if (ovr > 0.02) {
                if (Math.abs(noise) > 0.968 - ovr * 0.055) {
                    this.overrunEnv = Math.max(this.overrunEnv, 0.55 + 0.45 * Math.abs(noise));
                }
            }
            if (this.overrunEnv > 0.002) {
                this.overrunEnv *= overrunDecay;
                const rawPop = noise * this.overrunEnv * 0.42;
                this.overrunLow += 0.22 * (rawPop - this.overrunLow);
                overrunSample = this.overrunLow * (1.0 - cab * 0.45);
            }

            // 4. Tube Warmth + Helmholtz Muffler 2-Pole Resonant SVF + Perspective Filtering
            const drive = 1.05 + thr * 2.0 + rpmNorm * 0.95;
            const rawL = Math.tanh((exhaustL * 0.46 + sub + intakeRush + intakeBark) * drive) + turboWhine + valvetrain + overrunSample;
            const rawR = Math.tanh((exhaustR * 0.46 + sub + intakeRush + intakeBark) * drive) + turboWhine + valvetrain + overrunSample;

            const baseCutoff = 210.0 + thr * 2150.0 + rpmNorm * 2350.0;
            const perspCutoff = baseCutoff * (1.0 - 0.56 * cab) * (1.0 + 0.42 * hood);
            const svfF = Math.min(0.42, 2.0 * Math.sin(Math.PI * Math.min(perspCutoff, sr * 0.40) / sr));
            const svfQ = 1.0 / (0.76 + thr * 0.16);

            // Channel L SVF
            const hpL = rawL - this.svfLowL - svfQ * this.svfBandL;
            this.svfBandL += svfF * hpL;
            this.svfLowL += svfF * this.svfBandL;

            // Channel R SVF
            const hpR = rawR - this.svfLowR - svfQ * this.svfBandR;
            this.svfBandR += svfF * hpR;
            this.svfLowR += svfF * this.svfBandR;

            const cabWarmth = 1.0 + cab * 0.10;
            const engL = (this.svfLowL * 0.34 + this.svfBandL * (0.06 + hood * 0.08)) * cabWarmth;
            const engR = (this.svfLowR * 0.34 + this.svfBandR * (0.06 + hood * 0.08)) * cabWarmth;

            // 5. Tire Slip Squeal (Strictly driven by speedKmh + screech in 680-1150 Hz; silent at rest!)
            let tireSound = 0.0;
            if (scr > 0.01 && spd >= 3.0 && surf < 1.5) {
                const spdNorm = Math.min(1.0, spd / 160.0);
                const squealFreq = 680.0 + spdNorm * 320.0 + scr * 150.0;
                this.tirePhase += squealFreq / sr;
                if (this.tirePhase >= 1.0) this.tirePhase -= 1.0;
                this.tirePhase2 += (squealFreq * 1.49) / sr;
                if (this.tirePhase2 >= 1.0) this.tirePhase2 -= 1.0;

                const tF = Math.min(0.42, 2.0 * Math.sin(Math.PI * squealFreq / sr));
                const tQ = 1.0 / 4.2;
                const tHp = noise - this.tireLow - tQ * this.tireBand;
                this.tireBand += tF * tHp;
                this.tireLow += tF * this.tireBand;

                const stickSlip = Math.sin(twoPi * this.tirePhase) * 0.14 + Math.sin(twoPi * this.tirePhase2) * 0.06;
                const speedAtten = Math.min(1.0, (spd - 3.0) / 14.0);
                tireSound = (this.tireBand * 0.45 + stickSlip * (0.4 + Math.abs(this.tireBand) * 1.6)) * scr * speedAtten * (1.0 - 0.45 * cab);
            } else {
                this.tireBand *= 0.99;
                this.tireLow *= 0.99;
            }

            // 6. Kerb Rumble (35-55 Hz pulse modulation proportional to speed)
            let kerbSound = 0.0;
            if (surf > 0.5 && surf < 1.5 && spd > 3.0) {
                const kerbHz = 35.0 + Math.min(1.0, spd / 220.0) * 20.0;
                this.kerbPhase += kerbHz / sr;
                if (this.kerbPhase >= 1.0) this.kerbPhase -= 1.0;
                const slatEnv = Math.exp(-this.kerbPhase * 4.2);
                const slatThump = Math.sin(twoPi * this.kerbPhase * 2.4) * slatEnv;
                const kerbGain = Math.min(1.0, (spd - 3.0) / 50.0) * (1.0 - 0.25 * cab);
                kerbSound = (slatThump * 0.22 + noise * slatEnv * 0.07) * kerbGain;
            }

            // 7. Gravel / Grass Tire Hiss
            let surfHiss = 0.0;
            if (surf >= 1.5 && spd > 2.0) {
                const isGravel = surf < 2.5;
                const hissCenter = isGravel ? 1450.0 : 2100.0;
                const sF = Math.min(0.42, 2.0 * Math.sin(Math.PI * hissCenter / sr));
                const sQ = isGravel ? (1.0 / 1.8) : (1.0 / 1.3);
                const sHp = noise - this.surfLow - sQ * this.surfBand;
                this.surfBand += sF * sHp;
                this.surfLow += sF * this.surfBand;

                const pebblePing = (isGravel && Math.abs(noise) > 0.925) ? noise * 0.24 : 0.0;
                const hissGain = Math.min(1.0, (spd - 2.0) / 75.0) * (1.0 - 0.42 * cab);
                surfHiss = (this.surfBand * (isGravel ? 0.28 : 0.16) + pebblePing) * hissGain;
            } else {
                this.surfBand *= 0.99;
                this.surfLow *= 0.99;
            }

            // 8. High-Speed Aerodynamic Wind Rush (> 150 km/h)
            let windSound = 0.0;
            if (spd > 150.0) {
                const wNorm = Math.min(1.0, (spd - 150.0) / 180.0);
                const wGain = Math.pow(wNorm, 1.35) * (1.0 - 0.55 * cab);
                const windHz = 440.0 + wNorm * 620.0;
                const wF = Math.min(0.42, 2.0 * Math.sin(Math.PI * windHz / sr));
                const wQ = 1.0 / 1.35;
                const wHp = noise - this.windLow - wQ * this.windBand;
                this.windBand += wF * wHp;
                this.windLow += wF * this.windBand;
                windSound = this.windBand * 0.26 * wGain;
            } else {
                this.windBand *= 0.99;
                this.windLow *= 0.99;
            }

            // 9. Wet Asphalt Tire Water-Spray Hiss & Discrete Windscreen/Body Droplet Patter
            let wetL = 0.0;
            let wetR = 0.0;
            if (wet > 0.44) {
                const rainAmt = Math.min(1.0, (wet - 0.44) / 0.56);
                const noiseR = this.nextNoise();

                // Speed-driven stereo wet-asphalt tire water-cutting wash (> 16 km/h)
                if (spd > 16.0 && surf < 1.5) {
                    const wsNorm = Math.min(1.0, (spd - 16.0) / 185.0);
                    const wsGain = Math.pow(wsNorm, 1.15) * rainAmt * (1.0 - 0.36 * cab) * 0.24;
                    const wsHz = 1550.0 + wsNorm * 1650.0;
                    const wsF = Math.min(0.42, 2.0 * Math.sin(Math.PI * wsHz / sr));
                    const wsQ = 1.0 / 1.25;
                    const wHpL = noise - this.wetLowL - wsQ * this.wetBandL;
                    this.wetBandL += wsF * wHpL;
                    this.wetLowL += wsF * this.wetBandL;
                    const wHpR = noiseR - this.wetLowR - wsQ * this.wetBandR;
                    this.wetBandR += wsF * wHpR;
                    this.wetLowR += wsF * this.wetBandR;
                    wetL += this.wetBandL * wsGain;
                    wetR += this.wetBandR * wsGain;
                } else {
                    this.wetBandL *= 0.99; this.wetLowL *= 0.99;
                    this.wetBandR *= 0.99; this.wetLowR *= 0.99;
                }

                // Stochastic stereo raindrop micro-impacts on roof/glass/chassis (louder & resonant in cockpit!)
                if (noise > 0.99905 - rainAmt * 0.00055) this.dropEnvL = 0.55 + Math.abs(noiseR) * 0.45;
                if (noiseR > 0.99905 - rainAmt * 0.00055) this.dropEnvR = 0.55 + Math.abs(noise) * 0.45;
                const dDecay = Math.exp(-1.0 / (sr * 0.0055));
                const dGain = rainAmt * (0.14 + 0.16 * cab);
                const dHz = cab > 0.5 ? 1650.0 : 2850.0;
                const dF = Math.min(0.42, 2.0 * Math.sin(Math.PI * dHz / sr));
                const dQ = 1.0 / 2.6;
                if (this.dropEnvL > 0.002) {
                    this.dropEnvL *= dDecay;
                    const dHpL = noise * this.dropEnvL - this.dropLowL - dQ * this.dropBandL;
                    this.dropBandL += dF * dHpL;
                    this.dropLowL += dF * this.dropBandL;
                    wetL += this.dropBandL * dGain;
                }
                if (this.dropEnvR > 0.002) {
                    this.dropEnvR *= dDecay;
                    const dHpR = noiseR * this.dropEnvR - this.dropLowR - dQ * this.dropBandR;
                    this.dropBandR += dF * dHpR;
                    this.dropLowR += dF * this.dropBandR;
                    wetR += this.dropBandR * dGain;
                }
            } else {
                this.wetBandL *= 0.99; this.wetLowL *= 0.99;
                this.wetBandR *= 0.99; this.wetLowR *= 0.99;
            }

            outL[i] = Math.tanh(engL + tireSound + kerbSound + surfHiss + windSound + wetL);
            outR[i] = Math.tanh(engR + tireSound + kerbSound + surfHiss + windSound + wetR);
        }
        return true;
    }
}
registerProcessor('v8-sovereign-processor', V8SovereignProcessor);
`;

/**
 * Generates a 1-second white noise buffer for one-shot transients (pops, BOV, footsteps, impacts).
 * @param {AudioContext} ctx
 * @returns {AudioBuffer}
 */
function buildNoiseBuffer(ctx) {
    const length = ctx.sampleRate;
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
        data[i] = Math.random() * 2.0 - 1.0;
    }
    return buffer;
}

function buildPinkNoiseBuffer(ctx, durationSec = 3.0) {
    const sr = ctx.sampleRate;
    const length = Math.max(sr, Math.round(sr * durationSec));
    const buffer = ctx.createBuffer(2, length, sr);
    for (let ch = 0; ch < 2; ch++) {
        const out = buffer.getChannelData(ch);
        let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
        for (let i = 0; i < length; i++) {
            const white = Math.random() * 2.0 - 1.0;
            b0 = 0.99886 * b0 + white * 0.0555179;
            b1 = 0.99332 * b1 + white * 0.0750759;
            b2 = 0.96900 * b2 + white * 0.1538520;
            b3 = 0.86650 * b3 + white * 0.3104856;
            b4 = 0.55000 * b4 + white * 0.5329522;
            b5 = -0.7616 * b5 - white * 0.0168980;
            out[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.055;
            b6 = white * 0.115926;
        }
    }
    return buffer;
}

/**
 * Generates a seamless loopable 1.0s V8 GT3 harmonic wavetable for spatial rival cars (base = 100 Hz).
 * Zero DC offset and exact integer cycle counts so looping has zero seam click.
 * @param {AudioContext} ctx
 * @returns {AudioBuffer}
 */
function buildRivalV8Wavetable(ctx) {
    const sr = ctx.sampleRate;
    const len = sr;
    const buffer = ctx.createBuffer(1, len, sr);
    const data = buffer.getChannelData(0);
    const baseHz = 100; // Integer cycles per 1.0s
    const twoPi = Math.PI * 2;
    const harmonics = [
        [0.5, 0.22],
        [1.0, 0.42],
        [1.5, 0.14],
        [2.0, 0.36],
        [3.0, 0.24],
        [4.0, 0.16],
        [6.0, 0.08],
        [8.0, 0.04]
    ];

    let maxAbs = 0;
    for (let i = 0; i < len; i++) {
        const t = i / sr;
        let s = 0;
        for (let h = 0; h < harmonics.length; h++) {
            const mult = harmonics[h][0];
            const amp = harmonics[h][1];
            s += Math.sin(twoPi * baseHz * mult * t + mult * 0.35) * amp;
        }
        const shaped = Math.tanh(s * 1.45);
        data[i] = shaped;
        const a = Math.abs(shaped);
        if (a > maxAbs) maxAbs = a;
    }
    if (maxAbs > 0) {
        const inv = 0.85 / maxAbs;
        for (let i = 0; i < len; i++) data[i] *= inv;
    }
    return buffer;
}

/**
 * Creates the Apex Sovereign GT Audio System matching `AudioSystemContract`.
 * @param {typeof SimBus} [simBus=SimBus]
 */
export function createAudioSystem(simBus = SimBus) {
    const bus = simBus || SimBus;

    let audioCtx = null;
    let workletNode = null;
    let masterGain = null;
    let noiseBuffer = null;
    let rivalWaveBuffer = null;
    let rainBedSource = null;
    let rainBedFilter = null;
    let rainBedGain = null;
    let thunderTimerId = null;
    let initPromise = null;
    let isMuted = Boolean(bus && bus.getState ? bus.getState().audioMuted : false);

    let prevThrottle = 0;
    let overrunIntensity = 0;
    let lastUpdateMs = 0;
    let lastImpactMs = 0;
    let lastPopMs = 0;

    // 4-voice spatial AI rival pool
    const rivalVoices = [];
    const _nearestIdx = [-1, -1, -1, -1];
    const _nearestDistSq = [Infinity, Infinity, Infinity, Infinity];

    function buildRivalPool(ctx) {
        if (rivalVoices.length > 0 || !rivalWaveBuffer || !masterGain) return;
        for (let i = 0; i < MAX_RIVAL_VOICES; i++) {
            const src = ctx.createBufferSource();
            src.buffer = rivalWaveBuffer;
            src.loop = true;
            src.playbackRate.value = 1.0;

            const filter = ctx.createBiquadFilter();
            filter.type = 'lowpass';
            filter.frequency.value = 1200;
            filter.Q.value = 0.85;

            const panner = typeof ctx.createStereoPanner === 'function'
                ? ctx.createStereoPanner()
                : null;

            const gain = ctx.createGain();
            gain.gain.value = 0.0;

            src.connect(filter);
            if (panner) {
                filter.connect(panner);
                panner.connect(gain);
            } else {
                filter.connect(gain);
            }
            gain.connect(masterGain);
            src.start();

            rivalVoices.push({
                src,
                filter,
                panner,
                gain,
                racerId: null,
                lastX: 0,
                lastZ: 0,
                lastDist: 0,
                hasPrev: false
            });
        }
    }

    async function initOnInteraction() {
        if (typeof window === 'undefined') return;
        const AudioCtxCtor = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtxCtor) return;

        if (audioCtx) {
            if (audioCtx.state === 'suspended') {
                try { await audioCtx.resume(); } catch { /* autoplay gate still closed */ }
            }
            return;
        }

        if (initPromise) return initPromise;

        initPromise = (async () => {
            try {
                audioCtx = new AudioCtxCtor();
                masterGain = audioCtx.createGain();
                masterGain.gain.value = isMuted ? 0.0 : MASTER_VOLUME;
                masterGain.connect(audioCtx.destination);

                noiseBuffer = buildNoiseBuffer(audioCtx);
                rivalWaveBuffer = buildRivalV8Wavetable(audioCtx);
                buildRivalPool(audioCtx);

                // Seamless stereo pink-noise storm downpour bed (filtered for cockpit vs exterior!)
                const pinkBuf = buildPinkNoiseBuffer(audioCtx, 3.0);
                rainBedSource = audioCtx.createBufferSource();
                rainBedSource.buffer = pinkBuf;
                rainBedSource.loop = true;
                rainBedFilter = audioCtx.createBiquadFilter();
                rainBedFilter.type = 'lowpass';
                rainBedFilter.frequency.value = 3800;
                rainBedFilter.Q.value = 0.9;
                rainBedGain = audioCtx.createGain();
                rainBedGain.gain.value = 0.0;
                rainBedSource.connect(rainBedFilter);
                rainBedFilter.connect(rainBedGain);
                rainBedGain.connect(masterGain);
                rainBedSource.start();

                if (audioCtx.audioWorklet) {
                    const blob = new Blob([V8_WORKLET_CODE], { type: 'application/javascript' });
                    const blobUrl = URL.createObjectURL(blob);
                    try {
                        await audioCtx.audioWorklet.addModule(blobUrl);
                    } finally {
                        URL.revokeObjectURL(blobUrl);
                    }
                    workletNode = new AudioWorkletNode(audioCtx, 'v8-sovereign-processor', {
                        numberOfInputs: 0,
                        numberOfOutputs: 1,
                        outputChannelCount: [2]
                    });
                    workletNode.connect(masterGain);
                }

                if (audioCtx.state === 'suspended') {
                    await audioCtx.resume();
                }
            } catch (err) {
                // Allow a subsequent user gesture to retry cleanly if init failed transiently
                initPromise = null;
                if (typeof console !== 'undefined' && console.warn) {
                    console.warn('AudioSystem initialization notice:', err);
                }
            }
        })();

        return initPromise;
    }

    // Automatic Safari/Chrome autoplay unlock on first key/mouse/touch interaction
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        const unlockHandler = () => {
            initOnInteraction().then(() => {
                if (audioCtx && audioCtx.state === 'running') {
                    window.removeEventListener('pointerdown', unlockHandler);
                    window.removeEventListener('keydown', unlockHandler);
                    window.removeEventListener('touchstart', unlockHandler);
                }
            });
        };
        window.addEventListener('pointerdown', unlockHandler, { passive: true });
        window.addEventListener('keydown', unlockHandler, { passive: true });
        window.addEventListener('touchstart', unlockHandler, { passive: true });
    }

    function canPlayOneShot() {
        return Boolean(audioCtx && masterGain && noiseBuffer && !isMuted && audioCtx.state === 'running');
    }

    function update(rpm, throttle, screech, surfaceType = 'asphalt', speedKmh = 0) {
        if (!workletNode || !audioCtx) {
            prevThrottle = throttle;
            return;
        }
        const nowPerf = typeof performance !== 'undefined' ? performance.now() : Date.now();
        const dt = lastUpdateMs > 0 ? Math.min(0.1, (nowPerf - lastUpdateMs) / 1000) : 0.016;
        lastUpdateMs = nowPerf;

        const simState = bus && typeof bus.getState === 'function' ? bus.getState() : null;
        const camMode = (simState && simState.cameraMode) || 'chase';
        const hoodOpen = Boolean(simState && simState.hoodOpen);
        const cabinBlend = camMode === 'cockpit' ? 1.0 : 0.0;
        const hoodBlend = (hoodOpen || camMode === 'engine') ? 1.0 : 0.0;

        // Detect throttle lift-off / high-RPM overrun for exhaust burble crackle
        if ((prevThrottle > 0.35 && throttle < 0.12 && rpm > 4200) || (throttle < 0.08 && rpm > 5000 && speedKmh > 65)) {
            overrunIntensity = Math.min(1.0, overrunIntensity + (prevThrottle > 0.35 ? 0.85 : 0.35));
        } else {
            overrunIntensity *= Math.exp(-3.2 * dt);
        }
        prevThrottle = throttle;

        const surfaceKind = SURFACE_KIND_MAP[surfaceType] ?? 0;
        const weatherKey = (simState && simState.weather) || 'day';
        const weatherWetness = (WEATHER_PRESETS[weatherKey] && typeof WEATHER_PRESETS[weatherKey].wetness === 'number')
            ? WEATHER_PRESETS[weatherKey].wetness
            : 0.0;
        const t = audioCtx.currentTime;
        const params = workletNode.parameters;

        params.get('rpm').setTargetAtTime(clamp(rpm || VEHICLE_SPECS.idleRpm, 600, 9500), t, 0.025);
        params.get('throttle').setTargetAtTime(clamp(throttle || 0, 0, 1), t, 0.03);
        params.get('screech').setTargetAtTime(clamp(screech || 0, 0, 1), t, 0.04);
        params.get('speedKmh').setTargetAtTime(clamp(speedKmh || 0, 0, 400), t, 0.04);
        params.get('surfaceKind').setTargetAtTime(surfaceKind, t, 0.03);
        params.get('cabinBlend').setTargetAtTime(cabinBlend, t, 0.06);
        params.get('hoodBlend').setTargetAtTime(hoodBlend, t, 0.06);
        params.get('overrun').setTargetAtTime(clamp(overrunIntensity, 0, 1), t, 0.03);
        const wetParam = params.get('wetness');
        if (wetParam) wetParam.setTargetAtTime(clamp(weatherWetness, 0, 1), t, 0.08);

        if (rainBedGain && rainBedFilter) {
            const rainAmt = weatherWetness > 0.44 ? clamp((weatherWetness - 0.44) / 0.56, 0, 1) : 0.0;
            const targetGain = isMuted ? 0.0 : rainAmt * (cabinBlend > 0.5 ? 0.24 : 0.30);
            const targetCutoff = cabinBlend > 0.5 ? 1150.0 : 4200.0;
            rainBedGain.gain.setTargetAtTime(targetGain, t, 0.14);
            rainBedFilter.frequency.setTargetAtTime(targetCutoff, t, 0.12);
        }
    }

    function playBackfirePop() {
        if (!canPlayOneShot()) return;
        const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
        if (nowMs - lastPopMs < 75) return;
        lastPopMs = nowMs;

        try {
            const now = audioCtx.currentTime;
            const dur = 0.13;
            const src = audioCtx.createBufferSource();
            src.buffer = noiseBuffer;

            const flt = audioCtx.createBiquadFilter();
            flt.type = 'lowpass';
            flt.frequency.setValueAtTime(2400 + Math.random() * 700, now);
            flt.frequency.exponentialRampToValueAtTime(320, now + dur);

            const gn = audioCtx.createGain();
            gn.gain.setValueAtTime(0.42, now);
            gn.gain.exponentialRampToValueAtTime(0.001, now + dur);

            src.connect(flt);
            flt.connect(gn);
            gn.connect(masterGain);

            const offset = Math.random() * Math.max(0.01, noiseBuffer.duration - dur - 0.02);
            src.start(now, offset, dur);
            src.onended = () => {
                src.disconnect();
                flt.disconnect();
                gn.disconnect();
            };
        } catch { /* ignore closed/invalid AudioContext during teardown */ }
    }

    function playBlowOffValve() {
        if (!canPlayOneShot()) return;
        try {
            const now = audioCtx.currentTime;
            const dur = 0.24;
            const src = audioCtx.createBufferSource();
            src.buffer = noiseBuffer;

            const flt = audioCtx.createBiquadFilter();
            flt.type = 'bandpass';
            flt.frequency.setValueAtTime(3600, now);
            flt.frequency.exponentialRampToValueAtTime(1150, now + dur);
            flt.Q.value = 3.4;

            const gn = audioCtx.createGain();
            gn.gain.setValueAtTime(0.24, now);
            gn.gain.setValueAtTime(0.11, now + 0.055);
            gn.gain.setValueAtTime(0.20, now + 0.085);
            gn.gain.exponentialRampToValueAtTime(0.001, now + dur);

            src.connect(flt);
            flt.connect(gn);
            gn.connect(masterGain);

            const offset = Math.random() * Math.max(0.01, noiseBuffer.duration - dur - 0.02);
            src.start(now, offset, dur);
            src.onended = () => {
                src.disconnect();
                flt.disconnect();
                gn.disconnect();
            };
        } catch { /* ignore closed/invalid AudioContext during teardown */ }
    }

    function playCollisionImpact(impulse = 8.0) {
        if (!canPlayOneShot()) return;
        const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
        if (nowMs - lastImpactMs < 110) return;
        lastImpactMs = nowMs;

        const speedLike = impulse > 150 ? impulse / VEHICLE_SPECS.mass : impulse;
        const norm = clamp(speedLike / 28.0, 0.14, 1.0);

        try {
            const now = audioCtx.currentTime;

            // Layer 1: Low-frequency chassis structural thud
            const thudDur = 0.24;
            const thudSrc = audioCtx.createBufferSource();
            thudSrc.buffer = noiseBuffer;
            const thudFlt = audioCtx.createBiquadFilter();
            thudFlt.type = 'lowpass';
            thudFlt.frequency.setValueAtTime(175 + norm * 110, now);
            thudFlt.frequency.exponentialRampToValueAtTime(52, now + thudDur);
            thudFlt.Q.value = 1.8;

            const thudGain = audioCtx.createGain();
            thudGain.gain.setValueAtTime(0.58 * norm, now);
            thudGain.gain.exponentialRampToValueAtTime(0.001, now + thudDur);

            thudSrc.connect(thudFlt);
            thudFlt.connect(thudGain);
            thudGain.connect(masterGain);
            thudSrc.start(now, Math.random() * 0.4, thudDur);
            thudSrc.onended = () => {
                thudSrc.disconnect();
                thudFlt.disconnect();
                thudGain.disconnect();
            };

            // Layer 2: Armco / carbon-fiber impact crunch
            const scrapeDur = 0.16;
            const scrapeSrc = audioCtx.createBufferSource();
            scrapeSrc.buffer = noiseBuffer;
            const scrapeFlt = audioCtx.createBiquadFilter();
            scrapeFlt.type = 'bandpass';
            scrapeFlt.frequency.setValueAtTime(1150, now);
            scrapeFlt.Q.value = 1.4;

            const scrapeGain = audioCtx.createGain();
            scrapeGain.gain.setValueAtTime(0.32 * norm, now);
            scrapeGain.gain.exponentialRampToValueAtTime(0.001, now + scrapeDur);

            scrapeSrc.connect(scrapeFlt);
            scrapeFlt.connect(scrapeGain);
            scrapeGain.connect(masterGain);
            scrapeSrc.start(now, Math.random() * 0.4, scrapeDur);
            scrapeSrc.onended = () => {
                scrapeSrc.disconnect();
                scrapeFlt.disconnect();
                scrapeGain.disconnect();
            };
        } catch { /* ignore closed/invalid AudioContext during teardown */ }
    }

    function playFootstep(isRunning = false) {
        if (!canPlayOneShot()) return;
        try {
            const now = audioCtx.currentTime;
            const dur = isRunning ? 0.065 : 0.085;

            // Crisp shoe scuff
            const src = audioCtx.createBufferSource();
            src.buffer = noiseBuffer;
            const flt = audioCtx.createBiquadFilter();
            flt.type = 'bandpass';
            flt.frequency.setValueAtTime(isRunning ? 1220 : 880, now);
            flt.Q.value = 1.65;

            const gn = audioCtx.createGain();
            gn.gain.setValueAtTime(isRunning ? 0.19 : 0.12, now);
            gn.gain.exponentialRampToValueAtTime(0.001, now + dur);

            src.connect(flt);
            flt.connect(gn);
            gn.connect(masterGain);
            src.start(now, Math.random() * 0.6, dur);
            src.onended = () => {
                src.disconnect();
                flt.disconnect();
                gn.disconnect();
            };

            // Heel contact thump
            const heelDur = 0.06;
            const hSrc = audioCtx.createBufferSource();
            hSrc.buffer = noiseBuffer;
            const hFlt = audioCtx.createBiquadFilter();
            hFlt.type = 'lowpass';
            hFlt.frequency.setValueAtTime(145, now);

            const hGain = audioCtx.createGain();
            hGain.gain.setValueAtTime(isRunning ? 0.18 : 0.10, now);
            hGain.gain.exponentialRampToValueAtTime(0.001, now + heelDur);

            hSrc.connect(hFlt);
            hFlt.connect(hGain);
            hGain.connect(masterGain);
            hSrc.start(now, Math.random() * 0.6, heelDur);
            hSrc.onended = () => {
                hSrc.disconnect();
                hFlt.disconnect();
                hGain.disconnect();
            };
        } catch { /* ignore closed/invalid AudioContext during teardown */ }
    }

    function updateRivalSpatialAudio(listenerPos, listenerForward, racers) {
        if (!audioCtx || rivalVoices.length === 0 || !listenerPos || !listenerForward) return;
        const now = audioCtx.currentTime;

        if (!racers || racers.length === 0 || isMuted) {
            for (let v = 0; v < rivalVoices.length; v++) {
                rivalVoices[v].gain.gain.setTargetAtTime(0.0, now, 0.06);
            }
            return;
        }

        // Normalize listener forward XZ and right vector (forward x UP = (-fz, 0, fx))
        const fLen = Math.hypot(listenerForward.x || 0, listenerForward.z || -1) || 1.0;
        const fx = (listenerForward.x || 0) / fLen;
        const fz = (listenerForward.z !== undefined ? listenerForward.z : -1) / fLen;
        const rx = -fz;
        const rz = fx;

        const lx = listenerPos.x || 0;
        const lz = listenerPos.z || 0;

        // Zero-GC top-4 nearest selection
        for (let k = 0; k < MAX_RIVAL_VOICES; k++) {
            _nearestIdx[k] = -1;
            _nearestDistSq[k] = Infinity;
        }

        for (let i = 0; i < racers.length; i++) {
            const r = racers[i];
            if (!r || (r.root && r.root.visible === false)) continue;
            const pos = r.root ? r.root.position : (r.position || r);
            if (!pos) continue;
            const dx = (pos.x || 0) - lx;
            const dz = (pos.z || 0) - lz;
            const dSq = dx * dx + dz * dz;
            if (dSq > 125.0 * 125.0) continue;

            for (let k = 0; k < MAX_RIVAL_VOICES; k++) {
                if (dSq < _nearestDistSq[k]) {
                    for (let m = MAX_RIVAL_VOICES - 1; m > k; m--) {
                        _nearestIdx[m] = _nearestIdx[m - 1];
                        _nearestDistSq[m] = _nearestDistSq[m - 1];
                    }
                    _nearestIdx[k] = i;
                    _nearestDistSq[k] = dSq;
                    break;
                }
            }
        }

        for (let v = 0; v < MAX_RIVAL_VOICES; v++) {
            const voice = rivalVoices[v];
            const rIdx = _nearestIdx[v];
            if (rIdx < 0) {
                voice.gain.gain.setTargetAtTime(0.0, now, 0.06);
                voice.hasPrev = false;
                continue;
            }

            const r = racers[rIdx];
            const pos = r.root ? r.root.position : (r.position || r);
            const px = pos.x || 0;
            const pz = pos.z || 0;
            const dx = px - lx;
            const dz = pz - lz;
            const dist = Math.sqrt(_nearestDistSq[v]);

            const pan = clamp((dx * rx + dz * rz) / Math.max(2.5, dist), -1.0, 1.0);
            const atten = clamp(0.28 * Math.pow(6.5 / Math.max(3.8, dist), 1.38), 0.0, 0.34);
            const cutoff = clamp(3200.0 - dist * 24.0, 380.0, 3200.0);

            // Estimate rival engine RPM + physically exact real-dt Doppler shift
            const rSpeed = typeof r.speed === 'number' ? Math.abs(r.speed) : (typeof r.speedKmh === 'number' ? Math.abs(r.speedKmh) / 3.6 : 45.0);
            const rRpm = typeof r.rpm === 'number' ? r.rpm : (2400.0 + clamp(rSpeed / 85.0, 0.0, 1.0) * 5800.0);
            const rThrottle = typeof r.throttle === 'number' ? clamp(r.throttle, 0.0, 1.0) : 0.7;
            const loadGain = 0.68 + 0.36 * rThrottle;
            const loadCutoff = cutoff * (0.72 + 0.36 * rThrottle);
            let doppler = 1.0;
            const rKey = r.id || rIdx;
            if (voice.hasPrev && voice.racerId === rKey && typeof voice.lastTime === 'number') {
                const realDt = clamp(now - voice.lastTime, 0.004, 0.12);
                const vRadial = clamp((dist - voice.lastDist) / realDt, -75.0, 75.0);
                doppler = clamp(343.0 / (343.0 + vRadial), 0.76, 1.28);
            }
            voice.racerId = rKey;
            voice.lastX = px;
            voice.lastZ = pz;
            voice.lastDist = dist;
            voice.lastTime = now;
            voice.hasPrev = true;

            const rate = clamp((rRpm / 3600.0) * doppler, 0.48, 2.75);

            voice.src.playbackRate.setTargetAtTime(rate, now, 0.032);
            voice.filter.frequency.setTargetAtTime(clamp(loadCutoff, 320.0, 3800.0), now, 0.045);
            if (voice.panner) {
                voice.panner.pan.setTargetAtTime(pan, now, 0.04);
            }
            voice.gain.gain.setTargetAtTime(atten * loadGain, now, 0.045);
        }
    }

    function toggleMute(muted) {
        const nextMuted = typeof muted === 'boolean' ? muted : !isMuted;
        if (nextMuted === isMuted && arguments.length > 0) return isMuted;
        isMuted = nextMuted;

        if (masterGain && audioCtx) {
            masterGain.gain.setTargetAtTime(isMuted ? 0.0 : MASTER_VOLUME, audioCtx.currentTime, 0.035);
        }
        if (bus && typeof bus.getState === 'function' && typeof bus.setState === 'function') {
            if (bus.getState().audioMuted !== isMuted) {
                bus.setState({ audioMuted: isMuted });
            }
        }
        return isMuted;
    }

    function playThunderRumble(intensity = 0.8) {
        if (!canPlayOneShot()) return;
        try {
            const now = audioCtx.currentTime;
            const dur = 4.2 + Math.random() * 2.8;
            const src = audioCtx.createBufferSource();
            src.buffer = noiseBuffer;
            src.loop = true;

            const flt = audioCtx.createBiquadFilter();
            flt.type = 'lowpass';
            flt.frequency.setValueAtTime(75, now);
            flt.frequency.linearRampToValueAtTime(240 + Math.random() * 90, now + 0.85);
            flt.frequency.exponentialRampToValueAtTime(42, now + dur);

            const gn = audioCtx.createGain();
            const peak = clamp(intensity, 0.3, 1.0) * 0.42;
            gn.gain.setValueAtTime(0.001, now);
            gn.gain.linearRampToValueAtTime(peak, now + 0.65);
            gn.gain.exponentialRampToValueAtTime(peak * 0.45, now + 1.8);
            gn.gain.exponentialRampToValueAtTime(0.001, now + dur);

            const panner = typeof audioCtx.createStereoPanner === 'function' ? audioCtx.createStereoPanner() : null;
            if (panner) panner.pan.value = (Math.random() - 0.5) * 0.9;

            src.connect(flt);
            if (panner) {
                flt.connect(panner);
                panner.connect(gn);
            } else {
                flt.connect(gn);
            }
            gn.connect(masterGain);
            src.start(now);
            src.stop(now + dur + 0.08);
        } catch { /* ignore closed/invalid AudioContext during teardown */ }
    }

    // Subscribe to SimBus physics/state events for cohesive acoustic feedback
    if (bus && typeof bus.on === 'function') {
        bus.on(SIM_EVENTS.LIGHTNING, (payload) => {
            if (thunderTimerId) clearTimeout(thunderTimerId);
            const delayMs = 1100 + Math.random() * 1300; // realistic speed-of-sound lag after flash!
            const inten = (payload && typeof payload.intensity === 'number') ? payload.intensity : 0.8;
            thunderTimerId = setTimeout(() => {
                thunderTimerId = null;
                playThunderRumble(inten);
            }, delayMs);
        });
        bus.on(SIM_EVENTS.COLLISION, (payload) => {
            playCollisionImpact(payload && typeof payload.impulse === 'number' ? payload.impulse : 8.0);
        });
        bus.on(SIM_EVENTS.GEAR_SHIFT, (payload) => {
            if (!payload) return;
            if (payload.isDownshift && payload.blip) {
                overrunIntensity = Math.min(1.0, overrunIntensity + 0.75);
                if (payload.rpm > 4500) playBackfirePop();
            } else if (payload.isUpshift && payload.rpm > 6800) {
                overrunIntensity = Math.min(1.0, overrunIntensity + 0.45);
                playBackfirePop();
            }
        });
        bus.on(SIM_EVENTS.AUDIO_MUTE_CHANGED, (payload) => {
            if (payload && typeof payload.muted === 'boolean' && payload.muted !== isMuted) {
                isMuted = payload.muted;
                if (masterGain && audioCtx) {
                    masterGain.gain.setTargetAtTime(isMuted ? 0.0 : MASTER_VOLUME, audioCtx.currentTime, 0.035);
                }
            }
        });
    }

    return {
        initOnInteraction,
        update,
        playBackfirePop,
        playBlowOffValve,
        playCollisionImpact,
        playFootstep,
        playThunderRumble,
        updateRivalSpatialAudio,
        toggleMute
    };
}
