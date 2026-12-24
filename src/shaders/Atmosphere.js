import * as THREE from 'three';
import { WATER_Y } from '../world/layout.js';

/**
 * One air for the whole valley: sky colours, haze, skylight and lantern light.
 * Standard materials get the haze through three's fog chunks. Custom shaders call the same functions.
 */

/* ---------- colours: written as the final screen colour, solved back through the tone curve ---------- */

const invert = (m) => new THREE.Matrix3().fromArray(m).invert();
const ACES_IN = invert([0.59719, 0.076, 0.0284, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777]);
const ACES_OUT = invert([1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602]);

/** The scene-linear light that ACESFilmic at exposure 1 shows as this sRGB colour. */
export function seen(hex) {
  const c = new THREE.Color(hex);
  const v = new THREE.Vector3(c.r, c.g, c.b).applyMatrix3(ACES_OUT);
  const solve = (y) => { // y = (v(v + a) - b) / (v(cv + d) + e)
    const t = Math.min(0.98, Math.max(0, y));
    const qa = 1 - 0.983729 * t;
    const qb = 0.0245786 - 0.432951 * t;
    const qc = -0.000090537 - 0.238081 * t;
    return (-qb + Math.sqrt(Math.max(0, qb * qb - 4 * qa * qc))) / (2 * qa);
  };
  v.set(solve(v.x), solve(v.y), solve(v.z)).applyMatrix3(ACES_IN).multiplyScalar(0.6);
  return new THREE.Color(Math.max(0, v.x), Math.max(0, v.y), Math.max(0, v.z));
}
const n = (value) => value.toFixed(6);
export const glsl = (color) => `vec3(${n(color.r)}, ${n(color.g)}, ${n(color.b)})`;

export const SKY = {
  zenith: seen('#101b3b'),
  high: seen('#182a52'),
  mid: seen('#22396a'),
  low: seen('#3b4f7a'),
  horizon: seen('#56678c'),
  dusk: seen('#9e7266'),
  duskHigh: seen('#7e6477'),
};
/** Upstream and to the left: the last light after sunset. */
export const DUSK_DIR = new THREE.Vector3(-0.93, 0, -0.36).normalize();

/** Radiance a white, open surface sends back under this sky. Lifted above the real ratio, as an eye used to the dark sees it. */
export const AMBIENT = { up: new THREE.Color(0.115, 0.165, 0.315), down: new THREE.Color(0.024, 0.03, 0.045) };

/* ---------- lantern light for shaders that do not use three's lights ---------- */

export const MAX_GLOWS = 16;
/** Metres. A lamp that names no radius of its own fades to nothing here, so the blue hour stays dark between the lamps. */
const GLOW_RADIUS = 10;
/**
 * uGlowPost: x, z, top and half width of the post that carries the lamp. uGlowRadius: where its light ends, in metres.
 * uGlowSolo: 1 for a lamp that has no PointLight, so the standard materials must take its light from here. A lamp with a
 * PointLight keeps 0, or it would light the stone twice.
 * A shader that binds only uGlowPos and uGlowColor still works: zeros in the others mean the usual radius and no post.
 */
export const glowUniforms = {
  uGlowPos: { value: Array.from({ length: MAX_GLOWS }, () => new THREE.Vector3(0, -999, 0)) },
  uGlowColor: { value: Array.from({ length: MAX_GLOWS }, () => new THREE.Color(0, 0, 0)) },
  uGlowPost: { value: new Float32Array(MAX_GLOWS * 4) },
  uGlowRadius: { value: new Float32Array(MAX_GLOWS) },
  uGlowSolo: { value: new Float32Array(MAX_GLOWS) },
};

/**
 * Puts one lamp into a slot. anchor is the glowAnchor of an asset: { position, color, power, radius, postAxis, solo }.
 * radius is in metres. postAxis is the post that carries the lamp: { x, z, top, half }. level is the flicker and any fade.
 */
