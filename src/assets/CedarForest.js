import * as THREE from 'three';
import { WIND_GLSL } from '../world/WindField.js';

/**
 * Sugi cedar forest, its sasa bamboo and fern undergrowth, and the wild cherries (yamazakura) of the mountain sides.
 * Two cedar silhouettes in near and far detail, two sasa meshes and one fern mesh, in one batch each.
 * Woodland shrubs, half-grown cedars and more cherries fill the slopes up to the walls and lanes of the settlements. The shrubs are
 * the twelfth and last batch: no kind of plant may add a draw call after it.
 * Past 75 m the forest stands in groves with open glades between them: two light cedar silhouettes, one red pine and one cherry, in one batch each.
 * Detail is fixed by distance from the trail, so no tree changes shape while the visitor walks.
 * The materials light themselves (sky, dusk, up to 8 warm lamps, haze). They do not read scene lights or scene fog.
 */

const TAU = Math.PI * 2;
const GOLDEN = Math.PI * (3 - Math.sqrt(5));
const TREE_HEIGHT = 25; // the height every cedar silhouette is modelled at
const CHERRY_HEIGHT = 9; // the same for the wild cherry
const MAX_LAMPS = 8;

const UNDERGROWTH = 1150;
/** What the weave adds between the houses, on top of the counts below. */
const WEAVE = { cedars: 84, cherries: 26, shrubs: 1100 };
/** Trees of each kind, and the share of the small plants. The place decides the kind of a ridge tree, so those counts are a guide. */
const COUNTS = {
  high: { nearA: 28, nearB: 28, farA: 108, farB: 120, ridgeA: 180, ridgeB: 190, ridgeC: 110, cherry: 50, sasa: 1, sasaFar: 1, fern: 1, thicket: 1 },
  medium: { nearA: 18, nearB: 18, farA: 72, farB: 76, ridgeA: 104, ridgeB: 109, ridgeC: 63, cherry: 28, sasa: 0.52, sasaFar: 0.52, fern: 0.52, thicket: 0.6 },
};
/**
 * The forest on the mountain sides, from and to in metres from a view. trail: the least distance from any place a visitor can walk.
 * low: the shortest tree worth planting. slope: flatter ground is valley floor and stays open. guard: how high above its ground a
 * village roof or a launch lantern reaches. sky: how far a crown may rise past the skyline inside a view, as a slope from and to
 * (1 to 4 degrees). Each tree draws its own limit, so the tops never line up.
 * open: where the skyline is lower than this slope, the view is the open end of the valley and gets no cedar.
 */
const RIDGE = { from: 75, to: 340, trail: 58, low: 11, slope: 0.16, guard: 8, sky: [0.018, 0.07], open: 0.1 };
/** The forest beside the trail keeps its places up to this distance. Past it, trees leave the glades and join the groves. */
const GROVES_FROM = 20;
/**
 * On each side of a long view the cedars leave a window, so the mountain shows between the stands that frame the picture.
 * from and to: radians past the edge of the view. reach: how far from the view it stays open, in metres.
 */
const WINDOW = { from: 0.24, to: 0.31, reach: 105 };
/** Wild cherries, from and to in metres from a view. yield: cedars nearer the trail than this never make way for one. village: how near a settlement its drifts gather and its windows warm them. */
const CHERRY = { from: 62, to: 250, trail: 40, slope: 0.07, yield: 14, village: 46, glow: 30 };

/* ---------- small tools ---------- */

function randomSource(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const lerp = (a, b, t) => a + (b - a) * t;
const clamp01 = (x) => Math.min(1, Math.max(0, x));
const smooth = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };

function groveNoise(x, z) {
  return 0.5 + 0.5 * (0.6 * Math.sin(x * 0.061 + 1.7 * Math.sin(z * 0.037)) * Math.cos(z * 0.053 + 0.8)
    + 0.4 * Math.sin(x * 0.137 - z * 0.119 + 2.3));
}

/** Mountain woodland: 1 inside a grove, 0 in the glade beside it. Groves are 25 to 45 m wide and bend with the ground. */
function groveAt(x, z) {
  const u = x + 11 * Math.sin(z * 0.043 + 1.3) + 5 * Math.sin(x * 0.081 + z * 0.067);
  const v = z + 11 * Math.sin(x * 0.039 + 0.4) + 5 * Math.sin(z * 0.077 - x * 0.059);
  const cells = Math.sin(u * 0.098 + 4.0) * Math.sin(v * 0.079 + 4.2) + 0.42 * Math.sin(u * 0.041 - v * 0.053 + 2.1);
  return smooth(-0.22, 0.34, cells);
}

/**
 * The scene-linear colour that the engine's ACES curve shows as this sRGB colour.
 * Use it to put a colour from REFERENCE-SPEC.md on the screen, because the curve darkens deep blue.
 */
export function displayColor(hex, exposure = 1) {
  const input = new THREE.Matrix3().set(0.59719, 0.35458, 0.04823, 0.07600, 0.90834, 0.01566, 0.02840, 0.13383, 0.83777);
  const output = new THREE.Matrix3().set(1.60475, -0.53108, -0.07367, -0.10208, 1.10813, -0.00605, -0.00327, -0.07276, 1.07602);
  const shown = new THREE.Color(hex);
  const v = new THREE.Vector3(shown.r, shown.g, shown.b).applyMatrix3(output.invert());
  for (const axis of ['x', 'y', 'z']) {
    const y = v[axis];
    const a = 1 - 0.983729 * y;
    const b = 0.0245786 - 0.4329510 * y;
    const c = -(0.000090537 + 0.238081 * y);
    v[axis] = (-b + Math.sqrt(Math.max(0, b * b - 4 * a * c))) / (2 * a);
  }
  v.applyMatrix3(input.invert()).multiplyScalar(0.6 / exposure);
  return new THREE.Color(Math.max(0, v.x), Math.max(0, v.y), Math.max(0, v.z));
}

/* ---------- foliage textures: r shade, g young tip, a cut-out ---------- */

function paintFoliage(size, kind) {
  const random = randomSource({ sugi: 811, fern: 397, blossom: 613, shrub: 733 }[kind]);
  const pixels = new Float32Array(size * size * 4);
  for (let i = 0; i < pixels.length; i += 4) { pixels[i] = 0.42; pixels[i + 1] = 0.3; }

  const dab = (x, y, radius, shade, tip) => {
    const x0 = Math.max(0, Math.floor(x - radius - 1));
    const x1 = Math.min(size - 1, Math.ceil(x + radius + 1));
    const y0 = Math.max(0, Math.floor(y - radius - 1));
    const y1 = Math.min(size - 1, Math.ceil(y + radius + 1));
    for (let py = y0; py <= y1; py++) {
      for (let px = x0; px <= x1; px++) {
        const cover = clamp01(radius + 0.5 - Math.hypot(px - x, py - y));
        if (cover <= 0) continue;
        const i = (py * size + px) * 4;
        pixels[i] = lerp(pixels[i], shade, cover);
        pixels[i + 1] = lerp(pixels[i + 1], tip, cover);
        pixels[i + 3] = Math.max(pixels[i + 3], cover);
      }
    }
  };
  const stroke = (x, y, angle, length, r0, r1, shade, tip) => {
    const steps = Math.max(2, Math.ceil(length * size));
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      dab((x + Math.cos(angle) * length * t) * size, (y + Math.sin(angle) * length * t) * size,
        lerp(r0, r1, t) * size, shade * (0.75 + 0.35 * t), clamp01(tip + t * 0.25));
    }
  };

  if (kind === 'sugi') {
    // Sugi shoots are ropes of short, curved, forward-pointing needles.
    const rope = (x, y, angle, length, curve, depth, shade) => {
      const step = 0.0072;
      const count = Math.floor(length / step);
      for (let i = 0; i < count; i++) {
        const t = i / count;
        const bearing = angle + curve * t;
        x += Math.cos(bearing) * step;
        y += Math.sin(bearing) * step;
        if (x > 0.985 || y < 0.015 || y > 0.985) return;
        dab(x * size, y * size, 0.0042 * size, shade * 0.6, 0.1);
        const needle = 0.029 * (1 - 0.5 * t) * (0.75 + 0.5 * random());
        for (const side of [-1, 1]) {
          stroke(x, y, bearing + side * (0.55 + 0.3 * random()), needle, 0.0029, 0.0008, shade * (0.8 + 0.4 * random()), t * 0.75);
        }
        if (depth > 0 && i > 5 && i % 11 === 5) {
          const side = (i / 11) % 2 < 1 ? 1 : -1;
          rope(x, y, bearing + side * (0.6 + 0.25 * random()), length * (0.5 - 0.28 * t), -side * 0.35, depth - 1, shade * lerp(0.85, 1.2, random()));
        }
      }
    };
    // Shoots in deep shade first, then the lit ones over them, so one flat card still shows a near and a far layer.
    for (const [count, dark, lit, long] of [[11, 0.16, 0.34, 1.08], [17, 0.55, 0.98, 0.96]]) {
      for (let i = 0; i < count; i++) {
        const u = 0.02 + ((i + random() * 0.5) / count) * 0.9;
        const side = i % 2 ? 1 : -1;
        const reach = (0.47 * Math.pow(1 - u, 0.55) * (0.66 + 0.46 * random()) + 0.05) * long;
        rope(u, 0.5, side * (1.0 - 0.3 * u + 0.25 * (random() - 0.5)), reach, -side * 0.55, 1, lerp(dark, lit, random()));
      }
    }
    rope(0, 0.5, 0, 0.97, 0, 0, 0.6);
  } else if (kind === 'blossom') {
    // One spray of a cherry crown from far away: ragged puffs of blossom, open at the rim, with young copper leaves between them.
    for (let i = 0; i < 150; i++) {
      const angle = i * GOLDEN + random();
      const r = 0.43 * Math.pow((i + 0.5) / 150, 0.62);
      const [x, y] = [0.5 + Math.cos(angle) * r, 0.5 + Math.sin(angle) * r * 0.9];
      const leaf = random() < 0.24;
      const shade = leaf ? lerp(0.3, 0.6, random()) : lerp(0.5, 1, random());
      const puff = lerp(0.05, 0.022, r / 0.43) * lerp(0.7, 1.3, random());
      for (let k = 0; k < 5; k++) {
        dab((x + (random() - 0.5) * puff * 1.6) * size, (y + (random() - 0.5) * puff * 1.6) * size, puff * 0.55 * size, shade * lerp(0.85, 1.1, random()), leaf ? 0.95 : 0.06);
      }
    }
  } else if (kind === 'shrub') {
    // One side of a woodland shrub: small leathery leaves on many short shoots, dark inside, with paler new leaves at the ragged rim.
    for (let i = 0; i < 420; i++) {
      const angle = i * GOLDEN + random() * 0.6;
      const t = Math.pow((i + 0.5) / 420, 0.56);
      const r = 0.45 * t * lerp(0.82, 1.06, random());
      const [x, y] = [0.5 + Math.cos(angle) * r, 0.5 + Math.sin(angle) * r * 0.92];
      const bearing = angle + (random() - 0.5) * 2.2;
      const shade = lerp(0.18, 0.72, t) * lerp(0.7, 1.35, random());
      for (let k = 0; k < 3; k++) stroke(x, y, bearing + (k - 1) * 0.85, lerp(0.03, 0.046, random()), 0.0085, 0.0025, shade * lerp(0.8, 1.2, random()), t * t * random());
    }
  } else {
    // A fern frond: paired leaflets that shorten to the tip, each with rounded lobes.
    stroke(0, 0.5, 0, 0.97, 0.007, 0.002, 0.35, 0);
    for (let i = 0; i < 25; i++) {
      const u = 0.07 + (i / 25) * 0.9;
      const reach = 0.46 * Math.pow(Math.sin(Math.PI * Math.pow(clamp01(u * 0.93 + 0.05), 0.62)), 0.8);
      for (const side of [-1, 1]) {
        const angle = side * (1.3 - 0.35 * u + 0.08 * (random() - 0.5));
        const shade = lerp(0.45, 0.85, random());
        const lobes = Math.max(3, Math.floor(reach / 0.013));
        stroke(u, 0.5, angle, reach, 0.0075, 0.002, shade * 0.8, 0.1);
        for (let k = 0; k < lobes; k++) {
          const t = k / lobes;
          const x = u + Math.cos(angle) * reach * t;
          const y = 0.5 + Math.sin(angle) * reach * t;
          const lobe = 0.021 * (1 - 0.75 * t);
          stroke(x, y, angle - 0.95, lobe, 0.0075 * (1 - 0.6 * t), 0.003, shade, t * 0.5);
          stroke(x, y, angle + 0.95, lobe, 0.0075 * (1 - 0.6 * t), 0.003, shade * 0.9, t * 0.5);
        }
      }
    }
  }
  return pixels;
}

