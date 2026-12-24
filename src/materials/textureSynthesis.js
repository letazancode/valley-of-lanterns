/**
 * Pixel synthesis for the scene materials. Original work, no source images.
 * This file has no three.js or DOM use, so it runs on the page, in a worker and in Node tests.
 * Each recipe returns { size, albedo, normal, roughness, ...extra } as tileable RGBA bytes.
 * Row 0 is v = 0. Normals use the OpenGL direction (+Y up).
 */
const TAU = Math.PI * 2;
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const mix = (out, color, t) => { for (let i = 0; i < 3; i++) out[i] += (color[i] - out[i]) * t; };
const scale = (out, s) => { out[0] *= s; out[1] *= s; out[2] *= s; };

export function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Tileable fractal gradient noise, about -1..1. fx and fy are whole cycles across the tile (256 or less at every octave).
 * skew is a whole number that slants the pattern and keeps the tile seamless.
 */
function noise(size, fx, fy, octaves, seed, { gain = 0.5, skew = 0, ridged = false } = {}) {
  const out = new Float32Array(size * size);
  const next = random(seed);
  let amp = 1;
  let total = 0;
  for (let octave = 0; octave < octaves && Math.max(fx, fy) <= 256; octave++) {
    const gx = new Float32Array(fx * fy);
    const gy = new Float32Array(fx * fy);
    for (let i = 0; i < gx.length; i++) { const a = next() * TAU; gx[i] = Math.cos(a); gy[i] = Math.sin(a); }
    // Columns are the same on every row unless the pattern is skewed.
    const left = new Int32Array(size);
    const right = new Int32Array(size);
    const tx = new Float32Array(size);
    const wx = new Float32Array(size);
    const columns = (shift) => {
      for (let x = 0; x < size; x++) {
        const px = (x / size) * fx + shift;
        const xf = Math.floor(px);
        const t = px - xf;
        tx[x] = t;
        wx[x] = t * t * t * (t * (t * 6 - 15) + 10);
        left[x] = ((xf % fx) + fx) % fx;
        right[x] = left[x] + 1 === fx ? 0 : left[x] + 1;
      }
    };
    if (!skew) columns(0);
    for (let y = 0; y < size; y++) {
      const v = y / size;
      const gyPos = v * fy;
      const y0 = Math.floor(gyPos);
      const ty = gyPos - y0;
      const wy = ty * ty * ty * (ty * (ty * 6 - 15) + 10);
      const row0 = (y0 % fy) * fx;
      const row1 = ((y0 + 1) % fy) * fx;
      if (skew) columns(v * skew * fx);
      const line = y * size;
      const ty1 = ty - 1;
      for (let x = 0; x < size; x++) {
        const l = left[x];
        const r = right[x];
        const t = tx[x];
        const w = wx[x];
        const a = gx[row0 + l] * t + gy[row0 + l] * ty;
        const b = gx[row0 + r] * (t - 1) + gy[row0 + r] * ty;
        const c = gx[row1 + l] * t + gy[row1 + l] * ty1;
        const d = gx[row1 + r] * (t - 1) + gy[row1 + r] * ty1;
        const top = a + (b - a) * w;
        let n = (top + (c + (d - c) * w - top) * wy) * 1.5;
        if (ridged) n = 1 - 2 * Math.abs(n);
        out[line + x] += n * amp;
      }
    }
    total += amp;
    amp *= gain;
    fx *= 2;
    fy *= 2;
  }
  for (let i = 0; i < out.length; i++) out[i] /= total;
  return out;
}

/** Tileable cells: f1 and f2 are the two nearest distances in cell units, id is a random value for each cell. */
function cells(size, fx, fy, seed, { jitter = 0.9, skew = 0 } = {}) {
  const next = random(seed);
  const n = fx * fy;
  const jx = new Float32Array(n);
  const jy = new Float32Array(n);
  const ids = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    jx[i] = 0.5 + (next() - 0.5) * jitter;
    jy[i] = 0.5 + (next() - 0.5) * jitter;
    ids[i] = next();
  }
  const f1 = new Float32Array(size * size);
  const f2 = new Float32Array(size * size);
  const id = new Float32Array(size * size);
  const wrap = Int32Array.from({ length: fx * (Math.abs(skew) + 1) + 4 }, (_, i) => (i + fx - 2) % fx); // index is column + 2
  for (let y = 0; y < size; y++) {
    const v = y / size;
    const py = v * fy;
    const cy = Math.floor(py);
    const rows = [-1, 0, 1].map((oy) => ((cy + oy + fy) % fy) * fx);
    for (let x = 0; x < size; x++) {
      const px = (x / size) * fx + (skew < 0 ? v - 1 : v) * skew * fx; // never below 0, so the column stays inside wrap
      const cx = Math.floor(px);
      let a = 9;
      let b = 9;
      let best = 0;
      for (let oy = 0; oy < 3; oy++) {
        const row = rows[oy];
        const ry = cy + oy - 1 - py;
        for (let ox = -1; ox <= 1; ox++) {
          const i = row + wrap[cx + ox + 2];
          const dx = cx + ox + jx[i] - px;
          const dy = ry + jy[i];
          const d = dx * dx + dy * dy;
          if (d < a) { b = a; a = d; best = i; } else if (d < b) b = d;
        }
      }
      const at = y * size + x;
      f1[at] = Math.sqrt(a);
      f2[at] = Math.sqrt(b);
      id[at] = ids[best];
    }
  }
  return { f1, f2, id };
}

/** Long curved strands that wrap over the tile edges. */
function strands(size, count, seed, { minLength, maxLength, width, wander }) {
  const out = new Float32Array(size * size);
  const next = random(seed);
  for (let i = 0; i < count; i++) {
    let x = next() * size;
    let y = next() * size;
    let angle = next() * TAU;
    let bend = (next() - 0.5) * wander;
    const steps = Math.round(lerp(minLength, maxLength, next() ** 1.6) * size);
    const w = lerp(width[0], width[1], next() ** 2);
    const strength = 0.35 + 0.65 * next();
    const reach = Math.ceil(w + 1);
    for (let s = 0; s < steps; s++) {
      if (s % 24 === 0) bend = bend * 0.7 + (next() - 0.5) * wander;
      angle += bend / 24;
      x += Math.cos(angle);
      y += Math.sin(angle);
      const ix = Math.floor(x);
      const iy = Math.floor(y);
      const end = Math.min(1, Math.min(s, steps - s) / 14); // strands taper
      for (let oy = -reach; oy <= reach; oy++) {
        for (let ox = -reach; ox <= reach; ox++) {
          const d = Math.hypot(ix + ox - x, iy + oy - y);
          const cover = clamp01(w * 0.5 + 0.6 - d) * strength * end;
          if (cover <= 0) continue;
          const at = (((iy + oy) % size) + size) % size * size + (((ix + ox) % size) + size) % size;
          out[at] = Math.max(out[at], cover);
        }
      }
    }
  }
  return out;
}

function normalsFrom(height, size, strength) {
  const out = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    const up = ((y + 1) % size) * size;
    const down = ((y + size - 1) % size) * size;
    for (let x = 0; x < size; x++) {
      const row = y * size;
      const nx = (height[row + ((x + size - 1) % size)] - height[row + ((x + 1) % size)]) * 0.5 * strength;
      const ny = (height[down + x] - height[up + x]) * 0.5 * strength;
      const inv = 1 / Math.sqrt(nx * nx + ny * ny + 1);
      const at = (row + x) * 4;
      out[at] = (nx * inv * 0.5 + 0.5) * 255 + 0.5;
      out[at + 1] = (ny * inv * 0.5 + 0.5) * 255 + 0.5;
      out[at + 2] = (inv * 0.5 + 0.5) * 255 + 0.5;
      out[at + 3] = 255;
    }
  }
  return out;
}

