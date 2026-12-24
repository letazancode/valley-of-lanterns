import * as THREE from 'three';
import { ConvexGeometry } from 'three/addons/geometries/ConvexGeometry.js';
import { createGranite } from '../materials/surfaceMaterials.js';
import { DIAGNOSTIC_GLSL, SKY_GLSL, addLanternGloss, clearGlow, flicker, setGlow, standPost, withDiagnostics } from '../shaders/Atmosphere.js';
import { WindField } from '../world/WindField.js';
import { fbm } from '../world/layout.js';
import { random } from './geometry.js';
import {
  Mesher, Site, acquireMaterials, addInstances, addMesh, circle, disposeTree, eaveEndGeometry, flameGeometry, kawaraWrap, onigawaraGeometry,
  rect, ridgeOutline, tilePanel, windMesh,
} from './TempleHaiden.js';

/**
 * The shrine-approach alley round the trailhead, and the stairs and gate behind the spawn.
 * ValleySettlement.js builds the town down the valley. includeLegacyVillages brings back the three older villages in its place.
 * All geometry is in world metres, so leave the group at the origin. +X is right and -Z is forward from the trailhead.
 * The lane stays open from x = -2.1 to 2.1. Behind the spawn the ground climbs 3.4 m in 3.5 m, and the stairs follow it.
 */

const V = (x, y, z) => new THREE.Vector3(x, y, z);
const { lerp, clamp, smoothstep } = THREE.MathUtils;
const translate = (x, y, z) => new THREE.Matrix4().makeTranslation(x, y, z);

const BOARD = 1.04; // the timber tile is four boards wide
const GRAIN = 1.6;
const LANE_Y = 2.4;
const EMBER = new THREE.Color(1, 0.43, 0.11); // 2400 K, scene linear

// Vertex tints over the shared textures.
const SOOT = [0.2, 0.175, 0.165]; // yaki-sugi: charred cedar boards
const SILVER = [0.5, 0.485, 0.47]; // cedar that rain has bleached
const FRAME = [0.33, 0.27, 0.225];
const SLAT = [0.24, 0.185, 0.15];
const ROCK = [0.82, 0.82, 0.8];
const BASALT = [0.5, 0.54, 0.6];
const BAMBOO = [0.62, 0.5, 0.3];
const COPPER = [0.3, 0.17, 0.1];
const VERDIGRIS = [0.1, 0.24, 0.2];
const INDIGO = [0.028, 0.05, 0.15];
const RED = [0.55, 0.03, 0.022];
const SLATE = [0.66, 0.86, 1.14]; // dressed andesite of the steps
const WORN = [1.4, 1.28, 1.08]; // where feet and rain rub it pale

/** What a stone is, for aMason.x of the granite: field stone of the walls, carved tuff of the wayside shrine, beds of the hill. 0 is plain granite. */
const FIELD = 1;
const TUFF = 2;
const BEDROCK = 3;

/** Walls stand at |x| = 2.85 and 2.9. Local x runs along the front, z points into the lane. */
const LEFT = { x: -2.85, z: 5.05, yaw: Math.PI / 2, length: 4.5, depth: 2.75, storeys: 2, bays: ['shutter', 'entry', 'koshi'] };
const RIGHT = { x: 2.9, z: -0.75, yaw: -Math.PI / 2, length: 4.65, depth: 2.6, storeys: 1, bays: ['koshi', 'koshi', 'shutter'] };

/** The first flight, its landing and the flight that turns away into the mist. */
export const ALLEY_STAIRS = { z0: 4.5, run: 0.21, rise: 0.2, count: 17, half: 0.95, y0: LANE_Y };
const LANDING = { y: LANE_Y + ALLEY_STAIRS.count * ALLEY_STAIRS.rise, z0: ALLEY_STAIRS.z0 + ALLEY_STAIRS.count * ALLEY_STAIRS.run, z1: 9.2, x0: -0.6, x1: 2.9 };
const GATE_Z = LANDING.z0 + 0.3;
const WALL_Z = 5.55;
const WALLS = [[-3.55, -ALLEY_STAIRS.half - 0.27], [ALLEY_STAIRS.half + 0.27, 3.15]]; // x from and to, left and right of the stairs
const HOKORA_X = -2.02;

/**
 * x, z: the middle. face: the direction the fronts look, as [x, z]. start: the ascent phase that wakes this village.
 * source: the entry of LAUNCH_SOURCES to move here. The hillside one starts behind a ridge at x = -88, where the cedars hide any house.
 * houses: [along, uphill, width, depth, wall height, roof]. launch: where families send their lanterns up, [along, uphill].
 */
export const NEIGHBORHOODS = [
  {
    name: 'riverbank village', source: 'riverbank launch basin', x: 52, z: -76, face: [-0.86, 0.51], start: 0.02,
    houses: [[-11, -3, 7, 5, 2.7, 'kirizuma'], [-2, -4, 8.5, 5.4, 2.8, 'irimoya'], [8, -3, 6.4, 4.8, 2.6, 'kirizuma'], [-7, 5, 6.6, 5, 4.4, 'kirizuma'], [3, 5, 7.6, 5.2, 2.8, 'irimoya'], [12, 6, 6, 4.6, 2.6, 'kirizuma']],
    launch: [[-13, -8], [13, -8]],
  },
  {
    name: 'hillside shrine terrace', source: 'wooded hillside terrace', x: 60, z: -138, face: [-0.82, 0.57], start: 0.32,
    houses: [[0, 2, 11, 7, 3.6, 'irimoya'], [-12, -2, 7, 5, 2.7, 'kirizuma'], [12, -1, 7.4, 5, 2.7, 'irimoya'], [-6, -8, 6.4, 4.6, 2.6, 'kirizuma'], [7, -9, 6.8, 4.8, 4.2, 'kirizuma']],
    torii: [0, -7], launch: [[-14, -10], [14, -10]],
  },
  {
    name: 'far bend village', source: 'far river bend', x: 58, z: -222, face: [-0.6, 0.8], start: 0.6,
    houses: [[-15, -4, 9, 6, 3, 'kirizuma'], [-3, -5, 11, 7, 3.2, 'irimoya'], [10, -4, 8.5, 6, 3, 'kirizuma'], [-9, 6, 9, 6, 5, 'irimoya'], [5, 7, 8.5, 6, 3, 'kirizuma'], [17, 6, 8, 6, 3, 'kirizuma']],
    torii: [4, -12], launch: [[-18, -10], [18, -10]],
  },
];

/** Metres to the side of and uphill from the middle of a village, as world x, z. */
function villagePoint({ x, z, face }, along, uphill) {
  const l = Math.hypot(...face);
  const [fx, fz] = [face[0] / l, face[1] / l];
  return [x + fz * along - fx * uphill, z - fx * along - fz * uphill];
}

/**
 * True where the forest, undergrowth and loose rocks must not grow. It is a plain function of place, so the scatter can use it before
 * the alley exists. tall: also keep the space between each village and the visitor free of trees. legacyVillages: match includeLegacyVillages.
 */
export function alleyKeepOut(x, z, margin = 0, tall = false, legacyVillages = false) {
  const inside = (x0, x1, z0, z1) => x > x0 - margin && x < x1 + margin && z > z0 - margin && z < z1 + margin;
  if (inside(-5.75, -2.3, 0.4, 5.3) || inside(2.35, 5.6, -0.9, 4.1)) return true;
  if (inside(-3.7, 3.3, 4.4, 7.4) || inside(-1.4, 3.2, 7.4, 9.4) || inside(0.9, 3.8, 9.2, 14)) return true;
  return legacyVillages && NEIGHBORHOODS.some((place) => {
    const l = Math.hypot(...place.face);
    const dx = x - place.x;
    const dz = z - place.z;
    const out = (dx * place.face[0] + dz * place.face[1]) / l;
    const along = (dx * place.face[1] - dz * place.face[0]) / l;
    return Math.abs(along) < 20 + margin && out > -11 - margin && out < (tall ? 34 : 13) + margin;
  });
}

/* ================================================================== */
/* Building kit                                                       */
/* ================================================================== */

/** Axes of one front: u along the wall, y up, o out from the wall. */
class Frame {
  constructor(x, y, z, yaw) { this.matrix = new THREE.Matrix4().makeRotationY(yaw).setPosition(x, y, z); }
  at(u, y, o) { return V(u, y, o).applyMatrix4(this.matrix); }
  out(u = 0, y = 0, o = 1) { return V(u, y, o).transformDirection(this.matrix); }
  box(mesher, u, y, o, w, h, d, options = {}) { mesher.box([u, y, o], [w, h, d], { matrix: this.matrix, chamfer: 0, ...options }); }
}

/** Lit paper. pane holds the light level and the place on the sheet in metres. */
class Panes {
  constructor(seed) { this.mesher = new Mesher(seed); this.pane = []; }

  sheet(frame, u0, u1, y0, y1, o, power) {
    const n = frame.out();
    const slide = this.mesher.next();
    this.mesher.grid(5, 5, (r, c) => {
      const u = lerp(u0, u1, c / 5);
      const y = lerp(y0, y1, r / 5);
      // The lamp stands on the floor behind the middle of the sheet.
      const d = Math.hypot((u - (u0 + u1) / 2) * 0.9, y - lerp(y0, y1, 0.3));
      this.pane.push(power * clamp(1.08 / (0.92 + d * d * 1.1), 0.25, 1.1), u - u0, y - y0);
      return [frame.at(u, y, o), n, slide + u / 1.1, y / 1.1, [1, 1, 1]];
    });
  }

  build() {
    const geometry = this.mesher.build();
    geometry.setAttribute('pane', new THREE.Float32BufferAttribute(this.pane, 3));
    return geometry;
  }
}

/** Parts that the wind moves. anchor is the pivot and a phase. extra is free for each mesh. */
class Hanging {
  constructor(seed, size) { this.mesher = new Mesher(seed); this.anchor = []; this.extra = []; this.size = size; }

  /** Runs build(mesher), then gives each new vertex its pivot and extra values. */
  add(pivot, phase, extra, build) {
    const start = this.mesher.count;
    build(this.mesher);
    const p = V(0, 0, 0);
    for (let k = start; k < this.mesher.count; k++) {
      p.fromArray(this.mesher.p, k * 3);
      const at = typeof pivot === 'function' ? pivot(p) : pivot;
      this.anchor.push(at.x, at.y, at.z, phase);
      this.extra.push(...extra(p, k - start));
    }
  }

  build() {
    const geometry = this.mesher.build();
    geometry.setAttribute('anchor', new THREE.Float32BufferAttribute(this.anchor, 4));
    geometry.setAttribute('extra', new THREE.Float32BufferAttribute(this.extra, this.size));
    return geometry;
  }
}

/** Light that lies on the ground. shape: x bars across the patch (0 is a round pool), y strength, z seed. */
class Spill {
  constructor() { this.p = []; this.uv = []; this.shape = []; this.i = []; }

  /** place(a, b) maps 0..1 across and 0..1 away from the light to the world. */
  patch(place, bars, power, seed, n = 6) {
    const base = this.p.length / 3;
    for (let r = 0; r <= n; r++) for (let c = 0; c <= n; c++) {
      this.p.push(...place(c / n, r / n));
      this.uv.push(c / n, r / n);
      this.shape.push(bars, power, seed);
      if (r < n && c < n) { const a = base + r * (n + 1) + c; this.i.push(a, a + 1, a + n + 1, a + 1, a + n + 2, a + n + 1); }
    }
  }

  build() {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    geometry.setAttribute('shape', new THREE.Float32BufferAttribute(this.shape, 3));
    geometry.setIndex(this.i);
    return geometry;
  }
}

const mapTile = (across, along) => [across / BOARD, along / GRAIN];

/** Flat boarding with the grain upright. points are [across, y]. */
function boarding(mesher, points, place, normal, color) {
  const slide = mesher.next();
  mesher.face(points.map(([a, y]) => place(a, y)), normal, points.map(([a, y]) => mapTile(a, y + slide)), mesher.tone(color, 0.08));
}

/** One tiled slope with its rafters, boards and eave. rise(d) is the height at the level distance d in from the eave. */
function slope({ timber, tiles, ends }, frame, { u0, u1, eave, depth, rise, sign = 1, soffit = depth, rafters = true }) {
  tilePanel(tiles, ends, { point: (s, d) => frame.at(s, rise(d), sign * (eave - d)), depth, range: () => [u0, u1], columns: 20 });
  const under = (u, d, drop) => frame.at(u, rise(d) - drop, sign * (eave - d));
  const down = frame.out(0, -1, 0);
  timber.face([under(u0, 0.02, 0.05), under(u1, 0.02, 0.05), under(u1, soffit, 0.05), under(u0, soffit, 0.05)], down,
    [mapTile(0, 0), mapTile(0, u1 - u0), mapTile(soffit, u1 - u0), mapTile(soffit, 0)], SLAT);
  timber.beam(under(u0, 0.03, 0.035), under(u1, 0.03, 0.035), 0.05, 0.07, { color: FRAME, chamfer: 0.006 });
  if (!rafters) return;
  const count = Math.round((u1 - u0) / 0.3);
  for (let k = 0; k <= count; k++) {
    const u = lerp(u0 + 0.06, u1 - 0.06, k / count);
    timber.beam(under(u, Math.min(soffit, 0.95), 0.09), under(u, 0.07, 0.09), 0.045, 0.07, { color: FRAME, chamfer: 0 });
  }
}

/** Ridge with ogre tiles, and the capped verges at both ends. */
function ridgeAndVerges({ timber, tiles }, frame, { u0, u1, ridgeY, ridgeO, slopes, ogre = 0.4 }) {
  const path = Array.from({ length: 9 }, (_, k) => { const t = k / 8; return frame.at(lerp(u0 - 0.03, u1 + 0.03, t), ridgeY + 0.02 + 0.05 * (2 * t - 1) ** 4, ridgeO); });
  tiles.sweep(path, ridgeOutline(0.25, 0.2, 3, 0.07), { uv: kawaraWrap });
  for (const s of [-1, 1]) {
    const u = s < 0 ? u0 : u1;
    const turn = new THREE.Matrix4().makeRotationY((s * Math.PI) / 2).scale(V(ogre, ogre, ogre)).setPosition(u + s * 0.03, ridgeY - 0.06, ridgeO);
    tiles.add(onigawaraGeometry(), { matrix: turn.premultiply(frame.matrix), uv: (p) => [0.12 + p.x * 0.1, 0.12 + p.y * 0.1] });
    for (const { eave, depth, rise, sign } of slopes) {
      const edge = (d, drop) => frame.at(u - s * 0.05, rise(d) - drop, sign * (eave - d));
      const line = (drop, from = 0.03) => Array.from({ length: 7 }, (_, k) => edge(lerp(from, depth, k / 6), drop));
      tiles.sweep(line(-0.03), ridgeOutline(0.17, 0.05, 1, 0.055), { uv: kawaraWrap });
      timber.sweep(line(0.12), rect(0.045, 0.2), { color: FRAME, jitter: 0.1 }); // bargeboard
    }
  }
}

/* ================================================================== */
/* Town houses                                                        */
/* ================================================================== */

const PLINTH = 0.26;
const HEAD = 2.1;
const PLATE = 2.5;

/** A lattice bay: charred boards below, close upright slats above and lit paper behind. */
function koshiBay(parts, frame, a, b) {
  const { timber, panes, spill } = parts;
  const low = 0.86;
  for (let u = a; u < b - 0.05; u += 0.17) {
    const w = Math.min(0.17, b - u);
    frame.box(timber, u + w / 2, (PLINTH + low) / 2, 0.012, w - 0.006, low - PLINTH - 0.1, 0.03, { color: SOOT, chamfer: 0.003, jitter: 0.22 });
  }
  const m = (a + b) / 2;
  frame.box(timber, m, low, 0.05, b - a, 0.075, 0.16, { color: FRAME, chamfer: 0.006 });
  frame.box(timber, m, HEAD, 0.05, b - a, 0.08, 0.16, { color: FRAME, chamfer: 0.006 });
  const slats = Math.round((b - a) / 0.066);
  for (let k = 0; k <= slats; k++) {
    // Each third slat is a full-depth parent. The two between it are finer.
    const parent = k % 3 === 0;
    frame.box(timber, lerp(a + 0.015, b - 0.015, k / slats), (low + HEAD) / 2, 0.095, parent ? 0.03 : 0.02, HEAD - low - 0.07, parent ? 0.05 : 0.032, { color: SLAT, jitter: 0.16 });
  }
  for (const y of [1.2, 1.62]) frame.box(timber, m, y, 0.068, b - a, 0.028, 0.02, { color: SLAT });
  panes.sheet(frame, a, b, low + 0.03, HEAD - 0.03, -0.03, 1);
  // Bars of light fan out from the slats and soften as they cross the lane.
  spill.patch((s, t) => {
    const p = frame.at(m + (s - 0.5) * (b - a) * (1 + t * 0.75), 0, 0.3 + t * 2.2);
    return [p.x, parts.ground(p.x, p.z) + 0.026, p.z];
  }, 11, 0.165, a);
}

