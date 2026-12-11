/**
 * Kings Lands — Single Game Data Registry (src/data/dataRegistry.js)
 *
 * The ONLY module that reads/writes game data across labs and runtime:
 *   - units (assembled from src/data/races/** + bases/** + shared/**, see src/data/DATA_LAYOUT.md)
 *   - bases (derived dynamically from units data — no hardcoded template lists)
 *   - gear / prefabs (units + heroes prefabs)
 *   - animations (units, buildings, heroes keyframes & procedural clips)
 *   - skins (unit faction/look skins & imported building skins)
 *   - races / factions
 *   - buildings (src/data/shared/buildings.json + buildingVisuals.json + src/data/races/<race>/buildings.json)
 *   - heroes (src/data/races/<race>/heroes.json + shared/heroesMeta.json)
 *
 * Shipped data files under src/data/ are the single source of truth.
 * In dev mode (`vite`), edits commit synchronously in memory and asynchronously persist changed sections
 * via POST /__kings_lands/data. If an endpoint write fails, a compact crash backup is written to
 * localStorage (`kings_lands_unsaved_backup_v1`) and exposed for explicit Restore / Discard (never applied silently).
 * In production / read-only builds, edits remain in memory only and labs display "read-only: cannot save".
 *
 * Every getter returns deep-cloned data (never a mutable shared object).
 * Every save / transaction runs full cross-reference & structural validation (`validateRegistryState`)
 * and rejects invalid references with a clear error message before committing.
 */

import { LEGACY_ABILITY_KEYS, normalizeCategories, normalizeBuildingCategoriesByRace } from './buildingRules.js';
import { hasBuiltinBuildingArchitecture } from './builtinBuildingArchitectures.js';
import { normalizeUpgrades } from './upgradeRules.js';
import { dataHash } from './dataHash.js';
import {
  defaultUnitsVisuals,
  defaultUnitStats,
  defaultBuildingsData,
  defaultBuildingVisuals,
  defaultBuildingSkins,
  defaultHeroesData,
  defaultEngineConfig,
  defaultWeaponTypes,
  defaultLinearStructures
} from './defaults.js';
import { normalizeAccessPoints, normalizeLinearStructuresData, findBuildingUsages, projectPartialBuildingsIntoBuildingsMap } from './linearStructureRules.js';
import { normalizeIdList, normalizeBuildTraits, normalizeSlotSet } from './slotRules.js';
import { sanitizeUnitsData, registerDefaultUnitsVisuals } from '../tools/studio/clipEditing.js';
import { restow, loadoutsOf, MAIN_LOADOUT, weaponTypeOf, resolveWeaponTypeId, migrateWeaponTypeDef, resolveUnitAbilities } from '../tools/studio/weaponRules.js';
import { getEquipmentCombatBase } from '../tools/studio/clipResolver.js';
import { computeCapabilitiesForLoadout } from '../sim/combatCapabilitiesRegistry.js';
import { ensureUnitStatsForVisualUnit, removeUnitAcrossLabs } from '../tools/labSync.js';
import { validateRegistryState } from '../tools/studio/healthCheck.js';
import { buildSimSnapshot } from '../sim/simConfig.js';
import { BASE_ONLY_RACE_IDS } from './dataLayout.js';
import { legacyPartsFromDef } from './buildingParts.js';
import { assetMemoryManager } from './assetMemoryManager.js';
import { attachSkinnedBases } from './skinnedBase.js';

registerDefaultUnitsVisuals(defaultUnitsVisuals);

export const DEV_DATA_ENDPOINT = '/__kings_lands/data';
export const CRASH_BACKUP_STORAGE_KEY = 'kings_lands_unsaved_backup_v1';
export const LEGACY_DRAFT_STORAGE_KEY = 'kings_lands_data_registry_draft_v1';

export const LEGACY_STORAGE_KEYS = Object.freeze({
  DRAFT_V1: LEGACY_DRAFT_STORAGE_KEY,
  STUDIO_DRAFT_V3: 'kings_lands_studio_draft_v3',
  STUDIO_DRAFT_V1: 'kings_lands_studio_draft',
  UNIT_STATS: 'kings_lands_unit_stats_v2',
  BUILDINGS_DATA: 'kings_lands_buildings_data_v2',
  BUILDING_VISUALS: 'kings_lands_building_visuals_v2',
  BUILDING_SKINS: 'kings_lands_building_skins_v1',
  HEROES_DATA: 'kings_lands_heroes_data_v10'
});

// ------------------------------------------------------------------ Base migration exports (folded from baseUnitsMigration.js)

export const DEFAULT_BASE_CHAR_ID = 'human_base_1';
export const LEGACY_BASE_ALIASES = Object.freeze({ human_base: 'human_base_1' });
export const MANAGED_BASE_IDS = Object.freeze(['human_base_1', 'human_base_2', 'mirukenkay_base_2']);
export const RETIRED_UNIT_IDS = Object.freeze([
  'mirukenkay_light',
  'mirukenkay_medium',
  'mirukenkay_heavy',
  'mirukenkay_royal'
]);
export const RETIRED_PREFAB_RE = /^$^/; // nothing is retired any more (the mirukenkay_gb_* armour prefabs are shipped data)

export function resolveBaseCharId(id, fallback = DEFAULT_BASE_CHAR_ID) {
  if (!id) return fallback;
  return LEGACY_BASE_ALIASES[id] || id;
}


/**
 * Fast deep clone for game data. Large mesh arrays (vertices / faces / indices / colors / normals / uvs with >= 32
 * entries) are IMMUTABLE BLOBS: they are shared by reference instead of copied (they are only ever replaced, never
 * edited in place - nothing in the code base mutates them). That makes cloning the 8 MB units data ~10x faster than
 * structuredClone / JSON round-trips while every other value is still copied.
 */
const BLOB_KEYS = new Set(['vertices', 'faces', 'indices', 'colors', 'normals', 'uvs', 'skinIndices', 'skinWeights']);
const BLOB_MIN = 32;

function cloneData(v, key) {
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) {
    if (key !== undefined && v.length >= BLOB_MIN && BLOB_KEYS.has(key)) return v;
    const out = new Array(v.length);
    for (let i = 0; i < v.length; i++) out[i] = cloneData(v[i]);
    return out;
  }
  if (ArrayBuffer.isView(v)) return v;
  const out = {};
  for (const k in v) {
    if (Object.prototype.hasOwnProperty.call(v, k)) out[k] = cloneData(v[k], k);
  }
  return out;
}

function deepClone(obj) {
  if (obj === undefined || obj === null) return obj;
  return cloneData(obj);
}

function stableEqual(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const aa = Array.isArray(a);
  if (aa !== Array.isArray(b)) return false;
  if (aa) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!stableEqual(a[i], b[i])) return false;
    return true;
  }
  let na = 0;
  for (const k in a) {
    if (!Object.prototype.hasOwnProperty.call(a, k)) continue;
    na++;
    if (!stableEqual(a[k], b[k])) return false;
    if (!(k in b)) return false;
  }
  let nb = 0;
  for (const k in b) if (Object.prototype.hasOwnProperty.call(b, k)) nb++;
  return na === nb;
}

function hasMeshShape(node) {
  if (!node || typeof node !== 'object') return false;
  if (Array.isArray(node.meshes) && node.meshes.some((m) => m && (m.shape === 'mesh' || m.shape === 'custom_mesh'))) {
    return true;
  }
  if (node.children && hasMeshShape(node.children)) return true;
  if (node.hierarchy && hasMeshShape(node.hierarchy)) return true;
  for (const [k, c] of Object.entries(node)) {
    if (k === 'meshes' || k === 'children' || k === 'hierarchy' || k === 'pos' || k === 'rot' || k === 'scale') continue;
    if (c && typeof c === 'object' && hasMeshShape(c)) return true;
  }
  return false;
}

// ------------------------------------------------------------------ Immutable Shipped Baselines (captured once at module load)

const BASELINE_UNITS_VISUALS = deepClone(defaultUnitsVisuals);
try {
  sanitizeUnitsData(BASELINE_UNITS_VISUALS);
} catch (_) {}
const BASELINE_UNIT_STATS = deepClone(defaultUnitStats);
const BASELINE_BUILDINGS = deepClone(defaultBuildingsData);
const BASELINE_BUILDING_VISUALS = deepClone(defaultBuildingVisuals);
const BASELINE_HEROES = deepClone(defaultHeroesData);
const BASELINE_BUILDING_SKINS = deepClone(defaultBuildingSkins || BASELINE_UNITS_VISUALS.buildingSkins || {});
const BASELINE_WEAPON_TYPES = deepClone(defaultWeaponTypes);
const BASELINE_LINEAR_STRUCTURES = normalizeLinearStructuresData(deepClone(defaultLinearStructures));

export const FILE_VERSIONS = Object.freeze({
  unitsVisuals: `${BASELINE_UNITS_VISUALS.version ?? '1'}:${dataHash(defaultUnitsVisuals)}`,
  unitStats: `${BASELINE_UNIT_STATS.version ?? '1'}:${dataHash(defaultUnitStats)}`,
  buildings: `${BASELINE_BUILDINGS.version ?? '1'}:${dataHash(defaultBuildingsData)}`,
  buildingVisuals: `${BASELINE_BUILDING_VISUALS.version ?? '1'}:${dataHash(defaultBuildingVisuals)}`,
  heroes: `${BASELINE_HEROES.version ?? '1'}:${dataHash(defaultHeroesData)}`,
  weaponTypes: `${BASELINE_WEAPON_TYPES.version ?? '1'}:${dataHash(defaultWeaponTypes)}`,
  linearStructures: `${BASELINE_LINEAR_STRUCTURES.version ?? '1'}:${dataHash(defaultLinearStructures)}`
});

const LEGACY_SPELL_ID_ALIASES = Object.freeze({
  iron_skin: 'iron_blood',
  cleave_strike: 'shockwave_slam',
  berserk: 'wind_stride',
  arcane_shield: 'self_heal',
  revive_fallen: 'royal_sanctuary'
});

const normalizeSpellId = (spellId) => (spellId ? LEGACY_SPELL_ID_ALIASES[spellId] || spellId : null);

const LEGACY_BUILDING_TOWER_KEYS = [
  'hasBuiltInTurret',
  'turretRangeMeters',
  'turretDamage',
  'turretReloadMinTicks',
  'turretReloadMaxTicks',
  'turretVolleyCount',
  'turretOffset',
  'garrisonElevationRangeBonusMeters',
  'watchtowerLevel',
  'watchtowerX',
  'watchtowerZ',
  'hasWatchtowerSupport'
];
const BASELINE_BUNDLE = {
  unitsVisuals: BASELINE_UNITS_VISUALS,
  unitStats: BASELINE_UNIT_STATS,
  buildings: BASELINE_BUILDINGS,
  buildingVisuals: BASELINE_BUILDING_VISUALS,
  buildingSkins: BASELINE_BUILDING_SKINS,
  heroes: BASELINE_HEROES,
  weaponTypes: BASELINE_WEAPON_TYPES,
  linearStructures: BASELINE_LINEAR_STRUCTURES
};

