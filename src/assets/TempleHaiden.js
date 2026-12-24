import * as THREE from 'three';
import { RECIPES, random } from '../materials/textureSynthesis.js';
import { SKY } from '../shaders/Atmosphere.js';
import { WIND_GLSL, WindField } from '../world/WindField.js';

/**
 * Mountain shrine pavilion (haiden), REFERENCE-SPEC.md section 2D. The front faces local +Z. Units are metres.
 * The first half of this file is the building kit. ShrineProps.js uses the same kit, materials and tiles.
 */

const TAU = Math.PI * 2;
const UP = new THREE.Vector3(0, 1, 0);
const BOARD = 1.04; // one timber texture tile is four 26 cm boards
const GRAIN = 1.6; // metres of grain along the tile. A long member then shows no repeated knots
const STONE = 1.2; // metres of granite in one texture tile
const V = (x, y, z) => new THREE.Vector3(x, y, z);
const lerp = THREE.MathUtils.lerp;
const clamp = THREE.MathUtils.clamp;

/* ================================================================== */
/* Geometry kit                                                       */
/* ================================================================== */

/** Collects many parts into one geometry, so each material costs one draw call. Colours are linear. */
export class Mesher {
  constructor(seed = 1) {
    this.p = [];
    this.n = [];
    this.t = [];
    this.c = [];
    this.i = [];
    this.next = random(seed);
  }

  get count() { return this.p.length / 3; }

  vertex(p, n, u, v, c) {
    this.p.push(p.x, p.y, p.z);
    this.n.push(n.x, n.y, n.z);
    this.t.push(u, v);
    this.c.push(c[0], c[1], c[2]);
  }

  /** A flat convex polygon. The winding follows the normal. */
  face(points, normal, uvs, color) {
    const base = this.count;
    points.forEach((q, k) => this.vertex(q, normal, uvs[k][0], uvs[k][1], color));
    const cross = V(0, 0, 0);
    const a = V(0, 0, 0);
    for (let k = 1; k < points.length - 1; k++) {
      cross.add(a.subVectors(points[k], points[0]).cross(V(0, 0, 0).subVectors(points[k + 1], points[0])));
    }
    const flip = cross.dot(normal) < 0;
    for (let k = 1; k < points.length - 1; k++) {
      if (flip) this.i.push(base, base + k + 1, base + k);
      else this.i.push(base, base + k, base + k + 1);
    }
  }

  /** at(row, column) returns [position, normal, u, v, colour]. Each cell turns to face its normal. */
  grid(rows, columns, at) {
    const base = this.count;
    const points = [];
    const normals = [];
    for (let r = 0; r <= rows; r++) {
      for (let c = 0; c <= columns; c++) {
        const [p, n, u, v, color] = at(r, c);
        this.vertex(p, n, u, v, color);
        points.push(p);
        normals.push(n);
      }
    }
    const w = columns + 1;
    const x = V(0, 0, 0);
    const y = V(0, 0, 0);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < columns; c++) {
        const a = r * w + c;
        const b = a + 1;
        const d = a + w;
        const e = d + 1;
        x.subVectors(points[e], points[a]);
        y.subVectors(points[d], points[b]);
        const facing = x.cross(y);
        const out = facing.dot(normals[a]) + facing.dot(normals[e]);
        if (out < 0) this.i.push(base + a, base + d, base + b, base + b, base + d, base + e);
        else this.i.push(base + a, base + b, base + d, base + b, base + e, base + d);
      }
    }
  }

  tone(color, jitter) {
    const s = 1 + (this.next() - 0.5) * 2 * jitter;
    return [color[0] * s, color[1] * s, color[2] * s];
  }

  /**
   * A box with cut edges that catch the light. The grain follows the longest side.
   * Timber faces up to 42 cm wide read one board of the texture, so no false board gap crosses a beam.
   */
  box(at, size, { matrix = null, color = [1, 1, 1], chamfer = 0.005, jitter = 0.12, stone = false } = {}) {
    const tint = this.tone(color, jitter);
    const h = size.map((s) => s / 2);
    const cut = Math.min(chamfer, ...h.map((v) => v * 0.45));
    const grain = size.indexOf(Math.max(...size));
    const board = Math.floor(this.next() * 4) / 4;
    const slide = this.next();
    const normalMatrix = matrix ? new THREE.Matrix3().getNormalMatrix(matrix) : null;
    const place = (l) => {
      const p = V(l[0] + at[0], l[1] + at[1], l[2] + at[2]);
      return matrix ? p.applyMatrix4(matrix) : p;
    };
    const turn = (n) => (normalMatrix ? n.applyMatrix3(normalMatrix) : n).normalize();
    const uv = (l, axis) => {
      let across = (axis + 1) % 3;
      let along = (axis + 2) % 3;
      if (across === grain) [across, along] = [along, across];
      if (stone) return [board + l[across] / STONE, slide + l[along] / STONE];
      const w = size[across];
      const wide = w > 0.42;
      const span = wide ? w / BOARD : Math.min(w / BOARD, 0.21);
      return [board + (wide ? 0 : 0.02) + (l[across] / w + 0.5) * span, slide + l[along] / GRAIN];
    };
    const point = (axis, s) => s.map((sign, k) => sign * (k === axis ? h[k] : h[k] - cut));
    const emit = (locals, axis, normal) => this.face(locals.map(place), turn(normal), locals.map((l) => uv(l, axis)), tint);
    const signs = [-1, 1];
    for (let a = 0; a < 3; a++) {
      const b = (a + 1) % 3;
      const c = (a + 2) % 3;
      for (const sa of signs) {
        const corner = (sb, sc) => { const s = [0, 0, 0]; s[a] = sa; s[b] = sb; s[c] = sc; return point(a, s); };
        const n = [0, 0, 0];
        n[a] = sa;
        emit([corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)], a, V(...n));
        if (cut <= 0) continue;
        for (const sb of signs) {
          const edge = (axis, sc) => { const s = [0, 0, 0]; s[a] = sa; s[b] = sb; s[c] = sc; return point(axis, s); };
          const m = [0, 0, 0];
          m[a] = sa;
          m[b] = sb;
          emit([edge(a, -1), edge(a, 1), edge(b, 1), edge(b, -1)], a, V(...m));
        }
      }
    }
    if (cut <= 0) return;
    for (const x of signs) for (const y of signs) for (const z of signs) {
      emit([0, 1, 2].map((axis) => point(axis, [x, y, z])), 0, V(x, y, z));
    }
  }

  /** A straight member from one point to another. width is level, height is up. */
  beam(from, to, width, height, options = {}) {
    const z = V(0, 0, 0).subVectors(to, from);
    const length = z.length();
    z.divideScalar(length);
    const up = Math.abs(z.y) > 0.95 ? V(0, 0, 1) : UP;
    const x = V(0, 0, 0).crossVectors(up, z).normalize();
    const y = V(0, 0, 0).crossVectors(z, x);
    const matrix = new THREE.Matrix4().makeBasis(x, y, z).setPosition(V(0, 0, 0).lerpVectors(from, to, 0.5));
    if (options.matrix) matrix.premultiply(options.matrix);
    this.box([0, 0, 0], [width, height, length], { ...options, matrix });
  }

  /** A convex outline in x, y with a thickness along z. */
  prism(outline, width, { matrix = null, color = [1, 1, 1], jitter = 0.12, stone = false } = {}) {
    const tint = this.tone(color, jitter);
    const normalMatrix = matrix ? new THREE.Matrix3().getNormalMatrix(matrix) : null;
    const place = (x, y, z) => { const p = V(x, y, z); return matrix ? p.applyMatrix4(matrix) : p; };
    const turn = (n) => (normalMatrix ? n.applyMatrix3(normalMatrix) : n).normalize();
    const board = Math.floor(this.next() * 4) / 4;
    const slide = this.next();
    const xs = outline.map((q) => q[0]);
    const ys = outline.map((q) => q[1]);
    const w = Math.max(...xs) - Math.min(...xs);
    const h = Math.max(...ys) - Math.min(...ys);
    const long = w > h ? 0 : 1;
    const uv = (q, extra = 0) => (stone
      ? [board + (q[0] + extra) / STONE, slide + q[1] / STONE]
      : [board + 0.02 + clamp((q[1 - long] - (long ? Math.min(...xs) : Math.min(...ys))) / Math.max(0.218, long ? w : h), 0, 1) * 0.21 + extra * 0.1,
        slide + q[long] / GRAIN]);
    let area = 0;
    outline.forEach((q, k) => { const r = outline[(k + 1) % outline.length]; area += q[0] * r[1] - r[0] * q[1]; });
    const turnOut = Math.sign(area);
    for (const s of [-1, 1]) {
      this.face(outline.map((q) => place(q[0], q[1], (s * width) / 2)), turn(V(0, 0, s)), outline.map((q) => uv(q)), tint);
    }
    outline.forEach((q, k) => {
      const r = outline[(k + 1) % outline.length];
      this.face(
        [place(q[0], q[1], -width / 2), place(r[0], r[1], -width / 2), place(r[0], r[1], width / 2), place(q[0], q[1], width / 2)],
        turn(V((r[1] - q[1]) * turnOut, (q[0] - r[0]) * turnOut, 0)),
        [uv(q), uv(r), uv(r, width), uv(q, width)], tint);
    });
  }

  /**
   * Carries a closed outline along a path. Outline x is level and to the side, y is up from the path.
   * color can be a colour or fn(t) for the place 0..1 along the path. scale is fn(t).
   */
  sweep(path, outline, { up = UP, smooth = false, scale = () => 1, color = [1, 1, 1], jitter = 0, uv = null, caps = true } = {}) {
    const tint = typeof color === 'function' ? color : (() => { const c = this.tone(color, jitter); return () => c; })();
    const last = path.length - 1;
    const loop = path[0].distanceTo(path[last]) < 1e-6;
    const arc = [0];
    const frames = path.map((q, k) => {
      if (k) arc.push(arc[k - 1] + q.distanceTo(path[k - 1]));
      const before = k ? path[k - 1] : loop ? path[last - 1] : q;
      const after = k < last ? path[k + 1] : loop ? path[1] : q;
      const t = V(0, 0, 0).subVectors(after, before).normalize();
      const side = V(0, 0, 0).crossVectors(t, up).normalize();
      return { t, side, nrm: V(0, 0, 0).crossVectors(side, t) };
    });
    const n = outline.length;
    let area = 0;
    outline.forEach((q, k) => { const r = outline[(k + 1) % n]; area += q[0] * r[1] - r[0] * q[1]; });
    const out = Math.sign(area);
    const edge = outline.map((q, k) => {
      const r = outline[(k + 1) % n];
      const l = Math.hypot(r[0] - q[0], r[1] - q[1]) || 1;
      return { x: ((r[1] - q[1]) / l) * out, y: ((q[0] - r[0]) / l) * out, l };
    });
    const place = (k, q) => {
      const { side, nrm } = frames[k];
      const s = scale(k / last);
      return path[k].clone().addScaledVector(side, q[0] * s).addScaledVector(nrm, q[1] * s);
    };
    const turn = (k, x, y) => V(0, 0, 0).addScaledVector(frames[k].side, x).addScaledVector(frames[k].nrm, y).normalize();
    const board = Math.floor(this.next() * 4);
    const slide = this.next();
    const map = uv ?? ((round, along, e, t, l) => [((board + e) % 4) / 4 + 0.02 + t * Math.min(l / BOARD, 0.21), slide + along / GRAIN]);
    if (smooth) {
      const round = [0];
      edge.forEach((e, k) => round.push(round[k] + e.l));
      this.grid(last, n, (r, c) => {
        const k = c % n;
        const a = edge[(k + n - 1) % n];
        const b = edge[k];
        const [u, v] = map(round[c], arc[r], 0, c / n, round[n]);
        return [place(r, outline[k]), turn(r, a.x + b.x, a.y + b.y), u, v, tint(r / last)];
      });
    } else {
      edge.forEach((e, k) => this.grid(last, 1, (r, c) => {
        const [u, v] = map(c * e.l, arc[r], k, c, e.l);
        return [place(r, outline[(k + c) % n]), turn(r, e.x, e.y), u, v, tint(r / last)];
      }));
    }
    if (!caps || loop) return;
    for (const [k, s] of [[0, -1], [last, 1]]) {
      const middle = outline.reduce((m, q) => [m[0] + q[0] / n, m[1] + q[1] / n], [0, 0]);
      for (let e = 0; e < n; e++) {
        const trio = [middle, outline[e], outline[(e + 1) % n]];
        this.face(trio.map((q) => place(k, q)), frames[k].t.clone().multiplyScalar(s), trio.map((q) => [0.05 + q[0] * 0.3, slide + q[1] * 0.3]), tint(k / last));
      }
    }
  }

  /** Turns an outline of [radius, height] points round Y. It can run up or down. Corners sharper than 50 degrees stay hard. */
  lathe(outline, segments, { matrix = null, color = [1, 1, 1], jitter = 0, uv = null } = {}) {
    const tint = typeof color === 'function' ? color : (() => { const c = this.tone(color, jitter); return () => c; })();
    const normalMatrix = matrix ? new THREE.Matrix3().getNormalMatrix(matrix) : null;
    let rise = 0;
    outline.forEach((q, k) => { if (k) rise += (q[0] + outline[k - 1][0]) * (q[1] - outline[k - 1][1]); });
    const out = rise < 0 ? -1 : 1;
    const dirs = outline.slice(1).map((q, k) => {
      const dr = (q[0] - outline[k][0]) * out;
      const dy = (q[1] - outline[k][1]) * out;
      const l = Math.hypot(dr, dy) || 1;
      return [dy / l, -dr / l];
    });
    const runs = [[0]];
    for (let k = 1; k < outline.length; k++) {
      runs.at(-1).push(k);
      if (k < dirs.length && dirs[k][0] * dirs[k - 1][0] + dirs[k][1] * dirs[k - 1][1] < 0.64) runs.push([k]);
    }
    const arc = [0];
    outline.forEach((q, k) => { if (k) arc.push(arc[k - 1] + Math.hypot(q[0] - outline[k - 1][0], q[1] - outline[k - 1][1])); });
    for (const run of runs) {
      this.grid(run.length - 1, segments, (r, c) => {
        const k = run[r];
        const a = (c / segments) * TAU;
        const before = r ? dirs[k - 1] : dirs[k];
        const after = r < run.length - 1 ? dirs[k] : dirs[k - 1];
        const [radius, y] = outline[k];
        const p = V(Math.sin(a) * radius, y, Math.cos(a) * radius);
        const n = V(Math.sin(a) * (before[0] + after[0]), before[1] + after[1], Math.cos(a) * (before[0] + after[0])).normalize();
        const color = tint(p, k);
        const [u, v] = uv ? uv(c / segments, arc[k], p) : [(c / segments) * Math.max(1, Math.round((TAU * radius) / STONE)), arc[k] / STONE];
        if (matrix) { p.applyMatrix4(matrix); n.applyMatrix3(normalMatrix).normalize(); }
        return [p, n, u, v, color];
      });
    }
  }

  /**
   * A free, rounded surface. place(v, u, row, column) returns a point. The normals come from the neighbours and turn away from inside(point).
   * closed: the last column meets the first. A row that shrinks to one point closes the end.
   */
  skin(rows, columns, place, { inside, color = [1, 1, 1], uv = null, closed = true }) {
    const at = Array.from({ length: rows + 1 }, (_, r) => Array.from({ length: columns + 1 }, (_, c) => place(r / rows, c / columns, r, c)));
    const beside = (r, c) => at[clamp(r, 0, rows)][closed ? (c + columns) % columns : clamp(c, 0, columns)];
    const [across, along] = [V(0, 0, 0), V(0, 0, 0)];
    this.grid(rows, columns, (r, c) => {
      const p = at[r][c];
      const n = across.subVectors(beside(r, c + 1), beside(r, c - 1)).clone().cross(along.subVectors(beside(r + 1, c), beside(r - 1, c)));
      const out = p.clone().sub(inside(p));
      if (n.lengthSq() < 1e-16) n.copy(out);
      if (n.dot(out) < 0) n.negate();
      const [u, v] = uv ? uv(r / rows, c / columns, p) : [p.x / STONE, p.y / STONE];
      return [p, n.normalize(), u, v, typeof color === 'function' ? color(p, r, c) : color];
    });
  }

  /** Adds a three.js geometry. uv(position, u, v) can replace its mapping. */
  add(geometry, { matrix = null, color = [1, 1, 1], jitter = 0, uv = null } = {}) {
    const tint = typeof color === 'function' ? color : (() => { const c = this.tone(color, jitter); return () => c; })();
    const base = this.count;
    const { position, normal, uv: map } = geometry.attributes;
    const normalMatrix = matrix ? new THREE.Matrix3().getNormalMatrix(matrix) : null;
    const p = V(0, 0, 0);
    const n = V(0, 0, 0);
    for (let k = 0; k < position.count; k++) {
      p.fromBufferAttribute(position, k);
      n.fromBufferAttribute(normal, k);
      const [u, v] = uv ? uv(p, map.getX(k), map.getY(k)) : [map.getX(k), map.getY(k)];
      const color = tint(p);
      if (matrix) { p.applyMatrix4(matrix); n.applyMatrix3(normalMatrix).normalize(); }
      this.vertex(p, n, u, v, color);
    }
    if (geometry.index) for (const k of geometry.index.array) this.i.push(base + k);
    else for (let k = 0; k < position.count; k++) this.i.push(base + k);
    geometry.dispose();
  }

  /** Multiplies the colour of every vertex from `start` by fn(x, y, z, normalY). A cheap baked shade. */
  shade(fn, start = 0) {
    for (let k = start; k < this.count; k++) {
      const s = fn(this.p[k * 3], this.p[k * 3 + 1], this.p[k * 3 + 2], this.n[k * 3 + 1]);
      for (let j = 0; j < 3; j++) this.c[k * 3 + j] *= s;
    }
  }

  build() {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(this.t, 2));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    geometry.setIndex(this.i);
    geometry.computeBoundingSphere();
    geometry.computeBoundingBox();
    return geometry;
  }
}

