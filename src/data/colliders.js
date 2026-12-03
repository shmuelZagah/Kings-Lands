/**
 * Hitboxes ("colliders") of an object. Pure data + maths, no DOM / Three.js, so the editor, the lab and the simulation share it.
 *
 * An object (map prop, building) owns a list of colliders in ITS OWN space (metres, y up, origin = where it stands on the ground):
 *   { id, name, shape: 'box' | 'circle', pos: [x, y, z], size: [w, h, d], rotY, rotX, rotZ, enabled }
 *   - pos is the centre of the shape; size is the full extent (a circle uses size[0] as its diameter and size[2] mirrors it)
 *   - rotY (radians) turns the shape on the ground; rotX / rotZ tilt a BOX (a leaning wall, a ramp, a curved floor). Euler order YXZ like
 *     three.js, so lab, editor overlay and simulation agree. Circles stay upright.
 *   - a lying box on top of a gate is simply a box whose bottom is above head height: height decides what it blocks.
 *
 * A placed object turns its colliders into world footprints with colliderWorldFootprint(): position, yaw and scale of the placement.
 * A ground body (a soldier) is blocked by a footprint when the footprint's vertical span overlaps the body's span
 * [groundY, groundY + height]; so a lintel above the head never blocks, but a box that hangs just above a slope still does.
 */

export const COLLIDER_SHAPES = Object.freeze(['box', 'circle']);
export const MAX_COLLIDERS = 24;
export const MIN_COLLIDER_SIZE = 0.05;
/** Height of a ground unit's body in metres (what a collider has to overlap to block it). */
export const GROUND_BODY_HEIGHT = 2;

const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
const vec3 = (v, d) => (Array.isArray(v) && v.length === 3 ? v.map((n, i) => num(n, d[i])) : [...d]);

/** A new collider with sane defaults (a 2 m box standing on the ground); `over` wins. Id is unique among `existing`. */
export function newCollider(shape = 'box', over = {}, existing = []) {
  const kind = COLLIDER_SHAPES.includes(shape) ? shape : 'box';
  const taken = new Set((existing || []).map((c) => c.id));
  const base = over.id || kind;
  let id = base;
  for (let i = 2; taken.has(id); i++) id = `${base}_${i}`;
  const size = vec3(over.size, [2, 2, 2]).map((n) => Math.max(MIN_COLLIDER_SIZE, n));
  if (kind === 'circle') size[2] = size[0];
  return {
    id,
    name: over.name || id,
    shape: kind,
    enabled: over.enabled !== false,
    pos: vec3(over.pos, [0, size[1] / 2, 0]),
    size,
    rotY: num(over.rotY, 0),
    rotX: kind === 'circle' ? 0 : num(over.rotX, 0),
    rotZ: kind === 'circle' ? 0 : num(over.rotZ, 0)
  };
}

/** Sanitises a stored list (unknown shape -> box, bad numbers -> defaults, duplicate ids renamed, capped). Never throws. */
export function normalizeColliders(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const raw of list.slice(0, MAX_COLLIDERS)) {
    if (!raw || typeof raw !== 'object') continue;
    out.push(newCollider(raw.shape, raw, out));
  }
  return out;
}

export function hasColliders(list) {
  return Array.isArray(list) && list.some((c) => c && c.enabled !== false);
}

/**
 * Footprint of a collider for an object placed in the world.
 * placement: { x, z, rotY = 0, scale = 1, baseY = 0 }   (baseY = height of the object's origin above sea level)
 * Returns { shape, cx, cz, hx, hz, yaw, rotX, rotZ, minY, maxY } — minY / maxY = vertical span (bounding span when tilted); hx / hz are half extents along the footprint's own axes (circle: both = radius).
 */
export function colliderWorldFootprint(c, placement = {}) {
  const s = Math.max(0.01, num(placement.scale, 1));
  const k = Array.isArray(placement.scaleXYZ) ? placement.scaleXYZ : [1, 1, 1];
  const sx = s * Math.max(0.01, num(k[0], 1));
  const sy = s * Math.max(0.01, num(k[1], 1));
  const sz = s * Math.max(0.01, num(k[2], 1));
  const rot = num(placement.rotY, 0);
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  const [px, py, pz] = c.pos;
  const cx = num(placement.x, 0) + (px * sx * cos + pz * sz * sin);
  const cz = num(placement.z, 0) + (-px * sx * sin + pz * sz * cos);
  const rx = c.rotX || 0;
  const rz = c.rotZ || 0;
  // vertical half extent of a (possibly tilted) box: |row y of Rx*Rz| . half sizes
  const halfH = c.shape === 'circle' || (!rx && !rz)
    ? (c.size[1] / 2) * sy
    : (Math.abs(Math.cos(rx) * Math.sin(rz)) * c.size[0] / 2 + Math.abs(Math.cos(rx) * Math.cos(rz)) * c.size[1] / 2 + Math.abs(Math.sin(rx)) * c.size[2] / 2) * sy;
  const baseY = num(placement.baseY, 0);
  return {
    shape: c.shape,
    cx,
    cz,
    hx: c.shape === 'circle' ? (c.size[0] / 2) * Math.max(sx, sz) : (c.size[0] / 2) * sx,
    hz: (c.shape === 'circle' ? (c.size[0] / 2) * Math.max(sx, sz) : (c.size[2] / 2) * sz),
    yaw: rot + c.rotY,
    rotX: rx,
    rotZ: rz,
    minY: baseY + py * sy - halfH,
    maxY: baseY + py * sy + halfH
  };
}

/** Does this footprint stand in the way of a ground body whose feet are at groundY? (vertical overlap with [groundY, groundY + height]) */
export function footprintBlocksBody(fp, groundY, height = GROUND_BODY_HEIGHT) {
  return fp.maxY > groundY && fp.minY < groundY + height;
}

/** Is the point (x, z) inside the footprint, grown by `radius` (a body with a radius)? */
export function footprintContainsPoint(fp, x, z, radius = 0) {
  const dx = x - fp.cx;
  const dz = z - fp.cz;
  if (fp.shape === 'circle') return Math.hypot(dx, dz) <= fp.hx + radius;
  const cos = Math.cos(fp.yaw);
  const sin = Math.sin(fp.yaw);
  const lx = dx * cos - dz * sin;     // into the box's own axes
  const lz = dx * sin + dz * cos;
  return Math.abs(lx) <= fp.hx + radius && Math.abs(lz) <= fp.hz + radius;
}

/** All blocking footprints of a placed object for a body standing at groundY. */
export function blockingFootprints(colliders, placement, groundY, height = GROUND_BODY_HEIGHT) {
  const out = [];
  for (const c of colliders || []) {
    if (c.enabled === false) continue;
    const fp = colliderWorldFootprint(c, placement);
    if (footprintBlocksBody(fp, groundY, height)) out.push(fp);
  }
  return out;
}

/** Mirror a collider across the object's X = 0 plane (a gate's second pillar). */
export function mirrorColliderX(c, existing = []) {
  return newCollider(c.shape, { ...c, id: `${c.id}_mirror`, name: `${c.name} (mirror)`, pos: [-c.pos[0], c.pos[1], c.pos[2]], rotY: -c.rotY, rotX: c.rotX, rotZ: -c.rotZ }, existing);
}
