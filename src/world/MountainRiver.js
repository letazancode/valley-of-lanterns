import * as THREE from 'three';
import { MAX_ROCKS, createRiverMaterial } from '../shaders/RiverShader.js';
import { withDiagnostics } from '../shaders/Atmosphere.js';
import { NO_REFLECTION, ONLY_REFLECTION } from './ValleyAtmosphere.js';
import { RIVER, WATER_Y, smooth, terrainHeight, waterHeight } from './layout.js';

/** The lantern ascent shares this layer number with NO_REFLECTION. Its reflected mesh has userData.riverReflection = true. */
const LANTERN_REFLECTION_LAYER = 1;
const ONLY_NO_REFLECTION = 1 << NO_REFLECTION;
/** Ripples bend the picture, so the mirror keeps objects this many metres before the first water. */
const RIPPLE_ROOM = 3;

/** Surface speed: 2.2 m/s over the ledges, about 1.1 at the bridge and 0.15 in the basin. */
export function riverSpeed(x, z, half) {
  const upstream = 1 - smooth(-30, -8, x);
  const basin = smooth(4.6, 12, half);
  return THREE.MathUtils.lerp(1.12 + 1.08 * upstream, 0.15, basin);
}

/**
 * A virtual camera below the water draws the valley upside down. It sees the scene (layer 0) and the lantern ascent
 * (layer 1). Layer 1 also holds the water, mist, undergrowth, stones, steps and petals, which stay out of the picture.
 * Layer 2 holds the coarse ground that only this camera sees.
 */