normalizeAndSyncBundle(BASELINE_BUNDLE, { syncUnitVisualFromStats: true });

// ------------------------------------------------------------------ Normalization & Cross-Sync Helpers

function isBaseUnitEntry(id, uDef) {
  if (!id || !uDef || typeof uDef !== 'object') return false;
  if (uDef.isBuildingEntity || uDef.isHero || uDef.isMount) return false;
  if (uDef.isBaseTemplate === true || uDef.isBaseCharacter === true) return true;
  if (/_base(_\d+)?$/.test(id)) return true;
  if (uDef.importInfo) return true;
  return false;
}

function baseEntryToMeta(id, uDef) {
  const bare = uDef.bare !== undefined ? Boolean(uDef.bare) : Boolean(hasMeshShape(uDef.hierarchy) && !uDef.importInfo);
  const label = uDef.importInfo
    ? `${uDef.displayName || id} (Imported)`
    : (uDef.displayName || id);
  return {
    id,
    race: uDef.race || 'human',
    label,
    bare,
    isImported: Boolean(uDef.importInfo)
  };
}

function sanitizeHeroParameters(h) {
  if (!h || typeof h !== 'object') return;
  h.isHero = true;
  if (h.portraitDataUrl && h.portraitVersion !== 3) {
    delete h.portraitDataUrl;
  }
  if (h.parameters) {
    if (h.parameters.visionRange === undefined) {
      h.parameters.visionRange = h.heroClass === 'archer' ? 120 : h.heroClass === 'wizard' ? 100 : 96;
    }
    if (h.parameters.accuracy === undefined) {
      h.parameters.accuracy = h.heroClass === 'archer' ? 90 : h.heroClass === 'wizard' ? 88 : 85;
    }
    if (h.parameters.trainTimeSec === undefined) h.parameters.trainTimeSec = 10;
    if (h.parameters.reviveBaseTimeSec === undefined) h.parameters.reviveBaseTimeSec = 8;
    if (h.parameters.hpPerLevel === undefined) h.parameters.hpPerLevel = 45;
    if (h.parameters.damagePerLevel === undefined) h.parameters.damagePerLevel = 6;
    if (h.parameters.armorPerLevel === undefined) h.parameters.armorPerLevel = 2;
    if (h.parameters.attackSpeedPctPerLevel === undefined) h.parameters.attackSpeedPctPerLevel = 4;
    if (h.parameters.moveSpeedPctPerLevel === undefined) h.parameters.moveSpeedPctPerLevel = 2;
  }
  if (Array.isArray(h.spellSchedule)) {
    for (let i = 0; i < h.spellSchedule.length; i++) {
      const slot = h.spellSchedule[i];
      if (slot && slot.spellId) slot.spellId = normalizeSpellId(slot.spellId);
    }
  }
}


function hasLegacyTowerConfig(bDef) {
  if (!bDef || typeof bDef !== 'object') return false;
  return Boolean(bDef.hasBuiltInTurret) || (bDef.hasWatchtowerSupport !== false && (bDef.watchtowerLevel | 0) > 0);
}

function cleanLegacyBuildingFields(buildingsObj) {
  if (!buildingsObj || typeof buildingsObj !== 'object') return;
  delete buildingsObj.sharedBuildingWatchtower;
  for (const bDef of Object.values(buildingsObj.buildings || {})) {
    if (!bDef || typeof bDef !== 'object') continue;
    for (const k of LEGACY_BUILDING_TOWER_KEYS) delete bDef[k];
    for (const k of LEGACY_ABILITY_KEYS) delete bDef[k];
  }
}

function normalizeAndSyncBundle(bundle, { syncUnitVisualFromStats = true } = {}) {
  const unitsVisuals = bundle.unitsVisuals;
  const unitStats = bundle.unitStats;
  const buildings = bundle.buildings;
  const buildingVisuals = bundle.buildingVisuals;
  const heroes = bundle.heroes;
  if (!bundle.weaponTypes) bundle.weaponTypes = deepClone(BASELINE_WEAPON_TYPES);
  const weaponTypes = bundle.weaponTypes;
  for (const tDef of Object.values(weaponTypes.types || {})) {
    migrateWeaponTypeDef(tDef);
  }
  if (!bundle.linearStructures) bundle.linearStructures = deepClone(BASELINE_LINEAR_STRUCTURES);
  bundle.linearStructures = normalizeLinearStructuresData(bundle.linearStructures);
  if (bundle.buildings?.buildings) {
    projectPartialBuildingsIntoBuildingsMap(bundle.linearStructures, bundle.buildings.buildings);
  }

  if (!unitsVisuals.factions) unitsVisuals.factions = {};
  if (!unitsVisuals.teamPalettes) unitsVisuals.teamPalettes = {};
  if (!unitsVisuals.prefabs) unitsVisuals.prefabs = {};
  if (!unitsVisuals.units) unitsVisuals.units = {};
  if (!unitsVisuals.animations) unitsVisuals.animations = { keyframes: {}, procedural: {} };
  if (!unitsVisuals.animations.keyframes) unitsVisuals.animations.keyframes = {};
  if (!unitsVisuals.animations.procedural) unitsVisuals.animations.procedural = {};
  attachSkinnedBases(unitsVisuals);

  if (!unitStats.units) unitStats.units = {};
  if (!buildings.buildings) buildings.buildings = {};
  buildings.buildingCategories = normalizeCategories(buildings.buildingCategories);
  const normByRace = normalizeBuildingCategoriesByRace(buildings.buildingCategoriesByRace);
  if (normByRace) buildings.buildingCategoriesByRace = normByRace;
  else delete buildings.buildingCategoriesByRace;
  buildings.upgrades = normalizeUpgrades(buildings.upgrades);
  buildings.buildTraits = normalizeBuildTraits(buildings.buildTraits);
  if (!buildingVisuals.animations) buildingVisuals.animations = { keyframes: {}, procedural: {} };
  if (!heroes.heroes) heroes.heroes = {};

  const deletedSet = new Set(unitStats._deletedUnits || []);
  for (const [vid, vDef] of Object.entries(unitsVisuals.units)) {
    if (deletedSet.has(vid)) continue;
    ensureUnitStatsForVisualUnit(unitStats, unitsVisuals, vid, vDef);
  }

  for (const [uid, uStat] of Object.entries(unitStats.units)) {
    if (!uStat || typeof uStat !== 'object') continue;
    // Abilities now live solely on held weapons/tools: migrate any legacy uStat.buildTraits and strip legacy worker flags.
    if (Array.isArray(uStat.buildTraits) && uStat.buildTraits.length > 0) {
      const visForMigrate = unitsVisuals.units?.[uid];
      for (const ld of loadoutsOf(visForMigrate)) {
        for (const entry of Object.values(ld.equipment || {})) {
          if (!entry || entry.auto) continue;
          const tId = (entry.weaponType ? resolveWeaponTypeId(entry.weaponType, weaponTypes) : null) ||
            (entry.prefab ? weaponTypeOf(unitsVisuals.prefabs?.[entry.prefab], weaponTypes) : null);
          const tDef = tId ? weaponTypes.types?.[tId] : null;
          if (tDef?.features?.build && typeof tDef.features.build === 'object') {
            tDef.features.build.traits = Array.from(new Set([...(tDef.features.build.traits || []), ...uStat.buildTraits]));
          }
        }
      }
    }
    delete uStat.isWorker;
    delete uStat.toolWorker;
    delete uStat.buildTraits;
    if (!uStat.mountType) uStat.mountType = uStat.isMounted ? 'human_horse' : 'none';
    if (!uStat.visionRangeMeters) uStat.visionRangeMeters = uStat.isRanged ? 112 : uStat.isMounted ? 118 : 96;
    if (!uStat.blacksmithBonuses) {
      uStat.blacksmithBonuses = {
        forged_blades: 20,
        heavy_plate: 20,
        bodkin_arrows: uStat.isRanged ? 25 : 0,
        barding: uStat.isMounted ? 25 : 0
      };
    }

    if (uStat.baseCharId) {
      uStat.baseCharId = resolveBaseCharId(uStat.baseCharId, uStat.baseCharId);
    }

    // Bootstrap missing visual for units that have unitStats (e.g. shipped `ballista` referencing self)
    if (!unitsVisuals.units[uid] && syncUnitVisualFromStats) {
      const candidateBase = resolveBaseCharId(uStat.baseCharId || uStat.baseModel, DEFAULT_BASE_CHAR_ID);
      const effectiveBaseId =
        unitsVisuals.units[candidateBase]
          ? candidateBase
          : candidateBase === uid
            ? DEFAULT_BASE_CHAR_ID
            : null;
      if (effectiveBaseId && unitsVisuals.units[effectiveBaseId]) {
        const cloned = deepClone(unitsVisuals.units[effectiveBaseId]);
        cloned.displayName = uStat.name || uid;
        if (uStat.race) cloned.race = uStat.race;
        unitsVisuals.units[uid] = cloned;
        if (uStat.baseCharId === uid) {
          uStat.baseCharId = effectiveBaseId;
        }
      }
    } else if (unitsVisuals.units[uid]) {
      unitsVisuals.units[uid].displayName = uStat.name || unitsVisuals.units[uid].displayName || uid;
    }

    const visDef = unitsVisuals.units[uid];
    if (visDef) {
      if (uStat.isMounted || (uStat.mountType && uStat.mountType !== 'none')) {
        visDef.isMounted = true;
      }
      const compatData = {
        ...unitsVisuals,
        weaponTypes,
        prefabs: { ...(unitsVisuals.prefabs || {}), ...(heroes.prefabs || {}) }
      };
      restow(compatData, visDef);
      if (!uStat.loadoutCapabilities) uStat.loadoutCapabilities = {};
      for (const ld of loadoutsOf(visDef)) {
        const caps = computeCapabilitiesForLoadout(uStat, visDef, compatData, ld.id, unitStats.formationRules || {}, weaponTypes);
        uStat.loadoutCapabilities[ld.id] = {
          allowedFormations: caps.allowedFormations,
          allowedModes: caps.allowedModes
        };
        if (ld.id === MAIN_LOADOUT) {
          uStat.allowedFormations = caps.allowedFormations;
          uStat.allowedModes = caps.allowedModes;
        }
      }
    }
  }

  cleanLegacyBuildingFields(buildings);

  for (const bDef of Object.values(buildings.buildings)) {
    if (!bDef || typeof bDef !== 'object') continue;
    // Retired fields (the old tag system and the worker flag) are dropped from every saved bundle.
    delete bDef.tags;
    delete bDef.buildableByWorker;
    for (const field of ['partialBases', 'buildRequirements']) {
      if (!Array.isArray(bDef[field])) continue;
      const cleaned = normalizeIdList(bDef[field]);
      if (cleaned.length) bDef[field] = cleaned;
      else delete bDef[field];
    }
    if (bDef.structurePiece === true) bDef.partialOnly = true;
    delete bDef.structurePiece;
    if (bDef.partialBaseLevels && typeof bDef.partialBaseLevels === 'object') {
      const bases = new Set(normalizeIdList(bDef.partialBases));
      const lv = {};
      for (const [pid, v] of Object.entries(bDef.partialBaseLevels)) {
        const n = Math.round(Number(v));
        if (bases.has(pid) && Number.isFinite(n) && n > 1) lv[pid] = Math.min(10, n);
      }
      if (Object.keys(lv).length) bDef.partialBaseLevels = lv;
      else delete bDef.partialBaseLevels;
    } else delete bDef.partialBaseLevels;
    if (bDef.partialOnly === false) delete bDef.partialOnly;
    if (bDef.slots !== undefined) {
      const set = normalizeSlotSet(bDef.slots);
      if (set && set.allowed.length) bDef.slots = set;
      else delete bDef.slots;
    }
    if (Array.isArray(bDef.accessPoints)) {
      if (bDef.accessPoints.length === 0) delete bDef.accessPoints;
      else bDef.accessPoints = normalizeAccessPoints(bDef.accessPoints);
    }
    if (!Array.isArray(bDef.options)) continue;
    for (const opt of bDef.options) {
      if (opt && opt.kind === 'unit') {
        const targetUid = opt.unitType || opt.id;
        if (targetUid && unitStats.units[targetUid]) {
          const uStat = unitStats.units[targetUid];
          if (!opt.unitType || opt.unitType === opt.id) {
            opt.name = uStat.name || opt.name;
          }
          if (uStat.cost && opt.id === targetUid) {
            opt.cost = deepClone(uStat.cost);
          }
        }
      }
    }
  }

  for (const h of Object.values(heroes.heroes)) {
    sanitizeHeroParameters(h);
  }
}

