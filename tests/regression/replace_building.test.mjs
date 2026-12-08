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

const engineConfig = JSON.parse(
  fs.readFileSync(new URL('../../src/data/shared/engineConfig.json', import.meta.url), 'utf8')
);

function resetAll() {
  globalThis.localStorage.clear();
  dataRegistry.resetToDefaults();
}

function fillTeamResources(gs, team = 1, amount = 50000) {
  const l = gs.economySystem.getTeamLedger(team);
  l.coins = l.wood = l.stone = l.iron = amount;
}

test('replace building: a building-kind partial replaces its base (listed in partialBases), needs min base level, refuses span anchors', () => {
  resetAll();
  const b = dataRegistry.getBuildings();
  b.buildings.guard_tower.partialBases = [...(b.buildings.guard_tower.partialBases || []), 'wall_tower'];
  assert.equal(dataRegistry.saveBuildings(b).ok, true);
  const ls = dataRegistry.getLinearStructures();
  ls.types.wall_tower.buildingDef.minBaseLevel = 2;
  assert.equal(dataRegistry.saveLinearStructures(ls).ok, true);

  const gs = new GameState({ ...engineConfig, simSnapshot: dataRegistry.getSimSnapshot() });
  fillTeamResources(gs, 1);
  const cs = gs.constructionSystem;
  const host = cs.createBuilding({ type: 'guard_tower', team: 1, xFx: 2000 * FX_ONE, zFx: 1800 * FX_ONE, instantComplete: true, gameState: gs });
  assert.ok(host);
  const has = (type) => Array.from(cs.buildings.values()).some((x) => x.type === type && !x.isDestroyed);

  assert.equal(cs.replaceBuilding({ team: 1, hostBuildingId: host.id, partialId: 'wall_tower', instantComplete: true, gameState: gs }), null, 'base level 1 < min 2');
  assert.equal(has('guard_tower'), true);
  host.level = 2;
  assert.equal(cs.replaceBuilding({ team: 1, hostBuildingId: host.id, partialId: 'wall_gate', instantComplete: true, gameState: gs }), null, 'not listed in partialBases');
  const nb = cs.replaceBuilding({ team: 1, hostBuildingId: host.id, partialId: 'wall_tower', instantComplete: true, gameState: gs });
  assert.ok(nb, 'level 2 base can be replaced');
  assert.equal(has('guard_tower'), false, 'base is gone');
  assert.equal(nb.type, 'wall_tower');
  assert.equal(nb.xFx, 2000 * FX_ONE);
});
