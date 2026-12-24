/**
 * The shape of the valley: river, path, bridge and ground heights. Plain numbers with no three.js, so Node tests can read it.
 * +X is right and -Z is forward from the trailhead. Units are metres.
 */
export const WATER_Y = -0.35;
export const TRAIL_Y = 2.4;
export const TORII_Y = 1.98;
export const LANDING_Y = 0.3;
export const TERRACE_Y = 0.58;

/** Reference: span 8.5, crown rise 1.3, deck 1.85 to 1.9 wide. The deck is one circular arc. */
export const BRIDGE = { z0: -13.5, z1: -22, span: 8.5, rise: 1.3, width: 1.9, railX: 0.9 };
BRIDGE.zc = (BRIDGE.z0 + BRIDGE.z1) / 2;
BRIDGE.radius = ((BRIDGE.span / 2) ** 2 + BRIDGE.rise ** 2) / (2 * BRIDGE.rise);

/** Stone flights: each has equal steps from z0 (top or near edge) onward. */
export const FLIGHTS = [
  { z0: -2.2, y0: TRAIL_Y, count: 3, run: 0.42, rise: -0.14 },
  { z0: -7.2, y0: TORII_Y, count: 12, run: 0.4, rise: -0.14 },
  { z0: -22.55, y0: LANDING_Y, count: 2, run: 0.44, rise: 0.14 },
];
export const STAIR_HALF = 1.45;

export const HERO = { x: 0.55, z: 0.5 };
export const TORII_Z = -5.8;
export const HAIDEN = { x: -13, z: -46, yaw: 0.3 };
export const HAIDEN_Y = 5.2;

/** The mossy flight from the back corner of the far terrace to the shrine court. (dx, dz) points up the flight. */
export const SHRINE_STAIRS = { x: -5.1, z: -32.3, count: 24, run: 0.3, half: 1.15, rise: (HAIDEN_Y - TERRACE_Y) / 24 };
/** The level court in front of the hall, in the hall's own axes: +Z is the way the hall looks. */
export const SHRINE_COURT = { x0: -5.2, x1: 5.2, z0: 3.3, z1: 9.4 };
{
  const { x, z, yaw } = HAIDEN;
  const reach = SHRINE_COURT.z1 - 0.15; // the last tread meets the front edge of the court
  const [tx, tz] = [x + Math.sin(yaw) * reach, z + Math.cos(yaw) * reach];
  const length = Math.hypot(tx - SHRINE_STAIRS.x, tz - SHRINE_STAIRS.z);
  SHRINE_STAIRS.dx = (tx - SHRINE_STAIRS.x) / length;
  SHRINE_STAIRS.dz = (tz - SHRINE_STAIRS.z) / length;
  SHRINE_STAIRS.run = length / SHRINE_STAIRS.count;
  SHRINE_STAIRS.length = length;
}

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
export const smooth = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const lerp = (a, b, t) => a + (b - a) * t;

/* ---------- noise ---------- */

