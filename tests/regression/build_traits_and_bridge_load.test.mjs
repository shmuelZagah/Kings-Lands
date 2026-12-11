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
import { pickBuilders } from '../../src/sim/builderTraits.js';
import { resolveUnitTypeAbilities } from '../../src/data/raceRuntimeRules.js';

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

test('build requirements: only companies whose unit has every required trait can build, and the sim enforces it', () => {
  resetAll();
  const bData = dataRegistry.getBuildings();
  assert.ok(bData.buildTraits.some((t) => t.id === 'builder'), 'global trait list ships with "builder"');
  const stats = dataRegistry.getUnitStats().units;
  const visuals = dataRegistry.getCombinedVisuals();
  const wt = dataRegistry.getWeaponTypesData();
  assert.equal(stats.worker.buildTraits, undefined, 'legacy uStat.buildTraits migrated onto weapon features');
  assert.deepEqual(resolveUnitTypeAbilities('worker', stats, visuals, 0, wt).buildTraits, ['builder']);
  assert.deepEqual(resolveUnitTypeAbilities('swordsman', stats, visuals, 0, wt).buildTraits, [], 'fighters have no build traits');

  // a building that needs "builder" (and nothing else the team lacks)
  const gs = new GameState({ ...engineConfig, simSnapshot: dataRegistry.getSimSnapshot() });
  fillTeamResources(gs, 1);
  const defs = gs.constructionSystem.buildingDefs;
  const targetId = Object.keys(defs).find(
    (id) => !defs[id].structurePiece && Array.isArray(defs[id].buildRequirements) && defs[id].buildRequirements.includes('builder') && !(defs[id].requires || []).length
  );
  assert.ok(targetId, 'some free building requires the builder trait');

  const worker = gs.spawnCompany({ team: 1, unitType: 'worker', spawnMetersX: 1900, spawnMetersZ: 1800, facingDir: 0, count: 2 });
  const fighter = gs.spawnCompany({ team: 1, unitType: 'swordsman', spawnMetersX: 1906, spawnMetersZ: 1800, facingDir: 0, count: 2 });
  const count = () => Array.from(gs.constructionSystem.buildings.values()).filter((b) => b.type === targetId).length;
  const before = count();

  gs.processCommands([{ type: CommandTypes.PLACE_BUILDING, payload: { team: 1, buildingType: targetId, xFx: 1950 * FX_ONE, zFx: 1820 * FX_ONE, workerCompanyIds: [fighter.id] } }]);
  assert.equal(count(), before, 'a swordsman squad cannot start a building that needs the builder trait');

  gs.processCommands([{ type: CommandTypes.PLACE_BUILDING, payload: { team: 1, buildingType: targetId, xFx: 1950 * FX_ONE, zFx: 1820 * FX_ONE, workerCompanyIds: [worker.id] } }]);
  assert.equal(count(), before + 1, 'workers can');

  // auto-pick chooses only companies that qualify
  const pick = pickBuilders(gs, 1, [], ['builder'], true);
  assert.ok(pick.includes(worker.id) && !pick.includes(fighter.id));
  assert.equal(pickBuilders(gs, 1, [fighter.id], ['builder'], false), null, 'requested but none allowed -> refused');
  assert.equal(pickBuilders(gs, 1, [fighter.id], [], false), null, 'fighter without Build weapon cannot build even with no trait requirement');
  assert.deepEqual(pickBuilders(gs, 1, [worker.id], [], false), [worker.id], 'Build-weapon unit can build when no extra traits are required');
});

test('bridge weight limit: units heavier than maxUnitMass cannot plan a route over the bridge', () => {
  resetAll();
  const ls = dataRegistry.getLinearStructures();
  ls.types.stone_bridge.maxUnitMass = 200;
  assert.equal(dataRegistry.saveLinearStructures(ls).ok, true);
  const gs = new GameState({ ...engineConfig, simSnapshot: dataRegistry.getSimSnapshot() });
  fillTeamResources(gs, 1);

  const riverZ = 1764 * FX_ONE;
  const midXFx = 2048 * FX_ONE;
  for (let tz = 439; tz <= 443; tz++) {
    for (let tx = 490; tx <= 534; tx++) {
      const idx = gs.navGrid.getTileIndex(tx, tz);
      gs.navGrid.tiles[idx] = NavTileType.BLOCKED;
      gs.navGrid._baseTiles[idx] = NavTileType.BLOCKED;
    }
  }
  const mk = (dz) => gs.constructionSystem.createBuilding({ type: 'bridge_pillar', team: 1, xFx: midXFx, zFx: (riverZ + dz * FX_ONE) | 0, instantComplete: true, gameState: gs });
  const pS = mk(14);
  const pN = mk(-14);
  const res = gs.constructionSystem.placeLinearStructure({
    typeId: 'stone_bridge', team: 1, startXFx: pS.xFx, startZFx: pS.zFx, endXFx: pN.xFx, endZFx: pN.zFx,
    startAnchorBuildingId: pS.id, endAnchorBuildingId: pN.id, instantComplete: true, gameState: gs
  });
  assert.equal(res.ok, true, res.reason);
  assert.equal(res.span.walkable.maxUnitMass, 200);

  const deckIdx = gs.navGrid.getTileIndex(gs.navGrid.worldFxToTileX(midXFx), gs.navGrid.worldFxToTileZ(riverZ));
  assert.equal(gs.navGrid.tiles[deckIdx], NavTileType.BRIDGE);
  assert.equal(gs.navGrid.bridgeMassLimit[deckIdx], 200);

  const sz = (riverZ + 22 * FX_ONE) | 0;
  const gz = (riverZ - 22 * FX_ONE) | 0;
  const crosses = (mass) => {
    const wps = gs.astar.findPath(midXFx, sz, midXFx, gz, { mass, radiusFx: 700, maxIterations: 40000 }) || [];
    // "uses the bridge" = a waypoint lies on the deck itself (the river is wide, so others walk around its ends)
    return wps.some((w) => Math.abs((w.zFx | 0) - riverZ) < 4 * FX_ONE && Math.abs((w.xFx | 0) - midXFx) < 12 * FX_ONE);
  };
  assert.equal(crosses(90), true, 'a swordsman (mass 90) takes the bridge');
  assert.equal(crosses(380), false, 'a ballista (mass 380) does not use the bridge');
  assert.equal(crosses(0), true, 'unknown mass = unrestricted');

});
