import * as THREE from 'three';
import { random } from '../materials/textureSynthesis.js';
import { BREAKUP_GLSL, NOISE_GLSL, STONE_GLSL, WATER_LEVEL_GLSL } from '../materials/surfaceMaterials.js';
import { rock as waterWorn } from './geometry.js';
import { DIAGNOSTIC_GLSL, LOCAL_GLOW_PBR_APPLY, LOCAL_GLOW_PBR_GLSL, SHINE, SKY, SKY_GLSL, SOFT_SHINE_GLSL, glowUniforms as sharedGlows, glsl, withDiagnostics } from '../shaders/Atmosphere.js';
import {
  FLIGHTS, HAIDEN, HAIDEN_Y, LANDING_Y, STEPPING_STONES, TERRACE_Y, TRAIL_Y, WATER_Y, pathHeight, riverAt, routeDistance, smooth, terrainHeight,
} from '../world/layout.js';

/**
 * The bones of the gorge: tilted rock beds on both banks, dry-laid ishigaki walls and rain puddles.
 * Everything is in world metres, so leave the group at the origin.
 *
 * One stratigraphic column rules every outcrop. The beds share one tilt, and each outcrop slides up or down until its ledges
 * meet the same world planes. So a ledge on the near bank lines up with the same ledge on the far bank.
 */

const V = (x, y, z) => new THREE.Vector3(x, y, z);
const { lerp, clamp } = THREE.MathUtils;
const TAU = Math.PI * 2;

/** Layer 1 stays out of the river mirror. It has the same number as NO_REFLECTION in ValleyAtmosphere.js. */
const NO_REFLECTION = 1;

/* ================================================================== */
/* The formation                                                      */
/* ================================================================== */

const DIP_DEGREES = 20;
/** The beds go down toward -X and +Z, the same way as the outcrops at the head of the alley. */
const DIP_TOWARD = [-0.699, 0.715];
const BED = (() => {
  const a = THREE.MathUtils.degToRad(DIP_DEGREES);
  const l = Math.hypot(...DIP_TOWARD);
  return V((DIP_TOWARD[0] / l) * Math.sin(a), Math.cos(a), (DIP_TOWARD[1] / l) * Math.sin(a));
})();
/** One cycle of beds in metres across the bedding, and how far each bed stands out. Thin beds are weak, so they weather back. */
const CYCLE = 2.4;
const BEDS = [{ from: 0, out: -0.16 }, { from: 0.28, out: 0.05 }, { from: 1.3, out: -0.12 }, { from: 1.52, out: 0.02 }];
/** Bed 0 is the first over the origin of an outcrop. Lower beds count down from it. */
const bedOf = (k) => BEDS[((k % BEDS.length) + BEDS.length) % BEDS.length];
const bedTop = (k) => Math.floor((k + 1) / BEDS.length) * CYCLE + bedOf(k + 1).from;

/** Slow folds in metres across the bedding, so no bed runs dead straight. The stone shader reads the same folds. */
const FOLDS = [[0.1, 0.55, 0.12, 0.31, 1.3], [0.065, -0.37, 0.5, 0.9, 0], [0.03, 1.9, 1.1, 1.4, 4.1]]; // [metres, x, y, z, phase]
const foldAt = (x, y, z) => FOLDS.reduce((sum, [size, fx, fy, fz, phase]) => sum + size * Math.sin(x * fx + y * fy + z * fz + phase), 0);

/**
 * rx, rz: half size along and across the face. beds: how many stand over the origin.
 * around, rings: the mesh before its buried part goes. bold: how far weather cuts into the rock, 1 for a cliff.
 * Local +Y is the normal of the beds and local +Z is the open face.
 */
const KINDS = {
  cliff: { rx: 4.3, rz: 2.4, beds: 10, around: 57, rings: 42, bold: 1 },
  buttress: { rx: 2.3, rz: 1.6, beds: 6, around: 42, rings: 27, bold: 0.74 },
  ledge: { rx: 1.15, rz: 0.85, beds: 2, around: 28, rings: 14, bold: 0.4 },
};
const ROOT = 2.4; // metres below the origin, inside the hill
const BURIED = 0.4; // the drawn ground is coarser than terrainHeight, so the rock goes this far below it

function lattice(x, y, z) {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 1440662683);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
/** Smooth noise in space, 0..1. */
function blur(x, y, z) {
  const [ix, iy, iz] = [Math.floor(x), Math.floor(y), Math.floor(z)];
  const ease = (t) => t * t * (3 - 2 * t);
  const [u, v, w] = [ease(x - ix), ease(y - iy), ease(z - iz)];
  const row = (dy, dz) => lerp(lattice(ix, iy + dy, iz + dz), lattice(ix + 1, iy + dy, iz + dz), u);
  return lerp(lerp(row(0, 0), row(1, 0), v), lerp(row(0, 1), row(1, 1), v), w);
}
/** 1 on a rounded rib and 0 in an eroded cleft. */
const crag = (x, y, z) => { const w = 2 * blur(x, y, z) - 1; return Math.min(1, Math.sqrt(w * w + 0.004) * 1.5); };

/** Metres that one bed stands out at `across`. A thick bed bulges, and a thin one weathers back to a rounded slot. */
function ribAt(across) {
  const inCycle = across - Math.floor(across / CYCLE) * CYCLE;
  let k = BEDS.length - 1;
  while (inCycle < BEDS[k].from) k--;
  const t = (inCycle - BEDS[k].from) / ((BEDS[k + 1]?.from ?? CYCLE) - BEDS[k].from);
  return (BEDS[k].out > 0 ? 0.07 + BEDS[k].out : 1.5 * BEDS[k].out) * (4 * t * (1 - t)) ** 0.3;
}

/** Upright cracks that cross a face. at: metres along the face. Returns the depth of the cleft and how far its block stands out. */
function jointAt(at, rise, seed) {
  const c = at / 1.9 + 0.9 * blur(rise * 0.35, seed, 2.5);
  const line = (i) => i + 0.55 * (lattice(i, seed, 5) - 0.5);
  let k = Math.round(c);
  if (Math.abs(c - line(k + 1)) < Math.abs(c - line(k))) k++;
  else if (Math.abs(c - line(k - 1)) < Math.abs(c - line(k))) k--;
  const off = (c - line(k)) * 1.9;
  const open = smooth(0.46, 0.72, blur(rise * 0.35 + k * 3.7, seed, 8.5)); // a crack dies out and starts again
  const block = (i) => lattice(i, seed, 11) - 0.5;
  return { cleft: open * Math.exp(-((off / 0.15) ** 2)), stand: lerp(block(k - 1), block(k), smooth(-0.32, 0.32, off)) };
}

/**
 * Weathers one outcrop out of the bedrock. The start is a boxy dome in the axes of the beds. Then the beds bulge or wear back,
 * the thick ones break off in rounded shelves, clefts follow the joints, and noise in world space cuts the crags.
 * So no two outcrops look the same, and rock below the ground costs no triangles.
 */
function sculpt({ matrix, x: ox, y: oy, z: oz, kind }, seed, ground, mesh) {
  const { rx, rz, beds, around, rings, bold } = KINDS[kind];
  const [side, , front] = [V(0, 0, 0), V(0, 0, 0), V(0, 0, 0)].map((axis, k) => axis.setFromMatrixColumn(matrix, k));
  const [a, b] = [rx * side.length() * 0.97, rz * front.length() * 0.97];
  side.normalize();
  front.normalize();
  const H = bedTop(beds - 1);
  const [PLAN, DOME] = [3.8, 4]; // 2 is an ellipse and more is boxier
  const world = (u, h, v) => [ox + side.x * u + BED.x * h + front.x * v, oy + side.y * u + BED.y * h + front.y * v, oz + side.z * u + BED.z * h + front.z * v];
  const edge = (angle) => (Math.abs(Math.cos(angle) / a) ** PLAN + Math.abs(Math.sin(angle) / b) ** PLAN) ** (-1 / PLAN);

  // The columns stand closer on the open face than on the side in the hill.
  const angles = [];
  {
    const fine = 720;
    const sums = [0];
    for (let k = 0; k < fine; k++) {
      const [p, q] = [k, k + 1].map((i) => { const t = (i / fine) * TAU; const r = edge(t); return [Math.cos(t) * r, Math.sin(t) * r]; });
      sums.push(sums[k] + Math.hypot(q[0] - p[0], q[1] - p[1]) * (0.7 + 0.3 * Math.tanh(((p[1] / b) + 0.35) * 3)));
    }
    for (let k = 0, i = 0; k < around; k++) { while (sums[i + 1] < (k / around) * sums[fine]) i++; angles.push((i / fine) * TAU); }
  }
  // The lowest place where the face meets the ground.
  let low = H * 0.7;
  for (const angle of angles) {
    const r = edge(angle);
    let h = H * 0.7;
    for (; h > -ROOT; h -= 0.15) { const [x, y, z] = world(Math.cos(angle) * r, h, Math.sin(angle) * r); if (y < ground(x, z) - BURIED) break; }
    low = Math.min(low, h);
  }
  // Rings at equal steps up the side and over the crown: [share of the outline, height].
  const profile = [];
  {
    const at = (t) => (t < 0 ? [1, -t * low] : [Math.cos(t * Math.PI / 2) ** (2 / DOME), H * Math.sin(t * Math.PI / 2) ** (2 / DOME)]);
    const fine = 600;
    const sums = [0];
    const place = (i) => at((i / fine) * 2 - 1);
    for (let k = 0; k < fine; k++) {
      const [p, q] = [place(k), place(k + 1)];
      sums.push(sums[k] + Math.hypot((q[0] - p[0]) * b * (p[0] < 0.6 ? 0.8 : 1.15), q[1] - p[1]));
    }
    for (let r = 0, i = 0; r <= rings; r++) { while (i < fine && sums[i] < (r / rings) * sums[fine] - 1e-9) i++; profile.push(place(i)); }
    profile[rings] = [0, H];
  }

  const tops = Array.from({ length: beds }, (_, k) => k).filter((k) => bedOf(k).out > 0).map((k) => ({ k, h: bedTop(k) }));
  const count = rings * around + 1; // the last point is the crown
  const point = new Float32Array(count * 3);
  const shade = new Float32Array(count);
  const over = new Float32Array(count); // metres over the ground
  for (let r = 0; r <= rings; r++) for (let k = 0; k < (r < rings ? around : 1); k++) {
    const [share, h] = profile[r];
    const angle = angles[k];
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    const reach = edge(angle);
    const flat = [Math.sign(cos) * Math.abs((cos * reach) / a) ** (PLAN - 1) / a, Math.sign(sin) * Math.abs((sin * reach) / b) ** (PLAN - 1) / b];
    const unit = Math.hypot(...flat);
    const [nu, nv] = [flat[0] / unit, flat[1] / unit];
    const [x, y, z] = world(cos * reach * share, h, sin * reach * share);
    const fold = foldAt(x, y, z);
    const across = BED.x * x + BED.y * y + BED.z * z + fold;

    // Shelves: a thick bed breaks off in some places and holds in others.
    let back = 0;
    for (const top of tops) {
      const loss = Math.max(0, blur(cos * reach * 0.45 + seed * 5.3, top.k * 3.1, sin * reach * 0.45) - 0.3) * 1.5 * bold;
      back += loss * smooth(top.h - 0.16, top.h + 0.14, h + fold);
    }
    back = Math.min(back, reach * 0.46);

    const up = h > 0 ? (h / H) ** (DOME - 1) * (reach / H) : 0;
    const out = share ** (DOME - 1);
    const steep = out / Math.hypot(out, up);
    const [fu, fv] = [jointAt(cos * reach, h, seed * 4 + 1), jointAt(sin * reach, h, seed * 4 + 2)]; // two sets at right angles
    const cleft = Math.max(fu.cleft * nv * nv, fv.cleft * nu * nu);
    const stand = fu.stand * nv * nv + fv.stand * nu * nu;
    const rib = ribAt(across) * (0.12 + 1.25 * smooth(0.25, 0.75, blur(x * 0.5, y * 0.5 + 31, z * 0.5)));
    // The noise is pressed flat across the bedding, so the crags lie along the beds.
    const press = 0.9 * across;
    const [px, py, pz] = [x + BED.x * press, y + BED.y * press, z + BED.z * press];
    const broad = blur(x * 0.6 + 9, y * 0.6, z * 0.6) - 0.5;
    const [coarse, small] = [crag(px * 0.85, py * 0.85, pz * 0.85), crag(px * 1.9 + 4, py * 1.9, pz * 1.9)];
    const push = bold * (steep * (rib - 0.2 * cleft + 0.2 * stand) + (0.5 + 0.1 * (1 - steep)) * broad + 0.15 * (coarse - 0.75) + 0.1 * (small - 0.75));

    const body = share * Math.max(0.3, reach - back) + push * steep * (cos * nu + sin * nv);
    const slide = push * steep * (cos * nv - sin * nu);
    const place = world(cos * body - sin * slide, h + push * (1 - steep * steep) ** 0.5, sin * body + cos * slide);
    const i = r * around + k;
    point.set(place, i * 3);
    over[i] = place[1] - ground(place[0], place[2]);
    // Open sky: clefts, slots between the beds and the foot of the rock see less of it.
    shade[i] = clamp(1.04 - 0.5 * cleft * steep - 1.5 * Math.max(0, -rib) * steep - 0.4 * (1 - coarse) - 0.16 * (1 - small), 0.3, 1.06) * lerp(0.62, 1, smooth(-0.05, 0.55, over[i]));
  }

  const faces = [];
  const apart = (i, j) => (point[i * 3] - point[j * 3]) ** 2 + (point[i * 3 + 1] - point[j * 3 + 1]) ** 2 + (point[i * 3 + 2] - point[j * 3 + 2]) ** 2;
  for (let r = 0; r < rings; r++) for (let k = 0; k < around; k++) {
    const j = (k + 1) % around;
    const [p, q] = [r * around + k, r * around + j];
    if (r === rings - 1) { faces.push([p, count - 1, q]); continue; }
    const [s, t] = [p + around, q + around];
    if (apart(p, t) < apart(q, s)) faces.push([p, s, t], [p, t, q]);
    else faces.push([p, s, q], [q, s, t]);
  }
  const normal = new Float32Array(count * 3);
  const [e, f] = [V(0, 0, 0), V(0, 0, 0)];
  const at = (i, target) => target.fromArray(point, i * 3);
  const turn = () => {
    normal.fill(0);
    const origin = V(0, 0, 0);
    for (const face of faces) {
      at(face[0], origin);
      e.subVectors(at(face[1], e), origin);
      f.subVectors(at(face[2], f), origin).cross(e).negate();
      for (const i of face) { normal[i * 3] += f.x; normal[i * 3 + 1] += f.y; normal[i * 3 + 2] += f.z; }
    }
    for (let i = 0; i < count; i++) {
      const l = Math.hypot(normal[i * 3], normal[i * 3 + 1], normal[i * 3 + 2]) || 1;
      for (let c = 0; c < 3; c++) normal[i * 3 + c] /= l;
    }
  };
  turn();
  // Moss grows into a cushion on the shelves, thickest where the rock lies flat.
  for (let i = 0; i < count; i++) {
    const [x, y, z] = [point[i * 3], point[i * 3 + 1], point[i * 3 + 2]];
    const cushion = smooth(0.5, 0.85, normal[i * 3 + 1]) * (0.02 + 0.07 * bold * blur(x * 1.6, y * 1.6 + 50, z * 1.6));
    for (let c = 0; c < 3; c++) point[i * 3 + c] += normal[i * 3 + c] * cushion;
  }
  turn();

  const kept = new Map();
  const keep = (i) => {
    if (!kept.has(i)) {
      kept.set(i, mesh.position.length / 3);
      mesh.position.push(point[i * 3], point[i * 3 + 1], point[i * 3 + 2]);
      mesh.normal.push(normal[i * 3], normal[i * 3 + 1], normal[i * 3 + 2]);
      mesh.rock.push(shade[i], clamp(1.1 - shade[i], 0, 0.5)); // moss likes the damp corners
    }
    return kept.get(i);
  };
  for (const face of faces) if (face.some((i) => over[i] > -BURIED)) mesh.index.push(...face.map(keep));
}