function hash(ix, iz) {
  let h = Math.imul(ix, 374761393) + Math.imul(iz, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function value(x, z) {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  return lerp(lerp(hash(ix, iz), hash(ix + 1, iz), ux), lerp(hash(ix, iz + 1), hash(ix + 1, iz + 1), ux), uz) * 2 - 1;
}
/** Fractal noise, about -1..1. */
export function fbm(x, z, octaves = 4) {
  let sum = 0;
  let amp = 0.55;
  for (let i = 0; i < octaves; i++) { sum += value(x, z) * amp; x = x * 2.03 + 17.1; z = z * 2.03 - 9.7; amp *= 0.5; }
  return sum;
}

/* ---------- river ---------- */

// [x, z, full width]. It enters over a cascade on the left, passes the bridge and opens to a still basin.
const COURSE = [
  [-64, -11, 6], [-47, -13.5, 6], [-31, -16.5, 6.4], [-15, -18.3, 6.4], [0, -17.75, 6.9], [11.5, -19.6, 8.2], [21, -27, 11.5],
  [26.5, -41, 18], [26, -66, 31], [18, -106, 46], [8, -160, 62], [-2, -225, 80], [-10, -300, 100],
];

export const RIVER = (() => {
  const points = [];
  const at = (i) => COURSE[Math.min(COURSE.length - 1, Math.max(0, i))];
  for (let i = 0; i < COURSE.length - 1; i++) {
    const steps = Math.max(4, Math.round(Math.hypot(at(i + 1)[0] - at(i)[0], at(i + 1)[1] - at(i)[1]) / 2.5));
    for (let k = 0; k < steps; k++) {
      const t = k / steps;
      const spline = [0, 1, 2].map((c) => {
        const [a, b, d, e] = [at(i - 1)[c], at(i)[c], at(i + 1)[c], at(i + 2)[c]];
        return 0.5 * (2 * b + (d - a) * t + (2 * a - 5 * b + 4 * d - e) * t * t + (3 * b - a - 3 * d + e) * t * t * t);
      });
      points.push({ x: spline[0], z: spline[1], half: spline[2] / 2 });
    }
  }
  let s = 0;
  points.forEach((p, i) => {
    const a = points[Math.max(0, i - 1)];
    const b = points[Math.min(points.length - 1, i + 1)];
    const length = Math.hypot(b.x - a.x, b.z - a.z);
    p.tx = (b.x - a.x) / length;
    p.tz = (b.z - a.z) / length;
    if (i) s += Math.hypot(p.x - a.x, p.z - a.z);
    p.s = s;
  });
  return points;
})();

/** The water drops over ledges upstream of x = -27. Everything from there to the basin is one level plane. */
export function waterHeight(x) {
  if (x > -27) return WATER_Y;
  return WATER_Y + 0.5 * smooth(-27, -28.4, x) + 0.75 * smooth(-31, -32.6, x) + 0.9 * smooth(-36, -38, x) + 1.1 * smooth(-42, -44, x) + 1.3 * smooth(-50, -53, x);
}

/** Nearest place on the river: d is the signed side (+ is the near bank), out is metres from the water edge (negative in water). */
export function riverAt(x, z) {
  let best = Infinity;
  let index = 0;
  for (let i = 0; i < RIVER.length; i++) {
    const p = RIVER[i];
    const d = (p.x - x) ** 2 + (p.z - z) ** 2;
    if (d < best) { best = d; index = i; }
  }
  const p = RIVER[index];
  const dx = x - p.x;
  const dz = z - p.z;
  const along = dx * p.tx + dz * p.tz;
  const next = RIVER[Math.min(RIVER.length - 1, Math.max(0, index + Math.sign(along)))];
  const gap = Math.hypot(next.x - p.x, next.z - p.z) || 1;
  const half = lerp(p.half, next.half, clamp01(Math.abs(along) / gap));
  const tx = lerp(p.tx, next.tx, clamp01(Math.abs(along) / gap));
  const tz = lerp(p.tz, next.tz, clamp01(Math.abs(along) / gap));
  const d = -(dx * tz - dz * tx);
  const off = index === 0 || index === RIVER.length - 1 ? Math.sqrt(best) : Math.abs(d);
  return { d, out: off - half, half, s: p.s + along, tx, tz };
}

/* ---------- path ---------- */

export function deckHeight(z) {
  const dz = z - BRIDGE.zc;
  return LANDING_Y + BRIDGE.rise - BRIDGE.radius + Math.sqrt(Math.max(0, BRIDGE.radius ** 2 - dz * dz));
}

/** Height of the path along z. exact gives real treads, else the smooth ramp below them. */
export function pathHeight(z, exact = true) {
  let y = TRAIL_Y;
  for (const { z0, count, run, rise } of FLIGHTS) {
    const t = (z0 - z) / run;
    if (t <= 0) break;
    y += rise * (exact ? Math.min(count, Math.ceil(t)) : Math.min(count, t));
  }
  return y;
}

const box = (x, z, x0, x1, z0, z1) => Math.max(x0 - x, x - x1, z0 - z, z - z1); // distance outside, negative inside

/** Metres along the shrine flight from its foot, and across it. */
export function shrineStairAt(x, z) {
  const { x: x0, z: z0, dx, dz } = SHRINE_STAIRS;
  return { along: (x - x0) * dx + (z - z0) * dz, across: (x - x0) * dz - (z - z0) * dx };
}

/** Metres outside the shrine flight and its court. Negative is inside. */
export function shrineDistance(x, z) {
  const { along, across } = shrineStairAt(x, z);
  const cos = Math.cos(HAIDEN.yaw);
  const sin = Math.sin(HAIDEN.yaw);
  const [dx, dz] = [x - HAIDEN.x, z - HAIDEN.z];
  const court = SHRINE_COURT;
  return Math.min(
    box(across, along, -SHRINE_STAIRS.half, SHRINE_STAIRS.half, 0, SHRINE_STAIRS.length),
    box(dx * cos - dz * sin, dx * sin + dz * cos, court.x0, court.x1, court.z0, court.z1),
  );
}

/** Height of the shrine flight and court. exact gives real treads, else the smooth ramp below them. */
export function shrineHeight(x, z, exact = true) {
  const { count, run, rise } = SHRINE_STAIRS;
  const t = shrineStairAt(x, z).along / run;
  return TERRACE_Y + rise * Math.min(count, Math.max(0, exact ? Math.ceil(t) : t));
}

/** Metres outside the levelled ground of the route. Negative is inside. */
export function routeDistance(x, z) { return Math.min(mainRoute(x, z), shrineDistance(x, z)); }

function mainRoute(x, z) {
  return Math.min(
    (Math.hypot(x / 4.4, (z - 1.5) / 4.1) - 1) * 4.1, // trailhead
    box(x, z, -STAIR_HALF - 0.15, STAIR_HALF + 0.15, -13.6, 0),
    box(x, z, -2.7, 2.7, -7.1, -3.5), // torii landing
    box(x, z, -2.9, 2.9, -13.5, -12.05), // near bridge landing
    box(x, z, -5.6, 8, -33.6, -22.0), // far terrace
  );
}

/** Natural ground with the route cut into it. */
export function terrainHeight(x, z) {
  const river = riverAt(x, z);
  const { out } = river;
  const water = waterHeight(x);
  const rough = fbm(x * 0.35, z * 0.35, 4);
  if (out < 0) {
    const deep = Math.min(1.35, 0.42 + river.half * 0.045);
    return water - deep * (1 - Math.exp(out * 1.25)) + rough * 0.13 * clamp01(-out) + 0.02;
  }
  const bank = water + 0.02 + 0.6 * smooth(0, 1.7, out);
  const t = Math.max(0, out - 1.7);
  let hill;
  if (river.d > 0) { // near bank: the trail side
    const side = 1 + 0.85 * smooth(5, 20, Math.abs(x));
    hill = (0.17 * t + 0.3 * Math.max(0, t - 15)) * side + 0.35 * Math.max(0, t - 34);
  } else {
    const open = smooth(-34, -52, z); // the far bank rises to the shrine ridge, then steps back along the basin
    hill = 0.05 * Math.min(t, 10) + (0.5 - 0.2 * open) * Math.max(0, t - lerp(10, 15, open));
  }
  hill = hill > 46 ? 46 + (hill - 46) * 0.35 : hill;
  const wild = bank + hill + rough * (0.12 + Math.min(2.6, t * 0.075)) + fbm(x * 0.045 + 5, z * 0.045, 3) * Math.min(7, t * 0.14);
  // The shrine stands on a levelled shelf.
  const shelf = 1 - smooth(5.5, 11, Math.hypot(x - HAIDEN.x, (z - HAIDEN.z) * 1.15));
  const shaped = lerp(wild, HAIDEN_Y, shelf);
  const cut = (1 - smooth(0, 2.6, mainRoute(x, z))) * smooth(0.1, 1.5, out);
  const trail = lerp(shaped, pathHeight(z, false) - (onStairs(z) ? 0.1 : 0), cut);
  if (z > -29) return trail;
  const { along } = shrineStairAt(x, z);
  const under = along > 0 && along < SHRINE_STAIRS.length ? 0.12 : 0; // the ramp hides below the treads
  return lerp(trail, shrineHeight(x, z, false) - under, 1 - smooth(0.1, 2.4, shrineDistance(x, z)));
}

const shrineStairOutside = (x, z) => { const { along, across } = shrineStairAt(x, z); return along < 0 || Math.abs(across) > SHRINE_STAIRS.half; };
const onStairs = (z) => FLIGHTS.some(({ z0, count, run }) => z < z0 + 0.1 && z > z0 - count * run - 0.1);

/** Flat stones at the water's edge of the terrace. */
export const STEPPING_STONES = [
  { x: 5.4, z: -21.85, r: 0.52, y: 0.2 }, { x: 6.35, z: -21.35, r: 0.46, y: 0.04 }, { x: 7.3, z: -21.65, r: 0.5, y: -0.06 }, { x: 8.2, z: -22.3, r: 0.44, y: 0.02 },
];

/* ---------- the edge of the walk ---------- */

/** A place in the hall's own axes, as in SHRINE_COURT. */
const courtPlace = ([lx, lz]) => [HAIDEN.x + lx * Math.cos(HAIDEN.yaw) + lz * Math.sin(HAIDEN.yaw), HAIDEN.z - lx * Math.sin(HAIDEN.yaw) + lz * Math.cos(HAIDEN.yaw)];
/** A place on the shrine flight: metres up from its foot and metres to the right. */
const flightPlace = ([along, across]) => [SHRINE_STAIRS.x + SHRINE_STAIRS.dx * along - SHRINE_STAIRS.dz * across, SHRINE_STAIRS.z + SHRINE_STAIRS.dz * along + SHRINE_STAIRS.dx * across];

/** The kerb stones of the shrine flight. Feet may use the inner half of them, up to the rail. */
const KERB = 0.2;

/**
 * Where the walk ends at no wall, rock or water, a fence or a rail stands. PerimeterBarriers.js builds each one on its line, and the areas below end
 * on the same lines, so nobody stops in front of open ground. line: [x, z] of the posts at its corners. floor: the level of a court or a landing.
 * The lines end at things that are solid themselves: a house, a stone lantern, a lantern post, a cherry or a stone wall.
 */
export const WALK_EDGES = [
  // The gate landing over the alley stairs. The pole across the upper flight closes the rest of it.
  { id: 'gate', kind: 'shrineRail', floor: 5.8, line: [[-0.66, 7.98], [-0.66, 9.16], [0.98, 9.16]] },
  // From each house to the torii landing, and the gap between the right house and the wall of the stairs.
  { id: 'house-left', kind: 'gardenFence', line: [[-3, 0.4], [-3, -3.4]] },
  { id: 'house-right', kind: 'gardenFence', line: [[3, -0.9], [3, -3.4]] },
  { id: 'house-back', kind: 'gardenFence', line: [[3, 4.02], [3, 5.42]] },
  // Round the torii landing and down both sides of the lower steps. The stone lanterns stand in the line.
  { id: 'torii-left', kind: 'ropeRail', line: [[-3, -3.4], [-3, -7.35], [-2.08, -7.35], [-2.08, -9.02]] },
  { id: 'torii-right', kind: 'ropeRail', line: [[3, -3.4], [3, -7.35], [2.08, -7.35], [2.08, -9.02]] },
  { id: 'steps-left', kind: 'ropeRail', line: [[-2.08, -9.98], [-2.08, -11.75], [-3.42, -11.75]] },
  { id: 'steps-right', kind: 'ropeRail', line: [[2.08, -9.98], [2.08, -11.75], [3.42, -11.75]] },
  // Both ends of the terraces beside the near bridge head.
  { id: 'bridge-left', kind: 'ropeRail', floor: LANDING_Y, line: [[-6, -12.45], [-6, -13.3], [-5.62, -13.66]] },
  { id: 'bridge-right', kind: 'ropeRail', floor: LANDING_Y, line: [[6, -12.45], [6, -13.3], [5.62, -13.66]] },
  // Far terrace: the cherry stands in the west side, and the shrine flight leaves through the open corner.
  { id: 'far-west-shore', kind: 'ropeRail', line: [[-5.7, -22.6], [-5.7, -23.36]] },
  { id: 'far-west', kind: 'ropeRail', line: [[-5.7, -24.44], [-5.7, -30.5]] },
  { id: 'far-south', kind: 'ropeRail', line: [[-3.68, -33.62], [-3.4, -34.1], [8.9, -34.1], [8.9, -30.3], [9.15, -29.2], [9.85, -28.45], [10.8, -28.45], [11.6, -29.2], [12.3, -30], [13.35, -30.3], [13.6, -28.98]] },
  // Both sides of the shrine flight, over the kerb stones, so all of the tread stays open. On the right the wall of the court takes over near the top.
  { id: 'flight-west', kind: 'shrineRail', line: [[0.05, -1.5], [SHRINE_STAIRS.length, -1.5]].map(flightPlace) },
  { id: 'flight-east', kind: 'shrineRail', line: [[0.05, 1.5], [SHRINE_STAIRS.length - 1.55, 1.5]].map(flightPlace) },
  // The parapets of the court, on the inner edge of the coping, and back to the two corners of the veranda. A cherry leans in over the left one.
  { id: 'court-left', kind: 'shrineRail', floor: HAIDEN_Y, line: [[-1.95, 10.2], [-5.95, 10.2], [-6.15, 7.45], [-5.6, 6.95]].map(courtPlace) },
  { id: 'court-back', kind: 'shrineRail', floor: HAIDEN_Y, line: [[-5.6, 5.65], [-5.6, 3.05], [-4.2, 3.05]].map(courtPlace) },
  { id: 'court-right', kind: 'shrineRail', floor: HAIDEN_Y, line: [[1.6, 8.35], [2.2, 9.35], [5.3, 9.35], [5.3, 6.1], [6.85, 5.42], [6.85, -2.2], [5.5, -3.05], [4.2, -2.05]].map(courtPlace) },
];
const edgeLine = (id) => WALK_EDGES.find((edge) => edge.id === id).line;
const boxed = (x0, x1, z0, z1) => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];

/** Outlines of the ground where the visitor may stand. Houses, walls and rails stop the feet before they come to an outline, and the river stops them at the water. */
const WALK_AREAS = [
  boxed(-3, 3, -7.35, 5.6), // trailhead and torii landing
  boxed(-2.08, 2.08, -11.8, -7.3), // lower steps
  boxed(-3.6, 3.6, -12.5, -11.75), // between the two upper terraces
  boxed(-6, 6, -13.8, -12.3), // near bridge landing, with the wing walls
  // Far terrace, out to the mossy wall along the calm water and the shore beside the stepping stones.
  [[-5.7, -21.6], [-5.7, -30.5], flightPlace([0.05, -1.5]), flightPlace([0.05, 1.5]), ...edgeLine('far-south'), [13.75, -28.9], [12.9, -27.35], [11.85, -26.15], [10.75, -25.2], [9.65, -24.45], [8.72, -23.9], [9.2, -21.6]],
];
const COURT_AREA = [...edgeLine('court-right'), courtPlace([4.1, 3.15]), courtPlace([-4.1, 3.15]), ...[...edgeLine('court-left'), ...edgeLine('court-back')].reverse()];

function within(outline, x, z) {
  let inside = false;
  for (let k = 0, last = outline.length - 1; k < outline.length; last = k++) {
    const [[ax, az], [bx, bz]] = [outline[last], outline[k]];
    if ((az > z) !== (bz > z) && x < ax + ((z - az) / (bz - az)) * (bx - ax)) inside = !inside;
  }
  return inside;
}

/** Where the visitor can stand, what it sounds like and how high it is. y is the visitor's own height, so a bridge can cross ground. */
export function groundInfo(x, z) {
  if (z <= BRIDGE.z0 && z >= BRIDGE.z1) {
    if (Math.abs(x) < BRIDGE.width / 2) return { y: deckHeight(z), surface: 'wood', walkable: true };
  }
  for (const stone of STEPPING_STONES) {
    if (Math.hypot(x - stone.x, z - stone.z) < stone.r) return { y: stone.y, surface: 'stone', walkable: true };
  }
  for (let k = 1; k < STEPPING_STONES.length; k++) { // one stride takes the narrow water between two of them
    const [a, b] = [STEPPING_STONES[k - 1], STEPPING_STONES[k]];
    const [dx, dz] = [b.x - a.x, b.z - a.z];
    const t = ((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz);
    if (t > 0 && t < 1 && Math.abs((x - a.x) * dz - (z - a.z) * dx) < 0.2 * Math.hypot(dx, dz)) return { y: (t < 0.5 ? a : b).y, surface: 'stone', walkable: true };
  }
  const shrine = shrineDistance(x, z);
  const { along, across } = shrineStairAt(x, z);
  // Between the rails, and on over the head of the flight to where the court is wide.
  if (along > 0 && along < SHRINE_STAIRS.length + 0.9 && Math.abs(across) < SHRINE_STAIRS.half + KERB) return { y: shrineHeight(x, z), surface: along < SHRINE_STAIRS.length ? 'stone' : 'gravel', walkable: true };
  if (shrine < 0 || within(COURT_AREA, x, z)) {
    const court = along >= SHRINE_STAIRS.length || shrineStairOutside(x, z);
    return { y: court ? HAIDEN_Y : shrineHeight(x, z), surface: court ? 'gravel' : 'stone', walkable: true };
  }
  const outside = mainRoute(x, z);
  const { out } = riverAt(x, z);
  const walkable = out > 0.45 && WALK_AREAS.some((area) => within(area, x, z));
  const stairs = Math.abs(x) <= STAIR_HALF + 0.15 && z < -2.2 && z > -24;
  if (stairs) return { y: pathHeight(z), surface: 'stone', walkable };
  if (z < -22) return { y: outside < -0.05 && out > 1.5 && shrine > 2.4 ? TERRACE_Y : terrainHeight(x, z), surface: outside < 0 ? 'stone' : 'earth', walkable };
  if (z < -12 || (z < -3.4 && z > -7.2)) return { y: terrainHeight(x, z), surface: 'stone', walkable };
  return { y: terrainHeight(x, z), surface: 'gravel', walkable };
}
