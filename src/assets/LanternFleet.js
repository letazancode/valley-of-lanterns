import * as THREE from 'three';
import { random } from './geometry.js';
import { DIAGNOSTIC_GLSL, FLICKER_GLSL, SKY_GLSL, glsl, seen, withDiagnostics } from '../shaders/Atmosphere.js';
import { WIND_GLSL } from '../world/WindField.js';
import { WATER_Y, terrainHeight } from '../world/layout.js';
import { AIR_PATH_GLSL, CEILING_RANGE, CHARACTER_GLSL, CLIMB_RANGE, RISEN_GLSL, VEER, airPath } from './MassAscentVista.js';

/**
 * Rising sky lanterns near the visitor, with full paper detail. Each flight is a pure function of its launch and the clock,
 * so the fleet costs no CPU time and any moment can be drawn again. The air is the airPath of MassAscentVista: the same layers,
 * the same fan, thermal and eddies, and the same live gust. A near lantern and a far lantern in one place go the same way.
 */
export const LIFE = 176; // seconds from one launch of a lantern to its next
const BURN = [118, 152]; // seconds that its wax pad lasts
const WAKE = { first: 0.12, last: 0.6, reach: 185 }; // ascent phase: the beach beside the bridge answers first and the far water last

const [CEILING_MIDDLE, CEILING_SWING] = [(CEILING_RANGE[0] + CEILING_RANGE[1]) / 2, (CEILING_RANGE[1] - CEILING_RANGE[0]) / 2];

const FLIGHT_GLSL = /* glsl */`
${AIR_PATH_GLSL}
// aLaunch: place. aFlight: clock offset, climb speed, burst number, place in the burst (-1 to 1). Returns place, and age in w.
vec4 fleetFlight(vec3 launch, vec4 flight, float t) {
  float age = mod(t + flight.x, ${LIFE.toFixed(1)});
  float group = flight.z;
  float self = flight.w;
  vec3 own = vec3(0.45 * sin(group * 4.7) + 0.4 * self,
    0.45 * sin(group * 2.4) + 0.4 * sin(self * 7.1 + group),
    0.45 * cos(group * 2.4) + 0.4 * cos(self * 5.3 - group));
  float ceiling = ${CEILING_MIDDLE.toFixed(1)} + ${CEILING_SWING.toFixed(1)} * sin(group * 3.1 + self * 4.0);
  vec3 path = airPath(launch, age, flight.y, ceiling, ${VEER.toFixed(1)}, vec2(sin(group * 1.7), sin(group * 2.9)), own, t);
  vec3 p = launch + path;
  vec3 wind = valleyWind(p, t);
  p += wind * vec3(0.85, 0.35, 0.85) * smoothstep(0.0, 9.0, path.y);
  return vec4(p, age);
}
`;

/** The same flight on the CPU, for tests and sound. filament: the burst number. spread: the place in the burst. */
export function fleetFlight(item, t, field) {
  const { x, y, z, clock, climb, filament: group, spread: self } = item;
  const age = (((t + clock) % LIFE) + LIFE) % LIFE;
  const own = [
    0.45 * Math.sin(group * 4.7) + 0.4 * self,
    0.45 * Math.sin(group * 2.4) + 0.4 * Math.sin(self * 7.1 + group),
    0.45 * Math.cos(group * 2.4) + 0.4 * Math.cos(self * 5.3 - group),
  ];
  const path = airPath(field, item, age, climb, CEILING_MIDDLE + CEILING_SWING * Math.sin(group * 3.1 + self * 4), VEER, [Math.sin(group * 1.7), Math.sin(group * 2.9)], own, t);
  const p = { x: x + path.x, y: y + path.y, z: z + path.z };
  const wind = field.sampleWind(p.x, p.y, p.z, t, {});
  const ease = Math.min(1, path.y / 9) ** 2 * (3 - 2 * Math.min(1, path.y / 9));
  return { x: p.x + wind.x * 0.85 * ease, y: p.y + wind.y * 0.35 * ease, z: p.z + wind.z * 0.85 * ease, age, wind, at: p };
}
export { FLIGHT_GLSL };

/** Where people gather to light lanterns: the river beach, both shores of the basin, boats and the shrine hollow. */
export const LAUNCH_SITES = [
  { x: 11.5, z: -36.5, share: 0.13, r: 2.6, bursts: 3 },
  { x: 11, z: -57, share: 0.15, r: 4, bursts: 4 },
  { x: 43, z: -74, share: 0.12, r: 5, bursts: 3 },
  { x: 6, z: -88, share: 0.16, r: 6, bursts: 4 },
  { x: -22, z: -63, share: 0.09, r: 4, bursts: 2 },
  { x: 17, z: -122, share: 0.14, r: 9, bursts: 4 },
  { x: -18, z: -152, share: 0.1, r: 9, bursts: 3 },
  { x: 24, z: -196, share: 0.11, r: 12, bursts: 3 },
];

