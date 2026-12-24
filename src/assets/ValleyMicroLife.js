import * as THREE from 'three';
import { random } from './geometry.js';
import { GLOW_GLSL, MAX_GLOWS, SKY_GLSL, glowUniforms as valleyGlows, glsl, seen } from '../shaders/Atmosphere.js';
import { WIND_GLSL, WindField } from '../world/WindField.js';
import { NO_REFLECTION } from '../world/ValleyAtmosphere.js';
import { BRIDGE, HERO, LANDING_Y, RIVER, TRAIL_Y, riverAt, routeDistance, terrainHeight } from '../world/layout.js';

/**
 * The small life of the valley before the ascent: warm motes above the lanterns, Genji fireflies on the banks and thin
 * mist on the cold water. Three draw calls and no scene lights. The GPU moves everything from uWindTime alone, so a held
 * time gives the same picture again and one gust bends the motes, the fireflies, the mist and the hero lantern together.
 */
const COUNTS = {
  high: { embers: 180, fireflies: 54, mistWisps: 42 },
  medium: { embers: 90, fireflies: 28, mistWisps: 24 },
};
const GOLDEN = 0.6180339887;
const NEAR_REACH = 62; // metres from the bridge. ValleyMist covers the river beyond it
const LEVEL_FROM = -26; // upstream of this x the water drops over ledges
const COURSE_STEP = 0.5; // metres between two texels of the course
const SOLID_STEP = 0.4; // metres between two texels of the solid-height map
const HERO_RIM = TRAIL_Y + 1.12; // the paper is 0.27 m in radius and closes at 1.93 m
/** Metres that a mote can climb before it is cold. Over this it would hang as an orange spot in the quiet sky, where only the festival may glow. */
const EMBER_REACH = 1;
/** The hero lantern hangs at the height of the eyes, so its motes go out beside the paper and not over its crown. */
const HERO_REACH = 0.46;
const FIREFLY_ROAM = 1.1; // metres: the wander and the push of a strong gust

const linear = (hex) => glsl(new THREE.Color(hex));
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const n = (value) => value.toFixed(4);

/** Adds light and leaves the alpha of the picture alone. */
const ADDITIVE = {
  transparent: true,
  depthWrite: false,
  blending: THREE.CustomBlending,
  blendSrc: THREE.OneFactor,
  blendDst: THREE.OneFactor,
  blendSrcAlpha: THREE.ZeroFactor,
  blendDstAlpha: THREE.OneFactor,
};

const HASH_GLSL = /* glsl */`
  float hash11(float p) { p = fract(p * 0.1031); p *= p + 33.33; p *= p + p; return fract(p); }
`;

/** A facing quad for a point of light. A spark never gets thinner than about a pixel, so it dims with distance and does not flicker. */
const SPARK_GLSL = /* glsl */`
  uniform float uViewHeight;
  float pixelAt(float eyeGap) { return 2.0 * eyeGap / (projectionMatrix[1][1] * uViewHeight); }
  vec4 facing(vec3 centre, vec2 corner, float halfSize) {
    vec4 eye = viewMatrix * vec4(centre, 1.0);
    eye.xy += corner * halfSize;
    return projectionMatrix * eye;
  }
`;

/* ---------- warm motes above the lanterns ---------- */

