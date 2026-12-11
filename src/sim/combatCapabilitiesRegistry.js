/**
 * Kings Lands — Central Combat Capabilities, Formations & Stances Registry
 * (src/sim/combatCapabilitiesRegistry.js)
 *
 * Reads weapon types, formations, and combat modes from the frozen sim snapshot (`simWeaponTypes()`)
 * instead of hard-coded catalogs or prefab-name regexes.
 */

import { simUnitStats, simUnitsVisuals, simWeaponTypes } from './simConfig.js';
import {
  MAIN_LOADOUT,
  HAND_SOCKETS,
  loadoutsOf,
  asLoadout,
  heldItems,
  weaponTypeOf,
  resolveWeaponTypeId,
  resolveUnitAbilities
} from '../tools/studio/weaponRules.js';

export function getCombatModesCatalog(weaponTypesData = simWeaponTypes()) {
  const out = {};
  for (const m of weaponTypesData?.capabilities?.modes || []) {
    if (m?.id) out[m.id] = m;
  }
  return out;
}

export function getFormationRulesCatalog(weaponTypesData = simWeaponTypes(), formationRulesOverride = null) {
  const out = {};
  for (const f of weaponTypesData?.capabilities?.formations || []) {
    if (f?.id) out[f.id] = { ...f };
  }
  if (formationRulesOverride && typeof formationRulesOverride === 'object') {
    for (const [fId, fRule] of Object.entries(formationRulesOverride)) {
      if (!fRule) continue;
      out[fId] = out[fId] ? { ...out[fId], ...fRule } : { ...fRule };
    }
  }
  return out;
}

/**
 * Extracts canonical weapon type ids held in a specific loadout (`'main'` or `'loadout2'`) of a unit.
 */
export function getLoadoutWeaponTypes(
  unitStatDef,
  unitVisualDef,
  visualsData = simUnitsVisuals(),
  loadoutId = MAIN_LOADOUT,
  weaponTypesData = null
) {
  const wtData = weaponTypesData || visualsData?.weaponTypes || simWeaponTypes();
  const types = new Set();
  const prefabs = visualsData?.prefabs || simUnitsVisuals()?.prefabs || {};

  if (unitVisualDef) {
    const view = asLoadout(unitVisualDef, loadoutId);
    for (const item of heldItems({ prefabs, weaponTypes: wtData }, view)) {
      if (item.type) types.add(item.type);
    }
    const eq = view.equipment || {};
    for (const sock of HAND_SOCKETS) {
      const entry = eq[sock];
      if (entry?.weaponType) {
        const resolved = resolveWeaponTypeId(entry.weaponType, wtData);
        if (resolved) types.add(resolved);
      }
      const pid = entry?.prefab;
      if (!pid || pid === 'none') continue;
      const wt = weaponTypeOf(prefabs[pid], wtData);
      if (wt) types.add(wt);
    }
  }

  if (types.size === 0 && loadoutId === MAIN_LOADOUT) {
    const fb = wtData?.fallbacks || {};
    const byUnit = unitStatDef?.id ? fb.byUnitId?.[unitStatDef.id] : null;
    if (Array.isArray(byUnit) && byUnit.length > 0) {
      for (const rawT of byUnit) {
        const resolved = resolveWeaponTypeId(rawT, wtData);
        if (resolved) types.add(resolved);
      }
    } else if (unitStatDef?.isSiege) {
      for (const rawT of fb.siege || []) {
        const resolved = resolveWeaponTypeId(rawT, wtData);
        if (resolved) types.add(resolved);
      }
    } else if (unitStatDef?.isRanged) {
      for (const rawT of fb.rangedNonSiege || []) {
        const resolved = resolveWeaponTypeId(rawT, wtData);
        if (resolved) types.add(resolved);
      }
    }
  }

  return types;
}

/**
 * Computes eligible & enabled formations AND combat modes for a unit in a specific `loadoutId` (`'main'` or `'loadout2'`).
 */
