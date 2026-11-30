/**
 * Hitbox obstacles for the simulation (fixed point, deterministic). See data/colliders.js for the data side.
 *
 * A footprint is one hitbox of one placed object, already in world fixed-point units:
 *   { circle, cxFx, czFx, hxFx, hzFx, cosFx, sinFx, minYFx, maxYFx, bound }
 *   cosFx / sinFx = the footprint's yaw (world -> local: lx = dx*cos - dz*sin, lz = dx*sin + dz*cos).
 * Ground units are blocked by a footprint only when it overlaps their body in height (footprintBlocksFx), so a lintel above a gate
 * never stops anyone. The nav grid is not touched: footprints only push units out and steer them around (like buildings do).
 */
import { ANGLE_MASK, FX_ONE, fxCos, fxHypot, fxSin, mulDiv } from '../../core/fx.js';

export const GROUND_BODY_HEIGHT_FX = (2 * FX_ONE) | 0;
const CELL_FX = (32 * FX_ONE) | 0;
const TAU = Math.PI * 2;

const yawToIdx = (rad) => (Math.round((Number(rad) || 0) / TAU * 1024) & ANGLE_MASK);

/**
 * Footprint of one collider (data/colliders.js shape) for an object standing at (xFx, zFx).
 * placement: { xFx, zFx, yawIdx (0..1023, same turn direction as three.js rotation.y), scale (float), baseYFx }
 */
export function footprintFromCollider(c, placement) {
  const sc = Math.max(1, Math.round((Number(placement.scale) || 1) * FX_ONE));
  const pc = fxCos(placement.yawIdx | 0);
  const ps = fxSin(placement.yawIdx | 0);
  const pxFx = Math.round(c.pos[0] * FX_ONE) | 0;
  const pyFx = Math.round(c.pos[1] * FX_ONE) | 0;
  const pzFx = Math.round(c.pos[2] * FX_ONE) | 0;
  const offX = (mulDiv(pxFx, pc, FX_ONE) + mulDiv(pzFx, ps, FX_ONE)) | 0;
  const offZ = (-mulDiv(pxFx, ps, FX_ONE) + mulDiv(pzFx, pc, FX_ONE)) | 0;
  const circle = c.shape === 'circle';
  const hxFx = mulDiv(Math.round((c.size[0] / 2) * FX_ONE) | 0, sc, FX_ONE) | 0;
  const hzFx = circle ? hxFx : mulDiv(Math.round((c.size[2] / 2) * FX_ONE) | 0, sc, FX_ONE) | 0;
  const halfHFx = mulDiv(Math.round((c.size[1] / 2) * FX_ONE) | 0, sc, FX_ONE) | 0;
  const midYFx = ((placement.baseYFx | 0) + mulDiv(pyFx, sc, FX_ONE)) | 0;
  const yaw = (((placement.yawIdx | 0) + yawToIdx(c.rotY)) & ANGLE_MASK) | 0;
  return {
    circle,
    cxFx: ((placement.xFx | 0) + mulDiv(offX, sc, FX_ONE)) | 0,
    czFx: ((placement.zFx | 0) + mulDiv(offZ, sc, FX_ONE)) | 0,
    hxFx,
    hzFx,
    cosFx: fxCos(yaw),
    sinFx: fxSin(yaw),
    minYFx: (midYFx - halfHFx) | 0,
    maxYFx: (midYFx + halfHFx) | 0,
    bound: circle ? hxFx : fxHypot(hxFx, hzFx)
  };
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

/** Nearest point of the footprint to (xFx, zFx): { pxFx, pzFx, inside }. */
export function nearestOnFootprintFx(fp, xFx, zFx) {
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

/** Static footprints of the map (props with hitboxes), bucketed in 32 m cells for cheap queries. */
export class ObstacleField {
  constructor() {
    this.cells = new Map();
    this.count = 0;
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
    for (const fp of footprintsFromColliders(list, { xFx, zFx, yawIdx: yawToIdx(p.rotY), scale: Number(p.scale) || 1, baseYFx })) field.add(fp);
  }
  return field;
}

export const yawIdxFromRadians = yawToIdx;