const EMBER_VERTEX = /* glsl */`
  attribute vec4 aSeed; attribute vec2 aRing; // the radius of the ring that the mote leaves, and how high it can climb
  varying vec2 vAt; varying vec3 vLight;
  ${WIND_GLSL}
  ${SKY_GLSL}
  ${HASH_GLSL}
  ${SPARK_GLSL}
  void main() {
    float t = uWindTime;
    float life = 2.6 + 2.2 * aSeed.x;
    float turn = t / life + aSeed.y;
    float cycle = floor(turn);
    float share = turn - cycle;
    float age = share * life;
    float chance = hash11(cycle * 7.31 + aSeed.z * 413.0);

    // Hot air leaves the lantern fast and slows as it cools: 0.75 metres per second down to almost nothing at its reach.
    float top = aRing.y;
    float speed = 0.42 + 0.33 * aSeed.w;
    float rise = top * (1.0 - exp(-speed * (0.6 * age + 0.6 * (1.0 - exp(-age / 1.5))) / top));
    float angle = 6.2832 * (chance + aSeed.z);
    // The plume draws in above a crown, then opens. A wide ring is a roof edge, and its plume stays clear of the roof.
    float neck = mix(0.45, 0.95, smoothstep(0.24, 0.3, aRing.x));
    float ring = aRing.x * mix(1.0, neck, smoothstep(0.1, 0.9, rise)) + 0.07 * rise;
    vec3 p = instanceMatrix[3].xyz + vec3(cos(angle) * ring, rise, sin(angle) * ring);

    // Near the lantern the plume holds the mote. The longer it rises, the more of the gust it takes up, but it goes out before it can leave the lamp.
    vec3 wind = valleyWind(p, t);
    float carry = 0.13 * (1.0 - exp(-0.5 * age * smoothstep(0.0, 1.6, age)));
    p += wind * vec3(carry, carry * 0.4, carry);
    float spin = angle + t * (1.1 + 1.5 * aSeed.w) * (aSeed.x > 0.5 ? 1.0 : -1.0);
    p += vec3(cos(spin), 0.35 * sin(spin * 1.7), sin(spin)) * (0.012 + 0.014 * age) * (0.6 + 0.3 * length(wind));
    float climbed = (p.y - instanceMatrix[3].y) / top; // 1 where the mote is cold

    float gap = distance(p, cameraPosition);
    float size = 0.0019 + 0.0019 * chance; // metres, the soft radius of the mote
    float drawn = max(size, 0.85 * pixelAt(gap));
    float shown = smoothstep(0.0, 0.16, share) * (1.0 - smoothstep(0.45, 1.0, share)) * (1.0 - smoothstep(0.42, 0.9, climbed));
    shown *= 0.72 + 0.28 * sin(t * (0.9 + aSeed.w) + aSeed.z * 40.0);
    shown *= smoothstep(0.2, 0.75, gap) * (1.0 - smoothstep(26.0, 42.0, gap)) * size / drawn;
    float cooled = max(smoothstep(0.1, 0.8, share), smoothstep(0.1, 0.6, climbed));
    vec3 color = mix(${linear('#ffaa48')}, ${linear('#ff6e24')}, smoothstep(0.0, 0.6, cooled));
    color = mix(color, ${linear('#8c2c10')}, smoothstep(0.5, 1.0, cooled)); // a dull red before it goes out
    vLight = color * shown * 1.25 * (1.0 - valleyHaze(cameraPosition, p));
    vAt = position.xy * 3.0;
    gl_Position = facing(p, position.xy, drawn * 3.0);
  }
`;

const EMBER_FRAGMENT = /* glsl */`
  varying vec2 vAt; varying vec3 vLight;
  void main() {
    float glow = max(exp(-dot(vAt, vAt)) - 0.00013, 0.0); // zero at the rim of the quad
    gl_FragColor = vec4(vLight * glow, 0.0);
  }
`;

/* ---------- Genji fireflies ---------- */

