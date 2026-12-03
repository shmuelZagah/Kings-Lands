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
import {
  renderWeaponsLeftListHtml,
  renderWeaponsRightInspectorHtml
} from '../../src/tools/units_buildings/weaponsTabRenderer.js';

setSimDataSource(() => liveView());
function liveView() {
  return dataRegistry.getSimView();
}

test('Stage 2: Weapons tab state CRUD, capability editing, usage blocking, and save via dataRegistry', () => {
  const sm = new UnitsBuildingsStateManager();
  sm.resetAllToDefaults();

  try {
    // 1. All 10 initial groups render in the left list with dark-slate styling
    const leftHtml = renderWeaponsLeftListHtml(sm, 'melee_one_hand');
    for (const id of [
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
    ]) {
      assert.ok(leftHtml.includes(`data-select-weapon-type="${id}"`), `Left list includes ${id}`);
    }
    assert.ok(leftHtml.includes('+ New Weapon Group'));

    // 2. Deleting an in-use shipped type is blocked and lists who uses it
    const blockSword = sm.deleteWeaponType('melee_one_hand');
    assert.equal(blockSword.ok, false);
    assert.ok(blockSword.error.includes('Cannot delete'), 'Blocked message explains rejection in English');
    assert.ok(
      blockSword.error.includes('Swordsman') || blockSword.error.includes('swordsman') || blockSword.error.includes('skins'),
      'Blocked message lists who uses the weapon type'
    );

    const errLeftHtml = renderWeaponsLeftListHtml(sm, 'melee_one_hand', blockSword.error);
    assert.ok(errLeftHtml.includes('id="ub-wt-delete-error"'));
    assert.ok(errLeftHtml.replace(/&quot;/g, '"').includes(blockSword.error));

    // 3. Create, rename, toggle capabilities, add/remove capabilities, persist via dataRegistry
    const createdId = sm.createWeaponType({ label: 'Halberd Flail', hands: 2, isRanged: false });
    assert.ok(dataRegistry.getWeaponTypesData().types[createdId], 'Created weapon type saved to dataRegistry');

    assert.equal(sm.renameWeaponType(createdId, 'Heavy Flail'), true);
    assert.equal(sm.weaponTypesData.types[createdId].label, 'Heavy Flail');

    sm.toggleWeaponTypeCapability(createdId, 'opensFormations', 'wedge');
    assert.ok(dataRegistry.getWeaponTypesData().types[createdId].opensFormations.includes('wedge'));

    sm.toggleWeaponTypeCapability(createdId, 'parameterGroups', 'block');
    assert.ok(dataRegistry.getWeaponTypesData().types[createdId].parameterGroups.includes('block'));

    // Actions are code-known: no way to create or remove them from the lab
    assert.equal(typeof sm.addWeaponCapability, 'undefined', 'No add-action/formation/mode API');
    assert.equal(typeof sm.removeWeaponCapability, 'undefined', 'No remove-capability API');
    const bogus = sm.toggleWeaponTypeCapability(createdId, 'grantsActions', 'not_a_real_action');
    assert.notEqual(bogus?.ok, true, 'Unknown action cannot be ticked');
    const common = sm.toggleWeaponTypeCapability(createdId, 'grantsActions', 'die');
    assert.notEqual(common?.ok, true, 'Common action cannot be ticked');
    sm.toggleWeaponTypeCapability(createdId, 'grantsActions', 'attack_bash');
    assert.ok(dataRegistry.getWeaponTypesData().types[createdId].grantsActions.includes('attack_bash'));

    // 4. Right panel renders read-only skins for shipped types (e.g. melee_one_hand) and no import controls
    const rightSwordHtml = renderWeaponsRightInspectorHtml(sm, 'melee_one_hand');
    assert.ok(rightSwordHtml.includes('Weapons in this group'), 'Group panel lists every weapon in the group');
    assert.ok(rightSwordHtml.includes('data-wt-move-skin="sword"'), 'Each weapon can be moved to another group');
    assert.ok(rightSwordHtml.includes('data-wt-preview-skin="sword"'), 'Includes linked skin prefab from gear.json');
    assert.equal(/type="file"/i.test(rightSwordHtml), false, 'No skin file import UI inside Weapons tab');

    // 5. Deleting unused custom type succeeds cleanly
    const delUnused = sm.deleteWeaponType(createdId);
    assert.equal(delUnused.ok, true);
    assert.equal(dataRegistry.getWeaponTypesData().types[createdId], undefined);

    // 6. UnitsBuildingsLabApp exposes the 4th Weapons tab in the segmented control
    const appSrc = fs.readFileSync(
      new URL('../../src/tools/units_buildings/unitsBuildingsLabApp.js', import.meta.url),
      'utf8'
    );
    assert.ok(appSrc.includes('id="ub-tab-weapons"'), 'Weapons tab button wired in segmented control');
    assert.ok(appSrc.includes("this.activeTab === 'weapons'"), 'Weapons tab branch wired');
  } finally {
    sm.resetAllToDefaults();
    sm.destroy();
  }
});
