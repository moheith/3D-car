/**
 * @file src/env/textures.js
 * @description Procedural Canvas2D and PBR texture generators for the Grand Prix
 * environment (track markings, signage, foliage clusters, Armco steel, concrete,
 * raked gravel, VIP glass interiors, and particle sprites).
 */

import * as THREE from '../../lib/three.module.min.js';
import { clamp, seededRand } from '../core/math.js';
import { isBrowserDomAvailable, createCanvas2D, makeFallbackTex } from '../core/assets.js';

export function createTrackLinesTexture(maxAniso) {
    const cvs = createCanvas2D(1024, 1024);
    if (!cvs) return new THREE.DataTexture(new Uint8Array([255, 255, 255, 0]), 1, 1, THREE.RGBAFormat);
    const ctx = cvs.getContext('2d');
    ctx.clearRect(0, 0, 1024, 1024);

    // Subtle dark rubber racing grooves in both lanes
    for (const xCenter of [285, 739]) {
        const grad = ctx.createLinearGradient(xCenter - 96, 0, xCenter + 96, 0);
        grad.addColorStop(0, 'rgba(0,0,0,0)');
        grad.addColorStop(0.5, 'rgba(8,10,12,0.34)');
        grad.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = grad;
        ctx.fillRect(xCenter - 96, 0, 192, 1024);
    }

    // Crisp outer FIA matte-white boundary lines
    ctx.fillStyle = 'rgba(212, 218, 226, 0.88)';
    ctx.fillRect(22, 0, 16, 1024);
    ctx.fillRect(986, 0, 16, 1024);

    // Subtle center dashed racing reference line
    ctx.fillStyle = 'rgba(203, 213, 225, 0.30)';
    ctx.fillRect(508, 60, 8, 280);
    ctx.fillRect(508, 570, 8, 280);

    const tex = new THREE.CanvasTexture(cvs);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = maxAniso;
    return tex;
}

export function createCheckeredLineTexture(maxAniso) {
    const cvs = createCanvas2D(512, 128);
    if (!cvs) return new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, THREE.RGBAFormat);
    const ctx = cvs.getContext('2d');
    for (let r = 0; r < 4; r++) {
        for (let c = 0; c < 16; c++) {
            ctx.fillStyle = ((r + c) % 2 === 0) ? '#d4dae2' : '#18181b';
            ctx.fillRect(c * 32, r * 32, 32, 32);
        }
    }
    const tex = new THREE.CanvasTexture(cvs);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = maxAniso;
    return tex;
}

export function createGridSlotTexture(labelNum, maxAniso) {
    const cvs = createCanvas2D(256, 256);
    if (!cvs) return new THREE.DataTexture(new Uint8Array([255, 255, 255, 0]), 1, 1, THREE.RGBAFormat);
    const ctx = cvs.getContext('2d');
    ctx.clearRect(0, 0, 256, 256);
    ctx.strokeStyle = 'rgba(212, 218, 226, 0.88)';
    ctx.lineWidth = 14;
    // Open-back U-shaped FIA grid box facing -Z (top of canvas)
    ctx.beginPath();
    ctx.moveTo(28, 188);
    ctx.lineTo(28, 24);
    ctx.lineTo(228, 24);
    ctx.lineTo(228, 188);
    ctx.stroke();

    ctx.fillStyle = 'rgba(212, 218, 226, 0.68)';
    ctx.font = '800 58px Inter, Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(String(labelNum), 128, 148);

    const tex = new THREE.CanvasTexture(cvs);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = maxAniso;
    return tex;
}

export function createPitMarkingsTexture(maxAniso) {
    const cvs = createCanvas2D(512, 512);
    if (!cvs) return new THREE.DataTexture(new Uint8Array([255, 255, 255, 0]), 1, 1, THREE.RGBAFormat);
    const ctx = cvs.getContext('2d');
    ctx.clearRect(0, 0, 512, 512);

    // Pit lane edge white lines + crisp amber inner speed-limit dashed line
    ctx.fillStyle = 'rgba(212, 218, 226, 0.84)';
    ctx.fillRect(14, 0, 12, 512);
    ctx.fillRect(486, 0, 12, 512);

    ctx.fillStyle = 'rgba(245, 158, 11, 0.85)';
    ctx.fillRect(138, 20, 10, 190);
    ctx.fillRect(138, 276, 10, 190);

    const tex = new THREE.CanvasTexture(cvs);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = maxAniso;
    return tex;
}

export function createCatchFenceTexture(maxAniso) {
    const cvs = createCanvas2D(256, 256);
    if (!cvs) return new THREE.DataTexture(new Uint8Array([160, 170, 180, 255]), 1, 1, THREE.RGBAFormat);
    const ctx = cvs.getContext('2d');
    ctx.clearRect(0, 0, 256, 256);

    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 4.5;
    const step = 32;
    for (let x = -256; x < 512; x += step) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x + 256, 256);
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(x + 256, 0);
        ctx.lineTo(x, 256);
        ctx.stroke();
    }
    // Horizontal steel tension cables
    ctx.fillStyle = '#475569';
    ctx.fillRect(0, 0, 256, 7);
    ctx.fillRect(0, 124, 256, 6);
    ctx.fillRect(0, 248, 256, 8);

    const tex = new THREE.CanvasTexture(cvs);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = maxAniso;
    return tex;
}