/** The way in: split curtain, a set-back paper door and a shoe stone. */
function entryBay(parts, frame, a, b) {
  const { timber, stone, panes, spill, cloth } = parts;
  const m = (a + b) / 2;
  const back = -0.42;
  for (const u of [a + 0.03, b - 0.03]) frame.box(timber, u, (PLINTH + HEAD) / 2, back / 2, 0.05, HEAD - PLINTH, -back + 0.06, { color: SOOT });
  frame.box(timber, m, HEAD, back / 2 + 0.04, b - a, 0.09, 0.52, { color: FRAME });
  frame.box(timber, m, PLINTH + 0.05, back / 2, b - a, 0.1, 0.5, { color: SILVER, chamfer: 0.01 });
  // Two sliding doors: a board foot, then paper behind a light grid.
  for (const [u0, u1, o] of [[a + 0.06, m + 0.02, back], [m - 0.02, b - 0.06, back - 0.05]]) {
    const w = u1 - u0;
    const c = (u0 + u1) / 2;
    frame.box(timber, c, 0.56, o, w, 0.42, 0.03, { color: SLAT });
    for (const u of [u0 + 0.02, u1 - 0.02]) frame.box(timber, u, 1.2, o + 0.01, 0.04, 1.72, 0.04, { color: SLAT });
    for (const f of [1 / 3, 2 / 3]) frame.box(timber, lerp(u0, u1, f), 1.42, o + 0.012, 0.014, 1.3, 0.016, { color: SLAT });
    for (const y of [0.78, 1.1, 1.42, 1.74, 2.04]) frame.box(timber, c, y, o + 0.012, w, 0.016, 0.016, { color: SLAT });
    panes.sheet(frame, u0 + 0.03, u1 - 0.03, 0.77, HEAD - 0.05, o + 0.002, 1.05);
  }
  stone.box([m, 0.05, 0.26], [0.98, 0.34, 0.36], { matrix: frame.matrix, color: ROCK, chamfer: 0.03, stone: true });

  // Noren: four panels on a bamboo rod. One paper-white crest crosses the two middle panels.
  const rodY = HEAD - 0.07;
  const rodO = 0.13;
  timber.sweep([frame.at(a - 0.03, rodY, rodO), frame.at(b + 0.03, rodY, rodO)], circle(0.016, 8), { smooth: true, color: BAMBOO });
  for (const u of [a, b]) frame.box(timber, u, rodY, 0.09, 0.03, 0.06, 0.14, { color: FRAME });
  const n = frame.out();
  const panel = (b - a - 0.1) / 4;
  for (let k = 0; k < 4; k++) {
    const u0 = a + 0.05 + k * panel;
    const tall = 0.84;
    const shape = [];
    cloth.add((p) => { const l = p.clone().applyMatrix4(parts.inverse(frame)); return frame.at(l.x, rodY, rodO); }, k * 1.7, (p, i) => shape[i], (mesher) => {
      mesher.grid(10, 5, (r, c) => {
        const u = lerp(u0 + 0.006, u0 + panel - 0.006, c / 5);
        const t = r / 10;
        shape.push([t, (u - m) / 0.17, (rodY - t * tall - (rodY - 0.4)) / 0.17]);
        const fold = 0.012 * Math.sin((c / 5) * Math.PI * 2 + k) * t;
        return [frame.at(u, rodY - t * tall, rodO + fold), n, u * 2.2, t * tall * 2.2, INDIGO];
      });
    });
  }
  spill.patch((s, t) => {
    const p = frame.at(m + (s - 0.5) * (b - a) * (1 + t * 0.6), 0, 0.46 + t * 1.75);
    return [p.x, parts.ground(p.x, p.z) + 0.024, p.z];
  }, 0, 0.12, 4 + a);
}

/** Rain shutters half shut, with the box (tobukuro) that stores them. A strip of lit paper shows. */
function shutterBay(parts, frame, a, b) {
  const { timber, panes, spill } = parts;
  const boxW = 0.62;
  const m = (a + b) / 2;
  const open = b - boxW;
  frame.box(timber, m, 0.46, 0.05, b - a, 0.07, 0.2, { color: FRAME, chamfer: 0.006 });
  frame.box(timber, m, HEAD, 0.05, b - a, 0.08, 0.2, { color: FRAME, chamfer: 0.006 });
  frame.box(timber, m, 0.35, 0.0, b - a, 0.16, 0.04, { color: SOOT });
  // The box: a frame with seven upright boards and two battens.
  frame.box(timber, open + boxW / 2, 1.28, 0.1, boxW, 1.66, 0.12, { color: SOOT });
  for (let k = 0; k < 5; k++) frame.box(timber, open + ((k + 0.5) / 5) * boxW, 1.28, 0.172, boxW / 5 - 0.006, 1.6, 0.02, { color: SILVER, chamfer: 0.003, jitter: 0.2 });
  for (const y of [0.62, 1.94]) frame.box(timber, open + boxW / 2, y, 0.19, boxW + 0.03, 0.05, 0.02, { color: FRAME });
  frame.box(timber, open + boxW / 2, 2.14, 0.13, boxW + 0.1, 0.03, 0.24, { color: SILVER });
  // One shutter is out. Paper glows in the space that is left.
  const shut = lerp(a, open, 0.42);
  for (let k = 0; k < 3; k++) { const w = (shut - a) / 3; frame.box(timber, a + (k + 0.5) * w, 1.28, 0.06, w - 0.005, 1.56, 0.024, { color: SILVER, jitter: 0.2 }); }
  for (const y of [0.8, 1.28, 1.76]) frame.box(timber, (a + shut) / 2, y, 0.08, shut - a, 0.035, 0.018, { color: FRAME });
  panes.sheet(frame, shut, open, 0.5, HEAD - 0.04, 0, 0.92);
  for (const f of [0, 0.5, 1]) frame.box(timber, lerp(shut + 0.012, open - 0.012, f), 1.28, 0.014, 0.018, 1.58, 0.022, { color: SLAT });
  for (const y of [0.8, 1.1, 1.4, 1.7]) frame.box(timber, (shut + open) / 2, y, 0.012, open - shut, 0.014, 0.016, { color: SLAT });
  spill.patch((s, t) => {
    const p = frame.at((shut + open) / 2 + (s - 0.5) * (open - shut) * (1.3 + t * 2), 0, 0.3 + t * 1.7);
    return [p.x, parts.ground(p.x, p.z) + 0.022, p.z];
  }, 3, 0.1, 9 + a);
}

function townHouse(parts, spec) {
  const { timber, stone, panes } = parts;
  const { length: L, depth: D, bays, storeys } = spec;
  const frame = new Frame(spec.x, LANE_Y, spec.z, spec.yaw);
  const bay = L / bays.length;

  // Plinth: hand-cut stones along the front, long footings at the sides. It goes 1.4 m down, because the ground falls away behind.
  for (let u = 0; u < L - 0.1;) {
    const w = Math.min(L - u, 0.55 + stone.next() * 0.4);
    stone.box([u + w / 2, -0.24, -0.02 + stone.next() * 0.02], [w - 0.012, 1, 0.3], { matrix: frame.matrix, color: ROCK, chamfer: 0.02, stone: true, jitter: 0.16 });
    u += w;
  }
  for (const u of [0.1, L - 0.1]) stone.box([u, -0.58, -D / 2], [0.24, 1.68, D], { matrix: frame.matrix, color: ROCK, chamfer: 0.02, stone: true });

  // Frame.
  const top = storeys === 2 ? 3.98 : PLATE + 0.08;
  for (let k = 0; k <= bays.length; k++) {
    const u = clamp(k * bay, 0.06, L - 0.06);
    frame.box(timber, u, (PLINTH + top) / 2, 0.02, 0.12, top - PLINTH, 0.13, { color: FRAME, chamfer: 0.008 });
  }
  frame.box(timber, L / 2, PLINTH + 0.05, 0.02, L + 0.06, 0.1, 0.15, { color: FRAME, chamfer: 0.008 });
  frame.box(timber, L / 2, PLATE, 0.03, L + 0.1, 0.17, 0.15, { color: FRAME, chamfer: 0.008 });
  // Dark transom between the door head and the plate.
  frame.box(timber, L / 2, 2.28, -0.02, L, 0.3, 0.03, { color: SOOT });
  const kinds = { koshi: koshiBay, entry: entryBay, shutter: shutterBay };
  bays.forEach((kind, k) => kinds[kind](parts, frame, k * bay + 0.07, (k + 1) * bay - 0.07));

  const over = 0.3; // roof past the gable walls
  let main;
  if (storeys === 2) {
    // Tiled pent roof over the lane, then a low upper floor with a slotted window.
    const pent = { u0: -over, u1: L + over, eave: 0.7, depth: 0.76, rise: (d) => 2.5 + 0.4 * d + 0.04 * d * d, soffit: 0.7 };
    slope(parts, frame, pent);
    for (const s of [0, 1]) {
      const u = s ? L + over - 0.05 : -over + 0.05;
      const edge = (d, drop) => frame.at(u, pent.rise(d) - drop, pent.eave - d);
      parts.tiles.sweep([edge(0.03, -0.03), edge(0.38, -0.03), edge(0.76, -0.03)], ridgeOutline(0.17, 0.05, 1, 0.055), { uv: kawaraWrap });
      timber.sweep([edge(0.03, 0.1), edge(0.38, 0.1), edge(0.74, 0.1)], rect(0.04, 0.16), { color: FRAME });
    }
    parts.tiles.sweep([frame.at(-over, 2.86, -0.02), frame.at(L + over, 2.86, -0.02)], ridgeOutline(0.16, 0.08, 2, 0.045), { uv: kawaraWrap });
    boarding(timber, [[0, 2.7], [L, 2.7], [L, top], [0, top]], (a, y) => frame.at(a, y, -0.01), frame.out(), SOOT);
    for (let k = 0; k <= 9; k++) frame.box(timber, lerp(0.1, L - 0.1, k / 9), 3.42, 0.01, 0.035, 1.05, 0.03, { color: SILVER });
    for (const [a, b] of [[0.55, 1.85], [2.65, 3.95]]) {
      const slats = Math.round((b - a) / 0.105);
      for (let k = 0; k <= slats; k++) frame.box(timber, lerp(a, b, k / slats), 3.42, 0.05, 0.045, 0.56, 0.06, { color: SLAT });
      for (const y of [3.13, 3.71]) frame.box(timber, (a + b) / 2, y, 0.045, b - a + 0.1, 0.05, 0.09, { color: FRAME });
      panes.sheet(frame, a, b, 3.15, 3.69, 0.008, a < 2 ? 0.34 : 0.6);
    }
    frame.box(timber, L / 2, top - 0.04, 0.03, L + 0.1, 0.16, 0.15, { color: FRAME, chamfer: 0.008 });
    main = { eave: 0.58, depth: 1.95, base: 4.06, pitch: 0.42 };
  } else {
    main = { eave: 0.7, depth: 2.0, base: 2.6, pitch: 0.46 };
  }
  const rise = (d) => main.base + main.pitch * d + 0.045 * d * d;
  const ridgeO = main.eave - main.depth;
  const ridgeY = rise(main.depth);
  const front = { u0: -over, u1: L + over, eave: main.eave, depth: main.depth, rise, sign: 1, soffit: 0.72 };
  const backEave = D + 0.4;
  const backDepth = backEave + ridgeO;
  const backRise = (d) => ridgeY - (backDepth - d) * main.pitch * 1.1;
  const back = { u0: -over, u1: L + over, eave: backEave, depth: backDepth, rise: backRise, sign: -1, soffit: 0.4, rafters: false };
  slope(parts, frame, front);
  slope(parts, frame, back);
  // Close the wall up to the roof boards.
  boarding(timber, [[0, top - 0.1], [L, top - 0.1], [L, rise(main.eave) - 0.04], [0, rise(main.eave) - 0.04]], (a, y) => frame.at(a, y, 0), frame.out(), SOOT);
  ridgeAndVerges(parts, frame, { u0: -over, u1: L + over, ridgeY, ridgeO, slopes: [front, back] });

  // Gable walls: upright boards with battens and one tie beam.
  const roofAt = (o) => (o > ridgeO ? rise(main.eave - o) : backRise(backEave + o)) - 0.06;
  for (const [u, s] of [[0, -1], [L, 1]]) {
    const n = frame.out(s, 0, 0);
    boarding(timber, [[-D, -1.4], [0, -1.4], [0, roofAt(0)], [ridgeO, ridgeY - 0.06], [-D, roofAt(-D)]], (o, y) => frame.at(u, y, o), n, SOOT);
    for (let o = -0.3; o > -D; o -= 0.42) {
      const h = roofAt(o) - PLINTH - 0.12;
      frame.box(timber, u + s * 0.015, PLINTH + h / 2 + 0.05, o, 0.03, h, 0.04, { color: SILVER, jitter: 0.2 });
    }
    frame.box(timber, u + s * 0.02, PLATE, -D / 2, 0.08, 0.16, D, { color: FRAME });
    frame.box(timber, u + s * 0.02, PLINTH + 0.05, -D / 2, 0.1, 0.1, D, { color: FRAME });
  }
  boarding(timber, [[0, -1.4], [L, -1.4], [L, roofAt(-D)], [0, roofAt(-D)]], (a, y) => frame.at(a, y, -D), frame.out(0, 0, -1), SOOT);
  return frame;
}

/* ---------- things on the fronts ---------- */

/** Section of a rain-chain cup as [radius, height]: up the outside, over the rolled lip and down the inside. */
const CUP = [[0.011, -0.072], [0.02, -0.064], [0.0305, -0.034], [0.0385, -0.007], [0.0462, 0.0024], [0.0435, 0.0045], [0.0345, -0.012], [0.0095, -0.062]];

/** Rain chain (kusaridoi): open copper cups from the eave corner to a mossy basin. */
function rainChain(parts, x, z, topY) {
  const { copper, stone, water } = parts;
  const base = parts.ground(x, z);
  const bottom = base + 0.24;
  const pivot = V(x, topY, z);
  const count = Math.round((topY - bottom) / 0.115);
  copper.add(pivot, x * 3 + z, (p) => [clamp((topY - p.y) / (topY - bottom), 0, 1)], (m) => {
    const wire = (from, to) => m.sweep([V(x, from, z), V(x, to, z)], circle(0.0032, 6), { up: V(0, 0, 1), smooth: true, color: COPPER });
    wire(topY + 0.04, topY - 0.004);
    for (let k = 0; k < count; k++) {
      const y = topY - 0.05 - k * 0.115;
      const green = m.next();
      // A lotus cup: it swells from the spout, flares, and ends in a rolled lip.
      m.lathe(CUP, 16, {
        matrix: translate(x, y, z), color: (p, i) => COPPER.map((c, j) => lerp(c * (i > 3 && i < 6 ? 1.6 : 1.25), VERDIGRIS[j], clamp(green * 0.7 + (i < 2 ? 0.4 : 0), 0, 1))),
      });
      // A long wire link joins each cup to the one above it. Every second link is turned.
      const side = k % 2 ? V(0, 0, 1) : V(1, 0, 0);
      const link = Array.from({ length: 9 }, (_, i) => { const a = (i / 8) * Math.PI * 2; return V(x, y + Math.cos(a) * 0.05, z).addScaledVector(side, Math.sin(a) * 0.0095); });
      link[8].copy(link[0]);
      m.sweep(link, circle(0.0022, 4), { up: V(side.z, 0, side.x), smooth: true, color: COPPER.map((c) => c * 1.1) });
    }
    wire(topY - 0.05 - (count - 1) * 0.115 - 0.045, bottom);
  });
  // Hollowed river stone with water and a ring of cobbles.
  const turn = new THREE.Matrix4().makeRotationY(z * 5).setPosition(x, base, z);
  stone.lathe([[0.16, -0.15], [0.2, 0.02], [0.2, 0.14], [0.175, 0.2], [0.135, 0.2], [0.11, 0.12], [0, 0.1]], 11, { matrix: turn, color: ROCK, jitter: 0.1 });
  water.lathe([[0.128, 0.165], [0, 0.166]], 12, { matrix: translate(x, base, z) });
}

/** Paper lantern, 45 cm tall as in REFERENCE-SPEC.md, on a short cord. */
function chochin(parts, x, y, z, { size = 1, power = 1 } = {}) {
  const drop = 0.32 * size;
  const rows = 16;
  const skin = Array.from({ length: rows + 1 }, (_, k) => {
    const t = (k / rows) * 2 - 1;
    return [(0.072 + 0.068 * (1 - Math.abs(t) ** 2.7) ** 0.72) * size, t * 0.193 * size];
  });
  const middle = y - drop;
  const phase = x * 2.3 + z * 1.1;
  parts.lamps.add(V(x, y, z), phase, (p) => [power, (p.y - middle) / (0.386 * size) + 0.5], (m) => m.lathe(skin, 20, { matrix: translate(x, middle, z), uv: (u, a) => [u * 0.9, a] }));
  parts.lamps.add(V(x, y, z), phase, () => [0, 0], (m) => {
    const dark = [0.05, 0.035, 0.03];
    for (const s of [-1, 1]) m.lathe([[0.06, -0.018], [0.078, -0.018], [0.078, 0.018], [0.06, 0.018]].map(([r, h]) => [r * size, h * size]), 16, { matrix: translate(x, middle + s * 0.2 * size, z), color: dark });
    m.sweep([V(x, y, z), V(x, middle + 0.2 * size, z)], circle(0.005, 5), { up: V(0, 0, 1), smooth: true, color: RED });
    m.lathe([[0.004, 0], [0.012, -0.03], [0.02, -0.12], [0, -0.115]], 7, { matrix: translate(x, middle - 0.215 * size, z), color: RED });
  });
}

