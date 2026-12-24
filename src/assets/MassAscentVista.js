import * as THREE from 'three';
import { WIND_GLSL } from '../world/WindField.js';
import { RIVER } from '../world/layout.js';
import { displayColor } from './CedarForest.js';

/**
 * Thousands of sky lanterns that rise from the piers, terraces and far banks of the valley, 25 to 650 m away.
 * Two draw calls: real lantern meshes for the middle distance, and one light sprite (core and mist halo) for each lantern.
 * Every lantern flies one path. Its mesh fades into its sprite with distance, so nothing pops.
 * The path is a pure function of time, written once in GLSL and once in JavaScript (AIR_PATH_GLSL and airPath, then flightAt).
 * Keep the two the same. LanternFleet flies the same airPath, so near and far lanterns are one sky.
 *
 * People let go in bursts: 5 to 15 lanterns from one pier, then a pause, then another pier. A burst leaves together and
 * comes apart as it climbs, because each lantern has its own lift, its own heading in the shear and its own place in the eddies.
 */

const TAU = Math.PI * 2;
const TOTAL = 2450;
const MID_SHARE = { high: 1750 / TOTAL, medium: 900 / TOTAL };
const FAR_SHARE = { high: 700 / TOTAL, medium: 350 / TOTAL };

/** A reflection camera that has only this layer on draws the lantern river in one call. */
export const LANTERN_REFLECTION_LAYER = 1;

/** A place at the river: side 1 is the town bank, -1 is the left bank and 0 is mid-stream. out: metres from the bank over the water, past the ends of the decks. */
function shore(z, side, out = 6.5) {
  const p = RIVER.reduce((best, q) => (Math.abs(q.z - z) < Math.abs(best.z - z) ? q : best));
  return [p.x + side * Math.max(0, p.half - out), z];
}

/**
 * x, y, z: the middle of the launch place. axis: radians from +X toward +Z along the crowd. length: metres.
 * The scene moves these to the piers of the town, so the two ends of the crowd are always launch pads.
 * pads: more pads of the same neighbourhood, [x, z] on the ground or [x, z, y] on a terrace. room: metres that one crowd fills.
 * near: these lanterns use meshes while close. share: the part of that group.
 * window: the ascent phases between which the pads of this place answer, the pad nearest the bridge first.
 * The evening moves outward: river piers, then town and middle slope, then the pagoda hill and the far bend.
 */
export const LAUNCH_SOURCES = [
  { name: 'outer river bend', x: 27, y: -0.35, z: -31, axis: -0.8, length: 30, near: true, share: 0.34, room: 3, window: [0.08, 0.2],
    pads: [shore(-39, 1), shore(-46, 1), shore(-55, 1, 7), shore(-62, 1, 7), shore(-55, -1, 5)] },
  { name: 'open river basin', x: 25, y: -0.35, z: -78, axis: -1.7, length: 40, near: true, share: 0.12, room: 6, window: [0.12, 0.28],
    pads: [shore(-66, -1, 5), shore(-76, -1, 6), shore(-90, -1, 4), shore(-104, 0), shore(-122, 0)] },
  { name: 'riverbank launch basin', x: 45, y: 1, z: -86, axis: -1.75, length: 21, near: true, share: 0.2, room: 3.5, window: [0.18, 0.32],
    pads: [shore(-70, 1, 7), shore(-80, 1, 7), shore(-88, 1, 7), shore(-103, 1, 5)] },
  { name: 'lower shrine steps', x: 62, y: 7, z: 58, axis: 0.5, length: 20, near: true, share: 0.1, room: 8, window: [0.34, 0.46],
    pads: [[88, 22], [74, 6]] },
  { name: 'wooded hillside terrace', x: 49, y: 6, z: -126, axis: -1.5, length: 23, near: true, share: 0.17, room: 4, window: [0.33, 0.52],
    pads: [[56, -84], [47, -101], [67, -105], [56, -110], [49, -120], [53, -135], [66, -142], [41, -148], [49, -159]] },
  { name: 'spur terraces', x: -4, y: 1.5, z: -109, axis: 0.2, length: 5, near: true, share: 0.08, room: 3, window: [0.36, 0.56],
    pads: [[-5, -114, 5.6], [-13, -124, 9.6], [-4, -129, 11.6], [-15, -139, 15.4], [-5, -143, 18]] },
  { name: 'upper gorge basin', x: 118, y: 34, z: -150, axis: -1.3, length: 60, near: true, share: 0.3, room: 10, window: [0.4, 0.62],
    pads: [[80, -34], [88, -58], [96, -84], [104, -112], [92, -165]] },
  { name: 'pagoda hillside', x: -16, y: 25, z: -160, axis: 0.1, length: 12, near: true, share: 0.08, room: 4, window: [0.65, 0.76],
    pads: [[-24, -166, 25], [-8, -164, 25], [-17, -176, 25]] },
  { name: 'far river bend', x: 40, y: 1, z: -168, axis: -1.6, length: 15, near: false, share: 0.45, room: 7, window: [0.66, 0.79],
    pads: [shore(-190, 1, 3), shore(-186, -1, 3), shore(-214, 0), shore(-238, 1), shore(-246, -1), shore(-275, 0), shore(-295, 1)] },
  { name: 'distant village notch', x: 262, y: 16, z: -430, axis: 0.2, length: 70, near: false, share: 0.25, room: 14, window: [0.7, 0.79],
    pads: [[205, -330], [150, -300], [170, -410], [95, -360]] },
];

// Middle speed and natural range in m/s, and the turn from the valley wind in radians: the turns of REFERENCE-SPEC.md section 5A.
// RENDERING-RESEARCH.md section 4 replaces its upper speed. At 3.5 m/s and more, the whole sky ran off to one side in a diagonal ribbon.
export const STRATA = [
  { speed: 1.0, range: 0.3, turn: 0 },
  { speed: 1.9, range: 0.5, turn: 0.384 },
  { speed: 1.85, range: 0.3, turn: 1.05 },
];
export const VEER = -1; // -1 bends the upper stream left of the valley wind and 1 bends it right
const BLEND_LOW = [11, 19]; // metres above the valley floor, around the 15 m boundary
const BLEND_HIGH = [48, 62]; // around the 55 m boundary
// How far lanterns differ inside each layer. fan: radians of heading either way. pace: the share of the speed.
const FAN = [0.1, 0.22, 0.6];
const PACE = 0.24;
// Each basin of the valley steers its own air a little. swing: radians either way in each layer. kx, kz: radians for each metre.
const BASIN = { swing: [0, 0.1, 0.28], kx: 0.017, kz: 0.011, phase: 0.8 };
// The width of the thermal: reach * h * h / (h + soft) metres either way, and wider by the share of open above the roofs.
const THERMAL = { reach: 0.55, soft: 6, open: 0.4, from: 30, to: 120 };
/**
 * Eddies of four sizes. Each pushes at a right angle to its own wave, so the flow is pure curl and never squeezes lanterns into a line.
 * They belong to the air, not to the lantern: neighbours move together, and lanterns a street apart go different ways.
 * length and reach in metres. grow: the height at which half the reach is used. twist: radians for each metre of height.
 */