/** Each smaller level keeps the leaf coverage of the full picture, so distant foliage does not thin out or sparkle. */
function foliageTexture(kind, size = 512) {
  let level = paintFoliage(size, kind);
  const coverage = (data, scale) => {
    let n = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] * scale > 0.5) n++;
    return n / (data.length / 4);
  };
  const target = coverage(level, 1);
  const mipmaps = [];
  for (let s = size; ; s >>= 1) {
    let low = 0.25;
    let high = 6;
    if (s < size) {
      for (let k = 0; k < 14; k++) {
        const mid = (low + high) / 2;
        if (coverage(level, mid) < target) low = mid; else high = mid;
      }
    }
    const scale = s === size ? 1 : Math.min(high, 5);
    const bytes = new Uint8Array(s * s * 4);
    for (let i = 0; i < bytes.length; i += 4) {
      bytes[i] = clamp01(level[i]) * 255;
      bytes[i + 1] = clamp01(level[i + 1]) * 255;
      bytes[i + 3] = clamp01(level[i + 3] * scale) * 255;
    }
    mipmaps.push({ data: bytes, width: s, height: s });
    if (s === 1) break;
    const half = s >> 1;
    const next = new Float32Array(half * half * 4);
    for (let y = 0; y < half; y++) {
      for (let x = 0; x < half; x++) {
        const o = (y * half + x) * 4;
        let weight = 0;
        for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
          const i = ((y * 2 + dy) * s + x * 2 + dx) * 4;
          const w = level[i + 3] + 0.001;
          weight += w;
          next[o] += level[i] * w;
          next[o + 1] += level[i + 1] * w;
          next[o + 3] += level[i + 3] / 4;
        }
        next[o] /= weight;
        next[o + 1] /= weight;
      }
    }
    level = next;
  }
  const texture = new THREE.DataTexture(mipmaps[0].data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  texture.name = `foliage.${kind}`;
  texture.mipmaps = mipmaps;
  texture.generateMipmaps = false;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

/** Sugi bark: long fibrous strips with narrow furrows. r height, g strip tone, b and a surface slope. It tiles both ways. */
function barkTexture(size = 512) {
  const random = randomSource(1553);
  const layer = (nx, ny) => {
    const grid = Float32Array.from({ length: nx * ny }, () => random());
    const ease = (t) => t * t * (3 - 2 * t);
    return (u, v) => {
      const x = (((u % 1) + 1) % 1) * nx;
      const y = (((v % 1) + 1) % 1) * ny;
      const ix = Math.floor(x) % nx;
      const iy = Math.floor(y) % ny;
      const fx = ease(x - Math.floor(x));
      const fy = ease(y - Math.floor(y));
      const at = (i, j) => grid[((iy + j) % ny) * nx + ((ix + i) % nx)];
      return lerp(lerp(at(0, 0), at(1, 0), fx), lerp(at(0, 1), at(1, 1), fx), fy);
    };
  };
  const wander = layer(5, 4);
  const gaps = layer(16, 5);
  const splits = layer(37, 9);
  const fibre = layer(120, 9);
  const tone = layer(22, 4);
  // Furrows run up the trunk. Each one opens and closes along its length, so strips join and part.
  const furrows = (u, v, count, open, width) => {
    const x = u * count;
    const edge = Math.abs(x - Math.round(x));
    return 1 - smooth(0.3, 0.75, open(Math.round(x) / count, v)) * (1 - smooth(0, width, edge));
  };
  const height = new Float32Array(size * size);
  const bytes = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const v = y / size;
      const u = x / size + (wander(x / size, v) - 0.5) * 0.09;
      const i = y * size + x;
      height[i] = 0.42 * furrows(u, v, 16, gaps, 0.2) + 0.26 * furrows(u, v, 37, splits, 0.24) + 0.32 * fibre(u, v);
      bytes[i * 4 + 1] = clamp01(tone(u, v) * 0.7 + fibre(u, v) * 0.3) * 255;
    }
  }
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const across = height[y * size + ((x + 1) % size)] - height[y * size + ((x + size - 1) % size)];
      const along = height[((y + 1) % size) * size + x] - height[((y + size - 1) % size) * size + x];
      bytes[i * 4] = clamp01(height[i]) * 255;
      bytes[i * 4 + 2] = clamp01(0.5 - across * 1.1) * 255;
      bytes[i * 4 + 3] = clamp01(0.5 - along * 1.1) * 255;
    }
  }
  const texture = new THREE.DataTexture(bytes, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  texture.name = 'bark.sugi';
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 8;
  texture.needsUpdate = true;
  return texture;
}

/* ---------- geometry ---------- */

/** aPlant: x kind, y how freely the point moves, z open sky (0 is deep inside), w phase of its bough. */
class MeshWriter {
  constructor() { this.p = []; this.n = []; this.uv = []; this.a = []; this.index = []; }

  vertex(p, n, u, v, kind, flex, open, phase) {
    this.p.push(p.x, p.y, p.z);
    this.n.push(n.x, n.y, n.z);
    this.uv.push(u, v);
    this.a.push(kind, flex, open, phase);
    return this.p.length / 3 - 1;
  }

  quad(a, b, c, d) { this.index.push(a, b, c, a, c, d); }

  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('aPlant', new THREE.Float32BufferAttribute(this.a, 4));
    g.setIndex(this.index);
    return g;
  }
}

const BARK = 0;
const SPRAY = 1;
const SHADE = 2;
const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

const SILHOUETTES = {
  // An open-grown cedar at the forest edge: a full, round-shouldered crown with skirts almost to the ground.
  A: { seed: 41, crown: 0.17, reach: 3.4, power: 0.6, near: 184, far: 58, drop: 0.09, sweep: 0.35, snags: 4, top: 0 },
  // A forest cedar: a tall bare trunk, a high open crown with missing boughs and an old broken double top.
  B: { seed: 97, crown: 0.46, reach: 3.1, power: 0.55, near: 136, far: 44, drop: 0.2, sweep: -0.7, snags: 13, top: 1 },
};

function buildCedar(shape, near) {
  const random = randomSource(shape.seed);
  const w = new MeshWriter();
  const H = TREE_HEIGHT;
  const centre = (y) => {
    const t = clamp01(y / H);
    return V(shape.sweep * (1 - Math.exp(-y / 3)) * (1 - 0.6 * t), y, 0.22 * Math.sin(t * 5 + shape.seed) * t);
  };
  const radius = (y) => 0.44 * Math.pow(1 - clamp01(y / H), 0.8) + 0.025;

  // Trunk: buttressed foot, long even taper. It continues below ground to meet a steep slope.
  const sides = near ? 11 : 5;
  const rings = near ? [-1.6, -0.1, 0.35, 0.9, 2, 4.5, 8, 12.5, 17.5, 22, H * 0.985] : [-1.6, 0.6, 8, 17, H * 0.97];
  let previous = null;
  for (const y of rings) {
    const c = centre(Math.max(0, y));
    const row = [];
    for (let i = 0; i <= sides; i++) {
      const angle = (i / sides) * TAU;
      const foot = Math.exp(-Math.max(0, y) / 0.75);
      const r = radius(y) + foot * (0.26 + 0.17 * Math.cos(angle * 5 + 0.6));
      const n = V(Math.cos(angle), 0.03 + foot * 0.45, Math.sin(angle)).normalize();
      row.push(w.vertex(V(c.x + Math.cos(angle) * r, y, c.z + Math.sin(angle) * r), n, i / sides, y / 3.2,
        BARK, 0, lerp(0.35, 1, smooth(-0.1, 1.6, y)) * (y > shape.crown * H ? 0.6 : 1), 0));
    }
    if (previous) for (let i = 0; i < sides; i++) w.quad(previous[i], row[i], row[i + 1], previous[i + 1]);
    previous = row;
  }

  // Dead lower branches.
  if (near) {
    for (let i = 0; i < shape.snags; i++) {
      const y = lerp(0.12, shape.crown + 0.06, (i + random()) / shape.snags) * H;
      const angle = i * GOLDEN + random();
      const c = centre(y);
      const out = V(Math.cos(angle), 0, Math.sin(angle));
      const side = V(-out.z, 0, out.x);
      const length = 0.5 + random() * 1.3;
      const tip = c.clone().addScaledVector(out, radius(y) + length).add(V(0, -0.12 * length, 0));
      const end = w.vertex(tip, out, 0.2, 1, BARK, 0.15, 0.8, 0);
      const base = [[1, 0], [-0.5, 0.87], [-0.5, -0.87]].map(([a, b]) => {
        const n = side.clone().multiplyScalar(b).add(V(0, a, 0));
        return w.vertex(c.clone().addScaledVector(out, radius(y) * 0.8).addScaledVector(n, 0.045), n, 0.2, 0, BARK, 0, 0.6, 0);
      });
      for (let k = 0; k < 3; k++) w.index.push(base[k], base[(k + 1) % 3], end);
    }
  }

  // A dark inner volume stops the sky from showing through the middle of the crown.
  const coreSides = near ? 8 : 5;
  const coreRings = near ? 6 : 3;
  previous = null;
  for (let j = 0; j <= coreRings; j++) {
    const t = j / coreRings;
    const y = lerp(shape.crown + 0.035, 0.97, t) * H;
    const c = centre(y);
    const row = [];
    for (let i = 0; i <= coreSides; i++) {
      const angle = (i / coreSides) * TAU;
      const r = j === 0 ? radius(y) : shape.reach * 0.26 * Math.pow(1 - t, 0.8) * (0.8 + 0.35 * Math.sin(i * 2.3 + j * 1.9)) + 0.05;
      const ringAngle = i === coreSides ? 0 : angle;
      const rr = i === coreSides ? (j === 0 ? r : shape.reach * 0.26 * Math.pow(1 - t, 0.8) * (0.8 + 0.35 * Math.sin(j * 1.9)) + 0.05) : r;
      row.push(w.vertex(V(c.x + Math.cos(ringAngle) * rr, y, c.z + Math.sin(ringAngle) * rr),
        V(Math.cos(angle), 0.1, Math.sin(angle)).normalize(), (i / coreSides) * 2, t * 5, SHADE, 0, 0.42, 0));
    }
    if (previous) for (let i = 0; i < coreSides; i++) w.quad(previous[i], row[i], row[i + 1], previous[i + 1]);
    previous = row;
  }

  // Layered boughs: they rise near the top, hang lower down, and curl up a little at the tip.
  const boughs = near ? shape.near : shape.far;
  const segments = near ? 2 : 1;
  for (let i = 0; i < boughs; i++) {
    const s = (i + 0.5) / boughs;
    const t = 1 - Math.pow(1 - s, 0.72); // more boughs where the crown is wide
    const angle = i * GOLDEN + (random() - 0.5) * 0.7;
    // Visible foliage layers. They climb round the trunk and swell on one side, so no ring of boughs ever closes into a cone.
    const layer = Math.sin(t * 40 + 1.3 * Math.sin(t * 9 + shape.seed) + 1.1 * Math.sin(angle + shape.seed));
    const tier = 0.82 + 0.33 * layer + 0.14 * Math.sin(angle * 2 + t * 7 + shape.seed);
    const oneSided = 1 + shape.drop * 1.2 * Math.cos(angle - 2.1);
    if (random() < shape.drop) continue;
    const y = Math.min(0.985, lerp(shape.crown, 1, t) + (random() - 0.5) * 0.012) * H;
    const length = (shape.reach * Math.pow(1 - t, shape.power) * tier * oneSided + 0.55) * lerp(0.82, 1.15, random()) * (near ? 1 : 1.06);
    const forked = shape.top && t > 0.8 ? (i % 2 ? 0.55 : -0.5) : 0;
    const c = centre(y).add(V(forked, 0, forked * 0.4));
    const out = V(Math.cos(angle), 0, Math.sin(angle));
    const side = V(-out.z, 0, out.x);
    const rise = lerp(-0.42, 0.75, Math.pow(t, 1.4)) + (random() - 0.5) * 0.25;
    const width = Math.min(2.5, length * 0.72 + 0.35) * (near ? 1 : 1.75);
    const phase = random();
    const point = (k) => c.clone().addScaledVector(out, length * (0.02 + 0.98 * k))
      .add(V(0, length * (rise * k - 0.42 * k * k + 0.3 * k * k * k), 0));
    const rolls = near ? [0.35 + random() * 0.35, -1.0 - random() * 0.35] : [0.55 + random() * 0.4, -0.85];
    const lit = lerp(0.42, 1, smooth(-0.7, 0.8, layer)); // a bough that ends inside its layer stands under the one above it
    for (const roll of rolls) {
      const across = side.clone().multiplyScalar(Math.cos(roll)).add(V(0, Math.sin(roll), 0)).normalize();
      let last = null;
      for (let k = 0; k <= segments; k++) {
        const u = k / segments;
        const p = point(u);
        const pair = [];
        for (const v of [0, 1]) {
          const q = p.clone().addScaledVector(across, (v - 0.5) * width);
          q.y -= Math.abs(v - 0.5) * width * 0.3 * u; // sprays hang from the bough
          const n = V(q.x - c.x, 0, q.z - c.z).normalize().multiplyScalar(0.35 + 0.65 * u).add(V(0, 0.55 + 0.4 * t, 0)).normalize();
          const open = clamp01(0.1 + 0.8 * u + 0.2 * t) * lerp(lit, 1, 0.35 * t);
          pair.push(w.vertex(q, n, lerp(0.02, 0.98, u), v, SPRAY, u, open, phase));
        }
        if (last) w.quad(last[0], pair[0], pair[1], last[1]);
        last = pair;
      }
    }
  }
  return w.build();
}

/**
 * Trees of the ridge. A ring of equal boughs reads as a stacked cone from far away, so every sugi bough here has its own length,
 * bearing and tilt inside an oval crown, and a storm has left holes. The red pines carry flat leaf clouds with sky between them.
 * spine: [height, x, z] of the trunk, the height in shares of the tree and the rest in metres. The wind blows toward +X.
 * crown: [foot, head, boughs, reach, skew]. The skew makes the lee side longer. holes: [height, bearing] of the lost boughs.
 * clouds: [height, x, z, half width, half depth, light]. x and z are metres from the trunk at that height.
 */
