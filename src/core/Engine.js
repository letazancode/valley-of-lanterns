import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { AwakeningLens, createAwakeningOutputMaterial, SHARP, setAwakeningUniforms, wearOutputMaterial } from '../shaders/awakeningShader.js';

/**
 * max: one drawn pixel for each display pixel, held for the whole visit. adaptive: follows the frame time.
 * tier is the older name of each mode. Modules that know only 'high' and 'medium' can read it.
 */
export const QUALITY = {
  max: { mode: 'max', tier: 'high', maxPixelRatio: 3, samples: 4, shadowSize: 2048, bloomScale: 1, mirrorScale: 0.75, mirrorLimit: 2048, mirrorEvery: 1, mirrorTaps: 14 },
  adaptive: { mode: 'adaptive', tier: 'medium', maxPixelRatio: 1.5, samples: 2, shadowSize: 1024, bloomScale: 0.5, mirrorScale: 0.5, mirrorLimit: 1024, mirrorEvery: 2, mirrorTaps: 6 },
};
const OLD_NAMES = { high: 'max', medium: 'adaptive' };

// Adaptive mode walks down these steps while frames are late and back up when there is room.
const STEPS = [{ scale: 1, samples: 2 }, { scale: 0.88, samples: 2 }, { scale: 0.88, samples: 0 }, { scale: 0.75, samples: 0 }];
const PACE = { window: 60, late: 20, good: 17.6, lateWindows: 2, goodWindows: 6, longestWait: 96 }; // milliseconds, and windows of 60 frames

// Scene-linear luminance. Lit timber and paper stay below it, lantern cores go above it.
const BLOOM = { strength: 0.38, radius: 0.5, threshold: 0.88 };
/** The glow is worked out for a picture this many pixels on its short side at most. It is soft, so 4K shows no less of it. The scene stays native. */
const GLOW_LIMIT = 1080;
const MAX_DT = 0.1;
const FRAME_SAMPLES = 240;

/** Lets the browser paint before a long piece of work. A frame callback runs before its own paint, so the work waits for the timer after it. The first timer is for a hidden tab, which draws no frames. */
const yieldFrame = () => new Promise((resolve) => {
  const late = setTimeout(resolve, 40);
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => { clearTimeout(late); setTimeout(resolve, 0); });
});

/**
 * Bloom that stays in its own small buffer, which the output pass adds to the picture. The stock pass blends it into the
 * scene buffer instead: at 4K that is a second full-size draw into 4 samples and a second resolve in each frame, for the same sum.
 */
class GlowPass extends UnrealBloomPass {
  constructor(scale) {
    super(new THREE.Vector2(1, 1), BLOOM.strength, BLOOM.radius, BLOOM.threshold);
    this.scale = scale;
    this.highPassUniforms.smoothWidth.value = 0.35; // a soft knee stops flicker at the edge of a flame
    // Four reads cover every scene pixel under a glow pixel, so a lantern two pixels wide cannot blink between reads.
    // When the scene is only twice as fine, the four meet in one place and give the stock result.
    this.materialHighPassFilter.fragmentShader = /* glsl */`
      uniform sampler2D tDiffuse;
      uniform float luminosityThreshold;
      uniform float smoothWidth;
      varying vec2 vUv;
      vec3 bright(vec2 at) {
        vec3 c = clamp(texture2D(tDiffuse, at).rgb, 0.0, 65504.0);
        return c * smoothstep(luminosityThreshold, luminosityThreshold + smoothWidth, luminance(c));
      }
      void main() {
        vec2 off = max(vec2(dFdx(vUv.x), dFdy(vUv.y)) * 0.5 - 1.0 / vec2(textureSize(tDiffuse, 0)), 0.0);
        vec3 sum = bright(vUv + off) + bright(vUv - off) + bright(vUv + vec2(off.x, -off.y)) + bright(vUv + vec2(-off.x, off.y));
        gl_FragColor = vec4(sum * 0.25, 1.0);
      }`;
  }

  get texture() { return this.renderTargetsHorizontal[0].texture; }

  /** One wide, smooth level of the glow, a sixteenth of the size. It is drawn in every frame anyway. */
  get wideTexture() { return this.renderTargetsVertical[3].texture; }