const EDDIES = [
  { heading: 0.5, length: 131, reach: 17, grow: 60, twist: 0.017, rate: 0.031, phase: 0.6 },
  { heading: 2.3, length: 73, reach: 9, grow: 45, twist: -0.029, rate: 0.053, phase: 3.7 },
  { heading: 1.3, length: 41, reach: 1.7, grow: 30, twist: 0.047, rate: 0.097, phase: 5.1 },
  { heading: -0.4, length: 23, reach: 0.5, grow: 20, twist: -0.083, rate: 0.171, phase: 1.9 },
].map(({ heading, length, ...eddy }) => ({ ...eddy, kx: (Math.cos(heading) * TAU) / length, kz: (Math.sin(heading) * TAU) / length, px: -Math.sin(heading), pz: Math.cos(heading) }));
const HEAVE = { reach: 5, length: 97 }; // warm and cool columns lift or hold back a whole neighbourhood by this many metres

/**
 * A gust front carries lanterns forward as it passes. The first two gust waves of WindField.js: [length, cross slope, phase], then the
 * metres of push. A lantern is a quarter wave behind the gust, so it is fastest exactly where the gust is strongest.
 */
const SURGE = [[83, 0.011, 0.4, 3.4], [47, -0.027, 2.1, 1.5]];
const SURGE_GROW = 9; // the height at which half the push is used
const SURGE_HIGH = 0.5; // more push in the open air. Up there the push also turns with the stream

/** Lift-off speeds in m/s. Most lanterns are near 1, and a few are much faster. */
export const CLIMB_RANGE = [0.45, 2.6];
/** Metres above the launch place where the lift of a lantern is spent. It slows all the way up, so the upper sky fills and drifts apart. */
export const CEILING_RANGE = [90, 340];
const CLIMB_START = 0.35;
const CLIMB_EASE = 2.6;
const GUST_CARRY = 0.9; // seconds of gust that a lantern rides away from its mean path
const CARRY_EASE = 14; // seconds to take up that gust. A faster start lets a fading gust pull low lanterns back against the wind
/** Ascent phase from the first lantern of a pad to its whole stream. Late pads fill faster, so every stream stands at phase 1. */
export const WAKE_SPAN = 0.5;
const SPAN_LOSS = 0.38;
const LOD_NEAR = 205;
const LOD_FAR = 255;
const MIRROR_GAIN = 4; // only in the river mirror: the light of a lantern must survive the ripples and the water's low reflectance

const BURN = [124, 34]; // seconds that the shortest wax pad lasts, and how much longer the longest one does

const f = (v) => v.toFixed(7);

/* ---------- the path through the air: shared with LanternFleet ---------- */

/** Needs WIND_GLSL before it. The JavaScript copy is airPath. */
export const AIR_PATH_GLSL = /* glsl */ `
vec2 windTurned(float angle) {
  float c = cos(angle);
  float s = sin(angle);
  return vec2(uWindDir.x * c - uWindDir.y * s, uWindDir.x * s + uWindDir.y * c);
}

/** Metres climbed: a slow lift-off that eases to the full speed. */
float climbed(float speed, float age) {
  return speed * age - (speed - ${f(CLIMB_START)}) * ${f(CLIMB_EASE)} * (1.0 - exp(-age / ${f(CLIMB_EASE)}));
}

/** The integral of smoothstep(a, b, y). */
float smoothSum(float a, float b, float y) {
  float t = clamp((y - a) / (b - a), 0.0, 1.0);
  return (b - a) * t * t * t * (1.0 - 0.5 * t) + max(0.0, y - b);
}

/** Seconds after launch at which a lantern passes this height above its launch place. It is negative for a height below that. */
float passes(float height, float speed, float ceiling) {
  float part = min(height / ceiling, 0.95);
  float free = part > 0.0 ? -ceiling * log(1.0 - part) : height;
  return (free + (speed - ${f(CLIMB_START)}) * ${f(CLIMB_EASE)}) / speed;
}

/** Seconds spent above a soft layer edge between two heights. */
float timeAbove(float a, float b, float speed, float ceiling, float age) {
  float t0 = passes(a, speed, ceiling);
  float t1 = passes(b, speed, ceiling);
  return smoothSum(t0, t1, age) - smoothSum(t0, t1, 0.0);
}

/**
 * Metres from the launch place at this age. speed: the lift-off speed. ceiling: the height that it never quite reaches.
 * veer: the side of the upper stream. burst: the pace and turn of the air that a whole burst meets.
 * own: heading in the fan, then the place across the thermal, about -1 to 1.
 */
vec3 airPath(vec3 launch, float age, float speed, float ceiling, float veer, vec2 burst, vec3 own, float t) {
  float free = climbed(speed, age);
  float h = ceiling * (1.0 - exp(-free / ceiling));
  float pace = 1.0 + ${f(PACE)} * own.y;
  float basin = sin(launch.x * ${f(BASIN.kx)} + launch.z * ${f(BASIN.kz)} + ${f(BASIN.phase)});
  vec2 low = windTurned(veer * (${f(STRATA[0].turn)} + 0.06 * burst.y) + ${f(FAN[0])} * own.x + ${f(BASIN.swing[0])} * basin) * (${f(STRATA[0].speed)} + ${f(STRATA[0].range)} * burst.x) * pace;
  vec2 mid = windTurned(veer * (${f(STRATA[1].turn)} + 0.06 * burst.y) + ${f(FAN[1])} * own.x + ${f(BASIN.swing[1])} * basin) * (${f(STRATA[1].speed)} + ${f(STRATA[1].range)} * burst.x) * pace;
  vec2 top = windTurned(veer * (${f(STRATA[2].turn)} + 0.12 * burst.y) + ${f(FAN[2])} * own.x + ${f(BASIN.swing[2])} * basin) * (${f(STRATA[2].speed)} + ${f(STRATA[2].range)} * burst.x) * pace;
  float y0 = launch.y - uWindSpeed.w;
  vec2 path = low * (free / speed)
    + (mid - low) * timeAbove(${f(BLEND_LOW[0])} - y0, ${f(BLEND_LOW[1])} - y0, speed, ceiling, age)
    + (top - mid) * timeAbove(${f(BLEND_HIGH[0])} - y0, ${f(BLEND_HIGH[1])} - y0, speed, ceiling, age);
  path += own.yz * (${f(THERMAL.reach)} * h * h / (h + ${f(THERMAL.soft)}) * (1.0 + ${f(THERMAL.open)} * smoothstep(${f(THERMAL.from)}, ${f(THERMAL.to)}, h)));
  vec2 q = launch.xz + path;
${EDDIES.map((e) => `  path += vec2(${f(e.px)}, ${f(e.pz)}) * (${f(e.reach)} * h / (h + ${f(e.grow)}) * sin(q.x * ${f(e.kx)} + q.y * ${f(e.kz)} + h * ${f(e.twist)} - t * ${f(e.rate)} + ${f(e.phase)}));`).join('\n')}
  float along = dot(q, uWindDir) - uWindSpeed.z * t;
  float across = q.y * uWindDir.x - q.x * uWindDir.y;
  float bend = 0.7 * sin(across * 0.023 + t * 0.05);
  float surge = 0.0;
${SURGE.map(([length, slope, phase, reach]) => `  surge += ${f(reach)} * cos(along * ${f(TAU / length)} + across * ${f(slope)} + ${f(phase)} + bend);`).join('\n')}
  float layer = ${f(STRATA[2].turn)} * smoothstep(${f(BLEND_HIGH[0])}, ${f(BLEND_HIGH[1])}, y0 + h);
  path += windTurned(veer * layer) * (surge * h / (h + ${f(SURGE_GROW)}) * (1.0 + ${f(SURGE_HIGH)} * smoothstep(30.0, 90.0, h)));
  float heave = ${f(HEAVE.reach)} * h / (h + 40.0) * sin(q.x * ${f(TAU / HEAVE.length)} - q.y * ${f(TAU / HEAVE.length / 1.7)} + t * 0.037) * smoothstep(8.0, 40.0, h);
  return vec3(path.x, h + heave, path.y);
}
`;

