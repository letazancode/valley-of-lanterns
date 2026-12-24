import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { random } from '../materials/textureSynthesis.js';

export { random };
export const V = (x, y, z) => new THREE.Vector3(x, y, z);
const BOARD_WIDTH = 0.24; // one board of the timber tile, metres
const GRAIN_LENGTH = 1.5; // metres of grain along the timber tile

/** Fills or replaces a vertex attribute from fn(position, normal, index) -> [values]. */
export function attribute(geometry, name, size, fn) {
  const { position, normal } = geometry.attributes;
  const data = new Float32Array(position.count * size);
  const p = V(0, 0, 0);
  const n = V(0, 1, 0);
  for (let i = 0; i < position.count; i++) {
    p.fromBufferAttribute(position, i);
    if (normal) n.fromBufferAttribute(normal, i);
    data.set(fn(p, n, i), i * size);
  }
  geometry.setAttribute(name, new THREE.BufferAttribute(data, size));
  return geometry;
}

/** aWear for timber: x old vermilion paint, y damp and moss, z foot wear. */
export const wear = (geometry, paint = 0, damp = 0, foot = 0) => attribute(geometry, 'aWear', 3,
  typeof paint === 'function' ? paint : () => [paint, damp, foot]);

export function merge(list) {
  const plain = list.map((geometry) => (geometry.index ? geometry.toNonIndexed() : geometry));
  const names = Object.keys(plain[0].attributes).filter((name) => plain.every((g) => g.attributes[name]));
  for (const g of plain) for (const name of Object.keys(g.attributes)) if (!names.includes(name)) g.deleteAttribute(name);
  const result = mergeGeometries(plain, false);
  for (const g of plain) g.dispose();
  return result;
}

/** Closed outline of a squared beam with chamfered edges. */
export function squared(w, h, c = 0.008) {
  const x = w / 2;
  const y = h / 2;
  return [[-x + c, -y], [x - c, -y], [x, -y + c], [x, y - c], [x - c, y], [-x + c, y], [-x, y - c], [-x, -y + c]];
}
export const round = (r, sides = 20) => Array.from({ length: sides }, (_, i) => [Math.cos((i / sides) * Math.PI * 2) * r, Math.sin((i / sides) * Math.PI * 2) * r]);

/**
 * Sweeps an outline along points, with the timber grain running along the length. up points along the outline's +y.
 * smooth shares normals round the outline. scale(t) can taper or flare it as [x, y]. shift(t) offsets the outline in y.
 */
