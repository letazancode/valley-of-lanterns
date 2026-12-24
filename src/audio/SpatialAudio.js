import {
  FOOTSTEP_VARIATIONS, SURFACES, bonsho, flameCrackle, footstep, loopNoise, paperRustle, valleyImpulse,
} from './soundSynthesis.js';

const LANTERN_VOICES = 3;
const LANTERN_RANGE = 7;
const STEP_GAIN = { gravel: 0.3, stone: 0.27, wood: 0.36, earth: 0.3 };
const RIVER_SPREAD = 9; // metres between the river emitters, so the water has width
const SMOOTH = 0.08;
const SLICE = 2; // milliseconds of work before the page gets its turn
const DEVICE_WAIT = 2000; // milliseconds. A device that is missing can leave resume() without an answer
const PREWARM_WAIT = 1500; // milliseconds. The scene never loads longer than this for _wakeDevices()
/** Every sound is made at this rate and the context runs at it, so the samples can be ready before the visitor's click. */
export const RATE = 48000;

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

/** clarity: 0 is half asleep and 1 is awake. The filter opens by equal steps of pitch. Awake, it stands at half the rate, where a lowpass changes nothing. */
export const awakeningCutoff = (clarity) => (clarity >= 1 ? RATE / 2 : 520 * (20000 / 520) ** clarity);
/** The share of the master level that goes with it. */
export const awakeningLevel = (clarity) => 0.45 + 0.55 * clarity;

/** Turns for inTurns. A task also runs in a hidden tab, where timers wait. A frame gives each drawn picture one slice at most. */
export const nextTask = () => new Promise((done) => {
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = () => { port1.close(); done(); };
  port2.postMessage(null);
});
export const nextFrame = () => new Promise((done) => { requestAnimationFrame(done); });

/** Runs the steps in order and lets the page go on after each slice. wanted() false ends it early. onSlice hears how long each slice held the page. */
export async function inTurns(steps, turn, wanted = () => true, onSlice = () => {}) {
  let start = performance.now();
  for (const step of steps) {
    if (performance.now() - start > SLICE) { onSlice(performance.now() - start); await turn(); start = performance.now(); }
    if (!wanted()) return;
    try { step(); } catch (error) { onSlice(performance.now() - start); throw error; } // a step that fails also held the page
  }
  onSlice(performance.now() - start);
}

export const audioContextClass = () => window.AudioContext ?? window.webkitAudioContext;

/** For calls that end a sound. They can fail only when the device is already gone, and then the sound has ended too. */
export const quietly = async (act) => { try { await act(); } catch { /* already silent */ } };

/** One entry of a sound layer, from the visitor's click to its last voice. Times are on the clock of performance.now(). */
export class EntryLog {
  requestedAt = null;
  settledAt = null;
  completedAt = null;
  slices = 0;
  longest = 0;
  durations = []; // of each slice, in order
  steps = []; // { name, ms, atMs } of each voice. atMs: its start, counted from requestedAt

  /** splits: the names of the parts that this layer times. A part that never ran stays null. */
  constructor(splits = []) { this.splits = Object.fromEntries(splits.map((name) => [name, null])); }

  slice = (ms) => { this.slices++; this.durations.push(ms); this.hold(ms); };

  /** The page was held this long in one piece. */
  hold(ms) { this.longest = Math.max(this.longest, ms); }

  /** Runs act at once and keeps how long it held the page, also when it fails. For an async act that is the time to its first await. */
  time(name, act) {
    const start = performance.now();
    try { return act(); } finally { this.splits[name] = performance.now() - start; }
  }

  /** The same act, which also notes its name and time when it runs. */
  step(name, act) {
    return () => {
      const start = performance.now();
      try { act(); } finally { this.steps.push({ name, ms: performance.now() - start, atMs: start - this.requestedAt }); }
    };
  }

  /** The parts of the entry, for tests. stepsName: what this layer calls its list of voices. */
  breakdown(stepsName) { return { ...this.splits, [stepsName]: this.steps.map((step) => ({ ...step })), sliceDurationsMs: [...this.durations] }; }

