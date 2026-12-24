import * as THREE from 'three';
import { DIAGNOSTIC_GLSL, GLOW_GLSL, MAX_GLOWS, SKY_GLSL, glowUniforms, glsl, variantOf, withDiagnostics } from './Atmosphere.js';
import { WIND_GLSL } from '../world/WindField.js';

/**
 * How a bough answers the valley wind. Wood and blossom call this with their own place, so a twig and its flowers
 * move as one. Heavy limbs answer about 0.65 s after the gust (0.45 Hz) and thin twigs shiver at about 2 Hz.
 */
export const BOUGH_GLSL = /* glsl */`
vec3 boughSway(vec3 p, float reach, float phase) {
  float t = uWindTime - 0.65;
  vec3 wind = valleyWind(p, t);
  float force = length(wind.xz);
  vec3 lean = wind * vec3(0.036, 0.016, 0.036);
  vec2 side = wind.xz / (force + 0.3);
  float limb = sin(t * 2.83 + phase + p.y * 0.21 + dot(p.xz, vec2(0.17, 0.13)));
  float twig = sin(uWindTime * 12.4 + p.x * 1.9 + p.z * 2.3 + p.y * 1.1 + phase * 3.0);
  lean.xz += side * limb * force * 0.026 + vec2(-side.y, side.x) * twig * force * 0.0045 * reach;
  lean.y -= force * force * 0.0024 + twig * force * 0.002 * reach;
  return lean * reach;
}
`;

const linear = (hex) => glsl(new THREE.Color(hex));

/**
 * Lantern light that passes through thin petals toward the eye: strongest with the lamp below the bough and behind it.
 * It returns only a strength, because the petal colours the light amber.
 */
const PETAL_GLOW_GLSL = /* glsl */`
float petalGlow(vec3 p, vec3 normal) {
  vec3 look = normalize(p - cameraPosition);
  float sum = 0.0;
  for (int i = 0; i < ${MAX_GLOWS}; i++) {
    vec3 d = uGlowPos[i] - p;
    float level = glowLevel(i, p, d);
    if (level <= 0.0) continue;
    vec3 l = d / sqrt(dot(d, d) + 0.12);
    float below = smoothstep(-0.1, 0.75, -l.y);
    float ahead = pow(max(dot(look, l), 0.0), 4.0);
    float behind = 0.35 + 0.65 * max(-dot(normal, l), 0.0);
    sum += uGlowColor[i].r * level * (below * 0.55 + ahead * 0.9) * behind;
  }
  return sum * 0.3183;
}
`;

/** The colour that turns one linear colour into another. */
const ratio = (to, from) => { const [a, b] = [new THREE.Color(to), new THREE.Color(from)]; return glsl(new THREE.Color(a.r / b.r, a.g / b.g, a.b / b.b)); };
const PETAL = '#e6d9df'; // the mean petal of the atlas

/**
 * Cut-out cards for blossom and undergrowth. Each instance has
 * aPos, aTurn (quaternion), aInfo (scale, atlas tile, sway reach, phase), aCrown (soft normal, sky openness) and
 * aShape: width over height, how far the card bows out of its plane, 1 or -1 to mirror the picture, and how deep it stands in the crown.
 */
