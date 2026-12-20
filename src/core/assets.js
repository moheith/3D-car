/**
 * @file src/core/assets.js
 * @description Shared DOM checks, canvas/texture helpers, and singleton-decoder GLTFLoader factory
 * (prevents spawning multiple redundant Draco WASM worker pools across subsystems).
 */

import * as THREE from '../../lib/three.module.min.js';
import { GLTFLoader } from '../../lib/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from '../../lib/addons/loaders/DRACOLoader.js';
import { MeshoptDecoder } from '../../lib/addons/libs/meshopt_decoder.module.js';

let _sharedDracoLoader = null;

/**
 * Checks whether browser DOM & Image APIs are available (false in headless Node tests).
 * @returns {boolean}
 */
export function isBrowserDomAvailable() {
    return typeof document !== 'undefined' && typeof Image !== 'undefined';
}

/**
 * Creates a 2D offscreen HTML canvas or returns null in headless environments.
 * @param {number} w
 * @param {number} h
 * @returns {HTMLCanvasElement|null}
 */
export function createCanvas2D(w, h) {
    if (!isBrowserDomAvailable()) return null;
    const cvs = document.createElement('canvas');
    cvs.width = w;
    cvs.height = h;
    return cvs;
}

/**
 * Creates a 1x1 solid RGBA fallback DataTexture for headless Node runs or missing canvases.
 * @param {number} r
 * @param {number} g
 * @param {number} b
 * @param {number} [a=255]
 * @param {boolean} [srgb=false]
 * @returns {THREE.DataTexture}
 */
export function makeFallbackTex(r, g, b, a = 255, srgb = false) {
    const t = new THREE.DataTexture(new Uint8Array([r, g, b, a]), 1, 1, THREE.RGBAFormat);
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    t.needsUpdate = true;
    return t;
}

/**
 * Loads a texture in browsers or substitutes a neutral 1x1 DataTexture in headless Node.
 * @param {THREE.TextureLoader|null} texLoader
 * @param {string} url
 * @param {Object} [opts={}]
 * @returns {THREE.Texture}
 */
export function loadTextureSafe(texLoader, url, opts = {}) {
    let tex;
    if (isBrowserDomAvailable() && texLoader) {
        tex = texLoader.load(url);
    } else {
        tex = makeFallbackTex(128, 128, 128, 255, false);
    }
    if (opts.srgb) tex.colorSpace = THREE.SRGBColorSpace;
    if (opts.wrapRepeat) {
        tex.wrapS = THREE.RepeatWrapping;
        tex.wrapT = THREE.RepeatWrapping;
    }
    if (opts.repeatX !== undefined && opts.repeatY !== undefined) {
        tex.repeat.set(opts.repeatX, opts.repeatY);
    }
    if (typeof opts.anisotropy === 'number') {
        tex.anisotropy = opts.anisotropy;
    }
    return tex;
}

/**
 * Returns a configured GLTFLoader reusing a single shared DRACOLoader WASM worker pool.
 * @returns {GLTFLoader}
 */
export function createSharedGLTFLoader() {
    const loader = new GLTFLoader();
    if (typeof DRACOLoader === 'function') {
        if (!_sharedDracoLoader) {
            _sharedDracoLoader = new DRACOLoader();
            _sharedDracoLoader.setDecoderPath('lib/addons/libs/draco/');
        }
        loader.setDRACOLoader(_sharedDracoLoader);
    }
    if (MeshoptDecoder) {
        loader.setMeshoptDecoder(MeshoptDecoder);
    }
    return loader;
}

/**
 * Loads a GLTF/GLB from a URL string or parses an ArrayBuffer / TypedArray directly.
 * @param {GLTFLoader} loader
 * @param {string|ArrayBuffer|ArrayBufferView} source
 * @returns {Promise<Object>}
 */
export async function loadGltfSource(loader, source) {
    if (source instanceof ArrayBuffer || ArrayBuffer.isView(source)) {
        const buf = source instanceof ArrayBuffer
            ? source
            : source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength);
        return loader.parseAsync(buf, '');
    }
    return loader.loadAsync(source);
}

/**
 * Disposes the shared DRACOLoader worker pool (used during full app teardown).
 */
export function disposeSharedDracoLoader() {
    if (_sharedDracoLoader && typeof _sharedDracoLoader.dispose === 'function') {
        _sharedDracoLoader.dispose();
        _sharedDracoLoader = null;
    }
}
