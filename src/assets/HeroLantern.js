import * as THREE from 'three';
import { V, attribute, beam, merge, place, squared, sweep, turn, wear } from './geometry.js';
import { createFlameMaterial, createWashiMaterial } from '../shaders/WashiShader.js';
import { createTimber } from '../materials/surfaceMaterials.js';
import { DIAGNOSTIC_GLSL, SKY_GLSL, flicker, withDiagnostics } from '../shaders/Atmosphere.js';
import { STRATA } from './MassAscentVista.js';

/**
 * The visitor's own sky lantern, on a hinoki offering table beside the path. Two hands can carry it.
 * It warms when the visitor comes near and pulls at its cords. When the visitor lets it go, it rises under the cherry arch,
 * passes over the gate and follows the valley wind out over the river, with its lamp. The cradle keeps a small wax light.
 */

const TAU = Math.PI * 2;
const rad = THREE.MathUtils.degToRad;
const clamp = THREE.MathUtils.clamp;
const mix = THREE.MathUtils.lerp;
const smooth = (a, b, x) => THREE.MathUtils.smoothstep(x, a, b);
/** The integral of smooth(a, b, x) from far below a to x. */
const smoothSum = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return (b - a) * t * t * t * (1 - t / 2) + Math.max(0, x - b); };

/* ---------- the paper bag ---------- */

/** profile: [height, radius] of the bag: a straight mouth, the widest point above the middle and a rounded crown. */
export const LANTERN = { // the festival lanterns on the launch stones
  height: 0.84, belly: 0.27, rim: 0.19, seams: 6,
  profile: [[0, 0.19], [0.1, 0.212], [0.24, 0.243], [0.4, 0.266], [0.53, 0.268], [0.65, 0.247], [0.74, 0.203], [0.8, 0.14], [0.832, 0.07], [0.84, 0.0]],
};
export const STARTER = { // the one for two hands
  height: 0.66, belly: 0.215, rim: 0.153, seams: 6,
  profile: [[0, 0.153], [0.078, 0.17], [0.188, 0.193], [0.314, 0.21], [0.417, 0.211], [0.511, 0.194], [0.582, 0.16], [0.628, 0.111], [0.654, 0.056], [0.66, 0.0]],
};
const FLAME_Y = 0.072; // above the rim

function outline(profile, count) {
  const curve = new THREE.SplineCurve(profile.map(([y, r]) => new THREE.Vector2(r, y)));
  return curve.getSpacedPoints(count).map((p) => [Math.max(0, p.x), p.y]);
}

