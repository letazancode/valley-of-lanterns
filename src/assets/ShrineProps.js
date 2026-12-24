import * as THREE from 'three';
import { random } from '../materials/textureSynthesis.js';
import { addLanternGloss, standPost } from '../shaders/Atmosphere.js';
import { WindField } from '../world/WindField.js';
import {
  Mesher, Pendulum, Site, acquireMaterials, addInstances, addMesh, circle, disposeTree, eaveEndGeometry, flameGeometry, flicker,
  kawaraWrap, paintTextures, rect, ridgeOutline, roundTimber, tilePanel, twistRope, windMesh,
} from './TempleHaiden.js';

/** Small shrine objects. Each front faces local +Z and each group stands on the ground at y = 0. Units are metres. */

const TAU = Math.PI * 2;
const V = (x, y, z) => new THREE.Vector3(x, y, z);
const { lerp, clamp } = THREE.MathUtils;
const move = (x, y, z) => new THREE.Matrix4().makeTranslation(x, y, z);

const OLD = [0.6, 0.55, 0.5]; // weathered hinoki
const CEDAR = [0.5, 0.4, 0.32];
const DARK = [0.34, 0.3, 0.27];
const ROCK = [0.82, 0.82, 0.8];
const BAMBOO = [0.44, 0.27, 0.1]; // split madake, #8f7349 after the fibre texture
const STRAW = [0.6, 0.45, 0.21];
const RED = [0.5, 0.035, 0.025];

