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

import {
  normalizeIdList,
  canBeBaseOf,
  canBuildWithTraits,
  isStructurePiece,
  normalizeSlotDef,
  normalizeSlots,
  resolveSlotPositionFx,
  resolveSlotPositionMeters,
  resolveSlotSkinId,
  validateBuildingSlotsAndPartials
} from '../../src/data/slotRules.js';
import { dataRegistry } from '../../src/data/dataRegistry.js';
import { FX_ONE } from '../../src/core/fx.js';
import { GameState } from '../../src/sim/gameState.js';
import { CommandTypes } from '../../src/core/commandBus.js';
import { BuildingModelFactory } from '../../src/render/buildingModelFactory.js';

const engineConfig = JSON.parse(
  fs.readFileSync(new URL('../../src/data/shared/engineConfig.json', import.meta.url), 'utf8')
);

function resetAll() {
  globalThis.localStorage.clear();
  dataRegistry.resetToDefaults();
}

function getTeamBuildings(gs, team = 1) {
  return Array.from(gs.constructionSystem.buildings.values()).filter((b) => b && !b.isDestroyed && b.team === team);
}

test('slotRules: id lists, base/requirement helpers, structurePiece helper, and slot position math', () => {
  assert.deepEqual(normalizeIdList([' fence ', 'fence', '', 42, 'gate']), ['fence', 'gate']);
  assert.equal(canBeBaseOf({ partialBases: ['fence', 'bridge'] }, ' fence '), true);
  assert.equal(canBeBaseOf({ partialBases: ['fence'] }, 'bridge'), false);
  assert.equal(canBeBaseOf({}, 'fence'), false);
  assert.equal(canBuildWithTraits(['builder'], ['builder']), true);
  assert.equal(canBuildWithTraits(['builder'], ['builder', 'tall_builder']), false);
  assert.equal(canBuildWithTraits([], []), true, 'no requirement = anyone');
  assert.equal(isStructurePiece({ structurePiece: true }), true);
  assert.equal(isStructurePiece({}), false);

  const norm = normalizeSlots([
    { id: 'slots', shape: 'circle', count: 6, radiusMeters: 10.5, allowed: [{ buildingId: 'watchtower', skinId: 'iron_skin' }, { buildingId: 'watchtower' }] },
    { id: 'slots', shape: 'circle', count: 2, radiusMeters: 5, allowed: [{ buildingId: 'house' }] }
  ]);
  assert.equal(norm.length, 1, 'duplicate slot ids are collapsed deterministically');
  assert.equal(norm[0].allowed.length, 1);
  assert.equal(norm[0].allowed[0].skinId, 'iron_skin');
  assert.equal(resolveSlotSkinId({ buildingId: 'watchtower', skinId: 'iron_skin' }), 'iron_skin');
  assert.equal(resolveSlotSkinId({ buildingId: 'watchtower', skinId: 'default' }), 'default');
  assert.equal(resolveSlotSkinId({ buildingId: 'watchtower' }), null);

  const sd = normalizeSlotDef({ id: 'ring', shape: 'circle', count: 4, radiusMeters: 10, allowed: [{ buildingId: 'watchtower' }] });
  const p0 = resolveSlotPositionFx(2000 * FX_ONE, 2000 * FX_ONE, 256, sd, 0);
  const p2 = resolveSlotPositionFx(2000 * FX_ONE, 2000 * FX_ONE, 256, sd, 2);
  assert.equal(p0.xFx, 2010 * FX_ONE);
  assert.equal(p0.zFx, 2000 * FX_ONE);
  assert.equal(p2.xFx, 1990 * FX_ONE);
  assert.equal(p2.zFx, 2000 * FX_ONE);

  const rotated = resolveSlotPositionMeters(100, 100, 512, sd, 0);
  assert.ok(Math.abs(rotated.x - 100) < 0.05 && Math.abs(rotated.z - 110) < 0.05, 'facing rotation rotates slot ring');
});