  /** The same fields for both sound layers. fault: the error that keeps the layer silent, or null. */
  report({ prebaked, attached, fault }) {
    const { requestedAt, settledAt, completedAt } = this;
    return {
      prebaked, // every sound was made
      unlockRequested: requestedAt !== null,
      unlockRequestedAtMs: requestedAt,
      unlockSettled: settledAt !== null, // it worked or it failed, but nothing waits for it
      entryUnlockMs: settledAt === null ? null : settledAt - requestedAt,
      attached, // the layer has joined the output
      attachComplete: attached && completedAt !== null, // and every voice is connected
      completedAtMs: completedAt,
      attachSlices: this.slices,
      maxAttachSliceMs: this.longest,
      degraded: fault !== null,
      audioDegraded: fault !== null,
      error: fault === null ? null : String(fault),
    };
  }
}

/** The parts of the click that SpatialAudio times. masterGainMs to masterConnectMs lie inside buildMasterMs. */
const SPLITS = [
  'contextCtorMs', 'buildMasterMs', 'masterGainMs', 'compressorMs', 'analyserMs', 'masterConnectMs', 'buildPrefixMs', 'openTotalMs', 'resumeSyncMs', 'unlockSyncTotalMs',
  'resumeSettleMs', // no work: the wait for the device after the click. null while there is no answer
];

/** One array of samples for each channel. It needs no AudioContext. */
export function soundBuffer(...channels) {
  const buffer = new AudioBuffer({ length: channels[0].length, numberOfChannels: channels.length, sampleRate: RATE });
  channels.forEach((samples, i) => buffer.copyToChannel(samples, i));
  return buffer;
}

/**
 * The valley soundscape. prepare() makes every sound while the scene loads, so the entry click only connects them.
 * No AudioContext exists before unlock(), which must run inside a click, tap or key press.
 * A muted or paused scene suspends the context, so it is fully silent and uses no audio processing time.
 * Sound is never needed: when the device or the browser fails, the valley goes on in silence and no call here throws or rejects.
 * The visitor's next click tries again.
 */
export class SpatialAudio {
  constructor({ windField, muted = false }) {
    this.windField = windField;
    this.muted = muted;
    this.paused = false;
    this.context = null;
    this._river = [];
    this._lanterns = [];
    this._bellPosition = null;
    this._wind = { x: 0, y: 0, z: 0 };
    this._lastStep = {};
    this._suspend = 0;
    this._scan = 0;
    this._stepCount = 0;
    this._clarity = null; // null: nobody wakes, so the graph has no filter
    this._ears = null; // the filter, only while the visitor wakes
    this._earsOpenAt = Infinity; // on the clock of the context: when it has settled and can leave
    this._sounds = { steps: Object.fromEntries(SURFACES.map((surface) => [surface, []])) };
    this._live = false; // every voice is connected
    this._baked = false;
    this._unmade = null; // the error that stopped prepare()
    this._entry = new EntryLog(SPLITS);
    this._prewarm = { attempted: false, outcome: 'unavailable', startedAtMs: null, settledAtMs: null, durationMs: null, settledBeforeClick: null };
    this._faults = { graph: null, device: null }; // graph: no voices can play. device: the voices wait for an output that does not run
  }

  /* ---------- scene inputs: safe to call before unlock ---------- */

  /** points: the river centre line as [{ x, y, z }, ...]. */
  setRiver(points) { this._river = points; }

  /** lanterns: any live list of { x, y, z }. The nearest few are heard. */
  setLanterns(lanterns) { this._lanterns = lanterns; }

  setBell(position) { this._bellPosition = position; }

  /* ---------- state ---------- */

  /** Makes every sound, one for each turn. Call it while the scene loads. A second call gives the same promise. */
  prepare() { return this._prepared ??= this._make(); }