/** Runs shade(i, u, v, color) for each pixel. It fills color (sRGB 0..255), height[i] and returns roughness 0..1. */
function compose(size, normalStrength, shade) {
  const height = new Float32Array(size * size);
  const albedo = new Uint8ClampedArray(size * size * 4);
  const roughness = new Uint8ClampedArray(size * size * 4);
  const color = [0, 0, 0];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const rough = shade(i, (x + 0.5) / size, (y + 0.5) / size, color, height) * 255;
      const at = i * 4;
      albedo[at] = color[0];
      albedo[at + 1] = color[1];
      albedo[at + 2] = color[2];
      albedo[at + 3] = 255;
      roughness[at] = roughness[at + 1] = roughness[at + 2] = rough;
      roughness[at + 3] = 255;
    }
  }
  return {
    size,
    albedo: new Uint8Array(albedo.buffer),
    normal: normalsFrom(height, size, normalStrength * (size / 1024)),
    roughness: new Uint8Array(roughness.buffer),
  };
}

/* ---------- recipes ---------- */

/**
 * Kozo mulberry paper. The extra translucency map holds four masks:
 * R: light that passes, with six glued shofu seams across the tile, for a tile wrapped once round a lantern.
 * G: long bast fibres (4 to 12 mm, with a few up to 40 mm, when one tile covers 0.28 m). B: pulp clouds. A: dark bark flecks.
 */
function washi(size, seed) {
  const cloud = noise(size, 5, 5, 5, seed + 1);
  const pulp = noise(size, 90, 90, 2, seed + 2);
  const long = strands(size, 420, seed + 3, { minLength: 0.03, maxLength: 0.15, width: [0.9, 2.3], wander: 0.55 });
  const fine = strands(size, 3000, seed + 4, { minLength: 0.014, maxLength: 0.045, width: [0.5, 1.2], wander: 0.8 });
  const bark = strands(size, 30, seed + 5, { minLength: 0.006, maxLength: 0.024, width: [0.8, 2.0], wander: 1.4 });
  const seamEdge = noise(size, 6, 40, 3, seed + 6);
  const masks = new Uint8ClampedArray(size * size * 4);
  const result = compose(size, 5, (i, u, v, color, height) => {
    const across = (u * 6) % 1 + seamEdge[i] * 0.004;
    const seam = smooth(0.0, 0.005, across) * (1 - smooth(0.034, 0.04, across));
    const fibre = Math.max(long[i], fine[i] * 0.62);
    color[0] = 236; color[1] = 226; color[2] = 206;
    mix(color, [222, 206, 176], clamp01(0.3 + cloud[i] * 0.75));
    mix(color, [250, 244, 230], fibre * 0.5);
    mix(color, [128, 92, 58], bark[i] * 0.6);
    scale(color, 1 + pulp[i] * 0.035);
    masks[i * 4] = clamp01(0.88 + cloud[i] * 0.18 - fibre * 0.26 - seam * 0.3 - bark[i] * 0.45 + pulp[i] * 0.05) * 255;
    masks[i * 4 + 1] = fibre * 255;
    masks[i * 4 + 2] = clamp01(0.5 + cloud[i] * 0.9 + pulp[i] * 0.12) * 255;
    masks[i * 4 + 3] = bark[i] * 255;
    height[i] = long[i] * 0.6 + fine[i] * 0.24 + pulp[i] * 0.16 + cloud[i] * 0.4 + bark[i] * 0.4;
    return 0.9 - fibre * 0.08 + pulp[i] * 0.05;
  });
  result.translucency = new Uint8Array(masks.buffer);
  return result;
}

/** Old hinoki and sugi boards. Grain follows v. There are four boards across the tile. */
function timber(size, seed) {
  const boards = 4;
  const next = random(seed);
  const wander = noise(size, 8, 2, 3, seed + 1);
  const fibre = noise(size, 200, 5, 1, seed + 2);
  const fibre2 = noise(size, 96, 3, 2, seed + 3);
  const checks = noise(size, 44, 2, 2, seed + 4, { ridged: true });
  const stain = noise(size, 6, 3, 4, seed + 5);
  const damp = noise(size, 9, 9, 5, seed + 6);
  const plan = Array.from({ length: boards }, () => ({
    shift: Math.floor(next() * size),
    rings: 5 + next() * 5,
    centre: 0.2 + next() * 0.6,
    tone: next(),
    lift: (next() - 0.5) * 0.8,
    knots: Array.from({ length: next() < 0.65 ? 1 : 2 }, () => ({ x: 0.22 + next() * 0.56, y: next(), r: 0.05 + next() * 0.06 })),
  }));
  return compose(size, 5.5, (i, u, v, color, height) => {
    const x = i % size;
    const y = (i - x) / size;
    const at = u * boards;
    const board = plan[Math.floor(at)];
    const l = at % 1;
    const j = ((y + board.shift) % size) * size + x; // each board reads its own part of the noise
    let phase = Math.abs(l - board.centre) * board.rings + wander[j] * 1.7;
    let knot = 0;
    let knotRing = 0;
    for (const k of board.knots) {
      let dy = Math.abs(v - k.y);
      dy = Math.min(dy, 1 - dy) * boards;
      const d = Math.hypot((l - k.x) / k.r, dy / (k.r * 1.5));
      phase += 2.4 * Math.exp(-d * d * 0.22);
      knot = Math.max(knot, 1 - smooth(0.75, 1.15, d));
      knotRing = Math.max(knotRing, (1 - smooth(0.9, 1.5, d)) * smooth(0.6, 1, d));
    }
    const ring = 0.5 + 0.5 * Math.sin(phase * TAU);
    const late = ring ** 4; // narrow, hard latewood stands proud after years of rain
    const edge = Math.min(l, 1 - l);
    const groove = 1 - smooth(0.006, 0.02, edge);
    const nearEdge = 1 - smooth(0.01, 0.16, edge + damp[i] * 0.05);
    const crack = smooth(0.86, 0.95, checks[j]) * (1 - groove);
    const f = fibre[j] * 0.6 + fibre2[j] * 0.7;

    color[0] = 134; color[1] = 122; color[2] = 107;
    mix(color, [104, 84, 64], clamp01(0.3 + stain[j] * 0.9 + board.tone * 0.3));
    mix(color, [166, 158, 145], clamp01(f * 0.6 + 0.08));
    mix(color, [74, 57, 43], late * 0.5);
    mix(color, [50, 36, 27], Math.max(knot * 0.72, knotRing * 0.6));
    mix(color, [30, 23, 18], Math.max(crack * 0.85, groove * 0.92));
    const moss = smooth(0.12, 0.5, nearEdge * 0.62 + damp[i] * 0.75 - 0.12) * (1 - groove * 0.4);
    mix(color, [72, 84, 46], moss * 0.55);
    scale(color, 1 + f * 0.16);
    height[i] = late * 0.42 + f * 0.36 - crack * 1.5 - groove * 3 + board.lift * (1 - groove) * 0.4 + knot * 0.35 + moss * 0.3;
    return clamp01(0.8 + f * 0.08 - late * 0.1 + crack * 0.1 + moss * 0.1 - knot * 0.1);
  });
}

