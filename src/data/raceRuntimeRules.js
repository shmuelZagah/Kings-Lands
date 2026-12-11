/**
 * Pure runtime helpers for per-race starting buildings, builders/gatherers, production buildings,
 * heroes, and capability resolution (zero Three.js or DOM dependencies).
 */

import { loadoutsOf, resolveUnitAbilities } from '../tools/studio/weaponRules.js';

export const BASE_UNIT_TYPE_INDEX = Object.freeze({
  worker: 0,
  swordsman: 1,
  spearman: 2,
  archer: 3,
  cavalry: 4,
  hero: 5,
  ballista: 6
});

/**
 * Resolves weapon-driven abilities for a unit type in a specific loadout (default `0` / `'main'`),
 * or merges across all loadouts when `loadoutIdxOrId === 'any'`.
 */
export function resolveUnitTypeAbilities(
  unitType,
  unitStatsUnits = null,
  unitsVisualsData = null,
  loadoutIdxOrId = 0,
  weaponTypesData = null
) {
  const uStat = unitType ? unitStatsUnits?.[unitType] || null : null;
  const uVis = unitType ? unitsVisualsData?.units?.[unitType] || null : null;
  if (loadoutIdxOrId === 'any') {
    const lds = loadoutsOf(uVis);
    if (lds.length <= 1) {
      return resolveUnitAbilities(uStat, uVis, unitsVisualsData, 0, weaponTypesData);
    }
    const per = lds.map((l) => resolveUnitAbilities(uStat, uVis, unitsVisualsData, l.id, weaponTypesData));
    const mergedTraits = new Set();
    const mergedLabels = new Set();
    const mergedMine = new Set();
    const mergedTypes = new Set();
    let canMelee = false;
    let canRanged = false;
    let canBlock = false;
    let canBuild = false;
    let canCarry = false;
    let carryBonus = 0;
    for (const ab of per) {
      if (ab.canMelee) canMelee = true;
      if (ab.canRanged) canRanged = true;
      if (ab.canBlock) canBlock = true;
      if (ab.canBuild) canBuild = true;
      if (ab.canCarry) canCarry = true;
      if (ab.carryBonus > carryBonus) carryBonus = ab.carryBonus;
      for (const tr of ab.buildTraits) mergedTraits.add(tr);
      for (const lb of ab.buildLabels) mergedLabels.add(lb);
      for (const rs of ab.miningResources) mergedMine.add(rs);
      for (const wt of ab.weaponTypes) mergedTypes.add(wt);
    }
    const miningResources = [...mergedMine];
    const canMine = miningResources.length > 0;
    return {
      loadoutId: 'any',
      weaponTypes: [...mergedTypes],
      canMelee,
      canRanged,
      isRangedLoadout: canRanged,
      canBlock,
      canBuild,
      buildTraits: [...mergedTraits],
      buildLabels: [...mergedLabels],
      canMine,
      miningResources,
      canCarry,
      carryBonus,
      canFight: canMelee || canRanged,
      canWork: canBuild || canMine,
      parameterGroups: per[0]?.parameterGroups || []
    };
  }
  return resolveUnitAbilities(uStat, uVis, unitsVisualsData, loadoutIdxOrId, weaponTypesData);
}

/** Resolves abilities for a live simulation company using its active loadout (`activeLoadoutIdx`). */
export function resolveCompanyAbilities(
  comp,
  unitStatsUnits = null,
  unitsVisualsData = null,
  weaponTypesData = null
) {
  if (!comp) {
    return resolveUnitAbilities(null, null, unitsVisualsData, 0, weaponTypesData);
  }
  const unitType = comp.unitType;
  return resolveUnitTypeAbilities(
    unitType,
    unitStatsUnits,
    unitsVisualsData,
    comp.activeLoadoutIdx | 0,
    weaponTypesData
  );
}

