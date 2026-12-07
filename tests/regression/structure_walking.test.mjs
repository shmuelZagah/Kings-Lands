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

function buildWallScenario({ withStairs = true, startX = 1920, z = 1860, lengthMeters = 20 } = {}) {
  resetAll();
  const snap = dataRegistry.getSimSnapshot();
  const gs = new GameState({ ...engineConfig, simSnapshot: snap });
  fillTeamResources(gs, 1, 50000);

  const startAnchor = gs.constructionSystem.createBuilding({
    type: withStairs ? 'stairs_tower' : 'wall_tower',
    team: 1,
    xFx: startX * FX_ONE,
    zFx: z * FX_ONE,
    facingDir: 256,
    instantComplete: true,
    gameState: gs
  });
  assert.ok(startAnchor);

  // The wall ends on the base it is dragged to. Without one, the end base would default to the start building's type
  // (a stairs tower), which would give the far end its own staircase.
  const endAnchor = gs.constructionSystem.createBuilding({
    type: 'wall_tower',
    team: 1,
    xFx: (startX + lengthMeters) * FX_ONE,
    zFx: z * FX_ONE,
    facingDir: 256,
    instantComplete: true,
    gameState: gs
  });
  assert.ok(endAnchor);

  const wallRes = gs.constructionSystem.placeLinearStructure({
    typeId: 'walkable_wall',
    team: 1,
    startXFx: startAnchor.xFx,
    startZFx: startAnchor.zFx,
    endXFx: endAnchor.xFx,
    endZFx: endAnchor.zFx,
    startAnchorBuildingId: startAnchor.id,
    endAnchorBuildingId: endAnchor.id,
    instantComplete: true,
    gameState: gs
  });
  assert.equal(wallRes.ok, true, wallRes.reason || 'walkable_wall placement should succeed');
  const span = wallRes.span;
  assert.ok(span);

  gs.structureNavGraph.ensureUpToDate(gs.constructionSystem);
  return { gs, startAnchor, span };
}

