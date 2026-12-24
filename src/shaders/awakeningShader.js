import { HalfFloatType, RawShaderMaterial, Vector2, WebGLRenderTarget } from 'three';
import { FullScreenQuad, Pass } from 'three/addons/postprocessing/Pass.js';

/**
 * The eyes of the waking visitor: two soft curved lids, a lens that finds its focus and a warm veil. It is a second material for the output
 * pass of Engine.js, before the tone curve, and a small blur pass in front of it. The plain material of the pass is never changed:
 * the pass wears it again as soon as the eyes are clear, and all of this is let go.
 *
 * These are RawShaderMaterials with no version, so this is GLSL ES 1.00: no textureSize, and loops of a fixed length.
 */

/** Lengths are half heights of the picture, so y runs from -1 to 1. */
export const LIDS = {
  seam: -0.03, // where the lids meet: just under the middle of the picture
  seamBow: 0.12, // closed lids meet in a line that hangs a little
  clear: 1.28, // an open lid rests this far from the middle, past the frame and its own feather
  sag: [0.02, 0.26], // how far the lid arches: a base, and more for each unit of width over height
  lag: [0.2, 0.18], // how much later the corners of the eye open than its middle, in the same form
  lower: 0.55, // the lower lid arches less
  widest: 1.8, // a wider picture gets no more arch
  narrowest: 0.95, // the eye is never narrower than this. An upright phone shows the middle of a wide eye, and its corners are past the sides
  lift: [2.43, -4.27, 2.84], // how far the lids are apart for an openness o: o * (2.43 - 4.27 o + 2.84 o * o). Just under a half is already well open, for the title page
  feather: [0.1, 0.16], // the soft edge, and what a full blur adds
};
/**
 * Defocus: a true Gaussian, worked out at a quarter of the size. sigma: a share of the picture height at full blur. shown: from this blur on only the
 * soft picture shows. Below it the sharp one comes back through it. limit: no pixel counts for more light than this, so a broken one stays small.
 */
export const LENS = { sigma: 0.022, shown: 0.2, share: 4, least: 64, limit: 24, first: 1.6, wider: 3 };
/** Scene-linear skin in the dark, plum to espresso. Never zero. */
export const LID_COLOR = [0.03, 0.013, 0.0165];
/** What a lantern shines through a thin lid. */
const LID_LIGHT = [0.62, 0.15, 0.08];
/** The skin darkens away from the line where the lids meet, so it reads as round and not as a flat sheet. */
const ROUND = 0.4;
const VEIL = [0.02, 0.0125, 0.0105];
/** What the glow adds round a light at full blur. */
const HALO = 0.5;
/** How much of each colour of the wide glow the skin passes, and how soon it is full. */
const THROUGH = [0.3, 0.54, 0.162];
const FULL = 0.667;
const OPEN = 0.9999;
export const SHARP = 0.0001; // no blur at all below this

const f = (value) => { const text = String(value); return /[.e]/.test(text) ? text : `${text}.0`; };
const v3 = (values) => `vec3(${values.map(f).join(', ')})`;

/** Plain numbers in, the open share of one pixel out: 0 behind a lid, 1 in the opening. The test runs these same lines as JavaScript. */
export const LID_GLSL = /* glsl */`
float awakenLid(float x, float y, float aspect, float open, float blur) {
  float eye = max(aspect, ${f(LIDS.narrowest)});
  float wide = min(eye, ${f(LIDS.widest)});
  float travel = open * (${f(LIDS.lift[0])} + open * (${f(LIDS.lift[1])} + ${f(LIDS.lift[2])} * open));
  float across = x * aspect / eye;
  float xx = across * across;
  float at = travel * (1.0 - (${f(LIDS.lag[0])} + ${f(LIDS.lag[1])} * wide) * xx * (1.0 - travel));
  float sag = (${f(LIDS.sag[0])} + ${f(LIDS.sag[1])} * wide) * (1.0 - xx);
  float seam = ${f(LIDS.seam)} + ${f(LIDS.seamBow)} * xx;
  float upper = mix(seam, ${f(LIDS.clear)} + sag, at);
  float lower = mix(seam, -${f(LIDS.clear)} - ${f(LIDS.lower)} * sag, at);
  float feather = ${f(LIDS.feather[0])} + ${f(LIDS.feather[1])} * blur;
  return smoothstep(0.0, feather, upper - y) * smoothstep(0.0, feather, y - lower);
}`;