/**
 * Hand-cut granite: mineral grains, shallow tool marks, a little moss in the low places and a damp edge round it.
 * The mason turned the stone while he worked, so two directions of tool marks meet in patches. One direction alone reads as
 * corrugated iron once the tile comes back. The shaders draw most of the moss, where the shape of the stone holds water.
 */
function granite(size, seed) {
  const grain = cells(size, 230, 230, seed + 1);
  const crystal = cells(size, 96, 96, seed + 2);
  const chisel = cells(size, 13, 34, seed + 3, { skew: 1, jitter: 0.8 });
  const across = cells(size, 19, 15, seed + 8, { skew: -1, jitter: 1 });
  const turned = noise(size, 5, 5, 3, seed + 9);
  const sway = noise(size, 7, 7, 3, seed + 10);
  const bend = 0.035 * size; // the marks curve with the hand
  const form = noise(size, 4, 4, 5, seed + 4);
  const pits = noise(size, 70, 70, 2, seed + 5);
  const patch = noise(size, 5, 5, 6, seed + 6, { gain: 0.6 });
  const velvet = noise(size, 128, 128, 2, seed + 7);
  return compose(size, 6, (i, u, v, color, height) => {
    const mineral = grain.id[i] * 0.62 + crystal.id[i] * 0.38;
    color[0] = 128; color[1] = 127; color[2] = 123;
    mix(color, [150, 146, 138], smooth(0.52, 0.75, mineral)); // feldspar
    mix(color, [108, 109, 110], 1 - smooth(0.26, 0.42, mineral)); // quartz
    mix(color, [58, 57, 59], (1 - smooth(0.07, 0.11, grain.id[i])) * 0.75); // biotite
    const row = (Math.floor(v * size + sway[i] * bend) + size) % size;
    const at = row * size + ((Math.floor(u * size + turned[i] * bend) + size) % size);
    const hand = smooth(-0.14, 0.14, turned[i] + pits[i] * 0.12);
    const stroke = lerp(smooth(0, 0.55, chisel.f2[at] - chisel.f1[at]), smooth(0, 0.6, across.f2[at] - across.f1[at]), hand);
    const facet = lerp(chisel.id[at], across.id[at], hand);
    const cut = smooth(-0.32, 0.3, sway[i] - turned[i] * 0.4); // weather has taken the marks off some places
    const low = 0.5 - form[i] * 0.9 + (1 - stroke) * 0.16;
    const cover = low * 0.8 + patch[i] * 1.1 + velvet[i] * 0.06 - 0.6;
    const moss = smooth(0.24, 0.5, cover) * 0.8;
    const wet = smooth(-0.1, 0.14, cover) * (1 - moss);
    scale(color, (0.945 + stroke * 0.045 + form[i] * 0.3) * (1 - wet * 0.34));
    const green = clamp01(0.5 + velvet[i] * 0.9 + patch[i] * 0.4);
    mix(color, [lerp(38, 86, green), lerp(46, 94, green), lerp(26, 48, green)], moss * 0.93);
    height[i] = form[i] * 1.6 + stroke * (0.4 + facet * 0.24) * lerp(0.35, 1, cut) + pits[i] * 0.34 + (mineral - 0.5) * 0.16 * (1 - moss)
      + moss * (0.7 + velvet[i] * 0.75);
    return clamp01(lerp(0.8 - (mineral - 0.5) * 0.14 - wet * 0.42, 0.97, moss));
  });
}

/** Mountain cherry: matte purple-black skin, raised cork bands round the trunk (along u) that wear a little smoother, lichen and moss. */
function cherryBark(size, seed) {
  const next = random(seed);
  const columns = 7;
  const rows = 46;
  const dashes = Array.from({ length: columns * rows }, () => ({
    on: next() < 0.5, x: 0.5 + (next() - 0.5) * 0.7, y: 0.5 + (next() - 0.5) * 0.5, w: 0.16 + next() ** 1.8 * 0.6, h: 0.2 + next() * 0.3,
  }));
  const waver = noise(size, 5, 6, 3, seed + 1);
  const ragged = noise(size, 60, 90, 2, seed + 2);
  const skin = noise(size, 5, 70, 2, seed + 3);
  const tone = noise(size, 4, 4, 5, seed + 4);
  const fissure = noise(size, 9, 3, 4, seed + 5, { ridged: true });
  const patch = noise(size, 6, 6, 6, seed + 6, { gain: 0.62 });
  const mossy = noise(size, 4, 4, 6, seed + 7, { gain: 0.6 });
  const crust = noise(size, 100, 100, 2, seed + 8);
  return compose(size, 6, (i, u, v, color, height) => {
    const px = u * columns;
    const py = v * rows + waver[i] * 1.5;
    const cx = Math.floor(px);
    const cy = Math.floor(py);
    let band = 0;
    for (let oy = -1; oy <= 1; oy++) {
      for (let ox = -1; ox <= 1; ox++) {
        const dash = dashes[(((cy + oy) % rows) + rows) % rows * columns + (((cx + ox) % columns) + columns) % columns];
        if (!dash.on) continue;
        const dx = (px - cx - ox - dash.x) / dash.w;
        const dy = (py - cy - oy - dash.y) / dash.h;
        band = Math.max(band, 1 - Math.sqrt(dx * dx + dy * dy) + ragged[i] * 0.3);
      }
    }
    const cork = smooth(0.05, 0.2, band);
    const slit = smooth(0.8, 0.96, band); // a dark mouth runs along each band
    const split = smooth(0.74, 0.96, fissure[i] + ragged[i] * 0.12);
    color[0] = 76; color[1] = 62; color[2] = 61;
    mix(color, [48, 37, 42], clamp01(0.5 + tone[i]));
    mix(color, [96, 76, 80], clamp01(skin[i] * 0.7));
    mix(color, [132, 114, 106], cork * (0.78 + ragged[i] * 0.3));
    mix(color, [48, 33, 29], slit * 0.75);
    mix(color, [22, 17, 18], split * 0.7);
    const lichen = smooth(0.2, 0.32, patch[i] + crust[i] * 0.07);
    const moss = smooth(0.28, 0.5, mossy[i] + split * 0.14 + crust[i] * 0.05);
    mix(color, [132 + crust[i] * 40, 138 + crust[i] * 40, 124 + crust[i] * 34], lichen * 0.7);
    mix(color, [56 + crust[i] * 30, 66 + crust[i] * 32, 34 + crust[i] * 14], moss * 0.85);
    height[i] = tone[i] * 1.2 + skin[i] * 0.4 + cork * 1.1 - slit * 0.9 - split * 2 + lichen * (0.3 + crust[i] * 0.3) + moss * (0.8 + crust[i] * 0.7);
    return clamp01(lerp(0.81 + skin[i] * 0.12 - cork * (1 - slit) * 0.12 + split * 0.12, 0.94, Math.max(lichen, moss)));
  });
}

