import test from 'node:test';
import assert from 'node:assert/strict';
import { colliderWorldFootprint } from '../../src/data/colliders.js';
import { footprintFromCollider } from '../../src/sim/nav/obstacleField.js';
import { placedObjectsMethods } from '../../src/tools/map_editor/placedObjectsPanel.js';

const box = { shape: 'box', pos: [0, 0, 0], size: [2, 2, 2], rotY: 0 };

test('hitbox stretches along one axis only (data footprint)', () => {
  const fp = colliderWorldFootprint(box, { x: 0, z: 0, scale: 1, scaleXYZ: [1, 1, 3] });
  assert.equal(fp.hx, 1);
  assert.equal(fp.hz, 3);
  assert.equal(colliderWorldFootprint(box, { scale: 2, scaleXYZ: [1, 2, 1] }).maxY - colliderWorldFootprint(box, { scale: 2, scaleXYZ: [1, 2, 1] }).minY, 8);
});

test('hitbox stretches along one axis only (sim footprint, fixed point)', () => {
  const fp = footprintFromCollider(box, { xFx: 0, zFx: 0, yawIdx: 0, scale: 1, scaleXYZ: [1, 1, 3], baseYFx: 0 });
  assert.equal(fp.hxFx, 1024);
  assert.equal(fp.hzFx, 3072);
  const plain = footprintFromCollider(box, { xFx: 0, zFx: 0, yawIdx: 0, scale: 2, baseYFx: 0 });
  assert.equal(plain.hxFx, 2048);
});

test('add-to-all-axes adds the number to each axis separately', () => {
  const d = { scale: 1, scaleXYZ: [1, 2, 1] };       // axes 1 / 2 / 1 ... use x=0.5,y=1.5,z=1
  const m = placedObjectsMethods;
  const o = { scale: 1 };
  m._growAllAxes(o, [0.5, 1.5, 1], 1);
  assert.deepEqual([o.scale, o.scaleXYZ], [1, [1.5, 2.5, 2]]);
  const u = { scale: 1 };
  m._growAllAxes(u, [1, 1, 1], 1);
  assert.equal(u.scale, 2);
  assert.equal(u.scaleXYZ, undefined);
  assert.ok(d);
});