/* ---------- the lens ---------- */

/** Nine reads, one step apart. Their weights fall as a Gaussian, and SPREAD is its real sigma in steps. */
export const WEIGHTS = (() => {
  const half = [0, 1, 2, 3, 4].map((i) => Math.exp(-0.5 * (i / 1.667) ** 2));
  const all = half[0] + 2 * half.slice(1).reduce((a, b) => a + b);
  return half.map((w) => Number((w / all).toFixed(7)));
})();
export const SPREAD = Math.sqrt(2 * WEIGHTS.reduce((sum, w, i) => sum + w * i * i, 0));

/**
 * The sigma of each round, across and down, that add up to sigma. All in pixels of the small picture. The first round is fine enough to read every
 * pixel. A later one may read further apart, because the picture is already soft there. So no round can leave copies of a bright spot.
 */
export function blurRounds(sigma) {
  const rounds = [Math.min(sigma, LENS.first)];
  let done = rounds[0];
  while (sigma - done > 1e-3) {
    rounds.push(Math.min(Math.sqrt(sigma * sigma - done * done), LENS.wider * done));
    done = Math.hypot(done, rounds.at(-1));
  }
  return rounds;
}

/** Four smooth reads take in all sixteen pixels under a small one, so a lantern two pixels wide cannot blink. */
export const SHRINK_GLSL = /* glsl */`
precision highp float;
uniform sampler2D tDiffuse; uniform vec2 uStep;
varying vec2 vUv;
vec3 light(vec2 at) { return clamp(texture2D(tDiffuse, at).rgb, 0.0, ${f(LENS.limit)}); }
void main() {
  gl_FragColor = vec4((light(vUv + uStep) + light(vUv - uStep) + light(vUv + vec2(uStep.x, -uStep.y)) + light(vUv + vec2(-uStep.x, uStep.y))) * 0.25, 1.0);
}`;

export const BLUR_GLSL = /* glsl */`
precision highp float;
uniform sampler2D tDiffuse; uniform vec2 uStep;
varying vec2 vUv;
vec3 pair(vec2 off) { return texture2D(tDiffuse, vUv + off).rgb + texture2D(tDiffuse, vUv - off).rgb; }
void main() {
  gl_FragColor = vec4(texture2D(tDiffuse, vUv).rgb * ${f(WEIGHTS[0])}${[1, 2, 3, 4].map((i) => ` + pair(uStep * ${f(i)}) * ${f(WEIGHTS[i])}`).join('')}, 1.0);
}`;

/** Runs before the output pass and only while the eyes are soft. It reads the scene and leaves a soft copy in down. It never touches the scene buffer. */
export class AwakeningLens extends Pass {
  constructor(vertexShader) {
    super();
    this.needsSwap = false;
    this.enabled = false;
    this.blur = 0;
    const target = (name) => {
      const made = new WebGLRenderTarget(LENS.least, LENS.least, { type: HalfFloatType, depthBuffer: false }); // smooth reads and no mipmaps, as is usual
      made.texture.name = name;
      return made;
    };
    this.across = target('AwakeningBlurH');
    this.down = target('AwakeningBlurV');
    const material = (name, fragmentShader) => new RawShaderMaterial({ name, vertexShader, fragmentShader, depthTest: false, depthWrite: false, uniforms: { tDiffuse: { value: null }, uStep: { value: new Vector2() } } });
    this.shrink = material('AwakeningShrink', SHRINK_GLSL);
    this.gauss = material('AwakeningBlur', BLUR_GLSL);
    this._quad = new FullScreenQuad(this.shrink);
    this._full = new Vector2(1, 1);
  }

  /** Takes the size of the scene buffer. */
  setSize(width, height) {
    this._full.set(width, height);
    const small = (length) => Math.max(LENS.least, Math.round(length / LENS.share));
    for (const target of [this.across, this.down]) target.setSize(small(width), small(height));
  }