export function setGlow(slot, { position, color, power, radius = 0, postAxis = null, solo = false }, level = 1, uniforms = glowUniforms) {
  uniforms.uGlowPos.value[slot].copy(position);
  uniforms.uGlowColor.value[slot].set(color).multiplyScalar(power * level);
  uniforms.uGlowRadius.value[slot] = radius;
  uniforms.uGlowSolo.value[slot] = solo ? 1 : 0;
  writePost(uniforms.uGlowPost.value, slot, postAxis);
}

export function clearGlow(slot, uniforms = glowUniforms) {
  uniforms.uGlowPos.value[slot].set(0, -999, 0);
  uniforms.uGlowColor.value[slot].setRGB(0, 0, 0);
  uniforms.uGlowRadius.value[slot] = 0;
  uniforms.uGlowSolo.value[slot] = 0;
  writePost(uniforms.uGlowPost.value, slot, null);
}

function writePost(list, slot, post) {
  if (post) list.set([post.x, post.z, post.top, post.half], slot * 4);
  else list.fill(0, slot * 4, slot * 4 + 4);
}

/* ---------- posts that stand in the light of their own lamp ---------- */

const MAX_POSTS = 8;
/** A plain number array, because three copies vectors for each material but shares a typed array. So every material reads the live posts. */
const postUniform = { value: new Float32Array(MAX_POSTS * 4) };

/**
 * An upright post that shades the real lamps within 1.3 m of it. The shadow is worked out in the light loop, so it needs no shadow map.
 * It works only for a PointLight with a distance. post: { x, z, top, half } in world metres. Returns a function that takes the post away.
 */
export function standPost(post) {
  const list = postUniform.value;
  let slot = 0;
  while (slot < MAX_POSTS && list[slot * 4 + 3] > 0) slot++;
  if (slot === MAX_POSTS) {
    console.warn(`Only ${MAX_POSTS} posts can shade their lamps`);
    return () => {};
  }
  writePost(list, slot, post);
  return () => writePost(list, slot, null);
}

export const SKY_GLSL = /* glsl */`
vec3 valleyHorizon(vec3 dir) {
  float west = max(dot(normalize(dir.xz + 1e-5), vec2(${n(DUSK_DIR.x)}, ${n(DUSK_DIR.z)})), 0.0);
  return mix(${glsl(SKY.horizon)}, ${glsl(SKY.dusk)}, pow(west, 5.0) * 0.55);
}
// Cold air pools in the gorge, so haze is dense below about 14 m and thin above it.
float valleyHaze(vec3 from, vec3 to) {
  float far = distance(from, to);
  float a = max(from.y - ${n(WATER_Y)}, 0.0) / 11.0;
  float b = max(to.y - ${n(WATER_Y)}, 0.0) / 11.0;
  float pool = abs(b - a) < 0.01 ? exp(-a) : (exp(-a) - exp(-b)) / (b - a);
  return 1.0 - exp(-(0.00072 + 0.0058 * pool) * max(far - 5.0, 0.0));
}
vec3 valleyAir(vec3 dir) {
  // Haze is a little darker and bluer than the sky behind it, and thicker air low down is paler.
  return valleyHorizon(dir) * mix(0.5, 0.86, smoothstep(-0.12, 0.16, dir.y));
}
vec3 applyHaze(vec3 color, vec3 world, vec3 eye) {
  return mix(color, valleyAir(normalize(world - eye)), valleyHaze(eye, world));
}
vec3 skyAmbient(vec3 normal) {
  return mix(${glsl(AMBIENT.down)}, ${glsl(AMBIENT.up)}, normal.y * 0.5 + 0.5);
}
`;

/**
 * The brightest gleam a surface may send back, in scene linear. A wet stone never outshines the paper lantern that it mirrors, so the shine
 * bends over from knee and never passes top. Metal keeps more. Right under a lamp the stone is bright by itself, so that light takes its share of the
 * room too. The ratio of the channels stays, so gold stays gold and does not burn to white.
 */
