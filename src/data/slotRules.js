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

export function isPartialOnly(def) {
  return Boolean(def?.partialOnly ?? def?.structurePiece);
}

export function isStructurePiece(def) {
  return isPartialOnly(def);
}

/** Trimmed, de-duplicated list of ids (strings only). */
export function normalizeIdList(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const t = typeof list[i] === 'string' ? list[i].trim() : '';
    if (!t || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  return out;
}

/**
 * The global list of build traits (labels such as "builder" or "tall_builder"). A building lists the traits it
 * REQUIRES (`buildRequirements`); a unit lists the traits it HAS (`buildTraits`). A unit builds a building when it
 * has every trait that building requires.
 */
export function normalizeBuildTraits(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    const id = typeof raw === 'string' ? raw.trim() : typeof raw?.id === 'string' ? raw.id.trim() : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const name = typeof raw === 'object' && typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : id;
    out.push({ id, name });
  }
  return out;
}

/** True when a unit with `unitTraits` can build something that needs `requirements` (no requirements = anyone). */
export function canBuildWithTraits(unitTraits, requirements) {
  const need = normalizeIdList(requirements);
  if (need.length === 0) return true;
  const have = new Set(normalizeIdList(unitTraits));
  return need.every((t) => have.has(t));
}

/** Partial buildings (fence, wall, bridge...) this building can be the base of. */
export function getPartialBases(def) {
  return normalizeIdList(def?.partialBases);
}

/**
 * Minimum level this building must have before it may be the base of partial `partialId`
 * (`def.partialBaseLevels[partialId]`, default 1). The same rule for segments (stretch from here)
 * and building variants (replace this building).
 */
export function getPartialBaseMinLevel(def, partialId) {
  const lv = Math.round(Number(def?.partialBaseLevels?.[partialId]));
  return Number.isFinite(lv) && lv > 1 ? lv : 1;
}

/** True when `def` declares itself a base for partial building `partialId`. */
export function canBeBaseOf(def, partialId) {
  if (!partialId) return false;
  return getPartialBases(def).includes(String(partialId).trim());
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
  if (entry.occupiesSegments !== undefined && entry.occupiesSegments !== null) {
    const segs = Math.round(Number(entry.occupiesSegments));
    if (Number.isFinite(segs) && segs >= 1) out.occupiesSegments = segs;
  }
  if (entry.minSegmentLevel !== undefined && entry.minSegmentLevel !== null) {
    const lv = Math.round(Number(entry.minSegmentLevel));
    if (Number.isFinite(lv) && lv > 1) out.minSegmentLevel = lv;
  }
  return out;
}

export const SINGLE_SLOT_ID = 'slots';

/**
 * Built-in floor skins of a slot pad: the one definition used by the game renderer and the Animation Lab.
 * Imported floor skins live next to them in the skin list `slotpad:<host type>` (see slotPadSkinKey).
 */
export const BUILTIN_SLOT_PAD_SKINS = Object.freeze([
  { id: 'default', label: 'Default Slate', base: 0x334155, rim: 0xf59e0b },
  { id: 'stone_pad', label: 'Stone Pad', base: 0x64748b, rim: 0xcbd5e1 },
  { id: 'wood_platform', label: 'Wood Platform', base: 0x78350f, rim: 0xd97706 },
  { id: 'marble_pad', label: 'Marble Pad', base: 0xcbd5e1, rim: 0x38bdf8 },
  { id: 'gold_trim', label: 'Gold Trim', base: 0x451a03, rim: 0xfbbf24 }
]);

export const slotPadSkinKey = (hostType) => `slotpad:${hostType}`;
export const getBuiltinSlotPadSkin = (id) => BUILTIN_SLOT_PAD_SKINS.find((k) => k.id === id) || null;

/**
 * Normalizes a building's slots into the single-set form:
 *   { shape:'circle'|'onSpan', count?, radiusMeters?, allowed:[{buildingId, skinId?, occupiesSegments?}] }
 * Legacy array-of-slots data is merged into one set (first slot's shape/count/radius win;
 * a slot-level occupiesSegments is pushed down onto each of its allowed entries).
 * Returns null when there is nothing to build.
 */