function furnish(parts, left, right) {
  const { timber, stone } = parts;
  // Lanterns under both eaves, in pairs beside the ways in.
  for (const u of [1.42, 3.08]) { const p = left.at(u, 2.4, 0.48); chochin(parts, p.x, p.y, p.z); }
  for (const u of [1.55, 3.1]) { const p = right.at(u, 2.44, 0.46); chochin(parts, p.x, p.y, p.z, { size: 0.92, power: 0.92 }); }

  // Bamboo gutters feed the rain chains.
  for (const [frame, from, to, y] of [[left, -0.28, LEFT.length + 0.28, 2.435], [right, -0.28, RIGHT.length + 0.28, 2.53]]) {
    timber.sweep([frame.at(from, y + 0.012, 0.66), frame.at(to, y - 0.012, 0.66)], circle(0.032, 8), { smooth: true, color: BAMBOO.map((c) => c * 0.6) });
  }
  const chains = [[left, LEFT.length + 0.2, 2.42, 0.42], [left, -0.12, 2.43, 0.42], [right, -0.14, 2.52, 0.44], [right, RIGHT.length + 0.2, 2.5, 0.44]];
  for (const [frame, u, y, o] of chains) { const p = frame.at(u, y, o); rainChain(parts, p.x, p.z, p.y); parts.site.round(p.x, p.z, 0.2); }

  // Folding bench (battari-shogi) under the right window, with a cloth, two cups and an unfinished lantern hoop.
  const bench = right.at(2.33, 0, 0.3);
  for (let k = 0; k < 3; k++) right.box(timber, 2.33, 0.45, 0.17 + k * 0.125, 1.24, 0.035, 0.118, { color: SILVER, chamfer: 0.005 });
  for (const u of [1.82, 2.84]) for (const o of [0.16, 0.42]) right.box(timber, u, 0.22, o, 0.05, 0.44, 0.05, { color: FRAME });
  parts.site.box(bench.x - 0.18, bench.x + 0.5, bench.z - 0.62, bench.z + 0.62);
  for (const u of [2.02, 2.16]) stone.lathe([[0.025, 0], [0.034, 0.05], [0.029, 0.05], [0.02, 0.012], [0, 0.012]], 10, { matrix: translate(0, 0, 0).setPosition(right.at(u, 0.468, 0.26 + u * 0.02)), color: [0.5, 0.62, 0.72] });
  const hoop = Array.from({ length: 21 }, (_, k) => { const a = (k / 20) * Math.PI * 2; return right.at(2.6 + Math.cos(a) * 0.17, 0.478, 0.29 + Math.sin(a) * 0.15); });
  timber.sweep(hoop, rect(0.004, 0.014), { color: BAMBOO });

  // Split firewood against the left wall, below the shutters.
  for (let r = 0; r < 4; r++) for (let k = 0; k < 7 - r; k++) {
    const u = 0.16 + (k + r * 0.5) * 0.115;
    left.box(timber, u, 0.055 + r * 0.095, 0.21, 0.1, 0.085, 0.3 + timber.next() * 0.04, { color: [0.72, 0.56, 0.4], jitter: 0.3, chamfer: 0.012 });
  }
  // A closed oil-paper umbrella leans by the door.
  timber.sweep([left.at(3.02, 0.02, 0.3), left.at(3.07, 0.5, 0.22), left.at(3.1, 0.86, 0.16)], circle(0.03, 8), { up: V(1, 0, 0), smooth: true, scale: (t) => 0.35 + Math.sin(Math.PI * clamp(t * 0.9 + 0.08, 0, 1)), color: RED.map((c) => c * 0.8 + 0.01) });
}

/** Wet flagstones down the lane, and a stone-lined channel under each eave with running water. */
function paveLane(parts) {
  const { paving, stone, water } = parts;
  for (let z = -1.75; z < ALLEY_STAIRS.z0 - 0.12;) {
    const d = 0.36 + paving.next() * 0.2;
    for (let x = -1.34 - paving.next() * 0.2; x < 1.3;) {
      const w = 0.32 + paving.next() * 0.36;
      const cx = x + w / 2;
      const cz = z + d / 2;
      x += w;
      if (Math.hypot(cx - 0.55, cz - 0.5) < 0.72) continue; // the hero lantern has its own stone
      const matrix = new THREE.Matrix4().makeRotationY((paving.next() - 0.5) * 0.09).setPosition(cx, parts.ground(cx, cz), cz);
      const s = 0.62 + paving.next() * 0.3;
      paving.box([0, -0.032 + paving.next() * 0.005, 0], [w - 0.03, 0.09, d - 0.03], { matrix, color: [s, s * 1.01, s * 1.04], chamfer: 0.012, stone: true, jitter: 0.1 });
    }
    z += d;
  }
  for (const [s, z0, z1] of [[-1, 0.3, 5.2], [1, -0.95, 5.2]]) {
    for (let z = z0; z < z1 - 0.05;) {
      const l = Math.min(z1 - z, 0.5 + stone.next() * 0.35);
      for (const x of [2.17, 2.4]) stone.box([s * x, LANE_Y - 0.02, z + l / 2], [0.07, 0.14, l - 0.01], { color: ROCK, chamfer: 0.012, stone: true, jitter: 0.18 });
      z += l;
    }
    const y = LANE_Y + 0.018;
    water.face([V(s * 2.2, y, z0), V(s * 2.37, y, z0), V(s * 2.37, y, z1), V(s * 2.2, y, z1)], V(0, 1, 0), [[0, 0], [0.17, 0], [0.17, z1 - z0], [0, z1 - z0]], [1, 1, 1]);
  }
}

/* ================================================================== */
/* The uphill end                                                     */
/* ================================================================== */

/** Runs make() and marks each vertex that it adds: the kind of stone, how deep it sits in a joint (0 to 1), and the chance value of this one stone. */
function quarry({ stone, mason, chance }, kind, make, recess = () => 0, draw = chance) {
  const own = lerp(0.02, 1, draw());
  const from = stone.count;
  while (mason.length < from * 3) mason.push(0);
  make(stone);
  for (let k = from; k < stone.count; k++) mason.push(kind, recess(k - from), own);
}

/**
 * A dry-laid field stone: a hand-split face that bulges, broken corners, and sides that run back into the wall. It fills a box of wide x tall x deep.
 * Local -Z is the open face. Each row of the skin is [metres in from the outline, metres behind the face, how deep in the joint].
 */
const SPLIT = [[0, 0.3, 1], [0, 0.085, 0.9], [0.004, 0.042, 0.55], [0.02, 0.014, 0.16], [0.05, 0.002, 0], [0.1, -0.008, 0]];
function fieldStone(parts, matrix, wide, tall, deep) {
  const { chance } = parts;
  const around = 16;
  const [hw, hh] = [wide / 2 - 0.003, tall / 2 - 0.003];
  const [seed, square, tiltX, tiltY] = [chance() * 90, 4.6 + chance() * 5, (chance() - 0.5) * 0.09, (chance() - 0.5) * 0.09];
  const heart = V(0, 0, 0).applyMatrix4(matrix);
  const small = Math.min(1, hw / 0.17, hh / 0.17); // a small stone has a smaller broken edge
  const split = (x, y) => fbm(x * 7 + seed, y * 7, 2) * 0.022 + x * tiltX + y * tiltY;
  quarry(parts, FIELD, (m) => m.skin(SPLIT.length, around, (v, u, r, c) => {
    if (r === SPLIT.length) return V(0, 0, -deep / 2 - 0.01 + split(0, 0)).applyMatrix4(matrix);
    const [inset, back] = [SPLIT[r][0] * small, SPLIT[r][1]];
    const t = ((c % around) / around) * Math.PI * 2;
    const [cos, sin] = [Math.cos(t), Math.sin(t)];
    const l = (Math.abs(cos) ** square + Math.abs(sin) ** square) ** (-1 / square);
    const broken = 1 - 0.07 * clamp(0.35 + fbm(cos * 1.4 + seed, sin * 1.4 + 3, 2) * 1.6, 0, 1); // no two outlines agree
    const [x, y] = [cos * l * broken * (hw - inset), sin * l * broken * (hh - inset)];
    return V(x, y, -deep / 2 + back + (r > 2 ? split(x, y) : 0)).applyMatrix4(matrix);
  }, { inside: () => heart, color: ROCK }), (k) => SPLIT[Math.floor(k / (around + 1))]?.[2] ?? 0);
}

/** A half-buried stone, worn round on every side. */
function cobble(parts, matrix, wide, tall, deep) {
  const seed = parts.chance() * 90;
  const swell = (v) => Math.sign(v) * Math.abs(v) ** 0.62;
  const heart = V(0, 0, 0).applyMatrix4(matrix);
  quarry(parts, FIELD, (m) => m.skin(7, 14, (v, u) => {
    const [polar, turn] = [v * Math.PI, u === 1 ? 0 : u * Math.PI * 2];
    const flat = Math.sin(polar) ** 0.7;
    const [x, y, z] = [Math.cos(turn), Math.cos(polar), Math.sin(turn)];
    const rough = 1 + 0.26 * fbm(x * flat * 1.5 + seed, y * 1.5 + z * flat * 1.9, 3);
    return V(swell(x) * flat * rough * wide * 0.5, swell(y) * rough * tall * 0.5, swell(z) * flat * rough * deep * 0.5).applyMatrix4(matrix);
  }, { inside: () => heart, color: ROCK }), (k) => clamp((Math.floor(k / 15) - 3) / 4, 0, 1));
}

/** The rock of the hill leans one way on both sides of the stairs, as one formation does. */
const LEAN = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.12, 0, 0.2));

/**
 * One split block, about 1 in radius: a few flat breaks that meet at hard edges. Each break is cut into small faces, and noise in the place itself
 * moves their corners. So the edges are chipped, and both sides of an edge still meet. Returns triangles of { at, out }.
 */
function splitBlock(next, cuts) {
  const count = 11 + Math.floor(next() * 5);
  const spin = next() * 6.28;
  const corners = Array.from({ length: count }, (_, k) => { // spread over the ball, each at its own depth
    const y = 1 - (2 * (k + 0.5)) / count;
    const angle = spin + k * 2.39996 + (next() - 0.5) * 0.9;
    const flat = Math.sqrt(1 - y * y);
    return V(Math.cos(angle) * flat, y + (next() - 0.5) * 0.3, Math.sin(angle) * flat).normalize().multiplyScalar(0.8 + next() * 0.38);
  });
  const hull = new ConvexGeometry(corners);
  const { position } = hull.attributes;
  const seed = next() * 60;
  const chip = (p) => p.multiplyScalar(1 + 0.075 * fbm(p.x * 1.9 + p.z * 1.3 + seed, p.y * 2.1 - p.z * 0.9, 3) + 0.03 * fbm(p.x * 6.1 - p.y * 2.2 + seed, p.z * 6.3 + p.y * 3.1, 2));
  const triangles = [];
  for (let i = 0; i < position.count; i += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => V(0, 0, 0).fromBufferAttribute(position, i + k));
    const grid = Array.from({ length: cuts + 1 }, (_, r) => Array.from({ length: r + 1 }, (_, k) => ({
      at: chip(a.clone().multiplyScalar(1 - r / cuts).addScaledVector(b, (r - k) / cuts).addScaledVector(c, k / cuts)), out: V(0, 0, 0),
    })));
    for (let r = 0; r < cuts; r++) for (let k = 0; k <= r; k++) {
      for (const face of [[grid[r][k], grid[r + 1][k], grid[r + 1][k + 1]], ...(k < r ? [[grid[r][k], grid[r + 1][k + 1], grid[r][k + 1]]] : [])]) {
        const area = face[1].at.clone().sub(face[0].at).cross(face[2].at.clone().sub(face[0].at));
        for (const corner of face) corner.out.add(area);
        triangles.push(face);
      }
    }
  }
  hull.dispose();
  return triangles;
}

/**
 * An outcrop of split basalt: one or two high blocks, lower ones against their flanks and broken pieces at the foot. The hill holds the lower part of
 * each block. No block has a level top, and no two have the same size or turn.
 * x, z: the middle on the plan. reach: metres from there to the outer blocks. tall: metres that the highest block stands over the hill.
 */
function crag(parts, x, z, reach, tall, seed) {
  const { stone: m, ground } = parts;
  const next = random(seed * 977 + 41);
  const spread = (a, b) => lerp(a, b, next());
  const blocks = [];
  const add = (dx, dz, size, height) => {
    const half = V(size * spread(0.85, 1.25), Math.max(height * 0.8, size * 0.62), size * spread(0.7, 1.05));
    const wide = 1.15 * Math.max(half.x, half.z);
    const pz = Math.max(z + dz, WALL_Z + 0.35 + wide); // the front of the walls stays clean
    let px = x + dx;
    if (pz - wide < 14.2 && x > 3) px = Math.max(px, (pz + wide < LANDING.z0 ? ALLEY_STAIRS.half + 0.3 : 3.15 + 0.12 * Math.max(0, pz + wide - 9.2)) + wide); // and so do the stairs, the landing and the flight behind it
    if (pz - wide < 9.3 && x < 0) px = Math.min(px, -ALLEY_STAIRS.half - 0.35 - wide);
    // On a steep bank the block goes down to the low side, so no underside hangs in the air.
    const low = Math.min(...[[1, 0], [-1, 0], [0, 1], [0, -1]].map(([a, b]) => ground(px + a * half.x * 0.75, pz + b * half.z * 0.75)));
    const foot = lerp(low, ground(px, pz), 0.25);
    const turn = LEAN.clone().multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(spread(-0.3, 0.3), next() * 6.28, spread(-0.3, 0.3))));
    blocks.push({ at: V(px, foot + height - half.y * 0.92, pz), half, turn, back: turn.clone().invert(), tint: spread(0.78, 1.16), warm: spread(-0.04, 0.05) });
  };
  add(0, 0, reach * 0.56, tall);
  const flanks = 4 + Math.floor(next() * 3);
  const start = next() * 6.28;
  for (let k = 0; k < flanks; k++) {
    const angle = start + ((k + spread(-0.25, 0.25)) / flanks) * 6.28;
    add(Math.cos(angle) * reach * spread(0.5, 0.72), Math.sin(angle) * reach * spread(0.45, 0.66), reach * spread(0.3, 0.46), tall * spread(0.32, 0.74));
  }
  const pieces = 2 + Math.floor(next() * 3);
  for (let k = 0; k < pieces; k++) {
    const angle = next() * 6.28;
    add(Math.cos(angle) * reach * spread(0.8, 1.08), Math.sin(angle) * reach * spread(0.75, 1), reach * spread(0.16, 0.28), tall * spread(0.08, 0.2));
  }

  const q = V(0, 0, 0);
  blocks.forEach((block, own) => {
    const others = blocks.filter((other) => other !== block && other.at.distanceTo(block.at) < 1.3 * (other.half.length() + block.half.length()));
    /** How far a place is from the block next to it: under 0.7 it is inside, and over 1.1 it stands free. */
    const gap = (at) => others.reduce((least, { at: middle, half, back }) => Math.min(least, q.subVectors(at, middle).applyQuaternion(back).divide(half).length()), 9);
    const placed = new Map();
    const corner = (point) => {
      if (placed.has(point)) return placed.get(point);
      const at = point.at.clone().multiply(block.half).applyQuaternion(block.turn).add(block.at);
      const out = point.out.clone().divide(block.half).applyQuaternion(block.turn).normalize();
      const [near, over] = [gap(at), at.y - ground(at.x, at.z)];
      // Little sky comes into the clefts between the blocks, under an overhang, and to the line where the rock goes into the hill.
      const open = lerp(0.12, 1, smoothstep(near, 0.7, 1.12)) * lerp(0.3, 1, smoothstep(over, -0.05, 0.3)) * lerp(1, 0.5, smoothstep(-out.y, 0.1, 0.9));
      const result = { at, out, near, over, hollow: 1 - open };
      placed.set(point, result);
      return result;
    };
    quarry(parts, BEDROCK, () => {
      for (const triangle of splitBlock(next, own <= flanks ? 4 : 2)) {
        const face = triangle.map(corner);
        if (face.every(({ near, over }) => over < -0.08 || near < 0.6)) continue; // inside the hill or inside the next block
        const from = m.count;
        while (parts.boulder.length < from * 2) parts.boulder.push(0);
        for (const { at, out, hollow } of face) {
          m.vertex(at, out, at.x, at.z, BASALT.map((c, k) => c * block.tint * (1 + block.warm * (1 - k)) * (1 - 0.35 * hollow)));
          parts.boulder.push(hollow, 1);
        }
        m.i.push(from, from + 1, from + 2);
      }
    }, () => 0, next);
  });
}