export function createFoliage({ map, wind, geometry, instances, upright = false, through = 0.6, gloss = 0, name }) {
  const instanced = new THREE.InstancedBufferGeometry();
  instanced.index = geometry.index;
  for (const [key, value] of Object.entries(geometry.attributes)) instanced.setAttribute(key, value);
  instanced.instanceCount = instances.length;
  const pack = (size, read) => {
    const data = new Float32Array(instances.length * size);
    instances.forEach((item, i) => data.set(read(item), i * size));
    return new THREE.InstancedBufferAttribute(data, size);
  };
  instanced.setAttribute('aPos', pack(3, ({ p }) => [p.x, p.y, p.z]));
  instanced.setAttribute('aTurn', pack(4, ({ q }) => [q.x, q.y, q.z, q.w]));
  instanced.setAttribute('aInfo', pack(4, ({ scale, tile, sway, phase }) => [scale, tile, sway, phase]));
  instanced.setAttribute('aCrown', pack(4, ({ n, open }) => [n.x, n.y, n.z, open]));
  instanced.setAttribute('aShape', pack(4, ({ aspect = 1, bow = 0, mirror = 1, depth = 0 }) => [aspect, bow, mirror, depth]));

  const material = new THREE.ShaderMaterial({
    name,
    side: THREE.DoubleSide,
    alphaToCoverage: true, // with the multisampled target, an edge is a share of samples and needs no sorting
    defines: upright ? { UPRIGHT: 1 } : {},
    uniforms: { ...wind.uniforms, ...glowUniforms, uMap: { value: map }, uThrough: { value: through }, uGloss: { value: gloss }, uTexels: { value: map.image.width / 2 } },
    vertexShader: /* glsl */`
      attribute vec3 aPos; attribute vec4 aTurn; attribute vec4 aInfo; attribute vec4 aCrown; attribute vec4 aShape;
      varying vec2 vUv; varying vec3 vN; varying vec3 vW; varying vec3 vGlow; varying float vOpen; varying float vHue; varying float vPetal; varying float vDepth;
      uniform float uThrough;
      ${WIND_GLSL}
      ${BOUGH_GLSL}
      ${GLOW_GLSL}
      ${PETAL_GLOW_GLSL}
      vec3 turned(vec3 v) { return v + 2.0 * cross(aTurn.xyz, cross(aTurn.xyz, v) + aTurn.w * v); }
      void main() {
        // A sprig is never flat: its tip and both its sides bend away from the middle, like an umbrella.
        vec3 shape = position * vec3(aShape.x, 1.0, aShape.x);
        shape.z += aShape.y * (position.y * position.y + 0.9 * position.x * position.x);
        vec3 local = turned(shape) * aInfo.x;
        vec3 n = turned(normal);
        vec3 p = aPos + local;
      #ifdef UPRIGHT
        float bend = uv.y * uv.y;
        vec3 gust = valleyWind(aPos + vec3(0.0, 0.5, 0.0), uWindTime - 0.12);
        p.xz += gust.xz * bend * aInfo.x * (0.075 + 0.02 * sin(uWindTime * 7.0 + aInfo.w));
        p.y -= dot(gust.xz, gust.xz) * bend * aInfo.x * 0.008;
        n = normalize(mix(n, aCrown.xyz, 0.65));
      #else
        p += boughSway(aPos, aInfo.z, aInfo.w);
        // Single flowers rock on their stalks.
        float twig = uWindTime * 13.0 + aInfo.w * 17.0;
        p += n * sin(twig + uv.x * 5.0) * 0.007 * (0.4 + valleyGust(aPos.xz, uWindTime));
        n = normalize(mix(n, aCrown.xyz, 0.6));
      #endif
        vN = n; vW = p; vOpen = aCrown.w; vHue = fract(aInfo.w * 7.13 + aShape.w * 3.7 + dot(aPos, vec3(1.31, 2.17, 1.73))); vDepth = aShape.w;
        vec2 at = vec2(aShape.z < 0.0 ? 1.0 - uv.x : uv.x, uv.y);
        vUv = (at * 0.984 + 0.008 + vec2(mod(aInfo.y, 2.0), floor(aInfo.y * 0.5))) * 0.5;
        vGlow = lanternGlow(p, n, uThrough);
        vPetal = petalGlow(p, n) * uThrough * uThrough * 2.0; // mostly petals, hardly any for ferns
      #ifndef UPRIGHT
        // The twig at the foot of a sprig is thick and stays dark. Only its thin outer end lets a flame through. Tile 2 hangs from its top.
        float tip = aInfo.y > 1.5 && aInfo.y < 2.5 ? 1.0 - uv.y : uv.y;
        vPetal *= mix(0.15, 1.3, smoothstep(0.1, 0.9, tip)) * (1.0 - 0.7 * aShape.w);
      #endif
        gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
      }`,
    fragmentShader: /* glsl */`
      varying vec2 vUv; varying vec3 vN; varying vec3 vW; varying vec3 vGlow; varying float vOpen; varying float vHue; varying float vPetal; varying float vDepth;
      uniform sampler2D uMap; uniform float uThrough; uniform float uGloss; uniform float uTexels;
      ${SKY_GLSL}
      ${DIAGNOSTIC_GLSL}
      void main() {
        vec4 leaf = texture2D(uMap, vUv);
        // Small mips lose cover, so far canopies would go bald. Give it back for the mip that is really read: the narrow
        // axis sets it, up to 8 to 1. The wide axis alone made cards seen edge-on swell into their clear border.
        vec2 dx = dFdx(vUv) * uTexels * 2.0;
        vec2 dy = dFdy(vUv) * uTexels * 2.0;
        float wide = max(dot(dx, dx), dot(dy, dy));
        float level = clamp(0.5 * log2(max(min(dot(dx, dx), dot(dy, dy)), wide / 64.0) + 1e-6), 0.0, 5.0);
        float cover = leaf.a * (1.0 + level * 0.3);
        // One pixel of edge, centred on the true outline.
        float a = clamp((cover - 0.45) / max(fwidth(cover), 0.06) + 0.5, 0.0, 1.0);
      #if !defined(UPRIGHT) && !defined(SHADOW_ONLY)
        // A card seen from near its edge squeezes its flowers into streaks, and the sprig then reads as one long leaf. It fades
        // before that, and the other cards of the sprig face the eye instead. Guard zero cross/view vectors so NaN never bypasses discard.
        vec3 face = cross(dFdx(vW), dFdy(vW));
        vec3 viewDir = cameraPosition - vW;
        a *= smoothstep(0.2, 0.46, abs(dot(face, viewDir)) / (max(length(face), 1e-9) * max(length(viewDir), 1e-9)));
      #endif
        if (a < 0.25) discard;
      #ifdef SHADOW_ONLY
        gl_FragColor = vec4(1.0);
      #else
        vec3 n = normalize(vN);
        vec3 eye = normalize(cameraPosition - vW);
        vec3 body = leaf.rgb * mix(vec3(0.94, 0.9, 0.97), vec3(1.04, 1.0, 1.0), vHue);
      #ifdef UPRIGHT
        vec3 sky = skyAmbient(n) * mix(0.34, 1.08, vOpen);
        vec3 warm = vGlow * vec3(0.92, 1.5, 2.3);
      #else
        // Petals and wood part here. The rim of the crown is a pearl blush, and the heart of a bough a moonlit lavender.
        float petal = smoothstep(0.16, 0.36, leaf.g);
        float heart = clamp(vDepth * 0.95 + (vHue - 0.5) * 0.24, 0.0, 1.0);
        vec3 petalTone = mix(${ratio('#e8dbe8', PETAL)}, ${ratio('#b3a7cc', PETAL)}, heart);
        body *= mix(vec3(1.0), petalTone * mix(0.9, 1.12, fract(vHue * 5.7)), petal);
        // Copper in the shade keeps its darkness and loses its red. Red leaves with no sky on them turn a whole crown maroon.
        body = mix(body, vec3(dot(body, vec3(0.3, 0.5, 0.2))) * vec3(1.18, 0.98, 1.04), (1.0 - petal) * mix(0.25, 0.75, heart));
        // Little sky reaches twigs and leaves inside a bough, so dark hollows still part one bough from the next. White petals
        // hand the skylight on from one to another, so a cloud of them never goes dark. That also takes some blue out of it.
        vec3 sky = skyAmbient(n) * mix(mix(0.13, 0.5, petal), 2.05, vOpen);
        sky = mix(sky, vec3(dot(sky, vec3(0.3, 0.5, 0.2))) * vec3(1.06, 0.95, 1.12), 0.5 * petal);
        // Pale petals lit by a flame look shell pink to an adapted eye. A dim orange would read as brown.
        vec3 warm = vGlow * mix(vec3(0.8, 1.3, 2.0), vec3(0.8, 1.72, 5.2), petal);
      #endif
        // Thin petals and leaves pass some skylight from the far side.
        sky += skyAmbient(-n) * uThrough *
      #ifdef UPRIGHT
          0.3 * vOpen;
      #else
          mix(0.3 * vOpen, 0.3 + 0.25 * vOpen, petal);
      #endif
      #ifdef UPRIGHT
        warm += ${linear('#ffbe7d')} * vPetal;
      #else
        warm += ${linear('#ffc9a4')} * vPetal * mix(0.2, 1.0, petal);
      #endif
        vec3 color = body * (sky + warm);
        // A little blue sky on the top of the crown, at a low angle only. Turned-away faces and cut edges get none.
        float graze = pow(1.0 - min(abs(dot(n, eye)), 1.0), 4.0) * smoothstep(0.1, 0.8, n.y);
        color += ${linear('#6a8bc4')} * graze * (0.022 + uGloss * 0.22) * vOpen * smoothstep(0.7, 1.0, leaf.a);
        // Blossom never blooms like a lamp. Scale all three colours together, so a bright petal stays amber and not white.
        color *= min(1.0, 0.86 / max(max(color.r, color.g), max(color.b, 1e-4)));
        gl_FragColor = vec4(diagnose(applyHaze(color, vW, cameraPosition), n), a);
      #endif
      }`,
  });
  const mesh = withDiagnostics(new THREE.Mesh(instanced, material));
  const shadow = variantOf(material, { SHADOW_ONLY: 1 });
  shadow.alphaToCoverage = false;
  mesh.customDepthMaterial = mesh.customDistanceMaterial = shadow;
  mesh.name = name;
  mesh.frustumCulled = false;
  return mesh;
}