  /** Takes the size of the scene buffer. */
  setSize(width, height) {
    const share = Math.min(this.scale, GLOW_LIMIT / Math.min(width, height));
    super.setSize(width * share, height * share);
    // The blur is a fixed count of pixels. Lean on its wider levels on a dense display, so the glow keeps its size.
    this.radius = THREE.MathUtils.clamp(BLOOM.radius + 0.14 * Math.log2((height * share) / 1080), 0.3, 0.72);
  }

  render(renderer, writeBuffer, readBuffer) {
    const { autoClear } = renderer;
    renderer.autoClear = false; // each draw covers its whole buffer
    const draw = (material, target) => {
      this._fsQuad.material = material;
      renderer.setRenderTarget(target);
      this._fsQuad.render(renderer);
    };
    this.highPassUniforms.tDiffuse.value = readBuffer.texture;
    this.highPassUniforms.luminosityThreshold.value = this.threshold;
    draw(this.materialHighPassFilter, this.renderTargetBright);
    let source = this.renderTargetBright;
    this.separableBlurMaterials.forEach((material, i) => {
      const { colorTexture, direction } = material.uniforms;
      const [across, down] = [this.renderTargetsHorizontal[i], this.renderTargetsVertical[i]];
      colorTexture.value = source.texture;
      direction.value = UnrealBloomPass.BlurDirectionX;
      draw(material, across);
      colorTexture.value = across.texture;
      direction.value = UnrealBloomPass.BlurDirectionY;
      draw(material, down);
      source = down;
    });
    this.compositeMaterial.uniforms.bloomStrength.value = this.strength;
    this.compositeMaterial.uniforms.bloomRadius.value = this.radius;
    draw(this.compositeMaterial, this.renderTargetsHorizontal[0]);
    renderer.autoClear = autoClear;
  }
}

/**
 * Adds the glow, then the tone curve, then under one 8-bit step of noise, so dark sky and glow fade with no visible bands.
 * The picture is opaque. Leaf edges carry a coverage alpha, and the canvas would mix them with the page behind it:
 * that drew a pale line round every leaf in saved pictures.
 */
function ditheredOutput(glow) {
  const pass = new OutputPass();
  Object.assign(pass.uniforms, { tGlow: { value: glow.texture }, uGlow: { value: 1 } });
  const read = 'gl_FragColor = texture2D( tDiffuse, vUv );';
  if (!pass.material.fragmentShader.includes(read)) throw new Error('three changed its output shader');
  const source = pass.material.fragmentShader
    .replace('uniform sampler2D tDiffuse;', 'uniform sampler2D tDiffuse; uniform sampler2D tGlow; uniform float uGlow;')
    .replace(read, `${read}\n gl_FragColor.rgb += texture2D( tGlow, vUv ).rgb * uGlow;`);
  const end = source.lastIndexOf('}');
  pass.material.fragmentShader = `${source.slice(0, end)}
    vec2 cell = gl_FragCoord.xy;
    float a = fract(52.9829189 * fract(dot(cell, vec2(0.06711056, 0.00583715))));
    float b = fract(52.9829189 * fract(dot(cell + 47.0, vec2(0.00583715, 0.06711056))));
    gl_FragColor.rgb += (a + b - 1.0) / 255.0;
    gl_FragColor.a = 1.0;
  }`;
  pass.needsSwap = false; // it is last, so the second full-size multisampled buffer is never filled or allocated
  return pass;
}

