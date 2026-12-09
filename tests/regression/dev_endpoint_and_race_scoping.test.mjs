import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';

if (typeof globalThis.localStorage === 'undefined') {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
    key: (i) => [...store.keys()][i] ?? null,
    get length() { return store.size; }
  };
}
if (typeof globalThis.window === 'undefined') {
  globalThis.window = { addEventListener() {}, removeEventListener() {}, dispatchEvent() {}, localStorage: globalThis.localStorage };
}
if (typeof globalThis.document === 'undefined') {
  const noop = () => {};
  const ctx2d = new Proxy({}, { get: () => noop });
  globalThis.document = { addEventListener: noop, removeEventListener: noop, visibilityState: 'visible', createElement: () => ({ width: 64, height: 64, style: {}, getContext: () => ctx2d }) };
}

import { DATA_DIR, readLayoutFromDisk } from '../../scripts/data/build.mjs';
import { assembleBundle } from '../../src/data/dataLayout.js';
import {
  DATA_ENDPOINT_PATH,
  assertSafeDataRelPath,
  applyDataSectionsToDisk,
  createDataMiddleware,
  kingsLandsDataPlugin
} from '../../scripts/data/viteDataPlugin.mjs';
import { dataRegistry } from '../../src/data/dataRegistry.js';
import { defaultBuildingsData, defaultLinearStructures } from '../../src/data/defaults.js';
import { UnitsBuildingsStateManager } from '../../src/tools/units_buildings/unitsBuildingsStateManager.js';
import { renderUnitsLeftListHtml } from '../../src/tools/units_buildings/unitsTabRenderer.js';
import { renderBuildingsLeftListHtml, renderBuildingRightInspectorHtml } from '../../src/tools/units_buildings/buildingsTabRenderer.js';
import { renderAddonsLeftListHtml, renderAddonsRightInspectorHtml } from '../../src/tools/units_buildings/addonsTabRenderer.js';
import { renderLinearStructuresLeftListHtml, renderLinearStructuresRightInspectorHtml } from '../../src/tools/units_buildings/linearStructuresTabRenderer.js';

function copyDirRecursive(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, ent.name);
    const d = path.join(dest, ent.name);
    if (ent.isDirectory()) copyDirRecursive(s, d);
    else if (ent.isFile()) fs.copyFileSync(s, d);
  }
}

function makeTempDataDir() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kl-data-endpoint-'));
  for (const sub of ['races', 'bases', 'shared']) {
    copyDirRecursive(path.join(DATA_DIR, sub), path.join(tmp, sub));
  }
  const genFile = path.join(DATA_DIR, 'dataFiles.generated.js');
  if (fs.existsSync(genFile)) fs.copyFileSync(genFile, path.join(tmp, 'dataFiles.generated.js'));
  return tmp;
}

async function invokeMiddleware(mw, { method = 'GET', url = DATA_ENDPOINT_PATH, body = null } = {}) {
  const req = new EventEmitter();
  req.method = method;
  req.url = url;
  req.destroy = () => {};

  const headers = {};
  let rawEnd = '';
  const res = {
    statusCode: 200,
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    end(chunk = '') { rawEnd = String(chunk || ''); }
  };

  let nextCalled = false;
  const done = mw(req, res, () => { nextCalled = true; });
  if (body !== null) {
    const payload = typeof body === 'string' ? body : JSON.stringify(body);
    queueMicrotask(() => {
      req.emit('data', Buffer.from(payload, 'utf8'));
      req.emit('end');
    });
  }
  await done;
  return {
    statusCode: res.statusCode,
    headers,
    nextCalled,
    text: rawEnd,
    json: rawEnd ? JSON.parse(rawEnd) : null
  };
}

