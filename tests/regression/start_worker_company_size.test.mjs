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


function startCounts(stat) {
  resetAll();
  const us = dataRegistry.getUnitStats();
  us.units.kat_builder = { ...us.units.worker, id: 'kat_builder', name: 'Kat Builder', race: 'testrace', ...stat };
  const uv = dataRegistry.getUnitsVisuals();
  uv.units.kat_builder = { ...JSON.parse(JSON.stringify(uv.units.worker)), id: 'kat_builder', race: 'testrace' };
  const r0 = dataRegistry.saveUnits({ stats: us, visuals: uv });
  assert.equal(r0.ok, true, JSON.stringify(r0).slice(0, 400));
  const gs = new GameState({
    ...engineConfig,
    simSnapshot: dataRegistry.getSimSnapshot(),
    matchSetup: {
      useMatchSetup: true,
      participants: [
        { team: 1, x: 2048, z: 1660, facingDir: 256, role: 'player', controller: 'player', race: 'testrace', slotIndex: 0 },
        { team: 2, x: 2048, z: 2420, facingDir: 768, role: 'ai_enemy', controller: 'ai', race: 'human', slotIndex: 1 }
      ]
    }
  });
  const byType = {};
  for (const e of gs.entities.values()) if (e.team === 1) byType[e.unitType] = (byType[e.unitType] || 0) + 1;
  return { byType, companies: Array.from(gs.companies.values()).filter((c) => c.team === 1).length };
}

test('start: the race worker company spawns with the configured squad size', () => {
  for (const stat of [{ isWorker: true, squadSize: 5 }, { isWorker: false, buildTraits: ['builder'], squadSize: 5 }, { isWorker: true, squadSize: 8 }]) {
    const r = startCounts(stat);
    assert.deepEqual(Object.keys(r.byType), ['kat_builder'], JSON.stringify(stat));
    assert.equal(r.byType.kat_builder, r.companies * stat.squadSize, `${JSON.stringify(stat)} -> ${JSON.stringify(r)}`);
  }
});
