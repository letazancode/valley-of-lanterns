import * as THREE from 'three';
import { V, merge, place, random, round, squared, sweep, turn, wear } from './geometry.js';
import { NO_REFLECTION } from '../world/ValleyAtmosphere.js';
import { WALK_EDGES } from '../world/layout.js';

/**
 * The low fences and rails at the edge of the walk, on the lines of WALK_EDGES in layout.js.
 *   ropeRail     cedar posts with a hemp rope and one bamboo rail: round the torii landing, beside the lower steps and round the far terrace
 *   gardenFence  yotsume-gaki, the open bamboo fence of a tea garden: between the alley houses and the torii landing
 *   shrineRail   cedar posts with two squared rails: beside the shrine flight and along the parapets of the court
 * All of them stay under the eyes of a visitor. The materials are those of the bridge and the torii, so no shader is added.
 */

const KINDS = {
  ropeRail: { tall: 0.86, apart: 2.1 },
  gardenFence: { tall: 1.05, apart: 1.8 },
  shrineRail: { tall: 0.88, apart: 1.9 },
};
const POST = 0.1; // metres across
const BURIED = 0.32; // metres of post in the ground
/** Half the thickness of every barrier for the feet: the visitor stops where the shoulder meets the rail. */
export const BARRIER_HALF = 0.05;

/**
 * Places every post and every piece between two posts, in plain numbers. groundAt(x, z, floor) is the height that the eye sees there.
 * posts: { id, kind, x, z, y, yaw, tall }. segments: { id, edge, kind, a: [x, z], b: [x, z], ya, yb, tall }.
 */
export function planBarriers(groundAt) {
  const posts = [];
  const segments = [];
  for (const { id: edge, kind, line, floor } of WALK_EDGES) {
    const { tall, apart } = KINDS[kind];
    const stand = (x, z, yaw) => { const post = { id: `${edge}/post-${posts.length}`, kind, x, z, y: groundAt(x, z, floor), yaw, tall }; posts.push(post); return post; };
    let last = null;
    for (let k = 1; k < line.length; k++) {
      const [[ax, az], [bx, bz]] = [line[k - 1], line[k]];
      const length = Math.hypot(bx - ax, bz - az);
      const yaw = Math.atan2(-(bz - az), bx - ax);
      const pieces = Math.max(1, Math.ceil(length / apart));
      last ??= stand(ax, az, yaw);
      for (let n = 1; n <= pieces; n++) {
        const next = stand(ax + ((bx - ax) * n) / pieces, az + ((bz - az) * n) / pieces, yaw);
        segments.push({ id: `${edge}/${segments.length}`, edge, kind, a: [last.x, last.z], b: [next.x, next.z], ya: last.y, yb: next.y, tall });
        last = next;
      }
    }
  }
  return { posts, segments };
}

/** Pushes feet out of the segments. Changes x and z of position. */
export function resolveSegments(segments, position, radius) {
  const reach = BARRIER_HALF + radius;
  let moved = false;
  for (let pass = 0; pass < 2; pass++) for (const { a: [ax, az], b: [bx, bz] } of segments) {
    const [dx, dz] = [bx - ax, bz - az];
    const t = THREE.MathUtils.clamp(((position.x - ax) * dx + (position.z - az) * dz) / (dx * dx + dz * dz), 0, 1);
    const [ox, oz] = [position.x - ax - dx * t, position.z - az - dz * t];
    const d = Math.hypot(ox, oz);
    if (d >= reach) continue;
    const l = Math.hypot(dx, dz);
    const [nx, nz] = d > 1e-6 ? [ox / d, oz / d] : [-dz / l, dx / l];
    position.x += nx * (reach - d);
    position.z += nz * (reach - d);
    moved = true;
  }
  return moved;
}