export function createBrakingBoardTexture(meters, maxAniso) {
    const cvs = createCanvas2D(256, 256);
    if (!cvs) return new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, THREE.RGBAFormat);
    const ctx = cvs.getContext('2d');
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(0, 0, 256, 256);
    ctx.strokeStyle = '#dc2626';
    ctx.lineWidth = 14;
    ctx.strokeRect(7, 7, 242, 242);

    ctx.fillStyle = '#0f172a';
    ctx.font = '900 104px Inter, Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(meters), 128, 122);

    ctx.fillStyle = '#dc2626';
    ctx.font = '700 28px "JetBrains Mono", monospace';
    ctx.fillText('METERS', 128, 206);

    const tex = new THREE.CanvasTexture(cvs);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = maxAniso;
    return tex;
}

export function createGantryBannerTexture(maxAniso) {
    const cvs = createCanvas2D(1024, 256);
    if (!cvs) return new THREE.DataTexture(new Uint8Array([20, 22, 27, 255]), 1, 1, THREE.RGBAFormat);
    const ctx = cvs.getContext('2d');
    ctx.fillStyle = '#111318';
    ctx.fillRect(0, 0, 1024, 256);
    ctx.fillStyle = '#dc2626';
    ctx.fillRect(0, 0, 1024, 16);
    ctx.fillRect(0, 240, 1024, 16);
    ctx.fillStyle = '#f8fafc';
    ctx.font = '800 72px Inter, Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('APEX SOVEREIGN GT', 512, 118);
    ctx.fillStyle = '#9ca3af';
    ctx.font = '600 32px "JetBrains Mono", monospace';
    ctx.fillText('AUTODROMO NAZIONALE \u2022 FIA GRADE 1', 512, 184);

    const tex = new THREE.CanvasTexture(cvs);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = maxAniso;
    return tex;
}

export function createPitSignTexture(teamName, accentHex, maxAniso) {
    const cvs = createCanvas2D(512, 128);
    if (!cvs) return new THREE.DataTexture(new Uint8Array([24, 24, 28, 255]), 1, 1, THREE.RGBAFormat);
    const ctx = cvs.getContext('2d');
    ctx.fillStyle = '#14171d';
    ctx.fillRect(0, 0, 512, 128);
    ctx.fillStyle = accentHex;
    ctx.fillRect(0, 0, 22, 128);
    ctx.fillRect(0, 116, 512, 12);
    ctx.fillStyle = '#f1f5f9';
    ctx.font = '800 42px Inter, Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(teamName, 266, 62);

    const tex = new THREE.CanvasTexture(cvs);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = maxAniso;
    return tex;
}

export function createRadialHaloTexture(maxAniso) {
    const cvs = createCanvas2D(128, 128);
    if (!cvs) return new THREE.DataTexture(new Uint8Array([255, 244, 214, 0]), 1, 1, THREE.RGBAFormat);
    const ctx = cvs.getContext('2d');
    const grad = ctx.createRadialGradient(64, 64, 2, 64, 64, 62);
    grad.addColorStop(0.0, 'rgba(255, 246, 220, 0.95)');
    grad.addColorStop(0.25, 'rgba(255, 238, 196, 0.55)');
    grad.addColorStop(0.60, 'rgba(255, 226, 165, 0.14)');
    grad.addColorStop(1.0, 'rgba(255, 226, 165, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 128, 128);
    const tex = new THREE.CanvasTexture(cvs);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = maxAniso;
    return tex;
}

export function createSponsorBoardTexture(brand, subText, bgHex, fgHex, accentHex, maxAniso) {
    const cvs = createCanvas2D(512, 128);
    if (!cvs) return new THREE.DataTexture(new Uint8Array([30, 34, 42, 255]), 1, 1, THREE.RGBAFormat);
    const ctx = cvs.getContext('2d');
    ctx.fillStyle = bgHex;
    ctx.fillRect(0, 0, 512, 128);
    ctx.fillStyle = accentHex;
    ctx.fillRect(0, 0, 512, 12);
    ctx.fillRect(0, 116, 512, 12);
    ctx.fillStyle = fgHex;
    ctx.font = '900 50px Inter, Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(brand, 256, 56);
    if (subText) {
        ctx.fillStyle = accentHex;
        ctx.font = '700 18px "JetBrains Mono", monospace';
        ctx.fillText(subText, 256, 98);
    }
    const tex = new THREE.CanvasTexture(cvs);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = maxAniso;
    return tex;
}

export function createFiaApronTexture(maxAniso) {
    const cvs = createCanvas2D(256, 256);
    if (!cvs) return new THREE.DataTexture(new Uint8Array([32, 92, 54, 255]), 1, 1, THREE.RGBAFormat);
    const ctx = cvs.getContext('2d');
    ctx.fillStyle = '#194d30'; // deep FIA emerald green tarmac paint
    ctx.fillRect(0, 0, 256, 256);
    // Diagonal white/crimson FIA speed-stripe chevrons along outer strip
    ctx.fillStyle = '#9f1d1d';
    for (let y = -256; y < 512; y += 64) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(256, y + 64);
        ctx.lineTo(256, y + 92);
        ctx.lineTo(0, y + 28);
        ctx.closePath();
        ctx.fill();
    }
    ctx.fillStyle = 'rgba(212, 218, 226, 0.72)';
    ctx.fillRect(0, 0, 14, 256);
    ctx.fillRect(242, 0, 14, 256);
    const tex = new THREE.CanvasTexture(cvs);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = maxAniso;
    return tex;
}