export const circle = (radius, sides) => Array.from({ length: sides }, (_, k) => {
  const a = (k / sides) * TAU;
  return [Math.cos(a) * radius, Math.sin(a) * radius];
});
export const rect = (w, h, y = 0) => [[-w / 2, y - h / 2], [w / 2, y - h / 2], [w / 2, y + h / 2], [-w / 2, y + h / 2]];

/** Round timber reads one texture board back and forth, so the wrap shows no board gap. Use sides in multiples of 8. */
export const roundTimber = (board = 0, slide = 0) => (u, along) => {
  const fold = Math.abs(((u * 4) % 2) - 1);
  return [(board % 4) / 4 + 0.02 + fold * 0.21, slide + along / GRAIN];
};

/** Laid rope: strands that twist round a curve. curve(t) and radius(t) take 0..1. */
export function twistRope(mesher, curve, radius, { turns, samples, sides = 7, colors, up = UP, phase = 0 }) {
  const strands = colors.length;
  for (let s = 0; s < strands; s++) {
    const path = [];
    for (let k = 0; k <= samples; k++) {
      const t = k / samples;
      const e = 1e-3;
      const tangent = curve(Math.min(1, t + e)).sub(curve(Math.max(0, t - e))).normalize();
      const side = V(0, 0, 0).crossVectors(tangent, up).normalize();
      const nrm = V(0, 0, 0).crossVectors(side, tangent);
      const a = t * turns * TAU + (s / strands) * TAU + phase;
      const r = radius(t) * 0.52;
      path.push(curve(t).addScaledVector(side, Math.cos(a) * r).addScaledVector(nrm, Math.sin(a) * r));
    }
    mesher.sweep(path, circle(1, sides), {
      up, smooth: true, scale: (t) => radius(t) * 0.56, color: colors[s],
      uv: (round, along, e, t) => [t * 2, along * 7],
    });
  }
}

/* ---------- kawara tile roofs ---------- */

/**
 * Hon-kawara roof plane: overlapped pan tiles with round cover tiles over each joint, all real relief.
 * point(s, d) gives the surface: s is along the eave and d is the level distance in from the eave.
 * range(d) gives the two ends of s. Round eave-end tiles go to `ends` as matrices for one InstancedMesh.
 */
export function tilePanel(mesher, ends, { point, depth, range, pitch = 0.265, course = 0.3, columns = 24 }) {
  const steps = 48;
  const arc = [0];
  for (let k = 1; k <= steps; k++) {
    const s = range((k / steps) * depth);
    const mid = (s[0] + s[1]) / 2;
    arc.push(arc[k - 1] + point(mid, (k / steps) * depth).distanceTo(point(mid, ((k - 1) / steps) * depth)));
  }
  const count = Math.max(1, Math.round(arc[steps] / course));
  const cuts = Array.from({ length: count + 1 }, (_, k) => {
    const goal = (k / count) * arc[steps];
    let j = 1;
    while (j < steps && arc[j] < goal) j++;
    return ((j - 1 + (goal - arc[j - 1]) / (arc[j] - arc[j - 1])) / steps) * depth;
  });
  const frame = (s, d) => {
    const e = 1e-3;
    const side = point(s + e, d).sub(point(s - e, d)).normalize();
    const rise = point(s, d + e).sub(point(s, d - e)).normalize();
    const n = V(0, 0, 0).crossVectors(side, rise).normalize();
    if (n.y < 0) { n.negate(); side.negate(); }
    return { side, n, down: rise.negate() };
  };
  const white = [1, 1, 1];
  const lip = 0.028;
  for (let q = 0; q < count; q++) {
    const at = (c, d) => { const [a, b] = range(d); return lerp(a, b, c / columns); };
    mesher.grid(1, columns, (r, c) => {
      const d = cuts[q + r];
      const s = at(c, d);
      const { n } = frame(s, d);
      return [point(s, d).addScaledVector(n, r ? 0.003 : lip), n, s / (4 * pitch), (q + r * 0.98 + 0.01) / 4, white];
    });
    mesher.grid(1, columns, (r, c) => {
      const s = at(c, cuts[q]);
      const { n, down } = frame(s, cuts[q]);
      const low = q ? -0.004 : -0.05;
      return [point(s, cuts[q]).addScaledVector(n, r ? lip : low), down, s / (4 * pitch), (q + 0.04 + r * 0.06) / 4, white];
    });
  }

  const inside = (s, d) => { const [a, b] = range(d); return s > a + 0.015 && s < b - 0.015; };
  let low = Infinity;
  let high = -Infinity;
  for (let k = 0; k <= 12; k++) { const [a, b] = range((k / 12) * depth); low = Math.min(low, a); high = Math.max(high, b); }
  for (let k = Math.ceil(low / pitch); k <= Math.floor(high / pitch); k++) {
    const s = k * pitch;
    for (let q = 0; q < count; q++) {
      let d0 = cuts[q];
      let d1 = cuts[q + 1];
      const in0 = inside(s, d0);
      const in1 = inside(s, d1);
      if (!in0 && !in1) continue;
      if (in0 !== in1) {
        let a = d0;
        let b = d1;
        for (let j = 0; j < 12; j++) { const m = (a + b) / 2; if (inside(s, m) === in0) a = m; else b = m; }
        if (in0) d1 = a; else d0 = b;
      }
      const tint = mesher.tone([0.98, 0.98, 1], 0.16);
      const arch = q ? 5 : 9; // the first tile stands against the sky beside its round end
      const big = pitch * 0.285;
      const small = pitch * 0.245;
      const ring = (d, radius, j) => {
        const { side, n } = frame(s, d);
        const a = (j / arch) * Math.PI;
        const out = V(0, 0, 0).addScaledVector(side, Math.cos(a)).addScaledVector(n, Math.sin(a));
        return [point(s, d).addScaledVector(out, radius).addScaledVector(n, 0.012), out];
      };
      const u = (j) => (((k % 4) + 4) % 4 + 0.3 + (0.4 * j) / arch) / 4;
      mesher.grid(1, arch, (r, j) => {
        const [p, n] = ring(r ? d1 : d0, r ? small : big, j);
        return [p, n, u(j), (q + 0.02 + r * 0.96) / 4, tint];
      });
      const { down } = frame(s, d0);
      mesher.grid(1, arch, (r, j) => [ring(d0, r ? big : small, j)[0], down, u(j), (q + 0.05 + r * 0.03) / 4, tint]);
      if (q === 0 && in0) {
        const { n } = frame(s, 0);
        const x = V(0, 0, 0).crossVectors(n, down).normalize();
        const y = V(0, 0, 0).crossVectors(down, x);
        ends.push(new THREE.Matrix4().makeBasis(x, y, down).scale(V(big * 1.12, big * 1.12, big * 1.12))
          .setPosition(point(s, 0).addScaledVector(n, 0.016).addScaledVector(down, 0.012)));
      }
    }
  }
}

/** Ridge outline: thin noshi tiles in stepped courses with a round cap. */
export function ridgeOutline(width, height, layers, cap) {
  const right = [[width / 2, -0.1]];
  for (let k = 0; k < layers; k++) {
    const y0 = (k / layers) * height;
    const y1 = ((k + 1) / layers) * height;
    const w = lerp(width, width * 0.74, k / Math.max(1, layers - 1)) / 2;
    right.push([w, y0], [w, y1 - 0.02], [w - 0.022, y1 - 0.02], [w - 0.022, y1]);
  }
  for (let k = 0; k <= 3; k++) {
    const a = (k / 6) * Math.PI;
    right.push([Math.cos(a) * cap, height + Math.sin(a) * cap]);
  }
  const left = right.slice(0, -1).reverse().map(([x, y]) => [-x, y]);
  return [...right, ...left];
}
/** Keeps ridges and trims inside one tile of the texture, so no tile lap crosses them. */
export const kawaraWrap = (round, along) => [0.06 + Math.abs(((round / 0.14) % 2) - 1) * 0.13, 0.03 + Math.abs(((along / 0.16) % 2) - 1) * 0.13];

/**
 * Round eave-end tile (nokimarugawara), radius 1, front toward +Z: a bevelled rim, a sunk field with one raised ring, and three comma bosses
 * (mitsudomoe). With 16 sides the rim stays within 1.4 pixels of a circle on a tile 140 pixels wide.
 */
export function eaveEndGeometry() {
  const m = new Mesher(3);
  const tip = new THREE.Matrix4().makeRotationX(Math.PI / 2);
  const uv = (u, along, p) => [0.12 + p.x * 0.03, 0.12 + p.z * 0.03];
  m.lathe([[1, -0.5], [1, 0.075], [0.94, 0.14], [0.81, 0.14], [0.755, 0.035], [0.67, 0.075], [0.61, 0.035], [0, 0.03]], 16, { matrix: tip, uv });
  for (let k = 0; k < 3; k++) {
    // One comma: a round head near the middle, and a tail that runs out along the ring to a point.
    m.skin(6, 2, (v, u) => {
      const t = v ** 1.35;
      const a = (k / 3) * TAU + t * 2.2;
      const wide = 0.15 * Math.sqrt(1 - Math.max(0, 1 - t / 0.2) ** 2) * (1 - t) ** 0.55;
      const r = lerp(0.27, 0.53, t ** 0.8) + (u * 2 - 1) * wide;
      return V(Math.cos(a) * r, Math.sin(a) * r, 0.026 + (1 - Math.abs(u * 2 - 1)) * lerp(0.085, 0.03, t));
    }, { inside: (p) => V(p.x, p.y, -1), uv: (v, u, p) => uv(0, 0, V(p.x, 0, p.y)), closed: false });
  }
  return m.build();
}

