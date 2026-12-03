/**
 * Hitbox obstacles for the simulation (fixed point, deterministic). See data/colliders.js for the data side.
 *
 * A footprint is one hitbox of one placed object, already in world fixed-point units:
 *   { circle, cxFx, czFx, hxFx, hzFx, cosFx, sinFx, minYFx, maxYFx, bound }
 *   cosFx / sinFx = the footprint's yaw (world -> local: lx = dx*cos - dz*sin, lz = dx*sin + dz*cos).
 * A tilted box (rotX / rotZ: leaning wall, ramp, curved floor) is a footprint with `tilt: true`: its outline on the ground is the convex hull of the
 * projected corners (poly), and what height it has at one spot is solved from its rotation (verticalSpanAtFx).
 * Ground units are blocked by a footprint only when it overlaps their body in height (footprintBlocksAtFx), so a lintel above a gate
 * never stops anyone. The nav grid is not touched: footprints only push units out and steer them around (like buildings do).
 */
import { ANGLE_MASK, FX_ONE, fxCos, fxHypot, fxSin, mulDiv } from '../../core/fx.js';

export const GROUND_BODY_HEIGHT_FX = (2 * FX_ONE) | 0;
const CELL_FX = (32 * FX_ONE) | 0;
const TAU = Math.PI * 2;

const yawToIdx = (rad) => (Math.round((Number(rad) || 0) / TAU * 1024) & ANGLE_MASK);

/**
 * Footprint of one collider (data/colliders.js shape) for an object standing at (xFx, zFx).
 * placement: { xFx, zFx, yawIdx (0..1023, same turn direction as three.js rotation.y), rotX, rotZ (radians, optional tilt of the placed object), scale (float), baseYFx }
 */
export function footprintFromCollider(c, placement) {
  let sc = Math.max(1, Math.round((Number(placement.scale) || 1) * FX_ONE));
  // optional per-axis stretch (placement.scaleXYZ = multipliers on top of `scale`, object axes). All equal -> plain uniform scale.
  const kk = Array.isArray(placement.scaleXYZ) ? placement.scaleXYZ : null;
  const axisFx = (i) => Math.max(1, Math.round((Number(placement.scale) || 1) * (Number(kk?.[i]) || 1) * FX_ONE));
  const sxFx = kk ? axisFx(0) : sc;
  const syFx = kk ? axisFx(1) : sc;
  const szFx = kk ? axisFx(2) : sc;
  const stretched = !(sxFx === syFx && syFx === szFx);
  if (!stretched) sc = sxFx;
  const pc = fxCos(placement.yawIdx | 0);
  const ps = fxSin(placement.yawIdx | 0);
  const pxFx = Math.round(c.pos[0] * FX_ONE) | 0;
  const pyFx = Math.round(c.pos[1] * FX_ONE) | 0;
  const pzFx = Math.round(c.pos[2] * FX_ONE) | 0;
  const offX = (mulDiv(pxFx, pc, FX_ONE) + mulDiv(pzFx, ps, FX_ONE)) | 0;
  const offZ = (-mulDiv(pxFx, ps, FX_ONE) + mulDiv(pzFx, pc, FX_ONE)) | 0;
  const circle = c.shape === 'circle';
  const placeTilt = Boolean(placement.rotX || placement.rotZ);
  const lxs = mulDiv(pxFx, sxFx, FX_ONE) | 0;   // local offset stretched per axis, then turned by the object's yaw
  const lzs = mulDiv(pzFx, szFx, FX_ONE) | 0;
  const offXs = (mulDiv(lxs, pc, FX_ONE) + mulDiv(lzs, ps, FX_ONE)) | 0;
  const offZs = (-mulDiv(lxs, ps, FX_ONE) + mulDiv(lzs, pc, FX_ONE)) | 0;
  if (placeTilt || (!circle && (c.rotX || c.rotZ))) return tiltedFootprint(c, placement, sc, pxFx, pyFx, pzFx, stretched ? [sxFx, syFx, szFx] : null);
  const hxFx = mulDiv(Math.round((c.size[0] / 2) * FX_ONE) | 0, sxFx, FX_ONE) | 0;
  const hzFx = circle ? Math.max(hxFx, mulDiv(Math.round((c.size[0] / 2) * FX_ONE) | 0, szFx, FX_ONE) | 0) : mulDiv(Math.round((c.size[2] / 2) * FX_ONE) | 0, szFx, FX_ONE) | 0;
  const halfHFx = mulDiv(Math.round((c.size[1] / 2) * FX_ONE) | 0, syFx, FX_ONE) | 0;
  const midYFx = ((placement.baseYFx | 0) + mulDiv(pyFx, syFx, FX_ONE)) | 0;
  const yaw = (((placement.yawIdx | 0) + yawToIdx(c.rotY)) & ANGLE_MASK) | 0;
  return {
    circle,
    cxFx: ((placement.xFx | 0) + (stretched ? offXs : mulDiv(offX, sc, FX_ONE))) | 0,
    czFx: ((placement.zFx | 0) + (stretched ? offZs : mulDiv(offZ, sc, FX_ONE))) | 0,
    hxFx,
    hzFx,
    cosFx: fxCos(yaw),
    sinFx: fxSin(yaw),
    minYFx: (midYFx - halfHFx) | 0,
    maxYFx: (midYFx + halfHFx) | 0,
    bound: circle ? hxFx : fxHypot(hxFx, hzFx)
  };
}

