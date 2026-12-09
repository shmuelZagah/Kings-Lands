import test from 'node:test';
import assert from 'node:assert/strict';

if (typeof globalThis.localStorage === 'undefined') {
  const store = new Map();
  globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k), clear: () => store.clear(), key: (i) => [...store.keys()][i] ?? null, get length() { return store.size; } };
}
if (typeof globalThis.window === 'undefined') globalThis.window = { addEventListener() {}, removeEventListener() {}, dispatchEvent() {}, localStorage: globalThis.localStorage };
if (typeof globalThis.document === 'undefined') {
  const noop = () => {}; const ctx2d = new Proxy({}, { get: () => noop });
  globalThis.document = { addEventListener: noop, removeEventListener: noop, visibilityState: 'visible', createElement: () => ({ width: 64, height: 64, style: {}, getContext: () => ctx2d }) };
}
import { dataRegistry, LEGACY_DRAFT_STORAGE_KEY, LEGACY_STORAGE_KEYS } from '../../src/data/dataRegistry.js';

const reset = () => { globalThis.localStorage.clear(); dataRegistry.resetToDefaults(); };

test('races: identity, units, bases, gear and heroes per race; mirukenkay is a base unit only', () => {
  reset();
  const ids = dataRegistry.getRaceCards().map((r) => r.id);
  assert.deepEqual(ids.sort(), ['almasir', 'human', 'katiler', 'nefrolai', 'takdik']);
  assert.ok(!ids.includes('mirukenkay'));
  assert.ok(dataRegistry.getRaceCards({ includeBaseOnly: true }).some((r) => r.id === 'mirukenkay' && r.baseOnly));
  const human = dataRegistry.getRaceCard('human');
  assert.ok(human.bases.includes('human_base_1') && human.units.includes('swordsman'));
  assert.ok(Object.keys(dataRegistry.getUnitsForRace('human').stats).includes('swordsman'));
  assert.ok(Object.keys(dataRegistry.getHeroesForRace('human')).length >= 1);
  assert.ok(Object.keys(dataRegistry.getGearForRace('katiler')).every((id) => dataRegistry.getGearForRace('katiler')[id].race === 'katiler'));
  assert.equal(dataRegistry.getRaceCard('nope'), null);
  assert.ok(dataRegistry.getBases('katiler').some((b) => b.id === 'katiler_base'));
  const copy = dataRegistry.getRaceCard('human'); copy.units.length = 0;
  assert.ok(dataRegistry.getRaceCard('human').units.length > 0, 'returns copies');
});

test('per-race buildings manifests are registered and legacy draft keys are cleaned up without overriding shipped data', () => {
  reset();
  for (const rId of ['almasir', 'human', 'katiler', 'nefrolai', 'takdik']) {
    assert.equal(dataRegistry.getRaceCard(rId)?.files?.buildings, `races/${rId}/buildings.json`, `${rId} manifest links buildings file`);
  }

  globalThis.localStorage.setItem('kings_lands_studio_draft_v3', JSON.stringify({ units: { swordsman: { selectionRingRadius: 9.99 } } }));
  globalThis.localStorage.setItem(LEGACY_DRAFT_STORAGE_KEY, JSON.stringify({ v: 1, overrides: { unitStats: { units: { swordsman: { hp: 777 } } } } }));
  globalThis.localStorage.setItem(LEGACY_STORAGE_KEYS.BUILDING_SKINS, JSON.stringify({ house: { active: 'cube', items: {} } }));
  globalThis.localStorage.setItem(LEGACY_STORAGE_KEYS.UNIT_STATS, JSON.stringify({ units: { swordsman: { hp: 777 } } }));

  dataRegistry.reloadFromStorage();

  const vis = dataRegistry.getUnitsVisuals();
  assert.notEqual(dataRegistry.getUnitStats('swordsman').hp, 777, 'legacy unit stats key does not override shipped stats');
  assert.ok(vis.units.human_base_1?.hierarchy, 'base meshes (in bases/*.json) remain intact');
  assert.ok(Object.keys(vis.prefabs).length >= 296);
  assert.equal(globalThis.localStorage.getItem(LEGACY_DRAFT_STORAGE_KEY), null);
  assert.equal(globalThis.localStorage.getItem('kings_lands_studio_draft_v3'), null);
  assert.equal(globalThis.localStorage.getItem(LEGACY_STORAGE_KEYS.BUILDING_SKINS), null);
});
