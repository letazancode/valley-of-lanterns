import * as THREE from 'three';
import { V, attribute, beam, merge, squared, sweep } from './geometry.js';
import { createFlameMaterial } from '../shaders/WashiShader.js';
import { DIAGNOSTIC_GLSL, FLICKER_GLSL, SKY_GLSL, flicker, withDiagnostics } from '../shaders/Atmosphere.js';
import { RIVER } from '../world/layout.js';

/**
 * Toro nagashi: small paper lanterns on cedar floats that ride the river past the bridge and into the still basin.
 * Every float is a pure function of time, so a capture at time t is always the same picture.
 * Three draw calls: timber, paper and flame.
 */

// Metres. y = 0 is the underside of the float.
const FLOAT = { width: 0.24, thick: 0.03, draught: 0.016 };
const SHADE = { width: 0.2, height: 0.28, y: 0.031 };
const FLAME = { base: 0.066, middle: 0.085 };
const SPEED = { narrow: 0.45, still: 0.15 }; // m/s
const FADE_IN = 7; // metres of river
const FADE_OUT = 20;
const LANE = 0.42; // the share of the half width that floats use
const MEDIUM_SHARE = 0.6;

const clamp = THREE.MathUtils.clamp;
const smooth = (a, b, x) => THREE.MathUtils.smoothstep(x, a, b);
const hash = (n) => { const s = Math.sin(n * 127.1 + 11.7) * 43758.5453; return s - Math.floor(s); };

/** Texture sets come from ProceduralTextures.get(name) or from a named getter. */
export const textureSet = (textures, name) => (textures[name] ? textures[name]() : textures.get(name));

/* ---------- shared by the floats and the sky lanterns ---------- */

/** One vec4 for each instance: flame seed, visibility 0..1, flame lean, flame strength. */
export function addInstanceState(geometry, count) {
  const state = new THREE.InstancedBufferAttribute(new Float32Array(count * 4), 4).setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('aState', state);
  return state;
}

/**
 * Instanced timber, bamboo and cord that stand within centimetres of a flame. They take its light directly and not from
 * a scene lamp. The colour attribute holds the tint and the timber map gives the grain.
 */
export function createFlamelitMaterial(timber, flameY, uTime) {
  return new THREE.ShaderMaterial({
    name: 'FlamelitTimber',
    vertexColors: true,
    transparent: true, // for the fade: a full lantern has alpha 1 and still writes depth
    uniforms: { uGrain: { value: timber.map }, uFlame: { value: V(0, flameY, 0) }, uTime },
    vertexShader: /* glsl */`
      attribute vec4 aState;
      uniform float uTime;
      varying vec3 vTint; varying vec2 vGrain; varying vec3 vLocal; varying vec3 vLocalNormal; varying vec3 vWorld; varying vec3 vNormalW;
      varying vec2 vLight; // flame, visibility
      ${FLICKER_GLSL}
      void main() {
        mat4 m = modelMatrix * instanceMatrix;
        vec4 world = m * vec4(position, 1.0);
        vTint = color; vGrain = uv; vLocal = position; vLocalNormal = normal;
        vWorld = world.xyz; vNormalW = mat3(m) * normal;
        vLight = vec2(flicker(uTime, aState.x) * aState.w, aState.y);
        gl_Position = projectionMatrix * viewMatrix * world;
      }`,
    fragmentShader: /* glsl */`
      uniform sampler2D uGrain; uniform vec3 uFlame;
      varying vec3 vTint; varying vec2 vGrain; varying vec3 vLocal; varying vec3 vLocalNormal; varying vec3 vWorld; varying vec3 vNormalW;
      varying vec2 vLight;
      ${SKY_GLSL}
      ${DIAGNOSTIC_GLSL}
      void main() {
        vec3 n = normalize(vNormalW);
        float grain = clamp(dot(texture2D(uGrain, vGrain).rgb, vec3(1.8)), 0.45, 1.6);
        vec3 toFlame = uFlame - vLocal;
        float d2 = dot(toFlame, toFlame);
        float lit = max(dot(normalize(vLocalNormal), toFlame) / sqrt(d2), 0.0) * 0.045 / (d2 + 0.02) + 0.1;
        vec3 eye = normalize(cameraPosition - vWorld);
        float satin = pow(max(dot(reflect(-eye, n), normalize(vec3(-0.3, 0.9, -0.2))), 0.0), 10.0) * 0.07;
        vec3 color = vTint * grain * (skyAmbient(n) * 1.1 + vec3(1.0, 0.55, 0.2) * lit * vLight.x) + satin * vec3(0.4, 0.55, 0.9);
        gl_FragColor = vec4(diagnose(min(applyHaze(color, vWorld, cameraPosition), vec3(0.85)), n), vLight.y);
      }`,
  });
}

