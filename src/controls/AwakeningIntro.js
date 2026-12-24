/**
 * The first moments: the visitor lies beside the lane under the cherries, blinks twice, sits up, stands and looks round.
 * Plain numbers with no imports, no DOM and no clock of its own. The caller gives it dt and applies what it returns.
 *
 * On the entry page the visitor is already half awake at the waking place: the lids frame the valley, soft lights, a light warm veil. Enter needs no
 * cut, and the eyes only lift from there.
 * Angles are radians, as in FirstPersonController: yaw 0 looks along -Z, a positive yaw turns left and a positive pitch looks up.
 */

const EYE_HEIGHT = 1.62; // FirstPersonController.js
const LYING = 0.36; // metres from the ground to the eye of a visitor who lies down
const ROLL = (14 * Math.PI) / 180;
const MAX_DT = 0.1; // Engine.js
const SKIP_AFTER = 1; // seconds. A press that belongs to the click on Enter never skips
const UPRIGHT = 0.95; // share of the way up from which a wish to walk ends the look round

/** back and side: metres from the standing place to the head, along the view and to its right. turn: how far the waking view is from the standing one. */
const WAKE = {
  wide: { back: 0.85, side: -0.1, turn: -0.12, pitch: 0.42 },
  narrow: { back: 0.8, side: -0.1, turn: -0.075, pitch: 0.42 },
};

/** Seconds. The eyes take BLINK, the body RISE. Each phase runs to its time. */
const BLINK = 4.35;
const RISE = 3.1;
const PHASES = [[1.55, 'first-blink'], [2.1, 'brief-close'], [BLINK, 'second-blink'], [5.05, 'head-lift'], [5.75, 'sit-up'], [6.75, 'stand-up'], [BLINK + RISE, 'orient']];

/**
 * Every value is its start plus a few moves [from, seconds, change]. A move is a quintic step, so speed and acceleration are
 * zero at both its ends, and moves that overlap add up to one motion with no corner.
 */
const EYES = {
  openness: [0.46, [0, 0.8, 0.06], [0.1, 1.45, 0.12], [1.55, 0.55, -0.62], [2.1, 2.25, 0.98]],
  blur: [0.32, [0, 1.55, -0.06], [1.55, 0.55, 0.04], [2.1, 2.25, -0.3]],
  warmVeil: [0.16, [2.1, 1.9, -0.16]],
  audioClarity: [0, [0, 1.55, 0.2175], [2.25, 2.1, 0.7825]], // 520 Hz, 1150 Hz at the half-open eye, and all of it
};
/** With reduced motion: the visitor stands, nothing moves, and the view softens for a moment and clears. */
const CALM = 1.9;
const CALM_EYES = {
  openness: [1],
  blur: [0, [0, 0.45, 0.4], [0.5, 1.4, -0.4]],
  warmVeil: [0, [0, 0.45, 0.5], [0.45, 1.35, -0.5]],
  audioClarity: [0, [0.2, 1.6, 1]],
};
/** Shares of the whole way. Each list adds up to 1. */
const UP = [[4.35, 0.95, 0.11], [4.75, 1.1, 0.29], [5.6, 1.35, 0.6]]; // the neck, the back, the legs
const FORWARD = [[4.75, 1.1, 0.65], [5.6, 1.3, 0.35]];
const LEVEL = [[3.05, 1.9, 0.55], [4.35, 1.5, 0.45]]; // the head tips upright from the second blink on
const TURN = [[4.45, 1.3, 1]];
/**
 * Left up the bank, right to the river, and ahead. A phone sees only 41 degrees across and the starter lantern stands on the right, so there the look left
 * is shorter and the body turns to the path only after it. The whole lantern then stays in the picture.
 */
const GLANCE = { wide: [[5.2, 0.8, 0.26], [5.9, 0.9, -0.48], [6.75, 0.7, 0.22]], narrow: [[5.2, 0.8, 0.14], [5.9, 0.9, -0.36], [6.75, 0.7, 0.22]] };
const YAW = { wide: TURN, narrow: [[5.95, 1.3, 1]] };
const NOD = [[5.55, 0.75, -0.06], [6.25, 0.9, 0.06]]; // the eyes drop to the stones while the legs push
const BREATH = { seconds: 3.6, metres: 0.004, until: BLINK };