export function sweep(points, outline, { up = V(0, 1, 0), smooth = false, scale = () => [1, 1], seed = 1, caps = true } = {}) {
  const next = random(seed * 7919 + 13);
  const board = Math.floor(next() * 4);
  const offset = next();
  const uAt = (metres) => { // stay on one board: fold back at its edges
    const usable = BOARD_WIDTH * 0.9;
    const t = Math.abs((((metres + next.u) % (2 * usable)) + 2 * usable) % (2 * usable) - usable);
    return (board + 0.05 + (t / BOARD_WIDTH)) / 4;
  };
  next.u = next() * BOARD_WIDTH;
  const position = [];
  const normal = [];
  const uv = [];
  const sides = outline.length;
  const rings = [];
  let along = 0;
  points.forEach((point, i) => {
    const tangent = points[Math.min(points.length - 1, i + 1)].clone().sub(points[Math.max(0, i - 1)]).normalize();
    const side = tangent.clone().cross(up).normalize();
    const rise = side.clone().cross(tangent).normalize();
    if (i) along += point.distanceTo(points[i - 1]);
    const [sx, sy] = scale(i / (points.length - 1));
    rings.push({ side, rise, tangent, along, ring: outline.map(([x, y]) => point.clone().addScaledVector(side, x * sx).addScaledVector(rise, y * sy)) });
  });
  const normalOf = (k) => {
    const a = outline[k % sides];
    const b = outline[(k + 1) % sides];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [(b[1] - a[1]) / length, -(b[0] - a[0]) / length];
  };
  const face = Array.from({ length: sides }, (_, k) => normalOf(k));
  const corner = (k) => {
    const a = face[(k + sides - 1) % sides];
    const b = face[k % sides];
    const l = Math.hypot(a[0] + b[0], a[1] + b[1]) || 1;
    return [(a[0] + b[0]) / l, (a[1] + b[1]) / l];
  };
  const push = (r, k, n, u) => {
    const p = r.ring[k % sides];
    position.push(p.x, p.y, p.z);
    normal.push(r.side.x * n[0] + r.rise.x * n[1], r.side.y * n[0] + r.rise.y * n[1], r.side.z * n[0] + r.rise.z * n[1]);
    uv.push(uAt(u), r.along / GRAIN_LENGTH + offset);
  };
  let around = 0;
  for (let k = 0; k < sides; k++) {
    const a = outline[k];
    const b = outline[(k + 1) % sides];
    const w = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n0 = smooth ? corner(k) : face[k];
    const n1 = smooth ? corner(k + 1) : face[k];
    for (let i = 0; i < rings.length - 1; i++) {
      const [r0, r1] = [rings[i], rings[i + 1]];
      // Outline is counter-clockwise when seen against the direction of travel.
      push(r0, k, n0, around); push(r1, k, n0, around); push(r1, k + 1, n1, around + w);
      push(r0, k, n0, around); push(r1, k + 1, n1, around + w); push(r0, k + 1, n1, around + w);
    }
    around += w;
  }
  if (caps) {
    for (const [r, sign] of [[rings[0], -1], [rings[rings.length - 1], 1]]) {
      const centre = r.ring.reduce((sum, p) => sum.add(p), V(0, 0, 0)).multiplyScalar(1 / sides);
      for (let k = 0; k < sides; k++) {
        const pair = [r.ring[k], r.ring[(k + 1) % sides]];
        if (sign < 0) pair.reverse(); // each cap faces away from the beam
        for (const p of [centre, pair[1], pair[0]]) {
          position.push(p.x, p.y, p.z);
          normal.push(r.tangent.x * sign, r.tangent.y * sign, r.tangent.z * sign);
          uv.push(uAt(p.clone().sub(centre).dot(r.side)), offset + p.clone().sub(centre).dot(r.rise) / GRAIN_LENGTH);
        }
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  return geometry;
}

/** A straight beam from a to b. */
export const beam = (a, b, w, h, seed, options = {}) => sweep([a, b], squared(w, h, options.chamfer ?? Math.min(w, h) * 0.07), { seed, ...options });

/** Turns [radius, y] pairs round the y axis. sides 6 with flat gives cut hexagonal stone. */
export function turn(profile, sides = 32, { flat = false, spin = 0 } = {}) {
  let geometry = new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), sides, spin);
  if (flat) { geometry = geometry.toNonIndexed(); geometry.computeVertexNormals(); }
  return geometry;
}

const CREASE = 0.72; // cosine of about 44 degrees. Faces that meet at a sharper angle keep a hard edge

/**
 * A split rock that the water has worn: a subdivided ball, cut by the joints of the bedrock, with folds between the faces.
 * blunt: 1 leaves each broken face flat, and 0 leaves the ball. aBoulder for the granite: x how little sky a point sees, y 1 for wild rock.
 */
export function rock(seed, { detail = 4, rough = 0.32, flatten = 0.72, blunt = 0.86 } = {}) {
  const next = random(seed * 131 + 7);
  const any = () => V(next() - 0.5, (next() - 0.5) * 0.9, next() - 0.5).normalize();
  // Rock splits along three sets of joints. The first six faces follow them on both sides, and the rest are chance breaks.
  const joints = [any(), any(), any()];
  const cuts = Array.from({ length: 8 + Math.floor(next() * 4) }, (_, i) => {
    const n = any();
    if (i < 6) n.multiplyScalar(0.55).addScaledVector(joints[i % 3], i < 3 ? 1 : -1).normalize();
    return { n, d: i < 6 ? 0.62 + next() * 0.2 : 0.72 + next() * 0.2 };
  });
  const waves = Array.from({ length: 5 }, (_, i) => ({ k: any().multiplyScalar(2.2 + i * 1.7), p: next() * 6.3, a: rough * 0.13 / (1 + i * 0.7) }));
  const folds = Array.from({ length: 2 }, (_, i) => ({ k: any().multiplyScalar(1.6 + i * 1.3), p: next() * 6.3, a: rough * 0.5 / (1 + i * 0.8) }));
  const reachable = 0.52 / (detail + 1); // about half the side of a triangle
  const geometry = new THREE.IcosahedronGeometry(1, detail);
  geometry.deleteAttribute('uv');
  geometry.deleteAttribute('normal');
  const { position } = geometry.attributes;
  const p = V(0, 0, 0);
  const q = V(0, 0, 0);
  const shaped = new Map(); // equal corners of the split faces must land on the same point, or the stone opens at the seam
  for (let i = 0; i < position.count; i++) {
    p.fromBufferAttribute(position, i).normalize();
    const spot = p.toArray().map((v) => Math.round(v * 1e4)).join();
    if (shaped.has(spot)) { position.setXYZ(i, ...shaped.get(spot)); continue; }
    // A corner of the mesh near a crease, or near the edge between two faces, moves onto it. Without this every hard edge is a saw blade.
    let moved = false;
    const near = cuts.map(({ n, d }) => ({ n, d, far: d / Math.max(p.dot(n), 0.05) })).sort((a, b) => a.far - b.far);
    if (near[1].far < 1.04) {
      q.copy(near[0].n).divideScalar(near[0].d).addScaledVector(near[1].n, -1 / near[1].d).normalize();
      const off = p.dot(q);
      if (Math.abs(off) < reachable) { p.addScaledVector(q, -off).normalize(); moved = true; }
    }
    for (const { k, p: phase } of folds) {
      const turns = (p.dot(k) + phase) / Math.PI;
      const off = ((turns - Math.round(turns)) * Math.PI) / k.length();
      q.copy(k).normalize();
      const slant = 1 - p.dot(q) ** 2; // where the line runs across the ball at a low angle, the way to it is longer
      if (!moved && Math.abs(off) < reachable * Math.sqrt(slant)) { p.addScaledVector(q.addScaledVector(p, -p.dot(q)), -off / slant).normalize(); moved = true; }
    }
    let r = 1;
    for (const { n, d } of cuts) {
      const reach = p.dot(n);
      if (reach > 0.05) r = Math.min(r, THREE.MathUtils.lerp(1, d / reach, blunt));
    }
    for (const { k, p: phase, a } of waves) r += Math.sin(p.dot(k) + phase) * a;
    for (const { k, p: phase, a } of folds) r -= (1 - Math.abs(Math.sin(p.dot(k) + phase))) ** 1.5 * a; // a crease between two swells
    p.multiplyScalar(r * 1.09); // the breaks take a tenth off, and the stone must still fill its place
    p.y *= flatten;
    shaped.set(spot, p.toArray());
    position.setXYZ(i, p.x, p.y, p.z);
  }

  // Icosahedron corners are split per face. Each one shares its normal only with the faces that lie almost in its own plane.
  const corners = new Map();
  const key = (i) => `${position.getX(i).toFixed(4)},${position.getY(i).toFixed(4)},${position.getZ(i).toFixed(4)}`;
  const keys = Array.from({ length: position.count }, (_, i) => key(i));
  const at = Array.from({ length: position.count }, (_, i) => V(0, 0, 0).fromBufferAttribute(position, i));
  const faces = [];
  for (let i = 0; i < position.count; i += 3) {
    const area = at[i + 1].clone().sub(at[i]).cross(at[i + 2].clone().sub(at[i])); // longer for a larger face
    const face = { area, n: area.clone().normalize() };
    faces.push(face);
    for (let k = 0; k < 3; k++) {
      if (!corners.has(keys[i + k])) corners.set(keys[i + k], { faces: [], sum: V(0, 0, 0), round: V(0, 0, 0), edge: 0, count: 0 });
      const corner = corners.get(keys[i + k]);
      corner.faces.push(face);
      corner.sum.add(area);
      for (const other of [at[i + ((k + 1) % 3)], at[i + ((k + 2) % 3)]]) { corner.round.add(other); corner.edge += other.distanceTo(at[i + k]); corner.count++; }
    }
  }
  const normals = new Float32Array(position.count * 3);
  const boulder = new Float32Array(position.count * 2);
  for (let i = 0; i < position.count; i++) {
    const own = faces[Math.floor(i / 3)];
    const corner = corners.get(keys[i]);
    q.set(0, 0, 0);
    for (const face of corner.faces) if (face === own || face.n.dot(own.n) > CREASE) q.add(face.area);
    const out = corner.sum.normalize();
    if (q.lengthSq() < 1e-14) q.copy(out); // a triangle that the snap has closed to a line
    q.normalize().toArray(normals, i * 3);
    if (corner.hollow === undefined) {
      // Neighbours that stand higher than this point make a hollow. The underside sees the ground in place of the sky.
      const sunk = corner.round.multiplyScalar(1 / corner.count).sub(at[i]).dot(out) / (corner.edge / corner.count);
      const under = THREE.MathUtils.smoothstep(-out.y, 0.1, 0.9);
      corner.hollow = 1 - (1 - 0.85 * THREE.MathUtils.clamp(sunk * 3, 0, 1)) * (1 - 0.5 * under);
    }
    boulder[i * 2] = corner.hollow;
    boulder[i * 2 + 1] = 1;
  }
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geometry.setAttribute('aBoulder', new THREE.BufferAttribute(boulder, 2));
  return geometry;
}

export const place = (geometry, x, y, z, yaw = 0, s = 1) => geometry.applyMatrix4(new THREE.Matrix4().compose(
  V(x, y, z), new THREE.Quaternion().setFromAxisAngle(V(0, 1, 0), yaw), Array.isArray(s) ? V(...s) : V(s, s, s)));