const FIREFLY_VERTEX = /* glsl */`
  attribute vec4 aSeed;
  uniform float uAscentPhase;
  varying vec2 vAt; varying float vCore; varying float vCoreGain; varying float vLight;
  ${WIND_GLSL}
  ${SKY_GLSL}
  ${GLOW_GLSL}
  ${HASH_GLSL}
  ${SPARK_GLSL}
  const float HALO = 0.17;
  void main() {
    float t = uWindTime;
    vec3 a = aSeed.xyz * 6.2832;
    // Slow loops whose rates never line up, so no path repeats while anyone watches.
    vec3 p = instanceMatrix[3].xyz + vec3(
      0.38 * sin(t * (0.21 + 0.10 * aSeed.y) + a.x) + 0.17 * sin(t * 0.53 + a.z * 2.0),
      0.11 * sin(t * (0.33 + 0.12 * aSeed.z) + a.y) + 0.05 * sin(t * 0.81 + a.x),
      0.38 * sin(t * (0.18 + 0.11 * aSeed.x) + a.z) + 0.17 * sin(t * 0.47 + a.y * 2.0));
    p += valleyWind(p, t) * vec3(0.2, 0.06, 0.2);

    // One breath of light in 3.2 to 5.5 seconds: a soft rise, then a longer fall into the dark.
    float turn = t / (3.2 + 2.3 * aSeed.w) + aSeed.x * 7.0 + aSeed.z;
    float cycle = floor(turn);
    float share = turn - cycle;
    float breath = smoothstep(0.0, 0.36, share) * (1.0 - smoothstep(0.40, 0.94, share));
    breath *= 0.6 + 0.4 * hash11(cycle * 3.77 + aSeed.y * 291.0);

    // Fireflies keep to the dark: they dim beside a lantern and as the sky fills with light.
    float lit = 0.0;
    for (int i = 0; i < ${MAX_GLOWS}; i++) {
      vec3 d = uGlowPos[i] - p;
      lit += dot(uGlowColor[i], vec3(0.2126, 0.7152, 0.0722)) / (dot(d, d) + 0.5);
    }

    float gap = distance(p, cameraPosition);
    float core = max(0.0085, 0.95 * pixelAt(gap));
    float quad = max(HALO, core * 3.0);
    vCoreGain = 0.0085 / core;
    vLight = breath / (1.0 + 1.3 * lit) * (1.0 - 0.35 * uAscentPhase) * smoothstep(0.3, 1.1, gap)
      * (1.0 - smoothstep(48.0, 66.0, gap)) * (1.0 - valleyHaze(cameraPosition, p));
    vAt = position.xy * quad;
    vCore = core;
    gl_Position = facing(p, position.xy, quad);
  }
`;

const FIREFLY_FRAGMENT = /* glsl */`
  varying vec2 vAt; varying float vCore; varying float vCoreGain; varying float vLight;
  void main() {
    float r2 = dot(vAt, vAt);
    float core = exp(-r2 / (vCore * vCore)) * sqrt(vCoreGain);
    float rim = max(1.0 - r2 / (0.17 * 0.17), 0.0);
    float halo = 0.045 * rim * rim / (1.0 + r2 * 900.0);
    vec3 color = mix(${linear('#d4ff78')}, vec3(0.92, 1.0, 0.62), 0.35 * core) * core * 1.15 + ${linear('#a8e83c')} * halo;
    gl_FragColor = vec4(color * vLight, 0.0);
  }
`;

/* ---------- mist on the water ---------- */

