import * as THREE from 'three';
import { DIAGNOSTIC_GLSL, DUSK_DIR, GLOW_GLSL, SKY, SKY_GLSL, glowUniforms, glsl, seen, withDiagnostics } from '../shaders/Atmosphere.js';
import { WIND_GLSL } from './WindField.js';
import { RIVER, WATER_Y, fbm, smooth, terrainHeight } from './layout.js';
import { random } from '../materials/textureSynthesis.js';

/** Objects on this layer are left out of the river's mirror image. */
export const NO_REFLECTION = 1;
/** Meshes on this layer exist only in the river mirror. The main camera does not see them. */
export const ONLY_REFLECTION = 2;

function skyMaterial(forEnvironment) {
  return new THREE.ShaderMaterial({
    name: 'BlueHourSky',
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: !forEnvironment,
    uniforms: { uTime: { value: 0 } },
    defines: forEnvironment ? { FOR_ENVIRONMENT: 1 } : {},
    vertexShader: /* glsl */`
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */`
      uniform float uTime;
      varying vec3 vDir;
      ${SKY_GLSL}
      float hash(vec3 p) { p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yxz + 33.33); return fract((p.x + p.y) * p.z); }
      void main() {
        vec3 dir = normalize(vDir);
        float y = dir.y;
        // Ozone absorbs orange light on the long path at twilight, so the high sky stays a clean deep blue.
        vec3 color = mix(valleyHorizon(dir), ${glsl(SKY.low)}, smoothstep(0.0, 0.11, y));
        color = mix(color, ${glsl(SKY.mid)}, smoothstep(0.07, 0.27, y));
        color = mix(color, ${glsl(SKY.high)}, smoothstep(0.24, 0.56, y));
        color = mix(color, ${glsl(SKY.zenith)}, smoothstep(0.5, 0.95, y));
        // The last dusk stays low in the west.
        float west = max(dot(normalize(dir.xz + 1e-5), vec2(${DUSK_DIR.x.toFixed(4)}, ${DUSK_DIR.z.toFixed(4)})), 0.0);
        float rise = (y - 0.05) / 0.11; // a product, because pow() of a negative number is undefined
        float band = exp(-rise * rise) * pow(west, 3.0);
        color = mix(color, mix(${glsl(SKY.dusk)}, ${glsl(SKY.duskHigh)}, smoothstep(0.03, 0.16, y)), band * 0.72);
      #ifdef FOR_ENVIRONMENT
        // Wet stone and timber at a low angle mirror the pale rim of the sky, so an edge keeps its line inside a shadow.
        float rim = (y - 0.12) / 0.16;
        color *= 1.0 + 0.45 * exp(-rim * rim) * (0.7 + 0.6 * west);
        color = mix(color, vec3(0.015, 0.018, 0.024), smoothstep(0.02, -0.06, y)); // dark ground and trees below
      #else
        // A few faint stars, clear of the haze.
        vec3 cell = floor(dir * 95.0);
        float chance = hash(cell);
        if (chance > 0.982 && y > 0.16) {
          vec3 at = normalize(cell + 0.25 + 0.5 * vec3(hash(cell + 3.1), hash(cell + 7.7), hash(cell + 1.9)));
          float d = distance(at, dir);
          float size = 0.00062 + 0.0005 * hash(cell + 5.0);
          float twinkle = 0.8 + 0.2 * sin(uTime * (1.5 + 3.0 * hash(cell + 2.0)) + chance * 900.0);
          color += vec3(0.72, 0.83, 1.0) * exp(-(d * d) / (size * size)) * 0.42 * pow(hash(cell + 9.0), 2.0) * twinkle * smoothstep(0.16, 0.46, y);
        }
      #endif
        gl_FragColor = vec4(color, 1.0);
      }`,
  });
}

/* ---------- mountain ridges ---------- */

const VALLEY_AZIMUTH = 0.13; // radians to the right of -Z: the open end of the valley
const deg = Math.PI / 180;
const RIDGES = [
  { radius: 180, color: seen('#1a2640'), gap: 15, low: 1.2, high: 11.5, rough: 1.5, seed: 11, trees: 1 },
  { radius: 450, color: seen('#22304e'), gap: 9, low: 2.4, high: 11.5, rough: 1.5, seed: 27, trees: 0.45 },
  { radius: 900, color: seen('#2c3d61'), gap: 3, low: 4.2, high: 11.0, rough: 1.4, seed: 43, trees: 0.14 },
  { radius: 1800, color: seen('#3a4e73'), gap: 0, low: 6.0, high: 10.2, rough: 1.2, seed: 61, trees: 0 },
];

function ridgeMesh({ radius, color, gap, low, high, rough, seed, trees }, index) {
  const columns = 1400;
  const position = [];
  const tone = [];
  const triangles = [];
  for (let i = 0; i <= columns; i++) {
    const azimuth = (i / columns) * Math.PI * 2 - Math.PI;
    let off = azimuth - VALLEY_AZIMUTH;
    if (off > Math.PI) off -= Math.PI * 2;
    if (off < -Math.PI) off += Math.PI * 2;
    // Steep on one side and long on the other, as folded and river-cut ridges are.
    const lean = off > 0 ? 1.35 : 0.82;
    const open = smooth(gap, gap + 42, (Math.abs(off) / deg) * lean);
    const wrap = 0.5 - 0.5 * Math.cos(azimuth); // both ends of the ring meet
    const at = (k) => fbm(seed + azimuth * k, seed * 1.7, 5) * wrap + fbm(seed + (azimuth - Math.PI * 2 * Math.sign(azimuth)) * k, seed * 1.7, 5) * (1 - wrap);
    let elevation = low + (high - low) * open + at(5.2) * rough * 2.4 * (0.35 + open) + at(23) * rough * 0.75;
    if (index === 3) { // one quiet summit stands in the opening
      const p = (off / deg + 7) / 13;
      elevation = Math.max(elevation, 4.4 + 5.2 / (1 + Math.abs(p) ** 1.35 * (p > 0 ? 1.5 : 1)) + at(31) * 0.5);
    }
    if (trees) elevation += (Math.abs(((i * 0.6180339) % 1) - 0.5) * 0.55 + Math.abs(((i * 0.37 + seed) % 1) - 0.5) * 0.35) * trees * (radius < 300 ? 1.5 : 1);
    const x = Math.sin(azimuth) * radius;
    const z = -Math.cos(azimuth) * radius - 10;
    position.push(x, -14, z, x, Math.tan(elevation * deg) * radius + 2, z);
    tone.push(0, 1);
    if (i) { const a = i * 2; triangles.push(a - 2, a, a - 1, a - 1, a, a + 1); }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute('aTop', new THREE.Float32BufferAttribute(tone, 1));
  geometry.setIndex(triangles);
  const mesh = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
    name: `Ridge${radius}`,
    side: THREE.DoubleSide,
    uniforms: { uColor: { value: color }, uRadius: { value: radius }, uLayer: { value: index } },
    vertexShader: /* glsl */`
      attribute float aTop;
      varying float vTop; varying vec3 vW;
      void main() { vTop = aTop; vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: /* glsl */`
      uniform vec3 uColor; uniform float uRadius; uniform float uLayer;
      varying float vTop; varying vec3 vW;
      ${SKY_GLSL}
      ${DIAGNOSTIC_GLSL}
      float h2(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
      float b2(vec2 p) { vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(h2(i), h2(i + vec2(1, 0)), f.x), mix(h2(i + vec2(0, 1)), h2(i + vec2(1, 1)), f.x), f.y); }
      void main() {
        vec3 dir = normalize(vW - cameraPosition);
        float azimuth = atan(dir.x, -dir.z);
        // Spurs run down the slope: broad folds with finer gullies.
        vec2 p = vec2(azimuth * 26.0 + dir.y * 9.0 * sin(azimuth * 7.0 + uLayer), dir.y * 26.0);
        float spur = b2(p) * 0.55 + b2(p * vec2(2.7, 1.8) + 4.0) * 0.3 + b2(p * vec2(7.0, 5.0)) * 0.15;
        vec3 color = uColor * mix(0.74, 1.2, spur);
        // Cold air fills the valley foot, so each ridge pales toward its base.
        float foot = 1.0 - smoothstep(-0.005, 0.05 + 0.035 * uLayer, dir.y - 0.004 * uLayer);
        // Above the cold pool the air is clear, so each crest cuts a clean line against the sky.
        foot *= 1.0 - 0.45 * smoothstep(25.0, 25.0 + uRadius * 0.05, vW.y);
        color = mix(color, valleyAir(vec3(dir.x, 0.02, dir.z)), foot * (0.62 + 0.09 * uLayer));
        gl_FragColor = vec4(diagnose(color, -vec3(dir.x, 0.0, dir.z)), 1.0);
      }`,
  }));
  mesh.name = `Ridge${radius}`;
  mesh.frustumCulled = false;
  mesh.renderOrder = -5 - index;
  return withDiagnostics(mesh);
}