test('units can reach wallTop ONLY through base buildings that have accessPoints', () => {
  // 1. Wall built solely from wall_tower anchors (no stairs_tower / wall_access) -> wallTop unreachable from ground
  {
    const { gs, span } = buildWallScenario({ withStairs: false, startX: 1920, z: 1860, lengthMeters: 20 });
    assert.equal(gs.structureNavGraph.accessPoints.length, 0);

    const endSlot = span.slots[span.slots.length - 1];
    const endBld = gs.constructionSystem.buildings.get(endSlot.entityBuildingId);
    assert.ok(endBld);

    const archerComp = gs.spawnCompany({
      team: 1,
      unitType: 'archer',
      spawnMetersX: 1910,
      spawnMetersZ: 1872,
      facingDir: 256,
      count: 4
    });

    const routeAttempt = gs.structureNavGraph.planLayerRoute({
      startXFx: archerComp.anchorXFx,
      startZFx: archerComp.anchorZFx,
      startLayer: 'ground',
      goalXFx: endBld.xFx,
      goalZFx: endBld.zFx,
      goalLayer: 'wallTop',
      team: 1,
      astar: gs.astar,
      navGrid: gs.navGrid
    });
    assert.equal(routeAttempt.ok, false);
    assert.equal(routeAttempt.unreachable, true);

    gs.processCommands([
      {
        type: CommandTypes.MOVE_COMPANIES,
        payload: {
          team: 1,
          companyIds: [archerComp.id],
          dragStartXFx: endBld.xFx,
          dragStartZFx: endBld.zFx,
          dragEndXFx: endBld.xFx,
          dragEndZFx: endBld.zFx,
          targetNavLayer: 'wallTop'
        }
      }
    ]);
    for (let t = 0; t < 180; t++) gs.stepTick();

    for (const mid of archerComp.memberIds) {
      const m = gs.entities.get(mid);
      assert.equal(m.navLayer, 'ground');
    }
  }

  // 2. Wall anchored with stairs_tower (carries wall_access + accessPoints) -> units climb to wallTop
  {
    const { gs, span } = buildWallScenario({ withStairs: true, startX: 1920, z: 1860, lengthMeters: 20 });
    assert.ok(gs.structureNavGraph.accessPoints.length >= 1);

    const segSlots = span.slots.filter((s) => !s.isAnchor && s.entityBuildingId);
    assert.ok(segSlots.length >= 2);
    const farSeg = gs.constructionSystem.buildings.get(segSlots[segSlots.length - 1].entityBuildingId);
    assert.ok(farSeg);

    const archerComp = gs.spawnCompany({
      team: 1,
      unitType: 'archer',
      spawnMetersX: 1925,
      spawnMetersZ: 1872,
      facingDir: 0,
      count: 3
    });

    gs.processCommands([
      {
        type: CommandTypes.MOVE_COMPANIES,
        payload: {
          team: 1,
          companyIds: [archerComp.id],
          dragStartXFx: farSeg.xFx,
          dragStartZFx: farSeg.zFx,
          dragEndXFx: farSeg.xFx,
          dragEndZFx: farSeg.zFx,
          targetNavLayer: 'wallTop'
        }
      }
    ]);

    for (let t = 0; t < 360; t++) gs.stepTick();

    const climbers = archerComp.memberIds.map((id) => gs.entities.get(id)).filter(Boolean);
    assert.ok(climbers.some((u) => u.navLayer === 'wallTop'), 'at least one unit should climb onto wallTop');
    const topUnit = climbers.find((u) => u.navLayer === 'wallTop');
    const groundY = gs.navGrid.sampleHeightAtWorldFx(topUnit.x, topUnit.z);
    assert.ok(topUnit.y > groundY + 2 * FX_ONE, 'unit on wallTop should have elevated y height');

    // Moving near wall on ground (no wallTop target) keeps ground units on ground
    const groundUnitComp = gs.spawnCompany({
      team: 1,
      unitType: 'swordsman',
      spawnMetersX: 1932,
      spawnMetersZ: 1874,
      facingDir: 0,
      count: 2
    });
    gs.processCommands([
      {
        type: CommandTypes.MOVE_COMPANIES,
        payload: {
          team: 1,
          companyIds: [groundUnitComp.id],
          dragStartXFx: 1932 * FX_ONE,
          dragStartZFx: 1850 * FX_ONE,
          dragEndXFx: 1932 * FX_ONE,
          dragEndZFx: 1850 * FX_ONE,
          targetNavLayer: 'ground'
        }
      }
    ]);
    for (let t = 0; t < 200; t++) gs.stepTick();
    for (const mid of groundUnitComp.memberIds) {
      assert.equal(gs.entities.get(mid).navLayer, 'ground');
    }
  }
});

