/**
 * @file src/cockpit/cluster-shader.js
 * @description Zero-Upload, 100% GPU-Rendered Ferrari Triple-TFT Cockpit Instrument Cluster.
 *
 * Eliminates the WebGL2 Canvas2D `texImage2D` CPU-GPU sync stall (`84-97 ms` p95 spikes in GOD
 * 1st-person driving) by uploading two immutable textures ONCE at startup:
 *   1. Static 1024x512 carbon backdrop, tachometer dial, 46 ticks, digits 0..9, and static labels.
 *   2. Static 512x256 high-DPI Segoe UI glyph & status-word coverage atlas.
 *
 * Every frame updates only lightweight float/vec4 uniforms (`0` bytes uploaded to VRAM),
 * rendering the anti-aliased rotating crimson needle, glowing RPM sweep arc, progress bars,
 * assist pills, tire thermals, and tabular telemetry digits at full native refresh rate (60-120 Hz).
 */

import * as THREE from '../../lib/three.module.min.js';
import { CIRCUIT_CONSTANTS, VEHICLE_SPECS } from '../core/constants.js';
import { clamp } from '../core/math.js';

const CLUSTER_W = 1024;
const CLUSTER_H = 512;

function drawRoundedRect(ctx, x, y, w, h, r) {
    const rad = Math.min(r, w * 0.5, h * 0.5);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.lineTo(x + w - rad, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
    ctx.lineTo(x + w, y + h - rad);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
    ctx.lineTo(x + rad, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
    ctx.lineTo(x, y + rad);
    ctx.quadraticCurveTo(x, y, x + rad, y);
    ctx.closePath();
}

function buildStaticClusterTexture() {
    if (typeof document === 'undefined') return null;
    const cvs = document.createElement('canvas');
    cvs.width = CLUSTER_W;
    cvs.height = CLUSTER_H;
    const ctx = cvs.getContext ? cvs.getContext('2d') : null;
    if (!ctx || typeof ctx.save !== 'function' || typeof ctx.arc !== 'function') return null;

    // 1. Deep Carbon Backdrop
    const bgGrad = ctx.createLinearGradient(0, 0, 0, CLUSTER_H);
    bgGrad.addColorStop(0.0, '#070a10');
    bgGrad.addColorStop(0.5, '#040609');
    bgGrad.addColorStop(1.0, '#090d14');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, CLUSTER_W, CLUSTER_H);

    // Outer metallic hairline panel cards (Left & Right TFTs)
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.24)';
    ctx.lineWidth = 2;
    drawRoundedRect(ctx, 18, 22, 294, CLUSTER_H - 44, 16);
    ctx.fillStyle = 'rgba(15, 23, 42, 0.56)';
    ctx.fill();
    ctx.stroke();

    drawRoundedRect(ctx, 712, 22, 294, CLUSTER_H - 44, 16);
    ctx.fillStyle = 'rgba(15, 23, 42, 0.56)';
    ctx.fill();
    ctx.stroke();

    // 2. Center Analog+Digital Ferrari Tachometer Face (perspective aspect-compensated true circle)
    const cx = 512;
    const cy = 260;
    const dialR = 204;
    const dialScaleX = 0.748;
    const startAng = Math.PI * 0.75;
    const sweepAng = Math.PI * 1.50;
    const maxRpm = 9000;

    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(dialScaleX, 1.0);

    const dialGrad = ctx.createRadialGradient(0, -20, 40, 0, 0, dialR);
    dialGrad.addColorStop(0.0, '#141108');
    dialGrad.addColorStop(0.76, '#080a0f');
    dialGrad.addColorStop(1.0, '#1e293b');
    ctx.fillStyle = dialGrad;
    ctx.beginPath();
    ctx.arc(0, 0, dialR, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = '#facc15';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.arc(0, 0, dialR - 3, 0, Math.PI * 2);
    ctx.stroke();

    // Redline arc (7.8k..9.0k)
    ctx.strokeStyle = '#dc2626';
    ctx.lineWidth = 12;
    ctx.beginPath();
    ctx.arc(0, 0, dialR - 12, startAng + sweepAng * (7800 / maxRpm), startAng + sweepAng);
    ctx.stroke();

    // 46 tick marks & digits 0..9
    for (let t = 0; t <= 45; t++) {
        const frac = t / 45;
        const ang = startAng + sweepAng * frac;
        const isMajor = (t % 5 === 0);
        const rOut = dialR - 14;
        const rIn = isMajor ? (dialR - 36) : (dialR - 25);
        ctx.strokeStyle = frac >= (7800 / maxRpm) ? '#ef4444' : (isMajor ? '#f8fafc' : '#94a3b8');
        ctx.lineWidth = isMajor ? 4 : 2;
        ctx.beginPath();
        ctx.moveTo(Math.cos(ang) * rIn, Math.sin(ang) * rIn);
        ctx.lineTo(Math.cos(ang) * rOut, Math.sin(ang) * rOut);
        ctx.stroke();

        if (isMajor) {
            const digit = t / 5;
            const rText = dialR - 58;
            ctx.save();
            ctx.translate(Math.cos(ang) * rText, Math.sin(ang) * rText);
            ctx.scale(1.0 / dialScaleX, 1.0);
            ctx.fillStyle = digit >= 8 ? '#ef4444' : '#f8fafc';
            ctx.font = 'bold 26px "Segoe UI", Arial, sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(String(digit), 0, 0);
            ctx.restore();
        }
    }
    ctx.restore();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#94a3b8';
    ctx.font = '600 13px "Segoe UI", Arial, sans-serif';
    ctx.fillText('x1000 RPM', cx, cy - 68);

    ctx.textAlign = 'right';
    ctx.font = '700 13px "Segoe UI", Arial, sans-serif';
    ctx.fillText('KM/H  •', cx + 4, cy + 106);

    // 3. Static Left TFT Labels & Wells
    // Manettino static pill base + label (border & mode word drawn dynamically on GPU)
    drawRoundedRect(ctx, 36, 42, 258, 44, 10);
    ctx.fillStyle = 'rgba(2, 6, 23, 0.85)';
    ctx.fill();

    ctx.textAlign = 'right';
    ctx.fillStyle = '#cbd5e1';
    ctx.font = '700 15px "Segoe UI", Arial, sans-serif';
    ctx.fillText('MANETTINO', 278, 65);

    ctx.textAlign = 'left';
    ctx.fillStyle = '#94a3b8';
    ctx.font = '700 16px "Segoe UI", Arial, sans-serif';
    ctx.fillText('TURBO BOOST', 38, 118);
    ctx.textAlign = 'right';
    ctx.fillStyle = '#38bdf8';
    ctx.font = '800 22px "Segoe UI", Arial, sans-serif';
    ctx.fillText('BAR', 292, 118);
    drawRoundedRect(ctx, 38, 136, 254, 16, 6);
    ctx.fillStyle = '#0f172a';
    ctx.fill();

    ctx.textAlign = 'left';
    ctx.fillStyle = '#94a3b8';
    ctx.font = '700 16px "Segoe UI", Arial, sans-serif';
    ctx.fillText('OIL TEMP', 38, 184);
    ctx.textAlign = 'right';
    ctx.fillStyle = '#f8fafc';
    ctx.font = '800 21px "Segoe UI", Arial, sans-serif';
    ctx.fillText('°C', 292, 184);
    drawRoundedRect(ctx, 38, 202, 254, 12, 5);
    ctx.fillStyle = '#0f172a';
    ctx.fill();

    ctx.textAlign = 'left';
    ctx.fillStyle = '#94a3b8';
    ctx.font = '700 16px "Segoe UI", Arial, sans-serif';
    ctx.fillText('H2O TEMP', 38, 244);
    ctx.textAlign = 'right';
    ctx.fillStyle = '#f8fafc';
    ctx.font = '800 21px "Segoe UI", Arial, sans-serif';
    ctx.fillText('°C', 292, 244);
    drawRoundedRect(ctx, 38, 262, 254, 12, 5);
    ctx.fillStyle = '#0f172a';
    ctx.fill();

    ctx.textAlign = 'left';
    ctx.fillStyle = '#22c55e';
    ctx.font = '700 15px "Segoe UI", Arial, sans-serif';
    ctx.fillText('THR', 38, 308);
    ctx.fillText('%', 114, 308);

    ctx.fillStyle = '#ef4444';
    ctx.fillText('BRK', 202, 308);
    ctx.textAlign = 'right';
    ctx.fillText('%', 292, 308);

    drawRoundedRect(ctx, 38, 326, 122, 16, 5);
    ctx.fillStyle = '#0f172a';
    ctx.fill();
    drawRoundedRect(ctx, 170, 326, 122, 16, 5);
    ctx.fillStyle = '#0f172a';
    ctx.fill();

    // Assist pill titles (borders, tint & live status words drawn dynamically on GPU)
    const assistNames = ['TC', 'ABS', 'ESC'];
    for (let i = 0; i < 3; i++) {
        const bx = 38 + i * 87;
        drawRoundedRect(ctx, bx, 376, 80, 68, 10);
        ctx.fillStyle = 'rgba(2, 6, 23, 0.85)';
        ctx.fill();
        ctx.textAlign = 'center';
        ctx.fillStyle = '#94a3b8';
        ctx.font = '700 15px "Segoe UI", Arial, sans-serif';
        ctx.fillText(assistNames[i], bx + 40, 398);
    }

    // 4. Static Right TFT Header, Tire Cards, Mini Chassis Silhouette & Lap Box
    ctx.textAlign = 'left';
    ctx.fillStyle = '#f8fafc';
    ctx.font = '800 18px "Segoe UI", Arial, sans-serif';
    ctx.fillText('TIRE MON', 732, 56);
    ctx.textAlign = 'right';
    ctx.fillStyle = '#38bdf8';
    ctx.font = '800 18px "Segoe UI", Arial, sans-serif';
    ctx.fillText('14.1 V', 988, 56);

    drawRoundedRect(ctx, 836, 98, 44, 120, 12);
    ctx.fillStyle = 'rgba(148, 163, 184, 0.14)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.42)';
    ctx.lineWidth = 2;
    ctx.stroke();

    const tireStatic = [
        { label: 'FL', x: 734, y: 88 },
        { label: 'FR', x: 894, y: 88 },
        { label: 'RL', x: 734, y: 164 },
        { label: 'RR', x: 894, y: 164 }
    ];
    for (const tb of tireStatic) {
        drawRoundedRect(ctx, tb.x, tb.y, 92, 62, 8);
        ctx.fillStyle = 'rgba(2, 6, 23, 0.88)';
        ctx.fill();
        ctx.textAlign = 'left';
        ctx.fillStyle = '#94a3b8';
        ctx.font = '700 14px "Segoe UI", Arial, sans-serif';
        ctx.fillText(tb.label, tb.x + 8, tb.y + 16);
        ctx.textAlign = 'right';
        ctx.fillStyle = '#e2e8f0';
        ctx.font = '700 14px "Segoe UI", Arial, sans-serif';
        ctx.fillText('PSI', tb.x + 84, tb.y + 44);
    }

    drawRoundedRect(ctx, 732, 254, 254, 198, 12);
    ctx.fillStyle = 'rgba(2, 6, 23, 0.85)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(250, 204, 21, 0.45)';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.fillStyle = '#facc15';
    ctx.font = '800 21px "Segoe UI", Arial, sans-serif';
    ctx.fillText('LAP', 748, 286);
    ctx.fillStyle = '#38bdf8';
    ctx.fillText('SECTOR', 862, 286);

    ctx.fillStyle = '#94a3b8';
    ctx.font = '700 15px "Segoe UI", Arial, sans-serif';
    ctx.fillText('CURRENT LAP', 750, 326);
    ctx.fillText('BEST LAP', 750, 396);

    const tex = new THREE.CanvasTexture(cvs);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    return tex;
}

/**
 * Builds an immutable 512x256 coverage atlas uploaded ONCE at startup:
 * - Row 0 (y=0..64,   16 cells @ 32x64): '0'..'9', '.', ':', '/', '-', 'R', 'N'
 * - Row 1 (y=64..128,  4 cells @ 128x64): 'STRADA', 'SPORT', 'CORSA', 'DRIFT'
 * - Row 2 (y=128..192, 4 cells @ 128x64): 'ON', 'SPORT', 'RACE', 'OFF'
 * - Row 3 (y=192..256, 4 cells @ 128x64): 'SLIP', 'AUTO', 'MAN', '°'
 */
function buildGlyphAtlasTexture() {
    if (typeof document === 'undefined') return null;
    const cvs = document.createElement('canvas');
    cvs.width = 512;
    cvs.height = 256;
    const ctx = cvs.getContext ? cvs.getContext('2d') : null;
    if (!ctx) return null;

    ctx.clearRect(0, 0, 512, 256);
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    // Row 0: crisp tall tabular digits & symbols (aspect-compensated for 2.67:1 physical TFT screen)
    const glyphs = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '.', ':', '/', '-', 'R', 'N'];
    ctx.font = '800 50px "Segoe UI", Arial, sans-serif';
    for (let i = 0; i < glyphs.length; i++) {
        ctx.save();
        ctx.translate(i * 32 + 16, 33);
        ctx.scale(0.84, 1.08);
        ctx.fillText(glyphs[i], 0, 0);
        ctx.restore();
    }

    // Row 1: Manettino drive mode words (indices 0..3)
    const modes = ['STRADA', 'SPORT', 'CORSA', 'DRIFT'];
    ctx.font = '800 30px "Segoe UI", Arial, sans-serif';
    for (let i = 0; i < modes.length; i++) {
        ctx.fillText(modes[i], i * 128 + 64, 96);
    }

    // Row 2: Assist pill states (indices 0..3)
    const assists = ['ON', 'SPORT', 'RACE', 'OFF'];
    ctx.font = '800 28px "Segoe UI", Arial, sans-serif';
    for (let i = 0; i < assists.length; i++) {
        ctx.fillText(assists[i], i * 128 + 64, 160);
    }

    // Row 3: Extra states & degree symbol (indices 0..3)
    const extras = ['SLIP', 'AUTO', 'MAN', '°'];
    ctx.font = '800 28px "Segoe UI", Arial, sans-serif';
    for (let i = 0; i < extras.length; i++) {
        ctx.fillText(extras[i], i * 128 + 64, 224);
    }

    const tex = new THREE.CanvasTexture(cvs);
    tex.colorSpace = THREE.NoColorSpace;
    tex.anisotropy = 4;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    return tex;
}