/** All outcrops of one kind in one mesh. ends: the length of the index after each outcrop, so a lower tier can draw the first ones only. */
function outcropGeometry(rocks, ground) {
  const mesh = { position: [], normal: [], rock: [], index: [] };
  const ends = rocks.map((rock, k) => { sculpt(rock, k + rock.kind.length * 20, ground, mesh); return mesh.index.length; });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(mesh.position, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(mesh.normal, 3));
  geometry.setAttribute('aRock', new THREE.Float32BufferAttribute(mesh.rock, 2));
  geometry.setIndex(mesh.index);
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return { geometry, ends };
}

/**
 * [x, z, rise, face, wide, deep]. rise: metres of rock over the ground, before the slide to the shared bed planes.
 * face: compass of the open side as [x, z]. The most important rocks come first, because the medium tier drops the last ones.
 */
const RIVERWARD = [0, -1]; // near bank
const ACROSS = [0, 1]; // far bank
const OUTCROPS = {
  cliff: [
    // Upstream gorge: pairs that face each other over the water.
    [-16.0, -10.9, 3.2, RIVERWARD, 1.0, 1.0], [-15.4, -25.4, 3.2, ACROSS, 1.0, 1.0],
    [-24.0, -10.7, 3.6, RIVERWARD, 1.15, 1.1], [-23.6, -24.8, 3.8, ACROSS, 1.1, 1.1],
    [-32.5, -9.2, 4.0, RIVERWARD, 1.2, 1.2], [-32.0, -23.6, 4.4, ACROSS, 1.2, 1.2],
    [-42.0, -7.2, 4.4, RIVERWARD, 1.25, 1.2], [-41.5, -22.0, 4.2, ACROSS, 1.25, 1.2],
    // Downstream, near bank: the right-hand frame of the valley.
    [17.4, -13.0, 3.0, [0.25, -1], 1.05, 1.0], [27.0, -17.2, 4.0, [-0.25, -1], 1.15, 1.1], [36.2, -23.8, 4.4, [-0.75, -0.65], 1.2, 1.2],
    // The hill behind the alley.
    [-8.6, 11.8, 3.2, [0.6, -0.8], 1.0, 1.0], [9.6, 11.8, 3.4, [-0.55, -0.8], 1.0, 1.0], [-3.2, 16.4, 2.6, [0.2, -1], 1.05, 1.0],
  ],
  buttress: [
    [-10.4, -11.9, 1.6, RIVERWARD, 1.0, 0.9], [-10.0, -24.6, 1.5, ACROSS, 1.0, 0.9],
    [12.2, -13.4, 1.7, RIVERWARD, 1.0, 0.9], [22.2, -16.3, 2.2, [0, -1], 1.1, 1.0], [31.8, -20.0, 2.4, [-0.5, -0.85], 1.1, 1.0],
    // Beside the alley stairs and gate.
    [-6.9, 7.8, 1.4, [0.75, -0.65], 1.0, 1.0], [7.9, 8.2, 2.1, [-0.75, -0.65], 1.0, 1.0], [-4.7, 11.8, 2.2, [0.4, -0.9], 1.0, 1.0], [6.7, 14.6, 2.2, [-0.6, -0.8], 1.0, 1.0],
    // The temple hill, under the court wall.
    [-2.7, -44.4, 1.3, [0.95, 0.3], 1.0, 0.9], [-3.6, -49.6, 1.3, [1, 0], 1.0, 0.9], [-21.0, -38.4, 1.6, [-0.4, 0.9], 1.1, 1.0],
    [-20.0, -12.0, 1.7, RIVERWARD, 1.0, 0.9], [-19.4, -24.2, 1.7, ACROSS, 1.0, 0.9], [-28.2, -11.0, 2.0, RIVERWARD, 1.0, 0.9], [-27.8, -23.9, 2.1, ACROSS, 1.0, 0.9],
  ],
  ledge: [
    [-7.9, -13.5, 0.55, RIVERWARD, 1.0, 0.9], [-8.0, -23.0, 0.5, ACROSS, 1.0, 0.9], [9.9, -13.8, 0.6, RIVERWARD, 1.1, 0.9], [-12.9, -12.9, 0.7, RIVERWARD, 1.2, 1.0], [-12.4, -23.0, 0.7, ACROSS, 1.2, 1.0],
    [-3.2, -37.8, 0.7, [0.8, 0.6], 1.1, 1.0], [-1.6, -41.0, 0.7, [1, 0.2], 1.2, 1.1], [-1.4, -47.2, 0.6, [1, 0], 1.2, 1.1], [-17.4, -34.6, 0.7, [0, 1], 1.3, 1.1], [-15.8, -33.3, 0.5, [0.2, 1], 1.2, 1.1],
    [14.9, -14.4, 0.7, RIVERWARD, 1.2, 1.0], [20.2, -17.2, 0.7, [0.2, -1], 1.2, 1.0], [24.6, -19.4, 0.7, [-0.2, -1], 1.2, 1.0], [30.0, -22.6, 0.8, [-0.6, -0.8], 1.3, 1.0],
    [-17.8, -13.3, 0.7, RIVERWARD, 1.2, 1.0], [-17.4, -22.9, 0.7, ACROSS, 1.2, 1.0], [-26.0, -12.5, 0.8, RIVERWARD, 1.3, 1.0], [-25.6, -22.4, 0.8, ACROSS, 1.3, 1.0],
    [-7.2, -6.4, 0.6, [0.7, -0.7], 1.2, 1.1], [8.4, -7.6, 0.6, [-0.6, -0.8], 1.2, 1.1], [-7.8, -1.6, 0.7, [0.9, -0.3], 1.2, 1.1], [7.9, -2.8, 0.7, [-0.9, -0.3], 1.2, 1.1],
    [-5.4, 9.4, 0.8, [0.7, -0.7], 1.1, 1.1], [6.6, 11.2, 0.8, [-0.7, -0.7], 1.1, 1.1], [-9.0, 6.0, 0.8, [0.9, -0.4], 1.2, 1.1], [9.6, 5.2, 0.8, [-0.9, -0.4], 1.2, 1.1],
  ],
};

/** The lane, the houses, the stairs and the gate, as boxes [x0, x1, z0, z1]. No rock may touch them. */
const ALLEY_CLEAR = [[-2.3, 2.3, -3.5, 9.0], [-5.75, -2.3, 0.4, 5.3], [2.35, 5.6, -0.9, 4.1], [-3.6, 3.2, 4.4, 7.4], [-1.2, 3.0, 7.4, 9.3], [0.85, 3.85, 9.2, 14]];
const inAlley = (x, z) => ALLEY_CLEAR.some(([x0, x1, z0, z1]) => x > x0 && x < x1 && z > z0 && z < z1);

function placeOutcrops(ground, route, river) {
  const placed = [];
  for (const [kind, list] of Object.entries(OUTCROPS)) {
    const { rx, rz, beds } = KINDS[kind];
    const height = bedTop(beds - 1) * BED.y;
    for (const [x, z, rise, [fx, fz], wide, deep] of list) {
      const front = V(fx, 0, fz).normalize();
      front.addScaledVector(BED, -front.dot(BED)).normalize();
      const side = V(0, 0, 0).crossVectors(BED, front);
      const foot = (angle, reach) => {
        const u = Math.cos(angle) * rx * wide * reach;
        const v = Math.sin(angle) * rz * deep * reach;
        return [x + side.x * u + front.x * v, z + side.z * u + front.z * v];
      };
      let clear = true;
      for (let k = 0; k < 32 && clear; k++) for (const reach of [0.55, 1.18]) {
        const [px, pz] = foot((k / 32) * TAU, reach);
        if (route(px, pz) < 0.35 || inAlley(px, pz)) clear = false;
      }
      if (!clear || route(x, z) < 0.35 || river(x, z).out < 0) { placed.push({ kind, x, z, rejected: true }); continue; }
      // Slide along the vertical until the origin lies on a shared bed plane.
      const level = ground(x, z) + rise - height;
      const step = Math.round((BED.x * x + BED.y * level + BED.z * z) / CYCLE);
      const y = (step * CYCLE - BED.x * x - BED.z * z) / BED.y;
      const matrix = new THREE.Matrix4().makeBasis(side.clone().multiplyScalar(wide), BED, front.clone().multiplyScalar(deep)).setPosition(x, y, z);
      placed.push({ kind, x, z, y, matrix, foot, top: y + height, radius: Math.min(rx * wide, rz * deep) });
    }
  }
  return placed;
}

/* ================================================================== */
/* Ishigaki                                                           */
/* ================================================================== */

