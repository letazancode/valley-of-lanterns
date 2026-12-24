import * as THREE from 'three';
import { DIAGNOSTIC_GLSL, SKY_GLSL, glsl, seen } from './Atmosphere.js';

const lin = (hex) => { const c = new THREE.Color(hex); return `vec3(${c.r.toFixed(5)}, ${c.g.toFixed(5)}, ${c.b.toFixed(5)})`; };

/**
 * Lit kozo paper for the close lantern. Local units are metres, y = 0 is the rim and the flame stands on the axis.
 * The light that reaches each point of paper is worked out from the real flame position, then passed through six
 * pasted panels. A second path looks along the view ray through the thin sheet, so the flame, the wax pad and the
 * crossed cords show as soft shapes behind the paper and move against it as the visitor walks round.
 */
export function createWashiMaterial(washi, { height, flameY }) {
  return new THREE.ShaderMaterial({
    name: 'KozoWashi',
    side: THREE.DoubleSide,
    uniforms: {
      uMasks: { value: washi.translucencyMap },
      uAlbedo: { value: washi.map },
      uNormal: { value: washi.normalMap },
      uFlicker: { value: 1 },
      uDraft: { value: 0 },
      uTime: { value: 0 },
      uEyeLocal: { value: new THREE.Vector3() },
      uFlame: { value: new THREE.Vector3(0, flameY, 0) },
    },
    vertexShader: /* glsl */`
      attribute float arc;
      uniform float uDraft;
      uniform float uTime;
      varying vec2 vPanel;
      varying float vArc;
      varying vec3 vLocal;
      varying vec3 vLocalNormal;
      varying vec3 vWorld;
      varying mat3 vToWorld;
      void main() {
        vec3 p = position;
        // Warm air fills the bag unevenly: panels breathe a few millimetres in and out.
        float a = atan(p.z, p.x);
        float loose = smoothstep(0.02, 0.2, p.y) * (1.0 - smoothstep(0.74, 0.84, p.y));
        p += normal * loose * (0.0022 * sin(uTime * 2.1 + a * 3.0 + p.y * 9.0) + 0.0016 * sin(uTime * 4.7 - a * 2.0 + p.y * 17.0)) * (0.5 + uDraft);
        vPanel = vec2(uv.x * 6.0, uv.y);
        vArc = arc;
        vLocal = p;
        vLocalNormal = normal;
        vToWorld = mat3(modelMatrix);
        vec4 world = modelMatrix * vec4(p, 1.0);
        vWorld = world.xyz;
        gl_Position = projectionMatrix * viewMatrix * world;
      }`,
    fragmentShader: /* glsl */`
      uniform sampler2D uMasks;
      uniform sampler2D uAlbedo;
      uniform sampler2D uNormal;
      uniform float uFlicker;
      uniform vec3 uEyeLocal;
      uniform vec3 uFlame;
      varying vec2 vPanel;
      varying float vArc;
      varying vec3 vLocal;
      varying vec3 vLocalNormal;
      varying vec3 vWorld;
      varying mat3 vToWorld;
      ${SKY_GLSL}
      ${DIAGNOSTIC_GLSL}
      const float HEIGHT = ${height.toFixed(4)};

      float line(float x, float at, float width) { return 1.0 - smoothstep(width * 0.35, width, abs(x - at)); }

      void main() {
        float panel = floor(vPanel.x);
        float q = fract(vPanel.x);
        float radius = max(length(vLocal.xz), 0.02);
        float width = radius * 1.0472;           // panel width here, metres
        float across = q * width;                // metres from the panel's pasted edge
        // Each panel is its own sheet: fibres keep their true size and break at a seam.
        vec2 sheet = vec2(across, vArc) / 0.28 + vec2(panel * 0.371, panel * 0.617);
        vec4 masks = texture2D(uMasks, sheet * vec2(1.0, 1.0));
        vec4 broad = texture2D(uMasks, sheet * 0.31 + 0.37);
        float fibre = masks.g;
        float cloud = mix(masks.b, broad.b, 0.55);

        // 10 mm shofu paste overlap with a slightly torn edge. Double paper plus paste passes about 30% less light.
        float torn = (masks.b - 0.5) * 0.0022 + (broad.b - 0.5) * 0.0016;
        float seam = smoothstep(-0.0004, 0.0009, across + torn) * (1.0 - smoothstep(0.0098, 0.0112, across + torn));
        float pasteEdge = line(across + torn, 0.0104, 0.0014) + line(across, 0.0002, 0.0011);

        // Flat-pack folds: one down the middle of each panel and three round the bag.
        float wander = (broad.b - 0.5) * 0.006;
        float foldDown = line(q * width - width * 0.5 + wander, 0.0, 0.0016) * smoothstep(0.03, 0.1, vArc);
        float foldRound = line(vArc + wander, 0.235, 0.0016) + line(vArc + wander, 0.47, 0.0016) + line(vArc + wander, 0.705, 0.0016);
        float fold = clamp(foldDown * 0.8 + foldRound, 0.0, 1.0);

        // Charcoal smoke stains the lowest 4 cm.
        float soot = (1.0 - smoothstep(0.004, 0.04 + (cloud - 0.5) * 0.03, vLocal.y));
        // Folded paper is pasted round the hoop.
        float hem = 1.0 - smoothstep(0.0115, 0.013, vLocal.y);

        float transmit = 0.94 + (cloud - 0.5) * 0.62;
        transmit *= 1.0 - fibre * 0.68;
        transmit *= 1.0 - seam * 0.33;
        transmit *= 1.0 - clamp(pasteEdge, 0.0, 1.0) * 0.14;
        transmit *= 1.0 - fold * 0.13;
        transmit *= 1.0 - masks.a * 0.5;
        transmit *= 1.0 - soot * 0.5;
        transmit *= 1.0 - hem * 0.45;

        // Surface relief from the same sheet.
        vec3 outward = normalize(vLocalNormal);
        vec3 east = normalize(cross(vec3(0.0, 1.0, 0.0), outward) + vec3(1e-4, 0.0, 0.0));
        vec3 north = cross(outward, east);
        vec2 bump = (texture2D(uNormal, sheet).xy * 2.0 - 1.0) * 0.85 + (texture2D(uNormal, sheet * 0.31 + 0.37).xy * 2.0 - 1.0) * 0.7;
        bump.x += (line(across + torn, 0.0104, 0.002) - line(across, 0.0, 0.002)) * 0.5;
        bump += vec2(foldDown, foldRound) * 0.28;
        vec3 relief = normalize(outward + east * bump.x + north * bump.y);

        // Light from the flame to this point of paper, plus light that bounced inside the bag.
        vec3 toFlame = uFlame - vLocal;
        float d2 = dot(toFlame, toFlame);
        float direct = max(dot(-relief, toFlame) / sqrt(d2), 0.0) / (d2 + 0.03);
        float up = clamp(vLocal.y / HEIGHT, 0.0, 1.0);
        // Light bounces many times in the bag, so the crown stays amber although the flame is far below.
        float bounce = mix(0.45, 0.6, smoothstep(0.3, 1.0, up));
        // The wax pad shades the lowest ring from below the flame.
        float light = (direct * 0.052 + bounce) * uFlicker;
        // Written as screen colours at full light: 2500 K near the rim, 2900 K at the belly, muted amber at the crown.
        vec3 warmth = mix(${glsl(seen('#f0a044'))}, ${glsl(seen('#f2bd74'))}, smoothstep(0.0, 0.34, up) * (1.0 - smoothstep(0.3, 0.66, up)));
        warmth = mix(warmth, ${glsl(seen('#d98a48'))}, smoothstep(0.42, 0.98, up));

        bool inside = !gl_FrontFacing;
        vec3 color;
        vec3 eyeRay = normalize(vLocal - uEyeLocal);
        vec3 worldNormal = normalize(vToWorld * relief);
        vec3 toEye = normalize(cameraPosition - vWorld);
        vec3 paper = texture2D(uAlbedo, sheet).rgb * mix(vec3(1.0), vec3(0.42, 0.36, 0.32), soot * 0.75);

        if (inside) {
          color = paper * warmth * light * 1.25;
          worldNormal = -worldNormal;
        } else {
          // Seen edge-on, light has a longer way through the sheet, so the outline cools to the sky's blue.
          float slant = pow(1.0 - clamp(dot(toEye, normalize(vToWorld * outward)), 0.0, 1.0), 4.0);
          color = warmth * light * transmit * (1.0 - slant * 0.6);

          // Along the view ray, past the paper. Everything softens with its distance behind the sheet.
          float facing = max(dot(-eyeRay, outward), 0.0);
          vec2 flat2 = eyeRay.xz;
          float reach = max(-dot(vLocal.xz - uFlame.xz, flat2) / max(dot(flat2, flat2), 1e-4), 0.0);
          vec3 closest = vLocal + eyeRay * reach;
          vec2 miss = vec2(length(closest.xz - uFlame.xz), closest.y - uFlame.y);
          float spread = 0.016 + 0.05 * reach;
          float hot = exp(-(miss.x * miss.x) / (spread * spread) - (miss.y * miss.y) / (spread * spread * 2.6));
          color += vec3(1.0, 0.46, 0.1) * hot * facing * transmit * 0.95 * uFlicker;

          // Wax pad (55 mm) and crossed cords 30 mm above the rim, met by the ray at their own level.
          float drop = (0.03 - vLocal.y) / min(eyeRay.y, -1e-3);
          if (drop > 0.0 && eyeRay.y < 0.0) {
            vec2 hit = vLocal.xz + eyeRay.xz * drop;
            float soft = 0.003 + 0.055 * drop;
            float insideBag = 1.0 - smoothstep(0.18, 0.2, length(hit));
            vec2 pad = smoothstep(vec2(0.0275 + soft), vec2(0.0275 - soft), abs(hit));
            vec2 cord = exp(-(hit.yx * hit.yx) / (soft * soft + 0.00002)) * min(1.0, 0.0042 / soft);
            float shade = max(pad.x * pad.y * 0.85, max(cord.x, cord.y) * 0.9) * insideBag;
            color *= 1.0 - shade * 0.72 * facing;
          }
        }

        // Outside the paper is plain fibre under a cold sky.
        float graze = pow(1.0 - clamp(abs(dot(toEye, worldNormal)), 0.0, 1.0), 3.2);
        vec3 sky = skyAmbient(worldNormal);
        color += paper * sky * 0.3;
        if (!inside) color += ${lin('#6a8bc4')} * graze * (1.15 + 0.3 * worldNormal.y) * (0.75 + 0.5 * fibre);

        color = min(color, vec3(0.93, 0.8, 0.7)); // paper never blooms, only the flame does
        color = applyHaze(color, vWorld, cameraPosition);
        gl_FragColor = vec4(diagnose(color, worldNormal), 1.0);
      }`,
  });
}