function plan(count, seed = 88) {
  const next = random(seed);
  const spare = () => next() + next() - 1; // -1 to 1, mostly near 0
  const items = [];
  let group = 0;
  LAUNCH_SITES.forEach((site) => {
    const total = Math.round(count * site.share);
    const far = Math.min(1, Math.max(0, Math.hypot(site.x, site.z + 18) - 20) / WAKE.reach);
    let left = total;
    for (let b = 0; b < site.bursts; b++, group++) {
      // Friends stand together and let go within some seconds. Then the beach is quiet until the next group is ready.
      const size = b === site.bursts - 1 ? left : Math.min(left, Math.round((total / site.bursts) * (0.7 + next() * 0.6)));
      left -= size;
      const a = (b / site.bursts) * 6.283 + next();
      const [x, z] = [site.x + Math.cos(a) * site.r, site.z + Math.sin(a) * site.r];
      const time = (((group * 0.618034) % 1) + (next() - 0.5) * 0.04) * LIFE;
      const climb = spare() * 0.45; // a logarithm, as in MassAscentVista
      const wake = WAKE.first + (WAKE.last - WAKE.first) * far + b * 0.03;
      for (let i = 0; i < size; i++) {
        const alone = next() < 0.15; // some leave between the groups, and fly their own way
        items.push({
          x: x + spare() * 2.6, z: z + spare() * 2.6, y: 0,
          clock: alone ? next() * LIFE : (time + spare() * 7 + LIFE) % LIFE,
          climb: Math.min(CLIMB_RANGE[1], Math.max(CLIMB_RANGE[0], 1.04 * Math.exp(alone ? spare() * 0.9 : climb + spare() * 0.45))),
          filament: alone ? group + 0.2 + next() * 0.6 : group, spread: spare(), size: 0.88 + next() * 0.28, seed: next() * 40, wake,
          burn: BURN[0] + next() * (BURN[1] - BURN[0]),
        });
      }
    }
  });
  for (const item of items) item.y = Math.max(terrainHeight(item.x, item.z), WATER_Y) + 0.95;
  return items.slice(0, count);
}

/** A tapered oval bag, open at the foot, one unit = one metre. */
function bag(around, up) {
  const profile = [[0.19, 0], [0.215, 0.11], [0.25, 0.28], [0.27, 0.47], [0.256, 0.63], [0.2, 0.76], [0.11, 0.83], [0.0, 0.85]];
  const curve = new THREE.SplineCurve(profile.map(([r, y]) => new THREE.Vector2(r, y)));
  return new THREE.LatheGeometry(curve.getSpacedPoints(up).map((p) => new THREE.Vector2(Math.max(0, p.x), p.y)), around);
}

/**
 * count sets the size of the fleet. Bands hold the mesh detail for launch sites near, middle and far from the route,
 * because a lantern drifts away from the visitor and never comes nearer than its site.
 */
