import * as THREE from 'three';
import { DIAGNOSTIC_GLSL, SKY, SKY_GLSL, flicker, glsl, withDiagnostics } from '../shaders/Atmosphere.js';
import { WATER_Y } from '../world/layout.js';
import { WIND_GLSL, WindField } from '../world/WindField.js';
import { Mesher, acquireMaterials, addMesh, rect } from './TempleHaiden.js';

/**
 * The town that the visitor sees from the crown of the bridge: one old mountain town, not a row of boxes.
 * Five kinds of building, after Ine, Kifune, Higashiyama, Takayama and Kurama:
 *   kura      white lime-plaster storehouse with a slate-tile (namako) foot and almost no window,
 *   teahouse  low riverside house under deep eaves, dark charred boards, one lit alcove (funaya: the same family with a boat slip),
 *   machiya   two-storey townhouse, a tiled lower eave, slatted plaster vents, a door to one side and one slatted bay,
 *   shoro     open bell tower with one lantern, and the small hillside shrine hall,
 *   pagoda    the five-storey tower on the head of the spur.
 * What joins them is as important: dry-stone terraces from neighbour to neighbour, tile-capped garden walls, paved lanes and stairs
 * from the piers to the pagoda with a stone lantern about every 14 m, and courtyard pines and hedges.
 * Most of each front is dark board or pale plaster. Light leaves only through a recessed door, one slatted bay and a few upper lights.
 * All geometry is in world metres, so leave the group at the origin. Each material is one draw call for the whole town.
 * There are no point lights. Lamp light on walls, decks and eaves is worked out once for each vertex (see bakeLamps).
 * The basin is open water where the pagoda belongs, so this file also makes the spur: spurHeight() is its ground.
 */

const V = (x, y, z) => new THREE.Vector3(x, y, z);
const { lerp, clamp, smoothstep } = THREE.MathUtils;
const TAU = Math.PI * 2;
const UP = V(0, 1, 0);
const DOWN = V(0, -1, 0);
const EMBER = new THREE.Color(1, 0.43, 0.11); // 2400 K, scene linear
const HEARTH = new THREE.Color(1, 0.29, 0.04); // 2000 K: a hearth or one candle behind the paper
const LANTERN_GOLD = new THREE.Color(1, 0.46, 0.14); // 2600 K: a room with its lanterns lit

/**
 * Share of window bays with nobody at home. At blue hour in Ine, Gion and Higashiyama only 8 to 20 % of the bays are lit
 * (RENDERING-RESEARCH.md section 3). The way in is the one opening of a house that is always lit.
 */
const ASLEEP = 0.8;

/** The crown of the bridge: the eye that this town is composed for. */
const CREST = { x: 0.4, y: 3.2, z: -17.75 };

/** Ascent phases between which each tier lights its festival lanterns, nearest first. Before 0.08 the visitor's own lantern climbs alone. */
const WAKE = [[0.08, 0.4], [0.38, 0.72], [0.7, 1]];
const WAKE_SPAN = 0.09;
/** order 0..1 is the place of a lantern in the queue of its tier. */
const wakeAt = (tier, order) => lerp(WAKE[tier][0], WAKE[tier][1] - WAKE_SPAN, clamp(order, 0, 1));

// Vertex tints over the shared textures.
const POST = [0.36, 0.3, 0.26];
const DECK = [0.6, 0.55, 0.5];
const TILE = [0.92, 0.92, 0.95];
const RIDGE = [2.5, 2.45, 2.5]; // lime mortar in the ridge courses. It holds the last sky light
const EDGE = [1.6, 1.6, 1.7];
const ROCK = [0.8, 0.82, 0.86];
const PAVING = [1.15, 1.16, 1.2]; // worn by feet, so paler than a wall
const TURF = [0.34, 0.42, 0.27]; // moss and beaten earth on a terrace
const BENGARA = [0.62, 0.2, 0.13]; // old iron-red paint
const INDIGO = [0.07, 0.11, 0.3];
const PERSIMMON = [0.5, 0.17, 0.07];
const BRONZE = [1.5, 1.95, 1.8];

/**
 * Outer walls. m: which mesh. kind (plaster only): 0 smooth lime, 1 namako slate tiles with raised lime joints, 2 slatted vent.
 * The lime (shikkui) is old and a little cool, so that a white wall sits in the blue hour and still stands out from tile and board.
 */
const SKIN = {
  charred: { m: 'timber', color: [0.33, 0.32, 0.345] }, // yaki-sugi: burnt cedar with a cold silver sheen
  brown: { m: 'timber', color: [0.5, 0.41, 0.35] },
  silver: { m: 'timber', color: [0.72, 0.73, 0.78] }, // bare cedar, long weathered
  lime: { m: 'plaster', color: [0.66, 0.672, 0.69], kind: 0 },
  ochre: { m: 'plaster', color: [0.46, 0.38, 0.28], kind: 0 }, // earth plaster of a garden wall or a poorer house
  namako: { m: 'plaster', color: [0.66, 0.672, 0.69], kind: 1 },
  vent: { m: 'plaster', color: [0.61, 0.626, 0.65], kind: 2 },
};
/** Kiln batches: each roof has its own age. */
const ROOFS = [[1, 1, 1], [0.8, 0.84, 0.9], [1.14, 1.12, 1.08], [0.86, 0.9, 0.84], [0.98, 0.92, 0.88]];

/* ================================================================== */
/* Places                                                             */
/* ================================================================== */

// Down the river. z: place along the bank. w, d: width and depth. back: metres further from the water than usual. lift: floor over the usual height.
const RIGHT_BANK = [
  { kind: 'teahouse', z: -37, w: 7, d: 4.8, roof: 'irimoya', lift: 0, alcove: -0.16, turn: 0 },
  { kind: 'machiya', z: -45, w: 6.4, d: 5.2, skin: 'charred', upper: 'lime', lift: 0.45, door: 1, deck: 2.2 },
  { kind: 'kura', z: -54.8, w: 4.4, d: 5.4, back: 1.5, lift: 0.3 },
  { kind: 'teahouse', z: -61.2, w: 7.8, d: 5, roof: 'kirizuma', lift: 0.2, alcove: 0.2, skin: 'brown' },
  { kind: 'funaya', z: -69.6, w: 4.6, d: 6, lift: 0 },
  { kind: 'machiya', z: -76.6, w: 5.8, d: 5.4, skin: 'brown', upper: 'brown', lift: 0.6, door: -1, back: 0.4, deck: 2 },
  { kind: 'kura', z: -83.6, w: 4.2, d: 5, back: 0.8, lift: 0.5 },
  { kind: 'teahouse', z: -90.8, w: 6.6, d: 4.8, roof: 'irimoya', lift: 0.3, alcove: -0.1 },
];
const LEFT_BANK = [
  { kind: 'teahouse', z: -61, w: 5.8, d: 4.2, roof: 'kirizuma', lift: -0.2, alcove: 0.16, small: true },
  { kind: 'kura', z: -70.6, w: 4, d: 4.6, lift: 0.1 },
  { kind: 'funaya', z: -77, w: 4.4, d: 5.4, lift: 0 },
  { kind: 'machiya', z: -84.8, w: 5.4, d: 4.8, skin: 'charred', upper: 'lime', lift: 0.3, door: 1, deck: 1.6 },
  { kind: 'teahouse', z: -93, w: 5.6, d: 4.4, roof: 'irimoya', lift: 0.4, alcove: -0.12, small: true },
];
// The right slope, one list for each level of terraces, from the far end to the near end. turn: from the usual front. lift: terrace over the slope.
const RIGHT_LEVELS = [
  [ // behind the riverside row: mostly roofs show
    { kind: 'machiya', x: 55.5, z: -92.5, w: 6.4, d: 5, skin: 'brown', upper: 'ochre', door: 1 },
    { kind: 'kura', x: 55.2, z: -80.8, w: 4.4, d: 5.2 },
    { kind: 'machiya', x: 55.3, z: -70, w: 6.8, d: 5.2, skin: 'charred', upper: 'lime', door: -1 },
    { kind: 'kura', x: 54.6, z: -58.5, w: 4.6, d: 5.4, lift: 0.6 },
    { kind: 'kura', x: 55, z: -39.5, w: 4.6, d: 5.6, lift: 0.4 },
  ],
  [
    { kind: 'kura', x: 65, z: -94, w: 4.4, d: 5.4 },
    { kind: 'machiya', x: 65.2, z: -83.5, w: 7, d: 5.2, skin: 'brown', upper: 'lime', door: 1, turn: 0.12 },
    { kind: 'teahouse', x: 64.4, z: -71.5, w: 7.2, d: 4.8, roof: 'irimoya', alcove: -0.18, turn: -0.1 },
    { kind: 'kura', x: 63.8, z: -55.6, w: 4.6, d: 5.6, lift: 0.3 },
    { kind: 'machiya', x: 63.6, z: -47, w: 6.4, d: 5, skin: 'silver', upper: 'charred', door: -1, turn: 0.1 },
  ],
  [
    { kind: 'machiya', x: 74, z: -91, w: 6, d: 4.8, skin: 'charred', upper: 'ochre', door: -1, turn: 0.15 },
    { kind: 'kura', x: 73.6, z: -78.6, w: 4.4, d: 5.2, lift: 0.3 },
    { kind: 'machiya', x: 73.2, z: -68, w: 6.6, d: 5, skin: 'brown', upper: 'lime', door: 1 },
    { kind: 'teahouse', x: 72.8, z: -51.4, w: 6.4, d: 4.6, roof: 'kirizuma', alcove: 0.14, skin: 'silver', turn: 0.12 },
  ],
  [ // the wood begins here
    { kind: 'kura', x: 82, z: -76, w: 4, d: 4.8 },
    { kind: 'shoro', x: 81, z: -61.5, w: 4.6, d: 4.6, lift: 0.6 },
  ],
];
// Further down the valley, round the shrine hall.
const FAR_LEVELS = [
  [
    { kind: 'teahouse', x: 54, z: -160, w: 7, d: 5, roof: 'irimoya', alcove: 0.1, turn: 0.2, lift: 2.4 },
    { kind: 'machiya', x: 46.5, z: -149, w: 6.6, d: 5.2, skin: 'charred', upper: 'lime', door: 1, turn: -0.1, lift: 2 },
    { kind: 'kura', x: 57, z: -136.5, w: 4.6, d: 5.4, turn: 0.1, lift: 1.4 },
    { kind: 'machiya', x: 53.6, z: -122.5, w: 7, d: 5.2, skin: 'brown', upper: 'ochre', door: -1, turn: -0.1, lift: 1.2 },
    { kind: 'teahouse', x: 52.6, z: -104.5, w: 6.6, d: 4.8, roof: 'kirizuma', alcove: -0.15, turn: 0.15, lift: 0.8 },
  ],
  [
    { kind: 'hall', x: 71, z: -143, w: 7.6, d: 5.6, lift: 1.2 },
    { kind: 'machiya', x: 67, z: -124, w: 6.4, d: 5, skin: 'charred', upper: 'lime', door: 1, turn: -0.1 },
    { kind: 'kura', x: 65, z: -108.5, w: 4.4, d: 5.2 },
  ],
];
// y: the floor. The spur takes this height round each house.
const SPUR_HOUSES = [
  { kind: 'teahouse', x: -6.5, z: -118, y: 5.6, w: 6.4, d: 4.6, roof: 'irimoya', alcove: 0.14, turn: -0.15 },
  { kind: 'machiya', x: -15, z: -128, y: 9.6, w: 6.4, d: 5, skin: 'charred', upper: 'lime', door: 1, turn: 0.25 },
  { kind: 'kura', x: -4.6, z: -133, y: 11.6, w: 4.4, d: 5, turn: -0.2 },
  { kind: 'machiya', x: -19.4, z: -142.5, y: 15.4, w: 6, d: 4.8, skin: 'brown', upper: 'ochre', door: -1, turn: 0.25 },
  { kind: 'teahouse', x: -6.4, z: -147, y: 18, w: 5.8, d: 4.6, roof: 'kirizuma', alcove: -0.14, turn: -0.25 },
];
/** y: the top of the stone terrace, 25.4 m above the river. */
const PAGODA = { x: -16, y: 25, z: -166, half: 6.6, yaw: -0.11 };

/** Paved ways, each from its low end to its high end. Together they lead from the piers to the pagoda and to the bell tower. */
const WAYS = [
  { name: 'river lane', tier: 0, order: [0.1, 0.9], points: [[46.8, -34], [48, -38], [48, -45], [49.4, -50], [49, -63], [50, -67], [50.2, -78], [50.4, -86], [49, -93], [46, -102], [46, -106.5], [47.6, -111.4]] },
  { name: 'market stair', tier: 1, order: [0, 0.15], points: [[49.4, -50], [50, -61], [58.5, -65], [60.2, -63.2]] },
  { name: 'contour lane', tier: 1, order: [0.1, 0.6], points: [[60.2, -63.2], [61, -69.5], [59, -74], [60.4, -79.5], [59.2, -85.5], [61, -90.5], [59.5, -95.5], [59, -108], [59, -114.5], [60, -124.5], [65, -138.5], [60.5, -152]] },
  { name: 'bell-tower stair', tier: 1, order: [0.15, 0.45], points: [[59.5, -75.5], [64.5, -78], [67.5, -76.5], [69.5, -73.5], [71.5, -72.5], [73.5, -73.5], [74.5, -75], [80, -66]] },
  { name: 'forest trail', tier: 1, order: [0.45, 0.95], points: [[80, -66], [81.5, -69.5], [85.5, -73], [87, -77], [87, -81], [85, -87], [85, -92], [84.5, -106], [80, -117], [71, -132], [66, -137]] },
  { name: 'terrace lane', tier: 1, order: [0.25, 0.5], points: [[47, -118.6], [46.6, -127], [48.6, -134.6]] },
  { name: 'far lane', tier: 1, order: [0.5, 0.7], points: [[51.4, -141.2], [53.5, -148], [49, -159]] },
  { name: 'left bank lane', tier: 0, order: [0.1, 0.95], points: [[0.6, -61], [-3, -70], [-6.6, -79], [-10, -88], [-11.6, -98], [-9.4, -106.4], [-4.4, -110.4]] },
  { name: 'pagoda stair', tier: 1, order: [0.15, 1], points: [[-4.4, -110.4], [-9, -110.5], [-12, -115], [-12, -120.5], [-9.5, -125.5], [-9, -128.5], [-14, -138.5], [-13.2, -145], [-19, -153], [-18.5, -155], [-15.2, -157]] },
];

/* ================================================================== */
/* The spur                                                           */
/* ================================================================== */

// Crest line: x, z, height of the crest, half width of its flat top.
const CREST_LINE = [[-9, -106, 0.2, 2], [-9.5, -117, 5, 3.4], [-10.5, -131, 10.4, 5], [-12, -146, 17, 5.4], [-15.5, -160, 24.6, 6], [-17, -171, 24.8, 6.6], [-24, -188, 8, 4]];

const cellNoise = (x, z) => { const s = Math.sin(x * 127.1 + z * 311.7) * 43758.5453; return s - Math.floor(s); };
function blur(x, z) {
  const [ix, iz] = [Math.floor(x), Math.floor(z)];
  const [fx, fz] = [x - ix, z - iz].map((f) => f * f * (3 - 2 * f));
  return lerp(lerp(cellNoise(ix, iz), cellNoise(ix + 1, iz), fx), lerp(cellNoise(ix, iz + 1), cellNoise(ix + 1, iz + 1), fx), fz);
}

/** The ground of the spur, or a large negative number away from it. */
function spurHeight(x, z) {
  let height = -99;
  for (let k = 1; k < CREST_LINE.length; k++) {
    const [ax, az, ah, aw] = CREST_LINE[k - 1];
    const [bx, bz, bh, bw] = CREST_LINE[k];
    const t = clamp(((x - ax) * (bx - ax) + (z - az) * (bz - az)) / ((bx - ax) ** 2 + (bz - az) ** 2), 0, 1);
    const off = clamp(Math.hypot(x - lerp(ax, bx, t), z - lerp(az, bz, t)) - lerp(aw, bw, t), 0, 60);
    // Steep crags near the top, and a longer foot of fallen rock.
    height = Math.max(height, lerp(ah, bh, t) - 1.35 * off + 0.011 * off * off);
  }
  if (height < -12) return -99;
  height += (blur(x * 0.23, z * 0.23) - 0.5) * 2.6 + (blur(x * 0.6 + 9, z * 0.6) - 0.5) * 1.1;
  for (const pad of [...SPUR_HOUSES.map((h) => ({ x: h.x, z: h.z, y: h.y - 0.35, r: 4 })), { x: PAGODA.x, z: PAGODA.z, y: PAGODA.y - 0.7, r: 7.6 }]) {
    height = lerp(pad.y, height, smoothstep(Math.hypot(x - pad.x, z - pad.z), pad.r, pad.r + 3));
  }
  return height;
}

/**
 * The ground as Terrain.js draws it. Its grid is about 5 m wide out here, and the drawn slope can differ by 2 m from terrainHeightFn,
 * so walls, stairs and footings read this surface. Keep `spaced` and its numbers the same as there.
 */
function drawnGround(heightAt) {
  const spaced = (centre, half, step, low, high, growth) => {
    const lines = [];
    for (let v = centre - half; v <= centre + half + 1e-6; v += step) lines.push(v);
    let gap = step;
    for (let v = centre - half; v > low;) { gap *= growth; v -= gap; lines.unshift(v); }
    gap = step;
    for (let v = centre + half; v < high;) { gap *= growth; v += gap; lines.push(v); }
    return lines;
  };
  const xs = spaced(1, 14, 0.3, -190, 190, 1.1);
  const zs = spaced(-15, 22, 0.3, -290, 120, 1.1);
  const known = new Map();
  const at = (i, j) => { const k = j * 4096 + i; if (!known.has(k)) known.set(k, heightAt(xs[i], zs[j])); return known.get(k); };
  const cell = (lines, v) => { let [a, b] = [0, lines.length - 1]; while (b - a > 1) { const m = (a + b) >> 1; if (lines[m] <= v) a = m; else b = m; } return a; };
  return (x, z) => {
    const [i, j] = [cell(xs, x), cell(zs, z)];
    const s = (x - xs[i]) / (xs[i + 1] - xs[i]);
    const t = (z - zs[j]) / (zs[j + 1] - zs[j]);
    return s + t < 1
      ? at(i, j) + (at(i + 1, j) - at(i, j)) * s + (at(i, j + 1) - at(i, j)) * t
      : at(i + 1, j + 1) + (at(i, j + 1) - at(i + 1, j + 1)) * (1 - s) + (at(i + 1, j) - at(i + 1, j + 1)) * (1 - t);
  };
}

/* ================================================================== */
/* Kit                                                                */
/* ================================================================== */

/** Axes of one building: u along the front, y up, o out from the front. Every shape below takes [u, y, o]. */
const frameAt = (x, y, z, yaw) => new THREE.Matrix4().makeRotationY(yaw).setPosition(x, y, z);
const turned = (M, angle) => M.clone().multiply(new THREE.Matrix4().makeRotationY(angle));
const spot = (M, u, y, o) => V(u, y, o).applyMatrix4(M);
const facing = (M, u, y, o) => V(u, y, o).transformDirection(M);
const box = (mesher, M, u, y, o, w, h, d, color, options) => mesher.box([u, y, o], [w, h, d], { matrix: M, color, chamfer: 0, ...options });

/** A member that lies on a wall: only its front and its two long edges, so half the triangles of a box. */
function batten(mesher, M, u, y, o, w, h, d, color) {
  const tint = mesher.tone(color, 0.12);
  const upright = h > w;
  const slide = mesher.next();
  const [a, b, c, e, f, g] = [u - w / 2, u + w / 2, y - h / 2, y + h / 2, o - d / 2, o + d / 2];
  const long = (upright ? h : w) / 1.6;
  const side = (points, n) => mesher.face(points.map((q) => spot(M, ...q)), facing(M, ...n), [[0.02, slide], [0.12, slide], [0.12, slide + long], [0.02, slide + long]], tint);
  if (upright) {
    side([[a, c, g], [b, c, g], [b, e, g], [a, e, g]], [0, 0, 1]);
    side([[a, c, f], [a, c, g], [a, e, g], [a, e, f]], [-1, 0, 0]);
    side([[b, c, f], [b, c, g], [b, e, g], [b, e, f]], [1, 0, 0]);
  } else {
    side([[a, c, g], [a, e, g], [b, e, g], [b, c, g]], [0, 0, 1]);
    side([[a, c, f], [a, c, g], [b, c, g], [b, c, f]], [0, -1, 0]);
    side([[a, e, f], [a, e, g], [b, e, g], [b, e, f]], [0, 1, 0]);
  }
}