class PlanarMirror {
  constructor(height) {
    this.height = height;
    this.target = new THREE.WebGLRenderTarget(2, 2, { type: THREE.HalfFloatType, samples: 0, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
    this.target.texture.name = 'river.mirror';
    this.camera = new THREE.PerspectiveCamera();
    this.camera.layers.enable(LANTERN_REFLECTION_LAYER);
    this.camera.layers.enable(ONLY_REFLECTION);
    /** Boxes round the water. When none is in view, the mirror is not drawn. */
    this.water = [];
    this._frustum = new THREE.Frustum();
    this._view = new THREE.Matrix4();
    this._point = new THREE.Vector3();
    this._ahead = new THREE.Vector3();
    this._sphere = new THREE.Sphere();
    this._firstWater = Infinity;
    this._hidden = [];
    this.matrix = new THREE.Matrix4();
    this.scale = 0.75;
    this.limit = 2048;
    this.every = 1;
    this._frame = 0;
    this._size = new THREE.Vector2();
    this._plane = new THREE.Plane();
    this._clip = new THREE.Vector4();
    this._q = new THREE.Vector4();
    this._look = new THREE.Vector3();
    this._up = new THREE.Vector3();
    this._up0 = new THREE.Vector3(0, 1, 0);
  }

  /** A share of the drawing buffer. The longer side stops at the limit: 2048 x 1152 at 4K, about 35 MB with depth and small copies. */
  fit(renderer) {
    renderer.getDrawingBufferSize(this._size);
    const { x, y } = this._size;
    const share = Math.min(this.scale, Math.min(this.limit, renderer.capabilities.maxTextureSize) / Math.max(x, y));
    const width = Math.max(2, Math.round(x * share));
    const height = Math.max(2, Math.round(y * share));
    if (this.target.width === width && this.target.height === height) return false;
    this.target.setSize(width, height);
    this._drawn = false;
    return true;
  }

  /**
   * Takes these out of view: the objects that live only on layer 1, except the lanterns made for the reflection,
   * and every mesh nearer than the first water. A mirrored ray goes on away from the eye, so the water never shows those.
   */
  _hide(scene, eye) {
    const reach = this._firstWater - RIPPLE_ROOM;
    scene.traverseVisible((object) => {
      const { mask } = object.layers;
      if (!mask) return;
      if ((mask === ONLY_NO_REFLECTION && !object.userData.riverReflection) || (object.isMesh && object.frustumCulled && this._isNearer(object, eye, reach))) {
        this._hidden.push([object, mask]);
        object.layers.mask = 0; // not visible = false, which would also hide its children
      }
    });
  }

  /** True when no part of the object in front of the eye reaches as far as the water. */
  _isNearer(object, eye, reach) {
    if (reach <= 0) return false;
    const { geometry } = object;
    if (!geometry.isInstancedBufferGeometry) { // the box fits a long row of houses better than a sphere
      const holder = object.isInstancedMesh ? object : geometry;
      if (!holder.boundingBox) holder.computeBoundingBox();
      const { min, max } = holder.boundingBox;
      for (let i = 0; i < 8; i++) {
        const corner = this._point.set(i & 1 ? max.x : min.x, i & 2 ? max.y : min.y, i & 4 ? max.z : min.z).applyMatrix4(object.matrixWorld).sub(eye);
        if (corner.x * this._ahead.x + corner.z * this._ahead.z > 0 && Math.hypot(corner.x, corner.z) >= reach) return false;
      }
      return true;
    }
    if (!geometry.boundingSphere) return false;
    const { center, radius } = this._sphere.copy(geometry.boundingSphere).applyMatrix4(object.matrixWorld);
    return Math.hypot(center.x - eye.x, center.z - eye.z) + radius < reach;
  }

  _restore() {
    for (const [object, mask] of this._hidden) object.layers.mask = mask;
    this._hidden.length = 0;
  }

  _waterInView(main) {
    main.updateMatrixWorld();
    this._frustum.setFromProjectionMatrix(this._view.multiplyMatrices(main.projectionMatrix, main.matrixWorldInverse));
    main.getWorldDirection(this._ahead);
    this._firstWater = Infinity;
    for (const box of this.water) {
      if (!this._frustum.intersectsBox(box)) continue;
      const near = box.clampPoint(main.position, this._point);
      this._firstWater = Math.min(this._firstWater, Math.hypot(near.x - main.position.x, near.z - main.position.z));
    }
    return this._firstWater < Infinity;
  }

  render(renderer, scene, main, sky) {
    if (!this._waterInView(main)) {
      this._drawn = false; // the first frame that sees the water again draws at once
      return;
    }
    const resized = this.fit(renderer) || !this._drawn;
    if (this._frame++ % this.every && !resized) return;

    const { camera } = this;
    const flip = (v) => { v.y = 2 * this.height - v.y; return v; };
    main.getWorldDirection(this._look).add(main.position);
    camera.position.copy(main.position);
    flip(camera.position);
    this._up.set(0, 1, 0).applyQuaternion(main.quaternion);
    this._up.y *= -1;
    camera.up.copy(this._up);
    camera.lookAt(flip(this._look));
    camera.near = main.near;
    camera.far = main.far;
    camera.updateMatrixWorld();
    camera.projectionMatrix.copy(main.projectionMatrix);

    this.matrix.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
    this.matrix.multiply(camera.projectionMatrix).multiply(camera.matrixWorldInverse);

    // Slant the near plane onto the water, so nothing below it is drawn.
    this._plane.set(this._up0, -this.height + 0.01).applyMatrix4(camera.matrixWorldInverse);
    const p = camera.projectionMatrix.elements;
    const clip = this._clip.set(this._plane.normal.x, this._plane.normal.y, this._plane.normal.z, this._plane.constant);
    const q = this._q.set((Math.sign(clip.x) + p[8]) / p[0], (Math.sign(clip.y) + p[9]) / p[5], -1, (1 + p[10]) / p[14]);
    clip.multiplyScalar(2 / clip.dot(q));
    p[2] = clip.x; p[6] = clip.y; p[10] = clip.z + 1; p[14] = clip.w;
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();

    const before = renderer.getRenderTarget();
    const held = sky.position.clone();
    sky.position.copy(camera.position);
    this._hide(scene, main.position);
    // The main pass draws the shadow maps, because here the hidden stones would leave no shadow in them.
    const { autoUpdate } = renderer.shadowMap;
    renderer.shadowMap.autoUpdate = false;
    try {
      renderer.setRenderTarget(this.target);
      renderer.clear();
      renderer.render(scene, camera);
    } finally {
      this._restore();
      renderer.shadowMap.autoUpdate = autoUpdate;
      renderer.setRenderTarget(before);
    }
    this._drawn = true;
    sky.position.copy(held);
  }
}

/** rocks: [{ x, z, r }] that part the water, nearest the visitor first. */
export function createRiver(engine, textures, wind, rocks) {
  const mirror = new PlanarMirror(WATER_Y);
  const material = createRiverMaterial({ water: textures.get('water'), vapor: textures.get('vapor'), mirror: mirror.target, wind });
  rocks.slice(0, MAX_ROCKS).forEach(({ x, z, r }, i) => material.uniforms.uRocks.value[i].set(x, z, r, 1));
  material.uniforms.uMirrorMatrix.value = mirror.matrix;

  const across = 30;
  const position = [];
  const flow = [];
  const edge = [];
  const index = [];
  // Finer rings along the part beside the route.
  const rings = [];
  RIVER.forEach((p, i) => {
    const q = RIVER[i + 1];
    if (!q) return;
    const parts = Math.hypot(p.x, p.z + 18) < 48 ? 5 : 2;
    for (let k = 0; k < parts; k++) {
      const t = k / parts;
      rings.push(Object.fromEntries(['x', 'z', 'half', 'tx', 'tz'].map((key) => [key, p[key] + (q[key] - p[key]) * t])));
    }
  });
  rings.forEach((p, i) => {
    const reach = p.half + 1.6;
    for (let k = 0; k <= across; k++) {
      const s = (k / across) * 2 - 1;
      const x = p.x - p.tz * s * reach;
      const z = p.z + p.tx * s * reach;
      const y = waterHeight(p.x);
      const bank = p.half - Math.abs(s) * reach;
      const drag = smooth(-0.2, p.half * 0.55, bank);
      position.push(x, y, z);
      flow.push(p.tx, p.tz, riverSpeed(p.x, p.z, p.half) * (0.35 + 0.65 * drag), y - terrainHeight(x, z));
      const drop = Math.abs(waterHeight(p.x - 0.5) - waterHeight(p.x + 0.5));
      edge.push(bank, Math.min(1, drop * 1.9));
      if (i && k) { const at = i * (across + 1) + k; index.push(at - across - 2, at - across - 1, at - 1, at - across - 1, at, at - 1); }
    }
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute('aFlow', new THREE.Float32BufferAttribute(flow, 4));
  geometry.setAttribute('aEdge', new THREE.Float32BufferAttribute(edge, 2));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  const corner = new THREE.Vector3();
  for (let i = 0; i + 1 < rings.length; i += 8) { // one box for each stretch of eight rings
    const box = new THREE.Box3();
    const last = Math.min(rings.length - 1, i + 8);
    for (let k = i * (across + 1); k < (last + 1) * (across + 1); k++) box.expandByPoint(corner.fromArray(position, k * 3));
    mirror.water.push(box.expandByScalar(0.3));
  }
  const mesh = withDiagnostics(new THREE.Mesh(geometry, material));
  mesh.name = 'River';
  mesh.layers.set(NO_REFLECTION);
  mesh.frustumCulled = false;
  mesh.renderOrder = 2;

  engine.onQuality((settings) => {
    mirror.scale = settings.mirrorScale;
    mirror.limit = settings.mirrorLimit;
    mirror.every = settings.mirrorEvery;
    material.uniforms.uTaps.value = settings.mirrorTaps;
    mirror.fit(engine.renderer);
  });
  engine.registerReflectionTarget(mirror.target);
  engine.onPrepass((renderer) => mirror.render(renderer, engine.scene, engine.camera, engine.sky));
  return { mesh, mirror };
}
