import * as THREE from 'three';
import { V, attribute, beam, merge, place, random, rock, round, squared, sweep, turn, wear } from './geometry.js';
import { BRIDGE, FLIGHTS, HAIDEN, HAIDEN_Y, LANDING_Y, SHRINE_COURT, SHRINE_STAIRS, STAIR_HALF, TERRACE_Y, WATER_Y, deckHeight, fbm, shrineStairAt } from '../world/layout.js';

const deg = Math.PI / 180;
const solid = (geometry, material, name) => {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = name;
  mesh.castShadow = mesh.receiveShadow = true;
  return mesh;
};

/* ---------- stone ---------- */

/** Cut blocks carry aStone and aTread, so they take the block variant of the granite. */
const blocksOf = (granite) => granite.userData.blocks?.() ?? granite;
/** Metres over which moss and dirt gather beside a joint. */
const JOINT = 0.11;

/**
 * A hand-split slab: slightly out of true, with worn, rounded arrises. Origin is the middle of its top. ragged: metres its edges wander.
 * Each slab comes from its own place in the quarry: aStone shifts the tile and gives the slab its own tone. broken: metres its corners have lost.
 */
export function slab(width, height, depth, seed, pitch = 0.12, ragged = 0.004, broken = 0) {
  const next = random(seed * 977 + 5);
  const geometry = new THREE.BoxGeometry(width, height, depth, Math.max(4, Math.round(width / pitch)), 3, Math.max(3, Math.round(depth / pitch)));
  geometry.translate(0, -height / 2, 0);
  const { position } = geometry.attributes;
  const p = V(0, 0, 0);
  const phase = next() * 9;
  const r = 0.022;
  const own = [next(), next(), next()];
  const joint = new Float32Array(position.count * 2);
  for (let i = 0; i < position.count; i++) {
    p.fromBufferAttribute(position, i);
    joint[i * 2 + 1] = Math.max(0, 1 - Math.min(width / 2 - Math.abs(p.x), depth / 2 - Math.abs(p.z)) / JOINT);
    // Pull the edges in to a small radius.
    const core = V(THREE.MathUtils.clamp(p.x, -width / 2 + r, width / 2 - r), THREE.MathUtils.clamp(p.y, -height + r, -r), THREE.MathUtils.clamp(p.z, -depth / 2 + r, depth / 2 - r));
    const out = p.clone().sub(core);
    if (out.lengthSq() > 1e-9) p.copy(core).add(out.normalize().multiplyScalar(r));
    const chip = Math.sin(p.x * 23 + phase) * Math.sin(p.z * 19 - phase * 2) + Math.sin(p.x * 51 + p.y * 40 + phase) * 0.5;
    const edge = Math.max(Math.abs(p.x) / (width / 2), Math.abs(p.z) / (depth / 2)) ** 6;
    p.y -= edge * 0.006 * (1 + chip) + 0.004 * Math.cos(p.x * 2.1 + phase);
    p.x += chip * 0.004 * edge;
    const [px, pz] = [p.x, p.z];
    p.z += (Math.sin(px * 9 + phase) * 0.007 + ragged * (Math.sin(px * 5.3 + phase * 3 + Math.sign(pz)) + 0.6 * Math.sin(px * 14 + phase * 5))) * edge;
    p.x += ragged * (Math.sin(pz * 6.1 + phase * 7 + Math.sign(px)) + 0.6 * Math.sin(pz * 15 + phase)) * edge;
    if (broken) { // each corner has lost a piece of its own size
      const lost = broken * Math.max(0, Math.abs(px) / (width / 2) + Math.abs(pz) / (depth / 2) - 1.65) * (1.6 + 0.9 * Math.sin(phase * 5 + Math.sign(px) * 2 + Math.sign(pz) * 3.7));
      p.x -= Math.sign(px) * lost;
      p.z -= Math.sign(pz) * lost * 0.7;
    }
    position.setXYZ(i, p.x, p.y, p.z);
  }
  geometry.computeVertexNormals();
  geometry.deleteAttribute('uv'); // the granite reads its tile from the place in the world
  geometry.setAttribute('aTread', new THREE.BufferAttribute(joint, 2));
  return attribute(geometry, 'aStone', 3, () => own);
}

/** Years of feet: fn(x, z) is 0 to 1. The stone is pale there and a few millimetres lower. */
function tread(geometry, fn) {
  const { position, normal, aTread } = geometry.attributes;
  for (let i = 0; i < position.count; i++) {
    const worn = THREE.MathUtils.clamp(fn(position.getX(i), position.getZ(i)), 0, 1);
    aTread.setX(i, worn);
    position.setY(i, position.getY(i) - 0.006 * worn * Math.max(0, normal.getY(i)));
  }
  return geometry;
}
/** The way wanders a little, as people do. across: metres from the middle line. */
const footfall = (across, along, half) => Math.exp(-(((across + 0.12 * Math.sin(along * 0.9)) / half) ** 2));

/** Where moss has settled on the far bank and the shrine way, 0 to 1. It goes by the place and not by the stone, so one patch runs over several stones and fades out on a face. */
export const mossColony = (x, z) => THREE.MathUtils.smoothstep(fbm(x * 1.9 + 7, z * 1.9, 2) + 0.55 * fbm(x * 5.3, z * 5.3 + 5, 2), -0.42, 0.22);

/** Lets the moss of a laid stone follow mossColony. aTread.y then goes below 0 where the face stays bare, and moss holds longest beside a joint. */
function creep(geometry) {
  const { position, aTread } = geometry.attributes;
  for (let i = 0; i < position.count; i++) {
    const settled = mossColony(position.getX(i), position.getZ(i));
    const joint = aTread.getY(i);
    aTread.setY(i, joint * (0.4 + 0.6 * settled) - 1.7 * (1 - settled) * (1 - 0.5 * joint));
  }
  return geometry;
}