/** A rafter under a roof: its underside and two flanks. */
function rafter(mesher, from, to, width, height, color) {
  const tint = mesher.tone(color, 0.14);
  const across = to.clone().sub(from).cross(UP).normalize();
  const slide = mesher.next();
  const long = from.distanceTo(to) / 1.6;
  const corner = (p, s, drop) => p.clone().addScaledVector(across, (s * width) / 2).setY(p.y - drop);
  const uv = [[0.02, slide], [0.12, slide], [0.12, slide + long], [0.02, slide + long]];
  mesher.face([corner(from, -1, height), corner(from, 1, height), corner(to, 1, height), corner(to, -1, height)], DOWN, uv, tint);
  for (const s of [-1, 1]) mesher.face([corner(from, s, 0), corner(from, s, height), corner(to, s, height), corner(to, s, 0)], across.clone().multiplyScalar(s), uv, tint);
}

/** What a lit shape is: see the shader in litMaterial. */
const SHOJI = 0; // paper on a fine grid
const LANTERN = 1;
const KOSHI = 2; // a room behind close upright slats
const ROOM = 3; // the back of an open doorway

/**
 * Things that shine. light: standing, festival, start of its wake.
 * warmth: of a room 0 hearth to 1 lantern gold, of a lantern 0 as usual to 1 deep amber.
 * Each room has a seed, and the shader puts its lamp, its low furniture and sometimes a person in another place for each.
 */
class Lit {
  constructor(seed) { this.mesher = new Mesher(seed); this.lit = []; this.hang = []; this.tone = []; }

  mark(start, light, kind, seed, warmth, hookY = null) {
    for (let k = start; k < this.mesher.count; k++) {
      const c = k - start; // the corners of a pane run left, right, right, left from the sill
      this.lit.push(...light, kind);
      this.tone.push(warmth, kind === LANTERN ? 0 : Number(c === 1 || c === 2), kind === LANTERN ? 0 : c >> 1);
      this.hang.push(hookY === null ? 0 : Math.max(0, hookY - this.mesher.p[k * 3 + 1]), seed);
    }
  }

  pane(M, u, y, o, w, h, light, { kind = SHOJI, warmth = null } = {}) {
    const from = this.mesher.count;
    const [a, b, c, d] = [u - w / 2, u + w / 2, y - h / 2, y + h / 2];
    this.mesher.face([spot(M, a, c, o), spot(M, b, c, o), spot(M, b, d, o), spot(M, a, d, o)], facing(M, 0, 0, 1), [[0, 0], [w, 0], [w, h], [0, h]], [1, 1, 1]);
    const seed = this.mesher.next();
    this.mark(from, light, kind, seed, warmth ?? seed);
  }

  /** Paper lantern under a hook. tall is its height in metres. */
  lantern(p, tall, light, hook = 0.18, fine = true, warmth = 0) {
    const from = this.mesher.count;
    const skin = (fine ? [[0.17, 0], [0.29, 0.16], [0.34, 0.5], [0.29, 0.84], [0.17, 1]] : [[0.17, 0], [0.33, 0.3], [0.33, 0.7], [0.17, 1]]).map(([r, y]) => [r * tall, (y - 1) * tall]);
    this.mesher.lathe(skin, fine ? 8 : 6, { matrix: new THREE.Matrix4().makeTranslation(p.x, p.y - hook, p.z), uv: (u, arc, q) => [u, q.y / tall + 1] });
    this.mark(from, light, LANTERN, this.mesher.next(), warmth, p.y);
  }

  build() {
    const geometry = this.mesher.build();
    geometry.deleteAttribute('color');
    geometry.setAttribute('aLit', new THREE.Float32BufferAttribute(this.lit, 4));
    geometry.setAttribute('aHang', new THREE.Float32BufferAttribute(this.hang, 2));
    geometry.setAttribute('aTone', new THREE.Float32BufferAttribute(this.tone, 3));
    return geometry;
  }
}

/** Soft round lights that always face the eye. The river mirror draws them too. */
class Halos {
  constructor() { this.p = []; this.corner = []; this.light = []; this.i = []; this.seed = 0; }

  dot(p, radius, light) {
    const base = this.p.length / 3;
    this.seed = (this.seed + 0.6180339) % 1;
    for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      this.p.push(p.x, p.y, p.z);
      this.corner.push(x, y, radius, this.seed);
      this.light.push(...light);
    }
    this.i.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  build() {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    geometry.setAttribute('corner', new THREE.Float32BufferAttribute(this.corner, 4));
    geometry.setAttribute('light', new THREE.Float32BufferAttribute(this.light, 3));
    geometry.setIndex(this.i);
    return geometry;
  }
}

/** A curved sheet. place(r, c) gives a world point. The normals follow the curve and turn to the side of `toward`. */
function sheet(mesher, rows, columns, place, uv, color, toward) {
  const points = Array.from({ length: rows + 1 }, (_, r) => Array.from({ length: columns + 1 }, (_, c) => place(r, c)));
  const tint = typeof color === 'function' ? color : () => color;
  mesher.grid(rows, columns, (r, c) => {
    const down = points[Math.min(rows, r + 1)][c].clone().sub(points[Math.max(0, r - 1)][c]);
    const along = points[r][Math.min(columns, c + 1)].clone().sub(points[r][Math.max(0, c - 1)]);
    const n = along.cross(down);
    // Where a sheet runs to a point it has no width and so no normal. A zero normal would paint the whole tip black.
    if (n.lengthSq() < 1e-10) n.copy(toward); else n.normalize();
    if (n.dot(toward) < 0) n.negate();
    return [points[r][c], n, ...uv(r, c), tint(r, c)];
  });
}

const TILE_U = 1.06; // the kawara texture is four tiles wide and four courses high
const TILE_V = 1.2;
/** Height share up a slope: flat at the eave and steep at the ridge. */
const bend = (k, curve) => k * (1 - curve) + k * k * curve;
const times = (color, s) => color.map((c, k) => c * (Array.isArray(s) ? s[k] : s));

/**
 * Tiled skirt with lifted corners: from half size A x B at the eave (y0) to a x b at the wall (y1).
 * sides: 0 front, 1 right, 2 back, 3 left. hem: brightness of the eave edge, which draws the line of the roof against the dark.
 */
function skirt(kit, M, { A, B, a, b, y0, y1, curve = 0.35, lift = 0.2, rows = 3, columns = 6, sides = [0, 1, 2, 3], thick = 0.15, age = ROOFS[0], hem = 1 }) {
  const point = (side, s, k, drop = 0) => {
    const long = side % 2 ? lerp(B, b, k) : lerp(A, a, k);
    const out = side % 2 ? lerp(A, a, k) : lerp(B, b, k);
    const y = y0 + (y1 - y0) * bend(k, curve) + lift * Math.abs(s) ** 3 * (1 - k) ** 2 - drop;
    const [u, o] = [[s * long, out], [out, -s * long], [-s * long, -out], [-out, s * long]][side];
    return spot(M, u, y, o);
  };
  for (const side of sides) {
    const across = (c) => (c / columns) * 2 - 1;
    const run = Math.hypot(side % 2 ? A - a : B - b, y1 - y0);
    const long = side % 2 ? [B, b] : [A, a];
    const out = facing(M, ...[[0, 0, 1], [1, 0, 0], [0, 0, -1], [-1, 0, 0]][side]);
    sheet(kit.tiles, rows, columns, (r, c) => point(side, across(c), r / rows), (r, c) => [(across(c) * lerp(long[0], long[1], r / rows)) / TILE_U, (r / rows) * run / TILE_V], kit.tiles.tone(times(TILE, age), 0.08), UP);
    sheet(kit.tiles, 1, columns, (r, c) => point(side, across(c), 0, r * thick), (r, c) => [across(c) * long[0] / TILE_U, r * 0.1], times(EDGE, hem), out);
    sheet(kit.timber, 1, columns, (r, c) => point(side, across(c), r * 0.9, thick), (r, c) => [across(c) * long[0], r * 1.2], SOFFIT, DOWN);
  }
  if (sides.length < 4) return;
  for (const side of sides) { // corner ridges
    const path = Array.from({ length: rows + 1 }, (_, r) => point(side, 1, r / rows, -0.07));
    kit.tiles.sweep(path, rect(0.24, 0.2), { color: times(RIDGE, hem), jitter: 0.08, uv: (round, along) => [0.1 + round * 0.1, along * 0.3], caps: false });
  }
}
const SOFFIT = [0.6, 0.54, 0.49]; // the underside of the eaves stays dry, so its boards keep their colour

/**
 * Two straight slopes and a ridge along u. L: half length. O: half depth at the eave. wall: half length between the gable walls.
 * tsuma: the skin of the gable wall. It gets a tie beam, a king post, bargeboards and a pendant (gegyo) at the peak.
 */
function gableRoof(kit, M, { L, O, y0, y1, wall, curve = 0.22, lift = 0.14, rows = 3, columns = 6, thick = 0.15, fine = true, tsuma = SKIN.lime, age = ROOFS[0] }) {
  const { tiles, timber } = kit;
  const point = (t, s, k, drop = 0) => spot(M, s * L, y0 + (y1 - y0) * bend(k, curve) + lift * Math.abs(s) ** 3 * (1 - k) ** 2 - drop, t * O * (1 - k));
  const across = (c) => (c / columns) * 2 - 1;
  const run = Math.hypot(O, y1 - y0);
  for (const t of [-1, 1]) {
    sheet(tiles, rows, columns, (r, c) => point(t, across(c), r / rows), (r, c) => [across(c) * L / TILE_U, (r / rows) * run / TILE_V], tiles.tone(times(TILE, age), 0.08), UP);
    sheet(tiles, 1, columns, (r, c) => point(t, across(c), 0, r * thick), (r, c) => [across(c) * L / TILE_U, r * 0.1], EDGE, facing(M, 0, 0, t));
    sheet(timber, 1, columns, (r, c) => point(t, across(c), r, thick), (r, c) => [across(c) * L, r * run], SOFFIT, DOWN);
    for (const s of [-1, 1]) { // capped verge over a bargeboard
      const path = (drop, u = s * 0.985) => Array.from({ length: rows + 1 }, (_, r) => point(t, u, r / rows, drop));
      tiles.sweep(path(-0.05), rect(0.26, 0.14), { color: EDGE, jitter: 0.06, uv: (round, along) => [0.1 + round * 0.1, along * 0.3], caps: fine });
      timber.sweep(path(thick + 0.09), rect(0.07, 0.25), { color: HAFU, caps: false });
    }
  }
  const mesher = kit[tsuma.m];
  const height = (k) => y0 + (y1 - y0) * bend(k, curve) - thick * 0.8;
  for (const s of [-1, 1]) {
    // Gable wall. It darkens a little toward the peak, where the roof keeps the rain off and the sky out.
    const tint = mesher.tone(tsuma.color, 0.06);
    sheet(mesher, rows, 2, (r, c) => spot(M, s * wall, height(r / rows), (c - 1) * O * (1 - r / rows)), (r, c) => {
      const [a, y] = [(c - 1) * O * (1 - r / rows), height(r / rows)];
      return tsuma.m === 'plaster' ? [50 + a, 2 + y - y0] : [a / 1.04, y / 1.6];
    }, (r) => times(tint, lerp(1, 0.8, r / rows)), facing(M, s, 0, 0));
    const G = turned(M, (s * Math.PI) / 2);
    const at = 0.2;
    const half = O * (1 - at);
    batten(timber, G, 0, height(at) - 0.02, wall + 0.05, half * 1.86, 0.2, 0.14, HAFU);
    batten(timber, G, 0, (height(at) + height(1)) / 2, wall + 0.04, 0.16, height(1) - height(at) - 0.1, 0.12, HAFU);
    if (fine) {
      const second = 0.56;
      batten(timber, G, 0, height(second), wall + 0.06, O * (1 - second) * 1.84, 0.14, 0.14, HAFU);
      for (const q of [-1, 1]) batten(timber, G, q * half * 0.46, (height(at) + height(second)) / 2, wall + 0.03, 0.11, height(second) - height(at), 0.1, HAFU);
    }
    // Pendant board at the peak, between the two bargeboards.
    const drop = [[0, 0.06], [0.2, -0.12], [0.13, -0.36], [0, -0.52], [-0.13, -0.36], [-0.2, -0.12]].map(([a, y]) => spot(G, a, height(1) - 0.1 + y, L + 0.03));
    timber.face(drop, facing(G, 0, 0, 1), drop.map((_, k) => [0.05 + (k % 3) * 0.05, 0.2 + k * 0.03]), times(HAFU, 1.35));
  }
  // Ridge: dark tile courses, a pale mortar band and end tiles.
  box(tiles, M, 0, y1 + 0.08, 0, L * 2 - 0.1, 0.34, 0.34, times(TILE, age));
  box(tiles, M, 0, y1 + 0.32, 0, L * 2 + 0.16, 0.17, 0.24, RIDGE);
  for (const s of [-1, 1]) box(tiles, M, s * (L + 0.02), y1 + 0.24, 0, 0.16, 0.66, 0.52, EDGE);
}
const HAFU = [0.62, 0.55, 0.5]; // carpentry of the gable: paler than the wall behind it, so the frame reads from the bridge

/** front: true turns the gable to the street. */
function roof(kit, M, { kind, w, d, y, over = 0.8, fine, tsuma, age, front = false, pitch = 0.62 }) {
  if (front) return roof(kit, turned(M, Math.PI / 2), { kind, w: d, d: w, y, over, fine, tsuma, age, pitch });
  const [L, O] = [w / 2 + over * 0.85, d / 2 + over];
  if (kind !== 'irimoya') {
    const y1 = y + O * pitch;
    gableRoof(kit, M, { L, O, y0: y, y1, wall: w / 2, fine, tsuma, age });
    return y1 + 0.4;
  }
  const inset = O * 0.42;
  const y1 = y + inset * 0.55;
  const y2 = y1 + (O - inset) * 0.86;
  skirt(kit, M, { A: L, B: O, a: L - inset, b: O - inset, y0: y, y1, lift: 0.24, curve: 0.25, rows: 2, age });
  gableRoof(kit, M, { L: L - inset + 0.25, O: O - inset + 0.04, y0: y1 - 0.02, y1: y2, wall: L - inset - 0.12, rows: 2, lift: 0, columns: 4, fine: false, tsuma, age });
  return y2 + 0.4;
}

/** Laid stones on a sloping face from a to b (world points at the top edge), down to `low`. Each stone is one quad with its own tone and set. */
function stoneFace(kit, a, b, low, out, { size = 0.85, batter = 0.12 } = {}) {
  const { stone } = kit;
  const length = Math.hypot(b.x - a.x, b.z - a.z);
  const height = Math.max(a.y, b.y) - low;
  const courses = Math.max(1, Math.round(height / (size * 0.62)));
  const set = (t, v, push) => V(lerp(a.x, b.x, t), lerp(lerp(a.y, b.y, t), low, v), lerp(a.z, b.z, t)).addScaledVector(out, v * height * batter + push);
  const n = out.clone().setY(batter).normalize();
  stone.face([set(0, 0, -0.05), set(1, 0, -0.05), set(1, 1, -0.05), set(0, 1, -0.05)], n, [[0, 0], [length, 0], [length, height], [0, height]], ROCK.map((c) => c * 0.22));
  for (let r = 0; r < courses; r++) {
    for (let x = -stone.next() * size * 0.6; x < length;) {
      const w = size * (0.7 + stone.next() * 0.8);
      const [t0, t1] = [Math.max(0, x + 0.025) / length, Math.min(length, x + w - 0.025) / length];
      x += w;
      if ((t1 - t0) * length < 0.12) continue;
      const [v0, v1] = [(r + 0.04) / courses, (r + 0.96) / courses];
      const push = stone.next() * 0.06;
      const [su, sv] = [stone.next(), stone.next()];
      const uv = (t, v) => [su + (t * length) / 1.2, sv + (v * height) / 1.2];
      stone.face([set(t0, v0, push), set(t1, v0, push), set(t1, v1, push), set(t0, v1, push)], n, [uv(t0, v0), uv(t1, v0), uv(t1, v1), uv(t0, v1)], stone.tone(ROCK, 0.34));
    }
  }
}

/** Terrace: a level stone top, faced on the sides that show. low: the lowest ground round it. */
function terrace(kit, M, halfU, halfO, low, { sides = [0, 1, 3], size } = {}) {
  const corner = (u, o) => spot(M, u * halfU, 0, o * halfO);
  const ring = [[-1, 1], [1, 1], [1, -1], [-1, -1]].map(([u, o]) => corner(u, o));
  kit.stone.face(ring, UP, [[0, 0], [halfU * 2, 0], [halfU * 2, halfO * 2], [0, halfO * 2]].map((q) => q.map((c) => c / 1.2)), ROCK);
  const outs = [[0, 0, 1], [1, 0, 0], [0, 0, -1], [-1, 0, 0]];
  for (const side of sides) stoneFace(kit, ring[side], ring[(side + 1) % 4], low, facing(M, ...outs[side]), { size });
}

/** A lamp for the bake, and the soft light round it. */
function lamp(kit, p, light, { halo = 0.55, glow = 0.42 } = {}) {
  kit.lamps.push({ p, light });
  if (halo) kit.halos.dot(p, halo, [light[0] * glow, light[1] * glow, light[2]]);
}

function hangLantern(kit, p, light, tall = 0.52, fine = true) {
  kit.lit.lantern(p, tall, light, 0.18, fine);
  lamp(kit, V(p.x, p.y - 0.18 - tall / 2, p.z), light);
}

/* ================================================================== */
/* Walls and openings                                                 */
/* ================================================================== */

/** The light of one window bay: as given where a family is up, and almost nothing where the house sleeps. */
const bayLight = (kit, light) => (kit.rooms() < ASLEEP ? [0.006, 0.03, light[2]] : light);

/** The four sides of a w x d building: [frame that faces out, width, distance of the wall]. 0 front, 1 right, 2 back, 3 left. */
const sidesOf = (M, w, d) => [[M, w, d / 2], [turned(M, Math.PI / 2), d, w / 2], [turned(M, Math.PI), w, d / 2], [turned(M, -Math.PI / 2), d, w / 2]];

/** A piece of wall from u0 to u1 and y0 to y1. foot and top: the heights of the whole wall, for its damp foot and the shade under its eave. */
function panel(kit, S, skin, u0, u1, y0, y1, o, foot = y0, top = y1) {
  if (u1 - u0 < 0.02 || y1 - y0 < 0.02) return;
  const mesher = kit[skin.m];
  const plaster = skin.m === 'plaster';
  const columns = Math.max(1, Math.round((u1 - u0) / 1.5));
  const rows = Math.max(1, Math.round((y1 - y0) / 1.5));
  const slide = mesher.next();
  const tint = mesher.tone(skin.color, plaster ? 0.06 : 0.1);
  const [shade, drop] = plaster ? [0.68, 1.1] : [0.84, 0.8]; // a pale wall shows the shade of its eave most
  const n = facing(S, 0, 0, 1);
  mesher.grid(rows, columns, (r, c) => {
    const [u, y] = [lerp(u0, u1, c / columns), lerp(y0, y1, r / rows)];
    const wear = lerp(0.66, 1, smoothstep(y - foot, 0, 0.9)) * lerp(shade, 1, smoothstep(top - y, 0, drop));
    return [spot(S, u, y, o), n, plaster ? skin.kind * 100 + 50 + u : u / 1.04, plaster ? y - foot : slide + y / 1.6, times(tint, wear)];
  });
}

/**
 * A wall with real holes in it. holes: [{ u, w, lo, hi, deep, kind, light, warmth, slats, noren }], heights from the floor.
 * Behind each hole stand two cheeks, a lintel, a sill and, at the back, the lit room.
 */