const MIST_VERTEX = /* glsl */`
  attribute vec4 aDrift; // where it starts on the course (m), how far it goes (m), how long it lives (s), its lane (-1 to 1)
  attribute vec4 aSeed;  // noise place, strength, start in its life, spare chance
  uniform highp sampler2D uCourse;
  uniform float uCourseCount; uniform float uWaterY; uniform float uAscentPhase;
  uniform float uBridgeAt; // metres along the course to the bridge
  varying vec2 vQ; varying vec2 vLocal; varying vec3 vW; varying vec3 vColor; varying vec2 vSpec;
  ${WIND_GLSL}
  ${SKY_GLSL}
  ${GLOW_GLSL}
  vec4 courseAt(float s) { // x, z, free half width, half width of the river
    float k = clamp(s / ${n(COURSE_STEP)}, 0.0, uCourseCount - 1.001);
    int i = int(k);
    return mix(texelFetch(uCourse, ivec2(i, 0), 0), texelFetch(uCourse, ivec2(i + 1, 0), 0), k - float(i));
  }
  void main() {
    float t = uWindTime;
    float turn = t / aDrift.z + aSeed.z;
    float cycle = floor(turn);
    float share = turn - cycle;
    float s = aDrift.x + aDrift.y * share;
    vec4 here = courseAt(s);
    vec2 along = normalize(courseAt(s + 0.7).xy - courseAt(s - 0.7).xy + 1e-5);
    float lane = aDrift.w * 0.75 * cos(cycle * 2.4 + aSeed.w * 6.2832) + 0.25 * sin(share * 7.0 + aSeed.x * 6.2832);
    vec2 size = vec2(instanceMatrix[0][0], instanceMatrix[1][1]);
    float breathe = 1.0 + 0.07 * sin(t * 0.23 + aSeed.x * 40.0);
    vec3 c = vec3(here.x, uWaterY + 0.15 + size.y * 0.5, here.y);
    c.xz += vec2(-along.y, along.x) * lane * here.z;
    c += valleyWind(c, t) * vec3(0.32, 0.06, 0.32);

    // The sheet faces the eye. From the bridge it lies flat on the river, and from the bank it stands as a low bank of mist.
    vec3 toEye = cameraPosition - c;
    float beside = length(toEye.xz);
    vec3 side = normalize(vec3(toEye.z, 0.0, -toEye.x) + vec3(along.x, 0.0, along.y) * 0.05);
    vec3 up = normalize(cross(toEye, side));
    up *= up.y < 0.0 ? -1.0 : 1.0;
    // It is a ribbon along the stream, so it is long from the side and no wider than the river from the end.
    float width = mix(min(size.x, here.w * 1.7), size.x, abs(dot(side.xz, along)));
    vec3 p = c + side * position.x * width * 0.5 + up * position.y * size.y * 0.5 * breathe;

    vQ = position.xy;
    vLocal = position.xy * vec2(width, size.y) * 0.5;
    vW = p;
    vSpec.x = aSeed.x * 61.0 + cycle * 3.7;
    vSpec.y = aSeed.y * smoothstep(0.0, 0.24, share) * (1.0 - smoothstep(0.7, 1.0, share))
      * smoothstep(0.4, 1.8, beside) * (1.0 - smoothstep(44.0, ${n(NEAR_REACH)}, length(toEye)));

    // Drops send most light onward: the mist is warmest where a lantern stands behind it.
    // The festival hangs over the basin. Upstream and at the bridge no lantern floats, so the mist stays cold mountain vapour there:
    // the sky gives it almost no gold, and a lamp tints it only from about 5 m.
    vec3 dir = normalize(p - cameraPosition);
    float basin = smoothstep(3.0, 13.0, s - uBridgeAt);
    float warm = uAscentPhase * (0.3 + 0.7 * pow(max(dot(dir, normalize(vec3(0.25, 0.3, -1.0))), 0.0), 3.0)) * mix(0.2, 1.0, basin);
    for (int i = 0; i < ${MAX_GLOWS}; i++) {
      vec3 d = uGlowPos[i] - p;
      float r2 = dot(d, d);
      float ahead = max(dot(dir, d) / sqrt(r2 + 1e-4), 0.0);
      warm += dot(uGlowColor[i], vec3(0.2126, 0.7152, 0.0722)) / (r2 + 0.6) * (0.7 + 2.4 * ahead * ahead * ahead) * mix(exp(-r2 / 30.0), 1.0, basin);
    }
    warm *= mix(0.75, 1.0, basin);
    // The mist stays blue-hour vapour. A lamp adds a faint tint, and the cap stops it before red passes green, where the mix turns mauve.
    float gold = (1.0 - exp(-warm * 0.6)) * 0.09;
    vColor = mix(${glsl(seen('#475d80'))}, ${glsl(seen('#d6904d'))} * vec3(1.0, 0.96, 0.84) * 0.72, gold);
    vSpec.y *= mix(1.0, 0.65, basin); // thinner over the calm basin, so the dark troughs and the gold streaks show through
    vColor = mix(vColor, valleyAir(dir), valleyHaze(cameraPosition, p));
    gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
  }
`;

