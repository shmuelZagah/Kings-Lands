/**
 * Kings Lands — Studio & Game Weapon Rules (src/tools/studio/weaponRules.js)
 *
 * Pure helpers over the shared `weaponTypes.json` data record + prefab definitions.
 * Legacy ids (`melee_short`, `melee_long`, `bow`, `thrown`, `shield`) resolve transparently
 * through `weaponTypes.aliases` so existing data & prefabs keep working without modification.
 */

let _defaultWeaponTypes = null;
export function registerDefaultWeaponTypes(wt) {
  _defaultWeaponTypes = wt && wt.types ? wt : null;
}

export const HAND_SOCKETS = Object.freeze(['weapon_socket_R', 'weapon_socket_L']);
/** Body points an item is carried on while it is NOT in a hand. They are plain joints of the unit (no meshes). */
export const STOW_SOCKETS = Object.freeze(['stow_back', 'stow_hip_R', 'stow_hip_L']);
export const EQUIPMENT_SOCKETS = Object.freeze([...HAND_SOCKETS, ...STOW_SOCKETS]);

const QUIVER_DEFAULT = { socket: 'quiver_back', gripOffset: [0, 0.02, -0.06], gripRotation: [0, 0, 0.18] };

export function weaponTypesOfData(dataOrWt = null) {
  if (dataOrWt && typeof dataOrWt === 'object') {
    if (dataOrWt.types && typeof dataOrWt.types === 'object') return dataOrWt;
    if (dataOrWt.weaponTypes?.types && typeof dataOrWt.weaponTypes.types === 'object') return dataOrWt.weaponTypes;
  }
  return _defaultWeaponTypes || { aliases: {}, rules: {}, fallbacks: {}, capabilities: { actions: [], formations: [], modes: [], parameterGroups: [] }, types: {} };
}

export function resolveWeaponTypeId(rawId, dataOrWt = null) {
  if (!rawId || typeof rawId !== 'string') return null;
  const wt = weaponTypesOfData(dataOrWt);
  const types = wt?.types || {};
  if (types[rawId]) return rawId;
  const aliased = wt?.aliases?.[rawId];
  if (aliased && types[aliased]) return aliased;
  return null;
}

export function weaponTypeDefOf(typeId, dataOrWt = null) {
  const wt = weaponTypesOfData(dataOrWt);
  const resolved = resolveWeaponTypeId(typeId, wt);
  return resolved ? wt?.types?.[resolved] || null : null;
}

export function weaponTypesList(dataOrWt = null) {
  const wt = weaponTypesOfData(dataOrWt);
  return Object.values(wt?.types || {});
}

export function rulesOf(dataOrWt = null) {
  const wt = weaponTypesOfData(dataOrWt);
  const r = wt?.rules || {};
  const types = {};
  for (const [id, tDef] of Object.entries(wt?.types || {})) {
    types[id] = { grants: Array.isArray(tDef?.grantsActions) ? tDef.grantsActions : [] };
  }
  return {
    always: r.alwaysActions || ['take_damage', 'die', 'knocked_down', 'victory_cheer'],
    types,
    twoHandedGrants: r.twoHandedGrants || ['block'],
    defaultAttack: r.defaultAttack ?? 'attack_slash',
    switchGrants: r.switchGrants || ['switch_weapon'],
    attackIds: (wt?.capabilities?.actions || []).filter((a) => a?.isAttack).map((a) => a.id)
  };
}

export const weaponTypeOf = (prefabDef, dataOrWt = null) =>
  resolveWeaponTypeId(prefabDef?.weaponType, dataOrWt);

/** Hands are defined by the weapon GROUP (type). A prefab-level `twoHanded` flag is only the fallback for a prefab without a group. */
export const isTwoHanded = (prefabDef, dataOrWt = null) => {
  const tDef = weaponTypeDefOf(prefabDef?.weaponType, dataOrWt);
  if (tDef) return Number(tDef.hands) === 2;
  return prefabDef?.twoHanded === true;
};