/** A place in the hall's own axes, as in SHRINE_COURT. */
const court = ([lx, lz]) => [HAIDEN.x + lx * Math.cos(HAIDEN.yaw) + lz * Math.sin(HAIDEN.yaw), HAIDEN.z - lx * Math.sin(HAIDEN.yaw) + lz * Math.cos(HAIDEN.yaw)];
const COPING = { up: 0.045, thick: 0.17, deep: 0.4 };
/** The coping of a wall that is seen from below and from its end: a thick level course of dressed stones that stands out over the face, with moss on it. */
const DRESSED = { up: 0.07, thick: 0.25, deep: 0.52, proud: 0.085, moss: 0.55, calm: 0.35 };

/**
 * line: the top edge of the wall. The open side is to the left of the walk on a map with +X right and +Z down: (-dz, dx).
 * top: the level behind the wall. back: [x, z] metres of earth behind the wall, laid from corner `earth[0]` to corner `earth[1]`.
 * floor: a level fill, used where the wall carries a court.
 * shore: river boulders lie against the foot of the wall.
 * lean: metres back for each metre up. The foot stands out by this much. curve: how much more it stands out low down.
 * keep: the lean that the clear ground in front of the wall is measured with, so trees and stones stay where they are when the face changes.
 * coping: the course on top.
 */
const RIVER_WALLS = [
  // Near bank: wing walls that tie the bridge head into the bank, with a second terrace behind them.
  { line: [[6.3, -13.0], [5.6, -13.72], [1.86, -13.7]], top: LANDING_Y, back: [0, 1.3], earth: [1, 2], shore: true },
  { line: [[-1.86, -13.7], [-5.6, -13.72], [-6.3, -13.0]], top: LANDING_Y, back: [0, 1.3], earth: [0, 1], shore: true },
  { line: [[8.9, -11.0], [8.5, -12.3], [3.6, -12.36], [3.5, -10.9]], top: 0.96, back: [0, 2.5], earth: [1, 2] },
  { line: [[-3.5, -10.9], [-3.6, -12.36], [-8.3, -12.3], [-8.7, -11.0]], top: 0.96, back: [0, 2.5], earth: [1, 2] },
  // Far bank: the abutment terraces beside the first two steps.
  { line: [[-6.0, -23.5], [-5.6, -22.36], [-1.84, -22.3], [-1.84, -23.5]], top: TERRACE_Y - 0.02, back: [0, -1.5], earth: [1, 2], shore: true },
  { line: [[1.84, -23.5], [1.84, -22.3], [4.5, -22.36], [4.72, -23.5]], top: TERRACE_Y - 0.02, back: [0, -1.5], earth: [1, 2], shore: true },
  // The mossy edge of the launch terrace, along the calm water. The gap before it keeps the way to the stepping stones open.
  { line: [[8.42, -25.2], [8.66, -23.95], [9.6, -24.5], [10.7, -25.25], [11.8, -26.2], [12.85, -27.4], [13.7, -28.9], [13.6, -30.2]], top: TERRACE_Y + 0.02, back: [-2.2, -1.7], earth: [1, 6], shore: true },
];
const COURT_WALLS = [
  // Front left: the high wall under the court, seen from the launch terrace.
  { line: [[-6.6, 7.4], [-6.3, 10.6], [-1.15, 10.6], [-1.75, 9.5]].map(court), top: HAIDEN_Y, lean: 0.06, curve: 0.003, keep: 0.17, coping: DRESSED,
    floor: [[-6.6, 7.4], [-6.3, 10.6], [-1.15, 10.6], [-1.75, 9.5], [-1.9, 9.0], [-5.0, 9.0], [-5.0, 7.4]].map(court) },
  // Front right and the river side: the corner that looks over the valley.
  { line: [[1.32, 8.52], [1.99, 9.7], [5.6, 9.7], [5.6, 6.3], [7.2, 5.6], [7.2, -2.4], [5.6, -3.4]].map(court), top: HAIDEN_Y, lean: 0.06, curve: 0.003, keep: 0.15, coping: DRESSED,
    floor: [[1.32, 8.52], [1.99, 9.7], [5.6, 9.7], [5.6, 6.3], [7.2, 5.6], [7.2, -2.4], [5.6, -3.4], [4.6, -2.5], [4.6, 5.5]].map(court) },
];

