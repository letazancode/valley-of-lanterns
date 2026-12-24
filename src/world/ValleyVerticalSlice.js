import * as THREE from 'three';
import { MAX_GLOWS, SKY_GLSL, clearGlow, flicker, glowUniforms, setGlow, withDiagnostics } from '../shaders/Atmosphere.js';
import { createLampPaper } from '../shaders/WashiShader.js';
import { createBronze, createGranite, createTerrain as createGround, createTimber } from '../materials/surfaceMaterials.js';
import { createHeroLantern } from '../assets/HeroLantern.js';
import { createAbutments, createBoulders, createBridge, createLanternPost, createLaunchStones, createShrineSteps, createSteps, createStoneLantern, createTorii, mossColony } from '../assets/JapaneseArchitecture.js';
import { createRiversideTimberAlley, alleyKeepOut } from '../assets/RiversideTimberAlley.js';
import { createTempleHaiden } from '../assets/TempleHaiden.js';
import { createChochinPost, createChozuya, createEmaRack, createLanternLaunchStation } from '../assets/ShrineProps.js';
import { createCherryTrees } from '../assets/YamazakuraTree.js';
import { createCedarForest } from '../assets/CedarForest.js';
import { createGorgeGeology } from '../assets/GorgeGeology.js';
import { createPerimeterBarriers } from '../assets/PerimeterBarriers.js';
import { createValleyMicroLife } from '../assets/ValleyMicroLife.js';
import { createValleySettlement } from '../assets/ValleySettlement.js';
import { LAUNCH_SITES, createLanternFleet } from '../assets/LanternFleet.js';
import { LAUNCH_SOURCES, createMassAscentVista } from '../assets/MassAscentVista.js';
import { createFloatingToro } from '../assets/FloatingToro.js';
import { createLanternReleaseZone } from '../assets/LanternReleaseZone.js';
import { createPetals } from '../assets/SakuraPetals.js';
import { random } from '../assets/geometry.js';
import { createAscent } from './Ascent.js';
import { NO_REFLECTION, ONLY_REFLECTION, createAtmosphere } from './ValleyAtmosphere.js';
import { createRiver } from './MountainRiver.js';
import { createTerrain, createTerrainField } from './Terrain.js';
import { createToroCourse } from './toroCourse.js';
import {
  HAIDEN, HAIDEN_Y, HERO, RIVER, SHRINE_STAIRS, STEPPING_STONES, TERRACE_Y, TORII_Y, TORII_Z, TRAIL_Y, WATER_Y,
  fbm, groundInfo, riverAt, routeDistance, smooth, terrainHeight,
} from './layout.js';

/** The near lanterns that leave from the beaches. The 2,450 of MassAscentVista fill the sky behind them. */
const FLEET = 150;
const PETALS = 1000;

// Stone lanterns: a pair on the upper steps, a pair on the lower steps and one on the far shore.
const STONE_LANTERNS = [
  { x: -2.02, z: -3.0, power: 3.0 }, { x: 2.02, z: -3.0, power: 3.0 },
  { x: -2.0, z: -9.5, power: 2.8 }, { x: 2.0, z: -9.5, power: 2.8 },
  { x: 2.7, z: -24.5, power: 3.2 },
];
const POSTS = [{ x: -2.7, z: -25.6, yaw: 0.25, power: 1.7 }, { x: 6.2, z: -27.4, yaw: 2.5, power: 1.7 }];

/**
 * Flat boulders at the far water. y is the top of the stone, where a sky lantern waits.
 * The second one fills the only clear gravel between the coping of the bridge wall, the stone lantern and the cobbles of the station.
 */
const LAUNCH_STONES = [{ x: -4.2, z: -23.5 }, { x: 3.7, z: -24.1 }, { x: 5.2, z: -24.0 }, { x: 7.0, z: -24.8 }].map((p) => ({ ...p, y: TERRACE_Y + 0.2 }));
const STATION = { x: 4.5, z: -26.8, yaw: 0.12 }; // its river cobbles reach 2.3 m toward the water and stay clear of the launch stones

/** The middle of the waiting starter lantern, in metres above the trail. */
const HERO_MIDDLE = 1.12;
/** Its light on the bark and leaves behind it while it waits. */
const HERO_FOREST_LIGHT = 3;

/** A place in the hall's own axes: +X to its left hand, +Z the way it looks. */
const courtPoint = (lx, lz) => ({ x: HAIDEN.x + lx * Math.cos(HAIDEN.yaw) + lz * Math.sin(HAIDEN.yaw), z: HAIDEN.z - lx * Math.sin(HAIDEN.yaw) + lz * Math.cos(HAIDEN.yaw) });
/** A place on the shrine flight: metres up from its foot and metres to the right. */
const flightPoint = (along, across) => ({ x: SHRINE_STAIRS.x + SHRINE_STAIRS.dx * along - SHRINE_STAIRS.dz * across, z: SHRINE_STAIRS.z + SHRINE_STAIRS.dz * along + SHRINE_STAIRS.dx * across });
const CHOZUYA = { ...courtPoint(-3.6, 7.1), yaw: HAIDEN.yaw + Math.PI / 2 };
const EMA_RACK = { ...courtPoint(4.5, 6.7), yaw: HAIDEN.yaw - Math.PI / 2 };
// Paper lanterns at the foot and the head of the flight. Each arm reaches over the way, and each has a real lamp.
const CHOCHIN = [[-0.35, -1.75], [-0.35, 1.75], [SHRINE_STAIRS.length + 0.35, -1.8], [SHRINE_STAIRS.length + 0.35, 1.8]]
  .map(([along, across]) => ({ ...flightPoint(along, across), yaw: Math.atan2(-SHRINE_STAIRS.dz, SHRINE_STAIRS.dx) + (across > 0 ? Math.PI : 0), lit: true, foot: along < 0 }));