/** The hero wax flame, drawn for many lanterns in one call. Each one has its own phase, lean and strength. */
export function createFlames(count, { width, height, base }, uTime) {
  const geometry = new THREE.PlaneGeometry(width, height).translate(0, height / 2, 0);
  const state = addInstanceState(geometry, count);
  const material = createFlameMaterial();
  material.name = 'WaxFlames';
  material.uniforms = { uClock: uTime, uBase: { value: base } };
  // The hero shader reads its flame values as uniforms. Here they arrive for each instance under the same names.
  material.fragmentShader = material.fragmentShader.replace(/uniform\s+(float\s+uTime|float\s+uFlicker|vec2\s+uLean)\s*;/g, 'varying $1;');
  material.vertexShader = /* glsl */`
    attribute vec4 aState;
    uniform float uClock; uniform float uBase;
    varying vec2 vUv; varying float uTime; varying float uFlicker; varying vec2 uLean;
    ${FLICKER_GLSL}
    void main() {
      vUv = uv;
      uTime = uClock + aState.x * 1.37;
      uFlicker = flicker(uClock, aState.x) * aState.w * aState.y;
      uLean = vec2(aState.z, 0.0);
      vec3 foot = (modelMatrix * instanceMatrix * vec4(0.0, uBase, 0.0, 1.0)).xyz;
      vec3 side = normalize(cross(vec3(0.0, 1.0, 0.0), cameraPosition - foot) + vec3(1e-5, 0.0, 0.0));
      gl_Position = projectionMatrix * viewMatrix * vec4(foot + side * position.x + vec3(0.0, position.y, 0.0), 1.0);
    }`;
  const mesh = new THREE.InstancedMesh(geometry, material, count);
  mesh.name = 'Flames';
  mesh.frustumCulled = false;
  mesh.renderOrder = 3;
  mesh.userData.skipDiagnostics = true;
  return { mesh, state };
}

export const tinted = (geometry, hex) => {
  const c = new THREE.Color(hex);
  return attribute(geometry, 'color', 3, () => [c.r, c.g, c.b]);
};

/* ---------- geometry ---------- */

/** One side of the float: a chamfered board with mitred ends, so a fine groove shows at each corner. */
function mitredBoard(side) {
  const chamfer = 0.0014;
  const outer = FLOAT.width / 2 - chamfer;
  const inner = 0.074;
  const shape = new THREE.Shape([[-outer + chamfer, -outer], [outer - chamfer, -outer], [inner - chamfer, -inner], [-inner + chamfer, -inner]].map(([x, y]) => new THREE.Vector2(x, y)));
  const geometry = new THREE.ExtrudeGeometry(shape, { depth: FLOAT.thick - chamfer * 2, bevelThickness: chamfer, bevelSize: chamfer, bevelSegments: 1 });
  geometry.rotateX(-Math.PI / 2).translate(0, chamfer, 0);
  attribute(geometry, 'uv', 2, (p) => [(side + 0.12 + (p.z - inner + p.y) * 3) / 4, p.x / 1.5 + side * 0.31]);
  return geometry.rotateY((side * Math.PI) / 2);
}