/** The bag of six panels. arc is the distance along the paper from the rim. Panels bulge between their seams. */
export function lanternPaper(around = 192, up = 96, shape = LANTERN) {
  const rings = outline(shape.profile, up);
  const size = shape.height / LANTERN.height;
  const position = [];
  const uv = [];
  const arc = [];
  const index = [];
  let length = 0;
  rings.forEach(([r, height], j) => {
    const y = height / size; // the bulges follow the size of the bag
    if (j) length += Math.hypot(r - rings[j - 1][0], height - rings[j - 1][1]);
    const bulge = 0.036 * THREE.MathUtils.smoothstep(y, 0.01, 0.16);
    for (let i = 0; i <= around; i++) {
      const u = i / around;
      const q = (u * shape.seams) % 1;
      const sag = Math.sin(u * Math.PI * 2 + 1.1) * 0.006 + Math.sin(u * Math.PI * 4 + y * 5) * 0.004;
      const reach = r * (1 + bulge * (Math.sin(Math.PI * q) ** 0.55 - 0.72) + sag * THREE.MathUtils.smoothstep(y, 0.05, 0.4));
      const a = u * Math.PI * 2;
      position.push(Math.cos(a) * reach, height + Math.sin(a * 3) * 0.004 * size * (y / LANTERN.height) ** 3, Math.sin(a) * reach);
      uv.push(u, height / shape.height);
      arc.push(length);
      if (j && i) {
        const at = j * (around + 1) + i;
        index.push(at - 1, at - around - 1, at - around - 2, at - 1, at, at - around - 1);
      }
    }
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geometry.setAttribute('arc', new THREE.Float32BufferAttribute(arc, 1));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  // Join the normals across the first and last column.
  const { normal } = geometry.attributes;
  for (let j = 0; j <= up; j++) {
    const a = j * (around + 1);
    const b = a + around;
    const n = V(normal.getX(a) + normal.getX(b), normal.getY(a) + normal.getY(b), normal.getZ(a) + normal.getZ(b)).normalize();
    if (j === up) n.set(0, 1, 0);
    normal.setXYZ(a, n.x, n.y, n.z);
    normal.setXYZ(b, n.x, n.y, n.z);
  }
  return geometry;
}

/** Paste seams, fibres and soot keep their true size on a smaller bag. These lengths belong to the bag, so they shrink with it. */
function fitWashi(material, size) {
  const n = (value) => value.toFixed(5);
  const change = (stage, from, to) => {
    if (!material[stage].includes(from)) throw new Error(`WashiShader has changed: ${from}`);
    material[stage] = material[stage].replace(from, to);
  };
  change('vertexShader', 'smoothstep(0.74, 0.84, p.y)', `smoothstep(${n(0.74 * size)}, ${n(0.84 * size)}, p.y)`);
  for (const fold of [0.235, 0.47, 0.705]) change('fragmentShader', `line(vArc + wander, ${fold}, `, `line(vArc + wander, ${n(fold * size)}, `);
  change('fragmentShader', '(d2 + 0.03)', `(d2 + ${n(0.03 * size * size)})`); // the same fall of light from the rim to the crown
  change('fragmentShader', 'direct * 0.052', `direct * ${n(0.052 * size * size)}`);
  change('fragmentShader', 'smoothstep(0.18, 0.2, length(hit))', `smoothstep(${n(0.18 * size)}, ${n(0.2 * size)}, length(hit))`);
  // The visitor looks down on this small bag, so its crown faces the sky. It passes about 15% more amber toward the top and takes
  // less of the blue. The seams, fibres, folds and soot stay in transmit, and the crown stays near #c98952.
  change('fragmentShader', 'float bounce =', 'float crown = smoothstep(0.5, 1.0, up);\n        float bounce =');
  change('fragmentShader', 'color = warmth * light * transmit * (1.0 - slant * 0.6);', 'color = warmth * light * transmit * (1.0 - slant * 0.6) * mix(vec3(1.0), vec3(1.24, 1.15, 0.92), crown);');
  change('fragmentShader', 'color += paper * sky * 0.3;', 'color += paper * sky * 0.3 * (1.0 - 0.45 * crown);');
  change('fragmentShader', '* graze * (1.15', '* graze * (1.0 - 0.45 * crown) * (1.15');
}

/** Washi with one more value: how visible the lantern is. */
export function fadingWashi(washi, shape = LANTERN) {
  const material = createWashiMaterial(washi, { height: shape.height, flameY: FLAME_Y });
  if (shape !== LANTERN) fitWashi(material, shape.height / LANTERN.height);
  material.uniforms.uFade = { value: 1 };
  material.forceSinglePass = false; // while it fades, the far side draws first and the near side blends over it
  const source = material.fragmentShader;
  const end = source.lastIndexOf('}');
  material.fragmentShader = `uniform float uFade;\n${source.slice(0, end)}\ngl_FragColor.a *= uFade;\n}`;
  return material;
}

/* ---------- how every lantern flies ---------- */

const DAMPING = 0.12;
const MAX_LEAN = rad(9);

/** The air that carries a lantern: the live valley wind at its place, held to the speed and turn of its layer in the great ascent. Gives [x, z] in m/s. */
export function airAloft(windField, at, wind, gust, veer = -1) {
  const height = at.y - windField.groundY;
  const low = smooth(11, 19, height);
  const high = smooth(48, 62, height);
  const layer = (key) => mix(mix(STRATA[0][key], STRATA[1][key], low), STRATA[2][key], high);
  const turned = veer * layer('turn');
  const scale = (layer('speed') + layer('range') * (2 * gust - 1)) / Math.max(0.2, Math.hypot(wind.x, wind.z));
  return [(wind.x * Math.cos(turned) - wind.z * Math.sin(turned)) * scale, (wind.x * Math.sin(turned) + wind.z * Math.cos(turned)) * scale];
}

/** One axis of a damped pendulum. The wave feeds back exactly what the damping takes at this swing size. */
export function swingAxis(lantern, lean, rate, rest, size, wave, dt) {
  const w = lantern.beat;
  lantern[rate] += (w * w * (rest - lantern[lean]) - 2 * DAMPING * w * lantern[rate] + 2 * DAMPING * w * w * size * wave) * dt;
  lantern[lean] += lantern[rate] * dt;
}

/** The share of a lean of this size that shows, so it never passes nine degrees. */
export const leanLimit = (size) => (size > 1e-6 ? (MAX_LEAN * Math.tanh(size / MAX_LEAN)) / size : 1);

/* ---------- hoop, cords and flame light ---------- */

/** Bamboo and cord sit within centimetres of the flame, so they take its light directly and not from the scene lamp. */
function innerMaterial(flameY = 0.075) {
  return new THREE.ShaderMaterial({
    name: 'BambooAndCord',
    vertexColors: true,
    uniforms: { uFlicker: { value: 1 }, uFlame: { value: V(0, flameY, 0) } },
    vertexShader: /* glsl */`
      varying vec3 vColor2; varying vec3 vN; varying vec3 vW; varying vec3 vL; varying vec3 vNL;
      void main() {
        vColor2 = color; vL = position; vNL = normal;
        vN = mat3(modelMatrix) * normal;
        vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: /* glsl */`
      uniform float uFlicker; uniform vec3 uFlame;
      varying vec3 vColor2; varying vec3 vN; varying vec3 vW; varying vec3 vL; varying vec3 vNL;
      ${SKY_GLSL}
      ${DIAGNOSTIC_GLSL}
      void main() {
        vec3 n = normalize(vN);
        vec3 toFlame = uFlame - vL;
        float d2 = dot(toFlame, toFlame);
        float lit = max(dot(normalize(vNL), toFlame) / sqrt(d2) * 0.84 + 0.16, 0.0) * 0.055 / (d2 + 0.02) + 0.1; // split bamboo and paper cord pass a little light
        // Split culm: long pale fibres and a satin skin.
        float fibre = 0.86 + 0.14 * sin(vL.y * 5200.0 + sin(atan(vL.z, vL.x) * 40.0) * 2.0);
        vec3 eye = normalize(cameraPosition - vW);
        float satin = pow(max(dot(reflect(-eye, n), normalize(vec3(-0.3, 0.9, -0.2))), 0.0), 10.0) * 0.09;
        vec3 color = vColor2 * fibre * (skyAmbient(n) * 1.1 + vec3(1.0, 0.55, 0.2) * lit * uFlicker) + satin * vec3(0.4, 0.55, 0.9);
        gl_FragColor = vec4(diagnose(applyHaze(color, vW, cameraPosition), n), 1.0);
      }`,
  });
}

const tinted = (geometry, hex) => {
  const c = new THREE.Color(hex);
  return attribute(geometry, 'color', 3, () => [c.r, c.g, c.b]);
};

/** Two strands twisted round each other. */
function cordBetween(a, b, radius = 0.0011) {
  const direction = b.clone().sub(a);
  const length = direction.length();
  const turnQuaternion = new THREE.Quaternion().setFromUnitVectors(V(0, 1, 0), direction.normalize());
  const strands = [0, Math.PI].map((phase) => {
    const count = Math.max(12, Math.round(length / 0.0035));
    const points = Array.from({ length: count + 1 }, (_, i) => {
      const angle = phase + (i / count) * length * 520;
      return V(Math.cos(angle) * radius * 0.8, (i / count) * length, Math.sin(angle) * radius * 0.8);
    });
    return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points), count, radius, 5);
  });
  return merge(strands).applyQuaternion(turnQuaternion).translate(a.x, a.y, a.z);
}

/**
 * Light that falls out of the open mouth of the lantern onto the cradle and the table. The scene lamp hangs higher, so it
 * misses this. It is worked out inside the two materials, because one more real lamp would cost every surface in the valley.
 */
function warmedFromAbove(material, flame) {
  const before = material.onBeforeCompile;
  const key = material.customProgramCacheKey();
  material.onBeforeCompile = (shader, renderer) => {
    before.call(material, shader, renderer);
    Object.assign(shader.uniforms, flame);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec3 uFlameAt; uniform float uFlamePower;')
      .replace('#include <emissivemap_fragment>', /* glsl */`#include <emissivemap_fragment>
        vec3 toMouth = uFlameAt - vSurface;
        float mouthGap = dot(toMouth, toMouth);
        toMouth /= sqrt(mouthGap);
        float mouthFacing = max(dot(normal, (viewMatrix * vec4(toMouth, 0.0)).xyz) * 0.9 + 0.1, 0.0);
        // The hoop cuts the light to a cone below it.
        float mouthCone = smoothstep(0.08, 0.6, toMouth.y);
        totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.5, 0.17) * uFlamePower * mouthFacing * mouthCone * 0.3183 / (mouthGap + 0.04);`);
  };
  material.customProgramCacheKey = () => `${key}:flame`;
  return material;
}

/* ---------- the table and its cradle ---------- */

const TABLE = 0.72; // the top of the boards above the path
const RING = 0.756; // the bent hoop of the cradle
const RIM = 0.79; // the mouth of the waiting lantern, so its middle is at 1.12 m
const SEAT = STARTER.rim + 0.014; // the radius of the hoop: the mouth stands just inside it
const LAMP_UP = 0.24; // the lamp above the mouth
const HEARTH = 0.754; // the wick of the small wax light in the cradle
const around = (a, radius, y) => V(Math.cos(a) * radius, y, Math.sin(a) * radius);
const POSTS = Array.from({ length: 4 }, (_, i) => 0.55 + (i * Math.PI) / 2);

/** A round hardwood peg that stands a little proud of the post. */
const peg = (x, y, z, yaw, radius = 0.0055) => place(new THREE.CylinderGeometry(radius * 0.86, radius, 0.012, 9).rotateZ(-Math.PI / 2), x, y, z, yaw);

/** A low hassoku-an, the eight-legged offering table of a shrine: three boards, turned-up ends, two rows of thin legs. */
function tableParts() {
  const wood = [];
  for (const k of [-1, 0, 1]) wood.push(beam(V(-0.259, TABLE - 0.014, k * 0.13), V(0.259, TABLE - 0.014, k * 0.13), 0.1285, 0.028, 30 + k, { chamfer: 0.0025 }));
  for (const side of [-1, 1]) {
    const x = side * 0.2;
    wood.push(beam(V(side * 0.268, TABLE - 0.004, -0.202), V(side * 0.268, TABLE - 0.004, 0.202), 0.02, 0.05, 34 + side, { chamfer: 0.005 })); // the turned-up end
    wood.push(beam(V(x, TABLE - 0.046, -0.18), V(x, TABLE - 0.046, 0.18), 0.034, 0.036, 37 + side)); // rail under the boards
    wood.push(beam(V(x * 1.07, 0.104, -0.172), V(x * 1.07, 0.104, 0.172), 0.044, 0.036, 40 + side)); // runner on the stone
    for (const [i, z] of [-0.129, -0.043, 0.043, 0.129].entries()) {
      wood.push(sweep([V(x * 1.07, 0.118, z * 1.05), V(x * 1.03, 0.4, z * 1.02), V(x, TABLE - 0.06, z)], squared(0.021, 0.026, 0.003), { seed: 43 + side * 4 + i, up: V(0, 0, 1), caps: false }));
    }
  }
  wood.push(beam(V(-0.23, 0.3, 0), V(0.23, 0.3, 0), 0.018, 0.032, 52)); // the tie runs through both rows
  return wood;
}

/** Crossed sills, four short posts, pegs, two laps of bent wood and straw cord. No part is higher than the mouth of the lantern. */
function cradleParts() {
  const wood = [];
  const cord = [];
  const hoopAt = (radius, y) => Array.from({ length: 65 }, (_, i) => around((i / 64) * TAU, radius, y));
  for (const k of [0, 1]) { // sills, half-lapped at the middle, with lifted noses
    const points = Array.from({ length: 13 }, (_, i) => {
      const s = (i / 12) * 2 - 1;
      return around(POSTS[k], s * (SEAT + 0.037), TABLE + 0.011 + k * 0.001 + 0.006 * Math.max(0, Math.abs(s) - 0.72) / 0.28);
    });
    wood.push(sweep(points, squared(0.03, 0.022, 0.003), { seed: 60 + k, scale: (t) => { const end = Math.max(0, Math.abs(t * 2 - 1) - 0.8) / 0.2; return [1 - 0.16 * end, 1 - 0.3 * end]; } }));
  }
  POSTS.forEach((a, i) => {
    const points = [0, 0.25, 0.5, 0.75, 1].map((t) => around(a, SEAT + 0.014 + 0.004 * Math.sin(Math.PI * t), TABLE + 0.018 + (RIM - 0.006 - TABLE - 0.018) * t));
    wood.push(sweep(points, squared(0.02, 0.022, 0.003), { seed: 64 + i, up: V(-Math.sin(a), 0, Math.cos(a)), scale: (t) => { const w = 1.08 - 0.16 * t; return [w, w]; } }));
    wood.push(peg(Math.cos(a) * (SEAT + 0.0265), RING, Math.sin(a) * (SEAT + 0.0265), -a, 0.0042));
    for (let turnOf = 0; turnOf < 3; turnOf++) { // straw cord binds each post over the hoop
      const loop = new THREE.TorusGeometry(0.0138, 0.0016, 6, 20).rotateX(Math.PI / 2 + 0.05 * (turnOf % 2 ? 1 : -1));
      cord.push(place(loop, Math.cos(a) * (SEAT + 0.016), RING + 0.0135 + turnOf * 0.0029, Math.sin(a) * (SEAT + 0.016), -a));
    }
  });
  wood.push(sweep(hoopAt(SEAT, RING), squared(0.008, 0.02, 0.0018), { seed: 70, caps: false }));
  wood.push(sweep(hoopAt(SEAT + 0.0055, RING - 0.002), squared(0.0035, 0.013, 0.0009), { seed: 71, caps: false })); // a second, thinner lap
  return { wood, cord };
}

/** The lit parts under the bag: split bamboo hoop with its lashed overlap, crossed cords, wax pad and wick. */
function hoopParts() {
  const radius = STARTER.rim - 0.0015;
  const circle = Array.from({ length: 97 }, (_, i) => around((i / 96) * TAU, radius, 0.0005));
  const [culm, joint, tint] = ['#a07d48', '#4d3920', '#000000'].map((hex) => new THREE.Color(hex));
  const hoop = attribute(sweep(circle, squared(0.002, 0.007, 0.0005), { caps: false }), 'color', 3, (p) => {
    const a = Math.atan2(p.z, p.x);
    const node = Math.exp(-(((a - 0.9) / 0.018) ** 2)) + Math.exp(-(((a + 1.35) / 0.018) ** 2));
    tint.copy(culm).lerp(joint, Math.min(1, node) * 0.8);
    return [tint.r, tint.g, tint.b];
  });
  const overlap = tinted(sweep(circle.slice(8, 20).map((p) => p.clone().multiplyScalar(1.02).setY(0.0008)), squared(0.002, 0.007, 0.0005)), '#9a7d50');
  const lashings = [0.56, 1.2].map((a) => tinted(place(new THREE.TorusGeometry(0.0052, 0.0011, 6, 14), Math.cos(a) * (radius + 0.001), 0.0005, Math.sin(a) * (radius + 0.001), -a), '#cdbb94'));
  const cross = [0, Math.PI / 2].flatMap((a) => {
    const middle = V(0, a ? 0.0315 : 0.03, 0);
    return [0, Math.PI].map((side) => tinted(cordBetween(around(a + side, radius - 0.0015, 0.004), middle, 0.0014), '#b8935c'));
  });
  const pad = tinted(place(new THREE.BoxGeometry(0.055, 0.016, 0.055), 0, 0.034, 0), '#c9b184');
  const wick = tinted(place(new THREE.CylinderGeometry(0.0016, 0.002, 0.014, 7), 0, 0.048, 0), '#1c1510');
  return [hoop, overlap, ...lashings, ...cross, pad, wick];
}

function flameSheet(width, height) {
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, height).translate(0, height / 2, 0), createFlameMaterial());
  mesh.userData.skipDiagnostics = true;
  return mesh;
}

/** Warm light in the damp air round the flying lantern. A sheet that turns to each camera, also a mirrored one. */
function haloSheet(size, middle) {
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(size, size), new THREE.ShaderMaterial({
    name: 'LanternHalo',
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: { uPower: { value: 0 } },
    vertexShader: /* glsl */`
      varying vec2 vAt;
      void main() {
        vAt = uv * 2.0 - 1.0;
        vec4 c = viewMatrix * modelMatrix * vec4(0.0, ${middle.toFixed(3)}, 0.0, 1.0);
        gl_Position = projectionMatrix * (c + vec4(position.xy, 0.0, 0.0));
      }`,
    fragmentShader: /* glsl */`
      uniform float uPower;
      varying vec2 vAt;
      void main() {
        float d2 = dot(vAt, vAt);
        float edge = max(1.0 - d2, 0.0);
        gl_FragColor = vec4(vec3(1.0, 0.56, 0.24) * uPower * edge * edge / (1.0 + 9.0 * d2), 1.0);
      }`,
  }));
  mesh.name = 'HeroHalo';
  mesh.userData.skipDiagnostics = true;
  return mesh;
}

/* ---------- the lantern ---------- */

const REACH = 2.6; // metres from which the visitor can let it go
const POWER = 4.4; // candela of the lamp in the waiting lantern
const LAMP_GAIN = 0.2; // more for each metre climbed, as an eye used to the dark sees it. The light on the ground still fades
const LAMP_FADE = [14, 30]; // metres climbed while the lamp goes out. After that it lights the empty cradle
const HEARTH_POWER = 0.4;
const TOP = [120, 130]; // metres climbed while the lantern fades into the sky
const DETAIL_REACH = 5;
const INNER_REACH = 45; // farther than this, the hoop is under a pixel
const HALO = 0.055; // scene-linear light at its middle, behind the paper. More would hide the dusk round the lantern
const HALO_RISE = [1.2, 4.5]; // metres climbed while it comes up
const LIFT = 0.39; // the pivot of a flying lantern: the lift inside the bag
const MAX_STEP = 1 / 15;

/**
 * The gorge draws its evening air down the path. It leaves one open way: under the arch of the cherries and close over the
 * middle of the gate. [z, x] of that way in world metres. Behind the gate, from OPEN on, only the valley wind carries the lantern.
 */
const LANE = [[-2, 0.6], [-3.6, 0.6], [-4.4, 0.46], [-5.2, 0.2], [-5.8, -0.2], [-6.6, -0.8], [-7.6, -1.05], [-10, -1.5]];
const OPEN = [-7.5, -12];
/**
 * How the starter lantern leaves. start: it clears the cradle before it drifts. climb: metres per second at first and what the hotter air adds.
 * linger: it leaves at this share of its full pace, so the visitor sees it large and near, and has the full pace after full[1] seconds.
 * The share holds back the drift and the climb together. A slower drift alone would rise into the blossoms before the gate.
 */
export const STARTER_FLIGHT = { drift: 1.85, start: [0.35, 2], climb: [0.38, 0.665, 5.4], linger: 0.74, full: [4.5, 7.5] };

function laneAt(z, from) {
  let [lastZ, lastX] = [from.z, from.x];
  for (const [nextZ, nextX] of LANE) {
    if (z > nextZ) return mix(lastX, nextX, Math.max(0, lastZ - z) / (lastZ - nextZ));
    [lastZ, lastX] = [nextZ, nextX];
  }
  return lastX;
}

/**
 * One step of the starter lantern's flight. The scene flies it with this, so a forecast with the same steps is the flight itself.
 * flight: { age, place, speed, from }, where age is the real seconds since the release. The step moves age, place and speed.
 * wind and gust: the live wind just above its mouth, before the step. Returns the pull of the air on it, [x, z] in m/s2.
 */
export function starterStep(flight, dt, windField, wind, gust) {
  const { place: at, speed, from } = flight;
  const age = flight.age += dt;
  const { drift, start, climb, linger, full } = STARTER_FLIGHT;
  const share = mix(linger, 1, smooth(...full, age));
  const along = linger * age + (1 - linger) * smoothSum(...full, age); // the share summed over the age: how far along its plan it is
  const loose = smooth(...start, along); // the wind takes hold after it clears the cradle
  const laneZ = from.z - drift * smoothSum(...start, along);
  const guided = 1 - smooth(-OPEN[0], -OPEN[1], -at.z);
  const [airX, airZ] = airAloft(windField, at, wind, gust);
  const toX = mix(airX, 1.6 * (laneAt(at.z + speed.z * 0.35, from) - at.x) + 0.03 * wind.x * loose, guided);
  const toZ = mix(airZ, -share * drift * loose + 0.9 * (laneZ - at.z) - 0.08 * (gust - 0.5) * loose, guided);
  const follow = 1 - Math.exp(-dt / mix(1.2, 0.4, guided));
  const gainX = (toX - speed.x) * follow;
  const gainZ = (toZ - speed.z) * follow;
  speed.x += gainX;
  speed.z += gainZ;
  speed.y = share * (climb[0] + climb[1] * smooth(0, climb[2], along)) * smooth(-0.1, 0.5, along);
  at.addScaledVector(speed, dt);
  return [gainX / dt, gainZ / dt];
}

/**
 * windField: the shared valley wind. notifyPlayerRelease() and onRelease({ position, byPlayer }) run when the visitor lets it go.
 * granite: this lantern's own material, because its light is worked into it.
 */
export function createHeroLantern(textures, { granite, windField, notifyPlayerRelease = null, onRelease = null }) {
  const group = new THREE.Group();
  group.name = 'HeroLantern';

  /* ---------- the still parts ---------- */
  const slab = turn([[0, 0], [0.35, 0], [0.356, 0.05], [0.335, 0.08], [0, 0.087]], 6, { flat: true }).rotateY(0.3);
  const footing = new THREE.Mesh(slab, granite);
  const spill = { uFlameAt: { value: V(0, 0, 0) }, uFlamePower: { value: 0 } };
  warmedFromAbove(granite, spill);
  const hinoki = warmedFromAbove(createTimber(textures, { tint: 0xf2d2a4 }), spill);
  const straw = warmedFromAbove(createTimber(textures, { tint: 0xffe9b4 }), spill);
  const { wood, cord } = cradleParts();
  // Rain wets the feet. Hands and cloth keep the boards and the cradle pale.
  const aged = (p) => [0, mix(0.72, 0.06, smooth(0.1, 0.42, p.y)), 0.12 + 0.55 * smooth(TABLE - 0.05, RING, p.y)];
  const cradle = new THREE.Mesh(wear(merge([...tableParts(), ...wood]), aged), hinoki);
  const binding = new THREE.Mesh(wear(merge(cord), 0, 0.05, 0.5), straw);
  footing.name = 'HeroFooting';
  cradle.name = 'HeroCradle';
  binding.name = 'HeroCradleCord';
  for (const mesh of [footing, cradle, binding]) mesh.castShadow = mesh.receiveShadow = true;

  // The small wax light that lit the lantern. It stays when the lantern has gone.
  const dish = withDiagnostics(new THREE.Mesh(merge([
    tinted(turn([[0, 0], [0.017, 0], [0.027, 0.007], [0.0255, 0.0075], [0.016, 0.002], [0, 0.002]], 28), '#8a6248'),
    tinted(new THREE.CylinderGeometry(0.012, 0.0135, 0.008, 18).translate(0, 0.006, 0), '#cdb68c'),
    tinted(new THREE.CylinderGeometry(0.0008, 0.001, 0.006, 6).translate(0, 0.012, 0), '#1c1510'),
  ]), innerMaterial(0.024)));
  dish.name = 'HeroHearth';
  const hearth = flameSheet(0.011, 0.021);
  dish.position.y = HEARTH - 0.014;
  hearth.position.y = HEARTH - 0.001;
  group.add(footing, cradle, binding, dish, hearth);

  /* ---------- the lantern ---------- */
  const body = new THREE.Group();
  const bags = { near: lanternPaper(144, 72, STARTER), far: lanternPaper(72, 36, STARTER) };
  const paper = withDiagnostics(new THREE.Mesh(bags.near, fadingWashi(textures.get('washi'), STARTER)));
  paper.name = 'HeroPaper';
  const eye = V(0, 0, 0);
  paper.onBeforeRender = (renderer, scene, camera) => { // each camera, also a mirrored one, sees the flame from its own side
    paper.material.uniforms.uEyeLocal.value.copy(paper.worldToLocal(eye.setFromMatrixPosition(camera.matrixWorld)));
    paper.material.uniformsNeedUpdate = true;
  };
  const inner = withDiagnostics(new THREE.Mesh(merge(hoopParts()), innerMaterial()));
  const flame = flameSheet(0.036, 0.069);
  flame.position.y = 0.046;
  const halo = haloSheet(2.6, STARTER.height / 2);
  body.add(paper, inner, flame, halo);
  group.add(body);
  const papers = [paper.material, ...Object.values(paper.userData.diagnosticMaterials)];

  // One short cord beside each post holds the hoop. They slip off at the release and hang from the cradle.
  const tetherGeometry = tinted(cordBetween(V(0, 0, 0), V(0, 1, 0), 0.0011), '#b59a6a');
  const tethers = POSTS.map((post) => {
    const a = post + 0.2;
    const mesh = new THREE.Mesh(tetherGeometry, inner.material);
    mesh.userData.diagnosticMaterials = inner.userData.diagnosticMaterials;
    group.add(mesh);
    return { mesh, from: around(a, SEAT + 0.0065, RING + 0.007), knot: around(a, STARTER.rim - 0.0015, 0), held: V(0, 0, 0), hung: around(a, SEAT + 0.0105, RING - 0.024) };
  });

  const lamp = new THREE.PointLight(0xffa04e, POWER, 0, 2);
  const LAMP_REST = V(0, RIM + LAMP_UP, 0);
  lamp.position.copy(LAMP_REST);
  lamp.castShadow = true;
  lamp.shadow.camera.near = 0.12;
  lamp.shadow.camera.far = 14;
  lamp.shadow.bias = -0.003;
  lamp.shadow.radius = 5;
  lamp.shadow.intensity = 0.85;
  group.add(lamp);

  /* ---------- motion ---------- */
  const own = {
    state: 'resting', age: 0, altitude: 0, warmth: 0, gust: 0, visible: 1,
    place: V(0, 0, 0), speed: V(0, 0, 0), from: V(0, 0, 0), // the mouth of the lantern, in world metres
    beat: TAU / 1.9, phase: 0, leanX: 0, leanZ: 0, rateX: 0, rateZ: 0, yaw: 0,
  };
  const lightPos = V(0, 0, 0);
  /** One glow slot for the shaders that light themselves. It follows the lamp, so push the object itself. aloft: the lit lantern flies, so it keeps its slot. */
  const glow = { position: lightPos, color: lamp.color, power: POWER, seed: 0, aloft: false };
  const wind = { x: 0, y: 0, z: 0 };
  const viewer = V(0, 0, 0);
  let met = false; // a visitor position has arrived
  let shadowMap = null; // the map in use when the lantern left

  const flying = () => own.state === 'lifting' || own.state === 'soaring';
  const distanceTo = (p) => Math.hypot(p.x - group.position.x, p.z - group.position.z);
  const atRest = (out) => out.copy(group.position).setY(group.position.y + RIM);

  function advance(dt, time) {
    if (own.state === 'gone') return;
    const { place: at } = own;
    if (own.state === 'resting') atRest(at);
    windField.sampleWind(at.x, at.y + 0.3, at.z, time, wind);
    const gust = own.gust = windField.getGustStrength(at.x, at.z, time);
    const near = own.state === 'resting' && met ? 1 - smooth(1, REACH, distanceTo(viewer)) : 0;
    own.warmth += (near - own.warmth) * (1 - Math.exp(-dt / 0.9));
    let restX = wind.x * rad(0.85);
    let restZ = wind.z * rad(0.85);
    if (flying()) {
      const [pullX, pullZ] = starterStep(own, dt, windField, wind, gust);
      const { age } = own;
      own.altitude = at.y - own.from.y;
      own.yaw += rad(9) * smooth(0, 3, age) * dt;
      // The crown moves off first and the warm wax follows.
      const free = smooth(0, 1.5, age);
      restX = mix(restX, (pullX / 9.81) * 1.1, free);
      restZ = mix(restZ, (pullZ / 9.81) * 1.1, free);
      if (own.altitude > 2.5) own.state = 'soaring';
      if (own.altitude > TOP[1]) own.state = 'gone';
    }
    own.phase += own.beat * dt;
    const size = rad(flying() ? 3.4 + 2.2 * gust : 2.4 + 2.2 * gust + 1.2 * own.warmth);
    swingAxis(own, 'leanX', 'rateX', restX, size, Math.sin(own.phase), dt);
    swingAxis(own, 'leanZ', 'rateZ', restZ, size * 0.7, Math.cos(own.phase), dt);
  }

  const pivotOffset = V(0, 0, 0);
  const end = V(0, 0, 0);
  const mouth = V(0, 0, 0);
  const up = V(0, 1, 0);
  body.rotation.order = 'XZY';

  function pose(time) {
    const { age, warmth, gust, altitude } = own;
    const free = flying() || own.state === 'gone';
    const limit = leanLimit(Math.hypot(own.leanX, own.leanZ));
    body.rotation.set(own.leanZ * limit, own.yaw + Math.sin(time * 0.23) * 0.16 + Math.sin(time * 0.61) * 0.04, -own.leanX * limit);
    // At rest it turns about its cords. In the air it turns about the lift inside the bag.
    const pivot = free ? LIFT * smooth(0, 2, age) : 0;
    // Hot air trembles at the mouth. Beside a visitor the lantern also pulls at its cords, about every two seconds.
    const tremble = Math.sin(time * 8.1) * 0.002 + Math.sin(time * 6.3 + 1) * 0.0022;
    const tug = 0.004 * gust + warmth * (0.004 + 0.012 * Math.max(0, Math.sin(time * 2.9 + Math.sin(time * 0.7))) ** 3);
    pivotOffset.set(0, pivot, 0).applyQuaternion(body.quaternion);
    body.position.copy(own.place).sub(group.position).sub(pivotOffset);
    body.position.y += pivot + tremble + tug;
    body.updateMatrix();

    for (const { mesh, from, knot, held, hung } of tethers) {
      if (!free) held.copy(knot).applyMatrix4(body.matrix);
      end.copy(held).lerp(hung, free ? smooth(0, 0.45, age) : 0).sub(from);
      const length = end.length();
      mesh.position.copy(from);
      mesh.quaternion.setFromUnitVectors(up, end.divideScalar(length));
      mesh.scale.set(1, length, 1);
    }

    own.visible = own.state === 'gone' ? 0 : 1 - smooth(...TOP, altitude);
    body.visible = own.visible > 0;
    const far = met ? viewer.distanceTo(own.place) : 0;
    paper.geometry = far < DETAIL_REACH ? bags.near : bags.far;
    inner.visible = far < INNER_REACH;
  }

  function shine(time) {
    const { age, altitude, warmth, visible } = own;
    const free = own.state !== 'resting';
    const flare = free ? 0.28 * Math.exp(-age / 3) * (1 - Math.exp(-age * 5)) : 0; // the flame draws as the cords let go, and lights the arch on its way
    const strength = 1 + 0.16 * warmth + flare;
    const beat = flicker(time, 0);
    const bright = beat * strength;
    const { uniforms } = paper.material;
    const fire = flame.material.uniforms;
    uniforms.uFlicker.value = inner.material.uniforms.uFlicker.value = bright;
    uniforms.uDraft.value = own.gust;
    uniforms.uFade.value = visible;
    uniforms.uTime.value = fire.uTime.value = hearth.material.uniforms.uTime.value = time;
    for (const material of papers) material.transparent = visible < 1;
    fire.uFlicker.value = bright * visible;
    halo.material.uniforms.uPower.value = HALO * beat * visible * smooth(...HALO_RISE, altitude);
    halo.visible = altitude > HALO_RISE[0];
    fire.uLean.value.set(clamp((own.rateX + own.rateZ) * -1.5, -0.7, 0.7), 0);

    const small = flicker(time * 0.8, 5);
    hearth.material.uniforms.uFlicker.value = 0.5 * small;
    dish.material.uniforms.uFlicker.value = 0.35 * small;

    // The open mouth lights the cradle and the table. As it leaves, the wax light takes over.
    const left = free ? smooth(0.4, 2.6, altitude) : 0;
    mouth.set(0, 0.075, 0).applyMatrix4(body.matrix).lerp(end.set(0, HEARTH + 0.13, 0), left);
    spill.uFlameAt.value.copy(mouth).add(group.position);
    spill.uFlamePower.value = mix(0.6 * bright, 0.1 * small, left);

    glow.aloft = free && altitude < LAMP_FADE[1];
    if (!free || glow.aloft) {
      lamp.position.copy(free ? end.set(0, LAMP_UP, 0).applyMatrix4(body.matrix) : LAMP_REST);
      glow.power = POWER * strength * (1 + LAMP_GAIN * altitude) * (1 - smooth(...LAMP_FADE, altitude));
      // The kept shadow map shows the cradle as the waiting lamp saw it, so its shadows melt as the lamp leaves.
      lamp.shadow.intensity = 0.85 * (1 - smooth(0.05, 0.9, altitude));
    } else {
      if (shadowMap !== lamp.shadow.map) { shadowMap = lamp.shadow.map; lamp.shadow.needsUpdate = true; } // redrawn while the lamp was away
      lamp.position.copy(LAMP_REST);
      glow.power = HEARTH_POWER * smooth(LAMP_FADE[1], LAMP_FADE[1] + 8, altitude);
      lamp.shadow.intensity = 0.85;
    }
    lamp.intensity = glow.power * beat;
    lightPos.copy(lamp.position).add(group.position);
  }

  /** playerPos is optional. With it, the lantern warms as the visitor comes near. */
  function update(dt, time, visitor) {
    if (visitor) { met = true; viewer.copy(visitor); }
    const steps = dt > 0 ? Math.ceil(dt / MAX_STEP) : 0;
    for (let i = 1; i <= steps; i++) advance(dt / steps, time - dt + (dt * i) / steps);
    if (own.state === 'resting') atRest(own.place); // also before the first step
    pose(time);
    shine(time);
  }

  /** What the visitor could do from here. Nothing on the screen says so: the flame and the cords do. */
  function getInteractionState(playerPos) {
    const distance = distanceTo(playerPos);
    return { state: own.state, canRelease: own.state === 'resting' && distance <= REACH, distance, reach: REACH, warmth: own.warmth };
  }

  /** Lets the lantern go when it still waits and the visitor is within 2.6 m. Returns the release, or null. */
  function tryRelease(playerPos) {
    if (!getInteractionState(playerPos).canRelease) return null;
    own.state = 'lifting';
    own.age = 0;
    atRest(own.place);
    own.from.copy(own.place);
    own.speed.set(0, 0, 0);
    shadowMap = lamp.shadow.map;
    const event = { id: 'starter', position: own.place.clone(), byPlayer: true };
    onRelease?.(event);
    notifyPlayerRelease?.();
    return event;
  }

  return {
    group,
    lamp,
    light: lamp,
    lightPos,
    glow,
    paper,
    collider: { r: 0.36 },
    update,
    tryRelease,
    getInteractionState,
    getState: () => ({
      state: own.state, age: own.age, altitude: own.altitude, warmth: own.warmth, visible: own.visible,
      x: own.place.x, y: own.place.y, z: own.place.z, velocity: own.speed.toArray(), yaw: own.yaw, swingSeconds: TAU / own.beat,
      leanDegrees: THREE.MathUtils.radToDeg(Math.hypot(own.leanX, own.leanZ) * leanLimit(Math.hypot(own.leanX, own.leanZ))),
    }),
    resolveCollision(position, radius) {
      const dx = position.x - group.position.x;
      const dz = position.z - group.position.z;
      const d = Math.hypot(dx, dz);
      const reach = 0.36 + radius;
      if (d >= reach) return;
      position.x = group.position.x + (d ? dx / d : 0) * reach;
      position.z = group.position.z + (d ? dz / d : 1) * reach;
    },
    dispose() {
      group.removeFromParent();
      const owned = new Set([bags.near, bags.far]);
      group.traverse(({ geometry, material, userData }) => {
        for (const item of [geometry, material, ...Object.values(userData.diagnosticMaterials ?? {})]) if (item) owned.add(item);
      });
      for (const item of owned) item.dispose();
      lamp.dispose();
    },
  };
}