/** A camera-facing sheet that draws a wax flame: 55 mm tall, blue foot, dark wick zone, bright tear, orange edge. */
export function createFlameMaterial() {
  return new THREE.ShaderMaterial({
    name: 'WaxFlame',
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    uniforms: { uTime: { value: 0 }, uFlicker: { value: 1 }, uLean: { value: new THREE.Vector2() } },
    vertexShader: /* glsl */`
      varying vec2 vUv;
      void main() {
        vUv = uv;
        vec4 base = modelMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        vec3 side = normalize(cross(vec3(0.0, 1.0, 0.0), cameraPosition - base.xyz) + vec3(1e-5, 0.0, 0.0)); // never zero, even straight above
        float size = length(modelMatrix[0].xyz);
        vec3 p = base.xyz + (side * position.x + vec3(0.0, 1.0, 0.0) * position.y) * size;
        gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
      }`,
    fragmentShader: /* glsl */`
      uniform float uTime;
      uniform float uFlicker;
      uniform vec2 uLean;
      varying vec2 vUv;
      void main() {
        float y = vUv.y * 1.25;
        float x = (vUv.x - 0.5) * 2.0;
        x += uLean.x * y * y * 0.5 + sin(uTime * 60.0 + y * 6.0) * 0.035 * y * y + sin(uTime * 7.3 + y * 3.0) * 0.06 * y;
        y /= 0.86 + 0.14 * uFlicker;
        float half_ = 0.62 * pow(max(y, 0.0), 0.42) * pow(max(1.0 - y, 0.0), 0.72);
        float body = 1.0 - smoothstep(half_ * 0.45, half_ + 0.03, abs(x));
        if (y <= 0.0 || y >= 1.0) body = 0.0;
        float core = (1.0 - smoothstep(0.0, half_ * 0.72 + 0.01, abs(x))) * smoothstep(0.12, 0.34, y) * (1.0 - smoothstep(0.62, 0.98, y));
        vec3 color = vec3(3.2, 1.05, 0.2) * body + vec3(6.5, 4.4, 1.9) * core;
        color += vec3(0.05, 0.12, 0.5) * body * (1.0 - smoothstep(0.02, 0.2, y));
        gl_FragColor = vec4(color * uFlicker, 1.0);
      }`,
  });
}