/** Compatibility helper: checks whether a stat/visual/type has work capability (`canBuild || canMine`) via held weapons. */
export function statIsWorker(uStat, unitsVisualsData = null, weaponTypesData = null) {
  if (!uStat) return false;
  if (uStat.id) {
    const ab = resolveUnitAbilities(uStat, unitsVisualsData?.units?.[uStat.id], unitsVisualsData, 0, weaponTypesData);
    if (ab.weaponTypes.length > 0 || unitsVisualsData?.units?.[uStat.id]) {
      return ab.canWork;
    }
  }
  return Boolean(uStat.isWorker || uStat.toolWorker);
}

export function isWorkerUnit(unitType, unitStatsUnits = null, unitsVisualsData = null, weaponTypesData = null) {
  if (!unitType) return false;
  const uStat = unitStatsUnits?.[unitType] || null;
  const uVis = unitsVisualsData?.units?.[unitType] || null;
  if (uVis || weaponTypesData) {
    const ab = resolveUnitTypeAbilities(unitType, unitStatsUnits, unitsVisualsData, 0, weaponTypesData);
    if (ab.weaponTypes.length > 0 || uVis) return ab.canWork;
  }
  if (uStat && (uStat.isWorker || uStat.toolWorker)) return true;
  if (uStat) return statIsWorker(uStat, unitsVisualsData, weaponTypesData);
  return unitType === 'worker';
}

/** Drop-off entry settings (Add-ons tab, "Resource Drop-off Entry"). */
export function dropoffEntryOf(def) {
  const e = def?.dropoffEntry || {};
  return { enter: e.enter !== false, maxCompaniesInside: Math.max(0, Number(e.maxCompaniesInside) | 0) };
}

export function dropoffAllowsEntry(def) {
  return dropoffEntryOf(def).enter;
}

export function isCompanyWorker(comp, unitStatsUnits = null, unitsVisualsData = null, weaponTypesData = null) {
  if (!comp) return false;
  const ab = resolveCompanyAbilities(comp, unitStatsUnits, unitsVisualsData, weaponTypesData);
  if (ab.weaponTypes.length > 0 || (comp.unitType && unitsVisualsData?.units?.[comp.unitType])) {
    return ab.canWork;
  }
  const uStat = comp.unitType ? unitStatsUnits?.[comp.unitType] : null;
  if (uStat && (uStat.isWorker || uStat.toolWorker)) return true;
  if (comp.unitType === 'worker') return true;
  if (comp.unitType && Object.prototype.hasOwnProperty.call(BASE_UNIT_TYPE_INDEX, comp.unitType)) {
    return false;
  }
  return typeof comp.unitTypeIdx === 'number' && (comp.unitTypeIdx | 0) === BASE_UNIT_TYPE_INDEX.worker;
}

export function isHqBuildingDef(
  def,
  id = '',
  unitStatsUnits = null,
  unitsVisualsData = null,
  weaponTypesData = null
) {
  if (!def && id !== 'citadel') return false;
  if (id === 'citadel' || Boolean(def?.isHq)) return true;
  if (!def || def.partialOnly || def.structurePiece) return false;
  const opts = Array.isArray(def.options) ? def.options : [];
  const trainsWorker = opts.some(
    (o) =>
      o &&
      (o.kind === 'unit' || o.kind === 'worker') &&
      resolveUnitTypeAbilities(o.unitType || o.id, unitStatsUnits, unitsVisualsData, 'any', weaponTypesData).canWork
  );
  const hasHeroes = opts.some((o) => o && o.kind === 'heroes_menu');
  if (Boolean(def.isResourceDropoff) && ((def.popCapBonus | 0) > 0 || hasHeroes || trainsWorker)) {
    return true;
  }
  return false;
}

export function isDropoffBuildingDef(def, id = '') {
  if (id === 'citadel' || id === 'gathering_camp') return true;
  return Boolean(def?.isResourceDropoff || def?.isHq);
}

export function hasHeroesMenuOption(def) {
  const opts = Array.isArray(def?.options) ? def.options : [];
  return opts.some((o) => o && o.kind === 'heroes_menu');
}

