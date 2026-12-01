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

import { footprintBlocksAtFx, verticalSpanAtFx } from '../../src/sim/nav/obstacleField.js';
import { UnitCollisionSystem } from '../../src/sim/systems/unitCollisionSystem.js';

test('tilted box (ramp): blocks only where its surface is at body height', () => {
  // 10 m long, 0.2 m thick plank leaning 45 degrees about z: one end on the ground, the other high up
  const ramp = newCollider('box', { pos: [0, 3, 0], size: [10, 0.2, 2], rotZ: Math.PI / 4 });
  const [fp] = footprintsFromColliders([ramp], place);
  assert.equal(fp.tilt, true);
  const span = (dx) => verticalSpanAtFx(fp, m(100 + dx), m(100));
  assert.ok(span(0), 'middle of the plank exists');
  assert.equal(span(8), null, 'beyond the plank nothing');
  // at its low end (x ~ -3): height ~0 -> blocks a body on the ground; at its high end (x ~ +3): ~6 m -> a body walks under it
  const low = footprintBlocksAtFx(fp, m(97), m(100), 0);
  const high = footprintBlocksAtFx(fp, m(103), m(100), 0);
  assert.equal(low !== high, true);
  const hi = pushOutOfFootprintFx(fp, m(100), m(100), 600);
  assert.ok(hi === null || typeof hi.xFx === 'number');
});

test('steering: a gap between two walls is taken through its middle', () => {
  const grid = {
    obstacles: (() => { const f = buildMapObstacleField({ decorativeProps: [{ propType: 'w', x: 100, z: 97 }, { propType: 'w', x: 100, z: 103.4 }], propColliders: { w: [box([0, 1, 0], [6, 2, 2])] } }, () => 0); return f; })(),
    sampleHeightAtWorldFx: () => 0
  };
  const sys = new UnitCollisionSystem(null, grid, () => ({ radiusFx: 600 }));
  // walking +x slightly off centre (z = 99.6): steering must pull towards z = 100.2
  const out = sys.computeBuildingAvoidanceSteerFx(m(92), m(99.6), m(2), FX_ONE, 0, m(30), new Map(), []);
  assert.ok(out.vzFx > 0, 'pulled towards the middle of the gap');
});

test('placed object lying on its side: hitbox follows the placement tilt', () => {
  const pillar = box([0, 2, 0], [1, 4, 1]);   // standing 4 m pillar
  const upright = footprintsFromColliders([pillar], place)[0];
  const fallen = footprintsFromColliders([pillar], { ...place, rotZ: Math.PI / 2 })[0];   // tipped over onto the x axis
  assert.equal(fallen.tilt, true);
  assert.equal(pushOutOfFootprintFx(upright, m(103), m(100), 100), null, 'upright: nothing 3 m to the side');
  assert.equal(footprintBlocksAtFx(fallen, m(98), m(100), 0), true);
  assert.ok(pushOutOfFootprintFx(fallen, m(98), m(100), 100), 'fallen: it now lies along x (96..100)');
  assert.equal(pushOutOfFootprintFx(fallen, m(103), m(100), 100), null);
  const span = verticalSpanAtFx(fallen, m(98), m(100));
  assert.ok(span && span[1] - span[0] < 1.2 * FX_ONE, 'and is only about 1 m thick there');
});

import { CameraHitboxGuard } from '../../src/render/cameraHitboxGuard.js';
test('camera guard: stops at a hitbox and restores the last clear state', () => {
  const g = new CameraHitboxGuard(4096);
  g._field = buildMapObstacleField({ decorativeProps: [{ propType: 'tower', x: 100, z: 100 }], propColliders: { tower: [box([0, 10, 0], [6, 20, 6])] } }, () => 0);
  g._mapField = () => g._field;
  assert.equal(g.isInsideHitbox(100, 5, 100, []), true);
  assert.equal(g.isInsideHitbox(100, 30, 100, []), false, 'above the tower is free');
  assert.equal(g.isInsideHitbox(120, 5, 100, []), false);
  assert.equal(g.isInsideHitbox(106, 5, 100, [], 6), true, 'safety distance: 3 m wall + 6 m clear');
  assert.equal(g.isInsideHitbox(112, 5, 100, [], 6), false);
  const V = (x, y, z) => ({ x, y, z, copy(o) { this.x = o.x; this.y = o.y; this.z = o.z; }, clone() { return V(this.x, this.y, this.z); } });
  const ctl = { camera: { near: 4.5, position: V(120, 5, 100) }, target: V(0, 0, 0), desiredTarget: V(0, 0, 0), distance: 40, desiredDistance: 50, yawRad: 0, desiredYawRad: 0, pitchRad: 1, desiredPitchRad: 1, _applyCameraTransform() {} };
  g.apply(ctl, []);                           // clear: remembered
  ctl.camera.position = V(100, 5, 100); ctl.target = V(50, 0, 0); ctl.desiredDistance = 10;
  g.apply(ctl, []);                           // inside: put back
  assert.equal(ctl.target.x, 0);
  assert.equal(ctl.distance, 40);
  assert.equal(ctl.desiredDistance, 40, 'wanted = current, so the zoom does not keep pulling the camera into the box');
});