/** Drops rounded stones into a height buffer. The highest stone at a pixel wins, so stones overlap like a real bed. */
function stoneBed(size, seed, classes) {
  const height = new Float32Array(size * size);
  const id = new Float32Array(size * size);
  const next = random(seed);
  for (const { count, radius, base } of classes) {
    for (let n = 0; n < count; n++) {
      const cx = next() * size;
      const cy = next() * size;
      const r = lerp(radius[0], radius[1], next() ** 1.5) * (size / 1024);
      const turn = next() * TAU;
      const cos = Math.cos(turn);
      const sin = Math.sin(turn);
      const aspect = 0.62 + next() * 0.36;
      const power = 2 + next() * 0.9; // 2 is an ellipse, more is a blunter stone
      const egg = (next() - 0.5) * 0.35;
      const lift = base + next() * 0.5;
      const tall = 0.55 + r * (1024 / size) * 0.035;
      const stone = next();
      const reach = Math.ceil(r * 1.25);
      for (let oy = -reach; oy <= reach; oy++) {
        for (let ox = -reach; ox <= reach; ox++) {
          const a = (ox * cos + oy * sin) / r;
          const b = (oy * cos - ox * sin) / (r * aspect * (1 + egg * a));
          const d = Math.abs(a) ** power + Math.abs(b) ** power;
          if (d >= 1) continue;
          const h = lift + tall * Math.sqrt(1 - d);
          const at = (((Math.floor(cy) + oy) % size) + size) % size * size + (((Math.floor(cx) + ox) % size) + size) % size;
          if (h > height[at]) { height[at] = h; id[at] = stone; }
        }
      }
    }
  }
  return { height, id };
}

/** River stones on a path: rounded stones over fine grit, dark and glossy where water sits. */
function gravel(size, seed) {
  const bed = stoneBed(size, seed + 1, [
    { count: 15000, radius: [3, 7], base: 0.1 },
    { count: 2600, radius: [8, 18], base: 0.25 },
    { count: 210, radius: [20, 40], base: 0.3 },
  ]);
  const vein = noise(size, 24, 40, 3, seed + 4, { skew: 1 });
  const speck = noise(size, 180, 180, 1, seed + 5);
  const water = noise(size, 3, 3, 5, seed + 6);
  const stones = [[116, 114, 112], [98, 99, 101], [132, 125, 115], [82, 80, 80], [146, 142, 135], [108, 98, 89], [98, 102, 98]];
  return compose(size, 5, (i, u, v, color, height) => {
    const wet = smooth(-0.22, 0.3, water[i]);
    const id = bed.id[i];
    const top = bed.height[i];
    const stone = stones[Math.floor(id * stones.length)];
    color[0] = stone[0]; color[1] = stone[1]; color[2] = stone[2];
    scale(color, (0.8 + ((id * 173.3) % 1) * 0.34) * (1 + vein[i] * 0.22 + speck[i] * 0.14));
    const gap = 1 - smooth(0.25, 1.15, top);
    mix(color, [38, 34, 30], gap * 0.85);
    scale(color, 1 - wet * 0.38);
    height[i] = top * 1.9 + vein[i] * 0.1 + speck[i] * 0.1;
    return clamp01(lerp(0.84 + speck[i] * 0.08, 0.2 + gap * 0.2 + speck[i] * 0.05, wet));
  });
}

/** Stream surface. map is a soft foam and depth tint. The extra flow map holds a tileable, swirling direction in RG. */
function water(size, seed) {
  const swell = noise(size, 5, 9, 3, seed + 1);
  const ripple = noise(size, 18, 30, 3, seed + 2, { skew: 1 });
  const chop = noise(size, 64, 90, 2, seed + 3);
  const streak = noise(size, 10, 3, 5, seed + 4, { ridged: true });
  const potential = noise(size, 4, 4, 2, seed + 5);
  const result = compose(size, 5, (i, u, v, color, height) => {
    const foam = smooth(0.62, 0.95, streak[i] + chop[i] * 0.16);
    color[0] = 26; color[1] = 46; color[2] = 54;
    mix(color, [44, 72, 76], clamp01(0.4 + swell[i]));
    mix(color, [150, 170, 172], foam * 0.3);
    height[i] = swell[i] * 3.6 + ripple[i] * 1.5 + chop[i] * 0.32;
    return clamp01(0.06 + foam * 0.4 + Math.abs(chop[i]) * 0.05);
  });
  // The curl of a potential gives a flow with no sources or sinks. The stream runs along +v.
  const flow = new Uint8ClampedArray(size * size * 4);
  const reach = size / 128;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const at = (ox, oy) => potential[((y + oy + size) % size) * size + ((x + ox + size) % size)];
      const fx = (at(0, reach) - at(0, -reach)) * 3.2;
      const fy = 0.62 - (at(reach, 0) - at(-reach, 0)) * 3.2;
      const i = (y * size + x) * 4;
      flow[i] = (fx * 0.5 + 0.5) * 255;
      flow[i + 1] = (fy * 0.5 + 0.5) * 255;
      flow[i + 2] = 0;
      flow[i + 3] = 255;
    }
  }
  result.flow = new Uint8Array(flow.buffer);
  return result;
}

/** Smoked ibushi clay tiles. Four rolls across u and four courses up v. Each course overlaps the one below it. */
function kawara(size, seed) {
  const next = random(seed);
  const tone = Array.from({ length: 16 }, next);
  const smoke = noise(size, 6, 6, 5, seed + 1);
  const clay = noise(size, 80, 80, 2, seed + 2);
  const lichen = noise(size, 7, 7, 5, seed + 3, { gain: 0.62 });
  return compose(size, 9, (i, u, v, color, height) => {
    const column = Math.floor(u * 4);
    const course = Math.floor(v * 4);
    const across = (u * 4) % 1;
    const up = (v * 4) % 1;
    const own = tone[course * 4 + column];
    const roll = Math.abs(across - 0.28) < 0.28 ? Math.sqrt(Math.max(0, 1 - ((across - 0.28) / 0.28) ** 2)) : 0;
    const pan = across > 0.56 ? -0.42 * Math.sin(((across - 0.56) / 0.44) * Math.PI) : 0;
    const lip = 1 - smooth(0, 0.07, up); // the shaded step under the course above
    const joint = 1 - smooth(0.004, 0.02, Math.min(across, 1 - across));
    color[0] = 72; color[1] = 77; color[2] = 85;
    mix(color, [94, 100, 111], clamp01(own * 0.6 + smoke[i] * 0.8));
    mix(color, [44, 47, 53], clamp01(0.3 - smoke[i]) * 0.7);
    mix(color, [26, 27, 30], Math.max(lip * 0.75, joint * 0.6, pan < 0 ? -pan * 0.7 : 0));
    const growth = smooth(0.22, 0.4, lichen[i] + lip * 0.12 - roll * 0.1);
    mix(color, [74, 84, 58], growth * 0.6);
    height[i] = roll * 5 + pan * 5 + (1 - up) * 1.6 - joint * 0.8 + clay[i] * 0.12 + growth * 0.3;
    return clamp01(0.45 + clay[i] * 0.05 - smoke[i] * 0.16 + growth * 0.4 + lip * 0.1);
  });
}