const RIDGE_SILHOUETTES = {
  // A sugi in its best years: a narrow, uneven oval, widest below the middle, with a blunt feathery head.
  A: { seed: 173, girth: 0.34, spine: [[0.3, 0.1, 0], [0.97, 0.5, 0.2]], limbs: 0, clouds: [],
    crown: [0.13, 0.95, 28, 3.5, 0.16], holes: [[0.42, 2.6], [0.68, 5.2]] },
  // An old sugi: a bare foot, heavy boughs on the lee side, wide storm holes and a broken double head.
  B: { seed: 211, girth: 0.46, spine: [[0.36, -0.3, 0.1], [0.9, -0.9, 0.3]], limbs: 0, clouds: [],
    crown: [0.26, 0.93, 26, 4.5, 0.34], holes: [[0.36, 3.4], [0.56, 0.4], [0.62, 3.0], [0.8, 4.4]] },
  // Akamatsu, the red pine of thin ridge soil: a long bare trunk that the wind has bent, and a few flat plates of needles on the lee side.
  C: { seed: 307, girth: 0.36, spine: [[0.3, 0.2, 0.2], [0.58, 1.9, -0.2], [0.88, 3.4, 0.3]], limbs: 4,
    clouds: [[0.55, 2.9, 0.9, 2.3, 0.7, 0.7], [0.63, -2.2, -0.8, 1.9, 0.65, 0.76], [0.74, 2.6, -1.3, 2.7, 0.8, 0.86], [0.83, -1.3, 1.0, 2.1, 0.75, 0.92], [0.92, 0.9, 0.2, 2.7, 0.95, 1]] },
};

function buildRidgeTree({ seed, girth, spine, limbs, clouds, crown, holes }) {
  const random = randomSource(seed);
  const w = new MeshWriter();
  const H = TREE_HEIGHT;
  // The roots go deep, because the ground mesh is coarse this far out and can lie some metres off the true height.
  const bones = [[-6 / H, 0, 0], ...spine];
  const trunkAt = (h) => {
    const i = Math.max(1, bones.findIndex((b, k) => k && b[0] >= h) === -1 ? bones.length - 1 : bones.findIndex((b, k) => k && b[0] >= h));
    const [a, b] = [bones[i - 1], bones[i]];
    const t = clamp01((h - a[0]) / (b[0] - a[0]));
    return V(lerp(a[1], b[1], t), h * H, lerp(a[2], b[2], t));
  };
  const rings = bones.map(([h, x, z], i) => Array.from({ length: 4 }, (_, k) => {
    const angle = (k / 3) * TAU;
    const r = girth * (i ? 1 - 0.8 * h : 1.2);
    return w.vertex(V(x + Math.cos(angle) * r, h * H, z + Math.sin(angle) * r), V(Math.cos(angle), 0.15, Math.sin(angle)).normalize(), (k / 3) * 2, h * 5, BARK, 0, 0.62, 0);
  }));
  for (let i = 1; i < rings.length; i++) for (let k = 0; k < 3; k++) w.quad(rings[i - 1][k], rings[i][k], rings[i][k + 1], rings[i - 1][k + 1]);

  if (crown) {
    const [foot, head, boughs, wide, skew] = crown;
    for (let i = 0; i < boughs; i++) {
      const t = (i + 0.7 * random()) / boughs;
      const h = lerp(foot, head, t);
      const angle = i * GOLDEN + (random() - 0.5) * 0.9;
      const lost = holes.some(([y, a]) => Math.abs(h - y) < 0.07 && Math.cos(angle - a) > 0.45);
      const oval = 0.24 + 0.76 * Math.pow(Math.sin(Math.PI * Math.pow(lerp(0.12, 0.97, t), 0.72)), 0.75);
      const reach = wide * oval * lerp(0.62, 1.2, random()) * (1 + skew * Math.cos(angle)) * (lost ? 0.36 : 1);
      const deep = lerp(1.7, 2.6, random()) * lerp(1.1, 0.75, t) * (lost ? 0.6 : 1);
      const out = V(Math.cos(angle), 0, Math.sin(angle));
      // Each spray leans to one side, so a bough that points at the eye still shows its needles.
      const roll = (i % 2 ? 1 : -1) * lerp(0.15, 0.7, random());
      const across = V(-out.z * Math.sin(roll), Math.cos(roll), out.x * Math.sin(roll));
      const sag = lerp(0.12, 0.5, random()) * (1 - 0.8 * t);
      const phase = random();
      const root = trunkAt(h);
      const at = (u, v) => {
        const p = root.clone().addScaledVector(out, lerp(-0.12, 1, u) * reach).addScaledVector(across, (v - 0.5) * 2 * deep);
        p.y += reach * (0.16 * t - sag * u);
        const n = out.clone().multiplyScalar(0.3 + 0.6 * u).add(V(0, lerp(-0.25, 1, v), 0)).normalize();
        return w.vertex(p, n, lerp(0.03, 0.98, u), v, SPRAY, 0.3 + 0.7 * u, lerp(0.55, 1, t) * lerp(0.45, 1, v), phase);
      };
      w.quad(at(0, 0), at(1, 0), at(1, 1), at(0, 1));
    }
    // Two crossed upright sprays clothe the trunk and end in the leader.
    for (const yaw of [0.4, 2.0]) {
      const side = V(Math.cos(yaw), 0, Math.sin(yaw));
      const [low, high] = [trunkAt(lerp(foot, head, 0.3)), trunkAt(1.02)];
      const at = (u, v) => w.vertex(low.clone().lerp(high, u).addScaledVector(side, (v - 0.5) * 3.2), side.clone().multiplyScalar(v - 0.5).add(V(0, 0.6, 0)).normalize(), lerp(0.03, 0.98, u), v, SPRAY, 0.1 + 0.7 * u, lerp(0.2, 0.8, u), 0.5);
      w.quad(at(0, 0), at(0, 1), at(1, 1), at(1, 0));
    }
  }
  clouds.forEach(([h, x, z, half, deep, light], c) => {
    const root = trunkAt(h - 0.05);
    const middle = trunkAt(h).add(V(x, 0, z));
    if (c < limbs) { // a crooked limb carries the plate
      const rise = V(0, 0.13, 0);
      const n = V(-z, 0.4, x).normalize();
      w.quad(...[[root, -1], [middle, -0.4], [middle, 0.4], [root, 1]].map(([p, e]) => w.vertex(p.clone().addScaledVector(rise, e), n, 0.2, e, BARK, 0, 0.6, 0)));
    }
    // Two upright planes cross in each cloud. In each plane two sprays grow out from the middle, hang a little and end in open shoots.
    const phase = random();
    const turn = c * 1.9 + random() * 0.6;
    for (const yaw of [turn, turn + 1.45]) {
      for (const way of [1, -1]) {
        const out = V(Math.cos(yaw) * way, 0, Math.sin(yaw) * way);
        const reach = half * lerp(0.8, 1.24, random());
        const lift = (random() - 0.5) * deep * 0.5;
        const at = (u, v) => {
          const p = middle.clone().addScaledVector(out, lerp(-0.22, 1, u) * reach).add(V(0, (v - 0.5) * 2 * deep * lerp(1.05, 0.9, u) + lift * u - reach * 0.16 * u * u, 0));
          const n = out.clone().multiplyScalar(0.25 + 0.6 * u).add(V(0, lerp(-0.25, 1, v), 0)).normalize();
          return w.vertex(p, n, lerp(0.03, 0.98, u), v, SPRAY, 0.35 + 0.65 * u, light * lerp(0.4, 1, v), phase);
        };
        w.quad(at(0, 0), at(1, 0), at(1, 1), at(0, 1));
      }
    }
  });
  return w.build();
}

const BLOSSOM = 1;