/** Ogre-faced ridge-end tile, one unit high, front toward +Z, feet at y = 0. */
export function onigawaraGeometry() {
  const m = new Mesher(5);
  const half = [[0, 0], [0.3, -0.02], [0.47, 0.02], [0.5, 0.12], [0.42, 0.19], [0.36, 0.17], [0.4, 0.3], [0.52, 0.38], [0.5, 0.5], [0.4, 0.52],
    [0.34, 0.46], [0.33, 0.62], [0.42, 0.78], [0.4, 0.98], [0.29, 0.83], [0.17, 0.75], [0.1, 0.84], [0, 0.88]];
  const outline = [...half, ...half.slice(1, -1).reverse().map(([x, y]) => [-x, y])].map(([x, y]) => new THREE.Vector2(x, y));
  const uv = (p) => [0.12 + p.x * 0.1, 0.12 + p.y * 0.1];
  m.add(new THREE.ExtrudeGeometry(new THREE.Shape(outline), { depth: 0.12, bevelEnabled: true, bevelThickness: 0.03, bevelSize: 0.025, bevelSegments: 1, steps: 1 }), { uv });
  const at = (x, y, z, sx, sy, sz, turn = 0) => new THREE.Matrix4().compose(V(x, y, z), new THREE.Quaternion().setFromAxisAngle(V(0, 0, 1), turn), V(sx, sy, sz));
  const lump = (matrix) => m.add(new THREE.SphereGeometry(1, 8, 5), { matrix, uv });
  lump(at(0, 0.4, 0.13, 0.27, 0.3, 0.1)); // face
  lump(at(0, 0.38, 0.23, 0.07, 0.08, 0.07)); // nose
  for (const s of [-1, 1]) {
    lump(at(s * 0.12, 0.48, 0.21, 0.055, 0.05, 0.05)); // eyes
    lump(at(s * 0.13, 0.57, 0.2, 0.12, 0.035, 0.06, s * 0.35)); // brows
    lump(at(s * 0.17, 0.34, 0.19, 0.08, 0.08, 0.06)); // cheeks
    lump(at(s * 0.08, 0.2, 0.22, 0.018, 0.05, 0.02)); // fangs
    lump(at(s * 0.42, 0.1, 0.14, 0.07, 0.07, 0.05)); // foot scrolls
    lump(at(s * 0.45, 0.43, 0.14, 0.06, 0.06, 0.05));
  }
  lump(at(0, 0.24, 0.2, 0.15, 0.03, 0.05)); // mouth
  return m.build();
}

/* ================================================================== */
/* Shared materials                                                   */
/* ================================================================== */

function tileNoise(size, cells, seed) {
  const next = random(seed);
  const grid = Float32Array.from({ length: cells * cells }, () => next());
  const out = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    const gy = (y / size) * cells;
    const y0 = Math.floor(gy);
    const ty = (gy - y0) ** 2 * (3 - 2 * (gy - y0));
    for (let x = 0; x < size; x++) {
      const gx = (x / size) * cells;
      const x0 = Math.floor(gx);
      const tx = (gx - x0) ** 2 * (3 - 2 * (gx - x0));
      const x1 = (x0 + 1) % cells;
      const r0 = y0 * cells;
      const r1 = ((y0 + 1) % cells) * cells;
      out[y * size + x] = lerp(lerp(grid[r0 + x0], grid[r0 + x1], tx), lerp(grid[r1 + x0], grid[r1 + x1], tx), ty);
    }
  }
  return out;
}

/** Makes a tileable, mipmapped set. shade(i, u, v) returns [r, g, b, height, roughness] with colours 0..255. */
export function paintTextures(name, size, strength, shade, { repeat = true, anisotropy = 8, rows = size } = {}) {
  const map = new Uint8ClampedArray(size * rows * 4).fill(255);
  const rough = new Uint8ClampedArray(size * rows * 4).fill(255);
  const normal = new Uint8ClampedArray(size * rows * 4).fill(255);
  const height = new Float32Array(size * rows);
  for (let y = 0, i = 0; y < rows; y++) {
    for (let x = 0; x < size; x++, i++) {
      const pixel = shade(i, (x + 0.5) / size, (y + 0.5) / rows);
      const at = i * 4;
      map[at] = pixel[0];
      map[at + 1] = pixel[1];
      map[at + 2] = pixel[2];
      height[i] = pixel[3];
      rough[at + 1] = pixel[4] * 255;
    }
  }
  for (let y = 0; y < rows; y++) {
    const row = y * size;
    const up = ((y + 1) % rows) * size;
    const down = ((y + rows - 1) % rows) * size;
    for (let x = 0; x < size; x++) {
      const nx = (height[row + ((x + size - 1) % size)] - height[row + ((x + 1) % size)]) * strength;
      const ny = (height[down + x] - height[up + x]) * strength;
      const l = 127.5 / Math.sqrt(nx * nx + ny * ny + 1);
      const at = (row + x) * 4;
      normal[at] = nx * l + 127.5;
      normal[at + 1] = ny * l + 127.5;
      normal[at + 2] = l + 127.5;
    }
  }
  const texture = (key, data, colorSpace) => {
    const t = new THREE.DataTexture(new Uint8Array(data.buffer), size, rows, THREE.RGBAFormat, THREE.UnsignedByteType);
    t.name = `${name}.${key}`;
    t.colorSpace = colorSpace;
    t.wrapS = t.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
    t.magFilter = THREE.LinearFilter;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.generateMipmaps = true;
    t.anisotropy = anisotropy;
    t.needsUpdate = true;
    return t;
  };
  return {
    map: texture('map', map, THREE.SRGBColorSpace),
    normalMap: texture('normal', normal, THREE.NoColorSpace),
    roughnessMap: texture('roughness', rough, THREE.NoColorSpace),
  };
}

/** Carbon-smoked ibushi-kawara, #3a3e44 to #565c66. Four tiles by four courses, so 1.06 x 1.2 m on the haiden. */
function kawaraTextures(anisotropy) {
  const size = 512;
  const cloud = tileNoise(size, 7, 11);
  const mottle = tileNoise(size, 34, 12);
  const grit = tileNoise(size, 170, 13);
  const next = random(14);
  const tones = Array.from({ length: 16 }, () => next());
  return paintTextures('kawara', size, 1, (i, u, v) => {
    const fu = (u * 4) % 1;
    const fv = (v * 4) % 1;
    const tone = tones[Math.floor(v * 4) * 4 + Math.floor(u * 4)];
    const silver = clamp(0.1 + tone * 0.45 + (cloud[i] - 0.4) * 0.75 + (mottle[i] - 0.5) * 0.4, 0, 1);
    const soot = Math.max(0, fv - 0.72) * 1.1; // the part under the next tile stays dark
    const lip = Math.max(0, 1 - fv / 0.05) * 0.12; // the open edge wears pale
    const s = 1 - soot + lip + (grit[i] - 0.5) * 0.1;
    const height = (fu - 0.5) ** 2 * 34 + mottle[i] * 0.7 + grit[i] * 0.45;
    return [lerp(58, 86, silver) * s, lerp(62, 92, silver) * s, lerp(68, 102, silver) * s, height, 0.78 + (1 - silver) * 0.2 + (grit[i] - 0.5) * 0.16];
  }, { anisotropy });
}

/** Fine strands along v. Near white, so vertex colour gives straw, hemp, dyed cord or bamboo. */
function fibreTextures(anisotropy) {
  const size = 256;
  const next = random(21);
  const strand = Float32Array.from({ length: size }, () => next());
  const patch = tileNoise(size, 9, 22);
  return paintTextures('fibre', size, 1.1, (i, u, v) => {
    const x = Math.floor(u * size);
    const at = (Math.floor(x / 5) * 5 + Math.floor((v + strand[Math.floor(x / 5)]) * 3) * 37) % size;
    const across = (x % 5) / 5;
    const body = Math.sin(across * Math.PI);
    const s = 0.62 + strand[at] * 0.26 + body * 0.12 + (patch[i] - 0.5) * 0.2;
    return [255 * s, 252 * s, 244 * s, body * 1.1 + strand[at] * 0.8, 0.82 + strand[at] * 0.18];
  }, { anisotropy });
}

const libraries = new WeakMap();

/** One material set for all shrine objects that share `textures`. Call release() once for each acquire. */
export function acquireMaterials(textures) {
  let lib = libraries.get(textures);
  if (!lib) {
    const owned = [];
    const made = new Map();
    const anisotropy = textures.anisotropy ?? 8;
    const once = (key, make) => ({ get: () => { if (!made.has(key)) made.set(key, make()); return made.get(key); }, enumerable: true });
    const own = (set) => { owned.push(...Object.values(set)); return set; };
    const pick = ({ map, normalMap, roughnessMap }) => ({ map, normalMap, roughnessMap });
    const named = (name, material) => { material.name = name; return material; };
    lib = Object.defineProperties({ refs: 0, made, owned }, {
      timber: once('timber', () => named('timber', new THREE.MeshStandardMaterial({ ...pick(textures.get('timber')), vertexColors: true }))),
      // The timber roughness map averages 0.81, so this gives the 0.60 of a foot-worn floor.
      floor: once('floor', () => named('floor', new THREE.MeshStandardMaterial({ ...pick(textures.get('timber')), vertexColors: true, roughness: 0.74 }))),
      granite: once('granite', () => named('granite', new THREE.MeshStandardMaterial({ ...pick(textures.get('granite')), vertexColors: true }))),
      // River stone: worn smooth and wet.
      pebble: once('pebble', () => named('pebble', new THREE.MeshStandardMaterial({
        ...pick(textures.get('granite')), vertexColors: true, roughness: 0.34, normalScale: new THREE.Vector2(0.22, 0.22),
      }))),
      // Target ~0.34 dew-damp smoked clay (shared kawara roughness map averages 0.47).
      kawara: once('kawara', () => named('kawara', new THREE.MeshStandardMaterial({
        ...pick('kawara' in RECIPES ? textures.get('kawara') : own(kawaraTextures(anisotropy))),
        vertexColors: true, metalness: 0.1, roughness: 0.73,
      }))),
      fibre: once('fibre', () => named('fibre', new THREE.MeshStandardMaterial({ ...own(fibreTextures(anisotropy)), vertexColors: true, roughness: 0.88 }))),
      brass: once('brass', () => named('brass', new THREE.MeshStandardMaterial({ color: 0xa8803f, vertexColors: true, metalness: 0.85, roughness: 0.42 }))),
      lacquer: once('lacquer', () => named('lacquer', new THREE.MeshPhysicalMaterial({
        color: 0x1d1412, vertexColors: true, roughness: 0.5, clearcoat: 0.8, clearcoatRoughness: 0.2,
      }))),
      flame: once('flame', () => named('flame', new THREE.MeshBasicMaterial({ vertexColors: true }))),
    });
    lib.release = () => {
      if (--lib.refs > 0) return;
      for (const material of made.values()) material.dispose();
      for (const texture of owned) texture.dispose();
      libraries.delete(textures);
    };
    libraries.set(textures, lib);
  }
  lib.refs++;
  return lib;
}

/** A 1 m high flame shape with scene-linear colours over 1, so only flames bloom. Scale it to size. */
export function flameGeometry() {
  const m = new Mesher(8);
  const outline = [[0, 0], [0.12, 0.03], [0.2, 0.13], [0.225, 0.26], [0.19, 0.44], [0.12, 0.64], [0.05, 0.84], [0, 1]];
  const heat = [[0.5, 0.35, 0.6], [1.6, 0.7, 0.25], [5, 2.5, 0.8], [8, 4.9, 1.9], [8.4, 5, 1.9], [6.5, 3.2, 0.95], [4, 1.6, 0.35], [2.2, 0.7, 0.12]];
  m.lathe(outline, 10, { color: (p, k) => heat[k] });
  return m.build();
}

/** Flame light, about 1: a 9.7 Hz eddy inside a slow swell (spec section 5). */
export function flicker(time, seed = 0) {
  const swell = 0.5 + 0.5 * Math.sin(time * TAU * 0.83 + seed * 1.7);
  return 1 + 0.07 * (0.35 + 0.65 * swell) * Math.sin(time * TAU * 9.7 + seed * 5.1)
    + 0.05 * Math.sin(time * TAU * 1.21 + seed) + 0.035 * Math.sin(time * TAU * 4.3 + seed * 2.3);
}

/**
 * Adds wind motion to a material. `sway` is GLSL that changes `vec3 p` (local position) and `vec3 n` (normal).
 * It can call valleyWind(), valleyGust() and swayTurn(axis, angle), and can read uWindTime.
 */
