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
  validateLinearStructures,
  computeStretchSpanLayoutFx,
  computeSingleStretchLayoutFx,
  findBuildingUsages
} from '../../src/data/linearStructureRules.js';
import { dataRegistry } from '../../src/data/dataRegistry.js';
import { FX_ONE } from '../../src/core/fx.js';
import { GameState } from '../../src/sim/gameState.js';
import { CommandTypes } from '../../src/core/commandBus.js';
import { NavTileType } from '../../src/sim/nav/grid.js';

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

function fillTeamResources(gs, team = 1, amount = 20000) {
  const ledger = gs.economySystem.getTeamLedger(team);
  ledger.coins = amount;
  ledger.wood = amount;
  ledger.stone = amount;
  ledger.iron = amount;
  return ledger;
}

test('linearStructureRules & dataRegistry: validation, warnings, circular refs, delete protection, and hpScope shared schema', () => {
  resetAll();
  const bMap = dataRegistry.getBuildings().buildings;

  const issues = validateLinearStructures(
    {
      version: 1,
      types: {
        bad_struct: {
          id: 'bad_struct',
          mode: 'stretch',
          segmentBuildingId: 'ghost_segment',
          segmentLength: 0,
          hpScope: 'bogus_scope',
          collapseWhen: 'sometimes',
          anchors: {
            maxSpan: -5
          },
          parentId: 'bad_struct',
          walkable: { layer: 'wallTop', overridesBlockers: [], freeEntryAtEnds: false }
        }
      }
    },
    bMap
  );
  const text = issues.map((i) => `${i.level}:${i.message}`).join('\n');
  assert.match(text, /error:.*unknown segmentBuildingId "ghost_segment"/);
  assert.match(text, /error:.*segmentLength must be > 0/);
  assert.match(text, /error:.*hpScope "bogus_scope" must be perSegment or shared/);
  assert.match(text, /error:.*collapseWhen "sometimes"/);
  assert.match(text, /error:.*anchors\.maxSpan must be > 0/);
  assert.match(text, /error:.*circular self-reference/);
  assert.match(text, /warn:.*no building declares itself a base for it/);
  assert.match(text, /warn:.*walkable top, but no base building has accessPoints/);

  // Circular slot conversion reference detection
  const cyclicBuildings = {
    a: { id: 'a', slots: [{ id: 's1', shape: 'onSpan', allowed: [{ buildingId: 'b' }] }] },
    b: { id: 'b', slots: [{ id: 's2', shape: 'onSpan', allowed: [{ buildingId: 'a' }] }] }
  };
  const cycIssues = validateLinearStructures({ version: 1, types: {} }, cyclicBuildings);
  assert.ok(cycIssues.some((i) => i.level === 'error' && /Circular slot replacement reference/i.test(i.message)));

  // A partial building nobody can be a base for only warns (save succeeds), while an error fails the save
  const lsWarn = dataRegistry.getLinearStructures();
  lsWarn.types.orphan_fence = JSON.parse(JSON.stringify(lsWarn.types.fence));
  lsWarn.types.orphan_fence.id = 'orphan_fence';
  const warnSave = dataRegistry.saveLinearStructures(lsWarn);
  assert.equal(warnSave.ok, true);
  const report = dataRegistry.getLastValidationReport();
  assert.ok(report?.issues?.some((w) => w.level === 'warn' && w.message.includes('orphan_fence')));

  resetAll();
  const lsBad = dataRegistry.getLinearStructures();
  lsBad.types.fence.anchors.maxSpan = 0;
  assert.equal(dataRegistry.saveLinearStructures(lsBad).ok, false);

  // Building delete protection blocks deleting pieces used by linear structures
  const delPiece = dataRegistry.deleteBuilding('fence_segment');
  assert.equal(delPiece.ok, false);
  assert.match(delPiece.error, /referenced by/i);
  assert.ok(findBuildingUsages('fence_segment', bMap, dataRegistry.getLinearStructures()).length >= 1);

  // hpScope: 'shared' validates cleanly & survives simSnapshot
  resetAll();
  const lsShared = dataRegistry.getLinearStructures();
  lsShared.types.fence.hpScope = 'shared';
  assert.equal(dataRegistry.saveLinearStructures(lsShared).ok, true);
  assert.equal(dataRegistry.getSimSnapshot().linearStructures.types.fence.hpScope, 'shared');
  resetAll();
});