export function createScoringPylonTexture(maxAniso) {
    const cvs = createCanvas2D(256, 1024);
    if (!cvs) return new THREE.DataTexture(new Uint8Array([18, 22, 30, 255]), 1, 1, THREE.RGBAFormat);
    const ctx = cvs.getContext('2d');
    ctx.fillStyle = '#0c0f16';
    ctx.fillRect(0, 0, 256, 1024);
    ctx.fillStyle = '#dc2626';
    ctx.fillRect(0, 0, 256, 92);
    ctx.fillStyle = '#f8fafc';
    ctx.font = '900 42px Inter, Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('APEX GT', 128, 60);

    const rows = [
        ['1', 'VANCE', '#1d4ed8'],
        ['2', 'ROSTOVA', '#eab308'],
        ['3', 'SATO', '#10b981'],
        ['4', 'MERCER', '#e2e8f0'],
        ['5', 'PLAYER', '#dc2626']
    ];
    for (let i = 0; i < rows.length; i++) {
        const y = 130 + i * 165;
        ctx.fillStyle = '#151a24';
        ctx.fillRect(14, y, 228, 140);
        ctx.fillStyle = rows[i][2];
        ctx.fillRect(14, y, 16, 140);
        ctx.fillStyle = '#f8fafc';
        ctx.font = '900 54px "JetBrains Mono", monospace';
        ctx.textAlign = 'left';
        ctx.fillText(rows[i][0], 44, y + 66);
        ctx.fillStyle = '#cbd5e1';
        ctx.font = '700 28px Inter, Arial, sans-serif';
        ctx.fillText(rows[i][1], 44, y + 114);
    }

    const tex = new THREE.CanvasTexture(cvs);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = maxAniso;
    return tex;
}

export function createBridgeBannerTexture(maxAniso) {
    const cvs = createCanvas2D(1024, 256);
    if (!cvs) return new THREE.DataTexture(new Uint8Array([20, 24, 32, 255]), 1, 1, THREE.RGBAFormat);
    const ctx = cvs.getContext('2d');
    ctx.fillStyle = '#11151d';
    ctx.fillRect(0, 0, 1024, 256);
    ctx.fillStyle = '#facc15';
    ctx.fillRect(0, 0, 1024, 18);
    ctx.fillStyle = '#dc2626';
    ctx.fillRect(0, 238, 1024, 18);
    ctx.fillStyle = '#facc15';
    ctx.font = '900 50px Inter, Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('PIRELLI  \u2022  APEX SOVEREIGN', 512, 130, 900);
    ctx.fillStyle = '#cbd5e1';
    ctx.font = '700 26px "JetBrains Mono", monospace';
    ctx.fillText('P ZERO MOTORSPORT CIRCUIT BRIDGE', 512, 194, 900);
    const tex = new THREE.CanvasTexture(cvs);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = maxAniso;
    return tex;
}

export function createSmokeSpriteTexture() {
    const size = 128;
    const cvs = createCanvas2D(size, size);
    if (!cvs) return new THREE.DataTexture(new Uint8Array([220, 220, 220, 140]), 1, 1, THREE.RGBAFormat);
    const ctx = cvs.getContext('2d');
    const img = ctx.createImageData(size, size);
    const data = img.data;
    // Layered organic fBm wispy vapor/spray cloud (ZERO hard round polka-dot circle!)
    const hash2 = (ix, iy) => {
        const s = Math.sin(ix * 127.1 + iy * 311.7) * 43758.5453123;
        return s - Math.floor(s);
    };
    const vnoise = (x, y) => {
        const ix = Math.floor(x); const iy = Math.floor(y);
        const fx = x - ix; const fy = y - iy;
        const ux = fx * fx * (3 - 2 * fx);
        const uy = fy * fy * (3 - 2 * fy);
        const a = hash2(ix, iy); const b = hash2(ix + 1, iy);
        const c = hash2(ix, iy + 1); const d = hash2(ix + 1, iy + 1);
        return (a + (b - a) * ux) + ((c - a) + (a - b - c + d) * ux) * uy;
    };
    const fbm = (x, y) => (
        0.52 * vnoise(x, y) +
        0.28 * vnoise(x * 2.08 + 5.2, y * 2.08 + 1.3) +
        0.20 * vnoise(x * 4.12 + 2.1, y * 4.12 + 7.7)
    );
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const nx = (x / size) * 2.0 - 1.0;
            const ny = (y / size) * 2.0 - 1.0;
            const dist = Math.hypot(nx * 0.92, ny * 1.08);
            const n = fbm((x / size) * 4.6 + 1.4, (y / size) * 4.6 + 3.1);
            const warpedDist = dist + (n - 0.5) * 0.62;
            const alpha = clamp(1.0 - Math.pow(Math.max(0.0, warpedDist), 1.35), 0.0, 1.0);
            const wispy = alpha * alpha * (0.58 + 0.52 * n);
            const shade = Math.round(218 + 32 * n);
            const idx = (y * size + x) * 4;
            data[idx] = shade;
            data[idx + 1] = Math.min(255, shade + 2);
            data[idx + 2] = Math.min(255, shade + 6);
            data[idx + 3] = Math.round(clamp(wispy, 0.0, 1.0) * 165);
        }
    }
    ctx.putImageData(img, 0, 0);
    const tex = new THREE.CanvasTexture(cvs);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
}