export function windMaterial(material, windField, key, declare, sway) {
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, windField.uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
${WIND_GLSL}
${declare}
mat3 swayTurn(vec3 a, float r) {
  float s = sin(r); float c = cos(r); float k = 1.0 - c;
  return mat3(a.x*a.x*k+c, a.y*a.x*k+a.z*s, a.z*a.x*k-a.y*s, a.x*a.y*k-a.z*s, a.y*a.y*k+c, a.z*a.y*k+a.x*s, a.x*a.z*k+a.y*s, a.y*a.z*k-a.x*s, a.z*a.z*k+c);
}
void windSway(inout vec3 p, inout vec3 n) {
${sway}
}`)
      .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\n{ vec3 swayP = position; windSway(swayP, objectNormal); }')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n{ vec3 swayN = vec3(0.0, 1.0, 0.0); windSway(transformed, swayN); }');
  };
  material.customProgramCacheKey = () => `elsewhere-wind-${key}`;
  return material;
}

/** Gives a wind mesh matching shadows and matching white and normals views. */
export function windMesh(mesh, windField, key, declare, sway) {
  const side = mesh.material.side;
  const patch = (material) => windMaterial(material, windField, key, declare, sway);
  patch(mesh.material);
  mesh.customDepthMaterial = patch(new THREE.MeshDepthMaterial({ side }));
  mesh.customDistanceMaterial = patch(new THREE.MeshDistanceMaterial({ side }));
  mesh.userData.diagnosticMaterials = {
    white: patch(new THREE.MeshStandardMaterial({ color: 0xc8c8c8, roughness: 1, side })),
    normals: patch(new THREE.MeshNormalMaterial({ side })),
  };
  mesh.userData.disposeWind = () => {
    for (const material of [mesh.material, mesh.customDepthMaterial, mesh.customDistanceMaterial, ...Object.values(mesh.userData.diagnosticMaterials)]) material.dispose();
  };
  return mesh;
}

/* ---------- placement, collision and hanging motion ---------- */

/** A placed group with solid shapes in its own axes. */
export class Site {
  constructor(position, rotationY) {
    [this.x, this.y, this.z] = Array.isArray(position) ? position : [position.x, position.y, position.z];
    this.cos = Math.cos(rotationY);
    this.sin = Math.sin(rotationY);
    this.group = new THREE.Group();
    this.group.position.set(this.x, this.y, this.z);
    this.group.rotation.y = rotationY;
    this.solids = [];
  }

  local(x, z) {
    const dx = x - this.x;
    const dz = z - this.z;
    return [dx * this.cos - dz * this.sin, dx * this.sin + dz * this.cos];
  }

  world(x, y, z) {
    return V(this.x + x * this.cos + z * this.sin, this.y + y, this.z - x * this.sin + z * this.cos);
  }

  /** Solid from the ground to `top`. `step` is how far below the top a walker can already pass over it. */
  box(x0, x1, z0, z1, top = Infinity, step = 0) { this.solids.push({ x0, x1, z0, z1, top, step }); }
  round(x, z, r, top = Infinity) { this.solids.push({ x0: x, x1: x, z0: z, z1: z, r, top, step: 0 }); }

  /** Pushes a walker (feet position) out of each solid. Changes x and z only. */
  resolve(position, radius) {
    let [x, z] = this.local(position.x, position.z);
    const feet = (position.y ?? this.y) - this.y;
    let moved = false;
    for (let pass = 0; pass < 2; pass++) {
      for (const s of this.solids) {
        if (feet >= s.top - s.step - 1e-3) continue;
        const reach = radius + (s.r ?? 0);
        const nx = clamp(x, s.x0, s.x1);
        const nz = clamp(z, s.z0, s.z1);
        const dx = x - nx;
        const dz = z - nz;
        const d = Math.hypot(dx, dz);
        if (d >= reach) continue;
        moved = true;
        if (d > 1e-6) {
          x = nx + (dx / d) * reach;
          z = nz + (dz / d) * reach;
          continue;
        }
        const exits = [[x - s.x0, -1, 0], [s.x1 - x, 1, 0], [z - s.z0, 0, -1], [s.z1 - z, 0, 1]].sort((a, b) => a[0] - b[0]);
        const [depth, ex, ez] = exits[0];
        x += ex * (depth + reach);
        z += ez * (depth + reach);
      }
    }
    if (moved) {
      position.x = this.x + x * this.cos + z * this.sin;
      position.z = this.z - x * this.sin + z * this.cos;
    }
    return moved;
  }
}

/** A hanging object that the valley wind pushes. It turns `object` about its own origin. */
export class Pendulum {
  constructor(site, windField, object, { length, push, damping = 0.9, limit = 0.3 }) {
    Object.assign(this, { site, windField, object, push, damping, limit });
    this.stiff = 9.81 / length;
    this.x = this.z = this.vx = this.vz = 0;
    this.wind = V(0, 0, 0);
    this.at = site.world(object.position.x, object.position.y - length, object.position.z);
  }

  update(dt, time) {
    const { wind, at, site } = this;
    this.windField.sampleWind(at.x, at.y, at.z, time, wind);
    const wx = wind.x * site.cos - wind.z * site.sin;
    const wz = wind.x * site.sin + wind.z * site.cos;
    const parts = Math.max(1, Math.ceil(Math.min(dt, 0.1) / 0.012));
    const h = Math.min(dt, 0.1) / parts;
    for (let k = 0; k < parts; k++) {
      this.vx += (this.push * wx - this.stiff * this.x - this.damping * this.vx) * h;
      this.vz += (this.push * wz - this.stiff * this.z - this.damping * this.vz) * h;
      this.x = clamp(this.x + this.vx * h, -this.limit, this.limit);
      this.z = clamp(this.z + this.vz * h, -this.limit, this.limit);
    }
    // A lean toward +X is a turn about +Z, and a lean toward +Z is a turn about -X.
    this.object.rotation.set(-this.z, 0, this.x);
  }
}

/** Adds one mesh for a finished Mesher. */
export function addMesh(parent, mesher, material, name, { cast = true, receive = true } = {}) {
  const mesh = new THREE.Mesh(mesher.isBufferGeometry ? mesher : mesher.build(), material);
  mesh.name = name;
  mesh.castShadow = cast;
  mesh.receiveShadow = receive;
  parent.add(mesh);
  return mesh;
}

export function addInstances(parent, geometry, material, matrices, name) {
  const mesh = new THREE.InstancedMesh(geometry, material, matrices.length);
  matrices.forEach((matrix, k) => mesh.setMatrixAt(k, matrix));
  mesh.name = name;
  mesh.castShadow = mesh.receiveShadow = true;
  mesh.computeBoundingSphere();
  parent.add(mesh);
  return mesh;
}

export function disposeTree(group) {
  group.removeFromParent();
  group.traverse((object) => {
    object.userData.disposeWind?.();
    if (object.isInstancedMesh) object.dispose();
    object.geometry?.dispose();
    if (object.isLight) object.dispose();
  });
}

/** Masu bearing block: tapered below, square above. y is its base. */
function masu(m, matrix, x, y, z, w, h, color) {
  const foot = w * 0.68;
  const waist = h * 0.42;
  const place = (px, py, pz) => V(x + px, y + py, z + pz).applyMatrix4(matrix);
  const tint = m.tone(color, 0.1);
  const rotation = new THREE.Matrix3().getNormalMatrix(matrix);
  for (const [ax, az] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const point = (half, py, s) => place(ax * half + az * s * half, py, az * half + ax * s * half);
    m.face([point(foot / 2, 0, -1), point(foot / 2, 0, 1), point(w / 2, waist, 1), point(w / 2, waist, -1)],
      V(ax, -0.5, az).applyMatrix3(rotation).normalize(), [[0.03, 0], [0.03 + foot / BOARD, 0], [0.03 + w / BOARD, 0.08], [0.03, 0.08]], tint);
  }
  m.box([x, y + (h + waist) / 2, z], [w, h - waist, w], { matrix, color, chamfer: 0.004, jitter: 0.08 });
}

/** Hijiki elbow arm along local x, centred on (x, z). Its lower ends curve up. y is the underside. */
function hijiki(m, matrix, x, y, z, length, along, color) {
  const h = 0.13;
  const e = length / 2;
  const outline = [[-e, h], [-e, h * 0.52], [-e + 0.035, h * 0.24], [-e + 0.085, h * 0.06], [-e + 0.14, 0], [e - 0.14, 0], [e - 0.085, h * 0.06], [e - 0.035, h * 0.24], [e, h * 0.52], [e, h]];
  const local = new THREE.Matrix4().makeRotationY(along === 'z' ? -Math.PI / 2 : 0).setPosition(x, y, z).premultiply(matrix);
  m.prism(outline, 0.1, { matrix: local, color });
}

/* ================================================================== */
/* Haiden                                                             */
/* ================================================================== */

const W = 2.75; // column lines: 3 ken is 5.5 m
const D = 1.8; // 2 ken is 3.6 m
const FLOOR = 0.55;
const DECK_X = W + 1.35;
const DECK_Z = D + 1.35;
const BACK = -D - 0.15;
const HEAD = 2.95; // top of the columns
const EAVE_X = W + 1.5;
const EAVE_Z = D + 1.5;
const EAVE = 3.59; // tile surface at the middle of the eave
const RISE = 2.95;
const VERGE = 2.85; // edge of the upper roof
const GABLE = 2.45; // side gable wall
const STEP_HALF = 1.21;
const STEP_RUN = 0.34;
const STEP_RISE = FLOOR / 4;
const BAYS = [-W, -W / 3, W / 3, W];
const COLUMNS = [...BAYS.map((x) => [x, D]), ...BAYS.map((x) => [x, -D]), [-W, 0], [W, 0]];
const STEP_1 = 0.32; // bracket steps out from the wall
const STEP_2 = 0.64;

const OLD = [0.6, 0.55, 0.5]; // weathered hinoki, #524a42 to #6b645c after the texture
const DARK = [0.34, 0.3, 0.27];
const BOARDED = [0.5, 0.46, 0.43]; // infill boards of walls and gables: darker than the frame, never black
const PALE = [0.95, 0.88, 0.78];
const CHALK = [3.4, 3.5, 3.6]; // white gofun paint on rafter tips
const ROCK = [0.82, 0.82, 0.8];

const profile = (d) => { const t = d / EAVE_Z; return EAVE + RISE * (0.62 * t + 0.38 * t * t); };
/** The eaves sweep up toward each corner. Both roof planes use it, so the hips meet. */
const sweepUp = (dx, dz) => 0.32 * (clamp(1 - dx / 2.6, 0, 1.05) * clamp(1 - dz / 2.6, 0, 1.05)) ** 2;
const soffit = (dx, dz) => EAVE - 0.15 + 0.3 * Math.min(dx, dz) + sweepUp(dx, dz);

/* ---------- light and weather of this hall ---------- */

/** Lamplight that leaves the paper doors and climbs to the carpentry under the eave: [x, y, z, power]. */
const UPLIGHTS = [[-1.75, 1.75, D + 0.7, 0.45], [0, 1.6, D + 0.95, 1], [1.75, 1.75, D + 0.7, 0.45]];
const EMBER = [1, 0.42, 0.1]; // 2400 K, scene linear

/**
 * Adds aBounce, the soft light that no lamp of the scene gives: cool twilight from the open sky on every face, also under the eave
 * and in the gables, and in front the warm light of the doors on the undersides of the brackets.
 */
function bounceLight(geometry) {
  const { position, normal } = geometry.attributes;
  const out = new Float32Array(position.count * 3);
  const sky = [SKY.low.r, SKY.low.g, SKY.low.b];
  for (let k = 0; k < position.count; k++) {
    const [x, y, z] = [position.getX(k), position.getY(k), position.getZ(k)];
    const [nx, ny, nz] = [normal.getX(k), normal.getY(k), normal.getZ(k)];
    const inside = Math.abs(x) < W - 0.08 && Math.abs(z) < D - 0.1 && y < 3.6;
    const cool = inside ? 0.05 : y < FLOOR - 0.03 ? 0.14 : y > 2.85 ? 0.62 : lerp(0.24, 0.42, clamp((y - FLOOR) / 2.3, 0, 1));
    let warm = 0;
    if (z > D - 0.12) for (const [lx, ly, lz, power] of UPLIGHTS) {
      const [dx, dy, dz] = [lx - x, ly - y, lz - z];
      const d2 = dx * dx + dy * dy + dz * dz;
      const face = (dx * nx + dy * ny + dz * nz) / Math.sqrt(d2 + 1e-4);
      warm += (power * Math.max(0, face * 0.85 + 0.15) * clamp(1 - d2 / 12, 0, 1)) / (0.7 + d2);
    }
    for (let j = 0; j < 3; j++) out[k * 3 + j] = sky[j] * cool * (0.7 + 0.3 * ny) + EMBER[j] * warm * (y > 2.5 ? 1.05 : 0.3); // the lattice and lower wall stay dark against the paper
  }
  geometry.setAttribute('aBounce', new THREE.BufferAttribute(out, 3));
  return geometry;
}

const HALL_NOISE = /* glsl */`
  float hallHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float hallNoise(vec2 p) {
    vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hallHash(i), hallHash(i + vec2(1.0, 0.0)), f.x), mix(hallHash(i + vec2(0.0, 1.0)), hallHash(i + 1.0), f.x), f.y);
  }
`;

/**
 * Old cypress of this hall: raised grain and silvered patches over the shared timber, plus aBounce.
 * floor: feet wear a pale track up the steps to the offering box, and rain keeps the edge of the veranda damp and mossy.
 */
function weatheredTimber(base, name, floor = false) {
  const material = base.clone();
  material.name = name;
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 aBounce;\nvarying vec3 vBounce;\nvarying vec3 vHall;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvBounce = aBounce;\nvHall = position;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vBounce;\nvarying vec3 vHall;\n${HALL_NOISE}`)
      .replace('#include <color_fragment>', /* glsl */`#include <color_fragment>
        float grainFade = clamp(1.6 - fwidth(vMapUv.x) * 70.0, 0.0, 1.0);
        float grain = mix(0.5, hallNoise(vec2(vMapUv.x * 58.0, vMapUv.y * 2.6)), grainFade);
        float silver = smoothstep(0.42, 0.8, hallNoise(vec2(vMapUv.x * 8.0, vMapUv.y * 1.3) + 7.0));
        float grey = dot(diffuseColor.rgb, vec3(0.3, 0.59, 0.11));
        diffuseColor.rgb = mix(diffuseColor.rgb, grey * vec3(1.24, 1.28, 1.36), silver * 0.5) * mix(0.78, 1.2, grain);
        float damp = 0.0;
        ${floor ? /* glsl */`{
          float patchy = hallNoise(vHall.xz * 3.1) * 0.65 + hallNoise(vHall.xz * 9.7) * 0.35;
          float ahead = smoothstep(2.35, 2.65, vHall.z);
          float feet = exp(-vHall.x * vHall.x / 0.27) * ahead * (0.65 + 0.35 * patchy);
          diffuseColor.rgb = mix(diffuseColor.rgb, grey * vec3(1.95, 1.8, 1.6), feet * 0.75);
          float edge = min(min(${DECK_X.toFixed(2)} - abs(vHall.x), ${DECK_Z.toFixed(2)} - vHall.z), vHall.z + ${(-BACK).toFixed(2)});
          damp = (1.0 - smoothstep(0.08, 0.62, edge + (patchy - 0.5) * 0.5)) * smoothstep(1.0, 1.5, abs(vHall.x) + step(vHall.z, 1.8) * 2.0) * step(${(FLOOR - 0.06).toFixed(2)}, vHall.y);
          float moss = damp * smoothstep(0.45, 0.7, hallNoise(vHall.xz * 6.3 + 4.0) * 0.6 + patchy * 0.4);
          diffuseColor.rgb = mix(diffuseColor.rgb * mix(1.0, 0.62, damp), vec3(0.03, 0.05, 0.018), moss * 0.7);
        }` : ''}`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor *= mix(1.0, 0.6, damp);')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * vBounce;');
  };
  material.customProgramCacheKey = () => `elsewhere-haiden-weathered-${floor}`;
  return material;
}

/**
 * The hall behind the oiled paper, worked out in the axes of the building. One altar lamp burns behind the middle doors, and its light
 * tapers to the side screens. The altar, its two candle stands, a drum, hanging lanterns and the inner pillars stand 0.35 to 0.8 m
 * behind the paper, so they slide against the lattice when the visitor walks. x: light, y: how near the flame.
 */