const idx = (rad) => yawToIdx(rad);
const cosF = (i) => fxCos(i & ANGLE_MASK) / FX_ONE;
const sinF = (i) => fxSin(i & ANGLE_MASK) / FX_ONE;
const mul3 = (a, b) => {
  const o = new Array(9);
  for (let r = 0; r < 3; r++) for (let k = 0; k < 3; k++) o[r * 3 + k] = a[r * 3] * b[k] + a[r * 3 + 1] * b[3 + k] + a[r * 3 + 2] * b[6 + k];
  return o;
};

/** A box with rotX / rotZ: world matrix R = Ry * Rx * Rz (three.js 'YXZ'). Fields are plain numbers derived from integer sin/cos, so every machine agrees. */
function tiltedFootprint(c, placement, sc, pxFx, pyFx, pzFx, axes = null) {
  const eulerYXZ = (yi, xi, zi) => {
    const cy = cosF(yi), sy = sinF(yi), cx = cosF(xi), sx = sinF(xi), cz = cosF(zi), sz = sinF(zi);
    return mul3(mul3([cy, 0, sy, 0, 1, 0, -sy, 0, cy], [1, 0, 0, 0, cx, -sx, 0, sx, cx]), [cz, -sz, 0, sz, cz, 0, 0, 0, 1]);
  };
  const circle = c.shape === 'circle';
  const Rp = eulerYXZ(placement.yawIdx | 0, idx(placement.rotX), idx(placement.rotZ));            // how the placed object stands
  const Rc = eulerYXZ(idx(c.rotY), circle ? 0 : idx(c.rotX), circle ? 0 : idx(c.rotZ));            // how the hitbox sits inside the object
  const R = mul3(Rp, Rc);
  // hitbox centre: object position + placement rotation applied to the (scaled) local offset
  const [ax0, ay0, az0] = axes || [sc, sc, sc];
  const lpx = axes ? mulDiv(pxFx, ax0, FX_ONE) | 0 : pxFx;     // stretched placement: scale the local offset per axis first
  const lpy = axes ? mulDiv(pyFx, ay0, FX_ONE) | 0 : pyFx;
  const lpz = axes ? mulDiv(pzFx, az0, FX_ONE) | 0 : pzFx;
  const post = axes ? FX_ONE : sc;
  const offX = mulDiv(Math.round(Rp[0] * lpx + Rp[1] * lpy + Rp[2] * lpz) | 0, post, FX_ONE);
  const offY = mulDiv(Math.round(Rp[3] * lpx + Rp[4] * lpy + Rp[5] * lpz) | 0, post, FX_ONE);
  const offZ = mulDiv(Math.round(Rp[6] * lpx + Rp[7] * lpy + Rp[8] * lpz) | 0, post, FX_ONE);
  const hx = mulDiv(Math.round((c.size[0] / 2) * FX_ONE) | 0, ax0, FX_ONE);
  const hy = mulDiv(Math.round((c.size[1] / 2) * FX_ONE) | 0, ay0, FX_ONE);
  const hz = mulDiv(Math.round((c.size[2] / 2) * FX_ONE) | 0, az0, FX_ONE);
  const centreX = ((placement.xFx | 0) + offX) | 0;
  const centreZ = ((placement.zFx | 0) + offZ) | 0;
  const centreY = ((placement.baseYFx | 0) + offY) | 0;
  const pts = [];
  let minY = Infinity;
  let maxY = -Infinity;
  let bound = 0;
  for (const ax of [-1, 1]) for (const ay of [-1, 1]) for (const az of [-1, 1]) {
    const lx = ax * hx, ly = ay * hy, lz = az * hz;
    const wx = Math.round(R[0] * lx + R[1] * ly + R[2] * lz);
    const wy = Math.round(R[3] * lx + R[4] * ly + R[5] * lz);
    const wz = Math.round(R[6] * lx + R[7] * ly + R[8] * lz);
    pts.push([centreX + wx, centreZ + wz]);
    minY = Math.min(minY, centreY + wy);
    maxY = Math.max(maxY, centreY + wy);
    bound = Math.max(bound, Math.hypot(wx, wz));
  }
  return {
    circle: false,   // a circle under a tilted placement becomes a (tilted) square box of its diameter
    tilt: true,
    cxFx: centreX,
    czFx: centreZ,
    cyFx: centreY,
    hxFx: hx,
    hyFx: hy,
    hzFx: hz,
    rinv: [R[0], R[3], R[6], R[1], R[4], R[7], R[2], R[5], R[8]],   // transpose = inverse
    poly: convexHull(pts),
    minYFx: minY | 0,
    maxYFx: maxY | 0,
    bound: Math.ceil(bound)
  };
}