/** Metres from the top edge of the nearest wall. Damp ground and moss gather there. */
export function wallDistance(x, z) {
  let best = Infinity;
  for (const { line } of [...RIVER_WALLS, ...COURT_WALLS]) for (let k = 1; k < line.length; k++) {
    const [[ax, az], [bx, bz]] = [line[k - 1], line[k]];
    const [dx, dz] = [bx - ax, bz - az];
    const t = clamp(((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz), 0, 1);
    best = Math.min(best, Math.hypot(x - ax - dx * t, z - az - dz * t));
  }
  return best;
}

/** The moss value of a face that is packed earth, not stone. */
const EARTH = 2;
/** The moss value of a face inside a joint. Moss grows there even on an upright face. */
const CREVICE = 1.25;

/** Collects stones: position, normal and aRock (open sky, then moss, CREVICE or EARTH). */
class Masonry {
  constructor(seed) { this.position = []; this.normal = []; this.rock = []; this.next = random(seed); this.stones = 0; }

  /** A flat convex face that looks along `out`. shades is one value or one for each corner. */
  face(points, out, shades, moss = 0) {
    const n = V(0, 0, 0).crossVectors(V(0, 0, 0).subVectors(points[1], points[0]), V(0, 0, 0).subVectors(points[2], points[0]));
    if (points.length > 3 && n.lengthSq() < 1e-10) n.crossVectors(V(0, 0, 0).subVectors(points[2], points[0]), V(0, 0, 0).subVectors(points[3], points[0]));
    if (n.lengthSq() < 1e-14) return;
    n.normalize();
    const turn = n.dot(out) < 0;
    if (turn) n.negate();
    const add = (k) => { const p = points[k]; this.position.push(p.x, p.y, p.z); this.normal.push(n.x, n.y, n.z); this.rock.push(shades[k] ?? shades, moss); };
    for (let k = 1; k < points.length - 1; k++) { add(0); add(turn ? k + 1 : k); add(turn ? k : k + 1); }
  }

  /** One triangle of a rounded surface. Each corner is { p, n, shade }. */
  curved(corners, moss = 0) {
    const [a, b, c] = corners;
    const n = V(0, 0, 0).crossVectors(V(0, 0, 0).subVectors(b.p, a.p), V(0, 0, 0).subVectors(c.p, a.p));
    if (n.lengthSq() < 1e-14) return;
    const facing = n.dot(a.n) + n.dot(b.n) + n.dot(c.n);
    for (const { p, n: normal, shade } of facing < 0 ? [a, c, b] : corners) { this.position.push(p.x, p.y, p.z); this.normal.push(normal.x, normal.y, normal.z); this.rock.push(shade, moss); }
  }

  build() {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(this.position, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(this.normal, 3));
    geometry.setAttribute('aRock', new THREE.Float32BufferAttribute(this.rock, 2));
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    return geometry;
  }
}

/** Metres along the top line to the world. Corners are mitred, so both sides of a corner meet. */
class WallLine {
  constructor(line, top, lean, curve = 0.012) {
    this.top = top;
    this.lean = lean;
    this.curve = curve;
    this.points = line;
    const runs = line.slice(1).map(([x, z], k) => { const [dx, dz] = [x - line[k][0], z - line[k][1]]; const l = Math.hypot(dx, dz); return { l, nx: -dz / l, nz: dx / l }; });
    this.at = [0];
    runs.forEach(({ l }) => this.at.push(this.at.at(-1) + l));
    this.length = this.at.at(-1);
    this.mitre = line.map((_, k) => {
      const a = runs[Math.max(0, k - 1)];
      const b = runs[Math.min(runs.length - 1, k)];
      const [x, z] = [a.nx + b.nx, a.nz + b.nz];
      const s = 2 / (x * x + z * z);
      return [x * s, z * s];
    });
    /** Real corners. A stone never bends round one of these. */
    this.corners = this.at.filter((_, k) => k === 0 || k === line.length - 1 || runs[k - 1].nx * runs[k].nx + runs[k - 1].nz * runs[k].nz < 0.9);
  }

  /** out is metres in front of the wall face. The face leans back into the hill as it goes up. */
  place(u, y, out) {
    let k = 0;
    while (k < this.at.length - 2 && u > this.at[k + 1]) k++;
    const t = clamp((u - this.at[k]) / (this.at[k + 1] - this.at[k]), 0, 1);
    const drop = Math.max(0, this.top - y);
    const reach = out + this.lean * drop + this.curve * drop * drop; // a slight curve, steeper near the top
    const [a, b, m, q] = [this.points[k], this.points[k + 1], this.mitre[k], this.mitre[k + 1]];
    return V(lerp(a[0], b[0], t) + lerp(m[0], q[0], t) * reach, y, lerp(a[1], b[1], t) + lerp(m[1], q[1], t) * reach);
  }

  /** Metres behind the top line. */
  behind(x, z) {
    let best = Infinity;
    for (let k = 1; k < this.points.length; k++) {
      const [[ax, az], [bx, bz]] = [this.points[k - 1], this.points[k]];
      const t = clamp(((x - ax) * (bx - ax) + (z - az) * (bz - az)) / ((bx - ax) ** 2 + (bz - az) ** 2), 0, 1);
      best = Math.min(best, Math.hypot(x - lerp(ax, bx, t), z - lerp(az, bz, t)));
    }
    return best;
  }

  outward(u) { return this.place(u, this.top, 1).sub(this.place(u, this.top, 0)).normalize(); }
}

/** Metres from a closed outline of [x, z] places. Zero inside. */
function outsideOf(outline, x, z) {
  let inside = false;
  let best = Infinity;
  outline.forEach(([ax, az], k) => {
    const [bx, bz] = outline[(k + 1) % outline.length];
    if ((az > z) !== (bz > z) && x < ax + ((z - az) / (bz - az)) * (bx - ax)) inside = !inside;
    const [dx, dz] = [bx - ax, bz - az];
    const t = clamp(((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1), 0, 1);
    best = Math.min(best, Math.hypot(x - ax - dx * t, z - az - dz * t));
  });
  return inside ? 0 : best;
}

/** Cuts the length into stones. No joint stands over a joint of the course below. */
function jointsOf(line, next, small, large, avoid = []) {
  const joints = [];
  for (let c = 0; c < line.corners.length - 1; c++) {
    const [from, to] = [line.corners[c], line.corners[c + 1]];
    joints.push(from);
    for (let u = from; ;) {
      u += lerp(small, large, next());
      if (avoid.some((other) => Math.abs(other - u) < 0.09)) u += 0.13;
      if (u > to - small * 0.8) break;
      joints.push(u);
    }
  }
  joints.push(line.length);
  return joints;
}

/** A joint between two coping stones: it leans and wanders, and both stones follow it. o is metres out from the wall face. */
function jointLine(u, next, square) {
  if (square) return () => u;
  const [lean, turn, wander] = [(next() - 0.5) * 0.36, next() * TAU, 0.016 + next() * 0.014];
  return (o) => u + lean * (o + 0.18) + wander * Math.sin(o * 11 + turn) + wander * 0.45 * Math.sin(o * 27 + turn * 3);
}

/**
 * Coping: natural stones set side by side, not a sawn kerb. Each has its own depth, broken edge and height, and its arris is worn round.
 * style: COPING, or DRESSED, whose calm takes the wander out of the stones: their front keeps one line and their top lies level.
 * Returns the triangles of the tops, because feet walk on them.
 */
function layCoping(m, line, top, style) {
  const { next } = m;
  const { calm = 1 } = style;
  const cuts = style.proud ? jointsOf(line, next, 0.62, 1.15) : jointsOf(line, next, 0.42, 1.0);
  const joints = cuts.map((u) => jointLine(u, next, line.corners.some((c) => Math.abs(c - u) < 1e-6)));
  const tread = [];
  for (let k = 0; k < cuts.length - 1; k++) {
    const wide = cuts[k + 1] - cuts[k];
    const lift = style.up + (next() - 0.5) * 0.024 * calm;
    const front = style.proud ? style.proud + (next() - 0.5) * 0.016 : lerp(-0.05, 0.095, next());
    const back = -style.deep - 0.03 - next() * 0.1;
    const tone = 0.8 + next() * 0.3;
    const moss = lerp(style.moss ?? 0.25, 1, next());
    const [p1, p2, p3] = [next() * 9, next() * 9, next() * 9];
    const [cutA, cutB] = [(0.02 + next() * 0.055) * calm, (0.02 + next() * 0.055) * calm]; // broken front corners
    const gap = 0.005 + next() * 0.006;
    const [tiltU, tiltO] = [(next() - 0.5) * 0.02 * calm, (next() - 0.5) * 0.03 * calm];
    // The outline on the plan as [u, out]: along the front, back beside one joint, along the rear and forward beside the other.
    const outline = [];
    const steps = Math.max(4, Math.round(wide / 0.085));
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const o = clamp(front + 0.026 * calm * Math.sin(t * wide * 6.1 + p1) + 0.016 * calm * Math.sin(t * wide * 15.3 + p2) + 0.008 * Math.sin(t * wide * 37 + p3)
        - cutA * Math.max(0, 1 - (t * wide) / 0.1) ** 1.5 - cutB * Math.max(0, 1 - ((1 - t) * wide) / 0.1) ** 1.5, -0.085, 0.125);
      outline.push([lerp(joints[k](o) + gap, joints[k + 1](o) - gap, t), o]);
    }
    const inner = [0.14, 0.28, 0.42, 0.56, 0.7, 0.84].map((t) => lerp(front, back, t));
    for (const o of inner) outline.push([joints[k + 1](o) - gap - 0.004 * Math.sin(o * 31 + p2), o]);
    const rear = Math.max(2, Math.round(wide / 0.2));
    for (let i = rear; i >= 0; i--) { const o = back + 0.02 * Math.sin((i / rear) * wide * 8 + p3); outline.push([lerp(joints[k](o) + gap + 0.01, joints[k + 1](o) - gap - 0.01, i / rear), o]); }
    for (const o of inner.reverse()) outline.push([joints[k](o) + gap + 0.004 * Math.sin(o * 29 + p1), o]);
    /** Is this place of the outline inside a joint? The two ends of the whole wall stand open. */
    const inJoint = (i) => (i >= steps && i <= steps + inner.length + 1 && k < cuts.length - 2) || ((i === 0 || i >= outline.length - inner.length - 1) && k > 0);

    const middle = [(cuts[k] + cuts[k + 1]) / 2, (front + back) / 2];
    const ring = (y, inset, rough) => outline.map(([u, o], i) => {
      const [du, dy] = [middle[0] - u, middle[1] - o];
      const s = Math.min(0.6, (inset + rough * Math.sin(i * 2.4 + p1)) / (Math.hypot(du, dy) || 1));
      return line.place(u + du * s, y + (y > top ? tiltU * (u - middle[0]) + tiltO * (o - middle[1]) + 0.003 * Math.sin(i * 1.9 + p2) : 0), o + dy * s);
    });
    const crown = line.place(middle[0], top + lift + 0.004, middle[1]);
    const rings = [ring(top - style.thick + 0.006, 0.02, 0.008), ring(top - style.thick * 0.5, -0.004, 0.008), ring(top + lift - 0.04, 0, 0.004), ring(top + lift - 0.014, 0.012, 0.003), ring(top + lift - 0.002, 0.036, 0.004), ring(top + lift, 0.09, 0.012)];
    const shades = [0.4, 0.72, 0.96, 1, 1, 1];
    const jointShades = [0.08, 0.16, 0.34, 0.62, 0.9, 1];
    const count = outline.length;
    const points = rings.map((points, r) => points.map((p, i) => {
      const along = V(0, 0, 0).subVectors(points[(i + 1) % count], points[(i + count - 1) % count]);
      const up = V(0, 0, 0).subVectors(rings[r + 1]?.[i] ?? crown, rings[Math.max(0, r - 1)][i]);
      const n = along.cross(up).normalize();
      const away = p.clone().sub(crown).setY(r > 2 ? 0.2 : 0);
      if (n.dot(away) < 0) n.negate();
      return { p, n, shade: (inJoint(i) ? jointShades : shades)[r] * tone };
    }));
    for (let r = 0; r < rings.length - 1; r++) for (let i = 0; i < count; i++) {
      const j = (i + 1) % count;
      const [a, b, c, d] = [points[r][i], points[r][j], points[r + 1][j], points[r + 1][i]];
      for (const face of [[a, b, c], [a, c, d]]) { m.curved(face, r < 4 && inJoint(i) && inJoint(j) ? CREVICE : r < 2 ? 0.5 * moss : moss); if (r > 1) tread.push(face.map(({ p }) => p)); }
    }
    const centre = { p: crown, n: V(0, 1, 0), shade: tone };
    for (let i = 0; i < count; i++) {
      const face = [points.at(-1)[i], points.at(-1)[(i + 1) % count], centre];
      m.curved(face, moss);
      tread.push(face.map(({ p }) => p));
      m.face([rings[0][i], rings[0][(i + 1) % count], line.place(middle[0], top - style.thick + 0.006, middle[1])], V(0, -1, 0), 0.12);
    }
    m.stones++;
  }
  return tread;
}

const WILD = 4; // added to the shade of a loose boulder, so the shader can tell it from cut stone
/** River boulders that the floods left against the foot of a wall. They cover the line where the wall meets the bank. */
function layShore(m, line, top, footAt, ground) {
  const next = random(Math.round(Math.abs(line.points[0][0] * 131 + line.points[0][1] * 17)) + 5);
  const [q, n] = [V(0, 0, 0), V(0, 0, 0)];
  for (let u = 0.2 + next() * 0.3; u < line.length - 0.15; u += 0.3 + next() * 0.55) {
    const size = 0.13 + next() ** 1.7 * 0.27;
    const at = line.place(u, footAt(u), 0.02 + size * (0.35 + next() * 0.5));
    // Where the bank is almost level with the terrace people walk across, and there is no foot of a wall to cover.
    if (top - footAt(u) < 0.22) continue;
    // The way over the bridge, the stepping stones and the route stay clear.
    if (Math.abs(at.x) < 2.25 + size || routeDistance(at.x, at.z) < size * 0.8 - 0.1 || STEPPING_STONES.some(({ x, z, r }) => Math.hypot(at.x - x, at.z - z) < r + size + 0.1)) continue;
    const tall = Math.min(size * (0.75 + next() * 0.5), 0.8 * size + 0.12);
    at.y = Math.min(ground(at.x, at.z) + tall * (0.15 + next() * 0.3), top + 0.02 - tall * 0.5);
    const [cos, sin] = [Math.cos(next() * TAU), Math.sin(next() * TAU)];
    const l = Math.hypot(cos, sin);
    const [c, s] = [cos / l, sin / l];
    const [wide, deep] = [size * (1.05 + next() * 0.35), size * (0.8 + next() * 0.25)];
    const tone = 0.82 + next() * 0.25;
    const moss = next() * 0.8;
    const stone = waterWorn(700 + Math.floor(next() * 5000), { detail: 4, flatten: 1, blunt: 0.86, rough: 0.24 });
    const { position, normal, aBoulder } = stone.attributes;
    const corner = (i) => {
      q.fromBufferAttribute(position, i).multiply(n.set(wide, tall, deep));
      const p = V(at.x + q.x * c + q.z * s, at.y + q.y, at.z - q.x * s + q.z * c);
      n.fromBufferAttribute(normal, i).divide(q.set(wide, tall, deep)).normalize();
      return { p, n: V(n.x * c + n.z * s, n.y, -n.x * s + n.z * c), shade: WILD + tone * (1 - 0.6 * aBoulder.getX(i)) * lerp(0.5, 1, smooth(-0.04, 0.16, p.y - ground(p.x, p.z))) };
    };
    for (let i = 0; i < position.count; i += 3) {
      const face = [corner(i), corner(i + 1), corner(i + 2)];
      if (face.some(({ p }) => p.y > ground(p.x, p.z) - 0.12)) m.curved(face, moss);
    }
    stone.dispose();
    m.stones++;
  }
}

function layWall(m, { line: points, top, lean = 0.14, curve, keep, coping = COPING, back, earth, floor, shore }, ground) {
  const line = new WallLine(points, top, lean, curve);
  const { next } = m;
  /** Ground at the foot of the wall. */
  const foot = (face, u) => {
    let y = ground(...(({ x, z }) => [x, z])(face.place(u, top, 0.1)));
    for (let k = 0; k < 3; k++) { const p = face.place(u, y, 0.1); y = Math.min(top, ground(p.x, p.z)); }
    return y;
  };
  const feetOf = (face) => Array.from({ length: Math.ceil(line.length / 0.25) + 1 }, (_, k) => foot(face, Math.min(line.length, k * 0.25)));
  const feet = feetOf(line);
  const footAt = (u) => feet[clamp(Math.round(u / 0.25), 0, feet.length - 1)];
  const deepest = Math.min(...feet) - 0.3;

  // Courses from the coping down. Larger stones carry the smaller ones.
  const levels = [top - coping.thick];
  while (levels.at(-1) > deepest) levels.push(levels.at(-1) - lerp(0.22, 0.36, next()) * (1 + 0.1 * Math.min(4, top - levels.at(-1))));
  const rows = [];
  for (let r = 0; r < levels.length - 1; r++) {
    const size = 1 + 0.12 * Math.min(4, top - levels[r]);
    const joints = jointsOf(line, next, 0.3 * size, 0.66 * size, rows[r - 1]?.low);
    const fixed = (u) => line.corners.some((c) => Math.abs(c - u) < 1e-6);
    // A joint leans, so its two ends differ.
    rows.push({ high: joints.map((u) => (fixed(u) ? u : u + (next() - 0.5) * 0.11)), low: joints.map((u) => (fixed(u) ? u : u + (next() - 0.5) * 0.11)) });
  }
  /** The bed line between two courses goes up and down, so the stones lock. */
  const wave = levels.map(() => [next() * 9, next() * 9]);
  const bedAt = (r, u) => levels[r] + (r ? (coping.calm ?? 1) * (0.042 * Math.sin(u * 4.7 + wave[r][0]) + 0.03 * Math.sin(u * 9.1 + wave[r][1])) : 0);
  const between = (list, a, b) => list.filter((u) => u > a + 0.05 && u < b - 0.05);

  rows.forEach(({ high, low }, r) => {
    for (let k = 0; k < high.length - 1; k++) {
      const over = between(rows[r - 1]?.low ?? [], high[k], high[k + 1]);
      const under = between(rows[r + 1]?.high ?? [], low[k], low[k + 1]);
      const outline = [
        ...[low[k], ...under, low[k + 1]].map((u) => [u, bedAt(r + 1, u)]),
        ...[high[k + 1], ...over.reverse(), high[k]].map((u) => [u, bedAt(r, u)]),
      ];
      const middle = outline.reduce((s, q) => [s[0] + q[0] / outline.length, s[1] + q[1] / outline.length], [0, 0]);
      if (Math.max(...outline.map((q) => q[1])) < Math.min(...outline.map((q) => footAt(q[0]))) - 0.12) continue; // below the ground
      const proud = (next() - 0.5) * 0.05;
      const tiltU = (next() - 0.5) * 0.08;
      const tone = 0.78 + next() * 0.34;
      const moss = next() * 0.35;
      const ring = (inset, out) => outline.map(([u, y]) => {
        const [du, dy] = [middle[0] - u, middle[1] - y];
        const s = Math.min(0.4, inset / (Math.hypot(du, dy) || 1));
        return line.place(u + du * s, y + dy * s, out + (out > -0.05 ? proud + tiltU * (u - middle[0]) : 0));
      });
      const [root, arris, brow] = [ring(0.006, -0.11), ring(0.009, -0.012), ring(0.045, 0.024)];
      const crown = line.place(middle[0] + (next() - 0.5) * 0.08, middle[1] + (next() - 0.5) * 0.06, 0.05 + proud + next() * 0.022);
      const out = line.outward(middle[0]);
      const heart = line.place(middle[0], middle[1], -0.06);
      for (let i = 0; i < outline.length; i++) {
        const j = (i + 1) % outline.length;
        const away = arris[i].clone().add(arris[j]).multiplyScalar(0.5).sub(heart);
        m.face([root[i], root[j], arris[j], arris[i]], away, [0.05, 0.05, 0.5 * tone, 0.5 * tone], moss);
        m.face([arris[i], arris[j], brow[j], brow[i]], away, [0.62 * tone, 0.62 * tone, tone, tone], moss);
        m.face([brow[i], brow[j], crown], out, tone, moss);
      }
      m.stones++;
    }
  });

  // The two open ends of the wall. One stone in each course shows its side there, so the coping does not hang in the air.
  for (const [u, inner] of [[0, 0.05], [line.length, line.length - 0.05]]) {
    const away = line.place(u, top, 0).sub(line.place(inner, top, 0)).normalize();
    for (let r = 0; r < levels.length - 1; r++) {
      if (levels[r] < footAt(u) - 0.12) break;
      const [high, low] = [bedAt(r, u) + (r ? 0 : 0.012), bedAt(r + 1, u)];
      const [front, back] = [-0.004, -0.4 - next() * 0.05];
      const tone = 0.74 + next() * 0.3;
      const moss = next() * 0.35;
      const middle = [(front + back) / 2, (high + low) / 2];
      const ring = (inset, proud) => [[front, low], [back, low], [back, high], [front, high]].map(([o, y]) => line.place(u, y + Math.sign(middle[1] - y) * inset, o + Math.sign(middle[0] - o) * inset).addScaledVector(away, proud));
      const [root, arris, brow] = [ring(0.006, -0.1), ring(0.009, -0.03), ring(0.04, 0.004)];
      const crown = line.place(u, middle[1] + (next() - 0.5) * 0.05, middle[0] + (next() - 0.5) * 0.1).addScaledVector(away, 0.02 + next() * 0.02);
      const heart = line.place(u, middle[1], middle[0]).addScaledVector(away, -0.06);
      for (let i = 0; i < 4; i++) {
        const j = (i + 1) % 4;
        const side = arris[i].clone().add(arris[j]).multiplyScalar(0.5).sub(heart);
        m.face([root[i], root[j], arris[j], arris[i]], side, [0.05, 0.05, 0.5 * tone, 0.5 * tone], moss);
        m.face([arris[i], arris[j], brow[j], brow[i]], side, [0.62 * tone, 0.62 * tone, tone, tone], moss);
        m.face([brow[i], brow[j], crown], away, tone, moss);
      }
      m.stones++;
    }
  }

  // Darkness behind the joints.
  for (let u = 0; u < line.length - 1e-6;) {
    const stop = Math.min(line.length, u + 0.8, ...line.at.filter((c) => c > u + 1e-6));
    const low = Math.min(footAt(u), footAt(stop)) - 0.3;
    const levelsOf = [top - coping.thick + 0.02, (top + low) / 2, low]; // it ends inside the coping, which may stand back from the face
    for (let k = 0; k < 2; k++) {
      m.face([line.place(u, levelsOf[k], -0.1), line.place(stop, levelsOf[k], -0.1), line.place(stop, levelsOf[k + 1], -0.1), line.place(u, levelsOf[k + 1], -0.1)], line.outward((u + stop) / 2), 0.035);
    }
    u = stop;
  }

  const caps = layCoping(m, line, top, coping);

  // Earth behind the wall. It goes from the level of the coping down to the hill, and its far edge wanders.
  const fill = [];
  if (back) {
    const [from, to] = earth.map((k) => line.at[k]);
    const across = Math.max(3, Math.ceil((to - from) / 0.3));
    const deep = 8;
    const grid = Array.from({ length: across + 1 }, (_, c) => Array.from({ length: deep + 1 }, (_, r) => {
      const u = lerp(from + 0.1, to - 0.1, c / across);
      const t = r / deep;
      const p = line.place(u, top, -0.16);
      const reach = t * (0.74 + 0.26 * blur(p.x * 0.9, top * 7, p.z * 0.9 + 3));
      p.x += back[0] * reach;
      p.z += back[1] * reach;
      // Past the coping the two ends slope down too, so no cut bank of earth shows.
      const rough = 0.16 * (blur(p.x * 2.3, 5, p.z * 2.3) - 0.5) - 0.1;
      const end = smooth(0, 0.42, Math.min(u - from, to - u) + rough);
      // Where the wall turns back into the hill, earth stands behind the return and comes down before the return ends.
      const near = u - from < to - u;
      const turns = near ? from > 0 : to < line.length - 1e-6;
      const [tip, bend] = near ? [points[0], points[1]] : [points.at(-1), points.at(-2)];
      const past = ((p.x - tip[0]) * (tip[0] - bend[0]) + (p.z - tip[1]) * (tip[1] - bend[1])) / Math.hypot(tip[0] - bend[0], tip[1] - bend[1]);
      const under = turns ? (1 - smooth(0.5, 0.95, line.behind(p.x, p.z))) * (1 - smooth(-0.4, -0.02, past)) : 0;
      const full = Math.max((1 - smooth(0.25, 1, t)) * lerp(1, end, smooth(0, 0.3, t)), under);
      p.y = lerp(ground(p.x, p.z) - 0.05, top + 0.024, full) + 0.03 * (blur(p.x * 2.6, top, p.z * 2.6) - 0.5) * full * smooth(0, 0.35, t);
      return p;
    }));
    const lie = (c, r) => {
      const [w, e] = [grid[Math.max(0, c - 1)][r], grid[Math.min(across, c + 1)][r]];
      const [n, f] = [grid[c][Math.max(0, r - 1)], grid[c][Math.min(deep, r + 1)]];
      const normal = V(0, 0, 0).crossVectors(V(0, 0, 0).subVectors(e, w), V(0, 0, 0).subVectors(f, n)).normalize();
      return { p: grid[c][r], n: normal.y < 0 ? normal.negate() : normal, shade: 0.94 };
    };
    for (let c = 0; c < across; c++) for (let r = 0; r < deep; r++) {
      const [p, q, v, w] = [lie(c, r), lie(c + 1, r), lie(c + 1, r + 1), lie(c, r + 1)];
      for (const face of [[p, q, v], [p, v, w]]) { fill.push(face.map((corner) => corner.p)); m.curved(face, EARTH); }
    }
    for (const c of [0, across]) for (let r = 0; r < 3; r++) { // close the two ends under the coping
      const [p, q] = [grid[c][r], grid[c][r + 1]];
      const low = (v) => V(v.x, Math.min(v.y, ground(v.x, v.z)) - 0.15, v.z);
      m.face([p, q, low(q), low(p)], V(c ? 1 : -1, 0, 0).multiplyScalar(Math.sign(line.place(to, top, 0).x - line.place(from, top, 0).x) || 1), 0.55, EARTH);
    }
  }
  if (floor) {
    const flat = floor.map(([x, z]) => new THREE.Vector2(x, z));
    // Small pieces, each a little out of level, so the edge where it goes under the court gravel wanders.
    const settle = (a, b, c) => {
      const sides = [[a, b, c], [b, c, a], [c, a, b]].sort((p, q) => q[0].distanceToSquared(q[1]) - p[0].distanceToSquared(p[1]));
      const [p, q, far] = sides[0];
      if (p.distanceToSquared(q) > 0.45 ** 2) { const half = p.clone().add(q).multiplyScalar(0.5); settle(p, half, far); settle(half, q, far); return; }
      m.curved([a, b, c].map(({ x, y: z }) => ({ p: V(x, top - 0.014 + 0.06 * (blur(x * 1.4, 2, z * 1.4) - 0.5) * smooth(0.45, 0.8, line.behind(x, z)), z), n: V(0, 1, 0), shade: 0.94 })), EARTH);
    };
    for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(flat, [])) settle(flat[a], flat[b], flat[c]);
  }
  if (shore) layShore(m, line, top, footAt, ground);

  // What the wall covers on the map: its stones from the foot of the face to the back of the coping, then the earth or the court behind it.
  const along = Array.from({ length: feet.length }, (_, k) => Math.min(line.length, k * 0.25));
  const flatten = ({ x, z }) => [x, z];
  const clear = keep === undefined ? line : new WallLine(points, top, keep);
  const clearFeet = clear === line ? feet : feetOf(clear);
  const covers = [[...along.map((u, k) => flatten(clear.place(u, clearFeet[k], 0.06))), ...along.map((u) => flatten(clear.place(u, top, -COPING.deep))).reverse()]];
  if (back) {
    const edge = points.slice(earth[0], earth[1] + 1);
    covers.push([...edge, ...edge.map(([x, z]) => [x + back[0], z + back[1]]).reverse()]);
  }
  if (floor) covers.push(floor);
  return { covers, terrace: back ? new Terrace(points, top, earth, caps, fill, ground) : null };
}