/** A split fieldstone, laid in the ground. sides: [x, z] of its edge in order round (x, z). Its arris is broken and round, and its face is a little uneven. */
function fieldstone(x, z, y, sides, seed) {
  const next = random(seed * 977 + 11);
  const own = [next(), next(), next()];
  const [tiltX, tiltZ] = [(next() - 0.5) * 0.03, (next() - 0.5) * 0.03];
  const rings = [[0.4, 0.002, 0], [0.74, 0, 0.12], [0.9, -0.007, 0.6], [0.985, -0.024, 1], [1.01, -0.055, 1], [0.95, -0.12, 1]]; // share of the way out, height, nearness to the joint
  const position = [x, y + 0.003, z];
  const joint = [0, 0];
  for (const [share, drop, near] of rings) for (const [sx, sz] of sides) {
    const [dx, dz] = [(sx - x) * share, (sz - z) * share];
    position.push(x + dx, y + drop + dx * tiltX + dz * tiltZ + 0.007 * fbm((x + dx) * 5, (z + dz) * 5, 2), z + dz);
    joint.push(0, near);
  }
  const n = sides.length;
  const index = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    index.push(0, 1 + j, 1 + i);
    for (let r = 0; r < rings.length - 1; r++) { const [a, b] = [1 + r * n + i, 1 + r * n + j]; index.push(a, b, a + n, b, b + n, a + n); }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute('aTread', new THREE.Float32BufferAttribute(joint, 2));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  return attribute(geometry, 'aStone', 3, () => own);
}

/**
 * Paving of fieldstones that fit each other, as in an old garden path. No two have one shape or size, and the gravel shows between them.
 * Each stone is the ground nearest to its own point. area: [x0, x1, z0, z1]. inside(x, z) says which points get a stone. size: metres between two points.
 */
function fieldPaving(area, size, y, seed, inside) {
  const next = random(seed);
  const [x0, x1, z0, z1] = area;
  const points = [];
  for (let z = z0 - size; z < z1 + size; z += size * 0.86) for (let x = x0 - size; x < x1 + size; x += size) points.push([x + (next() - 0.5) * size * 0.95, z + (next() - 0.5) * size * 0.8]);
  const around = 22;
  const stones = [];
  points.forEach(([x, z], k) => {
    const [gap, turn, lift, left] = [0.014 + next() * 0.026, next() * 6.3, next() * 0.012, next()];
    if (!inside(x, z) || left < 0.07) return;
    const near = points.filter(([px, pz], i) => i !== k && Math.hypot(px - x, pz - z) < size * 2.6);
    const reach = Array.from({ length: around }, (_, i) => {
      const [c, s] = [Math.cos((i / around) * Math.PI * 2), Math.sin((i / around) * Math.PI * 2)];
      let far = size * 0.78; // the outer stones have no neighbour to stop them
      for (const [px, pz] of near) { const toward = (px - x) * c + (pz - z) * s; if (toward > 0.01) far = Math.min(far, ((px - x) ** 2 + (pz - z) ** 2) / 2 / toward); }
      return far;
    });
    const sides = reach.map((own, i) => {
      const a = (i / around) * Math.PI * 2;
      const round = own * 0.5 + (reach[(i + 1) % around] + reach[(i + around - 1) % around]) * 0.25; // the corners are worn off
      const r = Math.max(0.06, Math.min(own, round) - gap - 0.014 * (1 + Math.sin(a * 3 + turn) * Math.sin(a * 7 - turn * 2)));
      return [x + Math.cos(a) * r, z + Math.sin(a) * r];
    });
    stones.push(creep(fieldstone(x, z, y + lift, sides, seed + k)));
  });
  return stones;
}

/** Granite treads. Each step is two or three stones with a dark open joint. */
export function createSteps(materials) {
  const next = random(311);
  const list = [];
  FLIGHTS.forEach(({ z0, y0, count, run, rise }, f) => {
    for (let i = 1; i <= count; i++) {
      const upward = rise > 0;
      const z = z0 - (i - 0.5) * run;
      const top = y0 + rise * i;
      const depth = run + 0.07;
      const pieces = next() < 0.4 ? 2 : 3;
      const cuts = [-STAIR_HALF, ...Array.from({ length: pieces - 1 }, (_, k) => -STAIR_HALF + (STAIR_HALF * 2 * (k + 1)) / pieces + (next() - 0.5) * 0.34), STAIR_HALF];
      for (let k = 0; k < pieces; k++) {
        const width = cuts[k + 1] - cuts[k] - 0.012;
        const far = f === 2; // the two broad steps on the far bank lie at the feet of a visitor on the bridge
        const stone = far ? slab(width, 0.27, depth, 100 * f + i * 7 + k, 0.08, 0.007, 0.13) : slab(width, 0.27, depth, 100 * f + i * 7 + k);
        place(stone, (cuts[k] + cuts[k + 1]) / 2 + (next() - 0.5) * 0.02, top + (next() - 0.5) * 0.008, z + (upward ? -0.03 : 0.03), (next() - 0.5) * 0.016);
        list.push(far ? creep(stone) : stone);
      }
    }
  });
  // Paving set in the landings: broad stones with gravel between them.
  const pave = (x0, x1, z0, z1, y, size) => {
    for (let z = z0; z > z1; z -= size * 0.82) {
      for (let x = x0 + (next() * size) / 2; x < x1; x += size * (0.9 + next() * 0.3)) {
        if (next() < 0.12) continue;
        list.push(place(slab(size * (0.7 + next() * 0.26), 0.12, size * (0.62 + next() * 0.16), Math.floor(next() * 9999), 0.1, 0.012), x, y + 0.012 + next() * 0.012, z - (next() * 0.1), (next() - 0.5) * 0.18));
      }
    }
  };
  pave(-1.05, 1.15, -3.75, -7.0, FLIGHTS[1].y0, 0.62);
  pave(-1.05, 1.15, -12.3, -13.2, LANDING_Y, 0.6);
  // The far terrace has a path of fieldstones. It keeps to the middle of the way, and its sides are ragged.
  list.push(...fieldPaving([-1.5, 1.6, -33, -23.72], 0.62, TERRACE_Y + 0.016, 2311, (x, z) => z < -23.72 && z > -33 && Math.abs(x - 0.05 - 0.16 * Math.sin(z * 0.9)) < 1.02 + 0.3 * fbm(x * 0.7, z * 1.7, 2)));
  return solid(tread(merge(list), (x, z) => footfall(x, z, 0.62)), blocksOf(materials.granite), 'StoneSteps');
}

