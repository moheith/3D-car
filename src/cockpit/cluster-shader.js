/**
 * @file src/cockpit/cluster-shader.js
 * @description Authentic Maranello Ferrari 458 Italia/Spider Curved Binnacle Instrument Cluster.
 *
 * Zero-upload GPU-shader instrumentation mapped onto the sculpted curved 458 binnacle cowl:
 *   - Center: Iconic Ferrari 458 Giallo Modena satin yellow analog tachometer (framed by a real
 *     3D machined-aluminum bezel ring in entities.js!), precision black numerals 0..9, crimson
 *     8.5-9.0k redline zone, realistic physical red analog needle with soft drop shadow on the
 *     yellow dial face, and recessed dark OEM Gear + Speed LCD window in the lower dial!
 *   - Left & Right Contoured Wing TFTs: Seamlessly recessed matte obsidian OEM displays following
 *     the curved binnacle silhouette with subtle brushed-aluminum hairlines — ZERO boxy neon AI cards!
 *
 * Physical geometry UV aspect: width = 0.368m, height = 0.154m -> ratio = 2.3896:1.
 * On 1024x512 canvas (2.0:1), circular dial horizontal scale = 2.0 / 2.3896 = 0.83696 -> true circle!
 */

import * as THREE from '../../lib/three.module.min.js';
import { CIRCUIT_CONSTANTS, VEHICLE_SPECS } from '../core/constants.js';
import { clamp } from '../core/math.js';

