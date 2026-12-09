/**
 * Kings Lands — Pure Partial Buildings & Linear Structure Rules (src/data/linearStructureRules.js)
 *
 * === DATA CONTRACT (P1 / P2 / P3) ===
 * 1. `linearStructures.types[id]` is the single source of truth for every partial building:
 *    - `kind: 'segment' | 'building'`
 *      * `'segment'`: stretched linear piece (fence, wall, bridge). Has `segmentBuildingId`,
 *        `segmentLength`, optional `segmentWidth`, `mode` ('stretch'|'single'), `anchors`,
 *        `walkable`, `maxCrossDepth` (number | null; null = infinite), `segmentBuildingDef`.
 *      * `'building'`: normal-looking building that is only part of a wall/fence/bridge
 *        (wall_gate, wall_tower, stairs_tower, bridge_pillar). Carries `buildingDef` (full
 *        general building schema) and optional `category` (label only).
 * 2. Runtime projection (`projectPartialBuildingsIntoBuildingsMap`):
 *    - `dataRegistry.getBuildings().buildings` (and `assembleBundle`) ALWAYS contains every
 *      partial's building entry by id (`wall_segment`, `wall_gate`, `bridge_pillar`, ...) with
 *      `partialOnly: true` so sim/render/saves work unchanged.
 *    - General Buildings tab filters out entries where `partialOnly === true`. The Worker Build Bar does too
 *      (workers see every non-partial building they have the build traits for: stairs tower, bridge pillar, guard tower...).
 *    - A partial building has no cost / build time / requirement overrides: it uses its own building's values.
 * 3. "Build on myself" (`bDef.partialBases` = array of partial ids):
 *    - If `partial.kind === 'segment'`: player stretches it from the base building and chooses count.
 *    - If `partial.kind === 'building'`: replaces the base building with that partial building.
 * 4. Walkable ground partials (`walkable.layer === 'ground'`):
 *    - `overridesBlockers` is derived automatically as `['water']` (never written by hand).
 *    - `maxCrossDepth`: max water depth / cliff height in meters (`null` = infinite).
 *
 * Original module notes:
 *
 * Shared pure helpers for data-driven linear structures (walls, fences, bridges, future spans):
 *  - Normalization of structure type defs & building accessPoints
 *  - Cross-reference, base/requirement, numeric bound, enum & circular-reference validation
 *  - Deterministic fixed-point stretch & single-piece clamping layout calculation
 *  - Contiguous `onSpan` slot segment matching & building delete-protection queries
 *
 * Zero DOM dependencies, zero Three.js, zero simulation state mutation.
 * Note: `hpScope: 'shared'` is validated and preserved in schema/snapshots while runtime HP
 * operates per individual piece (`perSegment`).
 */

import { FX_ONE, ANGLE_MASK, mulDiv, fxAtan2, fxHypot } from '../core/fx.js';
import { normalizeIdList, canBeBaseOf, getBuildingSlots } from './slotRules.js';

export { canBeBaseOf };

export const PARTIAL_BUILDING_KINDS = Object.freeze(['segment', 'building']);
export const LINEAR_STRUCTURE_MODES = Object.freeze(['stretch', 'single']);
export const LINEAR_HP_SCOPES = Object.freeze(['perSegment', 'shared']);
export const COLLAPSE_WHEN_MODES = Object.freeze(['never', 'anyAnchor', 'allAnchors']);
export const WALKABLE_LAYERS = Object.freeze(['ground', 'wallTop']);
export const ACCESS_POINT_LAYERS = Object.freeze(['wallTop', 'ground']);

export function normalizeAccessPoint(ap) {
  if (!ap || typeof ap !== 'object') return null;
  const g = Array.isArray(ap.ground) && ap.ground.length >= 2 ? ap.ground : [0, 0];
  const t = Array.isArray(ap.top) && ap.top.length >= 2 ? ap.top : [0, 0];
  const gx = Number(g[0]);
  const gz = Number(g[1]);
  const tx = Number(t[0]);
  const tz = Number(t[1]);
  const layer = ap.layer === 'ground' ? 'ground' : 'wallTop';
  return {
    ground: [Number.isFinite(gx) ? Math.round(gx * 100) / 100 : 0, Number.isFinite(gz) ? Math.round(gz * 100) / 100 : 0],
    top: [Number.isFinite(tx) ? Math.round(tx * 100) / 100 : 0, Number.isFinite(tz) ? Math.round(tz * 100) / 100 : 0],
    layer
  };
}

