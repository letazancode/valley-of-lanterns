/**
 * One valley wind for everything that moves. It is a pure function of place and time, made only of
 * sine waves, so the CPU version and the GLSL version below give the same answer. CPU objects (hero lantern,
 * sound) and GPU instances (lantern fleet, petals, mist) therefore feel the same gust at the same moment.
 * Units are metres, seconds and metres per second.
 */
const TAU = Math.PI * 2;
const MAX_CALM = 4;

// Gust waves travel downwind. Unrelated lengths stop a visible repeat. [length, cross slope, phase, weight]
const GUSTS = [
  [83, 0.011, 0.4, 0.40],
  [47, -0.027, 2.1, 0.28],
  [29.3, 0.041, 4.6, 0.20],
  [17.9, -0.066, 1.3, 0.12],
];

// Each wave moves at a right angle to its own direction, so the eddies are pure curl: no sources or sinks.
const EDDIES = [
  { k: [0.8, 0.35, -0.5], r: [0, 1, 0.2], length: 19, amp: 0.55, phase: 0.7, rate: 0.55 },
  { k: [-0.4, 0.7, 0.75], r: [1, 0.1, 0], length: 9.5, amp: 0.38, phase: 3.9, rate: 0.9 },
  { k: [0.65, -0.8, 0.3], r: [0.2, 0, 1], length: 5.3, amp: 0.24, phase: 5.2, rate: 1.45 },
  { k: [-0.7, -0.3, -0.85], r: [0.3, 1, 0], length: 3.1, amp: 0.15, phase: 1.8, rate: 2.3 },
].map(({ k, r, length, amp, phase, rate }) => {
  const kl = Math.hypot(...k);
  const n = k.map((v) => v / kl);
  const c = [n[1] * r[2] - n[2] * r[1], n[2] * r[0] - n[0] * r[2], n[0] * r[1] - n[1] * r[0]];
  const cl = Math.hypot(...c);
  return { k: n.map((v) => (v * TAU) / length), a: c.map((v) => (v / cl) * amp), phase, rate };
});

const smoothstep = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export class WindField {
  /** heading: the radians from +X toward +Z that the wind blows to. groundY: the valley floor height. */
  constructor({ heading = -1.2, baseSpeed = 0.9, gustSpeed = 3.4, gustTravel = 6.5, groundY = 0, calmZones = [] } = {}) {
    this.dirX = Math.cos(heading);
    this.dirZ = Math.sin(heading);
    this.baseSpeed = baseSpeed;
    this.gustSpeed = gustSpeed;
    this.gustTravel = gustTravel;
    this.groundY = groundY;
    this.uniforms = {
      uWindTime: { value: 0 },
      uWindDir: { value: [this.dirX, this.dirZ] },
      uWindSpeed: { value: [baseSpeed, gustSpeed, gustTravel, groundY] },
      uWindCalm: { value: new Float32Array(MAX_CALM * 4) },
    };
    this.setCalmZones(calmZones);
  }

  /** Sheltered places, such as the temple courtyard: { x, z, radius, strength 0..1 }. */
  setCalmZones(zones) {
    if (zones.length > MAX_CALM) throw new Error(`WindField supports ${MAX_CALM} calm zones`);
    const data = this.uniforms.uWindCalm.value.fill(0);
    zones.forEach((zone, i) => data.set([zone.x, zone.z, zone.radius, zone.strength], i * 4));
  }

  update(time) { this.uniforms.uWindTime.value = time; }

  /** 0 is a lull and 1 is the front of a strong gust. */
  getGustStrength(x, z, time) {
    const along = x * this.dirX + z * this.dirZ - this.gustTravel * time;
    const across = z * this.dirX - x * this.dirZ;
    const bend = 0.7 * Math.sin(across * 0.023 + time * 0.05);
    let sum = 0;
    for (const [length, slope, phase, weight] of GUSTS) {
      sum += weight * Math.sin((along * TAU) / length + across * slope + phase + bend);
    }
    return smoothstep(-0.35, 0.8, sum);
  }

  /** Height and shelter scale: slow at the ground, faster above the canopy and between the ridges. */
  getExposure(x, y, z) {
    const height = Math.max(0.2, y - this.groundY);
    const shear = Math.pow(Math.min(height, 10) / 10, 0.25) + 0.75 * smoothstep(9, 42, height);
    const calm = this.uniforms.uWindCalm.value;
    let open = 1;
    for (let i = 0; i < calm.length; i += 4) {
      if (calm[i + 2] <= 0) continue;
      const d = Math.hypot(x - calm[i], z - calm[i + 1]) / calm[i + 2];
      open *= 1 - calm[i + 3] * (1 - smoothstep(0.45, 1, d)) * (1 - smoothstep(6, 22, height));
    }
    return shear * open;
  }

  /** Writes the wind velocity to outVec (any object with x, y, z) and returns it. */
  sampleWind(x, y, z, time, outVec) {
    const gust = this.getGustStrength(x, z, time);
    const exposure = this.getExposure(x, y, z);
    const speed = (this.baseSpeed + this.gustSpeed * gust) * exposure;
    const turn = 0.3 * Math.sin(x * 0.031 - z * 0.027 + time * 0.17);
    const cos = Math.cos(turn);
    const sin = Math.sin(turn);
    let vx = (this.dirX * cos - this.dirZ * sin) * speed;
    let vy = 0;
    let vz = (this.dirX * sin + this.dirZ * cos) * speed;
    const stir = (0.45 + 0.9 * gust) * exposure;
    for (const { k, a, phase, rate } of EDDIES) {
      const wave = Math.cos(k[0] * x + k[1] * y + k[2] * z - rate * time + phase) * stir;
      vx += a[0] * wave;
      vy += a[1] * wave;
      vz += a[2] * wave;
    }
    outVec.x = vx;
    outVec.y = vy;
    outVec.z = vz;
    return outVec;
  }
}

