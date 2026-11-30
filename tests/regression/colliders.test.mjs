import test from 'node:test';
import assert from 'node:assert/strict';
import {
  newCollider, normalizeColliders, colliderWorldFootprint, footprintBlocksBody, footprintContainsPoint,
  blockingFootprints, mirrorColliderX, hasColliders, MAX_COLLIDERS
} from '../../src/data/colliders.js';

test('normalizeColliders repairs bad data and never throws', () => {
  const out = normalizeColliders([{ shape: 'weird', size: [0, 'x', -3], pos: [1, 'a', 2] }, null, 7, { shape: 'circle', size: [4, 2, 99], id: 'a' }, { id: 'a' }]);
  assert.equal(out.length, 3);
  assert.equal(out[0].shape, 'box');
  assert.ok(out[0].size.every((n) => n >= 0.05));
  assert.deepEqual([out[0].pos[0], out[0].pos[2]], [1, 2]);
  assert.equal(out[1].size[2], 4, 'a circle keeps depth = diameter');
  assert.notEqual(out[1].id, out[2].id, 'duplicate ids are renamed');
  assert.deepEqual(normalizeColliders('nope'), []);
  assert.equal(normalizeColliders(new Array(100).fill({})).length, MAX_COLLIDERS);
});

test('world footprint follows position, yaw and scale of the placement', () => {
  const c = newCollider('box', { pos: [3, 1, 0], size: [2, 2, 4] });
  const fp = colliderWorldFootprint(c, { x: 100, z: 50, rotY: Math.PI / 2, scale: 2, baseY: 10 });
  assert.ok(Math.abs(fp.cx - 100) < 1e-9 && Math.abs(fp.cz - 44) < 1e-9, 'x offset 3 turned 90deg and doubled lands on -z');
  assert.deepEqual([fp.hx, fp.hz], [2, 4]);
  assert.deepEqual([fp.minY, fp.maxY], [10, 14]);
});

test('a lintel above head height never blocks, a pillar and a floating-just-above-slope box do', () => {
  const pillar = colliderWorldFootprint(newCollider('box', { pos: [0, 1.5, 0], size: [1, 3, 1] }), {});
  const lintel = colliderWorldFootprint(newCollider('box', { pos: [0, 4.5, 0], size: [6, 1, 1] }), {});
  const hover = colliderWorldFootprint(newCollider('box', { pos: [0, 1.4, 0], size: [1, 1, 1] }), {});   // 0.9 .. 1.9
  assert.equal(footprintBlocksBody(pillar, 0), true);
  assert.equal(footprintBlocksBody(lintel, 0), false);
  assert.equal(footprintBlocksBody(hover, 0), true, 'a box a little above the ground still overlaps the body');
  assert.equal(footprintBlocksBody(hover, 1.5), true);
  assert.equal(footprintBlocksBody(pillar, 3.5), false, 'a body standing on top of it is not blocked');
});

test('gate = two pillars + lintel: the middle is open', () => {
  const left = newCollider('box', { id: 'l', pos: [-3, 1.5, 0], size: [1, 3, 1] });
  const gate = [left, mirrorColliderX(left), newCollider('box', { id: 'top', pos: [0, 4.5, 0], size: [8, 1, 1] })];
  const fps = blockingFootprints(gate, { x: 0, z: 0 }, 0);
  assert.equal(fps.length, 2);
  assert.equal(fps.some((f) => footprintContainsPoint(f, 0, 0, 0.5)), false, 'walking through the gap');
  assert.equal(fps.some((f) => footprintContainsPoint(f, 3, 0, 0.3)), true, 'hitting the right pillar');
  assert.equal(fps.some((f) => footprintContainsPoint(f, -3.4, 0.2, 0.3)), true, 'and the left one (mirrored)');
});

test('rotated box containment and circle containment', () => {
  const box = colliderWorldFootprint(newCollider('box', { size: [10, 2, 2], rotY: Math.PI / 2, pos: [0, 1, 0] }), {});
  assert.equal(footprintContainsPoint(box, 0, 4, 0), true, 'long axis now points along z');
  assert.equal(footprintContainsPoint(box, 4, 0, 0), false);
  const circle = colliderWorldFootprint(newCollider('circle', { size: [4, 2, 4], pos: [0, 1, 0] }), {});
  assert.equal(footprintContainsPoint(circle, 1.9, 0, 0), true);
  assert.equal(footprintContainsPoint(circle, 2.5, 0, 0.4), false);
  assert.equal(footprintContainsPoint(circle, 2.5, 0, 0.6), true);
});

test('hasColliders ignores disabled ones', () => {
  assert.equal(hasColliders([]), false);
  assert.equal(hasColliders([{ enabled: false }]), false);
  assert.equal(hasColliders([newCollider()]), true);
});
