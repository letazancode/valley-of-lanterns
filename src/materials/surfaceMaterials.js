import * as THREE from 'three';
import { LOCAL_GLOW_PBR_APPLY, LOCAL_GLOW_PBR_GLSL, SKY, glowUniforms, glsl } from '../shaders/Atmosphere.js';
import { WATER_Y } from '../world/layout.js';

/**
 * PBR surfaces built on MeshStandardMaterial, so they take three's lights, shadows, reflections and the valley haze.
 * Weathering is worked out per pixel from world height, slope and the painted vertex values.
 * Lamps with a PointLight arrive through three's light loop, and the lamps without one through the solo slots of glowUniforms.
 * Atmosphere.js gives the lamps their width and holds the shine under its ceiling.
 */

const WORLD_VERTEX = /* glsl */`
  vec4 surfacePoint = vec4(transformed, 1.0);
  vec3 surfaceNormal = objectNormal;
  #ifdef USE_INSTANCING
    surfacePoint = instanceMatrix * surfacePoint;
    mat3 surfaceBasis = mat3(instanceMatrix); // an uneven scale tilts the normals the other way
    surfaceNormal = surfaceBasis * (surfaceNormal / vec3(dot(surfaceBasis[0], surfaceBasis[0]), dot(surfaceBasis[1], surfaceBasis[1]), dot(surfaceBasis[2], surfaceBasis[2])));
  #endif
  vSurface = (modelMatrix * surfacePoint).xyz;
  vSurfaceNormal = mat3(modelMatrix) * surfaceNormal;
`;
const HASH_NOISE = /* glsl */`
  float hash31(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
  float blur31(vec3 p) {
    vec3 i = floor(p); vec3 f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(hash31(i), hash31(i + vec3(1,0,0)), f.x), mix(hash31(i + vec3(0,1,0)), hash31(i + vec3(1,1,0)), f.x), f.y),
      mix(mix(hash31(i + vec3(0,0,1)), hash31(i + vec3(1,0,1)), f.x), mix(hash31(i + vec3(0,1,1)), hash31(i + vec3(1,1,1)), f.x), f.y), f.z);
  }
  float cloud31(vec3 p) { return blur31(p) * 0.55 + blur31(p * 2.1 + 7.3) * 0.28 + blur31(p * 4.3 + 1.7) * 0.17; }
`;

/**
 * Breaks up tiled surfaces, so no patch of ground comes back when the eye looks along it.
 * hexTaps: "Practical Real-Time Hex-Tiling", M. Mikkelsen, JCGT 2022. Each hexagon takes its own shift and turn of the tile.
 * textureGrad gets the slopes of the unbroken plane, so the borders between hexagons do not shimmer.
 */
