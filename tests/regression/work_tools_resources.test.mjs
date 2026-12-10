import test from 'node:test';
import assert from 'node:assert/strict';
import { workToolsOf } from '../../src/tools/studio/weaponRules.js';

test('a unit may gather exactly what its tools can mine, over every gear set', () => {
  const wt = { types: { pick: { id: 'pick', isWorkTool: true, miningTypes: ['stone', 'iron'] }, axe: { id: 'axe', miningTypes: ['wood'] }, sword: { id: 'sword' } } };
  const prefabs = { p: { weaponType: 'pick' }, a: { weaponType: 'axe' }, s: { weaponType: 'sword' } };
  const unit = { equipment: { weapon_socket_R: { prefab: 'p' } }, loadouts: { two: { equipment: { weapon_socket_R: { prefab: 'a' } } } } };
  const r = workToolsOf(unit, prefabs, wt);
  assert.equal(r.work, true);
  assert.deepEqual(r.mining.sort(), ['iron', 'stone', 'wood']);
  assert.deepEqual(workToolsOf({ equipment: { weapon_socket_R: { prefab: 's' } } }, prefabs, wt), { work: false, mining: [] });
});
