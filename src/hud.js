/**
 * @file src/hud.js
 * @description Bespoke Matte-Carbon Motorsport Telemetry HUD, Preloader,
 * Pre-Rendered Live Track Radar Minimap, 15-LED Shift Cluster, SVG G-Force Circle,
 * Live Standings Card, Countdown Lights, and Garage/Weather/Drive Dock for Apex Sovereign GT.
 *
 * Implements `HudControllerContract` from `src/contracts.js`:
 * `createHudController(simBus = SimBus, callbacks = {})`
 *   -> { update, setPlayerModeUI, setLoadingProgress, hideLoadingScreen,
 *        showBanner, updateRaceStandings, destroy }
 */

import {
    CIRCUIT_CONSTANTS,
    VEHICLE_SPECS,
    TRACK_SAMPLES,
    PIT_SAMPLES,
    DRIVE_MODES,
    WEATHER_PRESETS,
    SIM_EVENTS,
    SimBus
} from './contracts.js';

const PAINT_SWATCHES = Object.freeze([
    Object.freeze({ key: 'rosso',  label: 'Rosso Corsa',    hex: '#b80f0a' }),
    Object.freeze({ key: 'giallo', label: 'Giallo Modena',  hex: '#e0a208' }),
    Object.freeze({ key: 'nero',   label: 'Nero Daytona',   hex: '#111317' }),
    Object.freeze({ key: 'blu',    label: 'Blu Corsa',      hex: '#0f348c' }),
    Object.freeze({ key: 'grigio', label: 'Grigio Titanio', hex: '#7c8491' }),
    Object.freeze({ key: 'verde',  label: 'Verde Mantis',   hex: '#2ea022' })
]);

const CAMERA_LABELS = Object.freeze({
    chase: 'CHASE',
    cockpit: 'COCKPIT',
    engine: 'V8 BAY',
    hood: 'BONNET',
    orbit: 'ORBIT'
});

function finiteOr(v, fallback = 0) {
    return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
}

function formatLapTime(ms) {
    if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) {
        return '--:--.---';
    }
    const totalMs = Math.round(ms);
    const minutes = Math.floor(totalMs / 60000);
    const seconds = Math.floor((totalMs % 60000) / 1000);
    const millis = totalMs % 1000;
    return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(millis).padStart(3, '0')}`;
}

function formatGap(row) {
    if (!row || row.position === 1) return 'LEADER';
    if (typeof row.gapSec === 'number' && Number.isFinite(row.gapSec)) {
        return `+${row.gapSec.toFixed(2)}s`;
    }
    if (typeof row.gapMeters === 'number' && Number.isFinite(row.gapMeters)) {
        return `+${Math.round(row.gapMeters)}m`;
    }
    return '--';
}

function computeMinimapBounds() {
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;

    for (let i = 0; i < TRACK_SAMPLES.length; i++) {
        const p = TRACK_SAMPLES[i].position;
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.z < minZ) minZ = p.z;
        if (p.z > maxZ) maxZ = p.z;
    }
    for (let i = 0; i < PIT_SAMPLES.length; i++) {
        const p = PIT_SAMPLES[i].position;
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.z < minZ) minZ = p.z;
        if (p.z > maxZ) maxZ = p.z;
    }

    const size = 172;
    const pad = 18;
    const spanX = Math.max(1, maxX - minX);
    const spanZ = Math.max(1, maxZ - minZ);
    const scale = Math.min((size - pad * 2) / spanX, (size - pad * 2) / spanZ);
    const drawW = spanX * scale;
    const drawH = spanZ * scale;
    const offsetX = (size - drawW) * 0.5 - minX * scale;
    const offsetY = (size - drawH) * 0.5 - minZ * scale;

    return { size, scale, offsetX, offsetY };
}

const HUD_CSS = `
:root {
    --apex-bg: rgba(11, 14, 20, 0.80);
    --apex-bg-elevated: rgba(18, 22, 32, 0.92);
    --apex-border: rgba(255, 255, 255, 0.12);
    --apex-border-hi: rgba(255, 255, 255, 0.24);
    --apex-text: #f3f5f9;
    --apex-muted: #94a3b8;
    --apex-red: #dc2626;
    --apex-amber: #f59e0b;
    --apex-emerald: #10b981;
    --apex-sky: #38bdf8;
    --apex-font-sans: 'Inter', -apple-system, BlinkMacSystemFont, sans-serif;
    --apex-font-mono: 'JetBrains Mono', ui-monospace, SFMono-Regular, monospace;
}

#apex-loading-overlay {
    position: fixed;
    inset: 0;
    z-index: 10000;
    background: #090b10;
    display: flex;
    align-items: center;
    justify-content: center;
    font-family: var(--apex-font-sans);
    color: var(--apex-text);
    transition: opacity 0.42s ease;
}

.apex-load-card {
    width: min(440px, calc(100vw - 32px));
    background: #10141d;
    border: 1px solid rgba(255, 255, 255, 0.14);
    border-top: 2px solid var(--apex-red);
    border-radius: 6px;
    padding: 26px 30px;
}

.apex-load-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    margin-bottom: 14px;
    padding-bottom: 10px;
    border-bottom: 1px solid var(--apex-border);
}

.apex-load-title {
    font-size: 15px;
    font-weight: 800;
    letter-spacing: 0.9px;
}

.apex-load-title span {
    color: var(--apex-red);
}

.apex-load-pct {
    font-family: var(--apex-font-mono);
    font-size: 13px;
    font-weight: 700;
    color: var(--apex-text);
    font-variant-numeric: tabular-nums;
}

.apex-load-status {
    font-family: var(--apex-font-mono);
    font-size: 12px;
    color: var(--apex-muted);
    margin-bottom: 12px;
    min-height: 18px;
}

.apex-load-track {
    width: 100%;
    height: 4px;
    background: #1c2230;
    border-radius: 2px;
    overflow: hidden;
}

.apex-load-fill {
    width: 0%;
    height: 100%;
    background: var(--apex-red);
    transition: width 0.18s ease;
}

#apex-hud-root {
    position: fixed;
    inset: 0;
    z-index: 200;
    pointer-events: none;
    font-family: var(--apex-font-sans);
    color: var(--apex-text);
}

#apex-hud-root * {
    box-sizing: border-box;
    user-select: none;
}

.apex-card {
    background: var(--apex-bg);
    border: 1px solid var(--apex-border);
    border-radius: 6px;
    pointer-events: auto;
}

/* Top-Left Telemetry & Live Race Leaderboard (keeps center gantry 100% clear) */
#apex-race-card {
    position: fixed;
    top: 14px;
    left: 16px;
    width: 268px;
    padding: 10px 12px;
    display: flex;
    flex-direction: column;
    gap: 8px;
}

.apex-race-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    border-bottom: 1px solid var(--apex-border);
    padding-bottom: 7px;
}

.apex-pos-box {
    display: flex;
    align-items: baseline;
    gap: 4px;
    font-family: var(--apex-font-mono);
    font-variant-numeric: tabular-nums;
}

.apex-pos-main {
    font-size: 22px;
    font-weight: 800;
    line-height: 1;
    color: var(--apex-text);
}

.apex-pos-total {
    font-size: 11px;
    color: var(--apex-muted);
    font-weight: 600;
}

.apex-lap-box {
    text-align: right;
    font-family: var(--apex-font-mono);
    font-variant-numeric: tabular-nums;
}

.apex-lap-val {
    font-size: 13px;
    font-weight: 700;
    color: var(--apex-text);
}

.apex-sector-tag {
    font-size: 10px;
    color: var(--apex-muted);
    letter-spacing: 0.6px;
}

.apex-timing-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 6px 10px;
    font-family: var(--apex-font-mono);
    font-variant-numeric: tabular-nums;
}

.apex-time-cell {
    display: flex;
    flex-direction: column;
    gap: 1px;
}

.apex-time-lbl {
    font-size: 9px;
    color: var(--apex-muted);
    letter-spacing: 0.8px;
}

.apex-time-val {
    font-size: 12px;
    font-weight: 700;
    color: var(--apex-text);
}

.apex-time-val.best {
    color: var(--apex-emerald);
}

#apex-standings-list {
    display: flex;
    flex-direction: column;
    gap: 3px;
    border-top: 1px solid var(--apex-border);
    padding-top: 6px;
}

.apex-standing-row {
    display: grid;
    grid-template-columns: 20px 8px 1fr auto;
    align-items: center;
    gap: 6px;
    font-family: var(--apex-font-mono);
    font-size: 11px;
    padding: 3px 5px;
    border-radius: 3px;
    font-variant-numeric: tabular-nums;
}

.apex-standing-row.is-player {
    background: rgba(220, 38, 38, 0.20);
    border: 1px solid rgba(220, 38, 38, 0.45);
}

.apex-standing-pip {
    width: 7px;
    height: 7px;
    border-radius: 2px;
}

.apex-standing-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: var(--apex-font-sans);
    font-weight: 600;
    font-size: 11px;
}

.apex-standing-gap {
    color: var(--apex-muted);
    font-size: 10px;
}

/* Top-Right Compact Mode, Weather & Garage Action Dock */
#apex-action-dock {
    position: fixed;
    top: 14px;
    right: 16px;
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 5px;
    max-width: min(468px, calc(100vw - 320px));
}

/* Top-Center Live FPS & Active GPU Telemetry Pill */
#apex-perf-pill {
    position: fixed;
    top: 14px;
    left: 50%;
    transform: translateX(-50%);
    z-index: 25;
    pointer-events: auto;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 5px 11px;
    font-family: var(--apex-font-mono);
    font-size: 11px;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
}

.apex-fps-val {
    font-weight: 800;
    color: var(--apex-emerald);
    letter-spacing: 0.3px;
}

.apex-fps-val.warn { color: var(--apex-amber); }
.apex-fps-val.low { color: var(--apex-red); }

.apex-perf-sep {
    color: rgba(255, 255, 255, 0.22);
    font-size: 10px;
}

.apex-ms-val {
    color: var(--apex-muted);
    font-size: 10px;
    font-weight: 600;
}

.apex-gpu-badge {
    font-size: 9.5px;
    font-weight: 700;
    padding: 2px 6px;
    border-radius: 3px;
    letter-spacing: 0.4px;
    background: rgba(148, 163, 184, 0.14);
    border: 1px solid rgba(148, 163, 184, 0.32);
    color: var(--apex-text);
}