export const BREAKUP_GLSL = /* glsl */`
  ${HASH_NOISE}
  // The three taps have a name each and no array: ANGLE turns a write to array[i] into HLSL that warns (X3550, X4000).
  struct HexTaps { vec2 uv0; vec2 uv1; vec2 uv2; mat2 turn0; mat2 turn1; mat2 turn2; vec2 dx; vec2 dy; vec3 share; };
  vec2 hexHash(vec2 id) { return fract(sin(vec2(dot(id, vec2(127.1, 311.7)), dot(id, vec2(269.5, 183.3)))) * 43758.5453); }
  /** The turn of one hexagon. own: its hash. */
  mat2 hexTurn(vec2 own) {
    float angle = 6.2832 * fract(own.x * 7.31 + own.y * 3.17);
    float c = cos(angle); float n = sin(angle);
    return mat2(c, n, -n, c);
  }
  vec2 hexPlace(vec2 uv, vec2 id, vec2 own, mat2 turn) {
    vec2 centre = vec2(id.x + 0.5 * id.y, id.y / 1.15470054) / 3.4641016;
    return (uv - centre) * turn + centre + own;
  }
  HexTaps hexTaps(vec2 uv, vec2 dx, vec2 dy) {
    vec2 st = uv * 3.4641016;
    vec2 skewed = vec2(st.x, 1.15470054 * st.y - 0.57735027 * st.x);
    vec2 base = floor(skewed);
    vec3 at = vec3(fract(skewed), 0.0);
    at.z = 1.0 - at.x - at.y;
    float s = step(0.0, -at.z);
    float s2 = 2.0 * s - 1.0;
    vec3 share = max(vec3(-at.z * s2, s - at.y * s2, s - at.x * s2), 0.0);
    share *= share * share; share *= share; // the nearest hexagon wins, over a narrow border
    share /= share.x + share.y + share.z;
    share *= step(0.02, share); // a tap that does not show is not read
    share /= share.x + share.y + share.z;
    vec2 id0 = base + s; vec2 id1 = base + vec2(s, 1.0 - s); vec2 id2 = base + vec2(1.0 - s, s);
    vec2 own0 = hexHash(id0); vec2 own1 = hexHash(id1); vec2 own2 = hexHash(id2);
    mat2 turn0 = hexTurn(own0); mat2 turn1 = hexTurn(own1); mat2 turn2 = hexTurn(own2);
    return HexTaps(hexPlace(uv, id0, own0, turn0), hexPlace(uv, id1, own1, turn1), hexPlace(uv, id2, own2, turn2), turn0, turn1, turn2, dx, dy, share);
  }
  vec3 hexRead(sampler2D sheet, vec2 uv, mat2 turn, HexTaps taps) { return textureGrad(sheet, uv, taps.dx * turn, taps.dy * turn).rgb; }
  /** Lighter grains win the border, so it follows the stones. */
  float hexGrain(vec3 c) { return mix(0.12, 1.0, clamp(dot(c, vec3(0.299, 0.587, 0.114)) * 3.0, 0.0, 1.0)); }
  /** Reads the colour first and weighs the shares by it. The other maps then use the same shares. */
  vec3 hexColor(sampler2D sheet, inout HexTaps taps) {
    vec3 share = taps.share;
    vec3 sum = vec3(0.0);
    if (share.x > 0.0) { vec3 c = hexRead(sheet, taps.uv0, taps.turn0, taps); share.x *= hexGrain(c); sum += c * share.x; }
    if (share.y > 0.0) { vec3 c = hexRead(sheet, taps.uv1, taps.turn1, taps); share.y *= hexGrain(c); sum += c * share.y; }
    if (share.z > 0.0) { vec3 c = hexRead(sheet, taps.uv2, taps.turn2, taps); share.z *= hexGrain(c); sum += c * share.z; }
    float total = share.x + share.y + share.z;
    taps.share = share / total;
    return sum / total;
  }
  float hexRough(sampler2D sheet, HexTaps taps) {
    float sum = 0.0;
    if (taps.share.x > 0.0) sum += hexRead(sheet, taps.uv0, taps.turn0, taps).g * taps.share.x;
    if (taps.share.y > 0.0) sum += hexRead(sheet, taps.uv1, taps.turn1, taps).g * taps.share.y;
    if (taps.share.z > 0.0) sum += hexRead(sheet, taps.uv2, taps.turn2, taps).g * taps.share.z;
    return sum;
  }
  /** The slope of the normal map, turned back to the axes of the plane. */
  vec2 hexBump(sampler2D sheet, HexTaps taps) {
    vec2 sum = vec2(0.0);
    if (taps.share.x > 0.0) sum += taps.turn0 * (hexRead(sheet, taps.uv0, taps.turn0, taps).xy * 2.0 - 1.0) * taps.share.x;
    if (taps.share.y > 0.0) sum += taps.turn1 * (hexRead(sheet, taps.uv1, taps.turn1, taps).xy * 2.0 - 1.0) * taps.share.y;
    if (taps.share.z > 0.0) sum += taps.turn2 * (hexRead(sheet, taps.uv2, taps.turn2, taps).xy * 2.0 - 1.0) * taps.share.z;
    return sum;
  }

  /** Slow change over the ground at 1.5 m, 4.5 m and 11 m. Each size is turned, so their grids never line up. x, y, z: -0.5 to 0.5. */
  vec3 broadTone(vec3 p) {
    vec2 q = p.xz + p.y * vec2(0.31, 0.47);
    return vec3(blur31(vec3(q / 1.5, 3.0)), blur31(vec3(mat2(0.8, 0.6, -0.6, 0.8) * q / 4.5, 17.0)), blur31(vec3(mat2(0.28, 0.96, -0.96, 0.28) * q / 11.0, 29.0))) - 0.5;
  }
  vec3 broadTint(vec3 broad) {
    return (1.0 + broad.x * 0.24 + broad.y * 0.34 + broad.z * 0.34) * mix(vec3(0.93, 0.985, 1.08), vec3(1.07, 1.01, 0.92), clamp(0.5 + broad.y * 0.9 - broad.z * 0.7, 0.0, 1.0));
  }

  /** Relief finer than a pixel spreads the shine instead of sparkling. */
  float calmGloss(vec3 bent, float rough) {
    vec3 u = dFdx(bent); vec3 v = dFdy(bent);
    return sqrt(min(rough * rough + min((dot(u, u) + dot(v, v)) * 0.5, 0.22), 1.0));
  }

  /** Fallen cherry petals, one at most in each 85 mm. hold: how well the place keeps them, 0 to 1. pixel: length(fwidth(p)). x: cover, y: its own tone. */
  vec2 petalLitter(vec2 p, float pixel, float hold) {
    float seen = clamp(1.6 - pixel * 110.0, 0.0, 1.0);
    vec2 cell = floor(p / 0.085);
    if (seen <= 0.0 || hash31(vec3(cell, 2.9)) > hold) return vec2(0.0);
    float own = hash31(vec3(cell, 4.7));
    vec2 at = (fract(p / 0.085) - 0.5) * 0.085 - (vec2(hash31(vec3(cell, 1.3)), hash31(vec3(cell, 8.1))) - 0.5) * 0.05;
    float c = cos(own * 91.0); float s = sin(own * 91.0);
    vec2 q = mat2(c, s, -s, c) * at / vec2(0.0095, 0.0068);
    float notch = 0.5 * exp(-q.y * q.y * 14.0) * smoothstep(0.3, 1.0, q.x);
    float soft = pixel / 0.008 + 0.04;
    return vec2(smoothstep(-soft, soft, 1.0 - length(q) - notch) * seen, 0.35 + 0.65 * own + 0.2 * q.x);
  }
  const vec3 PETAL = vec3(0.5, 0.32, 0.36);
`;

/** Noise with its slope, and the fractures of wild rock. */
export const NOISE_GLSL = /* glsl */`
  float gorgeHash(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
  float gorgeBlur(vec3 p) {
    vec3 i = floor(p); vec3 f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(gorgeHash(i), gorgeHash(i + vec3(1,0,0)), f.x), mix(gorgeHash(i + vec3(0,1,0)), gorgeHash(i + vec3(1,1,0)), f.x), f.y),
      mix(mix(gorgeHash(i + vec3(0,0,1)), gorgeHash(i + vec3(1,0,1)), f.x), mix(gorgeHash(i + vec3(0,1,1)), gorgeHash(i + vec3(1,1,1)), f.x), f.y), f.z);
  }
  /** x is gorgeBlur and yzw is its slope. */
  vec4 gorgeSlope(vec3 p) {
    vec3 i = floor(p); vec3 f = fract(p); vec3 u = f * f * (3.0 - 2.0 * f); vec3 du = 6.0 * f * (1.0 - f);
    float a = gorgeHash(i); float b = gorgeHash(i + vec3(1,0,0)); float c = gorgeHash(i + vec3(0,1,0)); float d = gorgeHash(i + vec3(1,1,0));
    float e = gorgeHash(i + vec3(0,0,1)); float g = gorgeHash(i + vec3(1,0,1)); float h = gorgeHash(i + vec3(0,1,1)); float k = gorgeHash(i + vec3(1,1,1));
    vec3 one = vec3(b, c, e) - a;
    vec3 two = vec3(a - b - c + d, a - c - e + h, a - b - e + g); // xy, yz, zx
    float rest = -a + b + c - d + e - g - h + k;
    return vec4(a + dot(one, u) + two.x * u.x * u.y + two.y * u.y * u.z + two.z * u.z * u.x + rest * u.x * u.y * u.z,
      du * (one + vec3(two.x * u.y + two.z * u.z, two.y * u.z + two.x * u.x, two.z * u.x + two.y * u.y) + rest * u.yzx * u.zxy));
  }
  float gorgeCloud(vec3 p) { return gorgeBlur(p) * 0.55 + gorgeBlur(p * 2.1 + 7.3) * 0.28 + gorgeBlur(p * 4.3 + 1.7) * 0.17; }
  /**
   * Fractures of wild rock: worn ribs with cracks between them, at 0.55 m and 0.23 m. Each size fades before it shimmers.
   * out slope: subtract it from the normal n. Returns 1 in the middle of a crack.
   */
  float gorgeFracture(vec3 p, vec3 n, float pixel, out vec3 slope) {
    vec4 a = gorgeSlope(p * 1.8 + 13.7); vec4 b = gorgeSlope(p * 4.4 + 27.4);
    float wa = a.x * 2.0 - 1.0; float wb = b.x * 2.0 - 1.0;
    float seenA = clamp(1.6 - pixel * 5.4, 0.0, 1.0); float seenB = clamp(1.6 - pixel * 13.2, 0.0, 1.0);
    slope = a.yzw * (wa / sqrt(wa * wa + 0.006)) * 0.3 * seenA + b.yzw * (wb / sqrt(wb * wb + 0.006)) * 0.19 * seenB;
    slope -= n * dot(n, slope);
    slope *= min(1.0, 0.44 / max(length(slope), 1e-4)); // about 0.35 once the relief of the stone is on it
    return max((1.0 - smoothstep(0.02, 0.2, abs(wa))) * seenA, (1.0 - smoothstep(0.02, 0.24, abs(wb))) * seenB * 0.7);
  }
`;

