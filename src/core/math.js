/**
 * @file src/core/math.js
 * @description Shared pure math, angle, smoothing, deterministic PRNG, and formatting utilities.
 */

export const TWO_PI = Math.PI * 2.0;

/**
 * Clamps `v` into `[minVal, maxVal]`.
 * @param {number} v
 * @param {number} minVal
 * @param {number} maxVal
 * @returns {number}
 */
export function clamp(v, minVal, maxVal) {
    return v < minVal ? minVal : (v > maxVal ? maxVal : v);
}

/**
 * Returns `v` if finite number, otherwise `fallback`.
 * @param {*} v
 * @param {number} [fallback=0]
 * @returns {number}
 */
export function finiteOr(v, fallback = 0) {
    return (typeof v === 'number' && Number.isFinite(v)) ? v : fallback;
}

/**
 * Frame-rate independent exponential smoothing alpha.
 * @param {number} rate
 * @param {number} dt
 * @returns {number}
 */
export function expAlpha(rate, dt) {
    return 1.0 - Math.exp(-rate * dt);
}

/**
 * Wraps an angle in radians into `[-PI, +PI]`.
 * @param {number} a
 * @returns {number}
 */
export function wrapAngle(a) {
    let x = a;
    while (x > Math.PI) x -= TWO_PI;
    while (x < -Math.PI) x += TWO_PI;
    return x;
}

/**
 * Cubic Hermite smoothstep interpolation.
 * @param {number} edge0
 * @param {number} edge1
 * @param {number} x
 * @returns {number}
 */
export function smoothstep(edge0, edge1, x) {
    const t = clamp((x - edge0) / (edge1 - edge0), 0.0, 1.0);
    return t * t * (3.0 - 2.0 * t);
}

/**
 * Quintic C2-continuous smootherstep interpolation.
 * @param {number} edge0
 * @param {number} edge1
 * @param {number} x
 * @returns {number}
 */
export function smootherstep(edge0, edge1, x) {
    const t = clamp((x - edge0) / (edge1 - edge0), 0.0, 1.0);
    return t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
}

/**
 * Deterministic sine-hash pseudo-random number in `[0, 1)`.
 * @param {number} seed
 * @returns {number}
 */
export function seededRand(seed) {
    const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
    return x - Math.floor(x);
}

/**
 * Formats milliseconds into `MM:SS.CC`, or `--:--.--` when invalid/non-positive.
 * @param {number|null|undefined} ms
 * @returns {string}
 */
export function formatLapTime(ms) {
    if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return '--:--.--';
    const totalCs = Math.floor(ms / 10);
    const cs = totalCs % 100;
    const totalSec = Math.floor(totalCs / 100);
    const sec = totalSec % 60;
    const min = Math.floor(totalSec / 60);
    return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}