export function normalizeAccessPoints(accessPoints) {
  if (!Array.isArray(accessPoints)) return [];
  const out = [];
  for (let i = 0; i < accessPoints.length; i++) {
    const norm = normalizeAccessPoint(accessPoints[i]);
    if (norm) out.push(norm);
  }
  return out;
}

export function normalizeWalkableConfig(w) {
  if (!w || typeof w !== 'object') return null;
  const layer = w.layer === 'wallTop' ? 'wallTop' : 'ground';
  // Derived automatically: ground walkable structures always cross water/gaps; wallTop does not.
  const overridesBlockers = layer === 'ground' ? ['water'] : [];
  return {
    layer,
    overridesBlockers,
    freeEntryAtEnds: Boolean(w.freeEntryAtEnds)
  };
}

export function normalizeLinearStructureType(raw, fallbackId = '') {
  if (!raw || typeof raw !== 'object') return null;
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : String(fallbackId || '').trim();
  if (!id) return null;
  const kind = raw.kind === 'building' ? 'building' : 'segment';
  if (kind === 'building') {
    const bDefRaw = raw.buildingDef && typeof raw.buildingDef === 'object' ? raw.buildingDef : {};
    const buildingDef = { ...bDefRaw, id, partialOnly: true };
    delete buildingDef.structurePiece;
    const category = typeof raw.category === 'string' && raw.category.trim()
      ? raw.category.trim()
      : (typeof buildingDef.category === 'string' && buildingDef.category.trim() ? buildingDef.category.trim() : '');
    if (category) buildingDef.category = category;
    const label = typeof buildingDef.name === 'string' && buildingDef.name.trim()
      ? buildingDef.name.trim()
      : (typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim() : id);
    const out = {
      id,
      label,
      kind: 'building',
      ...(category ? { category } : {}),
      buildingDef
    };
    const requirements = normalizeIdList(raw.buildRequirements || buildingDef.buildRequirements);
    if (requirements.length) out.buildRequirements = requirements;
    return out;
  }
  const mode = LINEAR_STRUCTURE_MODES.includes(raw.mode) ? raw.mode : 'stretch';
  const stretchToFit = Boolean(raw.stretchToFit);
  // The piece is the building itself: its footprint IS the segment size (no separate length/width to keep in sync).
  const ownDef = raw.segmentBuildingDef && typeof raw.segmentBuildingDef === 'object' ? raw.segmentBuildingDef : null;
  const segLenRaw = Number(ownDef?.footprintLength ?? raw.segmentLength);
  const segmentLength = Number.isFinite(segLenRaw) && segLenRaw > 0 ? Math.round(segLenRaw * 100) / 100 : 5;

  const anchorsRaw = raw.anchors && typeof raw.anchors === 'object' ? raw.anchors : {};
  const maxSpanRaw = Number(anchorsRaw.maxSpan);
  const maxSpan = Number.isFinite(maxSpanRaw) ? Math.round(maxSpanRaw * 100) / 100 : 25;

  const maxLengthRaw = Number(raw.maxLength);
  const maxLength = Number.isFinite(maxLengthRaw) && maxLengthRaw > 0
    ? Math.round(maxLengthRaw * 100) / 100
    : stretchToFit
      ? maxSpan
      : undefined;

  const hpScope = LINEAR_HP_SCOPES.includes(raw.hpScope) ? raw.hpScope : 'perSegment';
  const collapseWhen = COLLAPSE_WHEN_MODES.includes(raw.collapseWhen) ? raw.collapseWhen : 'never';

  const segWidthRaw = Number(ownDef?.footprintWidth ?? raw.segmentWidth);
  const segmentWidth = Number.isFinite(segWidthRaw) && segWidthRaw > 0 ? Math.round(segWidthRaw * 100) / 100 : undefined;
  let maxCrossDepth = null;
  if (raw.maxCrossDepth !== undefined && raw.maxCrossDepth !== null && raw.maxCrossDepth !== '') {
    const mcd = Number(raw.maxCrossDepth);
    if (Number.isFinite(mcd) && mcd > 0) maxCrossDepth = Math.round(mcd * 100) / 100;
  }
  // What a unit stands on is a property of the piece BUILDING (`walkableTop` wall top / `walkableDeck` bridge deck,
  // edited in Add-ons → Walkable Surface, available to every building). The structure's walkable.layer is derived
  // from it, so there is one source of truth; only the span-level extras (free entry, mass, depth) live here.
  const pieceDef = raw.segmentBuildingDef && typeof raw.segmentBuildingDef === 'object' ? raw.segmentBuildingDef : null;
  let walkableNorm = raw.walkable ? normalizeWalkableConfig(raw.walkable) : null;
  if (pieceDef) {
    const layer = pieceDef.walkableTop ? 'wallTop' : pieceDef.walkableDeck ? 'ground' : null;
    walkableNorm = layer ? normalizeWalkableConfig({ ...(raw.walkable || {}), layer }) : null;
  }
  const out = {
    id,
    label: typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim() : id,
    kind: 'segment',
    ...(typeof raw.category === 'string' && raw.category.trim() ? { category: raw.category.trim() } : {}),
    mode,
    stretchToFit,
    ...(maxLength !== undefined ? { maxLength } : {}),
    segmentBuildingId: typeof raw.segmentBuildingId === 'string' ? raw.segmentBuildingId.trim() : '',
    segmentLength,
    ...(segmentWidth !== undefined ? { segmentWidth } : {}),
    hpScope,
    anchors: {
      maxSpan
    },
    collapseWhen,
    walkable: walkableNorm,
    ...(walkableNorm?.layer === 'ground' || raw.maxCrossDepth !== undefined ? { maxCrossDepth } : {})
  };
  if (raw.segmentBuildingDef && typeof raw.segmentBuildingDef === 'object' && out.segmentBuildingId) {
    const segDef = { ...raw.segmentBuildingDef, id: out.segmentBuildingId, partialOnly: true };
    delete segDef.structurePiece;
    out.segmentBuildingDef = segDef;
  }

  // Cost, build time and requirements are the piece building's own (no override on the partial building).
  const requirements = normalizeIdList(ownDef?.buildRequirements || raw.buildRequirements);
  if (requirements.length) out.buildRequirements = requirements;
  const loadRaw = Number(raw.maxUnitMass);
  if (Number.isFinite(loadRaw) && loadRaw > 0) out.maxUnitMass = Math.round(loadRaw);
  return out;
}