export function isProductionBuildingDef(
  def,
  id = '',
  unitStatsUnits = null,
  unitsVisualsData = null,
  weaponTypesData = null
) {
  if (
    id === 'citadel' ||
    id === 'barracks' ||
    id === 'archery_range' ||
    id === 'stables' ||
    id === 'siege_works'
  ) {
    return true;
  }
  if (isHqBuildingDef(def, id, unitStatsUnits, unitsVisualsData, weaponTypesData)) return true;
  const opts = Array.isArray(def?.options) ? def.options : [];
  return opts.some((o) => o && (o.kind === 'unit' || o.kind === 'worker' || o.kind === 'heroes_menu'));
}

export function buildingMatchesRace(def, raceId = 'human') {
  if (!def) return false;
  const target = raceId || 'human';
  const r = def.race || 'human';
  return r === target || r === 'shared';
}

export function unitMatchesRace(uStat, raceId = 'human') {
  if (!uStat) return false;
  const target = raceId || 'human';
  const r = uStat.race || 'human';
  return r === target || r === 'shared';
}

export function resolveUnitTypeIdxFromStat(
  unitType,
  uStat = null,
  UnitTypeIndex = BASE_UNIT_TYPE_INDEX,
  unitsVisualsData = null,
  weaponTypesData = null
) {
  const idxMap = UnitTypeIndex || BASE_UNIT_TYPE_INDEX;
  if (unitType && Object.prototype.hasOwnProperty.call(idxMap, unitType)) {
    return idxMap[unitType];
  }
  if (uStat?.unitTypeIndex !== undefined && Number.isFinite(Number(uStat.unitTypeIndex))) {
    return Number(uStat.unitTypeIndex) | 0;
  }
  const uVis = unitType ? unitsVisualsData?.units?.[unitType] || null : null;
  const ab = resolveUnitAbilities(uStat, uVis, unitsVisualsData, 0, weaponTypesData);
  if (ab.canWork && !ab.canFight) return idxMap.worker ?? 0;
  if (uStat?.isHero || unitType === 'hero') return idxMap.hero ?? 5;
  if (uStat?.isSiege || /ballista|catapult|trebuchet|siege/i.test(String(unitType || ''))) {
    return idxMap.ballista ?? 6;
  }
  if (uStat?.isMounted || uStat?.roleType === 'cavalry') return idxMap.cavalry ?? 4;
  if (ab.canRanged || uStat?.isRanged || uStat?.roleType === 'ranged') return idxMap.archer ?? 3;
  if (uStat?.roleType === 'spearman' || uStat?.roleType === 'pikeman') return idxMap.spearman ?? 2;
  if (ab.canWork) return idxMap.worker ?? 0;
  return idxMap.swordsman ?? 1;
}

export function resolveRaceHqBuildingType(
  raceId = 'human',
  buildingDefs = {},
  unitStatsUnits = null,
  unitsVisualsData = null,
  weaponTypesData = null
) {
  const race = raceId || 'human';
  if (!buildingDefs || typeof buildingDefs !== 'object') return 'citadel';
  if (race === 'human' && buildingDefs.citadel) return 'citadel';

  const entries = Object.entries(buildingDefs).filter(
    ([, d]) => d && !d.partialOnly && !d.structurePiece && (d.race || 'human') === race
  );

  // 1. Explicit HQ flag or classic HQ naming for the race
  for (const [id, d] of entries) {
    if (d.isHq || /(?:^|_)citadel$|hq|town_hall|keep|capitol|throne|stronghold/i.test(id)) {
      return id;
    }
  }
  // 2. Dropoff + popCapBonus / trains builders/miners / heroes_menu
  for (const [id, d] of entries) {
    if (isHqBuildingDef(d, id, unitStatsUnits, unitsVisualsData, weaponTypesData)) return id;
  }
  // 3. Any building of that race that receives resources or trains units
  for (const [id, d] of entries) {
    if (d.isResourceDropoff) return id;
  }
  for (const [id, d] of entries) {
    const opts = Array.isArray(d.options) ? d.options : [];
    if (opts.some((o) => o && (o.kind === 'unit' || o.kind === 'worker' || o.kind === 'heroes_menu'))) {
      return id;
    }
  }

  // Fallback so a race with no buildings defined yet remains playable
  if (buildingDefs.citadel) return 'citadel';
  const anyHq = Object.entries(buildingDefs).find(([id, d]) =>
    isHqBuildingDef(d, id, unitStatsUnits, unitsVisualsData, weaponTypesData)
  );
  return anyHq ? anyHq[0] : 'citadel';
}