/** Things that loose rocks must not touch: { x, z, r }. */
const PLACED = [...LAUNCH_STONES.map(({ x, z }) => ({ x, z, r: 1.0 })), { x: STATION.x, z: STATION.z, r: 1.4 }, ...CHOCHIN.map(({ x, z }) => ({ x, z, r: 0.5 })), { ...CHOZUYA, r: 1.6 }, { ...EMA_RACK, r: 1.6 }];

const CHERRIES = [
  { x: -3.9, z: -0.6, height: 10.5, lean: [0.42, -0.35], spread: 6.0, girth: 0.33, seed: 3 },
  { x: 4.5, z: -5.0, height: 10.0, lean: [-0.5, -0.1], spread: 5.6, girth: 0.3, seed: 8 },
  { x: -4.6, z: -9.6, height: 9.6, lean: [0.3, -0.55], spread: 5.8, girth: 0.31, seed: 12 },
  { x: 5.3, z: -11.6, height: 8.6, lean: [-0.2, -0.75], spread: 5.8, girth: 0.28, seed: 17 },
  { x: -5.4, z: -23.9, height: 9.4, lean: [0.35, 0.6], spread: 6.0, girth: 0.32, seed: 23 },
  // On the near bank past the bend, over the water. From the crown of the bridge it frames the right edge and leaves the town open.
  { x: 28.5, z: -24.6, height: 13.5, lean: [-0.65, 0.05], spread: 7.0, girth: 0.38, seed: 47 },
  { ...courtPoint(-6.4, 5.4), height: 9.8, lean: [0.5, 0.05], spread: 5.8, girth: 0.33, seed: 37 }, // over the water pavilion of the shrine
  { x: 5.6, z: 5.9, height: 9.5, lean: [-0.5, -0.1], spread: 5.6, girth: 0.3, seed: 41 }, // behind the right house, over the shrine stairs
];

/** Where the cherry behind the shrine court leans in over the parapet, at the height of a visitor. */
const COURT_TRUNK = { ...courtPoint(-5.6, 6.3), r: 0.42 };

/** The crown of the bridge, looking down the valley. Both vista pictures stand here, so only the festival differs between them. */
const VISTA = { x: 0.4, y: 3.2, z: -17.75, yaw: -0.45, pitch: 0.04 };
/** From the front corner of the court, between the prayer rack and the head of the stairs. */
const COURT_CORNER = courtPoint(4.0, 9.1);
/**
 * Eye-height places for stills and the motion clip. The hero, torii and bridge poses also mark the clip's walk.
 * time is the scene second and ascentPhase the state of the festival, 0 to 1. The arrival, the starter lantern and the first vista
 * are quiet dusk at 0, before any lantern flies.
 */
const REVIEW_POSES = [
  { name: 'hero_closeup', x: 0.35, y: 4.0, z: 1.45, yaw: -0.2, pitch: -0.51, time: 6, ascentPhase: 0 },
  { name: 'trailhead_alley', x: -0.45, y: 4.02, z: 3.4, yaw: 0, pitch: -0.04, time: 5, ascentPhase: 0 },
  { name: 'turn_away_alley', x: -0.3, y: 4.02, z: 1.1, yaw: Math.PI, pitch: 0.04, time: 7, ascentPhase: 0 },
  { name: 'bridge_crossing', x: 0, y: 2.5, z: -14.6, yaw: 0, pitch: -0.04, time: 24, ascentPhase: 0.55 },
  { name: 'valley_vista_pre_ascent', ...VISTA, time: 4, ascentPhase: 0 },
  { name: 'valley_vista_full_ascent', ...VISTA, time: 48, ascentPhase: 1 },
  { name: 'river_reflections', x: 2.75, y: 1.35, z: -12.85, yaw: -0.5, pitch: -0.08, time: 48, ascentPhase: 1 },
  { name: 'temple_haiden', x: COURT_CORNER.x, y: HAIDEN_Y + 1.62, z: COURT_CORNER.z, yaw: HAIDEN.yaw + 0.62, pitch: 0.06, time: 38, ascentPhase: 0.85 },
  { name: 'far_shore_temple', x: 1, y: 2.2, z: -28, yaw: 0.66, pitch: 0.14, time: 38, ascentPhase: 0.85 },
  { name: 'arrival', x: 0, y: 4.02, z: 2, yaw: 0, pitch: -0.05, time: 5, ascentPhase: 0 },
  { name: 'hero_side', x: 1.55, y: 3.9, z: 0.75, yaw: 1.33, pitch: -0.4, time: 6, ascentPhase: 0 },
  { name: 'trailhead_torii', x: -0.1, y: 3.6, z: -3.6, yaw: 0, pitch: -0.02, time: 14, ascentPhase: 0.3 },
  { name: 'stone_lantern', x: -0.9, y: 3.6, z: -1.6, yaw: 0.75, pitch: -0.18, time: 10, ascentPhase: 0.2 },
  { name: 'stone_steps', x: 0, y: 3.6, z: -6.2, yaw: 0, pitch: -0.12, time: 18, ascentPhase: 0.4 },
  { name: 'river_upstream', x: -0.7, y: 3.2, z: -17.5, yaw: 1.45, pitch: -0.2, time: 30, ascentPhase: 0.7 },
  { name: 'looking_back', x: 0.6, y: 2.2, z: -26.5, yaw: 3.0, pitch: 0.02, time: 48, ascentPhase: 1 },
];