export function getStowDefault(typeId, dataOrWt = null) {
  const tDef = weaponTypeDefOf(typeId, dataOrWt);
  if (tDef?.stow && typeof tDef.stow === 'object') {
    return {
      socket: tDef.stow.socket || 'stow_back',
      gripOffset: Array.isArray(tDef.stow.gripOffset) ? tDef.stow.gripOffset : [0, 0, 0],
      gripRotation: Array.isArray(tDef.stow.gripRotation) ? tDef.stow.gripRotation : [0, 0, 0]
    };
  }
  return { socket: 'stow_back', gripOffset: [0, 0, 0], gripRotation: [0, 0, 0] };
}

/** Build stow map from registered/default weaponTypes data (used as fallback by studioGearAndPose). */
export function buildStowDefaultsMap(dataOrWt = null) {
  const wt = weaponTypesOfData(dataOrWt);
  const out = {};
  for (const [id, tDef] of Object.entries(wt?.types || {})) {
    if (tDef?.stow) out[id] = tDef.stow;
  }
  for (const [alias, target] of Object.entries(wt?.aliases || {})) {
    if (out[target] && !out[alias]) out[alias] = out[target];
  }
  return out;
}

export const STOW_DEFAULTS = new Proxy({}, {
  get(_t, prop) {
    if (typeof prop !== 'string') return undefined;
    return buildStowDefaultsMap()[prop];
  },
  ownKeys() {
    return Object.keys(buildStowDefaultsMap());
  },
  getOwnPropertyDescriptor(_t, prop) {
    const map = buildStowDefaultsMap();
    if (!(prop in map)) return undefined;
    return { enumerable: true, configurable: true, value: map[prop] };
  }
});

/**
 * LOADOUTS: a unit can switch between named sets of equipment (shield + sword <-> spear, bow <-> knife ...).
 */
export const MAIN_LOADOUT = 'main';
export const WEAPON_FEATURE_IDS = Object.freeze(['melee', 'ranged', 'block', 'build', 'mine', 'carry']);
export const MINE_RESOURCE_IDS = Object.freeze(['wood', 'stone', 'iron', 'coins']);
export const WEAPON_FEATURE_DEFS = Object.freeze({
  melee: {
    id: 'melee',
    label: 'Melee Weapon',
    icon: '⚔️',
    paramGroup: 'melee',
    actions: ['attack_slash', 'attack_thrust', 'attack_bash'],
    formations: ['shieldWall', 'spearWall', 'pikePhalanx', 'wedge'],
    modes: ['holdGround', 'chargeImpact']
  },
  ranged: {
    id: 'ranged',
    label: 'Ranged Weapon',
    icon: '🏹',
    paramGroup: 'ranged',
    actions: ['shoot_bow', 'throw_javelin', 'attack_bash'],
    formations: ['skirmishCircle'],
    modes: ['fireAtWill', 'holdGround', 'skirmishKite']
  },
  block: {
    id: 'block',
    label: 'Block',
    icon: '🛡️',
    paramGroup: 'block',
    actions: ['block'],
    formations: ['shieldWall', 'spearWall', 'pikePhalanx'],
    modes: ['holdGround']
  },
  build: {
    id: 'build',
    label: 'Build',
    icon: '🔨',
    paramGroup: 'builds',
    actions: ['worker_build'],
    formations: [],
    modes: []
  },
  mine: {
    id: 'mine',
    label: 'Mine',
    icon: '⛏️',
    paramGroup: 'mine',
    actions: ['worker_chop', 'worker_mine'],
    formations: [],
    modes: []
  },
  carry: {
    id: 'carry',
    label: 'Carry',
    icon: '🎒',
    paramGroup: 'carry',
    actions: [],
    formations: [],
    modes: []
  }
});