/** The highest rise that the visitor takes in one step, as in FirstPersonController.js. */
const STEP_UP = 0.45;
/** Feet on a terrace stay this far behind the face of its wall. */
const BRINK = 0.15;

/** Height of the highest triangle over a place, or null. */
function heightOn(triangles, x, z) {
  let best = null;
  for (const [a, b, c] of triangles) {
    const area = (b.z - c.z) * (a.x - c.x) + (c.x - b.x) * (a.z - c.z);
    if (Math.abs(area) < 1e-9) continue;
    const s = ((b.z - c.z) * (x - c.x) + (c.x - b.x) * (z - c.z)) / area;
    const t = ((c.z - a.z) * (x - c.x) + (a.x - c.x) * (z - c.z)) / area;
    if (s >= -1e-6 && t >= -1e-6 && s + t <= 1 + 1e-6) best = Math.max(best ?? -Infinity, s * a.y + t * b.y + (1 - s - t) * c.y);
  }
  return best;
}

/** The top of a riverside wall as ground to walk on: the coping, then the earth behind it. */
class Terrace {
  constructor(line, top, earth, caps, fill, ground) {
    this.y = top + COPING.up;
    this.ground = ground;
    this.caps = caps;
    this.fill = fill;
    this.line = line;
    // sheer: the face over the river. The short returns at the ends stay open where the ground beside them is one step down or less.
    this.runs = line.slice(1).map(([bx, bz], k) => {
      const [ax, az] = line[k];
      const l = Math.hypot(bx - ax, bz - az);
      return { ax, az, dx: (bx - ax) / l, dz: (bz - az) / l, l, sheer: k >= earth[0] && k < earth[1] };
    });
    const places = [...line, ...fill.flat().map(({ x, z }) => [x, z])];
    this.box = [0, 1].flatMap((c) => [Math.min(...places.map((p) => p[c])) - COPING.deep, Math.max(...places.map((p) => p[c])) + COPING.deep]);
  }

  near(x, z, margin = 0) { const [x0, x1, z0, z1] = this.box; return x > x0 - margin && x < x1 + margin && z > z0 - margin && z < z1 + margin; }

  /** Metres along a run and out from its face. */
  static from({ ax, az, dx, dz }, x, z) { return { along: (x - ax) * dx + (z - az) * dz, out: (z - az) * dx - (x - ax) * dz }; }

  /** Height of the top at a place, or null beside the terrace. */
  topAt(x, z) {
    if (!this.near(x, z)) return null;
    const stone = heightOn(this.caps, x, z);
    const soil = heightOn(this.fill, x, z);
    if (stone !== null) return Math.max(stone, soil ?? stone);
    // A foot spans a joint, which has stone close by on both sides. In front of a broken edge there is no stone, so there is nothing to stand on.
    for (const { dx, dz } of this.runs) {
      const [one, other] = [heightOn(this.caps, x - dx * 0.03, z - dz * 0.03), heightOn(this.caps, x + dx * 0.03, z + dz * 0.03)];
      if (one !== null && other !== null) return Math.max((one + other) / 2, soil ?? -Infinity);
    }
    return soil;
  }

  /** From above the sheer face is a brink. From too far below, the whole wall is solid. Between the two it is one step. */
  resolve(pos, radius) {
    if (pos.y === undefined || !this.near(pos.x, pos.z, radius)) return false;
    let moved = false;
    if (pos.y > this.y - 0.1) {
      for (const run of this.runs) {
        const { along, out } = Terrace.from(run, pos.x, pos.z);
        if (along < 0 || along > run.l || out <= -BRINK || out > BRINK) continue;
        if (!run.sheer && this.y - this.ground(run.ax + run.dx * along - run.dz * radius, run.az + run.dz * along + run.dx * radius) <= STEP_UP) continue;
        pos.x += run.dz * (out + BRINK);
        pos.z -= run.dx * (out + BRINK);
        moved = true;
      }
    } else if (this.y - pos.y > STEP_UP) {
      const inside = outsideOf(this.line, pos.x, pos.z) === 0;
      let best = Infinity;
      let to = null;
      for (const run of this.runs) {
        const along = clamp(Terrace.from(run, pos.x, pos.z).along, 0, run.l);
        const [x, z] = [run.ax + run.dx * along, run.az + run.dz * along];
        const d = Math.hypot(pos.x - x, pos.z - z);
        if (d < best) { best = d; to = { x, z, run }; }
      }
      if (inside || best < radius) {
        const [nx, nz] = inside || best < 1e-6 ? [-to.run.dz, to.run.dx] : [(pos.x - to.x) / best, (pos.z - to.z) / best];
        pos.x = to.x + nx * radius;
        pos.z = to.z + nz * radius;
        moved = true;
      }
    }
    return moved;
  }
}