/** A wild mountain cherry for the far slopes: a short leaning trunk, rising limbs and a loose crown of six uneven clouds. */
function buildWildCherry() {
  const random = randomSource(449);
  const w = new MeshWriter();
  const limb = (from, to, r0, r1, sides) => {
    const rows = [[from, r0], [to, r1]].map(([p, r]) => Array.from({ length: sides + 1 }, (_, i) => {
      const angle = (i / sides) * TAU;
      return w.vertex(p.clone().add(V(Math.cos(angle) * r, 0, Math.sin(angle) * r)), V(Math.cos(angle), 0.1, Math.sin(angle)).normalize(), i / sides, 0, BARK, 0, 0.55, 0);
    }));
    for (let i = 0; i < sides; i++) w.quad(rows[0][i], rows[1][i], rows[1][i + 1], rows[0][i + 1]);
  };
  const fork = V(0.35, 2.7, 0.1);
  limb(V(-0.1, -3, 0), fork, 0.27, 0.14, 4);
  // [x, y, z, radius]: the clouds keep gaps between them, so the sky and the slope show through the crown.
  const clouds = [[0.5, 7.3, 0.1, 1.75], [2.5, 5.9, 0.7, 1.7], [-1.9, 6.1, 1.2, 1.8], [-1.2, 5.2, -2.2, 1.65], [1.5, 5.1, -2.0, 1.55], [0.6, 4.7, 2.5, 1.5]];
  clouds.forEach(([x, y, z, radius], c) => {
    const middle = V(x, y, z);
    if (c > 0 && c < 5) limb(fork, middle, 0.12, 0.04, 2);
    const phase = random();
    for (let i = 0; i < 7; i++) {
      const lift = 1 - (2 * (i + 0.5)) / 7;
      const angle = i * GOLDEN + c;
      const flat = Math.sqrt(1 - lift * lift);
      const out = V(Math.cos(angle) * flat, lift, Math.sin(angle) * flat);
      const p = middle.clone().addScaledVector(out, radius * 0.5 * lerp(0.8, 1.2, random())).setY(y + out.y * radius * 0.38);
      // Each card faces out from its cloud but stands mostly upright, so no view meets a flat stack.
      const face = V(out.x + (random() - 0.5) * 0.9, out.y * 0.45, out.z + (random() - 0.5) * 0.9).normalize();
      const side = V(face.z, 0, -face.x).normalize();
      const tall = side.clone().cross(face).normalize();
      const spin = (random() - 0.5) * 1.2;
      const [a, b] = [side.clone().multiplyScalar(Math.cos(spin)).addScaledVector(tall, Math.sin(spin)), tall.clone().multiplyScalar(Math.cos(spin)).addScaledVector(side, -Math.sin(spin))];
      const half = radius * lerp(0.72, 0.98, random());
      w.quad(...[[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => {
        const q = p.clone().addScaledVector(a, u * half).addScaledVector(b, v * half * 0.86);
        const n = q.clone().sub(V(0.4, 4.6, 0)).normalize().lerp(out, 0.4).normalize();
        return w.vertex(q, n, u * 0.5 + 0.5, v * 0.5 + 0.5, BLOSSOM, 0.6, lerp(0.5, 1, smooth(3.2, 7.6, q.y)), phase);
      }));
    }
  });
  return w.build();
}

const CULM = 0;
const SASA = 1;
const FERN = 2;

/**
 * Kuma-zasa: slender canes that lean out and bow under their own leaves. Each leaf is long and narrow, folded along its rib, and
 * droops from its middle to a fine point. Far from the trail a leaf is one fold less.
 */
function buildSasa(near) {
  const random = randomSource(263);
  const w = new MeshWriter();
  for (let i = 0; i < 8; i++) {
    const angle = i * GOLDEN + random() * 0.5;
    const r = 0.46 * Math.sqrt((i + 0.3) / 8);
    const height = 0.52 + random() * 0.46;
    const bow = height * lerp(0.28, 0.62, random());
    const foot = V(Math.cos(angle) * r, -0.08, Math.sin(angle) * r);
    const lean = V(Math.cos(angle), 0, Math.sin(angle));
    const cane = (t) => foot.clone().addScaledVector(lean, bow * t * t).add(V(0, (height + 0.08) * (t - 0.2 * t * t * t), 0));
    const phase = random();
    const side = V(-lean.z, 0, lean.x);
    const n = lean.clone().setY(0.2).normalize();
    const joints = near ? 3 : 1;
    let below = null;
    for (let j = 0; j <= joints; j++) {
      const t = j / joints;
      const thick = lerp(0.0042, 0.0018, t);
      const ring = [-1, 1].map((e) => w.vertex(cane(t).addScaledVector(side, e * thick), n, e * 0.5 + 0.5, t, CULM, t, lerp(0.16, 0.7, t), phase));
      if (below) w.quad(below[0], below[1], ring[1], ring[0]);
      below = ring;
    }
    const leaves = 5;
    for (let k = 0; k < leaves; k++) {
      const lift = k / (leaves - 1);
      const base = cane(0.5 + 0.5 * lift);
      // Leaves take turns left and right of the cane, and the last one follows its tip.
      const heading = angle + (k === leaves - 1 ? 0 : k % 2 ? 1 : -1) * lerp(1.5, 0.8, lift) + (random() - 0.5) * 0.7;
      const out = V(Math.cos(heading), 0, Math.sin(heading));
      const across = V(-out.z, 0, out.x);
      const length = lerp(0.2, 0.33, random());
      const half = length * lerp(0.082, 0.112, random()) + 0.004;
      const rise = lerp(0.25, 0.7, random());
      const drop = lerp(0.7, 1.25, random());
      const at = (t, s) => base.clone().addScaledVector(out, length * t * (1 - 0.2 * t))
        .addScaledVector(across, s * half * (1 - 0.35 * t * t)).add(V(0, length * (rise * t - drop * t * t) + Math.abs(s) * half * 0.45, 0));
      const flex = 0.55 + 0.45 * lift;
      const open = lerp(0.24, 0.92, lift * lerp(0.7, 1, random()));
      const add = (t, s) => {
        const slope = rise - 2 * drop * t; // the leaf turns over with its bend, so its arch catches the sky and its point does not
        const up = V(-out.x * slope, 1, -out.z * slope).normalize();
        return w.vertex(at(t, s), up.addScaledVector(across, -s * 0.4).normalize(), t, s * 0.5 + 0.5, SASA, flex + t * 0.35, open * lerp(0.75, 1, Math.sin(Math.min(1, t * 1.6) * 1.57)), phase);
      };
      const rows = near ? [0, 0.36, 0.72] : [0, 0.5];
      let last = null;
      for (const t of rows) { // the shader cuts the smooth outline
        const row = (near ? [-1, 0, 1] : [-1, 1]).map((s) => add(t, s));
        for (let q = 1; last && q < row.length; q++) w.quad(last[q - 1], row[q - 1], row[q], last[q]);
        last = row;
      }
      const tip = add(1, 0);
      for (let q = 1; q < last.length; q++) w.index.push(last[q - 1], tip, last[q]);
    }
  }
  return w.build();
}

/** Mountain fern: a shuttlecock of arched fronds, folded along the rib. */
function buildFern() {
  const random = randomSource(264);
  const w = new MeshWriter();
  for (let i = 0; i < 11; i++) {
    const angle = i * GOLDEN + random() * 0.3;
    const out = V(Math.cos(angle), 0, Math.sin(angle));
    const across = V(-out.z, 0, out.x);
    const length = 0.62 + random() * 0.3;
    const rise = 0.7 + 0.6 * (i / 11);
    const phase = random();
    let last = null;
    for (let k = 0; k <= 3; k++) {
      const t = k / 3;
      const p = V(0, -0.02, 0).addScaledVector(out, length * (0.03 + 0.95 * t - 0.12 * t * t)).add(V(0, length * (rise * t - 0.72 * t * t), 0));
      const row = [-1, 0, 1].map((s) => w.vertex(
        p.clone().addScaledVector(across, s * 0.25 * length).add(V(0, Math.abs(s) * 0.045 * length, 0)),
        V(out.x * 0.4 * t - across.x * s * 0.3, 1, out.z * 0.4 * t - across.z * s * 0.3).normalize(),
        lerp(0.01, 0.99, t), s * 0.5 + 0.5, FERN, t, 0.25 + 0.75 * t, phase));
      if (last) { w.quad(last[0], row[0], row[1], last[1]); w.quad(last[1], row[1], row[2], last[2]); }
      last = row;
    }
  }
  return w.build();
}

const SHRUB = 3;

/** A woodland shrub one metre high: ten ragged leaf cards round a low mound. Its size and girth make it moss-low or as tall as a man. */
function buildThicket() {
  const random = randomSource(587);
  const w = new MeshWriter();
  for (let i = 0; i < 10; i++) {
    const lift = i < 6 ? 0.3 : 0.68;
    const angle = i * GOLDEN + random() * 0.5;
    const out = V(Math.cos(angle), 0, Math.sin(angle));
    const middle = out.clone().multiplyScalar((i < 6 ? 0.36 : 0.16) * lerp(0.8, 1.2, random())).setY(lift * lerp(0.9, 1.1, random()));
    const face = V(out.x + (random() - 0.5) * 0.8, 0.35 + lift * 0.5, out.z + (random() - 0.5) * 0.8).normalize();
    const side = V(face.z, 0, -face.x).normalize();
    const tall = face.clone().cross(side).normalize();
    const half = lerp(0.4, 0.52, random());
    const phase = random();
    w.quad(...[[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => {
      const q = middle.clone().addScaledVector(side, u * half).addScaledVector(tall, v * half * 0.82);
      const n = q.clone().sub(V(0, 0.1, 0)).normalize().lerp(face, 0.35).normalize();
      return w.vertex(q, n, u * 0.5 + 0.5, v * 0.5 + 0.5, SHRUB, clamp01(q.y) * 0.5, lerp(0.22, 1, smooth(-0.05, 0.95, q.y)), phase);
    }));
  }
  return w.build();
}

/* ---------- shaders ---------- */

const PLANT_LIGHT_GLSL = /* glsl */ `
uniform vec3 uSkyLight;
uniform vec3 uGroundLight;
uniform vec3 uDuskLight;
uniform vec3 uDuskDir;
uniform vec3 uHazeNear;
uniform vec3 uHazeMid;
uniform vec3 uHazeFar;
uniform vec4 uAir; // clear-air density, mist density, mist height, valley floor
uniform int uLampCount;
uniform vec4 uLampPlace[${MAX_LAMPS}]; // position, reach
uniform vec3 uLampColor[${MAX_LAMPS}];

vec3 plantLight(vec3 n, vec3 place, float open, float through) {
  vec3 light = mix(uGroundLight, uSkyLight, n.y * 0.5 + 0.5) * open;
  light += uDuskLight * max(0.0, (dot(n, uDuskDir) + through) / (1.0 + through)) * open;
  for (int i = 0; i < ${MAX_LAMPS}; i++) {
    if (i >= uLampCount) break;
    vec3 to = uLampPlace[i].xyz - place;
    float d = length(to);
    float reach = uLampPlace[i].w;
    float edge = max(0.0, 1.0 - d / reach);
    if (edge <= 0.0) continue;
    float wrap = max(0.0, (dot(n, to / max(d, 0.01)) + through) / (1.0 + through));
    light += uLampColor[i] * wrap * edge * edge / (1.0 + d * d * 0.09) * (0.35 + 0.65 * open);
  }
  return light;
}

/** Blue-hour air: thin haze everywhere, plus cold mist that pools on the valley floor. */
vec3 throughAir(vec3 color, vec3 place) {
#ifdef SHARED_AIR
  return applyHaze(color, place, cameraPosition);
#else
  float d = distance(place, cameraPosition);
  float height = max(0.0, mix(place.y, cameraPosition.y, 0.35) - uAir.w);
  float clear = exp(-d * (uAir.x + uAir.y * exp(-height / uAir.z)));
  vec3 haze = mix(mix(uHazeNear, uHazeMid, smoothstep(50.0, 260.0, d)), uHazeFar, smoothstep(260.0, 900.0, d));
  return mix(haze, color, clear);
#endif
}
`;

const OUTPUT_GLSL = /* glsl */ `
#if DIAGNOSTIC == 1
  float key = max(0.0, dot(n, normalize(vec3(0.4, 0.8, 0.45))));
  gl_FragColor = vec4(vec3(0.58) * (0.08 + 0.12 * (n.y * 0.5 + 0.5) + 0.5 * key), cut);
#elif DIAGNOSTIC == 2
  gl_FragColor = vec4(normalize((viewMatrix * vec4(n, 0.0)).xyz) * 0.5 + 0.5, cut);
#else
  gl_FragColor = vec4(throughAir(color, vPlace), cut);
#endif
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
`;

const CUT_GLSL = /* glsl */ `
/** A cut-out edge one pixel wide, for multisample coverage. */
float leafEdge(float a) {
  return clamp((a - 0.5) / max(fwidth(a), 0.0001) + 0.5, 0.0, 1.0);
}
`;

const STRAIN_GLSL = /* glsl */ `
/** The colour of one tree: blue pine, cypress green or slate spruce in rgb, and light or dark in a. */
vec4 cedarStrain(float tint) {
  float kind = fract(tint * 3.77);
  vec3 hue = kind < 0.36 ? vec3(0.74, 0.98, 1.42) : kind < 0.72 ? vec3(0.98, 1.10, 0.74) : vec3(1.22, 1.16, 1.36);
  return vec4(hue, mix(0.62, 1.32, fract(tint * 7.31)));
}
`;

const CEDAR_VERTEX = /* glsl */ `
attribute vec4 aPlant;
attribute vec4 aTree; // phase, tint, height, sway frequency
varying vec3 vPlace;
varying vec3 vNormalW;
varying vec2 vUv;
varying vec4 vPlant;
varying float vTint;
varying float vAbove;
#ifdef CHERRY
attribute float aGlow; // light from the nearest settlement
varying float vGlow;
#endif
${WIND_GLSL}
void main() {
#ifdef CHERRY
  vGlow = aGlow;
#endif
  mat4 toWorld = modelMatrix * instanceMatrix;
  vec3 root = toWorld[3].xyz;
  vec3 place = (toWorld * vec4(position, 1.0)).xyz;
  float above = place.y - root.y;
  float h = clamp(above / aTree.z, 0.0, 1.0);
#ifdef CHERRY
  // Every tree lacks one or two of its six clouds, so no two of them share an outline.
  if (aPlant.x > 0.5 && fract(aPlant.w * 5.37 + aTree.x * 3.1) < 0.24) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
#endif

  // The heavy crown follows each gust late. Bend grows with the square of height, so the roots stay fixed.
  float t = uWindTime - 0.6;
  vec3 crown = root + vec3(0.0, aTree.z * 0.75, 0.0);
  vec3 wind = valleyWind(crown, t);
  float gust = valleyGust(crown.xz, t);
  float speed = length(wind.xz);
  vec2 dir = wind.xz / max(speed, 0.01);
  float turn = ${TAU.toFixed(7)} * aTree.w * uWindTime + aTree.x * ${TAU.toFixed(7)};
  vec2 bend = dir * (speed * 0.05 + (0.04 + 0.2 * gust) * sin(turn));
  bend += vec2(-dir.y, dir.x) * (0.03 + 0.09 * gust) * sin(turn * 0.83 + 1.9);
  bend *= h * h * aTree.z / 25.0;
  place.xz += bend;
  place.y -= dot(bend, bend) / max(above, 1.0) * 0.5;

  float rock = sin(uWindTime * (3.0 + 2.6 * aPlant.w) + aPlant.w * 43.0 + aTree.x * 17.0);
  place += (wind * 0.016 + vec3(0.0, 0.07 * rock, 0.0) * (0.25 + gust)) * aPlant.y * h;

  vPlace = place;
  vNormalW = normalize(mat3(toWorld) * normal);
  vUv = uv;
  vPlant = aPlant;
  vTint = aTree.y;
  vAbove = above;
  gl_Position = projectionMatrix * viewMatrix * vec4(place, 1.0);
}
`;

const CEDAR_FRAGMENT = /* glsl */ `
uniform sampler2D uFoliage;
uniform sampler2D uBark;
varying vec3 vPlace;
varying vec3 vNormalW;
varying vec2 vUv;
varying vec4 vPlant;
varying float vTint;
varying float vAbove;
${PLANT_LIGHT_GLSL}
${CUT_GLSL}
${STRAIN_GLSL}
void main() {
  vec3 n = normalize(vNormalW);
  vec3 color;
  float cut = 1.0;
  vec3 toEye = cameraPosition - vPlace;
  float far = length(toEye);
  vec4 strain = cedarStrain(vTint);
  strain = mix(vec4(1.0, 1.0, 1.0, 0.95), strain, mix(0.4, 1.0, smoothstep(25.0, 110.0, far))); // a light touch on the trees beside the trail
  vec4 leaf = texture2D(uFoliage, vUv);
  vec2 barkUv = vec2(vUv.x * 3.0, vUv.y);
  vec4 grain = texture2D(uBark, barkUv);
  float edge = leafEdge(leaf.a);

  if (vPlant.x < 0.5) {
    // Bark: long fibrous red-grey strips, damp and mossy at the foot.
    vec3 around = normalize(cross(vec3(0.0, 1.0, 0.0), n));
    n = normalize(n + (around * -(grain.b * 2.0 - 1.0) + vec3(0.0, grain.a * 2.0 - 1.0, 0.0)) * 1.1);
    float fibre = grain.r;
    vec3 bark = mix(vec3(0.066, 0.045, 0.035), vec3(0.098, 0.081, 0.070), grain.g); // red-brown strips and grey weathered ones
    bark *= mix(0.35, 1.0, smoothstep(0.25, 0.85, fibre));
    bark *= mix(0.8, 1.2, vTint);
    float moss = smoothstep(2.6, 0.1, vAbove + (0.7 - fibre) * -1.6) * (0.55 + 0.45 * n.z);
    bark = mix(bark, vec3(0.040, 0.062, 0.022), moss * 0.75);
    color = bark * plantLight(n, vPlace, vPlant.z, 0.15);
  } else if (vPlant.x < 1.5) {
    if (edge < 0.02) discard;
    cut = edge;
    // Three depths in every bough: a dark heart at the trunk, cool pine in the middle and moonlit sage at the open tips.
    float outer = smoothstep(0.12, 0.95, vPlant.y);
    vec3 green = mix(vec3(0.014, 0.019, 0.019), vec3(0.053, 0.067, 0.051), leaf.r * mix(0.45, 1.0, outer));
    green = mix(green, vec3(0.124, 0.142, 0.106), leaf.g * leaf.g * outer * 0.8);
    green = mix(green, vec3(0.098, 0.070, 0.042), smoothstep(0.76, 1.0, vTint) * 0.25 * outer); // some trees keep bronze winter tips
    green *= strain.rgb * strain.a;
    // The upper face of a bough holds the skylight and its underside does not, so each layer shows a pale top over a dark gap.
    vec3 plane = cross(dFdx(vPlace), dFdy(vPlace));
    float top = plane.y * sign(dot(plane, toEye)) / max(length(plane), 1e-9);
    float above = smoothstep(-0.55, 0.6, top);
    color = green * (0.45 + 0.85 * leaf.r) * mix(0.55, 1.3, above) * plantLight(n, vPlace, vPlant.z, 0.45);
    // Blue-hour light on the needle ends of the open layers, near the eye only. Far crowns get their own cold line below.
    color += uSkyLight * leaf.r * leaf.r * outer * above * vPlant.z * vPlant.z * 0.0065 * (1.0 - smoothstep(45.0, 90.0, far));
  } else {
    // The inner crown shows the same sprays in deep shade.
    color = mix(vec3(0.008, 0.012, 0.013), vec3(0.026, 0.037, 0.032), leaf.r * edge) * strain.rgb * strain.a * plantLight(n, vPlace, vPlant.z, 0.4);
  }
  // Past 34 m the trees begin to turn to blue-hour shapes, so the slope behind the alley parts from the trees beside it: colour goes first, and open sky keeps a thin cold line on each crown.
  float away = smoothstep(34.0, 300.0, far);
  vec3 distant = mix(mix(uHazeNear, uHazeMid, smoothstep(45.0, 200.0, far)), uHazeFar, smoothstep(200.0, 340.0, far));
  distant *= mix(vec3(1.0), strain.rgb, 0.45) * mix(0.72, 1.18, strain.a * 0.8); // neighbours stay apart in the haze
  color = mix(color, distant, away * 0.56);
  float rim = pow(max(1.0 - abs(dot(n, toEye / far)), 0.0), 3.0) * (0.4 + 0.6 * max(n.y, 0.0)) * vPlant.z;
  color += uSkyLight * rim * 0.035 * smoothstep(60.0, 110.0, far);
  ${OUTPUT_GLSL}
}
`;

const CHERRY_FRAGMENT = /* glsl */ `
uniform sampler2D uFoliage;
uniform vec3 uBlossom;
uniform vec3 uYoungLeaf;
varying vec3 vPlace;
varying vec3 vNormalW;
varying vec2 vUv;
varying vec4 vPlant;
varying float vTint;
varying float vAbove;
varying float vGlow;
${PLANT_LIGHT_GLSL}
${CUT_GLSL}
void main() {
  vec3 n = normalize(vNormalW);
  vec4 spray = texture2D(uFoliage, vUv);
  float edge = leafEdge(spray.a);
  float cut = 1.0;
  vec3 albedo = vec3(0.050, 0.040, 0.040);
  if (vPlant.x > 0.5) {
    if (edge < 0.02) discard;
    cut = edge;
    // Yamazakura opens its copper leaves with its flowers. Some trees show more leaf than others.
    float leaf = clamp(spray.g * mix(0.65, 1.0, vTint) + mix(0.02, 0.26, vTint * vTint), 0.0, 1.0);
    albedo = mix(uBlossom * mix(0.62, 1.08, spray.r), uYoungLeaf * (0.7 + 0.6 * spray.r), leaf);
    albedo *= mix(0.84, 1.1, fract(vTint * 5.3)) * mix(vec3(0.95, 0.97, 1.06), vec3(1.07, 0.98, 0.93), fract(vTint * 8.9)); // lavender to pale peach
  }
  // Petals scatter the blue sky inside the crown, so their light is softer and greyer than on a needle.
  vec3 light = plantLight(n, vPlace, vPlant.z, 0.6);
  light = mix(light, vec3(dot(light, vec3(0.3, 0.5, 0.2))), 0.42) * 0.42;
  // Windows and lanterns stand lower than the crown, so the warm light comes from below.
  light += vec3(1.0, 0.50, 0.17) * vGlow * (0.55 - 0.45 * n.y) * mix(1.2, 0.5, vPlant.z) * 0.34;
  vec3 color = albedo * light;
  float far = distance(cameraPosition, vPlace);
  vec3 distant = mix(uHazeMid, uHazeFar, smoothstep(110.0, 280.0, far));
  color = mix(color, distant, smoothstep(60.0, 300.0, far) * 0.38);
  ${OUTPUT_GLSL}
}
`;

const TUFT_VERTEX = /* glsl */ `
attribute vec4 aPlant;
attribute vec4 aTuft; // plant (0 sasa, 1 fern, 2 shrub), tint, phase, height
varying vec3 vPlace;
varying vec3 vNormalW;
varying vec2 vUv;
varying vec4 vPlant;
varying float vTint;
${WIND_GLSL}
void main() {
  mat4 toWorld = modelMatrix * instanceMatrix;
  vec3 root = toWorld[3].xyz;
  // Small plants shrink into the ground far away, so they never turn into sparkle or pop. Shrubs are part of the far slopes and stay.
  float shown = aTuft.x > 1.5 ? 1.0 : 1.0 - smoothstep(75.0, 105.0, distance(root, cameraPosition));
  if (shown <= 0.0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  vec3 place = (toWorld * vec4(position * shown, 1.0)).xyz;
  float height = clamp(position.y / 0.95, 0.0, 1.0);
  vec3 wind = valleyWind(root + vec3(0.0, 0.8, 0.0), uWindTime - 0.12);
  float gust = valleyGust(root.xz, uWindTime - 0.12);
  float loose = height * height * 0.6 + aPlant.y * height * 0.5;
  float flutter = sin(uWindTime * (7.0 + 4.0 * aPlant.w) + aPlant.w * 39.0 + aTuft.z * 23.0);
  float sway = sin(uWindTime * (2.6 + 1.1 * aTuft.z) + aTuft.z * 6.2832);
  vec2 bend = wind.xz * (0.042 + 0.014 * sway) * loose * aTuft.w;
  place.xz += bend;
  place.y += (0.012 * flutter * (0.15 + gust) * aPlant.y - dot(bend, bend) * 0.8) * step(0.01, position.y);
  vPlace = place;
  vNormalW = normalize(mat3(toWorld) * normal);
  vUv = uv;
  vPlant = aPlant;
  vTint = aTuft.y;
  gl_Position = projectionMatrix * viewMatrix * vec4(place, 1.0);
}
`;

const TUFT_FRAGMENT = /* glsl */ `
uniform sampler2D uFoliage;
varying vec3 vPlace;
varying vec3 vNormalW;
varying vec2 vUv;
varying vec4 vPlant;
varying float vTint;
${PLANT_LIGHT_GLSL}
${CUT_GLSL}
/** Deep emerald, olive moss or a blue-shadowed fern green in rgb, and light or dark in a. Neighbours in one patch are close in tint. */
vec4 mossTone(float tint) {
  float kind = fract(tint * 5.19);
  vec3 hue = kind < 0.38 ? vec3(0.78, 1.08, 0.90) : kind < 0.72 ? vec3(1.24, 1.08, 0.70) : vec3(0.70, 0.94, 1.36);
  return vec4(hue, mix(0.52, 1.02, fract(tint * 9.7)));
}

void main() {
  vec3 n = normalize(vNormalW);
  if (!gl_FrontFacing) n = normalize(vec3(n.x, n.y * 0.35, n.z));
  vec4 frond = texture2D(uFoliage, vUv);
  float edge = leafEdge(frond.a);
  float cut = 1.0;
  vec3 color;
  if (vPlant.x < 0.5) {
    color = vec3(0.070, 0.066, 0.040) * mix(0.4, 1.0, vPlant.y);
  } else if (vPlant.x < 1.5) {
    // A lance shape: widest in its first third and drawn out to a fine point.
    float side = abs(vUv.y * 2.0 - 1.0);
    float along = clamp(vUv.x, 0.0, 1.0);
    float outline = pow(max(0.0, sin(3.14159 * pow(max(along, 0.0001), 0.66))), 0.8);
    cut = leafEdge(0.5 + outline - side);
    if (cut < 0.02) discard;
    float across = side / max(outline, 0.05);
    float own = fract(vPlant.w * 7.3 + vTint * 3.1); // each cane has its own age
    float vein = 0.93 + 0.07 * sin(vUv.y * 75.0);
    color = mix(vec3(0.031, 0.045, 0.032), vec3(0.076, 0.094, 0.058), own) * vein;
    // Old leaves dry to a thin pale line along both edges and at the point.
    float dry = max(smoothstep(0.80, 0.97, across), smoothstep(0.9, 1.0, along)) * smoothstep(0.35, 0.85, own);
    color = mix(color, vec3(0.190, 0.176, 0.132), dry * 0.6);
    color *= 1.0 + 0.4 * smoothstep(0.07, 0.0, abs(vUv.y - 0.5));
    color *= mix(0.42, 1.0, smoothstep(0.15, 0.7, vPlant.z)); // the foot of a stand is dark
  } else {
    if (edge < 0.02) discard;
    cut = edge;
    color = mix(vec3(0.020, 0.036, 0.018), vec3(0.064, 0.086, 0.040), frond.r);
    if (vPlant.x > 2.5) color = mix(mix(vec3(0.012, 0.021, 0.013), vec3(0.048, 0.066, 0.031), frond.r), vec3(0.082, 0.090, 0.046), frond.g * 0.5); // leathery leaves, and paler new ones at the rim of a shrub
    color = mix(color, vec3(0.110, 0.072, 0.030), smoothstep(0.8, 1.0, vTint) * 0.5);
  }
  vec4 tone = mossTone(vTint);
  float leafy = vPlant.x > 0.5 && vPlant.x < 1.5 ? 1.0 : 0.0;
  color *= mix(tone.rgb, vec3(1.0), leafy * 0.65) * tone.a;
  color *= plantLight(n, vPlace, vPlant.z, 0.5);
  // A soft moonlit sheen lies on the arch of a bamboo leaf and slides off toward its point.
  color += uSkyLight * leafy * pow(clamp(n.y, 0.0, 1.0), 3.0) * vPlant.z * vPlant.z * 0.011;
  // On the far slopes a shrub turns blue with the cedars round it.
  float far = distance(cameraPosition, vPlace);
  color = mix(color, mix(uHazeNear, uHazeMid, smoothstep(45.0, 200.0, far)) * mix(vec3(1.0), tone.rgb, 0.4) * mix(0.8, 1.1, tone.a * 0.8), smoothstep(34.0, 300.0, far) * 0.56);
  ${OUTPUT_GLSL}
}
`;

/* ---------- placement ---------- */

/**
 * What a visitor sees from each view, by bearing and distance. Two answers for a tree at x, z on ground y:
 * tallest(x, y, z, sky, open) is the height at which it still hides no village, distant clearing, river or lantern sky. sky is how far it
 * may pass the skyline. open says if it may stand at the open end of the valley.
 * shows(x, y, z, height) is false behind a nearer hill, where a tree is wasted.
 */
function sightlines({ heightAt, riverAt, keepClear, clearings, views }) {
  const BEARINGS = 120;
  const START = 20;
  const STEP = 8;
  const STEPS = Math.ceil((RIDGE.to + 20 - START) / STEP);
  const eyes = views.filter((v) => v.length > RIDGE.from).map((v) => {
    const eye = heightAt(v.x, v.z) + 1.7;
    const lines = Array.from({ length: BEARINGS }, (_, b) => {
      const angle = (b / BEARINGS) * TAU;
      const horizon = []; // the steepest ground up to each distance
      const guards = [];
      let high = -Infinity;
      for (let k = 0; k < STEPS; k++) {
        const r = START + k * STEP;
        const x = v.x + Math.sin(angle) * r;
        const z = v.z - Math.cos(angle) * r;
        const ground = heightAt(x, z);
        const lift = keepClear?.(x, z, 2.6) ? RIDGE.guard : riverAt(x, z) > 0.5 ? 0.5 : 0;
        if (lift && (ground + lift - eye) / r > high) guards.push({ r, foot: (ground - eye) / r });
        high = Math.max(high, (ground - eye) / r);
        horizon.push(high);
      }
      return { horizon, guards };
    });
    // A clearing can be narrower than the space between two view lines, so each distant one has its own guard.
    const glades = clearings.filter((c) => !c.tallOnly).map((c) => ({ r: Math.hypot(c.x - v.x, c.z - v.z), at: Math.atan2(c.x - v.x, v.z - c.z), radius: c.radius, y: heightAt(c.x, c.z) }))
      .filter((c) => c.r > RIDGE.from).map((c) => ({ ...c, foot: (c.y - eye) / c.r }));
    return { ...v, eye, lines, glades };
  });
  /** The view lines that cross a crown at x, z. */
  const across = (v, x, z) => {
    const dx = x - v.x;
    const dz = z - v.z;
    const r = Math.hypot(dx, dz);
    const at = (Math.atan2(dx, -dz) / TAU + 1) * BEARINGS;
    const half = (3.5 / r / TAU) * BEARINGS;
    const lines = [];
    for (let b = Math.floor(at - half); b <= Math.ceil(at + half); b++) lines.push(v.lines[b % BEARINGS]);
    const off = Math.abs(Math.atan2(Math.sin(Math.atan2(dx, -dz) + v.yaw), Math.cos(Math.atan2(dx, -dz) + v.yaw)));
    const glades = v.glades.filter((c) => c.r > r && Math.abs(Math.sin((c.at - Math.atan2(dx, -dz)) / 2)) * 2 < c.radius / c.r + 3.5 / r);
    return { r, off, lines, glades, framed: off < v.halfAngle + 4 / r };
  };
  return {
    /**
     * The height at which a tree beside the trail still stands below every distant clearing that a visitor faces from a view.
     * If the caller names its own open lanes, those decide up to 75 m, and the trees that frame the picture stay.
     */
    belowClearings(x, y, z) {
      let height = Infinity;
      const lanes = clearings.some((c) => c.tallOnly);
      for (const v of eyes) {
        const { r, off, glades } = across(v, x, z);
        if (off < 0.95 && !(lanes && r < RIDGE.from)) for (const c of glades) height = Math.min(height, c.foot * r + v.eye - y);
      }
      return height;
    },
    tallest(x, y, z, sky, open = false) {
      let height = Infinity;
      for (const v of eyes) {
        const { r, lines, glades, framed } = across(v, x, z);
        for (const c of glades) height = Math.min(height, c.foot * r + v.eye - y);
        if (!framed) continue;
        const skyline = Math.min(...lines.map(({ horizon }) => horizon.at(-1)));
        if (skyline < RIDGE.open && !open) return 0;
        let slope = skyline + sky;
        for (const { guards } of lines) for (const g of guards) if (g.r > r) slope = Math.min(slope, g.foot);
        height = Math.min(height, slope * r + v.eye - y);
      }
      return height;
    },
    shows: (x, y, z, height) => !eyes.length || eyes.some((v) => {
      const { r, lines } = across(v, x, z);
      const before = Math.max(0, Math.floor((r - 6 - START) / STEP));
      return lines.some(({ horizon }) => (y + height * 0.7 - v.eye) / r > horizon[Math.min(before, horizon.length - 1)]);
    }),
  };
}

function scatter({ heightAt, riverAt, trailAt, clearings, keepClear, views, bounds, total, ridge, cherries, undergrowth, weave, seed }) {
  const random = randomSource(seed);
  const { minX, maxX, minZ, maxZ } = bounds;
  const blocked = (x, z, reach) => {
    for (const c of clearings) if ((!c.tallOnly || reach > 2) && Math.hypot(x - c.x, z - c.z) < c.radius + reach) return true;
    if (riverAt(x, z) > 0.05 || trailAt(x, z) > 0.05 || keepClear?.(x, z, reach)) return true; // the slowest question comes last
    for (let i = 0; i < 8; i++) {
      const px = x + Math.cos((i * TAU) / 8) * reach;
      const pz = z + Math.sin((i * TAU) / 8) * reach;
      if (riverAt(px, pz) > 0.05 || trailAt(px, pz) > 0.05) return true;
    }
    return false;
  };
  const slopeAt = (x, z) => {
    const e = 1.2;
    return { dx: (heightAt(x + e, z) - heightAt(x - e, z)) / (2 * e), dz: (heightAt(x, z + e) - heightAt(x, z - e)) / (2 * e) };
  };

  // Find the walkable trail and the river once. Both guide the planting.
  const trail = [];
  const banks = [];
  const step = Math.max(2, Math.sqrt(((maxX - minX) * (maxZ - minZ)) / 26000));
  for (let x = minX; x <= maxX; x += step) {
    for (let z = minZ; z <= maxZ; z += step) {
      if (trailAt(x, z) > 0.5) trail.push([x, z]);
      if (riverAt(x, z) > 0.5) banks.push([x, z]);
    }
  }
  if (!trail.length) trail.push([0, 0]);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const toTrail = (x, z) => {
    let best = Infinity;
    for (const [tx, tz] of trail) best = Math.min(best, (x - tx) ** 2 + (z - tz) ** 2);
    return Math.sqrt(best);
  };

  const inView = (x, z) => views.some((v) => {
    const dx = x - v.x;
    const dz = z - v.z;
    const ahead = -dx * Math.sin(v.yaw) - dz * Math.cos(v.yaw);
    const across = Math.abs(dx * Math.cos(v.yaw) - dz * Math.sin(v.yaw));
    return ahead > 0 && ahead < v.length && across < ahead * Math.tan(v.halfAngle) + 2.5;
  });

  // Buckets keep the spacing test fast.
  const cell = 8;
  const buckets = new Map();
  const key = (x, z) => `${Math.floor(x / cell)},${Math.floor(z / cell)}`;
  const crowded = (x, z, spacing) => {
    const cx = Math.floor(x / cell);
    const cz = Math.floor(z / cell);
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        for (const t of buckets.get(`${cx + i},${cz + j}`) ?? []) if (Math.hypot(t.x - x, t.z - z) < spacing) return true;
      }
    }
    return false;
  };

  const trees = [];
  for (let attempt = 0; attempt < total * 90 && trees.length < total; attempt++) {
    const framing = trees.length < total * 0.45;
    let x = lerp(minX, maxX, random());
    let z = lerp(minZ, maxZ, random());
    if (framing) {
      const [tx, tz] = pick(trail);
      const angle = random() * TAU;
      const reach = lerp(4, 58, Math.pow(random(), 0.8));
      x = tx + Math.cos(angle) * reach;
      z = tz + Math.sin(angle) * reach;
    }
    if (x < minX || x > maxX || z < minZ || z > maxZ) continue;
    if (inView(x, z)) continue;
    const y = heightAt(x, z);
    if (!Number.isFinite(y)) continue;
    const { dx, dz } = slopeAt(x, z);
    const slope = Math.hypot(dx, dz);
    // Deep soil on the valley sides grows cedars. Flat flood ground and bare rock faces grow few.
    const soil = lerp(0.35, 1, smooth(0.04, 0.22, slope)) * lerp(1, 0.08, smooth(0.95, 1.5, slope));
    if (random() > soil * smooth(0.18, 0.62, groveNoise(x, z))) continue;
    if (crowded(x, z, lerp(6.6, 3.9, groveNoise(x + 40, z))) || blocked(x, z, 2.6)) continue;
    // Shelter low in the valley grows the tallest trees. Exposed ridges keep them short.
    const height = clamp01(1 - (y - heightAt(x * 0.5, z)) / 90) * 5 + 18 + Math.pow(random(), 0.8) * 9;
    const tree = { x, y, z, slope, height: Math.min(32, Math.max(18, height)), trail: toTrail(x, z) };
    trees.push(tree);
    const k = key(x, z);
    if (!buckets.has(k)) buckets.set(k, []);
    buckets.get(k).push(tree);
  }

  const tufts = [];
  const shadyTrees = trees.filter((t) => t.trail < 45);
  for (let attempt = 0; attempt < undergrowth * 60 && tufts.length < undergrowth; attempt++) {
    const habitat = random();
    let anchor;
    let reach;
    let damp = 0.3;
    if (habitat < 0.38 && banks.length) {
      const [x, z] = pick(banks);
      if (toTrail(x, z) > 60) continue;
      anchor = { x, z };
      reach = [3, 9];
      damp = 1;
    } else if (habitat < 0.74 && shadyTrees.length) {
      anchor = pick(shadyTrees);
      reach = [0.9, 3.6];
      damp = 0.65;
    } else {
      const [x, z] = pick(trail);
      anchor = { x, z };
      reach = [1.6, 7];
    }
    const heading = random() * TAU;
    const distance = lerp(reach[0], reach[1], random());
    const cx = anchor.x + Math.cos(heading) * distance;
    const cz = anchor.z + Math.sin(heading) * distance;
    const fern = random() < lerp(0.2, 0.62, damp); // ferns hold the damp places, sasa holds the drier edges
    const patch = 4 + Math.floor(random() * 8);
    const tint = random(); // one patch is one stand of plants, so its members look alike
    for (let i = 0; i < patch && tufts.length < undergrowth; i++) {
      const angle = random() * TAU;
      const spread = Math.sqrt(random()) * 1.5;
      const x = cx + Math.cos(angle) * spread;
      const z = cz + Math.sin(angle) * spread;
      if (x < minX || x > maxX || z < minZ || z > maxZ || blocked(x, z, 1.0)) continue;
      const y = heightAt(x, z);
      const { dx, dz } = slopeAt(x, z);
      if (!Number.isFinite(y) || Math.hypot(dx, dz) > 1.3) continue;
      if (tufts.some((t) => Math.hypot(t.x - x, t.z - z) < 0.5)) continue;
      tufts.push({ x, y, z, dx, dz, trail: toTrail(x, z), fern: fern !== (random() < 0.12), tint: (tint + random() * 0.035) % 1, size: lerp(0.42, 1.35, Math.pow(random(), 1.3)) * (fern ? 1.1 : 1) });
    }
  }

  // The mountain sides. Their own random source keeps the forest near the trail as it is.
  const roll = randomSource(seed + 77);
  const keep = (tree) => {
    const k = key(tree.x, tree.z);
    if (!buckets.has(k)) buckets.set(k, []);
    buckets.get(k).push(tree);
    return tree;
  };
  /** How far a spot bulges out of the slope, in metres. Soil is thin on such a shoulder. */
  const bulge = (x, z, e = 11) => heightAt(x, z) - (heightAt(x + e, z) + heightAt(x - e, z) + heightAt(x, z + e) + heightAt(x, z - e)) / 4;
  const woodland = (x, z) => groveAt(x, z) * lerp(1, 0.3, smooth(0.7, 2.2, bulge(x, z)));

  const sight = sightlines({ heightAt, riverAt, keepClear, clearings, views });
  const stops = views.filter((v) => v.length > RIDGE.from);
  if (!stops.length) stops.push({ x: 0, z: 0, yaw: 0 });
  const eyes = stops.map((v) => ({ ...v, eye: heightAt(v.x, v.z) + 1.7 }));
  /** True if the tree a, seen from v, covers the middle of the crown b. */
  const covers = (v, a, b) => {
    const [ax, az, bx, bz] = [a.x - v.x, a.z - v.z, b.x - v.x, b.z - v.z];
    const r = Math.hypot(bx, bz);
    const along = (ax * bx + az * bz) / r;
    if (along < 4 || along > r - 2 || Math.abs(ax * bz - az * bx) / r > 3.4) return false;
    return (a.y + a.height * 0.92 - v.eye) / along > (b.y + b.height * 0.6 - v.eye) / r;
  };
  const cherryTrees = [];

  const inWindow = (x, z) => stops.some((v) => {
    const [dx, dz] = [x - v.x, z - v.z];
    const r = Math.hypot(dx, dz);
    const bearing = Math.atan2(dx, -dz) + v.yaw;
    const past = Math.abs(Math.atan2(Math.sin(bearing), Math.cos(bearing))) - (v.halfAngle ?? 0.5);
    return r > 1 && r < WINDOW.reach && past > WINDOW.from - 2.5 / r && past < WINDOW.to + 2.5 / r;
  });

  /** The middle of a grove is old and tall. Young trees stand at its edge. */
  const age = (x, z) => lerp(11, 34, clamp01(0.6 * woodland(x, z) + 0.62 * roll() - 0.14));
  /** Moves a tree to a grove close by, where it hides no clearing and no cherry. False if there is no room. */
  const regrove = (tree) => {
    for (let attempt = 0; attempt < 80; attempt++) {
      const x = tree.x + (roll() - 0.5) * 90;
      const z = tree.z + (roll() - 0.5) * 90;
      if (x < minX || x > maxX || z < minZ || z > maxZ || roll() > woodland(x, z) || inView(x, z) || inWindow(x, z)) continue;
      const { dx, dz } = slopeAt(x, z);
      const next = { x, z, y: heightAt(x, z), slope: Math.hypot(dx, dz), trail: toTrail(x, z), height: age(x, z), lean: 0.07 };
      if (next.slope > 1.4 || next.trail < GROVES_FROM || crowded(x, z, 3.7) || blocked(x, z, 2.6)) continue;
      if (next.height > sight.belowClearings(x, next.y, z) || cherryTrees.some((c) => eyes.some((v) => covers(v, next, c)))) continue;
      uproot(tree);
      keep(Object.assign(tree, next));
      return true;
    }
    return false;
  };
  const uproot = (tree) => { const own = buckets.get(key(tree.x, tree.z)); own.splice(own.indexOf(tree), 1); };

  // Trees in the glades and windows, and trees in front of a distant clearing, move into the groves.
  for (const tree of [...trees]) {
    if (tree.trail >= GROVES_FROM) Object.assign(tree, { height: age(tree.x, tree.z), lean: 0.07 });
    const hides = tree.height > sight.belowClearings(tree.x, tree.y, tree.z);
    if (!hides && (tree.trail < GROVES_FROM || (!inWindow(tree.x, tree.z) && roll() < woodland(tree.x, tree.z)))) continue;
    if (!regrove(tree) && hides) { uproot(tree); trees.splice(trees.indexOf(tree), 1); }
  }

  // Wild cherries come before the cedars, which then leave them their light. A drift is two to four trees at the edge of a grove.
  const built = new Map(); // keepClear can be slow, so each square of 4 m asks it once
  const builtAt = (x, z) => {
    const [i, j] = [Math.round(x / 4), Math.round(z / 4)];
    const k = `${i},${j}`;
    if (!built.has(k)) built.set(k, toTrail(i * 4, j * 4) > CHERRY.trail && Boolean(keepClear(i * 4, j * 4, 1)));
    return built.get(k);
  };
  const settled = (x, z) => { // metres to the nearest settlement, from what must stay clear far from the trail
    let best = Infinity;
    for (const c of clearings) if (!c.tallOnly && toTrail(c.x, c.z) > CHERRY.trail) best = Math.min(best, Math.hypot(x - c.x, z - c.z) - c.radius);
    if (!keepClear) return best;
    for (let r = 4; r < Math.min(best, CHERRY.village); r += 6) {
      for (let i = 0; i < 12; i++) {
        if (builtAt(x + Math.cos((i * TAU) / 12) * r, z + Math.sin((i * TAU) / 12) * r)) return r;
      }
    }
    return best;
  };
  const middles = new Map(); // the middle of the river at each step of z
  for (const [x, z] of banks) { const m = middles.get(z) ?? [0, 0]; middles.set(z, [m[0] + x, m[1] + 1]); }
  const riverMiddle = (z) => {
    let best = [Infinity, 0];
    for (const [at, [sum, n]] of middles) if (Math.abs(at - z) < best[0]) best = [Math.abs(at - z), sum / n];
    return best[1];
  };
  /** yields: how many cedars may make way for one cherry. sky: how far it may pass the skyline. */
  const plantCherry = (x, z, yields, sky) => {
    if (x < minX + 4 || x > maxX - 4 || z < minZ + 4 || z > maxZ - 4) return null;
    if (toTrail(x, z) < CHERRY.trail || crowded(x, z, 5)) return null;
    const { dx, dz } = slopeAt(x, z);
    const slope = Math.hypot(dx, dz);
    if (slope < CHERRY.slope || slope > 1.5) return null;
    const y = heightAt(x, z);
    const height = Math.min(lerp(6.5, 11.5, roll()), sight.tallest(x, y, z, sky, true));
    if (height < 5.5 || blocked(x, z, 4) || !sight.shows(x, y, z, height)) return null;
    const tree = { x, y, z, slope, height };
    const inFront = eyes.map((v) => trees.filter((t) => covers(v, t, tree))).sort((a, b) => a.length - b.length)[0];
    if (inFront.length > yields || inFront.some((t) => t.trail < CHERRY.yield)) return null;
    keep(tree);
    cherryTrees.push(tree);
    for (const t of inFront) if (!regrove(t)) { uproot(t); trees.splice(trees.indexOf(t), 1); }
    return tree;
  };
  for (let attempt = 0, drift = 0; attempt < cherries * 160 && cherryTrees.length < cherries; attempt++) {
    const v = stops[Math.floor(roll() * stops.length)];
    const angle = (roll() * 2 - 1) * ((v.halfAngle ?? 0.5) + 0.3) - v.yaw;
    const r = lerp(CHERRY.from, CHERRY.to, Math.pow(roll(), 1.15));
    const x = v.x + Math.sin(angle) * r;
    const z = v.z - Math.cos(angle) * r;
    // Drifts take turns: right flank, left flank, right beside a settlement. After many misses any place will do.
    const patient = attempt < cherries * 110;
    const left = x < riverMiddle(z);
    if (patient && left !== (drift % 3 === 1)) continue;
    if (groveAt(x, z) > 0.7) continue;
    if (cherryTrees.some((t) => Math.hypot(t.x - x, t.z - z) < 17)) continue;
    if (patient && drift % 3 === 2 && settled(x, z) > CHERRY.village) continue;
    // The left flank lies behind the shrine woods, which open a window for it. Few drifts stand on the skyline.
    const [yields, sky] = [left ? 3 : 0, left || drift % 5 === 0 ? 0.05 : 0];
    const first = plantCherry(x, z, yields, sky);
    if (!first) continue;
    const drifted = [first];
    const size = Math.min(2 + Math.floor(roll() * 3), cherries - cherryTrees.length + 1);
    for (let k = 0; k < 24 && drifted.length < size; k++) {
      const [turnTo, reach] = [roll() * TAU, lerp(5, 10, roll())];
      const next = plantCherry(x + Math.cos(turnTo) * reach, z + Math.sin(turnTo) * reach * 0.8, yields, sky);
      if (next) drifted.push(next);
    }
    drift++;
    for (const tree of drifted) tree.glow = 1 - smooth(3, CHERRY.glow, settled(tree.x, tree.z));
  }

  const ridgeTrees = [];
  for (let attempt = 0; attempt < ridge * 90 && ridgeTrees.length < ridge; attempt++) {
    // Even over the picture, not over the map. Two in three stand on the slopes inside a view, the rest up to 80 degrees to its sides.
    const v = stops[Math.floor(roll() * stops.length)];
    const angle = (roll() * 2 - 1) * (roll() < 0.67 ? (v.halfAngle ?? 0.5) + 0.12 : 1.4) - v.yaw;
    const r = lerp(RIDGE.from, RIDGE.to, Math.pow(roll(), 1.15));
    const x = v.x + Math.sin(angle) * r;
    const z = v.z - Math.cos(angle) * r;
    const [size, luck, chance, limit] = [roll(), roll(), roll(), roll()];
    if (x < minX + 4 || x > maxX - 4 || z < minZ + 4 || z > maxZ - 4) continue;
    const grove = groveAt(x, z);
    const shoulder = smooth(0.7, 2.2, bulge(x, z));
    // Elders hold the thin soil that the others leave, so a shoulder or a glade keeps one tree here and there.
    const elder = chance < lerp(0.1, 0.75, Math.max(shoulder, 1 - grove));
    if (luck > (elder ? Math.max(0.09, grove * 0.5) : grove * lerp(1, 0.2, shoulder))) continue;
    if (inWindow(x, z) || toTrail(x, z) < RIDGE.trail || crowded(x, z, elder ? 6.5 : lerp(5.4, 3.6, grove))) continue;
    const { dx, dz } = slopeAt(x, z);
    const slope = Math.hypot(dx, dz);
    if (slope < RIDGE.slope || luck > lerp(1, 0.25, smooth(1.3, 2.2, slope))) continue;
    const y = (heightAt(x, z) * 2 + heightAt(x + 5, z) + heightAt(x - 5, z) + heightAt(x, z + 5) + heightAt(x, z - 5)) / 6;
    if (!Number.isFinite(y)) continue;
    const young = !elder && size > lerp(0.3, 0.62, grove);
    const wish = elder ? lerp(13, 25, size) : young ? lerp(11, 21, (size * 7.3) % 1) : lerp(19, 34, size / 0.62);
    const height = Math.min(wish, 34, sight.tallest(x, y, z, lerp(...RIDGE.sky, limit * limit)));
    if (height < RIDGE.low || !sight.shows(x, y, z, height) || blocked(x, z, 2.6)) continue;
    const tree = { x, y, z, slope, height, lean: elder ? 0.12 : 0.08, kind: elder ? 'ridgeC' : young ? 'ridgeA' : 'ridgeB' };
    if (cherryTrees.some((c) => eyes.some((e) => covers(e, tree, c)))) continue;
    ridgeTrees.push(keep(tree));
  }
  /*
   * The weave: green that ties the houses to the mountain. It comes last and has its own random source, so everything above keeps its
   * place. First half-grown cedars on the bare slopes in the middle distance, then small cherry drifts beside the plots, then shrubs.
   */
  const dice = randomSource(seed + 311);
  /** A spot on the ground that a visitor sees from one of the stops, even over the picture. */
  const inPicture = (near, far, past) => {
    const v = stops[Math.floor(dice() * stops.length)];
    const angle = (dice() * 2 - 1) * ((v.halfAngle ?? 0.5) + past) - v.yaw;
    const r = lerp(near, far, Math.pow(dice(), 1.1));
    return [v.x + Math.sin(angle) * r, v.z - Math.cos(angle) * r];
  };
  const homes = clearings.filter((c) => !c.tallOnly && toTrail(c.x, c.z) > 18);
  /** A spot beside a building, just outside the ground that must stay free. */
  const besideHome = (near, far) => {
    const c = homes[Math.floor(dice() * homes.length)];
    const angle = dice() * TAU;
    const r = c.radius + lerp(near, far, dice() * dice());
    return [c.x + Math.cos(angle) * r, c.z + Math.sin(angle) * r];
  };
  const inside = (x, z) => x > minX + 4 && x < maxX - 4 && z > minZ + 4 && z < maxZ - 4;
  const half = []; // half-grown cedars
  for (let attempt = 0; attempt < weave.cedars * 120 && half.length < weave.cedars; attempt++) {
    const [x, z] = homes.length && dice() < 0.45 ? besideHome(3, 16) : inPicture(38, 120, 0.3);
    if (!inside(x, z) || toTrail(x, z) < 20 || crowded(x, z, 3.4) || blocked(x, z, 2.1)) continue;
    const { dx, dz } = slopeAt(x, z);
    const slope = Math.hypot(dx, dz);
    if (slope > 1.5) continue;
    const y = heightAt(x, z);
    const height = Math.min(lerp(7, 15, dice()), sight.tallest(x, y, z, 0.015));
    if (height < 6 || !sight.shows(x, y, z, height)) continue;
    const tree = { x, y, z, slope, height, trail: toTrail(x, z), lean: 0.06 };
    if (cherryTrees.some((c) => eyes.some((v) => covers(v, tree, c)))) continue;
    half.push(keep(tree));
  }
  trees.push(...half);

  for (let attempt = 0, planted = 0; attempt < weave.cherries * 200 && planted < weave.cherries; attempt++) {
    const [x, z] = homes.length && dice() < 0.7 ? besideHome(2.6, 12) : inPicture(40, 130, 0.2);
    if (!inside(x, z) || toTrail(x, z) < 24 || crowded(x, z, 3.6) || blocked(x, z, 2.1)) continue;
    const { dx, dz } = slopeAt(x, z);
    const y = heightAt(x, z);
    const height = Math.min(lerp(5, 9, dice()), sight.tallest(x, y, z, 0.02, true));
    if (height < 4.2 || Math.hypot(dx, dz) > 1.4 || !sight.shows(x, y, z, height)) continue;
    cherryTrees.push(keep({ x, y, z, slope: Math.hypot(dx, dz), height, glow: 1 - smooth(3, CHERRY.glow, settled(x, z)) }));
    planted++;
  }

  const shrubs = [];
  const thick = new Map(); // a 2 m grid, so that shrubs touch but never pile up
  for (let attempt = 0; attempt < weave.shrubs * 40 && shrubs.length < weave.shrubs; attempt++) {
    const habitat = dice();
    let [cx, cz, top] = [0, 0, 1];
    if (habitat < 0.42 && homes.length) { [cx, cz] = besideHome(0.6, 9); top = 1.9; }
    else if (habitat < 0.74) { [cx, cz] = inPicture(22, 170, 0.35); top = 3; }
    else if (habitat < 0.86 && banks.length) { [cx, cz] = pickBy(dice, banks); cx += (dice() - 0.5) * 14; cz += (dice() - 0.5) * 14; top = 0.7; }
    else { [cx, cz] = pickBy(dice, trail); cx += (dice() - 0.5) * 16; cz += (dice() - 0.5) * 16; top = 0.75; }
    const stand = 3 + Math.floor(dice() * 7);
    const tint = dice();
    for (let i = 0; i < stand && shrubs.length < weave.shrubs; i++) {
      const [angle, out] = [dice() * TAU, Math.sqrt(dice()) * (1.2 + top * 1.1)];
      const [x, z] = [cx + Math.cos(angle) * out, cz + Math.sin(angle) * out];
      if (!inside(x, z)) continue;
      const near = toTrail(x, z);
      // The biggest stands in the middle of its stand, and low mounds run out to the edge.
      const size = Math.min(near < 14 ? 0.8 : 3, top * lerp(1, 0.45, out / (1.2 + top * 1.1)) * lerp(0.55, 1.1, dice()));
      const spot = `${Math.floor(x / 2)},${Math.floor(z / 2)}`;
      if ((thick.get(spot) ?? 0) >= 2 || blocked(x, z, Math.min(1.9, 0.5 + size * 0.75))) continue;
      const { dx, dz } = slopeAt(x, z);
      const y = heightAt(x, z);
      if (!Number.isFinite(y) || Math.hypot(dx, dz) > 1.8) continue;
      // A narrow mark is a footpath or a garden wall: shrubs hug it and never stand on it. A wide one is an open lane, which stays low.
      if (clearings.some((c) => c.tallOnly && c.radius < 1 && Math.hypot(x - c.x, z - c.z) < c.radius + size * 0.55)) continue;
      const lane = clearings.some((c) => c.tallOnly && c.radius >= 1 && Math.hypot(x - c.x, z - c.z) < c.radius + size);
      const height = Math.min(size, lane ? 0.9 : 3, near > 14 ? sight.tallest(x, y, z, 0.01, true) : 3);
      if (height < 0.28) continue;
      thick.set(spot, (thick.get(spot) ?? 0) + 1);
      shrubs.push({ x, y: y - 0.06 * size, z, dx, dz, trail: near, tint: (tint + dice() * 0.03) % 1, size: height, girth: lerp(1, 1.65, dice()) * Math.min(1.5, size / height) });
    }
  }
  return { trees, tufts, ridgeTrees, cherryTrees, shrubs };
}