test('stretch anchor rules, auto-anchors every maxSpan, and starting wall from citadel ring watchtower or existing wall', () => {
  resetAll();
  const snapCfg = dataRegistry.getSimSnapshot();
  const gs = new GameState({ ...engineConfig, simSnapshot: snapCfg });
  const ledger = fillTeamResources(gs, 1, 50000);

  const citadel = getTeamBuildings(gs, 1).find((b) => b.type === 'citadel');
  assert.ok(citadel);

  // Cannot start a fence on bare ground or on a building that is not a base for it (house)
  const house = gs.constructionSystem.createBuilding({
    type: 'house',
    team: 1,
    xFx: 1940 * FX_ONE,
    zFx: 1750 * FX_ONE,
    instantComplete: true,
    gameState: gs
  });
  assert.ok(house);

  const badGround = gs.constructionSystem.validateLinearStructurePlacement({
    typeId: 'fence',
    team: 1,
    startXFx: 1920 * FX_ONE,
    startZFx: 1800 * FX_ONE,
    endXFx: 1960 * FX_ONE,
    endZFx: 1800 * FX_ONE
  });
  assert.equal(badGround.valid, false);
  assert.match(badGround.reason, /start from a building that can be its base/i);

  const badHouse = gs.constructionSystem.validateLinearStructurePlacement({
    typeId: 'fence',
    team: 1,
    startXFx: house.xFx,
    startZFx: house.zFx,
    endXFx: 1980 * FX_ONE,
    endZFx: 1750 * FX_ONE,
    startAnchorBuildingId: house.id
  });
  assert.equal(badHouse.valid, false);
  assert.match(badHouse.reason, /cannot be a base for/i);

  // Place a guard_tower anchor and drag a 50m fence -> auto mid-anchors every 20m (`maxSpan: 20`)
  const towerStart = gs.constructionSystem.createBuilding({
    type: 'guard_tower',
    team: 1,
    xFx: 1950 * FX_ONE,
    zFx: 1850 * FX_ONE,
    instantComplete: true,
    gameState: gs
  });
  assert.ok(towerStart);

  const layoutCheck = computeStretchSpanLayoutFx({
    startXFx: towerStart.xFx,
    startZFx: towerStart.zFx,
    endXFx: (1950 + 50) * FX_ONE,
    endZFx: 1850 * FX_ONE,
    structDef: snapCfg.linearStructures.types.fence,
    buildingsMap: gs.constructionSystem.buildingDefs,
    placeStartAnchor: false,
    placeEndAnchor: true
  });
  const midAnchorsLayout = layoutCheck.slots.filter((s) => s.isAnchor && s.anchorRole === 'mid');
  assert.equal(midAnchorsLayout.length, 2, '50m drag with maxSpan 20m must auto-place mid anchors at 20m and 40m');
  assert.equal(midAnchorsLayout[0].xFx, (1950 + 20) * FX_ONE);
  assert.equal(midAnchorsLayout[1].xFx, (1950 + 40) * FX_ONE);

  const coinsBefore = ledger.coins;
  gs.processCommands([
    {
      type: CommandTypes.PLACE_LINEAR_STRUCTURE,
      payload: {
        team: 1,
        typeId: 'fence',
        startXFx: towerStart.xFx,
        startZFx: towerStart.zFx,
        endXFx: (1950 + 50) * FX_ONE,
        endZFx: 1850 * FX_ONE,
        startAnchorBuildingId: towerStart.id,
        autoPickWorker: true
      }
    }
  ]);
  assert.equal(gs.constructionSystem.linearSpans.size, 1);
  const fenceSpan = Array.from(gs.constructionSystem.linearSpans.values())[0];
  assert.equal(fenceSpan.typeId, 'fence');
  assert.ok(ledger.coins < coinsBefore, 'placing span must deduct piece costs');

  const spanGuardTowers = fenceSpan.slots.filter((s) => s.isAnchor && !s.useExistingAnchor);
  assert.equal(spanGuardTowers.length, 3, '2 auto mid guard_towers + 1 end guard_tower');
  assert.ok(spanGuardTowers.every((s) => s.buildingId === 'guard_tower'));

  // Worker queue contains placed pieces
  const queuedIds = new Set();
  for (const q of gs.constructionSystem.workerBuildQueues.values()) {
    for (const bid of q) queuedIds.add(bid);
  }
  const newPieceSlots = fenceSpan.slots.filter((s) => !s.useExistingAnchor);
  assert.ok(newPieceSlots.some((s) => queuedIds.has(s.entityBuildingId)));

  // Walkable wall starting from a home-base bastion watchtower (`wall_anchor` tag) AND extending from a wall_segment
  const bastionWatchtower = gs.constructionSystem.buildInSlot({
    team: 1,
    hostBuildingId: citadel.id,
    slotId: 'slots',
    slotIndex: 0,
    buildingType: 'watchtower',
    instantComplete: true,
    gameState: gs
  });
  assert.ok(bastionWatchtower, 'watchtower built in citadel bastion slot');

  const wallRes = gs.constructionSystem.placeLinearStructure({
    team: 1,
    typeId: 'walkable_wall',
    startXFx: bastionWatchtower.xFx,
    startZFx: bastionWatchtower.zFx,
    endXFx: bastionWatchtower.xFx + 35 * FX_ONE,
    endZFx: bastionWatchtower.zFx,
    startAnchorBuildingId: bastionWatchtower.id,
    instantComplete: true,
    gameState: gs
  });
  assert.equal(wallRes.ok, true, `walkable_wall should start from citadel watchtower: ${wallRes.reason || ''}`);
  const firstWallSeg = wallRes.createdBuildings.find((b) => b.type === 'wall_segment');
  assert.ok(firstWallSeg);

  // Branch another wall directly off an existing completed wall_segment (`wall_anchor` tag)
  const branchRes = gs.constructionSystem.placeLinearStructure({
    team: 1,
    typeId: 'walkable_wall',
    startXFx: firstWallSeg.xFx,
    startZFx: firstWallSeg.zFx,
    endXFx: firstWallSeg.xFx,
    endZFx: firstWallSeg.zFx - 22 * FX_ONE,
    startAnchorBuildingId: firstWallSeg.id,
    instantComplete: true,
    gameState: gs
  });
  assert.equal(branchRes.ok, true, `walkable_wall must allow starting from existing wall_segment: ${branchRes.reason || ''}`);
});

