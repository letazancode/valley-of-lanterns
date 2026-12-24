import { RIVER, riverAt } from './layout.js';

const HULL = 0.55; // half a float, its eddies and its push from the wind
const LANE = 0.42; // the share of the half width that a float uses. It matches FloatingToro
const REACH = { upstream: -24, downstream: -92 };

/**
 * A clear channel for the floating lanterns. At each place across the river it finds the open water between rocks, bridge
 * posts and banks, then joins those places into the smoothest line. obstacles: [{ x, z, r }]. Returns { x, z, width, speed }.
 */
export function createToroCourse(obstacles) {
  const stations = [];
  RIVER.forEach((p, i) => {
    const q = RIVER[i + 1];
    if (!q || p.x < REACH.upstream || p.z < REACH.downstream) return;
    const parts = p.half < 6 ? 3 : 1;
    for (let k = 0; k < parts; k++) {
      const t = k / parts;
      const mix = (key) => p[key] + (q[key] - p[key]) * t;
      stations.push({ x: mix('x'), z: mix('z'), tx: mix('tx'), tz: mix('tz'), half: mix('half') });
    }
  });
  const steps = 41;
  const rows = stations.map((s) => Array.from({ length: steps }, (_, k) => {
    const off = ((k / (steps - 1)) * 2 - 1) * s.half * 0.8;
    const [x, z] = [s.x - s.tz * off, s.z + s.tx * off];
    const room = obstacles.reduce((least, o) => Math.min(least, Math.hypot(o.x - x, o.z - z) - o.r), -riverAt(x, z).out);
    return { x, z, off, room, half: s.half };
  }));
  // The cheapest line through every row: wide water is good and a sharp swing is bad.
  let cost = rows[0].map((c) => 6 / Math.max(0.05, c.room - 0.3));
  const back = [];
  for (let i = 1; i < rows.length; i++) {
    const from = [];
    cost = rows[i].map((c, k) => {
      let [best, at] = [Infinity, 0];
      for (let j = Math.max(0, k - 8); j <= Math.min(steps - 1, k + 8); j++) {
        const total = cost[j] + 5 * (c.off - rows[i - 1][j].off) ** 2;
        if (total < best) { best = total; at = j; }
      }
      from.push(at);
      return best + (c.room < 0.45 ? 400 : 0) + 1 / Math.max(0.05, c.room - 0.3) + 0.02 * c.off ** 2;
    });
    back.push(from);
  }
  let k = cost.indexOf(Math.min(...cost));
  const line = [rows.at(-1)[k]];
  for (let i = rows.length - 1; i > 0; i--) { k = back[i - 1][k]; line.unshift(rows[i - 1][k]); }
  return line.map((c, i) => {
    // The narrowest water just before and after decides the lane, so no float drifts wide into the next rock.
    const room = Math.min(...line.slice(Math.max(0, i - 2), i + 3).map((other) => other.room));
    return { x: c.x, z: c.z, width: 2 * Math.max(0.1, (room - HULL) / LANE), speed: Math.min(0.45, Math.max(0.15, 0.45 * (3.3 / c.half) ** 1.05)) };
  });
}