export function normalizeLinearStructuresData(data) {
  const src = data && typeof data === 'object' ? data : {};
  const types = {};
  for (const [k, raw] of Object.entries(src.types || {})) {
    const norm = normalizeLinearStructureType(raw, k);
    if (norm) types[norm.id] = norm;
  }
  return {
    version: Number(src.version) || 1,
    types
  };
}


export function projectPartialBuildingsIntoBuildingsMap(linearStructuresData, buildingsMap) {
  if (!linearStructuresData?.types || !buildingsMap || typeof buildingsMap !== 'object') return;
  for (const [tid, st] of Object.entries(linearStructuresData.types)) {
    if (!st || typeof st !== 'object') continue;
    if (st.kind === 'building') {
      const base = st.buildingDef && typeof st.buildingDef === 'object'
        ? st.buildingDef
        : (buildingsMap[tid] || { id: tid, name: st.label || tid });
      const merged = { ...base, id: tid, partialOnly: true };
      delete merged.structurePiece;
      buildingsMap[tid] = merged;
    } else if (st.segmentBuildingId) {
      if (st.segmentBuildingDef && typeof st.segmentBuildingDef === 'object') {
        const merged = { ...st.segmentBuildingDef, id: st.segmentBuildingId, partialOnly: true };
        delete merged.structurePiece;
        buildingsMap[st.segmentBuildingId] = merged;
      } else if (buildingsMap[st.segmentBuildingId]) {
        buildingsMap[st.segmentBuildingId].partialOnly = true;
        delete buildingsMap[st.segmentBuildingId].structurePiece;
      }
    }
  }
}

/** Ids of every building that declares itself a base for partial building `partialId`. */
export function listBaseBuildingIds(partialId, buildingsMap = {}) {
  const out = [];
  for (const [bid, bDef] of Object.entries(buildingsMap || {})) {
    if (canBeBaseOf(bDef, partialId)) out.push(bid);
  }
  return out.sort();
}

/**
 * Detects directed cycles in building slot conversions (`building -> slot.allowed[].buildingId`).
 * Returns array of cycle path strings, e.g. `["a -> b -> a"]`.
 */
export function findSlotCircularReferences(buildingsMap = {}) {
  const state = new Map(); // 0=unvisited, 1=visiting, 2=done
  const cycles = [];
  const stack = [];

  const dfs = (bid) => {
    state.set(bid, 1);
    stack.push(bid);
    const bDef = buildingsMap[bid];
    if (bDef) {
      for (const slot of getBuildingSlots(bDef)) {
        for (const entry of slot?.allowed || []) {
          const targetId = typeof entry?.buildingId === 'string' ? entry.buildingId.trim() : '';
          if (!targetId || !buildingsMap[targetId]) continue;
          const st = state.get(targetId) || 0;
          if (st === 1) {
            const startIdx = stack.indexOf(targetId);
            cycles.push([...stack.slice(startIdx), targetId].join(' -> '));
          } else if (st === 0) {
            dfs(targetId);
          }
        }
      }
    }
    stack.pop();
    state.set(bid, 2);
  };

  for (const bid of Object.keys(buildingsMap || {})) {
    if ((state.get(bid) || 0) === 0) dfs(bid);
  }
  return cycles;
}