/**
 * Small lamps seen from a few steps away: the oiled paper liner in a stone lantern (2400 K) and the ribbed chochin.
 * uv.y runs up the lamp. ribs is the number of bamboo turns, or 0.
 */
export function createLampPaper(washi, { ribs = 0, seams = 6, level = 1 } = {}) {
  return new THREE.ShaderMaterial({
    name: ribs ? 'ChochinPaper' : 'OiledPaperLiner',
    side: THREE.DoubleSide,
    uniforms: { uMasks: { value: washi.translucencyMap }, uFlicker: { value: 1 }, uRibs: { value: ribs }, uSeams: { value: seams }, uLevel: { value: level } },
    vertexShader: /* glsl */`
      varying vec2 vUv; varying vec3 vN; varying vec3 vW;
      void main() {
        vUv = uv; vN = mat3(modelMatrix) * normal;
        vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: /* glsl */`
      uniform sampler2D uMasks; uniform float uFlicker; uniform float uRibs; uniform float uSeams; uniform float uLevel;
      varying vec2 vUv; varying vec3 vN; varying vec3 vW;
      ${SKY_GLSL}
      ${DIAGNOSTIC_GLSL}
      void main() {
        vec3 n = normalize(vN) * (gl_FrontFacing ? 1.0 : -1.0);
        vec3 eye = normalize(cameraPosition - vW);
        float facing = clamp(dot(n, eye), 0.0, 1.0);
        vec4 masks = texture2D(uMasks, vUv * vec2(1.0, 0.5));
        vec4 detail = texture2D(uMasks, vUv * vec2(3.0, 1.5));
        float transmit = (0.55 + masks.r * 0.55) * (1.0 - detail.g * 0.3);
        float rise = (vUv.y - 0.36) / 0.34; // a product, because pow() of a negative number is undefined
        float heart = exp(-rise * rise);
        vec3 warmth = mix(${glsl(seen('#c4702c'))}, ${glsl(seen('#f4b566'))}, heart * (0.45 + 0.55 * facing));
        vec3 color = warmth * transmit * (0.45 + 0.65 * heart) * uLevel * uFlicker;
        if (uRibs > 0.0) {
          // The rib climbs as one helix. Paper sinks between its turns.
          float turn = fract(vUv.y * uRibs + vUv.x);
          float rib = 1.0 - smoothstep(0.05, 0.11, abs(turn - 0.5));
          color *= (1.0 - rib * 0.55) * (0.86 + 0.2 * sin(turn * 3.1416));
        }
        color += skyAmbient(n) * 0.35 + ${lin('#6a8bc4')} * pow(1.0 - facing, 3.0) * 0.16;
        gl_FragColor = vec4(diagnose(applyHaze(min(color, vec3(0.95, 0.8, 0.7)), vW, cameraPosition), n), 1.0);
      }`,
  });
}