/** The mossy flight from the far terrace to the shrine, the paving that leads to its foot and the path across the court. */
export function createShrineSteps(granite) {
  const next = random(419);
  const list = [];
  const feet = random(4211); // its own chance, so the stones keep their places
  const { x, z, dx, dz, count, run, rise, half, length } = SHRINE_STAIRS;
  const yaw = Math.atan2(-dx, -dz); // turns -Z to the way up
  /** along goes up the flight and across goes to its right. */
  const at = (along, across) => [x + dx * along - dz * across, z + dz * along + dx * across];
  const lay = (geometry, along, across, y, turned = 0) => { const [px, pz] = at(along, across); list.push(place(geometry, px, y, pz, yaw + turned)); };
  for (let i = 1; i <= count; i++) {
    const pieces = next() < 0.45 ? 2 : 3;
    const cuts = Array.from({ length: pieces + 1 }, (_, k) => -half + (half * 2 * k) / pieces + (k && k < pieces ? (next() - 0.5) * 0.34 : 0));
    for (let k = 0; k < pieces; k++) {
      lay(slab(cuts[k + 1] - cuts[k] - 0.014, 0.3, run + 0.09, 5000 + i * 7 + k, 0.12, 0.005, 0.04), (i - 0.5) * run + 0.03, (cuts[k] + cuts[k + 1]) / 2, TERRACE_Y + rise * i + (next() - 0.5) * 0.01, (next() - 0.5) * 0.024);
    }
    // Rough kerb stones hold the bank on both sides.
    if (i % 2) for (const side of [-1, 1]) lay(slab(0.3, 0.5, run * 2 + 0.05, 5400 + i * 2 + side, 0.1, 0.02, 0.08), (i + 0.1) * run, side * (half + 0.17), TERRACE_Y + rise * (i + 0.6) + 0.04 + next() * 0.05, (next() - 0.5) * 0.08);
  }
  list.forEach(creep);
  // Fieldstones cross the terrace from the path to the foot of the flight.
  const [fromX, fromZ] = [-1.2, -29.4];
  const reach = Math.hypot(x - fromX, z - fromZ);
  const [ux, uz] = [(x - fromX) / reach, (z - fromZ) / reach];
  list.push(...fieldPaving([x - 1, fromX + 1, z - 1, fromZ + 1], 0.56, TERRACE_Y + 0.015, 4219, (px, pz) => {
    const [s, side] = [(px - fromX) * ux + (pz - fromZ) * uz, (pz - fromZ) * ux - (px - fromX) * uz];
    return s > 0.45 && s < reach - 0.3 && Math.abs(side) < 0.74 + 0.2 * fbm(px * 1.3, pz * 1.3, 2);
  }));
  // The court: a stone path from the last tread to the steps of the hall.
  const [cos, sin] = [Math.cos(HAIDEN.yaw), Math.sin(HAIDEN.yaw)];
  for (let lz = 4.55; lz < SHRINE_COURT.z1 - 0.3; lz += 0.6) {
    for (const lx of [-0.42, 0.42]) {
      const px = lx + (next() - 0.5) * 0.06;
      list.push(place(slab(0.74 + next() * 0.08, 0.12, 0.54, Math.floor(next() * 9999), 0.11, 0.014), HAIDEN.x + px * cos + lz * sin, HAIDEN_Y + 0.014 + next() * 0.01, HAIDEN.z - px * sin + lz * cos, HAIDEN.yaw + (next() - 0.5) * 0.08));
    }
  }
  const [ax, az] = [(x - fromX) / reach, (z - fromZ) / reach];
  // No two treads wear alike: people step round a wet stone, and a softer one dishes sooner.
  const steps = Array.from({ length: count + 1 }, () => ({ shift: (feet() - 0.5) * 0.3, half: 0.34 + feet() * 0.26, depth: 0.62 + feet() * 0.38, phase: feet() * 6.3 }));
  const worn = (px, pz) => {
    const { along, across } = shrineStairAt(px, pz);
    if (along > 0 && along < length + 0.1) {
      if (Math.abs(across) >= half + 0.02) return 0; // the kerb stones stay mossy
      const step = steps[Math.min(count, Math.floor(along / run))];
      const uneven = 0.8 + 0.2 * Math.sin(across * 7.3 + step.phase) * Math.sin(along * 11 + step.phase * 2);
      return footfall(across + step.shift, along, step.half) * step.depth * uneven;
    }
    if (along > 0) return footfall((px - HAIDEN.x) * cos - (pz - HAIDEN.z) * sin, (px - HAIDEN.x) * sin + (pz - HAIDEN.z) * cos, 0.55);
    return footfall((px - fromX) * az - (pz - fromZ) * ax, px, 0.5);
  };
  return solid(tread(merge(list), worn), blocksOf(granite), 'ShrineSteps');
}

/** Flat-topped boulders at the water, one for each sky lantern. points: { x, y, z } with y at the top of the stone. */
export function createLaunchStones(granite, points) {
  const list = points.map(({ x, y, z }, i) => {
    const stone = rock(61 + i * 13, { detail: 9, flatten: 1, blunt: 0.84, rough: 0.26 });
    const { position, normal } = stone.attributes;
    const [wide, tall, deep] = [0.56 + (i % 2) * 0.06, 0.52, 0.47 + (i % 3) * 0.04];
    const n = V(0, 0, 0);
    for (let k = 0; k < position.count; k++) {
      const [px, py, pz] = [position.getX(k) * wide, position.getY(k) * tall, position.getZ(k) * deep];
      const worn = 0.008 * Math.sin(px * 9 + i) * Math.sin(pz * 11 - i);
      const cut = THREE.MathUtils.smoothstep(py, 0.12, 0.26); // years of feet and lanterns have worn the crown flat
      position.setXYZ(k, px, Math.min(py, 0.2 + worn) - 0.2, pz);
      n.set(normal.getX(k) / wide, normal.getY(k) / tall, normal.getZ(k) / deep).normalize().lerp(V(0, 1, 0), cut).normalize();
      normal.setXYZ(k, n.x, n.y, n.z);
    }
    return place(stone, x, y, z, i * 1.9);
  });
  return solid(merge(list), granite, 'LaunchStones');
}