function cleanUniqueStrings(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const raw of list) {
    const s = String(raw ?? '').trim();
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

function cleanMineResources(list) {
  if (!Array.isArray(list)) return [];
  const set = new Set(list.map((r) => String(r ?? '').trim()).filter((r) => MINE_RESOURCE_IDS.includes(r)));
  return MINE_RESOURCE_IDS.filter((r) => set.has(r));
}

/**
 * Resolves the canonical features of a weapon type definition, supporting both the new
 * `tDef.features` schema and legacy standalone fields (`isWorkTool`, `miningTypes`, `isPassive`, `carryBonus`, `parameterGroups`, `isRanged`).
 */
export function resolveWeaponFeatures(tDef) {
  if (!tDef || typeof tDef !== 'object') {
    return { melee: false, ranged: false, block: false, build: null, mine: null, carry: null };
  }
  if (tDef.features && typeof tDef.features === 'object') {
    const f = tDef.features;
    const melee = Boolean(f.melee);
    const ranged = Boolean(f.ranged);
    const block = Boolean(f.block);
    let build = null;
    if (f.build === true || (f.build && typeof f.build === 'object' && f.build.enabled !== false)) {
      const bObj = typeof f.build === 'object' ? f.build : {};
      build = {
        enabled: true,
        traits: cleanUniqueStrings(bObj.traits),
        label: String(bObj.label ?? '').trim() || 'Builder'
      };
    }
    let mine = null;
    if (f.mine === true || (f.mine && typeof f.mine === 'object' && f.mine.enabled !== false)) {
      const mObj = typeof f.mine === 'object' ? f.mine : {};
      mine = {
        enabled: true,
        resources: cleanMineResources(mObj.resources)
      };
    }
    let carry = null;
    if (f.carry === true || (f.carry && typeof f.carry === 'object' && f.carry.enabled !== false)) {
      const cObj = typeof f.carry === 'object' ? f.carry : {};
      carry = {
        enabled: true,
        bonus: Math.max(0, Math.round(Number(cObj.bonus ?? cObj.carryBonus ?? 0) || 0)),
        passive: cObj.passive !== false
      };
    }
    return { melee, ranged, block, build, mine, carry };
  }

  // Legacy migration fallback when `features` is not yet stored on `tDef`
  const pg = new Set(Array.isArray(tDef.parameterGroups) ? tDef.parameterGroups : []);
  const ga = new Set(Array.isArray(tDef.grantsActions) ? tDef.grantsActions : []);
  const hasLegacyMining = Array.isArray(tDef.miningTypes) && tDef.miningTypes.length > 0;
  const hasLegacyCarry = (Number(tDef.carryBonus) || 0) > 0;

  const ranged = Boolean(tDef.isRanged || pg.has('ranged') || ga.has('shoot_bow') || ga.has('throw_javelin'));
  const melee = Boolean(
    pg.has('melee') ||
    (!ranged && !tDef.isWorkTool && !hasLegacyCarry && (ga.has('attack_slash') || ga.has('attack_thrust')))
  );
  const block = Boolean(pg.has('block') || (!pg.size && ga.has('block')));
  const isBuild = Boolean(tDef.isWorkTool || pg.has('builds') || ga.has('worker_build'));
  const build = isBuild
    ? {
        enabled: true,
        traits: cleanUniqueStrings(Array.isArray(tDef.buildTraits) ? tDef.buildTraits : ['builder']),
        label: String(tDef.buildLabel || 'Builder').trim() || 'Builder'
      }
    : null;
  const mine = hasLegacyMining
    ? { enabled: true, resources: cleanMineResources(tDef.miningTypes) }
    : null;
  const carry = hasLegacyCarry
    ? {
        enabled: true,
        bonus: Math.max(0, Math.round(Number(tDef.carryBonus) || 0)),
        passive: Boolean(tDef.isPassive)
      }
    : null;

  return { melee, ranged, block, build, mine, carry };
}

/** Keeps derived compatibility fields (`isRanged`, `parameterGroups`) aligned with `tDef.features`. */
export function syncWeaponTypeDerivedFields(tDef) {
  if (!tDef || typeof tDef !== 'object') return tDef;
  const f = resolveWeaponFeatures(tDef);
  tDef.isRanged = Boolean(f.ranged);
  const pg = [];
  if (f.melee) pg.push('melee');
  if (f.ranged) pg.push('ranged');
  if (f.block) pg.push('block');
  if (f.build) pg.push('builds');
  tDef.parameterGroups = pg;
  return tDef;
}

/**
 * Migrates a weapon type definition to the canonical `tDef.features` format
 * and strips legacy standalone fields (`isWorkTool`, `miningTypes`, `isPassive`, `carryBonus`).
 */
export function migrateWeaponTypeDef(tDef) {
  if (!tDef || typeof tDef !== 'object') return tDef;
  const f = resolveWeaponFeatures(tDef);
  tDef.features = {
    melee: Boolean(f.melee),
    ranged: Boolean(f.ranged),
    block: Boolean(f.block),
    build: f.build ? { enabled: true, traits: [...f.build.traits], label: f.build.label } : false,
    mine: f.mine ? { enabled: true, resources: [...f.mine.resources] } : false,
    carry: f.carry ? { enabled: true, bonus: f.carry.bonus, passive: f.carry.passive } : false
  };
  delete tDef.isWorkTool;
  delete tDef.miningTypes;
  delete tDef.isPassive;
  delete tDef.carryBonus;
  delete tDef.buildTraits;
  delete tDef.buildLabel;
  syncWeaponTypeDerivedFields(tDef);
  return tDef;
}

/**
 * Toggles or configures a single feature on a weapon type in the lab,
 * keeping its animations (`grantsActions`), formations, modes, and derived fields consistent.
 */
export function setWeaponTypeFeature(tDef, featureKey, enabled, config = null) {
  if (!tDef || typeof tDef !== 'object' || !WEAPON_FEATURE_IDS.includes(featureKey)) return tDef;
  migrateWeaponTypeDef(tDef);
  const f = tDef.features;
  const grants = new Set(Array.isArray(tDef.grantsActions) ? tDef.grantsActions : []);
  const opensF = new Set(Array.isArray(tDef.opensFormations) ? tDef.opensFormations : []);
  const opensM = new Set(Array.isArray(tDef.opensModes) ? tDef.opensModes : []);

  if (featureKey === 'melee') {
    f.melee = Boolean(enabled);
    if (f.melee) {
      if (!grants.has('attack_slash') && !grants.has('attack_thrust') && !grants.has('attack_bash')) {
        grants.add('attack_slash');
      }
      if (!opensM.has('holdGround')) opensM.add('holdGround');
    } else {
      grants.delete('attack_slash');
      grants.delete('attack_thrust');
      if (!f.ranged) grants.delete('attack_bash');
      opensF.delete('wedge');
      if (!f.block) {
        opensF.delete('shieldWall');
        opensF.delete('spearWall');
        opensF.delete('pikePhalanx');
        opensM.delete('holdGround');
      }
      opensM.delete('chargeImpact');
    }
  } else if (featureKey === 'ranged') {
    f.ranged = Boolean(enabled);
    if (f.ranged) {
      if (!grants.has('shoot_bow') && !grants.has('throw_javelin')) {
        grants.add('shoot_bow');
      }
      if (!opensM.has('fireAtWill')) opensM.add('fireAtWill');
    } else {
      grants.delete('shoot_bow');
      grants.delete('throw_javelin');
      if (!f.melee) grants.delete('attack_bash');
      opensF.delete('skirmishCircle');
      opensM.delete('fireAtWill');
      opensM.delete('skirmishKite');
      if (!f.melee && !f.block) opensM.delete('holdGround');
    }
  } else if (featureKey === 'block') {
    f.block = Boolean(enabled);
    if (f.block) {
      grants.add('block');
      if (!opensM.has('holdGround')) opensM.add('holdGround');
    } else {
      grants.delete('block');
      if (!f.melee) {
        opensF.delete('shieldWall');
        opensF.delete('spearWall');
        opensF.delete('pikePhalanx');
        if (!f.ranged) opensM.delete('holdGround');
      }
    }
  } else if (featureKey === 'build') {
    if (enabled) {
      const prev = f.build && typeof f.build === 'object' ? f.build : null;
      const traits = config?.traits !== undefined ? cleanUniqueStrings(config.traits) : (prev ? [...prev.traits] : ['builder']);
      const label = config?.label !== undefined ? (String(config.label).trim() || 'Builder') : (prev?.label || 'Builder');
      f.build = { enabled: true, traits, label };
      grants.add('worker_build');
    } else {
      f.build = false;
      grants.delete('worker_build');
    }
  } else if (featureKey === 'mine') {
    if (enabled) {
      const prev = f.mine && typeof f.mine === 'object' ? f.mine : null;
      const resources = config?.resources !== undefined
        ? cleanMineResources(config.resources)
        : (prev && prev.resources.length ? [...prev.resources] : ['wood']);
      f.mine = { enabled: true, resources };
      if (resources.includes('wood')) grants.add('worker_chop');
      else grants.delete('worker_chop');
      if (resources.some((r) => r !== 'wood')) grants.add('worker_mine');
      else grants.delete('worker_mine');
    } else {
      f.mine = false;
      grants.delete('worker_chop');
      grants.delete('worker_mine');
    }
  } else if (featureKey === 'carry') {
    if (enabled) {
      const prev = f.carry && typeof f.carry === 'object' ? f.carry : null;
      const bonus = config?.bonus !== undefined
        ? Math.max(0, Math.round(Number(config.bonus) || 0))
        : (prev ? prev.bonus : 40);
      const passive = config?.passive !== undefined ? Boolean(config.passive) : (prev ? prev.passive : true);
      f.carry = { enabled: true, bonus, passive };
    } else {
      f.carry = false;
    }
  }

  tDef.grantsActions = [...grants];
  tDef.opensFormations = [...opensF];
  tDef.opensModes = [...opensM];
  syncWeaponTypeDerivedFields(tDef);
  return tDef;
}

export function loadoutsOf(unitDef) {
  const out = [{ id: MAIN_LOADOUT, label: 'Main', equipment: unitDef?.equipment || {} }];
  for (const [id, l] of Object.entries(unitDef?.loadouts || {})) out.push({ id, label: l?.label || id, equipment: l?.equipment || {} });
  return out;
}
export const equipmentOf = (unitDef, loadoutId) => (!loadoutId || loadoutId === MAIN_LOADOUT ? (unitDef?.equipment || {}) : (unitDef?.loadouts?.[loadoutId]?.equipment || {}));

function resolveEntryWeaponTypeId(entry, prefabs, wt) {
  if (!entry || typeof entry !== 'object') return null;
  if (entry.weaponType) {
    const resolved = resolveWeaponTypeId(entry.weaponType, wt);
    if (resolved) return resolved;
  }
  if (entry.prefab && entry.prefab !== 'none') {
    return weaponTypeOf(prefabs?.[entry.prefab], wt);
  }
  return null;
}

/**
 * Resolves all accumulated combat & work abilities for a unit in a specific loadout
 * (`0` / `'main'` or `1` / `'loadout2'`).
 * - Active gear set determines melee, ranged, block, build, mine, and active carry.
 * - Items in OTHER gear sets contribute ONLY if they have passive Carry (`features.carry.passive !== false` or legacy `isPassive`).
 * - Stowed copies generated by `restow` (`entry.auto === true`) never duplicate active hand weapons across sets.
 */
export function resolveUnitAbilities(
  unitStatDef = null,
  unitVisualDef = null,
  visualsData = null,
  loadoutIdOrIdx = MAIN_LOADOUT,
  weaponTypesData = null
) {
  const wt = weaponTypesOfData(weaponTypesData || visualsData);
  const typesMap = wt?.types || {};
  const prefabs = visualsData?.prefabs || {};
  const uStat = unitStatDef || {};
  const uVis = unitVisualDef || visualsData?.units?.[uStat.id] || {};
  const lds = loadoutsOf(uVis);

  let targetLoadoutId = MAIN_LOADOUT;
  if (typeof loadoutIdOrIdx === 'number') {
    const idx = loadoutIdOrIdx | 0;
    targetLoadoutId = idx > 0 && lds[idx] ? lds[idx].id : MAIN_LOADOUT;
  } else if (typeof loadoutIdOrIdx === 'string' && loadoutIdOrIdx) {
    targetLoadoutId = lds.some((l) => l.id === loadoutIdOrIdx) ? loadoutIdOrIdx : MAIN_LOADOUT;
  }

  const activeTypeIds = [];
  const activeTypeSet = new Set();
  const activeDefs = [];
  const passiveCarryDefs = [];

  for (const ld of lds) {
    const isActiveLd = ld.id === targetLoadoutId;
    for (const [sock, entry] of Object.entries(ld.equipment || {})) {
      if (!entry || entry.auto) continue;
      // Non-hand sockets count only when they explicitly hold/resolve a weaponType (e.g. wearable pack/carrier)
      if (!HAND_SOCKETS.includes(sock) && !entry.weaponType && !prefabs?.[entry.prefab]?.weaponType) continue;
      const tId = resolveEntryWeaponTypeId(entry, prefabs, wt);
      const tDef = tId ? typesMap[tId] : null;
      if (!tDef) continue;
      if (isActiveLd) {
        if (!activeTypeSet.has(tId)) {
          activeTypeSet.add(tId);
          activeTypeIds.push(tId);
        }
        activeDefs.push(tDef);
      } else {
        const f = resolveWeaponFeatures(tDef);
        if (f.carry && f.carry.passive) {
          passiveCarryDefs.push(tDef);
        }
      }
    }
  }

  // Fallback for built-in units without visual hand equipment in Main (e.g. siege ballista)
  if (activeDefs.length === 0 && targetLoadoutId === MAIN_LOADOUT) {
    const fb = wt?.fallbacks || {};
    const fbIds = [];
    const byUnit = uStat?.id ? fb.byUnitId?.[uStat.id] : null;
    if (Array.isArray(byUnit) && byUnit.length > 0) {
      fbIds.push(...byUnit);
    } else if (uStat?.isSiege) {
      fbIds.push(...(fb.siege || []));
    } else if (uStat?.isRanged) {
      fbIds.push(...(fb.rangedNonSiege || []));
    }
    for (const rawT of fbIds) {
      const tId = resolveWeaponTypeId(rawT, wt);
      const tDef = tId ? typesMap[tId] : null;
      if (!tDef) continue;
      if (!activeTypeSet.has(tId)) {
        activeTypeSet.add(tId);
        activeTypeIds.push(tId);
      }
      activeDefs.push(tDef);
    }
  }

  let canMelee = false;
  let canRanged = Boolean(uStat?.isSiege);
  let canBlock = false;
  let canBuild = false;
  let canCarry = false;
  let carryBonus = 0;
  const buildTraitsSet = new Set();
  const buildLabelsSet = new Set();
  const miningResourcesSet = new Set();

  for (const tDef of activeDefs) {
    const f = resolveWeaponFeatures(tDef);
    if (f.melee) canMelee = true;
    if (f.ranged) canRanged = true;
    if (f.block) canBlock = true;
    if (f.build) {
      canBuild = true;
      for (const tr of f.build.traits) buildTraitsSet.add(tr);
      if (f.build.label) buildLabelsSet.add(f.build.label);
    }
    if (f.mine) {
      for (const res of f.mine.resources) miningResourcesSet.add(res);
    }
    if (f.carry) {
      canCarry = true;
      carryBonus += f.carry.bonus;
    }
  }

  for (const tDef of passiveCarryDefs) {
    const f = resolveWeaponFeatures(tDef);
    if (f.carry && f.carry.passive) {
      canCarry = true;
      carryBonus += f.carry.bonus;
    }
  }

  const miningResources = MINE_RESOURCE_IDS.filter((r) => miningResourcesSet.has(r));
  const canMine = miningResources.length > 0;
  const parameterGroups = [];
  if (canMelee) parameterGroups.push('melee');
  if (canRanged) parameterGroups.push('ranged');
  if (canBlock) parameterGroups.push('block');
  if (canBuild) parameterGroups.push('builds');
  if (canMine) parameterGroups.push('mine');
  if (canCarry) parameterGroups.push('carry');

  return {
    loadoutId: targetLoadoutId,
    weaponTypes: activeTypeIds,
    canMelee,
    canRanged,
    isRangedLoadout: canRanged,
    canBlock,
    canBuild,
    buildTraits: [...buildTraitsSet],
    buildLabels: [...buildLabelsSet],
    canMine,
    miningResources,
    canCarry,
    carryBonus,
    canFight: canMelee || canRanged,
    canWork: canBuild || canMine,
    parameterGroups
  };
}

/**
 * Compatibility helper returning `{ work, mining, carryBonus, buildTraits, buildLabels }`.
 * When `loadoutIdOrIdx` is omitted (`null`), checks `main` active items + passive items across other loadouts
 * (including legacy `isPassive` work/mine items for older tests).
 */
export function workToolsOf(unitDef, prefabs, dataOrWt = null, loadoutIdOrIdx = null) {
  const wt = weaponTypesOfData(dataOrWt);
  if (loadoutIdOrIdx !== null) {
    const ab = resolveUnitAbilities(null, unitDef, { prefabs }, loadoutIdOrIdx, wt);
    return {
      work: ab.canBuild,
      mining: ab.miningResources,
      carryBonus: ab.carryBonus,
      buildTraits: ab.buildTraits,
      buildLabels: ab.buildLabels
    };
  }
  let work = false;
  let carryBonus = 0;
  const mining = new Set();
  const buildTraits = new Set();
  const buildLabels = new Set();
  for (const ld of loadoutsOf(unitDef)) {
    for (const entry of Object.values(ld.equipment || {})) {
      if (!entry || entry.auto) continue;
      const id = resolveEntryWeaponTypeId(entry, prefabs, wt);
      const def = id ? wt?.types?.[id] : null;
      if (!def) continue;
      const f = resolveWeaponFeatures(def);
      const isPassiveCarryOrLegacy = Boolean(def.isPassive || f.carry?.passive);
      if (ld.id !== MAIN_LOADOUT && !isPassiveCarryOrLegacy) continue;
      if (ld.id === MAIN_LOADOUT || def.isPassive) {
        if (f.build) {
          work = true;
          for (const tr of f.build.traits) buildTraits.add(tr);
          if (f.build.label) buildLabels.add(f.build.label);
        }
        if (f.mine) {
          for (const r of f.mine.resources) mining.add(r);
        }
      }
      if (f.carry) carryBonus += f.carry.bonus;
    }
  }
  return {
    work,
    mining: MINE_RESOURCE_IDS.filter((r) => mining.has(r)),
    carryBonus,
    buildTraits: [...buildTraits],
    buildLabels: [...buildLabels]
  };
}
/** A unit shaped as if `loadoutId` were its only equipment: lets the single-loadout helpers below work per loadout. */
export const asLoadout = (unitDef, loadoutId) => ({ ...unitDef, equipment: equipmentOf(unitDef, loadoutId) });

/** Items currently in the unit's hands: [{ socket, id, def, type, twoHanded }] */
export function heldItems(data, unitDef) {
  const wt = weaponTypesOfData(data);
  const out = [];
  for (const socket of HAND_SOCKETS) {
    const entry = unitDef?.equipment?.[socket];
    const id = entry?.prefab;
    const def = id ? data?.prefabs?.[id] : null;
    const explicitType = entry?.weaponType ? resolveWeaponTypeId(entry.weaponType, wt) : null;
    const type = explicitType || weaponTypeOf(def, wt);
    if (def || type) {
      const tDef = type ? wt?.types?.[type] : null;
      out.push({ socket, id: id || type, def, type, twoHanded: tDef ? Number(tDef.hands) === 2 : def?.twoHanded === true });
    }
  }
  return out;
}

/** The hand that cannot hold anything because the other one holds a two-handed weapon (or null). */
export function lockedHand(_data, _unitDef) {
  return null;
}

/** Two one-handed melee weapons of the same type, one per hand. */
export function isDualWield(data, unitDef) {
  const wt = weaponTypesOfData(data);
  const held = heldItems(data, unitDef);
  if (held.length !== 2) return false;
  if (held.some((h) => h.twoHanded || Number(wt?.types?.[h.type]?.hands) === 2)) return false;
  if (!held[0].type || held[0].type !== held[1].type) return false;
  const tDef = wt?.types?.[held[0].type];
  const f = resolveWeaponFeatures(tDef);
  return Boolean(tDef && !f.ranged && f.melee);
}

/**
 * Which actions does this unit have, and why?
 * Returns { actions: [base...] (ACTION order), why: { base: ['sword (melee_one_hand)', ...] } }
 */
export function grantedActions(data, unitDef, actionOrder = [], { allLoadouts = false } = {}) {
  const wt = weaponTypesOfData(data);
  const rules = rulesOf(wt);
  const why = {};
  const give = (action, reason) => { if (!(why[action] = why[action] || []).includes(reason)) why[action].push(reason); };
  for (const a of rules.always || []) give(a, 'everyone');
  const sets = allLoadouts ? loadoutsOf(unitDef).map((l) => asLoadout(unitDef, l.id)) : [unitDef];
  for (const u of sets) {
    for (const h of heldItems({ prefabs: data?.prefabs, weaponTypes: wt }, u)) {
      for (const a of rules.types?.[h.type]?.grants || []) give(a, `${h.id} (${h.type})`);
      if (h.twoHanded) for (const a of rules.twoHandedGrants || []) give(a, `${h.id} (two-handed)`);
    }
  }
  const ATTACKS = rules.attackIds?.length ? rules.attackIds : ['attack_slash', 'attack_thrust', 'shoot_bow', 'throw_javelin', 'attack_bash'];
  const dflt = rules.defaultAttack;
  if (dflt && !Object.keys(why).some((a) => ATTACKS.includes(a))) give(dflt, 'default attack');
  if (allLoadouts && loadoutsOf(unitDef).length > 1) for (const a of rules.switchGrants || ['switch_weapon']) give(a, 'several loadouts');
  const keys = Object.keys(why);
  const actions = [...actionOrder.filter((a) => keys.includes(a)), ...keys.filter((a) => !actionOrder.includes(a))];
  return { actions, why };
}

/** Does the unit's body already have a mesh whose name matches (e.g. an archer's built-in quiver)? */
export function bodyHasMesh(unitDef, re) {
  const walk = (tree) => Object.values(tree || {}).some((n) => n && ((n.meshes || []).some((m) => re.test(m?.name || '')) || walk(n.children)));
  return walk(unitDef?.hierarchy) || walk(unitDef?.mountHierarchy);
}

/**
 * Work out what each loadout carries on its body (back / hips) and write it into the equipment as `auto: true` entries:
 *   - the weapons the OTHER loadout holds in its hands, and
 *   - any companion configured on a weapon type in hand (e.g. companion: 'quiver').
 */
export function restow(data, unitDef) {
  const wt = weaponTypesOfData(data);
  const added = [];
  const lds = loadoutsOf(unitDef);
  for (const l of lds) {
    const eq = l.equipment;
    const prev = {};
    for (const sk of [...STOW_SOCKETS, 'quiver_back']) if (eq[sk]?.auto) { prev[`${sk}|${eq[sk].prefab}`] = eq[sk]; delete eq[sk]; }
    if (eq.stow_back && /^quiver/i.test(eq.stow_back.prefab || '')) {
      if (!eq.quiver_back) eq.quiver_back = { ...eq.stow_back };
      delete eq.stow_back;
    }
    const wanted = [];
    const companionOfEntry = (entry) => {
      if (!entry) return null;
      const tId = entry.weaponType
        ? resolveWeaponTypeId(entry.weaponType, wt)
        : (entry.prefab ? weaponTypeOf(data?.prefabs?.[entry.prefab], wt) : null);
      return tId ? wt?.types?.[tId]?.companion || null : null;
    };
    const needsQuiver = lds.some((anyLd) =>
      HAND_SOCKETS.some((hs) => companionOfEntry(anyLd.equipment?.[hs]) === 'quiver')
    );
    if (needsQuiver) {
      const existingQuiver = eq.quiver_back?.prefab || '';
      if (!existingQuiver && data?.prefabs?.quiver) {
        eq.quiver_back = {
          prefab: 'quiver',
          gripOffset: [...QUIVER_DEFAULT.gripOffset],
          gripRotation: [...QUIVER_DEFAULT.gripRotation],
          auto: true
        };
      }
    } else if (eq.quiver_back?.auto) {
      delete eq.quiver_back;
    }
    for (const o of lds) {
      if (o.id === l.id) continue;
      for (const hs of HAND_SOCKETS) {
        const id = o.equipment?.[hs]?.prefab;
        const def = id && data?.prefabs?.[id];
        if (def) {
          const tId = weaponTypeOf(def, wt);
          wanted.push({ id, d: getStowDefault(tId, wt) });
        }
      }
    }
    const have = new Set(Object.values(eq).map((e) => e?.prefab).filter(Boolean));
    for (const w of wanted) {
      if (have.has(w.id)) continue;
      const socket = [w.d.socket, ...STOW_SOCKETS].find((sk) => !eq[sk]);
      if (!socket) continue;
      const old = prev[`${socket}|${w.id}`];
      eq[socket] = { prefab: w.id, gripOffset: [...(old?.gripOffset || w.d.gripOffset)], gripRotation: [...(old?.gripRotation || w.d.gripRotation)], auto: true };
      have.add(w.id);
      if (!old) added.push({ loadout: l.id, socket, id: w.id });
    }
  }
  return added;
}

/** Kept for older callers: re-stow everything, report what was added to `loadoutId`. */
export function autoStow(data, unitDef, loadoutId) {
  return restow(data, unitDef).filter((a) => a.loadout === (loadoutId || MAIN_LOADOUT));
}
