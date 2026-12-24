import * as THREE from 'three';
import { DIAGNOSTIC_GLSL, SKY_GLSL } from './Atmosphere.js';

export const MAX_ROCKS = 22;

/**
 * Mountain water: a planar mirror of the real scene, Schlick Fresnel (F0 0.02), depth absorption and foam behind rocks.
 * Dark shapes keep a crisp mirror image. Lantern light gets a second, long lobe along the line of sight. That lobe leans
 * upward, because at a low angle the eye sees more of the wave fronts that face it, and those mirror the lights above.
 * Each light becomes a tall ribbon that the ripples break up, and many lanterns turn the basin gold.
 * The colour is premultiplied, so the real river bed shows through where the water is shallow and seen from above.
 */
export function createRiverMaterial({ water, vapor, mirror, wind }) {
  return new THREE.ShaderMaterial({
    name: 'River',
    transparent: true,
    premultipliedAlpha: true,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    uniforms: {
      ...wind.uniforms,
      uMirror: { value: mirror.texture }, uMirrorMatrix: { value: new THREE.Matrix4() }, uTaps: { value: 10 },
      uRipple: { value: water.normalMap }, uVapor: { value: vapor.map },
      uRocks: { value: Array.from({ length: MAX_ROCKS }, () => new THREE.Vector4(0, 999, 0, 0)) },
    },
    vertexShader: /* glsl */`
      attribute vec4 aFlow; // direction x, z, speed in m/s, depth in m
      attribute vec2 aEdge; // metres to the bank, drop of the bed under a ledge
      uniform float uWindTime;
      varying vec3 vW; varying vec4 vFlow; varying vec2 vEdge;
      void main() {
        vec4 w = modelMatrix * vec4(position, 1.0);
        float rough = smoothstep(0.7, 1.8, aFlow.z) * smoothstep(0.0, 0.6, aEdge.x);
        // Standing waves hold their place while the water runs through them.
        w.y += rough * (0.028 * sin(dot(w.xz, vec2(2.1, 1.3)) + sin(w.z * 1.7) - uWindTime * 1.1) + 0.018 * sin(dot(w.xz, vec2(-3.7, 4.4)) + uWindTime * 2.3));
        vW = w.xyz; vFlow = aFlow; vEdge = aEdge;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: /* glsl */`
      uniform sampler2D uMirror; uniform mat4 uMirrorMatrix; uniform int uTaps;
      uniform sampler2D uRipple; uniform sampler2D uVapor;
      uniform vec4 uRocks[${MAX_ROCKS}];
      uniform float uWindTime;
      uniform vec2 uWindDir;
      varying vec3 vW; varying vec4 vFlow; varying vec2 vEdge;
      ${SKY_GLSL}
      ${DIAGNOSTIC_GLSL}

      vec2 slope(vec2 p) { vec3 n = texture2D(uRipple, p).xyz * 2.0 - 1.0; return n.xy; }

      // a is 1 inside the mirror image and falls to nearly 0 past its border, so border pixels do not smear.
      vec4 mirrored(vec3 ray, float reach, float blur) {
        ray.y = max(abs(ray.y), 0.004);
        vec4 q = uMirrorMatrix * vec4(vW + ray * reach, 1.0);
        vec2 uv = q.xy / max(q.w, 0.05); // a ray that turns back over the eye has no place in the image
        vec2 past = max(abs(uv - 0.5) - 0.498, 0.0);
        return vec4(min(textureLod(uMirror, clamp(uv, 0.002, 0.998), blur).rgb, vec3(6.0)), 0.02 + 0.98 * step(0.05, q.w) * exp(-(past.x + past.y) * 60.0));
      }

      /** 1 for flame-coloured light, 0 for sky, dusk, trees and stone. It works for a far, dim lantern too. */
      float flameLight(vec3 c) {
        // A 2000-2900 K flame keeps green above blue. The mauve dusk does not, so the second factor leaves it out.
        float warm = (c.r - 1.38 * c.b) * smoothstep(0.0, 0.035, c.g - 1.02 * c.b);
        return smoothstep(0.004, 0.085, warm);
      }

      void main() {
        vec2 flow = normalize(vFlow.xy + 1e-5);
        float speed = vFlow.z;
        vec2 across = vec2(-flow.y, flow.x);
        vec3 toEye = cameraPosition - vW;
        float gap = length(toEye);
        vec3 eye = toEye / gap;

        // Rocks and bridge posts part the current: a pillow in front, a churned tail behind.
        float churn = 0.0;
        for (int i = 0; i < ${MAX_ROCKS}; i++) {
          vec4 rock = uRocks[i];
          if (rock.w <= 0.0) continue; // an empty place in the list
          vec2 d = vW.xz - rock.xy;
          float along = dot(d, flow);
          float side = dot(d, across);
          float r = length(d) - rock.z;
          float collar = 1.0 - smoothstep(0.0, 0.17 + rock.z * 0.16, r);
          float spread = side / (rock.z * (0.8 + max(along, 0.0) * 0.28 / (rock.z + 0.2)) + 0.05);
          float tail = smoothstep(0.0, rock.z * 0.7, along) * exp(-max(along - rock.z, 0.0) / (rock.z * 2.6 + 0.25)) * exp(-spread * spread);
          churn = max(churn, max(collar * 0.8, tail) * rock.w);
        }
        float shore = 1.0 - smoothstep(0.0, 0.5, vEdge.x);
        float rapid = smoothstep(0.75, 1.9, speed);
        float ledge = vEdge.y;

        // Metres of water in one pixel. Past about 10 m the reflection is read as fine, smooth waves, not as single dots.
        vec2 pixelX = dFdx(vW.xz);
        vec2 pixelY = dFdy(vW.xz);
        float reach = length(abs(pixelX) + abs(pixelY));
        float calm = smoothstep(0.012, 0.035, reach);

        // Two copies of the pattern slide with the current and trade places, so it never stretches.
        float cycle = 1.9;
        float phaseA = fract(uWindTime / cycle);
        float phaseB = fract(uWindTime / cycle + 0.5);
        float swap = abs(phaseA * 2.0 - 1.0);
        vec2 offA = flow * speed * (phaseA - 0.5) * cycle;
        vec2 offB = flow * speed * (phaseB - 0.5) * cycle;
        // The pattern is laid along the stream.
        #define STREAM(P) vec2(dot((P), across), dot((P), flow))
        vec2 pa = vW.xz - offA;
        vec2 pb = vW.xz - offB + 3.7;
        vec2 broad = mix(slope(pa * 0.13), slope(pb * 0.13), swap);
        broad *= 1.0 - 0.6 * smoothstep(0.12, 0.45, reach); // a wave thinner than two pixels would draw a line in every second row
        vec2 mid = mix(slope(pa * 0.41 + 0.3), slope(pb * 0.41 + 0.3), swap);
        vec2 fine = mix(slope(pa * 1.27 + 0.7), slope(pb * 1.27 + 0.7), swap);
        // A breath of wind crosses the still basin as cat's paws.
        vec2 breeze = slope(vW.xz * 0.21 - uWindDir * uWindTime * 0.32);
        float paws = smoothstep(0.42, 0.68, texture2D(uVapor, vW.xz * 0.012 - uWindDir * uWindTime * 0.006).r);
        float rough = mix(0.07, 0.8, rapid) + churn * 0.8;
        float fade = 1.0 / (1.0 + gap * 0.012);
        vec2 bump = broad * 0.1 * rough + mid * 0.13 * rough + fine * 0.075 * rough * fade + breeze * (0.012 + 0.034 * paws) * (1.0 - rapid);
        vec3 n = normalize(vec3(bump.x, 1.0, bump.y));

        float facing = clamp(dot(n, eye), 0.0, 1.0);
        float fresnel = 0.02 + 0.98 * pow(1.0 - facing, 5.0);

        // Waves smaller than the texture can show tilt toward and away from the eye. At a low angle that spreads a light
        // many times farther down the water than across it. Even taps read the crisp image and odd taps the long lobe.
        vec3 toward = normalize(vec3(eye.x, 0.0, eye.z) + 1e-5);
        vec3 aside = vec3(-toward.z, 0.0, toward.x);
        float low = pow(1.0 - clamp(eye.y, 0.0, 1.0), 2.0);
        float grain = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
        // The few taps leave gaps in the long lobe. Per-pixel grain fills them with dots, which make a mesh on far water. There each
        // wave picks the place of its taps instead: about ten pixels long at any distance, so the light breaks into level dashes.
        float swell = grain;
        if (calm > 0.0) {
          float octave = log2(reach * 10.0);
          float fine0 = 0.13 * exp2(-floor(octave));
          vec2 drift = uWindDir * uWindTime * 0.02;
          vec2 tilt = mix(textureGrad(uRipple, vW.xz * fine0 + drift, pixelX * fine0, pixelY * fine0).xy,
            textureGrad(uRipple, vW.xz * fine0 * 0.5 + drift, pixelX * fine0 * 0.5, pixelY * fine0 * 0.5).xy, fract(octave)) * 2.0 - 1.0;
          swell = clamp(0.5 + 2.5 * dot(tilt, toward.xz), 0.0, 1.0);
        }
        float seat = mix(grain, swell, calm);
        int folds = calm > 0.0 ? 3 : 1; // more taps of the long lobe, only where the gaps would show
        float micro = 0.008 + 0.03 * rough + 0.008 * paws;
        float stretch = (0.095 + 0.055 * rough + 0.025 * paws) * mix(0.75, 1.75, low);
        float pairs = max(float(uTaps / 2), 1.0);
        // One tap covers a short piece of the lobe. A little blur joins the pieces. More would wash a far lantern into the hill.
        float blur = clamp(log2(stretch * 1.6 / pairs * float(textureSize(uMirror, 0).y) * 0.4), 0.0, 1.65);
        float farBlur = mix(blur, 2.5 + 0.5 * smoothstep(0.08, 0.3, reach), calm);
        vec4 crisp = vec4(0.0);
        vec4 flames = vec4(0.0);
        vec4 ribbon = vec4(0.0);
        for (int i = 0; i < 8; i++) {
          if (float(i) >= pairs) break;
          float k = (float(i) + seat) / pairs * 2.0 - 1.0;
          float swing = (mod(float(i), 2.0) * 2.0 - 1.0) * (0.4 + 0.6 * seat);
          vec4 s = mirrored(reflect(-eye, normalize(n + toward * k * micro + aside * swing * micro * 0.12)), 34.0, calm * 1.2);
          float w = s.a * exp(-k * k * 1.6);
          float hot = flameLight(s.rgb);
          crisp += vec4(s.rgb * (1.0 - hot), 1.0) * w;
          flames += vec4(s.rgb * hot, 1.0) * w;
          // The long lobe reaches from a little below the mirror direction to about 26 degrees above it, where the late lanterns rise.
          for (int j = 0; j < 3; j++) {
            if (j >= folds) break;
            float part = mix(grain, (float(j) + swell) / 3.0, calm); // the three taps start in one place, so no border shows
            float kRibbon = mix(-0.22, 1.38, (float(i) + part) / pairs);
            swing = (mod(float(i + j), 2.0) * 2.0 - 1.0) * (0.4 + 0.6 * part);
            s = mirrored(reflect(-eye, normalize(n + toward * kRibbon * stretch + aside * swing * stretch * 0.045 * (1.0 - 0.6 * calm))), 120.0, farBlur);
            w = s.a * exp(-(kRibbon - 0.25) * (kRibbon - 0.25) * 0.9);
            ribbon += vec4(s.rgb * flameLight(s.rgb), 1.0) * w;
          }
        }
        // Facets that lean the right way flash and the others go nearly out, a little under 1 on average, so dark water parts the streaks.
        float lean = dot(broad * 0.5 + mid * 0.55 + fine * 0.45 * fade + breeze * 0.4, toward.xz);
        float facet = mix(0.04, 2.8, smoothstep(-0.13, 0.24, lean));
        vec3 light = flames.rgb / flames.a * 0.65 + ribbon.rgb / ribbon.a * 1.15;
        // light holds flame colours only, so this lift never reaches the sky or the trees. It is the same near and far, and faint warmth stays as it is.
        // The dark troughs between the streaks come from the low end of facet, 0.04, not from this lift.
        float lit = dot(light, vec3(0.2126, 0.7152, 0.0722));
        light *= 1.0 + 0.45 * smoothstep(0.02, 0.16, lit);
        light *= 1.0 - 0.15 * calm; // flat attenuation on calm water, the same for every flame colour
        vec3 mirror = crisp.rgb / crisp.a; // sky, hills and trees
        // One lit wave far away stays near the light of its paper lantern. A sharp peak would be a white dot.
        float ceiling = mix(6.5, 2.4, calm);
        vec3 flame = light * facet;
        flame *= ceiling / max(ceiling, max(flame.r, max(flame.g, flame.b)));

        // Longer paths through the water lose more light, red first.
        float depth = max(vFlow.w, 0.0);
        float path = depth / max(eye.y * 0.75 + 0.25, 0.2);
        float clear = exp(-path * (1.55 + 0.8 * rapid));
        vec3 deep = vec3(0.0062, 0.0146, 0.0235) + skyAmbient(vec3(0.0, 1.0, 0.0)) * vec3(0.016, 0.03, 0.036);

        // Foam: lace that tears open as it drifts.
        vec2 fa = STREAM(pa) * vec2(0.52, 0.2);
        vec2 fb = STREAM(pb) * vec2(0.52, 0.2);
        vec4 laceA = texture2D(uVapor, fa * 1.9);
        vec4 laceB = texture2D(uVapor, fb * 1.9);
        vec4 beadA = texture2D(uVapor, fa * 7.0);
        vec4 beadB = texture2D(uVapor, fb * 7.0);
        float lace = mix(laceA.b * 0.5 + laceA.g * 0.5, laceB.b * 0.5 + laceB.g * 0.5, swap);
        float bead = mix(beadA.a * 0.5 + beadA.g * 0.5, beadB.a * 0.5 + beadB.g * 0.5, swap);
        float supply = churn * smoothstep(0.35, 1.0, speed) * 0.5 + rapid * 0.1 + ledge * 0.56 + shore * smoothstep(0.5, 1.3, speed) * 0.16;
        float foam = smoothstep(1.0 - supply, 1.34 - supply * 0.75, lace * 0.72 + bead * 0.62);
        foam = clamp(foam * (0.45 + 0.6 * bead), 0.0, 0.82);

        vec3 color = mirror * fresnel + deep * (1.0 - fresnel) * (1.0 - clear);
        float alpha = 1.0 - (1.0 - fresnel) * clear;
        // Foam is white bubbles. The dusk makes it #9cb0c9, so only part of the sky's blue goes in.
        vec3 dusk = skyAmbient(n);
        vec3 froth = vec3(0.52, 0.56, 0.6) * (mix(vec3(dot(dusk, vec3(0.3, 0.5, 0.2))), dusk, 0.5) * 1.15 + 0.015) + (mirror + flame) * 0.05;
        color = mix(color, froth, foam);
        alpha = mix(alpha, 1.0, foam);
        // The film of water thins to nothing on the bank.
        float film = smoothstep(0.0, 0.05, vFlow.w + 0.015);
        color *= film; alpha *= film;

        float haze = valleyHaze(cameraPosition, vW);
        color = mix(color, valleyAir(-eye) * alpha, haze);
        // The wave facets that carry a light meet it at a lower angle than the mean surface does, so it keeps more than the sky.
        // A flame also carries through mist better than dark water does.
        color += flame * pow(fresnel, 0.7) * (1.0 - foam) * film * pow(max(1.0 - haze, 0.0), 0.45);
        gl_FragColor = vec4(diagnose(color, n), alpha);
      #if VIEW_MODE > 0
        gl_FragColor.a = 1.0;
      #endif
      }`,
  });
}