const n4 = (v) => v.toFixed(4);
/** Same steps as waterHeight in layout.js, so the wet band follows the cascade upstream. */
export const WATER_LEVEL_GLSL = /* glsl */`
  float gorgeWater(float x) {
    return ${n4(WATER_Y)} + 0.5 * (1.0 - smoothstep(-28.4, -27.0, x)) + 0.75 * (1.0 - smoothstep(-32.6, -31.0, x))
      + 0.9 * (1.0 - smoothstep(-38.0, -36.0, x)) + 1.1 * (1.0 - smoothstep(-44.0, -42.0, x)) + 1.3 * (1.0 - smoothstep(-53.0, -50.0, x));
  }
`;

/** Rough volcanic granite from three sides. A side that does not show is not read. p and shift are in tiles. turn and size lay the tile for one block. */
export const STONE_GLSL = /* glsl */`
  uniform sampler2D tStone, tStoneNormal, tStoneRough;
  struct StoneSkin { vec3 color; float rough; vec3 bump; };
  void addSkin(inout StoneSkin skin, vec2 at, vec2 shift, vec2 dx, vec2 dy, float share, mat3 axes, mat2 turn, float size) {
    HexTaps taps = hexTaps(turn * at * size + shift, turn * dx * size, turn * dy * size);
    skin.color += hexColor(tStone, taps) * share;
    skin.rough += hexRough(tStoneRough, taps) * share;
    skin.bump += axes * vec3(hexBump(tStoneNormal, taps) * turn, 0.0) * share; // vector * matrix turns it back
  }
  StoneSkin stoneSkin(vec3 p, vec3 shift, mat2 turn, float size, inout vec3 share) {
    vec3 dx = dFdx(p); vec3 dy = dFdy(p);
    share *= step(0.02, share);
    share /= share.x + share.y + share.z;
    StoneSkin skin = StoneSkin(vec3(0.0), 0.0, vec3(0.0));
    if (share.x > 0.0) addSkin(skin, p.zy, shift.xy, dx.zy, dy.zy, share.x, mat3(0,0,1, 0,1,0, 0,0,0), turn, size);
    if (share.y > 0.0) addSkin(skin, p.xz, shift.yx + 0.37, dx.xz, dy.xz, share.y, mat3(1,0,0, 0,0,1, 0,0,0), turn, size);
    if (share.z > 0.0) addSkin(skin, p.xy, shift.zx + 0.71, dx.xy, dy.xy, share.z, mat3(1,0,0, 0,1,0, 0,0,0), turn, size);
    return skin;
  }
  StoneSkin stoneSkin(vec3 p, vec3 shift, inout vec3 share) { return stoneSkin(p, shift, mat2(1.0), 1.0, share); }
`;

/** patch: { uniforms, vertexHead, vertexBody, head, color, roughness, metalness, normal, emissive, lights, occlusion } fragments of GLSL. */
function patched(material, key, patch) {
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, patch.uniforms, glowUniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vSurface;\nvarying vec3 vSurfaceNormal;\n${patch.vertexHead ?? ''}`)
      .replace('#include <project_vertex>', `#include <project_vertex>\n${WORLD_VERTEX}\n${patch.vertexBody ?? ''}`);
    let fragment = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vSurface;\nvarying vec3 vSurfaceNormal;\n${LOCAL_GLOW_PBR_GLSL}\n${BREAKUP_GLSL}\n${patch.head ?? ''}`)
      .replace('#include <lights_fragment_begin>', `#include <lights_fragment_begin>\n${LOCAL_GLOW_PBR_APPLY}`);
    for (const [chunk, code] of [['map_fragment', patch.color], ['roughnessmap_fragment', patch.roughness], ['metalnessmap_fragment', patch.metalness], ['normal_fragment_maps', patch.normal], ['emissivemap_fragment', patch.emissive], ['lights_physical_fragment', patch.lights], ['aomap_fragment', patch.occlusion]]) {
      if (code) fragment = fragment.replace(`#include <${chunk}>`, code);
    }
    shader.fragmentShader = fragment;
  };
  material.customProgramCacheKey = () => key;
  return material;
}

/** Makes a value at the first call and keeps it. */
const once = (make) => { let made; return () => (made ??= make()); };

/**
 * Rough granite with velvet moss on ledges, rain-dark lower parts and a wet band where the river splashes.
 * Wild rock from rock() in geometry.js has aBoulder, which adds fractures, a tide line and moss on its shoulders. Carved stone has no such
 * attribute. It then reads as 0, and the stone stays plain.
 * userData.blocks() is the same stone for cut blocks. Their geometry has aStone (shift of the tile, own tone) and aTread (worn by feet, nearness
 * to a joint or to the inner corner of a step). The own tone also turns and sizes the tile, so no two blocks show the same piece of it.
 * Other stone can have aMason: x what it is (1 field stone of a dry wall, 2 carved tuff, 3 bedrock), y how deep in a joint, z its own chance value.
 * Without that attribute it reads as 0, plain granite. The stains of the tile are strong, so each kind takes only a share of them.
 */
