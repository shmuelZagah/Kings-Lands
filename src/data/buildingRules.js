import { isIconData } from './iconData.js';
/**
 * Kings Lands — building rules that are plain data on a building definition (src/data/buildingRules.js)
 *
 *   category   : id from `buildings.buildingCategories` ([{ id, name }]) — which circle of the worker's build menu holds it
 *   requires   : [{ building, level }] — the team must own a COMPLETED `building` of at least `level` before this one can be placed
 *   maxGarrison / garrisonRangeBonusMeters / garrisonCanShoot : squads may enter; extra shooting range; whether those inside shoot
 *   abilities  : [{ type, radiusMeters, ...params }] — area abilities (see ABILITY_TYPES)
 *
 * Pure functions only (no DOM, no sim state) so the sim, the AI, the HUD and the lab share one definition.
 */

export const DEFAULT_GARRISON_RANGE_BONUS_METERS = 6;   // the old fixed "tower elevation" bonus

/** Ability types a building can have. `color` = the range ring shown on hover / selection. */
export const ABILITY_TYPES = {
  heal_aura: {
    label: 'Healing',
    color: 0x2dd4bf,
    fields: [
      { key: 'healPerTick', label: 'Heal / pulse', def: 3, step: 1, min: 1, max: 100, hint: 'Health restored to each unit at every pulse.' },
      { key: 'healPulseIntervalTicks', label: 'Pulse (ticks)', def: 10, step: 1, min: 2, max: 100, hint: 'Time between two heals. 20 ticks = 1 second, so a smaller number heals faster.' },
      { key: 'outOfCombatDelaySec', label: 'Out of combat (s)', def: 3, step: 0.5, min: 0, max: 30, hint: 'Seconds a unit must stay out of fighting before it gets healed. 0 = heals during combat too.' },
      { key: 'reinforceIntervalTicks', label: 'Respawn (ticks)', def: 70, step: 5, min: 10, max: 400, hint: 'Time between two FREE replacements of fallen soldiers in a squad inside the range. 20 ticks = 1 second.' }
    ]
  },
  // Percent values: +20 = 20% more. Heroes' own banner auras keep the shared +20% attack / +20% defense.
  buff_aura: {
    label: 'Battle boost',
    color: 0xd97706,
    fields: [
      { key: 'attackPercent', label: 'Attack (%)', def: 20, step: 5, min: 0, max: 200, hint: 'Extra damage dealt by allied units inside the range.' },
      { key: 'defensePercent', label: 'Defense (%)', def: 20, step: 5, min: 0, max: 200, hint: 'Extra armor of allied units inside the range.' },
      { key: 'rangePercent', label: 'Firing range (%)', def: 0, step: 5, min: 0, max: 200, hint: 'Extra shooting range of allied ranged units inside the range.' }
    ]
  }
};

export function newAbility(type) {
  const t = ABILITY_TYPES[type];
  if (!t) return null;
  const a = { type };
  for (const f of t.fields) a[f.key] = f.def;
  return a;
}

export function getBuildingAbilities(def) {
  const list = def?.abilities;
  if (!Array.isArray(list)) return [];
  return list.filter((a) => a && ABILITY_TYPES[a.type]);
}

export function getAbility(def, type) {
  return getBuildingAbilities(def).find((a) => a.type === type) || null;
}

/** Value of one ability field, with the type's default when it is missing. */
export function abilityValue(ability, key) {
  if (ability && Number.isFinite(Number(ability[key]))) return Number(ability[key]);
  const f = ABILITY_TYPES[ability?.type]?.fields.find((x) => x.key === key);
  return f ? f.def : 0;
}

export const DEFAULT_ABILITY_RADIUS_METERS = 22;

/** ONE radius for every ability of the building (healing, defense, attack, firing range): `def.abilityRadiusMeters`.
 *  Old data that kept a radius inside each ability: the biggest of them. 0 when the building has no ability. */
export function abilityRadius(def) {
  const abilities = getBuildingAbilities(def);
  if (!abilities.length) return 0;
  const own = Number(def?.abilityRadiusMeters);
  if (Number.isFinite(own) && own > 0) return own;
  let r = 0;
  for (const a of abilities) r = Math.max(r, Number(a.radiusMeters) || 0);
  return r || DEFAULT_ABILITY_RADIUS_METERS;
}
export const abilityMaxRadius = abilityRadius;

export function abilityRingColor(def) {
  const first = getBuildingAbilities(def)[0];
  return first ? ABILITY_TYPES[first.type].color : 0x38bdf8;
}

/** Old flat fields (auraRadiusMeters, healPerTick ...) -> abilities. Used once, when old saved data is loaded. */
export function legacyAbilitiesFromDef(def) {
  if (!def || Array.isArray(def.abilities)) return null;
  const out = [];
  if (def.healPerTick !== undefined || def.reinforceIntervalTicks !== undefined) {
    const a = newAbility('heal_aura');
    a.radiusMeters = Number(def.auraRadiusMeters) || DEFAULT_ABILITY_RADIUS_METERS;   // old data: the shared radius is read from here
    for (const k of ['healPerTick', 'healPulseIntervalTicks', 'outOfCombatDelaySec', 'reinforceIntervalTicks']) {
      if (Number.isFinite(Number(def[k]))) a[k] = Number(def[k]);
    }
    out.push(a);
  }
  if (def.damageBonusPermille !== undefined || def.defenseBonusPermille !== undefined) {
    const a = newAbility('buff_aura');
    a.radiusMeters = Number(def.auraRadiusMeters) || 26;
    out.push(a);
  }
  return out.length ? out : null;
}