test('onSpan slot conversions (tower & 2-seg gate atomically, NO refund), partial destruction, and REBUILD_SPAN_GAP', () => {
  resetAll();
  const gs = new GameState({ ...engineConfig, simSnapshot: dataRegistry.getSimSnapshot() });
  const ledger = fillTeamResources(gs, 1, 50000);

  const startTower = gs.constructionSystem.createBuilding({
    type: 'wall_tower',
    team: 1,
    xFx: 1850 * FX_ONE,
    zFx: 1880 * FX_ONE,
    instantComplete: true,
    gameState: gs
  });
  const wallRes = gs.constructionSystem.placeLinearStructure({
    team: 1,
    typeId: 'walkable_wall',
    startXFx: startTower.xFx,
    startZFx: startTower.zFx,
    endXFx: startTower.xFx + 30 * FX_ONE,
    endZFx: startTower.zFx,
    startAnchorBuildingId: startTower.id,
    instantComplete: true,
    gameState: gs
  });
  assert.equal(wallRes.ok, true);
  const span = wallRes.span;
  const segSlots = span.slots.filter((s) => !s.isAnchor);
  assert.ok(segSlots.length >= 3, `expected >= 3 wall segments in 30m span, got ${segSlots.length}`);

  // 1. Atomic check: fail conversion when unaffordable -> NO segment destroyed
  const savedCoins = ledger.coins;
  ledger.coins = 0;
  const seg0Id = segSlots[0].entityBuildingId;
  gs.processCommands([
    {
      type: CommandTypes.BUILD_IN_SLOT,
      payload: {
        team: 1,
        hostBuildingId: seg0Id,
        slotId: 'slots',
        slotIndex: 0,
        buildingType: 'guard_tower',
        workerCompanyIds: []
      }
    }
  ]);
  assert.equal(gs.constructionSystem.buildings.get(seg0Id)?.isDestroyed, false, 'failed unaffordable conversion must keep segment intact');

  // 2. Single-segment conversion -> guard_tower, ZERO refund
  ledger.coins = savedCoins;
  const guardCost = gs.constructionSystem.buildingDefs.guard_tower.cost;
  const beforeTower = { ...ledger };
  gs.processCommands([
    {
      type: CommandTypes.BUILD_IN_SLOT,
      payload: {
        team: 1,
        hostBuildingId: seg0Id,
        slotId: 'slots',
        slotIndex: 0,
        buildingType: 'guard_tower',
        autoPickWorker: true
      }
    }
  ]);
  const builtTower = gs.constructionSystem.buildings.get(span.slots.find((s) => s.index === segSlots[0].index)?.entityBuildingId);
  assert.ok(builtTower);
  assert.equal(builtTower.type, 'guard_tower');
  assert.equal(gs.constructionSystem.buildings.has(seg0Id), false, 'old wall_segment removed on replacement');
  assert.equal(ledger.coins, beforeTower.coins - (guardCost.coins || 0), 'zero refund from replaced wall_segment');
  assert.equal(ledger.stone, beforeTower.stone - (guardCost.stone || 0), 'zero stone refund');

  // 3. Multi-segment (2 contiguous segments) atomic replacement -> wall_gate
  // Find two remaining contiguous completed wall_segment slots
  const liveSegs = span.slots.filter((s) => !s.isAnchor && s.buildingId === 'wall_segment' && s.entityBuildingId);
  assert.ok(liveSegs.length >= 2, 'need at least 2 contiguous segments for wall_gate test');
  const firstGateTarget = liveSegs[0].entityBuildingId;
  const secondGateTarget = liveSegs[1].entityBuildingId;

  const gateCost = gs.constructionSystem.buildingDefs.wall_gate.cost;
  const beforeGate = { ...ledger };
  gs.processCommands([
    {
      type: CommandTypes.BUILD_IN_SLOT,
      payload: {
        team: 1,
        hostBuildingId: firstGateTarget,
        slotId: 'slots_x2',
        slotIndex: 0,
        buildingType: 'wall_gate',
        autoPickWorker: true
      }
    }
  ]);
  const builtGate = gs.constructionSystem.buildings.get(span.slots.find((s) => s.index === liveSegs[0].index)?.entityBuildingId);
  assert.ok(builtGate, 'wall_gate should replace 2 contiguous wall segments');
  assert.equal(builtGate.type, 'wall_gate');
  assert.equal(builtGate.passable, true);
  assert.ok(builtGate.stretchLengthMeters >= 8, `2-segment gate must span ~10m (got ${builtGate.stretchLengthMeters})`);
  assert.equal(gs.constructionSystem.buildings.has(firstGateTarget), false);
  assert.equal(gs.constructionSystem.buildings.has(secondGateTarget), false);
  assert.equal(ledger.coins, beforeGate.coins - (gateCost.coins || 0), 'zero coins refund on multi-segment replacement');
  assert.equal(ledger.stone, beforeGate.stone - (gateCost.stone || 0), 'zero stone refund on multi-segment replacement');

  // 4. Destroy wall_gate -> creates missing gap slots back to base `wall_segment`
  gs.constructionSystem.handleBuildingDestroyedInCombat(builtGate, gs);
  const missing = gs.constructionSystem.getSpanMissingSlots(span.id);
  assert.equal(missing.length, 2, 'destroying a 2-segment gate frees 2 rebuildable wall_segment gaps');
  assert.ok(missing.every((m) => m.buildingId === 'wall_segment'));

  // 5. Rebuild one gap via REBUILD_SPAN_GAP command
  const beforeRebuildCoins = ledger.coins;
  gs.processCommands([
    {
      type: CommandTypes.REBUILD_SPAN_GAP,
      payload: {
        team: 1,
        spanId: span.id,
        slotIndex: missing[0].slotIndex,
        autoPickWorker: true
      }
    }
  ]);
  const rebuiltSlot = span.slots.find((s) => s.index === missing[0].slotIndex);
  assert.ok(rebuiltSlot.entityBuildingId, 'gap slot receives new rebuilt wall_segment');
  assert.equal(gs.constructionSystem.buildings.get(rebuiltSlot.entityBuildingId)?.type, 'wall_segment');
  assert.ok(ledger.coins < beforeRebuildCoins, 'rebuilding gap charges piece cost');
  assert.equal(gs.constructionSystem.getSpanMissingSlots(span.id).length, 1);
});

