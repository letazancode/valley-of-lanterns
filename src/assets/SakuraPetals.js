import * as THREE from 'three';
import { random } from './geometry.js';
import { DIAGNOSTIC_GLSL, GLOW_GLSL, SKY_GLSL, glowUniforms, withDiagnostics } from '../shaders/Atmosphere.js';
import { WIND_GLSL } from '../world/WindField.js';

/** The air the petals fill, always round the visitor. */
const BOX = { x: 30, y: 13, z: 30 };
const DRIFT = 1.35; // metres per second downwind, before gusts

/** A cupped petal with a notched tip, 15 mm long before scaling. */
function petalShape(rows, columns) {
  const position = [];
  const uv = [];
  const index = [];
  for (let j = 0; j <= rows; j++) {
    const v = j / rows;
    const half = 0.44 * Math.sin(Math.PI * Math.min(1, v * 0.86 + 0.07)) ** 0.8;
    for (let i = 0; i <= columns; i++) {
      const u = (i / columns) * 2 - 1;
      const notch = v > 0.99 ? -0.13 * (1 - Math.abs(u)) : 0;
      const x = u * half;
      const y = v - 0.5 + notch;
      position.push(x, y, (u * u * 0.5 + (v - 0.45) ** 2 * 0.75) * 0.42);
      uv.push(i / columns, v);
      if (i && j) { const at = j * (columns + 1) + i; index.push(at - columns - 2, at - columns - 1, at - 1, at - columns - 1, at, at - 1); }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  return geometry;
}

const PETAL_GLSL = /* glsl */`
// Falling place before it is wrapped round the visitor. aSeed: start in the box, w is random.
vec3 petalPath(vec4 seed, float t) {
  float fall = 0.75 + 0.35 * seed.w;
  vec3 p = seed.xyz * vec3(${BOX.x.toFixed(1)}, ${BOX.y.toFixed(1)}, ${BOX.z.toFixed(1)});
  p.y -= fall * t;
  p.xz += uWindDir * ${DRIFT.toFixed(2)} * t;
  return p;
}
`;

export function createPetals({ count, fallen, wind, terrainField, scatter }) {
  const group = new THREE.Group();
  group.name = 'Sakura';
  const next = random(2024);
  const shape = petalShape(3, 2); // the fold line and the notch stay; the rest is under a pixel wide
  const colour = /* glsl */`
    vec3 petalColor(vec2 uv, vec3 n, vec3 eye, vec3 warm) {
      float edge = smoothstep(0.0, 0.7, uv.y);
      vec3 body = mix(vec3(0.72, 0.36, 0.44), vec3(0.84, 0.7, 0.79), edge) * (0.94 + 0.06 * sin(uv.x * 44.0));
      vec3 color = body * (skyAmbient(n) * 1.05 + skyAmbient(-n) * 0.35 + warm * vec3(0.92, 1.5, 2.3));
      return min(color, vec3(0.86));
    }
  `;
  const fragmentShader = /* glsl */`
    varying vec3 vN; varying vec3 vW; varying vec2 vUv; varying vec3 vGlow;
    ${SKY_GLSL}
    ${DIAGNOSTIC_GLSL}
    ${colour}
    void main() {
      vec3 n = normalize(vN) * (gl_FrontFacing ? 1.0 : -1.0);
      vec3 color = petalColor(vUv, n, normalize(cameraPosition - vW), vGlow);
      gl_FragColor = vec4(diagnose(applyHaze(color, vW, cameraPosition), n), 1.0);
    }`;

  const air = new THREE.InstancedBufferGeometry();
  air.index = shape.index;
  for (const name of Object.keys(shape.attributes)) air.setAttribute(name, shape.attributes[name]);
  const seeds = Array.from({ length: count }, () => [next(), next(), next(), next()]);
  air.setAttribute('aSeed', new THREE.InstancedBufferAttribute(new Float32Array(seeds.flat()), 4));
  air.instanceCount = count;
  const falling = withDiagnostics(new THREE.Mesh(air, new THREE.ShaderMaterial({
    name: 'FallingPetals',
    side: THREE.DoubleSide,
    uniforms: { ...wind.uniforms, ...glowUniforms, ...terrainField.uniforms, uCentre: { value: new THREE.Vector3() } },
    vertexShader: /* glsl */`
      attribute vec4 aSeed;
      uniform vec3 uCentre;
      varying vec3 vN; varying vec3 vW; varying vec2 vUv; varying vec3 vGlow;
      ${WIND_GLSL}
      ${GLOW_GLSL}
      ${terrainField.glsl}
      ${PETAL_GLSL}
      mat3 about(vec3 a, float angle) {
        float s = sin(angle), c = cos(angle), k = 1.0 - c;
        return mat3(c + a.x * a.x * k, a.x * a.y * k + a.z * s, a.x * a.z * k - a.y * s,
          a.x * a.y * k - a.z * s, c + a.y * a.y * k, a.y * a.z * k + a.x * s,
          a.x * a.z * k + a.y * s, a.y * a.z * k - a.x * s, c + a.z * a.z * k);
      }
      void main() {
        vec3 size = vec3(${BOX.x.toFixed(1)}, ${BOX.y.toFixed(1)}, ${BOX.z.toFixed(1)});
        vec3 corner = uCentre - size * vec3(0.5, 0.42, 0.5);
        vec3 p = corner + mod(petalPath(aSeed, uWindTime) - corner, size);
        // A petal is so light that it takes up the gust in about 0.15 s, and warm gusts lift it.
        vec3 gustWind = valleyWind(p, uWindTime - 0.15);
        float gust = valleyGust(p.xz, uWindTime - 0.15);
        p += (gustWind - vec3(uWindDir.x, 0.0, uWindDir.y) * 1.6) * vec3(0.42, 0.5, 0.42);
        p.y += gust * 0.45;
        // Glide and rock: the petal slides to one side, stalls and slides back.
        float rate = 9.4 + 12.0 * fract(aSeed.w * 13.7);
        float rock = sin(uWindTime * rate * 0.55 + aSeed.x * 40.0);
        vec2 glide = vec2(cos(aSeed.y * 6.283), sin(aSeed.y * 6.283));
        p.xz += glide * rock * 0.085;
        p.y -= abs(rock) * 0.03;
        float shiver = sin(uWindTime * (34.0 + 50.0 * aSeed.z) + aSeed.x * 90.0);
        vec3 axis = normalize(vec3(-glide.y, 0.15, glide.x));
        float heading = uWindTime * (0.8 + 2.2 * aSeed.z) * (aSeed.w > 0.5 ? 1.0 : -1.0);
        mat3 turn = about(vec3(0.0, 1.0, 0.0), heading) * about(axis, cos(uWindTime * rate * 0.55 + aSeed.x * 40.0) * (0.45 + 0.42 * aSeed.w) + shiver * 0.07 + 1.35 + gust * 0.5);
        // Petals thin out at the rim of the box and vanish where they touch ground or water.
        vec3 rim = abs(p - uCentre) / (size * 0.5);
        float shown = 1.0 - smoothstep(0.8, 1.0, max(rim.x, rim.z));
        shown *= smoothstep(0.02, 0.12, p.y - max(terrainAt(p.xz), -0.35));
        shown *= smoothstep(0.25, 0.7, distance(p, cameraPosition));
        vec3 local = turn * position * 0.0225 * (0.8 + 0.4 * aSeed.y) * shown;
        vW = p + local; vN = turn * normal; vUv = uv;
        vGlow = lanternGlow(p, vN, 0.7);
        gl_Position = projectionMatrix * viewMatrix * vec4(vW, 1.0);
      }`,
    fragmentShader,
  })));
  falling.frustumCulled = false;
  falling.name = 'FallingPetals';
  falling.layers.set(1);

  // Petals that already came down: on the steps, the moss and the bridge.
  const rest = new THREE.InstancedBufferGeometry();
  const low = petalShape(3, 2);
  rest.index = low.index;
  for (const name of Object.keys(low.attributes)) rest.setAttribute(name, low.attributes[name]);
  const place = [];
  const turn = [];
  for (let i = 0; i < fallen; i++) {
    const { x, y, z } = scatter(next);
    place.push(x, y + 0.004, z, 0.8 + next() * 0.45);
    turn.push((next() - 0.5) * 0.7 - Math.PI / 2 + (next() < 0.3 ? Math.PI : 0), next() * 6.283);
  }
  rest.setAttribute('aRest', new THREE.InstancedBufferAttribute(new Float32Array(place), 4));
  rest.setAttribute('aLie', new THREE.InstancedBufferAttribute(new Float32Array(turn), 2));
  rest.instanceCount = fallen;
  const resting = withDiagnostics(new THREE.Mesh(rest, new THREE.ShaderMaterial({
    name: 'FallenPetals',
    side: THREE.DoubleSide,
    uniforms: { ...glowUniforms },
    vertexShader: /* glsl */`
      attribute vec4 aRest; attribute vec2 aLie;
      varying vec3 vN; varying vec3 vW; varying vec2 vUv; varying vec3 vGlow;
      ${GLOW_GLSL}
      void main() {
        float a = aLie.x; float b = aLie.y;
        mat3 tip = mat3(1.0, 0.0, 0.0, 0.0, cos(a), sin(a), 0.0, -sin(a), cos(a));
        mat3 turn = mat3(cos(b), 0.0, -sin(b), 0.0, 1.0, 0.0, sin(b), 0.0, cos(b)) * tip;
        vec3 p = aRest.xyz + turn * position * vec3(1.0, 1.0, 0.6) * 0.0215 * aRest.w;
        vW = p; vN = turn * normal; vUv = uv;
        vGlow = lanternGlow(p, vN, 0.7);
        gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
      }`,
    fragmentShader,
  })));
  resting.frustumCulled = false;
  resting.name = 'FallenPetals';
  resting.layers.set(1); // too small to matter in the river's mirror
  group.add(falling, resting);

  return {
    group,
    update(camera) { falling.material.uniforms.uCentre.value.copy(camera.position); },
    /** Where the first n petals are and the wind that moves them there, for the coherence check. */
    sample(t, n, centre) {
      const size = [BOX.x, BOX.y, BOX.z];
      const corner = [centre.x - size[0] * 0.5, centre.y - size[1] * 0.42, centre.z - size[2] * 0.5];
      return seeds.slice(0, n).map((s) => {
        const raw = [s[0] * size[0] + wind.dirX * DRIFT * t, s[1] * size[1] - (0.75 + 0.35 * s[3]) * t, s[2] * size[2] + wind.dirZ * DRIFT * t];
        const p = raw.map((v, i) => corner[i] + ((((v - corner[i]) % size[i]) + size[i]) % size[i]));
        const w = wind.sampleWind(...p, t - 0.15, {});
        return { x: p[0] + (w.x - wind.dirX * 1.6) * 0.42, y: p[1] + w.y * 0.5 + wind.getGustStrength(p[0], p[2], t - 0.15) * 0.45, z: p[2] + (w.z - wind.dirZ * 1.6) * 0.42, wind: w, at: { x: p[0], y: p[1], z: p[2] }, lag: 0.15 };
      });
    },
  };
}
