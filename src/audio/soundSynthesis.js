/**
 * Sample synthesis for the soundscape. Original work, no recordings.
 * Plain arrays only, so Node tests can measure each sound.
 */
import { random } from '../materials/textureSynthesis.js';

const TAU = Math.PI * 2;
export const SURFACES = ['gravel', 'stone', 'wood', 'earth'];
export const FOOTSTEP_VARIATIONS = 6;

/** colour: 'white', 'pink' or 'brown'. The end fades into the start, so a loop has no click. */
export function loopNoise(rate, seconds, colour, seed) {
  const next = random(seed);
  const fade = Math.floor(rate * 0.25);
  const n = Math.floor(rate * seconds);
  const raw = new Float32Array(n + fade);
  let b0 = 0, b1 = 0, b2 = 0, brown = 0;
  for (let i = 0; i < raw.length; i++) {
    const white = next() * 2 - 1;
    if (colour === 'pink') {
      b0 = 0.99765 * b0 + white * 0.099046;
      b1 = 0.963 * b1 + white * 0.2965164;
      b2 = 0.57 * b2 + white * 1.0526913;
      raw[i] = (b0 + b1 + b2 + white * 0.1848) * 0.2;
    } else if (colour === 'brown') {
      brown = (brown + 0.02 * white) / 1.02;
      raw[i] = brown * 3.2;
    } else raw[i] = white * 0.5;
  }
  const out = raw.slice(0, n);
  for (let i = 0; i < fade; i++) {
    const t = (i / fade) * Math.PI * 0.5;
    out[i] = raw[i] * Math.sin(t) + raw[n + i] * Math.cos(t);
  }
  return out;
}

function burst(out, rate, next, { at, length, gain, low, high, attack = 0.0006 }) {
  const start = Math.floor(at * rate);
  const n = Math.floor(length * rate * 5);
  const a = 1 - Math.exp((-TAU * high) / rate);
  const b = 1 - Math.exp((-TAU * low) / rate);
  let lp = 0;
  let hp = 0;
  for (let i = 0; i < n && start + i < out.length; i++) {
    lp += ((next() * 2 - 1) - lp) * a;
    hp += (lp - hp) * b;
    const t = i / rate;
    out[start + i] += (lp - hp) * gain * Math.min(1, t / attack) * Math.exp(-t / length);
  }
}

function tone(out, rate, { at, frequency, decay, gain, phase = 0, drop = 0 }) {
  const start = Math.floor(at * rate);
  let angle = phase;
  for (let i = 0; start + i < out.length; i++) {
    const t = i / rate;
    const level = Math.exp(-t / decay);
    if (level < 0.0005) break;
    angle += (TAU * frequency * (1 + drop * Math.exp(-t / 0.012))) / rate;
    out[start + i] += Math.sin(angle) * level * gain * Math.min(1, t / 0.0012);
  }
}

/** One footfall: the heel, then the sole. Every variation has its own timing, pitch and debris. */
export function footstep(rate, surface, variation) {
  const next = random(9176 + SURFACES.indexOf(surface) * 977 + variation * 131);
  const out = new Float32Array(Math.floor(rate * (surface === 'wood' ? 0.75 : 0.5)));
  const vary = (value, amount) => value * (1 + (next() * 2 - 1) * amount);
  const toe = vary(0.095, 0.22);
  if (surface === 'gravel') {
    burst(out, rate, next, { at: 0, length: 0.03, gain: 0.8, low: 60, high: 420, attack: 0.004 });
    const stones = 34 + Math.floor(next() * 22);
    for (let i = 0; i < stones; i++) {
      const sole = next() < 0.6;
      const at = sole ? toe + next() ** 1.4 * 0.16 : next() ** 1.3 * 0.08;
      const low = vary(850, 0.55);
      burst(out, rate, next, { at, length: vary(0.0055, 0.7), gain: vary(0.55, 0.8), low, high: low * 2.4 });
      if (next() < 0.3) tone(out, rate, { at, frequency: vary(2700, 0.4), decay: 0.004, gain: 0.07 });
    }
  } else if (surface === 'stone') {
    tone(out, rate, { at: 0, frequency: vary(118, 0.2), decay: vary(0.028, 0.25), gain: vary(0.5, 0.3), drop: vary(0.7, 0.4) });
    burst(out, rate, next, { at: 0, length: vary(0.006, 0.3), gain: 1.1, low: vary(900, 0.3), high: 4600 });
    burst(out, rate, next, { at: toe, length: vary(0.013, 0.3), gain: 0.6, low: vary(700, 0.3), high: 3300, attack: 0.003 });
    burst(out, rate, next, { at: toe + 0.02, length: vary(0.05, 0.3), gain: 0.11, low: 1800, high: 6500, attack: 0.02 }); // grit
  } else if (surface === 'wood') {
    // A plank over open air rings at a few low, unrelated pitches.
    const base = vary(104, 0.13);
    [[1, 0.13, 0.62], [1.73, 0.095, 0.42], [2.61, 0.06, 0.26], [4.18, 0.032, 0.15], [6.35, 0.018, 0.09]].forEach(([ratio, decay, gain]) => {
      const frequency = vary(base * ratio, 0.03);
      tone(out, rate, { at: 0, frequency, decay: vary(decay, 0.2), gain: vary(gain, 0.3), drop: 0.12 });
      tone(out, rate, { at: toe, frequency: frequency * 1.02, decay: decay * 0.7, gain: vary(gain * 0.4, 0.4), drop: 0.08 });
    });
    burst(out, rate, next, { at: 0, length: 0.007, gain: 0.55, low: 380, high: 2100 });
    burst(out, rate, next, { at: toe, length: 0.012, gain: 0.3, low: 300, high: 1700, attack: 0.003 });
    if (variation % 3 === 2) { // some boards creak
      const pitch = vary(330, 0.25);
      for (let i = 0; i < 16; i++) tone(out, rate, { at: 0.13 + i * vary(0.0125, 0.2), frequency: pitch * (1 + i * 0.012), decay: 0.006, gain: 0.05 * Math.sin((i / 16) * Math.PI) });
    }
  } else {
    tone(out, rate, { at: 0, frequency: vary(80, 0.24), decay: vary(0.036, 0.3), gain: vary(0.55, 0.3), drop: vary(0.5, 0.5) });
    burst(out, rate, next, { at: 0, length: vary(0.03, 0.3), gain: 1.1, low: 50, high: vary(520, 0.3), attack: 0.005 });
    burst(out, rate, next, { at: toe, length: vary(0.045, 0.3), gain: 0.5, low: 120, high: 900, attack: 0.012 });
    for (let i = 0; i < 9; i++) burst(out, rate, next, { at: 0.02 + next() * 0.2, length: 0.004, gain: vary(0.16, 0.7), low: 2200, high: 6000 }); // leaves
  }
  return normalize(out, 0.7, rate);
}