  async _make() {
    if (!audioContextClass()) return;
    const awake = this._wakeDevices();
    const sounds = this._sounds;
    const add = (name, make) => () => { sounds[name] = soundBuffer(...make()); };
    const steps = [
      add('echo', () => [71, 72].map((seed) => valleyImpulse(RATE, 3.2, seed))),
      add('white', () => [loopNoise(RATE, 5.3, 'white', 11)]),
      add('pink', () => [loopNoise(RATE, 7.1, 'pink', 12)]),
      add('brown', () => [loopNoise(RATE, 8.7, 'brown', 13)]),
      add('crackle', () => [flameCrackle(RATE, 9.3, 31)]),
      add('paper', () => [paperRustle(RATE, 7.7, 32)]),
      ...SURFACES.flatMap((surface) => Array.from({ length: FOOTSTEP_VARIATIONS }, (_, i) => () => { sounds.steps[surface][i] = soundBuffer(footstep(RATE, surface, i)); })),
      add('bell', () => [bonsho(RATE)]),
    ];
    try {
      await inTurns(steps, nextTask);
      this._baked = true;
    } catch (error) {
      this._unmade = error;
      this._fail(error);
    }
    await awake;
  }

  /**
   * An experiment: the first AudioContext holds the click for 55 to 72 ms, and an earlier question about the devices may take that cold start. So the browser
   * is asked once while the scene loads. The answer is thrown away unread. It needs no permission, shows no prompt and opens no device.
   * It never throws or rejects. Resolves with the answer, or after PREWARM_WAIT without one. A later answer is only noted.
   */
  async _wakeDevices() {
    const told = this._prewarm;
    const startedAtMs = performance.now();
    const settle = (outcome) => {
      const settledAtMs = performance.now();
      Object.assign(told, { outcome, settledAtMs, durationMs: settledAtMs - startedAtMs });
    };
    try {
      const answer = navigator.mediaDevices?.enumerateDevices?.();
      if (!answer) return;
      Object.assign(told, { attempted: true, outcome: 'pending', startedAtMs });
      await Promise.race([answer.then(() => settle('settled'), () => settle('rejected')), new Promise((done) => { setTimeout(done, PREWARM_WAIT); })]);
    } catch {
      Object.assign(told, { attempted: true, startedAtMs });
      settle('rejected');
    }
  }

  /** Resolves when the sound runs and every voice is connected, or when it is clear that they cannot. */
  async unlock() {
    const start = performance.now();
    this.paused = false;
    const opens = !this.context;
    if (opens) this._open();
    const entry = this._entry;
    const applied = opens ? entry.time('resumeSyncMs', () => this._applyState(entry)) : this._applyState(); // only the click that opens the context is the entry
    const settled = Promise.all([applied, this._built]);
    if (opens) entry.hold(entry.splits.unlockSyncTotalMs = performance.now() - start); // the whole click is one piece of work
    await settled;
    entry.settledAt ??= performance.now();
  }

  _open() {
    const entry = this._entry = new EntryLog(SPLITS);
    entry.requestedAt = performance.now();
    try {
      const Context = audioContextClass();
      if (!Context) throw new Error('This browser has no AudioContext');
      const context = entry.time('contextCtorMs', () => {
        const made = this.context = new Context({ latencyHint: 'interactive', sampleRate: RATE });
        made.onerror = () => { if (this.context === made) this._deviceFails(new Error('The audio device failed')); };
        return made;
      });
      entry.time('buildMasterMs', () => this._buildMaster(entry));
      this._built = entry.time('buildPrefixMs', () => this._build(context, entry));
    } catch (error) { this._fail(error); }
    entry.slice(entry.splits.openTotalMs = performance.now() - entry.requestedAt);
    const { settledAtMs } = this._prewarm;
    this._prewarm.settledBeforeClick ??= settledAtMs !== null && settledAtMs <= entry.requestedAt; // the first click counts
  }

  /** Lets the whole graph go. Every call finds no context after this, so it does nothing. */
  _fail(error) {
    const { context } = this;
    this._faults = { graph: error, device: null };
    this._live = false;
    this.context = this.master = this.bus = this.echo = this._ears = null;
    this._earsOpenAt = Infinity;
    clearTimeout(this._suspend);
    if (context) quietly(() => context.close());
    console.warn('The valley is silent.', error);
  }

  /** The graph stays, so the sound still begins if the device answers late or at the next click. */
  _deviceFails(error) {
    this._faults.device = error;
    console.warn('The valley is silent.', error);
  }

  setMuted(muted) {
    this.muted = muted;
    return this._applyState();
  }

  setPaused(paused) {
    this.paused = paused;
    return this._applyState();
  }