const HALL_GLSL = /* glsl */`
  float hallSoft(float edge, float blur, float d) { return 1.0 - smoothstep(edge - blur, edge + blur, d); }
  vec2 hallLight(vec3 at, vec3 n, vec3 eye) {
    vec3 ray = normalize(at - eye);
    float into = max(-dot(ray, n), 0.3);
    vec3 p = at + ray * (0.35 / into);
    vec3 q = at + ray * (0.8 / into);
    float ax = abs(q.x);
    float d2;
    float shape;
    float glint = 0.0;
    if (abs(n.z) > 0.5) {
      vec2 r = at.xy * 0.4 + q.xy * 0.6 - vec2(0.0, 1.42);
      d2 = r.x * r.x + r.y * r.y * 1.1;
      float altar = max(hallSoft(0.6, 0.05, ax) * hallSoft(1.3, 0.04, q.y), hallSoft(0.27, 0.04, ax) * hallSoft(1.42, 0.04, q.y));
      float stand = hallSoft(0.02, 0.018, abs(ax - 0.44)) * hallSoft(1.62, 0.03, q.y);
      float hung = max(hallSoft(1.0, 0.22, length(vec2((ax - 1.36) / 0.13, (q.y - 1.98) / 0.17))), hallSoft(0.012, 0.012, abs(ax - 1.36)) * step(2.1, q.y));
      float drum = hallSoft(0.25, 0.035, length(q.xy - vec2(1.98, 1.52)));
      float vase = max(hallSoft(1.0, 0.25, length(vec2((q.x + 1.95) / 0.12, (q.y - 1.42) / 0.16))), hallSoft(0.02, 0.03, abs(q.x + 1.95 - (q.y - 1.5) * 0.35)) * hallSoft(2.0, 0.05, q.y));
      float pillar = hallSoft(0.07, 0.05, abs(abs(p.x) - 1.68));
      shape = max(max(altar * 0.9, stand), max(max(hung * 0.8, drum * 0.85), max(vase * 0.7, pillar * 0.75)));
      vec2 g = vec2((ax - 0.44) / 0.05, (q.y - 1.7) / 0.08);
      glint = exp(-dot(g, g)) * 0.5;
    } else {
      vec2 r = q.zy - vec2(1.1, 1.42);
      d2 = 1.5 + dot(r, r);
      shape = hallSoft(0.07, 0.05, abs(p.z - 0.95)) * 0.75;
    }
    shape = max(shape, hallSoft(0.045, 0.03, abs(p.y - 2.2)) * 0.6); // the beam of the inner room
    float core = 1.0 / (1.0 + 2.3 * d2);
    float fall = mix(1.0, 0.42, smoothstep(1.7, 2.4, at.y));
    return vec2((0.06 + 1.5 * core) * fall * (1.0 - 0.84 * shape) + glint, core);
  }
`;

/**
 * @param {object} options
 * @param {object} options.textures ProceduralTextures
 * @param {WindField} [options.windField]
 * @param {number[]} [options.position] ground level under the middle of the sanctuary
 * @param {number} [options.rotationY] the front faces +Z at 0
 * @param {boolean} [options.interiorShadow] one still cube shadow, so the door lattice falls across the veranda
 */
export function createTempleHaiden({ textures, windField, position = [0, 0, 0], rotationY = 0, interiorShadow = true }) {
  const wind = windField ?? new WindField();
  const site = new Site(position, rotationY);
  const { group } = site;
  group.name = 'temple-haiden';
  const lib = acquireMaterials(textures);

  const timber = new Mesher(101);
  const floor = new Mesher(102);
  const stone = new Mesher(103);
  const tiles = new Mesher(104);
  const brass = new Mesher(105);
  const straw = new Mesher(106);

  buildBase(stone, timber, floor);
  buildFrame(timber, stone);
  const paper = buildWalls(timber);
  const { eaveEnds, ogres } = buildRoof(tiles, timber);
  buildRailing(timber, brass);
  buildOfferingBox(timber, brass);
  buildSanctuary(timber, brass);
  const shide = buildShimenawa(straw);

  // Baked shade where the sky cannot reach: below the floor, up in the brackets and against the wall.
  timber.shade((x, y, z, ny) => {
    let s = 1;
    if (y < FLOOR - 0.04 && z < DECK_Z - 0.1) s *= lerp(0.3, 0.8, clamp(y / FLOOR, 0, 1));
    if (y > 2.9 && y < 4.2 && Math.abs(x) < EAVE_X && Math.abs(z) < EAVE_Z) {
      const open = clamp(Math.max(Math.abs(x) - W, Math.abs(z) - D) / 1.5, 0, 1);
      s *= lerp(0.8, 1, open) * (ny < -0.5 ? 0.95 : 1);
    }
    return s;
  });

  const oldTimber = weatheredTimber(lib.timber, 'haiden-old-timber');
  const oldFloor = weatheredTimber(lib.floor, 'haiden-old-floor', true);
  addMesh(group, bounceLight(timber.build()), oldTimber, 'haiden-timber');
  addMesh(group, bounceLight(floor.build()), oldFloor, 'haiden-floor');
  addMesh(group, stone, lib.granite, 'haiden-granite');
  addMesh(group, tiles, lib.kawara, 'haiden-kawara');
  addMesh(group, brass, lib.brass, 'haiden-brass');
  addMesh(group, straw, lib.fibre, 'haiden-shimenawa');
  addInstances(group, eaveEndGeometry(), lib.kawara, eaveEnds, 'haiden-eave-ends');
  addInstances(group, onigawaraGeometry(), lib.kawara, ogres, 'haiden-onigawara');

  /* ---------- paper doors with lamplight behind ---------- */
  const washi = textures.get('washi');
  const paperMaterial = new THREE.MeshStandardMaterial({
    map: washi.map, normalMap: washi.normalMap, roughnessMap: washi.roughnessMap,
    color: 0x86704f, emissive: new THREE.Color(1, 0.4, 0.085), // oiled and smoked, so the light in it comes from behind: 2300 K, scene linear
  });
  paperMaterial.name = 'haiden-oiled-washi';
  const lamp = { value: 1 };
  paperMaterial.onBeforeCompile = (shader) => {
    shader.uniforms.uTranslucency = { value: washi.translucencyMap };
    shader.uniforms.uLamp = lamp;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vHall;\nvarying vec3 vHallN;\nvarying vec3 vHallEye;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvHall = position;\nvHallN = normal;\nvHallEye = (cameraPosition - modelMatrix[3].xyz) * mat3(modelMatrix);');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nuniform sampler2D uTranslucency;\nuniform float uLamp;\nvarying vec3 vHall;\nvarying vec3 vHallN;\nvarying vec3 vHallEye;\n${HALL_GLSL}`)
      .replace('#include <emissivemap_fragment>', `
        float sheet = texture2D(uTranslucency, vMapUv).r;
        vec2 hall = hallLight(vHall, normalize(vHallN), vHallEye);
        totalEmissiveRadiance *= hall.x * uLamp * (0.25 + 0.85 * sheet * sheet);
        totalEmissiveRadiance.gb *= mix(vec2(0.8, 0.5), vec2(1.0, 1.0), clamp(hall.y * 1.3, 0.0, 1.0)); // 2200 K gold at the altar, redder far from it`);
  };
  paperMaterial.customProgramCacheKey = () => 'elsewhere-haiden-washi';
  const paperMesh = addMesh(group, paper, paperMaterial, 'haiden-washi', { cast: false });

  /* ---------- shide: folded paper that the wind bends ---------- */
  const shideMesh = addMesh(group, shide, new THREE.MeshStandardMaterial({
    map: washi.map, normalMap: washi.normalMap, roughnessMap: washi.roughnessMap,
    color: 0xffffff, emissive: 0x1b1a1c, side: THREE.DoubleSide,
  }), 'haiden-shide');
  shideMesh.material.name = 'haiden-shide';
  windMesh(shideMesh, wind, 'shide', 'attribute vec4 anchor;\nattribute float hang;', /* glsl */ `
  vec3 top = (modelMatrix * vec4(anchor.xyz, 1.0)).xyz;
  vec3 air = transpose(mat3(modelMatrix)) * valleyWind(top, uWindTime);
  float speed = length(air.xz) + 1e-4;
  vec3 axis = vec3(air.z, 0.0, -air.x) / speed;
  float lag = uWindTime - hang * 0.16; // a gust travels down the paper
  float lean = 0.75 * speed / (speed + 2.6);
  float flutter = (0.05 + 0.05 * speed) * sin(lag * 6.1 + anchor.w) + 0.025 * speed * sin(lag * 11.3 + anchor.w * 2.7);
  mat3 swing = swayTurn(axis, -(lean + flutter) * (0.45 + 0.55 * hang));
  mat3 twist = swayTurn(vec3(0.0, 1.0, 0.0), 0.5 * hang * sin(lag * 2.3 + anchor.w * 1.9) * min(1.0, 0.25 + speed * 0.3));
  p = anchor.xyz + swing * (twist * (p - anchor.xyz));
  n = swing * (twist * n);`);

  /* ---------- suzu bell and its rope ---------- */
  const bell = new THREE.Group();
  bell.position.set(0, 3.46, D + STEP_2);
  bell.name = 'haiden-suzu';
  group.add(bell);
  const { rope, metal } = buildBell();
  addMesh(bell, rope, lib.fibre, 'haiden-suzu-o');
  addMesh(bell, metal, lib.brass, 'haiden-suzu-bell');
  const swing = new Pendulum(site, wind, bell, { length: 1.5, push: 0.16, damping: 0.55, limit: 0.12 });

  /* ---------- light ---------- */
  const flame = addMesh(group, flameGeometry(), lib.flame, 'haiden-candle-flame', { cast: false, receive: false });
  flame.position.set(0, 1.335, 1.12);
  flame.scale.setScalar(0.055);
  const light = new THREE.PointLight(new THREE.Color(1, 0.46, 0.13), 7, 9, 2);
  light.name = 'haiden-sanctuary-light';
  light.position.set(0, 1.72, 1.08);
  light.castShadow = interiorShadow;
  light.shadow.mapSize.set(1024, 1024);
  light.shadow.camera.near = 0.08;
  light.shadow.camera.far = 9;
  light.shadow.bias = -0.0005; // depth is a part of 9 m, so a larger bias leaks through 3 cm boards
  light.shadow.normalBias = 0.01;
  // Nothing near this lamp moves, so the cube renders once. Set needsUpdate again after a move.
  light.shadow.autoUpdate = false;
  light.shadow.needsUpdate = true;
  group.add(light);
  // The paper doors as one soft source: they warm the columns, the brackets and the eave.
  const spill = new THREE.PointLight(new THREE.Color(1, 0.44, 0.12), 2.6, 5.2, 2);
  spill.name = 'haiden-paper-spill';
  spill.position.set(0, 1.7, 3.3);
  group.add(spill);
  const power = light.intensity;

  /* ---------- solids ---------- */
  site.box(-DECK_X, DECK_X, BACK, DECK_Z, FLOOR, 0.45);
  site.box(-W - 0.08, W + 0.08, -D - 0.08, D + 0.02);
  for (const [x, z] of COLUMNS) site.round(x, z, 0.14);
  site.box(-0.48, 0.48, 1.97, 2.44, FLOOR + 0.5);
  const rail = FLOOR + 0.6;
  for (const s of [-1, 1]) {
    const side = (a, b) => [Math.min(s * a, s * b), Math.max(s * a, s * b)];
    site.box(...side(DECK_X - 0.12, DECK_X), BACK, DECK_Z, rail);
    site.box(...side(STEP_HALF, DECK_X), DECK_Z - 0.12, DECK_Z, rail);
    site.box(...side(W, DECK_X), BACK, BACK + 0.1, rail);
    site.box(...side(STEP_HALF, STEP_HALF + 0.18), DECK_Z - 0.12, DECK_Z + STEP_RUN * 3 + 0.02, rail);
  }

  const inCore = (x, z) => Math.abs(x) < W && z > -D && z < D;
  const onDeck = (x, z) => Math.abs(x) <= DECK_X && z >= BACK && z <= DECK_Z;
  const stepEnd = DECK_Z + STEP_RUN * 3;
  const onSteps = (x, z) => Math.abs(x) <= STEP_HALF + 0.18 && z > DECK_Z && z <= stepEnd;

  return {
    group,
    update(dt, time) {
      swing.update(dt, time);
      const f = flicker(time, 1);
      lamp.value = 1 + (f - 1) * 0.45;
      light.intensity = power * (1 + (f - 1) * 0.6);
      spill.intensity = 2.6 * (1 + (f - 1) * 0.45);
      flame.scale.set(0.055 * (2 - f), 0.055 * f, 0.055 * (2 - f));
      flame.rotation.z = 0.05 * Math.sin(time * 5.3);
    },
    /** Returns { y, surface, walkable } on the steps and veranda, and null elsewhere. */
    getGroundInfo(x, z) {
      const [lx, lz] = site.local(x, z);
      if (onSteps(lx, lz)) {
        const step = Math.min(3, Math.floor((stepEnd - lz) / STEP_RUN) + 1);
        return { y: site.y + step * STEP_RISE, surface: step === 1 ? 'stone' : 'wood', walkable: true };
      }
      if (onDeck(lx, lz)) return { y: site.y + FLOOR, surface: 'wood', walkable: !inCore(lx, lz) };
      return null;
    },
    resolveCollision: (pos, radius) => site.resolve(pos, radius),
    light,
    lightAnchors: [
      { name: 'paper-doors', position: site.world(0, 1.7, 3.3), color: 0xffa95c, intensity: 2.6, distance: 5.2, light: spill },
      { name: 'sanctuary', position: site.world(0, 1.72, 1.08), color: 0xffb064, intensity: power, distance: 9, light },
      { name: 'candle', position: site.world(0, 1.36, 1.12), color: 0xffd996, intensity: 0, distance: 0, light: null },
    ],
    verandaBounds: {
      y: site.y + FLOOR,
      rotationY,
      /** In the axes of the building. The sanctuary is the hole in the deck. */
      local: { minX: -DECK_X, maxX: DECK_X, minZ: BACK, maxZ: DECK_Z },
      core: { minX: -W, maxX: W, minZ: -D, maxZ: D },
      steps: { minX: -STEP_HALF, maxX: STEP_HALF, minZ: DECK_Z, maxZ: stepEnd },
      corners: [[-DECK_X, BACK], [DECK_X, BACK], [DECK_X, DECK_Z], [-DECK_X, DECK_Z]].map(([x, z]) => site.world(x, FLOOR, z)),
      approach: site.world(0, 0, stepEnd + 0.8),
      contains(x, z) { const [lx, lz] = site.local(x, z); return onDeck(lx, lz) && !inCore(lx, lz); },
    },
    dispose() {
      disposeTree(group);
      for (const material of [paperMesh.material, oldTimber, oldFloor]) material.dispose();
      lib.release();
    },
  };
}

