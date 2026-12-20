/**
 * @file src/core/sim-bus.js
 * @description Error-isolated shared state store and typed event bus (`SimBus` & `SIM_EVENTS`).
 */

import { CIRCUIT_CONSTANTS, WEATHER_PRESETS, GRAPHICS_PRESETS, DRIVE_MODES } from './constants.js';

export const SIM_EVENTS = Object.freeze({
    STATE_CHANGED: 'state:changed',
    RACE_COUNTDOWN: 'race:countdown',
    RACE_START: 'race:start',
    RACE_STATE_CHANGED: 'race:stateChanged',
    LAP_CROSSED: 'race:lapCrossed',
    SECTOR_CROSSED: 'race:sectorCrossed',
    RACE_FINISHED: 'race:finished',
    COLLISION: 'physics:collision',
    GEAR_SHIFT: 'physics:gearShift',
    PLAYER_MODE_CHANGED: 'player:modeChanged',
    CAMERA_CHANGED: 'camera:changed',
    HOOD_TOGGLED: 'car:hoodToggled',
    COLOR_CHANGED: 'car:colorChanged',
    DRIVE_MODE_CHANGED: 'car:driveModeChanged',
    CAR_RESET: 'car:reset',
    WEATHER_CHANGED: 'env:weatherChanged',
    LIGHTNING: 'env:lightning',
    GRAPHICS_CHANGED: 'gfx:graphicsChanged',
    AUDIO_MUTE_CHANGED: 'audio:muteChanged'
});

/**
 * Creates an isolated simulation event bus and reactive state container.
 */
export function createSimBus() {
    /** @type {Map<string, Set<Function>>} */
    const listeners = new Map();

    const state = {
        playerMode: 'driving',
        cameraMode: 'chase',
        weather: 'day',
        driveMode: 'sport',
        graphicsMode: 'auto',
        graphicsTier: 'high',
        hoodOpen: false,
        headlightsOn: false,
        racePhase: 'idle',
        countdownValue: 3,
        currentLap: 1,
        totalLaps: CIRCUIT_CONSTANTS.TOTAL_LAPS,
        currentSector: 1,
        lapTimeMs: 0,
        bestLapMs: null,
        lastLapMs: null,
        sectorTimesMs: [null, null, null],
        positionRank: 5,
        totalRacers: 5,
        inPitLane: false,
        audioMuted: false,
        carColor: 'rosso'
    };

    function on(event, handler) {
        if (typeof handler !== 'function') return () => {};
        if (!listeners.has(event)) listeners.set(event, new Set());
        listeners.get(event).add(handler);
        return () => off(event, handler);
    }

    function off(event, handler) {
        const set = listeners.get(event);
        if (set) set.delete(handler);
    }

    function once(event, handler) {
        if (typeof handler !== 'function') return () => {};
        const unsub = on(event, (payload) => {
            unsub();
            handler(payload);
        });
        return unsub;
    }

    function emit(event, payload) {
        const set = listeners.get(event);
        if (!set || set.size === 0) return;
        for (const fn of set) {
            try {
                fn(payload);
            } catch (err) {
                if (typeof console !== 'undefined' && console.error) {
                    console.error(`[SimBus] Listener error for "${event}":`, err);
                }
            }
        }
    }

    function setState(patch) {
        if (!patch || typeof patch !== 'object') return;
        Object.assign(state, patch);
        emit(SIM_EVENTS.STATE_CHANGED, state);
        if ('playerMode' in patch) emit(SIM_EVENTS.PLAYER_MODE_CHANGED, { mode: state.playerMode });
        if ('cameraMode' in patch) emit(SIM_EVENTS.CAMERA_CHANGED, { mode: state.cameraMode });
        if ('hoodOpen' in patch) emit(SIM_EVENTS.HOOD_TOGGLED, { open: state.hoodOpen });
        if ('weather' in patch) emit(SIM_EVENTS.WEATHER_CHANGED, { weather: state.weather, preset: WEATHER_PRESETS[state.weather] });
        if ('driveMode' in patch) emit(SIM_EVENTS.DRIVE_MODE_CHANGED, { driveMode: state.driveMode, preset: DRIVE_MODES[state.driveMode] });
        if ('carColor' in patch) emit(SIM_EVENTS.COLOR_CHANGED, { colorKey: state.carColor });
        if ('graphicsMode' in patch || 'graphicsTier' in patch) {
            emit(SIM_EVENTS.GRAPHICS_CHANGED, {
                graphicsMode: state.graphicsMode,
                graphicsTier: state.graphicsTier,
                preset: GRAPHICS_PRESETS[state.graphicsTier]
            });
        }
        if ('audioMuted' in patch) emit(SIM_EVENTS.AUDIO_MUTE_CHANGED, { muted: state.audioMuted });
    }

    function getState() {
        return state;
    }

    return {
        state,
        on,
        off,
        once,
        emit,
        setState,
        getState,
        events: SIM_EVENTS
    };
}

export const SimBus = createSimBus();