test('destroying a middle wall segment cuts the wallTop layer so units cannot walk across the gap', () => {
  const { gs, span } = buildWallScenario({ withStairs: true, startX: 1920, z: 1860, lengthMeters: 25 });
  const segSlots = span.slots.filter((s) => !s.isAnchor && s.entityBuildingId);
  assert.ok(segSlots.length >= 3);

  const leftSegId = segSlots[0].entityBuildingId;
  const midSegId = segSlots[1].entityBuildingId;
  const rightSegId = segSlots[segSlots.length - 1].entityBuildingId;

  // Before gap: direct path exists across top nodes
  const beforePath = gs.structureNavGraph.findWallTopPath(leftSegId, rightSegId);
  assert.ok(beforePath && beforePath.nodes.length >= 3);

  // Destroy the middle segment -> wallTop graph disconnects into two islands
  const midBld = gs.constructionSystem.buildings.get(midSegId);
  assert.ok(midBld);
  midBld.hp = 0;
  gs.constructionSystem.handleBuildingDestroyedInCombat(midBld, gs);
  gs.structureNavGraph.ensureUpToDate(gs.constructionSystem);

  assert.equal(gs.structureNavGraph.findWallTopPath(leftSegId, rightSegId), null);

  // Unit standing on left wallTop node tries to cross to right wallTop node:
  // Since right side has NO access point, planLayerRoute(wallTop -> wallTop) fails (unreachable)
  const leftBld = gs.constructionSystem.buildings.get(leftSegId);
  const rightBld = gs.constructionSystem.buildings.get(rightSegId);
  const crossCheck = gs.structureNavGraph.planLayerRoute({
    startXFx: leftBld.xFx,
    startZFx: leftBld.zFx,
    startLayer: 'wallTop',
    goalXFx: rightBld.xFx,
    goalZFx: rightBld.zFx,
    goalLayer: 'wallTop',
    team: 1,
    astar: gs.astar,
    navGrid: gs.navGrid
  });
  assert.equal(crossCheck.ok, false);
  assert.equal(crossCheck.unreachable, true);

  // Ground unit CAN now walk straight through the destroyed gap (passable on ground)
  const runner = gs.spawnCompany({
    team: 1,
    unitType: 'swordsman',
    spawnMetersX: midBld.xFx / FX_ONE,
    spawnMetersZ: (midBld.zFx / FX_ONE) + 10,
    facingDir: 0,
    count: 1
  });
  gs.processCommands([
    {
      type: CommandTypes.MOVE_COMPANIES,
      payload: {
        team: 1,
        companyIds: [runner.id],
        dragStartXFx: midBld.xFx,
        dragStartZFx: (midBld.zFx - 10 * FX_ONE) | 0,
        dragEndXFx: midBld.xFx,
        dragEndZFx: (midBld.zFx - 10 * FX_ONE) | 0
      }
    }
  ]);
  for (let t = 0; t < 240; t++) gs.stepTick();
  const rEnt = gs.entities.get(runner.memberIds[0]);
  assert.ok(rEnt.z < midBld.zFx - 3 * FX_ONE, 'unit should walk through the destroyed gap on ground');
});

test('wall_gate passability lets ground units walk through wall line while remaining part of wallTop', () => {
  const { gs, span } = buildWallScenario({ withStairs: true, startX: 1920, z: 1860, lengthMeters: 25 });
  const midSeg = gs.constructionSystem.buildings.get(span.slots[2].entityBuildingId);
  assert.ok(midSeg);

  const gate = gs.constructionSystem.buildInSlot({
    team: 1,
    hostBuildingId: midSeg.id,
    slotId: 'slots_x2',
    buildingType: 'wall_gate',
    instantComplete: true,
    bypassRequirements: true,
    gameState: gs
  });
  assert.ok(gate);
  assert.equal(gate.passable, true);
  gs.structureNavGraph.ensureUpToDate(gs.constructionSystem);

  // Move infantry straight from south of gate to north of gate
  const walker = gs.spawnCompany({
    team: 1,
    unitType: 'swordsman',
    spawnMetersX: gate.xFx / FX_ONE,
    spawnMetersZ: (gate.zFx / FX_ONE) + 10,
    facingDir: 0,
    count: 2
  });
  gs.processCommands([
    {
      type: CommandTypes.MOVE_COMPANIES,
      payload: {
        team: 1,
        companyIds: [walker.id],
        dragStartXFx: gate.xFx,
        dragStartZFx: (gate.zFx - 10 * FX_ONE) | 0,
        dragEndXFx: gate.xFx,
        dragEndZFx: (gate.zFx - 10 * FX_ONE) | 0
      }
    }
  ]);
  for (let t = 0; t < 240; t++) gs.stepTick();
  for (const id of walker.memberIds) {
    assert.ok(gs.entities.get(id).z < gate.zFx - 3 * FX_ONE, 'ground unit should walk cleanly through wall_gate');
  }
});

