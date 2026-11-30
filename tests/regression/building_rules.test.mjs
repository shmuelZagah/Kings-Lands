import test from 'node:test';
import assert from 'node:assert/strict';
import {
  unmetRequirements, normalizeRequires, groupBuildingsByCategory, categoryIdFromName, normalizeCategories,
  getBuildingAbilities, getAbility, abilityMaxRadius, newAbility, legacyAbilitiesFromDef,
  canGarrison, garrisonRangeBonusMeters, garrisonCanShoot
} from '../../src/data/buildingRules.js';
import { dataRegistry } from '../../src/data/dataRegistry.js';

const defs = { barracks: {}, forge: { requires: [{ building: 'barracks', level: 2 }] }, house: {} };

test('requirements: the team needs a COMPLETED building of at least that level', () => {
  const need = (blds) => unmetRequirements(defs.forge, blds, 1, defs);
  assert.equal(need([]).length, 1);
  assert.equal(need([{ team: 1, type: 'barracks', isCompleted: false, level: 3 }]).length, 1, 'under construction does not count');
  assert.equal(need([{ team: 1, type: 'barracks', isCompleted: true, level: 1 }]).length, 1, 'level too low');
  assert.equal(need([{ team: 2, type: 'barracks', isCompleted: true, level: 3 }]).length, 1, 'other team does not count');
  assert.equal(need([{ team: 1, type: 'barracks', isCompleted: true, level: 2 }]).length, 0);
  assert.equal(need([{ team: 1, type: 'barracks', isCompleted: true, level: 1 }, { team: 1, type: 'barracks', isCompleted: true, level: 3 }]).length, 0, 'the best one counts');
  assert.equal(unmetRequirements({ requires: [{ building: 'gone', level: 1 }] }, [], 1, defs).length, 0, 'a requirement on a deleted building is ignored');
  assert.deepEqual(normalizeRequires([{ building: 'a', level: 0 }, { level: 2 }, null]), [{ building: 'a', level: 1 }]);
});

test('categories: groups in category order, uncategorized last, empty groups hidden', () => {
  const cats = [{ id: 'army', name: 'Army' }, { id: 'eco', name: 'Economy' }];
  const d = { a: { category: 'eco' }, b: { category: 'army' }, c: {}, d: { category: 'deleted' }, e: { category: 'army', buildableByWorker: false } };
  const g = groupBuildingsByCategory(d, cats, (id, def) => def.buildableByWorker !== false);
  assert.deepEqual(g.map((x) => [x.id, x.buildingIds.join(',')]), [['army', 'b'], ['eco', 'a'], ['', 'c,d']]);
  assert.equal(groupBuildingsByCategory({ a: {} }, cats)[0].id, '', 'nothing categorized yet: one uncategorized group');
  assert.equal(categoryIdFromName('Support Houses', cats), 'support_houses');
  assert.equal(categoryIdFromName('Army', cats), 'army_2');
  assert.deepEqual(normalizeCategories([{ id: 'x', name: 'X' }, { id: 'x' }, {}]), [{ id: 'x', name: 'X' }]);
});

test('abilities and garrison helpers', () => {
  const a = newAbility('heal_aura');
  assert.equal(a.radiusMeters, 22);
  assert.equal(newAbility('nope'), null);
  const def = { abilities: [a, { type: 'buff_aura', radiusMeters: 40 }, { type: 'bad' }] };
  assert.equal(getBuildingAbilities(def).length, 2);
  assert.equal(getAbility(def, 'buff_aura').radiusMeters, 40);
  assert.equal(abilityMaxRadius(def), 40);
  assert.equal(canGarrison({ maxGarrison: 0 }), false);
  assert.equal(canGarrison({ maxGarrison: 2 }), true);
  assert.equal(garrisonRangeBonusMeters({}), 6, 'default keeps the old tower bonus');
  assert.equal(garrisonRangeBonusMeters({ garrisonRangeBonusMeters: 10 }), 10);
  assert.equal(garrisonCanShoot({}), true);
  assert.equal(garrisonCanShoot({ garrisonCanShoot: false }), false);
  const legacy = legacyAbilitiesFromDef({ auraRadiusMeters: 30, healPerTick: 5, reinforceIntervalTicks: 80 });
  assert.equal(legacy.length, 1);
  assert.equal(legacy[0].radiusMeters, 30);
  assert.equal(legacy[0].healPerTick, 5);
  assert.equal(legacyAbilitiesFromDef({ abilities: [] }), null);
});

test('shipped data: no category / requirement is invented, healing + banner buildings keep their abilities', () => {
  dataRegistry.resetToDefaults();
  const raw = dataRegistry.getBuildings();
  assert.deepEqual(raw.buildingCategories, []);
  for (const [id, d] of Object.entries(raw.buildings)) {
    assert.equal(d.category, undefined, `${id} must not get a category (set in the lab)`);
    assert.equal(d.requires, undefined, `${id} must not get requirements (set in the lab)`);
    for (const k of ['isPassiveAoE', 'auraRadiusMeters', 'healPerTick']) assert.equal(d[k], undefined, `${id}.${k} is an ability now`);
  }
  assert.equal(getAbility(raw.buildings.infirmary, 'heal_aura').radiusMeters, 22);
  assert.equal(getAbility(raw.buildings.banner_house, 'buff_aura').radiusMeters, 26);
});

test('registry: categories and requirements survive a save / load round trip; old flat aura fields migrate', () => {
  dataRegistry.resetToDefaults();
  const b = dataRegistry.getBuildings();
  b.buildingCategories = [{ id: 'support', name: 'Support' }];
  b.buildings.infirmary.category = 'support';
  b.buildings.banner_house.requires = [{ building: 'infirmary', level: 2 }];
  dataRegistry.saveBuildings(b);
  const again = dataRegistry.getBuildings();
  assert.deepEqual(again.buildingCategories, [{ id: 'support', name: 'Support' }]);
  assert.equal(again.buildings.infirmary.category, 'support');
  assert.deepEqual(again.buildings.banner_house.requires, [{ building: 'infirmary', level: 2 }]);
  dataRegistry.resetToDefaults();
  assert.deepEqual(dataRegistry.getBuildings().buildingCategories, []);
});

// ---- sim ----
import { GameState } from '../../src/sim/gameState.js';
import { readEngineConfig } from '../helpers/loadData.mjs';
import { CommandTypes } from '../../src/core/commandBus.js';

function place(gs, type, team = 1) {
  const before = gs.constructionSystem.buildings.size;
  gs.processCommands([{ type: CommandTypes.PLACE_BUILDING, payload: { buildingType: type, team, xFx: 2000 * 1024, zFx: 2000 * 1024 + before * 20 * 1024, facingDir: 256, workerCompanyIds: [] } }]);
  return gs.constructionSystem.buildings.size - before;
}

test('sim: a building with unmet requirements cannot be placed (command level), and can once they are met', () => {
  const gs = new GameState(readEngineConfig());
  const defs = gs.constructionSystem.buildingDefs;
  defs.barracks.requires = [{ building: 'house', level: 1 }];
  const own = () => Array.from(gs.constructionSystem.buildings.values()).filter((b) => b.team === 1 && b.type === 'house');
  for (const b of own()) gs.constructionSystem.buildings.delete(b.id);
  assert.equal(place(gs, 'barracks'), 0, 'no house yet');
  gs.constructionSystem.createBuilding({ type: 'house', team: 1, xFx: 1500 * 1024, zFx: 1500 * 1024, facingDir: 256, instantComplete: true, gameState: gs });
  assert.equal(place(gs, 'barracks'), 1, 'completed house owned');
});