/** Cedar forest floor: moss cushions, brown needles, small twigs and a few old petals. */
function forestFloor(size, seed) {
  const cushion = cells(size, 9, 9, seed + 1);
  const tuft = cells(size, 74, 74, seed + 2);
  const velvet = noise(size, 128, 128, 2, seed + 3);
  const patch = noise(size, 4, 4, 6, seed + 4, { gain: 0.58 });
  const damp = noise(size, 5, 5, 4, seed + 5);
  const needles = strands(size, 2600, seed + 6, { minLength: 0.01, maxLength: 0.04, width: [0.8, 1.7], wander: 0.6 });
  const twigs = strands(size, 46, seed + 7, { minLength: 0.04, maxLength: 0.16, width: [2.4, 5], wander: 0.7 });
  return compose(size, 6, (i, u, v, color, height) => {
    const dome = 1 - clamp01(cushion.f1[i]);
    const moss = smooth(-0.16, 0.12, patch[i] + (dome - 0.45) * 0.35);
    const litter = needles[i] * (1 - moss * 0.75);
    color[0] = 50; color[1] = 41; color[2] = 32;
    mix(color, [30, 25, 21], clamp01(0.4 - damp[i]));
    mix(color, [112, 78, 48], litter * 0.75);
    const green = clamp01(0.42 + velvet[i] * 0.7 + (0.5 - tuft.f1[i]) * 0.6 + patch[i] * 0.4);
    mix(color, [lerp(38, 92, green), lerp(50, 108, green), lerp(26, 52, green)], moss * 0.95);
    mix(color, [70, 56, 44], twigs[i] * 0.85);
    height[i] = moss * (1.4 + dome * 2.4 + (0.6 - tuft.f1[i]) * 1.0 + velvet[i] * 0.6) + litter * 0.8 + twigs[i] * 1.8 + damp[i];
    return clamp01(0.92 - smooth(0.05, 0.4, damp[i]) * (1 - moss) * 0.4 + velvet[i] * 0.04);
  });
}

/* ---------- cut-out atlases: 2 x 2 tiles, colour with alpha ---------- */

function canvas(size, fill) {
  const data = new Uint8ClampedArray(size * size * 4);
  for (let i = 0; i < data.length; i += 4) { data[i] = fill[0]; data[i + 1] = fill[1]; data[i + 2] = fill[2]; }
  // (x0, y0, x1, y1) limits painting to one tile.
  const clip = [0, 0, size, size];
  return {
    data,
    clip,
    /** Paints shade(x, y, rgb) coverage over a square region. */
    paint(cx, cy, reach, shade) {
      const rgb = [0, 0, 0];
      const x1 = Math.min(clip[2], Math.ceil(cx + reach));
      const y1 = Math.min(clip[3], Math.ceil(cy + reach));
      for (let y = Math.max(clip[1], Math.floor(cy - reach)); y < y1; y++) {
        for (let x = Math.max(clip[0], Math.floor(cx - reach)); x < x1; x++) {
          const cover = clamp01(shade(x + 0.5 - cx, y + 0.5 - cy, rgb));
          if (cover <= 0) continue;
          const at = (y * size + x) * 4;
          const before = data[at + 3] / 255;
          for (let c = 0; c < 3; c++) data[at + c] = before > 0 ? lerp(data[at + c], rgb[c], cover) : rgb[c];
          data[at + 3] = (cover + before * (1 - cover)) * 255;
        }
      }
    },
  };
}

const SPREAD = 24; // pixels of true edge colour round each leaf: four small mips and the widest filter stay inside it

/**
 * Gives every clear pixel the colour of the painted pixel nearest to it, so a filtered edge or a small mip never shows a
 * colour that is not leaf or petal. Each pass grows the colour by one pixel, and a pixel keeps its nearest source.
 * Pixels past the spread take the mean plant colour of their own tile. The tiles never mix. Alpha does not change.
 */
function bleed(data, size) {
  const tile = size / 2;
  const source = new Int32Array(size * size).fill(-1);
  for (let ty = 0; ty < 2; ty++) {
    for (let tx = 0; tx < 2; tx++) {
      const x0 = tx * tile;
      const y0 = ty * tile;
      const sum = [0, 0, 0, 0];
      let front = [];
      for (let y = y0; y < y0 + tile; y++) {
        for (let x = x0; x < x0 + tile; x++) {
          const i = y * size + x;
          const alpha = data[i * 4 + 3];
          if (!alpha) continue;
          source[i] = i;
          front.push(i);
          for (let c = 0; c < 3; c++) sum[c] += data[i * 4 + c] * alpha;
          sum[3] += alpha;
        }
      }
      const gap = (i, from) => ((i % size) - (from % size)) ** 2 + (Math.floor(i / size) - Math.floor(from / size)) ** 2;
      for (let pass = 0; pass < SPREAD; pass++) {
        const grown = new Set();
        for (const i of front) {
          const x = i % size;
          const y = (i - x) / size;
          for (let oy = -1; oy <= 1; oy++) {
            for (let ox = -1; ox <= 1; ox++) {
              if (x + ox < x0 || x + ox >= x0 + tile || y + oy < y0 || y + oy >= y0 + tile) continue;
              const to = i + oy * size + ox;
              if (source[to] === to) continue;
              if (source[to] >= 0 && gap(to, source[to]) <= gap(to, source[i])) continue;
              source[to] = source[i];
              grown.add(to);
            }
          }
        }
        front = [...grown];
      }
      const mean = sum.map((v) => v / Math.max(1, sum[3]));
      for (let y = y0; y < y0 + tile; y++) {
        for (let x = x0; x < x0 + tile; x++) {
          const i = y * size + x;
          if (source[i] === i) continue;
          for (let c = 0; c < 3; c++) data[i * 4 + c] = source[i] < 0 ? mean[c] : data[source[i] * 4 + c];
        }
      }
    }
  }
}

/**
 * One mountain cherry flower seen at a tilt: five petals, narrow at the foot, widest past the middle and notched at the tip.
 * They part from each other in their outer half, so the flower stays a star at 10 pixels across. cast tints petals that stand in shade.
 */
function flower(art, x, y, r, turn, squash, lean, light, blush, cast = [1, 1, 1]) {
  const cos = Math.cos(lean);
  const sin = Math.sin(lean);
  art.paint(x, y, r * 1.08, (dx, dy, rgb) => {
    const a = dx * cos + dy * sin;
    const b = (dy * cos - dx * sin) / squash;
    const rad = Math.hypot(a, b) / r;
    if (rad > 1.04) return 0;
    const angle = Math.atan2(b, a) - turn;
    const petal = Math.round(angle / (TAU / 5));
    const off = angle - petal * (TAU / 5);
    const along = rad * Math.cos(off);
    const side = Math.abs(rad * Math.sin(off));
    const half = along < 0.62 ? 0.385 * Math.sin((clamp01(along / 0.62) ** 0.85 * Math.PI) / 2) : 0.385 * Math.sqrt(Math.max(0, 1 - ((along - 0.62) / 0.4) ** 2));
    const notch = 0.17 * Math.max(0, 1 - side / 0.115);
    const edge = Math.max(0.13 - rad, Math.min(half - side, 1.02 - notch - along));
    const cover = clamp01(edge * r * squash + 0.5);
    if (cover <= 0) return 0;
    // A petal is a shallow cup: its rim is a little darker, so flowers that overlap still part from each other.
    const rim = smooth(0, 0.1, edge);
    const vein = 1 - 0.03 * (0.5 + 0.5 * Math.cos(off * 46)) * smooth(0.25, 0.6, rad);
    const shade = light * lerp(0.8, 1, rim) * vein * (0.94 + 0.06 * ((((petal * 37) % 5) + 5) % 5) / 4);
    const flush = clamp01(blush * 0.55 + 0.45 * smooth(0.6, 1, rad)); // pearl in the middle, a breath of pink toward the tip
    rgb[0] = 249 * shade; rgb[1] = lerp(236, 216, flush) * shade; rgb[2] = lerp(242, 230, flush) * shade;
    mix(rgb, [206, 116, 142], (1 - smooth(0.05, 0.3, rad)) * 0.8);
    // Stamens: a ring of small yellow heads on pale threads.
    const ray = Math.abs(((((angle * 13) / TAU) % 1) + 1) % 1 - 0.5);
    if (rad > 0.12 && rad < 0.4 && ray < 0.07 / rad) mix(rgb, [250, 238, 230], 0.45);
    if (rad > 0.36 && rad < 0.46 && ray < 0.2) mix(rgb, [226, 184, 104], 0.85);
    for (let c = 0; c < 3; c++) rgb[c] *= cast[c];
    return cover;
  });
}

