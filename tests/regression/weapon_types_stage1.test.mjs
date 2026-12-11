import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

if (typeof globalThis.localStorage === 'undefined') {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
    key: (i) => [...store.keys()][i] ?? null,
    get length() {
      return store.size;
    }
  };
}
if (typeof globalThis.window === 'undefined') {
  globalThis.window = {
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {},
    localStorage: globalThis.localStorage
  };
}
if (typeof globalThis.document === 'undefined') {
  const noop = () => {};
  const ctx2d = new Proxy({}, { get: () => noop });
  globalThis.document = {
    addEventListener: noop,
    removeEventListener: noop,
    visibilityState: 'visible',
    createElement: () => ({ width: 64, height: 64, style: {}, getContext: () => ctx2d })
  };
}

import { dataRegistry } from '../../src/data/dataRegistry.js';
import { computeCapabilitiesForLoadout, resolveUnitActiveCapabilities } from '../../src/sim/combatCapabilitiesRegistry.js';
import { applySimSnapshot, simWeaponTypes } from '../../src/sim/simConfig.js';
import { ACTION_CLIPS, getCombatBase, getEquipmentCombatBase } from '../../src/tools/studio/clipResolver.js';
import { grantedActions, loadoutsOf, weaponTypeOf, resolveWeaponTypeId } from '../../src/tools/studio/weaponRules.js';
import { GameState } from '../../src/sim/gameState.js';

const engineConfig = JSON.parse(
  fs.readFileSync(new URL('../../src/data/shared/engineConfig.json', import.meta.url), 'utf8')
);

function reset() {
  globalThis.localStorage.clear();
  dataRegistry.resetToDefaults();
}

/**
 * Exact pre-Stage-1 snapshot oracle captured for every shipped unit and hero before
 * migrating capabilities / weapon rules into shared/weaponTypes.json.
 */
const SHIPPED_UNIT_ORACLE = {
  worker: {
    allowedFormations: ['square'],
    eligibleFormations: ['square'],
    allowedModes: [],
    eligibleModes: [],
    isRangedLoadout: false,
    combatBase: 'attack_slash',
    eqClipBase: null,
    // Intentional change (weapon groups): worker_hammer is in the Work Tools group, which grants these in main.
    actions: ['attack_slash', 'die', 'knocked_down', 'take_damage', 'victory_cheer', 'worker_build', 'worker_chop', 'worker_mine'],
    loadoutOverrides: {
      loadout2: {
        eqClipBase: null,
        actions: ['attack_slash', 'die', 'knocked_down', 'take_damage', 'victory_cheer']
      }
    }
  },
  swordsman: {
    allowedFormations: ['square', 'shieldWall'],
    eligibleFormations: ['square', 'shieldWall'],
    allowedModes: ['holdGround', 'chargeImpact'],
    eligibleModes: ['holdGround', 'chargeImpact'],
    isRangedLoadout: false,
    combatBase: 'attack_slash',
    eqClipBase: 'attack_slash',
    actions: ['attack_slash', 'block', 'die', 'knocked_down', 'take_damage', 'victory_cheer']
  },
  spearman: {
    // Intentional change (weapon groups): spear is Medium reach, which opens no spear wall.
    allowedFormations: ['square'],
    eligibleFormations: ['square', 'shieldWall'],
    allowedModes: ['holdGround', 'chargeImpact'],
    eligibleModes: ['holdGround', 'chargeImpact'],
    isRangedLoadout: false,
    combatBase: 'attack_thrust',
    eqClipBase: 'attack_thrust',
    actions: ['attack_thrust', 'block', 'die', 'knocked_down', 'take_damage', 'victory_cheer']
  },
  archer: {
    allowedFormations: ['square'],
    eligibleFormations: ['square'],
    allowedModes: ['fireAtWill', 'holdGround'],
    eligibleModes: ['fireAtWill', 'holdGround', 'skirmishKite'],
    isRangedLoadout: true,
    combatBase: 'shoot_bow',
    eqClipBase: 'shoot_bow',
    actions: ['attack_bash', 'block', 'die', 'knocked_down', 'shoot_bow', 'take_damage', 'victory_cheer']
  },
  cavalry: {
    allowedFormations: ['square', 'wedge'],
    eligibleFormations: ['square', 'wedge'],
    allowedModes: ['holdGround', 'chargeImpact'],
    eligibleModes: ['holdGround', 'chargeImpact'],
    isRangedLoadout: false,
    combatBase: 'attack_thrust',
    eqClipBase: 'attack_thrust',
    actions: ['attack_thrust', 'block', 'die', 'knocked_down', 'take_damage', 'victory_cheer']
  },
  ballista: {
    allowedFormations: ['square'],
    eligibleFormations: ['square'],
    allowedModes: ['fireAtWill', 'holdGround'],
    eligibleModes: ['fireAtWill', 'holdGround', 'skirmishKite'],
    isRangedLoadout: true,
    combatBase: 'shoot_bow',
    eqClipBase: null,
    actions: ['attack_slash', 'die', 'knocked_down', 'take_damage', 'victory_cheer']
  }
};