  /** entry: the log of the click that opens the context, or null for every later change. */
  async _applyState(entry = null) {
    const context = this.context;
    if (!context) return;
    clearTimeout(this._suspend);
    if (!this.muted && !this.paused) { await this._resume(context, entry); return; }
    try { this._fadeMaster(0, 0.06); } catch (error) { this._fail(error); return; }
    this._suspend = setTimeout(() => quietly(() => context.suspend()), 450);
  }

  /** Resolves when the context runs, when it refuses, or after DEVICE_WAIT. A later answer still starts the sound. */
  async _resume(context, entry) {
    const wanted = () => this.context === context && !this.muted && !this.paused; // the visitor can change it during the resume
    let timer = 0;
    let askedAt = 0;
    const answered = (timedOut) => { // the first of the two ends counts
      if (!entry || entry.splits.resumeSettleMs !== null) return;
      entry.splits.resumeSettleMs = performance.now() - askedAt;
      entry.splits.resumeTimedOut = timedOut;
    };
    const late = new Promise((done) => {
      timer = setTimeout(() => {
        if (wanted()) this._deviceFails(new Error(`The audio device gave no answer in ${DEVICE_WAIT} ms`));
        answered(true);
        done();
      }, DEVICE_WAIT);
    });
    const running = (async () => {
      try {
        askedAt = performance.now();
        await context.resume();
        if (this.context === context) this._faults.device = null;
      } catch (error) {
        if (wanted()) this._deviceFails(error);
        return;
      } finally { clearTimeout(timer); answered(false); }
      try { if (wanted()) this._fadeMaster(0.9, 0.5); } catch (error) { this._fail(error); }
    })();
    await Promise.race([running, late]);
  }

  _fadeMaster(level, tau) {
    const { gain } = this.master;
    gain.cancelScheduledValues(this.context.currentTime);
    gain.setTargetAtTime(level * awakeningLevel(this._clarity ?? 1), this.context.currentTime, tau);
  }

  /** clarity 0 to 1. Call it once before the first click to arm the filter, then in each frame of the waking. It asks for no device. */
  setAwakeningMuffle(clarity) {
    const next = Number.isFinite(clarity) ? clamp(clarity, 0, 1) : 1;
    if (next === this._clarity) return;
    this._clarity = next;
    if (!this._ears || !this.context) return;
    try {
      this._to(this._ears.frequency, awakeningCutoff(next), 0.05);
      if (next === 1) this._earsOpenAt = this.context.currentTime + 0.25; // five times the smoothing. A pause stops this clock and the filter alike
      if (this.context.state === 'running' && !this.muted && !this.paused) this._to(this.master.gain, 0.9 * awakeningLevel(next), 0.3);
    } catch (error) { this._fail(error); }
  }

  /** The limiter goes straight to the master again, as in a visit with no waking, so the filter costs nothing for the rest of the walk. */
  _freeEars() {
    this.bus.connect(this.master);
    this.bus.disconnect(this._ears);
    this._ears.disconnect();
    this._ears = null;
  }

  /** For tests: the waking filter is in the path of the sound. */
  get filtered() { return this._ears !== null; }

  /** For tests: the real output level after the master gain, how the entry went (EntryLog.report), where its time went (SPLITS) and how _wakeDevices() went. */
  getState() {
    let rms = 0;
    if (this.context?.state === 'running') {
      const data = new Float32Array(this.analyser.fftSize);
      this.analyser.getFloatTimeDomainData(data);
      rms = Math.sqrt(data.reduce((sum, value) => sum + value * value, 0) / data.length);
    }
    return {
      created: this.context !== null, state: this.context?.state ?? 'none', muted: this.muted, paused: this.paused, rms, footsteps: this._stepCount,
      ...this._entry.report({ prebaked: this._baked, attached: this.context !== null, fault: this._faults.graph ?? this._faults.device }),
      prewarm: { ...this._prewarm },
      entryBreakdown: { resumeTimedOut: false, ...this._entry.breakdown('voiceSteps') },
    };
  }

  /* ---------- graph ---------- */