/** Cedars and undergrowth keep out of these. The buildings stand here, and the cherries need their light. */
const CLEARINGS = [
  { x: HAIDEN.x, z: HAIDEN.z, radius: 6.4 }, { ...courtPoint(0, 6.5), radius: 5.4 }, { x: 0, z: -17.75, radius: 5 }, { x: 1.5, z: -28, radius: 6.5 },
];
/** Only the tall trees keep out of these wider rings. Ferns may fill them. */
const CEDAR_FREE = [
  { x: 0, z: 1, radius: 8.5 }, { x: 0, z: -6.5, radius: 7 }, { x: 0, z: -17.75, radius: 10 }, { x: 1.5, z: -28, radius: 10.5 }, { ...courtPoint(0, 2), radius: 11 },
  ...CHERRIES.map(({ x, z }) => ({ x, z, radius: 4.2 })),
];
/** The lantern sky, the villages and the shrine stay in sight from the three places where a visitor stops. */
const CLEAR_VIEWS = [
  { x: 0, z: 2, yaw: -0.19, halfAngle: 0.25, length: 190 },
  { x: 0.4, z: -17.75, yaw: -0.4, halfAngle: 0.46, length: 260 },
  { x: 2, z: -26, yaw: -0.35, halfAngle: 0.5, length: 260 },
  { x: 1, z: -27, yaw: 0.66, halfAngle: 0.2, length: 26 },
];

/** Small carved parts: the mesh name and how near the visitor must be to see it, in metres (0: always drawn). The river mirror leaves them all out. */
const SMALL_PARTS = new Map(Object.entries({
  'haiden-eave-ends': 38, 'haiden-suzu-o': 38, 'haiden-shimenawa': 45, 'haiden-brass': 38, 'haiden-floor': 38, 'haiden-granite': 60, 'haiden-onigawara': 38,
  'chozuya-drain-stones': 16, 'chozuya-eave-ends': 32, 'chozuya-bamboo': 32, 'chozuya-basin': 36, 'chozuya-stream': 24,
  'ema-plaques': 32, 'station-river-stones': 20, 'station-coals': 14, 'station-bamboo': 26,
  'chochin-paper': 0, 'chochin-collars': 28, 'chochin-post-timber': 60, 'chochin-cord': 20, 'chochin-post-stone': 40, ChochinCollars: 28, LanternPost: 60,
  'alley-rain-chains': 34, HeroCradleCord: 22, HeroHearth: 22, HeroCradle: 40, HeroFooting: 60, StoneLantern: 60, LanternHoops: 0, ToroTimber: 0,
}));

/** From farther than this in metres, the shrine is a few rippled pixels in the river, so the mirror leaves it out. */
const SHRINE_MIRROR_REACH = 34;

/** geology.keepOut keeps the loose rocks out of the cliffs and the stone walls. */
function scatterRocks(geology) {
  const next = random(606);
  const big = [];
  const middle = [];
  const small = [];
  const inRiver = [];
  const turned = () => ({ yaw: next() * 6.28, tilt: (next() - 0.5) * 0.5 });
  // Boulders in the stream, set by hand near the bridge where the visitor looks closely.
  for (const [x, z, r] of [[-3.1, -16.4, 0.72], [-4.7, -19.1, 0.95], [-2.5, -20.3, 0.45], [-7.2, -16.7, 1.1], [-9.4, -19.6, 0.8], [-12.4, -17.0, 1.25], [3.3, -15.9, 0.5], [4.4, -20.6, 0.62], [7.6, -17.4, 0.7],
    [-15.6, -20.0, 1.0], [-18.3, -16.4, 1.3], [-21.6, -18.9, 1.0], [-25.0, -16.2, 1.4], [-28.2, -18.2, 1.3], [-31.8, -15.0, 1.5], [-35.4, -17.0, 1.4], [-39.5, -13.6, 1.6]]) {
    big.push({ x, z, y: Math.max(WATER_Y, terrainHeight(x, z) + 0.2) + r * (0.02 + next() * 0.12), s: [r * (0.95 + next() * 0.3), r * (0.85 + next() * 0.3), r * (0.85 + next() * 0.3)], ...turned() });
    inRiver.push({ x, z, r: r * 0.86 });
  }
  const buried = (x, z, r) => geology.keepOut(x, z, r * 1.2 + 0.1); // r is the size of the rock, so its side stays clear too
  const open = (x, z) => !alleyKeepOut(x, z, 0.2) && !PLACED.some((p) => Math.hypot(p.x - x, p.z - z) < p.r);
  const free = (x, z, room) => routeDistance(x, z) > room && open(x, z) && !(Math.abs(x) < 2.1 && z < -13 && z > -22.6) && !STEPPING_STONES.some((s) => Math.hypot(s.x - x, s.z - z) < s.r + room);
  for (let i = 0; i < 3000 && middle.length < 150; i++) { // both banks
    const x = (next() - 0.5) * 62 - 4;
    const z = -8 - next() * 26;
    const { out } = riverAt(x, z);
    if (out < -0.7 || out > 1.6 || !free(x, z, 0.55)) continue;
    const r = 0.2 + next() ** 2 * 0.75;
    if (buried(x, z, r)) continue;
    middle.push({ x, z, y: terrainHeight(x, z) + r * 0.12, s: [r * (1 + next() * 0.4), r * (0.75 + next() * 0.4), r], ...turned() });
  }
  for (let i = 0; i < 5000 && middle.length < 250; i++) { // rocks that hold the edge of the trail
    const x = (next() - 0.5) * 16;
    const z = 6 - next() * 40;
    const route = routeDistance(x, z);
    if (route < 0.5 || route > 1.5 || riverAt(x, z).out < 1 || !open(x, z) || STONE_LANTERNS.some((s) => Math.hypot(s.x - x, s.z - z) < 0.75) || CHERRIES.some((s) => Math.hypot(s.x - x, s.z - z) < 0.8)) continue;
    const r = 0.14 + next() ** 2 * 0.38;
    if (buried(x, z, r)) continue;
    middle.push({ x, z, y: terrainHeight(x, z) + r * 0.1, s: [r * (1 + next() * 0.5), r * (0.7 + next() * 0.4), r], ...turned() });
  }
  for (let i = 0; i < 5000 && small.length < 620; i++) { // cobbles along the wet edge
    const x = (next() - 0.5) * 40;
    const z = -11 - next() * 18;
    const { out } = riverAt(x, z);
    if (out < -1.3 || out > 0.75 || !free(x, z, 0.1)) continue;
    const r = 0.05 + next() ** 2 * 0.15;
    if (buried(x, z, r)) continue;
    small.push({ x, z, y: terrainHeight(x, z) + r * 0.2, s: [r * (1 + next() * 0.6), r * (0.6 + next() * 0.3), r], ...turned() });
  }
  for (const { x, y, z, r } of STEPPING_STONES) big.push({ x, y: y - 0.2, z, s: [r * 1.16, 0.36, r * 1.1], yaw: next() * 6.28, tilt: 0 });
  return { big, middle, small, inRiver };
}