/** Dry-laid blocks that carry each end of the bridge. */
export function createAbutments(materials) {
  const next = random(77);
  const list = [];
  for (const [z, sign] of [[BRIDGE.z0, 1], [BRIDGE.z1, -1]]) {
    for (let row = 0; row < 4; row++) {
      let x = -1.75 - next() * 0.2;
      while (x < 1.7) {
        const w = 0.42 + next() * 0.38;
        const stone = slab(w, 0.3, 0.62, Math.floor(next() * 9999), 0.12, row ? 0.004 : 0.018, row ? 0 : 0.1); // the top course is field stone
        place(stone, x + w / 2, LANDING_Y - 0.02 - row * 0.285, z + sign * (0.24 - row * 0.05), (next() - 0.5) * 0.05);
        list.push(row ? stone : creep(stone));
        x += w + 0.012;
      }
    }
  }
  return solid(tread(merge(list), (x, z) => footfall(x, z, 0.6)), blocksOf(materials.granite), 'BridgeAbutments');
}

/* ---------- wood ---------- */

/** sweep() lays 1.5 m of grain on the timber tile and 0.96 m across it. That draws a round knot as a long oval, so squared timber gets one scale both ways. */
const trueGrain = (geometry) => { const { uv } = geometry.attributes; for (let i = 0; i < uv.count; i++) uv.setY(i, uv.getY(i) * (1.5 / 0.96)); return geometry; };

/** Metres that the timber tile covers on a deck, along the grain and across it. Four boards lie side by side on it. */
const DECK_TILE = 1;
/**
 * The uv of one plank that runs along x: true scale on every face, with one board of the tile to each plank.
 * middle: a point on the axis. across: the way over its width. The second board, in aPlank, takes over at x = change.
 */
function plankGrain(geometry, { middle, across, width, id, first, second, flip, change }) {
  const at = V(0, 0, 0);
  const place = (p, n) => {
    at.copy(p).sub(middle);
    const over = at.dot(across);
    // The two narrow sides go on from the edge of the top, back toward the middle of the board.
    const side = Math.abs(n.dot(across)) > 0.9;
    const t = side ? Math.sign(over) * (width / 2 - Math.min(0.05, Math.max(0, at.length() - Math.hypot(at.x, over)))) : over;
    return [t, over];
  };
  const uvOf = ([board, shift], t, x) => [(board + 0.5) / 4 + (flip[0] * t) / DECK_TILE, shift + (flip[1] * x) / DECK_TILE];
  attribute(geometry, 'uv', 2, (p, n) => uvOf(first, place(p, n)[0], p.x));
  return attribute(geometry, 'aPlank', 4, (p, n) => { const [t, over] = place(p, n); return [...uvOf(second, t, p.x), p.x - change + 8 * id, over / (width / 2)]; });
}

/** Boxes come with one whole tile on each face. This gives them the scale of the wood, with the grain along the longest side. */
function boxGrain(geometry, seed) {
  const next = random(seed);
  const [u0, v0] = [next(), next()];
  geometry.computeBoundingBox();
  const size = geometry.boundingBox.getSize(V(0, 0, 0)).toArray();
  const long = size.indexOf(Math.max(...size));
  return attribute(geometry, 'uv', 2, (p, n) => {
    const [at, face] = [p.toArray(), n.toArray().map(Math.abs)];
    const out = face.indexOf(Math.max(...face));
    const over = [0, 1, 2].find((k) => k !== out && k !== long);
    const up = out === long ? 3 - out - over : long;
    return [u0 + at[over] / 0.96, v0 + at[up] / 0.96];
  });
}

/* ---------- Myojin torii ---------- */