  _buildMaster(entry) {
    const context = this.context;
    entry.time('masterGainMs', () => {
      this.master = context.createGain();
      this.master.gain.value = 0;
    });
    const limiter = entry.time('compressorMs', () => {
      const node = context.createDynamicsCompressor();
      node.threshold.value = -9;
      node.knee.value = 8;
      node.ratio.value = 8;
      node.attack.value = 0.004;
      node.release.value = 0.2;
      return node;
    });
    entry.time('analyserMs', () => {
      this.analyser = context.createAnalyser();
      this.analyser.fftSize = 2048;
    });
    entry.time('masterConnectMs', () => {
      this._ears = (this._clarity ?? 1) >= 1 ? null : this._filter('lowpass', awakeningCutoff(this._clarity), -3, this.master);
      limiter.connect(this._ears ?? this.master);
      this.master.connect(this.analyser).connect(context.destination);
    });
    this.bus = limiter;
  }

  /** The voices join over the next frames, each from silence. */
  async _build(context, entry) {
    const wanted = () => this.context === context;
    try {
      await this.prepare();
      if (this._unmade) throw this._unmade;
      await nextFrame(); // the click has its own frame
      await this._joinVoices(wanted, entry);
    } catch (error) { if (wanted()) this._fail(error); }
  }

  async _joinVoices(wanted, entry) {
    this._riverVoices = [];
    this._windVoices = [];
    this._lanternVoices = [];
    await inTurns([
      entry.step('echo', () => this._buildEcho()),
      ...[-1, 0, 1].map((offset) => entry.step(`river_${offset}`, () => this._riverVoices.push(this._riverVoice(offset)))),
      entry.step('wind', () => this._buildWind()),
      ...Array.from({ length: LANTERN_VOICES }, (_, i) => entry.step(`lantern_${i}`, () => this._lanternVoices.push(this._lanternVoice(i)))),
      entry.step('live', () => { this._live = true; this._faults.graph = null; entry.completedAt = performance.now(); }),
    ], nextFrame, wanted, entry.slice);
  }

  _buildEcho() {
    const echo = this.context.createConvolver();
    echo.buffer = this._sounds.echo;
    echo.connect(this._gain(0.55, this.bus));
    this.echo = echo;
  }

  _gain(value, target) {
    const node = this.context.createGain();
    node.gain.value = value;
    node.connect(target);
    return node;
  }

  _loop(buffer, rate, target) {
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    source.playbackRate.value = rate;
    source.connect(target);
    source.start(0, Math.random() * buffer.duration);
    return source;
  }

  _filter(type, frequency, q, target) {
    const node = this.context.createBiquadFilter();
    node.type = type;
    node.frequency.value = frequency;
    node.Q.value = q;
    node.connect(target);
    return node;
  }

  _panner({ ref, rolloff, max = 400 }, target) {
    const node = this.context.createPanner();
    node.panningModel = 'HRTF';
    node.distanceModel = 'inverse';
    node.refDistance = ref;
    node.rolloffFactor = rolloff;
    node.maxDistance = max;
    node.connect(target);
    return node;
  }

  _riverVoice(offset) {
    const out = this._gain(0, this.bus);
    const panner = this._panner({ ref: 3.5, rolloff: 1.15 }, out);
    const pitch = 1 + offset * 0.07;
    this._loop(this._sounds.brown, 0.9 * pitch, this._filter('lowpass', 420, 0.4, this._gain(0.5, panner))); // body
    this._loop(this._sounds.pink, pitch, this._filter('bandpass', 950 * pitch, 0.6, this._gain(0.75, panner))); // rush
    // Two uneven slow swells keep the splashes from sounding like steady static.
    const splash = this._gain(0.1, panner);
    this._loop(this._sounds.white, 0.8 * pitch, this._filter('bandpass', 2900 * pitch, 1.1, splash));
    for (const [rate, depth] of [[0.31 + offset * 0.07, 0.045], [0.83 - offset * 0.11, 0.035]]) {
      const swell = this.context.createOscillator();
      swell.frequency.value = rate;
      swell.connect(this._gain(depth, splash.gain));
      swell.start();
    }
    return { offset, out, panner };
  }