function wall(kit, S, width, o, y0, y1, skin, holes = []) {
  const sorted = [...holes].sort((a, b) => a.u - b.u);
  let from = -width / 2;
  for (const hole of sorted) {
    const [a, b] = [hole.u - hole.w / 2, hole.u + hole.w / 2];
    panel(kit, S, skin, from, a, y0, y1, o);
    panel(kit, S, skin, a, b, y0, hole.lo, o, y0, y1);
    panel(kit, S, skin, a, b, hole.hi, y1, o, y0, y1);
    opening(kit, S, o, hole);
    from = b;
  }
  panel(kit, S, skin, from, width / 2, y0, y1, o);
  // Half of the walls of a house face away from the bridge.
  kit.facade.wall += (width * (y1 - y0)) / 2;
  kit.facade.bays += width / 1.8 / 2;
}

function opening(kit, S, o, { u, w, lo, hi, deep = 0.14, kind = KOSHI, light = [0, 0, 1], warmth = 0.4, slats = 0, noren = null, frame = POST, lamp: throwing = 1 }) {
  const { timber, lit } = kit;
  const [a, b, y, h] = [u - w / 2, u + w / 2, (lo + hi) / 2, hi - lo];
  const inside = [0.7, 0.58, 0.47]; // bare interior wood, never wet
  const quad = (points, n, long) => timber.face(points.map((q) => spot(S, ...q)), facing(S, ...n), [[0.02, 0], [0.02 + Math.min(deep, 1) * 0.2, 0], [0.02 + Math.min(deep, 1) * 0.2, long / 1.6], [0.02, long / 1.6]], inside);
  quad([[a, lo, o - deep], [a, lo, o], [a, hi, o], [a, hi, o - deep]], [1, 0, 0], h);
  quad([[b, lo, o - deep], [b, lo, o], [b, hi, o], [b, hi, o - deep]], [-1, 0, 0], h);
  quad([[a, hi, o - deep], [a, hi, o], [b, hi, o], [b, hi, o - deep]], [0, -1, 0], w);
  quad([[a, lo, o - deep], [a, lo, o], [b, lo, o], [b, lo, o - deep]], [0, 1, 0], w);
  lit.pane(S, u, y, o - deep, w, h, light, { kind, warmth });
  for (const s of [-1, 1]) batten(timber, S, u + s * (w / 2 + 0.05), y, o + 0.04, 0.12, h + 0.2, 0.1, frame);
  batten(timber, S, u, hi + 0.06, o + 0.05, w + 0.34, 0.13, 0.13, frame);
  if (lo > 0.2) batten(timber, S, u, lo - 0.05, o + 0.06, w + 0.3, 0.1, 0.15, frame);
  for (let q = 1; q < slats; q++) batten(timber, S, a + (q / slats) * w, y, o + 0.02, 0.055, h, 0.05, frame);
  if (noren) {
    const cloths = Math.max(2, Math.round(w / 0.45));
    for (let q = 0; q < cloths; q++) batten(timber, S, a + ((q + 0.5) / cloths) * w, hi - 0.3, o - 0.03, w / cloths - 0.035, 0.6 + timber.next() * 0.05, 0.02, noren);
  }
  const power = Math.max(light[0], light[1]);
  if (power > 0.12 && throwing) {
    const warm = [light[0] * 0.5 * throwing, light[1] * 0.4 * throwing, light[2]];
    if (deep > 0.4) kit.lamps.push({ p: spot(S, u, lo + h * 0.72, o - deep * 0.45), light: warm }); // the lamp of the entry: it lights the cheeks and the step
    kit.lamps.push({ p: spot(S, u, y - 0.1, o + 0.7), light: times(warm, [0.55, 0.55, 1]) });
  }
  if (light[0] > 0.12) { kit.facade.lit += w / 1.8; kit.facade.glow += w * h; }
}

/** Closed storm shutters (amado): tall board leaves that stand a little proud, with two rails. */
function shutters(kit, S, u, y0, y1, o, width, color = SKIN.silver.color) {
  const leaves = Math.max(1, Math.round(width / 0.85));
  for (let k = 0; k < leaves; k++) {
    const [a, b] = [k, k + 1].map((q) => u - width / 2 + (q / leaves) * width);
    const out = o + 0.05 + (k % 2) * 0.03;
    panel(kit, S, { m: 'timber', color: kit.timber.tone(times(color, 0.8), 0.16) }, a + 0.015, b - 0.015, y0, y1, out, y0 - 0.6, y1 + 0.4);
    batten(kit.timber, S, b - 0.03, (y0 + y1) / 2, out + 0.01, 0.06, y1 - y0, 0.05, POST);
  }
  for (const y of [y0, lerp(y0, y1, 0.48), y1]) batten(kit.timber, S, u, y, o + 0.08, width + 0.08, 0.08, 0.09, POST);
}

/** Bent-bamboo skirt at the foot of a street front (inuyarai). */
function bambooSkirt(kit, S, u, o, width) {
  const tint = kit.timber.tone([0.95, 0.86, 0.62], 0.08);
  sheet(kit.timber, 2, Math.max(2, Math.round(width)), (r, c) => spot(S, u - width / 2 + (c / Math.max(2, Math.round(width))) * width, [0, 0.5, 0.82][r], o + [0.42, 0.3, 0.05][r]),
    (r, c) => [c * 1.9, r * 0.3], (r) => times(tint, [0.5, 0.8, 1][r]), facing(S, 0, 0.3, 1));
}

/** Corner posts, and the sill and head beams of the sides that show. */
function frameOf(kit, M, w, d, y0, y1, color = POST, size = 0.2) {
  for (const u of [-1, 1]) for (const o of [-1, 1]) {
    box(kit.timber, M, u * w / 2, (y0 + y1) / 2, o * d / 2, size, y1 - y0, size, color);
  }
}

/** Rafter tails under an eave, from the wall plate to the edge. */
function rafters(kit, S, width, y, from, to, gap = 0.5) {
  const n = Math.round(width / gap);
  for (let k = 0; k <= n; k++) {
    const u = lerp(-width / 2, width / 2, k / n);
    rafter(kit.timber, spot(S, u, y + 0.3, from), spot(S, u, y - 0.03, to), 0.075, 0.1, times(SOFFIT, 0.95));
  }
}

/* ================================================================== */
/* Buildings                                                          */
/* ================================================================== */

/*
 * Each builder takes (kit, place) and returns its frame M: u along the front, y up from the floor, o out from the front.
 * place: { x, y, z, yaw, w, d, tier, order, fine, eyeSide }. fine adds the close detail of the riverside row.
 * eyeSide: the side wall (1 right, -1 left) that the bridge sees.
 */
const age = (kit) => ROOFS[Math.floor(kit.rooms() * ROOFS.length)];
const wakeOf = (place) => (extra) => wakeAt(place.tier, place.order + extra * 0.12);

/** Machiya. The house front is asymmetric: a deep door at one side, one slatted bay, and shutters for the rest. */
function machiya(kit, place) {
  const { w, d, fine } = place;
  const M = frameAt(place.x, place.y, place.z, place.yaw);
  const wake = wakeOf(place);
  const [h, rise, jut] = [2.6, 1.95, 0.32];
  const [skin, upper] = [SKIN[place.skin ?? 'charred'], SKIN[place.upper ?? 'lime']];
  const door = place.door ?? 1;
  const at = door * (w / 2 - 1.05);
  const bay = { u: -door * (w * 0.17), w: Math.min(1.7, w * 0.27) };
  const mood = kit.rooms();
  const sides = sidesOf(M, w, d);
  sides.forEach(([S, width, o], k) => {
    const holes = k ? [] : [
      { u: at, w: 1.15, lo: 0.05, hi: 1.95, deep: 0.8, kind: ROOM, light: [0.62, 0.26, wake(0)], warmth: 0.55, noren: mood < 0.6 ? INDIGO : PERSIMMON },
      { u: bay.u, w: bay.w, lo: 0.25, hi: 1.95, deep: 0.14, kind: mood < 0.45 ? SHOJI : KOSHI, light: bayLight(kit, [0.5 + mood * 0.16, 0.16, wake(0.5)]), warmth: 0.2 + mood * 0.5, slats: fine && mood >= 0.45 ? 9 : 0 },
    ];
    wall(kit, S, width, o, 0, h, skin, holes);
  });
  frameOf(kit, M, w, d, 0, h);
  const rest = -door * (w / 2 - 0.55);
  if (Math.abs(rest - bay.u) > bay.w / 2 + 0.4) shutters(kit, M, rest, 0.35, 1.95, d / 2, 0.8, skin === SKIN.silver ? SKIN.brown.color : SKIN.silver.color);
  if (fine || place.tier === 0) bambooSkirt(kit, M, bay.u, d / 2, bay.w + 0.5);

  // Upper floor: it juts out over the street on beam ends.
  const N = M.clone().multiply(new THREE.Matrix4().makeTranslation(0, 0, jut / 2));
  const D = d + jut;
  const top = h + rise;
  sidesOf(N, w, D).forEach(([S, width, o], k) => {
    const holes = k ? [] : [{ u: door * w * 0.2, w: 1.1, lo: h + 0.85, hi: h + 1.5, deep: 0.1, kind: SHOJI, light: bayLight(kit, [0.3, 0.2, wake(0.8)]), warmth: 0.15 }];
    wall(kit, S, width, o, h, top + 0.1, upper, holes);
    if (k === 2) return;
    batten(kit.timber, S, 0, h + 0.62, o + 0.03, width, 0.12, 0.1, POST); // the frame shows in the plaster
    if (upper.m === 'plaster') for (const q of [-0.5, 0, 0.5]) if (Math.abs(q) > 0.1 || k) batten(kit.timber, S, q * width, h + rise / 2, o + 0.03, 0.14, rise, 0.1, POST);
  });
  // Slatted plaster vent (mushiko-mado) beside the small window.
  const vent = { u: -door * w * 0.2, w: w * 0.3 };
  panel(kit, N, SKIN.vent, vent.u - vent.w / 2, vent.u + vent.w / 2, h + 0.86, h + 1.44, D / 2 + 0.05);
  for (const s of [-1, 1]) batten(kit.timber, N, vent.u, h + 1.15 + s * 0.32, D / 2 + 0.04, vent.w + 0.1, 0.07, 0.1, POST);
  if (fine) for (let k = 0; k <= 6; k++) box(kit.timber, M, lerp(-w / 2 + 0.2, w / 2 - 0.2, k / 6), h + 0.02, d / 2 + jut / 2, 0.13, 0.16, jut + 0.12, POST);

  // Stepped lower eave (hisashi), and the main roof.
  const own = age(kit);
  skirt(kit, M, { A: w / 2 + 0.5, B: d / 2 + 1.15, a: w / 2, b: d / 2 + jut * 0.6, y0: h - 0.2, y1: h + 0.42, lift: 0.06, rows: 1, columns: 4, sides: [0], age: own });
  if (fine) rafters(kit, M, w + 0.6, h - 0.3, d / 2, d / 2 + 1.05);
  roof(kit, N, { kind: place.roof ?? 'kirizuma', w, d: D, y: top + 0.05, over: 0.72, fine, tsuma: upper === SKIN.charred ? SKIN.brown : SKIN.lime, age: own });
  if (fine) rafters(kit, N, w + 0.8, top + 0.02, D / 2, D / 2 + 0.66);

  hangLantern(kit, spot(M, at + door * 0.05, h - 0.3, d / 2 + 0.75), [0.62, 0.5, wake(0)], fine ? 0.5 : 0.56, fine);
  if (fine) hangLantern(kit, spot(M, bay.u, h - 0.3, d / 2 + 0.8), [0.03, 0.85, wake(0.6)], 0.44);
  return M;
}

/** Kura. Thick white walls, a slate-tile foot, the gable to the street and almost no window. */
function kura(kit, place) {
  const { w, d, fine, eyeSide } = place;
  const M = frameAt(place.x, place.y, place.z, place.yaw);
  const wake = wakeOf(place);
  const h = place.h ?? 4.1;
  const foot = 1.35;
  const { timber, plaster, tiles } = kit;
  const seen = eyeSide > 0 ? 1 : 3;
  const awake = kit.rooms() >= ASLEEP - 0.1;
  sidesOf(M, w, d).forEach(([S, width, o], k) => {
    const front = k === 0;
    if (front) { // the slate foot runs up to the door
      wall(kit, S, width, o + 0.05, 0, foot, SKIN.namako, []);
      panel(kit, S, { m: 'timber', color: [0.42, 0.37, 0.34] }, -0.6, 0.6, 0.05, 2.0, o + 0.1); // iron-strapped door leaves
      for (const y of [0.5, 1.1, 1.7]) batten(timber, S, 0, y, o + 0.11, 1.2, 0.07, 0.05, [0.2, 0.19, 0.2]);
      batten(timber, S, 0, 1.02, o + 0.12, 0.05, 1.95, 0.05, [0.2, 0.19, 0.2]);
      for (const s of [-1, 1]) batten(plaster, S, s * 0.72, 1.05, o + 0.1, 0.24, 2.1, 0.24, times(SKIN.lime.color, 0.9));
      batten(plaster, S, 0, 2.12, o + 0.1, 1.7, 0.24, 0.24, times(SKIN.lime.color, 0.95));
    } else panel(kit, S, SKIN.namako, -width / 2, width / 2, 0, foot, o + 0.05);
    // One small barred opening high in the front, and one in the side that the bridge sees. Thick shutters stand open beside it.
    const high = { u: 0, w: 0.62, lo: h - 1.0, hi: h - 0.28, deep: 0.3, kind: KOSHI, light: awake ? [0.3, 0.12, wake(0.2)] : [0.006, 0.03, wake(0.9)], warmth: 0.1, slats: fine ? 4 : 0, frame: [0.4, 0.4, 0.41], lamp: 0.4 };
    const holes = front ? [high] : k === seen && !awake ? [{ ...high, u: -width * 0.2, light: bayLight(kit, [0.24, 0.12, wake(0.5)]) }] : [];
    wall(kit, S, width, o, foot, h, SKIN.lime, holes);
    for (const hole of holes) for (const s of [-1, 1]) box(plaster, S, hole.u + s * 0.56, (hole.lo + hole.hi) / 2, o + 0.09, 0.4, 0.86, 0.15, times(SKIN.lime.color, 0.86));
    if (k === 2) return;
    batten(tiles, S, 0, foot + 0.05, o + 0.1, width + 0.2, 0.1, 0.2, EDGE); // drip course over the slate
    batten(plaster, S, 0, h - 0.1, o + 0.07, width + 0.14, 0.26, 0.14, times(SKIN.lime.color, 0.94)); // stepped band under the eave
  });
  const own = age(kit);
  roof(kit, M, { kind: 'kirizuma', w, d, y: h, over: 0.52, fine, front: true, tsuma: SKIN.lime, age: own, pitch: 0.7 });
  // Little tiled hood over the door.
  const hood = M.clone().multiply(new THREE.Matrix4().makeTranslation(0, 0, d / 2));
  skirt(kit, hood, { A: 1.15, B: 0.95, a: 1.0, b: 0.04, y0: 2.3, y1: 2.72, lift: 0.03, rows: 1, columns: 2, sides: [0], age: own });
  for (const s of [-1, 1]) timber.beam(spot(M, s * 0.92, 1.95, d / 2 + 0.05), spot(M, s * 0.92, 2.3, d / 2 + 0.75), 0.09, 0.1, { color: POST, chamfer: 0 });
  if (place.lantern !== false) hangLantern(kit, spot(M, 0.78, 2.28, d / 2 + 0.72), [awake ? 0.42 : 0.03, 0.62, wake(0.1)], fine ? 0.42 : 0.5, fine);
  return M;
}

/** Teahouse. One storey under very deep eaves. One alcove is open and lit, and the rest is dark board and closed shutters. */
function teahouse(kit, place) {
  const { w, d, fine } = place;
  const M = frameAt(place.x, place.y, place.z, place.yaw);
  const wake = wakeOf(place);
  const h = place.small ? 2.25 : 2.5;
  const skin = SKIN[place.skin ?? 'charred'];
  const own = age(kit);
  const side = Math.sign(place.alcove);
  const u = place.alcove * w;
  const slit = { u: -side * w * 0.27, w: 0.8 };
  sidesOf(M, w, d).forEach(([S, width, o], k) => {
    const holes = k === 0 ? [
      { u, w: 1.55, lo: 0.05, hi: 1.98, deep: 1.05, kind: ROOM, light: [0.7, 0.24, wake(0)], warmth: 0.75, noren: INDIGO },
      { u: slit.u, w: slit.w, lo: 0.95, hi: 1.7, deep: 0.12, kind: KOSHI, light: bayLight(kit, [0.5, 0.16, wake(0.4)]), warmth: 0.25, slats: fine ? 5 : 0 },
    ] : k === (place.eyeSide > 0 ? 1 : 3) ? [{ u: -width * 0.12, w: 0.7, lo: 1.0, hi: 1.7, deep: 0.12, kind: SHOJI, light: bayLight(kit, [0.3, 0.16, wake(0.7)]), warmth: 0.05 }] : [];
    wall(kit, S, width, o, 0, h + 0.1, skin, holes);
    if (k !== 2) batten(kit.timber, S, 0, 2.12, o + 0.04, width, 0.12, 0.12, POST);
  });
  frameOf(kit, M, w, d, 0, h);
  // Shutters close the bays between the alcove, the slit and the corners.
  const outer = side * (w / 2 - 0.12);
  const inner = u + side * 1.0;
  if (Math.abs(outer - inner) > 0.8) shutters(kit, M, (outer + inner) / 2, 0.3, 1.95, d / 2, Math.abs(outer - inner) - 0.1, SKIN.brown.color);
  batten(kit.timber, M, (u + slit.u) / 2, h / 2, d / 2 + 0.04, 0.16, h, 0.12, POST);

  const over = place.small ? 1.0 : 1.3;
  roof(kit, M, { kind: place.roof, w, d, y: h + 0.02, over, fine, tsuma: place.roof === 'irimoya' ? SKIN.brown : SKIN.ochre, age: own });
  if (fine) rafters(kit, M, w + 1, h, d / 2 - 0.05, d / 2 + over - 0.1, 0.46);
  const eave = d / 2 + over - 0.35;
  hangLantern(kit, spot(M, u - side * 1.05, h - 0.1, eave), [0.72, 0.45, wake(0)], fine ? 0.52 : 0.58, fine);
  hangLantern(kit, spot(M, u + side * 1.05, h - 0.1, eave), [fine ? 0.5 : 0.04, 0.6, wake(0.4)], fine ? 0.46 : 0.54, fine);
  if (fine) hangLantern(kit, spot(M, slit.u, h - 0.1, eave), [0.03, 0.8, wake(0.8)], 0.44);
  return M;
}

/** Funaya: the boat comes in under the house, and the family lives over it. The gable looks at the water. */
function funaya(kit, place) {
  const { w, d, fine } = place;
  const M = frameAt(place.x, place.y, place.z, place.yaw);
  const wake = wakeOf(place);
  const [h, top] = [2.5, 4.35];
  sidesOf(M, w, d).forEach(([S, width, o], k) => {
    const slip = { u: 0.2, w: w - 1.7, lo: 0, hi: 2.05, deep: 2.4, kind: ROOM, light: [0.1, 0.14, wake(0.2)], warmth: 0, lamp: 0.5 };
    wall(kit, S, width, o, 0, h, SKIN.charred, k ? [] : [slip]);
    const window = { u: -w * 0.16, w: 1.25, lo: h + 0.6, hi: h + 1.35, deep: 0.12, kind: SHOJI, light: [0.42, 0.24, wake(0.3)], warmth: 0.35, slats: 0 };
    wall(kit, S, width, o, h, top, SKIN.brown, k ? [] : [window]);
    if (k !== 2) batten(kit.timber, S, 0, h, o + 0.05, width + 0.1, 0.18, 0.14, POST);
  });
  shutters(kit, M, w * 0.24, h + 0.6, h + 1.35, d / 2, 0.95);
  frameOf(kit, M, w, d, 0, top);
  // Balcony rail with nets and washing poles.
  box(kit.timber, M, 0, h + 0.08, d / 2 + 0.4, w, 0.09, 0.75, DECK);
  for (const y of [0.42, 0.74]) batten(kit.timber, M, 0, h + y, d / 2 + 0.75, w, 0.07, 0.07, POST);
  for (let k = 0; k <= 4; k++) batten(kit.timber, M, lerp(-w / 2 + 0.05, w / 2 - 0.05, k / 4), h + 0.4, d / 2 + 0.75, 0.07, 0.75, 0.07, POST);
  roof(kit, M, { kind: 'kirizuma', w, d, y: top - 0.02, over: 0.7, fine, front: true, tsuma: SKIN.brown, age: age(kit), pitch: 0.6 });
  // Stone slip that runs down into the water, and its boat.
  const slope = [[-1.5, 0.05, d / 2 - 2.3], [1.9, 0.05, d / 2 - 2.3], [1.9, WATER_Y - place.y - 0.25, d / 2 + 2.2], [-1.5, WATER_Y - place.y - 0.25, d / 2 + 2.2]];
  kit.stone.face(slope.map((q) => spot(M, ...q)), facing(M, 0, 1, 0.3), [[0, 0], [2.8, 0], [2.8, 3.8], [0, 3.8]], times(PAVING, 0.7));
  mooredBoat(kit, M.clone().multiply(new THREE.Matrix4().makeTranslation(0.3, WATER_Y - place.y, d / 2 + 2.6)), [0.4, 0.4, wake(0.5)]);
  hangLantern(kit, spot(M, -w / 2 + 0.55, h - 0.15, d / 2 + 0.5), [0.6, 0.5, wake(0)], 0.48, fine);
  return M;
}