const SHIPPED_HERO_ORACLE = {
  wizard: {
    // Intentional change (weapon groups): wizard_staff is Medium reach and wizard_tome is an Accessory.
    allowedFormations: ['square'],
    eligibleFormations: ['square'],
    allowedModes: ['holdGround', 'chargeImpact'],
    eligibleModes: ['holdGround', 'chargeImpact'],
    isRangedLoadout: false,
    combatBase: 'attack_thrust',
    eqClipBase: 'attack_thrust',
    actions: ['attack_thrust', 'die', 'knocked_down', 'take_damage', 'victory_cheer']
  },
  ravan: {
    allowedFormations: ['square'],
    eligibleFormations: ['square', 'shieldWall'],
    allowedModes: ['holdGround', 'chargeImpact'],
    eligibleModes: ['holdGround', 'chargeImpact'],
    isRangedLoadout: false,
    combatBase: 'attack_slash',
    eqClipBase: 'attack_slash',
    actions: ['attack_slash', 'die', 'knocked_down', 'take_damage', 'victory_cheer']
  },
  the_king: {
    allowedFormations: ['square', 'shieldWall'],
    eligibleFormations: ['square', 'shieldWall'],
    allowedModes: ['holdGround', 'chargeImpact'],
    eligibleModes: ['holdGround', 'chargeImpact'],
    isRangedLoadout: false,
    combatBase: 'attack_slash',
    eqClipBase: 'attack_slash',
    actions: ['attack_slash', 'block', 'die', 'knocked_down', 'take_damage', 'victory_cheer']
  },
  sisnat: {
    allowedFormations: ['square', 'wedge'],
    eligibleFormations: ['square', 'wedge'],
    allowedModes: ['holdGround', 'chargeImpact'],
    eligibleModes: ['holdGround', 'chargeImpact'],
    isRangedLoadout: false,
    combatBase: 'attack_slash',
    eqClipBase: 'attack_slash',
    // Intentional change (weapon groups): sisnat_double_axe is now Melee 2H, which grants block.
    actions: ['attack_slash', 'block', 'die', 'knocked_down', 'take_damage', 'victory_cheer']
  }
};