test('viteDataPlugin: dev-only middleware writes changed files atomically, routes race buildings, and blocks path traversal', async () => {
  const plugin = kingsLandsDataPlugin();
  assert.equal(plugin.apply, 'serve', 'data write plugin must only run in dev serve mode');

  assert.throws(() => assertSafeDataRelPath('../secrets.json', DATA_DIR), /rejected/i);
  assert.throws(() => assertSafeDataRelPath('races/../../etc/passwd.json', DATA_DIR), /rejected/i);
  assert.throws(() => assertSafeDataRelPath('other/file.json', DATA_DIR), /rejected/i);

  const tmpData = makeTempDataDir();
  try {
    const mw = createDataMiddleware({ dataDir: tmpData });

    // Non-matching URL passes through
    const pass = await invokeMiddleware(mw, { method: 'GET', url: '/index.html' });
    assert.equal(pass.nextCalled, true);

    // HEAD & GET advertise writable dev endpoint
    const headRes = await invokeMiddleware(mw, { method: 'HEAD' });
    assert.equal(headRes.statusCode, 200);
    assert.equal(headRes.text, '');

    const getRes = await invokeMiddleware(mw, { method: 'GET' });
    assert.equal(getRes.statusCode, 200);
    assert.equal(getRes.json.writable, true);

    // Path traversal or disallowed section returns 400
    const badPathRes = await invokeMiddleware(mw, {
      method: 'POST',
      body: { path: '../../package.json', sections: {} }
    });
    assert.equal(badPathRes.statusCode, 400);

    const badSecRes = await invokeMiddleware(mw, {
      method: 'POST',
      body: { sections: { bogusSection: {} } }
    });
    assert.equal(badSecRes.statusCode, 400);

    // Snapshot mtime + bytes of unrelated files so we prove ONLY changed files are written
    const gearPath = path.join(tmpData, 'shared', 'gear.json');
    const humanUnitsPath = path.join(tmpData, 'races', 'human', 'units.json');
    const gearStatBefore = fs.statSync(gearPath);
    const humanUnitsStatBefore = fs.statSync(humanUnitsPath);

    // Edit barracks + add an almasir-owned building
    const current = assembleBundle(readLayoutFromDisk(tmpData));
    const editedBuildings = structuredClone(current.buildings);
    editedBuildings.buildings.barracks.maxHp = 2345;
    editedBuildings.buildings.almasir_oasis_camp = {
      id: 'almasir_oasis_camp',
      name: 'Oasis Camp',
      race: 'almasir',
      category: 'military',
      maxHp: 900,
      cost: { food: 0, wood: 100, stone: 50, coins: 0 },
      options: []
    };

    const postRes = await invokeMiddleware(mw, {
      method: 'POST',
      body: { sections: { buildings: editedBuildings } }
    });
    assert.equal(postRes.statusCode, 200);
    assert.equal(postRes.json.ok, true);
    assert.deepEqual(
      postRes.json.written.slice().sort(),
      ['races/almasir.json', 'races/almasir/buildings.json', 'races/human/buildings.json', 'shared/order.json'],
      'writes ONLY the affected human & almasir buildings/manifest/order files'
    );
    assert.equal(fs.statSync(gearPath).mtimeMs, gearStatBefore.mtimeMs, 'untouched shared/gear.json was not rewritten');
    assert.equal(fs.statSync(humanUnitsPath).mtimeMs, humanUnitsStatBefore.mtimeMs, 'untouched races/human/units.json was not rewritten');

    // Verify routing on disk + re-assembled bundle round-trip
    const almasirBldJson = JSON.parse(fs.readFileSync(path.join(tmpData, 'races', 'almasir', 'buildings.json'), 'utf8'));
    const humanBldJson = JSON.parse(fs.readFileSync(path.join(tmpData, 'races', 'human', 'buildings.json'), 'utf8'));
    const sharedBldJson = JSON.parse(fs.readFileSync(path.join(tmpData, 'shared', 'buildings.json'), 'utf8'));
    assert.ok(almasirBldJson.buildings.almasir_oasis_camp, 'almasir building saved into races/almasir/buildings.json');
    assert.equal(sharedBldJson.buildings.almasir_oasis_camp, undefined, 'almasir building not duplicated into shared/buildings.json');
    assert.equal(sharedBldJson.buildings.barracks, undefined, 'human barracks lives in races/human/buildings.json');
    assert.equal(humanBldJson.buildings.barracks.maxHp, 2345);

    const reassembled = assembleBundle(readLayoutFromDisk(tmpData));
    assert.equal(reassembled.buildings.buildings.barracks.maxHp, 2345);
    assert.equal(reassembled.buildings.buildings.almasir_oasis_camp.race, 'almasir');

    // Re-posting identical data performs zero writes
    const noopRes = applyDataSectionsToDisk({ buildings: editedBuildings }, { dataDir: tmpData });
    assert.deepEqual(noopRes.written, []);
    assert.deepEqual(noopRes.deleted, []);
  } finally {
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});

test('partial buildings keep a single definition in buildings.json without duplicated inline defs in linearStructures', () => {
  assert.ok(defaultBuildingsData.buildings.fence_segment?.partialOnly === true);
  assert.ok(defaultBuildingsData.buildings.wall_segment?.partialOnly === true);
  for (const [id, st] of Object.entries(defaultLinearStructures.types || {})) {
    assert.equal(st.buildingDef, undefined, `${id} must not duplicate buildingDef`);
    assert.equal(st.segmentBuildingDef, undefined, `${id} must not duplicate segmentBuildingDef`);
  }
});

test('Units & Buildings Lab Part B: per-race units, buildings, partial buildings, and race-adapted Add-ons', () => {
  globalThis.localStorage.clear();
  dataRegistry.resetToDefaults();
  const sm = new UnitsBuildingsStateManager();
  sm.resetAllToDefaults();

  // Base models & mounts never appear in combat units list for any race
  for (const baseOrMount of ['human_base_1', 'human_base_2', 'katiler_base', 'mirukenkay_base', 'human_horse', 'katiler_wolf']) {
    assert.equal(sm.isCombatUnitEntry(baseOrMount), false, `${baseOrMount} excluded from combat units`);
  }
  assert.equal(sm.isCombatUnitEntry('swordsman'), true);

  const humanUnitsHtml = renderUnitsLeftListHtml(sm, 'swordsman', { raceId: 'human' });
  assert.ok(humanUnitsHtml.includes('data-select-unit="swordsman"'));
  assert.ok(!humanUnitsHtml.includes('data-select-unit="human_base_1"'));
  assert.ok(!humanUnitsHtml.includes('data-select-unit="human_base_2"'));
  assert.ok(!humanUnitsHtml.includes('data-select-unit="human_horse"'));

  // All 20 shipped buildings and 5 partial buildings belong to human, leaving other races empty initially
  const humanBldsStart = renderBuildingsLeftListHtml(sm, 'barracks', { raceId: 'human' });
  assert.ok(humanBldsStart.includes('data-select-building="barracks"'));
  assert.ok(humanBldsStart.includes('>human<'));
  const humanLsStart = renderLinearStructuresLeftListHtml(sm, 'walkable_wall', '', { raceId: 'human' });
  assert.ok(humanLsStart.includes('data-select-linear-structure="walkable_wall"'));
  assert.ok(humanLsStart.includes('>human<'));

  for (const otherRace of ['almasir', 'katiler', 'nefrolai', 'takdik']) {
    const emptyBlds = renderBuildingsLeftListHtml(sm, null, { raceId: otherRace });
    assert.ok(emptyBlds.includes('ub-bld-empty'), `${otherRace} starts with empty buildings list`);
    assert.ok(!emptyBlds.includes('data-select-building="barracks"'), `${otherRace} must not see human barracks`);
    assert.ok(!emptyBlds.includes('data-select-building="citadel"'), `${otherRace} must not see human citadel`);
    const emptyBldInsp = renderBuildingRightInspectorHtml(sm, 'barracks', 1, { raceId: otherRace });
    assert.ok(emptyBldInsp.includes('ub-bld-empty-inspector'), `${otherRace} hides human building inspector`);

    const emptyLs = renderLinearStructuresLeftListHtml(sm, '', '', { raceId: otherRace });
    assert.ok(emptyLs.includes('No partial buildings for this race yet.'), `${otherRace} starts with empty partial buildings`);
    assert.ok(!emptyLs.includes('data-select-linear-structure="walkable_wall"'), `${otherRace} must not see human walkable_wall`);

    const emptyAddons = renderAddonsLeftListHtml(sm, null, { raceId: otherRace });
    assert.ok(emptyAddons.includes('ub-addons-empty'), `${otherRace} starts with empty Add-ons list`);
    assert.ok(!emptyAddons.includes('data-addon-select-building="barracks"'), `${otherRace} Add-ons must not show human barracks`);
    const emptyAddonsInsp = renderAddonsRightInspectorHtml(sm, 'barracks', { raceId: otherRace });
    assert.ok(emptyAddonsInsp.includes('ub-addons-empty-inspector'), `${otherRace} Add-ons hides human inspector`);
  }

  // Base-only race almasir shows clean empty combat unit state and hides duplicate/delete buttons
  const almasirEmptyHtml = renderUnitsLeftListHtml(sm, null, { raceId: 'almasir' });
  assert.ok(almasirEmptyHtml.includes('ub-units-empty'));
  assert.ok(!almasirEmptyHtml.includes('id="ub-btn-dup-unit"'));
  assert.ok(!almasirEmptyHtml.includes('id="ub-btn-delete-unit-left"'));

  // Creating a combat unit under almasir works without missing almasir_worn_* prefabs and isolates to almasir
  const newUnitId = sm.createNewUnit({ name: 'Dune Guard', race: 'almasir' });
  assert.equal(sm.unitStatsData.units[newUnitId].race, 'almasir');
  assert.equal(sm.unitsVisualsData.units[newUnitId].race, 'almasir');

  const almasirPopHtml = renderUnitsLeftListHtml(sm, newUnitId, { raceId: 'almasir' });
  assert.ok(almasirPopHtml.includes(`data-select-unit="${newUnitId}"`));
  const humanAfterHtml = renderUnitsLeftListHtml(sm, 'swordsman', { raceId: 'human' });
  assert.ok(!humanAfterHtml.includes(`data-select-unit="${newUnitId}"`));

  // Creating first building under almasir: isolated from human, Add-ons hides slot/partial links until candidates exist
  const bId1 = sm.createNewBuilding({ name: 'Almasir Bazaar', race: 'almasir' });
  assert.equal(sm.buildingsData.buildings[bId1].race, 'almasir');

  const almasirBlds1 = renderBuildingsLeftListHtml(sm, bId1, { raceId: 'almasir' });
  assert.ok(almasirBlds1.includes(`data-select-building="${bId1}"`));
  assert.ok(!almasirBlds1.includes('data-select-building="barracks"'));

  const humanBldsHtml = renderBuildingsLeftListHtml(sm, 'barracks', { raceId: 'human' });
  assert.ok(!humanBldsHtml.includes(`data-select-building="${bId1}"`));

  const addons1 = renderAddonsRightInspectorHtml(sm, bId1, { raceId: 'almasir' });
  assert.ok(!addons1.includes('value="slots"'), 'Add-ons hides slots option when race has only 1 building');
  assert.ok(!addons1.includes('value="partialSegments"'), 'Add-ons hides partialSegments when race has 0 partial segment types');
  assert.ok(!addons1.includes('value="replaceVariants"'), 'Add-ons hides replaceVariants when race has 0 partial building variants');
  assert.ok(addons1.includes('value="firePoints"'), 'Add-ons keeps building-intrinsic features');

  // Creating a second almasir building + an almasir partial building unlocks Add-ons slots & partial links scoped ONLY to almasir
  const bId2 = sm.createNewBuilding({ name: 'Almasir Tower', race: 'almasir' });
  const lsId1 = sm.createLinearStructureType({ race: 'almasir' });
  assert.equal(sm.linearStructuresData.types[lsId1].race, 'almasir');

  const almasirAddonsList = renderAddonsLeftListHtml(sm, bId1, { raceId: 'almasir' });
  assert.ok(almasirAddonsList.includes(`data-addon-select-building="${bId1}"`));
  assert.ok(almasirAddonsList.includes(`data-addon-select-building="${bId2}"`));
  assert.ok(!almasirAddonsList.includes('data-addon-select-building="barracks"'));

  sm.buildingsData.buildings[bId1].slots = { shape: 'circle', count: 4, radiusMeters: 10, allowed: [{ buildingId: bId2 }] };
  const addons2 = renderAddonsRightInspectorHtml(sm, bId1, {
    raceId: 'almasir',
    enabledFeatures: { partialSegments: true }
  });
  assert.ok(addons2.includes(lsId1) || addons2.includes('New Partial Building'), 'Add-ons offers almasir partial building');
  assert.ok(!addons2.includes('walkable_wall'), 'Add-ons never offers human partial buildings under almasir');
  assert.ok(!addons2.includes('value="watchtower"'), 'Add-ons allowed list never offers human buildings under almasir');

  // Inspectors include Ownership selectors ([data-bld-race-select] & [data-ls-race-select])
  const bldInsp = renderBuildingRightInspectorHtml(sm, bId1, 1, { raceId: 'almasir' });
  assert.ok(bldInsp.includes('data-bld-race-select'));
  const lsInsp = renderLinearStructuresRightInspectorHtml(sm, lsId1, null, { raceId: 'almasir' });
  assert.ok(lsInsp.includes('data-ls-race-select'));

  // Marking a partial building as Shared makes it appear in other races too
  delete sm.linearStructuresData.types[lsId1].race;
  const segId = sm.linearStructuresData.types[lsId1].segmentBuildingId;
  delete sm.buildingsData.buildings[segId].race;
  const katilerLs = renderLinearStructuresLeftListHtml(sm, lsId1, '', { raceId: 'katiler' });
  assert.ok(katilerLs.includes(`data-select-linear-structure="${lsId1}"`));
  assert.ok(katilerLs.includes('Shared'));

  // Clean up memory state
  sm.resetAllToDefaults();
});