function timberGeometry() {
  const parts = [];
  for (let k = 0; k < 4; k++) {
    const turned = (x, y, z) => V(x, y, z).applyAxisAngle(V(0, 1, 0), (k * Math.PI) / 2);
    parts.push(mitredBoard(k));
    // The post stands inside the paper corner and ends in a cut point above it.
    const post = [0.028, 0.316, 0.322].map((y) => turned(0.0945, y, 0.0945));
    parts.push(sweep(post, squared(0.009, 0.009, 0.0012), { up: V(0, 0, 1), scale: (t) => (t < 1 ? [1, 1] : [0.3, 0.3]), seed: 11 + k }));
    for (const y of [0.0355, 0.3065]) parts.push(beam(turned(-0.09, y, 0.0955), turned(0.09, y, 0.0955), 0.006, 0.008, 21 + k + y));
  }
  parts.push(new THREE.BoxGeometry(0.152, 0.02, 0.152).translate(0, 0.012, 0));
  const timber = merge(parts);
  const dry = new THREE.Color('#8b7b66');
  const wet = new THREE.Color('#2d2a26');
  const tint = new THREE.Color();
  attribute(timber, 'color', 3, (p) => {
    tint.copy(wet).lerp(dry, p.y > 0.024 ? 1 : 0.15);
    return [tint.r, tint.g, tint.b];
  });
  const wax = tinted(new THREE.CylinderGeometry(0.011, 0.0125, 0.042, 14).translate(0, 0.042, 0), '#e2cfa4');
  const wick = tinted(new THREE.CylinderGeometry(0.0009, 0.0011, 0.008, 5).translate(0, 0.066, 0), '#1c1510');
  return merge([timber, wax, wick]);
}