test('slotRules: validateBuildingSlotsAndPartials rejects invalid configs and warns on duplicate bases', () => {
  const bMap = {
    watchtower: { id: 'watchtower', partialBases: ['fence', 'fence'] },
    citadel: {
      id: 'citadel',
      slots: [
        { id: 'bad_target', shape: 'circle', count: 2, radiusMeters: 8, allowed: [{ buildingId: 'ghost_tower' }] },
        { id: 'bad_target', shape: 'circle', count: 0, radiusMeters: -3, allowed: [] },
        { id: 'bad_skin', shape: 'circle', count: 1, radiusMeters: 6, allowed: [{ buildingId: 'watchtower', skinId: 'missing_skin' }] }
      ]
    }
  };
  const skins = { watchtower: { active: 'default', items: { iron_v1: { label: 'Iron' } } } };
  const issues = validateBuildingSlotsAndPartials(bMap, skins);
  const msgText = issues.map((i) => `${i.level}:${i.message}`).join('\n');
  assert.match(msgText, /warn:Building "watchtower": duplicate partialBases entry "fence"/);
  assert.match(msgText, /error:Building "citadel" slot "bad_target" references unknown building "ghost_tower"/);
  assert.match(msgText, /error:Building "citadel": duplicate slot id "bad_target"/);
  assert.match(msgText, /error:Building "citadel" slot "bad_target": circle count must be an integer >= 1/);
  assert.match(msgText, /error:Building "citadel" slot "bad_target": radiusMeters must be > 0/);
  assert.match(msgText, /error:Building "citadel" slot "bad_target": allowed list must contain at least one building/);
  assert.match(msgText, /error:Building "citadel" slot "bad_skin" references unknown skin "missing_skin" for building "watchtower"/);
});

test('dataRegistry: validates slots/bases/skins on save and persists through snapshot', () => {
  resetAll();
  const skins = dataRegistry.getBuildingSkins();
  skins.watchtower = { active: 'default', items: { obsidian_guard: { label: 'Obsidian', root: { primitives: [] } } } };
  assert.equal(dataRegistry.saveBuildingSkins(skins).ok, true);

  const bad = dataRegistry.getBuildings();
  bad.buildings.house.slots = [
    { id: 's1', shape: 'circle', count: 2, radiusMeters: 8, allowed: [{ buildingId: 'nonexistent' }] }
  ];
  const badRes = dataRegistry.saveBuildings(bad);
  assert.equal(badRes.ok, false, 'invalid slot allowed buildingId must fail validation');

  const badSkin = dataRegistry.getBuildings();
  badSkin.buildings.house.slots = [
    { id: 's1', shape: 'circle', count: 2, radiusMeters: 8, allowed: [{ buildingId: 'watchtower', skinId: 'unknown_skin' }] }
  ];
  assert.equal(dataRegistry.saveBuildings(badSkin).ok, false, 'unknown skinId must fail validation');

  const good = dataRegistry.getBuildings();
  good.buildings.house.buildRequirements = ['builder'];
  good.buildings.house.slots = [
    { id: 'defense', label: 'Defense Ring', shape: 'circle', count: 2, radiusMeters: 9, allowed: [{ buildingId: 'watchtower', skinId: 'obsidian_guard' }] }
  ];
  good.buildings.watchtower.structurePiece = true;
  good.buildings.watchtower.partialBases = ['fence'];
  const goodRes = dataRegistry.saveBuildings(good);
  assert.equal(goodRes.ok, true, `valid save should succeed: ${goodRes.error || ''}`);

  const reloaded = dataRegistry.getBuildings();
  assert.deepEqual(reloaded.buildings.house.buildRequirements, ['builder']);
  assert.equal(reloaded.buildings.house.slots.allowed[0].skinId, 'obsidian_guard');
  assert.equal(reloaded.buildings.watchtower.partialOnly, true);

  const snap = dataRegistry.getSimSnapshot();
  assert.equal(snap.buildings.buildings.house.slots.count, 2);
  assert.equal(snap.buildings.buildings.house.slots.id, undefined, 'legacy array migrated to a single id-less set');
  assert.equal(snap.buildings.buildings.watchtower.partialOnly, true);
  resetAll();
});

