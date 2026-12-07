/**
 * Who can build what. A building / partial building lists the build traits it REQUIRES (`buildRequirements`),
 * a unit lists the traits it HAS (`buildTraits`, in its stats). A company builds a thing when its unit has every
 * required trait. The sim enforces it here so no client or AI can skip it.
 */
import { simUnitStats } from './simConfig.js';
import { canBuildWithTraits } from '../data/slotRules.js';

export function companyBuildTraits(comp) {
  const st = simUnitStats()?.units?.[comp?.unitType];
  return Array.isArray(st?.buildTraits) ? st.buildTraits : [];
}

export function companyCanBuild(comp, requirements) {
  return canBuildWithTraits(companyBuildTraits(comp), requirements);
}

/**
 * The companies that will work on a build order.
 *  - `requested`: company ids the player/AI asked for (kept only when they can build the thing)
 *  - `autoPick`: when nothing was requested, every team company that has any build trait and qualifies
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
    return ok.length === 0 && need.length > 0 ? null : ok;
  }
  if (!autoPick) return [];
  const out = [];
  for (const comp of gameState.companies.values()) {
    if (!comp || comp.team !== (team | 0) || comp.memberIds.length === 0) continue;
    if (companyBuildTraits(comp).length === 0) continue;
    if (companyCanBuild(comp, need)) out.push(comp.id | 0);
  }
  return out.sort((a, b) => a - b);
}