test('stone_bridge overrides water blockers to make river crossable and blocks again after collapse', () => {
  resetAll();
  const snap = dataRegistry.getSimSnapshot();
  const gs = new GameState({ ...engineConfig, simSnapshot: snap });
  fillTeamResources(gs, 1, 50000);

  // Carve an isolated deterministic river channel (unwalkable deep water) across tiles tx=[490..534], tz=[439..443]
  const riverZCenter = 1764 * FX_ONE;
  const midXFx = 2048 * FX_ONE;
  for (let tz = 439; tz <= 443; tz++) {
    for (let tx = 490; tx <= 534; tx++) {
      const idx = gs.navGrid.getTileIndex(tx, tz);
      gs.navGrid.tiles[idx] = NavTileType.BLOCKED;
      gs.navGrid._baseTiles[idx] = NavTileType.BLOCKED;
    }
  }
  gs.navGrid.rebuildDynamicStructureOverrides(gs.constructionSystem.linearSpans, gs.constructionSystem.buildings);

  const southPoint = { xFx: midXFx, zFx: (riverZCenter + 22 * FX_ONE) | 0 };
  const northPoint = { xFx: midXFx, zFx: (riverZCenter - 22 * FX_ONE) | 0 };

  assert.equal(gs.navGrid.getTileTypeAtWorldFx(midXFx, riverZCenter), NavTileType.BLOCKED);
  const blockedLocal = gs.navGrid.hasClearLine(
    gs.navGrid.worldFxToTileX(southPoint.xFx),
    gs.navGrid.worldFxToTileZ(southPoint.zFx),
    gs.navGrid.worldFxToTileX(northPoint.xFx),
    gs.navGrid.worldFxToTileZ(northPoint.zFx)
  );
  assert.equal(blockedLocal, false);

  // Place bridge_pillar anchors on both dry banks (28m apart <= maxLength 56m)
  const pSouth = gs.constructionSystem.createBuilding({
    type: 'bridge_pillar',
    team: 1,
    xFx: midXFx,
    zFx: (riverZCenter + 14 * FX_ONE) | 0,
    instantComplete: true,
    gameState: gs
  });
  const pNorth = gs.constructionSystem.createBuilding({
    type: 'bridge_pillar',
    team: 1,
    xFx: midXFx,
    zFx: (riverZCenter - 14 * FX_ONE) | 0,
    instantComplete: true,
    gameState: gs
  });
  assert.ok(pSouth && pNorth);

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
  const bridgeSpan = bridgeRes.span;
  assert.ok(bridgeSpan);

  // Water tile under the bridge center should now be NavTileType.BRIDGE
  assert.equal(gs.navGrid.getTileTypeAtWorldFx(midXFx, riverZCenter), NavTileType.BRIDGE);
  const openLocal = gs.navGrid.hasClearLine(
    gs.navGrid.worldFxToTileX(southPoint.xFx),
    gs.navGrid.worldFxToTileZ(southPoint.zFx),
    gs.navGrid.worldFxToTileX(northPoint.xFx),
    gs.navGrid.worldFxToTileZ(northPoint.zFx)
  );
  assert.equal(openLocal, true);

  // March a company across the newly built bridge to the north bank
  const squad = gs.spawnCompany({
    team: 1,
    unitType: 'swordsman',
    spawnMetersX: midXFx / FX_ONE,
    spawnMetersZ: (riverZCenter / FX_ONE) + 22,
    facingDir: 0,
    count: 3
  });
  gs.processCommands([
    {
      type: CommandTypes.MOVE_COMPANIES,
      payload: {
        team: 1,
        companyIds: [squad.id],
        dragStartXFx: midXFx,
        dragStartZFx: (riverZCenter - 22 * FX_ONE) | 0,
        dragEndXFx: midXFx,
        dragEndZFx: (riverZCenter - 22 * FX_ONE) | 0
      }
    }
  ]);

  let sawBridgeElevation = false;
  const bankHeight = gs.navGrid.sampleHeightAtWorldFx(midXFx, (riverZCenter + 22 * FX_ONE) | 0);
  for (let t = 0; t < 360; t++) {
    gs.stepTick();
    for (const id of squad.memberIds) {
      const e = gs.entities.get(id);
      if (e && e.y > bankHeight + FX_ONE) sawBridgeElevation = true;
    }
  }
  assert.ok(sawBridgeElevation, 'units crossing stone_bridge deck should sample bridge deck height');
  for (const id of squad.memberIds) {
    assert.ok(gs.entities.get(id).z < riverZCenter - 12 * FX_ONE, 'squad should cross to north bank over bridge');
  }

  // Collapse bridge (destroy both pillars -> collapseWhen: 'allAnchors') -> river blocks again
  pSouth.hp = 0;
  gs.constructionSystem.handleBuildingDestroyedInCombat(pSouth, gs);
  // Still 1 anchor alive -> deck still walkable
  assert.equal(gs.navGrid.getTileTypeAtWorldFx(midXFx, riverZCenter), NavTileType.BRIDGE);

  pNorth.hp = 0;
  gs.constructionSystem.handleBuildingDestroyedInCombat(pNorth, gs);
  assert.equal(bridgeSpan.collapsed, true);
  assert.equal(gs.navGrid.getTileTypeAtWorldFx(midXFx, riverZCenter), NavTileType.BLOCKED);
  const blockedAgain = gs.navGrid.hasClearLine(
    gs.navGrid.worldFxToTileX(southPoint.xFx),
    gs.navGrid.worldFxToTileZ(southPoint.zFx),
    gs.navGrid.worldFxToTileX(northPoint.xFx),
    gs.navGrid.worldFxToTileZ(northPoint.zFx)
  );
  assert.equal(blockedAgain, false);
});