/**
 * Finds linear structures or building slots referencing `buildingId` so deleting it can be blocked cleanly.
 */
export function findBuildingUsages(buildingId, buildingsMap = {}, linearStructuresData = null) {
  const target = String(buildingId || '').trim();
  const usages = [];
  if (!target) return usages;

  for (const [sid, st] of Object.entries(linearStructuresData?.types || {})) {
    if (!st) continue;
    if (st.segmentBuildingId === target) {
      usages.push(`Linear Structure "${st.label || sid}" (segment piece)`);
    }
  }

  for (const [hostId, bDef] of Object.entries(buildingsMap || {})) {
    if (!bDef) continue;
    for (const slot of getBuildingSlots(bDef)) {
      if ((slot?.allowed || []).some((a) => a?.buildingId === target)) {
        usages.push(`Building "${bDef.name || hostId}" slots`);
      }
    }
  }

  return usages;
}

/**
 * Validates linearStructures.json and building accessPoints / tag usage / circular references.
 * Returns `Array<{ level: 'error'|'warn'|'info', area: 'cross-ref', message: string, goto?: object }>`.
 */
export function validateLinearStructures(linearStructuresData = null, buildingsMap = {}) {
  const issues = [];
  const add = (level, message, goto = null) =>
    issues.push({ level, area: 'cross-ref', message, ...(goto ? { goto } : {}) });

  const bMap = buildingsMap || {};

  // 1. Validate building accessPoints
  for (const [bid, bDef] of Object.entries(bMap)) {
    if (!bDef || typeof bDef !== 'object') continue;
    if (bDef.accessPoints !== undefined) {
      if (!Array.isArray(bDef.accessPoints)) {
        add('error', `Building "${bid}": accessPoints must be an array`, { building: bid });
      } else {
        for (let i = 0; i < bDef.accessPoints.length; i++) {
          const ap = bDef.accessPoints[i];
          if (!ap || typeof ap !== 'object') {
            add('error', `Building "${bid}": accessPoints[${i}] must be an object`, { building: bid });
            continue;
          }
          const validVec2 = (v) =>
            Array.isArray(v) && v.length === 2 && Number.isFinite(Number(v[0])) && Number.isFinite(Number(v[1]));
          if (!validVec2(ap.ground)) {
            add('error', `Building "${bid}": accessPoints[${i}].ground must be [x, z] numbers`, { building: bid });
          }
          if (!validVec2(ap.top)) {
            add('error', `Building "${bid}": accessPoints[${i}].top must be [x, z] numbers`, { building: bid });
          }
          if (!ACCESS_POINT_LAYERS.includes(ap.layer)) {
            add('error', `Building "${bid}": accessPoints[${i}].layer "${ap.layer}" must be wallTop or ground`, { building: bid });
          }
        }
      }
    }
  }

  // 2. Detect circular references across slots
  for (const cycle of findSlotCircularReferences(bMap)) {
    add('error', `Circular slot replacement reference detected: ${cycle}`);
  }

  if (!linearStructuresData) return issues;
  if (typeof linearStructuresData !== 'object' || !linearStructuresData.types || typeof linearStructuresData.types !== 'object') {
    add('error', 'linearStructures.types must be a map object');
    return issues;
  }

  const typesMap = linearStructuresData.types;
  for (const [tid, st] of Object.entries(typesMap)) {
    if (!st || typeof st !== 'object') {
      add('error', `Linear structure "${tid}" must be an object`);
      continue;
    }
    const goto = { linearStructure: tid };
    if (st.id && st.id !== tid) {
      add('error', `Linear structure "${tid}": id "${st.id}" does not match key "${tid}"`, goto);
    }
    const kind = st.kind === 'building' ? 'building' : 'segment';
    if (st.kind !== undefined && !PARTIAL_BUILDING_KINDS.includes(st.kind)) {
      add('error', `Linear structure "${tid}": kind "${st.kind}" must be segment or building`, goto);
    }
    if (kind === 'building') {
      const bObj = st.buildingDef || bMap[tid];
      if (!bObj || typeof bObj !== 'object') {
        add('error', `Partial building "${tid}": buildingDef is required for kind "building"`, goto);
      }
      continue;
    }
    if (st.maxCrossDepth !== undefined && st.maxCrossDepth !== null) {
      const mcd = Number(st.maxCrossDepth);
      if (!Number.isFinite(mcd) || mcd <= 0) {
        add('error', `Linear structure "${tid}": maxCrossDepth must be null (infinite) or > 0`, goto);
      }
    }
    if (!LINEAR_STRUCTURE_MODES.includes(st.mode)) {
      add('error', `Linear structure "${tid}": mode "${st.mode}" must be stretch or single`, goto);
    }
    if (st.hpScope !== undefined && !LINEAR_HP_SCOPES.includes(st.hpScope)) {
      add('error', `Linear structure "${tid}": hpScope "${st.hpScope}" must be perSegment or shared`, goto);
    }
    if (!COLLAPSE_WHEN_MODES.includes(st.collapseWhen)) {
      add('error', `Linear structure "${tid}": collapseWhen "${st.collapseWhen}" must be never, anyAnchor, or allAnchors`, goto);
    }
    if (st.parentId && st.parentId === tid) {
      add('error', `Linear structure "${tid}": circular self-reference in parentId`, goto);
    }

    const segLen = Number(st.segmentLength);
    if (!Number.isFinite(segLen) || segLen <= 0) {
      add('error', `Linear structure "${tid}": segmentLength must be > 0`, goto);
    }

    const segBid = typeof st.segmentBuildingId === 'string' ? st.segmentBuildingId.trim() : '';
    if (!segBid) {
      add('error', `Linear structure "${tid}": segmentBuildingId is required`, goto);
    } else if (!bMap[segBid]) {
      add('error', `Linear structure "${tid}": unknown segmentBuildingId "${segBid}"`, goto);
    }

    const anchors = st.anchors;
    if (!anchors || typeof anchors !== 'object') {
      add('error', `Linear structure "${tid}": anchors object is required`, goto);
    } else {
      const maxSpan = Number(anchors.maxSpan);
      if (!Number.isFinite(maxSpan) || maxSpan <= 0) {
        add('error', `Linear structure "${tid}": anchors.maxSpan must be > 0`, goto);
      }

      const bases = listBaseBuildingIds(tid, bMap);
      if (bases.length === 0) {
        add('warn', `Partial building "${tid}": no building declares itself a base for it (nothing can start it)`, goto);
      }
    }

    if (st.stretchToFit) {
      const effMax = st.maxLength !== undefined ? Number(st.maxLength) : Number(st.anchors?.maxSpan);
      if (!Number.isFinite(effMax) || effMax <= 0) {
        add('error', `Linear structure "${tid}": maxLength (or maxSpan) must be > 0 when stretchToFit is enabled`, goto);
      }
    }

    if (st.walkable !== null && st.walkable !== undefined) {
      if (typeof st.walkable !== 'object') {
        add('error', `Linear structure "${tid}": walkable must be null or an object`, goto);
      } else {
        if (!WALKABLE_LAYERS.includes(st.walkable.layer)) {
          add('error', `Linear structure "${tid}": walkable.layer "${st.walkable.layer}" must be ground or wallTop`, goto);
        }
        if (st.walkable.layer === 'wallTop' && !st.walkable.freeEntryAtEnds) {
          const hasAccess = listBaseBuildingIds(tid, bMap).some(
            (bid) => Array.isArray(bMap[bid]?.accessPoints) && bMap[bid].accessPoints.length > 0
          );
          if (!hasAccess) {
            add('warn', `Partial building "${tid}": walkable top, but no base building has accessPoints and free entry at the ends is off (unreachable)`, goto);
          }
        }
      }
    }
  }

  // Detect structure-style parentId circular references across types if any type uses inheritsFrom/parentId
  const visiting = new Set();
  const visited = new Set();
  const checkTypeCycle = (tid, path = []) => {
    if (visited.has(tid)) return;
    if (visiting.has(tid)) {
      add('error', `Circular linear structure reference: ${[...path, tid].join(' -> ')}`, { linearStructure: tid });
      return;
    }
    visiting.add(tid);
    const st = typesMap[tid];
    const parentId = st?.parentId || st?.inheritsFrom;
    if (parentId && typesMap[parentId]) {
      checkTypeCycle(parentId, [...path, tid]);
    }
    visiting.delete(tid);
    visited.add(tid);
  };
  for (const tid of Object.keys(typesMap)) checkTypeCycle(tid);

  return issues;
}

