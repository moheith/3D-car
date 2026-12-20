/**
 * @file src/contracts.js
 * @description Backwards-compatible barrel re-exporting core constants, track math,
 * collision solvers, SimBus, and JSDoc module contracts from `src/core/*`.
 */

export {
    GRAVITY,
    CIRCUIT_CONSTANTS,
    VEHICLE_SPECS,
    STATIC_COLLIDERS,
    GENERATED_TEXTURES,
    WEATHER_PRESETS,
    GRAPHICS_PRESETS,
    DRIVE_MODES,
    RIVAL_CONFIGS
} from './core/constants.js';

export {
    trackCurve,
    TRACK_LENGTH,
    pitLaneCurve,
    PIT_LENGTH,
    TRACK_SAMPLES,
    TRACK_LOOKUP,
    PIT_SAMPLES,
    SECTOR_GATES,
    RACING_LINE_WAYPOINTS,
    queryTrackSurface,
    getTerrainHeight
} from './core/track.js';

export {
    resolveBarrierCollision,
    resolveObstacleCollision
} from './core/collision.js';

export {
    SIM_EVENTS,
    createSimBus,
    SimBus
} from './core/sim-bus.js';
