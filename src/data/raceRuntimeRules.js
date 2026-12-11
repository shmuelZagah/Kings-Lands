/**
 * Pure runtime helpers for per-race starting buildings, workers, production buildings,
 * heroes, and unit class indexing (zero Three.js or DOM dependencies).
 */

export const BASE_UNIT_TYPE_INDEX = Object.freeze({
  worker: 0,
  swordsman: 1,
  spearman: 2,
  archer: 3,
  cavalry: 4,
  hero: 5,
  ballista: 6
});

/** A unit is a worker when flagged, or when its tools build / mine (`toolWorker`, derived at load). */
export function statIsWorker(uStat) {
  return Boolean(uStat && (uStat.isWorker || uStat.toolWorker));
}

export function isWorkerUnit(unitType, unitStatsUnits = null) {
  if (!unitType) return false;
  if (unitType === 'worker') return true;
  const uStat = unitStatsUnits?.[unitType];
  return statIsWorker(uStat);
}

/** A drop-off building that workers walk into (door) to hand in resources; set per building in the Buildings lab (default: yes). */
/**
 * Drop-off entry settings (Add-ons tab, "Resource Drop-off Entry"): whether workers walk into the building to hand in
 * resources and how many companies may hand in at once, inside or at the door (0 = no limit). Buildings without the add-on keep the old behaviour.
 */
export function dropoffEntryOf(def) {
  const e = def?.dropoffEntry || {};
  return { enter: e.enter !== false, maxCompaniesInside: Math.max(0, Number(e.maxCompaniesInside) | 0) };
}

export function dropoffAllowsEntry(def) {
  return dropoffEntryOf(def).enter;
}

export function isCompanyWorker(comp, unitStatsUnits = null) {
  if (!comp) return false;
  if (comp.unitType === 'worker') return true;
  const uStat = comp.unitType ? unitStatsUnits?.[comp.unitType] : null;
  if (uStat) return statIsWorker(uStat);
  if (comp.unitType && Object.prototype.hasOwnProperty.call(BASE_UNIT_TYPE_INDEX, comp.unitType)) {
    return false;
  }
  return typeof comp.unitTypeIdx === 'number' && (comp.unitTypeIdx | 0) === BASE_UNIT_TYPE_INDEX.worker;
}

export function isHqBuildingDef(def, id = '', unitStatsUnits = null) {
  if (!def && id !== 'citadel') return false;
  if (id === 'citadel' || Boolean(def?.isHq)) return true;
  if (!def || def.partialOnly || def.structurePiece) return false;
  const opts = Array.isArray(def.options) ? def.options : [];
  const trainsWorker = opts.some(
    (o) => o && (o.kind === 'unit' || o.kind === 'worker') && isWorkerUnit(o.unitType || o.id, unitStatsUnits)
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

export function isProductionBuildingDef(def, id = '', unitStatsUnits = null) {
  if (
    id === 'citadel' ||
    id === 'barracks' ||
    id === 'archery_range' ||
    id === 'stables' ||
    id === 'siege_works'
  ) {
    return true;
  }
  if (isHqBuildingDef(def, id, unitStatsUnits)) return true;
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

export function resolveUnitTypeIdxFromStat(unitType, uStat = null, UnitTypeIndex = BASE_UNIT_TYPE_INDEX) {
  const idxMap = UnitTypeIndex || BASE_UNIT_TYPE_INDEX;
  if (unitType && Object.prototype.hasOwnProperty.call(idxMap, unitType)) {
    return idxMap[unitType];
  }
  if (uStat?.unitTypeIndex !== undefined && Number.isFinite(Number(uStat.unitTypeIndex))) {
    return Number(uStat.unitTypeIndex) | 0;
  }
  if (uStat?.isWorker) return idxMap.worker ?? 0;
  if (uStat?.isHero || unitType === 'hero') return idxMap.hero ?? 5;
  if (uStat?.isSiege || /ballista|catapult|trebuchet|siege/i.test(String(unitType || ''))) {
    return idxMap.ballista ?? 6;
  }
  if (uStat?.isMounted || uStat?.roleType === 'cavalry') return idxMap.cavalry ?? 4;
  if (uStat?.isRanged || uStat?.roleType === 'ranged') return idxMap.archer ?? 3;
  if (uStat?.roleType === 'spearman' || uStat?.roleType === 'pikeman') return idxMap.spearman ?? 2;
  return idxMap.swordsman ?? 1;
}

export function resolveRaceHqBuildingType(raceId = 'human', buildingDefs = {}, unitStatsUnits = null) {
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
  // 2. Dropoff + popCapBonus / worker / heroes_menu
  for (const [id, d] of entries) {
    if (isHqBuildingDef(d, id, unitStatsUnits)) return id;
  }
  // 3. Any building of that race that trains workers or has popCapBonus + dropoff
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
  const anyHq = Object.entries(buildingDefs).find(([id, d]) => isHqBuildingDef(d, id, unitStatsUnits));
  return anyHq ? anyHq[0] : 'citadel';
}

export function resolveRaceWorkerUnitType(raceId = 'human', unitStatsUnits = {}) {
  const race = raceId || 'human';
  if (!unitStatsUnits || typeof unitStatsUnits !== 'object') return 'worker';
  if (race === 'human' && unitStatsUnits.worker) return 'worker';

  const entries = Object.entries(unitStatsUnits).filter(
    ([, u]) => u && (u.race || 'human') === race
  );

  for (const [id, u] of entries) {
    if (u.isWorker) return id;
  }
  for (const [id, u] of entries) {
    if (Array.isArray(u.buildTraits) && u.buildTraits.includes('builder')) return id;
  }
  for (const [id] of entries) {
    if (/worker|builder|peasant|artisan|laborer/i.test(id)) return id;
  }

  return unitStatsUnits.worker ? 'worker' : 'worker';
}

export function resolveWorkerSpawnSpec(raceId = 'human', unitStatsUnits = {}) {
  const unitType = resolveRaceWorkerUnitType(raceId, unitStatsUnits);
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

export function resolveRaceBuildingByRole(raceId = 'human', buildingDefs = {}, role = 'house', unitStatsUnits = null) {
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
      return pred(ut, st);
    });

  if (role === 'hq') return resolveRaceHqBuildingType(race, buildingDefs, unitStatsUnits);

  if (role === 'house') {
    const byName = raceEntries.find(([id]) => /house|hut|tent|dwelling|quarters/i.test(id));
    if (byName) return byName[0];
    const byPop = raceEntries.find(([id, d]) => (d.popCapBonus | 0) > 0 && !isHqBuildingDef(d, id, unitStatsUnits));
    return byPop ? byPop[0] : null;
  }
  if (role === 'barracks') {
    const byName = raceEntries.find(([id]) => /barracks|hall|garrison|camp/i.test(id));
    if (byName && !isDropoffBuildingDef(byName[1], byName[0])) return byName[0];
    const byUnits = raceEntries.find(([, d]) =>
      matchStat(d.options, (_ut, st) => st && !st.isWorker && !st.isRanged && !st.isMounted && !st.isSiege)
    );
    return byUnits ? byUnits[0] : null;
  }
  if (role === 'archery_range') {
    const byName = raceEntries.find(([id]) => /archery|range|fletcher|bow/i.test(id));
    if (byName) return byName[0];
    const byUnits = raceEntries.find(([, d]) =>
      matchStat(d.options, (_ut, st) => st && st.isRanged && !st.isMounted && !st.isSiege)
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