export function createLanternFleet({ count, wind, washi }) {
  const group = new THREE.Group();
  group.name = 'LanternFleet';
  const items = plan(count);
  const bands = [
    { reach: 50, around: 18, up: 10 },
    { reach: 105, around: 12, up: 8 },
    { reach: Infinity, around: 10, up: 6 },
  ];
  const distance = (item) => Math.hypot(item.x, item.z + 18);
  const uniforms = { ...wind.uniforms, uPixel: { value: 0.0011 }, uAscentPhase: { value: 1 }, uMasks: { value: washi.translucencyMap } };
  const geometryFor = (shape, list) => {
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.index = shape.index;
    for (const name of ['position', 'normal', 'uv']) geometry.setAttribute(name, shape.attributes[name]);
    geometry.instanceCount = list.length;
    const put = (name, size, read) => geometry.setAttribute(name, new THREE.InstancedBufferAttribute(new Float32Array(list.flatMap(read)), size));
    put('aLaunch', 3, (i) => [i.x, i.y, i.z]);
    put('aFlight', 4, (i) => [i.clock, i.climb, i.filament, i.spread]);
    put('aLook', 4, (i) => [i.size, i.seed, i.wake, i.burn]);
    return geometry;
  };
  const head = /* glsl */`
    attribute vec3 aLaunch; attribute vec4 aFlight; attribute vec4 aLook; // aLook: size, random 0 to 40, wake phase, burn time
    uniform float uPixel; uniform float uAscentPhase;
    ${WIND_GLSL}
    ${FLIGHT_GLSL}
    ${FLICKER_GLSL}
    ${RISEN_GLSL}
    ${CHARACTER_GLSL}
    float burning(float age) { return smoothstep(0.2, 3.2, age) * (1.0 - smoothstep(0.82, 0.99, age / aLook.w)); }
    // The stream grows from its beach: the lowest show first and its head climbs.
    float risen(float age) { return risenAt(uAscentPhase, aLook.z, age / aLook.w + 0.1 * fract(aLook.y)); }
  `;
  const paper = new THREE.ShaderMaterial({
    name: 'FleetPaper',
    side: THREE.DoubleSide,
    uniforms,
    vertexShader: /* glsl */`
      ${head}
      varying vec3 vN; varying vec3 vW; varying vec2 vUv; varying vec3 vState; varying float vFar; varying vec3 vWarmth;
      void main() {
        vec4 flight = fleetFlight(aLaunch, aFlight, uWindTime);
        float age = flight.w;
        float gust = valleyGust(flight.xz, uWindTime);
        // The bag swings under its own lift: about 5 degrees each way in 1.8 s, and leans with the wind.
        float beat = uWindTime * 3.49 + aLook.y * 5.0;
        vec3 wind = valleyWind(flight.xyz, uWindTime);
        float swing = 0.055 + 0.04 * gust;
        float lean = 0.010 + 0.010 * gust;
        float ax = sin(beat) * swing + wind.z * lean;
        float az = sin(beat * 0.93 + 1.4) * swing - wind.x * lean;
        float ay = uWindTime * (0.07 + 0.13 * fract(aLook.y * 3.7)) * (fract(aLook.y * 1.9) > 0.5 ? 1.0 : -1.0) + aLook.y;
        mat3 turnY = mat3(cos(ay), 0.0, -sin(ay), 0.0, 1.0, 0.0, sin(ay), 0.0, cos(ay));
        mat3 turnX = mat3(1.0, 0.0, 0.0, 0.0, cos(ax), sin(ax), 0.0, -sin(ax), cos(ax));
        mat3 turnZ = mat3(cos(az), sin(az), 0.0, -sin(az), cos(az), 0.0, 0.0, 0.0, 1.0);
        mat3 turn = turnZ * turnX * turnY;
        float gap = distance(flight.xyz, cameraPosition);
        float size = aLook.x * mix(0.35, 1.0, smoothstep(0.0, 2.6, age)) * (1.0 - smoothstep(0.98, 1.0, age / aLook.w)) * risen(age);
        if (size < 0.02) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
        // Under about two pixels a lantern would sparkle in and out. Hold its size and dim it by the same amount.
        float grown = max(1.0, 2.1 * uPixel * gap / 0.54);
        vec3 p = flight.xyz + turn * (position * vec3(1.0, 0.98 + 0.22 * fract(aLook.y * 2.93), 1.0) - vec3(0.0, 0.3, 0.0)) * size * grown;
        vN = turn * normal; vW = p; vUv = uv;
        float power = powerOf(aLook.y / 40.0) * min(1.0, 230.0 / gap); // as in MassAscentVista
        vState = vec3(burning(age) * flicker(uWindTime, aLook.y) * power, 1.0 / pow(grown, 1.5), aLook.y);
        vWarmth = warmthOf(aLook.y / 40.0) * emberOf(age / aLook.w);
        vFar = smoothstep(35.0, 160.0, gap);
        gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
      }`,
    fragmentShader: /* glsl */`
      uniform sampler2D uMasks;
      varying vec3 vN; varying vec3 vW; varying vec2 vUv; varying vec3 vState; varying float vFar; varying vec3 vWarmth;
      ${SKY_GLSL}
      ${DIAGNOSTIC_GLSL}
      void main() {
        vec3 n = normalize(vN) * (gl_FrontFacing ? 1.0 : -1.0);
        vec3 eye = normalize(cameraPosition - vW);
        float up = vUv.y;
        float facing = clamp(dot(n, eye), 0.0, 1.0);
        float q = fract(vUv.x * 6.0);
        float seam = 1.0 - smoothstep(0.02, 0.05, min(q, 1.0 - q));
        vec4 sheet = texture2D(uMasks, vUv * vec2(2.0, 1.0) + vState.z);
        float light = 0.96 * exp(-up * up * 3.4) + 0.24;
        light *= mix(1.0, 0.68, seam * (1.0 - vFar)) * (0.86 + 0.28 * sheet.b) * (1.0 - sheet.g * 0.22 * (1.0 - vFar));
        vec3 warmth = mix(${glsl(seen('#f3a848'))}, ${glsl(seen('#d2823f'))}, smoothstep(0.2, 0.95, up));
        vec3 color = warmth * light * (0.72 + 0.28 * facing);
        if (!gl_FrontFacing) color = ${glsl(seen('#f6be70'))} * (1.5 + 2.2 * (1.0 - smoothstep(0.0, 0.3, up))); // looking up into the bag
        // A distant lantern is one point of flame light. Only then may it glow past the bloom threshold.
        color *= mix(1.0, 1.35, vFar) * vState.y;
        color *= vState.x * vWarmth;
        color += skyAmbient(n) * 0.36;
        gl_FragColor = vec4(diagnose(applyHaze(color, vW, cameraPosition), n), 1.0);
      }`,
  });
  const flightVariants = [];
  bands.forEach(({ reach, around, up }, i) => {
    const low = i ? bands[i - 1].reach : 0;
    const list = items.filter((item) => distance(item) >= low && distance(item) < reach);
    if (!list.length) return;
    const mesh = withDiagnostics(new THREE.Mesh(geometryFor(bag(around, up), list), paper));
    mesh.frustumCulled = false;
    mesh.name = `Lanterns${i}`;
    group.add(mesh);
    flightVariants.push(list.length);
  });

  // Mie halo: moist air scatters lantern light forward, so far lanterns wear a soft disc that grows with distance.
  const halo = new THREE.Mesh(geometryFor(new THREE.PlaneGeometry(2, 2), items), new THREE.ShaderMaterial({
    name: 'LanternHalo',
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms,
    vertexShader: /* glsl */`
      ${head}
      varying vec2 vQ; varying float vPower; varying vec3 vWarmth;
      void main() {
        vec4 flight = fleetFlight(aLaunch, aFlight, uWindTime);
        float gap = distance(flight.xyz, cameraPosition);
        float radius = 0.85 + gap * 0.011 + smoothstep(200.0, 420.0, gap) * gap * 0.004;
        vec3 toEye = normalize(cameraPosition - flight.xyz);
        vec3 side = normalize(cross(vec3(0.0, 1.0, 0.0), toEye));
        vec3 top = cross(toEye, side);
        vec3 p = flight.xyz + (side * position.x + top * position.y) * radius + toEye * 0.35;
        vQ = position.xy;
        vWarmth = warmthOf(aLook.y / 40.0) * emberOf(flight.w / aLook.w) * powerOf(aLook.y / 40.0);
        // Light falls with the square of distance and the haze between takes more.
        vPower = burning(flight.w) * risen(flight.w) * flicker(uWindTime, aLook.y) * (0.05 + 0.13 * smoothstep(30.0, 260.0, gap)) * exp(-gap * 0.0026);
        // Only the camera of the river mirror stands under the water. There the halo gains strength for the ripples, most over the hillside.
        if (cameraPosition.y < ${(WATER_Y - 0.2).toFixed(3)}) vPower *= mix(1.6, 2.0, smoothstep(6.0, 10.0, aLaunch.y));
        gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
      }`,
    fragmentShader: /* glsl */`
      varying vec2 vQ; varying float vPower; varying vec3 vWarmth;
      void main() {
        float r2 = dot(vQ, vQ);
        if (r2 > 1.0) discard;
        float glow = (1.0 / (1.0 + r2 * 22.0) - 0.0435) * (1.0 - r2);
        gl_FragColor = vec4(vec3(1.0, 0.46, 0.13) * vWarmth * glow * vPower, 1.0);
      }`,
  }));
  halo.frustumCulled = false;
  halo.renderOrder = 7;
  halo.userData.skipDiagnostics = true;
  halo.name = 'LanternHalos';
  group.add(halo);

  return {
    group,
    items,
    bands: flightVariants,
    /** 0 leaves the beaches dark and 1 shows every lantern. */
    setAscentPhase(phase) { uniforms.uAscentPhase.value = Math.min(1, Math.max(0, phase)); },
    /** For the distant size limit: the angle of one pixel. */
    setView(camera, pixels) { uniforms.uPixel.value = (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2)) / pixels; },
    sample: (t, n) => items.slice(0, n).map((item) => fleetFlight(item, t, wind)),
  };
}
