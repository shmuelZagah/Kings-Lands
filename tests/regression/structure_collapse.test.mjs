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

function fillTeamResources(gs, team = 1, amount = 50000) {
  const ledger = gs.economySystem.getTeamLedger(team);
  ledger.coins = amount;
  ledger.wood = amount;
  ledger.stone = amount;
  ledger.iron = amount;
  return ledger;
}

test('collapseWhen "never": anchor destruction leaves segments standing and allows gap rebuilding', () => {
  resetAll();
  const snap = dataRegistry.getSimSnapshot();
  const gs = new GameState({ ...engineConfig, simSnapshot: snap });
  fillTeamResources(gs, 1, 50000);

  const aStart = gs.constructionSystem.createBuilding({
    type: 'wall_tower',
    team: 1,
    xFx: 1920 * FX_ONE,
    zFx: 1860 * FX_ONE,
    instantComplete: true,
    gameState: gs
  });
  const aEnd = gs.constructionSystem.createBuilding({
    type: 'wall_tower',
    team: 1,
    xFx: 1945 * FX_ONE,
    zFx: 1860 * FX_ONE,
    instantComplete: true,
    gameState: gs
  });
  const wallRes = gs.constructionSystem.placeLinearStructure({
    typeId: 'walkable_wall',
    team: 1,
    startXFx: aStart.xFx,
    startZFx: aStart.zFx,
    endXFx: aEnd.xFx,
    endZFx: aEnd.zFx,
    startAnchorBuildingId: aStart.id,
    endAnchorBuildingId: aEnd.id,
    instantComplete: true,
    gameState: gs
  });
  assert.equal(wallRes.ok, true, wallRes.reason || 'walkable_wall placement should succeed');
  const span = wallRes.span;
  assert.ok(span);
  assert.equal(span.collapseWhen, 'never');

  // Destroy BOTH anchors on a collapseWhen: 'never' wall
  aStart.hp = 0;
  gs.constructionSystem.handleBuildingDestroyedInCombat(aStart, gs);
  aEnd.hp = 0;
  gs.constructionSystem.handleBuildingDestroyedInCombat(aEnd, gs);

  assert.equal(span.collapsed, false);
  const survivingSegs = span.slots
    .filter((s) => !s.isAnchor && s.entityBuildingId)
    .map((s) => gs.constructionSystem.buildings.get(s.entityBuildingId))
    .filter((b) => b && !b.isDestroyed);
  assert.ok(survivingSegs.length >= 2, 'segments must survive anchor loss under collapseWhen: "never"');

  // Rebuilding a missing anchor/segment slot succeeds cleanly
  const missing = gs.constructionSystem.getSpanMissingSlots(span.id);
  assert.ok(missing.length >= 2);
  gs.processCommands([
    {
      type: CommandTypes.REBUILD_SPAN_GAP,
      payload: {
        team: 1,
        spanId: span.id,
        slotIndex: missing[0].slotIndex,
        instantComplete: true
      }
    }
  ]);
  assert.ok(gs.constructionSystem.buildings.get(span.slots[missing[0].slotIndex].entityBuildingId));
});

test('collapseWhen "anyAnchor": losing a single anchor collapses the whole span and emits collapse event', () => {
  resetAll();
  const lsData = dataRegistry.getLinearStructures();
  lsData.types.fragile_palisade = {
    ...lsData.types.fence,
    id: 'fragile_palisade',
    label: 'Fragile Palisade',
    collapseWhen: 'anyAnchor'
  };
  assert.equal(dataRegistry.saveLinearStructures(lsData).ok, true);
  const bData = dataRegistry.getBuildings();
  bData.buildings.guard_tower.partialBases.push('fragile_palisade');
  assert.equal(dataRegistry.saveBuildings(bData).ok, true);
  const snap = dataRegistry.getSimSnapshot();

  const gs = new GameState({ ...engineConfig, simSnapshot: snap });
  fillTeamResources(gs, 1, 50000);

  const gStart = gs.constructionSystem.createBuilding({
    type: 'guard_tower',
    team: 1,
    xFx: 1920 * FX_ONE,
    zFx: 1860 * FX_ONE,
    instantComplete: true,
    gameState: gs
  });
  const gEnd = gs.constructionSystem.createBuilding({
    type: 'guard_tower',
    team: 1,
    xFx: 1938 * FX_ONE,
    zFx: 1860 * FX_ONE,
    instantComplete: true,
    gameState: gs
  });
  const spanRes = gs.constructionSystem.placeLinearStructure({
    typeId: 'fragile_palisade',
    team: 1,
    startXFx: gStart.xFx,
    startZFx: gStart.zFx,
    endXFx: gEnd.xFx,
    endZFx: gEnd.zFx,
    startAnchorBuildingId: gStart.id,
    endAnchorBuildingId: gEnd.id,
    instantComplete: true,
    gameState: gs
  });
  assert.equal(spanRes.ok, true, spanRes.reason || 'fragile_palisade placement should succeed');
  const span = spanRes.span;
  assert.ok(span);
  assert.equal(span.collapseWhen, 'anyAnchor');

  const segmentIds = span.slots.map((s) => s.entityBuildingId).filter((id) => id && id !== gStart.id && id !== gEnd.id);
  assert.ok(segmentIds.length >= 1);

  gs.pendingEvents.length = 0;
  gStart.hp = 0;
  gs.constructionSystem.handleBuildingDestroyedInCombat(gStart, gs);

  assert.equal(span.collapsed, true);
  for (const sid of segmentIds) {
    assert.equal(gs.constructionSystem.buildings.has(sid), false, 'every segment should be destroyed on anyAnchor collapse');
  }
  assert.equal(gs.constructionSystem.buildings.has(gEnd.id), false);

  const ev = gs.pendingEvents.find((e) => e.kind === 'SPAN_COLLAPSED' && e.spanId === span.id);
  assert.ok(ev, 'collapse should emit a structured SPAN_COLLAPSED event');
  assert.equal(ev.collapseWhen, 'anyAnchor');
  resetAll();
});