test('Stage 1 equivalence: every shipped unit produces identical formations, modes, ranged flag, combat clip, and granted actions', () => {
  reset();
  const unitStats = dataRegistry.getUnitStats();
  const visuals = dataRegistry.getCombinedVisuals();
  const wtData = dataRegistry.getWeaponTypesData();

  for (const [uid, expected] of Object.entries(SHIPPED_UNIT_ORACLE)) {
    const uStat = unitStats.units[uid];
    const uVis = visuals.units[uid];
    assert.ok(uStat, `shipped unit ${uid} exists in unitStats`);
    assert.ok(uVis, `shipped unit ${uid} exists in visuals`);

    for (const ld of loadoutsOf(uVis)) {
      const ldExp = { ...expected, ...(expected.loadoutOverrides?.[ld.id] || {}) };
      const caps = computeCapabilitiesForLoadout(
        uStat,
        uVis,
        visuals,
        ld.id,
        unitStats.formationRules,
        wtData
      );
      const eligibleF = caps.formations.filter((f) => f.eligible).map((f) => f.id);
      const eligibleM = caps.modes.filter((m) => m.eligible).map((m) => m.id);
      assert.deepEqual(caps.allowedFormations, ldExp.allowedFormations, `${uid}:${ld.id} allowedFormations`);
      assert.deepEqual(eligibleF, ldExp.eligibleFormations, `${uid}:${ld.id} eligibleFormations`);
      assert.deepEqual(caps.allowedModes, ldExp.allowedModes, `${uid}:${ld.id} allowedModes`);
      assert.deepEqual(eligibleM, ldExp.eligibleModes, `${uid}:${ld.id} eligibleModes`);
      assert.equal(caps.isRangedLoadout, ldExp.isRangedLoadout, `${uid}:${ld.id} isRangedLoadout`);

      const eqClipBase = getEquipmentCombatBase(ld.equipment, visuals.prefabs, uid, wtData);
      const combatBase = getCombatBase({ ...uVis, equipment: ld.equipment }, uVis.race || 'human', visuals.prefabs, wtData);
      const granted = grantedActions({ ...visuals, weaponTypes: wtData }, { ...uVis, equipment: ld.equipment }, ACTION_CLIPS, { allLoadouts: false }).actions.slice().sort();

      assert.equal(eqClipBase, ldExp.eqClipBase, `${uid}:${ld.id} eqClipBase`);
      assert.equal(combatBase, ldExp.combatBase, `${uid}:${ld.id} combatBase`);
      assert.deepEqual(granted, ldExp.actions, `${uid}:${ld.id} grantedActions`);
    }
  }
});

test('Stage 1 equivalence: every shipped hero produces identical formations, modes, ranged flag, combat clip, and granted actions', () => {
  reset();
  const unitStats = dataRegistry.getUnitStats();
  const visuals = dataRegistry.getCombinedVisuals();
  const heroes = dataRegistry.getHeroes();
  const wtData = dataRegistry.getWeaponTypesData();

  for (const [hid, expected] of Object.entries(SHIPPED_HERO_ORACLE)) {
    const hDef = heroes[hid];
    assert.ok(hDef, `shipped hero ${hid} exists`);

    for (const ld of loadoutsOf(hDef)) {
      const caps = computeCapabilitiesForLoadout(
        { id: hid, isMounted: hDef.isMounted, mountType: hDef.mountType },
        hDef,
        visuals,
        ld.id,
        unitStats.formationRules,
        wtData
      );
      const eligibleF = caps.formations.filter((f) => f.eligible).map((f) => f.id);
      const eligibleM = caps.modes.filter((m) => m.eligible).map((m) => m.id);
      assert.deepEqual(caps.allowedFormations, expected.allowedFormations, `hero:${hid}:${ld.id} allowedFormations`);
      assert.deepEqual(eligibleF, expected.eligibleFormations, `hero:${hid}:${ld.id} eligibleFormations`);
      assert.deepEqual(caps.allowedModes, expected.allowedModes, `hero:${hid}:${ld.id} allowedModes`);
      assert.deepEqual(eligibleM, expected.eligibleModes, `hero:${hid}:${ld.id} eligibleModes`);
      assert.equal(caps.isRangedLoadout, expected.isRangedLoadout, `hero:${hid}:${ld.id} isRangedLoadout`);

      const eqClipBase = getEquipmentCombatBase(ld.equipment, visuals.prefabs, hid, wtData);
      const combatBase = getCombatBase({ ...hDef, equipment: ld.equipment }, hDef.race || 'human', visuals.prefabs, wtData);
      const granted = grantedActions({ ...visuals, weaponTypes: wtData }, { ...hDef, equipment: ld.equipment }, ACTION_CLIPS, { allLoadouts: false }).actions.slice().sort();

      assert.equal(eqClipBase, expected.eqClipBase, `hero:${hid}:${ld.id} eqClipBase`);
      assert.equal(combatBase, expected.combatBase, `hero:${hid}:${ld.id} combatBase`);
      assert.deepEqual(granted, expected.actions, `hero:${hid}:${ld.id} grantedActions`);
    }
  }
});