/** Rounded-box rings from the ground up, as one smooth skin. ring: [half x, half z, y]. */
function loft(rings, power = 5, sides = 40) {
  const position = [];
  const uv = [];
  const index = [];
  const columns = sides + 1;
  let along = 0;
  rings.forEach(([hx, hz, y], r) => {
    if (r) along += Math.hypot(hx - rings[r - 1][0], y - rings[r - 1][2]);
    for (let k = 0; k <= sides; k++) {
      const a = (k / sides) * TAU;
      const c = Math.cos(a);
      const s = Math.sin(a);
      const round = (Math.abs(c) ** power + Math.abs(s) ** power) ** (-1 / power);
      position.push(c * round * hx, y, s * round * hz);
      uv.push((k / sides) * Math.max(1, Math.round((hx + hz) * 3)), along / 1.2);
    }
  });
  for (let r = 0; r < rings.length - 1; r++) for (let k = 0; k < sides; k++) {
    const a = r * columns + k;
    index.push(a, a + columns, a + 1, a + 1, a + columns, a + columns + 1);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  // Join the normals where the skin closes.
  const n = geometry.attributes.normal;
  for (let r = 0; r < rings.length; r++) {
    const a = r * columns;
    const sum = V(n.getX(a) + n.getX(a + sides), n.getY(a) + n.getY(a + sides), n.getZ(a) + n.getZ(a + sides)).normalize();
    n.setXYZ(a, sum.x, sum.y, sum.z);
    n.setXYZ(a + sides, sum.x, sum.y, sum.z);
  }
  return geometry;
}

/** A flat stone or cobble, half sunk in the ground. */
function cobble(mesher, x, z, rx, ry, rz, turn, color, ground = 0) {
  const matrix = new THREE.Matrix4().compose(V(x, ground + ry * 0.25, z), new THREE.Quaternion().setFromAxisAngle(V(0, 1, 0), turn), V(rx, ry, rz));
  const u = mesher.next();
  mesher.add(new THREE.SphereGeometry(1, 14, 8), { matrix, color, jitter: 0.2, uv: (p) => [u + (p.x * rx + p.y * ry * 0.6) * 0.8, u + (p.z * rz + p.y * ry * 0.6) * 0.8] });
}

/** Bamboo pole with nodes. */
function bamboo(mesher, from, to, radius, { node = 0.26, color = BAMBOO, sides = 12 } = {}) {
  const length = from.distanceTo(to);
  const stops = [];
  for (let d = 0; d < length; d += node) {
    stops.push([d, 1]);
    if (d + node < length) stops.push([d + node - 0.012, 1], [d + node - 0.006, 1.1], [d + node - 0.001, 0.97]);
  }
  stops.push([length, 1]);
  const path = stops.map(([d]) => from.clone().lerp(to, d / length));
  const up = Math.abs(to.y - from.y) / length > 0.9 ? V(0, 0, 1) : V(0, 1, 0);
  mesher.sweep(path, circle(radius, sides), {
    up, smooth: true, scale: (t) => stops[Math.round(t * (stops.length - 1))][1], color, jitter: 0.1, uv: (round, along, e, t) => [t * 2, along * 2],
  });
}

/* ================================================================== */
/* Chozuya                                                            */
/* ================================================================== */

/** Water pavilion: visitors rinse their hands here before the shrine. waterPoint is where the stream lands. */
export function createChozuya({ textures, position = [0, 0, 0], rotationY = 0 }) {
  const site = new Site(position, rotationY);
  const { group } = site;
  group.name = 'chozuya';
  const lib = acquireMaterials(textures);
  const timber = new Mesher(201);
  const stone = new Mesher(202);
  const tiles = new Mesher(203);
  const reed = new Mesher(204);
  const river = new Mesher(208);
  const px = 0.86;
  const pz = 0.64;

  const floorTop = 0.045;
  // Paved floor of split granite with a drain bed of river stones under the basin lip.
  for (let row = 0; row < 3; row++) {
    let x = -1.12;
    while (x < 1.1) {
      const w = Math.min(1.12 - x, 0.42 + stone.next() * 0.34);
      stone.box([x + w / 2, -0.1 + stone.next() * 0.008, lerp(-0.6, 0.6, row / 2)], [w - 0.012, 0.28, 0.588], { color: ROCK, chamfer: 0.012, stone: true, jitter: 0.14 });
      x += w;
    }
  }
  for (let k = 0; k < 64; k++) {
    const { next } = river;
    cobble(river, lerp(-0.6, 0.6, (k + next()) / 64), 0.45 + next() * 0.13, 0.03 + next() * 0.03, 0.03, 0.025 + next() * 0.02, next() * 6, [0.36, 0.38, 0.41], floorTop);
  }

  // Four posts lean in a little (uchikorobi) on square stone feet.
  const head = 2.06;
  const lean = 0.045;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    stone.box([sx * px, 0.1, sz * pz], [0.24, 0.16, 0.24], { color: ROCK, chamfer: 0.025, stone: true });
    timber.beam(V(sx * px, 0.17, sz * pz), V(sx * (px - lean), head, sz * (pz - lean)), 0.115, 0.115, { color: OLD, chamfer: 0.01 });
    // Curved braces under the beams.
    for (const [ax, az] of [[-sx, 0], [0, -sz]]) {
      const from = V(sx * (px - lean) + ax * 0.03, 1.66, sz * (pz - lean) + az * 0.03);
      const path = Array.from({ length: 7 }, (_, k) => { const a = (k / 6) * Math.PI / 2; return from.clone().add(V(ax * (1 - Math.cos(a)) * 0.3, Math.sin(a) * 0.3, az * (1 - Math.cos(a)) * 0.3)); });
      timber.sweep(path, rect(0.055, 0.06), { up: V(az, 0, ax).normalize(), color: OLD });
    }
  }
  for (const s of [-1, 1]) {
    timber.box([0, head - 0.05, s * (pz - lean)], [px * 2 + 0.22, 0.13, 0.085], { color: OLD });
    timber.box([s * (px - lean), head + 0.035, 0], [0.085, 0.13, pz * 2 + 0.22], { color: OLD });
    timber.box([s * px, 0.36, 0], [0.035, 0.07, pz * 2 - 0.1], { color: OLD });
  }
  timber.box([0, 0.36, -pz], [px * 2 - 0.1, 0.07, 0.035], { color: OLD }); // the front stays open

  // Hipped kawara roof, 2.2 x 1.8 m at the eaves.
  const ax = 1.1;
  const az = 0.9;
  const eave = 2.27;
  const lift = (dx, dz) => 0.09 * (clamp(1 - dx / 0.95, 0, 1.05) * clamp(1 - dz / 0.95, 0, 1.05)) ** 2;
  const slope = (d) => { const t = d / az; return eave + 0.56 * (0.66 * t + 0.34 * t * t); };
  const eaveEnds = [];
  const tile = { depth: az, pitch: 0.2, course: 0.2, columns: 12 };
  for (const s of [-1, 1]) {
    tilePanel(tiles, eaveEnds, { ...tile, point: (a, d) => V(a, slope(d) + lift(ax - Math.abs(a), d), s * (az - d)), range: (d) => [-(ax - d), ax - d] });
    tilePanel(tiles, eaveEnds, { ...tile, point: (a, d) => V(s * (ax - d), slope(d) + lift(d, az - Math.abs(a)), a), range: (d) => [-Math.max(0, az - d), Math.max(0, az - d)] });
    for (const t of [-1, 1]) {
      const hip = Array.from({ length: 8 }, (_, k) => { const d = lerp(az - 0.02, 0.07, k / 7); return V(s * (ax - d), slope(d) + lift(d, d) + 0.02, t * (az - d)); });
      tiles.sweep(hip, ridgeOutline(0.13, 0.07, 1, 0.045), { uv: kawaraWrap });
      const end = hip[7];
      tiles.add(new THREE.SphereGeometry(0.062, 10, 8), { matrix: move(end.x + s * 0.02, end.y + 0.07, end.z + t * 0.02), uv: () => [0.12, 0.12] });
    }
    // Soffit, eave boards and rafters.
    for (const side of [false, true]) {
      const long = side ? az : ax;
      const deep = side ? ax : az;
      const at = (a, d, drop) => {
        const y = eave - 0.075 + d * 0.16 - drop + (side ? lift(d, az - Math.abs(a)) : lift(ax - Math.abs(a), d));
        return side ? V(s * (deep - d), y, a) : V(a, y, s * (deep - d));
      };
      timber.grid(3, 10, (r, c) => { const d = lerp(0.02, 0.6, r / 3); const a = lerp(-(long - d), long - d, c / 10); return [at(a, d, 0), V(0, -1, 0), d / 1.04, a / 1.6, DARK]; });
      timber.sweep(Array.from({ length: 13 }, (_, k) => at(lerp(-(long - 0.03), long - 0.03, k / 12), 0.03, -0.022)), rect(0.05, 0.065), { color: OLD });
      const n = Math.round(long * 2 / 0.17);
      for (let k = 0; k <= n; k++) {
        const a = lerp(-long + 0.09, long - 0.09, k / n);
        const reach = Math.min(0.55, long - Math.abs(a));
        if (reach > 0.12) timber.beam(at(a, reach, 0.028), at(a, 0.07, 0.028), 0.04, 0.05, { color: OLD, chamfer: 0 });
      }
    }
  }
  // Ceiling boards close the roof from below.
  timber.box([0, eave + 0.03, 0], [1.2, 0.02, 0.8], { color: DARK, chamfer: 0 });
  const top = slope(az) + 0.02;
  tiles.sweep([V(-0.27, top + 0.03, 0), V(0, top, 0), V(0.27, top + 0.03, 0)], ridgeOutline(0.17, 0.12, 2, 0.05), { uv: kawaraWrap });
  for (const s of [-1, 1]) tiles.add(new THREE.SphereGeometry(0.085, 12, 8), { matrix: move(s * 0.27, top + 0.11, 0), uv: () => [0.12, 0.12] });

  // Back stand: a rough stone post brings spring water to the spout.
  stone.box([0.36, 0.52, -0.47], [0.17, 1.12, 0.15], { color: ROCK, chamfer: 0.03, stone: true });
  const from = V(0.36, 1.055, -0.5);
  const to = V(0.16, 0.965, -0.02);
  bamboo(reed, from, to, 0.026, { node: 0.21 });
  // The open cut end is dark inside.
  const aim = to.clone().sub(from).normalize();
  reed.sweep([to.clone().addScaledVector(aim, 0.0015), to.clone().addScaledVector(aim, 0.002)], circle(0.02, 12), { color: [0.03, 0.025, 0.015] });
  for (const y of [1.02, 1.09]) reed.sweep([V(0.265, y, -0.5), V(0.455, y, -0.5)], circle(0.009, 6), { smooth: true, color: STRAW, uv: (r, a) => [r * 6, a * 6] });

  // Ladle rest: two bamboo poles with tied cross slats over the basin.
  const rim = 0.745;
  for (const z of [-0.06, 0.1]) bamboo(reed, V(-0.6, rim + 0.014, z), V(0.02, rim + 0.014, z), 0.013, { node: 0.18, sides: 8 });
  for (let k = 0; k < 6; k++) {
    const x = lerp(-0.52, -0.05, k / 5);
    timber.box([x, rim + 0.032, 0.02], [0.026, 0.01, 0.24], { color: [0.9, 0.78, 0.62], chamfer: 0.002 });
  }
  const ladle = (x, z, turn) => {
    const m = new THREE.Matrix4().makeRotationY(turn).setPosition(x, rim + 0.04, z);
    // The cup lies on its side, so it drains between visitors.
    const cup = m.clone().multiply(new THREE.Matrix4().makeRotationZ(-1.35).setPosition(0, 0.036, 0));
    reed.lathe([[0, 0], [0.036, 0], [0.037, 0.055], [0.033, 0.055], [0.032, 0.005], [0, 0.005]], 16, { matrix: cup, color: BAMBOO, jitter: 0.1, uv: (u, a) => [u * 2, a * 3] });
    const a = V(-0.02, 0.05, 0).applyMatrix4(m);
    const b = V(-0.02, 0.013, 0.4).applyMatrix4(m);
    reed.sweep([a, b], circle(0.0055, 7), { smooth: true, color: BAMBOO, uv: (r, l) => [r * 8, l * 3] });
  };
  ladle(-0.42, -0.07, 0.1);
  ladle(-0.2, -0.05, -0.16);

  stone.shade((x, y) => lerp(0.7, 1, clamp(y / 0.12 + 0.3, 0, 1)));
  addMesh(group, timber, lib.timber, 'chozuya-timber');
  addMesh(group, stone, lib.granite, 'chozuya-granite');
  addMesh(group, river, lib.pebble, 'chozuya-drain-stones');
  addMesh(group, tiles, lib.kawara, 'chozuya-kawara');
  addInstances(group, eaveEndGeometry(), lib.kawara, eaveEnds, 'chozuya-eave-ends');
  addMesh(group, reed, lib.fibre, 'chozuya-bamboo');

  /* ---------- basin, water and stream ---------- */
  const granite = textures.get('granite');
  // Hollowed wet granite, #252a2e at roughness 0.14 after the texture averages.
  const wet = new THREE.MeshStandardMaterial({
    map: granite.map, normalMap: granite.normalMap, roughnessMap: granite.roughnessMap, vertexColors: true,
    color: 0x6b767c, roughness: 0.18, normalScale: new THREE.Vector2(0.45, 0.45),
  });
  wet.name = 'wet-granite';
  addLanternGloss(wet, 0.45); // the shrine lanterns gleam on the wet rim
  const basin = new Mesher(205);
  const rings = [[0.56, 0.3, 0], [0.585, 0.325, 0.08], [0.6, 0.345, 0.3], [0.61, 0.355, 0.56], [0.608, 0.353, 0.68], [0.595, 0.34, 0.725], [0.57, 0.315, 0.742],
    [0.515, 0.26, 0.742], [0.492, 0.237, 0.725], [0.478, 0.223, 0.66], [0.45, 0.2, 0.42], [0.36, 0.14, 0.36], [0.001, 0.001, 0.35]];
  basin.add(loft(rings), {
    matrix: move(0, 0.03, 0),
    // Moss climbs the dry foot. The rim and the hollow stay dark and wet.
    color: (p) => { const m = clamp(1 - p.y / 0.42 + Math.sin(p.x * 9 + p.z * 6) * 0.16, 0, 1) * (Math.abs(p.x) > 0.46 || Math.abs(p.z) > 0.24 ? 1 : 0); return [lerp(1, 1.5, m), lerp(1, 2.3, m), lerp(1, 0.75, m)]; },
  });
  addMesh(group, basin, wet, 'chozuya-basin');

  const clock = { value: 0 };
  const landing = V(0.128, 0.715, 0.06);
  const surface = new THREE.MeshStandardMaterial({ color: 0x0d171b, roughness: 0.05, transparent: true, opacity: 0.72 });
  surface.name = 'basin-water';
  surface.onBeforeCompile = (shader) => {
    shader.uniforms.uClock = clock;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vPool;\nvarying vec3 vPoolX;\nvarying vec3 vPoolZ;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvPool = position.xz;\nvPoolX = normalMatrix * vec3(1.0, 0.0, 0.0);\nvPoolZ = normalMatrix * vec3(0.0, 0.0, 1.0);');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uClock;\nvarying vec2 vPool;\nvarying vec3 vPoolX;\nvarying vec3 vPoolZ;')
      .replace('#include <normal_fragment_maps>', /* glsl */ `
        vec2 fromFall = vPool - vec2(${landing.x.toFixed(3)}, ${landing.z.toFixed(3)});
        float away = length(fromFall) + 1e-4;
        // Rings leave the stream and fade. Two slow cross waves keep the far end alive.
        float ring = cos(away * 92.0 - uClock * 11.0) * 0.17 * exp(-away * 5.2) + cos(away * 61.0 - uClock * 8.3 + 1.7) * 0.08 * exp(-away * 3.4);
        vec2 tilt = fromFall / away * ring;
        tilt += vec2(cos(vPool.x * 31.0 + vPool.y * 17.0 - uClock * 2.1), cos(vPool.y * 37.0 - vPool.x * 13.0 + uClock * 1.7)) * 0.014;
        normal = normalize(normal - vPoolX * tilt.x - vPoolZ * tilt.y);`)
      .replace('#include <opaque_fragment>', /* glsl */ `
        float graze = 0.02 + 0.98 * pow(1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0), 5.0);
        outgoingLight += vec3(0.03, 0.055, 0.12) * graze * 1.6; // blue-hour sky under the eave
        diffuseColor.a = mix(diffuseColor.a, 1.0, graze);
        #include <opaque_fragment>`);
  };
  surface.customProgramCacheKey = () => 'elsewhere-basin-water';
  addLanternGloss(surface, 0.6); // the rings of the stream break the gleam up
  const pool = new Mesher(206);
  const poolAt = 0.715;
  pool.add(loft([[0.485, 0.23, 0], [0.24, 0.115, 0], [0.001, 0.001, 0]]), { matrix: move(0, poolAt, 0) });
  // The loft may wind down, so state the flat normal and draw both sides.
  for (let k = 0; k < pool.count; k++) pool.n.splice(k * 3, 3, 0, 1, 0);
  surface.side = THREE.DoubleSide;
  addMesh(group, pool, surface, 'chozuya-water', { cast: false });

  const stream = new THREE.MeshStandardMaterial({ color: 0xa9c4dc, roughness: 0.04, transparent: true, opacity: 0.5, depthWrite: false });
  stream.name = 'spout-stream';
  stream.onBeforeCompile = (shader) => {
    shader.uniforms.uClock = clock;
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vFall;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvFall = vec3(uv, position.y);');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uClock;\nvarying vec3 vFall;')
      .replace('#include <opaque_fragment>', /* glsl */ `
        float fall = vFall.y * 34.0 - uClock * 15.0;
        float body = 0.5 + 0.5 * sin(fall + 2.2 * sin(vFall.x * 6.2832 + fall * 0.31));
        float edge = pow(max(1.0 - abs(dot(normal, normalize(vViewPosition))), 0.0), 2.0);
        outgoingLight += vec3(0.05, 0.08, 0.14) * (0.25 + edge * 1.5 + 0.5 * body * body);
        diffuseColor.a = clamp(0.2 + edge * 0.6 + body * 0.18, 0.0, 0.9);
        #include <opaque_fragment>`);
  };
  stream.customProgramCacheKey = () => 'elsewhere-spout-stream';
  const fall = new Mesher(207);
  const mouth = to.clone().add(V(0, -0.008, 0));
  const path = Array.from({ length: 15 }, (_, k) => { const t = k / 14; return V(lerp(mouth.x, landing.x, t), lerp(mouth.y, landing.y, t * t * 0.85 + t * 0.15), lerp(mouth.z, landing.z, t)); });
  fall.sweep(path, circle(0.0125, 10), { smooth: true, up: V(1, 0, 0), scale: (t) => 1.1 - 0.55 * t + 0.6 * Math.max(0, t - 0.9) * 10 * 0.3, uv: (r, a, e, t) => [t, a], caps: false });
  addMesh(group, fall, stream, 'chozuya-stream', { cast: false });

  site.box(-0.62, 0.62, -0.56, 0.37);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) site.round(sx * px, sz * pz, 0.09);

  return {
    group,
    update(dt, time) { clock.value = time % 3600; },
    resolveCollision: (pos, radius) => site.resolve(pos, radius),
    waterPoint: site.world(landing.x, landing.y, landing.z),
    floorHeight: site.y + floorTop,
    dispose() {
      disposeTree(group);
      for (const material of [wet, surface, stream]) material.dispose();
      lib.release();
    },
  };
}