export const LEGACY_ABILITY_KEYS = [
  'isPassiveAoE', 'auraRadiusMeters', 'healPerTick', 'healPulseIntervalTicks', 'outOfCombatDelaySec',
  'reinforceIntervalTicks', 'reinforceCostPermille', 'damageBonusPermille', 'defenseBonusPermille', 'moraleRegenBonusPermille'
];

// ---- garrison ------------------------------------------------------------------------------------------------------
export function canGarrison(def) { return (def?.maxGarrison | 0) > 0; }
export function garrisonRangeBonusMeters(def) {
  const v = Number(def?.garrisonRangeBonusMeters);
  return Number.isFinite(v) ? Math.max(0, v) : DEFAULT_GARRISON_RANGE_BONUS_METERS;
}
export function garrisonCanShoot(def) { return def?.garrisonCanShoot !== false; }

// ---- requirements --------------------------------------------------------------------------------------------------
export function normalizeRequires(requires) {
  if (!Array.isArray(requires)) return [];
  const out = [];
  for (const r of requires) {
    if (!r || typeof r.building !== 'string' || !r.building) continue;
    out.push({ building: r.building, level: Math.max(1, Math.min(10, Number(r.level) | 0 || 1)) });
  }
  return out;
}

/**
 * Requirements the team does not meet yet.
 * `buildings` = iterable of { team, type, isCompleted, level } (sim buildings or snapshot buildings); `buildingDefs` = all definitions.
 */
export function unmetRequirements(def, buildings, team, buildingDefs = null) {
  // a requirement on a building that no longer exists is ignored (it could never be met)
  const req = normalizeRequires(def?.requires).filter((r) => !buildingDefs || buildingDefs[r.building]);
  if (!req.length) return [];
  const best = new Map();   // type -> highest completed level owned by the team
  for (const b of buildings || []) {
    if (!b || b.team !== team || !b.isCompleted) continue;
    const lv = Math.max(1, b.level | 0 || 1);
    if (lv > (best.get(b.type) || 0)) best.set(b.type, lv);
  }
  return req.filter((r) => (best.get(r.building) || 0) < r.level);
}

// ---- categories ----------------------------------------------------------------------------------------------------
export function normalizeCategories(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const c of list) {
    const id = typeof c?.id === 'string' ? c.id : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const cat = { id, name: String(c.name || id) };
    // Optional picture shown as the category's title in the worker menu: a small data: image (set in the lab).
    if (isIconData(c.icon)) cat.icon = c.icon;
    out.push(cat);
  }
  return out;
}

export function categoryIdFromName(name, existing = []) {
  const base = String(name || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'category';
  const ids = new Set(existing.map((c) => c.id));
  let id = base;
  for (let i = 2; ids.has(id); i++) id = `${base}_${i}`;
  return id;
}

export function getBuildingCategoriesForRace(buildingsData, raceId = null) {
  const byRace = buildingsData?.buildingCategoriesByRace;
  if (raceId && byRace && Object.prototype.hasOwnProperty.call(byRace, raceId)) {
    return normalizeCategories(byRace[raceId]);
  }
  if (!raceId || raceId === 'human') {
    return normalizeCategories(buildingsData?.buildingCategories);
  }
  return [];
}

export function setBuildingCategoriesForRace(buildingsData, raceId = null, list = []) {
  if (!buildingsData || typeof buildingsData !== 'object') return [];
  const norm = normalizeCategories(list);
  if (raceId && raceId !== 'shared') {
    if (!buildingsData.buildingCategoriesByRace || typeof buildingsData.buildingCategoriesByRace !== 'object' || Array.isArray(buildingsData.buildingCategoriesByRace)) {
      buildingsData.buildingCategoriesByRace = {};
    }
    buildingsData.buildingCategoriesByRace[raceId] = norm;
  } else {
    buildingsData.buildingCategories = norm;
  }
  return norm;
}

export function normalizeBuildingCategoriesByRace(byRace) {
  if (!byRace || typeof byRace !== 'object' || Array.isArray(byRace)) return undefined;
  const out = {};
  for (const [r, list] of Object.entries(byRace)) {
    if (!r || !Array.isArray(list)) continue;
    out[r] = normalizeCategories(list);
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * Menu groups: one per category that has buildings, in the category list order; buildings without a (known) category
 * share one last group with id ''. Empty groups are not returned.
 */
export function groupBuildingsByCategory(buildingDefs, categories, includeFn = () => true) {
  const cats = normalizeCategories(categories);
  const known = new Set(cats.map((c) => c.id));
  const groups = new Map(cats.map((c) => [c.id, { id: c.id, name: c.name, icon: c.icon || null, buildingIds: [] }]));
  const rest = { id: '', name: '', buildingIds: [] };
  for (const [id, def] of Object.entries(buildingDefs || {})) {
    if (!def || !includeFn(id, def)) continue;
    if (def.category && known.has(def.category)) groups.get(def.category).buildingIds.push(id);
    else rest.buildingIds.push(id);
  }
  const out = [...groups.values()].filter((g) => g.buildingIds.length);
  if (rest.buildingIds.length) out.push(rest);
  return out;
}
