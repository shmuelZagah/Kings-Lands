import test from 'node:test';
import assert from 'node:assert/strict';
import { createKeyOffsetSession, edgeWeight } from '../../src/tools/studio/keyOffset.js';

const posKey = (t, y) => ({ t, pos: [0, y, 0], rot: [0, 0, 0], q: [0, 0, 0, 1] });

test('every selected position key rises by the same amount; unselected keys are untouched', () => {
  const keys = [posKey(0, 0), posKey(0.5, 0.1), posKey(1, 0.2)];
  const s = createKeyOffsetSession([keys[1], keys[2]].map((key) => ({ joint: 'pelvis', prop: 'pos', key })));
  s.apply({ pos: [0, 0.05, 0] });
  assert.deepEqual(keys.map((k) => +k.pos[1].toFixed(3)), [0, 0.15, 0.25]);
  s.apply({ pos: [0, 0.1, 0] });                       // always relative to the original, not cumulative
  assert.deepEqual(keys.map((k) => +k.pos[1].toFixed(3)), [0, 0.2, 0.3]);
  s.restore();
  assert.deepEqual(keys.map((k) => k.pos[1]), [0, 0.1, 0.2]);
});

test('soft edges: the first keys get a growing share', () => {
  assert.equal(edgeWeight(0, 5, 0, 0), 1);
  assert.ok(Math.abs(edgeWeight(0, 5, 2, 0) - 1 / 3) < 1e-9);
  assert.ok(Math.abs(edgeWeight(1, 5, 2, 0) - 2 / 3) < 1e-9);
  assert.equal(edgeWeight(2, 5, 2, 0), 1);
  assert.ok(Math.abs(edgeWeight(4, 5, 0, 1) - 0.5) < 1e-9);
});

test('rotation offset turns the key about the chosen axis and keeps q and rot consistent', () => {
  const key = { t: 0.5, pos: [0, 0, 0], rot: [0, 0, 0], q: [0, 0, 0, 1] };
  const s = createKeyOffsetSession([{ joint: 'arm_L', prop: 'rot', key }]);
  s.apply({ rotDeg: [90, 0, 0] });
  assert.ok(Math.abs(key.q[0] - Math.SQRT1_2) < 1e-6 && Math.abs(key.q[3] - Math.SQRT1_2) < 1e-6);
  assert.ok(Math.abs(key.rot[0] - Math.PI / 2) < 1e-6);
  s.restore();
  assert.deepEqual(key.q, [0, 0, 0, 1]);
});