const CLUSTER_W = 1024;
const CLUSTER_H = 512;
const DIAL_CX = 512;
const DIAL_CY = 221;
const DIAL_R = 174;
const DIAL_SCALE_X = 0.837; // Exact 2.0 / (0.368 / 0.154) circular correction -> matches 3D Torus ring 1:1!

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

    // 1. Matte Sculpted Satin-Carbon OEM Binnacle Backing (fills entire curved silhouette!)
    const bgGrad = ctx.createLinearGradient(0, 0, 0, CLUSTER_H);
    bgGrad.addColorStop(0.0, '#121418');
    bgGrad.addColorStop(0.35, '#0b0d11');
    bgGrad.addColorStop(1.0, '#07090c');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, CLUSTER_W, CLUSTER_H);

    // Subtle micro-weave twill carbon texture across binnacle surround (authentic Ferrari 458 carbon dash!)
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.022)';
    ctx.lineWidth = 2;
    for (let d = -CLUSTER_H; d < CLUSTER_W + CLUSTER_H; d += 9) {
        ctx.beginPath();
        ctx.moveTo(d, 0);
        ctx.lineTo(d + CLUSTER_H, CLUSTER_H);
        ctx.stroke();
    }
    ctx.restore();

    // Soft top cowl visor cast shadow (grounds the cluster realistically inside the leather hood!)
    const hoodShadow = ctx.createLinearGradient(0, 0, 0, 118);
    hoodShadow.addColorStop(0.0, 'rgba(0, 0, 0, 0.78)');
    hoodShadow.addColorStop(0.55, 'rgba(0, 0, 0, 0.22)');
    hoodShadow.addColorStop(1.0, 'rgba(0, 0, 0, 0.0)');
    ctx.fillStyle = hoodShadow;
    ctx.fillRect(0, 0, CLUSTER_W, 120);

    // 2. Organically Contoured Left & Right Recessed OEM Ferrari Wing TFT Screens
    // Curved outer boundary hugs the leather cowl; inner edge arcs cleanly around the 3D tachometer ring!
    ctx.save();
    // Left Wing TFT Recessed Bezel Path
    ctx.beginPath();
    ctx.moveTo(118, 128);
    ctx.quadraticCurveTo(220, 96, 356, 108);
    ctx.quadraticCurveTo(324, 232, 356, 356);
    ctx.quadraticCurveTo(220, 368, 118, 344);
    ctx.quadraticCurveTo(86, 236, 118, 128);
    ctx.closePath();
    const tftGradL = ctx.createLinearGradient(100, 100, 350, 360);
    tftGradL.addColorStop(0.0, '#090c11');
    tftGradL.addColorStop(0.5, '#05070a');
    tftGradL.addColorStop(1.0, '#0b0e13');
    ctx.fillStyle = tftGradL;
    ctx.fill();
    ctx.lineWidth = 2.2;
    ctx.strokeStyle = 'rgba(180, 190, 204, 0.20)';
    ctx.stroke();

    // Right Wing TFT Recessed Bezel Path (mirrored symmetry)
    ctx.beginPath();
    ctx.moveTo(906, 128);
    ctx.quadraticCurveTo(804, 96, 668, 108);
    ctx.quadraticCurveTo(700, 232, 668, 356);
    ctx.quadraticCurveTo(804, 368, 906, 344);
    ctx.quadraticCurveTo(938, 236, 906, 128);
    ctx.closePath();
    const tftGradR = ctx.createLinearGradient(924, 100, 674, 360);
    tftGradR.addColorStop(0.0, '#090c11');
    tftGradR.addColorStop(0.5, '#05070a');
    tftGradR.addColorStop(1.0, '#0b0e13');
    ctx.fillStyle = tftGradR;
    ctx.fill();
    ctx.lineWidth = 2.2;
    ctx.strokeStyle = 'rgba(180, 190, 204, 0.20)';
    ctx.stroke();
    ctx.restore();

    // Subtle OEM hairline dividers inside Left Wing TFT (shifted cleanly inside inner steering-wheel rim!)
    ctx.strokeStyle = 'rgba(203, 213, 225, 0.14)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(186, 206); ctx.lineTo(324, 206);
    ctx.moveTo(186, 282); ctx.lineTo(324, 282);
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#8b95a5';
    ctx.font = '700 11px "Segoe UI", Arial, sans-serif';
    ctx.fillText('MANETTINO', 194, 158);

    ctx.fillStyle = '#8b95a5';
    ctx.font = '700 12px "Segoe UI", Arial, sans-serif';
    ctx.fillText('BOOST', 190, 224);
    ctx.textAlign = 'right';
    ctx.fillStyle = '#cbd5e1';
    ctx.font = '700 12px "Segoe UI", Arial, sans-serif';
    ctx.fillText('BAR', 322, 224);

    // Sleek recessed linear track for Turbo Boost gauge
    drawRoundedRect(ctx, 190, 248, 132, 13, 4);
    ctx.fillStyle = '#141922';
    ctx.fill();
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.24)';
    ctx.lineWidth = 1;
    for (let s = 1; s < 5; s++) {
        const tx = 190 + (132 * s) / 5;
        ctx.beginPath();
        ctx.moveTo(tx, 248);
        ctx.lineTo(tx, 261);
        ctx.stroke();
    }

    // Understated OEM TC & ABS indicators (tucked cleanly inside rim!)
    ctx.textAlign = 'center';
    ctx.fillStyle = '#8b95a5';
    ctx.font = '700 12px "Segoe UI", Arial, sans-serif';
    ctx.fillText('CST / TC', 218, 298);
    ctx.fillText('ABS', 292, 298);

    // Subtle OEM hairline dividers inside Right Wing TFT (shifted cleanly inside inner steering-wheel rim!)
    ctx.strokeStyle = 'rgba(203, 213, 225, 0.14)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(700, 206); ctx.lineTo(838, 206);
    ctx.moveTo(700, 282); ctx.lineTo(838, 282);
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.fillStyle = '#d4a620';
    ctx.font = '700 13px "Segoe UI", Arial, sans-serif';
    ctx.fillText('LAP', 702, 174);
    ctx.fillStyle = '#94a3b8';
    ctx.fillText('S', 796, 174);

    ctx.fillStyle = '#8b95a5';
    ctx.font = '700 11px "Segoe UI", Arial, sans-serif';
    ctx.fillText('CURRENT LAP', 702, 222);
    ctx.fillText('BEST LAP', 702, 298);

    // 3. ICONIC CENTRAL FERRARI 458 GIALLO MODENA ANALOG TACHOMETER FACE
    // Framed physically in 3D by the brushed-aluminum Torus bezel ring in entities.js!
    const startAng = Math.PI * 0.78;
    const sweepAng = Math.PI * 1.44;
    const maxRpm = 9000;

    ctx.save();
    ctx.translate(DIAL_CX, DIAL_CY);
    ctx.scale(DIAL_SCALE_X, 1.0);

    // Recessed drop shadow halo behind the 3D metal bezel ring
    const outerShadow = ctx.createRadialGradient(0, 0, DIAL_R - 8, 0, 0, DIAL_R + 22);
    outerShadow.addColorStop(0.0, 'rgba(0, 0, 0, 0.92)');
    outerShadow.addColorStop(0.6, 'rgba(0, 0, 0, 0.45)');
    outerShadow.addColorStop(1.0, 'rgba(0, 0, 0, 0.0)');
    ctx.fillStyle = outerShadow;
    ctx.beginPath();
    ctx.arc(0, 0, DIAL_R + 22, 0, Math.PI * 2);
    ctx.fill();

    // Rich authentic satin Giallo Modena Ferrari yellow dial face with realistic recessed lighting vignette
    const dialGrad = ctx.createRadialGradient(-22, -46, 18, 0, 0, DIAL_R);
    dialGrad.addColorStop(0.0, '#f0c419');
    dialGrad.addColorStop(0.55, '#dfa80c');
    dialGrad.addColorStop(0.84, '#b88206');
    dialGrad.addColorStop(1.0, '#5a3d02');
    ctx.fillStyle = dialGrad;
    ctx.beginPath();
    ctx.arc(0, 0, DIAL_R, 0, Math.PI * 2);
    ctx.fill();

    // Subtle concentric brushed-dial guilloche hairline ring
    ctx.strokeStyle = 'rgba(20, 14, 2, 0.16)';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.arc(0, 0, DIAL_R - 36, 0, Math.PI * 2);
    ctx.stroke();

    // Authentic Ferrari 458 redline graduated crimson sector (8.0k..9.0k, peak at 8.5-9k)
    ctx.strokeStyle = '#c81414';
    ctx.lineWidth = 13;
    ctx.beginPath();
    ctx.arc(0, 0, DIAL_R - 18, startAng + sweepAng * (8200 / maxRpm), startAng + sweepAng);
    ctx.stroke();
    ctx.strokeStyle = '#b91c1c';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.arc(0, 0, DIAL_R - 14, startAng + sweepAng * (7800 / maxRpm), startAng + sweepAng * (8200 / maxRpm));
    ctx.stroke();

    // 45 crisp precision ink-black ticks + authentic Maranello italic/bold black numerals 0..9!
    for (let t = 0; t <= 45; t++) {
        const frac = t / 45;
        const ang = startAng + sweepAng * frac;
        const isMajor = (t % 5 === 0);
        const isHalf = (t % 5 === 2 || t % 5 === 3);
        const rOut = DIAL_R - 11;
        const rIn = isMajor ? (DIAL_R - 34) : (isHalf ? (DIAL_R - 23) : (DIAL_R - 20));
        const inRed = frac >= (8200 / maxRpm);
        ctx.strokeStyle = inRed ? '#990c0c' : '#111317';
        ctx.lineWidth = isMajor ? 4.4 : 1.9;
        ctx.beginPath();
        ctx.moveTo(Math.cos(ang) * rIn, Math.sin(ang) * rIn);
        ctx.lineTo(Math.cos(ang) * rOut, Math.sin(ang) * rOut);
        ctx.stroke();

        if (isMajor) {
            const digit = t / 5;
            const rText = DIAL_R - 56;
            ctx.save();
            ctx.translate(Math.cos(ang) * rText, Math.sin(ang) * rText);
            ctx.scale(1.0 / DIAL_SCALE_X, 1.0);
            ctx.fillStyle = digit >= 8 ? '#a80c0c' : '#0f1115';
            ctx.font = 'italic 900 28px "Segoe UI", Arial, sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(String(digit), 0, 0);
            ctx.restore();
        }
    }

    // Authentic subtle 'RPM x 1000' + tiny Scuderia crest emblem above the center hub
    ctx.save();
    ctx.scale(1.0 / DIAL_SCALE_X, 1.0);
    ctx.fillStyle = '#18181b';
    ctx.font = '800 11px "Segoe UI", Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('RPM x1000', 0, -82);
    // Tiny classic Maranello italic badge
    ctx.font = 'italic 800 13px Georgia, serif';
    ctx.fillStyle = '#1f1907';
    ctx.fillText('Sovereign GT', 0, -56);
    ctx.restore();

    // Inner recessed metallic bezel shadow
    const rimShade = ctx.createRadialGradient(0, 0, DIAL_R - 14, 0, 0, DIAL_R);
    rimShade.addColorStop(0.0, 'rgba(0, 0, 0, 0.0)');
    rimShade.addColorStop(1.0, 'rgba(0, 0, 0, 0.52)');
    ctx.fillStyle = rimShade;
    ctx.beginPath();
    ctx.arc(0, 0, DIAL_R, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();

    // 4. Recessed Dark Anti-Glare OEM Digital Gear + Speed Inset (integrated cleanly inside lower central dial!)
    // Positioned at y=248..356 so Gear & Speed stay 100% readable above steering hub while center analog needle sweeps cleanly!
    drawRoundedRect(ctx, DIAL_CX - 68, DIAL_CY + 24, 136, 114, 14);
    ctx.fillStyle = '#090b0f';
    ctx.fill();
    ctx.lineWidth = 2.4;
    ctx.strokeStyle = '#2d333d';
    ctx.stroke();

    // Thin inner metallic chamfer hairline
    drawRoundedRect(ctx, DIAL_CX - 65, DIAL_CY + 27, 130, 108, 11);
    ctx.lineWidth = 1.0;
    ctx.strokeStyle = 'rgba(203, 213, 225, 0.16)';
    ctx.stroke();

    // Divider line between Gear row & Speed row
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(DIAL_CX - 54, DIAL_CY + 78);
    ctx.lineTo(DIAL_CX + 54, DIAL_CY + 78);
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#7c8798';
    ctx.font = '700 12px "Segoe UI", Arial, sans-serif';
    ctx.fillText('GEAR', DIAL_CX - 54, DIAL_CY + 44);

    ctx.textAlign = 'right';
    ctx.fillStyle = '#7c8798';
    ctx.font = '700 11px "Segoe UI", Arial, sans-serif';
    ctx.fillText('KM/H', DIAL_CX + 54, DIAL_CY + 124);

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
 * Immutable 512x256 coverage glyph atlas uploaded ONCE at startup:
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
    ctx.font = '800 30px "Segoe UI", Arial, sans-serif';
    for (let i = 0; i < modes.length; i++) {
        ctx.fillText(modes[i], i * 128 + 64, 96);
    }

    const assists = ['ON', 'SPORT', 'RACE', 'OFF'];
    ctx.font = '800 28px "Segoe UI", Arial, sans-serif';
    for (let i = 0; i < assists.length; i++) {
        ctx.fillText(assists[i], i * 128 + 64, 160);
    }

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

    uniform vec4 uCore;     // (rpmFrac 0..1, speedKmh 0..999, gear -1..7, manualMode 0|1)
    uniform vec4 uLeftA;    // (boostCenti 0..185, oilTemp, waterTemp, driveModeIdx 0..3)
    uniform vec4 uLeftB;    // (throttlePct, brakePct, isSliding 0|1, absWarn 0|1)
    uniform vec4 uTires;
    uniform vec4 uRaceMeta; // (lapNum, totalLaps, sectorNum, hasBestLap 0|1)
    uniform vec4 uLapTime;  // (curMin, curSec, curCenti, bestMin)
    uniform vec4 uBestTime; // (bestSec, bestCenti, emissiveGain, unused)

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
        if (padZero || n >= 100.0) a = max(a, sampleGlyph(p, topLeft, charSize, d2));
        if (padZero || n >= 10.0)  a = max(a, sampleGlyph(p, topLeft + vec2(adv, 0.0), charSize, d1));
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
        a = max(a, sampleGlyph(p, topLeft + vec2(adv * 0.86, 0.0), charSize, 10.0));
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

        // Restrained, authentic OEM Maranello automotive color palette (ZERO cheap glowing neon UI!)
        vec3 cGold    = srgbToLin(vec3(0.945, 0.765, 0.140));
        vec3 cAmber   = srgbToLin(vec3(0.920, 0.560, 0.100));
        vec3 cRed     = srgbToLin(vec3(0.860, 0.145, 0.125));
        vec3 cWhite   = srgbToLin(vec3(0.920, 0.935, 0.955));
        vec3 cMuted   = srgbToLin(vec3(0.620, 0.665, 0.725));
        vec3 cNeedle  = srgbToLin(vec3(0.910, 0.095, 0.075));
        vec3 cHubDark = srgbToLin(vec3(0.085, 0.095, 0.115));
        vec3 cHubRim  = srgbToLin(vec3(0.700, 0.735, 0.785));

        // =====================================================================
        // REGION 1: LEFT CONTOURED OEM WING TFT (x: 174..336 -> 100% inside wheel rim!)
        // =====================================================================
        if (p.x >= 174.0 && p.x <= 336.0 && p.y >= 150.0 && p.y <= 356.0) {
            float modeIdx = floor(uLeftA.w + 0.5);
            vec3 modeCol = (modeIdx < 0.5) ? cWhite : ((modeIdx < 1.5) ? cGold : ((modeIdx < 2.5) ? cRed : cAmber));

            // 1A. Manettino Active Mode Readout
            if (p.y >= 166.0 && p.y <= 202.0) {
                float dotD = length(p - vec2(196.0, 184.0));
                col = mix(col, modeCol, 1.0 - smoothstep(3.8, 5.0, dotD));
                float wA = sampleWord(p, vec2(205.0, 169.0), vec2(114.0, 31.0), 1.0, modeIdx);
                col = mix(col, modeCol, wA);
            }

            // 1B. Turbo Boost Value & Clean Segmented OEM Linear Bar
            if (p.y >= 210.0 && p.y <= 268.0) {
                float bCenti = uLeftA.x;
                float bA = sampleFixed1_2(p, vec2(236.0, 211.0), vec2(15.0, 26.0), 11.4, bCenti);
                col = mix(col, cWhite, bA);
                float bFrac = clamp(bCenti / 185.0, 0.0, 1.0);
                if (bFrac > 0.01) {
                    float barW = max(5.0, 128.0 * bFrac);
                    float dBar = sdRoundRect(p, vec2(192.0, 250.0), vec2(barW, 9.0), 2.5);
                    vec3 barCol = (bCenti > 148.0) ? cRed : mix(cWhite, cGold, clamp(bFrac * 1.2, 0.0, 1.0));
                    col = mix(col, barCol, 1.0 - smoothstep(-0.7, 0.7, dBar));
                }
            }

            // 1C. Clean OEM CST/TC & ABS Status Readouts
            if (p.y >= 306.0 && p.y <= 350.0) {
                bool sliding = uLeftB.z > 0.5;
                bool absWarn = uLeftB.w > 0.5;

                float tcRow = sliding ? 3.0 : 2.0;
                float tcCol = sliding ? 0.0 : modeIdx;
                vec3 tcTint = sliding ? cAmber : ((modeIdx >= 2.5) ? cRed : cWhite);
                float tcA = sampleWord(p, vec2(180.0, 310.0), vec2(74.0, 30.0), tcRow, tcCol);
                col = mix(col, tcTint, tcA);

                float absCol = (modeIdx > 1.5 && modeIdx < 2.5) ? 2.0 : 0.0;
                vec3 absTint = absWarn ? cAmber : cWhite;
                float absA = sampleWord(p, vec2(256.0, 310.0), vec2(72.0, 30.0), 2.0, absCol);
                col = mix(col, absTint, absA);
            }
        }

        // =====================================================================
        // REGION 2: CENTRAL GIALLO MODENA ANALOG TACHOMETER + RECESSED OEM LCD
        // =====================================================================
        if (p.x >= 352.0 && p.x <= 672.0 && p.y >= 40.0 && p.y <= 406.0) {
            float rpmFrac = clamp(uCore.x, 0.0, 1.0);
            vec2 dp = vec2((p.x - 512.0) / 0.837, p.y - 221.0);
            float r = length(dp);
            float startAng = 0.78 * PI;
            float sweepAng = 1.44 * PI;
            float needleAng = startAng + sweepAng * rpmFrac;

            // 2A. Recessed Dark OEM Digital Gear + Speed LCD Window (y: 245..357)
            bool inLcdBox = (p.x >= 445.0 && p.x <= 579.0 && p.y >= 246.0 && p.y <= 357.0);
            if (inLcdBox) {
                // Gear Indicator (upper LCD row)
                if (p.y >= 250.0 && p.y <= 297.0) {
                    float rawG = floor(uCore.z + 0.5);
                    float gIdx = (rawG < 0.0) ? 14.0 : ((rawG < 0.5) ? 15.0 : clamp(rawG, 1.0, 7.0));
                    float gA = sampleGlyph(p, vec2(506.0, 252.0), vec2(32.0, 44.0), gIdx);
                    col = mix(col, rawG < 0.0 ? cRed : cGold, gA);
                    // AUTO / MAN tiny badge left of Gear
                    float modeWordCol = (uCore.w > 0.5) ? 2.0 : 1.0;
                    float mA = sampleWord(p, vec2(452.0, 275.0), vec2(46.0, 18.0), 3.0, modeWordCol);
                    col = mix(col, cMuted, mA);
                }
                // Digital Speed KM/H (lower LCD row)
                if (p.y >= 301.0 && p.y <= 351.0) {
                    float sA = sampleInt3(p, vec2(456.0, 305.0), vec2(26.0, 40.0), 22.5, uCore.y, false);
                    col = mix(col, cWhite, sA);
                }
            }

            // 2B. Authentic Physical Ferrari Crimson Analog Needle + Soft Drop Shadow on Yellow Dial!
            if (r < 166.0 && !inLcdBox) {
                float cn = cos(needleAng);
                float sn = sin(needleAng);

                vec2 dpSh = dp - vec2(4.2, 6.0);
                vec2 npSh = vec2(dpSh.x * cn + dpSh.y * sn, -dpSh.x * sn + dpSh.y * cn);
                if (npSh.x >= -24.0 && npSh.x <= 156.0 && abs(npSh.y) <= 11.0) {
                    float tS = clamp((npSh.x + 22.0) / 176.0, 0.0, 1.0);
                    float hwS = mix(6.4, 1.7, tS);
                    float dSh = max(max(-22.0 - npSh.x, npSh.x - 152.0), abs(npSh.y) - hwS);
                    float shA = (1.0 - smoothstep(-2.0, 5.0, dSh)) * 0.34;
                    col *= (1.0 - shA);
                }

                vec2 np = vec2(dp.x * cn + dp.y * sn, -dp.x * sn + dp.y * cn);
                if (np.x >= -24.0 && np.x <= 155.0 && abs(np.y) <= 8.5) {
                    float tAlong = clamp((np.x + 22.0) / 174.0, 0.0, 1.0);
                    float halfW = (np.x > 144.0)
                        ? max(0.0, (152.0 - np.x) * 0.24)
                        : mix(5.8, 1.6, tAlong);
                    float dNeedle = max(max(-22.0 - np.x, np.x - 152.0), abs(np.y) - halfW);
                    float nA = 1.0 - smoothstep(-0.85, 0.85, dNeedle);
                    if (nA > 0.001) {
                        float ridge = 0.80 + 0.32 * smoothstep(-halfW, halfW, -np.y);
                        vec3 needleLit = cNeedle * ridge;
                        col = mix(col, needleLit, nA);
                    }
                }
            }

            // 2C. Sculpted Matte-Black & Brushed-Silver Central Needle Hub Cap (r = 25)
            if (r < 28.0) {
                float hubMask = 1.0 - smoothstep(23.5, 25.0, r);
                float ringMask = (1.0 - smoothstep(1.2, 2.5, abs(r - 21.5))) * hubMask;
                float domeShade = 0.72 + 0.38 * clamp(((-dp.y * 0.7 - dp.x * 0.4) / 24.0) * 0.5 + 0.5, 0.0, 1.0);
                vec3 hubCol = mix(cHubDark * domeShade, cHubRim * domeShade, ringMask * 0.82);
                col = mix(col, hubCol, hubMask);
            }
        }

        // =====================================================================
        // REGION 3: RIGHT CONTOURED OEM WING TFT (x: 690..855 -> 100% inside wheel rim!)
        // =====================================================================
        if (p.x >= 690.0 && p.x <= 855.0 && p.y >= 150.0 && p.y <= 356.0) {
            // 3A. Lap X/Y & Sector S#
            if (p.y >= 156.0 && p.y <= 194.0) {
                float lapN = clamp(floor(uRaceMeta.x + 0.5), 1.0, 9.0);
                float totN = clamp(floor(uRaceMeta.y + 0.5), 1.0, 9.0);
                float secN = clamp(floor(uRaceMeta.z + 0.5), 1.0, 9.0);
                float lA = sampleGlyph(p, vec2(736.0, 159.0), vec2(16.0, 28.0), lapN);
                lA = max(lA, sampleGlyph(p, vec2(751.0, 159.0), vec2(13.0, 28.0), 12.0));
                lA = max(lA, sampleGlyph(p, vec2(763.0, 159.0), vec2(16.0, 28.0), totN));
                col = mix(col, cWhite, lA);

                float secA = sampleGlyph(p, vec2(808.0, 159.0), vec2(16.0, 28.0), secN);
                col = mix(col, cGold, secA);
            }

            // 3B. Current Lap Clock
            if (p.y >= 234.0 && p.y <= 274.0) {
                float curA = sampleLapClock(
                    p, vec2(702.0, 236.0), vec2(18.0, 32.0), 16.4,
                    uLapTime.x, uLapTime.y, uLapTime.z, true
                );
                col = mix(col, cWhite, curA);
            }

            // 3C. Best Lap Clock
            if (p.y >= 312.0 && p.y <= 352.0) {
                float bestA = sampleLapClock(
                    p, vec2(702.0, 314.0), vec2(17.0, 30.0), 15.8,
                    uLapTime.w, uBestTime.x, uBestTime.y, uRaceMeta.w > 0.5
                );
                col = mix(col, uRaceMeta.w > 0.5 ? cGold : cMuted, bestA);
            }
        }

        // Subtle curved automotive glass vignette so the binnacle sits deep inside the hooded dash cowl!
        vec2 vigUv = vUv * 2.0 - 1.0;
        float cowlVig = 1.0 - 0.18 * dot(vigUv, vigUv) - 0.16 * smoothstep(0.62, 1.0, vUv.y);
        gl_FragColor = vec4(col * uBestTime.z * clamp(cowlVig, 0.60, 1.05), 1.0);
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
        uBestTime: { value: new THREE.Vector4(0, 0, 1.00, 0) }
    };

    const material = new THREE.ShaderMaterial({
        name: 'ApexCockpitClusterGPU',
        uniforms,
        vertexShader: CLUSTER_VERTEX_SHADER,
        fragmentShader: CLUSTER_FRAGMENT_SHADER,
        toneMapped: true
    });

    const MODE_INDEX = { strada: 0, sport: 1, corsa: 2, drift: 3 };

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
        uniforms.uBestTime.value.set(bestClock.sec, bestClock.centi, 0.96, 0.0);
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
