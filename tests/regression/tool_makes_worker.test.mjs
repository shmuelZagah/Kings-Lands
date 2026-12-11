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

function setup() {
  globalThis.localStorage.clear();
  dataRegistry.resetToDefaults();
  const us = dataRegistry.getUnitStats();
  us.units.kat_builder = { ...us.units.worker, id: 'kat_builder', name: 'Kat Builder', race: 'katiler' };
  delete us.units.kat_builder.toolWorker;
  const uv = dataRegistry.getUnitsVisuals();
  uv.units.kat_builder = { ...JSON.parse(JSON.stringify(uv.units.worker)), id: 'kat_builder', race: 'katiler' };
  return { us, uv };
}

test('a unit holding a work tool is a worker through its tools, and stops when the tool flag goes', () => {
  const { us, uv } = setup();
  const wt = dataRegistry.getWeaponTypesData();
  delete wt.types.work_tools.isWorkTool;
  delete wt.types.work_tools.miningTypes;
  assert.equal(dataRegistry.saveWeaponTypesData(wt).ok, true);
  assert.equal(dataRegistry.saveUnits({ stats: us, visuals: uv }).ok, true);
  assert.equal(Boolean(dataRegistry.getUnitStats().units.kat_builder.toolWorker), false);

  const wt2 = dataRegistry.getWeaponTypesData();
  wt2.types.work_tools.isWorkTool = true;
  assert.equal(dataRegistry.saveWeaponTypesData(wt2).ok, true);
  const us2 = dataRegistry.getUnitStats();
  assert.equal(dataRegistry.saveUnits({ stats: us2, visuals: dataRegistry.getUnitsVisuals() }).ok, true);
  assert.equal(dataRegistry.getUnitStats().units.kat_builder.toolWorker, true);

  const wt3 = dataRegistry.getWeaponTypesData();
  delete wt3.types.work_tools.isWorkTool;
  assert.equal(dataRegistry.saveWeaponTypesData(wt3).ok, true);
  assert.equal(dataRegistry.saveUnits({ stats: dataRegistry.getUnitStats(), visuals: dataRegistry.getUnitsVisuals() }).ok, true);
  assert.equal(Boolean(dataRegistry.getUnitStats().units.kat_builder.toolWorker), false);
});
