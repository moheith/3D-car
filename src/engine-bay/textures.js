/**
 * @file src/engine-bay/textures.js
 * @description High-resolution procedural Canvas2D PBR texture sets for the
 * 3.9L Twin-Turbo V8 engine bay and front frunk (Rosso Corsa crinkle coat,
 * quilted gold Kapton foil, sand-cast/brushed aluminum, braided AN steel hose,
 * louvered intercooler core, heat-tinted Inconel headers, pleated air filters,
 * engine spec plaques, and real 2x2 twill carbon/Alcantara loaders).
 */

import * as THREE from '../../lib/three.module.min.js';
import { clamp, seededRand } from '../core/math.js';
import {
    isBrowserDomAvailable,
    createCanvas2D,
    makeFallbackTex,
    loadTextureSafe
} from '../core/assets.js';

function finishTex(canvas, { srgb = false, repeatX = 1, repeatY = 1, anisotropy = 8, wrapRepeat = true } = {}) {
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    if (wrapRepeat) {
        tex.wrapS = THREE.RepeatWrapping;
        tex.wrapT = THREE.RepeatWrapping;
    } else {
        tex.wrapS = THREE.ClampToEdgeWrapping;
        tex.wrapT = THREE.ClampToEdgeWrapping;
    }
    tex.repeat.set(repeatX, repeatY);
    tex.anisotropy = anisotropy;
    tex.needsUpdate = true;
    return tex;
}

function heightToNormalCanvas(heights, size, strength = 2.4) {
    const c = createCanvas2D(size, size);
    if (!c) return null;
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(size, size);
    const data = img.data;
    const mask = size - 1;
    const isPow2 = (size & mask) === 0;

    const sample = (x, y) => {
        const wx = isPow2 ? (x & mask) : ((x % size) + size) % size;
        const wy = isPow2 ? (y & mask) : ((y % size) + size) % size;
        return heights[wy * size + wx];
    };

    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const hL = sample(x - 1, y);
            const hR = sample(x + 1, y);
            const hU = sample(x, y - 1);
            const hD = sample(x, y + 1);
            let nx = (hL - hR) * strength;
            let ny = (hU - hD) * strength;
            let nz = 1.0;
            const inv = 1.0 / Math.hypot(nx, ny, nz);
            nx *= inv;
            ny *= inv;
            nz *= inv;
            const idx = (y * size + x) * 4;
            data[idx] = Math.round((nx * 0.5 + 0.5) * 255);
            data[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
            data[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
            data[idx + 3] = 255;
        }
    }
    ctx.putImageData(img, 0, 0);
    return c;
}