/* ================================================================== */
/* Ema rack                                                           */
/* ================================================================== */

/**
 * Eight plaques in a 4 x 2 sheet. The lower 20% of each cell holds swatches: cord on the left and bare wood on the right.
 * The pictures are brush shapes. The writing is loose strokes, so nothing here is a real name or a real word.
 */
function emaTextures(anisotropy) {
  const size = 1024;
  const next = random(301);
  const streak = Float32Array.from({ length: 256 }, () => next());
  // Loose brush marks in five columns: [x0, y0, x1, y1, middle x, middle y].
  const strokes = Array.from({ length: 8 }, () => Array.from({ length: 26 }, () => {
    const x = (Math.floor(next() * 5) / 4 - 0.5) * 0.5;
    const y = (next() - 0.5) * 0.42;
    const l = 0.02 + next() * 0.035;
    const a = next() < 0.5 ? 0 : 1.2 + next() * 0.7;
    return [x - Math.cos(a) * l, y - Math.sin(a) * l, x + Math.cos(a) * l, y + Math.sin(a) * l, x, y];
  }));
  const seg = (x, y, x0, y0, x1, y1) => {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const t = clamp(((x - x0) * dx + (y - y0) * dy) / (dx * dx + dy * dy), 0, 1);
    return Math.hypot(x - x0 - dx * t, y - y0 - dy * t);
  };
  const ink = (d, w) => clamp((w - d) / 0.008 + 0.5, 0, 1);
  // Each picture gets x -0.5..0.5 and y -0.35..0.35 and returns [cover, r, g, b].
  const red = [168, 42, 26];
  const black = [34, 28, 26];
  const pictures = [
    (x, y) => [ink(Math.hypot(x, y - 0.03), 0.16), ...red], // sun
    (x, y) => [Math.max(ink(seg(x, y, -0.24, 0.15 + x * x * 0.5, 0.24, 0.15 + x * x * 0.5), 0.026), ink(seg(x, y, -0.17, 0.06, 0.17, 0.06), 0.017), ink(seg(x, y, -0.13, 0.14, -0.15, -0.22), 0.022), ink(seg(x, y, 0.13, 0.14, 0.15, -0.22), 0.022)), ...red], // torii
    (x, y) => { const h = 0.17 - Math.abs(x) * 0.85 + 0.12 * x * x; return [y < h && y > -0.2 ? (y > 0.06 + 0.025 * Math.sin(x * 50) ? 0.75 : 0.9) : 0, ...(y > 0.06 + 0.025 * Math.sin(x * 50) ? [232, 230, 222] : [52, 78, 112])]; }, // mountain
    (x, y) => { const a = Math.atan2(y, x); const r = Math.hypot(x, y); const petal = 0.12 + 0.07 * Math.abs(Math.cos(a * 2.5)); return [r < 0.03 ? 0 : ink(r, petal), 214, 142, 150]; }, // blossom
    (x, y) => [Math.max(...[0.16, 0.115, 0.07].map((r) => ink(Math.abs(Math.hypot(((x + 0.5 + 0.17) % 0.34) - 0.17, y + 0.12) - r), 0.011))), 44, 72, 110], // waves
    (x, y) => [Math.max(ink(seg(x, y, -0.2, -0.16, 0.05, 0.02), 0.018), ink(seg(x, y, 0.05, 0.02, 0.2, 0.2), 0.013), ink(Math.hypot((x - 0.08) / 1.8, y - 0.1), 0.05), ink(Math.hypot((x + 0.06) / 2, y + 0.02), 0.045)), 48, 66, 42], // pine
  ];
  return paintTextures('ema', size, 0.8, (i, u, v) => {
    const column = Math.floor(u * 4);
    const cell = Math.floor(v * 2) * 4 + column;
    const cu = (u * 4) % 1;
    const cv = (v * 2) % 1;
    if (cv < 0.16 && cu < 0.42) { // cord: dyed red or plain hemp
      const twist = 0.72 + 0.28 * Math.sin((cu + cv) * 180);
      const c = cell % 2 ? [150, 118, 74] : [158, 26, 20];
      return [c[0] * twist, c[1] * twist, c[2] * twist, twist, 0.9];
    }
    const line = streak[Math.floor(cv * 150 + Math.sin(cu * 7 + cell) * 2 + 60 + cell * 9) & 255];
    const age = 0.74 + streak[cell * 7] * 0.26;
    const bare = age * (0.86 + line * 0.2);
    let cover = 0;
    let paint = black;
    if (cv > 0.2) {
      const x = cu - 0.5;
      const y = ((cv - 0.2) / 0.8 - 0.5) * 0.8;
      if (cell < 6) { const [c, ...p] = pictures[cell](x, y); cover = c; paint = p; } else {
        for (const m of strokes[cell]) {
          if (Math.abs(x - m[4]) > 0.07 || Math.abs(y - m[5]) > 0.07) continue;
          cover = Math.max(cover, ink(seg(x, y, m[0], m[1], m[2], m[3]), 0.0075));
        }
      }
      cover *= 0.72 + line * 0.24; // the grain shows through old paint
    }
    return [lerp(196 * bare, paint[0], cover), lerp(158 * bare, paint[1], cover), lerp(112 * bare, paint[2], cover), line * 0.9 - cover * 0.3, 0.8 - cover * 0.12];
  }, { repeat: false, anisotropy, rows: size / 2 });
}

