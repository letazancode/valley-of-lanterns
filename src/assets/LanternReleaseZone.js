import * as THREE from 'three';
import { V, attribute, merge, squared, sweep } from './geometry.js';
import { LANTERN, airAloft, fadingWashi, lanternPaper, leanLimit, swingAxis } from './HeroLantern.js';
import { addInstanceState, createFlamelitMaterial, createFlames, textureSet, tinted } from './FloatingToro.js';
import { flicker, withDiagnostics } from '../shaders/Atmosphere.js';
import { festivalWaves } from '../world/Ascent.js';

/**
 * Sky lanterns on the far-bank launch stones. Each stone holds one tethered lantern. A visitor can let it go at any time, and
 * the festival does so once the near shore joins in. Before that, the lanterns glow and pull on their stones. After lift-off
 * it climbs 95 m through the wind layers, fades into the great ascent and later opens and warms again on an empty stone. Only the
 * far sky fades a lantern: on its stone the paper is always solid and always warm, dim at first and then amber.
 * A climb takes about 75 seconds, so a few more lanterns than stones keep the shore lit while others are in the sky.
 */

const TAU = Math.PI * 2;
const HOVER = 0.15; // the rim above its stone
const REACH = 2.4;
const TOP = 95;
const FADE_OUT = 6;
const KINDLE = 3.6; // seconds: the half-open bag fills, the flame takes hold and the paper warms from dim to amber
const EMBER = 0.3; // light in the paper from the moment a new lantern sits on its stone, so it never reads as a dark lump
const CADENCE = [8, 14]; // seconds between two launches of the festival
const JOINS = 0.15; // the near-shore wave at which the festival begins to let lanterns go
const CLEAR = 5; // a stone stays empty until its last lantern is this high
const SKY_SHARE = 6; // lanterns beyond one for each stone
const DETAIL_HEIGHT = 25; // above this, a coarser bag draws the same paper
const DETAIL_REACH = 14; // farther than this from the visitor, the coarser bag serves too, and the thin hoop is not drawn
const INNER_HEIGHT = 45; // above this, the hoop and cords are under a pixel
const LAMP = 9; // candela on the stone
const LAMP_GAIN = 0.35; // more for each metre climbed, as an eye used to the dark sees it. The pool on the ground still dims
const LAMP_HEIGHT = 18;
const MAX_STEP = 1 / 15;

/** Clear of the bridge steps, on the paved terrace. */
const DEFAULT_POINTS = [{ x: -4.3, y: 0.58, z: -23.6 }, { x: 3.1, y: 0.58, z: -23.3 }, { x: 5.0, y: 0.58, z: -24.3 }, { x: 7.0, y: 0.58, z: -24.9 }];

const rad = THREE.MathUtils.degToRad;
const clamp = THREE.MathUtils.clamp;
const mix = THREE.MathUtils.lerp;
const smooth = (a, b, x) => THREE.MathUtils.smoothstep(x, a, b);

function seededRandom(seed) {
  let s = seed;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ---------- hoop, crossed cords, wax pad and tether ---------- */

/** Two strands twisted round each other. */
function cord(from, to, radius = 0.0011) {
  const direction = to.clone().sub(from);
  const length = direction.length();
  const count = Math.max(8, Math.round(length / 0.006));
  const strands = [0, Math.PI].map((phase) => {
    const points = Array.from({ length: count + 1 }, (_, i) => {
      const along = (i / count) * length;
      return V(Math.cos(phase + along * 420) * radius * 0.8, along, Math.sin(phase + along * 420) * radius * 0.8);
    });
    return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points), count, radius, 4);
  });
  return merge(strands).applyQuaternion(new THREE.Quaternion().setFromUnitVectors(V(0, 1, 0), direction.normalize())).translate(from.x, from.y, from.z);
}