/* ---------- parts ---------- */

function buildBase(stone, timber, floor) {
  const block = (x, y, z, w, h, d, chamfer = 0.02) => stone.box([x, y, z], [w, h, d], { color: ROCK, chamfer, stone: true, jitter: 0.1 });
  // A low plinth keeps the timber dry. Every footing goes 25 cm into the ground, so uneven terrain shows no gap.
  block(0, -0.09, 0, 6.5, 0.32, 4.6, 0.04);
  for (const [x, z] of COLUMNS) {
    const lift = new THREE.Matrix4().makeTranslation(x, 0, z);
    stone.lathe([[0.3, -0.05], [0.29, 0.1], [0.26, 0.16], [0.2, 0.19], [0, 0.19]], 16, { matrix: lift, color: ROCK, jitter: 0.12 });
  }
  const foot = (x, z) => {
    const m = new THREE.Matrix4().makeRotationY(stone.next() * 3).setPosition(x, 0, z);
    stone.lathe([[0.19, -0.25], [0.185, 0.03], [0.15, 0.075], [0, 0.085]], 9, { matrix: m, color: ROCK, jitter: 0.14 });
    timber.box([x, 0.24, z], [0.1, 0.36, 0.1], { color: OLD });
  };
  const edgeX = DECK_X - 0.12;
  const edgeZ = DECK_Z - 0.12;
  for (const x of [-edgeX, -2.75, -1.35, 1.35, 2.75, edgeX]) foot(x, edgeZ);
  for (const z of [BACK + 0.12, -0.6, 0.75, 2]) for (const s of [-1, 1]) foot(s * edgeX, z);

  // Edge beams and joists.
  const beam = (x, z, w, d) => timber.box([x, 0.45, z], [w, 0.11, d], { color: OLD });
  beam(0, edgeZ, DECK_X * 2 - 0.08, 0.12);
  for (const s of [-1, 1]) {
    beam(s * edgeX, (BACK + DECK_Z) / 2, 0.12, DECK_Z - BACK - 0.08);
    beam(s * (W + 0.5), (BACK + D) / 2, 0.08, D - BACK);
    beam(0, D + 0.18 + (s + 1) * 0.28, DECK_X * 2 - 0.2, 0.08);
  }
  // The tie that joins the short posts under the deck.
  timber.box([0, 0.23, edgeZ], [DECK_X * 2 - 0.2, 0.07, 0.035], { color: OLD });
  for (const s of [-1, 1]) timber.box([s * edgeX, 0.23, (BACK + DECK_Z) / 2], [0.035, 0.07, DECK_Z - BACK - 0.2], { color: OLD });

  // Floorboards, each with its own length of grain. The middle of the front is worn pale by visitors.
  const plank = (x, z, w, d, wear) => {
    const c = [0, 1, 2].map((k) => lerp(OLD[k] * 1.06, PALE[k], wear));
    floor.box([x, FLOOR - 0.0225 + (floor.next() - 0.5) * 0.003, z], [w, 0.045, d], { color: c, chamfer: 0.004, jitter: 0.13 });
  };
  const wide = Math.round((DECK_X * 2) / 0.26);
  const frontDepth = 1.35 + 0.02;
  for (let k = 0; k < wide; k++) {
    const w = (DECK_X * 2) / wide;
    const x = -DECK_X + (k + 0.5) * w;
    plank(x, D + frontDepth / 2 - 0.01, w - 0.005, frontDepth, 0.75 * Math.exp(-((x / 1.3) ** 2)) + 0.08);
  }
  const deep = Math.round((D - BACK) / 0.26);
  for (let k = 0; k < deep; k++) {
    const w = (D - BACK) / deep;
    const z = BACK + (k + 0.5) * w;
    for (const s of [-1, 1]) plank(s * (W + 1.35 / 2 - 0.02), z, 1.35 + 0.04, w - 0.005, 0.14 + 0.1 * (z / D));
  }
  floor.box([0, FLOOR - 0.03, 0], [W * 2, 0.06, D * 2], { color: DARK, chamfer: 0 });

  // Three broad steps: one hand-cut granite shoe stone, then two solid timbers.
  const front = DECK_Z + STEP_RUN * 3;
  block(0, STEP_RISE - 0.2, front - STEP_RUN / 2 - 0.02, STEP_HALF * 2, 0.4, STEP_RUN + 0.06, 0.022);
  for (const k of [2, 3]) {
    const top = STEP_RISE * k;
    const z = front - STEP_RUN * (k - 0.5);
    floor.box([0, top - 0.09, z - 0.015], [STEP_HALF * 2 - 0.02, 0.18, STEP_RUN + 0.05], { color: [0.82, 0.76, 0.68], chamfer: 0.012, jitter: 0.05 });
  }
  for (const s of [-1, 1]) {
    // Outline x runs along world z.
    const outline = [[DECK_Z - 0.02, -0.25], [front + 0.05, -0.25], [front + 0.05, 0.16], [front - 0.02, 0.22], [DECK_Z + 0.16, 0.6], [DECK_Z - 0.02, 0.62]];
    const matrix = new THREE.Matrix4().makeRotationY(-Math.PI / 2).setPosition(s * (STEP_HALF + 0.09), 0, 0);
    stone.prism(outline, 0.18, { matrix, color: ROCK, stone: true });
  }
  // Moss and damp gather low on the stone.
  stone.shade((x, y) => lerp(0.62, 1, clamp((y + 0.02) / 0.22, 0, 1)));
}

/** Upright weathered planks from -half to half: each has its own tone, and every second one stands 12 mm proud. */
function planks(timber, half, y0, y1, at, turn) {
  const n = Math.round((half * 2) / 0.23);
  for (let k = 0; k < n; k++) {
    const p = at(lerp(-half, half, (k + 0.5) / n), (y0 + y1) / 2, (k % 2) * 0.012);
    const w = (half * 2) / n + 0.004; // they overlap, so no sky shows between them
    timber.box([p.x, p.y, p.z], turn ? [0.03, y1 - y0, w] : [w, y1 - y0, 0.03], { color: BOARDED, chamfer: 0, jitter: 0.2 });
  }
}

function buildFrame(timber, stone) {
  void stone;
  COLUMNS.forEach(([x, z], k) => {
    const rings = [[0.132, 0.17], [0.133, 0.5], [0.133, 1.1], [0.131, 2], [0.124, 2.75], [0.112, HEAD]];
    timber.lathe(rings, 16, {
      matrix: new THREE.Matrix4().makeRotationY(k * 1.3).setPosition(x, 0, z),
      color: (p) => { const s = lerp(0.62, 1.05, clamp((p.y - 0.5) / 0.7, 0, 1)); return OLD.map((c) => c * s); },
      uv: roundTimber(k, k * 0.37),
    });
  });

  // Tie beams clasp the columns: floor sill, door-head nageshi, and the head-piercing kashira-nuki with carved noses.
  const ring = (y, h, thick, out) => {
    for (const s of [-1, 1]) {
      timber.box([0, y, s * (D + out)], [W * 2 + 0.24 + out * 2, h, thick], { color: OLD, chamfer: 0.007 });
      timber.box([s * (W + out), y, 0], [thick, h, D * 2 + 0.24 + out * 2 - thick * 2], { color: OLD, chamfer: 0.007 });
    }
  };
  ring(FLOOR + 0.06, 0.12, 0.05, 0.1);
  ring(2.42, 0.13, 0.05, 0.1);
  ring(HEAD - 0.1, 0.15, 0.09, 0);
  const nose = [[0, -0.075], [0.18, -0.075], [0.25, -0.05], [0.28, 0], [0.255, 0.03], [0.21, 0.035], [0.2, 0.075], [0, 0.075]];
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    timber.prism(nose, 0.085, { matrix: new THREE.Matrix4().makeRotationY(sx > 0 ? 0 : Math.PI).setPosition(sx * (W + 0.08), HEAD - 0.1, sz * D), color: OLD });
    timber.prism(nose, 0.085, { matrix: new THREE.Matrix4().makeRotationY(sz > 0 ? -Math.PI / 2 : Math.PI / 2).setPosition(sx * W, HEAD - 0.1, sz * (D + 0.08)), color: OLD });
  }

  // Two-step bracket sets. Local +Z points out from the wall.
  const wood = [0.78, 0.735, 0.69]; // dry under the eave, so it silvers and stays paler than the wall
  const set = (x, z, turn, reach, wall) => {
    const m = new THREE.Matrix4().makeRotationY(turn).setPosition(x, HEAD, z);
    const s1 = STEP_1 * reach;
    const s2 = STEP_2 * reach;
    if (wall) {
      masu(timber, m, 0, 0, 0, 0.32, 0.16, wood); // daito, 32 x 32 x 16 cm
      hijiki(timber, m, 0, 0.11, 0, 0.86, 'x', wood);
      hijiki(timber, m, 0, 0.29, 0, 1.16, 'x', wood);
      for (const dx of [-0.36, 0.36]) masu(timber, m, dx, 0.22, 0, 0.17, 0.1, wood);
      for (const dx of [-0.5, 0, 0.5]) masu(timber, m, dx, 0.4, 0, 0.17, 0.11, wood);
    }
    hijiki(timber, m, 0, 0.112, (s1 + 0.09 - 0.3) / 2, s1 + 0.39, 'z', wood);
    masu(timber, m, 0, 0.22, s1, 0.17, 0.1, wood);
    hijiki(timber, m, 0, 0.292, (s2 + 0.09 - 0.3) / 2, s2 + 0.39, 'z', wood);
    if (reach === 1) {
      hijiki(timber, m, 0, 0.291, s1, 0.84, 'x', wood);
      for (const dx of [-0.34, 0.34]) masu(timber, m, dx, 0.4, s1, 0.17, 0.1, wood);
    }
    masu(timber, m, 0, 0.4, s2, 0.18, 0.11, wood);
    // Odaruki: the slanted tail arm passes under the outer purlin and shows its cut end.
    timber.beam(V(0, 0.55, -0.1), V(0, 0.235, s2 + 0.36 * reach), 0.085, 0.115, { matrix: m, color: wood });
    timber.beam(V(0, 0.24, s2 + 0.355 * reach), V(0, 0.2355, s2 + 0.36 * reach + 0.012), 0.08, 0.108, { matrix: m, color: CHALK, chamfer: 0, jitter: 0.05 });
  };
  for (const [x, z] of COLUMNS) {
    const corner = Math.abs(x) === W && Math.abs(z) === D;
    const face = z === D ? 0 : z === -D ? Math.PI : Math.sign(x) * Math.PI / 2;
    set(x, z, face, 1, true);
    if (!corner) continue;
    set(x, z, Math.sign(x) * Math.PI / 2, 1, false);
    set(x, z, Math.atan2(x > 0 ? 1 : -1, z > 0 ? 1 : -1), Math.SQRT2, false);
  }

  // Purlins: the outer one sits on the brackets and the wall plate carries the rafters.
  const px = W + STEP_2;
  const pz = D + STEP_2;
  for (const s of [-1, 1]) {
    timber.box([0, 3.535, s * pz], [px * 2 + 0.34, 0.15, 0.13], { color: wood });
    timber.box([s * px, 3.535, 0], [0.13, 0.15, pz * 2 + 0.34], { color: wood });
    timber.box([0, 3.73, s * D], [W * 2 + 0.3, 0.16, 0.13], { color: wood });
    timber.box([s * W, 3.73, 0], [0.13, 0.16, D * 2 + 0.3], { color: wood });
    // Boards close the wall behind the brackets.
    planks(timber, W, 2.86, 3.68, (a, y, out) => V(a, y, s * (D - 0.03 + out)), false);
    planks(timber, D, 2.86, 3.68, (a, y, out) => V(s * (W - 0.03 + out), y, a), true);
  }
}