/* ================================================================== */
/* Stone surface                                                      */
/* ================================================================== */

const n4 = (v) => v.toFixed(4);
const BED_GLSL = `vec3(${n4(BED.x)}, ${n4(BED.y)}, ${n4(BED.z)})`;

/** Wet volcanic granite, and packed earth where the moss value is EARTH. strata is 1 for bedrock, whose bands follow the beds of the whole valley, and 0 for cut stone. */
function createStoneMaterial(textures, glows, { name, tile, strata, relief, tint }) {
  const granite = textures.get('granite');
  const floor = textures.get('forestFloor');
  const material = new THREE.MeshStandardMaterial({ name, color: tint });
  const uniforms = {
    tStone: { value: granite.map }, tStoneNormal: { value: granite.normalMap }, tStoneRough: { value: granite.roughnessMap },
    tMoss: { value: floor.map }, tMossNormal: { value: floor.normalMap },
    uTile: { value: 1 / tile }, uStrata: { value: strata }, uRelief: { value: relief },
    ...glows,
  };
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 aRock;\nvarying vec2 vRock;\nvarying vec3 vStoneAt;\nvarying vec3 vStoneN;')
      .replace('#include <project_vertex>', /* glsl */`#include <project_vertex>
        vec4 stoneAt = vec4(transformed, 1.0);
        vec3 stoneTurn = objectNormal;
        #ifdef USE_INSTANCING
          mat3 stoneBasis = mat3(instanceMatrix);
          stoneAt = instanceMatrix * stoneAt;
          stoneTurn = stoneBasis * (stoneTurn / vec3(dot(stoneBasis[0], stoneBasis[0]), dot(stoneBasis[1], stoneBasis[1]), dot(stoneBasis[2], stoneBasis[2])));
        #endif
        vStoneAt = (modelMatrix * stoneAt).xyz;
        vStoneN = mat3(modelMatrix) * stoneTurn;
        vRock = aRock;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', /* glsl */`#include <common>
        uniform sampler2D tMoss, tMossNormal;
        uniform float uTile, uStrata, uRelief;
        varying vec2 vRock; varying vec3 vStoneAt; varying vec3 vStoneN;
        float wild; float openness; // vRock.x holds both: see WILD
        vec3 stoneW; vec3 stoneBent; vec3 cragged; float mossy; float soaked; float damp; float seam; float cracked; vec2 petal;
        ${BREAKUP_GLSL}
        ${STONE_GLSL}
        ${LOCAL_GLOW_PBR_GLSL}
        ${NOISE_GLSL}
        ${WATER_LEVEL_GLSL}`)
      .replace('#include <map_fragment>', /* glsl */`
        vec3 stoneN = normalize(vStoneN);
        wild = step(${n4(WILD / 2)}, vRock.x);
        openness = max(vRock.x - wild * ${n4(WILD)}, 0.0);
        float reach = length(fwidth(vStoneAt)); // metres in one pixel
        stoneW = pow(abs(stoneN), vec3(5.0)); stoneW /= stoneW.x + stoneW.y + stoneW.z;
        vec3 stoneP = vStoneAt * uTile;
        StoneSkin skin = stoneSkin(stoneP, vec3(0.0), stoneW);
        vec3 stone = skin.color;
        vec3 broad = broadTone(vStoneAt);
        float earth = smoothstep(1.4, 1.6, vRock.y);
        // Cut stone brings one moss value for each stone. Slow noise in world space takes most of it over, so a patch runs across the joints
        // and thins out at its edge. With the value alone, single stones stood out as green rectangles.
        float mossHold = mix(min(vRock.y, 1.0), smoothstep(0.3, 0.7, gorgeCloud(vStoneAt * vec3(1.15, 1.9, 1.15) + 41.0)), 0.7 * (1.0 - uStrata) * (1.0 - wild));
        float crevice = smoothstep(1.05, 1.2, vRock.y) * (1.0 - earth);
        float patchy = gorgeCloud(vStoneAt * 1.7);
        float grainy = gorgeBlur(vStoneAt * 85.0);
        float fine = clamp(1.0 - length(fwidth(vStoneAt)) * 45.0, 0.0, 1.0); // the finest marks fade before they shimmer
        // Bright feldspar and black mica.
        float speck = gorgeBlur(vStoneAt * 46.0);
        stone *= 1.0 + fine * (0.5 * smoothstep(0.7, 0.86, speck) - 0.42 * smoothstep(0.32, 0.18, speck));

        // Beds: one column of rock for the whole valley, read across the bedding.
        float across = dot(vStoneAt, ${BED_GLSL}) + (patchy - 0.5) * 0.06
          + ${FOLDS.map(([size, x, y, z, phase]) => `${n4(size)} * sin(dot(vStoneAt, vec3(${n4(x)}, ${n4(y)}, ${n4(z)})) + ${n4(phase)})`).join(' + ')};
        float cycle = floor(across / ${n4(CYCLE)});
        float inBed = across - cycle * ${n4(CYCLE)};
        float bed = inBed < ${n4(BEDS[1].from)} ? 0.0 : inBed < ${n4(BEDS[2].from)} ? 1.0 : inBed < ${n4(BEDS[3].from)} ? 2.0 : 3.0;
        float bedTone = gorgeHash(vec3(cycle * 7.0 + bed, 3.0, 11.0));
        float upright = 1.0 - abs(dot(stoneN, ${BED_GLSL}));
        float toSeam = min(min(inBed, ${n4(CYCLE)} - inBed), min(abs(inBed - ${n4(BEDS[1].from)}), min(abs(inBed - ${n4(BEDS[2].from)}), abs(inBed - ${n4(BEDS[3].from)}))));
        float acrossPixel = fwidth(across);
        // A parting between two beds is an eroded line: soft, uneven and closed in places.
        seam = uStrata * upright * (1.0 - smoothstep(0.0, 0.09 + acrossPixel, toSeam)) * smoothstep(0.34, 0.62, patchy) * 0.6 * clamp(1.2 - acrossPixel * 8.0, 0.0, 1.0);
        float lamina = gorgeBlur(vec3(across * 21.0, patchy * 2.0, cycle)) - 0.5;
        vec3 banded = mix(vec3(1.0), mix(vec3(0.72, 0.77, 0.86), vec3(1.16, 1.1, 1.0), bedTone), 0.45 + 0.55 * smoothstep(0.0, 0.12, toSeam));
        stone *= mix(vec3(1.0), banded * (1.0 + 0.3 * lamina * upright * clamp(1.0 - acrossPixel * 12.0, 0.0, 1.0)), uStrata);
        stone *= 1.0 - 0.72 * seam;

        // Crags too small for the mesh: worn ribs with fractures between them, pressed flat along the beds. Each size fades before it shimmers.
        cragged = vec3(0.0); cracked = 0.0;
        if (uStrata > 0.5) {
          vec3 cragP = vStoneAt + ${BED_GLSL} * 0.9 * across;
          float cragPixel = length(fwidth(vStoneAt));
          float size = 1.7;
          float deep = 0.05;
          for (int i = 0; i < 3; i++) {
            vec4 n = gorgeSlope(cragP * size + float(i) * 13.7);
            float w = n.x * 2.0 - 1.0;
            float rib = sqrt(w * w + 0.006);
            float shown = clamp(1.6 - cragPixel * size * 3.0, 0.0, 1.0);
            cragged += n.yzw * (w / rib) * 2.0 * size * deep * shown;
            cracked = max(cracked, (1.0 - smoothstep(0.02, 0.2, abs(w))) * shown * (i == 0 ? 0.55 : 0.4));
            size *= 2.3;
            deep *= 0.44;
          }
          cragged += ${BED_GLSL} * 0.9 * dot(${BED_GLSL}, cragged);
          cragged -= stoneN * dot(stoneN, cragged);
          stone *= 1.0 - 0.6 * cracked;
        } else if (wild > 0.5) {
          cracked = gorgeFracture(vStoneAt, stoneN, reach, cragged);
          stone *= 1.0 - 0.52 * cracked;
        }

        // Splash zone: black, shining rock at the water, with an uneven tide line.
        float overWater = vStoneAt.y - gorgeWater(vStoneAt.x);
        soaked = 1.0 - smoothstep(0.3, 0.72, overWater + (patchy - 0.5) * 0.45);
        // Over it the spray keeps the bedrock dark and damp.
        damp = uStrata * (1.0 - smoothstep(0.55, 1.7, overWater + (patchy - 0.5) * 0.9)) + wild * (1.0 - smoothstep(0.35, 0.9, overWater + (patchy - 0.5) * 0.4));
        // Rain runs down the open faces in dark strings.
        float streak = smoothstep(0.5, 0.72, gorgeCloud(vStoneAt * vec3(5.0, 0.55, 5.0))) * (1.0 - abs(stoneN.y));
        stone *= mix(1.0, 0.62, streak) * mix(0.8, 1.14, patchy) * mix(vec3(1.0), broadTint(broad), 1.0 - 0.5 * uStrata);
        float film = smoothstep(0.52, 0.7, gorgeCloud(vStoneAt * 1.4 + 9.0) + broad.z * 0.18) * smoothstep(0.55, 0.85, stoneN.y) * (1.0 - uStrata);
        stone *= mix(1.0, 0.64, film);
        // Moss takes only the faces that look up. On bedrock it is thick, and it hangs over the lips of the shelves in uneven tongues.
        float lie = gorgeBlur(vStoneAt * 0.75 + 3.1);
        float shelf = mix(smoothstep(0.58, 0.74, normalize(stoneN - cragged * 0.9 * wild).y), smoothstep(0.48, 0.68, normalize(stoneN - cragged * 0.45).y + (lie - 0.5) * 0.34 + (patchy - 0.5) * 0.2), uStrata);
        shelf = max(shelf, crevice * 0.9);
        mossy = shelf * smoothstep(0.3, 0.52, crevice * 0.2 +  patchy * 0.8 + 0.12 + mossHold * 0.3 + uStrata * (0.1 + (lie - 0.5) * 0.3) + (1.0 - uStrata) * (broad.x * 0.5 + broad.y * 0.4 - 0.1) + (grainy - 0.5) * 0.18) * (1.0 - soaked * 0.9);
        float velvet = gorgeBlur(vStoneAt * 170.0) * 0.6 * fine + grainy * 0.4 + 0.3 * (1.0 - fine);
        vec3 mossColor = mix(vec3(0.0165, 0.027, 0.0074), vec3(0.054, 0.088, 0.024), velvet * 0.75 + patchy * 0.35);
        // Velvet mountain moss, #384d2a to #4c6334. The tint of the rock must not stain it.
        vec3 velvetColor = mix(vec3(0.0395, 0.0742, 0.0232), vec3(0.0723, 0.1248, 0.0343), clamp(velvet * 0.7 + patchy * 0.5 - 0.1, 0.0, 1.0)) * mix(0.72, 1.0, velvet) / diffuse;
        // Real cushions and needles, so moss stays crisp when the eye is close.
        vec2 mossAt = vStoneAt.xz * 0.98 + vStoneAt.y * vec2(0.8, 0.55);
        HexTaps mossTaps = hexTaps(mossAt, dFdx(mossAt), dFdy(mossAt));
        vec3 cushion = vec3(0.04);
        if (mossy > 0.01 || earth > 0.0) cushion = hexColor(tMoss, mossTaps);
        mossColor *= mix(0.6, 1.65, smoothstep(0.008, 0.085, cushion.g)) * (1.0 + broad.x * 0.5) * mix(vec3(1.0), vec3(1.18, 1.05, 0.85), clamp(broad.y + 0.35, 0.0, 1.0));
        mossy *= 1.0 - earth;
        // The rock under the edge of a moss cap stays wet.
        float rim = wild * smoothstep(0.06, 0.24, mossy) * (1.0 - smoothstep(0.34, 0.6, mossy)) * (1.0 - soaked);
        stone *= mix(1.0, 0.64, rim);
        stone = mix(stone, mix(mossColor, velvetColor, uStrata), mossy * 0.95);
        // Packed earth is the forest floor of the ground beside it, so the two run together.
        stone = mix(stone, cushion * mix(0.7, 1.15, gorgeCloud(vStoneAt * 0.55)) * broadTint(broad), earth);
        stone *= mix(1.0, 0.36, soaked) * mix(1.0, 0.62, damp * (1.0 - soaked));
        float pixel = length(fwidth(vStoneAt.xz));
        petal = stoneN.y > 0.75 ? petalLitter(vStoneAt.xz, pixel, (1.0 - uStrata) * (0.05 + 0.1 * mossy + 0.05 * earth) * (1.0 - soaked) * smoothstep(0.35, 0.62, patchy + broad.y * 0.4)) : vec2(0.0);
        stone = mix(stone, PETAL * petal.y, petal.x);
        diffuseColor.rgb *= stone * openness;`)
      .replace('#include <roughnessmap_fragment>', /* glsl */`
        float roughnessFactor = clamp(0.85 + (skin.rough - 0.8) * 0.6, 0.6, 1.0);
        roughnessFactor = mix(roughnessFactor, 0.42, streak * 0.75);
        roughnessFactor = mix(roughnessFactor, 0.42, damp * 0.7);
        roughnessFactor = mix(roughnessFactor, 0.24, film * 0.85);
        roughnessFactor = mix(roughnessFactor, 0.94, max(mossy, earth));
        roughnessFactor = mix(roughnessFactor, 0.28, rim * 0.8);
        roughnessFactor = mix(roughnessFactor, 0.12 + 0.08 * patchy, soaked);
        roughnessFactor = mix(roughnessFactor, 0.7, petal.x);`)
      .replace('#include <normal_fragment_maps>', /* glsl */`
        vec3 bump = skin.bump;
        vec3 tuft = vec3(0.0);
        if (mossy > 0.01 || earth > 0.0) tuft.xz = hexBump(tMossNormal, mossTaps);
        bump *= mix(1.0, 0.4, uStrata); // the chisel marks of the texture belong to cut stone
        bump = (mix(bump * (1.0 - soaked * 0.5 - film * 0.25), tuft * 1.1, max(mossy, earth)) - cragged * (1.0 - 0.65 * mossy) * (1.0 - 0.25 * soaked)) * (1.0 - petal.x);
        stoneBent = normalize(stoneN + bump * uRelief);
        roughnessFactor = calmGloss(stoneBent, roughnessFactor);
        normal = normalize((viewMatrix * vec4(stoneBent, 0.0)).xyz);`)
      .replace('#include <lights_fragment_begin>', `#include <lights_fragment_begin>\n${LOCAL_GLOW_PBR_APPLY}`)
      .replace('#include <emissivemap_fragment>', /* glsl */`
        // The real lamps light the stone. This is only their second bounce, off wet ground and walls.
        totalEmissiveRadiance += diffuseColor.rgb * lanternGlow(vStoneAt, normalize(stoneBent + vec3(0.0, 0.35, 0.0)), 0.35) * 0.2;
        // Blue-hour sky on the edges that turn away from the eye. It cuts the cliffs out from the trees behind them.
        // Cut stone gets almost none: on the arris of a coping it drew one bright ruled line along the bank.
        float turned = 1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0);
        float skyward = smoothstep(-0.25, 0.75, stoneBent.y);
        totalEmissiveRadiance += ${glsl(SKY.horizon)} * pow(turned, 4.0) * (0.25 + 0.75 * skyward) * openness * mix(0.5, 0.32, mossy) * (1.0 - 0.7 * seam) * mix(0.06, 1.0, uStrata);`)
      .replace('#include <aomap_fragment>', /* glsl */`
        // Joints and undercuts see little sky.
        float openSky = clamp(openness, 0.0, 1.0) * (1.0 - 0.6 * seam) * (1.0 - 0.5 * cracked * (1.0 - mossy));
        reflectedLight.indirectDiffuse *= openSky;
        reflectedLight.indirectSpecular *= openSky * openSky;`);
  };
  material.customProgramCacheKey = () => 'elsewhere-gorge-stone';
  return material;
}