  render(renderer, writeBuffer, readBuffer) {
    const { autoClear } = renderer;
    renderer.autoClear = false; // each draw covers its whole buffer
    const { across, down, _full: full, _quad: quad } = this;
    const draw = (material, from, to, x, y) => {
      material.uniforms.tDiffuse.value = from.texture;
      material.uniforms.uStep.value.set(x, y);
      quad.material = material;
      renderer.setRenderTarget(to);
      quad.render(renderer);
    };
    draw(this.shrink, readBuffer, down, 1 / full.x, 1 / full.y);
    for (const sigma of blurRounds((LENS.sigma * this.blur * full.y) / LENS.share)) {
      const step = sigma / SPREAD;
      draw(this.gauss, down, across, step * LENS.share / full.x, 0); // the same length across and down, also where a small side was rounded
      draw(this.gauss, across, down, 0, step * LENS.share / full.y);
    }
    renderer.autoClear = autoClear;
  }

  /** The quad's shape is shared by every pass, so it stays. */
  dispose() {
    for (const owned of [this.across, this.down, this.shrink, this.gauss]) owned.dispose();
  }
}

const PARS_GLSL = /* glsl */`
uniform float uAwakenOpen; uniform float uAwakenBlur; uniform float uAwakenVeil; uniform vec2 uAwakenTexel;
uniform sampler2D tSoft; uniform sampler2D tWideGlow;
${LID_GLSL}
vec3 awaken(vec3 seen, vec3 glow) {
  if (uAwakenBlur > ${f(SHARP)}) {
    seen = mix(seen, texture2D(tSoft, vUv).rgb + glow, smoothstep(0.0, ${f(LENS.shown)}, uAwakenBlur));
    seen += glow * uAwakenBlur * ${f(HALO)};
  }
  seen += (glow * 0.6 + ${v3(VEIL)}) * uAwakenVeil;
  float open = awakenLid(vUv.x * 2.0 - 1.0, vUv.y * 2.0 - 1.0, uAwakenTexel.y / uAwakenTexel.x, uAwakenOpen, uAwakenBlur);
  if (open < 1.0) {
    float lit = dot(texture2D(tWideGlow, vUv).rgb, ${v3(THROUGH)}) * uGlow; // lantern light spreads wide in the skin
    float warmth = lit / (1.0 + lit * ${f(FULL)}); // it levels off with no edge
    float rim = 4.0 * open * (1.0 - open); // the thin margin of the lid passes the most
    float bend = 1.0 - ${f(ROUND)} * min(abs(vUv.y * 2.0 - 1.0 - (${f(LIDS.seam)})), 1.0);
    seen = mix(${v3(LID_COLOR)} * bend * (1.0 + rim + uAwakenVeil) + ${v3(LID_LIGHT)} * warmth * (0.12 + 0.4 * rim), seen, open);
  }
  return seen;
}
`;

/** The lines of ditheredOutput() in Engine.js that this extends. */
const DECLARED = 'uniform float uGlow;';
const GLOW_LINE = 'gl_FragColor.rgb += texture2D( tGlow, vUv ).rgb * uGlow;';
const AWAKEN_LINE = `if ( uAwakenOpen < ${f(OPEN)} || uAwakenBlur > ${f(SHARP)} ) gl_FragColor.rgb = awaken( gl_FragColor.rgb, texture2D( tGlow, vUv ).rgb * uGlow );`;
const VARYING = 'varying vec2 vUv;';

/**
 * A second output material with the eyes in it. plain stays as it is. Both share their uniform values, so the pass feeds the one it wears.
 * soft: the texture that AwakeningLens fills. wideGlow: a wide, already smooth level of the bloom.
 */
export function createAwakeningOutputMaterial(plain, { soft, wideGlow }) {
  for (const line of [DECLARED, GLOW_LINE, VARYING]) if (plain.fragmentShader.split(line).length !== 2) throw new Error(`the output shader has changed: ${line}`);
  const texel = { value: [1, 1] };
  const material = new RawShaderMaterial({
    name: `${plain.name}Awakening`, vertexShader: plain.vertexShader, defines: { ...plain.defines },
    // Not material.clone(): that drops a texture that belongs to a render target, such as the glow.
    uniforms: { ...plain.uniforms, uAwakenOpen: { value: 1 }, uAwakenBlur: { value: 0 }, uAwakenVeil: { value: 0 }, uAwakenTexel: texel, tSoft: { value: soft }, tWideGlow: { value: wideGlow } },
    fragmentShader: plain.fragmentShader.replace(VARYING, () => `${VARYING}\n${PARS_GLSL}`).replace(GLOW_LINE, () => `${GLOW_LINE}\n ${AWAKEN_LINE}`),
  });
  const size = new Vector2();
  material.onBeforeRender = (renderer) => { // the size can change on the entry page too
    renderer.getDrawingBufferSize(size);
    texel.value = [1 / size.x, 1 / size.y];
  };
  return material;
}