/**
 * Piece cost & build time: always the piece building's own values.
 */
export function resolvePieceCostAndTime(_structDef, buildingDef) {
  const cost = {
    coins: buildingDef?.cost?.coins ?? 0,
    wood: buildingDef?.cost?.wood ?? 0,
    stone: buildingDef?.cost?.stone ?? 0,
    iron: buildingDef?.cost?.iron ?? 0
  };
  const buildTimeTicks = Math.max(100, (buildingDef?.buildTimeTicks | 0) || 600);
  return { cost, buildTimeTicks };
}

/**
 * Deterministic fixed-point stretch span layout along the line `(startXFx, startZFx) -> (endXFx, endZFx)`.
 * Places auto-anchors of the start base building type every `maxSpan` meters measured from the last anchor,
 * and fills each sub-span between anchors with `segmentBuildingId` segments.
 *
 * Returns `{ facingDir, totalDistFx, anchorPositionsFx, slots }`:
 *   - `slots`: ordered start -> end sequence of `{ index, role: 'start'|'mid'|'end'|'segment', isAnchor, useExistingAnchorId?, buildingId, xFx, zFx, facingDir, stretchLengthMeters }`
 */
export function computeStretchSpanLayoutFx({
  startXFx,
  startZFx,
  endXFx,
  endZFx,
  structDef,
  buildingsMap = {},
  startAnchorBuildingId = null,
  endAnchorBuildingId = null,
  placeStartAnchor = true,
  placeEndAnchor = true
}) {
  const sx = startXFx | 0;
  const sz = startZFx | 0;
  const ex = endXFx | 0;
  const ez = endZFx | 0;
  const dxFx = (ex - sx) | 0;
  const dzFx = (ez - sz) | 0;
  const totalDistFx = fxHypot(dxFx, dzFx) | 0;
  const facingDir = totalDistFx > 0 ? fxAtan2(dzFx, dxFx) & ANGLE_MASK : 256;

  if (!structDef || totalDistFx < FX_ONE) {
    return { facingDir, totalDistFx, slots: [] };
  }

  const segBid = structDef.segmentBuildingId;
  // The building the structure was started from is the default base for every free end / in-between support.
  const defAnchorBid = startAnchorBuildingId || segBid;
  const startBid = defAnchorBid;
  const endBid = endAnchorBuildingId || defAnchorBid;

  const segDef = buildingsMap[segBid] || {};
  const anchorDef = buildingsMap[defAnchorBid] || {};
  const startDef = buildingsMap[startBid] || anchorDef;
  const endDef = buildingsMap[endBid] || anchorDef;

  const segLenMeters = Math.max(0.5, Number(structDef.segmentLength) || 5);
  const segLenFx = Math.max(Math.round(0.5 * FX_ONE), Math.round(segLenMeters * FX_ONE)) | 0;
  const maxSpanMeters = Math.max(segLenMeters, Number(structDef.anchors?.maxSpan) || 25);
  const maxSpanFx = Math.max(segLenFx, Math.round(maxSpanMeters * FX_ONE)) | 0;

  const midRadiusFx = Math.round((Number(anchorDef.footprintRadiusMeters) || 3) * FX_ONE) | 0;
  const startRadiusFx = Math.round((Number(startDef.footprintRadiusMeters) || 3) * FX_ONE) | 0;
  const endRadiusFx = Math.round((Number(endDef.footprintRadiusMeters) || 3) * FX_ONE) | 0;

  const pointAtS = (sFx) => ({
    xFx: (sx + mulDiv(sFx, dxFx, totalDistFx)) | 0,
    zFx: (sz + mulDiv(sFx, dzFx, totalDistFx)) | 0
  });

  // Collect anchors measured along line from previous anchor every `maxSpanFx`.
  const anchors = [];
  anchors.push({
    sFx: 0,
    radiusFx: startRadiusFx,
    buildingId: startBid,
    anchorRole: 'start',
    existing: !placeStartAnchor
  });

  let lastAnchorSFx = 0;
  const minClearTailFx = Math.max(segLenFx >> 1, (midRadiusFx + endRadiusFx) >> 1);
  while (((totalDistFx - lastAnchorSFx) | 0) > maxSpanFx) {
    const nextSFx = (lastAnchorSFx + maxSpanFx) | 0;
    if (((totalDistFx - nextSFx) | 0) <= minClearTailFx) break;
    anchors.push({
      sFx: nextSFx,
      radiusFx: midRadiusFx,
      buildingId: defAnchorBid,
      anchorRole: 'mid',
      existing: false
    });
    lastAnchorSFx = nextSFx;
  }

  anchors.push({
    sFx: totalDistFx,
    radiusFx: endRadiusFx,
    buildingId: endBid,
    anchorRole: 'end',
    existing: !placeEndAnchor
  });

  const slots = [];
  let idx = 0;

  for (let a = 0; a < anchors.length; a++) {
    const curA = anchors[a];
    if (!curA.existing) {
      const pt = pointAtS(curA.sFx);
      slots.push({
        index: idx++,
        isAnchor: true,
        anchorRole: curA.anchorRole,
        buildingId: curA.buildingId,
        xFx: pt.xFx,
        zFx: pt.zFx,
        facingDir,
        stretchLengthMeters: null
      });
    } else {
      // Reference entry in span tracking for pre-existing start/end anchors
      slots.push({
        index: idx++,
        isAnchor: true,
        anchorRole: curA.anchorRole,
        useExistingAnchor: true,
        buildingId: curA.buildingId,
        xFx: a === 0 ? sx : ex,
        zFx: a === 0 ? sz : ez,
        facingDir,
        stretchLengthMeters: null
      });
    }

    if (a + 1 < anchors.length) {
      const nextA = anchors[a + 1];
      const gapStartFx = (curA.sFx + curA.radiusFx) | 0;
      const gapEndFx = (nextA.sFx - nextA.radiusFx) | 0;
      const gapFx = (gapEndFx - gapStartFx) | 0;
      if (gapFx >= Math.round(segLenFx * 0.45)) {
        const segCount = Math.max(1, Math.round(gapFx / segLenFx));
        const actualSegMeters = Math.round(((gapFx / segCount) / FX_ONE) * 100) / 100;
        for (let k = 0; k < segCount; k++) {
          // Center of k-th segment in gap
          const segCenterSFx = (gapStartFx + mulDiv(gapFx, 2 * k + 1, 2 * segCount)) | 0;
          const pt = pointAtS(segCenterSFx);
          slots.push({
            index: idx++,
            isAnchor: false,
            anchorRole: null,
            buildingId: segBid,
            xFx: pt.xFx,
            zFx: pt.zFx,
            facingDir,
            stretchLengthMeters: Math.abs(actualSegMeters - segLenMeters) > 0.15 ? actualSegMeters : null
          });
        }
      }
    }
  }

  return { facingDir, totalDistFx, slots };
}