const f = (value) => value.toFixed(7);
const v3 = (v) => `vec3(${v.map(f).join(', ')})`;

/** Add to a shader with WindField.uniforms. Gives float valleyGust(vec2 xz, float t) and vec3 valleyWind(vec3 p, float t). */
export const WIND_GLSL = /* glsl */ `
uniform float uWindTime;
uniform vec2 uWindDir;
uniform vec4 uWindSpeed;
uniform vec4 uWindCalm[${MAX_CALM}];
float valleyGust(vec2 p, float t) {
  float along = dot(p, uWindDir) - uWindSpeed.z * t;
  float across = p.y * uWindDir.x - p.x * uWindDir.y;
  float bend = 0.7 * sin(across * 0.023 + t * 0.05);
  float sum = 0.0;
${GUSTS.map(([length, slope, phase, weight]) => `  sum += ${f(weight)} * sin(along * ${f(TAU / length)} + across * ${f(slope)} + ${f(phase)} + bend);`).join('\n')}
  return smoothstep(-0.35, 0.8, sum);
}
float valleyExposure(vec3 p) {
  float height = max(0.2, p.y - uWindSpeed.w);
  float open = pow(min(height, 10.0) / 10.0, 0.25) + 0.75 * smoothstep(9.0, 42.0, height);
  for (int i = 0; i < ${MAX_CALM}; i++) {
    vec4 c = uWindCalm[i];
    if (c.z <= 0.0) continue;
    open *= 1.0 - c.w * (1.0 - smoothstep(0.45, 1.0, distance(p.xz, c.xy) / c.z)) * (1.0 - smoothstep(6.0, 22.0, height));
  }
  return open;
}
vec3 valleyWind(vec3 p, float t) {
  float gust = valleyGust(p.xz, t);
  float exposure = valleyExposure(p);
  float turn = 0.3 * sin(p.x * 0.031 - p.z * 0.027 + t * 0.17);
  vec2 dir = vec2(uWindDir.x * cos(turn) - uWindDir.y * sin(turn), uWindDir.x * sin(turn) + uWindDir.y * cos(turn));
  dir *= (uWindSpeed.x + uWindSpeed.y * gust) * exposure;
  vec3 eddy = vec3(0.0);
${EDDIES.map(({ k, a, phase, rate }) => `  eddy += ${v3(a)} * cos(dot(${v3(k)}, p) - ${f(rate)} * t + ${f(phase)});`).join('\n')}
  return vec3(dir.x, 0.0, dir.y) + eddy * (0.45 + 0.9 * gust) * exposure;
}
`;
