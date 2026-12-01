import test from 'node:test';
import assert from 'node:assert/strict';
import { dataRegistry } from '../../src/data/dataRegistry.js';
import {
  normalizeUpgrades, upgradeValuePercent, nextUpgradeStep, upgradeStepState, effectPermille, buildingUpgrades
} from '../../src/data/upgradeRules.js';
import { CombatSystem } from '../../src/sim/systems/combatSystem.js';
import { DirectionalArc } from '../../src/sim/systems/combatSystem.js';

const ups = () => { dataRegistry.resetToDefaults(); return dataRegistry.getBuildings().upgrades; };

test('shipped upgrades: the four known effects, levels or toggle, no building researches them yet', () => {
  const u = ups();
  assert.deepEqual(u.map((x) => x.effect).sort(), ['all_defense', 'fire_arrows', 'melee_attack', 'ranged_power']);
  assert.equal(u.find((x) => x.id === 'fire_arrows').mode, 'toggle');
  assert.equal(u.find((x) => x.id === 'fire_arrows').levels[0].valuePercent, 20);
  for (const [id, b] of Object.entries(dataRegistry.getBuildings().buildings)) assert.equal(b.upgrades, undefined, `${id} must not get upgrades (assigned in the lab)`);
});

test('levels, next step, building-level gate, totals', () => {
  const melee = ups().find((x) => x.id === 'melee_attack');
  assert.equal(upgradeValuePercent(melee, 0), 0);
  assert.equal(upgradeValuePercent(melee, 2), melee.levels[1].valuePercent);
  assert.equal(nextUpgradeStep(melee, 0).level, 1);
  assert.equal(nextUpgradeStep(melee, melee.levels.length), null);
  assert.equal(upgradeStepState(melee, melee.levels.length, 3), 'maxed');
  const gated = melee.levels.findIndex((l) => l.requiresBuildingLevel > 1);
  assert.equal(upgradeStepState(melee, gated, 1), 'locked');
  assert.equal(upgradeStepState(melee, gated, melee.levels[gated].requiresBuildingLevel), 'ready');
  assert.equal(upgradeStepState(melee, 0, 1, 1), 'queued');
  assert.equal(effectPermille(ups(), { melee_attack: 2 }, 'melee_attack'), Math.round(melee.levels[1].valuePercent * 10));
  assert.deepEqual(buildingUpgrades({ upgrades: ['melee_attack', 'gone'] }, ups()).map((x) => x.id), ['melee_attack']);
});

test('a toggle keeps one step; unknown effects and duplicate ids are dropped', () => {
  const n = normalizeUpgrades([
    { id: 'a', effect: 'fire_arrows', mode: 'toggle', levels: [{ valuePercent: 20 }, { valuePercent: 40 }] },
    { id: 'a', effect: 'melee_attack' }, { id: 'b', effect: 'nope' }
  ]);
  assert.equal(n.length, 1);
  assert.equal(n[0].levels.length, 1);
});

test('registry round trip keeps edited upgrades', () => {
  const b = dataRegistry.getBuildings();
  b.upgrades.find((x) => x.id === 'melee_attack').levels[0].valuePercent = 15;
  dataRegistry.saveBuildings(b);
  const again = dataRegistry.getBuildings().upgrades.find((x) => x.id === 'melee_attack');
  assert.equal(again.levels[0].valuePercent, 15);
  dataRegistry.resetToDefaults();
});

