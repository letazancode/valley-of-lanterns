import { PACING } from '../config.js';
import { BRIDGE, smooth } from './layout.js';

/**
 * The valley's answer to the visitor's own lantern: [seconds after the release, phase]. For the first five seconds that lantern
 * is alone, because the first launch place wakes at 0.08. The riverside answers next. Then the valley grows only at PACING.waiting, so
 * a visitor who looks round in the alley still meets the middle slope, the pagoda hill and the far bend from the bridge.
 * Two things end that wait: the first plank of the bridge, and PACING.patience for a visitor who never goes there.
 * The times to tune are in config.js. The ones here shape the first seconds.
 */
const RESPONSE = [[0, 0], [4, 0.016], [5.2, 0.08], [12, 0.16], [20, 0.22]];
const PLANK = 0.25; // metres before the first plank that already count as on it
const ALONE = [3.7, 5]; // seconds after the release while the bridge begins to count, so a runner's lantern is alone too

/** A smooth curve through the points that never goes back (Fritsch and Carlson). After the last point it goes on at a steady rate. */
function through(points, rate) {
  const slope = points.slice(1).map(([t, p], i) => (p - points[i][1]) / (t - points[i][0]));
  const bend = points.map((_, i) => (i === 0 ? 0 : i === slope.length ? rate : (2 * slope[i - 1] * slope[i]) / (slope[i - 1] + slope[i])));
  return (t) => {
    const [end, last] = points.at(-1);
    if (t >= end) return Math.min(1, last + rate * (t - end));
    const i = Math.max(0, points.findLastIndex(([from]) => from <= t));
    const [t0, p0] = points[i];
    const [t1, p1] = points[i + 1];
    const h = t1 - t0;
    const u = Math.max(0, t - t0) / h;
    return p0 + (p1 - p0) * u * u * (3 - 2 * u) + h * u * (1 - u) * (bend[i] * (1 - u) - bend[i + 1] * u);
  };
}
const answer = through(RESPONSE, PACING.waiting);
/** Half a straight line and half a smooth step: the first launches come soon, and the end is soft. */
const cue = (seconds) => { const t = Math.min(1, seconds / PACING.cueLength); return (t + smooth(0, 1, t)) / 2; };

const mix = (a, b, share) => a + (b - a) * share;

/** How far each part of the valley has joined in, 0 to 1, at a festival phase. */
export const festivalWaves = (phase) => ({
  waveNearShore: smooth(0.07, 0.24, phase),
  waveRiverbank: smooth(0.1, 0.34, phase),
  waveHillside: smooth(0.3, 0.68, phase),
  wavePagoda: smooth(0.68, 1, phase),
});

/**
 * One value from 0 to 1 for the whole festival: town, lantern river, near lanterns and the warm mist follow it.
 * It waits at 0 in quiet dusk. A lantern that the visitor lets go starts the valley's answer. A visitor who walks past the
 * lantern and steps on the bridge, or who only looks round for a while, gets the evening's own slower start.
 * Either way it grows by itself and never goes back. The ages are walking time multiplied by the pace scale, so at 1 they are real seconds.
 * Only the pace of the phase knows the bridge.
 */
export function createAscent() {
  let releaseAge = null; // seconds since the visitor's first release, in walking time
  let cueAge = null; // seconds since the evening's own cue
  let waited = 0;
  let phase = 0;
  let bridgeAge = null; // seconds since a visitor with a released lantern reached the bridge. A step back does not stop it
  let forced = null;
  let paceScale = PACING.scales[PACING.defaultMode];
  return {
    get phase() { return forced ?? phase; },
    /** A number holds the phase for a picture. null gives it back to the walk, which a picture never changes. */
    set(held) { forced = Number.isFinite(held) ? Math.min(1, Math.max(0, held)) : null; },
    /** How fast the evening goes on from here: 1 is normal, 2 is twice as fast. What has already risen stays. Anything but a finite number changes nothing. */
    setPaceScale(scale) { if (Number.isFinite(scale)) paceScale = Math.min(PACING.maxScale, Math.max(PACING.minScale, scale)); },
    getPaceScale() { return paceScale; },
    /** Call it at each lantern the visitor lets go. Only the first one counts. */
    notifyPlayerRelease() { releaseAge ??= 0; },
    /** mode: quiet, response (the valley answers the visitor), natural (the evening began by itself) or held (a picture). */
    getState() {
      const shown = this.phase;
      const began = cueAge !== null ? 'natural' : releaseAge !== null ? 'response' : 'quiet';
      return { phase: shown, playerReleased: releaseAge !== null, releaseAge, bridgeReached: bridgeAge !== null, ...festivalWaves(shown), mode: forced === null ? began : 'held', paceScale };
    },
    update(dt, player) {
      if (!player?.enabled || player.held) return; // the entry page, the waking and a pause hold the evening still
      const step = dt * paceScale;
      if (releaseAge !== null) {
        const from = answer(releaseAge);
        releaseAge += step;
        if (bridgeAge !== null) bridgeAge += step;
        else if (player.position.z <= BRIDGE.z0 + PLANK) bridgeAge = 0;
        const lingers = smooth(PACING.patience, PACING.patience + PACING.linger[1], releaseAge);
        const crosses = bridgeAge === null ? 0 : smooth(0, PACING.swell, bridgeAge) * smooth(...ALONE, releaseAge);
        const alley = mix(answer(releaseAge) - from, PACING.linger[0] * step, lingers);
        phase += mix(alley, PACING.crescendo * step, crosses);
      }
      if (cueAge !== null) cueAge += step;
      else if (releaseAge === null) {
        waited += step;
        if (player.position.z <= BRIDGE.z0 || waited >= PACING.patience) cueAge = 0;
      }
      phase = Math.min(1, Math.max(phase, cueAge === null ? 0 : cue(cueAge)));
    },
  };
}