function innerGeometry() {
  const radius = LANTERN.rim - 0.0015;
  const circle = Array.from({ length: 73 }, (_, i) => V(Math.cos((i / 72) * TAU) * radius, 0.0005, Math.sin((i / 72) * TAU) * radius));
  const bamboo = new THREE.Color('#8f7349');
  const node = new THREE.Color('#4d3920');
  const tint = new THREE.Color();
  const hoop = attribute(sweep(circle, squared(0.002, 0.007, 0.0005), { caps: false }), 'color', 3, (p) => {
    const a = Math.atan2(p.z, p.x);
    tint.copy(bamboo).lerp(node, 0.8 * Math.max(Math.exp(-(((a - 0.9) / 0.03) ** 2)), Math.exp(-(((a + 1.35) / 0.03) ** 2))));
    return [tint.r, tint.g, tint.b];
  });
  const cords = [0, Math.PI / 2].flatMap((a) => {
    const end = V(Math.cos(a) * radius, 0.004, Math.sin(a) * radius);
    const middle = V(0, a ? 0.0315 : 0.03, 0);
    return [cord(end, middle), cord(V(-end.x, end.y, -end.z), middle)];
  });
  return merge([
    hoop,
    ...cords.map((g) => tinted(g, '#a4875a')),
    tinted(cord(V(0, -HOVER - 0.02, 0), V(0, 0.028, 0), 0.0012), '#b59a6a'), // the tether, tied to the stone
    tinted(new THREE.BoxGeometry(0.055, 0.016, 0.055).translate(0, 0.034, 0), '#c9b184'),
    tinted(new THREE.CylinderGeometry(0.0016, 0.002, 0.014, 6).translate(0, 0.048, 0), '#1c1510'),
  ]);
}

/* ---------- the zone ---------- */

/**
 * launchPoints: { x, y, z } with y at the top of each stone, in world metres. Keep the returned group at the origin.
 * onRelease({ id, stone, position, byPlayer }) runs at each lift-off, and notifyPlayerRelease() only at the visitor's own, so
 * the valley also answers a visitor who passed the starter lantern. veer matches createMassAscentVista.
 */