/** Fills the bays and returns the paper. HALL_GLSL lights it. */
function buildWalls(timber) {
  const low = FLOOR + 0.12;
  const high = 2.4;
  const sheets = [];
  /** A koshi lattice leaf on a wall plane. at(a, y, out) maps the leaf to the building. */
  const leaf = (at, a0, a1, y0, y1, { cell = 0.092, rows = 0.185, frame = 0.055 } = {}) => {
    const flat = (a, y, out, w, h, d, color = OLD, chamfer = 0) => {
      const p = at(a, y, out);
      timber.box([p.x, y, p.z], at.turn ? [d, h, w] : [w, h, d], { color, chamfer, jitter: 0.09 });
    };
    const am = (a0 + a1) / 2;
    const ym = (y0 + y1) / 2;
    for (const a of [a0 + frame / 2, a1 - frame / 2]) flat(a, ym, 0, frame, y1 - y0, 0.045, OLD, 0.004);
    for (const y of [y0 + frame / 2, y1 - frame / 2]) flat(am, y, 0, a1 - a0 - frame * 2, frame, 0.045, OLD, 0.004);
    const inner = [a0 + frame, a1 - frame, y0 + frame, y1 - frame];
    const across = Math.max(1, Math.round((inner[1] - inner[0]) / cell));
    const up = Math.max(1, Math.round((inner[3] - inner[2]) / rows));
    for (let k = 1; k < across; k++) flat(lerp(inner[0], inner[1], k / across), ym, 0.004, 0.02, inner[3] - inner[2], 0.026);
    for (let k = 1; k < up; k++) flat(am, lerp(inner[2], inner[3], k / up), -0.004, inner[1] - inner[0], 0.02, 0.022);
    flat(am, lerp(inner[2], inner[3], 0.4), 0.003, inner[1] - inner[0], 0.05, 0.036); // nakazan, the heavier middle rail
    sheets.push({ at, box: inner });
  };
  const boards = (at, a0, a1, y0, y1) => {
    const n = Math.max(1, Math.round((a1 - a0) / 0.26));
    for (let k = 0; k < n; k++) {
      const p = at(lerp(a0, a1, (k + 0.5) / n), 0, -0.01);
      const w = (a1 - a0) / n - 0.004;
      timber.box([p.x, (y0 + y1) / 2, p.z], at.turn ? [0.03, y1 - y0, w] : [w, y1 - y0, 0.03], { color: OLD, chamfer: 0.004 });
    }
  };
  const front = (a, y, out) => V(a, y, D - 0.06 + out);
  const back = (a, y, out) => V(a, y, -D + 0.02 - out);
  const sides = [-1, 1].map((s) => Object.assign((a, y, out) => V(s * (W - 0.04 + out), y, a), { turn: true }));

  const r = 0.12;
  const third = W / 3;
  // The two middle doors stand 13 cm apart: the slit that shows the candle.
  // Like every screen here they have a foot of boards (koshita), about a third of their height.
  for (const [a0, a1] of [[-third + r, -0.065], [0.065, third - r]]) {
    boards(front, a0, a1, low, low + 0.5);
    timber.box([(a0 + a1) / 2, low + 0.52, D - 0.055], [a1 - a0, 0.05, 0.07], { color: OLD });
    leaf(front, a0, a1, low + 0.545, high);
  }
  for (const s of [-1, 1]) {
    const [a0, a1] = s < 0 ? [-W + r, -third - r] : [third + r, W - r];
    boards(front, a0, a1, low, low + 0.5);
    timber.box([(a0 + a1) / 2, low + 0.52, D - 0.055], [a1 - a0, 0.05, 0.07], { color: OLD });
    leaf(front, a0, a1, low + 0.545, high);
  }
  for (const at of sides) {
    boards(at, r, D - r, low, low + 0.7);
    leaf(at, r, D - r, low + 0.7, high);
    boards(at, -D + r, -r, low, high);
  }
  for (let k = 0; k < 3; k++) boards(back, BAYS[k] + r, BAYS[k + 1] - r, low, high);
  // Transom boards from the door head to the head beam.
  for (const s of [-1, 1]) {
    planks(timber, W, 2.39, 2.81, (a, y, out) => V(a, y, s * (D - 0.02 + out)), false);
    planks(timber, D, 2.39, 2.81, (a, y, out) => V(s * (W - 0.02 + out), y, a), true);
  }

  const m = new Mesher(110);
  for (const { at, box: [a0, a1, y0, y1] } of sheets) {
    const n = at(0, 0, 1).sub(at(0, 0, 0)).normalize();
    const slide = m.next();
    m.grid(1, 1, (row, column) => {
      const [a, y] = [column ? a1 : a0, row ? y1 : y0];
      return [at(a, y, -0.02), n, slide + a / 1.1, y / 1.1, [1, 1, 1]];
    });
  }
  return m.build();
}

function buildRoof(tiles, timber) {
  const eaveEnds = [];
  const ogres = [];
  const hipDepth = EAVE_X - GABLE;
  const vergeDepth = EAVE_X - VERGE;
  const mainPoint = (sz) => (s, d) => V(s, profile(d) + sweepUp(EAVE_X - Math.abs(s), d), sz * (EAVE_Z - d));
  const sidePoint = (sx) => (s, d) => V(sx * (EAVE_X - d), profile(d) + sweepUp(d, EAVE_Z - Math.abs(s)), s);
  for (const s of [1, -1]) {
    tilePanel(tiles, eaveEnds, {
      point: mainPoint(s), depth: EAVE_Z, columns: 36,
      range: (d) => { const half = d < vergeDepth ? EAVE_X - d : VERGE; return [-half, half]; },
    });
    tilePanel(tiles, eaveEnds, { point: sidePoint(s), depth: hipDepth + 0.05, columns: 28, range: (d) => [-(EAVE_Z - d), EAVE_Z - d] });
  }

  const ridge = (path, outline) => tiles.sweep(path, outline, { uv: kawaraWrap });
  const trail = (n, fn) => Array.from({ length: n + 1 }, (_, k) => fn(k / n));
  const ogre = (p, dir, size) => {
    const z = dir.clone().setY(0).normalize();
    const x = V(0, 0, 0).crossVectors(UP, z);
    ogres.push(new THREE.Matrix4().makeBasis(x, UP, z).scale(V(size, size, size)).setPosition(p));
  };

  // Main ridge. Its ends rise a little and each carries an ogre tile.
  const top = profile(EAVE_Z);
  ridge(trail(16, (t) => { const x = lerp(-VERGE - 0.02, VERGE + 0.02, t); return V(x, top + 0.02 + 0.1 * Math.abs(x / VERGE) ** 3, 0); }), ridgeOutline(0.34, 0.34, 4, 0.085));
  for (const s of [-1, 1]) {
    ogre(V(s * (VERGE + 0.02), top - 0.08, 0), V(s, 0, 0), 0.72);
    // Toribusuma: the round tile that points up over the ogre.
    tiles.sweep([V(s * (VERGE - 0.1), top + 0.47, 0), V(s * (VERGE + 0.2), top + 0.55, 0), V(s * (VERGE + 0.4), top + 0.66, 0)], circle(0.062, 10), { smooth: true, uv: kawaraWrap });
  }
  const small = ridgeOutline(0.2, 0.15, 2, 0.06);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const main = mainPoint(sz);
    const line = VERGE - 0.3;
    // Descending ridge, then the corner ridge along the hip.
    ridge(trail(10, (t) => main(sx * line, lerp(EAVE_Z - 0.08, vergeDepth + 0.1, t)).add(V(0, 0.03, 0))), small);
    ogre(main(sx * line, vergeDepth + 0.09).add(V(0, 0, 0)), V(0, 0, sz), 0.34);
    const hip = (d) => V(sx * (EAVE_X - d), profile(d) + sweepUp(d, d) + 0.03, sz * (EAVE_Z - d));
    ridge(trail(12, (t) => hip(lerp(vergeDepth + 0.25, 0.16, t))), small);
    ogre(hip(0.15).add(V(0, -0.03, 0)), V(sx, 0, sz), 0.36);
  }

  // Chidori-hafu: the front gable over the steps.
  const half = 1.5;
  const eave = 4.08;
  const dormerRise = 1.28;
  const face = 2.62;
  const dormer = (e) => { const t = e / half; return eave + dormerRise * (0.6 * t + 0.4 * t * t); };
  const meets = (y) => { // level distance from the main eave where the main roof reaches height y
    const k = (y - EAVE) / RISE;
    return EAVE_Z * ((-0.62 + Math.sqrt(0.62 * 0.62 + 4 * 0.38 * k)) / (2 * 0.38));
  };
  for (const s of [-1, 1]) {
    tilePanel(tiles, eaveEnds, {
      point: (z, e) => V(s * (half - e), dormer(e), z), depth: half, columns: 6,
      range: (e) => [EAVE_Z - meets(dormer(Math.max(0, e))) - 0.14, face],
    });
    // The verge ridge ends in a small ogre tile at the foot of the gable.
    ridge(trail(8, (t) => { const e = lerp(half - 0.05, 0.1, t); return V(s * (half - e), dormer(e) + 0.03, face - 0.16); }), small);
    ogre(V(s * (half - 0.07), dormer(0.05) - 0.03, face - 0.16), V(s, 0, 0.6), 0.3);
  }
  const crest = eave + dormerRise;
  ridge([V(0, crest + 0.02, 0.9), V(0, crest + 0.02, 1.8), V(0, crest + 0.06, face + 0.02)], ridgeOutline(0.24, 0.2, 3, 0.07));
  ogre(V(0, crest - 0.06, face + 0.02), V(0, 0, 1), 0.44);

  /* ---------- gable faces ---------- */
  /** at(a, y, out) maps the gable plane. lowAt and highAt give the wall outline for a = -span..span. */
  const gable = (at, turn, span, lowAt, highAt, verge, board) => {
    const normal = at(0, 0, 1).sub(at(0, 0, 0)).normalize();
    const n = 2 * Math.round(span / 0.2);
    for (let k = 0; k < n; k++) { // upright weathered planks, each with its own tone and set
      const tint = timber.tone(BOARDED, 0.24);
      const slide = timber.next();
      timber.grid(1, 1, (r, c) => {
        const a = lerp(-span, span, (k + c) / n);
        const y = r ? Math.max(lowAt(a), highAt(a)) : lowAt(a);
        return [at(a, y, (k % 2) * 0.01), normal, slide + a / BOARD, y / BOARD, tint];
      });
    }
    // Kitsune-goshi: a square lattice over the dark boards.
    const bars = Math.floor(span / 0.14);
    for (let k = -bars; k <= bars; k++) {
      const a = k * 0.14;
      const y0 = lowAt(a);
      const y1 = highAt(a);
      if (y1 - y0 < 0.08) continue;
      const p = at(a, (y0 + y1) / 2, 0.025);
      timber.box([p.x, p.y, p.z], turn ? [0.03, y1 - y0, 0.035] : [0.035, y1 - y0, 0.03], { color: OLD, chamfer: 0 });
    }
    for (let y = lowAt(0) + 0.14; y < highAt(0) - 0.1; y += 0.14) {
      let a = span;
      while (a > 0.05 && highAt(a) < y) a -= 0.02;
      const p = at(0, y, 0.022);
      timber.box([p.x, p.y, p.z], turn ? [0.024, 0.035, a * 2] : [a * 2, 0.035, 0.024], { color: OLD, chamfer: 0 });
    }
    // Curved bargeboards with a pale lower edge.
    for (const s of [-1, 1]) {
      const path = trail(12, (t) => verge(s, t));
      timber.sweep(path, rect(0.055, 0.24, -0.19), { color: OLD.map((c) => c * 1.25) });
      timber.sweep(path, rect(0.075, 0.05, -0.075), { color: OLD });
      // Soffit from the bargeboard back to the wall.
      timber.sweep(path.map((p) => p.clone().addScaledVector(normal, -board / 2)), rect(board, 0.03, -0.09), { color: BOARDED });
    }
    // Gegyo pendant at the peak.
    const peak = verge(1, 1);
    const drop = [[0, 0.1], [0.12, 0.02], [0.2, -0.1], [0.17, -0.19], [0.08, -0.17], [0.11, -0.27], [0.06, -0.36], [0, -0.42]];
    const outline = [...drop, ...drop.slice(1, -1).reverse().map(([x, y]) => [-x, y])].map(([x, y]) => new THREE.Vector2(x, y));
    const geometry = new THREE.ExtrudeGeometry(new THREE.Shape(outline), { depth: 0.035, bevelEnabled: true, bevelThickness: 0.01, bevelSize: 0.01, bevelSegments: 1, steps: 1 });
    const angle = Math.atan2(normal.x, normal.z);
    const matrix = new THREE.Matrix4().makeRotationY(angle).setPosition(peak.clone().addScaledVector(normal, 0.03).add(V(0, -0.26, 0)));
    timber.add(geometry, { matrix, color: OLD.map((c) => c * 1.35), uv: (p) => [0.27 + (p.x + 0.2) * 0.45, p.y / BOARD] });
  };
  for (const s of [-1, 1]) {
    const span = EAVE_Z - hipDepth;
    gable(
      (a, y, out) => V(s * (GABLE + out), y, a), true, span,
      () => profile(hipDepth) - 0.05, (a) => profile(EAVE_Z - Math.abs(a)) - 0.1,
      (side, t) => mainPoint(side)(s * VERGE, lerp(vergeDepth - 0.05, EAVE_Z, t)), VERGE - GABLE);
  }
  const wallZ = face - 0.3;
  gable(
    (a, y, out) => V(a, y, wallZ + out), false, half - 0.12,
    () => profile(EAVE_Z - wallZ) - 0.06, (a) => dormer(half - Math.abs(a)) - 0.1,
    (side, t) => V(side * (half - lerp(-0.04, half, t)), dormer(lerp(-0.04, half, t)), face), 0.3);

  /* ---------- eave underside ---------- */
  const inner = 1.62;
  const plane = (turnSide, s, a, d, drop) => {
    const dx = turnSide ? d : EAVE_X - Math.abs(a);
    const dz = turnSide ? EAVE_Z - Math.abs(a) : d;
    const y = soffit(dx, dz) - drop;
    return turnSide ? V(s * (EAVE_X - d), y, a) : V(a, y, s * (EAVE_Z - d));
  };
  for (const turnSide of [false, true]) {
    const long = turnSide ? EAVE_Z : EAVE_X;
    for (const s of [-1, 1]) {
      timber.grid(5, 28, (r, c) => {
        const d = lerp(0.03, inner, r / 5);
        const a = lerp(-(long - d), long - d, c / 28);
        return [plane(turnSide, s, a, d, 0), V(0, -1, 0), d / BOARD, a / BOARD, OLD];
      });
      // Close-set parallel rafters with white tips.
      const count = Math.round((long * 2 - 0.3) / 0.235);
      for (let k = 0; k <= count; k++) {
        const a = lerp(-long + 0.15, long - 0.15, k / count);
        const reach = Math.min(inner, long - Math.abs(a));
        if (reach < 0.25) continue;
        const from = plane(turnSide, s, a, reach, 0.045);
        const to = plane(turnSide, s, a, 0.13, 0.045);
        timber.beam(from, to, 0.07, 0.085, { color: OLD.map((c) => c * 1.1), chamfer: 0 });
        const tip = to.clone().sub(from).normalize();
        timber.beam(to, to.clone().addScaledVector(tip, 0.008), 0.064, 0.078, { color: CHALK, chamfer: 0, jitter: 0.08 });
      }
      // Eave boards follow the sweep of the roof.
      const lip = (d, drop) => trail(26, (t) => { const a = lerp(-(long - d), long - d, t); return plane(turnSide, s, a, d, drop); });
      timber.sweep(lip(0.07, -0.05), rect(0.09, 0.1), { color: OLD });
      timber.sweep(lip(0.03, -0.115), rect(0.07, 0.05), { color: OLD.map((c) => c * 0.8) });
    }
  }
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const at = (d) => V(sx * (EAVE_X - d), soffit(d, d) - 0.06, sz * (EAVE_Z - d));
    timber.sweep(trail(6, (t) => at(lerp(1.7, 0.08, t))), rect(0.12, 0.15), { color: OLD });
  }
  return { eaveEnds, ogres };
}