export function createTorii(materials) {
  const group = new THREE.Group();
  group.name = 'Torii';
  const openHalf = 1.3;
  const r = 0.14;
  const lean = Math.tan(2.1 * deg);
  const postX = (y) => openHalf + r - y * lean;
  const top = 3.27;
  const paint = [];
  const dark = [];

  const bow = (half, rise, power, y) => Array.from({ length: 41 }, (_, i) => {
    const t = (i / 40) * 2 - 1;
    return V(t * half, y + rise * Math.abs(t) ** power, 0);
  });
  // Paint keeps its colour in the shelter of the lintel and washes off low down, where splash and damp reach.
  const weathered = (strength) => (p) => [strength * THREE.MathUtils.smoothstep(p.y, 0.25, 1.5), 1 - THREE.MathUtils.smoothstep(p.y, 0.18, 0.85), 0];

  for (const side of [-1, 1]) {
    const points = Array.from({ length: 15 }, (_, i) => { const y = 0.1 + (i / 14) * (top - 0.1); return V(side * postX(y), y, 0); });
    paint.push(sweep(points, round(r, 28), { smooth: true, up: V(0, 0, 1), seed: 3 + side, scale: (t) => { const s = 1.05 - 0.13 * t; return [s, s]; } }));
    // Daiwa ring under the lintel.
    paint.push(place(sweep([V(0, 0, 0), V(0, 0.07, 0)], round(0.185, 28), { smooth: true, up: V(0, 0, 1), seed: 9 }), side * postX(top), top - 0.05, 0));
    // Wedges lock the tie beam into the post on both faces.
    for (const face of [-1, 1]) {
      const x = side * postX(2.72) + face * (r + 0.035);
      paint.push(sweep([V(x - face * 0.05, 2.865, 0), V(x + face * 0.09, 2.875, 0)], squared(0.115, 0.05, 0.004), { seed: 20 + face, scale: (t) => [1, face > 0 ? 1.2 - 0.6 * t : 1.2 - 0.6 * t] }));
    }
  }
  const tie = postX(2.72) + 0.75;
  paint.push(sweep([-1, -0.5, 0, 0.5, 1].map((t) => V(t * tie, 2.72, 0)), squared(0.14, 0.24, 0.01), { seed: 12 }));
  paint.push(beam(V(0, 2.83, 0), V(0, top + 0.02, 0), 0.17, 0.11, 14, { up: V(0, 0, 1) }));
  paint.push(sweep(bow(2.06, 0.13, 2.4, top + 0.1), squared(0.25, 0.2, 0.01), { seed: 15, scale: (t) => [1, 1 + 0.12 * (2 * t - 1) ** 2] }));
  // Kasagi: a dark weathered cap with a ridge, thicker and lifted toward the tips.
  const cap = [[-0.165, -0.13], [0.165, -0.13], [0.2, 0.07], [0.19, 0.09], [0, 0.15], [-0.19, 0.09], [-0.2, 0.07]];
  dark.push(sweep(bow(2.225, 0.18, 2.5, top + 0.33), cap, { seed: 16, scale: (t) => [1, 1 + 0.2 * (2 * t - 1) ** 2] }));

  group.add(solid(wear(trueGrain(merge(paint)), weathered(0.92)), materials.timber, 'ToriiPaintedTimber'));
  group.add(solid(wear(trueGrain(merge(dark)), () => [0.05, 0.28, 0]), materials.timberDark, 'ToriiCap'));

  // Hengaku: a framed plaque, set back inside its moulding and leaning a little toward the visitor.
  const frame = [];
  for (const side of [-1, 1]) {
    frame.push(beam(V(side * 0.2, -0.35, 0), V(side * 0.2, 0.35, 0), 0.05, 0.055, 30 + side, { up: V(0, 0, 1) }));
    frame.push(beam(V(-0.225, side * 0.325, 0), V(0.225, side * 0.325, 0), 0.055, 0.05, 33 + side));
  }
  const plaque = new THREE.Group();
  plaque.add(solid(wear(trueGrain(merge(frame)), 0.35, 0.1, 0), materials.timber, 'PlaqueFrame'));
  plaque.add(solid(wear(place(boxGrain(new THREE.BoxGeometry(0.36, 0.61, 0.016), 47), 0, 0, -0.012), 0, 0, 0.1), materials.timberDark, 'PlaqueBoard'));
  // The crest is a lantern: an oval bag, its hoop and one flame, cut in bronze.
  const crest = [
    place(new THREE.TorusGeometry(0.1, 0.007, 8, 48), 0, 0.03, 0.002, 0, [0.86, 1.36, 1]),
    place(new THREE.TorusGeometry(0.1, 0.005, 8, 40), 0, 0.03, 0.002, 0, [0.36, 1.34, 1]),
    place(new THREE.TorusGeometry(0.05, 0.006, 8, 32), 0, -0.112, 0.002, 0, [1.05, 0.22, 1]),
    place(new THREE.SphereGeometry(0.014, 14, 10), 0, -0.185, 0.002, 0, [1, 1.9, 0.5]),
  ];
  plaque.add(solid(attribute(merge(crest), 'aPatina', 1, () => [0.35]), materials.bronze, 'PlaqueCrest'));
  plaque.position.set(0, 3.04, 0.15);
  plaque.rotation.x = 0.13;
  group.add(plaque);

  // Kamebara: rounded footings.
  const foot = [-1, 1].map((side) => place(turn([[0, 0.32], [0.17, 0.32], [0.225, 0.3], [0.27, 0.235], [0.296, 0.14], [0.3, 0.04], [0.29, -0.12]].reverse(), 40), side * postX(0.1), 0, 0));
  group.add(solid(merge(foot), materials.granite, 'ToriiFootings'));

  // A straw rope with folded paper marks the edge of the shrine ground.
  const hang = (t) => V((t - 0.5) * 2.44, 2.5 - 0.17 * (1 - (2 * t - 1) ** 2), 0.03);
  const strands = [0, 1, 2].map((k) => {
    const points = Array.from({ length: 121 }, (_, i) => {
      const t = i / 120;
      const a = t * 58 + (k * Math.PI * 2) / 3;
      const thick = 0.012 + 0.012 * Math.sin(t * Math.PI);
      return hang(t).add(V(0, Math.cos(a) * thick, Math.sin(a) * thick));
    });
    return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points), 240, 0.0165, 7);
  });
  group.add(solid(wear(merge(strands), 0, 0.05, 1), materials.straw, 'Shimenawa'));
  const paper = [];
  for (const t of [0.17, 0.39, 0.61, 0.83]) {
    const at = hang(t);
    for (let k = 0; k < 4; k++) { // four offset folds
      const g = new THREE.PlaneGeometry(0.07, 0.085, 2, 2);
      g.rotateY((k % 2 ? 1 : -1) * 0.35).translate(at.x + (k % 2 ? 0.026 : -0.012) + k * 0.01, at.y - 0.05 - k * 0.07, at.z + 0.012);
      paper.push(g);
    }
  }
  group.add(solid(merge(paper), materials.paper, 'Shide'));

  return { group, colliders: [-1, 1].map((side) => ({ x: side * postX(0.1), z: 0, r: 0.3 })) };
}

/* ---------- Kasuga stone lantern ---------- */

const HEX = Math.PI / 3;
const flatHex = (profile) => turn(profile, 6, { flat: true });