const smoothstep = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const smoothSum = (a, b, y) => {
  const t = Math.min(1, Math.max(0, (y - a) / (b - a)));
  return (b - a) * t * t * t * (1 - 0.5 * t) + Math.max(0, y - b);
};
const BEND = [0.06, 0.06, 0.12];
const climbed = (speed, age) => speed * age - (speed - CLIMB_START) * CLIMB_EASE * (1 - Math.exp(-age / CLIMB_EASE));

const passes = (height, speed, ceiling) => {
  const part = Math.min(height / ceiling, 0.95);
  const free = part > 0 ? -ceiling * Math.log(1 - part) : height;
  return (free + (speed - CLIMB_START) * CLIMB_EASE) / speed;
};
const timeAbove = (a, b, speed, ceiling, age) => {
  const [t0, t1] = [a, b].map((height) => passes(height, speed, ceiling));
  return smoothSum(t0, t1, age) - smoothSum(t0, t1, 0);
};

/** The same path on the CPU: launch { x, y, z }, burst [pace, turn], own [heading, across x, across z]. Returns an offset { x, y, z }. */
export function airPath(field, launch, age, speed, ceiling, veer, burst, own, t) {
  const free = climbed(speed, age);
  const h = ceiling * (1 - Math.exp(-free / ceiling));
  const basin = Math.sin(launch.x * BASIN.kx + launch.z * BASIN.kz + BASIN.phase);
  const [low, mid, top] = STRATA.map((layer, i) => {
    const angle = veer * (layer.turn + BEND[i] * burst[1]) + FAN[i] * own[0] + BASIN.swing[i] * basin;
    const pace = (layer.speed + layer.range * burst[0]) * (1 + PACE * own[1]);
    const [c, s] = [Math.cos(angle), Math.sin(angle)];
    return [(field.dirX * c - field.dirZ * s) * pace, (field.dirX * s + field.dirZ * c) * pace];
  });
  const y0 = launch.y - field.groundY;
  const middle = timeAbove(BLEND_LOW[0] - y0, BLEND_LOW[1] - y0, speed, ceiling, age);
  const upper = timeAbove(BLEND_HIGH[0] - y0, BLEND_HIGH[1] - y0, speed, ceiling, age);
  const wide = ((THERMAL.reach * h * h) / (h + THERMAL.soft)) * (1 + THERMAL.open * smoothstep(THERMAL.from, THERMAL.to, h));
  let [x, z] = [0, 1].map((k) => (low[k] * free) / speed + (mid[k] - low[k]) * middle + (top[k] - mid[k]) * upper + own[k + 1] * wide);
  const [qx, qz] = [launch.x + x, launch.z + z];
  for (const e of EDDIES) {
    const push = ((e.reach * h) / (h + e.grow)) * Math.sin(qx * e.kx + qz * e.kz + h * e.twist - t * e.rate + e.phase);
    x += e.px * push;
    z += e.pz * push;
  }
  const along = qx * field.dirX + qz * field.dirZ - field.gustTravel * t;
  const across = qz * field.dirX - qx * field.dirZ;
  const bend = 0.7 * Math.sin(across * 0.023 + t * 0.05);
  let surge = 0;
  for (const [length, slope, phase, reach] of SURGE) surge += reach * Math.cos((along * TAU) / length + across * slope + phase + bend);
  const heading = veer * STRATA[2].turn * smoothstep(...BLEND_HIGH, y0 + h);
  const push = ((surge * h) / (h + SURGE_GROW)) * (1 + SURGE_HIGH * smoothstep(30, 90, h));
  x += (field.dirX * Math.cos(heading) - field.dirZ * Math.sin(heading)) * push;
  z += (field.dirX * Math.sin(heading) + field.dirZ * Math.cos(heading)) * push;
  const heave = ((HEAVE.reach * h) / (h + 40)) * Math.sin((qx * TAU) / HEAVE.length - (qz * TAU) / HEAVE.length / 1.7 + t * 0.037) * smoothstep(8, 40, h);
  return { x, y: h + heave, z };
}