test('collapseWhen "allAnchors": survives 1st anchor loss, collapses & emits event on final anchor loss, blocks gap rebuild', () => {
  resetAll();
  const snap = dataRegistry.getSimSnapshot();
  const gs = new GameState({ ...engineConfig, simSnapshot: snap });
  fillTeamResources(gs, 1, 50000);

  // Put river BLOCKED water beneath bridge deck center
  const centerZFx = 1764 * FX_ONE;
  const centerXFx = 2048 * FX_ONE;
  for (let tz = 439; tz <= 443; tz++) {
    for (let tx = 505; tx <= 519; tx++) {
      const idx = gs.navGrid.getTileIndex(tx, tz);
      gs.navGrid.tiles[idx] = NavTileType.BLOCKED;
      gs.navGrid._baseTiles[idx] = NavTileType.BLOCKED;
    }
  }
  gs.navGrid.rebuildDynamicStructureOverrides(gs.constructionSystem.linearSpans, gs.constructionSystem.buildings);

  const pSouth = gs.constructionSystem.createBuilding({
    type: 'bridge_pillar',
    team: 1,
    xFx: centerXFx,
    zFx: (centerZFx + 14 * FX_ONE) | 0,
    instantComplete: true,
    gameState: gs
  });
  const pNorth = gs.constructionSystem.createBuilding({
    type: 'bridge_pillar',
    team: 1,
    xFx: centerXFx,
    zFx: (centerZFx - 14 * FX_ONE) | 0,
    instantComplete: true,
    gameState: gs
  });
  const bridgeRes = gs.constructionSystem.placeLinearStructure({
    typeId: 'stone_bridge',
    team: 1,
    startXFx: pSouth.xFx,
    startZFx: pSouth.zFx,
    endXFx: pNorth.xFx,
    endZFx: pNorth.zFx,
    startAnchorBuildingId: pSouth.id,
    endAnchorBuildingId: pNorth.id,
    instantComplete: true,
    gameState: gs
  });
  assert.equal(bridgeRes.ok, true, bridgeRes.reason || 'stone_bridge placement should succeed');
  const bridge = bridgeRes.span;
  assert.ok(bridge);
  const deckSlot = bridge.slots.find((s) => !s.isAnchor);
  const deckId = deckSlot.entityBuildingId;

  // Spawn unit standing squarely on the over-water bridge deck
  const bridgeWalker = gs.spawnCompany({
    team: 1,
    unitType: 'swordsman',
    spawnMetersX: centerXFx / FX_ONE,
    spawnMetersZ: centerZFx / FX_ONE,
    facingDir: 0,
    count: 1
  });
  const uId = bridgeWalker.memberIds[0];

  // Destroy 1st anchor -> bridge deck still holds and unit survives
  pSouth.hp = 0;
  gs.constructionSystem.handleBuildingDestroyedInCombat(pSouth, gs);
  assert.equal(bridge.collapsed, false);
  assert.ok(gs.constructionSystem.buildings.has(deckId));
  assert.ok(gs.entities.get(uId).hp > 0);

  // Destroy final anchor -> whole bridge collapses, event emitted, unit over water drowns deterministically
  gs.pendingEvents.length = 0;
  pNorth.hp = 0;
  gs.constructionSystem.handleBuildingDestroyedInCombat(pNorth, gs);
  assert.equal(bridge.collapsed, true);
  assert.equal(gs.constructionSystem.buildings.has(deckId), false);
  assert.equal(gs.entities.get(uId).hp, 0, 'unit standing over water on collapsed bridge should drown deterministically');

  const ev = gs.pendingEvents.find((e) => e.kind === 'SPAN_COLLAPSED' && e.spanId === bridge.id);
  assert.ok(ev);
  assert.equal(ev.collapseWhen, 'allAnchors');

  // Cannot rebuild gaps into a collapsed span
  const rebuildRes = gs.constructionSystem.rebuildSpanGap({
    team: 1,
    spanId: bridge.id,
    slotIndex: deckSlot.index,
    instantComplete: true,
    gameState: gs
  });
  assert.equal(rebuildRes, null);
});