// ------------------------------------------------------------------ Sync live shipped module exports (keeps untouched `src/sim/` working)

// ------------------------------------------------------------------ Dev Endpoint Saving & Crash Backup (Files = Source of Truth)

const BUNDLE_SECTIONS = [
  'unitsVisuals',
  'unitStats',
  'buildings',
  'buildingVisuals',
  'buildingSkins',
  'heroes',
  'weaponTypes',
  'linearStructures'
];

let _version = 1;
let _bundle = null;
let _loadingBundle = null;
let _notice = '';
let _unsavedBackup = null;
let _lastValidation = null;
let _lastChanged = ['*'];
let _persistStatus = { ok: true, saving: false, readOnly: false, hasBackup: false, error: null, at: 0 };
const _subscribers = new Set();
const _persistListeners = new Set();
let _simSnapshotCache = null;

let _endpointConfig = { url: DEV_DATA_ENDPOINT, fetchImpl: null, enabled: null };
let _pendingSections = null;
let _persistChain = Promise.resolve();
let _endpointProbed = false;

function isProdBuild() {
  try {
    return Boolean(typeof import.meta !== 'undefined' && import.meta.env && import.meta.env.PROD);
  } catch (_) {
    return false;
  }
}

function isBrowserHttpContext() {
  try {
    return typeof globalThis.window !== 'undefined' && /^https?:/i.test(String(globalThis.window.location?.protocol || ''));
  } catch (_) {
    return false;
  }
}

function shouldWriteToEndpoint() {
  if (_endpointConfig.enabled === true) return true;
  if (_endpointConfig.enabled === false) return false;
  if (isProdBuild()) return false;
  return isBrowserHttpContext();
}

function getFetchFn() {
  if (typeof _endpointConfig.fetchImpl === 'function') return _endpointConfig.fetchImpl;
  return typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null;
}

function cleanupLegacyDraftStorage() {
  const storage = globalThis.localStorage;
  if (!storage) return;
  for (const key of Object.values(LEGACY_STORAGE_KEYS)) {
    try {
      if (storage.getItem(key) !== null) storage.removeItem(key);
    } catch (_) {}
  }
}

function createFreshBaselineBundle() {
  return {
    unitsVisuals: deepClone(BASELINE_UNITS_VISUALS),
    unitStats: deepClone(BASELINE_UNIT_STATS),
    buildings: deepClone(BASELINE_BUILDINGS),
    buildingVisuals: deepClone(BASELINE_BUILDING_VISUALS),
    buildingSkins: deepClone(BASELINE_BUILDING_SKINS),
    heroes: deepClone(BASELINE_HEROES),
    weaponTypes: deepClone(BASELINE_WEAPON_TYPES),
    linearStructures: deepClone(BASELINE_LINEAR_STRUCTURES)
  };
}

function computeChangedSections(prevBundle, nextBundle) {
  const out = {};
  for (const sec of BUNDLE_SECTIONS) {
    if (!prevBundle || !stableEqual(prevBundle[sec], nextBundle[sec])) {
      out[sec] = deepClone(nextBundle[sec]);
    }
  }
  return out;
}

function stripGlbBlobsFromBuildingOverrides(buildingsMap) {
  if (!buildingsMap || typeof buildingsMap !== 'object') return;
  for (const bDef of Object.values(buildingsMap)) {
    if (!Array.isArray(bDef?.parts)) continue;
    for (const p of bDef.parts) {
      if (p?.kind !== 'model' || p.model?.type !== 'glb') continue;
      if (typeof p.model.glbBase64 === 'string' && p.model.glbBase64.length > 0) {
        const reg = assetMemoryManager.registerBase64(p.model.glbBase64, {
          id: p.model.ref || p.id,
          name: p.model.name || p.name,
          category: p.model.category,
          fitSize: p.model.fitSize,
          originalTriangles: p.model.originalTriangles,
          triangles: p.model.triangles,
          detail: p.model.detail
        });
        if (reg) {
          p.model.hash = reg.hash;
          p.model.glbByteLength = reg.byteLength;
          delete p.model.glbBase64;
        }
      } else if (p.model.hash) {
        assetMemoryManager.registerMetadata({
          id: p.model.ref || p.id,
          name: p.model.name || p.name,
          category: p.model.category,
          hash: p.model.hash,
          glbByteLength: p.model.glbByteLength,
          fitSize: p.model.fitSize,
          remoteUrl: p.model.remoteUrl
        });
      }
    }
  }
}

function hydrateGlbRefsInBundle(bundle) {
  const bMap = bundle?.buildings?.buildings;
  if (!bMap || typeof bMap !== 'object') return;
  for (const bDef of Object.values(bMap)) {
    if (!Array.isArray(bDef?.parts)) continue;
    for (const p of bDef.parts) {
      if (p?.kind !== 'model' || p.model?.type !== 'glb') continue;
      if (typeof p.model.glbBase64 === 'string' && p.model.glbBase64.length > 0) {
        const reg = assetMemoryManager.registerBase64(p.model.glbBase64, {
          id: p.model.ref || p.id,
          name: p.model.name || p.name,
          category: p.model.category,
          fitSize: p.model.fitSize,
          originalTriangles: p.model.originalTriangles,
          triangles: p.model.triangles,
          detail: p.model.detail
        });
        if (reg && !p.model.hash) {
          p.model.hash = reg.hash;
          p.model.glbByteLength = reg.byteLength;
        }
      } else if (p.model.hash) {
        const cachedB64 = assetMemoryManager.getBase64Sync(p.model.hash);
        if (cachedB64) p.model.glbBase64 = cachedB64;
      }
    }
  }
}

function prepareBackupPayload(bundle) {
  const diffSections = computeChangedSections(BASELINE_BUNDLE, bundle);
  if (diffSections.buildings?.buildings) {
    stripGlbBlobsFromBuildingOverrides(diffSections.buildings.buildings);
  }
  if (!Object.keys(diffSections).length) return null;
  return {
    v: 1,
    fileVersions: { ...FILE_VERSIONS },
    savedAt: Date.now(),
    sections: diffSections
  };
}

function writeCrashBackupToStorage(bundle) {
  const storage = globalThis.localStorage;
  if (!storage) return { ok: false, error: 'localStorage unavailable' };
  const payload = prepareBackupPayload(bundle);
  if (!payload) {
    try { storage.removeItem(CRASH_BACKUP_STORAGE_KEY); } catch (_) {}
    _unsavedBackup = null;
    return { ok: true, cleared: true };
  }
  try {
    storage.setItem(CRASH_BACKUP_STORAGE_KEY, JSON.stringify(payload));
    _unsavedBackup = payload;
    _notice = 'unsaved local changes';
    return { ok: true, payload };
  } catch (err) {
    return { ok: false, error: String(err?.name || err || 'QuotaExceededError') };
  }
}

function clearCrashBackupStorage() {
  const storage = globalThis.localStorage;
  try {
    storage?.removeItem(CRASH_BACKUP_STORAGE_KEY);
  } catch (_) {}
  _unsavedBackup = null;
  if (_notice === 'unsaved local changes') _notice = '';
}

function readCrashBackupDiffersFromBundle(bundle) {
  const storage = globalThis.localStorage;
  if (!storage) return null;
  try {
    const raw = storage.getItem(CRASH_BACKUP_STORAGE_KEY);
    if (!raw) return null;
    const pack = JSON.parse(raw);
    if (!pack || pack.v !== 1 || !pack.sections || typeof pack.sections !== 'object') {
      storage.removeItem(CRASH_BACKUP_STORAGE_KEY);
      return null;
    }
    let differs = false;
    for (const [sec, val] of Object.entries(pack.sections)) {
      if (!BUNDLE_SECTIONS.includes(sec)) continue;
      if (!stableEqual(bundle[sec], val)) {
        differs = true;
        break;
      }
    }
    if (!differs) {
      storage.removeItem(CRASH_BACKUP_STORAGE_KEY);
      return null;
    }
    return pack;
  } catch (_) {
    try { storage.removeItem(CRASH_BACKUP_STORAGE_KEY); } catch (_) {}
    return null;
  }
}

function emitPersistStatus() {
  const status = { ..._persistStatus };
  for (const cb of _persistListeners) {
    try {
      cb(status);
    } catch (_) {}
  }
  if (typeof globalThis.window?.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
    try {
      globalThis.window.dispatchEvent(new CustomEvent('kings_lands_registry_persist_status', { detail: status }));
    } catch (_) {}
  }
}

