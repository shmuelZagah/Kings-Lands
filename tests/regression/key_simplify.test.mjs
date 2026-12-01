import test from 'node:test';
import assert from 'node:assert/strict';
import { simplifyTrack } from '../../src/tools/import/keySimplify.js';

const rotKey = (t, a) => ({ t, q: [Math.sin(a / 2), 0, 0, Math.cos(a / 2)], pos: [0, 0, 0], rotKey: true, posKey: false });
const run = (f, n = 40) => Array.from({ length: n }, (_, i) => rotKey(i / (n - 1), f(i / (n - 1))));

test('a bone that never moves gets no keys', () => assert.equal(simplifyTrack(run(() => 0)).length, 0));
test('a steady move keeps only its two ends', () => assert.equal(simplifyTrack(run((t) => t * 1.2)).length, 2));
test('hold, then move: keeps the end of the hold and the end of the move (and the start)', () => {
  const out = simplifyTrack(run((t) => (t < 0.5 ? 0.8 : 0.8 + (t - 0.5) * 2), 41));
  assert.ok(out.length <= 4 && out.length >= 3, `got ${out.length}`);
  assert.ok(out.some((k) => Math.abs(k.t - 0.5) < 0.03), 'keeps the key where the move starts');
});
test('a speed change keeps the key at the change', () => {
  const out = simplifyTrack(run((t) => (t < 0.5 ? t * 0.4 : 0.2 + (t - 0.5) * 3), 41));
  assert.ok(out.length <= 4 && out.some((k) => Math.abs(k.t - 0.5) < 0.03));
});
test('a swing keeps its extremes and drops the dense middle', () => {
  const out = simplifyTrack(run((t) => 0.6 * Math.sin(t * Math.PI * 2), 40));
  assert.ok(out.length < 20 && out.length >= 4, `got ${out.length}`);
});
