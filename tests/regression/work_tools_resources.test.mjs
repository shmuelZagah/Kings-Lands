import test from 'node:test';
import assert from 'node:assert/strict';
import { workToolsOf } from '../../src/tools/studio/weaponRules.js';

test('a unit may gather exactly what its tools can mine, over every gear set', () => {
  const wt = { types: { pick: { id: 'pick', isWorkTool: true, miningTypes: ['stone', 'iron'] }, axe: { id: 'axe', miningTypes: ['wood'], isPassive: true, carryBonus: 20 }, sword: { id: 'sword' }, bag: { id: 'bag', carryBonus: 15 } } };
  const prefabs = { p: { weaponType: 'pick' }, a: { weaponType: 'axe' }, s: { weaponType: 'sword' } };
  const unit = { equipment: { weapon_socket_R: { prefab: 'p' } }, loadouts: { two: { equipment: { weapon_socket_R: { prefab: 'a' } } } } };
  const r = workToolsOf(unit, prefabs, wt);
  assert.equal(r.work, true);
  assert.deepEqual(r.mining.sort(), ['iron', 'stone', 'wood']);
  assert.equal(r.carryBonus, 20);
  // An active (non-passive) item in a second gear set does not count; the main set always does.
  const prefabs2 = { ...prefabs, b: { weaponType: 'bag' } };
  const u2 = { equipment: { weapon_socket_R: { prefab: 'b' } }, loadouts: { two: { equipment: { weapon_socket_R: { prefab: 'b' } } } } };
  assert.equal(workToolsOf(u2, prefabs2, wt).carryBonus, 15);
  assert.deepEqual(workToolsOf({ equipment: { weapon_socket_R: { prefab: 's' } } }, prefabs, wt), { work: false, mining: [], carryBonus: 0, buildTraits: [], buildLabels: [] });
});

import { dropoffAllowsEntry } from '../../src/data/raceRuntimeRules.js';
test('workers enter a drop-off building unless the building says no', () => {
  assert.equal(dropoffAllowsEntry({}), true);
  assert.equal(dropoffAllowsEntry({ dropoffEntry: { enter: false } }), false);
});

import { dataRegistry } from '../../src/data/dataRegistry.js';
test('the shipped human backpack is a passive carrier worth +40 even from a second gear set', () => {
  const wt = dataRegistry.getWeaponTypesData();
  const prefabs = dataRegistry.getGear();
  assert.equal(wt.types.carrier.features?.carry?.passive, true);
  assert.equal(wt.types.carrier.features?.carry?.bonus, 40);
  assert.deepEqual(wt.types.carrier.grantsActions, []);
  const pack = prefabs.backpack;
  assert.ok(pack, 'backpack prefab exists');
  assert.equal(pack.weaponType, 'carrier');
  const unit = { equipment: {}, loadouts: { two: { equipment: { quiver_back: { prefab: 'backpack' } } } } };
  assert.equal(workToolsOf(unit, prefabs, wt).carryBonus, 40);
});