/** Convex hull (counter-clockwise, integer points) of [x, z] pairs. */
function convexHull(points) {
  const p = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [];
  for (const q of p) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop(); lower.push(q); }
  const upper = [];
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop(); upper.push(q); }
  lower.pop(); upper.pop();
  return lower.concat(upper);
}

/** Nearest point of a convex polygon to (x, z): { pxFx, pzFx, inside }. */
function nearestOnPolyFx(poly, x, z) {
  let inside = true;
  let best = Infinity;
  let bx = x;
  let bz = z;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const ex = b[0] - a[0];
    const ez = b[1] - a[1];
    if (ex * (z - a[1]) - ez * (x - a[0]) < 0) inside = false;     // right of a counter-clockwise edge = outside
    const len2 = ex * ex + ez * ez || 1;
    const t = Math.max(0, Math.min(1, ((x - a[0]) * ex + (z - a[1]) * ez) / len2));
    const qx = a[0] + t * ex;
    const qz = a[1] + t * ez;
    const d = (x - qx) * (x - qx) + (z - qz) * (z - qz);
    if (d < best) { best = d; bx = qx; bz = qz; }
  }
  return inside ? { pxFx: x | 0, pzFx: z | 0, inside: true, ex: bx, ez: bz } : { pxFx: Math.round(bx), pzFx: Math.round(bz), inside: false };
}

/** Height range [lo, hi] (fx) the tilted box has above the ground spot (x, z), or null when the vertical line misses it. */
export function verticalSpanAtFx(fp, x, z) {
  const dx = x - fp.cxFx;
  const dz = z - fp.czFx;
  const r = fp.rinv;
  const half = [fp.hxFx, fp.hyFx, fp.hzFx];
  let lo = -Infinity;
  let hi = Infinity;
  for (let i = 0; i < 3; i++) {
    const a = r[i * 3] * dx + r[i * 3 + 2] * dz;       // local coordinate at the box centre height
    const b = r[i * 3 + 1];                            // how it changes per unit of height
    if (Math.abs(b) < 1e-6) { if (Math.abs(a) > half[i]) return null; continue; }
    const t1 = (-half[i] - a) / b;
    const t2 = (half[i] - a) / b;
    lo = Math.max(lo, Math.min(t1, t2));
    hi = Math.min(hi, Math.max(t1, t2));
  }
  if (!(lo <= hi)) return null;
  return [Math.round(fp.cyFx + lo), Math.round(fp.cyFx + hi)];
}

