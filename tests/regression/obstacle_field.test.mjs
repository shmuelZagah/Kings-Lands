import test from 'node:test';
import assert from 'node:assert/strict';
import { FX_ONE } from '../../src/core/fx.js';
import { footprintsFromColliders, footprintBlocksFx, pushOutOfFootprintFx, nearestOnFootprintFx, buildMapObstacleField } from '../../src/sim/nav/obstacleField.js';
import { newCollider } from '../../src/data/colliders.js';

const m = (v) => Math.round(v * FX_ONE);
const place = { xFx: m(100), zFx: m(100), yawIdx: 0, scale: 1, baseYFx: 0 };
const box = (pos, size) => newCollider('box', { pos, size });

test('gate: gap stays free, pillars push out, lintel ignored', () => {
  const left = box([-3, 1.5, 0], [1, 3, 1]);
  const right = box([3, 1.5, 0], [1, 3, 1]);
  const lintel = box([0, 4, 0], [7, 1, 1]);
  const fps = footprintsFromColliders([left, right, lintel], place);
  const blocking = fps.filter((f) => footprintBlocksFx(f, 0));
  assert.equal(blocking.length, 2, 'lintel (y 3.5..4.5) is above the 2 m body');
  // centre of the gap is clear
  for (const f of blocking) assert.equal(pushOutOfFootprintFx(f, m(100), m(100), 600), null);
  // inside the left pillar gets pushed out of it
  const r = pushOutOfFootprintFx(blocking[0], m(97), m(100), 600);
  assert.ok(r);
  assert.ok(Math.abs(r.xFx - m(97)) > 0);
});

test('determinism + rotated box + hovering box', () => {
  const c = box([0, 2.5, 0], [4, 1, 1]); // y 2..3 -> just above body => no block
  const hover = box([0, 1.5, 0], [4, 1, 1]); // y 1..2 -> blocks
  const a = footprintsFromColliders([c, hover], { ...place, yawIdx: 256 });
  const b = footprintsFromColliders([c, hover], { ...place, yawIdx: 256 });
  assert.deepEqual(a, b);
  assert.equal(footprintBlocksFx(a[0], 0), false);
  assert.equal(footprintBlocksFx(a[1], 0), true);
  // quarter turn: the long axis now runs along z
  assert.equal(pushOutOfFootprintFx(a[1], m(100), m(101.5), 100) !== null, true);
  assert.equal(pushOutOfFootprintFx(a[1], m(101.5), m(100), 100), null);
});

test('map field only holds props whose type has hitboxes', () => {
  const f = buildMapObstacleField({ decorativeProps: [{ propType: 'gate', x: 10, z: 10 }, { propType: 'tree', x: 20, z: 20 }], propColliders: { gate: [box([0, 1, 0], [2, 2, 2])] } }, () => 0);
  assert.equal(f.count, 1);
  assert.equal(f.near(m(10), m(10)).length > 0, true);
  assert.equal(f.near(m(500), m(500)).length, 0);
});