test('single mode with stretchToFit clamping (stone_bridge over water, clamped to maxLength: 56)', () => {
  resetAll();
  const snapCfg = dataRegistry.getSimSnapshot();
  const gs = new GameState({ ...engineConfig, simSnapshot: snapCfg });
  fillTeamResources(gs, 1, 50000);

  // Carve a water channel at x in [1900..1970], z around 1820 so bridge_segment crosses water
  const riverZ = 1820;
  for (let wx = 1900; wx <= 1980; wx += 4) {
    for (let wz = riverZ - 12; wz <= riverZ + 12; wz += 4) {
      const tx = gs.navGrid.worldFxToTileX(wx * FX_ONE);
      const tz = gs.navGrid.worldFxToTileZ(wz * FX_ONE);
      gs.navGrid.setTileType(tx, tz, NavTileType.BLOCKED);
    }
  }
  gs.navGrid.snapshotBaseTiles?.();

  // Pure clamp check
  const single80 = computeSingleStretchLayoutFx({
    startXFx: 1900 * FX_ONE,
    startZFx: 1820 * FX_ONE,
    endXFx: 1980 * FX_ONE,
    endZFx: 1820 * FX_ONE,
    structDef: snapCfg.linearStructures.types.stone_bridge
  });
  assert.equal(single80.clamped, true);
  assert.equal(single80.stretchLengthMeters, 56);

  // Place two bridge_pillar anchors on shores (36m apart -> un-clamped)
  const westPillar = gs.constructionSystem.createBuilding({
    type: 'bridge_pillar',
    team: 1,
    xFx: 1890 * FX_ONE,
    zFx: 1820 * FX_ONE,
    instantComplete: true,
    gameState: gs
  });
  const eastPillar = gs.constructionSystem.createBuilding({
    type: 'bridge_pillar',
    team: 1,
    xFx: 1926 * FX_ONE,
    zFx: 1820 * FX_ONE,
    instantComplete: true,
    gameState: gs
  });
  assert.ok(westPillar && eastPillar);

  const bridgeRes = gs.constructionSystem.placeLinearStructure({
    team: 1,
    typeId: 'stone_bridge',
    startXFx: westPillar.xFx,
    startZFx: westPillar.zFx,
    endXFx: eastPillar.xFx,
    endZFx: eastPillar.zFx,
    startAnchorBuildingId: westPillar.id,
    endAnchorBuildingId: eastPillar.id,
    instantComplete: true,
    gameState: gs
  });
  assert.equal(bridgeRes.ok, true, `stone_bridge must span blocked water between pillars: ${bridgeRes.reason || ''}`);
  const deck = bridgeRes.createdBuildings.find((b) => b.type === 'bridge_segment');
  assert.ok(deck);
  assert.equal(deck.stretchLengthMeters, 36);
  assert.equal(deck.walkableDeck, true);
});