/** Bell tower (shoro): four leaning posts on a stone block, open to the wood behind, with one lantern beside the bell. */
function shoro(kit, place) {
  const M = frameAt(place.x, place.y, place.z, place.yaw);
  const { timber, stone, tiles } = kit;
  const wake = wakeOf(place);
  box(stone, M, 0, 0.35, 0, 4.4, 0.8, 4.4, ROCK, { stone: true });
  box(stone, M, 0, 0.9, 0, 3.8, 0.4, 3.8, PAVING, { stone: true });
  const [y0, y1] = [1.1, 4.3];
  const [wide, near] = [1.42, 1.12];
  for (const s of [-1, 1]) for (const t of [-1, 1]) {
    timber.beam(spot(M, s * wide, y0, t * wide), spot(M, s * near, y1, t * near), 0.27, 0.27, { color: HAFU, chamfer: 0 });
    box(stone, M, s * wide, y0 + 0.06, t * wide, 0.46, 0.2, 0.46, ROCK, { stone: true });
  }
  for (const [y, half, size] of [[1.75, 1.6, 0.16], [3.45, 1.5, 0.2], [4.25, 1.62, 0.24]]) for (const s of [-1, 1]) {
    const reach = lerp(wide, near, (y - y0) / (y1 - y0));
    box(timber, M, 0, y, s * reach, half * 2, size, size * 0.75, HAFU);
    box(timber, M, s * reach, y, 0, size * 0.75, size, half * 2, HAFU);
  }
  box(timber, M, 0, 4.1, 0, 2.7, 0.26, 0.24, HAFU);
  // The bell, green bronze with one raised band, and its striking log on two ropes.
  tiles.lathe([[0, 1.32], [0.16, 1.3], [0.36, 1.2], [0.43, 0.95], [0.45, 0.42], [0.49, 0.4], [0.49, 0.3], [0.46, 0.28], [0.52, 0], [0.42, 0]], 12, { matrix: M.clone().multiply(new THREE.Matrix4().makeTranslation(0, 2.3, 0)), color: times(BRONZE, 0.62), uv: (u, arc) => [0.1 + u * 0.15, 0.1 + arc * 0.05] });
  box(tiles, M, 0, 3.8, 0, 0.12, 0.5, 0.12, times(BRONZE, 0.5));
  box(timber, M, 1.35, 2.62, 0, 1.5, 0.17, 0.17, DECK);
  for (const q of [0.9, 1.8]) box(timber, M, q, 3.4, 0, 0.03, 1.5, 0.03, POST);
  roof(kit, M, { kind: 'irimoya', w: 3.0, d: 3.0, y: 4.45, over: 1.05, fine: false, tsuma: SKIN.brown, age: ROOFS[0] });
  hangLantern(kit, spot(M, -0.72, 3.95, 0.95), [1.0, 0.3, wake(0)], 0.74);
  kit.halos.dot(spot(M, -0.4, 3.1, 0.6), 3.4, [0.05, 0.04, wake(0)]);
  return M;
}

/** Hillside shrine hall: raised floor, open porch, iron-red posts, and light only through the middle doors. */
function hall(kit, place) {
  const { w, d } = place;
  const M = frameAt(place.x, place.y, place.z, place.yaw);
  const { timber, stone } = kit;
  const wake = wakeOf(place);
  const [floor, h] = [0.9, 3.9];
  box(stone, M, 0, 0.12, 0, w + 1.6, 0.35, d + 1.6, ROCK, { stone: true });
  box(timber, M, 0, floor - 0.1, 0.5, w + 1.6, 0.16, d + 2.2, DECK);
  for (const o of [d / 2 + 1.35, -d / 2]) for (let k = 0; k <= 4; k++) box(timber, M, lerp(-w / 2 - 0.6, w / 2 + 0.6, k / 4), 0.5, o, 0.16, 0.9, 0.16, POST);
  for (let k = 0; k < 5; k++) box(stone, M, 0, 0.1 + k * 0.09, d / 2 + 3 - k * 0.32, 2.4, 0.2 + k * 0.18, 0.34, PAVING, { stone: true });
  sidesOf(M, w, d).forEach(([S, width, o], k) => {
    const holes = k ? [] : [
      { u: 0, w: 1.9, lo: floor + 0.05, hi: floor + 2.05, deep: 0.9, kind: ROOM, light: [0.6, 0.3, wake(0)], warmth: 0.6, frame: BENGARA },
      ...[-1, 1].map((s) => ({ u: s * w * 0.33, w: 1.2, lo: floor + 0.75, hi: floor + 1.8, deep: 0.1, kind: KOSHI, light: bayLight(kit, [0.24, 0.16, wake(0.5)]), warmth: 0.05, frame: BENGARA })),
    ];
    wall(kit, S, width, o, floor, h, SKIN.brown, holes);
    if (k === 2) return;
    for (let q = 0; q <= 3; q++) batten(timber, S, lerp(-width / 2, width / 2, q / 3), (floor + h) / 2, o + 0.05, 0.2, h - floor, 0.18, BENGARA);
    for (const y of [floor + 2.3, h - 0.1]) batten(timber, S, 0, y, o + 0.07, width + 0.3, 0.17, 0.18, BENGARA);
  });
  for (const u of [-1, 1]) box(timber, M, u * w * 0.42, (floor + h) / 2, d / 2 + 1.35, 0.2, h - floor, 0.2, BENGARA);
  roof(kit, M, { kind: 'irimoya', w, d: d + 1.4, y: h + 0.05, over: 1.35, fine: false, tsuma: SKIN.lime, age: ROOFS[0] });
  for (const s of [-1, 1]) hangLantern(kit, spot(M, s * 1.6, h - 0.35, d / 2 + 1.5), [0.6, 0.6, wake(0.2)], 0.6, false);
  return M;
}

const BUILD = { machiya, kura, teahouse, funaya, shoro, hall };

/** Lean-to of old boards against a wall or a slope: a roof held down by stones, firewood under it. */
function shed(kit, M, w = 2.4, d = 1.7) {
  const { timber, stone } = kit;
  const [low, high] = [1.7, 2.3];
  for (const u of [-1, 1]) box(timber, M, u * (w / 2 - 0.08), low / 2, d / 2 - 0.08, 0.13, low, 0.13, POST);
  panel(kit, turned(M, Math.PI), SKIN.brown, -w / 2, w / 2, 0, high, d / 2);
  panel(kit, turned(M, Math.PI), SKIN.brown, -w / 2, w / 2, 0, high, d / 2 - 0.05);
  for (const s of [-1, 1]) panel(kit, turned(M, s * Math.PI / 2), SKIN.silver, -d / 2, d / 2, 0, low, w / 2);
  const slope = [[-w / 2 - 0.25, low, d / 2 + 0.4], [w / 2 + 0.25, low, d / 2 + 0.4], [w / 2 + 0.25, high + 0.08, -d / 2 - 0.15], [-w / 2 - 0.25, high + 0.08, -d / 2 - 0.15]];
  const uv = [[0, 0], [w, 0], [w, 1.4], [0, 1.4]];
  timber.face(slope.map((q) => spot(M, ...q)), facing(M, 0, 1, 0.3), uv, times(SKIN.silver.color, 1.15));
  timber.face(slope.map(([u, y, o]) => spot(M, u, y - 0.07, o)), DOWN, uv, POST);
  batten(timber, M, 0, low - 0.02, d / 2 + 0.41, w + 0.5, 0.1, 0.04, SKIN.silver.color);
  for (let k = 0; k < 3; k++) box(stone, M, lerp(-w / 2 + 0.2, w / 2 - 0.2, k / 2), 1.95 + 0.08, d * 0.1, 0.3, 0.16, 0.24, ROCK, { stone: true });
  for (let r = 0; r < 3; r++) batten(timber, M, 0, 0.18 + r * 0.32, 0.1, w - 0.4, 0.28, 0.6, times([0.8, 0.62, 0.44], 0.8 + (r % 2) * 0.35));
}

/** Small gate on a lane: two posts, two beams with a slight rise at the tips. */
function torii(kit, M, h = 3.1) {
  const { timber } = kit;
  const half = h * 0.4;
  for (const s of [-1, 1]) timber.beam(spot(M, s * (half + 0.12), -0.5, 0), spot(M, s * half, h, 0), 0.24, 0.24, { color: BENGARA, chamfer: 0 });
  box(timber, M, 0, h * 0.78, 0, half * 2 + 0.9, 0.2, 0.13, BENGARA);
  const top = (k) => spot(M, lerp(-half - 0.75, half + 0.75, k / 4), h + 0.1 + 0.16 * Math.abs(k / 2 - 1) ** 2, 0);
  timber.sweep(Array.from({ length: 5 }, (_, k) => top(k)), rect(0.3, 0.24), { color: BENGARA });
  timber.sweep(Array.from({ length: 5 }, (_, k) => top(k).add(V(0, 0.17, 0))), rect(0.4, 0.1), { color: POST });
}

/** Deck on stilts in front of a riverside house (kawayuka), with a rail and lamps at the water. */
function waterDeck(kit, M, place, reach) {
  const { timber } = kit;
  const { w, d, tier, order } = place;
  const [from, to] = [d / 2, d / 2 + reach];
  const wide = w + 0.9;
  for (let k = 0, n = 5; k < n; k++) box(timber, M, 0, -0.06, lerp(from, to, (k + 0.5) / n), wide, 0.09, reach / n - 0.03, DECK, { jitter: 0.2 });
  for (const o of [from + 0.15, to - 0.2]) box(timber, M, 0, -0.22, o, wide, 0.24, 0.2, POST);
  const posts = 5;
  const foot = WATER_Y - 1.4 - place.y;
  for (let k = 0; k < posts; k++) {
    const u = lerp(-wide / 2 + 0.2, wide / 2 - 0.2, k / (posts - 1));
    box(timber, M, u, (foot - 0.1) / 2, to - 0.2, 0.2, -foot - 0.1, 0.2, POST);
    if (k % 2 === 0) box(timber, M, u, (foot - 0.1) / 2, lerp(from, to, 0.35), 0.18, -foot - 0.1, 0.18, POST);
    box(timber, M, u, 0.42, to - 0.1, 0.1, 0.9, 0.1, POST);
    if (k < posts - 1) { // cross ties under the deck
      const next = u + (wide - 0.4) / (posts - 1);
      timber.beam(spot(M, u, -0.35, to - 0.2), spot(M, next, Math.max(foot + 1.3, -1.6), to - 0.2), 0.07, 0.12, { color: POST, chamfer: 0 });
    }
  }
  for (const y of [0.45, 0.84]) {
    box(timber, M, 0, y, to - 0.1, wide, 0.08, 0.08, POST);
    for (const s of [-1, 1]) box(timber, M, s * (wide / 2 - 0.06), y, (from + to) / 2, 0.07, 0.08, reach, POST);
  }
  // One floor lamp at the edge, low over the water, so the river draws a long line of light from it.
  {
    const light = [0.5, 0.8, wakeAt(tier, order)];
    const p = spot(M, (place.alcove ?? 0.3 * (place.door ?? 1)) * w, 0.42, to - 0.35);
    kit.lit.lantern(p, 0.42, light, 0);
    lamp(kit, p, light, { halo: 0.7, glow: 0.5 });
  }
}

/* ---------- shore ---------- */

/** Timber pier from the bank over the water, with lamp posts and a moored boat. Returns the end of its deck. */
function pier(kit, from, to, { tier, order, boat = 0 }) {
  const { timber } = kit;
  const y = WATER_Y + 0.75;
  const length = Math.hypot(to.x - from.x, to.z - from.z);
  const M = frameAt(from.x, y, from.z, Math.atan2(to.x - from.x, to.z - from.z));
  for (let k = 0, n = Math.round(length / 0.8); k < n; k++) box(timber, M, 0, 0, ((k + 0.5) / n) * length, 1.7, 0.08, length / n - 0.04, DECK, { jitter: 0.2 });
  for (const s of [-1, 1]) {
    box(timber, M, s * 0.7, -0.14, length / 2, 0.14, 0.2, length, POST);
    for (let o = 0.4; o < length; o += 2.3) box(timber, M, s * 0.8, -0.65, o, 0.17, 1.9, 0.17, POST);
  }
  // Two tall posts with an arm over the water, and two low lamps. Half of them wait for the festival.
  [[1, length - 0.35, 0.8], [-1, length * 0.5, 0.04]].forEach(([s, o, standing], k) => {
    box(timber, M, s * 0.78, 0.95, o, 0.12, 2, 0.12, POST);
    box(timber, M, s * 1.05, 1.82, o, 0.75, 0.09, 0.09, POST);
    hangLantern(kit, spot(M, s * 1.3, 1.78, o), [standing, 1.2 - standing * 0.4, wakeAt(tier, order + k * 0.05)], 0.56);
  });
  for (const [s, o, standing] of [[-1, length - 0.3, 0.55], [1, length * 0.3, 0.04]]) {
    const light = [standing, 0.95, wakeAt(tier, order + 0.08)];
    const p = spot(M, s * 0.6, 0.46, o);
    kit.lit.lantern(p, 0.42, light, 0);
    lamp(kit, p, light, { halo: 0.7, glow: 0.5 });
  }
  if (boat) mooredBoat(kit, turned(M, 0).multiply(new THREE.Matrix4().makeTranslation(boat * 1.75, WATER_Y - y, length * 0.62)), [0.5, 0.8, wakeAt(tier, order + 0.1)]);
  return spot(M, 0, 0.05, length - 0.8);
}

/** Flat river boat, 4.6 m long, with a lantern at the bow. */
function mooredBoat(kit, M, light) {
  const hull = (t, s, y) => {
    const half = 0.56 * (1 - Math.abs(t * 2 - 1) ** 3.2 * 0.72);
    return spot(M, s * half * (0.78 + 0.22 * y), -0.1 + y * (0.42 + 0.26 * Math.abs(t * 2 - 1) ** 2.4), (t - 0.5) * 4.6);
  };
  for (const s of [-1, 1]) {
    for (const inside of [1, -1]) sheet(kit.timber, 1, 8, (r, c) => hull(c / 8, s * (inside > 0 ? 1 : 0.9), r), (r, c) => [r * 0.24, (c / 8) * 2.8], POST, facing(M, s * inside, 0, 0));
  }
  sheet(kit.timber, 2, 8, (r, c) => hull(c / 8, r - 1, 0.25), (r, c) => [r * 0.4, (c / 8) * 2.8], DECK, UP);
  box(kit.timber, M, 0, 0.75, 1.85, 0.06, 1.3, 0.06, POST);
  hangLantern(kit, spot(M, 0, 1.42, 2.0), light, 0.4);
}

/**
 * Stone launch quay. Its families stand ready with sky lanterns that light up when the festival reaches them.
 * near: the quay closest to the bridge, whose lanterns are smaller, softer and warmer so that they sit back into the riverside row.
 */
function launchPlace(kit, M, halfU, halfO, low, { tier, order, count = 9, stone = true, near = false }) {
  const tall = near ? 0.546 : 0.7;
  const power = near ? 0.85 : 1.25;
  if (stone) terrace(kit, M, halfU, halfO, low, { sides: [0, 1, 2, 3] });
  for (let k = 0; k < count; k++) {
    const p = spot(M, (kit.stone.next() - 0.5) * halfU * 1.7, 0.85 + kit.stone.next() * 0.6, (kit.stone.next() - 0.5) * halfO * 1.7);
    const light = [0, power, wakeAt(tier, order + (k / count) * 0.16)];
    p.y -= (0.7 - tall) / 2; // a smaller lantern keeps its middle at the same height
    kit.lit.lantern(p, tall, light, 0, false, near ? 1 : 0);
    if (k % 3 === 0) lamp(kit, p, light, { halo: tall * 1.57, glow: 0.4 });
  }
  kit.halos.dot(spot(M, 0, 1.5, 0), halfU * 1.7, [0, 0.13, wakeAt(tier, order)]);
}

/* ================================================================== */
/* What joins the houses                                              */
/* ================================================================== */

/** Tile-capped garden wall (tsuijibei) on a dry-stone foot: one level piece for each pair of points. open(x, z): true where a way needs a gap. */
function gardenWall(kit, points, { skin = SKIN.lime, h = 1.3, open = () => false } = {}) {
  const { stone, tiles, timber } = kit;
  for (let k = 1; k < points.length; k++) {
    const [a, b] = [points[k - 1], points[k]];
    const mid = a.clone().lerp(b, 0.5);
    if (open(mid.x, mid.z)) continue;
    const length = Math.hypot(b.x - a.x, b.z - a.z) + 0.08;
    const y = Math.max(a.y, b.y);
    const M = frameAt(mid.x, y, mid.z, Math.atan2(-(b.z - a.z), b.x - a.x)); // u runs from a to b
    const foot = Math.min(a.y, b.y) - y - 0.4;
    const half = length / 2;
    for (const S of [M, turned(M, Math.PI)]) {
      stone.face([spot(S, -half, foot, 0.24), spot(S, half, foot, 0.24), spot(S, half, 0.32, 0.2), spot(S, -half, 0.32, 0.2)], facing(S, 0, 0, 1), [[0, 0], [length / 1.2, 0], [length / 1.2, 0.5], [0, 0.5]], stone.tone(ROCK, 0.2));
      panel(kit, S, skin, -half, half, 0.32, h, 0.16);
      // Tiled cap: two short slopes over a pale edge.
      const run = [[0, 0], [length / TILE_U, 0], [length / TILE_U, 0.38], [0, 0.38]];
      tiles.face([spot(S, -half, h + 0.02, 0.46), spot(S, half, h + 0.02, 0.46), spot(S, half, h + 0.3, 0), spot(S, -half, h + 0.3, 0)], facing(S, 0, 0.86, 0.5), run, tiles.tone(TILE, 0.12));
      tiles.face([spot(S, -half, h - 0.07, 0.45), spot(S, half, h - 0.07, 0.45), spot(S, half, h + 0.02, 0.46), spot(S, -half, h + 0.02, 0.46)], facing(S, 0, 0, 1), run, EDGE);
    }
    timber.face([spot(M, -half, h - 0.07, 0.45), spot(M, half, h - 0.07, 0.45), spot(M, half, h - 0.07, -0.45), spot(M, -half, h - 0.07, -0.45)], DOWN, [[0, 0], [0, length], [0.2, length], [0.2, 0]], SOFFIT);
    for (const s of [-1, 1]) { // the ends show where the wall steps down
      const E = turned(M, (s * Math.PI) / 2);
      panel(kit, E, skin, -0.16, 0.16, 0.2, h, half);
      tiles.face([spot(E, -0.46, h, half), spot(E, 0.46, h, half), spot(E, 0, h + 0.3, half)], facing(E, 0, 0, 1), [[0, 0], [0.2, 0], [0.1, 0.1]], EDGE);
    }
    batten(tiles, M, 0, h + 0.33, 0, length + 0.1, 0.13, 0.17, RIDGE);
    batten(tiles, turned(M, Math.PI), 0, h + 0.33, 0, length + 0.1, 0.13, 0.17, RIDGE);
  }
}

/**
 * The terrace between two neighbours: a dry-stone wall that follows the slope from corner a to corner b in level pieces,
 * a strip of moss behind it and a garden wall on it. a, b: { p, out }. A way that passes through leaves a gap (open).
 */