/** Ferrari Rosso Corsa baked powdercoat crinkle-finish maps (prevents flat salmon plastic!). */
export function createRossoCrinkleMaps(maxAniso = 8) {
    const s = 256;
    const cDiff = createCanvas2D(s, s);
    const cRough = createCanvas2D(s, s);
    if (!cDiff || !cRough) {
        return {
            map: makeFallbackTex(142, 12, 12, 255, true),
            normalMap: makeFallbackTex(128, 128, 255, 255, false),
            roughnessMap: makeFallbackTex(178, 178, 178, 255, false)
        };
    }

    const heights = new Float32Array(s * s);
    const dCtx = cDiff.getContext('2d');
    const rCtx = cRough.getContext('2d');
    const dImg = dCtx.createImageData(s, s);
    const rImg = rCtx.createImageData(s, s);

    for (let y = 0; y < s; y++) {
        for (let x = 0; x < s; x++) {
            const idx = y * s + x;
            // Multi-octave tileable crinkle grain
            const w1 = Math.sin(x * 0.78 + Math.cos(y * 0.61) * 2.1);
            const w2 = Math.cos(y * 0.92 + Math.sin(x * 0.73) * 1.9);
            const nFine = seededRand(idx * 1.37 + 19.1) * 2.0 - 1.0;
            const nMed = Math.sin((x + y) * 0.34 + w1 * 1.4) * 0.5;
            const h = clamp(0.5 + (w1 * w2) * 0.16 + nMed * 0.14 + nFine * 0.32, 0.0, 1.0);
            heights[idx] = h;

            // Rich deep Italian Rosso Corsa crimson — stays crimson under ACES + bright sky IBL
            const shade = 0.74 + h * 0.42;
            const p = idx * 4;
            dImg.data[p] = clamp(Math.round(146 * shade), 0, 255);
            dImg.data[p + 1] = clamp(Math.round(13 * shade), 0, 255);
            dImg.data[p + 2] = clamp(Math.round(13 * shade), 0, 255);
            dImg.data[p + 3] = 255;

            // Micro-peaks slightly shinier than matte valleys
            const rVal = clamp(Math.round(205 - h * 58), 115, 225);
            rImg.data[p] = rVal;
            rImg.data[p + 1] = rVal;
            rImg.data[p + 2] = rVal;
            rImg.data[p + 3] = 255;
        }
    }
    dCtx.putImageData(dImg, 0, 0);
    rCtx.putImageData(rImg, 0, 0);
    const cNor = heightToNormalCanvas(heights, s, 3.6);

    return {
        map: finishTex(cDiff, { srgb: true, repeatX: 3, repeatY: 3, anisotropy: maxAniso }),
        normalMap: finishTex(cNor, { repeatX: 3, repeatY: 3, anisotropy: maxAniso }),
        roughnessMap: finishTex(cRough, { repeatX: 3, repeatY: 3, anisotropy: maxAniso })
    };
}

/** Quilted aerospace diamond-stitch gold Kapton thermal firewall heat-shield maps. */
export function createGoldFoilMaps(maxAniso = 8) {
    const s = 512;
    const cDiff = createCanvas2D(s, s);
    const cRough = createCanvas2D(s, s);
    if (!cDiff || !cRough) {
        return {
            map: makeFallbackTex(204, 152, 32, 255, true),
            normalMap: makeFallbackTex(128, 128, 255, 255, false),
            roughnessMap: makeFallbackTex(68, 68, 68, 255, false)
        };
    }

    const heights = new Float32Array(s * s);
    const dCtx = cDiff.getContext('2d');
    const rCtx = cRough.getContext('2d');
    const dImg = dCtx.createImageData(s, s);
    const rImg = rCtx.createImageData(s, s);

    const period = 64.0;
    for (let y = 0; y < s; y++) {
        for (let x = 0; x < s; x++) {
            const idx = y * s + x;
            // Diamond quilt creases
            const u = ((x + y) % period) / period;
            const v = (((x - y) % period) + period) % period / period;
            const dU = Math.min(u, 1.0 - u) * 2.0;
            const dV = Math.min(v, 1.0 - v) * 2.0;
            const pillow = Math.pow(Math.min(dU, dV), 0.55);

            // Crinkled foil facets inside each diamond pillow
            const cellX = Math.floor((x + y) / period);
            const cellY = Math.floor((x - y) / period);
            const c1 = Math.sin(x * 0.19 + y * 0.13 + seededRand(cellX * 7.1 + cellY * 13.7) * 6.28);
            const c2 = Math.cos(x * 0.27 - y * 0.31 + cellX * 1.1);
            const c3 = Math.sin(x * 0.63 + y * 0.57) * 0.3;
            const crinkle = (Math.abs(c1 * 0.55 + c2 * 0.45) + c3) * 0.16;

            // Seam dip + subtle stitch dashes
            const seam = Math.min(dU, dV);
            const stitch = seam < 0.065 ? (Math.sin((x + y) * 0.65) > 0.25 ? -0.18 : -0.05) : 0.0;
            const h = clamp(0.18 + pillow * 0.58 + crinkle + stitch, 0.0, 1.0);
            heights[idx] = h;

            const shade = 0.72 + pillow * 0.26 + crinkle * 0.6;
            const p = idx * 4;
            dImg.data[p] = clamp(Math.round(218 * shade), 0, 255);
            dImg.data[p + 1] = clamp(Math.round(166 * shade), 0, 255);
            dImg.data[p + 2] = clamp(Math.round(36 * shade), 0, 255);
            dImg.data[p + 3] = 255;

            const rVal = seam < 0.07 ? 155 : clamp(Math.round(52 + (1.0 - pillow) * 44 + Math.abs(c1) * 32), 36, 130);
            rImg.data[p] = rVal;
            rImg.data[p + 1] = rVal;
            rImg.data[p + 2] = rVal;
            rImg.data[p + 3] = 255;
        }
    }
    dCtx.putImageData(dImg, 0, 0);
    rCtx.putImageData(rImg, 0, 0);
    const cNor = heightToNormalCanvas(heights, s, 4.2);

    return {
        map: finishTex(cDiff, { srgb: true, repeatX: 2.0, repeatY: 1.15, anisotropy: maxAniso }),
        normalMap: finishTex(cNor, { repeatX: 2.0, repeatY: 1.15, anisotropy: maxAniso }),
        roughnessMap: finishTex(cRough, { repeatX: 2.0, repeatY: 1.15, anisotropy: maxAniso })
    };
}

