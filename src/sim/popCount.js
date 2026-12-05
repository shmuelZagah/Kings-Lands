/**
 * Kings Lands - population used by a team (src/sim/popCount.js)
 *
 * A company costs `popCost` (unit data) however many soldiers it holds, so the population it takes is proportional to its living members,
 * rounded UP: a 40-man company worth 2 pop takes 2 until 20 have died, then 1. Units without a popCost (heroes, summons) count 1 each.
 * Soldiers still queued behind a building door are reserved the same way.
 */
import { simUnitStats } from './simConfig.js';

function weightOf(comp) {
  if (!comp) return null;
  const pc = simUnitStats()?.units?.[comp.unitType]?.popCost | 0;
  const max = comp.maxMemberCount | 0;
  return pc > 0 && max > 0 ? { pc, max } : null;
}

/** @returns {{ used: number, reservedDoorRemaining: number }} */
export function computeTeamPopulation(gameState, teamId) {
  const tid = teamId | 0;
  const companies = gameState?.companies;
  const aliveByCompany = new Map();
  let loose = 0;
  const ids = gameState?.sortedEntityIds;
  if (gameState?.entities && Array.isArray(ids)) {
    for (let i = 0; i < ids.length; i++) {
      const ent = gameState.entities.get(ids[i]);
      if (!ent || ent.team !== tid || !(ent.hp > 0)) continue;
      const cid = ent.squadIndex | 0;   // an entity's company id
      if (companies && weightOf(companies.get(cid))) aliveByCompany.set(cid, (aliveByCompany.get(cid) | 0) + 1);
      else loose++;
    }
  }
  const remainingByCompany = new Map();
  let looseReserved = 0;
  const cs = gameState?.constructionSystem;
  if (cs?.buildings && Array.isArray(cs.sortedBuildingIds)) {
    for (let i = 0; i < cs.sortedBuildingIds.length; i++) {
      const b = cs.buildings.get(cs.sortedBuildingIds[i]);
      if (!b || b.team !== tid || b.isDestroyed || b.hp <= 0 || !Array.isArray(b.activeDoorSpawns)) continue;
      for (const st of b.activeDoorSpawns) {
        const rem = Math.max(0, (st.totalUnits | 0) - (st.spawnedCount | 0));
        if (rem === 0) continue;
        const cid = st.companyId | 0;
        if (companies && weightOf(companies.get(cid))) remainingByCompany.set(cid, (remainingByCompany.get(cid) | 0) + rem);
        else looseReserved += rem;
      }
    }
  }
  let used = loose;
  for (const [cid, alive] of aliveByCompany) {
    const w = weightOf(companies.get(cid));
    used += Math.ceil((w.pc * alive) / w.max);
  }
  let reserved = looseReserved;
  for (const [cid, rem] of remainingByCompany) {
    const w = weightOf(companies.get(cid));
    const alive = aliveByCompany.get(cid) | 0;
    reserved += Math.ceil((w.pc * (alive + rem)) / w.max) - Math.ceil((w.pc * alive) / w.max);
  }
  return { used, reservedDoorRemaining: reserved };
}
