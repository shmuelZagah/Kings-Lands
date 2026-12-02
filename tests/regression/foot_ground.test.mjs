import test from 'node:test';
import assert from 'node:assert/strict';
import { computeFootGroundOffset } from '../../src/tools/import/glbAnimations.js';

const unit = { skeleton: { bones: [
  { name: 'pelvis', rawName: 'Hips', parent: null, q: [0, 0, 0, 1], pos: [0, 1, 0] },
  { name: 'leg_L', rawName: 'LeftUpLeg', parent: 'pelvis', q: [0, 0, 0, 1], pos: [0, 0, 0] },
  { name: 'foot_L', rawName: 'LeftFoot', parent: 'leg_L', q: [0, 0, 0, 1], pos: [0, -0.9, 0] }] } };
const IDQ = () => [0, 0, 0, 1];
const byBone = (posCh) => new Map([['pelvis', { posCh }]]);

test('a body that sinks 20 cm during the cycle is lifted by 20 cm (lowest foot back on the rest ground)', () => {
  const samplePos = (b, root, t) => [0, t < 0.5 ? 0 : -0.2, 0];
  const off = computeFootGroundOffset(unit, byBone({}), IDQ, samplePos, 'bob_only', 1);
  assert.ok(Math.abs(off - 0.2) < 1e-6, `got ${off}`);
});
test('an animation whose feet already touch the ground is left alone', () => {
  const off = computeFootGroundOffset(unit, byBone({}), IDQ, () => [0, 0, 0], 'bob_only', 1);
  assert.equal(off, 0);
});
test('no foot bones -> no change', () => {
  const off = computeFootGroundOffset({ skeleton: { bones: [unit.skeleton.bones[0]] } }, byBone({}), IDQ, () => [0, -1, 0], 'bob_only', 1);
  assert.equal(off, 0);
});