const CLUSTER_VERTEX_SHADER = /* glsl */`
    varying vec2 vUv;
    void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
`;

const CLUSTER_FRAGMENT_SHADER = /* glsl */`
    uniform sampler2D uStaticMap;
    uniform sampler2D uAtlasMap;

    // uCore: (rpmFrac 0..1, speedKmh 0..999, gear -1..7, manualMode 0|1)
    uniform vec4 uCore;
    // uLeftA: (boostCenti 0..185, oilTemp 0..199, waterTemp 0..199, driveModeIdx 0..3)
    uniform vec4 uLeftA;
    // uLeftB: (throttlePct 0..100, brakePct 0..100, isSliding 0|1, absWarn 0|1)
    uniform vec4 uLeftB;
    // uTires: (flTemp, frTemp, rlTemp, rrTemp) integer degrees C
    uniform vec4 uTires;
    // uRaceMeta: (lapNum, totalLaps, sectorNum, hasBestLap 0|1)
    uniform vec4 uRaceMeta;
    // uLapTime: (curMin, curSec, curCenti, bestMin)
    uniform vec4 uLapTime;
    // uBestTime: (bestSec, bestCenti, emissiveGain, unused)
    uniform vec4 uBestTime;

    varying vec2 vUv;

    const float PI = 3.14159265359;
    const float TWO_PI = 6.28318530718;

    vec3 srgbToLin(vec3 c) {
        return pow(max(c, vec3(0.0)), vec3(2.2));
    }

    // Signed distance to axis-aligned rounded rectangle (top-left x,y, size w,h, radius r)
    float sdRoundRect(vec2 p, vec2 topLeft, vec2 size, float r) {
        vec2 halfS = size * 0.5;
        vec2 q = abs(p - (topLeft + halfS)) - (halfS - vec2(r));
        return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
    }

    // Sample single glyph from Row 0 of atlas (indices 0..15) inside target box
    float sampleGlyph(vec2 p, vec2 topLeft, vec2 size, float glyphIdx) {
        vec2 loc = (p - topLeft) / size;
        if (loc.x < 0.0 || loc.x > 1.0 || loc.y < 0.0 || loc.y > 1.0) return 0.0;
        // Inset slightly horizontally to avoid neighbor bleed across 32px cell borders
        float cellU = (clamp(glyphIdx, 0.0, 15.0) + mix(0.06, 0.94, loc.x)) / 16.0;
        // Canvas row 0 is at top of texture -> OpenGL v in [0.75, 1.0]
        float cellV = mix(0.985, 0.765, loc.y);
        return texture2D(uAtlasMap, vec2(cellU, cellV)).a;
    }

    // Sample word cell from Rows 1..3 of atlas (row 1..3, col 0..3) inside target box
    float sampleWord(vec2 p, vec2 topLeft, vec2 size, float rowIdx, float colIdx) {
        vec2 loc = (p - topLeft) / size;
        if (loc.x < 0.0 || loc.x > 1.0 || loc.y < 0.0 || loc.y > 1.0) return 0.0;
        float u = (clamp(colIdx, 0.0, 3.0) + mix(0.02, 0.98, loc.x)) / 4.0;
        float vTop = 1.0 - rowIdx * 0.25 - 0.012;
        float vBot = 1.0 - (rowIdx + 1.0) * 0.25 + 0.012;
        float v = mix(vTop, vBot, loc.y);
        return texture2D(uAtlasMap, vec2(u, v)).a;
    }

    // Sample integer 0..999 right-aligned or zero-padded inside 3 glyph slots
    float sampleInt3(vec2 p, vec2 topLeft, vec2 charSize, float adv, float val, bool padZero) {
        float n = clamp(floor(val + 0.5), 0.0, 999.0);
        float d2 = floor(n / 100.0);
        float d1 = floor(mod(n, 100.0) / 10.0);
        float d0 = floor(mod(n, 10.0));
        float a = 0.0;
        if (padZero || n >= 100.0) {
            a = max(a, sampleGlyph(p, topLeft, charSize, d2));
        }
        if (padZero || n >= 10.0) {
            a = max(a, sampleGlyph(p, topLeft + vec2(adv, 0.0), charSize, d1));
        }
        a = max(a, sampleGlyph(p, topLeft + vec2(adv * 2.0, 0.0), charSize, d0));
        return a;
    }

    // Sample 2-digit zero-padded integer 00..99
    float sampleInt2(vec2 p, vec2 topLeft, vec2 charSize, float adv, float val) {
        float n = clamp(floor(val + 0.5), 0.0, 99.0);
        float d1 = floor(n / 10.0);
        float d0 = floor(mod(n, 10.0));
        float a = sampleGlyph(p, topLeft, charSize, d1);
        a = max(a, sampleGlyph(p, topLeft + vec2(adv, 0.0), charSize, d0));
        return a;
    }

    // Sample X.XX fixed-point (val = centi-units 0..999) -> "1.85"
    float sampleFixed1_2(vec2 p, vec2 topLeft, vec2 charSize, float adv, float centiVal) {
        float n = clamp(floor(centiVal + 0.5), 0.0, 999.0);
        float d2 = floor(n / 100.0);
        float d1 = floor(mod(n, 100.0) / 10.0);
        float d0 = floor(mod(n, 10.0));
        float a = sampleGlyph(p, topLeft, charSize, d2);
        a = max(a, sampleGlyph(p, topLeft + vec2(adv * 0.86, 0.0), charSize, 10.0)); // '.'
        a = max(a, sampleGlyph(p, topLeft + vec2(adv * 1.48, 0.0), charSize, d1));
        a = max(a, sampleGlyph(p, topLeft + vec2(adv * 2.48, 0.0), charSize, d0));
        return a;
    }

    // Sample XX.X fixed-point (val = tenths 0..999) -> "31.4"
    float sampleFixed2_1(vec2 p, vec2 topLeft, vec2 charSize, float adv, float tenthsVal) {
        float n = clamp(floor(tenthsVal + 0.5), 0.0, 999.0);
        float d2 = floor(n / 100.0);
        float d1 = floor(mod(n, 100.0) / 10.0);
        float d0 = floor(mod(n, 10.0));
        float a = sampleGlyph(p, topLeft, charSize, d2);
        a = max(a, sampleGlyph(p, topLeft + vec2(adv, 0.0), charSize, d1));
        a = max(a, sampleGlyph(p, topLeft + vec2(adv * 1.84, 0.0), charSize, 10.0)); // '.'
        a = max(a, sampleGlyph(p, topLeft + vec2(adv * 2.46, 0.0), charSize, d0));
        return a;
    }

    // Sample MM:SS.cc or --:--.--
    float sampleLapClock(vec2 p, vec2 topLeft, vec2 charSize, float adv, float mins, float secs, float centi, bool valid) {
        float a = 0.0;
        if (!valid) {
            a = max(a, sampleGlyph(p, topLeft + vec2(adv * 0.0,  0.0), charSize, 13.0));
            a = max(a, sampleGlyph(p, topLeft + vec2(adv * 1.0,  0.0), charSize, 13.0));
            a = max(a, sampleGlyph(p, topLeft + vec2(adv * 1.85, 0.0), charSize, 11.0)); // ':'
            a = max(a, sampleGlyph(p, topLeft + vec2(adv * 2.55, 0.0), charSize, 13.0));
            a = max(a, sampleGlyph(p, topLeft + vec2(adv * 3.55, 0.0), charSize, 13.0));
            a = max(a, sampleGlyph(p, topLeft + vec2(adv * 4.40, 0.0), charSize, 10.0)); // '.'
            a = max(a, sampleGlyph(p, topLeft + vec2(adv * 5.05, 0.0), charSize, 13.0));
            a = max(a, sampleGlyph(p, topLeft + vec2(adv * 6.05, 0.0), charSize, 13.0));
            return a;
        }
        a = max(a, sampleInt2(p, topLeft, charSize, adv, mins));
        a = max(a, sampleGlyph(p, topLeft + vec2(adv * 1.85, 0.0), charSize, 11.0)); // ':'
        a = max(a, sampleInt2(p, topLeft + vec2(adv * 2.55, 0.0), charSize, adv, secs));
        a = max(a, sampleGlyph(p, topLeft + vec2(adv * 4.40, 0.0), charSize, 10.0)); // '.'
        a = max(a, sampleInt2(p, topLeft + vec2(adv * 5.05, 0.0), charSize, adv, centi));
        return a;
    }

    vec3 tireTempColor(float t) {
        if (t >= 94.0) return srgbToLin(vec3(0.937, 0.267, 0.267)); // #ef4444
        if (t >= 72.0) return srgbToLin(vec3(0.133, 0.773, 0.369)); // #22c55e
        return srgbToLin(vec3(0.220, 0.741, 0.973));                // #38bdf8
    }

    void main() {
        // Exact 1024x512 top-left Canvas2D coordinate space
        vec2 p = vec2(vUv.x * 1024.0, (1.0 - vUv.y) * 512.0);
        vec3 col = texture2D(uStaticMap, vUv).rgb;

        vec3 cGold   = srgbToLin(vec3(0.980, 0.800, 0.082)); // #facc15
        vec3 cAmber  = srgbToLin(vec3(0.961, 0.620, 0.043)); // #f59e0b
        vec3 cRed    = srgbToLin(vec3(0.937, 0.267, 0.267)); // #ef4444
        vec3 cGreen  = srgbToLin(vec3(0.133, 0.773, 0.369)); // #22c55e
        vec3 cCyan   = srgbToLin(vec3(0.220, 0.741, 0.973)); // #38bdf8
        vec3 cWhite  = srgbToLin(vec3(0.973, 0.980, 0.988)); // #f8fafc
        vec3 cSoftW  = srgbToLin(vec3(0.886, 0.910, 0.941)); // #e2e8f0
        vec3 cPurple = srgbToLin(vec3(0.659, 0.333, 0.969)); // #a855f7
        vec3 cSlate  = srgbToLin(vec3(0.580, 0.639, 0.722)); // #94a3b8
        vec3 cCrimson = srgbToLin(vec3(1.000, 0.165, 0.122)); // #ff2a1f

        // =====================================================================
        // REGION 1: LEFT TFT PANEL (p.x < 312)
        // =====================================================================
        if (p.x < 312.0) {
            float modeIdx = floor(uLeftA.w + 0.5);
            vec3 modeAccent = (modeIdx < 0.5) ? cGreen : ((modeIdx < 1.5) ? cCyan : ((modeIdx < 2.5) ? cRed : cAmber));

            // 1A. Manettino mode border + crisp word
            if (p.y >= 38.0 && p.y <= 90.0) {
                float dBox = sdRoundRect(p, vec2(36.0, 42.0), vec2(258.0, 44.0), 10.0);
                float borderA = 1.0 - smoothstep(1.2, 2.2, abs(dBox));
                col = mix(col, modeAccent, borderA);
                float wA = sampleWord(p, vec2(40.0, 46.0), vec2(126.0, 38.0), 1.0, modeIdx);
                col = mix(col, modeAccent, wA);
            }

            // 1B. Turbo Boost readout & bar
            if (p.y >= 94.0 && p.y <= 156.0) {
                float bCenti = uLeftA.x;
                float bA = sampleFixed1_2(p, vec2(174.0, 97.0), vec2(20.0, 40.0), 15.0, bCenti);
                col = mix(col, cCyan, bA);
                float bFrac = clamp(bCenti / 185.0, 0.0, 1.0);
                if (bFrac > 0.01) {
                    float barW = max(8.0, 250.0 * bFrac);
                    float dBar = sdRoundRect(p, vec2(40.0, 138.0), vec2(barW, 12.0), 5.0);
                    float fillA = 1.0 - smoothstep(-0.7, 0.7, dBar);
                    col = mix(col, bCenti > 145.0 ? cRed : cCyan, fillA);
                }
            }

            // 1C. Oil Temp readout & bar
            if (p.y >= 160.0 && p.y <= 218.0) {
                float oilT = uLeftA.y;
                float oA = sampleInt3(p, vec2(211.0, 163.0), vec2(19.0, 38.0), 14.5, oilT, false);
                col = mix(col, cWhite, oA);
                float barW = 250.0 * clamp(oilT / 140.0, 0.1, 1.0);
                float dBar = sdRoundRect(p, vec2(40.0, 204.0), vec2(barW, 8.0), 4.0);
                col = mix(col, cAmber, 1.0 - smoothstep(-0.7, 0.7, dBar));
            }

            // 1D. H2O Temp readout & bar
            if (p.y >= 220.0 && p.y <= 278.0) {
                float wT = uLeftA.z;
                float wA = sampleInt3(p, vec2(211.0, 223.0), vec2(19.0, 38.0), 14.5, wT, false);
                col = mix(col, cWhite, wA);
                float barW = 250.0 * clamp(wT / 120.0, 0.1, 1.0);
                float dBar = sdRoundRect(p, vec2(40.0, 264.0), vec2(barW, 8.0), 4.0);
                col = mix(col, cGreen, 1.0 - smoothstep(-0.7, 0.7, dBar));
            }

            // 1E. Throttle & Brake pedal telemetry
            if (p.y >= 290.0 && p.y <= 346.0) {
                float thr = uLeftB.x;
                float brk = uLeftB.y;
                float tA = sampleInt3(p, vec2(74.0, 293.0), vec2(14.0, 29.0), 11.0, thr, false);
                col = mix(col, cGreen, tA);
                float kA = sampleInt3(p, vec2(236.0, 293.0), vec2(14.0, 29.0), 11.0, brk, false);
                col = mix(col, cRed, kA);
                if (thr > 0.5) {
                    float dT = sdRoundRect(p, vec2(40.0, 328.0), vec2(max(6.0, 118.0 * thr * 0.01), 12.0), 4.0);
                    col = mix(col, cGreen, 1.0 - smoothstep(-0.7, 0.7, dT));
                }
                if (brk > 0.5) {
                    float dB = sdRoundRect(p, vec2(172.0, 328.0), vec2(max(6.0, 118.0 * brk * 0.01), 12.0), 4.0);
                    col = mix(col, cRed, 1.0 - smoothstep(-0.7, 0.7, dB));
                }
            }

            // 1F. TC / ABS / ESC Assist Pills
            if (p.y >= 372.0 && p.y <= 448.0) {
                bool sliding = uLeftB.z > 0.5;
                bool absWarn = uLeftB.w > 0.5;
                vec3 cGreenText = srgbToLin(vec3(0.290, 0.871, 0.502));
                vec3 cRedText   = srgbToLin(vec3(0.973, 0.443, 0.443));
                vec3 cAmberText = srgbToLin(vec3(0.984, 0.749, 0.141));

                for (int bi = 0; bi < 3; bi++) {
                    float bx = 38.0 + float(bi) * 87.0;
                    if (p.x < bx - 3.0 || p.x > bx + 83.0) continue;
                    float rowW = 2.0;
                    float colW = 0.0;
                    bool warn = false;
                    bool isOn = true;
                    if (bi == 0) {
                        // TC: STRADA=ON(0), SPORT=SPORT(1), CORSA=RACE(2), DRIFT=OFF(3); sliding=SLIP(row3,col0)
                        if (sliding) { rowW = 3.0; colW = 0.0; warn = true; isOn = false; }
                        else { colW = modeIdx; isOn = (modeIdx < 2.5); }
                    } else if (bi == 1) {
                        // ABS: CORSA=RACE(2), else ON(0)
                        colW = (modeIdx > 1.5 && modeIdx < 2.5) ? 2.0 : 0.0;
                        warn = absWarn;
                        isOn = true;
                    } else {
                        // ESC: STRADA=ON(0), SPORT=SPORT(1), CORSA/DRIFT=OFF(3)
                        colW = (modeIdx < 0.5) ? 0.0 : ((modeIdx < 1.5) ? 1.0 : 3.0);
                        isOn = (modeIdx < 1.5);
                    }
                    float dPill = sdRoundRect(p, vec2(bx, 376.0), vec2(80.0, 68.0), 10.0);
                    if (warn) {
                        float inPill = 1.0 - smoothstep(-0.7, 0.7, dPill);
                        col = mix(col, cAmber, inPill * 0.22);
                    }
                    vec3 borderC = warn ? cAmber : (isOn ? cGreen : cRed);
                    float bEdge = 1.0 - smoothstep(0.9, 1.9, abs(dPill));
                    col = mix(col, borderC, bEdge);

                    float textA = sampleWord(p, vec2(bx + 2.0, 412.0), vec2(76.0, 29.0), rowW, colW);
                    vec3 textC = warn ? cAmberText : (isOn ? cGreenText : cRedText);
                    col = mix(col, textC, textA);
                }
            }
        }
        // =====================================================================
        // REGION 2: CENTER FERRARI TACHOMETER (p.x in [312, 712])
        // =====================================================================
        else if (p.x <= 712.0) {
            float rpmFrac = clamp(uCore.x, 0.0, 1.0);
            float dialScaleX = 0.748;
            vec2 dp = vec2((p.x - 512.0) / dialScaleX, p.y - 260.0);
            float r = length(dp);
            // Angle matches Canvas2D atan2(y, x) clockwise from +X, shifted so startAng (0.75*PI) = 0
            float ang = atan(dp.y, dp.x);
            float relAng = mod(ang - 0.75 * PI + TWO_PI, TWO_PI);
            float sweepEnd = 1.50 * PI * rpmFrac;

            // 2A. Dynamic Glowing RPM Sweep Arc (r = 182 +/- 5)
            float arcRadMask = 1.0 - smoothstep(4.2, 5.6, abs(r - 182.0));
            float arcAngMask = step(0.0, relAng) * (1.0 - smoothstep(sweepEnd - 0.010, sweepEnd + 0.010, relAng));
            float arcMask = arcRadMask * arcAngMask * step(0.002, rpmFrac);
            if (arcMask > 0.001) {
                vec3 arcCol = (rpmFrac >= (7800.0 / 9000.0)) ? cRed : ((rpmFrac >= (6200.0 / 9000.0)) ? cAmber : cGold);
                col = mix(col, arcCol, arcMask);
            }

            // 2B. Centered Gear Readout (R / N / 1..7)
            if (p.x >= 470.0 && p.x <= 554.0 && p.y >= 200.0 && p.y <= 290.0) {
                float rawG = floor(uCore.z + 0.5);
                float gIdx = (rawG < 0.0) ? 14.0 : ((rawG < 0.5) ? 15.0 : clamp(rawG, 1.0, 7.0));
                float gA = sampleGlyph(p, vec2(481.0, 204.0), vec2(62.0, 86.0), gIdx);
                col = mix(col, rawG < 0.0 ? cRed : cGold, gA);
            }

            // 2C. Centered 3-Digit Speed & AUTO/MAN Badge
            if (p.x >= 455.0 && p.x <= 575.0 && p.y >= 302.0 && p.y <= 384.0) {
                float sA = sampleInt3(p, vec2(462.0, 304.0), vec2(37.0, 56.0), 31.0, uCore.y, true);
                col = mix(col, cWhite, sA);
                float modeWordCol = (uCore.w > 0.5) ? 2.0 : 1.0; // 2=MAN, 1=AUTO
                float mA = sampleWord(p, vec2(510.0, 353.0), vec2(58.0, 24.0), 3.0, modeWordCol);
                col = mix(col, cSlate, mA);
            }

            // 2D. Smooth 60-120 Hz Rotating Crimson Tapered Needle + Hub Cap (on top)
            float needleAng = 0.75 * PI + sweepEnd;
            float cn = cos(needleAng);
            float sn = sin(needleAng);
            // Rotate dp into needle local space (+X along tip, Y perpendicular)
            vec2 np = vec2(dp.x * cn + dp.y * sn, -dp.x * sn + dp.y * cn);
            if (np.x >= -20.0 && np.x <= 192.0 && abs(np.y) <= 8.0) {
                float tAlong = clamp((np.x + 18.0) / 202.0, 0.0, 1.0);
                float halfW = (np.x > 184.0)
                    ? max(0.0, (190.0 - np.x) * (2.0 / 6.0))
                    : mix(5.0, 2.0, tAlong);
                float dX = max(-18.0 - np.x, np.x - 190.0);
                float dY = abs(np.y) - halfW;
                float dNeedle = max(dX, dY);
                float nA = 1.0 - smoothstep(-0.9, 0.9, dNeedle);
                col = mix(col, cCrimson, nA);
            }

            // Center Hub Cap (r = 16 fill + silver bevel stroke)
            if (r <= 20.0) {
                float hubFill = 1.0 - smoothstep(15.2, 16.6, r);
                col = mix(col, srgbToLin(vec3(0.118, 0.161, 0.231)), hubFill);
                float hubRing = 1.0 - smoothstep(1.1, 2.2, abs(r - 16.0));
                col = mix(col, cSlate, hubRing);
            }
        }
        // =====================================================================
        // REGION 3: RIGHT TFT PANEL (p.x > 712)
        // =====================================================================
        else {
            // 3A. 4-Tire Thermal Boxes (FL, FR, RL, RR)
            if (p.y >= 84.0 && p.y <= 232.0) {
                for (int ti = 0; ti < 4; ti++) {
                    float tx = (ti == 0 || ti == 2) ? 734.0 : 894.0;
                    float ty = (ti < 2) ? 88.0 : 164.0;
                    if (p.x < tx - 3.0 || p.x > tx + 95.0 || p.y < ty - 3.0 || p.y > ty + 65.0) continue;
                    float tVal = (ti == 0) ? uTires.x : ((ti == 1) ? uTires.y : ((ti == 2) ? uTires.z : uTires.w));
                    vec3 tCol = tireTempColor(tVal);
                    float dBox = sdRoundRect(p, vec2(tx, ty), vec2(92.0, 62.0), 8.0);
                    float bEdge = 1.0 - smoothstep(0.9, 1.9, abs(dBox));
                    col = mix(col, tCol, bEdge);

                    // Temperature digits + degree glyph
                    float degA = sampleInt3(p, vec2(tx + 40.0, ty + 3.0), vec2(14.5, 29.0), 11.0, tVal, false);
                    float symA = sampleWord(p, vec2(tx + 68.0, ty + 3.0), vec2(28.0, 24.0), 3.0, 3.0);
                    col = mix(col, tCol, max(degA, symA));

                    // PSI (30.5 + (temp - 60) * 0.085) in tenths
                    float psiTenths = floor((30.5 + (tVal - 60.0) * 0.085) * 10.0 + 0.5);
                    float psiA = sampleFixed2_1(p, vec2(tx + 10.0, ty + 29.0), vec2(14.0, 28.0), 10.6, psiTenths);
                    col = mix(col, cSoftW, psiA);
                }
            }

            // 3B. Lap X/Y & Sector Z header
            if (p.y >= 266.0 && p.y <= 306.0) {
                float lapN = clamp(floor(uRaceMeta.x + 0.5), 1.0, 9.0);
                float totN = clamp(floor(uRaceMeta.y + 0.5), 1.0, 9.0);
                float secN = clamp(floor(uRaceMeta.z + 0.5), 1.0, 9.0);
                float lA = sampleGlyph(p, vec2(793.0, 270.0), vec2(19.0, 30.0), lapN);
                lA = max(lA, sampleGlyph(p, vec2(809.0, 270.0), vec2(16.0, 30.0), 12.0)); // '/'
                lA = max(lA, sampleGlyph(p, vec2(822.0, 270.0), vec2(19.0, 30.0), totN));
                col = mix(col, cGold, lA);

                float secA = sampleGlyph(p, vec2(950.0, 270.0), vec2(19.0, 30.0), secN);
                col = mix(col, cCyan, secA);
            }

            // 3C. Current Lap Clock (MM:SS.cc)
            if (p.y >= 336.0 && p.y <= 382.0) {
                float curA = sampleLapClock(
                    p, vec2(746.0, 338.0), vec2(26.0, 40.0), 21.0,
                    uLapTime.x, uLapTime.y, uLapTime.z, true
                );
                col = mix(col, cWhite, curA);
            }

            // 3D. Best Lap Clock (MM:SS.cc or --:--.--)
            if (p.y >= 406.0 && p.y <= 448.0) {
                float bestA = sampleLapClock(
                    p, vec2(746.0, 408.0), vec2(22.0, 34.0), 17.5,
                    uLapTime.w, uBestTime.x, uBestTime.y, uRaceMeta.w > 0.5
                );
                col = mix(col, cPurple, bestA);
            }
        }

        gl_FragColor = vec4(col * uBestTime.z, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
    }
`;