test('shipped citadel uses generic bastion circle slots with zero legacy citadel_slot buildings', () => {
  resetAll();
  const defs = dataRegistry.getBuildings().buildings;
  assert.equal(defs.citadel_slot, undefined, 'legacy citadel_slot must be removed');
  assert.ok(defs.citadel.slots && !Array.isArray(defs.citadel.slots), 'single slot set, not an array');
  assert.equal(defs.citadel.slots.id, undefined, 'no slot id in data');
  assert.equal(defs.citadel.slots.shape, 'circle');
  assert.equal(defs.citadel.slots.count, 6);
  assert.equal(defs.citadel.slots.radiusMeters, 10.5);
  const ws = defs.wall_segment.slots;
  assert.equal(ws.shape, 'onSpan');
  assert.equal(ws.allowed.find((a) => a.buildingId === 'wall_gate').occupiesSegments, 2);
  assert.deepEqual(
    defs.citadel.slots.allowed.map((a) => a.buildingId),
    ['watchtower', 'ballista_tower']
  );

  const gs = new GameState({ ...engineConfig, simSnapshot: dataRegistry.getSimSnapshot() });
  const t1 = getTeamBuildings(gs, 1);
  assert.equal(t1.filter((b) => b.type === 'citadel_slot').length, 0);
  const citadel = t1.find((b) => b.type === 'citadel');
  assert.ok(citadel);
  const slots = gs.constructionSystem.getHostSlotsState(citadel.id);
  assert.equal(slots.length, 6);
  assert.ok(slots.every((s) => s.occupantBuildingId === null && s.slotId === 'slots'));
});

test('sim: BUILD_IN_SLOT builds add-on, replaces atomically with NO refund, and frees slot on demolish', () => {
  resetAll();
  const gs = new GameState({ ...engineConfig, simSnapshot: dataRegistry.getSimSnapshot() });
  const citadel = getTeamBuildings(gs, 1).find((b) => b.type === 'citadel');
  assert.ok(citadel);

  const ledger = gs.economySystem.getTeamLedger(1);
  ledger.coins = 5000;
  ledger.wood = 5000;
  ledger.stone = 5000;
  ledger.iron = 5000;

  const towerCost = gs.constructionSystem.buildingDefs.watchtower.cost;
  const ballistaCost = gs.constructionSystem.buildingDefs.ballista_tower.cost;

  // Build watchtower in bastion slot #0 with autoPickWorker
  gs.processCommands([
    {
      type: CommandTypes.BUILD_IN_SLOT,
      payload: {
        team: 1,
        hostBuildingId: citadel.id,
        slotId: 'slots',
        slotIndex: 0,
        buildingType: 'watchtower',
        autoPickWorker: true
      }
    }
  ]);

  const afterFirst = gs.constructionSystem.getSlotOccupantBuilding(citadel.id, 'slots', 0);
  assert.ok(afterFirst, 'watchtower should occupy slot 0');
  assert.equal(afterFirst.type, 'watchtower');
  assert.equal(afterFirst.slotMeta.hostBuildingId, citadel.id);
  assert.equal(afterFirst.slotMeta.slotId, 'slots');
  assert.equal(afterFirst.slotMeta.slotIndex, 0);
  assert.equal(ledger.coins, 5000 - (towerCost.coins || 0));
  assert.equal(ledger.wood, 5000 - (towerCost.wood || 0));
  assert.equal(ledger.stone, 5000 - (towerCost.stone || 0));

  // Verify autoPickWorker assigned a worker company to construct it
  const anyWorkerAssigned = Array.from(gs.companies.values()).some(
    (c) => c.team === 1 && c.unitType === 'worker' && (c.activeBuildTargetId === afterFirst.id || (gs.constructionSystem.workerBuildQueues.get(c.id) || []).includes(afterFirst.id))
  );
  assert.equal(anyWorkerAssigned, true, 'autoPickWorker must assign a worker');

  // Snapshot exposes slotMeta & skinId
  const snap1 = gs.packSnapshot();
  const snapFirst = snap1.buildings.find((b) => b.id === afterFirst.id);
  assert.deepEqual(snapFirst.slotMeta, { hostBuildingId: citadel.id, slotId: 'slots', slotIndex: 0 });

  // Attempt unaffordable replacement -> atomic no-op (old occupant survives intact)
  const savedCoins = ledger.coins;
  ledger.coins = 0;
  gs.processCommands([
    {
      type: CommandTypes.BUILD_IN_SLOT,
      payload: {
        team: 1,
        hostBuildingId: citadel.id,
        slotId: 'slots',
        slotIndex: 0,
        buildingType: 'ballista_tower',
        workerCompanyIds: []
      }
    }
  ]);
  assert.equal(
    gs.constructionSystem.getSlotOccupantBuilding(citadel.id, 'slots', 0)?.id,
    afterFirst.id,
    'unaffordable replacement must be atomic and keep existing occupant'
  );
  assert.equal(afterFirst.isDestroyed, false);

  // Restore coins & perform valid replacement -> old occupant destroyed, ZERO refund
  ledger.coins = savedCoins;
  const beforeReplace = { ...ledger };
  gs.processCommands([
    {
      type: CommandTypes.BUILD_IN_SLOT,
      payload: {
        team: 1,
        hostBuildingId: citadel.id,
        slotId: 'slots',
        slotIndex: 0,
        buildingType: 'ballista_tower',
        autoPickWorker: true
      }
    }
  ]);

  const afterReplace = gs.constructionSystem.getSlotOccupantBuilding(citadel.id, 'slots', 0);
  assert.ok(afterReplace, 'ballista_tower should replace watchtower in slot 0');
  assert.notEqual(afterReplace.id, afterFirst.id);
  assert.equal(afterReplace.type, 'ballista_tower');
  assert.equal(afterFirst.isDestroyed, true);
  assert.equal(gs.constructionSystem.buildings.has(afterFirst.id), false);

  // Verify ZERO refund on replaced building
  assert.equal(ledger.coins, beforeReplace.coins - (ballistaCost.coins || 0));
  assert.equal(ledger.wood, beforeReplace.wood - (ballistaCost.wood || 0));
  assert.equal(ledger.stone, beforeReplace.stone - (ballistaCost.stone || 0));
  assert.equal(ledger.iron, beforeReplace.iron - (ballistaCost.iron || 0));

  // Unmet requirements replacement must also reject atomically without destroying ballista_tower
  assert.ok(gs.constructionSystem.buildingDefs.barracks, 'barracks def must exist');
  gs.constructionSystem.buildingDefs.watchtower.requires = [{ building: 'barracks', level: 3 }];
  gs.processCommands([
    {
      type: CommandTypes.BUILD_IN_SLOT,
      payload: {
        team: 1,
        hostBuildingId: citadel.id,
        slotId: 'slots',
        slotIndex: 0,
        buildingType: 'watchtower',
        workerCompanyIds: []
      }
    }
  ]);
  assert.equal(
    gs.constructionSystem.getSlotOccupantBuilding(citadel.id, 'slots', 0)?.id,
    afterReplace.id,
    'unmet requirements replacement must not destroy existing occupant'
  );
  delete gs.constructionSystem.buildingDefs.watchtower.requires;

  // Demolish occupant -> slot becomes empty and rebuildable
  gs.processCommands([
    { type: CommandTypes.DEMOLISH_BUILDING, payload: { team: 1, buildingId: afterReplace.id } }
  ]);
  assert.equal(gs.constructionSystem.getSlotOccupantBuilding(citadel.id, 'slots', 0), null);
});