function scheduleSectionWrite(changedSections) {
  const keys = Object.keys(changedSections || {});
  if (!keys.length) return;
  _pendingSections = _pendingSections ? { ..._pendingSections, ...changedSections } : { ...changedSections };
  _persistStatus = { ..._persistStatus, saving: true };
  emitPersistStatus();

  _persistChain = _persistChain.then(async () => {
    const batch = _pendingSections;
    _pendingSections = null;
    if (!batch || !Object.keys(batch).length) {
      _persistStatus = { ..._persistStatus, saving: false };
      emitPersistStatus();
      return { ok: true };
    }
    const fetchFn = getFetchFn();
    if (!fetchFn) {
      _persistStatus = {
        ok: false,
        saving: false,
        readOnly: true,
        hasBackup: Boolean(_unsavedBackup),
        error: 'read-only: cannot save',
        at: Date.now()
      };
      emitPersistStatus();
      return { ok: false, readOnly: true };
    }
    try {
      const res = await fetchFn(_endpointConfig.url || DEV_DATA_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sections: batch })
      });
      if (res && res.ok) {
        if (!_pendingSections) {
          clearCrashBackupStorage();
        }
        _persistStatus = {
          ok: true,
          saving: Boolean(_pendingSections),
          readOnly: false,
          hasBackup: Boolean(_unsavedBackup),
          error: null,
          at: Date.now()
        };
        emitPersistStatus();
        return { ok: true };
      }
      const status = res?.status || 0;
      if (status === 404 || status === 405 || status === 403) {
        _persistStatus = {
          ok: false,
          saving: false,
          readOnly: true,
          hasBackup: Boolean(_unsavedBackup),
          error: 'read-only: cannot save',
          at: Date.now()
        };
        emitPersistStatus();
        return { ok: false, readOnly: true };
      }
      let errText = `HTTP ${status || 'error'}`;
      try {
        const body = await res?.json?.();
        if (body?.error) errText = body.error;
      } catch (_) {}
      throw new Error(errText);
    } catch (err) {
      const msg = err?.message || String(err || 'Save failed');
      const backupRes = writeCrashBackupToStorage(_bundle);
      _persistStatus = {
        ok: false,
        saving: false,
        readOnly: false,
        hasBackup: Boolean(_unsavedBackup || backupRes.ok),
        error: msg,
        at: Date.now()
      };
      emitPersistStatus();
      notifyPersistFailure(msg);
      return { ok: false, error: msg };
    }
  });
}

function notifySubscribers(reason = 'update') {
  let _snap = null;
  const evt = {
    version: _version,
    reason,
    changed: _lastChanged,
    // built lazily: most listeners never look at it and it is a full (structurally shared) copy of the data
    get snapshot() {
      if (!_snap) _snap = getSnapshotObject();
      return _snap;
    }
  };
  for (const cb of _subscribers) {
    try {
      cb(evt);
    } catch (err) {
      console.warn('[DataRegistry] Subscriber error:', err);
    }
  }
  if (typeof globalThis.window !== 'undefined' && typeof globalThis.window.dispatchEvent === 'function') {
    try {
      globalThis.window.dispatchEvent(new CustomEvent('kings_lands_units_buildings_updated', { detail: evt }));
    } catch (_) {}
  }
}

function loadInitialBundle() {
  _notice = '';
  cleanupLegacyDraftStorage();

  const bundle = createFreshBaselineBundle();

  _loadingBundle = bundle;
  try {
    normalizeAndSyncBundle(bundle, { syncUnitVisualFromStats: true });
    hydrateGlbRefsInBundle(bundle);
    _lastValidation = validateRegistryState(bundle);
    _bundle = bundle;
  } finally {
    _loadingBundle = null;
  }

  _unsavedBackup = readCrashBackupDiffersFromBundle(_bundle);
  if (_unsavedBackup) {
    _notice = 'unsaved local changes';
  }

  const readOnlyInit = isProdBuild() || _endpointConfig.enabled === false;
  _persistStatus = {
    ok: !readOnlyInit,
    saving: false,
    readOnly: readOnlyInit,
    hasBackup: Boolean(_unsavedBackup),
    error: readOnlyInit ? 'read-only: cannot save' : null,
    at: Date.now()
  };

  if (!readOnlyInit && isBrowserHttpContext() && !_endpointProbed && _endpointConfig.enabled === null) {
    _endpointProbed = true;
    queueMicrotask(() => {
      dataRegistry.checkEndpointWritable().catch(() => {});
    });
  }
}

function ensureLoaded() {
  if (_bundle) return _bundle;
  if (_loadingBundle) return _loadingBundle;
  loadInitialBundle();
  return _bundle;
}

function commitBundle(candidateBundle, { reason = 'save', persist = true, validate = true, syncFromStats = false } = {}) {
  normalizeAndSyncBundle(candidateBundle, { syncUnitVisualFromStats: syncFromStats });
  hydrateGlbRefsInBundle(candidateBundle);

  const report = validate ? validateRegistryState(candidateBundle) : { ok: true, error: null, blockingIssues: [], issues: [], counts: { error: 0, warn: 0, info: 0 } };
  if (!report.ok) {
    return {
      ok: false,
      error: report.error || 'Validation failed',
      issues: report.blockingIssues,
      report
    };
  }

  const changed = _bundle ? computeChanged(_bundle, candidateBundle) : ['*'];
  if (!changed.length && _bundle) {
    // nothing differs from what the registry already holds: no write, no version bump, no event (labs echo their state back a lot)
    _lastValidation = report;
    return { ok: true, version: _version, report, unchanged: true, persisted: true };
  }

  const changedSections = persist ? computeChangedSections(_bundle, candidateBundle) : {};
  const canWrite = persist && shouldWriteToEndpoint();
  const readOnlyNow = persist && (isProdBuild() || _endpointConfig.enabled === false);

  _bundle = candidateBundle;
  _lastValidation = report;
  _version += 1;
  _lastChanged = changed;

  let persisted = true;
  let persistError = null;
  if (persist) {
    if (canWrite) {
      scheduleSectionWrite(changedSections);
    } else if (readOnlyNow) {
      persisted = false;
      persistError = 'read-only: cannot save';
      _persistStatus = {
        ok: false,
        saving: false,
        readOnly: true,
        hasBackup: Boolean(_unsavedBackup),
        error: persistError,
        at: Date.now()
      };
      emitPersistStatus();
    } else {
      // Non-HTTP unit tests without an endpoint hook: keep in-memory state cleanly synced
      _persistStatus = { ok: true, saving: false, readOnly: false, hasBackup: Boolean(_unsavedBackup), error: null, at: Date.now() };
    }
  }

  notifySubscribers(reason);
  return {
    ok: true,
    version: _version,
    report,
    changed,
    persisted,
    ...(readOnlyNow ? { readOnly: true, warning: 'Read-only build: changes kept in memory only.' } : {})
  };
}

const ENTRY_MAPS = [
  ['unitsVisuals', 'units', 'unit'],
  ['unitsVisuals', 'prefabs', 'prefab'],
  ['unitsVisuals', 'factions', 'faction'],
  ['unitStats', 'units', 'stats'],
  ['buildings', 'buildings', 'building'],
  ['buildingSkins', null, 'skin'],
  ['heroes', 'heroes', 'hero'],
  ['heroes', 'prefabs', 'heroPrefab'],
  ['weaponTypes', 'types', 'weaponType'],
  ['linearStructures', 'types', 'linearStructure']
];

/** What differs between two bundles: section names ('unitsVisuals', 'buildingSkins', ...) and per-entry keys ('unit:swordsman', 'skin:barracks', ...). */
function computeChanged(a, b) {
  const out = [];
  for (const sec of new Set([...Object.keys(a || {}), ...Object.keys(b || {})])) {
    if (stableEqual(a?.[sec], b?.[sec])) continue;
    out.push(sec);
  }
  if (!out.length) return out;
  for (const [sec, sub, tag] of ENTRY_MAPS) {
    if (!out.includes(sec)) continue;
    const ma = (sub ? a?.[sec]?.[sub] : a?.[sec]) || {};
    const mb = (sub ? b?.[sec]?.[sub] : b?.[sec]) || {};
    for (const id of new Set([...Object.keys(ma), ...Object.keys(mb)])) {
      if (!stableEqual(ma[id], mb[id])) out.push(`${tag}:${id}`);
    }
  }
  return out;
}

function notifyPersistFailure(error) {
  try {
    console.warn('[DataRegistry] Could not write to dev data endpoint (' + error + '). Crash backup saved locally.');
    if (typeof globalThis.window?.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
      globalThis.window.dispatchEvent(new CustomEvent('kings_lands_registry_persist_failed', { detail: { error } }));
    }
  } catch (_) {}
}