/**
 * Paints an ascending Mediterranean cypress frond spray onto a 2D canvas as a clean
 * fallback in case `cypress_cluster_diff.png` has not been generated yet.
 */
function createCypressClusterCanvas(size = 256) {
    const cvs = createCanvas2D(size, size);
    if (!cvs) return null;
    const ctx = cvs.getContext('2d');
    ctx.clearRect(0, 0, size, size);
    const imgData = ctx.getImageData(0, 0, size, size);
    for (let p = 0; p < imgData.data.length; p += 4) {
        imgData.data[p] = 24;
        imgData.data[p + 1] = 48;
        imgData.data[p + 2] = 22;
        imgData.data[p + 3] = 0;
    }
    ctx.putImageData(imgData, 0, 0);

    const cx = size * 0.5;
    const cy = size * 0.52;
    const shoots = 14;
    ctx.lineCap = 'round';
    for (let s = 0; s < shoots; s++) {
        const ang = -Math.PI * 0.5 + (s / (shoots - 1) - 0.5) * 2.15;
        const len = size * (0.30 + seededRand(s * 19.3) * 0.14);
        const ex = cx + Math.cos(ang) * len;
        const ey = cy + Math.sin(ang) * len;

        ctx.strokeStyle = '#2a2218';
        ctx.lineWidth = 3.2;
        ctx.beginPath();
        ctx.moveTo(cx, cy + size * 0.12);
        ctx.lineTo(ex, ey);
        ctx.stroke();

        for (let k = 1; k <= 16; k++) {
            const t = k / 16;
            const px = cx + (ex - cx) * t;
            const py = cy + size * 0.10 + (ey - cy - size * 0.10) * t;
            for (const side of [-1, 1]) {
                const sd = s * 67 + k * 13 + (side > 0 ? 5 : 1);
                const fAng = ang + side * (0.42 + seededRand(sd) * 0.25);
                const fLen = size * (0.065 + (1.0 - t * 0.45) * 0.065);
                ctx.strokeStyle = t < 0.35 ? '#142815' : (t < 0.72 ? '#23441e' : '#365928');
                ctx.lineWidth = 3.4;
                ctx.beginPath();
                ctx.moveTo(px, py);
                ctx.lineTo(px + Math.cos(fAng) * fLen, py + Math.sin(fAng) * fLen);
                ctx.stroke();
            }
        }
    }
    return cvs;
}

/**
 * Loads a botanical alpha-cutout foliage cluster PNG (`ClampToEdgeWrapping`) with
 * safe Node fallback and browser error recovery so quads never render solid-white.
 */
export function loadFoliageClusterTexture(texLoader, url, maxAniso, fallbackKind = 'cypress', opts = {}) {
    let tex;
    if (isBrowserDomAvailable() && texLoader) {
        tex = texLoader.load(
            url,
            undefined,
            undefined,
            () => {
                const cvs = createCypressClusterCanvas(256);
                if (cvs) {
                    tex.image = cvs;
                    tex.needsUpdate = true;
                }
            }
        );
    } else {
        const data = fallbackKind === 'oak'
            ? new Uint8Array([46, 84, 34, 255])
            : (fallbackKind === 'pine' ? new Uint8Array([36, 72, 28, 255]) : new Uint8Array([28, 56, 25, 255]));
        tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
        tex.needsUpdate = true;
    }
    tex.colorSpace = THREE.SRGBColorSpace;
    if (opts.wrapRepeat) {
        tex.wrapS = THREE.RepeatWrapping;
        tex.wrapT = THREE.RepeatWrapping;
    } else {
        tex.wrapS = THREE.ClampToEdgeWrapping;
        tex.wrapT = THREE.ClampToEdgeWrapping;
    }
    tex.anisotropy = maxAniso;
    return tex;
}

/**
 * Semantic 128x128 RGBA fallback atlas matching the `applyCrowdShader` Alpha mask protocol:
 * Alpha = 255 ONLY on tintable garments/caps (`v < 0.24`), Alpha = 0 on skin/hair/pants/boots/helmet/phone.
 */