export class Engine {
  constructor({ canvas, quality = 'auto' }) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: false, // the composer target carries the multisampling
      stencil: false,
      powerPreference: 'high-performance',
    });
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = true;
    // three r188 removed PCFSoftShadowMap: it logs a warning and becomes this filtered type.
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.info.autoReset = false; // count every composer pass in a frame
    const gl = this.renderer.getContext();
    const names = gl.getExtension('WEBGL_debug_renderer_info');
    this.rendererString = String(gl.getParameter(names ? names.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
    // The limit for this buffer format can be lower than the general limit.
    const forFormat = gl.getInternalformatParameter(gl.RENDERBUFFER, gl.RGBA16F, gl.SAMPLES);
    this._sampleLimit = Math.min(this.renderer.capabilities.maxSamples, forFormat?.[0] ?? Infinity);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(62, 1, 0.05, 2400);
    this.camera.rotation.order = 'YXZ';
    this.camera.layers.enable(1); // objects the river mirror leaves out
    this.scene.add(this.camera);

    this.time = 0;
    this.timeScale = 1;
    this.qualityMode = this._modeOf(quality) ?? this._modeOf('auto');
    this.sky = null;
    this.player = null;

    this._updates = [];
    this._prepasses = [];
    this._qualityListeners = [];
    this._reflection = null;
    this._deviceBox = null;
    this._resetPace();
    this._frameMs = new Float32Array(FRAME_SAMPLES);
    this._cpuMs = new Float32Array(FRAME_SAMPLES);
    this._frameCount = 0;
    this._lastFrame = null;
    this._info = { drawCalls: 0, triangles: 0 };
    this._diagnostic = null;
    this._awakening = undefined; // the look of the waking eyes: { openness, blur, warmVeil }. undefined: open and clear
    this._plainOutputMaterial = null; // what the output pass wears for all of the visit but the waking
    this._awakenOutputMaterial = null; // the same with the eyes in it. It exists only while they wake
    this._awakenLens = null; // and the small pass that blurs for it
    this._swapped = new Map();
    this._diagnosticMaterials = new Map();
    this._noSurface = new THREE.MeshBasicMaterial({ name: 'NoSurface', visible: false }); // three skips a mesh that wears this

    this._buildComposer();
    this._resize();
    this._resizeObserver = new ResizeObserver(([entry]) => {
      const box = entry.devicePixelContentBoxSize?.[0];
      this._deviceBox = box ? [box.inlineSize, box.blockSize] : null;
      this._resize();
    });
    // The exact count of display pixels. Some browsers do not have it.
    try { this._resizeObserver.observe(canvas, { box: 'device-pixel-content-box' }); } catch { this._resizeObserver.observe(canvas); }
    // A hidden tab stops frames. Do not count that gap as a slow frame.
    document.addEventListener('visibilitychange', () => { this._lastFrame = null; });
    canvas.addEventListener('webglcontextlost', (event) => {
      event.preventDefault();
      this.stop();
    });
    // A reload rebuilds every GPU resource, including render targets, from a clean state.
    canvas.addEventListener('webglcontextrestored', () => location.reload());

    this._tick = this._tick.bind(this);
  }

  /* ---------- hooks for scene modules ---------- */

  /** fn(dt, time) runs each frame in the order added. Returns a remover. */
  onUpdate(fn) {
    this._updates.push(fn);
    return () => { this._updates = this._updates.filter((other) => other !== fn); };
  }

  /** fn(renderer) runs before each drawn frame, after the simulation. Use it to fill render targets. */
  onPrepass(fn) { this._prepasses.push(fn); }

  /**
   * Builds every shader and loads every shape and texture before the visitor can move. Call it once, before start().
   * It resolves when the graphics card has finished, so none of that work is left for the first steps.
   * onProgress(share, words) is optional. The share goes from 0 to 1 and never back, and the words name the work that comes next.
   */
  async warmUp(onProgress) {
    const { renderer } = this;
    this._advance(0);
    this.camera.updateMatrixWorld();
    onProgress?.(0.02, 'Compiling valley shaders…');
    await yieldFrame();
    if (renderer.extensions.has('KHR_parallel_shader_compile')) {
      await this._compileShaders(onProgress);
      onProgress?.(0.8, 'Preparing the first view…');
    } else {
      onProgress?.(0.35, 'Preparing the first view…');
    }
    await yieldFrame();
    this._withPlainOutput(() => this._renderEverything());
    onProgress?.(0.9, 'Settling the lanterns…');
    await yieldFrame();
    this._render();
    onProgress?.(0.96, 'Warming the evening air…');
    await yieldFrame();
    await this._drained();
    onProgress?.(1, 'Ready');
  }

  /** Builds the shaders of the scene side by side. The progress is the real count of finished ones, and stays at 0.78 at most until three says that all are ready. */
  async _compileShaders(onProgress) {
    const { renderer } = this;
    const gl = renderer.getContext();
    const { COMPLETION_STATUS_KHR } = gl.getExtension('KHR_parallel_shader_compile');
    let ready;
    // three builds a shader for the buffer that is set. With none set it builds the canvas version, which this scene never draws.
    renderer.setRenderTarget(this.composer.readBuffer);
    try { ready = renderer.compileAsync(this.scene, this.camera); } finally { renderer.setRenderTarget(null); }
    let shown = 0.02;
    const poll = setInterval(() => {
      const programs = (renderer.info.programs ?? []).filter((entry) => entry?.program);
      const done = programs.filter(({ program }) => gl.getProgramParameter(program, COMPLETION_STATUS_KHR) === true).length;
      const share = programs.length ? Math.min(0.78, 0.02 + 0.76 * (done / programs.length)) : 0;
      if (share <= shown) return;
      shown = share;
      onProgress?.(share, 'Compiling valley shaders…');
    }, 80);
    try { await ready; } finally { clearInterval(poll); }
  }

  /**
   * One frame, never shown, with every mesh in it: those behind the visitor, out of reach or waiting for their turn too.
   * The card finishes a shader and takes a shape only when it first draws them. The prepasses, shadows and glow run as well.
   */
  _renderEverything() {
    const undo = [];
    const set = (object, key, value) => {
      if (object[key] === value) return;
      undo.push([object, key, object[key]]);
      object[key] = value;
    };
    const open = (object, shown) => {
      const seen = shown && object.visible;
      // The count of lights is part of every shader, so a light that is off stays off when its group opens.
      set(object, 'visible', object.isLight ? seen : true);
      if (object.isMesh || object.isPoints || object.isLine || object.isSprite) set(object, 'frustumCulled', false);
      for (const child of object.children) open(child, seen);
    };
    open(this.scene, true);
    try {
      this._render();
    } finally {
      for (const [object, key, value] of undo) object[key] = value;
    }
    // Shadow maps that are drawn once now hold the hidden meshes too. Draw them again with the real scene.
    this.scene.traverse((object) => { if (object.isLight && object.shadow) object.shadow.needsUpdate = true; });
  }

  /** Resolves when the card has done all the work it was given. */
  async _drained() {
    const gl = this.renderer.getContext();
    const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (!fence) return; // the context is lost
    gl.flush();
    while (gl.clientWaitSync(fence, 0, 0) === gl.TIMEOUT_EXPIRED) await new Promise((done) => { setTimeout(done, 4); });
    gl.deleteSync(fence);
  }

  /** fn(settings, mode, tier) runs now and after each mode change. mode is 'max' or 'adaptive', tier is 'high' or 'medium'. */
  onQuality(fn) {
    this._qualityListeners.push(fn);
    fn(this.settings, this.qualityMode, this.qualityTier);
  }

  /** The river gives its mirror target here, so the buffer audit reads the live size. */
  registerReflectionTarget(target) { this._reflection = target; }

  /** The sky object follows the camera, so it never clips or shows parallax. */
  setSky(object) {
    if (this.sky) this.scene.remove(this.sky);
    this.sky = object;
    if (object) {
      object.userData.skipDiagnostics = true;
      object.frustumCulled = false;
      this.scene.add(object);
    }
  }

  setAtmosphere({ background, fogColor, fogDensity, exposure } = {}) {
    if (background !== undefined) this.scene.background = new THREE.Color(background);
    if (fogColor !== undefined || fogDensity !== undefined) {
      const fog = this.scene.fog ?? new THREE.FogExp2(0x000000, 0);
      if (fogColor !== undefined) fog.color.set(fogColor);
      if (fogDensity !== undefined) fog.density = fogDensity;
      this.scene.fog = fog;
    }
    if (exposure !== undefined) this.renderer.toneMappingExposure = exposure;
  }

  attachPlayer(controller) { this.player = controller; }

  /**
   * { openness, blur, warmVeil } of AwakeningIntro.js, each 0 to 1. The first call makes the output material with the eyes: do it before warmUp().
   * undefined ends the waking: the pass wears its plain material again, and the other one and the lens are let go.
   */
  setAwakeningEffect(effect) {
    this._awakening = effect;
    if (effect) {
      if (!this._awakenOutputMaterial) {
        this._awakenLens = new AwakeningLens(this._plainOutputMaterial.vertexShader);
        this.composer.insertPass(this._awakenLens, this.composer.passes.indexOf(this.output)); // the composer keeps its size from now on
        this._awakenOutputMaterial = createAwakeningOutputMaterial(this._plainOutputMaterial, { soft: this._awakenBlurV.texture, wideGlow: this.bloom.wideTexture });
      }
      setAwakeningUniforms(this._awakenOutputMaterial, effect);
      this._awakenLens.blur = this._awakenOutputMaterial.uniforms.uAwakenBlur.value;
      this._awakenLens.enabled = this._awakenLens.blur > SHARP;
      wearOutputMaterial(this.output, this._awakenOutputMaterial);
    } else if (this._awakenOutputMaterial) {
      wearOutputMaterial(this.output, this._plainOutputMaterial);
      this.composer.removePass(this._awakenLens);
      this._awakenLens.dispose();
      this._awakenOutputMaterial.dispose();
      this._awakenLens = this._awakenOutputMaterial = null;
    }
  }

  /** The two small buffers of the lens. null when nobody wakes. */
  get _awakenBlurH() { return this._awakenLens?.across ?? null; }

  get _awakenBlurV() { return this._awakenLens?.down ?? null; }

  /** Whether the last pass draws with the untouched output shader. */
  get plainOutput() { return this.output._fsQuad.material === this._plainOutputMaterial; }

  /** Runs draw with the plain output. The waking eyes come back after it, if there are any. Their lens runs too, so its shaders are built even if the eyes are still sharp. */
  _withPlainOutput(draw) {
    const lens = this._awakenLens;
    const soft = lens?.enabled;
    wearOutputMaterial(this.output, this._plainOutputMaterial);
    if (lens) lens.enabled = true;
    try { draw(); } finally {
      if (lens) {
        lens.enabled = soft;
        wearOutputMaterial(this.output, this._awakenOutputMaterial);
      }
    }
  }

  /* ---------- quality and size ---------- */

  get settings() { return QUALITY[this.qualityMode]; }

  /** The older name of the mode: 'high' or 'medium'. */
  get qualityTier() { return this.settings.tier; }

  /** 'max', 'adaptive', 'high', 'medium' or 'auto'. Returns undefined for any other name. */
  _modeOf(name) {
    if (name === 'auto') {
      const software = /swiftshader|llvmpipe|software|basic render/i.test(this.rendererString);
      const handheld = window.matchMedia('(pointer: coarse)').matches && !window.matchMedia('(any-pointer: fine)').matches;
      return software || handheld || this._sampleLimit < 4 || this.renderer.capabilities.maxTextureSize < 8192 ? 'adaptive' : 'max';
    }
    return Object.hasOwn(QUALITY, name) ? name : Object.hasOwn(OLD_NAMES, name) ? OLD_NAMES[name] : undefined;
  }

  setQuality(name) {
    const mode = this._modeOf(name);
    if (!mode) throw new Error(`Unknown quality mode: ${name}`);
    if (mode === this.qualityMode) return;
    this.qualityMode = mode;
    this._resetPace();
    this._buildComposer();
    this._resize(true);
    if (this._awakening) {
      this._withPlainOutput(() => this._render());
      this._render();
    }
    for (const fn of this._qualityListeners) fn(this.settings, mode, this.qualityTier);
  }

  /** Max mode has one fixed step. Adaptive mode moves along STEPS. */
  get _step() { return this.qualityMode === 'max' ? { scale: 1, samples: this.settings.samples } : STEPS[this._pace.step]; }

  _samples() { return Math.min(this._step.samples, this._sampleLimit); }

  _buildComposer() {
    if (this.composer) {
      for (const pass of this.composer.passes) pass.dispose(); // the lens of the waking eyes is one of them
      this.composer.dispose();
    }
    const target = new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.HalfFloatType,
      samples: this._samples(),
      resolveDepthBuffer: false, // no pass reads the depth
    });
    this.composer = new EffectComposer(this.renderer, target);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new GlowPass(this.settings.bloomScale);
    this._plainOutputMaterial?.dispose();
    this._awakenOutputMaterial?.dispose();
    this._awakenLens = this._awakenOutputMaterial = null;
    this.output = ditheredOutput(this.bloom);
    this._plainOutputMaterial = this.output.material;
    this._showGlow(this._diagnostic === null);
    this.composer.addPass(this.bloom);
    this.composer.addPass(this.output);
    if (this._awakening) this.setAwakeningEffect(this._awakening);
  }

  _showGlow(on) {
    this.bloom.enabled = on;
    this.output.uniforms.uGlow.value = on ? 1 : 0;
  }

  /** Whole drawing pixels for the element: native, times the ratio limit and the scale of the current step. */
  _pixels(scale) {
    const width = Math.max(1, this.canvas.clientWidth);
    const height = Math.max(1, this.canvas.clientHeight);
    const device = window.devicePixelRatio || 1;
    const ratio = Math.min(device, this.settings.maxPixelRatio) * scale;
    // CSS sizes are rounded, so on a 150 percent display they can miss by a pixel. The display's own count is exact.
    const box = this._deviceBox;
    if (box && ratio === device && Math.abs(box[0] - width * ratio) <= 2 && Math.abs(box[1] - height * ratio) <= 2) return { width: box[0], height: box[1] };
    return { width: Math.max(1, Math.round(width * ratio)), height: Math.max(1, Math.round(height * ratio)) };
  }

  _resize(force = false) {
    const { width, height } = this._pixels(this._step.scale);
    const aspect = Math.max(1, this.canvas.clientWidth) / Math.max(1, this.canvas.clientHeight);
    const key = `${width}x${height}@${aspect}`;
    if (key === this._sizeKey && !force) return;
    this._sizeKey = key;
    this.renderer.setDrawingBufferSize(width, height, 1);
    this.composer.setSize(width, height);
    this.camera.aspect = aspect;
    // Keep about 60 degrees across on a portrait phone without a fisheye look.
    this.camera.fov = this.camera.aspect >= 1 ? 62 : THREE.MathUtils.clamp(
      THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(30)) / this.camera.aspect)), 62, 78);
    this.camera.updateProjectionMatrix();
  }

  /* ---------- adaptive pace ---------- */

  _resetPace() { this._pace = { step: 0, frames: [], late: 0, good: 0, wait: PACE.goodWindows, raised: false }; }

  /** A window counts by its 75th percentile, so one hitch changes nothing. A raise that fails doubles the wait for the next one. */
  _watchPace(ms) {
    const pace = this._pace;
    pace.frames.push(ms);
    if (pace.frames.length < PACE.window) return;
    const typical = pace.frames.sort((a, b) => a - b)[Math.floor(PACE.window * 0.75)];
    pace.frames = [];
    pace.late = typical > PACE.late ? pace.late + 1 : 0;
    pace.good = typical < PACE.good ? pace.good + 1 : 0;
    if (pace.late >= PACE.lateWindows && pace.step < STEPS.length - 1) {
      if (pace.raised) pace.wait = Math.min(PACE.longestWait, pace.wait * 2);
      this._moveStep(1);
    } else if (pace.good >= pace.wait && pace.step > 0) {
      this._moveStep(-1);
    } else if (pace.raised && pace.good >= PACE.goodWindows) {
      pace.raised = false; // the raise held
    }
  }

  _moveStep(by) {
    const pace = this._pace;
    pace.step += by;
    pace.raised = by < 0;
    pace.late = pace.good = 0;
    const samples = this._samples();
    for (const target of [this.composer.renderTarget1, this.composer.renderTarget2]) {
      if (target.samples === samples) continue;
      target.samples = samples;
      target.dispose(); // the next frame allocates it again
    }
    this._resize();
  }

  /* ---------- loop ---------- */

  start() { this.renderer.setAnimationLoop(this._tick); }

  stop() {
    this.renderer.setAnimationLoop(null);
    this._lastFrame = null;
  }

  _tick(now) {
    // The pixel ratio can change with no element resize, such as on a second monitor.
    this._resize();
    const elapsed = this._lastFrame === null ? null : now - this._lastFrame;
    this._lastFrame = now;
    const start = performance.now();
    const dt = Math.min((elapsed ?? 0) / 1000, MAX_DT) * this.timeScale;
    this._advance(dt);
    this._render();
    if (elapsed !== null) {
      const slot = this._frameCount++ % FRAME_SAMPLES;
      this._frameMs[slot] = elapsed;
      this._cpuMs[slot] = performance.now() - start;
      if (this.qualityMode === 'adaptive') this._watchPace(elapsed);
    }
  }

  _advance(dt) {
    this.time += dt;
    this.player?.update(dt);
    for (const fn of this._updates) fn(dt, this.time);
  }

  _render() {
    if (this.sky) this.sky.position.copy(this.camera.position);
    this.renderer.info.reset();
    this.camera.updateMatrixWorld();
    for (const fn of this._prepasses) fn(this.renderer);
    this.composer.render();
    this._info.drawCalls = this.renderer.info.render.calls;
    this._info.triangles = this.renderer.info.render.triangles;
  }

  /* ---------- diagnostics ---------- */

  /** mode: null, 'white' or 'normals'. A mesh can supply userData.diagnosticMaterials = { white, normals }. */
  setDiagnostic(mode) {
    for (const [mesh, material] of this._swapped) mesh.material = material;
    this._swapped.clear();
    this._diagnostic = mode;
    if (mode) {
      this.scene.traverse((object) => {
        if (!object.isMesh) return;
        for (let node = object; node; node = node.parent) if (node.userData.skipDiagnostics) return;
        this._swapped.set(object, object.material);
        const custom = object.userData.diagnosticMaterials?.[mode];
        const swap = (material) => {
          const plain = custom ?? this._diagnosticMaterial(mode, material);
          // Added light has no surface to show. Its shaders discard every pixel in these views, the shader compiler then drops
          // their colour output, and WebGL refuses to draw a shader that has none.
          return plain.blending === THREE.AdditiveBlending ? this._noSurface : plain;
        };
        object.material = Array.isArray(object.material) ? object.material.map(swap) : swap(object.material);
      });
    }
    // Normals are data: show them with no bloom, tone curve or sRGB lift.
    const raw = mode === 'normals';
    this._showGlow(mode === null);
    this.renderer.toneMapping = raw ? THREE.NoToneMapping : THREE.ACESFilmicToneMapping;
    this.renderer.outputColorSpace = raw ? THREE.LinearSRGBColorSpace : THREE.SRGBColorSpace;
  }

  _diagnosticMaterial(mode, source) {
    const key = `${mode}:${source.uuid}`;
    let material = this._diagnosticMaterials.get(key);
    if (!material) {
      const shared = { side: source.side };
      if (mode === 'white') {
        material = new THREE.MeshStandardMaterial({ ...shared, color: 0xc8c8c8, roughness: 1, metalness: 0 });
        if (source.alphaTest > 0) { // keep cut-out shapes readable
          material.alphaTest = source.alphaTest;
          material.alphaMap = source.alphaMap ?? null;
        }
      } else {
        material = new THREE.MeshNormalMaterial(shared);
        if (source.normalMap) {
          material.normalMap = source.normalMap;
          material.normalScale.copy(source.normalScale);
        }
      }
      this._diagnosticMaterials.set(key, material);
    }
    return material;
  }

  /* ---------- telemetry: read by tests, never drawn ---------- */

  getStats() {
    const count = Math.min(this._frameCount, FRAME_SAMPLES);
    const frames = this._frameMs.slice(0, count).sort();
    const cpu = this._cpuMs.slice(0, count).sort();
    const at = (list, q) => (count ? list[Math.min(count - 1, Math.floor(q * count))] : 0);
    const mean = count ? frames.reduce((sum, ms) => sum + ms, 0) / count : 0;
    const direction = this.camera.getWorldDirection(new THREE.Vector3());
    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    return {
      fps: mean ? 1000 / mean : 0,
      frameMsP50: at(frames, 0.5),
      frameMsP95: at(frames, 0.95),
      frameMsWorst: at(frames, 1),
      cpuMsP50: at(cpu, 0.5),
      cpuMsP95: at(cpu, 0.95),
      sampledFrames: count,
      drawCalls: this._info.drawCalls,
      triangles: this._info.triangles,
      geometries: this.renderer.info.memory.geometries,
      textures: this.renderer.info.memory.textures,
      jsHeapMB: performance.memory ? performance.memory.usedJSHeapSize / 1048576 : null,
      cameraPos: this.camera.position.toArray(),
      cameraDir: direction.toArray(),
      playerPos: this.player ? this.player.position.toArray() : null,
      playerYawPitch: this.player ? [this.player.yaw, this.player.pitch] : null,
      activeQualityTier: this.qualityTier,
      qualityMode: this.qualityMode,
      drawingBuffer: [size.x, size.y],
      time: this.time,
      timeScale: this.timeScale,
    };
  }

  /** The real size of every full-screen buffer, read from the live objects. */
  getBufferAudit() {
    const gl = this.renderer.getContext();
    const { capabilities } = this.renderer;
    const { width: cssWidth, height: cssHeight } = this.canvas.getBoundingClientRect();
    const target = this.composer.readBuffer; // the scene and the bloom are drawn here
    const composerSamples = Math.min(target.samples, this._sampleLimit);
    const native = this._pixels(1);
    const mirror = this._reflection;
    const { mirrorScale, mirrorLimit, samples } = this.settings;
    const near = (a, b) => Math.abs(a - b) <= 1;
    const mirrorShare = Math.min(mirrorScale, mirrorLimit / Math.max(native.width, native.height));
    const full = near(gl.drawingBufferWidth, native.width) && near(gl.drawingBufferHeight, native.height)
      && target.width === gl.drawingBufferWidth && target.height === gl.drawingBufferHeight
      && composerSamples === Math.min(samples, this._sampleLimit)
      && (!mirror || (near(mirror.width, native.width * mirrorShare) && near(mirror.height, native.height * mirrorShare)));
    return {
      cssWidth,
      cssHeight,
      devicePixelRatio: window.devicePixelRatio || 1,
      drawingBufferWidth: gl.drawingBufferWidth,
      drawingBufferHeight: gl.drawingBufferHeight,
      composerWidth: target.width,
      composerHeight: target.height,
      composerSamples,
      maxSamples: capabilities.maxSamples,
      reflectionWidth: mirror ? mirror.width : null,
      reflectionHeight: mirror ? mirror.height : null,
      qualityMode: this.qualityMode,
      /** Drawn pixels across for each display pixel. 1 is native. */
      effectiveRenderScale: gl.drawingBufferWidth / Math.max(1, Math.round(cssWidth * (window.devicePixelRatio || 1))),
      /** Max mode only: a live buffer is smaller than the mode promises. Adaptive mode shows its changes in effectiveRenderScale. */
      silentDowngradeDetected: this.qualityMode === 'max' && !full,
      rendererString: this.rendererString,
      maxTextureSize: capabilities.maxTextureSize,
      anisotropicMax: capabilities.getMaxAnisotropy(),
    };
  }

  /** Angles are radians. Yaw 0 looks along -Z and a positive yaw turns left. */
  exposeDebug(extra = {}) {
    window.__ELSEWHERE_DEBUG__ = {
      getStats: () => this.getStats(),
      getBufferAudit: () => this.getBufferAudit(),
      resetFrameStats: () => { this._frameCount = 0; },
      /** Free camera for captures. Ends on releaseCamera, teleportPlayer or player movement. */
      setCameraPose: (x, y, z, yaw = 0, pitch = 0) => {
        this.player.setCameraOverride({ x, y, z, yaw, pitch });
      },
      releaseCamera: () => this.player.setCameraOverride(null),
      /** y may be null to stand on the ground. */
      teleportPlayer: (x, y, z, yaw = 0, pitch = 0) => this.player.teleport(x, y, z, yaw, pitch),
      setTimeScale: (scale) => { this.timeScale = Math.max(0, scale); },
      /** false stops the live loop, so only step() draws. */
      setLoop: (running) => (running ? this.start() : this.stop()),
      setTime: (seconds) => { this.time = seconds; },
      /** Exact simulation steps. Use setTimeScale(0) first. Draws once, after the last step, unless draw is false. */
      step: (dt = 1 / 60, count = 1, draw = true) => {
        for (let i = 0; i < count; i++) this._advance(dt);
        if (draw) this._render();
      },
      setQuality: (mode) => this.setQuality(mode),
      toggleWhiteModel: (enabled) => this.setDiagnostic(enabled ? 'white' : null),
      toggleNormals: (enabled) => this.setDiagnostic(enabled ? 'normals' : null),
      ...extra,
    };
  }
}
