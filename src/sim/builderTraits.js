/**
 * Who can build what. A building / partial building lists the build traits it REQUIRES (`buildRequirements`),
 * while weapons/tools define the `build` feature and its traits (`buildTraits`).
 * A company can build a thing when its active gear set grants `canBuild` and covers every required trait.
 */
import { simUnitStats, simUnitsVisuals, simWeaponTypes } from './simConfig.js';
import { canBuildWithTraits } from '../data/slotRules.js';
import { resolveUnitAbilities } from '../tools/studio/weaponRules.js';

export function companyBuildAbilities(comp) {
  const unitType = comp?.unitType;
  const st = unitType ? simUnitStats()?.units?.[unitType] : null;
  const visData = simUnitsVisuals();
  const wtData = simWeaponTypes();
  const uVis = unitType ? visData?.units?.[unitType] : null;
  const ab = resolveUnitAbilities(st, uVis, visData, comp?.activeLoadoutIdx | 0, wtData);
  // Support isolated synthetic unit-stat-only mocks that have no visual/weapon records
  if (!ab.canBuild && !uVis && Array.isArray(st?.buildTraits) && st.buildTraits.length > 0) {
    return {
      ...ab,
      canBuild: true,
      canWork: true,
      buildTraits: [...st.buildTraits]
    };
  }
  return ab;
}

export function companyBuildTraits(comp) {
  return companyBuildAbilities(comp).buildTraits;
}

export function companyCanBuild(comp, requirements) {
  const ab = companyBuildAbilities(comp);
  if (!ab.canBuild) return false;
  return canBuildWithTraits(ab.buildTraits, requirements);
}

/**
 * The companies that will work on a build order.
 *  - `requested`: company ids the player/AI asked for (kept only when they have active `canBuild` and all required traits)
 *  - `autoPick`: when nothing was requested, every team company whose active weapons grant `canBuild` and qualify
 * Returns `null` when workers were requested but none of them is allowed to build it (the order is refused).
 */
export function pickBuilders(gameState, team, requested, requirements, autoPick = false) {
  const need = Array.isArray(requirements) ? requirements : [];
  const ask = Array.isArray(requested) ? requested : [];
  if (ask.length > 0) {
    const ok = ask.filter((id) => {
      const comp = gameState.companies?.get(id | 0);
      return comp && companyCanBuild(comp, need);
    });
    return ok.length === 0 ? null : ok;
  }
  if (!autoPick) return [];
  const out = [];
  for (const comp of gameState.companies.values()) {
    if (!comp || comp.team !== (team | 0) || comp.memberIds.length === 0) continue;
    if (companyCanBuild(comp, need)) out.push(comp.id | 0);
  }
  return out.sort((a, b) => a - b);
}