/** A leaf with a midrib, side veins and a fine toothed edge. (x, y) is its base. */
function leaf(art, x, y, length, width, angle, dark, pale, curl = 0) {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  art.paint(x + cos * length * 0.5, y + sin * length * 0.5, length * 0.62, (dx, dy, rgb) => {
    const px = dx + cos * length * 0.5;
    const py = dy + sin * length * 0.5;
    const along = (px * cos + py * sin) / length;
    if (along < 0 || along > 1) return 0;
    const side = (py * cos - px * sin) - curl * length * along * along;
    const tooth = 1 + 0.045 * Math.sin(along * 95);
    const half = width * 0.5 * Math.sin(Math.PI * along ** 0.72) ** 0.85 * tooth;
    const cover = clamp01(half - Math.abs(side) + 0.5);
    if (cover <= 0) return 0;
    const t = side / (half + 1e-3);
    const rib = 1 - smooth(0.6, 1.8, Math.abs(side));
    const veins = 0.5 + 0.5 * Math.cos((along * 11 - Math.abs(t) * 1.6) * TAU);
    for (let c = 0; c < 3; c++) rgb[c] = lerp(dark[c], pale[c], clamp01(0.42 + t * 0.34 + veins * 0.1));
    mix(rgb, pale, rib * 0.6);
    return cover;
  });
}

function stem(art, x0, y0, x1, y1, w0, w1, color, sag = 0) {
  const steps = Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 2);
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const w = lerp(w0, w1, t);
    art.paint(lerp(x0, x1, t), lerp(y0, y1, t) + sag * 4 * t * (1 - t), w + 1.5, (dx, dy, rgb) => {
      const d = Math.hypot(dx, dy);
      const lit = 0.8 + 0.35 * clamp01(0.5 + dy / (w + 1));
      rgb[0] = color[0] * lit; rgb[1] = color[1] * lit; rgb[2] = color[2] * lit;
      return w - d + 0.5;
    });
  }
}

/**
 * Four different pieces of one yamazakura bough. Up is +v.
 * 0 (left, low)   an open, arching twig: single flowers and hanging buds with much air between them, for the rim of the crown.
 * 1 (right, low)  a full spray: five shoots, each with its own round of flowers, and air between the rounds.
 * 2 (left, high)  a garland of thin shoots that hangs from the TOP middle, for the underside of a bough.
 * 3 (right, high) the inner bough: forked dark wood and lavender petals in shade.
 * No piece has a closed outline, because a filled oval of flowers reads as one big leaf from below. Young copper leaves are
 * short tips beside the flowers and never a mass, because much copper turns a shaded crown maroon.
 * Tiles 0, 1 and 3 grow from the BOTTOM middle, so a card can sit on the wood it belongs to.
 */