const WALL_BASE = LANE_Y - 0.25;
/** The wall leans into the hill: the z of its front at height y. */
const wallFace = (y) => WALL_Z + (y - LANE_Y) * 0.1;

/** Dry-laid wall of field stones that leans into the hill, with a mossy terrace on top. hole leaves out a niche: [x0, x1, y0, y1]. */
function retainingWall(parts, x0, x1, height, hole = null) {
  const { stone } = parts;
  const base = WALL_BASE;
  const face = wallFace;
  let course = null;
  for (let y = base; y < LANE_Y + height - 0.05;) {
    const h = Math.min(LANE_Y + height - y, 0.24 + stone.next() * 0.2);
    for (let x = x0 - stone.next() * 0.2; x < x1 - 0.04;) {
      const w = 0.28 + stone.next() * 0.38;
      const left = Math.max(x, x0);
      const right = Math.min(x + w, x1);
      x += w;
      if (right - left < 0.06) continue;
      // Stones beside the niche are cut to its edge.
      const spans = hole && y + h > hole[2] && y < hole[3] ? [[left, Math.min(right, hole[0])], [Math.max(left, hole[1]), right]] : [[left, right]];
      for (const [a, b] of spans) {
        if (b - a < 0.05) continue;
        const turn = new THREE.Matrix4().makeRotationZ((stone.next() - 0.5) * 0.07).setPosition((a + b) / 2, y + h / 2, face(y) + 0.24 + (stone.next() - 0.5) * 0.07);
        fieldStone(parts, turn, b - a, h, 0.5);
        for (let k = 0; k < 3; k++) stone.next(); // the draws of the older square stones, so the courses above keep their joints
      }
    }
    if (hole && y < hole[3] && y + h > hole[3] - 0.12) course = [Math.max(y, hole[3] - 0.24), y + h];
    y += h;
  }
  const top = LANE_Y + height;
  // The course that rests on the shrine's roof.
  for (let k = 0; course && k < 2; k++) {
    const [low, high] = course;
    const w = (hole[1] - hole[0]) / 2;
    fieldStone(parts, translate(hole[0] + w * (k + 0.5), (low + high) / 2, face(low) + 0.25), w, high - low, 0.5);
  }
  // Earth and moss fill the joints, a hand's breadth behind the faces.
  const joints = hole ? [[x0, hole[0], base, top], [hole[1], x1, base, top], [hole[0], hole[1], hole[3], top]] : [[x0, x1, base, top]];
  for (const [a, b, y0, y1] of joints) {
    quarry(parts, FIELD, () => stone.face([[a, y0], [b, y0], [b, y1 - 0.04], [a, y1 - 0.04]].map(([x, y]) => V(x, y, face(y) + 0.058)), V(0, 0, -1), [[a, y0], [b, y0], [b, y1], [a, y1]], [0.4, 0.36, 0.28]), () => 1);
  }
  stone.grid(6, 8, (r, c) => {
    const x = lerp(x0, x1, c / 8);
    // The cap ends where the hill comes up through it.
    let end = face(top) + 0.4;
    while (end < 7.6 && parts.ground(x, end) < top + 0.05) end += 0.05;
    const z = lerp(face(top) + 0.03, end, r / 6);
    return [V(x, top - 0.02 + (stone.next() - 0.5) * 0.03, z), V(0, 1, 0), x, z, [0.8, 0.85, 0.75]];
  });
}

/** The foundation of a wall: 0.75 m of buried courses, and the toe stones in front. */
function wallFooting(parts, x0, x1) {
  const { stone, ground } = parts;
  // Two buried courses of long stones. They step out a little, as a dry wall's foundation does.
  for (let course = 0; course < 2; course++) {
    const h = 0.75 / 2;
    const y = WALL_BASE - h * (course + 0.5);
    const count = Math.max(2, Math.round((x1 - x0) / 0.72));
    for (let k = 0; k < count; k++) {
      const w = (x1 - x0) / count;
      stone.box([x0 + w * (k + 0.5), y, wallFace(y) + 0.2 - course * 0.03], [w - 0.012, h - 0.012, 0.62], { color: ROCK, chamfer: 0.045, stone: true, jitter: 0.22 });
    }
  }
  // The hill rises across the foot of the wall toward its outer end. Half-buried toe stones follow that line, so no course looks cut off.
  const toe = WALL_Z - 0.12;
  for (let x = x0; x < x1 - 0.1;) {
    const w = Math.min(x1 - x, 0.3 + stone.next() * 0.26);
    const cx = x + w / 2;
    const h = 0.26 + stone.next() * 0.12;
    const climb = Math.atan2(ground(cx + 0.15, toe) - ground(cx - 0.15, toe), 0.3);
    const turn = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler((stone.next() - 0.5) * 0.24, (stone.next() - 0.5) * 0.5, climb * 0.85))
      .setPosition(cx, ground(cx, WALL_Z - 0.03) - 0.03, toe + (stone.next() - 0.5) * 0.05);
    cobble(parts, turn, w + 0.07, h + 0.05, 0.36);
    x += w;
  }
}

/** The stones of each step, as the x of their joints. No joint stands within 13 cm of one in the step below (running bond). */
function stairJoints(next, count, from, to) {
  const steps = [];
  for (let k = 0; k < count; k++) {
    const below = steps[k - 1]?.slice(1, -1) ?? [];
    const whole = next() < 0.15 && steps[k - 1]?.length !== 2; // now and then one slab spans the flight, but never twice in a row
    const stones = whole ? 1 : 2 + Math.floor(next() * 2.999);
    let best = null;
    for (let attempt = 0; attempt < 400; attempt++) {
      const inner = Array.from({ length: stones - 1 }, () => lerp(from + 0.3, to - 0.3, next())).sort((a, b) => a - b);
      const line = [from, ...inner, to];
      const narrow = Math.min(...line.slice(1).map((x, i) => x - line[i]));
      const apart = Math.min(Infinity, ...inner.flatMap((x) => below.map((b) => Math.abs(x - b))));
      const score = Math.min(narrow - 0.3, apart - 0.13);
      if (!best || score > best.score) best = { line, score };
      if (score >= 0) break;
    }
    steps.push(best.line);
  }
  return steps;
}

/**
 * The 17 steps: some are one slab, and the others are 2 to 4 hand-cut stones without mortar. The walk height stays that of ALLEY_STAIRS:
 * a stone is at most 10 mm off it, and collision never sees that.
 * The block granite draws the weather. aStone gives each stone its own piece of the quarry. aTread holds what the place does to it:
 * x is how much feet wear it, and y is where water and moss gather (the outer edges, the open joints, the inner corner and one trickle).
 */
function stairStones(mesher, stoneOf, treadOf) {
  const { z0, run, rise, count, half } = ALLEY_STAIRS;
  const { next } = mesher;
  const DEEP = 0.2; // of the riser. The lowest 2 cm go behind the tread below
  /** Gives every vertex that make() adds the same stone and tread values. */
  const stamp = (own, tread, make) => { const from = mesher.count; make(); for (let v = from; v < mesher.count; v++) { stoneOf.push(...own); treadOf.push(...tread); } };
  stairJoints(next, count, -half - 0.06, half + 0.06).forEach((line, k) => {
    const top = LANE_Y + rise * (k + 1);
    const front = z0 + run * k;
    // Dark packing closes the open joints.
    stamp([0.5, 0.5, 0.5], [0, 1], () => mesher.box([0, top - 0.13, front + 0.15], [half * 2 + 0.1, 0.22, 0.26], { color: [0.12, 0.125, 0.12], chamfer: 0, stone: true, jitter: 0 }));
    // Feet drift to one side or the other, and a soft step dishes sooner.
    const drift = (next() - 0.5) * 0.26;
    const trodden = 0.34 + next() * 0.18;
    const dish = 0.0025 + next() * 0.0035;
    line.slice(1).forEach((right, i) => {
      const gap = 0.002 + next() * 0.003;
      const [a, b] = [line[i] + gap, right - gap];
      const middle = (a + b) / 2;
      const lift = (next() - 0.5) * 0.016;
      const push = (next() - 0.5) * 0.02;
      const tip = (next() - 0.5) * 0.004; // from one end of the stone to the other
      const skew = (next() - 0.5) * 0.012;
      const bevel = 0.008 + next() * 0.01;
      const own = [next(), next(), next()];
      // Frost and iron-shod carts have broken pieces off the nosing.
      const spalls = Array.from({ length: Math.floor(next() * (1 + (b - a) * 1.6)) }, () => ({ x: lerp(a, b, next()), wide: 0.02 + next() * 0.045, deep: 0.008 + next() * 0.02 }));
      const columns = Math.max(5, Math.round((b - a) / 0.045));
      const at = (c) => lerp(a, b, c / columns);
      const worn = (x) => Math.exp(-(((x + drift + 0.04 * Math.sin(k * 2.1)) / trodden) ** 2));
      const broken = (x) => spalls.reduce((sum, s) => Math.max(sum, s.deep * Math.max(0, 1 - ((x - s.x) / s.wide) ** 2)), 0);
      /** Points of the section from the back of the tread, over the nosing and down the riser: [z, y]. */
      const section = (x) => {
        const t = (x - middle) / (b - a);
        const wear = worn(x);
        const chip = Math.max(0, fbm(x * 9 + k * 3.7, k * 5.3 + i, 2) - 0.25) * 0.02;
        const edge = Math.min(0.055, bevel + 0.011 * wear + chip + broken(x));
        const y = top + lift + tip * t;
        const z = front + push + skew * t;
        const dip = dish * wear;
        return [[front + run + 0.03, y], [front + run * 0.62, y - dip * 0.5], [z + 0.065, y - dip], [z + edge, y - dip - 0.0015], [z + edge * 0.3, y - dip - edge * 0.36], [z, y - dip - edge],
          [z + 0.002, y - 0.075], [z - 0.001, y - 0.135], [z + 0.003, top - DEEP - 0.02]];
      };
      const sections = Array.from({ length: columns + 1 }, (_, c) => section(at(c)));
      const slopes = [[0, 1], [0, 1], [0, 1], [-0.2, 0.98], [-0.72, 0.69], [-0.97, 0.24], [-1, 0], [-1, 0], [-1, 0]]; // normals as [z, y]
      const NOSE = [0, 0.05, 0.3, 0.95, 1, 0.8, 0.16, 0, 0]; // for each row of the section: how much of it is the rubbed edge
      const DAMP = [0.5, 0.08, 0, 0, 0, 0.08, 0.42, 0.78, 1]; // and how much of it stays wet
      const weather = (x, r) => {
        const riser = r >= 5;
        const low = clamp((r - 5) / 3, 0, 1);
        const noise = fbm(x * 3.1 + 7, k * 1.37 + r * 0.21, 3);
        const fine = fbm(x * 13, k * 4.1 + r * 0.9, 2);
        const feet = worn(x) * (riser ? 0.35 * (1 - low) : r >= 2 ? 1 : 0.6) * (0.85 + fine * 0.4);
        // Rain gathers beside the cheek stones: moss there, deeper on some steps than on others.
        const side = smoothstep(Math.abs(x) + noise * 0.2 + 0.06 * Math.sin(k * 1.9 + Math.sign(x) * 2), 0.6, 0.93) * 0.85;
        // The next riser stands on the back of this tread, and this riser stands on the tread below.
        const corner = riser ? low * low : r === 0 ? 1 : r === 1 ? 0.3 : 0;
        const joint = 0.7 * clamp(1 - Math.min(x - a, b - x) / 0.05, 0, 1);
        // One trickle leaves the right edge near the top and crosses down to the left. It is broken where stones drain it.
        const path = lerp(-0.6, 0.72, (k + 0.5 - (riser ? low * 0.5 : 0)) / count) + 0.05 * Math.sin(k * 1.3);
        const wide = 0.045 + 0.03 * Math.abs(Math.sin(k * 2.7));
        const wet = Math.exp(-(((x - path) / wide) ** 2)) * clamp(0.62 + noise * 1.1, 0.1, 0.8);
        const pale = NOSE[r] * clamp(0.5 + 0.4 * worn(x) + fine * 0.7, 0, 1);
        const dark = (0.95 + fine * 0.12) * (1 - 0.46 * DAMP[r] * clamp(0.85 + noise * 0.5, 0, 1));
        return [clamp(feet, 0, 1), clamp(Math.max(side, corner, joint, wet), 0, 1), SLATE.map((c, j) => lerp(c, WORN[j], pale) * dark)];
      };
      mesher.grid(8, columns, (r, c) => {
        const x = at(c);
        const [z, y] = sections[c][r];
        const [nz, ny] = slopes[r];
        // The nosing turns with the edge of each broken place.
        const turn = r > 1 && r < 7 ? (sections[Math.min(columns, c + 1)][r][0] - sections[Math.max(0, c - 1)][r][0]) / (at(Math.min(columns, c + 1)) - at(Math.max(0, c - 1))) : 0;
        const [feet, damp, tone] = weather(x, r);
        stoneOf.push(...own);
        treadOf.push(feet, damp);
        return [V(x, y, z), V((c === 0 ? -0.25 : c === columns ? 0.25 : 0) + clamp(turn, -1, 1) * -nz, ny, nz).normalize(), x, z, tone];
      });
      // The cut ends that show in an open joint.
      for (const [c, s] of [[0, -1], [columns, 1]]) {
        const x = at(c);
        const [back, , , lip, , nose, , , foot] = sections[c];
        const outline = [back, lip, nose, foot, [back[0], foot[1]]];
        stamp(own, [0, 0.9], () => mesher.face(outline.map(([z, y]) => V(x, y, z)), V(s, 0, 0), outline, SLATE.map((c) => c * 0.6)));
      }
    });
  });
}

function climb(parts) {
  const { stone, timber } = parts;
  const { z0, half } = ALLEY_STAIRS;
  const slab = (x, y, z, w, h, d, s = 1) => stone.box([x, y, z], [w, h, d], { color: ROCK.map((c) => c * s), chamfer: 0.016, stone: true, jitter: 0.12 });
  stairStones(parts.steps, parts.stepStone, parts.stepTread);
  for (let k = 0; k < 153; k++) stone.next(); // the draws of the older steps, so every wall and outcrop below keeps its shape
  // Sloped cheek stones. Outline x runs along world z.
  for (const s of [-1, 1]) {
    const outline = [[z0 - 0.2, 1.9], [8.28, 1.9], [8.28, LANDING.y + 0.2], [8.02, LANDING.y + 0.2], [z0 - 0.2, LANE_Y + 0.13]];
    stone.prism(outline, 0.24, { matrix: new THREE.Matrix4().makeRotationY(-Math.PI / 2).setPosition(s * (half + 0.15), 0, 0), color: SLATE.map((c, k) => (c + ROCK[k]) / 2), stone: true });
  }

  // Landing, then the flight that turns out of sight.
  for (let x = -1.05; x < 2.95; x += 0.8) for (const z of [LANDING.z0 + 0.28, LANDING.z0 + 0.85]) slab(x + 0.4, LANDING.y - 0.5, z, 0.79, 1, 0.565);
  const step = { count: 14, run: 0.34, rise: 0.17 };
  const centre = (t) => 1.85 + 0.9 * t * t;
  for (let k = 0; k < step.count; k++) {
    const x = centre(k / step.count);
    slab(x, LANDING.y + step.rise * (k + 1) - 0.6, LANDING.z1 + step.run * (k + 0.5) + 0.03, 1.56, 1.2, step.run + 0.08);
    if (k % 2 === 0) for (const s of [-1, 1]) slab(x + s * 0.88, LANDING.y + step.rise * (k + 1) - 0.45, LANDING.z1 + step.run * (k + 1), 0.24, 1.2, step.run * 2 - 0.01, 0.9);
  }
  // A pole across two forked posts, and a stone tied with rope (sekimori-ishi): the polite Japanese "no way through".
  for (const x of [1.15, 2.6]) timber.box([x, LANDING.y + 0.32, LANDING.z1 - 0.02], [0.06, 0.7, 0.06], { color: FRAME });
  timber.sweep([V(1.0, LANDING.y + 0.66, LANDING.z1 - 0.02), V(2.75, LANDING.y + 0.665, LANDING.z1 - 0.02)], circle(0.024, 8), { smooth: true, color: BAMBOO });
  stone.add(new THREE.SphereGeometry(0.1, 10, 7), { matrix: translate(1.88, LANDING.y + 0.075, LANDING.z1 - 0.22), color: ROCK });
  for (const turn of [0, Math.PI / 2]) {
    timber.add(new THREE.TorusGeometry(0.102, 0.009, 5, 18), { matrix: new THREE.Matrix4().makeRotationY(turn).setPosition(1.88, LANDING.y + 0.075, LANDING.z1 - 0.22), color: [0.16, 0.12, 0.09] });
  }

  retainingWall(parts, WALLS[0][0], WALLS[0][1], 2.0, [HOKORA_X - 0.4, HOKORA_X + 0.4, LANE_Y + 0.3, LANE_Y + 1.6]);
  retainingWall(parts, WALLS[1][0], WALLS[1][1], 1.85);

  for (let k = 0; k < 848; k++) stone.next(); // the draws of the older outcrops, so the gate, the shrine and the footings keep their stones
  for (let k = 0; k < 53; k++) parts.chance();
}

