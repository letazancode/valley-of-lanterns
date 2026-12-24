import * as THREE from 'three';
import { V, attribute, merge, random } from './geometry.js';
import { createFoliage } from '../shaders/FoliageShader.js';
import { DIAGNOSTIC_GLSL, GLOW_GLSL, SKY_GLSL, glowUniforms, withDiagnostics } from '../shaders/Atmosphere.js';
import { WIND_GLSL } from '../world/WindField.js';
import { HAIDEN, fbm, riverAt, routeDistance, terrainHeight } from '../world/layout.js';

/** A sugi cedar one unit tall: a straight bole under a narrow crown of drooping, ragged sprays. */
function cedar(seed, tiers, around) {
  const next = random(seed * 613);
  const position = [];
  const color = [];
  const push = (p, tone, across, along) => { position.push(p.x, p.y, p.z); color.push(tone, across, along); };
  const bole = new THREE.CylinderGeometry(0.0035, 0.021, 0.96, 9, 6, true).translate(0, 0.47, 0).toNonIndexed();
  bole.deleteAttribute('uv');
  attribute(bole, 'aLeaf', 3, (p) => [0.0, 0, 0]);
  for (let j = 0; j < tiers; j++) {
    const t = j / (tiers - 1);
    const y = 0.2 + t * 0.77 + (next() - 0.5) * 0.012;
    const reach = (0.142 * (1 - t) ** 0.8 + 0.012) * (0.82 + next() * 0.34) * (t < 0.12 ? 0.62 + t * 3 : 1);
    const turn = next() * 6.28;
    const cx = (next() - 0.5) * 0.02 * (1 - t);
    const cz = (next() - 0.5) * 0.02 * (1 - t);
    for (let i = 0; i < around; i++) { // each spray is a bent, pointed flap
      const a = turn + ((i + (next() - 0.5) * 0.5) / around) * 6.283;
      const w = (3.5 / around) * (0.7 + next() * 0.6);
      const r = reach * (0.68 + next() * 0.5);
      const droop = r * (0.34 + next() * 0.3);
      const at = (angle, radius, drop) => V(cx + Math.cos(angle) * radius, y - drop, cz + Math.sin(angle) * radius);
      const root = at(a, r * 0.05, -r * 0.42);
      const left = at(a - w, r * 0.6, droop * 0.35);
      const right = at(a + w, r * 0.6, droop * 0.35);
      const tip = at(a, r, droop);
      const tone = 0.45 + next() * 0.5;
      for (const [p, k, across, along] of [[root, 0.35, 0, 0], [right, 0.9, 1, 0.6], [left, 0.9, -1, 0.6], [left, 0.9, -1, 0.6], [right, 0.9, 1, 0.6], [tip, 1.25, 0, 1]]) push(p, tone * k, across, along);
    }
  }
  const crown = new THREE.BufferGeometry();
  crown.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  crown.setAttribute('aLeaf', new THREE.Float32BufferAttribute(color, 3));
  attribute(crown, 'normal', 3, (p) => { const n = V(p.x, 0.05, p.z).normalize().add(V(0, 0.45, 0)).normalize(); return [n.x, n.y, n.z]; });
  return merge([crown, bole]);
}