export function createCrowdSemanticFallbackAtlas() {
    const w = 128;
    const h = 128;
    const data = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) {
        const v = (y + 0.5) / h;
        for (let x = 0; x < w; x++) {
            const u = (x + 0.5) / w;
            let r = 232;
            let g = 232;
            let b = 232;
            let a = 0;
            if (v < 0.24) {
                const shade = Math.round(220 + 28 * (1.0 - v / 0.24));
                r = shade;
                g = shade;
                b = shade;
                a = 255;
            } else if (v < 0.46) {
                r = 212; g = 162; b = 126; a = 0;
            } else if (v < 0.66) {
                r = 42; g = 49; b = 62; a = 0;
            } else if (v < 0.84) {
                if (u < 0.48) { r = 48; g = 34; b = 24; a = 0; }
                else { r = 22; g = 25; b = 30; a = 0; }
            } else {
                if (u < 0.48) { r = 238; g = 242; b = 246; a = 0; }
                else { r = 175; g = 222; b = 255; a = 0; }
            }
            const idx = (y * w + x) * 4;
            data[idx] = r;
            data[idx + 1] = g;
            data[idx + 2] = b;
            data[idx + 3] = a;
        }
    }
    const tex = new THREE.DataTexture(data, w, h, THREE.RGBAFormat);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.flipY = false;
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.LinearFilter;
    tex.needsUpdate = true;
    return tex;
}

/** Corrugated W-beam galvanized Armco steel barrier (diff / normal / roughness) — eliminates flat Sunset laser reflection! */
export function createArmcoWBeamTextures(aniso = 8) {
    const w = 512;
    const h = 128;
    const cDiff = createCanvas2D(w, h);
    const cNor = createCanvas2D(w, h);
    const cRough = createCanvas2D(w, h);
    if (!cDiff || !cNor || !cRough) {
        return {
            map: makeFallbackTex(166, 174, 184, 255, true),
            normalMap: makeFallbackTex(128, 128, 255),
            roughnessMap: makeFallbackTex(148, 148, 148)
        };
    }
    const dCtx = cDiff.getContext('2d');
    const nCtx = cNor.getContext('2d');
    const rCtx = cRough.getContext('2d');

    const dImg = dCtx.createImageData(w, h);
    const nImg = nCtx.createImageData(w, h);
    const rImg = rCtx.createImageData(w, h);

    for (let y = 0; y < h; y++) {
        const v = y / (h - 1);
        // Classic European FIA W-beam profile: two protruding rounded ridges & deep center valley
        const wProf = Math.sin(v * Math.PI * 2.0 - Math.PI * 0.5) * 0.5 + 0.5;
        const wSlope = Math.cos(v * Math.PI * 2.0 - Math.PI * 0.5);
        const ridgeTop = Math.exp(-Math.pow((v - 0.24) / 0.14, 2.0));
        const ridgeBot = Math.exp(-Math.pow((v - 0.76) / 0.14, 2.0));
        const valley = Math.exp(-Math.pow((v - 0.50) / 0.11, 2.0));
        const nyRaw = (wSlope * 0.75 + (v < 0.5 ? -1 : 1) * valley * 0.28);
        const grime = Math.pow(Math.max(0, v - 0.55) / 0.45, 1.8) * 0.24;

        for (let x = 0; x < w; x++) {
            const spangle = seededRand(Math.floor(x / 3) * 13.7 + Math.floor(y / 3) * 29.1) * 0.10 - 0.05;
            const micro = seededRand(x * 1.9 + y * 5.7) * 0.04;
            const splice = (x < 6 || x > w - 6 || Math.abs(x - w * 0.5) < 3) ? -0.14 : 0.0;
            // Subtle bolt heads along valley & ridges at splice seams
            const bolt = (Math.abs(x - w * 0.5) < 8 || x < 12 || x > w - 12)
                && (Math.abs(v - 0.50) < 0.06 || Math.abs(v - 0.24) < 0.05 || Math.abs(v - 0.76) < 0.05);

            const shade = clamp(0.62 + (ridgeTop + ridgeBot) * 0.16 - valley * 0.22 + spangle + splice - grime + (bolt ? -0.18 : 0), 0.26, 0.88);
            const r = Math.round(clamp(shade * 212, 0, 255));
            const g = Math.round(clamp(shade * 219 + (grime * 8), 0, 255));
            const b = Math.round(clamp(shade * 228 - (grime * 18), 0, 255));

            const nx = Math.round(clamp(128 + (splice !== 0 ? (x % w < w / 2 ? -42 : 42) : (bolt ? 18 : 0)), 0, 255));
            const ny = Math.round(clamp(128 + nyRaw * 112 + (spangle * 16), 0, 255));
            const roughVal = Math.round(clamp((0.52 + valley * 0.14 + grime * 0.35 + spangle * 0.8 + micro) * 255, 118, 225));

            const idx = (y * w + x) * 4;
            dImg.data[idx] = r; dImg.data[idx + 1] = g; dImg.data[idx + 2] = b; dImg.data[idx + 3] = 255;
            nImg.data[idx] = nx; nImg.data[idx + 1] = ny; nImg.data[idx + 2] = 224; nImg.data[idx + 3] = 255;
            rImg.data[idx] = roughVal; rImg.data[idx + 1] = roughVal; rImg.data[idx + 2] = roughVal; rImg.data[idx + 3] = 255;
        }
    }
    dCtx.putImageData(dImg, 0, 0);
    nCtx.putImageData(nImg, 0, 0);
    rCtx.putImageData(rImg, 0, 0);

    const map = new THREE.CanvasTexture(cDiff);
    map.colorSpace = THREE.SRGBColorSpace;
    const normalMap = new THREE.CanvasTexture(cNor);
    const roughnessMap = new THREE.CanvasTexture(cRough);
    for (const t of [map, normalMap, roughnessMap]) {
        t.wrapS = THREE.RepeatWrapping;
        t.wrapT = THREE.ClampToEdgeWrapping;
        t.anisotropy = aniso;
    }
    return { map, normalMap, roughnessMap };
}