/**
 * One formation crosses the whole head of the gorge, and it comes through the bank over the wall with the shrine. Behind the gate it is lower, so the
 * hill there has rock and hollows in front of the mist. Each row: x, z, reach, metres over the hill.
 */
const CRAGS = [
  // Left of the stairs, seen from the lane.
  [4.5, 8.3, 1.3, 1.9], [5.6, 6.1, 1.15, 1.7], [4.5, 10.8, 1.35, 1.7],
  // Over the wall with the shrine.
  [-3.95, 7.0, 1.15, 1.4], [-2.7, 7.0, 1.0, 1.05], [-2.1, 8.1, 0.85, 1.0], [-3.1, 8.5, 1.05, 1.3], [-5.4, 8.2, 1.5, 2.0], [-3.45, 6.3, 0.55, 0.5], [-1.95, 6.7, 0.5, 0.45],
  // Behind the gate.
  [-1.1, 10.6, 0.7, 0.6], [-2.4, 12.4, 1.1, 1.3], [0.1, 14.6, 0.9, 1.0], [-1.5, 16.6, 1.2, 1.5], [3.9, 15.6, 1.2, 1.5], [1.5, 18.2, 1.1, 1.2],
];
const hillCrags = (parts) => CRAGS.forEach(([x, z, reach, tall], k) => crag(parts, x, z, reach, tall, k + 1));

/**
 * Dark growth between the gate and the misty slope: sword ferns in the hollows and a few young cedars. Each row of it stands in front of paler air,
 * so the hill has depth. Returns one mesh of solid blades, because it is only seen as a shape against the mist.
 */
function hillGrowth(ground) {
  const m = new Mesher(921);
  const { next } = m;
  const spread = (a, b) => lerp(a, b, next());
  /** One leaf blade as a thin triangle. Its front looks up, because three turns the normal of a back face round. */
  const blade = (a, b, tip, up, color) => {
    const turned = b.clone().sub(a).cross(tip.clone().sub(a)).dot(up) < 0;
    m.i.push(m.count, m.count + (turned ? 2 : 1), m.count + (turned ? 1 : 2));
    for (const q of [a, b, tip]) m.vertex(q, up, 0, 0, color);
  };
  const fern = (x, z, size, light = 1) => {
    const root = V(x, ground(x, z) - 0.03, z);
    const fronds = 8 + Math.floor(next() * 4);
    const tone = spread(0.7, 1.25) * light;
    for (let f = 0; f < fronds; f++) {
      const angle = ((f + spread(-0.3, 0.3)) / fronds) * 6.28;
      const [out, side] = [V(Math.cos(angle), 0, Math.sin(angle)), V(-Math.sin(angle), 0, Math.cos(angle))];
      const [long, rise, sag] = [size * spread(0.8, 1.15), spread(1.35, 1.9), spread(1.05, 1.5)];
      const spine = (t) => root.clone().addScaledVector(out, long * t * 0.75).setY(root.y + long * (rise * t - sag * t * t));
      const color = [0.021, 0.036, 0.013].map((c) => c * tone * spread(0.85, 1.2));
      for (let k = 1; k < 13; k++) {
        const t = k / 13;
        const [a, b] = [spine(t - 0.035), spine(t + 0.03)];
        const wide = long * 0.24 * Math.sin(Math.PI * Math.min(1, t * 0.82 + 0.16)) ** 0.8;
        for (const s of [-1, 1]) blade(a, b, spine(t + 0.05).addScaledVector(side, s * wide).setY(b.y - wide * 0.22), V(side.x * s * 0.35, 0.94, side.z * s * 0.35), color);
      }
    }
  };
  for (const [x, z, size] of [[-0.75, 9.85, 0.42], [-1.6, 10.2, 0.5], [0.35, 10.1, 0.34], [-0.4, 11.5, 0.55], [-1.9, 11.4, 0.6], [0.6, 13.2, 0.6], [-1.1, 13.4, 0.7], [-3.2, 11.2, 0.6], [3.8, 13.0, 0.6],
    [-0.4, 15.7, 0.75], [1.0, 16.2, 0.8], [2.6, 16.5, 0.8], [-2.6, 15.0, 0.8], [0.3, 17.9, 0.9], [-0.8, 18.6, 0.9], [2.7, 18.9, 0.95], [-2.9, 18.2, 0.9], [4.6, 17.4, 0.9]]) fern(x, z, size);
  // On the near banks the moss round them is lighter.
  for (const [x, z, size] of [[-2.85, 7.7, 0.36], [-3.35, 6.6, 0.3], [-2.05, 7.3, 0.3], [-4.5, 7.75, 0.4], [-1.6, 7.35, 0.26], [3.45, 9.0, 0.4], [3.35, 7.5, 0.36], [5.0, 7.1, 0.38], [3.0, 6.6, 0.3]]) fern(x, z, size, 3.2);

  // Young cedars. A straight stem with short, drooping whorls.
  for (const [x, z, height, radius] of [[-1.9, 14.6, 6.5, 0.075], [0.95, 17.4, 7.5, 0.09], [-0.65, 19.6, 8.5, 0.11], [3.1, 20.4, 9, 0.12], [-3.3, 20.0, 9, 0.12]]) {
    const y = ground(x, z) - 0.15;
    const [leanX, leanZ] = [spread(-0.02, 0.02), spread(-0.02, 0.02)];
    const stem = (h) => V(x + leanX * h, y + h, z + leanZ * h);
    m.lathe([[radius * 1.6, 0], [radius, 0.35], [radius * 0.72, height * 0.55], [0.012, height]], 7, { matrix: translate(x, y, z).multiply(new THREE.Matrix4().makeShear(0, 0, leanX, leanZ, 0, 0)), color: [0.03, 0.024, 0.021] });
    for (let h = height * 0.2; h < height * 0.98; h += spread(0.2, 0.34)) {
      const long = lerp(0.95, 0.12, h / height) * spread(0.75, 1.1);
      const [turn, tone] = [next() * 6.28, spread(0.7, 1.2)];
      for (let k = 0; k < 5; k++) {
        const angle = turn + ((k + spread(-0.2, 0.2)) / 5) * 6.28;
        const [out, side] = [V(Math.cos(angle), 0, Math.sin(angle)), V(-Math.sin(angle), 0, Math.cos(angle))];
        const limb = (t) => stem(h).addScaledVector(out, long * t).add(V(0, -long * (0.12 * t + 0.42 * t * t), 0));
        for (let j = 1; j < 7; j++) {
          const t = j / 7;
          for (const s of [-1, 1]) blade(limb(t - 0.08), limb(t + 0.07), limb(t + 0.13).addScaledVector(side, s * long * 0.3 * (1.1 - t)).add(V(0, -long * 0.1, 0)), V(side.x * s * 0.4, 0.9, side.z * s * 0.4), [0.014, 0.027, 0.014].map((c) => c * tone));
        }
      }
    }
  }
  return m;
}

/** Tiled gate at the head of the stairs, on two main posts and two rear braces. */
function hillGate(parts) {
  const { timber, stone, cloth } = parts;
  const frame = new Frame(0, LANDING.y, GATE_Z, Math.PI); // the front looks down the stairs
  for (const u of [-1.1, 1.1]) {
    stone.box([u, 0.02, 0], [0.34, 0.3, 0.34], { matrix: frame.matrix, color: ROCK, chamfer: 0.04, stone: true });
    frame.box(timber, u, 1.24, 0, 0.19, 2.2, 0.19, { color: FRAME, chamfer: 0.014 });
    stone.box([u, 0.02, -0.62], [0.26, 0.3, 0.26], { matrix: frame.matrix, color: ROCK, chamfer: 0.04, stone: true });
    frame.box(timber, u, 1.1, -0.62, 0.12, 1.95, 0.12, { color: FRAME, chamfer: 0.01 });
    for (const y of [0.7, 1.75]) frame.box(timber, u, y, -0.3, 0.06, 0.12, 0.8, { color: FRAME });
    frame.box(timber, u, 2.3, 0, 0.14, 0.15, 1.35, { color: FRAME, chamfer: 0.01 }); // arm that carries the eaves
  }
  frame.box(timber, 0, 2.08, 0, 2.86, 0.21, 0.16, { color: FRAME, chamfer: 0.014 }); // kabuki beam
  frame.box(timber, 0, 1.84, 0, 2.2, 0.08, 0.08, { color: FRAME });
  frame.box(timber, 0, 2.52, 0, 0.12, 0.34, 0.12, { color: FRAME });
  for (const o of [-0.6, 0, 0.6]) frame.box(timber, 0, o ? 2.42 : 2.72, o, 3.0, 0.11, 0.11, { color: FRAME, chamfer: 0.008 });
  const rise = (d) => 2.44 + 0.44 * d + 0.1 * d * d;
  const plane = { u0: -1.62, u1: 1.62, eave: 0.86, depth: 0.86, rise, soffit: 0.84 };
  slope(parts, frame, { ...plane, sign: 1 });
  slope(parts, frame, { ...plane, sign: -1 });
  ridgeAndVerges(parts, frame, { u0: -1.62, u1: 1.62, ridgeY: rise(0.86), ridgeO: 0, slopes: [{ ...plane, sign: 1 }, { ...plane, sign: -1 }], ogre: 0.34 });
  // They hang from the arms, over the cheek stones, so nobody walks into them.
  for (const u of [-1.08, 1.08]) { const p = frame.at(u, 2.23, 0.4); chochin(parts, p.x, p.y, p.z, { size: 0.95 }); }

  // Straw rope with four folded papers.
  const rope = (t) => frame.at(lerp(-1.0, 1.0, t), 1.8 - 0.11 * Math.sin(Math.PI * t), 0.12);
  timber.sweep(Array.from({ length: 13 }, (_, k) => rope(k / 12)), circle(0.026, 8), { smooth: true, scale: (t) => 0.55 + 0.6 * Math.sin(Math.PI * t), color: [1.25, 0.98, 0.55] });
  const n = frame.out();
  [0.2, 0.4, 0.6, 0.8].forEach((t, k) => {
    const top = rope(t);
    const shape = [];
    cloth.add(top, k * 2.1, (p, i) => shape[i], (m) => {
      for (let f = 0; f < 3; f++) m.grid(1, 1, (r, c) => {
        shape.push([(f + r) / 3, 9, 9]);
        return [V(top.x - (f * 0.03 + c * 0.065 - 0.05), top.y - 0.02 - (f + r) * 0.085, top.z - 0.006 * f), n, c * 0.06, r * 0.08, [1.5, 1.45, 1.35]];
      });
    });
  });
}

/**
 * A small wayside Jizo (ojizo-sama), 0.55 m tall, carved from one stone: a lotus seat, a monk's robe with wide sleeves, joined hands, and a calm
 * round face with long ears. Families tie on the red bib, here two layers of it. y is the top of the seat's plinth.
 * It looks along -Z, turned by yaw toward the people who climb the stairs.
 */
function jizo(parts, x, y, z, yaw = 0) {
  const { cloth } = parts;
  const TAU = Math.PI * 2;
  const [cos, sin] = [Math.cos(yaw), Math.sin(yaw)];
  const put = (px, py, pz) => V(x + px * cos + pz * sin, y + py, z - px * sin + pz * cos);
  const local = (p) => V((p.x - x) * cos - (p.z - z) * sin, p.y - y, (p.x - x) * sin + (p.z - z) * cos);
  const bump = (d, w) => Math.exp(-((d / w) ** 2));
  const axis = (p) => V(x, p.y, z);
  const carve = (rows, columns, place, inside = axis, color = ROCK) => quarry(parts, TUFF, (m) => m.skin(rows, columns, place, { inside, color }));
  const shade = (s) => ROCK.map((c) => c * s);

  // Rengeza: eight petals turn down and eight turn up between them.
  const SEAT = [[0.148, 0], [0.17, 0.012], [0.142, 0.038], [0.16, 0.07], [0.09, 0.083]];
  carve(4, 32, (v, u, r) => {
    const a = (u % 1) * TAU;
    const petal = Math.abs(Math.cos(a * 4 + (r > 2 ? Math.PI / 2 : 0)));
    const [reach, high] = SEAT[r];
    const open = r === 4 ? 1 : 0.86 + 0.14 * petal;
    return put(Math.sin(a) * reach * open, high + (r === 3 ? 0.01 * petal : 0), -Math.cos(a) * reach * open);
  }, axis, (p, r, c) => shade((r === 2 ? 0.45 : r === 4 ? 0.7 : 1) * (0.55 + 0.45 * Math.abs(Math.cos((c / 32) * TAU * 4 + (r > 2 ? Math.PI / 2 : 0))))));

  /** Half width and half depth of the robe at a height. */
  const ROBE = [[0.07, 0.12, 0.103], [0.1, 0.122, 0.104], [0.2, 0.108, 0.094], [0.28, 0.107, 0.088], [0.325, 0.103, 0.079], [0.35, 0.088, 0.068], [0.37, 0.06, 0.053], [0.385, 0.04, 0.041], [0.45, 0.034, 0.036]];
  const robe = (h) => {
    let k = 0;
    while (k < ROBE.length - 2 && h > ROBE[k + 1][0]) k++;
    const t = clamp((h - ROBE[k][0]) / (ROBE[k + 1][0] - ROBE[k][0]), 0, 1);
    return [lerp(ROBE[k][1], ROBE[k + 1][1], t), lerp(ROBE[k][2], ROBE[k + 1][2], t)];
  };
  const pleat = (a, h) => (1 - smoothstep(h, 0.2, 0.31)) * Math.sin(a * 6 + 1.6 * Math.sin(h * 14 + a));
  carve(6, 18, (v, u) => {
    const a = (u % 1) * TAU;
    const h = lerp(0.07, 0.45, v ** 0.9);
    const [w, d] = robe(h);
    const s = 1 + 0.06 * pleat(a, h) + 0.05 * (1 - smoothstep(h, 0.07, 0.12)); // the hem spreads on the seat
    return put(Math.sin(a) * w * s, h, -Math.cos(a) * d * s);
  }, axis, (p) => { const q = local(p); return shade(0.86 + 0.26 * pleat(Math.atan2(q.x, -q.z), q.y)); });

  // Wide sleeves fall from the forearms in folds and meet at the wrists.
  for (const s of [-1, 1]) {
    const arm = [[0.1, 0.262, 0.012], [0.106, 0.232, -0.036], [0.076, 0.222, -0.082], [0.036, 0.236, -0.108], [0.016, 0.25, -0.116]].map(([px, py, pz]) => put(s * px, py, pz));
    const fall = Array.from({ length: 7 }, (_, k) => { const a = (k / 7) * TAU; return [Math.cos(a) * 0.021, Math.sin(a) * (Math.sin(a) < 0 ? 0.062 + 0.008 * Math.sin(a * 5) : 0.022)]; });
    quarry(parts, TUFF, (m) => m.sweep(arm, fall, { smooth: true, scale: (t) => 1 - 0.55 * t ** 1.6, color: ROCK }));
    // Gassho: the palms lie together and the fingers point up.
    carve(4, 6, (v, u) => {
      const a = (u % 1) * TAU;
      const up = Math.sin((v - 0.5) * Math.PI); // the rows stand closer at the round fingertips
      const r = Math.sqrt(Math.max(0, 1 - Math.abs(up) ** 2.6));
      return put(s * 0.0095 + Math.cos(a) * r * 0.0105, 0.288 + up * 0.045, -0.128 - up * 0.008 + Math.sin(a) * r * lerp(0.021, 0.013, v));
    }, (p) => put(s * 0.0095, p.y - y, -0.128));
    // Long lobes, the sign of a buddha.
    carve(4, 5, (v, u) => {
      const a = (u % 1) * TAU;
      const r = Math.sin(v * Math.PI) ** 0.7;
      return put(s * (0.0675 + Math.cos(a) * r * 0.0095 - 0.006 * v), 0.506 - v * 0.076, 0.004 + Math.sin(a) * r * (v > 0.62 ? 0.0115 : 0.018));
    }, (p) => put(s * 0.0645, p.y - y, 0.004));
  }

  // The head. Columns stand closer on the face, which holds the small forms: brows, closed eyes, nose, cheeks, lips and chin.
  const face = (px, py) => 0.028 * bump(Math.abs(px) - 0.3, 0.2) * bump(py - 0.2 + 0.25 * (Math.abs(px) - 0.3) ** 2, 0.09)
    - 0.05 * bump(Math.abs(px) - 0.33, 0.17) * bump(py - 0.06, 0.08) + 0.03 * bump(Math.abs(px) - 0.33, 0.14) * bump(py + 0.03, 0.06)
    + 0.12 * bump(px, 0.1 + 0.05 * clamp(-py * 3, 0, 1)) * smoothstep(-py, -0.24, 0.12) * (1 - smoothstep(-py, 0.17, 0.27))
    + 0.035 * bump(Math.abs(px) - 0.42, 0.22) * bump(py + 0.26, 0.2) + 0.035 * bump(px, 0.17) * bump(py + 0.42, 0.06) - 0.03 * bump(px, 0.2) * bump(py + 0.53, 0.05) + 0.035 * bump(px, 0.22) * bump(py + 0.72, 0.13);
  const look = (a, polar) => [Math.sin(a) * Math.sin(polar), Math.cos(polar), Math.cos(a) * Math.sin(polar)];
  const HEAD = 0.488;
  carve(14, 22, (v, u) => {
    const w = ((u % 1) - 0.5) * TAU;
    const a = w - 0.74 * Math.sin(w);
    const [dx, dy, dz] = look(a, Math.PI * (v + 0.075 * Math.sin(v * TAU)));
    const r = 1 + (dz > 0 ? 1.9 * face(dx, dy) * smoothstep(dz, 0.1, 0.5) : 0) + 0.03 * bump(Math.hypot(dx, dz - 0.05), 0.34) * (dy > 0 ? 1 : 0);
    return put(dx * 0.07 * r * (dy < 0 ? 1 - 0.1 * dy * dy : 1), HEAD + dy * 0.085 * r, -dz * 0.074 * r);
  }, () => put(0, HEAD, 0), (p) => {
    // Soot and rain have settled in the lines of the eyes and the lips.
    const q = local(p);
    const [px, py] = [q.x / 0.07, (q.y - HEAD) / 0.085];
    const line = q.z < 0 ? Math.max(bump(Math.abs(px) - 0.33, 0.17) * bump(py - 0.035, 0.07), 0.7 * bump(px, 0.16) * bump(py + 0.475, 0.05)) : 0;
    return shade(1.08 - 0.8 * line);
  });

  // Yodarekake: the cloth rests on the shoulders and falls free from the widest part of the chest. The upper layer is shorter.
  const drape = (long, lift, rows, columns, tint, phase) => {
    const spread = 1.8;
    const shape = [];
    cloth.add(put(0, 0.38, 0), phase, (p, i) => shape[i], (m) => m.skin(rows, columns, (v, u) => {
      const a = (u * 2 - 1) * spread;
      const edge = 1 - 0.5 * Math.abs(u * 2 - 1) ** 3; // the hem rises in a curve to the ties behind the shoulders
      const h = 0.392 - long * v * edge - 0.006 * Math.sin(a * 5 + phase) * v * v;
      let [w, d] = [0, 0];
      for (let k = 0; k <= 8; k++) { const [rw, rd] = robe(lerp(h, 0.392, k / 8)); w = Math.max(w, rw); d = Math.max(d, rd); }
      const fold = lift + 0.0065 * v * Math.sin(a * 6 + phase + 0.8 * Math.sin(a * 2)) + 0.009 * v ** 3;
      shape.push([v * 0.05, 9, 9]);
      return put(Math.sin(a) * (w + fold), h, -Math.cos(a) * (d + fold));
    }, {
      inside: axis, closed: false, uv: (v, u) => [u * 0.9, v * 0.3],
      color: (p, r, c) => { const [v, a] = [r / rows, ((c / columns) * 2 - 1) * spread]; return tint.map((t) => t * (0.8 + 0.34 * Math.sin(a * 6 + phase + 0.8 * Math.sin(a * 2)) * v) * (r === rows ? 0.55 : r === 0 ? 0.6 : 1)); },
    }));
  };
  drape(0.165, 0.006, 4, 16, RED, 5.1);
  drape(0.1, 0.0115, 3, 16, [0.44, 0.022, 0.018], 5.9);
}