/** How much of the stream shows. used: 0 at launch to 1 at burnout. The lowest show first and the head climbs, so each stream grows out of its pad. */
export const RISEN_GLSL = /* glsl */ `
float risenAt(float phase, float wake, float used) {
  float head = 1.35 * clamp((phase - wake) / (${f(WAKE_SPAN)} - ${f(SPAN_LOSS)} * wake), 0.0, 1.0);
  return 1.0 - smoothstep(head - 0.22, head, used);
}
`;
const risenAt = (phase, wake, used) => {
  const head = 1.35 * Math.min(1, Math.max(0, (phase - wake) / (WAKE_SPAN - SPAN_LOSS * wake)));
  return 1 - smoothstep(head - 0.22, head, used);
};

/**
 * Paper and flame of one lantern, from a random 0 to 1: a tint from 2000 K ember to 2900 K peach, and a brightness from 0.22 to 2.2.
 * Half of them are under 0.55 and one in eight is over 1.5, so a few lanterns lead the eye. emberOf cools the flame toward 1900 K.
 */
export const CHARACTER_GLSL = /* glsl */ `
vec3 warmthOf(float chance) {
  float k = fract(chance * 17.31);
  return mix(vec3(1.0, 0.62, 0.30), vec3(1.0, 1.08, 1.45), k * k * (3.0 - 2.0 * k));
}
vec3 emberOf(float used) { return mix(vec3(1.0), vec3(1.0, 0.64, 0.36), smoothstep(0.45, 0.95, used)); }
float powerOf(float chance) { return 0.22 * pow(10.0, pow(fract(chance * 43.7), 1.4)); }
`;

/* ---------- the flight path, GPU ---------- */

const FLIGHT_GLSL = /* glsl */ `
attribute vec4 aFlight; // launch delay, period, lift-off speed, ceiling
attribute vec4 aSeed;   // heading in the fan, place across the thermal x and z, random
attribute float aWake;  // the ascent phase that wakes this burst
uniform float uVeer;
uniform float uAscentPhase;
${WIND_GLSL}
${AIR_PATH_GLSL}
${RISEN_GLSL}
${CHARACTER_GLSL}

struct Flight { vec3 place; vec3 wind; float gust; float age; float life; float shown; float fuel; float used; };

Flight flightAt(vec3 launch) {
  Flight o;
  float delay = aFlight.x;
  float period = aFlight.y;
  float speed = aFlight.z;
  float cycle = floor((uWindTime - delay) / period);
  o.age = uWindTime - delay - cycle * period;
  o.life = ${f(BURN[0])} + ${f(BURN[1])} * fract(aSeed.w * 61.7);
  float used = o.age / o.life;
  o.used = used;
  o.fuel = 1.0 - smoothstep(0.80, 0.985, used);
  o.shown = smoothstep(0.0, 2.5, o.age) * (1.0 - smoothstep(0.86, 1.0, used)) * risenAt(uAscentPhase, aWake, used + 0.1 * aSeed.w);
  float launched = cycle * period + delay;

  // Lanterns that leave together meet the same air, so a burst climbs as a family before it comes apart.
  vec2 burst = vec2(sin(launched * 0.023 + period * 1.7), sin(launched * 0.0137 + period * 2.9));
  vec3 p = launch + airPath(launch, o.age, speed, aFlight.w, uVeer, burst, aSeed.xyz, uWindTime);
  p.xz += 1.2 * vec2(sin(cycle * 2.4 + aSeed.x), cos(cycle * 1.9 + aSeed.w * 6.0));

  // The live valley gust moves near and far lanterns together.
  o.wind = valleyWind(p, uWindTime);
  o.gust = valleyGust(p.xz, uWindTime);
  vec2 usual = uWindDir * (uWindSpeed.x + 0.5 * uWindSpeed.y) * valleyExposure(p);
  p += vec3(o.wind.x - usual.x, o.wind.y * 0.5, o.wind.z - usual.y) * ${f(GUST_CARRY)} * smoothstep(0.0, ${f(CARRY_EASE)}, o.age);
  o.place = p;
  return o;
}

/** A 9.5 to 9.9 Hz flame inside a slow 0.5 to 1.2 Hz draught. Each lantern has its own two clocks. */
float flame(float seed, float depth) {
  float quick = sin(${f(TAU)} * fract(uWindTime * (9.5 + 0.4 * seed) + seed * 7.0));
  float swell = sin(${f(TAU)} * fract(uWindTime * (0.5 + 0.7 * fract(seed * 5.7)) + seed * 3.0));
  return 1.0 + depth * (0.07 * quick * (0.65 + 0.35 * swell) + 0.13 * swell);
}
`;

const MESH_VERTEX = /* glsl */ `
varying vec3 vNormalW;
varying vec3 vPlace;
varying vec2 vUv;
varying vec3 vLight; // flame, fuel, random
varying vec3 vWarmth;
varying float vFade;
uniform float uReflecting;
${FLIGHT_GLSL}
void main() {
  vec3 launch = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
  float size = instanceMatrix[1].y;
  Flight o = flightAt(launch);
  vFade = o.shown * (1.0 - smoothstep(${f(LOD_NEAR)}, ${f(LOD_FAR)}, distance(o.place, cameraPosition)));
  if (vFade <= 0.002 || uReflecting > 0.5) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  // Slow yaw, then a pendulum swing that leans with the wind. The crown is the pivot.
  float turn = aSeed.w * 40.0 + o.age * radians(4.0 + 8.0 * aSeed.w) * (fract(aSeed.w * 9.0) < 0.5 ? -1.0 : 1.0);
  float c = cos(turn);
  float s = sin(turn);
  mat3 yaw = mat3(c, 0.0, s, 0.0, 1.0, 0.0, -s, 0.0, c);
  float swing = ${f(TAU)} / (1.4 + aSeed.w);
  vec2 tilt = radians(5.0) * vec2(sin(uWindTime * swing + aSeed.x * 9.0), 0.7 * cos(uWindTime * swing * 0.91 + aSeed.w * 31.0)) * (0.55 + 0.45 * o.gust);
  tilt += o.wind.xz * (0.010 + 0.010 * o.gust); // the crown leans downwind, to about 8 degrees in a gust
  vec3 up = normalize(vec3(tilt.x, 1.0, tilt.y));
  vec3 side = normalize(cross(vec3(0.0, 0.0, 1.0), up));
  mat3 stand = mat3(side, up, cross(side, up)) * yaw;
  vec3 pivot = vec3(0.0, 0.3, 0.0);
  vec3 paper = position * vec3(1.0, 0.98 + 0.22 * fract(aSeed.w * 29.3), 1.0); // no two bags have quite the same height
  vec3 place = o.place + (stand * (paper - pivot) + pivot) * size;
  vNormalW = stand * normal;
  vPlace = place;
  vUv = uv;
  vLight = vec3(flame(aSeed.w, 1.0) * powerOf(aSeed.w), o.fuel, aSeed.w);
  vWarmth = warmthOf(aSeed.w) * emberOf(o.used);
  gl_Position = projectionMatrix * viewMatrix * vec4(place, 1.0);
}
`;