export function resolveRaceWorkerUnitType(
  raceId = 'human',
  unitStatsUnits = {},
  unitsVisualsData = null,
  weaponTypesData = null
) {
  const race = raceId || 'human';
  if (!unitStatsUnits || typeof unitStatsUnits !== 'object') return 'worker';
  if (race === 'human' && unitStatsUnits.worker) return 'worker';

  const entries = Object.entries(unitStatsUnits).filter(
    ([, u]) => u && (u.race || 'human') === race
  );

  // 1. Pure builder/gatherer unit (has build & !canFight in main or any loadout)
  for (const [id] of entries) {
    const ab = resolveUnitTypeAbilities(id, unitStatsUnits, unitsVisualsData, 'any', weaponTypesData);
    if (ab.canBuild && !ab.canFight) return id;
  }
  // 2. Pure gatherer/worker (has mine & !canFight)
  for (const [id] of entries) {
    const ab = resolveUnitTypeAbilities(id, unitStatsUnits, unitsVisualsData, 'any', weaponTypesData);
    if (ab.canWork && !ab.canFight) return id;
  }
  // 3. Any unit carrying tools that can build or mine
  for (const [id] of entries) {
    const ab = resolveUnitTypeAbilities(id, unitStatsUnits, unitsVisualsData, 'any', weaponTypesData);
    if (ab.canBuild || ab.canMine) return id;
  }
  // 4. Legacy / naming fallback
  for (const [id] of entries) {
    if (/worker|builder|peasant|artisan|laborer/i.test(id)) return id;
  }

  return unitStatsUnits.worker ? 'worker' : 'worker';
}

export function resolveWorkerSpawnSpec(
  raceId = 'human',
  unitStatsUnits = {},
  unitsVisualsData = null,
  weaponTypesData = null
) {
  const unitType = resolveRaceWorkerUnitType(raceId, unitStatsUnits, unitsVisualsData, weaponTypesData);
  const uStat = unitStatsUnits?.[unitType] || null;
  const speedMetersPerSec = Number(uStat?.speedMetersPerSec) > 0 ? Number(uStat.speedMetersPerSec) : 3.8;
  const maxHp = (uStat?.hp | 0) > 0 ? (uStat.hp | 0) : 85;
  const squadSize = (uStat?.squadSize | 0) > 0 ? (uStat.squadSize | 0) : 3;
  const unitName = uStat?.name || (unitType === 'worker' ? 'Royal Builders' : unitType);
  return { unitType, unitName, squadSize, speedMetersPerSec, maxHp };
}

export function resolveRaceHeroIds(raceId = 'human', heroesMap = {}) {
  const race = raceId || 'human';
  if (!heroesMap || typeof heroesMap !== 'object') return [];
  return Object.entries(heroesMap)
    .filter(([, h]) => {
      if (!h) return false;
      const hr = h.race || 'human';
      return hr === race || hr === 'shared';
    })
    .map(([hid]) => hid);
}