  _buildWind() {
    // Each ear has its own part of the noise. Wind surrounds the listener and has no single place.
    const merger = this.context.createChannelMerger(2);
    merger.connect(this.bus);
    this._windVoices = [0, 1].map((ear) => {
      const low = this.context.createGain();
      const leaves = this.context.createGain();
      low.gain.value = leaves.gain.value = 0;
      low.connect(merger, 0, ear);
      leaves.connect(merger, 0, ear);
      const band = this._filter('bandpass', 300, 0.7, low);
      this._loop(this._sounds.pink, ear ? 0.93 : 0.86, band);
      this._loop(this._sounds.white, ear ? 0.71 : 0.66, this._filter('bandpass', 3600, 0.5, leaves));
      return { band, low, leaves, side: ear ? 1 : -1 };
    });
  }

  _lanternVoice(i) {
    const out = this._gain(0, this.bus);
    const panner = this._panner({ ref: 0.6, rolloff: 1.7, max: LANTERN_RANGE }, out);
    const rate = 0.92 + i * 0.09;
    this._loop(this._sounds.crackle, rate, this._gain(0.5, panner));
    this._loop(this._sounds.brown, 0.5 * rate, this._filter('lowpass', 190, 0.5, this._gain(0.55, panner))); // flame breath
    const rustle = this._gain(0, panner);
    this._loop(this._sounds.paper, rate, rustle);
    return { out, panner, rustle, lantern: null };
  }

  /* ---------- frame update ---------- */

  update(dt, time, camera) {
    if (!this._audible) return;
    try {
      if (this._ears && this.context.currentTime >= this._earsOpenAt) this._freeEars();
      this._follow(dt, time, camera);
    } catch (error) { this._fail(error); }
  }

  get _audible() { return this._live && this.context.state === 'running' && !this.muted && !this.paused; }

  _follow(dt, time, camera) {
    const { x, y, z } = camera.position;
    this._placeListener(camera);
    this._updateRiver(x, y, z);

    const field = this.windField;
    for (const { band, low, leaves, side } of this._windVoices) {
      // A gust that crosses the path reaches one ear before the other.
      const px = x + camera.matrixWorld.elements[0] * side * 4;
      const pz = z + camera.matrixWorld.elements[2] * side * 4;
      const gust = field.getGustStrength(px, pz, time);
      const open = field.getExposure(px, y + 4, pz);
      this._to(low.gain, (0.05 + 0.3 * gust) * open, 0.25);
      this._to(leaves.gain, (0.003 + 0.03 * gust * gust) * open, 0.25);
      this._to(band.frequency, 230 + 330 * gust, 0.3);
    }

    this._scan -= dt;
    if (this._scan <= 0) {
      this._scan = 0.2;
      this._assignLanterns(x, y, z);
    }
    for (const voice of this._lanternVoices) {
      const lantern = voice.lantern;
      if (!lantern) continue;
      this._place(voice.panner, lantern.x, lantern.y, lantern.z);
      const wind = field.sampleWind(lantern.x, lantern.y, lantern.z, time, this._wind);
      this._to(voice.rustle.gain, clamp(Math.hypot(wind.x, wind.y, wind.z) / 5, 0, 1) * 0.5, 0.2);
    }
  }

  _to(param, value, tau = SMOOTH) { param.setTargetAtTime(value, this.context.currentTime, tau); }

  _place(panner, x, y, z) {
    if (panner.positionX) {
      this._to(panner.positionX, x);
      this._to(panner.positionY, y);
      this._to(panner.positionZ, z);
    } else panner.setPosition(x, y, z);
  }

  _placeListener(camera) {
    const listener = this.context.listener;
    const { x, y, z } = camera.position;
    const m = camera.matrixWorld.elements;
    if (listener.positionX) {
      this._to(listener.positionX, x, 0.02);
      this._to(listener.positionY, y, 0.02);
      this._to(listener.positionZ, z, 0.02);
      this._to(listener.forwardX, -m[8], 0.02);
      this._to(listener.forwardY, -m[9], 0.02);
      this._to(listener.forwardZ, -m[10], 0.02);
      this._to(listener.upX, m[4], 0.02);
      this._to(listener.upY, m[5], 0.02);
      this._to(listener.upZ, m[6], 0.02);
    } else {
      listener.setPosition(x, y, z);
      listener.setOrientation(-m[8], -m[9], -m[10], m[4], m[5], m[6]);
    }
  }