/** Footprints of a whole collider list (disabled ones skipped). */
export function footprintsFromColliders(colliders, placement) {
  const out = [];
  for (const c of colliders || []) if (c && c.enabled !== false) out.push(footprintFromCollider(c, placement));
  return out;
}

/** Does the footprint overlap a ground body whose feet stand at groundYFx? */
export function footprintBlocksFx(fp, groundYFx, bodyHeightFx = GROUND_BODY_HEIGHT_FX) {
  return fp.maxYFx > groundYFx && fp.minYFx < ((groundYFx + bodyHeightFx) | 0);
}

/** Does the footprint stand in the way of a ground body at (x, z) whose feet are at groundYFx? Tilted boxes are asked at the spot of the outline nearest to the body. */
export function footprintBlocksAtFx(fp, xFx, zFx, groundYFx, bodyHeightFx = GROUND_BODY_HEIGHT_FX) {
  if (!footprintBlocksFx(fp, groundYFx, bodyHeightFx)) return false;
  if (!fp.tilt) return true;
  const q = nearestOnPolyFx(fp.poly, xFx, zFx);
  const span = verticalSpanAtFx(fp, q.pxFx, q.pzFx);
  return Boolean(span) && span[1] > groundYFx && span[0] < ((groundYFx + bodyHeightFx) | 0);
}

/** Nearest point of the footprint to (xFx, zFx): { pxFx, pzFx, inside }. */
export function nearestOnFootprintFx(fp, xFx, zFx) {
  if (fp.tilt) { const q = nearestOnPolyFx(fp.poly, xFx, zFx); return { pxFx: q.pxFx, pzFx: q.pzFx, inside: q.inside }; }
  const dx = (xFx - fp.cxFx) | 0;
  const dz = (zFx - fp.czFx) | 0;
  if (fp.circle) {
    const d = fxHypot(dx, dz);
    if (d <= fp.hxFx) return { pxFx: xFx | 0, pzFx: zFx | 0, inside: true };
    return { pxFx: (fp.cxFx + mulDiv(dx, fp.hxFx, d)) | 0, pzFx: (fp.czFx + mulDiv(dz, fp.hxFx, d)) | 0, inside: false };
  }
  const lx = (mulDiv(dx, fp.cosFx, FX_ONE) - mulDiv(dz, fp.sinFx, FX_ONE)) | 0;
  const lz = (mulDiv(dx, fp.sinFx, FX_ONE) + mulDiv(dz, fp.cosFx, FX_ONE)) | 0;
  const nx = Math.max(-fp.hxFx, Math.min(fp.hxFx, lx));
  const nz = Math.max(-fp.hzFx, Math.min(fp.hzFx, lz));
  const inside = nx === lx && nz === lz;
  return { pxFx: (fp.cxFx + mulDiv(nx, fp.cosFx, FX_ONE) + mulDiv(nz, fp.sinFx, FX_ONE)) | 0, pzFx: (fp.czFx - mulDiv(nx, fp.sinFx, FX_ONE) + mulDiv(nz, fp.cosFx, FX_ONE)) | 0, inside };
}

/**
 * Pushes (xFx, zFx) out of the footprint so it keeps `marginFx` from its edge.
 * Returns null when the point is already clear, otherwise { xFx, zFx }.
 */