const MIST_FRAGMENT = /* glsl */`
  varying vec2 vQ; varying vec2 vLocal; varying vec3 vW; varying vec3 vColor; varying vec2 vSpec;
  uniform float uWindTime; uniform float uDetail;
  uniform sampler2D uSolid; uniform vec4 uSolidBox;
  float hash21(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
  float noise(vec2 p) {
    vec2 i = floor(p); vec2 f = p - i;
    f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x), mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x), f.y);
  }
  // Metres from the arched deck of the bridge. The mist thins there, so no sheet is cut by the planks.
  float bridgeGap(vec3 p) {
    float dz = p.z - ${n(BRIDGE.zc)};
    float deck = ${n(LANDING_Y + BRIDGE.rise - BRIDGE.radius)} + sqrt(max(${n(BRIDGE.radius ** 2)} - dz * dz, 0.0));
    return length(max(vec3(abs(p.x) - ${n(BRIDGE.width / 2)}, abs(p.y - deck + 0.16) - 0.2, abs(dz) - ${n(BRIDGE.span / 2)}), 0.0));
  }
  void main() {
    // The sheet reaches zero with no slope at its rim, so it has no edge.
    float rim = max(1.0 - dot(vQ, vQ), 0.0);
    float alpha = rim * rim * vSpec.y;
    if (alpha < 0.002) discard;
    alpha *= smoothstep(0.0, 0.55, vW.y - texture2D(uSolid, (vW.xz - uSolidBox.xy) * uSolidBox.zw).r);
    alpha *= smoothstep(0.5, 2.6, distance(vW, cameraPosition));
    alpha *= smoothstep(0.0, 0.5, bridgeGap(vW));
    if (alpha < 0.002) discard;

    // Long soft billows that slide over finer ones.
    vec2 p = vLocal * vec2(0.42, 1.05) + vSpec.x;
    float broad = noise(p - vec2(uWindTime * 0.07, uWindTime * 0.03));
    p = mat2(0.86, 0.5, -0.5, 0.86) * p * 2.1 + (broad - 0.5) * 1.1;
    float body = broad * 0.56 + noise(p + vec2(uWindTime * 0.05, -uWindTime * 0.08)) * 0.29;
    if (uDetail > 0.5) {
      p = mat2(0.8, 0.6, -0.6, 0.8) * p * 2.2 + 7.3;
      body += noise(p - vec2(uWindTime * 0.11, uWindTime * 0.06)) * 0.15;
    } else {
      body += 0.075;
    }
    alpha *= smoothstep(0.26, 0.74, body);
    if (alpha < 0.002) discard;
    gl_FragColor = vec4(vColor, alpha);
  }
`;

/* ---------- places ---------- */

/**
 * Accepts { x, y, z, radius?, weight? } or [x, y, z]. A lamp under a wide roof, such as a stone lantern, needs a radius past its eaves.
 * The hero lantern gets the most motes, because the visitor stands beside it. They slide up past its paper.
 */
function readOrigins(origins) {
  const list = origins?.length ? origins : [{ x: HERO.x, y: HERO_RIM, z: HERO.z }];
  return list.flatMap((o) => {
    const [x, y, z] = Array.isArray(o) ? o : [o.x, o.y, o.z];
    if (![x, y, z].every(Number.isFinite)) throw new Error('ValleyMicroLife: each lantern origin needs x, y and z');
    if (Math.hypot(x - HERO.x, z - HERO.z) >= 0.8) return [{ x, y, z, radius: o.radius ?? 0.2, weight: o.weight ?? 1, reach: EMBER_REACH }];
    return [{ x, y: HERO_RIM, z, radius: 0.4, weight: o.weight ?? 5, reach: HERO_REACH }];
  });
}

/**
 * The level river near the bridge, in even steps from upstream to downstream. points: { x, z, half? , width? , speed? }.
 * width is the clear lane of a float, so the mist keeps to it and passes between the boulders.
 */
function readCourse(points) {
  const near = points.filter((p) => p.x > LEVEL_FROM && Math.hypot(p.x, p.z - BRIDGE.zc) < NEAR_REACH);
  if (near.length < 2) throw new Error('ValleyMicroLife: riverPath has no level water near the bridge');
  const stations = [];
  let left = 0;
  for (let i = 0; i + 1 < near.length; i++) {
    const [a, b] = [near[i], near[i + 1]];
    const length = Math.hypot(b.x - a.x, b.z - a.z);
    for (; left < length; left += COURSE_STEP) {
      const t = left / length;
      const mix = (key, other) => { const from = a[key] ?? other; return from + ((b[key] ?? other) - from) * t; };
      const [x, z] = [mix('x'), mix('z')];
      const river = riverAt(x, z);
      const free = a.width === undefined ? river.half * 0.5 : Math.min(river.half * 0.5, mix('width', a.width) * 0.25);
      stations.push({ x, z, free, river, speed: mix('speed', 0.35) });
    }
    left -= length;
  }
  return stations;
}

