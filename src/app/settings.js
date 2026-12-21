/**
 * @file src/app/settings.js
 * @description Hardware GPU tier classification, graphics preset normalization
 * (single source of truth), URL override parsing, and localStorage persistence.
 */

import { GRAPHICS_PRESETS } from '../core/constants.js';
import { clamp } from '../core/math.js';

export const QUALITY_CYCLE = Object.freeze(['auto', 'overdrive', 'god', 'ultra', 'high', 'medium', 'low', 'potato']);
export const TIER_ORDER = Object.freeze(['potato', 'low', 'medium', 'high', 'ultra', 'god', 'overdrive']);
export const QUALITY_STORAGE_KEY = 'apex_sovereign_quality';
export const SETTINGS_STORAGE_KEY = 'apex_sovereign_settings_v2';

export function readInitialSavedSettings() {
    let parsed = null;
    let urlQuality = null;
    let urlGpu = null;
    try {
        const params = new URLSearchParams(window.location.search);
        const qParam = String(params.get('quality') || '').toLowerCase();
        if (QUALITY_CYCLE.includes(qParam)) urlQuality = qParam;
        const gParam = String(params.get('gpu') || '').toLowerCase();
        if (gParam === 'low' || gParam === 'low-power' || gParam === 'igpu') urlGpu = 'low-power';
        else if (gParam === 'high' || gParam === 'high-performance' || gParam === 'dgpu') urlGpu = 'high-performance';

        const rawV2 = window.localStorage?.getItem(SETTINGS_STORAGE_KEY);
        if (rawV2) {
            const obj = JSON.parse(rawV2);
            if (obj && typeof obj === 'object') parsed = obj;
        } else {
            const legacy = String(window.localStorage?.getItem(QUALITY_STORAGE_KEY) || '').toLowerCase();
            if (QUALITY_CYCLE.includes(legacy)) parsed = { mode: legacy };
        }
    } catch {
        // Ignore private-browsing or corrupt storage restrictions
    }

    const gpuPreference = urlGpu
        || (parsed && (parsed.gpuPreference === 'low-power' || parsed.gpuPreference === 'high-performance') ? parsed.gpuPreference : 'high-performance');
    return { parsed, urlQuality, gpuPreference };
}

export function classifyHardwareTier(adapterLabel) {
    const ua = typeof navigator !== 'undefined' ? String(navigator.userAgent || '') : '';
    const cores = typeof navigator !== 'undefined' && typeof navigator.hardwareConcurrency === 'number'
        ? navigator.hardwareConcurrency
        : 8;
    const ramGb = typeof navigator !== 'undefined' && typeof navigator.deviceMemory === 'number'
        ? navigator.deviceMemory
        : 8;
    const raw = String(adapterLabel || '');

    if (/swiftshader|llvmpipe|basic render|warp/i.test(raw) || cores <= 2 || ramGb <= 2) {
        return 'potato';
    }
    if (
        /Android|iPhone|iPad|iPod|Mobile/i.test(ua) ||
        /intel.*(uhd|hd graphics)/i.test(raw) ||
        cores <= 4 ||
        ramGb <= 4
    ) {
        return 'low';
    }
    if (/rtx\s*(40[89]0|50[89]0)|radeon\s*rx\s*(7900|90[789]0)|apple m[3-9].*(max|ultra)/i.test(raw)) {
        return 'god';
    }
    if (/rtx\s*(30|40|50)\d\d|radeon\s*rx\s*(6[7-9]|7[7-9]|8|9)\d\d|apple m[3-9].*(pro|max|ultra)/i.test(raw)) {
        return 'ultra';
    }
    if (/nvidia|geforce|\brtx\b|gtx\s*(16|20|10[6-8])|radeon\s*rx|apple m[1-9]/i.test(raw)) {
        return 'high';
    }
    return 'medium';
}