function cedarMaterial(wind) {
  return new THREE.ShaderMaterial({
    name: 'Sugi',
    side: THREE.DoubleSide,
    uniforms: { ...wind.uniforms, ...glowUniforms },
    vertexShader: /* glsl */`
      attribute vec3 aLeaf;
      varying vec3 vN; varying vec3 vW; varying vec3 vL; varying vec3 vLeaf; varying vec3 vGlow; varying float vSeed;
      ${WIND_GLSL}
      ${GLOW_GLSL}
      void main() {
        vec4 root = instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        float tall = length(instanceMatrix[1].xyz);
        vec4 w = instanceMatrix * vec4(position, 1.0);
        vec3 gust = valleyWind(root.xyz + vec3(0.0, tall * 0.7, 0.0), uWindTime - 0.8);
        float bend = position.y * position.y;
        w.xyz += gust * vec3(0.06, 0.0, 0.06) * bend * (1.0 + 0.4 * sin(uWindTime * 1.9 + root.x + root.z * 1.3));
        vN = normalize(mat3(instanceMatrix) * normal);
        vW = w.xyz; vL = position; vLeaf = aLeaf; vSeed = fract(root.x * 0.37 + root.z * 0.73);
        vGlow = lanternGlow(w.xyz, vN, 0.25);
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: /* glsl */`
      varying vec3 vN; varying vec3 vW; varying vec3 vL; varying vec3 vLeaf; varying vec3 vGlow; varying float vSeed;
      ${SKY_GLSL}
      ${DIAGNOSTIC_GLSL}
      float h3(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
      void main() {
        vec3 n = normalize(vN);
        vec3 color;
        float open = smoothstep(0.1, 1.0, vL.y) * 0.7 + 0.3;
        if (vLeaf.x > 0.001) {
          // Close sprays fray into side shoots. Far ones stay whole, because their gaps are finer than a pixel.
          float side = abs(vLeaf.y);
          float shoot = abs(fract(vLeaf.z * 8.0 - side * 1.9 + vSeed * 3.0) - 0.5) * 2.0;
          float comb = abs(fract(vLeaf.z * 41.0 - side * 9.0) - 0.5) * 2.0;
          float fray = smoothstep(0.12, 0.95, side + vLeaf.z * 0.35) * (1.0 - smoothstep(26.0, 60.0, distance(vW, cameraPosition)));
          if (shoot * 0.8 + comb * 0.3 < fray * 0.92) discard;
          float needles = 0.7 + 0.5 * h3(floor(vW * vec3(23.0, 13.0, 23.0)));
          vec3 leaf = mix(vec3(0.021, 0.036, 0.022), vec3(0.046, 0.062, 0.03), vSeed) * needles * (0.35 + vLeaf.x) * (0.72 + 0.28 * comb);
          color = leaf;
        } else {
          float strip = 0.65 + 0.6 * h3(floor(vec3(atan(vL.z, vL.x) * 9.0, vW.y * 0.9, vSeed * 40.0)));
          color = vec3(0.092, 0.058, 0.042) * strip;
          color = mix(color, vec3(0.036, 0.058, 0.022), (1.0 - smoothstep(0.02, 0.12, vL.y)) * 0.7);
          open *= 0.6;
        }
        color *= skyAmbient(n) * open * 1.7 + vGlow;
        gl_FragColor = vec4(diagnose(applyHaze(color, vW, cameraPosition), n), 1.0);
      }`,
  });
}

/** True where a tall tree would block the open valley, the route or the shrine. */
function mustStayOpen(x, z) {
  if (routeDistance(x, z) < 4.6 || Math.hypot(x, z - 2) < 13) return true;
  if (Math.hypot(x - HAIDEN.x, z - HAIDEN.z) < 9) return true;
  if (z > HAIDEN.z && z < -26 && Math.abs(x - HAIDEN.x - (z - HAIDEN.z) * 0.5) < 5) return true; // the shrine sees the terrace
  if (z < -30) { // the view from the trailhead down the valley
    const angle = Math.atan2(x, 2 - z);
    if (angle > -0.06 && angle < 0.42 && z > -175) return true;
  }
  return z > -27 && z < -9 && Math.abs(x) < 9;
}

export function createForest(textures, wind) {
  const group = new THREE.Group();
  group.name = 'Forest';
  const next = random(4242);
  const near = [];
  const far = [];
  const taken = [];
  for (let tries = 0; tries < 26000 && near.length + far.length < 1500; tries++) {
    const wide = next() < 0.72;
    const x = (next() - 0.5) * (wide ? 330 : 110);
    const z = wide ? 85 - next() * 330 : 26 - next() * 100;
    if (mustStayOpen(x, z)) continue;
    const { out } = riverAt(x, z);
    if (out < 4.5 || fbm(x * 0.05 + 40, z * 0.05, 3) < -0.32) continue; // clearings
    const gap = Math.hypot(x, z + 14) < 70 ? 2.5 : 3.6;
    if (taken.some((t) => Math.abs(t[0] - x) < gap && Math.abs(t[1] - z) < gap)) continue;
    taken.push([x, z]);
    const height = (12 + next() ** 0.7 * 13) * (out < 8 ? 0.72 : 1);
    (Math.hypot(x, z + 14) < 52 ? near : far).push({ x, z, y: terrainHeight(x, z) - 0.3, height, girth: 0.85 + next() * 0.5, yaw: next() * 6.28, tilt: (next() - 0.5) * 0.05 });
  }
  const material = cedarMaterial(wind);
  const matrix = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const plant = (items, geometry, name) => {
    const mesh = new THREE.InstancedMesh(geometry, material, items.length);
    items.forEach((t, i) => mesh.setMatrixAt(i, matrix.compose(V(t.x, t.y, t.z), q.setFromEuler(e.set(t.tilt, t.yaw, t.tilt)), V(t.height * t.girth, t.height, t.height * t.girth))));
    mesh.computeBoundingSphere();
    mesh.name = name;
    group.add(withDiagnostics(mesh));
  };
  [1, 2, 3].forEach((seed) => plant(near.filter((_, i) => i % 3 === seed - 1), cedar(seed, 52, 19), 'SugiNear'));
  [4, 5].forEach((seed) => plant(far.filter((_, i) => i % 2 === seed - 4), cedar(seed, 13, 7), 'SugiFar'));

  /* ---------- undergrowth ---------- */
  const strip = (width, height, rows, lean, curl) => {
    const g = new THREE.PlaneGeometry(width, height, 1, rows).translate(0, height / 2, 0);
    const { position } = g.attributes;
    for (let i = 0; i < position.count; i++) {
      const t = position.getY(i) / height;
      position.setZ(i, t * lean + t * t * curl);
      position.setY(i, height * (t - 0.42 * t * t * (curl / height)));
    }
    g.computeVertexNormals();
    return g;
  };
  const frond = merge([0, 1, 2, 3, 4, 5, 6].map((k) => strip(0.42, 1, 5, 0.24 + (k % 3) * 0.1, 0.42 + (k % 2) * 0.16).rotateY((k / 7) * 6.283 + (k % 2) * 0.2)));
  const tuft = merge([0, 1, 2].map((k) => strip(1, 1, 3, 0.05, 0.16).rotateY((k / 3) * 6.283 + 0.3)));
  const ferns = [];
  const tufts = [];
  for (let tries = 0; tries < 24000 && ferns.length + tufts.length < 2300; tries++) {
    const x = (next() - 0.5) * 34 + 1;
    const z = 9 - next() * 50;
    const route = routeDistance(x, z);
    const { out } = riverAt(x, z);
    if (route < 0.22 || out < 0.75 || route > 11) continue;
    if (next() > Math.exp(-route * 0.2) * 0.8 + 0.12) continue;
    const thick = fbm(x * 0.32 + 9, z * 0.32, 3);
    if (thick < -0.18) continue;
    const y = terrainHeight(x, z);
    const slope = V(terrainHeight(x - 0.3, z) - terrainHeight(x + 0.3, z), 0.6, terrainHeight(x, z - 0.3) - terrainHeight(x, z + 0.3)).normalize();
    const q2 = new THREE.Quaternion().setFromUnitVectors(V(0, 1, 0), slope.clone().lerp(V(0, 1, 0), 0.55).normalize()).multiply(new THREE.Quaternion().setFromAxisAngle(V(0, 1, 0), next() * 6.28));
    const isFern = next() < (out > 3 ? 0.55 : 0.2);
    const tile = isFern ? 0 : next() < (thick > 0.12 ? 0.5 : 0.15) ? 1 : next() < 0.62 ? 2 : 3;
    const size = isFern ? 0.42 + next() * 0.42 : tile === 1 ? 0.45 + next() * 0.4 : tile === 2 ? 0.2 + next() * 0.22 : 0.2 + next() * 0.24;
    const low = route < 0.8 ? 0.62 : 1; // plants beside the path stay short
    (isFern ? ferns : tufts).push({ p: V(x, y - 0.03, z), q: q2, scale: size * low, tile, sway: 0, phase: next() * 6.28, n: slope, open: 0.3 + next() * 0.4 });
  }
  const map = textures.get('flora').map;
  group.add(
    createFoliage({ name: 'Ferns', map, wind, geometry: frond, instances: ferns, upright: true, through: 0.35, gloss: 0.1 }),
    createFoliage({ name: 'Undergrowth', map, wind, geometry: tuft, instances: tufts, upright: true, through: 0.35, gloss: 0.1 }),
  );
  for (const mesh of group.children.slice(-2)) mesh.layers.set(1); // plants under half a metre stay out of the river's mirror
  return { group, counts: { near: near.length, far: far.length, ferns: ferns.length, tufts: tufts.length } };
}
