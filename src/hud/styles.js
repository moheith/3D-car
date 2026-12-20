/**
 * @file src/hud/styles.js
 * @description Extracted motorsport HUD stylesheet (JS module so headless Node imports remain safe).
 */

export const HUD_CSS = `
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

/* Granular Motorsport Graphics, CPU & GPU Settings Modal */
#apex-settings-backdrop {
    position: fixed;
    inset: 0;
    z-index: 340;
    display: none;
    align-items: center;
    justify-content: center;
    background: rgba(6, 8, 13, 0.72);
    backdrop-filter: blur(4px);
    pointer-events: auto;
    padding: 16px;
}

#apex-settings-modal {
    width: min(760px, 100%);
    max-height: calc(100vh - 32px);
    overflow-y: auto;
    background: rgba(13, 16, 22, 0.97);
    border: 1px solid rgba(255, 255, 255, 0.16);
    border-radius: 8px;
    box-shadow: 0 24px 64px rgba(0, 0, 0, 0.78);
    padding: 14px 16px;
    display: flex;
    flex-direction: column;
    gap: 11px;
    color: var(--apex-text);
    font-family: var(--apex-font-sans);
}

.apex-set-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    border-bottom: 1px solid var(--apex-border);
    padding-bottom: 9px;
}

.apex-set-title-wrap {
    display: flex;
    align-items: center;
    gap: 10px;
}

.apex-set-title {
    font-family: var(--apex-font-mono);
    font-size: 13px;
    font-weight: 800;
    letter-spacing: 1px;
    color: var(--apex-text);
}

.apex-set-badge {
    font-family: var(--apex-font-mono);
    font-size: 10px;
    font-weight: 700;
    padding: 2px 7px;
    border-radius: 3px;
    background: rgba(56, 189, 248, 0.14);
    border: 1px solid rgba(56, 189, 248, 0.42);
    color: #7dd3fc;
}

.apex-set-presets {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
    padding: 7px 9px;
    background: rgba(255, 255, 255, 0.03);
    border: 1px solid var(--apex-border);
    border-radius: 6px;
}

.apex-set-preset-lbl {
    font-family: var(--apex-font-mono);
    font-size: 10px;
    font-weight: 700;
    color: var(--apex-muted);
    letter-spacing: 0.8px;
    margin-right: 4px;
}

.apex-set-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 12px;
}

@media (max-width: 720px) {
    .apex-set-grid { grid-template-columns: 1fr; }
}

.apex-set-col {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 10px 11px;
    background: rgba(255, 255, 255, 0.025);
    border: 1px solid var(--apex-border);
    border-radius: 6px;
}

.apex-set-col-title {
    font-family: var(--apex-font-mono);
    font-size: 10px;
    font-weight: 800;
    letter-spacing: 1px;
    color: var(--apex-red);
    border-bottom: 1px solid rgba(255, 255, 255, 0.08);
    padding-bottom: 5px;
}

.apex-set-row {
    display: flex;
    flex-direction: column;
    gap: 4px;
}

.apex-set-row-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    font-size: 11px;
    color: #cbd5e1;
    font-weight: 600;
}

.apex-set-val {
    font-family: var(--apex-font-mono);
    font-size: 10px;
    font-weight: 700;
    color: #7dd3fc;
}

.apex-set-val.eco {
    color: #34d399;
}

.apex-seg-group {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
}

.apex-seg-btn {
    flex: 1 1 auto;
    min-width: 42px;
    background: rgba(255, 255, 255, 0.04);
    color: var(--apex-muted);
    border: 1px solid rgba(255, 255, 255, 0.11);
    border-radius: 4px;
    padding: 4px 7px;
    font-family: var(--apex-font-mono);
    font-size: 10px;
    font-weight: 700;
    cursor: pointer;
    text-align: center;
    transition: background 110ms ease, color 110ms ease, border-color 110ms ease;
}

.apex-seg-btn:hover {
    color: var(--apex-text);
    background: rgba(255, 255, 255, 0.09);
}

.apex-seg-btn.active {
    background: rgba(220, 38, 38, 0.24);
    border-color: rgba(220, 38, 38, 0.85);
    color: #ffffff;
}

.apex-seg-btn.active-sky {
    background: rgba(56, 189, 248, 0.22);
    border-color: rgba(56, 189, 248, 0.80);
    color: #e0f2fe;
}

.apex-seg-btn.active-emerald {
    background: rgba(16, 185, 129, 0.22);
    border-color: rgba(16, 185, 129, 0.80);
    color: #d1fae5;
}

.apex-seg-btn.active-gold {
    background: linear-gradient(135deg, rgba(245, 158, 11, 0.30), rgba(220, 38, 38, 0.26));
    border-color: rgba(251, 191, 36, 0.92);
    color: #fef3c7;
    box-shadow: 0 0 12px rgba(245, 158, 11, 0.22);
}

.apex-set-val.gold {
    color: #fbbf24;
}

.apex-seg-btn:disabled {
    opacity: 0.35;
    cursor: not-allowed;
}

.apex-slider-row {
    display: flex;
    align-items: center;
    gap: 8px;
}

.apex-slider {
    flex: 1;
    accent-color: var(--apex-red);
    cursor: pointer;
    height: 4px;
}

.apex-gpu-box {
    margin-top: 2px;
    padding: 8px 9px;
    background: rgba(15, 23, 42, 0.65);
    border: 1px solid rgba(56, 189, 248, 0.28);
    border-radius: 5px;
    display: flex;
    flex-direction: column;
    gap: 6px;
}

.apex-gpu-apply-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
}

.apex-gpu-note {
    font-size: 9.5px;
    line-height: 1.35;
    color: var(--apex-muted);
}

.apex-btn-apply-gpu {
    background: rgba(245, 158, 11, 0.20);
    border: 1px solid rgba(245, 158, 11, 0.72);
    color: #fde68a;
    border-radius: 4px;
    padding: 4px 9px;
    font-family: var(--apex-font-mono);
    font-size: 10px;
    font-weight: 800;
    cursor: pointer;
    white-space: nowrap;
}

.apex-btn-apply-gpu:hover {
    background: rgba(245, 158, 11, 0.34);
}

.apex-btn-apply-gpu.pending {
    background: rgba(220, 38, 38, 0.85);
    border-color: #ef4444;
    color: #ffffff;
}

.apex-set-foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 8px;
    border-top: 1px solid var(--apex-border);
    padding-top: 9px;
}

.apex-hw-strip {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
    font-family: var(--apex-font-mono);
    font-size: 10px;
    color: var(--apex-muted);
    font-variant-numeric: tabular-nums;
}

.apex-hw-chip {
    background: rgba(255, 255, 255, 0.04);
    border: 1px solid rgba(255, 255, 255, 0.09);
    border-radius: 3px;
    padding: 2px 6px;
    color: #cbd5e1;
}

.apex-set-actions {
    display: flex;
    align-items: center;
    gap: 6px;
}
`;