/* ================================================================== */
/* Rain puddles                                                       */
/* ================================================================== */

const POOL_LIFT = 0.008;
/** Paving stands over the ground, so the water lies on the paving: [x0, x1, z0, z1, metres]. */
const PAVED = [[-1.7, 1.7, -1.8, 4.42, 0.02], [-1.6, 1.7, -7.2, -3.46, 0.028], [-1.6, 1.7, -13.3, -12, 0.028], [-1.6, 1.8, -33.4, -23.4, 0.028]];
/** The middle of a tread, counted from the near edge of a flight. */
const tread = (flight, step) => FLIGHTS[flight].z0 - (step - 0.5) * FLIGHTS[flight].run;

/** [x, z, half width, half depth, step]. step: the pool lies on one tread and stays level. */
const POOLS = [
  // The lane, where the lattice windows and the paper lanterns stand over it.
  [-0.78, 3.5, 0.66, 0.42], [0.92, 2.72, 0.5, 0.36], [-1.12, 1.62, 0.44, 0.5], [-0.72, 0.12, 0.5, 0.36], [1.02, -0.86, 0.42, 0.32], [-0.5, -1.22, 0.66, 0.36],
  [0.32, tread(0, 2), 0.4, 0.13, true],
  // Under the torii.
  [-0.62, -4.3, 0.58, 0.4], [0.34, -5.72, 0.74, 0.44], [-0.42, -6.62, 0.5, 0.3],
  [-0.5, tread(1, 4), 0.42, 0.12, true], [0.52, tread(1, 9), 0.38, 0.12, true],
  // The two bridge heads.
  [-0.42, -12.66, 0.62, 0.36], [-0.66, -24.5, 0.68, 0.44],
];