export const SHINE = { knee: 0.14, top: 0.4, metalTop: 1.6, share: 0.7 };
/** Guarded, because three's light loop and a custom shader can both bring it. */
export const SOFT_SHINE_GLSL = /* glsl */`
#ifndef SOFT_SHINE
#define SOFT_SHINE
vec3 softShine(vec3 light, float top) {
  float peak = max(light.r, max(light.g, light.b));
  if (peak <= ${n(SHINE.knee)}) return light;
  float room = max(top - ${n(SHINE.knee)}, 1e-3);
  return light * ((${n(SHINE.knee)} + room * (1.0 - exp((${n(SHINE.knee)} - peak) / room))) / peak);
}
#endif
`;

/** This part and GLOW_GLSL are guarded, because one shader can hold both three's light loop and the lantern slots. */
const POST_GLSL = /* glsl */`
#ifndef PAST_POST
#define PAST_POST
// The share of a lamp's light that gets past an upright post. post: x, z, top, half width.
float pastPost(vec3 lamp, vec3 p, vec4 post) {
  vec2 ray = lamp.xz - p.xz;
  vec2 toPost = post.xy - p.xz;
  float t = dot(toPost, ray) / max(dot(ray, ray), 1e-4); // where the post crosses the way to the lamp
  if (post.w <= 0.0 || t <= 0.0 || t >= 1.0) return 1.0;
  float soft = 0.01 + 0.05 * t; // the flame has a width, so the edge is crisp at the post and soft far behind it
  float shade = 1.0 - smoothstep(post.w - soft, post.w + soft, length(toPost - ray * t));
  shade *= smoothstep(post.w * 1.5, post.w * 2.2, length(toPost)); // the post does not shade its own faces
  shade *= 1.0 - smoothstep(post.z - 0.05, post.z + 0.05, mix(p.y, lamp.y, t));
  return 1.0 - 0.93 * shade; // 3.8 stops. A little light comes round it, off the paper and the stone
}
#endif
`;

export const GLOW_GLSL = /* glsl */`
#ifndef LANTERN_GLOW
#define LANTERN_GLOW
uniform vec3 uGlowPos[${MAX_GLOWS}];
uniform vec3 uGlowColor[${MAX_GLOWS}];
uniform vec4 uGlowPost[${MAX_GLOWS}];
uniform float uGlowRadius[${MAX_GLOWS}];
${POST_GLSL}
// Inverse square light of lamp i at p, with the same soft end as three's lamps. d is the way to the lamp.
float glowLevel(int i, vec3 p, vec3 d) {
  float r2 = dot(d, d);
  float reach = uGlowRadius[i] > 0.0 ? uGlowRadius[i] : ${GLOW_RADIUS.toFixed(1)};
  float edge = r2 / (reach * reach);
  if (edge >= 1.0) return 0.0;
  edge = 1.0 - edge * edge;
  return edge * edge / (r2 + 0.3) * pastPost(uGlowPos[i], p, uGlowPost[i]);
}
// Lambert light plus light that passes through from behind. through is 0 for solid things.
vec3 lanternGlow(vec3 p, vec3 normal, float through) {
  vec3 sum = vec3(0.0);
  for (int i = 0; i < ${MAX_GLOWS}; i++) {
    vec3 d = uGlowPos[i] - p;
    float level = glowLevel(i, p, d);
    if (level <= 0.0) continue;
    float facing = dot(normal, d) / sqrt(dot(d, d) + 0.12);
    sum += uGlowColor[i] * level * (max(facing, 0.0) + max(-facing, 0.0) * through) * 0.3183;
  }
  return sum;
}
// GGX for a lamp in direction l, far metres away. The paper is about 0.3 m wide, which widens the lobe. lh is the cosine for the Fresnel term.
float glowLobe(vec3 l, float far, vec3 normal, vec3 eye, float rough, out float lh) {
  vec3 h = normalize(l + eye);
  float nh = max(dot(normal, h), 0.0);
  lh = max(dot(l, h), 0.0);
  float a = min(rough * rough + 0.07 / far, 1.0);
  float q = nh * nh * (a * a - 1.0) + 1.0;
  return a * a / (3.1416 * q * q) * 0.25 / max(lh * lh, 0.1);
}
// The gleam of every lamp on water or a wet film. eye is the unit way to the viewer.
vec3 lanternGloss(vec3 p, vec3 normal, vec3 eye, float rough) {
  vec3 sum = vec3(0.0);
  for (int i = 0; i < ${MAX_GLOWS}; i++) {
    vec3 d = uGlowPos[i] - p;
    float level = glowLevel(i, p, d);
    if (level <= 0.0) continue;
    float far = sqrt(dot(d, d) + 0.12);
    float lh;
    float lobe = glowLobe(d / far, far, normal, eye, rough, lh);
    sum += uGlowColor[i] * level * max(dot(normal, d / far), 0.0) * lobe * (0.02 + 0.98 * pow(max(1.0 - lh, 0.0), 5.0));
  }
  return sum;
}
#endif
`;