/** Sand-cast bead-blasted aluminum maps for engine block, heads, plenums & transaxle. */
export function createCastAlumMaps(maxAniso = 8) {
    const s = 256;
    const cDiff = createCanvas2D(s, s);
    const cRough = createCanvas2D(s, s);
    if (!cDiff || !cRough) {
        return {
            map: makeFallbackTex(150, 156, 166, 255, true),
            normalMap: makeFallbackTex(128, 128, 255, 255, false),
            roughnessMap: makeFallbackTex(112, 112, 112, 255, false)
        };
    }

    const heights = new Float32Array(s * s);
    const dCtx = cDiff.getContext('2d');
    const rCtx = cRough.getContext('2d');
    const dImg = dCtx.createImageData(s, s);
    const rImg = rCtx.createImageData(s, s);

    for (let y = 0; y < s; y++) {
        for (let x = 0; x < s; x++) {
            const idx = y * s + x;
            const n1 = seededRand(idx * 2.13 + 7.4);
            const n2 = Math.sin(x * 0.22 + y * 0.17) * 0.5 + 0.5;
            const n3 = Math.cos(x * 0.08 - y * 0.11) * 0.5 + 0.5;
            const h = clamp(n1 * 0.55 + n2 * 0.25 + n3 * 0.20, 0.0, 1.0);
            heights[idx] = h;
            const v = clamp(Math.round(132 + h * 46), 110, 195);
            const p = idx * 4;
            dImg.data[p] = v;
            dImg.data[p + 1] = clamp(v + 3, 0, 255);
            dImg.data[p + 2] = clamp(v + 8, 0, 255);
            dImg.data[p + 3] = 255;

            const rVal = clamp(Math.round(128 - h * 40), 74, 155);
            rImg.data[p] = rVal;
            rImg.data[p + 1] = rVal;
            rImg.data[p + 2] = rVal;
            rImg.data[p + 3] = 255;
        }
    }
    dCtx.putImageData(dImg, 0, 0);
    rCtx.putImageData(rImg, 0, 0);
    const cNor = heightToNormalCanvas(heights, s, 1.85);

    return {
        map: finishTex(cDiff, { srgb: true, repeatX: 2.5, repeatY: 2.5, anisotropy: maxAniso }),
        normalMap: finishTex(cNor, { repeatX: 2.5, repeatY: 2.5, anisotropy: maxAniso }),
        roughnessMap: finishTex(cRough, { repeatX: 2.5, repeatY: 2.5, anisotropy: maxAniso })
    };
}

