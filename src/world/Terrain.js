import * as THREE from 'three';
import { wallDistance } from '../assets/GorgeGeology.js';
import { WATER_Y, riverAt, routeDistance, smooth, terrainHeight, waterHeight, fbm } from './layout.js';

/** Grid lines that are fine beside the route and stretch out toward the ridges. */
function spaced(centre, half, step, low, high, growth) {
  const lines = [];
  for (let v = centre - half; v <= centre + half + 1e-6; v += step) lines.push(v);
  let gap = step;
  for (let v = centre - half; v > low;) { gap *= growth; v -= gap; lines.unshift(v); }
  gap = step;
  for (let v = centre + half; v < high;) { gap *= growth; v += gap; lines.push(v); }
  return lines;
}

/**
 * How much moss, damp and litter gather at each point, 0 to 1: at the foot of the walls, along the edge of the trail and in hollows.
 * Feet keep the middle of the way clear.
 */
function creepOver(xs, zs, position) {
  const w = xs.length;
  const h = zs.length;
  const creep = new Float32Array(w * h);
  const y = (i, j) => position[(j * w + i) * 3 + 1];
  for (let j = 1; j < h - 1; j++) for (let i = 1; i < w - 1; i++) {
    const [x, z] = [xs[i], zs[j]];
    if (Math.abs(x) > 34 || z > 14 || z < -56) continue; // past this nobody can tell moss from soil
    const route = routeDistance(x, z);
    const wall = 1 - smooth(0.15, 1.3, wallDistance(x, z) + fbm(x * 1.3, z * 1.3, 2) * 0.35);
    const edge = smooth(-1.15, -0.05, route + fbm(x * 0.9 + 4, z * 0.9, 3) * 0.6);
    const hollow = smooth(0.004, 0.05, (y(i - 1, j) + y(i + 1, j) + y(i, j - 1) + y(i, j + 1)) / 4 - y(i, j));
    creep[j * w + i] = THREE.MathUtils.clamp(Math.max(wall * 0.95, edge * 0.75) + hollow * 0.3, 0, 1);
  }
  return creep;
}

/**
 * How far soil and moss have taken the gravel back behind the riverside walls, 0 to 1. The earth of the terraces is soil too, so the line where it comes
 * out of the ground does not show. The way itself stays gravel.
 */
function reclaimed(x, z) {
  if (Math.abs(x) > 16 || z > -9 || z < -34) return 0;
  return (1 - smooth(0.75, 1.75, wallDistance(x, z) + fbm(x * 1.1 + 2, z * 1.1, 3) * 0.7)) * smooth(1.05, 1.9, Math.abs(x) + fbm(x * 1.6, z * 1.6 + 8, 2) * 0.35);
}

/**
 * One continuous ground mesh, cut into tiles so that the ground behind the visitor costs nothing.
 * shade(x, z) returns 0..1 contact darkening. step is the grid beside the route in metres.
 */
export function createTerrain(material, shade, { step = 0.3, growth = 1.1, tiles = [3, 4], name = 'Terrain' } = {}) {
  const xs = spaced(1, 14, step, -190, 190, growth);
  const zs = spaced(-15, 22, step, -290, 120, growth);
  const w = xs.length;
  const h = zs.length;
  const position = new Float32Array(w * h * 3);
  const ground = new Float32Array(w * h * 4);
  const parts = Array.from({ length: tiles[0] * tiles[1] }, () => []);
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const x = xs[i];
      const z = zs[j];
      const k = j * w + i;
      const { out } = riverAt(x, z);
      const y = terrainHeight(x, z);
      position.set([x, y, z], k * 3);
      const route = routeDistance(x, z);
      const trail = 1 - smooth(-1.5, 0.7, route + fbm(x * 0.8, z * 0.8, 3) * 0.7);
      const shore = 1 - smooth(0.35, 1.9, out + fbm(x * 0.6, z * 0.6, 2) * 0.7);
      const flat = z < -24 && z > -34 ? 0.72 : 1;
      const wet = 1 - smooth(0.06, 0.42, y - waterHeight(x));
      const dark = shade(x, z);
      ground.set([Math.max(trail * flat * (1 - 0.9 * reclaimed(x, z)), shore), THREE.MathUtils.clamp(waterHeight(x) - y, -1, 1), wet, dark * (y < WATER_Y ? 0.75 : 1)], k * 4);
      if (i < w - 1 && j < h - 1) {
        parts[Math.floor((j * tiles[1]) / (h - 1)) * tiles[0] + Math.floor((i * tiles[0]) / (w - 1))].push(k, k + w, k + 1, k + 1, k + w, k + w + 1);
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
  geometry.setAttribute('aGround', new THREE.BufferAttribute(ground, 4));
  geometry.setAttribute('aCreep', new THREE.BufferAttribute(creepOver(xs, zs, position), 1));
  geometry.setIndex(new THREE.BufferAttribute(new Uint32Array(parts.flat()), 1));
  geometry.computeVertexNormals(); // over the whole ground, so no seam shows between tiles
  const group = new THREE.Group();
  group.name = name;
  const corner = new THREE.Vector3();
  for (const part of parts) {
    const tile = new THREE.BufferGeometry();
    for (const [key, attribute] of Object.entries(geometry.attributes)) tile.setAttribute(key, attribute); // shared by all tiles
    tile.setIndex(new THREE.BufferAttribute(new Uint32Array(part), 1));
    tile.boundingBox = new THREE.Box3();
    for (const k of part) tile.boundingBox.expandByPoint(corner.fromArray(position, k * 3));
    tile.boundingSphere = tile.boundingBox.getBoundingSphere(new THREE.Sphere());
    const mesh = new THREE.Mesh(tile, material);
    mesh.name = name;
    mesh.receiveShadow = true;
    group.add(mesh);
  }
  return group;
}

/** Ground height as a small texture, so mist can thin out and petals can land without a depth pass. */
export function createTerrainField() {
  const area = { x: -62, z: -142, w: 124, d: 162 };
  const w = 310;
  const h = 405;
  const data = new Uint16Array(w * h);
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const x = area.x + ((i + 0.5) / w) * area.w;
      const z = area.z + ((j + 0.5) / h) * area.d;
      data[j * w + i] = THREE.DataUtils.toHalfFloat(terrainHeight(x, z));
    }
  }
  const texture = new THREE.DataTexture(data, w, h, THREE.RedFormat, THREE.HalfFloatType);
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return {
    uniforms: { uTerrain: { value: texture } },
    glsl: /* glsl */`
      uniform sampler2D uTerrain;
      float terrainAt(vec2 p) {
        return texture2D(uTerrain, (p - vec2(${area.x.toFixed(1)}, ${area.z.toFixed(1)})) / vec2(${area.w.toFixed(1)}, ${area.d.toFixed(1)})).r;
      }
    `,
  };
}