export function pushOutOfFootprintFx(fp, xFx, zFx, marginFx) {
  if (fp.tilt) {
    const q = nearestOnPolyFx(fp.poly, xFx, zFx);
    // outside the outline: push only when closer than the margin; inside: leave through the nearest edge
    let bx;
    let bz;
    if (q.inside) { const e = nearestEdgePoint(fp.poly, xFx, zFx); bx = e[0]; bz = e[1]; } else { bx = q.pxFx; bz = q.pzFx; }
    const dx = (q.inside ? bx - xFx : xFx - bx) | 0;
    const dz = (q.inside ? bz - zFx : zFx - bz) | 0;
    let d = fxHypot(dx, dz);
    if (!q.inside && d >= marginFx) return null;
    let ux = dx;
    let uz = dz;
    if (d === 0) { ux = (bx - fp.cxFx) | 0; uz = (bz - fp.czFx) | 0; d = Math.max(1, fxHypot(ux, uz)); }
    return { xFx: (Math.round(bx) + mulDiv(ux, marginFx, d)) | 0, zFx: (Math.round(bz) + mulDiv(uz, marginFx, d)) | 0 };
  }
  const dx = (xFx - fp.cxFx) | 0;
  const dz = (zFx - fp.czFx) | 0;
  if (fp.circle) {
    const reach = (fp.hxFx + marginFx) | 0;
    if (Math.abs(dx) >= reach || Math.abs(dz) >= reach) return null;
    let d = fxHypot(dx, dz);
    if (d >= reach) return null;
    let ux = dx;
    let uz = dz;
    if (d === 0) { ux = FX_ONE; uz = 0; d = FX_ONE; }
    return { xFx: (fp.cxFx + mulDiv(ux, reach, d)) | 0, zFx: (fp.czFx + mulDiv(uz, reach, d)) | 0 };
  }
  const lx = (mulDiv(dx, fp.cosFx, FX_ONE) - mulDiv(dz, fp.sinFx, FX_ONE)) | 0;
  const lz = (mulDiv(dx, fp.sinFx, FX_ONE) + mulDiv(dz, fp.cosFx, FX_ONE)) | 0;
  const ex = (fp.hxFx + marginFx) | 0;
  const ez = (fp.hzFx + marginFx) | 0;
  if (Math.abs(lx) >= ex || Math.abs(lz) >= ez) return null;
  let nlx = lx;
  let nlz = lz;
  const cx = Math.max(-fp.hxFx, Math.min(fp.hxFx, lx));
  const cz = Math.max(-fp.hzFx, Math.min(fp.hzFx, lz));
  if (cx === lx && cz === lz) {
    // centre is inside the box: leave through the nearest face
    const penX = (ex - Math.abs(lx)) | 0;
    const penZ = (ez - Math.abs(lz)) | 0;
    if (penX <= penZ) nlx = lx >= 0 ? ex : -ex; else nlz = lz >= 0 ? ez : -ez;
  } else {
    // outside the box but closer than the margin to its edge / corner: push along the edge normal
    const ox = (lx - cx) | 0;
    const oz = (lz - cz) | 0;
    const d = fxHypot(ox, oz);
    if (d >= marginFx) return null;
    if (d === 0) return null;
    nlx = (cx + mulDiv(ox, marginFx, d)) | 0;
    nlz = (cz + mulDiv(oz, marginFx, d)) | 0;
  }
  return {
    xFx: (fp.cxFx + mulDiv(nlx, fp.cosFx, FX_ONE) + mulDiv(nlz, fp.sinFx, FX_ONE)) | 0,
    zFx: (fp.czFx - mulDiv(nlx, fp.sinFx, FX_ONE) + mulDiv(nlz, fp.cosFx, FX_ONE)) | 0
  };
}

function nearestEdgePoint(poly, x, z) {
  let best = Infinity;
  let out = [x, z];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const ex = b[0] - a[0];
    const ez = b[1] - a[1];
    const t = Math.max(0, Math.min(1, ((x - a[0]) * ex + (z - a[1]) * ez) / (ex * ex + ez * ez || 1)));
    const qx = a[0] + t * ex;
    const qz = a[1] + t * ez;
    const d = (x - qx) ** 2 + (z - qz) ** 2;
    if (d < best) { best = d; out = [qx, qz]; }
  }
  return out;
}

/** Is the 3D point inside the footprint (grown by marginFx sideways and up / down)? For cameras and other flyers, so height counts fully. */
export function footprintContainsPointFx(fp, xFx, yFx, zFx, marginFx = 0) {
  if (yFx < fp.minYFx - marginFx || yFx > fp.maxYFx + marginFx) return false;
  if (fp.tilt) {
    if (!nearestOnPolyFx(fp.poly, xFx, zFx).inside) return false;
    const span = verticalSpanAtFx(fp, xFx, zFx);
    return Boolean(span) && yFx >= span[0] - marginFx && yFx <= span[1] + marginFx;
  }
  return pushOutOfFootprintFx(fp, xFx, zFx, marginFx) !== null;
}

