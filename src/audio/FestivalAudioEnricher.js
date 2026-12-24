/**
 * Four quiet layers beside SpatialAudio: cedar wind on the ridges, the shrine furin, the chozuya spout and the warm air
 * under the rising lanterns. Original work, made in code, no recordings.
 *
 * It owns no AudioContext. Call prepare() while the scene loads. After SpatialAudio.unlock():
 *   enricher.attach(audio.context, audio.bus);  // bus feeds the limiter and then the master. audio.master also works.
 * attach() only connects prepared sounds, over a few frames, so the picture never waits for it.
 * SpatialAudio places the listener. Its mute and pause suspend the shared context, so these layers stop too.
 * When the device or the browser fails, these layers stay silent and no call here throws or rejects. attach() can try again.
 */
import { loopNoise, paperRustle } from './soundSynthesis.js';
import { random } from '../materials/textureSynthesis.js';
import { EntryLog, RATE, audioContextClass, inTurns, nextFrame, nextTask, quietly, soundBuffer } from './SpatialAudio.js';

const TICK = 0.1; // seconds between control changes. Smoothing hides the steps.
const GUST_RINGS = 0.62;
const COOLDOWN = [10, 22];
const CHIME_VARIATIONS = 4;
const DROP_VARIATIONS = 6;
const CHOZUYA_NEAR = 7;
const SPLITS = ['attachSyncMs']; // attach() up to its first await

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
/** 1 up to `near`, 0 from `far`, with a soft curve between. */
const fade = (d, near, far) => {
  const t = clamp((far - d) / (far - near), 0, 1);
  return t * t * (3 - 2 * t);
};
const finite = (p) => Boolean(p) && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z);

/* ---------- samples: plain arrays, so Node can measure them ---------- */

/** One tap on a small bell. Each variation has its own tuning drift, strike point and brightness. */
export function furinTap(rate, variation) {
  const next = random(6007 + variation * 173);
  const out = new Float32Array(Math.floor(rate * 3.4));
  const base = 1865 * (1 + (variation - 1.5) * 0.0035);
  // [ratio, decay in s, gain]. A cast bell is not harmonic.
  for (const [ratio, decay, gain] of [[1, 0.95, 0.6], [2.71, 0.5, 0.3], [4.63, 0.2, 0.12], [6.9, 0.07, 0.05]]) {
    const level = gain * (0.65 + next() * 0.7);
    const tuned = base * ratio * (1 + (next() - 0.5) * 0.004);
    for (const [beat, share] of [[0, 1], [0.7 + next() * 1.6, 0.55]]) { // close pairs shimmer
      const w = (Math.PI * 2 * (tuned + beat)) / rate;
      const r = Math.exp(-1 / (decay * rate));
      const a = 2 * Math.cos(w) * r;
      const b = r * r;
      let y1 = 0;
      let y2 = -Math.sin(w) / r; // a decaying sine that starts at zero
      const end = Math.min(out.length, Math.floor(decay * rate * 8)); // silent after that
      for (let i = 0; i < end; i++) {
        out[i] += y1 * level * share;
        const y = a * y1 - b * y2;
        y2 = y1;
        y1 = y;
      }
    }
  }
  return shape(out, 0.5, rate, 0.0015);
}

/** One drop into the basin: a small bubble whose pitch rises as it closes. */
export function waterDrop(rate, variation) {
  const next = random(8111 + variation * 97);
  const out = new Float32Array(Math.floor(rate * 0.16));
  const start = 620 + next() * 900;
  const rise = 0.5 + next() * 0.9;
  const decay = 0.014 + next() * 0.018;
  let angle = 0;
  for (let i = 0; i < out.length; i++) {
    const t = i / rate;
    angle += (Math.PI * 2 * start * (1 + rise * Math.min(1, t / 0.05))) / rate;
    out[i] = Math.sin(angle) * Math.exp(-t / decay) + (next() * 2 - 1) * 0.12 * Math.exp(-t / 0.003);
  }
  return shape(out, 0.5, rate, 0.001);
}