/* ---------- drifting mist ---------- */

/** [z, half width, sheets, metres above the ground, sheet width, sheet height, strength] */
const VEILS = [
  [-3, 15, 4, 1.0, 13, 3.4, 0.2],
  [14, 20, 5, 2.2, 18, 7, 0.24],
  [25, 30, 5, 3.4, 26, 11, 0.3],
];

function mist(vapor, terrainField, warmSources) {
  const next = random(907);
  const items = [];
  const add = (x, y, z, w, h, strength) => items.push({ x, y, z, w, h, strength, seed: next() });
  for (const p of RIVER) { // cold air lies along the water
    if (p.s % 9 > 2.5 || p.z < -150 || p.x < -50) continue;
    const near = Math.hypot(p.x, p.z + 14);
    add(p.x + (next() - 0.5) * p.half, WATER_Y + 0.75 + next() * 0.5, p.z + (next() - 0.5) * p.half, 15 + near * 0.32 + next() * 9, 2.4 + near * 0.05 + next() * 1.4, 0.34 + Math.min(0.3, near * 0.004));
  }
  for (let i = 0; i < 16; i++) { // higher veils cross the gorge farther out
    const z = -52 - i * 9 - next() * 6;
    add(4 + (next() - 0.5) * (50 - z * 0.35), 4 + next() * 13, z, 52 + next() * 60 - z * 0.25, 7 + next() * 8, 0.3 + next() * 0.16);
  }
  // Thin cold veils part the way back into planes: the bridge, the gate and its alley, then the cedar slope behind them.
  for (const [z, half, count, lift, w, h, strength] of VEILS) {
    for (let i = 0; i < count; i++) {
      const x = ((i + 0.5) / count * 2 - 1) * half + (next() - 0.5) * 5;
      const at = z + (next() - 0.5) * 5;
      add(x, terrainHeight(x, at) + lift + next() * 0.8, at, w * (0.85 + next() * 0.4), h * (0.85 + next() * 0.4), strength * (0.85 + next() * 0.3));
    }
  }
  const quad = new THREE.PlaneGeometry(1, 1);
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.index = quad.index;
  geometry.attributes.position = quad.attributes.position;
  geometry.attributes.uv = quad.attributes.uv;
  geometry.instanceCount = items.length;
  items.sort((a, b) => a.z - b.z); // far ones first
  geometry.setAttribute('aPlace', new THREE.InstancedBufferAttribute(new Float32Array(items.flatMap((m) => [m.x, m.y, m.z, m.seed])), 4));
  geometry.setAttribute('aSize', new THREE.InstancedBufferAttribute(new Float32Array(items.flatMap((m) => [m.w, m.h, m.strength])), 3));
  const mesh = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
    name: 'ValleyMist',
    transparent: true,
    depthWrite: false,
    uniforms: {
      ...glowUniforms, ...terrainField.uniforms, uVapor: { value: vapor.map }, uWarm: { value: warmSources },
    },
    vertexShader: /* glsl */`
      attribute vec4 aPlace; attribute vec3 aSize;
      varying vec2 vUv; varying vec3 vW; varying vec3 vSpec;
      ${WIND_GLSL}
      void main() {
        vec3 c = aPlace.xyz;
        c += valleyWind(c, uWindTime) * vec3(0.5, 0.12, 0.5);
        vec3 toEye = cameraPosition - c;
        vec3 side = normalize(vec3(toEye.z, 0.0, -toEye.x) + 1e-4);
        float breathe = 1.0 + 0.12 * sin(uWindTime * 0.19 + aPlace.w * 40.0);
        vec3 p = c + side * position.x * aSize.x + vec3(0.0, position.y * aSize.y * breathe, 0.0);
        vUv = uv; vW = p; vSpec = vec3(aSize.z, aPlace.w, aSize.x);
        gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
      }`,
    fragmentShader: /* glsl */`
      varying vec2 vUv; varying vec3 vW; varying vec3 vSpec;
      uniform sampler2D uVapor;
      uniform vec4 uWarm[4];
      ${WIND_GLSL}
      ${SKY_GLSL}
      ${GLOW_GLSL}
      ${terrainField.glsl}
      void main() {
        vec2 q = clamp(vUv, 0.0, 1.0) * 2.0 - 1.0; // at a multisampled edge vUv can lie outside the sheet
        float edge = (1.0 - smoothstep(0.35, 1.0, abs(q.x))) * smoothstep(-1.0, -0.45, q.y) * (1.0 - smoothstep(-0.1, 1.0, q.y));
        // Billows are fixed to the valley and slide downwind, so neighbouring sheets agree.
        vec2 flow = uWindDir * uWindTime;
        vec2 p = vec2(dot(vW.xz, vec2(0.83, 0.56)) - dot(flow, vec2(0.83, 0.56)) * 0.42, vW.y * 1.9 - uWindTime * 0.05);
        vec4 a = texture2D(uVapor, p * 0.028 + vSpec.y);
        vec4 b = texture2D(uVapor, p * 0.071 - vec2(uWindTime * 0.004, 0.0) + vSpec.y * 3.0);
        float body = smoothstep(0.34, 0.86, a.r * 0.62 + b.g * 0.42 + b.b * 0.1);
        float eyeGap = distance(vW, cameraPosition);
        float alpha = edge * body * vSpec.x * smoothstep(2.5, 13.0, eyeGap);
        alpha *= smoothstep(0.0, 1.1, vW.y - max(terrainAt(vW.xz), ${WATER_Y.toFixed(2)}));
        alpha *= 1.0 - 0.85 * smoothstep(20.0, 34.0, vW.y); // thick along the gorge to 22 m, then thin before the ridges
        alpha *= mix(1.0, 0.75, smoothstep(26.0, 34.0, -vW.z)); // thinner over the basin, so the far lanterns and the pagoda hill read through it
        if (alpha < 0.003) discard;
        vec3 dir = normalize(vW - cameraPosition);
        vec3 color = valleyAir(dir) * 1.02 + skyAmbient(vec3(0.0, 1.0, 0.0)) * 0.1;
        // Lantern light scatters forward in the drops: warmest when the lantern is behind the mist.
        // Only a little, or the cold air over the river turns to brown smoke.
        color += lanternGlow(vW, dir, 1.0) * vec3(1.0, 0.78, 0.58) * 0.18;
        for (int i = 0; i < 4; i++) {
          vec3 d = uWarm[i].xyz - vW;
          float r2 = dot(d, d);
          color += ${glsl(seen('#d6904d'))} * uWarm[i].w * (0.4 + 0.6 * pow(max(dot(dir, normalize(d)), 0.0), 3.0)) * 90.0 / (r2 + 160.0);
        }
        gl_FragColor = vec4(color, alpha);
      }`,
  }));
  mesh.name = 'ValleyMist';
  mesh.frustumCulled = false;
  mesh.renderOrder = 6;
  mesh.userData.skipDiagnostics = true;
  mesh.layers.set(NO_REFLECTION);
  return mesh;
}