function joinTerraces(kit, a, b, ground, { open, skin, walled = true }) {
  const distance = Math.hypot(b.p.x - a.p.x, b.p.z - a.p.z);
  const pieces = Math.max(1, Math.round(distance / 2.7));
  const out = a.out.clone().add(b.out).setY(0).normalize();
  const bow = (kit.stone.next() - 0.65) * Math.min(1.6, distance * 0.16);
  const at = Array.from({ length: pieces + 1 }, (_, k) => {
    const t = k / pieces;
    const p = a.p.clone().lerp(b.p, t).addScaledVector(out, bow * Math.sin(Math.PI * t));
    p.y = Math.max(p.y - 0.25 * Math.sin(Math.PI * t), ground(p.x, p.z) + 0.3);
    return p;
  });
  const runs = [];
  for (let k = 1; k <= pieces; k++) {
    const [p, q] = [at[k - 1].clone(), at[k].clone()];
    const mid = p.clone().lerp(q, 0.5);
    if (open(mid.x, mid.z, 1.5)) { runs.push(null); continue; }
    p.y = q.y = Math.max(p.y, q.y); // each piece is level
    const low = Math.min(...[p, q, mid].map((c) => Math.min(ground(c.x, c.z), ground(c.x + out.x * 1.4, c.z + out.z * 1.4)))) - 1;
    stoneFace(kit, p, q, Math.max(low, p.y - 5), out, { size: 0.95, batter: 0.14 });
    const back = [q, p].map((c) => { const r = c.clone().addScaledVector(out, -3.6); r.y = Math.max(c.y + 0.1, Math.min(ground(r.x, r.z), c.y + 1)); return r; });
    kit.stone.face([p, q, ...back], UP, [[0, 0], [2, 0], [2, 3], [0, 3]], kit.stone.tone(TURF, 0.2));
    runs.push([p, q]);
    kit.beds.push({ x: mid.x - out.x * 2.2, y: p.y + 0.15, z: mid.z - out.z * 2.2 });
  }
  if (walled) for (const run of runs) if (run) gardenWall(kit, run.map((c) => c.clone().addScaledVector(out, -0.5)), { skin });
}

/** Stone path lantern, 1.8 m tall. */
function pathLantern(kit, M, light) {
  const { stone } = kit;
  box(stone, M, 0, 0.45, 0, 0.27, 1.2, 0.27, ROCK, { stone: true });
  box(stone, M, 0, 1.08, 0, 0.52, 0.12, 0.52, ROCK, { stone: true });
  stone.lathe([[0.5, 1.56], [0.46, 1.64], [0.1, 1.86], [0.06, 2.0], [0, 2.02]], 6, { matrix: M, color: ROCK });
  const p = spot(M, 0, 1.6, 0);
  kit.lit.lantern(p, 0.46, light, 0, false);
  lamp(kit, p, light, { halo: 0.85, glow: 0.42 });
}

/** The middle line of a way, a point about every `run` metres: { x, z, y, yaw, low }. */
function wayPoints(points, ground, run) {
  const curve = new THREE.CatmullRomCurve3(points.map(([x, z]) => V(x, 0, z)), false, 'centripetal');
  const count = Math.round(curve.getLength() / run);
  const line = curve.getSpacedPoints(count);
  const raw = line.map((p) => Math.max(...[[0, 0], [1.1, 0], [-1.1, 0], [0, 1.1], [0, -1.1]].map(([dx, dz]) => ground(p.x + dx, p.z + dz))));
  return line.map((p, k) => {
    const near = raw.slice(Math.max(0, k - 2), k + 3);
    const [a, b] = [line[Math.max(0, k - 1)], line[Math.min(count, k + 1)]];
    const yaw = Math.atan2(b.x - a.x, b.z - a.z);
    const y = Math.max(near.reduce((sum, v) => sum + v, 0) / near.length + 0.18, WATER_Y + 0.55);
    const low = [-1, 1].map((s) => Math.min(0, ground(p.x + Math.cos(yaw) * s * 1.7, p.z - Math.sin(yaw) * s * 1.7) - y) - 0.7);
    return { x: p.x, z: p.z, y, yaw, low };
  });
}

const PATH_LAMP_EVERY = 14; // metres
const STEP_RUN = 0.95;

/** Paved way or stair: one slab each STEP_RUN metres, and two or three treads where it is steep, on dry stone, with a stone lantern about every 14 m. */
function pavedWay(kit, line, { tier, order }) {
  const { stone } = kit;
  const every = Math.round(PATH_LAMP_EVERY / STEP_RUN);
  const half = 1.0;
  // Each lamp may stand up to two steps from its place in the row, where the bridge sees it past the houses.
  const lit = new Set();
  for (let k = 5; k < line.length - 1; k += every) {
    const near = [0, 1, -1, 2, -2].map((q) => clamp(k + q, 0, line.length - 1));
    lit.add(near.find((q) => kit.inView(line[q].x, line[q].y + 1.6, line[q].z)) ?? k);
  }
  line.forEach(({ x, y, z, yaw, low }, k) => {
    const M = frameAt(x, y, z, yaw);
    const rise = line[Math.min(k + 1, line.length - 1)].y - y; // to the next slab
    const treads = clamp(Math.ceil(Math.abs(rise) / 0.27), 1, 3);
    const d = STEP_RUN / treads + 0.14 / treads;
    for (let q = 0; q < treads; q++) {
      const [o, h] = [(q / treads) * STEP_RUN - STEP_RUN / 2 + d / 2, (rise * q) / treads];
      const tint = stone.tone(PAVING, 0.2);
      const [a, b] = [stone.next(), stone.next()];
      const quad = (points, n, color) => stone.face(points.map(([u, v, w]) => spot(M, u, v + (v === 0 ? h : 0), w + o)), facing(M, ...n), [[a, b], [a + 1.5, b], [a + 1.5, b + 0.8], [a, b + 0.8]], color);
      quad([[-half, 0, -d / 2], [half, 0, -d / 2], [half, 0, d / 2], [-half, 0, d / 2]], [0, 1, 0], tint);
      [-1, 1].forEach((s, e) => quad([[s * half, low[e], -d / 2], [s * half, low[e], d / 2], [s * half, 0, d / 2], [s * half, 0, -d / 2]], [s, 0, 0], times(tint, 0.66)));
      const climbs = rise >= 0 ? -1 : 1; // the riser that shows
      quad([[-half, h - 0.45, (climbs * d) / 2], [half, h - 0.45, (climbs * d) / 2], [half, 0, (climbs * d) / 2], [-half, 0, (climbs * d) / 2]], [0, 0, climbs], times(tint, 0.82));
      if (k === 0 || k === line.length - 1) quad([[-half, h - 0.9, (-climbs * d) / 2], [half, h - 0.9, (-climbs * d) / 2], [half, 0, (-climbs * d) / 2], [-half, 0, (-climbs * d) / 2]], [0, 0, -climbs], times(tint, 0.82));
    }
    if (!lit.has(k)) return;
    const side = low[0] < low[1] ? -1 : 1; // the low side, so that the lamp shows over the edge
    const start = wakeAt(tier, lerp(...order, k / line.length));
    pathLantern(kit, M.clone().multiply(new THREE.Matrix4().makeTranslation(side * 1.25, 0, 0)), [0.62, 0.5, start]);
    kit.pathLamps.push({ x, y, z });
  });
}

/* ---------- courtyard plants ---------- */

const LEAF = [[0.03, 0.05, 0.03], [0.036, 0.056, 0.026], [0.026, 0.046, 0.034], [0.095, 0.03, 0.022]]; // box, camellia, yew, red maple

/** A clump of leaf sprays on a flattened ball. */
function clump(m, x, y, z, r, h, color, sprays = 13) {
  for (let k = 0; k < sprays; k++) {
    const a = (k / sprays) * TAU * 2.4 + m.next();
    const up = lerp(-0.15, 0.97, (k + 0.5) / sprays);
    const flat = Math.sqrt(1 - up * up);
    const n = V(Math.sin(a) * flat, up, Math.cos(a) * flat);
    const c = V(x + n.x * r * 0.72, y + n.y * h * 0.72, z + n.z * r * 0.72);
    const side = V(0, 0, 0).crossVectors(UP, n).normalize();
    const rise = V(0, 0, 0).crossVectors(n, side);
    const size = 0.8 + m.next() * 0.5;
    const tip = (u, v, push) => c.clone().addScaledVector(side, u * r * size).addScaledVector(rise, v * h * size).addScaledVector(n, push * r);
    const tint = times(color, (0.7 + m.next() * 0.6) * lerp(0.65, 1.15, up));
    m.face([tip(-0.62, -0.1, -0.12), tip(-0.12, -0.6, -0.1), tip(0.6, 0.08, -0.16), tip(0.1, 0.62, 0.02)], n, [[0, 0], [0, 0], [0, 0], [0, 0]], tint);
  }
}

/** Cloud-pruned garden pine. */
function pine(m, x, y, z, h) {
  const lean = m.next() * TAU;
  const bent = (t) => V(x + Math.sin(lean + t * 3) * 0.28 * h * t, y + h * t, z + Math.cos(lean + t * 3) * 0.28 * h * t);
  m.sweep([0, 0.35, 0.7, 1].map(bent), rect(0.05 * h, 0.05 * h), { color: [0.06, 0.045, 0.038], scale: (t) => 1 - t * 0.6, caps: false, uv: () => [0, 0] });
  for (const [t, r] of [[0.42, 0.3], [0.62, 0.27], [0.8, 0.22], [1, 0.2]]) {
    const p = bent(t);
    const a = m.next() * TAU;
    clump(m, p.x + Math.sin(a) * r * h * 0.55, p.y, p.z + Math.cos(a) * r * h * 0.55, r * h, 0.09 * h, LEAF[2], 9);
  }
}

/* ================================================================== */
/* Pagoda                                                             */
/* ================================================================== */

/** Five-storey pagoda (goju-no-to), 23.5 m from its terrace to the tip of the spire. Local y = 0 is the terrace. */
function pagoda(kit) {
  const { timber, tiles, stone, lit } = kit;
  const M = frameAt(PAGODA.x, PAGODA.y, PAGODA.z, PAGODA.yaw);
  const tier = 2;
  terrace(kit, M, PAGODA.half, PAGODA.half, -5.5 + PAGODA.y, { sides: [0, 1, 2, 3], size: 1.05 });
  // Two-step stone base with front stairs.
  for (const [half, y] of [[4.3, 0.25], [3.7, 0.7]]) box(stone, M, 0, y - 0.05, 0, half * 2, 0.5, half * 2, ROCK, { stone: true });
  for (let k = 0; k < 5; k++) box(stone, M, 0, 0.1 + k * 0.09, 5.2 - k * 0.32, 2.2, 0.2 + k * 0.18, 0.34, ROCK, { stone: true });

  const width = [5.4, 4.85, 4.3, 3.75, 3.2, 0];
  const wall = [2.55, 1.75, 1.65, 1.55, 1.45];
  let y = 0.95;
  for (let f = 0; f < 5; f++) {
    const half = width[f] / 2;
    const h = wall[f];
    const eave = half + 2.15 - f * 0.07;
    const top = y + h;
    for (let side = 0; side < 4; side++) {
      const S = turned(M, (side * Math.PI) / 2);
      panel(kit, S, f ? SKIN.brown : SKIN.lime, -half, half, y, top + 0.5, half);
      for (let k = 0; k <= 3; k++) batten(timber, S, lerp(-half, half, k / 3), y + h / 2, half + 0.03, 0.2, h, 0.2, BENGARA);
      for (const level of [y + 0.12, top - 0.12]) batten(timber, S, 0, level, half + 0.06, half * 2 + 0.3, 0.17, 0.2, BENGARA);
      // Only the sanctuary at the foot burns in the evening. The upper doors stay shut until the festival climbs to them.
      const bay = (half * 2) / 3;
      const start = wakeAt(tier, 0.15 + f * 0.19);
      const door = f ? [0.07 - f * 0.012, 0.42, start] : [0.66, 0.2, start];
      const flank = f ? [0, 0.16, start] : [0.17, 0.2, start];
      for (const k of [-1, 0, 1]) lit.pane(S, k * bay, y + h * 0.5, half + 0.05, bay - 0.34, h * (k ? 0.45 : 0.72), k ? flank : door, { kind: k ? KOSHI : f ? SHOJI : ROOM, warmth: f ? 0.2 : 0.6 });
      if (!f) for (const k of [-1, 1]) panel(kit, S, SKIN.brown, k * bay - (bay - 0.34) / 2, k * bay + (bay - 0.34) / 2, y + 0.2, y + h * 0.27, half + 0.06);
      kit.lamps.push({ p: spot(S, 0, y + h * 0.45, half + 0.8), light: [door[0] * 0.75, door[1] * 0.8, start] });

      if (f) { // balcony rail
        const out = half + 0.62;
        box(timber, S, 0, y + 0.02, half + 0.35, out * 2, 0.12, 0.7, POST);
        for (const dy of [0.34, 0.62]) box(timber, S, 0, y + dy, out, out * 2 + 0.3, 0.07, 0.08, BENGARA);
        for (let k = 0; k <= 4; k++) batten(timber, S, lerp(-out, out, k / 4), y + 0.34, out, 0.08, 0.62, 0.08, BENGARA);
      }
      // Tokyo: bracket sets that step out over each post, two tie strips, then two rows of rafters.
      for (let k = 0; k <= 3; k++) {
        const u = lerp(-half, half, k / 3);
        for (let step = 0; step < 3; step++) box(timber, S, u, top + 0.08 + step * 0.2, half + 0.2 + step * 0.3, 0.36 + step * 0.2, 0.15, 0.42, step % 2 ? BENGARA : POST);
      }
      for (let step = 0; step < 2; step++) batten(timber, S, 0, top + 0.24 + step * 0.22, half + 0.45 + step * 0.38, (half + 0.45 + step * 0.38) * 2, 0.12, 0.13, BENGARA);
      const rafters = Math.round(eave / 0.21);
      for (let k = 0; k <= rafters; k++) {
        const s = (k / rafters) * 2 - 1;
        const sori = 0.4 * Math.abs(s) ** 3;
        rafter(timber, spot(S, s * (half + 0.5), top + 0.74, half + 0.35), spot(S, s * (eave - 0.12), top + 0.42 + sori, eave - 0.12), 0.09, 0.12, POST);
      }
    }
    const last = f === 4;
    const rise = last ? 1.95 : 1.02;
    const inner = last ? 0.34 : width[f + 1] / 2 - 0.05;
    skirt(kit, M, { A: eave, B: eave, a: inner, b: inner, y0: top + 0.55, y1: top + 0.55 + rise, curve: 0.55, lift: 0.42, rows: 4, columns: 8, thick: 0.17, hem: 1.55 });
    // One lantern under each lifted corner.
    for (const u of [-1, 1]) for (const o of [-1, 1]) {
      hangLantern(kit, spot(M, u * (eave - 0.35), top + 0.62, o * (eave - 0.35)), [f || o < 0 ? 0.03 : 0.42, 0.85, wakeAt(tier, 0.12 + f * 0.19)], f ? 0.5 : 0.62, false);
    }
    y = top + 0.55 + rise - (last ? 0 : 0.12);
  }

  // Sorin: box, bowl, nine rings, water flame and jewel on one bronze mast.
  box(tiles, M, 0, y + 0.15, 0, 0.95, 0.5, 0.95, BRONZE);
  const spire = PAGODA_HEIGHT - y - 0.4;
  const mast = turned(M, 0).multiply(new THREE.Matrix4().makeTranslation(0, y + 0.4, 0));
  const uv = (u, arc) => [0.1 + u * 0.15, 0.1 + arc * 0.05];
  tiles.lathe([[0.42, 0], [0.38, 0.22], [0.16, 0.4], [0.36, 0.52], [0.1, 0.6], [0.075, spire * 0.8], [0.05, spire * 0.88]], 8, { matrix: mast, color: BRONZE, uv });
  for (let k = 0; k < 9; k++) {
    const r = lerp(0.52, 0.3, k / 8);
    const h = 0.85 + (k / 8) * spire * 0.53;
    tiles.lathe([[r * 0.55, h + 0.03], [r, h - 0.05], [r, h + 0.05], [r * 0.55, h + 0.07]], 10, { matrix: mast, color: BRONZE, uv });
  }
  for (const turn of [0, Math.PI / 2]) { // suien
    const P = turned(mast, turn);
    for (const s of [-1, 1]) {
      const flame = [[0.05, 0.72], [0.4, 0.77], [0.3, 0.82], [0.34, 0.87], [0.05, 0.9]].map(([u, v]) => spot(P, s * u, v * spire, 0));
      for (const n of [1, -1]) tiles.face(flame, facing(P, 0, 0, n), flame.map(() => [0.12, 0.12]), BRONZE);
    }
  }
  tiles.lathe([[0.03, spire * 0.88], [0.16, spire * 0.915], [0.05, spire * 0.945], [0.13, spire * 0.965], [0, spire]], 8, { matrix: mast, color: BRONZE, uv });

  // Stone lanterns at the head of the stairs, and a soft light on the ground before the doors.
  for (const u of [-2.1, 2.1]) {
    box(stone, M, u, 0.6, 5.6, 0.34, 1.2, 0.34, ROCK, { stone: true });
    box(stone, M, u, 1.82, 5.6, 0.9, 0.16, 0.9, ROCK, { stone: true });
    const p = spot(M, u, 1.75, 5.6);
    const light = [0.75, 0.8, wakeAt(tier, 0)];
    lit.lantern(p, 0.52, light, 0);
    lamp(kit, p, light, { halo: 0.9, glow: 0.5 });
  }
  kit.halos.dot(spot(M, 0, 2.2, 4.2), 5.5, [0.05, 0.1, wakeAt(tier, 0.1)]);
  kit.halos.dot(spot(M, 0, 10, 2), 13, [0, 0.055, wakeAt(tier, 0.6)]);
}
const PAGODA_HEIGHT = 23.5;

/* ================================================================== */
/* Spur ground and its trees                                          */
/* ================================================================== */