function shape(out, peak, rate, attack) {
  const rise = Math.max(1, Math.floor(rate * attack));
  const fall = Math.floor(rate * 0.02);
  let max = 0;
  for (let i = 0; i < out.length; i++) {
    out[i] *= Math.min(1, i / rise, (out.length - 1 - i) / fall);
    max = Math.max(max, Math.abs(out[i]));
  }
  for (let i = 0; i < out.length; i++) out[i] *= peak / (max || 1);
  return out;
}

/* ---------- layers ---------- */

export function createFestivalAudioEnricher({ windField }) {
  const anchors = { templeChime: null, chozuya: null, launchZone: null };
  let context = null;
  let target = null;
  let graph = null; // graph.live: every layer is connected
  let prepared = null;
  let baked = false;
  let unmade = null; // the error that stopped prepare()
  let fault = null; // the error that keeps these layers silent
  let entry = new EntryLog(SPLITS);
  const sounds = { taps: [], drops: [] };
  let paused = false;
  let clock = 0;
  let cooldown = 0;
  let lastGust = 1; // a front that already blows at the start does not ring the bell
  let lastTap = -1;
  let nextDrop = 0;
  let rings = 0;
  let drops = 0;
  let levels = { forest: 0, chozuya: 0, launchZone: 0 };

  const now = () => context.currentTime;
  const to = (param, value, tau = 0.25) => param.setTargetAtTime(value, now(), tau);

  function gain(value, output) {
    const node = context.createGain();
    node.gain.value = value;
    node.connect(output);
    return node;
  }

  function filter(type, frequency, q, output) {
    const node = context.createBiquadFilter();
    node.type = type;
    node.frequency.value = frequency;
    node.Q.value = q;
    node.connect(output);
    return node;
  }

  function panner({ ref, rolloff }, output) {
    const node = context.createPanner();
    node.panningModel = 'HRTF';
    node.distanceModel = 'inverse';
    node.refDistance = ref;
    node.rolloffFactor = rolloff;
    node.connect(output);
    return node;
  }

  function place(node, x, y, z, glide = 0) {
    if (!node.positionX) { node.setPosition(x, y, z); return; } // older Firefox
    for (const [param, value] of [[node.positionX, x], [node.positionY, y], [node.positionZ, z]]) {
      if (glide) to(param, value, glide);
      else param.setValueAtTime(value, now());
    }
  }

  function loop(sound, rate, output) {
    const source = context.createBufferSource();
    source.buffer = sound;
    source.loop = true;
    source.playbackRate.value = rate;
    source.connect(output);
    source.start(0, Math.random() * sound.duration);
    graph.sources.add(source);
  }

  function sway(frequency, depth, param) {
    const source = context.createOscillator();
    source.frequency.value = frequency;
    source.connect(gain(depth, param));
    source.start();
    graph.sources.add(source);
  }

  function shot(sound, { at, rate, level }, output) {
    const source = context.createBufferSource();
    const volume = gain(level, output);
    source.buffer = sound;
    source.playbackRate.value = rate;
    source.connect(volume);
    const { sources } = graph;
    sources.add(source);
    source.onended = () => { volume.disconnect(); sources.delete(source); };
    source.start(at);
  }

  /** Makes every sound, one for each turn. A second call gives the same promise. */
  function prepare() { return prepared ??= make(); }

  async function make() {
    if (!audioContextClass()) return;
    const add = (name, sample) => () => { sounds[name] = soundBuffer(sample()); };
    const steps = [
      add('white', () => loopNoise(RATE, 4.7, 'white', 41)),
      add('pink', () => loopNoise(RATE, 6.1, 'pink', 42)),
      add('brown', () => loopNoise(RATE, 7.9, 'brown', 43)),
      add('paper', () => paperRustle(RATE, 5.3, 44)),
      ...Array.from({ length: CHIME_VARIATIONS }, (_, i) => () => { sounds.taps[i] = soundBuffer(furinTap(RATE, i)); }),
      ...Array.from({ length: DROP_VARIATIONS }, (_, i) => () => { sounds.drops[i] = soundBuffer(waterDrop(RATE, i)); }),
    ];
    try {
      await inTurns(steps, nextTask);
      baked = true;
    } catch (error) {
      unmade = error;
      fail(error);
    }
  }

  /** Lets every node go. No layer is live after this, so each call does nothing until the next attach(). */
  function fail(error) {
    release();
    fault = error;
    console.warn('The festival layers are silent.', error);
  }

  function guarded(act) { try { act(); } catch (error) { fail(error); } }

  async function build(log) {
    const out = context.createGain();
    out.gain.value = 0;
    out.connect(target);
    const meter = context.createAnalyser();
    meter.fftSize = 2048;
    out.connect(meter);
    const mine = graph = { out, meter, sources: new Set(), ridges: [], live: false };
    const wanted = () => graph === mine; // release() ends a build that is not complete
    await prepare();
    if (unmade) throw unmade;
    await nextFrame();
    await inTurns([
      ...[-1, 1].map((side) => log.step(`ridge_${side}`, () => graph.ridges.push(ridge(side)))),
      log.step('chime', buildChime), log.step('basin', buildBasin), log.step('launch', buildLaunch),
      log.step('live', () => { graph.live = true; placeAnchors(); applyPause(); fault = null; log.completedAt = performance.now(); }),
    ], nextFrame, wanted, log.slice);
  }

  /**
   * Each ridge has a fixed direction in the valley, so a turn of the head moves it. Three narrow bands are the
   * hum of cedar needles. They stay under the river rush (950 Hz) and the grit of a footstep.
   */
  function ridge(side) {
    const level = gain(0, graph.out);
    const pan = panner({ ref: 1, rolloff: 0 }, level); // direction only
    const bands = [[265, 4], [418, 6], [655, 8]].map(([frequency, q], i) => {
      const base = frequency * (1 + side * 0.035);
      const band = filter('bandpass', base, q, gain([0.9, 0.7, 0.35][i], pan));
      loop(sounds.pink, 0.83 + i * 0.09 + side * 0.03, band);
      return { band, base };
    });
    return { side, level, pan, bands };
  }

  function buildChime() {
    // The furin hangs under the eaves. One soft, dark reflection comes back from the boards.
    graph.chime = panner({ ref: 2.5, rolloff: 1.1 }, graph.out);
    graph.chimeIn = gain(1, graph.chime);
    const eave = context.createDelay(0.1);
    eave.delayTime.value = 0.023;
    graph.chimeIn.connect(eave);
    eave.connect(filter('lowpass', 2600, 0.3, gain(0.22, graph.chime)));
  }

  function buildBasin() {
    graph.basin = gain(0, graph.out);
    graph.water = panner({ ref: 0.9, rolloff: 1.3 }, graph.basin);
    const stream = gain(0.15, graph.water);
    loop(sounds.white, 0.9, filter('bandpass', 2300, 0.8, stream));
    sway(0.43, 0.035, stream.gain);
    sway(1.17, 0.025, stream.gain);
    loop(sounds.pink, 1.1, filter('bandpass', 610, 2.2, gain(0.3, graph.water))); // the hollow stone bowl
  }

  function buildLaunch() {
    graph.launch = gain(0, graph.out);
    graph.thermal = panner({ ref: 5, rolloff: 0.8 }, graph.launch);
    [[172, 0.23], [236, 0.37], [318, 0.51]].forEach(([frequency, rate], i) => { // three bands breathe out of step
      const breath = gain(0.32, graph.thermal);
      loop(sounds.brown, 0.8 + i * 0.13, filter('bandpass', frequency, 1.6, breath));
      sway(rate, 0.12, breath.gain);
    });
    graph.rustle = gain(0, graph.thermal);
    loop(sounds.paper, 0.87, filter('lowpass', 3400, 0.4, graph.rustle));
  }

  function placeAnchors() {
    if (!graph?.live) return;
    for (const [node, anchor] of [[graph.chime, anchors.templeChime], [graph.water, anchors.chozuya], [graph.thermal, anchors.launchZone]]) {
      if (anchor) place(node, anchor.x, anchor.y, anchor.z);
    }
  }

  function applyPause() {
    if (!graph?.live) return;
    const level = graph.out.gain;
    level.cancelScheduledValues(now());
    if (paused) {
      level.setTargetAtTime(0, now(), 0.06);
      level.setValueAtTime(0, now() + 0.45); // an exponential fade alone never reaches zero
    } else level.setTargetAtTime(1, now(), 0.5);
  }

  function release() {
    if (!graph) return;
    for (const source of graph.sources) {
      source.onended = null;
      quietly(() => source.stop());
      quietly(() => source.disconnect());
    }
    const { out } = graph;
    quietly(() => out.disconnect());
    graph = context = target = null;
    levels = { forest: 0, chozuya: 0, launchZone: 0 };
    lastGust = 1;
    cooldown = clock = nextDrop = 0;
  }

  /** The clapper touches the bell one to three times as the paper strip swings. */
  function ring(gust) {
    const taps = 1 + Math.floor(Math.random() * (gust > 0.8 ? 3 : 2));
    let at = now() + 0.05 + Math.random() * 0.5; // the strip needs a moment to catch the wind
    for (let i = 0; i < taps; i++) {
      let pick = Math.floor(Math.random() * (CHIME_VARIATIONS - 1));
      if (pick >= lastTap && lastTap >= 0) pick++; // never the same tap twice in a row
      lastTap = pick;
      shot(sounds.taps[pick], {
        at, rate: 0.997 + Math.random() * 0.006, level: 0.2 * (0.5 + 0.5 * gust) * 0.68 ** i * (0.75 + Math.random() * 0.5),
      }, graph.chimeIn);
      at += 0.22 + Math.random() * 0.55;
    }
    rings++;
    cooldown = COOLDOWN[0] + Math.random() * (COOLDOWN[1] - COOLDOWN[0]);
  }

  function updateForest(ear, time) {
    let total = 0;
    for (const { side, level, pan, bands } of graph.ridges) {
      // The ridges stand across the wind, 24 m to each side, so a gust swells one before the other.
      const dx = -windField.dirZ * side;
      const dz = windField.dirX * side;
      place(pan, ear.x + dx * 24, ear.y + 15, ear.z + dz * 24, 0.05);
      const gust = windField.getGustStrength(ear.x + dx * 24, ear.z + dz * 24, time);
      const value = 0.04 + 0.08 * gust;
      total += value / 2;
      to(level.gain, value, 0.9); // a forest answers slowly
      for (const { band, base } of bands) to(band.frequency, base * (0.94 + 0.14 * gust), 1.1);
    }
    levels.forest = total;
  }

  function updateChime(tick, time) {
    cooldown = Math.max(0, cooldown - tick);
    const anchor = anchors.templeChime;
    if (!anchor) return;
    const gust = windField.getGustStrength(anchor.x, anchor.z, time);
    // Only the arrival of a front rings the bell. A front during the cooldown passes in silence.
    if (gust > GUST_RINGS && lastGust <= GUST_RINGS && cooldown === 0) ring(gust);
    lastGust = gust;
  }

  function updateChozuya(tick, ear) {
    const anchor = anchors.chozuya;
    const d = anchor ? Math.hypot(anchor.x - ear.x, anchor.y - ear.y, anchor.z - ear.z) : Infinity;
    // Full detail within arm's reach, a trace past 7 m, nothing past 14 m.
    levels.chozuya = 0.94 * fade(d, 2.5, CHOZUYA_NEAR) + 0.06 * fade(d, CHOZUYA_NEAR, CHOZUYA_NEAR * 2);
    to(graph.basin.gain, levels.chozuya);
    nextDrop -= tick;
    if (d > CHOZUYA_NEAR || nextDrop > 0) return;
    shot(sounds.drops[Math.floor(Math.random() * DROP_VARIATIONS)], {
      at: now() + Math.random() * TICK, rate: 0.85 + Math.random() * 0.4, level: 0.08 + Math.random() ** 2 * 0.22,
    }, graph.water);
    drops++;
    nextDrop = 0.08 - Math.log(1 - Math.random()) * 0.3;
  }

  function updateLaunchZone(ear, time) {
    const anchor = anchors.launchZone;
    const radius = anchor?.radius ?? 5;
    const d = anchor ? Math.hypot(anchor.x - ear.x, anchor.z - ear.z) : Infinity;
    levels.launchZone = fade(d, radius, radius + 16);
    to(graph.launch.gain, levels.launchZone * 0.6, 0.5);
    if (anchor) to(graph.rustle.gain, 0.03 + 0.12 * windField.getGustStrength(anchor.x, anchor.z, time), 0.4);
  }

  const api = {
    prepare,

    /**
     * Call after the visitor's click, when the AudioContext exists. A second call with the same pair does nothing.
     * Resolves when every layer plays, or when it is clear that they cannot. No context: SpatialAudio has no device.
     */
    async attach(ctx, masterGain) {
      if (graph && ctx === context && masterGain === target) return api;
      release();
      const log = entry = new EntryLog(SPLITS);
      log.requestedAt = performance.now();
      try {
        if (!ctx || !masterGain) throw new Error('There is no sound output to join');
        context = ctx;
        target = masterGain;
        const built = build(log);
        log.slice(log.splits.attachSyncMs = performance.now() - log.requestedAt);
        await built;
      } catch (error) { if (entry === log) fail(error); } // a newer attach() owns the graph
      log.settledAt = performance.now();
      return api;
    },

    /** Each anchor is { x, y, z } or null. launchZone may add a radius. A missing key keeps its value. */
    setAnchors(next) {
      for (const key of Object.keys(anchors)) {
        if (next[key] === undefined) continue;
        if (next[key] !== null && !finite(next[key])) throw new Error(`FestivalAudioEnricher: ${key} needs x, y and z`);
        if (key === 'templeChime') lastGust = 1;
        anchors[key] = next[key];
      }
      guarded(placeAnchors);
      return api;
    },

    /** Call each frame with the scene time that WindField uses and the camera position. */
    update(dt, time, listenerPos) {
      if (!graph?.live || paused || context.state !== 'running' || !finite(listenerPos)) return;
      clock += dt;
      if (clock < TICK) return;
      const tick = clock;
      clock = 0;
      try {
        updateForest(listenerPos, time);
        updateChime(tick, time);
        updateChozuya(tick, listenerPos);
        updateLaunchZone(listenerPos, time);
      } catch (error) { fail(error); }
    },

    setPaused(value) {
      if (paused === Boolean(value)) return;
      paused = Boolean(value);
      guarded(applyPause);
    },

    /** For tests: rms is the real level of these layers before the shared master. The rest tells how the entry went (EntryLog.report) and where its time went. */
    getState() {
      let rms = 0;
      if (graph && context.state === 'running') {
        const data = new Float32Array(graph.meter.fftSize);
        graph.meter.getFloatTimeDomainData(data);
        rms = Math.sqrt(data.reduce((sum, value) => sum + value * value, 0) / data.length);
      }
      const closed = context?.state === 'closed' ? new Error('The shared sound output closed') : null; // SpatialAudio failed after the attach
      return {
        ...entry.report({ prebaked: baked, attached: graph !== null, fault: fault ?? closed }),
        entryBreakdown: entry.breakdown('stepTimings'),
        contextState: context?.state ?? 'none',
        paused,
        rms,
        levels: { ...levels },
        anchors: Object.fromEntries(Object.entries(anchors).map(([key, value]) => [key, value !== null])),
        chimes: rings,
        chimeCooldown: cooldown,
        drops,
        voices: graph?.sources.size ?? 0,
      };
    },

    /** Stops and disconnects every node. attach() works again after it. */
    dispose() { release(); },
  };
  return api;
}