test('per-host skin selection: distinct hosts stamp distinct skinId in sim, snapshot, and BuildingModelFactory', () => {
  resetAll();
  const skins = dataRegistry.getBuildingSkins();
  skins.watchtower = {
    active: 'default',
    items: {
      obsidian_tower: { label: 'Obsidian Tower', root: { primitives: [{ shape: 'box', size: [2, 6, 2], pos: [0, 3, 0], color: 0x334155 }] } },
      golden_tower: { label: 'Golden Tower', root: { primitives: [{ shape: 'cylinder', size: [1.5, 6, 1.5], pos: [0, 3, 0], color: 0xfbbf24 }] } }
    }
  };
  assert.equal(dataRegistry.saveBuildingSkins(skins).ok, true);

  const bData = dataRegistry.getBuildings();
  bData.buildings.citadel.slots.allowed = [
    { buildingId: 'watchtower', skinId: 'obsidian_tower' },
    { buildingId: 'ballista_tower' }
  ];
  bData.buildings.house.slots = [
    { id: 'yard_tower', label: 'Yard Tower', shape: 'circle', count: 1, radiusMeters: 7, allowed: [{ buildingId: 'watchtower', skinId: 'golden_tower' }] }
  ];
  assert.equal(dataRegistry.saveBuildings(bData).ok, true);

  const gs = new GameState({ ...engineConfig, simSnapshot: dataRegistry.getSimSnapshot() });
  const ledger = gs.economySystem.getTeamLedger(1);
  ledger.coins = 9000;
  ledger.wood = 9000;
  ledger.stone = 9000;

  const citadel = getTeamBuildings(gs, 1).find((b) => b.type === 'citadel');
  const house = gs.constructionSystem.createBuilding({
    type: 'house',
    team: 1,
    xFx: 1900 * FX_ONE,
    zFx: 1650 * FX_ONE,
    facingDir: 256,
    instantComplete: true,
    gameState: gs
  });

  gs.processCommands([
    {
      type: CommandTypes.BUILD_IN_SLOT,
      payload: { team: 1, hostBuildingId: citadel.id, slotId: 'slots', slotIndex: 1, buildingType: 'watchtower', workerCompanyIds: [] }
    },
    {
      type: CommandTypes.BUILD_IN_SLOT,
      payload: { team: 1, hostBuildingId: house.id, slotId: 'slots', slotIndex: 0, buildingType: 'watchtower', workerCompanyIds: [] }
    }
  ]);

  const onCitadel = gs.constructionSystem.getSlotOccupantBuilding(citadel.id, 'slots', 1);
  const onHouse = gs.constructionSystem.getSlotOccupantBuilding(house.id, 'slots', 0);
  assert.equal(onCitadel.skinId, 'obsidian_tower');
  assert.equal(onHouse.skinId, 'golden_tower');

  const snap = gs.packSnapshot();
  assert.equal(snap.buildings.find((b) => b.id === onCitadel.id)?.skinId, 'obsidian_tower');
  assert.equal(snap.buildings.find((b) => b.id === onHouse.id)?.skinId, 'golden_tower');

  const factory = new BuildingModelFactory();
  const actorA = factory.createBuildingActor(snap.buildings.find((b) => b.id === onCitadel.id), { skinId: onCitadel.skinId });
  const actorB = factory.createBuildingActor(snap.buildings.find((b) => b.id === onHouse.id), { skinId: onHouse.skinId });
  assert.equal(actorA.skinId, 'obsidian_tower');
  assert.equal(actorB.skinId, 'golden_tower');
  assert.notEqual(actorA.bodyGroup, actorB.bodyGroup);

  resetAll();
});