/** Picks along the course, most often near the bridge, where the visitor comes close to the water. */
function coursePicker(stations) {
  let total = 0;
  const sums = stations.map(({ x, z }) => (total += 1 / (1 + (Math.hypot(x, z - BRIDGE.zc) / 13) ** 2)));
  return (u) => { const at = sums.findIndex((sum) => sum >= u * total); return at < 0 ? stations.length - 1 : at; };
}

/** Homes on the mossy banks and under the cherries: { x, y, z }, 0.35 to 2.6 m above the ground or the water. */
function fireflyHomes(count, stations, canopies, waterY, next) {
  const pick = coursePicker(stations);
  const floor = (x, z) => Math.max(waterY, terrainHeight(x, z));
  const homes = [];
  for (let tries = 0; homes.length < count; tries++) {
    if (tries > count * 200) throw new Error('ValleyMicroLife: no room for the fireflies on the banks');
    let x;
    let z;
    const shaded = canopies.length > 0 && homes.length % 3 === 2; // one in three lives under a cherry
    if (shaded) {
      const tree = canopies[Math.floor(next() * canopies.length)];
      const [angle, reach] = [next() * Math.PI * 2, 0.8 + next() * 2.4];
      [x, z] = [tree.x + Math.cos(angle) * reach, tree.z + Math.sin(angle) * reach];
    } else {
      const { x: px, z: pz, river } = stations[pick(next())];
      const off = (next() < 0.5 ? -1 : 1) * (river.half - 0.5 + 3.2 * next() ** 1.4) - river.d;
      [x, z] = [px - river.tz * off, pz + river.tx * off];
    }
    // They keep off the walkway and out of the bridge.
    if (routeDistance(x, z) < 0.3 || (Math.abs(x) < BRIDGE.width / 2 + FIREFLY_ROAM && z < BRIDGE.z0 + 1 && z > BRIDGE.z1 - 1)) continue;
    const ground = floor(x, z);
    let top = ground;
    for (let k = 0; k < 8; k++) top = Math.max(top, floor(x + Math.cos(k * 0.7854) * FIREFLY_ROAM, z + Math.sin(k * 0.7854) * FIREFLY_ROAM));
    // 0.25 m of room at each end for the bob and the wind.
    const [low, high] = [top + 0.6, ground + 2.35];
    if (low > high) continue; // too steep
    homes.push({ x, y: low + (high - low) * next() ** 1.6, z });
  }
  return homes;
}

/** The height of banks and boulders round the course. The mist fades above them, so no sheet cuts into the ground. */
function solidMap(stations, obstacles, waterY) {
  const xs = stations.map((s) => s.x);
  const zs = stations.map((s) => s.z);
  const margin = 9;
  const [x0, z0] = [Math.min(...xs) - margin, Math.min(...zs) - margin];
  const width = Math.ceil((Math.max(...xs) + margin - x0) / SOLID_STEP);
  const depth = Math.ceil((Math.max(...zs) + margin - z0) / SOLID_STEP);
  const heights = new Float32Array(width * depth);
  for (let j = 0; j < depth; j++) {
    for (let i = 0; i < width; i++) heights[j * width + i] = Math.max(waterY, terrainHeight(x0 + (i + 0.5) * SOLID_STEP, z0 + (j + 0.5) * SOLID_STEP));
  }
  for (const { x, z, r } of obstacles) { // a low dome with a wide foot
    const reach = r * 1.5;
    const span = (from, at, size) => [Math.max(0, Math.floor((at - reach - from) / SOLID_STEP)), Math.min(size - 1, Math.ceil((at + reach - from) / SOLID_STEP))];
    const [i0, i1] = span(x0, x, width);
    const [j0, j1] = span(z0, z, depth);
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const d = Math.hypot(x0 + (i + 0.5) * SOLID_STEP - x, z0 + (j + 0.5) * SOLID_STEP - z) / reach;
        if (d < 1) heights[j * width + i] = Math.max(heights[j * width + i], waterY + r * 1.15 * (1 - d * d));
      }
    }
  }
  // Half floats, because every WebGL 2 device can filter them.
  const texture = new THREE.DataTexture(Uint16Array.from(heights, (h) => THREE.DataUtils.toHalfFloat(h)), width, depth, THREE.RedFormat, THREE.HalfFloatType);
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.unpackAlignment = 1; // a row of 16-bit texels can have an odd length
  texture.needsUpdate = true;
  return { texture, box: new THREE.Vector4(x0, z0, 1 / (width * SOLID_STEP), 1 / (depth * SOLID_STEP)) };
}