/** Roadside shrine in the wall (hokora), carved from pale tuff: a Jizo on a plinth, one candle and a small offering. */
function hokora(parts) {
  const { stone, flames, spill } = parts;
  const x = HOKORA_X;
  const floor = LANE_Y + 0.42;
  const block = (dx, y, z, w, h, d, s = 1) => quarry(parts, TUFF, () => stone.box([x + dx, y, z], [w, h, d], { color: ROCK.map((c) => c * s), chamfer: 0.016, stone: true, jitter: 0.05 }));
  const [back, step, plinth] = [WALL_Z + 0.46, WALL_Z + 0.05, floor + 0.17]; // z of the back wall and of the plinth, and its top. The hill behind rises over the sill, and these two hide it
  block(0, floor - 0.12, WALL_Z + 0.26, 0.94, 0.24, 0.72); // sill
  block(0, floor + 0.42, back + 0.1, 0.94, 1.04, 0.2, 0.92); // back
  block(0, plinth - 0.1, (step + back) / 2, 0.7, 0.2, back - step, 0.96);
  for (const s of [-1, 1]) block(s * 0.41, floor + 0.42, WALL_Z + 0.3, 0.13, 0.86, 0.62, 0.97);
  // Carved roof with lifted eaves.
  const half = [[0, 0.3], [0.2, 0.2], [0.42, 0.115], [0.62, 0.1], [0.64, 0.03], [0.4, 0.0], [0, 0.0]];
  const matrix = translate(x, floor + 0.84, WALL_Z + 0.16);
  for (let k = 0; k < 3; k++) for (const s of [-1, 1]) {
    const quad = [[half[k], half[k + 1]]].flatMap(([a, b]) => [[0, 0], [s * b[0], 0], [s * b[0], b[1]], [s * a[0], a[1]]]);
    quarry(parts, TUFF, () => stone.prism(k ? [[s * half[k][0], 0], [s * half[k + 1][0], 0.02], [s * half[k + 1][0], half[k + 1][1]], [s * half[k][0], half[k][1]]] : quad, 0.72, { matrix, color: ROCK.map((c) => c * 0.9), stone: true, jitter: 0 }));
  }
  block(0, floor + 1.16, WALL_Z + 0.16, 0.12, 0.09, 0.8, 0.9);

  jizo(parts, x, plinth, WALL_Z + 0.27, -0.42);
  // Candle on a dish, and an offering cup, on the sill before the plinth.
  const cx = x + 0.21;
  const cz = WALL_Z - 0.025;
  stone.lathe([[0.03, 0], [0.05, 0.012], [0.02, 0.016], [0, 0.016]], 12, { matrix: translate(cx, floor, cz), color: [0.4, 0.3, 0.2] });
  quarry(parts, TUFF, () => stone.lathe([[0.014, 0.01], [0.013, 0.1], [0, 0.1]], 9, { matrix: translate(cx, floor, cz), color: [2.4, 2.2, 1.9] }));
  quarry(parts, TUFF, () => stone.lathe([[0.022, 0], [0.032, 0.045], [0.027, 0.045], [0.017, 0.01], [0, 0.01]], 10, { matrix: translate(x - 0.2, floor, cz), color: [0.9, 0.95, 1.1] }));
  flames.add(flameGeometry(), { matrix: new THREE.Matrix4().makeScale(0.05, 0.05, 0.05).setPosition(cx, floor + 0.105, cz), color: (p) => (p.y < 0.2 ? [1.6, 0.7, 0.25] : p.y < 0.7 ? [7, 4, 1.4] : [3.6, 1.4, 0.3]) });
  // Candle light on the back of the niche, on its two sides, on the plinth and the sill, and down the wall. Pale stone sends it round the whole niche.
  spill.patch((s, t) => [x + (s - 0.5) * 0.68, plinth + 0.01 + t * 0.62, back - 0.004], 0, 0.26, 20.5);
  for (const side of [-1, 1]) spill.patch((s, t) => [x + side * 0.341, floor + 0.02 + t * 0.7, WALL_Z + 0.01 + s * 0.44], 0, side > 0 ? 0.2 : 0.14, 23.5 + side);
  spill.patch((s, t) => [x + (s - 0.5) * 0.68, plinth + 0.004, step + t * (back - step)], 0, 0.2, 21.5);
  spill.patch((s, t) => [x + (s - 0.5) * 0.7, floor + 0.004, WALL_Z - 0.09 + t * 0.14], 0, 0.22, 21.8);
  spill.patch((s, t) => { const z = 5.3 - t * 1.0; return [x + (s - 0.5) * 1.3, parts.ground(x, z) + 0.02, z]; }, 0, 0.06, 22.5);
  return V(cx, floor + 0.13, cz);
}

/** Short lantern post at the foot of the stairs. It gives the second lamp of the alley a source, and its own shadow falls on the wall behind it. */
function stairLantern(parts) {
  const { timber, stone } = parts;
  const [x, z] = [1.56, 4.95];
  stone.box([x, LANE_Y + 0.05, z], [0.26, 0.3, 0.26], { color: ROCK, chamfer: 0.04, stone: true });
  timber.box([x, LANE_Y + 1.12, z], [0.09, 1.9, 0.09], { color: FRAME, chamfer: 0.01 });
  timber.box([x, LANE_Y + 1.98, z - 0.16], [0.05, 0.06, 0.52], { color: FRAME });
  for (const s of [-1, 1]) timber.beam(V(x, LANE_Y + 2.24, z - 0.16), V(x + s * 0.24, LANE_Y + 2.12, z - 0.16), 0.62, 0.018, { color: SILVER });
  chochin(parts, x, LANE_Y + 1.94, z - 0.3);
  parts.site.round(x, z, 0.1);
  return { at: V(x, LANE_Y + 1.6, z - 0.3), post: { x, z, top: LANE_Y + 2.07, half: 0.05 } };
}

/* ================================================================== */
/* Villages down the valley                                           */
/* ================================================================== */

const VILLAGE_ROOF = [0.036, 0.041, 0.052];
const VILLAGE_WOOD = [0.055, 0.042, 0.034];
const VILLAGE_STONE = [0.1, 0.104, 0.108];

function village(parts, place, index, ground) {
  const { shells, lights, halos } = parts;
  const yaw = Math.atan2(place.face[0], place.face[1]);
  const next = shells.next.bind(shells);
  const levels = [];
  const site = (along, uphill, w, d) => {
    const [x, z] = villagePoint(place, along, uphill);
    // The ground mesh is coarse out here, so stand on the highest ground under the front and let the back cut into the hill.
    let high = -Infinity;
    let low = Infinity;
    for (let a = -1; a <= 1; a += 0.5) for (const b of [-0.5, -0.25, 0, 0.2]) {
      const [px, pz] = villagePoint(place, along + a * w * 0.5, uphill + b * d);
      const y = ground(px, pz);
      high = Math.max(high, y);
      low = Math.min(low, y);
    }
    return { x, z, y: Math.max(high, 0.9) + 0.35, low: Math.min(low, 0) };
  };
  const wall = (frame, w, d, low) => {
    frame.box(shells, 0, low / 2 - 1, 0, w, -low + 2, d, { color: VILLAGE_STONE, jitter: 0.25 });
    frame.box(shells, 0, 0.12, d / 2 - 0.15, w, 0.24, 0.3, { color: VILLAGE_STONE.map((c) => c * 1.25) });
  };
  const pane = (frame, u, y, o, w, h, power) => {
    const n = frame.out();
    const seed = lights.mesher.next();
    lights.mesher.face([frame.at(u - w / 2, y - h / 2, o), frame.at(u + w / 2, y - h / 2, o), frame.at(u + w / 2, y + h / 2, o), frame.at(u - w / 2, y + h / 2, o)], n, [[0, 0], [w, 0], [w, h], [0, h]], [1, 1, 1]);
    for (let k = 0; k < 4; k++) lights.extra.push(power, seed, index);
  };

  for (const [along, uphill, w, d, h, roof] of place.houses) {
    const s = site(along, uphill, w, d);
    const frame = new Frame(s.x, s.y, s.z, yaw + (next() - 0.5) * 0.24);
    wall(frame, w + 2, d + 2.2, s.low - s.y);
    frame.box(shells, 0, h / 2 + 0.2, 0, w, h + 0.4, d, { color: VILLAGE_WOOD, jitter: 0.3 });
    // Roof: straight gables (kirizuma), or a hipped skirt under a gable (irimoya).
    const y0 = h + 0.25;
    const eaveX = w / 2 + 0.75;
    const eaveZ = d / 2 + 0.95;
    const tint = shells.tone(VILLAGE_ROOF, 0.25);
    const quad = (points) => {
      const q = points.map((p) => frame.at(...p));
      const n = V(0, 0, 0).crossVectors(q[1].clone().sub(q[0]), q[2].clone().sub(q[0])).normalize();
      if (n.y < 0) n.negate();
      shells.face(q, n, q.map(() => [0, 0]), tint);
    };
    const hip = roof === 'irimoya' ? 0.42 : 0;
    const y1 = y0 + eaveZ * hip * 0.55;
    const [mx, mz] = hip ? [eaveX - eaveZ * hip, eaveZ * (1 - hip)] : [eaveX, eaveZ];
    const y2 = y1 + mz * 0.78;
    for (const t of [-1, 1]) {
      if (hip) {
        quad([[-eaveX, y0, t * eaveZ], [eaveX, y0, t * eaveZ], [mx, y1, t * mz], [-mx, y1, t * mz]]);
        quad([[t * eaveX, y0, -eaveZ], [t * eaveX, y0, eaveZ], [t * mx, y1, mz], [t * mx, y1, -mz]]);
      }
      quad([[-mx - 0.2, y1, t * mz], [mx + 0.2, y1, t * mz], [mx + 0.2, y2, 0], [-mx - 0.2, y2, 0]]);
      shells.face([frame.at(t * mx, y1, -mz), frame.at(t * mx, y1, mz), frame.at(t * mx, y2, 0)], frame.out(t, 0, 0), [[0, 0], [0, 0], [0, 0]], VILLAGE_WOOD);
      frame.box(shells, 0, y0 - 0.04, t * (eaveZ - 0.1), eaveX * 2, 0.14, 0.2, { color: VILLAGE_WOOD });
    }
    frame.box(shells, 0, y2 + 0.08, 0, mx * 2 + 0.6, 0.34, 0.36, { color: VILLAGE_ROOF });

    // Lit paper on the front, with dark bays between, and one or two windows round the corner.
    const bays = Math.max(3, Math.round(w / 1.55));
    for (let f = 0; f < (h > 4 ? 2 : 1); f++) for (let k = 0; k < bays; k++) {
      if (next() < 0.24) continue;
      pane(frame, lerp(-w / 2 + 0.75, w / 2 - 0.75, k / (bays - 1)), 1.45 + f * 2.3, d / 2 + 0.05, 1.12, f ? 0.95 : 1.5, 0.6 + next() * 0.55);
    }
    for (const t of [-1, 1]) if (next() < 0.7) {
      const side = new Frame(0, 0, 0, 0);
      side.matrix.copy(frame.matrix).multiply(new THREE.Matrix4().makeRotationY((t * Math.PI) / 2));
      pane(side, (next() - 0.5) * d * 0.4, 1.5, w / 2 + 0.05, 1.3, 1.2, 0.5 + next() * 0.4);
    }
    // Eave lanterns are always lit. Terrace lanterns wake with the ascent.
    for (const t of [-1, 1]) halos.dot(frame.at(t * w * 0.3, h - 0.25, eaveZ - 0.1), 0.5, 0.5, 0, index);
    for (let k = 0; k < 5; k++) halos.dot(frame.at((k / 4 - 0.5) * (w + 1.4), 0.75, d / 2 + 0.9), 0.62, 0.85, 1, index);
    halos.dot(frame.at(0, 1.6, d / 2 + 1), w * 0.85, 0.075, 0, index);
    levels.push(s);
  }

  if (place.torii) {
    const s = site(...place.torii, 4, 3);
    const frame = new Frame(s.x, s.y, s.z, yaw);
    wall(frame, 6, 3, s.low - s.y);
    const red = [0.2, 0.035, 0.022];
    for (const u of [-1.7, 1.7]) frame.box(shells, u, 2, 0, 0.34, 4.2, 0.34, { color: red });
    frame.box(shells, 0, 3.3, 0, 4.2, 0.3, 0.26, { color: red });
    frame.box(shells, 0, 4.15, 0, 5.3, 0.42, 0.42, { color: VILLAGE_ROOF });
    for (const u of [-2.3, 2.3]) halos.dot(frame.at(u, 1.3, 0.8), 0.7, 0.8, 0, index);
  }

  // Launch terraces: open stone platforms at the water side, full of lanterns when the ascent reaches the village.
  const launches = place.launch.map(([along, uphill]) => {
    const s = site(along, uphill, 8, 5);
    const frame = new Frame(s.x, s.y, s.z, yaw);
    wall(frame, 9, 6, s.low - s.y);
    for (let k = 0; k < 16; k++) halos.dot(frame.at((next() - 0.5) * 8, 0.6 + next() * 1.1, (next() - 0.5) * 5), 0.7, 1.15, 1, index);
    halos.dot(frame.at(0, 2.4, 0.5), 10, 0.16, 1, index);
    halos.dot(frame.at(0, 6, 0), 17, 0.07, 1, index);
    return V(s.x, s.y + 1.2, s.z);
  });
  return { name: place.name, source: place.source, centre: V(place.x, levels[0].y, place.z), launches };
}

/** Round lights that always face the visitor. wake is 1 for lights that follow the ascent. */
class Halos {
  constructor() { this.p = []; this.corner = []; this.light = []; this.i = []; this.seed = 0; }

