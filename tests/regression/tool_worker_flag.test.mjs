import test from 'node:test';
import assert from 'node:assert/strict';
import { dataRegistry } from '../../src/data/dataRegistry.js';
import { resolveUnitTypeAbilities, resolveCompanyAbilities } from '../../src/data/raceRuntimeRules.js';
import { workToolsOf } from '../../src/tools/studio/weaponRules.js';

test('unit work and combat abilities come strictly from equipped weapon features with no static worker flags', () => {
  dataRegistry.resetToDefaults();
  const units = dataRegistry.getUnitStats().units;
  const uv = dataRegistry.getUnitsVisuals();
  const wt = dataRegistry.getWeaponTypesData();
  let toolUnits = 0;
  for (const [id, st] of Object.entries(units)) {
    assert.equal(st.isWorker, undefined, `${id}: legacy isWorker flag removed`);
    assert.equal(st.toolWorker, undefined, `${id}: legacy toolWorker flag removed`);
    assert.equal(st.buildTraits, undefined, `${id}: legacy buildTraits moved to weapon group`);
    const t = workToolsOf(uv.units?.[id], uv.prefabs, wt, 0);
    const shouldWork = t.work || t.mining.length > 0;
    const uAb = resolveUnitTypeAbilities(id, units, uv, 0, wt);
    const cAb = resolveCompanyAbilities({ unitType: id, activeLoadoutIdx: 0 }, units, uv, wt);
    assert.equal(uAb.canWork, shouldWork, `${id}: resolveUnitTypeAbilities.canWork matches weapon features`);
    assert.equal(cAb.canWork, shouldWork, `${id}: resolveCompanyAbilities.canWork matches weapon features`);
    if (shouldWork) toolUnits++;
  }
  assert.ok(toolUnits > 0, 'at least one shipped unit holds work or mining tools');
});
