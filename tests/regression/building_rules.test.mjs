import test from 'node:test';
import assert from 'node:assert/strict';
import {
  unmetRequirements, normalizeRequires, groupBuildingsByCategory, categoryIdFromName, normalizeCategories,
  getBuildingAbilities, getAbility, abilityRadius, newAbility, legacyAbilitiesFromDef,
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
  assert.equal(a.radiusMeters, undefined, 'the radius is one per building, not per ability');
  assert.equal(newAbility('nope'), null);
  const def = { abilityRadiusMeters: 40, abilities: [a, { type: 'buff_aura' }, { type: 'bad' }] };
  assert.equal(getBuildingAbilities(def).length, 2);
  assert.equal(abilityRadius(def), 40);
  assert.equal(abilityRadius({ abilities: [{ type: 'heal_aura', radiusMeters: 30 }, { type: 'buff_aura', radiusMeters: 35 }] }), 35, 'old per-ability radius: the biggest');
  assert.equal(abilityRadius({ abilities: [a] }), 22);
  assert.equal(abilityRadius({}), 0);
  assert.equal(canGarrison({ maxGarrison: 0 }), false);
  assert.equal(canGarrison({ maxGarrison: 2 }), true);
  assert.equal(garrisonRangeBonusMeters({}), 6, 'default keeps the old tower bonus');
  assert.equal(garrisonRangeBonusMeters({ garrisonRangeBonusMeters: 10 }), 10);
  assert.equal(garrisonCanShoot({}), true);
  assert.equal(garrisonCanShoot({ garrisonCanShoot: false }), false);
  const legacy = legacyAbilitiesFromDef({ auraRadiusMeters: 30, healPerTick: 5, reinforceIntervalTicks: 80 });
  assert.equal(legacy.length, 1);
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
  assert.equal(abilityRadius(raw.buildings.infirmary), 22);
  assert.equal(abilityRadius(raw.buildings.banner_house), 26);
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
  gs.processCommands([{ type: CommandTypes.PLACE_BUILDING, payload: { buildingType: type, team, xFx: 2000 * 1024, zFx: 2280 * 1024 + before * 20 * 1024, facingDir: 256, workerCompanyIds: [] } }]);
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

test('boost house: percent fields, every field of every ability explains itself, shipped values keep the old +20% / +20%', async () => {
  const { ABILITY_TYPES, abilityValue } = await import('../../src/data/buildingRules.js');
  for (const [type, t] of Object.entries(ABILITY_TYPES)) {
    for (const f of t.fields) assert.ok(f.hint, `${type}.${f.key} needs a hint for the lab`);
  }
  assert.deepEqual(ABILITY_TYPES.buff_aura.fields.map((f) => f.key), ['attackPercent', 'defensePercent', 'rangePercent']);
  dataRegistry.resetToDefaults();
  const a = getAbility(dataRegistry.getBuildings().buildings.banner_house, 'buff_aura');
  assert.equal(abilityValue(a, 'attackPercent'), 20);
  assert.equal(abilityValue(a, 'defensePercent'), 20);
  assert.equal(abilityValue(a, 'rangePercent'), 0);
  assert.equal(abilityValue({ type: 'buff_aura' }, 'attackPercent'), 20, 'a missing value falls back to the default');
});

test('sim: the banner aura gives each unit the percentages of its building, the strongest overlapping one wins', async () => {
  const { BuildingCombatSystem } = await import('../../src/sim/systems/buildingCombatSystem.js');
  const mk = (id, x) => ({ id, team: 1, hp: 10, xFx: x, zFx: 0, squadIndex: id, isGarrisoned: false });
  const near = mk(1, 1024 * 5);
  const far = mk(2, 1024 * 60);
  const enemy = { ...mk(3, 1024 * 5), team: 2 };
  const ents = new Map([[1, near], [2, far], [3, enemy]]);
  const gs = {
    entities: ents,
    companies: new Map(),
    spatialHash: { queryRadiusIds: (x, z, r) => [...ents.values()].filter((e) => Math.abs(e.xFx - x) <= r).map((e) => e.id) }
  };
  const sys = new BuildingCombatSystem({});
  const b = { team: 1, xFx: 0, zFx: 0 };
  sys._stepBannerHouseAura(gs, b, { abilityRadiusMeters: 26, abilities: [{ type: 'buff_aura' }] }, { type: 'buff_aura', attackPercent: 50, defensePercent: 10, rangePercent: 30 });
  sys._stepBannerHouseAura(gs, b, { abilityRadiusMeters: 26, abilities: [{ type: 'buff_aura' }] }, { type: 'buff_aura', attackPercent: 20, defensePercent: 40, rangePercent: 0 });
  assert.equal(near.isBuffed, true);
  assert.equal(near.buffAtkPermille, 1500);
  assert.equal(near.buffDefPermille, 1400);
  assert.equal(near.buffRangePermille, 1300);
  assert.equal(far.isBuffed, undefined, 'out of range');
  assert.equal(enemy.isBuffed, undefined, 'other team');
});

test('garrison shoot point: a building can have one, and garrisoned arrows start there', async () => {
  const { PART_KINDS, validateParts } = await import('../../src/data/buildingParts.js');
  assert.ok(PART_KINDS.includes('garrison_point'));
  const two = [{ id: 'g1', kind: 'garrison_point', pos: [0, 6, 0] }, { id: 'g2', kind: 'garrison_point', pos: [1, 6, 0] }];
  const msgs = JSON.stringify(validateParts({ maxLevel: 1, parts: two }));
  assert.match(msgs, /ONE garrison/);
});

test('sim: garrisoned archers shoot from the garrison point when the building has one, else from the old default spot', async () => {
  const { BuildingCombatSystem } = await import('../../src/sim/systems/buildingCombatSystem.js');
  const run = (points) => {
    const archer = { id: 5, hp: 10, isGarrisoned: true, actionCooldown: 0, _garrisonTimerSynced: true, attackRangeFx: 20000, damage: 1 };
    const target = { id: 9, hp: 100, x: 40000, y: 0, z: 0 };
    const gs = {
      tick: 1, pendingEvents: [], rng: 12345,
      entities: new Map([[5, archer]]),
      companies: new Map([[1, { unitTypeIdx: 7, memberIds: [5] }]])
    };
    const sys = new BuildingCombatSystem({
      movementSystem: { getPhysicsProfile: () => ({}) },
      _activeStoredParts: (_b, kind) => (kind === 'garrison_point' ? points : []),
      _localOffsetToWorldFx: (_b, lx, lz) => ({ dxFx: Math.round(lx * 1024), dzFx: Math.round(lz * 1024) })
    });
    sys._pickDistributedTargetForGarrisonUnit = () => target;
    const b = { team: 1, xFx: 0, yFx: 0, zFx: 0, garrisonCompanyIds: [1] };
    sys._stepGarrisonedArchers(gs, b, { DIE: 3 }, { archer: 7 }, {});
    return gs.pendingEvents[0];
  };
  const withPoint = run([{ pos: [2, 9, 0] }]);
  assert.equal(withPoint.fromYFx, 9 * 1024, 'height comes from the point');
  assert.ok(Math.abs(withPoint.fromXFx - 2 * 1024) < 700, 'x is next to the point (small spread between archers)');
  const without = run([]);
  assert.equal(without.fromYFx, 7 * 1024 + 512, 'no point: unchanged legacy spot');
});

test('category picture: only small data images are kept; groups carry the picture; uncategorized stay a separate group', () => {
  const ok = 'data:image/png;base64,AAAA';
  const cats = normalizeCategories([{ id: 'a', name: 'A', icon: ok }, { id: 'b', name: 'B', icon: 'https://evil/x.png' }, { id: 'c', name: 'C' }]);
  assert.equal(cats[0].icon, ok);
  assert.equal(cats[1].icon, undefined);
  const groups = groupBuildingsByCategory({ x: { category: 'a' }, y: {}, z: { category: 'zz' } }, cats);
  assert.equal(groups.find((g) => g.id === 'a').icon, ok);
  assert.deepEqual(groups.find((g) => g.id === '').buildingIds, ['y', 'z']);
});

test('sim: team upgrades reach garrisoned archers (fire arrows ignite, ranged power adds damage); without them nothing burns', async () => {
  const { BuildingCombatSystem } = await import('../../src/sim/systems/buildingCombatSystem.js');
  const run = (fx) => {
    const archer = { id: 5, hp: 10, isGarrisoned: true, actionCooldown: 0, _garrisonTimerSynced: true, attackRangeFx: 20000, damage: 100 };
    const target = { id: 9, hp: 1000, x: 40000, y: 0, z: 0 };
    const gs = {
      tick: 1, pendingEvents: [], rngState: 7,
      upgradeEffectsAll: () => fx,
      entities: new Map([[5, archer]]),
      companies: new Map([[1, { unitTypeIdx: 7, memberIds: [5] }]])
    };
    const sys = new BuildingCombatSystem({
      movementSystem: { getPhysicsProfile: () => ({}) },
      _activeStoredParts: () => [],
      _localOffsetToWorldFx: () => ({ dxFx: 0, dzFx: 0 })
    });
    sys._pickDistributedTargetForGarrisonUnit = () => target;
    sys._stepGarrisonedArchers(gs, { team: 1, xFx: 0, yFx: 0, zFx: 0, garrisonCompanyIds: [1] }, { DIE: 3 }, { archer: 7 }, {});
    return { target, ev: gs.pendingEvents[0] };
  };
  const plain = run({});
  assert.equal(plain.target.burningTicks | 0, 0);
  assert.equal(plain.ev.isFireArrow, false);
  assert.equal(plain.target.hp, 900);
  const up = run({ 1: { fire_arrows: 1000, ranged_power: 200 } });
  assert.equal(up.target.burningTicks, 60, 'a 100% fire-arrow upgrade ignites the target');
  assert.equal(up.ev.isFireArrow, true, 'the shot is drawn as a fire arrow');
  assert.equal(up.target.hp, 880, '+20% ranged power');
});