  /** The river sounds come from its nearest point and from the banks up and down stream of it. */
  _updateRiver(x, y, z) {
    const line = this._river;
    if (line.length < 2) return;
    let best = Infinity;
    let bestAlong = 0;
    let along = 0;
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1];
      const b = line[i];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const length = Math.hypot(dx, dz) || 1e-6;
      const t = clamp(((x - a.x) * dx + (z - a.z) * dz) / (length * length), 0, 1);
      const d = Math.hypot(a.x + dx * t - x, a.y + (b.y - a.y) * t - y, a.z + dz * t - z);
      if (d < best) { best = d; bestAlong = along + t * length; }
      along += length;
    }
    for (const { offset, out, panner } of this._riverVoices) {
      const point = this._riverAt(clamp(bestAlong + offset * RIVER_SPREAD, 0, along));
      this._place(panner, point.x, point.y, point.z);
      this._to(out.gain, offset === 0 ? 0.6 : 0.42);
    }
  }

  _riverAt(distance) {
    const line = this._river;
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1];
      const b = line[i];
      const length = Math.hypot(b.x - a.x, b.z - a.z);
      if (distance <= length || i === line.length - 1) {
        const t = length ? Math.min(1, distance / length) : 0;
        return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t };
      }
      distance -= length;
    }
    return line[0];
  }

  _assignLanterns(x, y, z) {
    const near = [];
    for (const lantern of this._lanterns) {
      const d = Math.hypot(lantern.x - x, lantern.y - y, lantern.z - z);
      if (d < LANTERN_RANGE) near.push({ lantern, d });
    }
    near.sort((a, b) => a.d - b.d);
    const wanted = new Set(near.slice(0, LANTERN_VOICES).map((entry) => entry.lantern));
    for (const voice of this._lanternVoices) {
      if (voice.lantern && wanted.has(voice.lantern)) { wanted.delete(voice.lantern); continue; }
      voice.lantern = null;
    }
    for (const voice of this._lanternVoices) {
      if (!voice.lantern && wanted.size) {
        const [lantern] = wanted;
        wanted.delete(lantern);
        voice.lantern = lantern;
      }
      // The gain fades from zero over a moment, so a voice change makes no jump.
      this._to(voice.out.gain, voice.lantern ? 0.55 : 0, 0.15);
    }
  }

  /* ---------- events ---------- */

  playFootstep(step) {
    if (!this._audible) return;
    try { this._step(step); } catch (error) { this._fail(error); }
  }

  _step({ surface, speed, side }) {
    const { steps } = this._sounds;
    const set = steps[surface] ?? steps.earth;
    let pick = Math.floor(Math.random() * (set.length - 1));
    if (pick >= (this._lastStep[surface] ?? set.length)) pick++; // never the same step twice in a row
    this._lastStep[surface] = pick;
    const source = this.context.createBufferSource();
    source.buffer = set[pick];
    source.playbackRate.value = 0.94 + Math.random() * 0.12;
    const effort = clamp(speed / 3, 0.25, 1);
    const gain = this.context.createGain();
    gain.gain.value = STEP_GAIN[surface] * (0.55 + 0.45 * effort) * (0.85 + Math.random() * 0.3);
    const pan = this.context.createStereoPanner();
    pan.pan.value = side * 0.12;
    source.connect(gain).connect(pan).connect(this.bus);
    if (surface === 'wood') pan.connect(this.echo); // a hollow bridge answers from the banks
    source.onended = () => pan.disconnect();
    source.start();
    this._stepCount++;
  }

  /** One soft strike of the temple bell from its place in the valley. false: it did not sound. */
  ringBell(level = 1) {
    if (!this._audible || !this._bellPosition) return false;
    try { this._strike(level); return true; } catch (error) { this._fail(error); return false; }
  }

  _strike(level) {
    const out = this.context.createGain();
    out.gain.value = 0.5 * level;
    out.connect(this.bus);
    out.connect(this.echo);
    const air = this._filter('lowpass', 1400, 0.3, out);
    const panner = this._panner({ ref: 30, rolloff: 0.7, max: 1200 }, air);
    const { x, y, z } = this._bellPosition;
    this._place(panner, x, y, z);
    const source = this.context.createBufferSource();
    source.buffer = this._sounds.bell;
    source.connect(panner);
    source.onended = () => out.disconnect();
    source.start();
  }
}