function spurGeometry(ground) {
  const [x0, z0, step] = [-52, -206, 1.75];
  const [columns, rows] = [45, 60];
  const position = [];
  const normal = [];
  const uv = [];
  const color = [];
  const index = [];
  const rise = [];
  for (let j = 0; j <= rows; j++) for (let i = 0; i <= columns; i++) {
    const [x, z] = [x0 + i * step, z0 + j * step];
    const y = spurHeight(x, z);
    const base = Math.max(ground(x, z), WATER_Y - 1.2);
    rise.push(y - base);
    const e = 0.9;
    const dx = Math.max(-40, spurHeight(x + e, z)) - Math.max(-40, spurHeight(x - e, z));
    const dz = Math.max(-40, spurHeight(x, z + e)) - Math.max(-40, spurHeight(x, z - e));
    const n = V(-dx, 2 * e, -dz).normalize();
    position.push(x, Math.max(y, base - 2.5), z);
    normal.push(n.x, n.y, n.z);
    uv.push(x * 0.21 + y * 0.09, z * 0.21 + y * 0.13);
    // Moss and needles where it is flat, bare grey rock where it is steep, dark at the water.
    const bare = smoothstep(1 - n.y + (blur(x * 0.4, z * 0.4) - 0.5) * 0.3, 0.3, 0.5);
    const wet = lerp(0.4, 1, smoothstep(y - WATER_Y, 0.1, 1.6));
    color.push(...[0, 1, 2].map((c) => lerp([0.75, 0.95, 0.66][c], [1.15, 1.25, 1.4][c], bare) * wet));
  }
  const w = columns + 1;
  for (let j = 0; j < rows; j++) for (let i = 0; i < columns; i++) {
    const a = j * w + i;
    if (Math.max(rise[a], rise[a + 1], rise[a + w], rise[a + w + 1]) < -0.4) continue;
    index.push(a, a + w, a + 1, a + 1, a + w, a + w + 1);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(color, 3));
  geometry.setIndex(index);
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

/**
 * One spray of conifer needles, from its foot (u = 0) out to its open tips. rgb is shade, a is the cut-out. Each smaller level
 * keeps the cover of the full picture, so a far crown does not thin out or sparkle.
 */
function needleTexture(next, size = 256) {
  let level = new Float32Array(size * size * 4);
  for (let i = 0; i < level.length; i++) level[i] = i % 4 === 3 ? 0 : 0.5;
  const stroke = (x, y, angle, length, wide, shade) => {
    const steps = Math.ceil(length * size);
    for (let k = 0; k <= steps; k++) {
      const t = k / steps;
      const [cx, cy, r] = [(x + Math.cos(angle) * length * t) * size, (y + Math.sin(angle) * length * t) * size, wide * size * (1 - 0.6 * t)];
      for (let py = Math.max(2, Math.floor(cy - r - 1)); py <= Math.min(size - 3, cy + r + 1); py++) for (let px = Math.max(0, Math.floor(cx - r - 1)); px <= Math.min(size - 3, cx + r + 1); px++) {
        const cover = clamp(r + 0.5 - Math.hypot(px - cx, py - cy), 0, 1);
        if (cover <= 0) continue;
        const at = (py * size + px) * 4;
        for (let c = 0; c < 3; c++) level[at + c] = lerp(level[at + c], shade * (0.75 + 0.35 * t), cover);
        level[at + 3] = Math.max(level[at + 3], cover);
      }
    }
  };
  // Shoots in deep shade first, then the lit ones over them, so a flat card still shows a near and a far layer.
  for (const [count, dark, lit] of [[18, 0.28, 0.48], [27, 0.66, 1.02]]) for (let k = 0; k < count; k++) {
    const u = 0.02 + ((k + next() * 0.5) / count) * 0.88;
    const side = k % 2 ? 1 : -1;
    const reach = 0.46 * Math.pow(1 - u, 0.5) * (0.62 + 0.46 * next()) + 0.05;
    const shade = lerp(dark, lit, next());
    let [x, y, angle] = [u, 0.5, side * (1.05 - 0.35 * u + 0.25 * (next() - 0.5))];
    for (let d = 0; d < reach; d += 0.012) {
      x += Math.cos(angle) * 0.012;
      y += Math.sin(angle) * 0.012;
      angle -= side * 0.014;
      const needle = 0.052 * (1 - (0.5 * d) / reach) * (0.75 + 0.5 * next());
      for (const e of [-1, 1]) stroke(x, y, angle + e * (0.6 + 0.3 * next()), needle, 0.0066, shade * (0.8 + 0.4 * next()));
    }
  }
  stroke(0, 0.5, 0, 0.94, 0.008, 0.45);
  const cover = (data, scale) => { let n = 0; for (let i = 3; i < data.length; i += 4) if (data[i] * scale > 0.5) n++; return (n * 4) / data.length; };
  const goal = cover(level, 1);
  const mipmaps = [];
  for (let w = size; ; w /= 2) {
    let [low, high] = [0.5, 6];
    for (let k = 0; k < 12; k++) { const mid = (low + high) / 2; if (cover(level, mid) < goal) low = mid; else high = mid; }
    const scale = w === size ? 1 : high;
    mipmaps.push({ width: w, height: w, data: Uint8Array.from(level, (v, i) => clamp(i % 4 === 3 ? v * scale : v, 0, 1) * 255) });
    if (w === 1) break;
    const half = w / 2;
    const down = new Float32Array(half * half * 4);
    for (let y = 0; y < half; y++) for (let x = 0; x < half; x++) for (let c = 0; c < 4; c++) {
      const at = (y * 2 * w + x * 2) * 4 + c;
      down[(y * half + x) * 4 + c] = (level[at] + level[at + 4] + level[at + w * 4] + level[at + w * 4 + 4]) / 4;
    }
    level = down;
  }
  const texture = new THREE.DataTexture(mipmaps[0].data, size, size);
  Object.assign(texture, { name: 'town.needles', mipmaps, generateMipmaps: false, magFilter: THREE.LinearFilter, minFilter: THREE.LinearMipmapLinearFilter, anisotropy: 4, needsUpdate: true });
  return texture;
}

const NEEDLES = [[0.062, 0.084, 0.072], [0.073, 0.087, 0.064], [0.057, 0.076, 0.077]]; // cool pine, sage, blue pine

/**
 * The trees of the far slopes in one mesh, so each has a shape of its own for the same single draw. A sugi is an uneven oval of
 * drooping boughs with storm holes. An akamatsu is a bent bare trunk with a few flat pads of needles on its lee side.
 * hides(point) tells if a point stands before a house or the pagoda. A bough that would is cut short, or left out.
 */
function slopeTrees(trees, hides) {
  const m = new Mesher(77);
  const { next } = m;
  // The soft normal of the crown would flip on the back of a card, so each card turns its front to the visitor.
  const card = (at, light, color) => {
    const corner = [[0, 0], [1, 0], [1, 1], [0, 1]];
    const points = corner.map(([u, v]) => at(u, v));
    const flat = V(0, 0, 0).crossVectors(points[1].clone().sub(points[0]), points[3].clone().sub(points[0]));
    const base = m.count;
    corner.forEach(([u, v], k) => m.vertex(points[k], light(u, v), lerp(0.03, 0.97, u), lerp(0.02, 0.98, v), times(color, lerp(0.55, 1.1, u) * lerp(0.6, 1.15, v))));
    const [a, b] = flat.dot(V(CREST.x, CREST.y, CREST.z).sub(points[0])) > 0 ? [1, 3] : [3, 1];
    m.i.push(base, base + a, base + 2, base, base + 2, base + b);
  };
  /** Three-sided wood through the points [place, radius]. Its uv stays on the solid stem of the picture. */
  const wood = (bones, color) => {
    const rings = bones.map(([p, r]) => {
      const base = m.count;
      for (let k = 0; k < 3; k++) { const a = (k / 3) * TAU; const n = V(Math.cos(a), 0.15, Math.sin(a)); m.vertex(V(p.x + n.x * r, p.y, p.z + n.z * r), n.normalize(), 0.3, 0.5, color); }
      return base;
    });
    for (let q = 1; q < rings.length; q++) for (let k = 0; k < 3; k++) { const [a, b, o] = [rings[q - 1], rings[q], (k + 1) % 3]; m.i.push(a + k, b + k, b + o, a + k, b + o, a + o); }
  };
  /** Sprays that grow out from a root. The longest version that hides nothing is drawn. */
  const spray = (root, out, across, reach, deep, sag, light, color) => {
    for (const cut of [1, 0.62, 0.36, 0.2]) {
      const at = (u, v) => root.clone().addScaledVector(out, lerp(-0.12, 1, u) * reach * cut).addScaledVector(across, (v - 0.5) * 2 * deep * Math.sqrt(cut)).add(V(0, -sag * reach * cut * u, 0));
      if ([[1, 0], [1, 0.5], [1, 1], [0.5, 0], [0.5, 1], [0, 0], [0, 1]].some(([u, v]) => hides(at(u, v)))) continue;
      card(at, light, color);
      return;
    }
  };

  trees.forEach(({ x, y, z, height: h, turn }, order) => {
    const foot = V(x, y - 0.4, z);
    const red = order % 4 === 1; // one tree in four is a red pine
    const color = times(NEEDLES[order % 3], lerp(0.78, 1.22, next()));
    const [lean, bend] = red ? [lerp(0.1, 0.17, next()), 0.07] : [lerp(0.01, 0.055, next()), 0.012];
    // The wind has bent every trunk toward +X, more or less. A trunk that would cross a view line stands upright.
    const trunk = (pull) => (t) => foot.clone().add(V((lean * t * t + bend * Math.sin(t * 5 + turn) * t) * h * pull, h * t, (bend * Math.cos(t * 4 + turn) * t + lean * 0.3 * Math.sin(turn) * t) * h * pull));
    const clear = (at) => [0.3, 0.6, 0.8, 1].every((t) => !hides(at(t)));
    const at = [1, 0.4].map(trunk).find(clear) ?? trunk(0);
    wood((red ? [0, 0.3, 0.6, 0.9] : [0, 0.45, 0.95]).map((t) => [at(t), h * (red ? 0.017 : 0.02) * (1 - 0.8 * t)]), red ? [0.17, 0.092, 0.066] : [0.085, 0.068, 0.06]);
    if (red) {
      const pads = 8;
      for (let k = 0; k < pads; k++) {
        const t = k === pads - 1 ? 0.95 : lerp(0.48, 0.88, (k + 0.6 * next()) / (pads - 1));
        const side = k === pads - 1 ? 0 : (k % 3 === 1 ? -1 : 1) * lerp(0.09, 0.17, next());
        const bearing = turn * 0.2 + (next() - 0.5) * 1.8;
        const middle = at(t).add(V(Math.cos(bearing) * side * h, 0, Math.sin(bearing) * side * h));
        if (hides(middle)) continue;
        if (side) wood([[at(t - 0.06), h * 0.006], [middle, h * 0.002]], [0.12, 0.068, 0.05]);
        const half = h * lerp(0.1, 0.16, next()) * (side ? 1 : 1.15);
        const yaw = next() * TAU;
        for (const a of [yaw, yaw + 1.45]) for (const way of [1, -1]) {
          const out = V(Math.cos(a) * way, 0, Math.sin(a) * way);
          spray(middle, out, V(-out.z * 0.45, 0.9, out.x * 0.45), half * lerp(0.8, 1.2, next()), h * lerp(0.03, 0.045, next()), 0.12, (u, v) => out.clone().multiplyScalar(0.2 + 0.4 * u).add(V(0, lerp(0.15, 1, v), 0)).normalize(), color);
        }
      }
      return;
    }
    const old = order % 5 === 2; // an old crown: a bare foot, a wide lee side and larger holes
    const [low, wide, skew] = old ? [0.3, 0.215, 0.34] : [lerp(0.1, 0.2, next()), lerp(0.165, 0.21, next()), 0.16];
    const holes = Array.from({ length: old ? 4 : 2 }, () => [lerp(low + 0.08, 0.84, next()), next() * TAU]);
    const boughs = old ? 38 : 44;
    for (let k = 0; k < boughs; k++) {
      const t = (k + 0.7 * next()) / boughs;
      const rise = lerp(low, 0.9, t);
      const angle = turn + k * 2.39996 + (next() - 0.5) * 0.9;
      const lost = holes.some(([q, a]) => Math.abs(rise - q) < 0.07 && Math.cos(angle - a) > 0.45);
      const oval = 0.24 + 0.76 * Math.sqrt(Math.sin(Math.PI * Math.pow(lerp(0.12, 0.97, t), 0.72)));
      const reach = h * wide * oval * lerp(0.62, 1.2, next()) * (1 + skew * Math.cos(angle)) * (lost ? 0.36 : 1);
      const deep = h * lerp(0.075, 0.115, next()) * lerp(1.1, 0.72, t) * (lost ? 0.6 : 1);
      const roll = (k % 2 ? 1 : -1) * lerp(0.15, 0.7, next()); // so a bough that points at the eye still shows its needles
      const out = V(Math.cos(angle), 0, Math.sin(angle));
      spray(at(rise), out, V(-out.z * Math.sin(roll), Math.cos(roll), out.x * Math.sin(roll)), reach, deep, lerp(0.12, 0.5, next()) * (1 - 0.8 * t) - 0.16 * t,
        (u, v) => out.clone().multiplyScalar(0.25 + 0.45 * u).add(V(0, lerp(0.12, 1, v), 0)).normalize(), times(color, lerp(0.62, 1.05, t)));
    }
    // Two crossed upright sprays clothe the trunk and end in the leader.
    for (const yaw of [turn, turn + 1.6]) {
      const across = V(Math.cos(yaw), 0, Math.sin(yaw));
      const root = at(0.45);
      const axis = at(0.98).sub(root);
      spray(root, axis.clone().normalize(), across, axis.length(), h * 0.055, 0, (u, v) => across.clone().multiplyScalar(v - 0.5).add(V(0, 0.6, 0)).normalize(), times(color, 0.72));
    }
  });
  return m.build();
}

/** Places of the young trees between the plots of the spur, round the pagoda and up the right slope. No crown rises into a view line from the bridge to a roof. */
function youngCedars(random, { houses, ground, onWay, onLand }) {
  const bearing = (x, z) => Math.atan2(x - CREST.x, CREST.z - z);
  const range = (x, z) => Math.hypot(x - CREST.x, z - CREST.z);
  const tower = { x: PAGODA.x, z: PAGODA.z, y: PAGODA.y - 1.5, half: PAGODA.half + 0.5 };
  const targets = [...houses.filter((h) => h.tier).map((h) => ({ x: h.x, z: h.z, y: h.y + 0.6, half: h.w / 2 + 0.4 })), tower].map((t) => ({ ...t, r: range(t.x, t.z), b: bearing(t.x, t.z) }));
  const trees = [];
  const plant = (count, [x0, x1, z0, z1], heightAt, low, tall, gap) => {
    const goal = trees.length + count;
    for (let k = 0; k < 6000 && trees.length < goal; k++) {
      const [x, z] = [lerp(x0, x1, random()), lerp(z0, z1, random())];
      const y = heightAt(x, z);
      if (y < 1.2 || onWay(x, z, 1.7) || Math.hypot(PAGODA.x - x, PAGODA.z - z) < PAGODA.half * 1.42 + 1.4) continue;
      if (houses.some((h) => Math.hypot(h.x - x, h.z - z) < Math.max(h.w, h.d) / 2 + 1.7) || trees.some((t) => Math.hypot(t.x - x, t.z - z) < gap)) continue;
      let height = lerp(low, tall, random());
      const [r, b] = [range(x, z), bearing(x, z)];
      for (const t of targets) {
        if (r > t.r || Math.abs(b - t.b) > (t.half + 1.4) / t.r) continue;
        height = Math.min(height, CREST.y + ((t.y - CREST.y) / t.r) * r - y);
      }
      // Behind the pagoda the wood stays lower than its second roof, so the tower stands against the sky.
      if (Math.abs(b - targets.at(-1).b) < 0.09 && r > targets.at(-1).r) height = Math.min(height, PAGODA.y + 5 - y);
      if (height < 4) continue;
      trees.push({ x, y, z, height, turn: random() * TAU });
    }
  };
  plant(42, [-44, 10, -196, -108], spurHeight, 8, 15, 3);
  plant(26, [51, 90, -128, -37], (x, z) => (onLand(x, z) ? ground(x, z) : 0), 6, 12, 5);
  /** True for a point that stands before a house or the pagoda, as seen from the bridge. */
  const hides = (p) => {
    const [r, b] = [range(p.x, p.z), bearing(p.x, p.z)];
    return targets.some((t) => r < t.r && Math.abs(b - t.b) < (t.half + 0.3) / t.r && p.y > CREST.y + ((t.y - CREST.y) / t.r) * r);
  };
  return { trees, hides };
}

/**
 * Where an eye can be: the walkable trail, bridge, landing and shrine court with a margin, from the highest eye down to its
 * reflection under the river. groundInfo() in layout.js sets the limits: x -16.5..8.5, z -44..5.5, feet up to 5.2 m.
 */
const EYES = { x: [-20, 12], y: [-9.5, 8.5], z: [-47, 10] };

/** Leaves out each triangle that shows its back to every place in EYES. A one-sided material never draws those. */
function dropUnseen(geometry) {
  const { position } = geometry.attributes;
  const index = geometry.index.array;
  const kept = [];
  const [a, b, c, n] = [V(0, 0, 0), V(0, 0, 0), V(0, 0, 0), V(0, 0, 0)];
  for (let k = 0; k < index.length; k += 3) {
    a.fromBufferAttribute(position, index[k]);
    n.crossVectors(b.fromBufferAttribute(position, index[k + 1]).sub(a), c.fromBufferAttribute(position, index[k + 2]).sub(a));
    if (n.lengthSq() < 1e-14) continue; // no area
    const best = n.x * EYES.x[n.x > 0 ? 1 : 0] + n.y * EYES.y[n.y > 0 ? 1 : 0] + n.z * EYES.z[n.z > 0 ? 1 : 0];
    if (best > n.dot(a)) kept.push(index[k], index[k + 1], index[k + 2]);
  }
  const place = new Map();
  const order = kept.map((v) => { if (!place.has(v)) place.set(v, place.size); return place.get(v); });
  const slim = new THREE.BufferGeometry();
  for (const [name, { array, itemSize }] of Object.entries(geometry.attributes)) {
    const out = new Float32Array(place.size * itemSize);
    for (const [from, to] of place) for (let q = 0; q < itemSize; q++) out[to * itemSize + q] = array[from * itemSize + q];
    slim.setAttribute(name, new THREE.BufferAttribute(out, itemSize));
  }
  slim.setIndex(order);
  slim.computeBoundingBox();
  slim.computeBoundingSphere();
  geometry.dispose();
  return slim;
}

/* ================================================================== */
/* Lamp light                                                         */
/* ================================================================== */

/** Adds up the lamps within 7 m of each vertex: x standing light, y festival light, z the phase at which most of it starts. */
function bakeLamps(geometry, lamps) {
  const REACH = 7;
  const cells = new Map();
  const key = (x, y, z) => `${x},${y},${z}`;
  for (const item of lamps) {
    const [x, y, z] = [item.p.x, item.p.y, item.p.z].map((v) => Math.floor(v / REACH));
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) {
      const name = key(x + i, y + j, z + k);
      if (!cells.has(name)) cells.set(name, []);
      cells.get(name).push(item);
    }
  }
  const { position, normal } = geometry.attributes;
  const glow = new Float32Array(position.count * 3);
  for (let v = 0; v < position.count; v++) {
    const [x, y, z] = [position.getX(v), position.getY(v), position.getZ(v)];
    let standing = 0;
    let festival = 0;
    let start = 0;
    for (const { p, light } of cells.get(key(...[x, y, z].map((c) => Math.floor(c / REACH)))) ?? []) {
      const [dx, dy, dz] = [p.x - x, p.y - y, p.z - z];
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > REACH * REACH) continue;
      const face = (dx * normal.getX(v) + dy * normal.getY(v) + dz * normal.getZ(v)) / Math.sqrt(d2 + 1e-4);
      const share = (Math.max(0, face * 0.85 + 0.15) / (0.55 + d2)) * (1 - d2 / (REACH * REACH));
      standing += light[0] * share;
      festival += light[1] * share;
      start += light[1] * share * light[2];
    }
    glow.set([standing, festival, festival > 1e-6 ? start / festival : 1], v * 3);
  }
  geometry.setAttribute('aGlow', new THREE.BufferAttribute(glow, 3));
  return geometry;
}

/* ================================================================== */
/* Materials                                                          */
/* ================================================================== */

/** The valley haze, with a clearer upper air: full in the gorge below 18 m, and a little under half of it past 24 m. Needs SKY_GLSL. */
const AIR_GLSL = /* glsl */`
  float townHaze(vec3 eye, vec3 world) {
    float clearing = mix(1.0, 0.45, smoothstep(18.0, 24.0, world.y - (${WATER_Y.toFixed(3)})));
    return 1.0 - pow(max(1.0 - valleyHaze(eye, world), 1e-4), clearing);
  }
`;
const WAKE_GLSL = /* glsl */`
  uniform float uAscent;
  float festival(float start) { return smoothstep(start, start + ${WAKE_SPAN.toFixed(3)}, uAscent); }
`;

const vec = (c) => `vec3(${c.map((v) => v.toFixed(4)).join(', ')})`;

/**
 * Lime plaster, with vWall in metres (see SKIN for the kinds): rain streaks and damp clouds, square slate tiles set on
 * their points under raised lime joints, and slatted vents. Each pattern fades to its mean before it gets finer than a pixel.
 */
const PLASTER_GLSL = /* glsl */`
  varying vec2 vWall;
  float limeHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float limeNoise(vec2 p) {
    vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(limeHash(i), limeHash(i + vec2(1.0, 0.0)), f.x), mix(limeHash(i + vec2(0.0, 1.0)), limeHash(i + 1.0), f.x), f.y);
  }
  vec3 plasterWall(vec3 lime) {
    float kind = floor(vWall.x / 100.0);
    vec2 p = vec2(vWall.x - kind * 100.0, vWall.y);
    float cloud = limeNoise(p * 0.9 + 3.0) * 0.6 + limeNoise(p * 2.7) * 0.4;
    float streak = limeNoise(vec2(p.x * 5.5, p.y * 0.45));
    vec3 color = lime * mix(0.8, 1.1, cloud) * mix(0.84, 1.04, streak) * mix(0.95, 1.05, limeNoise(p * 21.0));
    color *= mix(vec3(0.9, 0.915, 0.93), vec3(1.05, 1.035, 1.01), limeNoise(p * vec2(0.31, 0.5) + 19.0)); // older coats are greyer, and a later repair is paler
    float px = max(fwidth(p.x), fwidth(p.y));
    if (kind > 1.5) {
      float slat = abs(fract(p.x / 0.17) - 0.5) * 2.0;
      float gap = mix(0.5, smoothstep(0.42, 0.58, slat), clamp(1.6 - px * 12.0, 0.0, 1.0));
      color = mix(color, ${vec([0.045, 0.045, 0.055])}, gap);
    } else if (kind > 0.5) {
      vec2 q = vec2(p.x + p.y, p.x - p.y) / 0.46;
      vec2 line = 0.5 - abs(fract(q) - 0.5);
      float joint = mix(0.3, 1.0 - smoothstep(0.07, 0.12, min(line.x, line.y)), clamp(1.6 - px * 5.0, 0.0, 1.0));
      vec3 slate = ${vec([0.085, 0.095, 0.115])} * mix(0.7, 1.35, limeHash(floor(q)));
      color = mix(slate, color * 0.9, joint);
    }
    return color;
  }
`;