export function resolveRaceBuildingByRole(
  raceId = 'human',
  buildingDefs = {},
  role = 'house',
  unitStatsUnits = null,
  unitsVisualsData = null,
  weaponTypesData = null
) {
  const race = raceId || 'human';
  if (!buildingDefs || typeof buildingDefs !== 'object') return null;

  const exactId = role;
  if (race === 'human' && buildingDefs[exactId]) return exactId;

  const raceEntries = Object.entries(buildingDefs).filter(
    ([, d]) => d && !d.partialOnly && !d.structurePiece && (d.race || 'human') === race
  );

  // Check if this race has an exact suffixed/named match or functional equivalent
  const matchStat = (opts, pred) =>
    Array.isArray(opts) &&
    opts.some((o) => {
      if (!o || o.kind !== 'unit') return false;
      const ut = o.unitType || o.id;
      const st = unitStatsUnits?.[ut];
      const ab = resolveUnitTypeAbilities(ut, unitStatsUnits, unitsVisualsData, 0, weaponTypesData);
      return pred(ut, st, ab);
    });

  if (role === 'hq') return resolveRaceHqBuildingType(race, buildingDefs, unitStatsUnits, unitsVisualsData, weaponTypesData);

  if (role === 'house') {
    const byName = raceEntries.find(([id]) => /house|hut|tent|dwelling|quarters/i.test(id));
    if (byName) return byName[0];
    const byPop = raceEntries.find(
      ([id, d]) => (d.popCapBonus | 0) > 0 && !isHqBuildingDef(d, id, unitStatsUnits, unitsVisualsData, weaponTypesData)
    );
    return byPop ? byPop[0] : null;
  }
  if (role === 'barracks') {
    const byName = raceEntries.find(([id]) => /barracks|hall|garrison|camp/i.test(id));
    if (byName && !isDropoffBuildingDef(byName[1], byName[0])) return byName[0];
    const byUnits = raceEntries.find(([, d]) =>
      matchStat(
        d.options,
        (_ut, st, ab) => st && ab.canMelee && !ab.canWork && !ab.canRanged && !st.isMounted && !st.isSiege
      )
    );
    if (byUnits) return byUnits[0];
    const byMelee = raceEntries.find(([, d]) =>
      matchStat(d.options, (_ut, st, ab) => st && ab.canMelee && !ab.canRanged && !st.isMounted && !st.isSiege)
    );
    return byMelee ? byMelee[0] : null;
  }
  if (role === 'archery_range') {
    const byName = raceEntries.find(([id]) => /archery|range|fletcher|bow/i.test(id));
    if (byName) return byName[0];
    const byUnits = raceEntries.find(([, d]) =>
      matchStat(d.options, (_ut, st, ab) => st && (ab.canRanged || st.isRanged) && !st.isMounted && !st.isSiege)
    );
    return byUnits ? byUnits[0] : null;
  }
  if (role === 'stables') {
    const byName = raceEntries.find(([id]) => /stable|kennel|corral|mount/i.test(id));
    if (byName) return byName[0];
    const byUnits = raceEntries.find(([, d]) =>
      matchStat(d.options, (_ut, st) => st && st.isMounted)
    );
    return byUnits ? byUnits[0] : null;
  }
  if (role === 'siege_works') {
    const byName = raceEntries.find(([id]) => /siege|foundry|workshop/i.test(id));
    if (byName) return byName[0];
    const byUnits = raceEntries.find(([, d]) =>
      matchStat(d.options, (_ut, st) => st && st.isSiege)
    );
    return byUnits ? byUnits[0] : null;
  }
  if (role === 'infirmary') {
    const byName = raceEntries.find(([id]) => /infirmary|temple|shrine|healer/i.test(id));
    if (byName) return byName[0];
    const byAb = raceEntries.find(([, d]) =>
      Array.isArray(d.abilities) && d.abilities.some((a) => /heal/i.test(String(a?.kind || a?.type || '')))
    );
    return byAb ? byAb[0] : null;
  }
  if (role === 'banner_house') {
    const byName = raceEntries.find(([id]) => /banner|standard|drum|monument/i.test(id));
    if (byName) return byName[0];
    const byAb = raceEntries.find(([, d]) =>
      Array.isArray(d.abilities) && d.abilities.some((a) => /buff|aura/i.test(String(a?.kind || a?.type || '')))
    );
    return byAb ? byAb[0] : null;
  }
  if (role === 'watchtower') {
    const byName = raceEntries.find(([id]) => /watchtower|tower|turret/i.test(id));
    return byName ? byName[0] : null;
  }
  return null;
}