test('sim determinism and save/load round trip preserve slot occupants, skinId, and post-load replacement', () => {
  resetAll();
  const skins = dataRegistry.getBuildingSkins();
  skins.watchtower = {
    active: 'default',
    items: { royal_watch: { label: 'Royal Watch', root: { primitives: [] } } }
  };
  assert.equal(dataRegistry.saveBuildingSkins(skins).ok, true);

  const bData = dataRegistry.getBuildings();
  bData.buildings.citadel.slots.allowed = [
    { buildingId: 'watchtower', skinId: 'royal_watch' },
    { buildingId: 'ballista_tower' }
  ];
  assert.equal(dataRegistry.saveBuildings(bData).ok, true);

  const snapCfg = dataRegistry.getSimSnapshot();

  const runSequence = () => {
    const gs = new GameState({ ...engineConfig, simSnapshot: snapCfg });
    const ledger = gs.economySystem.getTeamLedger(1);
    ledger.coins = 4000;
    ledger.wood = 4000;
    ledger.stone = 4000;
    const citadel = getTeamBuildings(gs, 1).find((b) => b.type === 'citadel');
    gs.stepTick([
      {
        type: CommandTypes.BUILD_IN_SLOT,
        payload: { team: 1, hostBuildingId: citadel.id, slotId: 'slots', slotIndex: 2, buildingType: 'watchtower', autoPickWorker: true }
      }
    ]);
    for (let t = 0; t < 20; t++) gs.stepTick([]);
    return { gs, hash: gs.computeStateHash() | 0, snap: gs.packSnapshot() };
  };

  const runA = runSequence();
  const runB = runSequence();
  assert.equal(runA.hash, runB.hash, 'identical slot actions must stay deterministic');

  // Save/load round trip
  const saveJson = JSON.parse(JSON.stringify(runA.gs.exportSaveState()));
  const restored = new GameState({ ...engineConfig, simSnapshot: snapCfg });
  restored.importSaveState(saveJson);
  assert.equal(restored.computeStateHash() | 0, runA.hash, 'imported save state hash must match');

  const citadelRestored = getTeamBuildings(restored, 1).find((b) => b.type === 'citadel');
  const occRestored = restored.constructionSystem.getSlotOccupantBuilding(citadelRestored.id, 'slots', 2);
  assert.ok(occRestored);
  assert.equal(occRestored.skinId, 'royal_watch');
  assert.deepEqual(occRestored.slotMeta, { hostBuildingId: citadelRestored.id, slotId: 'slots', slotIndex: 2 });

  // Post-load slot replacement works cleanly without refund
  restored.processCommands([
    {
      type: CommandTypes.BUILD_IN_SLOT,
      payload: { team: 1, hostBuildingId: citadelRestored.id, slotId: 'slots', slotIndex: 2, buildingType: 'ballista_tower', autoPickWorker: true }
    }
  ]);
  const replaced = restored.constructionSystem.getSlotOccupantBuilding(citadelRestored.id, 'slots', 2);
  assert.equal(replaced.type, 'ballista_tower');
  assert.equal(occRestored.isDestroyed, true);

  resetAll();
});