/**
 * Wood, tile, stone, plaster and ground: PBR with baked lamp light, a cold sky rim on upper edges and the town haze.
 * rim: sky light on edges and tops. bounce: twilight that reaches every face, also under the eaves, so that no board falls to flat black.
 */
function solidMaterial(name, options, uniforms, { rim = 0.3, bounce = 0, glow = true, plaster = false } = {}) {
  const material = new THREE.MeshStandardMaterial({ name, vertexColors: true, ...options });
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    if (glow) {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec3 aGlow;\nvarying float vGlow;\nuniform float uFlame;\n' + WAKE_GLSL)
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGlow = (aGlow.x + aGlow.y * festival(aGlow.z)) * uFlame;');
    }
    if (plaster) {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vWall;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWall = uv;');
      shader.fragmentShader = shader.fragmentShader.replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb = plasterWall(diffuseColor.rgb);');
    }
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${glow ? 'varying float vGlow;' : ''}\n${plaster ? PLASTER_GLSL : ''}`)
      .replace('#include <emissivemap_fragment>', /* glsl */`#include <emissivemap_fragment>
        ${glow ? `totalEmissiveRadiance += diffuseColor.rgb * vec3(${EMBER.r}, ${EMBER.g}, ${EMBER.b}) * vGlow * 2.5;` : ''}
        {
          vec3 skyward = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
          float upward = dot(normal, skyward);
          float grazing = 1.0 - abs(dot(normal, normalize(vViewPosition)));
          totalEmissiveRadiance += ${glsl(SKY.low)} * diffuseColor.rgb * ((0.35 + 2.4 * grazing * grazing * grazing) * smoothstep(-0.1, 0.8, upward) * ${(rim * 4).toFixed(3)} + ${bounce.toFixed(3)} * (0.65 + 0.35 * upward));
        }`)
      .replace('#include <fog_pars_fragment>', `#include <fog_pars_fragment>\n#ifdef USE_FOG\n${AIR_GLSL}\n#endif`)
      .replace('#include <fog_fragment>', /* glsl */`
        #ifdef USE_FOG
          gl_FragColor.rgb = mix(gl_FragColor.rgb, valleyAir(normalize(vFogWorld - cameraPosition)), townHaze(cameraPosition, vFogWorld));
        #endif`);
  };
  material.customProgramCacheKey = () => `elsewhere-town-${rim}-${bounce}-${glow}-${plaster}`;
  material.userData.look = { rim, bounce };
  return material;
}

/** White and normals views for a mesh that keeps its shape, so plain materials do. */
function plainDiagnostics(mesh) {
  const { side } = mesh.material;
  mesh.userData.diagnosticMaterials = { white: new THREE.MeshStandardMaterial({ color: 0xc8c8c8, roughness: 1, side }), normals: new THREE.MeshNormalMaterial({ side }) };
  return mesh;
}

/**
 * A lived-in room behind paper, slats or an open door. at: metres on the pane. q: the same from 0 to 1.
 * The lamp, a post, a low chest and sometimes a person stand 0.35 m behind the paper (0.9 m in an open doorway), so they slide
 * against the frame as the visitor walks. A full-height screen has a dark board foot (koshita) and a middle rail (nakazan).
 */
const ROOM_GLSL = /* glsl */`
  float soft(float edge, float blur, float d) { return 1.0 - smoothstep(edge - blur, edge + blur, d); }
  vec3 livedIn(vec2 at, vec2 q, float seed, float warmth, float power, float kind, vec3 n, vec3 toEye, vec3 sky) {
    vec2 size = max(at, vec2(1e-4)) / max(q, vec2(1e-4)); // MSAA can read both a little below 0
    bool paper = kind < 0.5;
    bool open = kind > 2.5;
    vec3 right = normalize(cross(vec3(0.0, 1.0, 0.0), n));
    vec2 slide = -vec2(dot(toEye, right), toEye.y) / max(dot(toEye, n), 0.3) * (open ? 0.9 : 0.35);
    vec2 p = at + slide;
    vec2 d = p / size;
    float blur = open ? 0.025 : 0.06; // paper softens what stands behind it
    float a = fract(seed * 7.13); float b = fract(seed * 3.71 + 0.2); float c = fract(seed * 11.3 + 0.4);

    // The andon stands low and off centre. Its light falls away to the corners and up under the eave.
    vec2 lampAt = vec2(mix(0.24, 0.76, a), min(0.46, 0.75 / size.y)) * size;
    float r2 = dot(p - lampAt, p - lampAt);
    float core = 1.0 / (1.0 + 2.6 * r2);
    float fall = mix(1.0, 0.42, smoothstep(0.5, 1.0, d.y)) * mix(1.0, 0.6, smoothstep(0.28, 0.56, abs(d.x - 0.5)));
    float light = (0.24 + 1.0 * core) * fall;

    // Shapes between the lamp and the paper.
    float post = soft(0.06, blur, abs(p.x - size.x * mix(0.12, 0.88, b)));
    float chest = soft(0.32, blur, abs(p.x - size.x * mix(0.2, 0.8, fract(b + 0.45)))) * soft(size.y > 1.2 ? 0.72 : 0.2, blur, p.y);
    float who = size.x * mix(0.3, 0.7, fract(a + 0.42));
    float up = size.y > 1.2 ? 1.12 : 0.36;
    float person = step(0.5, c) * max(soft(0.12, blur, length(vec2(p.x - who, (p.y - up) * 0.85))), soft(0.25, blur, length(vec2(p.x - who, max(p.y - up + 0.42, 0.0) * 1.1))));
    float shape = max(max(post * 0.75, chest * 0.8), person * 0.85);
    if (open) shape = max(shape, soft(0.05, 0.02, abs(d.y - 0.82)) * 0.6); // the beam of the inner room
    light *= 1.0 - 0.72 * shape;

    float bars = 1.0;
    float px = max(fwidth(at.x), fwidth(at.y));
    if (paper) {
      vec2 grid = abs(fract(at / vec2(0.27, 0.31)) - 0.5) * 2.0;
      bars = mix(0.8, 1.0 - 0.9 * smoothstep(0.84, 0.93, max(grid.x, grid.y)), clamp(1.4 - px * 6.0, 0.0, 1.0));
    } else if (!open) {
      float slat = abs(fract(at.x / 0.125) - 0.5) * 2.0;
      bars = mix(0.55, 1.0 - 0.92 * smoothstep(0.5, 0.64, slat), clamp(1.5 - px * 13.0, 0.0, 1.0));
    }
    float foot = 0.0;
    if (size.y > 1.2 && !open) {
      foot = 1.0 - smoothstep(0.33, 0.345, q.y);
      bars *= 1.0 - 0.9 * soft(0.028, 0.008, abs(q.y - 0.66));
    }
    vec3 tone = mix(${glsl(HEARTH)}, ${glsl(LANTERN_GOLD)}, clamp(warmth * 0.55 + core * 0.65, 0.0, 1.0));
    vec3 color = tone * power * light * bars * 1.25;
    color += sky * (paper ? vec3(0.3, 0.26, 0.2) : vec3(0.09, 0.08, 0.07)) * bars; // unlit paper is still pale
    float board = mix(0.8, 1.0, step(0.06, fract(at.x / 0.24)));
    return mix(color, sky * vec3(0.2, 0.165, 0.14) * board, foot);
  }
`;

