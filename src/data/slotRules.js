/**
 * Kings Lands — Pure Slot & Tag Rules (src/data/slotRules.js)
 *
 * Shared pure helpers for:
 *  - Building `tags: string[]` and `structurePiece: boolean`
 *  - Host building `slots: SlotDef[]` (`shape: 'circle'` in Phase 1; `'onSpan'` reserved for Phase 2)
 *  - Per-host skin selection (`allowed: [{ buildingId, skinId? }]`)
 *  - Deterministic fixed-point & meter slot placement math
 *  - Cross-reference validation for dataRegistry / healthCheck
 *
 * Zero DOM dependencies, zero sim state mutation.
 */

import { FX_ONE, ANGLE_MASK, mulDiv, fxCos, fxSin, toFx, toFloat } from '../core/fx.js';

export const SLOT_SHAPES = Object.freeze(['circle', 'onSpan']);

export function isStructurePiece(def) {
  return Boolean(def?.structurePiece);
}

export function normalizeTags(tags) {
  if (!Array.isArray(tags)) return [];
  const seen = new Set();
  const out = [];
  for (let i = 0; i < tags.length; i++) {
    const t = typeof tags[i] === 'string' ? tags[i].trim() : '';
    if (!t || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  return out;
}

export function getBuildingTags(def) {
  return normalizeTags(def?.tags);
}

export function hasTag(def, tag) {
  if (!tag || !Array.isArray(def?.tags)) return false;
  const target = String(tag).trim();
  for (let i = 0; i < def.tags.length; i++) {
    if (typeof def.tags[i] === 'string' && def.tags[i].trim() === target) return true;
  }
  return false;
}

export function normalizeSlotAllowedEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const buildingId = typeof entry.buildingId === 'string' ? entry.buildingId.trim() : '';
  if (!buildingId) return null;
  const out = { buildingId };
  if (typeof entry.skinId === 'string') {
    const s = entry.skinId.trim();
    if (s) out.skinId = s;
  }
  return out;
}

export function normalizeSlotDef(slot) {
  if (!slot || typeof slot !== 'object') return null;
  const id = typeof slot.id === 'string' ? slot.id.trim() : '';
  if (!id) return null;
  const shape = slot.shape === 'onSpan' ? 'onSpan' : 'circle';
  const out = {
    id,
    ...(typeof slot.label === 'string' && slot.label.trim() ? { label: slot.label.trim() } : {}),
    shape
  };
  if (shape === 'circle') {
    out.count = Math.max(1, Math.round(Number(slot.count) || 1));
    const rad = Number(slot.radiusMeters);
    out.radiusMeters = Number.isFinite(rad) && rad > 0 ? Math.round(rad * 100) / 100 : 10;
  }
  if (slot.occupiesSegments !== undefined && slot.occupiesSegments !== null) {
    const segs = Math.round(Number(slot.occupiesSegments));
    if (Number.isFinite(segs) && segs >= 1) out.occupiesSegments = segs;
  }
  const seenAllowed = new Set();
  const allowed = [];
  if (Array.isArray(slot.allowed)) {
    for (let i = 0; i < slot.allowed.length; i++) {
      const norm = normalizeSlotAllowedEntry(slot.allowed[i]);
      if (!norm || seenAllowed.has(norm.buildingId)) continue;
      seenAllowed.add(norm.buildingId);
      allowed.push(norm);
    }
  }
  out.allowed = allowed;
  return out;
}

export function normalizeSlots(slots) {
  if (!Array.isArray(slots)) return [];
  const seen = new Set();
  const out = [];
  for (let i = 0; i < slots.length; i++) {
    const norm = normalizeSlotDef(slots[i]);
    if (!norm || seen.has(norm.id)) continue;
    seen.add(norm.id);
    out.push(norm);
  }
  return out;
}

export function getBuildingSlots(def) {
  if (!Array.isArray(def?.slots) || def.slots.length === 0) return [];
  return def.slots.filter((s) => s && typeof s.id === 'string' && s.id.trim());
}

export function getCircleSlots(def) {
  return getBuildingSlots(def).filter((s) => (s.shape || 'circle') === 'circle');
}

export function getSlotDef(def, slotId) {
  if (!slotId || !Array.isArray(def?.slots)) return null;
  return def.slots.find((s) => s && s.id === slotId) || null;
}

export function getAllowedSlotEntry(def, slotId, buildingId) {
  const slot = getSlotDef(def, slotId);
  if (!slot || !Array.isArray(slot.allowed)) return null;
  return slot.allowed.find((a) => a && a.buildingId === buildingId) || null;
}

/**
 * Resolves which skinId should be stored on the built add-on entity:
 *  - `null` -> use default / global active skin for that building type
 *  - `'default'` -> force built-in procedural architecture regardless of active skin
 *  - `<skinId>` -> force that explicit skin from `buildingSkins[buildingId].items`
 */
export function resolveSlotSkinId(allowedEntry) {
  if (!allowedEntry || typeof allowedEntry.skinId !== 'string') return null;
  const s = allowedEntry.skinId.trim();
  return s || null;
}

/**
 * Deterministic fixed-point world position & facing for slot index `0 .. count - 1`
 * on a `'circle'` slot ring around a host building.
 */
export function resolveSlotPositionFx(hostXFx, hostZFx, hostFacingDir, slotDef, slotIndex) {
  const count = Math.max(1, (slotDef?.count | 0) || 1);
  const idx = ((slotIndex | 0) % count + count) % count;
  const baseFacing = hostFacingDir !== null && hostFacingDir !== undefined ? hostFacingDir | 0 : 256;
  const facingOffset = (baseFacing - 256) & ANGLE_MASK;
  const angleIdx = ((((idx * 1024) / count) | 0) + facingOffset) & ANGLE_MASK;
  const radiusMeters = Number(slotDef?.radiusMeters);
  const radiusFx = Math.round((Number.isFinite(radiusMeters) && radiusMeters > 0 ? radiusMeters : 10) * FX_ONE) | 0;
  const xFx = ((hostXFx | 0) + mulDiv(radiusFx, fxCos(angleIdx), FX_ONE)) | 0;
  const zFx = ((hostZFx | 0) + mulDiv(radiusFx, fxSin(angleIdx), FX_ONE)) | 0;
  return { xFx, zFx, facingDir: angleIdx };
}

export function resolveSlotPositionMeters(hostX, hostZ, hostFacingDir, slotDef, slotIndex) {
  const fx = resolveSlotPositionFx(toFx(hostX || 0), toFx(hostZ || 0), hostFacingDir, slotDef, slotIndex);
  return {
    x: toFloat(fx.xFx),
    z: toFloat(fx.zFx),
    facingDir: fx.facingDir
  };
}

/**
 * Enumerates all individual slot positions for a host building def (expanded 0 .. count-1).
 */
export function enumerateHostCircleSlotPositionsFx(hostXFx, hostZFx, hostFacingDir, hostDef) {
  const slots = getCircleSlots(hostDef);
  const out = [];
  for (let i = 0; i < slots.length; i++) {
    const slotDef = slots[i];
    const count = Math.max(1, (slotDef.count | 0) || 1);
    for (let slotIndex = 0; slotIndex < count; slotIndex++) {
      const pos = resolveSlotPositionFx(hostXFx, hostZFx, hostFacingDir, slotDef, slotIndex);
      out.push({
        slotId: slotDef.id,
        slotIndex,
        slotDef,
        ...pos
      });
    }
  }
  return out;
}

/**
 * Validates `tags`, `structurePiece`, and `slots` across all buildings in `buildingsMap`
 * against `buildingSkins`. Returns `Array<{ level, area, message, goto? }>`.
 */
export function validateBuildingSlotsAndTags(buildingsMap = {}, buildingSkins = null) {
  const issues = [];
  const add = (level, message, building) =>
    issues.push({ level, area: 'cross-ref', message, ...(building ? { goto: { building } } : {}) });

  for (const [bid, bDef] of Object.entries(buildingsMap || {})) {
    if (!bDef || typeof bDef !== 'object') continue;

    if (bDef.structurePiece !== undefined && typeof bDef.structurePiece !== 'boolean') {
      add('error', `Building "${bid}": structurePiece must be true or false`, bid);
    }

    if (bDef.tags !== undefined) {
      if (!Array.isArray(bDef.tags)) {
        add('error', `Building "${bid}": tags must be an array of strings`, bid);
      } else {
        const seenTags = new Set();
        for (let i = 0; i < bDef.tags.length; i++) {
          const raw = bDef.tags[i];
          if (typeof raw !== 'string' || !raw.trim()) {
            add('error', `Building "${bid}": tags[${i}] must be a non-empty string`, bid);
            continue;
          }
          const trimmed = raw.trim();
          if (seenTags.has(trimmed)) {
            add('warn', `Building "${bid}": duplicate tag "${trimmed}"`, bid);
          }
          seenTags.add(trimmed);
        }
      }
    }

    if (bDef.slots !== undefined) {
      if (!Array.isArray(bDef.slots)) {
        add('error', `Building "${bid}": slots must be an array`, bid);
        continue;
      }
      const seenSlotIds = new Set();
      for (let sIdx = 0; sIdx < bDef.slots.length; sIdx++) {
        const slot = bDef.slots[sIdx];
        if (!slot || typeof slot !== 'object') {
          add('error', `Building "${bid}": slots[${sIdx}] must be an object`, bid);
          continue;
        }
        const slotId = typeof slot.id === 'string' ? slot.id.trim() : '';
        if (!slotId) {
          add('error', `Building "${bid}": slots[${sIdx}] is missing a valid id`, bid);
        } else if (seenSlotIds.has(slotId)) {
          add('error', `Building "${bid}": duplicate slot id "${slotId}"`, bid);
        } else {
          seenSlotIds.add(slotId);
        }

        const shape = slot.shape;
        if (!SLOT_SHAPES.includes(shape)) {
          add('error', `Building "${bid}" slot "${slotId || sIdx}": unsupported shape "${shape}" (expected circle or onSpan)`, bid);
        }

        if (shape === 'circle') {
          const cnt = Number(slot.count);
          if (!Number.isInteger(cnt) || cnt < 1) {
            add('error', `Building "${bid}" slot "${slotId || sIdx}": circle count must be an integer >= 1`, bid);
          }
          const rad = Number(slot.radiusMeters);
          if (!Number.isFinite(rad) || rad <= 0) {
            add('error', `Building "${bid}" slot "${slotId || sIdx}": radiusMeters must be > 0`, bid);
          }
        }

        if (slot.occupiesSegments !== undefined && slot.occupiesSegments !== null) {
          const segs = Number(slot.occupiesSegments);
          if (!Number.isInteger(segs) || segs < 1) {
            add('error', `Building "${bid}" slot "${slotId || sIdx}": occupiesSegments must be an integer >= 1`, bid);
          }
        }

        if (!Array.isArray(slot.allowed) || slot.allowed.length === 0) {
          add('error', `Building "${bid}" slot "${slotId || sIdx}": allowed list must contain at least one building`, bid);
          continue;
        }

        const seenAllowedIds = new Set();
        for (let aIdx = 0; aIdx < slot.allowed.length; aIdx++) {
          const entry = slot.allowed[aIdx];
          if (!entry || typeof entry !== 'object') {
            add('error', `Building "${bid}" slot "${slotId || sIdx}": allowed[${aIdx}] must be an object`, bid);
            continue;
          }
          const targetId = typeof entry.buildingId === 'string' ? entry.buildingId.trim() : '';
          if (!targetId) {
            add('error', `Building "${bid}" slot "${slotId || sIdx}": allowed[${aIdx}] is missing buildingId`, bid);
            continue;
          }
          if (!buildingsMap[targetId]) {
            add('error', `Building "${bid}" slot "${slotId || sIdx}" references unknown building "${targetId}"`, bid);
            continue;
          }
          if (seenAllowedIds.has(targetId)) {
            add('warn', `Building "${bid}" slot "${slotId || sIdx}": duplicate allowed building "${targetId}"`, bid);
          }
          seenAllowedIds.add(targetId);

          if (entry.skinId !== undefined && entry.skinId !== null && entry.skinId !== '') {
            if (typeof entry.skinId !== 'string') {
              add('error', `Building "${bid}" slot "${slotId || sIdx}": skinId for "${targetId}" must be a string`, bid);
            } else {
              const sid = entry.skinId.trim();
              if (sid && sid !== 'default' && buildingSkins) {
                const skinEntry = buildingSkins[targetId];
                if (!skinEntry?.items?.[sid]) {
                  add('error', `Building "${bid}" slot "${slotId || sIdx}" references unknown skin "${sid}" for building "${targetId}"`, bid);
                }
              }
            }
          }
        }
      }
    }
  }

  return issues;
}