/**
 * Weathers the coping of the riverside walls, which lies at the feet of a visitor on the bridge. Its stones had one flat top and one moss value each, so
 * they read as green blocks. The moss now follows mossColony over the joints, the arris is broken in places, and tops and edges are uneven, by about 2 cm.
 * The terraces keep their own triangles for walking. mesh: positions, normals and aRock (light, then moss up to 1, joints 1.25 and earth 2) without an index.
 * Only the coping has rounded normals, light under 4 and no earth. The courses under it have one normal for a whole face, so they stay as they are.
 */
function weatherCoping({ geometry }) {
  const { position, normal, aRock } = geometry.attributes;
  const out = { position: [], normal: [], aRock: [] };
  const relief = (x, z, up) => {
    const arris = smooth(0.15, 0.45, up) * (1 - smooth(0.85, 0.99, up));
    return smooth(0.3, 0.8, up) * (0.018 * fbm(x * 3.1, z * 3.1, 3) - 0.006) - arris * 0.075 * Math.max(0, fbm(x * 2.7 + 11, z * 2.7, 2) + 0.05);
  };
  const add = ({ p: [x, y, z], n: [nx, ny, nz], rock: [light, moss] }) => {
    const e = 0.02;
    const [slopeX, slopeZ] = [(relief(x + e, z, ny) - relief(x - e, z, ny)) / (2 * e), (relief(x, z + e, ny) - relief(x, z - e, ny)) / (2 * e)];
    const [ax, az] = [nx - slopeX * ny, nz - slopeZ * ny];
    const l = Math.hypot(ax, ny, az);
    const wander = 0.035 * smooth(0, 0.4, ny);
    out.position.push(x + wander * fbm(x * 4.1, z * 4.1 + 3, 2), y + relief(x, z, ny), z + wander * fbm(x * 4.1 + 9, z * 4.1, 2));
    out.normal.push(ax / l, ny / l, az / l);
    out.aRock.push(light, moss > 1 ? moss : -0.6 + 1.6 * mossColony(x, z));
  };
  const half = (a, b) => ({ p: a.p.map((v, k) => (v + b.p[k]) / 2), n: a.n.map((v, k) => (v + b.n[k]) / 2), rock: a.rock.map((v, k) => (v + b.rock[k]) / 2) });
  const long = (a, b) => Math.hypot(a.p[0] - b.p[0], a.p[1] - b.p[1], a.p[2] - b.p[2]) > 0.17;
  /** Cuts the longest side in two until all are short. Both triangles at a side cut it at the same place, so no gap opens. */
  const lay = (a, b, c) => {
    const [ab, bc, ca] = [long(a, b), long(b, c), long(c, a)];
    if (!ab && !bc && !ca) { add(a); add(b); add(c); return; }
    const [m, n, o] = [ab && half(a, b), bc && half(b, c), ca && half(c, a)];
    if (ab && bc && ca) { lay(a, m, o); lay(m, b, n); lay(o, n, c); lay(m, n, o); return; }
    if (ab) { if (bc) { lay(m, b, n); lay(a, m, n); lay(a, n, c); } else if (ca) { lay(a, m, o); lay(m, b, c); lay(m, c, o); } else { lay(a, m, c); lay(m, b, c); } return; }
    if (bc) { if (ca) { lay(o, n, c); lay(a, b, n); lay(a, n, o); } else { lay(a, b, n); lay(a, n, c); } return; }
    lay(a, b, o); lay(o, b, c);
  };
  for (let i = 0; i < position.count; i += 3) {
    const face = [i, i + 1, i + 2].map((k) => ({ p: [position.getX(k), position.getY(k), position.getZ(k)], n: [normal.getX(k), normal.getY(k), normal.getZ(k)], rock: [aRock.getX(k), aRock.getY(k)] }));
    const coping = face[0].rock[0] < 2 && face[0].rock[1] < 1.4 && face.some(({ n }) => n.some((v, k) => Math.abs(v - face[0].n[k]) > 1e-6));
    if (coping) lay(...face);
    else for (const { p, n, rock } of face) { out.position.push(...p); out.normal.push(...n); out.aRock.push(...rock); }
  }
  for (const [name, values] of Object.entries(out)) geometry.setAttribute(name, new THREE.Float32BufferAttribute(values, name === 'aRock' ? 2 : 3));
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
}

/** Moves the launch places of the great ascent to the piers and terraces of the town. The window of each source says when it wakes. */
function alignSources(neighborhoods) {
  return LAUNCH_SOURCES.map((source) => {
    const village = neighborhoods.find((place) => place.source === source.name);
    if (!village) return source;
    const [a, b] = village.launches;
    return { ...source, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2, axis: Math.atan2(b.z - a.z, b.x - a.x), length: Math.hypot(b.x - a.x, b.z - a.z) };
  });
}

/** The engine gives a remover only for an update. The river and the quality listeners have none, so dispose() takes back what this valley added. */
const HOOK_LISTS = ['_updates', '_prepasses', '_qualityListeners'];