function litMaterial(wind, uniforms) {
  return new THREE.ShaderMaterial({
    name: 'town-paper-light',
    side: THREE.DoubleSide,
    uniforms: { ...wind.uniforms, ...uniforms },
    vertexShader: /* glsl */`
      attribute vec4 aLit; attribute vec2 aHang; attribute vec3 aTone;
      varying vec2 vAt; varying vec2 vLit; varying vec3 vTone; varying float vSeed; varying vec3 vW; varying vec3 vN;
      ${WIND_GLSL}
      ${WAKE_GLSL}
      void main() {
        vAt = uv; vTone = aTone; vSeed = aHang.y;
        vec4 w = modelMatrix * vec4(position, 1.0);
        if (aHang.x > 0.0) { // a hung lantern swings under its hook
          vec3 air = valleyWind(w.xyz, uWindTime);
          w.xz += (air.xz * 0.05 + 0.03 * sin(uWindTime * 4.3 + aHang.y * 40.0)) * aHang.x;
        }
        float swell = 1.0 + 0.05 * sin(uWindTime * (4.4 + aHang.y * 3.0) + aHang.y * 40.0);
        vLit = vec2((aLit.x + aLit.y * festival(aLit.z)) * swell, aLit.w);
        vW = w.xyz; vN = mat3(modelMatrix) * normal;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: /* glsl */`
      varying vec2 vAt; varying vec2 vLit; varying vec3 vTone; varying float vSeed; varying vec3 vW; varying vec3 vN;
      ${SKY_GLSL}
      ${AIR_GLSL}
      ${DIAGNOSTIC_GLSL}
      ${ROOM_GLSL}
      void main() {
        vec3 n = normalize(vN);
        vec3 toEye = normalize(cameraPosition - vW);
        vec3 color;
        if (vLit.y < 0.5 || vLit.y > 1.5) {
          color = livedIn(vAt, vTone.yz, vSeed, vTone.x, vLit.x, vLit.y, n, toEye, skyAmbient(n));
        } else {
          if (vLit.x < 0.02) discard; // a sky lantern that nobody has lit yet
          float rib = abs(fract(vAt.y * 11.0) - 0.5);
          float fine = clamp(1.0 - fwidth(vAt.y * 11.0) * 1.6, 0.0, 1.0);
          float shade = mix(0.86, mix(1.0, 0.45, smoothstep(0.33, 0.48, rib)), fine);
          float face = abs(dot(n, toEye));
          float near = 0.2 / (0.2 + (vAt.y - 0.4) * (vAt.y - 0.4));
          float collar = smoothstep(0.0, 0.07, vAt.y) * smoothstep(1.0, 0.93, vAt.y);
          color = mix(vec3(0.72, 0.24, 0.055), vec3(1.0, 0.5, 0.15), near * face) * near * mix(0.5, 1.0, face) * shade * vLit.x * 1.35;
          color *= mix(vec3(1.0), vec3(1.0, 0.67, 0.37), vTone.x); // from #ffbf70 to #ff9f45
          color = (color + skyAmbient(n) * vec3(0.42, 0.36, 0.28)) * mix(0.08, 1.0, collar);
        }
        // Lit paper carries through mist better than dark walls do.
        float haze = townHaze(cameraPosition, vW);
        color = color * pow(max(1.0 - haze, 0.0), 0.65) + valleyAir(-toEye) * haze * 0.65;
        gl_FragColor = vec4(diagnose(color, n), 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
}

function haloMaterial(wind, uniforms) {
  return new THREE.ShaderMaterial({
    name: 'town-lamp-halos',
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide, // the river mirror turns the winding round
    uniforms: { ...wind.uniforms, ...uniforms },
    vertexShader: /* glsl */`
      attribute vec4 corner; attribute vec3 light;
      uniform float uWindTime;
      varying vec2 vAt; varying float vPower;
      ${WAKE_GLSL}
      ${SKY_GLSL}
      ${AIR_GLSL}
      void main() {
        vec3 w = (modelMatrix * vec4(position, 1.0)).xyz;
        float haze = townHaze(cameraPosition, w);
        float swell = 1.0 + 0.06 * sin(uWindTime * (4.4 + corner.w * 3.0) + corner.w * 40.0);
        float awake = festival(light.z);
        vPower = (light.x + light.y * awake) * swell * pow(max(1.0 - haze, 0.0), 0.6);
        // Only the camera of the river mirror stands under the water. There the festival lights gain strength for the ripples:
        // 1.6 times on the banks (tier 0) and 2 times on the hillside and at the pagoda, which wake later. The quiet dusk keeps its light.
        if (cameraPosition.y < ${(WATER_Y - 0.2).toFixed(3)}) vPower *= mix(1.0, light.z < 0.35 ? 1.6 : 2.0, awake);
        vAt = corner.xy;
        vec4 view = viewMatrix * vec4(w, 1.0);
        view.xy += corner.xy * corner.z * (1.0 + haze * 0.7); // mist spreads the light
        view.xyz *= 1.0 - 0.6 / max(length(view.xyz), 2.0);
        gl_Position = projectionMatrix * view;
      }`,
    fragmentShader: /* glsl */`
      varying vec2 vAt; varying float vPower;
      ${SKY_GLSL}
      ${DIAGNOSTIC_GLSL}
      void main() {
        #if VIEW_MODE > 0
          discard;
        #endif
        float r2 = dot(vAt, vAt);
        float edge = max(0.0, 1.0 - r2);
        float core = edge * edge / (1.0 + 14.0 * r2);
        gl_FragColor = vec4(mix(vec3(${EMBER.r}, ${EMBER.g}, ${EMBER.b}), vec3(1.0, 0.62, 0.26), core) * core * vPower, 1.0);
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
 * @param {(x: number, z: number) => number} options.terrainHeightFn
 * @param {(x: number, z: number) => { out: number }} options.riverAtFn out: metres from the water edge, negative in the water
 * @param {WindField} [options.windField] the shared valley wind. Without it the town runs its own clock
 */
export function createValleySettlement({ textures, terrainHeightFn, riverAtFn, windField }) {
  const wind = windField ?? new WindField();
  const group = new THREE.Group();
  group.name = 'valley-settlement';
  const lib = acquireMaterials(textures);
  const uniforms = { uAscent: { value: 0 }, uFlame: { value: 1 } };
  const kit = {
    timber: new Mesher(3101), tiles: new Mesher(3102), stone: new Mesher(3103), plaster: new Mesher(3106), garden: new Mesher(3107),
    lit: new Lit(3104), halos: new Halos(), rooms: new Mesher(22325).next,
    lamps: [], beds: [], pathLamps: [], facade: { bays: 0, lit: 0, wall: 0, glow: 0 },
  };
  const land = drawnGround(terrainHeightFn);
  const ground = (x, z) => Math.max(land(x, z), spurHeight(x, z));
  const triangles = { nearRow: 0, middleSlope: 0, landmark: 0 };
  const counted = () => (kit.timber.i.length + kit.tiles.i.length + kit.stone.i.length + kit.plaster.i.length + kit.garden.i.length + kit.lit.mesher.i.length) / 3;
  const measure = (tier, build) => { const before = counted(); build(); triangles[tier] += counted() - before; };

  /** The water edge at this z. side: 1 for the right bank, -1 for the left bank. inland points away from the water. */
  const shore = (z, side) => {
    let middle = 0;
    let best = Infinity;
    for (let x = -60; x <= 80; x += 1) { const { out } = riverAtFn(x, z); if (out < best) { best = out; middle = x; } }
    let [wet, dry] = [middle, middle];
    while (riverAtFn(dry, z).out < 0) dry += side;
    for (let k = 0; k < 24; k++) { const x = (wet + dry) / 2; if (riverAtFn(x, z).out < 0) wet = x; else dry = x; }
    const e = 0.4;
    const inland = V(riverAtFn(dry + e, z).out - riverAtFn(dry - e, z).out, 0, riverAtFn(dry, z + e).out - riverAtFn(dry, z - e).out).normalize();
    return { x: dry, z, inland };
  };
  const toCrest = (x, z) => V(CREST.x - x, 0, CREST.z - z).normalize();
  const yawOf = (v) => Math.atan2(v.x, v.z);
  /** Which side wall of a house the bridge sees. */
  const eyeSide = (x, z, yaw) => Math.sign(toCrest(x, z).dot(V(Math.cos(yaw), 0, -Math.sin(yaw)))) || 1;
  /** Highest and lowest ground under a footprint. */
  const footing = (x, z, r) => {
    let [high, low] = [-Infinity, Infinity];
    for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) { const y = ground(x + (i / 2) * r, z + (j / 2) * r); high = Math.max(high, y); low = Math.min(low, y); }
    return { high, low };
  };
  const raise = (M, u, y, o) => M.clone().multiply(new THREE.Matrix4().makeTranslation(u, y, o));
  const houses = [];
  const launch = {};
  const [PIER_RIGHT, PIER_LEFT] = [-49.2, -65];

  // The ways come first, because walls and beds leave room for them.
  const pierFoot = (z, side) => { const e = shore(z, side); return [e.x + e.inland.x * 0.8, z + e.inland.z * 0.8]; };
  const ways = [
    ...WAYS,
    { name: 'pier steps, right', tier: 0, order: [0, 0.1], points: [pierFoot(PIER_RIGHT, 1), [49.4, -50]] },
    { name: 'pier steps, left', tier: 0, order: [0, 0.1], points: [pierFoot(PIER_LEFT, -1), [-0.8, -64.6]] },
  ].map((way) => ({ ...way, line: wayPoints(way.points, ground, STEP_RUN) }));
  const steps = ways.flatMap(({ line }) => line);
  /** True where a way passes within r metres. */
  const onWay = (x, z, r = 1.6) => steps.some((p) => (p.x - x) ** 2 + (p.z - z) ** 2 < r * r);

  /** A wall that closes the gap between two neighbours on the bank. */
  const closeGap = (a, b, skin) => {
    const dir = V(b.x - a.x, 0, b.z - a.z);
    const distance = dir.length();
    dir.divideScalar(distance);
    const [from, to] = [a.w / 2 + 0.1, distance - b.w / 2 - 0.1];
    if (to - from < 0.9) return;
    const pieces = Math.max(1, Math.round((to - from) / 2.6));
    const points = Array.from({ length: pieces + 1 }, (_, k) => { const p = V(a.x, 0, a.z).addScaledVector(dir, lerp(from, to, k / pieces)); return p.setY(Math.max(ground(p.x, p.z) + 0.1, WATER_Y + 1)); });
    gardenWall(kit, points, { skin, h: 1.7, open: (x, z) => onWay(x, z, 2) });
  };

  /* ---------- tier 1: both banks ---------- */
  const bank = (rows, side) => {
    const placed = rows.map((row, k) => {
      const edge = shore(row.z, side);
      const inland = row.d / 2 + (side > 0 ? 0.5 : 1.1) + (row.back ?? 0);
      const [x, z] = [edge.x + edge.inland.x * inland, edge.z + edge.inland.z * inland];
      // The fronts look at the water. The left houses turn upstream, because from the bridge their water side is edge-on.
      const face = edge.inland.clone().multiplyScalar(side > 0 ? -0.85 : -0.5).addScaledVector(toCrest(x, z), side > 0 ? 0.4 : 0.8).normalize();
      const yaw = yawOf(face) + (row.turn ?? (kit.timber.next() - 0.5) * 0.16);
      const y = row.kind === 'funaya' ? WATER_Y + 1.15 : Math.max(WATER_Y + 1.9 + row.lift, footing(x, z, row.d * 0.4).high + 0.2);
      const order = (side > 0 ? 0.05 : 0.12) + (k / rows.length) * 0.75;
      const place = { ...row, x, y, z, yaw, tier: 0, order, fine: true, eyeSide: eyeSide(x, z, yaw), side };
      const M = BUILD[row.kind](kit, place);
      // Stone footing under the floor. The houses for guests have a deck over the water, and a storehouse has steps down to the boats.
      terrace(kit, raise(M, 0, -0.04, 0), row.w / 2 + 0.25, row.d / 2 + 0.2, WATER_Y - 0.8, { size: 0.75 });
      if (row.kind === 'teahouse') waterDeck(kit, M, place, side > 0 ? 2.7 : 1.9);
      if (row.deck) waterDeck(kit, M, place, side > 0 ? row.deck : 1.4);
      if (row.kind === 'kura') for (let q = 0; q < 6; q++) box(kit.stone, M, 0, -0.16 - q * 0.36, row.d / 2 + 0.4 + q * 0.42, 2.2, 0.4, 0.5, PAVING, { stone: true });
      houses.push(place);
      return place;
    });
    for (let k = 1; k < placed.length; k++) closeGap(placed[k - 1], placed[k], k % 3 === 1 ? SKIN.ochre : SKIN.lime);
    return placed;
  };
  /** Low stone wall along the water. */
  const embank = (from, to, side) => {
    let last = null;
    for (let z = from; z >= to; z -= 2.6) {
      const { x, inland } = shore(z, side);
      const p = V(x, 0, z).addScaledVector(inland, 0.35).setY(WATER_Y + 1 + 0.16 * Math.sin(z * 0.7));
      if (last) {
        stoneFace(kit, last, p, WATER_Y - 0.7, inland.clone().negate(), { size: 0.8, batter: 0.16 });
        const back = [last, p].map((q) => q.clone().addScaledVector(inland, 2.4).setY(q.y - 0.1));
        kit.stone.face([last, p, back[1], back[0]], UP, [[0, 0], [2.1, 0], [2.1, 1.2], [0, 1.2]], kit.stone.tone(ROCK, 0.2));
      }
      last = p;
    }
  };
  const jetty = (z, side, reach, options) => {
    const edge = shore(z, side);
    const out = edge.inland.clone().negate().addScaledVector(toCrest(edge.x, z), 0.25).normalize();
    const from = V(edge.x, 0, z).addScaledVector(out, -1);
    return pier(kit, from, from.clone().addScaledVector(out, reach + 1), { tier: 0, ...options });
  };
  measure('nearRow', () => {
    bank(RIGHT_BANK, 1);
    bank(LEFT_BANK, -1);
    embank(-33, -99, 1);
    embank(-50, -97, -1);
    launch.near = [jetty(PIER_RIGHT, 1, 6, { order: 0, boat: 1 })];
    launch.river = [jetty(-73.2, 1, 6.5, { order: 0.5, boat: -1 })];
    // The left piers reach far out, because only there the bridge sees water in front of their lamps.
    jetty(-56, -1, 4.5, { order: 0.02, boat: 1 });
    jetty(PIER_LEFT, -1, 6, { order: 0.3, boat: 1 });
    jetty(-81, -1, 5, { order: 0.6 });

    // Two launch quays on the right bank: before the first house and past the last one.
    for (const [z, list, order] of [[-31.5, launch.near, 0.02], [-96.4, launch.river, 0.82]]) {
      const edge = shore(z, 1);
      const p = V(edge.x, 0, z).addScaledVector(edge.inland, 1.8);
      const M = frameAt(p.x, Math.max(WATER_Y + 1.15, footing(p.x, p.z, 2).high + 0.1), p.z, yawOf(edge.inland.clone().negate()));
      launchPlace(kit, M, 2.8, 2.2, WATER_Y - 0.8, { tier: 0, order, near: list === launch.near });
      list.push(spot(M, 0, 0.1, 0));
    }
  });

  /* ---------- tier 2: terraces ---------- */
  /** One house on its terraces. Returns the two front corners of its upper terrace. */
  const compound = (h, spur) => {
    const range = Math.hypot(h.x - CREST.x, h.z - CREST.z);
    const downhill = spur ? V(0, 0, 1) : V(-1, 0, 0.25).normalize();
    const yaw = yawOf(toCrest(h.x, h.z).multiplyScalar(0.8).addScaledVector(downhill, 0.6)) + (h.turn ?? 0);
    const { high, low } = footing(h.x, h.z, Math.max(h.w, h.d) * 0.5);
    const y = spur ? h.y : lerp(low, high, 0.55) + (h.lift ?? 0.2); // cut into the hill at the back, on a terrace at the front
    const place = { ...h, y, yaw, tier: 1, order: clamp((range - 62) / 110, 0, 1) * 0.86, fine: false, eyeSide: eyeSide(h.x, h.z, yaw) };
    const M = BUILD[h.kind](kit, place);
    // A tall drop is stepped, as hill farmers build it: no single wall is much over 2.4 m.
    const foot = Math.min(low - 1.2, y - 1.6);
    const count = clamp(Math.ceil((y - foot - 1) / 2.4), 1, 3);
    const [halfU, halfO] = [h.w / 2 + 0.9, h.d / 2 + 1.5];
    for (let k = 0; k < count; k++) {
      const drop = k * 2.4;
      terrace(kit, raise(M, (k % 2) * 0.7, -0.04 - drop, 0.4 + k * 0.9), halfU + k * 0.9, halfO + k * 0.9, k === count - 1 ? foot : y - drop - 2.7, { size: 0.95 });
      if (k) for (const s of [-1, 1]) kit.beds.push({ ...spot(M, s * halfU * 0.62, 0, halfO + 0.4 + k * 1.3), y: y - drop + 0.1, low: true });
    }
    houses.push(place);
    // Hedge at the front edge, beside the way in.
    const hedge = kit.garden.next() < 0.5 ? -1 : 1;
    for (let k = 0; k < 3; k++) { const p = spot(M, hedge * (halfU - 0.5 - k * 0.75), 0.25, halfO - 0.1); clump(kit.garden, p.x, p.y, p.z, 0.62, 0.55, LEAF[k % 3], 9); }
    for (const s of [-1, 1]) { const p = spot(M, s * (halfU + 0.3), 0, -h.d * 0.3); kit.beds.push({ x: p.x, y: Math.max(y, ground(p.x, p.z)), z: p.z }); }
    const out = facing(M, 0, 0, 1);
    return { place, M, corners: [-1, 1].map((s) => ({ p: spot(M, s * halfU, 0, halfO + 0.35), out })), back: [-1, 1].map((s) => spot(M, s * (halfU - 0.2), 0, -h.d / 2)) };
  };
  const nearest = (corners, p) => (corners[0].p.distanceToSquared(p) < corners[1].p.distanceToSquared(p) ? corners[0] : corners[1]);
  measure('middleSlope', () => {
    const skins = [SKIN.lime, SKIN.ochre, SKIN.lime, SKIN.brown];
    let turn = 0;
    const join = (list) => list.forEach((b, k) => {
      if (!k) return;
      const a = list[k - 1];
      joinTerraces(kit, nearest(a.corners, b.corners[0].p.clone().lerp(b.corners[1].p, 0.5)), nearest(b.corners, a.corners[0].p.clone().lerp(a.corners[1].p, 0.5)), ground, { open: onWay, skin: skins[turn++ % skins.length] });
    });
    for (const level of [...RIGHT_LEVELS, ...FAR_LEVELS]) {
      const made = level.map((h) => compound(h, false));
      join(made);
      // The last plot at each end closes with a wall that turns back into the hill.
      for (const [end, next] of [[made[0], made[1]], [made.at(-1), made.at(-2)]]) {
        const c = nearest(end.corners, next.corners[0].p) === end.corners[0] ? 1 : 0;
        const [from, to] = [end.corners[c].p.clone().addScaledVector(end.corners[c].out, -0.6), end.back[c]];
        gardenWall(kit, [from, from.clone().lerp(to, 0.5), to], { skin: SKIN.lime, open: (x, z) => onWay(x, z, 1.5) });
      }
    }
    // On the spur each plot stands higher than the last, so its walls climb in steps (nobori-bei).
    const spur = SPUR_HOUSES.map((h) => compound(h, true));
    for (const [a, b] of [[0, 2], [1, 3], [2, 4], [0, 1], [3, 4]]) join([spur[a], spur[b]]);

    /** True if no house stands between this point and the crown of the bridge. */
    kit.inView = (x, y, z) => !houses.some((h) => {
      const [c, s] = [Math.cos(h.yaw), Math.sin(h.yaw)];
      for (let k = 1; k <= 60; k++) { // the last 30 m, in half metres
        const t = (k * 0.5) / Math.hypot(CREST.x - x, CREST.z - z);
        const [dx, dz] = [lerp(x, CREST.x, t) - h.x, lerp(z, CREST.z, t) - h.z];
        const top = h.y + (h.kind === 'teahouse' ? 4.2 : 6);
        if (Math.abs(dx * c - dz * s) < h.w / 2 + 0.4 && Math.abs(dx * s + dz * c) < h.d / 2 + 0.4 && lerp(y, CREST.y, t) < top) return true;
      }
      return false;
    });
    for (const way of ways) pavedWay(kit, way.line, way);
    const gate = (x, z, h) => { const p = steps.reduce((best, q) => (Math.hypot(q.x - x, q.z - z) < Math.hypot(best.x - x, best.z - z) ? q : best)); torii(kit, frameAt(p.x, p.y, p.z, p.yaw), h); };
    gate(-2.6, -114, 3.6); // at the foot of the pagoda stair
    gate(-12, -147, 3.4);
    gate(76.8, -65, 3.2); // under the bell tower
    gate(64.6, -141, 3.2); // before the shrine hall

    // Launch terraces: two on the right slope, the landing under the spur, and the quay at the far bend.
    const quay = (x, z, lift, order, tier) => {
      const { high, low } = footing(x, z, 3);
      const M = frameAt(x, Math.max(high, WATER_Y + 0.8) + lift, z, yawOf(toCrest(x, z)));
      launchPlace(kit, M, 3.6, 2.4, Math.min(low, WATER_Y) - 0.8, { tier, order, count: 11 });
      return spot(M, 0, 0.1, 0);
    };
    launch.hill = [quay(48, -115, 0.6, 0.2, 1), quay(50.5, -138, 0.6, 0.55, 1)];
    launch.far = [quay(shore(-160, 1).x + 1.6, -160, 0.3, 0.05, 2), quay(shore(-175, 1).x + 1.6, -175, 0.3, 0.3, 2)];
    quay(-1.5, -108, 0.3, 0.1, 1);

    // Beds: a pine, a group of clipped shrubs, or a shed with firewood.
    const inHouse = (x, z, room) => houses.some((h) => { const [dx, dz] = [x - h.x, z - h.z]; const [c, s] = [Math.cos(h.yaw), Math.sin(h.yaw)]; return Math.abs(dx * c - dz * s) < h.w / 2 + room && Math.abs(dx * s + dz * c) < h.d / 2 + room; });
    kit.beds.forEach(({ x, y, z, low }, k) => {
      if (onWay(x, z, 2) || inHouse(x, z, 0.35)) return;
      const { garden } = kit;
      if (!low && k % 6 === 2 && !onWay(x, z, 2.8) && !inHouse(x, z, 1.5)) shed(kit, frameAt(x, y, z, yawOf(toCrest(x, z))));
      else if (!low && k % 3 === 0 && !inHouse(x, z, 1)) pine(garden, x, y, z, 2.8 + garden.next() * 1.6);
      else for (let q = 0; q < 2; q++) { const r = 0.55 + garden.next() * 0.45; clump(garden, x + (garden.next() - 0.5) * 1.4, y + r * 0.45, z + (garden.next() - 0.5) * 1.4, r, r * 0.85, LEAF[Math.floor(garden.next() * 3.5)]); }
    });
  });

  /* ---------- tier 3: landmark ---------- */
  measure('landmark', () => pagoda(kit));

  /* ---------- meshes: one for each material ---------- */
  const forestFloor = textures.get('forestFloor');
  const pick = ({ map, normalMap, roughnessMap }) => ({ map, normalMap, roughnessMap });
  const solids = [
    [kit.tiles, solidMaterial('town-kawara', { ...pick(lib.kawara), metalness: 0.1, roughness: 0.62 }, uniforms, { rim: 0.55, bounce: 0.15 }), 'settlement-roofs'],
    [kit.timber, solidMaterial('town-timber', pick(lib.timber), uniforms, { rim: 0.2, bounce: 0.42 }), 'settlement-timber'],
    [kit.plaster, solidMaterial('town-plaster', { normalMap: lib.granite.normalMap, normalScale: new THREE.Vector2(0.22, 0.22), roughness: 0.88 }, uniforms, { rim: 0.12, bounce: 0.5, plaster: true }), 'settlement-plaster'],
    [kit.stone, solidMaterial('town-stone', pick(lib.granite), uniforms, { rim: 0.25, bounce: 0.2 }), 'settlement-stone'],
    [kit.garden, solidMaterial('town-garden', { roughness: 0.9, side: THREE.DoubleSide }, uniforms, { rim: 0.4, bounce: 0.2 }), 'settlement-garden'],
  ];
  for (const [mesher, material, name] of solids) plainDiagnostics(addMesh(group, bakeLamps(material.side === THREE.FrontSide ? dropUnseen(mesher.build()) : mesher.build(), kit.lamps), material, name, { cast: false, receive: false }));
  const spur = dropUnseen(spurGeometry(terrainHeightFn));
  plainDiagnostics(addMesh(group, bakeLamps(spur, kit.lamps), solidMaterial('town-spur', pick(forestFloor), uniforms, { rim: 0.25 }), 'settlement-spur', { cast: false, receive: false }));

  const { trees, hides } = youngCedars(new Mesher(3105).next, { houses, ground, onWay, onLand: (x, z) => riverAtFn(x, z).out > 4 });
  // The needles are cut out by coverage. The blend writes colour as usual and keeps the alpha of the canvas at 1.
  const cutout = {
    map: needleTexture(new Mesher(811).next), side: THREE.DoubleSide, alphaTest: 0.5, alphaToCoverage: true, blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor, blendDst: THREE.ZeroFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
  };
  const wood = addMesh(group, slopeTrees(trees, hides), solidMaterial('town-spur-cedars', { roughness: 0.95, ...cutout }, uniforms, { rim: 0.35, glow: false }), 'settlement-spur-cedars', { cast: false, receive: false });
  const normals = new THREE.MeshStandardMaterial(cutout);
  normals.onBeforeCompile = (shader) => { shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', '#include <opaque_fragment>\ngl_FragColor.rgb = normal * 0.5 + 0.5;'); };
  wood.userData.diagnosticMaterials = { white: new THREE.MeshStandardMaterial({ color: 0xc8c8c8, roughness: 1, ...cutout }), normals };

  withDiagnostics(addMesh(group, kit.lit.build(), litMaterial(wind, uniforms), 'settlement-paper-light', { cast: false, receive: false }));
  const halos = withDiagnostics(addMesh(group, kit.halos.build(), haloMaterial(wind, uniforms), 'settlement-halos', { cast: false, receive: false }));
  halos.frustumCulled = false; // the shader widens each point
  halos.renderOrder = 3; // after the river (2), which would paint over them, and before the mist (6)
  // Every mesh stays on layer 0, so the river mirror shows each front, pier lamp and terrace.
  const meshes = [...group.children];

  /* ---------- places for the other systems ---------- */
  /** source: the entry of LAUNCH_SOURCES to move here. launches: the two ends of the crowd. x, y, z: the first of them. */
  const neighborhood = (name, source, launches, start) => ({
    name, source, start, launches, x: launches[0].x, y: launches[0].y, z: launches[0].z, centre: launches[0].clone().lerp(launches[1], 0.5),
  });
  const neighborhoods = [
    neighborhood('nearShore', 'outer river bend', launch.near, WAKE[0][0]),
    neighborhood('riverbank', 'riverbank launch basin', launch.river, wakeAt(0, 0.5)),
    neighborhood('hillside', 'wooded hillside terrace', launch.hill, WAKE[1][0]),
    neighborhood('farBend', 'far river bend', launch.far, WAKE[2][0]),
  ];

  /*
   * What must stay free of forest. Each building gets two small circles along its length, and nothing more, so that cedars and
   * mountain cherries can stand between the plots and behind them. tallOnly marks ways, garden walls and open lanes: ferns and small
   * rocks may stay, only trees keep out, and a tree in front of them stays too.
   */
  const footprints = houses.flatMap((h) => {
    const [long, deep] = [Math.max(h.w, h.d), Math.min(h.w, h.d)];
    const along = h.w >= h.d ? V(Math.cos(h.yaw), 0, -Math.sin(h.yaw)) : V(Math.sin(h.yaw), 0, Math.cos(h.yaw));
    const off = Math.max(0.6, (long - deep) / 2);
    return [-1, 1].map((s) => ({ x: h.x + along.x * off * s, z: h.z + along.z * off * s, radius: deep / 2 + 0.5 }));
  });
  const keepClear = [
    ...footprints,
    ...neighborhoods.flatMap(({ launches }) => launches.map((p) => ({ x: p.x, z: p.z, radius: 4.4 }))),
    ...ways.flatMap(({ line }) => line.filter((_, k) => k % 4 === 0).map(({ x, z }) => ({ x, z, radius: 0.7, tallOnly: true }))),
    ...kit.beds.filter((_, k) => k % 2 === 0).map(({ x, z }) => ({ x, z, radius: 0.4, tallOnly: true })),
    // The spur has its own trees. A forest tree here would stand on the buried valley floor and stick out of the rock.
    ...CREST_LINE.map(([x, z, height, half]) => ({ x, z, radius: half + 5 + height * 0.62 })),
    { x: PAGODA.x, z: PAGODA.z, radius: 24 },
  ];
  // Open lanes from the bridge to each building, up to LANE_END. Past that the forest itself keeps its crowns below each footprint.
  // A lane ends where the view line already passes over the crowns.
  const LANE_END = 74;
  const CROWN = 20;
  const lanes = [...houses.map((h) => ({ x: h.x, y: h.y + 1, z: h.z, half: Math.max(h.w, h.d) / 2 - 0.4 })), { ...PAGODA, half: PAGODA.half + 1.4 }];
  for (const { x, y, z, half } of lanes) {
    const range = Math.hypot(x - CREST.x, z - CREST.z);
    for (let r = 14; r < Math.min(range - 6, LANE_END);) {
      const t = r / range;
      const radius = 1.6 + half * t;
      const open = { x: lerp(CREST.x, x, t), z: lerp(CREST.z, z, t), radius, tallOnly: true };
      if (riverAtFn(open.x, open.z).out > -radius - 4 && lerp(CREST.y, y, t) < terrainHeightFn(open.x, open.z) + CROWN && !keepClear.some((c) => Math.hypot(c.x - open.x, c.z - open.z) + radius * 0.6 < c.radius)) keepClear.push(open);
      r += radius * 1.1;
    }
  }

  const pagodaPosition = V(PAGODA.x, PAGODA.y, PAGODA.z);
  return {
    group,
    neighborhoods,
    keepClear,
    /** The foot of the tower. Its spire ends 23.5 m above this. */
    pagodaPosition,

    update(dt, time) {
      if (!windField) wind.update(time);
      uniforms.uFlame.value = 1 + (flicker(time, 11) - 1) * 0.3; // many flames together flicker less than one
    },

    /** 0 is the quiet evening town. By 0.4 the river row is lit, by 0.72 the terraces and by 1 the pagoda. */
    setAscentPhase(p) { uniforms.uAscent.value = clamp(Number.isFinite(p) ? p : 0, 0, 1); },

    getStats() {
      const size = (mesh) => (mesh.geometry.index.count / 3) * (mesh.isInstancedMesh ? mesh.count : 1);
      const kinds = {};
      for (const { kind } of houses) kinds[kind] = (kinds[kind] ?? 0) + 1;
      return {
        drawCalls: meshes.length,
        triangles: meshes.reduce((sum, mesh) => sum + size(mesh), 0),
        parts: Object.fromEntries(meshes.map((mesh) => [mesh.name, size(mesh)])),
        tiers: { ...triangles },
        houses: { rightBank: RIGHT_BANK.length, leftBank: LEFT_BANK.length, rightSlope: [...RIGHT_LEVELS, ...FAR_LEVELS].flat().length, spur: SPUR_HOUSES.length },
        kinds,
        /** Share of the window bays that are lit, and share of the wall area that glows, on the front and the side that the bridge sees. */
        litBays: kit.facade.lit / kit.facade.bays,
        litWall: kit.facade.glow / kit.facade.wall,
        places: houses.map(({ kind, x, y, z, w, d, yaw, tier }) => ({ kind, x, y, z, w, d, yaw, tier })),
        ways: ways.map(({ name, line }) => ({ name, length: line.length * STEP_RUN, line })),
        pathLamps: kit.pathLamps,
        spurTrees: trees.length,
        lamps: kit.lamps.length,
        pointLights: 0,
        ascentPhase: uniforms.uAscent.value,
      };
    },

    dispose() {
      group.removeFromParent();
      for (const mesh of meshes) {
        mesh.geometry.dispose();
        for (const material of [mesh.material, ...Object.values(mesh.userData.diagnosticMaterials)]) material.dispose();
        if (mesh.isInstancedMesh) mesh.dispose();
      }
      cutout.map.dispose();
      lib.release();
    },
  };
}
