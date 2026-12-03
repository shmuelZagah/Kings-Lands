import test from 'node:test';
import assert from 'node:assert/strict';
import { FX_ONE } from '../../src/core/fx.js';
import { NavGrid } from '../../src/sim/nav/grid.js';
import { AStar } from '../../src/sim/nav/astar.js';
import { buildMapObstacleField, buildGroundBlockMask, pushOutOfFootprintFx } from '../../src/sim/nav/obstacleField.js';
import { newCollider } from '../../src/data/colliders.js';

const m = (v) => Math.round(v * FX_ONE);
const C = 2048;

/** Flat test world with box walls given as [centerX, centerZ, sizeX, sizeZ] (3 m tall). */
function worldWith(walls) {
  const grid = new NavGrid({});
  grid.heightCacheFx.fill(0);
  const table = {};
  const props = [];
  walls.forEach(([x, z, sx, sz], i) => {
    table[`w${i}`] = [newCollider('box', { pos: [0, 1.5, 0], size: [sx, 3, sz] })];
    props.push({ propType: `w${i}`, x, z });
  });
  grid.obstacles = buildMapObstacleField({ decorativeProps: props, propColliders: table }, () => 0);
  const g = buildGroundBlockMask(grid.obstacles, grid);
  grid.groundBlock = g ? g.tiles : null;
  grid.edgeBlock = g ? g.edges : null;
  return grid;
}
const tileOf = (grid, x, z) => [grid.worldFxToTileX(m(x)), grid.worldFxToTileZ(m(z))];
const touchesWall = (grid, path, sx, sz) => {
  let px = sx, pz = sz;
  for (const w of path) {
    const n = Math.ceil(Math.hypot(w.xFx - px, w.zFx - pz) / (FX_ONE / 4)) || 1;
    for (let k = 0; k <= n; k++) {
      const x = px + Math.round(((w.xFx - px) * k) / n), z = pz + Math.round(((w.zFx - pz) * k) / n);
      for (const fp of grid.obstacles.list) if (pushOutOfFootprintFx(fp, x, z, 20) !== null) return true;
    }
    px = w.xFx; pz = w.zFx;
  }
  return false;
};

test('yard: walls cut the steps across them, the gap stays open, terrain untouched', () => {
  const grid = worldWith([[C, C - 20, 40, 1], [C - 20, C, 1, 40], [C + 20, C, 1, 40], [C - 12, C + 20, 16, 1], [C + 12, C + 20, 16, 1]]);
  assert.ok(grid.groundBlock);
  const ok = (x, z) => grid.isPathWalkable(...tileOf(grid, x, z));
  assert.equal(ok(C, C), true, 'yard floor');
  assert.equal(ok(C, C + 20), true, 'gap');
  assert.equal(grid.isWalkable(...tileOf(grid, C, C - 20)), true, 'terrain itself is untouched');
});

test('a unit inside the yard plans a route out through the gap, never through a wall', () => {
  const grid = worldWith([[C, C - 20, 40, 1], [C - 20, C, 1, 40], [C + 20, C, 1, 40], [C - 12, C + 20, 16, 1], [C + 12, C + 20, 16, 1]]);
  const path = new AStar(grid).findPath(m(C), m(C), m(C), m(C - 40), {});
  assert.ok(path.length > 1 && !path.unreachable);
  assert.ok(path.some((p) => p.zFx > m(C + 15)), 'goes down through the gap first');
  assert.equal(touchesWall(grid, path, m(C), m(C)), false);
});

test('a thin wall between two free tile centres still blocks the route', () => {
  // a long wall across the way; start and goal on opposite sides, the only way round is far
  const grid = worldWith([[C, C, 1, 120]]);
  const path = new AStar(grid).findPath(m(C - 10), m(C), m(C + 10), m(C), {});
  assert.equal(touchesWall(grid, path, m(C - 10), m(C)), false, 'route goes round the wall');
  assert.ok(path.length > 3);
});

test('passage width: a footman fits a 6 m lane, a troll-sized body does not', () => {
  const grid = worldWith([[C - 3.5, C, 1, 300], [C + 3.5, C, 1, 300]]);   // 6 m between the wall faces
  const a = new AStar(grid);
  const small = a.findPath(m(C), m(C - 100), m(C), m(C + 100), { radiusFx: m(0.4) + 205 });
  assert.equal(Boolean(small.unreachable), false);
  assert.equal(touchesWall(grid, small, m(C), m(C - 100)), false);
  // a body far too wide for the lane, starting outside, is sent to the nearest spot it fits, not into the lane
  const big = a.findPath(m(C - 20), m(C), m(C), m(C), { radiusFx: m(3.2) });
  const end = big[big.length - 1];
  assert.ok(Math.abs(end.xFx / FX_ONE - C) > 3.5, 'does not end inside the lane');
});

test('unreachable goal inside a closed room: route ends at a reachable spot and says so', () => {
  const grid = worldWith([[C, C - 10, 20, 1], [C, C + 10, 20, 1], [C - 10, C, 1, 20], [C + 10, C, 1, 20]]);
  const path = new AStar(grid).findPath(m(C - 60), m(C), m(C), m(C), {});
  assert.equal(path.unreachable, true);
  const end = path[path.length - 1];
  assert.equal(grid.isPathWalkable(grid.worldFxToTileX(end.xFx), grid.worldFxToTileZ(end.zFx)), true);
});

test('no hitboxes: nothing changes', () => {
  const grid = new NavGrid({});
  assert.equal(grid.groundBlock, null);
  assert.equal(grid.isPathWalkable(100, 100), grid.isWalkable(100, 100));
  assert.equal(grid.canStep(100, 100, 1, 0), true);
});