/**
 * Deterministic fixed-point layout for `mode: 'single'` (with optional `stretchToFit` clamping).
 * Clamps spanned piece length to `min(dist, maxLength)` when `stretchToFit` is enabled.
 */
export function computeSingleStretchLayoutFx({
  startXFx,
  startZFx,
  endXFx,
  endZFx,
  structDef
}) {
  const sx = startXFx | 0;
  const sz = startZFx | 0;
  const ex = endXFx | 0;
  const ez = endZFx | 0;
  const dxFx = (ex - sx) | 0;
  const dzFx = (ez - sz) | 0;
  const rawDistFx = fxHypot(dxFx, dzFx) | 0;
  const facingDir = rawDistFx > 0 ? fxAtan2(dzFx, dxFx) & ANGLE_MASK : 256;
  const segLenMeters = Math.max(1, Number(structDef?.segmentLength) || 10);
  const maxLenMeters = Number(structDef?.maxLength) > 0
    ? Number(structDef.maxLength)
    : Number(structDef?.anchors?.maxSpan) > 0
      ? Number(structDef.anchors.maxSpan)
      : segLenMeters;
  const maxLenFx = Math.round(maxLenMeters * FX_ONE) | 0;

  if (!structDef?.stretchToFit) {
    const cxFx = rawDistFx > 0 ? ((sx + ex) >> 1) | 0 : sx;
    const czFx = rawDistFx > 0 ? ((sz + ez) >> 1) | 0 : sz;
    return {
      facingDir,
      rawDistFx,
      effectiveDistFx: Math.round(segLenMeters * FX_ONE) | 0,
      clamped: false,
      stretchLengthMeters: segLenMeters,
      endXFx: cxFx,
      endZFx: czFx,
      slots: [
        {
          index: 1,
          isAnchor: false,
          anchorRole: null,
          buildingId: structDef?.segmentBuildingId || '',
          xFx: cxFx,
          zFx: czFx,
          facingDir,
          stretchLengthMeters: segLenMeters
        }
      ]
    };
  }

  const clamped = rawDistFx > maxLenFx;
  const effDistFx = Math.max(FX_ONE, clamped ? maxLenFx : rawDistFx) | 0;
  const effEndXFx = rawDistFx > 0 ? (sx + mulDiv(effDistFx, dxFx, rawDistFx)) | 0 : ex;
  const effEndZFx = rawDistFx > 0 ? (sz + mulDiv(effDistFx, dzFx, rawDistFx)) | 0 : ez;
  const centerXFx = ((sx + effEndXFx) >> 1) | 0;
  const centerZFx = ((sz + effEndZFx) >> 1) | 0;
  const stretchLengthMeters = Math.round((effDistFx / FX_ONE) * 100) / 100;

  return {
    facingDir,
    rawDistFx,
    effectiveDistFx: effDistFx,
    clamped,
    maxLengthMeters: maxLenMeters,
    stretchLengthMeters,
    endXFx: effEndXFx,
    endZFx: effEndZFx,
    slots: [
      {
        index: 1,
        isAnchor: false,
        anchorRole: null,
        buildingId: structDef.segmentBuildingId,
        xFx: centerXFx,
        zFx: centerZFx,
        facingDir,
        stretchLengthMeters
      }
    ]
  };
}