test('Stage 1 aliases and canonical weapon groups map cleanly without mutating existing prefabs', () => {
  reset();
  const wtData = dataRegistry.getWeaponTypesData();
  const expectedTypes = [
    'melee_one_hand',
    'melee_two_hand',
    'ranged',
    'shield',
    'hybrid_melee_throw',
    'melee_long_one_hand',
    'melee_long_two_hand',
    'melee_medium',
    'work_tools',
    'accessories'
  ];
  for (const tid of expectedTypes) {
    assert.ok(wtData.types[tid], `initial weapon type ${tid} exists`);
  }
  assert.equal(resolveWeaponTypeId('melee_short', wtData), 'melee_one_hand');
  assert.equal(resolveWeaponTypeId('melee_long', wtData), 'melee_long_one_hand');
  assert.equal(resolveWeaponTypeId('bow', wtData), 'ranged');
  assert.equal(resolveWeaponTypeId('thrown', wtData), 'hybrid_melee_throw');
  assert.equal(resolveWeaponTypeId('shield', wtData), 'shield');
  assert.equal(weaponTypeOf({ weaponType: 'melee_short' }, wtData), 'melee_one_hand');
  assert.equal(weaponTypeOf({ weaponType: 'melee_medium' }, wtData), 'melee_medium');

  // Verify melee_medium does NOT open spearWall whereas melee_long_one_hand DOES
  const visMed = { id: 'med_u', equipment: { weapon_socket_R: { prefab: 'med_spear' } } };
  const visLong = { id: 'long_u', equipment: { weapon_socket_R: { prefab: 'pike' } } };
  const prefabs = { ...dataRegistry.getGear(), med_spear: { weaponType: 'melee_medium' } };
  const capsMed = computeCapabilitiesForLoadout({ id: 'med_u' }, visMed, { prefabs }, 'main', null, wtData);
  const capsLong = computeCapabilitiesForLoadout({ id: 'long_u' }, visLong, { prefabs }, 'main', null, wtData);
  assert.equal(capsMed.formations.find((f) => f.id === 'spearWall')?.eligible, false);
  assert.equal(capsLong.formations.find((f) => f.id === 'spearWall')?.eligible, true);
});

test('Stage 1 sim snapshot carries weaponTypes edits cleanly into new matches without leaking to old matches', () => {
  reset();
  const snapBefore = dataRegistry.getSimSnapshot();
  assert.ok(Object.isFrozen(snapBefore.weaponTypes));
  assert.ok(snapBefore.weaponTypes.types.melee_one_hand);

  const wtCopy = dataRegistry.getWeaponTypesData();
  wtCopy.types.glaive_custom = {
    id: 'glaive_custom',
    label: 'Glaive (Custom)',
    hands: 2,
    isRanged: false,
    grantsActions: ['attack_thrust', 'block'],
    opensFormations: ['spearWall', 'pikePhalanx'],
    opensModes: ['holdGround', 'chargeImpact'],
    parameterGroups: ['melee', 'block']
  };
  assert.ok(dataRegistry.saveWeaponTypesData(wtCopy).ok);

  const visCopy = dataRegistry.getUnitsVisuals();
  visCopy.prefabs.custom_glaive_pf = { id: 'custom_glaive_pf', name: 'Custom Glaive', weaponType: 'glaive_custom', twoHanded: true, parts: [] };
  visCopy.units.swordsman.equipment = { weapon_socket_R: { prefab: 'custom_glaive_pf' } };
  const statsCopy = dataRegistry.getUnitStats();
  delete statsCopy.units.swordsman.allowedFormations;
  delete statsCopy.units.swordsman.loadoutCapabilities;
  assert.ok(dataRegistry.saveUnits({ stats: statsCopy, visuals: visCopy }).ok);

  const snapAfter = dataRegistry.getSimSnapshot();
  assert.notEqual(snapAfter.hash, snapBefore.hash);
  assert.ok(snapAfter.weaponTypes.types.glaive_custom);

  new GameState({ ...engineConfig, simSnapshot: snapAfter });
  assert.ok(simWeaponTypes().types.glaive_custom);

  const activeCaps = resolveUnitActiveCapabilities('swordsman', 0);
  assert.ok(activeCaps.allowedFormations.includes('spearWall'));
  assert.ok(!activeCaps.weaponTypes.includes('melee_one_hand'));
  assert.ok(activeCaps.weaponTypes.includes('glaive_custom'));

  // Older snapshot remains unaffected
  applySimSnapshot(snapBefore);
  assert.equal(simWeaponTypes().types.glaive_custom, undefined);
});
