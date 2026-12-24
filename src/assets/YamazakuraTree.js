import * as THREE from 'three';
import { NO_REFLECTION, ONLY_REFLECTION } from '../world/ValleyAtmosphere.js';
import { V, merge, random } from './geometry.js';
import { BOUGH_GLSL, createFoliage } from '../shaders/FoliageShader.js';
import { WIND_GLSL } from '../world/WindField.js';
import { BRIDGE, SHRINE_STAIRS, pathHeight, shrineHeight, shrineStairAt } from '../world/layout.js';
import { ALLEY_STAIRS } from './RiversideTimberAlley.js';

const UP = V(0, 1, 0);
const GOLDEN = 2.39996;

// From these places the visitor looks down the valley. Boughs frame the view and leave its middle open.
const VIEWS = [{ x: 0, y: 4.0, z: 2 }, { x: 0, y: 3.6, z: -6.4 }, { x: 0, y: 3.2, z: -17.75 }];
// The alley houses with their eaves, as [x0, x1, z0, z1, top]: boughs lean over the roofs and never through them.
const HOUSES = [[-6.3, -2.1, -0.1, 5.7, 9.4], [2.1, 6.2, -1.4, 4.5, 6.6]];
function built(p) {
  if (HOUSES.some(([x0, x1, z0, z1, top]) => p.x > x0 && p.x < x1 && p.z > z0 && p.z < z1 && p.y < top)) return true;
  if (Math.abs(p.x) < 1.9 && p.z > 4 && p.z < 9.6 && p.y < ALLEY_STAIRS.y0 + Math.min(ALLEY_STAIRS.count, (p.z - ALLEY_STAIRS.z0) / ALLEY_STAIRS.run) * ALLEY_STAIRS.rise + 3) return true;
  const { along, across } = shrineStairAt(p.x, p.z);
  return along > -1 && along < SHRINE_STAIRS.length + 1 && Math.abs(across) < 1.7 && p.y < shrineHeight(p.x, p.z) + 2.7;
}
function blocks(p) {
  if (built(p)) return true;
  if (Math.abs(p.x) < 2.7 && p.z < 5.5 && p.z > -34 && p.y < pathHeight(p.z) + 3.7 + (p.z < BRIDGE.z0 && p.z > BRIDGE.z1 ? 1.4 : 0)) return true;
  return VIEWS.some((view) => {
    const ahead = view.z - p.z;
    if (ahead < 0.4 || ahead > 13) return false; // farther crowns are part of the view
    const azimuth = Math.atan2(p.x - view.x, ahead) - 0.06;
    const elevation = Math.atan2(p.y - view.y, Math.hypot(p.x - view.x, ahead));
    const open = 1 - (azimuth / 0.4) ** 2;
    return open > 0 && elevation > -0.2 && elevation < 0.36 * Math.sqrt(open);
  });
}

/**
 * The four pictures of the blossom sheet, and how a card of each one hangs on the wood. size: metres from foot to tip, from and to.
 * aspect: width over height. up, along and out: how much the sprig follows the sky, its own twig and the way out of the crown.
 */
const RIM = 0;
const SPRAY = 1;
const GARLAND = 2;
const HEART = 3;
const SPRIGS = [
  { size: [0.34, 0.56], aspect: [0.85, 1.15], up: 0.22, along: 1, out: 0.35 },
  { size: [0.3, 0.5], aspect: [0.88, 1.15], up: 0.28, along: 0.9, out: 0.35 },
  { size: [0.34, 0.56], aspect: [0.8, 1.1], up: 1, along: 0, out: 0.12 },
  { size: [0.26, 0.44], aspect: [0.9, 1.15], up: 0.35, along: 0.6, out: 0.25 },
];

