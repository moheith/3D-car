/**
 * @file src/cockpit/cluster-shader.js
 * @description Zero-Upload, 100% GPU-Rendered Essential-Only Ferrari Cockpit Instrument Cluster.
 *
 * Designed specifically for the unoccluded upper steering-wheel aperture:
 *   - Center: Iconic Ferrari circular tachometer arc + redline + tapered needle + BIG Gear & Speed (KM/H)
 *   - Left Essential Pod: Manettino Drive Mode + Turbo Boost (BAR) + TC / ABS pills
 *   - Right Essential Pod: Lap / Sector + Live Lap Time + Best Lap Time
 *
 * Uploads two immutable textures ONCE at startup (`0` bytes/frame CPU->GPU stall).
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

    // 1. Clean Matte Obsidian Carbon Backdrop
    const bgGrad = ctx.createLinearGradient(0, 0, 0, CLUSTER_H);
    bgGrad.addColorStop(0.0, '#070a10');
    bgGrad.addColorStop(0.55, '#04060a');
    bgGrad.addColorStop(1.0, '#090d14');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, CLUSTER_W, CLUSTER_H);

    // Subtle brushed carbon hairline accent line across top
    ctx.strokeStyle = 'rgba(250, 204, 21, 0.16)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(100, 18);
    ctx.lineTo(924, 18);
    ctx.stroke();

    // Essential Left & Right TFT Cards (tucked inside curved wheel rim arch so 0% of corners clip!)
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.24)';
    ctx.lineWidth = 2;
    drawRoundedRect(ctx, 118, 102, 214, 294, 15);
    ctx.fillStyle = 'rgba(15, 23, 42, 0.60)';
    ctx.fill();
    ctx.stroke();

    drawRoundedRect(ctx, 692, 102, 214, 294, 15);
    ctx.fillStyle = 'rgba(15, 23, 42, 0.60)';
    ctx.fill();
    ctx.stroke();

    // 2. Center Ferrari Tachometer Face (positioned high in aperture so Gear & Speed are 100% above airbag hub!)
    const cx = 512;
    const cy = 228;
    const dialR = 192;
    const dialScaleX = 0.784; // compensates 2.55:1 physical screen aspect ratio -> true circle
    const startAng = Math.PI * 0.78;
    const sweepAng = Math.PI * 1.44;
    const maxRpm = 9000;

    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(dialScaleX, 1.0);

    const dialGrad = ctx.createRadialGradient(0, -18, 28, 0, 0, dialR);
    dialGrad.addColorStop(0.0, '#13100a');
    dialGrad.addColorStop(0.76, '#07090e');
    dialGrad.addColorStop(1.0, '#1e293b');
    ctx.fillStyle = dialGrad;
    ctx.beginPath();
    ctx.arc(0, 0, dialR, 0, Math.PI * 2);
    ctx.fill();

    // Outer Ferrari Giallo Modena accent ring
    ctx.strokeStyle = '#facc15';
    ctx.lineWidth = 4.5;
    ctx.beginPath();
    ctx.arc(0, 0, dialR - 3, 0, Math.PI * 2);
    ctx.stroke();

    // Redline zone arc (7.8k..9.0k)
    ctx.strokeStyle = '#dc2626';
    ctx.lineWidth = 11;
    ctx.beginPath();
    ctx.arc(0, 0, dialR - 12, startAng + sweepAng * (7800 / maxRpm), startAng + sweepAng);
    ctx.stroke();

    // 46 tick marks & major digits 0..9
    for (let t = 0; t <= 45; t++) {
        const frac = t / 45;
        const ang = startAng + sweepAng * frac;
        const isMajor = (t % 5 === 0);
        const rOut = dialR - 13;
        const rIn = isMajor ? (dialR - 33) : (dialR - 23);
        ctx.strokeStyle = frac >= (7800 / maxRpm) ? '#ef4444' : (isMajor ? '#f8fafc' : '#94a3b8');
        ctx.lineWidth = isMajor ? 3.8 : 1.8;
        ctx.beginPath();
        ctx.moveTo(Math.cos(ang) * rIn, Math.sin(ang) * rIn);
        ctx.lineTo(Math.cos(ang) * rOut, Math.sin(ang) * rOut);
        ctx.stroke();

        if (isMajor) {
            const digit = t / 5;
            const rText = dialR - 52;
            ctx.save();
            ctx.translate(Math.cos(ang) * rText, Math.sin(ang) * rText);
            ctx.scale(1.0 / dialScaleX, 1.0);
            ctx.fillStyle = digit >= 8 ? '#ef4444' : '#f8fafc';
            ctx.font = '800 25px "Segoe UI", Arial, sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(String(digit), 0, 0);
            ctx.restore();
        }
    }
    ctx.restore();

    // Dark recessed center telemetry pill so Gear & Speed read with zero clutter
    drawRoundedRect(ctx, cx - 72, cy - 84, 144, 178, 20);
    ctx.fillStyle = 'rgba(4, 6, 11, 0.88)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#94a3b8';
    ctx.font = '700 13px "Segoe UI", Arial, sans-serif';
    ctx.fillText('GEAR', cx, cy - 70);

    ctx.textAlign = 'right';
    ctx.fillStyle = '#94a3b8';
    ctx.font = '700 14px "Segoe UI", Arial, sans-serif';
    ctx.fillText('KM/H •', cx + 4, cy + 78);

    // 3. Left Essential Pod: Mode + Turbo Boost + TC / ABS
    drawRoundedRect(ctx, 130, 118, 190, 52, 11);
    ctx.fillStyle = 'rgba(2, 6, 23, 0.88)';
    ctx.fill();
    ctx.textAlign = 'right';
    ctx.fillStyle = '#94a3b8';
    ctx.font = '700 12px "Segoe UI", Arial, sans-serif';
    ctx.fillText('MODE', 310, 144);

    ctx.textAlign = 'left';
    ctx.fillStyle = '#94a3b8';
    ctx.font = '700 15px "Segoe UI", Arial, sans-serif';
    ctx.fillText('BOOST', 132, 202);
    ctx.textAlign = 'right';
    ctx.fillStyle = '#38bdf8';
    ctx.font = '800 17px "Segoe UI", Arial, sans-serif';
    ctx.fillText('BAR', 318, 202);

    drawRoundedRect(ctx, 132, 228, 186, 18, 6);
    ctx.fillStyle = '#0f172a';
    ctx.fill();

    // Essential TC & ABS Pills
    const assistNames = ['TC', 'ABS'];
    for (let i = 0; i < 2; i++) {
        const bx = 132 + i * 96;
        drawRoundedRect(ctx, bx, 268, 90, 108, 11);
        ctx.fillStyle = 'rgba(2, 6, 23, 0.88)';
        ctx.fill();
        ctx.textAlign = 'center';
        ctx.fillStyle = '#94a3b8';
        ctx.font = '800 16px "Segoe UI", Arial, sans-serif';
        ctx.fillText(assistNames[i], bx + 45, 296);
    }

    // 4. Right Essential Pod: Lap/Sector + Current Lap + Best Lap
    drawRoundedRect(ctx, 704, 118, 190, 52, 11);
    ctx.fillStyle = 'rgba(2, 6, 23, 0.88)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(250, 204, 21, 0.36)';
    ctx.lineWidth = 1.8;
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.fillStyle = '#facc15';
    ctx.font = '800 18px "Segoe UI", Arial, sans-serif';
    ctx.fillText('LAP', 714, 144);
    ctx.fillStyle = '#38bdf8';
    ctx.fillText('S', 846, 144);

    // Current Lap Card
    drawRoundedRect(ctx, 704, 186, 190, 92, 11);
    ctx.fillStyle = 'rgba(2, 6, 23, 0.86)';
    ctx.fill();
    ctx.textAlign = 'left';
    ctx.fillStyle = '#94a3b8';
    ctx.font = '700 14px "Segoe UI", Arial, sans-serif';
    ctx.fillText('CURRENT LAP', 716, 208);

    // Best Lap Card
    drawRoundedRect(ctx, 704, 292, 190, 86, 11);
    ctx.fillStyle = 'rgba(2, 6, 23, 0.86)';
    ctx.fill();
    ctx.textAlign = 'left';
    ctx.fillStyle = '#c084fc';
    ctx.font = '700 14px "Segoe UI", Arial, sans-serif';
    ctx.fillText('BEST LAP', 716, 314);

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

    const glyphs = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '.', ':', '/', '-', 'R', 'N'];
    ctx.font = '800 50px "Segoe UI", Arial, sans-serif';
    for (let i = 0; i < glyphs.length; i++) {
        ctx.save();
        ctx.translate(i * 32 + 16, 33);
        ctx.scale(0.84, 1.08);
        ctx.fillText(glyphs[i], 0, 0);
        ctx.restore();
    }

    const modes = ['STRADA', 'SPORT', 'CORSA', 'DRIFT'];
    ctx.font = '800 32px "Segoe UI", Arial, sans-serif';
    for (let i = 0; i < modes.length; i++) {
        ctx.fillText(modes[i], i * 128 + 64, 96);
    }

    const assists = ['ON', 'SPORT', 'RACE', 'OFF'];
    ctx.font = '800 30px "Segoe UI", Arial, sans-serif';
    for (let i = 0; i < assists.length; i++) {
        ctx.fillText(assists[i], i * 128 + 64, 160);
    }

    const extras = ['SLIP', 'AUTO', 'MAN', '°'];
    ctx.font = '800 30px "Segoe UI", Arial, sans-serif';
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
    // uLeftA: (boostCenti 0..185, oilTemp, waterTemp, driveModeIdx 0..3)
    uniform vec4 uLeftA;
    // uLeftB: (throttlePct, brakePct, isSliding 0|1, absWarn 0|1)
    uniform vec4 uLeftB;
    // uTires: kept for uniform interface compatibility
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

    float sdRoundRect(vec2 p, vec2 topLeft, vec2 size, float r) {
        vec2 halfS = size * 0.5;
        vec2 q = abs(p - (topLeft + halfS)) - (halfS - vec2(r));
        return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
    }

    float sampleGlyph(vec2 p, vec2 topLeft, vec2 size, float glyphIdx) {
        vec2 loc = (p - topLeft) / size;
        if (loc.x < 0.0 || loc.x > 1.0 || loc.y < 0.0 || loc.y > 1.0) return 0.0;
        float cellU = (clamp(glyphIdx, 0.0, 15.0) + mix(0.07, 0.93, loc.x)) / 16.0;
        float cellV = mix(0.985, 0.782, loc.y);
        return texture2D(uAtlasMap, vec2(cellU, cellV)).a;
    }

    float sampleWord(vec2 p, vec2 topLeft, vec2 size, float rowIdx, float colIdx) {
        vec2 loc = (p - topLeft) / size;
        if (loc.x < 0.0 || loc.x > 1.0 || loc.y < 0.0 || loc.y > 1.0) return 0.0;
        float u = (clamp(colIdx, 0.0, 3.0) + mix(0.03, 0.97, loc.x)) / 4.0;
        float vTop = 1.0 - rowIdx * 0.25 - 0.018;
        float vBot = 1.0 - (rowIdx + 1.0) * 0.25 + 0.018;
        float v = mix(vTop, vBot, loc.y);
        return texture2D(uAtlasMap, vec2(u, v)).a;
    }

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

    float sampleInt2(vec2 p, vec2 topLeft, vec2 charSize, float adv, float val) {
        float n = clamp(floor(val + 0.5), 0.0, 99.0);
        float d1 = floor(n / 10.0);
        float d0 = floor(mod(n, 10.0));
        float a = sampleGlyph(p, topLeft, charSize, d1);
        a = max(a, sampleGlyph(p, topLeft + vec2(adv, 0.0), charSize, d0));
        return a;
    }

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

    float sampleLapClock(vec2 p, vec2 topLeft, vec2 charSize, float adv, float mins, float secs, float centi, bool valid) {
        float a = 0.0;
        if (!valid) {
            a = max(a, sampleGlyph(p, topLeft + vec2(adv * 0.0,  0.0), charSize, 13.0));
            a = max(a, sampleGlyph(p, topLeft + vec2(adv * 1.0,  0.0), charSize, 13.0));
            a = max(a, sampleGlyph(p, topLeft + vec2(adv * 1.85, 0.0), charSize, 11.0));
            a = max(a, sampleGlyph(p, topLeft + vec2(adv * 2.55, 0.0), charSize, 13.0));
            a = max(a, sampleGlyph(p, topLeft + vec2(adv * 3.55, 0.0), charSize, 13.0));
            a = max(a, sampleGlyph(p, topLeft + vec2(adv * 4.40, 0.0), charSize, 10.0));
            a = max(a, sampleGlyph(p, topLeft + vec2(adv * 5.05, 0.0), charSize, 13.0));
            a = max(a, sampleGlyph(p, topLeft + vec2(adv * 6.05, 0.0), charSize, 13.0));
            return a;
        }
        a = max(a, sampleInt2(p, topLeft, charSize, adv, mins));
        a = max(a, sampleGlyph(p, topLeft + vec2(adv * 1.85, 0.0), charSize, 11.0));
        a = max(a, sampleInt2(p, topLeft + vec2(adv * 2.55, 0.0), charSize, adv, secs));
        a = max(a, sampleGlyph(p, topLeft + vec2(adv * 4.40, 0.0), charSize, 10.0));
        a = max(a, sampleInt2(p, topLeft + vec2(adv * 5.05, 0.0), charSize, adv, centi));
        return a;
    }

    void main() {
        vec2 p = vec2(vUv.x * 1024.0, (1.0 - vUv.y) * 512.0);
        vec3 col = texture2D(uStaticMap, vUv).rgb;

        vec3 cGold    = srgbToLin(vec3(0.980, 0.800, 0.082));
        vec3 cAmber   = srgbToLin(vec3(0.961, 0.620, 0.043));
        vec3 cRed     = srgbToLin(vec3(0.937, 0.267, 0.267));
        vec3 cGreen   = srgbToLin(vec3(0.133, 0.773, 0.369));
        vec3 cCyan    = srgbToLin(vec3(0.220, 0.741, 0.973));
        vec3 cWhite   = srgbToLin(vec3(0.973, 0.980, 0.988));
        vec3 cPurple  = srgbToLin(vec3(0.753, 0.518, 0.988));
        vec3 cSlate   = srgbToLin(vec3(0.580, 0.639, 0.722));
        vec3 cCrimson = srgbToLin(vec3(1.000, 0.165, 0.122));

        // =====================================================================
        // REGION 1: LEFT ESSENTIAL POD (x: 118..332)
        // =====================================================================
        if (p.x >= 114.0 && p.x <= 336.0) {
            float modeIdx = floor(uLeftA.w + 0.5);
            vec3 modeAccent = (modeIdx < 0.5) ? cGreen : ((modeIdx < 1.5) ? cCyan : ((modeIdx < 2.5) ? cRed : cAmber));

            // 1A. Drive Mode Pill
            if (p.y >= 114.0 && p.y <= 174.0) {
                float dBox = sdRoundRect(p, vec2(130.0, 118.0), vec2(190.0, 52.0), 11.0);
                float borderA = 1.0 - smoothstep(1.2, 2.3, abs(dBox));
                col = mix(col, modeAccent, borderA);
                float wA = sampleWord(p, vec2(134.0, 123.0), vec2(126.0, 42.0), 1.0, modeIdx);
                col = mix(col, modeAccent, wA);
            }

            // 1B. Turbo Boost Value & Bar
            if (p.y >= 182.0 && p.y <= 252.0) {
                float bCenti = uLeftA.x;
                float bA = sampleFixed1_2(p, vec2(204.0, 185.0), vec2(19.0, 36.0), 14.0, bCenti);
                col = mix(col, cCyan, bA);
                float bFrac = clamp(bCenti / 185.0, 0.0, 1.0);
                if (bFrac > 0.01) {
                    float barW = max(8.0, 180.0 * bFrac);
                    float dBar = sdRoundRect(p, vec2(135.0, 231.0), vec2(barW, 12.0), 4.0);
                    col = mix(col, bCenti > 145.0 ? cRed : cCyan, 1.0 - smoothstep(-0.7, 0.7, dBar));
                }
            }

            // 1C. TC & ABS Essential Assist Pills
            if (p.y >= 264.0 && p.y <= 380.0) {
                bool sliding = uLeftB.z > 0.5;
                bool absWarn = uLeftB.w > 0.5;
                vec3 cGreenText = srgbToLin(vec3(0.290, 0.871, 0.502));
                vec3 cRedText   = srgbToLin(vec3(0.973, 0.443, 0.443));
                vec3 cAmberText = srgbToLin(vec3(0.984, 0.749, 0.141));

                for (int bi = 0; bi < 2; bi++) {
                    float bx = 132.0 + float(bi) * 96.0;
                    if (p.x < bx - 3.0 || p.x > bx + 93.0) continue;
                    float rowW = 2.0;
                    float colW = 0.0;
                    bool warn = false;
                    bool isOn = true;
                    if (bi == 0) {
                        if (sliding) { rowW = 3.0; colW = 0.0; warn = true; isOn = false; }
                        else { colW = modeIdx; isOn = (modeIdx < 2.5); }
                    } else {
                        colW = (modeIdx > 1.5 && modeIdx < 2.5) ? 2.0 : 0.0;
                        warn = absWarn;
                        isOn = true;
                    }
                    float dPill = sdRoundRect(p, vec2(bx, 268.0), vec2(90.0, 108.0), 11.0);
                    if (warn) {
                        col = mix(col, cAmber, (1.0 - smoothstep(-0.7, 0.7, dPill)) * 0.24);
                    }
                    vec3 borderC = warn ? cAmber : (isOn ? cGreen : cRed);
                    col = mix(col, borderC, 1.0 - smoothstep(1.0, 2.1, abs(dPill)));

                    float textA = sampleWord(p, vec2(bx + 3.0, 320.0), vec2(84.0, 36.0), rowW, colW);
                    vec3 textC = warn ? cAmberText : (isOn ? cGreenText : cRedText);
                    col = mix(col, textC, textA);
                }
            }
        }
        // =====================================================================
        // REGION 2: CENTER FERRARI TACHOMETER + BIG GEAR + BIG SPEED
        // =====================================================================
        else if (p.x > 332.0 && p.x < 692.0) {
            float rpmFrac = clamp(uCore.x, 0.0, 1.0);
            float dialScaleX = 0.784;
            vec2 dp = vec2((p.x - 512.0) / dialScaleX, p.y - 228.0);
            float r = length(dp);
            float startAng = 0.78 * PI;
            float sweepAng = 1.44 * PI;
            float ang = atan(dp.y, dp.x);
            float relAng = mod(ang - startAng + TWO_PI, TWO_PI);
            float sweepEnd = sweepAng * rpmFrac;

            // 2A. Dynamic Glowing RPM Sweep Arc (r = 171 +/- 5)
            float arcRadMask = 1.0 - smoothstep(4.2, 5.8, abs(r - 171.0));
            float arcAngMask = step(0.0, relAng) * (1.0 - smoothstep(sweepEnd - 0.012, sweepEnd + 0.012, relAng));
            float arcMask = arcRadMask * arcAngMask * step(0.002, rpmFrac);
            if (arcMask > 0.001) {
                vec3 arcCol = (rpmFrac >= (7800.0 / 9000.0)) ? cRed : ((rpmFrac >= (6200.0 / 9000.0)) ? cAmber : cGold);
                col = mix(col, arcCol, arcMask);
            }

            // 2B. Perimeter Crimson Tachometer Pointer (outer sweep ring r=104..180 so center Gear/Speed stay 100% unobstructed!)
            float needleAng = startAng + sweepEnd;
            float cn = cos(needleAng);
            float sn = sin(needleAng);
            vec2 np = vec2(dp.x * cn + dp.y * sn, -dp.x * sn + dp.y * cn);
            if (np.x >= 96.0 && np.x <= 184.0 && abs(np.y) <= 9.0) {
                float tAlong = clamp((np.x - 98.0) / 82.0, 0.0, 1.0);
                float halfW = (np.x > 176.0)
                    ? max(0.0, (182.0 - np.x) * (2.5 / 6.0))
                    : mix(4.8, 2.2, tAlong);
                float dX = max(98.0 - np.x, np.x - 182.0);
                float dY = abs(np.y) - halfW;
                float nA = 1.0 - smoothstep(-0.9, 0.9, max(dX, dY));
                col = mix(col, cCrimson, nA);
            }

            // 2C. BIG Centered Gear Indicator (100% above steering airbag hub!)
            if (p.x >= 474.0 && p.x <= 550.0 && p.y >= 166.0 && p.y <= 246.0) {
                float rawG = floor(uCore.z + 0.5);
                float gIdx = (rawG < 0.0) ? 14.0 : ((rawG < 0.5) ? 15.0 : clamp(rawG, 1.0, 7.0));
                float gA = sampleGlyph(p, vec2(484.0, 168.0), vec2(56.0, 76.0), gIdx);
                col = mix(col, rawG < 0.0 ? cRed : cGold, gA);
            }

            // 2D. BIG Centered Digital Speed (KM/H) + AUTO/MAN Badge (100% above steering airbag hub!)
            if (p.x >= 454.0 && p.x <= 574.0 && p.y >= 244.0 && p.y <= 322.0) {
                float sA = sampleInt3(p, vec2(463.0, 246.0), vec2(36.0, 52.0), 30.5, uCore.y, false);
                col = mix(col, cWhite, sA);
                float modeWordCol = (uCore.w > 0.5) ? 2.0 : 1.0;
                float mA = sampleWord(p, vec2(512.0, 294.0), vec2(58.0, 24.0), 3.0, modeWordCol);
                col = mix(col, cSlate, mA);
            }
        }
        // =====================================================================
        // REGION 3: RIGHT ESSENTIAL POD (x: 692..906)
        // =====================================================================
        else if (p.x >= 688.0 && p.x <= 912.0) {
            // 3A. Lap X/Y & Sector S#
            if (p.y >= 124.0 && p.y <= 164.0) {
                float lapN = clamp(floor(uRaceMeta.x + 0.5), 1.0, 9.0);
                float totN = clamp(floor(uRaceMeta.y + 0.5), 1.0, 9.0);
                float secN = clamp(floor(uRaceMeta.z + 0.5), 1.0, 9.0);
                float lA = sampleGlyph(p, vec2(756.0, 127.0), vec2(19.0, 32.0), lapN);
                lA = max(lA, sampleGlyph(p, vec2(773.0, 127.0), vec2(15.0, 32.0), 12.0));
                lA = max(lA, sampleGlyph(p, vec2(786.0, 127.0), vec2(19.0, 32.0), totN));
                col = mix(col, cGold, lA);

                float secA = sampleGlyph(p, vec2(860.0, 127.0), vec2(19.0, 32.0), secN);
                col = mix(col, cCyan, secA);
            }

            // 3B. Current Lap Clock (MM:SS.cc)
            if (p.y >= 224.0 && p.y <= 270.0) {
                float curA = sampleLapClock(
                    p, vec2(716.0, 226.0), vec2(22.0, 38.0), 19.8,
                    uLapTime.x, uLapTime.y, uLapTime.z, true
                );
                col = mix(col, cWhite, curA);
            }

            // 3C. Best Lap Clock (MM:SS.cc or --:--.--)
            if (p.y >= 328.0 && p.y <= 370.0) {
                float bestA = sampleLapClock(
                    p, vec2(716.0, 330.0), vec2(20.0, 34.0), 18.6,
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

        const lapNum = (simState && simState.currentLap) || (busState && busState.currentLap) || 1;
        const totalLaps = (simState && simState.totalLaps) || (busState && busState.totalLaps) || CIRCUIT_CONSTANTS.TOTAL_LAPS;
        const sectorNum = (simState && simState.currentSector) || (busState && busState.currentSector) || 1;
        const lapTimeMs = (simState && typeof simState.lapTimeMs === 'number') ? simState.lapTimeMs : 0;
        const bestLapMs = (simState && typeof simState.bestLapMs === 'number') ? simState.bestLapMs : null;

        const curClock = splitLapClockMs(lapTimeMs);
        const bestClock = splitLapClockMs(bestLapMs);

        uniforms.uCore.value.set(clamp(rpm / 9000.0, 0.0, 1.0), speedKmh, rawGear, manualMode ? 1.0 : 0.0);
        uniforms.uLeftA.value.set(Math.round(boostBar * 100), 94, 85, modeIdx);
        uniforms.uLeftB.value.set(throttlePct, brakePct, isSliding ? 1.0 : 0.0, brakePct > 85 ? 1.0 : 0.0);
        if (tireTempC && tireTempC.length >= 4) {
            uniforms.uTires.value.set(
                Math.round(tireTempC[0]),
                Math.round(tireTempC[1]),
                Math.round(tireTempC[2]),
                Math.round(tireTempC[3])
            );
        }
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
