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

import * as THREE from 'three';
import { dataRegistry } from '../../src/data/dataRegistry.js';
import { FX_ONE } from '../../src/core/fx.js';
import { GameState } from '../../src/sim/gameState.js';
import { CommandTypes } from '../../src/core/commandBus.js';
import { NavTileType, computeRiverCenterZFx } from '../../src/sim/nav/grid.js';
import { WorldPicker } from '../../src/ui/input/worldPicker.js';
import { resolveBuildingRenderBaseY, sampleDynamicStructureSurfaceAt } from '../../src/render/structureSurface.js';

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

test('all unit body sizes climb onto wallTop and settle cleanly without circling or retrying unreachable targets', () => {
  const sizes = [
    { label: 'worker (small)', unitType: 'worker', radiusOverride: null, count: 3 },
    { label: 'swordsman (medium)', unitType: 'swordsman', radiusOverride: null, count: 4 },
    { label: 'heavy_guard (large custom radiusMeters=1.05)', unitType: 'swordsman', radiusOverride: 1.05, count: 3 }
  ];

  for (const spec of sizes) {
    resetAll();
    let snap = dataRegistry.getSimSnapshot();
    if (spec.radiusOverride !== null) {
      snap = {
        ...snap,
        unitStats: {
          ...snap.unitStats,
          units: {
            ...snap.unitStats.units,
            [spec.unitType]: {
              ...snap.unitStats.units[spec.unitType],
              radiusMeters: spec.radiusOverride
            }
          }
        }
      };
    }
    const gs = new GameState({ ...engineConfig, simSnapshot: snap });
    fillTeamResources(gs, 1, 50000);
    const startAnchor = gs.constructionSystem.createBuilding({
      type: 'stairs_tower',
      team: 1,
      xFx: 1920 * FX_ONE,
      zFx: 1860 * FX_ONE,
      facingDir: 256,
      instantComplete: true,
      gameState: gs
    });
    const endAnchor = gs.constructionSystem.createBuilding({
      type: 'wall_tower',
      team: 1,
      xFx: 1944 * FX_ONE,
      zFx: 1860 * FX_ONE,
      facingDir: 256,
      instantComplete: true,
      gameState: gs
    });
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
    assert.equal(wallRes.ok, true, wallRes.reason);
    const span = wallRes.span;
    gs.structureNavGraph.ensureUpToDate(gs.constructionSystem);

    const segSlots = span.slots.filter((s) => !s.isAnchor && s.entityBuildingId);
    const farSeg = gs.constructionSystem.buildings.get(segSlots[segSlots.length - 1].entityBuildingId);
    assert.ok(farSeg, spec.label);

    const comp = gs.spawnCompany({
      team: 1,
      unitType: spec.unitType,
      spawnMetersX: 1922,
      spawnMetersZ: 1875,
      facingDir: 0,
      count: spec.count
    });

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

    for (let t = 0; t < 480; t++) gs.stepTick();

    const members = comp.memberIds.map((id) => gs.entities.get(id)).filter(Boolean);
    assert.equal(
      members.every((u) => u.navLayer === 'wallTop'),
      true,
      `${spec.label}: all members should climb onto wallTop`
    );

    // Must settle cleanly on wallTop and NOT circle around forever
    let distMovedLate = 0;
    const snapPos = members.map((u) => ({ id: u.id, x: u.x, z: u.z }));
    for (let t = 0; t < 60; t++) gs.stepTick();
    for (let i = 0; i < members.length; i++) {
      const u = members[i];
      distMovedLate += Math.hypot(u.x - snapPos[i].x, u.z - snapPos[i].z);
      assert.equal(u.isMoving, false, `${spec.label}: settled climber should stop moving (no circling)`);
    }
    assert.ok(distMovedLate < 200, `${spec.label}: settled climbers must not orbit/circle (${distMovedLate})`);
  }
  resetAll();
});