test('linear structures: snapshot determinism and save/load round trip preserve linearSpans and hpScope', () => {
  resetAll();
  const ls = dataRegistry.getLinearStructures();
  ls.types.fence.hpScope = 'shared';
  assert.equal(dataRegistry.saveLinearStructures(ls).ok, true);
  const snapCfg = dataRegistry.getSimSnapshot();

  const runSim = () => {
    const gs = new GameState({ ...engineConfig, simSnapshot: snapCfg });
    fillTeamResources(gs, 1, 30000);
    const gt = gs.constructionSystem.createBuilding({
      type: 'guard_tower',
      team: 1,
      xFx: 1880 * FX_ONE,
      zFx: 1790 * FX_ONE,
      instantComplete: true,
      gameState: gs
    });
    gs.stepTick([
      {
        type: CommandTypes.PLACE_LINEAR_STRUCTURE,
        payload: {
          team: 1,
          typeId: 'fence',
          startXFx: gt.xFx,
          startZFx: gt.zFx,
          endXFx: gt.xFx + 40 * FX_ONE,
          endZFx: gt.zFx,
          startAnchorBuildingId: gt.id,
          autoPickWorker: true
        }
      }
    ]);
    for (let t = 0; t < 25; t++) gs.stepTick([]);
    return { gs, hash: gs.computeStateHash() | 0, snap: gs.packSnapshot() };
  };

  const r1 = runSim();
  const r2 = runSim();
  assert.equal(r1.hash, r2.hash, 'identical linear structure runs must produce identical state hashes');
  assert.equal(r1.snap.economy.linearSpans.length, 1);
  assert.equal(r1.snap.economy.linearSpans[0].hpScope, 'shared');
  assert.equal(r1.snap.economy.linearSpans[0].typeId, 'fence');

  // Save/load round trip
  const saveJson = JSON.parse(JSON.stringify(r1.gs.exportSaveState()));
  const restored = new GameState({ ...engineConfig, simSnapshot: snapCfg });
  restored.importSaveState(saveJson);
  assert.equal(restored.computeStateHash() | 0, r1.hash, 'restored save state hash must match');
  assert.equal(restored.constructionSystem.linearSpans.size, 1);
  const restoredSpan = Array.from(restored.constructionSystem.linearSpans.values())[0];
  assert.equal(restoredSpan.hpScope, 'shared');
  assert.equal(restoredSpan.slots.length, r1.snap.economy.linearSpans[0].slots.length);

  resetAll();
});