const GRANITE_MEAN = 'vec3(0.169, 0.164, 0.152)'; // of the granite sheet, scene linear
export function createGranite(textures, options = {}) {
  const material = granite(textures, options, false);
  material.userData.blocks = once(() => granite(textures, options, true));
  return material;
}

function granite(textures, { tile = 0.95, moss = 1, wetTop = WATER_Y + 0.34, relief = 0.8, tint = 0xffffff }, blocks) {
  const stone = textures.get('granite');
  const floor = textures.get('forestFloor');
  return patched(new THREE.MeshStandardMaterial({ color: tint }), blocks ? 'granite-blocks' : 'granite', {
    uniforms: {
      tStone: { value: stone.map }, tStoneNormal: { value: stone.normalMap }, tStoneRough: { value: stone.roughnessMap },
      tMoss: { value: floor.map }, tMossNormal: { value: floor.normalMap },
      uTile: { value: 1 / tile }, uMoss: { value: moss }, uWetTop: { value: wetTop }, uRelief: { value: relief },
    },
    vertexHead: blocks ? 'attribute vec3 aStone;\nattribute vec2 aTread;\nvarying vec3 vStone;\nvarying vec2 vTread;' : 'attribute vec2 aBoulder;\nattribute vec3 aMason;\nvarying vec2 vBoulder;\nvarying vec3 vMason;',
    vertexBody: blocks ? 'vStone = aStone; vTread = aTread;' : 'vBoulder = aBoulder; vMason = aMason;',
    head: /* glsl */`
      ${STONE_GLSL}
      uniform sampler2D tMoss, tMossNormal;
      uniform float uTile, uMoss, uWetTop, uRelief;
      ${blocks ? 'varying vec3 vStone;\nvarying vec2 vTread;\nfloat runoff;' : `varying vec2 vBoulder;\nvarying vec3 vMason;\nvec3 cragged; float cracked; float damp; float rim; float field; float carved; float bedrock;\n${NOISE_GLSL}\n${WATER_LEVEL_GLSL}`}
      vec3 stoneWeights; float mossy; float soaked; vec2 petal;
    `,
    color: /* glsl */`
      vec3 stoneN = normalize(vSurfaceNormal) * (gl_FrontFacing ? 1.0 : -1.0);
      stoneWeights = pow(abs(stoneN), vec3(5.0)); stoneWeights /= stoneWeights.x + stoneWeights.y + stoneWeights.z;
      vec3 stoneP = vSurface * uTile;
      ${blocks ? /* glsl */`
      float quarry = 6.2832 * fract(vStone.z * 13.7);
      mat2 laid = mat2(cos(quarry), sin(quarry), -sin(quarry), cos(quarry));
      StoneSkin skin = stoneSkin(stoneP, vec3(vStone.xy, vStone.x + vStone.y), laid, 1.0 / mix(0.78, 1.30, fract(vStone.z * 5.3)), stoneWeights);`
    : /* glsl */`
      field = step(0.5, vMason.x) * step(vMason.x, 1.5); carved = step(1.5, vMason.x) * step(vMason.x, 2.5); bedrock = step(2.5, vMason.x);
      float own = vMason.z;
      // Each stone of a wall is its own piece of the quarry. Plain granite has own = 0, and its tile then lies as it is.
      float quarry = 6.2832 * fract(own * 13.7);
      mat2 laid = mat2(cos(quarry), sin(quarry), -sin(quarry), cos(quarry));
      float finer = mix(mix(1.0, 1.0 / mix(0.85, 1.45, fract(own * 5.3)), field), 2.1, carved); // tuff has a fine even grain
      StoneSkin skin = stoneSkin(stoneP, vec3(own * 7.0, own * 11.0, own * 18.0), laid, finer, stoneWeights);`}
      // Without this share of the mean, the dark stains of one tile repeat on every wall and step.
      float calm = ${blocks ? '0.42' : 'mix(0.2 + 0.16 * field, 0.74, carved)'};
      vec3 stone = mix(skin.color, ${GRANITE_MEAN}, calm);
      vec3 broad = broadTone(vSurface);
      float patchy = cloud31(vSurface * 2.3);
      float grainy = blur31(vSurface * 95.0);
      float level = smoothstep(0.55, 0.85, stoneN.y);
      float reach = length(fwidth(vSurface)); // metres in one pixel
      float shoulder = stoneN.y;
      ${blocks ? '' : /* glsl */`
      float wild = step(0.5, vBoulder.y);
      cragged = vec3(0.0); cracked = 0.0;
      if (wild > 0.5) {
        cracked = gorgeFracture(vSurface, stoneN, reach, cragged);
        shoulder = normalize(stoneN - cragged * 0.9).y; // moss sits on the ledges of the fractures too
      }`}
      // Feet keep the middle of the way bare. Moss holds the joints and the sides.
      ${blocks
    ? 'float quiet = 0.62; float joint = vTread.y; float walked = clamp(vTread.x * (0.7 + 0.75 * patchy + broad.x * 0.4), 0.0, 1.0) * level;'
    : 'float quiet = 1.0 - 0.3 * field - 0.72 * carved; float joint = field * vMason.y; float walked = (1.0 - smoothstep(0.45, 1.25, abs(vSurface.x + (patchy - 0.5) * 0.9))) * step(-34.0, vSurface.z) * step(vSurface.z, -2.0) * level;'}
      // The side away from the last light stays damp, so moss is thicker there.
      float hold = shoulder * 0.4 + patchy * 0.76 + (grainy - 0.5) * 0.16 + joint * ${blocks ? '0.17' : '0.62'} * (0.4 + patchy) + broad.y * 0.16 + broad.x * 0.1 + max(-stoneN.z, 0.0) * 0.07 - (1.0 - uMoss) * 0.5 - walked * 0.36${blocks ? '' : ' - carved * 0.09 + bedrock * 0.12 * shoulder'};
      mossy = smoothstep(0.5, 0.73, hold);
      ${blocks ? 'soaked = 1.0 - smoothstep(uWetTop - 0.14, uWetTop + 0.05, vSurface.y + (patchy - 0.5) * 0.24);' : /* glsl */`
      // The wet band follows the river up its cascades. Over it, wild rock draws water up and stays dark.
      float overWater = vSurface.y - (uWetTop - 0.34 + gorgeWater(vSurface.x) - (${n4(WATER_Y)}));
      soaked = 1.0 - smoothstep(0.2, 0.39, overWater + (patchy - 0.5) * 0.24);
      damp = wild * (1.0 - smoothstep(0.35, 0.9, overWater + (patchy - 0.5) * 0.4)) * (1.0 - soaked);
      rim = wild * smoothstep(0.43, 0.5, hold) * (1.0 - smoothstep(0.52, 0.6, hold)) * (1.0 - soaked); // the wet edge under a moss cap`}
      float streak = smoothstep(0.52, 0.72, cloud31(vSurface * vec3(7.0, 0.8, 7.0))) * (1.0 - abs(stoneN.y));
      // Rain stays as a thin film in the lower places. It darkens the stone and shines.
      float film = smoothstep(0.5, 0.68, cloud31(vSurface * 1.4 + 9.0) + broad.z * 0.18 + joint * 0.06) * (0.3 + 0.7 * level);
      stone *= mix(vec3(1.0), broadTint(broad), quiet) * mix(1.0, 0.7, streak * quiet) * mix(1.0, mix(0.84, 1.1, patchy), quiet);
      ${blocks ? /* glsl */`
      // Some blocks hold more feldspar and look warm, others more quartz.
      stone *= mix(0.80, 1.18, vStone.z) * mix(vec3(0.95, 1.0, 1.065), vec3(1.07, 1.0, 0.92), fract(vStone.z * 7.7));
      // Little light comes into an open joint and into the corner where a riser meets the tread below.
      stone *= 1.0 - 0.42 * smoothstep(0.6, 1.0, joint);
      // Rain runs down in a few thin crooked lines and stands in that corner.
      float vein = abs(blur31(vec3(vSurface.x * 2.6, vSurface.y * 0.9, vSurface.z * 2.6) + 4.1) - 0.5 + (grainy - 0.5) * 0.02);
      float rainy = smoothstep(0.44, 0.6, blur31(vSurface * 0.62 + 21.0) + (joint - 0.4) * 0.12);
      runoff = max((1.0 - smoothstep(0.012, 0.05, vein)) * clamp(1.6 - reach * 40.0, 0.0, 1.0), smoothstep(0.62, 0.98, joint + (patchy - 0.5) * 0.3) * 0.85) * rainy * (1.0 - 0.6 * walked);`
    : /* glsl */`
      stone *= (1.0 - 0.52 * cracked) * (1.0 - 0.45 * vBoulder.x);
      // Field stone: ochre and brown grey, some stones pale and some dark. The joints between them are deep and hold earth.
      stone *= mix(vec3(1.0), mix(0.66, 1.42, fract(own * 3.1)) * mix(vec3(1.24, 1.02, 0.74), vec3(1.0, 0.99, 0.95), smoothstep(0.35, 0.8, fract(own * 7.7))), field);
      stone *= 1.0 - 0.6 * joint;
      // Tuff: pale and even, with small open pores.
      float pores = smoothstep(0.7, 0.86, blur31(vSurface * 150.0)) * clamp(1.5 - reach * 160.0, 0.0, 1.0);
      stone *= mix(vec3(1.0), vec3(1.5, 1.41, 1.24) * (1.0 - 0.3 * pores), carved);
      // Bedrock: each bed has its own grey, from blue slate to pale ash.
      stone *= mix(vec3(1.0), mix(0.8, 1.38, fract(own * 3.1)) * mix(vec3(0.92, 1.0, 1.12), vec3(1.05, 1.02, 0.96), fract(own * 7.7)), bedrock);`}
      stone = mix(stone, stone * vec3(1.3, 1.27, 1.22) + 0.006, walked * 0.75); // worn pale
      stone *= mix(1.0, ${blocks ? '0.72, film' : '0.62, film * (1.0 - 0.6 * carved)'});
      ${blocks ? 'stone *= mix(1.0, 0.56, runoff); mossy *= 1.0 - 0.7 * runoff;' : 'stone *= mix(1.0, 0.62, damp) * mix(1.0, 0.64, rim);'}
      float pixel = length(fwidth(vSurface.xz));
      vec2 mossAt = stoneP.xz * 0.93 + stoneP.y * vec2(0.8, 0.55)${blocks ? ' + vStone.yx' : ''};
      float velvet = blur31(vSurface * 190.0) * 0.6 + grainy * 0.4;
      float cushion = texture2D(tMoss, mossAt).g;
      vec3 mossColor = mix(vec3(0.019, 0.031, 0.0085), vec3(0.059, 0.096, 0.026), velvet * 0.6 + patchy * 0.35); // the hue of the moss on the ground beside it
      mossColor *= mix(0.6, 1.65, smoothstep(0.008, 0.085, cushion)) * (1.0 + broad.x * 0.5) * mix(vec3(1.0), vec3(1.18, 1.05, 0.85), clamp(broad.y + 0.35, 0.0, 1.0));
      mossy *= 1.0 - soaked * 0.85;
      stone = mix(stone, mossColor, mossy * 0.94);
      stone *= mix(1.0, ${blocks ? '0.42' : '0.36'}, soaked);
      petal = level > 0.5 ? petalLitter(vSurface.xz, pixel, (0.03 + joint * 0.32 + mossy * 0.05) * (1.0 - 0.8 * walked) * (1.0 - soaked) * smoothstep(0.32, 0.6, patchy + broad.y * 0.4)) : vec2(0.0);
      stone = mix(stone, PETAL * petal.y, petal.x);
      diffuseColor.rgb *= stone;
    `,
    roughness: /* glsl */`
      float roughnessFactor = mix(skin.rough, clamp(0.52 + (skin.rough - 0.8) * 0.4, 0.48, 0.56), walked * 0.85); // feet polish the high grains
      roughnessFactor = mix(roughnessFactor, 0.2 + patchy * 0.08, film * 0.85);
      ${blocks ? 'roughnessFactor = mix(roughnessFactor, 0.16 + patchy * 0.08, runoff);' : 'roughnessFactor = mix(roughnessFactor, 0.36 + patchy * 0.12, damp * 0.9);'}
      roughnessFactor = mix(roughnessFactor, 0.94, mossy);
      ${blocks ? '' : 'roughnessFactor = mix(roughnessFactor, 0.28, rim * (1.0 - mossy));'}
      roughnessFactor = mix(roughnessFactor, 0.12 + patchy * 0.08, soaked * 0.95);
      roughnessFactor = mix(roughnessFactor, 0.7, petal.x);
    `,
    normal: /* glsl */`
      vec3 tuft = texture2D(tMossNormal, mossAt).xyz * 2.0 - 1.0;
      vec3 bent = mix(skin.bump * (1.0 - soaked * 0.55 - film * 0.25)${blocks ? '' : ' * (1.0 - 0.6 * carved)'}, vec3(tuft.x, 0.0, tuft.y) * 1.25, mossy) * (1.0 - petal.x);
      ${blocks ? '' : 'bent -= cragged * (1.0 - 0.25 * soaked) * (1.0 - 0.65 * mossy) * (1.0 - petal.x); // the water fills the grain, but the fractures still show'}
      bent = normalize(stoneN + bent * uRelief);
      roughnessFactor = calmGloss(bent, roughnessFactor);
      normal = normalize((viewMatrix * vec4(bent, 0.0)).xyz);
    `,
    // Blue-hour sky grazes the edges of the beds, as on the cliffs of GorgeGeology.js, so each ledge stands out from the bank behind it.
    emissive: blocks ? '' : /* glsl */`
      #include <emissivemap_fragment>
      float turned = 1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0);
      totalEmissiveRadiance += ${glsl(SKY.horizon)} * (0.035 + 0.2 * turned * turned * turned) * smoothstep(-0.1, 0.8, stoneN.y) * bedrock * mix(1.0, 0.6, mossy);
    `,
    // Hollows and undersides see little sky.
    occlusion: blocks ? '' : /* glsl */`
      float openSky = (1.0 - 0.75 * vBoulder.x) * (1.0 - 0.4 * cracked * (1.0 - mossy)) * (1.0 - 0.55 * joint);
      reflectedLight.indirectDiffuse *= openSky;
      reflectedLight.indirectSpecular *= openSky * openSky;
    `,
  });
}

/**
 * Old boards and posts. aWear: x aged vermilion, y damp and moss, z pale foot wear.
 * userData.planks() is the same wood for a deck. Its geometry has aPlank: xy the uv of a second board, z metres past the place
 * where the first board gives way to the second plus 8 for each plank, w the place across the plank, -1 to 1.
 */
export function createTimber(textures, options = {}) {
  const material = timber(textures, options, false);
  material.userData.planks = once(() => timber(textures, options, true));
  return material;
}

function timber(textures, { tint = 0xffffff }, planks) {
  const set = textures.get('timber');
  return patched(new THREE.MeshStandardMaterial({ map: set.map, normalMap: set.normalMap, roughnessMap: set.roughnessMap, color: tint }), planks ? 'timber-planks' : 'timber', {
    vertexHead: `attribute vec3 aWear;\nvarying vec3 vWear;\n${planks ? 'attribute vec4 aPlank;\nvarying vec4 vPlank;' : ''}`,
    vertexBody: `vWear = aWear;${planks ? ' vPlank = aPlank;' : ''}`,
    head: `varying vec3 vWear;\nfloat painted; float dampWood; float trodden; float slimy;\n${planks ? 'varying vec4 vPlank;\nfloat lap; float ownTone; vec2 petal;' : ''}`,
    color: /* glsl */`
      ${planks ? /* glsl */`
      float plankId = floor(vPlank.z / 8.0 + 0.5);
      // The tile is shorter than a plank. Two boards share each plank, and one runs into the other along the grain, so no knot shows twice.
      lap = smoothstep(-0.15, 0.15, vPlank.z - plankId * 8.0 + (blur31(vec3(vSurface.x * 5.0, vSurface.z * 55.0, plankId)) - 0.5) * 0.34);
      ownTone = plankId > 0.0 ? fract(plankId * 0.618034) : 0.5;
      vec4 wood = mix(texture2D(map, vMapUv), texture2D(map, vPlank.xy), lap);` : 'vec4 wood = texture2D(map, vMapUv);'}
      float grain = dot(wood.rgb, vec3(0.333));
      float patches = cloud31(vSurface * vec3(3.1, 1.6, 3.1));
      float flakes = cloud31(vSurface * vec3(26.0, 9.0, 26.0));
      vec3 woodN = normalize(vSurfaceNormal);
      // Paint fails first on upper drip edges and along open grain.
      float keep = patches * 0.62 + flakes * 0.5 + smoothstep(0.08, 0.26, grain) * 0.22 - max(woodN.y, 0.0) * 0.32;
      painted = vWear.x * smoothstep(0.44, 0.56, keep + (vWear.x - 0.5) * 0.3);
      trodden = vWear.z * smoothstep(0.2, 0.7, vWear.z + (patches - 0.5) * 0.7);
      dampWood = vWear.y * smoothstep(0.28, 0.62, patches * 0.7 + vWear.y * 0.45);
      vec3 body = wood.rgb * mix(0.72, 1.05, patches);
      ${planks ? /* glsl */`
      body *= mix(0.88, 1.12, ownTone) * mix(vec3(0.96, 1.0, 1.05), vec3(1.05, 1.0, 0.93), fract(ownTone * 5.3));
      // Hair-fine fibre along the plank. It fades before it is finer than a pixel.
      float pixel = length(fwidth(vSurface.xz));
      float fibreSeen = clamp(1.5 - pixel * 520.0, 0.0, 1.0);
      body *= 1.0 + (blur31(vec3(vSurface.x * 14.0, vSurface.z * 620.0, plankId)) - 0.5) * 0.36 * fibreSeen;
      float brink = smoothstep(0.86, 1.0, abs(vPlank.w)); // the arris beside the open joint holds dirt and water
      body *= 1.0 - 0.5 * brink;
      dampWood = max(dampWood, brink * 0.55 * smoothstep(0.35, 0.65, patches));` : ''}
      body = mix(body, body * vec3(1.32, 1.24, 1.14) + 0.012, trodden);
      vec3 red = mix(vec3(0.33, 0.052, 0.026), vec3(0.52, 0.125, 0.055), flakes) * mix(0.62, 1.08, smoothstep(0.05, 0.22, grain));
      red = mix(red, vec3(0.21, 0.09, 0.065), smoothstep(0.52, 0.75, patches) * 0.45);
      body = mix(body, red, painted * 0.94);
      vec3 slime = mix(vec3(0.02, 0.024, 0.015), vec3(0.055, 0.082, 0.03), flakes);
      slimy = dampWood * smoothstep(0.46, 0.62, flakes * 0.55 + patches * 0.55);
      body = mix(body * mix(1.0, 0.5, dampWood), slime, slimy * 0.8);
      ${planks ? 'petal = woodN.y > 0.8 ? petalLitter(vSurface.xz, pixel, (0.02 + 0.2 * brink) * (1.0 - 0.7 * trodden)) : vec2(0.0);\n      body = mix(body, PETAL * petal.y, petal.x);' : ''}
      diffuseColor.rgb *= body;
    `,
    roughness: /* glsl */`
      float roughnessFactor = ${planks ? 'mix(texture2D(roughnessMap, vMapUv).g, texture2D(roughnessMap, vPlank.xy).g, lap) * mix(0.93, 1.06, fract(ownTone * 3.7))' : 'texture2D(roughnessMap, vRoughnessMapUv).g'};
      float open = (roughnessFactor - 0.8) * 1.1; // soft grain stays dull between the polished ridges
      roughnessFactor = mix(roughnessFactor, 0.5 + flakes * 0.2, painted);
      roughnessFactor = mix(roughnessFactor, 0.55 + open, trodden * 0.85);
      roughnessFactor = mix(roughnessFactor, ${planks ? '0.82' : '0.5'}, dampWood * ${planks ? '0.85' : '0.6'});
      roughnessFactor = clamp(mix(roughnessFactor, 0.92, slimy * 0.8), 0.2, 1.0);
    `,
    normal: /* glsl */`
      ${planks ? /* glsl */`
      vec3 mapN = mix(texture2D(normalMap, vNormalMapUv).xyz, texture2D(normalMap, vPlank.xy).xyz, lap) * 2.0 - 1.0; // both boards lie the same way round, so one frame serves both
      mapN.xy *= normalScale * (1.0 - petal.x);
      normal = normalize(tbn * mapN);` : '#include <normal_fragment_maps>'}
      normal = normalize(mix(normal, nonPerturbedNormal, painted * 0.45)); // paint fills the grain, but feet only clean it
      roughnessFactor = calmGloss(normal, roughnessFactor);
    `,
  });
}

/** Tarnished bronze: metal where hands and rain keep it bare, matt verdigris in hollows and under rings. */
export function createBronze() {
  return patched(new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 1, roughness: 1 }), 'bronze', {
    vertexHead: 'attribute float aPatina;\nvarying float vPatina;',
    vertexBody: 'vPatina = aPatina;',
    head: 'varying float vPatina;\nfloat verdigris;',
    color: /* glsl */`
      float bloomy = cloud31(vSurface * vec3(34.0, 13.0, 34.0));
      float pits = blur31(vSurface * 420.0);
      verdigris = smoothstep(0.47, 0.6, bloomy * 0.75 + vPatina * 0.5 + (pits - 0.5) * 0.16);
      vec3 metal = mix(vec3(0.118, 0.066, 0.037), vec3(0.3, 0.2, 0.115), smoothstep(0.4, 0.7, bloomy) * 0.5 + pits * 0.12);
      vec3 salt = mix(vec3(0.037, 0.138, 0.112), vec3(0.075, 0.26, 0.225), pits * 0.6 + bloomy * 0.4);
      diffuseColor.rgb *= mix(metal, salt, verdigris);
    `,
    roughness: 'float roughnessFactor = mix(0.4 + pits * 0.08, 0.87, verdigris);',
    metalness: 'float metalnessFactor = mix(0.95, 0.0, verdigris);',
  });
}

/**
 * Ground: river gravel on the trail, moss and needles in the forest, dark wet cobbles at the water.
 * aGround: gravel, metres below the water line, wet, shade. aCreep: how much moss and damp gather there, at walls, edges and hollows.
 */
export function createTerrain(textures) {
  const gravel = textures.get('gravel');
  const floor = textures.get('forestFloor');
  return patched(new THREE.MeshStandardMaterial({}), 'terrain', {
    uniforms: {
      tGravel: { value: gravel.map }, tGravelN: { value: gravel.normalMap }, tGravelR: { value: gravel.roughnessMap },
      tFloor: { value: floor.map }, tFloorN: { value: floor.normalMap }, tFloorR: { value: floor.roughnessMap },
    },
    vertexHead: 'attribute vec4 aGround;\nattribute float aCreep;\nvarying vec4 vGround;\nvarying float vCreep;',
    vertexBody: 'vGround = aGround; vCreep = aCreep;',
    head: /* glsl */`
      uniform sampler2D tGravel, tGravelN, tGravelR, tFloor, tFloorN, tFloorR;
      varying vec4 vGround; varying float vCreep;
      float stony; float overgrown; float wetness; float film; float steep; vec3 sideBump; vec2 petal; HexTaps gravelTaps; HexTaps floorTaps;
    `,
    color: /* glsl */`
      vec3 baseN = normalize(vSurfaceNormal);
      vec2 flatX = dFdx(vSurface.xz); vec2 flatY = dFdy(vSurface.xz);
      gravelTaps = hexTaps(vSurface.xz * 0.62, flatX * 0.62, flatY * 0.62);
      floorTaps = hexTaps(vSurface.xz * 0.46, flatX * 0.46, flatY * 0.46);
      vec3 stones = hexColor(tGravel, gravelTaps);
      vec3 soil = hexColor(tFloor, floorTaps);
      // On a steep bank the flat plane would smear, so the soil comes from the side there.
      // The rounded normal hides a drop of one grid step, so the true slope of the triangle counts too.
      vec3 faceN = cross(dFdx(vSurface), dFdy(vSurface));
      steep = max(smoothstep(0.24, 0.5, 1.0 - baseN.y), smoothstep(0.3, 0.6, 1.0 - abs(faceN.y) / max(length(faceN), 1e-12)));
      vec2 sideX = vec2(dFdx(vSurface.y), 0.0); vec2 sideY = vec2(dFdy(vSurface.y), 0.0);
      sideBump = vec3(0.0);
      if (steep > 0.01) {
        float facing = smoothstep(0.35, 0.65, abs(faceN.x) / max(abs(faceN.x) + abs(faceN.z), 1e-12));
        vec3 fromZ = textureGrad(tFloor, vSurface.xy * 0.46, vec2(flatX.x, sideX.x) * 0.46, vec2(flatY.x, sideY.x) * 0.46).rgb;
        vec3 fromX = textureGrad(tFloor, vSurface.zy * 0.46 + 0.3, vec2(flatX.y, sideX.x) * 0.46, vec2(flatY.y, sideY.x) * 0.46).rgb;
        soil = mix(soil, mix(fromZ, fromX, facing), steep);
        bool alongZ = facing > 0.5;
        vec2 sideAt = alongZ ? vSurface.zy * 0.46 + 0.3 : vSurface.xy * 0.46;
        vec2 tuft = textureGrad(tFloorN, sideAt, vec2(alongZ ? flatX.y : flatX.x, sideX.x) * 0.46, vec2(alongZ ? flatY.y : flatY.x, sideY.x) * 0.46).xy * 2.0 - 1.0;
        sideBump = alongZ ? vec3(0.0, tuft.y, tuft.x) : vec3(tuft, 0.0);
        // Bare soil between the cushions is almost black. On an upright bank it joined into one dark smear, so thin moss covers it there.
        float bare = 1.0 - smoothstep(0.012, 0.045, soil.g);
        soil = mix(soil, vec3(0.034, 0.046, 0.021), bare * 0.72 * steep);
      }
      vec3 broad = broadTone(vSurface);
      float land = cloud31(vSurface * 0.55);
      float near = cloud31(vSurface * 2.6);
      float bright = dot(stones, vec3(0.333));
      stony = smoothstep(0.38, 0.62, vGround.x + (near - 0.5) * 0.75 + (bright - 0.14) * 0.8 + broad.x * 0.2);
      // Moss creeps in between the stones, away from the middle of the trail and along the foot of each wall.
      float low = 1.0 - smoothstep(0.035, 0.15, bright);
      overgrown = stony * smoothstep(0.5, 0.78, vCreep * 0.62 + low * 0.26 + (near - 0.5) * 0.7 + broad.y * 0.35 + 0.1) * (1.0 - 0.9 * clamp(vGround.z, 0.0, 1.0));
      wetness = clamp(vGround.z + smoothstep(0.56, 0.72, land) * 0.45, 0.0, 1.0);
      // Rain lies between the stones, and the high crowns dry first.
      film = smoothstep(0.52, 0.7, land + broad.y * 0.2 + low * 0.12 + vCreep * 0.05) * (0.45 + 0.55 * low) * stony * (1.0 - overgrown);
      vec3 green = soil * mix(vec3(0.6, 0.8, 0.55), vec3(1.0, 1.12, 0.72), near);
      vec3 ground = mix(soil * mix(0.7, 1.15, land), mix(stones * mix(0.78, 1.12, near), green, overgrown * 0.86), stony) * broadTint(broad);
      ground *= mix(1.0, 0.4, wetness * (0.4 + 0.6 * stony)) * mix(1.0, 0.7, film);
      petal = baseN.y > 0.8 ? petalLitter(vSurface.xz, length(abs(flatX) + abs(flatY)), (0.025 + 0.11 * low * stony + 0.09 * vCreep) * smoothstep(0.38, 0.62, near + broad.y * 0.4) * step(vGround.y, -0.05) * smoothstep(0.02, 0.2, vGround.x)) : vec2(0.0);
      ground = mix(ground, PETAL * petal.y, petal.x);
      diffuseColor.rgb *= ground * vGround.w;
    `,
    roughness: /* glsl */`
      float roughnessFactor = mix(hexRough(tFloorR, floorTaps), hexRough(tGravelR, gravelTaps), stony);
      roughnessFactor = mix(roughnessFactor, 0.24, film * 0.8);
      roughnessFactor = mix(roughnessFactor, 0.93, overgrown);
      roughnessFactor = mix(roughnessFactor, 0.16, clamp(vGround.z, 0.0, 1.0) * stony * 0.9);
      roughnessFactor = mix(roughnessFactor, 0.7, petal.x);
    `,
    normal: /* glsl */`
      vec2 bumpA = hexBump(tFloorN, floorTaps);
      vec2 bumpB = (texture2D(tFloorN, mat2(0.8, 0.6, -0.6, 0.8) * vSurface.xz * 0.173 + 0.4).xy * 2.0 - 1.0) * mat2(0.8, 0.6, -0.6, 0.8); // the large lie of the ground
      vec2 bumpG = hexBump(tGravelN, gravelTaps);
      vec2 bump = mix(bumpA + bumpB * 0.5, mix(bumpG * 1.15, bumpG * 0.4 + bumpA * 0.8, overgrown), stony) * (1.0 - petal.x);
      vec3 groundN = normalize(baseN + mix(vec3(bump.x, 0.0, bump.y), sideBump, steep));
      roughnessFactor = calmGloss(groundN, roughnessFactor);
      normal = normalize((viewMatrix * vec4(groundN, 0.0)).xyz);
    `,
    // The last sky light on the crowns of a steep bank gives it a shape against the forest.
    emissive: /* glsl */`
      #include <emissivemap_fragment>
      float turned = 1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0);
      totalEmissiveRadiance += ${glsl(SKY.horizon)} * turned * turned * turned * steep * smoothstep(-0.1, 0.7, groundN.y) * 0.14 * vGround.w;
    `,
    // Under water a stone has almost the same refractive index as what surrounds it, so its shine goes away.
    lights: /* glsl */`
      #include <lights_physical_fragment>
      float dry = 1.0 - smoothstep(-0.012, 0.025, vGround.y);
      material.specularColor *= dry;
      material.specularColorBlended *= dry;
      material.specularF90 *= dry;
    `,
  });
}