function poolGeometry(ground) {
  const position = [];
  const pool = [];
  const index = [];
  const rings = 4;
  const around = 20;
  POOLS.forEach(([x, z, wide, deep, step], k) => {
    const paved = PAVED.find(([x0, x1, z0, z1]) => x > x0 && x < x1 && z > z0 && z < z1)?.[4] ?? 0;
    const height = (px, pz) => (step ? pathHeight(z) + 0.008 : ground(px, pz) + paved) + POOL_LIFT;
    const base = position.length / 3;
    const seed = k * 1.618;
    position.push(x, height(x, z), z);
    pool.push(0, seed);
    for (let r = 1; r <= rings; r++) for (let a = 0; a < around; a++) {
      const angle = (a / around) * TAU;
      const lobe = step ? 1 : 1 + 0.16 * Math.sin(angle * 2 + seed * 3) + 0.1 * Math.sin(angle * 3 + seed * 7);
      const px = x + Math.cos(angle) * wide * lobe * (r / rings);
      const pz = z + Math.sin(angle) * deep * lobe * (r / rings);
      position.push(px, height(px, pz), pz);
      pool.push(r / rings, seed);
      const here = base + 1 + (r - 1) * around + a;
      const beside = base + 1 + (r - 1) * around + ((a + 1) % around);
      if (r === 1) index.push(base, beside, here);
      else index.push(here - around, beside, here, here - around, beside - around, beside);
    }
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute('aPool', new THREE.Float32BufferAttribute(pool, 2));
  geometry.setIndex(index);
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

/** Lit paper in the two alley fronts, from RiversideTimberAlley.js: [x of the sheet, z0, z1, low, high, slats]. */
const PANES = [
  [-2.88, 0.62, 1.98, TRAIL_Y + 0.89, TRAIL_Y + 2.07, 1], [-3.27, 2.18, 3.42, TRAIL_Y + 0.77, TRAIL_Y + 2.05, 0], [-2.85, 4.24, 4.67, TRAIL_Y + 0.5, TRAIL_Y + 2.06, 0],
  [2.93, -0.68, 0.73, TRAIL_Y + 0.89, TRAIL_Y + 2.07, 1], [2.93, 0.87, 2.28, TRAIL_Y + 0.89, TRAIL_Y + 2.07, 1], [2.9, 2.75, 3.21, TRAIL_Y + 0.5, TRAIL_Y + 2.06, 0],
];

function createPoolMaterial(glows) {
  return new THREE.ShaderMaterial({
    name: 'rain-puddles',
    transparent: true,
    depthWrite: false,
    premultipliedAlpha: true, // the film darkens the stone by its alpha and adds its reflection on top
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
    uniforms: { uTime: { value: 0 }, uGlowPos: glows.uGlowPos, uGlowColor: glows.uGlowColor },
    vertexShader: /* glsl */`
      attribute vec2 aPool;
      varying vec2 vPool; varying vec3 vW;
      void main() {
        vPool = aPool;
        vec4 w = modelMatrix * vec4(position, 1.0);
        vW = w.xyz;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: /* glsl */`
      uniform float uTime;
      uniform vec3 uGlowPos[${sharedGlows.uGlowPos.value.length}];
      uniform vec3 uGlowColor[${sharedGlows.uGlowColor.value.length}];
      varying vec2 vPool; varying vec3 vW;
      ${SKY_GLSL}
      ${DIAGNOSTIC_GLSL}
      ${NOISE_GLSL}
      ${SOFT_SHINE_GLSL}
      const vec3 EMBER = vec3(1.0, 0.43, 0.11);

      // The last drops fall from the eaves. Each cell waits, takes one drop at its own place, and one ring runs out.
      vec2 dropRings(vec2 p, float cell, float seed) {
        vec2 id = floor(p / cell);
        vec2 at = fract(p / cell) - 0.5;
        float own = gorgeHash(vec3(id, seed));
        float clock = uTime / (1.7 + own * 1.9) + own * 7.0;
        float turn = floor(clock);
        float age = fract(clock);
        float falls = step(gorgeHash(vec3(id, seed + turn)), 0.3);
        vec2 centre = (vec2(gorgeHash(vec3(id + 3.1, turn)), gorgeHash(vec3(id + 8.7, turn))) - 0.5) * 0.4;
        vec2 away = at - centre;
        float r = length(away) + 1e-4;
        float front = age * 0.3;
        float wave = sin((r - front) * 90.0) * exp(-abs(r - front) * 26.0) * (1.0 - age) * (1.0 - age);
        return away / r * wave * falls * smoothstep(0.5, 0.42, max(abs(at.x), abs(at.y)));
      }

      // Lit paper as a flat sheet that the bent ray may meet. Water blurs a far window more than a near one.
      float paneAt(vec3 from, vec3 ray, float x, vec2 z, vec2 y, float slats) {
        float t = (x - from.x) / (abs(ray.x) < 1e-4 ? 1e-4 : ray.x);
        if (t <= 0.0) return 0.0;
        vec3 hit = from + ray * t;
        float soft = 0.02 + 0.022 * t;
        float inside = smoothstep(z.x - soft, z.x + soft, hit.z) * smoothstep(z.y + soft, z.y - soft, hit.z)
          * smoothstep(y.x - soft, y.x + soft, hit.y) * smoothstep(y.y + soft, y.y - soft, hit.y);
        // One lattice bar in three is deep enough to show.
        float bars = 0.5 + 0.5 * cos(6.2832 * hit.z / 0.194);
        float see = clamp(1.0 - fwidth(hit.z) * 7.0, 0.0, 1.0);
        float lit = 1.0 - slats * mix(0.35, 0.8 * smoothstep(0.45, 0.8, bars), see);
        float under = hit.y - mix(y.x, y.y, 0.3);
        float lamp = 1.08 / (0.92 + under * under * 1.3); // the lamp stands low behind the sheet
        return inside * lit * lamp * smoothstep(11.0, 5.0, t);
      }

      void main() {
        float rough = gorgeCloud(vec3(vW.xz * 4.6, vPool.y * 9.0));
        float grit = gorgeCloud(vec3(vW.xz * 17.0, 2.0));
        // The hollows between the cobbles fill first, so the shore is ragged and small stones stand dry.
        float depth = (1.0 - vPool.x) * (0.06 + 1.75 * rough - 0.62 * grit);
        float water = smoothstep(0.12, 0.2, depth);
        float damp = smoothstep(0.0, 0.2, depth);
        if (damp < 0.003) discard;

        // Slopes of the film: rings, and a breath of wind down the lane.
        float near = clamp(1.4 - length(fwidth(vW.xz)) * 40.0, 0.0, 1.0);
        vec2 slope = (dropRings(vW.xz, 0.31, 1.0) + dropRings(vW.xz + 7.7, 0.23, 5.0)) * 0.085 * near;
        vec2 drift = vW.xz * vec2(23.0, 15.0);
        slope += vec2(sin(drift.y + drift.x * 0.4 + uTime * 2.1), sin(drift.x * 0.7 - drift.y * 0.5 + uTime * 1.7)) * 0.005 * (0.4 + 0.6 * gorgeBlur(vec3(vW.xz * 1.3 + uTime * 0.25, 4.0)));
        slope *= water;
        vec3 n = normalize(vec3(-slope.x, 1.0, -slope.y));
        #if VIEW_MODE > 0
          gl_FragColor = vec4(diagnose(vec3(0.0), n) * water, water);
        #else
          vec3 toEye = normalize(cameraPosition - vW);
          float facing = clamp(dot(n, toEye), 0.0, 1.0);
          float fresnel = 0.02 + 0.98 * pow(1.0 - facing, 5.0); // Schlick, water
          vec3 ray = reflect(-toEye, n);
          ray.y = max(ray.y, 0.02);

          // Sky between the eaves. The houses are dark in the water.
          vec3 sky = mix(${glsl(SKY.horizon)}, ${glsl(SKY.mid)}, smoothstep(0.05, 0.7, ray.y));
          float wallX = ray.x < 0.0 ? -2.85 : 2.9;
          float toWall = (wallX - vW.x) / (abs(ray.x) < 1e-4 ? 1e-4 : ray.x);
          vec3 onWall = vW + ray * toWall;
          vec2 front = ray.x < 0.0 ? vec2(0.55, 5.05) : vec2(-0.75, 3.9);
          float roof = ${n4(TRAIL_Y)} + (ray.x < 0.0 ? 4.9 : 3.5);
          float house = smoothstep(front.x - 0.2, front.x, onWall.z) * smoothstep(front.y + 0.2, front.y, onWall.z) * smoothstep(roof + 0.15, roof - 0.15, onWall.y) * step(0.0, toWall);
          vec3 color = mix(sky, vec3(0.006, 0.006, 0.007), house * 0.92) * fresnel;

          // Lit windows. The eye is used to the dark, so the lift is above the true mirror strength of water.
          float shine = clamp(fresnel * 3.0 + 0.1, 0.0, 1.0);
          float paper = 0.0;
          ${PANES.map(([x, z0, z1, y0, y1, slats]) => `paper += paneAt(vW, ray, ${n4(x)}, vec2(${n4(z0)}, ${n4(z1)}), vec2(${n4(y0)}, ${n4(y1)}), ${n4(slats)});`).join('\n          ')}
          vec3 gleam = EMBER * paper * 1.05 * shine;

          // Lamps: a gold core and a tail that ripples stretch toward the eye.
          vec3 level = normalize(vec3(-toEye.z, 0.0, toEye.x) + vec3(1e-5, 0.0, 0.0));
          for (int i = 0; i < ${sharedGlows.uGlowPos.value.length}; i++) {
            vec3 d = uGlowPos[i] - vW;
            float r2 = dot(d, d);
            if (d.y < 0.0 || r2 > 400.0) continue;
            vec3 off = d / sqrt(r2) - ray;
            float sideways = dot(off, level);
            float along2 = max(dot(off, off) - sideways * sideways, 0.0);
            float size = 0.16 * 0.16 / r2 + 0.00025; // a lamp is about 0.3 m wide
            float core = exp(-(sideways * sideways / size + along2 / (size * 2.2)));
            float tail = exp(-(sideways * sideways / (size * 2.2) + along2 / (size * 22.0 + 0.06)));
            gleam += uGlowColor[i] * (core * 0.8 + tail * 0.3) * shine;
          }
          color += softShine(gleam, ${n4(SHINE.top)}); // the same ceiling as the wet stone beside the pool
          float haze = valleyHaze(cameraPosition, vW);
          color = mix(color, valleyAir(-toEye) * fresnel, haze) * water;
          // Standing water hides the pale dust of the stone. A damp rim goes out past it.
          gl_FragColor = vec4(color, water * mix(0.6, 0.85, fresnel) + (1.0 - water) * damp * 0.26);
        #endif
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
}

/* ================================================================== */
/* Assembly                                                           */
/* ================================================================== */

/**
 * @param {object} options
 * @param {object} options.textures ProceduralTextures
 * @param {(x: number, z: number) => number} [options.terrainHeightFn]
 * @param {object} [options.glowUniforms] from Atmosphere.js
 * @param {(x: number, z: number) => { out: number }} [options.riverAtFn]
 * @param {(x: number, z: number) => number} [options.routeDistanceFn] metres outside the walkable route
 * @param {'high' | 'medium'} [options.quality]
 */
export function createGorgeGeology({ textures, terrainHeightFn = terrainHeight, glowUniforms = sharedGlows, riverAtFn = riverAt, routeDistanceFn = routeDistance, quality = 'high' }) {
  const group = new THREE.Group();
  group.name = 'gorge-geology';
  const glows = glowUniforms ?? sharedGlows;
  const diagnosticMaterials = { white: new THREE.MeshStandardMaterial({ color: 0xc8c8c8, roughness: 1 }), normals: new THREE.MeshNormalMaterial() };
  const solid = (mesh, name) => {
    mesh.name = name;
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.userData.diagnosticMaterials = diagnosticMaterials;
    group.add(mesh);
    return mesh;
  };

  /* ---------- bedrock ---------- */
  const bedrock = createStoneMaterial(textures, glows, { name: 'gorge-bedrock', tile: 1.7, strata: 1, relief: 0.95, tint: 0xb4b9c4 });
  const outcrops = placeOutcrops(terrainHeightFn, routeDistanceFn, riverAtFn);
  const standing = outcrops.filter((rock) => !rock.rejected);
  const meshes = {};
  for (const kind of Object.keys(KINDS)) {
    const mine = standing.filter((rock) => rock.kind === kind);
    const { geometry, ends } = outcropGeometry(mine, terrainHeightFn);
    meshes[kind] = solid(new THREE.Mesh(geometry, bedrock), `gorge-${kind}`);
    meshes[kind].userData.ends = ends;
  }
  // Cliffs and buttresses show in the river. The low ledges are too small to read there.
  meshes.ledge.layers.set(NO_REFLECTION);

  /* ---------- walls ---------- */
  const cut = createStoneMaterial(textures, glows, { name: 'ishigaki-granite', tile: 0.95, strata: 0, relief: 0.8, tint: 0xffffff });
  const walls = [[RIVER_WALLS, 'ishigaki-riverside', 1201], [COURT_WALLS, 'ishigaki-shrine-court', 1301]].map(([specs, name, seed]) => {
    const masonry = new Masonry(seed);
    const laid = specs.map((spec) => layWall(masonry, spec, terrainHeightFn));
    return { mesh: solid(new THREE.Mesh(masonry.build(), cut), name), stones: masonry.stones, laid };
  });
  const walled = walls.flatMap(({ laid }) => laid.flatMap(({ covers }) => covers));
  const terraces = walls.flatMap(({ laid }) => laid.flatMap(({ terrace }) => terrace ?? []));

  /* ---------- puddles ---------- */
  const poolMaterial = createPoolMaterial(glows);
  const pools = withDiagnostics(new THREE.Mesh(poolGeometry(terrainHeightFn), poolMaterial));
  pools.name = 'rain-puddles';
  pools.layers.set(NO_REFLECTION);
  group.add(pools);

  /* ---------- solids ---------- */
  // A circle inside each outcrop. It never reaches the route, so it cannot narrow the way.
  const solids = standing.map(({ x, z, radius, top }) => ({ x, z, top, r: Math.min(radius * 0.9, routeDistanceFn(x, z) - 0.6) })).filter(({ r }) => r > 0.15);

  let tier = 'high';
  let clock = 0;
  const triangles = ({ geometry }) => Math.min(geometry.drawRange.count, (geometry.index ?? geometry.attributes.position).count) / 3;

  const api = {
    group,

    update(dt, time) {
      clock = time ?? clock + dt;
      poolMaterial.uniforms.uTime.value = clock;
    },

    /** 'medium' keeps the gorge walls and drops the least important ledges and buttresses. */
    setQuality(name) {
      tier = name === 'medium' || name === 'adaptive' ? 'medium' : 'high';
      const share = tier === 'high' ? { ledge: 1, buttress: 1 } : { ledge: 0.4, buttress: 0.77 };
      for (const [kind, part] of Object.entries(share)) {
        const { geometry, userData } = meshes[kind];
        userData.shown = Math.ceil(userData.ends.length * part);
        geometry.setDrawRange(0, userData.ends[userData.shown - 1] ?? 0);
      }
    },

    /**
     * { y, surface, walkable } on the stone and earth behind the riverside walls, and null elsewhere. Ask this before the valley's own ground.
     * y is the height of the feet. A terrace too high for one step gives null, and resolveCollision keeps those feet out of its wall.
     */
    getGroundInfo(x, z, y) {
      for (const terrace of terraces) {
        const top = terrace.topAt(x, z);
        if (top === null || (y !== undefined && top - y > STEP_UP) || top < terrainHeightFn(x, z)) continue;
        return { y: top, surface: 'stone', walkable: true };
      }
      return null;
    },

    /** Changes x and z of pos. */
    resolveCollision(pos, radius) {
      let moved = false;
      for (const terrace of terraces) moved = terrace.resolve(pos, radius) || moved;
      for (const { x, z, r, top } of solids) {
        const dx = pos.x - x;
        const dz = pos.z - z;
        const d = Math.hypot(dx, dz);
        if (d >= r + radius || (pos.y ?? -Infinity) >= top) continue;
        pos.x = x + (d ? dx / d : 1) * (r + radius);
        pos.z = z + (d ? dz / d : 0) * (r + radius);
        moved = true;
      }
      return moved;
    },

    /** True where a tree or a loose rock would grow through an outcrop or a wall. The forest can ask this. */
    keepOut(x, z, margin = 0) {
      return standing.some((rock) => {
        const { rx, rz } = KINDS[rock.kind];
        const e = rock.matrix.elements;
        const [wide, deep] = [Math.hypot(e[0], e[2]), Math.hypot(e[8], e[10])];
        const flat = (dx, dz) => [(dx * e[0] + dz * e[2]) / wide / (rx * wide + margin), (dx * e[8] + dz * e[10]) / deep / (rz * deep + margin)];
        // The tilted beds lean, so the outline slides sideways from the base to the top of the rock.
        const rise = (rock.top - rock.y) / BED.y;
        const [[u, v], [du, dv]] = [flat(x - rock.x, z - rock.z), flat(BED.x * rise, BED.z * rise)];
        const t = clamp((u * du + v * dv) / (du * du + dv * dv), 0, 1);
        return (u - du * t) ** 4 + (v - dv * t) ** 4 < 1; // the joints cut square corners, so the outline is a rounded box
      }) || walled.some((outline) => outsideOf(outline, x, z) < Math.max(margin, 1e-6));
    },

    getStats() {
      const drawn = [...Object.values(meshes), ...walls.map(({ mesh }) => mesh), pools];
      return {
        drawCalls: drawn.length,
        triangles: drawn.reduce((sum, mesh) => sum + triangles(mesh), 0),
        parts: Object.fromEntries(drawn.map((mesh) => [mesh.name, triangles(mesh)])),
        outcrops: Object.fromEntries(Object.entries(meshes).map(([kind, { userData }]) => [kind, userData.shown ?? userData.ends.length])),
        rejectedOutcrops: outcrops.filter((rock) => rock.rejected).map(({ kind, x, z }) => ({ kind, x, z })),
        wallStones: walls.reduce((sum, { stones }) => sum + stones, 0),
        puddles: POOLS.length,
        dipDegrees: DIP_DEGREES,
        quality: tier,
      };
    },

    dispose() {
      group.removeFromParent();
      for (const mesh of Object.values(meshes)) mesh.geometry.dispose();
      for (const { mesh } of walls) mesh.geometry.dispose();
      pools.geometry.dispose();
      for (const material of [bedrock, cut, poolMaterial, ...Object.values(diagnosticMaterials), ...Object.values(pools.userData.diagnosticMaterials)]) material.dispose();
    },
  };
  api.setQuality(quality);
  return api;
}