/* ---------- the module ---------- */

/**
 * All places are world places, so the group stays at the origin.
 * windField: the shared WindField. riverPath: [{ x, z, half? , width? , speed? }] from upstream to downstream.
 * glowUniforms: the shared lamp list. lanternOrigins: [{ x, y, z, radius? , weight? }], where warm air leaves a lantern.
 * Optional: obstacles [{ x, z, r }] are the boulders and piers that part the mist, and canopies [{ x, z }] are the cherries
 * that shelter fireflies. quality is 'high' or 'medium'.
 */
export function createValleyMicroLife({
  windField, riverPath = RIVER, glowUniforms = valleyGlows, lanternOrigins, waterY = -0.35, quality = 'high', obstacles = [], canopies = [],
} = {}) {
  const wind = windField ?? new WindField();
  const next = random(5417);
  const group = new THREE.Group();
  group.name = 'ValleyMicroLife';
  const uAscentPhase = { value: 0 };
  const uViewHeight = { value: 1080 };
  const uDetail = { value: 1 };
  const most = COUNTS.high;

  // The white and normals views show solid shapes only. three skips a mesh whose material is not visible.
  const hidden = new THREE.MeshBasicMaterial({ name: 'MicroLifeHidden', visible: false });
  const matrix = new THREE.Matrix4();
  const bufferSize = new THREE.Vector2();
  const readView = (renderer) => { uViewHeight.value = renderer.getRenderTarget()?.height ?? renderer.getDrawingBufferSize(bufferSize).y; };

  /** One instanced draw. items: { x, y, z, scale?, ...attributes }, and sizes names each attribute with its width. */
  function add(name, geometry, material, items, sizes, order) {
    for (const [key, size] of Object.entries(sizes)) {
      geometry.setAttribute(key, new THREE.InstancedBufferAttribute(Float32Array.from(items.flatMap((item) => item[key])), size));
    }
    const mesh = new THREE.InstancedMesh(geometry, material, items.length);
    items.forEach(({ x, y, z, scale = [1, 1] }, i) => mesh.setMatrixAt(i, matrix.makeScale(scale[0], scale[1], 1).setPosition(x, y, z)));
    mesh.name = name;
    mesh.frustumCulled = false; // the shader moves each instance
    mesh.renderOrder = order;
    mesh.layers.set(NO_REFLECTION);
    mesh.onBeforeRender = readView;
    mesh.userData.diagnosticMaterials = { white: hidden, normals: hidden };
    group.add(mesh);
    return mesh;
  }

  // Items are in golden-ratio order, so the medium tier draws the first ones and every place keeps its share.
  const origins = readOrigins(lanternOrigins);
  const weight = origins.reduce((sum, o) => sum + o.weight, 0);
  const embers = add('LanternEmbers', new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
    name: 'LanternEmbers',
    ...ADDITIVE,
    uniforms: { ...wind.uniforms, uViewHeight },
    vertexShader: EMBER_VERTEX,
    fragmentShader: EMBER_FRAGMENT,
  }), Array.from({ length: most.embers }, (_, i) => {
    let u = ((i * GOLDEN + 0.31) % 1) * weight;
    const { x, y, z, radius, reach } = origins.find((o) => (u -= o.weight) < 0) ?? origins.at(-1);
    return { x, y, z, aRing: [radius * (0.75 + 0.35 * next()), reach], aSeed: [next(), next(), next(), next()] };
  }), { aRing: 2, aSeed: 4 }, 9);

  const stations = readCourse(riverPath);
  const fireflies = add('GenjiFireflies', new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
    name: 'GenjiFireflies',
    ...ADDITIVE,
    uniforms: { ...wind.uniforms, ...glowUniforms, uViewHeight, uAscentPhase },
    vertexShader: FIREFLY_VERTEX,
    fragmentShader: FIREFLY_FRAGMENT,
  }), fireflyHomes(most.fireflies, stations, canopies, waterY, next).map((home) => ({ ...home, aSeed: [next(), next(), next(), next()] })), { aSeed: 4 }, 8);

  const course = new THREE.DataTexture(
    Float32Array.from(stations.flatMap(({ x, z, free, river }) => [x, z, free, river.half])), stations.length, 1, THREE.RGBAFormat, THREE.FloatType);
  course.needsUpdate = true;
  const solid = solidMap(stations, obstacles, waterY);
  const pick = coursePicker(stations);
  const reach = (stations.length - 1) * COURSE_STEP;
  const bridgeAt = COURSE_STEP * stations.reduce((best, { x }, i) => (Math.abs(x) < Math.abs(stations[best].x) ? i : best), 0); // the bridge stands at x 0
  const mistWisps = add('RiverMistWisps', new THREE.PlaneGeometry(2, 2, 6, 3), new THREE.ShaderMaterial({
    name: 'RiverMistWisps',
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    forceSinglePass: true,
    uniforms: {
      ...wind.uniforms, ...glowUniforms, uAscentPhase, uDetail,
      uWaterY: { value: waterY }, uCourse: { value: course }, uCourseCount: { value: stations.length }, uBridgeAt: { value: bridgeAt },
      uSolid: { value: solid.texture }, uSolidBox: { value: solid.box },
    },
    vertexShader: MIST_VERTEX,
    fragmentShader: MIST_FRAGMENT,
  }), Array.from({ length: most.mistWisps }, (_, i) => {
    const middle = pick((i * GOLDEN + 0.17) % 1);
    const { x, z, speed } = stations[middle];
    const life = 18 + 14 * next();
    const travel = Math.min(reach * 0.5, life * clamp(speed * 1.1, 0.2, 0.55));
    const height = 0.75 + 1.95 * next() ** 1.7; // the tallest ends 3.2 m above the water as it breathes
    return {
      x, y: waterY + 0.15 + height / 2, z, scale: [3.4 + 2.2 * height * (0.6 + 0.4 * next()), height],
      aDrift: [clamp(middle * COURSE_STEP - travel / 2, 0, reach - travel), travel, life, next() * 2 - 1],
      aSeed: [next(), 0.17 + 0.13 * next(), (i * GOLDEN) % 1, next()],
    };
  }), { aDrift: 4, aSeed: 4 }, 7);

  const meshes = { embers, fireflies, mistWisps };
  let tier = 'high';
  const api = {
    group,
    /** The GPU reads the shared wind clock, so there is work here only when the module owns its wind. */
    update(dt, time) { if (!windField) wind.update(time); },
    /** 0 to 1. The mist takes the gold of the rising lanterns and the fireflies grow shy. */
    setAscentPhase(phase) { uAscentPhase.value = clamp(phase, 0, 1); },
    /** 'high' or 'medium'. */
    setQuality(name) {
      if (!COUNTS[name]) throw new Error(`ValleyMicroLife: unknown quality ${name}`);
      tier = name;
      for (const [key, mesh] of Object.entries(meshes)) mesh.count = COUNTS[tier][key];
      uDetail.value = tier === 'high' ? 1 : 0;
    },
    getStats() {
      const all = Object.values(meshes);
      return {
        drawCalls: all.length,
        triangles: all.reduce((sum, { geometry, count }) => sum + (geometry.index.count / 3) * count, 0),
        ...Object.fromEntries(Object.entries(meshes).map(([key, mesh]) => [key, mesh.count])),
        origins: origins.length,
        pointLights: 0,
        quality: tier,
      };
    },
    dispose() {
      group.removeFromParent();
      for (const mesh of Object.values(meshes)) {
        mesh.geometry.dispose();
        mesh.material.dispose();
        mesh.dispose();
      }
      hidden.dispose();
      course.dispose();
      solid.texture.dispose();
    },
  };
  api.setQuality(quality);
  return api;
}
