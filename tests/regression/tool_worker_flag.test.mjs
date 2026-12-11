import test from 'node:test';
import assert from 'node:assert/strict';
import { dataRegistry } from '../../src/data/dataRegistry.js';
import { statIsWorker, isWorkerUnit, isCompanyWorker } from '../../src/data/raceRuntimeRules.js';
import { workToolsOf } from '../../src/tools/studio/weaponRules.js';

test('a unit whose tools build or mine counts as a worker everywhere, derived from the tools', () => {
  const units = dataRegistry.getUnitStats().units;
  const uv = dataRegistry.getUnitsVisuals();
  const wt = dataRegistry.getWeaponTypesData();
  let toolUnits = 0;
  for (const [id, st] of Object.entries(units)) {
    const t = workToolsOf(uv.units?.[id], uv.prefabs, wt);
    const should = t.work || t.mining.length > 0;
    assert.equal(Boolean(st.toolWorker), should, `${id}: toolWorker follows the tools`);
    if (should) {
      toolUnits++;
      assert.ok(statIsWorker(st) && isWorkerUnit(id, units) && isCompanyWorker({ unitType: id }, units), `${id} is a worker`);
    }
  }
  assert.ok(toolUnits > 0, 'at least one shipped unit has a work or mining tool');
  assert.equal(statIsWorker({ toolWorker: true }), true);
  assert.equal(statIsWorker({}), false);
});