export function createLanternReleaseZone({ textures, windField, launchPoints = DEFAULT_POINTS, onRelease = null, notifyPlayerRelease = null, veer = -1, seed = 29 }) {
  const group = new THREE.Group();
  group.name = 'LanternReleaseZone';
  const random = seededRandom(seed);
  const between = ([a, b]) => a + (b - a) * random();
  const uTime = { value: 0 };
  const total = launchPoints.length + SKY_SHARE;

  const washi = textureSet(textures, 'washi');
  const bags = { near: lanternPaper(96, 48), far: lanternPaper(48, 24) };
  const inner = new THREE.InstancedMesh(innerGeometry(), createFlamelitMaterial(textureSet(textures, 'timber'), 0.075, uTime), total);
  inner.name = 'LanternHoops';
  inner.frustumCulled = false;
  inner.renderOrder = 1;
  const innerState = addInstanceState(inner.geometry, total);
  withDiagnostics(inner);
  const flames = createFlames(total, { width: 0.036, height: 0.069, base: 0.046 }, uTime);
  for (const mesh of [inner, flames.mesh]) mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

  const lamp = new THREE.PointLight(0xffa04e, 0, 0, 2);
  lamp.name = 'LanternReleaseLamp';
  group.add(inner, flames.mesh, lamp);

  const stones = launchPoints.map((point, index) => ({ index, point, lantern: null, last: null }));
  const eye = V(0, 0, 0);
  const lanterns = Array.from({ length: total }, (_, id) => {
    const paper = withDiagnostics(new THREE.Mesh(bags.near, fadingWashi(washi)));
    paper.name = `SkyLantern${id}`;
    paper.matrixAutoUpdate = false;
    paper.renderOrder = 2;
    paper.onBeforeRender = (renderer, scene, camera) => { // each camera, also a mirrored one, sees the flame from its own side
      paper.material.uniforms.uEyeLocal.value.copy(paper.worldToLocal(eye.setFromMatrixPosition(camera.matrixWorld)));
      paper.material.uniformsNeedUpdate = true;
    };
    group.add(paper);
    return {
      id, paper, materials: [paper.material, ...Object.values(paper.userData.diagnosticMaterials)],
      seed: 3 + id * 2.71, beat: TAU / (1.4 + random()), spin: rad(4 + 8 * random()) * (random() < 0.5 ? -1 : 1),
      state: 'idle', stone: null, age: 0, wanted: false, flights: 0,
      place: V(0, 0, 0), speed: V(0, 0, 0), altitude: 0, yaw: random() * TAU, phase: random() * TAU,
      leanX: 0, leanZ: 0, rateX: 0, rateZ: 0, visible: 0, strength: 0, gust: 0,
      matrix: new THREE.Matrix4(), quaternion: new THREE.Quaternion(),
    };
  });

  const wind = { x: 0, y: 0, z: 0 };
  const viewer = launchPoints.reduce((sum, p) => sum.add(p), V(0, 0, 0)).divideScalar(launchPoints.length);
  let visited = false; // a visitor position has arrived
  let nextRelease = between(CADENCE);
  let nearShore = 0;
  let lit = null;
  let lampLevel = 0;

  const meet = (p) => { visited = true; viewer.copy(p); };
  const fromViewer = (p) => Math.hypot(p.x - viewer.x, p.z - viewer.z);

  function kindle(lantern, stone) {
    Object.assign(lantern, { state: 'kindling', stone, age: 0, wanted: false, altitude: 0, leanX: 0, leanZ: 0, rateX: 0, rateZ: 0 });
    lantern.speed.set(0, 0, 0);
    lantern.place.set(stone.point.x, stone.point.y, stone.point.z);
    stone.lantern = stone.last = lantern;
  }

  function release(lantern, byPlayer) {
    const { stone } = lantern;
    Object.assign(lantern, { state: 'rising', age: 0 });
    lantern.flights += 1;
    stone.lantern = null;
    nextRelease = between(CADENCE);
    const event = { id: lantern.id, stone: stone.index, position: lantern.place.clone(), byPlayer };
    onRelease?.(event);
    if (byPlayer) notifyPlayerRelease?.();
    return event;
  }

  function move(lantern, dt, time) {
    const { place, speed, stone } = lantern;
    lantern.age += dt;
    windField.sampleWind(place.x, place.y + 0.5, place.z, time, wind);
    const gust = lantern.gust = windField.getGustStrength(place.x, place.z, time);
    const flying = lantern.state === 'rising' || lantern.state === 'fading';
    let restX = wind.x * rad(0.85);
    let restZ = wind.z * rad(0.85);
    if (flying) {
      const [airX, airZ] = airAloft(windField, place, wind, gust, veer);
      const follow = 1 - Math.exp(-dt / 1.2);
      const gainX = (airX - speed.x) * follow;
      const gainZ = (airZ - speed.z) * follow;
      speed.x += gainX;
      speed.z += gainZ;
      // A short lift from rest, then 0.35 to 1.35 m/s over seven seconds as the air inside gets hotter.
      speed.y = (0.35 + smooth(0, 7, lantern.age)) * smooth(-0.1, 0.5, lantern.age);
      place.addScaledVector(speed, dt);
      lantern.altitude = place.y - stone.point.y;
      lantern.yaw += lantern.spin * smooth(0, 3, lantern.age) * dt;
      // The crown moves off first and the warm fuel pad follows.
      const free = smooth(0, 1.5, lantern.age);
      restX = mix(restX, (gainX / dt / 9.81) * 1.1, free);
      restZ = mix(restZ, (gainZ / dt / 9.81) * 1.1, free);
    }
    lantern.phase += lantern.beat * dt;
    const size = rad(flying ? 4.2 + 3.2 * gust : 3.2 + 2.4 * gust);
    swingAxis(lantern, 'leanX', 'rateX', restX, size, Math.sin(lantern.phase), dt);
    swingAxis(lantern, 'leanZ', 'rateZ', restZ, size * 0.7, Math.cos(lantern.phase), dt);

    if (lantern.state === 'kindling' && lantern.age >= KINDLE) {
      Object.assign(lantern, { state: 'warming', age: 0 });
      if (lantern.wanted) release(lantern, true);
    } else if (lantern.state === 'rising' && lantern.altitude >= TOP) {
      Object.assign(lantern, { state: 'fading', age: 0 });
    } else if (lantern.state === 'fading' && lantern.age >= FADE_OUT) {
      Object.assign(lantern, { state: 'idle', visible: 0, strength: 0 });
    }
  }

  /**
   * The valley as the families lit it: each stone has a warm lantern, and the sky is empty. The walk never goes back to quiet dusk, but
   * a picture can, and the flights of a later hour must not hang in it.
   */
  function rewind() {
    for (const lantern of lanterns) {
      if (lantern.state === 'rising' || lantern.state === 'fading') Object.assign(lantern, { state: 'idle', visible: 0, strength: 0 });
    }
    for (const stone of stones) {
      if (!stone.lantern) kindle(lanterns.find((lantern) => lantern.state === 'idle'), stone);
      if (stone.lantern.state === 'kindling') Object.assign(stone.lantern, { state: 'warming', age: 0, wanted: false });
    }
    nextRelease = between(CADENCE);
    lit = null;
    lampLevel = 0;
  }

  function advance(dt, time) {
    for (const lantern of lanterns) if (lantern.state !== 'idle') move(lantern, dt, time);

    for (const stone of stones) {
      if (stone.lantern || (stone.last?.state === 'rising' && stone.last.stone === stone && stone.last.altitude < CLEAR)) continue;
      const spare = lanterns.find((lantern) => lantern.state === 'idle');
      if (spare) kindle(spare, stone);
    }

    nextRelease = Math.max(0, nextRelease - dt); // a wait that ends in the quiet dusk is over, so the first lantern leaves with the first launches
    if (nextRelease === 0 && nearShore > JOINS) {
      // The one that waited longest goes first, but the festival leaves a lantern beside the visitor for the visitor.
      let best = null;
      let bestWait = -Infinity;
      for (const lantern of lanterns) {
        if (lantern.state !== 'warming') continue;
        const wait = lantern.age - (visited && fromViewer(lantern.place) < REACH + 0.6 ? 1000 : 0);
        if (wait > bestWait) { best = lantern; bestWait = wait; }
      }
      if (best) release(best, false);
    }
  }

  /* ---------- drawing ---------- */

  const pivotOffset = V(0, 0, 0);
  const origin = V(0, 0, 0);
  const euler = new THREE.Euler(0, 0, 0, 'XZY');
  const scale = V(1, 1, 1);

  function pose(lantern, time) {
    const flying = lantern.state === 'rising' || lantern.state === 'fading';
    const { age, seed: own } = lantern;
    // On its stone a lantern is solid paper with a small flame from the start. It fills from half open while its light comes up.
    const spent = lantern.state === 'kindling' ? age / KINDLE : 1;
    const seated = mix(0.02, 1, smooth(0, 0.08, spent)); // the first third of a second, so a lit bag never pops into view
    const open = smooth(0.05, 0.72, spent);
    const heat = mix(EMBER, 1, smooth(0, 0.75, spent));
    lantern.visible = lantern.state === 'fading' ? 1 - smooth(0, FADE_OUT, age) : 1;
    lantern.strength = heat * (lantern.state === 'rising' ? 1 + 0.4 * Math.exp(-age / 1.4) * (1 - Math.exp(-age * 5)) : 1);

    const size = Math.hypot(lantern.leanX, lantern.leanZ);
    const limit = leanLimit(size) * open;
    euler.set(lantern.leanZ * limit, lantern.yaw + 0.07 * Math.sin(time * 0.37 + own), -lantern.leanX * limit);
    lantern.quaternion.setFromEuler(euler);
    // At rest it turns about the knot on the stone. In the air it turns about the lift inside the bag.
    const pivot = mix(-HOVER * open, 0.5, flying && lantern.state === 'rising' ? smooth(0, 2.5, age) : flying ? 1 : 0);
    const bob = open * (0.011 * Math.sin((time * TAU) / 0.83 + own) + 0.004 * Math.sin((time * TAU) / 0.57 + own * 1.7) + 0.012 * lantern.gust * (flying ? 0 : 1));
    pivotOffset.set(0, pivot, 0).applyQuaternion(lantern.quaternion);
    origin.copy(lantern.place).sub(pivotOffset);
    origin.y += pivot + HOVER * open + bob;
    const wide = seated * mix(0.62, 1, smooth(0, 0.45, spent));
    lantern.matrix.compose(origin, lantern.quaternion, scale.set(wide, seated * mix(0.32, 1, open), wide));
  }

  function draw(time) {
    uTime.value = time;
    let hoops = 0;
    let fires = 0;
    for (const lantern of lanterns) {
      const { paper } = lantern;
      paper.visible = lantern.state !== 'idle';
      if (!paper.visible) continue;
      pose(lantern, time);
      const { visible, strength, seed: own, altitude } = lantern;
      paper.matrix.copy(lantern.matrix);
      paper.matrixWorldNeedsUpdate = true;
      const close = fromViewer(lantern.place) < DETAIL_REACH;
      paper.geometry = altitude > DETAIL_HEIGHT || !close ? bags.far : bags.near;
      const { uniforms } = paper.material;
      if (uniforms.uTime) uniforms.uTime.value = time;
      uniforms.uFlicker.value = flicker(time, own) * strength;
      uniforms.uDraft.value = lantern.gust;
      uniforms.uFade.value = visible;
      for (const material of lantern.materials) material.transparent = visible < 1;
      const lean = clamp((lantern.rateX + lantern.rateZ) * -1.5, -0.7, 0.7);
      if (altitude < INNER_HEIGHT && close) {
        inner.setMatrixAt(hoops, lantern.matrix);
        innerState.setXYZW(hoops++, own, visible, 0, strength);
      }
      flames.mesh.setMatrixAt(fires, lantern.matrix);
      flames.state.setXYZW(fires++, own, visible, lean, strength);
    }
    inner.count = hoops;
    flames.mesh.count = fires;
    for (const attributeToSend of [inner.instanceMatrix, innerState, flames.mesh.instanceMatrix, flames.state]) attributeToSend.needsUpdate = true;
  }

  /** The lowest rising lantern near the viewer has the lamp. With none in reach, a lantern on its stone has it. */
  function lampScore(lantern) {
    if (lantern.state === 'idle' || lantern.state === 'fading' || lantern.altitude > LAMP_HEIGHT) return Infinity;
    return (lantern.state === 'rising' ? lantern.altitude : 13) + 0.6 * Math.min(14, fromViewer(lantern.place));
  }

  function shine(dt, time) {
    const best = lanterns.reduce((a, b) => (lampScore(b) < lampScore(a) ? b : a));
    const keep = lit && lampScore(lit) <= lampScore(best) + 1.5;
    // It moves only while dark, so the pool of light never jumps.
    lampLevel = clamp(lampLevel + (keep ? dt / 0.6 : -dt / 0.35), 0, 1);
    if (!keep && lampLevel === 0) lit = lampScore(best) < Infinity ? best : null;
    if (!lit) { lamp.intensity = 0; return; }
    lamp.position.set(0, 0.3, 0).applyMatrix4(lit.matrix);
    lamp.intensity = LAMP * (1 + LAMP_GAIN * lit.altitude) * lampLevel * lit.visible * lit.strength * flicker(time, lit.seed) * (1 - smooth(8, LAMP_HEIGHT, lit.altitude));
  }

  /** playerPos is optional. With it, the lamp and the festival release know where the visitor stands. */
  function update(dt, time, playerPos) {
    if (playerPos) meet(playerPos);
    const steps = Math.ceil(dt / MAX_STEP);
    for (let i = 1; i <= steps; i++) advance(dt / steps, time - dt + (dt * i) / steps);
    draw(time);
    shine(dt, time);
  }

  /** Lets go of the nearest ready lantern within 2.4 m. One that still warms up goes when it is ready. Returns the release, or null. */
  function tryReleaseNearest(playerPos) {
    meet(playerPos);
    let best = null;
    for (const { lantern, point } of stones) {
      const distance = fromViewer(point);
      if (!lantern || distance > REACH) continue;
      const score = distance + (lantern.state === 'warming' ? 0 : REACH);
      if (!best || score < best.score) best = { lantern, score };
    }
    if (!best) return null;
    if (best.lantern.state === 'warming') return release(best.lantern, true);
    best.lantern.wanted = true;
    return null;
  }

  // Families lit these before the visitor came: each stone has a warm lantern, and the sky is empty.
  stones.forEach((stone, i) => { kindle(lanterns[i], stone); });
  for (let t = -30; t < 0; t += MAX_STEP) advance(MAX_STEP, t);
  draw(0);
  shine(1, 0);

  return {
    group,
    update,
    tryReleaseNearest,
    /** Until the near shore joins in, only a visitor lets a lantern go. */
    setAscentPhase(phase) {
      const joined = nearShore > 0;
      nearShore = festivalWaves(Number.isFinite(phase) ? phase : 0).waveNearShore;
      if (joined && nearShore === 0) rewind();
    },
    /** The live lamp. Copy position, color and intensity into a glow slot so custom shaders receive the same light. */
    getActiveLightInfo: () => (lit ? {
      id: lit.id, state: lit.state, stone: lit.stone.index, altitude: lit.altitude,
      position: lamp.position.clone(), color: lamp.color.clone(), intensity: lamp.intensity,
    } : null),
    getSampleTrajectories: () => lanterns.map((l) => ({
      id: l.id, state: l.state, stone: l.stone?.index ?? null, flight: l.flights, age: l.age,
      x: l.place.x, y: l.place.y, z: l.place.z, altitude: l.altitude, velocity: l.speed.toArray(),
      leanDegrees: THREE.MathUtils.radToDeg(Math.hypot(l.leanX, l.leanZ) * leanLimit(Math.hypot(l.leanX, l.leanZ))),
      swingSeconds: TAU / l.beat, yaw: l.yaw, visible: l.visible,
    })),
    /** Paper meshes for a river reflection pass. */
    reflectionProxies: lanterns.map((l) => l.paper),
    getStats() {
      const triangles = ({ geometry }) => (geometry.index ?? geometry.attributes.position).count / 3;
      const papers = lanterns.map((l) => l.paper).filter((p) => p.visible);
      return {
        drawCalls: papers.length + 2,
        triangles: papers.reduce((sum, p) => sum + triangles(p), 0) + triangles(inner) * inner.count + triangles(flames.mesh) * flames.mesh.count,
        lanterns: total, stones: stones.length,
      };
    },
    dispose() {
      group.removeFromParent();
      for (const bag of Object.values(bags)) bag.dispose();
      for (const { materials } of lanterns) for (const material of materials) material.dispose();
      for (const mesh of [inner, flames.mesh]) {
        mesh.geometry.dispose();
        mesh.material.dispose();
        for (const material of Object.values(mesh.userData.diagnosticMaterials ?? {})) material.dispose();
        mesh.dispose();
      }
      lamp.dispose();
    },
  };
}