  dot(at, radius, power, wake, index) {
    const base = this.p.length / 3;
    this.seed = (this.seed + 0.6180339) % 1;
    for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      this.p.push(at.x, at.y, at.z);
      this.corner.push(x, y, radius, this.seed);
      this.light.push(power, wake, index);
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

/* ================================================================== */
/* Materials                                                          */
/* ================================================================== */

const NOISE_GLSL = /* glsl */`
  float grain21(vec2 p) { vec3 q = fract(p.xyx * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
  float cloud21(vec2 p) {
    vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(grain21(i), grain21(i + vec2(1.0, 0.0)), f.x), mix(grain21(i + vec2(0.0, 1.0)), grain21(i + vec2(1.0, 1.0)), f.x), f.y);
  }
`;

/** Oiled washi with a lamp behind it. The kumiko grid shows as soft shadow, and the edges of a sheet go amber. */
function paneMaterial(washi, lamp) {
  const material = new THREE.MeshStandardMaterial({ map: washi.map, normalMap: washi.normalMap, roughnessMap: washi.roughnessMap, color: 0xd8bd92, emissive: EMBER });
  material.name = 'alley-shoji';
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTranslucency = { value: washi.translucencyMap };
    shader.uniforms.uLamp = lamp;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 pane;\nvarying vec3 vPane;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvPane = pane;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D uTranslucency;\nuniform float uLamp;\nvarying vec3 vPane;')
      .replace('#include <emissivemap_fragment>', /* glsl */`
        float sheet = texture2D(uTranslucency, vMapUv).r;
        vec2 cell = abs(fract(vPane.yz / vec2(0.225, 0.31)) - 0.5) * vec2(0.225, 0.31);
        vec2 toBar = vec2(0.1125, 0.155) - cell;
        float bar = 1.0 - 0.34 * (1.0 - smoothstep(0.004, 0.02, min(toBar.x, toBar.y)));
        totalEmissiveRadiance *= vPane.x * uLamp * bar * (0.32 + 0.82 * sheet * sheet);
        totalEmissiveRadiance.gb *= mix(vec2(0.82, 0.55), vec2(1.06, 1.25), clamp(vPane.x, 0.0, 1.0));`);
  };
  material.customProgramCacheKey = () => 'elsewhere-alley-shoji';
  return material;
}

/** Adds a second patch on top of the wind patch. */
function alsoPatch(material, key, patch) {
  const before = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => { before.call(material, shader, renderer); patch(shader); };
  material.customProgramCacheKey = () => `elsewhere-alley-${key}`;
}

const LEAN_GLSL = /* glsl */`
  vec3 top = (modelMatrix * vec4(anchor.xyz, 1.0)).xyz;
  vec3 air = transpose(mat3(modelMatrix)) * valleyWind(top, uWindTime) * 0.55; // the walls shelter the lane
  float speed = length(air.xz) + 1e-4;
  vec3 axis = vec3(air.z, 0.0, -air.x) / speed;
`;

function createLampMesh(parent, geometry, washi, wind, lamp) {
  const mesh = addMesh(parent, geometry, new THREE.MeshStandardMaterial({ map: washi.map, roughnessMap: washi.roughnessMap, vertexColors: true, emissive: 0xffffff }), 'alley-chochin', { cast: false });
  mesh.material.name = 'alley-chochin';
  windMesh(mesh, wind, 'alley-chochin', 'attribute vec4 anchor;\nattribute vec2 extra;', /* glsl */`
  ${LEAN_GLSL}
  float beat = uWindTime * 5.1 + anchor.w;
  float lean = 0.3 * speed / (speed + 3.2) + 0.022 * sin(beat) * min(1.6, 0.35 + speed * 0.4);
  mat3 swing = swayTurn(axis, -lean) * swayTurn(vec3(0.0, 0.0, 1.0), 0.016 * sin(beat * 0.83 + 1.3));
  p = anchor.xyz + swing * (p - anchor.xyz);
  n = swing * n;`);
  alsoPatch(mesh.material, 'chochin', (shader) => {
    shader.uniforms.uTranslucency = { value: washi.translucencyMap };
    shader.uniforms.uLamp = lamp;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vLamp;')
      .replace('#include <uv_vertex>', '#include <uv_vertex>\nvLamp = extra;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D uTranslucency;\nuniform float uLamp;\nvarying vec2 vLamp;')
      .replace('#include <emissivemap_fragment>', /* glsl */`
        // Bamboo ribs every 2 cm. They fade before they get finer than a pixel.
        float rib = abs(fract(vLamp.y * 19.0) - 0.5);
        float fine = clamp(1.0 - fwidth(vLamp.y * 19.0) * 1.6, 0.0, 1.0);
        float shade = mix(0.9, mix(1.0, 0.42, smoothstep(0.33, 0.48, rib)), fine);
        float facing = abs(dot(normal, normalize(vViewPosition)));
        float near = 0.17 / (0.17 + pow(abs(vLamp.y - 0.4), 2.0) * 1.15);
        vec3 glow = mix(vec3(0.60, 0.19, 0.045), vec3(1.0, 0.44, 0.105), smoothstep(0.15, 0.95, near * (0.45 + 0.55 * facing)));
        totalEmissiveRadiance = glow * near * mix(0.42, 1.0, pow(facing, 0.75)) * shade * (0.55 + 0.5 * texture2D(uTranslucency, vMapUv).r) * vLamp.x * uLamp * 0.92;`);
  });
  return mesh;
}

function createClothMesh(parent, geometry, fibre, wind) {
  const mesh = addMesh(parent, geometry, new THREE.MeshStandardMaterial({
    map: fibre.map, normalMap: fibre.normalMap, roughnessMap: fibre.roughnessMap, vertexColors: true, roughness: 0.95, side: THREE.DoubleSide,
  }), 'alley-noren', { cast: false });
  mesh.material.name = 'alley-noren';
  windMesh(mesh, wind, 'alley-cloth', 'attribute vec4 anchor;\nattribute vec3 extra;', /* glsl */`
  ${LEAN_GLSL}
  float hang = extra.x;
  float lag = uWindTime - hang * 0.34; // a gust runs down the cloth
  float lean = 0.62 * speed / (speed + 2.8);
  float ripple = (0.03 + 0.05 * speed) * sin(lag * 3.7 + anchor.w + dot(anchor.xz, vec2(5.0))) + 0.02 * speed * sin(lag * 8.3 + anchor.w * 2.1);
  mat3 swing = swayTurn(axis, -(lean + ripple) * hang);
  p = anchor.xyz + swing * (p - anchor.xyz);
  n = swing * n;`);
  // Resist-dyed crest: a ring round a lantern.
  alsoPatch(mesh.material, 'noren', (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vCrest;')
      .replace('#include <uv_vertex>', '#include <uv_vertex>\nvCrest = extra.yz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vCrest;')
      .replace('#include <color_fragment>', /* glsl */`#include <color_fragment>
        float ringAt = length(vCrest);
        float soft = fwidth(ringAt) + 0.012;
        float ring = 1.0 - smoothstep(0.055, 0.055 + soft, abs(ringAt - 0.93));
        float belly = length(vCrest * vec2(1.0 / 0.44, 1.0 / 0.6));
        float body = (1.0 - smoothstep(1.0, 1.0 + soft * 2.0, belly)) * step(abs(vCrest.y), 0.5);
        body *= smoothstep(0.02, 0.02 + soft, abs(abs(fract(vCrest.y * 4.0) - 0.5) - 0.5) / 4.0);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.5, 0.48, 0.42), clamp(ring + body, 0.0, 1.0) * 0.9);`);
  });
  return mesh;
}

function createChainMesh(parent, geometry, wind) {
  const mesh = addMesh(parent, geometry, new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.75, roughness: 0.42, side: THREE.DoubleSide }), 'alley-rain-chains', { cast: false });
  mesh.material.name = 'alley-copper';
  return windMesh(mesh, wind, 'alley-chain', 'attribute vec4 anchor;\nattribute float extra;', /* glsl */`
  ${LEAN_GLSL}
  // Held at the eave and in the basin, so the middle bows.
  p.xz += air.xz * 0.012 * sin(extra * 3.14159) + 0.006 * sin(extra * 3.14159) * vec2(sin(uWindTime * 2.7 + anchor.w), cos(uWindTime * 2.3 + anchor.w)) * min(speed, 2.0);`);
}

const additive = { transparent: true, depthWrite: false, blending: THREE.AdditiveBlending };

