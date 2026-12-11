import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { dataRegistry } from '../../src/data/dataRegistry.js';
import { FX_ONE } from '../../src/core/fx.js';
import { GameState } from '../../src/sim/gameState.js';
import { CommandTypes } from '../../src/core/commandBus.js';
import { pickBuilders, companyCanBuild } from '../../src/sim/builderTraits.js';
import { resolveUnitTypeAbilities, resolveCompanyAbilities } from '../../src/data/raceRuntimeRules.js';
import { setWeaponTypeFeature, resolveWeaponFeatures } from '../../src/tools/studio/weaponRules.js';
import { UnitsBuildingsStateManager } from '../../src/tools/units_buildings/unitsBuildingsStateManager.js';
import { renderWeaponsRightInspectorHtml } from '../../src/tools/units_buildings/weaponsTabRenderer.js';
import { renderUnitRightInspectorHtml } from '../../src/tools/units_buildings/unitsTabRenderer.js';

const engineConfig = JSON.parse(
  fs.readFileSync(new URL('../../src/data/shared/engineConfig.json', import.meta.url), 'utf8')
);

function reset() {
  globalThis.localStorage?.clear?.();
  dataRegistry.resetToDefaults();
}

function fillTeamResources(gs, team = 1, amount = 50000) {
  const ledger = gs.economySystem.getTeamLedger(team);
  ledger.coins = amount;
  ledger.wood = amount;
  ledger.stone = amount;
  ledger.iron = amount;
  return ledger;
}

test('disabling weapon features zeroes stats and blocks sim actions (block / melee / ranged)', () => {
  reset();
  try {
    const wt = dataRegistry.getWeaponTypesData();
    setWeaponTypeFeature(wt.types.shield, 'block', false);
    setWeaponTypeFeature(wt.types.melee_one_hand, 'block', false);
    assert.equal(dataRegistry.saveWeaponTypesData(wt).ok, true);

    const gs1 = new GameState({ ...engineConfig, simSnapshot: dataRegistry.getSimSnapshot() });
    const profNoBlock = gs1.movementSystem.getPhysicsProfile({ unitType: 'swordsman', unitTypeIdx: 1, activeLoadoutIdx: 0 });
    assert.equal(profNoBlock.canBlock, false);
    assert.equal(profNoBlock.meleeBlockRating, 0);
    assert.equal(profNoBlock.missileBlockRating, 0);

    // Even with extreme block RNG or shields, rollDeterministicFrontalBlock refuses to block when canBlock === false
    for (let t = 0; t < 20; t++) {
      const res = gs1.movementSystem.combatSystem.coreCombat.rollDeterministicFrontalBlock(
        gs1,
        { id: 1, x: 0, z: 0 },
        { attackRating: 10 },
        { id: 2, x: 1024, z: 0, dir: 512, hp: 100, knockdownTicks: 0, squadIndex: 0 },
        profNoBlock,
        false
      );
      assert.equal(res.blocked, false);
    }

    // Disable melee feature on melee_one_hand -> meleeDamage & meleeAttackRangeFx become 0
    const wt2 = dataRegistry.getWeaponTypesData();
    setWeaponTypeFeature(wt2.types.melee_one_hand, 'melee', false);
    assert.equal(dataRegistry.saveWeaponTypesData(wt2).ok, true);
    const gs2 = new GameState({ ...engineConfig, simSnapshot: dataRegistry.getSimSnapshot() });
    const profNoMelee = gs2.movementSystem.getPhysicsProfile({ unitType: 'swordsman', unitTypeIdx: 1, activeLoadoutIdx: 0 });
    assert.equal(profNoMelee.canMelee, false);
    assert.equal(profNoMelee.meleeDamage, 0);
    assert.equal(profNoMelee.meleeAttackRangeFx, 0);

    // Disable ranged feature on ranged -> isRanged becomes false and maxAmmo becomes 0 even when archer uStat has maxAmmo
    const wt3 = dataRegistry.getWeaponTypesData();
    setWeaponTypeFeature(wt3.types.ranged, 'ranged', false);
    assert.equal(dataRegistry.saveWeaponTypesData(wt3).ok, true);
    const gs3 = new GameState({ ...engineConfig, simSnapshot: dataRegistry.getSimSnapshot() });
    const profNoRanged = gs3.movementSystem.getPhysicsProfile({ unitType: 'archer', unitTypeIdx: 3, activeLoadoutIdx: 0 });
    assert.equal(profNoRanged.isRanged, false);
    assert.equal(profNoRanged.maxAmmo, 0);
  } finally {
    reset();
  }
});