/** Changes what an OutputPass draws with. Its quad holds the material that counts. pass.material alone changes nothing on the screen. */
export function wearOutputMaterial(pass, material) {
  const worn = pass.material;
  if (worn === material) return;
  pass.material = pass._fsQuad.material = material;
  // The pass writes the tone curve into the defines of the material that it wears, and only when the curve changes. Ask for that again if they differ.
  if (Object.keys(worn.defines).sort().join() !== Object.keys(material.defines).sort().join()) pass._toneMapping = null;
}

const share = (value, other) => (Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : other);

/** Open eyes, no blur and no veil give back the plain picture. A value that is not a number counts as that too. */
export function setAwakeningUniforms(material, { openness = 1, blur = 0, warmVeil = 0 } = {}) {
  const { uAwakenOpen, uAwakenBlur, uAwakenVeil } = material.uniforms;
  uAwakenOpen.value = share(openness, 1);
  uAwakenBlur.value = share(blur, 0);
  uAwakenVeil.value = share(warmVeil, 0);
}

/* ---------- the same lids in JavaScript, for tests without a graphics card ---------- */

const mix = (a, b, t) => a + (b - a) * t;
const smoothstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** The edges of both lids at x, in half heights. */
export function lidEdges(x, aspect, open, blur = 0) {
  const eye = Math.max(aspect, LIDS.narrowest);
  const wide = Math.min(eye, LIDS.widest);
  const travel = open * (LIDS.lift[0] + open * (LIDS.lift[1] + LIDS.lift[2] * open));
  const xx = ((x * aspect) / eye) ** 2;
  const at = travel * (1 - (LIDS.lag[0] + LIDS.lag[1] * wide) * xx * (1 - travel));
  const sag = (LIDS.sag[0] + LIDS.sag[1] * wide) * (1 - xx);
  const seam = LIDS.seam + LIDS.seamBow * xx;
  return { upper: mix(seam, LIDS.clear + sag, at), lower: mix(seam, -LIDS.clear - LIDS.lower * sag, at), feather: LIDS.feather[0] + LIDS.feather[1] * blur };
}

export function lidMask(x, y, aspect, open, blur = 0) {
  const { upper, lower, feather } = lidEdges(x, aspect, open, blur);
  return smoothstep(0, feather, upper - y) * smoothstep(0, feather, y - lower);
}

export const isInactive = (open, blur) => !(open < OPEN || blur > SHARP);

/**
 * One pixel after the eyes, before the tone curve. seen: the picture there with its glow. blurred: the soft copy, with no glow. wide: the wide glow.
 * With open, clear eyes it returns the very same array.
 */
export function evaluateAwakening({ x, y, aspect, openness, blur, warmVeil = 0, seen, blurred = seen, glow = [0, 0, 0], wide = glow }) {
  if (isInactive(openness, blur)) return seen;
  let out = [...seen];
  if (blur > SHARP) out = out.map((c, k) => mix(c, blurred[k] + glow[k], smoothstep(0, LENS.shown, blur)) + glow[k] * blur * HALO);
  out = out.map((c, k) => c + (glow[k] * 0.6 + VEIL[k]) * warmVeil);
  const open = lidMask(x, y, aspect, openness, blur);
  if (open >= 1) return out;
  const lit = wide.reduce((sum, c, k) => sum + c * THROUGH[k], 0);
  const warmth = lit / (1 + lit * FULL);
  const rim = 4 * open * (1 - open);
  const round = 1 - ROUND * Math.min(Math.abs(y - LIDS.seam), 1);
  return out.map((c, k) => mix(LID_COLOR[k] * round * (1 + rim + warmVeil) + LID_LIGHT[k] * warmth * (0.12 + 0.4 * rim), c, open));
}
