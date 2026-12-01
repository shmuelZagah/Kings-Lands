/**
 * Keeps imported animations light: only the keys that matter survive.
 *
 * Per channel (rotation / position) a key is kept only if removing it would visibly change the motion
 * (Ramer–Douglas–Peucker against the linear/slerp interpolation the sampler uses):
 *   - a channel that never moves gets no keys at all;
 *   - a hold ("same value for a long time, then it moves") keeps just the first and last frame of the hold;
 *   - a steady move keeps just its ends, a change of speed or direction keeps the key at the turning point.
 * THREE-free (pure maths) so it can be unit tested.
 */
import { quatSlerp } from '../studio/rotationMath.js';

const angleDeg = (a, b) => {
  const d = Math.min(1, Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]));
  return (2 * Math.acos(d) * 180) / Math.PI;
};
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** Indices (into `items`) to keep. `err(item, a, b, u)` = deviation of item from the a→b interpolation at fraction u. */
function rdp(items, err, tol) {
  const n = items.length;
  if (n <= 2) return items.map((_, i) => i);
  const keep = new Set([0, n - 1]);
  const stack = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let worst = -1, worstErr = tol;
    const span = items[b].t - items[a].t || 1;
    for (let i = a + 1; i < b; i++) {
      const e = err(items[i], items[a], items[b], (items[i].t - items[a].t) / span);
      if (e > worstErr) { worstErr = e; worst = i; }
    }
    if (worst >= 0) { keep.add(worst); stack.push([a, worst], [worst, b]); }
  }
  return [...keep].sort((x, y) => x - y);
}

const rotErr = (k, a, b, u) => angleDeg(k.q, quatSlerp(a.q, b.q, u));
const posErr = (k, a, b, u) => dist(k.pos, [a.pos[0] + (b.pos[0] - a.pos[0]) * u, a.pos[1] + (b.pos[1] - a.pos[1]) * u, a.pos[2] + (b.pos[2] - a.pos[2]) * u]);

/**
 * @param {Array<{t:number,q:number[],pos:number[],rotKey?:boolean,posKey?:boolean}>} track
 * @returns the reduced track ([] when nothing moves)
 */
export function simplifyTrack(track, { rotTolDeg = 1.5, posTolM = 0.008, restTolDeg = 0.3, restTolM = 0.0015 } = {}) {
  const rotItems = track.filter((k) => k.rotKey !== false);
  const posItems = track.filter((k) => k.posKey === true);
  const keepRot = new Set();
  const keepPos = new Set();

  if (rotItems.length) {
    const moves = rotItems.some((k) => angleDeg(k.q, [0, 0, 0, 1]) > restTolDeg);
    if (moves) rdp(rotItems, rotErr, rotTolDeg).forEach((i) => keepRot.add(rotItems[i]));
  }
  if (posItems.length) {
    const moves = posItems.some((k) => Math.hypot(k.pos[0], k.pos[1], k.pos[2]) > restTolM);
    if (moves) rdp(posItems, posErr, posTolM).forEach((i) => keepPos.add(posItems[i]));
  }

  const out = [];
  for (const k of track) {
    const r = keepRot.has(k), p = keepPos.has(k);
    if (!r && !p) continue;
    out.push({ ...k, rotKey: r, posKey: p });
  }
  return out;
}