test('units on destroyed wallTop segment drop to ground with deterministic fall damage and save/load + hash determinism', () => {
  const runScenario = () => {
    resetAll();
    const snap = dataRegistry.getSimSnapshot();
    const gs = new GameState({ ...engineConfig, simSnapshot: snap });
    fillTeamResources(gs, 1, 50000);

    const st = gs.constructionSystem.createBuilding({
      type: 'stairs_tower',
      team: 1,
      xFx: 1920 * FX_ONE,
      zFx: 1860 * FX_ONE,
      facingDir: 256,
      instantComplete: true,
      gameState: gs
    });
    const wallRes = gs.constructionSystem.placeLinearStructure({
      typeId: 'walkable_wall',
      team: 1,
      startXFx: st.xFx,
      startZFx: st.zFx,
      endXFx: 1940 * FX_ONE,
      endZFx: 1860 * FX_ONE,
      startAnchorBuildingId: st.id,
      instantComplete: true,
      gameState: gs
    });
    assert.equal(wallRes.ok, true, wallRes.reason || 'walkable_wall placement should succeed');
    const wall = wallRes.span;
    gs.structureNavGraph.ensureUpToDate(gs.constructionSystem);

    const midSlot = wall.slots.find((s) => !s.isAnchor && s.entityBuildingId);
    const midBld = gs.constructionSystem.buildings.get(midSlot.entityBuildingId);

    // Place a company atop midBld on wallTop layer
    const archers = gs.spawnCompany({
      team: 1,
      unitType: 'archer',
      spawnMetersX: midBld.xFx / FX_ONE,
      spawnMetersZ: midBld.zFx / FX_ONE,
      facingDir: 0,
      count: 2
    });
    archers.anchorNavLayer = 'wallTop';
    archers.targetNavLayer = 'wallTop';
    const initialHps = [];
    for (const id of archers.memberIds) {
      const e = gs.entities.get(id);
      e.x = midBld.xFx;
      e.z = midBld.zFx;
      e.slotTargetXFx = midBld.xFx;
      e.slotTargetZFx = midBld.zFx;
      e.navLayer = 'wallTop';
      e.y = (gs.navGrid.sampleHeightAtWorldFx(e.x, e.z) + Math.round(4.2 * FX_ONE)) | 0;
      initialHps.push(e.hp);
    }

    // Destroy midBld -> units fall to ground and take deterministic non-lethal fall damage
    midBld.hp = 0;
    gs.constructionSystem.handleBuildingDestroyedInCombat(midBld, gs);
    gs.structureNavGraph.ensureUpToDate(gs.constructionSystem);

    const groundBaseY = gs.navGrid.sampleHeightAtWorldFx(midBld.xFx, midBld.zFx);
    archers.memberIds.forEach((id, idx) => {
      const e = gs.entities.get(id);
      assert.equal(e.navLayer, 'ground');
      assert.ok(e.hp < initialHps[idx] && e.hp >= 1, 'unit falling from wallTop takes non-lethal fall damage');
      assert.equal(e.y, gs.navGrid.sampleHeightAtWorldFx(e.x, e.z));
      assert.ok(e.y < groundBaseY + FX_ONE);
    });
    assert.equal(archers.anchorNavLayer, 'ground');

    // Rebuild destroyed gap and step simulation deterministically
    gs.processCommands([
      {
        type: CommandTypes.REBUILD_SPAN_GAP,
        payload: { team: 1, spanId: wall.id, slotIndex: midSlot.index, instantComplete: true }
      }
    ]);
    assert.ok(gs.constructionSystem.buildings.get(wall.slots[midSlot.index].entityBuildingId));

    // Save/load round trip preserves span state and ground/wallTop state
    const exported = gs.exportSaveState();
    const gsReloaded = new GameState({ ...engineConfig, simSnapshot: snap });
    gsReloaded.importSaveState(exported);
    assert.equal(gs.computeStateHash(), gsReloaded.computeStateHash());

    // NOTE: continuing the sim after a reload is NOT asserted bit-identical: importSaveState restores companies only
    // partially (speed, unitTypeIdx, formation caches reset to defaults) - a known gap of the save system, not of structures.
    for (let t = 0; t < 20; t++) gs.stepTick();
    return gs.computeStateHash();
  };

  assert.equal(runScenario(), runScenario());
});
