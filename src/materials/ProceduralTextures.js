import * as THREE from 'three';
import { RECIPES, synthesize } from './textureSynthesis.js';

const EXTRA = { translucency: 'translucencyMap', flow: 'flowMap' };

const MAX_WORKERS = 4;

/**
 * Matched texture sets: { map, normalMap, roughnessMap }, 1024 x 1024 unless SIZES names another size.
 * Washi adds translucencyMap and water adds flowMap. Do not spread those two sets into a material.
 * blossom, flora and vapor have only a map. The first two are cut-out sheets, so their edges do not repeat.
 */
export class ProceduralTextures {
  constructor(renderer) {
    this.anisotropy = renderer.capabilities.getMaxAnisotropy();
    this._sets = new Map();
    this.loadMs = 0;
  }

  /**
   * Builds the named sets on a small worker pool, slowest first, so the page never freezes.
   * onProgress(done, total) runs once for each set that finishes, always before load() resolves.
   */
  async load(names = Object.keys(RECIPES), onProgress = () => {}) {
    const start = performance.now();
    const queue = names.filter((name) => !this._sets.has(name));
    const size = Math.min(MAX_WORKERS, Math.max(2, (navigator.hardwareConcurrency || 4) - 1), queue.length);
    const total = queue.length;
    let done = 0;
    const finished = () => onProgress(++done, total);
    await Promise.all(Array.from({ length: size }, () => this._drain(queue, finished)));
    this.loadMs = performance.now() - start;
    return this;
  }

  _drain(queue, finished) {
    return new Promise((resolve, reject) => {
      const worker = new Worker(new URL('./texture.worker.js', import.meta.url), { type: 'module' });
      let name;
      const next = () => {
        name = queue.shift();
        if (name) worker.postMessage({ name });
        else { worker.terminate(); resolve(); }
      };
      worker.onmessage = ({ data }) => { this._sets.set(name, this._wrap(name, data)); next(); finished(); };
      worker.onerror = (event) => {
        worker.terminate();
        reject(new Error(`Texture ${name}: ${event.message || 'worker failed'}`));
      };
      next();
    });
  }

  /** Returns a loaded set at once. A set that is not loaded is built here and blocks the page. */
  get(name) {
    if (!this._sets.has(name)) this._sets.set(name, this._wrap(name, synthesize(name)));
    return this._sets.get(name);
  }

  _wrap(name, pixels) {
    const { size } = pixels;
    const set = { map: this._texture(`${name}.map`, pixels.albedo, size, name === 'vapor' ? THREE.NoColorSpace : THREE.SRGBColorSpace) };
    if (pixels.normal) set.normalMap = this._texture(`${name}.normal`, pixels.normal, size, THREE.NoColorSpace);
    if (pixels.roughness) set.roughnessMap = this._texture(`${name}.roughness`, pixels.roughness, size, THREE.NoColorSpace);
    for (const [key, property] of Object.entries(EXTRA)) {
      if (pixels[key]) set[property] = this._texture(`${name}.${key}`, pixels[key], size, THREE.NoColorSpace);
    }
    return set;
  }

  _texture(name, data, size, colorSpace) {
    const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
    texture.name = name;
    texture.colorSpace = colorSpace;
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    texture.magFilter = THREE.LinearFilter;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.generateMipmaps = true;
    texture.anisotropy = this.anisotropy;
    texture.needsUpdate = true;
    return texture;
  }

  dispose() {
    for (const set of this._sets.values()) for (const texture of Object.values(set)) texture.dispose();
    this._sets.clear();
  }
}