/**
 * Given a span's slots, finds `count = Math.max(1, occupiesSegments | 0)` contiguous segment slots
 * centered around/including `targetSlotIndex` that are non-anchor pieces of matching segment type.
 * Returns `{ ok, slotIndices, centerXFx, centerZFx, facingDir, stretchLengthMeters }` or `{ ok: false, reason }`.
 */
export function resolveContiguousSpanSegmentWindow(
  span,
  targetSlotIndex,
  occupiesSegments = 1,
  activeBuildingsMap = null,
  segmentLength = 5
) {
  if (!span || !Array.isArray(span.slots)) {
    return { ok: false, reason: 'Invalid span' };
  }
  const need = Math.max(1, occupiesSegments | 0);
  const pos = span.slots.findIndex((s) => (s.index | 0) === (targetSlotIndex | 0));
  if (pos < 0) return { ok: false, reason: 'Segment not in span' };
  const targetSlot = span.slots[pos];
  if (targetSlot.isAnchor) return { ok: false, reason: 'Cannot convert an anchor node into an onSpan slot' };

  const isEligibleSlot = (s) => {
    if (!s || s.isAnchor) return false;
    if (String(s.buildingId || '') !== String(targetSlot.buildingId || '')) {
      return false;
    }
    if (activeBuildingsMap) {
      const b = activeBuildingsMap.get(s.entityBuildingId | 0);
      if (!b || b.isDestroyed || b.hp <= 0 || !b.isCompleted) return false;
    }
    return true;
  };

  if (!isEligibleSlot(targetSlot)) {
    return { ok: false, reason: 'Target segment must be completed before conversion' };
  }

  // Deterministic window search starting around target index: try balanced windows favoring current pos first
  let chosen = null;
  for (let startOffset = -Math.floor(need / 2); startOffset <= 0; startOffset++) {
    const startIdx = pos + startOffset;
    const endIdx = startIdx + need - 1;
    if (startIdx < 0 || endIdx >= span.slots.length) continue;
    let valid = true;
    for (let k = startIdx; k <= endIdx; k++) {
      if (!isEligibleSlot(span.slots[k])) {
        valid = false;
        break;
      }
    }
    if (valid) {
      chosen = span.slots.slice(startIdx, endIdx + 1);
      break;
    }
  }

  if (!chosen) {
    // Fallback slide across all windows covering `pos`
    for (let startIdx = Math.max(0, pos - need + 1); startIdx <= pos; startIdx++) {
      const endIdx = startIdx + need - 1;
      if (endIdx >= span.slots.length) continue;
      let valid = true;
      for (let k = startIdx; k <= endIdx; k++) {
        if (!isEligibleSlot(span.slots[k])) {
          valid = false;
          break;
        }
      }
      if (valid) {
        chosen = span.slots.slice(startIdx, endIdx + 1);
        break;
      }
    }
  }

  if (!chosen) {
    return { ok: false, reason: `Needs ${need} contiguous completed segments` };
  }

  let sumX = 0;
  let sumZ = 0;
  for (let i = 0; i < chosen.length; i++) {
    sumX += chosen[i].xFx | 0;
    sumZ += chosen[i].zFx | 0;
  }
  const centerXFx = Math.round(sumX / chosen.length) | 0;
  const centerZFx = Math.round(sumZ / chosen.length) | 0;
  const unitLen = Math.max(1, Number(segmentLength) || 5);
  const stretchLengthMeters = chosen.length > 1
    ? Math.round(
        ((fxHypot((chosen[chosen.length - 1].xFx - chosen[0].xFx) | 0, (chosen[chosen.length - 1].zFx - chosen[0].zFx) | 0) / FX_ONE) + unitLen) * 100
      ) / 100
    : chosen[0].stretchLengthMeters ?? null;

  return {
    ok: true,
    slots: chosen,
    slotIndices: chosen.map((s) => s.index | 0),
    centerXFx,
    centerZFx,
    facingDir: targetSlot.facingDir | 0,
    stretchLengthMeters
  };
}