function spillMaterial(lamp) {
  return new THREE.ShaderMaterial({
    name: 'alley-light-spill',
    ...additive,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
    uniforms: { uLamp: lamp, uEmber: { value: EMBER } },
    vertexShader: /* glsl */`
      attribute vec3 shape;
      varying vec2 vAt; varying vec3 vShape; varying vec3 vW;
      void main() {
        vAt = uv; vShape = shape;
        vec4 w = modelMatrix * vec4(position, 1.0);
        vW = w.xyz;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: /* glsl */`
      uniform float uLamp; uniform vec3 uEmber;
      varying vec2 vAt; varying vec3 vShape; varying vec3 vW;
      ${SKY_GLSL}
      ${DIAGNOSTIC_GLSL}
      ${NOISE_GLSL}
      void main() {
        #if VIEW_MODE > 0
          discard;
        #endif
        // 4x MSAA reads the varyings a little outside the triangle. pow() of a negative base is NaN, which additive blending writes as black.
        vec2 at = clamp(vAt, 0.0, 1.0);
        float side = 1.0 - pow(abs(at.x * 2.0 - 1.0), 2.5);
        float light;
        if (vShape.x > 0.5) {
          // The whole paper sheet glows, so each point of the lane sees it past several slats. The bars are only a soft swell in the
          // light: about 2 to 1 at the sill, and none two thirds of the way out, where the penumbra is wider than a slat.
          float swell = 0.36 * (1.0 - smoothstep(0.0, 0.66, at.y)) * clamp(1.5 - fwidth(vAt.x * vShape.x) * 2.5, 0.0, 1.0);
          float bars = 0.58 * (1.0 - swell * cos(6.2832 * vAt.x * vShape.x));
          light = bars * side * pow(max(1.0 - at.y, 0.0), 1.6) * smoothstep(0.0, 0.18, at.y) * 1.2; // bright near the sill, gone before the middle of the lane
        } else {
          vec2 q = (at - vec2(0.5, 0.36)) * vec2(2.0, 1.55);
          light = pow(max(0.0, 1.0 - dot(q, q)), 1.6);
        }
        // Wet stone catches the light in patches, and dry joints lose it.
        vec2 ground = vW.xz * 6.5 + vW.y * 5.0;
        float damp = 0.55 + 0.65 * cloud21(ground) + 0.5 * pow(max(cloud21(ground * 3.7), 0.0), 3.0);
        // At a low angle a wet stone mirrors the window instead of soaking its light up.
        float low = pow(max(1.0 - abs(normalize(cameraPosition - vW).y), 0.0), 3.0);
        damp += 1.6 * low * smoothstep(0.55, 0.8, cloud21(ground * 1.9 + 3.0));
        vec3 color = uEmber * vec3(1.04, 0.9, 0.8) * light * vShape.y * uLamp * damp * (1.0 - valleyHaze(cameraPosition, vW));
        gl_FragColor = vec4(color, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
}

/** Mist on the upper stairs and thin shafts from the lattice. aim: x warmth, y strength, z kind (0 mist, 1 shaft). */
function mistMaterial(wind, lamp) {
  return new THREE.ShaderMaterial({
    name: 'alley-mist',
    ...additive,
    side: THREE.DoubleSide,
    uniforms: { ...wind.uniforms, uLamp: lamp, uEmber: { value: EMBER } },
    vertexShader: /* glsl */`
      attribute vec3 aim;
      varying vec2 vAt; varying vec3 vAim; varying vec3 vW;
      void main() {
        vAt = uv; vAim = aim;
        vec4 w = modelMatrix * vec4(position, 1.0);
        vW = w.xyz;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: /* glsl */`
      uniform float uWindTime; uniform float uLamp; uniform vec3 uEmber;
      varying vec2 vAt; varying vec3 vAim; varying vec3 vW;
      ${SKY_GLSL}
      ${DIAGNOSTIC_GLSL}
      ${NOISE_GLSL}
      void main() {
        #if VIEW_MODE > 0
          discard;
        #endif
        vec2 at = clamp(vAt, 0.0, 1.0); // MSAA reads vAt outside the sheet: see alley-light-spill
        vec2 edge = smoothstep(vec2(0.0), vec2(0.34), at) * smoothstep(vec2(0.0), vec2(0.34), 1.0 - at);
        vec2 drift = vW.xy * 0.75 + vec2(uWindTime * 0.07, -uWindTime * 0.03) + vW.z * 0.6;
        float cloud = cloud21(drift) * 0.62 + cloud21(drift * 2.3 + 4.0) * 0.38;
        float amount = vAim.z < 0.5
          ? edge.x * edge.y * smoothstep(0.22, 0.85, cloud)
          : edge.x * pow(max(1.0 - at.y, 0.0), 1.4) * smoothstep(0.0, 0.06, at.y) * (0.6 + 0.5 * cloud);
        amount *= vAim.y;
        amount *= smoothstep(0.35, 1.6, distance(vW, cameraPosition)); // no hard cut at the eye
        vec3 cool = valleyHorizon(normalize(vW - cameraPosition)) * 0.9;
        gl_FragColor = vec4(mix(cool, uEmber * uLamp, vAim.x) * amount, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
}

const villageStarts = NEIGHBORHOODS.map(({ start }) => start.toFixed(3));
const WAKE_GLSL = /* glsl */`
  uniform float uAscent;
  float villageWake(float index) {
    float start = index < 0.5 ? ${villageStarts[0]} : index < 1.5 ? ${villageStarts[1]} : ${villageStarts[2]};
    return smoothstep(start, start + 0.34, uAscent);
  }
`;

function windowMaterial(ascent) {
  return new THREE.ShaderMaterial({
    name: 'village-shoji',
    side: THREE.DoubleSide,
    uniforms: { uAscent: ascent, uEmber: { value: EMBER } },
    vertexShader: /* glsl */`
      attribute vec3 extra;
      ${WAKE_GLSL}
      varying vec2 vAt; varying vec2 vLight; varying vec3 vW; varying vec3 vN;
      void main() {
        vAt = uv;
        vLight = vec2(extra.x * (1.0 + 0.3 * villageWake(extra.z)), extra.y);
        vec4 w = modelMatrix * vec4(position, 1.0);
        vW = w.xyz; vN = mat3(modelMatrix) * normal;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: /* glsl */`
      uniform vec3 uEmber;
      varying vec2 vAt; varying vec2 vLight; varying vec3 vW; varying vec3 vN;
      ${SKY_GLSL}
      ${DIAGNOSTIC_GLSL}
      void main() {
        // The paper grid fades to its mean before it gets finer than a pixel.
        vec2 grid = abs(fract(vAt / vec2(0.37, 0.4)) - 0.5) * 2.0;
        float fine = clamp(1.0 - max(fwidth(vAt.x), fwidth(vAt.y)) * 5.0, 0.0, 1.0);
        float bars = mix(0.8, smoothstep(0.98, 0.8, max(grid.x, grid.y)), fine);
        vec3 glow = uEmber * mix(vec3(1.0, 0.86, 0.7), vec3(1.0, 1.12, 1.35), vLight.y) * vLight.x * bars * (1.15 - 0.3 * vAt.y);
        // Lit windows carry through mist better than dark walls do.
        float haze = valleyHaze(cameraPosition, vW);
        vec3 color = glow * pow(max(1.0 - haze, 0.0), 0.6) * 1.15 + valleyAir(normalize(vW - cameraPosition)) * haze * 0.6;
        gl_FragColor = vec4(diagnose(color, normalize(vN)), 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
}

function haloMaterial(wind, ascent) {
  return new THREE.ShaderMaterial({
    name: 'village-launch-halos',
    ...additive,
    side: THREE.DoubleSide, // the river mirror turns the winding round
    uniforms: { ...wind.uniforms, uAscent: ascent, uEmber: { value: EMBER } },
    vertexShader: /* glsl */`
      attribute vec4 corner; attribute vec3 light;
      uniform float uWindTime;
      ${WAKE_GLSL}
      ${SKY_GLSL}
      varying vec2 vAt; varying float vPower;
      void main() {
        float wake = villageWake(light.z);
        // Each family lights its lantern at its own moment.
        float own = clamp(wake * 1.7 - corner.w * 0.7, 0.0, 1.0);
        float swell = 1.0 + 0.07 * sin(uWindTime * (4.4 + corner.w * 3.0) + corner.w * 40.0);
        vPower = light.x * mix(1.0, 0.05 + 0.95 * own, light.y) * swell;
        vAt = corner.xy;
        vec4 view = viewMatrix * modelMatrix * vec4(position, 1.0);
        vec3 w = (modelMatrix * vec4(position, 1.0)).xyz;
        float haze = valleyHaze(cameraPosition, w);
        vPower *= pow(max(1.0 - haze, 0.0), 0.55);
        view.xy += corner.xy * corner.z * (1.0 + haze * 0.7); // mist spreads the light
        view.xyz *= 1.0 - 0.8 / max(length(view.xyz), 2.0);
        gl_Position = projectionMatrix * view;
      }`,
    fragmentShader: /* glsl */`
      uniform vec3 uEmber;
      varying vec2 vAt; varying float vPower;
      ${SKY_GLSL}
      ${DIAGNOSTIC_GLSL}
      void main() {
        #if VIEW_MODE > 0
          discard;
        #endif
        float r2 = dot(vAt, vAt);
        float rim = max(0.0, 1.0 - r2);
        float core = rim * rim / (1.0 + 14.0 * r2);
        gl_FragColor = vec4(mix(uEmber, vec3(1.0, 0.62, 0.26), core) * core * vPower, 1.0);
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
 * @param {WindField} [options.windField] the shared valley wind. Without it the alley runs its own clock
 * @param {(x: number, z: number) => number} options.terrainHeightFn
 * @param {object} [options.glowUniforms] from Atmosphere.js. The alley takes only places that no lamp uses
 * @param {boolean} [options.includeLegacyVillages] the three older villages. Leave it false where ValleySettlement.js builds the town
 */
export function createRiversideTimberAlley({ textures, windField, terrainHeightFn, glowUniforms = null, includeLegacyVillages = false }) {
  const wind = windField ?? new WindField();
  const group = new THREE.Group();
  group.name = 'riverside-timber-alley';
  const near = new THREE.Group();
  near.name = 'alley';
  const far = new THREE.Group();
  far.name = 'valley-villages';
  group.add(near);
  if (includeLegacyVillages) group.add(far);
  const lib = acquireMaterials(textures);
  const washi = textures.get('washi');
  const lamp = { value: 1 };
  const ascent = { value: 0 };
  const site = new Site([0, 0, 0], 0);

  const inverses = new Map();
  const parts = {
    site,
    ground: terrainHeightFn,
    inverse(frame) { if (!inverses.has(frame)) inverses.set(frame, frame.matrix.clone().invert()); return inverses.get(frame); },
    timber: new Mesher(901), stone: new Mesher(902), tiles: new Mesher(903), paving: new Mesher(904), water: new Mesher(905), flames: new Mesher(906),
    steps: new Mesher(914), stepStone: [], stepTread: [], ends: [], panes: new Panes(907), spill: new Spill(), cloth: new Hanging(908, 3), lamps: new Hanging(909, 2), copper: new Hanging(910, 1),
    mason: [], boulder: [], chance: new Mesher(915).next, shells: new Mesher(911), lights: new Hanging(912, 3), halos: new Halos(),
  };

  /* ---------- alley ---------- */
  const left = townHouse(parts, LEFT);
  const right = townHouse(parts, RIGHT);
  furnish(parts, left, right);
  paveLane(parts);
  climb(parts);
  hillGate(parts);
  const candleAt = hokora(parts);
  const stair = stairLantern(parts);
  for (const [x0, x1] of WALLS) wallFooting(parts, x0, x1); // last, so the chance order of the other stones stays the same
  hillCrags(parts);
  // Warm pools under the gate lanterns.
  parts.spill.patch((s, t) => [(s - 0.5) * 2.0, LANDING.y + 0.03, LANDING.z0 + t * 1.0], 0, 0.13, 30);
  // Rain and splash keep the foot of each wall dark. Eaves shade the boards below them.
  parts.timber.shade((x, y, z) => {
    if (z > 5.4 || Math.abs(x) < 2.1) return 1;
    const h = y - LANE_Y;
    return lerp(0.55, 1, clamp((h - 0.2) / 0.6, 0, 1)) * (h > 1.9 && h < 2.6 ? 0.72 : 1);
  });

  // Mist sheets climb with the stairs. Shafts lean from the lattice windows to the lane.
  const mist = new Mesher(913);
  const aim = [];
  const veil = (points, warmth, strength, kind) => {
    mist.face(points, V(0, 0, 1), [[0, 0], [1, 0], [1, 1], [0, 1]], [1, 1, 1]);
    for (let k = 0; k < 4; k++) aim.push(warmth, strength, kind);
  };
  [[0.6, 5.5, 9.4, 4.6, 2.6, 0.32, 0.1], [2.0, 6.1, 10.8, 5.2, 3.0, 0.16, 0.13], [2.4, 6.7, 12.4, 6.4, 3.4, 0.08, 0.16], [1.6, 7.3, 14.2, 9, 4.2, 0.02, 0.2]]
    .forEach(([x, y, z, w, h, warmth, strength]) => veil([V(x - w / 2, y, z), V(x + w / 2, y, z), V(x + w / 2, y + h, z), V(x - w / 2, y + h, z)], warmth, strength, 0));
  const shaft = (frame, a, b) => { for (let k = 0; k < 4; k++) { const u = lerp(a, b, (k + 0.5) / 4); veil([frame.at(u - 0.09, 1.95, 0.13), frame.at(u + 0.09, 1.95, 0.13), frame.at(u + 0.16, 0.05, 1.5), frame.at(u - 0.16, 0.05, 1.5)], 1, 0.03, 1); } };
  shaft(left, 3.1, 4.4);
  shaft(right, 0.1, 1.45);
  shaft(right, 1.65, 3.0);

  const stoneMaterial = createGranite(textures, { moss: 0.8, relief: 0.75 });
  stoneMaterial.vertexColors = true;
  stoneMaterial.name = 'alley-granite';
  const ripples = textures.get('water').normalMap.clone();
  ripples.needsUpdate = true;
  const waterMaterial = new THREE.MeshStandardMaterial({ name: 'alley-water', color: 0x0b1015, roughness: 0.07, normalMap: ripples, normalScale: new THREE.Vector2(0.35, 0.35) });
  addLanternGloss(waterMaterial, 0.6); // gold on the running water beside each lamp

  addMesh(near, parts.timber, lib.timber, 'alley-timber');
  const stoneGeometry = parts.stone.build();
  while (parts.mason.length < parts.stone.count * 3) parts.mason.push(0);
  while (parts.boulder.length < parts.stone.count * 2) parts.boulder.push(0);
  stoneGeometry.setAttribute('aMason', new THREE.Float32BufferAttribute(parts.mason, 3));
  stoneGeometry.setAttribute('aBoulder', new THREE.Float32BufferAttribute(parts.boulder, 2)); // the crags of the hill are wild rock
  addMesh(near, stoneGeometry, stoneMaterial, 'alley-stone');
  const stepMaterial = createGranite(textures, { moss: 0.8, relief: 0.75 }).userData.blocks(); // each stone turns and shifts the tile, so no stain comes back on the next riser
  stepMaterial.vertexColors = true;
  stepMaterial.name = 'alley-steps-granite';
  const stepGeometry = parts.steps.build();
  stepGeometry.setAttribute('aStone', new THREE.Float32BufferAttribute(parts.stepStone, 3));
  stepGeometry.setAttribute('aTread', new THREE.Float32BufferAttribute(parts.stepTread, 2));
  addMesh(near, stepGeometry, stepMaterial, 'alley-steps');
  addMesh(near, parts.tiles, lib.kawara, 'alley-kawara');
  // The round eave ends face the visitor at arm's length. On the roof material they are smooth enough (about 0.17) to mirror the pale sky.
  const eaveEndMaterial = new THREE.MeshStandardMaterial({ name: 'alley-eave-ends', color: 0x383d46, roughness: 0.4, metalness: 0.1 });
  const small = [
    addInstances(near, eaveEndGeometry(), eaveEndMaterial, parts.ends, 'alley-eave-ends'),
    addMesh(near, hillGrowth(terrainHeightFn), new THREE.MeshStandardMaterial({ name: 'alley-hill-growth', vertexColors: true, roughness: 0.92, side: THREE.DoubleSide }), 'alley-hill-growth', { cast: false }),
    addMesh(near, parts.paving, lib.pebble, 'alley-paving', { cast: false }),
    addMesh(near, parts.water, waterMaterial, 'alley-water', { cast: false }),
    addMesh(near, parts.flames, lib.flame, 'alley-candle', { cast: false, receive: false }),
  ];
  const paneMesh = addMesh(near, parts.panes.build(), paneMaterial(washi, lamp), 'alley-shoji', { cast: false });
  paneMesh.userData.diagnosticMaterials = {
    white: new THREE.MeshStandardMaterial({ color: 0xc8c8c8, roughness: 1 }),
    normals: new THREE.MeshNormalMaterial(),
  };
  createLampMesh(near, parts.lamps.build(), washi, wind, lamp);
  small.push(createClothMesh(near, parts.cloth.build(), lib.fibre, wind), createChainMesh(near, parts.copper.build(), wind));
  const spillMesh = withDiagnostics(addMesh(near, parts.spill.build(), spillMaterial(lamp), 'alley-light-spill', { cast: false, receive: false }));
  spillMesh.renderOrder = 1;
  const mistGeometry = mist.build();
  mistGeometry.setAttribute('aim', new THREE.Float32BufferAttribute(aim, 3));
  const mistMesh = withDiagnostics(addMesh(near, mistGeometry, mistMaterial(wind, lamp), 'alley-mist', { cast: false, receive: false }));
  mistMesh.renderOrder = 3;
  // Layer 1 stays out of the river mirror.
  for (const mesh of [...small, spillMesh, mistMesh]) mesh.layers.set(1);

  /* ---------- lamps: none has a shadow map, and each ends inside the alley ---------- */
  const gatePosts = [-1.1, 1.1].map((x) => ({ x, z: GATE_Z, top: LANDING.y + 2.34, half: 0.1 }));
  const lamps = [
    // name, place, power, distance, flicker seed, the post that carries it
    ['entry-lantern', left.at(2.25, 1.75, 0.78), 4, 7.5, 2],
    ['stair-lantern', stair.at, 5, 9, 7, stair.post],
    ['gate-lanterns', V(0, LANDING.y + 1.85, GATE_Z - 0.4), 3.4, 7, 11],
    ['right-lattice', right.at(2.3, 1.8, 0.72), 2.8, 6.5, 5],
    ['hokora-candle', candleAt.clone().add(V(0, 0.03, -0.02)), 0.4, 2.2, 13],
  ].map(([name, position, power, distance, seed, post = null]) => {
    const light = new THREE.PointLight(EMBER, power, distance, 2);
    light.name = `alley-${name}`;
    light.position.copy(position);
    near.add(light);
    return { name, position, power, distance, seed, post, light };
  });
  const removePosts = [stair.post, ...gatePosts].map(standPost);
  const lightAnchors = lamps.map(({ name, position, power, distance, light }) => ({ name, position, color: 0xffa95c, intensity: power, distance, light }));
  /** For setGlow in Atmosphere.js. power has no flicker in it. */
  const glowAnchors = lamps.map(({ name, position, power, distance, seed, post }) => ({ name, position, color: EMBER, power, radius: distance, postAxis: post, solo: false, seed }));

  /* ---------- villages ---------- */
  const villages = [];
  if (includeLegacyVillages) {
    villages.push(...NEIGHBORHOODS.map((place, index) => village(parts, place, index, terrainHeightFn)));
    const shellMaterial = new THREE.MeshStandardMaterial({ name: 'village-timber', vertexColors: true, roughness: 0.82 });
    addMesh(far, parts.shells, shellMaterial, 'village-houses', { cast: false, receive: false });
    const windowGeometry = parts.lights.mesher.build();
    windowGeometry.setAttribute('extra', new THREE.Float32BufferAttribute(parts.lights.extra, 3));
    withDiagnostics(addMesh(far, windowGeometry, windowMaterial(ascent), 'village-shoji', { cast: false, receive: false }));
    const haloMesh = withDiagnostics(addMesh(far, parts.halos.build(), haloMaterial(wind, ascent), 'village-launch-halos', { cast: false, receive: false }));
    haloMesh.frustumCulled = false; // the shader widens each point
    haloMesh.renderOrder = 2;
  }

  /* ---------- solids ---------- */
  site.box(LEFT.x - LEFT.depth, LEFT.x + 0.12, LEFT.z - LEFT.length - 0.05, LEFT.z + 0.05);
  site.box(RIGHT.x - 0.12, RIGHT.x + RIGHT.depth, RIGHT.z - 0.05, RIGHT.z + RIGHT.length + 0.05);
  { const p = left.at(0.5, 0, 0.2); site.box(p.x - 0.2, p.x + 0.17, p.z - 0.42, p.z + 0.42); } // firewood
  const cheek = ALLEY_STAIRS.half + 0.03;
  site.box(-3.8, -cheek, WALL_Z - 0.1, 8.2);
  site.box(cheek, 3.6, WALL_Z - 0.1, 7.6);
  for (const s of [-1, 1]) {
    site.box(Math.min(s * cheek, s * (cheek + 0.24)), Math.max(s * cheek, s * (cheek + 0.24)), ALLEY_STAIRS.z0 - 0.2, WALL_Z);
    site.round(s * 1.1, GATE_Z, 0.13);
  }
  site.box(-3.8, LANDING.x0, 8.0, 10);
  site.box(-1, 4, LANDING.z1 - 0.08, 14); // the closed upper flight
  site.box(LANDING.x1, 4, 7.4, 10);
  site.box(cheek, LANDING.x1, 7.0, LANDING.z0 - 0.02);

  /** Height of the stairs and landing, or null away from them. */
  const stairHeight = (x, z) => {
    if (Math.abs(x) <= cheek + 0.1 && z > ALLEY_STAIRS.z0 && z < LANDING.z0) return LANE_Y + ALLEY_STAIRS.rise * Math.min(ALLEY_STAIRS.count, Math.ceil((z - ALLEY_STAIRS.z0) / ALLEY_STAIRS.run));
    if (x > LANDING.x0 - 0.4 && x < LANDING.x1 + 0.2 && z >= LANDING.z0 && z < LANDING.z1) return LANDING.y;
    return null;
  };

  const claimed = [];
  let frames = 0;
  /** Takes free places in the shared glow list once the scene has filled its own. */
  function claimGlows() {
    for (const anchor of glowAnchors.filter((a) => a.power > 1)) {
      const slot = glowUniforms.uGlowPos.value.findIndex((p, k) => p.y < -900 && !claimed.some((c) => c.slot === k));
      if (slot < 0) return;
      claimed.push({ slot, anchor });
    }
  }
  /** The slow part of the flame, because each lamp here stands for more than one flame. */
  const steady = (time, seed) => 1 + (flicker(time, seed) - 1) * 0.6;

  const api = {
    group,
    lightAnchors,
    glowAnchors,
    /** Where each older village sends its lanterns up: { name, source, centre, launches }. Empty without includeLegacyVillages. */
    neighborhoods: villages,

    update(dt, time) {
      if (!windField) wind.update(time);
      const flame = flicker(time, 3);
      lamp.value = 1 + (flame - 1) * 0.35;
      for (const { light, power, seed } of lamps) light.intensity = power * steady(time, seed);
      ripples.offset.y = -(time * 0.22) % 1;
      if (glowUniforms && ++frames === 3) claimGlows();
      for (const { slot, anchor } of claimed) setGlow(slot, anchor, steady(time, anchor.seed), glowUniforms);
    },

    /** { y, surface, walkable } on the shrine stairs and their landing, and null elsewhere. Ask this before the valley's own ground. */
    getGroundInfo(x, z) {
      const y = stairHeight(x, z);
      return y === null ? null : { y, surface: 'stone', walkable: true };
    },

    /** Changes x and z of pos. Without getGroundInfo above, the stairs stop the walker at the first tread. */
    resolveCollision(pos, radius) {
      let moved = site.resolve(pos, radius);
      const y = stairHeight(pos.x, pos.z);
      if (y !== null && pos.y !== undefined && y - pos.y > ALLEY_STAIRS.rise * 1.3 && pos.z < LANDING.z0) {
        pos.z = ALLEY_STAIRS.z0 + ALLEY_STAIRS.run * Math.max(0, Math.floor((pos.y - LANE_Y) / ALLEY_STAIRS.rise + 1.01)) - 0.001;
        moved = true;
      }
      return moved;
    },

    /** 0 is the quiet valley. By 1 the ascent has passed from the riverbank to the hillside shrine and the far bend. */
    setAscentPhase(phase) { ascent.value = clamp(Number.isFinite(phase) ? phase : 0, 0, 1); },

    getStats() {
      const count = (parent) => {
        const total = { drawCalls: 0, triangles: 0 };
        parent.traverse((object) => { if (object.isMesh) { total.drawCalls++; total.triangles += (object.geometry.index.count / 3) * (object.isInstancedMesh ? object.count : 1); } });
        return total;
      };
      const a = count(near);
      const b = count(far);
      return { drawCalls: a.drawCalls + b.drawCalls, triangles: a.triangles + b.triangles, alley: a, neighborhoods: b, pointLights: lamps.length, ascentPhase: ascent.value };
    },

    dispose() {
      for (const { slot } of claimed) clearGlow(slot, glowUniforms);
      for (const remove of removePosts) remove();
      const shared = new Set([lib.timber, lib.granite, lib.kawara, lib.pebble, lib.flame]);
      group.traverse((object) => {
        if (!object.isMesh) return;
        if (!shared.has(object.material)) object.material.dispose();
        for (const material of Object.values(object.userData.diagnosticMaterials ?? {})) material.dispose();
      });
      disposeTree(group);
      ripples.dispose();
      lib.release();
    },
  };
  return api;
}