/** Linear CNC brushed billet aluminum maps for machined ribs, caps, strut clevises & tanks. */
export function createBrushedMetalMaps(maxAniso = 8) {
    const s = 256;
    const cDiff = createCanvas2D(s, s);
    const cRough = createCanvas2D(s, s);
    if (!cDiff || !cRough) {
        return {
            map: makeFallbackTex(190, 196, 206, 255, true),
            normalMap: makeFallbackTex(128, 128, 255, 255, false),
            roughnessMap: makeFallbackTex(76, 76, 76, 255, false)
        };
    }

    const heights = new Float32Array(s * s);
    const dCtx = cDiff.getContext('2d');
    const rCtx = cRough.getContext('2d');
    const dImg = dCtx.createImageData(s, s);
    const rImg = rCtx.createImageData(s, s);

    for (let y = 0; y < s; y++) {
        const rowStreak = seededRand(y * 17.3 + 3.1) * 0.65 + Math.sin(y * 0.9) * 0.2;
        for (let x = 0; x < s; x++) {
            const idx = y * s + x;
            const micro = Math.sin(x * 0.05 + y * 1.1) * 0.12 + (seededRand(idx * 0.91) - 0.5) * 0.14;
            const h = clamp(0.45 + rowStreak * 0.45 + micro, 0.0, 1.0);
            heights[idx] = h;
            const v = clamp(Math.round(168 + h * 58), 145, 232);
            const p = idx * 4;
            dImg.data[p] = v;
            dImg.data[p + 1] = clamp(v + 3, 0, 255);
            dImg.data[p + 2] = clamp(v + 8, 0, 255);
            dImg.data[p + 3] = 255;

            const rVal = clamp(Math.round(92 - h * 36), 44, 118);
            rImg.data[p] = rVal;
            rImg.data[p + 1] = rVal;
            rImg.data[p + 2] = rVal;
            rImg.data[p + 3] = 255;
        }
    }
    dCtx.putImageData(dImg, 0, 0);
    rCtx.putImageData(rImg, 0, 0);
    const cNor = heightToNormalCanvas(heights, s, 1.4);

    return {
        map: finishTex(cDiff, { srgb: true, repeatX: 2, repeatY: 2, anisotropy: maxAniso }),
        normalMap: finishTex(cNor, { repeatX: 2, repeatY: 2, anisotropy: maxAniso }),
        roughnessMap: finishTex(cRough, { repeatX: 2, repeatY: 2, anisotropy: maxAniso })
    };
}

/** Woven diagonal stainless-steel braided AN oil/fuel hose maps. */
export function createBraidedSteelMaps(maxAniso = 8) {
    const s = 128;
    const cDiff = createCanvas2D(s, s);
    const cRough = createCanvas2D(s, s);
    if (!cDiff || !cRough) {
        return {
            map: makeFallbackTex(166, 174, 184, 255, true),
            normalMap: makeFallbackTex(128, 128, 255, 255, false),
            roughnessMap: makeFallbackTex(88, 88, 88, 255, false)
        };
    }

    const heights = new Float32Array(s * s);
    const dCtx = cDiff.getContext('2d');
    const rCtx = cRough.getContext('2d');
    const dImg = dCtx.createImageData(s, s);
    const rImg = rCtx.createImageData(s, s);

    for (let y = 0; y < s; y++) {
        for (let x = 0; x < s; x++) {
            const idx = y * s + x;
            const u = (x + y) / s * 8.0 * Math.PI * 2.0;
            const v = (x - y) / s * 8.0 * Math.PI * 2.0;
            const sA = Math.pow(Math.abs(Math.sin(u * 0.5)), 0.7);
            const sB = Math.pow(Math.abs(Math.sin(v * 0.5)), 0.7);
            const over = ((Math.floor((x + y) / 16) + Math.floor((x - y + 256) / 16)) & 1) === 0;
            const strand = over ? sA : sB;
            const micro = Math.sin((over ? v : u) * 3.0) * 0.08;
            const h = clamp(0.15 + strand * 0.76 + micro, 0.0, 1.0);
            heights[idx] = h;

            const cVal = clamp(Math.round(52 + h * 168), 38, 224);
            const p = idx * 4;
            dImg.data[p] = cVal;
            dImg.data[p + 1] = clamp(cVal + 4, 0, 255);
            dImg.data[p + 2] = clamp(cVal + 10, 0, 255);
            dImg.data[p + 3] = 255;

            const rVal = clamp(Math.round(145 - h * 76), 54, 170);
            rImg.data[p] = rVal;
            rImg.data[p + 1] = rVal;
            rImg.data[p + 2] = rVal;
            rImg.data[p + 3] = 255;
        }
    }
    dCtx.putImageData(dImg, 0, 0);
    rCtx.putImageData(rImg, 0, 0);
    const cNor = heightToNormalCanvas(heights, s, 4.0);

    return {
        map: finishTex(cDiff, { srgb: true, repeatX: 10, repeatY: 1, anisotropy: maxAniso }),
        normalMap: finishTex(cNor, { repeatX: 10, repeatY: 1, anisotropy: maxAniso }),
        roughnessMap: finishTex(cRough, { repeatX: 10, repeatY: 1, anisotropy: maxAniso })
    };
}