export function computeCapabilitiesForLoadout(
  unitStatDef,
  unitVisualDef = null,
  visualsData = null,
  loadoutId = MAIN_LOADOUT,
  formationRules = null,
  weaponTypesData = null
) {
  const resolvedVisuals = visualsData || simUnitsVisuals();
  const wtData = weaponTypesData || resolvedVisuals?.weaponTypes || simWeaponTypes();
  const typesMap = wtData?.types || {};
  const rulesCfg = wtData?.rules || {};

  const uStat = unitStatDef || {};
  const uVis = unitVisualDef || resolvedVisuals?.units?.[uStat.id] || {};
  const isMounted = Boolean(
    uStat.isMounted ||
      (uStat.mountType && uStat.mountType !== 'none') ||
      uStat.roleType === 'cavalry' ||
      uVis?.mountHierarchy
  );

  const lds = loadoutsOf(uVis);
  const hasSecondaryLoadout = lds.length > 1;
  const effectiveLoadoutId =
    loadoutId && lds.some((l) => l.id === loadoutId) ? loadoutId : MAIN_LOADOUT;

  const abilities = resolveUnitAbilities(uStat, uVis, resolvedVisuals, effectiveLoadoutId, wtData);
  const weaponTypes = new Set(abilities.weaponTypes);
  const heldTypeList = abilities.weaponTypes;
  const isRangedLoadout = abilities.canRanged;
  const anyLoadoutCanFight =
    abilities.canFight ||
    lds.some((l) => l.id !== effectiveLoadoutId && resolveUnitAbilities(uStat, uVis, resolvedVisuals, l.id, wtData).canFight);

  const savedLoadoutCaps = uStat.loadoutCapabilities?.[effectiveLoadoutId] || null;
  const savedFormations = Array.isArray(savedLoadoutCaps?.allowedFormations)
    ? savedLoadoutCaps.allowedFormations
    : effectiveLoadoutId === MAIN_LOADOUT && Array.isArray(uStat.allowedFormations)
      ? uStat.allowedFormations
      : null;

  const savedModes = Array.isArray(savedLoadoutCaps?.allowedModes)
    ? savedLoadoutCaps.allowedModes
    : effectiveLoadoutId === MAIN_LOADOUT && Array.isArray(uStat.allowedModes)
      ? uStat.allowedModes
      : null;

  const resolvedFormationRules = formationRules ?? simUnitStats()?.formationRules ?? {};
  const rulesSource = getFormationRulesCatalog(wtData, resolvedFormationRules);

  const siegeFormations = rulesCfg.siegeAllowedFormations || ['square'];
  const siegeForcedModes = rulesCfg.siegeForcedModes || ['fireAtWill'];

  const formations = [];
  for (const [fId, rule] of Object.entries(rulesSource)) {
    let eligible = true;
    if (rule.requiresMounted === true && !isMounted) eligible = false;
    if (rule.requiresMounted === false && isMounted) eligible = false;

    if (eligible && !rule.alwaysOpen) {
      const hasWeaponOpening = heldTypeList.some((t) =>
        Array.isArray(typesMap[t]?.opensFormations) && typesMap[t].opensFormations.includes(fId)
      );
      if (!hasWeaponOpening) eligible = false;
    }

    if (uStat.isSiege) {
      eligible = siegeFormations.includes(fId);
    }

    let defaultOn = eligible && Boolean(rule.defaultEnabled);
    if (defaultOn && Array.isArray(rule.defaultRequiresTypes) && rule.defaultRequiresTypes.length > 0) {
      const hasReq = rule.defaultRequiresTypes.some((rawT) => {
        const resolved = resolveWeaponTypeId(rawT, wtData) || rawT;
        return weaponTypes.has(resolved);
      });
      if (!hasReq) defaultOn = false;
    }

    const enabled =
      rule.alwaysOpen || fId === 'square'
        ? true
        : eligible && (savedFormations ? savedFormations.includes(fId) : defaultOn);

    formations.push({
      id: fId,
      labelEn: rule.labelEn || fId,
      toggleLabel: rule.toggleLabel || `Square ↔ ${rule.labelEn || fId}`,
      eligible,
      enabled
    });
  }

  const modesCatalog = getCombatModesCatalog(wtData);
  const modes = [];
  for (const [mId, mRule] of Object.entries(modesCatalog)) {
    let eligible = true;
    if (mRule.requiresSecondLoadout) {
      eligible = hasSecondaryLoadout && anyLoadoutCanFight;
    } else if (!mRule.alwaysOpen) {
      eligible = heldTypeList.some((t) =>
        Array.isArray(typesMap[t]?.opensModes) && typesMap[t].opensModes.includes(mId)
      );
    }
    if (uStat.isSiege && siegeForcedModes.includes(mId)) {
      eligible = true;
    }

    const enabled =
      eligible &&
      (savedModes ? savedModes.includes(mId) : Boolean(mRule.defaultEnabled));

    modes.push({
      id: mId,
      labelEn: mRule.labelEn || mId,
      shortLabel: mRule.shortLabel || mRule.labelEn || mId,
      icon: mRule.icon || '⚔️',
      description: mRule.description || '',
      eligible,
      enabled
    });
  }

  const allowedFormations = formations.filter((f) => f.enabled).map((f) => f.id);
  if (!allowedFormations.includes('square')) allowedFormations.unshift('square');
  const secondaryFormation = allowedFormations.find((f) => f !== 'square') || null;
  const allowedModes = modes.filter((m) => m.enabled).map((m) => m.id);

  return {
    loadoutId: effectiveLoadoutId,
    hasSecondaryLoadout,
    isMounted,
    isRangedLoadout,
    weaponTypes: heldTypeList,
    abilities,
    canMelee: abilities.canMelee,
    canRanged: abilities.canRanged,
    canBlock: abilities.canBlock,
    canBuild: abilities.canBuild,
    buildTraits: abilities.buildTraits,
    buildLabels: abilities.buildLabels,
    canMine: abilities.canMine,
    miningResources: abilities.miningResources,
    canCarry: abilities.canCarry,
    carryBonus: abilities.carryBonus,
    canFight: abilities.canFight,
    canWork: abilities.canWork,
    parameterGroups: abilities.parameterGroups,
    formations,
    modes,
    allowedFormations,
    secondaryFormation,
    allowedModes,
    canFireAtWill: Boolean(isRangedLoadout && allowedModes.includes('fireAtWill')),
    canHoldGround: allowedModes.includes('holdGround'),
    canSkirmishKite: allowedModes.includes('skirmishKite'),
    canChargeImpact: allowedModes.includes('chargeImpact'),
    canAutoSwitchWeaponSet: hasSecondaryLoadout && allowedModes.includes('autoSwitchWeaponSet')
  };
}

/**
 * Resolves the active capabilities for a live Company or Unit by `unitType` and `activeLoadoutIdx` (0 = Set 1, 1 = Set 2).
 */
export function resolveUnitActiveCapabilities(
  unitType,
  activeLoadoutIdx = 0,
  unitStatsData = simUnitStats(),
  unitsVisualsData = simUnitsVisuals(),
  weaponTypesData = simWeaponTypes()
) {
  const uStat = unitStatsData?.units?.[unitType] || simUnitStats()?.units?.[unitType] || simUnitStats()?.units?.swordsman;
  const uVis = unitsVisualsData?.units?.[unitType] || simUnitsVisuals()?.units?.[unitType] || null;
  const lds = uVis ? loadoutsOf(uVis) : [{ id: MAIN_LOADOUT }];
  const targetLd = activeLoadoutIdx === 1 && lds[1] ? lds[1].id : MAIN_LOADOUT;
  return computeCapabilitiesForLoadout(
    uStat,
    uVis,
    unitsVisualsData,
    targetLd,
    unitStatsData?.formationRules ?? null,
    weaponTypesData
  );
}