const MESH_FRAGMENT = /* glsl */ `
uniform vec3 uFlameColor;
uniform vec3 uGlowLow;
uniform vec3 uGlowHigh;
uniform vec3 uCrown;
uniform vec3 uSkyRim;
uniform vec3 uHaze;
uniform vec2 uAir;
uniform float uAirFloor;
varying vec3 vNormalW;
varying vec3 vPlace;
varying vec2 vUv;
varying vec3 vLight;
varying vec3 vWarmth;
varying float vFade;
void main() {
  vec3 n = normalize(vNormalW);
  bool inside = !gl_FrontFacing;
  if (inside) n = -n;
  vec3 toEye = normalize(cameraPosition - vPlace);
#if DIAGNOSTIC == 1
  gl_FragColor = vec4(vec3(0.58) * (0.38 + 0.8 * max(0.0, dot(n, normalize(vec3(0.4, 0.8, 0.45))))), 1.0);
#elif DIAGNOSTIC == 2
  gl_FragColor = vec4(normalize((viewMatrix * vec4(n, 0.0)).xyz) * 0.5 + 0.5, 1.0);
#else
  vec3 color;
  if (vUv.y > 1.5) {
    color = uFlameColor * 3.4 * vLight.x * vLight.y;
  } else {
    float h = vUv.y;
    // Six panels: the pasted seams pass 22 to 42 percent less light.
    float seam = 1.0 - (0.22 + 0.2 * fract(vLight.z * 7.3)) * smoothstep(0.10, 0.02, abs(fract(vUv.x + 0.5) - 0.5));
    vec3 glow = mix(uGlowLow, uGlowHigh, smoothstep(0.02, 0.42, h));
    glow = mix(glow, uCrown, smoothstep(0.45, 1.0, h));
    float level = mix(1.3, 0.30, smoothstep(0.04, 0.96, h));
    glow *= vWarmth;
    glow = mix(glow, glow * vec3(1.0, 0.62, 0.38), 1.0 - vLight.y); // the last fuel burns red
    float facing = max(0.0, dot(n, toEye));
    color = glow * level * seam * vLight.x * vLight.y * (inside ? 1.35 : 0.72 + 0.28 * facing);
    if (!inside) color += uSkyRim * (0.35 + 0.65 * pow(max(1.0 - facing, 0.0), 2.0)) * (0.55 + 0.45 * n.y) * seam;
    color *= mix(0.22, 1.0, smoothstep(0.0, 0.05, h)); // bamboo hoop and soot
  }
  float mist = exp(-max(0.0, vPlace.y - uAirFloor) / 14.0);
  float clear = exp(-distance(vPlace, cameraPosition) * (uAir.x + uAir.y * mist));
  color = mix(uHaze, color, clear);
  gl_FragColor = vec4(color * vFade, vFade);
#endif
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const SPRITE_VERTEX = /* glsl */ `
attribute float aMesh; // 1 when a mesh draws this lantern while it is close
uniform float uViewHeight;
uniform float uReflecting;
uniform vec2 uAir;
varying vec2 vPixel;
varying vec3 vCore;  // half width, half height in pixels, brightness
varying vec3 vHalo;  // radius in pixels, brightness, warmth of the air
varying float vFuel;
varying vec3 vWarmth;
varying float vSoft; // 0 is a clear outline and 1 is a light dissolved in mist
${FLIGHT_GLSL}
void main() {
  vec3 launch = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
  float size = instanceMatrix[1].y;
  Flight o = flightAt(launch);
  vec4 view = viewMatrix * vec4(o.place, 1.0);
  float d = length(view.xyz);
  float shown = o.shown * smoothstep(6.0, 30.0, d);
  if (shown <= 0.002 || view.z > -1.0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  float pixels = projectionMatrix[1][1] * uViewHeight * 0.5 / -view.z; // pixels in one metre at this depth
  float height = o.place.y - uWindSpeed.w;
  float mist = exp(-max(0.0, height) / 14.0);
  float depth = d * (uAir.x + uAir.y * mist);
  float clear = exp(-depth);
  float light = flame(aSeed.w, mix(1.0, 0.75, smoothstep(160.0, 700.0, d))) * shown * o.fuel;
  // Past the town a lantern loses light with distance as well as size. The river keeps the full light of its own lanterns.
  if (uReflecting > 0.5) light *= ${f(MIRROR_GAIN)} * clamp(powerOf(aSeed.w), 0.8, 1.35);
  else light *= powerOf(aSeed.w) * min(1.0, 230.0 / d);
  vWarmth = warmthOf(aSeed.w) * emberOf(o.used);
  vSoft = uReflecting > 0.5 ? 0.0 : (1.0 - clear) * smoothstep(150.0, 420.0, d);

  // The core keeps its true size, and mist spreads it. Below about one pixel it keeps a stable footprint. It dims by the area it gains.
  vec2 real = vec2(0.255, 0.441 + 0.099 * fract(aSeed.w * 29.3)) * size * pixels;
  // The river mirror is smaller than the view, and its mip levels thin a point out. There a core covers more pixels and dims less for them.
  bool mirrored = uReflecting > 0.5;
  vec2 drawn = max(real, mirrored ? vec2(1.35, 1.85) : vec2(0.72, 0.85)) + 0.9 * vSoft;
  float spread = (real.x * real.y) / (drawn.x * drawn.y);
  float ownCore = uReflecting > 0.5 ? 1.0 : mix(1.0, smoothstep(${f(LOD_NEAR)}, ${f(LOD_FAR)}, d), aMesh);
  vCore = vec3(drawn, light * clear * ownCore * (mirrored ? sqrt(spread) : spread));

  // Mist scatters light forward. More air in front gives a wider halo and moves light into it from the core.
  float radius = (1.7 + 0.011 * d) * (1.0 + 0.5 * mist);
  vHalo = vec3(max(radius * pixels, 3.0), light * (0.028 + 0.085 * (1.0 - clear)) * mix(1.0, clear, 0.75) * (mirrored ? 1.9 : 1.0), smoothstep(180.0, 850.0, d));
  vFuel = o.fuel;
#if DIAGNOSTIC > 0
  vec2 extent = drawn + 1.0;
#else
  vec2 extent = vec2(max(vHalo.x, drawn.y * (1.0 + 0.8 * vSoft) + 1.0));
#endif
  vPixel = position.xy * extent;
  view.xyz *= 1.0 - 0.6 / d; // just in front of its own mesh, so the mesh cannot hide the light during the change
  view.xy += vPixel / pixels;
  gl_Position = projectionMatrix * view;
}
`;

const SPRITE_FRAGMENT = /* glsl */ `
uniform vec3 uGlowLow;
uniform vec3 uGlowHigh;
uniform vec3 uCrown;
uniform vec3 uFarGlow;
varying vec2 vPixel;
varying vec3 vCore;
varying vec3 vHalo;
varying float vFuel;
varying vec3 vWarmth;
varying float vSoft;
void main() {
  // The lantern outline: an oval that narrows to the crown.
  vec2 q = vPixel / vCore.xy;
  q.x /= max(1.0 - 0.16 * q.y, 0.2); // the halo quad reaches far above the crown
  float edge = (length(q) - 1.0) * min(vCore.x, vCore.y);
  float body = clamp(0.5 - edge, 0.0, 1.0);
#if DIAGNOSTIC > 0
  if (body < 0.5 || vCore.z <= 0.0) discard;
  #if DIAGNOSTIC == 1
  gl_FragColor = vec4(vec3(0.5), 1.0);
  #else
  gl_FragColor = vec4(normalize(vec3(q, 0.8)) * 0.5 + 0.5, 1.0);
  #endif
#else
  body = mix(body, exp(-1.6 * dot(q, q)), vSoft);
  float h = clamp(q.y * 0.5 + 0.5, 0.0, 1.0);
  vec3 paper = mix(mix(uGlowLow, uGlowHigh, smoothstep(0.02, 0.42, h)) * 1.1, uCrown * 0.4, smoothstep(0.35, 1.0, h));
  // Warm light survives long air paths better than blue light.
  paper = mix(paper, uFarGlow * mix(1.2, 0.5, h), vHalo.z * 0.75);
  float r2 = dot(vPixel, vPixel) / (vHalo.x * vHalo.x);
  float rim = max(0.0, 1.0 - r2);
  float halo = rim * rim / (1.0 + 16.0 * r2);
  vec3 air = mix(uGlowLow, uFarGlow, 0.25 + 0.4 * vHalo.z);
  vec3 color = (paper * body * vCore.z + air * halo * vHalo.y) * vWarmth;
  color *= mix(vec3(1.0, 0.6, 0.36), vec3(1.0), vFuel);
  gl_FragColor = vec4(color, 0.0);
#endif
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/* ---------- geometry ---------- */

/** A tapered six-panel paper envelope, open below, with a small flame: 62 triangles. The middle is at the origin. */
function lanternGeometry() {
  const position = [];
  const normal = [];
  const uv = [];
  const index = [];
  const rings = [[0, 0.19], [0.24, 0.246], [0.52, 0.27], [0.76, 0.212], [0.88, 0.105]];
  const slopes = [0.12, 0.12, -0.12, -0.75, -1.8];
  rings.forEach(([y, r], j) => {
    for (let i = 0; i <= 6; i++) {
      const angle = (i / 6) * TAU;
      const n = new THREE.Vector3(Math.cos(angle), -slopes[j], Math.sin(angle)).normalize();
      position.push(Math.cos(angle) * r, y - 0.45, Math.sin(angle) * r);
      normal.push(n.x, n.y, n.z);
      uv.push(i, y / 0.9);
      if (j > 0 && i < 6) {
        const a = (j - 1) * 7 + i;
        index.push(a, a + 7, a + 1, a + 1, a + 7, a + 8);
      }
    }
  });
  const crown = position.length / 3;
  position.push(0, 0.45, 0);
  normal.push(0, 1, 0);
  uv.push(0.5, 1);
  for (let i = 0; i < 6; i++) index.push(28 + i, crown, 28 + i + 1);

  const flame = position.length / 3;
  const points = [[0, -0.42, 0], [0.03, -0.375, 0], [0, -0.375, 0.03], [-0.03, -0.375, 0], [0, -0.375, -0.03], [0, -0.3, 0]];
  for (const p of points) {
    position.push(...p);
    normal.push(p[0] * 30, 0.2, p[2] * 30);
    uv.push(0, 2);
  }
  for (let i = 0; i < 4; i++) {
    const a = flame + 1 + i;
    const b = flame + 1 + ((i + 1) % 4);
    index.push(flame, a, b, flame + 5, b, a);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geometry.setIndex(index);
  return geometry;
}

/* ---------- launch plan ---------- */

function randomSource(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Builds one lantern after another. Any first part of the list keeps the same mix of places and whole bursts. */
function createPlanner(sources, terrainHeightFn, floorY, seed) {
  const random = randomSource(seed);
  const bell = (limit = 2) => {
    const v = Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(TAU * random());
    return Math.min(limit, Math.max(-limit, v));
  };
  const plans = sources.map((source, s) => {
    // One period for each source keeps its bursts together for ever. Different periods stop the whole sky from repeating.
    const period = 164 + s * 3.1;
    const { x, y, z, axis, length, window: [first, last] = [0.1, 0.6] } = source;
    const ends = [-0.5, 0.5].map((side) => [x + Math.cos(axis) * length * side, z + Math.sin(axis) * length * side, y]);
    const pads = [...ends, ...(source.pads ?? [])].map(([px, pz, py]) => ({ x: px, z: pz, y: py ?? -Infinity, far: Math.hypot(px, pz + 18) }));
    pads.sort((a, b) => a.far - b.far);
    pads.forEach((pad, i) => { pad.wake = first + (last - first) * (i / (pads.length - 1)); });
    return { source, index: s, period, pads, last, alone: 0, bursts: Math.floor(random() * 50), burst: null, owed: 0 };
  });

  /** One group of friends on one pad: 5 to 15 lanterns inside a few seconds. */
  function light(plan) {
    const { pads, period, last } = plan;
    const n = plan.bursts++;
    const pad = pads[(n * 3 + Math.floor(random() * 2)) % pads.length];
    const heading = random() * TAU;
    const reach = 0.95 * Math.sqrt(random());
    return {
      left: 5 + Math.floor(random() * random() * 11), pad,
      time: (((n * 0.618034) % 1) + (random() - 0.5) * 0.02) * period, // the next burst fills the longest pause
      lasts: 1.6 + random() * 3.4,
      climb: bell() * 0.28, // a logarithm, so the fast side has the long tail
      lean: bell() * 0.46,
      across: [Math.cos(heading) * reach, Math.sin(heading) * reach],
      wake: Math.min(last, pad.wake + random() * 0.03),
    };
  }

  return (near) => {
    const group = plans.filter((plan) => plan.source.near === near);
    const shares = group.reduce((total, plan) => total + plan.source.share, 0);
    for (const plan of group) plan.owed += plan.source.share / shares;
    const plan = group.reduce((best, other) => (other.owed > best.owed ? other : best));
    plan.owed -= 1;
    const { source, period } = plan;
    if (!plan.burst?.left) plan.burst = light(plan);
    const { burst } = plan;

    // One lantern in five leaves alone and flies its own way. These come at even times, so no pier is ever without a low lantern for long.
    const loner = random() < 0.2;
    if (!loner) burst.left -= 1;
    if (loner) plan.alone += 1;
    const pad = loner ? plan.pads[plan.alone % plan.pads.length] : burst.pad;
    const room = source.room ?? 5;
    const x = pad.x + bell() * room * 0.5;
    const z = pad.z + bell() * room * 0.5;
    const y = Math.max(terrainHeightFn ? terrainHeightFn(x, z) : source.y, pad.y) + 1.3;
    const climb = Math.min(CLIMB_RANGE[1], Math.max(CLIMB_RANGE[0], 1.04 * Math.exp(loner ? bell() * 0.42 : burst.climb + bell() * 0.24)));
    const delay = loner ? ((plan.alone * 0.618034 + random() * 0.01) % 1) * period : burst.time + bell() * burst.lasts;
    const own = loner ? [bell() * 0.6, bell() * 0.55, bell() * 0.55] : [burst.lean + bell() * 0.17, burst.across[0] + bell() * 0.2, burst.across[1] + bell() * 0.2];
    // Each bag has its own weight and heat, so each one tires at its own height.
    const ceiling = CEILING_RANGE[0] + (CEILING_RANGE[1] - CEILING_RANGE[0]) * random() ** 1.25;
    return {
      source: plan.index,
      wake: loner ? Math.min(plan.last, pad.wake + random() * 0.08) : burst.wake,
      near,
      x, y, z,
      size: 0.86 + random() * 0.32,
      flight: [((delay % period) + period) % period, period, climb, ceiling].map(Math.fround),
      seed: [...own.map((v) => Math.min(1.1, Math.max(-1.1, v))), random()].map(Math.fround),
    };
  };
}

/* ---------- vista ---------- */

/**
 * Options: sources (see LAUNCH_SOURCES), terrainHeightFn(x, z) to put each launch on the ground,
 * veer (-1 bends the upper stream left of the valley wind, 1 bends it right), waterLevel, seed.
 */
export function createMassAscentVista({
  windField,
  quality = 'high',
  lanternCount = TOTAL,
  sources = LAUNCH_SOURCES,
  terrainHeightFn = null,
  veer = VEER,
  waterLevel = windField.groundY,
  seed = 71,
}) {
  const group = new THREE.Group();
  group.name = 'MassAscentVista';
  const counts = {};
  for (const tier of ['high', 'medium']) {
    counts[tier] = { mid: Math.round(lanternCount * MID_SHARE[tier]), far: Math.round(lanternCount * FAR_SHARE[tier]) };
  }

  // Order: the medium set first, then the lanterns that only the high tier adds. mesh.count then selects the tier.
  const next = createPlanner(sources, terrainHeightFn, windField.groundY, seed);
  const take = (count, near) => Array.from({ length: Math.max(0, count) }, () => next(near));
  const midFirst = take(counts.medium.mid, true);
  const farFirst = take(counts.medium.far, false);
  const midRest = take(counts.high.mid - counts.medium.mid, true);
  const farRest = take(counts.high.far - counts.medium.far, false);
  const mid = [...midFirst, ...midRest];
  const all = [...midFirst, ...farFirst, ...midRest, ...farRest];

  const uniforms = {
    ...windField.uniforms,
    uVeer: { value: veer },
    uAscentPhase: { value: 1 },
    uAir: { value: new THREE.Vector2(0.0019, 0.0042) }, // clear-air loss and valley mist loss for each metre
    uFlameColor: { value: new THREE.Color('#ffc070') },
    uGlowLow: { value: new THREE.Color('#ffa544') },
    uGlowHigh: { value: new THREE.Color('#ffb861') },
    uCrown: { value: new THREE.Color('#c98952') },
    uSkyRim: { value: new THREE.Color('#6a8bc4').multiplyScalar(0.16) },
    uFarGlow: { value: new THREE.Color('#e5a468') },
    uHaze: { value: displayColor('#273859') },
    uAirFloor: { value: windField.groundY },
  };
  const materials = [];
  const makeMaterials = (name, vertexShader, fragmentShader, options) => [0, 1, 2].map((mode) => {
    const material = new THREE.ShaderMaterial({
      name: `${name}${['', '.white', '.normals'][mode]}`,
      defines: { DIAGNOSTIC: mode },
      vertexShader,
      fragmentShader,
      // View values are separate, because each camera sets its own.
      uniforms: { ...uniforms, uViewHeight: { value: 1080 }, uReflecting: { value: 0 } },
      transparent: mode === 0,
      forceSinglePass: true,
      ...(mode === 0 ? options : { side: options.side }),
    });
    materials.push(material);
    return material;
  });
  const premultiplied = {
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendSrcAlpha: THREE.ZeroFactor,
    blendDstAlpha: THREE.OneFactor,
  };
  const meshMaterials = makeMaterials('SkyLantern', MESH_VERTEX, MESH_FRAGMENT, {
    ...premultiplied, blendDst: THREE.OneMinusSrcAlphaFactor, side: THREE.DoubleSide, depthWrite: true,
  });
  const spriteMaterials = makeMaterials('LanternGlow', SPRITE_VERTEX, SPRITE_FRAGMENT, {
    ...premultiplied, blendDst: THREE.OneFactor, side: THREE.DoubleSide, depthWrite: false,
  });

  const bufferSize = new THREE.Vector2();
  const eye = new THREE.Vector3();
  /** Sets the pixel size and finds a mirrored camera, which is below the water or on the reflection layer. */
  function setView(renderer, scene, camera, geometry, material) {
    const target = renderer.getRenderTarget();
    material.uniforms.uViewHeight.value = target ? target.height : renderer.getDrawingBufferSize(bufferSize).y;
    const mirrored = eye.setFromMatrixPosition(camera.matrixWorld).y < waterLevel - 0.2;
    const layerOnly = camera.layers.isEnabled(LANTERN_REFLECTION_LAYER) && !camera.layers.isEnabled(0);
    material.uniforms.uReflecting.value = mirrored || layerOnly ? 1 : 0;
    material.uniformsNeedUpdate = true;
  }

  const matrix = new THREE.Matrix4();
  function addMesh(name, geometry, set, items, order) {
    const flight = new Float32Array(items.length * 4);
    const seeds = new Float32Array(items.length * 4);
    const mesh = new THREE.InstancedMesh(geometry, set[0], items.length);
    items.forEach((item, i) => {
      flight.set(item.flight, i * 4);
      seeds.set(item.seed, i * 4);
      mesh.setMatrixAt(i, matrix.makeScale(item.size, item.size, item.size).setPosition(item.x, item.y, item.z));
    });
    geometry.setAttribute('aWake', new THREE.InstancedBufferAttribute(Float32Array.from(items, (item) => item.wake), 1));
    geometry.setAttribute('aFlight', new THREE.InstancedBufferAttribute(flight, 4));
    geometry.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 4));
    mesh.name = name;
    mesh.frustumCulled = false; // the shader moves each lantern hundreds of metres from its launch place
    mesh.renderOrder = order;
    mesh.onBeforeRender = setView;
    mesh.userData.diagnosticMaterials = { white: set[1], normals: set[2] };
    group.add(mesh);
    return mesh;
  }
  const lanterns = addMesh('MidLanterns', lanternGeometry(), meshMaterials, mid, 4);
  lanterns.layers.set(LANTERN_REFLECTION_LAYER); // the mirror leaves it out, because the sprites stand in for it there
  const spriteGeometry = new THREE.PlaneGeometry(2, 2);
  spriteGeometry.setAttribute('aMesh', new THREE.InstancedBufferAttribute(Float32Array.from(all, (item) => (item.near ? 1 : 0)), 1));
  const sprites = addMesh('LanternGlow', spriteGeometry, spriteMaterials, all, 5);
  sprites.layers.enable(LANTERN_REFLECTION_LAYER);
  sprites.userData.riverReflection = true;

  /* ---------- the flight path, CPU ---------- */

  const launchPoint = new THREE.Vector3();
  const wind = new THREE.Vector3();
  function flightAt(item, time) {
    const [delay, period, speed, ceiling] = item.flight;
    const [lean, , , chance] = item.seed;
    launchPoint.set(item.x, item.y, item.z).applyMatrix4(group.matrixWorld);
    const cycle = Math.floor((time - delay) / period);
    const age = time - delay - cycle * period;
    const life = BURN[0] + BURN[1] * ((chance * 61.7) % 1);
    const launched = cycle * period + delay;
    const burst = [Math.sin(launched * 0.023 + period * 1.7), Math.sin(launched * 0.0137 + period * 2.9)];
    const path = airPath(windField, launchPoint, age, speed, ceiling, uniforms.uVeer.value, burst, item.seed, time);
    let x = launchPoint.x + path.x + 1.2 * Math.sin(cycle * 2.4 + lean);
    let y = launchPoint.y + path.y;
    let z = launchPoint.z + path.z + 1.2 * Math.cos(cycle * 1.9 + chance * 6);
    windField.sampleWind(x, y, z, time, wind);
    const usual = (windField.baseSpeed + 0.5 * windField.gustSpeed) * windField.getExposure(x, y, z);
    const carry = GUST_CARRY * smoothstep(0, CARRY_EASE, age);
    x += (wind.x - windField.dirX * usual) * carry;
    y += wind.y * 0.5 * carry;
    z += (wind.z - windField.dirZ * usual) * carry;
    const used = age / life;
    const shown = smoothstep(0, 2.5, age) * (1 - smoothstep(0.86, 1, used)) * risenAt(uniforms.uAscentPhase.value, item.wake, used + 0.1 * chance);
    return { x, y, z, altitude: y - windField.groundY, age, life, cycle, shown };
  }

  let tier = quality;
  const api = {
    group,
    /** Draw this mesh alone for a cheap river reflection. It is also on LANTERN_REFLECTION_LAYER. */
    reflectionProxy: sprites,
    uniforms,

    /** 'high' or 'medium'. */
    setQuality(nextTier) {
      if (!counts[nextTier]) throw new Error(`Unknown quality tier: ${nextTier}`);
      tier = nextTier;
      lanterns.count = counts[tier].mid;
      sprites.count = counts[tier].mid + counts[tier].far;
    },

    /** 0 is an empty sky and 1 is the whole lantern river. Nothing flies below 0.08. The pads wake in the order of their windows. */
    setAscentPhase(phase) { uniforms.uAscentPhase.value = Math.min(1, Math.max(0, phase)); },

    /** The wind clock is the only clock, so lanterns, trees and petals can never drift apart. */
    update(dt, time) { windField.update(time); },

    /**
     * The same positions that the shader draws at this time, spread evenly over the active lanterns.
     * id stays the same between calls. A new cycle means that the lantern launched again, so do not measure speed across it.
     */
    getSamplePositions(time, count = 64) {
      group.updateWorldMatrix(true, false);
      const total = Math.min(count, sprites.count);
      return Array.from({ length: total }, (_, i) => {
        const id = Math.floor(((i + 0.5) * sprites.count) / total);
        const item = all[id];
        return { id, band: item.near ? 'mid' : 'far', source: sources[item.source].name, ...flightAt(item, time) };
      });
    },

    /** Scene-linear colour and light loss for each metre. Match them to the sky and the ridges. */
    setAtmosphere({ haze, farGlow, density, mistDensity } = {}) {
      if (haze !== undefined) uniforms.uHaze.value.set(haze);
      if (farGlow !== undefined) uniforms.uFarGlow.value.set(farGlow);
      const air = uniforms.uAir.value;
      air.set(density ?? air.x, mistDensity ?? air.y);
    },

    getStats() {
      const triangles = (mesh) => (mesh.geometry.index.count / 3) * mesh.count;
      return {
        tier,
        drawCalls: 2,
        triangles: triangles(lanterns) + triangles(sprites),
        lanterns: sprites.count,
        midField: lanterns.count,
        farField: sprites.count - lanterns.count,
        reflection: { drawCalls: 1, triangles: triangles(sprites) },
      };
    },

    dispose() {
      group.removeFromParent();
      for (const mesh of [lanterns, sprites]) {
        mesh.geometry.dispose();
        mesh.dispose();
      }
      for (const material of materials) material.dispose();
    },
  };
  api.setQuality(quality);
  return api;
}