/** Four sheets pasted round the posts. Dry paper pulls in a little between them. */
function shadeGeometry(across = 6, up = 8) {
  const position = [];
  const normal = [];
  const uv = [];
  const index = [];
  for (let side = 0; side < 4; side++) {
    const a = (side * Math.PI) / 2;
    const n = V(Math.sin(a), 0, Math.cos(a));
    const t = V(Math.cos(a), 0, -Math.sin(a));
    const start = position.length / 3;
    for (let j = 0; j <= up; j++) {
      for (let i = 0; i <= across; i++) {
        const q = i / across;
        const h = j / up;
        const reach = SHADE.width / 2 - 0.0035 * 4 * q * (1 - q) * Math.sin(Math.PI * h);
        const along = (q - 0.5) * SHADE.width;
        position.push(n.x * reach + t.x * along, SHADE.y + h * SHADE.height, n.z * reach + t.z * along);
        normal.push(n.x, 0, n.z);
        uv.push(side + q * 0.9999, h);
        if (i && j) {
          const at = start + j * (across + 1) + i;
          const below = at - across - 1;
          index.push(below - 1, below, at, below - 1, at, at - 1);
        }
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  return geometry.setIndex(index);
}

/* ---------- paper ---------- */

function createShadeMaterial(washi, uTime) {
  return new THREE.ShaderMaterial({
    name: 'ToroWashi',
    side: THREE.DoubleSide,
    transparent: true,
    forceSinglePass: true,
    uniforms: { uMasks: { value: washi.translucencyMap }, uAlbedo: { value: washi.map }, uNormal: { value: washi.normalMap }, uTime },
    vertexShader: /* glsl */`
      attribute vec4 aState;
      uniform float uTime;
      varying vec2 vSheet; varying vec3 vLocal; varying vec3 vRay; varying vec3 vLocalNormal; varying vec3 vWorld; varying mat3 vToWorld;
      varying vec3 vLight; // flame, visibility, seed
      ${FLICKER_GLSL}
      void main() {
        mat4 m = modelMatrix * instanceMatrix;
        vec4 world = m * vec4(position, 1.0);
        vSheet = uv; vLocal = position; vLocalNormal = normal; vWorld = world.xyz;
        vToWorld = mat3(m);
        vRay = position - (cameraPosition - m[3].xyz) * vToWorld; // floats have no scale, so the transpose is the inverse
        vLight = vec3(flicker(uTime, aState.x) * aState.w, aState.y, aState.x);
        gl_Position = projectionMatrix * viewMatrix * world;
      }`,
    fragmentShader: /* glsl */`
      uniform sampler2D uMasks; uniform sampler2D uAlbedo; uniform sampler2D uNormal;
      varying vec2 vSheet; varying vec3 vLocal; varying vec3 vRay; varying vec3 vLocalNormal; varying vec3 vWorld; varying mat3 vToWorld;
      varying vec3 vLight;
      ${SKY_GLSL}
      ${DIAGNOSTIC_GLSL}
      const vec2 SIZE = vec2(${SHADE.width.toFixed(4)}, ${SHADE.height.toFixed(4)});
      const vec3 FLAME = vec3(0.0, ${FLAME.middle.toFixed(4)}, 0.0);
      void main() {
        float side = floor(vSheet.x);
        vec2 p = vec2(fract(vSheet.x), vSheet.y) * SIZE; // metres on this sheet
        vec2 sheet = p / 0.28 + vec2(side * 0.371 + vLight.z * 0.13, side * 0.617);
        vec4 masks = texture2D(uMasks, sheet);
        float cloud = mix(masks.b, texture2D(uMasks, sheet * 0.31 + 0.37).b, 0.5);
        float fibre = masks.g;

        // The cedar frame stands behind the paper. Its shadow is sharp at the wood and soft beside it.
        vec2 edge = min(p, SIZE - p);
        float post = 1.0 - smoothstep(0.0075, 0.0135, edge.x);
        float rail = 1.0 - smoothstep(0.0065, 0.0115, edge.y);
        float frame = max(post, rail);
        float paste = 1.0 - smoothstep(0.0, 0.0012, abs(edge.x - 0.0102));

        float transmit = (0.94 + (cloud - 0.5) * 0.6) * (1.0 - fibre * 0.5) * (1.0 - masks.a * 0.5) * (1.0 - frame * 0.78) * (1.0 - paste * 0.12);

        vec3 outward = normalize(vLocalNormal);
        vec3 east = cross(vec3(0.0, 1.0, 0.0), outward);
        vec2 bump = (texture2D(uNormal, sheet).xy * 2.0 - 1.0) * 0.8;
        vec3 relief = normalize(outward + east * bump.x + vec3(0.0, bump.y, 0.0));

        vec3 toFlame = FLAME - vLocal;
        float d2 = dot(toFlame, toFlame);
        float up = vSheet.y;
        float light = (max(dot(-relief, toFlame) / sqrt(d2), 0.0) * 0.0072 / (d2 + 0.012) + mix(0.13, 0.07, up)) * vLight.x;
        vec3 warmth = mix(vec3(1.0, 0.36, 0.055), vec3(1.0, 0.47, 0.12), smoothstep(0.0, 0.3, up) * (1.0 - smoothstep(0.35, 0.8, up)));
        warmth = mix(warmth, vec3(0.8, 0.31, 0.08), smoothstep(0.45, 1.0, up));

        vec3 paper = texture2D(uAlbedo, sheet).rgb * (1.0 - frame * 0.55); // dark cedar shows through
        vec3 worldNormal = normalize(vToWorld * relief);
        vec3 toEye = normalize(cameraPosition - vWorld);
        vec3 color;
        float core = 0.0;
        if (gl_FrontFacing) {
          color = warmth * light * transmit;
          // The flame seen through the sheet: a wide soft glow and a tiny bright heart.
          vec3 ray = normalize(vRay);
          vec3 from = FLAME - vLocal;
          vec3 miss = from - ray * max(dot(from, ray), 0.0);
          float wide = miss.x * miss.x + miss.z * miss.z;
          float tall = miss.y * miss.y;
          float clearness = (1.0 - frame) * (1.0 - fibre * 0.3);
          color += vec3(1.0, 0.5, 0.14) * exp(-wide / 0.0009 - tall / 0.0022) * 0.26 * vLight.x * clearness;
          core = exp(-wide / 0.00005 - tall / 0.00024) * vLight.x * clearness;
          float graze = pow(1.0 - clamp(dot(toEye, worldNormal), 0.0, 1.0), 2.6);
          color += vec3(0.144, 0.258, 0.552) * graze * 0.26 * (0.75 + 0.5 * fibre);
        } else {
          color = paper * warmth * light * 1.3;
          worldNormal = -worldNormal;
        }
        color += paper * skyAmbient(worldNormal) * 0.45;
        color = min(color, vec3(0.93, 0.8, 0.7)) + vec3(2.4, 1.45, 0.55) * core; // only the heart of the flame blooms
        color = applyHaze(color, vWorld, cameraPosition);
        gl_FragColor = vec4(diagnose(color, worldNormal), vLight.y);
      }`,
  });
}

/* ---------- river course ---------- */

/** The channel by the bridge and the first still reach of the basin, about 135 m of the real river. */
const DEFAULT_PATH = RIVER.filter((p) => p.x > -26 && p.z > -92).map((p) => ({ x: p.x, z: p.z, width: p.half * 2 }));

/** Fine samples of the course with the travel time to each one, so an even spread in time becomes a natural spread on the water. */
function chartCourse(path) {
  const speedOf = (p) => clamp(p.speed ?? SPEED.narrow * (6.5 / p.width) ** 1.05, SPEED.still, SPEED.narrow);
  const curve = new THREE.CatmullRomCurve3(path.map((p) => V(p.x, 0, p.z)), false, 'centripetal');
  const steps = Math.max(32, Math.ceil(curve.getLength() / 0.5));
  const course = [];
  let s = 0;
  let clock = 0;
  for (let i = 0; i <= steps; i++) {
    const u = (i / steps) * (path.length - 1);
    const a = path[Math.floor(u)];
    const b = path[Math.min(path.length - 1, Math.floor(u) + 1)];
    const mix = (from, to) => from + (to - from) * (u % 1);
    const point = curve.getPoint(i / steps);
    const tangent = curve.getTangent(i / steps);
    const speed = mix(speedOf(a), speedOf(b));
    const last = course[i - 1];
    if (last) {
      const step = Math.hypot(point.x - last.x, point.z - last.z);
      s += step;
      clock += step / ((speed + last.speed) / 2);
    }
    course.push({ x: point.x, z: point.z, tx: tangent.x, tz: tangent.z, half: mix(a.width, b.width) / 2, speed, s, clock });
  }
  return course;
}

function courseAt(course, clock, out) {
  let low = 0;
  let high = course.length - 1;
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (course[middle].clock <= clock) low = middle; else high = middle;
  }
  const a = course[low];
  const b = course[high];
  const t = (clock - a.clock) / (b.clock - a.clock);
  for (const key of ['x', 'z', 'tx', 'tz', 'half', 'speed', 's']) out[key] = a[key] + (b[key] - a[key]) * t;
  return out;
}

/* ---------- the fleet ---------- */

/** riverPath: { x, z, width, speed? } from upstream to downstream. A speed outside 0.15 to 0.45 m/s is limited to that range. */
export function createFloatingToro({ textures, windField, riverPath = DEFAULT_PATH, waterY = -0.35, count = 24 }) {
  const group = new THREE.Group();
  group.name = 'FloatingToro';
  const uTime = { value: 0 };
  const course = chartCourse(riverPath);
  const { s: length, clock: journey } = course[course.length - 1];

  const timberMesh = new THREE.InstancedMesh(timberGeometry(), createFlamelitMaterial(textureSet(textures, 'timber'), FLAME.middle, uTime), count);
  const paper = new THREE.InstancedMesh(shadeGeometry(), createShadeMaterial(textureSet(textures, 'washi'), uTime), count);
  const flames = createFlames(count, { width: 0.022, height: 0.042, base: FLAME.base }, uTime);
  timberMesh.name = 'ToroTimber';
  paper.name = 'ToroPaper';
  const meshes = [timberMesh, paper, flames.mesh];
  const states = [addInstanceState(timberMesh.geometry, count), addInstanceState(paper.geometry, count), flames.state];
  meshes.forEach((mesh, i) => {
    mesh.frustumCulled = false; // the fleet covers the whole river
    mesh.renderOrder = i + 1;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    group.add(mesh);
  });
  withDiagnostics(timberMesh);
  withDiagnostics(paper);

  // Golden-ratio starts stay evenly spread for any count, so the medium tier has no holes.
  const floats = Array.from({ length: count }, (_, i) => ({
    start: (i * 0.6180339887 + 0.21) % 1, seed: hash(i + 1) * 40, x: 0, y: 0, z: 0, fade: 0, half: 0, speed: 0,
  }));
  const place = {};
  const wind = { x: 0, y: 0, z: 0 };
  const matrix = new THREE.Matrix4();
  const quaternion = new THREE.Quaternion();
  const euler = new THREE.Euler(0, 0, 0, 'XZY');
  const position = V(0, 0, 0);
  const one = V(1, 1, 1);
  const lastViewer = V(course[0].x, 0, course[0].z);
  let now = 0;

  function update(dt, time, viewer) {
    now = time;
    uTime.value = time;
    if (viewer) lastViewer.copy(viewer);
    for (let i = 0; i < timberMesh.count; i++) {
      const item = floats[i];
      const { seed } = item;
      const trips = time / journey + item.start;
      const trip = Math.floor(trips);
      courseAt(course, (trips - trip) * journey, place);
      item.fade = smooth(0, FADE_IN, place.s) * (1 - smooth(length - FADE_OUT, length, place.s));
      item.half = place.half;
      item.speed = place.speed;
      windField.sampleWind(place.x, waterY + 0.3, place.z, time, wind);
      // Its own lane, then slow river eddies, then a small push from the gust.
      const eddy = 0.2 * Math.sin(time * 0.19 + seed) + 0.09 * Math.sin(time * 0.47 + seed * 2.3);
      const lane = (hash(seed + trip * 7.13) * 2 - 1) * LANE * place.half + eddy;
      item.x = place.x - place.tz * lane + wind.x * 0.03;
      item.z = place.z + place.tx * lane + wind.z * 0.03;
      item.y = waterY - FLOAT.draught + 0.0045 * Math.sin(time * 2.3 + seed) + 0.003 * Math.sin(time * 3.7 + seed * 1.9);
      euler.set(
        0.026 * Math.sin(time * 2.05 + seed * 1.3) + 0.011 * Math.sin(time * 3.3 + seed) + wind.z * 0.007,
        seed * 5 + (hash(seed) - 0.5) * 0.05 * time + 0.35 * Math.sin(time * 0.13 + seed),
        0.024 * Math.sin(time * 1.87 + seed * 2.1) + 0.01 * Math.sin(time * 3.6 + seed * 0.7) - wind.x * 0.007,
      );
      matrix.compose(position.set(item.x, item.y, item.z), quaternion.setFromEuler(euler), one);
      const lean = clamp(Math.sin(time * 1.9 + seed) * 0.25 + (wind.x + wind.z) * 0.08, -0.6, 0.6);
      for (const mesh of meshes) mesh.setMatrixAt(i, matrix);
      for (const state of states) state.setXYZW(i, seed, item.fade, lean, 1);
    }
    for (const mesh of meshes) mesh.instanceMatrix.needsUpdate = true;
    for (const state of states) state.needsUpdate = true;
  }

  /**
   * The nearest lit floats to viewer, or to the viewer of the last update. intensity is 0..1 and includes the flicker.
   * It reaches 0 as a float leaves the list, so a lamp can move to the next float with no jump in light.
   */
  function getLightPositions(viewer = lastViewer, limit = 3) {
    const near = floats.slice(0, timberMesh.count)
      .map((item) => ({ item, distance: Math.hypot(item.x - viewer.x, item.z - viewer.z) }))
      .filter(({ item }) => item.fade > 0.02)
      .sort((a, b) => a.distance - b.distance);
    const edge = near[limit]?.distance ?? Infinity;
    return near.slice(0, limit).map(({ item, distance }) => ({
      x: item.x, y: item.y + FLAME.middle, z: item.z, distance,
      intensity: item.fade * flicker(now, item.seed) * (edge === Infinity ? 1 : 1 - smooth(edge * 0.8, edge, distance)),
    }));
  }

  const api = {
    group,
    /** Paper alone, for a cheap river reflection pass: one draw call. */
    reflectionProxy: paper,
    update,
    getLightPositions,
    /** 'high' or 'medium'. */
    setQuality(tier) {
      const active = tier === 'high' ? count : Math.ceil(count * MEDIUM_SHARE);
      for (const mesh of meshes) mesh.count = active;
      update(0, now);
    },
    getStats() {
      const each = meshes.reduce((sum, { geometry }) => sum + (geometry.index ?? geometry.attributes.position).count / 3, 0);
      return { drawCalls: meshes.length, triangles: each * timberMesh.count, floats: timberMesh.count, riverMetres: length, journeySeconds: journey };
    },
    getSamplePositions: () => floats.slice(0, timberMesh.count).map(({ start, seed, ...item }, id) => ({ id, ...item })),
    dispose() {
      group.removeFromParent();
      for (const mesh of meshes) {
        mesh.geometry.dispose();
        mesh.material.dispose();
        for (const material of Object.values(mesh.userData.diagnosticMaterials ?? {})) material.dispose();
        mesh.dispose();
      }
    },
  };
  update(0, 0);
  return api;
}