/**
 * Blue-hour fill. sky: strength of the wrap. slate: how far its blue leans to grey, because #6b8fd4 alone turns granite to ink.
 * bounce: light from below, against the plain ground colour. west: the last glow.
 */
const FILL = { sky: 0.66, slate: 0.35, bounce: 2.4, west: 0.42 };

export function createAtmosphere(engine, { textures, wind, terrainField, warmSources }) {
  const { scene, renderer } = engine;

  const dome = new THREE.Mesh(new THREE.SphereGeometry(2200, 48, 32), skyMaterial(false));
  dome.renderOrder = -10;
  engine.setSky(dome);
  engine.setAtmosphere({ background: 0x000000, fogColor: 0x000000, fogDensity: 1 }); // the haze functions set colour and depth

  // Skylight for reflections on wet stone, bronze and tile.
  const captured = new THREE.Scene();
  captured.add(new THREE.Mesh(new THREE.SphereGeometry(40, 48, 32), skyMaterial(true)));
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(captured, 0.02, 1, 100).texture;
  scene.environmentIntensity = 1.2;
  pmrem.dispose();

  const group = new THREE.Group();
  group.name = 'Atmosphere';
  // The sky wraps every shadow: slate blue from above, and what wet stone and water send back from below.
  // A shaded grey stone then stands two to three stops under the horizon, dark but with its grain in sight.
  const hemisphere = new THREE.HemisphereLight('#6b8fd4', '#2a303c', Math.PI * FILL.sky);
  const { color, groundColor } = hemisphere;
  const grey = color.r * 0.2126 + color.g * 0.7152 + color.b * 0.0722;
  color.lerp(new THREE.Color(grey, grey, grey), FILL.slate);
  groundColor.multiplyScalar(FILL.bounce);

  // Open sky above the river gap: soft, cold and from high on the dusk side. It grounds every object with a shadow.
  const skylight = new THREE.DirectionalLight(new THREE.Color(0.42, 0.56, 1), 0.42);
  skylight.position.set(-14, 46, -2);
  skylight.target.position.set(0, 0, -13);
  skylight.castShadow = true;
  const { camera } = skylight.shadow;
  camera.left = -24; camera.right = 24; camera.top = 26; camera.bottom = -26; camera.near = 4; camera.far = 90;
  skylight.shadow.bias = -0.0012;
  skylight.shadow.normalBias = 0.05;
  skylight.shadow.radius = 6;
  skylight.shadow.intensity = 0.9;
  // What is left of the west: a pale glow as wide as the valley mouth, 18 degrees up. It grazes planks and steps and models the
  // faces that look back to the shrine. So wide a glow throws no shadow that an eye can find, so it has no shadow map.
  const west = new THREE.DirectionalLight('#8ca4d8', FILL.west);
  west.position.copy(DUSK_DIR).multiplyScalar(60 * Math.cos(18 * deg)).setY(60 * Math.sin(18 * deg));
  group.add(hemisphere, skylight, skylight.target, west, west.target);

  group.add(...RIDGES.map(ridgeMesh));
  const veil = mist(textures.get('vapor'), terrainField, warmSources);
  Object.assign(veil.material.uniforms, wind.uniforms);
  group.add(veil);
  scene.add(group);

  return {
    group, dome, skylight, mist: veil,
    update(time) { dome.material.uniforms.uTime.value = time; },
    /** The mist over the launch beaches turns warm as their lanterns go up. */
    setAscentPhase(phase) { for (const source of warmSources) source.w = 0.12 + 0.88 * phase; },
  };
}