/** Small irregular pops of a flame, as a loop. */
export function flameCrackle(rate, seconds, seed) {
  const next = random(seed);
  const out = new Float32Array(Math.floor(rate * seconds));
  let at = 0.1;
  while (at < seconds - 0.12) {
    const group = next() < 0.25 ? 4 : 1; // pops come alone or in short runs
    for (let i = 0; i < group; i++) {
      burst(out, rate, next, { at: at + i * (0.01 + next() * 0.03), length: 0.0008 + next() * 0.003, gain: 0.12 + next() ** 3 * 0.9, low: 900 + next() * 1500, high: 5000 + next() * 4000 });
    }
    at += 0.05 - Math.log(1 - next()) * 0.26;
  }
  return normalize(out, 0.6, rate);
}

/** Dry paper: short soft scrapes, as a loop. Wind sets its level. */
export function paperRustle(rate, seconds, seed) {
  const next = random(seed);
  const out = new Float32Array(Math.floor(rate * seconds));
  for (let at = 0.1; at < seconds - 0.7; at += 0.12 + next() * 0.5) {
    burst(out, rate, next, { at, length: 0.03 + next() * 0.07, gain: 0.3 + next() * 0.7, low: 1500 + next() * 1200, high: 4200 + next() * 3500, attack: 0.03 + next() * 0.06 });
  }
  return normalize(out, 0.5, rate);
}

/**
 * A large bronze bonsho, struck by a hung log. Close pairs of partials make the slow swell (unari)
 * that a real temple bell has. The low hum lasts longest.
 */
export function bonsho(rate, seconds = 16) {
  const next = random(4211);
  const out = new Float32Array(Math.floor(rate * seconds));
  const hum = 87;
  // [ratio, beat in Hz, decay in s, gain]
  const partials = [
    [1, 0.42, 6.2, 0.62], [1.98, 0.71, 3.9, 0.5], [2.43, 0.93, 2.6, 0.3], [3.37, 1.3, 1.5, 0.22],
    [4.52, 1.7, 0.85, 0.15], [5.86, 2.3, 0.5, 0.1], [7.4, 3.1, 0.28, 0.07],
  ];
  for (const [ratio, beat, decay, gain] of partials) {
    const frequency = hum * ratio;
    tone(out, rate, { at: 0, frequency, decay, gain, phase: next() * TAU });
    tone(out, rate, { at: 0, frequency: frequency + beat, decay: decay * 0.94, gain: gain * 0.7, phase: next() * TAU });
  }
  burst(out, rate, next, { at: 0, length: 0.03, gain: 0.7, low: 50, high: 420, attack: 0.005 }); // the log
  const soft = Math.floor(rate * 0.009);
  for (let i = 0; i < soft; i++) out[i] *= i / soft;
  const tail = Math.floor(rate * 1.5);
  for (let i = 0; i < tail; i++) out[out.length - 1 - i] *= i / tail;
  return normalize(out, 0.8, rate);
}

/** Valley echo: late, dark and wide. Call once for each ear with its own seed. */
export function valleyImpulse(rate, seconds, seed) {
  const next = random(seed);
  const out = new Float32Array(Math.floor(rate * seconds));
  let lp = 0;
  for (let i = 0; i < out.length; i++) {
    const t = i / rate;
    const a = 1 - Math.exp((-TAU * (2600 * Math.exp(-t * 1.3) + 260)) / rate); // air takes the highs first
    lp += ((next() * 2 - 1) - lp) * a;
    const build = Math.min(1, Math.max(0, t - 0.045) / 0.12);
    out[i] = lp * build * Math.exp(-t * 1.9);
  }
  for (const delay of [0.19, 0.31, 0.52, 0.83]) { // separate ridges answer
    const start = Math.floor((delay + next() * 0.03) * rate);
    for (let i = 0; i < rate * 0.02 && start + i < out.length; i++) out[start + i] *= 2.2;
  }
  return out;
}

function normalize(out, peak, rate) {
  let max = 0;
  for (const value of out) max = Math.max(max, Math.abs(value));
  const fade = Math.floor(rate * 0.01);
  for (let i = 0; i < out.length; i++) out[i] *= (peak / (max || 1)) * Math.min(1, (out.length - 1 - i) / fade);
  return out;
}