/** Six-sided curved roof. Its corners lift and end in rolled bracken scrolls. */
function kasa(radius, height) {
  const around = 48;
  const up = 10;
  const position = [];
  const index = [];
  const edge = (a) => { const m = ((a % HEX) + HEX) % HEX - HEX / 2; return Math.cos(HEX / 2) / Math.cos(m); };
  const corner = (a) => { const m = Math.abs(((a % HEX) + HEX) % HEX - HEX / 2) / (HEX / 2); return m ** 5; };
  const ring = (t, y) => {
    for (let i = 0; i <= around; i++) {
      const a = (i / around) * Math.PI * 2;
      const c = corner(a);
      const ribs = 0.012 * c * Math.sin(Math.min(1, t * 1.2) * Math.PI);
      const r = radius * t * (edge(a) + 0.03 * c * t ** 3);
      position.push(Math.cos(a) * r, y + ribs + 0.055 * c * t ** 4, Math.sin(a) * r);
    }
  };
  for (let j = 0; j <= up; j++) { const t = 0.16 + (j / up) * 0.84; ring(t, height * (0.2 + 0.8 * (1 - (t - 0.16) / 0.84) ** 1.75)); }
  ring(1.0, height * 0.2 - 0.045);
  ring(0.94, height * 0.2 - 0.055);
  ring(0.5, 0.005);
  ring(0.02, 0.0);
  const rows = position.length / 3 / (around + 1);
  for (let j = 0; j < rows - 1; j++) for (let i = 0; i < around; i++) { const a = j * (around + 1) + i; index.push(a, a + 1, a + around + 1, a + 1, a + around + 2, a + around + 1); }
  let geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  const scrolls = Array.from({ length: 6 }, (_, k) => {
    const points = Array.from({ length: 26 }, (_, i) => {
      const t = i / 25;
      const a = t * 4.7 - 0.5;
      const r = 0.042 * (1 - t * 0.72);
      return V(radius * 0.965 + Math.cos(a) * r, height * 0.2 + 0.062 + Math.sin(a) * r, 0);
    });
    const tube = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points), 40, 0.017, 8);
    return tube.scale(1, 1, 1.5).rotateY(-k * HEX);
  });
  for (const s of scrolls) s.deleteAttribute('uv');
  geometry = merge([geometry, ...scrolls]);
  return geometry;
}

/** Total 1.72 m, six parts stacked by weight. windowYaw turns the two open sides toward the path. */
export function createStoneLantern(materials, seed = 1) {
  const group = new THREE.Group();
  const next = random(seed * 51);
  const parts = [];
  const tilt = (g) => g.rotateZ((next() - 0.5) * 0.014).rotateX((next() - 0.5) * 0.014);
  const bare = (g) => { g.deleteAttribute('uv'); return g; };
  // Kiso: stepped hexagonal base with a rounded lotus shoulder.
  parts.push(bare(flatHex([[0.38, -0.2], [0.385, 0.05], [0.37, 0.065], [0.3, 0.068], [0.295, 0.1], [0.255, 0.128], [0.17, 0.142], [0, 0.144]])));
  // Sao: round shaft with a middle band and end rings.
  parts.push(tilt(bare(turn([[0.112, 0.12], [0.114, 0.165], [0.097, 0.185], [0.094, 0.4], [0.106, 0.415], [0.112, 0.445], [0.112, 0.475], [0.106, 0.505], [0.094, 0.52], [0.096, 0.8], [0.113, 0.825], [0.114, 0.87], [0.09, 0.88]], 36))));
  // Chudai: platform opening upward on carved petals.
  parts.push(bare(flatHex([[0.1, 0.868], [0.15, 0.878], [0.225, 0.915], [0.268, 0.935], [0.272, 0.985], [0.25, 0.992], [0, 0.992]])));
  // Hibukuro: posts and slabs round two open windows.
  const apothem = 0.16;
  const low = 0.99;
  const high = 1.29;
  const half = apothem * Math.tan(HEX / 2);
  for (let k = 0; k < 6; k++) {
    const side = [];
    const box = (w, h, d, x, y) => side.push(place(new THREE.BoxGeometry(w, h, d, 2, 2, 1), x, y, 0));
    const open = k % 3 === 0;
    box(0.028, high - low, 0.034, -half + 0.011, (low + high) / 2);
    box(0.028, high - low, 0.034, half - 0.011, (low + high) / 2);
    box(half * 2, 0.045, 0.034, 0, low + 0.022);
    box(half * 2, 0.045, 0.034, 0, high - 0.022);
    if (!open) box(half * 2 - 0.02, high - low, 0.018, 0, (low + high) / 2);
    for (const g of side) parts.push(bare(g.translate(0, 0, apothem - 0.008).rotateY(k * HEX)));
  }
  parts.push(tilt(kasa(0.415, 0.235)).translate(0, 1.29, 0));
  // Ukebana and hoju: lotus cup and jewel with a drawn point.
  parts.push(bare(turn([[0.052, 1.505], [0.075, 1.52], [0.09, 1.55], [0.082, 1.562], [0.05, 1.562]], 24)));
  parts.push(bare(turn([[0.045, 1.553], [0.074, 1.578], [0.083, 1.61], [0.071, 1.648], [0.043, 1.683], [0.018, 1.704], [0.004, 1.728], [0, 1.73]], 28)));
  group.add(solid(merge(parts), materials.granite, 'StoneLantern'));

  const liner = new THREE.CylinderGeometry(0.128, 0.128, 0.27, 6, 1, true);
  liner.translate(0, 1.14, 0);
  const paper = new THREE.Mesh(liner, materials.liner);
  paper.userData.diagnosticMaterials = materials.liner.userData.diagnostics;
  paper.name = 'OiledPaper';
  group.add(paper);
  return { group, lampY: 1.15, collider: { r: 0.38 } };
}

/* ---------- arched bridge ---------- */

const GIBOSHI = [[0.052, 0], [0.066, 0.004], [0.0675, 0.02], [0.06, 0.026], [0.056, 0.05], [0.0615, 0.055], [0.0625, 0.066], [0.054, 0.072], [0.047, 0.08], [0.05, 0.092], [0.0605, 0.115], [0.0655, 0.138], [0.061, 0.162], [0.046, 0.184], [0.026, 0.203], [0.011, 0.219], [0.003, 0.23], [0, 0.231]];
function giboshi() {
  return attribute(turn(GIBOSHI, 32), 'aPatina', 1, (p) => {
    const hollow = Math.exp(-(((p.y - 0.08) / 0.014) ** 2)) + Math.exp(-(((p.y - 0.036) / 0.016) ** 2)) + Math.exp(-(((p.y - 0.004) / 0.012) ** 2));
    return [0.34 + hollow * 0.5 - THREE.MathUtils.smoothstep(p.y, 0.1, 0.17) * 0.26];
  });
}