/** Footprints of a building's hitboxes (building facing convention: local +Z = facing, three yaw index = 256 - facingDir). */
export function buildingFootprintsOf(colliders, xFx, zFx, yFx, facingDir) {
  if (!colliders || colliders.length === 0) return [];
  return footprintsFromColliders(colliders, { xFx: xFx | 0, zFx: zFx | 0, yawIdx: (256 - (facingDir | 0)) & ANGLE_MASK, scale: 1, baseYFx: yFx | 0 });
}

/** Static footprints of the map (props with hitboxes), bucketed in 32 m cells for cheap queries. */
export class ObstacleField {
  constructor() {
    this.cells = new Map();
    this.count = 0;
    this.list = [];   // every footprint once (cells may hold the same one several times)
  }

  add(fp) {
    const r = (fp.bound + FX_ONE) | 0;
    const x0 = Math.floor((fp.cxFx - r) / CELL_FX);
    const x1 = Math.floor((fp.cxFx + r) / CELL_FX);
    const z0 = Math.floor((fp.czFx - r) / CELL_FX);
    const z1 = Math.floor((fp.czFx + r) / CELL_FX);
    for (let cx = x0; cx <= x1; cx++) {
      for (let cz = z0; cz <= z1; cz++) {
        const key = cx * 100003 + cz;
        let list = this.cells.get(key);
        if (!list) { list = []; this.cells.set(key, list); }
        list.push(fp);
      }
    }
    this.count++;
    this.list.push(fp);
  }

  /** Footprints in the cell of the point (a footprint may appear in several cells; callers only read). */
  near(xFx, zFx) {
    if (this.count === 0) return EMPTY;
    return this.cells.get(Math.floor(xFx / CELL_FX) * 100003 + Math.floor(zFx / CELL_FX)) || EMPTY;
  }
}
const EMPTY = Object.freeze([]);

/** Builds the field from a custom map state: every decorative prop whose type has hitboxes. `sampleGroundFx(xFx, zFx)` gives terrain height. */
export function buildMapObstacleField(mapState, sampleGroundFx) {
  const field = new ObstacleField();
  const table = mapState?.propColliders;
  if (!table || typeof table !== 'object' || !Array.isArray(mapState?.decorativeProps)) return field;
  for (const p of mapState.decorativeProps) {
    const list = table[p?.propType];
    if (!Array.isArray(list) || list.length === 0) continue;
    const xFx = Math.round((Number(p.x) || 0) * FX_ONE) | 0;
    const zFx = Math.round((Number(p.z) || 0) * FX_ONE) | 0;
    const baseYFx = ((sampleGroundFx ? sampleGroundFx(xFx, zFx) : 0) + Math.round((Number(p.yOffset) || 0) * FX_ONE)) | 0;
    for (const fp of footprintsFromColliders(list, { xFx, zFx, yawIdx: yawToIdx(p.rotY), rotX: Number(p.rotX) || 0, rotZ: Number(p.rotZ) || 0, scale: Number(p.scale) || 1, scaleXYZ: Array.isArray(p.scaleXYZ) ? p.scaleXYZ : null, baseYFx })) field.add(fp);
  }
  return field;
}

export const yawIdxFromRadians = yawToIdx;

/**
 * Path-planning data of the hitboxes (walls, fences, mazes), static, computed once at map load. It stores CLEARANCE, not a yes/no, so the
 * same map answers for any body size (a footman passes a gap a troll does not). Tiles are 4 m, so the data lives on tile centres and on the
 * straight segments between neighbouring centres:
 *  - `tiles[i]`: how near the closest blocking footprint is to the tile centre, as a bucket (see GROUND_CLEARANCE_LEVELS_FX).
 *  - `edges[i*4+f]`: the same for the segment from tile i towards EDGE_FORWARD[f] (closest approach along it, sampled every 0.5 m).
 * A value v > 0 means "a footprint comes within LEVELS[v-1] of this point"; 0 = nothing within the largest level. A body of radius r is
 * blocked when v > 0 and LEVELS[v-1] <= r. Same height rule as the physics push-out (a lintel above a gate stays open).
 * Returns { tiles, edges } (Uint8Array each) or null. Flyers must not read it (they test footprints at their own height).
 */