/**
 * Diffuse and wet light on a standard material from the lamps that have no PointLight (uGlowSolo).
 * Put LOCAL_GLOW_PBR_GLSL after #include <common>, bind glowUniforms, and put LOCAL_GLOW_PBR_APPLY after #include <lights_fragment_begin>.
 */
export const LOCAL_GLOW_PBR_GLSL = /* glsl */`
${GLOW_GLSL}
uniform float uGlowSolo[${MAX_GLOWS}];
void localGlow(vec3 p, vec3 normal, vec3 eye, vec3 diffuse, vec3 f0, float rough, inout vec3 diffuseLight, inout vec3 specularLight) {
  for (int i = 0; i < ${MAX_GLOWS}; i++) {
    if (uGlowSolo[i] < 0.5) continue;
    vec3 d = uGlowPos[i] - p;
    float level = glowLevel(i, p, d);
    if (level <= 0.0) continue;
    float far = sqrt(dot(d, d) + 0.12);
    float nl = dot(normal, d) / far;
    if (nl <= 0.0) continue;
    vec3 light = uGlowColor[i] * level * nl;
    float lh;
    float lobe = glowLobe(d / far, far, normal, eye, rough, lh);
    diffuseLight += light * diffuse * 0.3183;
    specularLight += light * lobe * (f0 + (1.0 - f0) * pow(max(1.0 - lh, 0.0), 5.0));
  }
}
`;
/** The world place, normal and eye way of a standard fragment. */
const WORLD_FRAGMENT = /* glsl */`
        vec3 glowAt = ((vec4(-vViewPosition, 1.0) - viewMatrix[3]) * viewMatrix).xyz;
        vec3 glowNormal = normalize(normal * mat3(viewMatrix));
        vec3 glowEye = normalize(cameraPosition - glowAt);`;
export const LOCAL_GLOW_PBR_APPLY = /* glsl */`{${WORLD_FRAGMENT}
        localGlow(glowAt, glowNormal, glowEye, material.diffuseContribution, material.specularColorBlended, material.roughness, reflectedLight.directDiffuse, reflectedLight.directSpecular);
      }`;

/** Lays the gleam of the lantern slots on a wet standard material, after the material's own patches. It joins the direct shine, under the same ceiling. */
export function addLanternGloss(material, strength = 1) {
  const before = material.onBeforeCompile;
  const key = material.customProgramCacheKey();
  material.onBeforeCompile = (shader, renderer) => {
    before.call(material, shader, renderer);
    Object.assign(shader.uniforms, glowUniforms, { uWetGloss: { value: strength } });
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nuniform float uWetGloss;\n${GLOW_GLSL}`)
      .replace('#include <lights_fragment_end>', /* glsl */`{${WORLD_FRAGMENT}
        reflectedLight.directSpecular += lanternGloss(glowAt, glowNormal, glowEye, roughnessFactor) * uWetGloss;
      }
      #include <lights_fragment_end>`);
  };
  material.customProgramCacheKey = () => `${key}-lantern-gloss`;
  return material;
}