/**
 * Height of the handrail over the deck at z. A tall bow stands over the crown and sweeps down to low posts at both ends, as on the round bridges of
 * a shrine garden. Nobody on the crown then has the rail between the eyes and the valley: at 62 degrees the picture ends over it.
 */
const railHeight = (z) => {
  const s = Math.abs(z - BRIDGE.zc);
  return 0.34 + 0.46 * Math.exp(-((s / 1.9) ** 2)) - 0.04 * THREE.MathUtils.smoothstep(s, 3.2, BRIDGE.span / 2);
};

export function createBridge(materials) {
  const group = new THREE.Group();
  group.name = 'Soribashi';
  const next = random(515);
  const { zc, radius, railX } = BRIDGE;
  const reach = Math.asin(BRIDGE.span / 2 / radius);
  const cy = deckHeight(zc) - radius;
  /** A point on the arch: a is the angle from the crown (+ toward the trailhead), h is height above the deck. */
  const arch = (a, h = 0, x = 0) => V(x, cy + Math.cos(a) * (radius + h), zc + Math.sin(a) * (radius + h));
  const arc = (h, x, a0 = -reach, a1 = reach, count = 36) => Array.from({ length: count + 1 }, (_, i) => arch(a0 + ((a1 - a0) * i) / count, h, x));

  const wood = [];
  // Three laminated stringers. A thin shadow line shows each layer.
  for (const x of [-0.74, 0, 0.74]) {
    for (const [h, w] of [[-0.105, 0.17], [-0.205, 0.16], [-0.305, 0.17]]) wood.push(wear(sweep(arc(h, x), squared(w, 0.094, 0.006), { up: V(0, 1, 0), seed: 70 + x * 10 + h * 90 }), 0, 0.55, 0));
  }
  // Planks: 242 mm boards with 8 mm gaps. Each board is its own piece of wood, and it never lies beside its twin.
  const width = 0.242;
  const pitch = 0.25 / radius;
  const count = Math.floor((reach * 2) / pitch);
  const start = -((count - 1) / 2) * pitch;
  const cut = random(1931);
  const last = [cut(), cut()];
  /** The next stretch of the tile: at least 0.27 of its length away from the stretch before it. */
  const stretch = (k) => (last[k] = (last[k] + 0.27 + cut() * 0.46) % 1);
  for (let i = 0; i < count; i++) {
    const a = start + i * pitch;
    const lift = (next() - 0.5) * 0.006 - 0.0225;
    const skew = ((next() - 0.5) * 0.004) / radius; // 2 mm at the ends, so the gap stays open from rail to rail
    const half = BRIDGE.width / 2 + (next() - 0.5) * 0.03;
    const points = [-1, -0.8, -0.6, -0.4, -0.2, 0, 0.2, 0.4, 0.6, 0.8, 1].map((t) => arch(a + t * skew, lift - 0.004 * (1 - t * t), t * half));
    const out = V(0, Math.cos(a), Math.sin(a));
    const board = sweep(points, squared(width, 0.045, 0.006), { up: out, seed: 200 + i });
    const first = (i * 3) % 4;
    plankGrain(board, {
      middle: arch(a, lift), across: V(0, -Math.sin(a), Math.cos(a)), width, id: i + 1, flip: [cut() < 0.5 ? -1 : 1, cut() < 0.5 ? -1 : 1],
      first: [first, stretch(0)], second: [(first + 2) % 4, stretch(1)], change: (cut() - 0.5) * 0.5,
    });
    const soak = next() * 0.25;
    wood.push(wear(board, (p) => {
      const side = Math.abs(p.x) / (BRIDGE.width / 2);
      return [0, Math.min(1, THREE.MathUtils.smoothstep(side, 0.42, 0.95) + soak), Math.exp(-((p.x / 0.4) ** 2))];
    }));
  }
  const rail = [];
  const finials = [];
  for (const side of [-1, 1]) {
    const x = side * railX;
    /** A rail at a share of the height of the handrail. over: metres it goes on past the last post. */
    const bow = (share, over) => Array.from({ length: 37 }, (_, i) => { const z = zc + ((i / 36) * 2 - 1) * (BRIDGE.span / 2 + over); return V(x, deckHeight(z) + railHeight(z) * share, z); });
    rail.push(sweep(bow(1, 0.16), round(0.046, 16), { smooth: true, seed: 90 + side }));
    rail.push(sweep(bow(0.58, 0), squared(0.055, 0.09, 0.006), { seed: 93 + side }));
    rail.push(sweep(arc(0.055, x), squared(0.1, 0.1, 0.008), { seed: 96 + side }));
    const posts = 7; // about 1.35 m along the arch
    for (let i = 0; i < posts; i++) {
      const a = -reach + (reach * 2 * i) / (posts - 1);
      const end = i % (posts - 1) === 0;
      const main = end || i === (posts - 1) / 2;
      const foot = arch(a, end ? -0.55 : -0.32, x);
      const head = arch(a, 0, x);
      const y = head.y + railHeight(head.z) + (end ? 0.035 : main ? 0.1 : -0.05);
      foot.z = head.z;
      rail.push(sweep([foot, V(x, y, head.z)], round(end ? 0.056 : main ? 0.064 : 0.043, 18), { smooth: true, up: V(0, 0, 1), seed: 110 + i + side }));
      if (main) finials.push(place(giboshi(), x, y - 0.004, head.z, next() * 6, end ? [0.86, 0.52, 0.86] : 1)); // the low posts at the ends wear a flat one
    }
  }
  // Two bents stand in the river.
  const piers = [];
  for (const z of [-15.75, -19.75]) {
    const top = deckHeight(z) - 0.36;
    for (const x of [-0.78, 0.78]) {
      piers.push({ x: x * 1.12, z, r: 0.12 });
      wood.push(wear(sweep([V(x * 1.16, WATER_Y - 1.2, z), V(x * 1.12, WATER_Y, z), V(x * 1.09, WATER_Y + 0.4, z), V(x, top, z)], round(0.115, 18), { smooth: true, up: V(0, 0, 1), seed: 130 + z }), (p) => [0, 1 - THREE.MathUtils.smoothstep(p.y, WATER_Y + 0.1, WATER_Y + 0.9) * 0.6, 0]));
    }
    wood.push(wear(beam(V(-1.12, top + 0.04, z), V(1.12, top + 0.04, z), 0.17, 0.17, 140 + z), 0, 0.5, 0));
    wood.push(wear(beam(V(-1.0, WATER_Y + 0.62, z), V(1.0, WATER_Y + 0.62, z), 0.08, 0.15, 141 + z), 0, 0.75, 0));
  }
  for (const g of wood) if (!g.attributes.aPlank) attribute(trueGrain(g), 'aPlank', 4, () => [0, 0, -3, 0]); // beams and piles keep to their first board
  group.add(solid(merge(wood), materials.timber.userData.planks?.() ?? materials.timber, 'BridgeDeck'));
  group.add(solid(wear(merge(rail), (p, n) => [0.62, 0.22 + 0.4 * Math.max(0, n.y), 0]), materials.timber, 'Kouran'));
  group.add(solid(merge(finials), materials.bronze, 'Giboshi'));
  return { group, piers, rails: [-1, 1].map((side) => ({ x0: side * railX, z0: BRIDGE.z0 + 0.1, x1: side * railX, z1: BRIDGE.z1 - 0.1, r: 0.07 })) };
}