/** Architectural precast concrete panel texture with tie-rod dimples & joint seams. */
export function createConcretePanelTextures(aniso = 8) {
    const s = 256;
    const cDiff = createCanvas2D(s, s);
    const cNor = createCanvas2D(s, s);
    if (!cDiff || !cNor) {
        return { map: makeFallbackTex(165, 172, 180, 255, true), normalMap: makeFallbackTex(128, 128, 255) };
    }
    const dCtx = cDiff.getContext('2d');
    const nCtx = cNor.getContext('2d');
    dCtx.fillStyle = '#aeb6bf';
    dCtx.fillRect(0, 0, s, s);
    nCtx.fillStyle = '#8080ff';
    nCtx.fillRect(0, 0, s, s);

    // Subtle concrete mottling & vertical rain staining
    for (let i = 0; i < 1100; i++) {
        const px = seededRand(i * 3.1) * s;
        const py = seededRand(i * 5.7) * s;
        const rad = 1 + seededRand(i * 9.3) * 5.5;
        const v = 152 + Math.round((seededRand(i * 11.1) - 0.5) * 34);
        dCtx.fillStyle = `rgba(${v},${v + 2},${v + 5},0.22)`;
        dCtx.fillRect(px, py, rad, rad);
    }
    for (let sx = 0; sx < s; sx += 18) {
        const grad = dCtx.createLinearGradient(sx, 0, sx, s * 0.65);
        grad.addColorStop(0, 'rgba(70,76,84,0.22)');
        grad.addColorStop(1, 'rgba(70,76,84,0.0)');
        dCtx.fillStyle = grad;
        dCtx.fillRect(sx, 0, 4 + seededRand(sx) * 7, s * 0.65);
    }
    // Expansion joints & tie-rod dimples
    dCtx.strokeStyle = 'rgba(62,68,76,0.58)';
    dCtx.lineWidth = 3;
    nCtx.strokeStyle = '#6060e0';
    nCtx.lineWidth = 3;
    for (const pos of [0, 128]) {
        dCtx.beginPath(); dCtx.moveTo(pos, 0); dCtx.lineTo(pos, s); dCtx.stroke();
        dCtx.beginPath(); dCtx.moveTo(0, pos); dCtx.lineTo(s, pos); dCtx.stroke();
        nCtx.beginPath(); nCtx.moveTo(pos, 0); nCtx.lineTo(pos, s); nCtx.stroke();
        nCtx.beginPath(); nCtx.moveTo(0, pos); nCtx.lineTo(s, pos); nCtx.stroke();
    }
    for (const hx of [28, 100, 156, 228]) {
        for (const hy of [28, 100, 156, 228]) {
            dCtx.fillStyle = 'rgba(54,60,68,0.52)';
            dCtx.beginPath(); dCtx.arc(hx, hy, 2.5, 0, Math.PI * 2); dCtx.fill();
            nCtx.fillStyle = '#5050d0';
            nCtx.beginPath(); nCtx.arc(hx, hy, 2.8, 0, Math.PI * 2); nCtx.fill();
        }
    }
    const map = new THREE.CanvasTexture(cDiff);
    map.colorSpace = THREE.SRGBColorSpace;
    const normalMap = new THREE.CanvasTexture(cNor);
    for (const t of [map, normalMap]) {
        t.wrapS = THREE.RepeatWrapping;
        t.wrapT = THREE.RepeatWrapping;
        t.anisotropy = aniso;
    }
    return { map, normalMap };
}

