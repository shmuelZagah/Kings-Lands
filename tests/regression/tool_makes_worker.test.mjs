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
import { resolveUnitTypeAbilities } from '../../src/data/raceRuntimeRules.js';
import { setWeaponTypeFeature } from '../../src/tools/studio/weaponRules.js';

function setup() {
  globalThis.localStorage.clear();
  dataRegistry.resetToDefaults();
  const us = dataRegistry.getUnitStats();
  us.units.kat_builder = { ...us.units.worker, id: 'kat_builder', name: 'Kat Builder', race: 'katiler' };
  const uv = dataRegistry.getUnitsVisuals();
  uv.units.kat_builder = { ...JSON.parse(JSON.stringify(uv.units.worker)), id: 'kat_builder', race: 'katiler' };
  return { us, uv };
}

test('a unit holding a work tool gains build/mine abilities through tool features, and stops when features go', () => {
  const { us, uv } = setup();
  const wt = dataRegistry.getWeaponTypesData();
  setWeaponTypeFeature(wt.types.work_tools, 'build', false);
  setWeaponTypeFeature(wt.types.work_tools, 'mine', false);
  assert.equal(dataRegistry.saveWeaponTypesData(wt).ok, true);
  assert.equal(dataRegistry.saveUnits({ stats: us, visuals: uv }).ok, true);
  const abOff = resolveUnitTypeAbilities(
    'kat_builder',
    dataRegistry.getUnitStats().units,
    dataRegistry.getUnitsVisuals(),
    0,
    dataRegistry.getWeaponTypesData()
  );
  assert.equal(abOff.canBuild, false);
  assert.equal(abOff.canMine, false);
  assert.equal(abOff.canWork, false);

  const wt2 = dataRegistry.getWeaponTypesData();
  setWeaponTypeFeature(wt2.types.work_tools, 'build', true, { traits: ['builder'], label: 'Builder' });
  setWeaponTypeFeature(wt2.types.work_tools, 'mine', true, { resources: ['wood', 'iron'] });
  assert.equal(dataRegistry.saveWeaponTypesData(wt2).ok, true);
  const abOn = resolveUnitTypeAbilities(
    'kat_builder',
    dataRegistry.getUnitStats().units,
    dataRegistry.getUnitsVisuals(),
    0,
    dataRegistry.getWeaponTypesData()
  );
  assert.equal(abOn.canBuild, true);
  assert.equal(abOn.canMine, true);
  assert.equal(abOn.canWork, true);
  assert.deepEqual(abOn.miningResources, ['wood', 'iron']);
  assert.equal(dataRegistry.getUnitStats().units.kat_builder.toolWorker, undefined);
});