// Every material compiled after this line shares the valley haze. It replaces three's flat fog colour.
THREE.ShaderChunk.fog_pars_vertex = '#ifdef USE_FOG\n varying vec3 vFogWorld;\n#endif';
THREE.ShaderChunk.fog_vertex = '#ifdef USE_FOG\n vFogWorld = cameraPosition + mvPosition.xyz * mat3(viewMatrix);\n#endif';
THREE.ShaderChunk.fog_pars_fragment = `#ifdef USE_FOG\n varying vec3 vFogWorld;\n uniform vec3 fogColor; uniform float fogDensity;\n${SKY_GLSL}\n#endif`;
THREE.ShaderChunk.fog_fragment = '#ifdef USE_FOG\n gl_FragColor.rgb = applyHaze(gl_FragColor.rgb, vFogWorld, cameraPosition);\n#endif';

/* ---------- diagnostics for custom shaders ---------- */

/**
 * A custom shader ends with: DIAGNOSTIC_OUT(color, normal). White and normals views reuse the same vertex motion.
 */
export const DIAGNOSTIC_GLSL = /* glsl */`
#ifndef VIEW_MODE
  #define VIEW_MODE 0
#endif
vec3 diagnose(vec3 color, vec3 worldNormal) {
#if VIEW_MODE == 1
  return vec3(0.58) * (skyAmbient(worldNormal) * 1.0 + vec3(0.05) * max(dot(worldNormal, normalize(vec3(0.3, 0.9, 0.35))), 0.0));
#elif VIEW_MODE == 2
  return normalize((viewMatrix * vec4(worldNormal, 0.0)).xyz) * 0.5 + 0.5;
#else
  return color;
#endif
}
`;

export function variantOf(source, defines) {
  const { uniforms } = source;
  source.uniforms = {}; // the copy shares live values, so do not duplicate them
  const material = source.clone();
  source.uniforms = material.uniforms = uniforms;
  material.defines = { ...source.defines, ...defines };
  return material;
}

export function withDiagnostics(mesh) {
  const { material } = mesh;
  mesh.userData.diagnosticMaterials = { white: variantOf(material, { VIEW_MODE: 1 }), normals: variantOf(material, { VIEW_MODE: 2 }) };
  return mesh;
}

/* ---------- flame light ---------- */

/** Wax flame brightness: a fast 9.5 to 9.9 Hz eddy flicker inside a slow 0.6 to 1.4 Hz draught swell. About 0.8 to 1.2. */
export function flicker(time, seed = 0) {
  const swell = Math.sin(time * 5.2 + seed * 1.7) * 0.55 + Math.sin(time * 8.3 + seed * 3.1) * 0.45;
  const eddy = Math.sin(time * 60.9 + seed * 2.3 + Math.sin(time * 3.1 + seed)) * 0.6 + Math.sin(time * 59.8 + seed * 5.9) * 0.4;
  return 1 + 0.085 * swell + 0.07 * eddy * (0.75 + 0.25 * swell);
}
export const FLICKER_GLSL = /* glsl */`
float flicker(float t, float seed) {
  float swell = sin(t * 5.2 + seed * 1.7) * 0.55 + sin(t * 8.3 + seed * 3.1) * 0.45;
  float eddy = sin(t * 60.9 + seed * 2.3 + sin(t * 3.1 + seed)) * 0.6 + sin(t * 59.8 + seed * 5.9) * 0.4;
  return 1.0 + 0.085 * swell + 0.07 * eddy * (0.75 + 0.25 * swell);
}
`;

/* ---------- three's own lamps ---------- */

function patchChunk(name, find, put) {
  const chunk = THREE.ShaderChunk[name];
  if (typeof find === 'string' ? !chunk.includes(find) : chunk.search(find) < 0) throw new Error(`three changed ${name}`);
  THREE.ShaderChunk[name] = chunk.replace(find, put);
}

// A lantern is a glowing body about half a metre wide, not a point, so its light stays finite close up.
patchChunk('lights_pars_begin', '1.0 / max( pow( lightDistance, decayExponent ), 0.01 )', '1.0 / ( pow( lightDistance, decayExponent ) + 0.3 )');