function getCombinedVisualsFromBundle(b) {
  const effUnits = b.unitsVisuals;
  const hData = b.heroes;
  const wtData = b.weaponTypes || BASELINE_WEAPON_TYPES;
  const allPrefabs = {
    ...(effUnits.prefabs || {}),
    ...(hData.prefabs || {})
  };

  const getEquipmentWeaponMode = (eq) => {
    if (!eq) return 'melee';
    for (const entry of [eq.weapon_socket_R, eq.weapon_socket_L]) {
      const tId = (entry?.weaponType ? resolveWeaponTypeId(entry.weaponType, wtData) : null) ||
        (entry?.prefab ? weaponTypeOf(allPrefabs[entry.prefab], wtData) : null);
      if (tId && wtData?.types?.[tId]?.isRanged) return 'ranged';
    }
    return 'melee';
  };

  const resolveLoadoutCombatAnim = (ownerId, race, ld, fallbackMode, allKf) => {
    if (ld?.combatAnim && allKf[ld.combatAnim]) return ld.combatAnim;
    const eq = ld?.equipment || {};
    const eqBase =
      getEquipmentCombatBase(eq, allPrefabs, ownerId, wtData) ||
      (fallbackMode === 'ranged' ? 'shoot_bow' : 'attack_slash');
    const specific = `${ownerId}_${race || 'human'}_${eqBase}`;
    if (allKf[specific]) return specific;
    const humanSpec = `${ownerId}_human_${eqBase}`;
    if (allKf[humanSpec]) return humanSpec;
    return eqBase;
  };

  const allKeyframes = {
    ...(BASELINE_HEROES.animations?.keyframes || {}),
    ...(effUnits.animations?.keyframes || {})
  };
  for (const [k, v] of Object.entries(hData.animations?.keyframes || {})) {
    if (!v) continue;
    const inUnits = Boolean(effUnits.animations?.keyframes?.[k]);
    const origHeroClip = BASELINE_HEROES.animations?.keyframes?.[k];
    const modifiedFromDefault =
      Boolean(v.userModifiedInStudio) || !origHeroClip || JSON.stringify(v) !== JSON.stringify(origHeroClip);
    if (!inUnits || modifiedFromDefault) allKeyframes[k] = v;
  }

  const combinedUnits = {};
  for (const [uid, udef] of Object.entries(effUnits.units || {})) {
    if (!udef) continue;
    combinedUnits[uid] = udef;
    const secondKey = Object.keys(udef.loadouts || {}).find((k) => k !== MAIN_LOADOUT);
    const secondLd = secondKey ? udef.loadouts[secondKey] : null;
    const eq2 = secondLd?.equipment;
    if (secondLd && eq2 && Object.values(eq2).some(Boolean)) {
      const mode2 = getEquipmentWeaponMode(eq2);
      const race = udef.race || 'human';
      const set2CombatAnim = resolveLoadoutCombatAnim(uid, race, secondLd, mode2, allKeyframes);
      const variantId = `${uid}__loadout2`;
      combinedUnits[variantId] = {
        ...udef,
        id: variantId,
        baseHeroId: uid,
        isMounted: secondLd.isMounted ?? udef.isMounted ?? false,
        locomotionAnim: secondLd.locomotionAnim || udef.locomotionAnim || (udef.isMounted ? 'gallop' : 'walk'),
        mountHierarchy: secondLd.mountHierarchy || udef.mountHierarchy || undefined,
        hierarchy: secondLd.hierarchy || udef.hierarchy,
        combatAnim: set2CombatAnim,
        equipment: eq2,
        skins: {
          ...(udef.skins || {}),
          [race]: {
            ...(udef.skins?.[race] || {}),
            combatAnim: set2CombatAnim,
            locomotionAnim: secondLd.locomotionAnim || udef.locomotionAnim || (udef.isMounted ? 'gallop' : 'walk')
          }
        }
      };
    }
  }

  for (const [hid, hdef] of Object.entries(hData.heroes || {})) {
    if (!hdef) continue;
    combinedUnits[hid] = hdef;
    const secondKey = Object.keys(hdef.loadouts || {}).find((k) => k !== MAIN_LOADOUT);
    const secondLd = secondKey ? hdef.loadouts[secondKey] : null;
    if (secondLd && secondLd.equipment && (secondLd.equipment.weapon_socket_R?.prefab || secondLd.equipment.weapon_socket_L?.prefab)) {
      const mode2 = getEquipmentWeaponMode(secondLd.equipment);
      const race = hdef.race || 'human';
      const set2CombatAnim = resolveLoadoutCombatAnim(hid, race, secondLd, mode2, allKeyframes);
      const variantId = `${hid}__loadout2`;
      combinedUnits[variantId] = {
        ...hdef,
        id: variantId,
        baseHeroId: hid,
        isMounted: secondLd.isMounted ?? hdef.isMounted ?? false,
        locomotionAnim: secondLd.locomotionAnim || hdef.locomotionAnim || 'walk',
        mountHierarchy: secondLd.mountHierarchy || hdef.mountHierarchy || undefined,
        hierarchy: secondLd.hierarchy || hdef.hierarchy,
        combatAnim: set2CombatAnim,
        equipment: secondLd.equipment,
        skins: {
          ...(hdef.skins || {}),
          [race]: {
            ...(hdef.skins?.[race] || {}),
            combatAnim: set2CombatAnim,
            locomotionAnim: secondLd.locomotionAnim || hdef.locomotionAnim || 'walk'
          }
        }
      };
    }
    if (hdef.mountedConfig && hdef.mountedConfig.equipment) {
      const mc = hdef.mountedConfig;
      const race = hdef.race || 'human';
      const mountedVariant = {
        ...hdef,
        id: `${hid}__mounted`,
        baseHeroId: hid,
        isMounted: true,
        locomotionAnim: mc.locomotionAnim || 'gallop',
        mountHierarchy: mc.mountHierarchy || hdef.mountHierarchy,
        hierarchy: mc.hierarchy || hdef.hierarchy,
        combatAnim: mc.combatAnim || 'attack_slash',
        equipment: mc.equipment,
        skins: {
          ...(hdef.skins || {}),
          [race]: {
            ...(hdef.skins?.[race] || {}),
            combatAnim: mc.combatAnim || 'attack_slash',
            locomotionAnim: mc.locomotionAnim || 'gallop'
          }
        }
      };
      combinedUnits[`${hid}__mounted`] = mountedVariant;
      if (!combinedUnits[`${hid}__loadout2`]) {
        combinedUnits[`${hid}__loadout2`] = { ...mountedVariant, id: `${hid}__loadout2` };
      }
    }
  }

  return {
    ...effUnits,
    prefabs: allPrefabs,
    units: combinedUnits,
    heroes: hData.heroes || {},
    buildingSkins: b.buildingSkins || {},
    animations: {
      keyframes: allKeyframes,
      procedural: {
        ...(hData.animations?.procedural || {}),
        ...(effUnits.animations?.procedural || {})
      }
    }
  };
}

function getSnapshotObject(overrides = null) {
  const b = ensureLoaded();
  return {
    v: 1,
    version: _version,
    fileVersions: { ...FILE_VERSIONS },
    timestamp: Date.now(),
    data: {
      unitsVisuals: deepClone(overrides?.unitsVisuals || b.unitsVisuals),
      unitStats: deepClone(overrides?.unitStats || b.unitStats),
      buildings: deepClone(overrides?.buildings || b.buildings),
      buildingVisuals: deepClone(overrides?.buildingVisuals || b.buildingVisuals),
      buildingSkins: deepClone(overrides?.buildingSkins || b.buildingSkins),
      heroes: deepClone(overrides?.heroes || b.heroes),
      weaponTypes: deepClone(overrides?.weaponTypes || b.weaponTypes),
      linearStructures: deepClone(overrides?.linearStructures || b.linearStructures)
    }
  };
}


// ---- compact snapshots (undo stacks): mesh blobs are stored as {"$blob": id} references instead of megabytes of numbers
const _blobIds = new WeakMap();
const _blobById = new Map();
let _blobSeq = 0;

function blobId(arr) {
  let id = _blobIds.get(arr);
  if (!id) {
    id = ++_blobSeq;
    _blobIds.set(arr, id);
    _blobById.set(id, arr);
  }
  return id;
}

function stringifyWithBlobs(obj) {
  return JSON.stringify(obj, (k, v) =>
    Array.isArray(v) && v.length >= BLOB_MIN && BLOB_KEYS.has(k) ? { $blob: blobId(v) } : v
  );
}

function reviveBlobs(node) {
  if (!node || typeof node !== 'object') return node;
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) node[i] = reviveBlobs(node[i]);
    return node;
  }
  const keys = Object.keys(node);
  if (keys.length === 1 && keys[0] === '$blob') {
    const arr = _blobById.get(node.$blob);
    if (!arr) throw new Error('Snapshot refers to a mesh that is no longer in memory');
    return arr;
  }
  for (const k of keys) node[k] = reviveBlobs(node[k]);
  return node;
}

function parseSnapshotText(text) {
  const parsed = JSON.parse(text);
  return reviveBlobs(parsed);
}


// ---- Working copies and three-way merge -------------------------------------------------------------------------
// Labs/Studio edit a private copy of a whole section (unitsVisuals, unitStats, buildings, buildingVisuals, heroes) and
// save it back. The getters below remember what each returned copy was loaded from (`_bases`). A save of such a copy is
// a THREE-WAY MERGE (copy + what it was loaded from + what the registry holds now): only what that copy really changed
// is written, so a stale copy can no longer overwrite what another lab saved in the meantime.
// Both changed the same leaf -> the saving copy wins (it is the latest explicit action).

const _bases = new WeakMap();

function checkout(value) {
  const working = deepClone(value);
  _bases.set(working, deepClone(value));
  return working;
}

function isPlain(o) {
  return o !== null && typeof o === 'object' && !Array.isArray(o);
}

function merge3(w, b, c, depth) {
  if (stableEqual(w, b)) return c;
  if (stableEqual(c, b)) return deepClone(w);
  if (depth < 5 && isPlain(w) && isPlain(b) && isPlain(c)) {
    for (const k of new Set([...Object.keys(w), ...Object.keys(b)])) {
      const inW = Object.prototype.hasOwnProperty.call(w, k);
      const inB = Object.prototype.hasOwnProperty.call(b, k);
      if (inW && inB) c[k] = merge3(w[k], b[k], c[k], depth + 1);
      else if (inW) c[k] = deepClone(w[k]);          // added by the saving copy
      else delete c[k];                              // deleted by the saving copy
    }
    return c;
  }
  return deepClone(w);
}

/** next[section] <- merge of `working` (a copy handed out by a getter) into the current state; unknown copies replace the section. */
function mergeSectionInto(next, section, working) {
  const base = _bases.get(working);
  next[section] = base ? merge3(working, base, next[section], 0) : deepClone(working);
}

function rememberSaved(working) {
  if (working && typeof working === 'object') _bases.set(working, deepClone(working));
}

// ------------------------------------------------------------------ Public Registry API