/** Tapered wood along a crooked line. reach is how far each ring moves in the wind. */
function limb(points, radii, reach, phase, sides, isTrunk) {
  const position = [];
  const normal = [];
  const uv = [];
  const sway = [];
  const index = [];
  const around = Math.max(1, Math.round((radii[0] * Math.PI * 2) / 0.62));
  let side = V(1, 0, 0);
  let along = 0;
  points.forEach((p, i) => {
    const tangent = points[Math.min(points.length - 1, i + 1)].clone().sub(points[Math.max(0, i - 1)]).normalize();
    side = side.clone().addScaledVector(tangent, -side.dot(tangent)).normalize(); // carries the frame along with no twist
    const other = tangent.clone().cross(side);
    if (i) along += p.distanceTo(points[i - 1]);
    for (let k = 0; k <= sides; k++) {
      const a = (k / sides) * Math.PI * 2;
      const n = side.clone().multiplyScalar(Math.cos(a)).addScaledVector(other, Math.sin(a));
      let r = radii[i];
      if (isTrunk) { // root flare and old muscle in the wood
        const low = Math.exp(-along / 0.42);
        r *= 1 + low * (0.75 + 0.5 * Math.cos(a * 5 + phase)) + 0.07 * Math.sin(a * 3 + along * 1.7 + phase) + 0.05 * Math.sin(a * 2 - along * 2.9);
      } else r *= 1 + 0.05 * Math.sin(a * 2 + along * 5 + phase);
      position.push(p.x + n.x * r, p.y + n.y * r, p.z + n.z * r);
      normal.push(n.x, n.y, n.z);
      uv.push((k / sides) * around, along / 0.62);
      sway.push(reach[i], phase);
      if (i && k) { const at = i * (sides + 1) + k; index.push(at - sides - 2, at - sides - 1, at - 1, at - sides - 1, at, at - 1); }
    }
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geometry.setAttribute('aSway', new THREE.Float32BufferAttribute(sway, 2));
  geometry.setIndex(index);
  if (isTrunk) geometry.computeVertexNormals();
  return geometry;
}

/**
 * One old mountain cherry: a leaning, crooked trunk, five to seven wide limbs, then branches and twigs.
 * tree: { x, y, z, height, lean: [x, z], spread, girth, seed, reachFor: optional point its limbs grow toward }.
 */
function grow(tree) {
  const next = random(tree.seed * 7907);
  const { height, spread, girth } = tree;
  const phase = next() * 6.28;
  const root = V(tree.x, tree.y - 0.25, tree.z);
  const lean = V(tree.lean[0], 0, tree.lean[1]);
  const wood = [];
  const simple = []; // the same limbs with few sides and no twigs, for the river mirror and for far trees
  const anchors = [];
  const reachAt = (p) => Math.max(0, p.y - root.y - 1.2) * 0.075 + Math.hypot(p.x - root.x, p.z - root.z) * 0.12;

  const run = (start, direction, length, radius, tip, { steps, gnarl, pull, sides, trunk = false, strong = false }) => {
    const points = [start.clone()];
    const radii = [radius];
    const d = direction.clone().normalize();
    const bendAxis = V(next() - 0.5, next() - 0.5, next() - 0.5).normalize();
    const kink = next() * 6;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      d.addScaledVector(V(next() - 0.5, (next() - 0.5) * 0.7, next() - 0.5), gnarl);
      d.applyAxisAngle(bendAxis, Math.sin(t * 5 + kink) * gnarl * 0.55);
      d.add(pull(t, points[i - 1])).normalize();
      const p = points[i - 1].clone().addScaledVector(d, length / steps);
      if (!trunk && blocks(p)) { // grow up and away from the open view: limbs bend round it, thin wood ends there
        d.add(V(Math.sign(root.x) * 0.55, 0.6, 0)).normalize();
        p.copy(points[i - 1]).addScaledVector(d, length / steps);
        if (!strong && blocks(p)) break;
      }
      points.push(p);
      radii.push(radius + (tip - radius) * t ** 0.8);
    }
    if (points.length < 3) return null;
    const last = points.length - 1;
    wood.push(limb(points, radii, points.map(reachAt), phase, sides, trunk));
    if (sides > 3) {
      const kept = points.map((_, i) => i).filter((i) => i % 2 === 0 || i === last);
      simple.push(limb(kept.map((i) => points[i]), kept.map((i) => radii[i]), kept.map((i) => reachAt(points[i])), phase, trunk ? 10 : sides > 6 ? 5 : 3, trunk));
    }
    return { points, radii, at: (t) => { const f = t * last; const i = Math.min(last - 1, Math.floor(f)); return { p: points[i].clone().lerp(points[i + 1], f - i), r: radii[i] + (radii[i + 1] - radii[i]) * (f - i), d: points[i + 1].clone().sub(points[i]).normalize() }; } };
  };
  const fork = (from, angle, roll) => {
    const side = from.d.clone().cross(Math.abs(from.d.y) > 0.92 ? V(1, 0, 0) : UP).normalize();
    side.applyAxisAngle(from.d, roll);
    return from.d.clone().multiplyScalar(Math.cos(angle)).addScaledVector(side, Math.sin(angle)).normalize();
  };

  const trunk = run(root, V(lean.x * 0.7, 1, lean.z * 0.7), height * 0.62, girth, girth * 0.42, {
    steps: 18, gnarl: 0.17, sides: 20, trunk: true, pull: (t) => lean.clone().multiplyScalar(0.075 * (1 - t)).add(V(0, 0.05, 0)),
  });
  const limbs = 6 + Math.floor(next() * 2);
  for (let i = 0; i < limbs; i++) {
    const t = i === limbs - 1 ? 0.99 : 0.36 + (i / limbs) * 0.6;
    const from = trunk.at(t);
    const roll = i * GOLDEN + phase;
    const out = V(Math.cos(roll), 0.42 + t * 0.5, Math.sin(roll)).addScaledVector(lean, 0.85).normalize();
    const length = spread * (0.62 + next() * 0.3) * (1.12 - t * 0.42);
    const arm = run(from.p, out, length, Math.min(from.r * 0.74, girth * 0.5), 0.032, {
      steps: 13, gnarl: 0.24, sides: 11, strong: true, pull: (s, p) => V(0, s < 0.5 ? 0.05 : -0.035, 0).addScaledVector(p.clone().sub(from.p).setY(0).normalize(), 0.05),
    });
    if (!arm) continue;
    const branches = 6 + Math.floor(next() * 3);
    for (let k = 0; k < branches; k++) {
      const s = 0.24 + ((k + next() * 0.6) / branches) * 0.76;
      const base = arm.at(Math.min(0.99, s));
      const branch = run(base.p, fork(base, 0.6 + next() * 0.5, k * GOLDEN + next()), length * (0.24 + next() * 0.2) * (1.2 - s * 0.5), Math.min(base.r * 0.7, 0.05), 0.011, {
        steps: 8, gnarl: 0.3, sides: 5, pull: (q) => V(0, 0.07 - q * 0.12, 0),
      });
      if (!branch) continue;
      const first = anchors.length;
      // Flowers stand in clouds at the ends of the twigs. The limb and the foot of each branch stay bare, so dark wood shows between them.
      const twigs = 5;
      for (let w = 0; w < twigs; w++) {
        const q = 0.24 + ((w + next() * 0.7) / twigs) * 0.76;
        const node = branch.at(Math.min(0.99, q));
        const twig = run(node.p, fork(node, 0.5 + next() * 0.6, w * GOLDEN + next() * 2), 0.45 + next() * 0.75, 0.011, 0.004, { steps: 4, gnarl: 0.3, sides: 3, pull: () => V(0, -0.02, 0) });
        if (!twig) continue;
        const clusters = 4 + Math.floor(next() * 3);
        for (let c = 0; c < clusters; c++) anchors.push({ ...twig.at(0.3 + 0.69 * ((c + next() * 0.6) / clusters)), kind: c >= clusters - 2 ? (next() < 0.55 ? RIM : SPRAY) : next() < 0.88 ? SPRAY : HEART });
      }
      for (let c = 0; c < 5; c++) anchors.push({ ...branch.at(0.34 + next() * 0.6), kind: next() < 0.3 ? HEART : SPRAY });
      if (next() < 0.8) anchors.push({ ...branch.at(0.55 + next() * 0.44), kind: GARLAND });
      if (next() < 0.5) anchors.push({ ...branch.at(0.9), kind: GARLAND });
      // Each branch carries its own cloud of flowers, about as wide on each axis as these half sizes.
      const cloud = new THREE.Box3().setFromPoints(anchors.slice(first).map((a) => a.p)).expandByScalar(0.25);
      const bough = { middle: cloud.getCenter(V(0, 0, 0)), half: cloud.getSize(V(0, 0, 0)).multiplyScalar(0.5) };
      for (let c = first; c < anchors.length; c++) anchors[c].bough = bough;
    }
  }

  const bare = anchors.filter((a) => !blocks(a.p));
  const crown = bare.reduce((sum, a) => sum.add(a.p), V(0, 0, 0)).multiplyScalar(1 / bare.length);
  const size = Math.max(...bare.map((a) => a.p.distanceTo(crown)));
  /** Pockets of air a metre or two wide, 0 to 1. Whole twigs stand empty there, as they do on an old tree. */
  const air = (p) => 0.5 + 0.5 * Math.sin(p.x * 2.3 + 1.4 * Math.sin(p.y * 1.7 + phase)) * Math.sin(p.y * 2.7 + 1.2 * Math.sin(p.z * 1.9)) * Math.cos(p.z * 2.1 + phase);
  const flowers = [];
  const across = V(0, 0, 0);
  const facing = V(0, 0, 0);
  const basis = new THREE.Matrix4();
  for (const { p, d, kind, bough } of bare) {
    const from = p.clone().sub(crown);
    const reach = from.length() / size;
    if (air(p) > (kind === HEART ? 0.52 : 0.62) + next() * 0.12) continue;
    const { size: metres, aspect, up, along, out } = SPRIGS[kind];
    const between = ([a, b]) => a + (b - a) * next();
    const scale = between(metres) * (0.9 + 0.2 * (1 - reach));
    const loose = kind === GARLAND ? 0.2 : 0.72; // sprigs of one twig point many ways, so no row of them lies in one plane
    const rise = d.clone().multiplyScalar(along).addScaledVector(from.clone().normalize(), out).add(V((next() - 0.5) * loose * 2, up + (next() - 0.5) * loose, (next() - 0.5) * loose * 2)).normalize();
    // Any roll round its own stalk, but never one that lies flat.
    const roll = next() * Math.PI * 2;
    across.set(Math.cos(roll), 0, Math.sin(roll)).addScaledVector(rise, -rise.dot(across)).normalize();
    facing.crossVectors(across, rise);
    const bow = (next() < 0.7 ? -1 : 1) * (kind === GARLAND ? 0.05 + next() * 0.12 : 0.22 + next() * 0.4);
    const foot = p.clone();
    if (kind === GARLAND) foot.addScaledVector(rise, -scale).addScaledVector(facing, -bow * scale); // it hangs from its top edge
    if (blocks(p.clone().addScaledVector(rise, kind === GARLAND ? -scale * 0.8 : scale * 0.8))) continue;
    const high = from.y / size;
    // Light and shade follow the cloud of the bough first and the whole crown second, so each bough reads as its own round form.
    const local = p.clone().sub(bough.middle).divide(bough.half);
    const edge = Math.min(1, local.length());
    const shape = local.clone().divide(bough.half).normalize().multiplyScalar(0.65).addScaledVector(from.clone().normalize(), 0.35);
    flowers.push({
      p: foot,
      q: new THREE.Quaternion().setFromRotationMatrix(basis.makeBasis(across, rise, facing)),
      scale,
      tile: kind,
      aspect: between(aspect),
      bow,
      mirror: next() < 0.5 ? -1 : 1,
      depth: THREE.MathUtils.clamp(1.25 - reach * 0.75 - edge * 0.5 - local.y * 0.25 - high * 0.35 + (kind === HEART ? 0.22 : 0) - (kind === RIM ? 0.12 : 0), 0, 1),
      sway: reachAt(p),
      phase,
      n: shape.add(V(0, 0.18, 0)).normalize(),
      open: THREE.MathUtils.clamp(-0.1 + reach * 0.62 + edge * 0.42 + local.y * 0.26 + high * 0.3, 0, 1),
    });
  }
  return { wood, simple, flowers };
}

const TWIG_REACH = 27; // metres

export function createCherryTrees(trees, textures, wind) {
  const group = new THREE.Group();
  group.name = 'Yamazakura';
  const grown = trees.map(grow);

  const set = textures.get('cherryBark');
  const bark = new THREE.MeshStandardMaterial({ map: set.map, normalMap: set.normalMap, roughnessMap: set.roughnessMap, normalScale: new THREE.Vector2(1.3, 1.3) });
  const swayed = (material) => {
    const before = material.onBeforeCompile;
    material.onBeforeCompile = (shader, renderer) => {
      before.call(material, shader, renderer);
      Object.assign(shader.uniforms, wind.uniforms);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>\nattribute vec2 aSway;\nvarying float vHeight;\n${WIND_GLSL}\n${BOUGH_GLSL}`)
        .replace('#include <begin_vertex>', 'vec3 transformed = position + boughSway(position, aSway.x, aSway.y);\nvHeight = position.y;');
      if (material !== bark) return;
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying float vHeight;')
        // Rain runs down the bole and keeps its foot dark and mossy.
        .replace('#include <map_fragment>', `#include <map_fragment>
          float foot = 1.0 - smoothstep(0.1, 1.9, vMapUv.y * 0.62);
          float cling = foot * smoothstep(0.1, 0.32, foot * 0.35 + (0.2 - dot(diffuseColor.rgb, vec3(0.333))) * 1.2);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.036, 0.062, 0.021) * (0.55 + 6.0 * diffuseColor.g), cling * 0.72);`);
    };
    material.customProgramCacheKey = () => `bough-${material.type}-${material === bark}`;
    return material;
  };
  swayed(bark);
  const plain = {
    white: swayed(new THREE.MeshStandardMaterial({ color: 0xc8c8c8, roughness: 1 })),
    normals: swayed(new THREE.MeshNormalMaterial({ normalMap: set.normalMap })),
  };

  /**
   * One sprig is three small sprays on one stalk, and none of them shares a plane with another. The first bends both ways, like an
   * umbrella. The second stands across it, leans out and shows the other side of the picture. The third lies across the top, so an
   * eye that looks along the stalk from below meets open flowers and not two thin edges.
   */
  const cards = (bends) => merge([0, 1, 2].map((k) => {
    const g = new THREE.PlaneGeometry(1, 1, k ? 1 : bends, k === 2 ? 1 : bends).translate(0, 0.5, 0);
    const { uv } = g.attributes;
    if (k) for (let i = 0; i < uv.count; i++) uv.setX(i, 1 - uv.getX(i));
    if (k === 1) g.scale(0.92, 0.92, 1).rotateX(0.2).rotateY(1.32);
    if (k === 2) g.scale(0.8, 0.8, 1).translate(0, -0.4, 0).rotateX(-1.2).rotateY(0.7).translate(0, 0.6, 0);
    return g;
  }));
  // Each tree is its own pair of meshes, so the trees behind the visitor cost nothing.
  const pairs = [];
  for (const tree of grown) {
    const [wood, simple] = [tree.wood, tree.simple].map((parts) => {
      const mesh = new THREE.Mesh(merge(parts), bark);
      mesh.name = 'CherryWood';
      mesh.receiveShadow = true;
      mesh.userData.diagnosticMaterials = plain;
      return mesh;
    });
    const blossom = createFoliage({ name: 'Blossom', map: textures.get('blossom').map, wind, geometry: cards(2), instances: tree.flowers, through: 0.6 });
    const fewer = new THREE.Mesh(blossom.geometry.clone(), blossom.material); // the same cards with fewer bends
    fewer.name = 'Blossom';
    fewer.userData.diagnosticMaterials = blossom.userData.diagnosticMaterials;
    fewer.customDepthMaterial = fewer.customDistanceMaterial = blossom.customDepthMaterial;
    const flat = cards(1);
    fewer.geometry.setIndex(flat.index);
    for (const [key, attribute] of Object.entries(flat.attributes)) fewer.geometry.setAttribute(key, attribute);
    pairs.push({ wood, near: [wood, blossom], far: [simple, fewer] });
    wood.geometry.computeBoundingSphere();
    const bounds = wood.geometry.boundingSphere.clone();
    bounds.radius += 1.5; // flowers past the last twig, and room for the wind
    for (const mesh of [wood, simple, blossom, fewer]) {
      mesh.castShadow = true;
      mesh.geometry.boundingSphere = bounds;
      mesh.frustumCulled = true;
    }
    for (const mesh of [wood, blossom]) mesh.layers.set(NO_REFLECTION);
    group.add(wood, simple, blossom, fewer);
  }
  return {
    group,
    /** Past TWIG_REACH a twig is thinner than half a pixel, so the main camera takes the simple tree too. */
    update(camera) {
      for (const { wood, near, far } of pairs) {
        const close = wood.geometry.boundingSphere.center.distanceTo(camera.position) < TWIG_REACH;
        for (const mesh of near) mesh.visible = close;
        for (const mesh of far) mesh.layers.set(close ? ONLY_REFLECTION : 0);
      }
    },
    clusters: grown.reduce((sum, tree) => sum + tree.flowers.length, 0),
  };
}