export function normalizeSlotSet(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const list = Array.isArray(raw) ? raw : [raw];
  const first = list.find((x) => x && typeof x === 'object');
  if (!first) return null;
  const shape = first.shape === 'onSpan' ? 'onSpan' : 'circle';
  const out = { shape };
  if (typeof first.slotSkinId === 'string' && first.slotSkinId.trim()) out.slotSkinId = first.slotSkinId.trim();
  if (shape === 'circle') {
    out.count = Math.max(1, Math.round(Number(first.count) || 1));
    const rad = Number(first.radiusMeters);
    out.radiusMeters = Number.isFinite(rad) && rad > 0 ? Math.round(rad * 100) / 100 : 10;
  }
  const seen = new Set();
  const allowed = [];
  for (const slot of list) {
    if (!slot || typeof slot !== 'object' || (slot.shape === 'onSpan' ? 'onSpan' : 'circle') !== shape) continue;
    const slotSegs = Math.round(Number(slot.occupiesSegments));
    for (const a of Array.isArray(slot.allowed) ? slot.allowed : []) {
      const norm = normalizeSlotAllowedEntry(a);
      if (!norm || seen.has(norm.buildingId)) continue;
      if (norm.occupiesSegments === undefined && Number.isFinite(slotSegs) && slotSegs > 1) {
        norm.occupiesSegments = slotSegs;
      }
      seen.add(norm.buildingId);
      allowed.push(norm);
    }
  }
  out.allowed = allowed;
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
  const raw = def?.slots;
  if (!raw || typeof raw !== 'object') return [];
  if (Array.isArray(raw)) {
    return raw.filter((s) => s && typeof s.id === 'string' && s.id.trim());
  }
  const set = normalizeSlotSet(raw);
  if (!set || set.allowed.length === 0) return [];
  if (set.shape !== 'onSpan') return [{ id: SINGLE_SLOT_ID, ...set }];
  // onSpan: group by how many segments the occupant replaces (1 -> 'slots', 2 -> 'slots_x2', ...)
  const groups = new Map();
  for (const a of set.allowed) {
    const segs = Math.max(1, a.occupiesSegments | 0 || 1);
    if (!groups.has(segs)) groups.set(segs, []);
    groups.get(segs).push({ buildingId: a.buildingId, ...(a.skinId ? { skinId: a.skinId } : {}) });
  }
  return [...groups.keys()]
    .sort((x, y) => x - y)
    .map((segs) => ({
      id: segs === 1 ? SINGLE_SLOT_ID : `${SINGLE_SLOT_ID}_x${segs}`,
      shape: 'onSpan',
      occupiesSegments: segs,
      allowed: groups.get(segs)
    }));
}

export function getCircleSlots(def) {
  return getBuildingSlots(def).filter((s) => (s.shape || 'circle') === 'circle');
}

export function getSlotDef(def, slotId) {
  if (!slotId) return null;
  return getBuildingSlots(def).find((s) => s.id === slotId) || null;
}

/** Segments an allowed entry occupies on a span (entry value, else slot value, else 1). */
export function slotOccupiedSegments(slotDef, allowedEntry) {
  const v = (allowedEntry?.occupiesSegments | 0) || (slotDef?.occupiesSegments | 0) || 1;
  return Math.max(1, v);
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
 * Validates `partialBases`, `buildRequirements`, `structurePiece`, and `slots` across all buildings in `buildingsMap`
 * against `buildingSkins`. Returns `Array<{ level, area, message, goto? }>`.
 */
export function validateBuildingSlotsAndPartials(buildingsMap = {}, buildingSkins = null) {
  const issues = [];
  const add = (level, message, building) =>
    issues.push({ level, area: 'cross-ref', message, ...(building ? { goto: { building } } : {}) });

  for (const [bid, bDef] of Object.entries(buildingsMap || {})) {
    if (!bDef || typeof bDef !== 'object') continue;

    if (bDef.partialOnly !== undefined && typeof bDef.partialOnly !== 'boolean') {
      add('error', `Building "${bid}": partialOnly must be true or false`, bid);
    }

    for (const field of ['partialBases', 'buildRequirements']) {
      if (bDef[field] === undefined) continue;
      if (!Array.isArray(bDef[field])) {
        add('error', `Building "${bid}": ${field} must be an array of strings`, bid);
        continue;
      }
      const seen = new Set();
      for (let i = 0; i < bDef[field].length; i++) {
        const raw = bDef[field][i];
        if (typeof raw !== 'string' || !raw.trim()) {
          add('error', `Building "${bid}": ${field}[${i}] must be a non-empty string`, bid);
          continue;
        }
        if (seen.has(raw.trim())) add('warn', `Building "${bid}": duplicate ${field} entry "${raw.trim()}"`, bid);
        seen.add(raw.trim());
      }
    }

    if (bDef.slots !== undefined) {
      const slotList = Array.isArray(bDef.slots)
        ? bDef.slots
        : bDef.slots && typeof bDef.slots === 'object'
          ? [{ id: SINGLE_SLOT_ID, ...bDef.slots }]
          : null;
      if (!slotList) {
        add('error', `Building "${bid}": slots must be an object (or legacy array)`, bid);
        continue;
      }
      const seenSlotIds = new Set();
      for (let sIdx = 0; sIdx < slotList.length; sIdx++) {
        const slot = slotList[sIdx];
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
          if (entry.occupiesSegments !== undefined && entry.occupiesSegments !== null) {
            const sg = Number(entry.occupiesSegments);
            if (!Number.isInteger(sg) || sg < 1) {
              add('error', `Building "${bid}" slot "${slotId || sIdx}": occupiesSegments for "${targetId}" must be an integer >= 1`, bid);
            }
          }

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
