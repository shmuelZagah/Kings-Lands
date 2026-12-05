import test from 'node:test';
import assert from 'node:assert/strict';
import { setSimDataSource } from '../../src/sim/simConfig.js';
import { computeTeamPopulation } from '../../src/sim/popCount.js';

setSimDataSource(() => ({ unitStats: { units: { big: { popCost: 2 }, hero_x: {} } }, buildings: {}, unitsVisuals: {}, heroes: {} }));

function world(aliveOfBig, extra = {}) {
  const entities = new Map();
  const ids = [];
  for (let i = 0; i < aliveOfBig; i++) { entities.set(i + 1, { team: 1, hp: 10, squadIndex: 7 }); ids.push(i + 1); }
  if (extra.hero) { entities.set(900, { team: 1, hp: 10, squadIndex: 8 }); ids.push(900); }
  return {
    entities, sortedEntityIds: ids,
    companies: new Map([[7, { unitType: 'big', maxMemberCount: 40 }], [8, { unitType: 'hero_x', maxMemberCount: 1 }]]),
    constructionSystem: { buildings: new Map(extra.stream ? [[1, { team: 1, hp: 5, activeDoorSpawns: [extra.stream] }]] : []), sortedBuildingIds: extra.stream ? [1] : [] }
  };
}

test('a 40-man company worth 2 pop takes 2 until half are dead, rounding up', () => {
  assert.equal(computeTeamPopulation(world(40), 1).used, 2);
  assert.equal(computeTeamPopulation(world(21), 1).used, 2);
  assert.equal(computeTeamPopulation(world(20), 1).used, 1);
  assert.equal(computeTeamPopulation(world(1), 1).used, 1);
  assert.equal(computeTeamPopulation(world(0), 1).used, 0);
});

test('units without a popCost count one each; queued soldiers are reserved proportionally', () => {
  assert.equal(computeTeamPopulation(world(40, { hero: true }), 1).used, 3);
  const w = world(0, { stream: { companyId: 7, totalUnits: 40, spawnedCount: 0 } });
  assert.equal(computeTeamPopulation(w, 1).reservedDoorRemaining, 2);
});