/** Stacked bar-and-plate louvered aluminum intercooler core maps. */
export function createIntercoolerFinMaps(maxAniso = 8) {
    const s = 256;
    const cDiff = createCanvas2D(s, s);
    if (!cDiff) {
        return {
            map: makeFallbackTex(130, 138, 148, 255, true),
            normalMap: makeFallbackTex(128, 128, 255, 255, false)
        };
    }
    const heights = new Float32Array(s * s);
    const dCtx = cDiff.getContext('2d');
    const dImg = dCtx.createImageData(s, s);

    for (let y = 0; y < s; y++) {
        const barPhase = y % 16;
        const isBar = barPhase < 4;
        for (let x = 0; x < s; x++) {
            const idx = y * s + x;
            const finWave = Math.sin(x * 0.92) * 0.5 + 0.5;
            const h = isBar ? 0.92 : (0.14 + finWave * 0.42);
            heights[idx] = h;
            const v = isBar ? 196 : Math.round(62 + finWave * 92);
            const p = idx * 4;
            dImg.data[p] = v;
            dImg.data[p + 1] = clamp(v + 3, 0, 255);
            dImg.data[p + 2] = clamp(v + 7, 0, 255);
            dImg.data[p + 3] = 255;
        }
    }
    dCtx.putImageData(dImg, 0, 0);
    const cNor = heightToNormalCanvas(heights, s, 4.5);

    return {
        map: finishTex(cDiff, { srgb: true, repeatX: 2.0, repeatY: 1.5, anisotropy: maxAniso }),
        normalMap: finishTex(cNor, { repeatX: 2.0, repeatY: 1.5, anisotropy: maxAniso })
    };
}

/** Heat-tinted TIG-welded titanium/Inconel exhaust header albedo gradient along tube U. */
export function createHeatTintInconelMap(maxAniso = 8) {
    const w = 512;
    const h = 64;
    const c = createCanvas2D(w, h);
    if (!c) return makeFallbackTex(155, 134, 114, 255, true);
    const ctx = c.getContext('2d');

    const grad = ctx.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0.00, '#c29e6c'); // straw gold near cylinder head port
    grad.addColorStop(0.18, '#a77b68'); // bronze
    grad.addColorStop(0.32, '#8b6e98'); // violet heat temper
    grad.addColorStop(0.45, '#5b7ba8'); // electric titanium blue
    grad.addColorStop(0.58, '#b59469'); // warm straw mid-pipe
    grad.addColorStop(0.76, '#967c6a'); // weathered bronze
    grad.addColorStop(0.90, '#786284'); // collector violet-blue
    grad.addColorStop(1.00, '#9e8474'); // turbine inlet
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // Subtle circumferential pie-cut TIG weld bead seams
    for (let x = 36; x < w; x += 64) {
        ctx.fillStyle = 'rgba(28, 34, 58, 0.36)';
        ctx.fillRect(x - 3, 0, 6, h);
        ctx.fillStyle = 'rgba(235, 224, 198, 0.34)';
        ctx.fillRect(x - 1, 0, 2, h);
    }

    // Subtle longitudinal brushed grain
    ctx.fillStyle = 'rgba(255,255,255,0.06)';
    for (let y = 0; y < h; y += 3) {
        ctx.fillRect(0, y, w, 1);
    }

    return finishTex(c, { srgb: true, repeatX: 1, repeatY: 1, anisotropy: maxAniso, wrapRepeat: false });
}