test('Task 3 corners & tower junctions: first and last segments extend to anchor centers cleanly and walk across 90-deg corner', () => {
  resetAll();
  const snapCfg = dataRegistry.getSimSnapshot();
  const gs = new GameState({ ...engineConfig, simSnapshot: snapCfg });
  fillTeamResources(gs, 1, 50000);

  const stairs = gs.constructionSystem.createBuilding({
    type: 'stairs_tower',
    team: 1,
    xFx: 1920 * FX_ONE,
    zFx: 1860 * FX_ONE,
    facingDir: 256,
    instantComplete: true,
    gameState: gs
  });
  const cornerTower = gs.constructionSystem.createBuilding({
    type: 'wall_tower',
    team: 1,
    xFx: 1945 * FX_ONE,
    zFx: 1860 * FX_ONE,
    instantComplete: true,
    gameState: gs
  });
  const eastEndTower = gs.constructionSystem.createBuilding({
    type: 'wall_tower',
    team: 1,
    xFx: 1945 * FX_ONE,
    zFx: 1880 * FX_ONE,
    instantComplete: true,
    gameState: gs
  });
  assert.ok(stairs && cornerTower && eastEndTower);

  // Leg 1: East along X (25m between stairs and cornerTower)
  const leg1 = gs.constructionSystem.placeLinearStructure({
    team: 1,
    typeId: 'walkable_wall',
    startXFx: stairs.xFx,
    startZFx: stairs.zFx,
    endXFx: cornerTower.xFx,
    endZFx: cornerTower.zFx,
    startAnchorBuildingId: stairs.id,
    endAnchorBuildingId: cornerTower.id,
    instantComplete: true,
    gameState: gs
  });
  assert.equal(leg1.ok, true, `leg1 failed: ${leg1.reason}`);

  // Verify first & last segment of leg1 actually reach anchor centers (zero gap)
  const leg1Segs = leg1.span.slots
    .filter((s) => !s.isAnchor)
    .map((s) => gs.constructionSystem.buildings.get(s.entityBuildingId))
    .filter(Boolean);
  assert.ok(leg1Segs.length >= 2);
  const firstSeg = leg1Segs[0];
  const lastSeg = leg1Segs[leg1Segs.length - 1];
  const firstNearEdgeX = (firstSeg.xFx / FX_ONE) - (firstSeg.stretchLengthMeters || 5) * 0.5;
  const lastFarEdgeX = (lastSeg.xFx / FX_ONE) + (lastSeg.stretchLengthMeters || 5) * 0.5;
  assert.ok(Math.abs(firstNearEdgeX - 1920) < 0.25, `first seg should reach start anchor center (got ${firstNearEdgeX})`);
  assert.ok(Math.abs(lastFarEdgeX - 1945) < 0.25, `last seg should reach end anchor center (got ${lastFarEdgeX})`);

  // Leg 2: 90-degree turn South along Z from cornerTower -> eastEndTower
  const leg2 = gs.constructionSystem.placeLinearStructure({
    team: 1,
    typeId: 'walkable_wall',
    startXFx: cornerTower.xFx,
    startZFx: cornerTower.zFx,
    endXFx: eastEndTower.xFx,
    endZFx: eastEndTower.zFx,
    startAnchorBuildingId: cornerTower.id,
    endAnchorBuildingId: eastEndTower.id,
    instantComplete: true,
    gameState: gs
  });
  assert.equal(leg2.ok, true, `leg2 corner failed: ${leg2.reason}`);

  const leg2Segs = leg2.span.slots
    .filter((s) => !s.isAnchor)
    .map((s) => gs.constructionSystem.buildings.get(s.entityBuildingId))
    .filter(Boolean);
  const leg2FirstNearEdgeZ = (leg2Segs[0].zFx / FX_ONE) - (leg2Segs[0].stretchLengthMeters || 5) * 0.5;
  assert.ok(Math.abs(leg2FirstNearEdgeZ - 1860) < 0.25, `corner leg2 first seg should reach corner anchor center (got ${leg2FirstNearEdgeZ})`);

  // Units plan a valid route up stairs, around 90-deg corner, onto leg2
  gs.structureNavGraph.ensureUpToDate(gs.constructionSystem);
  const cornerGoalSeg = leg2Segs[leg2Segs.length - 1];
  const route = gs.structureNavGraph.planLayerRoute({
    startXFx: 1914 * FX_ONE,
    startZFx: 1860 * FX_ONE,
    startLayer: 'ground',
    goalXFx: cornerGoalSeg.xFx,
    goalZFx: cornerGoalSeg.zFx,
    goalLayer: 'wallTop',
    team: 1,
    astar: gs.astar,
    navGrid: gs.navGrid
  });
  assert.equal(route.ok, true, 'unit should find a continuous wallTop path around a 90-degree overlapping corner');
  assert.equal(route.unreachable, false);

  resetAll();
});