const pickBy = (random, list) => list[Math.floor(random() * list.length)];

/* ---------- forest ---------- */

/**
 * terrainHeightFn(x, z) gives metres. riverMaskFn and trailMaskFn(x, z) give 0 outside and 1 inside.
 * Options: bounds { minX, maxX, minZ, maxZ }, clearings [{ x, z, radius }], seed.
 * No plant grows in a clearing. If it is more than 75 m from a view, no tree stands in front of it there either.
 * tallOnly: true on a clearing marks an open lane, which only trees keep out of. With lanes, trees up to 75 m from a view
 * keep clear of the lanes only.
 * keepClear(x, z, reach) is true where nothing may grow. reach is 2.6 for a cedar and 1 for a small plant.
 * views [{ x, z, yaw, halfAngle, length }] stay free of trees, so the forest frames the lantern sky. Yaw 0 looks along -Z.
 * Past 75 m a tree may stand inside a view, if it hides no village, launch terrace or water and stays close to the skyline.
 * It makes its own bark and leaf textures, so it does not need ProceduralTextures.
 * airGlsl: GLSL that defines vec3 applyHaze(vec3 color, vec3 world, vec3 eye). It replaces the haze here, so the whole valley shares one air.
 */
export function createCedarForest({
  windField,
  terrainHeightFn = () => 0,
  riverMaskFn = () => 0,
  trailMaskFn = () => 0,
  quality = 'high',
  bounds = { minX: -190, maxX: 190, minZ: -280, maxZ: 110 },
  clearings = [],
  keepClear = null,
  views = [],
  airGlsl = null,
  seed = 2026,
}) {
  const group = new THREE.Group();
  group.name = 'CedarForest';
  const random = randomSource(seed + 5);
  const high = COUNTS.high;
  const { trees, tufts, ridgeTrees, cherryTrees, shrubs } = scatter({
    heightAt: terrainHeightFn,
    riverAt: (x, z) => Number(riverMaskFn(x, z)),
    trailAt: (x, z) => Number(trailMaskFn(x, z)),
    clearings,
    keepClear,
    views,
    bounds,
    total: high.nearA + high.nearB + high.farA + high.farB,
    ridge: high.ridgeA + high.ridgeB + high.ridgeC,
    cherries: high.cherry,
    undergrowth: UNDERGROWTH,
    weave: WEAVE,
    seed,
  });

  const foliage = { sugi: foliageTexture('sugi'), fern: foliageTexture('fern'), blossom: foliageTexture('blossom', 256), shrub: foliageTexture('shrub', 256) };
  const bark = barkTexture();
  const shared = {
    ...windField.uniforms,
    uSkyLight: { value: new THREE.Color(0.48, 0.67, 1.12) },
    uGroundLight: { value: new THREE.Color(0.095, 0.115, 0.16) },
    uDuskLight: { value: new THREE.Color(0.22, 0.17, 0.2) },
    uDuskDir: { value: new THREE.Vector3(-0.86, 0.3, -0.42).normalize() },
    uHazeNear: { value: displayColor('#1a2640') },
    uHazeMid: { value: displayColor('#273859') },
    uHazeFar: { value: displayColor('#3a4e73') },
    uAir: { value: new THREE.Vector4(0.0036, 0.0042, 16, windField.groundY) },
    uLampCount: { value: 0 },
    uLampPlace: { value: Array.from({ length: MAX_LAMPS }, () => new THREE.Vector4(0, 0, 0, 1)) },
    uLampColor: { value: Array.from({ length: MAX_LAMPS }, () => new THREE.Color(0, 0, 0)) },
  };
  const materials = [];
  const makeMaterials = (name, vertexShader, fragmentShader, uniforms, side, defines = {}) => [0, 1, 2].map((mode) => {
    const material = new THREE.ShaderMaterial({
      name: `${name}${['', '.white', '.normals'][mode]}`,
      defines: { DIAGNOSTIC: mode, ...(airGlsl && { SHARED_AIR: 1 }), ...defines },
      vertexShader,
      fragmentShader: `${airGlsl ?? ''}\n${fragmentShader}`,
      uniforms: { ...shared, ...uniforms },
      side,
      alphaToCoverage: true,
      // Write colour as usual and keep the alpha of the canvas at 1.
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.ZeroFactor,
      blendSrcAlpha: THREE.ZeroFactor,
      blendDstAlpha: THREE.OneFactor,
    });
    materials.push(material);
    return material;
  });
  const cedarMaterials = makeMaterials('Sugi', CEDAR_VERTEX, CEDAR_FRAGMENT, {
    uFoliage: { value: foliage.sugi },
    uBark: { value: bark },
  }, THREE.DoubleSide);
  const tuftMaterials = makeMaterials('Undergrowth', TUFT_VERTEX, TUFT_FRAGMENT, { uFoliage: { value: foliage.fern } }, THREE.DoubleSide);
  const thicketMaterials = makeMaterials('Thicket', TUFT_VERTEX, TUFT_FRAGMENT, { uFoliage: { value: foliage.shrub } }, THREE.DoubleSide);
  const cherryMaterials = makeMaterials('WildCherry', CEDAR_VERTEX, CHERRY_FRAGMENT, {
    uFoliage: { value: foliage.blossom },
    uBlossom: { value: new THREE.Color('#d9cadc') },
    uYoungLeaf: { value: new THREE.Color('#7a4c46') },
  }, THREE.DoubleSide, { CHERRY: 1 });

  // The trees nearest the trail get full detail. Edge trees keep low skirts and inner trees have bare trunks.
  const byTrail = [...trees].sort((a, b) => a.trail - b.trail);
  const nearTrees = byTrail.slice(0, high.nearA + high.nearB);
  const farTrees = byTrail.slice(high.nearA + high.nearB);
  const split = (list, countA) => {
    const openness = (t) => groveNoise(t.x, t.z) + 0.35 * Math.sin(t.x * 12.9 + t.z * 78.2);
    const sorted = [...list].sort((a, b) => openness(a) - openness(b));
    const shuffle = (part) => part.map((t) => [random(), t]).sort((a, b) => a[0] - b[0]).map(([, t]) => t);
    const cutAt = Math.round((sorted.length * countA) / Math.max(1, list === nearTrees ? high.nearA + high.nearB : high.farA + high.farB));
    return [shuffle(sorted.slice(0, cutAt)), shuffle(sorted.slice(cutAt))];
  };
  const [nearA, nearB] = split(nearTrees, high.nearA);
  const [farA, farB] = split(farTrees, high.farA);

  const batches = [];
  const matrix = new THREE.Matrix4();
  const turn = new THREE.Quaternion();
  const lean = new THREE.Quaternion();
  const up = V(0, 1, 0);
  /** kind is a key of COUNTS. */
  const addBatch = (kind, name, geometry, set, items, place) => {
    const mesh = new THREE.InstancedMesh(geometry, set[0], Math.max(1, items.length));
    mesh.name = name;
    items.forEach((item, i) => place(mesh, item, i));
    mesh.computeBoundingSphere();
    mesh.boundingSphere.radius += 3; // room for wind
    mesh.userData.diagnosticMaterials = { white: set[1], normals: set[2] };
    mesh.userData.capacity = items.length;
    mesh.userData.kind = kind;
    group.add(mesh);
    batches.push(mesh);
    return mesh;
  };
  const downwind = Math.atan2(-(windField.dirZ ?? 0), windField.dirX ?? 1); // turns +X of a tree to the way the wind blows
  const addTrees = (kind, name, geometry, items, set = cedarMaterials, modelled = TREE_HEIGHT) => {
    const tree = new THREE.InstancedBufferAttribute(new Float32Array(Math.max(1, items.length) * 4), 4);
    geometry.setAttribute('aTree', tree);
    return addBatch(kind, name, geometry, set, items, (mesh, t, i) => {
      const s = t.height / modelled;
      const girth = s * lerp(0.86, 1.22, random());
      const heading = random();
      turn.setFromAxisAngle(up, kind === 'ridgeC' ? downwind + (heading - 0.5) * 1.1 : heading * TAU); // the wind bent every elder one way
      lean.setFromAxisAngle(V(random() - 0.5, 0, random() - 0.5).normalize(), random() * (t.lean ?? 0.035));
      matrix.compose(V(t.x, t.y - Math.min(0.5, t.slope * 0.4), t.z), lean.multiply(turn), V(girth, s, girth));
      mesh.setMatrixAt(i, matrix);
      // Tall trees sway slowly: 0.25 Hz at 32 m and 0.5 Hz at 18 m.
      tree.setXYZW(i, random(), random(), t.height, clamp01(1 - (t.height - 18) / 14) * 0.21 + 0.26 + random() * 0.03 - 0.01);
    });
  };
  /** The river mirror shows a near tree with far detail: the same place and outline for a sixth of the triangles. */
  const reflectSimply = (mesh, key) => {
    const geometry = buildCedar(SILHOUETTES[key], false);
    geometry.setAttribute('aTree', mesh.geometry.attributes.aTree);
    const twin = new THREE.InstancedMesh(geometry, mesh.material, mesh.count);
    twin.name = `${mesh.name}Mirror`;
    twin.instanceMatrix = mesh.instanceMatrix;
    twin.boundingSphere = mesh.boundingSphere;
    twin.userData.diagnosticMaterials = mesh.userData.diagnosticMaterials;
    twin.layers.set(2); // only the mirror camera sees this layer
    mesh.layers.set(1); // and it leaves this one out
    mesh.userData.twin = twin;
    group.add(twin);
    return mesh;
  };
  reflectSimply(addTrees('nearA', 'CedarNearA', buildCedar(SILHOUETTES.A, true), nearA), 'A');
  reflectSimply(addTrees('nearB', 'CedarNearB', buildCedar(SILHOUETTES.B, true), nearB), 'B');
  addTrees('farA', 'CedarFarA', buildCedar(SILHOUETTES.A, false), farA);
  addTrees('farB', 'CedarFarB', buildCedar(SILHOUETTES.B, false), farB);

  const mixedTufts = tufts.map((t) => [random(), t]).sort((a, b) => a[0] - b[0]).map(([, t]) => t);
  const addTufts = (kind, name, tuftGeometry, items, set = tuftMaterials) => {
    const tuftData = new THREE.InstancedBufferAttribute(new Float32Array(Math.max(1, items.length) * 4), 4);
    tuftGeometry.setAttribute('aTuft', tuftData);
    const batch = addBatch(kind, name, tuftGeometry, set, items, (mesh, t, i) => {
      const ground = V(-t.dx, 1, -t.dz).normalize().lerp(up, 0.45).normalize(); // stems turn back toward the light
      lean.setFromUnitVectors(up, ground);
      turn.setFromAxisAngle(up, random() * TAU);
      const girth = t.size * (t.girth ?? 1);
      matrix.compose(V(t.x, t.y, t.z), lean.multiply(turn), V(girth, t.size * (t.girth ? 1 : lerp(0.85, 1.2, random())), girth));
      mesh.setMatrixAt(i, matrix);
      tuftData.setXYZW(i, t.girth ? 2 : t.fern ? 1 : 0, t.tint, random(), t.size);
    });
    batch.layers.set(1); // plants this low stay out of the river mirror
  };
  const besideTrail = (t) => t.trail < 7;
  addTufts('sasa', 'Sasa', buildSasa(true), mixedTufts.filter((t) => !t.fern && besideTrail(t)));
  addTufts('sasaFar', 'SasaFar', buildSasa(false), mixedTufts.filter((t) => !t.fern && !besideTrail(t)));
  addTufts('fern', 'Fern', buildFern(), mixedTufts.filter((t) => t.fern));
  addTufts('thicket', 'Thicket', buildThicket(), shrubs.map((t) => [random(), t]).sort((a, b) => a[0] - b[0]).map(([, t]) => t), thicketMaterials);

  // The river mirror leaves the mountain sides out. The random order of planting lets a lower quality thin them evenly.
  for (const kind of ['A', 'B', 'C']) {
    const own = ridgeTrees.filter((t) => t.kind === `ridge${kind}`);
    if (own.length) addTrees(`ridge${kind}`, `CedarRidge${kind}`, buildRidgeTree(RIDGE_SILHOUETTES[kind]), own).layers.set(1);
  }
  if (cherryTrees.length) {
    // Drifts were planted on each flank in turn, so the first ones also cover both.
    const geometry = buildWildCherry();
    geometry.setAttribute('aGlow', new THREE.InstancedBufferAttribute(Float32Array.from(cherryTrees, (t) => t.glow), 1));
    addTrees('cherry', 'WildCherry', geometry, cherryTrees, cherryMaterials, CHERRY_HEIGHT).layers.set(1);
  }

  let tier = quality;
  const api = {
    group,

    /** 'high' or 'medium'. */
    setQuality(next) {
      if (!COUNTS[next]) throw new Error(`Unknown quality tier: ${next}`);
      tier = next;
      for (const mesh of batches) {
        const { capacity, kind } = mesh.userData;
        mesh.count = Math.min(capacity, Math.round((capacity * COUNTS[next][kind]) / high[kind]));
        mesh.visible = mesh.count > 0;
        if (mesh.userData.twin) Object.assign(mesh.userData.twin, { count: mesh.count, visible: mesh.visible });
      }
    },

    update(dt, time) { windField.update(time); },

    /** Warm lamps that light nearby bark and leaves: [{ position, color, intensity, radius }], at most 8. */
    setLanternLights(lights) {
      if (lights.length > MAX_LAMPS) throw new Error(`CedarForest supports ${MAX_LAMPS} lantern lights`);
      shared.uLampCount.value = lights.length;
      lights.forEach(({ position, color = '#ffb85c', intensity = 2.5, radius = 14 }, i) => {
        shared.uLampPlace.value[i].set(position.x, position.y, position.z, radius);
        shared.uLampColor.value[i].set(color).multiplyScalar(intensity);
      });
    },

    /** Scene-linear colours (see displayColor). Match these to the sky and the ridges. */
    setAtmosphere({ hazeNear, hazeMid, hazeFar, skyLight, groundLight, duskLight, duskDirection, density, mistDensity, mistHeight, floorY } = {}) {
      const colors = { uHazeNear: hazeNear, uHazeMid: hazeMid, uHazeFar: hazeFar, uSkyLight: skyLight, uGroundLight: groundLight, uDuskLight: duskLight };
      for (const [name, value] of Object.entries(colors)) if (value !== undefined) shared[name].value.set(value);
      if (duskDirection) shared.uDuskDir.value.copy(duskDirection).normalize();
      const air = shared.uAir.value;
      air.set(density ?? air.x, mistDensity ?? air.y, mistHeight ?? air.z, floorY ?? air.w);
    },

    getStats() {
      const shown = batches.filter((mesh) => mesh.visible);
      const total = (kinds) => shown.reduce((sum, mesh) => sum + (kinds.includes(mesh.userData.kind) ? mesh.count : 0), 0);
      const triangles = (mesh) => (mesh.geometry.index.count / 3) * mesh.count;
      return {
        tier,
        drawCalls: shown.length,
        triangles: shown.reduce((sum, mesh) => sum + triangles(mesh), 0),
        trees: total(['nearA', 'nearB', 'farA', 'farB', 'ridgeA', 'ridgeB', 'ridgeC']),
        ridgeTrees: total(['ridgeA', 'ridgeB', 'ridgeC']),
        cherries: total(['cherry']),
        undergrowth: total(['sasa', 'sasaFar', 'fern']),
        shrubs: total(['thicket']),
        batches: Object.fromEntries(shown.map((mesh) => [mesh.name, { count: mesh.count, triangles: triangles(mesh) }])),
      };
    },

    dispose() {
      group.removeFromParent();
      for (const mesh of batches) {
        mesh.userData.twin?.geometry.dispose();
        mesh.geometry.dispose();
        mesh.dispose();
      }
      for (const material of materials) material.dispose();
      for (const texture of [bark, ...Object.values(foliage)]) texture.dispose();
    },
  };
  api.setQuality(quality);
  return api;
}