function buildRailing(timber, brass) {
  const x = DECK_X - 0.07;
  const z = DECK_Z - 0.07;
  const gate = STEP_HALF + 0.09;
  const y = FLOOR;
  const color = OLD.map((c) => c * 1.12);
  const runs = [
    [V(gate, y, z), V(x, y, z)], [V(-gate, y, z), V(-x, y, z)],
    [V(x, y, z), V(x, y, BACK + 0.06)], [V(-x, y, z), V(-x, y, BACK + 0.06)],
    [V(x, y, BACK + 0.06), V(W + 0.1, y, BACK + 0.06)], [V(-x, y, BACK + 0.06), V(-W - 0.1, y, BACK + 0.06)],
  ];
  runs.forEach(([a, b], index) => {
    const dir = b.clone().sub(a);
    const length = dir.length();
    dir.divideScalar(length);
    const lift = (p, h) => p.clone().add(V(0, h, 0));
    timber.beam(lift(a, 0.05), lift(b, 0.05), 0.075, 0.065, { color });
    timber.beam(lift(a, 0.3), lift(b, 0.3), 0.06, 0.035, { color });
    const posts = Math.max(1, Math.round(length / 0.92));
    for (let k = index < 2 ? 1 : 0; k <= posts; k++) {
      if (index >= 2 && k === 0) continue;
      const p = a.clone().lerp(b, k / posts);
      timber.box([p.x, y + 0.27, p.z], [0.06, 0.4, 0.06], { color });
      masu(timber, new THREE.Matrix4(), p.x, y + 0.44, p.z, 0.075, 0.05, color);
    }
    // Round top rail. At the deck corners it runs on and turns up (hane-koran).
    const wing = index < 4 ? 0.2 : 0;
    const start = index === 2 || index === 3 ? 0.2 : 0;
    const path = Array.from({ length: 15 }, (_, k) => {
      const d = lerp(-start, length + (index < 2 ? wing : 0), k / 14);
      const past = Math.max(0, d - (length - 0.25), 0.25 - d - (start ? 0 : 1));
      return lift(a, 0.515).addScaledVector(dir, d).add(V(0, index < 4 ? past * past * 0.32 : 0, 0));
    });
    timber.sweep(path, circle(0.03, 8), { smooth: true, color, uv: (round, along, e, t) => [0.03 + Math.abs(t * 2 - 1) * 0.18, along / GRAIN] });
  });
  // Gate posts with giboshi caps.
  for (const s of [-1, 1]) {
    timber.lathe([[0.058, FLOOR - 0.02], [0.056, FLOOR + 0.62]], 16, { matrix: new THREE.Matrix4().makeTranslation(s * gate, 0, z), color, uv: roundTimber(1, s) });
    const cap = [[0.062, 0], [0.064, 0.05], [0.058, 0.055], [0.058, 0.065], [0.064, 0.07], [0.062, 0.085], [0.036, 0.1], [0.034, 0.112], [0.056, 0.14], [0.062, 0.17], [0.052, 0.2], [0.026, 0.225], [0.006, 0.25], [0, 0.254]];
    // Rain leaves verdigris in the rings.
    brass.lathe(cap, 18, { matrix: new THREE.Matrix4().makeTranslation(s * gate, FLOOR + 0.6, z), color: (p, k) => (k > 0 && k < 8 ? [0.28, 0.62, 0.62] : [0.55, 0.5, 0.45]) });
  }
}

function buildOfferingBox(timber, brass) {
  const z = 2.205;
  const y = FLOOR;
  const color = [0.7, 0.6, 0.5];
  const w = 0.92;
  const d = 0.43;
  for (const sx of [-1, 1]) {
    timber.box([sx * (w / 2 - 0.06), y + 0.03, z], [0.07, 0.06, d + 0.03], { color: DARK });
    for (const sz of [-1, 1]) timber.box([sx * (w / 2 - 0.03), y + 0.25, z + sz * (d / 2 - 0.03)], [0.06, 0.4, 0.06], { color });
    timber.box([sx * (w / 2 - 0.025), y + 0.445, z], [0.055, 0.05, d + 0.02], { color });
    timber.box([sx * (w / 2 - 0.045), y + 0.24, z], [0.02, 0.36, d - 0.1], { color: DARK, chamfer: 0 });
  }
  for (const sz of [-1, 1]) {
    timber.box([0, y + 0.445, z + sz * (d / 2 - 0.02)], [w + 0.02, 0.05, 0.055], { color });
    timber.box([0, y + 0.09, z + sz * (d / 2 - 0.03)], [w - 0.1, 0.06, 0.045], { color });
    timber.box([0, y + 0.24, z + sz * (d / 2 - 0.05)], [w - 0.1, 0.36, 0.015], { color: DARK, chamfer: 0 });
    // Vertical slats with dark gaps.
    for (let k = 0; k < 9; k++) timber.box([lerp(-0.36, 0.36, k / 8), y + 0.27, z + sz * (d / 2 - 0.035)], [0.062, 0.31, 0.018], { color, chamfer: 0.003 });
    for (const sx of [-1, 1]) for (const h of [0.1, 0.4]) {
      brass.box([sx * (w / 2 - 0.05), y + h, z + sz * (d / 2 + 0.002)], [0.11, 0.045, 0.008], { color: [0.7, 0.68, 0.62], chamfer: 0.002, jitter: 0.1 });
    }
  }
  // Two sloped boards lead coins through the brass grate into the dark.
  for (const sz of [-1, 1]) timber.beam(V(0, y + 0.41, z + sz * 0.19), V(0, y + 0.3, z + sz * 0.03), w - 0.12, 0.012, { color: DARK, chamfer: 0 });
  timber.box([0, y + 0.2, z], [w - 0.1, 0.02, d - 0.1], { color: [0.03, 0.03, 0.03], chamfer: 0 });
  for (let k = 0; k < 13; k++) {
    const x = lerp(-0.38, 0.38, k / 12);
    brass.sweep([V(x, y + 0.448, z - 0.18), V(x, y + 0.448, z + 0.18)], circle(0.0115, 8), { smooth: true, color: [1, 0.95, 0.85], jitter: 0.14 });
  }
}

/** Seen only through the door slit: an altar step, a candle and the round mirror that holds the kami. */
function buildSanctuary(timber, brass) {
  timber.box([0, 1.6, 0.2], [1.6, 2.1, 0.03], { color: [0.75, 0.55, 0.36], chamfer: 0 });
  timber.box([0, 0.85, 0.72], [1.1, 0.6, 0.4], { color: [0.7, 0.52, 0.36] });
  timber.box([0, 1.02, 1.12], [0.4, 0.04, 0.26], { color: [0.7, 0.52, 0.36] });
  for (const s of [-1, 1]) timber.box([s * 0.16, 0.78, 1.12], [0.035, 0.46, 0.2], { color: [0.6, 0.45, 0.32] });
  const wax = [2.2, 2.1, 1.9];
  timber.lathe([[0.022, 1.09], [0.021, 1.325], [0.012, 1.332], [0, 1.33]], 12, { matrix: new THREE.Matrix4().makeTranslation(0, 0, 1.12), color: wax });
  brass.lathe([[0.05, 1.04], [0.052, 1.05], [0.02, 1.062], [0.018, 1.08], [0.045, 1.09], [0.045, 1.1], [0, 1.1]], 16, { matrix: new THREE.Matrix4().makeTranslation(0, 0, 1.12) });
  const mirror = new THREE.Matrix4().makeRotationX(Math.PI / 2 - 0.08).setPosition(0, 1.5, 0.72);
  brass.lathe([[0, -0.012], [0.17, -0.012], [0.18, 0], [0.17, 0.012], [0.155, 0.008], [0, 0.012]], 32, { matrix: mirror, color: [1.3, 1.25, 1.1] });
  timber.box([0, 1.24, 0.72], [0.3, 0.18, 0.06], { color: DARK });
}

/** Sacred rope under the front gable, with straw tassels. Returns the five shide as one wind geometry. */
function buildShimenawa(straw) {
  const z = D + STEP_2 + 0.2;
  const half = 1.42;
  const curve = (t) => { const x = lerp(-half, half, t); return V(x, 3.02 + 0.24 * (x / half) ** 2, z); };
  const radius = (t) => 0.03 + 0.05 * Math.sin(Math.PI * clamp(t, 0.02, 0.98)) ** 0.8;
  const pale = [0.62, 0.47, 0.22];
  twistRope(straw, curve, radius, { turns: 10, samples: 100, sides: 7, colors: [pale, [0.55, 0.41, 0.19], [0.68, 0.52, 0.26]] });
  for (const s of [0, 1]) {
    const p = curve(s);
    const dir = s ? 1 : -1;
    // Tied up to the purlin, with a cut brush end.
    straw.sweep([p.clone().add(V(-dir * 0.05, 0, 0)), V(p.x - dir * 0.05, 3.62, D + STEP_2 + 0.07)], circle(0.012, 6), { smooth: true, up: V(1, 0, 0), color: [0.5, 0.4, 0.24], uv: (r, a) => [r * 6, a * 7] });
    straw.sweep([p.clone(), p.clone().add(V(dir * 0.09, 0.012, 0)), p.clone().add(V(dir * 0.2, -0.01, 0))], circle(0.034, 9), { smooth: true, scale: (t) => 0.8 + t * 0.75, color: pale, uv: (r, a, e, t) => [t * 2, a * 7] });
  }
  for (const x of [-0.78, -0.26, 0.26, 0.78]) {
    const p = curve((x / half + 1) / 2);
    const matrix = new THREE.Matrix4().makeTranslation(x, p.y - 0.04, z);
    straw.lathe([[0.016, 0], [0.02, -0.05], [0.014, -0.065], [0.024, -0.13], [0.042, -0.3], [0.03, -0.305], [0, -0.29]], 9, { matrix, color: pale, jitter: 0.12, uv: (u, a) => [u * 2, a * 4] });
  }

  const m = new Mesher(120);
  const anchor = [];
  const hang = [];
  const strips = 4;
  const tall = 0.108;
  const wide = 0.088;
  [-1.04, -0.52, 0, 0.52, 1.04].forEach((x, index) => {
    const p = curve((x / half + 1) / 2);
    const top = V(x, p.y - 0.045, z + 0.02);
    const length = 0.05 + strips * tall;
    // Two folded streamers that step away from one shared stem.
    for (const s of [-1, 1]) {
      const push = (r) => { for (let k = 0; k < r; k++) anchor.push(top.x, top.y, top.z, index * 1.7 + s * 0.6); };
      const add = (corner) => {
        const n = V(0, 0, 0).crossVectors(corner(0, 1).sub(corner(0, 0)), corner(1, 0).sub(corner(0, 0))).normalize();
        m.grid(2, 1, (r, c) => {
          const q = corner(r / 2, c);
          hang.push(clamp((top.y - q.y) / length, 0, 1));
          return [q, n, 0.3 + index * 0.1 + c * wide, q.y, [1, 1, 1]];
        });
        push(6);
      };
      add((v, c) => V(top.x + s * (0.004 + c * 0.03), top.y - v * 0.055, top.z + s * 0.004));
      for (let k = 0; k < strips; k++) {
        const fold = k % 2 ? 1 : -1;
        add((v, c) => V(
          top.x + s * (0.006 + k * 0.034 + c * wide - v * 0.012),
          top.y - 0.05 - (k + v) * tall * 0.93 - c * 0.014,
          top.z + s * 0.006 + fold * (v - 0.5) * 0.034 + c * 0.008));
      }
    }
  });
  const geometry = m.build();
  geometry.setAttribute('anchor', new THREE.Float32BufferAttribute(anchor, 4));
  geometry.setAttribute('hang', new THREE.Float32BufferAttribute(hang, 1));
  return geometry;
}

/** Hangs from its origin. The bell is 1.04 m down and the rope ends 1.25 m above the veranda edge step. */
function buildBell() {
  const rope = new Mesher(130);
  const metal = new Mesher(131);
  const y = -1.02;
  const plain = (r, a, e, t) => [t * 2, a * 7];
  rope.sweep([V(0, 0.02, 0), V(0, y + 0.13, 0)], circle(0.012, 7), { smooth: true, up: V(0, 0, 1), color: [0.5, 0.4, 0.24], uv: plain });
  const at = new THREE.Matrix4().makeTranslation(0, y, 0);
  const old = (p) => { const s = 0.6 + 0.5 * clamp((p.y + 0.1) / 0.2, 0, 1); return [s, s * 0.95, s * 0.85]; };
  const ball = Array.from({ length: 13 }, (_, k) => { const a = (k / 12) * Math.PI; return [Math.sin(a) * 0.108, -Math.cos(a) * 0.1]; });
  metal.lathe(ball, 28, { matrix: at, color: old });
  metal.lathe([[0.106, -0.012], [0.119, -0.009], [0.119, 0.009], [0.106, 0.012]], 28, { matrix: at, color: old });
  metal.add(new THREE.TorusGeometry(0.022, 0.006, 8, 16), { matrix: new THREE.Matrix4().makeTranslation(0, y + 0.118, 0) });
  // The mouth of the bell: a black slot with a round hole at each end.
  metal.box([0, y - 0.092, 0], [0.15, 0.03, 0.012], { color: [0.01, 0.01, 0.01], jitter: 0 });
  for (const s of [-1, 1]) metal.add(new THREE.SphereGeometry(0.014, 10, 8), { matrix: new THREE.Matrix4().makeTranslation(s * 0.076, y - 0.068, 0), color: [0.01, 0.01, 0.01] });
  const start = y - 0.1;
  const end = -2.2;
  twistRope(rope, (t) => V(0, lerp(start, end, t), 0.012), (t) => 0.026 + 0.004 * Math.sin(t * 9), {
    turns: 11, samples: 90, sides: 7, up: V(0, 0, 1), colors: [[0.52, 0.035, 0.025], [0.85, 0.8, 0.7], [0.5, 0.39, 0.2]],
  });
  const tail = new THREE.Matrix4().makeTranslation(0, end, 0.012);
  rope.lathe([[0.03, 0.03], [0.036, 0], [0.036, -0.05], [0.03, -0.06], [0.036, -0.09], [0.05, -0.2], [0.036, -0.205], [0, -0.19]], 14, { matrix: tail, color: (p) => (p.y > -0.055 ? [0.52, 0.035, 0.025] : [0.8, 0.74, 0.62]), uv: (u, a) => [u * 2, a * 4] });
  return { rope, metal };
}