// A post holds back the light of the lamp that hangs beside it. A lamp with no distance lights the whole valley and stays out of this.
for (const name of ['lambert', 'phong', 'toon', 'standard', 'physical', 'shadow']) THREE.ShaderLib[name].uniforms.uPostAxis = postUniform;
patchChunk('lights_pars_begin', '#include <lightprobes_pars_fragment>', /* glsl */`#if NUM_POINT_LIGHTS > 0
${POST_GLSL}
uniform vec4 uPostAxis[${MAX_POSTS}];
float postLight(vec3 lampInView, vec3 atInView) {
  vec3 lamp = ((vec4(lampInView, 1.0) - viewMatrix[3]) * viewMatrix).xyz;
  vec3 at = ((vec4(atInView, 1.0) - viewMatrix[3]) * viewMatrix).xyz;
  float light = 1.0;
  for (int k = 0; k < ${MAX_POSTS}; k++) {
    vec2 arm = lamp.xz - uPostAxis[k].xy;
    if (uPostAxis[k].w > 0.0 && dot(arm, arm) < 1.7) light *= pastPost(lamp, at, uPostAxis[k]);
  }
  return light;
}
#endif
#include <lightprobes_pars_fragment>`);
const lampInfo = 'getPointLightInfo( pointLight, geometryPosition, directLight );';
patchChunk('lights_fragment_begin', lampInfo, `${lampInfo}
\t\tif ( pointLight.distance > 0.0 && directLight.visible ) directLight.color *= postLight( pointLight.position, geometryPosition );`);
// Out of its reach a lamp adds exactly nothing, so skip its reflection work there. This pays for the small lamps along the way.
const reflect = 'RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );';
patchChunk('lights_fragment_begin', new RegExp(reflect.replace(/[()]/g, '\\$&'), 'g'), `if ( directLight.visible ) ${reflect}`);

/**
 * A PointLight has no size, so a wet stone of roughness 0.2 to 0.35 focused a whole lamp into one white spot, brighter than the lantern itself.
 * Every standard material gets both parts of the cure here, also a plain one with no patch of its own:
 * 1. Each lamp takes the width of its paper, with the lobe of glowLobe.
 * 2. All direct shine (lamps, solo slots, lantern gloss) goes through softShine before the light is summed.
 */
patchChunk('lights_pars_begin', '#include <lightprobes_pars_fragment>', `#ifdef STANDARD\n${SOFT_SHINE_GLSL}#endif\n#include <lightprobes_pars_fragment>`);
const lampLoop = '#if ( NUM_POINT_LIGHTS > 0 ) && defined( RE_Direct )';
const spotLoop = '#if ( NUM_SPOT_LIGHTS > 0 ) && defined( RE_Direct )';
patchChunk('lights_fragment_begin', lampLoop, `#ifdef STANDARD
	float ownRoughness = material.roughness;
#endif
${lampLoop}`);
patchChunk('lights_fragment_begin', lampInfo, `${lampInfo}
		#ifdef STANDARD
			material.roughness = sqrt( min( ownRoughness * ownRoughness + 0.07 / max( distance( pointLight.position, geometryPosition ), 0.1 ), 1.0 ) );
		#endif`);
patchChunk('lights_fragment_begin', spotLoop, `#ifdef STANDARD
	material.roughness = ownRoughness;
#endif
${spotLoop}`);
THREE.ShaderChunk.lights_fragment_end = `#ifdef STANDARD
	float shineLit = max( reflectedLight.directDiffuse.r, max( reflectedLight.directDiffuse.g, reflectedLight.directDiffuse.b ) );
	float shineTop = max( ${n(SHINE.top)} - ${n(SHINE.share)} * shineLit, ${n(SHINE.knee + 0.05)} );
	reflectedLight.directSpecular = softShine( reflectedLight.directSpecular, mix( shineTop, ${n(SHINE.metalTop)}, metalnessFactor ) );
#endif
${THREE.ShaderChunk.lights_fragment_end}`;