test('path determinism and StructureNavGraph caching sanity (no per-query full rebuilds)', () => {
  const runWalkSim = () => {
    const { gs, span } = buildWallScenario({ withStairs: true, startX: 1920, z: 1860, lengthMeters: 25 });
    const farSeg = gs.constructionSystem.buildings.get(span.slots[span.slots.length - 2].entityBuildingId);
    const comp = gs.spawnCompany({
      team: 1,
      unitType: 'archer',
      spawnMetersX: 1924,
      spawnMetersZ: 1872,
      facingDir: 0,
      count: 4
    });

    const initialRebuilds = gs.structureNavGraph.rebuildCount;
    for (let q = 0; q < 200; q++) {
      gs.structureNavGraph.ensureUpToDate(gs.constructionSystem);
      gs.structureNavGraph.isPointOnWallTopFx(farSeg.xFx, farSeg.zFx);
      gs.structureNavGraph.planLayerRoute({
        startXFx: comp.anchorXFx,
        startZFx: comp.anchorZFx,
        startLayer: 'ground',
        goalXFx: farSeg.xFx,
        goalZFx: farSeg.zFx,
        goalLayer: 'wallTop',
        team: 1,
        astar: gs.astar,
        navGrid: gs.navGrid
      });
    }
    assert.equal(
      gs.structureNavGraph.rebuildCount,
      initialRebuilds,
      'repeated nav queries must NOT trigger graph rebuilds when structures did not change'
    );

    gs.processCommands([
      {
        type: CommandTypes.MOVE_COMPANIES,
        payload: {
          team: 1,
          companyIds: [comp.id],
          dragStartXFx: farSeg.xFx,
          dragStartZFx: farSeg.zFx,
          dragEndXFx: farSeg.xFx,
          dragEndZFx: farSeg.zFx,
          targetNavLayer: 'wallTop'
        }
      }
    ]);
    for (let t = 0; t < 240; t++) gs.stepTick();
    return gs.computeStateHash();
  };

  assert.equal(runWalkSim(), runWalkSim());
});