test('per-resource mining restriction rejects disallowed nodes and accepts allowed ones', () => {
  reset();
  try {
    const sm = new UnitsBuildingsStateManager();
    const res = sm.setWeaponTypeFeature('work_tools', 'mine', true, { resources: ['wood'] });
    assert.equal(res, true);

    const gs = new GameState({ ...engineConfig, simSnapshot: dataRegistry.getSimSnapshot() });
    fillTeamResources(gs, 1);

    // Spawn HQ and worker company holding work_tools (wood-only now)
    gs.constructionSystem.createBuilding({ type: 'citadel', team: 1, xFx: 2048 * FX_ONE, zFx: 2048 * FX_ONE, instantComplete: true, gameState: gs });
    const worker = gs.spawnCompany({ team: 1, unitType: 'worker', spawnMetersX: 2058, spawnMetersZ: 2048, facingDir: 0, count: 2 });

    // Create a gold mine and a wood tree near the worker
    const mine = gs.economySystem.mines.values().next().value;
    assert.ok(mine, 'map has at least one mineral mine');

    const ab = resolveCompanyAbilities(worker, gs.unitStats?.units || dataRegistry.getUnitStats().units, dataRegistry.getUnitsVisuals(), dataRegistry.getWeaponTypesData());
    assert.deepEqual(ab.miningResources, ['wood']);

    // Ordering this wood-only unit to gather the mineral mine must be rejected
    const okMine = gs.economySystem.assignWorkerGatheringOrder([worker.id], mine.xFx, mine.zFx, 1, gs, false);
    assert.equal(okMine, false, 'wood-only unit cannot be assigned to gather mineral mine');
    assert.equal(gs.economySystem.companyGatherTasks.has(worker.id), false);

    // Ordering to gather a tree succeeds
    const tree = gs.economySystem.findNearestGrownTree(2058 * FX_ONE, 2048 * FX_ONE, 400 * FX_ONE);
    assert.ok(tree, 'map has a nearby grown tree');
    const okWood = gs.economySystem.assignWorkerGatheringOrder([worker.id], tree.xFx, tree.zFx, 1, gs, false);
    assert.equal(okWood, true, 'wood-only unit CAN gather tree');
    assert.equal(gs.economySystem.companyGatherTasks.get(worker.id)?.resourceType, 'wood');
  } finally {
    reset();
  }
});