function blossom(size, seed) {
  const next = random(seed);
  const art = canvas(size, [226, 212, 224]);
  const tile = size / 2;
  const unit = tile / 512;
  const between = (a, b) => lerp(a, b, next());
  // Young leaves, dark to pale, in the reddish bronze of Mount Yoshino: #7a3f32 to #94513d, with a deeper and a brighter leaf beside it.
  const copper = [[[122, 63, 50], [148, 81, 61]], [[112, 58, 46], [138, 75, 58]], [[130, 69, 52], [158, 88, 65]]];
  const SHOOT = [86, 49, 42]; // this year's growth is a dark red-brown
  const WOOD = [64, 47, 47]; // older wood is dark plum-grey
  const STALK = [124, 78, 66];
  const begin = (i) => {
    const x = (i % 2) * tile;
    const y = Math.floor(i / 2) * tile;
    art.clip.splice(0, 4, x + 3, y + 3, x + tile - 3, y + tile - 3);
    return [x + tile / 2, y];
  };
  /** A crooked shoot. bend is the turn in radians from its foot to its tip. Returns the place and heading at t along it. */
  const shoot = (x, y, heading, length, bend, w0, w1, color) => {
    const steps = 12;
    const line = [{ x, y, a: heading }];
    for (let i = 1; i <= steps; i++) {
      const before = line[i - 1];
      const a = heading + bend * (i / steps) + (next() - 0.5) * 0.16;
      line.push({ x: before.x + (Math.cos(a) * length * unit) / steps, y: before.y + (Math.sin(a) * length * unit) / steps, a });
      const here = line[i];
      stem(art, before.x, before.y, here.x, here.y, lerp(w0, w1, (i - 1) / steps) * unit, lerp(w0, w1, i / steps) * unit, color);
      if (i % 3 === 0) stem(art, here.x, here.y, here.x, here.y, lerp(w0, w1, i / steps) * unit * 1.45, 1, color); // a bud scar
    }
    return (t) => { const f = Math.min(0.9999, t) * steps; const i = Math.floor(f); const [p, q] = [line[i], line[i + 1]]; return { x: lerp(p.x, q.x, f - i), y: lerp(p.y, q.y, f - i), a: q.a }; };
  };
  const bud = (x, y, a, length) => {
    leaf(art, x, y, length * unit, length * 0.6 * unit, a, [204, 128, 150], [238, 188, 204]);
    leaf(art, x, y, length * 0.44 * unit, length * 0.4 * unit, a, [118, 62, 54], [150, 82, 68]); // its red cup
  };
  /** A flower that is still opening, seen from its side: petals stand close, deeper pink on the outside. */
  const halfOpen = (x, y, a, length) => {
    for (const [off, l] of [[-0.62, 0.86], [0.62, 0.86], [-0.3, 1], [0.32, 0.98], [0, 1.04]]) leaf(art, x, y, length * l * unit, length * 0.56 * unit, a + off, [222, 158, 178], [246, 222, 230], off * 0.2);
    leaf(art, x, y, length * 0.36 * unit, length * 0.34 * unit, a, [118, 62, 54], [150, 82, 68]);
  };
  const young = (x, y, a, length) => {
    const [dark, pale] = copper[Math.floor(next() * copper.length)];
    const tx = x + Math.cos(a) * length * 0.16 * unit;
    const ty = y + Math.sin(a) * length * 0.16 * unit;
    stem(art, x, y, tx, ty, 1.7 * unit, 1.3 * unit, STALK);
    leaf(art, tx, ty, length * unit, length * between(0.27, 0.36) * unit, a, dark, pale, between(-0.16, 0.16));
  };
  /**
   * One corymb: two to five flowers on stalks that share a point of the twig. fan: how far they spread round heading a.
   * open and half: shares of open and of half-open flowers, the rest are buds. hang pulls the stalks down.
   */
  const corymb = (node, a, count, { reach = [36, 64], fan = 1.5, open = 0.8, half = 0.1, hang = 0, radius = [29, 37], light = [0.95, 1.02], cast } = {}) => {
    const items = Array.from({ length: count }, (_, k) => {
      const turn = a + ((k + 0.5) / count - 0.5) * fan + (next() - 0.5) * 0.4;
      const l = between(...reach) * unit;
      const room = 40 * unit; // a whole flower stays inside its tile, because a cut one shows a straight edge
      return { x: Math.min(art.clip[2] - room, Math.max(art.clip[0] + room, node.x + Math.cos(turn) * l)), y: Math.min(art.clip[3] - room, Math.max(art.clip[1] + room, node.y + Math.sin(turn) * l - hang * l)) };
    });
    for (const p of items) stem(art, node.x, node.y, p.x, p.y, 1.5 * unit, 1.2 * unit, STALK, (next() - 0.5) * 6 * unit);
    for (const { x, y } of items) {
      const dice = next();
      const heading = Math.atan2(y - node.y, x - node.x);
      if (dice < open) flower(art, x, y, between(...radius) * unit, next() * TAU, between(0.62, 1), next() * TAU, between(...light), next() * 0.8, cast);
      else if (dice < open + half) halfOpen(x, y, heading, between(27, 34));
      else bud(x, y, heading, between(19, 25));
    }
  };

  // 0: the rim twig. It rises, arches over and lets its last buds hang.
  let [x, y] = begin(0);
  {
    const twig = shoot(x, y, 2.12, 540, -1.5, 4.4, 1.4, SHOOT);
    const spurs = [[0.24, 0.8, 95, 0.5], [0.4, -0.95, 150, 0.7], [0.58, 0.85, 110, -0.7], [0.74, -1.0, 90, -0.4]].map(([t, off, l, bend]) => {
      const p = twig(t);
      return shoot(p.x, p.y, p.a + off, l, bend, 2.4, 1.2, SHOOT);
    });
    corymb(twig(0.32), twig(0.32).a - 1.5, 2, { fan: 1.3 });
    corymb(twig(0.66), twig(0.66).a + 1.5, 3, { fan: 2.2 });
    corymb(spurs[1](0.55), spurs[1](0.55).a - 1.3, 2, { fan: 1.5 });
    spurs.forEach((spur, i) => {
      const tip = spur(1);
      if (i % 2) young(spur(0.55).x, spur(0.55).y, tip.a + 0.9, between(30, 40));
      corymb(tip, tip.a, 4 - (i % 2), { fan: 3.4, open: 0.88, half: 0.06 });
    });
    const tip = twig(1);
    corymb(twig(0.9), -Math.PI / 2, 3, { reach: [44, 78], fan: 1.2, open: 0.4, half: 0.2 });
    corymb(tip, -1.1, 3, { reach: [30, 58], fan: 1.7, open: 0.4, half: 0.2 });
    young(tip.x, tip.y, tip.a + 0.3, 36);
  }

  // 1: the full spray. Shoots of different length fan out, and each one ends in its own round of flowers.
  [x, y] = begin(1);
  {
    const twig = shoot(x, y, 1.45, 330, 0.3, 4.8, 1.7, SHOOT);
    const shoots = [[0.2, 1.0, 215], [0.34, -1.0, 235], [0.56, 0.95, 190], [0.68, -0.8, 165]].map(([t, off, l]) => {
      const p = twig(t);
      return shoot(p.x, p.y, p.a + off, l, -off * 0.4, 2.8, 1.3, SHOOT);
    });
    for (const [at, side] of [[shoots[0](0.5), 1.4], [shoots[1](0.42), -1.3], [shoots[1](0.62), 1.3], [shoots[2](0.5), 1.3], [twig(0.46), 1.5], [twig(0.86), -1.5]]) {
      corymb(at, at.a + side, 2, { light: [0.84, 0.94], open: 0.94, half: 0.03, fan: 1.5 });
    }
    [...shoots, twig].forEach((at, i) => {
      const p = at(1);
      young(p.x, p.y, p.a + (i % 2 ? 0.7 : -0.7), between(34, 46));
      corymb(p, p.a, 5 + (i % 2), { fan: 4.6, open: 0.84, half: 0.1, reach: [34, 72] });
    });
  }

  // 2: the garland. Shoots of different length fall from one place and swing a little to each side.
  [x, y] = begin(2);
  y += tile;
  for (const [off, length, bend, width] of [[-1.15, 330, 0.85, 2.4], [0.95, 390, -0.75, 2.8], [-0.36, 415, 0.3, 3.2], [0.3, 250, -0.3, 2.2]]) {
    const strand = shoot(x, y, -Math.PI / 2 + off, length, bend, width, 1.1, SHOOT);
    const knots = Math.round(length / 98);
    for (let k = 1; k <= knots; k++) {
      const t = (k + (next() - 0.5) * 0.4) / (knots + 0.15);
      const p = strand(t);
      const side = k % 2 ? 1 : -1;
      young(p.x, p.y, -Math.PI / 2 + side * between(0.6, 1.1), between(34, 46));
      corymb(p, -Math.PI / 2 - side * 0.5, k === knots ? 5 : 3, { fan: k === knots ? 3.6 : 2.4, hang: 0.25, open: lerp(1, 0.62, t), half: 0.18, reach: [34, 70], radius: [28, 35] });
    }
  }

  // 3: the inner bough. The wood forks in front of petals in blue shade, and only a few flowers catch the sky.
  [x, y] = begin(3);
  {
    const SHADE = [0.9, 0.88, 0.99];
    const heart = { x, y: y + tile * 0.54 };
    for (let n = 0; n < 24; n++) {
      if (n % 3 === 2) continue; // air between the clusters
      const a = n * 2.39996;
      const r = Math.sqrt((n + 0.5) / 24) * 190 * unit;
      corymb({ x: heart.x + Math.cos(a) * r, y: heart.y + Math.sin(a) * r }, next() * TAU, 3, { fan: 5.2, open: 0.97, half: 0.03, reach: [28, 54], light: [0.8, 0.92], cast: SHADE });
    }
    const main = shoot(x, y, 1.7, 330, -0.3, 8, 3.2, WOOD);
    const forks = [[0.3, -0.95, 230, 0.5], [0.46, 0.9, 215, -0.5], [0.72, -0.7, 170, 0.4], [0.98, 0.45, 120, 0.2]].map(([t, off, l, bend]) => {
      const p = main(t);
      return shoot(p.x, p.y, p.a + off, l, bend, 4.4, 1.6, WOOD);
    });
    forks.forEach((at, i) => {
      const tip = at(1);
      young(at(0.7).x, at(0.7).y, at(0.7).a + (i % 2 ? 0.9 : -0.9), between(36, 48));
      corymb(tip, tip.a, 4, { fan: 4, light: [0.9, 0.99], cast: [0.97, 0.95, 0.99] });
    });
  }
  bleed(art.data, size);
  return { size, albedo: new Uint8Array(art.data.buffer) };
}

/**
 * One kuma-zasa leaf: a lance, widest in its first third and drawn out to a fine point, that bends to one side by droop (share of its length).
 * It is deep olive over blue pine with a faint pale rib. An old leaf (age near 1) carries a thin dry line along its edge.
 */
