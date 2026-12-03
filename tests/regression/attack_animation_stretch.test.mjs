import test from 'node:test';
import assert from 'node:assert/strict';
import { Animator3D } from '../../src/render/animator3d.js';

const catalog = { procedural: {}, keyframes: { slash: { duration: 0.8, events: [{ type: 'hit', time: 0.4 }] } } };
const make = () => new Animator3D({}, catalog, { entityId: 1 });

test('attack clip stretches so the hit lands at the attack length (no 2x limit)', () => {
  const a = make();
  a.playActionTimed('slash', 2.0);                        // hit at 0.4 s normally -> 5x slower
  assert.ok(Math.abs(a.upperLayer.speed - 0.2) < 1e-9);
  const hitAt = 0.4 / a.upperLayer.speed;
  assert.ok(Math.abs(hitAt - 2.0) < 1e-6);
  // follow-through scales too: whole clip lasts 4 s at that speed
  assert.ok(Math.abs(a.upperLayer.duration / a.upperLayer.speed - 4.0) < 1e-6);
});

test('short attack length speeds the clip up', () => {
  const a = make();
  a.playActionTimed('slash', 0.2);
  assert.ok(Math.abs(a.upperLayer.speed - 2.0) < 1e-9);
});