export const dataRegistry = {
  // ---- Races ----
  getRaces() {
    return deepClone(ensureLoaded().unitsVisuals.factions || {});
  },
  getRace(id) {
    if (!id) return null;
    const f = ensureLoaded().unitsVisuals.factions?.[id];
    return f ? deepClone(f) : null;
  },
  saveRaces(factions) {
    const next = deepClone(ensureLoaded());
    next.unitsVisuals.factions = deepClone(factions || {});
    return commitBundle(next, { reason: 'saveRaces' });
  },
  saveRace(id, raceDef) {
    if (!id) return { ok: false, error: 'Race id is required' };
    const next = deepClone(ensureLoaded());
    next.unitsVisuals.factions = next.unitsVisuals.factions || {};
    next.unitsVisuals.factions[id] = deepClone(raceDef);
    return commitBundle(next, { reason: 'saveRace' });
  },

  // ---- Bases (derived dynamically from units data — zero hardcoded lists) ----
  getBases(race = null) {
    const units = ensureLoaded().unitsVisuals.units || {};
    const out = [];
    for (const [id, uDef] of Object.entries(units)) {
      if (!isBaseUnitEntry(id, uDef)) continue;
      const meta = baseEntryToMeta(id, uDef);
      if (race && meta.race !== race) continue;
      out.push(meta);
    }
    return out;
  },
  // ---- Race cards (getRaces()/getRace() above keep returning the faction definitions the labs use) ----
  // A card = identity + the ids of the race's bases, units, heroes and gear, grouped live by the `race` field
  // (the same grouping as src/data/races/<race>.json). Per-race getters below return copies of that data.
  /** Race cards. Base-only ids (mirukenkay) are bases, never races, unless `includeBaseOnly` is set. */
  getRaceCards({ includeBaseOnly = false } = {}) {
    const b = ensureLoaded();
    const out = [];
    for (const id of Object.keys(b.unitsVisuals.factions || {})) {
      if (!includeBaseOnly && BASE_ONLY_RACE_IDS.includes(id)) continue;
      out.push(this.getRaceCard(id));
    }
    return out;
  },
  getRaceCard(id) {
    const b = ensureLoaded();
    const f = b.unitsVisuals.factions?.[id];
    if (!f) return null;
    const visuals = b.unitsVisuals.units || {};
    const bases = [];
    const units = [];
    for (const [uid, u] of Object.entries(visuals)) {
      if (u?.race !== id) continue;
      if (isBaseUnitEntry(uid, u)) bases.push(uid); else if (!u.isBuildingEntity && !u.isHero) units.push(uid);
    }
    const heroes = Object.entries(b.heroes.heroes || {}).filter(([, h]) => h?.race === id).map(([hid]) => hid);
    const gear = Object.entries(b.unitsVisuals.prefabs || {}).filter(([, p]) => p?.race === id).map(([pid]) => pid);
    const buildingIds = [];
    const partialBuildingIds = [];
    for (const [bid, bd] of Object.entries(b.buildings.buildings || {})) {
      if (bd?.race !== id) continue;
      if (bd.partialOnly) partialBuildingIds.push(bid);
      else buildingIds.push(bid);
    }
    const files = {
      units: `races/${id}/units.json`,
      gear: `races/${id}/gear.json`,
      animations: `races/${id}/animations.json`,
      buildings: `races/${id}/buildings.json`,
      ...(heroes.length ? { heroes: `races/${id}/heroes.json` } : {})
    };
    return deepClone({
      id,
      name: f.displayName || id,
      teamColors: f.teamColors ?? null,
      sharedUnits: Boolean(f.sharedUnits),
      baseOnly: BASE_ONLY_RACE_IDS.includes(id),
      bases,
      units,
      heroes,
      gear,
      buildings: files.buildings,
      buildingIds,
      partialBuildingIds,
      files
    });
  },
  getUnitsForRace(id) {
    const b = ensureLoaded();
    const race = this.getRaceCard(id);
    if (!race) return { visuals: {}, stats: {} };
    const pick = (map, ids) => Object.fromEntries(ids.filter((k) => map?.[k]).map((k) => [k, deepClone(map[k])]));
    return { visuals: pick(b.unitsVisuals.units, race.units), stats: pick(b.unitStats.units, Object.keys(b.unitStats.units || {}).filter((k) => b.unitStats.units[k]?.race === id)) };
  },
  getBasesForRace(id) { return this.getBases(id); },
  getGearForRace(id, { includeShared = false } = {}) {
    return deepClone(Object.fromEntries(Object.entries(ensureLoaded().unitsVisuals.prefabs || {}).filter(([, p]) => {
      if (!p) return false;
      if (p.race === id) return true;
      return includeShared && (!p.race || p.race === 'shared');
    })));
  },
  getHeroesForRace(id) {
    return deepClone(Object.fromEntries(Object.entries(ensureLoaded().heroes.heroes || {}).filter(([, h]) => h?.race === id)));
  },
  getBuildingsForRace(id, { includeShared = false } = {}) {
    const blds = ensureLoaded().buildings.buildings || {};
    if (!id) return deepClone(blds);
    const out = {};
    for (const [bid, bDef] of Object.entries(blds)) {
      if (!bDef) continue;
      if (bDef.race === id || (includeShared && (!bDef.race || bDef.race === 'shared'))) {
        out[bid] = deepClone(bDef);
      }
    }
    return out;
  },
  getBase(id) {
    if (!id) return null;
    const resolved = resolveBaseCharId(id, id);
    const uDef = ensureLoaded().unitsVisuals.units?.[resolved];
    if (!uDef) return null;
    return deepClone({ ...baseEntryToMeta(resolved, uDef), visual: uDef });
  },
  saveBase(id, baseDef) {
    if (!id || !baseDef) return { ok: false, error: 'Base id and definition are required' };
    const next = deepClone(ensureLoaded());
    next.unitsVisuals.units[id] = {
      ...deepClone(baseDef),
      id,
      isBaseTemplate: true
    };
    return commitBundle(next, { reason: 'saveBase' });
  },

  // ---- Units (Stats + Visuals) ----
  getUnits() {
    const b = ensureLoaded();
    return {
      stats: deepClone(b.unitStats),
      visuals: deepClone(b.unitsVisuals)
    };
  },
  getUnit(id) {
    if (!id) return null;
    const b = ensureLoaded();
    const stats = b.unitStats.units?.[id];
    const visual = b.unitsVisuals.units?.[id];
    if (!stats && !visual) return null;
    return {
      id,
      stats: stats ? deepClone(stats) : null,
      visual: visual ? deepClone(visual) : null
    };
  },
  getUnitStats(id = null) {
    const us = ensureLoaded().unitStats;
    if (id !== null && id !== undefined) {
      const u = us.units?.[id];
      return u ? deepClone(u) : null;
    }
    return checkout(us);
  },
  getUnitsVisuals() {
    // A working copy is a deep clone, which drops the shared (non-enumerable) skeleton/mesh references: attach them again.
    const copy = checkout(ensureLoaded().unitsVisuals);
    attachSkinnedBases(copy);
    return copy;
  },
  saveUnits({ stats = null, visuals = null } = {}) {
    const working = {};
    if (stats) working.unitStats = stats;
    if (visuals) working.unitsVisuals = visuals;
    return dataRegistry.commitWorking(working, { reason: 'saveUnits' });
  },
  saveUnit(id, { stats = undefined, visual = undefined } = {}) {
    if (!id) return { ok: false, error: 'Unit id is required' };
    const next = deepClone(ensureLoaded());
    if (stats !== undefined) {
      if (stats === null) delete next.unitStats.units[id];
      else next.unitStats.units[id] = { ...deepClone(stats), id };
    }
    if (visual !== undefined) {
      if (visual === null) delete next.unitsVisuals.units[id];
      else next.unitsVisuals.units[id] = deepClone(visual);
    }
    return commitBundle(next, { reason: 'saveUnit' });
  },
  saveUnitStats(arg1, arg2 = undefined) {
    const next = deepClone(ensureLoaded());
    if (typeof arg1 === 'string') {
      if (!arg2) return { ok: false, error: 'Unit stats payload is required' };
      next.unitStats.units[arg1] = { ...deepClone(arg2), id: arg1 };
    } else if (arg1 && typeof arg1 === 'object') {
      return dataRegistry.commitWorking({ unitStats: arg1 }, { reason: 'saveUnitStats' });
    } else {
      return { ok: false, error: 'Invalid saveUnitStats arguments' };
    }
    return commitBundle(next, { reason: 'saveUnitStats' });
  },
  saveUnitsVisuals(visualsData) {
    if (!visualsData || typeof visualsData !== 'object') {
      return { ok: false, error: 'Invalid units visuals payload' };
    }
    return dataRegistry.commitWorking({ unitsVisuals: visualsData }, { reason: 'saveUnitsVisuals' });
  },
  deleteUnit(id) {
    if (!id) return { ok: false, error: 'Unit id is required' };
    const next = deepClone(ensureLoaded());
    if (!next.unitStats.units?.[id]) return { ok: false, error: `Unknown unit "${id}"` };
    if (Object.keys(next.unitStats.units || {}).length <= 1) {
      return { ok: false, error: 'Cannot delete the last remaining unit' };
    }
    removeUnitAcrossLabs(next.unitStats, next.unitsVisuals, next.buildings, id);
    if (!Array.isArray(next.unitStats._deletedUnits)) next.unitStats._deletedUnits = [];
    if (!next.unitStats._deletedUnits.includes(id)) next.unitStats._deletedUnits.push(id);
    for (const bDef of Object.values(next.buildings.buildings || {})) {
      if (Array.isArray(bDef?.options)) {
        bDef.options = bDef.options.filter((o) => o.id !== id && o.unitType !== id);
      }
    }
    return commitBundle(next, { reason: 'deleteUnit' });
  },

  // ---- Gear & Prefabs ----
  getGear() {
    const b = ensureLoaded();
    return deepClone({
      ...(b.unitsVisuals.prefabs || {}),
      ...(b.heroes.prefabs || {})
    });
  },
  getPrefab(id) {
    if (!id) return null;
    const b = ensureLoaded();
    const pf = b.unitsVisuals.prefabs?.[id] || b.heroes.prefabs?.[id];
    return pf ? deepClone(pf) : null;
  },
  saveGear(prefabs, domain = 'units') {
    const next = deepClone(ensureLoaded());
    if (domain === 'heroes') {
      next.heroes.prefabs = deepClone(prefabs || {});
    } else {
      next.unitsVisuals.prefabs = deepClone(prefabs || {});
    }
    return commitBundle(next, { reason: 'saveGear' });
  },
  savePrefab(id, prefabDef, domain = 'units') {
    if (!id || !prefabDef) return { ok: false, error: 'Prefab id and definition are required' };
    const next = deepClone(ensureLoaded());
    if (domain === 'heroes') {
      next.heroes.prefabs = next.heroes.prefabs || {};
      next.heroes.prefabs[id] = deepClone(prefabDef);
    } else {
      next.unitsVisuals.prefabs = next.unitsVisuals.prefabs || {};
      next.unitsVisuals.prefabs[id] = deepClone(prefabDef);
    }
    return commitBundle(next, { reason: 'savePrefab' });
  },
  deletePrefab(id) {
    if (!id) return { ok: false, error: 'Prefab id is required' };
    const next = deepClone(ensureLoaded());
    delete next.unitsVisuals.prefabs?.[id];
    delete next.heroes.prefabs?.[id];
    for (const u of Object.values(next.unitsVisuals.units || {})) {
      for (const eq of [u.equipment, ...Object.values(u.loadouts || {}).map((l) => l?.equipment)]) {
        if (!eq) continue;
        for (const [sock, entry] of Object.entries(eq)) {
          if (entry?.prefab === id) delete eq[sock];
        }
      }
    }
    for (const h of Object.values(next.heroes.heroes || {})) {
      for (const eq of [h.equipment, h.mountedConfig?.equipment, ...Object.values(h.loadouts || {}).map((l) => l?.equipment)]) {
        if (!eq) continue;
        for (const [sock, entry] of Object.entries(eq)) {
          if (entry?.prefab === id) delete eq[sock];
        }
      }
    }
    return commitBundle(next, { reason: 'deletePrefab' });
  },

  // ---- Animations ----
  getAnimations(domain = 'units') {
    const b = ensureLoaded();
    if (domain === 'buildings') return deepClone(b.buildingVisuals.animations || { keyframes: {}, procedural: {} });
    if (domain === 'heroes') return deepClone(b.heroes.animations || { keyframes: {}, procedural: {} });
    if (domain === 'combined') return deepClone(getCombinedVisualsFromBundle(b).animations);
    return deepClone(b.unitsVisuals.animations || { keyframes: {}, procedural: {} });
  },
  saveAnimations(animations, domain = 'units') {
    const next = deepClone(ensureLoaded());
    const cloned = deepClone(animations || { keyframes: {}, procedural: {} });
    if (domain === 'buildings') next.buildingVisuals.animations = cloned;
    else if (domain === 'heroes') next.heroes.animations = cloned;
    else next.unitsVisuals.animations = cloned;
    return commitBundle(next, { reason: 'saveAnimations' });
  },

  // ---- Skins (units + buildings) ----
  getBuildingSkins() {
    return deepClone(ensureLoaded().buildingSkins || {});
  },
  getBuildingSkin(bid) {
    if (!bid) return null;
    const entry = ensureLoaded().buildingSkins?.[bid];
    return entry ? deepClone(entry) : null;
  },
  getSkins(targetType = 'all', id = null) {
    const b = ensureLoaded();
    if (targetType === 'building') {
      return id ? (b.buildingSkins?.[id] ? deepClone(b.buildingSkins[id]) : null) : deepClone(b.buildingSkins || {});
    }
    if (targetType === 'unit') {
      if (id) {
        const u = b.unitsVisuals.units?.[id];
        return u ? deepClone(u.skins || {}) : null;
      }
      const map = {};
      for (const [uid, u] of Object.entries(b.unitsVisuals.units || {})) {
        if (u?.skins) map[uid] = deepClone(u.skins);
      }
      return map;
    }
    if (typeof targetType === 'string' && targetType !== 'all' && id === null) {
      // Convenience: getSkins(unitOrBuildingId)
      const u = b.unitsVisuals.units?.[targetType];
      if (u) return deepClone(u.skins || {});
      const bs = b.buildingSkins?.[targetType];
      if (bs) return deepClone(bs);
    }
    return {
      units: Object.fromEntries(
        Object.entries(b.unitsVisuals.units || {})
          .filter(([, u]) => u?.skins)
          .map(([uid, u]) => [uid, deepClone(u.skins)])
      ),
      buildings: deepClone(b.buildingSkins || {})
    };
  },
  saveSkins(skinsOrPayload, targetType = 'building', id = null) {
    if (targetType === 'unit' && id) {
      const next = deepClone(ensureLoaded());
      if (!next.unitsVisuals.units?.[id]) return { ok: false, error: `Unknown unit "${id}"` };
      next.unitsVisuals.units[id].skins = deepClone(skinsOrPayload || {});
      return commitBundle(next, { reason: 'saveUnitSkins' });
    }
    if (skinsOrPayload && typeof skinsOrPayload === 'object' && ('buildings' in skinsOrPayload || 'units' in skinsOrPayload)) {
      const next = deepClone(ensureLoaded());
      if (skinsOrPayload.buildings) next.buildingSkins = deepClone(skinsOrPayload.buildings);
      if (skinsOrPayload.units) {
        for (const [uid, skMap] of Object.entries(skinsOrPayload.units)) {
          if (next.unitsVisuals.units[uid]) next.unitsVisuals.units[uid].skins = deepClone(skMap);
        }
      }
      return commitBundle(next, { reason: 'saveSkins' });
    }
    return this.saveBuildingSkins(skinsOrPayload);
  },
  saveBuildingSkins(skins) {
    const next = deepClone(ensureLoaded());
    next.buildingSkins = deepClone(skins || {});
    return commitBundle(next, { reason: 'saveBuildingSkins' });
  },
  saveBuildingSkin(bid, entry) {
    if (!bid || !entry) return { ok: false, error: 'Building id and skin entry are required' };
    const next = deepClone(ensureLoaded());
    next.buildingSkins[bid] = deepClone(entry);
    return commitBundle(next, { reason: 'saveBuildingSkin' });
  },
  setActiveBuildingSkin(bid, skinId = 'default') {
    if (!bid) return { ok: false, error: 'Building id is required' };
    const next = deepClone(ensureLoaded());
    const entry = next.buildingSkins[bid];
    if (!entry) {
      if (!skinId || skinId === 'default') return { ok: true, version: _version };
      return { ok: false, error: `Building "${bid}" has no skins registered` };
    }
    entry.active = skinId || 'default';
    return commitBundle(next, { reason: 'setActiveBuildingSkin' });
  },
  deleteBuildingSkin(bid, skinId = null) {
    if (!bid) return { ok: false, error: 'Building id is required' };
    const next = deepClone(ensureLoaded());
    if (skinId === null) {
      delete next.buildingSkins[bid];
    } else {
      const entry = next.buildingSkins[bid];
      if (!entry?.items?.[skinId]) return { ok: true, version: _version };
      delete entry.items[skinId];
      if (entry.active === skinId) {
        const remaining = Object.entries(entry.items).find(
          ([, v]) => v && !v.pictureOnly && !v.isPlaceholderCube
        );
        entry.active = !hasBuiltinBuildingArchitecture(bid) && remaining ? remaining[0] : 'default';
      }
      if (!Object.keys(entry.items).length) delete next.buildingSkins[bid];
    }
    return commitBundle(next, { reason: 'deleteBuildingSkin' });
  },
  setUnitActiveSkin(unitId, skinId = 'default') {
    if (!unitId) return { ok: false, error: 'Unit id is required' };
    const next = deepClone(ensureLoaded());
    if (!next.unitStats.units?.[unitId]) return { ok: false, error: `Unknown unit "${unitId}"` };
    next.unitStats.units[unitId].activeSkin = skinId || 'default';
    return commitBundle(next, { reason: 'setUnitActiveSkin' });
  },

  // ---- Buildings ----
  getBuildings() {
    return checkout(ensureLoaded().buildings);
  },
  getBuilding(id) {
    if (!id) return null;
    const b = ensureLoaded().buildings.buildings?.[id];
    return b ? deepClone(b) : null;
  },
  getBuildingVisuals() {
    return checkout(ensureLoaded().buildingVisuals);
  },
  saveBuildings(buildingsData) {
    if (!buildingsData || typeof buildingsData !== 'object') {
      return { ok: false, error: 'Invalid buildings payload' };
    }
    return dataRegistry.commitWorking({ buildings: buildingsData }, { reason: 'saveBuildings' });
  },
  saveBuilding(id, bDef) {
    if (!id || !bDef) return { ok: false, error: 'Building id and definition are required' };
    const next = deepClone(ensureLoaded());
    next.buildings.buildings[id] = { ...deepClone(bDef), id };
    return commitBundle(next, { reason: 'saveBuilding' });
  },
  deleteBuilding(id) {
    if (!id) return { ok: false, error: 'Building id is required' };
    const next = deepClone(ensureLoaded());
    if (Object.keys(next.buildings.buildings || {}).length <= 1) {
      return { ok: false, error: 'Cannot delete the last remaining building.' };
    }
    const usages = findBuildingUsages(id, next.buildings.buildings, next.linearStructures);
    if (usages.length > 0) {
      return {
        ok: false,
        error: `Cannot delete "${id}": still referenced by ${usages.slice(0, 3).join(', ')}${usages.length > 3 ? ` (+${usages.length - 3} more)` : ''}.`
      };
    }
    delete next.buildings.buildings?.[id];
    delete next.buildingSkins?.[id];
    return commitBundle(next, { reason: 'deleteBuilding' });
  },
  saveBuildingVisuals(buildingVisualsData) {
    if (!buildingVisualsData || typeof buildingVisualsData !== 'object') {
      return { ok: false, error: 'Invalid buildingVisuals payload' };
    }
    return dataRegistry.commitWorking({ buildingVisuals: buildingVisualsData }, { reason: 'saveBuildingVisuals' });
  },

  // ---- Heroes ----
  getHeroes() {
    return deepClone(ensureLoaded().heroes.heroes || {});
  },
  getHeroesData() {
    return checkout(ensureLoaded().heroes);
  },
  getHero(id) {
    if (!id) return null;
    const h = ensureLoaded().heroes.heroes?.[id];
    return h ? deepClone(h) : null;
  },
  saveHeroes(heroesDataOrMap) {
    if (!heroesDataOrMap || typeof heroesDataOrMap !== 'object') {
      return { ok: false, error: 'Invalid heroes payload' };
    }
    if ('heroes' in heroesDataOrMap && typeof heroesDataOrMap.heroes === 'object') {
      return dataRegistry.commitWorking({ heroes: heroesDataOrMap }, { reason: 'saveHeroes' });
    }
    const next = deepClone(ensureLoaded());
    next.heroes.heroes = deepClone(heroesDataOrMap);
    return commitBundle(next, { reason: 'saveHeroes' });
  },
  saveHero(id, heroDef) {
    if (!id || !heroDef) return { ok: false, error: 'Hero id and definition are required' };
    const next = deepClone(ensureLoaded());
    next.heroes.heroes[id] = { ...deepClone(heroDef), id };
    return commitBundle(next, { reason: 'saveHero' });
  },
  deleteHero(id) {
    if (!id) return { ok: false, error: 'Hero id is required' };
    const next = deepClone(ensureLoaded());
    if (Object.keys(next.heroes.heroes || {}).length <= 1) {
      return { ok: false, error: 'Cannot delete the last remaining Hero.' };
    }
    delete next.heroes.heroes[id];
    return commitBundle(next, { reason: 'deleteHero' });
  },

  // ---- Weapon Types ----
  getWeaponTypesData() {
    return checkout(ensureLoaded().weaponTypes);
  },
  saveWeaponTypesData(wtData) {
    if (!wtData || typeof wtData !== 'object' || !wtData.types) {
      return { ok: false, error: 'Invalid weaponTypes payload' };
    }
    return dataRegistry.commitWorking({ weaponTypes: wtData }, { reason: 'saveWeaponTypes' });
  },

  // ---- Linear Structures ----
  getLinearStructures() {
    return checkout(ensureLoaded().linearStructures);
  },
  getLinearStructure(id) {
    if (!id) return null;
    const entry = ensureLoaded().linearStructures?.types?.[id];
    return entry ? deepClone(entry) : null;
  },
  saveLinearStructures(lsData) {
    if (!lsData || typeof lsData !== 'object' || typeof lsData.types !== 'object') {
      return { ok: false, error: 'Invalid linearStructures payload' };
    }
    return dataRegistry.commitWorking({ linearStructures: lsData }, { reason: 'saveLinearStructures' });
  },
  saveLinearStructure(id, def) {
    if (!id || !def) return { ok: false, error: 'Linear structure id and definition are required' };
    const next = deepClone(ensureLoaded());
    next.linearStructures = next.linearStructures || { version: 1, types: {} };
    next.linearStructures.types[id] = { ...deepClone(def), id };
    return commitBundle(next, { reason: 'saveLinearStructure' });
  },
  deleteLinearStructure(id) {
    if (!id) return { ok: false, error: 'Linear structure id is required' };
    const next = deepClone(ensureLoaded());
    if (!next.linearStructures?.types?.[id]) {
      return { ok: false, error: `Unknown linear structure "${id}"` };
    }
    delete next.linearStructures.types[id];
    return commitBundle(next, { reason: 'deleteLinearStructure' });
  },

  // ---- Combined / Transactions / Snapshots / Lifecycle ----
  getCombinedVisuals() {
    return deepClone(getCombinedVisualsFromBundle(ensureLoaded()));
  },
  getTeamPalettes() {
    return deepClone(ensureLoaded().unitsVisuals.teamPalettes || {});
  },
  getArrowConfig() {
    return deepClone(ensureLoaded().unitsVisuals.arrowConfig || null);
  },
  getActionRules() {
    return deepClone(ensureLoaded().unitsVisuals.actionRules || null);
  },
  getFileVersions() {
    return { ...FILE_VERSIONS };
  },
  /** Monotonic data version (bumped by every real change). Labs remember the version they loaded. */
  getVersion() {
    ensureLoaded();
    return _version;
  },
  /** { ok, saving, readOnly, hasBackup, error, at } of the last write to the dev data endpoint. */
  getPersistStatus() {
    ensureLoaded();
    return { ..._persistStatus };
  },
  onPersistStatusChange(cb) {
    if (typeof cb === 'function') _persistListeners.add(cb);
    return () => _persistListeners.delete(cb);
  },
  setDevEndpointConfig({ enabled = null, url = DEV_DATA_ENDPOINT, fetchImpl = null } = {}) {
    _endpointConfig = { enabled, url, fetchImpl };
    _endpointProbed = false;
    if (enabled === false || isProdBuild()) {
      _persistStatus = { ok: false, saving: false, readOnly: true, hasBackup: Boolean(_unsavedBackup), error: 'read-only: cannot save', at: Date.now() };
      emitPersistStatus();
    } else if (enabled === true) {
      _persistStatus = { ok: true, saving: false, readOnly: false, hasBackup: Boolean(_unsavedBackup), error: null, at: Date.now() };
      emitPersistStatus();
    }
  },
  async flushPersist() {
    await _persistChain;
    return { ..._persistStatus };
  },
  async checkEndpointWritable() {
    ensureLoaded();
    if (isProdBuild() || _endpointConfig.enabled === false) {
      _persistStatus = { ok: false, saving: false, readOnly: true, hasBackup: Boolean(_unsavedBackup), error: 'read-only: cannot save', at: Date.now() };
      emitPersistStatus();
      return { ok: false, readOnly: true };
    }
    const fetchFn = getFetchFn();
    if (!fetchFn) {
      _persistStatus = { ok: false, saving: false, readOnly: true, hasBackup: Boolean(_unsavedBackup), error: 'read-only: cannot save', at: Date.now() };
      emitPersistStatus();
      return { ok: false, readOnly: true };
    }
    try {
      const res = await fetchFn(_endpointConfig.url || DEV_DATA_ENDPOINT, { method: 'HEAD' });
      const writable = Boolean(res && res.ok);
      _persistStatus = {
        ..._persistStatus,
        ok: writable,
        readOnly: !writable,
        error: writable ? null : 'read-only: cannot save',
        at: Date.now()
      };
      emitPersistStatus();
      return { ok: writable, readOnly: !writable };
    } catch (_) {
      return { ok: false, readOnly: false };
    }
  },
  getUnsavedBackup() {
    ensureLoaded();
    return _unsavedBackup ? deepClone(_unsavedBackup) : null;
  },
  restoreUnsavedBackup() {
    ensureLoaded();
    if (!_unsavedBackup?.sections) return { ok: false, error: 'No crash backup present' };
    const next = deepClone(_bundle);
    for (const [sec, val] of Object.entries(_unsavedBackup.sections)) {
      if (BUNDLE_SECTIONS.includes(sec) && val && typeof val === 'object') {
        next[sec] = deepClone(val);
      }
    }
    const res = commitBundle(next, { reason: 'restoreUnsavedBackup', persist: true });
    if (res.ok) {
      clearCrashBackupStorage();
      _persistStatus = { ..._persistStatus, hasBackup: false };
      emitPersistStatus();
    }
    return res;
  },
  discardUnsavedBackup() {
    ensureLoaded();
    clearCrashBackupStorage();
    _persistStatus = { ..._persistStatus, hasBackup: false };
    emitPersistStatus();
    notifySubscribers('discardUnsavedBackup');
    return { ok: true };
  },
  /** Cheap facts for bug reports: localStorage keys + sizes, version, validation, persist status. */
  diagnostics() {
    ensureLoaded();
    const keys = {};
    try {
      const st = globalThis.localStorage;
      for (let i = 0; st && i < st.length; i++) {
        const k = st.key(i);
        if (/kings_lands/i.test(k)) keys[k] = (st.getItem(k) || '').length;
      }
    } catch (_) {}
    return {
      version: _version,
      persist: { ..._persistStatus },
      validation: _lastValidation ? { ok: _lastValidation.ok, counts: _lastValidation.counts } : null,
      localStorageChars: keys,
      buildingSkins: Object.fromEntries(Object.entries(_bundle.buildingSkins || {}).map(([k, v]) => [k, { active: v.active, items: Object.keys(v.items || {}) }])),
      notice: _notice
    };
  },
  getLastValidationReport() {
    ensureLoaded();
    return deepClone(_lastValidation);
  },
  getNotice() {
    ensureLoaded();
    return _notice;
  },
  getBaselineSnapshot() {
    return {
      unitsVisuals: deepClone(BASELINE_UNITS_VISUALS),
      unitStats: deepClone(BASELINE_UNIT_STATS),
      buildings: deepClone(BASELINE_BUILDINGS),
      buildingVisuals: deepClone(BASELINE_BUILDING_VISUALS),
      buildingSkins: deepClone(BASELINE_BUILDING_SKINS),
      heroes: deepClone(BASELINE_HEROES),
      weaponTypes: deepClone(BASELINE_WEAPON_TYPES),
      linearStructures: deepClone(BASELINE_LINEAR_STRUCTURES)
    };
  },
  /**
   * The frozen, versioned config for a NEW match (see src/sim/simConfig.js). Cached per registry version.
   * The running match never sees later lab edits.
   */
  getSimSnapshot() {
    const b = ensureLoaded();
    if (!_simSnapshotCache || _simSnapshotCache.version !== _version) {
      _simSnapshotCache = { version: _version, snap: buildSimSnapshot(b, _version) };
    }
    return _simSnapshotCache.snap;
  },
  /**
   * Live, READ-ONLY references to the sections the sim helpers read ({ unitStats, buildings, unitsVisuals, heroes, weaponTypes, linearStructures }).
   * No cloning: the main thread binds simConfig to this (setSimDataSource) so HUD code always sees current data.
   * Never mutate what it returns.
   */
  getSimView() {
    const b = ensureLoaded();
    return {
      unitStats: b.unitStats,
      buildings: b.buildings,
      unitsVisuals: b.unitsVisuals,
      heroes: b.heroes,
      weaponTypes: b.weaponTypes,
      linearStructures: b.linearStructures
    };
  },
  /** Shipped engine configuration (not editable in the labs). */
  getEngineConfig() {
    return deepClone(defaultEngineConfig);
  },

  /** Tell the registry that a section copy was modified on purpose by its owner and is "clean" (its merge base = its current content). */
  markClean(copy) {
    rememberSaved(copy);
    return copy;
  },

  /**
   * Save one or more section copies (see getUnitsVisuals/getUnitStats/getBuildings/getBuildingVisuals/getHeroesData)
   * as a three-way merge: only what each copy changed is written. { unitStats, buildings, buildingVisuals, unitsVisuals, heroes }
   */
  commitWorking(working, options = {}) {
    if (!working || typeof working !== 'object') return { ok: false, error: 'commitWorking expects an object of section copies' };
    const next = deepClone(ensureLoaded());
    for (const [section, copy] of Object.entries(working)) {
      if (!copy || typeof copy !== 'object' || !(section in next)) continue;
      mergeSectionInto(next, section, copy);
    }
    const res = commitBundle(next, { reason: options.reason || 'commitWorking', persist: options.persist !== false });
    if (res.ok) for (const copy of Object.values(working)) rememberSaved(copy);
    return res;
  },

  transaction(mutatorFn, options = {}) {
    if (typeof mutatorFn !== 'function') {
      return { ok: false, error: 'transaction expects a mutator function' };
    }
    const next = deepClone(ensureLoaded());
    try {
      const result = mutatorFn(next);
      if (result === false) return { ok: false, error: 'Transaction aborted' };
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
    return commitBundle(next, { reason: options.reason || 'transaction', persist: options.persist !== false });
  },

  subscribe(cb) {
    if (typeof cb === 'function') _subscribers.add(cb);
    return () => _subscribers.delete(cb);
  },

  snapshot(overrides = null) {
    return getSnapshotObject(overrides);
  },

  /** Snapshot as text for undo stacks (~10x smaller / faster than JSON.stringify(snapshot())). restoreSnapshot accepts it. */
  snapshotText(overrides = null) {
    return stringifyWithBlobs(getSnapshotObject(overrides));
  },
  /** Parse text produced by snapshotText() (resolves the mesh references). Plain JSON snapshots work too. */
  parseSnapshot(text) {
    return typeof text === 'string' ? parseSnapshotText(text) : text;
  },

  restoreSnapshot(snapOrText, { reason = 'restoreSnapshot', persist = true } = {}) {
    const parsed = typeof snapOrText === 'string' ? parseSnapshotText(snapOrText) : snapOrText;
    const data = parsed?.data || parsed;
    if (!data || !data.unitsVisuals || !data.unitStats || !data.buildings || !data.heroes) {
      return { ok: false, error: 'Invalid registry snapshot object' };
    }
    const buildingsCopy = deepClone(data.buildings);
    const snapSharedWt = buildingsCopy?.sharedBuildingWatchtower || null;
    for (const [bid, bdef] of Object.entries(buildingsCopy?.buildings || {})) {
      if (bdef && !Array.isArray(bdef.parts) && hasLegacyTowerConfig(bdef)) {
        bdef.parts = legacyPartsFromDef(bdef, snapSharedWt);
      }
    }
    cleanLegacyBuildingFields(buildingsCopy);
    const next = {
      unitsVisuals: deepClone(data.unitsVisuals),
      unitStats: deepClone(data.unitStats),
      buildings: buildingsCopy,
      buildingVisuals: deepClone(data.buildingVisuals || BASELINE_BUILDING_VISUALS),
      buildingSkins: deepClone(data.buildingSkins || BASELINE_BUILDING_SKINS),
      heroes: deepClone(data.heroes),
      weaponTypes: deepClone(data.weaponTypes || BASELINE_WEAPON_TYPES),
      linearStructures: deepClone(data.linearStructures || BASELINE_LINEAR_STRUCTURES)
    };
    return commitBundle(next, { reason, persist });
  },

  resetToDefaults() {
    cleanupLegacyDraftStorage();
    clearCrashBackupStorage();
    const fresh = createFreshBaselineBundle();
    _notice = 'Defaults restored';
    return commitBundle(fresh, { reason: 'resetToDefaults', persist: false, syncFromStats: true });
  },

  /** Re-reads shipped baseline files into memory (runs one-time draft cleanup and checks crash backup). */
  reloadFromStorage() {
    _bundle = null;
    _pendingSections = null;
    loadInitialBundle();
    _version += 1;
    notifySubscribers('reloadFromStorage');
    return getSnapshotObject();
  }
};