/** Metres from a place to the middle of the nearest rail. */
const distanceTo = (segments, x, z) => Math.min(...segments.map(({ a: [ax, az], b: [bx, bz] }) => {
  const [dx, dz] = [bx - ax, bz - az];
  const t = THREE.MathUtils.clamp(((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz), 0, 1);
  return Math.hypot(x - ax - dx * t, z - az - dz * t);
}));

/* ---------- parts ---------- */

/** Damp climbs from the ground and hands polish the top. y: the ground at the part. */
const aged = (geometry, y, hands = 0.2) => wear(geometry, (p) => [0, 0.12 + 0.6 * (1 - THREE.MathUtils.smoothstep(p.y - y, 0.02, 0.55)), hands * THREE.MathUtils.smoothstep(p.y - y, 0.5, 0.8)]);

/** Laid hemp: three strands that turn round each other. */
function hempRope(points, radius) {
  const SIDES = 9;
  const [position, normal, uv, index] = [[], [], [], []];
  let along = 0;
  points.forEach((point, i) => {
    const tangent = points[Math.min(points.length - 1, i + 1)].clone().sub(points[Math.max(0, i - 1)]).normalize();
    const side = tangent.clone().cross(V(0, 1, 0)).normalize();
    const rise = side.clone().cross(tangent);
    if (i) along += point.distanceTo(points[i - 1]);
    for (let k = 0; k <= SIDES; k++) {
      const angle = (k / SIDES) * Math.PI * 2;
      const lay = angle * 3 - along * 26;
      const r = radius * (1 + 0.2 * Math.cos(lay));
      const n = side.clone().multiplyScalar(Math.cos(angle)).addScaledVector(rise, Math.sin(angle));
      const p = point.clone().addScaledVector(n, r);
      const lean = side.clone().multiplyScalar(-Math.sin(angle)).addScaledVector(rise, Math.cos(angle));
      n.addScaledVector(lean, 0.6 * Math.sin(lay)).normalize();
      position.push(p.x, p.y, p.z);
      normal.push(n.x, n.y, n.z);
      uv.push((k / SIDES) * 0.2, along / 1.5);
      if (i && k < SIDES) { const b = i * (SIDES + 1) + k; const a = b - SIDES - 1; index.push(a, a + 1, b, a + 1, b + 1, b); }
    }
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geometry.setIndex(index);
  return geometry;
}

/** A bamboo pole with a ring at each joint. */
function bamboo(a, b, r, seed) {
  const length = a.distanceTo(b);
  const joints = Math.max(1, Math.round(length / 0.34));
  const points = [];
  const swell = [];
  const add = (t, s) => { points.push(a.clone().lerp(b, t)); swell.push(s); };
  add(0, 1);
  for (let k = 0; k < joints; k++) { const t = (k + 0.5) / joints; const e = 0.007 / length; add(t - e, 1); add(t, 1.16); add(t + e, 1); }
  add(1, 1);
  const upright = Math.abs(b.y - a.y) > length * 0.7;
  return sweep(points, round(r, 8), { smooth: true, seed, up: upright ? V(0, 0, 1) : V(0, 1, 0), scale: (t) => { const s = swell[Math.round(t * (points.length - 1))]; return [s, s]; } });
}

/**
 * @param {object} options
 * @param {object} options.materials timber, timberDark, straw and granite of the valley. They stay its own
 * @param {(x: number, z: number) => number} options.terrainHeightFn
 * @param {(x: number, z: number, y: number) => { y: number }} options.getGroundInfo built floors and terraces over the ground
 */
export function createPerimeterBarriers({ materials, terrainHeightFn, getGroundInfo }) {
  const group = new THREE.Group();
  group.name = 'perimeter-barriers';
  const groundAt = (x, z, floor) => { const soil = terrainHeightFn(x, z); return Math.max(soil, floor ?? getGroundInfo?.(x, z, soil).y ?? soil); };
  const { posts, segments } = planBarriers(groundAt);
  const next = random(2701);
  const lists = { timber: [], timberDark: [], straw: [], granite: [] };
  const add = (material, id, geometry) => lists[material].push({ id, geometry });

  posts.forEach(({ id, kind, x, z, y, yaw, tall }, i) => {
    const across = V(Math.sin(yaw), 0, Math.cos(yaw));
    const foot = Math.min(terrainHeightFn(x, z), y) - BURIED;
    const top = y + tall - 0.06;
    add('timber', id, aged(sweep([V(x, foot, z), V(x, top, z)], squared(POST, POST, 0.013), { up: across, seed: 800 + i }), y));
    // A dark cap throws the rain off the end grain. Each of its faces is flat.
    const cap = sweep([V(x, top, z), V(x, top + 0.024, z), V(x, top + 0.06, z)], squared(POST + 0.036, POST + 0.036, 0.008), { up: across, seed: 900 + i, scale: (t) => (t > 0.9 ? [0.2, 0.2] : [1, 1]) });
    cap.computeVertexNormals();
    add('timberDark', id, wear(cap, 0, 0.3, 0.1));
    const stone = turn([[0.13, -0.12], [0.125, 0.02], [0.1, 0.036], [0, 0.038]], 7, { flat: true, spin: next() * 6 });
    stone.deleteAttribute('uv');
    add('granite', id, place(stone, x, y, z, 0, [0.9 + next() * 0.25, 1, 0.9 + next() * 0.25]));
    if (kind === 'ropeRail') for (const h of [0.705, 0.735]) { const coil = new THREE.TorusGeometry(POST * 0.66, 0.0145, 5, 12); coil.rotateX(Math.PI / 2 + 0.06).rotateY(yaw + 0.6); add('straw', id, wear(place(coil, x, y + h, z), 0, 0.08, 0.8)); }
  });

  segments.forEach(({ id, kind, a: [ax, az], b: [bx, bz], ya, yb }, i) => {
    const at = (t, h, out = 0) => V(THREE.MathUtils.lerp(ax, bx, t) + across.x * out, THREE.MathUtils.lerp(ya, yb, t) + h, THREE.MathUtils.lerp(az, bz, t) + across.z * out);
    const length = Math.hypot(bx - ax, bz - az);
    const across = V(-(bz - az) / length, 0, (bx - ax) / length);
    const low = Math.min(ya, yb);
    const pole = (from, to, r, seed) => add('straw', id, wear(bamboo(from, to, r, seed), 0, 0.22, 0.45));
    if (kind === 'ropeRail') {
      const sag = 0.035 * length;
      const count = Math.max(4, Math.round(length / 0.045));
      add('straw', id, wear(hempRope(Array.from({ length: count + 1 }, (_, k) => { const t = k / count; return at(t, 0.72 - sag * 4 * t * (1 - t)); }), 0.021), 0, 0.08, 0.9));
      pole(at(0, 0.37), at(1, 0.37), 0.022, 1000 + i);
    } else if (kind === 'shrineRail') {
      add('timber', id, aged(sweep([at(0, 0.755), at(1, 0.755)], squared(0.07, 0.062, 0.009), { seed: 1000 + i }), low, 0.55));
      add('timber', id, aged(sweep([at(0, 0.4), at(1, 0.4)], squared(0.045, 0.06, 0.007), { seed: 1100 + i }), low));
    } else {
      for (const h of [0.26, 0.58, 0.88]) pole(at(0, h), at(1, h), 0.017, 1200 + i * 3 + h * 10);
      // Thin poles stand before and behind the rails in turn, each tied with black palm cord.
      const uprights = Math.max(2, Math.round(length / 0.23));
      for (let k = 1; k < uprights; k++) {
        const t = (k + (next() - 0.5) * 0.12) / uprights;
        const out = (k % 2 ? 1 : -1) * 0.029;
        pole(at(t, -0.06, out), at(t, 0.95 + next() * 0.05, out), 0.013, 1500 + i * 20 + k);
        for (const h of [0.58, 0.88]) {
          const tie = new THREE.TorusGeometry(0.025, 0.0055, 4, 7);
          tie.rotateZ(0.8 * (k % 2 ? 1 : -1)).rotateY(Math.atan2(-(bz - az), bx - ax));
          const p = at(t, h, out * 0.5);
          add('timberDark', id, wear(place(tie, p.x, p.y, p.z), 0, 0.5, 0));
        }
      }
    }
  });

  const names = { timber: 'BarrierTimber', timberDark: 'BarrierCaps', straw: 'BarrierBambooAndRope', granite: 'BarrierFootstones' };
  for (const [material, list] of Object.entries(lists)) {
    let from = 0;
    /** Which corners of the mesh belong to which post or segment. The boundary audit reads this. */
    const parts = list.map(({ id, geometry }) => { const count = (geometry.index ?? geometry.attributes.position).count; from += count; return { id, from: from - count, to: from }; });
    const mesh = new THREE.Mesh(merge(list.map(({ geometry }) => geometry)), materials[material]);
    mesh.name = names[material];
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.layers.set(NO_REFLECTION); // as thin as the steps and the boulders, which the river leaves out too
    mesh.userData.parts = parts;
    group.add(mesh);
  }
  group.userData.segments = segments; // the live list: the feet meet exactly these

  return {
    group,
    posts,
    getSegments: () => segments,
    /** For things that must not stand in a rail. */
    distance: (x, z) => distanceTo(segments, x, z),
    update() {},
    resolveCollision: (position, radius) => resolveSegments(segments, position, radius),
    getStats: () => ({ drawCalls: group.children.length, triangles: group.children.reduce((sum, { geometry }) => sum + geometry.attributes.position.count / 3, 0), posts: posts.length, segments: segments.length }),
    /** The materials belong to the valley. */
    dispose() { group.removeFromParent(); for (const { geometry } of group.children) geometry.dispose(); },
  };
}
