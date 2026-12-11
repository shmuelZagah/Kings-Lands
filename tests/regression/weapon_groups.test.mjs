import test from 'node:test';
import assert from 'node:assert/strict';

if (typeof globalThis.localStorage === 'undefined') {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear()
  };
}
if (typeof globalThis.window === 'undefined') {
  globalThis.window = {
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => {},
    localStorage: globalThis.localStorage
  };
}
if (typeof globalThis.document === 'undefined') {
  globalThis.document = {
    addEventListener: () => {},
    removeEventListener: () => {},
    visibilityState: 'visible',
    createElement: () => ({ width: 64, height: 64, style: {}, getContext: () => ({}) })
  };
}

import fs from 'node:fs';
import { dataRegistry } from '../../src/data/dataRegistry.js';
import { setSimDataSource } from '../../src/sim/simConfig.js';
import { UnitsBuildingsStateManager } from '../../src/tools/units_buildings/unitsBuildingsStateManager.js';
import { renderWeaponsRightInspectorHtml } from '../../src/tools/units_buildings/weaponsTabRenderer.js';
import { isTwoHanded } from '../../src/tools/studio/weaponRules.js';
import { computeCapabilitiesForLoadout } from '../../src/sim/combatCapabilitiesRegistry.js';

setSimDataSource(() => dataRegistry.getSimView());

const fresh = () => {
  const sm = new UnitsBuildingsStateManager();
  sm.resetAllToDefaults();
  return sm;
};
const allPrefabs = () => ({ ...(dataRegistry.getGear() || {}), ...(dataRegistry.getHeroesData()?.prefabs || {}) });
const weaponPrefabs = () => Object.entries(allPrefabs()).filter(([, p]) => p && p.weaponType);

test('every weapon prefab belongs to exactly one existing group', () => {
  fresh();
  const wt = dataRegistry.getWeaponTypesData();
  const weapons = weaponPrefabs();
  assert.equal(weapons.length, 25, 'all 25 weapons are classified');
  for (const [id, p] of weapons) {
    assert.ok(wt.types[p.weaponType], `${id} -> existing group ${p.weaponType}`);
  }
});

test('seed table: weapons sit in the approved groups', () => {
  fresh();
  const pf = allPrefabs();
  const expect = {
    sword: 'melee_one_hand', katiler_greatsword: 'melee_two_hand', sisnat_double_axe: 'melee_two_hand',
    bow: 'ranged', crossbow: 'ranged', katiler_great_bow: 'ranged', shield: 'shield', tower_shield: 'shield',
    javelin: 'hybrid_melee_throw', katiler_throwing_knife: 'hybrid_melee_throw', pike: 'melee_long_one_hand',
    katiler_spear: 'melee_long_two_hand', katiler_ring_staff: 'melee_long_two_hand', spear: 'melee_medium',
    wizard_staff: 'melee_medium', worker_hammer: 'work_tools', wizard_tome: 'accessories'
  };
  for (const [id, g] of Object.entries(expect)) assert.equal(pf[id]?.weaponType, g, id);
});

test('hands come from the group, not the weapon', () => {
  fresh();
  const wt = dataRegistry.getWeaponTypesData();
  const pf = allPrefabs();
  for (const [id, p] of weaponPrefabs()) {
    assert.equal(isTwoHanded(p, wt), Number(wt.types[p.weaponType].hands) === 2, id);
  }
  assert.equal(isTwoHanded(pf.sisnat_double_axe, wt), true);
  assert.equal(isTwoHanded(pf.katiler_spear, wt), true);
  assert.equal(isTwoHanded(pf.pike, wt), false);
});

test('Work Tools grant exactly the worker clips; Accessories open nothing', () => {
  fresh();
  const wt = dataRegistry.getWeaponTypesData();
  assert.deepEqual(wt.types.work_tools.grantsActions.slice().sort(), ['worker_build', 'worker_chop', 'worker_mine']);
  for (const a of wt.types.work_tools.grantsActions) {
    assert.equal(wt.capabilities.actions.find((x) => x.id === a)?.category, 'work');
  }
  const acc = wt.types.accessories;
  assert.deepEqual(acc.grantsActions, []);
  assert.deepEqual(acc.opensFormations || [], []);
  assert.deepEqual(acc.opensModes || [], []);
});

test('lab UI lists only combat/work actions and has no add-action controls', () => {
  const sm = fresh();
  const html = renderWeaponsRightInspectorHtml(sm, 'melee_one_hand');
  for (const common of ['Idle', 'Walk', 'Die', 'Take Damage', 'Knocked Down', 'Victory', 'Switch Weapon']) {
    assert.equal(html.includes(`>${common}<`), false, `common action ${common} hidden`);
  }
  assert.equal(/\+ Add/.test(html), false, 'no "+ Add" forms');
  assert.equal(/data-wt-cap-remove/.test(html), false, 'no capability remove buttons');
  assert.equal(typeof sm.addWeaponCapability, 'undefined');
  assert.equal(typeof sm.removeWeaponCapability, 'undefined');
});

test('moving a weapon to another group persists and changes its capabilities', () => {
  const sm = fresh();
  const res = sm.setWeaponPrefabType('spear', 'melee_long_one_hand');
  assert.equal(res.ok, true);
  assert.equal(allPrefabs().spear.weaponType, 'melee_long_one_hand', 'saved through dataRegistry');
  const wt = dataRegistry.getWeaponTypesData();
  const unitStats = dataRegistry.getUnitStats();
  const visuals = dataRegistry.getCombinedVisuals();
  const caps = computeCapabilitiesForLoadout(unitStats.units.spearman, visuals.units.spearman, visuals, 'main', unitStats.formationRules, wt);
  assert.ok(caps.formations.find((f) => f.id === 'spearWall')?.eligible, 'spearman now gets spear wall');

  // hero prefab goes through the heroes domain
  const hr = sm.setWeaponPrefabType('wizard_staff', 'melee_long_one_hand');
  assert.equal(hr.ok, true);
  assert.equal(dataRegistry.getHeroesData().prefabs.wizard_staff.weaponType, 'melee_long_one_hand');

  assert.equal(sm.setWeaponPrefabType('spear', 'nope').ok, false, 'unknown group rejected');
  sm.resetAllToDefaults();
});

test('deleting a group that still has weapons is blocked with an English message', () => {
  const sm = fresh();
  const r = sm.deleteWeaponType('work_tools');
  assert.equal(r.ok, false);
  assert.ok(/Cannot delete/.test(r.error));
  assert.ok(dataRegistry.getWeaponTypesData().types.work_tools);
});

test('pike and cavalry capabilities are unchanged', () => {
  fresh();
  const wt = dataRegistry.getWeaponTypesData();
  const unitStats = dataRegistry.getUnitStats();
  const visuals = dataRegistry.getCombinedVisuals();
  const cav = computeCapabilitiesForLoadout(unitStats.units.cavalry, visuals.units.cavalry, visuals, 'main', unitStats.formationRules, wt);
  assert.deepEqual(cav.allowedFormations, ['square', 'wedge']);
  assert.ok(!cav.formations.find((f) => f.id === 'spearWall')?.eligible);
  assert.ok(!cav.formations.find((f) => f.id === 'pikePhalanx')?.eligible);
});