/* ---------- chochin on a cedar post ---------- */

export function createLanternPost(materials, seed) {
  const group = new THREE.Group();
  const timber = [
    sweep([V(0, -0.5, 0), V(0, 0.4, 0), V(0.01, 2.36, 0)], squared(0.115, 0.115, 0.014), { up: V(0, 0, 1), seed }),
    beam(V(-0.12, 2.12, 0), V(0.62, 2.16, 0), 0.07, 0.085, seed + 1),
    beam(V(0.03, 1.8, 0), V(0.34, 2.1, 0), 0.045, 0.055, seed + 2),
    beam(V(-0.3, 2.36, -0.1), V(0.72, 2.42, -0.1), 0.24, 0.022, seed + 3, { up: V(0, 1, 0.42) }),
    beam(V(-0.3, 2.36, 0.1), V(0.72, 2.42, 0.1), 0.24, 0.022, seed + 4, { up: V(0, 1, -0.42) }),
    beam(V(-0.32, 2.42, 0), V(0.74, 2.48, 0), 0.05, 0.035, seed + 5),
  ];
  group.add(solid(wear(merge(timber), (p) => [0, 0.75 * (1 - THREE.MathUtils.smoothstep(p.y, 0.1, 0.9)) + (p.y > 2.34 ? 0.55 : 0.08), 0]), materials.timber, 'LanternPost'));

  // The paper bag hangs free and swings from its cord.
  const swing = new THREE.Group();
  swing.position.set(0.5, 2.1, 0);
  const profile = Array.from({ length: 49 }, (_, i) => {
    const t = i / 48;
    const ribs = Math.cos(t * 22 * Math.PI * 2) * 0.0026;
    return new THREE.Vector2(0.075 + 0.065 * Math.sin(Math.PI * t) ** 0.62 + ribs, -0.56 + t * 0.4);
  });
  const paper = new THREE.Mesh(new THREE.LatheGeometry(profile, 40), materials.chochin);
  paper.userData.diagnosticMaterials = materials.chochin.userData.diagnostics;
  paper.name = 'Chochin';
  const collars = [
    place(turn([[0.066, 0], [0.079, 0], [0.079, 0.034], [0.066, 0.034], [0.066, 0]], 32), 0, -0.182, 0),
    place(turn([[0.05, 0], [0.079, 0], [0.079, 0.034], [0.05, 0.034], [0.05, 0]], 32), 0, -0.584, 0),
    place(new THREE.CylinderGeometry(0.003, 0.003, 0.16, 6), 0, -0.075, 0),
    place(new THREE.TorusGeometry(0.066, 0.003, 6, 24, Math.PI), 0, -0.15, 0),
  ];
  swing.add(paper, solid(wear(merge(collars), 0, 0, 0), materials.timberDark, 'ChochinCollars'));
  group.add(swing);
  return { group, swing, lampY: 1.75, lampX: 0.5, collider: { r: 0.1 } };
}

/** Seed, flatten and blunt of each boulder. The stepping stones take the four after the first, so those have a broad, level crown. */
const BOULDERS = [[3, 0.62, 0.82], [58, 0.74, 0.86], [111, 0.86, 0.9], [94, 0.74, 0.86], [290, 0.78, 0.82], [55, 0.9, 0.86], [89, 0.7, 0.9], [144, 0.82, 0.94]];
/** Weathered boulders: eight shapes, reused at many sizes and turns. Small stones use only five of them, because each shape is a draw call. items: { x, y, z, s: [sx, sy, sz], yaw, tilt }. */
export function createBoulders(materials, items, detail) {
  const shapes = BOULDERS.slice(0, detail > 2 ? 8 : 5).map(([seed, flatten, blunt]) => rock(seed, { detail: detail > 5 ? 9 : detail, flatten, blunt })); // the few big ones show their broken edges up close
  const group = new THREE.Group();
  group.name = 'Boulders';
  const matrix = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  shapes.forEach((shape, k) => {
    const mine = items.filter((_, i) => i % shapes.length === k);
    if (!mine.length) return;
    const mesh = new THREE.InstancedMesh(shape, materials.granite, mine.length);
    mine.forEach(({ x, y, z, s, yaw = 0, tilt = 0 }, i) => mesh.setMatrixAt(i, matrix.compose(V(x, y, z), q.setFromEuler(e.set(tilt, yaw, tilt * 0.6)), V(...s))));
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.computeBoundingSphere();
    mesh.name = 'Boulder';
    group.add(mesh);
  });
  return group;
}