export function normalizeSettings(raw, fallbackTier = 'medium', gpuPreference = 'high-performance') {
    const base = raw && typeof raw === 'object' ? raw : {};
    const tier = GRAPHICS_PRESETS[base.tier] ? base.tier : (GRAPHICS_PRESETS[fallbackTier] ? fallbackTier : 'medium');
    const mode = typeof base.mode === 'string' ? base.mode : 'auto';
    const bloom = Boolean(base.bloom);
    const smaa = Boolean(base.smaa);
    const speedFx = Boolean(base.speedFx);
    const cinemaGrade = Boolean(base.cinemaGrade);
    const realtimeReflections = Boolean(base.realtimeReflections);
    const roadReflections = Boolean(base.roadReflections);
    const grassDensity = clamp(typeof base.grassDensity === 'number' ? base.grassDensity : 0.5, 0.0, 1.0);
    const postMode = (!bloom && !smaa && !speedFx && !cinemaGrade) ? 'direct' : 'full';
    const reqShadow = typeof base.shadowSize === 'number'
        ? base.shadowSize
        : (typeof base.shadowMapSize === 'number' ? base.shadowMapSize : (base.shadows ? 1024 : 0));
    const shadows = Boolean(base.shadows) && reqShadow >= 256;
    const shadowSize = shadows ? Math.round(reqShadow) : 0;
    const treeDensity = clamp(typeof base.treeDensity === 'number' ? base.treeDensity : 1.0, 0.0, 1.0);

    const liveMirrors = (base.liveMirrors === 'off' || base.liveMirrors === 'high' || base.liveMirrors === 'ultra')
        ? base.liveMirrors
        : (tier === 'potato' || tier === 'low' ? 'off' : (tier === 'overdrive' ? 'ultra' : 'high'));
    const rainQuality = (base.rainQuality === 'low' || base.rainQuality === 'medium' || base.rainQuality === 'high' || base.rainQuality === 'ultra')
        ? base.rainQuality
        : (tier === 'overdrive' ? 'ultra' : (tier === 'potato' || tier === 'low' ? 'low' : (tier === 'medium' ? 'medium' : 'high')));
    const cubeSize = (base.cubeSize === 512 || tier === 'overdrive') ? 512 : 256;
    const planarScale = clamp(typeof base.planarScale === 'number' ? base.planarScale : (tier === 'overdrive' ? 0.72 : 0.40), 0.30, 0.75);

    return {
        ...base,
        mode,
        tier,
        dpr: clamp(typeof base.dpr === 'number' ? base.dpr : (base.maxDpr || 1.0), 0.5, 2.0),
        minDpr: typeof base.minDpr === 'number' ? base.minDpr : 0.5,
        maxDpr: typeof base.maxDpr === 'number' ? base.maxDpr : 2.0,
        dynamicRes: Boolean(base.dynamicRes),
        bloom,
        smaa,
        speedFx,
        cinemaGrade,
        realtimeReflections,
        cubeSize,
        roadReflections,
        planarScale,
        liveMirrors,
        rainQuality,
        grassDensity,
        postMode,
        shadows,
        shadowSize: clamp(shadowSize, 0, 4096),
        shadowMapSize: clamp(shadowSize, 0, 4096),
        shadowRateHz: clamp(Math.round(typeof base.shadowRateHz === 'number' ? base.shadowRateHz : 30), 10, 60),
        treeDensity,
        treeOuterVisible: Boolean(base.treeOuterVisible) && treeDensity > 0.001,
        crowdDensity: clamp(typeof base.crowdDensity === 'number' ? base.crowdDensity : 1.0, 0.0, 1.0),
        crowdDrawDist: typeof base.crowdDrawDist === 'number' ? Math.max(0, base.crowdDrawDist) : 220,
        aiCount: Math.round(clamp(typeof base.aiCount === 'number' ? base.aiCount : 4, 0, 4)),
        rainScale: clamp(typeof base.rainScale === 'number' ? base.rainScale : 1.0, 0.15, 1.8),
        cameraFar: clamp(Math.round(typeof base.cameraFar === 'number' ? base.cameraFar : 1600), 600, 2600),
        fpsCap: Math.round(clamp(typeof base.fpsCap === 'number' ? base.fpsCap : 60, 0, 240)),
        cpuMode: base.cpuMode === 'eco' ? 'eco' : 'full',
        cockpitHudHz: Math.round(clamp(typeof base.cockpitHudHz === 'number' ? base.cockpitHudHz : 20, 0, 60)),
        gpuPreference
    };
}

export function buildSettingsFromPreset(tierKey, modeKey = 'auto', gpuPref = 'high-performance') {
    const resolvedTier = GRAPHICS_PRESETS[tierKey] ? tierKey : 'medium';
    const p = GRAPHICS_PRESETS[resolvedTier];
    return normalizeSettings({
        ...p,
        mode: modeKey,
        tier: resolvedTier,
        dpr: p.dpr ?? p.maxDpr ?? 1.0,
        dynamicRes: modeKey === 'auto' ? true : Boolean(p.dynamicRes)
    }, resolvedTier, gpuPref);
}

export function resolveInitialSettings(adapterLabel, savedBoot) {
    const autoTier = classifyHardwareTier(adapterLabel);
    const gpuPref = savedBoot.gpuPreference;
    if (savedBoot.urlQuality) {
        const t = savedBoot.urlQuality === 'auto' ? autoTier : savedBoot.urlQuality;
        return buildSettingsFromPreset(t, savedBoot.urlQuality, gpuPref);
    }
    const stored = savedBoot.parsed;
    if (stored && stored.mode === 'custom') {
        const base = buildSettingsFromPreset(stored.tier || autoTier, 'custom', gpuPref);
        return normalizeSettings({ ...base, ...stored, mode: 'custom' }, autoTier, gpuPref);
    }
    if (stored && QUALITY_CYCLE.includes(stored.mode)) {
        const t = stored.mode === 'auto' ? autoTier : stored.mode;
        return buildSettingsFromPreset(t, stored.mode, gpuPref);
    }
    return buildSettingsFromPreset(autoTier, 'auto', gpuPref);
}

export function persistSettings(settings) {
    try {
        window.localStorage?.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
        if (QUALITY_CYCLE.includes(settings.mode)) {
            window.localStorage?.setItem(QUALITY_STORAGE_KEY, settings.mode);
        }
    } catch {
        // Ignore private-browsing storage restrictions
    }
}