const CHANNELS = ['x', 'y', 'z', 'yaw', 'pitch', 'roll', 'openness', 'blur', 'warmVeil', 'audioClarity'];
const LIGHT = ['openness', 'blur', 'warmVeil', 'audioClarity']; // 0 to 1

const clamp01 = (x) => Math.min(1, Math.max(0, x));
const step = (x) => { const t = clamp01(x); return t * t * t * (t * (t * 6 - 15) + 10); };
const moved = (moves, t) => { let sum = 0; for (const [from, seconds, change] of moves) sum += change * step((t - from) / seconds); return sum; };
const track = ([start, ...moves], t) => start + moved(moves, t);

export class AwakeningIntro {
  /**
   * spawn: { x, z, yaw, pitch }, where the visitor will stand, already moved for a narrow screen. getGroundInfo(x, z, y) gives { y }.
   * reducedMotion: no lying, no blink, no travel. skipped: the intro is over before it begins and nothing changes.
   */
  constructor({ spawn, narrow = false, getGroundInfo, reducedMotion = false, skipped = false }) {
    this.reducedMotion = Boolean(reducedMotion);
    this.skipped = Boolean(skipped);
    this.narrow = Boolean(narrow);
    this.started = false;
    this.paused = false;
    this.completed = this.skipped;
    this.eyesClear = this.skipped; // from then on the picture needs no effect at all. It never goes back
    this.elapsedS = 0;
    this.totalS = this.reducedMotion ? CALM : BLINK + RISE;
    this._settle = null; // a skip on its way

    const { x, z, yaw, pitch } = spawn;
    this.standing = { x, y: getGroundInfo(x, z, 0).y + EYE_HEIGHT, z, yaw, pitch, roll: 0 };
    const { back, side, turn, pitch: up } = this.narrow ? WAKE.narrow : WAKE.wide;
    const [sin, cos] = [Math.sin(yaw), Math.cos(yaw)];
    const head = { x: x + sin * back + cos * side, z: z + cos * back - sin * side };
    this.waking = this.reducedMotion ? { ...this.standing } : { ...head, y: getGroundInfo(head.x, head.z, 0).y + LYING, yaw: yaw + turn, pitch: up, roll: ROLL };

    this._now = this._sample(0, {});
    this._frame = { active: false, completed: this.completed, eyesClear: this.eyesClear, phase: 'rest', elapsedS: 0, pose: {}, visual: {}, audioClarity: 0 };
    this._write();
  }

  /** Between the click and the first step. */
  get active() { return this.started && !this.completed; }

  /** While true, no key, click or tap may let the starter lantern go. */
  get holdsVisitor() { return !this.completed; }

  /** The view behind the entry page: the waking place through half-closed eyes. Apply its pose and its visual once. The same frame object comes back from every call. */
  beforeEnterPose() { return this._frame; }

  /** Costs a few assignments, so it can run inside the click. false: it had already begun, or there is no intro. */
  start() {
    if (this.started || this.completed) return false;
    this.started = true;
    return true;
  }

  pause() { if (this.active) this.paused = true; }

  resume() { this.paused = false; }

  /**
   * Ends the intro early with one smooth move from the present place and speed. toWalk: the wish came from a walking key, which counts only
   * once the visitor is nearly upright. Returns whether it was taken.
   */
  skip({ toWalk = false } = {}) {
    if (!this.active || this.paused || this._settle || this.elapsedS < SKIP_AFTER) return false;
    const now = this._now;
    const rise = this.standing.y - this.waking.y;
    const left = rise > 0 ? clamp01((this.standing.y - now.y) / rise) : 0;
    if (toWalk && left > 1 - UPRIGHT) return false;
    const h = 1e-3;
    const [before, after] = [this._sample(this.elapsedS - h, {}), this._sample(this.elapsedS + h, {})];
    const speed = {};
    for (const key of CHANNELS) speed[key] = (after[key] - before[key]) / (2 * h);
    this._settle = { from: { ...now }, speed, age: 0, seconds: 0.55 + 0.75 * left };
    return true;
  }

