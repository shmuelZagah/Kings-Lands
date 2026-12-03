/**
 * Group edit of keyframes (pure maths, THREE-free): move / rotate every selected key by the same amount, with optional
 * soft edges (the first / last N keys of each run get a growing share) so a raised section blends into the rest.
 *
 * session = createKeyOffsetSession(items)  items: [{ joint, prop: 'pos' | 'rot', key }]   (key = a key object of the track)
 *   session.apply({ pos: [dx, dy, dz] (metres), rotDeg: [rx, ry, rz], fadeIn, fadeOut })   always relative to the ORIGINAL values
 *   session.restore()                                                                      puts the original values back
 */
import { eulerXYZToQuat, quatMultiply, quatNormalize, quatCanonical, quatToEulerXYZ } from './rotationMath.js';

const DEG = Math.PI / 180;

/** Weight (0..1) of the key at `rank` in a run of `count` keys. */
export function edgeWeight(rank, count, fadeIn = 0, fadeOut = 0) {
  let w = 1;
  if (fadeIn > 0 && rank < fadeIn) w = Math.min(w, (rank + 1) / (fadeIn + 1));
  const fromEnd = count - 1 - rank;
  if (fadeOut > 0 && fromEnd < fadeOut) w = Math.min(w, (fromEnd + 1) / (fadeOut + 1));
  return w;
}

export function createKeyOffsetSession(items) {
  const runs = new Map();                       // `${joint}|${prop}` -> items sorted by time
  for (const it of items) {
    const id = `${it.joint}|${it.prop}`;
    if (!runs.has(id)) runs.set(id, []);
    runs.get(id).push({
      ...it,
      pos0: it.key.pos ? [...it.key.pos] : [0, 0, 0],
      rot0: it.key.rot ? [...it.key.rot] : [0, 0, 0],
      q0: Array.isArray(it.key.q) ? [...it.key.q] : null
    });
  }
  for (const list of runs.values()) list.sort((a, b) => a.key.t - b.key.t);

  const restore = () => {
    for (const list of runs.values()) {
      for (const r of list) {
        if (r.prop === 'pos') r.key.pos = [...r.pos0];
        else {
          r.key.rot = [...r.rot0];
          if (r.q0) r.key.q = [...r.q0]; else delete r.key.q;
        }
      }
    }
  };

  const apply = ({ pos = [0, 0, 0], rotDeg = [0, 0, 0], fadeIn = 0, fadeOut = 0 } = {}) => {
    for (const list of runs.values()) {
      list.forEach((r, i) => {
        const w = edgeWeight(i, list.length, fadeIn, fadeOut);
        if (r.prop === 'pos') {
          r.key.pos = [r.pos0[0] + pos[0] * w, r.pos0[1] + pos[1] * w, r.pos0[2] + pos[2] * w];
        } else {
          const delta = eulerXYZToQuat([rotDeg[0] * DEG * w, rotDeg[1] * DEG * w, rotDeg[2] * DEG * w]);
          const base = r.q0 || eulerXYZToQuat(r.rot0);
          const q = quatCanonical(quatNormalize(quatMultiply(delta, base)));
          r.key.q = [q[0], q[1], q[2], q[3]];
          const e = quatToEulerXYZ(q);
          r.key.rot = [e[0], e[1], e[2]];
        }
      });
    }
  };

  return { apply, restore, count: items.length };
}