/** Pleated Rosso oiled cotton-gauze conical air-filter maps. */
export function createPleatedFilterMap(maxAniso = 8) {
    const s = 128;
    const c = createCanvas2D(s, s);
    if (!c) return makeFallbackTex(150, 22, 22, 255, true);
    const ctx = c.getContext('2d');
    for (let x = 0; x < s; x++) {
        const pleat = Math.sin(x * 0.85) * 0.5 + 0.5;
        const r = Math.round(74 + pleat * 116);
        const g = Math.round(12 + pleat * 18);
        const b = Math.round(14 + pleat * 18);
        ctx.fillStyle = `rgb(${r},${g},${b})`;
        ctx.fillRect(x, 0, 1, s);
    }
    // Fine steel wire mesh overlay
    ctx.strokeStyle = 'rgba(200,208,218,0.28)';
    ctx.lineWidth = 1;
    for (let i = -s; i < s * 2; i += 10) {
        ctx.beginPath();
        ctx.moveTo(i, 0);
        ctx.lineTo(i + s, s);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(i, s);
        ctx.lineTo(i + s, 0);
        ctx.stroke();
    }
    return finishTex(c, { srgb: true, repeatX: 2, repeatY: 1, anisotropy: maxAniso });
}

/** High-resolution CNC machined titanium/carbon central V8 engine badge plaque. */
export function createEnginePlaqueTexture(maxAniso = 8) {
    const w = 1024;
    const h = 384;
    const c = createCanvas2D(w, h);
    if (!c) return makeFallbackTex(36, 38, 44, 255, true);
    const ctx = c.getContext('2d');

    // Brushed dark gunmetal plate gradient
    const bg = ctx.createLinearGradient(0, 0, w, h);
    bg.addColorStop(0, '#14171c');
    bg.addColorStop(0.5, '#1f232b');
    bg.addColorStop(1, '#101216');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // Brushed horizontal streaks
    ctx.fillStyle = 'rgba(255,255,255,0.035)';
    for (let y = 0; y < h; y += 3) {
        ctx.fillRect(0, y, w, 1);
    }

    // Recessed milled border
    ctx.strokeStyle = '#9aa3b2';
    ctx.lineWidth = 10;
    ctx.strokeRect(18, 18, w - 36, h - 36);
    ctx.strokeStyle = '#333b48';
    ctx.lineWidth = 4;
    ctx.strokeRect(32, 32, w - 64, h - 64);

    // Italian tricolor racing stripe accent
    ctx.fillStyle = '#008c45';
    ctx.fillRect(48, 48, 309, 14);
    ctx.fillStyle = '#f4f5f0';
    ctx.fillRect(357, 48, 310, 14);
    ctx.fillStyle = '#cd212a';
    ctx.fillRect(667, 48, 309, 14);

    // Title
    ctx.fillStyle = '#f8fafc';
    ctx.font = 'bold 74px Georgia, serif';
    ctx.textAlign = 'center';
    ctx.fillText('APEX SOVEREIGN', w / 2, 174);

    // Divider line
    ctx.fillStyle = '#dc2626';
    ctx.fillRect(140, 198, w - 280, 5);

    // Engine specification line
    ctx.fillStyle = '#e2e8f0';
    ctx.font = 'bold 38px monospace';
    ctx.fillText('3.9L TWIN-TURBO V8  •  720 PS', w / 2, 260);

    // Sub-spec + firing order
    ctx.fillStyle = '#94a3b8';
    ctx.font = 'bold 24px monospace';
    ctx.fillText('DRY SUMP  •  FIRING 1-8-4-3-6-5-7-2  •  NO. 001/049', w / 2, 316);

    // 4 Corner hex socket screw heads
    for (const [bx, by] of [[56, 86], [w - 56, 86], [56, h - 56], [w - 56, h - 56]]) {
        ctx.fillStyle = '#cbd5e1';
        ctx.beginPath();
        ctx.arc(bx, by, 16, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#475569';
        ctx.beginPath();
        for (let k = 0; k < 6; k++) {
            const a = (k / 6) * Math.PI * 2;
            const px = bx + Math.cos(a) * 8;
            const py = by + Math.sin(a) * 8;
            if (k === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fill();
    }

    return finishTex(c, { srgb: true, repeatX: 1, repeatY: 1, anisotropy: maxAniso, wrapRepeat: false });
}

/** High-contrast chassis spec & warning decal plate for the front frunk bulkhead. */
export function createWarningDecalTexture(maxAniso = 8) {
    const c = createCanvas2D(512, 128);
    if (!c) return makeFallbackTex(234, 179, 8, 255, true);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#eab308';
    ctx.fillRect(0, 0, 512, 128);
    ctx.fillStyle = '#111827';
    ctx.fillRect(10, 10, 492, 108);
    ctx.fillStyle = '#facc15';
    ctx.fillRect(16, 16, 480, 28);
    ctx.fillStyle = '#111827';
    ctx.font = 'bold 19px monospace';
    ctx.textAlign = 'center';
    ctx.fillText('APEX SOVEREIGN GT • SPEC PLATE', 256, 37);
    ctx.fillStyle = '#f8fafc';
    ctx.font = 'bold 18px monospace';
    ctx.fillText('3.9L TT V8 • DRY SUMP • CARBON MONOCOQUE', 256, 76);
    ctx.fillStyle = '#94a3b8';
    ctx.font = '15px monospace';
    ctx.fillText('MAX BOOST 1.85 BAR • REDLINE 8850 RPM', 256, 104);
    return finishTex(c, { srgb: true, repeatX: 1, repeatY: 1, anisotropy: maxAniso, wrapRepeat: false });
}

/** Loads real 2x2 twill carbon-fiber PBR maps from `lib/textures/generated/carbon_*.png`. */
export function loadGlossCarbonMaps(maxAniso = 8, repeatX = 5, repeatY = 5) {
    const loader = isBrowserDomAvailable() ? new THREE.TextureLoader() : null;
    const map = loadTextureSafe(loader, 'lib/textures/generated/carbon_diff.png', {
        srgb: true, wrapRepeat: true, repeatX, repeatY, anisotropy: maxAniso
    });
    const normalMap = loadTextureSafe(loader, 'lib/textures/generated/carbon_nor.png', {
        wrapRepeat: true, repeatX, repeatY, anisotropy: maxAniso
    });
    const roughnessMap = loadTextureSafe(loader, 'lib/textures/generated/carbon_rough.png', {
        wrapRepeat: true, repeatX, repeatY, anisotropy: maxAniso
    });
    return { map, normalMap, roughnessMap };
}

/** Loads real Alcantara PBR maps for the tailored front frunk floor liner. */
export function loadAlcantaraMaps(maxAniso = 8, repeatX = 3, repeatY = 3) {
    const loader = isBrowserDomAvailable() ? new THREE.TextureLoader() : null;
    const map = loadTextureSafe(loader, 'lib/textures/generated/alcantara_diff.png', {
        srgb: true, wrapRepeat: true, repeatX, repeatY, anisotropy: maxAniso
    });
    const normalMap = loadTextureSafe(loader, 'lib/textures/generated/alcantara_nor.png', {
        wrapRepeat: true, repeatX, repeatY, anisotropy: maxAniso
    });
    const roughnessMap = loadTextureSafe(loader, 'lib/textures/generated/alcantara_rough.png', {
        wrapRepeat: true, repeatX, repeatY, anisotropy: maxAniso
    });
    return { map, normalMap, roughnessMap };
}