  /** Moves on by dt seconds. Returns the live frame, which the next call changes. */
  update(dt) {
    if (this.active && !this.paused && dt > 0) { // a dt that is not a number is not over 0
      const passed = Math.min(dt, MAX_DT);
      this.elapsedS += passed;
      const { _settle: settle, _now: now } = this;
      if (settle) {
        settle.age += passed;
        this._follow(settle, now);
        this.completed = settle.age >= settle.seconds;
      } else {
        this._sample(this.elapsedS, now);
        this.completed = this.elapsedS >= this.totalS;
        this.eyesClear ||= !this.reducedMotion && this.elapsedS >= BLINK;
      }
      this.eyesClear ||= this.completed;
      this._write();
    }
    return this._frame;
  }

  /** A copy, for tests. */
  getState() {
    const { active, completed, eyesClear, phase, elapsedS, pose, visual, audioClarity } = this._frame;
    return {
      started: this.started, active, completed, eyesClear, paused: this.paused, skipped: this.skipped, settling: this._settle !== null, reducedMotion: this.reducedMotion, narrow: this.narrow,
      phase, elapsedS, totalS: this.totalS, pose: { ...pose }, visual: { ...visual }, audioClarity,
    };
  }

  /* ---------- motion ---------- */

  /** Everything at second t of the full intro, into out. */
  _sample(t, out) {
    const { waking, standing } = this;
    const eyes = this.reducedMotion ? CALM_EYES : EYES;
    for (const key of LIGHT) out[key] = clamp01(track(eyes[key], t));
    if (this.reducedMotion) return Object.assign(out, standing);
    const go = (key, moves) => waking[key] + (standing[key] - waking[key]) * moved(moves, t);
    const breath = step(t / 1.2) * (1 - step((t - BREATH.until + 1.2) / 1.2)) * Math.sin((t / BREATH.seconds) * Math.PI * 2);
    out.x = go('x', FORWARD);
    out.y = go('y', UP) + BREATH.metres * breath;
    out.z = go('z', FORWARD);
    const shape = this.narrow ? 'narrow' : 'wide';
    out.yaw = go('yaw', YAW[shape]) + moved(GLANCE[shape], t);
    out.pitch = go('pitch', TURN) + moved(NOD, t) + BREATH.metres * 0.6 * breath;
    out.roll = go('roll', LEVEL);
    return out;
  }

  /** The short way out: it starts with the speed of the moment and comes to rest at the standing place with clear eyes. */
  _follow({ from, speed, age, seconds }, out) {
    const t = clamp01(age / seconds);
    const stay = 1 - step(t);
    const carry = seconds * t * (1 - t * t * (6 - t * (8 - 3 * t)));
    for (const key of CHANNELS) {
      const to = this.standing[key] ?? (key === 'openness' || key === 'audioClarity' ? 1 : 0);
      out[key] = to + (from[key] - to) * stay + speed[key] * carry;
    }
    for (const key of LIGHT) out[key] = clamp01(out[key]);
  }

  _write() {
    const { _frame: frame, _now: now, standing } = this;
    if (this.completed) { Object.assign(now, standing); now.openness = now.audioClarity = 1; now.blur = now.warmVeil = 0; } // exactly, with no rounding left over
    frame.active = this.active;
    frame.completed = this.completed;
    frame.eyesClear = this.eyesClear;
    frame.elapsedS = this.elapsedS;
    frame.phase = this.completed ? 'done' : !this.started ? 'rest' : this._settle ? 'settle' : this.reducedMotion ? 'focus' : (PHASES.find(([until]) => this.elapsedS < until) ?? PHASES.at(-1))[1];
    const { pose, visual } = frame;
    for (const key of ['x', 'y', 'z', 'yaw', 'pitch', 'roll']) pose[key] = now[key];
    visual.openness = now.openness;
    visual.blur = now.blur;
    visual.warmVeil = now.warmVeil;
    frame.audioClarity = now.audioClarity;
  }
}

export const createAwakeningIntro = (options) => new AwakeningIntro(options);