test('swapping weapon sets updates abilities live, cancels invalid work queues, and preserves passive carry across sets', () => {
  reset();
  try {
    const sm = new UnitsBuildingsStateManager();
    const uid = sm.createNewUnit({ name: 'Flex Artisan', weaponR: 'melee_one_hand', weaponL: 'shield' });
    // Put work_tools in Set 2 R and carrier backpack in Set 2 L
    sm.setUnitLoadoutWeaponType(uid, 'loadout2', 'weapon_socket_R', 'work_tools');
    sm.setUnitLoadoutWeaponType(uid, 'loadout2', 'weapon_socket_L', 'carrier');

    // Also add passive carrier onto swordsman loadout2 so we test passive carry capacity while Set 1 is active
    const wt = dataRegistry.getWeaponTypesData();
    const stats = dataRegistry.getUnitStats().units;
    const vis = dataRegistry.getUnitsVisuals();
    const abSet1 = resolveUnitTypeAbilities(uid, stats, vis, 0, wt);
    assert.equal(abSet1.canMelee, true);
    assert.equal(abSet1.canBuild, false);
    assert.equal(abSet1.canMine, false);
    assert.equal(abSet1.carryBonus, 40, 'passive carrier in Set 2 still gives +40 carry bonus in Set 1');

    const abSet2 = resolveUnitTypeAbilities(uid, stats, vis, 1, wt);
    assert.equal(abSet2.canMelee, false);
    assert.equal(abSet2.canBuild, true);
    assert.equal(abSet2.canMine, true);
    assert.equal(abSet2.carryBonus, 40);

    const gs = new GameState({ ...engineConfig, simSnapshot: dataRegistry.getSimSnapshot() });
    fillTeamResources(gs, 1);
    gs.constructionSystem.createBuilding({ type: 'citadel', team: 1, xFx: 2048 * FX_ONE, zFx: 2048 * FX_ONE, instantComplete: true, gameState: gs });
    const flex = gs.spawnCompany({ team: 1, unitType: uid, spawnMetersX: 2058, spawnMetersZ: 2048, facingDir: 0, count: 2 });

    // Carry capacity & snapshot include passive +40 even while Set 1 is active
    const snapSet1 = gs.packSnapshot().economy;
    assert.equal(snapSet1.companyStates[flex.id].carryBonus, 40);

    // While holding sword+shield (Set 1), cannot gather trees
    const tree = gs.economySystem.findNearestGrownTree(2058 * FX_ONE, 2048 * FX_ONE, 400 * FX_ONE);
    assert.ok(tree);
    assert.equal(gs.economySystem.assignWorkerGatheringOrder([flex.id], tree.xFx, tree.zFx, 1, gs, false), false);

    // Switch to Set 2 (work_tools) -> immediately can mine and build!
    gs.processCommands([{ type: CommandTypes.SWITCH_COMPANY_WEAPON, payload: { companyId: flex.id, targetLoadoutIdx: 1 } }]);
    assert.equal(flex.activeLoadoutIdx, 1);
    assert.equal(gs.economySystem.assignWorkerGatheringOrder([flex.id], tree.xFx, tree.zFx, 1, gs, false), true);
    assert.equal(gs.economySystem.companyGatherTasks.has(flex.id), true);
    assert.ok((gs.economySystem.companyGatherTasks.get(flex.id)?.carryCapacity || 0) >= 85);

    // Switch back to Set 1 (sword+shield) -> active gathering order is cleanly aborted because swords cannot mine!
    gs.processCommands([{ type: CommandTypes.SWITCH_COMPANY_WEAPON, payload: { companyId: flex.id, targetLoadoutIdx: 0 } }]);
    assert.equal(flex.activeLoadoutIdx, 0);
    assert.equal(gs.economySystem.companyGatherTasks.has(flex.id), false);
    assert.equal(flex.isWorking, false);
  } finally {
    reset();
  }
});

