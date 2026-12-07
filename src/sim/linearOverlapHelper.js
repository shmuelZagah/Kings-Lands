import { FX_ONE, fxHypot, mulDiv } from '../core/fx.js';

/**
 * Extends the first and last non-anchor segments between each consecutive anchor pair
 * so they start/end at the center of each adjacent anchor (tower / wall end), eliminating
 * corner and tower-junction gaps in both sim layout and 3D ghost/building placement.
 * Does not modify `src/data/` rules; deterministic fixed-point coordinates.
 */
export function applyAnchorOverlapToLinearSlots(slots, structDef) {
  if (!Array.isArray(slots) || slots.length === 0 || !structDef || structDef.mode === 'single') {
    return slots;
  }

  const anchorIndices = [];
  for (let i = 0; i < slots.length; i++) {
    if (slots[i]?.isAnchor) anchorIndices.push(i);
  }
  if (anchorIndices.length < 2) return slots;

  const segLenFallback = Math.max(0.5, Number(structDef.segmentLength) || 5);
  const out = [];

  for (let a = 0; a < anchorIndices.length; a++) {
    const curIdx = anchorIndices[a];
    const curAnchor = slots[curIdx];
    out.push({ ...curAnchor });

    if (a + 1 >= anchorIndices.length) {
      for (let i = curIdx + 1; i < slots.length; i++) {
        out.push({ ...slots[i] });
      }
      break;
    }

    const nextIdx = anchorIndices[a + 1];
    const nextAnchor = slots[nextIdx];
    const segs = [];
    for (let i = curIdx + 1; i < nextIdx; i++) {
      segs.push({ ...slots[i] });
    }

    const dxFx = ((nextAnchor.xFx | 0) - (curAnchor.xFx | 0)) | 0;
    const dzFx = ((nextAnchor.zFx | 0) - (curAnchor.zFx | 0)) | 0;
    const spanDistFx = fxHypot(dxFx, dzFx) | 0;

    if (spanDistFx > FX_ONE) {
      if (segs.length === 0) {
        if (spanDistFx >= 3 * FX_ONE && structDef.segmentBuildingId) {
          segs.push({
            index: 0,
            isAnchor: false,
            anchorRole: null,
            buildingId: structDef.segmentBuildingId,
            xFx: ((curAnchor.xFx + nextAnchor.xFx) >> 1) | 0,
            zFx: ((curAnchor.zFx + nextAnchor.zFx) >> 1) | 0,
            facingDir: curAnchor.facingDir | 0,
            stretchLengthMeters: Math.round((spanDistFx / FX_ONE) * 100) / 100
          });
        }
      } else if (segs.length === 1) {
        const s0 = segs[0];
        s0.xFx = ((curAnchor.xFx + nextAnchor.xFx) >> 1) | 0;
        s0.zFx = ((curAnchor.zFx + nextAnchor.zFx) >> 1) | 0;
        s0.stretchLengthMeters = Math.round((spanDistFx / FX_ONE) * 100) / 100;
      } else {
        const sFirst = segs[0];
        const origLen0 = Number(sFirst.stretchLengthMeters) > 0 ? Number(sFirst.stretchLengthMeters) : segLenFallback;
        const origLen0Fx = Math.round(origLen0 * FX_ONE) | 0;
        const sCenter0Fx = fxHypot((sFirst.xFx - curAnchor.xFx) | 0, (sFirst.zFx - curAnchor.zFx) | 0) | 0;
        const farSFx = Math.min(spanDistFx, (sCenter0Fx + (origLen0Fx >> 1)) | 0);
        const newCenter0Fx = (farSFx >> 1) | 0;
        sFirst.xFx = (curAnchor.xFx + mulDiv(newCenter0Fx, dxFx, spanDistFx)) | 0;
        sFirst.zFx = (curAnchor.zFx + mulDiv(newCenter0Fx, dzFx, spanDistFx)) | 0;
        sFirst.stretchLengthMeters = Math.round((farSFx / FX_ONE) * 100) / 100;

        const sLast = segs[segs.length - 1];
        const origLenLast = Number(sLast.stretchLengthMeters) > 0 ? Number(sLast.stretchLengthMeters) : segLenFallback;
        const origLenLastFx = Math.round(origLenLast * FX_ONE) | 0;
        const sCenterLastFx = fxHypot((sLast.xFx - curAnchor.xFx) | 0, (sLast.zFx - curAnchor.zFx) | 0) | 0;
        const nearSFx = Math.max(0, (sCenterLastFx - (origLenLastFx >> 1)) | 0);
        const newCenterLastFx = ((nearSFx + spanDistFx) >> 1) | 0;
        sLast.xFx = (curAnchor.xFx + mulDiv(newCenterLastFx, dxFx, spanDistFx)) | 0;
        sLast.zFx = (curAnchor.zFx + mulDiv(newCenterLastFx, dzFx, spanDistFx)) | 0;
        sLast.stretchLengthMeters = Math.round(((spanDistFx - nearSFx) / FX_ONE) * 100) / 100;
      }
    }

    for (let k = 0; k < segs.length; k++) {
      out.push(segs[k]);
    }
  }

  for (let i = 0; i < out.length; i++) {
    out[i].index = i;
  }
  return out;
}