function splitLapClockMs(ms) {
    if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) {
        return { min: 0, sec: 0, centi: 0, valid: false };
    }
    const totalCenti = Math.floor(ms / 10);
    const centi = totalCenti % 100;
    const totalSec = Math.floor(totalCenti / 100);
    const sec = totalSec % 60;
    const min = Math.min(99, Math.floor(totalSec / 60));
    return { min, sec, centi, valid: true };
}

/**
 * Creates the GPU-driven cockpit instrument cluster material + zero-GC `update()` handle.
 */
export function createGpuClusterDisplay() {
    const staticTex = buildStaticClusterTexture();
    const atlasTex = buildGlyphAtlasTexture();

    if (!staticTex || !atlasTex) {
        const fallbackMat = new THREE.MeshStandardMaterial({
            name: 'ApexCockpitClusterFallback',
            color: 0x0b0f17,
            emissive: 0x161a22,
            emissiveIntensity: 0.25,
            roughness: 0.28,
            metalness: 0.05
        });
        return {
            material: fallbackMat,
            isGpuCluster: false,
            update() {},
            dispose() { fallbackMat.dispose(); }
        };
    }

    const uniforms = {
        uStaticMap: { value: staticTex },
        uAtlasMap: { value: atlasTex },
        uCore: { value: new THREE.Vector4(VEHICLE_SPECS.idleRpm / 9000.0, 0, 1, 0) },
        uLeftA: { value: new THREE.Vector4(0, 94, 85, 1) },
        uLeftB: { value: new THREE.Vector4(0, 0, 0, 0) },
        uTires: { value: new THREE.Vector4(64, 64, 68, 68) },
        uRaceMeta: { value: new THREE.Vector4(1, CIRCUIT_CONSTANTS.TOTAL_LAPS, 1, 0) },
        uLapTime: { value: new THREE.Vector4(0, 0, 0, 0) },
        uBestTime: { value: new THREE.Vector4(0, 0, 1.06, 0) }
    };

    const material = new THREE.ShaderMaterial({
        name: 'ApexCockpitClusterGPU',
        uniforms,
        vertexShader: CLUSTER_VERTEX_SHADER,
        fragmentShader: CLUSTER_FRAGMENT_SHADER,
        toneMapped: true
    });

    const MODE_INDEX = { strada: 0, sport: 1, corsa: 2, drift: 3 };

    /**
     * Updates GPU uniforms directly (zero heap allocation, zero texture upload).
     */
    function update(physicsState, isSliding, simState, busState, tireTempC) {
        const rpm = clamp(physicsState && typeof physicsState.rpm === 'number' ? physicsState.rpm : VEHICLE_SPECS.idleRpm, 0, 9200);
        const speedKmh = Math.round(Math.abs(physicsState && typeof physicsState.speedKmh === 'number' ? physicsState.speedKmh : 0));
        const rawGear = physicsState && typeof physicsState.gear === 'number' ? physicsState.gear : 1;
        const manualMode = Boolean(physicsState && physicsState.manualMode);
        const throttlePct = Math.round(clamp(physicsState && typeof physicsState.throttle === 'number' ? physicsState.throttle : 0, 0, 1) * 100);
        const brakePct = Math.round(clamp(Math.max(physicsState?.brake || 0, physicsState?.handbrake || 0), 0, 1) * 100);
        const boostBar = clamp(((rpm - 1800) / 6800) * (0.25 + 0.75 * (throttlePct / 100)) * 1.85, 0.0, 1.85);

        const driveModeKey = String(
            (simState && simState.driveMode) ||
            (physicsState && physicsState.driveMode) ||
            (busState && busState.driveMode) ||
            'sport'
        ).toLowerCase();
        const modeIdx = MODE_INDEX[driveModeKey] ?? 1;

        const oilTemp = Math.round(clamp(94 + (rpm / 8850) * 16 + (speedKmh / 320) * 6, 90, 118));
        const waterTemp = Math.round(clamp(85 + (rpm / 8850) * 8, 84, 98));

        const lapNum = (simState && simState.currentLap) || (busState && busState.currentLap) || 1;
        const totalLaps = (simState && simState.totalLaps) || (busState && busState.totalLaps) || CIRCUIT_CONSTANTS.TOTAL_LAPS;
        const sectorNum = (simState && simState.currentSector) || (busState && busState.currentSector) || 1;
        const lapTimeMs = (simState && typeof simState.lapTimeMs === 'number') ? simState.lapTimeMs : 0;
        const bestLapMs = (simState && typeof simState.bestLapMs === 'number') ? simState.bestLapMs : null;

        const curClock = splitLapClockMs(lapTimeMs);
        const bestClock = splitLapClockMs(bestLapMs);

        uniforms.uCore.value.set(clamp(rpm / 9000.0, 0.0, 1.0), speedKmh, rawGear, manualMode ? 1.0 : 0.0);
        uniforms.uLeftA.value.set(Math.round(boostBar * 100), oilTemp, waterTemp, modeIdx);
        uniforms.uLeftB.value.set(throttlePct, brakePct, isSliding ? 1.0 : 0.0, brakePct > 85 ? 1.0 : 0.0);
        uniforms.uTires.value.set(
            Math.round(tireTempC[0]),
            Math.round(tireTempC[1]),
            Math.round(tireTempC[2]),
            Math.round(tireTempC[3])
        );
        uniforms.uRaceMeta.value.set(lapNum, totalLaps, sectorNum, bestClock.valid ? 1.0 : 0.0);
        uniforms.uLapTime.value.set(curClock.min, curClock.sec, curClock.centi, bestClock.min);
        uniforms.uBestTime.value.set(bestClock.sec, bestClock.centi, 1.06, 0.0);
    }

    function dispose() {
        staticTex.dispose();
        atlasTex.dispose();
        material.dispose();
    }

    return {
        material,
        uniforms,
        isGpuCluster: true,
        update,
        dispose
    };
}