test('slot add-ons build themselves with no workers (workers only speed them up)', () => {
  resetAll();
  const gs = new GameState({ ...engineConfig, simSnapshot: dataRegistry.getSimSnapshot() });
  const citadel = getTeamBuildings(gs, 1).find((b) => b.type === 'citadel');
  const ledger = gs.economySystem.getTeamLedger(1);
  Object.assign(ledger, { coins: 9000, wood: 9000, stone: 9000, iron: 9000 });
  // The AI-free, worker-free order: no workerCompanyIds and no autoPickWorker.
  gs.processCommands([
    { type: CommandTypes.BUILD_IN_SLOT, payload: { team: 1, hostBuildingId: citadel.id, slotId: 'slots', slotIndex: 3, buildingType: 'watchtower', workerCompanyIds: [] } }
  ]);
  const occ = gs.constructionSystem.getSlotOccupantBuilding(citadel.id, 'slots', 3);
  assert.ok(occ, 'add-on placed without any worker');
  assert.equal(occ.isCompleted, false);
  const need = Math.ceil(occ.totalWorkPermille / 250) + 5;
  for (let i = 0; i < need && !occ.isCompleted; i++) gs.stepTick([]);
  assert.equal(occ.isCompleted, true, 'finished by itself');
});

test('imported floor skin (slotpad:<host>) replaces the pad disc; built-in ids keep it', async () => {
  const { SceneManager } = await import('../../src/render/sceneManager.js');
  const skin = { id: 'lava', fitRadius: 5, mesh: { vertices: [[0, 0, 0], [1, 0, 0], [0, 0, 1]], faces: [[0, 1, 2]], colors: [[255, 0, 0], [0, 255, 0], [0, 0, 255]] } };
  const calls = [];
  const ctx = { buildingModelFactory: { _skinGeometry: (key, sk) => { calls.push([key, sk.id]); return { geo: key }; } } };
  const base = { visible: true };
  const entry = { group: { add() {} }, base, skinMesh: null };
  SceneManager.prototype._applySlotPadSkinMesh.call(ctx, entry, skin, 'slotpad:citadel');
  assert.equal(base.visible, false, 'built-in disc hidden');
  assert.equal(entry.skinMesh.visible, true);
  assert.deepEqual(calls, [['slotpad:citadel', 'lava']]);
  assert.ok(Math.abs(entry.skinMesh.scale.x - 2.6 / 5) < 1e-9, 'scaled so the skin radius matches the pad');
  SceneManager.prototype._applySlotPadSkinMesh.call(ctx, entry, null, 'slotpad:citadel');
  assert.equal(base.visible, true);
  assert.equal(entry.skinMesh.visible, false);
});

test('built-in floor skins are defined once and cover the renderer defaults', async () => {
  const { BUILTIN_SLOT_PAD_SKINS, getBuiltinSlotPadSkin, slotPadSkinKey } = await import('../../src/data/slotRules.js');
  assert.deepEqual(BUILTIN_SLOT_PAD_SKINS.map((k) => k.id), ['default', 'stone_pad', 'wood_platform', 'marble_pad', 'gold_trim']);
  assert.equal(getBuiltinSlotPadSkin('marble_pad').rim, 0x38bdf8);
  assert.equal(getBuiltinSlotPadSkin('lava'), null);
  assert.equal(slotPadSkinKey('citadel'), 'slotpad:citadel');
});