.apex-gpu-badge.dgpu {
    background: rgba(16, 185, 129, 0.15);
    border-color: rgba(16, 185, 129, 0.45);
    color: #34d399;
}

.apex-gpu-badge.igpu {
    background: rgba(245, 158, 11, 0.18);
    border-color: rgba(245, 158, 11, 0.55);
    color: #fbbf24;
}

.apex-quality-btn {
    font-family: var(--apex-font-mono);
    font-size: 9.5px;
    font-weight: 700;
    padding: 2px 6px;
    border-radius: 3px;
    letter-spacing: 0.4px;
    background: rgba(56, 189, 248, 0.14);
    border: 1px solid rgba(56, 189, 248, 0.40);
    color: #7dd3fc;
    cursor: pointer;
    transition: background 120ms ease, border-color 120ms ease;
}

.apex-quality-btn:hover {
    background: rgba(56, 189, 248, 0.25);
    border-color: rgba(56, 189, 248, 0.70);
}

.apex-dock-row {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 4px;
    padding: 4px 7px;
}

.apex-btn {
    background: rgba(255, 255, 255, 0.04);
    color: var(--apex-muted);
    border: 1px solid transparent;
    border-radius: 4px;
    padding: 4px 7px;
    font-family: var(--apex-font-mono);
    font-size: 10px;
    font-weight: 600;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease;
    white-space: nowrap;
}

.apex-btn:hover {
    color: var(--apex-text);
    background: rgba(255, 255, 255, 0.09);
}

.apex-btn.active {
    background: var(--apex-red);
    color: #ffffff;
    border-color: rgba(255, 255, 255, 0.18);
}

.apex-btn.race-cta {
    background: rgba(220, 38, 38, 0.88);
    color: #ffffff;
}

.apex-btn.race-cta:hover {
    background: #ef4444;
}

.apex-btn.mode-active {
    background: rgba(16, 185, 129, 0.22);
    color: #34d399;
    border-color: rgba(16, 185, 129, 0.48);
}

.apex-btn.secondary-on {
    background: var(--apex-bg-elevated);
    color: var(--apex-text);
    border-color: var(--apex-border-hi);
}

.apex-sep {
    width: 1px;
    height: 16px;
    background: var(--apex-border);
    margin: 0 2px;
}

.apex-swatch-group {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 0 2px;
}

.apex-swatch {
    width: 15px;
    height: 15px;
    border-radius: 3px;
    border: 1.5px solid rgba(255, 255, 255, 0.24);
    cursor: pointer;
    padding: 0;
}

.apex-swatch.active {
    border-color: #ffffff;
    box-shadow: 0 0 0 1px #0b0e14, 0 0 0 2.5px var(--apex-red);
}

/* Countdown Pod (docked safely below Start/Finish Gantry at top: 148px) */
#apex-countdown-hud {
    position: fixed;
    top: 148px;
    left: 50%;
    transform: translateX(-50%);
    padding: 8px 14px;
    display: none;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    pointer-events: none;
}

.apex-light-pods {
    display: flex;
    gap: 8px;
}

.apex-light-pod {
    width: 16px;
    height: 16px;
    border-radius: 50%;
    background: #1f1215;
    border: 1px solid rgba(255, 255, 255, 0.16);
}

.apex-light-pod.on {
    background: #ef4444;
    border-color: #fecaca;
}

.apex-countdown-lbl {
    font-family: var(--apex-font-mono);
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 1px;
    color: var(--apex-muted);
}

/* Banner Toast */
#apex-hud-banner {
    position: fixed;
    top: 108px;
    left: 50%;
    transform: translateX(-50%);
    padding: 8px 18px;
    border-radius: 5px;
    background: rgba(11, 14, 20, 0.90);
    border: 1px solid var(--apex-border-hi);
    border-left: 4px solid var(--apex-red);
    font-family: var(--apex-font-mono);
    font-size: 13px;
    font-weight: 700;
    letter-spacing: 0.7px;
    color: var(--apex-text);
    display: none;
    pointer-events: none;
    z-index: 260;
}

/* Bottom-Left Live Track Radar Minimap */
#apex-minimap-card {
    position: fixed;
    bottom: 16px;
    left: 16px;
    padding: 8px;
    display: flex;
    flex-direction: column;
    gap: 6px;
}

#apex-minimap-canvas {
    width: 172px;
    height: 172px;
    display: block;
    border-radius: 4px;
    background: rgba(8, 10, 15, 0.85);
}

.apex-minimap-foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-family: var(--apex-font-mono);
    font-size: 10px;
    color: var(--apex-muted);
    padding: 0 2px;
}

.apex-pit-warn {
    color: var(--apex-amber);
    font-weight: 700;
    display: none;
}

/* Bottom-Right Motorsport Speedometer & Telemetry Pod */
#apex-tacho-cluster {
    position: fixed;
    bottom: 16px;
    right: 16px;
    width: 454px;
    padding: 10px 14px 11px;
    display: flex;
    flex-direction: column;
    gap: 8px;
}

.apex-rpm-strip {
    display: grid;
    grid-template-columns: repeat(15, 1fr);
    gap: 3px;
    height: 6px;
}

.apex-rpm-led {
    background: #1f2430;
    border-radius: 1.5px;
}