/** Warm architectural mullion-glass hospitality glazing for VIP lounges & press boxes. */
export function createVipGlassInteriorTexture(aniso = 8) {
    const w = 512;
    const h = 192;
    const c = createCanvas2D(w, h);
    if (!c) return makeFallbackTex(40, 48, 60, 255, true);
    const ctx = c.getContext('2d');
    const bg = ctx.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0.0, '#101826');
    bg.addColorStop(0.28, '#282d38');
    bg.addColorStop(0.55, '#4b3b2d');
    bg.addColorStop(0.82, '#22232c');
    bg.addColorStop(1.0, '#0f131b');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // Subtle warm ceiling light coves + interior silhouettes (no solid blinding white slab!)
    for (let bx = 0; bx < 8; bx++) {
        const x0 = bx * 64 + 6;
        const lit = seededRand(bx * 17.3) > 0.14;
        if (lit) {
            const cove = ctx.createLinearGradient(0, 14, 0, 108);
            cove.addColorStop(0, 'rgba(255,214,158,0.68)');
            cove.addColorStop(0.32, 'rgba(255,190,120,0.28)');
            cove.addColorStop(1, 'rgba(180,120,70,0.0)');
            ctx.fillStyle = cove;
            ctx.fillRect(x0, 14, 52, 98);
            // Recessed warm pendant lamp bar
            ctx.fillStyle = 'rgba(255,232,190,0.85)';
            ctx.fillRect(x0 + 12, 22, 28, 5);
            // Lounge table / silhouetted guests
            ctx.fillStyle = 'rgba(14,18,24,0.82)';
            ctx.fillRect(x0 + 14, 134, 24, 34);
            ctx.beginPath(); ctx.arc(x0 + 18, 122, 5.5, 0, Math.PI * 2); ctx.fill();
            ctx.beginPath(); ctx.arc(x0 + 36, 124, 5.0, 0, Math.PI * 2); ctx.fill();
        }
    }
    // Crisp dark architectural window mullions & horizontal transoms
    ctx.fillStyle = '#0e131b';
    for (let mx = 0; mx <= w; mx += 64) {
        ctx.fillRect(mx - 3, 0, 6, h);
    }
    ctx.fillRect(0, 0, w, 10);
    ctx.fillRect(0, 96, w, 5);
    ctx.fillRect(0, h - 14, w, 14);

    // Subtle diagonal glass sky sheen
    ctx.fillStyle = 'rgba(180,210,245,0.08)';
    for (let sx = 0; sx < w; sx += 128) {
        ctx.beginPath();
        ctx.moveTo(sx + 10, 0); ctx.lineTo(sx + 38, 0);
        ctx.lineTo(sx + 12, h); ctx.lineTo(sx - 10, h);
        ctx.closePath(); ctx.fill();
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.anisotropy = aniso;
    return tex;
}