/** Prayer plaque stand, 2.4 m wide and 1.9 m tall, with 36 plaques that clatter as each gust goes by. */
export function createEmaRack({ textures, windField, position = [0, 0, 0], rotationY = 0 }) {
  const wind = windField ?? new WindField();
  const site = new Site(position, rotationY);
  const { group } = site;
  group.name = 'ema-kake';
  const lib = acquireMaterials(textures);
  const timber = new Mesher(311);
  const stone = new Mesher(312);
  const post = 1.03;
  const bars = [1.42, 1.1, 0.78];

  for (const s of [-1, 1]) {
    stone.box([s * post, -0.04, 0], [0.28, 0.3, 0.36], { color: ROCK, chamfer: 0.035, stone: true });
    timber.box([s * post, 0.87, 0], [0.105, 1.56, 0.105], { color: OLD, chamfer: 0.009 });
    // Raking struts hold the rack against wind.
    timber.beam(V(s * post, 0.12, -0.36), V(s * post, 0.86, -0.04), 0.06, 0.07, { color: OLD });
    stone.box([s * post, -0.06, -0.38], [0.2, 0.26, 0.2], { color: ROCK, chamfer: 0.03, stone: true });
    // Gable end frame that carries the roof.
    timber.beam(V(s * post, 1.6, -0.3), V(s * post, 1.6, 0.3), 0.07, 0.08, { color: OLD });
    timber.box([s * post, 1.73, 0], [0.07, 0.2, 0.07], { color: OLD });
  }
  for (const y of bars) timber.box([0, y, 0], [post * 2 + 0.24, 0.06, 0.035], { color: OLD });
  timber.box([0, 0.34, 0], [post * 2 + 0.2, 0.08, 0.04], { color: OLD });
  timber.box([0, 1.6, 0], [post * 2 + 0.26, 0.09, 0.06], { color: OLD });
  // Thin back slats keep the plaques off the rain side.
  for (let k = 0; k < 15; k++) timber.box([lerp(-0.94, 0.94, k / 14), 0.97, -0.035], [0.05, 1.2, 0.014], { color: DARK, chamfer: 0.002 });

  // Board roof: three lapped courses to a side, 2.4 m long, with a curved fall and a ridge cap.
  for (const s of [-1, 1]) {
    timber.box([0, 1.655, s * 0.3], [post * 2 + 0.3, 0.05, 0.05], { color: OLD });
    const edge = [[0.02, 1.853], [0.17, 1.782], [0.31, 1.722], [0.44, 1.678]];
    for (let k = 0; k < 3; k++) {
      const [z0, y0] = edge[k];
      const [z1, y1] = edge[k + 1];
      const over = 0.05;
      for (let j = 0; j < 4; j++) {
        const x = -1.2 + (j + 0.5) * 0.6;
        const m = new THREE.Matrix4().makeRotationX(s * Math.atan2(y0 - y1, z1 - z0)).setPosition(x, (y0 + y1) / 2 + (2 - k) * 0.004 + 0.008, s * ((z0 + z1) / 2 + over / 2));
        timber.box([0, 0, 0], [0.599, 0.018, z1 - z0 + over], { matrix: m, color: OLD.map((c) => c * 0.9), jitter: 0.2, chamfer: 0.003 });
      }
    }
    timber.beam(V(s * 1.19, 1.62, 0.43), V(s * 1.19, 1.835, 0.0), 0.025, 0.09, { color: OLD });
    timber.beam(V(s * 1.19, 1.62, -0.43), V(s * 1.19, 1.835, 0.0), 0.025, 0.09, { color: OLD });
  }
  timber.box([0, 1.872, 0], [2.42, 0.045, 0.11], { color: OLD, chamfer: 0.01 });

  stone.shade((x, y) => lerp(0.66, 1, clamp(y / 0.1, 0, 1)));
  timber.shade((x, y) => lerp(0.62, 1, clamp((y - 0.08) / 0.4, 0, 1)));
  addMesh(group, timber, lib.timber, 'ema-rack-timber');
  addMesh(group, stone, lib.granite, 'ema-rack-granite');

  /* ---------- plaques ---------- */
  // One plaque hangs from its origin, the peg. 15 cm wide, 10 cm tall and 8 mm thick.
  const plaque = new Mesher(313);
  const half = 0.075;
  const outline = [[-half, -0.155], [half, -0.155], [half, -0.092], [0, -0.056], [-half, -0.092]];
  const sheet = (x, y) => [0.5 + x * 6.2, 0.2 + ((y + 0.155) / 0.099) * 0.8 * 0.985 + 0.004];
  const wood = [0.7, 0.08];
  const thick = 0.008;
  const white = [1, 1, 1];
  for (const s of [-1, 1]) plaque.face(outline.map(([x, y]) => V(x, y, (s * thick) / 2)), V(0, 0, s), outline.map(([x, y]) => sheet(x * s, y)), white);
  outline.forEach((q, k) => {
    const r = outline[(k + 1) % outline.length];
    const n = V(r[1] - q[1], q[0] - r[0], 0).normalize();
    plaque.face([V(q[0], q[1], -thick / 2), V(r[0], r[1], -thick / 2), V(r[0], r[1], thick / 2), V(q[0], q[1], thick / 2)], n, [wood, [0.8, 0.08], [0.8, 0.1], [0.7, 0.1]], [0.75, 0.75, 0.75]);
  });
  const cordUv = (round, along, e, t) => [0.08 + t * 0.2, 0.03 + ((along * 2) % 0.1)];
  for (const s of [-1, 1]) plaque.sweep([V(s * 0.003, 0.002, -0.008), V(s * 0.011, -0.035, 0), V(s * 0.004, -0.072, thick / 2 + 0.002)], circle(0.0019, 5), { smooth: true, up: V(0, 0, 1), color: white, uv: cordUv });
  plaque.add(new THREE.SphereGeometry(0.005, 6, 5), { matrix: move(0, -0.074, thick / 2 + 0.002), uv: () => [0.2, 0.08] });
  const geometry = plaque.build();

  const count = 36;
  const cell = new Float32Array(count * 2);
  const beat = new Float32Array(count);
  const matrices = [];
  const next = random(314);
  const turn = new THREE.Quaternion();
  for (let k = 0; k < count; k++) {
    const row = Math.floor(k / 12);
    const x = lerp(-0.915, 0.915, (k % 12) / 11) + (next() - 0.5) * 0.012;
    // One visitor hung a plaque face down. Most show the picture side.
    turn.setFromEuler(new THREE.Euler(0.05 + next() * 0.05, (next() - 0.5) * 0.16 + (next() < 0.08 ? Math.PI : 0), (next() - 0.5) * 0.13));
    matrices.push(new THREE.Matrix4().compose(V(x, bars[row] + 0.026, 0.029 + next() * 0.004), turn, V(1, 1, 1)));
    const picture = Math.floor(next() * 8);
    cell[k * 2] = (picture % 4) / 4;
    cell[k * 2 + 1] = Math.floor(picture / 4) / 2;
    beat[k] = next() * TAU;
  }
  geometry.setAttribute('cell', new THREE.InstancedBufferAttribute(cell, 2));
  geometry.setAttribute('beat', new THREE.InstancedBufferAttribute(beat, 1));
  // The sheet coordinates move to the cell here, so the shader changes only the offset.
  const uv = geometry.attributes.uv;
  for (let k = 0; k < uv.count; k++) uv.setXY(k, uv.getX(k) / 4, uv.getY(k) / 2);
  const painted = emaTextures(textures.anisotropy ?? 8);
  const face = new THREE.MeshStandardMaterial({ ...painted, vertexColors: true });
  face.name = 'ema-plaque';
  const mesh = addInstances(group, geometry, face, matrices, 'ema-plaques');
  windMesh(mesh, wind, 'ema', 'attribute vec2 cell;\nattribute float beat;', /* glsl */ `
  #ifdef USE_INSTANCING
    mat4 hung = modelMatrix * instanceMatrix;
    vec3 peg = hung[3].xyz;
    vec3 air = transpose(mat3(hung)) * valleyWind(peg, uWindTime);
    float gust = valleyGust(peg.xz, uWindTime);
    float speed = length(air.xz);
    // A 12 cm pendulum beats at about 1.4 Hz. The bar stops the backward swing, so it clatters.
    float t = uWindTime;
    float swing = sin(t * 8.8 + beat) * (0.02 + 0.055 * speed * gust) + sin(t * 13.7 + beat * 2.3) * 0.02 * speed * gust;
    float pitch = 0.035 * abs(air.z) + swing;
    float stop = -0.02;
    pitch = pitch < stop ? stop + (stop - pitch) * 0.45 : pitch;
    float roll = 0.028 * air.x + sin(t * 7.1 + beat * 1.7) * 0.03 * speed * gust;
    float yaw = sin(t * 5.3 + beat * 3.1) * (0.02 + 0.09 * gust * min(speed, 2.0));
    mat3 turn = swayTurn(vec3(1.0, 0.0, 0.0), -pitch) * swayTurn(vec3(0.0, 0.0, 1.0), roll) * swayTurn(vec3(0.0, 1.0, 0.0), yaw);
    p = turn * p;
    n = turn * n;
  #endif`);
  const patch = face.onBeforeCompile;
  face.onBeforeCompile = (shader) => {
    patch(shader);
    shader.vertexShader = shader.vertexShader.replace('#include <uv_vertex>', '#include <uv_vertex>\nvMapUv += cell; vNormalMapUv += cell; vRoughnessMapUv += cell;');
  };
  face.customProgramCacheKey = () => 'elsewhere-ema-face';

  site.box(-1.14, 1.14, -0.42, 0.12);

  return {
    group,
    /** The shader reads the shared wind clock, so the plaques need no work here. */
    update(dt, time) { if (!windField) wind.update(time); },
    resolveCollision: (pos, radius) => site.resolve(pos, radius),
    dispose() {
      disposeTree(group);
      for (const texture of Object.values(painted)) texture.dispose();
      lib.release();
    },
  };
}