function blade(art, x, y, length, half, angle, droop, light, age) {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const dry = smooth(0.35, 0.8, age);
  art.paint(x, y, length * 1.15, (dx, dy, rgb) => {
    const u = (dx * cos + dy * sin) / length;
    if (u <= 0 || u >= 1) return 0;
    const slope = 2 * droop * u;
    const off = (dy * cos - dx * sin - droop * u * u * length) / Math.sqrt(1 + slope * slope);
    const wide = half * Math.max(0, Math.sin(Math.PI * u ** 0.66)) ** 0.8;
    const cover = clamp01(wide - Math.abs(off) + 0.5);
    if (cover <= 0) return 0;
    const across = Math.abs(off) / Math.max(wide, 0.5);
    const vein = 1 + 0.05 * Math.sin((off / half) * 15);
    const fold = off > 0 ? 1.08 : 0.88; // the two halves fold along the rib and take the light differently
    const shade = light * vein * fold * lerp(0.74, 1.12, Math.sin(Math.min(1, u * 1.5) * Math.PI * 0.5));
    const rib = 0.3 * (1 - smooth(0.05, 0.16, across)) * (1 - smooth(0.6, 0.95, u));
    const edge = dry * 0.62 * Math.max(smooth(0.76, 0.96, across), smooth(0.88, 0.98, u));
    rgb[0] = lerp(lerp(66 + 10 * age, 116, rib), 158, edge) * shade;
    rgb[1] = lerp(lerp(84, 126, rib), 149, edge) * shade;
    rgb[2] = lerp(lerp(64 - 8 * age, 88, rib), 116, edge) * shade;
    return cover;
  });
}

/** Undergrowth tiles: 0 fern frond, 1 sasa bamboo spray, 2 grass tuft, 3 low broad leaves. Every plant grows from the bottom middle. */
function flora(size, seed) {
  const next = random(seed);
  const art = canvas(size, [44, 58, 34]);
  const tile = size / 2;
  const unit = tile / 512;
  const at = (i) => {
    const x = (i % 2) * tile;
    const y = Math.floor(i / 2) * tile;
    art.clip.splice(0, 4, x + 3, y + 3, x + tile - 3, y + tile - 3);
    return [x + tile / 2, y + 4];
  };
  let [x, y] = at(0);
  stem(art, x, y, x, y + 490 * unit, 4.5 * unit, 1.2 * unit, [92, 84, 48]);
  for (let n = 0; n < 21; n++) {
    const t = 0.12 + (n / 21) * 0.86;
    const reach = 200 * unit * Math.sin(Math.PI * (0.12 + t * 0.88) ** 0.62) + 6 * unit;
    for (const side of [-1, 1]) {
      const angle = Math.PI / 2 - side * (1.32 - t * 0.5 + (next() - 0.5) * 0.08);
      const bx = x;
      const by = y + t * 484 * unit;
      const shade = 0.82 + next() * 0.3;
      const dark = [40 * shade, 60 * shade, 30 * shade];
      const pale = [82 * shade, 112 * shade, 52 * shade];
      const cuts = Math.max(3, Math.round(reach / (17 * unit)));
      for (let k = 0; k < cuts; k++) { // small leaflets along each side frond
        const s = k / cuts;
        const lx = bx + Math.cos(angle) * reach * s;
        const ly = by + Math.sin(angle) * reach * s;
        const l = 25 * unit * (1 - s * 0.7);
        for (const w of [-1, 1]) leaf(art, lx, ly, l, l * 0.5, angle + w * 0.95, dark, pale);
      }
    }
  }
  [x, y] = at(1);
  const culms = 8;
  for (let n = 0; n < culms; n++) {
    // Slender canes rise from one foot, lean apart and bow under their leaves. The outer canes bow most.
    const fan = ((n * 3) % culms) / (culms - 1) - 0.5; // painted out of order, so neighbours overlap both ways
    const height = (372 - 330 * fan * fan + (next() - 0.5) * 120) * unit;
    const bow = (fan * 215 + (next() - 0.5) * 36) * unit;
    const cane = (t) => [x + fan * 34 * unit + bow * t ** 1.8, y + height * (t - 0.17 * t ** 4) * 1.16];
    const depth = 0.66 + 0.42 * next(); // a cane at the back of the clump is darker
    const joints = 5;
    for (let k = 0; k < joints; k++) {
      const [ax, ay] = cane(k / joints);
      const [bx, by] = cane((k + 1) / joints);
      const tone = depth * lerp(0.55, 1, k / (joints - 1)); // dark at the foot
      stem(art, ax, ay, bx, by, lerp(3.4, 1.9, k / joints) * unit, lerp(3, 1.5, k / joints) * unit, [84 * tone, 86 * tone, 58 * tone]);
      if (k) stem(art, ax - 2.6 * unit, ay, ax + 2.6 * unit, ay, 2.2 * unit, 2.2 * unit, [108 * tone, 104 * tone, 76 * tone]); // the pale ring of a joint
    }
    const leaves = 6;
    for (let k = 0; k < leaves; k++) {
      const t = 0.4 + (0.6 * k) / (leaves - 1);
      const [lx, ly] = cane(t);
      const last = k === leaves - 1;
      const side = last ? Math.sign(bow) || 1 : k % 2 ? 1 : -1;
      const angle = Math.PI / 2 - side * (last ? 0.6 : lerp(1.35, 0.7, t)) + (next() - 0.5) * 0.5;
      const tone = depth * lerp(0.72, 1.12, t) * (0.9 + 0.2 * next());
      blade(art, lx, ly, (92 + next() * 34) * unit, (6.6 + next() * 2.8) * unit, angle, -side * (0.34 + next() * 0.34), tone, next());
    }
  }
  [x, y] = at(2);
  for (let n = 0; n < 60; n++) {
    const a = Math.PI / 2 + (next() - 0.5) * 1.25;
    const l = (200 + next() * 285) * unit;
    const shade = 0.7 + next() * 0.6;
    leaf(art, x + (next() - 0.5) * 90 * unit, y, l, (7 + next() * 5) * unit, a, [48 * shade, 60 * shade, 34 * shade], [104 * shade, 110 * shade, 62 * shade], (next() - 0.5) * 0.7);
  }
  [x, y] = at(3);
  for (let n = 0; n < 16; n++) {
    const a = Math.PI / 2 + (next() - 0.5) * 2.3;
    const l = (90 + next() * 250) * unit;
    const tx = x + Math.cos(a) * l;
    const ty = y + Math.sin(a) * l;
    const shade = 0.75 + next() * 0.45;
    stem(art, x, y, tx, ty, 2.4 * unit, 1.4 * unit, [84, 74, 48]);
    leaf(art, tx, ty, 120 * unit, 86 * unit, a + (next() - 0.5) * 0.6, [36 * shade, 56 * shade, 32 * shade], [82 * shade, 104 * shade, 58 * shade]);
  }
  bleed(art.data, size);
  return { size, albedo: new Uint8Array(art.data.buffer) };
}

/** Soft tileable masks for mist and foam. R: billow. G: finer billow. B: wisps. A: sparkle. */
function vapor(size, seed) {
  const layers = [
    noise(size, 3, 3, 6, seed + 1, { gain: 0.55 }), noise(size, 7, 7, 5, seed + 2, { gain: 0.55 }),
    noise(size, 4, 8, 5, seed + 3, { ridged: true }), noise(size, 32, 32, 3, seed + 4),
  ];
  const out = new Uint8ClampedArray(size * size * 4);
  for (let i = 0; i < size * size; i++) for (let c = 0; c < 4; c++) out[i * 4 + c] = (0.5 + layers[c][i] * (c === 2 ? 0.5 : 0.85)) * 255;
  return { size, albedo: new Uint8Array(out.buffer) };
}

export const RECIPES = { washi, granite, forestFloor, timber, cherryBark, gravel, water, blossom, flora, kawara, vapor };

/** Pixels across each tile. A surface seen at arm's length keeps 1024. */
export const SIZES = { kawara: 512, vapor: 256 };

export function synthesize(name, size = SIZES[name] ?? 1024, seed = 7) {
  return RECIPES[name](size, seed * 101);
}