test('Task 7 bridge validation: requires BOTH start & end bases to exist and be fully completed', () => {
  resetAll();
  const snapCfg = dataRegistry.getSimSnapshot();
  const gs = new GameState({ ...engineConfig, simSnapshot: snapCfg });
  fillTeamResources(gs, 1, 50000);

  // Carve water between two shores at x=1896..1919, z=1820
  for (let wx = 1896; wx <= 1916; wx += 4) {
    for (let wz = 1810; wz <= 1830; wz += 4) {
      const tx = gs.navGrid.worldFxToTileX(wx * FX_ONE);
      const tz = gs.navGrid.worldFxToTileZ(wz * FX_ONE);
      gs.navGrid.setTileType(tx, tz, NavTileType.BLOCKED);
    }
  }
  gs.navGrid.snapshotBaseTiles?.();

  // Neither end built
  const missingBoth = gs.constructionSystem.validateLinearStructurePlacement({
    typeId: 'stone_bridge',
    team: 1,
    startXFx: 1890 * FX_ONE,
    startZFx: 1820 * FX_ONE,
    endXFx: 1926 * FX_ONE,
    endZFx: 1820 * FX_ONE
  });
  assert.equal(missingBoth.valid, false);
  assert.match(missingBoth.reason, /both ends must be built/i);

  // Place unfinished start pillar & unfinished end pillar
  const westPillar = gs.constructionSystem.createBuilding({
    type: 'bridge_pillar',
    team: 1,
    xFx: 1890 * FX_ONE,
    zFx: 1820 * FX_ONE,
    instantComplete: false,
    gameState: gs
  });
  const eastPillar = gs.constructionSystem.createBuilding({
    type: 'bridge_pillar',
    team: 1,
    xFx: 1926 * FX_ONE,
    zFx: 1820 * FX_ONE,
    instantComplete: false,
    gameState: gs
  });
  assert.ok(westPillar && eastPillar);

  const startUnfinished = gs.constructionSystem.validateLinearStructurePlacement({
    typeId: 'stone_bridge',
    team: 1,
    startXFx: westPillar.xFx,
    startZFx: westPillar.zFx,
    endXFx: eastPillar.xFx,
    endZFx: eastPillar.zFx,
    startAnchorBuildingId: westPillar.id,
    endAnchorBuildingId: eastPillar.id
  });
  assert.equal(startUnfinished.valid, false);
  assert.match(startUnfinished.reason, /both .* ends must be fully built/i);

  // Complete only start pillar, leave end missing or unfinished
  westPillar.isCompleted = true;
  westPillar.hp = westPillar.maxHp;

  const missingEnd = gs.constructionSystem.validateLinearStructurePlacement({
    typeId: 'stone_bridge',
    team: 1,
    startXFx: westPillar.xFx,
    startZFx: westPillar.zFx,
    endXFx: 1938 * FX_ONE,
    endZFx: 1820 * FX_ONE,
    startAnchorBuildingId: westPillar.id
  });
  assert.equal(missingEnd.valid, false);
  assert.match(missingEnd.reason, /both .* ends must exist and be built/i);

  const endUnfinished = gs.constructionSystem.validateLinearStructurePlacement({
    typeId: 'stone_bridge',
    team: 1,
    startXFx: westPillar.xFx,
    startZFx: westPillar.zFx,
    endXFx: eastPillar.xFx,
    endZFx: eastPillar.zFx,
    startAnchorBuildingId: westPillar.id,
    endAnchorBuildingId: eastPillar.id
  });
  assert.equal(endUnfinished.valid, false);
  assert.match(endUnfinished.reason, /both .* ends must be fully built/i);

  // Complete end pillar too -> valid!
  eastPillar.isCompleted = true;
  eastPillar.hp = eastPillar.maxHp;
  const bothReady = gs.constructionSystem.validateLinearStructurePlacement({
    typeId: 'stone_bridge',
    team: 1,
    startXFx: westPillar.xFx,
    startZFx: westPillar.zFx,
    endXFx: eastPillar.xFx,
    endZFx: eastPillar.zFx,
    startAnchorBuildingId: westPillar.id,
    endAnchorBuildingId: eastPillar.id
  });
  assert.equal(bothReady.valid, true, `expected valid bridge once both ends complete, got: ${bothReady.reason}`);

  resetAll();
});