test('mixed unit holding sword + work tool both fights and builds/mines, and combined weapon group works', () => {
  reset();
  try {
    const sm = new UnitsBuildingsStateManager();
    // 1. Mixed two-hand loadout: melee_one_hand (R) + work_tools (L)
    const mixedId = sm.createNewUnit({ name: 'Battle Sapper', weaponR: 'melee_one_hand', weaponL: 'work_tools' });

    // 2. Single combined weapon group: battleaxe_pick (melee + build + mine wood/stone)
    const comboTypeId = sm.createWeaponType({ label: 'Battle Pickaxe', hands: 1, isRanged: false });
    sm.setWeaponTypeFeature(comboTypeId, 'build', true, { traits: ['mason'], label: 'Mason' });
    sm.setWeaponTypeFeature(comboTypeId, 'mine', true, { resources: ['stone'] });
    const comboUnitId = sm.createNewUnit({ name: 'Stonebreaker', weaponR: comboTypeId, weaponL: 'none' });

    const gs = new GameState({ ...engineConfig, simSnapshot: dataRegistry.getSimSnapshot() });
    fillTeamResources(gs, 1);

    const mixed = gs.spawnCompany({ team: 1, unitType: mixedId, spawnMetersX: 2040, spawnMetersZ: 2040, facingDir: 0, count: 2 });
    const combo = gs.spawnCompany({ team: 1, unitType: comboUnitId, spawnMetersX: 2045, spawnMetersZ: 2040, facingDir: 0, count: 2 });

    const uStats = dataRegistry.getUnitStats().units;
    const uVis = dataRegistry.getUnitsVisuals();
    const wt = dataRegistry.getWeaponTypesData();

    const mixedAb = resolveCompanyAbilities(mixed, uStats, uVis, wt);
    assert.equal(mixedAb.canMelee, true);
    assert.equal(mixedAb.canFight, true);
    assert.equal(mixedAb.canBuild, true);
    assert.equal(mixedAb.canMine, true);
    assert.equal(mixedAb.canWork, true);

    const comboAb = resolveCompanyAbilities(combo, uStats, uVis, wt);
    assert.equal(comboAb.canMelee, true);
    assert.equal(comboAb.canFight, true);
    assert.equal(comboAb.canBuild, true);
    assert.deepEqual(comboAb.buildTraits, ['mason']);
    assert.deepEqual(comboAb.buildLabels, ['Mason']);
    assert.deepEqual(comboAb.miningResources, ['stone']);

    // Check mason vs builder trait enforcement
    assert.equal(companyCanBuild(mixed, ['builder']), true);
    assert.equal(companyCanBuild(mixed, ['mason']), false);
    assert.equal(companyCanBuild(combo, ['mason']), true);
    assert.equal(companyCanBuild(combo, ['builder']), false);

    // pickBuilders picks only qualified builders
    const pickedMason = pickBuilders(gs, 1, [], ['mason'], true);
    assert.deepEqual(pickedMason, [combo.id]);

    // Check economy snapshot propagates live abilities to UI/cursors
    const ecoSnap = gs.packSnapshot().economy;
    assert.equal(ecoSnap.companyStates[mixed.id].canFight, true);
    assert.equal(ecoSnap.companyStates[mixed.id].canBuild, true);
    assert.equal(ecoSnap.companyStates[combo.id].canMine, true);
    assert.deepEqual(ecoSnap.companyStates[combo.id].miningResources, ['stone']);
  } finally {
    reset();
  }
});

test('Weapons and Units lab UIs expose feature-driven controls with no static isWorker checkbox', () => {
  reset();
  try {
    const sm = new UnitsBuildingsStateManager();
    const wtHtml = renderWeaponsRightInspectorHtml(sm, 'work_tools');
    assert.ok(wtHtml.includes('Weapon Features'), 'Weapons tab shows Weapon Features section');
    assert.ok(wtHtml.includes('data-wt-feature="build"'));
    assert.ok(wtHtml.includes('data-wt-feature="mine"'));
    assert.ok(wtHtml.includes('data-wt-feature="carry"'));
    assert.ok(wtHtml.includes('data-wt-mine-res="wood"'));
    assert.ok(wtHtml.includes('id="ub-wt-build-label"'));
    assert.ok(!wtHtml.includes('data-wt-toggle-field="isWorkTool"'));

    const workerHtml = renderUnitRightInspectorHtml(sm, 'worker', 'main');
    assert.ok(workerHtml.includes('Builder:') && workerHtml.includes('workStats.buildRatePercent'), 'worker Unit tab opens Build panel with weapon build label');
    assert.ok(workerHtml.includes('Mine'), 'worker Unit tab opens Mine panel');
    assert.ok(workerHtml.includes('id="ub-carry-total"'), 'worker Unit tab renders live Carry capacity');
    assert.ok(!workerHtml.includes('data-unit-flag="isWorker"'), 'manual isWorker checkbox removed');

    const swordHtml = renderUnitRightInspectorHtml(sm, 'swordsman', 'main');
    assert.ok(swordHtml.includes('Melee Weapon'), 'swordsman opens Melee Weapon panel');
    assert.ok(swordHtml.includes('Shield'), 'swordsman opens Shield panel');
    assert.ok(!swordHtml.includes('workStats.buildRatePercent'), 'swordsman omits Build panel');
  } finally {
    reset();
  }
});