/** Crisp motorsport telemetry timing perch monitor display. */
export function createPitWallScreenTexture(aniso = 8) {
    const w = 256;
    const h = 128;
    const c = createCanvas2D(w, h);
    if (!c) return makeFallbackTex(20, 30, 40, 255, true);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#090e16';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 4;
    ctx.strokeRect(2, 2, w - 4, h - 4);
    ctx.fillStyle = '#dc2626';
    ctx.fillRect(10, 10, 74, 14);
    ctx.fillStyle = '#f8fafc';
    ctx.font = 'bold 10px monospace';
    ctx.fillText('LIVE TIMING', 15, 21);
    const colors = ['#22c55e', '#facc15', '#38bdf8', '#a855f7', '#22c55e', '#e2e8f0'];
    for (let i = 0; i < 6; i++) {
        const y = 34 + i * 14;
        ctx.fillStyle = '#94a3b8';
        ctx.fillText(`P${i + 1}`, 12, y + 8);
        ctx.fillStyle = colors[i];
        ctx.fillRect(36, y + 2, 48 + (i * 19) % 85, 6);
        ctx.fillStyle = '#e2e8f0';
        ctx.fillText(`1:${26 + (i % 3)}.${(142 + i * 193) % 999}`, 182, y + 8);
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = aniso;
    return tex;
}

/** Authentic Italian Autodromo corner name marker board. */
export function createCornerNameBoardTexture(label, numLabel, aniso = 8) {
    const w = 512;
    const h = 128;
    const c = createCanvas2D(w, h);
    if (!c) return makeFallbackTex(24, 30, 38, 255, true);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#141923';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#b91c1c';
    ctx.fillRect(0, 0, 118, h);
    ctx.fillStyle = '#16a34a';
    ctx.fillRect(118, 0, 8, h);
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(126, 0, 8, h);
    ctx.fillStyle = '#dc2626';
    ctx.fillRect(134, 0, 8, h);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 52px Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(numLabel, 59, h * 0.5 + 2);
    ctx.textAlign = 'left';
    ctx.font = 'bold 40px Arial, sans-serif';
    ctx.fillStyle = '#e2e8f0';
    ctx.fillText(label, 162, h * 0.5 + 2);
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 6;
    ctx.strokeRect(3, 3, w - 6, h - 6);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = aniso;
    return tex;
}

/** Rich 512x512 raked FIA river-pebble gravel trap texture (golden-ochre stones, combed rake furrows, subtle tire-groove depth). */
export function createRakedGravelTextures(aniso = 8) {
    const s = 512;
    const cDiff = createCanvas2D(s, s);
    const cNor = createCanvas2D(s, s);
    if (!cDiff || !cNor) {
        return { map: makeFallbackTex(178, 156, 122, 255, true), normalMap: makeFallbackTex(128, 128, 255) };
    }
    const dCtx = cDiff.getContext('2d');
    const nCtx = cNor.getContext('2d');
    const dImg = dCtx.createImageData(s, s);
    const nImg = nCtx.createImageData(s, s);
    for (let y = 0; y < s; y++) {
        for (let x = 0; x < s; x++) {
            const grooveFreq = (x / s) * Math.PI * 36.0;
            const groove = Math.sin(grooveFreq);
            const microVar = Math.sin((y / s) * Math.PI * 6.0 + x * 0.03) * 0.05;
            const coarse = (seededRand(Math.floor(x / 3) * 11.7 + Math.floor(y / 3) * 23.3) - 0.5) * 0.24;
            const pebble = (seededRand(x * 7.3 + y * 19.7) - 0.5) * 0.22;
            const lum = clamp(0.80 + groove * 0.13 + coarse + pebble * 0.6 + microVar, 0.44, 1.04);
            const warm = seededRand(Math.floor(x / 4) * 5.1 + Math.floor(y / 4) * 9.7) * 0.14 - 0.07;
            const idx = (y * s + x) * 4;
            dImg.data[idx] = Math.round(clamp(lum * (212 + warm * 90), 0, 255));
            dImg.data[idx + 1] = Math.round(clamp(lum * (186 + warm * 45), 0, 255));
            dImg.data[idx + 2] = Math.round(clamp(lum * (142 - warm * 35), 0, 255));
            dImg.data[idx + 3] = 255;
            const nx = Math.round(clamp(128 + Math.cos(grooveFreq) * 78 + (coarse + pebble) * 84, 0, 255));
            const ny = Math.round(clamp(128 + (seededRand(x * 13.1 + y * 3.7) - 0.5) * 56, 0, 255));
            nImg.data[idx] = nx; nImg.data[idx + 1] = ny; nImg.data[idx + 2] = 216; nImg.data[idx + 3] = 255;
        }
    }
    dCtx.putImageData(dImg, 0, 0);
    nCtx.putImageData(nImg, 0, 0);
    const map = new THREE.CanvasTexture(cDiff);
    map.colorSpace = THREE.SRGBColorSpace;
    const normalMap = new THREE.CanvasTexture(cNor);
    for (const t of [map, normalMap]) {
        t.wrapS = THREE.RepeatWrapping;
        t.wrapT = THREE.RepeatWrapping;
        t.repeat.set(8, 8);
        t.anisotropy = aniso;
    }
    return { map, normalMap };
}

/** Scrolling outdoor motorsport LED perimeter ticker texture (grounded colors, zero neon slop). */
export function createLedTickerTexture(aniso = 8) {
    const w = 1024;
    const h = 64;
    const c = createCanvas2D(w, h);
    if (!c) return makeFallbackTex(26, 28, 34, 255, true);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#0e1116';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#b91c1c';
    ctx.fillRect(0, 0, w, 6);
    ctx.fillRect(0, h - 6, w, 6);
    ctx.font = 'bold 30px Arial, sans-serif';
    ctx.textBaseline = 'middle';
    const items = [
        ['APEX SOVEREIGN GT', '#f1f5f9'],
        ['•', '#b91c1c'],
        ['PIRELLI P ZERO', '#facc15'],
        ['•', '#16a34a'],
        ['BREMBO CARBON', '#e2e8f0'],
        ['•', '#b91c1c'],
        ['AUTODROMO DI APEX', '#f1f5f9'],
        ['•', '#facc15']
    ];
    let x = 22;
    for (const [txt, col] of items) {
        ctx.fillStyle = col;
        ctx.fillText(txt, x, h * 0.5 + 1);
        x += ctx.measureText(txt).width + 26;
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.anisotropy = aniso;
    return tex;
}

/** Soft radial AO contact shadow disc under tree trunks (grounds trees cleanly into meadow). */
export function createContactAoDiscTexture() {
    const s = 128;
    const c = createCanvas2D(s, s);
    if (!c) return makeFallbackTex(0, 0, 0, 128);
    const ctx = c.getContext('2d');
    const g = ctx.createRadialGradient(s / 2, s / 2, s * 0.04, s / 2, s / 2, s * 0.5);
    g.addColorStop(0.0, 'rgba(6,10,6,0.58)');
    g.addColorStop(0.55, 'rgba(8,14,8,0.28)');
    g.addColorStop(1.0, 'rgba(8,14,8,0.0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, s, s);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.NoColorSpace;
    return tex;
}

/** Soft radial point-sprite texture for distant night stadium camera flashes. */
export function createCameraFlashTexture() {
    const s = 64;
    const c = createCanvas2D(s, s);
    if (!c) return makeFallbackTex(255, 255, 255, 255, true);
    const ctx = c.getContext('2d');
    const g = ctx.createRadialGradient(s / 2, s / 2, 1, s / 2, s / 2, s / 2);
    g.addColorStop(0.0, 'rgba(255,255,255,1.0)');
    g.addColorStop(0.28, 'rgba(225,240,255,0.75)');
    g.addColorStop(0.65, 'rgba(180,210,255,0.18)');
    g.addColorStop(1.0, 'rgba(180,210,255,0.0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, s, s);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
}
