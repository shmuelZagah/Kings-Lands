import test from 'node:test';
import assert from 'node:assert/strict';

if (typeof globalThis.localStorage === 'undefined') {
  const m = new Map();
  globalThis.localStorage = {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    clear: () => m.clear(),
    key: (i) => [...m.keys()][i] ?? null,
    get length() { return m.size; }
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
  globalThis.document = {
    addEventListener() {},
    removeEventListener() {},
    visibilityState: 'visible',
    createElement: () => ({
      style: {},
      getContext: () => new Proxy({}, { get: () => () => ({ addColorStop() {} }) })
    })
  };
}

import { dataRegistry } from '../../src/data/dataRegistry.js';
import { GameState } from '../../src/sim/gameState.js';
import { setSimDataSource } from '../../src/sim/simConfig.js';
import { FX_ONE } from '../../src/core/fx.js';

const engineConfig = dataRegistry.getEngineConfig();
setSimDataSource(() => dataRegistry.getSimView());

const EXPECTED_BASELINE = {
  citadel: {
    level: 1,
    totalDamage: 1020,
    damageByTick: [[0, 102], [15, 102], [32, 102], [46, 102], [61, 102], [74, 102], [90, 102], [109, 102], [122, 102], [141, 102]],
    shots: [
      { tick: 1, kind: 'TOWER_SHOT', fromXFx: 1894400, fromYFx: 11814, fromZFx: 1792000, toXFx: 1895424, toYFx: 1574, toZFx: 1806336, isBallista: false, extraArrows: 2 },
      { tick: 16, kind: 'TOWER_SHOT', fromXFx: 1894400, fromYFx: 11814, fromZFx: 1792000, toXFx: 1895424, toYFx: 1574, toZFx: 1806336, isBallista: false, extraArrows: 2 },
      { tick: 33, kind: 'TOWER_SHOT', fromXFx: 1894400, fromYFx: 11814, fromZFx: 1792000, toXFx: 1895424, toYFx: 1574, toZFx: 1806336, isBallista: false, extraArrows: 2 },
      { tick: 47, kind: 'TOWER_SHOT', fromXFx: 1894400, fromYFx: 11814, fromZFx: 1792000, toXFx: 1895424, toYFx: 1574, toZFx: 1806336, isBallista: false, extraArrows: 2 },
      { tick: 62, kind: 'TOWER_SHOT', fromXFx: 1894400, fromYFx: 11814, fromZFx: 1792000, toXFx: 1895424, toYFx: 1574, toZFx: 1806336, isBallista: false, extraArrows: 2 },
      { tick: 75, kind: 'TOWER_SHOT', fromXFx: 1894400, fromYFx: 11814, fromZFx: 1792000, toXFx: 1895424, toYFx: 1574, toZFx: 1806336, isBallista: false, extraArrows: 2 },
      { tick: 91, kind: 'TOWER_SHOT', fromXFx: 1894400, fromYFx: 11814, fromZFx: 1792000, toXFx: 1895424, toYFx: 1574, toZFx: 1806336, isBallista: false, extraArrows: 2 },
      { tick: 110, kind: 'TOWER_SHOT', fromXFx: 1894400, fromYFx: 11814, fromZFx: 1792000, toXFx: 1895424, toYFx: 1574, toZFx: 1806336, isBallista: false, extraArrows: 2 },
      { tick: 123, kind: 'TOWER_SHOT', fromXFx: 1894400, fromYFx: 11814, fromZFx: 1792000, toXFx: 1895424, toYFx: 1574, toZFx: 1806336, isBallista: false, extraArrows: 2 },
      { tick: 142, kind: 'TOWER_SHOT', fromXFx: 1894400, fromYFx: 11814, fromZFx: 1792000, toXFx: 1895424, toYFx: 1574, toZFx: 1806336, isBallista: false, extraArrows: 2 }
    ]
  },
  watchtower: {
    level: 1,
    totalDamage: 32,
    damageByTick: [[0, 8], [49, 8], [95, 8], [140, 8]],
    shots: [
      { tick: 1, kind: 'TOWER_SHOT', fromXFx: 1894400, fromYFx: 8947, fromZFx: 1792307, toXFx: 1895424, toYFx: 1574, toZFx: 1806336, isBallista: false, extraArrows: 0 },
      { tick: 50, kind: 'TOWER_SHOT', fromXFx: 1894400, fromYFx: 8947, fromZFx: 1792307, toXFx: 1895424, toYFx: 1574, toZFx: 1806336, isBallista: false, extraArrows: 0 },
      { tick: 96, kind: 'TOWER_SHOT', fromXFx: 1894400, fromYFx: 8947, fromZFx: 1792307, toXFx: 1895424, toYFx: 1574, toZFx: 1806336, isBallista: false, extraArrows: 0 },
      { tick: 141, kind: 'TOWER_SHOT', fromXFx: 1894400, fromYFx: 8947, fromZFx: 1792307, toXFx: 1895424, toYFx: 1574, toZFx: 1806336, isBallista: false, extraArrows: 0 }
    ]
  },
  ballista_tower: {
    level: 1,
    totalDamage: 54,
    damageByTick: [[0, 18], [62, 18], [120, 18]],
    shots: [
      { tick: 1, kind: 'TOWER_SHOT', fromXFx: 1894400, fromYFx: 9254, fromZFx: 1792666, toXFx: 1895424, toYFx: 1574, toZFx: 1806336, isBallista: true, extraArrows: 0 },
      { tick: 63, kind: 'TOWER_SHOT', fromXFx: 1894400, fromYFx: 9254, fromZFx: 1792666, toXFx: 1895424, toYFx: 1574, toZFx: 1806336, isBallista: true, extraArrows: 0 },
      { tick: 121, kind: 'TOWER_SHOT', fromXFx: 1894400, fromYFx: 9254, fromZFx: 1792666, toXFx: 1895424, toYFx: 1574, toZFx: 1806336, isBallista: true, extraArrows: 0 }
    ]
  },
  gathering_camp: {
    level: 3,
    totalDamage: 30,
    damageByTick: [[0, 10], [53, 10], [103, 10]],
    shots: [
      { tick: 1, kind: 'TOWER_SHOT', fromXFx: 1895219, fromYFx: 8230, fromZFx: 1791386, toXFx: 1895424, toYFx: 1574, toZFx: 1806336, isBallista: false, extraArrows: 0 },
      { tick: 54, kind: 'TOWER_SHOT', fromXFx: 1895219, fromYFx: 8230, fromZFx: 1791386, toXFx: 1895424, toYFx: 1574, toZFx: 1806336, isBallista: false, extraArrows: 0 },
      { tick: 104, kind: 'TOWER_SHOT', fromXFx: 1895219, fromYFx: 8230, fromZFx: 1791386, toXFx: 1895424, toYFx: 1574, toZFx: 1806336, isBallista: false, extraArrows: 0 }
    ]
  },
  barracks: {
    level: 3,
    totalDamage: 30,
    damageByTick: [[0, 10], [53, 10], [103, 10]],
    shots: [
      { tick: 1, kind: 'TOWER_SHOT', fromXFx: 1895322, fromYFx: 8742, fromZFx: 1791181, toXFx: 1895424, toYFx: 1574, toZFx: 1806336, isBallista: false, extraArrows: 0 },
      { tick: 54, kind: 'TOWER_SHOT', fromXFx: 1895322, fromYFx: 8742, fromZFx: 1791181, toXFx: 1895424, toYFx: 1574, toZFx: 1806336, isBallista: false, extraArrows: 0 },
      { tick: 104, kind: 'TOWER_SHOT', fromXFx: 1895322, fromYFx: 8742, fromZFx: 1791181, toXFx: 1895424, toYFx: 1574, toZFx: 1806336, isBallista: false, extraArrows: 0 }
    ]
  },
  archery_range: {
    level: 3,
    totalDamage: 30,
    damageByTick: [[0, 10], [53, 10], [103, 10]],
    shots: [
      { tick: 1, kind: 'TOWER_SHOT', fromXFx: 1895322, fromYFx: 8742, fromZFx: 1791181, toXFx: 1895424, toYFx: 1574, toZFx: 1806336, isBallista: false, extraArrows: 0 },
      { tick: 54, kind: 'TOWER_SHOT', fromXFx: 1895322, fromYFx: 8742, fromZFx: 1791181, toXFx: 1895424, toYFx: 1574, toZFx: 1806336, isBallista: false, extraArrows: 0 },
      { tick: 104, kind: 'TOWER_SHOT', fromXFx: 1895322, fromYFx: 8742, fromZFx: 1791181, toXFx: 1895424, toYFx: 1574, toZFx: 1806336, isBallista: false, extraArrows: 0 }
    ]
  },
  stables: {
    level: 3,
    totalDamage: 30,
    damageByTick: [[0, 10], [53, 10], [103, 10]],
    shots: [
      { tick: 1, kind: 'TOWER_SHOT', fromXFx: 1895526, fromYFx: 8947, fromZFx: 1790976, toXFx: 1895424, toYFx: 1574, toZFx: 1806336, isBallista: false, extraArrows: 0 },
      { tick: 54, kind: 'TOWER_SHOT', fromXFx: 1895526, fromYFx: 8947, fromZFx: 1790976, toXFx: 1895424, toYFx: 1574, toZFx: 1806336, isBallista: false, extraArrows: 0 },
      { tick: 104, kind: 'TOWER_SHOT', fromXFx: 1895526, fromYFx: 8947, fromZFx: 1790976, toXFx: 1895424, toYFx: 1574, toZFx: 1806336, isBallista: false, extraArrows: 0 }
    ]
  },
  siege_works: {
    level: 3,
    totalDamage: 30,
    damageByTick: [[0, 10], [53, 10], [103, 10]],
    shots: [
      { tick: 1, kind: 'TOWER_SHOT', fromXFx: 1895424, fromYFx: 8947, fromZFx: 1791078, toXFx: 1895424, toYFx: 1574, toZFx: 1806336, isBallista: false, extraArrows: 0 },
      { tick: 54, kind: 'TOWER_SHOT', fromXFx: 1895424, fromYFx: 8947, fromZFx: 1791078, toXFx: 1895424, toYFx: 1574, toZFx: 1806336, isBallista: false, extraArrows: 0 },
      { tick: 104, kind: 'TOWER_SHOT', fromXFx: 1895424, fromYFx: 8947, fromZFx: 1791078, toXFx: 1895424, toYFx: 1574, toZFx: 1806336, isBallista: false, extraArrows: 0 }
    ]
  },
  blacksmith: {
    level: 3,
    totalDamage: 30,
    damageByTick: [[0, 10], [53, 10], [103, 10]],
    shots: [
      { tick: 1, kind: 'TOWER_SHOT', fromXFx: 1895219, fromYFx: 8332, fromZFx: 1791283, toXFx: 1895424, toYFx: 1574, toZFx: 1806336, isBallista: false, extraArrows: 0 },
      { tick: 54, kind: 'TOWER_SHOT', fromXFx: 1895219, fromYFx: 8332, fromZFx: 1791283, toXFx: 1895424, toYFx: 1574, toZFx: 1806336, isBallista: false, extraArrows: 0 },
      { tick: 104, kind: 'TOWER_SHOT', fromXFx: 1895219, fromYFx: 8332, fromZFx: 1791283, toXFx: 1895424, toYFx: 1574, toZFx: 1806336, isBallista: false, extraArrows: 0 }
    ]
  }
};

function runScenario(buildingType, level) {
  dataRegistry.resetToDefaults();
  const gs = new GameState({ ...engineConfig, simSnapshot: dataRegistry.getSimSnapshot() });
  gs.enemyAi.setMode('off');
  const b = gs.constructionSystem.createBuilding({
    type: buildingType,
    team: 1,
    xFx: 1850 * FX_ONE,
    zFx: 1750 * FX_ONE,
    instantComplete: true,
    bypassValidation: true,
    gameState: gs
  });
  const bDef = gs.constructionSystem.buildingDefs?.[buildingType];
  while ((b.level | 0) < level) {
    const prevLv = b.level | 0;
    gs.constructionSystem.productionSystem.levelUpBuilding(b, bDef);
    if ((b.level | 0) <= prevLv) {
      b.level = level;
      break;
    }
  }
  b.hp = b.maxHp;
  const comp = gs.spawnCompany({
    name: 'E',
    team: 2,
    unitType: 'swordsman',
    count: 5,
    spawnMetersX: 1850,
    spawnMetersZ: 1765,
    facingDir: 256,
    speedFx: 0,
    hp: 1000
  });
  const hpSum = () => comp.memberIds.reduce((s, id) => s + (gs.entities.get(id)?.hp || 0), 0);
  const startHp = hpSum();
  const damageByTick = [];
  const shots = [];
  let prevHp = startHp;
  for (let t = 0; t < 150; t++) {
    gs.stepTick([]);
    const curHp = hpSum();
    if (curHp < prevHp) {
      damageByTick.push([t, prevHp - curHp]);
      prevHp = curHp;
    }
    for (const ev of gs.pendingEvents || []) {
      if (ev.kind === 'TOWER_SHOT') shots.push(ev);
    }
  }
  return {
    level,
    totalDamage: startHp - prevHp,
    damageByTick,
    shots
  };
}

for (const [bType, expected] of Object.entries(EXPECTED_BASELINE)) {
  test(`legacy tower parity: ${bType} at level ${expected.level} deals identical damage & shots`, () => {
    const actual = runScenario(bType, expected.level);
    assert.deepEqual(actual, expected);
  });
}

for (const bType of ['gathering_camp', 'barracks', 'archery_range', 'stables', 'siege_works', 'blacksmith']) {
  test(`legacy tower parity: ${bType} does not shoot before level 3`, () => {
    for (const lv of [1, 2]) {
      const actual = runScenario(bType, lv);
      assert.equal(actual.totalDamage, 0);
      assert.equal(actual.shots.length, 0);
    }
  });
}

for (const bType of ['house', 'infirmary', 'banner_house']) {
  test(`legacy tower parity: non-shooting ${bType} never shoots`, () => {
    const actual = runScenario(bType, 3);
    assert.equal(actual.totalDamage, 0);
    assert.equal(actual.shots.length, 0);
  });
}