test('units ordered to unreachable wallTop stop cleanly without circling or retrying forever', () => {
  // Wall with NO stairs/access points: unreachable on wallTop
  const { gs, span } = buildWallScenario({ withStairs: false, startX: 1920, z: 1860, lengthMeters: 20 });
  const midSeg = gs.constructionSystem.buildings.get(span.slots[2].entityBuildingId);
  assert.ok(midSeg);

  const comp = gs.spawnCompany({
    team: 1,
    unitType: 'swordsman',
    spawnMetersX: 1926,
    spawnMetersZ: 1876,
    facingDir: 0,
    count: 4
  });

  gs.processCommands([
    {
      type: CommandTypes.MOVE_COMPANIES,
      payload: {
        team: 1,
        companyIds: [comp.id],
        dragStartXFx: midSeg.xFx,
        dragStartZFx: midSeg.zFx,
        dragEndXFx: midSeg.xFx,
        dragEndZFx: midSeg.zFx,
        targetNavLayer: 'wallTop'
      }
    }
  ]);

  for (let t = 0; t < 240; t++) gs.stepTick();
  const snapPos = comp.memberIds.map((id) => {
    const u = gs.entities.get(id);
    return { x: u.x, z: u.z, hold: u._unreachableHold, isMoving: u.isMoving, navLayer: u.navLayer };
  });
  for (const s of snapPos) {
    assert.equal(s.navLayer, 'ground');
    assert.equal(s.isMoving, false, 'unit with unreachable wallTop target must stop moving');
  }

  for (let t = 0; t < 90; t++) gs.stepTick();
  for (let i = 0; i < comp.memberIds.length; i++) {
    const u = gs.entities.get(comp.memberIds[i]);
    assert.equal(u.isMoving, false, 'unit must stay halted and not retry forever');
    assert.equal(u.x, snapPos[i].x, 'halted unit must not oscillate X');
    assert.equal(u.z, snapPos[i].z, 'halted unit must not oscillate Z');
  }
});

test('WorldPicker.raycastOrderSurface selects elevated wallTop surface under sloped camera clicks', () => {
  const { gs, span } = buildWallScenario({ withStairs: true, startX: 1920, z: 1860, lengthMeters: 20 });
  const seg = gs.constructionSystem.buildings.get(span.slots[1].entityBuildingId);
  assert.ok(seg);
  const wx = seg.xFx / FX_ONE;
  const wz = seg.zFx / FX_ONE;
  const groundY = gs.navGrid.sampleHeightAtWorldFx(seg.xFx, seg.zFx) / FX_ONE;
  const wy = groundY + (seg.topHeightMeters || 4.2);

  // Sloped 3D camera ray aimed directly at elevated wall top (wx, wy, wz) which otherwise hits ground behind the wall (z < wz)
  const camOrigin = { x: wx, y: wy + 25, z: wz + 22 };
  const dLen = Math.hypot(0, -25, -22);
  const wallRayDir = { x: 0, y: -25 / dLen, z: -22 / dLen };
  const tGroundBehind = (groundY - camOrigin.y) / wallRayDir.y;
  const groundBehindHit = new THREE.Vector3(wx, groundY, camOrigin.z + wallRayDir.z * tGroundBehind);

  const bldRecord = {
    id: seg.id,
    type: seg.type,
    team: seg.team,
    x: wx,
    y: groundY,
    z: wz,
    facingDir: seg.facingDir,
    walkableTop: true,
    topHeightMeters: 4.2,
    footprintRadiusMeters: seg.footprintRadiusMeters,
    stretchLengthMeters: seg.stretchLengthMeters,
    isCompleted: true,
    hp: seg.hp
  };

  let mockRay = { origin: camOrigin, direction: wallRayDir };
  let mockTerrainHit = groundBehindHit;

  const picker = new WorldPicker({
    scene: null,
    camera: {},
    domElement: { getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }) },
    terrainRenderer: { worldSize: 4096 },
    simBridge: {
      getInterpolatedBuildings: () => [bldRecord],
      getFogRenderData: () => null
    }
  });
  picker.raycastTerrain = () => mockTerrainHit;
  picker.isBuildingVisibleInFow = () => true;
  picker.raycaster = {
    setFromCamera: () => {},
    ray: mockRay
  };

  const wallPick = picker.raycastOrderSurface({ clientX: 400, clientY: 300 });
  assert.ok(wallPick);
  assert.equal(wallPick.navLayer, 'wallTop');
  assert.ok(Math.abs(wallPick.point.x - wx) < 0.25);
  assert.ok(Math.abs(wallPick.point.z - wz) < 0.25, `clicked wallTop should resolve to wall Z=${wz}, not ground behind Z=${wallPick.point.z}`);

  // Clicking well south of wall resolves to ground
  const gHit = new THREE.Vector3(wx, groundY, wz + 18);
  const gxDir = { x: 0, y: groundY - camOrigin.y, z: (wz + 18) - camOrigin.z };
  const gLen = Math.hypot(gxDir.x, gxDir.y, gxDir.z);
  mockRay.direction = { x: gxDir.x / gLen, y: gxDir.y / gLen, z: gxDir.z / gLen };
  mockTerrainHit = gHit;

  const groundPick = picker.raycastOrderSurface({ clientX: 400, clientY: 450 });
  assert.ok(groundPick);
  assert.equal(groundPick.navLayer, 'ground');
});