/** stairShadow: the two lamps at the foot of the shrine flight cast one still shadow map each, to compare with the worked-out post shadows. */
export function createValley(engine, textures, wind, { stairShadow = false } = {}) {
  const hooksBefore = HOOK_LISTS.map((list) => new Set(engine[list]));
  const group = new THREE.Group();
  group.name = 'Valley';
  const washi = textures.get('washi');
  const lampPaper = (options) => {
    const material = createLampPaper(washi, options);
    material.userData.diagnostics = withDiagnostics(new THREE.Mesh(undefined, material)).userData.diagnosticMaterials;
    return material;
  };
  const materials = {
    granite: createGranite(textures),
    timber: createTimber(textures),
    timberDark: createTimber(textures, { tint: 0x6d6a70 }),
    straw: createTimber(textures, { tint: 0xffe9b4 }),
    paper: new THREE.MeshStandardMaterial({ color: 0xe6dcc8, roughness: 0.9, side: THREE.DoubleSide }),
    bronze: createBronze(),
    liner: lampPaper({ seams: 6 }),
    chochin: lampPaper({ ribs: 22 }),
  };

  /* ---------- objects ---------- */
  const colliders = [];
  const glows = [];
  const lanterns = [];
  const lamps = [];
  const light = (x, y, z, power, seed) => { // one real lamp, repeated for the shaders that light themselves
    const lamp = new THREE.PointLight(0xff9a48, power, 0, 2);
    lamp.position.set(x, y, z);
    group.add(lamp);
    lamps.push({ lamp, power, seed });
    glows.push({ position: lamp.position, color: lamp.color, power, seed });
    lanterns.push({ x, y, z });
  };

  /** A lamp that owns its real light. The shaders that light themselves still need its place. anchor: see setGlow. */
  const addGlow = (anchor) => { glows.push(anchor); lanterns.push(anchor.position); };

  const ascent = createAscent();
  const notifyPlayerRelease = () => ascent.notifyPlayerRelease();
  const hero = createHeroLantern(textures, { granite: createGranite(textures, { moss: 0.55 }), windField: wind, notifyPlayerRelease });
  hero.group.position.set(HERO.x, TRAIL_Y, HERO.z);
  group.add(hero.group);
  colliders.push({ ...HERO, r: hero.collider.r });
  glows.push(hero.glow); // it flies with the lantern
  lanterns.push({ x: HERO.x, y: TRAIL_Y + HERO_MIDDLE, z: HERO.z }); // the sound stays: a wax light burns on in the cradle

  const torii = createTorii(materials);
  torii.group.position.set(0, TORII_Y, TORII_Z);
  group.add(torii.group);
  for (const c of torii.colliders) colliders.push({ x: c.x, z: TORII_Z + c.z, r: c.r });

  // Dressed stone is smoother than field stone, and the lamp's warmth keeps its moss thin.
  const carved = { ...materials, granite: createGranite(textures, { moss: 0.62, relief: 0.38, tile: 0.7 }) };
  STONE_LANTERNS.forEach(({ x, z, power }, i) => {
    const made = createStoneLantern(carved, i + 1);
    const y = terrainHeight(x, z) + 0.02;
    made.group.position.set(x, y, z);
    made.group.rotation.y = i * 0.06 - 0.1 + (x < 0 ? Math.PI / 3 : -Math.PI / 3); // an open window faces the path
    group.add(made.group);
    colliders.push({ x, z, r: made.collider.r });
    light(x, y + made.lampY, z, power, i + 3);
  });
  const swings = POSTS.map(({ x, z, yaw, power }, i) => {
    const made = createLanternPost(materials, 700 + i * 10);
    const y = terrainHeight(x, z);
    made.group.position.set(x, y, z);
    made.group.rotation.y = yaw;
    group.add(made.group);
    colliders.push({ x, z, r: made.collider.r });
    light(x + Math.cos(yaw) * made.lampX, y + made.lampY, z - Math.sin(yaw) * made.lampX, power, i + 12);
    return { swing: made.swing, x, y: y + 2, z, yaw, phase: i * 2.1 };
  });

  const bridge = createBridge(materials);
  const steps = createSteps(materials);
  group.add(bridge.group, createAbutments(materials), steps);
  const mossy = createGranite(textures, { moss: 0.8 });
  const shrineSteps = createShrineSteps(mossy);
  const launchStones = createLaunchStones(createGranite(textures, { moss: 0.7 }), LAUNCH_STONES); // feet and warm lanterns keep the moss of these thin
  group.add(shrineSteps, launchStones);
  for (const { x, z } of LAUNCH_STONES) colliders.push({ x, z, r: 0.5 });

  /* ---------- alley, shrine and festival places ---------- */
  const alley = createRiversideTimberAlley({ textures, windField: wind, terrainHeightFn: terrainHeight });
  const haiden = createTempleHaiden({ textures, windField: wind, position: [HAIDEN.x, HAIDEN_Y, HAIDEN.z], rotationY: HAIDEN.yaw });
  const geology = createGorgeGeology({ textures, terrainHeightFn: terrainHeight, glowUniforms, riverAtFn: riverAt, routeDistanceFn: routeDistance, quality: 'high' });
  weatherCoping(geology.group.getObjectByName('ishigaki-riverside'));
  const chozuya = createChozuya({ textures, position: [CHOZUYA.x, HAIDEN_Y, CHOZUYA.z], rotationY: CHOZUYA.yaw });
  const emaRack = createEmaRack({ textures, windField: wind, position: [EMA_RACK.x, HAIDEN_Y, EMA_RACK.z], rotationY: EMA_RACK.yaw });
  const station = createLanternLaunchStation({ textures, position: [STATION.x, TERRACE_Y, STATION.z], rotationY: STATION.yaw });
  const chochin = CHOCHIN.map(({ x, z, yaw, lit, foot }) => createChochinPost({ textures, windField: wind, position: [x, terrainHeight(x, z), z], rotationY: yaw, light: lit, stairShadow: stairShadow && foot }));
  const places = [alley, haiden, geology, chozuya, emaRack, station, ...chochin]; // each has update(dt, time) and resolveCollision(position, radius)
  for (const place of places) group.add(place.group);
  const settlement = createValleySettlement({ textures, terrainHeightFn: terrainHeight, riverAtFn: riverAt, windField: wind });
  group.add(settlement.group); // the visitor never reaches the town, so it is not in places
  alley.glowAnchors.filter((a) => a.power > 1).forEach(addGlow);
  for (const { position, color, intensity, distance } of haiden.lightAnchors.filter((a) => a.intensity > 0)) addGlow({ position, color, power: intensity, radius: distance, seed: 1 });
  chochin.forEach((post) => addGlow(post.glowAnchor));
  addGlow(station.glowAnchor);
  /** Built floors first, then the stone terraces beside the bridge, then the ground. */
  const getGroundInfo = (x, z, y) => haiden.getGroundInfo(x, z, y) ?? alley.getGroundInfo(x, z) ?? geology.getGroundInfo?.(x, z, y) ?? groundInfo(x, z, y);
  const barriers = createPerimeterBarriers({ materials, terrainHeightFn: terrainHeight, getGroundInfo }); // where the walk ends at nothing else
  group.add(barriers.group);
  places.push(barriers);

  const rocks = scatterRocks(geology);
  rocks.middle = rocks.middle.filter(({ x, z, s }) => barriers.distance(x, z) > Math.max(s[0], s[2]) + 0.05); // no rail goes through a rock
  // Each size gets the detail that the eye can see. Only the boulders in the stream are mirrored.
  const width = ({ s }) => Math.max(...s);
  const stones = [
    createBoulders(materials, rocks.middle.filter((r) => width(r) > 0.7), 3), createBoulders(materials, rocks.middle.filter((r) => width(r) <= 0.7), 2),
    createBoulders(materials, rocks.small.filter((r) => width(r) > 0.22), 2), createBoulders(materials, rocks.small.filter((r) => width(r) <= 0.22), 1),
  ];
  group.add(createBoulders(materials, rocks.big, 6), ...stones);

  for (const tree of CHERRIES) { tree.y = terrainHeight(tree.x, tree.z); colliders.push({ x: tree.x, z: tree.z, r: tree.girth * 1.5 }); }
  const cherries = createCherryTrees(CHERRIES, textures, wind);
  const forest = createCedarForest({
    windField: wind,
    terrainHeightFn: terrainHeight,
    riverMaskFn: (x, z) => 1 - smooth(1, 3.5, riverAt(x, z).out),
    trailMaskFn: (x, z) => 1 - smooth(-0.1, 0.5, routeDistance(x, z)),
    airGlsl: SKY_GLSL,
    clearings: [...CLEARINGS, ...settlement.keepClear],
    keepClear: (x, z, reach) => (reach > 2 ? alleyKeepOut(x, z, 1.5) || CEDAR_FREE.some((c) => Math.hypot(x - c.x, z - c.z) < c.radius) : alleyKeepOut(x, z, 0.2))
      || geology.keepOut(x, z, 0.3),
    views: CLEAR_VIEWS,
  });
  const [stoneLamps, postLamps] = [lamps.slice(0, STONE_LANTERNS.length), lamps.slice(STONE_LANTERNS.length)].map((list) => list.map(({ lamp }) => lamp.position));
  const alleyLamp = (name) => alley.lightAnchors.find((a) => a.name === name).position;
  const heroForestLight = { position: hero.group.position.clone().setY(TRAIL_Y + HERO_MIDDLE), intensity: HERO_FOREST_LIGHT, radius: 13 };
  const forestLights = [
    heroForestLight,
    ...['entry-lantern', 'stair-lantern', 'gate-lanterns'].map((name) => ({ position: alleyLamp(name), intensity: 2, radius: 11 })),
    ...postLamps.map((position) => ({ position, intensity: 2, radius: 12 })), // the two posts on the far terrace
    { position: haiden.lightAnchors[0].position, intensity: 3.4, radius: 16 },
    { position: chochin[2].lightPos, intensity: 2, radius: 11 },
  ];
  forest.setLanternLights(forestLights);
  const heroRestPower = hero.glow.power;
  /** The starter lantern takes its light along the trees as it climbs. When it has gone, only the small wax light in the cradle is left. */
  const lightForest = () => {
    const { position, power } = hero.glow;
    const intensity = HERO_FOREST_LIGHT * Math.min(1, power / heroRestPower); // the lamp gains power aloft for the eye, and the bark does not need that
    if (intensity === heroForestLight.intensity && position.equals(heroForestLight.position)) return;
    heroForestLight.intensity = intensity;
    heroForestLight.position.copy(position);
    forest.setLanternLights(forestLights);
  };
  group.add(cherries.group, forest.group);

  /* ---------- ground, water and air ---------- */
  const contact = [...colliders, ...rocks.middle.map(({ x, z, s }) => ({ x, z, r: s[0] * 0.8 })), ...rocks.big.map(({ x, z, s }) => ({ x, z, r: s[0] * 0.8 }))];
  colliders.push(COURT_TRUNK); // after contact: the trunk is over the court here, not on the ground
  const shade = (x, z) => {
    let open = 1;
    if (Math.abs(x) > 34 || z > 10 || z < -40) return open;
    for (const c of contact) {
      const d = Math.abs(c.x - x) + Math.abs(c.z - z) > c.r * 2 + 1.4 ? 9 : Math.hypot(c.x - x, c.z - z);
      open *= 0.5 + 0.5 * smooth(c.r * 0.7, c.r + 0.42, d);
    }
    return Math.max(open, 0.3);
  };
  const field = createTerrainField();
  const soil = createGround(textures);
  const mirrored = createTerrain(soil, shade, { step: 0.9, growth: 1.16, tiles: [1, 1], name: 'MirrorTerrain' });
  for (const mesh of mirrored.children) mesh.layers.set(ONLY_REFLECTION);
  const ground = createTerrain(soil, shade);
  group.add(ground, mirrored);
  const river = createRiver(engine, textures, wind, [...bridge.piers, ...rocks.inRiver]);
  group.add(river.mesh);

  /* ---------- lanterns on the water and in the sky ---------- */
  const fleet = createLanternFleet({ count: FLEET, wind, washi });
  const vista = createMassAscentVista({
    windField: wind,
    sources: alignSources(settlement.neighborhoods),
    terrainHeightFn: (x, z) => Math.max(WATER_Y, terrainHeight(x, z)),
    waterLevel: WATER_Y,
  });
  const obstacles = [...bridge.piers, ...rocks.inRiver, ...STEPPING_STONES];
  const course = createToroCourse(obstacles); // the floats and the mist follow one course between the boulders
  const toro = createFloatingToro({ textures, windField: wind, riverPath: course, waterY: WATER_Y });
  const zone = createLanternReleaseZone({ textures, windField: wind, launchPoints: LAUNCH_STONES, notifyPlayerRelease });
  const microLife = createValleyMicroLife({
    windField: wind, riverPath: course, glowUniforms, waterY: WATER_Y, obstacles, canopies: CHERRIES,
    // Where warm air leaves a lantern. radius: the motes start outside the stone roofs and the paper of the waiting sky lanterns.
    lanternOrigins: [
      { x: HERO.x, y: TRAIL_Y + HERO_MIDDLE, z: HERO.z }, // round its paper and over its crown
      ...stoneLamps.map(({ x, y, z }) => ({ x, y: y + 0.15, z, radius: 0.5 })),
      ...[...postLamps, ...['entry-lantern', 'stair-lantern', 'gate-lanterns'].map(alleyLamp), ...chochin.map(({ lightPos }) => lightPos)].map(({ x, y, z }) => ({ x, y: y + 0.2, z })),
      ...LAUNCH_STONES.map(({ x, y, z }) => ({ x, y: y + 0.4, z, radius: 0.3 })),
    ],
  });
  group.add(fleet.group, vista.group, toro.group, zone.group, microLife.group);
  engine.onQuality((settings, mode, tier) => { for (const part of [forest, vista, toro, geology, microLife]) part.setQuality(tier); });
  const petals = createPetals({
    count: PETALS,
    fallen: 1500,
    wind,
    terrainField: field,
    scatter(next) {
      for (;;) {
        const x = (next() - 0.5) * 13;
        const z = 5 - next() * 38;
        const ground = getGroundInfo(x, z);
        if (ground.surface === 'wood' ? Math.abs(x) < 0.85 : riverAt(x, z).out > 0.6 && Math.abs(routeDistance(x, z)) < 4) {
          return { x, z, y: ground.y + (ground.surface === 'stone' && Math.abs(x) < 1.3 ? 0.022 : 0.012) };
        }
      }
    },
  });
  group.add(petals.group);
  engine.scene.add(group);

  // The water shows the sky, the big shapes and the lights. Low and small things stay out of its mirror.
  const unmirror = (object) => { if (object.isMesh) object.layers.set(NO_REFLECTION); };
  for (const part of [ground, ...stones, steps, shrineSteps, launchStones, chozuya.group, emaRack.group, station.group]) part.traverse(unmirror);
  group.traverse((object) => { if (SMALL_PARTS.has(object.name)) unmirror(object); });
  const shrineParts = [];
  haiden.group.traverse((object) => { if (object.isMesh && !SMALL_PARTS.has(object.name)) shrineParts.push(object); });
  // Past this distance in metres a part of this kind covers less than about two pixels at 1440p.
  const nearOnly = [];
  group.traverse((object) => {
    const reach = SMALL_PARTS.get(object.name);
    if (!reach || !object.isMesh) return;
    object.updateWorldMatrix(true, false);
    const box = new THREE.Box3().setFromObject(object);
    nearOnly.push({ object, box, reach });
  });

  const warmSources = [0, 1, 3, 5].map((i) => new THREE.Vector4(LAUNCH_SITES[i].x, 7, LAUNCH_SITES[i].z, 1));
  const air = createAtmosphere(engine, { textures, wind, terrainField: field, warmSources });

  // Nothing that casts a shadow travels, so each shadow map is drawn once and kept. The visitor's lantern fades its own shadow as it leaves.
  const shadowed = [hero.lamp, air.skylight];
  engine.onQuality(({ shadowSize }) => {
    for (const lamp of shadowed) {
      const size = lamp.isPointLight ? shadowSize / 2 : shadowSize;
      lamp.shadow.mapSize.set(size, size);
      lamp.shadow.map?.dispose();
      lamp.shadow.map = null;
      lamp.shadow.autoUpdate = false;
      lamp.shadow.needsUpdate = true;
    }
  });

  // Loose lights change place each frame: the lit sky lantern and the two nearest floats.
  // A float has no PointLight, so the stones beside it take its light from its slot (solo).
  const loose = Array.from({ length: 3 }, (_, i) => ({ position: new THREE.Vector3(), color: new THREE.Color(0xff9a48), power: 0, solo: i > 0, radius: i > 0 ? 5 : 0 }));
  const ranked = [...glows, ...loose];
  /** The shaders have room for MAX_GLOWS lamps, so the nearest ones shine. A lamp fades out before it loses its place. The lantern that the visitor let go comes first. */
  const shareGlows = (time) => {
    const active = zone.getActiveLightInfo();
    loose[0].power = active?.intensity ?? 0;
    if (active) { loose[0].position.copy(active.position); loose[0].color.copy(active.color); }
    const floats = toro.getLightPositions(engine.camera.position, 2);
    loose.slice(1).forEach((item, i) => { item.power = 0.35 * (floats[i]?.intensity ?? 0); if (floats[i]) item.position.copy(floats[i]); });
    for (const item of ranked) item.distance = !(item.power > 0) ? Infinity : item.aloft ? 0 : item.position.distanceTo(engine.camera.position);
    ranked.sort((a, b) => a.distance - b.distance);
    const edge = ranked[MAX_GLOWS].distance;
    for (let i = 0; i < MAX_GLOWS; i++) {
      const { seed, distance } = ranked[i];
      const share = edge === Infinity ? 1 : 1 - smooth(edge * 0.75, edge, distance);
      setGlow(i, ranked[i], share * (seed === undefined ? 1 : flicker(time, seed)));
    }
  };

  const breeze = { x: 0, y: 0, z: 0 };
  engine.onUpdate((dt, time) => {
    wind.update(time);
    engine.camera.updateMatrixWorld();
    ascent.update(dt, engine.player);
    for (const part of [alley, settlement, vista, fleet, zone, microLife, air]) part.setAscentPhase(ascent.phase);
    fleet.group.visible = ascent.phase > 0; // in quiet dusk no near lantern flies, so none is drawn
    for (const part of places) part.update(dt, time);
    settlement.update(dt, time);
    toro.update(dt, time, engine.camera.position);
    zone.update(dt, time, engine.player?.position);
    microLife.update(dt, time);
    hero.update(dt, time, engine.player?.position);
    lightForest();
    for (const { lamp, power, seed } of lamps) lamp.intensity = power * flicker(time, seed);
    shareGlows(time);
    materials.liner.uniforms.uFlicker.value = flicker(time, 4);
    materials.chochin.uniforms.uFlicker.value = flicker(time, 12);
    for (const { swing, x, y, z, yaw, phase } of swings) {
      wind.sampleWind(x, y, z, time, breeze);
      const gust = wind.getGustStrength(x, z, time);
      const along = breeze.x * Math.cos(yaw) - breeze.z * Math.sin(yaw);
      const sideways = breeze.x * Math.sin(yaw) + breeze.z * Math.cos(yaw);
      swing.rotation.z = along * 0.03 + Math.sin(time * 4.1 + phase) * (0.02 + 0.045 * gust);
      swing.rotation.x = -sideways * 0.03 + Math.sin(time * 3.8 + phase * 2) * (0.02 + 0.045 * gust);
    }
    fleet.setView(engine.camera, engine.canvas.height);
    petals.update(engine.camera);
    cherries.update(engine.camera);
    const shrineLayer = Math.hypot(engine.camera.position.x - HAIDEN.x, engine.camera.position.z - HAIDEN.z) < SHRINE_MIRROR_REACH ? 0 : NO_REFLECTION;
    for (const mesh of shrineParts) mesh.layers.set(shrineLayer);
    for (const { object, box, reach } of nearOnly) object.visible = box.distanceToPoint(engine.camera.position) < reach;
    air.update(time);
  });

  const hooks = HOOK_LISTS.map((list, i) => engine[list].filter((fn) => !hooksBefore[i].has(fn)));

  const push = (position, x, z, reach) => {
    const dx = position.x - x;
    const dz = position.z - z;
    const d = Math.hypot(dx, dz);
    if (d >= reach) return;
    position.x = x + (d ? dx / d : 0) * reach;
    position.z = z + (d ? dz / d : 1) * reach;
  };

  return {
    spawn: { x: 0, z: 2, yaw: 0, pitch: -0.05 },
    river: RIVER.filter((_, i) => i % 3 === 0).map((p) => ({ x: p.x, y: WATER_Y, z: p.z })),
    lanterns,
    bell: { x: HAIDEN.x, y: HAIDEN_Y + 4, z: HAIDEN.z },
    /** The first arrival on the far bank rings the temple bell. */
    reveal: { x: 0, z: -24.6, radius: 2.2 },
    getGroundInfo,
    resolveCollision(position, radius) {
      for (const place of places) place.resolveCollision(position, radius);
      for (const c of colliders) push(position, c.x, c.z, c.r + radius);
      for (const { x0, z0, z1, r } of bridge.rails) { // the rails run straight along z
        push(position, x0, Math.min(z0, Math.max(z1, position.z)), r + radius);
      }
    },
    /** Positions with the wind that carries them, so a test can prove that lanterns and petals share one wind. */
    samples: (t, n = 12) => ({ lanterns: fleet.sample(t, n), petals: petals.sample(t, n, engine.camera.position) }),
    poses: REVIEW_POSES,
    mirror: river.mirror,
    /** A number holds the festival at that phase for a picture. null gives it back to the walk. */
    setAscentPhase: (phase) => ascent.set(phase),
    getAscentPhase: () => ascent.phase,
    setPaceScale: (scale) => ascent.setPaceScale?.(scale),
    getPaceScale: () => ascent.getPaceScale?.() ?? 1,
    getAscentState: () => ascent.getState(),
    /** Lets go of the visitor's own lantern, or of the one on the nearest launch stone. Returns null when none is in reach. */
    releaseLantern: (position) => hero.tryRelease(position) ?? zone.tryReleaseNearest(position),
    /** Places for FestivalAudioEnricher. */
    soundAnchors: {
      templeChime: { x: HAIDEN.x, y: HAIDEN_Y + 3, z: HAIDEN.z },
      chozuya: chozuya.waterPoint,
      launchZone: { x: 3.5, y: TERRACE_Y + 0.6, z: -24, radius: 5 },
    },
    /** Takes the valley out of the scene and frees what its parts own. */
    dispose() {
      HOOK_LISTS.forEach((list, i) => { engine[list] = engine[list].filter((fn) => !hooks[i].includes(fn)); });
      engine.registerReflectionTarget(null);
      river.mirror.target.dispose();
      for (const part of [hero, settlement, ...places, forest, vista, toro, zone, microLife]) part.dispose?.();
      for (let i = 0; i < MAX_GLOWS; i++) clearGlow(i);
      group.removeFromParent();
    },
    counts: { lanterns: fleet.items.length + vista.getStats().lanterns, bands: fleet.bands, petals: PETALS, blossomClusters: cherries.clusters, cedars: forest.getStats().trees, undergrowth: forest.getStats().undergrowth, toro: toro.getStats().floats },
  };
}