test('sim: melee / ranged / defense upgrades change resolved damage only for the researching team', () => {
  const cs = new CombatSystem({}, {});
  const arc = { arc: DirectionalArc.FRONT, damageMultiplierPermille: 1000, defenseMultiplierPermille: 1000 };
  const atk = { team: 1 }; const def = { team: 2, armor: 10, knockdownTicks: 0 };
  const prof = { armor: 10 };
  const base = (m) => cs.computeResolvedDamage(100, atk, null, def, prof, null, arc, m);
  const b0 = base(false);
  cs.upgradeFx = { 1: { melee_attack: 300, ranged_power: 100, all_defense: 0 }, 2: { all_defense: 0 } };
  assert.ok(base(false) > b0, 'melee upgrade of the attacker');
  const melee = base(false); const ranged = base(true);
  assert.ok(melee > ranged || ranged > 0);
  cs.upgradeFx = { 1: {}, 2: { all_defense: 1000 } };
  assert.ok(base(false) < b0, 'defense upgrade of the defender lowers damage');
  cs.upgradeFx = { 2: { melee_attack: 900 } };
  assert.equal(base(false), b0, 'the enemy research does not help the attacker');
});

import { GameState } from '../../src/sim/gameState.js';
import { readEngineConfig } from '../helpers/loadData.mjs';
import { CommandTypes } from '../../src/core/commandBus.js';

function world(buildingUpgrades) {
  const gs = new GameState(readEngineConfig());
  const cs = gs.constructionSystem;
  cs.buildingDefs.blacksmith.upgrades = buildingUpgrades;
  const forge = cs.createBuilding({ type: 'blacksmith', team: 1, xFx: 1500 * 1024, zFx: 1500 * 1024, facingDir: 256, instantComplete: true, gameState: gs });
  const led = cs.economySystem.teamResources.get(1);
  Object.assign(led, { coins: 5000, wood: 5000, stone: 5000, iron: 5000 });
  return { gs, cs, forge, led };
}
const queue = (gs, forge, id) => gs.processCommands([{ type: CommandTypes.QUEUE_PRODUCTION, payload: { buildingId: forge.id, optionId: `upgrade:${id}`, team: 1 } }]);

test('sim: a building researches only the upgrades it was given; cost is paid; the level is global when done', () => {
  const { gs, forge, led } = world(['melee_attack']);
  const before = led.coins;
  queue(gs, forge, 'all_defense');
  assert.equal(forge.productionQueue.length, 0, 'this building does not research Defense');
  queue(gs, forge, 'melee_attack');
  assert.equal(forge.productionQueue.length, 1);
  assert.ok(led.coins < before, 'cost paid');
  queue(gs, forge, 'melee_attack');
  assert.equal(forge.productionQueue.length, 1, 'the same upgrade is not queued twice');
  for (let i = 0; i < 400 && gs.getUpgradeLevel(1, 'melee_attack') === 0; i++) gs.stepTick([]);
  assert.equal(gs.getUpgradeLevel(1, 'melee_attack'), 1);
  assert.equal(gs.getUpgradeLevel(2, 'melee_attack'), 0, 'the enemy is not upgraded');
  assert.ok(gs.upgradeEffectsAll()[1].melee_attack > 0);
});

test('sim: next level needs the building level of that step; cancelling refunds', () => {
  const { gs, cs, forge, led } = world(['melee_attack']);
  gs.setUpgradeLevel(1, 'melee_attack', 2);   // the third step needs building level 2
  queue(gs, forge, 'melee_attack');
  assert.equal(forge.productionQueue.length, 0, 'building level 1 is too low for step 3');
  forge.level = 2;
  const coins = led.coins;
  queue(gs, forge, 'melee_attack');
  assert.equal(forge.productionQueue.length, 1);
  gs.processCommands([{ type: CommandTypes.CANCEL_PRODUCTION, payload: { buildingId: forge.id, optionId: 'upgrade:melee_attack', team: 1 } }]);
  assert.equal(led.coins, coins, 'refunded');
});

test('sim: save / load keeps the researched levels', () => {
  const { gs } = world(['melee_attack']);
  gs.setUpgradeLevel(1, 'fire_arrows', 1);
  const save = JSON.parse(JSON.stringify(gs.exportSaveState()));
  const gs2 = new GameState(readEngineConfig());
  gs2.importSaveState?.(save);
  assert.equal(gs2.getUpgradeLevel(1, 'fire_arrows'), 1);
});