test('stone_bridge floats above riverbed in both sim deck height and render surface helpers across unit sizes', () => {
  resetAll();
  const snap = dataRegistry.getSimSnapshot();
  const gs = new GameState({ ...engineConfig, simSnapshot: snap });
  fillTeamResources(gs, 1, 50000);

  // Use the real river channel at x = 1800, where riverZCenter has deep submerged riverbed (<-2m)
  const midXFx = 1800 * FX_ONE;
  const riverZCenter = computeRiverCenterZFx(midXFx, 2048);
  const pSouth = gs.constructionSystem.createBuilding({
    type: 'bridge_pillar',
    team: 1,
    xFx: midXFx,
    zFx: (riverZCenter + 25 * FX_ONE) | 0,
    instantComplete: true,
    gameState: gs
  });
  const pNorth = gs.constructionSystem.createBuilding({
    type: 'bridge_pillar',
    team: 1,
    xFx: midXFx,
    zFx: (riverZCenter - 25 * FX_ONE) | 0,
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
  assert.equal(bridgeRes.ok, true, bridgeRes.reason);
  const seg = gs.constructionSystem.buildings.get(bridgeRes.span.slots.find((s) => !s.isAnchor).entityBuildingId);
  assert.ok(seg);

  const riverbedMeters = gs.navGrid.sampleHeightAtWorldFx(seg.xFx, seg.zFx) / FX_ONE;
  assert.ok(riverbedMeters < -0.5, `riverbed should be submerged (${riverbedMeters}m)`);

  const bDefs = dataRegistry.getBuildings().buildings;
  const segRenderObj = {
    id: seg.id,
    type: seg.type,
    team: seg.team,
    x: seg.xFx / FX_ONE,
    z: seg.zFx / FX_ONE,
    facingDir: seg.facingDir,
    footprintRadiusMeters: seg.footprintRadiusMeters,
    stretchLengthMeters: seg.stretchLengthMeters,
    walkableDeck: true,
    deckHeightMeters: seg.deckHeightMeters || 1.6,
    isCompleted: true,
    hp: seg.hp
  };
  const renderBaseY = resolveBuildingRenderBaseY(segRenderObj, bDefs[seg.type], 4096);
  const renderDeckY = renderBaseY + (segRenderObj.deckHeightMeters || 1.6);
  const dyn = sampleDynamicStructureSurfaceAt(segRenderObj.x, segRenderObj.z, [segRenderObj], bDefs, 4096);
  const simDeckY = gs.navGrid.sampleEffectiveHeightAtWorldFx(seg.xFx, seg.zFx, 'ground') / FX_ONE;

  assert.ok(renderBaseY >= 0, `bridge base Y (${renderBaseY}) must sit at bank height, not riverbed (${riverbedMeters})`);
  assert.ok(Math.abs(renderDeckY - simDeckY) < 0.05, `render deck (${renderDeckY}) must match sim deck (${simDeckY})`);
  assert.ok(dyn?.onDeck && Math.abs(dyn.deckSurfaceY - simDeckY) < 0.05);

  // Every point along a bridge tile stays at elevated deck height, never underwater riverbed
  const cav = gs.spawnCompany({
    team: 1,
    unitType: 'cavalry',
    spawnMetersX: 1800,
    spawnMetersZ: (riverZCenter / FX_ONE) + 34,
    facingDir: 0,
    count: 4
  });
  gs.processCommands([
    {
      type: CommandTypes.MOVE_COMPANIES,
      payload: {
        team: 1,
        companyIds: [cav.id],
        dragStartXFx: midXFx,
        dragStartZFx: (riverZCenter - 34 * FX_ONE) | 0,
        dragEndXFx: midXFx,
        dragEndZFx: (riverZCenter - 34 * FX_ONE) | 0
      }
    }
  ]);

  let minYOverRiver = Infinity;
  let sawMidRiver = false;
  for (let t = 0; t < 360; t++) {
    gs.stepTick();
    for (const id of cav.memberIds) {
      const e = gs.entities.get(id);
      if (e && Math.abs(e.z - riverZCenter) < 12 * FX_ONE) {
        sawMidRiver = true;
        minYOverRiver = Math.min(minYOverRiver, e.y / FX_ONE);
      }
    }
  }
  assert.equal(sawMidRiver, true, 'cavalry should traverse mid-river across bridge');
  assert.ok(minYOverRiver >= 1.4, `units over river on bridge must remain on elevated deck (minY=${minYOverRiver})`);
  for (const id of cav.memberIds) {
    assert.ok(gs.entities.get(id).z < riverZCenter - 20 * FX_ONE, 'cavalry should reach north bank over bridge');
  }
  resetAll();
});