export const GROUND_CLEARANCE_LEVELS_FX = Object.freeze([0, 0.2, 0.4, 0.6, 0.8, 1, 1.25, 1.5, 2, 2.5, 3, 4].map((m) => Math.round(m * FX_ONE)));
/** Extra room (m) added to a unit's body radius when planning, same order as the physics push-out margin. */
export const GROUND_PLAN_EXTRA_FX = Math.round(FX_ONE * 0.2);
export const EDGE_FORWARD = Object.freeze([[1, 0], [0, 1], [1, 1], [-1, 1]]);
export function blockedForRadiusFx(v, rFx) {
  return v > 0 && GROUND_CLEARANCE_LEVELS_FX[v - 1] <= rFx;
}
export function buildGroundBlockMask(field, grid) {
  if (!field || !field.list || field.list.length === 0) return null;
  const L = GROUND_CLEARANCE_LEVELS_FX;
  const maxL = L[L.length - 1];
  const tsz = grid.tileSizeFx | 0;
  const sampleStep = FX_ONE >> 1;
  const total = grid.totalTiles;
  let tiles = null;
  let edges = null;
  /** Smallest level index + 1 within which the footprint lies, or 0. */
  const level = (fp, x, z, gy) => {
    if (!footprintBlocksAtFx(fp, x, z, gy)) return 0;
    if (pushOutOfFootprintFx(fp, x, z, maxL) === null) return 0;
    for (let k = 0; k < L.length; k++) if (pushOutOfFootprintFx(fp, x, z, L[k]) !== null) return k + 1;
    return L.length;
  };
  const better = (cur, v) => (v > 0 && (cur === 0 || v < cur) ? v : cur);
  for (const fp of field.list) {
    const r = (fp.bound + maxL + tsz) | 0;
    const tx0 = Math.max(0, grid.worldFxToTileX((fp.cxFx - r) | 0));
    const tx1 = Math.min(grid.tilesX - 1, grid.worldFxToTileX((fp.cxFx + r) | 0));
    const tz0 = Math.max(0, grid.worldFxToTileZ((fp.czFx - r) | 0));
    const tz1 = Math.min(grid.tilesZ - 1, grid.worldFxToTileZ((fp.czFx + r) | 0));
    for (let tz = tz0; tz <= tz1; tz++) {
      const cz = grid.tileToWorldCenterFxZ(tz);
      for (let tx = tx0; tx <= tx1; tx++) {
        const i = grid.getTileIndex(tx, tz);
        const cx = grid.tileToWorldCenterFxX(tx);
        const gy = grid.heightCacheFx[i] | 0;
        const tv = level(fp, cx, cz, gy);
        if (tv > 0) {
          if (!tiles) tiles = new Uint8Array(total);
          tiles[i] = better(tiles[i], tv);
        }
        for (let f = 0; f < 4; f++) {
          const nx = tx + EDGE_FORWARD[f][0], nz = tz + EDGE_FORWARD[f][1];
          if (nx < 0 || nz < 0 || nx >= grid.tilesX || nz >= grid.tilesZ) continue;
          const ex = grid.tileToWorldCenterFxX(nx), ez = grid.tileToWorldCenterFxZ(nz);
          const len = Math.max(Math.abs(ex - cx), Math.abs(ez - cz));
          const n = Math.max(1, Math.ceil(len / sampleStep));
          let ev = 0;
          for (let k = 0; k <= n; k++) {
            const x = (cx + Math.round(((ex - cx) * k) / n)) | 0;
            const z = (cz + Math.round(((ez - cz) * k) / n)) | 0;
            ev = better(ev, level(fp, x, z, gy));
            if (ev === 1) break;
          }
          if (ev > 0) {
            if (!edges) edges = new Uint8Array(total * 4);
            edges[i * 4 + f] = better(edges[i * 4 + f], ev);
          }
        }
      }
    }
  }
  return tiles || edges ? { tiles, edges } : null;
}