.apex-rpm-led.green { background: #10b981; }
.apex-rpm-led.amber { background: #f59e0b; }
.apex-rpm-led.red   { background: #dc2626; }
.apex-rpm-led.flash { background: #38bdf8; }

.apex-tacho-grid {
    display: grid;
    grid-template-columns: 132px 1fr 62px;
    align-items: center;
    gap: 11px;
}

.apex-dial-wrap {
    position: relative;
    width: 132px;
    height: 132px;
    flex-shrink: 0;
}

.apex-dial-center {
    position: absolute;
    left: 50%;
    top: 50%;
    transform: translate(-50%, -52%);
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    pointer-events: none;
}

.apex-speed-val {
    font-family: var(--apex-font-mono);
    font-size: 25px;
    font-weight: 800;
    line-height: 1;
    letter-spacing: -1px;
    color: var(--apex-text);
    font-variant-numeric: tabular-nums;
}

.apex-speed-unit {
    font-family: var(--apex-font-mono);
    font-size: 7.5px;
    font-weight: 700;
    color: var(--apex-muted);
    letter-spacing: 1px;
    margin-top: 2px;
}

.apex-gear-notch {
    position: absolute;
    left: 50%;
    bottom: 4px;
    transform: translateX(-50%);
    background: rgba(14, 18, 28, 0.94);
    border: 1px solid var(--apex-border-hi);
    border-radius: 4px;
    padding: 2px 7px;
    display: flex;
    align-items: baseline;
    gap: 4px;
    pointer-events: none;
}

.apex-gear-val {
    font-family: var(--apex-font-mono);
    font-size: 18px;
    font-weight: 800;
    line-height: 1;
    color: var(--apex-red);
}

.apex-dct-badge {
    font-family: var(--apex-font-mono);
    font-size: 8px;
    font-weight: 700;
    color: var(--apex-muted);
    letter-spacing: 0.6px;
}

.apex-bars-col {
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
}

.apex-rpm-meta {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 6px;
    font-family: var(--apex-font-mono);
    font-size: 10.5px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
}

.apex-mode-pill {
    font-family: var(--apex-font-mono);
    font-size: 8.5px;
    font-weight: 800;
    letter-spacing: 0.6px;
    padding: 1px 5px;
    border-radius: 3px;
    background: rgba(245, 158, 11, 0.16);
    border: 1px solid rgba(245, 158, 11, 0.45);
    color: #f59e0b;
}

.apex-assists {
    display: flex;
    gap: 4px;
    font-size: 8.5px;
}

.apex-assist-tag {
    color: #475569;
    font-weight: 700;
}

.apex-assist-tag.active {
    color: var(--apex-amber);
}

.apex-bar-row {
    display: grid;
    grid-template-columns: 24px 1fr 48px;
    align-items: center;
    gap: 5px;
    font-family: var(--apex-font-mono);
    font-size: 8.5px;
    color: var(--apex-muted);
    font-variant-numeric: tabular-nums;
}

.apex-bar-val {
    text-align: right;
    color: var(--apex-text);
    font-weight: 700;
}

.apex-bar-track {
    height: 5px;
    background: #1f2430;
    border-radius: 2px;
    overflow: hidden;
}

.apex-bar-thr { height: 100%; width: 0%; background: var(--apex-emerald); }
.apex-bar-brk { height: 100%; width: 0%; background: var(--apex-red); }
.apex-bar-bst { height: 100%; width: 0%; background: var(--apex-sky); }

.apex-vitals-row {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 4px;
    padding-top: 4px;
    border-top: 1px solid var(--apex-border);
}

.apex-vital-cell {
    background: rgba(255, 255, 255, 0.03);
    border: 1px solid rgba(255, 255, 255, 0.07);
    border-radius: 3px;
    padding: 3px 5px;
    display: flex;
    flex-direction: column;
    gap: 1px;
    font-family: var(--apex-font-mono);
    font-variant-numeric: tabular-nums;
}

.apex-vital-lbl {
    font-size: 7.5px;
    color: var(--apex-muted);
    letter-spacing: 0.6px;
}

.apex-vital-val {
    font-size: 10px;
    font-weight: 700;
    color: var(--apex-text);
}

.apex-vital-val.warn {
    color: var(--apex-amber);
}

.apex-gforce-col {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
}

.apex-gforce-val {
    font-family: var(--apex-font-mono);
    font-size: 10px;
    font-weight: 700;
    color: var(--apex-text);
    font-variant-numeric: tabular-nums;
}

.apex-gforce-lbl {
    font-family: var(--apex-font-mono);
    font-size: 7.5px;
    color: var(--apex-muted);
    letter-spacing: 0.6px;
}

/* Walk Mode Prompt */
#apex-walk-prompt {
    position: fixed;
    bottom: 20px;
    left: 50%;
    transform: translateX(-50%);
    padding: 9px 16px;
    display: none;
    align-items: center;
    gap: 10px;
    font-family: var(--apex-font-mono);
    font-size: 12px;
    font-weight: 600;
}

.apex-walk-enter {
    color: var(--apex-muted);
}

.apex-walk-enter.in-range {
    color: var(--apex-emerald);
}

/* Controls Help Popover */
#apex-help-modal {
    position: fixed;
    top: 96px;
    right: 16px;
    width: 310px;
    padding: 12px 14px;
    display: none;
    flex-direction: column;
    gap: 8px;
    z-index: 280;
}

.apex-help-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-family: var(--apex-font-mono);
    font-size: 11px;
    font-weight: 700;
    border-bottom: 1px solid var(--apex-border);
    padding-bottom: 6px;
}

.apex-help-grid {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 5px 10px;
    font-size: 11px;
    align-items: center;
}

.apex-kbd {
    font-family: var(--apex-font-mono);
    font-size: 10px;
    font-weight: 700;
    background: #1b202b;
    border: 1px solid #333b4d;
    border-radius: 3px;
    padding: 1px 5px;
    color: var(--apex-text);
    text-align: center;
}

@media (max-width: 900px) {
    #apex-action-dock { max-width: calc(100vw - 296px); }
    #apex-tacho-cluster { width: 382px; padding: 8px 10px; }
    .apex-tacho-grid { grid-template-columns: 120px 1fr 54px; gap: 8px; }
}
`;

/**
 * Creates and mounts the bespoke Matte-Carbon Motorsport HUD Controller matching `HudControllerContract`.
 *
 * @param {typeof SimBus} [simBus=SimBus]
 * @param {Object} [callbacks={}]
 */
export function createHudController(simBus = SimBus, callbacks = {}) {
    const bus = simBus || SimBus;
    const cb = callbacks || {};
    const doc = cb.document || (typeof document !== 'undefined' ? document : null);

    const bounds = computeMinimapBounds();
    let minimapBgCanvas = null;
    let playerMode = 'driving';
    let helpOpen = false;
    let bannerTimer = 0.0;
    let hideTimer = null;
    let lastStandingRows = [];
    let oilTempC = 88.0;
    let coolantTempC = 84.0;
    let boostBarSmooth = 0.0;
    let fpsUiTimer = 0.25;
    let cachedGpuRaw = '';
    const uiCache = Object.create(null);
    let destroyed = false;

    function formatGpuBadge(rawLabel) {
        const raw = String(rawLabel || '').trim();
        if (!raw || raw === 'unknown') {
            return { text: 'GPU', isDiscrete: false, isIntegrated: false, tip: 'Active WebGL GPU adapter' };
        }
        const isDiscrete = /nvidia|geforce|\brtx\b|\bgtx\b|radeon rx/i.test(raw);
        const isIntegrated = !isDiscrete && /intel|uhd|iris|vega|radeon\(tm\) graphics|swiftshader/i.test(raw);

        const rtxMatch = raw.match(/(?:RTX|GTX)\s*\d{3,4}(?:\s*(?:Ti|SUPER))?/i);
        const rxMatch = raw.match(/Radeon\s*RX\s*\d{3,4}(?:\s*XT)?/i);
        let text = 'GPU';
        if (rtxMatch) {
            text = rtxMatch[0].toUpperCase().replace(/\s+/g, ' ');
        } else if (rxMatch) {
            text = rxMatch[0].replace(/\s+/g, ' ');
        } else if (/nvidia|geforce/i.test(raw)) {
            text = 'NVIDIA dGPU';
        } else if (/intel/i.test(raw)) {
            text = 'Intel iGPU';
        } else if (/amd|radeon/i.test(raw)) {
            text = 'AMD iGPU';
        } else {
            text = raw.slice(0, 14);
        }

        const tip = isIntegrated
            ? `${raw} — Running on integrated graphics. Launch via PLAY_GAME.bat or set Chrome to High Performance in Windows Settings > Display > Graphics to use NVIDIA RTX.`
            : raw;
        return { text, isDiscrete, isIntegrated, tip };
    }

    const DIAL_CX = 66;
    const DIAL_CY = 66;
    const DIAL_ARC_R = 50;
    const DIAL_CIRC = 2 * Math.PI * DIAL_ARC_R;
    const DIAL_SWEEP_LEN = DIAL_CIRC * (250 / 360);
    const DIAL_REDLINE_LEN = DIAL_SWEEP_LEN * ((9000 - 7800) / 9000);

    function setCachedText(node, key, val) {
        if (!node || uiCache[key] === val) return;
        uiCache[key] = val;
        node.textContent = val;
    }

    function setCachedAttr(node, key, attr, val) {
        if (!node || uiCache[key] === val) return;
        uiCache[key] = val;
        node.setAttribute(attr, val);
    }

    function setCachedStyle(node, key, prop, val) {
        if (!node || uiCache[key] === val) return;
        uiCache[key] = val;
        node.style[prop] = val;
    }

    const els = {};

    function el(tag, attrs = {}, text = '') {
        const node = doc.createElement(tag);
        for (const [k, v] of Object.entries(attrs)) {
            if (k === 'className') node.className = v;
            else if (k === 'id') node.id = v;
            else if (k === 'style' && typeof v === 'string') node.setAttribute('style', v);
            else if (k === 'type') node.type = v;
            else if (k === 'title') node.title = v;
            else if (k.startsWith('data-')) node.setAttribute(k, String(v));
            else node[k] = v;
        }
        if (text) node.textContent = text;
        if (String(tag).toLowerCase() === 'button') {
            node.tabIndex = -1;
            if (typeof node.addEventListener === 'function') {
                node.addEventListener('mousedown', (e) => {
                    if (e && typeof e.preventDefault === 'function') e.preventDefault();
                });
                node.addEventListener('click', () => {
                    if (typeof node.blur === 'function') node.blur();
                });
            }
        }
        return node;
    }

    function createSvgEl(tag, attrs = {}) {
        const node = typeof doc.createElementNS === 'function'
            ? doc.createElementNS('http://www.w3.org/2000/svg', tag)
            : doc.createElement(tag);
        for (const [k, v] of Object.entries(attrs)) {
            node.setAttribute(k, String(v));
        }
        return node;
    }

    function buildPreRenderedMinimap() {
        if (!doc) return;
        const off = doc.createElement('canvas');
        off.width = bounds.size;
        off.height = bounds.size;
        const ctx = typeof off.getContext === 'function' ? off.getContext('2d') : null;
        if (!ctx) return;

        ctx.clearRect(0, 0, bounds.size, bounds.size);

        // Pit lane outline
        ctx.beginPath();
        for (let i = 0; i < PIT_SAMPLES.length; i++) {
            const p = PIT_SAMPLES[i].position;
            const px = p.x * bounds.scale + bounds.offsetX;
            const py = p.z * bounds.scale + bounds.offsetY;
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
        }
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.45)';
        ctx.lineWidth = 2.5;
        ctx.stroke();

        // Main Grand Prix track outline
        ctx.beginPath();
        for (let i = 0; i < TRACK_SAMPLES.length; i += 4) {
            const p = TRACK_SAMPLES[i].position;
            const px = p.x * bounds.scale + bounds.offsetX;
            const py = p.z * bounds.scale + bounds.offsetY;
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.strokeStyle = 'rgba(241, 245, 249, 0.72)';
        ctx.lineWidth = 5.0;
        ctx.stroke();

        // Start/Finish perpendicular marker at sample 0
        const s0 = TRACK_SAMPLES[0];
        const sx = s0.position.x * bounds.scale + bounds.offsetX;
        const sy = s0.position.z * bounds.scale + bounds.offsetY;
        ctx.beginPath();
        ctx.moveTo(sx - s0.binormal.x * 5, sy - s0.binormal.z * 5);
        ctx.lineTo(sx + s0.binormal.x * 5, sy + s0.binormal.z * 5);
        ctx.strokeStyle = '#dc2626';
        ctx.lineWidth = 2.5;
        ctx.stroke();

        minimapBgCanvas = off;
    }

    function mountDom() {
        if (!doc || !doc.body) return;

        // Inject stylesheet once
        if (doc.head && (!doc.getElementById || !doc.getElementById('apex-hud-styles'))) {
            const styleEl = el('style', { id: 'apex-hud-styles' }, HUD_CSS);
            doc.head.appendChild(styleEl);
            els.style = styleEl;
        }

        // Preloader Overlay
        const loadOverlay = el('div', { id: 'apex-loading-overlay' });
        const loadCard = el('div', { className: 'apex-load-card' });
        const loadHead = el('div', { className: 'apex-load-head' });
        const loadTitle = el('div', { className: 'apex-load-title' });
        const loadSpan = el('span', {}, 'APEX ');
        loadTitle.appendChild(loadSpan);
        loadTitle.appendChild(doc.createTextNode('SOVEREIGN GT'));
        const loadPct = el('div', { className: 'apex-load-pct', id: 'apex-load-pct' }, '0%');
        loadHead.append(loadTitle, loadPct);
        const loadStatus = el('div', { className: 'apex-load-status', id: 'apex-load-status' }, 'Initializing Telemetry & GPU Assets...');
        const loadTrack = el('div', { className: 'apex-load-track' });
        const loadFill = el('div', { className: 'apex-load-fill', id: 'apex-load-fill' });
        loadTrack.appendChild(loadFill);
        loadCard.append(loadHead, loadStatus, loadTrack);
        loadOverlay.appendChild(loadCard);
        doc.body.appendChild(loadOverlay);
        els.loadOverlay = loadOverlay;
        els.loadPct = loadPct;
        els.loadStatus = loadStatus;
        els.loadFill = loadFill;

        // Root HUD container
        const root = el('div', { id: 'apex-hud-root' });
        els.root = root;

        // 1. Top-Left Race & Leaderboard Card
        const raceCard = el('div', { id: 'apex-race-card', className: 'apex-card' });
        const raceTop = el('div', { className: 'apex-race-top' });
        const posBox = el('div', { className: 'apex-pos-box' });
        const posMain = el('span', { className: 'apex-pos-main', id: 'apex-pos-main' }, 'P5');
        const posTotal = el('span', { className: 'apex-pos-total', id: 'apex-pos-total' }, '/5');
        posBox.append(posMain, posTotal);

        const lapBox = el('div', { className: 'apex-lap-box' });
        const lapVal = el('div', { className: 'apex-lap-val', id: 'apex-lap-val' }, `LAP 1/${CIRCUIT_CONSTANTS.TOTAL_LAPS}`);
        const sectorTag = el('div', { className: 'apex-sector-tag', id: 'apex-sector-tag' }, 'FREE ROAM • S1');
        lapBox.append(lapVal, sectorTag);
        raceTop.append(posBox, lapBox);

        const timingGrid = el('div', { className: 'apex-timing-grid' });
        const makeTimeCell = (lbl, id, valClass = 'apex-time-val') => {
            const cell = el('div', { className: 'apex-time-cell' });
            cell.appendChild(el('span', { className: 'apex-time-lbl' }, lbl));
            const val = el('span', { className: valClass, id }, '--:--.---');
            cell.appendChild(val);
            return { cell, val };
        };
        const curCell = makeTimeCell('CURRENT LAP', 'apex-cur-lap');
        const bestCell = makeTimeCell('BEST LAP', 'apex-best-lap', 'apex-time-val best');
        const gapCell = makeTimeCell('GAP TO LEAD', 'apex-gap-val');
        const lastCell = makeTimeCell('LAST LAP', 'apex-last-lap');
        curCell.val.textContent = '00:00.000';
        gapCell.val.textContent = 'LEADER';
        timingGrid.append(curCell.cell, bestCell.cell, gapCell.cell, lastCell.cell);

        const standingsList = el('div', { id: 'apex-standings-list' });
        standingsList.style.display = 'none';
        raceCard.append(raceTop, timingGrid, standingsList);
        root.appendChild(raceCard);

        els.posMain = posMain;
        els.posTotal = posTotal;
        els.lapVal = lapVal;
        els.sectorTag = sectorTag;
        els.curLap = curCell.val;
        els.bestLap = bestCell.val;
        els.gapVal = gapCell.val;
        els.lastLap = lastCell.val;
        els.standingsList = standingsList;

        // 2. Top-Right Compact Action & Garage Dock
        const dock = el('div', { id: 'apex-action-dock' });
        const row1 = el('div', { className: 'apex-card apex-dock-row' });

        const btnRace = el('button', { type: 'button', className: 'apex-btn race-cta', id: 'apex-btn-race' }, 'START 3-LAP RACE');
        btnRace.addEventListener('click', () => {
            const st = bus.getState ? bus.getState() : {};
            const p = String(st.racePhase || '').toLowerCase();
            if (p === 'racing' || p === 'countdown') {
                if (typeof cb.onFreeRoam === 'function') cb.onFreeRoam();
                else if (typeof cb.onStartRace === 'function') cb.onStartRace(false);
                else bus.setState?.({ racePhase: 'free_roam' });
            } else {
                if (typeof cb.onStartRace === 'function') cb.onStartRace(true);
                else bus.setState?.({ racePhase: 'countdown' });
            }
        });

        const btnWalk = el('button', { type: 'button', className: 'apex-btn mode-active', id: 'apex-btn-walk' }, '[F] EXIT CAR');
        btnWalk.addEventListener('click', () => {
            if (typeof cb.onTogglePlayerMode === 'function') cb.onTogglePlayerMode();
            else bus.setState?.({ playerMode: playerMode === 'driving' ? 'walking' : 'driving' });
        });

        const btnCam = el('button', { type: 'button', className: 'apex-btn drive-widget', id: 'apex-btn-cam' }, '[C] CHASE');
        btnCam.addEventListener('click', () => {
            if (typeof cb.onCycleCamera === 'function') {
                cb.onCycleCamera();
            } else {
                const order = ['chase', 'cockpit', 'engine', 'hood', 'orbit'];
                const cur = bus.getState ? bus.getState().cameraMode : 'chase';
                const next = order[(order.indexOf(cur) + 1) % order.length];
                cb.onCameraChange?.(next);
                bus.setState?.({ cameraMode: next });
            }
        });

        const btnHood = el('button', { type: 'button', className: 'apex-btn', id: 'apex-btn-hood' }, '[H] BAY');
        btnHood.addEventListener('click', () => {
            if (typeof cb.onToggleHood === 'function') cb.onToggleHood();
            else bus.setState?.({ hoodOpen: !(bus.getState?.().hoodOpen) });
        });

        const btnAudio = el('button', { type: 'button', className: 'apex-btn', id: 'apex-btn-audio', title: 'Mute / Unmute Audio' }, 'AUDIO: ON');
        btnAudio.addEventListener('click', () => {
            if (typeof cb.onToggleAudio === 'function') {
                cb.onToggleAudio();
            } else {
                const muted = Boolean(bus.getState?.().audioMuted);
                bus.setState?.({ audioMuted: !muted });
            }
        });

        const btnHelp = el('button', { type: 'button', className: 'apex-btn', id: 'apex-btn-help', title: 'Controls Help' }, '?');
        btnHelp.addEventListener('click', () => {
            helpOpen = !helpOpen;
            if (els.helpModal) els.helpModal.style.display = helpOpen ? 'flex' : 'none';
            btnHelp.classList.toggle('secondary-on', helpOpen);
        });

        row1.append(btnRace, btnWalk, btnCam, btnHood, btnAudio, btnHelp);

        const row2 = el('div', { className: 'apex-card apex-dock-row' });

        // Drive mode pills
        els.driveModeBtns = {};
        for (const modeId of ['strada', 'sport', 'corsa', 'drift']) {
            const preset = DRIVE_MODES[modeId];
            const b = el('button', {
                type: 'button',
                className: `apex-btn${modeId === 'sport' ? ' active' : ''}`,
                'data-drive-mode': modeId
            }, preset ? preset.label : modeId.toUpperCase());
            b.addEventListener('click', () => {
                if (typeof cb.onDriveModeChange === 'function') cb.onDriveModeChange(modeId);
                bus.setState?.({ driveMode: modeId });
            });
            els.driveModeBtns[modeId] = b;
            row2.appendChild(b);
        }

        const btnGearbox = el('button', { type: 'button', className: 'apex-btn secondary-on', id: 'apex-btn-gearbox', title: 'Toggle Auto / Manual DCT' }, 'AUTO');
        btnGearbox.addEventListener('click', () => {
            if (typeof cb.onToggleManual === 'function') cb.onToggleManual();
            else if (typeof cb.onGearboxToggle === 'function') cb.onGearboxToggle();
        });
        row2.appendChild(el('span', { className: 'apex-sep' }));
        row2.appendChild(btnGearbox);
        row2.appendChild(el('span', { className: 'apex-sep' }));

        // Weather pills
        els.weatherBtns = {};
        for (const wId of ['day', 'sunset', 'night', 'rain']) {
            const b = el('button', {
                type: 'button',
                className: `apex-btn${wId === 'day' ? ' active' : ''}`,
                'data-weather': wId
            }, wId.toUpperCase());
            b.addEventListener('click', () => {
                if (typeof cb.onWeatherChange === 'function') cb.onWeatherChange(wId);
                bus.setState?.({ weather: wId });
            });
            els.weatherBtns[wId] = b;
            row2.appendChild(b);
        }

        row2.appendChild(el('span', { className: 'apex-sep' }));

        // Paint swatches
        const swatchGroup = el('div', { className: 'apex-swatch-group' });
        els.swatchBtns = {};
        for (const sw of PAINT_SWATCHES) {
            const b = el('button', {
                type: 'button',
                className: `apex-swatch${sw.key === 'rosso' ? ' active' : ''}`,
                title: sw.label,
                style: `background:${sw.hex}`,
                'data-color': sw.key
            });
            b.addEventListener('click', () => {
                if (typeof cb.onColorChange === 'function') cb.onColorChange(sw.key);
                bus.setState?.({ carColor: sw.key });
            });
            els.swatchBtns[sw.key] = b;
            swatchGroup.appendChild(b);
        }
        row2.appendChild(swatchGroup);

        dock.append(row1, row2);
        root.appendChild(dock);

        // 2b. Top-Center Live FPS & Active GPU Telemetry Pill
        const perfPill = el('div', { id: 'apex-perf-pill', className: 'apex-card' });
        const fpsVal = el('span', { className: 'apex-fps-val', id: 'apex-fps-val' }, '-- FPS');
        const perfSep1 = el('span', { className: 'apex-perf-sep' }, '•');
        const frameMsVal = el('span', { className: 'apex-ms-val', id: 'apex-frame-ms' }, '-- ms');
        const perfSep2 = el('span', { className: 'apex-perf-sep' }, '•');
        const gpuBadge = el('span', { className: 'apex-gpu-badge', id: 'apex-gpu-badge', title: 'Active WebGL GPU' }, 'GPU');
        const perfSep3 = el('span', { className: 'apex-perf-sep' }, '•');
        const qualityBtn = el('button', {
            type: 'button',
            className: 'apex-quality-btn',
            id: 'apex-quality-btn',
            title: 'Click to switch Graphics Quality (AUTO adjusts live for any GPU/CPU)'
        }, 'AUTO • HIGH');
        qualityBtn.addEventListener('click', () => {
            if (typeof cb.onCycleQuality === 'function') cb.onCycleQuality();
        });
        perfPill.append(fpsVal, perfSep1, frameMsVal, perfSep2, gpuBadge, perfSep3, qualityBtn);
        root.appendChild(perfPill);

        els.perfPill = perfPill;
        els.fpsVal = fpsVal;
        els.frameMsVal = frameMsVal;
        els.gpuBadge = gpuBadge;
        els.qualityBtn = qualityBtn;

        els.btnRace = btnRace;
        els.btnWalk = btnWalk;
        els.btnCam = btnCam;
        els.btnHood = btnHood;
        els.btnAudio = btnAudio;
        els.btnHelp = btnHelp;
        els.btnGearbox = btnGearbox;

        // 3. Countdown Light HUD (safely below gantry)
        const countdownHud = el('div', { id: 'apex-countdown-hud', className: 'apex-card' });
        const podsRow = el('div', { className: 'apex-light-pods' });
        els.countdownPods = [];
        for (let i = 0; i < 5; i++) {
            const pod = el('div', { className: 'apex-light-pod' });
            els.countdownPods.push(pod);
            podsRow.appendChild(pod);
        }
        const countdownLbl = el('div', { className: 'apex-countdown-lbl', id: 'apex-countdown-lbl' }, 'STARTING PROCEDURE');
        countdownHud.append(podsRow, countdownLbl);
        root.appendChild(countdownHud);
        els.countdownHud = countdownHud;
        els.countdownLbl = countdownLbl;

        // 4. Center Event Banner
        const banner = el('div', { id: 'apex-hud-banner' });
        root.appendChild(banner);
        els.banner = banner;

        // 5. Bottom-Left Live Track Radar Minimap
        const minimapCard = el('div', { id: 'apex-minimap-card', className: 'apex-card' });
        const minimapCanvas = el('canvas', { id: 'apex-minimap-canvas', width: bounds.size, height: bounds.size });
        const minimapFoot = el('div', { className: 'apex-minimap-foot' });
        const surfaceBadge = el('span', { id: 'apex-surface-badge' }, 'ASPHALT');
        const pitWarn = el('span', { className: 'apex-pit-warn', id: 'apex-pit-warn' }, 'PIT LIMIT 80');
        minimapFoot.append(surfaceBadge, pitWarn);
        minimapCard.append(minimapCanvas, minimapFoot);
        root.appendChild(minimapCard);

        els.minimapCanvas = minimapCanvas;
        els.surfaceBadge = surfaceBadge;
        els.pitWarn = pitWarn;
        buildPreRenderedMinimap();

        // 6. Bottom-Right Motorsport SVG Speedometer & Telemetry Pod
        const tacho = el('div', { id: 'apex-tacho-cluster', className: 'apex-card drive-widget' });
        const rpmStrip = el('div', { className: 'apex-rpm-strip' });
        els.rpmLeds = [];
        for (let i = 0; i < 15; i++) {
            const led = el('div', { className: 'apex-rpm-led' });
            els.rpmLeds.push(led);
            rpmStrip.appendChild(led);
        }

        const tachoGrid = el('div', { className: 'apex-tacho-grid' });

        // Left: Calibrated 250-deg SVG Analog + Digital Tachometer/Speedometer Dial
        const dialWrap = el('div', { className: 'apex-dial-wrap' });
        const dialSvg = createSvgEl('svg', { width: 132, height: 132, viewBox: '0 0 132 132' });
        dialSvg.appendChild(createSvgEl('circle', {
            cx: DIAL_CX, cy: DIAL_CY, r: 62,
            fill: '#0a0d14', stroke: 'rgba(255,255,255,0.16)', 'stroke-width': 1.2
        }));
        dialSvg.appendChild(createSvgEl('circle', {
            cx: DIAL_CX, cy: DIAL_CY, r: 57,
            fill: 'none', stroke: 'rgba(255,255,255,0.06)', 'stroke-width': 1
        }));
        dialSvg.appendChild(createSvgEl('circle', {
            cx: DIAL_CX, cy: DIAL_CY, r: DIAL_ARC_R,
            fill: 'none', stroke: 'rgba(255,255,255,0.09)', 'stroke-width': 6,
            'stroke-dasharray': `${DIAL_SWEEP_LEN.toFixed(2)} ${DIAL_CIRC.toFixed(2)}`,
            'stroke-linecap': 'round',
            transform: `rotate(145 ${DIAL_CX} ${DIAL_CY})`
        }));
        dialSvg.appendChild(createSvgEl('circle', {
            cx: DIAL_CX, cy: DIAL_CY, r: DIAL_ARC_R,
            fill: 'none', stroke: 'rgba(220,38,38,0.42)', 'stroke-width': 6,
            'stroke-dasharray': `${DIAL_REDLINE_LEN.toFixed(2)} ${DIAL_CIRC.toFixed(2)}`,
            transform: `rotate(361.67 ${DIAL_CX} ${DIAL_CY})`
        }));
        const rpmArc = createSvgEl('circle', {
            id: 'apex-rpm-arc',
            cx: DIAL_CX, cy: DIAL_CY, r: DIAL_ARC_R,
            fill: 'none', stroke: '#10b981', 'stroke-width': 6,
            'stroke-dasharray': `${DIAL_SWEEP_LEN.toFixed(2)} ${DIAL_CIRC.toFixed(2)}`,
            'stroke-dashoffset': (DIAL_SWEEP_LEN * (1 - VEHICLE_SPECS.idleRpm / 9000)).toFixed(2),
            'stroke-linecap': 'round',
            transform: `rotate(145 ${DIAL_CX} ${DIAL_CY})`
        });
        dialSvg.appendChild(rpmArc);

        // 0..9 x1000 RPM major & 0.5 minor ticks + numerals
        for (let step = 0; step <= 18; step++) {
            const val = step * 0.5;
            const deg = -125 + (val / 9.0) * 250;
            const rad = (deg * Math.PI) / 180;
            const sinA = Math.sin(rad);
            const cosA = Math.cos(rad);
            const isMajor = (step % 2) === 0;
            const rOut = 54.5;
            const rIn = isMajor ? 45.5 : 49.0;
            dialSvg.appendChild(createSvgEl('line', {
                x1: (DIAL_CX + rIn * sinA).toFixed(2),
                y1: (DIAL_CY - rIn * cosA).toFixed(2),
                x2: (DIAL_CX + rOut * sinA).toFixed(2),
                y2: (DIAL_CY - rOut * cosA).toFixed(2),
                stroke: val >= 7.8 ? '#ef4444' : (isMajor ? 'rgba(241,245,249,0.88)' : 'rgba(148,163,184,0.46)'),
                'stroke-width': isMajor ? 1.6 : 1.0
            }));
            if (isMajor) {
                const lbl = createSvgEl('text', {
                    x: (DIAL_CX + 37.5 * sinA).toFixed(2),
                    y: (DIAL_CY - 37.5 * cosA + 2.7).toFixed(2),
                    'text-anchor': 'middle',
                    'font-family': 'var(--apex-font-mono)',
                    'font-size': '8.2',
                    'font-weight': '700',
                    fill: val >= 8 ? '#ef4444' : '#cbd5e1'
                });
                lbl.textContent = String(val);
                dialSvg.appendChild(lbl);
            }
        }

        // Rotating RPM Needle (pivots under center speed hub)
        const initAngle = -125 + (VEHICLE_SPECS.idleRpm / 9000) * 250;
        const rpmNeedle = createSvgEl('g', {
            id: 'apex-rpm-needle',
            transform: `rotate(${initAngle.toFixed(1)} ${DIAL_CX} ${DIAL_CY})`
        });
        rpmNeedle.appendChild(createSvgEl('polygon', {
            points: `${DIAL_CX - 1.5},${DIAL_CY} ${DIAL_CX - 0.7},${DIAL_CY - 44} ${DIAL_CX + 0.7},${DIAL_CY - 44} ${DIAL_CX + 1.5},${DIAL_CY}`,
            fill: '#f8fafc'
        }));
        rpmNeedle.appendChild(createSvgEl('polygon', {
            points: `${DIAL_CX - 0.8},${DIAL_CY - 38} ${DIAL_CX - 0.45},${DIAL_CY - 51.5} ${DIAL_CX + 0.45},${DIAL_CY - 51.5} ${DIAL_CX + 0.8},${DIAL_CY - 38}`,
            fill: '#dc2626'
        }));
        dialSvg.appendChild(rpmNeedle);

        // Center Hub Mask behind Speed Digital Readout
        dialSvg.appendChild(createSvgEl('circle', {
            cx: DIAL_CX, cy: DIAL_CY, r: 25.5,
            fill: '#0d111a', stroke: 'rgba(255,255,255,0.16)', 'stroke-width': 1
        }));

        const dialCenter = el('div', { className: 'apex-dial-center' });
        const speedVal = el('div', { className: 'apex-speed-val', id: 'apex-speed-val' }, '0');
        const speedUnit = el('div', { className: 'apex-speed-unit' }, 'KM/H');
        dialCenter.append(speedVal, speedUnit);

        const gearNotch = el('div', { className: 'apex-gear-notch' });
        const gearVal = el('div', { className: 'apex-gear-val', id: 'apex-gear-val' }, '1');
        const dctBadge = el('div', { className: 'apex-dct-badge', id: 'apex-dct-badge' }, 'A • DCT');
        gearNotch.append(gearVal, dctBadge);
        dialWrap.append(dialSvg, dialCenter, gearNotch);

        // Center: Motorsport Telemetry Readouts, Boost/Pedal Bars & Engine Vitals
        const barsCol = el('div', { className: 'apex-bars-col' });
        const rpmMeta = el('div', { className: 'apex-rpm-meta' });
        const rpmText = el('span', { id: 'apex-rpm-val' }, '950 RPM');
        const driveBadge = el('span', { className: 'apex-mode-pill', id: 'apex-drive-badge' }, 'SPORT');
        const assists = el('div', { className: 'apex-assists' });
        const tcTag = el('span', { className: 'apex-assist-tag', id: 'apex-tag-tc' }, 'TC');
        const absTag = el('span', { className: 'apex-assist-tag', id: 'apex-tag-abs' }, 'ABS');
        const escTag = el('span', { className: 'apex-assist-tag', id: 'apex-tag-esc' }, 'ESC');
        assists.append(tcTag, absTag, escTag);
        rpmMeta.append(rpmText, driveBadge, assists);

        const makeBar = (lbl, fillClass, valId, initValText) => {
            const row = el('div', { className: 'apex-bar-row' });
            row.appendChild(el('span', {}, lbl));
            const track = el('div', { className: 'apex-bar-track' });
            const fill = el('div', { className: fillClass });
            track.appendChild(fill);
            const valEl = el('span', { className: 'apex-bar-val', id: valId }, initValText);
            row.append(track, valEl);
            return { row, fill, valEl };
        };
        const bstBar = makeBar('BST', 'apex-bar-bst', 'apex-boost-val', '0.00 BAR');
        const thrBar = makeBar('THR', 'apex-bar-thr', 'apex-thr-pct', '0%');
        const brkBar = makeBar('BRK', 'apex-bar-brk', 'apex-brk-pct', '0%');

        const vitalsRow = el('div', { className: 'apex-vitals-row' });
        const makeVital = (lbl, id, initText) => {
            const cell = el('div', { className: 'apex-vital-cell' });
            cell.appendChild(el('span', { className: 'apex-vital-lbl' }, lbl));
            const val = el('span', { className: 'apex-vital-val', id }, initText);
            cell.appendChild(val);
            return { cell, val };
        };
        const oilVital = makeVital('OIL', 'apex-oil-temp', '88°C');
        const h2oVital = makeVital('H2O', 'apex-coolant-temp', '84°C');
        const slipVital = makeVital('SLIP', 'apex-slip-val', '0.0°');
        vitalsRow.append(oilVital.cell, h2oVital.cell, slipVital.cell);

        barsCol.append(rpmMeta, bstBar.row, thrBar.row, brkBar.row, vitalsRow);

        // Right: SVG G-Force Traction Circle
        const gCol = el('div', { className: 'apex-gforce-col' });
        const svg = createSvgEl('svg', { width: 58, height: 58, viewBox: '0 0 58 58' });
        svg.appendChild(createSvgEl('circle', { cx: 29, cy: 29, r: 26, fill: '#0c1018', stroke: 'rgba(255,255,255,0.16)', 'stroke-width': 1 }));
        svg.appendChild(createSvgEl('circle', { cx: 29, cy: 29, r: 17, fill: 'none', stroke: 'rgba(255,255,255,0.09)', 'stroke-width': 1 }));
        svg.appendChild(createSvgEl('circle', { cx: 29, cy: 29, r: 8.5, fill: 'none', stroke: 'rgba(255,255,255,0.08)', 'stroke-width': 1 }));
        svg.appendChild(createSvgEl('line', { x1: 3, y1: 29, x2: 55, y2: 29, stroke: 'rgba(255,255,255,0.10)', 'stroke-width': 1 }));
        svg.appendChild(createSvgEl('line', { x1: 29, y1: 3, x2: 29, y2: 55, stroke: 'rgba(255,255,255,0.10)', 'stroke-width': 1 }));
        const gDot = createSvgEl('circle', { id: 'apex-gforce-dot', cx: 29, cy: 29, r: 3.8, fill: '#dc2626', stroke: '#ffffff', 'stroke-width': 1 });
        svg.appendChild(gDot);
        const gVal = el('div', { className: 'apex-gforce-val', id: 'apex-gforce-val' }, '0.0G');
        const gLbl = el('div', { className: 'apex-gforce-lbl' }, 'G-LOAD');
        gCol.append(svg, gVal, gLbl);

        tachoGrid.append(dialWrap, barsCol, gCol);
        tacho.append(rpmStrip, tachoGrid);
        root.appendChild(tacho);

        els.tacho = tacho;
        els.speedVal = speedVal;
        els.gearVal = gearVal;
        els.dctBadge = dctBadge;
        els.rpmText = rpmText;
        els.rpmArc = rpmArc;
        els.rpmNeedle = rpmNeedle;
        els.driveBadge = driveBadge;
        els.tcTag = tcTag;
        els.absTag = absTag;
        els.escTag = escTag;
        els.thrFill = thrBar.fill;
        els.thrPct = thrBar.valEl;
        els.brkFill = brkBar.fill;
        els.brkPct = brkBar.valEl;
        els.bstFill = bstBar.fill;
        els.boostVal = bstBar.valEl;
        els.oilTemp = oilVital.val;
        els.coolantTemp = h2oVital.val;
        els.slipVal = slipVital.val;
        els.gDot = gDot;
        els.gVal = gVal;

        // 7. Walk Mode Sleek Prompt
        const walkPrompt = el('div', { id: 'apex-walk-prompt', className: 'apex-card' });
        const walkBase = el('span', {}, 'Walk WASD • Sprint Shift • ');
        const walkEnter = el('span', { className: 'apex-walk-enter', id: 'apex-walk-enter' }, '[F] Enter Car (move closer)');
        walkPrompt.append(walkBase, walkEnter);
        root.appendChild(walkPrompt);
        els.walkPrompt = walkPrompt;
        els.walkEnter = walkEnter;

        // 8. Controls Help Popover
        const helpModal = el('div', { id: 'apex-help-modal', className: 'apex-card' });
        const helpHead = el('div', { className: 'apex-help-head' });
        helpHead.appendChild(el('span', {}, 'CONTROLS & TELEMETRY'));
        const closeHelp = el('button', { type: 'button', className: 'apex-btn' }, 'CLOSE');
        closeHelp.addEventListener('click', () => {
            helpOpen = false;
            helpModal.style.display = 'none';
            btnHelp.classList.remove('secondary-on');
        });
        helpHead.appendChild(closeHelp);

        const helpGrid = el('div', { className: 'apex-help-grid' });
        const pairs = [
            ['WASD / ARROWS', 'Drive / Steer / Walk'],
            ['SPACE', 'Handbrake Slide'],
            ['E / Q', 'Sequential Shift Up / Down'],
            ['M', 'Toggle Auto / Manual DCT'],
            ['1 - 4', 'Drive Mode (Strada..Drift)'],
            ['F', 'Exit / Enter Vehicle'],
            ['C', 'Cycle Camera View'],
            ['H', 'Open Engine Bay & Frunk'],
            ['R', 'Reset Car to Track'],
            ['DRAG / SCROLL', 'Free Look Orbit / Zoom']
        ];
        for (const [kText, desc] of pairs) {
            helpGrid.append(el('span', { className: 'apex-kbd' }, kText), el('span', {}, desc));
        }
        helpModal.append(helpHead, helpGrid);
        root.appendChild(helpModal);
        els.helpModal = helpModal;

        doc.body.appendChild(root);
    }

    // ------------------------------------------------------------------------
    // PUBLIC HUD CONTROLLER METHODS
    // ------------------------------------------------------------------------
    function setLoadingProgress(progress01, statusText = '') {
        const pct = Math.round(clamp(finiteOr(progress01, 0), 0, 1) * 100);
        if (els.loadFill) els.loadFill.style.width = `${pct}%`;
        if (els.loadPct) els.loadPct.textContent = `${pct}%`;
        if (els.loadStatus && statusText) els.loadStatus.textContent = String(statusText);
    }

    function hideLoadingScreen() {
        setLoadingProgress(1.0, 'Telemetry Ready');
        if (els.loadOverlay) {
            els.loadOverlay.style.opacity = '0';
            els.loadOverlay.style.pointerEvents = 'none';
            if (hideTimer) clearTimeout(hideTimer);
            hideTimer = setTimeout(() => {
                if (els.loadOverlay) els.loadOverlay.style.display = 'none';
                hideTimer = null;
            }, 420);
            if (hideTimer && typeof hideTimer.unref === 'function') hideTimer.unref();
        }
        // Also hide legacy #loading-screen if present in DOM
        if (doc && typeof doc.getElementById === 'function') {
            const legacy = doc.getElementById('loading-screen');
            if (legacy && legacy !== els.loadOverlay) {
                legacy.style.opacity = '0';
                legacy.style.display = 'none';
            }
        }
    }

    function showBanner(text, colorHex = '#dc2626', durationSec = 2.5) {
        if (!els.banner || !text) return;
        const countdownVisible = els.countdownHud && els.countdownHud.style.display === 'flex';
        els.banner.style.top = countdownVisible ? '212px' : '96px';
        els.banner.textContent = String(text);
        els.banner.style.borderLeftColor = colorHex || '#dc2626';
        els.banner.style.display = 'block';
        bannerTimer = Math.max(0.25, finiteOr(durationSec, 2.5));
    }

    function setPlayerModeUI(mode) {
        playerMode = mode === 'walking' ? 'walking' : 'driving';
        const isWalking = playerMode === 'walking';

        if (els.tacho) {
            els.tacho.style.display = isWalking ? 'none' : 'flex';
        }
        if (els.walkPrompt) {
            els.walkPrompt.style.display = isWalking ? 'flex' : 'none';
        }
        if (els.btnWalk) {
            els.btnWalk.textContent = isWalking ? '[F] ENTER CAR' : '[F] EXIT CAR';
            els.btnWalk.classList.toggle('mode-active', !isWalking);
        }
        if (els.btnCam) {
            els.btnCam.style.display = isWalking ? 'none' : 'inline-flex';
        }
    }

    function updateRaceStandings(rows) {
        lastStandingRows = Array.isArray(rows) ? rows : [];
        if (!els.standingsList || !doc) return;

        const busState = bus.getState ? bus.getState() : {};
        const phase = String(busState.racePhase || '').toLowerCase();
        const showTable = lastStandingRows.length > 0 && phase !== 'free_roam';

        if (!showTable) {
            els.standingsList.style.display = 'none';
            return;
        }

        els.standingsList.style.display = 'flex';

        while (els.standingsList.firstChild) {
            els.standingsList.removeChild(els.standingsList.firstChild);
        }

        const count = Math.min(5, lastStandingRows.length);
        for (let i = 0; i < count; i++) {
            const r = lastStandingRows[i];
            const rowEl = el('div', {
                className: `apex-standing-row${r.isPlayer ? ' is-player' : ''}`
            });
            rowEl.appendChild(el('span', {}, `P${finiteOr(r.position, i + 1)}`));
            rowEl.appendChild(el('span', {
                className: 'apex-standing-pip',
                style: `background:${r.colorHex || '#94a3b8'}`
            }));
            rowEl.appendChild(el('span', { className: 'apex-standing-name' }, `${r.name || 'Driver'} #${finiteOr(r.number, 0)}`));
            rowEl.appendChild(el('span', { className: 'apex-standing-gap' }, formatGap(r)));
            els.standingsList.appendChild(rowEl);
        }

        const pRow = lastStandingRows.find((r) => r.isPlayer);
        if (pRow) {
            if (els.posMain) els.posMain.textContent = `P${finiteOr(pRow.position, 5)}`;
            if (els.posTotal) els.posTotal.textContent = `/${lastStandingRows.length}`;
            if (els.gapVal) els.gapVal.textContent = formatGap(pRow);
        }
    }

    function drawMinimap(simState, racers) {
        if (!els.minimapCanvas) return;
        const ctx = typeof els.minimapCanvas.getContext === 'function'
            ? els.minimapCanvas.getContext('2d')
            : null;
        if (!ctx) return;

        ctx.clearRect(0, 0, bounds.size, bounds.size);

        if (minimapBgCanvas && typeof ctx.drawImage === 'function') {
            ctx.drawImage(minimapBgCanvas, 0, 0);
        } else {
            ctx.beginPath();
            for (let i = 0; i < TRACK_SAMPLES.length; i += 8) {
                const p = TRACK_SAMPLES[i].position;
                const mx = p.x * bounds.scale + bounds.offsetX;
                const my = p.z * bounds.scale + bounds.offsetY;
                if (i === 0) ctx.moveTo(mx, my);
                else ctx.lineTo(mx, my);
            }
            ctx.closePath();
            ctx.strokeStyle = 'rgba(241, 245, 249, 0.72)';
            ctx.lineWidth = 4;
            ctx.stroke();
        }

        // Draw AI rival blips
        if (Array.isArray(racers)) {
            for (let i = 0; i < racers.length; i++) {
                const r = racers[i];
                if (!r) continue;
                const rx = finiteOr(r.x ?? r.root?.position?.x, 0) * bounds.scale + bounds.offsetX;
                const rz = finiteOr(r.z ?? r.root?.position?.z, 0) * bounds.scale + bounds.offsetY;
                ctx.beginPath();
                ctx.arc(rx, rz, 4.0, 0, Math.PI * 2);
                ctx.fillStyle = r.colorHex || '#38bdf8';
                ctx.fill();
                ctx.lineWidth = 1.2;
                ctx.strokeStyle = '#ffffff';
                ctx.stroke();
            }
        }

        // Draw Player directional arrow triangle
        const px = finiteOr(simState?.playerX, CIRCUIT_CONSTANTS.PLAYER_SPAWN.x) * bounds.scale + bounds.offsetX;
        const pz = finiteOr(simState?.playerZ, CIRCUIT_CONSTANTS.PLAYER_SPAWN.z) * bounds.scale + bounds.offsetY;
        const pYaw = finiteOr(simState?.playerYaw, 0);
        // Forward in world is (-sin(yaw), -cos(yaw)); on canvas X is +X, Y is +Z
        const fx = -Math.sin(pYaw);
        const fz = -Math.cos(pYaw);
        const rxVec = -fz;
        const rzVec = fx;

        ctx.beginPath();
        ctx.moveTo(px + fx * 6.5, pz + fz * 6.5);
        ctx.lineTo(px - fx * 4.5 + rxVec * 4.2, pz - fz * 4.5 + rzVec * 4.2);
        ctx.lineTo(px - fx * 4.5 - rxVec * 4.2, pz - fz * 4.5 - rzVec * 4.2);
        ctx.closePath();
        ctx.fillStyle = '#dc2626';
        ctx.fill();
        ctx.lineWidth = 1.3;
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();
    }

    function syncDockActiveStates(state) {
        if (!state) return;
        const dm = state.driveMode || 'sport';
        if (els.driveModeBtns) {
            for (const [k, btn] of Object.entries(els.driveModeBtns)) {
                btn.classList.toggle('active', k === dm);
            }
        }
        const wt = state.weather || 'day';
        if (els.weatherBtns) {
            for (const [k, btn] of Object.entries(els.weatherBtns)) {
                btn.classList.toggle('active', k === wt);
            }
        }
        const col = state.carColor || 'rosso';
        if (els.swatchBtns) {
            for (const [k, btn] of Object.entries(els.swatchBtns)) {
                btn.classList.toggle('active', k === col);
            }
        }
        if (els.btnCam) {
            const cLabel = CAMERA_LABELS[state.cameraMode] || String(state.cameraMode || 'chase').toUpperCase();
            els.btnCam.textContent = `[C] ${cLabel}`;
        }
        if (els.btnHood) {
            const hoodOpen = Boolean(state.hoodOpen);
            els.btnHood.textContent = hoodOpen ? '[H] CLOSE BAY' : '[H] BAY';
            els.btnHood.classList.toggle('secondary-on', hoodOpen);
        }
        if (els.btnAudio) {
            const muted = Boolean(state.audioMuted);
            els.btnAudio.textContent = muted ? 'AUDIO: OFF' : 'AUDIO: ON';
            els.btnAudio.classList.toggle('secondary-on', !muted);
        }
        if (els.btnRace) {
            const p = String(state.racePhase || '').toLowerCase();
            const active = p === 'countdown' || p === 'racing';
            els.btnRace.textContent = active ? 'FREE ROAM' : 'START 3-LAP RACE';
        }
    }

    /**
     * Per-frame telemetry update matching `HudControllerContract`.
     *
     * @param {import('./contracts.js').VehiclePhysicsState} physicsState
     * @param {Object} [simState={}]
     * @param {Array} [racers=[]]
     */
    function update(physicsState, simState = {}, racers = []) {
        if (destroyed) return;

        const busState = bus.getState ? bus.getState() : {};
        const mergedState = { ...busState, ...(simState || {}) };
        const dt = clamp(finiteOr(mergedState.dt, 0.016), 0.0, 0.1);

        // Banner auto-fade timer
        if (bannerTimer > 0 && els.banner) {
            bannerTimer -= dt;
            if (bannerTimer <= 0) {
                bannerTimer = 0;
                els.banner.style.display = 'none';
            }
        }

        if (mergedState.playerMode && mergedState.playerMode !== playerMode) {
            setPlayerModeUI(mergedState.playerMode);
        }

        // Walk prompt proximity hint
        if (playerMode === 'walking' && els.walkEnter) {
            const inRange = Boolean(mergedState.canEnterCar);
            els.walkEnter.classList.toggle('in-range', inRange);
            els.walkEnter.textContent = inRange ? '[F] Enter Car (READY)' : '[F] Enter Car (when in range)';
        }

        // Top-Center Live FPS & Active GPU Meter (throttled ~5 Hz for readability & zero DOM churn)
        fpsUiTimer += dt;
        if (fpsUiTimer >= 0.20) {
            fpsUiTimer = 0.0;
            const liveFps = clamp(
                finiteOr(mergedState.fps, dt > 0.0005 ? 1.0 / dt : 60.0),
                0,
                240
            );
            const liveMs = clamp(
                finiteOr(mergedState.frameMs, dt * 1000.0),
                0.1,
                999.9
            );
            const roundedFps = Math.round(liveFps);
            setCachedText(els.fpsVal, 'fpsTxt', `${roundedFps} FPS`);
            setCachedText(els.frameMsVal, 'msTxt', `${liveMs.toFixed(1)} ms`);
            if (els.fpsVal) {
                const fpsCls = roundedFps < 30 ? 'apex-fps-val low' : (roundedFps < 50 ? 'apex-fps-val warn' : 'apex-fps-val');
                if (els.fpsVal.className !== fpsCls) els.fpsVal.className = fpsCls;
            }
            if (typeof mergedState.gpuLabel === 'string' && mergedState.gpuLabel !== cachedGpuRaw) {
                cachedGpuRaw = mergedState.gpuLabel;
                const badge = formatGpuBadge(cachedGpuRaw);
                setCachedText(els.gpuBadge, 'gpuTxt', badge.text);
                if (els.gpuBadge) {
                    const gCls = badge.isDiscrete
                        ? 'apex-gpu-badge dgpu'
                        : (badge.isIntegrated ? 'apex-gpu-badge igpu' : 'apex-gpu-badge');
                    if (els.gpuBadge.className !== gCls) els.gpuBadge.className = gCls;
                    els.gpuBadge.title = badge.tip;
                }
            }
            if (els.qualityBtn) {
                const gMode = mergedState.graphicsMode || 'auto';
                const gTier = mergedState.graphicsTier || 'high';
                const tierLabels = { low: 'LOW', medium: 'MED', high: 'HIGH', ultra: 'ULTRA' };
                const tLbl = tierLabels[gTier] || String(gTier).toUpperCase();
                const qText = gMode === 'auto' ? `AUTO • ${tLbl}` : tLbl;
                setCachedText(els.qualityBtn, 'qBtnTxt', qText);
            }
        }

        // Motorsport Speedometer Dial, Telemetry Bars & Engine Vitals
        const p = physicsState || {};
        const speedKmh = Math.round(clamp(Math.abs(finiteOr(p.speedKmh, 0)), 0, 450));
        const rpm = Math.round(clamp(finiteOr(p.rpm, VEHICLE_SPECS.idleRpm), 0, 9200));
        const thr = clamp(finiteOr(p.throttle, 0), 0, 1);
        const brk = clamp(finiteOr(p.brake, 0), 0, 1);

        const targetBoostBar = 1.85 * thr * clamp((rpm - 2100) / 5600, 0, 1);
        boostBarSmooth += (targetBoostBar - boostBarSmooth) * (1.0 - Math.exp(-10.0 * dt));
        const boostBar = clamp(boostBarSmooth, 0, 1.85);
        const boostPct = clamp(boostBar / 1.85, 0, 1);

        const loadHeat = thr * clamp(rpm / 8500, 0, 1);
        const targetOil = 86.0 + loadHeat * 26.0 + clamp(speedKmh / 330, 0, 1) * 4.0;
        const targetCoolant = 82.0 + loadHeat * 14.0 + clamp(speedKmh / 330, 0, 1) * 2.0;
        oilTempC += (targetOil - oilTempC) * (1.0 - Math.exp(-0.22 * dt));
        coolantTempC += (targetCoolant - coolantTempC) * (1.0 - Math.exp(-0.28 * dt));
        const slipDeg = Math.abs(finiteOr(p.rearSlipAngle, 0)) * (180 / Math.PI);

        let gearLabel = '1';
        if (p.gear === -1 || finiteOr(p.vx, 0) < -0.35) gearLabel = 'R';
        else if (p.gear === 0) gearLabel = 'N';
        else if (typeof p.gear === 'number' && Number.isFinite(p.gear)) gearLabel = String(clamp(Math.round(p.gear), 1, 7));

        const isManual = Boolean(p.manualMode);
        setCachedText(els.speedVal, 'speed', String(speedKmh));
        setCachedText(els.gearVal, 'gear', gearLabel);
        setCachedText(els.dctBadge, 'dct', isManual ? 'M • DCT' : 'A • DCT');
        if (els.btnGearbox) {
            setCachedText(els.btnGearbox, 'gbBtn', isManual ? 'MANUAL' : 'AUTO');
            els.btnGearbox.classList.toggle('active', isManual);
        }
        setCachedText(els.rpmText, 'rpm', `${rpm} RPM`);

        // SVG Analog Dial Sweep & Needle
        const rpmNorm = clamp(rpm / 9000, 0, 1);
        const dashOffset = (DIAL_SWEEP_LEN * (1 - rpmNorm)).toFixed(2);
        const arcColor = rpm >= 7800 ? '#ef4444' : (rpm >= 5600 ? '#f59e0b' : '#10b981');
        setCachedAttr(els.rpmArc, 'arcOff', 'stroke-dashoffset', dashOffset);
        setCachedAttr(els.rpmArc, 'arcCol', 'stroke', arcColor);
        const needleDeg = (-125 + rpmNorm * 250).toFixed(1);
        setCachedAttr(els.rpmNeedle, 'needle', 'transform', `rotate(${needleDeg} ${DIAL_CX} ${DIAL_CY})`);

        // Drive mode badge inside telemetry pod
        const dmKey = mergedState.driveMode || 'sport';
        const dmPreset = DRIVE_MODES[dmKey] || DRIVE_MODES.sport;
        if (els.driveBadge && dmPreset) {
            setCachedText(els.driveBadge, 'dmLbl', dmPreset.label);
            setCachedStyle(els.driveBadge, 'dmCol', 'color', dmPreset.badgeColor);
            setCachedStyle(els.driveBadge, 'dmBdr', 'borderColor', dmPreset.badgeColor);
        }

        const thrPctStr = `${Math.round(thr * 100)}%`;
        const brkPctStr = `${Math.round(brk * 100)}%`;
        const boostPctStr = `${Math.round(boostPct * 100)}%`;
        setCachedStyle(els.thrFill, 'thrW', 'width', thrPctStr);
        setCachedText(els.thrPct, 'thrT', thrPctStr);
        setCachedStyle(els.brkFill, 'brkW', 'width', brkPctStr);
        setCachedText(els.brkPct, 'brkT', brkPctStr);
        setCachedStyle(els.bstFill, 'bstW', 'width', boostPctStr);
        setCachedText(els.boostVal, 'bstT', `${boostBar.toFixed(2)} BAR`);

        setCachedText(els.oilTemp, 'oil', `${Math.round(oilTempC)}°C`);
        setCachedText(els.coolantTemp, 'h2o', `${Math.round(coolantTempC)}°C`);
        setCachedText(els.slipVal, 'slip', `${slipDeg.toFixed(1)}°`);
        if (els.slipVal) els.slipVal.classList.toggle('warn', slipDeg > 8.0);

        if (els.tcTag) els.tcTag.classList.toggle('active', Boolean(p.tcActive));
        if (els.absTag) els.absTag.classList.toggle('active', Boolean(p.absActive));
        if (els.escTag) els.escTag.classList.toggle('active', Boolean(p.escActive || p.driftActive));

        // 15-LED Shift Strip
        if (els.rpmLeds && els.rpmLeds.length === 15) {
            const norm = clamp((rpm - 2800) / (8650 - 2800), 0, 1);
            const lit = Math.round(norm * 15);
            const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
            const isFlash = rpm > 8350 && (Math.floor(nowMs / 65) % 2 === 0);
            for (let i = 0; i < 15; i++) {
                const led = els.rpmLeds[i];
                const nextCls = isFlash
                    ? 'apex-rpm-led flash'
                    : (i < lit ? (i < 6 ? 'apex-rpm-led green' : (i < 11 ? 'apex-rpm-led amber' : 'apex-rpm-led red')) : 'apex-rpm-led');
                if (led.className !== nextCls) led.className = nextCls;
            }
        }

        // SVG G-Force Traction Circle
        const latG = finiteOr(p.latG, 0);
        const lonG = finiteOr(p.lonG, 0);
        const totalG = Math.hypot(latG, lonG);
        const clampedGx = clamp(latG, -1.8, 1.8);
        const clampedGy = clamp(lonG, -1.8, 1.8);
        const dotCx = (29 + (clampedGx / 1.8) * 21).toFixed(2);
        const dotCy = (29 + (clampedGy / 1.8) * 21).toFixed(2);
        setCachedAttr(els.gDot, 'gCx', 'cx', dotCx);
        setCachedAttr(els.gDot, 'gCy', 'cy', dotCy);
        setCachedText(els.gVal, 'gVal', `${totalG.toFixed(1)}G`);

        // Race Telemetry & Countdown
        const lapNum = clamp(Math.round(finiteOr(mergedState.currentLap, 1)), 1, CIRCUIT_CONSTANTS.TOTAL_LAPS);
        const totalLaps = finiteOr(mergedState.totalLaps, CIRCUIT_CONSTANTS.TOTAL_LAPS);
        const sectorNum = clamp(Math.round(finiteOr(mergedState.currentSector, 1)), 1, 3);
        const racePhaseLower = String(mergedState.racePhase || 'idle').toLowerCase();
        const phaseLabel = racePhaseLower === 'racing'
            ? 'RACE'
            : (racePhaseLower === 'countdown' ? 'GRID' : (racePhaseLower === 'finished' ? 'FINISH' : 'FREE ROAM'));

        if (els.lapVal) els.lapVal.textContent = `LAP ${lapNum}/${totalLaps}`;
        if (els.sectorTag) els.sectorTag.textContent = `${phaseLabel} • S${sectorNum}`;
        if (els.curLap) els.curLap.textContent = formatLapTime(finiteOr(mergedState.lapTimeMs, 0));
        if (els.bestLap) els.bestLap.textContent = formatLapTime(mergedState.bestLapMs);
        if (els.lastLap) els.lastLap.textContent = formatLapTime(mergedState.lastLapMs);
        if (els.posMain && mergedState.positionRank) {
            els.posMain.textContent = `P${finiteOr(mergedState.positionRank, 5)}`;
        }
        if (els.posTotal && mergedState.totalRacers) {
            els.posTotal.textContent = `/${finiteOr(mergedState.totalRacers, 5)}`;
        }

        // Countdown Light HUD
        if (els.countdownHud && els.countdownPods) {
            if (racePhaseLower === 'countdown') {
                els.countdownHud.style.display = 'flex';
                const redCount = typeof mergedState.redCount === 'number'
                    ? clamp(Math.round(mergedState.redCount), 0, 5)
                    : clamp(6 - finiteOr(mergedState.countdownValue, 5), 0, 5);
                for (let i = 0; i < 5; i++) {
                    els.countdownPods[i].classList.toggle('on', i < redCount);
                }
                if (els.countdownLbl) {
                    els.countdownLbl.textContent = redCount >= 5 ? 'STAND BY FOR LIGHTS OUT' : `LIGHTS ${redCount}/5`;
                }
            } else {
                els.countdownHud.style.display = 'none';
            }
        }

        // Surface & Pit warning
        const surfType = (p.surface && p.surface.surfaceType) ? String(p.surface.surfaceType).toUpperCase() : 'ASPHALT';
        if (els.surfaceBadge) els.surfaceBadge.textContent = surfType === 'PIT' ? 'PIT LANE' : surfType;
        if (els.pitWarn) {
            els.pitWarn.style.display = Boolean(p.pitSpeedWarning) ? 'inline' : 'none';
        }

        // Update Standings table if rows supplied via simState or updated already
        if (Array.isArray(mergedState.standings)) {
            updateRaceStandings(mergedState.standings);
        }

        syncDockActiveStates(mergedState);
        drawMinimap(mergedState, racers);
    }

    // ------------------------------------------------------------------------
    // MOUNT & SIMBUS SUBSCRIPTIONS
    // ------------------------------------------------------------------------
    mountDom();

    const unsubs = [];
    if (bus && typeof bus.on === 'function') {
        unsubs.push(bus.on(SIM_EVENTS.PLAYER_MODE_CHANGED, (payload) => {
            if (payload && payload.mode) setPlayerModeUI(payload.mode);
        }));
        unsubs.push(bus.on(SIM_EVENTS.STATE_CHANGED, (st) => {
            syncDockActiveStates(st);
        }));
        unsubs.push(bus.on(SIM_EVENTS.RACE_COUNTDOWN, (payload) => {
            if (!payload) return;
            if (!payload.lightsOut && els.countdownHud && els.countdownPods) {
                els.countdownHud.style.display = 'flex';
                const rc = clamp(Math.round(finiteOr(payload.redCount, 0)), 0, 5);
                for (let i = 0; i < 5; i++) els.countdownPods[i].classList.toggle('on', i < rc);
            }
        }));
        unsubs.push(bus.on(SIM_EVENTS.RACE_START, () => {
            if (els.countdownHud) els.countdownHud.style.display = 'none';
            showBanner('LIGHTS OUT — GO!', '#10b981', 2.2);
        }));
        unsubs.push(bus.on(SIM_EVENTS.LAP_CROSSED, (payload) => {
            if (!payload) return;
            const isBest = payload.bestLapMs && payload.lapTimeMs && payload.lapTimeMs <= payload.bestLapMs;
            showBanner(
                `LAP ${payload.lap} • ${formatLapTime(payload.lapTimeMs)}${isBest ? ' (BEST)' : ''}`,
                isBest ? '#10b981' : '#dc2626',
                2.8
            );
        }));
        unsubs.push(bus.on(SIM_EVENTS.RACE_FINISHED, (payload) => {
            if (payload && Array.isArray(payload.standings)) {
                updateRaceStandings(payload.standings);
                const pRow = payload.standings.find((r) => r.isPlayer);
                const pos = pRow ? pRow.position : 1;
                showBanner(`CHECKERED FLAG — FINISHED P${pos}!`, pos === 1 ? '#f59e0b' : '#10b981', 4.5);
            } else {
                showBanner('CHECKERED FLAG — RACE COMPLETE!', '#f59e0b', 4.0);
            }
        }));
    }

    function destroy() {
        destroyed = true;
        if (hideTimer) {
            clearTimeout(hideTimer);
            hideTimer = null;
        }
        for (const u of unsubs) {
            if (typeof u === 'function') u();
        }
        if (els.root && els.root.parentNode) els.root.parentNode.removeChild(els.root);
        if (els.loadOverlay && els.loadOverlay.parentNode) els.loadOverlay.parentNode.removeChild(els.loadOverlay);
    }

    return {
        update,
        setPlayerModeUI,
        setLoadingProgress,
        hideLoadingScreen,
        showBanner,
        updateRaceStandings,
        destroy
    };
}