/* ================================================================== */
/* Chochin post                                                       */
/* ================================================================== */

const chochinPaper = new WeakMap();

/** Kozo washi over a helical bamboo rib, lit from inside. Shared by every lantern with the same textures. */
function acquirePaper(textures) {
  let entry = chochinPaper.get(textures);
  if (!entry) {
    const washi = textures.get('washi');
    const material = new THREE.MeshStandardMaterial({ map: washi.map, roughnessMap: washi.roughnessMap, color: 0xe6dcc8, emissive: 0xffffff });
    material.name = 'chochin-washi';
    material.onBeforeCompile = (shader) => {
      shader.uniforms.uFibre = { value: washi.translucencyMap };
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float lamp;\nvarying vec3 vPaper;\nvarying vec3 vPaperUp;\nvarying float vLamp;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvPaper = position; vPaperUp = normalMatrix * vec3(0.0, 1.0, 0.0); vLamp = lamp;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>
uniform sampler2D uFibre;
varying vec3 vPaper;
varying vec3 vPaperUp;
varying float vLamp;`)
        // Paper swells between the ribs. The rib is one helix with a 2 cm pitch.
        .replace('#include <normal_fragment_maps>', /* glsl */ `
          float turnAt = atan(vPaper.x, vPaper.z) / 6.2831853;
          float rib = vPaper.y / 0.02 + turnAt;
          float phase = fract(rib) - 0.5; // 0 is the middle of the paper and 0.5 is the rib
          float fine = clamp(1.0 - fwidth(vPaper.y) / 0.009, 0.0, 1.0); // far lanterns fade the ribs, so they never shimmer
          normal = normalize(normal + normalize(vPaperUp) * phase * 0.95 * fine);`)
        .replace('#include <emissivemap_fragment>', /* glsl */ `
          float fibre = texture2D(uFibre, vMapUv).r;
          float up = clamp((vPaper.y + 0.19) / 0.38, 0.0, 1.0);
          float toRib = 0.5 - abs(phase);
          float shade = mix(1.0, mix(0.34, 1.0, smoothstep(0.03, 0.17, toRib)), fine);
          shade *= mix(0.86, 1.0, 1.0 - 0.5 * abs(phase) * 2.0);
          float facing = abs(dot(normal, normalize(vViewPosition)));
          // Candle at 2500 K: bright low belly, amber crown, redder where the view crosses more paper.
          float near = 0.17 / (0.17 + pow(abs(up - 0.4), 2.0) * 1.15);
          vec3 glow = mix(vec3(0.60, 0.19, 0.045), vec3(1.0, 0.44, 0.105), smoothstep(0.15, 0.95, near * (0.45 + 0.55 * facing)));
          float light = near * mix(0.42, 1.0, pow(facing, 0.75)) * shade * (0.52 + 0.5 * fibre);
          // A cherry crest in thin ink, front and back.
          vec2 mon = vec2((abs(turnAt) < 0.25 ? turnAt : (0.5 - abs(turnAt)) * sign(turnAt)) * 0.86, vPaper.y + 0.005);
          float r = length(mon);
          float leaf = abs(fract(atan(mon.x, mon.y) * 0.7957747 + 0.5) - 0.5) * 2.0;
          float petal = 0.066 - 0.03 * leaf * leaf * leaf - 0.011 * (1.0 - smoothstep(0.0, 0.2, leaf));
          float soft = fwidth(r) + 0.0012;
          float inkOn = (1.0 - smoothstep(petal - soft, petal + soft, r)) * smoothstep(0.009, 0.009 + soft, r) * smoothstep(0.0, soft, (1.0 - leaf) * r * 0.6 - 0.0014);
          light *= 1.0 - 0.66 * inkOn;
          diffuseColor.rgb *= 1.0 - 0.75 * inkOn;
          vec3 sky = vec3(0.145, 0.254, 0.552) * pow(max(1.0 - facing, 0.0), 3.0) * (0.35 + 0.65 * up) * 0.16; // cool rim, #6a8bc4
          totalEmissiveRadiance = glow * light * vLamp * 0.84 + sky;`);
    };
    material.customProgramCacheKey = () => 'elsewhere-chochin';
    entry = { material, refs: 0 };
    chochinPaper.set(textures, entry);
  }
  entry.refs++;
  return {
    material: entry.material,
    release() { if (--entry.refs === 0) { entry.material.dispose(); chochinPaper.delete(textures); } },
  };
}

/** 2400 K. The power is in candela for an eye used to the dark: the nearest steps get about four times the light of the sky. */
const CHOCHIN = { color: 0xff9e46, power: 7, radius: 10 };

/**
 * Cedar lantern post. The arm reaches to local +Z, so turn that side to the path. The post throws a soft shadow away from its lantern.
 * light: false leaves out the PointLight. glowAnchor.solo is then true, and only materials that read the lantern slots show its light.
 * stairShadow: true moves most of the light into a downward SpotLight with one still 512 px shadow map, so each step shades the next.
 * The light on the ground stays about the same, for a fair comparison. It costs one shadow map in every standard material.
 */
export function createChochinPost({ textures, windField, position = [0, 0, 0], rotationY = 0, height = 2.15, light: lit = true, stairShadow = false }) {
  const wind = windField ?? new WindField();
  const site = new Site(position, rotationY);
  const { group } = site;
  group.name = 'chochin-post';
  const lib = acquireMaterials(textures);
  const paper = acquirePaper(textures);
  const seed = Math.abs(Math.round(site.x * 71 + site.z * 37)) + 1;
  const timber = new Mesher(400 + seed);
  const stone = new Mesher(401 + seed);
  const reach = 0.4;
  const armY = height - 0.2;

  stone.lathe([[0.2, -0.25], [0.195, 0.05], [0.165, 0.1], [0.09, 0.115], [0, 0.115]], 11, { matrix: new THREE.Matrix4().makeRotationY(seed), color: ROCK, jitter: 0.12 });
  timber.box([0, (height + 0.05) / 2, 0], [0.105, height - 0.05, 0.105], { color: CEDAR, chamfer: 0.012 });
  // The arm bows up and runs through the post, with a wedge behind.
  const arm = Array.from({ length: 11 }, (_, k) => { const t = k / 10; const z = lerp(-0.17, reach + 0.09, t); return V(0, armY + 0.055 * Math.sin(clamp((z + 0.05) / 0.5, 0, 1) * Math.PI * 0.62), z); });
  timber.sweep(arm, rect(0.052, 0.07), { color: CEDAR });
  timber.box([0, armY + 0.045, -0.075], [0.03, 0.03, 0.07], { color: DARK });
  const brace = Array.from({ length: 8 }, (_, k) => { const a = (k / 7) * Math.PI / 2; return V(0, armY - 0.3 + 0.29 * Math.sin(a), 0.045 + 0.2 * (1 - Math.cos(a))); });
  timber.sweep(brace, rect(0.036, 0.042), { up: V(1, 0, 0), color: CEDAR });
  // Rooflet: curved boards lean over the lantern, with battens and a ridge cap.
  const roofY = (z) => height + 0.095 - 0.26 * (z - 0.2) ** 2;
  for (const s of [-1, 1]) {
    const fall = (u, z) => V(s * u * 0.25, roofY(z) - 0.125 * u ** 1.4 + 0.022 * u ** 4, z);
    // Three long boards lap down each side and follow the curve of the arm.
    for (let k = 0; k < 3; k++) {
      const u = (k + 0.5) / 3;
      const across = fall(u + 0.1, 0.2).sub(fall(u - 0.1, 0.2)).normalize();
      const up = V(-across.y * s, Math.abs(across.x), 0);
      const board = Array.from({ length: 11 }, (_, j) => fall(u, lerp(-0.13, 0.62, j / 10)).addScaledVector(up, 0.006 * (2 - k)));
      timber.sweep(board, rect(0.106, 0.013), { up, color: CEDAR.map((c) => c * 0.88), jitter: 0.18 });
    }
    for (const z of [-0.11, 0.6]) timber.sweep(Array.from({ length: 7 }, (_, j) => fall(j / 6, z).add(V(0, -0.02, 0))), rect(0.022, 0.036), { color: CEDAR });
  }
  timber.sweep(Array.from({ length: 9 }, (_, k) => { const z = lerp(-0.145, 0.635, k / 8); return V(0, roofY(z) + 0.012, z); }), rect(0.07, 0.026), { color: CEDAR });
  timber.beam(V(0, height - 0.02, 0), V(0, height + 0.075, 0), 0.05, 0.05, { color: CEDAR });
  timber.beam(V(0, arm[9].y, arm[9].z - 0.05), V(0, roofY(arm[9].z) - 0.01, arm[9].z - 0.05), 0.036, 0.036, { color: CEDAR });
  timber.shade((x, y, z) => lerp(0.5, 1, clamp((y - 0.1) / 0.5, 0, 1)) * (y > height - 0.02 ? 0.9 : 1));
  stone.shade((x, y) => lerp(0.62, 1, clamp(y / 0.09, 0, 1)));
  addMesh(group, timber, lib.timber, 'chochin-post-timber');
  addMesh(group, stone, lib.granite, 'chochin-post-stone');

  /* ---------- the lantern hangs from the arm ---------- */
  const hook = V(0, armY + 0.02, reach);
  const swing = new THREE.Group();
  swing.name = 'chochin';
  swing.position.copy(hook);
  group.add(swing);
  const drop = -0.085 - 0.225; // middle of the lantern
  const dark = new Mesher(402 + seed);
  const collar = (y, s) => dark.lathe([[0.062, y - s * 0.004], [0.076, y - s * 0.004], [0.0765, y], [0.074, y + s * 0.03], [0.069, y + s * 0.034], [0.061, y + s * 0.034], [0.06, y]], 32, { matrix: move(0, drop, 0) });
  collar(0.191, 1);
  collar(-0.191, -1);
  dark.add(new THREE.TorusGeometry(0.062, 0.0028, 6, 20, Math.PI), { matrix: move(0, drop + 0.222, 0) });
  dark.lathe([[0.066, 0], [0.066, 0.006], [0.02, 0.01], [0, 0.01]], 24, { matrix: move(0, drop - 0.226, 0) });
  addMesh(swing, dark, lib.lacquer, 'chochin-collars', { cast: !stairShadow }); // the spot stands inside the collars
  const cord = new Mesher(403 + seed);
  cord.sweep([V(0, 0.03, 0), V(0, -0.028, 0)], circle(0.0055, 7), { smooth: true, up: V(0, 0, 1), color: RED, uv: (r, a, e, t) => [t, a * 8] });
  const tail = drop - 0.226;
  cord.sweep([V(0, tail, 0), V(0, tail - 0.045, 0)], circle(0.004, 6), { smooth: true, up: V(0, 0, 1), color: RED, uv: (r, a, e, t) => [t, a * 8] });
  cord.lathe([[0, 0.012], [0.011, 0.006], [0.013, -0.004], [0.008, -0.012], [0.012, -0.022], [0.02, -0.12], [0.012, -0.122], [0, -0.115]], 12, { matrix: move(0, tail - 0.05, 0), color: RED, uv: (u, a) => [u, a * 5] });
  addMesh(swing, cord, lib.fibre, 'chochin-cord');

  const body = new Mesher(404);
  const rows = 30;
  const skin = Array.from({ length: rows + 1 }, (_, k) => {
    const y = lerp(-0.193, 0.193, k / rows);
    const s = Math.abs(y / 0.193);
    return [0.0725 + (0.14 - 0.0725) * (1 - s ** 2.7) ** 0.72, y];
  });
  body.lathe(skin, 48, { uv: (u, a) => [u * 0.9, a] });
  const bodyGeometry = body.build();
  const lampValues = new Float32Array(bodyGeometry.attributes.position.count).fill(1);
  const lampAttribute = new THREE.BufferAttribute(lampValues, 1).setUsage(THREE.DynamicDrawUsage);
  bodyGeometry.setAttribute('lamp', lampAttribute);
  const paperMesh = addMesh(swing, bodyGeometry, paper.material, 'chochin-paper', { cast: false });
  paperMesh.position.y = drop;

  const glowColor = new THREE.Color(CHOCHIN.color);
  const lampY = drop - 0.03;
  const lights = []; // [light, its power]
  let light = null;
  if (lit) {
    light = new THREE.PointLight(glowColor, 0, CHOCHIN.radius, 2);
    light.name = 'chochin-light';
    light.position.y = lampY;
    swing.add(light);
    lights.push([light, CHOCHIN.power * (stairShadow ? 0.3 : 1)]);
    if (stairShadow) {
      // It does not swing, because its shadow map is drawn once.
      const spot = new THREE.SpotLight(glowColor, 0, CHOCHIN.radius, 1.25, 0.35, 2);
      spot.name = 'chochin-stair-light';
      spot.position.set(hook.x, hook.y + lampY, hook.z);
      spot.target.position.set(hook.x, 0, hook.z);
      spot.castShadow = true;
      spot.shadow.mapSize.set(512, 512);
      spot.shadow.camera.near = 0.1;
      spot.shadow.bias = -0.002;
      spot.shadow.normalBias = 0.03;
      spot.shadow.radius = 3;
      spot.shadow.autoUpdate = false;
      spot.shadow.needsUpdate = true;
      group.add(spot, spot.target);
      lights.push([spot, CHOCHIN.power * 0.7]);
    }
    for (const [lamp, power] of lights) lamp.intensity = power;
  }
  const pendulum = new Pendulum(site, wind, swing, { length: 0.34, push: 0.62, damping: 1.1, limit: 0.32 });
  const lightPos = site.world(hook.x, hook.y + lampY, hook.z);
  site.round(0, 0, 0.12);
  // half is a little over half the timber, because a square post is wider across its corners.
  const postAxis = { x: site.x, z: site.z, top: site.y + height + 0.05, half: 0.058 };
  const removePost = light ? standPost(postAxis) : null;

  return {
    group,
    update(dt, time) {
      if (!windField) wind.update(time);
      pendulum.update(dt, time);
      swing.rotation.y = 0.12 * Math.sin(time * 0.53 + seed) + 0.05 * Math.sin(time * 1.31 + seed * 2);
      const f = flicker(time, seed);
      lampValues.fill(1 + (f - 1) * 0.55);
      lampAttribute.needsUpdate = true;
      for (const [lamp, power] of lights) lamp.intensity = power * f;
      // Follow the swing for sound and reflections.
      const local = V(0, lampY, 0).applyEuler(swing.rotation).add(hook);
      lightPos.copy(site.world(local.x, local.y, local.z));
    },
    lightPos,
    light,
    /** For setGlow in Atmosphere.js. position is live. power has no flicker in it. */
    glowAnchor: { position: lightPos, color: glowColor, power: CHOCHIN.power, radius: CHOCHIN.radius, postAxis, solo: !light, seed },
    resolveCollision: (pos, radius) => site.resolve(pos, radius),
    dispose() {
      removePost?.();
      disposeTree(group);
      paper.release();
      lib.release();
    },
  };
}

/* ================================================================== */
/* Lantern launch station                                             */
/* ================================================================== */

/** Woven rush mat. Rushes run along u and pairs of warp threads cross them. */
function matTextures(anisotropy) {
  const size = 512;
  const next = random(501);
  const rush = Float32Array.from({ length: 128 }, () => next());
  return paintTextures('goza', size, 1.3, (i, u, v) => {
    const row = Math.floor(v * 128);
    const warp = u * 32;
    const over = (Math.floor(warp) + row) % 2 ? 1 : -1;
    const bow = Math.sin((warp % 1) * Math.PI);
    const round = Math.sin(((v * 128) % 1) * Math.PI);
    const pinch = 1 - bow;
    const tone = 0.7 + rush[row] * 0.3 + (rush[(row * 7 + Math.floor(u * 9)) % 128] - 0.5) * 0.14;
    const s = tone * (0.68 + 0.32 * round) * (1 - pinch * 0.22);
    return [168 * s, 150 * s, 92 * s, round * 2 + over * bow * 1.1, 0.78 + pinch * 0.12];
  }, { anisotropy });
}

/**
 * The place where families get their lanterns ready. The river is toward local +Z.
 * Somebody has just gone to the water: three lanterns wait on the bench, the wax is open and the coals still glow.
 */
export function createLanternLaunchStation({ textures, position = [0, 0, 0], rotationY = 0 }) {
  const site = new Site(position, rotationY);
  const { group } = site;
  group.name = 'lantern-launch-station';
  const lib = acquireMaterials(textures);
  const timber = new Mesher(511);
  const stone = new Mesher(512);
  const reed = new Mesher(513);
  const river = new Mesher(519);
  const paper = new Mesher(514);
  const top = 0.4;

  // Low cedar bench: one thick worn plank on two slab legs with a wedged tie.
  timber.box([0, top - 0.0275, -0.18], [1.42, 0.055, 0.21], { color: CEDAR.map((c) => c * 1.3), chamfer: 0.008 });
  timber.box([0, top - 0.0285, 0.035], [1.42, 0.055, 0.21], { color: CEDAR.map((c) => c * 1.2), chamfer: 0.008 });
  for (const s of [-1, 1]) {
    timber.box([s * 0.55, (top - 0.055) / 2 - 0.02, -0.072], [0.055, top - 0.02, 0.36], { color: CEDAR, chamfer: 0.008 });
    timber.box([s * 0.612, 0.16, -0.072], [0.028, 0.06, 0.03], { color: DARK });
  }
  timber.box([0, 0.16, -0.072], [1.3, 0.075, 0.032], { color: CEDAR });

  // Launch stones at the water side and wet cobbles near the brazier.
  const wetRock = [0.26, 0.28, 0.3];
  for (const [x, z, rx, rz, turn] of [[-0.42, 1.48, 0.36, 0.25, 0.2], [0.33, 1.56, 0.4, 0.27, -0.25], [-0.02, 2.02, 0.44, 0.27, 0.1]]) cobble(river, x, z, rx, 0.085, rz, turn, [0.55, 0.57, 0.6]);
  for (let k = 0; k < 46; k++) {
    const { next } = river;
    const a = next() * TAU;
    const r = 0.27 + next() ** 0.7 * 0.62;
    const x = 1.08 + Math.cos(a) * r;
    const z = 0.1 + Math.sin(a) * r;
    if (x < 0.78 && z < 1.12) continue;
    const size = 0.035 + next() * 0.055;
    cobble(river, x, z, size, size * 0.6, size * (0.65 + next() * 0.3), next() * 6, wetRock);
  }

  /* ---------- lanterns, folded flat ---------- */
  // Flat outline: a straight rim toward the front, a wide belly and a round crown. t is 0 at the rim.
  const girth = (t) => (t < 0.35 ? lerp(0.15, 0.2, Math.sin((t / 0.35) * Math.PI / 2)) : 0.2 * Math.sqrt(Math.max(0, 1 - ((t - 0.35) / 0.65) ** 2)));
  const tall = 0.36;
  const side = Array.from({ length: 13 }, (_, k) => { const t = Math.sin((k / 12) * Math.PI / 2); return [girth(t), t * tall - tall / 2]; });
  const petal = [...side, ...side.slice(0, -1).reverse().map(([x, y]) => [-x, y])];
  const folded = (x, z, y, turn) => {
    for (let k = 0; k < 6; k++) {
      const s = 1 - k * 0.01;
      const m = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(-Math.PI / 2 + (paper.next() - 0.5) * 0.01, 0, turn + (paper.next() - 0.5) * 0.05))
        .scale(V(s, s, 1)).setPosition(x, y + 0.0035 + k * 0.0052, z);
      paper.prism(petal, 0.0034, { matrix: m, color: [1, 0.97, 0.9], jitter: 0.07, stone: true });
    }
    // Glued panel seams show as low ridges on the top sheet.
    const lift = new THREE.Matrix4().makeRotationY(turn).setPosition(x, y + 0.0318, z);
    for (const a of [-0.66, -0.33, 0, 0.33, 0.66]) {
      const p = Array.from({ length: 9 }, (_, j) => { const t = lerp(0.01, 0.95, j / 8); return V(a * girth(t), 0, tall / 2 - t * tall).applyMatrix4(lift); });
      paper.sweep(p, rect(0.006, 0.0014), { color: [0.86, 0.79, 0.67], uv: (r, l) => [0.3 + r, l] });
    }
    // One turn of hemp cord with a small bow keeps each lantern flat.
    const w = girth(0.42) + 0.004;
    const tie = [[-w, -0.031], [-w, 0.0005], [0, 0.0035], [w, 0.0005], [w, -0.031]].map(([px, py]) => V(px, py, tall * 0.08).applyMatrix4(lift));
    reed.sweep(tie, circle(0.0022, 6), { smooth: true, color: STRAW, up: V(Math.sin(turn), 0, Math.cos(turn)), uv: (r, l) => [r * 20, l * 7] });
    for (const s of [-1, 1]) {
      const bow = Array.from({ length: 9 }, (_, j) => { const a = (j / 8) * TAU; return V(s * 0.02 * (1 - Math.cos(a)), 0.006, tall * 0.08 + 0.011 * Math.sin(a)).applyMatrix4(lift); });
      bow[8].copy(bow[0]);
      reed.sweep(bow, circle(0.0019, 5), { smooth: true, color: STRAW, uv: (r, l) => [r * 20, l * 7] });
    }
  };
  folded(-0.45, -0.07, top, 0.1);
  folded(-0.37, -0.075, top + 0.0335, -0.24);
  folded(0.05, -0.075, top, 0.04);

  /* ---------- hoops, saucer, wax and lighter ---------- */
  const hoop = (centre, tilt) => {
    const path = Array.from({ length: 41 }, (_, k) => { const a = (k / 40) * TAU; return V(Math.cos(a) * 0.19, Math.sin(a) * 0.19, 0).applyEuler(tilt).add(centre); });
    path[40].copy(path[0]);
    const axis = V(0, 0, 1).applyEuler(tilt);
    reed.sweep(path, rect(0.008, 0.0024), { up: axis, color: BAMBOO.map((c) => c * 1.5), uv: (r, a) => [r * 10, a * 2] });
    // Lashed joint.
    const joint = path[33];
    reed.add(new THREE.SphereGeometry(0.0075, 8, 6), { matrix: move(joint.x, joint.y, joint.z), color: STRAW });
  };
  hoop(V(-0.3, 0.19, 0.225), new THREE.Euler(-0.32, 0.1, 0));
  hoop(V(-0.17, 0.024, 0.68), new THREE.Euler(-Math.PI / 2 + 0.045, 0.03, 0));

  const glaze = new Mesher(515);
  const dish = V(0.46, top, -0.02);
  glaze.lathe([[0, 0.002], [0.036, 0.002], [0.038, 0.007], [0.07, 0.017], [0.083, 0.027], [0.081, 0.029], [0.067, 0.021], [0.035, 0.011], [0, 0.0105]], 32, {
    matrix: move(dish.x, dish.y, dish.z), color: (p, k) => (k === 4 || k === 5 ? [0.33, 0.16, 0.07] : [0.17, 0.24, 0.22]),
  });
  const wax = new Mesher(516);
  const pad = (x, y, z, turn, tilt = 0) => wax.box([0, 0, 0], [0.055, 0.016, 0.055], {
    matrix: new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(tilt, turn, 0)).setPosition(x, y, z), color: [1, 1, 1], chamfer: 0.0035, jitter: 0.05,
  });
  pad(dish.x - 0.02, top + 0.0205, dish.z + 0.012, 0.3);
  pad(dish.x + 0.026, top + 0.026, dish.z - 0.016, -0.35, 0.16);
  pad(dish.x - 0.004, top + 0.041, dish.z + 0.004, 0.95, 0.06);
  pad(0.32, top + 0.008, 0.07, 0.5); // one waits by the lantern
  // A bamboo taper lies across the bench end, near the fire.
  bamboo(reed, V(0.56, top + 0.007, 0.1), V(0.69, top + 0.007, -0.24), 0.0055, { node: 0.13, sides: 8 });
  reed.lathe([[0.007, 0], [0.008, 0.02], [0.004, 0.032], [0, 0.034]], 8, { matrix: new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(-Math.PI / 2, 0.36, 0, 'YXZ')).setPosition(0.69, top + 0.007, -0.24), color: [0.03, 0.025, 0.02] });

  /* ---------- brazier ---------- */
  const fire = V(1.08, 0, 0.1);
  const bowl = [[0.15, -0.06], [0.155, 0.03], [0.125, 0.07], [0.12, 0.1], [0.17, 0.16], [0.2, 0.235], [0.205, 0.295], [0.192, 0.312], [0.168, 0.31], [0.158, 0.285], [0.14, 0.235], [0, 0.225]];
  stone.lathe(bowl, 26, {
    matrix: move(fire.x, fire.y, fire.z), color: (p, k) => (k > 7 ? [0.1, 0.09, 0.085] : k > 5 ? [0.3, 0.29, 0.28] : [0.66, 0.66, 0.65]),
  });
  const coalGlow = { value: 1 };
  const coalMaterial = new THREE.MeshStandardMaterial({ color: 0x17120f, roughness: 0.95, emissive: 0xffffff, vertexColors: true });
  coalMaterial.name = 'coals';
  coalMaterial.onBeforeCompile = (shader) => {
    shader.uniforms.uCoal = coalGlow;
    shader.uniforms.uClock = clock;
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vCoal;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvCoal = position;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uCoal;\nuniform float uClock;\nvarying vec3 vCoal;')
      .replace('#include <emissivemap_fragment>', /* glsl */ `
        // Heat shows between the coals. Slow breaths of air move through the bed.
        vec3 q = vCoal * 46.0;
        float bed = sin(q.x + 1.7 * sin(q.z * 0.8)) * sin(q.z * 1.1 + 1.3 * sin(q.y * 1.4 + q.x * 0.6)) * 0.5 + 0.5;
        float breath = 0.65 + 0.35 * sin(uClock * 0.9 + q.x * 0.35 + q.z * 0.28);
        float heat = pow(max(bed, 0.0), 1.6) * breath * smoothstep(0.02, -0.018, vCoal.y - 0.247);
        totalEmissiveRadiance = (vec3(0.95, 0.12, 0.012) * heat + vec3(1.2, 0.5, 0.09) * pow(heat, 4.0)) * uCoal;`);
  };
  coalMaterial.customProgramCacheKey = () => 'elsewhere-coals';
  const clock = { value: 0 };
  const coals = new Mesher(517);
  for (let k = 0; k < 24; k++) {
    const a = k * 2.4;
    const r = 0.128 * Math.sqrt((k + 0.4) / 24);
    const s = 0.019 + coals.next() * 0.013;
    const m = new THREE.Matrix4().compose(V(Math.cos(a) * r, 0.236 + coals.next() * 0.014 + (0.13 - r) * 0.08, Math.sin(a) * r), new THREE.Quaternion().setFromEuler(new THREE.Euler(k, k * 1.7, 0)), V(s * 1.35, s * 0.8, s));
    coals.add(new THREE.DodecahedronGeometry(1, 0), { matrix: m });
  }
  coals.lathe([[0.146, 0.232], [0.09, 0.233], [0, 0.233]], 16, {});
  const coalMesh = addMesh(group, coals, coalMaterial, 'station-coals', { cast: false });
  coalMesh.position.copy(fire);
  const flames = [[0.012, 0.016, 0.135], [-0.045, -0.028, 0.085], [0.052, -0.035, 0.07]].map(([x, z, s], k) => ({ x, z, s, k }));
  const flame = new THREE.InstancedMesh(flameGeometry(), lib.flame, flames.length);
  flame.name = 'station-flames';
  flame.position.set(fire.x, 0.245, fire.z);
  flame.frustumCulled = false;
  group.add(flame);

  /* ---------- goza mat ---------- */
  const goza = matTextures(textures.anisotropy ?? 8);
  const matMaterial = new THREE.MeshStandardMaterial({ ...goza, vertexColors: true, side: THREE.DoubleSide });
  matMaterial.name = 'goza';
  const mat = new Mesher(518);
  const wide = 1.56;
  const deep = 0.88;
  const height = (x, z) => 0.012 + 0.0035 * Math.sin(x * 5.1 + 1) * Math.sin(z * 6.7) + 0.03 * clamp((x - 0.68) / 0.1, 0, 1) ** 2 * clamp((z - 0.24) / 0.2, 0, 1);
  const centre = V(-0.1, 0, 0.68);
  mat.grid(12, 24, (r, c) => {
    const x = lerp(-wide / 2, wide / 2, c / 24);
    const z = lerp(-deep / 2, deep / 2, r / 12);
    const e = 0.01;
    const n = V(height(x - e, z) - height(x + e, z), 2 * e, height(x, z - e) - height(x, z + e)).normalize();
    // Knees and feet have worn and dampened the middle front.
    const worn = 1 - 0.2 * Math.exp(-(((x + 0.1) / 0.4) ** 2) - (((z - 0.3) / 0.25) ** 2));
    return [V(x, height(x, z), z).add(centre), n, x / 0.42, z / 0.42, [worn, worn, worn * 0.97]];
  });
  addMesh(group, mat, matMaterial, 'station-goza', { cast: false });
  // Dark cloth borders (heri) on the two short ends.
  for (const s of [-1, 1]) {
    const x = s * (wide / 2 - 0.02);
    const path = Array.from({ length: 13 }, (_, k) => { const z = lerp(-deep / 2, deep / 2, k / 12); return V(x, height(x, z) + 0.001, z).add(centre); });
    reed.sweep(path, rect(0.045, 0.007), { color: [0.025, 0.04, 0.075], uv: (r, a) => [r * 9, a * 5] });
  }

  timber.shade((x, y) => lerp(0.6, 1, clamp(y / 0.25, 0, 1)));
  addMesh(group, timber, lib.timber, 'station-timber');
  addMesh(group, stone, lib.granite, 'station-brazier');
  addMesh(group, river, lib.pebble, 'station-river-stones');
  addMesh(group, reed, lib.fibre, 'station-bamboo');
  const washi = textures.get('washi');
  const paperMaterial = new THREE.MeshStandardMaterial({ map: washi.map, normalMap: washi.normalMap, roughnessMap: washi.roughnessMap, color: 0xe6dcc8, vertexColors: true });
  paperMaterial.name = 'folded-washi';
  addMesh(group, paper, paperMaterial, 'station-lanterns');
  const glazeMaterial = new THREE.MeshPhysicalMaterial({ vertexColors: true, roughness: 0.55, clearcoat: 1, clearcoatRoughness: 0.12 });
  glazeMaterial.name = 'saucer-glaze';
  addMesh(group, glaze, glazeMaterial, 'station-saucer');
  // Wax lets a little warm light through, so it never goes to flat grey.
  const waxMaterial = new THREE.MeshPhysicalMaterial({ vertexColors: true, color: 0xe9dcbc, roughness: 0.42, emissive: 0x1c130a, clearcoat: 0.25, clearcoatRoughness: 0.4 });
  waxMaterial.name = 'wax';
  addMesh(group, wax, waxMaterial, 'station-wax');

  // The light stands over the flames and a little toward the bench, so it falls on the bench top, the hoops and the wet cobbles.
  const power = 4;
  const light = new THREE.PointLight(new THREE.Color(1, 0.4, 0.095), power, 8, 2);
  light.name = 'station-fire-light';
  light.position.set(fire.x - 0.1, 0.78, fire.z);
  group.add(light);
  const lightPos = site.world(fire.x, 0.42, fire.z);

  site.box(-0.71, 0.71, -0.29, 0.14, top);
  site.round(fire.x, fire.z, 0.2, 0.4);

  const pose = new THREE.Matrix4();
  const spin = new THREE.Quaternion();
  const tilt = new THREE.Euler();
  return {
    group,
    update(dt, time) {
      clock.value = time % 3600;
      const f = flicker(time, 3);
      coalGlow.value = 0.92 + (f - 1) * 0.6;
      light.intensity = power * (1 + (f - 1) * 1.3);
      light.position.x = fire.x - 0.1 + 0.012 * Math.sin(time * 7.3);
      for (const { x, z, s, k } of flames) {
        const g = flicker(time + k * 0.37, k * 2 + 4);
        const tall = s * (1 + (g - 1) * 2.4) * (0.86 + 0.14 * Math.sin(time * (3.1 + k) + k * 2));
        tilt.set(0.1 * Math.sin(time * 4.1 + k * 1.9), 0, 0.12 * Math.sin(time * 5.2 + k * 2.6));
        pose.compose(V(x, 0, z), spin.setFromEuler(tilt), V(s * 0.8, tall, s * 0.8));
        flame.setMatrixAt(k, pose);
      }
      flame.instanceMatrix.needsUpdate = true;
    },
    lightPos,
    light,
    /** For setGlow in Atmosphere.js. */
    glowAnchor: { position: site.world(fire.x - 0.1, 0.78, fire.z), color: light.color, power, radius: 8, postAxis: null, solo: false, seed: 3 },
    resolveCollision: (pos, radius) => site.resolve(pos, radius),
    dispose() {
      disposeTree(group);
      for (const material of [coalMaterial, matMaterial, paperMaterial, glazeMaterial, waxMaterial]) material.dispose();
      for (const texture of Object.values(goza)) texture.dispose();
      lib.release();
    },
  };
}
